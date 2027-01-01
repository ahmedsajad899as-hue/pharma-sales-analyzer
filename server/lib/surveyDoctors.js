// ════════════════════════════════════════════════════════════════════════════
// surveyDoctors.js — المصدر الموحّد لأطباء السيرفي
// ────────────────────────────────────────────────────────────────────────────
// يجمع منطق "نطاق المناطق + أطباء السيرفي المُقيّدين بالمناطق" الذي كان مكرراً
// (ومتضارباً) في: doctors.controller (visitsByArea/list)،
// doctor-archive.controller (getArchive/importFromVisits/getSurveyDoctors).
//
// الهدف: تخرج كل الخانات (الزيارات/الأطباء/الأرشيف) من نفس المجموعة تماماً
// فيتطابق العدد، مع الحفاظ على تقييد كل مندوب بمناطقه والمدير يرى كل مناطق فريقه.
//
// كما يوفّر service موحّد لإنشاء/تعديل طبيب السيرفي مع:
//   cascade لصفوف Doctor المرتبطة + تسجيل MasterSurveyEditLog (سجل الإشعارات).
// ════════════════════════════════════════════════════════════════════════════

import { visibleSurveys } from './surveyVisibility.js';
import prisma from './prisma.js';
import { findOrCreateArea } from '../modules/sales/sales.repository.js';
import { resolveAreaByName, requireKnownArea } from './areaResolver.js';
import { normalizeAreaName } from './itemResolver.js';
import { resolveEffectiveAreaIds } from './areaScope.js';
import { OFFICE_SCOPED_ROLES, isOfficeWideRosterRole, getRosterCompanyIds } from './officeScope.js';
import { normalizeRepName, repNameScore } from '../modules/scientific-reps/scientific-reps.service.js';
import { nameTokens, MIN_SOLO_NAME_LEN } from './repNameMatch.js';
import { similarity } from './fuzzyMatch.js';
import { provinceMemberUserIds, provinceAreaIdsByUser, provinceIdsByMember } from './provinceScope.js';
import { buildProvinceLookup, matchProvinceName } from './provinces.js';
import { BAGHDAD_PROVINCE } from './pharmacyRep.js';

// ════════════════════════════════════════════════════════════════════════════
// مطابقة أسماء الأطباء — مشتركة بين استيراد زيارات الأطباء (doctor-visits-
// import.js) واستيراد أطباء السيرفي نفسه (survey-admin.controller.js). كانت
// معرَّفة محلياً في doctor-visits-import.js فقط؛ نُقلت هنا كي يستفيد منها
// الطرفان بلا ازدواج، ويُحفظ التطابق المؤكَّد في مكان واحد (MasterSurveyDoctorAlias).
// ════════════════════════════════════════════════════════════════════════════

// CRM/ملفات خارجية تكتب اسم الطبيب أحياناً "عيادة الدكتور فلان" أو "عيادة
// الدكتورة فلانة" (مؤنث) بدل "فلان/فلانة" وحدها — لو تُرك كما هو، لا يطابق
// السجل الصافي الموجود أصلاً. "الدكتورة" كانت تفلت من الصيغة القديمة لأن
// "الدكتور" وحدها تشترط مسافة تالية مباشرة، والحرف التالي فعلياً "ة" لا مسافة.
const DOCTOR_PREFIX_RE = /^\s*(عيادة\s+)?(الدكتورة|الدكتور|دكتورة|دكتور|د\.?)\s+/i;
// بعض ملفات CRM تلصق تفصيلاً إضافياً (منطقة/حي) بعد اسم الطبيب بشرطة بلا فاصل
// حقيقي («اسماء طه -ابو غريب») — نأخذ الاسم فقط. "/" مستثناة عمداً (قد تكون
// جزءاً من الاسم نفسه لا فاصلاً)؛ leadingSegment في doctor-visits-import.js
// يعالج "/" على مستوى الاستخراج المبكر لعمود client كاملاً.
const TRAILING_DASH_RE = /^(.+?)\s*[-–]\s*\S.*$/;
export function cleanDoctorName(name) {
  let s = String(name ?? '').trim();
  for (let i = 0; i < 3 && DOCTOR_PREFIX_RE.test(s); i++) s = s.replace(DOCTOR_PREFIX_RE, '').trim();
  const m = s.match(TRAILING_DASH_RE);
  if (m) s = m[1].trim();
  return s;
}

/** مفتاح تصنيف موحّد للاسم — نفس المفتاح يُستخدم عند القراءة وعند حفظ الرابط لاحقاً. */
export function doctorLinkKey(name, areaName) {
  return `${normalizeRepName(cleanDoctorName(name))}|${normalizeAreaName(areaName || '')}`;
}

// عتبة تشابه الكلمة الواحدة لاعتمادها "كلمة مشتركة" رغم اختلاف تهجئتها حرفياً
// («داود» ↔ «داوود» بفارق حرف واحد فقط) — أشد من عتبات fuzzyMatch الافتراضية
// (0.85/0.55/0.8) عمداً كي لا تخلط بين اسمين مختلفين فعلاً بمصادفة قرب الطول
// («محمد» ↔ «احمد» تشابهها 0.75 فقط، تحت هذه العتبة تحديداً).
const DOCTOR_WORD_SIM_FLOOR = 0.8;

/**
 * نفس فلسفة repNameScore (كلمتان مشتركتان على الأقل، ثم تقاطع×0.7 + تغطية×0.3)
 * لكن "الكلمة المشتركة" هنا لا تشترط تطابقاً حرفياً تاماً — تُحتسب أيضاً كلمة
 * قريبة جداً بالتهجئة (تشابه ≥ DOCTOR_WORD_SIM_FLOOR) لكلمة في الاسم الآخر لم
 * تُستهلك بعد. الحاجة الفعلية: أسماء أطباء مستورَدة من ملفات مختلفة كثيراً ما
 * تختلف بحرف واحد ضمن كلمة واحدة فقط من الاسم ("اياد داود سلمان" في ملف مقابل
 * "اياد داوود" في السيرفي) — repNameScore وحدها تشترط تطابقاً حرفياً للكلمة
 * فتُسقِط "داود"≠"داوود" فيبقى شبه مشترك واحد فقط ("اياد")، فتُرجِع صفراً رغم
 * قرب الاسمين الواضح، فيقع الصف في "بلا مرشّح" (unrelated) بدل حتى مجرد
 * السؤال (pending) عنه. لا تُستعمل لمطابقة أسماء المندوبين (repNameScore تبقى
 * كما هي هناك) — الأطباء وحدهم يستفيدون من هذا التسامح الإضافي.
 */
// تشابه كلمتين — نفس أزواج الكلمات (محمد/احمد…) تتكرّر ملايين المرات عبر مطابقة
// آلاف الأسماء، وليفنشتاين كان معظم زمن الاستيراد. السقف يمنع تضخّم الذاكرة.
const wordSimCache = new Map();
let wordSimCacheSize = 0;
function wordSimilarity(a, b) {
  if (a === b) return 1;
  const [x, y] = a < b ? [a, b] : [b, a];
  let row = wordSimCache.get(x);
  if (!row) { row = new Map(); wordSimCache.set(x, row); }
  let v = row.get(y);
  if (v === undefined) {
    if (wordSimCacheSize > 500000) { wordSimCache.clear(); wordSimCacheSize = 0; row = new Map(); wordSimCache.set(x, row); }
    v = similarity(x, y);
    row.set(y, v);
    wordSimCacheSize++;
  }
  return v;
}

function fuzzyDoctorNameScore(a, b) {
  const na = normalizeRepName(a), nb = normalizeRepName(b);
  if (!na || !nb) return 0;
  if (na === nb) return 1;
  const ta = na.split(' ').filter(Boolean);
  const tb = nb.split(' ').filter(Boolean);
  if (ta.length < 2 || tb.length < 2) return 0; // كلمة واحدة لا تكفي دليلاً هنا أيضاً
  const usedB = new Set();
  let shared = 0;
  for (const t of ta) {
    let bestIdx = -1, bestSim = 0;
    tb.forEach((bt, i) => {
      if (usedB.has(i)) return;
      const sim = wordSimilarity(t, bt);
      if (sim > bestSim) { bestSim = sim; bestIdx = i; }
    });
    if (bestIdx !== -1 && bestSim >= DOCTOR_WORD_SIM_FLOOR) { shared++; usedB.add(bestIdx); }
  }
  if (shared < 2) return 0;
  const containment = shared / Math.min(ta.length, tb.length);
  const overall     = shared / Math.max(ta.length, tb.length);
  return containment * 0.7 + overall * 0.3;
}

/**
 * درجة تطابق طبيب واحدة (0..1): الاسم هو الأساس (محرك تشابه أسماء المندوبين
 * — كلمتان مشتركتان على الأقل — مع تسامح إضافي بتشابه الكلمة المفردة، راجع
 * fuzzyDoctorNameScore)، وتُضاف نقاط ترجيح عند تطابق المنطقة/الاختصاص/
 * الصيدلية أيضاً.
 */
export function doctorMatchScore(cand, target) {
  const nameScore = Math.max(repNameScore(cand.name, target.name), fuzzyDoctorNameScore(cand.name, target.name));
  if (nameScore === 0) return 0;
  let bonus = 0;
  if (cand.areaName && target.areaName && normalizeAreaName(cand.areaName) === normalizeAreaName(target.areaName)) bonus += 0.12;
  if (cand.specialty && target.specialty && normalizeRepName(cand.specialty) === normalizeRepName(target.specialty)) bonus += 0.08;
  if (cand.pharmacyName && target.pharmacyName && normalizeRepName(cand.pharmacyName) === normalizeRepName(target.pharmacyName)) bonus += 0.05;
  return Math.min(1, nameScore + bonus);
}

export const DOCTOR_ASK_FLOOR = 0.45; // أدنى نقاط يُعتَد بها كمرشَّح يُعرض للمستخدم

/**
 * فهرس يُرجع فقط المرشَّحين الذين **يمكن** أن تعطيهم doctorMatchScore نقاطاً > 0،
 * بنفس ترتيبهم الأصلي في القائمة — فالنتيجة مطابقة حرفياً لمسح القائمة كاملة.
 *
 * السبب: استيراد الزيارات كان يقيّم كل اسم مختلف في الملف مقابل كل طبيب في
 * الحساب (1500 اسم × 4000 طبيب = 6 ملايين مقارنة ليفنشتاين + تطبيع regex)، فيحجز
 * حلقة أحداث Node ٥+ دقائق — يتجمّد التطبيق كله لكل المستخدمين ويعود الطلب 504.
 *
 * شروط النقاط > 0 (مرآة repNameScore + fuzzyDoctorNameScore بالضبط)، أيّها يكفي:
 *   - كلمتان على الأقل من كلمات المرشّح قريبتان (تشابه ≥ 0.8) من كلمات الاسم؛
 *   - كلمتان مشتركتان حرفياً بعد لصق «عبد/ابو» (nameTokens) في أي من الاتجاهين؛
 *   - الاسمان متطابقان بعد اللصق؛
 *   - حالة الاسم المفرد (كلمة واحدة ≥ MIN_SOLO_NAME_LEN = أول كلمة في الآخر).
 * الفهرس يُرجع مجموعة أوسع قليلاً من ذلك أحياناً — لا أضيق أبداً.
 */
export function buildDoctorNameIndex(list = [], getName = d => d.name) {
  const items = [];
  const bySplit = new Map();  // كلمة → [موضع المرشّح لكل ظهور]
  const byMerged = new Map(); // كلمة ملصوقة → Map(موضع → عدد ظهورها فيه)
  const byJoin = new Map();   // الاسم الملصوق كاملاً → [موضع]
  const byFirst = new Map();  // أول كلمة ملصوقة لمرشّح متعدد الكلمات → [موضع]
  const soloByTok = new Map(); // مرشّح بكلمة واحدة → [موضع]
  const byLen = new Map();    // طول الكلمة → Set(كلمة) — لحصر مقارنات التشابه
  const nearCache = new Map();
  const push = (map, key, v) => { if (!map.has(key)) map.set(key, []); map.get(key).push(v); };

  const add = (item) => {
    const idx = items.length;
    items.push(item);
    const norm = normalizeRepName(getName(item));
    if (!norm) return;
    for (const t of norm.split(' ').filter(Boolean)) {
      push(bySplit, t, idx);
      if (!byLen.has(t.length)) byLen.set(t.length, new Set());
      if (!byLen.get(t.length).has(t)) { byLen.get(t.length).add(t); nearCache.clear(); }
    }
    const merged = nameTokens(norm);
    for (const t of merged) {
      if (!byMerged.has(t)) byMerged.set(t, new Map());
      const m = byMerged.get(t);
      m.set(idx, (m.get(idx) ?? 0) + 1);
    }
    push(byJoin, merged.join(' '), idx);
    if (merged.length > 1) push(byFirst, merged[0], idx);
    else if (merged.length === 1) push(soloByTok, merged[0], idx);
  };
  for (const it of list) add(it);

  // كل كلمات الفهرس القريبة من t (تشابه ≥ 0.8). التشابه ≥ 0.8 يستلزم فرق طول
  // ≤ 20% من الأطول، فتُقارَن الكلمات ضمن نافذة الطول هذه فقط.
  const nearWords = (t) => {
    if (nearCache.has(t)) return nearCache.get(t);
    const out = [];
    const L = t.length;
    for (const [len, words] of byLen) {
      if (Math.abs(len - L) > 0.2 * Math.max(len, L)) continue;
      for (const w of words) if (wordSimilarity(t, w) >= DOCTOR_WORD_SIM_FLOOR) out.push(w);
    }
    nearCache.set(t, out);
    return out;
  };

  const candidatesFor = (name) => {
    const norm = normalizeRepName(name);
    if (!norm) return [];
    const hit = new Set();
    // (1) كلمتان قريبتان على الأقل (fuzzyDoctorNameScore)
    // شرط الكلمتين يُحسب بالتكرار («نادية نادية» كلمتان) كما في fuzzyDoctorNameScore
    const splitAll = norm.split(' ').filter(Boolean);
    const splitQ = [...new Set(splitAll)];
    if (splitAll.length >= 2) {
      const near = new Set();
      for (const t of splitQ) for (const w of nearWords(t)) near.add(w);
      const cnt = new Map();
      for (const w of near) for (const idx of bySplit.get(w) ?? []) cnt.set(idx, (cnt.get(idx) ?? 0) + 1);
      for (const [idx, c] of cnt) if (c >= 2) hit.add(idx);
    }
    // (2) كلمتان مشتركتان حرفياً بعد اللصق (repNameScore، بالاتجاهين)
    const merged = nameTokens(norm);
    const qCount = new Map();
    for (const t of merged) qCount.set(t, (qCount.get(t) ?? 0) + 1);
    const fromQ = new Map(), fromC = new Map();
    for (const [t, qc] of qCount) {
      for (const [idx, cc] of byMerged.get(t) ?? []) {
        fromQ.set(idx, (fromQ.get(idx) ?? 0) + qc);
        fromC.set(idx, (fromC.get(idx) ?? 0) + cc);
      }
    }
    for (const [idx, c] of fromQ) if (c >= 2 || fromC.get(idx) >= 2) hit.add(idx);
    // (3) تطابق الاسم الملصوق كاملاً
    for (const idx of byJoin.get(merged.join(' ')) ?? []) hit.add(idx);
    // (4) الاسم المفرد
    if (merged.length === 1 && merged[0].length >= MIN_SOLO_NAME_LEN) {
      for (const idx of byFirst.get(merged[0]) ?? []) hit.add(idx);
    } else if (merged.length > 1 && merged[0].length >= MIN_SOLO_NAME_LEN) {
      for (const idx of soloByTok.get(merged[0]) ?? []) hit.add(idx);
    }
    return [...hit].sort((a, b) => a - b).map(i => items[i]);
  };

  return { add, candidatesFor };
}

// الأدوار الميدانية (مُقيّدة بمناطقها). المدراء يرون كامل الفريق.
const FIELD_ROLES = new Set(['user', 'scientific_rep', 'supervisor', 'commercial_rep']);
export const isFieldRole = (role) => FIELD_ROLES.has(role);

// ── مناطق مستخدم واحد ──────────────────────────────────────────────────────
// المصادر الثلاثة (UserAreaAssignment + ScientificRepArea + مناطق المحافظات
// المعيّنة) موحّدة في areaScope.js — راجعه لسبب التوحيد.
async function areaIdsForUser(userId, linkedRepId) {
  return resolveEffectiveAreaIds(userId, { linkedRepId: linkedRepId ?? null });
}

// حل معرّف المندوب العلمي لمستخدم (linkedRepId ثم fallback عبر ScientificRepresentative.userId)
export async function resolveRepId(userId, linkedRepId) {
  if (linkedRepId) return linkedRepId;
  const own = await prisma.scientificRepresentative.findFirst({ where: { userId }, select: { id: true } });
  return own?.id ?? null;
}

// أدوار إدارية وسيطة لا تزور أطباء بنفسها — تُستبعد من تجميع «الشركة الرئيسية»
// كما تُستبعد من شرائح «المندوب» في getManagerSubReps (doctors.controller.js).
// تشمل أيضاً الأدوار المكتبية (office_manager/office_hr/office_employee — راجع
// officeScope.js): لا تزور أطباء بنفسها، وبما أنها تحمل الآن كل شركات مكتبها
// isPrimary=true معاً فضمّها هنا كان سيجعلها "تطابق" أي companyId في
// resolveCompanyMembers، لا شركة فريقها الفعلية فقط.
const MANAGEMENT_ROLES = new Set(['company_manager', 'team_leader', ...OFFICE_SCOPED_ROLES]);

// استثناء: قائد الفريق قد تُنسَب له زيارات فعلية عبر استيراد ملف (خلافاً لبقية
// أدوار MANAGEMENT_ROLES التي لا تزور أطباء بنفسها إطلاقاً)، ومطلوب احتسابها
// ضمن إجمالي "الكل"/شركة محددة لمدير الشركة حصراً — لا لمدير المكتب أو موظف
// المكتب، اللذين يجب ألا يريا زيارات قائد الفريق إطلاقاً (نفس استثناء
// getManagerSubReps في doctors.controller.js وnفس المبرر).
function excludedManagementRoles(viewerRole) {
  return viewerRole === 'company_manager'
    ? new Set([...MANAGEMENT_ROLES].filter(r => r !== 'team_leader'))
    : MANAGEMENT_ROLES;
}

// ── resolveCompanyMembers(managerId, companyId) ──────────────────────────────
// أعضاء فريق المدير الذين «شركتهم الرئيسية» (UserCompanyAssignment isPrimary)
// هي companyId — تُستخدم لتصفية شاشة الزيارات حسب «الشركة الرئيسية» لكل
// فريق/مندوب، لا حسب مندوب واحد.
//
// عمداً بلا المدير نفسه: مدير المكتب عادةً مُعيَّن على مناطق إدارية واسعة
// (محافظات كاملة) لأغراض الإشراف العام، لا لأنه يزور أطباءها بنفسه. ضمّه هنا
// كان يُسرّب كل نطاقه الإداري إلى أي شركة تصادف كونها «شركته الرئيسية» هو
// شخصياً، فتظهر تلك الشركة بعدد الإجمالي الكامل بدل عدد مندوبيها فقط.
// ── «المسوقين» (مندوبو الفارمسي لاين، repKind='pharmacy') ─────────────────────
// في خانة «الشركة الرئيسية» بتحليل الكولات يُجمَعون تحت شريحة واحدة «المسوقين»
// بدل أسماء شركاتهم — شركة افتراضية بمعرّف سالب لا تقابل أي صف ScientificCompany.
export const MARKETERS_COMPANY = { id: -1, name: 'المسوقين' };

/** أيٌّ من هؤلاء المستخدمين مندوب فارمسي لاين (عبر linkedRepId أو ScientificRepresentative.userId). */
export async function marketerUserIds(userIds) {
  if (!userIds.length) return new Set();
  const [viaLink, viaOwner] = await Promise.all([
    prisma.user.findMany({ where: { id: { in: userIds }, linkedRep: { repKind: 'pharmacy' } }, select: { id: true } }),
    prisma.scientificRepresentative.findMany({ where: { userId: { in: userIds }, repKind: 'pharmacy' }, select: { userId: true } }),
  ]);
  return new Set([...viaLink.map(u => u.id), ...viaOwner.map(r => r.userId)]);
}

export async function resolveCompanyMembers(managerId, companyId, managerRole = null) {
  let candidates;
  let matched;
  const isMarketers = companyId === MARKETERS_COMPANY.id;

  if (isMarketers) {
    // كل مسوّقي فريق/مكتب هذا المدير، أياً كانت شركتهم الرئيسية
    if (managerRole && isOfficeWideRosterRole(managerRole)) {
      const companyIds = await getRosterCompanyIds({ id: managerId, role: managerRole });
      candidates = companyIds.length ? await prisma.user.findMany({
        where: {
          isActive: true,
          role: { notIn: [...MANAGEMENT_ROLES, 'product_manager'] },
          companyAssignments: { some: { companyId: { in: companyIds } } },
        },
        select: { id: true, linkedRepId: true, role: true },
      }) : [];
    } else {
      const subs = await prisma.userManagerAssignment.findMany({
        where: { managerId, user: { isActive: true } },
        include: { user: { select: { id: true, linkedRepId: true, role: true } } },
      });
      const excluded = excludedManagementRoles(managerRole);
      candidates = subs.map(s => s.user).filter(u => !excluded.has(u.role));
    }
    matched = await marketerUserIds(candidates.map(c => c.id));
  } else if (managerRole && isOfficeWideRosterRole(managerRole)) {
    // الأدوار المكتبية تشرف على مكتبها كله دفعة واحدة (officeScope.js يمنحها كل
    // شركات المكتب تلقائياً)، لا على مرؤوسين مُعيَّنين لها شخصياً بـ
    // UserManagerAssignment — فعضوية الفريق هنا كل من «شركته الرئيسية» هي
    // companyId، بصرف النظر عن تبعيته الإدارية (نفس منطق getManagerSubReps
    // وscientific-reps.service.js) — وإلا يبقى حساب مثل HR يرى صفراً دائماً
    // رغم إشرافه الفعلي على نفس فريق مدير المكتب.
    candidates = await prisma.user.findMany({
      where: {
        isActive: true,
        role: { notIn: [...MANAGEMENT_ROLES, 'product_manager'] },
        companyAssignments: { some: { companyId, isPrimary: true } },
      },
      select: { id: true, linkedRepId: true, role: true },
    });
    matched = new Set(candidates.map(c => c.id));
  } else {
    // حساب معطَّل (User.isActive=false) يختفي من تحليل الكولات — زياراته تبقى محفوظة.
    const subs = await prisma.userManagerAssignment.findMany({
      where: { managerId, user: { isActive: true } },
      include: { user: { select: { id: true, linkedRepId: true, role: true } } },
    });
    const excluded = excludedManagementRoles(managerRole);
    candidates = subs.map(s => s.user).filter(u => !excluded.has(u.role));
    if (!candidates.length) return [];

    const assignments = await prisma.userCompanyAssignment.findMany({
      where: { userId: { in: candidates.map(c => c.id) }, companyId, isPrimary: true },
      select: { userId: true },
    });
    matched = new Set(assignments.map(a => a.userId));
  }

  // المسوّقون خارج شرائح الشركات الحقيقية — شريحة «المسوقين» وحدها تضمّهم
  if (!isMarketers && matched.size) {
    const marketers = await marketerUserIds([...matched]);
    for (const id of marketers) matched.delete(id);
  }
  const matchedCandidates = candidates.filter(c => matched.has(c.id));
  const repIds = await Promise.all(matchedCandidates.map(c => resolveRepId(c.id, c.linkedRepId ?? null)));
  return matchedCandidates.map((c, i) => ({ userId: c.id, repId: repIds[i] }));
}

// ── buildAreaNameIndex(areaRecords) ──────────────────────────────────────────
// خريطة "اسم مطبَّع → صف Area" لمجموعة مناطق، مضافاً إليها كل تهجئة سبق ربطها
// بإحداها عبر AreaAlias (دمج يدوي أو ربط ضبابي تلقائي عند الاستيراد — راجع
// areaResolver.js وmergeAreaInto). بدون هذا، طبيب/صيدلية سيرفي مخزَّن بالاسم
// (نص خام بلا FK) بتهجئة قديمة أو مختلفة قليلاً عن الاسم القانوني يبقى غير
// مرئي رغم أن منطقته الحقيقية ضمن النطاق فعلاً.
export async function buildAreaNameIndex(areaRecords) {
  const normToArea = new Map(areaRecords.map(a => [normalizeAreaName(a.name), a]));
  const areaIds = areaRecords.map(a => a.id);
  if (areaIds.length) {
    const aliasRows = await prisma.areaAlias.findMany({
      where: { areaId: { in: areaIds } }, select: { fromKey: true, areaId: true },
    });
    const areaById = new Map(areaRecords.map(a => [a.id, a]));
    for (const alias of aliasRows) {
      const target = areaById.get(alias.areaId);
      if (target && !normToArea.has(alias.fromKey)) normToArea.set(alias.fromKey, target);
    }
    // فرعية تُكتب أحياناً مركّبة مع رئيسيتها: «الدورة الطعمة» / «الطعمة الدورة»
    const subs = await prisma.area.findMany({
      where: { id: { in: areaIds }, parentId: { not: null } },
      select: { id: true, name: true, parent: { select: { name: true } } },
    });
    for (const s of subs) {
      const c = normalizeAreaName(s.name), p = normalizeAreaName(s.parent.name);
      for (const key of [`${p} ${c}`, `${c} ${p}`]) if (!normToArea.has(key)) normToArea.set(key, areaById.get(s.id));
    }
  }
  return normToArea;
}

/**
 * مناطق العرض المختار (بغداد / محافظة) — مصدر واحد للشاشة ولملخص كل المندوبين. null = بلا تقييد.
 * صف بلا محافظة يُعرف من اسمه إن كان اسم محافظة أو مركزها («الكوت»)، وإلا يبقى ظاهراً في
 * عرض بغداد والمندوب (لا دليل أنه خارجه).
 * restrict(ids, repUserId): { areaIds, foreignAreaKeys } — المفاتيح أسماء لأن الزيارة تُقارَن
 * بالاسم، واسم موجود أيضاً داخل العرض (الحسينية ببغداد وكربلاء) لا يُعدّ خارجه. null = لا تقييد عليه.
 */
export async function loadProvinceView({ provinceScope = null, provinceId = null } = {}) {
  if (!provinceId && provinceScope !== 'baghdad' && provinceScope !== 'province') return null;
  const [provinces, all, members] = await Promise.all([
    prisma.province.findMany({ select: { id: true, name: true, aliases: true } }),
    prisma.area.findMany({ select: { id: true, name: true, provinceId: true } }),
    provinceScope === 'province' && !provinceId ? provinceIdsByMember() : null,
  ]);
  const lookup = buildProvinceLookup(provinces);
  const baghdad = new Set(provinces.filter(p => p.name === BAGHDAD_PROVINCE).map(p => p.id));
  return {
    restrict(ids, repUserId = null) {
      const allowed = provinceId ? new Set([provinceId]) : members ? members.get(repUserId) : baghdad;
      if (!allowed?.size) return null;
      const allows = a => {
        if (provinceId) return a.provinceId === provinceId;
        const pid = a.provinceId ?? matchProvinceName(a.name, lookup)?.id ?? null;
        return pid === null || allowed.has(pid);
      };
      const wanted = new Set(ids);
      const inView = all.filter(allows);
      const areaIds = inView.filter(a => wanted.has(a.id)).map(a => a.id);
      // مندوب في عرض بغداد وكل مناطقه محافظات (لم يُضف لفريق محافظة بعد): لا تُفرَّغ شاشته
      if (repUserId && !provinceId && !areaIds.length) return null;
      const inside = new Set(inView.map(a => normalizeAreaName(a.name)));
      const foreignAreaKeys = new Set(all
        .filter(a => a.provinceId != null || !allows(a))
        .map(a => normalizeAreaName(a.name)).filter(k => !inside.has(k)));
      return { areaIds, foreignAreaKeys };
    },
  };
}

// ── resolveAreaScope(user, { repUserId, companyId }) ─────────────────────────
// يُرجع نطاق المناطق + السيرفيات النشطة:
//   - مندوب ميداني: مناطقه هو.
//   - مدير + repUserId: مناطق ذاك المندوب.
//   - مدير + companyId (مدير المكتب فقط عملياً): اتحاد مناطق أعضاء الفريق
//     (المندوبين فقط، بلا المدير نفسه — راجع resolveCompanyMembers) الذين
//     شركتهم الرئيسية هي هذه.
//   - مدير (الكل): اتحاد مناطق المدير + كل مندوبي فريقه (UserManagerAssignment).
//   provinceScope ('baghdad'|'province'|null): في فروع «الكل»/الشركة يُبقي مندوبي
//   بغداد وحدهم أو مندوبي فرق المحافظات وحدهم (زر «مندوبي المحافظات» بالواجهة).
//   provinceId (مع provinceScope='province'): أعضاء هذه المحافظة وحدها ومناطقها وحدها.
//   المناطق تتبع العرض أيضاً لا المندوبون وحدهم (ومع repUserId كذلك): عرض بغداد بلا مناطق
//   المحافظات، ومندوب محافظة بمناطق محافظاته — ولو كانت محافظة أخرى معيَّنة لحسابه.
export async function resolveAreaScope(user, { repUserId = null, companyId = null, provinceScope = null, provinceId = null } = {}) {
  const ids = new Set();
  const provSet = (provinceScope === 'baghdad' || provinceScope === 'province') ? await provinceMemberUserIds() : null;
  const provinceMembers = provinceId ? await provinceIdsByMember() : null;
  const inScope = uid => (!provSet || provSet.has(uid) === (provinceScope === 'province'))
    && (!provinceMembers || !!provinceMembers.get(uid)?.has(provinceId));
  // شبكة أمان «مناطق أطباء المدير» تخص بغداد — لا تُضاف لعرض المحافظات
  const ownerSafetyNet = provinceScope !== 'province';
  const memberUserIds = new Set(); // لطبقة الزيارات: مَن تُحتسب زياراتهم
  const memberRepIds  = new Set(); // معرّفات المندوب العلمي المقابلة

  const addMember = (uid, repId) => {
    if (uid) memberUserIds.add(uid);
    if (repId) memberRepIds.add(repId);
  };

  if (isFieldRole(user.role)) {
    const u = await prisma.user.findUnique({ where: { id: user.id }, select: { linkedRepId: true } });
    const repId = await resolveRepId(user.id, u?.linkedRepId ?? null);
    addMember(user.id, repId);
    (await areaIdsForUser(user.id, repId)).forEach(id => ids.add(id));
  } else if (repUserId) {
    const u = await prisma.user.findUnique({ where: { id: repUserId }, select: { linkedRepId: true, role: true } });
    const repId = await resolveRepId(repUserId, u?.linkedRepId ?? null);
    // قائد الفريق: زياراته هو فقط (scientificRepId الخاص به). مطابقة userId تلتقط
    // زيارات بلا مندوب محسوم رفعها بحسابه نيابةً عن مندوبيه — فتُسقَط حين له سجل مندوب.
    addMember(u?.role === 'team_leader' && repId ? null : repUserId, repId);
    (await areaIdsForUser(repUserId, repId)).forEach(id => ids.add(id));
  } else if (companyId) {
    const members = (await resolveCompanyMembers(user.id, companyId, user.role)).filter(m => inScope(m.userId));
    // مُوازٍ لا متسلسل — استعلامات كل عضو مستقلة عن الآخر، وتسلسلها كان يُراكم
    // زمن ذهاب-وإياب الشبكة عضواً بعد عضو (راجع نفس التعليق في الفرع "الكل" أدناه).
    const areaIdLists = await Promise.all(members.map(m => areaIdsForUser(m.userId, m.repId)));
    members.forEach((m, i) => { addMember(m.userId, m.repId); areaIdLists[i].forEach(id => ids.add(id)); });
  } else if (isOfficeWideRosterRole(user.role)) {
    // مدير مكتب/HR/موظف مكتب يختار "الكل": هذه الأدوار تشرف على المكتب كله
    // (كل شركاته دفعة واحدة عبر officeScope.js) لا على مرؤوسين شخصيين عبر
    // UserManagerAssignment — نفس فرع OFFICE_SCOPED_ROLES في resolveCompanyMembers
    // وgetManagerSubReps أعلاه بالضبط. بدون هذا الفرع كانت "الكل" تسقط للفرع
    // العام أدناه (userManagerAssignment.managerId=هذا الحساب) الذي يبقى شبه
    // فارغ لهذه الأدوار، فتظهر شركة واحدة فقط (أياً كانت الصدفة) بدل كل شركات
    // المكتب ومندوبيها معاً.
    const companyIds = await getRosterCompanyIds(user);
    // عرض المحافظات يضمّ قادة فرقها (المدير العلمي للمحافظة يزور فعلاً) — خلافاً لقادة
    // بغداد الذين لا يُحسبون لهذه الأدوار (راجع excludedManagementRoles).
    const hiddenRoles = [...MANAGEMENT_ROLES, 'product_manager'].filter(r => !(provinceScope === 'province' && r === 'team_leader'));
    const subUsers = (companyIds.length ? await prisma.user.findMany({
      where: {
        isActive: true,
        companyAssignments: { some: { companyId: { in: companyIds } } },
        role: { notIn: hiddenRoles },
      },
      select: { id: true, linkedRepId: true },
    }) : []).filter(u => inScope(u.id));
    const repIds = await Promise.all(subUsers.map(u => resolveRepId(u.id, u.linkedRepId ?? null)));
    subUsers.forEach((u, i) => addMember(u.id, repIds[i]));
    const areaIdLists = await Promise.all(subUsers.map((u, i) => areaIdsForUser(u.id, repIds[i])));
    areaIdLists.forEach(list => list.forEach(id => ids.add(id)));
    // نفس شبكة الأمان في الفرع العام أدناه (إضافة فقط، لا تُنقِص التغطية).
    const ownerDoctorAreas = ownerSafetyNet ? await prisma.doctor.findMany({
      where: { userId: user.id, areaId: { not: null } },
      select: { areaId: true }, distinct: ['areaId'],
    }) : [];
    ownerDoctorAreas.forEach(d => ids.add(d.areaId));
  } else {
    // مدير "الكل": مناطقه + كل مندوبي الفريق الفعليين (بلا أدوار الإدارة
    // الوسيطة — مدير الشركة وقائد التيم لا يزوران أطباء بنفسهما، فضمّهما هنا
    // كان يُحسب أي زيارة مسجَّلة تحت حسابهما الشخصي ضمن إجمالي "الكل"). استثناء
    // قائد الفريق لمدير الشركة تحديداً — راجع excludedManagementRoles أعلاه.
    const [ownU, allSubs] = await Promise.all([
      prisma.user.findUnique({ where: { id: user.id }, select: { linkedRepId: true } }),
      prisma.userManagerAssignment.findMany({
        where: { managerId: user.id, user: { isActive: true } }, // المعطَّل لا يُحتسب في «الكل»
        include: { user: { select: { id: true, linkedRepId: true, role: true } } },
      }),
    ]);
    const excluded = excludedManagementRoles(user.role);
    const subs = allSubs.filter(s => !excluded.has(s.user.role));
    // مُوازٍ لا متسلسل — كل عضو فريق يستدعي resolveRepId + areaIdsForUser (عدة
    // استعلامات مستقلة بذاتها)، وكانت مُنتظَرة عضواً بعد عضو (await داخل for)
    // فيتراكم زمن ذهاب-وإياب الشبكة خطياً مع عدد أعضاء الفريق — أبطأ خانة في
    // صفحة تحليل الكولات لمدير بفريق كبير. لا تغيير في النتيجة (Set لاحقاً).
    const members = [
      { userId: user.id, linkedRepId: ownU?.linkedRepId ?? null },
      ...subs.map(s => ({ userId: s.user.id, linkedRepId: s.user.linkedRepId ?? null })),
    ].filter(m => inScope(m.userId));
    const repIds = await Promise.all(members.map(m => resolveRepId(m.userId, m.linkedRepId)));
    members.forEach((m, i) => addMember(m.userId, repIds[i]));
    const areaIdLists = await Promise.all(members.map((m, i) => areaIdsForUser(m.userId, repIds[i])));
    areaIdLists.forEach(list => list.forEach(id => ids.add(id)));
    // شبكة أمان: ضمّ مناطق أطباء المدير الحاليين (حتى لا ينخفض الرقم عن الوضع
    // السابق لو كانت تعيينات مناطق الفريق ناقصة). إضافة فقط — لا تُنقِص التغطية.
    const ownerDoctorAreas = ownerSafetyNet ? await prisma.doctor.findMany({
      where: { userId: user.id, areaId: { not: null } },
      select: { areaId: true }, distinct: ['areaId'],
    }) : [];
    ownerDoctorAreas.forEach(d => ids.add(d.areaId));
  }

  // سيرفي المحافظة يُبنى من الزيارات (provinceVisitSurvey.js): كل مناطق محافظة العضو
  // في نطاقه، ولو لم تُعيَّن له منطقة بعينها — وإلا اختفت زياراته عن الشاشة.
  const scopeUsers = [...new Set([...memberUserIds, repUserId].filter(Boolean))];
  for (const list of (await provinceAreaIdsByUser(scopeUsers)).values()) list.forEach(id => ids.add(id));

  const candidateIds = [...ids].filter(Boolean);
  const view = (await loadProvinceView({ provinceScope, provinceId }))?.restrict(candidateIds, repUserId) ?? null;
  const areaIds = view?.areaIds ?? candidateIds;
  const areaRecords = areaIds.length
    ? await prisma.area.findMany({ where: { id: { in: areaIds } }, select: { id: true, name: true } })
    : [];
  const normToArea = await buildAreaNameIndex(areaRecords);

  const surveys = await prisma.masterSurvey.findMany({ where: visibleSurveys(user.id), select: { id: true } });
  const surveyIds = surveys.map(s => s.id);

  // زيارة عضو في محافظة أخرى (مندوب بمحافظتين، أو زار خارج محافظته) ليست من هذا العرض.
  const foreignAreaKeys = view ? new Set([...view.foreignAreaKeys].filter(k => !normToArea.has(k))) : null;

  return {
    areaIds, areaRecords, normToArea, normAreaNames: [...normToArea.keys()], surveyIds,
    memberUserIds: [...memberUserIds].filter(Boolean),
    memberRepIds:  [...memberRepIds].filter(Boolean),
    foreignAreaKeys,
  };
}

/** هل تقع منطقة هذه الزيارة في محافظة غير المحافظة المختارة في النطاق؟ */
export function isForeignAreaVisit(scope, areaName) {
  return !!scope.foreignAreaKeys && !!areaName && scope.foreignAreaKeys.has(normalizeAreaName(areaName));
}

// ── overlayVisits(scope, dateFilter) ─────────────────────────────────────────
// يجمع زيارات كل أعضاء النطاق ويُنشئ خرائط بحث بالـmasterSurveyDoctorId والاسم.
export async function buildVisitOverlay(scope, dateFilter) {
  const orClauses = [];
  if (scope.memberRepIds.length)  orClauses.push({ scientificRepId: { in: scope.memberRepIds } });
  // مطابقة userId (مَن حفظ/رفع الزيارة) مقصورة على الزيارات بلا مندوب علمي محسوم
  // (مدير يسجّل زيارته شخصياً بلا ScientificRepresentative). زيارة لها
  // scientificRepId فعلي — وهي كل زيارات الاستيراد الجماعي، رقم الملف يُنسَب
  // فيها userId لمَن رفع الملف لا للمندوب الفعلي — تُنسب لذلك المندوب حصراً؛
  // بدون هذا القيد كانت الزيارة تظهر لمن رفع الملف بصرف النظر عن مندوبها
  // الحقيقي، فيختلف عدد "الزيارات" باختلاف مَن يفتح الشاشة رغم تطابق مناطقهم.
  if (scope.memberUserIds.length) orClauses.push({ scientificRepId: null, userId: { in: scope.memberUserIds } });
  const bySurveyDocId = new Map();
  const byName = new Map();
  if (!orClauses.length) return { bySurveyDocId, byName, all: [] };

  const visits = await prisma.doctorVisit.findMany({
    // isActive=false → زيارات ملف استيراد إكسل مُعطَّل (VisitImportFile) — تبقى
    // محفوظة لكن تُخفى من شاشة الزيارات حتى يُعاد تفعيل الملف.
    where: { OR: orClauses, isActive: true, ...(dateFilter ? { visitDate: dateFilter } : {}) },
    select: {
      id: true, visitDate: true, feedback: true, feedbackSource: true, notes: true, itemName: true, geoCorrect: true,
      item: { select: { id: true, name: true } },
      doctor: { select: { id: true, masterSurveyDoctorId: true, name: true, specialty: true, pharmacyName: true, area: { select: { name: true } }, masterSurveyDoctor: { select: { areaName: true, isActive: true } } } },
      scientificRep: { select: { name: true } },
      user: { select: { displayName: true, username: true } },
    },
    orderBy: { visitDate: 'desc' },
  });
  // كل زيارات النطاق — ليكشف المستدعي أيّها لم يُلصَق بأي طبيب ظاهر في مناطق النطاق.
  const all = [];
  for (const v of visits) {
    // ايتم محفوظ نصاً (لا يطابق الكتالوج) يُعرض كأي ايتم آخر — بمعرّف null.
    const item = v.item ?? (v.itemName ? { id: null, name: v.itemName } : null);
    // مَن قام بالزيارة فعلياً: المندوب العلمي المحسوم أولاً (كل زيارات الاستيراد
    // الجماعي تحمله)، وإلا مَن سجّلها شخصياً (مدير يسجّل زيارته بنفسه بلا مندوب).
    const repName = v.scientificRep?.name || v.user?.displayName || v.user?.username || null;
    const entry = { id: v.id, visitDate: v.visitDate, feedback: v.feedback, feedbackSource: v.feedbackSource, notes: v.notes, item, geoCorrect: v.geoCorrect, repName };
    all.push({
      id: v.id, visitDate: v.visitDate, repName,
      doctorName: v.doctor?.name ?? null,
      areaName: v.doctor?.masterSurveyDoctor?.areaName || v.doctor?.area?.name || null,
      linkedToSurvey: v.doctor?.masterSurveyDoctorId != null,
      entry, doctor: v.doctor ?? null, // للسيرفر فقط (placeOutOfScopeVisits)
    });
    const msId = v.doctor?.masterSurveyDoctorId;
    if (msId != null) {
      if (!bySurveyDocId.has(msId)) bySurveyDocId.set(msId, []);
      bySurveyDocId.get(msId).push(entry);
    }
    if (v.doctor?.name) {
      const nk = normalizeAreaName(v.doctor.name);
      if (!byName.has(nk)) byName.set(nk, []);
      byName.get(nk).push(entry);
    }
  }
  return { bySurveyDocId, byName, all };
}

// ── getScopedSurveyDoctors(scope) ────────────────────────────────────────────
// المجموعة القانونية: أطباء السيرفي النشط ضمن مناطق النطاق.
// نطاق فارغ (لا مناطق مُعيّنة) → لا أطباء — يطابق السلوك الحالي للمندوب الميداني
// ويتفادى إغراق القائمة بكامل السيرفي عند غياب تعيينات المناطق.
export async function getScopedSurveyDoctors(scope) {
  const { surveyIds, normAreaNames } = scope;
  if (!surveyIds.length || !normAreaNames.length) return [];
  const all = await prisma.masterSurveyDoctor.findMany({
    where: { surveyId: { in: surveyIds }, isActive: true },
    select: {
      id: true, name: true, specialty: true, areaName: true,
      pharmacyName: true, className: true, phone: true, zoneName: true,
    },
    orderBy: { name: 'asc' },
  });
  const set = new Set(normAreaNames);
  return all.filter(d => d.areaName?.trim() && set.has(normalizeAreaName(d.areaName)));
}

// ── ensureDoctorRowsForScope(ownerUserId, scopedDocs, scope) ──────────────────
// يضمن وجود صف Doctor واحد (مربوط عبر masterSurveyDoctorId، لا بالاسم) لكل طبيب
// سيرفي في النطاق، تحت حساب المالك. يستبدل الاستيراد النصي الهش.
// يُرجع Map(masterSurveyDoctorId → doctorId).
export async function ensureDoctorRowsForScope(ownerUserId, scopedDocs, scope) {
  const map = new Map();
  if (!ownerUserId || !scopedDocs.length) return map;

  const scopedIds = scopedDocs.map(d => d.id);

  // 1) الصفوف المربوطة أصلاً
  const linked = await prisma.doctor.findMany({
    where: { userId: ownerUserId, masterSurveyDoctorId: { in: scopedIds } },
    select: { id: true, masterSurveyDoctorId: true, areaId: true },
  });
  for (const d of linked) map.set(d.masterSurveyDoctorId, d.id);

  const missing = scopedDocs.filter(d => !map.has(d.id));
  if (!missing.length) return map;

  // 2) ربط صفوف قديمة بنفس الاسم غير مربوطة بعد (تفادي التكرار)
  const byName = new Map(missing.map(d => [d.name.trim().toLowerCase(), d]));
  const legacy = await prisma.doctor.findMany({
    where: {
      userId: ownerUserId,
      masterSurveyDoctorId: null,
      name: { in: missing.map(d => d.name.trim()) },
    },
    select: { id: true, name: true, areaId: true },
  });
  const claimed = new Set();
  for (const row of legacy) {
    const sd = byName.get(row.name.trim().toLowerCase());
    if (!sd || claimed.has(sd.id)) continue;
    claimed.add(sd.id);
    const areaId = row.areaId ?? scope.normToArea.get(normalizeAreaName(sd.areaName ?? ''))?.id ?? null;
    await prisma.doctor.update({
      where: { id: row.id },
      data: { masterSurveyDoctorId: sd.id, ...(row.areaId ? {} : areaId ? { areaId } : {}) },
    });
    map.set(sd.id, row.id);
  }

  // 3) إنشاء صفوف جديدة للباقي
  const toCreate = missing.filter(d => !claimed.has(d.id));
  if (toCreate.length) {
    await prisma.doctor.createMany({
      data: toCreate.map(sd => ({
        name:                 sd.name.trim(),
        specialty:            sd.specialty    || null,
        pharmacyName:         sd.pharmacyName || null,
        areaId:               scope.normToArea.get(normalizeAreaName(sd.areaName ?? ''))?.id ?? null,
        userId:               ownerUserId,
        masterSurveyDoctorId: sd.id,
      })),
      skipDuplicates: true,
    });
    // إعادة الجلب للحصول على المعرّفات
    const created = await prisma.doctor.findMany({
      where: { userId: ownerUserId, masterSurveyDoctorId: { in: toCreate.map(d => d.id) } },
      select: { id: true, masterSurveyDoctorId: true },
    });
    for (const d of created) map.set(d.masterSurveyDoctorId, d.id);
  }

  return map;
}

// ── تسجيل حركة في سجل تعديلات السيرفي (سجل الإشعارات) ─────────────────────────
export function logSurveyEdit(surveyId, entryType, entryId, action, oldData, newData, editedById) {
  return prisma.masterSurveyEditLog.create({
    data: {
      surveyId, entryType, entryId, action,
      oldData: oldData ? JSON.stringify(oldData) : null,
      newData: newData ? JSON.stringify(newData) : null,
      editedById: editedById ?? null,
    },
  });
}

// إيجاد منطقة بالاسم (كتالوج مشترك) وربطها بحساب المستخدم — لمزامنة areaId عند cascade
async function resolveAreaIdForUser(areaName, userId) {
  if (!areaName?.trim()) return null;
  return (await findOrCreateArea(areaName, userId))?.id ?? null;
}

// ── isKnownArea / assertAreaExists / loadAreaNameIndex ──────────────────────────────────────
// طبيب سيرفي بمنطقة اسمها جديد كلياً (لم تُستخدم من قبل في أي حساب) يبقى غير
// مرئي للجميع إلى الأبد: getScopedSurveyDoctors تطابق بالاسم المطبَّع مقابل
// مناطق Area الموجودة فعلاً — واسم بلا أي صف Area مطابق لا يمكن أن يُسنَد لفريق
// أصلاً. المناطق تُنشأ من السوبر أدمن فقط (2026-12-25): الإدخال التفاعلي يُرفض باسم غير
// موجود (assertAreaExists)، والاستيراد الجماعي يحفظ النص ويُرجع الأسماء غير المعروفة.
// المطابقة الفعلية (تام → alias محفوظ → ضبابي بثقة عالية) في areaResolver.js — هنا فقط نضيف مساراً
// سريعاً لتفادي إعادة نفس المطابقة لكل صف داخل دفعة استيراد إكسل واحدة
// (knownNames يُمرَّر جاهزاً من commitDoctorImport عبر loadAreaNameIndex).
export async function loadAreaNameIndex() {
  const rows = await prisma.area.findMany({ select: { name: true } });
  return new Set(rows.map(r => normalizeAreaName(r.name)));
}

/** @returns {Promise<boolean>} هل الاسم لمنطقة موجودة؟ */
export async function isKnownArea(areaName, knownNames = null) {
  const trimmed = String(areaName ?? '').trim();
  if (!trimmed) return true;
  const norm = normalizeAreaName(trimmed);
  if (knownNames?.has(norm)) return true;
  const hit = await resolveAreaByName(trimmed);
  if (hit) knownNames?.add(norm);
  return !!hit;
}

/** إدخال مفرد (بلا knownNames): اسم غير موجود يُرفض. جماعي: يُحفظ النص كما هو. */
export async function assertAreaExists(areaName, knownNames = null) {
  if (!knownNames && String(areaName ?? '').trim()) await requireKnownArea(areaName);
}

// ── createSurveyDoctor — إنشاء طبيب سيرفي موحّد (log + notify) ────────────────
// editedById: userId للمندوب/المدير، أو null للسوبر أدمن.
// areaCache: Set اختياري (من loadAreaNameIndex) لتفادي استعلام كامل جدول
// المناطق عند كل صف في استيراد جماعي — commitDoctorImport يمرّره جاهزاً.
export async function createSurveyDoctor(surveyId, fields, editedById, areaCache = null, { ensureArea = true } = {}) {
  // ensureArea:false — استيراد الزيارات (2026-12-21): اسم منطقة غير معروف يبقى نصاً في
  // «المناطق العامة» بدل رفض الصف (server/lib/generalAreas.js).
  if (ensureArea) await assertAreaExists(fields.areaName, areaCache);
  const doc = await prisma.masterSurveyDoctor.create({
    data: {
      surveyId,
      name:         fields.name.trim(),
      specialty:    fields.specialty    ?? null,
      areaName:     fields.areaName      ?? null,
      pharmacyName: fields.pharmacyName ?? null,
      className:    fields.className     ?? null,
      zoneName:     fields.zoneName      ?? null,
      phone:        fields.phone         ?? null,
      notes:        fields.notes         ?? null,
      lastEditedById: editedById ?? null,
      lastEditedAt:   new Date(),
    },
  });
  await logSurveyEdit(surveyId, 'doctor', doc.id, 'create', null, doc, editedById);
  return doc;
}

// ── publishSurveyDoctorToOwners — نشر طبيب سيرفي جديد في جداول Doctor ─────────
// كان هذا الكود داخل addDoctor (master-survey.controller.js) فقط؛ استُخرج هنا
// ليستعمله أيضاً مسار «أطباء الصيدليات» في السيرفي الميداني للمندوب العلمي —
// فيصبح الطبيب المُسجَّل ضمن صيدلية طبيباً فعلياً في سيرفي الأطباء بنفس ما يحدث
// لأي طبيب يُضاف من السيرفي. يضيف الطبيب لكل مدير لديه أطباء في منطقته.
// فشل النشر لا يُفشل إنشاء صف السيرفي نفسه (سلوك addDoctor الأصلي).
export async function publishSurveyDoctorToOwners(doc) {
  if (!doc?.areaName?.trim()) return;
  try {
    const allAreas = await prisma.area.findMany({ select: { id: true, name: true } });
    const matchingAreaIds = allAreas
      .filter(a => normalizeAreaName(a.name) === normalizeAreaName(doc.areaName))
      .map(a => a.id);
    if (matchingAreaIds.length === 0) return;

    // Find all users (managers) who have doctors in these areas
    const ownerRows = await prisma.doctor.findMany({
      where: { areaId: { in: matchingAreaIds } },
      select: { userId: true },
      distinct: ['userId'],
    });
    const ownerUserIds = ownerRows.map(r => r.userId).filter(Boolean);

    for (const ownerUserId of ownerUserIds) {
      // Check if doctor already exists for this user
      const existingDoc = await prisma.doctor.findFirst({
        where: { userId: ownerUserId, name: { equals: doc.name } },
        select: { id: true, masterSurveyDoctorId: true },
      });
      if (existingDoc) {
        // Link to survey if not already linked
        if (!existingDoc.masterSurveyDoctorId) {
          await prisma.doctor.update({
            where: { id: existingDoc.id },
            data: { masterSurveyDoctorId: doc.id },
          });
        }
      } else {
        // Create new doctor for this manager
        await prisma.doctor.create({
          data: {
            name:                 doc.name,
            specialty:            doc.specialty    ?? null,
            pharmacyName:         doc.pharmacyName ?? null,
            notes:                doc.notes        ?? null,
            areaId:               matchingAreaIds[0],
            userId:               ownerUserId,
            masterSurveyDoctorId: doc.id,
          },
        });
      }
    }
  } catch (_) { /* sync failure should not block survey doctor creation */ }
}

// ── updateSurveyDoctor — تعديل طبيب سيرفي موحّد (cascade + log) ───────────────
// يُطبّق التغيير على MasterSurveyDoctor + كل صفوف Doctor المرتبطة + يسجّل الحركة.
export async function updateSurveyDoctor(surveyId, docId, fields, editedById, areaCache = null) {
  const old = await prisma.masterSurveyDoctor.findUnique({ where: { id: docId } });
  if (!old || old.surveyId !== surveyId) return { error: 'not_found' };

  const data = { lastEditedById: editedById ?? null, lastEditedAt: new Date() };
  for (const key of ['name', 'specialty', 'areaName', 'pharmacyName', 'className', 'zoneName', 'phone', 'notes']) {
    if (fields[key] !== undefined) data[key] = key === 'name' ? String(fields[key]).trim() : fields[key];
  }
  // نص قديم غير معروف لا يمنع تعديل باقي الحقول
  if (normalizeAreaName(data.areaName ?? '') !== normalizeAreaName(old.areaName ?? '')) await assertAreaExists(data.areaName, areaCache);

  const updated = await prisma.masterSurveyDoctor.update({ where: { id: docId }, data });
  await logSurveyEdit(surveyId, 'doctor', docId, 'update', old, updated, editedById);

  // Cascade لصفوف Doctor المرتبطة
  const cascadeData = {};
  if (data.name         !== undefined) cascadeData.name         = data.name;
  if (data.specialty    !== undefined) cascadeData.specialty    = data.specialty;
  if (data.pharmacyName !== undefined) cascadeData.pharmacyName = data.pharmacyName;
  if (data.notes        !== undefined) cascadeData.notes        = data.notes;

  if (Object.keys(cascadeData).length > 0 || data.areaName !== undefined) {
    if (data.areaName !== undefined) {
      const linkedDoctors = await prisma.doctor.findMany({
        where: { masterSurveyDoctorId: docId },
        select: { id: true, userId: true },
      });
      const userGroups = new Map();
      for (const d of linkedDoctors) {
        const key = d.userId ?? null;
        if (!userGroups.has(key)) userGroups.set(key, []);
        userGroups.get(key).push(d.id);
      }
      for (const [uid, ids] of userGroups) {
        const resolvedAreaId = uid ? await resolveAreaIdForUser(data.areaName, uid) : null;
        await prisma.doctor.updateMany({ where: { id: { in: ids } }, data: { ...cascadeData, areaId: resolvedAreaId } });
      }
    } else {
      await prisma.doctor.updateMany({ where: { masterSurveyDoctorId: docId }, data: cascadeData });
    }
  }

  return { old, updated };
}

// ── deactivateSurveyDoctor / reactivateSurveyDoctor ──────────────────────────
// البديل الآمن للحذف في كل المسارات العادية. الحذف الفعلي لصف السيرفي يمحو معه
// كل MasterSurveyDoctorAlias المرتبطة (onDelete: Cascade) — أي ذاكرة المطابقة
// التي بُنيت لهذا الاسم عبر كل الاستيرادات السابقة — ويصفّر
// Doctor.masterSurveyDoctorId فينفصل تاريخ الزيارات عن مصدره. التعطيل لا يفقد
// أياً من ذلك: الصف يبقى كما هو ويختفي فقط من getScopedSurveyDoctors ومن كل
// قوائم المستخدمين، مع تعطيل صفوف Doctor المرتبطة (نفس ما كان deleteDoctor
// يفعله بها أصلاً) كي تختفي من التحاليل بلا أن تُمسّ زياراتها.
export async function deactivateSurveyDoctor(surveyId, docId, editedById) {
  const old = await prisma.masterSurveyDoctor.findUnique({ where: { id: docId } });
  if (!old || old.surveyId !== surveyId) return { error: 'not_found' };
  if (!old.isActive) return { old, updated: old, alreadyInactive: true };

  const updated = await prisma.masterSurveyDoctor.update({
    where: { id: docId },
    data: { isActive: false, deactivatedAt: new Date(), deactivatedById: editedById ?? null },
  });
  await logSurveyEdit(surveyId, 'doctor', docId, 'deactivate', old, updated, editedById);
  const { count } = await prisma.doctor.updateMany({
    where: { masterSurveyDoctorId: docId },
    data:  { isActive: false },
  });
  return { old, updated, affectedDoctorRows: count };
}

export async function reactivateSurveyDoctor(surveyId, docId, editedById) {
  const old = await prisma.masterSurveyDoctor.findUnique({ where: { id: docId } });
  if (!old || old.surveyId !== surveyId) return { error: 'not_found' };
  if (old.isActive) return { old, updated: old, alreadyActive: true };

  const updated = await prisma.masterSurveyDoctor.update({
    where: { id: docId },
    data: { isActive: true, deactivatedAt: null, deactivatedById: null },
  });
  await logSurveyEdit(surveyId, 'doctor', docId, 'reactivate', old, updated, editedById);
  const { count } = await prisma.doctor.updateMany({
    where: { masterSurveyDoctorId: docId },
    data:  { isActive: true },
  });
  return { old, updated, affectedDoctorRows: count };
}

// ════════════════════════════════════════════════════════════════════════════
// استيراد أطباء السيرفي من Excel — مطابقة ضد أطباء هذا السيرفي + الروابط
// (MasterSurveyDoctorAlias) المحفوظة مسبقاً، بنفس فلسفة classifyDoctorRows
// في doctor-visits-import.js لكن ضد MasterSurveyDoctor مباشرة لا Doctor خاص
// بمستخدم — لأن هذا استيراد لكتالوج السيرفي المشترك نفسه لا لزيارات مندوب.
// ════════════════════════════════════════════════════════════════════════════

/**
 * تصنّف صفوف طبيب مرفوعة (name/areaName/specialty/pharmacyName...) دفعة
 * واحدة (مجموعة واحدة لكل اسم+منطقة مختلفين) مقابل أطباء هذا السيرفي +
 * الروابط المحفوظة. لا تُنشئ ولا تحفظ شيئاً — قراءة فقط.
 *
 *   resolved (status: linked|exact) → رابط محفوظ مسبقاً أو اسم مطابق تماماً
 *     لطبيب واحد لا لبس فيه → بلا سؤال.
 *   pending  → مرشّحون بدرجة معتد بها لكن بلا حسم → يُعرض للسوبر أدمن.
 *   unrelated → لا مرشّح على الإطلاق → طبيب سيرفي جديد بلا سؤال.
 */
export async function classifySurveyDoctorRows(surveyId, rows) {
  const rowsWithName = (rows || []).filter(r => String(r?.name ?? '').trim());
  if (rowsWithName.length === 0) return { resolved: [], pending: [], unrelated: [] };

  const [aliases, existingDoctors] = await Promise.all([
    prisma.masterSurveyDoctorAlias.findMany({
      where: { surveyId },
      select: { fromKey: true, surveyDoctorId: true },
    }),
    prisma.masterSurveyDoctor.findMany({
      where: { surveyId, isActive: true },
      select: { id: true, name: true, specialty: true, areaName: true, pharmacyName: true, className: true, zoneName: true, phone: true, notes: true },
    }),
  ]);
  const aliasByKey = new Map(aliases.map(a => [a.fromKey, a]));
  const candById = new Map(existingDoctors.map(d => [d.id, d]));

  const groups = new Map();
  for (const r of rowsWithName) {
    const key = doctorLinkKey(r.name, r.areaName);
    if (!groups.has(key)) {
      groups.set(key, {
        key, raw: r.name, cleanedName: cleanDoctorName(r.name),
        areaName: r.areaName || '', specialty: r.specialty || '', pharmacyName: r.pharmacyName || '',
        rows: [],
      });
    }
    groups.get(key).rows.push(r);
  }

  const resolved = [], pending = [], unrelated = [];

  for (const g of groups.values()) {
    for (const r of g.rows) r.rowKey = g.key;

    const alias = aliasByKey.get(g.key);
    if (alias) {
      const doc = alias.surveyDoctorId ? candById.get(alias.surveyDoctorId) : null;
      for (const r of g.rows) r.matchedDoctorId = alias.surveyDoctorId ?? null;
      resolved.push({ raw: g.raw, key: g.key, status: 'linked', doctor: doc ? { id: doc.id, name: doc.name } : null });
      continue;
    }

    const cleanNorm = normalizeRepName(g.cleanedName);
    const exactMatches = existingDoctors.filter(c => normalizeRepName(c.name) === cleanNorm);
    let exact = null;
    if (exactMatches.length === 1) exact = exactMatches[0];
    else if (exactMatches.length > 1 && g.areaName) {
      const areaMatches = exactMatches.filter(c => c.areaName && normalizeAreaName(c.areaName) === normalizeAreaName(g.areaName));
      if (areaMatches.length === 1) exact = areaMatches[0];
    }
    if (exact) {
      for (const r of g.rows) r.matchedDoctorId = exact.id;
      resolved.push({ raw: g.raw, key: g.key, status: 'exact', doctor: { id: exact.id, name: exact.name } });
      continue;
    }

    const scored = exactMatches.length > 1
      ? exactMatches.map(c => ({ ...c, score: 1 }))
      : existingDoctors
          .map(c => ({ ...c, score: doctorMatchScore({ name: g.cleanedName, areaName: g.areaName, specialty: g.specialty, pharmacyName: g.pharmacyName }, c) }))
          .filter(c => c.score >= DOCTOR_ASK_FLOOR)
          .sort((a, b) => b.score - a.score)
          .slice(0, 5);

    for (const r of g.rows) r.matchedDoctorId = null;
    if (scored.length === 0) {
      unrelated.push({ raw: g.raw, key: g.key, areaName: g.areaName, specialty: g.specialty, pharmacyName: g.pharmacyName });
    } else {
      pending.push({
        raw: g.raw, key: g.key, areaName: g.areaName, specialty: g.specialty, pharmacyName: g.pharmacyName,
        suggestions: scored.map(c => ({ id: c.id, name: c.name, score: c.score, areaName: c.areaName, specialty: c.specialty, pharmacyName: c.pharmacyName })),
      });
    }
  }

  const byName = (a, b) => a.raw.localeCompare(b.raw, 'ar');
  return { resolved: resolved.sort(byName), pending: pending.sort(byName), unrelated: unrelated.sort(byName) };
}

/**
 * يحفظ/يحدّث تطابقاً مؤكَّداً على مستوى السيرفي (MasterSurveyDoctorAlias) —
 * surveyDoctorId=null يعني «ليس أياً من الموجودين» فيُحفظ أيضاً كي لا يتكرّر
 * السؤال، وسيُنشأ طبيب سيرفي جديد دائماً لهذا الاسم.
 */
export async function saveSurveyDoctorAlias(surveyId, { fromName, areaName, surveyDoctorId, confidence = 'confirmed', createdById = null }) {
  const name = String(fromName ?? '').trim();
  if (!name || !normalizeRepName(cleanDoctorName(name))) return null;
  const fromKey = doctorLinkKey(name, areaName);
  return prisma.masterSurveyDoctorAlias.upsert({
    where:  { surveyId_fromKey: { surveyId, fromKey } },
    update: { fromName: name, areaName: areaName || null },
    create: { surveyId, fromKey, fromName: name, areaName: areaName || null, surveyDoctorId: surveyDoctorId ?? null, confidence, createdById },
  });
}

/**
 * يبحث عن alias مؤكَّد مسبقاً لاسم/منطقة ضمن مجموعة سيرفيات — يُستخدم في
 * استيراد الزيارات (findSurveyDoctor في doctor-visits-import.js) ليتعرّف
 * فوراً على تهجئة أكّدها السوبر أدمن سابقاً عبر استيراد أطباء السيرفي، بلا
 * حاجة لإعادة حساب درجة تشابه ولا عتبة نقاط — تأكيد بشري أعلى ثقة من أي تقدير آلي.
 */
export async function loadSurveyDoctorAliases(surveyIds) {
  if (!surveyIds?.length) return new Map();
  const rows = await prisma.masterSurveyDoctorAlias.findMany({
    where: { surveyId: { in: surveyIds } },
    select: { fromKey: true, surveyDoctorId: true },
  });
  return new Map(rows.map(r => [r.fromKey, r.surveyDoctorId]));
}
