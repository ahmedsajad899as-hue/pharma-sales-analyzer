// طيّ المناطق الفرعية تحت الرئيسية في شبكات اختيار المناطق: مطوية افتراضياً، وسهم على
// الرئيسية يظهرها أو يخفيها. أثناء البحث تظهر كل النتائج بلا طيّ.
import { useEffect, useState } from 'react';
import { orderAreaTree, type TreeArea } from '../lib/areaTree';

export interface FoldRow<T> { area: T; /** فرعياتها في نفس القائمة (فارغة = بلا سهم) */ kids: number[]; open: boolean }

/** resetKey: تغيّره (فتح مستخدم آخر) يعيد الكل مطوياً. */
export function useAreaFold(resetKey: unknown) {
  const [open, setOpen] = useState<Set<number>>(new Set());
  useEffect(() => { setOpen(new Set()); }, [resetKey]);
  const toggle = (id: number) => setOpen(prev => {
    const next = new Set(prev);
    if (next.has(id)) next.delete(id); else next.add(id);
    return next;
  });
  /** الفرعية التي رئيسيتها خارج القائمة (قسم آخر) تبقى ظاهرة كي لا تضيع. */
  const rows = <T extends TreeArea>(list: T[], searching: boolean): FoldRow<T>[] => {
    const ordered = orderAreaTree(list);
    if (searching) return ordered.map(area => ({ area, kids: [], open: true }));
    const present = new Set(list.map(a => a.id));
    const kids = new Map<number, number[]>();
    for (const a of list) if (a.parentId && present.has(a.parentId)) kids.set(a.parentId, [...(kids.get(a.parentId) ?? []), a.id]);
    return ordered
      .filter(a => !(a.parentId && present.has(a.parentId)) || open.has(a.parentId))
      .map(area => ({ area, kids: kids.get(area.id) ?? [], open: open.has(area.id) }));
  };
  return { rows, toggle };
}

/** المطوية تحمل علامة «بلا مندوب» عن فرعياتها المخفية. */
export const foldedMark = (row: FoldRow<TreeArea>, marked: Set<number>): boolean =>
  marked.has(row.area.id) || (!row.open && row.kids.some(id => marked.has(id)));

/** خلفية المنطقة الفرعية غير المؤشَّرة: رمادي خفيف يميّزها عن الرئيسية (المؤشَّرة تبقى بلون التأشير). */
export const SUB_AREA_BG = '#eceff3';

/** سهم الرئيسية. داخل <label>: الضغط عليه لا يغيّر التأشير. */
export function FoldArrow({ row, onToggle }: { row: FoldRow<TreeArea>; onToggle: (id: number) => void }) {
  if (!row.kids.length) return null;
  const text = row.open ? 'إخفاء المناطق الفرعية' : 'إظهار المناطق الفرعية';
  return (
    <button type="button" title={text} aria-label={`${text}: ${row.area.name}`} aria-expanded={row.open}
      onClick={e => { e.preventDefault(); e.stopPropagation(); onToggle(row.area.id); }}
      style={{ marginInlineStart: 'auto', flexShrink: 0, width: 28, height: 28, display: 'inline-flex', alignItems: 'center', justifyContent: 'center', border: 'none', borderRadius: 7, background: 'transparent', color: '#64748b', cursor: 'pointer', padding: 0 }}>
      <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round"
        style={{ transform: row.open ? 'rotate(180deg)' : 'none', transition: 'transform .15s' }}><path d="M6 9l6 6 6-6" /></svg>
    </button>
  );
}
