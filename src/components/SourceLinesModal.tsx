import { useEffect, useMemo, useState } from 'react';
import * as XLSX from 'xlsx-js-style';

/**
 * سطور مصدر واحد (Office / Mercato / Liquidation) لمندوب في التقرير، كما وردت في
 * الملف: أعمدة الملف الأصلية (rawData) بترتيبها. يفتحه سهم صندوق المصادر في ReportsPage.
 * الخادم: GET /api/scientific-reps/:id/report?…&sourceLines=office|mercato|condition
 */
interface Line {
  date: string | null; type: 'sale' | 'return';
  item: string | null; area: string | null; pharmacy: string | null; rep: string | null;
  quantity: number; value: number; currency: string | null;
  /** تقرير مجموعة: المندوب العلمي (أو أكثر) الذي حُسب له السطر */
  via?: string | null;
  raw: Record<string, unknown> | null;
}

const MAX_ROWS = 1500;
const fmtCell = (v: unknown) => {
  if (v == null) return '';
  if (typeof v === 'number') return Number.isInteger(v) ? v.toLocaleString('en') : v.toLocaleString('en', { maximumFractionDigits: 2 });
  if (typeof v === 'object') return JSON.stringify(v);
  const s = String(v);
  // تواريخ ISO من الإكسل ← يوم فقط
  return /^\d{4}-\d{2}-\d{2}T/.test(s) ? s.slice(0, 10) : s;
};
/** مفتاح عمود موحّد: رفعات مختلفة تكتب الرأس نفسه بمسافة زائدة أو حرف خفي أو همزة مختلفة. */
const colKey = (k: string) => k
  .replace(/[\u200B-\u200F\u202A-\u202E\u2066-\u2069\uFEFF\u0640]/g, '')
  .replace(/[أإآ]/g, 'ا').replace(/ة/g, 'ه').replace(/ى/g, 'ي')
  .replace(/[^\p{L}\p{N}]/gu, '').toLowerCase();
const norm = (s: string) => s.toLowerCase().replace(/[أإآ]/g, 'ا').replace(/ة/g, 'ه').replace(/ى/g, 'ي');

export default function SourceLinesModal({ url, title, headers, onClose }: {
  url: string; title: string; headers: Record<string, string>; onClose: () => void;
}) {
  const [rows, setRows] = useState<Line[] | null>(null);
  const [error, setError] = useState('');
  const [q, setQ] = useState('');

  useEffect(() => {
    let dead = false;
    fetch(url, { headers })
      .then(r => r.json().then(j => ({ ok: r.ok, j })))
      .then(({ ok, j }) => {
        if (dead) return;
        if (!ok) throw new Error(j?.error || j?.message || 'تعذّر تحميل السطور');
        setRows(Array.isArray(j?.data?.rows) ? j.data.rows : []);
      })
      .catch(e => { if (!dead) setError(e.message || 'تعذّر تحميل السطور'); });
    return () => { dead = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [url]);

  useEffect(() => {
    const k = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    document.addEventListener('keydown', k);
    return () => document.removeEventListener('keydown', k);
  }, [onClose]);

  // أعمدة الملف الأصلية بترتيب ظهورها؛ السطور بلا rawData (مدخلة من التطبيق) تُعرض بالأعمدة المحلَّلة.
  // كل سطر يُعاد بناؤه على المفاتيح الموحّدة؛ العمود يُعرض باسمه كما ورد أول مرة.
  const { cols, labels, useRaw, rawOf } = useMemo(() => {
    const seen: string[] = []; const label = new Map<string, string>();
    const rawOf = new Map<Line, Record<string, unknown>>();
    for (const r of rows ?? []) {
      if (!r.raw) continue;
      const m: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(r.raw)) {
        if (k.startsWith('_') || k === 'source') continue;
        const ck = colKey(k);
        if (!ck || /^empty\d*$/.test(ck)) continue;
        if (!label.has(ck)) { label.set(ck, k.trim()); seen.push(ck); }
        if (m[ck] == null || m[ck] === '') m[ck] = v;
      }
      rawOf.set(r, m);
    }
    return { cols: seen, labels: seen.map(c => label.get(c)!), useRaw: seen.length > 0, rawOf };
  }, [rows]);

  const parsedCols: [string, (l: Line) => unknown][] = [
    ['التاريخ', l => l.date], ['النوع', l => (l.type === 'return' ? 'إرجاع' : 'مبيع')], ['الصيدلية', l => l.pharmacy],
    ['المنطقة', l => l.area], ['الايتم', l => l.item], ['الكمية', l => l.quantity], ['القيمة', l => l.value], ['المندوب', l => l.rep],
  ];
  const hasVia = useMemo(() => (rows ?? []).some(r => r.via), [rows]);
  const cellsOf = (l: Line): unknown[] => {
    const lead = hasVia ? [l.via ?? ''] : [];
    if (!useRaw) return [...lead, ...parsedCols.map(([, f]) => f(l))];
    const m = rawOf.get(l);
    return [...lead, ...(m ? cols.map(c => m[c]) : cols.map(() => ''))];
  };
  const heads = [...(hasVia ? ['محسوب على'] : []), ...(useRaw ? labels : parsedCols.map(([h]) => h))];

  const filtered = useMemo(() => {
    if (!rows) return [];
    const terms = norm(q.trim()).split(/\s+/).filter(Boolean);
    if (!terms.length) return rows;
    return rows.filter(l => {
      const hay = norm([l.via, l.date, l.item, l.area, l.pharmacy, l.rep, ...Object.values(l.raw ?? {})].map(v => (v == null ? '' : String(v))).join(' '));
      return terms.every(t => hay.includes(t));
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rows, q]);

  const exportXlsx = () => {
    const aoa = [heads, ...filtered.map(l => cellsOf(l).map(v => (v == null ? '' : typeof v === 'object' ? JSON.stringify(v) : v)))];
    const ws = XLSX.utils.aoa_to_sheet(aoa);
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, 'Lines');
    XLSX.writeFile(wb, `${title.replace(/[\\/:*?"<>|]/g, ' ')}.xlsx`);
  };

  const shown = filtered.slice(0, MAX_ROWS);
  return (
    <div onClick={onClose} style={{ position: 'fixed', inset: 0, background: 'rgba(15,23,42,.5)', zIndex: 3000, display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 12 }}>
      <div onClick={e => e.stopPropagation()} dir="rtl"
        style={{ background: '#fff', borderRadius: 12, width: 'min(1300px, 100%)', maxHeight: '90vh', display: 'flex', flexDirection: 'column', boxShadow: '0 20px 50px rgba(0,0,0,.3)' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '12px 16px', borderBottom: '1px solid #e2e8f0', flexWrap: 'wrap' }}>
          <div style={{ fontWeight: 800, fontSize: 15, color: '#0f172a' }}>{title}</div>
          {rows && <span style={{ fontSize: 12, color: '#64748b' }}>{filtered.length.toLocaleString('en')} سطر{q ? ` من ${rows.length.toLocaleString('en')}` : ''}</span>}
          <input value={q} onChange={e => setQ(e.target.value)} placeholder="🔍 بحث في السطور…"
            style={{ marginInlineStart: 'auto', padding: '6px 10px', borderRadius: 8, border: '1px solid #cbd5e1', fontSize: 12.5, fontFamily: 'inherit', width: 220 }} />
          {rows && rows.length > 0 && (
            <button onClick={exportXlsx} style={{ padding: '6px 12px', background: '#059669', color: '#fff', border: 'none', borderRadius: 8, fontWeight: 700, fontSize: 12.5, cursor: 'pointer' }}>⬇ Excel</button>
          )}
          <button onClick={onClose} style={{ padding: '6px 12px', background: '#f1f5f9', border: '1px solid #e2e8f0', borderRadius: 8, cursor: 'pointer', fontSize: 13 }}>✕</button>
        </div>
        <div style={{ overflow: 'auto', flex: 1 }}>
          {error && <div style={{ padding: 20, color: '#dc2626' }}>{error}</div>}
          {!error && !rows && <div style={{ padding: 30, textAlign: 'center', color: '#64748b' }}>⏳ جاري تحميل السطور…</div>}
          {rows && rows.length === 0 && <div style={{ padding: 30, textAlign: 'center', color: '#94a3b8' }}>لا توجد سطور لهذا المصدر</div>}
          {rows && rows.length > 0 && (
            <table style={{ borderCollapse: 'collapse', width: '100%', fontSize: 12 }}>
              <thead>
                <tr>
                  <th style={thSt}>#</th>
                  {heads.map(h => <th key={h} style={thSt}>{h}</th>)}
                </tr>
              </thead>
              <tbody>
                {shown.map((l, i) => (
                  <tr key={i} style={{ background: l.type === 'return' ? '#fef2f2' : i % 2 ? '#f8fafc' : '#fff' }}>
                    <td style={{ ...tdSt, color: '#94a3b8' }}>{i + 1}</td>
                    {cellsOf(l).map((v, j) => <td key={j} style={j === 0 && hasVia ? { ...tdSt, fontWeight: 700, color: '#4338ca' } : tdSt}>{fmtCell(v)}</td>)}
                  </tr>
                ))}
              </tbody>
            </table>
          )}
          {filtered.length > MAX_ROWS && (
            <div style={{ padding: 10, textAlign: 'center', fontSize: 12, color: '#b45309' }}>
              يُعرض أول {MAX_ROWS.toLocaleString('en')} سطر — استعمل البحث أو Excel للباقي
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

const thSt: React.CSSProperties = { position: 'sticky', top: 0, background: '#1e293b', color: '#fff', padding: '7px 10px', fontWeight: 700, whiteSpace: 'nowrap', textAlign: 'start', zIndex: 1 };
const tdSt: React.CSSProperties = { padding: '5px 10px', borderBottom: '1px solid #f1f5f9', whiteSpace: 'nowrap', color: '#1f2937' };
