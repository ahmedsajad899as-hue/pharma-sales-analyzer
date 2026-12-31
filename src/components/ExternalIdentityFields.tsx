/**
 * ثلاث خانات ربط الحساب بالأنظمة الخارجية (server/lib/externalRepIdentity.js):
 * رقم المستخدم في دوفايد (عمود rep-id في تصدير المهام) + اسمه في دوفايد + اسمه في ميركاتو.
 * الرقم يحسم زيارات المندوب مباشرة ولو اختلف الاسم؛ الاسمان يُحفظان رابطَين مؤكَّدين.
 */
import React from 'react';
import ExternalNameInput from './ExternalNameInput';

export type ExternalIdentity = { dofiedRepId?: string | null; dofiedName?: string | null; mercatoName?: string | null };
export const EXTERNAL_IDENTITY_KEYS = ['dofiedRepId', 'dofiedName', 'mercatoName'] as const;

/** الحقول التي تغيّرت عن الأصل فقط — لإرسالها في PUT/PATCH (غيابها = بلا تغيير). */
export function externalIdentityDiff(form: ExternalIdentity, orig: ExternalIdentity | null | undefined): ExternalIdentity {
  const out: ExternalIdentity = {};
  for (const k of EXTERNAL_IDENTITY_KEYS) {
    const now = String(form[k] ?? '').trim();
    const before = String(orig?.[k] ?? '').trim();
    if (now !== before) out[k] = now;
  }
  return out;
}

export default function ExternalIdentityFields({ value, onChange, inputStyle, labelStyle, compact = false, brief = false, token }: {
  /** توكن حساب التطبيق — يفعّل اقتراح الأسماء من الملفات المرفوعة (بدونه خانة نصية عادية) */
  token?: string | null;
  value: ExternalIdentity;
  onChange: (patch: ExternalIdentity) => void;
  inputStyle?: React.CSSProperties;
  labelStyle?: React.CSSProperties;
  compact?: boolean;
  /** نافذة الحساب: الخانات الثلاث في سطر واحد (.ext-brief في UsersPage.css) والشرح عند المرور فقط */
  brief?: boolean;
}) {
  const inp: React.CSSProperties = inputStyle ?? { width: '100%', padding: '8px 11px', border: '1px solid #d8dee8', borderRadius: 8, fontSize: 13.5, boxSizing: 'border-box', fontFamily: 'inherit' };
  const lbl: React.CSSProperties = labelStyle ?? { display: 'block', fontSize: 12, fontWeight: 600, color: '#475569', marginBottom: 4 };
  const hint: React.CSSProperties = { fontSize: 11, color: '#94a3b8', marginTop: 3, lineHeight: 1.6 };
  const idHint = 'عمود rep-id في ملف دوفايد — يربط زياراته مباشرة ولو اختلف الاسم';
  return (
    <div className={brief ? 'ext-brief' : undefined} style={brief ? undefined : { display: 'grid', gridTemplateColumns: compact ? '1fr' : 'repeat(auto-fit, minmax(150px, 1fr))', gap: 10 }}>
      <div>
        <label style={lbl} title={idHint}>{brief ? 'رقمه في دوفايد' : 'رقم المستخدم في دوفايد'}</label>
        <input style={{ ...inp, fontFamily: 'monospace', direction: 'ltr', textAlign: 'right' }} inputMode="numeric" placeholder="مثل 17678"
          value={value.dofiedRepId ?? ''} onChange={e => onChange({ dofiedRepId: e.target.value.replace(/[^\d٠-٩]/g, '') })}
          autoComplete="off" name="ext-dofied-id" />
        {!brief && <div style={hint}>{idHint}</div>}
      </div>
      <div>
        <label style={lbl}>اسمه في دوفايد</label>
        <ExternalNameInput source="dofied" token={token} style={inp} placeholder={brief ? '' : 'كما يُكتب في دوفايد'} value={value.dofiedName ?? ''}
          onChange={v => onChange({ dofiedName: v })} name="ext-dofied-name" />
      </div>
      <div>
        <label style={lbl}>اسمه في ميركاتو</label>
        <ExternalNameInput source="mercato" token={token} style={inp} placeholder={brief ? '' : 'كما يُكتب في ميركاتو'} value={value.mercatoName ?? ''}
          onChange={v => onChange({ mercatoName: v })} name="ext-mercato-name" />
        {token && !brief && <div style={hint}>اكتب الاسم فتظهر الأسماء الموجودة في الملفات؛ اسم غير موجود بعد يُربط تلقائياً عند رفع ملف يحتويه</div>}
      </div>
    </div>
  );
}
