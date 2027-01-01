/**
 * استيراد زيارات الأطباء والصيدليات بالجملة من ملف إكسل خارجي — بديل عن
 * تسجيلها يدوياً واحدة تلو الأخرى من داخل التطبيق.
 *
 * يدعم صيغتين للملف (تُكتشَف تلقائياً من ترويسات الأعمدة):
 *   • القالب البسيط (نموذجنا القابل للتحميل من داخل التطبيق) — أعمدة عربية
 *     صريحة (اسم المندوب/اسم الطبيب/الاختصاص...) → زيارات أطباء فقط.
 *   • تصدير CRM خارجي (task-to/client/client-category...) — ملف واحد يخلط
 *     زيارات أطباء وصيدليات معاً، يُميَّز بينها بعمود client-category؛ يُقسَّم
 *     هنا إلى قائمتين منفصلتين لأن DoctorVisit وPharmacyVisit نموذجان مختلفان
 *     تماماً (لا طبيب في زيارة الصيدلية، ولا "اختصاص" لها).
 *
 * تدفّق العمل على مرحلتين (مطابق لنمط ManualSalesModal):
 *   1) extractVisitsFromExcel — يقرأ الملف، يحاول مطابقة كل حقل تلقائياً، ويُعيد
 *      الصفوف (أطباء + صيدليات) للمراجعة — لا يُنشئ شيئاً.
 *   2) commitVisitsImport — يأخذ الصفوف بعد مراجعة المستخدم وتصحيحها، وينشئ
 *      صفوف Doctor الناقصة + DoctorVisit/PharmacyVisit فعلياً.
 *
 * مطابقة اسم المندوب تُعاد استعمالها من محرّك ميركاتو (classifyRepNamesForUser)
 * عمداً: نفس السؤال بالضبط ("هل هذا الاسم الحر هو المندوب فلان؟")، وأي رابط
 * يؤكّده المستخدم هنا يُطبَّق تلقائياً لاحقاً في ميركاتو أو أي استيراد آخر.
 */

import prisma from '../../lib/prisma.js';
import XLSX from 'xlsx';
import fs from 'fs';
import { normalizeAreaName, normalizeItemKey, loadResolutionContext, resolveItemNameSync } from '../../lib/itemResolver.js';
import { areSimilar, similarity } from '../../lib/fuzzyMatch.js';
import { resolveDocOwnerUserId } from './doctors.controller.js';
import { classifyRepNamesForUser, normalizeRepName, repNameScore, saveRepNameLinks, expandOwnerIdsByCompany } from '../scientific-reps/scientific-reps.service.js';
import { createSurveyDoctor, cleanDoctorName, doctorLinkKey, doctorMatchScore, DOCTOR_ASK_FLOOR, loadSurveyDoctorAliases, buildDoctorNameIndex } from '../../lib/surveyDoctors.js';
import { runFeedbackInferenceForImportFile } from './doctor-visit-feedback-ai.js';
import { saveItemLinks } from '../stock-ledger/stock-ledger.service.js';
import { loadDofiedIdIndex, dofiedIdKey } from '../../lib/externalRepIdentity.js';
import { recomputeVisitDuplicatesForReps, repIdsOfImport, visitDayKey, doctorNameKey, pharmacyVisitKey } from '../../lib/visitImportDedup.js';
import { resolveAreaByName } from '../../lib/areaResolver.js';
import { loadProvinceVisitContext, isProvinceVisitRow, markProvinceRows, prepareProvinceVisitRows } from '../../lib/provinceVisitSurvey.js';
import { BAGHDAD_PROVINCE } from '../../lib/pharmacyRep.js';
import { provinceIdsByMember } from '../../lib/provinceScope.js';
import { ensureLinkedRepId } from '../../lib/areaScope.js';
import { recordExternalRepNames, DOFIED } from '../../lib/externalRepNames.js';
import { linkVisitDofiedIds, pairsFromTaskRows } from '../../lib/marketerDofiedIds.js';

const ROLE_LABEL = {
  scientific_rep: 'مندوب', team_leader: 'تيم ليدر', commercial_rep: 'مندوب تجاري', company_manager: 'مدير شركة',
  product_manager: 'مدير منتج', office_manager: 'مدير مكتب', office_hr: 'موارد بشرية', office_employee: 'موظف مكتب',
  supervisor: 'مشرف', commercial_supervisor: 'مشرف تجاري', commercial_team_leader: 'تيم ليدر تجاري',
  admin: 'مدير', manager: 'مدير', user: 'مستخدم',
};

/**
 * كل مستخدمي مكتب الرافع (بلا المسؤول العام) — لقائمة مطابقة أسماء المندوبين، لا
 * المندوبين وحدهم: من يكتب زيارات في الـCRM قد يكون مديراً أو موظف مكتب. بلا مكتب ⇒
 * مستخدمو شركاته. لا يُنشئ أي سجل مندوب هنا — ensurePickerRepIds تفعل ذلك لمن يُختار فقط.
 */
async function loadOfficePickerUsers(user) {
  if (!user?.id) return [];
  const me = await prisma.user.findUnique({ where: { id: user.id }, select: { officeId: true } });
  let where;
  if (me?.officeId) where = { officeId: me.officeId };
  else {
    const companyIds = (await prisma.userCompanyAssignment.findMany({ where: { userId: user.id }, select: { companyId: true } })).map(c => c.companyId);
    if (!companyIds.length) return [];
    where = { companyAssignments: { some: { companyId: { in: companyIds } } } };
  }
  return prisma.user.findMany({
    where: { ...where, isActive: true },
    select: {
      id: true, displayName: true, username: true, role: true, linkedRepId: true,
      companyAssignments: { select: { isPrimary: true, company: { select: { name: true } } } },
    },
  });
}

/** يضمن سجل مندوب لمستخدمي المكتب المختارين (ضمن مكتب الرافع فقط) ⇒ {userId: repId}. */
export async function ensurePickerRepIds(userIds, user) {
  const allowed = new Set((await loadOfficePickerUsers(user)).map(u => u.id));
  const out = {};
  for (const id of [...new Set((userIds || []).map(Number))]) {
    if (!allowed.has(id)) continue;
    const repId = await ensureLinkedRepId(id);
    if (repId) out[id] = repId;
  }
  return out;
}

// ── تعيين نص الفيدباك الحر إلى قيم Enum الثابتة في DoctorVisit.feedback ──────
const FEEDBACK_RULES = [
  [/كتاب|writing/i,                         'writing'],
  [/مخزن|تخزين|متوفر|stock/i,                'stocked'],
  [/غير\s*مهتم|not[\s_]*interested/i,        'not_interested'],
  [/مهتم|interested/i,                       'interested'],
  [/غير\s*متوفر|unavailable/i,               'unavailable'],
];
function mapFeedback(raw) {
  const s = String(raw ?? '').trim();
  if (!s) return 'pending';
  for (const [re, val] of FEEDBACK_RULES) if (re.test(s)) return val;
  return 'pending';
}

const COL_KEYWORDS = {
  repName:   ['اسم المندوب', 'المندوب', 'rep name', 'sales rep', 'rep'],
  doctor:    ['اسم الطبيب', 'اسم الدكتور', 'الطبيب', 'الدكتور', 'doctor name', 'doctor'],
  specialty: ['الاختصاص', 'التخصص', 'اختصاص', 'تخصص', 'specialty', 'speciality'],
  area:      ['المنطقة', 'منطقة', 'المنطقه', 'منطقه', 'area', 'zone', 'region'],
  pharmacy:  ['اسم الصيدلية', 'الصيدلية', 'صيدلية', 'صيدليه', 'pharmacy'],
  item:      ['اسم الايتم', 'الايتم', 'ايتم', 'المادة', 'الماده', 'item', 'drug', 'product'],
  date:      ['تاريخ الزيارة', 'التاريخ', 'تاريخ', 'date'],
  feedback:  ['الفيدباك', 'فيدباك', 'نتيجة الزيارة', 'النتيجة', 'feedback', 'result'],
  notes:     ['الملاحظات', 'ملاحظات', 'ملاحظة', 'notes', 'note'],
  lat:       ['خط العرض', 'latitude', 'lat'],
  lng:       ['خط الطول', 'longitude', 'lng', 'long'],
  location:  ['الموقع', 'الإحداثيات', 'الاحداثيات', 'location', 'gps', 'coordinates'],
  correctGeo:['correct-geo', 'correct geo', 'geo-correct', 'صحة الموقع', 'تحقق الموقع'],
};

/** عمود "correct-geo" (yes/no) — هل سُجّلت الزيارة قريباً من موقع الطبيب فعلاً؟ قيمة غير معروفة/فارغة = null. */
function parseYesNo(v) {
  const s = String(v ?? '').trim().toLowerCase();
  if (!s) return null;
  if (['yes', 'true', '1', 'نعم', 'صحيح'].includes(s)) return true;
  if (['no', 'false', '0', 'لا', 'خطأ', 'خاطئ'].includes(s)) return false;
  return null;
}

function findCol(headers, keywords) {
  const lower = headers.map(h => String(h).trim().toLowerCase());
  for (const kw of keywords) {
    const k = kw.toLowerCase();
    let idx = lower.findIndex(h => h === k);
    if (idx === -1) idx = lower.findIndex(h => h.includes(k));
    if (idx !== -1) return headers[idx];
  }
  return null;
}

/** رقم إكسل التسلسلي للتاريخ → Date (المرجع 1899-12-30 = 25569 يوماً قبل عهد يونكس). */
function excelSerialToDate(n) {
  const d = new Date(Math.round((n - 25569) * 86400 * 1000));
  return isNaN(d.getTime()) ? null : d;
}

/**
 * حارس عقل: أي تاريخ خارج المدى الواقعي للزيارات يُرفَض بدل تمريره إلى قاعدة
 * البيانات. سبب وجوده: خلية إكسل مخزَّنة كـ«نص» تحمل الرقم التسلسلي (مثل
 * "46236") كان `new Date("46236")` يقرأها كـ«السنة 46236»، فيُنشأ تاريخ صالح
 * ظاهرياً لكن Prisma ترفضه لاحقاً برسالة
 * `Could not convert argument value … "+046236-01-01T00:00:00.000Z"` وتفشل كل
 * صفوف الملف. المدى 1990..2100 يغطي أي زيارة حقيقية بفارق أمان واسع.
 */
const MIN_VISIT_YEAR = 1990;
const MAX_VISIT_YEAR = 2100;
function inVisitRange(d) {
  if (!d || isNaN(d.getTime())) return null;
  const y = d.getFullYear();
  return (y >= MIN_VISIT_YEAR && y <= MAX_VISIT_YEAR) ? d : null;
}

/** يستخرج وقت اليوم (HH:MM[:SS] مع AM/PM اختياري) من ذيل النص الواقع بعد جزء
 *  التاريخ — ملفات CRM تكتب التاريخ والوقت معاً في خلية واحدة نصية
 *  ("19/08/2026 11:19 PM")، وبدون هذا الاستخراج كانت كل الزيارات المستورَدة
 *  تُحفظ عند منتصف الليل (00:00) فتظهر شاشة "الرئيسية" وقتاً واحداً موحَّداً
 *  (03:00 صباحاً بتوقيت العراق UTC+3) لكل زيارة بصرف النظر عن وقتها الحقيقي. */
const TIME_TAIL_RE = /(\d{1,2}):(\d{2})(?::(\d{2}))?\s*(AM|PM|am|pm)?/;
function extractTimeTail(tail) {
  const m = String(tail ?? '').match(TIME_TAIL_RE);
  if (!m) return null;
  let h = Number(m[1]);
  const min = Number(m[2]);
  const sec = m[3] ? Number(m[3]) : 0;
  const ap = m[4]?.toLowerCase();
  if (ap === 'pm' && h < 12) h += 12;
  if (ap === 'am' && h === 12) h = 0;
  if (h > 23 || min > 59 || sec > 59) return null;
  return { h, min, sec };
}

function parseVisitDate(v) {
  if (!v && v !== 0) return null;
  if (v instanceof Date) return inVisitRange(v);
  if (typeof v === 'number') return inVisitRange(excelSerialToDate(v)); // رقم إكسل تسلسلي (يحفظ الوقت ضمن الكسر العشري تلقائياً)
  const s = String(v).trim();
  if (!s) return null;
  // نص يحتوي رقماً فقط = خلية تاريخ مخزَّنة كنص في إكسل → رقم تسلسلي لا «سنة».
  if (/^\d+(\.\d+)?$/.test(s)) {
    const n = Number(s);
    if (n >= 20000 && n <= 80000) return inVisitRange(excelSerialToDate(n)); // مدى تواريخ معقول (1954..2119)
    return null;
  }
  const dmy = s.match(/^(\d{1,2})[\/\-.](\d{1,2})[\/\-.](\d{4})/);
  if (dmy) {
    const d = new Date(+dmy[3], +dmy[2] - 1, +dmy[1]);
    const tail = extractTimeTail(s.slice(dmy[0].length));
    if (tail) d.setHours(tail.h, tail.min, tail.sec, 0);
    if (!isNaN(d.getTime())) return inVisitRange(d);
  }
  const ymd = s.match(/^(\d{4})[\/\-.](\d{1,2})[\/\-.](\d{1,2})/);
  if (ymd) {
    const d = new Date(+ymd[1], +ymd[2] - 1, +ymd[3]);
    const tail = extractTimeTail(s.slice(ymd[0].length));
    if (tail) d.setHours(tail.h, tail.min, tail.sec, 0);
    if (!isNaN(d.getTime())) return inVisitRange(d);
  }
  const generic = new Date(s);
  return inVisitRange(generic);
}

/** Date → "YYYY-MM-DD" بالتوقيت المحلي — toISOString يزيح التاريخ يوماً كاملاً للخلف
 *  عند منتصف الليل المحلي في التوقيت العراقي (UTC+3)، فيظهر تاريخ الزيارة خاطئاً. */
function toDateInput(d) {
  if (!d || isNaN(d.getTime())) return '';
  const p2 = n => String(n).padStart(2, '0');
  return d.getFullYear() + '-' + p2(d.getMonth() + 1) + '-' + p2(d.getDate());
}

/** Date → "HH:MM" محلي — الوقت المستخرج فعلياً من الملف (راجع extractTimeTail)،
 *  يُحفَظ منفصلاً عن date لأنه يُطبَّق لاحقاً على تاريخ قد يُعدِّله المستخدم يدوياً
 *  في شبكة المراجعة (حقل date نوعه HTML date input، لا يحمل وقتاً). */
function toTimeInput(d) {
  if (!d || isNaN(d.getTime())) return '';
  const p2 = n => String(n).padStart(2, '0');
  return p2(d.getHours()) + ':' + p2(d.getMinutes());
}

/** يطبّق وقت الصف (r.time، "HH:MM" مستخرَج وقت التحليل) على تاريخ الحفظ —
 *  date في شبكة المراجعة حقل HTML date بلا وقت، فحتى لو عدّله المستخدم يدوياً
 *  يبقى الوقت الأصلي المستخرَج من الملف محفوظاً بدل أن يسقط إلى منتصف الليل. */
function applyRowTime(dateVal, r) {
  if (dateVal && /^\d{1,2}:\d{2}$/.test(r?.time || '')) {
    const [hh, mm] = r.time.split(':').map(Number);
    dateVal.setHours(hh, mm, 0, 0);
  }
  return dateVal;
}

function parseLocation(row, colMap) {
  let lat = colMap.lat ? Number(row[colMap.lat]) : NaN;
  let lng = colMap.lng ? Number(row[colMap.lng]) : NaN;
  if ((!Number.isFinite(lat) || !Number.isFinite(lng)) && colMap.location) {
    const raw = String(row[colMap.location] ?? '').trim();
    const m = raw.match(/(-?\d+(?:\.\d+)?)\s*[,،]\s*(-?\d+(?:\.\d+)?)/);
    if (m) { lat = Number(m[1]); lng = Number(m[2]); }
  }
  return { lat: Number.isFinite(lat) ? lat : null, lng: Number.isFinite(lng) ? lng : null };
}

/**
 * يطابق نص منطقة حر — وقد يكون وصفاً مركّباً من ملف CRM خارجي («العيادة
 * الثانية - حي الجهاد»، «العيادة الثالثة - الطارمية») لا اسم منطقة صافياً —
 * مقابل قائمة المناطق الموجودة فعلاً، بنفس محرك التشابه المستخدم لكتالوج
 * الايتمات/الشركات (areSimilar) بدل الاحتواء النصي الساذج في findByName.
 * بدونه كان أي وصف يتضمّن اسم منطقة موجودة أصلاً (برقم عيادة أو تفصيل إضافي
 * قبله أو بعده) يُنشئ منطقة جديدة مكرَّرة بالنص الكامل بدل أن يُنسب لمنطقته
 * الحقيقية الموجودة أصلاً.
 *
 * نفس تصنيف resolveItemName/resolveCompanyName تماماً:
 *   exact  → تطابق تام بعد التطبيع → منطقة واحدة بلا شك
 *   high   → مرشّح ضبابي وحيد لا لبس فيه → يُعتمد تلقائياً
 *   medium → أكثر من مرشّح (مثل «حي الجامعة + الحارثية» يطابق منطقتين حقيقيتين
 *            معاً دفعة واحدة) → التباس حقيقي لا يجوز تخمينه اعتباطاً
 *   none   → لا مرشّح على الإطلاق → منطقة جديدة فعلاً
 */
// normalizeAreaName سلسلة regex — كانت تُستدعى لكل منطقة × كل صف (آلاف × آلاف)
// في الاستخراج والمطابقة. دالة نقية، فتُحفظ نتيجتها؛ السقف يمنع تضخّم الذاكرة.
const areaNormCache = new Map();
function normAreaCached(s) {
  const k = String(s ?? '');
  let v = areaNormCache.get(k);
  if (v === undefined) {
    if (areaNormCache.size > 50000) areaNormCache.clear();
    v = normalizeAreaName(k);
    areaNormCache.set(k, v);
  }
  return v;
}

// نتيجة resolveArea لكل نص منطقة ضمن نفس قائمة المناطق — ملف CRM يكرّر نفس
// العنوان في مئات الصفوف، ومسار التشابه الاحتياطي (ليفنشتاين على كل المناطق) مكلف.
// الحفظ يُضيف مناطق جديدة إلى allAreas أثناء العمل (resolveCommitAreaId) — فيُفرَّغ
// الكاش كلما تغيّر طولها كي لا تبقى نتيجة «بلا مرشّح» قديمة لمنطقة أُنشئت للتو.
const resolveAreaCache = new WeakMap(); // allAreas → { len, map: Map(rawName → نتيجة) }

function resolveArea(rawName, allAreas) {
  const name = String(rawName ?? '').trim();
  const empty = { area: null, confidence: 'none', suggestions: [] };
  if (!name) return empty;
  let memo = resolveAreaCache.get(allAreas);
  if (!memo || memo.len !== allAreas.length) {
    memo = { len: allAreas.length, map: new Map() };
    resolveAreaCache.set(allAreas, memo);
  }
  if (memo.map.has(name)) return memo.map.get(name);
  const res = resolveAreaUncached(name, allAreas);
  memo.map.set(name, res);
  return res;
}

function resolveAreaUncached(name, allAreas) {
  const empty = { area: null, confidence: 'none', suggestions: [] };
  const norm = normAreaCached(name);
  const exact = allAreas.find(a => normAreaCached(a.name) === norm);
  if (exact) return { area: exact, confidence: 'exact', suggestions: [exact] };

  // احتواء بحدود كلمات كاملة بعد التطبيع العربي (لا حرفياً بالمسافة البادئة/
  // اللاحقة فقط) — يلتقط نصاً وصفياً يتضمّن اسم منطقة موجودة أصلاً ككلمة/كلمات
  // كاملة («العيادة الثانية - حي الجهاد» يحوي «حي الجهاد» → «جهاد» بعد التطبيع)
  // بلا اللجوء لتشابه ليفنشتاين الحرفي العام، الذي جُرِّب هنا فعلياً وتبيَّن أنه
  // يخلط بين منطقتين قصيرتين متقاربتي التهجئة لكن مختلفتين فعلاً («الطارمية» ↔
  // «الحارثية» بفارق حرفين فقط) فيُصنَّفان خطأً كمرشَّحَين متزاحمَين معاً.
  const wrapped = ` ${norm} `;
  const contained = allAreas
    .filter(a => {
      const t = normAreaCached(a.name);
      return t.length > 2 && wrapped.includes(` ${t} `);
    })
    .map(a => ({ ...a, sim: similarity(norm, normAreaCached(a.name)) }))
    .sort((a, b) => b.sim - a.sim);
  if (contained.length === 1) return { area: contained[0], confidence: 'high', suggestions: contained };
  if (contained.length > 1)  return { area: null, confidence: 'medium', suggestions: contained };

  // لا احتواء بكلمة كاملة إطلاقاً — آخر محاولة عبر محرّك التشابه العام (نفس
  // المستعمل للايتمات/الشركات). لوحظ إنتاجياً أنه يُخطئ تحديداً في أسماء مناطق
  // عراقية قصيرة متشابهة الحروف لكنها أماكن مختلفة فعلاً — ليس فقط «الطارمية»↔
  // «الحارثية» (المذكور أصلاً أعلاه) بل أيضاً «الدولي»↔«الدولعي» (فرق حرف ع واحد،
  // تشابه 0.86 يتجاوز عتبات areSimilar الافتراضية المصمَّمة لأسماء أدوية/شركات
  // أطول) — أُلحق «مستشفى الدولي» خطأً بمنطقة «الدولعي» الموجودة فعلاً فظهر طبيب
  // بمنطقة خاطئة كلياً. تعديل عتبات areSimilar المشتركة (fuzzyMatch.js) يمسّ
  // مطابقة الايتمات/الشركات أيضاً فهو محفوف بالمخاطر؛ الأسلم هنا تحديداً هو عدم
  // اعتماد أي مرشّح تلقائياً مهما قلّ عددهم — يُعرض للمستخدم دائماً (medium) بدل
  // "high"، فلا يُدمَج اسمان مختلفان فعلاً بصمت مهما بدا تشابههما عالياً.
  const fuzzy = allAreas
    .filter(a => areSimilar(name, a.name))
    .map(a => ({ ...a, sim: similarity(norm, normAreaCached(a.name)) }))
    .sort((a, b) => b.sim - a.sim);
  if (fuzzy.length === 0) return empty;
  return { area: null, confidence: 'medium', suggestions: fuzzy };
}

/**
 * يحسم areaId لنص منطقة عند الحفظ الفعلي: تطابق تام أولاً (خريطة سريعة)، ثم
 * نفس مطابقة resolveArea الضبابية قبل اللجوء لإنشاء منطقة جديدة — تحسّباً
 * لتعديل يدوي في شبكة المراجعة لم يمرّ بمطابقة الاستخراج (onChange يصفّر
 * areaId عند أي تعديل نصي). التباس حقيقي (أكثر من مرشّح، كنص يجمع منطقتين)
 * لا يُخمَّن ولا يُنشئ منطقة مكرَّرة: الصف يُحفظ بلا منطقة محسومة، ويُصحَّح
 * يدوياً لاحقاً بدل ربطه بمنطقة خاطئة أو تكرار واحدة موجودة أصلاً.
 */
// كتالوج مطابقة الزيارات: المناطق المعتمدة فقط — المعلَّمة للمراجعة منها أسماء صيدليات
// وعناوين أُنشئت قديماً من ملفات الزيارات نفسها، فلا تُغذّى بزيارات جديدة.
const APPROVED_AREA_WHERE = { needsReview: false, NOT: { name: 'غير محدد' } };

async function resolveCommitAreaId(areaName, { allAreas, areaByNorm, linkedAreaIds, ownerUserId }) {
  if (!areaName) return { areaId: null, ambiguous: false };
  const norm = normalizeAreaName(areaName);
  let found = areaByNorm.get(norm);
  let ambiguous = false;
  if (!found) {
    const resolved = resolveArea(areaName, allAreas);
    if (resolved.confidence === 'medium') {
      ambiguous = true;
    } else if (resolved.area) {
      found = resolved.area;
    } else {
      // كتالوج مشترك مثل الايتمات/الشركات — تُنشأ بلا مالك (userId: null)
      // بدل صف خاص بهذا الحساب، فلا تتكرر إن ذكرها حساب آخر لاحقاً.
      // عبر المحرك الموحّد: اسم دُمج سابقاً (AreaAlias) يُربط بالمنطقة الباقية
      // بدل إعادة إنشائه؛ والجديد فعلاً يُعلَّم needsReview.
      // 2026-12-21 (طلب المستخدم): لا منطقة جديدة من ملفات الزيارات. تطابق مع منطقة
      // معتمدة أو اسم مدمج (AreaAlias) فقط؛ وإلا يُحفظ الصف بلا منطقة مع نصّه الخام
      // فيظهر في «المناطق العامة» (server/lib/generalAreas.js) حتى يحدّده المدير.
      const hit = (await resolveAreaByName(areaName, { create: false }))?.area ?? null;
      found = hit && !hit.needsReview ? hit : null;
      if (found && !allAreas.some(a => a.id === found.id)) allAreas.push(found);
    }
    if (found) areaByNorm.set(normalizeAreaName(found.name), found);
  }
  if (!found) return { areaId: null, ambiguous };
  const areaId = found.id;
  if (!linkedAreaIds.has(areaId)) {
    await prisma.userAreaAssignment.createMany({ data: [{ userId: ownerUserId, areaId }], skipDuplicates: true });
    linkedAreaIds.add(areaId);
  }
  return { areaId, ambiguous };
}

// ════════════════════════════════════════════════════════════════════════════
// صيغة تصدير CRM خارجي (task-to/client/client-category…)
// ════════════════════════════════════════════════════════════════════════════

// توقيع الصيغة: هذه الأعمدة الثلاثة معاً لا تظهر في القالب البسيط إطلاقاً.
const CRM_SIGNATURE = ['task-to', 'client', 'client-category'];
function detectCrmFormat(headers) {
  const lower = headers.map(h => String(h).trim().toLowerCase());
  return CRM_SIGNATURE.every(c => lower.includes(c));
}

// تصدير «Reports» من دوفايد (reports_export_*.xlsx): نفس بيانات تصدير المهام بعناوين
// أخرى، وسطر لكل منتج بدل سطر لكل مهمة. عمود الأصل ← اسمه في صيغة المهام:
const REPORTS_SIGNATURE = ['task_id', 'rep_name', 'client', 'client_cat'];
const REPORTS_COLUMNS = {
  task_id: 'id', rep_name: 'task-to', rep_id: 'rep-id', client: 'client', client_cat: 'client-category',
  client_subcat: 'client-subcategory', client_address: 'client-address', client_city: 'client-city',
  associated_client: 'associated-client', status: 'status', created: 'created', general_notes: 'note',
};

/**
 * يحوّل صفوف تصدير Reports إلى صيغة المهام كي تمرّ بنفس المسار كاملاً: تُجمع أسطر
 * المهمة الواحدة (منتج لكل سطر) في صف واحد، ومنتجاتها تُبنى كعمود report-details.
 * صيغة أخرى → null.
 */
export function reportsExportToTaskRows(rows) {
  if (!rows?.length) return null;
  const byLower = new Map(Object.keys(rows[0]).map(h => [h.trim().toLowerCase(), h]));
  if (!REPORTS_SIGNATURE.every(c => byLower.has(c))) return null;
  const get = (row, c) => (byLower.has(c) ? row[byLower.get(c)] : '');
  const text = (row, c) => String(get(row, c) ?? '').replace(/\s+/g, ' ').trim();

  const byTask = new Map();
  rows.forEach((row, i) => {
    const key = text(row, 'task_id') || `row-${i}`;
    let out = byTask.get(key);
    if (!out) {
      out = { 'report-details': '' };
      for (const [from, to] of Object.entries(REPORTS_COLUMNS)) if (byLower.has(from)) out[to] = get(row, from);
      byTask.set(key, out);
    }
    const product = text(row, 'product_name');
    if (!product) return;
    const outcome = text(row, 'outcome');
    const block = `*** ${text(row, 'reason') || 'Report'} ***\n${product}${outcome ? `\n(${outcome})` : ''}`;
    out['report-details'] += (out['report-details'] ? '\n\n' : '') + block;
  });
  return [...byTask.values()];
}

/**
 * بعض أعمدة CRM تخلط الاسم بمعلومات إضافية بفاصل ("الاسم - المدينة" أو
 * "الاسم / الشركة / المنطقة") — نأخذ المقطع الأول فقط قبل أول فاصل.
 */
function leadingSegment(v) {
  const s = String(v ?? '').trim();
  if (!s) return '';
  const m = s.match(/^(.+?)\s*[/\-–]\s*\S.*$/);
  return m ? m[1].trim() : s;
}

const PHARMACY_NAME_RE = /^(صيدلية|صيدليه|ص[.\s])/;
const DOCTOR_NAME_RE   = /(دكتور|عيادة|د\.)/;
// عميل «مذخر/مخزن» في ملفات CRM هو طلبية توزيع بالجملة لا زيارة طبيب ولا
// صيدلية — لا يطابق PHARMACY_NAME_RE ولا DOCTOR_NAME_RE فيقع افتراضياً في فئة
// «طبيب» (السطر أدناه)، وعنوانه الحر عادة اسم مدينة عام («baghdad») لا حي حقيقي
// فيفشل resolveArea لكل صفوفه بنفس النص فتُنشأ منطقة واحدة وهمية بذلك الاسم
// تُجمَّع فيها كل زيارات المذاخر معاً. يُستبعَد هنا كلياً بدل استيراده كطبيب مزيَّف.
const WAREHOUSE_NAME_RE = /^\s*(مذخر|مخزن)/;

// cleanDoctorName منقولة إلى server/lib/surveyDoctors.js (مشتركة مع استيراد
// أطباء السيرفي) — مستوردة أعلى الملف.

// ════════════════════════════════════════════════════════════════════════════
// تحليل حقل note في صيغة CRM — منه نستخرج الايتم المستهدف + ملاحظات الزيارة
// ════════════════════════════════════════════════════════════════════════════
/*
 * الحقل ليس ملاحظة واحدة، بل سلسلة تعليقات متلاحقة يفصل بينها «***»، كل تعليق:
 *     *** <الكاتب: مندوب / منطقة / شركة> *** <النص>(dd/mm/yyyy hh:mm AM/PM)
 * ويلصق الـCRM بذيل النص تغييرات حالته بلا أي فاصل:
 *     …كول بخصوص pantactiveStatus: Pending -> CompletedClient: Unset -> عيادة…
 *
 * وللنصوص شكلان مختلفان تماماً:
 *   • «سطر خطة» مفصول بـ \  آخرُ مقطع فيه هو الايتم المستهدف:
 *       د. ضياء الراوي \ medicine \ كنز الجامعة \ ص. حي الجامعة \ pantactive(10/05/2026 07:45 PM)
 *     (وقد يخلو من الايتم فينتهي باسم صيدلية/منطقة — لذلك يُشترط أن يكون المقطع
 *      الأخير لاتينياً: أسماء المواد في هذه الملفات تُكتب بالإنجليزية دائماً،
 *      بينما الأطباء/الصيدليات/المناطق بالعربية.)
 *   • تعليق حرّ يكتبه المندوب: «كول بخصوص pantactive,uricodrop» أو
 *     «تم زيارة الدكتور عاصم الشمري من اجل مادة airtide» → هذه هي الملاحظات،
 *     والايتم فيها يلي كلمة «مادة/بخصوص».
 *
 * فنُخرج ثلاثة أشياء: الايتم (يُطابَق بكتالوج الحساب متى أمكن)، والملاحظات
 * الحرّة منظّفة من الكاتب والتوقيت وتغييرات الحالة، وتوقيتاً احتياطياً يُستعمل
 * تاريخاً للزيارة حين يغيب عمود created أو يتعذّر قراءته.
 */

const NOTE_TS_RE      = /\(\s*(\d{1,2}\/\d{1,2}\/\d{4}[^)]*)\)/g;         // (19/08/2026 11:19 PM)
// ذيل يولّده CRM آلياً خلف نص الكاتب الحر (راجع buildNotesFromTaskNotes لأمثلة
// فعلية: "Status: Pending -> Completed Client: ... Schedule date: ... Class: ...").
const NOTE_META_RE    = /(?:associated\s+client|client|status|assigned\s*to|type|schedule\s*date|class)\s*:/i;
const NOTE_ITEM_KW_RE = /(?:من\s*اجل\s*مادة|بخصوص\s*مادة|مادة\s*ال|مادة|بخصوص)\s*(?:ال\s*)?([A-Za-z][A-Za-z0-9.\- ]{1,40})/i;

/** مقطع «الكاتب» بين نجمتين: «محمود بلال / الكرخ / فارماكتف» — يُطرح من الملاحظات. */
function isNoteAuthorSegment(seg, atAuthorPosition = false) {
  const slashes = (seg.match(/\//g) || []).length;
  // الشكل المعتاد ثلاثة مقاطع (مندوب/منطقة/شركة). حين يقع المقطع في موضع
  // الكاتب أصلاً (مواضع زوجية في سلسلة *** المتناوبة) نكتفي بشرطة واحدة،
  // فبعض التصديرات تكتب مقطعين فقط.
  return seg.length <= 80
    && slashes >= (atAuthorPosition ? 1 : 2)
    && !/[\\()]/.test(seg)
    && !NOTE_META_RE.test(seg)
    && !/\d{1,2}\/\d{1,2}\/\d{4}/.test(seg)
    && !PLAN_LINE_START_RE.test(seg); // سطر خطة بفواصل / وبلا توقيت ليس كاتباً
}

/** يقصّ ذيل بيانات CRM الملصوق بلا فاصل (Status:/Client:/Associated client:). */
function stripNoteMeta(text) {
  const m = text.match(NOTE_META_RE);
  return (m ? text.slice(0, m.index) : text).trim();
}

const normItemText = s => String(s ?? '').toLowerCase().replace(/\s+/g, ' ').trim();
const EMPTY_ITEM_CTX = { catalog: [], catalogById: new Map(), aliasMap: new Map() };
/** اسم لاتيني = اسم مادة؛ العربي هنا يعني طبيباً/صيدلية/منطقة لا ايتم.
 *  يُشترط 3 أحرف لاتينية متتالية حتى لا يُلتقط مثل "5ml" أو "C" كايتم. */
const looksLikeItemToken = s => /[A-Za-z]{3,}/.test(s) && !/[؀-ۿ]/.test(s);

// «سطر خطة»: بيانات توجيه الزيارة (طبيب \ اختصاص \ صيدلية \ ايتم) لا ملاحظة.
// الفاصل ليس دائماً \ — بعض الصفوف تستعمل / (شوهد في صف «د. باسم نوري / …»)،
// فنقبل الفاصلَين معاً، مع اشتراط أن يبدأ السطر بلقب طبيب/صيدلية حتى لا يُبتلع
// تعليق حرّ يصادف احتواؤه على شرطة مائلة.
const PLAN_LINE_START_RE = /^\s*(?:د\.|دكتور|الدكتور|عيادة|ص\.|صيدلية|صيدليه)\s*/;
const PHARMACY_SEG_RE    = /^\s*(?:ص\.|صيدلية|صيدليه)/;
// بعض كتّاب الملاحظات يكتبون نفس سطر الخطة بشرطة عادية محاطة بمسافات بدل \ أو /
// («... - المحمودية - اسراء عبد الامير - Toprimide(...)») — نقبلها كفاصل بديل،
// لكن بشرط مسافة على الجانبين (لا نقسم كلمة بشرطة داخلية بلا مسافة).
const DASH_SPLIT_RE = /\s-\s/;

function qualifiesAsPlanLine(parts, text, { minParts = 3 } = {}) {
  if (parts.length < minParts) return false;
  if (PLAN_LINE_START_RE.test(parts[0])) {
    // بدأ بلقب طبيب/صيدلية: نتأكّد أنه سطر توجيه فعلاً (ينتهي بايتم لاتيني أو
    // يتضمّن مقطع صيدلية) لا جملة حرّة تصادف أنها تبدأ بـ«الدكتور» وفيها فواصل.
    return looksLikeItemToken(parts[parts.length - 1]) || parts.some(p => PHARMACY_SEG_RE.test(p));
  }
  // لم يبدأ بلقب — الشرطة المائلة العكسية فاصل خاص بهذه السطور فوجود اثنتين يكفي
  // وحده؛ وإلا (شرطة عادية أو / فقط، أكثر شيوعاً في نثر عادي) نشترط انتهاءه
  // بايتم لاتيني أو مقطع صيدلية صريح، لا العدد وحده.
  if ((text.match(/\\/g) || []).length >= 2) return true;
  return looksLikeItemToken(parts[parts.length - 1]) || parts.some(p => PHARMACY_SEG_RE.test(p));
}

/**
 * يُجزّئ سطر خطة محتملاً بأول فاصل يُنتج تجزئة مؤهَّلة: \ أو / أولاً (نفس
 * السلوك القديم)، ثم "-" (فاصل أكثر شيوعاً في نثر عادي — نشترط 4 مقاطع فأكثر
 * بدل 3 كهامش أمان إضافي ضد ابتلاع جملة عادية فيها شرطات بالخطأ).
 * أو null إن لم يتأهّل أي منهما — يبقى النص تعليقاً حرّاً عادياً.
 */
function splitPlanLine(text) {
  const slashParts = text.split(/[\\/]/).map(s => s.trim()).filter(Boolean);
  if (qualifiesAsPlanLine(slashParts, text)) return slashParts;
  const dashParts = text.split(DASH_SPLIT_RE).map(s => s.trim()).filter(Boolean);
  if (qualifiesAsPlanLine(dashParts, text, { minParts: 4 })) return dashParts;
  return null;
}

/**
 * سياق مطابقة الايتمات لهذا الاستيراد — نفس محرّك توحيد هوية الايتمات المستعمل
 * في رفع المبيعات/الستوك (itemResolver): كتالوج شركات المستخدم (UserCompanyAssignment
 * للرافع ولمالك الأطباء معاً) + ايتمات المالك + قواعد التوحيد المحفوظة (ItemMergeRule).
 * كان الاستيراد يطابق ضد `Item.userId = المالك` فقط — ومدير المكتب/المندوب لا يملك
 * صفوف Item أصلاً (ايتماته هي كتالوج شركته)، فكانت القائمة فارغة عملياً وتُحفظ كل
 * الايتمات نصاً خاماً بتهجئة الملف («pantactive40»، «Pantactive 40»…) بدل الاسم
 * القانوني الواحد الذي تعتمده باقي الشاشات (تحليل الايتم، فلتر الايتم في الكولات).
 */
async function loadVisitItemCtx(user, ownerUserId) {
  const userIds = [...new Set([user?.id, ownerUserId].filter(Boolean))];
  const assigns = userIds.length
    ? await prisma.userCompanyAssignment.findMany({ where: { userId: { in: userIds } }, select: { companyId: true } })
    : [];
  const scientificCompanyIds = [...new Set(assigns.map(a => a.companyId).filter(Boolean))];
  const ctx = await loadResolutionContext({ scientificCompanyIds, userId: ownerUserId });
  // ايتمات الرافع نفسه (إن كان غير المالك) — احتياط للحسابات بلا شركة معيَّنة.
  if (user?.id && user.id !== ownerUserId) {
    const own = await prisma.item.findMany({ where: { userId: user.id, isTemp: false }, select: { id: true, name: true } });
    const seen = new Set(ctx.catalog.map(c => normalizeItemKey(c.name)));
    for (const it of own) {
      const k = normalizeItemKey(it.name);
      if (seen.has(k)) continue;
      seen.add(k);
      ctx.catalog.push(it);
      ctx.catalogById.set(it.id, it);
    }
  }
  return ctx;
}

/**
 * يتذكّر قرار المستخدم في شبكة المراجعة: نص ايتم خام من الملف (rawItemName) لم
 * يُطابَق تلقائياً، صحّحه المستخدم إلى ايتم من الكتالوج → قاعدة توحيد
 * (ItemMergeRule بنطاق شركة الايتم الهدف، عبر saveItemLinks نفسها المستعملة في
 * الستوك) فيُطابَق تلقائياً في أي ملف لاحق بلا سؤال. يُحفظ مرة واحدة لكل نص خام
 * في الاستيراد الواحد، ولا يُحفظ حين يطابق النص الخام الهدف أصلاً (saveItemLinks
 * تتجاهله) أو حين لم يُحسم ايتم.
 */
function itemLinkRememberer(user) {
  const done = new Set();
  return async (rawItemName, itemId) => {
    const raw = String(rawItemName ?? '').trim();
    if (!raw || !itemId) return;
    const key = normalizeItemKey(raw);
    if (!key || done.has(key)) return;
    done.add(key);
    await saveItemLinks(user?.id ?? null, [{ fromName: raw, toItemId: itemId }]).catch(() => {});
  };
}

// عائلات الشكل الصيدلاني — لحسم التباس مرشّحين بنفس الاسم التجاري يختلفان
// بالشكل فقط («Sycocetam syr» ↔ «SYCOCETAM SYRUP» لا «SYCOCETAM 500MG TAB»).
const ITEM_FORM_FAMILIES = [
  ['syr', 'syp', 'syrup'],
  ['tab', 'tabs', 'tablet', 'tablets'],
  ['cap', 'caps', 'capsule', 'capsules'],
  ['cream', 'crm'],
  ['drop', 'drops'],
  ['inj', 'injection', 'amp', 'amps', 'ampoule', 'vial', 'vials'],
  ['supp', 'suppository'],
  ['gel', 'jel'],
  ['sachet', 'sachets', 'sach'],
  ['spray'],
  ['susp', 'suspension'],
  ['oint', 'ointment'],
  ['lotion'],
  ['sol', 'soln', 'solution'],
];
function itemFormFamily(text) {
  const tokens = normItemText(text).split(/[^a-z]+/).filter(Boolean);
  return ITEM_FORM_FAMILIES.find(fam => tokens.some(tk => fam.includes(tk))) ?? null;
}
// خلية تجمع أكثر من ايتم («airtide , pantactive»، «a + b»، «a و b»)
const ITEM_LIST_SEP_RE = /\s*[,،+&]\s*|\s+و\s+|\s*\/\s*/;

/**
 * يربط نصاً واحداً بايتم قانوني من الكتالوج عبر سلّم ثقة itemResolver:
 *   alias/exact/high → ربط مباشر؛
 *   medium (أكثر من مرشّح) → المرشّح الوحيد الذي يشارك النص شكله الصيدلاني، وإلا
 *     أعلى مرشّح فقط إن كان شبه مطابق (≥ 0.85 — «pantactive 40» ↔ «pantactive 40mg»)،
 *     وإلا لا نخمّن بين مرشّحين متقاربين؛
 *   none → احتواء نصي كحلّ أخير (السلوك القديم: «... مادة pantactive 40mg» يحوي «pantactive»).
 */
function matchSingleItemText(ctx, t) {
  const r = resolveItemNameSync(t, ctx);
  if (r.canonicalItem && ['alias', 'exact', 'high'].includes(r.confidence)) return r.canonicalItem;
  if (r.confidence === 'medium') {
    const fam = itemFormFamily(t);
    const sameForm = fam ? r.suggestions.filter(s => itemFormFamily(s.name) === fam) : [];
    const pick = sameForm.length === 1 ? sameForm[0] : (r.suggestions[0]?.sim >= 0.85 ? r.suggestions[0] : null);
    if (pick) return ctx.catalogById.get(pick.id) ?? pick;
  }
  if (t.length < 3) return null; // نص قصير جداً يطابق كل شيء بالاحتواء — لا نخمّن
  return [...ctx.catalog]
    .filter(it => normItemText(it.name).length >= 3)
    .sort((a, b) => b.name.length - a.name.length)
    .find(it => t.includes(normItemText(it.name)) || normItemText(it.name).includes(t)) ?? null;
}

// نص الايتم يتكرّر في آلاف الصفوف وكل مطابقة غير محسومة تفرز الكتالوج كاملاً —
// تُحفظ النتيجة لكل سياق (ctx) ونص. السياق لا يتغيّر بعد تحميله في loadVisitItemCtx.
const itemMatchMemo = new WeakMap();
function memoByCtx(ctx, kind, text, compute) {
  if (!ctx || typeof ctx !== 'object') return compute();
  let m = itemMatchMemo.get(ctx);
  if (!m) { m = new Map(); itemMatchMemo.set(ctx, m); }
  const key = `${kind}|${text}`;
  if (m.has(key)) return m.get(key);
  const v = compute();
  m.set(key, v);
  return v;
}

function matchItemByText(ctx, text) {
  return memoByCtx(ctx, 'match', String(text ?? ''), () => matchItemByTextUncached(ctx, text));
}

function matchItemByTextUncached(ctx, text) {
  const t = normItemText(text);
  if (!t) return null;
  const direct = matchSingleItemText(ctx, t);
  if (direct) return direct;
  // نص يجمع أكثر من ايتم — DoctorVisit تحمل ايتماً واحداً: أول جزء يُطابَق يُعتمد.
  const parts = t.split(ITEM_LIST_SEP_RE).map(s => s.trim()).filter(s => s.length >= 3);
  if (parts.length > 1) {
    for (const p of parts) { const m = matchSingleItemText(ctx, p); if (m) return m; }
  }
  return null;
}

/** أول مقطع لاتيني ≥3 أحرف — تقريب "الاسم التجاري الجذري" بمعزل عن الجرعة/الشكل
 *  (يُلحقان عادة بعد اسم المادة: "pantactive 40mg tab"). */
const coreWord = text => normItemText(text).match(/[a-z]{3,}/)?.[0] ?? '';

/**
 * حين لا يُحسم ايتم تلقائياً (matchItemByText أعادت null) لكن يوجد مرشّح قريب
 * محتمل، يُعاد للمستخدم كـ"هل تقصد؟" في شبكة المراجعة بدل ترك الخانة بلا أي
 * اقتراح — يختاره بضغطة واحدة إن كان صحيحاً، أو يتجاهله ويكتب الاسم يدوياً.
 * سؤال صريح بدل تخمين صامت: لا يُربط تلقائياً مهما علت نسبة التشابه.
 *
 * مقارنة الاسم الجذري لا النص كاملاً: matchItemByText/resolveItemNameSync
 * يقارنان النص الخام كاملاً بالكتالوج (بما فيه الجرعة/الشكل)، فنص قصير كـ
 * "conivabn" يُقارَن بـ"Conviban 25mg 30tab" كاملاً فيبدو تشابهه منخفضاً رغم أن
 * الكلمة الجذرية وحدها قريبة جداً — لذلك لا تُستخدَم آلية areSimilar الصارمة
 * (مصمَّمة لقرار دمج تلقائي واثق) بل تشابه مباشر أخفّ على الجذر فقط، مع تعزيز
 * حين يكون أحدهما احتواءً للآخر بلا بادئة كاملة (كـ"drop" ضمن "uricodrop").
 */
function suggestItemMatch(ctx, text) {
  return memoByCtx(ctx, 'suggest', String(text ?? ''), () => suggestItemMatchUncached(ctx, text));
}

function suggestItemMatchUncached(ctx, text) {
  const core = coreWord(text);
  if (!core || core.length < 3) return null;
  let best = null, bestScore = 0;
  for (const it of ctx.catalog) {
    const c = coreWord(it.name);
    if (!c || c.length < 3) continue;
    const contained = c.includes(core) || core.includes(c);
    const score = contained ? Math.max(similarity(core, c), 0.75) : similarity(core, c);
    if (score > bestScore) { bestScore = score; best = it; }
  }
  return bestScore >= 0.6 ? best : null;
}

/** يبحث عن أي اسم ايتم من الكتالوج داخل نص الملاحظة كاملاً (الأطول أولاً). */
function scanNoteForCatalogItem(ctx, note) {
  const t = normItemText(note);
  if (!t) return null;
  return [...ctx.catalog]
    .filter(it => normItemText(it.name).length >= 3)
    .sort((a, b) => b.name.length - a.name.length)
    .find(it => t.includes(normItemText(it.name))) ?? null;
}

/**
 * يحلّل حقل note ويُعيد { itemName, itemId, notes, timestamp }.
 * لا يرمي أبداً: أي شكل غير متوقَّع يرجع بالملاحظة الخام كما هي (أسوأ حالة =
 * السلوك القديم بالضبط) بدل إسقاط بيانات الصف.
 */
function parseCrmNote(rawNote, itemCtx = EMPTY_ITEM_CTX) {
  const raw = String(rawNote ?? '').replace(/\r/g, ' ').trim();
  const empty = { itemName: '', itemId: null, rawItemName: '', itemSuggestion: null, pharmacyName: '', notes: raw, timestamp: '' };
  if (!raw) return { ...empty, notes: '' };

  const firstTs = raw.match(/\(\s*(\d{1,2}\/\d{1,2}\/\d{4}[^)]*)\)/);
  const timestamp = firstTs ? firstTs[1].trim() : '';

  const segments = raw.split(/\*{3,}/).map(s => s.trim()).filter(Boolean);
  // سلسلة «*** كاتب *** نص» متناوبة، فالمواضع الزوجية هي مواضع الكُتّاب حين
  // تبدأ الملاحظة بـ *** — تُستعمل لتخفيف شرط التعرّف على الكاتب لا لفرضه.
  const alternating = raw.trimStart().startsWith('***');
  const freeTexts = [];
  let planItem = '';
  let planPharmacy = ''; // مقطع صيدلية داخل سطر خطة (طبيب \ اختصاص \ صيدلية \ ايتم)

  for (const [idx, seg] of segments.entries()) {
    if (isNoteAuthorSegment(seg, alternating && idx % 2 === 0)) continue; // مقطع الكاتب
    const body = stripNoteMeta(seg).replace(NOTE_TS_RE, '').trim();
    if (!body) continue;
    const parts = splitPlanLine(body);
    if (parts) {                                            // سطر خطة لا ملاحظة
      const last = parts[parts.length - 1] ?? '';
      if (!planItem && looksLikeItemToken(last)) planItem = last;
      // اسم صيدلية الطبيب غالباً مذكور هنا («د. فلان \ اختصاص \ ص. الصيدلية \
      // ايتم») ولا يُستخرَج من أي عمود آخر في هذه الصيغة — يُستعمل لاحقاً فقط
      // حين يخلو سجل الطبيب في التطبيق/السيرفي من صيدلية أصلاً. نكتفي بالبادئة
      // الصريحة "ص./صيدلية": جُرِّب أخذ المقطع السابق للايتم مباشرة بلا بادئة
      // (تسمية شائعة بلا بادئة) لكن الموضع غير ثابت فعلياً بين الصفوف — بعض
      // الصفوف تُدرج مقطعاً إضافياً (تفصيل منطقة فرعية) بين الصيدلية والايتم
      // («... \ الصيدلية \ تفصيل_منطقة \ الايتم»)، فأنتج تخمينات خاطئة (أخذ
      // تفصيل المنطقة على أنه اسم الصيدلية). أأمن أن يُترك للمستخدم يدوياً
      // حين لا توجد بادئة قاطعة، بدل استنتاج قد يُحفظ خطأً في سجل الطبيب.
      if (!planPharmacy) {
        // مقطع بادئته "ص."/"صيدلية" لكن بلا اسم مخصّص بعدها («صيدلية» وحدها) ليس
        // اسم صيدلية فعلياً — نتجاهله بدل حفظ الكلمة العامة كأنها اسم.
        const ph = parts.find(p => PHARMACY_SEG_RE.test(p) && p.replace(PHARMACY_SEG_RE, '').trim().length > 0);
        if (ph) planPharmacy = ph;
      }
      continue;
    }
    freeTexts.push(body.replace(/\s{2,}/g, ' '));
  }

  // الايتم: هدف سطر الخطة أولاً (هو «الايتم المستهدف» صراحةً)، ثم ما يلي كلمة
  // «مادة/بخصوص» في التعليق الحر، ثم أي اسم ايتم من الكتالوج داخل النص كله.
  let itemText = planItem;
  if (!itemText) {
    for (const t of freeTexts) {
      const m = t.match(NOTE_ITEM_KW_RE);
      if (m && looksLikeItemToken(m[1])) { itemText = m[1].trim().replace(/[.,;]+$/, ''); break; }
    }
  }
  let item = itemText ? matchItemByText(itemCtx, itemText) : null;
  if (!item && !itemText) { item = scanNoteForCatalogItem(itemCtx, raw); if (item) itemText = item.name; }
  const itemSuggestion = (!item && itemText) ? suggestItemMatch(itemCtx, itemText) : null;

  const notes = freeTexts.join(' | ').trim();
  // صيغة غير متوقَّعة تماماً (بلا *** ولا نص مفهوم) → نُبقي الملاحظة الخام بدل ضياعها.
  if (!notes && !itemText && !raw.includes('***')) return empty;

  // rawItemName = النص كما ورد في الملف — يُحفظ كقاعدة توحيد (ItemMergeRule) عند
  // الحفظ إن صحّحه المستخدم يدوياً إلى ايتم من الكتالوج، فلا يُسأل مرة أخرى.
  return { itemName: item ? item.name : itemText, itemId: item?.id ?? null, rawItemName: itemText, itemSuggestion, pharmacyName: planPharmacy, notes, timestamp };
}

/**
 * تصديرات CRM الحديثة تضع عمود "note" الرئيسي كرابط واجهة فحسب ("View notes (2)")
 * بدل المحتوى الفعلي — المحتوى الحقيقي ينتقل إلى ورقة إكسل ثانية منفصلة ("Task
 * Notes" عادة: task_id/timestamp/author/message) تُربَط بعمود "id" بالورقة
 * الرئيسية. يبحث عن أول ورقة غير الورقة الأولى تحمل عمودَي معرّف مهمة ورسالة
 * ويبنيها خريطة task_id → كل رسائلها الخام. ورقة غائبة أو بلا الأعمدة المتوقَّعة
 * (ملفات أقدم ما زالت تضع النص مباشرة في note) → خريطة فارغة، بلا كسر.
 */
export function buildTaskNotesMap(workbook) {
  const map = new Map();
  for (const sheetName of workbook.SheetNames.slice(1)) {
    const json = XLSX.utils.sheet_to_json(workbook.Sheets[sheetName], { defval: '' });
    if (json.length === 0) continue;
    const sheetHeaders = Object.keys(json[0]);
    const idCol  = findCol(sheetHeaders, ['task_id', 'task-id', 'taskid']);
    const msgCol = findCol(sheetHeaders, ['message', 'note', 'notes']);
    const tsCol     = findCol(sheetHeaders, ['timestamp', 'created', 'date']);
    const authorCol = findCol(sheetHeaders, ['author', 'created-by', 'user']);
    if (!idCol || !msgCol) continue;
    for (const r of json) {
      const tid = String(r[idCol] ?? '').trim();
      const msg = String(r[msgCol] ?? '').trim();
      if (!tid || !msg) continue;
      if (!map.has(tid)) map.set(tid, []);
      map.get(tid).push({
        message: msg,
        timestamp: tsCol ? r[tsCol] : null,
        author: authorCol ? String(r[authorCol] ?? '').trim() : '',
      });
    }
    if (map.size > 0) return map; // وُجدت الورقة الصحيحة — لا داعي لفحص البقية
  }
  return map;
}

/**
 * يُنظّف رسائل ورقة Task Notes لمهمة واحدة ويضمّها: يُسقط "Created by …" (سطر
 * نظام بحت بلا محتوى) وذيل بيانات CRM الآلي (NOTE_META_RE) من كل رسالة، ويُسقط
 * ما يصبح فارغاً تماماً بعد ذلك (رسائل حالة بحتة مثل "Status: Pending ->
 * Completed" بلا أي نص كتبه المندوب).
 */
export function buildNotesFromTaskNotes(messages) {
  const texts = [];
  for (const entry of messages ?? []) {
    const raw = typeof entry === 'string' ? entry : entry?.message;
    if (!raw || /^created\s+by\s+/i.test(raw)) continue;
    const cleaned = stripNoteMeta(raw).replace(/\s{2,}/g, ' ').trim();
    if (cleaned) texts.push(cleaned);
  }
  return texts.join(' | ').trim();
}

/**
 * صف Tasks في تصدير CRM ليس زيارة واحدة بل «بطاقة عميل» يعود إليها المندوب كل
 * زيارة ويكتب ملاحظة جديدة — مثال حقيقي: بطاقة أُنشئت 07/09 وفيها ملاحظات من
 * المندوب في 07/09 و05/10 و19/10 = ثلاث زيارات. عمود created تاريخ إنشاء البطاقة
 * فقط، فاعتماده كان يُسقط كل زيارة لاحقة ويضع الوحيدة الباقية في شهر قديم (عبدالله
 * عمر: 37 زيارة أكتوبر في الملف → 14 في التطبيق). هنا: كل يوم فيه ملاحظة كتبها
 * مندوب البطاقة نفسه = زيارة بتاريخ ووقت أول ملاحظة في ذلك اليوم. ملاحظات غيره
 * (مخطِّط/مدير يكتب سطر الخطة) لا تُعدّ زيارة لكنها تُلحَق بنص زيارة يومها.
 * بطاقة بلا أي ملاحظة من مندوبها → [] فيرجع المستدعي لتاريخ created كما كان.
 */
export function repVisitsFromTaskNotes(notes, repName) {
  const repKey = normalizeRepName(leadingSegment(repName));
  if (!repKey || !notes?.length) return [];
  const byDay = new Map(); // "YYYY-MM-DD" → { dateVal, messages[] , byRep }
  for (const n of notes) {
    const d = parseVisitDate(n.timestamp);
    if (!d) continue;
    const day = toDateInput(d);
    if (!byDay.has(day)) byDay.set(day, { dateVal: null, messages: [], byRep: false });
    const g = byDay.get(day);
    g.messages.push(n);
    if (normalizeRepName(leadingSegment(n.author)) === repKey) {
      g.byRep = true;
      if (!g.dateVal || d < g.dateVal) g.dateVal = d;
    }
  }
  return [...byDay.values()]
    .filter(g => g.byRep)
    .sort((a, b) => a.dateVal - b.dateVal)
    .map(g => ({ dateVal: g.dateVal, notes: buildNotesFromTaskNotes(g.messages) }));
}

/**
 * يحلّل عمود "report-details" — صيغة CRM حديثة تخزّن فيها بيانات بنيوية اختارها
 * المندوب فعلاً من واجهة تطبيقه (لا تخميناً من نص حرّ): مقاطع "*** Detailing
 * Item ***" أو "*** Follow Up ***" متبوعة باسم الايتم ثم سطر فيدباك بين قوسين
 * ("Interested"/"Not Interested"). زيارة واحدة قد تحوي أكثر من مقطع (أكثر من
 * ايتم) — راجع parseReportDetails لكيفية التعامل مع ذلك.
 */
export function parseReportDetailsBlocks(raw) {
  const text = String(raw ?? '').trim();
  if (!text) return [];
  const segs = text.split(/\*{3,}/).map(s => s.trim()).filter(Boolean);
  const blocks = [];
  for (let i = 0; i + 1 < segs.length; i += 2) {
    const lines = segs[i + 1].split(/\r?\n/).map(s => s.trim()).filter(Boolean);
    const fbLine = lines.find(l => /^\(.+\)$/.test(l));
    const feedback = fbLine ? fbLine.slice(1, -1).trim() : null;
    const itemText = lines.filter(l => l !== fbLine).join(' ').replace(/\s{2,}/g, ' ').trim();
    if (itemText) blocks.push({ itemText, feedback });
  }
  return blocks;
}

const CRM_FEEDBACK_MAP = { interested: 'interested', 'not interested': 'not_interested' };
const mapCrmFeedback = fb => (fb ? CRM_FEEDBACK_MAP[fb.trim().toLowerCase()] ?? null : null);

/**
 * DoctorVisit تحمل ايتماً واحداً فقط (خلافاً لـPharmacyVisitItem) — أول مقطع هو
 * "الايتم الأساسي" للزيارة وفيدبكه هو فيدباك الزيارة، وبقية المقاطع (زيارة
 * تفصيلية بأكثر من ايتم) تُلحَق كنص إضافي بالملاحظات كي لا تضيع بدل تكرار
 * الزيارة نفسها بعدة صفوف (يُضخّم عدد الزيارات الفعلي زوراً).
 */
export function parseReportDetails(raw, itemCtx) {
  const blocks = parseReportDetailsBlocks(raw);
  if (!blocks.length) return { item: null, itemText: '', feedback: null, extraNote: '' };
  const [primary, ...rest] = blocks;
  const extraNote = rest.map(b => (b.feedback ? `${b.itemText} (${b.feedback})` : b.itemText)).join(' | ');
  return {
    item: matchItemByText(itemCtx, primary.itemText),
    itemText: primary.itemText,
    feedback: mapCrmFeedback(primary.feedback),
    extraNote,
  };
}

/** عمود rep-id في تصدير دوفايد (رقم المستخدم) — مطابقة تامة فقط كي لا يُلتقط client-id. */
function dofiedRepIdCol(headers) {
  return headers.find(h => String(h).trim().toLowerCase() === 'rep-id') ?? null;
}

/**
 * اسم ملف ← مندوب عبر رقم دوفايد: كل اسم حملت كل صفوفه أرقاماً تخصّ مندوباً واحداً
 * معروفاً. اسم تتوزّع صفوفه على أكثر من مندوب يبقى بلا حسم بالاسم (الصفوف نفسها
 * محسومة صفاً صفاً في extractCrmRows).
 */
export function dofiedIdNameMap(rows, headers, repByDofiedId) {
  const out = new Map();
  const idCol = dofiedRepIdCol(headers);
  const taskToCol = findCol(headers, ['task-to']);
  if (!idCol || !taskToCol || !repByDofiedId?.size) return out;
  const seen = new Map(); // key → {raw, reps:Set, rep}
  for (const r of rows) {
    const raw = leadingSegment(String(r[taskToCol] ?? '').trim());
    const key = raw ? normalizeRepName(raw) : '';
    if (!key) continue;
    const rep = repByDofiedId.get(dofiedIdKey(r[idCol]));
    const e = seen.get(key) ?? { raw, ids: new Set(), rep: null, miss: false };
    if (rep) { e.ids.add(rep.id); e.rep = rep; } else e.miss = true;
    seen.set(key, e);
  }
  for (const [key, e] of seen) if (e.ids.size === 1 && !e.miss) out.set(key, e.rep);
  return out;
}

/** يقرأ صفوف صيغة CRM ويقسّمها إلى زيارات أطباء وزيارات صيدليات منفصلة. */
export function extractCrmRows({ rows, headers, repByKey, allAreas, itemCtx = EMPTY_ITEM_CTX, taskNotesMap, repByDofiedId = null }) {
  const col = {
    id:            findCol(headers, ['id']),
    taskTo:        findCol(headers, ['task-to']),
    repExtId:      dofiedRepIdCol(headers),
    client:        findCol(headers, ['client']),
    category:      findCol(headers, ['client-category']),
    subcategory:   findCol(headers, ['client-subcategory']),
    address:       findCol(headers, ['client-address']),
    city:          findCol(headers, ['client-city']),
    repCity:       findCol(headers, ['rep-city']),
    associated:    findCol(headers, ['associated-client', 'associated_client']),
    type:          findCol(headers, ['type']),
    created:       findCol(headers, ['created']),
    note:          findCol(headers, ['note']),
    reportDetails: findCol(headers, ['report-details']),
    correctGeo:    findCol(headers, ['correct-geo']),
  };
  const get = (row, key) => (col[key] ? String(row[col[key]] ?? '').trim() : '');

  const doctorRows = [];
  const pharmacyRows = [];

  rows.forEach((row, i) => {
    const clientRaw = get(row, 'client');
    if (!clientRaw) return; // صفوف مثل Check-Out بلا عميل — لا معنى لاستيرادها

    const repName = leadingSegment(get(row, 'taskTo'));
    const repKey  = repName ? normalizeRepName(repName) : '';
    // رقم المستخدم في دوفايد (User.dofiedRepId) يسبق الاسم: ثابت لشخص واحد مهما اختلفت كتابة اسمه.
    const rep     = repByDofiedId?.get(dofiedIdKey(get(row, 'repExtId'))) ?? (repKey ? repByKey.get(repKey) : null);

    const clientName = leadingSegment(clientRaw);
    if (WAREHOUSE_NAME_RE.test(clientName)) return; // مذخر/مخزن — طلبية توزيع لا زيارة، راجع WAREHOUSE_NAME_RE أعلاه

    let category = get(row, 'category');
    if (!category || category.toLowerCase() === 'unset') {
      category = PHARMACY_NAME_RE.test(clientName) ? 'صيدلية'
               : DOCTOR_NAME_RE.test(clientName)   ? 'دكتور'
               : '';
    }

    const areaRaw = get(row, 'address') || get(row, 'city');
    const areaMatch = resolveArea(areaRaw, allAreas);
    // نص العنوان كما في الملف — مسار المحافظات يحسمه داخل محافظته لا كتالوج بغداد.
    // بلا عنوان: ذيل اسم العميل («عيادة الدكتور فلان / اطفال - الاسكان») قبل المدينة.
    const clientCity = get(row, 'city');
    const repCity = get(row, 'repCity');
    const rawAreaText = get(row, 'address') || (clientRaw.match(/\s[-–]\s*([^-–/]+?)\s*$/)?.[1] ?? '') || clientCity;
    // مرشَّح واثق (تام أو ضبابي وحيد) → الاسم القانوني الموجود أصلاً يحلّ محل
    // الوصف الخام؛ التباس حقيقي أو بلا مرشّح إطلاقاً → يبقى النص الخام كما هو
    // (سيُعاد فحصه بنفس المنطق عند الحفظ، وتُنشأ منطقة جديدة عندها فقط إن لزم).
    const areaResolvedName = areaMatch.area ? areaMatch.area.name : areaRaw;
    // عمود note بات في التصديرات الحديثة مجرّد رابط واجهة ("View notes (2)")
    // بلا أي محتوى فعلي — المحتوى الحقيقي في ورقة Task Notes المرفقة (تُربَط
    // بعمود id)، فلو وُجدت هذه الورقة في الملف لا داعي لقراءة note إطلاقاً (بل
    // ضارّ: نص placeholder حرفي لا محتوى حقيقي خلفه، خصوصاً حين تكون كل رسائل
    // المهمة نظامية بحتة بعد الفلترة فلا يبقى نص بشري — زيارة توثّق فعلاً
    // بلا ملاحظة، لا "View notes" حرفياً). غياب الورقة (ملف أقدم ما زال يضع
    // النص مباشرة في note) → نرجع لتحليل note القديم كما كان بالضبط.
    const hasTaskNotesSheet = (taskNotesMap?.size ?? 0) > 0;
    const taskId = col.id ? get(row, 'id') : '';
    const taskNotes = hasTaskNotesSheet ? (taskNotesMap.get(taskId) ?? []) : [];
    const parsedNote = hasTaskNotesSheet ? { notes: '', timestamp: '' } : parseCrmNote(get(row, 'note'));
    // كل يوم كتب فيه مندوب البطاقة ملاحظة = زيارة مستقلة بتاريخها (راجع
    // repVisitsFromTaskNotes)؛ بلا ملاحظات منه → زيارة واحدة بتاريخ created كالسابق.
    let visits = hasTaskNotesSheet ? repVisitsFromTaskNotes(taskNotes, get(row, 'taskTo')) : [];
    if (!visits.length) {
      visits = [{
        dateVal: parseVisitDate(get(row, 'created')) || parseVisitDate(parsedNote.timestamp),
        notes: hasTaskNotesSheet ? buildNotesFromTaskNotes(taskNotes) : parsedNote.notes,
      }];
    }
    const isDoubleVisit = get(row, 'type') === 'Double Visit';
    const geoCorrect = parseYesNo(get(row, 'correctGeo'));
    const _row = i + 2;

    for (const visit of visits) {
      const date = toDateInput(visit.dateVal) || '';
      const time = toTimeInput(visit.dateVal);
      const notes = visit.notes;

      // الصيدلية لا يُستخرَج لها ايتم من ملف CRM إطلاقاً (لا من note ولا بالذكاء
      // الاصطناعي) — التخمين من النص الحر أنتج قيَماً واقتراحات خاطئة (اسم شركة
      // كصيدلية). تُترك فارغة ويملؤها المستخدم يدوياً إن أراد. (الأطباء يختلفون:
      // عمود report-details أدناه بيانات بنيوية اختارها المندوب فعلاً، لا تخميناً.)
      if (category.includes('صيدل')) {
        pharmacyRows.push({
          _row, repName, repId: rep?.id ?? null,
          pharmacyName: clientName,
          areaName: areaResolvedName, areaId: areaMatch.area?.id ?? null, rawAreaText, clientCity, repCity,
          itemName: '', itemId: null, rawItemName: '',
          itemSuggestionId: null, itemSuggestionName: null,
          date, time, notes, isDoubleVisit,
          lat: null, lng: null, geoCorrect,
        });
      } else {
        // فئة غير محسومة (لا "دكتور" صريحة ولا شبه اسم صيدلية) تُعامَل كطبيب
        // افتراضياً لتبقى قابلة للمراجعة بدل إسقاطها صامتة.
        // "عيادة الدكتور فلان" → "فلان": الاسم الصافي هو ما يُطابَق ويُخزَّن، وإلا
        // أُنشئ طبيب مكرَّر بلا صلة بالسجل الصافي الموجود أصلاً لنفس الشخص.
        // المطابقة الفعلية (تامة/تشابه/سؤال المستخدم) تتم لاحقاً دفعة واحدة عبر
        // classifyDoctorRows — هنا فقط تنظيف الاسم.
        const doctorName = cleanDoctorName(clientName);
        // associated-client لصف طبيب = صيدليته القريبة حين يسمّي صيدلية؛ كثيراً ما يكرّر
        // اسم العيادة نفسها فلا يُعتدّ به حينها.
        const associated = get(row, 'associated');
        const nearPharmacy = associated && PHARMACY_NAME_RE.test(associated) ? associated.replace(/\s+/g, ' ').trim() : '';
        const parsedRD = parseReportDetails(get(row, 'reportDetails'), itemCtx);
        const itemSuggestion = (!parsedRD.item && parsedRD.itemText) ? suggestItemMatch(itemCtx, parsedRD.itemText) : null;
        doctorRows.push({
          _row, repName, repId: rep?.id ?? null,
          doctorName, doctorId: null,
          specialty: get(row, 'subcategory'),
          areaName: areaResolvedName, areaId: areaMatch.area?.id ?? null, rawAreaText, clientCity, repCity,
          pharmacyName: nearPharmacy,
          itemName: parsedRD.item ? parsedRD.item.name : parsedRD.itemText,
          itemId: parsedRD.item?.id ?? null,
          rawItemName: parsedRD.itemText,
          itemSuggestionId: itemSuggestion?.id ?? null,
          itemSuggestionName: itemSuggestion?.name ?? null,
          date, time,
          feedback: parsedRD.feedback ?? 'pending', // report-details واثق حين موجود؛ وإلا لا مصدر واثق فتبقى pending
          notes: [notes, parsedRD.extraNote].filter(Boolean).join(' | '),
          isDoubleVisit,
          lat: null, lng: null, geoCorrect,
        });
      }
    }
  });

  return { doctorRows, pharmacyRows };
}

// ════════════════════════════════════════════════════════════════════════════
// مطابقة أسماء الأطباء (مشتركة بين الصيغتين) — تُجرى دفعة واحدة على كل صفوف
// الأطباء المستخرجة، بعد بنائها، تماماً كمطابقة أسماء المندوبين. الفكرة:
// الاسم وحده قد لا يكفي لحسم الهوية (نفس الاسم لطبيبين مختلفين، أو نفس الطبيب
// بتهجئة مختلفة قليلاً) — فنستعين بالمنطقة/الاختصاص/الصيدلية كأدلة إضافية.
// ════════════════════════════════════════════════════════════════════════════

// doctorLinkKey / doctorMatchScore / DOCTOR_ASK_FLOOR منقولة إلى
// server/lib/surveyDoctors.js (مشتركة مع استيراد أطباء السيرفي) — مستوردة أعلى الملف.

/**
 * منطقتان معروفتان مختلفتان فعلاً = طبيبان مختلفان على الأغلب (نفس الاسم في حيَّين)،
 * فلا يُربط أحدهما بالآخر تلقائياً. الاحتواء بكلمات كاملة ليس تعارضاً: «العيادة
 * الثانية - مستشفى الدولي» ↔ «الدولي» نفس المكان. منطقة غائبة في أحدهما لا تعارض.
 */
function areasConflict(a, b) {
  const x = normAreaCached(a || ''), y = normAreaCached(b || '');
  if (!x || !y || x === y) return false;
  const wx = ` ${x} `, wy = ` ${y} `;
  return !(wx.includes(wy) || wy.includes(wx));
}

/**
 * تصنّف كل أسماء الأطباء في doctorRows دفعة واحدة (مجموعة واحدة لكل اسم+منطقة
 * مختلفين، لا لكل صف) مقابل أطباء هذا المالك + الروابط المحفوظة مسبقاً، وتملأ
 * doctorId مباشرة في الصفوف عند الحسم. لا تُنشئ ولا تحفظ شيئاً — قراءة فقط.
 *
 * التصنيف (يطابق فلسفة classifyRepNamesForUser تماماً):
 *   linked → رابط محفوظ مسبقاً لنفس الاسم — إمّا خاص بهذا المستخدم (DoctorNameLink،
 *     بما فيها "ليس أياً منهم" → null)، أو مؤكَّد على مستوى السيرفي كله
 *     (MasterSurveyDoctorAlias، أعلى ثقة لأنه سبق تأكيده — عبر استيراد أطباء
 *     السيرفي في لوحة السوبر أدمن، أو عبر استيراد زيارات سابق لأي مستخدم آخر) → بلا سؤال
 *   exact  → اسم مطابق تماماً بعد التنظيف، ولطبيب واحد لا لبس فيه → بلا سؤال
 *   ask    → مرشّحون بدرجة معتد بها لكن بلا حسم (أو أكثر من مطابقة تامة بلا تمييز) → يُعرض للمستخدم مع كل تفاصيله
 *   none   → لا مرشّح على الإطلاق → طبيب جديد بلا سؤال
 */
export async function classifyDoctorRows(doctorRows, ownerUserId, { excludeProvinceDoctors = false } = {}) {
  const rowsWithName = (doctorRows || []).filter(r => String(r?.doctorName ?? '').trim());
  if (rowsWithName.length === 0) return { doctorNames: { pending: [], resolved: [], unrelated: [] } };

  // نطاق قرارات المطابقة المحفوظة = المالك وزملاؤه في نفس الشركات/المكتب، لا هو
  // وحده — تماماً كـSciRepNameLink (راجع expandOwnerIdsByCompany). بدون هذا،
  // كل حساب في المكتب يُسأل من جديد عن اسم طبيب أكّده زميله للتو من ملف آخر،
  // رغم أن الاسم نفسه والسيرفي نفسه مشتركان بينهما.
  const doctorLinkScopeIds = await expandOwnerIdsByCompany([ownerUserId]);
  const [linkRows, ownerDoctors, visibleSurveys] = await Promise.all([
    prisma.doctorNameLink.findMany({
      where: { userId: { in: doctorLinkScopeIds } },
      select: { userId: true, fromKey: true, doctorId: true, rejectedIds: true, confidence: true, doctor: { select: { id: true, name: true, masterSurveyDoctorId: true } } },
      orderBy: { id: 'desc' }, // الأحدث أولاً عند تساوي الأولوية
    }),
    prisma.doctor.findMany({
      where: { userId: ownerUserId },
      select: { id: true, name: true, specialty: true, pharmacyName: true, areaId: true, masterSurveyDoctorId: true, area: { select: { name: true, province: { select: { name: true } } } } },
    }),
    prisma.masterSurvey.findMany({ where: { isActive: true, hiddenUsers: { none: { userId: ownerUserId } } }, select: { id: true } }),
  ]);
  // سميّو أطباء المحافظات لا يُعرضون مرشّحين لزيارات بغداد: سيرفي المحافظات يكبر مع كل
  // رفعة، فبدون هذا تتكاثر أسئلة «هل هو نفس الطبيب؟» في ملفات بغداد. الفلترة هنا لا في
  // where: شرط NOT على علاقة اختيارية يُسقط الأطباء بلا منطقة (NULL) معها.
  const existingDoctorsFull = excludeProvinceDoctors
    ? ownerDoctors.filter(d => !d.area?.province || d.area.province.name === BAGHDAD_PROVINCE)
    : ownerDoctors;
  // عند تعدّد قرارات الزملاء لنفس الاسم: قرار المالك نفسه أولاً، ثم رابط فعلي
  // بطبيب، ثم «ليس أياً منهم» — نفس ترتيب أولوية classifyRepNamesForUser تماماً.
  const linkRank = l => (l.userId === ownerUserId ? 2 : 0) + (l.doctorId != null ? 1 : 0);
  const linkByKey = new Map();
  // روابط المالك الإيجابية بالاسم وحده (بلا المنطقة) — مفتاح الرابط يتضمّن نص
  // المنطقة، وهذا النص قد يتغيّر بين رفعتين (منطقة أُنشئت عند الحفظ الأول فصارت
  // تُحسم باسمها القانوني في الرفع التالي)، فيضيع الرابط ويُعاد السؤال.
  const ownerPositiveByName = new Map(); // name → Map(doctorId → link)
  // ونفس العلّة تصيب القرار السلبي («ليس أياً منهم») بل أشدّ: لا طبيبَ مربوطاً
  // يُنقذه لاحقاً بتطابق الاسم، فيُعاد السؤال عنه في كل رفع كلما تغيّر نص المنطقة.
  const ownerNegativeByName = new Map(); // name → link
  for (const l of linkRows) {
    const cur = linkByKey.get(l.fromKey);
    if (!cur || linkRank(l) > linkRank(cur)) linkByKey.set(l.fromKey, l);
    if (l.userId !== ownerUserId) continue;
    const namePart = l.fromKey.split('|')[0];
    if (l.doctorId != null) {
      if (!ownerPositiveByName.has(namePart)) ownerPositiveByName.set(namePart, new Map());
      ownerPositiveByName.get(namePart).set(l.doctorId, l);
    } else if (!ownerNegativeByName.has(namePart)) {
      ownerNegativeByName.set(namePart, l); // linkRows مرتَّبة تنازلياً — الأحدث يغلب
    }
  }
  // صف Doctor المحلي قد يخلو من المنطقة/الاختصاص/الصيدلية (أُنشئ قديماً أو يدوياً
  // بالاسم فقط) بينما سجل السيرفي المربوط به يحملها — وهي أيضاً «بيانات التطبيق»
  // لا الملف، فتُكمَّل منه؛ وإلا ظهر طبيب مطابَق بمنطقة «—» في شبكة المراجعة رغم
  // أنه مسجَّل في منطقته بالسيرفي.
  const msIds = [...new Set(existingDoctorsFull.map(d => d.masterSurveyDoctorId).filter(Boolean))];
  const msDoctorById = new Map((msIds.length
    ? await prisma.masterSurveyDoctor.findMany({ where: { id: { in: msIds } }, select: { id: true, areaName: true, specialty: true, pharmacyName: true } })
    : []).map(s => [s.id, s]));
  const candidates = existingDoctorsFull.map(d => {
    const sd = d.masterSurveyDoctorId ? msDoctorById.get(d.masterSurveyDoctorId) : null;
    return {
      id: d.id, name: d.name,
      specialty: d.specialty || sd?.specialty || null,
      pharmacyName: d.pharmacyName || sd?.pharmacyName || null,
      areaId: d.areaId ?? null, areaName: d.area?.name ?? sd?.areaName ?? null,
      masterSurveyDoctorId: d.masterSurveyDoctorId ?? null,
    };
  });
  const candById = new Map(candidates.map(c => [c.id, c]));
  const candBySurveyDoctorId = new Map(candidates.filter(c => c.masterSurveyDoctorId != null).map(c => [c.masterSurveyDoctorId, c]));
  // فهارس بدل مسح كل الأطباء لكل اسم في الملف (كان يحجز الخادم دقائق — راجع
  // buildDoctorNameIndex): الاسم المنظَّف → أطباؤه بترتيبهم الأصلي، وفهرس يُرجع فقط
  // من يمكن أن ينال نقاط تشابه > 0 — النتائج مطابقة لمسح القائمة كاملة.
  const candByCleanNorm = new Map();
  for (const c of candidates) {
    const k = normalizeRepName(cleanDoctorName(c.name));
    if (!candByCleanNorm.has(k)) candByCleanNorm.set(k, []);
    candByCleanNorm.get(k).push(c);
  }
  const candNameIndex = buildDoctorNameIndex(candidates);

  // aliases مؤكَّدة على مستوى السيرفي (لا خاصة بهذا المستخدم وحده) — نفس المصدر
  // الذي يغذّي استيراد أطباء السيرفي وfindSurveyDoctor عند الحفظ، يُستشار هنا
  // أيضاً كي لا يُعاد سؤال أي مستخدم عن اسم سبق تأكيده لأي سبب.
  const surveyAliases = visibleSurveys.length
    ? await prisma.masterSurveyDoctorAlias.findMany({
        where: { surveyId: { in: visibleSurveys.map(s => s.id) } },
        select: { fromKey: true, surveyDoctorId: true, surveyDoctor: { select: { id: true, name: true, specialty: true, areaName: true, pharmacyName: true } } },
      })
    : [];
  const surveyAliasByKey = new Map(surveyAliases.map(a => [a.fromKey, a]));

  // أطباء السيرفي أنفسهم (لا aliases فقط) — طبيب أُدخل عبر استيراد أطباء السيرفي
  // أو استيراد زيارات سابق يكون موجوداً في السيرفي بالاسم نفسه دون أي alias ودون
  // صف Doctor محلي لهذا المالك أحياناً. كان هذا يُصنَّف «جديداً» في شبكة المراجعة
  // (بلا 🔗) رغم أن الحفظ يربطه بالسيرفي فعلاً (findSurveyDoctor) — فيتناقض ما
  // تعرضه الشبكة مع ما يحدث. تطابق الاسم التام هنا يُعتمد ربطاً (بلا سؤال) تماماً
  // كطبيب محلي متطابق الاسم؛ التشابه غير التام يبقى لمرحلة الحفظ (عتبة 0.92).
  const surveyDoctorsVisible = visibleSurveys.length
    ? await prisma.masterSurveyDoctor.findMany({
        where: { surveyId: { in: visibleSurveys.map(s => s.id) }, isActive: true },
        select: { id: true, name: true, specialty: true, areaName: true, pharmacyName: true },
      })
    : [];
  const surveyByNorm = new Map();
  const surveyById = new Map();
  for (const sd of surveyDoctorsVisible) {
    surveyById.set(sd.id, sd);
    const k = normalizeRepName(cleanDoctorName(sd.name));
    if (!k) continue;
    if (!surveyByNorm.has(k)) surveyByNorm.set(k, []);
    surveyByNorm.get(k).push(sd);
  }

  /**
   * صف طابق طبيباً موجوداً → كل هويته تُؤخذ من التطبيق لا من الملف: الاسم
   * والاختصاص والمنطقة والصيدلية. الملف يضيف زيارة فحسب ولا يُعيد تعريف الطبيب،
   * وقيَم الملف تُحفظ في حقول raw* للاطلاع فقط (tooltip في شبكة المراجعة).
   */
  const adoptAppDoctorIdentity = (r, doc) => {
    r.doctorId = doc.id;
    r.surveyDoctorId = doc.masterSurveyDoctorId ?? null;
    r.rawDoctorName   = r.doctorName;
    r.rawSpecialty    = r.specialty;
    r.rawAreaName     = r.areaName;
    r.rawPharmacyName = r.pharmacyName;
    r.doctorName   = doc.name;
    r.specialty    = doc.specialty    || '';
    r.areaName     = doc.areaName     || '';
    r.areaId       = doc.areaId ?? null;
    // سجل الطبيب في التطبيق/السيرفي بلا صيدلية مسجَّلة → الاسم المستخرَج من
    // الملف (عمود associated-client أو سطر الخطة في note) أفضل من ترك الخانة
    // فارغة دائماً؛ يُعلَّم pharmacyFromFile كي تُميَّزه الواجهة ويُراجعه المستخدم
    // بدل اعتماده صامتاً كبيانات طبيب مؤكَّدة.
    r.pharmacyFromFile = !doc.pharmacyName && !!r.pharmacyName;
    r.pharmacyName = doc.pharmacyName || r.pharmacyName || '';
  };

  /**
   * صف طابق طبيباً في السيرفي لا صف Doctor محلياً له بعد — يُنشأ صف Doctor عند
   * الحفظ مربوطاً به (surveyDoctorId) بالاسم القانوني المسجَّل في السيرفي؛ حقول
   * السيرفي الفارغة تُكمَّل من الملف لأن الصف المحلي جديد أصلاً. areaId يُترك
   * فارغاً كي يُعاد حسمه من areaName النصي عند الحفظ.
   */
  const adoptSurveyDoctorIdentity = (r, sd) => {
    r.doctorId = null;
    r.surveyDoctorId = sd.id;
    r.areaId = null;
    r.rawDoctorName   = r.doctorName;
    r.rawSpecialty    = r.specialty;
    r.rawAreaName     = r.areaName;
    r.rawPharmacyName = r.pharmacyName;
    r.doctorName   = sd.name;
    r.specialty    = sd.specialty    || r.specialty    || '';
    r.areaName     = sd.areaName     || r.areaName     || '';
    r.pharmacyFromFile = !sd.pharmacyName && !!r.pharmacyName;
    r.pharmacyName = sd.pharmacyName || r.pharmacyName || '';
  };

  // تجميع الصفوف حسب مفتاح التصنيف — يكفي تصنيف كل اسم مختلف مرة واحدة، ثم تُطبَّق
  // النتيجة على كل صفوفه دفعة واحدة (تماماً كتجميع أسماء المندوبين في الواجهة).
  const groups = new Map();
  for (const r of rowsWithName) {
    const key = doctorLinkKey(r.doctorName, r.areaName);
    if (!groups.has(key)) {
      groups.set(key, {
        key, raw: r.doctorName, cleanedName: cleanDoctorName(r.doctorName),
        areaName: r.areaName || '', specialty: r.specialty || '', pharmacyName: r.pharmacyName || '',
        rows: [],
      });
    }
    groups.get(key).rows.push(r);
  }

  const pending = [], resolved = [], unrelated = [];

  let groupsDone = 0;
  for (const g of groups.values()) {
    // ملف ضخم = آلاف الأسماء: نُفسح لحلقة الأحداث كل 100 اسم كي لا يتجمّد
    // التطبيق لبقية المستخدمين أثناء المطابقة (كان يحجز الخادم كله دقائق).
    if (++groupsDone % 100 === 0) await new Promise(r => setImmediate(r));
    // تُلصَق بكل صفوف المجموعة بصرف النظر عن نتيجة التصنيف — الواجهة تستعملها
    // لتجميع/تطبيق قرار المستخدم على صفوفها دون إعادة تنفيذ منطق التطبيع محلياً.
    for (const r of g.rows) r.doctorKey = g.key;

    // رابط إيجابي محفوظ (طبيب محدَّد سابقاً) — تأكيد صريح، يُطبَّق فوراً بلا أي
    // فحص آخر. رابط سلبي (doctorId: null، أي "ليس أياً من مرشَّحي حينها") لا
    // يُطبَّق فوراً هنا عمداً — راجع التعليق أسفل فحص التطابق التام لسبب ذلك.
    let link = linkByKey.get(g.key);
    if (!link) {
      // نفس الاسم مؤكَّد سابقاً بمنطقة مكتوبة بشكل آخر — يُعتمد فقط حين تشير كل
      // تأكيدات هذا الاسم لطبيب واحد (اسمان متطابقان لطبيبين مختلفين → لا تخمين).
      const namePart = g.key.split('|')[0];
      const byName = ownerPositiveByName.get(namePart);
      const only = byName && byName.size === 1 ? [...byName.values()][0] : null;
      if (only && candById.has(only.doctorId) && !areasConflict(g.areaName, candById.get(only.doctorId).areaName)) link = only;
      // لا تأكيد إيجابي لهذا الاسم إطلاقاً لكن له رفض صريح سابق — يُسترجَع بالاسم
      // وحده أيضاً، وإلا ضاع القرار لمجرّد اختلاف نص المنطقة بين ملف وآخر.
      if (!link && !byName) link = ownerNegativeByName.get(namePart) ?? null;
    }
    // رابط «fuzzy» حفظه النظام تلقائياً عند الحفظ (لا المستخدم) لطبيب بمنطقة معارضة
    // = ربط خاطئ سابق؛ لا يُعاد تطبيقه، والاسم يُصنَّف من جديد. الروابط المؤكَّدة
    // يدوياً تُحترم دائماً (المستخدم رأى المنطقة المختلفة واختار).
    if (link && link.doctorId && link.userId === ownerUserId && link.confidence === 'fuzzy'
        && areasConflict(g.areaName, candById.get(link.doctorId)?.areaName)) {
      link = null;
    }
    if (link && link.doctorId) {
      if (link.userId === ownerUserId) {
        // رابط هذا المالك نفسه: doctorId يشير مباشرة لصف Doctor في جدوله الخاص.
        const linkedDoc = candById.get(link.doctorId) ?? null;
        for (const r of g.rows) {
          r.doctorId = link.doctorId;
          if (linkedDoc) adoptAppDoctorIdentity(r, linkedDoc);
        }
        resolved.push({ raw: g.raw, key: g.key, status: 'linked', doctor: link.doctor ? { id: link.doctor.id, name: link.doctor.name } : null });
        continue;
      }
      // رابط زميل في نفس الشركة/المكتب: doctorId يخص جدول Doctor الخاص بحسابه هو
      // — مساحة معرّفات مختلفة تماماً عن مساحة هذا المالك، فلا يُستعمَل مباشرة.
      // نعبر عبر masterSurveyDoctorId (الهوية المشتركة الحقيقية بين الحسابات)
      // لإيجاد الصف المحلي المكافئ عند هذا المالك، أو تبنّي هوية السيرفي مباشرةً
      // إن لم يُنشأ له صف بعد (سيُنشأ عند الحفظ كالمعتاد).
      const sharedId = link.doctor?.masterSurveyDoctorId;
      if (sharedId) {
        const localDoc = candBySurveyDoctorId.get(sharedId);
        if (localDoc && !areasConflict(g.areaName, localDoc.areaName)) {
          for (const r of g.rows) adoptAppDoctorIdentity(r, localDoc);
          resolved.push({ raw: g.raw, key: g.key, status: 'linked', doctor: { id: localDoc.id, name: localDoc.name } });
          continue;
        }
        const sd = surveyById.get(sharedId);
        if (sd && !areasConflict(g.areaName, sd.areaName)) {
          for (const r of g.rows) adoptSurveyDoctorIdentity(r, sd);
          resolved.push({ raw: g.raw, key: g.key, status: 'linked', doctor: { id: sd.id, name: sd.name } });
          continue;
        }
      }
      // طبيب الزميل غير مربوط بالسيرفي — نعبر باسمه كما سجّله الزميل: طبيب واحد
      // عند هذا المالك بالاسم نفسه تماماً = نفس الشخص. أكثر من واحد أو لا شيء →
      // نكمل التصنيف العادي بدل ربط خاطئ بمعرّف صف قد يخص طبيباً آخر تماماً.
      const colleagueName = link.doctor?.name ? normalizeRepName(cleanDoctorName(link.doctor.name)) : '';
      const sameNameLocal = colleagueName
        ? (candByCleanNorm.get(colleagueName) ?? []).filter(c => !areasConflict(g.areaName, c.areaName))
        : [];
      if (sameNameLocal.length === 1) {
        for (const r of g.rows) adoptAppDoctorIdentity(r, sameNameLocal[0]);
        resolved.push({ raw: g.raw, key: g.key, status: 'linked', doctor: { id: sameNameLocal[0].id, name: sameNameLocal[0].name } });
        continue;
      }
    }

    const surveyAlias = surveyAliasByKey.get(g.key);
    if (surveyAlias && surveyAlias.surveyDoctorId) {
      const localDoc = candBySurveyDoctorId.get(surveyAlias.surveyDoctorId);
      if (localDoc) {
        for (const r of g.rows) adoptAppDoctorIdentity(r, localDoc);
        resolved.push({ raw: g.raw, key: g.key, status: 'linked', doctor: { id: localDoc.id, name: localDoc.name } });
      } else {
        // لا سجل Doctor بعد لهذا المستخدم لطبيب السيرفي هذا — سيُنشأ عند الحفظ
        // (commitDoctorRows → findSurveyDoctor، alias-aware أيضاً) بلا سؤال،
        // بالاسم القانوني المسجَّل في السيرفي لا كما كُتب في الملف. areaId يُترك
        // فارغاً كي يُعاد حسمه من areaName النصي (المستبدَل بالقانوني) عند الحفظ.
        const sd = surveyAlias.surveyDoctor;
        for (const r of g.rows) {
          if (sd) adoptSurveyDoctorIdentity(r, sd);
          else { r.doctorId = null; r.surveyDoctorId = null; }
        }
        resolved.push({ raw: g.raw, key: g.key, status: 'linked', doctor: sd ? { id: sd.id, name: sd.name } : null });
      }
      continue;
    }

    const cleanNorm = normalizeRepName(g.cleanedName);
    // مرشّح تام واحد من قائمة — وعند التعدّد يُحسم بالمنطقة إن أمكن (نفس القاعدة
    // للأطباء المحليين وأطباء السيرفي).
    // الاسم وحده لا يكفي حين تتعارض المنطقتان: «سمير محمد رؤوف» في حي الجهاد بالملف
    // كان يُربط صامتاً بسميّه المسجَّل في حي الجامعة فتظهر الزيارة بمنطقة خاطئة.
    // مرشّح بمنطقة معارضة لا يُعتمد تلقائياً — يُعرض للسؤال معلَّماً crossArea.
    const pickExact = (list) => {
      const compatible = list.filter(c => !areasConflict(g.areaName, c.areaName));
      if (compatible.length === 1) return compatible[0];
      if (compatible.length > 1 && g.areaName) {
        const byArea = compatible.filter(c => c.areaName && normalizeAreaName(c.areaName) === normalizeAreaName(g.areaName));
        if (byArea.length === 1) return byArea[0];
      }
      return null;
    };
    // أسماء صفوف قديمة قد تحمل اللقب نفسه («عيادة الدكتورة نادية…» حُفظت قبل
    // تنظيف البادئات) — تُنظَّف للمقارنة فقط، الاسم المعروض يبقى كما هو.
    const exactMatches = candByCleanNorm.get(cleanNorm) ?? [];
    const exact = pickExact(exactMatches);
    if (exact) {
      for (const r of g.rows) adoptAppDoctorIdentity(r, exact);
      resolved.push({ raw: g.raw, key: g.key, status: 'exact', doctor: { id: exact.id, name: exact.name } });
      continue;
    }

    // لا صف Doctor محلياً بهذا الاسم — لكن قد يكون في السيرفي بالاسم نفسه تماماً
    // (أُدخل من استيراد أطباء السيرفي أو من زيارات مستخدم آخر). يُربط به بلا سؤال؛
    // وإن كان له صف Doctor محلي باسم مختلف (مربوط بالسيرفي) يُستعمل ذلك الصف.
    if (!exactMatches.some(c => !areasConflict(g.areaName, c.areaName))) {
      const surveyExact = pickExact(surveyByNorm.get(cleanNorm) ?? []);
      if (surveyExact) {
        const localDoc = candBySurveyDoctorId.get(surveyExact.id);
        for (const r of g.rows) {
          if (localDoc) adoptAppDoctorIdentity(r, localDoc);
          else adoptSurveyDoctorIdentity(r, surveyExact);
        }
        resolved.push({ raw: g.raw, key: g.key, status: 'exact', doctor: localDoc ? { id: localDoc.id, name: localDoc.name } : { id: surveyExact.id, name: surveyExact.name } });
        continue;
      }
    }

    // اسم متطابق تماماً لكن أكثر من طبيب بالاسم نفسه بالضبط ولا يمكن حسم الفرق
    // بالمنطقة — نعرضه للمستخدم بدل التخمين بينهم (بثقة 100% لكل مرشّح).
    //
    // المرشّحون غير التامّين (تشابه دون 100%): يُقصَرون على نفس منطقة الصف حين
    // تكون معروفة ووُجد فيها مرشّح فعلاً — طبيب بنفس الاسم تقريباً في منطقة
    // أخرى كلياً شخص مختلف غالباً، واقتراحه كان يُشتِّت المستخدم بمرشَّحين لا
    // صلة جغرافية لهم بالزيارة الفعلية. لا يمسّ فرع exactMatches أعلاه (تطابق
    // حرفي تام لعدة أطباء — حالة نادرة منفصلة تُعرض كاملة عمداً بلا تصفية).
    //
    // ⚠️ لكن حين لا يوجد أي مرشّح في نفس المنطقة إطلاقاً، لا نسقط صامتين إلى
    // "بلا مرشّح" (طبيب جديد بلا سؤال) — فقد يكون هذا فعلاً نفس الطبيب بمنطقة
    // مسجَّلة خطأً في أحد المصدرين (خطأ إملائي في الملف، أو طبيب سُجِّل سابقاً
    // بمنطقة غير دقيقة)، فيُنشأ طبيب مكرَّر بصمت بدل سؤال قصير. نستعين حينها
    // بأفضل مرشّح عام (بصرف النظر عن المنطقة) معلَّماً صراحة بأنه من منطقة
    // مختلفة (crossArea) كي يقرّر المستخدم بنفسه.
    const rowAreaNorm = g.areaName ? normalizeAreaName(g.areaName) : null;
    const nameHits = candNameIndex.candidatesFor(g.cleanedName);
    const scoreCandidates = list => list
      .map(c => ({ ...c, score: doctorMatchScore({ name: g.cleanedName, areaName: g.areaName, specialty: g.specialty, pharmacyName: g.pharmacyName }, c) }))
      .filter(c => c.score >= DOCTOR_ASK_FLOOR)
      .sort((a, b) => b.score - a.score)
      .slice(0, 5);
    const flagArea = c => (areasConflict(g.areaName, c.areaName) ? { ...c, crossArea: true } : c);
    let scored;
    if (exactMatches.length > 1) {
      scored = exactMatches.map(c => flagArea({ ...c, score: 1 }));
    } else if (!rowAreaNorm) {
      scored = scoreCandidates(nameHits);
    } else {
      const sameArea = scoreCandidates(nameHits.filter(c => c.areaName && !areasConflict(g.areaName, c.areaName)));
      scored = sameArea.length > 0
        ? sameArea
        : scoreCandidates(nameHits).map(c => ({ ...c, crossArea: true }));
      // سميٌّ تام الاسم بمنطقة أخرى يُعرض دائماً للاختيار — لا يُربط ولا يُخفى.
      for (const c of exactMatches) {
        if (!scored.some(s => s.id === c.id)) scored.push({ ...c, score: 1, crossArea: true });
      }
    }

    for (const r of g.rows) { r.doctorId = null; r.surveyDoctorId = null; }

    // رفض صريح سابق لهذا الاسم ولم يظهر مرشّح جديد بعده → لا يُعاد السؤال.
    // كان السؤال يتكرّر في كل رفع ما دام أي مرشّح يتجاوز العتبة، فيُجيب المستخدم
    // «ليس أياً منهم» عن الأسماء نفسها إلى الأبد. المقارنة بالمرشَّحين المحفوظين
    // تُبقي المقصد الأصلي: مرشّح لم يكن معروضاً حين القرار (طبيب أُضيف لاحقاً)
    // يستحق سؤالاً جديداً فعلاً. رابط قديم بلا قائمة محفوظة (ما قبل هذه الميزة)
    // يُحترم كما هو — تكرار السؤال إلى الأبد هو العطل الذي نُصلحه.
    if (link && link.doctorId == null && scored.length > 0) {
      const rejected = new Set(String(link.rejectedIds ?? '').split(',').map(Number).filter(Number.isInteger));
      const nothingNew = rejected.size === 0 || scored.every(c => rejected.has(c.id));
      if (nothingNew) {
        resolved.push({ raw: g.raw, key: g.key, status: 'linked', doctor: null });
        continue;
      }
    }

    if (scored.length === 0) {
      // رابط سلبي محفوظ سابقاً («ليس أياً من مرشَّحي حينها») ولا يوجد أي مرشّح
      // معتدّ به الآن أيضاً — نفس نتيجة القرار المحفوظ (طبيب جديد بلا سؤال)،
      // فنحترمه ونتجنّب تكرار السؤال. أُجِّل فحص الرابط السلبي إلى هنا (بعد
      // حساب scored) بدل تطبيقه فوراً عمداً: مرشّح جديد قد يتجاوز العتبة الآن
      // (طبيب أُضيف للسيرفي لاحقاً، أو صار محتسَباً بفضل تسامح إملائي جديد —
      // راجع fuzzyDoctorNameScore) رغم أن الرابط السلبي سُجِّل حين كان يقيَّم
      // بمرشَّحين مختلفين تماماً؛ إخفاؤه صامتاً إلى الأبد كان يُبقي الاسم بلا
      // تلوين رغم وجود مرشّح واثق الآن.
      if (link) resolved.push({ raw: g.raw, key: g.key, status: 'linked', doctor: null });
      else unrelated.push({ raw: g.raw, key: g.key });
    } else {
      // تواريخ زيارات صفوف هذه المجموعة — تُعرض بجانب اسم الطبيب في شبكة
      // المراجعة لمساعدة المستخدم على تذكّر/تمييز الزيارة عند المقارنة بالمرشَّحين.
      const dates = [...new Set(g.rows.map(r => r.date).filter(Boolean))];
      pending.push({
        raw: g.raw, key: g.key, areaName: g.areaName, specialty: g.specialty, pharmacyName: g.pharmacyName, dates,
        suggestions: scored.map(c => ({ id: c.id, name: c.name, score: c.score, areaId: c.areaId ?? null, areaName: c.areaName, specialty: c.specialty, pharmacyName: c.pharmacyName, crossArea: c.crossArea ?? false })),
      });
    }
  }

  const byName = (a, b) => a.raw.localeCompare(b.raw, 'ar');
  return {
    doctorNames: {
      pending: pending.sort(byName),
      resolved: resolved.sort(byName),
      unrelated: unrelated.sort(byName),
    },
  };
}

/**
 * يحفظ قرارات المستخدم في مطابقة أسماء الأطباء — نفس فلسفة saveRepNameLinks.
 * doctorId = null يعني «تأكَّد المستخدم أنه ليس أياً من المرشَّحين» فيُحفظ أيضاً
 * كي لا يتكرّر السؤال، وسيُنشأ طبيب جديد لهذا الاسم دائماً. needsReview يُضبَط
 * فقط عند الإنشاء لأول مرة (لا يُعاد ضبطه عند إعادة استخدام رابط سبق مراجعته)،
 * لأن هذا بالتحديد "تطابق فيه شك ولو بسيط" الذي طلب المستخدم عرضه على الماستر
 * أدمن — رابط برفض المرشّحين (doctorId=null) ليس فيه تطابق أصلاً فلا يحتاج مراجعة.
 */
export async function saveDoctorNameLinks(userId, links) {
  let saved = 0;
  for (const l of (Array.isArray(links) ? links : [])) {
    const fromName = String(l?.fromName ?? '').trim();
    const fromKey = doctorLinkKey(fromName, l?.areaName);
    if (!fromName || !normalizeRepName(cleanDoctorName(fromName))) continue;
    const doctorId = Number.isInteger(l?.doctorId) ? l.doctorId : null;
    // «ليس أياً منهم» = رفض للمرشّحين الذين عُرضوا حينها تحديداً، لا لكل مرشّح
    // محتمل إلى الأبد — فتُحفظ معه قائمتهم ليُعرف لاحقاً إن كان السؤال قد تغيّر.
    const rejectedIds = doctorId == null && Array.isArray(l?.rejectedIds)
      ? [...new Set(l.rejectedIds.filter(Number.isInteger))].sort((a, b) => a - b).join(',') || null
      : null;
    // أحدث قرار صريح يَغلب — كان update يُبقي doctorId القديم (مثلاً «ليس أياً منهم»
    // محفوظاً من مرة سابقة)، فيُعاد السؤال عن نفس الاسم في كل رفع رغم التأكيد.
    await prisma.doctorNameLink.upsert({
      where:  { userId_fromKey: { userId, fromKey } },
      update: { fromName, areaName: l?.areaName || null, doctorId, rejectedIds, confidence: 'confirmed' },
      create: { userId, fromKey, fromName, areaName: l?.areaName || null, doctorId, rejectedIds, confidence: 'confirmed', needsReview: doctorId != null },
    });
    saved++;
  }
  return { saved };
}

// ════════════════════════════════════════════════════════════════════════════
// EXTRACT (مشترك بين الصيغتين)
// ════════════════════════════════════════════════════════════════════════════

/**
 * مفتاح تطابق متسامح لاسم مندوب: يحذف لاحقة «/ المنطقة» الملصقة بنفس الخلية
 * (leadingSegment) ثم يحذف كل الفراغات، لا يفصل بينها فقط. الهدف حالة شائعة
 * في ملفات CRM: نفس المندوب يُكتب أحياناً «عبدالله عمر» ملتصقة وأحياناً
 * «عبد الله عمر» منفصلة — مطابقة classifyRepNamesForUser بالكلمات المشتركة
 * (repNameScore) تفشل هنا لأن «عبد» و«الله» كلمتان لا تُطابقان كلمة «عبدالله»
 * الواحدة، فتبقى صفوفه بلا مندوب رغم أن اسمه حُسم فعلاً لصفوف أخرى بنفس الملف.
 * تُستعمل بعد التصنيف العادي (لا تُغيّر أي مطابقة ناجحة فيه) وفقط حين تحسم
 * مندوباً واحداً لا لبس فيه — تصادم مندوبَين مختلفين على نفس المفتاح المتسامح
 * يبقى بلا حسم كما كان (لا نخمّن بينهما).
 */
const looseRepKey = s => normalizeRepName(leadingSegment(s)).replace(/\s+/g, '');

/** يبني خريطة looseRepKey → مندوب، لمندوبي هذا المستخدم فقط، ويتجاهل أي مفتاح
 *  يتصادم فيه مندوبان مختلفان (تركهما بلا حسم أسلم من تخمين أحدهما خطأً). */
function buildLooseRepIndex(reps) {
  const groups = new Map();
  for (const r of reps) {
    const k = looseRepKey(r.name);
    if (!k) continue;
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k).push(r);
  }
  const index = new Map();
  for (const [k, list] of groups) if (list.length === 1) index.set(k, list[0]);
  return index;
}

/** يطبّق الفهرس المتسامح على صفوف لم تُحسَم بالمطابقة العادية (repId لا يزال فارغاً). */
function applyLooseRepFallback(rowsList, looseIndex) {
  for (const r of rowsList) {
    if (r.repId || !r.repName) continue;
    const found = looseIndex.get(looseRepKey(r.repName));
    if (found) r.repId = found.id;
  }
}

/**
 * قراءة الملف ومحاولة مطابقة كل حقل — بلا إنشاء أي شيء. النتيجة صفوف تُعرض
 * لمراجعة المستخدم في شبكة قابلة للتعديل قبل الحفظ الفعلي. يكتشف صيغة الملف
 * تلقائياً (قالبنا البسيط أو تصدير CRM خارجي) ويُرجع شكلاً موحّداً دائماً
 * (doctorRows + pharmacyRows) بصرف النظر عن الصيغة.
 */
/**
 * قراءة الملف ومطابقته، ثم إسقاط ما سبق رفعه (dropAlreadyImportedRows) — فلا
 * يراجع المستخدم إلا الزيارات الجديدة فعلاً.
 */
export async function extractVisitsFromExcel(file, user) {
  return dropAlreadyImportedRows(await extractVisitsFromExcelRaw(file, user));
}

/**
 * يُسقط من نتيجة الاستخراج كل صف زيارة موجود أصلاً في رفعة مفعّلة سابقة — لأي
 * حساب (2026-11-13): مدير رفع زيارات مندوبيه من 6 إلى 10، ثم رفع موظف المكتب ملف
 * المكتب كاملاً لنفس الأيام ⇒ يُعرض عليه للمراجعة ما لم يُرفع فقط.
 * المفتاح نفسه في visitImportDedup: المندوب × يوم الزيارة (بغداد) × (طبيب السيرفي
 * أو الاسم المطبَّع) / الصيدلية. صف بلا مندوب محسوم يبقى — يحسمه الحفظ لاحقاً.
 */
export async function dropAlreadyImportedRows(data) {
  const dRows = data.doctorRows ?? [], pRows = data.pharmacyRows ?? [];
  const dayOf = (r) => { const d = applyRowTime(parseVisitDate(r.date), r); return d ? visitDayKey(d) : null; };
  const candidates = [...dRows, ...pRows].filter(r => Number.isInteger(r.repId) && r.date);
  if (!candidates.length) return { ...data, alreadyImported: 0 };

  const repIds = [...new Set(candidates.map(r => r.repId))];
  const days = candidates.map(dayOf).filter(Boolean).sort();
  if (!days.length) return { ...data, alreadyImported: 0 };
  const gte = new Date(`${days[0]}T00:00:00Z`); gte.setUTCDate(gte.getUTCDate() - 1);
  const lt  = new Date(`${days[days.length - 1]}T00:00:00Z`); lt.setUTCDate(lt.getUTCDate() + 2);
  const where = { scientificRepId: { in: repIds }, isActive: true, visitImportFileId: { not: null }, visitDate: { gte, lt } };

  const [docVisits, pharmVisits, rowDoctors] = await Promise.all([
    dRows.length ? prisma.doctorVisit.findMany({ where, select: { scientificRepId: true, visitDate: true, doctor: { select: { masterSurveyDoctorId: true, name: true } } } }) : [],
    pRows.length ? prisma.pharmacyVisit.findMany({ where, select: { scientificRepId: true, visitDate: true, pharmacyName: true } }) : [],
    prisma.doctor.findMany({
      where: { id: { in: [...new Set(dRows.map(r => r.doctorId).filter(Number.isInteger))] } },
      select: { id: true, masterSurveyDoctorId: true, name: true },
    }),
  ]);
  if (!docVisits.length && !pharmVisits.length) return { ...data, alreadyImported: 0 };

  const seen = new Set();
  for (const v of docVisits) {
    const tail = `|${v.scientificRepId}|${visitDayKey(v.visitDate)}`;
    if (v.doctor?.masterSurveyDoctorId) seen.add(`s${v.doctor.masterSurveyDoctorId}${tail}`);
    seen.add(`n${doctorNameKey(v.doctor?.name)}${tail}`);
  }
  for (const v of pharmVisits) seen.add(`p${pharmacyVisitKey(v.pharmacyName)}|${v.scientificRepId}|${visitDayKey(v.visitDate)}`);
  const docById = new Map(rowDoctors.map(d => [d.id, d]));

  const isDupDoctor = (r) => {
    if (!Number.isInteger(r.repId)) return false;
    const day = dayOf(r); if (!day) return false;
    const tail = `|${r.repId}|${day}`;
    const doc = Number.isInteger(r.doctorId) ? docById.get(r.doctorId) : null;
    if (doc?.masterSurveyDoctorId && seen.has(`s${doc.masterSurveyDoctorId}${tail}`)) return true;
    return [doc?.name, r.doctorName, r.rawDoctorName].some(n => n && seen.has(`n${doctorNameKey(n)}${tail}`));
  };
  const isDupPharm = (r) => {
    if (!Number.isInteger(r.repId)) return false;
    const day = dayOf(r); if (!day) return false;
    return seen.has(`p${pharmacyVisitKey(r.pharmacyName)}|${r.repId}|${day}`);
  };
  const doctorRows = dRows.filter(r => !isDupDoctor(r));
  const pharmacyRows = pRows.filter(r => !isDupPharm(r));
  const alreadyImported = dRows.length - doctorRows.length + pRows.length - pharmacyRows.length;
  if (!alreadyImported) return { ...data, alreadyImported: 0 };
  return pruneNameLists({ ...data, doctorRows, pharmacyRows, alreadyImported });
}

/** بعد حذف صفوف: لا يُسأل عن اسم مندوب/طبيب لم يبقَ له أي صف. */
export function pruneNameLists(data) {
  const rows = [...(data.doctorRows ?? []), ...(data.pharmacyRows ?? [])];
  const repKeys = new Set(rows.map(r => r.repName ? normalizeRepName(r.repName) : '').filter(Boolean));
  const docKeys = new Set((data.doctorRows ?? []).map(r => r.doctorKey).filter(Boolean));
  const rn = data.repNames ?? {};
  const dn = data.doctorNames ?? {};
  const keepRep = (list) => (list ?? []).filter(e => repKeys.has(e.key ?? normalizeRepName(e.raw)));
  const keepDoc = (list) => (list ?? []).filter(e => !e.key || docKeys.has(e.key));
  return {
    ...data,
    repNames: { ...rn, pending: keepRep(rn.pending), resolved: keepRep(rn.resolved), unrelated: keepRep(rn.unrelated) },
    doctorNames: { ...dn, pending: keepDoc(dn.pending), resolved: keepDoc(dn.resolved), unrelated: keepDoc(dn.unrelated) },
  };
}

async function extractVisitsFromExcelRaw(file, user) {
  // الملف المرفوع مؤقّت بحت: يُقرأ إلى الذاكرة ثم يُحذف فوراً من القرص — لا
  // يُخزَّن أي إكسل على الخادم، المحفوظ هو صفوف قاعدة البيانات فقط. الحذف في
  // finally كي لا يبقى ملف يتيم حين يفشل التحليل (ملف تالف/صيغة غير مدعومة).
  let rows;
  let taskNotesMap = new Map();
  try {
    const workbook = XLSX.readFile(file.path);
    const sheet    = workbook.Sheets[workbook.SheetNames[0]];
    rows           = XLSX.utils.sheet_to_json(sheet, { defval: '' });
    // ورقة Task Notes المرفقة (إن وُجدت) — راجع buildTaskNotesMap لسبب الحاجة إليها.
    if (workbook.SheetNames.length > 1) taskNotesMap = buildTaskNotesMap(workbook);
  } finally {
    fs.unlink(file.path, () => {});
  }

  const EMPTY = {
    doctorRows: [], pharmacyRows: [],
    repNames: { pending: [], resolved: [], unrelated: [], reps: [] },
    doctorNames: { pending: [], resolved: [], unrelated: [] },
    format: 'template', columnsDetected: {},
  };
  if (rows.length === 0) return EMPTY;
  rows = reportsExportToTaskRows(rows) ?? rows;

  const headers = Object.keys(rows[0]);
  const isCrm = detectCrmFormat(headers);
  const ownerUserId = await resolveDocOwnerUserId(user.id);

  // استخراج أسماء المندوبين حسب الصيغة (قبل التصنيف) — مشترك بين قائمتي
  // الأطباء والصيدليات لأنه نفس عمود المندوب في الملف نفسه.
  let colMap = {};
  let rawRepNames = [];
  if (isCrm) {
    const taskToCol = findCol(headers, ['task-to']);
    rawRepNames = taskToCol
      ? [...new Set(rows.map(r => leadingSegment(r[taskToCol])).filter(Boolean))]
      : [];
    // صيغة CRM = تصدير دوفايد: سجلّ أسمائه يغذّي علامة «مربوط بدوفايد» (lib/externalRepNames.js)
    recordExternalRepNames(DOFIED, rawRepNames).catch(() => {});
  } else {
    for (const [field, kws] of Object.entries(COL_KEYWORDS)) colMap[field] = findCol(headers, kws);
    rawRepNames = colMap.repName
      ? [...new Set(rows.map(r => leadingSegment(r[colMap.repName])).filter(Boolean))]
      : [];
  }

  const repClassification = await classifyRepNamesForUser(rawRepNames, user);
  const repByKey = new Map();
  for (const e of [...repClassification.pending, ...repClassification.resolved]) {
    if (e.rep) repByKey.set(e.key, e.rep);
  }
  const looseRepIndex = buildLooseRepIndex(repClassification.reps);

  const [allAreas, itemCtx, provinceCtx] = await Promise.all([
    prisma.area.findMany({ where: APPROVED_AREA_WHERE, select: { id: true, name: true } }),
    loadVisitItemCtx(user, ownerUserId),
    loadProvinceVisitContext(),
  ]);
  // أسماء الكتالوج لقائمة اقتراحات خانة الايتم في شبكة المراجعة — ما لم يُطابَق
  // تلقائياً يختاره المستخدم من هنا بالاسم القانوني، ويُحفظ قراره كقاعدة توحيد.
  const itemOptions = itemCtx.catalog.map(c => c.name).sort((a, b) => a.localeCompare(b));

  // زيارات مندوبي المحافظات لا تُسأل عنها مطابقة أطباء: تبني السيرفي عند الحفظ. صف
  // مندوبه لم يُحسم بعد يُصنَّف كالمعتاد، والواجهة تُسقط سؤاله إن اختير له مندوب محافظة.
  const provinceRepIds = [...provinceCtx.repIndex.keys()];
  // صف يقول ملفه (client-city/rep-city) إنه محافظة لا يُقارَن بأطباء بغداد أبداً — ولو لم يُحسم مندوبه بعد.
  const classifyNonProvince = (list) => classifyDoctorRows(
    list.filter(r => !r.provinceFile && !isProvinceVisitRow(r, provinceCtx)), ownerUserId, { excludeProvinceDoctors: true },
  );
  // قائمة اختيار المندوب: كل مندوب يحمل محافظته وهل هو مربوط مسبقاً (قرار محفوظ أو
  // تطابق في هذا الملف) — الواجهة تعرض غير المربوطين فقط، مجمَّعين بالشركة والمحافظة.
  {
    const provinceNameById = new Map(provinceCtx.provinces.map(p => [p.id, p.name]));
    const provinceLabel = (pIds) => {
      const names = pIds ? [...pIds].map(id => provinceNameById.get(id)).filter(Boolean) : [];
      return names.length ? names.join('، ') : BAGHDAD_PROVINCE;
    };
    // «مربوط» هنا = مربوط باسم دوفايد/زيارات فقط: رابط محفوظ لاسمٍ ورد في سجلّ دوفايد
    // أو في هذا الملف، أو حُسم في هذا الملف. رابط ميركاتو (أو رابط المندوب لاسمه هو)
    // لا يخفيه — كان تيم ليدر مربوط باسمه في ميركاتو يختفي من مطابقة أسماء دوفايد.
    const linked = new Set();
    const repLinks = repClassification.repLinks ?? [];
    if (repLinks.length) {
      const keys = [...new Set(repLinks.map(l => l.key).filter(Boolean))];
      const visitKeys = new Set((await prisma.externalRepName.findMany({
        where: { source: DOFIED, nameKey: { in: keys } }, select: { nameKey: true },
      })).map(r => r.nameKey));
      for (const n of rawRepNames) visitKeys.add(normalizeRepName(n));
      for (const l of repLinks) if (visitKeys.has(l.key)) linked.add(l.repId);
    }
    for (const e of repClassification.resolved) if (e.rep?.id) linked.add(e.rep.id);
    const [officeUsers, members] = await Promise.all([loadOfficePickerUsers(user), provinceIdsByMember()]);
    const userByRepId = new Map(officeUsers.filter(u => u.linkedRepId).map(u => [u.linkedRepId, u]));
    const out = (repClassification.reps ?? []).map(r => {
      const u = userByRepId.get(r.id);
      return {
        ...r, linked: linked.has(r.id), role: u ? (ROLE_LABEL[u.role] ?? u.role) : null,
        province: provinceLabel(provinceCtx.repIndex.get(r.id)?.provinceIds ?? (u ? members.get(u.id) : null)),
      };
    });
    // بقية مستخدمي المكتب. من لا سجل مندوب له يحمل id سالباً (= -userId)، ويُنشأ سجله عند اختياره فقط.
    const seen = new Set(out.map(r => r.id));
    for (const u of officeUsers) {
      const id = u.linkedRepId ?? -u.id;
      if (seen.has(id)) continue;
      seen.add(id);
      out.push({
        id, name: u.displayName || u.username,
        // الأدوار المكتبية مُسندة لكل الشركات — لا شركة «رئيسية» حقيقية لها
        company: ['office_manager', 'office_hr', 'office_employee'].includes(u.role) ? null
          : (u.companyAssignments.find(a => a.isPrimary) ?? u.companyAssignments[0])?.company?.name ?? null,
        role: ROLE_LABEL[u.role] ?? u.role,
        province: provinceLabel(members.get(u.id)),
        linked: id > 0 && linked.has(id),
      });
    }
    repClassification.reps = out;
  }

  // أرقام دوفايد للمندوبين المحسومين بالاسم تُحفظ على حساباتهم (طلب 2026-12-31)
  const dofiedIdNotes = isCrm && dofiedRepIdCol(headers)
    ? await linkVisitDofiedIds(pairsFromTaskRows(rows, findCol(headers, ['task-to']), dofiedRepIdCol(headers)), repClassification.resolved, user.id)
    : [];

  // رقم دوفايد (User.dofiedRepId) يحسم أسماء الملف قبل أي سؤال — مقصوراً على مندوبي نطاق الرافع.
  let repByDofiedId = null;
  if (isCrm && dofiedRepIdCol(headers)) {
    repByDofiedId = await loadDofiedIdIndex((repClassification.reps ?? []).map(r => r.id).filter(id => id > 0));
    const byName = dofiedIdNameMap(rows, headers, repByDofiedId);
    if (byName.size) {
      const asResolved = (e) => ({ raw: e.raw, key: e.key, status: 'linked', rep: byName.get(e.key), by: 'رقم دوفايد', suggestions: [] });
      const hit = e => byName.has(e.key);
      const moved = [...repClassification.pending.filter(hit), ...(repClassification.unrelated ?? []).filter(hit)];
      repClassification.pending = repClassification.pending.filter(e => !hit(e));
      repClassification.unrelated = (repClassification.unrelated ?? []).filter(e => !hit(e));
      repClassification.resolved = [
        ...repClassification.resolved.map(e => (hit(e) && e.rep?.id !== byName.get(e.key).id ? asResolved(e) : e)),
        ...moved.map(asResolved),
      ].sort((a, b) => a.raw.localeCompare(b.raw, 'ar'));
      for (const [key, rep] of byName) repByKey.set(key, rep);
      const linkedIds = new Set([...byName.values()].map(r => r.id));
      repClassification.reps = repClassification.reps.map(r => (linkedIds.has(r.id) ? { ...r, linked: true } : r));
    }
  }

  if (isCrm) {
    const { doctorRows, pharmacyRows } = extractCrmRows({ rows, headers, repByKey, allAreas, itemCtx, taskNotesMap, repByDofiedId });
    applyLooseRepFallback(doctorRows, looseRepIndex);
    applyLooseRepFallback(pharmacyRows, looseRepIndex);
    markProvinceRows(doctorRows, provinceCtx);
    markProvinceRows(pharmacyRows, provinceCtx);
    const { doctorNames } = await classifyNonProvince(doctorRows);
    return { doctorRows, pharmacyRows, repNames: repClassification, doctorNames, itemOptions, provinceRepIds, dofiedIdNotes, format: 'crm', columnsDetected: {} };
  }

  const doctorRows = rows.map((row, i) => {
    const get = field => (colMap[field] ? String(row[colMap[field]] ?? '').trim() : '');

    const repRaw = leadingSegment(get('repName'));
    const repKey = repRaw ? normalizeRepName(repRaw) : '';
    const rep = repKey ? repByKey.get(repKey) : null;

    const doctorName = get('doctor');
    const areaRaw    = get('area');
    const areaMatch  = resolveArea(areaRaw, allAreas);
    const areaName   = areaMatch.area ? areaMatch.area.name : areaRaw;

    const rawItemName = get('item');
    const item = rawItemName ? matchItemByText(itemCtx, rawItemName) : null;
    const itemSuggestion = (!item && rawItemName) ? suggestItemMatch(itemCtx, rawItemName) : null;
    const itemName = item ? item.name : rawItemName; // الاسم القانوني حين يُطابَق
    const { lat, lng } = parseLocation(row, colMap);
    const dateVal = parseVisitDate(get('date'));

    return {
      _row: i + 2, // رقم صف الإكسل (1 = الترويسة)
      repName: repRaw, repId: rep?.id ?? null,
      doctorName, doctorId: null,
      specialty: get('specialty'),
      areaName, areaId: areaMatch.area?.id ?? null, rawAreaText: areaRaw,
      pharmacyName: get('pharmacy'),
      itemName, itemId: item?.id ?? null, rawItemName,
      itemSuggestionId: itemSuggestion?.id ?? null, itemSuggestionName: itemSuggestion?.name ?? null,
      date: toDateInput(dateVal) || '', time: toTimeInput(dateVal),
      feedback: mapFeedback(get('feedback')),
      notes: get('notes'), isDoubleVisit: false,
      lat, lng, geoCorrect: parseYesNo(get('correctGeo')),
    };
  }).filter(r => r.doctorName); // صف بلا اسم طبيب لا معنى لاستيراده كزيارة

  applyLooseRepFallback(doctorRows, looseRepIndex);
  markProvinceRows(doctorRows, provinceCtx);
  const { doctorNames } = await classifyNonProvince(doctorRows);
  return { doctorRows, pharmacyRows: [], repNames: repClassification, doctorNames, itemOptions, provinceRepIds, format: 'template', columnsDetected: colMap };
}

// ════════════════════════════════════════════════════════════════════════════
// COMMIT
// ════════════════════════════════════════════════════════════════════════════

/**
 * يحفظ صفوف زيارات الأطباء بعد مراجعة/تصحيح المستخدم: يُنشئ Doctor الناقص
 * (بنفس منطق تسجيل الزيارة اليدوي — إكمال الحقول الفارغة فقط لا استبدال
 * الموجود)، ثم DoctorVisit. صف بلا مندوب مؤكَّد (repId) يُتجاهل ويُذكر في
 * الأخطاء — لا نخمّن مندوباً.
 *
 * ⚠️ شاشة «الزيارات» لا تُبنى من DoctorVisit مباشرة — تُبنى من أطباء السيرفي
 * النشط ضمن نطاق المناطق (getScopedSurveyDoctors في surveyDoctors.js)، وتُلحق
 * بها الزيارات إن وُجدت (عبر masterSurveyDoctorId أو الاسم كبديل). فـDoctor
 * بلا ربط سيرفي (masterSurveyDoctorId=null) قد تُنشأ زيارته بنجاح في قاعدة
 * البيانات لكنها لن تظهر أبداً في تلك الشاشة. لذلك — تماماً كميزة «إضافة طبيب
 * جديد» الموجودة أصلاً (addCustomDoctor) — كل طبيب جديد هنا يُنشأ عبر السيرفي
 * أولاً (createSurveyDoctor) لا كصف Doctor مستقل.
 */
async function commitDoctorRows(rows, ownerUserId, user, importFileId, importBatchId = null) {
  const allAreas = await prisma.area.findMany({ where: APPROVED_AREA_WHERE, select: { id: true, name: true } });
  const areaByNorm = new Map(allAreas.map(a => [normalizeAreaName(a.name), a]));
  const linkedAreaIds = new Set(
    (await prisma.userAreaAssignment.findMany({ where: { userId: ownerUserId }, select: { areaId: true } }))
      .map(r => r.areaId)
  );
  // لحسم اسم الايتم نصاً إلى itemId: الاسم قد يكون مستخرجاً من حقل note أو
  // مكتوباً يدوياً في شبكة المراجعة، وDoctorVisit لا يخزّن إلا itemId.
  const itemCtx = await loadVisitItemCtx(user, ownerUserId);
  const rememberItem = itemLinkRememberer(user);

  // نفس السيرفي المضيف الذي تستعمله addCustomDoctor — أول سيرفي نشط ظاهر لهذا المالك.
  const hostSurvey = await prisma.masterSurvey.findFirst({
    where: {
      isActive: true,
      hiddenUsers: { none: { userId: ownerUserId } },
      ...(user?.officeId ? { hiddenOffices: { none: { officeId: user.officeId } } } : {}),
    },
    orderBy: { id: 'asc' },
    select: { id: true },
  });

  // أطباء السيرفي المتاحون لهذا المالك — لمطابقة طبيب موجود أصلاً بدل تكراره
  // كسجل سيرفي جديد منفصل بنفس الاسم.
  const visibleSurveys = await prisma.masterSurvey.findMany({
    where: { isActive: true, hiddenUsers: { none: { userId: ownerUserId } } },
    select: { id: true },
  });
  const surveyDoctorsAll = visibleSurveys.length
    ? await prisma.masterSurveyDoctor.findMany({
        where: { surveyId: { in: visibleSurveys.map(s => s.id) }, isActive: true },
        select: { id: true, name: true, areaName: true, specialty: true, pharmacyName: true },
      })
    : [];
  // روابط أسماء مؤكَّدة على مستوى السيرفي (MasterSurveyDoctorAlias) — سبق
  // تأكيدها إمّا من استيراد أطباء السيرفي (Super Admin) أو من استيراد زيارات
  // سابق لهذا الاسم. تُعتمد فوراً بلا عتبة نقاط: تأكيد بشري صريح أعلى ثقة من
  // أي تقدير آلي، وهذا ما يجعل تهجئة أكّدها السوبر أدمن مرة واحدة تُتعرَّف
  // عليها تلقائياً في كل استيراد زيارات لاحق بلا إعادة سؤال أحد.
  const surveyAliasByKey = await loadSurveyDoctorAliases(visibleSurveys.map(s => s.id));
  // عتبة تشابه مرتفعة عمداً (خطأ إملائي/مسافة بسيطة فقط) — هذا الربط تلقائي بلا
  // سؤال المستخدم (صف تجاوز مرحلة المطابقة التفاعلية بلا حسم — مثلاً تعديل يدوي
  // لاسم الطبيب في شبكة المراجعة)، فلا نخمّن عند أدنى التباس حقيقي؛ يبقى إنشاء
  // طبيب جديد أأمن من دمج شخصين مختلفين خطأً. يستعين بنفس محرك التطابق متعدد
  // الحقول (doctorMatchScore) المستخدم في المطابقة التفاعلية — الاسم أساساً،
  // والمنطقة/الاختصاص/الصيدلية ترجيحاً إضافياً.
  const FUZZY_THRESHOLD = 0.92;
  /** أفضل مرشّح من قائمة حسب doctorMatchScore، مع سياق الصف (منطقة/اختصاص/صيدلية) للترجيح. */
  const bestFuzzyMatch = (name, ctx, candidates, toFields) => {
    let best = null, bestScore = 0;
    for (const c of candidates) {
      const score = doctorMatchScore({ name, ...ctx }, toFields(c));
      if (score > bestScore) { bestScore = score; best = c; }
    }
    return bestScore >= FUZZY_THRESHOLD ? { match: best, fuzzy: true } : { match: null, fuzzy: false };
  };

  // فهارس بدل مسح كل الأطباء لكل صف (راجع buildDoctorNameIndex) — بترتيب المصفوفة
  // الأصلي نفسه، فأول/أفضل مرشّح هو نفسه كما في المسح الكامل. كل إضافة لاحقة
  // للمصفوفتين أثناء الحفظ تمرّ عبر track* كي يبقى الفهرس متزامناً معها.
  const makeDoctorLookup = (arr) => {
    const byId = new Map(), byCleanNorm = new Map(), index = buildDoctorNameIndex([]);
    const track = (d) => {
      if (!byId.has(d.id)) byId.set(d.id, d);
      const k = normalizeRepName(cleanDoctorName(d.name));
      if (!byCleanNorm.has(k)) byCleanNorm.set(k, []);
      byCleanNorm.get(k).push(d);
      index.add(d);
    };
    arr.forEach(track);
    return { byId, byCleanNorm, index, push: (d) => { arr.push(d); track(d); } };
  };
  const sdLookup = makeDoctorLookup(surveyDoctorsAll);

  const findSurveyDoctor = (name, ctx, allowFuzzy = true) => {
    if (surveyAliasByKey.has(doctorLinkKey(name, ctx.areaName))) {
      const aliasedId = surveyAliasByKey.get(doctorLinkKey(name, ctx.areaName));
      const doc = aliasedId ? sdLookup.byId.get(aliasedId) : null;
      return { match: doc ?? null, fuzzy: false };
    }
    // سميٌّ بمنطقة معارضة لمنطقة الصف ليس هو — لا يُربط (لا تامّاً ولا بالتشابه)،
    // وإلا ظهرت الزيارة تحت طبيب منطقة أخرى (سمير محمد رؤوف: حي الجهاد ↔ حي الجامعة).
    const inArea = d => !areasConflict(ctx.areaName, d.areaName);
    const nameNorm = normalizeRepName(cleanDoctorName(name));
    let cands = (sdLookup.byCleanNorm.get(nameNorm) ?? []).filter(inArea);
    if (cands.length === 0) {
      if (!allowFuzzy) return { match: null, fuzzy: false };
      return bestFuzzyMatch(name, ctx, sdLookup.index.candidatesFor(name).filter(inArea), d => ({ name: d.name, areaName: d.areaName, specialty: d.specialty, pharmacyName: d.pharmacyName }));
    }
    if (cands.length === 1) return { match: cands[0], fuzzy: false };
    const areaN = normalizeAreaName(ctx.areaName || '');
    return { match: cands.find(d => normalizeAreaName(d.areaName ?? '') === areaN) ?? cands[0], fuzzy: false };
  };

  // Doctor الموجودون أصلاً تحت هذا المالك — لتفادي إنشاء طبيب مكرّر لصف لاحق بنفس الاسم.
  const existingDoctors = await prisma.doctor.findMany({
    where: { userId: ownerUserId },
    select: { id: true, name: true, areaId: true, specialty: true, pharmacyName: true, masterSurveyDoctorId: true, area: { select: { name: true } } },
  });
  const exLookup = makeDoctorLookup(existingDoctors);
  const findExistingDoctor = (name, areaIdLocal, ctx) => {
    const inArea = d => !areasConflict(ctx.areaName, d.area?.name);
    const nameNorm = normalizeRepName(cleanDoctorName(name));
    let cands = (exLookup.byCleanNorm.get(nameNorm) ?? []).filter(inArea);
    if (cands.length === 0) return bestFuzzyMatch(name, ctx, exLookup.index.candidatesFor(name).filter(inArea), d => ({ name: d.name, areaName: d.area?.name ?? null, specialty: d.specialty, pharmacyName: d.pharmacyName }));
    if (areaIdLocal) return { match: cands.find(d => d.areaId === areaIdLocal) ?? cands[0], fuzzy: false };
    return { match: cands[0], fuzzy: false };
  };

  let imported = 0, skipped = 0;
  const errors = [];
  const doctorCache = new Map(); // "الاسم|areaId" → doctorId (يمنع تكرار الإنشاء لنفس الطبيب عبر صفوف الملف)
  const missingRepByName = new Map(); // اسم المندوب كما في الملف → عدد صفوفه المُهمَلة
  let unlinkedNote = false;
  let ambiguousAreaNote = false;

  for (const r of (Array.isArray(rows) ? rows : [])) {
    try {
      const doctorName = String(r?.doctorName ?? '').trim();
      if (!doctorName) { skipped++; continue; }
      // تُجمَّع باسم المندوب لا بسطر لكل صف: اسم واحد غير محسوم يعني مئات الصفوف،
      // فكانت رسائله تملأ سقف الأخطاء (30) وتُخفي كم فُقِد فعلاً ولمن.
      if (!r?.repId) {
        skipped++;
        const who = String(r?.repName || '').trim() || '(بلا اسم مندوب في الملف)';
        missingRepByName.set(who, (missingRepByName.get(who) ?? 0) + 1);
        continue;
      }

      let areaId = r.areaId ?? null;
      const areaName = String(r?.areaName ?? '').trim();
      if (!areaId && areaName) {
        const { areaId: resolvedAreaId, ambiguous } = await resolveCommitAreaId(areaName, { allAreas, areaByNorm, linkedAreaIds, ownerUserId });
        areaId = resolvedAreaId;
        if (ambiguous) ambiguousAreaNote = true;
      }
      // اسم المنطقة القانوني بعد الحسم — لا نص العنوان الحر («العيادة الثانية -
      // حي الجهاد») القادم أحياناً من عمود عنوان/مدينة في ملفات CRM. resolveCommitAreaId
      // قد يحسم المنطقة بنجاح حتى حين فشلت resolveArea وقت الاستخراج (مثلاً حين
      // تُنشأ المنطقة أثناء هذا الحفظ نفسه من صف سابق بنفس الاسم) — يُستعمل هنا
      // فقط لتسمية صف السيرفي الجديد إن أُنشئ لاحقاً، لا لمفتاح المطابقة
      // (ctx/doctorLinkKey) كي لا يتغيّر مفتاح الروابط المحفوظة مسبقاً لهذا النص.
      const resolvedAreaName = (areaId && allAreas.find(a => a.id === areaId)?.name) || areaName;

      let doctorId = r.doctorId ?? null;
      const cacheKey = `${doctorName.toLowerCase()}|${areaId ?? ''}`;
      if (!doctorId) doctorId = doctorCache.get(cacheKey) ?? null;

      const ctx = { areaName: areaName || null, specialty: r.specialty || '', pharmacyName: r.pharmacyName || '' };

      /**
       * يربط طبيباً موجوداً أصلاً بسجل سيرفي إن لم يكن مربوطاً (بلا هذا الربط لن
       * تظهر زياراته في شاشة «الزيارات»).
       *
       * قاعدة صارمة: اسم الطبيب في التطبيق لا يتغيّر أبداً بسبب ملف مستورد —
       * الاسم القادم من الملف مفتاح بحث/مطابقة فقط. لذلك يُنشأ سجل السيرفي (عند
       * الحاجة) باسم الطبيب كما هو مسجَّل في التطبيق، لا بالتهجئة القادمة من
       * الملف؛ وباقي الحقول (منطقة/اختصاص/صيدلية) تُؤخذ من التطبيق أولاً ولا
       * يُستعان بالملف إلا حين تكون فارغة عندنا.
       */
      const ensureSurveyLink = async (doc) => {
        if (!doc || doc.masterSurveyDoctorId) return;
        const appName = String(doc.name || '').trim() || doctorName;
        const appCtx = {
          areaName:     doc.area?.name   || areaName        || null,
          specialty:    doc.specialty    || r.specialty     || '',
          pharmacyName: doc.pharmacyName || r.pharmacyName  || '',
        };
        let sd = findSurveyDoctor(appName, appCtx).match;
        if (!sd && hostSurvey) {
          sd = await createSurveyDoctor(hostSurvey.id, {
            name: appName, specialty: appCtx.specialty || null,
            areaName: appCtx.areaName, pharmacyName: appCtx.pharmacyName || null,
          }, ownerUserId, null, { ensureArea: false });
          if (sd) sdLookup.push({
            id: sd.id, name: appName, areaName: appCtx.areaName,
            specialty: appCtx.specialty || null, pharmacyName: appCtx.pharmacyName || null,
          });
        }
        if (sd) {
          await prisma.doctor.update({ where: { id: doc.id }, data: { masterSurveyDoctorId: sd.id } });
          doc.masterSurveyDoctorId = sd.id;
        } else {
          unlinkedNote = true;
        }
      };

      if (!doctorId) {
        // اختار المستخدم صراحةً «ليس أياً منهم» → طبيب جديد فعلاً، بلا مطابقة تشابه
        // تعيده لأحد المرشَّحين الذين رفضهم (كان يحدث بعتبة 0.92، فلا يُنشأ الطبيب
        // ويُسأل عن نفس الاسم في كل رفع لاحق).
        const { match: matchedDoctor, fuzzy: matchedByFuzzy } = r.forceNewDoctor
          ? { match: null, fuzzy: false }
          : findExistingDoctor(doctorName, areaId, ctx);

        if (matchedDoctor) {
          doctorId = matchedDoctor.id;
          // مطابقة تشابه لا تطابق تام — لم يُتَح للمستخدم تأكيدها تفاعلياً (مثلاً
          // اسم عُدِّل يدوياً في شبكة المراجعة بعد مرحلة المطابقة) → تُحفظ كرابط
          // بحاجة مراجعة عند السوبر أدمن، وتُعتمد تلقائياً لملفات لاحقة بنفس الاسم.
          if (matchedByFuzzy) {
            await prisma.doctorNameLink.upsert({
              where:  { userId_fromKey: { userId: ownerUserId, fromKey: doctorLinkKey(doctorName, areaName) } },
              update: {},
              create: {
                userId: ownerUserId, fromKey: doctorLinkKey(doctorName, areaName), fromName: doctorName,
                areaName: areaName || null, doctorId, confidence: 'fuzzy', needsReview: true,
              },
            });
          }
          // موجود لكن غير مربوط بأي سيرفي بعد — اربطه بدل تركه يتيماً (لن يظهر
          // في شاشة الزيارات بلا هذا الربط)، مع الإبقاء على اسمه في التطبيق كما هو.
          await ensureSurveyLink(matchedDoctor);
        } else {
          // طبيب جديد بالكامل — يُنشأ عبر السيرفي أولاً كي يظهر في الزيارات/
          // الأطباء/الأرشيف، ثم صف Doctor المربوط به (نفس نمط addCustomDoctor).
          // صف حُسم في مرحلة المطابقة لطبيب سيرفي بعينه (surveyDoctorId) يُربط به
          // مباشرة بدل إعادة المطابقة بالاسم.
          const pinnedSd = r.surveyDoctorId ? sdLookup.byId.get(r.surveyDoctorId) : null;
          const sd = pinnedSd ?? findSurveyDoctor(doctorName, ctx, !r.forceNewDoctor).match ?? (hostSurvey
            ? await createSurveyDoctor(hostSurvey.id, {
                name: doctorName, specialty: r.specialty || null,
                areaName: resolvedAreaName || null, pharmacyName: r.pharmacyName || null,
              }, ownerUserId, null, { ensureArea: false })
            : null);
          if (!sd) unlinkedNote = true;

          const created = await prisma.doctor.create({
            data: {
              name: doctorName,
              specialty: r.specialty || null,
              pharmacyName: r.pharmacyName || null,
              areaId,
              userId: ownerUserId,
              masterSurveyDoctorId: sd?.id ?? null,
            },
          });
          doctorId = created.id;
          exLookup.push({
            id: created.id, name: doctorName, areaId,
            specialty: r.specialty || null, pharmacyName: r.pharmacyName || null,
            masterSurveyDoctorId: sd?.id ?? null, area: resolvedAreaName ? { name: resolvedAreaName } : null,
          });
          if (sd) sdLookup.push({ id: sd.id, name: doctorName, areaName: resolvedAreaName, specialty: r.specialty || null, pharmacyName: r.pharmacyName || null });
        }
        doctorCache.set(cacheKey, doctorId);
      } else {
        // طبيب محسوم مسبقاً (مطابقة أكّدها المستخدم، أو رابط اسم محفوظ، أو صف
        // سابق في الملف نفسه) — اسمه في التطبيق يبقى كما هو حرفياً؛ الملف يُضيف
        // زيارة فقط، ولا يُملأ من حقوله إلا ما كان فارغاً عندنا أصلاً.
        let doc = exLookup.byId.get(doctorId);
        if (!doc) {
          const fetched = await prisma.doctor.findUnique({
            where: { id: doctorId },
            select: { id: true, name: true, areaId: true, specialty: true, pharmacyName: true, masterSurveyDoctorId: true, area: { select: { name: true } } },
          });
          if (fetched) { doc = fetched; exLookup.push(fetched); }
        }
        // لا تُنسَخ أي قيمة من الملف إلى سجل الطبيب المؤكَّد — إلا الصيدلية حين
        // تكون فارغة عندنا: pharmacyFromFile تعني أن شبكة المراجعة عرضت قيمة
        // مستخرَجة من الملف (وليست بيانات طبيب مؤكَّدة) للمستخدم كي يراجعها
        // ويعدّلها/يمسحها؛ إبقاؤها في الصف عند الحفظ = تأكيد صريح منه، فتُحفظ.
        if (doc) {
          await ensureSurveyLink(doc);
          if (r.pharmacyFromFile && !doc.pharmacyName && r.pharmacyName) {
            await prisma.doctor.update({ where: { id: doc.id }, data: { pharmacyName: r.pharmacyName } });
            doc.pharmacyName = r.pharmacyName;
          }
        }
      }

      const dateVal = applyRowTime(parseVisitDate(r.date), r);
      const rowItemName = String(r?.itemName ?? '').trim();
      const resolvedItemId = r.itemId ?? (rowItemName ? matchItemByText(itemCtx, rowItemName)?.id ?? null : null);
      // itemId فارغ + اسم يُحسم الآن = تصحيح يدوي في شبكة المراجعة (المطابَق تلقائياً
      // يصل بـitemId محسوم) → يُتذكَّر كقاعدة توحيد؛ المطابقة الضبابية التلقائية لا تُثبَّت.
      if (!r.itemId && resolvedItemId) await rememberItem(r?.rawItemName, resolvedItemId);
      await prisma.doctorVisit.create({
        data: {
          doctorId,
          scientificRepId: r.repId,
          visitDate: dateVal ?? new Date(),
          itemId: resolvedItemId,
          // ايتم غير موجود في الكتالوج (مثل sycocetam) يُحفظ نصاً بدل أن يُفقد
          itemName: resolvedItemId ? null : (rowItemName || null),
          feedback: r.feedback || 'pending',
          notes: r.notes ? String(r.notes) : null,
          isDoubleVisit: !!r.isDoubleVisit,
          latitude:  Number.isFinite(r.lat) ? r.lat : null,
          longitude: Number.isFinite(r.lng) ? r.lng : null,
          geoCorrect: typeof r.geoCorrect === 'boolean' ? r.geoCorrect : null,
          userId: user.id,
          visitImportFileId: importFileId ?? null,
          visitImportBatchId: importBatchId ?? null,
        },
      });
      imported++;
    } catch (e) {
      skipped++;
      errors.push(`طبيب — صف ${r?._row ?? '?'}: ${e.message}`);
    }
  }

  for (const [name, count] of [...missingRepByName.entries()].sort((a, b) => b[1] - a[1])) {
    errors.push(`❌ «${name}» — ${count} زيارة طبيب لم تُحفَظ: اسم المندوب لم يُطابَق بحساب. أعد الرفع وطابِق الاسم في خطوة «طابِق أسماء المندوبين».`);
  }

  if (unlinkedNote) {
    errors.push('تنبيه: لا توجد قائمة سيرفي متاحة لهذا الحساب — بعض الأطباء الجدد أُنشئوا بلا ربط بالسيرفي ولن يظهروا في شاشة «الزيارات» حتى تُربط لاحقاً.');
  }
  if (ambiguousAreaNote) {
    errors.push('تنبيه: اسم منطقة في الملف يطابق أكثر من منطقة موجودة فعلاً (مثل نص يجمع منطقتين بـ"+") — بعض الأطباء استُوردوا بلا منطقة محسومة، راجعهم يدوياً.');
  }

  return { imported, skipped, errors };
}

/** نفس منطق commitDoctorRows لكن لِـ PharmacyVisit — pharmacyName نص حر بلا سجل رئيسي فيُحفظ كما هو. */
async function commitPharmacyRows(rows, ownerUserId, user, importFileId, importBatchId = null) {
  const allAreas = await prisma.area.findMany({ where: APPROVED_AREA_WHERE, select: { id: true, name: true } });
  const areaByNorm = new Map(allAreas.map(a => [normalizeAreaName(a.name), a]));
  const linkedAreaIds = new Set(
    (await prisma.userAreaAssignment.findMany({ where: { userId: ownerUserId }, select: { areaId: true } }))
      .map(r => r.areaId)
  );
  const itemCtx = await loadVisitItemCtx(user, ownerUserId);
  const rememberItem = itemLinkRememberer(user);

  let imported = 0, skipped = 0;
  const errors = [];
  const missingRepByName = new Map(); // راجع commitDoctorRows — تجميع لا سطر لكل صف
  let ambiguousAreaNote = false;

  for (const r of (Array.isArray(rows) ? rows : [])) {
    try {
      const pharmacyName = String(r?.pharmacyName ?? '').trim();
      if (!pharmacyName) { skipped++; continue; }
      if (!r?.repId) {
        skipped++;
        const who = String(r?.repName || '').trim() || '(بلا اسم مندوب في الملف)';
        missingRepByName.set(who, (missingRepByName.get(who) ?? 0) + 1);
        continue;
      }

      let areaId = r.areaId ?? null;
      const areaName = String(r?.areaName ?? '').trim();
      if (!areaId && areaName) {
        const { areaId: resolvedAreaId, ambiguous } = await resolveCommitAreaId(areaName, { allAreas, areaByNorm, linkedAreaIds, ownerUserId });
        areaId = resolvedAreaId;
        if (ambiguous) ambiguousAreaNote = true;
      }

      const dateVal = applyRowTime(parseVisitDate(r.date), r);
      const visit = await prisma.pharmacyVisit.create({
        data: {
          pharmacyName,
          areaId,
          areaName: areaId ? null : (areaName || null),
          scientificRepId: r.repId,
          visitDate: dateVal ?? new Date(),
          notes: r.notes ? String(r.notes) : null,
          isDoubleVisit: !!r.isDoubleVisit,
          latitude:  Number.isFinite(r.lat) ? r.lat : null,
          longitude: Number.isFinite(r.lng) ? r.lng : null,
          geoCorrect: typeof r.geoCorrect === 'boolean' ? r.geoCorrect : null,
          userId: user.id,
          visitImportFileId: importFileId ?? null,
          visitImportBatchId: importBatchId ?? null,
        },
      });
      // الايتم المستخرج من حقل note — PharmacyVisitItem يقبل itemId أو اسماً حراً،
      // فلا يُفقَد الايتم حتى لو لم يكن في كتالوج الحساب.
      const itemName = String(r?.itemName ?? '').trim();
      const itemId = r?.itemId ?? (itemName ? matchItemByText(itemCtx, itemName)?.id ?? null : null);
      if (!r?.itemId && itemId) await rememberItem(r?.rawItemName, itemId); // تصحيح يدوي فقط — راجع commitDoctorRows
      if (itemId || itemName) {
        await prisma.pharmacyVisitItem.create({
          data: {
            pharmacyVisitId: visit.id,
            itemId,
            itemName: itemId ? null : itemName,
          },
        });
      }
      imported++;
    } catch (e) {
      skipped++;
      errors.push(`صيدلية — صف ${r?._row ?? '?'}: ${e.message}`);
    }
  }

  for (const [name, count] of [...missingRepByName.entries()].sort((a, b) => b[1] - a[1])) {
    errors.push(`❌ «${name}» — ${count} زيارة صيدلية لم تُحفَظ: اسم المندوب لم يُطابَق بحساب. أعد الرفع وطابِق الاسم في خطوة «طابِق أسماء المندوبين».`);
  }

  if (ambiguousAreaNote) {
    errors.push('تنبيه: اسم منطقة في الملف يطابق أكثر من منطقة موجودة فعلاً (مثل نص يجمع منطقتين بـ"+") — بعض زيارات الصيدليات استُوردت بلا منطقة محسومة، راجعها يدوياً.');
  }

  return { imported, skipped, errors };
}

/**
 * نقطة الحفظ الموحّدة: تحفظ روابط أسماء المندوبين وأسماء الأطباء المؤكَّدة أولاً
 * (تُستعمل فوراً + تُطبَّق تلقائياً في الاستيرادات القادمة)، تُنشئ سجل
 * VisitImportFile واحداً لهذا الملف (يتيح لاحقاً تعطيل/حذف كل زياراته دفعة
 * واحدة من "الملفات المرفوعة")، ثم تستورد صفوف الأطباء والصيدليات معاً
 * (أي منهما قد يكون فارغاً حسب صيغة الملف) مربوطة به.
 */
export async function commitVisitsImport({ doctorRows = [], pharmacyRows = [], rememberRepLinks = [], rememberDoctorLinks = [], fileName = '', clientToken = '', source = 'excel', user }) {
  const ownerUserId = await resolveDocOwnerUserId(user.id);

  // حماية من الاستيراد المزدوج: الواجهة تعيد إرسال نفس الطلب حين تنقطع الشبكة
  // أو تنتهي مهلة البوّابة — وهما حالتان قد يكون الحفظ فيهما نجح فعلاً ولم يصل
  // الردّ. البصمة تحسم ذلك: إن وُجدت دفعة (أو ملف قديم) بنفسها فالعملية تمّت.
  const token = String(clientToken || '').trim() || null;
  if (token) {
    const prior = await prisma.visitImportBatch.findUnique({
      where: { clientToken: token },
      include: { _count: { select: { doctorVisits: true, pharmacyVisits: true } } },
    }) ?? await prisma.visitImportFile.findUnique({
      where: { clientToken: token },
      include: { _count: { select: { doctorVisits: true, pharmacyVisits: true } } },
    });
    if (prior) {
      return {
        alreadyImported: true,
        imported: prior._count.doctorVisits + prior._count.pharmacyVisits,
        skipped: 0,
        errors: ['ℹ️ هذه الدفعة كانت قد حُفظت فعلاً (انقطع الاتصال قبل وصول الردّ فقط) — لم تُكرَّر.'],
        doctor:   { imported: prior._count.doctorVisits, skipped: 0, errors: [] },
        pharmacy: { imported: prior._count.pharmacyVisits, skipped: 0, errors: [] },
      };
    }
  }

  if (rememberRepLinks.length) await saveRepNameLinks(user.id, rememberRepLinks);
  if (rememberDoctorLinks.length) await saveDoctorNameLinks(ownerUserId, rememberDoctorLinks);

  // قبل مسار الحفظ العادي وعلى التسلسل: يبني سيرفي المحافظات ويملأ doctorId/areaId
  // لصفوفها، فلا يصل ذلك المسار إليها إلا زيارة جاهزة للتسجيل.
  const provinceResult = await prepareProvinceVisitRows({ doctorRows, pharmacyRows, ownerUserId });

  // الملف التراكمي (2026-11-13): كل رفعة تنصهر في ملف واحد للمالك كدفعة مستقلة —
  // مثل ملف المبيعات التراكمي. الدفعة تُعطَّل/تُحذف وحدها من «الملفات المرفوعة».
  const { file: importFile, created: fileCreated } = await getOrCreateCumulativeVisitFile(ownerUserId, user.id);
  const batch = await prisma.visitImportBatch.create({
    data: {
      fileId: importFile.id, originalName: fileName?.trim() || 'ملف بدون اسم', userId: user.id, clientToken: token,
      source: ['excel', 'dofied', 'telegram'].includes(source) ? source : 'excel',
    },
  });

  const [doctorResult, pharmacyResult] = await Promise.all([
    commitDoctorRows(doctorRows, ownerUserId, user, importFile.id, batch.id),
    commitPharmacyRows(pharmacyRows, ownerUserId, user, importFile.id, batch.id),
  ]);

  const totalImported = doctorResult.imported + pharmacyResult.imported;
  // زيارات هذه الدفعة الموجودة سلفاً في رفعة مفعّلة أقدم — لأي حساب، لنفس المندوب —
  // لا تُعدّ مرة ثانية (مدير رفع زيارات مندوبيه، ثم رفع موظف المكتب ملف المكتب كاملاً).
  let duplicatesHidden = 0;
  if (totalImported > 0) {
    await recomputeVisitDuplicatesForReps(await repIdsOfImport({ batchId: batch.id }));
    const where = { visitImportBatchId: batch.id, isActive: false };
    const [d, p] = await Promise.all([prisma.doctorVisit.count({ where }), prisma.pharmacyVisit.count({ where })]);
    duplicatesHidden = d + p;
  }
  // لا نُبقي دفعة فارغة (كل الصفوف فشلت/تُجوهلت) — تُربك قائمة "الملفات المرفوعة".
  if (totalImported === 0) {
    await prisma.visitImportBatch.delete({ where: { id: batch.id } }).catch(() => {});
    if (fileCreated) await prisma.visitImportFile.delete({ where: { id: importFile.id } }).catch(() => {});
  } else if (doctorResult.imported > 0) {
    // استنتاج الفيدباك بالذكاء الاصطناعي لزيارات هذه الدفعة — لا يُنتظَر (fire-
    // and-forget): استجابة الاستيراد يجب أن تعود فوراً بصرف النظر عن مدة/نجاح
    // استدعاء Gemini، ولا يجوز لفشله إسقاط نجاح الاستيراد نفسه.
    runFeedbackInferenceForImportFile(importFile.id, batch.id).catch(err => {
      console.error('[doctor-visits-import] feedback AI inference failed:', err?.message || err);
    });
  }

  return {
    imported: totalImported - duplicatesHidden,
    duplicatesHidden,
    skipped:  doctorResult.skipped + pharmacyResult.skipped,
    errors:   [
      ...(provinceResult.provinceRows ? [`🗺️ سيرفي المحافظات: ${provinceResult.provinceRows} زيارة — أُضيف ${provinceResult.newDoctors} طبيب و${provinceResult.newPharmacies} صيدلية و${provinceResult.newAreas} منطقة جديدة (الأسماء المسجَّلة سابقاً لم تتكرر).`] : []),
      ...(duplicatesHidden ? [`ℹ️ ${duplicatesHidden} زيارة كانت مرفوعة سابقاً (منك أو من حساب آخر لنفس المندوب) — لم تُكرَّر.`] : []),
      ...provinceResult.errors, ...doctorResult.errors, ...pharmacyResult.errors,
    ].slice(0, 30),
    doctor:   doctorResult,
    pharmacy: pharmacyResult,
  };
}

/** الملف التراكمي للمالك — الأقدم إن وُجد أكثر من واحد (سباق رفعتين متزامنتين). */
export async function getOrCreateCumulativeVisitFile(ownerUserId, uploaderUserId) {
  const existing = await prisma.visitImportFile.findFirst({
    where: { ownerUserId, isCumulative: true }, orderBy: { id: 'asc' },
  });
  if (existing) return { file: existing, created: false };
  const file = await prisma.visitImportFile.create({
    data: { originalName: 'ملف الزيارات التراكمي', userId: uploaderUserId, ownerUserId, isCumulative: true },
  });
  return { file, created: true };
}

/**
 * دمج الملفات المستقلة القديمة للمالك في ملفه التراكمي (مثل «دمج» ملفات المبيعات):
 * كل ملف قديم يصير دفعة باسمه وتاريخ رفعه ورافعه وحالة تفعيله (معطَّل يبقى
 * معطَّلاً)، وزياراته تنتقل كما هي بلا حذف. ملف تراكمي ثانٍ (سباق نادر) يُدمج
 * أيضاً بدفعاته. ثم يُعاد حساب التكرار لمندوبيها.
 */
export async function mergeVisitImportFilesForOwner(ownerUserId, actingUserId) {
  const files = await prisma.visitImportFile.findMany({
    where: { ownerUserId }, orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    select: { id: true, originalName: true, isActive: true, createdAt: true, userId: true, clientToken: true, isCumulative: true },
  });
  const cumulative = files.find(f => f.isCumulative);
  const toMerge = files.filter(f => f.id !== cumulative?.id);
  if (!toMerge.length) return { merged: 0 };
  const { file: target } = cumulative ? { file: cumulative } : await getOrCreateCumulativeVisitFile(ownerUserId, actingUserId);

  const repIds = new Set();
  let movedVisits = 0;
  for (const f of toMerge) {
    for (const id of await repIdsOfImport({ fileId: f.id })) repIds.add(id);
    await prisma.$transaction(async (tx) => {
      if (f.isCumulative) {
        // دفعات ملف تراكمي آخر: تنتقل كما هي؛ تعطيل ملفها يُورَّث لكل دفعة
        if (!f.isActive) await tx.visitImportBatch.updateMany({ where: { fileId: f.id }, data: { isActive: false } });
        await tx.visitImportBatch.updateMany({ where: { fileId: f.id }, data: { fileId: target.id } });
        for (const model of ['doctorVisit', 'pharmacyVisit']) {
          const r = await tx[model].updateMany({ where: { visitImportFileId: f.id }, data: { visitImportFileId: target.id } });
          movedVisits += r.count;
        }
      } else {
        // البصمة تنتقل للدفعة كي يبقى منع الإرسال المزدوج يعمل لهذه الرفعة
        if (f.clientToken) await tx.visitImportFile.update({ where: { id: f.id }, data: { clientToken: null } });
        const batch = await tx.visitImportBatch.create({
          data: {
            fileId: target.id, originalName: f.originalName, source: 'merged', isActive: f.isActive,
            userId: f.userId, clientToken: f.clientToken, createdAt: f.createdAt,
          },
        });
        for (const model of ['doctorVisit', 'pharmacyVisit']) {
          const r = await tx[model].updateMany({
            where: { visitImportFileId: f.id },
            data: { visitImportFileId: target.id, visitImportBatchId: batch.id },
          });
          movedVisits += r.count;
        }
      }
      await tx.visitImportFile.delete({ where: { id: f.id } });
    }, { timeout: 120_000 });
  }
  // التراكمي أقدم من كل دفعاته (ترتيب العرض فقط — الأقدمية في الحساب بالدفعة)
  const oldest = toMerge[0].createdAt;
  if (oldest < target.createdAt) await prisma.visitImportFile.update({ where: { id: target.id }, data: { createdAt: oldest } });
  await recomputeVisitDuplicatesForReps([...repIds]);
  return { merged: toMerge.length, movedVisits, fileId: target.id };
}

/**
 * إعادة ربط لمرة واحدة (سكربت يدوي — scripts/relink-visit-items.js): زيارات
 * استُوردت قبل اعتماد محرّك itemResolver هنا فحُفظ ايتمها نصاً خاماً (itemName)
 * رغم وجوده في كتالوج الشركة. تُطابَق الآن بنفس matchItemByText وتُربط بـitemId
 * ويُصفَّر النص، فتعرضها كل الشاشات بالاسم القانوني الواحد. ما لا يُطابَق يبقى نصاً.
 */
export async function relinkVisitItemsToCatalog({ onProgress } = {}) {
  const [docVisits, pharmItems] = await Promise.all([
    prisma.doctorVisit.findMany({
      where: { itemId: null, itemName: { not: null } },
      select: { id: true, itemName: true, userId: true },
    }),
    prisma.pharmacyVisitItem.findMany({
      where: { itemId: null, itemName: { not: null } },
      select: { id: true, itemName: true, pharmacyVisit: { select: { userId: true } } },
    }),
  ]);

  const ctxByUser = new Map();
  const ctxFor = async (userId) => {
    const key = userId ?? 0;
    if (!ctxByUser.has(key)) {
      const ownerUserId = userId ? await resolveDocOwnerUserId(userId) : null;
      ctxByUser.set(key, await loadVisitItemCtx({ id: userId }, ownerUserId ?? userId));
    }
    return ctxByUser.get(key);
  };

  let docLinked = 0, pharmLinked = 0;
  for (const v of docVisits) {
    const item = matchItemByText(await ctxFor(v.userId), v.itemName);
    if (!item) continue;
    await prisma.doctorVisit.update({ where: { id: v.id }, data: { itemId: item.id, itemName: null } });
    docLinked++;
    onProgress?.({ docLinked, pharmLinked });
  }
  for (const pi of pharmItems) {
    const item = matchItemByText(await ctxFor(pi.pharmacyVisit?.userId ?? null), pi.itemName);
    if (!item) continue;
    await prisma.pharmacyVisitItem.update({ where: { id: pi.id }, data: { itemId: item.id, itemName: null } });
    pharmLinked++;
    onProgress?.({ docLinked, pharmLinked });
  }
  return { docSeen: docVisits.length, docLinked, pharmSeen: pharmItems.length, pharmLinked };
}
