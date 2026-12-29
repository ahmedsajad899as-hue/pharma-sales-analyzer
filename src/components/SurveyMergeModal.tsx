/** دمج عدة سجلات من سيرفي المندوب في اسم واحد: يختار المستخدم الاسم والمنطقة والموقع، والباقي يُجمع. */
import { useMemo, useState } from 'react';
import type { Entry } from '../pages/RepFieldSurveyPage';
import { fmtMeters, fmtShortDate, metersBetween, newestPlace } from '../lib/surveyFormat';
import SurveyDistances from './SurveyDistances';
import SurveyDoctorGroups, { doctorMerges, type DoctorGroup, type DoctorMerge } from './SurveyDoctorGroups';

const FAR_M = 300;
const uniq = (l: (string | null | undefined)[]) => [...new Set(l.map(x => x?.trim()).filter(Boolean) as string[])];

/** differentIds: ما بقي في بطاقة «الأسماء المتشابهة» بلا تحديد، أي أسماء أخرى غير المدموج */
export interface MergeChoice { ids: number[]; differentIds?: number[]; keepId: number; name: string; areaName: string; locationId: number; specialty?: string; pharmacies?: { name: string; names: string[]; ids: number[]; keepId?: number; areaName?: string }; doctors?: DoctorMerge[] }

export default function SurveyMergeModal({ rows, doctorsOf, pharmaciesOf, onRemove, onClose, onMerge }: {
  rows: Entry[]; doctorsOf: (pharmacyId: number) => Entry[]; pharmaciesOf: (doctors: Entry[]) => { name: string; entry?: Entry }[];
  onRemove: (id: number) => void; onClose: () => void; onMerge: (choice: MergeChoice) => void;
}) {
  const isDoctor = rows[0].kind === 'doctor';
  // الأحدث موقعاً هو الافتراضي
  const best = useMemo(() => newestPlace(rows), [rows]);
  const [name, setName] = useState(rows[0].name);
  const [areaName, setArea] = useState(rows[0].areaName);
  const [locationId, setLocation] = useState(best.id);
  const specialties = uniq(rows.map(r => r.specialty));
  const [specialty, setSpecialty] = useState(specialties[0] ?? '');
  const [err, setErr] = useState('');
  const place = rows.find(r => r.id === locationId) ?? best;
  const areas = uniq(rows.map(r => r.areaName));
  const spread = Math.max(...rows.map(r => metersBetween(place, r)));
  const gathered = isDoctor ? uniq(rows.flatMap(r => r.nearPharmacies)) : uniq(rows.flatMap(r => doctorsOf(r.id).map(d => d.name)));
  // صيدليات الأطباء المدموجين: ما يحدده المستخدم منها يُدمج معهم في الحفظ نفسه
  const pharmacies = isDoctor ? pharmaciesOf(rows).map(p => ({ ...p, key: p.entry ? `#${p.entry.id}` : p.name })) : [];
  const [phPicked, setPhPicked] = useState<Set<string>>(new Set());
  const [phTyped, setPhTyped] = useState<string | null>(null);
  const phRows = pharmacies.filter(p => phPicked.has(p.key));
  const phName = phTyped ?? phRows.reduce((a, p) => (p.name.length > a.length ? p.name : a), ''); // الأكمل هو الافتراضي
  const phEntries = phRows.flatMap(p => p.entry ?? []);
  const phShown = phEntries.length > 1 ? phEntries : pharmacies.flatMap(p => p.entry ?? []);
  const phSpread = phEntries.length > 1 ? Math.max(...phEntries.map(e => metersBetween(phEntries[0], e))) : 0;
  const phAreas = uniq(phEntries.map(e => e.areaName));
  const [phAreaPick, setPhArea] = useState<string | null>(null);
  const phNamed = phEntries.find(e => e.name === phName.trim()) ?? phEntries[0];
  const phArea = phAreaPick && phAreas.includes(phAreaPick) ? phAreaPick : phNamed?.areaName;
  const togglePh = (key: string) => setPhPicked(s => { const n = new Set(s); if (!n.delete(key)) n.add(key); return n; });
  // وبالعكس: أطباء الصيدليات المدموجة، ومنهم المكرر
  const doctors = isDoctor ? [] : [...new Map(rows.flatMap(r => doctorsOf(r.id)).map(d => [d.id, d])).values()];
  const [groups, setGroups] = useState<DoctorGroup[]>([{ ids: [], name: null }]);
  const docMerges = doctorMerges(groups, doctors);
  const notes = uniq(rows.map(r => r.notes));
  const warnings = [
    spread > FAR_M && `بين مواقع هذه السجلات حتى ${spread.toLocaleString('en-US')} متر — تأكد أنها ${isDoctor ? 'لطبيب واحد' : 'صيدلية واحدة'}.`,
    areas.length > 1 && `السجلات في مناطق مختلفة: ${areas.join('، ')}.`,
    phSpread > FAR_M && `بين مواقع الصيدليات المحددة حتى ${phSpread.toLocaleString('en-US')} متر — تأكد أنها صيدلية واحدة.`,
    phAreas.length > 1 && `الصيدليات المحددة في مناطق مختلفة: ${phAreas.join('، ')}.`,
    specialties.length > 1 && `الاختصاصات مختلفة: ${specialties.join('، ')}.`,
  ].filter(Boolean) as string[];

  const save = () => {
    if (!name.trim()) { setErr('اكتب الاسم النهائي.'); return; }
    if (phRows.length > 1 && !phName.trim()) { setErr('اكتب الاسم النهائي للصيدلية.'); return; }
    if (docMerges.some(g => !g.name)) { setErr('اكتب الاسم النهائي للطبيب.'); return; }
    const phKeep = phEntries.find(e => e.name === phName.trim() && e.areaName === phArea) ?? phNamed;
    const keepId = (rows.find(r => r.name === name && r.areaName === areaName) ?? rows.find(r => r.name === name) ?? rows[0]).id;
    onMerge({ ids: rows.map(x => x.id), keepId, name: name.trim(), areaName, locationId, ...(isDoctor && specialty ? { specialty } : {}),
      ...(phRows.length > 1 ? { pharmacies: { name: phName.trim(), names: phRows.map(p => p.name), ids: phEntries.map(e => e.id), keepId: phKeep?.id, areaName: phArea } } : {}),
      ...(docMerges.length ? { doctors: docMerges } : {}),
    });
  };

  return (
    <div className="modal-overlay rfs-modal-overlay" onClick={onClose}>
      <div className="modal rfs-modal rfs-merge-modal" role="dialog" aria-label="دمج السجلات" onClick={e => e.stopPropagation()}>
        <div className="modal-header"><h2>دمج {rows.length} سجلات في {isDoctor ? 'طبيب واحد' : 'صيدلية واحدة'}</h2><button className="modal-close" onClick={onClose}>✕</button></div>
        <div className="modal-body">
          <div className="rfs-muted">اضغط الاسم الصحيح لاعتماده، واختر الموقع الأصح. الهاتف والاختصاص يؤخذان من الأحدث، والملاحظات والأرقام الأخرى تُجمع.</div>
          <div className="rfs-merge-rows">
            {rows.map(r => (
              <div key={r.id} className={`rfs-merge-row${r.name === name ? ' is-on' : ''}`}>
                <button type="button" className="rfs-merge-name" onClick={() => { setName(r.name); setArea(r.areaName); }}>
                  <b>{r.name}</b>
                  <small>{[r.areaName, r.specialty, r.repName, !isDoctor && `${doctorsOf(r.id).length} طبيب`, r.notes].filter(Boolean).join(' · ')}</small>
                </button>
                <label className="rfs-merge-loc"><input type="radio" name="rfs-merge-loc" checked={locationId === r.id} onChange={() => setLocation(r.id)} /> موقعه{rows.length > 1 && r.id === best.id && <small> (الأحدث {fmtShortDate(r.locationAt ?? r.createdAt)})</small>}{r.id !== place.id && <small> (يبعد {fmtMeters(metersBetween(place, r))})</small>}</label>
                <a href={`https://www.google.com/maps?q=${r.latitude},${r.longitude}`} target="_blank" rel="noreferrer">عرض</a>
                {rows.length > 2 && <button type="button" className="btn btn--secondary btn--sm" onClick={() => onRemove(r.id)}>استبعاد</button>}
              </div>
            ))}
          </div>
          <SurveyDistances entries={rows} />
          <div className="rfs-form-grid">
            <label>الاسم النهائي<input className="form-input" value={name} maxLength={200} onChange={e => setName(e.target.value)} /></label>
            <label>المنطقة<select className="form-input" value={areaName} onChange={e => setArea(e.target.value)}>{areas.map(a => <option key={a}>{a}</option>)}</select></label>
            {isDoctor && specialties.length > 1 && <label>الاختصاص<select className="form-input" value={specialty} onChange={e => setSpecialty(e.target.value)}>{specialties.map(a => <option key={a}>{a}</option>)}</select></label>}
          </div>
          {pharmacies.length > 1 && (
            <div className="rfs-merge-rows">
              <div><b>الصيدليات ({pharmacies.length})</b> <span className="rfs-muted">حدد ما هو صيدلية واحدة لتُدمج مع الأطباء في الحفظ نفسه.</span></div>
              {pharmacies.map(p => (
                <div key={p.key} className={`rfs-merge-row${phPicked.has(p.key) ? ' is-on' : ''}`}>
                  <label className="rfs-merge-ph">
                    <input type="checkbox" className="rfs-pick" checked={phPicked.has(p.key)} onChange={() => togglePh(p.key)} />
                    <span><b>{p.name}</b><small>{p.entry ? [p.entry.areaName, p.entry.repName, `${doctorsOf(p.entry.id).length} طبيب`].filter(Boolean).join(' · ') : 'اسم مكتوب مع الطبيب فقط'}</small></span>
                  </label>
                  {phRows.length > 1 && phPicked.has(p.key) && p.name !== phName && <button type="button" className="btn btn--secondary btn--sm" onClick={() => setPhTyped(p.name)}>اعتماد اسمها</button>}
                  {p.entry && <a href={`https://www.google.com/maps?q=${p.entry.latitude},${p.entry.longitude}`} target="_blank" rel="noreferrer">عرض</a>}
                </div>
              ))}
              <SurveyDistances entries={phShown} label="البعد بين الصيدليتين" />
              {phRows.length > 1 && <div className="rfs-form-grid">
                <label>الاسم النهائي للصيدلية<input className="form-input" value={phName} maxLength={200} onChange={e => setPhTyped(e.target.value)} /></label>
                {phAreas.length > 1 && <label>منطقة الصيدلية<select className="form-input" value={phArea} onChange={e => setPhArea(e.target.value)}>{phAreas.map(a => <option key={a}>{a}</option>)}</select></label>}
              </div>}
            </div>
          )}
          {doctors.length > 1 && <SurveyDoctorGroups doctors={doctors} groups={groups} onChange={setGroups} />}
          <div className="rfs-merge-sum">
            {pharmacies.length < 2 && doctors.length < 2 && <div><b>{isDoctor ? 'الصيدليات' : 'الأطباء'} ({gathered.length}):</b> {gathered.join('، ') || '—'}</div>}
            <div><b>الملاحظات:</b> {notes.join(' · ') || '—'}</div>
          </div>
          {warnings.map(w => <div key={w} className="rfs-merge-warn">⚠ {w}</div>)}
          {err && <div className="alert alert--error" role="alert">{err}</div>}
        </div>
        <div className="modal-footer">
          <span className="rfs-muted" style={{ marginInlineEnd: 'auto' }}>يظهر للمندوبين وفي قاعدة الزبائن. التراجع من السوبر أدمن.</span>
          <button className="btn btn--secondary" onClick={onClose}>إلغاء</button>
          <button className="btn btn--primary" autoFocus onClick={save}>{phRows.length > 1 || docMerges.length ? 'دمج الأطباء والصيدليات' : 'دمج ونشر'}</button>
        </div>
      </div>
    </div>
  );
}
