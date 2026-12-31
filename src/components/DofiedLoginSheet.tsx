import { useState } from 'react';
import { createPortal } from 'react-dom';
import { ExternalLink, LogIn, X } from 'lucide-react';
import { usePopupBack } from '../hooks/useBackHandler';
import { DOFIED_LOGIN_URL, markDofiedOpened } from '../utils/dofiedLink';

/**
 * حل مؤقت (طلب 2027-01-01، قابل للإلغاء): دوفايد يرمي فلاتر الرابط إن لم تكن هناك جلسة، ويفتح لوحته العامة بعد الدخول.
 * لذلك نعرض «سجّل الدخول» ثم «اعرض التفاصيل» حين يُحتمل أن الجلسة انتهت.
 * للإلغاء: يُحذف هذا الملف واستعماله في DofiedLink. الحل الدائم عندهم: next لروابط dashboard.
 */
export default function DofiedLoginSheet({ url, what, label, onClose }: {
  url: string; what: string; label: string; onClose: () => void;
}) {
  const [loginOpened, setLoginOpened] = useState(false);
  usePopupBack(true, onClose);

  const btn = (primary: boolean) => ({
    display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 8, padding: '12px 14px', borderRadius: 10,
    fontSize: 14.5, fontWeight: 700, textDecoration: 'none',
    border: `1px solid ${primary ? '#2563eb' : '#cbd5e1'}`, background: primary ? '#2563eb' : '#fff', color: primary ? '#fff' : '#334155',
  } as const);

  // الضغط داخل البوابة يصعد في React إلى صف المندوب تحت الزر — نوقفه هنا
  return createPortal(
    <div dir="rtl" onClick={e => { e.stopPropagation(); if (e.target === e.currentTarget) onClose(); }}
      style={{ position: 'fixed', inset: 0, zIndex: 10000, background: 'rgba(15,23,42,.45)', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 16 }}>
      <div role="dialog" aria-modal="true" aria-label="فتح دوفايد"
        style={{ width: '100%', maxWidth: 360, background: '#fff', borderRadius: 16, padding: 16, boxShadow: '0 20px 50px rgba(15,23,42,.3)', whiteSpace: 'normal' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 6 }}>
          <b style={{ flex: 1, fontSize: 15, color: '#0f172a' }}>{what} {label} في دوفايد</b>
          <button type="button" aria-label="إغلاق" onClick={onClose}
            style={{ border: 0, background: 'none', padding: 4, cursor: 'pointer', color: '#64748b', display: 'flex' }}><X size={18} /></button>
        </div>
        <p style={{ margin: '0 0 14px', fontSize: 13, lineHeight: 1.7, color: '#475569' }}>
          {loginOpened
            ? 'إذا أكملت تسجيل الدخول، اضغط «اعرض التفاصيل».'
            : 'سجّل الدخول في دوفايد، ثم ارجع هنا واضغط «اعرض التفاصيل». إذا كنت مسجّلاً، اعرضها مباشرة.'}
        </p>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
          <a href={DOFIED_LOGIN_URL} target="_blank" rel="noopener noreferrer" onClick={() => setLoginOpened(true)} style={btn(!loginOpened)}>
            <LogIn size={17} /> سجّل الدخول أولاً
          </a>
          <a href={url} target="_blank" rel="noopener noreferrer" onClick={() => { markDofiedOpened(); onClose(); }} style={btn(loginOpened)}>
            <ExternalLink size={17} /> اعرض التفاصيل
          </a>
        </div>
      </div>
    </div>,
    document.body,
  );
}
