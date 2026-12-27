// حقل رقم الهاتف الإجباري عند الدخول (بالاسم أو بكلمة المرور) لمن لا رقم محفوظ له.
// الفحص نفسه في الخادم: normalizeMobile في server/modules/auth/quickLogin.js
const latin = (v: string) => v.replace(/[٠-٩]/g, d => String(d.charCodeAt(0) - 0x660)).replace(/[۰-۹]/g, d => String(d.charCodeAt(0) - 0x6f0));
export const phoneOk = (v: string) => /^7\d{9}$/.test(latin(v).replace(/\D/g, '').replace(/^(00)?964/, '').replace(/^0/, ''));

export default function PhoneField({ value, onChange, autoFocus }: { value: string; onChange: (v: string) => void; autoFocus?: boolean }) {
  return (
    <div className="form-group" style={{ marginTop: 12 }}>
      <label className="form-label" htmlFor="login-phone">رقم الهاتف <span style={{ color: '#dc2626' }}>* إجباري</span></label>
      <input id="login-phone" className="form-input" type="tel" inputMode="tel" autoComplete="tel" dir="ltr" maxLength={20} value={value} autoFocus={autoFocus}
        onChange={e => onChange(latin(e.target.value).replace(/[^\d+\s-]/g, ''))} placeholder="07xxxxxxxxx" style={{ textAlign: 'center', fontSize: 17 }} />
      {value.replace(/\D/g, '').length >= 11 && !phoneOk(value)
        ? <div style={{ fontSize: 12, color: '#dc2626', marginTop: 4 }}>الرقم غير صحيح — اكتبه هكذا: 07xxxxxxxxx</div>
        : <div style={{ fontSize: 12, color: '#64748b', marginTop: 4 }}>يُحفظ في بيانات حسابك، ولن يُطلب مرة أخرى.</div>}
    </div>
  );
}
