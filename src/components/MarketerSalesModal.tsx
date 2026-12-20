// ════════════════════════════════════════════════════════════════════════════
// MarketerSalesModal — «مسوقو المحافظات» ← الضغط على اسم المسوّق (طلب 2026-12-05).
// مثل نافذة العلمي: جدول ايتماته (الكمية والقيمة لكل ايتم) ثم زر «لكوديشن X» بسطوره.
// GET /api/scientific-reps/:id/marketer-lines — نفس صفوف رقمه في الجدول (ملف المسوقين +
// لكوديشن التطبيق + ترانزيت صيدلياته) في المحافظة المضغوطة، فالمجموع يطابقه. القيم بالدولار.
// ════════════════════════════════════════════════════════════════════════════

import type React from 'react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import FitToWidth from './FitToWidth';
import RepLiquidationLines, { type LiquidationLine } from './RepLiquidationLines';
import { useAuth } from '../context/AuthContext';
import { useIsMobile } from '../hooks/useIsMobile';

interface Props {
  token: string;
  repId: number;
  repName: string;
  province: string;
  /** fileIds + month/startDate/endDate كما في بقية طلبات الخريطة */
  params: URLSearchParams;
  fmtVal: (n: number) => string;
  currencyLabel: string;
  /** edited: عُدّلت سطور من «لكوديشن المسوق» — أرقام الجدول تُجلب من جديد */
  onClose: (edited?: boolean) => void;
  /** زر 🔗 ربط الاسم بملف المسوقين */
  onLink?: () => void;
}

const nf = (n: number) => Math.round(n).toLocaleString('en-US');

export default function MarketerSalesModal({ token, repId, repName, province, params, fmtVal, currencyLabel, onClose: closeModal, onLink }: Props) {
  const { user, hasFeature } = useAuth();
  const canEdit = hasFeature('province_condition_import') && user?.role !== 'scientific_rep';
  const edited = useRef(false);
  const onClose = () => closeModal(edited.current);
  const [rows, setRows] = useState<LiquidationLine[] | null>(null);
  const [err, setErr] = useState('');
  const [linesOpen, setLinesOpen] = useState(false);
  const isMobile = useIsMobile();

  useEffect(() => {
    const ac = new AbortController();
    setRows(null); setErr('');
    const p = new URLSearchParams(params);
    p.delete('teamManagerId');
    p.set('province', province);
    fetch(`/api/scientific-reps/${repId}/marketer-lines?${p}`, { headers: { Authorization: `Bearer ${token}` }, signal: ac.signal })
      .then(async r => { const j = await r.json().catch(() => ({})); if (!r.ok || j.success === false) throw new Error(j.message || j.error || 'تعذّر تحميل مبيعات المسوّق'); return j.data; })
      .then(d => setRows(d?.rows ?? []))
      .catch(e => { if (e.name !== 'AbortError') setErr(e.message); });
    return () => ac.abort();
  }, [repId, province, token, params]);

  // تعديل خانة (قد يشمل سطوراً كثيرة): نفس الأثر على السطور المعروضة بلا إعادة جلب
  const onEdited = useCallback((ids: number[], patch: Partial<LiquidationLine>) => {
    edited.current = true;
    const set = new Set(ids);
    setRows(rs => (rs ?? []).map(r => (r.saleId != null && set.has(r.saleId) ? { ...r, ...patch } : r))
      .filter(r => !patch.province || r.province === province));
  }, [province]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape' && !linesOpen) onClose(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  const items = useMemo(() => {
    const m = new Map<string, { item: string; company: string; qty: number; bonus: number; usd: number; pharmacies: Set<string> }>();
    for (const r of rows ?? []) {
      const k = r.itemId != null ? `i${r.itemId}` : `n${r.item}`;
      const c = m.get(k) ?? { item: r.item, company: r.company, qty: 0, bonus: 0, usd: 0, pharmacies: new Set<string>() };
      c.qty += r.quantity; c.bonus += r.bonus || 0; c.usd += r.usd;
      if (!c.company && r.company) c.company = r.company;
      if (r.pharmacy && r.quantity > 0) c.pharmacies.add(r.pharmacy);
      m.set(k, c);
    }
    return [...m.values()].sort((a, b) => b.usd - a.usd || a.item.localeCompare(b.item));
  }, [rows]);
  const total = useMemo(() => items.reduce((a, i) => ({ qty: a.qty + i.qty, bonus: a.bonus + i.bonus, usd: a.usd + i.usd }), { qty: 0, bonus: 0, usd: 0 }), [items]);
  const orders = useMemo(() => new Set((rows ?? []).map(r => r.invoice || `${r.date}|${r.pharmacy}`)).size, [rows]);

  const th: React.CSSProperties = { padding: '8px 10px', fontSize: 12, fontWeight: 800, color: '#334155', background: '#f1f5f9', borderBottom: '1px solid #cbd5e1', textAlign: 'right', whiteSpace: 'nowrap', position: 'sticky', top: 0, zIndex: 1 };
  const td: React.CSSProperties = { padding: isMobile ? '5px 6px' : '7px 10px', fontSize: 12.5, color: '#0f172a', borderBottom: '1px solid #eef2f7', whiteSpace: 'nowrap', ...(isMobile ? { fontWeight: 600 } : {}) };
  const num: React.CSSProperties = { ...td, textAlign: 'left', direction: 'ltr', fontVariantNumeric: 'tabular-nums' };
  const dash = <span style={{ color: '#cbd5e1' }}>—</span>;
  const ready = rows !== null && !err;

  return (
    <div dir="rtl" onClick={onClose} style={{ position: 'fixed', inset: 0, zIndex: 1000, background: 'rgba(15,23,42,.55)', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 12 }}>
      <div onClick={e => e.stopPropagation()} style={{ background: '#fff', borderRadius: 18, width: 'min(1100px, 100%)', height: '92vh', display: 'flex', flexDirection: 'column', boxShadow: '0 24px 60px rgba(15,23,42,.35)' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '14px 18px', borderBottom: '1px solid #e2e8f0', flexWrap: 'wrap' }}>
          <div>
            <div style={{ fontSize: 18, fontWeight: 900, color: '#0f172a' }}>{repName}</div>
            <div style={{ fontSize: 12, color: '#64748b' }}>{province} · ملف المسوقين + لكوديشن التطبيق + ترانزيت صيدلياته</div>
          </div>
          <span style={{ flex: 1 }} />
          {ready && (
            <span style={{ fontSize: 13, color: '#334155', fontWeight: 800 }}>
              {nf(orders)} طلبية · <bdi dir="ltr">{fmtVal(total.usd)} {currencyLabel}</bdi>
            </span>
          )}
          {onLink && (
            <button type="button" onClick={onLink} title={`ربط ${repName} باسمه في ملف المسوقين`}
              style={{ border: '1px solid #cbd5e1', background: '#fff', borderRadius: 999, padding: '7px 12px', fontSize: 12.5, fontWeight: 700, cursor: 'pointer', whiteSpace: 'nowrap' }}>
              🔗 ربط الاسم
            </button>
          )}
          <button type="button" disabled={!ready || !rows?.length} onClick={() => setLinesOpen(true)}
            title={`كل سطور لكوديشن ${repName} في ${province}: الصيدلية، التاريخ، الكمية، السعر…`}
            style={{ border: '1px solid #0f766e', background: ready && rows?.length ? '#0f766e' : '#f1f5f9', color: ready && rows?.length ? '#fff' : '#94a3b8', borderRadius: 999, padding: '7px 14px', fontSize: 13, fontWeight: 800, cursor: ready && rows?.length ? 'pointer' : 'default', whiteSpace: 'nowrap', opacity: 1 }}>
            🧾 لكوديشن {repName}
          </button>
          <button type="button" onClick={onClose} style={{ border: 'none', background: '#f1f5f9', borderRadius: 999, width: 32, height: 32, cursor: 'pointer', fontSize: 16 }} aria-label="إغلاق">✕</button>
        </div>
        {linesOpen && rows && (
          <RepLiquidationLines token={token} fileIds={[]} applyMonth={() => {}} fmtVal={fmtVal} currencyLabel={currencyLabel}
            repUserId={0} repName={repName} province={province} preloaded={rows} onEdited={canEdit ? onEdited : undefined}
            subtitle="ملف المسوقين + لكوديشن التطبيق + ترانزيت صيدلياته، بلا تكرار" onClose={() => setLinesOpen(false)} />
        )}

        <div style={{ flex: 1, overflow: 'auto', padding: '0 14px 14px' }}>
          {rows === null && !err && <div style={{ color: '#64748b', padding: 24, textAlign: 'center' }}>جاري التحميل…</div>}
          {err && <div style={{ color: '#be123c', padding: 12 }}>{err}</div>}
          {ready && items.length === 0 && (
            <div style={{ color: '#94a3b8', padding: 24, textAlign: 'center' }}>لا يوجد مبيع لهذا المسوّق في {province} للفترة المختارة.</div>
          )}
          {ready && items.length > 0 && (
            <FitToWidth>
              <table style={{ borderCollapse: 'collapse', width: '100%' }}>
                <thead>
                  <tr>
                    <th style={th}>الايتم</th>
                    <th style={th}>الشركة</th>
                    <th style={{ ...th, textAlign: 'left' }}>الكمية</th>
                    <th style={{ ...th, textAlign: 'left' }}>البونص</th>
                    <th style={{ ...th, textAlign: 'left' }}>القيمة ({currencyLabel})</th>
                    <th style={{ ...th, textAlign: 'left' }}>الصيدليات</th>
                    <th style={{ ...th, width: '18%' }}>النسبة</th>
                  </tr>
                </thead>
                <tbody>
                  {items.map((i, n) => {
                    const share = total.usd > 0 ? Math.max(0, i.usd / total.usd) * 100 : 0;
                    return (
                      <tr key={n} style={{ background: n % 2 ? '#fbfcfe' : '#fff' }}>
                        <td style={{ ...td, direction: 'ltr', textAlign: 'right', fontWeight: 700 }}>{i.item || dash}</td>
                        <td style={{ ...td, color: '#64748b' }}>{i.company || dash}</td>
                        <td style={{ ...num, fontWeight: 800, color: i.qty < 0 ? '#be123c' : '#6d28d9' }}>{nf(i.qty)}</td>
                        <td style={num}>{i.bonus ? nf(i.bonus) : dash}</td>
                        <td style={{ ...num, fontWeight: 700, color: i.usd < 0 ? '#be123c' : undefined }}>{fmtVal(i.usd)}</td>
                        <td style={num}>{i.pharmacies.size || dash}</td>
                        <td style={td}>
                          <div style={{ height: 7, background: '#f1f5f9', borderRadius: 4, overflow: 'hidden' }}>
                            <div style={{ height: '100%', width: `${share}%`, minWidth: share > 0 ? 3 : 0, background: 'linear-gradient(90deg,#b45309,#fbbf24)', borderRadius: 4 }} />
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
                <tfoot>
                  <tr style={{ background: '#f8fafc' }}>
                    <td style={{ ...td, fontWeight: 900 }} colSpan={2}>المجموع — {nf(items.length)} ايتم</td>
                    <td style={{ ...num, fontWeight: 900 }}>{nf(total.qty)}</td>
                    <td style={{ ...num, fontWeight: 800 }}>{total.bonus ? nf(total.bonus) : dash}</td>
                    <td style={{ ...num, fontWeight: 900 }}>{fmtVal(total.usd)}</td>
                    <td style={td} colSpan={2} />
                  </tr>
                </tfoot>
              </table>
            </FitToWidth>
          )}
        </div>
      </div>
    </div>
  );
}
