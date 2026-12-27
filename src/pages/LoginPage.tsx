import { useState, useEffect, FormEvent } from 'react';
import { useAuth } from '../context/AuthContext';
import { useLanguage } from '../context/LanguageContext';
import OrdineLogo from '../components/OrdineLogo';
import PhoneField, { phoneOk } from '../components/PhoneField';
import QuickRepLogin from '../components/QuickRepLogin';

export default function LoginPage() {
  const { login }        = useAuth();
  const { t, toggleLang, lang } = useLanguage();
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [phone, setPhone]       = useState('');
  const [needPhone, setNeedPhone] = useState(false); // الحساب بلا رقم هاتف محفوظ
  const [error, setError]       = useState('');
  const [loading, setLoading]   = useState(false);
  const [quick, setQuick]       = useState(false);
  // زر الدخول السريع يظهر فقط حين يفعّله السوبر أدمن (المفتاح العام في server/modules/auth/quickLogin.js)
  const [quickOn, setQuickOn]   = useState(false);
  useEffect(() => {
    fetch('/api/auth/quick/enabled').then(r => r.json()).then(d => setQuickOn(!!d.enabled)).catch(() => {});
  }, []);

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
    <div className="login-page" dir="rtl">
      <div className="login-card">
        {/* Language toggle */}
        <div style={{ display: 'flex', justifyContent: 'flex-end', marginBottom: 8 }}>
          <button
            onClick={toggleLang}
            style={{
              background: 'rgba(26,86,219,0.08)', border: '1px solid rgba(26,86,219,0.18)', borderRadius: 8,
              padding: '5px 14px', fontSize: 13, fontWeight: 700, color: '#1a56db',
              cursor: 'pointer',
            }}
          >
            🌐 {lang === 'ar' ? 'English' : 'عربي'}
          </button>
        </div>

        <div className="login-logo">
          <div style={{
            display: 'flex', alignItems: 'center', justifyContent: 'center',
            margin: '0 auto 12px',
            filter: 'drop-shadow(0 8px 20px rgba(15,30,53,0.30))',
          }}>
            <OrdineLogo size={72} />
          </div>
          <h1 className="login-title">{t.login.title}</h1>
          <p className="login-subtitle">{t.login.subtitle}</p>
        </div>

        {quick ? <QuickRepLogin onBack={() => setQuick(false)} /> : (<>
        <form onSubmit={handleSubmit} className="login-form">
          {error && (
            <div className="alert alert--error" onClick={() => setError('')}>
              {error} ✕
            </div>
          )}

          <div className="form-group">
            <label className="form-label">{t.login.username}</label>
            <input
              className="form-input"
              type="text"
              value={username}
              onChange={e => { setUsername(e.target.value); setNeedPhone(false); setPhone(''); }}
              placeholder={t.login.usernamePlaceholder}
              autoFocus
              autoComplete="username"
            />
          </div>

          <div className="form-group">
            <label className="form-label">{t.login.password}</label>
            <input
              className="form-input"
              type="text" dir="ltr" autoCapitalize="none" autoCorrect="off" spellCheck={false}
              value={password}
              onChange={e => setPassword(e.target.value)}
              placeholder={t.login.passwordPlaceholder}
              autoComplete="current-password"
              style={{ textAlign: 'right' }}
            />
          </div>

          {needPhone && <PhoneField value={phone} onChange={setPhone} autoFocus />}

          <button
            type="submit"
            className="btn btn--primary"
            style={{ width: '100%', marginTop: 8, justifyContent: 'center' }}
            disabled={loading || (needPhone && !phoneOk(phone))}
          >
            {loading ? t.login.loading : t.login.submit}
          </button>
        </form>

        {quickOn && <>
        <div style={{ display: 'flex', alignItems: 'center', gap: 10, margin: '16px 0 10px', color: '#94a3b8', fontSize: 12 }}>
          <div style={{ flex: 1, height: 1, background: '#e2e8f0' }} />أو<div style={{ flex: 1, height: 1, background: '#e2e8f0' }} />
        </div>
        <button type="button" onClick={() => setQuick(true)}
          style={{ width: '100%', padding: '11px 14px', borderRadius: 10, border: '1.5px solid #1a56db', background: 'rgba(26,86,219,0.06)', color: '#1a56db', fontWeight: 800, fontSize: 14, cursor: 'pointer' }}>
          👤 الدخول باختيار اسمي
        </button>
        </>}
        </>)}
      </div>
    </div>
  );
}
