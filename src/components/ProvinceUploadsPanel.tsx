import { useEffect, useState, type CSSProperties } from 'react';

/**
 * «المرفوعات السابقة» في نافذة لكوديشن المحافظات (2026-12-14): كل رفعة حُفظت من سحب
 * دوفايد أو من ملف مسوقين، مع زر مسح لكل رفعة و«مسح الكل». يمسح صفوف مسوقي المحافظات
 * فقط — طلبيات البوت والفواتير اليدوية في نفس الملف لا تُمسّ (provinceConditionPurge.js).
 */
type Batch = { batchId: number | null; fileId: number; name: string; uploadedAt: string | null; uploadedBy: string | null; rows: number; orders: number; total: number; from: string | null; to: string | null };
type Data = { rows: number; orders: number; batches: Batch[] };

const fmt = (n: number) => Math.round(n).toLocaleString('en-US');
const day = (s: string | null) => (s ? new Date(s).toLocaleString('en-GB', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' }) : '—');

export default function ProvinceUploadsPanel({ token, onChanged }: { token: string; onChanged?: (msg: string) => void }) {
  const authH = { Authorization: `Bearer ${token}` };
  const [data, setData] = useState<Data | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState('');
  const [msg, setMsg] = useState('');

  const load = async () => {
    setError('');
    try {
      const r = await fetch('/api/sales/province-condition-uploads', { headers: authH });
      const j = await r.json();
      if (!r.ok) throw new Error(j.error || 'تعذّر التحميل');
      setData(j.data);
    } catch (e: any) { setError(e.message || 'تعذّر التحميل'); }
  };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => { load(); }, []);

  const purge = async (body: { all?: boolean; batchIds?: (number | null)[] }, label: string, rows: number) => {
    if (!window.confirm(`سيتم مسح ${fmt(rows)} صف من ${label} نهائياً من ملف اللكوديشن.\nلا يمكن التراجع. قرارات «الطلبيات المكررة» تُحفظ وتعود عند إعادة رفع الطلبيات نفسها. متأكد؟`)) return;
    if (body.all && !window.confirm('تأكيد أخير: مسح كل مبيعات مسوقي المحافظات المرفوعة؟')) return;
    setBusy(body.all ? 'all' : String(body.batchIds?.[0] ?? 'null')); setError(''); setMsg('');
    try {
      const r = await fetch('/api/sales/province-condition-uploads/delete', {
        method: 'POST', headers: { ...authH, 'Content-Type': 'application/json' }, body: JSON.stringify(body),
      });
      const j = await r.json();
      if (!r.ok) throw new Error(j.error || 'تعذّر المسح');
      const m = `🗑️ مُسح ${fmt(j.data.deleted)} صف`;
      setMsg(m); onChanged?.(m);
      window.dispatchEvent(new CustomEvent('report-data-changed'));
      window.dispatchEvent(new CustomEvent('sales-files-changed'));
      await load();
    } catch (e: any) { setError(e.message || 'تعذّر المسح'); }
    finally { setBusy(null); }
  };

  const th: CSSProperties = { padding: '6px 8px', fontSize: 12, color: '#475569', textAlign: 'right', background: '#f8fafc', borderBottom: '1px solid #e2e8f0', whiteSpace: 'nowrap' };
  const td: CSSProperties = { padding: '6px 8px', fontSize: 12.5, borderBottom: '1px solid #f1f5f9', whiteSpace: 'nowrap' };

  return (
    <div style={{ border: '1px solid #fecaca', background: '#fff', borderRadius: 12, padding: 12, margin: '0 0 12px' }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap', marginBottom: 8 }}>
        <b style={{ fontSize: 14, color: '#991b1b' }}>🗂️ مبيعات مسوقي المحافظات المرفوعة (دوفايد + ملفات)</b>
        {data && <span style={{ fontSize: 12.5, color: '#475569' }}>{fmt(data.orders)} طلبية · {fmt(data.rows)} صف · {data.batches.length} رفعة</span>}
        <span style={{ flex: 1 }} />
        {data && data.rows > 0 && (
          <button disabled={!!busy} onClick={() => purge({ all: true }, 'كل الرفعات', data.rows)}
            style={{ border: 'none', borderRadius: 8, padding: '7px 12px', fontSize: 13, fontWeight: 800, color: '#fff', background: busy ? '#94a3b8' : '#dc2626', cursor: busy ? 'wait' : 'pointer' }}>
            {busy === 'all' ? '⏳ جارِ المسح…' : '🗑️ مسح الكل'}
          </button>
        )}
      </div>
      <div style={{ fontSize: 11.5, color: '#64748b', marginBottom: 8 }}>يُمسح هنا ما رُفع من نافذة لكوديشن المحافظات فقط — طلبيات البوت والفواتير اليدوية لا تُمسّ.</div>
      {error && <div style={{ color: '#b91c1c', fontSize: 12.5, marginBottom: 6 }}>⚠️ {error}</div>}
      {msg && <div style={{ color: '#166534', fontSize: 12.5, fontWeight: 700, marginBottom: 6 }}>{msg}</div>}
      {!data && !error && <div style={{ fontSize: 12.5, color: '#64748b' }}>⏳ جارِ التحميل…</div>}
      {data && data.batches.length === 0 && <div style={{ fontSize: 12.5, color: '#64748b' }}>لا توجد مبيعات مرفوعة لمسوقي المحافظات.</div>}
      {data && data.batches.length > 0 && (
        <div style={{ maxHeight: 260, overflow: 'auto' }}>
          <table style={{ width: '100%', borderCollapse: 'collapse' }}>
            <thead><tr>
              <th style={th}>الرفعة</th><th style={th}>وقت الحفظ</th><th style={th}>بواسطة</th><th style={th}>تواريخ المبيع</th>
              <th style={th}>طلبيات</th><th style={th}>صفوف</th><th style={th}>القيمة</th><th style={th}></th>
            </tr></thead>
            <tbody>
              {data.batches.map(b => {
                const key = String(b.batchId ?? 'null');
                return (
                  <tr key={`${b.fileId}-${key}`}>
                    <td style={{ ...td, whiteSpace: 'normal', maxWidth: 260 }}>{b.name}</td>
                    <td style={td}>{day(b.uploadedAt)}</td>
                    <td style={td}>{b.uploadedBy || '—'}</td>
                    <td style={td}>{b.from ? (b.from === b.to ? b.from : `${b.from} ← ${b.to}`) : '—'}</td>
                    <td style={td}>{fmt(b.orders)}</td>
                    <td style={td}>{fmt(b.rows)}</td>
                    <td style={td}>{fmt(b.total)}</td>
                    <td style={td}>
                      <button disabled={!!busy} onClick={() => purge({ batchIds: [b.batchId] }, `رفعة «${b.name}»`, b.rows)}
                        style={{ border: '1px solid #fca5a5', borderRadius: 7, padding: '4px 10px', fontSize: 12, fontWeight: 700, color: '#b91c1c', background: '#fff', cursor: busy ? 'wait' : 'pointer' }}>
                        {busy === key ? '⏳' : '🗑️ مسح'}
                      </button>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
