import { useMemo, useRef, useState } from 'react';
import { usePopupBack } from '../hooks/useBackHandler';
import { surveyNameKey } from '../lib/surveyKnown';
import { findDoctors, type SuggestDoctor } from '../lib/surveySuggest';

/** صيدليات الطبيب المسجَّلة: أول اثنتين ثم عدد الباقي */
const pharmacies = (l: string[]) => (l.length ? `صيدلية ${l.slice(0, 2).join('، ')}${l.length > 2 ? ` +${l.length - 2}` : ''}` : '');

/**
 * اسم طبيب قرب صيدلية: يقترح المسجَّل أثناء الكتابة (منطقة الصيدلية أولاً). الاختيار يربط السجل نفسه (entryId) فلا يتكرر الطبيب.
 */
export default function SurveyDoctorInput<T extends SuggestDoctor>({ value, entryId, known, area, onType, onPick }: {
  value: string; entryId?: number; known: T[]; area: string; onType: (name: string) => void; onPick: (d: T) => void;
}) {
  const [open, setOpen] = useState(false);
  const [at, setAt] = useState(-1);
  const found = useMemo(() => (open && !entryId ? findDoctors(known, value, area) : []), [open, entryId, known, value, area]);
  const picked = useMemo(() => (entryId ? known.find(d => d.id === entryId) : undefined), [entryId, known]);
  const key = surveyNameKey(value);
  const isNew = useMemo(() => !open && !entryId && key.length >= 2 && !known.some(d => surveyNameKey(d.name) === key), [open, entryId, key, known]);
  const input = useRef<HTMLInputElement>(null);
  usePopupBack(found.length > 0, () => { setOpen(false); input.current?.blur(); }, input);
  const pick = (d: T) => { onPick(d); setOpen(false); setAt(-1); };
  return (
    <div className="spick">
      <input ref={input} className="form-input rfs-near-input" role="combobox" aria-label="اسم الطبيب" aria-expanded={found.length > 0} aria-autocomplete="list" autoComplete="off" placeholder="اسم الطبيب" value={value}
        onChange={e => { onType(e.target.value); setOpen(true); setAt(-1); }}
        onFocus={() => setOpen(true)}
        onBlur={() => { setOpen(false); setAt(-1); }}
        onKeyDown={e => {
          if (!found.length) return;
          if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); setAt(i => Math.max(0, Math.min(found.length - 1, i + (e.key === 'ArrowDown' ? 1 : -1)))); }
          else if (e.key === 'Enter' && found[at]) { e.preventDefault(); pick(found[at]); }
          else if (e.key === 'Escape') { e.stopPropagation(); setOpen(false); }
        }} />
      {found.length > 0 && (
        <div className="spick-list" role="listbox" aria-label="أطباء مسجَّلون" onMouseDown={e => e.preventDefault()}>
          <div className="spick-group" role="presentation">مسجَّل سابقاً، اختره إن كان هو</div>
          {found.map((d, i) => (
            <div key={d.id} role="option" aria-selected={i === at} className="spick-row" onClick={() => pick(d)} onMouseMove={() => { if (i !== at) setAt(i); }}>
              <span>{d.name}</span>
              <small>{[d.specialty, d.areaName, pharmacies(d.nearPharmacies)].filter(Boolean).join(' · ')}</small>
            </div>
          ))}
        </div>
      )}
      {picked && <div className="rfs-nearby-known" role="status">✔ مسجَّل سابقاً ({picked.areaName}). يُربط بهذه الصيدلية ولا يُكرَّر.</div>}
      {isNew && <div className="rfs-muted">غير مسجَّل سابقاً، سيُضاف كطبيب جديد.</div>}
    </div>
  );
}
