/**
 * نافذة تفاصيل «الرصيد المتبقي» بصفحة ستوك المذاخر — تُفتح بالضغط على خانة رقم
 * حين يكون زر «الرصيد المتبقي» مفعّلاً. خانة مذخر واحد = صف واحد؛ خانة مجموع
 * منطقة = صف لكل مذخر فيها. الضغط على صف يعرض سجل حركاته من دفتر رصيد المذاخر.
 */
import { useState, useEffect } from 'react';
import { Icon } from '../config/icons';
import { getAuthToken } from '../lib/authStorage';

const API = import.meta.env.VITE_API_URL || '';

/** خانة واحدة من /api/stock-ledger/file-remaining */
export interface RemainingCell {
  r: number; o: number; i: number; s: number;   // المتبقي / الافتتاحي / التعزيز / المبيع
  w: number; k: string; wn: string; rg: string; // warehouseId / itemKey / اسم المذخر / المنطقة
}

/** عمود المذخر والايتم كما كُتبا في ملف الستوك (للافتتاحي) */
interface MoveOrigin { warehouse: string; region: string; itemName: string }

interface Movement {
  id: number; qty: number; direction: 'baseline' | 'in' | 'out'; movementDate: string;
  batch: { id: number; name: string; kind: string }; rawRow?: string | null; origin?: MoveOrigin; rep?: string;
}

const KIND: Record<Movement['direction'], { label: string; badge: string }> = {
  baseline: { label: 'افتتاحي', badge: 'badge--blue' },
  in:       { label: 'تعزيز',   badge: 'badge--green' },
  out:      { label: 'مبيع',    badge: 'badge--red' },
};

const fmt = (n: number) => Number(n).toLocaleString('en');
const fmtDate = (v: string) => { const d = new Date(v); return isNaN(+d) ? '—' : `${d.getDate()}/${d.getMonth() + 1}/${d.getFullYear()}`; };

const parseRaw = (m: { rawRow?: string | null }) => { try { return m.rawRow ? JSON.parse(m.rawRow) : null; } catch { return null; } };

/** مصدر حركة مختصر: الصيدلية · المنطقة · ميركاتو/لكوديشن/المكتب — بلا رقم فاتورة ولا اسم ملف */
export function movementSourceShort(m: { rawRow?: string | null; batch?: { name: string } | null; origin?: MoveOrigin }): string {
  const r = parseRaw(m);
  if (m.origin) return `${m.batch?.name ?? ''} · عمود «${m.origin.warehouse}» · ${m.origin.itemName}`;
  if (!r?.auto) return m.batch?.name ?? '';
  const file = String(r.file ?? '');
  const src = r.src === 'condition' || /لكوديشن|كوديشن/.test(file) ? 'لكوديشن'
    : r.src === 'office' ? 'المكتب'
    : 'ميركاتو';
  return [r.ret ? 'إرجاع' : '', r.pharmacy || '', r.area || '', src].filter(Boolean).join(' · ');
}

/** اسم المندوب صاحب الطلبية — سطر صغير خفيف تحت المصدر */
export function MovementRep({ m }: { m: { rep?: string } }) {
  if (!m.rep) return null;
  return <div style={{ fontSize: 10.5, color: 'var(--c-text-muted)', fontWeight: 500, marginTop: 2 }}>المندوب: {m.rep}</div>;
}

/** الكمية «10+1» حين يوجد بونص */
export function movementQtyLabel(m: { qty: number; rawRow?: string | null }): string {
  const r = parseRaw(m);
  if (r?.auto && typeof r.q === 'number' && r.b > 0) return `${fmt(r.q)}+${fmt(r.b)}`;
  return fmt(m.qty);
}

export default function StockRemainingModal({ itemName, title, cells, onClose }: {
  itemName: string; title: string; cells: RemainingCell[]; onClose: () => void;
}) {
  const [sel, setSel] = useState<RemainingCell | null>(cells.length === 1 ? cells[0] : null);
  const [moves, setMoves] = useState<Movement[] | null>(null);

  useEffect(() => {
    if (!sel) { setMoves(null); return; }
    let dead = false;
    setMoves(null);
    const token = getAuthToken();
    fetch(`${API}/api/stock-ledger/warehouse/${sel.w}/history?itemKey=${encodeURIComponent(sel.k)}`,
      { headers: token ? { Authorization: `Bearer ${token}` } : {} })
      .then(r => r.json())
      .then(j => { if (!dead) setMoves(j.success ? j.data : []); })
      .catch(() => { if (!dead) setMoves([]); });
    return () => { dead = true; };
  }, [sel]);

  const sum = cells.reduce((a, c) => ({ o: a.o + c.o, i: a.i + c.i, s: a.s + c.s, r: a.r + c.r }), { o: 0, i: 0, s: 0, r: 0 });
  const kpi = (label: string, v: number, color?: string) => (
    <div style={{ flex: 1, minWidth: 90, padding: '10px 12px', borderRadius: 10, background: 'var(--c-bg)', border: '1px solid var(--c-border-light)', textAlign: 'center' }}>
      <div style={{ fontSize: 11, color: 'var(--c-text-muted)', fontWeight: 600 }}>{label}</div>
      <div style={{ fontSize: 18, fontWeight: 800, color: color ?? 'var(--c-text-primary)' }}>{fmt(v)}</div>
    </div>
  );
  const th: React.CSSProperties = { padding: '8px 10px', fontSize: 11, fontWeight: 700, background: 'var(--c-bg)', textAlign: 'center', whiteSpace: 'nowrap', position: 'sticky', top: 0 };
  const td: React.CSSProperties = { padding: '7px 10px', fontSize: 12, textAlign: 'center', whiteSpace: 'nowrap', borderTop: '1px solid var(--c-border-light)' };

  return (
    <div className="modal-overlay" onClick={onClose}>
      <div className="modal" style={{ maxWidth: 680, direction: 'rtl' }} onClick={e => e.stopPropagation()}>
        <div className="modal-header">
          <div>
            <div style={{ fontWeight: 800 }}>{itemName}</div>
            <div style={{ fontSize: 12, color: 'var(--c-text-muted)' }}>{title}</div>
          </div>
          <button className="btn-icon btn-icon--red" onClick={onClose}><Icon name="close" size={16} /></button>
        </div>
        <div className="modal-body">
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginBottom: 12 }}>
            {kpi('الافتتاحي', sum.o)}
            {kpi('التعزيز ↑', sum.i, 'var(--c-success)')}
            {kpi('المبيع ↓', sum.s, 'var(--c-danger)')}
            {kpi('المتبقي', sum.r, sum.r <= 0 ? 'var(--c-danger)' : 'var(--c-accent)')}
          </div>

          {cells.length > 1 && (
            <div style={{ border: '1px solid var(--c-border)', borderRadius: 10, overflow: 'auto', maxHeight: 240, marginBottom: 12 }}>
              <table style={{ width: '100%', borderCollapse: 'collapse' }}>
                <thead><tr>
                  <th style={{ ...th, textAlign: 'right' }}>المذخر</th>
                  <th style={th}>الافتتاحي</th><th style={th}>التعزيز</th><th style={th}>المبيع</th><th style={th}>المتبقي</th>
                </tr></thead>
                <tbody>
                  {cells.map(c => (
                    <tr key={`${c.w}|${c.k}`} onClick={() => setSel(c)} title="عرض سجل الحركات"
                      style={{ cursor: 'pointer', background: sel === c ? 'var(--c-accent-light)' : undefined }}>
                      <td style={{ ...td, textAlign: 'right', fontWeight: 700 }}>{c.wn}</td>
                      <td style={td}>{fmt(c.o)}</td>
                      <td style={{ ...td, color: 'var(--c-success)' }}>{fmt(c.i)}</td>
                      <td style={{ ...td, color: 'var(--c-danger)' }}>{fmt(c.s)}</td>
                      <td style={{ ...td, fontWeight: 800, color: c.r <= 0 ? 'var(--c-danger)' : 'var(--c-text-primary)' }}>{fmt(c.r)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}

          {sel ? (
            <>
              {cells.length > 1 && <div style={{ fontSize: 12, fontWeight: 700, marginBottom: 6 }}>حركات {sel.wn}</div>}
              <div style={{ border: '1px solid var(--c-border)', borderRadius: 10, overflow: 'auto', maxHeight: 300 }}>
                <table style={{ width: '100%', borderCollapse: 'collapse' }}>
                  <thead><tr><th style={th}>التاريخ</th><th style={th}>النوع</th><th style={th}>الكمية</th><th style={{ ...th, textAlign: 'right' }}>المصدر</th></tr></thead>
                  <tbody>
                    {moves === null
                      ? <tr><td colSpan={4} style={{ ...td, color: 'var(--c-text-muted)' }}>جاري التحميل…</td></tr>
                      : !moves.length
                        ? <tr><td colSpan={4} style={{ ...td, color: 'var(--c-text-muted)' }}>لا حركات</td></tr>
                        : moves.map(m => (
                          <tr key={m.id}>
                            <td style={{ ...td, color: 'var(--c-text-muted)' }}>{fmtDate(m.movementDate)}</td>
                            <td style={td}><span className={`badge ${KIND[m.direction]?.badge ?? ''}`}>{KIND[m.direction]?.label ?? m.direction}</span></td>
                            <td style={{ ...td, fontWeight: 700 }}>{movementQtyLabel(m)}</td>
                            <td style={{ ...td, textAlign: 'right', whiteSpace: 'normal', color: 'var(--c-text-secondary)' }}>{movementSourceShort(m)}<MovementRep m={m} /></td>
                          </tr>
                        ))}
                  </tbody>
                </table>
              </div>
            </>
          ) : (
            <div style={{ fontSize: 12, color: 'var(--c-text-muted)', textAlign: 'center' }}>اضغط مذخراً لعرض سجل حركاته</div>
          )}
        </div>
      </div>
    </div>
  );
}
