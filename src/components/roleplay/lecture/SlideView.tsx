import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { camera, type Ink, type Rect, type View } from '../../../lib/lecture';

type SlideState = Extract<View, { kind: 'slide' }>;

/** مقاس العنصر بالبكسل — الكاميرا تحتاجه لتضع المقطع المطلوب داخل الشاشة على أي جهاز. */
export function useSize<T extends HTMLElement>() {
  const ref = useRef<T>(null);
  const [size, setSize] = useState({ w: 0, h: 0 });
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const read = () => setSize(s => (s.w === el.clientWidth && s.h === el.clientHeight ? s : { w: el.clientWidth, h: el.clientHeight }));
    read();
    const ro = new ResizeObserver(read);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  return { ref, ...size };
}

const pct = ([x, y, w, h]: Rect): CSSProperties => ({ left: `${x * 100}%`, top: `${y * 100}%`, width: `${w * 100}%`, height: `${h * 100}%` });

/** حبر المدرّب: دائرة أو خط أو شطب يُرسم بالقلم أمام المشاهد. */
function InkMark({ ink }: { ink: Ink }) {
  const [x, y, w, h] = [ink.r[0] * 1600, ink.r[1] * 900, ink.r[2] * 1600, ink.r[3] * 900];
  const cx = x + w / 2, cy = y + h / 2, a = w * 0.6, b = h * 0.68;
  const d = ink.t === 'circle'
    ? `M ${cx - a * 0.35} ${cy - b * 0.96} C ${cx - a * 1.25} ${cy - b * 0.7}, ${cx - a * 1.1} ${cy + b * 1.05}, ${cx} ${cy + b} C ${cx + a * 1.2} ${cy + b * 0.95}, ${cx + a * 1.15} ${cy - b * 0.95}, ${cx - a * 0.1} ${cy - b * 1.04} C ${cx - a * 0.5} ${cy - b * 1.05}, ${cx - a * 0.8} ${cy - b * 0.8}, ${cx - a * 0.9} ${cy - b * 0.5}`
    : ink.t === 'under'
      ? `M ${x} ${y + h * 1.05} q ${w * 0.25} ${-h * 0.16} ${w * 0.5} ${-h * 0.02} t ${w * 0.5} ${-h * 0.05}`
      : `M ${x - 8} ${y + h * 0.85} L ${x + w + 8} ${y + h * 0.15} M ${x} ${y + h * 0.12} L ${x + w} ${y + h * 0.9}`;
  return <path className="lx-ink" d={d} pathLength={1} />;
}

interface Props { view: SlideState; src: (n: number) => string; children?: ReactNode }

/**
 * السلايد تحت كاميرا: تقرّب على المقطع الذي يحچي عنه المدرّب، تعتم الباقي، ترسم بالقلم،
 * أو تسحب صورة من السلايد وتكبّرها. children تُرسم بإحداثيات السلايد (مناطق لعبة «ادوس على الصورة»).
 */
export default function SlideView({ view, src, children }: Props) {
  const { ref, w, h } = useSize<HTMLDivElement>();
  const [prev, setPrev] = useState<SlideState | null>(null);
  const last = useRef(view);
  useEffect(() => {
    if (last.current.n !== view.n) { setPrev(last.current); const t = setTimeout(() => setPrev(null), 700); last.current = view; return () => clearTimeout(t); }
    last.current = view;
  }, [view]);

  const layer = (v: SlideState, out: boolean) => {
    const c = camera(v.cam, w, h);
    return (
      <div key={v.n} className={`lx-slide ${out ? 'is-out' : ''}`} style={{ width: w, height: w * 9 / 16, transform: `translate3d(${c.x}px,${c.y}px,0) scale(${c.s})`, ['--cam' as string]: c.s }}>
        <img src={src(v.n)} alt="" draggable={false} />
        {!out && <div className={`lx-focus ${v.focus ? 'is-on' : ''}`} style={v.focus ? pct(v.focus) : undefined} />}
        {!out && v.ink && <svg viewBox="0 0 1600 900" className="lx-inks" aria-hidden="true">{v.ink.map((i, k) => <InkMark key={`${i.t}${i.r}${k}`} ink={i} />)}</svg>}
        {!out && children}
      </div>
    );
  };

  return (
    <div className="lx-cam" ref={ref}>
      {w > 0 && <>
        {prev && prev.n !== view.n && layer(prev, true)}
        {layer(view, false)}
        {view.pop && <Pop key={`${view.n}-${view.pop}`} rect={view.pop} cam={view.cam} w={w} h={h} src={src(view.n)} />}
      </>}
    </div>
  );
}

/** صورة تخرج من مكانها في السلايد وتكبر في وسط الشاشة. */
function Pop({ rect, cam, w, h, src }: { rect: Rect; cam: Rect | null; w: number; h: number; src: string }) {
  const [x, y, rw, rh] = rect;
  const c = camera(cam, w, h);
  const sw = rw * w, sh = rh * (w * 9 / 16);          // حجمها على السلايد قبل تكبير الكاميرا
  const s = Math.min((w * 0.84) / sw, (h * 0.62) / sh);
  const W = sw * s, H = sh * s;
  const from = { x: c.x + (x + rw / 2) * w * c.s - w / 2, y: c.y + (y + rh / 2) * (w * 9 / 16) * c.s - h / 2, k: c.s / s };
  return <>
    <div className="lx-dim" />
    <div className="lx-pop" style={{
      width: W, height: H, marginLeft: -W / 2, marginTop: -H / 2,
      backgroundImage: `url("${src}")`, backgroundSize: `${W / rw}px ${H / rh}px`, backgroundPosition: `${-x * W / rw}px ${-y * H / rh}px`,
      ['--fx' as string]: `${from.x}px`, ['--fy' as string]: `${from.y}px`, ['--fk' as string]: from.k,
    }} />
  </>;
}
