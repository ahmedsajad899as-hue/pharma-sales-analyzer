import { useEffect, useMemo, useState } from 'react';
import { areaKey, compareAreaNames, type AreaLevel } from '../lib/areaTree';

export interface AreaCatalog {
  provinces: { id: number; name: string }[];
  subProvinces: { id: number; name: string; provinceId: number }[];
  areas: { id: number; name: string; provinceId: number | null; subProvinceId: number | null; parentId: number | null }[];
}
/** مكان اسم السيرفي في كتالوج مناطق التطبيق (areaLinksFor في السيرفر) */
export interface AreaLink { id: number; name: string; province: string | null; subProvince: string | null; level?: AreaLevel | null; parent: string | null; parentId: number | null }
export interface LinkBody { name: string; sameAsId?: number; parentId?: number; provinceId?: number; subProvinceId?: number | null }

type Mode = 'inside' | 'same';
interface Props {
  name: string;
  records: number;
  link: AreaLink | null;
  catalog: AreaCatalog | null;
  onSave: (body: LinkBody) => Promise<void>;
  onClose: () => void;
}

const words = (key: string) => key.split(' ').filter(w => w.length >= 3 && w !== 'شارع');

/** ربط اسم منطقة من سيرفي المندوب بمناطق التطبيق: داخل منطقة، أو محافظة، أو دمج مع منطقة موجودة. */
export default function SurveyAreaLinkModal({ name, records, link, catalog, onSave, onClose }: Props) {
  const key = areaKey(name);
  // «الحلة - شارع 60» ⇒ «الحلة» هي الرئيسية المقترحة
  const guess = useMemo(() => {
    if (!catalog) return null;
    if (link?.parentId) return catalog.areas.find(a => a.id === link.parentId) ?? null;
    if (link?.province) return null;
    return catalog.areas
      .filter(a => !a.parentId && a.id !== link?.id && a.provinceId != null)
      .map(a => ({ a, k: areaKey(a.name) }))
      .filter(({ k }) => k.length >= 3 && (key.startsWith(`${k} `) || key.endsWith(` ${k}`)))
      .sort((x, y) => y.k.length - x.k.length)[0]?.a ?? null;
  }, [catalog, link, key]);

  const [mode, setMode] = useState<Mode>('inside');
  const [province, setProvince] = useState<number | ''>('');
  const [sub, setSub] = useState<number | ''>('');
  const [picked, setPicked] = useState<number | null>(null);
  const [search, setSearch] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    if (!catalog) return;
    const row = catalog.areas.find(a => a.id === link?.id);
    setMode(link ? 'inside' : 'same');
    setPicked(link ? guess?.id ?? null : null);
    setProvince(guess?.provinceId ?? row?.provinceId ?? '');
    setSub(row?.subProvinceId ?? '');
  }, [catalog, link, guess]);

  useEffect(() => {
    const f = (e: KeyboardEvent) => { if (e.key === 'Escape' && !busy) onClose(); };
    window.addEventListener('keydown', f);
    return () => window.removeEventListener('keydown', f);
  }, [busy, onClose]);

  const provName = (id: number | null) => catalog?.provinces.find(p => p.id === id)?.name ?? 'بلا محافظة';
  const subs = catalog?.subProvinces.filter(s => s.provinceId === province) ?? [];
  const q = areaKey(search);
  const list = useMemo(() => {
    if (!catalog) return [];
    const mine = new Set(words(key));
    return catalog.areas
      .filter(a => a.id !== link?.id || (mode === 'same' && areaKey(a.name) !== key))
      .filter(a => (mode === 'inside' ? !a.parentId : true) && (province === '' || a.provinceId === province))
      .map(a => { const k = areaKey(a.name); return { ...a, k, near: words(k).some(w => mine.has(w)) }; })
      .filter(a => !q || a.k.includes(q))
      .sort((a, b) => Number(b.id === picked) - Number(a.id === picked) || Number(b.near) - Number(a.near) || compareAreaNames(a.name, b.name));
    // picked خارج الاعتماد عمداً: الاختيار لا يعيد ترتيب القائمة تحت الإصبع
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [catalog, mode, province, q, key, link]);
  const target = catalog?.areas.find(a => a.id === picked) ?? null;
  // بلا اختيار منطقة: الاسم يتبع المحافظة مباشرة
  const direct = mode === 'inside' && !target && province !== '';
  const ready = direct || !!target;

  const save = async () => {
    if (mode === 'same' && target && !window.confirm(
      `«${name}» هي نفسها «${target.name}»؟\n\nتُدمجان في التطبيق كله: ${records} سجل في السيرفي، ومعها المبيعات والزيارات، تصير باسم «${target.name}». التراجع عند السوبر أدمن فقط.`)) return;
    setBusy(true); setError('');
    try {
      await onSave(direct ? { name, provinceId: Number(province), subProvinceId: sub === '' ? null : sub }
        : mode === 'inside' ? { name, parentId: target!.id } : { name, sameAsId: target!.id });
    } catch (e: any) { setError(e.message || 'تعذّر الربط'); setBusy(false); }
  };

  const pickMode = (m: Mode) => { setMode(m); setPicked(m === 'inside' && guess?.provinceId === province ? guess.id : null); setSearch(''); setError(''); };
  return (
    <div className="modal-overlay rfs-modal-overlay" onClick={() => !busy && onClose()}>
      <div className="modal rfs-modal" role="dialog" aria-label={`ربط ${name}`} onClick={e => e.stopPropagation()}>
        <div className="modal-header">
          <h2>ربط «{name}» <small className="rfs-muted">{records} سجل</small></h2>
          <button className="modal-close" onClick={onClose} disabled={busy} aria-label="إغلاق">✕</button>
        </div>
        <div className="modal-body">
          {!catalog ? <div className="rfs-muted">جارٍ تحميل مناطق التطبيق…</div> : (
            <>
              <div className="rfs-link-modes" role="radiogroup" aria-label="نوع الربط">
                {([['inside', 'داخل محافظة أو منطقة', 'اختيار المنطقة غير إلزامي'], ['same', 'نفس منطقة موجودة', 'دمج الاسمين']] as const).map(([m, label, hint]) => (
                  <button key={m} type="button" role="radio" aria-checked={mode === m} disabled={busy || (m === 'inside' && !link)} className={mode === m ? 'is-on' : ''} onClick={() => pickMode(m)}>
                    <b>{label}</b><small>{hint}</small>
                  </button>
                ))}
              </div>
              {!link && <p className="rfs-muted">«{name}» غير موجودة ضمن مناطق التطبيق. اربطها بمنطقة موجودة، أو اطلب إضافتها من السوبر أدمن.</p>}
              <div className="rfs-link-place">
                <select className="form-input" aria-label="المحافظة" value={province} disabled={busy}
                  onChange={e => { setProvince(e.target.value ? Number(e.target.value) : ''); setSub(''); setPicked(null); }}>
                  <option value="">{mode === 'inside' ? 'اختر المحافظة' : 'كل المحافظات'}</option>
                  {catalog.provinces.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
                </select>
                {direct && subs.length > 0 && (
                  <select className="form-input" aria-label="القسم" value={sub} disabled={busy} onChange={e => setSub(e.target.value ? Number(e.target.value) : '')}>
                    <option value="">بلا قسم</option>
                    {subs.map(s => <option key={s.id} value={s.id}>{s.name}</option>)}
                  </select>
                )}
                <input className="form-input" value={search} disabled={busy} onChange={e => setSearch(e.target.value)} placeholder="ابحث عن اسم المنطقة" aria-label="بحث" />
              </div>
              <div className="rfs-link-list" role="listbox" aria-label="مناطق التطبيق">
                {mode === 'inside' && province !== '' && (
                  <button type="button" role="option" aria-selected={direct} disabled={busy} className={direct ? 'is-on' : ''} onClick={() => setPicked(null)}>
                    <span>مباشرة داخل {provName(Number(province))}</span><small>بدون منطقة رئيسية</small>
                  </button>
                )}
                {list.slice(0, 80).map(a => (
                  <button key={a.id} type="button" role="option" aria-selected={picked === a.id} disabled={busy} className={picked === a.id ? 'is-on' : ''} onClick={() => setPicked(p => (p === a.id ? null : a.id))}>
                    <span>{a.name}</span>
                    <small>{a.parentId ? `داخل ${catalog.areas.find(x => x.id === a.parentId)?.name ?? ''}` : provName(a.provinceId)}</small>
                  </button>
                ))}
                {list.length === 0 && <div className="rfs-muted" style={{ padding: 10 }}>لا توجد منطقة بهذا الاسم هنا.</div>}
                {list.length > 80 && <div className="rfs-muted" style={{ padding: 10 }}>اكتب جزءاً من الاسم لعرض البقية.</div>}
              </div>
              {ready && (
                <p className="rfs-link-result">
                  {direct ? <>{provName(Number(province))}{sub !== '' && ` ‹ ${subs.find(s => s.id === sub)?.name}`} ‹ <b>{name}</b></>
                    : mode === 'inside' ? <>{provName(target!.provinceId)} ‹ {target!.name} ‹ <b>{name}</b></>
                    : <><b>{name}</b> ← {target!.name} ({provName(target!.provinceId)})</>}
                </p>
              )}
            </>
          )}
          {error && <div className="alert alert--error">{error}</div>}
        </div>
        <div className="modal-footer">
          <button type="button" className="btn btn--secondary" onClick={onClose} disabled={busy}>إلغاء</button>
          <button type="button" className="btn btn--primary" onClick={save} disabled={busy || !ready}>{busy ? 'جارٍ الحفظ…' : mode === 'same' ? 'دمج' : 'ربط'}</button>
        </div>
      </div>
    </div>
  );
}
