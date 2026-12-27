// الدخول باختيار الاسم (كل المستخدمين؛ الإدارة تكتب كلمة المرور بعد اختيار الاسم): يكتب اسمه ← يختاره من الاقتراحات ← يتأكد من المحافظة والشركة ← يدخل.
// الخادم (server/modules/auth/quickLogin.js) يحجز الحساب لهذا الجهاز 24 ساعة بعد الدخول.
import { useEffect, useRef, useState } from 'react';
import { useAuth, AuthUser } from '../context/AuthContext';

interface RepHit {
  id: number; name: string; kind: string; office: string | null;
  provinces: string[]; companies: string[];
  needPassword?: boolean; needPhone?: boolean; hasPin: boolean; locked: boolean; lockedUntil: string | null; mine: boolean;
}

const DEVICE_KEY = 'quick_login_device';
function deviceId(): string {
  let id = localStorage.getItem(DEVICE_KEY);
  if (!id) {
    id = (crypto as any).randomUUID?.() || `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}-${Math.random().toString(36).slice(2)}`;
    localStorage.setItem(DEVICE_KEY, id!);
  }
  return id!;
}

const fmtUntil = (iso: string | null) => {
  if (!iso) return '';
  const h = Math.max(1, Math.ceil((new Date(iso).getTime() - Date.now()) / 3_600_000));
  return `يُفتح بعد ~${h} ساعة`;
};

const chip = (bg: string, fg: string): React.CSSProperties => ({
  display: 'inline-block', background: bg, color: fg, borderRadius: 999, padding: '3px 10px',
  fontSize: 12, fontWeight: 700, margin: '2px 3px',
});

/** نفس فحص الخادم (normalizeMobile): موبايل عراقي بأي كتابة. */
const latin = (v: string) => v.replace(/[٠-٩]/g, d => String(d.charCodeAt(0) - 0x660)).replace(/[۰-۹]/g, d => String(d.charCodeAt(0) - 0x6f0));
const phoneOk = (v: string) => /^7\d{9}$/.test(latin(v).replace(/\D/g, '').replace(/^(00)?964/, '').replace(/^0/, ''));

export default function QuickRepLogin({ onBack }: { onBack: () => void }) {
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
        const r = await fetch(`/api/auth/quick/search?q=${encodeURIComponent(term)}`, { headers: { 'x-device-id': deviceId() } });
        const d = await r.json();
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
      const r = await fetch('/api/auth/quick/login', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ userId: picked.id, deviceId: deviceId(), pin: pin || undefined, password: picked.needPassword ? password : undefined, phone: picked.needPhone ? phone : undefined }),
      });
      const d = await r.json();
      if (!r.ok) {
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
      if (!/^\d{4,6}$/.test(newPin)) { setError('الرمز 4 إلى 6 أرقام.'); return; }
      setBusy(true); setError('');
      try {
        const r = await fetch('/api/auth/quick/pin', {
          method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${p.token}` },
          body: JSON.stringify({ pin: newPin }),
        });
        if (!r.ok) throw new Error((await r.json()).error || 'تعذّر حفظ الرمز');
      } catch (e: any) { setError(e.message); setBusy(false); return; }
      setBusy(false);
    }
    startSession(p.token, p.user);
  };

  const errBox = error && (
    <div className="alert alert--error" onClick={() => setError('')} style={{ marginBottom: 10 }}>{error} ✕</div>
  );

  if (step === 'pin-setup') {
    return (
      <div className="login-form">
        {errBox}
        <div style={{ textAlign: 'center', fontSize: 34 }}>🔐</div>
        <h3 style={{ textAlign: 'center', margin: '4px 0 6px', fontSize: 17 }}>احمِ حسابك برمز سري (اختياري)</h3>
        <p style={{ textAlign: 'center', fontSize: 13, color: '#64748b', margin: '0 0 12px' }}>
          حسابك محجوز الآن لهذا الجهاز 24 ساعة. ضع رمزاً من 4–6 أرقام حتى لا يدخل أحد غيرك حتى بعد انتهاء الحجز. تستطيع الإدارة الاطلاع عليه إن نسيته.
        </p>
        <input className="form-input" inputMode="numeric" maxLength={6} autoFocus value={newPin}
          onChange={e => setNewPin(e.target.value.replace(/\D/g, ''))}
          placeholder="مثلاً 4821" style={{ textAlign: 'center', letterSpacing: 8, fontSize: 20 }} />
        <button className="btn btn--primary" disabled={busy || newPin.length < 4} onClick={() => finishPin(true)}
          style={{ width: '100%', marginTop: 12, justifyContent: 'center' }}>
          {busy ? '…' : 'حفظ الرمز والدخول'}
        </button>
        <button type="button" onClick={() => finishPin(false)}
          style={{ width: '100%', marginTop: 8, background: 'none', border: 'none', color: '#64748b', fontSize: 13, cursor: 'pointer' }}>
          تخطَّ — ادخل بدون رمز
        </button>
      </div>
    );
  }

  if (step === 'confirm' && picked) {
    return (
      <div className="login-form">
        {errBox}
        <h3 style={{ textAlign: 'center', margin: '0 0 4px', fontSize: 17 }}>هل هذه معلوماتك؟</h3>
        <p style={{ textAlign: 'center', fontSize: 12, color: '#64748b', margin: '0 0 12px' }}>تأكد من اسمك ومحافظتك وشركتك قبل الدخول</p>
        <div style={{ background: '#f8fafc', border: '1px solid #e2e8f0', borderRadius: 12, padding: 14 }}>
          <div style={{ fontSize: 18, fontWeight: 800, color: '#0f172a' }}>👤 {picked.name}</div>
          <div style={{ fontSize: 12, color: '#64748b', margin: '2px 0 10px' }}>{picked.kind}{picked.office ? ` · ${picked.office}` : ''}</div>
          <div style={{ fontSize: 12, color: '#475569', fontWeight: 700 }}>📍 المحافظة</div>
          <div style={{ marginBottom: 8 }}>
            {picked.provinces.length ? picked.provinces.map(p => <span key={p} style={chip('#e0f2fe', '#0369a1')}>{p}</span>)
              : <span style={{ fontSize: 12, color: '#94a3b8' }}>غير محددة</span>}
          </div>
          <div style={{ fontSize: 12, color: '#475569', fontWeight: 700 }}>🏢 الشركة</div>
          <div>
            {picked.companies.length ? picked.companies.map(c => <span key={c} style={chip('#ede9fe', '#6d28d9')}>{c}</span>)
              : <span style={{ fontSize: 12, color: '#94a3b8' }}>غير محددة</span>}
          </div>
        </div>

        {picked.locked && (
          <div style={{ marginTop: 10, background: '#fef2f2', border: '1px solid #fecaca', color: '#b91c1c', borderRadius: 10, padding: 10, fontSize: 13 }}>
            🔒 هذا الحساب مستخدم على جهاز آخر — {fmtUntil(picked.lockedUntil)}. إن كان هذا حسابك فاطلب من الإدارة فكّ القفل.
          </div>
        )}

        {picked.needPhone && !picked.locked && (
          <div className="form-group" style={{ marginTop: 12 }}>
            <label className="form-label" htmlFor="quick-phone">رقم الهاتف <span style={{ color: '#dc2626' }}>* إجباري</span></label>
            <input id="quick-phone" className="form-input" type="tel" inputMode="tel" autoComplete="tel" dir="ltr" maxLength={20} value={phone}
              onChange={e => setPhone(latin(e.target.value).replace(/[^\d+\s-]/g, ''))} placeholder="07xxxxxxxxx" style={{ textAlign: 'center', fontSize: 17 }} />
            {phone.replace(/\D/g, '').length >= 11 && !phoneOk(phone)
              ? <div style={{ fontSize: 12, color: '#dc2626', marginTop: 4 }}>الرقم غير صحيح — اكتبه هكذا: 07xxxxxxxxx</div>
              : <div style={{ fontSize: 12, color: '#64748b', marginTop: 4 }}>يُحفظ في بيانات حسابك، ولن يُطلب مرة أخرى.</div>}
          </div>
        )}

        {picked.needPassword && (
          <div className="form-group" style={{ marginTop: 12 }}>
            <label className="form-label" htmlFor="quick-password">كلمة المرور</label>
            <input id="quick-password" className="form-input" type="password" autoComplete="current-password" autoFocus value={password}
              onChange={e => setPassword(e.target.value)}
              onKeyDown={e => { if (e.key === 'Enter' && password && !busy && (!picked.needPhone || phoneOk(phone))) doLogin(); }} />
          </div>
        )}

        {picked.hasPin && !picked.locked && (
          <div className="form-group" style={{ marginTop: 12 }}>
            <label className="form-label">رمزك السري</label>
            <input className="form-input" type="password" inputMode="numeric" maxLength={6} autoFocus value={pin}
              onChange={e => setPin(e.target.value.replace(/\D/g, ''))}
              onKeyDown={e => { if (e.key === 'Enter' && !busy && (!picked.needPhone || phoneOk(phone))) doLogin(); }}
              style={{ textAlign: 'center', letterSpacing: 8, fontSize: 20 }} />
          </div>
        )}

        <button className="btn btn--primary" disabled={busy || picked.locked || (picked.hasPin && pin.length < 4) || (picked.needPassword && !password) || (!!picked.needPhone && !phoneOk(phone))} onClick={doLogin}
          style={{ width: '100%', marginTop: 12, justifyContent: 'center' }}>
          {busy ? '…' : '✅ نعم، هذا أنا — دخول'}
        </button>
        <button type="button" onClick={() => { setStep('search'); setPicked(null); setPin(''); setPhone(''); setPassword(''); setError(''); }}
          style={{ width: '100%', marginTop: 8, background: 'none', border: 'none', color: '#64748b', fontSize: 13, cursor: 'pointer' }}>
          ↩ ليس أنا — رجوع للبحث
        </button>
      </div>
    );
  }

  return (
    <div className="login-form">
      {errBox}
      <h3 style={{ textAlign: 'center', margin: '0 0 4px', fontSize: 17 }}>الدخول باختيار الاسم</h3>
      <p style={{ textAlign: 'center', fontSize: 12, color: '#64748b', margin: '0 0 12px' }}>اكتب أول حرفين من اسمك ثم اختره من القائمة</p>
      <input className="form-input" autoFocus value={q} onChange={e => setQ(e.target.value)} placeholder="🔎 اسمك…" />
      <div style={{ marginTop: 8, maxHeight: 320, overflowY: 'auto' }}>
        {searching && hits.length === 0 && <div style={{ fontSize: 13, color: '#94a3b8', padding: 8 }}>جارٍ البحث…</div>}
        {!searching && q.trim().length >= 2 && hits.length === 0 && (
          <div style={{ fontSize: 13, color: '#94a3b8', padding: 8 }}>لا يوجد مستخدم بهذا الاسم — جرّب جزءاً آخر من اسمك أو ادخل بكلمة المرور.</div>
        )}
        {hits.map(h => (
          <button key={h.id} type="button" onClick={() => { setPicked(h); setStep('confirm'); setPin(''); setPhone(''); setPassword(''); setError(''); }}
            style={{ display: 'block', width: '100%', textAlign: 'right', background: '#fff', border: '1px solid #e2e8f0', borderRadius: 10, padding: '9px 12px', marginBottom: 6, cursor: 'pointer', opacity: h.locked ? 0.6 : 1 }}>
            <div style={{ fontWeight: 800, color: '#0f172a', fontSize: 14 }}>
              {h.name} {h.locked ? '🔒' : h.mine ? '📱' : ''}
            </div>
            <div style={{ fontSize: 12, color: '#64748b' }}>
              {[h.kind, h.provinces.join('، '), h.companies.join('، ')].filter(Boolean).join(' · ')}
            </div>
          </button>
        ))}
      </div>
      <button type="button" onClick={onBack}
        style={{ width: '100%', marginTop: 8, background: 'none', border: 'none', color: '#1a56db', fontSize: 13, fontWeight: 700, cursor: 'pointer' }}>
        ↩ الدخول باسم المستخدم وكلمة المرور
      </button>
    </div>
  );
}
