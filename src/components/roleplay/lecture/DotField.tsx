import { useEffect, useRef } from 'react';

const mix = (a: number[], b: number[], k: number) => a.map((v, i) => Math.round(v + (b[i] - v) * k));
const rgb = (hex: string) => [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16));

interface Field { progress: () => number; level: () => number; from: string; to: string; className?: string }

/**
 * نقاط علبة المنتج نفسها كخلفية حيّة: تبدأ برتقالية كبيرة (وجع)، وكلما تقدمت المحاضرة
 * تصغر وتخضرّ (راحة) من جهة البداية، وتنبض مع صوت المدرّب.
 */
export default function DotField({ progress, level, from, to, className = '' }: Field) {
  const ref = useRef<HTMLCanvasElement>(null);
  const read = useRef({ progress, level });
  read.current = { progress, level };
  useEffect(() => {
    const cv = ref.current!, g = cv.getContext('2d')!;
    const A = rgb(from), B = rgb(to);
    const still = matchMedia('(prefers-reduced-motion: reduce)').matches;
    let raf = 0, last = 0, front = read.current.progress(), lv = 0;
    const draw = (now: number) => {
      raf = requestAnimationFrame(draw);
      if (now - last < (still ? 500 : 33)) return;
      last = now;
      const dpr = Math.min(2, devicePixelRatio || 1), w = cv.clientWidth, h = cv.clientHeight;
      if (!w || !h) return;
      if (cv.width !== Math.round(w * dpr) || cv.height !== Math.round(h * dpr)) { cv.width = Math.round(w * dpr); cv.height = Math.round(h * dpr); }
      front += (read.current.progress() - front) * 0.05;
      lv += (read.current.level() - lv) * 0.2;
      g.setTransform(dpr, 0, 0, dpr, 0, 0); g.clearRect(0, 0, w, h);
      const step = Math.max(17, Math.min(28, w / 34)), rows = Math.ceil(h / (step * 0.87));
      for (let r = 0; r < rows; r++) for (let x = (r % 2) * step / 2; x < w + step; x += step) {
        const y = h - r * step * 0.87 - step * 0.4;
        const along = 1 - x / w;                                   // من اليمين لليسار مع قراءة العربية
        const eased = Math.min(1, Math.max(0, (front * 1.25 - along) / 0.25)); // 0 وجع .. 1 راحة
        const wave = still ? 0 : Math.sin(now / 900 + x / 90 + r * 0.5) * 0.08;
        const rad = step * (0.4 - eased * 0.28) * (1 + wave + lv * 0.22 * (1 - r / rows));
        const c = mix(A, B, eased);
        g.fillStyle = `rgba(${c[0]},${c[1]},${c[2]},${(1 - r / rows) * (0.5 - eased * 0.12)})`;
        g.beginPath(); g.arc(x, y, Math.max(0.5, rad), 0, 7); g.fill();
      }
    };
    raf = requestAnimationFrame(draw);
    return () => cancelAnimationFrame(raf);
  }, [from, to]);
  return <canvas ref={ref} className={`lx-dots ${className}`} aria-hidden="true" />;
}
