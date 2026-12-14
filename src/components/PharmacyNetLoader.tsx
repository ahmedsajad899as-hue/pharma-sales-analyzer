import { useEffect, useState } from 'react';
import PharmacyNetTubes, { TUBES_CSS } from './PharmacyNetTubes';

// شاشة انتظار تفاعلية لصفحة Pharmacy Net: خريطة شبكة صيدليات تتكوّن أمام
// المستخدم (مركز بيانات → خطوط → صيدليات → حزم بيانات تتحرك) + مراحل العملية
// + تلميحات استخدام متبدّلة. كلها SVG/CSS بلا مكتبات، وتحترم reduced-motion.

const HUB = { x: 240, y: 112 };

// مواقع ثابتة (لا عشوائية بين الرسومات) — ثلاث «مناطق» ملوّنة حول المركز.
const NODES: { x: number; y: number; c: number }[] = [
  { x: 70, y: 48, c: 0 }, { x: 118, y: 86, c: 0 }, { x: 56, y: 128, c: 0 }, { x: 128, y: 160, c: 0 },
  { x: 330, y: 40, c: 1 }, { x: 392, y: 72, c: 1 }, { x: 432, y: 34, c: 1 }, { x: 360, y: 118, c: 1 },
  { x: 300, y: 186, c: 2 }, { x: 382, y: 172, c: 2 }, { x: 214, y: 196, c: 2 }, { x: 440, y: 148, c: 2 },
];
const AREA_COLORS = ['#3b82f6', '#10b981', '#f59e0b'];

const STAGES = [
  { icon: '📂', label: 'قراءة ملفات المبيعات' },
  { icon: '🏪', label: 'تجميع الصيدليات' },
  { icon: '🗺️', label: 'ربط المناطق والمندوبين' },
  { icon: '📊', label: 'حساب الطلبات والقيم' },
];

const TIPS = [
  'ابحث بأكثر من كلمة بينها مسافة — مثلاً: اسم صيدلية واسم ايتم معاً',
  'غيّر «تجميع» إلى المنطقة أو المندوب لرؤية الصورة من زاوية أخرى',
  'تبويب «التنبيهات» يكشف الصيدليات التي توقفت عن طلب ايتم',
  'زر «تصدير إكسل» يصدّر ما تراه على الشاشة بنفس الفلاتر',
  'اضغط على أي صيدلية لرؤية طلباتها وأكثر ايتماتها مبيعاً',
];

const CYCLE = 7; // ثوانٍ — دورة ظهور الشبكة كاملة

type LoaderStyle = 'tubes' | 'map';
const STYLE_KEY = 'pn-loader-style';

// الغلاف: يختار شكل الانتظار (أنابيب / خريطة) ويحفظ الاختيار في المتصفح،
// ويعرض أسفله تلميحاً متبدّلاً ورسالة «الملفات كبيرة» إذا طال الانتظار.
export default function PharmacyNetLoader() {
  const [style, setStyle] = useState<LoaderStyle>(() => {
    try { return (localStorage.getItem(STYLE_KEY) as LoaderStyle) === 'map' ? 'map' : 'tubes'; } catch { return 'tubes'; }
  });
  const [tip, setTip] = useState(() => Math.floor(Math.random() * TIPS.length));
  const [secs, setSecs] = useState(0);

  useEffect(() => {
    const t = setInterval(() => setTip(v => (v + 1) % TIPS.length), 4500);
    const c = setInterval(() => setSecs(v => v + 1), 1000);
    return () => { clearInterval(t); clearInterval(c); };
  }, []);

  const pick = (v: LoaderStyle) => {
    setStyle(v);
    try { localStorage.setItem(STYLE_KEY, v); } catch { /* ignore */ }
  };

  return (
    <div className="pnl-wrap" role="status" aria-live="polite" aria-label="جاري تحميل الصيدليات">
      <style>{LOADER_CSS}{TUBES_CSS}</style>

      <div className="pnl-switch" title="شكل شاشة الانتظار">
        <button type="button" className={style === 'tubes' ? 'on' : ''} onClick={() => pick('tubes')}>⚪ أنابيب</button>
        <button type="button" className={style === 'map' ? 'on' : ''} onClick={() => pick('map')}>🗺️ خريطة</button>
      </div>

      {style === 'tubes' ? <PharmacyNetTubes /> : <MapScene />}

      <div className="pnl-tip" key={tip}>
        <span className="pnl-tip-k">💡 تلميح</span> {TIPS[tip]}
      </div>
      {secs >= 6 && (
        <div className="pnl-slow">الملفات كبيرة — نرتّب لك آلاف الصفوف ({secs} ث)…</div>
      )}
    </div>
  );
}

export function MapScene() {
  const [stage, setStage] = useState(0);

  useEffect(() => {
    const s = setInterval(() => setStage(v => Math.min(v + 1, STAGES.length - 1)), 1500);
    return () => clearInterval(s);
  }, []);

  return (
    <>
      <svg className="pnl-map" viewBox="0 0 480 224" aria-hidden="true">
        <defs>
          <pattern id="pnl-grid" width="24" height="24" patternUnits="userSpaceOnUse">
            <path d="M24 0H0V24" fill="none" stroke="#e8edf6" strokeWidth="1" />
          </pattern>
          <radialGradient id="pnl-glow">
            <stop offset="0%" stopColor="#3b82f6" stopOpacity=".35" />
            <stop offset="100%" stopColor="#3b82f6" stopOpacity="0" />
          </radialGradient>
        </defs>

        <rect width="480" height="224" rx="14" fill="#f8faff" />
        <rect width="480" height="224" rx="14" fill="url(#pnl-grid)" />
        {/* نهر زخرفي يعطي إحساس الخريطة */}
        <path className="pnl-river" d="M-10 70 C 80 40, 150 120, 230 96 S 360 20, 490 110" />

        {/* مسح رادار يمرّ على الخريطة */}
        <rect className="pnl-scan" x="0" y="0" width="70" height="224" />

        {/* الخطوط من المركز إلى كل صيدلية */}
        {NODES.map((n, i) => (
          <line key={`l${i}`} className="pnl-link" x1={HUB.x} y1={HUB.y} x2={n.x} y2={n.y}
            stroke={AREA_COLORS[n.c]} style={{ animationDelay: `${i * 0.35}s` }} />
        ))}

        {/* حزم البيانات تتنقّل على الخطوط */}
        {NODES.map((n, i) => (
          <circle key={`p${i}`} r="2.6" fill={AREA_COLORS[n.c]} className="pnl-packet">
            <animateMotion dur={`${1.6 + (i % 4) * 0.3}s`} begin={`${0.6 + i * 0.35}s`} repeatCount="indefinite"
              path={i % 2 ? `M${n.x},${n.y} L${HUB.x},${HUB.y}` : `M${HUB.x},${HUB.y} L${n.x},${n.y}`} />
          </circle>
        ))}

        {/* الصيدليات */}
        {NODES.map((n, i) => (
          <g key={`n${i}`} className="pnl-node" style={{ animationDelay: `${0.3 + i * 0.35}s`, transformOrigin: `${n.x}px ${n.y}px` }}>
            <circle cx={n.x} cy={n.y} r="11" fill={AREA_COLORS[n.c]} opacity=".14" />
            <circle cx={n.x} cy={n.y} r="6.5" fill="#fff" stroke={AREA_COLORS[n.c]} strokeWidth="2" />
            <path d={`M${n.x - 2.6} ${n.y}h5.2M${n.x} ${n.y - 2.6}v5.2`} stroke={AREA_COLORS[n.c]} strokeWidth="1.8" strokeLinecap="round" />
          </g>
        ))}

        {/* المركز: قاعدة البيانات */}
        <circle cx={HUB.x} cy={HUB.y} r="42" fill="url(#pnl-glow)" />
        <circle className="pnl-ring" cx={HUB.x} cy={HUB.y} r="20" />
        <circle className="pnl-ring pnl-ring2" cx={HUB.x} cy={HUB.y} r="20" />
        <circle cx={HUB.x} cy={HUB.y} r="18" fill="#1e3a8a" />
        <g fill="none" stroke="#fff" strokeWidth="1.6">
          <ellipse cx={HUB.x} cy={HUB.y - 6} rx="7.5" ry="2.8" />
          <path d={`M${HUB.x - 7.5} ${HUB.y - 6}v11c0 1.6 3.4 2.8 7.5 2.8s7.5-1.2 7.5-2.8v-11`} />
          <path d={`M${HUB.x - 7.5} ${HUB.y - 0.5}c0 1.6 3.4 2.8 7.5 2.8s7.5-1.2 7.5-2.8`} />
        </g>
      </svg>

      {/* المراحل */}
      <div className="pnl-stages">
        {STAGES.map((s, i) => {
          const state = i < stage ? 'done' : i === stage ? 'active' : 'todo';
          return (
            <div key={i} className={`pnl-stage pnl-${state}`}>
              <span className="pnl-dot">{state === 'done' ? '✓' : s.icon}</span>
              <span className="pnl-lbl">{s.label}</span>
            </div>
          );
        })}
      </div>

      <div className="pnl-bar"><span /></div>

    </>
  );
}

export const LOADER_CSS = `
.pnl-wrap{position:relative;max-width:580px;margin:26px auto;padding:18px 18px 14px;background:#fff;border:1px solid var(--c-border,#e5e9f2);
  border-radius:16px;box-shadow:0 8px 28px rgba(30,58,138,.08);display:flex;flex-direction:column;gap:12px;animation:pnl-in .35s ease-out}
.pnl-map{width:100%;height:auto;display:block}
.pnl-switch{align-self:flex-end;display:flex;gap:2px;padding:2px;border-radius:99px;background:rgba(255,255,255,.85);border:1px solid #e3e8f2;box-shadow:0 2px 6px rgba(0,0,0,.05)}
.pnl-switch button{border:0;background:transparent;font:inherit;font-size:10.5px;padding:3px 9px;border-radius:99px;color:#64748b;cursor:pointer}
.pnl-switch button.on{background:#4c1d95;color:#fff;font-weight:700}
.pnl-river{fill:none;stroke:#cfe0fb;stroke-width:9;stroke-linecap:round;opacity:.7}
.pnl-scan{fill:url(#pnl-glow);opacity:.0;animation:pnl-scan 3.2s linear infinite}
.pnl-link{stroke-width:1.4;stroke-dasharray:260;stroke-dashoffset:260;opacity:.55;animation:pnl-draw ${CYCLE}s ease-out infinite}
.pnl-node{opacity:0;transform:scale(.2);animation:pnl-pop ${CYCLE}s cubic-bezier(.34,1.56,.64,1) infinite}
.pnl-packet{opacity:.9}
.pnl-ring{fill:none;stroke:#3b82f6;stroke-width:2;transform-origin:${HUB.x}px ${HUB.y}px;animation:pnl-pulse 2s ease-out infinite}
.pnl-ring2{animation-delay:1s}
.pnl-stages{display:grid;grid-template-columns:repeat(4,1fr);gap:6px}
.pnl-stage{display:flex;flex-direction:column;align-items:center;gap:5px;text-align:center;font-size:11.5px;color:var(--c-text-muted,#94a3b8);transition:color .3s}
.pnl-dot{width:30px;height:30px;border-radius:50%;display:grid;place-items:center;font-size:14px;background:#f1f4fa;border:2px solid #e3e8f2;transition:all .3s}
.pnl-active{color:var(--c-accent,#2563eb);font-weight:700}
.pnl-active .pnl-dot{background:#eff5ff;border-color:var(--c-accent,#2563eb);animation:pnl-bob 1s ease-in-out infinite}
.pnl-done{color:#059669}
.pnl-done .pnl-dot{background:#ecfdf5;border-color:#10b981;color:#059669;font-weight:800}
.pnl-bar{height:5px;border-radius:99px;background:#eef2f9;overflow:hidden;position:relative}
.pnl-bar span{position:absolute;inset:0;width:40%;border-radius:99px;background:linear-gradient(90deg,#3b82f6,#10b981,#f59e0b);animation:pnl-slide 1.4s ease-in-out infinite}
.pnl-tip{font-size:12.5px;color:var(--c-text-secondary,#475569);text-align:center;min-height:20px;animation:pnl-fade .5s ease-out}
.pnl-tip-k{font-weight:700;color:#b45309}
.pnl-slow{font-size:11.5px;color:var(--c-text-muted,#94a3b8);text-align:center;animation:pnl-fade .5s ease-out}
@keyframes pnl-in{from{opacity:0;transform:translateY(6px)}to{opacity:1;transform:none}}
@keyframes pnl-draw{0%{stroke-dashoffset:260}14%,88%{stroke-dashoffset:0;opacity:.55}100%{stroke-dashoffset:0;opacity:0}}
@keyframes pnl-pop{0%{opacity:0;transform:scale(.2)}10%,88%{opacity:1;transform:scale(1)}100%{opacity:0;transform:scale(.6)}}
@keyframes pnl-pulse{0%{transform:scale(1);opacity:.7}100%{transform:scale(2.4);opacity:0}}
@keyframes pnl-scan{0%{transform:translateX(-80px);opacity:.0}10%{opacity:.6}90%{opacity:.6}100%{transform:translateX(500px);opacity:0}}
@keyframes pnl-bob{0%,100%{transform:translateY(0)}50%{transform:translateY(-3px)}}
@keyframes pnl-slide{0%{transform:translateX(160%)}100%{transform:translateX(-260%)}}
@keyframes pnl-fade{from{opacity:0;transform:translateY(4px)}to{opacity:1;transform:none}}
@media (max-width:600px){.pnl-wrap{margin:12px 0;padding:12px}.pnl-stage{font-size:10px}.pnl-dot{width:26px;height:26px;font-size:12px}}
@media (prefers-reduced-motion:reduce){.pnl-wrap *{animation:none!important}.pnl-node{opacity:1;transform:none}.pnl-link{stroke-dashoffset:0}.pnl-packet{display:none}}
`;
