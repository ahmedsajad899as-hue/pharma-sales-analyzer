import { useEffect, useMemo, useRef, useState } from 'react';
import { usePopupBack } from '../hooks/useBackHandler';

/**
 * اختيار عدة مندوبين دفعةً واحدة (Pharmacy Net): مجموعات (الكرخ/الرصافة/المحافظات…)
 * بمربع اختيار لكل مجموعة كاملة، + أزرار سريعة (مثل «بغداد كلها»)، + اختيار فردي.
 * القائمة الفارغة = «كل المندوبين».
 */
export interface PickerRep { userId: number; label: string; }
export interface PickerGroup { label: string; reps: PickerRep[]; }
export interface PickerPreset { label: string; userIds: number[]; }

interface Props {
  groups: PickerGroup[];
  presets?: PickerPreset[];
  selected: number[];
  onChange: (ids: number[]) => void;
  allLabel: string;
  style?: React.CSSProperties;
}

export default function RepMultiPicker({ groups, presets = [], selected, onChange, allLabel, style }: Props) {
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState('');
  const boxRef = useRef<HTMLDivElement>(null);
  // مسودة أثناء فتح القائمة — تُطبَّق عند الإغلاق فقط، كي لا يُعاد تحميل الجدول مع كل نقرة
  const [draft, setDraft] = useState<number[]>(selected);
  const draftRef = useRef(draft);
  draftRef.current = draft;
  const sel = useMemo(() => new Set(open ? draft : selected), [open, draft, selected]);

  const close = () => {
    setOpen(false);
    const d = draftRef.current;
    const same = d.length === selected.length && d.every(i => selected.includes(i));
    if (!same) onChange(d);
  };
  const closeRef = useRef(close);
  closeRef.current = close;
  usePopupBack(open, close, boxRef);

  useEffect(() => {
    if (!open) return;
    const onDoc = (e: MouseEvent) => { if (boxRef.current && !boxRef.current.contains(e.target as Node)) closeRef.current(); };
    document.addEventListener('mousedown', onDoc);
    return () => document.removeEventListener('mousedown', onDoc);
  }, [open]);

  const allReps = useMemo(() => groups.flatMap(g => g.reps), [groups]);
  const nameOf = (id: number) => allReps.find(r => r.userId === id)?.label.split(' — ')[0] ?? '';

  // ملخّص الزر: اسم مجموعة كاملة إن طابق الاختيار مجموعة/زراً سريعاً بالضبط، وإلا الأسماء/العدد
  const summary = (() => {
    if (!sel.size) return allLabel;
    const same = (ids: number[]) => ids.length === sel.size && ids.every(i => sel.has(i));
    const p = presets.find(x => x.userIds.length && same(x.userIds));
    if (p) return p.label;
    const g = groups.find(x => same(x.reps.map(r => r.userId)));
    if (g) return g.label;
    if (sel.size === 1) return nameOf([...sel][0]);
    const full = groups.filter(x => x.reps.length && x.reps.every(r => sel.has(r.userId)));
    const covered = new Set(full.flatMap(x => x.reps.map(r => r.userId)));
    if (full.length && covered.size === sel.size) return full.map(x => x.label.replace(/^بغداد \/ /, '')).join(' + ');
    return `${sel.size} مندوبين`;
  })();

  const setIds = (ids: Iterable<number>) => setDraft([...new Set(ids)]);
  const toggleOne = (id: number) => {
    const n = new Set(sel);
    if (n.has(id)) n.delete(id); else n.add(id);
    setIds(n);
  };
  const toggleGroup = (ids: number[]) => {
    const all = ids.every(i => sel.has(i));
    const n = new Set(sel);
    for (const i of ids) { if (all) n.delete(i); else n.add(i); }
    setIds(n);
  };

  const term = q.trim();
  const shownGroups = term
    ? groups.map(g => ({ ...g, reps: g.reps.filter(r => r.label.includes(term)) })).filter(g => g.reps.length)
    : groups;

  const chip = (active: boolean): React.CSSProperties => ({
    fontSize: 11, padding: '3px 9px', borderRadius: 12, cursor: 'pointer', whiteSpace: 'nowrap',
    border: `1px solid ${active ? 'var(--c-accent)' : 'var(--c-border)'}`,
    background: active ? 'var(--c-accent)' : '#fff', color: active ? '#fff' : 'var(--c-text-secondary)',
  });

  return (
    <div ref={boxRef} style={{ position: 'relative' }}>
      <button type="button" onClick={() => { if (open) close(); else { setDraft(selected); setQ(''); setOpen(true); } }} title="المندوب"
        style={{ ...style, display: 'inline-flex', alignItems: 'center', gap: 4, maxWidth: 190,
          color: sel.size ? 'var(--c-accent)' : style?.color, fontWeight: sel.size ? 600 : undefined }}>
        <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>👤 {summary}</span>
        <span style={{ fontSize: 9 }}>▾</span>
      </button>
      {open && (
        <div style={{
          position: 'absolute', top: '100%', right: 0, marginTop: 4, zIndex: 50, width: 300, maxHeight: 460,
          display: 'flex', flexDirection: 'column', background: '#fff', border: '1px solid var(--c-border)',
          borderRadius: 8, boxShadow: '0 8px 24px rgba(0,0,0,.14)', direction: 'rtl',
        }}>
          <div style={{ padding: 8, borderBottom: '1px solid var(--c-border)', display: 'flex', flexDirection: 'column', gap: 6 }}>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 5 }}>
              <button type="button" style={chip(!sel.size)} onClick={() => setIds([])}>{allLabel}</button>
              {presets.filter(p => p.userIds.length).map(p => {
                const active = p.userIds.length === sel.size && p.userIds.every(i => sel.has(i));
                return <button key={p.label} type="button" style={chip(active)} onClick={() => setIds(active ? [] : p.userIds)}>{p.label}</button>;
              })}
            </div>
            <input value={q} onChange={e => setQ(e.target.value)} placeholder="ابحث عن مندوب…"
              style={{ fontSize: 12, padding: '4px 8px', border: '1px solid var(--c-border)', borderRadius: 6 }} />
          </div>
          <div style={{ overflowY: 'auto', padding: '4px 0' }}>
            {shownGroups.map(g => {
              const ids = g.reps.map(r => r.userId);
              const n = ids.filter(i => sel.has(i)).length;
              return (
                <div key={g.label}>
                  <label style={{ display: 'flex', alignItems: 'center', gap: 6, padding: '6px 10px 3px', fontSize: 12, fontWeight: 700, color: 'var(--c-accent)', cursor: 'pointer' }}>
                    <input type="checkbox" checked={n > 0 && n === ids.length}
                      ref={el => { if (el) el.indeterminate = n > 0 && n < ids.length; }}
                      onChange={() => toggleGroup(ids)} />
                    {g.label} <span style={{ fontWeight: 400, color: 'var(--c-text-muted)', fontSize: 10 }}>({ids.length})</span>
                  </label>
                  {g.reps.map(r => (
                    <label key={r.userId} style={{ display: 'flex', alignItems: 'center', gap: 6, padding: '3px 26px 3px 10px', fontSize: 12, cursor: 'pointer',
                      background: sel.has(r.userId) ? 'rgba(37,99,235,.07)' : undefined }}>
                      <input type="checkbox" checked={sel.has(r.userId)} onChange={() => toggleOne(r.userId)} />
                      {r.label}
                    </label>
                  ))}
                </div>
              );
            })}
            {!shownGroups.length && <div style={{ padding: 12, fontSize: 12, color: 'var(--c-text-muted)', textAlign: 'center' }}>لا نتائج</div>}
          </div>
          <div style={{ padding: 6, borderTop: '1px solid var(--c-border)', display: 'flex', justifyContent: 'space-between', alignItems: 'center', fontSize: 11 }}>
            <span style={{ color: 'var(--c-text-muted)' }}>{sel.size ? `مختار: ${sel.size}` : 'الكل'}</span>
            <button type="button" onClick={close}
              style={{ fontSize: 11, padding: '3px 12px', borderRadius: 6, border: 'none', background: 'var(--c-accent)', color: '#fff', cursor: 'pointer' }}>تم</button>
          </div>
        </div>
      )}
    </div>
  );
}
