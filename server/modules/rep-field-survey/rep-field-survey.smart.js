/**
 * «إلغاء التكرار الذكي» في سيرفي المندوب.
 * الواجهة تكشف المجموعات (src/lib/surveyDuplicates.ts)، وهنا: معاينة النتيجة النهائية (الأحدث يُعتمد)، وحكم
 * الذكاء في غير المؤكد، ثم الدمج دفعات باسم عملية واحدة (run) يتراجع عنها من أجراها. لا يُدمج شيء بلا موافقة المستخدم.
 */
import crypto from 'node:crypto';
import prisma from '../../lib/prisma.js';
import { AppError } from '../../middleware/errorHandler.js';
import { areaLinksFor } from '../../lib/areaHierarchy.js';
import { callAI, friendlyAiError } from '../../lib/geminiAi.js';
import { AI_MODELS } from '../../lib/aiModelSettings.js';
import { canMergeEntries, latestFor, mergeEntries, viewerOwnerIds } from './rep-field-survey.service.js';
import { fieldAt, metersBetweenRows, noteParts } from './survey-latest.js';
import { buildJudgePrompt, buildNotesPrompt, readNotes, readVerdicts } from './survey-smart-ai.js';

const PLAN_MAX = 300, AI_MAX = 20, APPLY_MAX = 15, GROUP_MAX = 50;
const RUN_RE = /^[a-z0-9-]{8,40}$/i;

async function scopeOf(user) {
  if (!canMergeEntries(user)) throw new AppError('إلغاء التكرار لموظف المكتب والمدراء والتيم ليدر', 403, 'FORBIDDEN');
  return user.role === 'admin' ? null : (await viewerOwnerIds(user)).ids.add(user.id);
}
function readGroups(body, max) {
  const groups = (Array.isArray(body?.groups) ? body.groups : []).map(g => ({ ...g, ids: [...new Set((Array.isArray(g?.ids) ? g.ids : []).map(Number))] }));
  if (!groups.length || groups.length > max || groups.some(g => g.ids.length < 2 || g.ids.length > GROUP_MAX || g.ids.some(n => !Number.isInteger(n) || n <= 0))) {
    throw new AppError('مجموعات غير صالحة', 400, 'VALIDATION_ERROR');
  }
  return groups;
}
/** سجلات كل مجموعة، أو null لمجموعة تغيّرت (سجل حُذف أو دُمج) أو خارج النطاق */
async function rowsOf(groups, scope) {
  const rows = await prisma.repFieldSurveyEntry.findMany({ where: { id: { in: [...new Set(groups.flatMap(g => g.ids))] } } });
  const byId = new Map(rows.filter(r => !scope || scope.has(r.userId)).map(r => [r.id, r]));
  return groups.map(g => {
    const list = g.ids.map(id => byId.get(id));
    return list.every(r => r && r.kind === list[0].kind) ? list : null;
  });
}

export async function planMerge(user, body) {
  const groups = readGroups(body, PLAN_MAX);
  const found = await rowsOf(groups, await scopeOf(user));
  const live = found.filter(Boolean);
  const latest = new Map((await latestFor(live)).map((l, i) => [live[i], l]));
  return {
    groups: found.map((rows, i) => {
      if (!rows) return { ids: groups[i].ids, gone: true };
      const { place, noteParts: parts, fieldDates, ...l } = latest.get(rows);
      return {
        ids: groups[i].ids, ...l, noteParts: parts.length,
        location: { id: place.id, latitude: place.latitude, longitude: place.longitude, at: new Date(fieldAt(place, 'location')).toISOString(), spread: Math.max(...rows.map(r => metersBetweenRows(place, r))) },
      };
    }),
  };
}

// الحكم يتكرر طلبه كلما فُتحت الشاشة: يُحفظ ما دامت السجلات كما هي
const memo = new Map();
const keyOf = (kind, value) => crypto.createHash('sha1').update(kind + JSON.stringify(value)).digest('hex');
function remember(key, value) {
  if (memo.size > 5000) memo.delete(memo.keys().next().value);
  memo.set(key, value);
}
async function askAi(prompt) {
  const feature = 'survey-dedupe';
  try {
    // النموذج الخفيف أولاً، وإن تعذّر فالأقوى — كله ضمن مهلة Nginx
    try { return await callAI([{ text: prompt }], { feature, timeoutMs: 45_000, maxTotalMs: 95_000 }); }
    catch { return await callAI([{ text: prompt }], { feature, timeoutMs: 100_000, maxTotalMs: 100_000, model: AI_MODELS.strong }); }
  } catch (err) { throw new AppError(err?.status >= 500 ? 'خدمة الذكاء مزدحمة الآن. أعد المحاولة بعد دقيقة.' : friendlyAiError(err), 502, 'AI_ERROR'); }
}

export async function judge(user, body) {
  const groups = readGroups(body, AI_MAX);
  const found = await rowsOf(groups, await scopeOf(user));
  const live = found.filter(Boolean);
  const pharmacies = live.flat().filter(r => r.kind === 'pharmacy');
  const [links, doctors] = await Promise.all([
    areaLinksFor(live.flat().map(r => r.areaName)),
    pharmacies.length ? prisma.repFieldSurveyEntry.findMany({
      where: { kind: 'doctor', userId: { in: [...new Set(pharmacies.map(p => p.userId))] } }, select: { name: true, userId: true, parentId: true, nearPharmacies: true },
    }) : [],
  ]);
  const doctorsOf = new Map();
  if (doctors.length) {
    const named = new Map();
    for (const d of doctors) for (const p of d.nearPharmacies) { const k = `${d.userId}|${p.trim()}`; named.set(k, [...(named.get(k) ?? []), d.name]); }
    for (const p of pharmacies) doctorsOf.set(p.id, [...new Set([...(named.get(`${p.userId}|${p.name.trim()}`) ?? []), ...doctors.filter(d => d.parentId === p.id).map(d => d.name)])]);
  }
  const cards = live.map(rows => ({ rows, links, doctorsOf, key: keyOf('same', rows.map(r => [r.id, r.name, r.areaName, r.specialty, r.notes, r.phone, r.latitude, r.longitude, r.nearPharmacies, r.closedReason])) }));
  const ask = cards.filter(c => !memo.has(c.key));
  if (ask.length) {
    const verdicts = readVerdicts(await askAi(buildJudgePrompt(ask)), ask);
    ask.forEach((c, i) => { if (verdicts[i]) remember(c.key, verdicts[i]); });
  }
  const out = new Map(cards.map(c => [c.rows, memo.get(c.key) ?? null]));
  return { verdicts: found.map((rows, i) => ({ ids: groups[i].ids, ...(rows && out.get(rows) ? out.get(rows) : { failed: true }) })) };
}

export async function tidyNotes(user, body) {
  const groups = readGroups(body, AI_MAX);
  const found = await rowsOf(groups, await scopeOf(user));
  const cards = found.map(rows => { const parts = rows ? noteParts(rows) : []; return { parts, key: keyOf('notes', parts) }; });
  const ask = cards.filter(c => c.parts.length > 1 && !memo.has(c.key));
  if (ask.length) {
    const notes = readNotes(await askAi(buildNotesPrompt(ask.map(c => c.parts))), ask.map(c => c.parts));
    ask.forEach((c, i) => { if (notes[i]) remember(c.key, notes[i]); });
  }
  return { notes: cards.map((c, i) => ({ ids: groups[i].ids, notes: memo.get(c.key) ?? null })) };
}

/** @param body { run, groups: [{ ids, name?, notes? }] } — الصيدليات قبل الأطباء. فشل مجموعة لا يوقف غيرها. */
export async function applyMerge(user, body) {
  const groups = readGroups(body, APPLY_MAX);
  const run = String(body?.run ?? '');
  if (!RUN_RE.test(run)) throw new AppError('رقم العملية غير صالح', 400, 'VALIDATION_ERROR');
  const all = groups.flatMap(g => g.ids);
  if (new Set(all).size !== all.length) throw new AppError('السجل الواحد لا يكون في مجموعتين', 400, 'VALIDATION_ERROR');
  const scope = await scopeOf(user);
  const results = [];
  for (const g of groups) {
    const [rows] = await rowsOf([g], scope);
    if (!rows) { results.push({ ids: g.ids, error: 'تغيّر أحد السجلات — أعد الفحص' }); continue; }
    try {
      const { merged, published } = await mergeEntries(user, { ids: g.ids, ...(g.name ? { name: g.name } : {}), ...(g.notes === undefined ? {} : { notes: g.notes }) }, { run });
      results.push({ ids: g.ids, merged, published });
    } catch (err) {
      if (!err.statusCode && !err.status) console.error('[rep-field-survey] smart merge', g.ids, err);
      results.push({ ids: g.ids, error: err.statusCode || err.status ? err.message : 'تعذّر الحفظ' });
    }
  }
  return { results };
}

/** عمليات المستخدم نفسه في آخر 30 يوماً التي يمكن التراجع عنها */
export async function listRuns(user) {
  await scopeOf(user);
  const rows = await prisma.$queryRaw`
    SELECT before->>'run' AS run, COUNT(*)::int AS groups, SUM(jsonb_array_length(before->'entries') - 1)::int AS removed, MIN("createdAt") AS at
    FROM registered_client_logs
    WHERE kind = 'survey' AND action = 'survey-merge' AND "undoneAt" IS NULL AND "userId" = ${user.id ?? 0}
      AND "createdAt" > NOW() - INTERVAL '30 days' AND before->>'run' IS NOT NULL
    GROUP BY 1 ORDER BY 3 DESC LIMIT 10`;
  return { runs: rows };
}

/** الأحدث أولاً؛ ما عُدّل بعد دمجه يبقى مدموجاً ويُذكر. limit: يُكمَّل بطلب آخر (left) */
export async function undoRun(user, body) {
  await scopeOf(user);
  const run = String(body?.run ?? ''), skip = (Array.isArray(body?.skip) ? body.skip : []).map(Number).filter(Number.isInteger);
  if (!RUN_RE.test(run)) throw new AppError('رقم العملية غير صالح', 400, 'VALIDATION_ERROR');
  const where = { kind: 'survey', action: 'survey-merge', undoneAt: null, userId: user.id ?? null, before: { path: ['run'], equals: run }, id: { notIn: skip } };
  const logs = await prisma.registeredClientLog.findMany({ where, orderBy: { id: 'desc' }, take: 25, select: { id: true, title: true } });
  const { undo } = await import('../client-registry/client-registry.service.js');
  let undone = 0;
  const failed = [];
  for (const l of logs) {
    try { await undo(l.id); undone++; } catch (err) { failed.push({ id: l.id, title: l.title, error: err.message }); }
  }
  const left = await prisma.registeredClientLog.count({ where: { ...where, id: { notIn: [...skip, ...failed.map(f => f.id)] } } });
  return { undone, failed, left };
}
