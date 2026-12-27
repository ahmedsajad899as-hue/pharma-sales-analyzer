// ════════════════════════════════════════════════════════════════════════════
// ProvinceCheckPanel — تبويب «محافظة مختلفة» في نافذة «الطلبيات المكررة»: طلبية نزلت في كروب
// محافظة وحُفظت على محافظة أو مندوب غيرها. المراجِع يصححها أو يؤكد أنها صحيحة؛ لا تغيير تلقائي.
// الخادم: server/modules/orders/province-check.js
// ════════════════════════════════════════════════════════════════════════════

import { useState, type CSSProperties } from 'react';

type PLine = { saleId: number; item: string; quantity: number; area: string; areaProvince: string; rep: string; areaWrong: boolean; repWrong: boolean; suggestedRep: string; repOptions: string[] };
type POrder = { orderId: number; group: string; sender: string; text: string; province: string; date: string; pharmacy: string; lines: PLine[] };
export type ProvinceCheck = { orders: POrder[]; checked: number; unknown: number };

export async function fetchProvinceCheck(fileId: number, token: string | null, month: string): Promise<ProvinceCheck> {
  const res = await fetch(`/api/files/${fileId}/province-check?month=${encodeURIComponent(month)}`, { headers: { Authorization: `Bearer ${token}` } });
  const j = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(j.error || 'تعذّر فحص محافظات الطلبيات');
  return j.data;
}

const LINE = '1px solid #e2e8f0', DIFF = '#faf6ea';
const BTN: CSSProperties = { borderRadius: 6, padding: '6px 14px', fontSize: 12.5, fontWeight: 700, cursor: 'pointer', border: '1px solid #cbd5e1', background: '#fff', color: '#1e293b' };
const cell: CSSProperties = { padding: '7px 8px', borderTop: LINE, textAlign: 'right', overflowWrap: 'anywhere', verticalAlign: 'top' };
const note: CSSProperties = { color: '#64748b', fontSize: 12.5, padding: 20, textAlign: 'center', lineHeight: 1.8 };

export default function ProvinceCheckPanel({ fileId, token, data, error, onReload, onDone }: {
  fileId: number; token: string | null; data: ProvinceCheck | null; error: string;
  onReload: () => void; onDone: (orderId: number, msg: string, saleIds: number[]) => void;
}) {
  const [reps, setReps] = useState<Record<number, string>>({});
  const [busy, setBusy] = useState<number | null>(null);
  const [fail, setFail] = useState<{ id: number; msg: string } | null>(null);
  if (error) return <div style={note}>{error}<br /><button style={BTN} onClick={onReload}>إعادة المحاولة</button></div>;
  if (!data) return <div style={note}>جاري مقارنة الطلبيات بمحافظات كروباتها…</div>;

  const repOf = (l: PLine) => reps[l.saleId] ?? l.suggestedRep;
  const act = async (o: POrder, action: 'fix' | 'ok') => {
    setBusy(o.orderId); setFail(null);
    try {
      const res = await fetch(`/api/files/${fileId}/province-check/resolve`, {
        method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ action, lines: o.lines.map(l => ({ saleId: l.saleId, rep: repOf(l) })) }),
      });
      const j = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(j.error || 'تعذّر الحفظ');
      window.dispatchEvent(new CustomEvent('report-data-changed'));
      onDone(o.orderId, action === 'fix' ? `✓ نُقلت طلبية ${o.pharmacy} إلى ${o.province}` : '✓ حُفظ أنها صحيحة، ولن تظهر هنا مرة أخرى', o.lines.map(l => l.saleId));
    } catch (e: any) { setFail({ id: o.orderId, msg: e.message }); }
    finally { setBusy(null); }
  };

  return (
    <>
      <p style={{ margin: '0 0 10px', fontSize: 12, color: '#64748b', lineHeight: 1.8 }}>
        طلبيات نزلت في كروب محافظة، وحُفظت على محافظة أو مندوب غيرها. فُحصت {data.checked} طلبية{data.unknown > 0 ? `، و${data.unknown} لم يُعرف كروبها فلم تُفحص` : ''}.
      </p>
      {data.orders.length === 0 && <div style={{ ...note, color: 'var(--c-success)', fontWeight: 700 }}>✓ لا توجد طلبيات مختلفة عن محافظة كروبها في هذا الشهر.</div>}
      {data.orders.map((o, i) => {
        const ready = o.lines.every(l => repOf(l));
        return (
          <section key={o.orderId} aria-label={`${i + 1} — ${o.pharmacy}`} style={{ background: '#fff', border: '1px solid #cbd5e1', borderRadius: 8, overflow: 'hidden', marginBottom: 18, opacity: busy === o.orderId ? 0.55 : 1 }}>
            <header style={{ padding: '9px 12px', color: '#1e293b' }}>
              <span style={{ color: '#64748b', fontWeight: 700, fontSize: 13 }}>{i + 1}. </span><b style={{ fontSize: 14.5 }}>{o.pharmacy || 'صيدلية غير مذكورة'}</b>
              <span style={{ color: '#64748b', fontSize: 12 }}> · {o.date}</span>
              <div style={{ fontSize: 12.5, marginTop: 4 }}>الكروب: <b>{o.group}</b> ({o.province}){o.sender ? ` · المرسل: ${o.sender}` : ''}</div>
              {o.text && <details style={{ fontSize: 12, color: '#475569', marginTop: 4 }}><summary style={{ cursor: 'pointer' }}>نص الرسالة</summary><div style={{ whiteSpace: 'pre-wrap', padding: '6px 0' }}>{o.text}</div></details>}
            </header>
            <table style={{ width: '100%', borderCollapse: 'collapse', tableLayout: 'fixed', fontSize: 12.5 }}>
              <thead><tr style={{ background: '#f8fafc', color: '#64748b' }}>{['الايتم', 'محفوظة الآن', 'التصحيح'].map(h => <th key={h} scope="col" style={{ ...cell, fontWeight: 700 }}>{h}</th>)}</tr></thead>
              <tbody>{o.lines.map(l => (
                <tr key={l.saleId}>
                  <td style={cell}><b>{l.item}</b><div style={{ color: '#64748b' }}>الكمية {Number(l.quantity).toLocaleString('en-US')}</div></td>
                  <td style={cell}>
                    <div><span style={l.areaWrong ? { background: DIFF, padding: '1px 5px' } : undefined}>{l.area || 'بلا منطقة'}{l.areaProvince && l.areaProvince !== l.area ? ` — ${l.areaProvince}` : ''}</span></div>
                    <div style={{ marginTop: 3 }}><span style={l.repWrong ? { background: DIFF, padding: '1px 5px' } : undefined}>{l.rep || 'بلا مندوب'}</span></div>
                  </td>
                  <td style={cell}>
                    <div>{o.province}</div>
                    <select aria-label={`مندوب ${l.item}`} disabled={busy != null} value={repOf(l)} onChange={e => setReps(m => ({ ...m, [l.saleId]: e.target.value }))}
                      style={{ marginTop: 3, width: '100%', maxWidth: 230, border: '1px solid #cbd5e1', borderRadius: 6, padding: '4px 6px', fontSize: 12.5 }}>
                      <option value="">اختر المندوب</option>
                      {[...new Set([l.suggestedRep, ...l.repOptions].filter(Boolean))].map(n => <option key={n} value={n}>{n}</option>)}
                    </select>
                  </td>
                </tr>))}
              </tbody>
            </table>
            {fail?.id === o.orderId && <div role="alert" style={{ color: 'var(--c-danger)', background: 'var(--c-danger-bg)', padding: '7px 10px', fontSize: 12.5 }}>{fail.msg}</div>}
            <div style={{ borderTop: LINE, background: '#f8fafc', padding: 8, display: 'flex', gap: 8, justifyContent: 'center', flexWrap: 'wrap' }}>
              <button disabled={busy != null || !ready} onClick={() => act(o, 'fix')} style={{ ...BTN, background: '#334155', borderColor: '#334155', color: '#fff', opacity: busy != null || !ready ? 0.5 : 1 }}>صحّحها إلى {o.province}</button>
              <button disabled={busy != null} onClick={() => act(o, 'ok')} style={BTN}>صحيحة كما هي</button>
            </div>
          </section>
        );
      })}
    </>
  );
}
