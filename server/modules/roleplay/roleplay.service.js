// ════════════════════════════════════════════════════════════════════════════
// roleplay.service.js — محاكاة زيارة الطبيب للمندوب العلمي: بطاقات، جلسات، تقييم، اختبارات.
//
// الصوت: المتصفح يتصل بـGemini Live مباشرة بتوكن مؤقت يصدر هنا لجلسة واحدة. التوجيه السري
// (المرجع والشخصية) مقفول داخل التوكن فلا يمرّ بالمتصفح، ومفتاح Gemini لا يغادر السيرفر.
// النص: كل رد يمرّ بالسيرفر (callAI)، والمحادثة تُحفظ عنده.
// ════════════════════════════════════════════════════════════════════════════
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import prisma from '../../lib/prisma.js';
import { AppError } from '../../middleware/errorHandler.js';
import { callAI, friendlyAiError } from '../../lib/geminiAi.js';
import { logAiUsage } from '../../lib/aiUsage.js';
import { userFeatureOn } from '../../lib/userFeatures.js';
import { getManagerRoster } from '../../lib/managerRoster.js';
import { resolveEffectiveItemIds } from '../../lib/itemScope.js';
import { resolveSciRepItemIds } from '../scientific-reps/scientific-reps.service.js';
import { resolveScope, itemWhere } from '../items-catalog/items-catalog.controller.js';
import * as P from './roleplay.prompts.js';

export const FEATURE_KEY = 'roleplay';
export const LIVE_MODEL = 'gemini-live-1';
export const AUDIO_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..', 'private', 'roleplay');
const DAILY_LIMIT = 6;            // زيارات التدريب لكل مستخدم في اليوم (الاختبارات لا تُحسب)
const MAX_MINUTES = 12;           // سقف الاتصال الصوتي الواحد
const MIN_REP_WORDS = 8;          // أقل من هذا = زيارة لم تبدأ، لا تُقيَّم ولا تُحسب
const MAX_TEXT_TURNS = 40;
const AUDIO_DAYS = 30;
const MANAGER_ROLES = new Set(['admin', 'manager', 'company_manager', 'office_manager', 'office_hr', 'office_employee', 'product_manager', 'supervisor', 'team_leader']);
const BAGHDAD_MS = 3 * 3600_000;

export const bad = (msg, code = 400) => new AppError(msg, code, 'ROLEPLAY');
export const int = (v) => { const n = Number.parseInt(v, 10); return Number.isInteger(n) ? n : null; };

/** المستخدم الحالي مع التحقق من الميزة والدور — يُستدعى في كل مسار. */
export async function loadActor(userId) {
  const u = await prisma.user.findUnique({
    where: { id: userId },
    select: { id: true, role: true, officeId: true, permissions: true, isActive: true, linkedRepId: true, displayName: true, username: true },
  });
  const isManager = MANAGER_ROLES.has(u?.role);
  if (!u?.isActive || !(isManager || u.role === 'scientific_rep') || !userFeatureOn(u, FEATURE_KEY, { optIn: true })) {
    throw bad('صفحة محاكاة الزيارة غير مفعّلة لحسابك.', 403);
  }
  return { ...u, isManager };
}
export const needManager = (u) => { if (!u.isManager) throw bad('هذه العملية للمدراء فقط.', 403); };

// ── الايتمات والبطاقات ───────────────────────────────────────────────────────
const ITEM_SELECT = {
  id: true, name: true, scientificName: true, dosage: true, form: true, scientificMessage: true, imageUrl: true,
  scientificCompanyId: true, scientificCompany: { select: { name: true } },
};
const shapeItem = ({ scientificCompany, ...i }) => ({ ...i, company: scientificCompany?.name ?? null });
const CATALOG = { isTemp: false, scientificCompanyId: { not: null } };

export async function itemsWhere(u) {
  if (u.isManager) return itemWhere(await resolveScope(u));
  // المندوب بلا تحديد ايتمات = ايتمات مديره (قاعدة ثابتة، داخل resolveSciRepItemIds)
  // resolveSciRepItemIds تُرجع { itemIds, itemLinks } لا مصفوفة — تمريرها كما هي كسر صفحة كل مندوب مرتبط (12-22)
  const ids = u.linkedRepId ? (await resolveSciRepItemIds(u.linkedRepId)).itemIds : await resolveEffectiveItemIds(u.id);
  if (ids) return { id: { in: ids }, ...CATALOG };
  const companies = await prisma.userCompanyAssignment.findMany({ where: { userId: u.id }, select: { companyId: true } });
  return { isTemp: false, scientificCompanyId: { in: companies.map(c => c.companyId) } };
}

async function loadItem(u, itemId) {
  const item = await prisma.item.findFirst({ where: { AND: [{ id: itemId ?? -1 }, await itemsWhere(u)] }, select: ITEM_SELECT });
  if (!item) throw bad('هذا الايتم خارج نطاقك.', 403);
  return shapeItem(item);
}

export const names = async (ids) => {
  const list = [...new Set(ids.filter(Boolean))];
  if (!list.length) return new Map();
  const rows = await prisma.user.findMany({ where: { id: { in: list } }, select: { id: true, displayName: true, username: true } });
  return new Map(rows.map(r => [r.id, r.displayName || r.username]));
};

export const dayStart = () => new Date(Math.floor((Date.now() + BAGHDAD_MS) / 86400_000) * 86400_000 - BAGHDAD_MS);
const usedToday = (userId) => prisma.roleplaySession.count({
  where: { userId, examId: null, status: { not: 'failed' }, createdAt: { gte: dayStart() } },
});

const DONE = ['done', 'eval_failed', 'evaluating'];

export async function bootstrap(u) {
  const items = (await prisma.item.findMany({ where: await itemsWhere(u), select: ITEM_SELECT, orderBy: { name: 'asc' } })).map(shapeItem);
  const cards = new Map((await prisma.roleplayCard.findMany({ where: { itemId: { in: items.map(i => i.id) } } })).map(c => [c.itemId, c]));
  const by = await names([...cards.values()].map(c => c.updatedById));
  return {
    isManager: u.isManager,
    items: items.map(i => {
      const c = cards.get(i.id);
      return { id: i.id, name: i.name, scientificName: i.scientificName, dosage: i.dosage, form: i.form, company: P.cleanCard(c?.data).manufacturer || i.company,
        ready: P.cardReady(c?.data), cardAt: c?.updatedAt ?? null, cardBy: c ? by.get(c.updatedById) ?? null : null };
    }),
    personas: Object.entries(P.PERSONAS).map(([id, p]) => ({ id, label: p.label, emoji: p.emoji, hint: p.hint })),
    difficulties: Object.entries(P.DIFFICULTIES).map(([id, d]) => ({ id, label: d.label, minutes: d.minutes })),
    specialties: P.SPECIALTIES,
    axes: Object.entries(P.AXES).map(([id, a]) => ({ id, ...a })),
    limit: { used: await usedToday(u.id), max: DAILY_LIMIT },
    myExams: await examsForRep(u.id),
  };
}

export async function getCard(u, itemId) {
  const item = await loadItem(u, itemId);
  const row = await prisma.roleplayCard.findUnique({ where: { itemId: item.id } });
  return { item, card: P.cleanCard(row?.data), exists: !!row };
}

export async function saveCard(u, itemId, body) {
  needManager(u);
  const item = await loadItem(u, itemId);
  const data = P.cleanCard(body?.card);
  if (!P.cardReady(data)) throw bad('أكمل البطاقة: رسالة أساسية واحدة على الأقل، مع التركيب أو الاستطبابات أو الجرعة.');
  await prisma.roleplayCard.upsert({
    where: { itemId: item.id },
    create: { itemId: item.id, data, createdById: u.id, updatedById: u.id },
    update: { data, updatedById: u.id },
  });
  return { ok: true };
}

/** مسودة بطاقة من ملف/نص/معلومات الايتم — لا تُحفظ: المدير يراجعها ثم يحفظ. */
export async function draftCard(u, itemId, { text, file }) {
  needManager(u);
  const item = await loadItem(u, itemId);
  const src = String(text ?? '').trim().slice(0, 30_000);
  const fromKnowledge = !file && !src;
  const prompt = P.extractCardPrompt({ item, text: [src, item.scientificMessage].filter(Boolean).join('\n'), hasFile: !!file, fromKnowledge });
  const parts = [prompt];
  if (file) parts.push({ inlineData: { mimeType: file.mimetype, data: file.buffer.toString('base64') } });
  let reply;
  try { reply = await callAI(parts, { feature: 'roleplay-card', timeoutMs: 120_000 }); }
  catch (err) { throw bad(friendlyAiError(err), 502); }
  try { return { card: P.cleanCard(P.parseJsonReply(reply)), fromKnowledge }; }
  catch { throw bad('لم يفهم التطبيق رد الذكاء. حاول مرة ثانية.', 502); }
}

// ── بدء الزيارة ───────────────────────────────────────────────────────────────
const pick = (arr) => arr[Math.floor(Math.random() * arr.length)];
const oneOf = (v, obj, msg) => { if (!Object.hasOwn(obj, String(v))) throw bad(msg); return String(v); };

function visitSettings(body) {
  const specialty = String(body?.specialty ?? '').trim();
  if (!P.SPECIALTIES.includes(specialty)) throw bad('اختر اختصاص الطبيب.');
  return {
    specialty,
    persona: body?.persona === 'random' ? pick(Object.keys(P.PERSONAS)) : oneOf(body?.persona, P.PERSONAS, 'اختر شخصية الطبيب.'),
    gender: body?.gender === 'random' ? pick(['male', 'female']) : oneOf(body?.gender, P.VOICES, 'اختر طبيب أو طبيبة.'),
    difficulty: oneOf(body?.difficulty, P.DIFFICULTIES, 'اختر مستوى الصعوبة.'),
  };
}

export async function startSession(u, body) {
  const channel = body?.channel === 'text' ? 'text' : 'voice';
  let item, settings, examId = null;
  if (body?.examId) {
    const exam = await openExamFor(u.id, int(body.examId));
    examId = exam.id;
    item = await prisma.item.findUnique({ where: { id: exam.itemId }, select: ITEM_SELECT });
    if (!item) throw bad('ايتم الاختبار لم يعد موجوداً.');
    item = shapeItem(item);
    settings = { specialty: exam.specialty, persona: exam.persona, gender: exam.gender, difficulty: exam.difficulty };
  } else {
    if (await usedToday(u.id) >= DAILY_LIMIT) throw bad(`وصلت حد اليوم (${DAILY_LIMIT} زيارات). أكمل تدريبك غداً.`, 429);
    item = await loadItem(u, int(body?.itemId));
    settings = visitSettings(body);
  }
  const card = P.cleanCard((await prisma.roleplayCard.findUnique({ where: { itemId: item.id } }))?.data);
  if (!P.cardReady(card)) throw bad('هذا الايتم بلا بطاقة علمية بعد. اطلب من مديرك إضافتها.');

  const doctorName = pick(P.DOCTOR_NAMES[settings.gender]);
  const voice = channel === 'voice' ? pick(P.VOICES[settings.gender]) : null;
  const system = P.doctorPrompt({ item, card, ...settings, doctorName, channel });

  // التوكن (أو أول رد نصي) قبل إنشاء الجلسة: فشله لا يستهلك محاولة
  const live = channel === 'voice' ? await mintLiveToken(system, voice) : null;
  const first = channel === 'text' ? parseDoctorReply(await doctorReply(system, [])) : null;
  const s = await prisma.roleplaySession.create({
    data: { userId: u.id, examId, itemId: item.id, itemName: item.name, ...settings, doctorName, voice, channel,
      transcript: first ? [{ role: 'doctor', text: first.text }] : [] },
  });
  const { persona, ...shown } = settings;
  return {
    id: s.id, channel, doctorName, itemName: item.name, ...shown, exam: !!examId,
    // «مفاجأة» والاختبار: الشخصية تُكشف مع النتيجة فقط
    persona: examId || body?.persona === 'random' ? null : persona,
    maxMinutes: MAX_MINUTES - 1, targetMinutes: P.DIFFICULTIES[settings.difficulty].minutes,
    hints: examId ? null : card.keyMessages,
    live, first: first?.text ?? null,
  };
}

/** توكن مؤقت لجلسة Live واحدة، وكل الإعداد مقفول فيه. */
async function mintLiveToken(system, voice) {
  const setup = {
    model: `models/${LIVE_MODEL}`,
    generationConfig: {
      responseModalities: ['AUDIO'],
      speechConfig: { languageCode: 'ar', voiceConfig: { prebuiltVoiceConfig: { voiceName: voice } } },
    },
    systemInstruction: { parts: [{ text: system }] },
    tools: [P.END_VISIT_TOOL],
    inputAudioTranscription: {},
    outputAudioTranscription: {},
    realtimeInputConfig: { automaticActivityDetection: { silenceDurationMs: 800 } },
  };
  let res, json;
  try {
    res = await fetch('https://generativelanguage.googleapis.com/v1beta/auth_tokens', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-goog-api-key': process.env.GEMINI_API_KEY ?? '' },
      body: JSON.stringify({
        uses: 1,
        expireTime: new Date(Date.now() + MAX_MINUTES * 60_000).toISOString(),
        newSessionExpireTime: new Date(Date.now() + 2 * 60_000).toISOString(),
        bidiGenerateContentSetup: setup,
      }),
      signal: AbortSignal.timeout(20_000),
    });
    json = await res.json();
  } catch (err) {
    console.error('[roleplay] token:', err?.message);
    throw bad('تعذّر الاتصال بخدمة الصوت. حاول بعد قليل.', 502);
  }
  if (!res.ok || !json?.name) {
    console.error('[roleplay] token HTTP', res.status, String(json?.error?.message ?? '').slice(0, 300));
    throw bad(friendlyAiError({ status: res.status, kind: res.status === 429 ? '429' : 'error', message: 'تعذّر بدء الجلسة الصوتية' }), 502);
  }
  return { token: json.name, model: `models/${LIVE_MODEL}` };
}

// ── الوضع النصي ───────────────────────────────────────────────────────────────
async function doctorReply(system, turns) {
  try { return await callAI(P.textTurnPrompt(system, turns), { feature: 'roleplay-text', timeoutMs: 45_000 }); }
  catch (err) { throw bad(friendlyAiError(err), 502); }
}
export function parseDoctorReply(raw) {
  const end = /\[END:(\w+)\]/.exec(raw);
  const text = raw.replace(/\[END:[^\]]*\]/g, '').replace(/^\s*(الطبيبة?|د\.[^:\n]{0,20}):\s*/, '').trim();
  return { text: text || 'شكراً إلك، مع السلامة.', ended: !!end, outcome: P.OUTCOMES.has(end?.[1]) ? end[1] : null };
}

async function ownActive(u, id) {
  const s = await prisma.roleplaySession.findFirst({ where: { id: id ?? -1, userId: u.id } });
  if (!s) throw bad('الجلسة غير موجودة.', 404);
  if (s.status !== 'active') throw bad('هذه الزيارة منتهية.', 409);
  return s;
}
const contextOf = async (s) => {
  const row = await prisma.item.findUnique({ where: { id: s.itemId }, select: ITEM_SELECT });
  return {
    item: row ? shapeItem(row) : { name: s.itemName },
    card: P.cleanCard((await prisma.roleplayCard.findUnique({ where: { itemId: s.itemId } }))?.data),
  };
};

export async function textTurn(u, id, body) {
  const s = await ownActive(u, id);
  if (s.channel !== 'text') throw bad('هذه زيارة صوتية.');
  const text = String(body?.text ?? '').trim().slice(0, 2000);
  if (!text) throw bad('اكتب كلامك أولاً.');
  const turns = P.cleanTurns([...(s.transcript ?? []), { role: 'rep', text }]);
  if (turns.length > MAX_TEXT_TURNS) throw bad('انتهى وقت الزيارة. اضغط «إنهاء الزيارة» لترى تقييمك.');
  const { item, card } = await contextOf(s);
  const system = P.doctorPrompt({ item, card, persona: s.persona, difficulty: s.difficulty, specialty: s.specialty, gender: s.gender, doctorName: s.doctorName, channel: 'text' });
  const reply = parseDoctorReply(await doctorReply(system, turns));
  turns.push({ role: 'doctor', text: reply.text });
  await prisma.roleplaySession.update({ where: { id: s.id }, data: { transcript: turns, ...(reply.outcome ? { outcome: reply.outcome } : {}) } });
  return { text: reply.text, ended: reply.ended };
}

// ── التسجيل الصوتي ────────────────────────────────────────────────────────────
const AUDIO_EXT = { 'audio/webm': 'webm', 'audio/mp4': 'mp4', 'audio/ogg': 'ogg' };
export async function saveAudio(u, id, file) {
  const s = await ownActive(u, id);
  const ext = AUDIO_EXT[String(file?.mimetype ?? '').split(';')[0]];
  if (!ext || !file.buffer?.length) throw bad('ملف صوت غير مدعوم.');
  await fs.promises.mkdir(AUDIO_DIR, { recursive: true });
  const name = `${s.id}.${ext}`;
  await fs.promises.writeFile(path.join(AUDIO_DIR, name), file.buffer);
  await prisma.roleplaySession.update({ where: { id: s.id }, data: { audioFile: name } });
  pruneAudio().catch(e => console.warn('[roleplay] prune:', e?.message));
  return { ok: true };
}
export async function pruneAudio() {
  const old = await prisma.roleplaySession.findMany({
    where: { audioFile: { not: null }, createdAt: { lt: new Date(Date.now() - AUDIO_DAYS * 86400_000) } },
    select: { id: true, audioFile: true }, take: 200,
  });
  for (const s of old) await fs.promises.rm(path.join(AUDIO_DIR, s.audioFile), { force: true });
  if (old.length) await prisma.roleplaySession.updateMany({ where: { id: { in: old.map(s => s.id) } }, data: { audioFile: null } });
}
export async function audioPath(u, id) {
  const s = await visibleSession(u, id);
  if (!s.audioFile) throw bad('لا يوجد تسجيل لهذه الزيارة.', 404);
  return path.join(AUDIO_DIR, s.audioFile);
}

// ── الإنهاء والتقييم ──────────────────────────────────────────────────────────
export async function finishSession(u, id, body) {
  const s = await ownActive(u, id);
  const turns = P.cleanTurns(s.channel === 'text' ? s.transcript : body?.transcript);
  const elapsed = (Date.now() - s.createdAt.getTime()) / 1000;
  const durationSec = Math.round(s.channel === 'voice' ? Math.min(elapsed, Math.max(0, Number(body?.durationSec) || 0)) : elapsed);
  const outcome = P.OUTCOMES.has(body?.outcome) ? body.outcome : s.outcome;
  const words = turns.filter(t => t.role === 'rep').reduce((n, t) => n + t.text.split(' ').length, 0);
  if (s.channel === 'voice') {
    const n = (v) => Math.min(5_000_000, Math.max(0, int(v) ?? 0));
    logAiUsage({ feature: 'roleplay-voice', model: LIVE_MODEL, ok: turns.length > 0, errorKind: turns.length ? null : 'error',
      promptTokens: n(body?.usage?.input), outputTokens: n(body?.usage?.output), durationMs: durationSec * 1000 });
  }
  const tooShort = words < MIN_REP_WORDS;
  const claimed = await prisma.roleplaySession.updateMany({
    where: { id: s.id, status: 'active' },
    data: { status: tooShort ? 'failed' : 'evaluating', transcript: turns, durationSec, outcome, endedAt: new Date() },
  });
  if (!claimed.count) throw bad('هذه الزيارة منتهية.', 409);
  if (!tooShort) await evaluate(s.id);
  return getSession(u, s.id);
}

/** إعادة تقييم فشل (انقطاع/رصيد) أو علق بعد إعادة تشغيل السيرفر. */
export async function retryEvaluation(u, id) {
  const s = await visibleSession(u, id);
  const claimed = await prisma.roleplaySession.updateMany({
    where: { id: s.id, OR: [{ status: 'eval_failed' }, { status: 'evaluating', endedAt: { lt: new Date(Date.now() - 5 * 60_000) } }] },
    data: { status: 'evaluating', endedAt: new Date() },
  });
  if (!claimed.count) throw bad('التقييم جارٍ أو مكتمل.', 409);
  await evaluate(s.id);
  return getSession(u, s.id);
}

async function evaluate(id) {
  try {
    const s = await prisma.roleplaySession.findUnique({ where: { id } });
    const { item, card } = await contextOf(s);
    const turns = P.cleanTurns(s.transcript);
    const run = async (audio) => {
      const parts = [P.evaluationPrompt({ item, card, persona: s.persona, difficulty: s.difficulty, specialty: s.specialty, channel: s.channel, turns, durationSec: s.durationSec, hasAudio: !!audio })];
      if (audio) parts.push({ inlineData: audio });
      return P.normalizeEvaluation(P.parseJsonReply(await callAI(parts, { feature: 'roleplay-eval', timeoutMs: 110_000 })), card);
    };
    let audio = null;
    if (s.audioFile) {
      const buf = await fs.promises.readFile(path.join(AUDIO_DIR, s.audioFile)).catch(() => null);
      if (buf && buf.length < 12 * 1024 * 1024) audio = { mimeType: `audio/${s.audioFile.split('.').pop()}`, data: buf.toString('base64') };
    }
    let r;
    try { r = await run(audio); }
    catch (err) {
      // الصوت إضافة لا شرط: رفضه (400) أو رد غير مفهوم ⇒ التقييم من النص وحده
      if (!audio || err?.status === 402 || err?.kind === '429') throw err;
      console.warn('[roleplay] eval with audio failed, text only:', String(err?.message).slice(0, 160));
      r = await run(null);
    }
    await prisma.roleplaySession.update({ where: { id }, data: { status: 'done', score: r.score, evaluation: r.evaluation } });
  } catch (err) {
    console.error('[roleplay] evaluation failed:', id, String(err?.message).slice(0, 200));
    await prisma.roleplaySession.update({ where: { id }, data: { status: 'eval_failed' } });
  }
}

// ── العرض ─────────────────────────────────────────────────────────────────────
/** مندوبو المدير العلميون (بلا المسوّقين). */
export async function teamReps(u) {
  const roster = await getManagerRoster(u);
  const rows = await prisma.user.findMany({
    where: { id: { in: roster.reps.map(r => r.userId) }, isActive: true, role: 'scientific_rep', NOT: { linkedRep: { is: { repKind: 'pharmacy' } } } },
    select: { id: true, displayName: true, username: true, permissions: true },
  });
  const company = new Map(roster.reps.map(r => [r.userId, r.company?.name ?? null]));
  return rows.map(r => ({
    id: r.id, name: r.displayName || r.username, company: company.get(r.id) ?? null, enabled: userFeatureOn(r, FEATURE_KEY, { optIn: true }),
  })).sort((a, b) => a.name.localeCompare(b.name, 'ar'));
}

async function visibleSession(u, id) {
  const s = await prisma.roleplaySession.findUnique({ where: { id: id ?? -1 } });
  if (s && (s.userId === u.id || (u.isManager && (await teamReps(u)).some(r => r.id === s.userId)))) return s;
  throw bad('الجلسة غير موجودة.', 404);
}

export async function getSession(u, id) {
  const { audioFile, voice, ...s } = await visibleSession(u, id);
  return { ...s, hasAudio: !!audioFile, mine: s.userId === u.id, userName: (await names([s.userId])).get(s.userId) ?? '—' };
}

const LIST_SELECT = {
  id: true, userId: true, examId: true, itemName: true, specialty: true, persona: true, difficulty: true, channel: true,
  status: true, outcome: true, durationSec: true, score: true, createdAt: true,
};
export async function listSessions(u, { userId }) {
  const target = int(userId) ?? u.id;
  if (target !== u.id) {
    needManager(u);
    if (!(await teamReps(u)).some(r => r.id === target)) throw bad('هذا المندوب ليس ضمن فريقك.', 403);
  }
  return prisma.roleplaySession.findMany({ where: { userId: target, status: { in: DONE } }, select: LIST_SELECT, orderBy: { createdAt: 'desc' }, take: 100 });
}

/** ملخّص الفريق لآخر 90 يوماً: عدد الزيارات، المعدل، الاتجاه، وأضعف محور. */
export async function teamSummary(u) {
  needManager(u);
  const reps = await teamReps(u);
  const rows = await prisma.roleplaySession.findMany({
    where: { userId: { in: reps.map(r => r.id) }, status: 'done', createdAt: { gte: new Date(Date.now() - 90 * 86400_000) } },
    select: { userId: true, score: true, evaluation: true, createdAt: true }, orderBy: { createdAt: 'asc' },
  });
  const avg = (a) => (a.length ? a.reduce((x, y) => x + y, 0) / a.length : null);
  return reps.map(r => {
    const mine = rows.filter(x => x.userId === r.id);
    const scores = mine.map(x => x.score);
    const axes = Object.fromEntries(Object.keys(P.AXES).map(k => {
      const v = avg(mine.map(x => x.evaluation?.scores?.[k]).filter(n => typeof n === 'number'));
      return [k, v === null ? null : Math.round(v * 10) / 10];
    }));
    const weakest = Object.entries(axes).filter(([, v]) => v !== null).sort((a, b) => a[1] - b[1])[0]?.[0] ?? null;
    return { ...r, sessions: mine.length, avg: scores.length ? Math.round(avg(scores)) : null, best: scores.length ? Math.max(...scores) : null,
      last: scores.at(-1) ?? null, lastAt: mine.at(-1)?.createdAt ?? null, trend: scores.slice(-10), axes, weakest };
  });
}

// ── الاختبارات ────────────────────────────────────────────────────────────────
async function openExamFor(userId, examId) {
  const assigned = examId && await prisma.roleplayExamRep.findUnique({ where: { examId_userId: { examId, userId } } });
  const exam = assigned && await prisma.roleplayExam.findUnique({ where: { id: examId } });
  if (!exam || exam.cancelledAt) throw bad('هذا الاختبار غير متاح.', 404);
  if (exam.dueAt && exam.dueAt < new Date()) throw bad('انتهى موعد هذا الاختبار.');
  if (await prisma.roleplaySession.findFirst({ where: { examId, userId, status: { in: DONE } }, select: { id: true } })) throw bad('أدّيت هذا الاختبار سابقاً.', 409);
  return exam;
}

async function examsForRep(userId) {
  const links = await prisma.roleplayExamRep.findMany({ where: { userId }, select: { examId: true } });
  if (!links.length) return [];
  const exams = await prisma.roleplayExam.findMany({ where: { id: { in: links.map(l => l.examId) }, cancelledAt: null }, orderBy: { createdAt: 'desc' }, take: 30 });
  const done = await prisma.roleplaySession.findMany({ where: { userId, examId: { in: exams.map(e => e.id) }, status: { in: DONE } }, select: { id: true, examId: true, score: true } });
  const by = await names(exams.map(e => e.createdById));
  const now = new Date();
  return exams.map(e => {
    const s = done.find(d => d.examId === e.id);
    return { id: e.id, itemName: e.itemName, specialty: e.specialty, difficulty: e.difficulty, passScore: e.passScore, note: e.note, dueAt: e.dueAt, by: by.get(e.createdById) ?? '—',
      state: s ? 'done' : e.dueAt && e.dueAt < now ? 'expired' : 'open', sessionId: s?.id ?? null, score: s?.score ?? null };
  });
}

export async function createExam(u, body) {
  needManager(u);
  const item = await loadItem(u, int(body?.itemId));
  const row = await prisma.roleplayCard.findUnique({ where: { itemId: item.id } });
  if (!P.cardReady(row?.data)) throw bad('أضف البطاقة العلمية للايتم أولاً.');
  const settings = visitSettings(body);
  const wanted = new Set((Array.isArray(body?.repIds) ? body.repIds : []).map(int));
  const reps = (await teamReps(u)).filter(r => wanted.has(r.id));
  if (!reps.length) throw bad('اختر مندوباً واحداً على الأقل.');
  const off = reps.filter(r => !r.enabled);
  if (off.length) throw bad(`الصفحة غير مفعّلة عند: ${off.map(r => r.name).join('، ')}. تُفعَّل لهم من السوبر أدمن أولاً.`);
  // آخر الموعد = نهاية اليوم المختار بتوقيت بغداد
  const day = /^\d{4}-\d{2}-\d{2}$/.test(body?.dueDate ?? '') ? body.dueDate : null;
  const dueAt = day ? new Date(`${day}T23:59:59+03:00`) : null;
  if (dueAt && !(dueAt > new Date())) throw bad('اختر موعداً لم يمرّ بعد.');
  const passScore = Math.min(100, Math.max(1, int(body?.passScore) ?? 60));
  const exam = await prisma.$transaction(async (tx) => {
    const e = await tx.roleplayExam.create({ data: { createdById: u.id, itemId: item.id, itemName: item.name, ...settings, passScore, dueAt, note: String(body?.note ?? '').trim().slice(0, 500) || null } });
    await tx.roleplayExamRep.createMany({ data: reps.map(r => ({ examId: e.id, userId: r.id })) });
    return e;
  });
  await prisma.appNotification.createMany({
    data: reps.map(r => ({ userId: r.id, fromUserId: u.id, type: 'roleplay_exam', title: `🎭 اختبار زيارة: ${item.name}`,
      body: `عندك اختبار محاكاة زيارة، اختصاص ${settings.specialty}${day ? `. آخر موعد ${day}` : ''}`, data: JSON.stringify({ examId: exam.id }) })),
  }).catch(e => console.warn('[roleplay] notify:', e?.message));
  return { id: exam.id };
}

export async function listExams(u) {
  needManager(u);
  const reps = new Map((await teamReps(u)).map(r => [r.id, r]));
  const links = await prisma.roleplayExamRep.findMany({ where: { userId: { in: [...reps.keys()] } } });
  const exams = await prisma.roleplayExam.findMany({
    where: { cancelledAt: null, OR: [{ createdById: u.id }, { id: { in: [...new Set(links.map(l => l.examId))] } }] }, orderBy: { createdAt: 'desc' }, take: 60,
  });
  const sessions = await prisma.roleplaySession.findMany({ where: { examId: { in: exams.map(e => e.id) }, userId: { in: [...reps.keys()] } }, select: { id: true, examId: true, userId: true, status: true, score: true } });
  const by = await names(exams.map(e => e.createdById));
  return exams.map(e => ({
    ...e, by: by.get(e.createdById) ?? '—', mine: e.createdById === u.id,
    reps: links.filter(l => l.examId === e.id).map(l => {
      const all = sessions.filter(s => s.examId === e.id && s.userId === l.userId);
      const done = all.find(s => DONE.includes(s.status));
      return { id: l.userId, name: reps.get(l.userId).name, sessionId: done?.id ?? null, score: done?.score ?? null, attempts: all.length };
    }),
  }));
}

export async function cancelExam(u, id) {
  needManager(u);
  const r = await prisma.roleplayExam.updateMany({ where: { id: id ?? -1, createdById: u.id, cancelledAt: null }, data: { cancelledAt: new Date() } });
  if (!r.count) throw bad('الاختبار غير موجود أو أنشأه مدير آخر.', 404);
  return { ok: true };
}
