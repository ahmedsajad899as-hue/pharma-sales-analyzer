import { useEffect, useState, type ReactNode } from 'react';
import PharmacyNetLoader, { MapScene, LOADER_CSS } from '../../components/PharmacyNetLoader';
import PharmacyNetTubes, { TUBES_CSS } from '../../components/PharmacyNetTubes';
import { DoctorOrb } from '../../components/roleplay/VisitStage';
import LectureDemo from '../../components/roleplay/lecture/LectureDemo';
import '../RoleplayPage.css';
import { SalesCoverageView } from '../../components/SalesCoverageStrip';
import BrandRings, { type RingLevels } from '../../components/BrandRings';
import LoadingTrack, { type LoadStep } from '../../components/LoadingTrack';
import { UI } from './OfficesPage';
import { Toggle, ghost } from './saKit';

// «معرض الحركات» (للماستر أدمن): كل شاشات الانتظار والحركات المصنوعة في التطبيق
// تعمل هنا حيّة باستمرار. كل بطاقة تستورد المكوّن الحقيقي نفسه، فأي تعديل عليه
// يظهر هنا تلقائياً بعد النشر — لا نسخ ولا لقطات.
// ⚠️ كل حركة جديدة تُصنع في التطبيق تُسجَّل في MOTIONS أدناه.

interface Motion {
  id: string;
  title: string;
  where: string;          // أين تظهر للمستخدم
  file: string;           // ملف الكود
  render: () => ReactNode;
  loops?: boolean;        // تتكرر وحدها؟ وإلا تُعاد تلقائياً كل autoMs
  autoMs?: number;
  wide?: boolean;
}

// يحاكي صوتاً متناوباً: الطبيب ثم المندوب
const fakeTalk = () => {
  const t = performance.now() / 1000;
  const wave = Math.abs(Math.sin(t * 9) * Math.sin(t * 2.3)) * 0.8;
  return t % 6 < 3 ? { doctor: wave, rep: 0 } : { doctor: 0, rep: wave };
};

const MOTIONS: Motion[] = [
  {
    id: 'pn-loader', title: 'انتظار Pharmacy Net — كاملة',
    where: 'تحليل الصيدليات والمبيعات: أول تحميل لتبويب الصيدليات والايتمات والتنبيهات (مع زر تبديل الشكل والتلميحات)',
    file: 'src/components/PharmacyNetLoader.tsx', render: () => <PharmacyNetLoader />, loops: true, wide: true,
  },
  {
    id: 'pn-tubes', title: 'الأنابيب والكرات',
    where: 'Pharmacy Net — الشكل الافتراضي للانتظار',
    file: 'src/components/PharmacyNetTubes.tsx',
    render: () => <><style>{TUBES_CSS}</style><PharmacyNetTubes /></>, loops: true,
  },
  {
    id: 'pn-map', title: 'خريطة شبكة الصيدليات',
    where: 'Pharmacy Net — الشكل الثاني (من زر «خريطة»)',
    file: 'src/components/PharmacyNetLoader.tsx',
    render: () => <div className="pnl-wrap" style={{ margin: 0, boxShadow: 'none' }}><style>{LOADER_CSS}</style><MapScene /></div>,
    loops: false, autoMs: 9000,
  },
  {
    id: 'loading-track', title: 'شريط «من نقطة إلى نقطة»',
    where: 'خريطة مندوبي العراق — يتقدّم مع كل طلب يكتمل فعلاً',
    file: 'src/components/LoadingTrack.tsx', render: () => <LoadingTrackDemo />, loops: true,
  },
  {
    id: 'roleplay-orb', title: 'الطبيب المتكلم',
    where: 'محاكاة الزيارة — الحلقة الزرقاء تكبر مع صوت الطبيب والخضراء مع صوت المندوب',
    file: 'src/components/roleplay/VisitStage.tsx',
    render: () => <div style={{ display: 'grid', placeItems: 'center', padding: 60, background: '#0f1e35', borderRadius: 12 }}><DoctorOrb gender="male" levels={fakeTalk} /></div>,
    loops: true,
  },
  {
    id: 'sales-coverage', title: 'شريط أيام المبيع المرفوع',
    where: 'التقارير — أيام الشهر تمتلئ حتى آخر يوم مرفوع: المكتب ينبض، وميركاتو يقفز إن اختلف يومه',
    file: 'src/components/SalesCoverageStrip.tsx',
    render: () => <SalesCoverageView bySource={{ office: { first: '2026-12-01', last: '2026-12-21' }, mercato: { first: '2026-12-01', last: '2026-12-23' } }} />,
    loops: false, autoMs: 6000, wide: true,
  },
  {
    id: 'lx-trainer', title: 'مدرّب المحاضرات «يوسف»',
    where: 'محاكاة الزيارة ← المحاضرات: وضعياته ورمشه وتنفّسه (وفمه يتبع الصوت أثناء المحاضرة)',
    file: 'src/components/roleplay/lecture/Trainer.tsx', render: () => <LectureDemo kind="trainer" />, loops: true,
  },
  {
    id: 'lx-factory', title: 'معمل الوجع',
    where: 'محاضرة Potafast، الفصل الثاني: المعمل يرسل رسائل الوجع للدماغ ثم يطفئه الدواء',
    file: 'src/components/roleplay/lecture/Scenes.tsx', render: () => <LectureDemo kind="factory" />, loops: true,
  },
  {
    id: 'lx-race', title: 'سباق الكيس والحبة',
    where: 'محاضرة Potafast، الفصل الثالث: التفتت والذوبان والامتصاص حتى الدم',
    file: 'src/components/roleplay/lecture/Scenes.tsx', render: () => <LectureDemo kind="race" />, loops: true,
  },
  {
    id: 'lx-shield', title: 'البودي گارد وحامض المعدة',
    where: 'محاضرة Potafast، الفصل الرابع: الدواء يتكتل بالحامض، ثم يحميه الـ bicarbonate',
    file: 'src/components/roleplay/lecture/Scenes.tsx', render: () => <LectureDemo kind="shield" />, loops: true,
  },
  {
    id: 'lx-pack', title: 'علبة Potafast ثلاثية الأبعاد و Voltfast',
    where: 'محاضرة Potafast، الفصل الرابع: العلبة تدور، يكبر اسم Mipharm المطبوع، ثم تنربط بعلبة Voltfast',
    file: 'src/components/roleplay/lecture/Scenes.tsx', render: () => <LectureDemo kind="pack" />, loops: true,
  },
  {
    id: 'lx-brand', title: 'ليش هو براند أصلي',
    where: 'محاضرة Potafast، الفصل التاسع: ثلاث بطاقات إثبات ثم أسئلة الجنيرك الثلاثة',
    file: 'src/components/roleplay/lecture/Scenes.tsx', render: () => <LectureDemo kind="brand" />, loops: true,
  },
  {
    id: 'lx-events', title: 'مؤتمرات الايتم',
    where: 'محاضرة Potafast، الفصل التاسع: صور المؤتمرات التي يرفعها المدير تتبدّل مع الكلام (بدونها رسمة قاعة)',
    file: 'src/components/roleplay/lecture/Scenes.tsx', render: () => <LectureDemo kind="events" />, loops: true,
  },
  {
    id: 'lx-dots', title: 'نقاط العلبة: من الوجع للراحة',
    where: 'خلفية المحاضرة: تصغر وتخضرّ مع تقدّم المندوب، وتنبض مع صوت المدرّب',
    file: 'src/components/roleplay/lecture/DotField.tsx', render: () => <LectureDemo kind="dots" />, loops: true,
  },
  {
    id: 'login-rings', title: 'أقواس شاشة الدخول',
    where: 'شاشة الدخول — أقواس الشعار تمتلئ مع تعبئة الحقول، وتدور أثناء التحقق، وتحمرّ عند الخطأ',
    file: 'src/components/BrandRings.tsx', render: () => <RingsDemo />, loops: true,
  },
  {
    id: 'splash', title: 'شاشة الافتتاح ثلاثية الأبعاد',
    where: 'أول فتح للتطبيق (قبل تحميل الجافاسكربت) — تُقرأ من index.html المنشور نفسه',
    file: 'index.html (#splash)', render: () => <SplashPreview />, loops: false, autoMs: 6000,
  },
];

const RING_STEPS: { levels: RingLevels; busy?: boolean; failed?: boolean }[] = [
  { levels: [0, 0, 0] }, { levels: [.5, 0, 0] }, { levels: [1, 0, 0] }, { levels: [1, .5, 0] }, { levels: [1, 1, 1] },
  { levels: [1, 1, 1], busy: true }, { levels: [1, 1, 1], busy: true }, { levels: [1, 1, 1], failed: true },
];
function RingsDemo() {
  const [i, setI] = useState(0);
  useEffect(() => { const t = setInterval(() => setI(v => (v + 1) % RING_STEPS.length), 1100); return () => clearInterval(t); }, []);
  return <div style={{ display: 'grid', placeItems: 'center', padding: 40, background: '#0f1e35', borderRadius: 12 }}><div style={{ width: 150 }}><BrandRings {...RING_STEPS[i]} /></div></div>;
}

export default function MotionsGalleryPage() {
  const [auto, setAuto] = useState(true);
  const [only, setOnly] = useState<string | null>(null);
  const list = only ? MOTIONS.filter(m => m.id === only) : MOTIONS;

  return (
    <div>
      <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap', marginBottom: 6 }}>
        <h2 style={{ margin: 0, fontSize: 18, fontWeight: 800, color: UI.ink }}>🎬 معرض الحركات</h2>
        <span style={{ fontSize: 12, color: UI.muted }}>{MOTIONS.length} حركة · تعمل حيّة من نفس كود التطبيق</span>
        <div style={{ marginInlineStart: 'auto', display: 'flex', gap: 8, alignItems: 'center' }}>
          <Toggle on={auto} label="إعادة تلقائية" title="إعادة تشغيل الحركات التي لا تتكرر وحدها" onToggle={() => setAuto(v => !v)} />
          {only && <button type="button" style={ghost()} onClick={() => setOnly(null)}>عرض الكل</button>}
        </div>
      </div>
      <p style={{ margin: '0 0 14px', fontSize: 12.5, color: UI.muted }}>
        أي تعديل على هذه الحركات يظهر هنا تلقائياً بعد النشر، وكل حركة جديدة تُضاف للمعرض.
      </p>

      <div style={{ display: 'grid', gridTemplateColumns: only ? '1fr' : 'repeat(auto-fill, minmax(min(100%, 460px), 1fr))', gap: 14 }}>
        {list.map(m => (
          <MotionCard key={m.id} m={m} auto={auto} focused={only === m.id} onFocus={() => setOnly(only === m.id ? null : m.id)} />
        ))}
      </div>
    </div>
  );
}

function MotionCard({ m, auto, focused, onFocus }: { m: Motion; auto: boolean; focused: boolean; onFocus: () => void }) {
  const [run, setRun] = useState(0);

  useEffect(() => {
    if (!auto || m.loops || !m.autoMs) return;
    const t = setInterval(() => setRun(v => v + 1), m.autoMs);
    return () => clearInterval(t);
  }, [auto, m.loops, m.autoMs]);

  return (
    <div style={{
      gridColumn: m.wide && !focused ? '1 / -1' : undefined,
      border: `1px solid ${UI.line}`, borderRadius: 14, background: '#fff', overflow: 'hidden', display: 'flex', flexDirection: 'column',
    }}>
      <div style={{ display: 'flex', alignItems: 'flex-start', gap: 8, padding: '10px 12px', borderBottom: `1px solid ${UI.line}`, background: '#fafbfd' }}>
        <div style={{ flex: 1, minWidth: 0 }}>
          <div style={{ fontSize: 14, fontWeight: 800, color: UI.ink, display: 'flex', alignItems: 'center', gap: 6 }}>
            {m.title}
            <span style={{ fontSize: 10, fontWeight: 700, padding: '1px 7px', borderRadius: 99, background: m.loops ? '#ecfdf5' : '#eff6ff', color: m.loops ? '#047857' : '#1d4ed8' }}>
              {m.loops ? '∞ متكررة' : `⟳ كل ${Math.round((m.autoMs || 0) / 1000)}ث`}
            </span>
          </div>
          <div style={{ fontSize: 11.5, color: UI.muted, marginTop: 2 }}>📍 {m.where}</div>
          <div style={{ fontSize: 10.5, color: UI.faint, marginTop: 2, direction: 'ltr', textAlign: 'right', fontFamily: 'Consolas, monospace' }}>{m.file}</div>
        </div>
        <button type="button" style={ghost()} title="إعادة التشغيل من البداية" onClick={() => setRun(v => v + 1)}>⟳</button>
        <button type="button" style={ghost()} title={focused ? 'رجوع للمعرض' : 'تكبير'} onClick={onFocus}>{focused ? '✕' : '⤢'}</button>
      </div>
      <div style={{ padding: 14, background: '#f4f6fb', flex: 1, display: 'flex', alignItems: 'center', justifyContent: 'center', minHeight: 220 }}>
        <div key={run} style={{ width: '100%', maxWidth: focused ? 760 : undefined }}>{m.render()}</div>
      </div>
    </div>
  );
}

// LoadingTrack يحتاج «طلبات» حقيقية؛ هنا نحاكي ثلاث طلبات تنتهي واحدة بعد الأخرى ثم نعيد.
function LoadingTrackDemo() {
  const LABELS = ['المندوبين', 'المحافظات', 'المبيعات'];
  const [doneN, setDoneN] = useState(-1); // -1 = خامل، 0..3 = عدد ما انتهى
  useEffect(() => {
    const seq = [0, 1, 2, 3, -1];
    const gaps = [400, 1400, 1100, 1600, 2200];
    let i = 0, t: ReturnType<typeof setTimeout>;
    const step = () => { setDoneN(seq[i]); t = setTimeout(() => { i = (i + 1) % seq.length; step(); }, gaps[i]); };
    t = setTimeout(step, 300);
    return () => clearTimeout(t);
  }, []);
  const steps: LoadStep[] = LABELS.map((label, k) => ({ key: String(k), label, loading: doneN >= 0 && k >= doneN }));
  return (
    <div style={{ display: 'flex', justifyContent: 'center', minHeight: 40, alignItems: 'center' }}>
      <LoadingTrack steps={steps} width={260} />
    </div>
  );
}

// شاشة الافتتاح تعيش في index.html (CSS فقط، قبل React). نقرأ index.html المنشور
// ونعرضه في إطار بعد حذف سكربتات التطبيق وسكربت الإخفاء، فيبقى المشهد ظاهراً
// ويعكس أي تعديل على index.html تلقائياً.
function SplashPreview() {
  const [doc, setDoc] = useState<string | null>(null);
  const [err, setErr] = useState('');
  useEffect(() => {
    let alive = true;
    fetch('/index.html', { cache: 'no-store' })
      .then(r => r.text())
      .then(html => {
        if (!alive) return;
        const cleaned = html
          .replace(/<script\b[^>]*type="module"[^>]*>[\s\S]*?<\/script>/gi, '')
          .replace(/<link\b[^>]*rel="modulepreload"[^>]*>/gi, '')
          .replace(/<script>(?:(?!<\/script>)[\s\S])*?hideSplash[\s\S]*?<\/script>/gi, '')
          .replace(/<script>(?:(?!<\/script>)[\s\S])*?sp-handoff[\s\S]*?<\/script>/gi, '');
        setDoc(cleaned.replace(/<head>/i, '<head><base href="/">'));
      })
      .catch(e => alive && setErr(String(e?.message || e)));
    return () => { alive = false; };
  }, []);
  if (err) return <div style={{ color: '#b91c1c', fontSize: 12 }}>تعذّر تحميل index.html: {err}</div>;
  if (!doc) return <div style={{ color: UI.muted, fontSize: 12 }}>…</div>;
  return (
    <div style={{ display: 'flex', justifyContent: 'center' }}>
      <iframe title="شاشة الافتتاح" srcDoc={doc} sandbox="allow-scripts allow-same-origin"
        style={{ width: 270, height: 480, border: '8px solid #111827', borderRadius: 28, background: '#8B1A1A', boxShadow: '0 10px 30px rgba(0,0,0,.18)' }} />
    </div>
  );
}
