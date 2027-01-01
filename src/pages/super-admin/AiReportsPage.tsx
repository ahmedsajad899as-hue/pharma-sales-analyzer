import { useCallback, useEffect, useState } from 'react';
import { useSuperAdmin } from '../../context/SuperAdminContext';
import { fmtDate, request } from '../../pharmacy/api';
import { UI } from './OfficesPage';
import { ghost, solid, TAG, Empty, Seg } from './saKit';

// «بلاغات ردود الذكاء» — ما أرسله المستخدمون من زر «إبلاغ عن الرد». الجديد أولاً حتى يُراجَع.
interface Row { id: number; userName: string | null; feature: string; refId: number | null; reason: string; question: string | null; content: string; note: string | null; createdAt: string; resolvedAt: string | null }
const BASE = '/api/sa/ai-reports';
const FEATURE: Record<string, string> = {
  'smart-ask': 'اسأل بياناتك', 'roleplay-chat': 'محاكاة الزيارة: كلام الطبيب', 'roleplay-eval': 'محاكاة الزيارة: التقييم', 'lecture-ask': 'المحاضرات: جواب المدرّب',
  'item-analysis': 'تحليل الايتم', 'file-analysis': 'تحليل ملف المبيعات', 'install-help': 'مساعد التثبيت',
};
const REASON: Record<string, string> = { offensive: 'مسيء أو غير لائق', harmful: 'خطر أو مضلل طبياً', wrong: 'معلومة أو أرقام غير صحيحة', privacy: 'يكشف معلومات خاصة', other: 'سبب آخر' };

export default function AiReportsPage() {
  const { token } = useSuperAdmin();
  const [done, setDone] = useState<'0' | '1'>('0');
  const [data, setData] = useState<{ openCount: number; rows: Row[] } | null>(null);
  const [error, setError] = useState('');
  const load = useCallback(() => request<{ openCount: number; rows: Row[] }>(`${BASE}?done=${done}`, { headers: { Authorization: `Bearer ${token}` } })
    .then(d => { setData(d); setError(''); }).catch(e => setError(e.message)), [token, done]);
  useEffect(() => { setData(null); void load(); }, [load]);
  const mark = async (r: Row) => {
    try {
      await request(`${BASE}/${r.id}`, { method: 'PUT', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ resolved: !r.resolvedAt }) });
      await load();
    } catch (e: any) { setError(e.message); }
  };
  return (
    <div style={{ direction: 'rtl', fontSize: 13, color: UI.ink }}>
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 12, alignItems: 'center', marginBottom: 12 }}>
        <h2 style={{ margin: 0, fontSize: 17 }}>بلاغات ردود الذكاء</h2>
        <Seg value={done} onChange={setDone} options={[['0', `بانتظار المراجعة${data ? ` (${data.openCount})` : ''}`], ['1', 'تمت مراجعتها']]} />
      </div>
      {error && <p role="alert" style={{ color: '#b91c1c' }}>{error}</p>}
      {data && !data.rows.length && <Empty text={done === '1' ? 'لم تُراجَع أي بلاغات بعد.' : 'لا بلاغات بانتظار المراجعة.'} />}
      {data?.rows.map(r => (
        <article key={r.id} style={{ padding: '12px 4px', borderTop: `1px solid ${UI.line}`, lineHeight: 1.7 }}>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: '4px 12px', alignItems: 'center' }}>
            <span style={TAG.bad}>{REASON[r.reason] ?? r.reason}</span>
            <b>{FEATURE[r.feature] ?? r.feature}</b>
            <span style={{ color: UI.muted }}>{r.userName ?? 'قبل تسجيل الدخول'}، {fmtDate(r.createdAt)}</span>
            <button type="button" style={{ ...(r.resolvedAt ? ghost() : solid()), marginInlineStart: 'auto' }} onClick={() => mark(r)}>{r.resolvedAt ? 'إعادة للمراجعة' : 'تمت المراجعة'}</button>
          </div>
          {r.note && <p style={{ margin: '6px 0 0' }}><b>قال المستخدم:</b> {r.note}</p>}
          {r.question && <p style={{ margin: '6px 0 0', color: UI.muted }}><b>السؤال:</b> {r.question}</p>}
          <pre style={{ margin: '6px 0 0', padding: 10, maxHeight: 220, overflow: 'auto', whiteSpace: 'pre-wrap', overflowWrap: 'anywhere', font: 'inherit', background: UI.bg, borderRadius: 8 }}>{r.content}</pre>
        </article>
      ))}
    </div>
  );
}
