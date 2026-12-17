/** دمج عدة سجلات من سيرفي المندوب في اسم واحد: يختار المستخدم الاسم والمنطقة والموقع، والباقي يُجمع. */
import { useMemo, useState } from 'react';
import type { Entry } from '../pages/RepFieldSurveyPage';

const metersBetween = (a: Entry, b: Entry) => {
  const r = Math.PI / 180, x = (b.longitude - a.longitude) * r * Math.cos(((a.latitude + b.latitude) / 2) * r), y = (b.latitude - a.latitude) * r;
  return Math.round(Math.hypot(x, y) * 6371000);
};
const FAR_M = 300;
const uniq = (l: (string | null | undefined)[]) => [...new Set(l.map(x => x?.trim()).filter(Boolean) as string[])];

export default function SurveyMergeModal({ rows, doctorsOf, headers, onRemove, onClose, onDone }: {
  rows: Entry[]; doctorsOf: (pharmacyId: number) => Entry[]; headers: () => Record<string, string>;
  onRemove: (id: number) => void; onClose: () => void; onDone: (msg: string) => void;
}) {
  const isDoctor = rows[0].kind === 'doctor';
  // الأدق موقعاً هو الافتراضي
  const best = useMemo(() => [...rows].sort((a, b) => (a.accuracy || 999) - (b.accuracy || 999))[0], [rows]);
  const [name, setName] = useState(rows[0].name);
  const [areaName, setArea] = useState(rows[0].areaName);
  const [locationId, setLocation] = useState(best.id);
  const specialties = uniq(rows.map(r => r.specialty));
  const [specialty, setSpecialty] = useState(specialties[0] ?? '');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const place = rows.find(r => r.id === locationId) ?? best;
  const areas = uniq(rows.map(r => r.areaName));
  const spread = Math.max(...rows.map(r => metersBetween(place, r)));
  const gathered = isDoctor ? uniq(rows.flatMap(r => r.nearPharmacies)) : uniq(rows.flatMap(r => doctorsOf(r.id).map(d => d.name)));
  const notes = uniq(rows.map(r => r.notes));
  const warnings = [
    spread > FAR_M && `بين مواقع هذه السجلات حتى ${spread.toLocaleString('en-US')} متر — تأكد أنها ${isDoctor ? 'لطبيب واحد' : 'صيدلية واحدة'}.`,
    areas.length > 1 && `السجلات في مناطق مختلفة: ${areas.join('، ')}.`,
    specialties.length > 1 && `الاختصاصات مختلفة: ${specialties.join('، ')}.`,
  ].filter(Boolean) as string[];

  const save = async () => {
    if (!name.trim()) { setErr('اكتب الاسم النهائي.'); return; }
    setBusy(true); setErr('');
    try {
      const keepId = (rows.find(r => r.name === name && r.areaName === areaName) ?? rows.find(r => r.name === name) ?? rows[0]).id;
      const r = await fetch('/api/rep-field-survey/entries/merge', {
        method: 'POST', headers: headers(),
        body: JSON.stringify({ ids: rows.map(x => x.id), keepId, name: name.trim(), areaName, locationId, ...(isDoctor && specialty ? { specialty } : {}) }),
      });
      const j = await r.json();
      if (!r.ok || !j.success) throw new Error(j.message || 'تعذّر الدمج');
      onDone(`دُمج ${rows.length} سجلات في «${j.data.entry.name}»${j.data.published ? ' ونُشر في قاعدة الزبائن' : ' — حُفظ في السيرفي، وتعذّر نشره في قاعدة الزبائن'}`);
    } catch (e: any) { setErr(e.message); setBusy(false); }
  };

  return (
    <div className="modal-overlay rfs-modal-overlay" onClick={busy ? undefined : onClose}>
      <div className="modal rfs-modal rfs-merge-modal" role="dialog" aria-label="دمج السجلات" onClick={e => e.stopPropagation()}>
        <div className="modal-header"><h2>دمج {rows.length} سجلات في {isDoctor ? 'طبيب واحد' : 'صيدلية واحدة'}</h2><button className="modal-close" disabled={busy} onClick={onClose}>✕</button></div>
        <div className="modal-body">
          <div className="rfs-muted">اضغط الاسم الصحيح لاعتماده، واختر الموقع الأصح.</div>
          <div className="rfs-merge-rows">
            {rows.map(r => (
              <div key={r.id} className={`rfs-merge-row${r.name === name ? ' is-on' : ''}`}>
                <button type="button" className="rfs-merge-name" onClick={() => { setName(r.name); setArea(r.areaName); }}>
                  <b>{r.name}</b>
                  <small>{[r.areaName, r.specialty, r.repName, !isDoctor && `${doctorsOf(r.id).length} طبيب`, r.notes].filter(Boolean).join(' · ')}</small>
                </button>
                <label className="rfs-merge-loc"><input type="radio" name="rfs-merge-loc" checked={locationId === r.id} onChange={() => setLocation(r.id)} /> موقعه{r.id !== place.id && <small> ({metersBetween(place, r).toLocaleString('en-US')} م)</small>}</label>
                <a href={`https://www.google.com/maps?q=${r.latitude},${r.longitude}`} target="_blank" rel="noreferrer">عرض</a>
                {rows.length > 2 && <button type="button" className="btn btn--secondary btn--sm" disabled={busy} onClick={() => onRemove(r.id)}>استبعاد</button>}
              </div>
            ))}
          </div>
          <div className="rfs-form-grid">
            <label>الاسم النهائي<input className="form-input" value={name} maxLength={200} onChange={e => setName(e.target.value)} /></label>
            <label>المنطقة<select className="form-input" value={areaName} onChange={e => setArea(e.target.value)}>{areas.map(a => <option key={a}>{a}</option>)}</select></label>
            {isDoctor && specialties.length > 1 && <label>الاختصاص<select className="form-input" value={specialty} onChange={e => setSpecialty(e.target.value)}>{specialties.map(a => <option key={a}>{a}</option>)}</select></label>}
          </div>
          <div className="rfs-merge-sum">
            <div><b>{isDoctor ? 'الصيدليات' : 'الأطباء'} ({gathered.length}):</b> {gathered.join('، ') || '—'}</div>
            <div><b>الملاحظات:</b> {notes.join(' · ') || '—'}</div>
          </div>
          {warnings.map(w => <div key={w} className="rfs-merge-warn">⚠ {w}</div>)}
          {err && <div className="alert alert--error" role="alert">{err}</div>}
        </div>
        <div className="modal-footer">
          <span className="rfs-muted" style={{ marginInlineEnd: 'auto' }}>يظهر للمندوبين وفي قاعدة الزبائن. التراجع من السوبر أدمن.</span>
          <button className="btn btn--secondary" disabled={busy} onClick={onClose}>إلغاء</button>
          <button className="btn btn--primary" disabled={busy} onClick={save}>{busy ? 'جارٍ الدمج…' : 'دمج ونشر'}</button>
        </div>
      </div>
    </div>
  );
}
