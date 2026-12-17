/** داخل نافذة دمج الصيدليات: جمع سجلات الطبيب المكرر عندها، طبيب بعد طبيب، لتُدمج في الحفظ نفسه. */
import type { Entry } from '../pages/RepFieldSurveyPage';
import SurveyDistances from './SurveyDistances';
import { mapsUrl, normName } from '../lib/surveyFormat';

/** name = null: لم يكتب المستخدم اسماً، فيُعتمد الأكمل. آخر مجموعة هي التي يحدد فيها الآن. */
export interface DoctorGroup { ids: number[]; name: string | null; area?: string }
export interface DoctorMerge { ids: number[]; keepId: number; name: string; areaName: string; specialty?: string }

const membersOf = (g: DoctorGroup, doctors: Entry[]) => doctors.filter(d => g.ids.includes(d.id));
const nameOf = (g: DoctorGroup, m: Entry[]) => g.name ?? m.reduce((a, d) => (d.name.length > a.length ? d.name : a), '');
const specsOf = (m: Entry[]) => [...new Set(m.map(d => d.specialty?.trim()).filter(Boolean) as string[])];

const areasOf = (m: Entry[]) => [...new Set(m.map(d => d.areaName?.trim()).filter(Boolean) as string[])];
/** ما اختاره المستخدم، وإلا منطقة صاحب الاسم المعتمد */
const areaOf = (g: DoctorGroup, m: Entry[]) => (g.area && areasOf(m).includes(g.area) ? g.area : (m.find(d => d.name === nameOf(g, m).trim()) ?? m[0]).areaName);

/** المجموعات الصالحة للإرسال (سجلان فأكثر) */
export function doctorMerges(groups: DoctorGroup[], doctors: Entry[]): DoctorMerge[] {
  return groups.flatMap(g => {
    const m = membersOf(g, doctors), name = nameOf(g, m).trim();
    if (m.length < 2) return [];
    const areaName = areaOf(g, m);
    const keep = m.find(d => d.name === name && d.areaName === areaName) ?? m.find(d => d.name === name) ?? m[0];
    return [{ ids: m.map(d => d.id), keepId: keep.id, name, areaName, specialty: keep.specialty || specsOf(m)[0] }];
  });
}

export default function SurveyDoctorGroups({ doctors, groups, onChange }: { doctors: Entry[]; groups: DoctorGroup[]; onChange: (g: DoctorGroup[]) => void }) {
  const closed = groups.slice(0, -1), active = groups[groups.length - 1];
  const taken = new Set(closed.flatMap(g => g.ids));
  const free = doctors.filter(d => !taken.has(d.id)).sort((a, b) => normName(a.name).localeCompare(normName(b.name), 'ar'));
  const current = membersOf(active, free);
  const toggle = (id: number) => onChange([...closed, { ...active, ids: active.ids.includes(id) ? active.ids.filter(x => x !== id) : [...active.ids, id] }]);
  // الاسم نفسه بلا تعارض في الاختصاص — يُجمع بضغطة، لا تلقائياً
  const byName = new Map<string, Entry[]>();
  for (const d of free) if (!active.ids.includes(d.id)) byName.set(normName(d.name), [...(byName.get(normName(d.name)) ?? []), d]);
  const exact = [...byName.values()].filter(l => l.length > 1 && specsOf(l).length < 2);
  const specs = specsOf(current), areas = areasOf(current);

  return (
    <div className="rfs-merge-rows">
      <div><b>الأطباء ({doctors.length})</b> <span className="rfs-muted">حدد سجلات الطبيب الواحد لتُدمج مع الصيدليات في الحفظ نفسه.</span></div>
      {exact.length > 0 && <button type="button" className="btn btn--secondary btn--sm rfs-merge-add" onClick={() => onChange([...closed, ...exact.map(l => ({ ids: l.map(d => d.id), name: null })), active])}>جمع المتطابقين بالاسم ({exact.length}): {exact.map(l => l[0].name).join('، ')}</button>}
      {closed.map(g => {
        const m = membersOf(g, doctors);
        return m.length > 1 && (
          <div key={g.ids.join()} className="rfs-merge-row is-on">
            <span className="rfs-merge-ph"><span><b>{nameOf(g, m)}</b><small>{areaOf(g, m)} · {m.length} سجلات: {m.map(d => `${d.name} (${d.repName ?? '—'})`).join('، ')}</small></span></span>
            <button type="button" className="btn btn--secondary btn--sm" onClick={() => onChange(groups.filter(x => x !== g))}>فك</button>
          </div>
        );
      })}
      {free.map(d => (
        <div key={d.id} className={`rfs-merge-row${active.ids.includes(d.id) ? ' is-on' : ''}`}>
          <label className="rfs-merge-ph">
            <input type="checkbox" className="rfs-pick" checked={active.ids.includes(d.id)} onChange={() => toggle(d.id)} />
            <span><b>{d.name}</b><small>{[d.specialty, d.areaName, d.repName].filter(Boolean).join(' · ')}</small></span>
          </label>
          {current.length > 1 && active.ids.includes(d.id) && d.name !== nameOf(active, current) && <button type="button" className="btn btn--secondary btn--sm" onClick={() => onChange([...closed, { ...active, name: d.name }])}>اعتماد اسمه</button>}
          <a href={mapsUrl(d.latitude, d.longitude)} target="_blank" rel="noreferrer">عرض</a>
        </div>
      ))}
      {current.length > 1 && <>
        <SurveyDistances entries={current} label="البعد بين الطبيبين المحددين" />
        <div className="rfs-form-grid">
          <label>الاسم النهائي للطبيب<input className="form-input" value={nameOf(active, current)} maxLength={200} onChange={e => onChange([...closed, { ...active, name: e.target.value }])} /></label>
          {areas.length > 1 && <label>منطقة الطبيب<select className="form-input" value={areaOf(active, current)} onChange={e => onChange([...closed, { ...active, area: e.target.value }])}>{areas.map(a => <option key={a}>{a}</option>)}</select></label>}
        </div>
        {specs.length > 1 && <div className="rfs-merge-warn">⚠ اختصاصات المحددين مختلفة: {specs.join('، ')} — تأكد أنه طبيب واحد.</div>}
        {free.length - current.length > 1 && <button type="button" className="btn btn--secondary btn--sm rfs-merge-add" onClick={() => onChange([...groups, { ids: [], name: null }])}>+ طبيب مكرر آخر</button>}
      </>}
    </div>
  );
}
