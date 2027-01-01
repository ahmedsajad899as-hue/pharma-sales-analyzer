import { useEffect, useRef, useState } from 'react';
import { Flag } from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { usePopupBack } from '../hooks/useBackHandler';
import './ReportAiButton.css';

// بلاغ عن جواب ولّده الذكاء، من مكانه وبلا مغادرة التطبيق (شرط Google Play).
// <dialog> الأصلي يظهر فوق كل الطبقات، ومنها المحاضرة وشاشة الزيارة.
export type AiFeature = 'smart-ask' | 'roleplay-chat' | 'roleplay-eval' | 'lecture-ask' | 'item-analysis' | 'file-analysis' | 'install-help';
const REASONS = [
  ['offensive', 'مسيء أو غير لائق'],
  ['harmful', 'خطر أو مضلل طبياً'],
  ['wrong', 'معلومة أو أرقام غير صحيحة'],
  ['privacy', 'يكشف معلومات خاصة'],
  ['other', 'سبب آخر'],
] as const;

interface Props { feature: AiFeature; content: string; question?: string; refId?: number; className?: string }

export default function ReportAiButton({ feature, content, question, refId, className = 'air-open' }: Props) {
  const { token } = useAuth();
  const ref = useRef<HTMLDialogElement>(null);
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState('');
  const [note, setNote] = useState('');
  const [state, setState] = useState<'idle' | 'busy' | 'done'>('idle');
  const [error, setError] = useState('');
  useEffect(() => { if (open && !ref.current?.open) ref.current?.showModal(); }, [open]);
  useEffect(() => { setState('idle'); setReason(''); setNote(''); }, [content]); // رد جديد = بلاغ جديد
  usePopupBack(open, () => setOpen(false));

  const send = async () => {
    setState('busy'); setError('');
    try {
      const r = await fetch('/api/ai-reports', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
        body: JSON.stringify({ feature, reason, note, refId, question: question?.slice(0, 1000), content: content.slice(0, 8000) }),
      });
      if (!r.ok) throw new Error((await r.json().catch(() => null))?.error);
      setState('done');
    } catch (e: any) {
      setState('idle');
      setError(e instanceof TypeError || !e?.message ? 'لم يُرسل البلاغ. تأكد من الإنترنت وجرّب مرة أخرى.' : e.message);
    }
  };

  return (
    <>
      <button type="button" className={className} disabled={state === 'done'} onClick={() => { setError(''); setOpen(true); }}>
        <Flag size={13} aria-hidden="true" /> {state === 'done' ? 'تم الإبلاغ' : 'إبلاغ عن الرد'}
      </button>
      {open && (
        <dialog ref={ref} className="air" dir="rtl" aria-label="إبلاغ عن رد الذكاء الاصطناعي" onClose={() => setOpen(false)}
          onKeyDown={e => e.stopPropagation()} onPointerDown={e => e.stopPropagation()}
          onClick={e => { e.stopPropagation(); if (e.target === ref.current) setOpen(false); }}>
          {state === 'done' ? (
            <div className="air-body">
              <h3>وصل بلاغك</h3>
              <p>ستراجع إدارة التطبيق هذا الرد.</p>
              <div className="air-foot"><button type="button" className="air-main" autoFocus onClick={() => setOpen(false)}>إغلاق</button></div>
            </div>
          ) : (
            <form className="air-body" onSubmit={e => { e.preventDefault(); void send(); }}>
              <h3>ما المشكلة في هذا الرد؟</h3>
              <fieldset disabled={state === 'busy'}>
                {REASONS.map(([id, label]) => (
                  <label key={id}><input type="radio" name="reason" required checked={reason === id} onChange={() => setReason(id)} /> {label}</label>
                ))}
              </fieldset>
              <label className="air-note">تفاصيل (اختياري)
                <textarea rows={2} maxLength={500} value={note} disabled={state === 'busy'} onChange={e => setNote(e.target.value)} />
              </label>
              <p>يصل نص الرد مع بلاغك إلى إدارة التطبيق.</p>
              {error && <p role="alert" className="air-err">{error}</p>}
              <div className="air-foot">
                <button type="submit" className="air-main" disabled={state === 'busy' || !reason}>{state === 'busy' ? 'جارٍ الإرسال…' : 'إرسال البلاغ'}</button>
                <button type="button" onClick={() => setOpen(false)}>إلغاء</button>
              </div>
            </form>
          )}
        </dialog>
      )}
    </>
  );
}
