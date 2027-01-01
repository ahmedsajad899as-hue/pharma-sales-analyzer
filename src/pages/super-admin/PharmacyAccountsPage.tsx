import { useCallback, useEffect, useState } from 'react';
import { useSuperAdmin } from '../../context/SuperAdminContext';
import { fmtDate, request } from '../../pharmacy/api';
import { UI } from './OfficesPage';
import { ghost, solid, TAG, inputSm, Toggle } from './saKit';

// «حسابات الصيدليات» — تُنشأ ذاتياً من /pharmacy. هنا الإيقاف وكلمة مرور جديدة فقط؛ الفواتير لا تُعرض.
interface Row { id: number; code: string; name: string; ownerName: string | null; phone: string; province: string | null; area: string | null; isActive: boolean; lastSeenAt: string | null; createdAt: string; invoices: number; links: number }
interface Data { signupOpen: boolean; today: number; dailyTotal: number; dailyPerAccount: number; accounts: Row[] }
const BASE = '/api/sa/pharmacy-accounts';

export default function PharmacyAccountsPage() {
  const { token } = useSuperAdmin();
  const H = useCallback(() => ({ Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }), [token]);
  const [data, setData] = useState<Data | null>(null);
  const [error, setError] = useState('');
  const [q, setQ] = useState('');
  const [pw, setPw] = useState<{ id: number; value: string } | null>(null);
  const load = useCallback(() => request<Data>(BASE, { headers: H() }).then(setData).catch(e => setError(e.message)), [H]);
  useEffect(() => { load(); }, [load]);
  const put = async (path: string, body: unknown) => {
    setError('');
    try { await request(`${BASE}${path}`, { method: 'PUT', headers: H(), body: JSON.stringify(body) }); setPw(null); await load(); } catch (e: any) { setError(e.message); }
  };
  const term = q.trim().toLowerCase();
  const rows = data?.accounts.filter(a => !term || [a.name, a.ownerName, a.phone, a.code, a.province, a.area].some(v => v?.toLowerCase().includes(term))) ?? [];
  return (
    <div style={{ direction: 'rtl', fontSize: 13, color: UI.ink }}>
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 12, alignItems: 'center', marginBottom: 12 }}>
        <h2 style={{ margin: 0, fontSize: 17 }}>حسابات الصيدليات {data && `(${data.accounts.length})`}</h2>
        {data && <Toggle on={data.signupOpen} label="التسجيل مفتوح" onToggle={() => put('/signup', { open: !data.signupOpen })} />}
        {data && <span style={{ color: UI.muted }}>صور آخر 24 ساعة: {data.today} من {data.dailyTotal} (حد الصيدلية {data.dailyPerAccount})</span>}
        <label style={{ marginInlineStart: 'auto' }}>بحث <input style={inputSm} value={q} onChange={e => setQ(e.target.value)} /></label>
      </div>
      {error && <p role="alert" style={{ color: '#b91c1c' }}>{error}</p>}
      {data && !rows.length && <p style={{ color: UI.muted, padding: 20, textAlign: 'center' }}>{term ? 'لا نتائج.' : 'لم تسجّل أي صيدلية بعد. رابط التسجيل: '}{!term && <bdi>{location.origin}/pharmacy</bdi>}</p>}
      {rows.map(a => (
        <div key={a.id} style={{ display: 'flex', flexWrap: 'wrap', gap: '6px 14px', alignItems: 'center', padding: '10px 4px', borderTop: `1px solid ${UI.line}` }}>
          <div style={{ flex: '1 1 220px', minWidth: 0 }}>
            <b>{a.name}</b> {!a.isActive && <span style={TAG.bad}>موقوف</span>}
            <div style={{ color: UI.muted, lineHeight: 1.7 }}>{[a.ownerName, a.province, a.area].filter(Boolean).join('، ')} <bdi>{a.phone}</bdi></div>
          </div>
          <div style={{ flex: '1 1 220px', color: UI.muted, lineHeight: 1.7 }}>الفواتير {a.invoices}، المندوبون {a.links}، الرقم {a.code}<br />سجّل {fmtDate(a.createdAt)}، آخر دخول {fmtDate(a.lastSeenAt)}</div>
          {pw?.id === a.id ? (
            <form style={{ display: 'flex', gap: 6, alignItems: 'center' }} onSubmit={e => { e.preventDefault(); put(`/${a.id}`, { password: pw.value }); }}>
              <label>كلمة جديدة <input autoFocus required minLength={6} maxLength={72} style={inputSm} value={pw.value} onChange={e => setPw({ id: a.id, value: e.target.value })} /></label>
              <button type="submit" style={solid()}>حفظ</button><button type="button" style={ghost()} onClick={() => setPw(null)}>إلغاء</button>
            </form>
          ) : <button type="button" style={ghost()} onClick={() => setPw({ id: a.id, value: '' })}>كلمة مرور جديدة</button>}
          <button type="button" style={ghost(a.isActive ? '#b91c1c' : '#15803d')} onClick={() => put(`/${a.id}`, { isActive: !a.isActive })}>{a.isActive ? 'إيقاف' : 'تفعيل'}</button>
        </div>
      ))}
    </div>
  );
}
