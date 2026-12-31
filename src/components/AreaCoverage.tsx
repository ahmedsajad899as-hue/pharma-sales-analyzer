// تغطية المناطق في شاشات تعديل مناطق المندوب (المدير والسوبر أدمن):
//   • منطقة مضافة وهي عند مندوب آخر ← تنبيه بالأسماء، والحفظ غير ممنوع.
//   • منطقة بلا أي مندوب ← إطار متقطع خفيف.
import { useEffect, useMemo, useState, type CSSProperties } from 'react';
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

export function UncoveredLegend({ cov, count }: { cov: Coverage | null; count: number }) {
  if (!cov || !count) return null;
  return (
    <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 12, color: '#64748b', marginBottom: 8 }}>
      <span style={{ width: 22, height: 13, flexShrink: 0, ...uncoveredStyle(true), borderRadius: 4 }} />
      بلا {repWord(cov)}: {count} منطقة
    </div>
  );
}

/** اسم المندوب الآخر تحت المنطقة المؤشَّرة. */
export function AlsoHeld({ cov, id, on }: { cov: Coverage | null; id: number; on: boolean }) {
  const names = cov?.isRep && on ? cov.holders[id] : undefined;
  if (!names) return null;
  return (
    <small title={names.join('، ')} style={{ display: 'block', fontSize: 11, color: '#b45309', fontWeight: 500 }}>
      أيضاً عند {names[0]}{names.length > 1 ? ` +${names.length - 1}` : ''}
    </small>
  );
}

/** initial = المؤشَّر قبل التعديل: التنبيه لما أُضيف الآن فقط. */
export function SharedAreasNotice({ cov, areas, picked, initial }: {
  cov: Coverage | null; areas: TreeArea[]; picked: Set<number>; initial: Set<number>;
}) {
  const byRep = useMemo(() => {
    const out = new Map<string, TreeArea[]>();
    if (!cov?.isRep) return out;
    for (const a of areas) {
      if (!picked.has(a.id) || initial.has(a.id)) continue;
      for (const n of cov.holders[a.id] ?? []) out.set(n, [...(out.get(n) ?? []), a]);
    }
    // الرئيسية تكفي عن ذكر فرعياتها
    for (const [n, list] of out) {
      const ids = new Set(list.map(a => a.id));
      out.set(n, list.filter(a => !(a.parentId && ids.has(a.parentId))));
    }
    return out;
  }, [cov, areas, picked, initial]);
  if (!cov || !byRep.size) return null;
  return (
    <div role="status" style={{ marginTop: 10, maxHeight: 130, overflowY: 'auto', padding: '9px 12px', borderRadius: 10, background: '#fffbeb', border: '1px solid #fcd34d', color: '#92400e', fontSize: 12.5, lineHeight: 1.8 }}>
      <b>⚠️ مناطق أضفتها وهي معيّنة مسبقاً ل{repWord(cov)} آخر:</b>
      {[...byRep].map(([name, list]) => (
        <div key={name}>
          <b>{name}</b>: {list.slice(0, 6).map(a => a.name).join('، ')}{list.length > 6 ? ` و${list.length - 6} غيرها` : ''}
        </div>
      ))}
      <div style={{ color: '#a16207' }}>يمكنك الحفظ، وتبقى المنطقة عند الاثنين.</div>
    </div>
  );
}
