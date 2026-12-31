// مَن من المناديب يغطي كل منطقة؟ حساب خالص بلا قاعدة بيانات (scripts/test-area-coverage.mjs).
import { normalizeAreaName } from './itemResolver.js';

/**
 * @param {{id:number,name:string,parentId?:number|null,provinceId?:number|null,subProvinceId?:number|null}[]} areas كل صفوف Area
 * @param {{name:string,areaIds:number[],provinceIds:number[],subProvinceIds:number[]}[]} reps
 * @returns {Record<number,string[]>} areaId ← أسماء المناديب. المنطقة الغائبة = بلا مندوب.
 * المطابقة بالاسم المطبَّع لا بالمعرّف: للاسم الواحد أكثر من صف Area (صف لكل حساب).
 */
export function areaHolders(areas, reps) {
  const key = new Map(areas.map(a => [a.id, normalizeAreaName(a.name)]));
  const byKey = new Map(); // norm -> Set<اسم>
  for (const rep of reps) {
    const ids = new Set(rep.areaIds), prov = new Set(rep.provinceIds), sub = new Set(rep.subProvinceIds);
    const direct = new Set(areas
      .filter(a => ids.has(a.id) || (a.provinceId != null && prov.has(a.provinceId)) || (a.subProvinceId != null && sub.has(a.subProvinceId)))
      .map(a => a.id));
    // الرئيسية تشمل فرعياتها (نفس withChildAreas)
    for (const a of areas) {
      if (!direct.has(a.id) && !(a.parentId && direct.has(a.parentId))) continue;
      const k = key.get(a.id);
      if (!byKey.has(k)) byKey.set(k, new Set());
      byKey.get(k).add(rep.name);
    }
  }
  const out = {};
  for (const a of areas) {
    const names = byKey.get(key.get(a.id));
    if (names) out[a.id] = [...names].sort((x, y) => x.localeCompare(y, 'ar'));
  }
  return out;
}
