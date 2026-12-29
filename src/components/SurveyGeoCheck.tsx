import { useEffect, useState } from 'react';

/** تجربة الموقع قبل بدء العمل: لا تطلب الإذن إلا بضغطة المستخدم (الآيفون يحفظ الرفض)، ويمكن تأجيلها. */
interface Props {
  userId: number;
  /** قراءة موقع فعلية بنفس طريقة النموذج؛ ترجع الدقة بالمتر، وخطؤها يحمل geo وخطوات الحل */
  capture: (onLive: (acc: number) => void) => Promise<number>;
  /** نجح تحديد الموقع من النموذج نفسه: لا داعي للتجربة */
  located: boolean;
}
type Step = 'ask' | 'later' | 'checking' | 'ok' | 'fail' | 'done';

const LATER_MS = 24 * 60 * 60 * 1000;
// على الجهاز لا الحساب وحده: الإذن يخص المتصفح، وأيقونة الشاشة الرئيسية لها تخزينها وإذنها
const keyOf = (userId: number) => `rfs-geo-check:${userId}`;

function firstStep(userId: number): Step {
  try {
    const v = localStorage.getItem(keyOf(userId));
    if (v === 'ok') return 'done';
    if (v && Date.now() < Number(v)) return 'later';
  } catch { /* بلا تخزين: نسأل */ }
  return 'ask';
}
const remember = (userId: number, v: string) => { try { localStorage.setItem(keyOf(userId), v); } catch { /* لا يهم */ } };

export default function SurveyGeoCheck({ userId, capture, located }: Props) {
  const [step, setStep] = useState<Step>(() => firstStep(userId));
  const [acc, setAcc] = useState<number | null>(null);
  const [error, setError] = useState<{ weak: boolean; text: string } | null>(null);

  // نجح سابقاً ثم أُلغي الإذن من الإعدادات: نعرض التجربة من جديد
  useEffect(() => {
    if (step !== 'done') return;
    let off = false;
    navigator.permissions?.query({ name: 'geolocation' })
      .then(p => { if (!off && p.state === 'denied') setStep('ask'); })
      .catch(() => { /* متصفح لا يدعم السؤال */ });
    return () => { off = true; };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!located) return;
    remember(userId, 'ok');
    setStep('done');
  }, [located, userId]);

  const test = async () => {
    setStep('checking');
    setAcc(null);
    setError(null);
    try {
      setAcc(await capture(setAcc));
      remember(userId, 'ok');
      setStep(s => (s === 'checking' ? 'ok' : s));
    } catch (e: any) {
      setError({ weak: e?.geo === 'accuracy', text: e?.message || 'تعذّر تحديد الموقع.' });
      setStep(s => (s === 'checking' ? 'fail' : s));
    }
  };
  const later = () => { remember(userId, String(Date.now() + LATER_MS)); setStep('later'); };

  if (step === 'done') return null;
  if (step === 'later') {
    return <button type="button" className="rfs-geo-chip" onClick={test}>📍 تجربة الموقع</button>;
  }
  return (
    <div className={`rfs-geo${step === 'ok' ? ' rfs-geo--ok' : step === 'fail' ? ' rfs-geo--err' : ''}`} role="status">
      <div className="rfs-geo-text">
        {step === 'ask' && <>
          <strong>📍 هل يعمل الموقع على هاتفك؟</strong>
          <div className="rfs-muted">جرّبه الآن قبل بدء التسجيل. إذا سألك الهاتف اختر «السماح».</div>
        </>}
        {step === 'checking' && <>
          <strong>جارٍ تجربة الموقع…</strong>
          <div className="rfs-muted">{acc != null ? `الدقة الحالية: ±${Math.round(acc)} م` : 'إذا ظهر سؤال الموقع اختر «السماح».'}</div>
        </>}
        {step === 'ok' && <>
          <strong>✓ الموقع يعمل بشكل صحيح</strong>
          {acc != null && <div className="rfs-muted">الدقة ±{Math.round(acc)} م</div>}
        </>}
        {step === 'fail' && error && <>
          <strong>{error.weak ? 'الموقع مسموح، لكن دقته ضعيفة هنا' : 'الموقع لا يعمل على هذا الجهاز'}</strong>
          <div className="rfs-geo-steps">{error.text}</div>
        </>}
      </div>
      <div className="rfs-geo-actions">
        {step === 'ok'
          ? <button type="button" className="btn btn--secondary btn--sm" onClick={() => setStep('done')}>تم</button>
          : <>
            <button type="button" className="btn btn--primary btn--sm" onClick={test} disabled={step === 'checking'}>
              {step === 'checking' ? 'جارٍ التجربة…' : step === 'fail' ? 'أعد التجربة' : 'جرّب الموقع'}
            </button>
            <button type="button" className="btn btn--secondary btn--sm" onClick={later}>لاحقاً</button>
          </>}
      </div>
    </div>
  );
}
