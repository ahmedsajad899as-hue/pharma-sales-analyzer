import { useEffect, useRef, useState } from 'react';
import { useBackHandler } from '../../hooks/useBackHandler';
import { ErrorNote, fmtDate, useRoleplayApi, type Boot, type Card, type RpItem } from './shared';

type TextKey = 'composition' | 'indications' | 'posology' | 'contraindications' | 'sideEffects' | 'notes';
const TEXTS: [TextKey, string][] = [
  ['composition', 'التركيب وآلية العمل'], ['indications', 'الاستطبابات'], ['posology', 'الجرعة وطريقة الاستعمال'],
  ['contraindications', 'موانع الاستعمال والتحذيرات'], ['sideEffects', 'الآثار الجانبية'], ['notes', 'ملاحظات للتدريب'],
];

function Lines({ label, hint, value, readOnly, onChange }: { label: string; hint?: string; value: string[]; readOnly: boolean; onChange: (v: string[]) => void }) {
  if (readOnly) return value.length ? <div className="rp-field"><b>{label}</b><ul className="rp-list">{value.map((v, i) => <li key={i}>{v}</li>)}</ul></div> : null;
  return (
    <div className="rp-field">
      <b>{label}</b>{hint && <small className="rp-muted">{hint}</small>}
      {value.map((v, i) => (
        <div key={i} className="rp-line">
          <input className="form-input" aria-label={`${label} ${i + 1}`} value={v} onChange={e => onChange(value.map((x, j) => (j === i ? e.target.value : x)))} />
          <button className="rp-x" aria-label="حذف السطر" onClick={() => onChange(value.filter((_, j) => j !== i))}>✕</button>
        </div>
      ))}
      <button className="rp-add" onClick={() => onChange([...value, ''])}>+ إضافة سطر</button>
    </div>
  );
}

function Pairs({ label, a, b, value, readOnly, onChange }: { label: string; a: [string, string]; b: [string, string]; value: Record<string, string>[]; readOnly: boolean; onChange: (v: any[]) => void }) {
  const [ka, la] = a, [kb, lb] = b;
  if (readOnly) return value.length ? <div className="rp-field"><b>{label}</b>{value.map((v, i) => <div key={i} className="rp-pair"><p><b>{v[ka]}</b></p><p>{v[kb]}</p></div>)}</div> : null;
  const set = (i: number, k: string, x: string) => onChange(value.map((v, j) => (j === i ? { ...v, [k]: x } : v)));
  return (
    <div className="rp-field">
      <b>{label}</b>
      {value.map((v, i) => (
        <div key={i} className="rp-line rp-line--pair">
          <input className="form-input" aria-label={la} placeholder={la} value={v[ka]} onChange={e => set(i, ka, e.target.value)} />
          <textarea className="form-input" rows={2} aria-label={lb} placeholder={lb} value={v[kb]} onChange={e => set(i, kb, e.target.value)} />
          <button className="rp-x" aria-label="حذف السطر" onClick={() => onChange(value.filter((_, j) => j !== i))}>✕</button>
        </div>
      ))}
      <button className="rp-add" onClick={() => onChange([...value, { [ka]: '', [kb]: '' }])}>+ إضافة</button>
    </div>
  );
}

/** بطاقة ايتم واحد: المدير يعدّل، والمندوب يقرأ للدراسة قبل الزيارة. */
export function CardView({ item, isManager, onBack, onSaved }: { item: RpItem; isManager: boolean; onBack: () => void; onSaved: () => void }) {
  const { call } = useRoleplayApi();
  const [card, setCard] = useState<Card | null>(null);
  const [src, setSrc] = useState('');
  const [busy, setBusy] = useState<'' | 'draft' | 'save'>('');
  const [error, setError] = useState('');
  const [note, setNote] = useState('');
  const [dirty, setDirty] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    let on = true;
    call<{ card: Card }>(`/cards/${item.id}`).then(d => { if (on) setCard(d.card); }).catch(e => { if (on) setError(e.message); });
    return () => { on = false; };
  }, [item.id, call]);

  const back = () => { if (!dirty || window.confirm('التعديلات غير محفوظة. هل تريد الخروج؟')) onBack(); };
  useBackHandler([[true, back]]);
  const patch = (p: Partial<Card>) => { setCard(c => c && { ...c, ...p }); setDirty(true); setNote(''); };

  const draft = async (file: File | null) => {
    if (dirty || item.ready) { if (!window.confirm('المسودة الجديدة تحل محل المكتوب في الخانات الآن. هل تريد المتابعة؟')) return; }
    setBusy('draft'); setError(''); setNote('');
    try {
      const form = new FormData();
      if (file) form.append('file', file);
      if (src.trim()) form.append('text', src.trim());
      const d = await call<{ card: Card; fromKnowledge: boolean }>(`/cards/${item.id}/draft`, { form });
      setCard(c => ({ ...d.card, manufacturer: d.card.manufacturer || c?.manufacturer || '' })); setDirty(true);
      setNote(d.fromKnowledge
        ? 'مسودة من معلومات عامة عن المادة الفعالة، وليست من مادة الشركة. راجع كل سطر، خصوصاً الجرعة والموانع، قبل الحفظ.'
        : 'المسودة جاهزة ولم تُحفظ بعد. راجعها ثم اضغط «حفظ البطاقة».');
    } catch (e: any) { setError(e.message); } finally { setBusy(''); }
  };
  const save = async () => {
    setBusy('save'); setError(''); setNote('');
    try { await call(`/cards/${item.id}`, { method: 'PUT', json: { card } }); setDirty(false); setNote('حُفظت البطاقة، وصار الايتم متاحاً للتدريب.'); onSaved(); }
    catch (e: any) { setError(e.message); } finally { setBusy(''); }
  };

  return (
    <div className="rp-stack">
      <button className="btn btn--secondary rp-back" onClick={back}>رجوع</button>
      <section className="rp-panel">
        <h2>{item.name}</h2>
        <p className="rp-muted">{[item.scientificName, item.dosage, item.form, card?.manufacturer || item.company].filter(Boolean).join(' · ')}</p>
      </section>
      {isManager && card && (
        <section className="rp-panel rp-stack">
          <h3>تعبئة البطاقة تلقائياً</h3>
          <p className="rp-muted">ارفع نشرة الايتم أو ملف الـdetailing (PDF أو صورة)، أو الصق النص. تحصل على مسودة تراجعها قبل الحفظ.</p>
          <textarea className="form-input" rows={3} aria-label="نص عن الايتم" placeholder="نص أو ملاحظات عن الايتم (اختياري)" value={src} onChange={e => setSrc(e.target.value)} />
          <div className="rp-actions">
            <button className="btn btn--primary" disabled={!!busy} onClick={() => fileRef.current?.click()}>{busy === 'draft' ? 'جاري القراءة…' : 'رفع ملف وقراءته'}</button>
            <button className="btn btn--secondary" disabled={!!busy} onClick={() => void draft(null)}>{src.trim() ? 'مسودة من النص' : 'مسودة من معلومات عامة'}</button>
            <input ref={fileRef} hidden type="file" accept="application/pdf,image/jpeg,image/png,image/webp"
              onChange={e => { const f = e.target.files?.[0]; e.target.value = ''; if (f) { if (f.size > 15 * 1024 * 1024) setError('حجم الملف أكبر من 15 ميغابايت.'); else void draft(f); } }} />
          </div>
        </section>
      )}
      <ErrorNote text={error} />
      {note && <div className="rp-note" role="status">{note}</div>}
      {!card ? !error && <div className="rp-loading"><span className="rp-spin" /></div> : (
        <section className="rp-panel rp-stack">
          {isManager && <label className="rp-field"><b>الشركة المصنّعة</b><small className="rp-muted">تظهر بدل اسم شركة الكتالوج في هذه الصفحة وعند الطبيب الافتراضي.</small><input className="form-input" value={card.manufacturer} placeholder={item.company ?? ''} onChange={e => patch({ manufacturer: e.target.value })} /></label>}
          <Lines label="الرسائل الأساسية" hint="ما يجب أن يوصله المندوب في كل زيارة، من 3 إلى 5. يُحاسَب عليها في التقييم." value={card.keyMessages} readOnly={!isManager} onChange={v => patch({ keyMessages: v })} />
          <Lines label="نقاط القوة" value={card.strengths} readOnly={!isManager} onChange={v => patch({ strengths: v })} />
          {TEXTS.map(([k, label]) => (isManager
            ? <label key={k} className="rp-field"><b>{label}</b><textarea className="form-input" rows={3} value={card[k]} onChange={e => patch({ [k]: e.target.value })} /></label>
            : card[k] && <div key={k} className="rp-field"><b>{label}</b><p className="rp-pre">{card[k]}</p></div>))}
          <Pairs label="المنافسون" a={['name', 'المنتج المنافس']} b={['diff', 'الفرق عنه']} value={card.competitors} readOnly={!isManager} onChange={v => patch({ competitors: v })} />
          <Pairs label="الاعتراضات الشائعة" a={['q', 'اعتراض الطبيب']} b={['a', 'الجواب النموذجي']} value={card.objections} readOnly={!isManager} onChange={v => patch({ objections: v })} />
          {isManager && <div className="rp-actions rp-sticky"><button className="btn btn--primary" disabled={!!busy || !dirty} onClick={() => void save()}>{busy === 'save' ? 'جاري الحفظ…' : 'حفظ البطاقة'}</button></div>}
        </section>
      )}
    </div>
  );
}

export function CardsTab({ boot, onOpen }: { boot: Boot; onOpen: (i: RpItem) => void }) {
  const [q, setQ] = useState('');
  const [missing, setMissing] = useState(false);
  const base = boot.isManager ? boot.items : boot.items.filter(i => i.ready);
  const s = q.trim().toLowerCase();
  const rows = base.filter(i => (!missing || !i.ready) && (!s || [i.name, i.scientificName, i.company].some(v => v?.toLowerCase().includes(s))));
  const ready = boot.items.filter(i => i.ready).length;
  return (
    <div className="rp-stack">
      <div className="rp-tools">
        <input className="form-input" type="search" aria-label="بحث عن ايتم" placeholder="بحث عن ايتم" value={q} onChange={e => setQ(e.target.value)} />
        {boot.isManager && <button className={`rp-chip ${missing ? 'is-on' : ''}`} aria-pressed={missing} onClick={() => setMissing(v => !v)}>بلا بطاقة ({boot.items.length - ready})</button>}
      </div>
      {!rows.length ? <div className="rp-empty">{base.length ? 'لا نتائج لهذا البحث.' : boot.isManager ? 'لا توجد ايتمات ضمن نطاقك.' : 'لم يُضف مديرك بطاقات لايتماتك بعد.'}</div> : (
        <div className="rp-rows">
          {rows.map(i => (
            <button key={i.id} className="rp-row" onClick={() => onOpen(i)}>
              <span className="rp-row__main"><b>{i.name}</b><small>{[i.scientificName, i.dosage, i.company].filter(Boolean).join(' · ')}</small></span>
              {boot.isManager && <small className="rp-row__side">{i.ready ? <>جاهزة<br />{[i.cardBy, i.cardAt && fmtDate(i.cardAt)].filter(Boolean).join('، ')}</> : <span className="rp-tag">بلا بطاقة</span>}</small>}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
