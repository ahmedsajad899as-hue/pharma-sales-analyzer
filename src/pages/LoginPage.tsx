import { useState, useEffect, useCallback, FormEvent } from 'react';
import { useAuth, type SavedAccount } from '../context/AuthContext';
import { authFetch } from '../lib/authFetch';
import { deviceId } from '../lib/deviceId';
import { useLanguage } from '../context/LanguageContext';
import BrandRings, { type RingLevels } from '../components/BrandRings';
import PhoneField, { phoneOk } from '../components/PhoneField';
import QuickRepLogin from '../components/QuickRepLogin';
import './LoginPage.css';

type Mode = 'password' | 'name';
const MODE_KEY = 'login_mode'; // آخر طريقة دخل بها هذا الجهاز
// يطابق QUICK_ROLES في server/modules/auth/quickLogin.js: هؤلاء يدخلون من الحساب المحفوظ بضغطة، وغيرهم بكلمة المرور
const ONE_TAP_ROLES = ['scientific_rep', 'commercial_rep', 'team_leader'];
const EMPTY: RingLevels = [0, 0, 0];
// على الهاتف لا نفتح لوحة المفاتيح تلقائياً فتغطّي نصف الشاشة
const finePointer = () => !!window.matchMedia?.('(pointer: fine)').matches;

export default function LoginPage() {
  const { login, startSession, savedAccounts, removeSavedAccount } = useAuth();
  const [showSaved, setShowSaved] = useState(true);
  const { t, toggleLang, lang } = useLanguage();
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [phone, setPhone]       = useState('');
  const [needPhone, setNeedPhone] = useState(false); // الحساب بلا رقم هاتف محفوظ
  const [error, setError]       = useState('');
  const [loading, setLoading]   = useState(false);
  const [mode, setMode]         = useState<Mode>(() => (localStorage.getItem(MODE_KEY) === 'name' ? 'name' : 'password'));
  const [quickRings, setQuickRings] = useState<{ levels: RingLevels; busy: boolean; failed: boolean }>({ levels: EMPTY, busy: false, failed: false });
  // الدخول باختيار الاسم يظهر فقط حين يفعّله السوبر أدمن (المفتاح العام في server/modules/auth/quickLogin.js)
  const [quickOn, setQuickOn]   = useState(false);
  useEffect(() => {
    fetch('/api/auth/quick/enabled').then(r => r.json()).then(d => setQuickOn(!!d.enabled)).catch(() => {});
  }, []);
  const saved = showSaved && savedAccounts.length > 0; // الحسابات التي دخلت من هذا الهاتف تبقى بعد الخروج
  const byName = quickOn && mode === 'name';
  const choose = (m: Mode) => { setMode(m); setError(''); setQuickRings({ levels: EMPTY, busy: false, failed: false }); localStorage.setItem(MODE_KEY, m); };
  const onQuick = useCallback((levels: RingLevels, busy: boolean, failed: boolean) => setQuickRings({ levels, busy, failed }), []);

  const ready = !!username.trim() && !!password.trim() && (!needPhone || phoneOk(phone));
  const rings = saved ? { levels: EMPTY, busy: loading, failed: !!error } : byName ? quickRings : {
    levels: [username.trim().length / 4, password.trim().length / 4, ready ? 1 : 0] as RingLevels, busy: loading, failed: !!error,
  };

  const oneTap = (a: SavedAccount) => quickOn && ONE_TAP_ROLES.includes(a.user.role);
  const openSaved = async (a: SavedAccount) => {
    const withPassword = (msg = '') => {
      choose('password'); setUsername(a.user.username); setPassword(''); setNeedPhone(false); setPhone('');
      setError(msg); setShowSaved(false);
    };
    if (!oneTap(a)) { withPassword(); return; }
    setLoading(true); setError('');
    try {
      const { ok, status, data } = await authFetch('/api/auth/quick/resume', {
        method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${a.token}` },
        body: JSON.stringify({ deviceId: deviceId() }),
      });
      if (ok) startSession(data.token, data.user);
      else if (status < 500) withPassword(data.error);
      else setError(data.error || t.login.errorFailed);
    } catch (err: any) {
      setError(err.message || t.login.errorFailed);
    } finally {
      setLoading(false);
    }
  };

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (!username.trim() || !password.trim()) {
      setError(t.login.errorEmpty);
      return;
    }
    setLoading(true);
    setError('');
    try {
      await login(username.trim(), password, needPhone ? phone : '');
    } catch (err: any) {
      // أول طلب للرقم ليس خطأً: يظهر الحقل فقط
      if (err.needPhone && !needPhone) { setNeedPhone(true); return; }
      setError(err.message || t.login.errorFailed);
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="lg" dir={lang === 'ar' ? 'rtl' : 'ltr'}>
      <header className="lg-brand">
        <BrandRings className="lg-echo" levels={EMPTY} />
        <button type="button" className="lg-lang" onClick={toggleLang}>{lang === 'ar' ? 'English' : 'عربي'}</button>
        <div className="lg-mark">
          <BrandRings {...rings} />
          <h1>{t.login.title}</h1>
          <p>{t.login.subtitle}</p>
        </div>
      </header>

      <main className="lg-sheet">
        <div className="lg-body">
          {saved && (
            <div className="login-form">
              {error && <div className="lg-error" role="alert">{error}</div>}
              <h2 className="lg-saved-title">{t.login.savedTitle}</h2>
              <div className="lg-hits">
                {savedAccounts.map(a => (
                  <div key={a.user.id} className="lg-saved">
                    <button type="button" className="lg-hit" disabled={loading} onClick={() => openSaved(a)}>
                      <b>{a.user.displayName || a.user.username}</b>
                      <span>{oneTap(a) ? t.login.savedOneTap : t.login.savedNeedsPassword}</span>
                    </button>
                    <button type="button" className="lg-saved-x" disabled={loading} title={t.login.savedRemove}
                      aria-label={`${t.login.savedRemove}: ${a.user.displayName || a.user.username}`} onClick={() => removeSavedAccount(a.user.id)}>×</button>
                  </div>
                ))}
              </div>
              <button type="button" className="lg-link" disabled={loading} onClick={() => { setShowSaved(false); setError(''); }}>{t.login.savedOther}</button>
            </div>
          )}
          {!saved && quickOn && (
            <div className={`lg-tabs${byName ? ' is-name' : ''}`} role="group" aria-label={t.login.submit}>
              <button type="button" aria-pressed={!byName} onClick={() => choose('password')}>{t.login.byPassword}</button>
              <button type="button" aria-pressed={byName} onClick={() => choose('name')}>{t.login.byName}</button>
            </div>
          )}

          {saved ? null : byName ? <QuickRepLogin onRings={onQuick} /> : (
            <form onSubmit={handleSubmit} className="login-form">
              {error && <div className="lg-error" role="alert">{error}</div>}
              <div className="form-group">
                <label className="form-label" htmlFor="login-user">{t.login.username}</label>
                <input id="login-user" className="form-input" type="text" value={username} autoFocus={finePointer()}
                  autoCapitalize="none" autoCorrect="off" spellCheck={false} autoComplete="username"
                  onChange={e => { setUsername(e.target.value); setNeedPhone(false); setPhone(''); setError(''); }} />
              </div>
              <div className="form-group">
                <label className="form-label" htmlFor="login-pass">{t.login.password}</label>
                <input id="login-pass" className="form-input" type="text" value={password}
                  autoCapitalize="none" autoCorrect="off" spellCheck={false} autoComplete="current-password"
                  onChange={e => { setPassword(e.target.value); setError(''); }} />
              </div>
              {needPhone && <PhoneField value={phone} onChange={setPhone} autoFocus />}
              <button type="submit" className="lg-go" disabled={loading || (needPhone && !phoneOk(phone))}>
                {loading ? t.login.loading : t.login.submit}
              </button>
            </form>
          )}
          <a className="lg-link lg-pharmacy" href="/pharmacy">{t.login.pharmacyOwner}</a>
          <a className="lg-link lg-pharmacy" href="/privacy">{lang === 'en' ? 'Privacy policy' : 'سياسة الخصوصية'}</a>
          {!saved && savedAccounts.length > 0 && (
            <button type="button" className="lg-link lg-back" onClick={() => { setShowSaved(true); setError(''); }}>{t.login.savedBack}</button>
          )}
        </div>
      </main>
    </div>
  );
}
