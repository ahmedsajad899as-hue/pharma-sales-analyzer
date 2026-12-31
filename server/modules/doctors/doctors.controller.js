import prisma from '../../lib/prisma.js';
import { resolveEffectiveAreaIds } from '../../lib/areaScope.js';
import XLSX from 'xlsx';
import fs from 'fs';
import { normalizeAreaName } from '../../lib/itemResolver.js';
import { findOrCreateArea } from '../sales/sales.repository.js';
import {
  resolveAreaScope, getScopedSurveyDoctors, buildVisitOverlay,
  ensureDoctorRowsForScope, isFieldRole, resolveRepId, buildAreaNameIndex, MARKETERS_COMPANY, marketerUserIds, isForeignAreaVisit, loadProvinceView,
} from '../../lib/surveyDoctors.js';
import { getScopedSurveyPharmacies, renameSurveyPharmacyByName } from '../../lib/surveyPharmacies.js';
import { OFFICE_SCOPED_ROLES, isOfficeWideRosterRole, getRosterCompanyIds } from '../../lib/officeScope.js';
import { recomputeVisitDuplicatesForReps, repIdsOfImport, deactivateDisabledUnits } from '../../lib/visitImportDedup.js';
import { provinceMemberUserIds, provinceLeaderIds, provinceAreaIdsByUser, provinceIdsByMember } from '../../lib/provinceScope.js';

// زر «مندوبي المحافظات» بالواجهة: ?provinceScope=baghdad|province — يسري على
// «الكل»/الشركة فقط (مندوب محدَّد بـrepUserId يُعرض كما هو)، وللمدراء وحدهم.
// ?provinceId= (عرض «حسب المحافظة») يضيّق عرض المحافظات على محافظة واحدة.
function provinceOptsOf(req) {
  if (isFieldRole(req.user.role)) return { provinceScope: null, provinceId: null };
  const v = req.query.provinceScope;
  const provinceScope = v === 'baghdad' || v === 'province' ? v : null;
  const id = parseInt(req.query.provinceId);
  return { provinceScope, provinceId: provinceScope === 'province' && Number.isInteger(id) ? id : null };
}
/** يفصل زيارات مندوبي العرض التي جرت في محافظة خارجه (تُذكر في سطر مستقل، لا تختفي). */
function splitForeignVisits(scope, visits, areaNameOf) {
  const inside = [], foreign = [];
  for (const visit of visits) {
    const areaName = areaNameOf(visit);
    if (isForeignAreaVisit(scope, areaName)) foreign.push({ visit, areaName });
    else inside.push(visit);
  }
  return { inside, foreign };
}
function countByArea(foreign) {
  const counts = new Map();
  for (const { areaName } of foreign) counts.set(areaName, (counts.get(areaName) ?? 0) + 1);
  return [...counts].map(([areaName, count]) => ({ areaName, count })).sort((a, b) => b.count - a.count);
}
import { getStandards, listOverrides, effectiveFor } from '../../lib/followupStandards.js';
import * as importVisits from './doctor-visits-import.js';
import { requireKnownArea } from '../../lib/areaResolver.js';
import { UNKNOWN_AREA, UNKNOWN_AREA_ID, loadVisitAreaLookup, doctorVisitArea, pharmacyVisitArea, placeOutOfScopeVisits } from '../../lib/unknownAreaVisits.js';

// Field reps never own Doctor rows under their own userId — doctors belong to
// the rep's manager (via ScientificRepresentative.userId) or, failing that, the
// rep's UserManagerAssignment.managerId. Mirrors the inline resolution used in
// list() (browseManagerId) so any endpoint reading a rep's doctors/pharmacies
// resolves the same owner. Non-field roles own their own data (returns userId).
export async function resolveDocOwnerUserId(userId) {
  const FIELD_ROLES = ['user', 'scientific_rep', 'supervisor', 'commercial_rep'];
  const userRecord = await prisma.user.findUnique({ where: { id: userId }, select: { role: true, linkedRepId: true } });
  if (!userRecord || !FIELD_ROLES.includes(userRecord.role)) return userId;
  let ownerId = userId;
  if (userRecord.linkedRepId) {
    const repRecord = await prisma.scientificRepresentative.findUnique({
      where: { id: userRecord.linkedRepId }, select: { userId: true },
    });
    if (repRecord?.userId) ownerId = repRecord.userId;
  }
  if (ownerId === userId) {
    const managerAssign = await prisma.userManagerAssignment.findFirst({
      where: { userId }, select: { managerId: true },
    });
    if (managerAssign?.managerId) ownerId = managerAssign.managerId;
  }
  return ownerId;
}

export async function visitsByArea(req, res, next) {
  try {
    // Optional month/year filter
    const filterMonth = req.query.month ? parseInt(req.query.month) : null;
    const filterYear  = req.query.year  ? parseInt(req.query.year)  : null;
    const dateFilter  = (filterMonth && filterYear) ? {
      gte: new Date(filterYear, filterMonth - 1, 1),
      lt:  new Date(filterYear, filterMonth, 1),
    } : undefined;

    const normArea = normalizeAreaName;

    // ── المصدر الموحّد: أطباء السيرفي ضمن مناطق النطاق ──────────
    // مندوب ميداني → مناطقه · مدير + repUserId → مناطق المندوب · مدير + companyId
    // → مناطق أعضاء الفريق تحت هذه الشركة الرئيسية · مدير "الكل" → كل مناطق الفريق
    const repUserId = (!isFieldRole(req.user.role) && req.query.repUserId) ? parseInt(req.query.repUserId) : null;
    const companyId  = (!isFieldRole(req.user.role) && !repUserId && req.query.companyId) ? parseInt(req.query.companyId) : null;
    const scope       = await resolveAreaScope(req.user, { repUserId, companyId, ...provinceOptsOf(req) });
    const scopedDocs  = await getScopedSurveyDoctors(scope);
    const overlay     = await buildVisitOverlay(scope, dateFilter);
    // ?day= (من شريط أيام الشهر): تضييق الزيارات ليوم واحد — dayCounts أدناه يبقى للشهر كله.
    const filterDay = (dateFilter && req.query.day) ? parseInt(req.query.day) : null;
    const onDay = v => !filterDay || new Date(v.visitDate).getDate() === filterDay;
    // زيارات في محافظة خارج العرض: تُفصل قبل الإلصاق كي لا تُحسب لسميّ الطبيب داخل العرض
    const areaOf = await loadVisitAreaLookup();
    const { inside: scopeVisits, foreign } = splitForeignVisits(scope, overlay.all, v => doctorVisitArea(v.doctor, areaOf)?.name ?? v.doctor?.area?.name ?? null);
    const foreignIds = new Set(foreign.map(f => f.visit.id));

    // نفس شكل مصفوفة الأطباء الذي يتوقعه كود التجميع المشترك أدناه
    const doctors = scopedDocs.map(d => {
      const resolvedArea = scope.normToArea.get(normArea(d.areaName ?? '')) ?? (d.areaName?.trim() ? { id: null, name: d.areaName.trim() } : null);
      const visits = (overlay.bySurveyDocId.get(d.id) ?? overlay.byName.get(normArea(d.name)) ?? []).filter(v => onDay(v) && !foreignIds.has(v.id));
      return {
        id: d.id, name: d.name, specialty: d.specialty ?? null,
        pharmacyName: d.pharmacyName ?? null, className: d.className ?? null,
        area: resolvedArea, targetItem: null, isActive: true, planEntries: [],
        visits,
      };
    });

    const areaMap = new Map();   // key = normName(areaName)
    const noAreaDocs = [];

    const normName = normalizeAreaName;

    const canonicalName = new Map();

    for (const d of doctors) {
      const visited   = d.visits.length > 0;
      const isWriting = d.visits.some(v => v.feedback === 'writing');
      const effectiveArea = d.area ?? d.planEntries?.[0]?.plan?.planAreas?.[0]?.area ?? null;
      const doc = {
        id: d.id, name: d.name, specialty: d.specialty,
        pharmacyName: d.pharmacyName ?? null, className: d.className ?? null,
        area: effectiveArea,
        targetItem: d.targetItem ?? null, isActive: d.isActive,
        visited, isWriting, visits: d.visits,
      };
      if (effectiveArea) {
        const key = normName(effectiveArea.name);
        if (!canonicalName.has(key)) canonicalName.set(key, effectiveArea.name);
        if (!areaMap.has(key))
          areaMap.set(key, { id: effectiveArea.id, name: canonicalName.get(key), doctors: [] });
        areaMap.get(key).doctors.push(doc);
      } else {
        noAreaDocs.push(doc);
      }
    }

    // زيارات محفوظة لطبيب ليس ضمن أطباء مناطق النطاق: منطقة غير موجودة في النظام ⇒ خانة
    // «منطقة غير معلومة»، ومنطقة موجودة ⇒ بطاقتها. فحين تُربط المنطقة تنتقل زياراتها وحدها.
    const attachedIds = new Set();
    for (const d of doctors) for (const v of d.visits) attachedIds.add(v.id);
    const { hidden: hiddenVisits, unknown } = placeOutOfScopeVisits(
      scopeVisits.filter(v => !attachedIds.has(v.id) && onDay(v)), areaMap, areaOf);

    const toStats = g => ({
      ...g,
      totalDoctors: g.doctors.length,
      visitedCount: g.doctors.filter(d => d.visited).length,
      writingCount: g.doctors.filter(d => d.isWriting).length,
      // مجموع كل زيارات الأطباء (لا الأطباء المميَّزين فقط) — قد يفوق visitedCount
      // حين يُزار نفس الطبيب أكثر من مرة (زيارات مكرَّرة فعلاً أو مستورَدة أكثر من مرة).
      totalVisits: g.doctors.reduce((s, d) => s + (d.visits?.length ?? 0), 0),
    });

    // For field reps: all doctors were already fetched by exact areaId - no extra filtering needed
    const filteredAreaEntries = [...areaMap.entries()];

    const areas = filteredAreaEntries.map(([, g]) => toStats(g))
      .sort((a, b) => b.visitedCount - a.visitedCount);
    if (unknown) areas.unshift(toStats(unknown));

    const noAreaStats = {
      total:   noAreaDocs.length,
      visited: noAreaDocs.filter(d => d.visited).length,
      writing: noAreaDocs.filter(d => d.isWriting).length,
      totalVisits: noAreaDocs.reduce((s, d) => s + (d.visits?.length ?? 0), 0),
    };

    // شريط أيام الشهر في الواجهة: عدد الزيارات لكل يوم (بنفس توقيت فلتر الشهر أعلاه).
    const dayCounts = {};
    if (dateFilter) for (const v of scopeVisits) {
      const day = new Date(v.visitDate).getDate();
      dayCounts[day] = (dayCounts[day] ?? 0) + 1;
    }

    res.json({ areas, noAreaStats, hiddenVisits, dayCounts, otherProvinceVisits: countByArea(foreign.filter(f => onDay(f.visit))) });
  } catch (e) { next(e); }
}

// ─── Latest month with any doctor-visit report (for defaulting the visits-tab month filter) ──
export async function visitsLatestMonth(req, res, next) {
  try {
    const repUserId = (!isFieldRole(req.user.role) && req.query.repUserId) ? parseInt(req.query.repUserId) : null;
    const companyId  = (!isFieldRole(req.user.role) && !repUserId && req.query.companyId) ? parseInt(req.query.companyId) : null;
    const scope = await resolveAreaScope(req.user, { repUserId, companyId, ...provinceOptsOf(req) });
    const orClauses = [];
    if (scope.memberRepIds.length)  orClauses.push({ scientificRepId: { in: scope.memberRepIds } });
    // راجع نفس التعليق في buildVisitOverlay/pharmacyVisitOrClauses.
    if (scope.memberUserIds.length) orClauses.push({ scientificRepId: null, userId: { in: scope.memberUserIds } });
    if (!orClauses.length) return res.json({ month: null, year: null });

    const latest = await prisma.doctorVisit.findFirst({
      where: { OR: orClauses, isActive: true },
      select: { visitDate: true },
      orderBy: { visitDate: 'desc' },
    });
    if (!latest) return res.json({ month: null, year: null });
    res.json({ month: latest.visitDate.getMonth() + 1, year: latest.visitDate.getFullYear() });
  } catch (e) { next(e); }
}

// ─── تعديل ايتم زيارة طبيب يدوياً ───────────────────────────────────────────
// الايتم المستورَد من ملفات CRM قد يبقى فارغاً (لا يوجد في report-details مثلاً)
// أو مطابَقاً نصاً خاماً بتهجئة الملف — يتيح هذا للمدير تصحيحه من نفس شاشة
// الكولات بدل الذهاب للوحة السوبر أدمن. النطاق نفسه المستخدم لعرض الزيارة أصلاً
// (resolveAreaScope + نفس منطق pharmacyVisitOrClauses أعلاه): لا يجوز تعديل زيارة
// خارج نطاق إشراف/عمل المستخدم حتى لو عرف رقم معرّفها.
export async function updateVisitItem(req, res, next) {
  try {
    const visitId = parseInt(req.params.id);
    if (!Number.isInteger(visitId)) return res.status(400).json({ error: 'معرّف غير صالح' });

    const visit = await prisma.doctorVisit.findUnique({
      where: { id: visitId },
      select: { id: true, userId: true, scientificRepId: true },
    });
    if (!visit) return res.status(404).json({ error: 'الزيارة غير موجودة' });

    const scope = await resolveAreaScope(req.user, {});
    const inScope = (visit.scientificRepId && scope.memberRepIds.includes(visit.scientificRepId))
      || (!visit.scientificRepId && visit.userId && scope.memberUserIds.includes(visit.userId));
    if (!inScope) return res.status(403).json({ error: 'لا صلاحية لتعديل هذه الزيارة' });

    const { itemId, itemName } = req.body;
    let data;
    if (itemId === null || itemId === undefined || itemId === '') {
      // بلا ايتم من الكتالوج — إمّا مسح كامل أو اسم نصّي حرّ لم يُطابَق بعد.
      data = { itemId: null, itemName: itemName ? String(itemName).trim() : null };
    } else {
      const item = await prisma.item.findUnique({ where: { id: parseInt(itemId) }, select: { id: true } });
      if (!item) return res.status(400).json({ error: 'ايتم غير موجود' });
      data = { itemId: item.id, itemName: null };
    }

    const updated = await prisma.doctorVisit.update({
      where: { id: visitId }, data,
      select: { id: true, itemId: true, itemName: true, item: { select: { id: true, name: true } } },
    });
    res.json({ success: true, data: updated });
  } catch (e) { next(e); }
}

// ── PATCH /api/doctors/visits/:id/pharmacy-name ──────────────────────────────
// استبدال اسم الصيدلية الحالي المرتبط بطبيب هذه الزيارة (Doctor.pharmacyName)
// باسم جديد لاحظه المستخدم داخل نص ملاحظات الزيارة — دمج كامل عبر السيرفي
// (نفس آلية تعديل صيدلية من لوحة السوبر أدمن: cascadePharmacyNameChange تمسّ
// MasterSurveyDoctor/Doctor/PharmacyVisit/OpenPharmacyLink/SmartPlanCandidate
// معاً) لا تعديل محلي لهذا الطبيب فقط. نفس فحص النطاق المستخدم في updateVisitItem
// أعلاه: لا يجوز تعديل زيارة خارج نطاق إشراف/عمل المستخدم.
export async function renameVisitPharmacy(req, res, next) {
  try {
    const visitId = parseInt(req.params.id);
    if (!Number.isInteger(visitId)) return res.status(400).json({ error: 'معرّف غير صالح' });

    const visit = await prisma.doctorVisit.findUnique({
      where: { id: visitId },
      select: {
        id: true, userId: true, scientificRepId: true,
        doctor: {
          select: {
            id: true, pharmacyName: true,
            area: { select: { name: true } },
            masterSurveyDoctor: { select: { surveyId: true } },
          },
        },
      },
    });
    if (!visit || !visit.doctor) return res.status(404).json({ error: 'الزيارة غير موجودة' });

    const scope = await resolveAreaScope(req.user, {});
    const inScope = (visit.scientificRepId && scope.memberRepIds.includes(visit.scientificRepId))
      || (!visit.scientificRepId && visit.userId && scope.memberUserIds.includes(visit.userId));
    if (!inScope) return res.status(403).json({ error: 'لا صلاحية لتعديل هذه الزيارة' });

    const oldName = visit.doctor.pharmacyName?.trim();
    if (!oldName) return res.status(400).json({ error: 'لا يوجد اسم صيدلية مرتبط حالياً بهذا الطبيب' });

    const newName = String(req.body.newName ?? '').trim();
    if (!newName) return res.status(400).json({ error: 'الاسم الجديد مطلوب' });
    if (newName.toLowerCase() === oldName.toLowerCase()) return res.status(400).json({ error: 'الاسم الجديد مطابق للاسم الحالي' });

    let surveyId = visit.doctor.masterSurveyDoctor?.surveyId ?? null;
    if (!surveyId) {
      const survey = await prisma.masterSurvey.findFirst({
        where: {
          surveyType: 'general', isActive: true,
          hiddenUsers:   { none: { userId: req.user.id } },
          hiddenOffices: req.user.officeId ? { none: { officeId: req.user.officeId } } : undefined,
        },
        select: { id: true },
      });
      surveyId = survey?.id ?? null;
    }
    if (!surveyId) return res.status(404).json({ error: 'لم يُعثر على سيرفي متاح' });

    const areaName = visit.doctor.area?.name ?? null;
    const result = await renameSurveyPharmacyByName(surveyId, { oldName, newName, areaName, editedById: req.user.id });
    if (result.error) return res.status(409).json({ error: 'تعذّر تنفيذ التبديل' });

    // يضمن تحديث هذا الطبيب بالذات حتى لو لم يكن مرتبطاً بصف MasterSurveyDoctor
    // (طبيب أُضيف محلياً بلا ربط سيرفي) — cascadePharmacyNameChange لا تطاله حينها.
    await prisma.doctor.update({ where: { id: visit.doctor.id }, data: { pharmacyName: newName } });

    res.json({ success: true, data: { oldName, newName, ...result } });
  } catch (e) { next(e); }
}

// نطاق زيارات الصيدليات — نفس نطاق «المصدر الموحّد» المستخدم للأطباء تماماً
// (resolveAreaScope: مندوب ميداني → مناطقه، مدير + repUserId/companyId → مناطق
// ذاك المندوب/الشركة، مدير «الكل» → كل مناطق الفريق). موحَّد هنا بدل منطق منفصل
// كان يقتصر على زيارات المدير نفسه فقط في حالة «الكل» (لا فريقه) خلافاً للأطباء.
function pharmacyVisitOrClauses(scope) {
  const orClauses = [];
  if (scope.memberRepIds.length)  orClauses.push({ scientificRepId: { in: scope.memberRepIds } });
  // مطابقة userId مقصورة على زيارات بلا مندوب علمي محسوم — راجع نفس التعليق في
  // buildVisitOverlay (surveyDoctors.js): زيارة استيراد جماعي لها scientificRepId
  // فعلي يجب أن تُنسب لذلك المندوب حصراً لا لمَن رفع الملف بحسابه.
  if (scope.memberUserIds.length) orClauses.push({ scientificRepId: null, userId: { in: scope.memberUserIds } });
  return orClauses;
}

// ─── Latest month with any pharmacy-visit report (for defaulting the pharmacies month filter) ──
export async function pharmacyVisitsLatestMonth(req, res, next) {
  try {
    const repUserId = (!isFieldRole(req.user.role) && req.query.repUserId) ? parseInt(req.query.repUserId) : null;
    const companyId  = (!isFieldRole(req.user.role) && !repUserId && req.query.companyId) ? parseInt(req.query.companyId) : null;
    const scope = await resolveAreaScope(req.user, { repUserId, companyId, ...provinceOptsOf(req) });
    const orClauses = pharmacyVisitOrClauses(scope);
    if (!orClauses.length) return res.json({ month: null, year: null });

    const latest = await prisma.pharmacyVisit.findFirst({
      where: { OR: orClauses, isActive: true },
      select: { visitDate: true },
      orderBy: { visitDate: 'desc' },
    });
    if (!latest) return res.json({ month: null, year: null });
    res.json({ month: latest.visitDate.getMonth() + 1, year: latest.visitDate.getFullYear() });
  } catch (e) { next(e); }
}

// ─── Pharmacy Visits by Area (for visits analysis toggle) ──────
// المصدر الموحّد نفسه المستخدم للأطباء (visitsByArea أعلاه): كل صيدليات السيرفي
// النشط ضمن مناطق النطاق — لا فقط الصيدليات التي زارها المندوب فعلاً — مع إلحاق
// زياراتها المطابقة بالاسم+المنطقة (بنفس فلسفة overlay.byName لدى الأطباء، إذ
// لا رابط مباشر بين PharmacyVisit وصيدلية السيرفي، فالاسم+المنطقة هما المطابقة).
// زيارة باسم لا يطابق أي صيدلية سيرفي ضمن النطاق تبقى ظاهرة تحت منطقتها
// المسجَّلة بدل أن تختفي فجأة عن الشاشة.
export async function pharmacyVisitsByArea(req, res, next) {
  try {
    const filterMonth = req.query.month ? parseInt(req.query.month) : null;
    const filterYear  = req.query.year  ? parseInt(req.query.year)  : null;
    const dateFilter  = (filterMonth && filterYear) ? {
      gte: new Date(filterYear, filterMonth - 1, 1),
      lt:  new Date(filterYear, filterMonth, 1),
    } : undefined;

    const normArea = normalizeAreaName;
    // تطبيع أسماء الصيدليات للمطابقة/التجميع: مثل normArea لكن يحذف أيضاً النقاط
    // ("ص." و"ص/" و"ص" هي نفس الاختصار) وبادئة "صيدلية"/"ص" نفسها — فـ"صيدلية
    // الأولى" و"ص الاولى" و"الاولى" يجب أن تُطابَق كصيدلية واحدة. حذف النقاط يجب
    // أن يسبق normArea (الذي يحذف "ال" التعريف) وإلا "ص.الاولى" (بلا مسافة) تفلت
    // من حذف "ال" لأنها غير مسبوقة بمسافة حينها. لا نلمس normalizeArabic المشتركة
    // لأنها تُستخدم أيضاً لتطبيع أسماء الايتمات حيث النقطة قد تعني جرعة عشرية (0.5).
    const normPharm = (s) => {
      const cleaned = String(s).replace(/\./g, ' ').replace(/\s+/g, ' ').trim();
      return normArea(cleaned).replace(/^(صيدليه|ص)(\s+|$)/, '').trim();
    };

    const repUserId = (!isFieldRole(req.user.role) && req.query.repUserId) ? parseInt(req.query.repUserId) : null;
    const companyId  = (!isFieldRole(req.user.role) && !repUserId && req.query.companyId) ? parseInt(req.query.companyId) : null;
    const scope = await resolveAreaScope(req.user, { repUserId, companyId, ...provinceOptsOf(req) });
    const scopedPharms = await getScopedSurveyPharmacies(scope);

    const areaOf = await loadVisitAreaLookup();
    const orClauses = pharmacyVisitOrClauses(scope);
    const { inside: visits, foreign } = splitForeignVisits(scope, orClauses.length ? await prisma.pharmacyVisit.findMany({
      where: { OR: orClauses, isActive: true, ...(dateFilter ? { visitDate: dateFilter } : {}) },
      include: {
        area:  { select: { id: true, name: true } },
        items: { include: { item: { select: { id: true, name: true } } } },
      },
      orderBy: { visitDate: 'desc' },
    }) : [], v => pharmacyVisitArea(v, areaOf)?.name ?? v.area?.name ?? null);

    const toEntry = v => ({
      id: v.id, visitDate: v.visitDate, notes: v.notes,
      items: v.items.map(i => ({ id: i.id, name: i.item?.name ?? i.itemName ?? '—' })),
    });

    // مفتاح المنطقة القانوني: كل تهجئة/مرادف (AreaAlias) يُحلّ لنفس سجل Area يجب أن
    // يعطي نفس المفتاح، وإلا تنقسم المنطقة الواحدة إلى بطاقات متعددة بنفس الاسم
    // (كل تهجئة في السيرفي كانت تُنشئ مجموعة مستقلة تحمل اسم المنطقة الرسمي نفسه).
    const canonAreaKey = (name) => {
      const k = normArea(name);
      const resolved = scope.normToArea.get(k);
      return resolved ? `area#${resolved.id}` : k;
    };

    // فهرسة الزيارات باسم الصيدلية المطبَّع + منطقتها — مفتاح المطابقة مع صيدلية السيرفي
    const visitsByKey = new Map();
    for (const v of visits) {
      const key = `${normPharm(v.pharmacyName)}|${canonAreaKey(v.area?.name ?? v.areaName ?? '')}`;
      if (!visitsByKey.has(key)) visitsByKey.set(key, []);
      visitsByKey.get(key).push(v);
    }

    const areaMap = new Map(); // key = normName(areaName)
    const claimedVisitIds = new Set();
    const newAreaGroup = (id, name) => ({ id, name, pharmacies: [], pharmNameKeys: new Map() });

    for (const p of scopedPharms) {
      const areaName = p.areaName.trim(); // مضمون غير فارغ — مُصفّى في getScopedSurveyPharmacies
      const areaKey = canonAreaKey(areaName);
      const resolvedArea = scope.normToArea.get(normArea(areaName));
      if (!areaMap.has(areaKey)) areaMap.set(areaKey, newAreaGroup(resolvedArea?.id ?? null, resolvedArea?.name ?? areaName));
      const g = areaMap.get(areaKey);
      const matched = visitsByKey.get(`${normPharm(p.name)}|${areaKey}`) ?? [];
      matched.forEach(v => claimedVisitIds.add(v.id));

      // دمج صفوف الكتالوج المتشابهة اسماً ضمن نفس المنطقة (فروقات فاصلة/همزة/تشكيل
      // مثل "ص." و"ص" و"الأولى" و"الاولى") بدل عرضها كصيدليات مكرّرة، كل واحدة
      // حاملة نفس الزيارة.
      const nameKey = normPharm(p.name);
      const existing = g.pharmNameKeys.get(nameKey);
      if (existing) {
        const existingIds = new Set(existing.visits.map(v => v.id));
        matched.forEach(v => { if (!existingIds.has(v.id)) existing.visits.push(toEntry(v)); });
      } else {
        const entry = { name: p.name, visits: matched.map(toEntry) };
        g.pharmacies.push(entry);
        g.pharmNameKeys.set(nameKey, entry);
      }
    }

    for (const v of visits) {
      if (claimedVisitIds.has(v.id)) continue;
      const rawArea = v.area?.name ?? v.areaName ?? '';
      const hit = pharmacyVisitArea(v, areaOf);
      const known = hit && (v.area ?? hit);
      const areaKey = known ? canonAreaKey(known.name) : UNKNOWN_AREA;
      if (!areaMap.has(areaKey)) areaMap.set(areaKey, known ? newAreaGroup(known.id, known.name) : newAreaGroup(UNKNOWN_AREA_ID, UNKNOWN_AREA));
      const g = areaMap.get(areaKey);
      // في خانة «غير معلومة» نفس اسم الصيدلية بنصّي منطقة مختلفين = صيدليتان
      const nameKey = known ? normPharm(v.pharmacyName) : `${normPharm(v.pharmacyName)}|${normArea(rawArea)}`;
      let entry = g.pharmNameKeys.get(nameKey);
      if (!entry) {
        entry = { name: v.pharmacyName, visits: [], ...(known ? {} : { rawArea: v.areaName?.trim() || null }) };
        g.pharmacies.push(entry);
        g.pharmNameKeys.set(nameKey, entry);
      }
      entry.visits.push(toEntry(v));
    }

    const areas = [...areaMap.values()].map(a => {
      // الصيدليات المُزارة أولاً (الأحدث زيارةً أولاً)، ثم غير المُزارة أبجدياً —
      // بدل الترتيب الأبجدي البحت لكل صيدليات المنطقة.
      const pharmacies = [...a.pharmacies].sort((x, y) => {
        const xVisited = x.visits.length > 0, yVisited = y.visits.length > 0;
        if (xVisited !== yVisited) return xVisited ? -1 : 1;
        if (xVisited) {
          const latest = list => Math.max(...list.map(v => new Date(v.visitDate).getTime()));
          return latest(y.visits) - latest(x.visits);
        }
        return x.name.localeCompare(y.name, 'ar');
      });
      return {
        id: a.id,
        name: a.name,
        pharmacies,
        totalPharmacies: pharmacies.length,
        totalVisits: pharmacies.reduce((s, p) => s + p.visits.length, 0),
      };
    }).sort((a, b) => (b.id === UNKNOWN_AREA_ID) - (a.id === UNKNOWN_AREA_ID) || b.totalVisits - a.totalVisits);

    // TEMP DEBUG — تشخيص فرق "68 صيدلية" في الرأس مقابل 8 صيدليات ظاهرة عند
    // الفتح. يُحذف بعد التأكد. راجع PM2 logs.
    console.log('[pharmVisitDebug]', JSON.stringify(areas.map(a => ({
      area: a.name, totalPharmacies: a.totalPharmacies, totalVisits: a.totalVisits,
      pharmaciesArrayLen: a.pharmacies.length,
    }))));

    res.json({ areas, otherProvinceVisits: countByArea(foreign) });
  } catch (e) { next(e); }
}

export async function list(req, res, next) {
  try {
    const userId = req.user.id;
    const role   = req.user.role;
    const { areaId, isActive, q } = req.query;

    // ── Parse user doctor-search-filter settings from permissions ──
    const userRecord = await prisma.user.findUnique({ where: { id: userId }, select: { permissions: true, linkedRepId: true } });
    let perms = {};
    try { perms = JSON.parse(userRecord?.permissions || '{}'); } catch {}
    const filterByArea     = perms.doctorFilterByArea !== false;   // default true
    const filterPlanMode   = perms.doctorFilterPlanMode || 'plan_and_all';
    const filterSurveyOnly = perms.doctorFilterSurveyOnly === true;

    const FIELD_ROLES = ['user', 'scientific_rep', 'supervisor', 'commercial_rep'];
    const isFieldRep  = FIELD_ROLES.includes(role);

    // ── تبويب "الأطباء" (تصفّح بلا بحث): المصدر الموحّد نفسه المستخدم في الزيارات/الأرشيف ──
    // يضمن تطابق العدد مع بقية الخانات، ويُمَوضِع (materialize) صفوف Doctor للمجموعة المُقيّدة بالمناطق.
    if (filterPlanMode !== 'plan_only' && !q?.trim()) {
      const repUserId = (!isFieldRep && req.query.repUserId) ? parseInt(req.query.repUserId) : null;
      const scope       = await resolveAreaScope(req.user, { repUserId });
      const scopedDocs  = await getScopedSurveyDoctors(scope);
      const ownerUserId = isFieldRep ? await resolveDocOwnerUserId(userId) : userId;
      await ensureDoctorRowsForScope(ownerUserId, scopedDocs, scope);
      const scopedIds = scopedDocs.map(d => d.id);
      // distinct(masterSurveyDoctorId): صفوف Doctor مكرّرة قديمة (من الاستيراد النصي
      // قبل التوحيد) قد تشترك بنفس masterSurveyDoctorId — نُبقي أقدم صف فقط حتى
      // يتطابق العدد تماماً مع الزيارات/الأرشيف (اللذين يُحسبان من scopedDocs مباشرة).
      const rows = await prisma.doctor.findMany({
        where: {
          userId: ownerUserId,
          masterSurveyDoctorId: { in: scopedIds.length ? scopedIds : [-1] },
          ...(areaId ? { areaId: parseInt(areaId) } : {}),
          ...(isActive !== undefined ? { isActive: isActive === 'true' } : {}),
        },
        include: {
          area:       { select: { id: true, name: true } },
          targetItem: { select: { id: true, name: true } },
        },
        distinct: ['masterSurveyDoctorId'],
        orderBy: [{ masterSurveyDoctorId: 'asc' }, { id: 'asc' }],
      });
      rows.sort((a, b) => a.name.localeCompare(b.name, 'ar'));
      return res.json(rows);
    }

    let where;

    if (isFieldRep) {
      // جلب المناطق من كلا المصدرين: UserAreaAssignment (الأدمن) + ScientificRepArea (مدير المناطق)
      const linkedRepId = userRecord?.linkedRepId;

      if (q?.trim()) {
        // ── جلب مناطق المندوب أولاً (مصدر رئيسي لفلترة البحث) ──
        // يشمل مناطق المحافظات المعيّنة أيضاً — راجع lib/areaScope.js
        const repAreaIds = await resolveEffectiveAreaIds(userId, { linkedRepId: linkedRepId ?? null });

        const nameFilter = { name: { contains: q.trim() } };

        if (filterByArea && repAreaIds.length > 0) {
          // ── الأولوية: فلتر المناطق (لا يحتاج لمعرفة userId المدير) ──
          const areaFilter = { OR: [{ areaId: { in: repAreaIds } }, { areaId: null }] };
          where = { AND: [nameFilter, areaFilter] };
          // Store for post-filtering null-area doctors by survey areaName
          var _filterRepAreaIds = repAreaIds;
        } else {
          // ── احتياطي: استخدام userId المدير (عندما لا توجد مناطق أو filterByArea=false) ──
          let managerUserId = userId; // fallback
          if (linkedRepId) {
            const repRecord = await prisma.scientificRepresentative.findUnique({
              where: { id: linkedRepId },
              select: { userId: true },
            });
            if (repRecord?.userId) managerUserId = repRecord.userId;
          }
          // إذا لم ينجح linkedRepId (userId=null أو غير محدد)، نحاول UserManagerAssignment
          if (managerUserId === userId) {
            const managerAssign = await prisma.userManagerAssignment.findFirst({
              where: { userId },
              select: { managerId: true },
            });
            if (managerAssign?.managerId) managerUserId = managerAssign.managerId;
          }
          where = { userId: managerUserId, ...nameFilter };
        }

        if (areaId)                 where.areaId   = parseInt(areaId);
        if (isActive !== undefined) where.isActive = (isActive === 'true');
      } else {
        // ── عند التصفح (بدون q): استخدام فلتر المناطق + null-area docs من المدير ──
        // يشمل مناطق المحافظات المعيّنة أيضاً — راجع lib/areaScope.js
        const repAreaIds = await resolveEffectiveAreaIds(userId, { linkedRepId: linkedRepId ?? null });

        // نحتاج userId المدير لتضمين الأطباء الذين areaId = null (مسجلين تحت المدير)
        let browseManagerId = userId;
        if (linkedRepId) {
          const repRecord = await prisma.scientificRepresentative.findUnique({
            where: { id: linkedRepId }, select: { userId: true },
          });
          if (repRecord?.userId) browseManagerId = repRecord.userId;
        }
        if (browseManagerId === userId) {
          const managerAssign = await prisma.userManagerAssignment.findFirst({
            where: { userId }, select: { managerId: true },
          });
          if (managerAssign?.managerId) browseManagerId = managerAssign.managerId;
        }

        const baseWhere = repAreaIds.length > 0
          // فقط أطباء المدير في مناطق المندوب المحددة
          ? { userId: browseManagerId, areaId: { in: repAreaIds } }
          : { userId: browseManagerId };

        const andFilters = [];
        if (areaId)                 andFilters.push({ areaId: parseInt(areaId) });
        if (isActive !== undefined) andFilters.push({ isActive: isActive === 'true' });

        where = andFilters.length > 0
          ? { AND: [baseWhere, ...andFilters] }
          : baseWhere;

        // ── Auto-import: استيراد كل أطباء السيرفي في مناطق المندوب دفعة واحدة ──
        if (repAreaIds.length > 0) {
          try {
            // أسماء مناطق المندوب
            const repAreaRecords = await prisma.area.findMany({
              where: { id: { in: repAreaIds } },
              select: { id: true, name: true },
            });
            const repAreaNameToId = new Map(repAreaRecords.map(a => [normalizeAreaName(a.name), a.id]));
            const repAreaNormNames = [...repAreaNameToId.keys()];

            const activeSurvey = await prisma.masterSurvey.findFirst({
              where: { isActive: true }, select: { id: true }, orderBy: { createdAt: 'desc' },
            });
            if (activeSurvey && repAreaNormNames.length > 0) {
              // كل أطباء السيرفي في مناطق المندوب
              const allSurveyDocs = await prisma.masterSurveyDoctor.findMany({
                where: { surveyId: activeSurvey.id, areaName: { not: null }, isActive: true },
                select: { id: true, name: true, specialty: true, areaName: true, pharmacyName: true },
              });
              const surveyDocsInAreas = allSurveyDocs.filter(d =>
                d.areaName?.trim() && repAreaNormNames.includes(normalizeAreaName(d.areaName))
              );

              if (surveyDocsInAreas.length > 0) {
                // الأطباء الموجودون فعلاً تحت المدير
                const existing = await prisma.doctor.findMany({
                  where: {
                    userId: browseManagerId,
                    name: { in: surveyDocsInAreas.map(d => d.name.trim()) },
                  },
                  select: { id: true, name: true, areaId: true },
                });
                const existingByName = new Map(
                  existing.map(d => [d.name.trim().toLowerCase(), d])
                );

                const toCreate = [];
                const toFix = [];
                for (const sd of surveyDocsInAreas) {
                  const nameKey = sd.name.trim().toLowerCase();
                  const resolvedAreaId = repAreaNameToId.get(normalizeAreaName(sd.areaName)) || null;
                  const ex = existingByName.get(nameKey);
                  if (ex) {
                    if (!ex.areaId && resolvedAreaId) toFix.push({ id: ex.id, areaId: resolvedAreaId });
                  } else {
                    toCreate.push({
                      name: sd.name.trim(),
                      specialty: sd.specialty || null,
                      pharmacyName: sd.pharmacyName || null,
                      areaId: resolvedAreaId,
                      userId: browseManagerId,
                    });
                  }
                }

                if (toCreate.length > 0) {
                  await prisma.doctor.createMany({ data: toCreate, skipDuplicates: true });
                }
                for (const fix of toFix) {
                  await prisma.doctor.update({ where: { id: fix.id }, data: { areaId: fix.areaId } });
                }
              }
            }
          } catch (err) {
            console.error('[doctors.list] auto-import failed:', err?.message);
          }
        }
      }

    } else {
      // مدير: كل أطبائه
      where = { userId };
      if (areaId)                 where.areaId   = parseInt(areaId);
      if (isActive !== undefined) where.isActive = isActive === 'true';
      if (q?.trim())              where.name     = { contains: q.trim() };
    }

    // ── Step 1: Auto-import survey doctors into Doctor table (before any filters) ──
    if (q?.trim().length >= 2) {
      // Resolve owner userId for new Doctor creation
      let ownerUserId = userId;
      if (isFieldRep) {
        if (userRecord?.linkedRepId) {
          const repRow = await prisma.scientificRepresentative.findUnique({
            where: { id: userRecord.linkedRepId }, select: { userId: true },
          });
          if (repRow?.userId) ownerUserId = repRow.userId;
        }
        // إذا لم ينجح linkedRepId (userId=null)، نحاول UserManagerAssignment
        if (ownerUserId === userId) {
          const managerAssign = await prisma.userManagerAssignment.findFirst({
            where: { userId }, select: { managerId: true },
          });
          if (managerAssign?.managerId) ownerUserId = managerAssign.managerId;
        }
      }

      const activeSurvey = await prisma.masterSurvey.findFirst({
        where: { isActive: true }, select: { id: true }, orderBy: { createdAt: 'desc' },
      });
      if (activeSurvey) {
        const surveyMatches = await prisma.masterSurveyDoctor.findMany({
          where: { surveyId: activeSurvey.id, name: { contains: q.trim() }, isActive: true },
          select: { id: true, name: true, specialty: true, areaName: true, pharmacyName: true },
          take: 30,
        });
        if (surveyMatches.length > 0) {
          // Build area-name → areaId map from ALL areas (not just ownerUserId)
          // Areas may belong to another userId but be assigned via UserAreaAssignment
          // Uses Arabic normalization: ة→ه, أإآ→ا, ى→ي, "ال" so "الحارثية" matches "الحارثيه"/"حارثية"
          const allAreas = await prisma.area.findMany({ select: { id: true, name: true } });
          const areaNameMap = new Map();
          for (const a of allAreas) {
            const key = normalizeAreaName(a.name);
            if (!areaNameMap.has(key)) areaNameMap.set(key, a.id);
          }

          // Check which survey doctors already exist in Doctor table (by name + owner)
          const existingDocs = await prisma.doctor.findMany({
            where: { userId: ownerUserId, name: { in: surveyMatches.map(s => s.name.trim()) } },
            select: { id: true, name: true, areaId: true },
          });
          const existingByName = new Map(existingDocs.map(d => [d.name.trim().toLowerCase(), d]));

          for (const sd of surveyMatches) {
            const nameKey = sd.name.trim().toLowerCase();
            const resolvedAreaId = sd.areaName?.trim()
              ? (areaNameMap.get(normalizeAreaName(sd.areaName)) || null)
              : null;

            const existing = existingByName.get(nameKey);
            if (existing) {
              // Fix null areaId on already-imported doctors if we can resolve it now
              if (!existing.areaId && resolvedAreaId) {
                await prisma.doctor.update({
                  where: { id: existing.id },
                  data: { areaId: resolvedAreaId },
                });
              }
              continue;
            }
            await prisma.doctor.create({
              data: {
                name: sd.name.trim(),
                specialty: sd.specialty || null,
                pharmacyName: sd.pharmacyName || null,
                areaId: resolvedAreaId,
                userId: ownerUserId,
              },
            });
            existingByName.set(nameKey, { id: 0, name: sd.name.trim(), areaId: resolvedAreaId });
          }
        }
      }
    }

    // ── Step 2: Apply plan filter (plan_only mode) ──
    if (filterPlanMode === 'plan_only' && q?.trim()) {
      const now = new Date();
      const currentMonth = now.getMonth() + 1;
      const currentYear  = now.getFullYear();
      const plan = await prisma.monthlyPlan.findFirst({
        where: {
          OR: [{ userId }, { assignedUserId: userId }],
          month: currentMonth, year: currentYear,
        },
        select: { id: true },
      });
      if (plan) {
        const planEntries = await prisma.planEntry.findMany({
          where: { planId: plan.id }, select: { doctorId: true },
        });
        where = { AND: [where, { id: { in: planEntries.map(e => e.doctorId) } }] };
      } else {
        where = { AND: [where, { id: { in: [] } }] };
      }
    }

    // ── Step 3: Fetch from Doctor table (with all where filters applied) ──
    const isSearch = Boolean(q?.trim());
    const doctors = await prisma.doctor.findMany({
      where,
      include: {
        area:       { select: { id: true, name: true } },
        targetItem: { select: { id: true, name: true } },
      },
      take: isSearch ? 50 : undefined,
      orderBy: { name: 'asc' },
    });

    // ── Step 3b: Enrich null-area doctors with survey areaName + post-filter by rep areas ──
    if (isSearch) {
      const noAreaDocs = doctors.filter(d => !d.area);
      if (noAreaDocs.length > 0) {
        const activeSurveyForArea = await prisma.masterSurvey.findFirst({
          where: { isActive: true }, select: { id: true }, orderBy: { createdAt: 'desc' },
        });
        if (activeSurveyForArea) {
          const surveyRows = await prisma.masterSurveyDoctor.findMany({
            where: { surveyId: activeSurveyForArea.id, name: { in: noAreaDocs.map(d => d.name.trim()) }, isActive: true },
            select: { name: true, areaName: true },
          });
          const surveyAreaMap = new Map();
          for (const s of surveyRows) {
            if (s.areaName?.trim()) surveyAreaMap.set(s.name.trim().toLowerCase(), s.areaName.trim());
          }
          for (const d of noAreaDocs) {
            const sArea = surveyAreaMap.get(d.name.trim().toLowerCase());
            if (sArea) d.area = { id: null, name: sArea };
          }
        }
      }

      // Post-filter: if area filter active, remove null-area doctors whose survey area doesn't match rep's areas
      if (_filterRepAreaIds && _filterRepAreaIds.length > 0) {
        const repAreaNames = await prisma.area.findMany({
          where: { id: { in: _filterRepAreaIds } }, select: { name: true },
        });
        const allowedAreaNames = new Set(repAreaNames.map(a => a.name.trim().toLowerCase()));
        const toRemove = new Set();
        for (const d of doctors) {
          if (d.areaId) continue; // already matched by areaId filter
          const areaName = d.area?.name;
          if (!areaName || !allowedAreaNames.has(areaName.trim().toLowerCase())) {
            toRemove.add(d.id);
          }
        }
        if (toRemove.size > 0) {
          doctors.splice(0, doctors.length, ...doctors.filter(d => !toRemove.has(d.id)));
        }
      }
    }

    // ── Step 4: Apply survey filter (post-query, name matching) ──
    let finalDoctors = doctors;
    if (filterSurveyOnly && isSearch) {
      const activeSurvey = await prisma.masterSurvey.findFirst({
        where: { isActive: true }, select: { id: true }, orderBy: { createdAt: 'desc' },
      });
      if (activeSurvey) {
        const surveyDocs = await prisma.masterSurveyDoctor.findMany({
          where: { surveyId: activeSurvey.id, isActive: true }, select: { name: true },
        });
        const surveyNamesSet = new Set(surveyDocs.map(d =>
          d.name.trim().toLowerCase().replace(/[أإآ]/g, 'ا').replace(/ة/g, 'ه').replace(/ى/g, 'ي')
        ));
        finalDoctors = doctors.filter(d => {
          const norm = d.name.trim().toLowerCase().replace(/[أإآ]/g, 'ا').replace(/ة/g, 'ه').replace(/ى/g, 'ي');
          return surveyNamesSet.has(norm);
        });
      }
    }

    // Sort: names that START with the query come first, then the rest (autocomplete only)
    if (isSearch) {
      const qNorm = q.trim().toLowerCase()
        .replace(/[أإآ]/g, 'ا').replace(/ة/g, 'ه').replace(/ى/g, 'ي');
      finalDoctors.sort((a, b) => {
        const aN = a.name.toLowerCase().replace(/[أإآ]/g, 'ا').replace(/ة/g, 'ه').replace(/ى/g, 'ي');
        const bN = b.name.toLowerCase().replace(/[أإآ]/g, 'ا').replace(/ة/g, 'ه').replace(/ى/g, 'ي');
        const aStarts = aN.startsWith(qNorm) ? 0 : 1;
        const bStarts = bN.startsWith(qNorm) ? 0 : 1;
        if (aStarts !== bStarts) return aStarts - bStarts;
        return aN.localeCompare(bN, 'ar');
      });
      res.json(finalDoctors.slice(0, 10));
    } else {
      res.json(finalDoctors);
    }
  } catch (e) { next(e); }
}

export async function getOne(req, res, next) {
  try {
    const doctor = await prisma.doctor.findFirst({
      where: { id: parseInt(req.params.id), userId: req.user.id },
      include: {
        area:       { select: { id: true, name: true } },
        targetItem: { select: { id: true, name: true } },
        visits: {
          where: { isActive: true },
          orderBy: { visitDate: 'desc' },
          take: 10,
        },
      },
    });
    if (!doctor) return res.status(404).json({ error: 'Not found' });
    res.json(doctor);
  } catch (e) { next(e); }
}

export async function create(req, res, next) {
  try {
    const userId = req.user.id;
    const { name, specialty, areaId, areaName, pharmacyName, targetItemId, notes } = req.body;
    if (!name) return res.status(400).json({ error: 'name required' });

    // Resolve areaId from areaName if only text was provided (shared catalog; unknown names are rejected)
    let resolvedAreaId = areaId ? parseInt(areaId) : null;
    if (!resolvedAreaId && areaName?.trim()) {
      await requireKnownArea(areaName);
      resolvedAreaId = (await findOrCreateArea(areaName, userId)).id;
    }

    // ── Sync Doctor → MasterSurvey ────────────────────────────
    // Find active survey; upsert this doctor by name (normalized)
    const normN = s => String(s ?? '').trim().toLowerCase()
      .replace(/[أإآ]/g, 'ا').replace(/ة/g, 'ه').replace(/ى/g, 'ي')
      .replace(/[ًٌٍَُِّْ]/g, '');
    let masterSurveyDoctorId = null;
    try {
      const activeSurvey = await prisma.masterSurvey.findFirst({
        where: { isActive: true }, select: { id: true }, orderBy: { createdAt: 'desc' },
      });
      if (activeSurvey) {
        // Resolve area name from areaId
        const areaRow = resolvedAreaId
          ? await prisma.area.findUnique({ where: { id: resolvedAreaId }, select: { name: true } })
          : null;
        const areaNameStr = areaRow?.name ?? areaName ?? null;
        // Find existing survey doctor by normalized name
        const allSurveyDocs = await prisma.masterSurveyDoctor.findMany({
          where: { surveyId: activeSurvey.id }, select: { id: true, name: true, isActive: true },
        });
        const existing = allSurveyDocs.find(d => normN(d.name) === normN(name));
        if (existing) {
          masterSurveyDoctorId = existing.id;
          // Update survey doctor if we have new info
          await prisma.masterSurveyDoctor.update({
            where: { id: existing.id },
            data: {
              ...(specialty    ? { specialty }    : {}),
              ...(pharmacyName ? { pharmacyName } : {}),
              ...(areaNameStr  ? { areaName: areaNameStr } : {}),
              ...(existing.isActive ? {} : { isActive: true, deactivatedAt: null, deactivatedById: null }),
            },
          });
        } else {
          const created = await prisma.masterSurveyDoctor.create({
            data: {
              surveyId: activeSurvey.id,
              name: name.trim(),
              specialty: specialty ?? null,
              pharmacyName: pharmacyName ?? null,
              areaName: areaNameStr ?? null,
            },
          });
          masterSurveyDoctorId = created.id;
          // Log this as a new entry added externally (not via SA panel)
          await prisma.masterSurveyEditLog.create({
            data: {
              surveyId: activeSurvey.id,
              entryType: 'doctor',
              entryId: created.id,
              action: 'create_external',
              oldData: null,
              newData: JSON.stringify({ name: created.name, specialty: created.specialty, pharmacyName: created.pharmacyName, areaName: created.areaName }),
              editedById: req.user?.id ?? null,
            },
          });
        }
      }
    } catch (_) { /* sync failure should not block doctor creation */ }

    const doctor = await prisma.doctor.create({
      data: {
        name, specialty, pharmacyName, notes,
        areaId:       resolvedAreaId ?? null,
        targetItemId: targetItemId ? parseInt(targetItemId) : null,
        userId,
        ...(masterSurveyDoctorId ? { masterSurveyDoctorId } : {}),
      },
      include: {
        area:       { select: { id: true, name: true } },
        targetItem: { select: { id: true, name: true } },
      },
    });
    req._skipActivity = true;
    req._activityDetails = `إضافة طبيب: ${name}${specialty ? ' (' + specialty + ')' : ''}${doctor.area ? ' — ' + doctor.area.name : ''}`;
    res.status(201).json(doctor);
  } catch (e) { next(e); }
}

export async function update(req, res, next) {
  try {
    const userId = req.user.id;
    const role   = req.user.role;
    const id = parseInt(req.params.id);
    const { name, specialty, areaId, areaName, pharmacyName, targetItemId, notes, isActive } = req.body;
    let resolvedAreaId = areaId !== undefined ? (areaId ? parseInt(areaId) : null) : undefined;
    if (resolvedAreaId === undefined && areaName?.trim()) {
      await requireKnownArea(areaName);
      resolvedAreaId = (await findOrCreateArea(areaName, userId)).id;
    }

    // التحقق من وجود الطبيب أولاً (يمكن أن يكون مسجّلاً بحساب آخر لكن زاره المندوب)
    const existing = await prisma.doctor.findUnique({ where: { id }, select: { id: true, userId: true } });
    if (!existing) return res.status(404).json({ error: 'Not found' });

    const FIELD_ROLES = ['user', 'scientific_rep', 'supervisor', 'commercial_rep'];
    const isFieldRep  = FIELD_ROLES.includes(role);

    // المندوب يمكنه تعديل أي طبيب زاره؛ المدير يعدّل أطباءه فقط
    if (!isFieldRep && existing.userId !== userId) {
      return res.status(403).json({ error: 'غير مصرح' });
    }

    await prisma.doctor.update({
      where: { id },
      data: {
        ...(name         !== undefined && { name }),
        ...(specialty    !== undefined && { specialty }),
        ...(pharmacyName !== undefined && { pharmacyName }),
        ...(notes        !== undefined && { notes }),
        ...(isActive     !== undefined && { isActive }),
        ...(resolvedAreaId !== undefined && { areaId: resolvedAreaId }),
        ...(targetItemId !== undefined && { targetItemId: targetItemId ? parseInt(targetItemId) : null }),
      },
    });

    // ── Sync Doctor update → MasterSurvey ──────────────────────
    try {
      const normN = s => String(s ?? '').trim().toLowerCase()
        .replace(/[أإآ]/g, 'ا').replace(/ة/g, 'ه').replace(/ى/g, 'ي')
        .replace(/[ًٌٍَُِّْ]/g, '');
      const updatedDoc = await prisma.doctor.findUnique({
        where: { id },
        include: { area: { select: { name: true } } },
      });
      const activeSurvey = await prisma.masterSurvey.findFirst({
        where: { isActive: true }, select: { id: true }, orderBy: { createdAt: 'desc' },
      });
      if (activeSurvey && updatedDoc) {
        const surveyUpdateData = {};
        if (name         !== undefined) surveyUpdateData.name         = updatedDoc.name;
        if (specialty    !== undefined) surveyUpdateData.specialty    = updatedDoc.specialty;
        if (pharmacyName !== undefined) surveyUpdateData.pharmacyName = updatedDoc.pharmacyName;
        if (resolvedAreaId !== undefined) surveyUpdateData.areaName   = updatedDoc.area?.name ?? null;
        if (Object.keys(surveyUpdateData).length > 0) {
          if (updatedDoc.masterSurveyDoctorId) {
            await prisma.masterSurveyDoctor.update({
              where: { id: updatedDoc.masterSurveyDoctorId },
              data: surveyUpdateData,
            });
          } else {
            // Find by normalized name and link
            const allSurveyDocs = await prisma.masterSurveyDoctor.findMany({
              where: { surveyId: activeSurvey.id }, select: { id: true, name: true, isActive: true },
            });
            const match = allSurveyDocs.find(d => normN(d.name) === normN(updatedDoc.name));
            if (match) {
              const revive = match.isActive ? {} : { isActive: true, deactivatedAt: null, deactivatedById: null };
              await prisma.masterSurveyDoctor.update({ where: { id: match.id }, data: { ...surveyUpdateData, ...revive } });
              await prisma.doctor.update({ where: { id }, data: { masterSurveyDoctorId: match.id } });
            } else {
              // Not in survey yet — add it
              const created = await prisma.masterSurveyDoctor.create({
                data: {
                  surveyId: activeSurvey.id,
                  name:         updatedDoc.name,
                  specialty:    updatedDoc.specialty    ?? null,
                  pharmacyName: updatedDoc.pharmacyName ?? null,
                  areaName:     updatedDoc.area?.name   ?? null,
                },
              });
              await prisma.doctor.update({ where: { id }, data: { masterSurveyDoctorId: created.id } });
            }
          }
        }
      }
    } catch (_) { /* sync failure should not block doctor update */ }

    res.json({ success: true });
  } catch (e) { next(e); }
}

export async function remove(req, res, next) {
  try {
    const userId = req.user.id;
    const role   = req.user.role;
    const id = parseInt(req.params.id);

    const existing = await prisma.doctor.findUnique({ where: { id }, select: { id: true, userId: true } });
    if (!existing) return res.status(404).json({ error: 'Not found' });

    const FIELD_ROLES = ['user', 'scientific_rep', 'supervisor', 'team_leader', 'commercial_rep'];
    // المندوب يحذف فقط أطباءه المسجّلين بحسابه؛ الأطباء من حسابات أخرى لا يحذفها
    if (!['admin', 'manager', 'company_manager'].includes(role) && existing.userId !== userId) {
      return res.status(403).json({ error: 'لا يمكنك حذف هذا الطبيب' });
    }

    const deletedDoc = await prisma.doctor.findUnique({ where: { id }, select: { name: true, specialty: true } });
    await prisma.doctor.delete({ where: { id } });
    if (deletedDoc) {
      req._skipActivity = true;
      req._activityDetails = `حذف طبيب: ${deletedDoc.name}${deletedDoc.specialty ? ' (' + deletedDoc.specialty + ')' : ''}`;
    }
    res.json({ success: true });
  } catch (e) { next(e); }
}

export async function deleteAll(req, res, next) {
  try {
    const userId = req.user.id;
    const role   = req.user.role;
    // Only allow super_admin or admin to bulk-delete all doctors
    const ALLOWED_ROLES = ['admin', 'super_admin'];
    if (!ALLOWED_ROLES.includes(role)) {
      return res.status(403).json({ error: 'عملية حذف كل الأطباء غير مسموحة إلا للمدير العام. تواصل مع مدير التطبيق للمساعدة.' });
    }
    const result = await prisma.doctor.deleteMany({ where: { userId } });
    res.json({ deleted: result.count });
  } catch (e) { next(e); }
}

// ── Import doctors from Excel ────────────────────────────────
// Auto-detects column names by fuzzy matching Arabic/English keywords.
// Returns detected columns so frontend can show them.
export async function importExcel(req, res, next) {
  try {
    const userId = req.user.id;
    if (!req.file) return res.status(400).json({ error: 'لم يتم إرسال ملف' });

    const workbook = XLSX.readFile(req.file.path);
    const sheet    = workbook.Sheets[workbook.SheetNames[0]];
    const rows     = XLSX.utils.sheet_to_json(sheet, { defval: '' });
    fs.unlink(req.file.path, () => {});

    if (rows.length === 0) return res.status(400).json({ error: 'الملف فارغ' });

    // ── Auto-detect column mapping ───────────────────────────
    const allCols = Object.keys(rows[0]);
    const detectedCols = allCols; // return to frontend for debugging

    // keywords per field — order matters (more specific first)
    const COL_KEYWORDS = {
      name:     ['doctor name','اسم الطبيب','اسم الدكتور','اسم د','الاسم','name','doctor'],
      specialty:['speciality','specialty','التخصص','تخصص','spec','speciali'],
      area:     ['area (zone)','area zone','المنطقة','منطقه','منطقة','area','region','zone'],
      pharmacy: ['الصيدلية','صيدليه','صيدلية','pharmacy','clinic','عياده','عيادة'],
      item:     ['target drug','target item','الايتم المستهدف','الدواء المستهدف','الايتم','الايتيم',
                 'الدواء','medicine','drug','item','product','المنتج','brand','الحبه','الكبسوله'],
      notes:    ['ملاحظات','ملاحظة','notes','note','تعليق','comment'],
    };

    const findCol = (keywords) => {
      for (const kw of keywords) {
        const col = allCols.find(c =>
          c.trim().toLowerCase() === kw.toLowerCase() ||
          c.trim().toLowerCase().includes(kw.toLowerCase()) ||
          kw.toLowerCase().includes(c.trim().toLowerCase())
        );
        if (col) return col;
      }
      return null;
    };

    const colMap = {
      name:     findCol(COL_KEYWORDS.name),
      specialty:findCol(COL_KEYWORDS.specialty),
      area:     findCol(COL_KEYWORDS.area),
      pharmacy: findCol(COL_KEYWORDS.pharmacy),
      item:     findCol(COL_KEYWORDS.item),
      notes:    findCol(COL_KEYWORDS.notes),
    };

    // Fallback: assign any undetected column that hasn't been claimed to item or notes
    const usedCols = new Set(Object.values(colMap).filter(Boolean));
    const unusedCols = allCols.filter(c => !usedCols.has(c));
    if (!colMap.item && unusedCols.length > 0) {
      // pick the last unused column (most likely to be item/drug in typical survey files)
      colMap.item = unusedCols[unusedCols.length - 1];
    }
    if (!colMap.notes && unusedCols.length > 1) {
      colMap.notes = unusedCols.find(c => c !== colMap.item) ?? null;
    }

    // If name column not found, return error with detected columns for user
    if (!colMap.name) {
      return res.status(422).json({
        error: 'تعذّر إيجاد عمود اسم الطبيب في الملف',
        detectedCols,
        colMap,
        hint: 'يرجى التأكد أن الملف يحتوي على عمود باسم "اسم الطبيب" أو "الاسم"',
      });
    }

    // Pre-load areas (shared catalog — no userId filter) and items for matching
    const [allAreas, allItems] = await Promise.all([
      prisma.area.findMany({ select: { id: true, name: true } }),
      prisma.item.findMany({ where: { userId }, select: { id: true, name: true } }),
    ]);

    const findId = (list, val) => {
      if (!val || !String(val).trim()) return null;
      const v = String(val).trim().toLowerCase();
      // exact match first
      let found = list.find(x => x.name.toLowerCase() === v);
      if (!found) found = list.find(x => x.name.toLowerCase().includes(v) || v.includes(x.name.toLowerCase()));
      return found?.id ?? null;
    };

    const getVal = (row, col) => col ? String(row[col] ?? '').trim() : '';

    let imported = 0;
    let skipped  = 0;
    const errors = [];

    for (let i = 0; i < rows.length; i++) {
      const row  = rows[i];
      const name = getVal(row, colMap.name);
      if (!name) { skipped++; continue; }

      const specialty    = getVal(row, colMap.specialty)    || null;
      const pharmacyName = getVal(row, colMap.pharmacy)     || null;
      const notes        = getVal(row, colMap.notes)        || null;
      const areaVal      = getVal(row, colMap.area);
      const itemVal      = getVal(row, colMap.item);

      const areaId = findId(allAreas, areaVal);

      // Find item by fuzzy match; if not found but value exists → create it
      let targetItemId = findId(allItems, itemVal);
      if (!targetItemId && itemVal) {
        try {
          const newItem = await prisma.item.upsert({
            where: { name_userId: { name: itemVal, userId } },
            update: {},
            create: { name: itemVal, userId },
            select: { id: true },
          });
          targetItemId = newItem.id;
          // Add to local cache so later rows reuse the same item
          allItems.push({ id: newItem.id, name: itemVal });
        } catch (_) { /* leave null if upsert fails */ }
      }

      try {
        const existing = await prisma.doctor.findFirst({ where: { name, userId } });
        if (existing) {
          await prisma.doctor.update({
            where: { id: existing.id },
            data: { specialty, pharmacyName, notes, areaId, targetItemId },
          });
        } else {
          await prisma.doctor.create({
            data: { name, specialty, pharmacyName, notes, areaId, targetItemId, userId },
          });
        }
        imported++;
      } catch (e) {
        errors.push({ row: i + 2, name, error: e.message });
      }
    }

    res.json({ imported, skipped, errors, total: rows.length, colMap, detectedCols });
  } catch (e) { next(e); }
}

// ── POST /visits/import-extract — قراءة ملف زيارات ومحاولة مطابقته، بلا حفظ ──
export async function extractVisitsImport(req, res, next) {
  try {
    if (!req.file) return res.status(400).json({ error: 'لم يتم إرسال ملف' });
    const data = await importVisits.extractVisitsFromExcel(req.file, req.user);
    data.fileName = req.file.originalname;
    res.json({ success: true, data });
  } catch (e) { next(e); }
}

// ── POST /visits/import-ensure-reps — سجل مندوب لمستخدم مكتب اختير في المطابقة ──
// body: { userIds: number[] } ⇒ { map: { [userId]: repId } }
export async function ensureVisitsImportReps(req, res, next) {
  try {
    const map = await importVisits.ensurePickerRepIds(req.body?.userIds, req.user);
    res.json({ success: true, data: { map } });
  } catch (e) { next(e); }
}

// ── POST /visits/import-commit — حفظ الصفوف بعد مراجعة المستخدم ──────────────
// body: { doctorRows?: [...], pharmacyRows?: [...], rememberRepLinks?: [{fromName, scientificRepId|null}],
//         rememberDoctorLinks?: [{fromName, areaName|null, doctorId|null}], fileName?: string }
export async function commitVisitsImport(req, res, next) {
  try {
    const { doctorRows, pharmacyRows, rememberRepLinks, rememberDoctorLinks, fileName, clientToken, source } = req.body || {};
    const dRows = Array.isArray(doctorRows) ? doctorRows : [];
    const pRows = Array.isArray(pharmacyRows) ? pharmacyRows : [];
    if (dRows.length === 0 && pRows.length === 0) {
      return res.status(400).json({ error: 'لا توجد صفوف للحفظ' });
    }
    const result = await importVisits.commitVisitsImport({
      doctorRows: dRows,
      pharmacyRows: pRows,
      rememberRepLinks: Array.isArray(rememberRepLinks) ? rememberRepLinks : [],
      rememberDoctorLinks: Array.isArray(rememberDoctorLinks) ? rememberDoctorLinks : [],
      fileName: typeof fileName === 'string' ? fileName : '',
      clientToken: typeof clientToken === 'string' ? clientToken : '',
      source: typeof source === 'string' ? source : 'excel',
      user: req.user,
    });
    // الملف "استُهلك" — يُحذَف أي تعليق سابق لهذا المستخدم (ملف رفعه بوت تلكرام
    // وكان بانتظار هذه المراجعة بالذات)؛ best-effort، لا يُسقِط نجاح الحفظ.
    await prisma.pendingVisitsImport.deleteMany({ where: { userId: req.user.id } }).catch(() => {});
    res.json({ success: true, data: result });
  } catch (e) { next(e); }
}

// ── GET /visits/pending-import — ملف زيارات رفعه بوت تلكرام بانتظار المراجعة ──
export async function getPendingVisitsImport(req, res, next) {
  try {
    const row = await prisma.pendingVisitsImport.findUnique({ where: { userId: req.user.id } });
    if (!row) return res.json({ success: true, data: null });
    res.json({ success: true, data: { ...row.payload, fileName: row.fileName } });
  } catch (e) { next(e); }
}

// ── DELETE /visits/pending-import — إلغاء ملف الزيارات المعلَّق بلا حفظ ────────
export async function deletePendingVisitsImport(req, res, next) {
  try {
    await prisma.pendingVisitsImport.deleteMany({ where: { userId: req.user.id } });
    res.json({ success: true });
  } catch (e) { next(e); }
}

// ── GET /visits/import-files — ملفات الاستيراد (الملف التراكمي بدفعاته + الملفات القديمة المستقلة) ──
export async function listVisitImportFiles(req, res, next) {
  try {
    const ownerUserId = await resolveDocOwnerUserId(req.user.id);
    const files = await prisma.visitImportFile.findMany({
      where: { ownerUserId },
      orderBy: [{ isCumulative: 'desc' }, { createdAt: 'desc' }],
      include: {
        _count: { select: { doctorVisits: true, pharmacyVisits: true } },
        batches: { orderBy: { createdAt: 'desc' }, select: { id: true, originalName: true, source: true, isActive: true, createdAt: true, userId: true } },
      },
    });
    const fileIds = files.map(f => f.id);
    // عدّ لكل وحدة: كل الزيارات، والظاهر منها (الباقي نسخ مكرّرة مخفية أو وحدة معطّلة)
    const countBy = async (model, by) => fileIds.length
      ? prisma[model].groupBy({ by: [by, 'isActive'], where: { visitImportFileId: { in: fileIds } }, _count: { _all: true } })
      : [];
    const [dByFile, pByFile, dByBatch, pByBatch] = await Promise.all([
      countBy('doctorVisit', 'visitImportFileId'), countBy('pharmacyVisit', 'visitImportFileId'),
      countBy('doctorVisit', 'visitImportBatchId'), countBy('pharmacyVisit', 'visitImportBatchId'),
    ]);
    const tally = (groups, key) => {
      const m = new Map();
      for (const g of groups) {
        const id = g[key]; if (id == null) continue;
        const t = m.get(id) ?? { total: 0, active: 0 };
        t.total += g._count._all; if (g.isActive) t.active += g._count._all;
        m.set(id, t);
      }
      return m;
    };
    const tdF = tally(dByFile, 'visitImportFileId'), tpF = tally(pByFile, 'visitImportFileId');
    const tdB = tally(dByBatch, 'visitImportBatchId'), tpB = tally(pByBatch, 'visitImportBatchId');
    const uploaderIds = [...new Set(files.flatMap(f => [f.userId, ...f.batches.map(b => b.userId)]))];
    const uploaders = uploaderIds.length
      ? await prisma.user.findMany({ where: { id: { in: uploaderIds } }, select: { id: true, displayName: true, username: true } })
      : [];
    const nameOf = new Map(uploaders.map(u => [u.id, u.displayName?.trim() || u.username]));
    const z = { total: 0, active: 0 };
    res.json({
      success: true,
      data: files.map(f => {
        const d = tdF.get(f.id) ?? z, p = tpF.get(f.id) ?? z;
        return {
          id: f.id, originalName: f.originalName, isActive: f.isActive, createdAt: f.createdAt, isCumulative: f.isCumulative,
          doctorVisitCount: f._count.doctorVisits, pharmacyVisitCount: f._count.pharmacyVisits,
          activeVisitCount: d.active + p.active,
          batches: f.batches.map(b => {
            const bd = tdB.get(b.id) ?? z, bp = tpB.get(b.id) ?? z;
            return {
              id: b.id, originalName: b.originalName, source: b.source, isActive: b.isActive, createdAt: b.createdAt,
              uploadedBy: nameOf.get(b.userId) ?? null,
              doctorVisitCount: bd.total, pharmacyVisitCount: bp.total, activeVisitCount: bd.active + bp.active,
            };
          }),
        };
      }),
    });
  } catch (e) { next(e); }
}

// ── PATCH /visits/import-files/:id — تفعيل/تعطيل ملف (يُخفي/يُظهر زياراته في كل الشاشات) ──
export async function setVisitImportFileActive(req, res, next) {
  try {
    const id = parseInt(req.params.id);
    const { isActive } = req.body || {};
    if (!Number.isInteger(id) || typeof isActive !== 'boolean') {
      return res.status(400).json({ error: 'مدخلات غير صالحة' });
    }
    const ownerUserId = await resolveDocOwnerUserId(req.user.id);
    const file = await prisma.visitImportFile.findFirst({ where: { id, ownerUserId } });
    if (!file) return res.status(404).json({ error: 'الملف غير موجود' });

    await prisma.visitImportFile.update({ where: { id }, data: { isActive } });
    if (!isActive) await deactivateDisabledUnits({ fileIds: [id] });
    // زيارة موجودة في رفعتين مفعّلتين (لأي حساب، لنفس المندوب) تُعدّ مرة واحدة
    await recomputeVisitDuplicatesForReps(await repIdsOfImport({ fileId: id }));
    res.json({ success: true });
  } catch (e) { next(e); }
}

// ── DELETE /visits/import-files/:id — حذف الملف وكل زياراته (onDelete: Cascade) ──
export async function deleteVisitImportFile(req, res, next) {
  try {
    const id = parseInt(req.params.id);
    if (!Number.isInteger(id)) return res.status(400).json({ error: 'معرّف غير صالح' });
    const ownerUserId = await resolveDocOwnerUserId(req.user.id);
    const file = await prisma.visitImportFile.findFirst({ where: { id, ownerUserId } });
    if (!file) return res.status(404).json({ error: 'الملف غير موجود' });

    const repIds = await repIdsOfImport({ fileId: id }); // قبل الحذف
    await prisma.visitImportFile.delete({ where: { id } });
    // نسخ مكرّرة كانت مخفية في رفعات أخرى لصالح هذا الملف تعود فعّالة
    await recomputeVisitDuplicatesForReps(repIds);
    res.json({ success: true });
  } catch (e) { next(e); }
}

async function findOwnedBatch(req) {
  const id = parseInt(req.params.batchId);
  if (!Number.isInteger(id)) return null;
  const ownerUserId = await resolveDocOwnerUserId(req.user.id);
  return prisma.visitImportBatch.findFirst({ where: { id, file: { ownerUserId } } });
}

// ── PATCH /visits/import-batches/:batchId — تفعيل/تعطيل رفعة واحدة داخل الملف التراكمي ──
export async function setVisitImportBatchActive(req, res, next) {
  try {
    const { isActive } = req.body || {};
    if (typeof isActive !== 'boolean') return res.status(400).json({ error: 'مدخلات غير صالحة' });
    const batch = await findOwnedBatch(req);
    if (!batch) return res.status(404).json({ error: 'الرفعة غير موجودة' });
    await prisma.visitImportBatch.update({ where: { id: batch.id }, data: { isActive } });
    if (!isActive) await deactivateDisabledUnits({ batchIds: [batch.id] });
    await recomputeVisitDuplicatesForReps(await repIdsOfImport({ batchId: batch.id }));
    res.json({ success: true });
  } catch (e) { next(e); }
}

// ── DELETE /visits/import-batches/:batchId — حذف رفعة واحدة وزياراتها (تراجع) ──
export async function deleteVisitImportBatch(req, res, next) {
  try {
    const batch = await findOwnedBatch(req);
    if (!batch) return res.status(404).json({ error: 'الرفعة غير موجودة' });
    const repIds = await repIdsOfImport({ batchId: batch.id });
    await prisma.visitImportBatch.delete({ where: { id: batch.id } });
    await recomputeVisitDuplicatesForReps(repIds);
    res.json({ success: true });
  } catch (e) { next(e); }
}

// ── POST /visits/import-files/merge — دمج الملفات القديمة المستقلة في الملف التراكمي ──
// كل ملف قديم يصير دفعة باسمه وتاريخه وحالة تفعيله، وزياراته تنتقل كما هي. لا زيارة تُحذف.
export async function mergeVisitImportFiles(req, res, next) {
  try {
    const ownerUserId = await resolveDocOwnerUserId(req.user.id);
    const result = await importVisits.mergeVisitImportFilesForOwner(ownerUserId, req.user.id);
    res.json({ success: true, data: result });
  } catch (e) { next(e); }
}

// ── GET /specialties?q= — autocomplete distinct specialty values ─
export async function specialtySuggestions(req, res, next) {
  try {
    const userId = req.user.id;
    const q = String(req.query.q ?? '').trim().toLowerCase();
    const docs = await prisma.doctor.findMany({
      where: { userId, specialty: { not: null } },
      select: { specialty: true },
      distinct: ['specialty'],
      orderBy: { name: 'asc' },
      take: 100,
    });
    let names = docs.map(d => d.specialty).filter(Boolean);
    if (q) names = names.filter(n => n.toLowerCase().includes(q));
    names.sort((a, b) => {
      const as = a.toLowerCase().startsWith(q), bs = b.toLowerCase().startsWith(q);
      if (as && !bs) return -1;
      if (!as && bs) return 1;
      return a.localeCompare(b);
    });
    res.json(names.slice(0, 10));
  } catch (e) { next(e); }
}

// ── GET /pharmacy-names?q= — autocomplete pharmacy names from doctors ─
// ─── Get subordinate reps of the current manager ─────────────────────────────
// أدوار إدارية وسيطة — لا يزورون أطباء بأنفسهم فلا يظهرون كشرائح «مندوب» قابلة
// للاختيار، رغم وجودهم ضمن UserManagerAssignment (لأغراض تجميع نطاق المناطق).
// تشمل أيضاً الأدوار المكتبية (office_manager/office_hr/office_employee) — لا
// تزور أطباء بنفسها إطلاقاً (راجع officeScope.js)، وبما أنها تحمل الآن كل شركات
// مكتبها isPrimary=true معاً، ضمّها هنا كان يُفسد أيضاً «الشركة الرئيسية» أدناه
// (تُصبح عشوائية — آخر شركة بترتيب الاستعلام بدل شركة فريقها الفعلية).
const MANAGEMENT_ROLES = new Set(['company_manager', 'team_leader', ...OFFICE_SCOPED_ROLES]);

// استثناء: قائد الفريق قد تُنسَب له زيارات فعلية عبر استيراد ملف (خلافاً لبقية
// أدوار MANAGEMENT_ROLES)، ومطلوب أن يظهر كشريحة «مندوب» منفصلة — لكن لمدير
// الشركة حصراً (?includeTeamLead=1 من صفحة تحليل الكولات فقط)، لا لمدير
// المكتب/موظف المكتب الذين يجب ألا يروا زيارات قائد الفريق إطلاقاً.
// ── resolveTeamReps(user, { includeTeamLead }) ───────────────────────────────
// نفس منطق getManagerSubReps (أدناه) مستخرَج كدالة قابلة لإعادة الاستخدام —
// يحتاجه أيضاً allRepsVisitsSummary (ملخص كل المندوبين دفعة واحدة في خانة
// الزيارات) بلا تكرار الاستعلامات نفسها.
export async function resolveTeamReps(user, { includeTeamLead = false } = {}) {
  const managerId = user.id;
  let subUsers; // { id, displayName, username, linkedRepId, role }[]

  if (isOfficeWideRosterRole(user.role)) {
    // (مدير المنتج يُعامَل هنا كالأدوار المكتبية — راجع isOfficeWideRosterRole)
    // الأدوار المكتبية تشرف على مكتبها كله دفعة واحدة (officeScope.js يمنحها كل
    // شركات المكتب تلقائياً)، لا على مرؤوسين مُعيَّنين لها شخصياً بـ
    // UserManagerAssignment — فمصدر أعضاء الفريق هنا شركات المكتب (نفس منطق
    // الفرع company-scoped في scientific-reps.service.js)، لا جدول التبعية
    // الإداري الذي قد يبقى فارغاً لحساب كحساب HR لم يُدرَج فيه أحد كمرؤوس
    // مباشر رغم إشرافه الفعلي على كل مندوبي المكتب مثل مدير المكتب تماماً.
    const companyIds = await getRosterCompanyIds(user);
    // قادة فرق المحافظات يزورون فعلاً فلهم شريحة في عرض المحافظات (isProvinceMember
    // يفصلهم عن بغداد)؛ قادة بغداد يبقون خارج شرائح هذه الأدوار كما كانوا.
    const leaderIds = companyIds.length ? [...await provinceLeaderIds()] : [];
    subUsers = companyIds.length ? await prisma.user.findMany({
      where: {
        isActive: true,
        companyAssignments: { some: { companyId: { in: companyIds } } },
        OR: [
          { role: { notIn: [...MANAGEMENT_ROLES, 'product_manager'] } },
          { role: 'team_leader', id: { in: leaderIds } },
        ],
      },
      select: { id: true, displayName: true, username: true, linkedRepId: true, role: true },
    }) : [];
  } else {
    const allSubs = await prisma.userManagerAssignment.findMany({
      // حساب معطَّل يختفي من شرائح المندوبين (نفس فرع الأدوار المكتبية أعلاه)
      where: { managerId, user: { isActive: true } },
      include: {
        user: {
          select: { id: true, displayName: true, username: true, linkedRepId: true, role: true },
        },
      },
      orderBy: { assignedAt: 'asc' },
    });
    subUsers = allSubs
      .map(s => s.user)
      .filter(u => includeTeamLead && u.role === 'team_leader' ? true : !MANAGEMENT_ROLES.has(u.role));
  }

  // «الشركة الرئيسية» لكل عضو فريق — للأدوار المكتبية كلها (مدير/HR/موظف المكتب)،
  // إذ تشرف على شركات المكتب كلها دفعة واحدة (officeScope.js) فتحتاج التجميع؛
  // باقي أدوار المدراء مُقيَّدة أصلاً بشركة واحدة فلا حاجة له.
  let companyByUserId = new Map();
  if (isOfficeWideRosterRole(user.role) && subUsers.length) {
    const assignments = await prisma.userCompanyAssignment.findMany({
      where: { userId: { in: subUsers.map(u => u.id) }, isPrimary: true },
      select: { userId: true, company: { select: { id: true, name: true } } },
    });
    companyByUserId = new Map(assignments.map(a => [a.userId, a.company]));
    // مندوبو الفارمسي لاين يُجمَعون تحت «المسوقين» بدل اسم شركتهم
    for (const id of await marketerUserIds(subUsers.map(u => u.id))) companyByUserId.set(id, MARKETERS_COMPANY);
  }

  const provinceMembers = subUsers.length ? await provinceMemberUserIds() : new Set();
  // محافظات كل عضو — الواجهة ترتّب وتجمّع مندوبي المحافظات بها وتختار محافظة بعينها.
  const [memberProvinces, provinceRows] = subUsers.length
    ? await Promise.all([provinceIdsByMember(), prisma.province.findMany({ select: { id: true, name: true, sortOrder: true } })])
    : [new Map(), []];
  const provinceById = new Map(provinceRows.map(p => [p.id, p]));
  const provincesOf = uid => [...(memberProvinces.get(uid) ?? [])]
    .map(id => provinceById.get(id)).filter(Boolean)
    .sort((a, b) => a.sortOrder - b.sortOrder);
  // قائد فريق كل مندوب (UserManagerAssignment → مدير بدور team_leader) — الواجهة
  // ترتّب شرائح المندوبين مجموعات: قائد الفريق ثم مندوبوه.
  const tlLinks = subUsers.length ? await prisma.userManagerAssignment.findMany({
    where: { userId: { in: subUsers.map(u => u.id) }, manager: { role: 'team_leader', isActive: true } },
    select: { userId: true, manager: { select: { id: true, displayName: true, username: true } } },
    orderBy: { assignedAt: 'asc' },
  }) : [];
  const teamLeaderByUserId = new Map();
  for (const l of tlLinks) if (!teamLeaderByUserId.has(l.userId))
    teamLeaderByUserId.set(l.userId, { userId: l.manager.id, name: l.manager.displayName || l.manager.username });
  const reps = subUsers.map(u => ({
    userId:      u.id,
    name:        u.displayName || u.username,
    linkedRepId: u.linkedRepId,
    company:     companyByUserId.get(u.id) ?? null,
    // مندوب/قائد فريق محافظة — الواجهة تفصله عن مندوبي بغداد (زر «مندوبي المحافظات»)
    isProvinceMember: provinceMembers.has(u.id),
    provinces: provincesOf(u.id),
    isLeader: u.role === 'team_leader',
    teamLeader: teamLeaderByUserId.get(u.id) ?? null,
  }));

  const companiesMap = new Map();
  for (const r of reps) if (r.company) companiesMap.set(r.company.id, r.company);
  const companies = [...companiesMap.values()]
    .sort((a, b) => (a.id === MARKETERS_COMPANY.id) - (b.id === MARKETERS_COMPANY.id) || a.name.localeCompare(b.name, 'ar'));

  return { reps, companies };
}

export async function getManagerSubReps(req, res, next) {
  try {
    const includeTeamLead = req.user.role === 'company_manager' && req.query.includeTeamLead === '1';
    const { reps, companies } = await resolveTeamReps(req.user, { includeTeamLead });
    // تيم ليدر محافظة: الواجهة تعرض مندوبيه المباشرين وحدهم بلا فصل بغداد/محافظات
    const isProvinceLeader = req.user.role === 'team_leader' && (await provinceLeaderIds()).has(req.user.id);
    res.json({ reps, companies, isProvinceLeader });
  } catch (e) { next(e); }
}

// ─── ملخص كل المندوبين دفعة واحدة: زيارات الأطباء/الصيدليات + نسبة التغطية +
// تفصيل لكل منطقة — لخانة «تحليل الكولات» (زر «كل المندوبين» يفتحه). نفس فكرة
// زر «كل المندوبين العلميين» في التقارير (مذخر/مكتب) لكن لبيانات الزيارات.
// استعلام واحد لكل مصدر بيانات لكل الفريق دفعة واحدة (لا حلقة استعلامات لكل
// مندوب) — راجع تعليق الأداء في resolveAreaScope (فرع «الكل») لنفس السبب.
// ── ملخّص زيارات الفريق — محرّك مشترك ───────────────────────────────────────
// استُخرج من المعالج ليُستهلك أيضاً من صفحة «متابعة المندوبين» (لقطة السكوركارد)
// بلا تكرار منطق النطاق: مَن هم أعضاء الفريق، ما مناطق كل واحد فعلاً، ومَن يملك
// أطباء/صيدليات السيرفي فيها. أي تعديل هنا يصل الشاشتين معاً — وهذا المقصود،
// فرقمان مختلفان لنفس «تغطية المندوب» في نفس التطبيق يُفقدان الثقة بكليهما.
//
// `followup` = { standards, overridesByRepId } من lib/followupStandards.js.
// بتمريره يصبح المتوقَّع الشهري مقروءاً من معايير المكتب القابلة للتغيير؛ بدونه
// يرتدّ إلى LEGACY_MONTHLY_DOCTOR_VISIT_TARGET حفاظاً على أي مستدعٍ قديم.
export async function computeRepsVisitsSummary(user, {
  month = null, year = null, companyIds = [], followup = null, includeTeamLead = false, provinceScope = null, provinceId = null,
} = {}) {
    const filterMonth = month ? parseInt(month) : null;
    const filterYear  = year  ? parseInt(year)  : null;
    const dateFilter  = (filterMonth && filterYear) ? {
      gte: new Date(filterYear, filterMonth - 1, 1),
      lt:  new Date(filterYear, filterMonth, 1),
    } : undefined;

    const { reps: allReps, companies } = await resolveTeamReps(user, { includeTeamLead });
    const companyIdsFilter = (companyIds ?? []).filter(n => Number.isFinite(n));
    const companyReps = companyIdsFilter.length ? allReps.filter(r => r.company && companyIdsFilter.includes(r.company.id)) : allReps;
    // زر «مندوبي المحافظات»: بغداد وحدها أو فرق المحافظات وحدها (isProvinceMember من resolveTeamReps)
    const reps = (provinceScope === 'baghdad' || provinceScope === 'province')
      ? companyReps.filter(r => r.isProvinceMember === (provinceScope === 'province') && (!provinceId || r.provinces.some(p => p.id === provinceId)))
      : companyReps;

    if (!reps.length) return { reps: [], companies };

    // معرّف المندوب العلمي + مناطقه الفعلية لكل عضو فريق — مُوازٍ لا متسلسل
    // (نفس تحسين resolveAreaScope أعلاه، تفادياً لتراكم زمن ذهاب-وإياب الشبكة
    // عضواً بعد عضو).
    const [repIds, areaIdLists] = await Promise.all([
      Promise.all(reps.map(r => resolveRepId(r.userId, r.linkedRepId ?? null))),
      Promise.all(reps.map(r => resolveEffectiveAreaIds(r.userId, { linkedRepId: r.linkedRepId ?? null }))),
    ]);
    // مناطق محافظة المندوب ضمن نطاقه — نفس توسيع resolveAreaScope كي لا يختلف الرقمان
    const provinceAreas = await provinceAreaIdsByUser(reps.map(r => r.userId));
    // ومناطق العرض وحدها كالشاشة. بلا نوع عرض (المتابعة، البوت) يُقاس كل جهد المندوب.
    const view = await loadProvinceView({ provinceScope, provinceId });
    reps.forEach((r, i) => {
      r.repId = repIds[i];
      const ids = [...new Set([...areaIdLists[i], ...(provinceAreas.get(r.userId) ?? [])])];
      const limited = view?.restrict(ids, r.userId) ?? null;
      r.areaIds = limited?.areaIds ?? ids;
      r.foreignAreaKeys = limited?.foreignAreaKeys ?? null;
      r.foreignDoctor = []; r.foreignPharmacy = [];
    });

    const unionAreaIds = [...new Set(reps.flatMap(r => r.areaIds))];
    const areaRecords = unionAreaIds.length
      ? await prisma.area.findMany({ where: { id: { in: unionAreaIds } }, select: { id: true, name: true } })
      : [];
    const normToArea = await buildAreaNameIndex(areaRecords);
    const areaById = new Map(areaRecords.map(a => [a.id, a]));

    reps.forEach(r => {
      const names = new Set();
      r.areaIds.forEach(id => { const a = areaById.get(id); if (a) names.add(normalizeAreaName(a.name)); });
      r.normAreaNames = names;
    });

    const surveys = await prisma.masterSurvey.findMany({ where: { isActive: true }, select: { id: true } });
    const unionScope = { surveyIds: surveys.map(s => s.id), normAreaNames: [...normToArea.keys()] };

    const [scopedDocs, scopedPharms] = await Promise.all([
      getScopedSurveyDoctors(unionScope),
      getScopedSurveyPharmacies(unionScope),
    ]);

    // فهرسة أطباء/صيدليات النطاق الموحّد حسب اسم المنطقة المطبَّع — مرة واحدة،
    // بدل حلقة (مستند × مندوب) لكل مندوب.
    const docsByAreaNorm = new Map();
    for (const d of scopedDocs) {
      const key = normalizeAreaName(d.areaName ?? '');
      if (!docsByAreaNorm.has(key)) docsByAreaNorm.set(key, []);
      docsByAreaNorm.get(key).push(d);
    }
    const pharmsByAreaNorm = new Map();
    for (const p of scopedPharms) {
      const key = normalizeAreaName(p.areaName ?? '');
      if (!pharmsByAreaNorm.has(key)) pharmsByAreaNorm.set(key, []);
      pharmsByAreaNorm.get(key).push(p);
    }

    const memberRepIds  = repIds.filter(Boolean);
    const memberUserIds = reps.map(r => r.userId);
    const orClauses = pharmacyVisitOrClauses({ memberRepIds, memberUserIds });

    const [doctorVisits, pharmacyVisits] = await Promise.all([
      orClauses.length ? prisma.doctorVisit.findMany({
        where: { OR: orClauses, isActive: true, ...(dateFilter ? { visitDate: dateFilter } : {}) },
        select: {
          id: true, scientificRepId: true, userId: true, visitDate: true,
          doctor: { select: { masterSurveyDoctorId: true, name: true, area: { select: { name: true } }, masterSurveyDoctor: { select: { areaName: true } } } },
        },
      }) : [],
      orClauses.length ? prisma.pharmacyVisit.findMany({
        where: { OR: orClauses, isActive: true, ...(dateFilter ? { visitDate: dateFilter } : {}) },
        select: { id: true, scientificRepId: true, userId: true, visitDate: true, pharmacyName: true, area: { select: { name: true } }, areaName: true },
      }) : [],
    ]);

    const repByRepId  = new Map(reps.filter(r => r.repId != null).map(r => [r.repId, r]));
    const repByUserId = new Map(reps.map(r => [r.userId, r]));
    const findRepForVisit = v => (v.scientificRepId != null ? repByRepId.get(v.scientificRepId) : repByUserId.get(v.userId)) ?? null;

    // «نسبة التغطية» في هذا الجدول = الزيارات المنجزة مقابل المتوقَّع الشهري، لا
    // نسبة أطباء السيرفي الذين زارهم (تلك تُحسب منفصلة في صفحة المتابعة باسمها
    // الصحيح). المتوقَّع كان رقماً مزروعاً (150) فصار مقروءاً من معايير المكتب:
    // زيارات/يوم × أيام العمل الشهرية، مع احتمال استثناء لمندوب معيّن.
    // ملاحظة: المتوقَّع هنا **شهري كامل** (زيارات/يوم × أيام العمل الشهرية)،
    // بينما صفحة «متابعة المندوبين» تقيس على الأيام المنقضية حتى اليوم. الرقمان
    // مختلفان بقصد ومُسمّيان بوضوح في كل شاشة («هدف شهري» مقابل «حتى اليوم») —
    // الحكم على مندوب في يوم ٥ من الشهر بتارجت شهر كامل يُظهر الفريق كله متأخراً.
    const LEGACY_MONTHLY_DOCTOR_VISIT_TARGET = 150;
    const expectedDoctorVisitsFor = (repId) => {
      if (!followup?.standards) return LEGACY_MONTHLY_DOCTOR_VISIT_TARGET;
      const eff = effectiveFor(followup.standards, followup.overridesByRepId?.get(repId) ?? null);
      const expected = (eff.doctorVisitsPerDay || 0) * (eff.workDaysPerMonth || 0);
      // معيار صفري (مدير صفّر الرقم) لا يصحّ أن يصير قسمة على صفر → ارتداد.
      return expected > 0 ? expected : LEGACY_MONTHLY_DOCTOR_VISIT_TARGET;
    };

    const perRep = new Map(reps.map(r => [r.userId, { areas: new Map(), days: new Map() }]));
    const getAreaBucket = (repUserId, areaNameRaw) => {
      const bag = perRep.get(repUserId);
      const key = areaNameRaw ? normalizeAreaName(areaNameRaw) : '';
      if (!bag.areas.has(key)) bag.areas.set(key, {
        areaName: areaNameRaw || UNKNOWN_AREA,
        totalDoctors: 0, visitedDocKeys: new Set(), doctorVisitCount: 0,
        totalPharmacies: 0, pharmacyVisitCount: 0, visitedPharmKeys: new Set(),
        lastVisitAt: null,
      });
      return bag.areas.get(key);
    };
    // منطقة الزيارة للعرض: غير الموجودة في النظام ⇒ خانة واحدة «منطقة غير معلومة» لكل مندوب (null)
    const areaOf = await loadVisitAreaLookup();
    const visitArea = (repUserId, raw, known) => {
      if (!known) return null;
      return perRep.get(repUserId).areas.has(normalizeAreaName(raw)) ? raw : known;
    };
    // يوم الزيارة بالشهر (1..31) — لتوزيع عدد الكولات على أيام الشهر بدل مناطقه
    // بالجدول المحوري («جدول (يوم × مندوب)»).
    const getDayBucket = (repUserId, day) => {
      const bag = perRep.get(repUserId);
      if (!bag.days.has(day)) bag.days.set(day, { doctorVisitCount: 0, pharmacyVisitCount: 0 });
      return bag.days.get(day);
    };

    // 1) سقف كل منطقة لكل مندوب (عدد أطباء/صيدليات السيرفي ضمن مناطقه هو تحديداً)
    for (const rep of reps) {
      for (const areaNorm of rep.normAreaNames) {
        const docs = docsByAreaNorm.get(areaNorm) ?? [];
        const pharms = pharmsByAreaNorm.get(areaNorm) ?? [];
        if (!docs.length && !pharms.length) continue;
        const areaName = docs[0]?.areaName ?? pharms[0]?.areaName ?? null;
        const bucket = getAreaBucket(rep.userId, areaName);
        bucket.totalDoctors += docs.length;
        bucket.totalPharmacies += pharms.length;
      }
    }

    // 2) زيارات الأطباء الفعلية — تُنسَب لمن قام بها تحديداً (scientificRepId
    // المحسوم، وإلا userId مَن سجّلها) لا لكل عضو نطاق مثل الشاشة التجميعية.
    for (const v of doctorVisits) {
      const rep = findRepForVisit(v);
      if (!rep) continue;
      const known = doctorVisitArea(v.doctor, areaOf)?.name;
      if (isForeignAreaVisit(rep, known)) { rep.foreignDoctor.push({ visit: v, areaName: known }); continue; }
      const text = v.doctor?.masterSurveyDoctor?.areaName;
      const areaName = visitArea(rep.userId, areaOf(text, !v.doctor?.area) ? text : v.doctor?.area?.name ?? null, known);
      const bucket = getAreaBucket(rep.userId, areaName);
      bucket.doctorVisitCount++;
      if (!bucket.lastVisitAt || v.visitDate > bucket.lastVisitAt) bucket.lastVisitAt = v.visitDate;
      const docKey = v.doctor?.masterSurveyDoctorId != null ? `id:${v.doctor.masterSurveyDoctorId}` : (v.doctor?.name ? `name:${normalizeAreaName(v.doctor.name)}` : null);
      if (docKey) bucket.visitedDocKeys.add(docKey);
      getDayBucket(rep.userId, v.visitDate.getDate()).doctorVisitCount++;
    }

    // 3) زيارات الصيدليات الفعلية — نفس المبدأ
    for (const v of pharmacyVisits) {
      const rep = findRepForVisit(v);
      if (!rep) continue;
      const known = pharmacyVisitArea(v, areaOf)?.name;
      if (isForeignAreaVisit(rep, known)) { rep.foreignPharmacy.push({ visit: v, areaName: known }); continue; }
      const areaName = visitArea(rep.userId, v.area?.name || v.areaName || null, known);
      const bucket = getAreaBucket(rep.userId, areaName);
      bucket.pharmacyVisitCount++;
      if (!bucket.lastVisitAt || v.visitDate > bucket.lastVisitAt) bucket.lastVisitAt = v.visitDate;
      // اسم الصيدلية نصّ حرّ (لا FK) — المفتاح مطبَّع كي لا تُحتسب «صيدلية النور»
      // و«صيدليه النور» تغطيتين منفصلتين.
      if (v.pharmacyName) bucket.visitedPharmKeys.add(normalizeAreaName(v.pharmacyName));
      getDayBucket(rep.userId, v.visitDate.getDate()).pharmacyVisitCount++;
    }

    const result = reps.map(r => {
      const bag = perRep.get(r.userId);
      const areas = [...bag.areas.values()]
        .map(a => ({
          areaName: a.areaName,
          totalDoctors: a.totalDoctors,
          visitedDoctors: a.visitedDocKeys.size,
          doctorVisitCount: a.doctorVisitCount,
          totalPharmacies: a.totalPharmacies,
          pharmacyVisitCount: a.pharmacyVisitCount,
          visitedPharmacies: a.visitedPharmKeys.size,
          lastVisitAt: a.lastVisitAt ? a.lastVisitAt.toISOString().slice(0, 10) : null,
        }))
        .sort((x, y) => (y.doctorVisitCount + y.pharmacyVisitCount) - (x.doctorVisitCount + x.pharmacyVisitCount));
      // 1..31 دائماً (حتى الأيام بلا أي زيارة) — عرض تقويمي كامل للشهر لا قائمة
      // بالأيام النشطة فقط.
      const days = Array.from({ length: 31 }, (_, i) => {
        const d = bag.days.get(i + 1);
        return { day: i + 1, doctorVisitCount: d?.doctorVisitCount ?? 0, pharmacyVisitCount: d?.pharmacyVisitCount ?? 0 };
      });

      const totalDoctors       = areas.reduce((s, a) => s + a.totalDoctors, 0);
      const visitedDoctors     = areas.reduce((s, a) => s + a.visitedDoctors, 0);
      const doctorVisitCount   = areas.reduce((s, a) => s + a.doctorVisitCount, 0);
      const totalPharmacies    = areas.reduce((s, a) => s + a.totalPharmacies, 0);
      const pharmacyVisitCount = areas.reduce((s, a) => s + a.pharmacyVisitCount, 0);
      const visitedPharmacies  = areas.reduce((s, a) => s + a.visitedPharmacies, 0);
      const expectedDoctorVisits = expectedDoctorVisitsFor(r.repId);
      const coveragePct = Math.round((doctorVisitCount / expectedDoctorVisits) * 100);
      // أيام فيها زيارة واحدة على الأقل (أي نوع) — مقام «الأيام الصفرية».
      const activeDays = days.filter(d => (d.doctorVisitCount + d.pharmacyVisitCount) > 0).length;

      // تغطية «ملخص زيارات كل المندوبين» بقسمين بأهداف شهرية ثابتة طلبها
      // المستخدم: 140 كول أطباء و200 زيارة صيدليات. coveragePct القديم باقٍ
      // كما هو لمن يستهلكه (صفحة المتابعة).
      const DOCTOR_MONTHLY_TARGET = 140, PHARMACY_MONTHLY_TARGET = 200;
      const doctorCoveragePct   = Math.round((doctorVisitCount / DOCTOR_MONTHLY_TARGET) * 100);
      const pharmacyCoveragePct = Math.round((pharmacyVisitCount / PHARMACY_MONTHLY_TARGET) * 100);
      // اسم المحافظة للعرض: عضو فريق محافظة → محافظاته، وإلا بغداد.
      const provinceName = (r.provinces ?? []).length
        ? r.provinces.map(p => p.name).join('، ')
        : (r.isProvinceMember ? null : 'بغداد');

      return {
        userId: r.userId, name: r.name, company: r.company,
        provinceName,
        doctorTarget: DOCTOR_MONTHLY_TARGET, pharmacyTarget: PHARMACY_MONTHLY_TARGET,
        doctorCoveragePct, pharmacyCoveragePct,
        repId: r.repId ?? null,
        totalDoctors, visitedDoctors, doctorVisitCount,
        totalPharmacies, pharmacyVisitCount, visitedPharmacies,
        coveragePct, expectedDoctorVisits, activeDays,
        otherProvinceDoctorVisits: countByArea(r.foreignDoctor), otherProvincePharmacyVisits: countByArea(r.foreignPharmacy),
        areas, days,
      };
    }).sort((a, b) => (b.doctorVisitCount + b.pharmacyVisitCount) - (a.doctorVisitCount + a.pharmacyVisitCount));

    return { reps: result, companies };
}

// ── GET /api/doctors/all-reps-visits-summary — المعالج الرقيق ───────────────
export async function allRepsVisitsSummary(req, res, next) {
  try {
    if (isFieldRole(req.user.role)) return res.status(403).json({ message: 'هذه الخانة متاحة للمدراء فقط' });

    const companyIds = String(req.query.companyIds ?? '').split(',').map(x => parseInt(x)).filter(n => Number.isFinite(n));
    const followup = await loadFollowupForViewer(req.user.id);
    const data = await computeRepsVisitsSummary(req.user, {
      month: req.query.month ?? null,
      year:  req.query.year  ?? null,
      companyIds,
      followup,
      ...provinceOptsOf(req),
    });
    res.json({ ...data, standards: followup?.standards ?? null });
  } catch (e) { next(e); }
}

/**
 * معايير المتابعة المطبَّقة على فريق هذا المشاهد + استثناءات مندوبيه.
 * يُستدعى مرة واحدة لكل طلب لا لكل مندوب.
 */
export async function loadFollowupForViewer(viewerUserId) {
  const ownerUserId = await resolveDocOwnerUserId(viewerUserId);
  const [standards, overrides] = await Promise.all([
    getStandards(ownerUserId),
    listOverrides(ownerUserId),
  ]);
  return {
    ownerUserId,
    standards,
    overridesByRepId: new Map(overrides.map(o => [o.scientificRepId, o])),
  };
}

export async function pharmacyNameSuggestions(req, res, next) {
  try {
    const ownerUserId = await resolveDocOwnerUserId(req.user.id);
    const q = String(req.query.q ?? '').trim().toLowerCase();
    const docs = await prisma.doctor.findMany({
      where: { userId: ownerUserId, pharmacyName: { not: null } },
      select: { pharmacyName: true },
      distinct: ['pharmacyName'],
      orderBy: { name: 'asc' },
      take: 100,
    });
    let names = docs.map(d => d.pharmacyName).filter(Boolean);
    if (q) names = names.filter(n => n.toLowerCase().includes(q));
    names.sort((a, b) => {
      const as = a.toLowerCase().startsWith(q), bs = b.toLowerCase().startsWith(q);
      if (as && !bs) return -1;
      if (!as && bs) return 1;
      return a.localeCompare(b);
    });
    res.json(names.slice(0, 10));
  } catch (e) { next(e); }
}

// ─── Wishlist (قائمة الطلبات) ──────────────────────────────

export async function getWishlist(req, res, next) {
  try {
    const userId = req.user.id;
    const items = await prisma.doctorWishlist.findMany({
      where: { userId },
      include: {
        doctor: { select: { id: true, name: true, specialty: true, pharmacyName: true, area: { select: { id: true, name: true } } } },
      },
      orderBy: { createdAt: 'asc' },
    });
    res.json(items.map(w => ({
      doctorId:    w.doctorId,
      doctorName:  w.doctor.name,
      specialty:   w.specialty ?? w.doctor.specialty,
      pharmacyName:w.pharmacyName ?? w.doctor.pharmacyName,
      areaName:    w.areaName ?? w.doctor.area?.name,
      itemName:    w.itemName,
      createdAt:   w.createdAt,
    })));
  } catch (e) { next(e); }
}

// GET /api/doctors/wishlist/teams — returns all reps (in same office or sub-assigned) who have wishlists
export async function getTeamWishlists(req, res, next) {
  try {
    const managerId = req.user.id;
    const role      = req.user.role;

    // Only use direct UserManagerAssignment — no fallback to all office users
    const assignments = await prisma.userManagerAssignment.findMany({
      where: { managerId },
      select: { userId: true },
    });
    let candidateIds = assignments.map(a => a.userId);

    // For admin with no assignments: show all users who have wishlists
    if (candidateIds.length === 0 && role === 'admin') {
      const allWithWish = await prisma.doctorWishlist.findMany({
        where: { userId: { not: managerId } },
        select: { userId: true },
        distinct: ['userId'],
      });
      candidateIds = allWithWish.map(w => w.userId);
    }

    if (candidateIds.length === 0) return res.json({ teams: [] });

    // Fetch wishlists grouped by userId
    const allWishes = await prisma.doctorWishlist.findMany({
      where: { userId: { in: candidateIds } },
      include: {
        doctor: { select: { id: true, name: true, specialty: true, pharmacyName: true, area: { select: { id: true, name: true } } } },
        user:   { select: { id: true, displayName: true, username: true } },
      },
      orderBy: { createdAt: 'asc' },
    });

    // Group by userId
    const byUser = new Map();
    for (const w of allWishes) {
      if (!byUser.has(w.userId)) {
        byUser.set(w.userId, { rep: { id: w.user.id, name: w.user.displayName || w.user.username }, wishlist: [] });
      }
      byUser.get(w.userId).wishlist.push({
        doctorId:    w.doctorId,
        doctorName:  w.doctor.name,
        specialty:   w.specialty ?? w.doctor.specialty,
        pharmacyName:w.pharmacyName ?? w.doctor.pharmacyName,
        areaName:    w.areaName ?? w.doctor.area?.name,
        itemName:    w.itemName,
        createdAt:   w.createdAt,
      });
    }

    // Also add users who are candidates but have empty wishlists (they show as 0 count)
    const usersWithData = new Set([...byUser.keys()]);
    const emptyUsers = candidateIds.filter(id => !usersWithData.has(id));
    if (emptyUsers.length > 0) {
      const emptyUserRecords = await prisma.user.findMany({
        where: { id: { in: emptyUsers } },
        select: { id: true, displayName: true, username: true },
      });
      for (const u of emptyUserRecords) {
        byUser.set(u.id, { rep: { id: u.id, name: u.displayName || u.username }, wishlist: [] });
      }
    }

    res.json({ teams: [...byUser.values()] });
  } catch (e) { next(e); }
}

export async function getRepWishlist(req, res, next) {
  try {
    const managerId = req.user.id;
    const role      = req.user.role;
    const repUserId = parseInt(req.params.repUserId);
    if (isNaN(repUserId)) return res.status(400).json({ error: 'repUserId غير صالح' });

    const ALLOWED = ['admin', 'manager', 'supervisor', 'team_leader', 'commercial_team_leader',
                     'company_manager', 'office_manager', 'office_employee'];
    if (!ALLOWED.includes(role)) {
      const assignment = await prisma.userManagerAssignment.findFirst({
        where: { managerId, userId: repUserId },
      });
      if (!assignment) return res.status(403).json({ error: 'غير مصرح' });
    }

    const items = await prisma.doctorWishlist.findMany({
      where: { userId: repUserId },
      include: {
        doctor: { select: { id: true, name: true, specialty: true, pharmacyName: true, area: { select: { id: true, name: true } } } },
        user:   { select: { id: true, displayName: true, username: true } },
      },
      orderBy: { createdAt: 'asc' },
    });

    const repUser = items[0]?.user ?? await prisma.user.findUnique({
      where: { id: repUserId },
      select: { id: true, displayName: true, username: true },
    });

    res.json({
      rep: repUser ? { id: repUser.id, name: repUser.displayName || repUser.username } : { id: repUserId, name: '—' },
      wishlist: items.map(w => ({
        doctorId:    w.doctorId,
        doctorName:  w.doctor.name,
        specialty:   w.specialty ?? w.doctor.specialty,
        pharmacyName:w.pharmacyName ?? w.doctor.pharmacyName,
        areaName:    w.areaName ?? w.doctor.area?.name,
        itemName:    w.itemName,
        createdAt:   w.createdAt,
      })),
    });
  } catch (e) { next(e); }
}

export async function upsertWishlist(req, res, next) {
  try {
    const userId = req.user.id;
    const { doctorId, itemName, specialty, pharmacyName, areaName } = req.body;
    if (!doctorId) return res.status(400).json({ error: 'doctorId مطلوب' });

    const docId = parseInt(doctorId);
    // Build update object — only include fields that were explicitly sent
    const updateData = { updatedAt: new Date() };
    if (itemName    !== undefined) updateData.itemName    = itemName    ?? null;
    if (specialty   !== undefined) updateData.specialty   = specialty   ?? null;
    if (pharmacyName !== undefined) updateData.pharmacyName = pharmacyName ?? null;
    if (areaName    !== undefined) updateData.areaName    = areaName    ?? null;

    const entry = await prisma.doctorWishlist.upsert({
      where:  { userId_doctorId: { userId, doctorId: docId } },
      create: { userId, doctorId: docId, itemName: itemName ?? null, specialty: specialty ?? null, pharmacyName: pharmacyName ?? null, areaName: areaName ?? null },
      update: updateData,
    });
    res.json({ ok: true, id: entry.id });
  } catch (e) {
    console.error('[upsertWishlist] FAILED userId=%s doctorId=%s err=%s', req.user?.id, req.body?.doctorId, e.message);
    next(e);
  }
}

// GET /api/doctors/wishlist/debug — diagnostic count
export async function debugWishlist(req, res, next) {
  try {
    const total = await prisma.doctorWishlist.count();
    const mine  = await prisma.doctorWishlist.count({ where: { userId: req.user.id } });
    res.json({ total, mine, userId: req.user.id });
  } catch (e) {
    console.error('[debugWishlist]', e.message);
    res.json({ error: e.message });
  }
}

// حذف من «قائمة الطلبات» — إن كان هذا الطبيب مربوطاً بسجل السيرفي الموحّد
// (MasterSurveyDoctor)، فكل حساب (مدير شركة/قائد فريق) لديه صفّ Doctor خاص به
// يُمرآة نفس ذلك الطبيب الحقيقي (راجع ensureDoctorRowsForScope في surveyDoctors.js)
// — فحذفه هنا يمسح كل الإدخالات المرتبطة بأي من تلك المرايا عبر كل الحسابات،
// لا حساب هذا المستخدم وحده. طبيب مخصَّص بلا رابط سيرفي (masterSurveyDoctorId=null)
// يبقى حذفه محصوراً بحساب المستخدم كما كان.
export async function removeWishlist(req, res, next) {
  try {
    const userId   = req.user.id;
    const doctorId = parseInt(req.params.doctorId);
    if (isNaN(doctorId)) return res.status(400).json({ error: 'doctorId غير صالح' });

    const doc = await prisma.doctor.findUnique({
      where: { id: doctorId },
      select: { masterSurveyDoctorId: true },
    });

    if (doc?.masterSurveyDoctorId) {
      const mirrors = await prisma.doctor.findMany({
        where: { masterSurveyDoctorId: doc.masterSurveyDoctorId },
        select: { id: true },
      });
      await prisma.doctorWishlist.deleteMany({ where: { doctorId: { in: mirrors.map(m => m.id) } } });
    } else {
      await prisma.doctorWishlist.deleteMany({ where: { userId, doctorId } });
    }
    res.json({ ok: true });
  } catch (e) { next(e); }
}
