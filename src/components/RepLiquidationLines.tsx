// ════════════════════════════════════════════════════════════════════════════
// RepLiquidationLines — «لكوديشن المندوب» سطراً سطراً، من زر أعلى نافذة «فرق المحافظات».
// GET /api/province-teams/rep-lines: نفس بيانات رقم المندوب في النافذة (مبيعاته المؤكدة +
// ميركاتو وملف اللكوديشن باسمه، بلا تكرار)، فالمجموع يطابقه. القيم بالدولار و fmtVal تحوّلها.
// ════════════════════════════════════════════════════════════════════════════

import type React from 'react';
import { useEffect, useMemo, useState } from 'react';
import FitToWidth from './FitToWidth';
import { useIsMobile } from '../hooks/useIsMobile';

export interface LiquidationLine {
  date: string; invoice: string; pharmacy: string; area: string; province: string; warehouse: string;
  itemId: number | null; item: string; company: string; quantity: number; bonus: number; usd: number; source: string;
}

interface Props {
  token: string | null;
  fileIds: number[];
  applyMonth: (p: URLSearchParams) => void;
  fmtVal: (n: number) => string;
  currencyLabel: string;
  repUserId: number;
  repName: string;
  province: string;
  onClose: () => void;
  /** سطور جاهزة (نافذة المسوّق): بلا جلب من rep-lines */
  preloaded?: LiquidationLine[];
  subtitle?: string;
  /** company = «مبيع الشركة» في المحافظة لايتمات المندوب (طلبيات ملفات المكتب) بدل لكوديشنه */
  kind?: 'liquidation' | 'company';
}

const nf = (n: number) => Math.round(n).toLocaleString('en-US');
const SOURCE_STYLE: Record<string, React.CSSProperties> = {
  'ميركاتو':          { background: '#ede9fe', color: '#6d28d9', borderColor: '#c4b5fd' },
  'مبيعات المندوب':   { background: '#dcfce7', color: '#15803d', borderColor: '#86efac' },
  'إرجاع':            { background: '#fee2e2', color: '#b91c1c', borderColor: '#fca5a5' },
  'مذخر':             { background: '#fef3c7', color: '#b45309', borderColor: '#fcd34d' },
  'صيدلية':           { background: '#e0f2fe', color: '#0369a1', borderColor: '#7dd3fc' },
};
const DEFAULT_SOURCE: React.CSSProperties = { background: '#e0f2fe', color: '#0369a1', borderColor: '#7dd3fc' };

export default function RepLiquidationLines({ token, fileIds, applyMonth, fmtVal, currencyLabel, repUserId, repName, province, onClose, preloaded, subtitle, kind = 'liquidation' }: Props) {
  const isCo = kind === 'company';
  const [rows, setRows] = useState<LiquidationLine[]>(preloaded ?? []);
  const [loading, setLoading] = useState(!preloaded);
  const [err, setErr] = useState('');
  const [q, setQ] = useState('');
  const isMobile = useIsMobile();

  useEffect(() => {
    if (preloaded) return;
    const ac = new AbortController();
    (async () => {
      try {
        const p = new URLSearchParams();
        applyMonth(p);
        if (fileIds.length) p.set('fileIds', fileIds.join(','));
        p.set('repUserId', String(repUserId));
        p.set('province', province);
        const r = await fetch(`/api/province-teams/${isCo ? 'company-lines' : 'rep-lines'}?${p}`, { headers: { Authorization: `Bearer ${token}` }, signal: ac.signal });
        const j = await r.json();
        if (!r.ok || j.success === false) throw new Error(j.message || (isCo ? 'تعذّر تحميل مبيع الشركة' : 'تعذّر تحميل اللكوديشن'));
        setRows(j.rows ?? []);
      } catch (e: any) { if (e.name !== 'AbortError') setErr(e.message || 'تعذّر تحميل اللكوديشن'); }
      finally { if (!ac.signal.aborted) setLoading(false); }
    })();
    return () => ac.abort();
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [repUserId, province, kind]);

  const shown = useMemo(() => {
    const s = q.trim();
    if (!s) return rows;
    return rows.filter(r => [r.pharmacy, r.item, r.area, r.warehouse, r.invoice, r.company, r.source, r.date].some(x => (x || '').includes(s)));
  }, [rows, q]);

  const total = useMemo(() => shown.reduce((a, r) => ({ qty: a.qty + r.quantity, bonus: a.bonus + (r.bonus || 0), usd: a.usd + r.usd }), { qty: 0, bonus: 0, usd: 0 }), [shown]);
  const orders = useMemo(() => new Set(shown.map(r => r.invoice || `${r.date}|${r.pharmacy}`)).size, [shown]);

  // الهاتف: بلا عمود المحافظة (مكتوبة في العنوان) والبونص حين يخلو — مساحته تذهب لخط أكبر وأثخن
  const showProv = !isMobile;
  const showBonus = !isMobile || rows.some(r => r.bonus);
  const th: React.CSSProperties = { padding: isMobile ? '7px 4px' : '8px 8px', fontSize: isMobile ? 13 : 12, fontWeight: 800, color: '#334155', background: '#f1f5f9', borderBottom: '1px solid #cbd5e1', textAlign: 'right', whiteSpace: isMobile ? 'normal' : 'nowrap', position: 'sticky', top: 0, zIndex: 1 };
  // الهاتف: النص يلتف والحشو أصغر كي يبقى الخط أكبر حين يُصغَّر الجدول ليلائم الشاشة
  const td: React.CSSProperties = { padding: isMobile ? '6px 3px' : '6px 8px', fontSize: isMobile ? 14.5 : 12.5, color: '#0f172a', borderBottom: '1px solid #eef2f7', whiteSpace: isMobile ? 'normal' : 'nowrap', ...(isMobile ? { fontWeight: 700 } : {}) };
  const num: React.CSSProperties = { ...td, textAlign: 'left', direction: 'ltr', fontVariantNumeric: 'tabular-nums', whiteSpace: 'nowrap', ...(isMobile ? { fontWeight: 800 } : {}) };
  const dash = <span style={{ color: '#cbd5e1' }}>—</span>;

  return (
    <div dir="rtl" onClick={onClose} style={{ position: 'fixed', inset: 0, zIndex: 1100, background: 'rgba(15,23,42,.55)', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 12 }}>
      <div onClick={e => e.stopPropagation()} style={{ background: '#fff', borderRadius: 18, width: 'min(1400px, 100%)', height: '92vh', display: 'flex', flexDirection: 'column', boxShadow: '0 24px 60px rgba(15,23,42,.35)' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '12px 16px', borderBottom: '1px solid #e2e8f0', flexWrap: 'wrap' }}>
          <div>
            <div style={{ fontSize: 17, fontWeight: 900, color: '#0f172a' }}>{isCo ? `مبيع الشركة في ${province}` : `لكوديشن ${repName}`}</div>
            <div style={{ fontSize: 12, color: '#64748b' }}>{isCo ? `ايتمات ${repName} · طلبيات ملفات المكتب كما رُفعت (مبيع − إرجاع)` : `${province} · ${subtitle ?? 'مبيعاته المؤكدة + ميركاتو وملف اللكوديشن باسمه، بلا تكرار'}`}</div>
          </div>
          <span style={{ flex: 1 }} />
          {!loading && !err && (
            <span style={{ fontSize: 12.5, color: '#334155', fontWeight: 700 }}>
              {nf(orders)} طلبية · {nf(shown.length)} سطر · <bdi dir="ltr">{fmtVal(total.usd)} {currencyLabel}</bdi>
            </span>
          )}
          <input value={q} onChange={e => setQ(e.target.value)} placeholder="بحث: صيدلية / ايتم / منطقة / مذخر / فاتورة"
            style={{ minWidth: 220, border: '1px solid #cbd5e1', borderRadius: 999, padding: '7px 14px', fontSize: 13 }} />
          <button type="button" onClick={onClose} style={{ border: 'none', background: '#f1f5f9', borderRadius: 999, width: 32, height: 32, cursor: 'pointer', fontSize: 16 }} aria-label="إغلاق">✕</button>
        </div>

        <div style={{ flex: 1, overflow: 'auto', padding: '0 12px 12px' }}>
          {loading && <div style={{ color: '#64748b', padding: 24, textAlign: 'center' }}>جاري التحميل…</div>}
          {err && <div style={{ color: '#be123c', padding: 12 }}>{err}</div>}
          {!loading && !err && shown.length === 0 && (
            <div style={{ color: '#94a3b8', padding: 24, textAlign: 'center' }}>{rows.length ? 'لا نتائج لهذا البحث.' : (isCo ? 'لا يوجد مبيع للشركة على ايتمات هذا المندوب في هذه المحافظة للفترة المختارة.' : 'لا يوجد لكوديشن لهذا المندوب في هذه المحافظة للفترة المختارة.')}</div>
          )}
          {!loading && !err && shown.length > 0 && (
            <FitToWidth>
            <table style={{ borderCollapse: 'collapse', width: '100%' }}>
              <thead>
                <tr>
                  <th style={th}>التاريخ</th>
                  <th style={th}>رقم الفاتورة</th>
                  <th style={th}>الصيدلية</th>
                  <th style={th}>المنطقة</th>
                  {showProv && <th style={th}>المحافظة</th>}
                  <th style={th}>المذخر</th>
                  <th style={th}>الايتم</th>
                  <th style={th}>الشركة</th>
                  <th style={{ ...th, textAlign: 'left' }}>الكمية</th>
                  {showBonus && <th style={{ ...th, textAlign: 'left' }}>البونص</th>}
                  <th style={{ ...th, textAlign: 'left' }}>السعر</th>
                  <th style={{ ...th, textAlign: 'left' }}>القيمة ({currencyLabel})</th>
                  <th style={th}>المصدر</th>
                </tr>
              </thead>
              <tbody>
                {shown.map((r, i) => (
                  <tr key={i} style={{ background: i % 2 ? '#fbfcfe' : '#fff' }}>
                    <td style={{ ...num, textAlign: 'right' }}>{r.date || dash}</td>
                    <td style={{ ...td, direction: 'ltr', textAlign: 'right' }}>{r.invoice || dash}</td>
                    <td style={{ ...td, whiteSpace: 'normal', minWidth: isMobile ? 80 : 140 }}>{r.pharmacy || dash}</td>
                    <td style={td}>{r.area || dash}</td>
                    {showProv && <td style={td}>{r.province || dash}</td>}
                    <td style={{ ...td, whiteSpace: 'normal' }}>{r.warehouse || dash}</td>
                    <td style={{ ...td, direction: 'ltr', textAlign: 'right', fontWeight: 600 }}>{r.item || dash}</td>
                    <td style={{ ...td, color: '#475569' }}>{r.company || dash}</td>
                    <td style={{ ...num, color: r.quantity < 0 ? '#be123c' : undefined }}>{nf(r.quantity)}</td>
                    {showBonus && <td style={num}>{r.bonus ? nf(r.bonus) : dash}</td>}
                    <td style={num}>{r.quantity ? fmtVal(r.usd / r.quantity) : dash}</td>
                    <td style={{ ...num, fontWeight: 700, color: r.usd < 0 ? '#be123c' : undefined }}>{fmtVal(r.usd)}</td>
                    <td style={td}>
                      <span style={{ border: '1px solid', borderRadius: 6, padding: isMobile ? '1px 4px' : '1px 8px', fontSize: isMobile ? 12 : 11.5, fontWeight: 700, whiteSpace: isMobile ? 'normal' : 'nowrap', display: 'inline-block', lineHeight: 1.3, ...(SOURCE_STYLE[r.source] ?? DEFAULT_SOURCE) }}>{r.source}</span>
                    </td>
                  </tr>
                ))}
              </tbody>
              <tfoot>
                <tr style={{ fontWeight: 900 }}>
                  <td colSpan={showProv ? 8 : 7} style={{ ...td, background: '#f1f5f9', borderTop: '2px solid #cbd5e1', textAlign: 'center' }}>المجموع — {nf(orders)} طلبية</td>
                  <td style={{ ...num, background: '#f1f5f9', borderTop: '2px solid #cbd5e1' }}>{nf(total.qty)}</td>
                  {showBonus && <td style={{ ...num, background: '#f1f5f9', borderTop: '2px solid #cbd5e1' }}>{total.bonus ? nf(total.bonus) : ''}</td>}
                  <td style={{ ...num, background: '#f1f5f9', borderTop: '2px solid #cbd5e1' }} />
                  <td style={{ ...num, background: '#f1f5f9', borderTop: '2px solid #cbd5e1' }}>{fmtVal(total.usd)}</td>
                  <td style={{ ...td, background: '#f1f5f9', borderTop: '2px solid #cbd5e1' }} />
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
