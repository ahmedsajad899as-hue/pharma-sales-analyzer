import { usePopupBack } from '../hooks/useBackHandler';

/**
 * موافقة المندوب على إرسال موقعه الدوري لمدرائه (شرط Google Play: إفصاح بارز وموافقة
 * صريحة قبل الجمع). القرار محفوظ بالحساب، والسيرفر يرفض أي نقطة بلا موافقة.
 * consent: null = لم يقرّر بعد (تظهر النافذة) · true/false = قراره، ويغيّره من الشريط.
 */
export default function LocationSharing({ consent, asking, sharing, busy, error, onDecide, onAsk, onCancel }: {
  consent: boolean | null; asking: boolean; sharing: boolean; busy: boolean; error: string;
  onDecide: (granted: boolean) => void; onAsk: () => void; onCancel: () => void;
}) {
  const open = asking || consent === null;
  usePopupBack(asking && consent !== null, onCancel);
  const btn: React.CSSProperties = { flex: 1, minHeight: 46, borderRadius: 10, fontSize: 15, fontWeight: 700, fontFamily: 'inherit', cursor: 'pointer' };
  return (
    <>
      {consent !== null && (
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap', fontSize: 12.5, marginBottom: 10, padding: '6px 12px', borderRadius: 10,
          background: sharing ? '#ecfdf5' : '#f8fafc', border: `1px solid ${sharing ? '#a7f3d0' : '#e2e8f0'}`, color: sharing ? '#065f46' : '#475569' }}>
          <span style={{ flex: 1 }}>
            {sharing ? '📍 موقعك يُرسل الآن لمدرائك' : consent ? '📍 إرسال الموقع بعد الكولات مفعّل' : '📍 إرسال الموقع متوقف'}
          </span>
          <button type="button" disabled={busy} onClick={() => (consent ? onDecide(false) : onAsk())}
            style={{ border: 'none', background: 'none', color: '#1d4ed8', fontWeight: 700, fontSize: 12.5, fontFamily: 'inherit', cursor: 'pointer', padding: '6px 4px' }}>
            {consent ? 'إيقاف' : 'تفعيل'}
          </button>
          {error && !open && <span role="alert" style={{ color: '#b91c1c', width: '100%' }}>{error}</span>}
        </div>
      )}
      {open && (
        <div style={{ position: 'fixed', inset: 0, zIndex: 10050, background: 'rgba(15,23,42,.6)', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 16 }}>
          <div role="dialog" aria-modal="true" aria-labelledby="loc-consent-title" dir="rtl"
            style={{ background: '#fff', color: '#0f172a', borderRadius: 16, padding: 20, width: '100%', maxWidth: 420, maxHeight: '90vh', overflowY: 'auto', lineHeight: 1.8 }}>
            <h3 id="loc-consent-title" style={{ margin: '0 0 8px', fontSize: 18 }}>📍 مشاركة موقعك مع مدرائك</h3>
            <p style={{ margin: '0 0 10px', fontSize: 14.5 }}>
              يجمع تطبيق Ordine <b>موقعك الدقيق</b> ويرسله لمدرائك ليعرضوا مسار عملك على الخريطة.
            </p>
            <ul style={{ margin: '0 0 12px', paddingInlineStart: 20, fontSize: 14 }}>
              <li>يبدأ بعد تسجيل كول، ويُرسل كل 10 دقائق تقريباً.</li>
              <li>يتوقف بعد 30 دقيقة من آخر كول، أو عند مغادرة صفحة الكولات أو إغلاق التطبيق.</li>
              <li>تُحذف نقاط الموقع تلقائياً بعد 90 يوماً.</li>
              <li>تظهر لك علامة في الصفحة وقت الإرسال، وتقدر توقفه بأي وقت.</li>
            </ul>
            <p style={{ margin: '0 0 14px', fontSize: 13.5, color: '#475569' }}>
              إذا لم توافق يبقى التطبيق يعمل كالمعتاد. الموقع الذي تسجّله بنفسك مع الزيارة لا يتأثر بهذا الاختيار.{' '}
              <a href="/privacy" target="_blank" rel="noopener">سياسة الخصوصية</a>
            </p>
            {error && <p role="alert" style={{ color: '#b91c1c', fontSize: 13.5, margin: '0 0 10px' }}>{error}</p>}
            <div style={{ display: 'flex', gap: 10 }}>
              <button type="button" disabled={busy} onClick={() => onDecide(true)} style={{ ...btn, border: '1px solid #1d4ed8', background: '#1d4ed8', color: '#fff' }}>أوافق</button>
              <button type="button" disabled={busy} onClick={() => onDecide(false)} style={{ ...btn, border: '1px solid #94a3b8', background: '#fff', color: '#0f172a' }}>لا أوافق</button>
            </div>
          </div>
        </div>
      )}
    </>
  );
}
