// ════════════════════════════════════════════════════════════════════════════
// areaScope.js — المصدر الموحّد لنطاق مناطق المستخدم
// ────────────────────────────────────────────────────────────────────────────
// قبل هذا الملف كان كل موضع فلترة يكتب بنفسه:
//     prisma.userAreaAssignment.findMany({ where: { userId }, select: { areaId: true } })
// مكرراً في ~20 موضعاً. تعيين المحافظة «الديناميكي» مستحيل مع هذا التكرار،
// لأن المحافظة لا تُخزَّن كقائمة مناطق بل تُوسَّع وقت الاستعلام.
//
// المبدأ: تعيين محافظة لمستخدم = كل مناطقها، الآن ومستقبلاً. أي منطقة جديدة
// تدخل المحافظة (من رفع ملف مثلاً) تظهر له فوراً بلا إعادة تعيين — لأن التوسيع
// يحدث هنا عند كل استعلام، لا عند الحفظ.
// ════════════════════════════════════════════════════════════════════════════

import prisma from './prisma.js';
import { normalizeAreaName } from './itemResolver.js';

// ════════════════════════════════════════════════════════════════════════════
// «كل المناطق تلقائياً» (autoAllAreas)
// ────────────────────────────────────────────────────────────────────────────
// حسابات الإدارة (مدير مكتب / موظف مكتب / HR / مدير شركة) تعمل على كل بيانات
// المكتب لا على قطاع منها، فتحديد مناطقها يدوياً كان مصدر تضارب دائم: كل حساب
// يُحفظ في لحظة مختلفة، وحفظُ مناطقِ من له مدراء يرث صفوف Area الموازية
// لمدرائه (Area مُفهرسة @@unique[name,userId] فلكل حساب صفوفه) — فينتهي حسابان
// «محدد لهما كل المناطق» بعددين مختلفين (163 مقابل 142)، وأي منطقة جديدة تدخل
// من السوبر أدمن أو السيرفي الخارجي لا تصل لأيٍّ منهما حتى يُعاد التعيين يدوياً.
//
// الحل — على غرار officeScope.js للشركات: راية واحدة في permissions، وتوسيعها
// وقت الاستعلام لا وقت الحفظ. النتيجة: النطاق = كل صفوف Area لحظةَ السؤال، فلا
// لقطة تتجمّد ولا فرق بين حسابين، وأي منطقة تُضاف/تُحذف تنعكس فوراً على الجميع.
// ════════════════════════════════════════════════════════════════════════════

/** الأدوار المسموح لها بتفعيل الراية (أدوار إدارية لا مندوبين). */
export const ALL_AREAS_ROLES = new Set([
  'office_manager', 'office_hr', 'office_employee', 'company_manager',
]);

export function isAllAreasRole(role) {
  return ALL_AREAS_ROLES.has(role);
}

/** قراءة الراية من عمود permissions النصّي (JSON). */
export function readAutoAllAreas(permissionsJson) {
  try { return JSON.parse(permissionsJson || '{}').autoAllAreas === true; }
  catch { return false; }
}

// resolveEffectiveAreaIds تُستدعى في عشرات المسارات وأحياناً داخل حلقات، فنتجنّب
// قراءة permissions في كل مرة. العملية fork واحدة (ecosystem.config.cjs) فالإبطال
// الصريح عند الكتابة كافٍ؛ الـTTL شبكة أمان لا أكثر.
const allAreasFlagCache = new Map(); // userId -> { value, exp }
const FLAG_TTL_MS = 30_000;

/** يُستدعى بعد أي كتابة تمسّ permissions لهذا المستخدم. بلا وسيط = إبطال الكل. */
export function invalidateAllAreasFlag(userId = null) {
  if (userId == null) allAreasFlagCache.clear();
  else allAreasFlagCache.delete(Number(userId));
}

export async function userHasAllAreas(userId) {
  if (!userId) return false;
  const key = Number(userId);
  const hit = allAreasFlagCache.get(key);
  if (hit && hit.exp > Date.now()) return hit.value;
  const row = await prisma.user.findUnique({ where: { id: key }, select: { permissions: true } });
  const value = readAutoAllAreas(row?.permissions);
  allAreasFlagCache.set(key, { value, exp: Date.now() + FLAG_TTL_MS });
  return value;
}

/** كل صفوف Area — المصدر الموحّد لأصحاب الراية. */
export async function allAreaIds() {
  const rows = await prisma.area.findMany({ select: { id: true } });
  return rows.map(r => r.id);
}

/** كل المستخدمين أصحاب الراية (لعكس اتجاه الاستعلام في usersForAreaIds). */
export async function userIdsWithAllAreas() {
  const rows = await prisma.user.findMany({
    where:  { role: { in: [...ALL_AREAS_ROLES] } },
    select: { id: true, permissions: true },
  });
  return rows.filter(u => readAutoAllAreas(u.permissions)).map(u => u.id);
}

/** كل معرّفات المناطق التابعة لمجموعة محافظات (توسيع وقت الاستعلام). */
export async function areaIdsOfProvinces(provinceIds) {
  if (!provinceIds || provinceIds.length === 0) return [];
  const rows = await prisma.area.findMany({
    where:  { provinceId: { in: provinceIds } },
    select: { id: true },
  });
  return rows.map(r => r.id);
}

/** كل معرّفات المناطق التابعة لمجموعة أقسام (كرخ/رصافة). */
export async function areaIdsOfSubProvinces(subProvinceIds) {
  if (!subProvinceIds || subProvinceIds.length === 0) return [];
  const rows = await prisma.area.findMany({
    where:  { subProvinceId: { in: subProvinceIds } },
    select: { id: true },
  });
  return rows.map(r => r.id);
}

/**
 * المناطق + فرعيات كل رئيسية منها: تعيين «الدورة» يشمل الطعمة والمهدية… الآن
 * ومستقبلاً (راجع areaHierarchy.js). تعيين الفرعيات وحدها لا يشمل الرئيسية.
 */
export async function withChildAreas(areaIds) {
  if (!areaIds || areaIds.length === 0) return [];
  const kids = await prisma.area.findMany({ where: { parentId: { in: areaIds } }, select: { id: true } });
  return [...new Set([...areaIds, ...kids.map(k => k.id)])];
}

/** معرّفات الأقسام المعيّنة لمستخدم (أو كلها لصاحب راية «كل المناطق»). */
export async function subProvinceIdsForUser(userId) {
  if (await userHasAllAreas(userId)) {
    const all = await prisma.subProvince.findMany({ select: { id: true } });
    return all.map(r => r.id);
  }
  const rows = await prisma.userSubProvinceAssignment.findMany({
    where:  { userId },
    select: { subProvinceId: true },
  });
  return rows.map(r => r.subProvinceId);
}

/** معرّفات المحافظات المعيّنة لمستخدم (أو كلها لصاحب راية «كل المناطق»). */
export async function provinceIdsForUser(userId) {
  if (await userHasAllAreas(userId)) {
    const all = await prisma.province.findMany({ select: { id: true } });
    return all.map(r => r.id);
  }
  const rows = await prisma.userProvinceAssignment.findMany({
    where:  { userId },
    select: { provinceId: true },
  });
  return rows.map(r => r.provinceId);
}

/**
 * مناطق المستخدم الفعلية = اتحاد ثلاثة مصادر:
 *   1. UserAreaAssignment      — المناطق المحددة يدوياً
 *   2. ScientificRepArea       — مناطق المندوب العلمي المرتبط (مرآة للأولى، لكن
 *                                قد تُضبط مستقلة من صفحة المناديب العلميين)
 *   3. مناطق المحافظات المعيّنة — التوسيع الديناميكي
 *
 * @param {number} userId
 * @param {{ linkedRepId?: number|null, includeRepAreas?: boolean }} opts
 * @returns {Promise<number[]>} معرّفات مناطق بلا تكرار
 */
export async function resolveEffectiveAreaIds(userId, opts = {}) {
  const { linkedRepId = undefined, includeRepAreas = true } = opts;
  if (!userId) return [];

  // راية «كل المناطق»: النطاق = كل صفوف Area لحظة الاستعلام. لا نقرأ أي تعيين
  // محفوظ — فالتعيينات اليدوية تبقى مخزّنة كما هي وتعود للعمل فور إطفاء الراية.
  if (await userHasAllAreas(userId)) return allAreaIds();

  // نحلّ linkedRepId فقط إن لم يُمرَّر — الكثير من المستدعين يعرفه أصلاً.
  let repId = linkedRepId;
  if (includeRepAreas && repId === undefined) {
    const u = await prisma.user.findUnique({ where: { id: userId }, select: { linkedRepId: true } });
    repId = u?.linkedRepId ?? null;
  }

  const [ua, sa, provinceIds, subProvinceIds] = await Promise.all([
    prisma.userAreaAssignment.findMany({ where: { userId }, select: { areaId: true } }),
    includeRepAreas && repId
      ? prisma.scientificRepArea.findMany({ where: { scientificRepId: repId }, select: { areaId: true } })
      : Promise.resolve([]),
    provinceIdsForUser(userId),
    subProvinceIdsForUser(userId),
  ]);

  // تعيين المحافظة يشمل كل مناطقها (بما فيها مناطق أقسامها)، وتعيين قسم بعينه
  // يشمل مناطق ذلك القسم وحده — فيمكن منح مندوب «الكرخ» دون «الرصافة».
  const [provinceAreaIds, subProvinceAreaIds] = await Promise.all([
    areaIdsOfProvinces(provinceIds),
    areaIdsOfSubProvinces(subProvinceIds),
  ]);

  return withChildAreas([...new Set([
    ...ua.map(r => r.areaId),
    ...sa.map(r => r.areaId),
    ...provinceAreaIds,
    ...subProvinceAreaIds,
  ])]);
}

/**
 * هل لهذا المستخدم أي تحديد نطاق أصلاً؟ يُستعمل حيث «بلا مناطق = بلا تقييد»
 * تختلف دلالته عن «بلا مناطق = لا شيء».
 */
export async function hasAnyAreaScope(userId) {
  const ids = await resolveEffectiveAreaIds(userId);
  return ids.length > 0;
}

// الأدوار التي تُمثَّل كمندوب في صفحة «المناديب العلميين» — نفس مجموعة
// scientific-reps.service.js#list. غيرها (مدير شركة/مكتب...) لا يُنشأ له سجل.
export const REP_ROLES = new Set(['scientific_rep', 'team_leader', 'commercial_rep']);

/**
 * يضمن وجود ScientificRepresentative مرتبط بهذا المستخدم، وينشئه عند الحاجة —
 * بدل الاكتفاء بإرجاع null والانتظار حتى يفتح مديرٌ صفحة «المناديب العلميين»
 * (حيث كان الإنشاء الكسول الوحيد سابقاً). بدون هذا، مستخدم جديد يُستورد من
 * إكسل ويُعيَّن له مناطق فوراً كان يبقى بلا linkedRepId، فتتجاهل
 * syncUserAreaDerivedLinks المزامنة بصمت (ScientificRepArea تبقى فارغة) حتى
 * يفتح أحد صفحته لاحقاً — وهو بالضبط ما كان يظهر للمدير كمندوب «بلا تحديد
 * مناطق/ايتمات» رغم تحديدها وقت الاستيراد.
 *
 * @param {number} userId
 * @param {{ onlyRoles?: Set<string>|null }} opts onlyRoles: لا يُنشئ سجلاً
 *        جديداً إلا لهذه الأدوار (سجل قائم يُعاد دائماً مهما كان الدور).
 * @returns {Promise<number|null>} معرّف المندوب المرتبط، أو null إن لم يوجد المستخدم
 */
export async function ensureLinkedRepId(userId, opts = {}) {
  if (!userId) return null;
  const { onlyRoles = null } = opts;
  const userRow = await prisma.user.findUnique({
    where:  { id: userId },
    select: { linkedRepId: true, displayName: true, username: true, phone: true, role: true },
  });
  if (!userRow) return null;
  if (userRow.linkedRepId) return userRow.linkedRepId;
  if (onlyRoles && !onlyRoles.has(userRow.role)) return null;

  let rep = await prisma.scientificRepresentative.findFirst({ where: { userId }, select: { id: true } });
  if (!rep) {
    rep = await prisma.scientificRepresentative.create({
      data: { name: userRow.displayName || userRow.username, phone: userRow.phone || null, userId },
      select: { id: true },
    });
  }
  await prisma.user.update({ where: { id: userId }, data: { linkedRepId: rep.id } });
  return rep.id;
}

/**
 * إعادة بناء ScientificRepArea من مناطق المستخدم (لقطة snapshot لا تُحسب وقت
 * الاستعلام، بعكس resolveEffectiveAreaIds). مُشغّلاتها:
 *   1. setUserAreas               — حفظ المناطق
 *   2. حفظ تعيين المحافظات/الأقسام — لأن مناطقها تدخل النطاق
 *   3. رفع ملف يُنشئ مناطق جديدة داخل محافظة معيَّنة لمستخدمين
 *   4. إنشاء/استيراد مستخدم جديد  — عبر ensureLinkedRepId أعلاه
 *
 * لا تلمس ScientificRepCommercial إطلاقاً: كانت تُعيد اشتقاق المناديب
 * التجاريين من تطابق اسم المنطقة مع MedicalRepresentative.areas، وهذا مصدر
 * خاطئ لثلاثة أسباب — (أ) يربط أي تجاري «معيَّن» على المنطقة حتى لو لا مبيعة
 * له في الملف المفعَّل، فتنتفخ القائمة بعشرات الأسماء؛ (ب) يتجاهل
 * ScientificRepCommercialExclusion فيُعيد تجارياً حذفه المدير يدوياً؛
 * (ج) يمسح (deleteMany) ما اشتقّه المصدر الصحيح فيدهسه عند أي حفظ مناطق.
 * المصدر الصحيح الوحيد هو بيانات الملف المفعَّل:
 * syncCommercialsByActiveFiles (يُستدعى من App.tsx عند تغيّر الملفات المفعّلة)
 * و syncCommercialsForNewSales (بعد إضافة مبيعات لملف نشط).
 *
 * @param {number} userId
 * @param {number[]|null} areaIdsOverride مناطق محسوبة مسبقاً (يتجنّب استعلاماً)
 */
export async function syncUserAreaDerivedLinks(userId, areaIdsOverride = null) {
  // القصر على أدوار المناديب: حفظ مناطق مديرِ شركة يجب ألّا يُنشئ له سجل
  // ScientificRepresentative — وجود linkedRepId يُغيّر مسارات استعلام الأطباء.
  const repId = await ensureLinkedRepId(userId, { onlyRoles: REP_ROLES });
  if (!repId) return { synced: false };

  // مناطق النطاق الفعلي — بلا مناطق المندوب نفسه، وإلا صارت الدالة تُغذّي نفسها
  // (ScientificRepArea مصدر ونتيجة في آنٍ واحد) فلا تُحذف منطقة أُزيلت أبداً.
  const areaIds = areaIdsOverride
    ?? await resolveEffectiveAreaIds(userId, { includeRepAreas: false });

  await prisma.$transaction([
    prisma.scientificRepArea.deleteMany({ where: { scientificRepId: repId } }),
    ...(areaIds.length ? [prisma.scientificRepArea.createMany({
      data: areaIds.map(areaId => ({ scientificRepId: repId, areaId })),
      skipDuplicates: true,
    })] : []),
  ]);

  return { synced: true, areaCount: areaIds.length };
}

/**
 * كل المستخدمين المعيَّنين على محافظة — لإعادة مزامنة روابطهم المشتقة بعد أن
 * يُضيف رفعُ ملفٍ مناطق جديدة إليها.
 */
export async function userIdsAssignedToSubProvinces(subProvinceIds) {
  if (!subProvinceIds || subProvinceIds.length === 0) return [];
  const rows = await prisma.userSubProvinceAssignment.findMany({
    where:  { subProvinceId: { in: subProvinceIds } },
    select: { userId: true },
  });
  return [...new Set(rows.map(r => r.userId))];
}

export async function userIdsAssignedToProvinces(provinceIds) {
  if (!provinceIds || provinceIds.length === 0) return [];
  const rows = await prisma.userProvinceAssignment.findMany({
    where:  { provinceId: { in: provinceIds } },
    select: { userId: true },
  });
  return [...new Set(rows.map(r => r.userId))];
}

/**
 * أسماء مناطق المستخدم الفعلية — لمواضع تطابق بالاسم لا بالـFK
 * (أطباء السيرفي مثلاً يخزّنون areaName نصاً بلا علاقة).
 */
export async function resolveEffectiveAreaNames(userId, opts = {}) {
  const ids = await resolveEffectiveAreaIds(userId, opts);
  if (ids.length === 0) return [];
  const rows = await prisma.area.findMany({
    where:  { id: { in: ids } },
    select: { name: true },
  });
  return rows.map(r => (r.name || '').trim()).filter(Boolean);
}

/**
 * سجلات مناطق المستخدم الفعلية ({ id, name }) — لمواضع تحتاج الاسم والمعرّف معاً
 * (المساعد الذكي، لوحة المندوب التجاري).
 */
export async function resolveEffectiveAreas(userId, opts = {}) {
  const ids = await resolveEffectiveAreaIds(userId, opts);
  if (ids.length === 0) return [];
  return prisma.area.findMany({
    where:   { id: { in: ids } },
    select:  { id: true, name: true },
    orderBy: { name: 'asc' },
  });
}

/**
 * عكس resolveEffectiveAreaIds: مَن المستخدمون الذين تقع هذه المناطق ضمن نطاقهم؟
 *
 * يُستعمل لتوجيه التنبيهات التلقائية للمندوب المسؤول عن منطقة الصيدلية. يجمع
 * المصادر الأربعة نفسها (منطقة مباشرة، مندوب علمي، محافظة، قسم) — فمندوب
 * مُعيَّن على «الكرخ» يستلم تنبيهات مناطق الكرخ دون أن يُعيَّن على كل منطقة.
 *
 * @param {number[]} areaIds
 * @returns {Promise<Map<number, number[]>>} areaId -> userIds
 */
export async function usersForAreaIds(areaIds) {
  const out = new Map();
  if (!areaIds || areaIds.length === 0) return out;
  const add = (areaId, userId) => {
    if (!out.has(areaId)) out.set(areaId, new Set());
    out.get(areaId).add(userId);
  };

  const areas = await prisma.area.findMany({
    where:  { id: { in: areaIds } },
    select: { id: true, provinceId: true, subProvinceId: true },
  });
  const provinceIds    = [...new Set(areas.map(a => a.provinceId).filter(Boolean))];
  const subProvinceIds = [...new Set(areas.map(a => a.subProvinceId).filter(Boolean))];

  // أصحاب راية «كل المناطق» يقعون ضمن نطاق كل منطقة بلا استثناء
  const allAreasUserIds = await userIdsWithAllAreas();
  for (const areaId of areaIds) for (const uid of allAreasUserIds) add(areaId, uid);

  const [direct, viaRep, viaProvince, viaSub] = await Promise.all([
    prisma.userAreaAssignment.findMany({
      where: { areaId: { in: areaIds } }, select: { userId: true, areaId: true },
    }),
    prisma.scientificRepArea.findMany({
      where:  { areaId: { in: areaIds } },
      select: { areaId: true, scientificRep: { select: { linkedUsers: { select: { id: true } } } } },
    }),
    provinceIds.length
      ? prisma.userProvinceAssignment.findMany({
          where: { provinceId: { in: provinceIds } }, select: { userId: true, provinceId: true },
        })
      : Promise.resolve([]),
    subProvinceIds.length
      ? prisma.userSubProvinceAssignment.findMany({
          where: { subProvinceId: { in: subProvinceIds } }, select: { userId: true, subProvinceId: true },
        })
      : Promise.resolve([]),
  ]);

  for (const r of direct) add(r.areaId, r.userId);
  for (const r of viaRep) {
    for (const u of r.scientificRep?.linkedUsers ?? []) add(r.areaId, u.id);
  }
  const byProvince = new Map();
  for (const r of viaProvince) {
    if (!byProvince.has(r.provinceId)) byProvince.set(r.provinceId, []);
    byProvince.get(r.provinceId).push(r.userId);
  }
  const bySub = new Map();
  for (const r of viaSub) {
    if (!bySub.has(r.subProvinceId)) bySub.set(r.subProvinceId, []);
    bySub.get(r.subProvinceId).push(r.userId);
  }
  for (const a of areas) {
    for (const uid of byProvince.get(a.provinceId) ?? []) add(a.id, uid);
    for (const uid of bySub.get(a.subProvinceId) ?? []) add(a.id, uid);
  }

  return new Map([...out].map(([k, v]) => [k, [...v]]));
}

/**
 * الكتابة الوحيدة لـ UserAreaAssignment — يمرّ بها حفظ السوبر أدمن
 * (setUserAreas) وحفظ المدير لمناطق مندوبيه (company-members) معاً، كي لا
 * يتباعد المساران: وراثة صفوف المدير الموازية + مزامنة ScientificRepArea
 * تحدثان هنا مرة واحدة لكليهما.
 *
 * @param {number} userId
 * @param {number[]} areaIds
 * @returns {Promise<{ autoManaged: boolean, effectiveAreaCount?: number }>}
 */
export async function saveUserAreaAssignments(userId, areaIds) {
  const parsedAreaIds = [...new Set(areaIds.map(id => parseInt(id)).filter(Number.isInteger))];

  // راية «كل المناطق تلقائياً» مُفعَّلة ⇒ النطاق مُدار آلياً ولا معنى لحفظ قائمة
  // يدوية. لا نلمس التعيينات المحفوظة كي تعود كما كانت لحظة إطفاء الراية.
  const user = await prisma.user.findUnique({ where: { id: userId }, select: { role: true } });
  if (await userHasAllAreas(userId)) {
    const effective = await resolveEffectiveAreaIds(userId);
    return { autoManaged: true, effectiveAreaCount: effective.length };
  }

  // وراثة صف المدير المكافئ (Area مُفهرسة name,userId فلكل حساب صفّه، ومنطقة
  // المندوب يجب أن تُقابَل بصف المدير ليرى بياناتها). للمندوبين وحدهم: الأدوار
  // الإدارية كانت تنتفخ قائمتها بصفوف مدرائها (163 مقابل 142).
  let finalAreaIds = [...parsedAreaIds];
  try {
    const managerRows = isAllAreasRole(user?.role) ? [] : await prisma.userManagerAssignment.findMany({
      where: { userId },
      select: { managerId: true },
    });
    const managerIds = managerRows.map(r => r.managerId);
    if (managerIds.length > 0 && parsedAreaIds.length > 0) {
      const [chosenAreas, allManagerAreas] = await Promise.all([
        prisma.area.findMany({ where: { id: { in: parsedAreaIds } }, select: { id: true, name: true } }),
        prisma.area.findMany({ where: { userId: { in: managerIds } }, select: { id: true, name: true } }),
      ]);
      const extraIds = [];
      for (const chosen of chosenAreas) {
        const cN = normalizeAreaName(chosen.name);
        // تطابق تام بعد التطبيع فقط — includes كان يربط «الحسينية» بـ«حي الحسين»
        // فيُعيد إضافتها مع كل حفظ رغم حذفها صراحةً.
        const match = allManagerAreas.find(m => normalizeAreaName(m.name) === cN);
        if (match) extraIds.push(match.id);
      }
      finalAreaIds = [...new Set([...parsedAreaIds, ...extraIds])];
    }
  } catch (e) {
    console.warn('[saveUserAreaAssignments] manager area resolution failed (non-fatal):', e.message);
    finalAreaIds = parsedAreaIds;
  }
  // الرئيسية تُحفظ ومعها فرعياتها صراحةً (مواضع كثيرة تقرأ هذا الجدول مباشرة)
  finalAreaIds = await withChildAreas(finalAreaIds);

  await prisma.$transaction([
    prisma.userAreaAssignment.deleteMany({ where: { userId } }),
    ...(finalAreaIds.length ? [prisma.userAreaAssignment.createMany({
      data: finalAreaIds.map(areaId => ({ userId, areaId })),
      skipDuplicates: true,
    })] : []),
  ]);

  // مزامنة الروابط المشتقة (ScientificRepArea).
  try {
    await syncUserAreaDerivedLinks(userId);
  } catch (e) {
    console.warn('[saveUserAreaAssignments] ScientificRepArea sync failed (non-fatal):', e.message);
  }

  return { autoManaged: false };
}
