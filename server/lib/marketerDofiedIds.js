/**
 * ربط أرقام دوفايد بالمندوبين تلقائياً من ملفات التصدير (طلب 2026-12-31): المسوقون من ملف
 * طلبياتهم (linkMarketerDofiedIds)، وكل المندوبين علميين ومسوقين من ملف الكولات (linkVisitDofiedIds).
 *
 * ملف المسوقين هو تصدير دوفايد وفيه task-to (الاسم) و rep-id (الرقم الثابت). عند قراءته
 * — رفعاً أو سحباً — يُكتب الرقم في User.dofiedRepId للمسوّق صاحب الاسم، فيبحث زر «D» بالرقم.
 *
 * الرقم يحسم أيضاً نسبة الزيارات المستوردة، فلا يُكتب إلا بلا أي شك:
 *   • حساب مسوّق نشط بلا رقم، في مكتب الرافع. الرقم المكتوب يدوياً لا يُستبدل.
 *   • الاسم منسوب لمسوّق واحد (نفس نسبة المبيعات) واسم الشخص متقارب فعلاً — رابط قديم لاسم
 *     صاحب الحساب السابق، أو رابط خاطئ، لا ينقل رقم شخص إلى آخر.
 *   • رقم واحد للاسم، ورقم واحد للمسوّق، والرقم غير مستعمل في حساب آخر.
 */
import { normalizeRepName, repNameScore } from './repNameMatch.js';
import { personPart, invalidateExternalNames } from './externalRepNames.js';

const MIN_SCORE = 0.85;
const colKey = h => String(h ?? '').trim().toLowerCase().replace(/[\s_]+/g, '-');

/** صفوف الورقة الخام (header:1) ← [{name, id}] بلا تكرار. نقيّ. */
export function taskRepIds(raw) {
  const head = (raw?.[0] || []).map(colKey);
  const nameCol = head.indexOf('task-to'), idCol = head.indexOf('rep-id');
  if (nameCol === -1 || idCol === -1) return [];
  return pairsFromTaskRows(raw.slice(1), nameCol, idCol);
}

/** صفوف (مصفوفات أو كائنات) + مفتاحا الاسم والرقم ← [{name, id}] بلا تكرار. نقيّ. */
export function pairsFromTaskRows(rows, nameCol, idCol) {
  const seen = new Map();
  for (const r of rows) {
    const name = String(r?.[nameCol] ?? '').trim();
    const n = Number(String(r?.[idCol] ?? '').trim());
    if (!name || !Number.isInteger(n) || n <= 0) continue;
    seen.set(`${name}|${n}`, { name, id: String(n) });
  }
  return [...seen.values()];
}

/**
 * يقرّر من يُكتب له رقم. نقيّ.
 * @param {{name:string,id:string}[]} pairs
 * @param {Map<string,{id:number}[]>} holders مفتاح الاسم ← من تُنسب له مبيعاته
 * @param {{userId:number, repId:number, name:string, dofiedRepId:string|null}[]} marketers
 * @param {Set<string>} usedIds أرقام مسجّلة على أي حساب
 * @returns {{assign:{userId:number,name:string,id:string}[], review:{name:string,id:string,why:string}[]}}
 */
export function planMarketerDofiedIds(pairs, holders, marketers, usedIds) {
  const byRep = new Map();
  for (const m of marketers) byRep.set(m.repId, [...(byRep.get(m.repId) ?? []), m]);
  const idsOfName = new Map();
  for (const p of pairs) {
    const k = normalizeRepName(p.name);
    if (!idsOfName.has(k)) idsOfName.set(k, new Set());
    idsOfName.get(k).add(p.id);
  }
  const review = [];
  const found = new Map(); // userId ← { m, ids: Map(id → name) }
  for (const p of pairs) {
    if (usedIds.has(p.id)) continue; // مربوط أصلاً
    const k = normalizeRepName(p.name);
    const hs = holders.get(k) ?? [];
    const mine = hs.flatMap(h => byRep.get(h.id) ?? []);
    if (!mine.length) continue; // ليس اسم مسوّق عندنا
    if (hs.length > 1 || mine.length > 1) { review.push({ ...p, why: 'الاسم منسوب لأكثر من حساب' }); continue; }
    if (idsOfName.get(k).size > 1) { review.push({ ...p, why: 'للاسم أكثر من رقم' }); continue; }
    const m = mine[0];
    if (m.dofiedRepId) { review.push({ ...p, why: `«${m.name}» مسجّل برقم آخر (${m.dofiedRepId})` }); continue; }
    if (repNameScore(personPart(m.name), personPart(p.name)) < MIN_SCORE) { review.push({ ...p, why: `مربوط بـ«${m.name}» والاسمان مختلفان` }); continue; }
    const f = found.get(m.userId) ?? { m, ids: new Map() };
    f.ids.set(p.id, p.name);
    found.set(m.userId, f);
  }
  const usersOfId = new Map();
  for (const [u, f] of found) for (const id of f.ids.keys()) usersOfId.set(id, [...(usersOfId.get(id) ?? []), u]);
  const assign = [];
  for (const [userId, { m, ids }] of found) {
    const [[id]] = ids;
    if (ids.size > 1) { for (const [i, name] of ids) review.push({ name, id: i, why: `«${m.name}» له أكثر من رقم` }); continue; }
    if (usersOfId.get(id).length > 1) { review.push({ name: ids.get(id), id, why: 'الرقم يخصّ أكثر من مسوّق' }); continue; }
    assign.push({ userId, name: m.name, id });
  }
  return { assign, review };
}

/** جانب صاحب الاسم كما كُتب في دوفايد: «- فارمسي/مسوقين -» مسوّق، «- علمي -» علمي، غيرهما null. نقيّ. */
export function sideOfTaskName(name) {
  const ph = /مسوق|فارمسي/.test(name), sci = /علمي/.test(name);
  return ph === sci ? null : ph ? 'pharmacy' : 'scientific';
}

/**
 * ملف الكولات يُطابَق باسم الشخص وحده، فاسم يحمله حسابان («علي حسين» علمي ومسوّق) أو لاحقة
 * تخالف نوع الحساب لا تُحسم. يُرجع أصحاب الأسماء المأمونين + ما يحتاج مراجعة. نقيّ.
 * @param {{name:string,id:string}[]} pairs الأسماء الكاملة
 * @param {Map<string,number>} repOfKey مفتاح اسم الشخص ← المندوب المحسوم في الملف
 * @param {{repId:number,name:string,repKind:string}[]} users كل مندوبي المكتب
 */
export function visitHolders(pairs, repOfKey, users) {
  const nameCount = new Map(), kindOf = new Map();
  for (const u of users) {
    const k = normalizeRepName(personPart(u.name));
    nameCount.set(k, (nameCount.get(k) || 0) + 1);
    kindOf.set(u.repId, u.repKind);
  }
  const holders = new Map(), blocked = new Set();
  const out = [];
  for (const p of pairs) {
    const name = personPart(p.name), k = normalizeRepName(name);
    const repId = repOfKey.get(k);
    if (repId == null || !kindOf.has(repId)) continue;
    const side = sideOfTaskName(p.name);
    if ((nameCount.get(k) || 0) > 1 || (side && side !== kindOf.get(repId))) { blocked.add(k); continue; }
    holders.set(k, [{ id: repId }]);
    out.push({ name, id: p.id });
  }
  return { holders, pairs: out.filter(p => !blocked.has(normalizeRepName(p.name))), blocked: pairs.filter(p => blocked.has(normalizeRepName(personPart(p.name)))) };
}

/** ملف الكولات: يكتب أرقام المندوبين العلميين والمسوقين. resolved من classifyRepNamesForUser. */
export async function linkVisitDofiedIds(rawPairs, resolved, uploaderId) {
  if (!rawPairs?.length || !uploaderId) return [];
  try {
    const { default: prisma } = await import('./prisma.js');
    const me = await prisma.user.findUnique({ where: { id: uploaderId }, select: { officeId: true } });
    if (!me?.officeId) return [];
    const [users, used] = await Promise.all([loadOfficeReps(prisma, me.officeId), loadUsedIds(prisma)]);
    const fresh = rawPairs.filter(p => !used.has(p.id));
    if (!fresh.length) return [];
    const repOfKey = new Map((resolved ?? []).filter(e => e.rep?.id > 0).map(e => [e.key, e.rep.id]));
    // rawPairs كاملة لا fresh: اسم واحد برقمين أحدهما مربوط يجب أن يبقى ملتبساً
    const { holders, pairs, blocked } = visitHolders(rawPairs, repOfKey, users);
    const plan = planMarketerDofiedIds(pairs, holders, users, used);
    const review = [...plan.review, ...blocked.filter(p => !used.has(p.id)).map(p => ({ ...p, why: 'الاسم لأكثر من حساب أو نوعه مختلف' }))];
    return await applyPlan(prisma, { assign: plan.assign, review }, uploaderId, 'مندوب');
  } catch (e) {
    console.error('[dofiedIds] visits failed:', e?.message);
    return [];
  }
}

const loadUsedIds = async (prisma) => new Set((await prisma.user.findMany({
  where: { dofiedRepId: { not: null } }, select: { dofiedRepId: true },
})).map(u => u.dofiedRepId));

const loadOfficeReps = async (prisma, officeId, repKind = null) => (await prisma.user.findMany({
  where: { officeId, isActive: true, linkedRep: { isActive: true, ...(repKind ? { repKind } : {}) } },
  select: { id: true, linkedRepId: true, dofiedRepId: true, linkedRep: { select: { name: true, repKind: true } } },
})).map(u => ({ userId: u.id, repId: u.linkedRepId, name: u.linkedRep.name, repKind: u.linkedRep.repKind, dofiedRepId: u.dofiedRepId }));

/** ملف طلبيات المسوقين. يُرجع رسائل للنافذة. لا يرمي — فشله لا يُسقط قراءة الملف. */
export async function linkMarketerDofiedIds(pairs, uploaderId) {
  if (!pairs?.length || !uploaderId) return [];
  try {
    const { default: prisma } = await import('./prisma.js');
    const { fileNameHolders } = await import('../modules/scientific-reps/scientific-reps.service.js');
    const { PHARMACY_KIND } = await import('./pharmacyRep.js');
    const me = await prisma.user.findUnique({ where: { id: uploaderId }, select: { officeId: true } });
    if (!me?.officeId) return [];
    const [marketers, used, { out: holders }] = await Promise.all([
      loadOfficeReps(prisma, me.officeId, PHARMACY_KIND), loadUsedIds(prisma),
      fileNameHolders([...new Set(pairs.map(p => normalizeRepName(p.name)).filter(Boolean))]),
    ]);
    return await applyPlan(prisma, planMarketerDofiedIds(pairs, holders, marketers, used), uploaderId, 'مسوّق');
  } catch (e) {
    console.error('[dofiedIds] marketers failed:', e?.message);
    return [];
  }
}

async function applyPlan(prisma, { assign, review }, uploaderId, word) {
  const done = [];
  for (const a of assign) {
    try {
      // الشرط داخل التحديث: لا يُستبدل رقم كُتب في هذه اللحظة
      const r = await prisma.user.updateMany({ where: { id: a.userId, dofiedRepId: null }, data: { dofiedRepId: a.id } });
      if (r.count) done.push(a);
    } catch (e) { console.error('[dofiedIds] skip', a.userId, e?.code || e?.message); }
  }
  if (done.length) {
    invalidateExternalNames();
    console.log(`[dofiedIds] user ${uploaderId}: ${done.map(a => `${a.userId}=${a.id}`).join(' ')}`);
  }
  const msgs = [];
  if (done.length) msgs.push(`رُبط ${done.length} ${word} برقمه في دوفايد تلقائياً: ${done.map(a => `${a.name} (${a.id})`).join('، ')}`);
  if (review.length) msgs.push(`أرقام دوفايد لم تُربط وتحتاج مراجعتك: ${review.map(r => `${r.name} (${r.id}) — ${r.why}`).join('؛ ')}`);
  return msgs;
}
