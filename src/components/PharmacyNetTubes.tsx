import { useEffect, useRef, useState } from 'react';

// مشهد «الأنابيب»: كرات لامعة — كل كرة تحمل اسم صيدلية/منطقة/مندوب/ايتم —
// تتدحرج داخل أنابيب ناعمة حتى تصل بطاقة «تجميع البيانات» فتستقر في خانة صفّها.
// امتلاء كل الصفوف = ومضة ✓ ثم تبدأ دورة جديدة. الحركة بـ requestAnimationFrame
// على عناصر SVG مباشرة (بلا إعادة رسم React لكل إطار).

type Row = { label: string; color: string; dark: string; light: string; side: 'L' | 'R'; y: number; tube: string; names: string[] };

const ROWS: Row[] = [
  { label: 'الصيدليات', color: '#8b5cf6', dark: '#5b21b6', light: '#f1ebff', side: 'L', y: 80,
    tube: 'M-24 22 H66 Q100 22 100 54 Q100 80 132 80 H190',
    names: ['صيدلية الشفاء', 'صيدلية النور', 'صيدلية الحياة', 'صيدلية دجلة', 'صيدلية الرحمة', 'صيدلية بغداد'] },
  { label: 'المناطق', color: '#3b82f6', dark: '#1e40af', light: '#e9f1ff', side: 'R', y: 120,
    tube: 'M544 54 H474 Q442 54 442 86 Q442 120 410 120 H330',
    names: ['الكرادة', 'المنصور', 'زيونة', 'الأعظمية', 'الكاظمية', 'اليرموك'] },
  { label: 'المندوبين', color: '#14b8a6', dark: '#0f766e', light: '#e6f8f5', side: 'L', y: 160,
    tube: 'M-24 240 H38 Q70 240 70 208 V190 Q70 160 102 160 H190',
    names: ['أحمد', 'زينب', 'علي', 'مريم', 'حسين', 'مصطفى'] },
  { label: 'الايتمات', color: '#ec4899', dark: '#9d174d', light: '#fdecf5', side: 'R', y: 200,
    tube: 'M544 236 H500 Q470 236 470 206 Q470 176 440 176 H400 Q372 176 372 200 H330',
    names: ['باراسيتامول', 'أموكسيسيلين', 'أوميبرازول', 'أزيثرومايسين', 'إيبوبروفين', 'ميتفورمين'] },
];
const SLOTS = 4;
const POOL = 9;
const CARD = { x: 190, y: 26, w: 140, h: 212 };

const ease = (p: number) => (p < 0.5 ? 2 * p * p : 1 - Math.pow(-2 * p + 2, 2) / 2);

export default function PharmacyNetTubes() {
  const pathRefs = useRef<(SVGPathElement | null)[]>([]);
  const ballRefs = useRef<(SVGGElement | null)[]>([]);
  const textRefs = useRef<(SVGTextElement | null)[]>([]);
  const [filled, setFilled] = useState<number[]>(() => ROWS.map(() => 0));
  const [last, setLast] = useState<string[]>(() => ROWS.map(() => ''));
  const [done, setDone] = useState(false);
  const filledRef = useRef(filled);
  filledRef.current = filled;
  const pausedRef = useRef(false);

  useEffect(() => {
    if (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) {
      setFilled(ROWS.map(() => 2));
      return;
    }
    type Ball = { on: boolean; row: number; t0: number; dur: number; len: number };
    const balls: Ball[] = Array.from({ length: POOL }, () => ({ on: false, row: 0, t0: 0, dur: 0, len: 0 }));
    const inFlight = ROWS.map(() => 0);
    const nameIdx = ROWS.map((_, i) => i);
    const rowLast = ROWS.map(() => -1e9);
    let lastSpawn = 0;
    let raf = 0;

    const spawn = (now: number) => {
      const free = balls.findIndex(b => !b.on);
      if (free < 0) return;
      // صفّ ما زال فيه مكان (مع حساب الكرات التي في الطريق إليه)
      // ومسافة دنيا بين كرتين على نفس الأنبوب حتى لا تتلاصق الأسماء؛ الأولوية للأقل امتلاءً
      const open = ROWS.map((_, i) => i).filter(i => filledRef.current[i] + inFlight[i] < SLOTS && now - rowLast[i] > 950);
      if (!open.length) return;
      const load = (i: number) => filledRef.current[i] + inFlight[i] + Math.random() * 1.5;
      const row = open.reduce((a, b) => (load(b) < load(a) ? b : a));
      rowLast[row] = now;
      const path = pathRefs.current[row];
      const g = ballRefs.current[free];
      const tx = textRefs.current[free];
      if (!path || !g || !tx) return;
      const r = ROWS[row];
      const name = r.names[nameIdx[row]++ % r.names.length];
      tx.textContent = name;
      g.setAttribute('data-name', name);
      g.querySelector('circle')?.setAttribute('fill', `url(#pnt-ball${row})`);
      const len = path.getTotalLength();
      balls[free] = { on: true, row, t0: now, dur: 1500 + len * 2.2, len };
      inFlight[row]++;
      g.style.opacity = '1';
    };

    const frame = (now: number) => {
      if (!pausedRef.current && now - lastSpawn > 380) { spawn(now); lastSpawn = now; }
      balls.forEach((b, i) => {
        if (!b.on) return;
        const g = ballRefs.current[i];
        const path = pathRefs.current[b.row];
        if (!g || !path) return;
        const p = (now - b.t0) / b.dur;
        if (p >= 1) {
          b.on = false;
          inFlight[b.row]--;
          g.style.opacity = '0';
          const row = b.row;
          const name = g.getAttribute('data-name') || '';
          setFilled(f => f.map((v, k) => (k === row ? Math.min(SLOTS, v + 1) : v)));
          setLast(l => l.map((v, k) => (k === row ? name : v)));
          return;
        }
        const pt = path.getPointAtLength(ease(p) * b.len);
        g.setAttribute('transform', `translate(${pt.x.toFixed(1)},${pt.y.toFixed(1)})`);
      });
      raf = requestAnimationFrame(frame);
    };
    raf = requestAnimationFrame(frame);
    return () => cancelAnimationFrame(raf);
  }, []);

  // كل الصفوف امتلأت → ومضة ✓ ثم دورة جديدة
  useEffect(() => {
    if (done || !filled.every(v => v >= SLOTS)) return;
    pausedRef.current = true;
    setDone(true);
    const t = setTimeout(() => {
      setFilled(ROWS.map(() => 0));
      setLast(ROWS.map(() => ''));
      setDone(false);
      pausedRef.current = false;
    }, 1300);
    return () => clearTimeout(t);
  }, [filled, done]);

  return (
    <svg className="pnt-svg" viewBox="0 0 520 260" aria-hidden="true" direction="ltr">
      <defs>
        <linearGradient id="pnt-bg" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stopColor="#f3f0ff" />
          <stop offset="1" stopColor="#e6e9ff" />
        </linearGradient>
        <filter id="pnt-shadow" x="-20%" y="-20%" width="140%" height="160%">
          <feGaussianBlur stdDeviation="4" />
        </filter>
        <filter id="pnt-card-sh" x="-20%" y="-20%" width="140%" height="140%">
          <feDropShadow dx="0" dy="6" stdDeviation="8" floodColor="#4c1d95" floodOpacity=".14" />
        </filter>
        {ROWS.map((r, i) => (
          <radialGradient key={i} id={`pnt-ball${i}`} cx=".35" cy=".3" r=".75">
            <stop offset="0" stopColor="#fff" />
            <stop offset=".28" stopColor={r.color} />
            <stop offset="1" stopColor={r.dark} />
          </radialGradient>
        ))}
      </defs>

      <rect width="520" height="260" rx="16" fill="url(#pnt-bg)" />

      {/* أنابيب زخرفية خافتة للعمق */}
      <g opacity=".45">
        <path d="M150 -20 V8 Q150 30 172 30" className="pnt-tube-body" />
        <path d="M360 290 V262 Q360 248 380 248 H540" className="pnt-tube-body" />
      </g>

      {/* الأنابيب: ظل ثم جسم ثم مجرى ثم لمعة */}
      {ROWS.map((r, i) => (
        <g key={i}>
          <path d={r.tube} className="pnt-tube-shadow" transform="translate(0 7)" filter="url(#pnt-shadow)" />
          <path d={r.tube} className="pnt-tube-edge" />
          <path d={r.tube} className="pnt-tube-body" />
          <path d={r.tube} ref={el => { pathRefs.current[i] = el; }} className="pnt-tube-groove" stroke={r.light} />
          <path d={r.tube} className="pnt-tube-shine" transform="translate(0 -5)" />
        </g>
      ))}

      {/* بطاقة التجميع */}
      <g filter="url(#pnt-card-sh)">
        <rect x={CARD.x} y={CARD.y} width={CARD.w} height={CARD.h} rx="18" fill="#fff" fillOpacity=".88" stroke="#ddd6fe" />
      </g>
      <text x={CARD.x + CARD.w / 2} y={CARD.y + 24} textAnchor="middle" className={`pnt-head ${done ? 'pnt-head-done' : ''}`}>
        {done ? '✓ تم التجميع' : 'تجميع البيانات'}
      </text>
      {!done && (
        <g>
          {[0, 1, 2].map(k => (
            <circle key={k} cx={CARD.x + CARD.w / 2 - 8 + k * 8} cy={CARD.y + 35} r="2" className="pnt-typing" style={{ animationDelay: `${k * 0.18}s` }} />
          ))}
        </g>
      )}

      {ROWS.map((r, i) => {
        const left = r.side === 'L';
        const pillX = CARD.x + 8, pillW = CARD.w - 16;
        const slotX = (k: number) => (left ? pillX + 12 + k * 15 : pillX + pillW - 12 - k * 15);
        const labelX = left ? pillX + pillW - 8 : pillX + 8;
        const anchor = left ? 'end' : 'start';
        const full = filled[i] >= SLOTS;
        return (
          <g key={i}>
            <rect x={pillX} y={r.y - 16} width={pillW} height="32" rx="11" fill={r.light}
              className={full ? 'pnt-row-full' : ''} style={{ ['--pnt-c' as string]: r.color }} />
            <text x={labelX} y={r.y - 1} textAnchor={anchor} className="pnt-label" fill={r.dark}>{r.label}</text>
            <text x={labelX} y={r.y + 10} textAnchor={anchor} className="pnt-last" key={last[i]}>{last[i] || '…'}</text>
            {Array.from({ length: SLOTS }, (_, k) => (
              <g key={k}>
                <circle cx={slotX(k)} cy={r.y} r="5.5" fill="#fff" stroke={r.color} strokeOpacity=".35" strokeDasharray="2 2" />
                {k < filled[i] && (
                  <circle cx={slotX(k)} cy={r.y} r="5.5" fill={`url(#pnt-ball${i})`} className="pnt-drop"
                    style={{ transformOrigin: `${slotX(k)}px ${r.y}px` }} />
                )}
              </g>
            ))}
          </g>
        );
      })}

      {/* الكرات المتحركة (مجمّعة مسبقاً، تُحرَّك يدوياً) */}
      {Array.from({ length: POOL }, (_, i) => (
        <g key={i} ref={el => { ballRefs.current[i] = el; }} style={{ opacity: 0 }} transform="translate(-50,-50)">
          <ellipse cx="0" cy="8" rx="6" ry="2" fill="#4c1d95" opacity=".18" />
          <circle r="7" fill="url(#pnt-ball0)" />
          <text ref={el => { textRefs.current[i] = el; }} y="-12" textAnchor="middle" className="pnt-ball-name" />
        </g>
      ))}
    </svg>
  );
}

export const TUBES_CSS = `
.pnt-svg{width:100%;height:auto;display:block;border-radius:16px;direction:ltr}
.pnt-tube-shadow{fill:none;stroke:#5b21b6;stroke-opacity:.16;stroke-width:22;stroke-linecap:round;stroke-linejoin:round}
.pnt-tube-edge{fill:none;stroke:#d9d2fb;stroke-width:24;stroke-linecap:round;stroke-linejoin:round}
.pnt-tube-body{fill:none;stroke:#f7f5ff;stroke-width:20;stroke-linecap:round;stroke-linejoin:round}
.pnt-tube-groove{fill:none;stroke-width:9;stroke-linecap:round;stroke-linejoin:round}
.pnt-tube-shine{fill:none;stroke:#fff;stroke-opacity:.85;stroke-width:3;stroke-linecap:round;stroke-linejoin:round}
.pnt-head{font-size:11.5px;font-weight:800;fill:#4c1d95;transition:fill .3s}
.pnt-head-done{fill:#059669}
.pnt-typing{fill:#a78bfa;animation:pnt-type 1s ease-in-out infinite}
.pnt-label{font-size:10.5px;font-weight:800}
.pnt-last{font-size:8px;fill:#64748b;animation:pnt-fadein .4s ease-out}
.pnt-ball-name{font-size:9px;font-weight:700;fill:#3b0764;stroke:#fff;stroke-width:3px;paint-order:stroke;stroke-linejoin:round}
.pnt-drop{animation:pnt-drop .45s cubic-bezier(.34,1.56,.64,1)}
.pnt-row-full{animation:pnt-glow .6s ease-out}
@keyframes pnt-drop{0%{transform:scale(.2)}100%{transform:scale(1)}}
@keyframes pnt-glow{0%{fill:#fff}100%{}}
@keyframes pnt-type{0%,100%{opacity:.25;transform:translateY(0)}50%{opacity:1;transform:translateY(-2px)}}
@keyframes pnt-fadein{from{opacity:0}to{opacity:1}}
@media (max-width:600px){.pnt-ball-name{font-size:11px}}
`;
