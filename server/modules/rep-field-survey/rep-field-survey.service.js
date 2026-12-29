// ════════════════════════════════════════════════════════════════════════════
// rep-field-survey.service.js — سيرفي المندوب العلمي الميداني
// ────────────────────────────────────────────────────────────────────────────
// أرشيف توثيقي فقط ومعزول تماماً: لا يقرأ من السيرفي الرئيسي ولا يكتب فيه،
// ولا يُقرأ من المبيعات أو الزيارات أو التحليلات.
//
// الطبيب قد يرتبط بعدة صيدليات قريبة (طبيب واحد). كل اسم يحمل موقعاً إلزامياً
// ودقة محددة.
// ════════════════════════════════════════════════════════════════════════════

import { Prisma } from '@prisma/client';
import prisma from '../../lib/prisma.js';
import { AppError } from '../../middleware/errorHandler.js';
import { getManagerRoster } from '../../lib/managerRoster.js';
import { resolveEffectiveAreaNames } from '../../lib/areaScope.js';
import { provinceAreaIdsByUser, provinceIdsByMember } from '../../lib/provinceScope.js';
import { resolveAreaByName, requireKnownArea, unknownAreaError, buildKnownAreaLookup } from '../../lib/areaResolver.js';
import { addSubAreas, detachSubAreas, areaLinksFor } from '../../lib/areaHierarchy.js';
import { linkArea, ownAreaRow, renameArea } from '../../lib/areaUnify.js';
import { normAreaText, renamedSurveyArea, surveyAreaNames, rewriteSurveyNames, surveyAreaSpelling, surveyLabelOf } from '../../lib/surveyAreaSync.js';
import { AREA_HIERARCHY_SEEDS } from '../../lib/data/areaHierarchySeeds.js';
import { normalizeAreaName } from '../../lib/itemResolver.js';
import { areaLevel } from '../../lib/areaLevels.js';
import { cleanDoctorName, doctorMatchScore } from '../../lib/surveyDoctors.js';
import { normalizeRepName } from '../scientific-reps/scientific-reps.service.js';
import { similarity } from '../../lib/fuzzyMatch.js';
import { distanceMeters } from '../../lib/geo.js';
import { publishSurvey, restoreSnapshot } from '../client-registry/client-registry.survey.js';
import { surveyNameKey } from './survey-name-key.js';
import { userFeatureOn } from '../../lib/userFeatures.js';
import { borrowedPlaces, CONFIRM_NEAR_M, datesFromLogs, fieldAt, resolveLatest, withOtherPhones } from './survey-latest.js';
import { SPECIALTY_GROUPS, SPECIALTY_SET, canonicalSpecialty } from '../../lib/doctorSpecialties.js';

export const FIELD_REP_ROLE = 'scientific_rep';
// التيم ليدر ينزل للميدان مع فريقه فيسجّل أطباء/صيدليات بنفسه كالمندوب تماماً —
// سجلاته تُحفظ باسمه، ويرى/يعدّل سجلات فريقه كما كان.
const TEAM_LEADER_ROLE = 'team_leader';
const FIELD_CREATOR_ROLES = new Set([FIELD_REP_ROLE, TEAM_LEADER_ROLE]);

// ─── وضع السيرفي لكل مندوب (مفتاح فرعي تحت «سيرفي المندوب» في شاشة المميزات) ───
// • مشترك (الافتراضي — المفتاح مفعّل): يرى أسماء زملاء مكتبه في مناطقه، وأثناء
//   كتابة اسم يُقترح عليه الموجود فيؤكّده بدل إدخاله من جديد.
// • مستقل (المفتاح مطفأ): لا يرى إلا ما سجّله هو ولا اقتراحات — يُجري سيرفي
//   شاملاً من الصفر، ثم يقارنه المدير/السوبر أدمن بالسيرفي السابق لنفس المناطق
//   (compareRepSurvey) فيعرف دقّته ويدمج/يصحّح الأسماء.
export const SHARED_FEATURE = 'rep_field_survey_shared';

export async function surveyModeOf(user) {
  if (user?.role !== FIELD_REP_ROLE) return 'shared';
  const row = await prisma.user.findUnique({ where: { id: user.id }, select: { permissions: true } });
  return userFeatureOn(row, SHARED_FEATURE) ? 'shared' : 'independent';
}

// ─── إخفاء أسماء المندوبين السابقين من سجلات المندوب (إعداد عام للسوبر أدمن) ───
// مفعّل افتراضياً لكل المندوبين: سجلات الزملاء/السابقين في مناطقه لا تظهر في
// قائمته وخريطته وإحصائياته — لكنها تبقى تُقترح عليه أثناء كتابة الاسم («هل
// تقصد؟») ليؤكّدها. ما أكّده أو عدّله أو أنجزه أو سجّله بنفسه يظهر طبيعياً.
// وجود صف المفتاح في migration_flags = الميزة مطفأة للكل.
const HIDE_PEERS_OFF_KEY = 'setting:rep_survey_hide_peer_names_off';
let hidePeersCache = { at: 0, on: true };
export async function isHidePeerNamesOn() {
  if (Date.now() - hidePeersCache.at < 30_000) return hidePeersCache.on;
  const row = await prisma.migrationFlag.findUnique({ where: { key: HIDE_PEERS_OFF_KEY } });
  hidePeersCache = { at: Date.now(), on: !row };
  return hidePeersCache.on;
}
export async function setHidePeerNames(on) {
  if (on) await prisma.migrationFlag.deleteMany({ where: { key: HIDE_PEERS_OFF_KEY } });
  else await prisma.migrationFlag.upsert({ where: { key: HIDE_PEERS_OFF_KEY }, update: {}, create: { key: HIDE_PEERS_OFF_KEY } });
  hidePeersCache = { at: Date.now(), on: !!on };
  return hidePeersCache.on;
}

// أقصى خطأ مقبول في دقة الموقع (متر). أي قراءة أسوأ تُرفض ولا تُحفظ.
export const MAX_ACCURACY_M = 50;
const MAX_NEAR_PHARMACIES = 20;

// الأدوار التي ترى سجلات مندوبيها (عرض فقط). الأدمن يرى الكل.
const VIEWER_ROLES = new Set([
  'company_manager', 'office_manager', 'office_hr', 'office_employee',
  'team_leader', 'supervisor', 'manager', 'admin',
]);

// ─── Validation helpers ──────────────────────────────────────

function requireText(value, missingMessage, max = 200) {
  const s = String(value ?? '').trim();
  if (!s) throw new AppError(missingMessage, 400, 'VALIDATION_ERROR');
  return s.slice(0, max);
}

// ─── تصحيح أسماء المناطق (RepSurveyAreaRename) ─────────────────────────────
// موظف المكتب/المدير يصحّح اسم منطقة كتبه المندوبون خطأً: renameSurveyArea
// يعمّمه على كل السجلات، ويحفظ قاعدة تطبّقها surveyAreaName على كل إدخال لاحق.
let specRenameCache = null;
let specRenameAt = 0;
async function specialtyRenameMap() {
  if (!specRenameCache || Date.now() - specRenameAt > 60_000) {
    specRenameAt = Date.now();
    const rows = await prisma.repSurveySpecialtyRename.findMany({ select: { fromName: true, toName: true } });
    specRenameCache = new Map(rows.map(r => [r.fromName, r.toName]));
  }
  return specRenameCache;
}
/**
 * الاختصاص المُدخَل (اختياري): من القائمة الموحّدة فقط (doctorSpecialties.js).
 * كتابة قديمة/حرّة تُردّ لاسمها الموحّد (قاعدة تصحيح معتمدة أو canonicalSpecialty)،
 * وما لا يُعرف يُرفض — إلا إذا لم يتغيّر عن قيمة السجل الحالية (سجل قديم).
 */
async function surveySpecialty(value, current = null) {
  const v = optionalText(value);
  if (!v) return v;
  const s = normAreaText(v);
  if (current != null && s === normAreaText(current)) return current;
  const mapped = (await specialtyRenameMap()).get(s) ?? s;
  if (SPECIALTY_SET.has(mapped)) return mapped;
  const canon = canonicalSpecialty(mapped);
  if (canon) return canon;
  throw new AppError(`الاختصاص «${s}» غير موجود في القائمة — اختر اختصاصاً من القائمة`, 400, 'VALIDATION_ERROR');
}
/** اسم المنطقة المُدخَل بعد التحقق + تطبيق قواعد التصحيح المعتمدة. */
async function surveyAreaName(value) {
  const s = normAreaText(requireText(value, 'المنطقة مطلوبة'));
  const name = (await renamedSurveyArea(s)) ?? s;
  // كتالوج المناطق واحد: صيغة أخرى لاسم موجود تأخذ كتابته، والاسم غير الموجود يُرفض
  // (المناطق تُنشأ من السوبر أدمن فقط، 2026-12-25).
  const known = await requireKnownArea(name);
  return normalizeAreaName(known.name) === normalizeAreaName(name) ? known.name : name;
}

// ─── سيرفي 15-12: هاتف، صورة، وحالة الإغلاق ─────────────────────────────────
export const CLOSE_REASONS = ['مغلق', 'غير موجود', 'انتقل لمكان آخر', 'أخرى'];
export const PHOTO_URL_RE = /^\/uploads\/rep-survey\/[a-f0-9]{32}\.jpg$/;

/** رقم هاتف عراقي أو أي رقم: تُحفظ الأرقام و + فقط، فارغ = null. */
function optionalPhone(value) {
  const s = String(value ?? '').replace(/[٠-٩]/g, d => String('٠١٢٣٤٥٦٧٨٩'.indexOf(d))).replace(/[^\d+]/g, '');
  if (!s) return null;
  if (s.replace(/\D/g, '').length < 7) throw new AppError('رقم الهاتف غير صحيح', 400, 'VALIDATION_ERROR');
  return s.slice(0, 20);
}

/** رابط صورة رُفعت عبر /photo فقط — لا روابط خارجية. */
function optionalPhoto(value) {
  const s = String(value ?? '').trim();
  if (!s) return null;
  if (!PHOTO_URL_RE.test(s)) throw new AppError('رابط الصورة غير صالح', 400, 'VALIDATION_ERROR');
  return s;
}

/**
 * وقت الإدخال الفعلي من الهاتف (الإرسال المؤجَّل بدون إنترنت قد يصل بعد ساعات).
 * يُقبل فقط إن كان خلال آخر 7 أيام ولا يسبق الآن بأكثر من 5 دقائق (ساعة هاتف
 * خاطئة)؛ غير ذلك = وقت الخادم.
 */
function clientTime(value) {
  const t = Date.parse(String(value ?? ''));
  if (!Number.isFinite(t)) return undefined;
  const now = Date.now();
  if (t > now + 5 * 60 * 1000 || t < now - 7 * 24 * 60 * 60 * 1000) return undefined;
  return new Date(Math.min(t, now));
}

/** بداية اليوم الحالي بتوقيت بغداد (UTC+3، بلا توقيت صيفي). */
/** حملة السيرفي الجارية الآن (السوبر أدمن يحددها) — null إن لم توجد. */
export async function activeCampaign(now = new Date()) {
  try {
    return await prisma.repSurveyCampaign.findFirst({
      where: { isActive: true, startsAt: { lte: now }, endsAt: { gte: now } },
      orderBy: { startsAt: 'desc' },
    });
  } catch { return null; }
}

export function baghdadDayStart(now = new Date()) {
  const shifted = new Date(now.getTime() + 3 * 3600 * 1000);
  shifted.setUTCHours(0, 0, 0, 0);
  return new Date(shifted.getTime() - 3 * 3600 * 1000);
}

function optionalCloseReason(value) {
  const s = String(value ?? '').trim();
  if (!s) return null;
  if (!CLOSE_REASONS.includes(s)) throw new AppError('سبب الإغلاق غير معروف', 400, 'VALIDATION_ERROR');
  return s;
}

function optionalText(value, max = 200) {
  const s = String(value ?? '').trim();
  return s ? s.slice(0, max) : null;
}

// المندوب لا يحتاج كتابة «د./دكتور» أو «صيدلية» — إن كتبها من عادة تُزال تلقائياً
// عند الحفظ بدل أن تبقى مكررة داخل الاسم المخزَّن.
const DOCTOR_NAME_PREFIX_RE = /^\s*(الدكتورة|الدكتور|دكتورة|دكتور|د\.?)\s+/i;
const PHARMACY_NAME_PREFIX_RE = /^\s*(صيدلية|صيدليه)\s+/i;

function stripDoctorPrefix(name) {
  let s = String(name ?? '').trim();
  for (let i = 0; i < 3 && DOCTOR_NAME_PREFIX_RE.test(s); i++) s = s.replace(DOCTOR_NAME_PREFIX_RE, '').trim();
  return s;
}

function stripPharmacyPrefix(name) {
  return String(name ?? '').trim().replace(PHARMACY_NAME_PREFIX_RE, '').trim();
}

// نظيرا requireText مع إزالة البادئة — الاسم الفارغ بعد الإزالة (مثلاً "د." وحدها) يُرفض أيضاً
function requireDoctorName(value, max = 200) {
  const s = stripDoctorPrefix(value).slice(0, max);
  if (!s) throw new AppError('اسم الطبيب مطلوب', 400, 'VALIDATION_ERROR');
  return s;
}

function requirePharmacyName(value, max = 200) {
  const s = stripPharmacyPrefix(value).slice(0, max);
  if (!s) throw new AppError('اسم الصيدلية مطلوب', 400, 'VALIDATION_ERROR');
  return s;
}

// الموقع إلزامي، ودقته يجب أن تكون ضمن الحد. بلا ذلك لا يُحفظ الاسم.
function requireCoords(body) {
  const latitude = Number(body?.latitude);
  const longitude = Number(body?.longitude);
  const ok = Number.isFinite(latitude) && Number.isFinite(longitude)
    && latitude >= -90 && latitude <= 90
    && longitude >= -180 && longitude <= 180
    && !(latitude === 0 && longitude === 0);
  if (!ok) {
    throw new AppError('الموقع الجغرافي مطلوب — لا يمكن حفظ الاسم بدون تحديد موقعه على الخارطة', 400, 'LOCATION_REQUIRED');
  }
  const accuracy = Number(body?.accuracy);
  if (!Number.isFinite(accuracy) || accuracy < 0) {
    throw new AppError('دقة الموقع غير معروفة — أعد تحديد الموقع', 400, 'LOCATION_REQUIRED');
  }
  if (accuracy > MAX_ACCURACY_M) {
    throw new AppError(`دقة الموقع ±${Math.round(accuracy)} م غير كافية (المطلوب ${MAX_ACCURACY_M} م أو أدق). اخرج إلى مكان مفتوح أو استخدم الهاتف مع GPS`, 400, 'LOW_ACCURACY');
  }
  return { latitude, longitude, accuracy };
}

function assertFieldRep(user) {
  if (!FIELD_CREATOR_ROLES.has(user?.role)) {
    throw new AppError('هذه الصفحة للتسجيل متاحة لحساب المندوب العلمي والتيم ليدر فقط', 403, 'FORBIDDEN');
  }
}

// مفاتيح المقارنة: الاسم بعد إزالة «د.» وتطبيع العربية، والصيدلية بتطبيع الاسم فقط
const doctorKey = (name) => normalizeRepName(cleanDoctorName(name));
const plainKey = (name) => normalizeRepName(String(name ?? '').trim());

// ════════════════════════════════════════════════════════════════════════════
// المشاركة بين مندوبي المكتب الواحد على المناطق المشتركة
// ────────────────────────────────────────────────────────────────────────────
// أربعة مندوبين في مكتب واحد يعملون جميعاً على «مدينة الصدر» — ولو كانوا على
// شركات مختلفة — يرون أسماء بعضهم في تلك المنطقة ويعدّلون تفاصيلها، بدل أن
// يُعيد كلٌّ منهم تسجيل نفس الطبيب/الصيدلية من الصفر.
//
// مطابقة المناطق تمرّ عبر areaResolver.js — نفس المحرّك الذي يعتمده السوبر أدمن
// لكتالوج المناطق (AreasPage) ولكل استيراد سيرفي/مبيعات — لا بمقارنة نصّية خام:
// 1) يحذف "ال" التعريف وفروق ة/ه وى/ي والتشكيل (normalizeAreaName)، فـ"الشعب"
//    و"شعب" يتطابقان بدل أن يظهرا كمنطقتين مختلفتين.
// 2) يقرأ ذاكرة AreaAlias — كل دمج مناطق فعله السوبر أدمن سابقاً (مثلاً
//    "وزيرية" ← "الوزيرية") يُطبَّق هنا تلقائياً دون تكراره.
// 3) مطابقة ضبابية صارمة كملاذ أخير، تُسجَّل alias تلقائياً لما بعدها.
// النتيجة: اسما منطقة "في نفس النطاق" إن حُلّا لنفس معرّف Area القانوني، بصرف
// النظر عن تهجئة كلٍّ من المندوبين لها.
//
// الحدّ: المكتب. مندوبان في مكتبين مختلفين لا يريان بعضهما ولو تشابهت أسماء
// مناطقهما.
// ════════════════════════════════════════════════════════════════════════════

async function officeIdsOf(userId) {
  const [u, assignments] = await Promise.all([
    prisma.user.findUnique({ where: { id: userId }, select: { officeId: true } }),
    prisma.userCompanyAssignment.findMany({
      where: { userId },
      select: { company: { select: { officeId: true } } },
    }),
  ]);
  return [...new Set([
    ...(u?.officeId ? [u.officeId] : []),
    ...assignments.map(a => a.company?.officeId).filter(Boolean),
  ])];
}

// ─── موظف المكتب: يرى سيرفي كل من سجّل في مكتبه ─────────────────────────────
// (طلب المستخدم 2026-12-08) لا يقتصر على المندوبين المعيَّنين له في
// getManagerRoster: كل سجل لأي شخص (مندوب، تيم ليدر، مدير…) ينتمي لمكتبه —
// بـ User.officeId أو بشركة من شركات المكتب — يظهر له ويعدّله. بلا مكتب = الكل.
// START office-wide-survey
const OFFICE_WIDE_ROLES = new Set(['office_employee']);

async function officeSurveyOwnerIds(user) {
  const owners = await prisma.repFieldSurveyEntry.findMany({ distinct: ['userId'], select: { userId: true } });
  return officeUsersAmong(user, owners.map(o => o.userId));
}

/** من بين المعرّفات: من ينتمي لمكتب هذا الحساب (بلا مكتب = الكل). */
export async function officeUsersAmong(user, ids) {
  const officeIds = await officeIdsOf(user.id);
  if (!officeIds.length || !ids.length) return ids;
  const inOffice = await prisma.user.findMany({
    where: {
      id: { in: ids },
      OR: [
        { officeId: { in: officeIds } },
        { companyAssignments: { some: { company: { officeId: { in: officeIds } } } } },
      ],
    },
    select: { id: true },
  });
  return inOffice.map(u => u.id);
}

/**
 * فريق المشاهد في السيرفي: getManagerRoster + للتيم ليدر مندوبو فِرق المحافظات التي
 * يقودها (ProvinceRepAssignment) — ليدر المحافظة يرى سيرفي مندوبيه وإن لم يكن مديرهم
 * المعيَّن في UserManagerAssignment (طلب المستخدم 2026-12-23).
 */
async function surveyRoster(user) {
  const roster = await getManagerRoster(user);
  if (user?.role !== TEAM_LEADER_ROLE) return roster;
  const rows = await prisma.provinceRepAssignment.findMany({
    where: { isActive: true, team: { isActive: true, leaderUserId: user.id }, repUserId: { not: user.id } },
    select: { rep: { select: { id: true, displayName: true, username: true, linkedRepId: true } } },
  });
  const have = new Set(roster.reps.map(r => r.userId));
  const extra = [];
  for (const { rep } of rows) {
    if (!rep || have.has(rep.id)) continue;
    have.add(rep.id);
    extra.push({ userId: rep.id, name: rep.displayName || rep.username, linkedRepId: rep.linkedRepId, company: null });
  }
  return extra.length ? { ...roster, reps: [...roster.reps, ...extra] } : roster;
}

/** من يرى المدير سجلاتهم: فريقه (surveyRoster) + لموظف المكتب كل مكتبه. */
export async function viewerOwnerIds(user) {
  const roster = await surveyRoster(user);
  const ids = new Set(roster.reps.map(r => r.userId));
  if (OFFICE_WIDE_ROLES.has(user.role)) for (const id of await officeSurveyOwnerIds(user)) ids.add(id);
  return { roster, ids };
}

/**
 * الشركة الرئيسية والمحافظة لكل صاحب سجل — لتقسيم فلتر المندوبين.
 * المحافظة = فريق محافظة نشط هو فيه (أو يقوده)، وإلا «بغداد».
 */
export async function ownerGroups(userIds) {
  if (!userIds.length) return new Map();
  const [assignments, provAssign, led, users] = await Promise.all([
    prisma.userCompanyAssignment.findMany({
      where: { userId: { in: userIds } },
      select: { userId: true, isPrimary: true, company: { select: { name: true } } },
    }),
    prisma.provinceRepAssignment.findMany({
      where: { repUserId: { in: userIds }, isActive: true, team: { isActive: true } },
      select: { repUserId: true, team: { select: { province: { select: { name: true } } } } },
    }),
    prisma.provinceTeam.findMany({
      where: { leaderUserId: { in: userIds }, isActive: true },
      select: { leaderUserId: true, province: { select: { name: true } } },
    }),
    prisma.user.findMany({ where: { id: { in: userIds } }, select: { id: true, role: true } }),
  ]);
  const out = new Map(userIds.map(id => [id, { company: null, province: null, role: null }]));
  for (const u of users) out.get(u.id).role = u.role;
  for (const a of assignments) {
    const g = out.get(a.userId);
    if (a.company?.name && (a.isPrimary || !g.company)) g.company = a.company.name;
  }
  for (const a of provAssign) {
    const g = out.get(a.repUserId);
    if (!g.province && a.team?.province?.name) g.province = a.team.province.name;
  }
  for (const t of led) {
    const g = out.get(t.leaderUserId);
    if (!g.province && t.province?.name) g.province = t.province.name;
  }
  for (const g of out.values()) if (!g.province) g.province = 'بغداد';
  return out;
}
// END office-wide-survey

/** معرّف المنطقة القانوني (كتالوج السوبر أدمن + AreaAlias) لاسم منطقة واحد. */
async function resolveAreaId(name) {
  const trimmed = String(name ?? '').trim();
  if (!trimmed) return null;
  const r = await resolveAreaByName(trimmed);
  return r?.area.id ?? null;
}

/**
 * يحلّ دفعة أسماء مناطق خام إلى معرّفاتها القانونية دفعة واحدة (Promise.all) —
 * resolveAreaByName يُسلسل استدعاءاته داخلياً ويُفرِّغ لقطة كتالوج المناطق كلما
 * عاد عداد الاستدعاءات المتزامنة للصفر، فاستدعاؤها بالتتابع (await في حلقة)
 * بدل دفعة واحدة كان يعيد تحميل كتالوج المناطق كاملاً مع كل اسم.
 * @returns {Promise<Map<string, number>>} الاسم (مقلَّص الفراغات) → معرّف المنطقة
 */
export async function canonicalAreaIdMap(rawNames) {
  const unique = [...new Set(rawNames.map(n => String(n ?? '').trim()).filter(Boolean))];
  if (!unique.length) return new Map();
  const resolved = await Promise.all(unique.map(n => resolveAreaByName(n)));
  const map = new Map();
  unique.forEach((n, i) => { if (resolved[i]) map.set(n, resolved[i].area.id); });
  return map;
}

/**
 * كل أصحاب السجلات الآخرين (من أي مكتب) + معرّفات مناطق المندوب القانونية.
 * بلا مناطق مُعيَّنة → لا مشاركة (يرى سجلاته وحدها).
 * @returns {Promise<{ peerIds: Set<number>, areaIds: Set<number> }>}
 */
export async function resolveRepSharedScope(user, { ignoreMode = false } = {}) {
  const empty = { peerIds: new Set(), areaIds: new Set() };
  // التيم ليدر: «زملاؤه» = مندوبو فريقه (نفس قائمة العرض)، بلا تقييد بالمناطق —
  // يرى سجلاتهم كلها أصلاً، فكشف التكرار والدمج يشملها كلها (areaIds = null).
  if (user?.role === TEAM_LEADER_ROLE) {
    const roster = await surveyRoster(user);
    return { peerIds: new Set(roster.reps.map(r => r.userId).filter(id => id !== user.id)), areaIds: null };
  }
  if (user?.role !== FIELD_REP_ROLE) return empty;
  // المندوب في الوضع المستقل لا يرى زملاءه ولا يُنبَّه بأسمائهم (يسجّل من الصفر)
  if (!ignoreMode && (await surveyModeOf(user)) === 'independent') return empty;

  // 2026-12-09 (سيرفي 15-12): المشاركة لم تعد محصورة بالمكتب — المندوب يرى كل
  // الأسماء في مناطقه من أي مندوب/تيم ليدر/مكتب (المستخدم: «كل المكاتب متصلة»).
  // الحدّ الوحيد الباقي هو المنطقة: بلا مناطق مُعيَّنة → سجلاته وحدها.
  // + مناطق «للسيرفي فقط» التي اختارها بنفسه (RepSurveyExtraArea) — يرى أسماءها قبل الإضافة.
  // نفس مصادر خانة المنطقة (assignedSurveyAreaNames): مندوب المحافظة مناطقه من فريق محافظته لا من تعيين
  // مباشر، وبدونها يختار المنطقة ولا تُقترح عليه أسماؤها فيكرّرها (2026-12-29).
  const areaNames = [...new Set([...(await assignedSurveyAreaNames(user.id)), ...(await extraSurveyAreaNames(user.id))])];
  if (!areaNames.length) return empty;

  const nameToId = await canonicalAreaIdMap(areaNames);
  const areaIds = new Set(nameToId.values());
  if (areaIds.size === 0) return { peerIds: new Set(), areaIds };

  // كل من له سجلات في السيرفي (نشطاً أو معطَّلاً — المندوب الذي ترك العمل غالباً
  // هو صاحب سيرفي المنطقة التي ورثها الجديد)
  const peers = await prisma.repFieldSurveyEntry.findMany({
    where: { userId: { not: user.id } },
    distinct: ['userId'],
    select: { userId: true },
  });
  return { peerIds: new Set(peers.map(p => p.userId)), areaIds };
}

// ─── مناطق المندوب في السيرفي (طلب المستخدم 2026-12-21) ─────────────────────
// المندوب العلمي لا يكتب اسم منطقة جديداً: يختار من مناطقه المعيّنة، أو من منطقة موجودة
// أضافها «للسيرفي فقط» (RepSurveyExtraArea — لا تعيين ولا مبيعات).

async function extraSurveyAreaNames(userId) {
  const rows = await prisma.repSurveyExtraArea.findMany({ where: { userId }, select: { areaId: true } });
  if (!rows.length) return [];
  const areas = await prisma.area.findMany({ where: { id: { in: rows.map(r => r.areaId) } }, select: { name: true } });
  return areas.map(a => a.name.trim()).filter(Boolean);
}

/** مناطق المندوب المعيّنة: التعيينات الفعلية + مناطق مندوبه العلمي + مناطق محافظته (فرق المحافظات). */
async function assignedSurveyAreaNames(userId) {
  const [eff, prov, me] = await Promise.all([
    resolveEffectiveAreaNames(userId),
    provinceAreaIdsByUser([userId]),
    prisma.user.findUnique({ where: { id: userId }, select: { linkedRepId: true } }),
  ]);
  const provIds = prov.get(userId) ?? [];
  const [provAreas, repAreas] = await Promise.all([
    provIds.length ? prisma.area.findMany({ where: { id: { in: provIds }, needsReview: false }, select: { name: true } }) : [],
    me?.linkedRepId ? prisma.scientificRepArea.findMany({ where: { scientificRepId: me.linkedRepId }, select: { area: { select: { name: true } } } }) : [],
  ]);
  return [...new Set([...eff, ...provAreas.map(a => a.name), ...repAreas.map(r => r.area?.name)]
    .map(n => String(n ?? '').trim()).filter(n => n && n !== 'غير محدد'))];
}

/** GET /areas/mine — { assigned, extra, parents: { فرعية: رئيسيتها }, places: { اسم: { province, level } }, all: [{ name, province }] } لحقل المنطقة وزر «منطقة أخرى». */
export async function mySurveyAreas(user) {
  const sort = (l) => [...new Set(l)].sort((a, b) => a.localeCompare(b, 'ar'));
  const [assignedRaw, extraRaw, all, provinceRep, spell] = await Promise.all([
    // أسماء الخانة بكتابة السجلات نفسها، وصيغتا المنطقة الواحدة خيار واحد
    assignedSurveyAreaNames(user.id),
    extraSurveyAreaNames(user.id),
    prisma.area.findMany({
      where: { needsReview: false, NOT: { name: 'غير محدد' } },
      select: { name: true, adminLevel: true, province: { select: { name: true } }, parent: { select: { name: true } } },
      orderBy: { name: 'asc' },
    }),
    isProvinceSurveyRep(user.id),
    surveyAreaSpelling(),
  ]);
  const [assigned, extra] = [assignedRaw, extraRaw].map(l => [...new Set(l.map(n => spell(n, user.id)))]);
  const own = new Set(assigned.map(n => normalizeAreaName(n)));
  const seen = new Set();
  const allList = [];
  for (const a of all) {
    const k = normalizeAreaName(a.name);
    if (!k || seen.has(k)) continue;
    seen.add(k);
    allList.push({ name: a.name.trim(), province: a.province?.name ?? null, mine: own.has(k) });
  }
  const parentByKey = new Map();
  for (const a of all) if (a.parent) { const k = normalizeAreaName(a.name); if (!parentByKey.has(k)) parentByKey.set(k, a.parent.name.trim()); }
  const parents = {};
  for (const n of [...assigned, ...extra]) { const p = parentByKey.get(normalizeAreaName(n)); if (p) parents[n] = p; }
  // محافظة كل منطقة وتقسيمها الإداري — لترتيب خانة المنطقة: المركز ثم الأقضية ثم النواحي
  const rowOf = new Map();
  for (const a of all) {
    if (!rowOf.has(a.name.trim())) rowOf.set(a.name.trim(), a);
    const k = `~${normalizeAreaName(a.name)}`;
    if (!rowOf.has(k)) rowOf.set(k, a);
  }
  const places = {};
  for (const n of [...assigned, ...extra]) {
    const a = rowOf.get(n) ?? rowOf.get(`~${normalizeAreaName(n)}`);
    if (a?.province) places[n] = { province: a.province.name, level: areaLevel(a.name, a.province.name, a.adminLevel) };
  }
  return { parents, places, assigned: sort(assigned), extra: sort(extra.filter(n => !own.has(normalizeAreaName(n)))), all: allList, provinceRep };
}

/**
 * مندوب محافظة (غير بغداد)؟ طلب المستخدم 2026-12-23: يُلغى لهم حالياً زر «🗺️ منطقة أخرى»
 * وتبويب «التأكيدات».
 */
async function isProvinceSurveyRep(userId) {
  const members = await provinceIdsByMember();
  return members.has(userId);
}

async function existingAreaByName(name) {
  const key = normalizeAreaName(String(name ?? '').trim());
  if (!key) return null;
  const areas = await prisma.area.findMany({ where: { NOT: { name: 'غير محدد' } }, select: { id: true, name: true, needsReview: true } });
  const hits = areas.filter(a => normalizeAreaName(a.name) === key);
  return hits.find(a => !a.needsReview) ?? hits[0] ?? null;
}

/** POST /areas/extra { name } — منطقة موجودة للسيرفي فقط. */
export async function addExtraSurveyArea(user, body) {
  if (user?.role !== FIELD_REP_ROLE) throw new AppError('متاح للمندوب العلمي فقط', 403, 'FORBIDDEN');
  if (await isProvinceSurveyRep(user.id)) throw new AppError('«منطقة أخرى» غير متاحة لمندوبي المحافظات حالياً', 403, 'FORBIDDEN');
  const area = await existingAreaByName(body?.name);
  if (!area) throw new AppError('اختر منطقة موجودة من القائمة', 400, 'AREA_NOT_FOUND');
  await prisma.repSurveyExtraArea.upsert({
    where: { userId_areaId: { userId: user.id, areaId: area.id } },
    create: { userId: user.id, areaId: area.id },
    update: {},
  });
  console.log(`[survey-extra-area] user=${user.id} +«${area.name}» (id ${area.id}) — للسيرفي فقط`);
  return mySurveyAreas(user);
}

/** POST /areas/extra/remove { name } */
export async function removeExtraSurveyArea(user, body) {
  if (user?.role !== FIELD_REP_ROLE) throw new AppError('متاح للمندوب العلمي فقط', 403, 'FORBIDDEN');
  const key = normalizeAreaName(String(body?.name ?? '').trim());
  const rows = await prisma.repSurveyExtraArea.findMany({ where: { userId: user.id }, select: { areaId: true } });
  const areas = rows.length ? await prisma.area.findMany({ where: { id: { in: rows.map(r => r.areaId) } }, select: { id: true, name: true } }) : [];
  const ids = areas.filter(a => normalizeAreaName(a.name) === key).map(a => a.id);
  if (ids.length) await prisma.repSurveyExtraArea.deleteMany({ where: { userId: user.id, areaId: { in: ids } } });
  return mySurveyAreas(user);
}

/**
 * المندوب العلمي: اسم المنطقة يجب أن يكون من مناطقه أو من مناطق «للسيرفي فقط». يُرجع الكتابة
 * المعتمدة للمنطقة. غير المندوب (التيم ليدر/المدير) لا يُقيَّد هنا.
 */
async function assertRepSurveyArea(user, areaName) {
  // التيم ليدر: يُقيَّد فقط إن كان ليدر محافظة (طلب المستخدم 2026-12-23) — ليدر بغداد يكتب كالسابق
  if (user?.role === TEAM_LEADER_ROLE) {
    if (!(await isProvinceSurveyRep(user.id))) return areaName;
  } else if (user?.role !== FIELD_REP_ROLE) return areaName;
  const key = normalizeAreaName(String(areaName ?? '').trim());
  const allowed = [...(await assignedSurveyAreaNames(user.id)), ...(await extraSurveyAreaNames(user.id))];
  const hit = allowed.find(n => normalizeAreaName(n) === key);
  if (!hit) {
    throw new AppError(`«${String(areaName ?? '').trim()}» ليست من مناطقك — اختر منطقة من القائمة، أو اضغط «🗺️ منطقة أخرى» لإضافة منطقة موجودة للسيرفي فقط.`, 400, 'AREA_NOT_ALLOWED');
  }
  return hit;
}

/** هل معرّف منطقة معيَّن يقع ضمن نطاق مناطق المندوب؟ */
function scopeHasArea(scope, areaId) {
  if (scope.areaIds === null) return true; // التيم ليدر — كل مناطق فريقه
  return areaId != null && scope.areaIds.has(areaId);
}

/**
 * هل يرى/يعدّل هذا المندوبُ سجلاً ليس له؟ نعم إن كان لزميل مكتب في منطقة
 * (قانونياً) من مناطقه. يحلّ اسم منطقة السجل عند كل استدعاء — مناسب لمواضع
 * سجل واحد (دمج/تعديل)، لا لحلقة على مئات السجلات (استعمل canonicalAreaIdMap
 * دفعة واحدة هناك بدلاً منها).
 */
async function inSharedScope(scope, entry) {
  if (!scope.peerIds.has(entry.userId)) return false;
  const areaId = await resolveAreaId(entry.areaName);
  return scopeHasArea(scope, areaId);
}

// إزالة التكرار (بالتطبيع) دون حد — تُستعمل عند القراءة لتفادي رفض بيانات قديمة
function dedupeNames(list) {
  const out = [];
  const seen = new Set();
  for (const raw of Array.isArray(list) ? list : []) {
    const name = String(raw ?? '').trim().slice(0, 200);
    const k = plainKey(name);
    if (!name || seen.has(k)) continue;
    seen.add(k);
    out.push(name);
  }
  return out;
}

function cleanNearPharmacies(list) {
  const out = dedupeNames(list);
  if (out.length > MAX_NEAR_PHARMACIES) {
    throw new AppError(`عدد الصيدليات القريبة كبير جداً (الحد ${MAX_NEAR_PHARMACIES})`, 400, 'VALIDATION_ERROR');
  }
  return out;
}

// الارتباط القديم (parentId) يُدمج في قائمة الصيدليات قبل أي تعديل عليها
async function migrateLegacyParent(row) {
  if (!row.parentId) return row;
  const parent = await prisma.repFieldSurveyEntry.findUnique({ where: { id: row.parentId }, select: { name: true } });
  return { ...row, nearPharmacies: dedupeNames([...row.nearPharmacies, parent?.name]), parentId: null };
}

/**
 * الصيدليات القريبة المكتوبة مع طبيب ولا وجود لها كصيدلية مسجَّلة لدى هذا
 * المندوب تُنشأ الآن صفاً صيدلية حقيقياً (بموقع الطبيب نفسه لحظة تسجيله) — فتظهر
 * في خانة الصيدليات أيضاً. الربط بالاسم (pharmacyIds في listEntries) يلتقطها
 * تلقائياً بلا أي تغيير إضافي، لأنه مبني على تطابق الاسم لا على معرّف صريح.
 * المسجَّلة عند زميل في نفس المنطقة (ضمن نطاق المشاركة) لا تُنشأ ثانيةً: يُضاف
 * المندوب إلى confirmedByIds فيها فتُربط بطبيبه (2026-12-27).
 */
async function linkPeerPharmacies(userId, names, areaName) {
  const linked = new Set();
  if (!names.length) return linked;
  try {
    const owner = await prisma.user.findUnique({ where: { id: userId }, select: { id: true, role: true } });
    const scope = await resolveRepSharedScope(owner);
    if (!scope.peerIds.size) return linked;
    const wanted = new Set(names.map(plainKey));
    const peers = (await prisma.repFieldSurveyEntry.findMany({
      where: { kind: 'pharmacy', closedReason: null, userId: { in: [...scope.peerIds] } },
      select: { id: true, name: true, areaName: true },
      orderBy: { id: 'asc' },
    })).filter(p => wanted.has(plainKey(p.name)));
    if (!peers.length) return linked;
    const areaId = await resolveAreaId(areaName);
    if (areaId == null) return linked;
    const areaIds = await canonicalAreaIdMap(peers.map(p => p.areaName));
    for (const p of peers) {
      const k = plainKey(p.name);
      if (linked.has(k) || areaIds.get(String(p.areaName ?? '').trim()) !== areaId) continue;
      await prisma.repFieldSurveyEntry.update({ where: { id: p.id }, data: { confirmedByIds: { push: userId } } });
      linked.add(k);
    }
  } catch (err) {
    console.error('[rep-field-survey] link peer pharmacies failed', err?.message);
  }
  return linked;
}

async function ensureOwnPharmacies(userId, names, areaName, coords, { doctorOwnerId = userId, at } = {}) {
  if (!names.length) return 0;
  const holders = [...new Set([userId, doctorOwnerId])];
  const own = await prisma.repFieldSurveyEntry.findMany({
    // + صيدليته التي دُمجت في سجل زميل: لا تُنشأ ثانيةً، ولا صيدلية صاحب الطبيب إن كان الكاتب زميله
    where: { kind: 'pharmacy', OR: [{ userId: { in: holders } }, { confirmedByIds: { hasSome: holders } }] },
    select: { name: true },
  });
  const ownKeys = new Set(own.map(p => plainKey(p.name)));
  for (const k of await linkPeerPharmacies(userId, names.filter(n => !ownKeys.has(plainKey(n))), areaName)) ownKeys.add(k);
  let created = 0;
  for (const name of names) {
    const k = plainKey(name);
    if (ownKeys.has(k)) continue;
    ownKeys.add(k);
    try {
      await prisma.repFieldSurveyEntry.create({
        data: { userId, kind: 'pharmacy', name, areaName, notes: null, createdAt: at ?? undefined, ...coords },
      });
      created++;
    } catch (err) {
      console.error('[rep-field-survey] auto-create pharmacy failed', name, err?.message);
    }
  }
  return created;
}

/** زميل أضاف أسماء إلى سجل غيره: يُذكر في confirmedByIds، وبه يرتبط ما كتبه بهذا السجل في listEntries. */
async function creditWriter(entry, writerId) {
  if (writerId === entry.userId || (entry.confirmedByIds ?? []).includes(writerId)) return entry;
  return prisma.repFieldSurveyEntry.update({ where: { id: entry.id }, data: { confirmedByIds: { push: writerId } } });
}

/**
 * الأسماء المكررة: كل سجلات المندوب نفسه (بأي منطقة)، إضافة إلى سجلات زملاء
 * المكتب في نفس المنطقة المُدخَلة — فلا يُعيد مندوبان تسجيل نفس الطبيب في
 * «مدينة الصدر» كلٌّ على حِدة. تقييد مطابقة الزملاء بالمنطقة مقصود: نفس الاسم
 * في منطقة أخرى غالباً شخص آخر، والتنبيه عنه ضجيج.
 */
async function findNameMatches(user, kind, name, areaName, scope, notSameIds = null) {
  // المطابقة بالمفتاح القديم أو بالمفتاح الأوسع (بلا «ال» والمسافات) — كلاهما تنبيه فقط
  const oldKey = kind === 'doctor' ? doctorKey : plainKey;
  const key = oldKey(name), loose = surveyNameKey(name);
  // «لا، ليس هو» لأسماء عُرضت عليه أثناء الكتابة: لا يُسأل عنها ثانيةً
  const rejected = new Set((Array.isArray(notSameIds) ? notSameIds : []).map(Number));
  const candidateIds = [user.id, ...scope.peerIds];
  const rows = await prisma.repFieldSurveyEntry.findMany({
    where: { userId: { in: candidateIds }, kind },
    select: { id: true, userId: true, name: true, areaName: true, nearPharmacies: true, confirmedByIds: true, createdAt: true },
  });
  const nameMatches = rows.filter(e => !rejected.has(e.id) && (oldKey(e.name) === key || (loose && surveyNameKey(e.name) === loose)));
  if (!nameMatches.length) return [];

  // منطقة السجل الجديد + مناطق كل مرشّحي الزملاء تُحلّ دفعة واحدة إلى معرّفات
  // قانونية (لا بمقارنة نصّية خام) — فتطابق "اسم في نفس المنطقة فعلياً" حتى لو
  // اختلفت التهجئة بينهما بـ"ال" التعريف أو ة/ه أو دمج سابق في AreasPage.
  const newAreaId = await resolveAreaId(areaName);
  const peerCandidates = nameMatches.filter(e => e.userId !== user.id);
  const areaIdByName = peerCandidates.length ? await canonicalAreaIdMap(peerCandidates.map(e => e.areaName)) : new Map();

  const matches = nameMatches.filter(e => {
    if (e.userId === user.id) return true;
    if (!scope.peerIds.has(e.userId)) return false;
    const eAreaId = areaIdByName.get(String(e.areaName ?? '').trim());
    if (!areaName) return scopeHasArea(scope, eAreaId); // فحص أثناء الكتابة قبل اختيار المنطقة
    return eAreaId != null && eAreaId === newAreaId;
  });
  if (!matches.length) return [];

  const otherIds = [...new Set(matches.map(m => m.userId).filter(id => id !== user.id))];
  const owners = otherIds.length
    ? await prisma.user.findMany({ where: { id: { in: otherIds } }, select: { id: true, displayName: true, username: true } })
    : [];
  const ownerName = new Map(owners.map(o => [o.id, o.displayName || o.username]));

  return matches.map(e => ({
    id: e.id,
    name: e.name,
    areaName: e.areaName,
    nearPharmacies: e.nearPharmacies,
    repName: e.userId === user.id ? null : (ownerName.get(e.userId) ?? null),
    mine: e.userId === user.id || (e.confirmedByIds ?? []).includes(user.id),
    createdAt: e.createdAt,
  }));
}

/** فحص الاسم أثناء الكتابة: يكشف ما سجّله غيره بعد أن فتح المندوب الصفحة. */
export async function checkName(user, { kind, name, areaName } = {}) {
  assertFieldRep(user);
  const k = kind === 'pharmacy' ? 'pharmacy' : 'doctor';
  const clean = String(name ?? '').trim().slice(0, 200);
  if (surveyNameKey(clean).length < 2) return { matches: [] };
  return { matches: await findNameMatches(user, k, clean, String(areaName ?? '').trim(), await resolveRepSharedScope(user)) };
}

// ─── Create ──────────────────────────────────────────────────

/**
 * تسجيل طبيب في الأرشيف. الصيدليات القريبة (قائمة) تُربط بالطبيب الواحد.
 * - اسم مكرر في سجلاتك: يُرجع { duplicate, matches } ولا يحفظ، إلا مع allowDuplicate.
 * - mergeIntoId: يضيف الصيدليات إلى طبيب موجود لديك بدل إنشاء سجل ثانٍ.
 */
export async function createDoctorEntry(user, body) {
  assertFieldRep(user);
  const name = requireDoctorName(body?.name);
  const areaName = await surveyAreaName(await assertRepSurveyArea(user, body?.areaName));
  const coords = requireCoords(body);
  const nearPharmacies = cleanNearPharmacies([
    ...(Array.isArray(body?.nearPharmacies) ? body.nearPharmacies : []),
    body?.pharmacyName,
  ]);

  const scope = await resolveRepSharedScope(user);
  const mergeIntoId = Number(body?.mergeIntoId) || null;
  if (mergeIntoId) {
    const target = await prisma.repFieldSurveyEntry.findUnique({ where: { id: mergeIntoId } });
    // الدمج متاح مع طبيب زميل في منطقة مشتركة أيضاً — وهو المقصود أصلاً من
    // عرض التكرار عبر المكتب: اسم واحد بدل اسمين.
    if (!target || target.kind !== 'doctor' || (target.userId !== user.id && !(await inSharedScope(scope, target)))) {
      throw new AppError('الطبيب المراد الدمج معه غير موجود', 404, 'NOT_FOUND');
    }
    const base = await migrateLegacyParent(target);
    let entry = await prisma.repFieldSurveyEntry.update({
      where: { id: mergeIntoId },
      data: {
        nearPharmacies: cleanNearPharmacies([...base.nearPharmacies, ...nearPharmacies]),
        parentId: null,
        editedAt: new Date(),
        editedById: user.id,
      },
    });
    // الصيدلية الجديدة باسم من كتبها لا باسم صاحب الطبيب (2026-12-29)
    const before = new Set(target.userId === user.id ? [] : base.nearPharmacies.map(plainKey));
    const pharmaciesCreated = await ensureOwnPharmacies(user.id, entry.nearPharmacies.filter(p => !before.has(plainKey(p))), entry.areaName, {
      latitude: entry.latitude, longitude: entry.longitude, accuracy: entry.accuracy,
    }, { doctorOwnerId: target.userId, at: clientTime(body?.capturedAt) });
    entry = await creditWriter(entry, user.id);
    return { entry, merged: true, pharmaciesCreated };
  }

  if (!body?.allowDuplicate) {
    const matches = await findNameMatches(user, 'doctor', name, areaName, scope, body?.notSameIds);
    if (matches.length) return { duplicate: true, matches };
  }

  const entry = await prisma.repFieldSurveyEntry.create({
    data: {
      userId: user.id,
      kind: 'doctor',
      name,
      specialty: await surveySpecialty(body?.specialty),
      className: optionalText(body?.className, 100),
      areaName,
      notes: optionalText(body?.notes, 1000),
      phone: optionalPhone(body?.phone),
      photoUrl: optionalPhoto(body?.photoUrl),
      createdAt: clientTime(body?.capturedAt),
      nearPharmacies,
      ...coords,
    },
  });
  const pharmaciesCreated = await ensureOwnPharmacies(user.id, nearPharmacies, areaName, coords, { at: clientTime(body?.capturedAt) });
  return { entry, merged: false, pharmaciesCreated };
}

/**
 * تسجيل صيدلية + أطبائها القريبين في الأرشيف.
 * طبيب مسجَّل لديك بنفس الاسم يُربط بهذه الصيدلية (بدون تغيير موقعه) بدل التكرار.
 * الطبيب الجديد يرث موقع الصيدلية الملتقط لحظة التسجيل.
 */
export async function createPharmacyEntry(user, body) {
  assertFieldRep(user);
  const name = requirePharmacyName(body?.name);
  const areaName = await surveyAreaName(await assertRepSurveyArea(user, body?.areaName));
  const notes = optionalText(body?.notes, 1000);
  const coords = requireCoords(body);

  if (!body?.allowDuplicate) {
    const scope = await resolveRepSharedScope(user);
    const matches = await findNameMatches(user, 'pharmacy', name, areaName, scope, body?.notSameIds);
    if (matches.length) return { duplicate: true, matches };
  }

  const pharmacy = await prisma.repFieldSurveyEntry.create({
    data: {
      userId: user.id, kind: 'pharmacy', name, areaName, notes,
      phone: optionalPhone(body?.phone), photoUrl: optionalPhoto(body?.photoUrl),
      createdAt: clientTime(body?.capturedAt), ...coords,
    },
  });
  const { nearbyCount, counts } = await attachNearbyDoctors(user.id, name, areaName, coords, body?.doctors, { at: clientTime(body?.capturedAt) });
  return { entry: pharmacy, nearbyCount, nearby: counts };
}

/**
 * الطبيب المكتوب مع صيدلية وهو مسجَّل لدى زميل في المنطقة نفسها (نطاق المشاركة نفسه).
 * كلمة واحدة («احمد») لا تحدد طبيباً. وإن كان مكرراً لدى الزملاء فالأقرب موقعاً ثم الأقدم.
 * @returns {Promise<(name: string) => object | null>}
 */
async function peerDoctorFinder(ownerId, wanted, areaName, coords) {
  const none = () => null;
  const keys = new Set(wanted.filter(d => cleanDoctorName(d.name).split(/\s+/).length > 1).map(d => surveyNameKey(d.name)));
  if (!keys.size) return none;
  try {
    const owner = await prisma.user.findUnique({ where: { id: ownerId }, select: { id: true, role: true } });
    const scope = await resolveRepSharedScope(owner);
    const areaId = scope.peerIds.size ? await resolveAreaId(areaName) : null;
    if (areaId == null) return none;
    const names = await prisma.repFieldSurveyEntry.findMany({
      where: { kind: 'doctor', closedReason: null, OR: [{ userId: { in: [...scope.peerIds] } }, { confirmedByIds: { has: ownerId } }] },
      select: { id: true, name: true, areaName: true },
    });
    const same = names.filter(p => keys.has(surveyNameKey(p.name)));
    const areaIds = await canonicalAreaIdMap(same.map(p => p.areaName));
    const ids = same.filter(p => areaIds.get(String(p.areaName ?? '').trim()) === areaId).map(p => p.id);
    if (!ids.length) return none;
    const far = p => distanceMeters(coords.latitude, coords.longitude, p.latitude, p.longitude) ?? Infinity;
    const rows = (await prisma.repFieldSurveyEntry.findMany({ where: { id: { in: ids } } })).sort((a, b) => far(a) - far(b) || a.id - b.id);
    return name => rows.find(p => surveyNameKey(p.name) === surveyNameKey(name)) ?? null;
  } catch (err) {
    console.error('[rep-field-survey] find peer doctors failed', err?.message);
    return none;
  }
}

/** السجلات التي اختارها المستخدم بمعرّفها: سجلاته، وما أكّده، وسجلات الزملاء في نطاقه فقط. */
async function pickedDoctors(ownerId, ids) {
  const out = new Map();
  if (!ids.length) return out;
  const rows = await prisma.repFieldSurveyEntry.findMany({ where: { id: { in: ids.slice(0, 100) }, kind: 'doctor' } });
  const owner = await prisma.user.findUnique({ where: { id: ownerId }, select: { id: true, role: true } });
  const scope = await resolveRepSharedScope(owner);
  for (const r of rows) {
    if (r.userId === ownerId || (r.confirmedByIds ?? []).includes(ownerId) || await inSharedScope(scope, r)) out.set(r.id, r);
  }
  return out;
}

/**
 * يربط/ينشئ أطباء قرب صيدلية تحت حساب ownerId (عند تسجيل صيدلية جديدة أو
 * تعديل صيدلية قائمة). طبيب مسجَّل لدى المالك بنفس الاسم تُضاف إليه الصيدلية
 * (بلا تغيير موقعه) بدل التكرار، وكذلك المسجَّل لدى زميل في منطقة الصيدلية نفسها
 * (طلب المستخدم 2026-12-28)؛ الطبيب الجديد يرث منطقة الصيدلية وموقعها.
 * ownerId = كاتب الأطباء: لو كانت الصيدلية لزميله (pharmacyOwnerId) فالجدد باسمه هو
 * لا باسم الزميل (2026-12-29)، وطبيب الزميل بنفس الاسم يُربط ولا يُكرَّر.
 * at = وقت الكتابة على الهاتف (الإرسال المؤجَّل قد يصل بعد ساعات).
 */
async function attachNearbyDoctors(ownerId, pharmacyName, areaName, coords, doctorsInput, { pharmacyOwnerId = ownerId, at } = {}) {
  const nearbyInput = [];
  const seenKeys = new Set();
  for (const d of Array.isArray(doctorsInput) ? doctorsInput : []) {
    const dName = stripDoctorPrefix(d?.name).slice(0, 200);
    if (!dName) continue;
    const entryId = Number.isInteger(d?.entryId) ? d.entryId : null;
    const k = entryId ? `#${entryId}` : doctorKey(dName);
    if (seenKeys.has(k)) continue;
    seenKeys.add(k);
    // اختصاص قديم جاء مع سجل مختار لا يُفشل الحفظ (السجل يبقى على ما هو)
    const specialty = await surveySpecialty(d?.specialty).catch(err => { if (entryId) return null; throw err; });
    nearbyInput.push({ entryId, name: dName, specialty, className: optionalText(d?.className, 100) });
  }
  const counts = { created: 0, linkedOwn: 0, linkedPeer: 0, failed: 0 };
  if (!nearbyInput.length) return { nearbyCount: 0, counts };

  const ownDoctors = await prisma.repFieldSurveyEntry.findMany({ where: { userId: ownerId, kind: 'doctor' } });
  const hostDoctors = pharmacyOwnerId === ownerId ? [] : await prisma.repFieldSurveyEntry.findMany({ where: { userId: pharmacyOwnerId, kind: 'doctor' } });
  const isOwn = (o, d) => doctorKey(o.name) === doctorKey(d.name) || surveyNameKey(o.name) === surveyNameKey(d.name);
  const pickedOf = await pickedDoctors(ownerId, nearbyInput.map(d => d.entryId).filter(Boolean));
  const peerOf = await peerDoctorFinder(ownerId, nearbyInput.filter(d => !pickedOf.has(d.entryId) && !ownDoctors.some(o => isOwn(o, d))), areaName, coords);
  for (const d of nearbyInput) {
    try {
      // ما اختاره بنفسه من الاقتراحات يُربط هو، وإلا فبالاسم
      const picked = pickedOf.get(d.entryId);
      const own = picked ? (picked.userId === ownerId ? picked : null) : ownDoctors.find(o => isOwn(o, d));
      const peer = own ? null : picked ?? hostDoctors.find(o => isOwn(o, d)) ?? peerOf(d.name);
      if (peer) {
        const base = await migrateLegacyParent(peer);
        await prisma.repFieldSurveyEntry.update({
          where: { id: peer.id },
          data: {
            nearPharmacies: dedupeNames([...base.nearPharmacies, pharmacyName]), parentId: null, editedAt: new Date(), editedById: ownerId,
            // يُكمَّل الناقص فقط، ولا يُستبدل ما كتبه صاحب السجل
            ...(!peer.specialty && d.specialty ? { specialty: d.specialty } : {}), ...(!peer.className && d.className ? { className: d.className } : {}),
            ...((peer.confirmedByIds ?? []).includes(ownerId) ? {} : { confirmedByIds: { push: ownerId } }),
          },
        });
        counts.linkedPeer++;
      } else if (own) {
        const base = await migrateLegacyParent(own);
        await prisma.repFieldSurveyEntry.update({
          where: { id: own.id },
          data: { nearPharmacies: dedupeNames([...base.nearPharmacies, pharmacyName]), parentId: null, editedAt: new Date() },
        });
        counts.linkedOwn++;
      } else {
        const doctor = await prisma.repFieldSurveyEntry.create({
          data: {
            userId: ownerId,
            kind: 'doctor',
            name: d.name,
            specialty: d.specialty,
            className: d.className,
            areaName,
            nearPharmacies: [pharmacyName],
            createdAt: at ?? undefined,
            ...coords,
          },
        });
        ownDoctors.push(doctor);
        counts.created++;
      }
    } catch (err) {
      counts.failed++;
      console.error('[rep-field-survey] nearby doctor failed', d.name, err?.message);
    }
  }
  return { nearbyCount: nearbyInput.length, counts };
}

// ─── سجل التأكيدات والتعديلات (RepFieldSurveyConfirmation) ───────────────────
const OWN_EDIT_GRACE_MS = 24 * 60 * 60 * 1000;
const TRACKED_FIELDS = ['name', 'areaName', 'notes', 'specialty', 'className', 'nearPharmacies', 'phone', 'photoUrl', 'closedReason'];
const sameVal = (a, b) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

/** الفرق بين السجل الحالي والقيم الجديدة: { field: { from, to } } — الموقع كحقل واحد. */
function diffEntry(current, data) {
  const out = {};
  for (const k of TRACKED_FIELDS) {
    if (data[k] === undefined) continue;
    const from = k === 'nearPharmacies' ? (current.nearPharmacies ?? []) : (current[k] ?? null);
    const to = data[k] ?? null;
    if (!sameVal(from, to)) out[k] = { from, to };
  }
  if (data.latitude !== undefined) {
    const d = distanceMeters(current.latitude, current.longitude, data.latitude, data.longitude);
    if (d == null || d > 1) {
      out.location = {
        from: { latitude: current.latitude, longitude: current.longitude, accuracy: current.accuracy },
        to: { latitude: data.latitude, longitude: data.longitude, accuracy: data.accuracy },
        distanceM: d == null ? null : Math.round(d),
      };
    }
  }
  return out;
}

async function logConfirmation({ entry, userId, source, changes, coords, at }) {
  const hasChanges = changes && Object.keys(changes).length > 0;
  const d = coords ? distanceMeters(coords.latitude, coords.longitude, entry.latitude, entry.longitude) : null;
  try {
    return await prisma.repFieldSurveyConfirmation.create({
      data: {
        entryId: entry.id,
        entryOwnerId: entry.userId,
        userId,
        kind: entry.kind,
        entryName: entry.name,
        areaName: entry.areaName,
        latitude: coords?.latitude ?? null,
        longitude: coords?.longitude ?? null,
        accuracy: coords?.accuracy ?? null,
        distanceM: d == null ? null : Math.round(d),
        source,
        changes: hasChanges ? changes : undefined,
        reviewStatus: hasChanges ? 'pending' : 'none',
        createdAt: at ?? undefined,
      },
    });
  } catch (err) {
    // السجل نفسه حُفظ — فشل الأثر لا يُفشل عمل المندوب
    console.error('[rep-field-survey] confirmation log failed', entry.id, err?.message);
    return null;
  }
}

const editTitle = (old, changes) => `سيرفي المندوب: «${old.name}» ${[
  changes.name && `← «${changes.name.to}»`, changes.areaName && `المنطقة ← ${changes.areaName.to}`, changes.specialty && `الاختصاص ← ${changes.specialty.to ?? 'بلا'}`,
].filter(Boolean).join('، ')}`;

// ─── Update ──────────────────────────────────────────────────

/**
 * تعديل سجل يملكه المندوب نفسه فقط. الحقل الذي لا يُرسَل يبقى كما هو.
 * - تغيير اسم الصيدلية يُحدِّث الأطباء الذين يذكرونها.
 * - تعديل منطقة الصيدلية أو موقعها يسري إلى الأطباء المرتبطين بها بالطريقة القديمة فقط.
 */
export async function updateEntry(user, entryId, body, { skipLog = false, at = null } = {}) {
  const isManager = user?.role !== FIELD_REP_ROLE && VIEWER_ROLES.has(user?.role);
  if (!isManager) assertFieldRep(user);
  const current = await prisma.repFieldSurveyEntry.findUnique({ where: { id: entryId } });
  if (!current) throw new AppError('السجل غير موجود أو لا تملك صلاحية تعديله', 404, 'NOT_FOUND');
  if (isManager) {
    // المدير ينزل للميدان أيضاً فيعدّل كالمندوب تماماً — لكن على سجلات مندوبي
    // فريقه فقط (نفس قائمة العرض)، والأدمن الكل
    // + سجلاته هو (التيم ليدر يسجّل بنفسه)
    if (user.role !== 'admin' && current.userId !== user.id) {
      const { ids } = await viewerOwnerIds(user);
      if (!ids.has(current.userId)) {
        throw new AppError('السجل غير موجود أو لا تملك صلاحية تعديله', 404, 'NOT_FOUND');
      }
    }
  } else if (current.userId !== user.id && !(current.confirmedByIds ?? []).includes(user.id)) {
    const scope = await resolveRepSharedScope(user);
    if (!(await inSharedScope(scope, current))) {
      throw new AppError('السجل غير موجود أو لا تملك صلاحية تعديله', 404, 'NOT_FOUND');
    }
  }
  // السجل نفسه يبقى لمالكه، أما الأسماء **الجديدة** المكتوبة معه (أطباء الصيدلية،
  // صيدليات الطبيب) فباسم المندوب الذي كتبها: كانت تُسجَّل للمالك فيظهر مندوب مجاز
  // كأنه سجّلها (2026-12-29). تعديل الإدارة يبقى تحت المالك (المدير لا يملك سجلات).
  const ownerId = current.userId;
  const writerId = user.id && FIELD_CREATOR_ROLES.has(user.role) ? user.id : ownerId;

  const data = { editedAt: new Date(), editedById: user.id };
  if (body?.name !== undefined) {
    data.name = current.kind === 'doctor' ? requireDoctorName(body.name) : requirePharmacyName(body.name);
  }
  if (body?.areaName !== undefined) {
    // النموذج يرسل الاسم كما هو: لا يُعدّ توحيد كتابته تعديلاً يحتاج مراجعة
    data.areaName = normAreaText(body.areaName) === normAreaText(current.areaName) ? current.areaName : await surveyAreaName(await assertRepSurveyArea(user, body.areaName));
  }
  if (body?.notes !== undefined) data.notes = optionalText(body.notes, 1000);
  if (body?.phone !== undefined) data.phone = optionalPhone(body.phone);
  if (body?.photoUrl !== undefined) data.photoUrl = optionalPhoto(body.photoUrl);
  if (body?.closedReason !== undefined) {
    data.closedReason = optionalCloseReason(body.closedReason);
    data.closedAt = data.closedReason ? new Date() : null;
    data.closedById = data.closedReason ? user.id : null;
  }
  if (current.kind === 'doctor') {
    if (body?.specialty !== undefined) data.specialty = await surveySpecialty(body.specialty, current.specialty);
    if (body?.className !== undefined) data.className = optionalText(body.className, 100);
    if (body?.nearPharmacies !== undefined) {
      data.nearPharmacies = cleanNearPharmacies(body.nearPharmacies);
      data.parentId = null;
    }
  }
  if (body?.latitude !== undefined || body?.longitude !== undefined) {
    Object.assign(data, requireCoords(body));
  }

  // ما تغيّر فعلاً (قبل/بعد) — يُسجَّل للمراجعة إن كان المُعدِّل مندوباً
  const changes = diffEntry(current, data);
  const dated = Object.keys(changes).filter(k => k !== 'nearPharmacies' && k !== 'closedReason');
  if (dated.length) data.fieldDates = { ...current.fieldDates, ...Object.fromEntries(dated.map(k => [k, (at ?? new Date()).toISOString()])) };

  let row = await prisma.$transaction(async tx => {
    const updated = await tx.repFieldSurveyEntry.update({ where: { id: entryId }, data });
    if (current.kind === 'pharmacy') {
      // الأطباء المرتبطون بالطريقة القديمة (parentId) يتبعون الصيدلية في منطقتها وموقعها
      if (data.areaName !== undefined) {
        await tx.repFieldSurveyEntry.updateMany({ where: { parentId: entryId }, data: { areaName: data.areaName } });
      }
      if (data.latitude !== undefined) {
        await tx.repFieldSurveyEntry.updateMany({
          where: { parentId: entryId, latitude: current.latitude, longitude: current.longitude },
          data: { latitude: data.latitude, longitude: data.longitude, accuracy: data.accuracy },
        });
      }
      // تغيير الاسم يُحدِّث الأطباء الذين يذكرون الصيدلية بالاسم القديم
      if (data.name !== undefined && plainKey(data.name) !== plainKey(current.name)) {
        const owned = await tx.repFieldSurveyEntry.findMany({
          // + أطباء الزملاء الذين أكّدوا الصيدلية وأضافوا أطباءها في المنطقة نفسها
          where: { kind: 'doctor', OR: [{ userId: ownerId }, { userId: { in: current.confirmedByIds ?? [] }, areaName: current.areaName }] },
          select: { id: true, nearPharmacies: true },
        });
        for (const d of owned) {
          if (!d.nearPharmacies.some(p => plainKey(p) === plainKey(current.name))) continue;
          const renamed = dedupeNames(d.nearPharmacies.map(p => (plainKey(p) === plainKey(current.name) ? data.name : p)));
          await tx.repFieldSurveyEntry.update({ where: { id: d.id }, data: { nearPharmacies: renamed } });
        }
      }
    }
    return updated;
  });

  let pharmaciesCreated = 0;
  if (current.kind === 'doctor' && data.nearPharmacies !== undefined) {
    const before = new Set(writerId === ownerId ? [] : current.nearPharmacies.map(plainKey));
    const added = row.nearPharmacies.filter(p => !before.has(plainKey(p)));
    pharmaciesCreated = await ensureOwnPharmacies(writerId, added, row.areaName, {
      latitude: row.latitude, longitude: row.longitude, accuracy: row.accuracy,
    }, { doctorOwnerId: ownerId, at });
    if (added.length) row = await creditWriter(row, writerId);
  }
  // إضافة أطباء قرب صيدلية قائمة من نافذة التعديل — بالاسم والمنطقة والموقع
  // بعد التعديل (لو غُيّر اسم الصيدلية في نفس الحفظ يُربط الطبيب بالاسم الجديد)
  let nearby = null;
  if (current.kind === 'pharmacy' && Array.isArray(body?.addDoctors) && body.addDoctors.length) {
    nearby = (await attachNearbyDoctors(writerId, row.name, row.areaName, {
      latitude: row.latitude, longitude: row.longitude, accuracy: row.accuracy,
    }, body.addDoctors, { pharmacyOwnerId: ownerId, at })).counts;
    row = await creditWriter(row, writerId);
  }
  if (nearby?.created || nearby?.linkedOwn || nearby?.linkedPeer) {
    changes.addedDoctors = { from: null, to: (body.addDoctors ?? []).map(d => String(d?.name ?? '').trim()).filter(Boolean) };
  }

  // تعديل مندوب/تيم ليدر من نافذة التعديل (لا من التأكيد — ذاك يُسجَّل في confirmEntry):
  // على سجل زميل، أو على سجله بعد مرور يوم على إنشائه (تصحيح فوري لخطأ إملائي
  // في سجل أنشأه للتو لا يُغرق طابور المراجعة).
  if (!skipLog && FIELD_CREATOR_ROLES.has(user?.role) && Object.keys(changes).length
    && (current.userId !== user.id || Date.now() - new Date(current.createdAt).getTime() > OWN_EDIT_GRACE_MS)) {
    await logConfirmation({
      entry: current, userId: user.id, source: 'edit', changes,
      coords: data.latitude !== undefined ? { latitude: data.latitude, longitude: data.longitude, accuracy: data.accuracy } : null,
    });
  }
  // اسم أو منطقة أو اختصاص صحّحته الإدارة يُعتمد في «قاعدة الزبائن»؛ تعديل المندوب ينتظر اعتماده (reviewConfirmation)
  let published;
  const fixed = ['name', 'areaName', 'specialty'].filter(k => changes[k]);
  if (!skipLog && fixed.length && canRenameAreas(user)) {
    published = await publishToRegistry(user, {
      action: 'survey-edit', keep: row, title: editTitle(current, changes), before: { fields: Object.fromEntries(fixed.map(k => [k, current[k]])) },
    });
  }
  return { entry: row, pharmaciesCreated, nearby, changes, published };
}

// ─── Read ────────────────────────────────────────────────────

/**
 * سيرفي المندوب: المندوب يرى سجلاته + سجلات زملاء مكتبه في المناطق التي يعمل
 * عليها هو (resolveRepSharedScope). المدير يرى سجلات مندوبي فريقه (نفس قائمة
 * getManagerRoster المستخدمة في تحليل الكولات)، ويمكنه التصفية بمندوب.
 */
export async function listEntries(user, { repUserId = null, kind = null } = {}) {
  let userIds = null; // null = كل المستخدمين (أدمن فقط)
  let reps = [];
  let scope = null;   // نطاق المشاركة — للمندوب فقط

  let mode = 'shared';
  if (user.role === FIELD_REP_ROLE) {
    mode = await surveyModeOf(user);
    scope = await resolveRepSharedScope(user);
    userIds = [user.id, ...scope.peerIds];
  } else if (VIEWER_ROLES.has(user.role)) {
    if (user.role !== 'admin') {
      const { roster, ids } = await viewerOwnerIds(user);
      reps = roster.reps;
      // موظف المكتب: + كل من سجّل في مكتبه (يُكمَّل اسمه أدناه من ownerName)
      const inRoster = new Set(reps.map(r => r.userId));
      reps = [...reps, ...[...ids].filter(id => !inRoster.has(id)).map(id => ({ userId: id, name: null, company: null }))];
      userIds = reps.map(r => r.userId);
      // التيم ليدر يرى ما سجّله بنفسه أيضاً، ويظهر اسمه أول فلتر المندوبين
      if (user.role === TEAM_LEADER_ROLE && !userIds.includes(user.id)) {
        userIds = [user.id, ...userIds];
        reps = [{ userId: user.id, name: user.displayName || user.username || 'أنا', company: null }, ...reps];
      }
    }
  } else {
    throw new AppError('لا تملك صلاحية عرض هذا السيرفي', 403, 'FORBIDDEN');
  }

  const teamIds = userIds; // قبل التضييق بمندوب واحد — لقائمة الفلتر
  if (repUserId) {
    if (userIds && !userIds.includes(repUserId)) {
      throw new AppError('هذا المندوب ليس ضمن فريقك', 403, 'FORBIDDEN');
    }
    userIds = [repUserId];
  }

  const where = {
    // المندوب: + سجل دُمج فيه سجله (صار مؤكِّداً له)، وإلا اختفى عمله من شاشته
    ...(userIds ? (scope ? { OR: [{ userId: { in: userIds } }, { confirmedByIds: { has: user.id } }] } : { userId: { in: userIds } }) : {}),
    ...(kind ? { kind } : {}),
  };

  const allRows = userIds && userIds.length === 0 ? [] : await prisma.repFieldSurveyEntry.findMany({
    where,
    orderBy: { createdAt: 'desc' },
    include: { parent: { select: { name: true } } },
  });
  const spell = await surveyAreaSpelling();
  for (const r of allRows) r.areaName = spell(r.areaName, r.userId);

  // من سجلات الزملاء لا يظهر إلا ما يقع في مناطق هذا المندوب (بالمعرّف القانوني
  // لا بمقارنة نصّية — راجع canonicalAreaIdMap) — سجلاته هو تظهر كاملة مهما
  // كانت منطقتها (قد تكون سجّل في منطقة قبل نقلها عنه). الأسماء الخام تُحلّ
  // دفعة واحدة هنا بدل استدعاء inSharedScope لكل صفّ (كان سيعيد تحميل كتالوج
  // المناطق مع كل صفّ).
  const peerAreaIdByName = scope
    ? await canonicalAreaIdMap(allRows.filter(r => r.userId !== user.id).map(r => r.areaName))
    : new Map();
  const rows = scope
    ? allRows.filter(r => r.userId === user.id || (r.confirmedByIds ?? []).includes(user.id) || scopeHasArea(scope, peerAreaIdByName.get(String(r.areaName ?? '').trim())))
    : allRows;

  // لتشخيص «لا تظهر لي أسماء مسجَّلة»: الوضع وعدد المناطق وما وصله من أسماء غيره
  if (scope) console.log(`[survey-scope] user=${user.id} mode=${mode} areas=${scope.areaIds?.size ?? 'all'} own=${rows.filter(r => r.userId === user.id).length} peers=${rows.filter(r => r.userId !== user.id).length}`);

  // «قائمة منطقتي»: ما أنجزه هذا المستخدم اليوم (بتوقيت بغداد) — أكّده، أو علّمه
  // مغلقاً، أو عدّله، أو سجّله بنفسه اليوم.
  // أثناء حملة السيرفي: «المنجز» من بداية الحملة، وإلا من بداية اليوم
  const campaign = await activeCampaign();
  const dayStart = campaign?.startsAt ?? baghdadDayStart();
  const doneToday = new Set((await prisma.repFieldSurveyConfirmation.findMany({
    where: { userId: user.id, createdAt: { gte: dayStart } },
    select: { entryId: true },
  })).map(c => c.entryId));

  // المندوب: سجلات الزملاء/السابقين تُعلَّم hidden (تُرسَل للاقتراحات فقط) حتى
  // يؤكّدها أو يعدّلها أو ينجزها — راجع isHidePeerNamesOn
  const hidePeers = !!scope && user.role === FIELD_REP_ROLE && mode === 'shared' && await isHidePeerNamesOn();
  const isHidden = r => hidePeers && r.userId !== user.id
    && !(r.confirmedByIds ?? []).includes(user.id)
    && r.editedById !== user.id
    && !doneToday.has(r.id);

  // صيدليات كل مندوب بمفتاح الاسم — لربط الطبيب بالصيدليات المسجَّلة فعلاً
  const pharmaIdsByKey = new Map();
  for (const r of rows) {
    if (r.kind !== 'pharmacy') continue;
    const k = `${r.userId}|${plainKey(r.name)}`;
    pharmaIdsByKey.set(k, [...(pharmaIdsByKey.get(k) ?? []), r.id]);
    // صيدلية دُمجت من عدة مندوبين: أطباء كل واحد منهم يتبعونها
    for (const id of r.confirmedByIds ?? []) {
      const c = `${id}|${plainKey(r.name)}`;
      pharmaIdsByKey.set(c, [...(pharmaIdsByKey.get(c) ?? []), r.id]);
    }
  }

  const peopleIds = [...new Set([
    ...rows.map(r => r.userId),
    ...rows.map(r => r.editedById).filter(Boolean),
    ...rows.flatMap(r => r.confirmedByIds ?? []),
  ])];
  const people = peopleIds.length
    ? await prisma.user.findMany({ where: { id: { in: peopleIds } }, select: { id: true, displayName: true, username: true } })
    : [];
  const ownerName = new Map(people.map(o => [o.id, o.displayName || o.username]));

  // قائمة المندوبين للفلتر: للمدير فريقه، وللمندوب نفسه + زملاء المكتب الذين
  // يشاركونه مناطقه (مع شركة كلٍّ منهم — فالزملاء قد يكونون على شركات مختلفة).
  let repsOut = reps.map(r => ({ userId: r.userId, name: r.name ?? ownerName.get(r.userId) ?? null, company: r.company?.name ?? null }));
  if (!scope) {
    // الفلتر يعرض فقط من شارك فعلاً في إدخال السيرفي (له سجل واحد على الأقل)
    const contributors = teamIds && teamIds.length
      ? new Set((await prisma.repFieldSurveyEntry.findMany({
        where: { userId: { in: teamIds } }, distinct: ['userId'], select: { userId: true },
      })).map(o => o.userId))
      : new Set();
    repsOut = repsOut.filter(r => contributors.has(r.userId));
    // أسماء من خارج الفريق (موظف المكتب) لم تُحمَّل في people لأن لا سجلات لها بعد
    const missing = repsOut.filter(r => !r.name).map(r => r.userId);
    if (missing.length) {
      const extra = await prisma.user.findMany({ where: { id: { in: missing } }, select: { id: true, displayName: true, username: true } });
      const nm = new Map(extra.map(u => [u.id, u.displayName || u.username]));
      repsOut = repsOut.map(r => (r.name ? r : { ...r, name: nm.get(r.userId) ?? '—' }));
    }
    // تقسيم الفلتر حسب الشركة الرئيسية والمحافظة/بغداد
    const groups = await ownerGroups(repsOut.map(r => r.userId));
    repsOut = repsOut
      .map(r => {
        const g = groups.get(r.userId);
        return { ...r, company: g?.company ?? r.company, province: g?.province ?? 'بغداد', role: g?.role ?? null };
      })
      // داخل كل شركة: بغداد أولاً ثم باقي المحافظات، ثم بالاسم
      .sort((a, b) => {
        if (a.userId === user.id) return -1;
        if (b.userId === user.id) return 1;
        const pa = a.province === 'بغداد' ? '' : a.province, pb = b.province === 'بغداد' ? '' : b.province;
        return pa.localeCompare(pb, 'ar') || String(a.name).localeCompare(String(b.name), 'ar');
      });
  }
  if (scope) {
    const visibleOwnerIds = [...new Set(rows.filter(r => !isHidden(r)).map(r => r.userId))];
    const companyRows = visibleOwnerIds.length
      ? await prisma.userCompanyAssignment.findMany({
        where: { userId: { in: visibleOwnerIds }, isPrimary: true },
        select: { userId: true, company: { select: { name: true } } },
      })
      : [];
    const companyOf = new Map(companyRows.map(c => [c.userId, c.company?.name ?? null]));
    repsOut = visibleOwnerIds
      .map(id => ({ userId: id, name: ownerName.get(id) ?? '—', company: companyOf.get(id) ?? null }))
      .sort((a, b) => (a.userId === user.id ? -1 : b.userId === user.id ? 1 : a.name.localeCompare(b.name, 'ar')));
  }

  const areaLinks = await areaLinksFor(rows.map(r => r.areaName));
  return {
    entries: rows.map(r => {
      const isDoctor = r.kind === 'doctor';
      // الصيدليات القريبة = المخزَّنة + الصيدلية القديمة المرتبطة بالمعرّف (إن وُجدت)
      const nearPharmacies = isDoctor ? dedupeNames([...r.nearPharmacies, r.parent?.name]) : [];
      const pharmacyIds = isDoctor ? [...new Set([
        ...(r.parentId ? [r.parentId] : []),
        // + صيدليات المندوبين الذين دُمجت سجلاتهم في هذا الطبيب
        ...nearPharmacies.flatMap(p => [r.userId, ...(r.confirmedByIds ?? [])].flatMap(u => pharmaIdsByKey.get(`${u}|${plainKey(p)}`) ?? [])),
      ])] : [];
      return {
        id:           r.id,
        userId:       r.userId,
        repName:      ownerName.get(r.userId) ?? null,
        kind:         r.kind,
        name:         r.name,
        specialty:    r.specialty,
        className:    r.className,
        areaName:     r.areaName,
        notes:        r.notes,
        phone:        r.phone,
        photoUrl:     r.photoUrl,
        closedReason: r.closedReason,
        closedAt:     r.closedAt,
        latitude:     r.latitude,
        longitude:    r.longitude,
        accuracy:     r.accuracy,
        locationAt:   new Date(fieldAt(r, 'location')).toISOString(),
        nearPharmacies,
        pharmacyIds,
        createdAt:    r.createdAt,
        editedAt:     r.editedAt,
        editedByName: r.editedById ? (ownerName.get(r.editedById) ?? null) : null,
        confirmedByNames: (r.confirmedByIds ?? []).map(id => (id === user.id ? 'أنا' : ownerName.get(id) ?? '—')),
        confirmedByMe: (r.confirmedByIds ?? []).includes(user.id),
        doneToday:    doneToday.has(r.id) || (r.userId === user.id && r.createdAt >= dayStart),
        // التعديل متاح للمالك ولزملاء المكتب في مناطقه المشتركة، وللمدير على
        // سجلات فريقه. rows أصلاً مُصفّاة لهذا النطاق (المندوب: الفلتر أعلاه،
        // المدير: getManagerRoster) فكل صفّ هنا قابل للتعديل.
        canEdit:      true,
        hidden:       isHidden(r),
      };
    }),
    // مكان كل اسم في كتالوج التطبيق: المحافظة والمنطقة الرئيسية («الطعمة» ← «الدورة»)
    areaLinks,
    // نسخ الواجهة المفتوحة قبل التحديث تقرأ هذا الحقل
    areaParents: Object.fromEntries(Object.entries(areaLinks).filter(([, l]) => l.parent).map(([raw, l]) => [raw, l.parent])),
    canGroupAreas: AREA_GROUP_ROLES.has(user?.role),
    areaSeeds: AREA_GROUP_ROLES.has(user?.role) ? AREA_HIERARCHY_SEEDS : [],
    reps: repsOut,
    mode,
    hidePeerNames: hidePeers,
    specialtyGroups: SPECIALTY_GROUPS,
    campaign: campaign ? { name: campaign.name, startsAt: campaign.startsAt, endsAt: campaign.endsAt } : null,
  };
}

// ─── حذف سجل — لمدير الشركة فقط، وعلى سجلات مندوبي فريقه فقط ───────────────
export async function deleteEntry(user, entryId) {
  if (user?.role !== 'company_manager') {
    throw new AppError('حذف سجلات السيرفي متاح لمدير الشركة فقط', 403, 'FORBIDDEN');
  }
  const current = await prisma.repFieldSurveyEntry.findUnique({ where: { id: entryId } });
  if (!current) throw new AppError('السجل غير موجود', 404, 'NOT_FOUND');
  const roster = await getManagerRoster(user);
  if (!roster.reps.some(r => r.userId === current.userId)) {
    throw new AppError('السجل غير موجود', 404, 'NOT_FOUND');
  }
  // علاقة parent بـ onDelete: Cascade — حذف صيدلية قديمة (parent) كان سيحذف معها
  // كل أطبائها. نفكّ الربط أولاً ونحفظ اسمها ضمن الصيدليات القريبة للطبيب.
  const children = await prisma.repFieldSurveyEntry.findMany({ where: { parentId: entryId } });
  await prisma.$transaction([
    ...children.map(c => prisma.repFieldSurveyEntry.update({
      where: { id: c.id },
      data:  { parentId: null, nearPharmacies: dedupeNames([...c.nearPharmacies, current.name]) },
    })),
    prisma.repFieldSurveyEntry.delete({ where: { id: entryId } }),
  ]);
  return { id: entryId };
}

// ════════════════════════════════════════════════════════════════════════════
// السوبر أدمن — كل سجلات سيرفي المندوبين في جدول واحد (عرض + تعديل + حذف)
// ────────────────────────────────────────────────────────────────────────────
// نفس الجدول الذي يقرأ منه المندوبون والمدراء، فأي تعديل هنا يظهر عند الكل فوراً.
// ما زال معزولاً: لا يلمس السيرفي الرئيسي ولا الزيارات ولا الكولات.
// ════════════════════════════════════════════════════════════════════════════

// ════════════════════════════════════════════════════════════════════════════
// تصحيح اسم منطقة — موظف المكتب والمدراء (طلب المستخدم 2026-12-09)
// ────────────────────────────────────────────────────────────────────────────
// «حارثيه» ← «الحارثية»: كل سجلات السيرفي (أطباء وصيدليات، لكل المندوبين)
// المكتوبة بالاسم القديم تصير بالاسم الجديد فيراه الكل، وتُحفظ القاعدة فما
// يُكتب لاحقاً بالاسم القديم يُصحَّح تلقائياً عند الحفظ.
// ════════════════════════════════════════════════════════════════════════════
const AREA_RENAME_ROLES = new Set(['company_manager', 'office_manager', 'office_hr', 'office_employee', 'supervisor', 'manager', 'admin']);

export function canRenameAreas(user) {
  return AREA_RENAME_ROLES.has(user?.role);
}
/**
 * «الأسماء المتشابهة» والدمج: من سبق + التيم ليدر على سجلاته وسجلات فريقه (viewerOwnerIds) — طلب المستخدم 2026-12-28.
 * لا يشمل تسمية المناطق والاختصاصات، وتعديل التيم ليدر لاسمٍ يبقى بانتظار مراجعة المكتب.
 */
export function canMergeEntries(user) {
  return canRenameAreas(user) || user?.role === TEAM_LEADER_ROLE;
}

export async function renameSurveyArea(user, body) {
  if (!canRenameAreas(user)) {
    throw new AppError('تعديل أسماء المناطق متاح لموظف المكتب والمدراء فقط', 403, 'FORBIDDEN');
  }
  if (body?.field === 'specialty') return renameSurveySpecialty(user, body);
  const from = normAreaText(requireText(body?.from, 'اسم المنطقة الحالي مطلوب'));
  const to = normAreaText(requireText(body?.to, 'اسم المنطقة الجديد مطلوب'));

  const office = AREA_GROUP_ROLES.has(user.role);
  const lookup = await buildKnownAreaLookup();
  const [fromArea, toArea] = [await ownAreaRow(from, lookup), await ownAreaRow(to, lookup)];

  // الكتالوج واحد للتطبيق والسيرفي. حسابات المكتب تغيّره؛ والمدير ينقل السجلات بين
  // أسمائه الموجودة فقط، فلا ينشأ في السيرفي اسم مختلف عن التطبيق.
  if (!office && !toArea) {
    throw new AppError(`«${to}» ليست من مناطق التطبيق — اختر اسماً من القائمة، أو اطلب من موظف المكتب إضافته`, 400, 'VALIDATION_ERROR');
  }

  // كل الصيغ الإملائية للاسمين (ة/ه، أ/ا، «ال»، حي…) تُجمع تحت الاسم الجديد: الإحصاء
  // يعرضها سطراً واحداً، فتصحيح السطر يشملها كلها — والدمج مع اسم موجود كذلك.
  const keys = new Set([normalizeAreaName(from), normalizeAreaName(to)]);
  const texts = (await surveyAreaNames()).filter(a => normAreaText(a) === from || keys.has(normalizeAreaName(a)));
  if (from === to && texts.every(t => t === to) && (!fromArea || fromArea.name === to)) {
    throw new AppError('الاسم الجديد مطابق للحالي', 400, 'VALIDATION_ERROR');
  }
  const updated = await prisma.repFieldSurveyEntry.count({ where: { areaName: { in: texts.filter(t => t !== to) } } });

  let label = to, merged = false;
  try {
    if (toArea && toArea.id !== fromArea?.id) {
      if (office) merged = (await linkArea({ name: from, sameAsId: toArea.id }, user.id ?? null)).merged;
      label = (await surveyLabelOf(toArea.id)) ?? to;
    } else if (fromArea) {
      if (office && fromArea.name !== to) await renameArea(fromArea.id, to, user.id ?? null);
      label = (await surveyLabelOf(fromArea.id)) ?? to;
    }
  } catch (e) { throw e.status ? new AppError(e.message, e.status, 'VALIDATION_ERROR') : e; }
  await rewriteSurveyNames([from, ...texts], label, user.id ?? null);
  if (office && (fromArea || toArea)) await logAreaChange(user, { rename: from, to: label, merged });
  return { from, to: label, updated, merged };
}

async function logAreaChange(user, details) {
  try {
    await prisma.activityLog.create({ data: { userId: user.id, action: 'area_unify', module: 'rep-field-survey', details: JSON.stringify(details) } });
  } catch (e) { console.warn('[rep-survey] activity log failed (non-fatal):', e.message); }
}

/** كتالوج مناطق التطبيق (للاختيار منه عند الربط والتصحيح). */
export async function listAreaCatalog(user) {
  if (!canRenameAreas(user)) throw new AppError('متاح لموظف المكتب والمدراء فقط', 403, 'FORBIDDEN');
  const [provinces, subProvinces, areas] = await Promise.all([
    prisma.province.findMany({ select: { id: true, name: true }, orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }] }),
    prisma.subProvince.findMany({ select: { id: true, name: true, provinceId: true }, orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }] }),
    prisma.area.findMany({ select: { id: true, name: true, provinceId: true, subProvinceId: true, parentId: true }, orderBy: { name: 'asc' } }),
  ]);
  return { provinces, subProvinces, areas };
}

/** ربط اسم منطقة من السيرفي بمكانه في التطبيق — areaUnify.linkArea. */
export async function linkSurveyArea(user, body) {
  if (!AREA_GROUP_ROLES.has(user?.role)) throw new AppError('ربط المناطق متاح لحسابات المكتب فقط', 403, 'FORBIDDEN');
  const id = v => (Number.isInteger(Number(v)) && Number(v) > 0 ? Number(v) : null);
  const args = { name: requireText(body?.name, 'اسم المنطقة مطلوب'), sameAsId: id(body?.sameAsId), parentId: id(body?.parentId), provinceId: id(body?.provinceId), subProvinceId: id(body?.subProvinceId) };
  let data;
  try { data = await linkArea(args, user.id ?? null, { create: false }); }
  catch (e) { throw e.status ? new AppError(e.message, e.status, 'VALIDATION_ERROR') : e; }
  await logAreaChange(user, { link: args });
  return data;
}

// ─── منطقة رئيسية وداخلها مناطق فرعية/شوارع (طلب المستخدم 2026-12-17) ─────────
// نفس كتالوج السوبر أدمن (areaHierarchy.js): الربط هنا يظهر هناك وبالعكس، ويوسّع
// نطاق من عُيّنت له الرئيسية — لذلك أضيق من تصحيح الاسم: أدوار المكتب فقط.
const AREA_GROUP_ROLES = new Set(['office_manager', 'office_hr', 'office_employee', 'admin']);

export async function setSurveySubAreas(user, body) {
  if (!AREA_GROUP_ROLES.has(user?.role)) {
    throw new AppError('تنظيم المناطق الفرعية متاح لحسابات المكتب فقط', 403, 'FORBIDDEN');
  }
  const parentName = normAreaText(requireText(body?.parent, 'المنطقة الرئيسية مطلوبة'));
  const list = v => [...new Set((Array.isArray(v) ? v : []).map(normAreaText).filter(Boolean))].slice(0, 200);
  const add = list(body?.add), remove = list(body?.remove);
  if (!add.length && !remove.length) throw new AppError('لم تُحدَّد أي منطقة', 400, 'VALIDATION_ERROR');

  const exact = (lookup, name) => {
    const a = lookup(name);
    return a && normalizeAreaName(a.name) === normalizeAreaName(name) ? a : null;
  };
  const lookup = await buildKnownAreaLookup();
  const parent = lookup(parentName) ?? await requireKnownArea(parentName);
  const missing = add.filter(n => !exact(lookup, n));
  if (missing.length) throw unknownAreaError(missing);

  let detached = 0;
  const removeIds = remove.map(n => exact(lookup, n)).filter(a => a?.parentId === parent.id).map(a => a.id);
  if (removeIds.length) detached = await detachSubAreas(removeIds);
  // اسم يظهر تحت الرئيسية لأنه دُمج فيها قديماً: فكّه = نسيان ذلك الدمج
  const mergedKeys = remove.filter(n => lookup(n)?.id === parent.id && !exact(lookup, n)).map(normalizeAreaName);
  if (mergedKeys.length) detached += (await prisma.areaAlias.deleteMany({ where: { fromKey: { in: mergedKeys }, areaId: parent.id } })).count;
  let stats = { linked: 0, created: 0, affectedUsers: 0 };
  if (add.length) {
    try { stats = await addSubAreas({ parentId: parent.id, names: add }); }
    catch (e) { throw e.status ? new AppError(e.message, e.status, 'VALIDATION_ERROR') : e; }
  }
  try {
    await prisma.activityLog.create({
      data: { userId: user.id, action: 'area_hierarchy_update', module: 'rep-field-survey', details: JSON.stringify({ parent: parent.name, add, remove }) },
    });
  } catch (e) { console.warn('[rep-survey] activity log failed (non-fatal):', e.message); }
  return { parent: parent.name, detached, ...stats };
}

// نفس الفكرة لاختصاص الطبيب (طلب المستخدم 2026-12-09): «باطنيه» ← «باطنية»
async function renameSurveySpecialty(user, body) {
  const from = normAreaText(requireText(body?.from, 'الاختصاص الحالي مطلوب'));
  const to = normAreaText(requireText(body?.to, 'الاختصاص الجديد مطلوب'));
  if (from === to) throw new AppError('الاسم الجديد مطابق للحالي', 400, 'VALIDATION_ERROR');
  if (!SPECIALTY_SET.has(to)) throw new AppError('اختر الاختصاص الجديد من القائمة الموحّدة', 400, 'VALIDATION_ERROR');
  return applySpecialtyRename(user, from, to);
}

async function applySpecialtyRename(user, from, to) {
  const distinct = await prisma.repFieldSurveyEntry.findMany({
    where: { kind: 'doctor', specialty: { not: null } }, distinct: ['specialty'], select: { specialty: true },
  });
  const raw = distinct.map(d => d.specialty).filter(v => normAreaText(v) === from);
  const [updated] = await prisma.$transaction([
    prisma.repFieldSurveyEntry.updateMany({ where: { kind: 'doctor', specialty: { in: raw.length ? raw : [from] } }, data: { specialty: to } }),
    prisma.repSurveySpecialtyRename.updateMany({ where: { toName: from }, data: { toName: to } }),
    prisma.repSurveySpecialtyRename.deleteMany({ where: { fromName: to } }),
    prisma.repSurveySpecialtyRename.upsert({
      where: { fromName: from },
      create: { fromName: from, toName: to, createdById: user.id ?? null },
      update: { toName: to, createdById: user.id ?? null },
    }),
  ]);
  specRenameCache = null;
  return { from, to, updated: updated.count };
}

/**
 * توحيد الاختصاصات تلقائياً: كل اختصاص مكتوب بصيغة غير موحّدة يُردّ لاسمه في
 * القائمة (canonicalSpecialty). apply=false → معاينة فقط (من ← إلى + العدد،
 * وما تعذّر فهمه)؛ apply=true → يُطبَّق على كل الأطباء ويُحفظ كقواعد للإدخال اللاحق.
 */
export async function autoMergeSpecialties(user, { apply = false } = {}) {
  if (!canRenameAreas(user)) {
    throw new AppError('توحيد الاختصاصات متاح لموظف المكتب والمدراء فقط', 403, 'FORBIDDEN');
  }
  const groups = await prisma.repFieldSurveyEntry.groupBy({
    by: ['specialty'], where: { kind: 'doctor', specialty: { not: null } }, _count: { _all: true },
  });
  const byNorm = new Map();
  for (const g of groups) {
    const k = normAreaText(g.specialty);
    if (!k) continue;
    byNorm.set(k, (byNorm.get(k) ?? 0) + g._count._all);
  }
  const renames = await specialtyRenameMap();
  const changes = [];
  const unmapped = [];
  for (const [name, count] of byNorm) {
    if (SPECIALTY_SET.has(name)) continue;
    const to = SPECIALTY_SET.has(renames.get(name)) ? renames.get(name) : canonicalSpecialty(name);
    if (to) changes.push({ from: name, to, count });
    else unmapped.push({ name, count });
  }
  changes.sort((a, b) => a.to.localeCompare(b.to, 'ar') || b.count - a.count);
  unmapped.sort((a, b) => b.count - a.count);
  let updated = 0;
  if (apply) {
    for (const c of changes) updated += (await applySpecialtyRename(user, c.from, c.to)).updated;
  }
  return { changes, unmapped, applied: !!apply, updated };
}

const SA_EDITOR = { id: null, role: 'admin' }; // updateEntry: admin = بلا قيد فريق

export async function adminStats() {
  const groups = await prisma.repFieldSurveyEntry.groupBy({ by: ['kind'], _count: { _all: true } });
  const reps = await prisma.repFieldSurveyEntry.findMany({ distinct: ['userId'], select: { userId: true } });
  const count = (k) => groups.find(g => g.kind === k)?._count._all ?? 0;
  return { doctors: count('doctor'), pharmacies: count('pharmacy'), reps: reps.length };
}

export async function adminListEntries() {
  const rows = await prisma.repFieldSurveyEntry.findMany({
    orderBy: { createdAt: 'desc' },
    include: { parent: { select: { name: true } } },
  });
  const peopleIds = [...new Set([...rows.map(r => r.userId), ...rows.map(r => r.editedById).filter(Boolean)])];
  const [people, assignments] = peopleIds.length ? await Promise.all([
    prisma.user.findMany({
      where: { id: { in: peopleIds } },
      select: { id: true, displayName: true, username: true, role: true, isActive: true, office: { select: { name: true } } },
    }),
    prisma.userCompanyAssignment.findMany({
      where: { userId: { in: peopleIds } },
      select: { userId: true, isPrimary: true, company: { select: { name: true, office: { select: { name: true } } } } },
    }),
  ]) : [[], []];
  const person = new Map(people.map(p => [p.id, p]));
  const companiesOf = new Map();
  for (const a of assignments) {
    const list = companiesOf.get(a.userId) ?? [];
    if (a.company?.name) list[a.isPrimary ? 'unshift' : 'push'](a.company);
    companiesOf.set(a.userId, list);
  }

  // عدد الأطباء المرتبطين بكل صيدلية (نفس المالك + نفس الاسم المطبَّع)
  const doctorsPerPharmacy = new Map();
  for (const r of rows) {
    if (r.kind !== 'doctor') continue;
    for (const p of dedupeNames([...r.nearPharmacies, r.parent?.name])) {
      const k = `${r.userId}|${plainKey(p)}`;
      doctorsPerPharmacy.set(k, (doctorsPerPharmacy.get(k) ?? 0) + 1);
    }
  }

  const spell = await surveyAreaSpelling();
  for (const r of rows) r.areaName = spell(r.areaName, r.userId);
  const areaLinks = await areaLinksFor(rows.map(r => r.areaName));
  return rows.map(r => {
    const owner = person.get(r.userId);
    const companies = companiesOf.get(r.userId) ?? [];
    const editor = r.editedById ? person.get(r.editedById) : null;
    return {
      id: r.id,
      userId: r.userId,
      repName: owner ? (owner.displayName || owner.username) : `#${r.userId}`,
      repRole: owner?.role ?? null,
      repActive: owner?.isActive ?? false,
      office: owner?.office?.name ?? companies[0]?.office?.name ?? null,
      company: companies.map(c => c.name).join('، ') || null,
      kind: r.kind,
      name: r.name,
      specialty: r.specialty,
      className: r.className,
      areaName: r.areaName,
      areaParent: areaLinks[r.areaName]?.parent ?? null,
      notes: r.notes,
      phone: r.phone,
      photoUrl: r.photoUrl,
      closedReason: r.closedReason,
      closedAt: r.closedAt,
      nearPharmacies: r.kind === 'doctor' ? dedupeNames([...r.nearPharmacies, r.parent?.name]) : [],
      linkedDoctors: r.kind === 'pharmacy' ? (doctorsPerPharmacy.get(`${r.userId}|${plainKey(r.name)}`) ?? 0) : 0,
      latitude: r.latitude,
      longitude: r.longitude,
      accuracy: r.accuracy,
      createdAt: r.createdAt,
      editedAt: r.editedAt,
      editedByName: editor ? (editor.displayName || editor.username) : (r.editedAt && !r.editedById ? 'السوبر أدمن' : null),
    };
  });
}

/** تعديل السوبر أدمن — نفس مسار تعديل المندوب (تتالي اسم الصيدلية إلى أطبائها…). */
export async function adminUpdateEntry(entryId, body) {
  const patch = { ...body };
  // الموقع يُعدَّل يدوياً هنا، لا من GPS — دقته غير ذات معنى فتُسجَّل صفراً
  if (patch.latitude !== undefined || patch.longitude !== undefined) {
    const cur = await prisma.repFieldSurveyEntry.findUnique({ where: { id: entryId }, select: { latitude: true, longitude: true } });
    patch.latitude = patch.latitude ?? cur?.latitude;
    patch.longitude = patch.longitude ?? cur?.longitude;
    patch.accuracy = 0;
  }
  delete patch.addDoctors;
  return updateEntry(SA_EDITOR, entryId, patch);
}

export async function adminDeleteEntry(entryId) {
  const current = await prisma.repFieldSurveyEntry.findUnique({ where: { id: entryId } });
  if (!current) throw new AppError('السجل غير موجود', 404, 'NOT_FOUND');
  const children = await prisma.repFieldSurveyEntry.findMany({ where: { parentId: entryId } });
  await prisma.$transaction([
    ...children.map(c => prisma.repFieldSurveyEntry.update({
      where: { id: c.id },
      data:  { parentId: null, nearPharmacies: dedupeNames([...c.nearPharmacies, current.name]) },
    })),
    prisma.repFieldSurveyEntry.delete({ where: { id: entryId } }),
  ]);
  return { id: entryId };
}

// ════════════════════════════════════════════════════════════════════════════
// تأكيد اسم موجود (الوضع المشترك) — المندوب يكتب اسماً فيُقترح عليه طبيب/صيدلية
// مسجَّلة سابقاً (له أو لزميل في مناطقه). «نعم، هذا هو» = لا سجل جديد: يُضاف إلى
// confirmedByIds، وتُضاف الصيدليات/الأطباء التي كتبها، ويُصحَّح الموقع إن أرسل
// موقعه الحالي (الموقع القديم قد يكون تغيّر أو لم يكن دقيقاً).
// ════════════════════════════════════════════════════════════════════════════

export async function confirmEntry(user, entryId, body) {
  assertFieldRep(user);
  const current = await prisma.repFieldSurveyEntry.findUnique({ where: { id: entryId } });
  if (!current) throw new AppError('السجل غير موجود', 404, 'NOT_FOUND');
  if (current.userId !== user.id) {
    const scope = await resolveRepSharedScope(user);
    if (!(await inSharedScope(scope, current))) throw new AppError('السجل غير موجود', 404, 'NOT_FOUND');
  }

  // موقع المندوب لحظة التأكيد — إلزامي، فهو دليل أنه كان عند الطبيب/الصيدلية فعلاً
  const confirmerRaw = body?.confirmer ?? (body?.latitude !== undefined ? body : null);
  if (!confirmerRaw) throw new AppError('حدّد موقعك الحالي أولاً — التأكيد يُحفظ مع موقعك', 400, 'LOCATION_REQUIRED');
  const confirmer = requireCoords(confirmerRaw);

  const patch = {};
  if (body?.latitude !== undefined || body?.longitude !== undefined) {
    Object.assign(patch, requireCoords(body)); // نفس شرط الدقة كالتسجيل الجديد
  }
  if (current.kind === 'doctor') {
    const add = cleanNearPharmacies(Array.isArray(body?.nearPharmacies) ? body.nearPharmacies : []);
    if (add.length) {
      const base = await migrateLegacyParent(current);
      const merged = cleanNearPharmacies([...base.nearPharmacies, ...add]);
      if (merged.length !== base.nearPharmacies.length || current.parentId) patch.nearPharmacies = merged;
    }
    // يُكمَّل الناقص فقط — لا يُستبدل اختصاص/كلاس كتبه غيره
    if (!current.specialty && optionalText(body?.specialty)) patch.specialty = optionalText(body.specialty);
    if (!current.className && optionalText(body?.className, 100)) patch.className = optionalText(body.className, 100);
  } else if (Array.isArray(body?.doctors) && body.doctors.some(d => String(d?.name ?? '').trim())) {
    patch.addDoctors = body.doctors;
  }

  // تعديلات صريحة من النموذج: عند «نعم، هذا هو» تُملأ الحقول ببيانات السجل
  // فيعدّلها المندوب مباشرة — المُرسَل هنا هو ما تغيّر فعلاً فقط، ويستبدل
  // القيمة (لا يُكمِّل)، والصيدليات القائمة كاملةً بعد التعديل.
  const edits = body?.edits && typeof body.edits === 'object' ? body.edits : null;
  if (edits) {
    for (const k of ['name', 'areaName', 'notes', 'phone', 'photoUrl']) if (edits[k] !== undefined) patch[k] = edits[k];
    if (current.kind === 'doctor') {
      for (const k of ['specialty', 'className']) if (edits[k] !== undefined) patch[k] = edits[k];
      if (Array.isArray(edits.nearPharmacies)) patch.nearPharmacies = cleanNearPharmacies(edits.nearPharmacies);
    }
  }

  // التأكيد يعني أنه موجود فعلاً — سجل كان معلَّماً «مغلق» يُعاد فتحه
  if (current.closedReason) patch.closedReason = null;

  let result = { entry: current, pharmaciesCreated: 0, nearby: null, changes: {} };
  if (Object.keys(patch).length) result = await updateEntry(user, entryId, patch, { skipLog: true, at: clientTime(body?.capturedAt) });
  await logConfirmation({ entry: current, userId: user.id, source: 'confirm', changes: result.changes, coords: confirmer, at: clientTime(body?.capturedAt) });

  const ids = current.confirmedByIds ?? [];
  // أكّده وهو عنده: موقعه المسجل ما زال صحيحاً حتى الآن
  const near = distanceMeters(confirmer.latitude, confirmer.longitude, result.entry.latitude, result.entry.longitude);
  const seenAt = (clientTime(body?.capturedAt) ?? new Date()).toISOString();
  const entry = await prisma.repFieldSurveyEntry.update({
    where: { id: entryId },
    data: {
      confirmedByIds: ids.includes(user.id) || current.userId === user.id ? ids : [...ids, user.id],
      confirmedAt: clientTime(body?.capturedAt) ?? new Date(),
      ...(near != null && near <= CONFIRM_NEAR_M ? { fieldDates: { ...result.entry.fieldDates, location: seenAt } } : {}),
    },
  });
  return { ...result, entry, locationUpdated: patch.latitude !== undefined, flagged: Object.keys(result.changes ?? {}).length > 0 };
}

// ─── «مغلق / غير موجود» — بدل الحذف: يبقى السجل، ويُسجَّل للمراجعة ─────────────
// نفس صلاحية التعديل (updateEntry يتحقق من النطاق). موقع المُغلِق اختياري
// (قد يكون أمام باب مغلق بلا GPS دقيق) لكنه يُحفظ إن أُرسل. reason فارغ = إعادة فتح.
export async function closeEntry(user, entryId, body) {
  const reason = optionalCloseReason(body?.reason);
  const current = await prisma.repFieldSurveyEntry.findUnique({ where: { id: entryId } });
  if (!current) throw new AppError('السجل غير موجود', 404, 'NOT_FOUND');
  let coords = null;
  if (body?.confirmer) { try { coords = requireCoords(body.confirmer); } catch { coords = null; } }
  const patch = { closedReason: reason };
  const note = optionalText(body?.note, 500);
  if (note) patch.notes = current.notes ? `${current.notes}\n${note}`.slice(0, 1000) : note;
  const result = await updateEntry(user, entryId, patch, { skipLog: true });
  const at = clientTime(body?.capturedAt);
  if (reason && at) await prisma.repFieldSurveyEntry.update({ where: { id: entryId }, data: { closedAt: at } });
  if (Object.keys(result.changes ?? {}).length) {
    await logConfirmation({ entry: current, userId: user.id ?? 0, source: 'close', changes: result.changes, coords, at: clientTime(body?.capturedAt) });
  }
  return result;
}

// ════════════════════════════════════════════════════════════════════════════
// صفحة «التأكيدات» — كل تأكيد/تعديل من المندوبين، ومراجعة التعديلات
// ────────────────────────────────────────────────────────────────────────────
// يرى: المندوب تأكيداته وتأكيدات زملائه في مناطقه + ما أُكّد من سجلاته؛ المدير
// والتيم ليدر ما يخص فريقه (المؤكِّد أو صاحب السجل)؛ الأدمن الكل.
// يراجع (اعتماد / إلغاء التعديل وإرجاع القديم): موظف المكتب، مدير الشركة، السوبر أدمن.
// ════════════════════════════════════════════════════════════════════════════
const REVIEW_ROLES = new Set(['office_employee', 'company_manager', 'admin']);

/** null = بلا قيد (أدمن)، Set = أصحاب السجلات/المؤكِّدون الذين يراجعهم، false = لا يراجع. */
async function reviewScopeOf(user) {
  if (user?.role === 'admin') return null;
  if (!REVIEW_ROLES.has(user?.role)) return false;
  return (await viewerOwnerIds(user)).ids;
}

export async function listConfirmations(user, { status = null, repUserId = null } = {}) {
  let where = {};
  let rowFilter = null;
  if (user.role === FIELD_REP_ROLE) {
    const scope = await resolveRepSharedScope(user);
    const ids = [user.id, ...scope.peerIds];
    where = { OR: [{ userId: { in: ids } }, { entryOwnerId: user.id }] };
    rowFilter = async (rows) => {
      const peerRows = rows.filter(r => r.userId !== user.id && r.entryOwnerId !== user.id);
      const areaIdByName = await canonicalAreaIdMap(peerRows.map(r => r.areaName));
      return rows.filter(r => r.userId === user.id || r.entryOwnerId === user.id
        || scopeHasArea(scope, areaIdByName.get(String(r.areaName ?? '').trim())));
    };
  } else if (VIEWER_ROLES.has(user.role)) {
    if (user.role !== 'admin') {
      const { ids } = await viewerOwnerIds(user);
      const list = [...new Set([...ids, user.id])];
      where = { OR: [{ userId: { in: list } }, { entryOwnerId: { in: list } }] };
    }
  } else {
    throw new AppError('لا تملك صلاحية عرض التأكيدات', 403, 'FORBIDDEN');
  }
  if (repUserId) where = { AND: [where, { userId: repUserId }] };
  const statusWhere = status === 'changes' ? { reviewStatus: { not: 'none' } } : status ? { reviewStatus: status } : {};

  let rows = await prisma.repFieldSurveyConfirmation.findMany({
    where: { AND: [where, statusWhere] },
    orderBy: { createdAt: 'desc' },
    take: 3000,
  });
  if (rowFilter) rows = await rowFilter(rows);

  const review = await reviewScopeOf(user);
  const canReview = (r) => review === null || (review !== false && (review.has(r.entryOwnerId) || review.has(r.userId)));

  const peopleIds = [...new Set(rows.flatMap(r => [r.userId, r.entryOwnerId, r.reviewedById]).filter(Boolean))];
  const entryIds = [...new Set(rows.map(r => r.entryId))];
  const [people, entries] = await Promise.all([
    peopleIds.length ? prisma.user.findMany({ where: { id: { in: peopleIds } }, select: { id: true, displayName: true, username: true } }) : [],
    entryIds.length ? prisma.repFieldSurveyEntry.findMany({ where: { id: { in: entryIds } }, select: { id: true, name: true, areaName: true, latitude: true, longitude: true } }) : [],
  ]);
  const nameOf = new Map(people.map(p => [p.id, p.displayName || p.username]));
  const entryOf = new Map(entries.map(e => [e.id, e]));

  // عدد المؤكِّدين المختلفين لكل سجل
  const confirmersOf = new Map();
  for (const r of rows) {
    if (r.source !== 'confirm') continue;
    const set = confirmersOf.get(r.entryId) ?? new Set();
    set.add(r.userId);
    confirmersOf.set(r.entryId, set);
  }

  const items = rows.map(r => {
    const e = entryOf.get(r.entryId);
    return {
      id: r.id,
      entryId: r.entryId,
      entryExists: !!e,
      kind: r.kind,
      name: e?.name ?? r.entryName,
      nameAtConfirm: r.entryName,
      areaName: e?.areaName ?? r.areaName,
      entryLatitude: e?.latitude ?? null,
      entryLongitude: e?.longitude ?? null,
      userId: r.userId,
      userName: r.userId === user.id ? 'أنا' : (nameOf.get(r.userId) ?? `#${r.userId}`),
      ownerId: r.entryOwnerId,
      ownerName: r.entryOwnerId === user.id ? 'أنا' : (nameOf.get(r.entryOwnerId) ?? `#${r.entryOwnerId}`),
      latitude: r.latitude,
      longitude: r.longitude,
      accuracy: r.accuracy,
      distanceM: r.distanceM,
      source: r.source,
      changes: r.changes ?? null,
      reviewStatus: r.reviewStatus,
      reviewedByName: r.reviewStatus === 'approved' || r.reviewStatus === 'reverted'
        ? (r.reviewedById ? (nameOf.get(r.reviewedById) ?? '—') : 'السوبر أدمن') : null,
      reviewedAt: r.reviewedAt,
      reviewNote: r.reviewNote,
      createdAt: r.createdAt,
      confirmersCount: confirmersOf.get(r.entryId)?.size ?? 0,
      canReview: r.reviewStatus === 'pending' && !!e && canReview(r),
    };
  });
  return {
    items,
    pendingCount: items.filter(i => i.reviewStatus === 'pending').length,
    canReview: review !== false,
  };
}

/** اعتماد تعديل مندوب، أو إلغاؤه وإرجاع القيم القديمة (ما لم تتغيّر بعده). */
export async function reviewConfirmation(user, confirmationId, { action, note } = {}) {
  if (action !== 'approve' && action !== 'revert') throw new AppError('إجراء غير صالح', 400, 'VALIDATION_ERROR');
  const review = await reviewScopeOf(user);
  if (review === false) throw new AppError('مراجعة التعديلات لموظف المكتب ومدير الشركة والسوبر أدمن', 403, 'FORBIDDEN');
  const c = await prisma.repFieldSurveyConfirmation.findUnique({ where: { id: confirmationId } });
  if (!c) throw new AppError('السجل غير موجود', 404, 'NOT_FOUND');
  if (review !== null && !review.has(c.entryOwnerId) && !review.has(c.userId)) throw new AppError('السجل غير موجود', 404, 'NOT_FOUND');
  if (c.reviewStatus !== 'pending') throw new AppError('تمت مراجعة هذا التعديل سابقاً', 409, 'ALREADY_REVIEWED');

  const reverted = [], skipped = [];
  if (action === 'revert') {
    const entry = await prisma.repFieldSurveyEntry.findUnique({ where: { id: c.entryId } });
    if (!entry) throw new AppError('السجل حُذف — لا يمكن إرجاع القيم', 404, 'NOT_FOUND');
    const changes = c.changes ?? {};
    const patch = {};
    for (const [k, ch] of Object.entries(changes)) {
      if (k === 'addedDoctors') { skipped.push(k); continue; } // إضافة أطباء: تُحذف من السجلات يدوياً إن لزم
      if (k === 'location') {
        const d = distanceMeters(entry.latitude, entry.longitude, ch.to?.latitude, ch.to?.longitude);
        if (d != null && d <= 2) {
          Object.assign(patch, {
            latitude: ch.from.latitude, longitude: ch.from.longitude,
            accuracy: Math.min(Number(ch.from.accuracy) || 0, MAX_ACCURACY_M),
          });
          reverted.push(k);
        } else skipped.push(k);
        continue;
      }
      const cur = k === 'nearPharmacies' ? entry.nearPharmacies : entry[k];
      // تغيّر بعد هذا التعديل (عدّله غيره لاحقاً) — لا نمحو التعديل الأحدث
      if (!sameVal(cur, ch.to)) { skipped.push(k); continue; }
      patch[k] = ch.from;
      reverted.push(k);
    }
    // الاسم والمنطقة لا يُسمح أن يكونا فارغين — القيمة القديمة كانت صالحة دائماً
    if (Object.keys(patch).length) {
      await updateEntry({ id: user.id ?? null, role: 'admin' }, c.entryId, patch, { skipLog: true });
    }
  }
  const fixed = action === 'approve' ? ['name', 'areaName', 'specialty'].filter(k => c.changes?.[k]) : [];
  const entry = fixed.length ? await prisma.repFieldSurveyEntry.findUnique({ where: { id: c.entryId } }) : null;
  if (entry) {
    await publishToRegistry(user, {
      action: 'survey-edit', keep: entry, title: editTitle({ name: c.entryName }, c.changes), before: { fields: Object.fromEntries(fixed.map(k => [k, c.changes[k].from])) },
    });
  }
  const updated = await prisma.repFieldSurveyConfirmation.update({
    where: { id: confirmationId },
    data: {
      reviewStatus: action === 'approve' ? 'approved' : 'reverted',
      reviewedById: user.id ?? null,
      reviewedAt: new Date(),
      reviewNote: optionalText(note, 500),
    },
  });
  return { item: updated, reverted, skipped };
}

// ════════════════════════════════════════════════════════════════════════════
// مقارنة سيرفي مندوب (عادةً في الوضع المستقل) بالسيرفي السابق لنفس مناطقه
// ────────────────────────────────────────────────────────────────────────────
// السابق = سجلات زملاء مكتبه (نشطين ومعطَّلين + التيم ليدر) — نفس نطاق المشاركة
// لكن بتجاهل الوضع. كل اسم سجّله المندوب يُقابَل بأقرب اسم سابق في نفس المنطقة
// القانونية: مطابق / مشابه (تهجئة مختلفة) / جديد. والسابق الذي لم يسجّله في
// مناطقه = «لم يسجّله» (ربما أُغلق أو انتقل أو فاته).
// ════════════════════════════════════════════════════════════════════════════

const DOCTOR_SIMILAR_FLOOR = 0.5;
const PHARMACY_SIMILAR_FLOOR = 0.75;
const LOCATION_DIFF_M = 100;

export function pairScore(kind, a, b) {
  if (kind === 'doctor') {
    if (doctorKey(a) === doctorKey(b)) return 1;
    return Math.min(0.99, doctorMatchScore({ name: cleanDoctorName(a) }, { name: cleanDoctorName(b) }));
  }
  const ka = plainKey(stripPharmacyPrefix(a)), kb = plainKey(stripPharmacyPrefix(b));
  if (!ka || !kb) return 0;
  if (ka === kb) return 1;
  // «النور» = «نور»: «ال» التعريف وفواصل الكلمات لا تفرّق بين صيدليتين
  const squash = (k) => k.split(' ').map(w => w.replace(/^ال(?=..)/, '')).join('');
  const sa = squash(ka), sb = squash(kb);
  if (sa === sb) return 0.98;
  const [shortS, longS] = sa.length <= sb.length ? [sa, sb] : [sb, sa];
  if (shortS.length >= 4 && longS.includes(shortS)) return 0.85;
  return Math.min(0.97, similarity(sa, sb));
}

async function assertCanReviewRep(viewer, repUserId) {
  if (viewer?.role === 'admin') return;
  if (!VIEWER_ROLES.has(viewer?.role)) throw new AppError('المقارنة للإدارة فقط', 403, 'FORBIDDEN');
  if (viewer.id === repUserId) return;
  const { ids } = await viewerOwnerIds(viewer);
  if (!ids.has(repUserId)) throw new AppError('هذا المندوب ليس ضمن فريقك', 403, 'FORBIDDEN');
}

export async function compareRepSurvey(viewer, repUserId) {
  await assertCanReviewRep(viewer, repUserId);
  const rep = await prisma.user.findUnique({
    where: { id: repUserId },
    select: { id: true, role: true, displayName: true, username: true, permissions: true },
  });
  if (!rep) throw new AppError('المندوب غير موجود', 404, 'NOT_FOUND');
  const mode = await surveyModeOf(rep);
  const scope = await resolveRepSharedScope(rep, { ignoreMode: true });

  const [mine, others] = await Promise.all([
    prisma.repFieldSurveyEntry.findMany({ where: { userId: rep.id }, orderBy: { createdAt: 'asc' } }),
    scope.peerIds.size
      ? prisma.repFieldSurveyEntry.findMany({ where: { userId: { in: [...scope.peerIds] } }, orderBy: { createdAt: 'asc' } })
      : [],
  ]);
  const areaIdOf = await canonicalAreaIdMap([...mine, ...others].map(e => e.areaName));
  const areaKey = (e) => {
    const id = areaIdOf.get(String(e.areaName ?? '').trim());
    return id != null ? `#${id}` : `~${normalizeRepName(e.areaName)}`;
  };

  // مناطق المقارنة = مناطقه المعيّنة + كل منطقة سجّل فيها (لا يُحاسَب على منطقة لم يُكلَّف بها ولم يدخلها)
  const relevant = new Set(mine.map(areaKey));
  if (scope.areaIds) for (const id of scope.areaIds) relevant.add(`#${id}`);
  const pool = others.filter(e => relevant.has(areaKey(e)));

  // كل الأزواج المرشّحة (نفس النوع + نفس المنطقة) ثم إسناد جشِع واحد-لواحد بالأعلى درجة
  const byBucket = new Map();
  for (const o of pool) {
    const k = `${o.kind}|${areaKey(o)}`;
    byBucket.set(k, [...(byBucket.get(k) ?? []), o]);
  }
  const pairs = [];
  for (const m of mine) {
    for (const o of byBucket.get(`${m.kind}|${areaKey(m)}`) ?? []) {
      const score = pairScore(m.kind, m.name, o.name);
      const floor = m.kind === 'doctor' ? DOCTOR_SIMILAR_FLOOR : PHARMACY_SIMILAR_FLOOR;
      if (score >= floor) pairs.push({ m, o, score });
    }
  }
  pairs.sort((a, b) => b.score - a.score);
  const matchOf = new Map();
  const usedOld = new Set();
  for (const p of pairs) {
    if (matchOf.has(p.m.id) || usedOld.has(p.o.id)) continue;
    matchOf.set(p.m.id, p);
    usedOld.add(p.o.id);
  }

  const peopleIds = [...new Set([rep.id, ...others.map(o => o.userId)])];
  const people = await prisma.user.findMany({
    where: { id: { in: peopleIds } },
    select: { id: true, displayName: true, username: true, isActive: true },
  });
  const person = new Map(people.map(p => [p.id, p]));
  const out = (e) => ({
    id: e.id,
    userId: e.userId,
    repName: person.get(e.userId)?.displayName || person.get(e.userId)?.username || `#${e.userId}`,
    repActive: person.get(e.userId)?.isActive ?? false,
    kind: e.kind,
    name: e.name,
    specialty: e.specialty,
    className: e.className,
    areaName: e.areaName,
    notes: e.notes,
    nearPharmacies: e.nearPharmacies,
    latitude: e.latitude,
    longitude: e.longitude,
    accuracy: e.accuracy,
    createdAt: e.createdAt,
  });

  const rows = mine.map(m => {
    const p = matchOf.get(m.id);
    if (!p) return { mine: out(m), old: null, score: 0, status: 'new', distanceM: null };
    const d = distanceMeters(m.latitude, m.longitude, p.o.latitude, p.o.longitude);
    return {
      mine: out(m),
      old: out(p.o),
      score: Math.round(p.score * 100) / 100,
      status: p.score >= 1 ? 'same' : 'similar',
      distanceM: d == null ? null : Math.round(d),
    };
  });
  const missing = pool.filter(o => !usedOld.has(o.id)).map(out);

  const count = (st) => rows.filter(r => r.status === st).length;
  const same = count('same'), similar = count('similar');
  return {
    rep: { id: rep.id, name: rep.displayName || rep.username, mode },
    summary: {
      mine: mine.length,
      previous: pool.length,
      same,
      similar,
      new: count('new'),
      missing: missing.length,
      locationDiff: rows.filter(r => r.distanceM != null && r.distanceM > LOCATION_DIFF_M).length,
      // تغطية: كم من السيرفي السابق في مناطقه وجده المندوب
      coveragePct: pool.length ? Math.round(((same + similar) / pool.length) * 100) : null,
    },
    locationDiffM: LOCATION_DIFF_M,
    rows,
    missing,
  };
}

// ════════════════════════════════════════════════════════════════════════════
// دمج عدة سجلات في سجل واحد + نشر تعديلات الإدارة إلى «قاعدة الزبائن»
// ════════════════════════════════════════════════════════════════════════════
const MERGE_MAX = 50;

/** القرار نفسه يُطبَّق في «قاعدة الزبائن» ويُسجَّل هناك ليُتراجع عنه. فشله لا يُلغي ما حُفظ في السيرفي. */
async function publishToRegistry(user, { action, title, keep, dropIds, before }) {
  let registry = null, published = true;
  try { registry = await publishSurvey(user?.id ?? null, keep, dropIds); }
  catch (err) { published = false; console.error('[rep-field-survey] publish to client registry', keep.id, err); }
  await prisma.registeredClientLog.create({
    data: { userId: user?.id ?? null, kind: 'survey', action, targetId: keep.id, title: title.slice(0, 300), before: { ...before, registry } },
  });
  return published;
}

// ─── تواريخ الحقول (fieldDates) ──────────────────────────────
const DATES_FLAG = 'rep-survey:field-dates';
let datesReady = null;
/** مرة واحدة: تواريخ التعديلات السابقة لإضافة الحقل تُقرأ من سجل التأكيدات */
export function ensureFieldDates() {
  datesReady ??= (async () => {
    if (await prisma.migrationFlag.findUnique({ where: { key: DATES_FLAG } })) return;
    const logs = await prisma.repFieldSurveyConfirmation.findMany({ select: { entryId: true, source: true, changes: true, distanceM: true, reviewStatus: true, createdAt: true } });
    const dates = datesFromLogs(logs);
    const rows = await prisma.repFieldSurveyEntry.findMany({ where: { id: { in: [...dates.keys()] } }, select: { id: true, fieldDates: true } });
    for (const r of rows) await prisma.repFieldSurveyEntry.update({ where: { id: r.id }, data: { fieldDates: { ...dates.get(r.id), ...r.fieldDates } } });
    await prisma.migrationFlag.upsert({ where: { key: DATES_FLAG }, update: {}, create: { key: DATES_FLAG } });
    console.log(`[rep-field-survey] field dates filled for ${rows.length} entries`);
  })().catch(err => { datesReady = null; console.error('[rep-field-survey] field dates', err?.message); });
  return datesReady;
}

/** القيم النهائية لمجموعات من السجلات (resolveLatest) مع ما تحتاجه من قاعدة البيانات */
export async function latestFor(groups) {
  await ensureFieldDates();
  const all = groups.flat(), pharmacies = all.filter(r => r.kind === 'pharmacy');
  const [links, doctors] = await Promise.all([
    areaLinksFor(all.map(r => r.areaName)),
    pharmacies.length ? prisma.repFieldSurveyEntry.findMany({
      where: { kind: 'doctor', userId: { in: [...new Set(pharmacies.map(p => p.userId))] }, latitude: { in: [...new Set(pharmacies.map(p => p.latitude))] } },
      select: { id: true, userId: true, latitude: true, longitude: true },
    }) : [],
  ]);
  const borrowed = borrowedPlaces(pharmacies, doctors);
  return groups.map(rows => resolveLatest(rows, { links, borrowed }));
}

/**
 * يجمع سجلات اسم واحد (لمندوب أو أكثر) في سجل واحد: الأطباء والصيدليات والملاحظات والهاتف والصورة،
 * والاسم والمنطقة والموقع كما اختارها المستخدم، وما لم يختره فالأحدث (survey-latest.js). أصحاب السجلات الأخرى يُسجَّلون «مؤكِّدين».
 * @param body { ids, keepId?, name?, areaName?, locationId?, specialty?, notes?, pharmacies?, differentIds? }
 *   pharmacies (مع دمج الأطباء فقط) = { name, names, ids, areaName? }: صيدلياتهم التي هي صيدلية واحدة، تُدمج معهم
 *   doctors (مع دمج الصيدليات فقط) = [{ ids, keepId?, name?, areaName?, specialty? }]: أطباؤها المكررون، كل مجموعة طبيب واحد
 */
export async function mergeEntries(user, body, { allowed = null, run = null } = {}) {
  if (body?.pharmacies && !allowed) return mergeWithPharmacies(user, body);
  if (body?.doctors && !allowed) return mergeWithDoctors(user, body);
  if (!allowed && !canMergeEntries(user)) throw new AppError('دمج السجلات لموظف المكتب والمدراء والتيم ليدر', 403, 'FORBIDDEN');
  const ids = [...new Set((Array.isArray(body?.ids) ? body.ids : []).map(Number))].filter(n => Number.isInteger(n) && n > 0);
  if (ids.length < 2) throw new AppError('اختر اسمين أو أكثر للدمج', 400, 'VALIDATION_ERROR');
  if (ids.length > MERGE_MAX) throw new AppError(`لا يُدمج أكثر من ${MERGE_MAX} سجلاً دفعة واحدة`, 400, 'VALIDATION_ERROR');
  await ensureFieldDates(); // قبل القراءة: لا تُكتب تواريخ ناقصة فوق ما يملؤه
  const rows = await prisma.repFieldSurveyEntry.findMany({ where: { id: { in: ids } }, orderBy: { createdAt: 'asc' } });
  const scope = allowed ?? (user.role === 'admin' ? null : (await viewerOwnerIds(user)).ids.add(user.id));
  if (rows.length !== ids.length || (scope && rows.some(r => !scope.has(r.userId)))) {
    throw new AppError('أحد السجلات غير موجود أو ليس ضمن فريقك — حدّث الصفحة', 404, 'NOT_FOUND');
  }
  const kind = rows[0].kind, isDoctor = kind === 'doctor';
  if (rows.some(r => r.kind !== kind)) throw new AppError('لا يمكن دمج طبيب مع صيدلية', 400, 'VALIDATION_ERROR');

  const keep = rows.find(r => r.id === Number(body.keepId)) ?? rows[0];
  const drops = rows.filter(r => r !== keep);
  const ordered = [keep, ...drops];
  const [latest] = await latestFor([rows]);
  const name = body.name === undefined ? latest.name : isDoctor ? requireDoctorName(body.name) : requirePharmacyName(body.name);
  const areaName = body.areaName === undefined ? latest.areaName : normAreaText(body.areaName) === normAreaText(keep.areaName) ? keep.areaName : await surveyAreaName(body.areaName);
  const place = rows.find(r => r.id === Number(body.locationId)) ?? latest.place;
  const now = new Date(), fieldDates = { ...latest.fieldDates };
  // اختيار صريح يخالف الأحدث: هو القرار الأخير
  if (place.id !== latest.place.id) fieldDates.location = now.toISOString();
  if (name !== latest.name) fieldDates.name = now.toISOString();
  const open = rows.some(r => !r.closedReason);
  const data = {
    name, areaName, latitude: place.latitude, longitude: place.longitude, accuracy: place.accuracy,
    notes: body.notes === undefined ? latest.notes : withOtherPhones(optionalText(body.notes, 1000), latest.phones), phone: latest.phone, photoUrl: latest.photoUrl, fieldDates,
    ...(open ? { closedReason: null, closedAt: null, closedById: null } : {}),
    confirmedByIds: [...new Set(rows.flatMap(r => [...(r.confirmedByIds ?? []), r.userId]))].filter(id => id !== keep.userId),
    confirmedAt: now, editedAt: now, editedById: user?.id ?? null,
  };
  if (isDoctor) {
    const full = await Promise.all(ordered.map(migrateLegacyParent));
    const { from, to } = body.renameNear ?? {};
    data.nearPharmacies = dedupeNames(full.flatMap(r => r.nearPharmacies).map(p => (from?.has(plainKey(p)) ? to : p)));
    if (data.nearPharmacies.length > MAX_NEAR_PHARMACIES) throw new AppError(`مجموع صيدليات الطبيب يتجاوز ${MAX_NEAR_PHARMACIES}`, 400, 'VALIDATION_ERROR');
    data.parentId = null;
    // اختصاص قديم غير موحّد لا يُنقل كما هو، بل باسمه الموحّد إن عُرف
    const spec = body.specialty || latest.specialty;
    data.specialty = spec ? (SPECIALTY_SET.has(spec) ? spec : canonicalSpecialty(spec) ?? keep.specialty) : null;
    data.className = latest.className;
  }

  // الأطباء الذين يذكرون أي صيدلية من المدموجة (بالاسم عند صاحبها، أو بالربط القديم) ينتقلون إلى الاسم النهائي
  const doctorPatches = [];
  if (!isDoctor) {
    const owners = [...new Set(rows.map(r => r.userId))];
    const [doctors, others] = await Promise.all([
      prisma.repFieldSurveyEntry.findMany({ where: { kind: 'doctor', OR: [{ userId: { in: owners } }, { parentId: { in: ids } }] }, select: { id: true, userId: true, areaName: true, nearPharmacies: true, parentId: true } }),
      prisma.repFieldSurveyEntry.findMany({ where: { kind: 'pharmacy', userId: { in: owners }, id: { notIn: ids } }, select: { userId: true, name: true } }),
    ]);
    const elsewhere = new Set(others.map(o => `${o.userId}|${plainKey(o.name)}`)); // للمندوب صيدلية أخرى بالاسم نفسه
    for (const d of doctors) {
      const mine = rows.filter(r => r.userId === d.userId && (!elsewhere.has(`${r.userId}|${plainKey(r.name)}`) || normAreaText(r.areaName) === normAreaText(d.areaName)));
      const keys = new Set(mine.map(r => plainKey(r.name)));
      const child = ids.includes(d.parentId);
      if (!child && !d.nearPharmacies.some(p => keys.has(plainKey(p)))) continue;
      const near = dedupeNames([...d.nearPharmacies.map(p => (keys.has(plainKey(p)) ? name : p)), ...(child ? [name] : [])]);
      doctorPatches.push({ id: d.id, before: { nearPharmacies: d.nearPharmacies, parentId: d.parentId }, data: { nearPharmacies: near, ...(child ? { parentId: null } : {}) } });
    }
  }
  const notSame = await inheritedNotSame(keep.id, drops.map(r => r.id));
  // ما تركه الموظف في بطاقة المتشابهات بلا تحديد: اسم آخر، يُحفظ مع الدمج ويُلغى بالتراجع عنه
  const different = [...new Set(intIds(body.differentIds))].filter(n => Number.isInteger(n) && n > 0 && !ids.includes(n)).slice(0, MERGE_MAX);
  if (different.length) {
    const others = await prisma.repFieldSurveyEntry.findMany({ where: { id: { in: different }, kind }, select: { id: true, userId: true } });
    const saved = await prisma.repSurveyNotSame.findMany({ where: { OR: [{ a: keep.id }, { b: keep.id }] }, select: { a: true, b: true } });
    const have = new Set([...saved, ...notSame].map(p => (p.a === keep.id ? p.b : p.a)));
    for (const o of others) if (!have.has(o.id) && (!scope || scope.has(o.userId))) notSame.push({ a: Math.min(o.id, keep.id), b: Math.max(o.id, keep.id) });
  }
  const entry = await prisma.$transaction(async tx => {
    if (notSame.length) await tx.repSurveyNotSame.createMany({ data: notSame.map(p => ({ ...p, userId: user?.id ?? null })), skipDuplicates: true });
    for (const d of doctorPatches) await tx.repFieldSurveyEntry.update({ where: { id: d.id }, data: d.data });
    await tx.repFieldSurveyEntry.deleteMany({ where: { id: { in: drops.map(r => r.id) } } });
    return tx.repFieldSurveyEntry.update({ where: { id: keep.id }, data });
  }, { timeout: 30_000 });

  const names = [...new Set(rows.map(r => r.name))];
  const published = await publishToRegistry(user, {
    action: 'survey-merge', keep: entry, dropIds: drops.map(r => r.id),
    title: `سيرفي المندوب: دُمج ${rows.length} سجلات (${names.slice(0, 6).join('، ')}${names.length > 6 ? '…' : ''}) في «${name}»`,
    before: { ...(run ? { run } : {}), entries: rows, doctors: doctorPatches.map(({ id, before }) => ({ id, ...before })), notSame },
  });
  return { entry, merged: drops.length, published };
}

/** «ليس هو» المحفوظ للسجلات المدموجة يسري على السجل الباقي، وإلا عاد الزوج المتجاهَل إلى «الأسماء المتشابهة» */
async function inheritedNotSame(keepId, dropIds) {
  const gone = new Set(dropIds);
  const rows = await prisma.repSurveyNotSame.findMany({ where: { OR: [{ a: { in: [keepId, ...dropIds] } }, { b: { in: [keepId, ...dropIds] } }] }, select: { a: true, b: true } });
  const have = new Set(rows.filter(p => p.a === keepId || p.b === keepId).map(p => (p.a === keepId ? p.b : p.a)));
  const others = new Set(rows.filter(p => gone.has(p.a) !== gone.has(p.b)).map(p => (gone.has(p.a) ? p.b : p.a)));
  return [...others].filter(id => id !== keepId && !have.has(id)).map(id => ({ a: Math.min(id, keepId), b: Math.max(id, keepId) }));
}

const intIds = (list) => (Array.isArray(list) ? list : []).map(Number);

/** يُفحص الطرفان قبل أي حفظ: لا يُدمج أحدهما ثم يُرفض الآخر */
async function assertMergeable(user, pharmacyIds, doctorIds) {
  if (!canMergeEntries(user)) throw new AppError('دمج السجلات لموظف المكتب والمدراء والتيم ليدر', 403, 'FORBIDDEN');
  const all = [...pharmacyIds, ...doctorIds];
  const rows = await prisma.repFieldSurveyEntry.findMany({ where: { id: { in: all.filter(n => Number.isInteger(n) && n > 0) } }, select: { id: true, kind: true, userId: true } });
  const kindOf = new Map(rows.map(r => [r.id, r.kind]));
  const scope = user.role === 'admin' ? null : (await viewerOwnerIds(user)).ids.add(user.id);
  if (all.some(id => !kindOf.has(id)) || (scope && rows.some(r => !scope.has(r.userId)))) {
    throw new AppError('أحد السجلات غير موجود أو ليس ضمن فريقك — حدّث الصفحة', 404, 'NOT_FOUND');
  }
  if (pharmacyIds.some(id => kindOf.get(id) !== 'pharmacy') || doctorIds.some(id => kindOf.get(id) !== 'doctor')) {
    throw new AppError('لا يمكن دمج طبيب مع صيدلية', 400, 'VALIDATION_ERROR');
  }
}

/** الصيدليات أولاً، ثم كل مجموعة أطباء مكررين عندها. كل دمج يُسجَّل وحده في «السجل». */
async function mergeWithDoctors(user, { doctors, ...body }) {
  const groups = (Array.isArray(doctors) ? doctors : []).map(g => ({ ...g, ids: [...new Set(intIds(g?.ids))] }));
  const doctorIds = groups.flatMap(g => g.ids);
  if (groups.some(g => g.ids.length < 2)) throw new AppError('حدد سجلين أو أكثر لكل طبيب مكرر', 400, 'VALIDATION_ERROR');
  if (doctorIds.length > MERGE_MAX || new Set(doctorIds).size !== doctorIds.length) throw new AppError('الطبيب الواحد لا يكون في مجموعتين، والحد 50 سجلاً', 400, 'VALIDATION_ERROR');
  for (const g of groups) if (g.name !== undefined) requireDoctorName(g.name);
  await assertMergeable(user, intIds(body.ids), doctorIds);
  const result = await mergeEntries(user, { ...body, doctors: undefined });
  const merged = [];
  for (const { ids, keepId, name, areaName, specialty } of groups) {
    try { merged.push(await mergeEntries(user, { ids, keepId, name, areaName, specialty })); }
    catch (err) {
      err.message = `دُمجت الصيدليات${merged.length ? ` و${merged.length} من الأطباء` : ''}، وتعذّر دمج الطبيب «${name ?? ''}»: ${err.message}`;
      throw err;
    }
  }
  return { ...result, published: result.published && merged.every(m => m.published), doctors: merged.map(m => m.entry) };
}

/** الصيدليات أولاً (يتبعها كل طبيب يذكرها)، ثم الأطباء بالاسم الجديد لها. كل دمج يُسجَّل وحده في «السجل». */
async function mergeWithPharmacies(user, { pharmacies: ph, ...body }) {
  const to = requirePharmacyName(ph.name);
  const from = new Set((Array.isArray(ph.names) ? ph.names : []).map(plainKey).filter(Boolean));
  const ids = [...new Set(intIds(ph.ids))];
  await assertMergeable(user, ids, intIds(body.ids));
  let first = null;
  if (ids.length > 1) first = await mergeEntries(user, { ids, keepId: ph.keepId, name: to, areaName: ph.areaName });
  else if (ids.length) first = await updateEntry(user, ids[0], { name: to });
  let result;
  try { result = await mergeEntries(user, { ...body, pharmacies: undefined, renameNear: { from, to } }); }
  catch (err) {
    if (first) err.message = `دُمجت الصيدليات في «${to}»، وتعذّر دمج الأطباء: ${err.message}`;
    throw err;
  }
  return { ...result, published: result.published && first?.published !== false, pharmacy: first?.entry ?? null };
}

/** تراجع السوبر أدمن عن دمج أو تعديل نُشر من السيرفي (سجل «قاعدة الزبائن») */
export async function undoSurveyChange(log) {
  const current = await prisma.repFieldSurveyEntry.findUnique({ where: { id: log.targetId } });
  if (!current) throw new AppError('السجل حُذف من السيرفي بعد هذا التغيير', 409, 'CHANGED');
  if (current.editedAt && current.editedAt.getTime() > new Date(log.createdAt).getTime() + 2000) {
    throw new AppError('عُدّل السجل بعد هذا التغيير — تراجع عن الأحدث أولاً', 409, 'CHANGED');
  }
  const { entries, doctors, fields, registry, notSame } = log.before ?? {};
  if (entries) {
    await prisma.$transaction(async tx => {
      for (const { id, ...row } of entries) {
        const e = { ...row, fieldDates: row.fieldDates ?? Prisma.DbNull };
        if (id === log.targetId) await tx.repFieldSurveyEntry.update({ where: { id }, data: e });
        else await tx.repFieldSurveyEntry.create({ data: { id, ...e } });
      }
      for (const { id, ...d } of doctors) await tx.repFieldSurveyEntry.updateMany({ where: { id }, data: d });
      if (notSame?.length) await tx.repSurveyNotSame.deleteMany({ where: { OR: notSame.map(({ a, b }) => ({ a, b })) } });
    }, { timeout: 30_000 });
  } else if (fields) await updateEntry(SA_EDITOR, log.targetId, fields, { skipLog: true });
  await restoreSnapshot(registry);
}

/** دمج زوج من شاشة المقارنة: الاسم والموقع من أيّهما، والباقي كالدمج المتعدد. */
export async function mergeComparedEntries(viewer, body) {
  const keepId = Number(body?.keepId), dropId = Number(body?.dropId);
  if (!keepId || !dropId || keepId === dropId) throw new AppError('اختيار غير صالح', 400, 'VALIDATION_ERROR');
  const [keep, drop] = await Promise.all([keepId, dropId].map(id => prisma.repFieldSurveyEntry.findUnique({ where: { id } })));
  if (!keep || !drop) throw new AppError('أحد السجلين غير موجود — حدّث المقارنة', 404, 'NOT_FOUND');
  try { await assertCanReviewRep(viewer, drop.userId); } catch { await assertCanReviewRep(viewer, keep.userId); }
  const { entry } = await mergeEntries(viewer, {
    ids: [keepId, dropId], keepId, name: body?.useName === 'drop' ? drop.name : keep.name, locationId: body?.useLocation === 'drop' ? dropId : keepId,
  }, { allowed: new Set([keep.userId, drop.userId]) });
  return { entry };
}
