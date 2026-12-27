import { useState, useEffect, useCallback, FormEvent } from 'react';
import { useAuth } from '../context/AuthContext';
import { useLanguage } from '../context/LanguageContext';
import BrandRings, { type RingLevels } from '../components/BrandRings';
import PhoneField, { phoneOk } from '../components/PhoneField';
import QuickRepLogin from '../components/QuickRepLogin';
import './LoginPage.css';

type Mode = 'password' | 'name';
const MODE_KEY = 'login_mode'; // آخر طريقة دخل بها هذا الجهاز
const EMPTY: RingLevels = [0, 0, 0];
// على الهاتف لا نفتح لوحة المفاتيح تلقائياً فتغطّي نصف الشاشة
const finePointer = () => !!window.matchMedia?.('(pointer: fine)').matches;

export default function LoginPage() {
  const { login }        = useAuth();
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
  const byName = quickOn && mode === 'name';
  const choose = (m: Mode) => { setMode(m); setError(''); setQuickRings({ levels: EMPTY, busy: false, failed: false }); localStorage.setItem(MODE_KEY, m); };
  const onQuick = useCallback((levels: RingLevels, busy: boolean, failed: boolean) => setQuickRings({ levels, busy, failed }), []);

  const ready = !!username.trim() && !!password.trim() && (!needPhone || phoneOk(phone));
  const rings = byName ? quickRings : {
    levels: [username.trim().length / 4, password.trim().length / 4, ready ? 1 : 0] as RingLevels, busy: loading, failed: !!error,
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
          {quickOn && (
            <div className={`lg-tabs${byName ? ' is-name' : ''}`} role="group" aria-label={t.login.submit}>
              <button type="button" aria-pressed={!byName} onClick={() => choose('password')}>{t.login.byPassword}</button>
              <button type="button" aria-pressed={byName} onClick={() => choose('name')}>{t.login.byName}</button>
            </div>
          )}

          {byName ? <QuickRepLogin onRings={onQuick} /> : (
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
        </div>
      </main>
    </div>
  );
}
