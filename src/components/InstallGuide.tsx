// دليل تنزيل التطبيق على شاشة الهاتف: يظهر عند كل فتح من متصفح الهاتف (لا من الأيقونة)،
// خطوات مصوّرة حسب الجهاز، ثم «عندي مشكلة»: حلول جاهزة مجانية + سؤال حر يجيبه الذكاء
// (server/modules/install-help). يُفتح أيضاً من زر «تثبيت التطبيق» في القائمة.
import { useEffect, useMemo, useRef, useState } from 'react';
import { useAuth } from '../context/AuthContext';
import { OPEN_GUIDE_EVENT, detectDevice, isStandalone, promptInstall, useInstallState } from '../lib/pwaInstall';
import type { Device } from '../lib/pwaInstall';
import { outboxList } from '../lib/surveyOutbox';
import './InstallGuide.css';

const SHOWN_KEY = 'install_guide_shown';   // مرة لكل فتح (sessionStorage)
const DONE_KEY = 'install_guide_done_at';  // قال «أضفته» ⇒ لا نلحّ أسبوعاً
const WEEK = 7 * 86_400_000;

interface Pic { bar?: 'top' | 'bottom'; at?: 'start' | 'mid' | 'end'; glyph?: 'share' | 'dots' | 'vdots' | 'menu'; list?: string[]; hit?: number; add?: boolean; home?: boolean }
interface Step { title: string; text: string; pic?: Pic; copy?: boolean }

const ADD_HOME = 'إضافة إلى الشاشة الرئيسية';

function stepsFor(d: Device): Step[] {
  const finish: Step = {
    title: 'افتح التطبيق من الأيقونة',
    text: 'ارجع إلى شاشة هاتفك، ستجد أيقونة Ordine. افتح التطبيق منها دائماً. أول مرة قد يطلب منك الدخول من جديد — مرة واحدة فقط.',
    pic: { home: true },
  };
  if (d.os === 'ios') {
    if (d.browser === 'in-app' || d.browser === 'ios-other') {
      return [
        { title: 'افتح الموقع في سفاري', text: 'أنت الآن في متصفح لا يسمح بإضافة التطبيق. انسخ الرابط، افتح تطبيق سفاري (البوصلة الزرقاء)، والصق الرابط في الأعلى أو الأسفل حيث يُكتب العنوان.', copy: true },
        { title: 'أكمل من سفاري', text: 'عندما يفتح الموقع في سفاري سيظهر لك هذا الدليل مرة أخرى بالخطوات الكاملة.' },
      ];
    }
    const share: Step[] = d.browser === 'ios-chrome'
      ? [{ title: 'اضغط زر المشاركة', text: 'المربع الذي يخرج منه سهم للأعلى، بجانب عنوان الموقع في أعلى الشاشة.', pic: { bar: 'top', at: 'end', glyph: 'share' } }]
      : d.ipad
        ? [{ title: 'اضغط زر المشاركة', text: 'المربع الذي يخرج منه سهم للأعلى، في الشريط العلوي.', pic: { bar: 'top', at: 'end', glyph: 'share' } }]
        : d.safariVersion >= 26
          ? [
            { title: 'اضغط النقاط الثلاث •••', text: 'بجانب عنوان الموقع في أسفل الشاشة. إذا كان زر المشاركة (مربع يخرج منه سهم) ظاهراً أمامك فاضغطه مباشرة.', pic: { bar: 'bottom', at: 'end', glyph: 'dots' } },
            { title: 'اختر «مشاركة»', text: 'من القائمة التي ظهرت. بالإنجليزي: Share.', pic: { list: ['مشاركة  ⬆', 'إضافة إشارة مرجعية', 'علامة تبويب جديدة'], hit: 0 } },
          ]
          : [{ title: 'اضغط زر المشاركة', text: 'المربع الذي يخرج منه سهم للأعلى، في وسط الشريط أسفل الشاشة. إذا لم يظهر الشريط، اسحب الصفحة قليلاً للأسفل.', pic: { bar: 'bottom', at: 'mid', glyph: 'share' } }];
    return [
      ...share,
      { title: `انزل واختر «${ADD_HOME}»`, text: 'اسحب القائمة للأعلى حتى تجدها. بالإنجليزي: Add to Home Screen. إذا ظهر «عرض المزيد» فاضغطه أولاً.', pic: { list: ['نسخ', 'إضافة إلى المفضلة', `${ADD_HOME}  ⊞`, 'البحث في الصفحة'], hit: 2 } },
      { title: 'اضغط «إضافة»', text: 'في أعلى الشاشة. بالإنجليزي: Add. إذا ظهر خيار «فتح كتطبيق ويب» فاتركه مفعّلاً.', pic: { add: true } },
      finish,
    ];
  }
  if (d.browser === 'in-app') {
    return [
      { title: 'افتح الموقع في كروم', text: 'أنت الآن داخل تطبيق آخر لا يسمح بالتثبيت. انسخ الرابط، افتح تطبيق كروم، والصق الرابط في الأعلى.', copy: true },
      { title: 'أكمل من كروم', text: 'سيظهر لك هذا الدليل مرة أخرى ومعه الخطوات الكاملة.' },
    ];
  }
  if (d.browser === 'samsung') {
    return [
      { title: 'اضغط الخطوط الثلاثة ☰', text: 'في أسفل الشاشة.', pic: { bar: 'bottom', at: 'end', glyph: 'menu' } },
      { title: 'اختر «إضافة الصفحة إلى»', text: 'ثم «الشاشة الرئيسية»، ثم «إضافة».', pic: { list: ['التنزيلات', 'إضافة الصفحة إلى  ＋', 'مشاركة'], hit: 1 } },
      finish,
    ];
  }
  return [
    { title: 'اضغط النقاط الثلاث ⋮', text: 'في أعلى الشاشة بجانب عنوان الموقع.', pic: { bar: 'top', at: 'end', glyph: 'vdots' } },
    { title: `اختر «${ADD_HOME}»`, text: 'قد يكون اسمها «تثبيت التطبيق». بالإنجليزي: Add to Home screen أو Install app.', pic: { list: ['علامة تبويب جديدة', 'السجلّ', `${ADD_HOME}  ⊞`, 'الإعدادات'], hit: 2 } },
    { title: 'اضغط «تثبيت» أو «إضافة»', text: 'ثم انتظر ثواني حتى تظهر الأيقونة.' },
    finish,
  ];
}

/** حلول جاهزة لأكثر المشاكل — بلا ذكاء ولا كلفة. */
function fixesFor(d: Device): [string, string][] {
  const login: [string, string] = ['يطلب مني الدخول من جديد',
    'هذا طبيعي أول مرة فقط: الأيقونة تعمل منفصلة عن المتصفح. ادخل باختيار اسمك أو بكلمة المرور، ولن يطلبه مرة أخرى.'];
  if (d.os === 'ios') {
    return [
      ['لا أجد زر المشاركة', 'اسحب الصفحة قليلاً للأسفل حتى يظهر شريط سفاري. الزر مربع يخرج منه سهم للأعلى. في الآيفون المحدّث (iOS 26) اضغط النقاط الثلاث ••• بجانب العنوان ثم «مشاركة».'],
      [`لا أجد «${ADD_HOME}»`, 'بعد زر المشاركة اسحب القائمة للأعلى حتى آخرها. إن لم تجدها اضغط «تحرير الإجراءات» في آخر القائمة ثم علامة + بجانبها. وتأكد أنك في سفاري وليس داخل فيسبوك أو تلغرام.'],
      ['أضفتها ولا أجد الأيقونة', 'اسحب شاشات الهاتف إلى آخر شاشة. أو اسحب للأسفل من وسط الشاشة واكتب Ordine في البحث.'],
      ['الأيقونة تفتح صفحة سفاري عادية', 'احذف الأيقونة (ضغطة طويلة ثم حذف)، وأعد الإضافة، وتأكد أن خيار «فتح كتطبيق ويب» مفعّل قبل أن تضغط «إضافة».'],
      login,
    ];
  }
  return [
    ['لا يظهر خيار التثبيت', 'تأكد أنك تفتح الموقع من تطبيق كروم نفسه وليس من داخل فيسبوك أو تلغرام، وليس من نافذة تصفح متخفٍّ. ثم اضغط ⋮ وابحث عن «إضافة إلى الشاشة الرئيسية» أو «تثبيت التطبيق».'],
    ['ثبّته ولا أجد الأيقونة', 'افتح قائمة كل التطبيقات وابحث عن Ordine، ثم اضغط عليه مطولاً واسحبه إلى الشاشة الرئيسية.'],
    ['يقول التطبيق مثبّت مسبقاً', 'التطبيق موجود على هاتفك. افتح قائمة كل التطبيقات وابحث عن Ordine وافتحه من هناك.'],
    login,
  ];
}

const Glyph = ({ g }: { g: NonNullable<Pic['glyph']> }) => {
  if (g === 'share') return <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M12 15V3M8 6.5 12 3l4 3.5M8 10H6v11h12V10h-2" /></svg>;
  return <b className={g === 'vdots' ? 'ig-v' : undefined}>{g === 'menu' ? '☰' : '•••'}</b>;
};

function Picture({ p }: { p: Pic }) {
  const bar = p.bar && <div className={`ig-bar is-${p.at}`}><i /><span className="ig-hit"><Glyph g={p.glyph!} /></span></div>;
  return (
    <div className="ig-phone" aria-hidden="true">
      {p.bar === 'top' && bar}
      <div className="ig-screen">
        {p.list && <div className="ig-list">{p.list.map((x, i) => <div key={x} className={i === p.hit ? 'ig-hit' : undefined}>{x}</div>)}</div>}
        {p.add && <div className="ig-add"><div><span>إلغاء</span><span className="ig-hit">إضافة</span></div><div className="ig-app"><img src="/icon-192.png" alt="" /> Ordine</div></div>}
        {p.home && <div className="ig-home">{Array.from({ length: 7 }, (_, i) => <i key={i} />)}<span className="ig-hit"><img src="/icon-192.png" alt="" /></span></div>}
        {p.bar && <><u /><u /><u /></>}
      </div>
      {p.bar === 'bottom' && bar}
    </div>
  );
}

interface Msg { me: boolean; text: string }

function Help({ device, step }: { device: Device; step: string }) {
  const fixes = useMemo(() => fixesFor(device), [device]);
  const [msgs, setMsgs] = useState<Msg[]>([]);
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const end = useRef<HTMLDivElement>(null);
  useEffect(() => { if (msgs.length) end.current?.scrollIntoView({ block: 'nearest' }); }, [msgs, busy]);

  const ask = async () => {
    const q = text.trim();
    if (!q || busy) return;
    const history = msgs.slice(-4);
    setMsgs(m => [...m, { me: true, text: q }]);
    setText(''); setBusy(true);
    let answer = 'تعذّر الجواب الآن. تأكد من الإنترنت وجرّب مرة أخرى، أو اختر من المشاكل الجاهزة أعلاه.';
    try {
      const r = await fetch('/api/install-help', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ question: q, history, device: device.label, step }),
      });
      const d = await r.json();
      answer = d.answer || d.error || answer;
    } catch { /* تبقى الرسالة أعلاه */ }
    setMsgs(m => [...m, { me: false, text: answer }]);
    setBusy(false);
  };

  return (
    <div className="ig-help">
      <div className="ig-chips">
        {fixes.map(([q, a]) => <button key={q} type="button" disabled={busy} onClick={() => setMsgs(m => [...m, { me: true, text: q }, { me: false, text: a }])}>{q}</button>)}
      </div>
      <div className="ig-chat" aria-live="polite">
        {msgs.map((m, i) => <div key={i} className={m.me ? 'is-me' : undefined}>{m.text}</div>)}
        {busy && <div>جارٍ كتابة الجواب…</div>}
        <div ref={end} className="ig-end" />
      </div>
      <form onSubmit={e => { e.preventDefault(); ask(); }}>
        <textarea value={text} maxLength={400} rows={2} onChange={e => setText(e.target.value)} aria-label="اكتب مشكلتك"
          placeholder="اكتب مشكلتك بالضبط، مثلاً: ضغطت المشاركة وما لكيت الإضافة" />
        <button type="submit" className="ig-main" disabled={busy || !text.trim()}>إرسال</button>
      </form>
    </div>
  );
}

export default function InstallGuide() {
  const { user, token } = useAuth();
  const { canPrompt, installed } = useInstallState();
  const device = useMemo(() => detectDevice(), []);
  const steps = useMemo(() => stepsFor(device), [device]);
  const [open, setOpen] = useState(false);
  const [n, setN] = useState(0);
  const [help, setHelp] = useState(false);
  const [copied, setCopied] = useState(false);
  const [unsent, setUnsent] = useState(0);

  useEffect(() => {
    const show = () => { setN(0); setHelp(false); setOpen(true); };
    window.addEventListener(OPEN_GUIDE_EVENT, show);
    let t: ReturnType<typeof setTimeout> | undefined;
    try {
      const done = Number(localStorage.getItem(DONE_KEY) || 0);
      if (device.os !== 'desktop' && !isStandalone() && !sessionStorage.getItem(SHOWN_KEY)
        && !sessionStorage.getItem('_is_impersonating') && Date.now() - done > WEEK) {
        t = setTimeout(() => { sessionStorage.setItem(SHOWN_KEY, '1'); show(); }, 2500); // بعد شاشة البداية
      }
    } catch { /* تخزين محجوب */ }
    return () => { window.removeEventListener(OPEN_GUIDE_EVENT, show); clearTimeout(t); };
  }, [device]);

  // أيقونة الآيفون لها تخزين منفصل عن سفاري فتبدو «جهازاً آخر»: نسمح لها بالدخول باختيار الاسم (quickHandoff)
  useEffect(() => {
    if (!open || device.os !== 'ios' || !token || !user) return;
    fetch('/api/auth/quick/handoff', { method: 'POST', headers: { Authorization: `Bearer ${token}` } }).catch(() => {});
    outboxList(user.id).then(l => setUnsent(l.length));
  }, [open, device, token, user]);

  if (!open) return null;
  const close = () => setOpen(false);
  const done = () => { try { localStorage.setItem(DONE_KEY, String(Date.now())); } catch { /* */ } close(); };
  const copy = async () => {
    try { await navigator.clipboard.writeText(window.location.origin); setCopied(true); }
    catch { window.prompt('انسخ الرابط:', window.location.origin); }
  };
  const step = steps[n];
  const last = n === steps.length - 1;

  return (
    <div className="ig-back" role="dialog" aria-modal="true" aria-label="تنزيل التطبيق على شاشة الهاتف" translate="no">
      <div className="ig-card">
        <div className="ig-head">
          <img src="/icon-192.png" alt="" />
          <div><h2>{help ? 'مساعدة في التنزيل' : 'نزّل التطبيق على هاتفك'}</h2><p>{help ? device.label : 'أسرع في الفتح، وبشاشة كاملة'}</p></div>
        </div>

        {help ? <>
          <Help device={device} step={step.title} />
          <button type="button" className="ig-link" onClick={() => setHelp(false)}>رجوع إلى الخطوات</button>
        </> : installed ? <>
          <p className="ig-text">تم التثبيت. افتح Ordine من أيقونته على شاشة الهاتف.</p>
          <button type="button" className="ig-main" onClick={done}>حسناً</button>
        </> : <>
          {unsent > 0 && <p className="ig-warn">عندك {unsent} تسجيل في السيرفي لم يُرسل بعد. أرسلها من هنا قبل أن تنتقل إلى الأيقونة.</p>}
          {canPrompt ? <>
            <p className="ig-text">اضغط الزر ثم «تثبيت»، وستظهر الأيقونة على شاشة هاتفك.</p>
            <button type="button" className="ig-main" onClick={() => promptInstall()}>تثبيت التطبيق الآن</button>
          </> : <>
            <div className="ig-count">الخطوة {n + 1} من {steps.length}</div>
            <h3>{step.title}</h3>
            <p className="ig-text">{step.text}</p>
            {step.pic && <Picture p={step.pic} />}
            {step.copy && <button type="button" className="ig-main" onClick={copy}>{copied ? 'تم نسخ الرابط ✓' : 'نسخ رابط الموقع'}</button>}
            <div className="ig-nav">
              {n > 0 && <button type="button" className="ig-sec" onClick={() => setN(n - 1)}>السابق</button>}
              {!last && <button type="button" className={step.copy ? 'ig-sec' : 'ig-main'} onClick={() => setN(n + 1)}>التالي</button>}
              {last && step.pic?.home && <button type="button" className="ig-main" onClick={done}>أضفته ✓</button>}
            </div>
          </>}
          <div className="ig-foot">
            <button type="button" className="ig-link is-help" onClick={() => setHelp(true)}>عندي مشكلة — اسأل</button>
          </div>
        </>}
        <button type="button" className="ig-link is-later" onClick={close}>لاحقاً</button>
      </div>
    </div>
  );
}
