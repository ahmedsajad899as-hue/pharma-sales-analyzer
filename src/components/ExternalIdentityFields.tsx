/**
 * ثلاث خانات ربط الحساب بالأنظمة الخارجية (server/lib/externalRepIdentity.js):
 * رقم المستخدم في دوفايد (عمود rep-id في تصدير المهام) + اسمه في دوفايد + اسمه في ميركاتو.
 * الرقم يحسم زيارات المندوب مباشرة ولو اختلف الاسم؛ الاسمان يُحفظان رابطَين مؤكَّدين.
 */
import React, { useEffect, useState } from 'react';
import ExternalNameInput from './ExternalNameInput';

export type ExternalIdentity = { dofiedRepId?: string | null; dofiedName?: string | null; mercatoName?: string | null };
export const EXTERNAL_IDENTITY_KEYS = ['dofiedRepId', 'dofiedName', 'mercatoName'] as const;

/** أسماء المندوب المربوطة أصلاً في الملفات (server/lib/externalNamePick.js). */
export type AutoIdentity = {
  dofiedName: string | null; mercatoName: string | null;
  also: { dofied: string[]; mercato: string[] }; differs: { dofied: string[]; mercato: string[] };
};
const NAME_KEYS = ['dofiedName', 'mercatoName'] as const;

/** يملأ الخانات الفارغة فقط — المحفوظ والمكتوب لا يُمسّ. */
export function fillFromAuto<T extends ExternalIdentity>(form: T, auto: AutoIdentity): T {
  const out = { ...form };
  for (const k of NAME_KEYS) if (!String(form[k] ?? '').trim() && auto[k]) out[k] = auto[k];
  return out;
}

/**
 * الحقول التي تغيّرت عن الأصل فقط — لإرسالها في PUT/PATCH (غيابها = بلا تغيير).
 * auto: ما عُبّئ تلقائياً يُعدّ أصلاً فلا يُرسل ما لم يغيّره المستخدم؛ وعند التغيير يُرسل معه
 * externalShown ليفكّ السيرفر الرابط القديم.
 */
export function externalIdentityDiff(form: ExternalIdentity, stored: ExternalIdentity | null | undefined, auto?: AutoIdentity | null): ExternalIdentity & { externalShown?: Pick<ExternalIdentity, 'dofiedName' | 'mercatoName'> } {
  const orig = auto ? fillFromAuto(stored ?? {}, auto) : stored;
  const out: ReturnType<typeof externalIdentityDiff> = {};
  for (const k of EXTERNAL_IDENTITY_KEYS) {
    const now = String(form[k] ?? '').trim();
    const before = String(orig?.[k] ?? '').trim();
    if (now !== before) out[k] = now;
  }
  if (auto && NAME_KEYS.some(k => k in out)) out.externalShown = { dofiedName: orig?.dofiedName, mercatoName: orig?.mercatoName };
  return out;
}

export default function ExternalIdentityFields({ value, onChange, inputStyle, labelStyle, compact = false, brief = false, token, autoUrl, autoToken, onAuto }: {
  /** توكن حساب التطبيق — يفعّل اقتراح الأسماء من الملفات المرفوعة (بدونه خانة نصية عادية) */
  token?: string | null;
  value: ExternalIdentity;
  onChange: (patch: ExternalIdentity) => void;
  inputStyle?: React.CSSProperties;
  labelStyle?: React.CSSProperties;
  compact?: boolean;
  /** نافذة الحساب: الخانات الثلاث في سطر واحد (.ext-brief في UsersPage.css) والشرح عند المرور فقط */
  brief?: boolean;
  /** حساب قائم: مصدر أسمائه المربوطة أصلاً في الملفات، لتعبئة الخانات الفارغة */
  autoUrl?: string; autoToken?: string | null; onAuto?: (auto: AutoIdentity) => void;
}) {
  const [auto, setAuto] = useState<AutoIdentity | null>(null);
  useEffect(() => {
    setAuto(null);
    if (!autoUrl) return;
    const ac = new AbortController();
    fetch(autoUrl, { headers: { Authorization: `Bearer ${autoToken ?? token ?? ''}` }, signal: ac.signal })
      .then(r => r.json())
      .then(j => { if (!ac.signal.aborted && j?.data?.auto) { setAuto(j.data.auto); onAuto?.(j.data.auto); } })
      .catch(() => { /* تعبئة مساعدة فقط — الخانات تبقى كما هي */ });
    return () => ac.abort();
  }, [autoUrl]); // eslint-disable-line react-hooks/exhaustive-deps
  const names = (l: string[]) => l.map(n => `«${n}»`).join(' ');
  const line = (word: string, l?: AutoIdentity['also']) => {
    const parts = [l?.dofied.length && `دوفايد ${names(l.dofied)}`, l?.mercato.length && `ميركاتو ${names(l.mercato)}`].filter(Boolean);
    return parts.length ? `${word}: ${parts.join(' · ')}` : '';
  };
  const also = line('مربوط أيضاً', auto?.also);
  const differs = line('مربوط باسم مختلف، تحقّق منه', auto?.differs);
  const filled = !!auto && NAME_KEYS.some(k => auto[k] && auto[k] === value[k]);
  const inp: React.CSSProperties = inputStyle ?? { width: '100%', padding: '8px 11px', border: '1px solid #d8dee8', borderRadius: 8, fontSize: 13.5, boxSizing: 'border-box', fontFamily: 'inherit' };
  const lbl: React.CSSProperties = labelStyle ?? { display: 'block', fontSize: 12, fontWeight: 600, color: '#475569', marginBottom: 4 };
  const hint: React.CSSProperties = { fontSize: 11, color: '#94a3b8', marginTop: 3, lineHeight: 1.6 };
  const idHint = 'عمود rep-id في ملف دوفايد — يربط زياراته مباشرة ولو اختلف الاسم';
  return (
    <div className={brief ? 'ext-brief' : undefined} style={brief ? undefined : { display: 'grid', gridTemplateColumns: compact ? '1fr' : 'repeat(auto-fit, minmax(150px, 1fr))', gap: 10 }}>
      <div>
        <label style={lbl} title={idHint}>{brief ? 'رقمه في دوفايد' : 'رقم المستخدم في دوفايد'}</label>
        <input style={{ ...inp, fontFamily: 'monospace', direction: 'ltr', textAlign: 'right' }} inputMode="numeric" placeholder={autoUrl ? 'يُملأ من الملف' : 'مثل 17678'}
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
      {(filled || also || differs) && (
        <div style={{ ...hint, marginTop: -2, gridColumn: '1 / -1', overflowWrap: 'anywhere' }}>
          {filled && <div>الأسماء من الملفات المرفوعة</div>}
          {also && <div>{also}</div>}
          {differs && <div style={{ color: '#b45309' }}>{differs}</div>}
        </div>
      )}
    </div>
  );
}
