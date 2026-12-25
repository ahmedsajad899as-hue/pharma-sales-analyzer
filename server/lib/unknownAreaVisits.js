// ════════════════════════════════════════════════════════════════════════════
// unknownAreaVisits.js — خانة «منطقة غير معلومة» في تحليل الزيارات (طلب المستخدم 2026-12-25).
// زيارة نص منطقتها غير موجود في النظام تظهر في هذه الخانة عند مندوبها. لا شيء يُخزَّن:
// الحكم وقت القراءة، فحين يضيف السوبر أدمن المنطقة أو يربط الاسم أو يدمجه تنتقل الزيارة
// إلى بطاقة منطقتها، والتراجع عن الربط يعيدها.
// ════════════════════════════════════════════════════════════════════════════
import { buildKnownAreaLookup } from './areaResolver.js';
import { normalizeAreaName } from './itemResolver.js';
import { BAGHDAD_PROVINCE } from './pharmacyRep.js';

export const UNKNOWN_AREA = 'منطقة غير معلومة';
export const UNKNOWN_AREA_ID = -1; // الواجهة تفتح البطاقات بالمعرّف، و null محجوز لمنطقة بلا صف
const NO_AREA_KEY = normalizeAreaName('غير محدد');

/** مناطق بغداد (أو بلا محافظة) — وحدها تُطابَق بها زيارة بلا areaId. */
export const BAGHDAD_AREAS = { OR: [{ provinceId: null }, { province: { name: BAGHDAD_PROVINCE } }] };

/**
 * general = زيارة/طبيب بلا areaId: نصّها من ملفات بغداد (زيارات المحافظات تُحسم منطقتها عند
 * الرفع)، فلا تُنسب لمنطقة محافظة تحمل الاسم نفسه («حي الجمعية» ← الجمعية بكربلاء).
 * @returns {Promise<(name: string|null, general?: boolean) => {id:number,name:string}|null>} null = غير معلومة
 */
export async function loadVisitAreaLookup() {
  const [any, baghdad] = await Promise.all([buildKnownAreaLookup(), buildKnownAreaLookup({ where: BAGHDAD_AREAS })]);
  return (name, general = false) => {
    const key = normalizeAreaName(String(name ?? '').trim());
    if (!key || key === NO_AREA_KEY) return null;
    return (general ? baghdad : any)(name);
  };
}

/** منطقة زيارة طبيب: نص السيرفي أولاً، وإلا المنطقة المحسومة على صف الطبيب. */
export const doctorVisitArea = (doctor, areaOf) =>
  areaOf(doctor?.masterSurveyDoctor?.areaName, !doctor?.area) ?? areaOf(doctor?.area?.name);

/** منطقة زيارة صيدلية: المحسومة على الصف، وإلا نصّها. */
export const pharmacyVisitArea = (visit, areaOf) =>
  (visit.area ? areaOf(visit.area.name) : areaOf(visit.areaName, true));

/**
 * يوزّع زيارات الأطباء التي لم تُلصق بطبيب من مناطق النطاق: في بطاقة منطقتها (areaMap تُعدَّل)
 * أو في خانة «غير معلومة». الباقي `hidden`: طبيب معطَّل، أو غير مربوط بالسيرفي ومنطقته معروفة.
 * @param {Array} visits عناصر buildVisitOverlay().all
 */
export function placeOutOfScopeVisits(visits, areaMap, areaOf) {
  const hidden = [];
  let unknown = null;
  const docs = new Map(); // المجموعة|الطبيب → صف الطبيب
  for (const v of visits) {
    const { entry, doctor, ...plain } = v;
    const area = doctorVisitArea(doctor, areaOf);
    const surveyId = doctor?.masterSurveyDoctorId ?? null;
    if (!doctor || (surveyId != null && doctor.masterSurveyDoctor?.isActive === false) || (area && surveyId == null)) {
      hidden.push(plain);
      continue;
    }
    let group;
    if (area) {
      const key = normalizeAreaName(area.name);
      if (!areaMap.has(key)) areaMap.set(key, { id: area.id, name: area.name, doctors: [] });
      group = areaMap.get(key);
    } else {
      group = unknown ??= { id: UNKNOWN_AREA_ID, name: UNKNOWN_AREA, doctors: [] };
    }
    // سالب = بلا صف سيرفي (لا تعديل ولا أمنية عليه في الواجهة)
    const id = surveyId ?? -doctor.id;
    const docKey = `${group.id}|${id}`;
    let doc = docs.get(docKey);
    if (!doc) {
      doc = {
        id, name: doctor.name, specialty: doctor.specialty ?? null, pharmacyName: doctor.pharmacyName ?? null,
        className: null, area: area ? { id: area.id, name: area.name } : null, rawArea: area ? undefined : (v.areaName?.trim() || null),
        targetItem: null, isActive: true, visited: true, isWriting: false, visits: [],
      };
      docs.set(docKey, doc);
      group.doctors.push(doc);
    }
    doc.visits.push(entry);
    if (entry.feedback === 'writing') doc.isWriting = true;
  }
  return { hidden, unknown };
}
