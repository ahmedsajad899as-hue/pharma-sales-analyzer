import { useEffect, useRef, useState } from 'react';

/**
 * شريط تحميل «من نقطة إلى نقطة»: يبدأ من نقطة البداية ويصل نقطة النهاية حين تكتمل كل
 * طلبات الصفحة فعلاً. كل خطوة (طلب) انتهت تدفعه قفزة حقيقية، وبين القفزات يزحف ببطء
 * نحو حدّ الخطوة الجارية دون أن يتجاوزه — فلا يصل النهاية قبل آخر طلب.
 */
export interface LoadStep { key: string; label: string; loading: boolean }

const CSS = `
@keyframes ltShimmer { 0% { transform: translateX(120%); } 100% { transform: translateX(-220%); } }
@keyframes ltPulse { 0%,100% { box-shadow: 0 0 0 0 rgba(13,148,136,.45); } 50% { box-shadow: 0 0 0 6px rgba(13,148,136,0); } }
@keyframes ltPop { 0% { transform: scale(.4); } 70% { transform: scale(1.25); } 100% { transform: scale(1); } }
@keyframes ltFadeIn { from { opacity: 0; transform: translateY(-2px); } to { opacity: 1; transform: none; } }
`;

export default function LoadingTrack({ steps, width = 220 }: { steps: LoadStep[]; width?: number }) {
  const anyLoading = steps.some(s => s.loading);
  const seen = useRef<Set<string>>(new Set());
  const phaseRef = useRef<'idle' | 'run' | 'done'>('idle');
  const [phase, setPhase] = useState<'idle' | 'run' | 'done'>('idle');
  const [pct, setPct] = useState(0);
  const wrapRef = useRef<HTMLDivElement>(null);
  const [rtl, setRtl] = useState(true);
  const stepsRef = useRef(steps); stepsRef.current = steps;

  const sig = steps.map(s => `${s.key}:${s.loading ? 1 : 0}`).join('|');
  const total = Math.max(1, seen.current.size);
  const doneCount = [...seen.current].filter(k => !steps.find(s => s.key === k)?.loading).length;

  const go = (p: typeof phase) => { phaseRef.current = p; setPhase(p); };

  useEffect(() => {
    if (anyLoading) {
      if (phaseRef.current !== 'run') { seen.current = new Set(); setPct(3); go('run'); }
      for (const s of steps) if (s.loading) seen.current.add(s.key);
      return;
    }
    if (phaseRef.current === 'run') {
      setPct(100);
      go('done');
      const t = setTimeout(() => { go('idle'); setPct(0); }, 1100);
      return () => clearTimeout(t);
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sig]);

  // زحف هادئ داخل الخطوة الجارية: يقترب من حدّها ولا يبلغه
  useEffect(() => {
    if (phase !== 'run') return;
    const id = setInterval(() => {
      const n = Math.max(1, seen.current.size);
      const done = [...seen.current].filter(k => !stepsRef.current.find(s => s.key === k)?.loading).length;
      const floor = (done / n) * 100;
      const cap = Math.min(96, floor + (100 / n) * 0.85);
      setPct(p => { const b = Math.max(p, floor); return b + Math.max(0, (cap - b) * 0.05); });
    }, 120);
    return () => clearInterval(id);
  }, [phase]);

  useEffect(() => {
    if (wrapRef.current) setRtl(getComputedStyle(wrapRef.current).direction !== 'ltr');
  }, [phase]);

  if (phase === 'idle') return null;

  const done = phase === 'done';
  const current = steps.find(s => s.loading);
  const shown = Math.min(100, Math.max(0, pct));
  const teal = '#0d9488';

  return (
    <div ref={wrapRef} style={{ display: 'inline-flex', alignItems: 'center', gap: 8, animation: 'ltFadeIn .25s ease-out', opacity: done ? 0.95 : 1, transition: 'opacity .4s' }} role="progressbar" aria-valuenow={Math.round(shown)} aria-valuemin={0} aria-valuemax={100}>
      <style>{CSS}</style>
      <div style={{ position: 'relative', width, height: 14, display: 'flex', alignItems: 'center' }}>
        {/* المسار */}
        <div style={{ position: 'absolute', insetInline: 5, height: 4, borderRadius: 99, background: 'repeating-linear-gradient(90deg, #e2e8f0 0 6px, #f1f5f9 6px 9px)' }} />
        {/* الجزء المقطوع */}
        <div style={{
          position: 'absolute', insetInlineStart: 5, height: 4, borderRadius: 99, overflow: 'hidden',
          width: `calc((100% - 10px) * ${shown / 100})`,
          background: `linear-gradient(to ${rtl ? 'left' : 'right'}, #99f6e4, ${teal} 70%, #0f766e)`,
          transition: 'width .35s cubic-bezier(.22,.9,.3,1)',
        }}>
          {!done && <div style={{ position: 'absolute', inset: 0, width: '45%', background: 'linear-gradient(90deg, transparent, rgba(255,255,255,.75), transparent)', animation: 'ltShimmer 1.3s linear infinite' }} />}
        </div>
        {/* نقطة البداية */}
        <span style={{ position: 'absolute', insetInlineStart: 0, width: 10, height: 10, borderRadius: '50%', background: teal, boxShadow: '0 0 0 2px #fff' }} />
        {/* رأس الشريط المتحرك */}
        {!done && (
          <span style={{
            position: 'absolute', insetInlineStart: `calc(5px + (100% - 10px) * ${shown / 100} - 6px)`,
            width: 12, height: 12, borderRadius: '50%', background: '#fff', border: `2.5px solid ${teal}`,
            animation: 'ltPulse 1.2s ease-in-out infinite', transition: 'inset-inline-start .35s cubic-bezier(.22,.9,.3,1)', boxSizing: 'border-box',
          }} />
        )}
        {/* نقطة النهاية — تمتلئ بعلامة صح عند الوصول */}
        <span style={{
          position: 'absolute', insetInlineEnd: -3, width: done ? 16 : 10, height: done ? 16 : 10, borderRadius: '50%',
          background: done ? teal : '#fff', border: done ? 'none' : '2px solid #cbd5e1', boxSizing: 'border-box',
          display: 'flex', alignItems: 'center', justifyContent: 'center', color: '#fff', fontSize: 10, fontWeight: 900,
          animation: done ? 'ltPop .4s ease-out' : undefined, boxShadow: done ? '0 0 0 3px rgba(13,148,136,.18)' : undefined,
        }}>{done ? '✓' : ''}</span>
      </div>
      <span style={{ fontSize: 11, fontWeight: 700, color: done ? teal : '#64748b', whiteSpace: 'nowrap', minWidth: 70 }}>
        {done ? 'اكتمل التحميل' : <>{current?.label ?? 'جاري التحميل'}… <span style={{ color: '#94a3b8', fontWeight: 600, direction: 'ltr', unicodeBidi: 'isolate' }}>{Math.min(doneCount, total)}/{total}</span></>}
      </span>
    </div>
  );
}
