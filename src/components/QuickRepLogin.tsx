// الدخول باختيار الاسم (كل المستخدمين؛ الإدارة تكتب كلمة المرور بعد اختيار الاسم): يكتب اسمه ← يختاره من الاقتراحات ← يتأكد من المحافظة والشركة ← يدخل.
// الخادم (server/modules/auth/quickLogin.js) يحجز الحساب لهذا الجهاز 24 ساعة بعد الدخول.
import { deviceId } from '../lib/deviceId';
import { useEffect, useRef, useState } from 'react';
import { useAuth, AuthUser } from '../context/AuthContext';
import { authFetch } from '../lib/authFetch';
import PhoneField, { phoneOk } from './PhoneField';
import type { RingLevels } from './BrandRings';

interface RepHit {
  id: number; name: string; kind: string; office: string | null;
  provinces: string[]; companies: string[];
  needPassword?: boolean; needPhone?: boolean; hasPin: boolean; locked: boolean; lockedUntil: string | null; mine: boolean;
}

const latin = (v: string) => v.replace(/[٠-٩]/g, d => String(d.charCodeAt(0) - 0x660));

const fmtUntil = (iso: string | null) => {
  if (!iso) return '';
  const h = Math.max(1, Math.ceil((new Date(iso).getTime() - Date.now()) / 3_600_000));
  return `يُفتح بعد ~${h} ساعة`;
};

/** onRings: تقدّم الخطوات يظهر على أقواس الشعار (LoginPage) */
export default function QuickRepLogin({ onRings }: { onRings: (levels: RingLevels, busy: boolean, failed: boolean) => void }) {
  const { startSession } = useAuth();
  const [step, setStep] = useState<'search' | 'confirm' | 'pin-setup'>('search');
  const [q, setQ] = useState('');
  const [hits, setHits] = useState<RepHit[]>([]);
  const [searching, setSearching] = useState(false);
  const [picked, setPicked] = useState<RepHit | null>(null);
  const [pin, setPin] = useState('');
  const [password, setPassword] = useState('');
  const [phone, setPhone] = useState('');
  const [newPin, setNewPin] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const pending = useRef<{ token: string; user: AuthUser } | null>(null);
  const seq = useRef(0);

  useEffect(() => {
    const term = q.trim();
    if (term.length < 2) { setHits([]); return; }
    const my = ++seq.current;
    const t = setTimeout(async () => {
      setSearching(true);
      try {
        const { data: d } = await authFetch(`/api/auth/quick/search?q=${encodeURIComponent(term)}`, { headers: { 'x-device-id': deviceId() } });
        if (my === seq.current) setHits(d.data || []);
      } catch { /* شبكة */ }
      finally { if (my === seq.current) setSearching(false); }
    }, 250);
    return () => clearTimeout(t);
  }, [q]);

  const doLogin = async () => {
    if (!picked) return;
    setBusy(true); setError('');
    try {
      const { ok, data: d } = await authFetch('/api/auth/quick/login', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ userId: picked.id, deviceId: deviceId(), pin: pin || undefined, password: picked.needPassword ? password : undefined, phone: picked.needPhone ? phone : undefined }),
      });
      if (!ok) {
        if (d.locked) setPicked({ ...picked, locked: true, lockedUntil: d.lockedUntil ?? picked.lockedUntil });
        if (d.needPin) setPicked({ ...picked, hasPin: true });
        if (d.needPhone) setPicked({ ...picked, needPhone: true });
        throw new Error(d.error || 'تعذّر الدخول');
      }
      if (d.hasPin) { startSession(d.token, d.user); return; }
      // بلا رمز: نقترح عليه حماية حسابه برمز قبل الدخول (اختياري)
      pending.current = { token: d.token, user: d.user };
      setStep('pin-setup');
    } catch (e: any) {
      setError(e.message);
    } finally { setBusy(false); }
  };

  const finishPin = async (save: boolean) => {
    const p = pending.current; if (!p) return;
    if (save) {
      if (!/^\d{6,10}$/.test(newPin)) { setError('الرمز من 6 إلى 10 أرقام.'); return; }
      setBusy(true); setError('');
      try {
        const { ok, data: d } = await authFetch('/api/auth/quick/pin', {
          method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${p.token}` },
          body: JSON.stringify({ pin: newPin }),
        });
        if (!ok) throw new Error(d.error || 'تعذّر حفظ الرمز');
      } catch (e: any) { setError(e.message); setBusy(false); return; }
      setBusy(false);
    }
    startSession(p.token, p.user);
  };

  // القوس الأول: الاسم، الثاني: الهاتف، الثالث: الرمز أو كلمة المرور
  // الرمز الجديد 6–10 أرقام؛ عند الدخول نقبل من 4 لأن رموزاً قديمة أقصر
  const phoneDone = !picked?.needPhone || phoneOk(phone);
  const secretDone = step === 'pin-setup' ? newPin.length >= 6
    : picked?.needPassword ? !!password : picked?.locked ? pin.length >= 4 : picked?.hasPin ? pin.length >= 4 : true;
  const canGo = !!picked && phoneDone && secretDone && !busy;
  const nameLevel = picked ? 1 : Math.min(q.trim().length / 8, 0.7);
  useEffect(() => {
    onRings([nameLevel, picked && phoneDone ? 1 : 0, picked && phoneDone && secretDone ? 1 : 0], busy, !!error);
  }, [onRings, nameLevel, picked, phoneDone, secretDone, busy, error]);

  const errBox = error && <div className="lg-error" role="alert">{error}</div>;
  const digits = (v: string) => latin(v).replace(/\D/g, '');

  if (step === 'pin-setup') {
    return (
      <form className="login-form" onSubmit={e => { e.preventDefault(); finishPin(true); }}>
        {errBox}
        <div className="lg-who"><h2>ضع رمزاً لحسابك</h2></div>
        <p className="lg-note">من 6 إلى 10 أرقام، حتى لا يدخل أحد غيرك باسمك. هذا اختياري.</p>
        <input className="form-input lg-code" aria-label="الرمز الجديد" inputMode="numeric" autoComplete="off" maxLength={10} autoFocus value={newPin} onChange={e => setNewPin(digits(e.target.value))} />
        <button type="submit" className="lg-go" disabled={busy || newPin.length < 6}>{busy ? 'جارٍ الحفظ' : 'حفظ الرمز والدخول'}</button>
        <button type="button" className="lg-link" onClick={() => finishPin(false)}>الدخول بدون رمز</button>
      </form>
    );
  }

  if (step === 'confirm' && picked) {
    return (
      <form className="login-form" onSubmit={e => { e.preventDefault(); if (canGo) doLogin(); }}>
        {errBox}
        <div className="lg-who">
          <h2>{picked.name}</h2>
          <p className="lg-note">{[picked.kind, picked.office].filter(Boolean).join('، ')}</p>
          <dl>
            {picked.provinces.length > 0 && <><dt>المحافظة</dt><dd>{picked.provinces.join('، ')}</dd></>}
            {picked.companies.length > 0 && <><dt>الشركة</dt><dd>{picked.companies.join('، ')}</dd></>}
          </dl>
        </div>

        {picked.locked && (
          <>
            <p className="lg-note">هذا الحساب مفتوح على جهاز آخر. إن كان حسابك فاكتب رمزك وادخل{picked.lockedUntil ? `، أو انتظر: ${fmtUntil(picked.lockedUntil)}` : ''}.</p>
            <div className="form-group">
              <label className="form-label" htmlFor="quick-secret">رمزك السري أو كلمة المرور</label>
              <input id="quick-secret" className="form-input" type="text" autoCapitalize="none" autoCorrect="off" spellCheck={false} autoComplete="current-password"
                value={pin} onChange={e => setPin(latin(e.target.value))} />
            </div>
          </>
        )}
        {picked.needPhone && <PhoneField value={phone} onChange={setPhone} />}
        {picked.needPassword && (
          <div className="form-group">
            <label className="form-label" htmlFor="quick-password">كلمة المرور</label>
            <input id="quick-password" className="form-input" type="text" autoCapitalize="none" autoCorrect="off" spellCheck={false} autoComplete="current-password"
              value={password} onChange={e => setPassword(e.target.value)} />
          </div>
        )}
        {picked.hasPin && !picked.locked && (
          <div className="form-group">
            <label className="form-label" htmlFor="quick-pin">رمزك السري</label>
            <input id="quick-pin" className="form-input lg-code" type="text" autoComplete="off" inputMode="numeric" maxLength={10}
              value={pin} onChange={e => setPin(digits(e.target.value))} />
          </div>
        )}

        <button type="submit" className="lg-go" disabled={!canGo}>{busy ? 'جارٍ الدخول' : 'نعم، هذا أنا'}</button>
        <button type="button" className="lg-link" onClick={() => { setStep('search'); setPicked(null); setPin(''); setPhone(''); setPassword(''); setError(''); }}>ليس أنا، رجوع للبحث</button>
      </form>
    );
  }

  return (
    <div className="login-form">
      {errBox}
      <div className="form-group">
        <label className="form-label" htmlFor="quick-name">اكتب اسمك ثم اختره</label>
        <input id="quick-name" className="form-input" autoComplete="off" value={q} onChange={e => setQ(e.target.value)} />
      </div>
      <div className="lg-hits">
        {searching && hits.length === 0 && <p className="lg-note">جارٍ البحث</p>}
        {!searching && q.trim().length >= 2 && hits.length === 0 && <p className="lg-note">لا يوجد مستخدم بهذا الاسم. جرّب جزءاً آخر من اسمك أو ادخل بكلمة المرور.</p>}
        {hits.map(h => (
          <button key={h.id} type="button" className="lg-hit" onClick={() => { setPicked(h); setStep('confirm'); setPin(''); setPhone(''); setPassword(''); setError(''); }}>
            <b>{h.name}</b>
            <span>{[h.kind, h.provinces.join('، '), h.companies.join('، '), h.locked && 'مستخدم على جهاز آخر'].filter(Boolean).join(' · ')}</span>
          </button>
        ))}
      </div>
    </div>
  );
}
