// تغطية المناطق في شاشات تعديل مناطق المندوب (المدير والسوبر أدمن):
//   • منطقة مضافة وهي عند مندوب آخر ← سطر خفيف أعلى القائمة، والحفظ غير ممنوع.
//   • منطقة بلا أي مندوب ← إطار متقطع خفيف.
import { useEffect, useState, type CSSProperties } from 'react';
import type { TreeArea } from '../lib/areaTree';

interface Coverage { known: boolean; isRep: boolean; marketer: boolean; holders: Record<number, string[]> }

/** url = null: لا تحميل. فشل التحميل لا يعطّل النافذة، فقط بلا تنبيهات. */
export function useAreaCoverage(url: string | null, headers: () => Record<string, string>): Coverage | null {
  const [state, setState] = useState<{ url: string; data: Coverage } | null>(null);
  useEffect(() => {
    if (!url) { setState(null); return; }
    let alive = true;
    fetch(url, { headers: headers() }).then(r => (r.ok ? r.json() : null))
      .then(j => { if (alive && j?.data?.known) setState({ url, data: j.data }); })
      .catch(() => {});
    return () => { alive = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [url]);
  return state && state.url === url ? state.data : null;
}

/** picked = المؤشَّر الآن (شاملاً ما يأتي عبر المحافظة). */
export function uncoveredAreaIds(cov: Coverage | null, areas: TreeArea[], picked: Set<number>): Set<number> {
  const out = new Set<number>();
  if (!cov) return out;
  const has = (id: number) => !!cov.holders[id] || (cov.isRep && picked.has(id));
  // رئيسية وُزّعت فرعياتها على المناديب ليست «بلا مندوب»
  const partly = new Set<number>();
  for (const a of areas) if (a.parentId && has(a.id)) partly.add(a.parentId);
  for (const a of areas) if (!has(a.id) && !partly.has(a.id)) out.add(a.id);
  return out;
}

/** outline لا border كي لا تتحرك الخانات. */
export const uncoveredStyle = (on: boolean): CSSProperties =>
  on ? { outline: '1px dashed #f0b429', outlineOffset: -1, borderRadius: 8 } : {};

const repWord = (cov: Coverage) => (cov.marketer ? 'مسوّق' : 'مندوب');

/** اسم المندوب الآخر وحده، خفيفاً تحت المنطقة المؤشَّرة. سطر واحد كي تبقى الخانات متساوية. */
export function AlsoHeld({ cov, id, on }: { cov: Coverage | null; id: number; on: boolean }) {
  const names = cov?.isRep && on ? cov.holders[id] : undefined;
  if (!names) return null;
  return (
    <small title={`عند: ${names.join('، ')}`} style={{ display: 'block', fontSize: 10.5, lineHeight: 1.5, color: '#8a94a6', fontWeight: 400, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
      {names[0]}{names.length > 1 ? ` +${names.length - 1}` : ''}
    </small>
  );
}

/**
 * سطر واحد فوق القائمة: عدد «بلا مندوب» + تنبيه ما أُضيف الآن وهو عند مندوب آخر.
 * ارتفاعه محجوز دائماً كي لا تتحرك القائمة تحت الإصبع لحظة ظهور التنبيه.
 * initial = المؤشَّر قبل التعديل (فارغ لمستخدم جديد).
 */
export function AreaCoverageBar({ cov, areas, picked, initial, uncovered }: {
  cov: Coverage | null; areas: TreeArea[]; picked: Set<number>; initial?: Set<number>; uncovered: number;
}) {
  if (!cov) return null;
  const added = cov.isRep ? areas.filter(a => picked.has(a.id) && !initial?.has(a.id) && cov.holders[a.id]) : [];
  const names = [...new Set(added.flatMap(a => cov.holders[a.id]))];
  const who = names.slice(0, 2).join('، ') + (names.length > 2 ? ` +${names.length - 2}` : '');
  const text = added.length === 1 ? `${added[0].name} موجودة أيضاً عند ${who}` : `${added.length} مناطق موجودة أيضاً عند ${who}`;
  return (
    <div style={{ display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: '4px 12px', minHeight: 26, marginBottom: 6, fontSize: 12, color: '#64748b' }}>
      {uncovered > 0 && (
        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
          <span style={{ width: 20, height: 12, flexShrink: 0, ...uncoveredStyle(true), borderRadius: 4 }} />
          بلا {repWord(cov)}: {uncovered}
        </span>
      )}
      {added.length > 0 && (
        <span role="status" title={added.map(a => `${a.name}: ${cov.holders[a.id].join('، ')}`).join('\n')}
          style={{ padding: '2px 10px', borderRadius: 12, background: '#fffaf0', color: '#a16207' }}>
          {text}
        </span>
      )}
    </div>
  );
}
