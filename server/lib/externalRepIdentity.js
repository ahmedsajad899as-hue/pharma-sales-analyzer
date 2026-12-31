/**
 * هوية الحساب في دوفايد وميركاتو (طلب 2026-12-23) — ثلاث خانات في نموذج المستخدم:
 *
 *   • dofiedRepId — رقم المستخدم في دوفايد (عمود rep-id في تصدير المهام). رقم ثابت
 *     لشخص واحد، فيحسم المندوب في استيراد الزيارات مباشرة ولو اختلف الاسم («علي احمد
 *     كريم» في دوفايد = «علي احمد» عندنا) — بلا سؤال في نافذة المراجعة. فريد على
 *     مستوى النظام: رقم واحد لا يُعطى لحسابين.
 *   • dofiedName / mercatoName — الاسم كما يُكتب هناك. يُحفظ كرابط اسم مؤكَّد
 *     (SciRepNameLink) باسم حساب المندوب نفسه — نفس ما تكتبه صفحة السوبر أدمن «ربط
 *     دوفايد وميركاتو» — فيقرؤه كل مستهلك قائم: مطابقة زيارات دوفايد ونسبة مبيعات
 *     ميركاتو والعلامات D/M، بلا مسار مطابقة جديد.
 *
 * سبب الطلب: زيارات مندوب اسمه في دوفايد أطول من اسمه هنا سقطت بصمت من رفعة كاملة
 * لأن اسمه لم يكن مربوطاً وقتها (ولا يُربط تلقائياً: فخ اسم الأب).
 */
import prisma from './prisma.js';
import { ensureLinkedRepId } from './areaScope.js';
import { invalidateExternalNames } from './externalRepNames.js';
import { normalizeRepName, saveRepNameLinks } from '../modules/scientific-reps/scientific-reps.service.js';

export const EXTERNAL_IDENTITY_FIELDS = ['dofiedRepId', 'dofiedName', 'mercatoName'];

const cleanName = v => String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, 120) || null;
/** «17678» / « 17678 » / «١٧٦٧٨» → '17678'؛ فارغ → null؛ غير رقمي → خطأ. */
export function cleanDofiedRepId(v) {
  const s = String(v ?? '').trim().replace(/[٠-٩]/g, d => String('٠١٢٣٤٥٦٧٨٩'.indexOf(d)));
  if (!s) return null;
  if (!/^\d{1,12}$/.test(s)) {
    const e = new Error('رقم المستخدم في دوفايد يجب أن يكون أرقاماً فقط (مثل 17678)'); e.status = 400; throw e;
  }
  return String(Number(s));
}

/** الحقول الموجودة فعلاً في الطلب فقط (غيابها = لا تغيير). */
export function pickExternalIdentity(body) {
  const out = {};
  if (!body) return out;
  if (body.dofiedRepId !== undefined) out.dofiedRepId = cleanDofiedRepId(body.dofiedRepId);
  if (body.dofiedName  !== undefined) out.dofiedName  = cleanName(body.dofiedName);
  if (body.mercatoName !== undefined) out.mercatoName = cleanName(body.mercatoName);
  return out;
}

/**
 * الأسماء التي عُبّئت في النافذة تلقائياً من الملفات (externalNamePick.js) ولم تُحفظ على الحساب.
 * تغييرها يعني فكّ رابطها القديم، تماماً كتغيير اسم محفوظ.
 */
export function pickExternalShown(body) {
  const s = body?.externalShown;
  return { dofiedName: cleanName(s?.dofiedName), mercatoName: cleanName(s?.mercatoName) };
}

/** حساب آخر يحمل نفس رقم دوفايد → رسالة تسمّيه، وإلا null. */
export async function dofiedIdConflict(dofiedRepId, excludeUserId = null) {
  if (!dofiedRepId) return null;
  const other = await prisma.user.findFirst({
    where: { dofiedRepId, ...(excludeUserId ? { id: { not: excludeUserId } } : {}) },
    select: { id: true, username: true, displayName: true },
  });
  return other ? `رقم دوفايد ${dofiedRepId} مسجَّل مسبقاً للحساب «${other.displayName || other.username}» — الرقم خاص بمندوب واحد.` : null;
}

/**
 * يكتب الحقول على الحساب ويحدّث روابط الأسماء. يرمي خطأ status=409/400 عند التعارض.
 * @param {number} userId
 * @param {{dofiedRepId?:string|null, dofiedName?:string|null, mercatoName?:string|null}} fields من pickExternalIdentity
 * @param {{dofiedName?:string|null, mercatoName?:string|null}} [shown] من pickExternalShown
 */
export async function applyExternalIdentity(userId, fields, shown = {}) {
  const keys = Object.keys(fields ?? {}).filter(k => EXTERNAL_IDENTITY_FIELDS.includes(k));
  if (!userId || !keys.length) return null;
  const before = await prisma.user.findUnique({
    where: { id: userId }, select: { dofiedRepId: true, dofiedName: true, mercatoName: true, linkedRepId: true },
  });
  if (!before) return null;
  if (fields.dofiedRepId) {
    const msg = await dofiedIdConflict(fields.dofiedRepId, userId);
    if (msg) { const e = new Error(msg); e.status = 409; throw e; }
  }
  const data = {};
  for (const k of keys) if ((before[k] ?? null) !== (fields[k] ?? null)) data[k] = fields[k] ?? null;
  // ما كان ظاهراً للمستخدم: المحفوظ، وإلا المعبّأ تلقائياً من الملفات
  const was = { dofiedName: before.dofiedName ?? shown.dofiedName ?? null, mercatoName: before.mercatoName ?? shown.mercatoName ?? null };
  const nameKeys = ['dofiedName', 'mercatoName'].filter(k => keys.includes(k) && was[k] !== (fields[k] ?? null));
  if (!Object.keys(data).length && !nameKeys.length) return before;

  try {
    if (Object.keys(data).length) await prisma.user.update({ where: { id: userId }, data });
  } catch (err) {
    if (err.code === 'P2002') { const e = new Error(`رقم دوفايد ${fields.dofiedRepId} مسجَّل مسبقاً لحساب آخر`); e.status = 409; throw e; }
    throw err;
  }

  // أي خانة مملوءة تحتاج سجل مندوب: المطابقة كلها تُحسم إلى ScientificRepresentative.
  const anyFilled = EXTERNAL_IDENTITY_FIELDS.some(k => (k in data ? data[k] : before[k]));
  const repId = before.linkedRepId ?? (anyFilled ? await ensureLinkedRepId(userId) : null);
  if (repId) {
    for (const k of ['dofiedName', 'mercatoName']) {
      if (!(k in data) && !nameKeys.includes(k)) continue;
      // الاسم القديم الذي كتبناه نحن لهذا المندوب يُفكّ — وإلا بقي الاسم الخاطئ منسوباً له.
      const oldKey = was[k] ? normalizeRepName(was[k]) : '';
      const newKey = fields[k] ? normalizeRepName(fields[k]) : '';
      const otherField = k === 'dofiedName' ? 'mercatoName' : 'dofiedName';
      const otherVal = keys.includes(otherField) ? fields[otherField] : was[otherField];
      if (oldKey && oldKey !== newKey && (otherVal ? normalizeRepName(otherVal) : '') !== oldKey) {
        await prisma.sciRepNameLink.deleteMany({ where: { fromKey: oldKey, scientificRepId: repId } });
      }
      if (newKey) await saveRepNameLinks(userId, [{ fromName: fields[k], scientificRepId: repId }], { confirmed: true });
    }
  }
  invalidateExternalNames();
  return { ...before, ...data, linkedRepId: repId };
}

/**
 * رقم دوفايد → المندوب، لحسابات تحمل رقماً وسجل مندوب. allowedRepIds (اختياري):
 * يقصر الخريطة على مندوبي نطاق الرافع — مدير لا يستلم زيارات مندوب خارج فريقه.
 * @returns {Promise<Map<string, {id:number, name:string}>>}
 */
export async function loadDofiedIdIndex(allowedRepIds = null) {
  const rows = await prisma.user.findMany({
    where: { dofiedRepId: { not: null }, linkedRepId: { not: null } },
    select: { dofiedRepId: true, linkedRepId: true, displayName: true, username: true, linkedRep: { select: { name: true } } },
  });
  const allowed = allowedRepIds ? new Set(allowedRepIds) : null;
  const map = new Map();
  for (const u of rows) {
    if (allowed && !allowed.has(u.linkedRepId)) continue;
    map.set(String(u.dofiedRepId), { id: u.linkedRepId, name: u.linkedRep?.name || u.displayName || u.username });
  }
  return map;
}

/** قيمة خلية rep-id → مفتاح الخريطة («17678» أو 17678 أو «17678.0»). */
export function dofiedIdKey(v) {
  const s = String(v ?? '').trim();
  if (!s) return '';
  const n = Number(s);
  return Number.isFinite(n) && n > 0 ? String(Math.trunc(n)) : '';
}

// ── تنبيه «اربط المندوب» في تحليل الكولات/المبيعات (طلب 2026-12-23) ─────────────

/** حساب المندوب: userId مباشرة، أو أقدم حساب فعّال يحمل سجل المندوب repId. */
export async function resolveIdentityTarget({ userId = null, repId = null }) {
  const select = { id: true, username: true, displayName: true, officeId: true, linkedRepId: true, dofiedRepId: true, dofiedName: true, mercatoName: true };
  if (Number.isInteger(userId) && userId > 0) return prisma.user.findUnique({ where: { id: userId }, select });
  if (Number.isInteger(repId) && repId > 0) {
    return prisma.user.findFirst({ where: { linkedRepId: repId }, orderBy: [{ isActive: 'desc' }, { id: 'asc' }], select });
  }
  return null;
}

/**
 * اقتراحات أسماء المصدر الأقرب لاسم المندوب (من سجلّ أسماء دوفايد / ملفات ميركاتو)،
 * مع من يحملها الآن إن كانت مربوطة بمندوب آخر — كي لا يُختار اسم زميل بالخطأ.
 */
export async function identitySuggestions(ctx, repName, { repNameScore, repCoreName, limit = 8 }) {
  const core = repCoreName(repName);
  const rank = (map) => [...map.entries()]
    .map(([key, e]) => ({ key, name: e.name, score: Math.max(repNameScore(repName, e.name), repNameScore(core, repCoreName(e.name))) }))
    .filter(x => x.score >= 0.45)
    .sort((a, b) => b.score - a.score)
    .slice(0, limit);
  const dofied = rank(ctx.dofied);
  const mercato = rank(ctx.mercato);
  const keys = [...new Set([...dofied, ...mercato].map(x => x.key))];
  const links = keys.length ? await prisma.sciRepNameLink.findMany({
    where: { fromKey: { in: keys }, scientificRepId: { not: null } },
    select: { fromKey: true, scientificRep: { select: { id: true, name: true } } },
  }) : [];
  const holder = new Map(links.map(l => [l.fromKey, l.scientificRep]));
  const tag = list => list.map(x => ({ name: x.name, score: +x.score.toFixed(2), linkedTo: holder.get(x.key) ?? null }));
  return { dofied: tag(dofied), mercato: tag(mercato) };
}
