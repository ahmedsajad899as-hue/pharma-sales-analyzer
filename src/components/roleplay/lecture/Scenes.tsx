import { useEffect, useState, type ReactNode } from 'react';

// ════════════════════════════════════════════════════════════════════════════
// مشاهد المحاضرة المتحركة. كل مشهد دالة في رقم الخطوة فقط (step)، فالإرجاع والتقديم
// والمقاطعة تعيده لمكانه الصحيح. الإحداثيات بالنسبة المئوية على عالم 4:3 يتوسط الشاشة.
// ════════════════════════════════════════════════════════════════════════════

type Src = (name: string) => string;
interface PropProps { src: string; x: number; y: number; w: number; on?: boolean; cls?: string; delay?: number }
const Prop = ({ src, x, y, w, on = true, cls = '', delay = 0 }: PropProps) => (
  <span className={`lx-prop ${on ? 'is-on' : ''}`} style={{ left: `${x}%`, top: `${y}%`, width: `${w}%`, transitionDelay: `${on ? delay : 0}s` }}>
    <img src={src} alt="" className={cls} draggable={false} />
  </span>
);
const Tag = ({ x, y, on = true, tone = '', children }: { x: number; y: number; on?: boolean; tone?: string; children: ReactNode }) => (
  <span className={`lx-tag ${on ? 'is-on' : ''} ${tone ? `lx-tag--${tone}` : ''}`} style={{ left: `${x}%`, top: `${y}%` }}>{children}</span>
);

// مواضع «رسائل الوجع» الصاعدة: إزاحة جانبية وتأخير لكل كرة
const BALLS = [[-7, 0], [4, 0.5], [-2, 1], [8, 1.5], [0, 2]];

function Factory({ step, a }: { step: number; a: Src }) {
  const off = step >= 4, calm = step >= 5, guard = step >= 6;
  return <>
    <Prop src={a('x-bell')} x={step === 0 ? 50 : 15} y={step === 0 ? 47 : 17} w={step === 0 ? 42 : 17} on={step < 5} cls={step < 4 ? 'lx-ring' : ''} />
    <Tag x={50} y={86} on={step === 0} tone="hot">الوجع جرس إنذار</Tag>
    {step >= 1 && !guard && <svg className="lx-nerve" viewBox="0 0 100 75" aria-hidden="true"><path pathLength={1} d="M50 46 C44 40 56 35 50 28 S46 20 50 16" className={step === 3 ? 'is-hot' : calm ? 'is-calm' : ''} /></svg>}
    <Prop src={a('x-machine')} x={50} y={74} w={29} on={step >= 1 && !off} cls="lx-shake" />
    <Prop src={a('x-machineoff')} x={guard ? 80 : 50} y={guard ? 62 : 74} w={guard ? 25 : 29} on={off} delay={guard ? 0 : 0.9} />
    <Tag x={80} y={78} on={step === 1 || step === 2}>معمل COX</Tag>
    {(step === 2 || step === 3) && BALLS.map(([dx, d], i) => (
      <span key={`${step}-${i}`} className={`lx-ball ${step === 3 ? 'is-far' : ''}`} style={{ left: `${50 + dx}%`, animationDelay: `${d}s` }}><img src={a('x-pain')} alt="" /></span>
    ))}
    <Tag x={24} y={50} on={step === 2} tone="hot">رسائل الوجع<small>prostaglandin</small></Tag>
    <Prop src={a('x-brainhurt')} x={50} y={18} w={27} on={step >= 3 && !calm} cls="lx-throb" />
    <Prop src={a('x-braincalm')} x={50} y={18} w={27} on={calm && !guard} cls="lx-float" />
    {step === 4 && [38, 50, 62].map((x, i) => <span key={x} className="lx-drop" style={{ left: `${x}%`, animationDelay: `${i * 0.18}s` }}><img src={a('x-diclo')} alt="" /></span>)}
    <Tag x={82} y={74} on={step === 4} tone="or">diclofenac يطفّي المكينة</Tag>
    <Tag x={17} y={42} on={step === 5} tone="ok">الوجع ↓</Tag>
    <Tag x={17} y={56} on={step === 5} tone="ok">الالتهاب ↓</Tag>
    <Tag x={17} y={70} on={step === 5} tone="ok">الحرارة ↓</Tag>
    <Prop src={a('x-stomach')} x={34} y={48} w={34} on={guard} cls="lx-float" />
    <Tag x={34} y={89} on={guard} tone="ok">COX-1<small>يحمي بطانة المعدة</small></Tag>
    <Tag x={80} y={89} on={guard}>COX-2<small>معمل الوجع</small></Tag>
  </>;
}

const STATIONS: [number, string][] = [[66, 'التفتّت'], [47, 'الذوبان'], [28, 'الامتصاص']];
function Race({ step, a }: { step: number; a: Src }) {
  const tab = [88, 66, 47, 28, 66, 47][step], glass = [88, 88, 88, 88, 28, 9][step];
  const lane = (y: number, now: number, crossed: boolean) => STATIONS.map(([x, t], i) => (
    <span key={`${y}${i}`} className={`lx-stop ${Math.abs(now - x) < 1 ? 'is-now' : ''} ${crossed && i < 2 ? 'is-cut' : ''}`} style={{ left: `${x}%`, top: `${y}%` }}>{t}</span>
  ));
  return <>
    <div className="lx-lane" style={{ top: '44%' }} /><div className="lx-lane" style={{ top: '84%' }} />
    <div className="lx-finish"><b>الدم</b></div>
    {lane(20, tab, false)}{lane(58, glass, step >= 4)}
    <Prop src={a('x-tablet')} x={tab} y={33} w={19} cls={step === 0 ? '' : 'lx-run lx-run--slow'} />
    <Prop src={a('x-glass')} x={glass} y={72} w={21} cls={step >= 4 ? 'lx-run' : 'lx-float'} />
    <Tag x={50} y={7} on={step === 0}>خمسين ملغم ضد خمسين ملغم</Tag>
    <Tag x={50} y={7} on={step === 4} tone="or">نعيد السباق سوة</Tag>
    <Tag x={32} y={72} on={step === 5} tone="ok">يبدي بحدود <b>15</b> دقيقة</Tag>
    <Tag x={72} y={33} on={step === 5} tone="hot">بحدود <b>60</b> دقيقة</Tag>
  </>;
}

const Tea = ({ a }: { step: number; a: Src }) => <>
  <Prop src={a('x-tea')} x={50} y={46} w={56} cls="lx-float" />
  <Tag x={50} y={92} tone="or">كلّة الشكر = الحبة · الشكر الذايب = الكيس</Tag>
</>;

const DROPS = Array.from({ length: 14 }, (_, i) => ({ x: (i * 37 + 9) % 97, s: 3 + (i * 7) % 6, d: (i * 0.61) % 4 }));
function Shield({ step, a }: { step: number; a: Src }) {
  return <>
    <div className={`lx-acid ${step >= 1 ? 'is-on' : ''}`}>{DROPS.map((d, i) => <i key={i} style={{ left: `${d.x}%`, width: `${d.s}%`, animationDelay: `${-d.d}s` }} />)}</div>
    <Prop src={a('x-tablet')} x={70} y={44} w={25} on={step === 0} />
    <Prop src={a('x-glass')} x={31} y={44} w={28} on={step === 0} />
    <span className={`lx-plus ${step === 0 ? 'is-on' : ''}`}>+</span>
    <Tag x={50} y={84} on={step === 0} tone="hot">حبة مذوّبة ليست Potafast</Tag>
    <Prop src={a('x-clump')} x={50} y={46} w={40} on={step === 1} cls="lx-sink" />
    <Tag x={50} y={90} on={step === 1} tone="hot">بالحامض: يتكتل ويترسب</Tag>
    <div className={`lx-bubble ${step >= 2 ? 'is-on' : ''}`} />
    {[[56, 38], [68, 50], [57, 58]].map(([x, y], i) => <Prop key={i} src={a('x-diclo')} x={x} y={y} w={14} on={step >= 2} cls="lx-float" delay={0.3 + i * 0.12} />)}
    <Prop src={a('x-guard')} x={31} y={52} w={38} on={step >= 2} cls="lx-float" delay={0.15} />
    <Tag x={50} y={92} on={step >= 2} tone="ok">البودي گارد: potassium bicarbonate</Tag>
  </>;
}

// منحنى الدواء بالدم. الأرقام من سلايد «Fasting vs Fed»: ‏1620 عند 15 دقيقة، و506 عند 10 دقائق
function Curve({ step }: { step: number }) {
  const X = (m: number) => 70 + m * 5.4, Y = (v: number) => 400 - v * 0.185;
  const fast = `M ${X(0)} ${Y(0)} C ${X(6)} ${Y(120)}, ${X(9)} ${Y(1620)}, ${X(15)} ${Y(1620)} S ${X(28)} ${Y(820)}, ${X(45)} ${Y(430)} S ${X(85)} ${Y(150)}, ${X(120)} ${Y(70)}`;
  const fed = `M ${X(0)} ${Y(0)} C ${X(4)} ${Y(60)}, ${X(6)} ${Y(506)}, ${X(10)} ${Y(506)} S ${X(45)} ${Y(440)}, ${X(70)} ${Y(330)} S ${X(105)} ${Y(160)}, ${X(120)} ${Y(120)}`;
  return (
    <svg className="lx-curve" viewBox="0 0 760 500" role="img" aria-label="تركيز الدواء بالدم صائماً وبعد الأكل">
      {[0, 30, 60, 90, 120].map(m => <g key={m}><line x1={X(m)} x2={X(m)} y1={70} y2={400} /><text x={X(m)} y={432} textAnchor="middle">{m}</text></g>)}
      <line className="ax" x1={70} x2={735} y1={400} y2={400} />
      <text x={400} y={472} textAnchor="middle" className="cap">دقائق بعد الشرب</text>
      {step >= 1 && <><path className="c1" pathLength={1} d={fast} /><g className="mk"><circle cx={X(15)} cy={Y(1620)} r={11} /><text x={X(15) + 24} y={Y(1620) + 4} className="v1">معدة فارغة: 1620</text></g></>}
      {step >= 2 && <><path className="c2" pathLength={1} d={fed} /><g className="mk mk2"><circle cx={X(10)} cy={Y(506)} r={11} /><text x={X(52)} y={Y(590)} className="v2">بعد الأكل: 506، الثلث تقريباً</text></g></>}
    </svg>
  );
}

function Chain({ step, a }: { step: number; a: Src }) {
  const nodes: [string, string][] = [['x-pain', 'الوجع'], ['x-glass', 'السرعة'], ['x-diclo', 'دوا ذايب'], ['x-guard', 'بودي گارد']];
  const shown = [0, 2, 3, 4][step] ?? 4;
  return <>
    {nodes.map(([img, t], i) => <span key={img}>
      <Prop src={a(img)} x={87 - i * 24.6} y={36} w={19} on={i < shown} cls="lx-float" delay={(i % 2) * 0.35} />
      <Tag x={87 - i * 24.6} y={58} on={i < shown}>{t}</Tag>
      {i > 0 && <span className={`lx-arrow ${i < shown ? 'is-on' : ''}`} style={{ left: `${99.3 - i * 24.6}%` }}>‹</span>}
    </span>)}
    <span className={`lx-brand ${step >= 3 ? 'is-on' : ''}`}><b>Potafast</b> <i>50 mg</i></span>
  </>;
}

// علبة Potafast ثلاثية الأبعاد من صور أوجهها الحقيقية
const Box = ({ a, cls }: { a: Src; cls: string }) => (
  <div className={`lx-box ${cls}`}><div className="lx-box__in">
    {['front', 'side', 'top'].map(f => <img key={f} src={a(`k-${f}`)} alt="" className={`lx-box__${f}`} draggable={false} />)}
  </div></div>
);
function Pack({ step, a }: { step: number; a: Src }) {
  return <>
    <Box a={a} cls={['is-front', 'is-front', 'is-side', 'is-side is-away', 'is-front is-small', 'is-front is-small', 'is-front is-win'][step] ?? 'is-front'} />
    <Tag x={50} y={88} on={step === 1} tone="or">البراند الجديد بالعراق</Tag>
    <span className={`lx-maker ${step === 3 ? 'is-on' : ''}`}><img src={a('k-maker')} alt="Manufactured by: Mipharm S.p.A., Milan, Italy" /><svg viewBox="0 0 1086 540" aria-hidden="true"><path className={step === 3 ? 'lx-ink' : ''} pathLength={1} d="M 300 108 C 120 104, 6 124, 14 168 C 22 214, 240 224, 470 218 C 700 214, 856 206, 850 160 C 844 116, 560 98, 250 112" /></svg></span>
    <Prop src={a('x-voltfast')} x={step === 6 ? 16 : 27} y={step === 6 ? 46 : 36} w={step === 6 ? 24 : 42} on={step >= 4} cls={step === 6 ? 'lx-old' : ''} />
    <Tag x={27} y={62} on={step === 4 || step === 5}>البراند القديم</Tag>
    <Tag x={74} y={62} on={step === 4 || step === 5} tone="or">البراند الجديد</Tag>
    <svg className={`lx-join ${step === 5 ? 'is-on' : ''}`} viewBox="0 0 100 75" aria-hidden="true"><path pathLength={1} d="M27 50 V56 Q27 60 31 60 H46" /><path pathLength={1} d="M74 50 V56 Q74 60 70 60 H54" /></svg>
    <Tag x={50} y={82} on={step === 5} tone="ok">نفس المصنع: Mipharm<small>S.p.A., Milan, Italy</small></Tag>
    <Tag x={50} y={88} on={step >= 6} tone="or">Potafast بديل Voltfast</Tag>
  </>;
}

const PROOFS = [['IRT', 'تقنية برخصة APR السويسرية'], ['Mipharm', 'تصنيع إيطالي، ميلانو'], ['دراسات', 'على نفس التركيبة']];
const ASKS = ['منو صانعه؟', 'شنو يحمي الدوا؟', 'وين الدراسات؟'];
function Brand({ step, a }: { step: number; a: Src }) {
  return <>
    <Box a={a} cls={step === 0 ? 'is-front' : step < 4 ? 'is-front is-high' : 'is-front is-gone'} />
    <Tag x={50} y={88} on={step === 0}>كلها diclofenac، شنو الفرق؟</Tag>
    {PROOFS.map(([t, s], i) => <span key={t} className={`lx-card ${step > i && step < 4 ? 'is-on' : ''}`} style={{ left: `${82 - i * 32}%`, top: '77%' }}><b>{t}</b><small>{s}</small></span>)}
    <Tag x={50} y={16} on={step >= 4} tone="or">اسأل عن الجنيرك</Tag>
    {ASKS.map((t, i) => <span key={t} className={`lx-ask3 ${step >= 5 + i ? 'is-on' : ''}`} style={{ top: `${36 + i * 20}%` }}><i>{i + 1}</i>{t}</span>)}
  </>;
}

/** المؤتمرات: صور المدير الحقيقية إن رفعها، وإلا رسمة قاعة. الصور وحدها تتبدّل بمؤقت لا بالخطوة. */
function Events({ step, a, photos }: { step: number; a: Src; photos: string[] }) {
  const [n, setN] = useState(0);
  useEffect(() => {
    if (photos.length < 2) return;
    const t = setInterval(() => setN(x => x + 1), 2800);
    return () => clearInterval(t);
  }, [photos.length]);
  const label = ['مؤتمرات Potafast', 'نعرّف بالايتم', 'فكرة البراند الأصلي', 'الفرق عن الجنيرك', 'اسأله: شنو عجبك؟'][step];
  if (!photos.length) return <><Prop src={a('x-stage')} x={50} y={44} w={66} cls="lx-float" /><Tag x={50} y={91} tone="or">{label}</Tag></>;
  return <>
    <div className="lx-photos">{photos.map((p, i) => <figure key={p} className={i === n % photos.length ? 'is-on' : ''}><img src={p} alt="" className="lx-photos__bg" /><img src={p} alt="صورة من مؤتمر Potafast" /></figure>)}</div>
    <Tag x={50} y={92} tone="or">{label}</Tag>
  </>;
}

const SCENES: Record<string, (p: { step: number; a: Src; photos: string[] }) => ReactNode> = { factory: Factory, race: Race, tea: Tea, shield: Shield, curve: Curve, chain: Chain, pack: Pack, brand: Brand, events: Events };

/** a(name) = رابط صورة المشهد من مجلد وسائط المحاضرة. */
export default function Scene({ id, step, a, photos = [] }: { id: string; step: number; a: Src; photos?: string[] }) {
  const S = SCENES[id];
  return <div className={`lx-scene lx-scene--${id}`}><div className="lx-world">{S ? <S step={step} a={a} photos={photos} /> : null}</div></div>;
}
export const SCENE_IMAGES = ['bell', 'machine', 'machineoff', 'pain', 'brainhurt', 'braincalm', 'diclo', 'stomach', 'tablet', 'glass', 'tea', 'clump', 'guard', 'voltfast', 'stage'].map(n => `x-${n}`).concat(['front', 'side', 'top', 'maker'].map(n => `k-${n}`));
