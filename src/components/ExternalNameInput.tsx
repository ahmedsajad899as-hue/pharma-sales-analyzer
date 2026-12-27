/**
 * خانة «اسمه في دوفايد / ميركاتو» مع إكمال تلقائي (طلب 2026-12-23): أثناء الكتابة تظهر الأسماء
 * الواردة فعلاً في الملفات المرفوعة — غير المربوطة أولاً، والمربوطة بمن تُنسب له الآن.
 * اسم لم يرد بعد يُكتب كما هو: يُحفظ رابطاً ويُطبَّق تلقائياً حين يُرفع ملف يحتويه.
 * المصدر: GET /api/scientific-reps/external-names. بلا token = خانة نصية عادية.
 */
import { useEffect, useRef, useState, type CSSProperties } from 'react';
import { usePopupBack } from '../hooks/useBackHandler';

const API = import.meta.env.VITE_API_URL || '';
interface Hit { name: string; linkedTo: string | null; rows?: number }

export default function ExternalNameInput({ source, value, onChange, token, placeholder, style, onEnter, name }: {
  source: 'dofied' | 'mercato'; value: string; onChange: (v: string) => void; token?: string | null;
  placeholder?: string; style?: CSSProperties; onEnter?: () => void; name?: string;
}) {
  const [hits, setHits] = useState<Hit[] | null>(null);
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(-1);
  const [pos, setPos] = useState({ top: 0, left: 0, width: 0 });
  const ref = useRef<HTMLInputElement>(null);
  const box = useRef<HTMLDivElement>(null);
  const typed = useRef(false);

  useEffect(() => {
    if (!token || !open || !typed.current) return;
    const q = value.trim();
    if (q.length < 2) { setHits(null); return; }
    const ac = new AbortController();
    const t = setTimeout(() => {
      fetch(`${API}/api/scientific-reps/external-names?source=${source}&q=${encodeURIComponent(q)}`, { headers: { Authorization: `Bearer ${token}` }, signal: ac.signal })
        .then(r => r.json()).then(j => { if (j?.success) { setHits(j.data); setActive(-1); } })
        .catch(() => { /* اقتراحات فقط */ });
    }, 250);
    return () => { clearTimeout(t); ac.abort(); };
  }, [value, source, token, open]);

  usePopupBack(open && hits !== null, () => { setOpen(false); ref.current?.blur(); }, ref);
  useEffect(() => {
    if (!open) return;
    const place = () => { const r = ref.current?.getBoundingClientRect(); if (r) setPos({ top: r.bottom + 3, left: r.left, width: Math.max(r.width, 260) }); };
    place();
    const onDown = (e: MouseEvent) => { if (!box.current?.contains(e.target as Node) && e.target !== ref.current) setOpen(false); };
    const onScroll = (e: Event) => { if (!box.current?.contains(e.target as Node)) place(); };
    document.addEventListener('mousedown', onDown);
    window.addEventListener('scroll', onScroll, true);
    window.addEventListener('resize', place);
    return () => { document.removeEventListener('mousedown', onDown); window.removeEventListener('scroll', onScroll, true); window.removeEventListener('resize', place); };
  }, [open]);

  const pick = (h: Hit) => { onChange(h.name); setOpen(false); typed.current = false; };
  const show = open && token && value.trim().length >= 2 && hits !== null;
  const exact = hits?.some(h => h.name.trim() === value.trim());

  return (
    <>
      <input ref={ref} style={style} placeholder={placeholder} value={value} autoComplete="off" name={name}
        onChange={e => { typed.current = true; onChange(e.target.value); setOpen(true); }}
        onFocus={() => setOpen(true)}
        onKeyDown={e => {
          if (show && hits!.length && (e.key === 'ArrowDown' || e.key === 'ArrowUp')) {
            e.preventDefault();
            setActive(a => (a + (e.key === 'ArrowDown' ? 1 : hits!.length - 1)) % hits!.length);
          } else if (e.key === 'Enter') {
            if (show && active >= 0 && hits![active]) { e.preventDefault(); pick(hits![active]); }
            else onEnter?.();
          } else if (e.key === 'Escape') setOpen(false);
        }} />
      {show && (
        <div ref={box} dir="rtl" style={{ position: 'fixed', top: pos.top, left: pos.left, width: pos.width, zIndex: 10200, background: '#fff', border: '1px solid #c7d2fe', borderRadius: 10, boxShadow: '0 10px 28px rgba(15,23,42,.22)', maxHeight: 300, overflowY: 'auto', fontSize: 13 }}>
          {hits!.map((h, i) => (
            <div key={h.name} onMouseDown={e => { e.preventDefault(); pick(h); }} onMouseEnter={() => setActive(i)}
              style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '7px 11px', cursor: 'pointer', background: i === active ? '#eef2ff' : undefined, borderBottom: '1px solid #f1f5f9' }}>
              <span style={{ fontWeight: 700, color: '#0f172a' }}>{h.name}</span>
              {h.rows != null && <span style={{ fontSize: 11, color: '#94a3b8' }}>{h.rows} سطر</span>}
              <span style={{ marginInlineStart: 'auto', fontSize: 11, fontWeight: 700, borderRadius: 8, padding: '1px 7px', whiteSpace: 'nowrap',
                background: h.linkedTo ? '#fef2f2' : '#dcfce7', color: h.linkedTo ? '#b91c1c' : '#166534' }}>
                {h.linkedTo ? `مربوط بـ${h.linkedTo}` : 'غير مربوط'}
              </span>
            </div>
          ))}
          {!exact && (
            <div style={{ padding: '8px 11px', fontSize: 11.5, color: '#64748b', background: '#f8fafc' }}>
              {hits!.length ? '' : `«${value.trim()}» غير موجود في الملفات المرفوعة. `}
              يُحفظ كما كتبته ويُربط تلقائياً عند رفع ملف يحتوي هذا الاسم.
            </div>
          )}
        </div>
      )}
    </>
  );
}
