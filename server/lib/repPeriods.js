// فترات المندوب: متى يبدأ احتساب مبيعه، وما اسم صاحب الحساب في كل فترة.
//
// 1) بداية الاحتساب (ScientificRepresentative.activeFrom):
//    - null  = تلقائي: يوم إنشاء أقدم حساب دخول مرتبط به (User.linkedRepId)، إن أُنشئ الحساب
//              في ACCOUNT_START_FROM أو بعده. الحسابات الأقدم بلا قيد (بياناتها التاريخية
//              رُفعت بعد إنشائها، فقيدها كان سيُسقط أشهراً كاملة من تقاريرها).
//              أو يوم استلام الحساب بتغيير الاسم إلى «مندوب جديد» (آخر SciRepNameHistory) إن كان أحدث.
//    - 1970-01-01 (ALL_SALES) = كل المبيعات بلا قيد، يضبطه المدير يدوياً.
//    - غير ذلك = تاريخ صريح.
//    المبيع قبل هذا اليوم لا يُنسب للمندوب (resolveSciRepSales يرفع startDate إليه)، إلا استلام
//    الحساب بتغيير الاسم: يُعرض شهر الاستلام كاملاً مع بيان المبيع من يوم المباشرة (countFrom،
//    طلب 2026-12-30). ومبيع الاسم السابق يبقى دائماً للتيم ليدر وتقرير الشركة.
//
// 2) أسماء أصحاب الحساب السابقين (SciRepNameHistory): عند تغيير الاسم إلى «مندوب جديد»
//    يُحفظ الاسم القديم حتى يوم الاستلام. تقرير شهر قديم يعرض الاسم القديم، وصفوف ميركاتو
//    باسمه القديم تبقى منسوبة للحساب في فترته وحدها.
//    «نفس المندوب» (تصحيح اسم) يحفظ الاسم القديم رابطَ اسم (SciRepNameLink) لكل الفترات.

import prisma from './prisma.js';
import { normalizeRepName, isNamePrefixOf } from './repNameMatch.js';
import { versionMemo } from './versionMemo.js';
import { looseNameScore } from './repNameAudit.js';

const DAY = 86400000;
const BAGHDAD_OFFSET = 3 * 3600000; // العراق UTC+3 بلا توقيت صيفي

export const ACCOUNT_START_FROM = new Date('2026-11-01T00:00:00+03:00');
export const ALL_SALES = new Date('1970-01-01T00:00:00Z');

/** بداية يوم بغداد الذي تقع فيه اللحظة d. */
export function baghdadDayStart(d) {
  const t = new Date(d).getTime();
  if (!Number.isFinite(t)) return null;
  return new Date(Math.floor((t + BAGHDAD_OFFSET) / DAY) * DAY - BAGHDAD_OFFSET);
}

/** «2026-11-30» ← بداية ذلك اليوم ببغداد. */
export function parseBaghdadDate(ymd) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(ymd ?? '').trim());
  if (!m) return null;
  const d = new Date(`${m[1]}-${m[2]}-${m[3]}T00:00:00+03:00`);
  return Number.isFinite(d.getTime()) ? d : null;
}

/** تاريخ بغداد بصيغة YYYY-MM-DD. */
export function baghdadYmd(d) {
  if (!d) return null;
  const t = new Date(d).getTime();
  if (!Number.isFinite(t)) return null;
  return new Date(t + BAGHDAD_OFFSET).toISOString().slice(0, 10);
}

function isAllSales(d) { return d && new Date(d).getTime() <= ALL_SALES.getTime(); }

/**
 * بداية الاحتساب الفعلية من قيم محمَّلة مسبقاً (دالة صرفة — مختبَرة).
 * @param {Date|null} activeFrom
 * @param {Date[]} accountCreatedAt تواريخ إنشاء الحسابات المرتبطة
 * @returns {{start: Date|null, source: 'manual'|'account'|'handover'|'all'|null}}
 */
export function effectiveStart(activeFrom, accountCreatedAt = [], history = []) {
  if (activeFrom) return isAllSales(activeFrom) ? { start: null, source: 'all' } : { start: new Date(activeFrom), source: 'manual' };
  const times = accountCreatedAt.map(d => new Date(d).getTime()).filter(Number.isFinite);
  const first = times.length ? new Date(Math.min(...times)) : null;
  const account = first && first >= ACCOUNT_START_FROM ? { start: baghdadDayStart(first), source: 'account' } : { start: null, source: null };
  // استلام الحساب (تغيير الاسم إلى مندوب جديد): مبيع ما قبله لصاحب الاسم القديم
  const handovers = (history ?? []).filter(h => !h.isAlias).map(h => new Date(h.endsAt).getTime()).filter(Number.isFinite);
  if (!handovers.length) return account;
  const handover = new Date(Math.max(...handovers));
  return !account.start || handover > account.start ? { start: handover, source: 'handover' } : account;
}

/**
 * اسم صاحب الحساب في المدى [from, to] (دالة صرفة — مختبَرة).
 * المالك عند نهاية المدى هو الاسم المعروض؛ formerNames = من سبقه داخل المدى نفسه.
 * @param {string} currentName
 * @param {{name:string, endsAt:Date, isAlias?:boolean}[]} history
 */
export function nameForRange(currentName, history, from, to) {
  const owners = (history ?? []).filter(h => !h.isAlias).sort((a, b) => new Date(a.endsAt) - new Date(b.endsAt));
  if (!owners.length) return { name: currentName, formerNames: [] };
  const endT = to ? new Date(to).getTime() : Date.now();
  const startT = from ? new Date(from).getTime() : -Infinity;
  const holderAt = (t) => owners.find(h => t < new Date(h.endsAt).getTime())?.name ?? currentName;
  const name = holderAt(endT);
  const formerNames = [];
  let prevEnd = -Infinity;
  for (const h of owners) {
    const end = new Date(h.endsAt).getTime();
    // فترة هذا المالك [prevEnd, end) تتقاطع مع المدى؟
    if (end > startT && prevEnd <= endT && h.name !== name && !formerNames.includes(h.name)) formerNames.push(h.name);
    prevEnd = end;
  }
  return { name, formerNames };
}

/**
 * أول يوم يُعرض مبيعه للمندوب. استلام حساب ← أول شهر الاستلام (UTC كفلتر الأشهر، لا يوم الاستلام)؛
 * وفي تقرير المجموعة (keepHandover) بلا قصّ: مجموع الشركة لا ينقص بتغيير اسم مندوب.
 */
export function countFrom(period, { keepHandover = false } = {}) {
  if (!period?.start || period.source !== 'handover') return period?.start ?? null;
  return keepHandover ? null : new Date(`${baghdadYmd(period.start).slice(0, 7)}-01T00:00:00Z`);
}

/** يرفع query.startDate إلى بداية الاحتساب إن كانت أحدث (أو كان بلا بداية). */
export function clampQueryStart(query, start) {
  if (!start) return query;
  const cur = query.startDate ? new Date(query.startDate) : null;
  if (cur && Number.isFinite(cur.getTime()) && cur >= start) return query;
  return { ...query, startDate: start.toISOString() };
}

/**
 * فترات عدة مندوبين دفعة واحدة.
 * @param {number[]|null} repIds null = كل من له قيد أو تاريخ أسماء
 * @returns {Promise<Map<number, {start:Date|null, source:string|null, activeFrom:Date|null, history:object[]}>>}
 */
export async function loadRepPeriods(repIds = null) {
  const ids = repIds ? [...new Set(repIds.map(Number).filter(n => Number.isInteger(n) && n > 0))] : null;
  if (ids && !ids.length) return new Map();
  const repWhere = ids
    ? { id: { in: ids } }
    : { OR: [{ activeFrom: { not: null } }, { nameHistory: { some: {} } }, { linkedUsers: { some: { createdAt: { gte: ACCOUNT_START_FROM } } } }] };
  const reps = await prisma.scientificRepresentative.findMany({
    where: repWhere,
    select: {
      id: true, activeFrom: true,
      linkedUsers: { select: { createdAt: true } },
      nameHistory: { select: { name: true, nameKey: true, isAlias: true, endsAt: true }, orderBy: { endsAt: 'asc' } },
    },
  });
  const out = new Map();
  for (const r of reps) {
    const { start, source } = effectiveStart(r.activeFrom, r.linkedUsers.map(u => u.createdAt), r.nameHistory);
    out.set(r.id, { start, source, activeFrom: r.activeFrom, history: r.nameHistory });
  }
  return out;
}

export function loadRepPeriod(repId) {
  // تُطلب مرتين لكل مندوب في خريطة المحافظات — مرة لكل نسخة بيانات (القيمة تُقرأ فقط).
  return versionMemo(`repPeriod|${Number(repId)}`, async () =>
    (await loadRepPeriods([repId])).get(Number(repId)) ?? { start: null, source: null, activeFrom: null, history: [] });
}

/** شكل JSON للواجهة. */
export function periodJson(p) {
  if (!p) return null;
  return {
    start: baghdadYmd(p.start),
    source: p.source,
    names: (p.history ?? []).filter(h => !h.isAlias).map(h => ({ name: h.name, until: baghdadYmd(new Date(new Date(h.endsAt).getTime() - 1)) , endsAt: baghdadYmd(h.endsAt) })),
  };
}

/**
 * نوافذ مطابقة الأسماء السابقة: [{nameKey, from, to}] — صف ميركاتو بهذا الاسم يُنسب للحساب
 * إن وقع تاريخه في [from, to). from = نهاية الفترة السابقة.
 */
export function historyNameWindows(history) {
  const ends = [...new Set((history ?? []).map(h => new Date(h.endsAt).getTime()))].sort((a, b) => a - b);
  return (history ?? []).map(h => {
    const end = new Date(h.endsAt).getTime();
    const prev = ends.filter(e => e < end).pop();
    return { nameKey: h.nameKey, from: prev != null ? new Date(prev) : null, to: new Date(end) };
  }).filter(w => w.nameKey);
}

/** سجلات المندوب المرتبطة بحساب: rep.userId = الحساب أو User.linkedRepId. */
async function repIdsOfUser(userId) {
  const [u, owned] = await Promise.all([
    prisma.user.findUnique({ where: { id: userId }, select: { linkedRepId: true } }),
    prisma.scientificRepresentative.findMany({ where: { userId }, select: { id: true } }),
  ]);
  return [...new Set([...(u?.linkedRepId ? [u.linkedRepId] : []), ...owned.map(r => r.id)])];
}

/**
 * يُطابق اسم سجل المندوب مع اسم الحساب بعد تغييره. كان يُحدَّث السجل الذي userId فيه = الحساب
 * وحده، والسجلات القديمة مملوكة لمدير المندوب (الربط عبر User.linkedRepId) فيبقى اسمها القديم:
 * تُنسب للحساب مبيعات ميركاتو بالاسم القديم — وقد صار اسم شخص آخر.
 */
export async function syncRepRecordName(userId, name) {
  const u = await prisma.user.findUnique({ where: { id: userId }, select: { linkedRepId: true } });
  if (!u?.linkedRepId) { await prisma.scientificRepresentative.updateMany({ where: { userId }, data: { name } }); return; }
  await prisma.scientificRepresentative.update({ where: { id: u.linkedRepId }, data: { name } })
    .catch(e => console.error('[repPeriods] linked record rename failed:', u.linkedRepId, e?.code ?? e?.message));
}

/**
 * نوع تغيير الاسم حين لا يحدده المستخدم: اسمان لا يشبه أحدهما الآخر = شخص آخر استلم الحساب،
 * فتُفصل روابط الاسم القديم (طلب 2026-12-25). اختيار المستخدم الصريح يغلب دائماً.
 */
export function renameModeFor(mode, oldName, newName) {
  if (mode === 'new' || mode === 'same') return mode;
  return looseNameScore(oldName, newName) >= 0.6 || isNamePrefixOf(oldName, newName) || isNamePrefixOf(newName, oldName) ? 'same' : 'new';
}

/**
 * يسجّل تغيير اسم حساب مندوب.
 * mode 'same': نفس الشخص — الاسم القديم يصير اسماً بديلاً له في الملفات (كل الفترات).
 * mode 'new' : مندوب جديد استلم الحساب من effectiveFrom — الاسم القديم وأسماؤه البديلة
 *              تُحفظ في التاريخ حتى ذلك اليوم ولا تُطابَق بعده. وتُفرَّغ هوية دوفايد/ميركاتو من
 *              الحساب (هي للشخص السابق) فيُبحث عن ربط يناسب الاسم الجديد.
 * يُستدعى قبل applyExternalIdentity: ما يكتبه المستخدم للمندوب الجديد في نفس الحفظ لا يُمسح.
 * @returns {Promise<{mode:string, effectiveFrom:string|null, repIds:number[]}>}
 */
export async function recordRepRename({ userId, oldName, newName, mode, effectiveFrom, actorId = null }) {
  const oldKey = normalizeRepName(oldName ?? '');
  const newKey = normalizeRepName(newName ?? '');
  const repIds = await repIdsOfUser(userId);
  if (!repIds.length || !oldKey || oldKey === newKey) return { mode: 'same', effectiveFrom: null, repIds };
  mode = renameModeFor(mode, oldName, newName);

  if (mode !== 'new') {
    for (const repId of repIds) {
      await prisma.sciRepNameLink.upsert({
        where:  { userId_fromKey: { userId, fromKey: oldKey } },
        update: { fromName: oldName, scientificRepId: repId },
        create: { userId, fromKey: oldKey, fromName: oldName, scientificRepId: repId },
      });
      break; // الرابط فريد لكل (حساب، اسم) — السجل الأول يكفي
    }
    return { mode: 'same', effectiveFrom: null, repIds };
  }

  const endsAt = parseBaghdadDate(effectiveFrom) ?? baghdadDayStart(new Date());
  for (const repId of repIds) {
    const links = await prisma.sciRepNameLink.findMany({ where: { scientificRepId: repId }, select: { id: true, fromKey: true, fromName: true } });
    const rows = [
      { name: oldName, nameKey: oldKey, isAlias: false },
      ...links.filter(l => l.fromKey && l.fromKey !== oldKey && l.fromKey !== newKey).map(l => ({ name: l.fromName || l.fromKey, nameKey: l.fromKey, isAlias: true })),
    ];
    await prisma.$transaction([
      prisma.sciRepNameHistory.createMany({ data: rows.map(r => ({ ...r, scientificRepId: repId, endsAt, createdById: actorId })) }),
      // أسماء المالك السابق البديلة لا تُطابَق بعد الاستلام — صارت في التاريخ محدودةً بفترته.
      prisma.sciRepNameLink.deleteMany({ where: { id: { in: links.map(l => l.id) } } }),
    ]);
  }
  await prisma.user.update({ where: { id: userId }, data: { dofiedRepId: null, dofiedName: null, mercatoName: null } });
  return { mode: 'new', effectiveFrom: baghdadYmd(endsAt), repIds };
}

/**
 * يضبط بداية الاحتساب لحساب: '' أو null = تلقائي، 'all' = كل المبيعات، 'YYYY-MM-DD' = تاريخ.
 * @returns {Promise<boolean>} هل للحساب سجل مندوب
 */
export async function setUserSalesStart(userId, value) {
  const repIds = await repIdsOfUser(userId);
  if (!repIds.length) return false;
  const v = String(value ?? '').trim();
  let activeFrom = null;
  if (v === 'all') activeFrom = ALL_SALES;
  else if (v) {
    activeFrom = parseBaghdadDate(v);
    if (!activeFrom) throw Object.assign(new Error('تاريخ بداية الاحتساب غير صالح.'), { status: 400 });
  }
  await prisma.scientificRepresentative.updateMany({ where: { id: { in: repIds } }, data: { activeFrom } });
  return true;
}

/** قيمة بداية الاحتساب لحساب، للنموذج: {value:''|'all'|'YYYY-MM-DD', auto:'YYYY-MM-DD'|null, history}. */
export async function userSalesStart(userId) {
  const repIds = await repIdsOfUser(userId);
  if (!repIds.length) return null;
  const periods = await loadRepPeriods(repIds);
  const p = periods.get(repIds[0]);
  if (!p) return null;
  const value = !p.activeFrom ? '' : isAllSales(p.activeFrom) ? 'all' : baghdadYmd(p.activeFrom);
  const auto = effectiveStart(null, (await prisma.user.findMany({ where: { linkedRepId: { in: repIds } }, select: { createdAt: true } })).map(u => u.createdAt), p.history);
  return { repId: repIds[0], value, auto: baghdadYmd(auto.start), autoSource: auto.source, ...periodJson(p) };
}
