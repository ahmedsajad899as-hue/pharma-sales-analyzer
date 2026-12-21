import type { Boot } from './shared';

export interface VisitForm { itemId: number | null; specialty: string; persona: string; gender: string; difficulty: string }

/** خيارات الزيارة — نفسها للتدريب الحر ولإنشاء اختبار. */
export function VisitFields({ boot, value, onChange }: { boot: Boot; value: VisitForm; onChange: (v: VisitForm) => void }) {
  const set = (p: Partial<VisitForm>) => onChange({ ...value, ...p });
  const ready = boot.items.filter(i => i.ready);
  const persona = boot.personas.find(p => p.id === value.persona);
  return (
    <>
      <div className="rp-grid">
        <label className="rp-field"><b>الايتم</b>
          <select className="form-input" value={value.itemId ?? ''} onChange={e => set({ itemId: Number(e.target.value) || null })}>
            <option value="">اختر الايتم</option>
            {ready.map(i => <option key={i.id} value={i.id}>{[i.name, i.dosage && !i.name.includes(i.dosage) && i.dosage].filter(Boolean).join(' ')}</option>)}
          </select>
        </label>
        <label className="rp-field"><b>اختصاص الطبيب</b>
          <select className="form-input" value={value.specialty} onChange={e => set({ specialty: e.target.value })}>
            {boot.specialties.map(s => <option key={s}>{s}</option>)}
          </select>
        </label>
      </div>
      <div className="rp-field">
        <b>شخصية الطبيب</b>
        <div className="rp-chips" role="group" aria-label="شخصية الطبيب">
          {[{ id: 'random', label: 'مفاجأة', emoji: '🎲' }, ...boot.personas].map(p => (
            <button key={p.id} type="button" aria-pressed={value.persona === p.id} className={`rp-chip ${value.persona === p.id ? 'is-on' : ''}`} onClick={() => set({ persona: p.id })}>{p.emoji} {p.label}</button>
          ))}
        </div>
        <small className="rp-muted">{persona ? persona.hint : 'لا تعرف شخصيته إلا بعد الزيارة، مثل الواقع'}</small>
      </div>
      <div className="rp-grid">
        <div className="rp-field"><b>مستوى الصعوبة</b>
          <div className="rp-chips" role="group" aria-label="مستوى الصعوبة">
            {boot.difficulties.map(d => <button key={d.id} type="button" aria-pressed={value.difficulty === d.id} className={`rp-chip ${value.difficulty === d.id ? 'is-on' : ''}`} onClick={() => set({ difficulty: d.id })}>{d.label} · {d.minutes} د</button>)}
          </div>
        </div>
        <div className="rp-field"><b>صوت الطبيب</b>
          <div className="rp-chips" role="group" aria-label="صوت الطبيب">
            {[['random', 'أي واحد'], ['male', 'طبيب'], ['female', 'طبيبة']].map(([id, l]) => <button key={id} type="button" aria-pressed={value.gender === id} className={`rp-chip ${value.gender === id ? 'is-on' : ''}`} onClick={() => set({ gender: id })}>{l}</button>)}
          </div>
        </div>
      </div>
    </>
  );
}
