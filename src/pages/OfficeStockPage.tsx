import { useState, useEffect, useCallback, useMemo, useRef, Fragment } from 'react';
import * as XLSX from 'xlsx';
import { useAuth } from '../context/AuthContext';

// ════════════════════════════════════════════════════════════════════════════
// «ستوك المكتب» — جرد مخزن المكتب نفسه (لا المذاخر) + الرصيد الحالي المحسوب:
//   الرصيد = كمية الجرد − (مبيع + بونص/فري + تعويض) + إرجاع
// من ملفات مبيع المكتب منذ تاريخ الحركة. الوجبات تُستهلك تقديرياً بالأقرب انتهاءً.
// السيرفر: server/modules/office-stock + server/lib/officeStock.js
// ════════════════════════════════════════════════════════════════════════════

const API = import.meta.env.VITE_API_URL || '';

interface Batch { batchNo: string | null; qty: number; remaining: number; expiryDate: string | null }
interface StockItem {
  key: string; itemId: number | null; itemName: string; company: string; companyCode: string;
  price1: number | null; price2: number | null;
  stockQty: number; sold: number; free: number; returned: number; out: number; current: number;
  value: number | null; consumedPct: number | null; saleRows: number; returnRows: number;
  lastMoveAt: string | null; avgDaily: number; coverDays: number | null;
  nearestExpiry: string | null; daysToExpiry: number | null; expiringQty: number;
  batchCount: number; batches: Batch[]; status: 'ok' | 'low' | 'out';
}
interface Snapshot {
  id: number; fileName: string; stockDate: string; movementFrom: string; note: string | null;
  lineCount: number; totalQty: number; createdAt: string; uploadedByName: string | null;
}
interface OfficeFile { id: number; name: string; fileType: string; isCumulative: boolean; uploadedAt: string; rows: number; selected: boolean }
interface Totals { stockQty: number; sold: number; free: number; returned: number; current: number; value: number; stockValue: number; out: number; low: number; moved: number; expiring: number }
interface Overview {
  snapshot: Snapshot | null; snapshots: Snapshot[]; files: OfficeFile[];
  window?: { from: string; lastSaleDate: string | null; days: number };
  extraQtyColumns?: string[]; moveRows?: number;
  items: StockItem[]; unmatched: { itemId: number | null; itemName: string; sold: number; free: number; returned: number; rows: number }[];
  totals: Totals | null;
}
interface ExtractResult {
  fileName: string; skipped: number; lines: unknown[]; stockDate: string; movementFrom: string;
  columns: Record<string, string>;
  summary: { lines: number; items: number; totalQty: number; noExpiry: number; companies: { name: string; items: number; qty: number }[] };
}
interface DayMove { date: string; sold: number; free: number; returned: number; customers: string[]; customerCount: number }

type StatusFilter = 'all' | 'moved' | 'low' | 'out' | 'expiring' | 'still';
type SortKey = 'company' | 'out' | 'current' | 'expiry' | 'value' | 'cover';

const FILES_LS = 'officeStock.fileIds';
const fmt = (n: number | null | undefined, d = 0) => (n == null ? '—' : n.toLocaleString('en-US', { maximumFractionDigits: d }));
/** رقم بإشارته في مكانها داخل نص RTL («-929» لا «929-») */
const N = ({ v, d = 0 }: { v: number | null | undefined; d?: number }) => <bdi dir="ltr">{fmt(v, d)}</bdi>;
const fmtMoney = (n: number | null | undefined) => {
  if (n == null) return '—';
  if (Math.abs(n) >= 1e9) return (n / 1e9).toLocaleString('en-US', { maximumFractionDigits: 2 }) + ' مليار';
  if (Math.abs(n) >= 1e6) return (n / 1e6).toLocaleString('en-US', { maximumFractionDigits: 1 }) + ' مليون';
  return n.toLocaleString('en-US', { maximumFractionDigits: 0 });
};
const fmtDate = (s: string | null | undefined) => {
  if (!s) return '—';
  const [y, m, d] = s.slice(0, 10).split('-');
  return `${+d}/${+m}/${y}`;
};
const expiryLabel = (s: string | null) => {
  if (!s) return '—';
  const [y, m] = s.split('-');
  return `${m}/${y}`;
};
const lsGet = (k: string) => { try { return localStorage.getItem(k); } catch { return null; } };
const lsSet = (k: string, v: string | null) => { try { if (v == null) localStorage.removeItem(k); else localStorage.setItem(k, v); } catch { /* */ } };

const STATUS_META: Record<StockItem['status'], { label: string; cls: string }> = {
  ok:  { label: 'متوفر', cls: 'ok' },
  low: { label: 'منخفض', cls: 'low' },
  out: { label: 'نافد', cls: 'out' },
};

export default function OfficeStockPage() {
  const { token } = useAuth();
  const authH = useCallback(() => ({ Authorization: `Bearer ${token}` }), [token]);

  const [data, setData] = useState<Overview | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [snapshotId, setSnapshotId] = useState<number | null>(null);
  const [fileIds, setFileIds] = useState<number[] | null>(() => {
    const v = lsGet(FILES_LS);
    if (!v) return null;
    try { const a = JSON.parse(v); return Array.isArray(a) ? a : null; } catch { return null; }
  });

  const [search, setSearch] = useState('');
  const [company, setCompany] = useState<string>('all');
  const [status, setStatus] = useState<StatusFilter>('all');
  const [sort, setSort] = useState<SortKey>('company');
  const [grouped, setGrouped] = useState(false);
  const [openKey, setOpenKey] = useState<string | null>(null);
  const [showFiles, setShowFiles] = useState(false);
  const [showUpload, setShowUpload] = useState(false);
  const [showUnmatched, setShowUnmatched] = useState(false);

  const load = useCallback(async () => {
    setLoading(true); setError('');
    try {
      const q = new URLSearchParams();
      if (snapshotId) q.set('snapshotId', String(snapshotId));
      if (fileIds) q.set('fileIds', fileIds.join(','));
      const r = await fetch(`${API}/api/office-stock/overview?${q}`, { headers: authH() });
      const j = await r.json();
      if (!r.ok) throw new Error(j.error || 'فشل التحميل');
      setData(j.data);
    } catch (e: any) { setError(e.message || 'فشل التحميل'); }
    finally { setLoading(false); }
  }, [authH, snapshotId, fileIds]);

  useEffect(() => { load(); }, [load]);

  const items = data?.items ?? [];
  const companies = useMemo(() => {
    const m = new Map<string, number>();
    for (const i of items) m.set(i.company, (m.get(i.company) ?? 0) + 1);
    return [...m.entries()].sort((a, b) => a[0].localeCompare(b[0]));
  }, [items]);

  const statusCounts = useMemo(() => ({
    all: items.length,
    moved: items.filter(i => i.out > 0 || i.returned > 0).length,
    low: items.filter(i => i.status === 'low').length,
    out: items.filter(i => i.status === 'out').length,
    expiring: items.filter(i => i.expiringQty > 0).length,
    still: items.filter(i => i.out === 0 && i.returned === 0).length,
  }), [items]);

  const visible = useMemo(() => {
    const terms = search.trim().toLowerCase().split(/\s+/).filter(Boolean);
    const list = items.filter(i => {
      if (company !== 'all' && i.company !== company) return false;
      if (status === 'moved' && !(i.out > 0 || i.returned > 0)) return false;
      if (status === 'low' && i.status !== 'low') return false;
      if (status === 'out' && i.status !== 'out') return false;
      if (status === 'expiring' && !(i.expiringQty > 0)) return false;
      if (status === 'still' && (i.out > 0 || i.returned > 0)) return false;
      if (!terms.length) return true;
      const hay = `${i.itemName} ${i.company} ${i.companyCode} ${i.batches.map(b => b.batchNo ?? '').join(' ')}`.toLowerCase();
      return terms.every(t => hay.includes(t));
    });
    const cmp: Record<SortKey, (a: StockItem, b: StockItem) => number> = {
      company: (a, b) => a.company.localeCompare(b.company) || a.itemName.localeCompare(b.itemName),
      out:     (a, b) => b.out - a.out,
      current: (a, b) => a.current - b.current,
      expiry:  (a, b) => (a.nearestExpiry ?? '9999').localeCompare(b.nearestExpiry ?? '9999'),
      value:   (a, b) => (b.value ?? 0) - (a.value ?? 0),
      cover:   (a, b) => (a.coverDays ?? 1e9) - (b.coverDays ?? 1e9),
    };
    return [...list].sort(cmp[grouped ? 'company' : sort]);
  }, [items, search, company, status, sort, grouped]);

  const visTotals = useMemo(() => visible.reduce((t, i) => {
    t.stockQty += i.stockQty; t.sold += i.sold; t.free += i.free; t.returned += i.returned;
    t.current += i.current; t.value += i.value ?? 0;
    return t;
  }, { stockQty: 0, sold: 0, free: 0, returned: 0, current: 0, value: 0 }), [visible]);

  const groups = useMemo(() => {
    if (!grouped) return null;
    const m = new Map<string, StockItem[]>();
    for (const i of visible) { const a = m.get(i.company); if (a) a.push(i); else m.set(i.company, [i]); }
    return [...m.entries()];
  }, [visible, grouped]);

  const applyFiles = (ids: number[] | null) => {
    lsSet(FILES_LS, ids ? JSON.stringify(ids) : null);
    setFileIds(ids);
    setShowFiles(false);
  };

  const saveMovementFrom = async (v: string) => {
    if (!data?.snapshot || !v) return;
    const r = await fetch(`${API}/api/office-stock/snapshots/${data.snapshot.id}`, {
      method: 'PATCH', headers: { ...authH(), 'Content-Type': 'application/json' }, body: JSON.stringify({ movementFrom: v }),
    });
    if (r.ok) load();
  };

  const deleteSnapshot = async () => {
    if (!data?.snapshot) return;
    if (!confirm(`حذف جرد «${data.snapshot.fileName}» بتاريخ ${fmtDate(data.snapshot.stockDate)}؟\nلا يمكن التراجع.`)) return;
    const r = await fetch(`${API}/api/office-stock/snapshots/${data.snapshot.id}`, { method: 'DELETE', headers: authH() });
    if (r.ok) { setSnapshotId(null); load(); }
  };

  const exportExcel = () => {
    if (!data?.snapshot) return;
    const rows = visible.map(i => ({
      'الشركة': i.company, 'الايتم': i.itemName, 'عدد الوجبات': i.batchCount,
      'ستوك الجرد': i.stockQty, 'مبيع': i.sold, 'بونص / فري / تعويض': i.free, 'إرجاع': i.returned,
      'الرصيد الحالي': i.current, 'الحالة': STATUS_META[i.status].label,
      'معدل يومي': i.avgDaily, 'يكفي (يوم)': i.coverDays ?? '',
      'أقرب انتهاء': i.nearestExpiry ?? '', 'كمية تنتهي خلال 90 يوم': i.expiringQty,
      'السعر 1': i.price1 ?? '', 'السعر 2': i.price2 ?? '', 'قيمة الرصيد': i.value ?? '',
      'آخر حركة': i.lastMoveAt ?? '',
    }));
    const batches = visible.flatMap(i => i.batches.map(b => ({
      'الشركة': i.company, 'الايتم': i.itemName, 'الوجبة': b.batchNo ?? '',
      'كمية الجرد': b.qty, 'المتبقي التقديري': b.remaining, 'الانتهاء': b.expiryDate ?? '',
    })));
    const wb = XLSX.utils.book_new();
    const ws1 = XLSX.utils.json_to_sheet(rows); ws1['!cols'] = Object.keys(rows[0] ?? {}).map(k => ({ wch: k === 'الايتم' ? 34 : 14 }));
    const ws2 = XLSX.utils.json_to_sheet(batches); ws2['!cols'] = [{ wch: 14 }, { wch: 34 }, { wch: 16 }, { wch: 12 }, { wch: 14 }, { wch: 12 }];
    for (const ws of [ws1, ws2]) ws['!views'] = [{ RTL: true } as any];
    XLSX.utils.book_append_sheet(wb, ws1, 'الرصيد');
    XLSX.utils.book_append_sheet(wb, ws2, 'الوجبات');
    XLSX.writeFile(wb, `ستوك المكتب ${data.snapshot.stockDate.slice(0, 10)}.xlsx`);
  };

  const snap = data?.snapshot ?? null;
  const t = data?.totals ?? null;
  const selectedFiles = data?.files.filter(f => f.selected) ?? [];

  // ── عرض الصف ────────────────────────────────────────────────────────────
  const renderRow = (i: StockItem, idx: number) => {
    const open = openKey === i.key;
    const pct = i.stockQty > 0 ? Math.max(0, Math.min(100, (i.current / i.stockQty) * 100)) : 0;
    const expSoon = i.daysToExpiry != null && i.daysToExpiry <= 90;
    return (
      <Fragment key={i.key}>
        <tr className={`ofs-row ${open ? 'is-open' : ''}`} onClick={() => setOpenKey(open ? null : i.key)}>
          <td className="ofs-idx">{idx + 1}</td>
          <td data-label="الايتم" className="ofs-item">
            <span className={`ofs-caret ${open ? 'on' : ''}`}>‹</span>
            <div>
              <div className="ofs-item-name">{i.itemName}</div>
              <div className="ofs-item-sub">{i.batchCount} وجبة{i.lastMoveAt ? <> · آخر حركة {fmtDate(i.lastMoveAt)}</> : null}</div>
            </div>
          </td>
          <td data-label="الشركة"><span className="ofs-co">{i.company}</span></td>
          <td data-label="ستوك الجرد" className="num">{fmt(i.stockQty)}</td>
          <td data-label="مبيع" className="num ofs-neg">{i.sold ? fmt(i.sold) : <span className="ofs-dim">—</span>}</td>
          <td data-label="بونص / فري" className="num ofs-neg">{i.free ? fmt(i.free) : <span className="ofs-dim">—</span>}</td>
          <td data-label="إرجاع" className="num ofs-pos">{i.returned ? fmt(i.returned) : <span className="ofs-dim">—</span>}</td>
          <td data-label="الرصيد الحالي" className="num ofs-cur">
            <div className="ofs-cur-wrap">
              <b className={i.current <= 0 ? 'ofs-red' : ''}><N v={i.current} /></b>
              <span className="ofs-bar"><span className={`ofs-bar-fill ${i.status}`} style={{ width: `${pct}%` }} /></span>
            </div>
          </td>
          <td data-label="الحالة"><span className={`ofs-badge ${STATUS_META[i.status].cls}`}>{STATUS_META[i.status].label}</span></td>
          <td data-label="يكفي" className="num">{i.current <= 0 ? <span className="ofs-red">نفد</span> : i.coverDays == null ? <span className="ofs-dim">—</span> : <span className={i.coverDays <= 14 ? 'ofs-amber' : ''}>{fmt(i.coverDays)} يوم</span>}</td>
          <td data-label="أقرب انتهاء" className="num">
            <span className={expSoon ? (i.daysToExpiry! < 0 ? 'ofs-red' : 'ofs-amber') : ''}>{expiryLabel(i.nearestExpiry)}</span>
          </td>
          <td data-label="قيمة الرصيد" className="num ofs-money">{fmtMoney(i.value)}</td>
        </tr>
        {open && (
          <tr className="ofs-detail-row">
            <td colSpan={12}><ItemDetail item={i} snapshotId={snap?.id ?? null} fileIds={fileIds} authH={authH} /></td>
          </tr>
        )}
      </Fragment>
    );
  };

  return (
    <div className="ofs-root" dir="rtl">
      <style>{CSS}</style>

      {/* ── شريط الجرد ── */}
      <div className="ofs-head">
        <div className="ofs-head-main">
          {snap ? (
            <>
              <div className="ofs-head-title">
                <span className="ofs-pill">جرد {fmtDate(snap.stockDate)}</span>
                <span className="ofs-file" title={snap.fileName}>{snap.fileName}</span>
              </div>
              <div className="ofs-head-meta">
                <label className="ofs-from">
                  الحركة محسوبة من
                  <input type="date" value={snap.movementFrom.slice(0, 10)} onChange={e => saveMovementFrom(e.target.value)} />
                </label>
                <span>·</span>
                <span>{data?.window?.lastSaleDate ? <>آخر حركة في الملفات {fmtDate(data.window.lastSaleDate)}</> : 'لا حركة بعد في ملفات المكتب'}</span>
                {snap.uploadedByName && <><span>·</span><span>رفعه {snap.uploadedByName}</span></>}
              </div>
            </>
          ) : (
            <div className="ofs-head-title"><span className="ofs-file">لم يُرفع جرد بعد</span></div>
          )}
        </div>
        <div className="ofs-head-actions">
          {(data?.snapshots.length ?? 0) > 1 && (
            <select className="ofs-select" value={snap?.id ?? ''} onChange={e => setSnapshotId(Number(e.target.value) || null)} title="الجرود السابقة">
              {data!.snapshots.map((s, k) => (
                <option key={s.id} value={s.id}>{k === 0 ? 'الأحدث · ' : ''}جرد {fmtDate(s.stockDate)} — {fmt(s.lineCount)} وجبة</option>
              ))}
            </select>
          )}
          <button className="ofs-btn" onClick={() => setShowFiles(true)} title="ملفات مبيع وإرجاع المكتب التي تُطرح منها الحركة">
            ملفات الحركة <span className="ofs-count">{selectedFiles.length}</span>
          </button>
          {snap && <button className="ofs-btn" onClick={exportExcel}>تصدير Excel</button>}
          {snap && <button className="ofs-btn ofs-btn-ghost" onClick={deleteSnapshot} title="حذف هذا الجرد">حذف</button>}
          <button className="ofs-btn ofs-btn-primary" onClick={() => setShowUpload(true)}>رفع جرد جديد</button>
        </div>
      </div>

      {loading && !data ? (
        <div className="ofs-empty">جاري التحميل…</div>
      ) : error ? (
        <div className="ofs-empty ofs-err">{error} <button className="ofs-link" onClick={load}>إعادة المحاولة</button></div>
      ) : !snap ? (
        <div className="ofs-onboard">
          <div className="ofs-onboard-icon">📦</div>
          <h3>ابدأ برفع ملف ستوك المكتب</h3>
          <p>ملف الجرد من سستم المكتب: الشركة، المادة، السعر، رقم الوجبة، الكمية، تاريخ الانتهاء.<br />
            بعدها يُطرح تلقائياً كل ما يخرج في ملفات مبيع المكتب — مبيع وبونص وفري وتعويض — ويُضاف الإرجاع، فترى الرصيد الحالي لكل ايتم.</p>
          <button className="ofs-btn ofs-btn-primary" onClick={() => setShowUpload(true)}>رفع ملف الستوك</button>
        </div>
      ) : (
        <>
          {/* ── المؤشرات ── */}
          {t && (
            <div className="ofs-kpis">
              <div className="ofs-kpi">
                <span className="ofs-kpi-label">الايتمات</span>
                <b>{fmt(items.length)}</b>
                <span className="ofs-kpi-sub">{companies.length} شركة · {fmt(snap.lineCount)} وجبة</span>
              </div>
              <div className="ofs-kpi">
                <span className="ofs-kpi-label">ستوك الجرد</span>
                <b>{fmt(t.stockQty)}</b>
                <span className="ofs-kpi-sub">قيمته {fmtMoney(t.stockValue)}</span>
              </div>
              <div className="ofs-kpi ofs-kpi-out">
                <span className="ofs-kpi-label">خرج منذ الجرد</span>
                <b>{fmt(t.sold + t.free)}</b>
                <span className="ofs-kpi-sub">مبيع {fmt(t.sold)} · بونص/فري {fmt(t.free)}</span>
              </div>
              <div className="ofs-kpi ofs-kpi-in">
                <span className="ofs-kpi-label">إرجاع</span>
                <b>{fmt(t.returned)}</b>
                <span className="ofs-kpi-sub">يُضاف للرصيد</span>
              </div>
              <div className="ofs-kpi ofs-kpi-main">
                <span className="ofs-kpi-label">الرصيد الحالي</span>
                <b>{fmt(t.current)}</b>
                <span className="ofs-kpi-sub">قيمته {fmtMoney(t.value)}</span>
              </div>
              <div className="ofs-kpi ofs-kpi-alerts">
                <span className="ofs-kpi-label">تنبيهات</span>
                <div className="ofs-alerts">
                  <button onClick={() => setStatus('out')}><i className="out" />نافد <b>{t.out}</b></button>
                  <button onClick={() => setStatus('low')}><i className="low" />منخفض <b>{t.low}</b></button>
                  <button onClick={() => setStatus('expiring')}><i className="exp" />ينتهي خلال 90 يوم <b>{t.expiring}</b></button>
                </div>
              </div>
            </div>
          )}

          {selectedFiles.length === 0 && (
            <div className="ofs-note warn">لا يوجد ملف مبيع للمكتب محدد للحركة، لذلك الرصيد المعروض هو رصيد الجرد نفسه. <button className="ofs-link" onClick={() => setShowFiles(true)}>اختر الملفات</button></div>
          )}
          {(data?.extraQtyColumns?.length ?? 0) > 0 && (
            <div className="ofs-note">تمت إضافة أعمدة الكمية الإضافية من ملف المبيعات إلى الخارج: {data!.extraQtyColumns!.map(c => `«${c}»`).join('، ')}</div>
          )}

          {/* ── أدوات البحث ── */}
          <div className="ofs-toolbar">
            <div className="ofs-search">
              <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2"><circle cx="11" cy="11" r="7" /><path d="m20 20-3.5-3.5" /></svg>
              <input placeholder="ابحث باسم الايتم أو الشركة أو رقم الوجبة…" value={search} onChange={e => setSearch(e.target.value)} />
              {search && <button onClick={() => setSearch('')} aria-label="مسح">✕</button>}
            </div>
            <select className="ofs-select" value={company} onChange={e => setCompany(e.target.value)}>
              <option value="all">كل الشركات ({items.length})</option>
              {companies.map(([c, n]) => <option key={c} value={c}>{c} ({n})</option>)}
            </select>
            <select className="ofs-select" value={sort} onChange={e => setSort(e.target.value as SortKey)} disabled={grouped}>
              <option value="company">ترتيب: الشركة ثم الايتم</option>
              <option value="out">الأكثر خروجاً</option>
              <option value="current">الأقل رصيداً</option>
              <option value="cover">الأقرب للنفاد (أيام)</option>
              <option value="expiry">الأقرب انتهاءً</option>
              <option value="value">الأعلى قيمة</option>
            </select>
            <label className="ofs-toggle">
              <input type="checkbox" checked={grouped} onChange={e => setGrouped(e.target.checked)} />
              تجميع حسب الشركة
            </label>
          </div>

          <div className="ofs-seg">
            {([
              ['all', 'الكل'], ['moved', 'عليه حركة'], ['low', 'منخفض'], ['out', 'نافد'], ['expiring', 'قريب الانتهاء'], ['still', 'بلا حركة'],
            ] as [StatusFilter, string][]).map(([k, l]) => (
              <button key={k} className={status === k ? 'on' : ''} onClick={() => setStatus(k)}>
                {l} <span>{statusCounts[k]}</span>
              </button>
            ))}
            {loading && <span className="ofs-spin">يحدّث…</span>}
          </div>

          {/* ── الجدول ── */}
          {visible.length === 0 ? (
            <div className="ofs-empty">لا توجد ايتمات مطابقة للبحث</div>
          ) : (
            <div className="ofs-table-wrap">
              <table className="ofs-table">
                <thead>
                  <tr>
                    <th>#</th>
                    <th>الايتم</th>
                    <th>الشركة</th>
                    <th className="num">ستوك الجرد</th>
                    <th className="num">مبيع</th>
                    <th className="num">بونص / فري</th>
                    <th className="num">إرجاع</th>
                    <th className="num">الرصيد الحالي</th>
                    <th>الحالة</th>
                    <th className="num">يكفي</th>
                    <th className="num">أقرب انتهاء</th>
                    <th className="num">قيمة الرصيد</th>
                  </tr>
                </thead>
                <tbody>
                  {groups
                    ? groups.map(([co, list]) => {
                        const s = list.reduce((a, i) => ({ st: a.st + i.stockQty, so: a.so + i.sold, f: a.f + i.free, r: a.r + i.returned, c: a.c + i.current, v: a.v + (i.value ?? 0) }), { st: 0, so: 0, f: 0, r: 0, c: 0, v: 0 });
                        return (
                          <Fragment key={co}>
                            <tr className="ofs-group">
                              <td colSpan={3}><bdi>{co}</bdi> <span>· {list.length} ايتم</span></td>
                              <td className="num">{fmt(s.st)}</td>
                              <td className="num">{fmt(s.so)}</td>
                              <td className="num">{fmt(s.f)}</td>
                              <td className="num">{fmt(s.r)}</td>
                              <td className="num"><N v={s.c} /></td>
                              <td colSpan={3} />
                              <td className="num">{fmtMoney(s.v)}</td>
                            </tr>
                            {list.map((i, k) => renderRow(i, k))}
                          </Fragment>
                        );
                      })
                    : visible.map((i, k) => renderRow(i, k))}
                </tbody>
                <tfoot>
                  <tr>
                    <td colSpan={3}>المجموع · {visible.length} ايتم</td>
                    <td className="num">{fmt(visTotals.stockQty)}</td>
                    <td className="num">{fmt(visTotals.sold)}</td>
                    <td className="num">{fmt(visTotals.free)}</td>
                    <td className="num">{fmt(visTotals.returned)}</td>
                    <td className="num"><N v={visTotals.current} /></td>
                    <td colSpan={3} />
                    <td className="num">{fmtMoney(visTotals.value)}</td>
                  </tr>
                </tfoot>
              </table>
            </div>
          )}

          {(data?.unmatched.length ?? 0) > 0 && (
            <div className="ofs-unmatched">
              <button className="ofs-unmatched-head" onClick={() => setShowUnmatched(v => !v)}>
                <span>⚠ {data!.unmatched.length} ايتم عليه حركة في ملفات المكتب لكنه غير موجود في هذا الجرد</span>
                <span>{showUnmatched ? 'إخفاء' : 'عرض'}</span>
              </button>
              {showUnmatched && (
                <>
                  <p className="ofs-muted">قد يكون الاسم مكتوباً بشكل مختلف بين ملف المبيعات وملف الستوك، أو أنّ الايتم غير مخزّن في مخزن المكتب. هذه الكميات لا تُطرح من أي ايتم.</p>
                  <table className="ofs-mini">
                    <thead><tr><th>الايتم في ملف المبيعات</th><th className="num">مبيع</th><th className="num">بونص/فري</th><th className="num">إرجاع</th></tr></thead>
                    <tbody>
                      {data!.unmatched.map((u, k) => (
                        <tr key={k}><td>{u.itemName}</td><td className="num">{fmt(u.sold)}</td><td className="num">{fmt(u.free)}</td><td className="num">{fmt(u.returned)}</td></tr>
                      ))}
                    </tbody>
                  </table>
                </>
              )}
            </div>
          )}

          <p className="ofs-foot">
            الرصيد الحالي = ستوك الجرد − (المبيع + البونص والفري والتعويض) + الإرجاع، من ملفات مبيع المكتب منذ {fmtDate(snap.movementFrom)}.
            الصف بلا قيمة يُعدّ بونص/فري/تعويض. «يكفي» = الرصيد ÷ معدل الخروج اليومي منذ تاريخ الحركة.
            المتبقي لكل وجبة تقديري: الخارج يُسحب من الوجبة الأقرب انتهاءً أولاً.
          </p>
        </>
      )}

      {showFiles && data && <FilesModal files={data.files} custom={fileIds != null} onApply={applyFiles} onClose={() => setShowFiles(false)} />}
      {showUpload && <UploadModal authH={authH} onClose={() => setShowUpload(false)} onSaved={() => { setShowUpload(false); setSnapshotId(null); load(); }} />}
    </div>
  );
}

// ── تفاصيل الايتم: الوجبات + الحركة اليومية ──────────────────────────────────
function ItemDetail({ item, snapshotId, fileIds, authH }: { item: StockItem; snapshotId: number | null; fileIds: number[] | null; authH: () => Record<string, string> }) {
  const [days, setDays] = useState<DayMove[] | null>(null);
  const [err, setErr] = useState('');
  useEffect(() => {
    const q = new URLSearchParams({ key: item.key });
    if (snapshotId) q.set('snapshotId', String(snapshotId));
    if (fileIds) q.set('fileIds', fileIds.join(','));
    fetch(`${API}/api/office-stock/item?${q}`, { headers: authH() })
      .then(r => r.json().then(j => { if (!r.ok) throw new Error(j.error); setDays(j.data.days); }))
      .catch(e => setErr(e.message || 'فشل التحميل'));
  }, [item.key, snapshotId, fileIds, authH]);

  const now = Date.now();
  return (
    <div className="ofs-detail">
      <div className="ofs-detail-col">
        <h4>الوجبات ({item.batches.length})</h4>
        <table className="ofs-mini">
          <thead><tr><th>الوجبة</th><th className="num">كمية الجرد</th><th className="num">المتبقي التقديري</th><th className="num">الانتهاء</th></tr></thead>
          <tbody>
            {item.batches.map((b, k) => {
              const d = b.expiryDate ? Math.round((Date.parse(b.expiryDate) - now) / 86400000) : null;
              return (
                <tr key={k} className={b.remaining <= 0 ? 'ofs-spent' : ''}>
                  <td className="ofs-mono">{b.batchNo ?? '—'}</td>
                  <td className="num">{fmt(b.qty)}</td>
                  <td className="num"><b><N v={b.remaining} /></b></td>
                  <td className="num">
                    <span className={d != null && d <= 90 ? (d < 0 ? 'ofs-red' : 'ofs-amber') : ''}>{expiryLabel(b.expiryDate)}</span>
                    {d != null && d <= 90 && <small className="ofs-muted"> {d < 0 ? 'منتهي' : `${d} يوم`}</small>}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
        <div className="ofs-facts">
          <span>السعر 1: <b>{fmt(item.price1)}</b></span>
          <span>السعر 2: <b>{fmt(item.price2)}</b></span>
          <span>معدل الخروج: <b>{fmt(item.avgDaily, 1)}</b> / يوم</span>
          {item.consumedPct != null && <span>استُهلك: <b>{fmt(item.consumedPct, 1)}%</b></span>}
        </div>
      </div>
      <div className="ofs-detail-col">
        <h4>الحركة منذ الجرد</h4>
        {err ? <div className="ofs-err">{err}</div> : days == null ? <div className="ofs-muted">جاري التحميل…</div> : days.length === 0 ? (
          <div className="ofs-muted">لا حركة على هذا الايتم في ملفات المكتب المحددة.</div>
        ) : (
          <div className="ofs-days">
            <table className="ofs-mini">
              <thead><tr><th>اليوم</th><th className="num">مبيع</th><th className="num">بونص/فري</th><th className="num">إرجاع</th><th>الزبائن</th></tr></thead>
              <tbody>
                {days.map(d => (
                  <tr key={d.date}>
                    <td>{fmtDate(d.date)}</td>
                    <td className="num">{d.sold ? fmt(d.sold) : '—'}</td>
                    <td className="num">{d.free ? fmt(d.free) : '—'}</td>
                    <td className="num">{d.returned ? fmt(d.returned) : '—'}</td>
                    <td className="ofs-cust" title={d.customers.join('، ')}>{d.customers.slice(0, 2).join('، ')}{d.customerCount > 2 ? ` +${d.customerCount - 2}` : ''}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}

// ── اختيار ملفات الحركة ─────────────────────────────────────────────────────
function FilesModal({ files, custom, onApply, onClose }: { files: OfficeFile[]; custom: boolean; onApply: (ids: number[] | null) => void; onClose: () => void }) {
  const [sel, setSel] = useState<Set<number>>(() => new Set(files.filter(f => f.selected).map(f => f.id)));
  const toggle = (id: number) => setSel(s => { const n = new Set(s); if (n.has(id)) n.delete(id); else n.add(id); return n; });
  return (
    <div className="ofs-overlay" onClick={onClose}>
      <div className="ofs-modal" onClick={e => e.stopPropagation()}>
        <div className="ofs-modal-head"><h3>ملفات الحركة</h3><button onClick={onClose}>✕</button></div>
        <p className="ofs-muted">ملفات مبيع وإرجاع المكتب التي تُطرح منها الكميات. ملفات ميركاتو واللكوديشن غير مشمولة لأنها مبيع مذاخر ولا تخرج من مخزن المكتب.</p>
        {files.length === 0 ? <div className="ofs-empty">لا توجد ملفات مبيع للمكتب في حسابك</div> : (
          <div className="ofs-files">
            {files.map(f => (
              <label key={f.id} className={`ofs-file-row ${sel.has(f.id) ? 'on' : ''}`}>
                <input type="checkbox" checked={sel.has(f.id)} onChange={() => toggle(f.id)} />
                <div>
                  <div className="ofs-file-name">{f.name}</div>
                  <div className="ofs-muted">
                    {f.isCumulative ? 'ملف تراكمي · ' : ''}{f.fileType === 'returns' ? 'إرجاع · ' : ''}{fmt(f.rows)} صف · {fmtDate(f.uploadedAt)}
                  </div>
                </div>
              </label>
            ))}
          </div>
        )}
        <div className="ofs-modal-foot">
          {custom && <button className="ofs-btn ofs-btn-ghost" onClick={() => onApply(null)}>رجوع للملفات المفعّلة</button>}
          <span className="ofs-spacer" />
          <button className="ofs-btn" onClick={onClose}>إلغاء</button>
          <button className="ofs-btn ofs-btn-primary" onClick={() => onApply([...sel])}>تطبيق ({sel.size})</button>
        </div>
      </div>
    </div>
  );
}

// ── رفع جرد جديد: قراءة → معاينة → حفظ ──────────────────────────────────────
function UploadModal({ authH, onClose, onSaved }: { authH: () => Record<string, string>; onClose: () => void; onSaved: () => void }) {
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const [res, setRes] = useState<ExtractResult | null>(null);
  const [stockDate, setStockDate] = useState('');
  const [movementFrom, setMovementFrom] = useState('');
  const [note, setNote] = useState('');
  const [drag, setDrag] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);

  const read = async (file: File) => {
    setBusy(true); setErr(''); setRes(null);
    try {
      const fd = new FormData(); fd.append('file', file);
      const r = await fetch(`${API}/api/office-stock/extract`, { method: 'POST', headers: authH(), body: fd });
      const j = await r.json();
      if (!r.ok) throw new Error(j.error || 'تعذّرت القراءة');
      setRes(j.data); setStockDate(j.data.stockDate); setMovementFrom(j.data.movementFrom);
    } catch (e: any) { setErr(e.message); }
    finally { setBusy(false); }
  };

  const save = async () => {
    if (!res) return;
    setBusy(true); setErr('');
    try {
      const r = await fetch(`${API}/api/office-stock/snapshots`, {
        method: 'POST', headers: { ...authH(), 'Content-Type': 'application/json' },
        body: JSON.stringify({ fileName: res.fileName, lines: res.lines, stockDate, movementFrom, note }),
      });
      const j = await r.json();
      if (!r.ok) throw new Error(j.error || 'فشل الحفظ');
      onSaved();
    } catch (e: any) { setErr(e.message); setBusy(false); }
  };

  return (
    <div className="ofs-overlay" onClick={() => !busy && onClose()}>
      <div className="ofs-modal ofs-modal-wide" onClick={e => e.stopPropagation()}>
        <div className="ofs-modal-head"><h3>رفع جرد ستوك المكتب</h3><button onClick={onClose} disabled={busy}>✕</button></div>
        {!res ? (
          <div
            className={`ofs-drop ${drag ? 'on' : ''}`}
            onClick={() => inputRef.current?.click()}
            onDragOver={e => { e.preventDefault(); setDrag(true); }}
            onDragLeave={() => setDrag(false)}
            onDrop={e => { e.preventDefault(); setDrag(false); const f = e.dataTransfer.files?.[0]; if (f) read(f); }}
          >
            <input ref={inputRef} type="file" accept=".xlsx,.xls,.csv" hidden onChange={e => { const f = e.target.files?.[0]; if (f) read(f); e.target.value = ''; }} />
            <div className="ofs-drop-icon">⬆</div>
            <b>{busy ? 'جاري القراءة…' : 'اسحب ملف الستوك هنا أو اضغط للاختيار'}</b>
            <span className="ofs-muted">Excel من سستم المكتب: رقم المادة · المادة · Price1 · Price2 · BatchNo · الكمية · تاريخ الانتهاء</span>
          </div>
        ) : (
          <>
            <div className="ofs-preview-file">{res.fileName}</div>
            <div className="ofs-preview-kpis">
              <div><b>{fmt(res.summary.items)}</b><span>ايتم</span></div>
              <div><b>{fmt(res.summary.lines)}</b><span>وجبة</span></div>
              <div><b>{fmt(res.summary.companies.length)}</b><span>شركة</span></div>
              <div><b>{fmt(res.summary.totalQty)}</b><span>مجموع الكميات</span></div>
            </div>
            <div className="ofs-preview-cos">
              {res.summary.companies.map(c => <span key={c.name}>{c.name} <small>{c.items} ايتم · {fmt(c.qty)}</small></span>)}
            </div>
            {(res.skipped > 0 || res.summary.noExpiry > 0) && (
              <div className="ofs-note">
                {res.skipped > 0 && <>أُهمل {res.skipped} صف بلا ايتم أو كمية. </>}
                {res.summary.noExpiry > 0 && <>{res.summary.noExpiry} وجبة بلا تاريخ انتهاء.</>}
              </div>
            )}
            <div className="ofs-form">
              <label>تاريخ الجرد
                <input type="date" value={stockDate} onChange={e => {
                  setStockDate(e.target.value);
                  const d = new Date(e.target.value); if (!isNaN(+d)) setMovementFrom(new Date(+d + 86400000).toISOString().slice(0, 10));
                }} />
              </label>
              <label>احتساب الحركة من
                <input type="date" value={movementFrom} onChange={e => setMovementFrom(e.target.value)} />
                <small>المبيع والإرجاع من هذا اليوم فصاعداً يُطرح/يُضاف. الافتراضي اليوم التالي للجرد.</small>
              </label>
              <label className="full">ملاحظة (اختياري)
                <input value={note} onChange={e => setNote(e.target.value)} placeholder="مثال: جرد نهاية الأسبوع" />
              </label>
            </div>
          </>
        )}
        {err && <div className="ofs-err ofs-err-box">{err}</div>}
        <div className="ofs-modal-foot">
          {res && <button className="ofs-btn ofs-btn-ghost" onClick={() => setRes(null)} disabled={busy}>ملف آخر</button>}
          <span className="ofs-spacer" />
          <button className="ofs-btn" onClick={onClose} disabled={busy}>إلغاء</button>
          {res && <button className="ofs-btn ofs-btn-primary" onClick={save} disabled={busy || !stockDate}>{busy ? 'جاري الحفظ…' : 'حفظ الجرد'}</button>}
        </div>
      </div>
    </div>
  );
}

const CSS = `
.ofs-root { padding: 18px; max-width: 1440px; margin: 0 auto; font-family: inherit; color: #0f172a;
  --ofs-line: #e2e8f0; --ofs-soft: #f8fafc; --ofs-ink2: #475569; --ofs-mute: #94a3b8; --ofs-brand: #1e3a8a; --ofs-brand2: #2563eb; }
.ofs-head { display: flex; gap: 14px; align-items: center; justify-content: space-between; flex-wrap: wrap;
  background: linear-gradient(135deg, #0f1f4d 0%, #1e3a8a 100%); color: #fff; border-radius: 16px; padding: 14px 18px; margin-bottom: 14px; }
.ofs-head-main { min-width: 0; flex: 1 1 340px; }
.ofs-head-title { display: flex; align-items: center; gap: 10px; min-width: 0; }
.ofs-pill { background: rgba(255,255,255,.16); border: 1px solid rgba(255,255,255,.25); padding: 3px 10px; border-radius: 999px; font-size: 12.5px; font-weight: 700; white-space: nowrap; }
.ofs-file { font-weight: 800; font-size: 15.5px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; direction: ltr; text-align: right; }
.ofs-head-meta { display: flex; gap: 8px; align-items: center; flex-wrap: wrap; font-size: 12.5px; color: #c7d2fe; margin-top: 6px; }
.ofs-from { display: inline-flex; align-items: center; gap: 6px; }
.ofs-from input { background: rgba(255,255,255,.12); color: #fff; border: 1px solid rgba(255,255,255,.3); border-radius: 8px; padding: 3px 6px; font-family: inherit; font-size: 12.5px; color-scheme: dark; }
.ofs-head-actions { display: flex; gap: 8px; flex-wrap: wrap; align-items: center; }
.ofs-head .ofs-btn { background: rgba(255,255,255,.1); color: #fff; border-color: rgba(255,255,255,.28); }
.ofs-head .ofs-btn:hover { background: rgba(255,255,255,.18); }
.ofs-head .ofs-btn-primary { background: #fff; color: #1e3a8a; border-color: #fff; }
.ofs-head .ofs-btn-primary:hover { background: #e0e7ff; }
.ofs-head .ofs-select { background: rgba(255,255,255,.1); color: #fff; border-color: rgba(255,255,255,.28); }
.ofs-head .ofs-select option { color: #0f172a; }
.ofs-btn { border: 1.5px solid var(--ofs-line); background: #fff; color: #1e293b; border-radius: 10px; padding: 0 14px; min-height: 38px; font-weight: 700; font-size: 13.5px; cursor: pointer; font-family: inherit; display: inline-flex; align-items: center; gap: 6px; white-space: nowrap; }
.ofs-btn:hover { background: var(--ofs-soft); }
.ofs-btn:disabled { opacity: .55; cursor: default; }
.ofs-btn-primary { background: var(--ofs-brand2); border-color: var(--ofs-brand2); color: #fff; }
.ofs-btn-primary:hover { background: #1d4ed8; }
.ofs-btn-ghost { background: transparent; }
.ofs-count { background: rgba(255,255,255,.22); border-radius: 999px; padding: 0 7px; font-size: 12px; }
.ofs-select { border: 1.5px solid var(--ofs-line); background: #fff; border-radius: 10px; padding: 0 10px; min-height: 38px; font-family: inherit; font-size: 13.5px; color: #1e293b; max-width: 100%; }
.ofs-link { background: none; border: none; color: var(--ofs-brand2); font-weight: 700; cursor: pointer; font-family: inherit; text-decoration: underline; padding: 0; }

.ofs-kpis { display: grid; grid-template-columns: repeat(5, minmax(0,1fr)) minmax(0,1.5fr); gap: 10px; margin-bottom: 12px; }
.ofs-kpi { background: #fff; border: 1px solid var(--ofs-line); border-radius: 14px; padding: 12px 14px; display: flex; flex-direction: column; gap: 3px; min-width: 0; }
.ofs-kpi-label { font-size: 12px; color: #64748b; font-weight: 700; }
.ofs-kpi b { font-size: 22px; font-weight: 800; color: #0f172a; font-variant-numeric: tabular-nums; }
.ofs-kpi-sub { font-size: 11.5px; color: var(--ofs-mute); }
.ofs-kpi-out b { color: #b91c1c; }
.ofs-kpi-in b { color: #047857; }
.ofs-kpi-main { background: #eff6ff; border-color: #bfdbfe; }
.ofs-kpi-main b { color: var(--ofs-brand); }
.ofs-alerts { display: flex; flex-direction: column; gap: 4px; margin-top: 2px; }
.ofs-alerts button { display: flex; align-items: center; gap: 7px; background: none; border: none; padding: 2px 0; cursor: pointer; font-family: inherit; font-size: 12.5px; color: var(--ofs-ink2); text-align: right; }
.ofs-alerts button:hover { color: #0f172a; }
.ofs-alerts button b { font-size: 13px; margin-inline-start: auto; }
.ofs-alerts i { width: 8px; height: 8px; border-radius: 50%; display: inline-block; }
.ofs-alerts i.out { background: #dc2626; } .ofs-alerts i.low { background: #f59e0b; } .ofs-alerts i.exp { background: #ea580c; }

.ofs-note { background: #f1f5f9; border: 1px solid var(--ofs-line); color: var(--ofs-ink2); border-radius: 10px; padding: 8px 12px; font-size: 12.5px; margin-bottom: 10px; line-height: 1.7; }
.ofs-note.warn { background: #fffbeb; border-color: #fde68a; color: #92400e; }

.ofs-toolbar { display: flex; gap: 8px; flex-wrap: wrap; align-items: center; margin-bottom: 10px; }
.ofs-search { flex: 1 1 300px; display: flex; align-items: center; gap: 8px; background: #fff; border: 1.5px solid var(--ofs-line); border-radius: 11px; padding: 0 12px; min-height: 40px; color: var(--ofs-mute); }
.ofs-search:focus-within { border-color: #93c5fd; box-shadow: 0 0 0 3px #dbeafe; }
.ofs-search input { flex: 1; border: none; outline: none; font-family: inherit; font-size: 14px; background: transparent; color: #0f172a; min-width: 0; }
.ofs-search button { background: none; border: none; color: var(--ofs-mute); cursor: pointer; font-size: 13px; }
.ofs-toggle { display: inline-flex; align-items: center; gap: 6px; font-size: 13px; font-weight: 600; color: var(--ofs-ink2); cursor: pointer; white-space: nowrap; }

.ofs-seg { display: flex; gap: 6px; flex-wrap: wrap; align-items: center; margin-bottom: 12px; }
.ofs-seg button { border: 1.5px solid var(--ofs-line); background: #fff; color: #334155; border-radius: 999px; padding: 5px 12px; font-size: 13px; font-weight: 600; cursor: pointer; font-family: inherit; }
.ofs-seg button span { background: #f1f5f9; color: #64748b; border-radius: 999px; padding: 0 7px; margin-inline-start: 4px; font-size: 11.5px; }
.ofs-seg button.on { border-color: var(--ofs-brand2); background: #eff6ff; color: var(--ofs-brand); }
.ofs-seg button.on span { background: var(--ofs-brand2); color: #fff; }
.ofs-spin { font-size: 12px; color: var(--ofs-mute); }

.ofs-table-wrap { background: #fff; border: 1px solid var(--ofs-line); border-radius: 14px; overflow: auto; max-height: calc(100vh - 220px); }
.ofs-table { width: 100%; border-collapse: separate; border-spacing: 0; font-size: 13.5px; }
.ofs-table th { text-align: right; background: #f8fafc; color: #64748b; font-weight: 700; font-size: 12px; padding: 10px 10px; border-bottom: 1px solid var(--ofs-line); white-space: nowrap; position: sticky; top: 0; z-index: 2; }
.ofs-table td { padding: 8px 10px; border-bottom: 1px solid #f1f5f9; vertical-align: middle; }
.ofs-table .num { text-align: left; font-variant-numeric: tabular-nums; white-space: nowrap; }
.ofs-row { cursor: pointer; }
.ofs-row:hover td { background: #f8fbff; }
.ofs-row.is-open td { background: #eff6ff; }
.ofs-idx { color: var(--ofs-mute); font-size: 11.5px; width: 30px; }
.ofs-item { display: flex; align-items: center; gap: 8px; min-width: 220px; }
.ofs-caret { color: var(--ofs-mute); transition: transform .15s; display: inline-block; font-weight: 800; }
.ofs-caret.on { transform: rotate(-90deg); color: var(--ofs-brand2); }
.ofs-item-name { font-weight: 700; color: #0f172a; direction: ltr; text-align: right; }
.ofs-item-sub { font-size: 11.5px; color: var(--ofs-mute); }
.ofs-co { background: #eef2ff; color: #3730a3; font-weight: 700; font-size: 12px; padding: 2px 8px; border-radius: 6px; white-space: nowrap; }
.ofs-neg { color: #b91c1c; } .ofs-pos { color: #047857; }
.ofs-dim { color: #cbd5e1; }
.ofs-cur-wrap { display: flex; flex-direction: column; align-items: flex-end; gap: 4px; }
.ofs-cur b { font-size: 14px; }
.ofs-bar { width: 84px; height: 5px; background: #e2e8f0; border-radius: 999px; overflow: hidden; display: block; }
.ofs-bar-fill { display: block; height: 100%; border-radius: 999px; background: #10b981; }
.ofs-bar-fill.low { background: #f59e0b; } .ofs-bar-fill.out { background: #dc2626; }
.ofs-badge { font-size: 11.5px; font-weight: 700; padding: 2px 9px; border-radius: 999px; white-space: nowrap; }
.ofs-badge.ok { background: #ecfdf5; color: #047857; }
.ofs-badge.low { background: #fffbeb; color: #b45309; }
.ofs-badge.out { background: #fef2f2; color: #b91c1c; }
.ofs-red { color: #dc2626; font-weight: 700; } .ofs-amber { color: #c2410c; font-weight: 700; }
.ofs-money { color: var(--ofs-ink2); }
.ofs-group td { background: #f1f5f9; font-weight: 800; color: #1e293b; border-bottom: 1px solid var(--ofs-line); position: sticky; top: 37px; z-index: 1; }
.ofs-group td span { font-weight: 600; color: #64748b; font-size: 12px; margin-inline-start: 6px; }
.ofs-table tfoot td { background: #0f1f4d; color: #fff; font-weight: 800; position: sticky; bottom: 0; border: none; }
.ofs-detail-row > td { background: #f8fbff; padding: 0; }
.ofs-detail { display: grid; grid-template-columns: 1fr 1fr; gap: 18px; padding: 14px 18px 18px; border-bottom: 2px solid #dbeafe; cursor: default; }
.ofs-detail h4 { margin: 0 0 8px; font-size: 13px; color: var(--ofs-brand); }
.ofs-detail-col { min-width: 0; }
.ofs-mini { width: 100%; border-collapse: collapse; font-size: 12.5px; background: #fff; border: 1px solid var(--ofs-line); border-radius: 10px; overflow: hidden; }
.ofs-mini th { background: #f8fafc; color: #64748b; font-weight: 700; text-align: right; padding: 6px 9px; border-bottom: 1px solid var(--ofs-line); }
.ofs-mini td { padding: 6px 9px; border-bottom: 1px solid #f1f5f9; }
.ofs-mini .num { text-align: left; font-variant-numeric: tabular-nums; }
.ofs-mini tr.ofs-spent td { color: var(--ofs-mute); text-decoration: line-through; }
.ofs-mono { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; direction: ltr; text-align: right; }
.ofs-facts { display: flex; gap: 14px; flex-wrap: wrap; margin-top: 10px; font-size: 12.5px; color: var(--ofs-ink2); }
.ofs-days { max-height: 300px; overflow: auto; border-radius: 10px; }
.ofs-cust { color: var(--ofs-ink2); max-width: 220px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }

.ofs-unmatched { margin-top: 14px; background: #fff; border: 1px solid #fde68a; border-radius: 14px; padding: 10px 14px; }
.ofs-unmatched-head { width: 100%; display: flex; justify-content: space-between; gap: 10px; background: none; border: none; cursor: pointer; font-family: inherit; font-weight: 700; color: #92400e; font-size: 13.5px; padding: 2px 0; text-align: right; }
.ofs-foot { font-size: 12px; color: var(--ofs-mute); line-height: 1.8; margin-top: 12px; }
.ofs-muted { color: var(--ofs-mute); font-size: 12.5px; line-height: 1.7; }
.ofs-empty { text-align: center; padding: 50px 10px; color: var(--ofs-mute); background: var(--ofs-soft); border: 1.5px dashed var(--ofs-line); border-radius: 14px; }
.ofs-err { color: #dc2626; }
.ofs-err-box { background: #fef2f2; border: 1px solid #fecaca; padding: 8px 12px; border-radius: 10px; margin-top: 10px; font-size: 13px; }
.ofs-onboard { text-align: center; background: #fff; border: 1px solid var(--ofs-line); border-radius: 16px; padding: 46px 20px; }
.ofs-onboard-icon { font-size: 42px; }
.ofs-onboard h3 { margin: 8px 0; color: #0f172a; }
.ofs-onboard p { color: var(--ofs-ink2); font-size: 13.5px; line-height: 1.9; max-width: 560px; margin: 0 auto 16px; }

.ofs-overlay { position: fixed; inset: 0; background: rgba(15,23,42,.5); z-index: 1000; display: flex; align-items: center; justify-content: center; padding: 16px; }
.ofs-modal { background: #fff; border-radius: 16px; width: 100%; max-width: 560px; max-height: 90vh; overflow: auto; padding: 18px; box-shadow: 0 24px 60px rgba(15,23,42,.3); }
.ofs-modal-wide { max-width: 720px; }
.ofs-modal-head { display: flex; justify-content: space-between; align-items: center; margin-bottom: 10px; }
.ofs-modal-head h3 { margin: 0; font-size: 17px; color: #0f172a; }
.ofs-modal-head button { background: none; border: none; font-size: 16px; cursor: pointer; color: #64748b; }
.ofs-modal-foot { display: flex; gap: 8px; align-items: center; margin-top: 14px; flex-wrap: wrap; }
.ofs-spacer { flex: 1; }
.ofs-files { display: flex; flex-direction: column; gap: 6px; margin-top: 8px; }
.ofs-file-row { display: flex; gap: 10px; align-items: flex-start; border: 1.5px solid var(--ofs-line); border-radius: 10px; padding: 9px 12px; cursor: pointer; }
.ofs-file-row.on { border-color: #93c5fd; background: #eff6ff; }
.ofs-file-row input { margin-top: 4px; }
.ofs-file-name { font-weight: 700; font-size: 13.5px; }
.ofs-drop { border: 2px dashed #cbd5e1; border-radius: 14px; padding: 40px 16px; text-align: center; cursor: pointer; display: flex; flex-direction: column; gap: 8px; align-items: center; background: var(--ofs-soft); }
.ofs-drop.on, .ofs-drop:hover { border-color: var(--ofs-brand2); background: #eff6ff; }
.ofs-drop-icon { width: 46px; height: 46px; border-radius: 50%; background: #dbeafe; color: var(--ofs-brand2); display: flex; align-items: center; justify-content: center; font-size: 20px; font-weight: 800; }
.ofs-preview-file { font-weight: 800; direction: ltr; text-align: right; margin-bottom: 10px; }
.ofs-preview-kpis { display: grid; grid-template-columns: repeat(4, 1fr); gap: 8px; margin-bottom: 10px; }
.ofs-preview-kpis div { background: var(--ofs-soft); border: 1px solid var(--ofs-line); border-radius: 10px; padding: 8px; text-align: center; display: flex; flex-direction: column; }
.ofs-preview-kpis b { font-size: 18px; color: var(--ofs-brand); }
.ofs-preview-kpis span { font-size: 11.5px; color: #64748b; }
.ofs-preview-cos { display: flex; flex-wrap: wrap; gap: 6px; margin-bottom: 12px; max-height: 120px; overflow: auto; }
.ofs-preview-cos span { background: #eef2ff; color: #3730a3; font-weight: 700; font-size: 12px; padding: 3px 9px; border-radius: 8px; }
.ofs-preview-cos small { color: #6366f1; font-weight: 500; margin-inline-start: 4px; }
.ofs-form { display: grid; grid-template-columns: 1fr 1fr; gap: 12px; }
.ofs-form label { display: flex; flex-direction: column; gap: 5px; font-size: 13px; font-weight: 700; color: #334155; }
.ofs-form label.full { grid-column: 1 / -1; }
.ofs-form input { border: 1.5px solid var(--ofs-line); border-radius: 9px; padding: 8px 10px; font-family: inherit; font-size: 14px; }
.ofs-form small { font-weight: 500; color: var(--ofs-mute); font-size: 11.5px; }

@media (max-width: 1100px) {
  .ofs-kpis { grid-template-columns: repeat(3, minmax(0,1fr)); }
}
@media (max-width: 760px) {
  .ofs-root { padding: 10px; }
  .ofs-kpis { grid-template-columns: repeat(2, minmax(0,1fr)); }
  .ofs-kpi-alerts { grid-column: 1 / -1; }
  .ofs-kpi b { font-size: 19px; }
  .ofs-head-actions { width: 100%; }
  .ofs-head-actions .ofs-select { flex: 1 1 100%; }
  .ofs-table-wrap { max-height: none; overflow: visible; background: transparent; border: none; }
  .ofs-table thead { display: none; }
  .ofs-table, .ofs-table tbody, .ofs-table tfoot { display: block; }
  .ofs-table tr.ofs-row { display: grid; grid-template-columns: 1fr 1fr; gap: 2px 12px; background: #fff; border: 1px solid var(--ofs-line); border-radius: 12px; padding: 10px 12px; margin-bottom: 8px; }
  .ofs-table tr.ofs-row td { border: none; padding: 3px 0; background: transparent !important; display: flex; justify-content: space-between; gap: 8px; font-size: 13px; }
  .ofs-table tr.ofs-row td[data-label]::before { content: attr(data-label); color: var(--ofs-mute); font-size: 11.5px; font-weight: 600; }
  .ofs-table tr.ofs-row td.ofs-item { grid-column: 1 / -1; min-width: 0; justify-content: flex-start; }
  .ofs-table tr.ofs-row td.ofs-item::before { display: none; }
  .ofs-idx { display: none !important; }
  .ofs-cur-wrap { align-items: flex-end; }
  .ofs-group, .ofs-group td { display: block; position: static; border-radius: 10px; margin: 10px 0 6px; }
  .ofs-group td:not(:first-child) { display: none; }
  .ofs-table tfoot tr { display: flex; flex-wrap: wrap; gap: 10px; background: #0f1f4d; border-radius: 12px; padding: 10px 12px; }
  .ofs-table tfoot td { position: static; padding: 0; }
  .ofs-table tfoot td:empty { display: none; }
  .ofs-detail-row, .ofs-detail-row > td { display: block; }
  .ofs-detail { grid-template-columns: 1fr; padding: 10px; border-radius: 12px; margin: -4px 0 10px; border: 1px solid #dbeafe; }
  .ofs-form { grid-template-columns: 1fr; }
  .ofs-preview-kpis { grid-template-columns: repeat(2, 1fr); }
}
`;
