import { useEffect, useState, type FormEvent } from 'react';
import BrandRings, { type RingLevels } from '../components/BrandRings';
import { phoneOk } from '../components/PhoneField';
import { PROVINCES } from './provinces';
import { api, setToken, type Account } from './api';
import '../pages/LoginPage.css';

const EMPTY: RingLevels = [0, 0, 0];

/** دخول صاحب الصيدلية أو إنشاء حسابه بنفسه. */
export default function PharmacyAuth({ onIn, invited }: { onIn: (a: Account) => void; invited: boolean }) {
  const [mode, setMode] = useState<'login' | 'new'>(invited ? 'new' : 'login');
  const [f, setF] = useState({ name: '', ownerName: '', phone: '', password: '', province: '', area: '' });
  const [open, setOpen] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => { api<{ open: boolean }>('/signup').then(d => setOpen(d.open)).catch(() => {}); }, []);
  const isNew = mode === 'new';
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) => { setF(p => ({ ...p, [k]: e.target.value })); setError(''); };
  const choose = (m: 'login' | 'new') => { setMode(m); setError(''); };

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (isNew && f.name.trim().length < 2) return setError('اكتب اسم الصيدلية.');
    if (isNew && !f.province) return setError('اختر المحافظة.');
    if (!phoneOk(f.phone)) return setError('رقم الهاتف غير صحيح. اكتبه هكذا: 07xxxxxxxxx');
    if (isNew ? f.password.length < 6 : !f.password) return setError(isNew ? 'كلمة المرور 6 أحرف على الأقل.' : 'اكتب كلمة المرور.');
    setBusy(true); setError('');
    try {
      const d = await api<{ token: string; account: Account }>(isNew ? '/register' : '/login', 'POST', f);
      setToken(d.token); onIn(d.account);
    } catch (err: any) {
      if (err.code === 'PHONE_TAKEN') setMode('login');
      setError(err.message);
    } finally { setBusy(false); }
  };
  const field = (k: 'name' | 'ownerName' | 'area', label: string, max = 80) => (
    <div className="form-group"><label className="form-label" htmlFor={`pa-${k}`}>{label}</label>
      <input id={`pa-${k}`} className="form-input" value={f[k]} maxLength={max} onChange={set(k)} /></div>
  );

  return (
    <div className="lg" dir="rtl">
      <header className="lg-brand">
        <BrandRings className="lg-echo" levels={EMPTY} />
        <div className="lg-mark"><BrandRings levels={EMPTY} busy={busy} failed={!!error} /><h1>أرشيف الصيدلية</h1><p>صوّر فواتيرك، وتابع بونصك</p></div>
      </header>
      <main className="lg-sheet"><div className="lg-body">
        {open && (
          <div className={`lg-tabs${isNew ? ' is-name' : ''}`} role="group" aria-label="الدخول">
            <button type="button" aria-pressed={!isNew} onClick={() => choose('login')}>دخول</button>
            <button type="button" aria-pressed={isNew} onClick={() => choose('new')}>حساب جديد</button>
          </div>
        )}
        <form className="login-form" onSubmit={submit}>
          {error && <div className="lg-error" role="alert">{error}</div>}
          {isNew && open && <>
            {field('name', 'اسم الصيدلية')}
            {field('ownerName', 'اسم الصيدلاني (اختياري)')}
            <div className="form-group"><label className="form-label" htmlFor="pa-prov">المحافظة</label>
              <select id="pa-prov" className="form-input" value={f.province} onChange={set('province')}>
                <option value="" />{PROVINCES.map(p => <option key={p}>{p}</option>)}
              </select></div>
            {field('area', 'المنطقة (اختياري)')}
          </>}
          <div className="form-group"><label className="form-label" htmlFor="pa-phone">رقم الهاتف</label>
            <input id="pa-phone" className="form-input" type="tel" inputMode="tel" dir="ltr" autoComplete="tel" maxLength={20} value={f.phone} onChange={set('phone')} /></div>
          <div className="form-group"><label className="form-label" htmlFor="pa-pass">{isNew ? 'كلمة مرور جديدة (6 أحرف على الأقل)' : 'كلمة المرور'}</label>
            <input id="pa-pass" className="form-input" type="text" autoCapitalize="none" autoCorrect="off" spellCheck={false} maxLength={72}
              autoComplete={isNew ? 'new-password' : 'current-password'} value={f.password} onChange={set('password')} /></div>
          <button type="submit" className="lg-go" disabled={busy}>{busy ? 'لحظة...' : isNew && open ? 'إنشاء الحساب' : 'دخول'}</button>
        </form>
        {!isNew && <p className="lg-note" style={{ marginTop: 12 }}>نسيت كلمة المرور؟ راجع إدارة التطبيق لتضع لك كلمة جديدة.</p>}
        <a className="lg-link lg-pharmacy" href="/">أنا مندوب أو موظف شركة</a>
      </div></main>
    </div>
  );
}
