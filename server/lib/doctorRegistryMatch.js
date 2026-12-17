// ════════════════════════════════════════════════════════════════════════════
// doctorRegistryMatch.js — مطابقة أطباء «قاعدة الزبائن» (حساب صِرف بلا قاعدة بيانات)
// الطبيب الواحد = الاسم نفسه بعد التطبيع + (المنطقة نفسها أو الصيدلية نفسها) + اختصاص لا
// يتعارض. «احمد علي» أسنان و«احمد علي» باطنية في منطقة واحدة شخصان حتى يقرر المستخدم.
// ════════════════════════════════════════════════════════════════════════════
import { normalizeRepName } from './repNameMatch.js';
import { cleanDoctorName, doctorMatchScore } from './surveyDoctors.js';
import { canonicalSpecialty } from './doctorSpecialties.js';
import { areaRelation, makeRootOf } from './clientMatch.js';

export const doctorKey = (name) => normalizeRepName(cleanDoctorName(name));
const specialtyKey = (s) => (s ? canonicalSpecialty(s) ?? (normalizeRepName(s) || null) : null);

/** entry = { id, key, ref, spec, clients: Set } */
export function doctorEntry(id, { name, specialty }, ref, clients = []) {
  return { id, key: doctorKey(name), ref, spec: specialtyKey(specialty), clients: new Set(clients) };
}
export function buildDoctorIndex(doctors) {
  const byId = new Map(doctors.map(d => [d.id, d]));
  return { byId, rootOf: makeRootOf(byId), byKey: new Map() };
}
export function addDoctorEntry(index, e) {
  if (!e.key) return;
  const l = index.byKey.get(e.key);
  if (l) l.push(e); else index.byKey.set(e.key, [e]);
}

const shares = (a, b) => { for (const x of a) if (b.has(x)) return true; return false; };
export function samePerson(a, b) {
  if (a.key !== b.key || (a.spec && b.spec && a.spec !== b.spec)) return false;
  if (shares(a.clients, b.clients)) return true;
  const rel = areaRelation(a.ref, b.ref);
  if (rel !== 'same' && rel !== 'related') return false;
  if (a.ref.vague && b.ref.vague) return false; // بلا منطقة محددة ولا صيدلية مشتركة: لا دليل
  return a.key.includes(' ') || (!!a.spec && a.spec === b.spec); // «د. احمد» وحدها لا تكفي
}

/**
 * @param rows [{ source, refId, name, specialty, areaName, ref, clients }]
 * @returns {{ links: [{source, refId, doctorId}], creates: [{name, specialty, areaName, source, refs}] }}
 */
export function planDoctors(index, rows) {
  const links = [], creates = [], byTmp = new Map();
  let tmp = -1;
  for (const r of rows) {
    const e = doctorEntry(0, r, r.ref, r.clients);
    if (e.key.replace(/[^\p{L}]/gu, '').length < 2) continue;
    const same = (index.byKey.get(e.key) ?? []).map(x => ({ x, id: index.rootOf(x.id)?.id })).filter(h => h.id != null);
    // من عُرف اختصاصه من سجل آخر لا يُخلط باختصاص غيره ولو خلا السجل المطابق من الاختصاص
    const clash = new Set(same.filter(h => h.x.spec && e.spec && h.x.spec !== e.spec).map(h => h.id));
    let id = same.find(h => !clash.has(h.id) && samePerson(h.x, e))?.id ?? null;
    if (id == null) {
      id = tmp--;
      const c = { name: cleanDoctorName(r.name).replace(/\s+/g, ' '), specialty: r.specialty?.trim() || null, areaName: r.areaName?.trim() || null, source: r.source, refs: [] };
      index.byId.set(id, { id, mergedIntoId: null });
      byTmp.set(id, c); creates.push(c);
    }
    addDoctorEntry(index, { ...e, id });
    if (id < 0) byTmp.get(id).refs.push({ source: r.source, refId: r.refId });
    else links.push({ source: r.source, refId: r.refId, doctorId: id });
  }
  return { links, creates };
}

/** views = [{ id, name, specialty, areaName, ref, clientIds: [], notSameIds }] — أزواج في الصيدلية نفسها أو المنطقة نفسها */
export function findDoctorDuplicates(views, { limit = 500 } = {}) {
  const groups = new Map();
  const put = (k, v) => { const l = groups.get(k); if (l) l.push(v); else groups.set(k, [v]); };
  for (const v of views) {
    for (const c of v.clientIds) put(`c${c}`, v);
    // داخل المنطقة لا تُقارن إلا الأسماء المشتركة بأول كلمة
    const first = doctorKey(v.name).split(' ')[0];
    if (first && !v.ref.vague) put(`a${v.ref.key}|${first}`, v);
  }
  const seen = new Set(), out = [];
  for (const list of groups.values()) {
    for (let i = 0; i < list.length; i++) for (let j = i + 1; j < list.length; j++) {
      const a = list[i], b = list[j];
      const pair = a.id < b.id ? `${a.id}|${b.id}` : `${b.id}|${a.id}`;
      if (a.id === b.id || seen.has(pair)) continue;
      seen.add(pair);
      if (a.notSameIds.includes(b.id) || b.notSameIds.includes(a.id)) continue;
      const score = doctorMatchScore({ name: a.name }, { name: b.name });
      const sameClient = a.clientIds.some(c => b.clientIds.includes(c));
      if (score < (sameClient ? 0.7 : 0.85)) continue;
      const sa = specialtyKey(a.specialty), sb = specialtyKey(b.specialty);
      const clash = !!sa && !!sb && sa !== sb;
      out.push({ a: a.id, b: b.id, score: Math.round(score * 100) / 100, sameClient, clash, sure: sameClient && !clash && score >= 0.97 });
    }
  }
  return out.sort((x, y) => y.sure - x.sure || x.clash - y.clash || y.score - x.score).slice(0, limit);
}
