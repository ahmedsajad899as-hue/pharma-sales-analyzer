/**
 * صفحة «رصيد المذاخر» — تتبّع نفاد الستوك وتنبيه إعادة الطلبية.
 *
 *   المتبقي = آخر ستوك افتتاحي مرفوع + التعزيزات الداخلة − المبيع الخارج
 *
 * صفحة Stock تعرض لقطة ساكنة؛ هذه الصفحة تضيف البُعد الزمني: كل ما يخرج من
 * المذخر يُنقص الرصيد، وكل تعزيز يزيده، وإعادة رفع الستوك تصفّر الأزواج الواردة
 * فيه وحدها. الحساب كله في الخادم (server/modules/stock-ledger).
 *
 * التصفية بنفس تسلسل صفحة «ستوك المذاخر»: الشركة الرئيسية (تيم المدير) ←
 * المحافظة ← المذاخر داخلها ← الشركة ← الايتم، في لوحة واحدة تُطبَّق على
 * الأرصدة والتنبيهات معاً. ربط الرصيد بالتيم = الايتمات المخصَّصة لكل مدير
 * (UserItemAssignment) وحدها — لا يُستنتج من ملكية الشركة.
 */

import { useState, useEffect, useMemo, useCallback, useRef } from 'react';
import * as XLSX from 'xlsx';
import { useAuth } from '../context/AuthContext';
import { Icon } from '../config/icons';
import type { IconName } from '../config/icons';
import StockMovementImportModal, { isPendingEmpty } from '../components/StockMovementImportModal';
import type { PendingMatches, StockNameChoices } from '../components/StockMovementImportModal';
import { getAuthToken } from '../lib/authStorage';

const API = import.meta.env.VITE_API_URL || '';

function authHeaders(): Record<string, string> {
  const t = getAuthToken();
  return t ? { Authorization: `Bearer ${t}` } : {};
}

// ── الأنواع ────────────────────────────────────────────────────
interface Balance {
  warehouseId: number; warehouse: string; region: string;
  itemKey: string; itemName: string; companyName: string | null;
  /** تيمات المكتب (حسابات مدراء الشركات) المخصَّص لها هذا الايتم — فارغة = غير مصنّف */
  teamIds: number[];
  opening: number; openingAt: string | null;
  inQty: number; outQty: number; remaining: number;
  pctLeft: number | null; lastMovementAt: string | null;
}
type Severity = 'out' | 'critical' | 'low';
interface AlertItem {
  itemKey: string; itemName: string; companyName: string | null; teamIds: number[];
  opening: number; inQty: number; outQty: number; remaining: number;
  suggestedQty: number; pctLeft: number; lastMovementAt: string | null;
  severity: Severity;
}
interface AlertGroup {
  warehouseId: number; warehouse: string; region: string;
  items: AlertItem[]; counts: Record<Severity, number>; total: number;
}
interface AlertsData {
  groups: AlertGroup[];
  totals: Record<Severity, number>;
  totalItems: number;
}
interface Unmatched {
  created: { name: string; region: string; suggestions: { name: string; region: string }[] }[];
  fuzzyLinked: { raw: string; matchedTo: string }[];
  itemsWithoutBaseline: { itemName: string; warehouse: string; region: string; qty: number }[];
  healed?: { name: string; region: string }[];
  /** دفعات «تلقائي»: مذاخر وردت في ملفات المبيعات ولم تُطابَق مع مذاخر الستوك */
  unmatchedWarehouses?: { name: string; region: string | null; qty: number; kind: 'in' | 'out' }[];
}
interface Batch {
  id: number; kind: 'baseline' | 'in' | 'out'; name: string;
  movementDate: string; rowCount: number; uploadedAt: string;
  unmatched: Unmatched | null;
  /** own=false → دفعة رفعها موظف مكتب يقرأ المدير دفتره (ownerName اسمه) */
  own: boolean; ownerName: string | null;
  /** دفعة مسحوبة تلقائياً من ملفات المبيعات المرفوعة — تُعاد بناؤها ذاتياً، لا تُحذف يدوياً */
  auto?: boolean;
}
interface StockFile { id: number; name: string; uploadedAt: string }
/** شريحة «الشركة الرئيسية» = تيم مكتب (حساب مدير شركة) معروض باسم شركته الرئيسية */
interface Team { id: number; name: string; managerName: string }
/** عدّادات تشرح سبب فراغ جدول الأرصدة — total = كل أرصدة الحساب قبل تطبيق نطاق
 *  شركات/ايتمات الستوك، hiddenByScope = كم منها حجبه ذلك النطاق. sharedLedger =
 *  الأرصدة المعروضة اتحاد دفاتر موظفي المكتب مع دفتر المستخدم. teams = شرائح
 *  الشركة الرئيسية (فارغة لغير الأدوار المكتبية). */
interface BalancesMeta {
  total: number; hiddenByScope: number; movements: number;
  sharedLedger?: boolean; ledgerOwners?: string[]; teams?: Team[];
}
/** فلتر الشركة الرئيسية: الكل / تيم بعينه / غير المصنّف فقط */
type TeamFilter = 'all' | 'none' | number;
/** مراجعة معلَّقة بانتظار تأكيد المستخدم لأسماء مشكوك فيها — مصدرها إما ملف
 *  مرفوع (صفوفه تعود من extract ويجب إعادة إرسالها عند الحفظ) أو ملف Stock
 *  محفوظ سلفاً على الخادم (يُعاد قراءته عند الحفظ فلا حاجة لصفوفه هنا). */
type PendingReview =
  | { source: 'file'; kind: 'baseline' | 'in' | 'out'; movementDate: string; fileName: string; rows: unknown[]; pending: PendingMatches; label: string }
  | { source: 'stock-file'; salesDataFileId: number; movementDate: string; pending: PendingMatches; label: string };
interface Movement {
  id: number; qty: number; direction: 'baseline' | 'in' | 'out'; movementDate: string;
  itemName: string; batch: { id: number; name: string; kind: string };
  rawRow?: string | null;
}
/** وصف مصدر حركة تلقائية: الصيدلية/رقم الطلبية/الملف */
function movementSource(m: Movement): string {
  if (!m.rawRow) return m.batch?.name ?? '';
  try {
    const r = JSON.parse(m.rawRow);
    if (!r?.auto) return m.batch?.name ?? '';
    const parts = [
      r.ret ? 'إرجاع' : '',
      r.pharmacy ? `ص. ${r.pharmacy}` : '',
      r.area ? r.area : '',
      r.orderNo ? `طلبية ${r.orderNo}` : '',
      `ملف: ${r.file}`,
    ].filter(Boolean);
    return parts.join(' · ');
  } catch { return m.batch?.name ?? ''; }
}

/** صف مجرَّد تُطبَّق عليه لوحة التصفية — رصيد أو بند تنبيه (مع مذخره) */
interface FilterRow {
  warehouseId: number; region: string; itemKey: string; itemName: string;
  companyName: string | null; teamIds: number[]; warehouse: string;
}
interface Filters {
  team: TeamFilter;
  regions: Set<string>;
  warehouses: Set<number>;
  companies: Set<string>;
  items: Set<string>;
  terms: string[];
}
type FilterLevel = 'team' | 'region' | 'warehouse' | 'company' | 'item' | 'search';
const LEVELS: FilterLevel[] = ['team', 'region', 'warehouse', 'company', 'item', 'search'];

/** يطبّق الفلاتر حتى مستوى معيّن (exclusive) — لحساب عدّادات كل قسم في اللوحة
 *  بحسب ما فوقه فقط، كما في صفحة «ستوك المذاخر» (المذاخر تتبع المحافظة…). */
function passes(r: FilterRow, f: Filters, upTo: FilterLevel | null = null): boolean {
  for (const lvl of LEVELS) {
    if (lvl === upTo) return true;
    switch (lvl) {
      case 'team':
        if (f.team === 'none' ? r.teamIds.length > 0 : f.team !== 'all' && !r.teamIds.includes(f.team)) return false;
        break;
      case 'region':
        if (f.regions.size && !f.regions.has(r.region)) return false;
        break;
      case 'warehouse':
        if (f.warehouses.size && !f.warehouses.has(r.warehouseId)) return false;
        break;
      case 'company':
        if (f.companies.size && !f.companies.has(r.companyName ?? '')) return false;
        break;
      case 'item':
        if (f.items.size && !f.items.has(r.itemKey)) return false;
        break;
      case 'search':
        if (f.terms.length) {
          const h = `${r.itemName} ${r.warehouse} ${r.companyName ?? ''} ${r.region}`.toLowerCase();
          if (!f.terms.every(t => h.includes(t))) return false;
        }
        break;
    }
  }
  return true;
}

// ── ثوابت العرض ────────────────────────────────────────────────
// النوع والحالة يُعرضان بشارات (badge) من نظام التصميم — بلا ألوان هاردكود.
const KIND_META: Record<'baseline' | 'in' | 'out', { label: string; badge: string; icon: IconName }> = {
  baseline: { label: 'افتتاحي', badge: 'badge--blue',  icon: 'import' },
  in:       { label: 'تعزيز',   badge: 'badge--green', icon: 'uploadSales' },
  out:      { label: 'مبيع',    badge: 'badge--red',   icon: 'uploadReturns' },
};

const SEV_META: Record<Severity, { label: string; badge: string; color: string }> = {
  out:      { label: 'نفد',   badge: 'badge--red sl-badge--solid', color: 'var(--c-danger)' },
  critical: { label: 'حرج',   badge: 'badge--red',                 color: 'var(--c-danger)' },
  low:      { label: 'منخفض', badge: 'badge--gray',                color: 'var(--c-text-secondary)' },
};

const todayISO = () => new Date().toISOString().slice(0, 10);
const fmtNum = (n: number) => Number(n).toLocaleString('en');
const fmtDate = (v: string | null) => {
  if (!v) return '—';
  const d = new Date(v);
  return isNaN(d.getTime()) ? '—' : `${d.getDate()}/${d.getMonth() + 1}/${d.getFullYear()}`;
};
const toggleIn = <T,>(s: Set<T>, v: T) => { const n = new Set(s); if (n.has(v)) n.delete(v); else n.add(v); return n; };
const countBy = <K,>(rows: FilterRow[], key: (r: FilterRow) => K) => {
  const m = new Map<K, number>();
  for (const r of rows) { const k = key(r); m.set(k, (m.get(k) ?? 0) + 1); }
  return m;
};

export default function StockLedgerPage() {
  const { user, hasFeature } = useAuth();
  const userId = user?.id ?? 0;

  const [tab, setTab] = useState<'balances' | 'alerts' | 'batches'>('balances');
  const [showHelp, setShowHelp] = useState(false);
  const [balances, setBalances] = useState<Balance[]>([]);
  const [balMeta, setBalMeta] = useState<BalancesMeta | null>(null);
  const [alerts, setAlerts] = useState<AlertsData | null>(null);
  const [batches, setBatches] = useState<Batch[]>([]);
  const [stockFiles, setStockFiles] = useState<StockFile[]>([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState<string | null>(null);
  const [err, setErr] = useState('');
  const [msg, setMsg] = useState('');
  const [review, setReview] = useState<PendingReview | null>(null);

  // عتبات التنبيه — محفوظة لكل مستخدم على حدة (نفس نمط رادار النقص في صفحة Stock)
  const [pct, setPct] = useState(20);
  const [qtyT, setQtyT] = useState(10);
  useEffect(() => {
    if (!userId) return;
    try {
      const p = localStorage.getItem(`sl_pct_u${userId}`);
      const q = localStorage.getItem(`sl_qty_u${userId}`);
      if (p !== null) setPct(Number(p) || 0);
      if (q !== null) setQtyT(Number(q) || 0);
    } catch { /* تخزين غير متاح */ }
  }, [userId]);
  useEffect(() => {
    if (!userId) return;
    try {
      localStorage.setItem(`sl_pct_u${userId}`, String(pct));
      localStorage.setItem(`sl_qty_u${userId}`, String(qtyT));
    } catch { /* تخزين غير متاح */ }
  }, [userId, pct, qtyT]);

  // ── لوحة التصفية (مشتركة بين الأرصدة والتنبيهات) ──
  const [fTeam, setFTeam] = useState<TeamFilter>('all');
  const [fRegions, setFRegions] = useState<Set<string>>(new Set());
  const [fWarehouses, setFWarehouses] = useState<Set<number>>(new Set());
  const [fCompanies, setFCompanies] = useState<Set<string>>(new Set());
  const [fItems, setFItems] = useState<Set<string>>(new Set());
  const [search, setSearch] = useState('');
  const [onlyAlerting, setOnlyAlerting] = useState(false);

  // ── تحميل البيانات ───────────────────────────────────────────
  // فشل التحميل كان يُبتلَع بصمت: j.success=false يترك المصفوفة فارغة فتظهر رسالة
  // «لا توجد أرصدة بعد» وكأن الحساب فارغ، بينما الخادم أرجع خطأ فعلياً.
  const loadBalances = useCallback(async () => {
    const r = await fetch(`${API}/api/stock-ledger/balances`, { headers: authHeaders() });
    const j = await r.json();
    if (!j.success) throw new Error(j.error || 'تعذّر تحميل الأرصدة');
    setBalances(j.data);
    setBalMeta(j.meta ?? null);
  }, []);

  const loadAlerts = useCallback(async () => {
    const r = await fetch(`${API}/api/stock-ledger/alerts?pct=${pct}&qty=${qtyT}`, { headers: authHeaders() });
    const j = await r.json();
    if (!j.success) throw new Error(j.error || 'تعذّر تحميل التنبيهات');
    setAlerts(j.data);
  }, [pct, qtyT]);

  const loadBatches = useCallback(async () => {
    const [b, f] = await Promise.all([
      fetch(`${API}/api/stock-ledger/batches`, { headers: authHeaders() }).then(r => r.json()),
      fetch(`${API}/api/stock-ledger/stock-files`, { headers: authHeaders() }).then(r => r.json()),
    ]);
    if (b.success) setBatches(b.data);
    if (f.success) setStockFiles(f.data);
  }, []);

  const reloadAll = useCallback(async () => {
    setLoading(true); setErr('');
    // الأرصدة/التنبيهات تُزامن أولاً مع ملفات المبيعات، ثم تُقرأ الدفعات (لتظهر التلقائية محدّثة)
    try { await Promise.all([loadBalances(), loadAlerts()]); await loadBatches(); }
    catch (e: any) { setErr(e.message || 'تعذّر تحميل البيانات'); }
    finally { setLoading(false); }
  }, [loadBalances, loadAlerts, loadBatches]);

  useEffect(() => { reloadAll(); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, []);
  useEffect(() => { loadAlerts().catch((e: any) => setErr(e.message || 'تعذّر تحميل التنبيهات')); }, [pct, qtyT, loadAlerts]);

  // ── التصفية ──────────────────────────────────────────────────
  const teams = balMeta?.teams ?? [];
  const filters = useMemo<Filters>(() => ({
    team: fTeam, regions: fRegions, warehouses: fWarehouses, companies: fCompanies, items: fItems,
    terms: search.trim().toLowerCase().split(/\s+/).filter(Boolean),
  }), [fTeam, fRegions, fWarehouses, fCompanies, fItems, search]);

  // بنود التنبيه بصيغة FilterRow (تحمل مذخرها ومحافظتها من مجموعتها)
  const alertRows = useMemo(() => (alerts?.groups ?? []).flatMap(g => g.items.map(it => ({
    ...it, warehouseId: g.warehouseId, warehouse: g.warehouse, region: g.region,
  }))), [alerts]);

  const alertsView = useMemo<AlertsData | null>(() => {
    if (!alerts) return null;
    const totals: Record<Severity, number> = { out: 0, critical: 0, low: 0 };
    const groups = alerts.groups.map(g => {
      const items = g.items.filter(it => passes({ ...it, warehouseId: g.warehouseId, warehouse: g.warehouse, region: g.region }, filters));
      const counts: Record<Severity, number> = { out: 0, critical: 0, low: 0 };
      for (const it of items) { counts[it.severity]++; totals[it.severity]++; }
      return { ...g, items, counts, total: items.length };
    }).filter(g => g.items.length);
    return { groups, totals, totalItems: totals.out + totals.critical + totals.low };
  }, [alerts, filters]);

  const alertingKeys = useMemo(() => {
    const s = new Set<string>();
    for (const r of alertRows) s.add(`${r.warehouseId}|${r.itemKey}`);
    return s;
  }, [alertRows]);

  const filtered = useMemo(() => balances.filter(b =>
    passes(b, filters) && (!onlyAlerting || alertingKeys.has(`${b.warehouseId}|${b.itemKey}`))),
  [balances, filters, onlyAlerting, alertingKeys]);

  // لوحة التصفية تُبنى من مصدر التبويب الحالي (الأرصدة أو بنود التنبيه)
  const panelSource: FilterRow[] = tab === 'alerts' ? alertRows : balances;

  const kpis = useMemo(() => ({
    warehouses: new Set(filtered.map(b => b.warehouseId)).size,
    pairs: filtered.length,
    remaining: filtered.reduce((s, b) => s + b.remaining, 0),
    alerts: alertsView?.totalItems ?? 0,
  }), [filtered, alertsView]);

  const anyFilter = fTeam !== 'all' || fRegions.size > 0 || fWarehouses.size > 0 || fCompanies.size > 0 || fItems.size > 0 || !!search.trim() || onlyAlerting;
  const clearFilters = () => {
    setFTeam('all'); setFRegions(new Set()); setFWarehouses(new Set());
    setFCompanies(new Set()); setFItems(new Set()); setSearch(''); setOnlyAlerting(false);
  };

  // ── العمليات ─────────────────────────────────────────────────
  const flash = (text: string) => { setMsg(text); setTimeout(() => setMsg(''), 6000); };

  const afterWrite = async (label: string, res: any) => {
    const u: Unmatched | null = res?.unmatched ?? null;
    const notes: string[] = [];
    if (u?.created?.length) notes.push(`${u.created.length} مذخر جديد`);
    if (u?.fuzzyLinked?.length) notes.push(`${u.fuzzyLinked.length} رُبط بالتشابه`);
    if (u?.itemsWithoutBaseline?.length) notes.push(`${u.itemsWithoutBaseline.length} ايتم بلا ستوك افتتاحي`);
    if (u?.healed?.length) notes.push(`صُححت منطقة ${u.healed.length} مذخر`);
    // ميركاتو (طلبيات): طلبيات مُحتسبة سابقاً أو لم يكتمل تجهيزها — لا تُعامَل كخطأ.
    const m = res?.mercato as { skippedAlready?: number; skippedNotReady?: number } | undefined;
    if (m?.skippedAlready) notes.push(`${m.skippedAlready} طلبية مُحتسبة سابقاً`);
    if (m?.skippedNotReady) notes.push(`${m.skippedNotReady} طلبية لم يكتمل تجهيزها بعد`);
    flash(`${label}: ${fmtNum(res?.rowCount ?? 0)} سطر${notes.length ? ' — للمراجعة: ' + notes.join('، ') : ''}`);
    await reloadAll();
  };

  const post = async (url: string, body: any, label: string, key: string) => {
    setBusy(key); setErr('');
    try {
      const r = await fetch(`${API}${url}`, {
        method: 'POST',
        headers: { ...authHeaders(), 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      const j = await r.json();
      if (!j.success) throw new Error(j.error || 'فشلت العملية');
      await afterWrite(label, j.data);
    } catch (e: any) { setErr(e.message); }
    finally { setBusy(null); }
  };

  // رفع ملف (حركة أو ستوك افتتاحي) على مرحلتين: استخراج+تصنيف أولاً (بلا حفظ)،
  // فإن وُجدت أسماء مشكوك فيها تُفتح نافذة التأكيد، وإلا يُحفظ مباشرة — تماماً
  // كنظام تأكيد الأسماء في «تحليل الزيارات».
  const postFile = async (file: File, kind: 'baseline' | 'in' | 'out', date: string, label: string) => {
    setBusy('upload'); setErr('');
    try {
      const fd = new FormData();
      fd.append('file', file);
      fd.append('kind', kind);
      fd.append('movementDate', date);
      const r = await fetch(`${API}/api/stock-ledger/movements/extract`, {
        method: 'POST', headers: authHeaders(), body: fd,
      });
      const j = await r.json();
      if (!j.success) throw new Error(j.error || 'فشل رفع الملف');
      const { rows, pending, fileName } = j.data;
      if (isPendingEmpty(pending)) {
        await commitFileRows(kind, date, rows, fileName, label, emptyChoices());
      } else {
        setReview({ source: 'file', kind, movementDate: date, fileName, rows, pending, label });
        setBusy(null);
      }
    } catch (e: any) { setErr(e.message); setBusy(null); }
  };

  const emptyChoices = (): StockNameChoices => ({ warehouseChoices: [], itemChoices: [], companyChoices: [] });

  const commitFileRows = async (
    kind: 'baseline' | 'in' | 'out', date: string, rows: unknown[], fileName: string, label: string, choices: StockNameChoices,
  ) => {
    setBusy('upload'); setErr('');
    try {
      const r = await fetch(`${API}/api/stock-ledger/movements/commit`, {
        method: 'POST',
        headers: { ...authHeaders(), 'Content-Type': 'application/json' },
        body: JSON.stringify({ kind, movementDate: date, rows, fileName, ...choices }),
      });
      const j = await r.json();
      if (!j.success) throw new Error(j.error || 'فشل الحفظ');
      await afterWrite(label, j.data);
      setReview(null);
    } catch (e: any) { setErr(e.message); }
    finally { setBusy(null); }
  };

  const extractBaselineFromStock = async (fileId: number, date: string) => {
    setBusy('baseline'); setErr('');
    try {
      const r = await fetch(`${API}/api/stock-ledger/baseline/from-stock-file/extract`, {
        method: 'POST',
        headers: { ...authHeaders(), 'Content-Type': 'application/json' },
        body: JSON.stringify({ salesDataFileId: fileId }),
      });
      const j = await r.json();
      if (!j.success) throw new Error(j.error || 'فشلت معاينة الملف');
      const { pending } = j.data;
      if (isPendingEmpty(pending)) {
        await commitBaselineFromStock(fileId, date, emptyChoices());
      } else {
        setReview({ source: 'stock-file', salesDataFileId: fileId, movementDate: date, pending, label: 'استُورد الستوك الافتتاحي' });
        setBusy(null);
      }
    } catch (e: any) { setErr(e.message); setBusy(null); }
  };

  const commitBaselineFromStock = async (fileId: number, date: string, choices: StockNameChoices) => {
    setBusy('baseline'); setErr('');
    try {
      const r = await fetch(`${API}/api/stock-ledger/baseline/from-stock-file`, {
        method: 'POST',
        headers: { ...authHeaders(), 'Content-Type': 'application/json' },
        body: JSON.stringify({ salesDataFileId: fileId, movementDate: date, ...choices }),
      });
      const j = await r.json();
      if (!j.success) throw new Error(j.error || 'فشل الاستيراد');
      await afterWrite('استُورد الستوك الافتتاحي', j.data);
      setReview(null);
    } catch (e: any) { setErr(e.message); }
    finally { setBusy(null); }
  };

  const confirmReview = (choices: StockNameChoices) => {
    if (!review) return;
    if (review.source === 'file') commitFileRows(review.kind, review.movementDate, review.rows, review.fileName, review.label, choices);
    else commitBaselineFromStock(review.salesDataFileId, review.movementDate, choices);
  };

  // إعادة سحب التعزيز والمبيع من ملفات المبيعات بالقوة (عادةً يتم تلقائياً عند فتح الصفحة)
  const resyncSales = async () => {
    setBusy('resync'); setErr('');
    try {
      const r = await fetch(`${API}/api/stock-ledger/recompute`, { method: 'POST', headers: authHeaders() });
      const j = await r.json();
      if (!j.success) throw new Error(j.error || 'فشل السحب');
      flash('سُحب التعزيز والمبيع من ملفات المبيعات وأُعيد حساب الأرصدة');
      await reloadAll();
    } catch (e: any) { setErr(e.message); }
    finally { setBusy(null); }
  };

  const deleteBatch = async (b: Batch) => {
    if (!confirm(`حذف «${b.name}» (${fmtNum(b.rowCount)} سطر)؟ ستُعاد حسبة الأرصدة المتأثرة.`)) return;
    setBusy(`del-${b.id}`); setErr('');
    try {
      const r = await fetch(`${API}/api/stock-ledger/batches/${b.id}`, { method: 'DELETE', headers: authHeaders() });
      const j = await r.json();
      if (!j.success) throw new Error(j.error || 'فشل الحذف');
      flash('حُذفت الدفعة وأُعيد حساب الأرصدة');
      await reloadAll();
    } catch (e: any) { setErr(e.message); }
    finally { setBusy(null); }
  };

  const TABS: { id: 'balances' | 'alerts' | 'batches'; label: string; icon: IconName; count?: number }[] = [
    { id: 'balances', label: 'الأرصدة',   icon: 'netBalance' },
    { id: 'alerts',   label: 'التنبيهات', icon: 'alert', count: alertsView?.totalItems ?? 0 },
    { id: 'batches',  label: 'الدفعات',   icon: 'folder' },
  ];

  return (
    <div className="sl-page" dir="rtl">
      {err && <div className="alert alert--error sl-alert"><Icon name="warning" size={14} /> {err}</div>}
      {msg && <div className="alert alert--success sl-alert"><Icon name="check" size={14} /> {msg}</div>}

      {/* ── شريط المؤشرات ── */}
      <div className="sl-kpis">
        <Kpi label="المذاخر" value={fmtNum(kpis.warehouses)} />
        <Kpi label="مذخر × ايتم" value={fmtNum(kpis.pairs)} />
        <Kpi label="مجموع المتبقي" value={fmtNum(Math.round(kpis.remaining))} />
        <Kpi label="تحتاج طلبية" value={fmtNum(kpis.alerts)} danger={kpis.alerts > 0} />
        <div className="sl-kpis-note">
          {balMeta?.sharedLedger && balMeta.ledgerOwners?.length
            ? <span title="مدير المكتب / HR / مدير الشركة يقرؤون دفتر موظف المكتب مباشرةً — نفس الأرقام في كل الحسابات، وأي رفع من هنا يُكتب في الدفتر نفسه">دفتر المكتب (رفع: {balMeta.ledgerOwners.join('، ')}) · </span>
            : null}
          المتبقي = الافتتاحي + التعزيز − المبيع
          <button className="sl-link-btn" onClick={() => setShowHelp(h => !h)}>{showHelp ? 'إخفاء الشرح ▲' : 'من أين تأتي الأرقام؟ ▼'}</button>
        </div>
      </div>
      {showHelp && <SourcesHelp />}

      {/* ── التبويبات + التحديث ── */}
      <div className="sl-bar">
        <div className="tabs">
          {TABS.map(t => (
            (t.id !== 'alerts' || hasFeature('stock_ledger_alerts')) && (
              <button key={t.id} className={`tab ${tab === t.id ? 'tab--active' : ''}`} onClick={() => setTab(t.id)}>
                <Icon name={t.icon} size={14} /> {t.label}
                {t.count ? <span className="sl-tab-count">{t.count}</span> : null}
              </button>
            )
          ))}
        </div>
        <div style={{ display: 'flex', gap: 6 }}>
          <button className="btn btn--secondary btn--sm" onClick={resyncSales} disabled={loading || busy === 'resync'}
            title="يعيد سحب التعزيز (مبيعات المكتب للمذاخر) والمبيع (طلبيات ميركاتو) من ملفات المبيعات المرفوعة — يتم تلقائياً عند فتح الصفحة">
            <Icon name="uploadSales" size={13} className={busy === 'resync' ? 'sl-spin' : undefined} /> سحب من ملفات المبيعات
          </button>
          <button className="btn btn--secondary btn--sm" onClick={reloadAll} disabled={loading} title="إعادة تحميل الأرصدة والتنبيهات">
            <Icon name="refresh" size={13} className={loading ? 'sl-spin' : undefined} /> تحديث
          </button>
        </div>
      </div>

      {/* ── لوحة التصفية: الشركة الرئيسية ← المحافظة ← المذخر ← الشركة ← الايتم ── */}
      {!loading && tab !== 'batches' && (balances.length > 0 || alertRows.length > 0) && (
        <FilterPanel
          source={panelSource} filters={filters} teams={teams}
          setTeam={setFTeam}
          toggleRegion={(r) => { setFRegions(s => toggleIn(s, r)); setFWarehouses(new Set()); }}
          clearRegions={() => { setFRegions(new Set()); setFWarehouses(new Set()); }}
          toggleWarehouse={(id) => setFWarehouses(s => toggleIn(s, id))}
          clearWarehouses={() => setFWarehouses(new Set())}
          toggleCompany={(c) => setFCompanies(s => toggleIn(s, c))}
          clearCompanies={() => setFCompanies(new Set())}
          toggleItem={(k) => setFItems(s => toggleIn(s, k))}
          clearItems={() => setFItems(new Set())}
          search={search} setSearch={setSearch}
          anyFilter={anyFilter} clearAll={clearFilters}
          resultCount={tab === 'alerts' ? (alertsView?.totalItems ?? 0) : filtered.length}
        />
      )}

      {loading && <div className="sl-empty">جارٍ التحميل…</div>}

      {!loading && tab === 'balances' && (
        <BalancesTab
          rows={filtered} hasAnyBalances={balances.length > 0} meta={balMeta}
          onlyAlerting={onlyAlerting} setOnlyAlerting={setOnlyAlerting}
          alertingKeys={alertingKeys}
          canExport={hasFeature('stock_ledger_export')}
          anyFilter={anyFilter}
        />
      )}

      {!loading && tab === 'alerts' && hasFeature('stock_ledger_alerts') && (
        <AlertsTab
          data={alertsView} pct={pct} setPct={setPct} qty={qtyT} setQty={setQtyT}
          canExport={hasFeature('stock_ledger_export')}
        />
      )}

      {!loading && tab === 'batches' && (
        <BatchesTab
          batches={batches} stockFiles={stockFiles} busy={busy}
          onBaselineFromStock={extractBaselineFromStock}
          onUpload={postFile}
          onManual={(kind, date, rows) =>
            post('/api/stock-ledger/movements/manual', { kind, movementDate: date, rows }, 'أُضيفت الحركة', 'manual')}
          onDelete={deleteBatch}
          canBaseline={hasFeature('stock_ledger_baseline')}
          canUpload={hasFeature('stock_ledger_movement_upload')}
          canManual={hasFeature('stock_ledger_manual')}
          canDelete={hasFeature('stock_ledger_delete')}
        />
      )}

      {review && (
        <StockMovementImportModal
          pending={review.pending}
          busy={busy === 'upload' || busy === 'baseline'}
          onCancel={() => setReview(null)}
          onConfirm={confirmReview}
        />
      )}
    </div>
  );
}

/** خلية مؤشر واحدة — رقم فوق تسمية، بلا أيقونة ملوّنة ولا بطاقة مستقلة */
function Kpi({ label, value, danger }: { label: string; value: string; danger?: boolean }) {
  return (
    <div className="sl-kpi">
      <div className={`sl-kpi-value${danger ? ' sl-kpi-value--danger' : ''}`}>{value}</div>
      <div className="sl-kpi-label">{label}</div>
    </div>
  );
}

// ═══════════════════════════════════════════════════════════════
//  لوحة التصفية — نفس تسلسل صفحة «ستوك المذاخر»
// ═══════════════════════════════════════════════════════════════

function Chip({ active, onClick, label, count, title, small }: {
  active: boolean; onClick: () => void; label: string; count?: number; title?: string; small?: boolean;
}) {
  return (
    <button
      className={`filter-chip${small ? ' filter-chip--sm' : ''}${active ? ' filter-chip--active' : ''}${count === 0 ? ' sl-chip--empty' : ''}`}
      onClick={onClick} title={title}
    >
      {label}
      {count !== undefined && <span className="sl-chip-count">{fmtNum(count)}</span>}
    </button>
  );
}

function FilterSection({ icon, label, selected, onClear, children }: {
  icon: IconName; label: string; selected?: number; onClear?: () => void; children: React.ReactNode;
}) {
  return (
    <div className="sl-sec">
      <div className="sl-sec-head">
        <span className="sl-sec-label"><Icon name={icon} size={12} /> {label}</span>
        {!!selected && <span className="sl-sec-count">{selected} محدد</span>}
        {!!selected && onClear && (
          <button className="sl-sec-clear" onClick={onClear}>مسح <Icon name="close" size={9} /></button>
        )}
      </div>
      {children}
    </div>
  );
}

function FilterPanel(p: {
  source: FilterRow[]; filters: Filters; teams: Team[];
  setTeam: (t: TeamFilter) => void;
  toggleRegion: (r: string) => void; clearRegions: () => void;
  toggleWarehouse: (id: number) => void; clearWarehouses: () => void;
  toggleCompany: (c: string) => void; clearCompanies: () => void;
  toggleItem: (k: string) => void; clearItems: () => void;
  search: string; setSearch: (v: string) => void;
  anyFilter: boolean; clearAll: () => void;
  resultCount: number;
}) {
  const f = p.filters;
  const [showItems, setShowItems] = useState(false);
  const [itemQuery, setItemQuery] = useState('');

  // عدّادات كل قسم محسوبة بما فوقه فقط
  const teamCounts = useMemo(() => {
    const m = new Map<number | 'none', number>();
    for (const r of p.source) {
      if (!passes(r, { ...f, team: 'all' })) continue;
      if (!r.teamIds.length) m.set('none', (m.get('none') ?? 0) + 1);
      for (const t of r.teamIds) m.set(t, (m.get(t) ?? 0) + 1);
    }
    return m;
  }, [p.source, f]);

  const afterTeam = useMemo(() => p.source.filter(r => passes(r, f, 'region')), [p.source, f]);
  const regionCounts = useMemo(() => countBy(afterTeam, r => r.region), [afterTeam]);
  const regions = useMemo(() => [...regionCounts.keys()].filter(Boolean).sort((a, b) => a.localeCompare(b, 'ar')), [regionCounts]);

  const afterRegion = useMemo(() => p.source.filter(r => passes(r, f, 'warehouse')), [p.source, f]);
  const warehousesByRegion = useMemo(() => {
    const m = new Map<string, Map<number, { name: string; count: number }>>();
    for (const r of afterRegion) {
      if (!m.has(r.region)) m.set(r.region, new Map());
      const w = m.get(r.region)!;
      const cur = w.get(r.warehouseId);
      if (cur) cur.count++; else w.set(r.warehouseId, { name: r.warehouse, count: 1 });
    }
    return m;
  }, [afterRegion]);

  const afterWarehouse = useMemo(() => p.source.filter(r => passes(r, f, 'company')), [p.source, f]);
  const companyCounts = useMemo(() => countBy(afterWarehouse, r => r.companyName ?? ''), [afterWarehouse]);
  const companies = useMemo(() => [...companyCounts.keys()].filter(Boolean).sort((a, b) => a.localeCompare(b, 'ar')), [companyCounts]);

  const afterCompany = useMemo(() => p.source.filter(r => passes(r, f, 'item')), [p.source, f]);
  const items = useMemo(() => {
    const m = new Map<string, { name: string; count: number }>();
    for (const r of afterCompany) {
      const cur = m.get(r.itemKey);
      if (cur) cur.count++; else m.set(r.itemKey, { name: r.itemName, count: 1 });
    }
    // المحدَّد يبقى ظاهراً حتى لو أخفاه فلتر أعلى
    for (const r of p.source) if (f.items.has(r.itemKey) && !m.has(r.itemKey)) m.set(r.itemKey, { name: r.itemName, count: 0 });
    return [...m.entries()].map(([key, v]) => ({ key, ...v })).sort((a, b) => a.name.localeCompare(b.name, 'ar'));
  }, [afterCompany, p.source, f.items]);
  const itemTerms = itemQuery.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const visibleItems = itemTerms.length ? items.filter(i => itemTerms.every(t => i.name.toLowerCase().includes(t))) : items;

  // اسم شركة رئيسية مكرَّر بين مديرَين يُميَّز باسم المدير
  const dupNames = useMemo(() => {
    const c = new Map<string, number>();
    for (const t of p.teams) c.set(t.name, (c.get(t.name) ?? 0) + 1);
    return c;
  }, [p.teams]);

  const showWarehouses = f.regions.size > 0;
  const multiRegion = f.regions.size > 1;

  return (
    <div className="sl-panel">
      {/* البحث */}
      <div className="sl-search">
        <Icon name="search" size={15} />
        <input
          value={p.search} onChange={e => p.setSearch(e.target.value)}
          placeholder="ابحث عن ايتم أو مذخر أو شركة… (أكثر من كلمة مفصولة بمسافة)"
        />
        {p.search && <button className="sl-search-x" onClick={() => p.setSearch('')} aria-label="مسح البحث"><Icon name="close" size={12} /></button>}
        <span className="sl-search-count">{fmtNum(p.resultCount)} نتيجة</span>
        {p.anyFilter && (
          <button className="btn btn--secondary btn--sm" onClick={p.clearAll} title="إلغاء كل الفلاتر">
            <Icon name="close" size={12} /> مسح الفلاتر
          </button>
        )}
      </div>

      {p.teams.length > 0 && (
        <FilterSection icon="navOrgStructure" label="الشركة الرئيسية">
          <div className="sl-chips">
            <Chip active={f.team === 'all'} onClick={() => p.setTeam('all')} label="الكل" />
            {p.teams.map(t => (
              <Chip
                key={t.id} active={f.team === t.id} onClick={() => p.setTeam(f.team === t.id ? 'all' : t.id)}
                label={(dupNames.get(t.name) ?? 0) > 1 ? `${t.name} · ${t.managerName}` : t.name}
                count={teamCounts.get(t.id) ?? 0}
                title={`${t.managerName} — الايتمات المخصَّصة له من صفحة «الايتمات»`}
              />
            ))}
            {(teamCounts.get('none') ?? 0) > 0 && (
              <Chip
                active={f.team === 'none'} onClick={() => p.setTeam(f.team === 'none' ? 'all' : 'none')}
                label="غير مخصَّص" count={teamCounts.get('none')}
                title="ايتمات لم تُخصَّص لأي مدير من صفحة «الايتمات» (أو غير مطابَقة بالكتالوج)"
              />
            )}
          </div>
        </FilterSection>
      )}

      <FilterSection icon="location" label="المحافظة" selected={f.regions.size} onClear={p.clearRegions}>
        <div className="sl-chips">
          <Chip active={!f.regions.size} onClick={p.clearRegions} label="الكل" />
          {regions.map(r => (
            <Chip key={r} active={f.regions.has(r)} onClick={() => p.toggleRegion(r)} label={r} count={regionCounts.get(r)} />
          ))}
        </div>
      </FilterSection>

      {showWarehouses && (
        <FilterSection icon="pharmacy" label="المذخر" selected={f.warehouses.size} onClear={p.clearWarehouses}>
          {[...f.regions].sort((a, b) => a.localeCompare(b, 'ar')).map(region => {
            const whs = [...(warehousesByRegion.get(region)?.entries() ?? [])].sort((a, b) => a[1].name.localeCompare(b[1].name, 'ar'));
            return (
              <div key={region} className="sl-wh-group">
                {multiRegion && <div className="sl-wh-region"><Icon name="location" size={10} /> {region}</div>}
                <div className="sl-chips">
                  {!multiRegion && <Chip small active={!f.warehouses.size} onClick={p.clearWarehouses} label="الكل" />}
                  {whs.map(([id, w]) => (
                    <Chip key={id} small active={f.warehouses.has(id)} onClick={() => p.toggleWarehouse(id)} label={w.name} count={w.count} />
                  ))}
                  {!whs.length && <span className="sl-hint">لا مذاخر ضمن الفلاتر الحالية</span>}
                </div>
              </div>
            );
          })}
        </FilterSection>
      )}

      {companies.length > 0 && (
        <FilterSection icon="navCommercial" label="الشركة" selected={f.companies.size} onClear={p.clearCompanies}>
          <div className="sl-chips">
            <Chip active={!f.companies.size} onClick={p.clearCompanies} label="الكل" />
            {companies.map(c => (
              <Chip key={c} active={f.companies.has(c)} onClick={() => p.toggleCompany(c)} label={c} count={companyCounts.get(c)} />
            ))}
          </div>
        </FilterSection>
      )}

      <div className="sl-sec">
        <div className="sl-sec-head">
          <button className={`sl-items-toggle${showItems || f.items.size ? ' sl-items-toggle--on' : ''}`} onClick={() => setShowItems(v => !v)}>
            <Icon name="drug" size={12} /> الايتمات
            {f.items.size
              ? <span className="sl-sec-count">{f.items.size} محدد</span>
              : <span className="sl-dim-sm">{fmtNum(items.length)} {showItems ? '▲' : '▼'}</span>}
          </button>
          {f.items.size > 0 && <button className="sl-sec-clear" onClick={p.clearItems}>مسح <Icon name="close" size={9} /></button>}
        </div>
        {showItems && (
          <>
            <input className="form-input sl-input sl-item-search" value={itemQuery} onChange={e => setItemQuery(e.target.value)} placeholder="فلترة الايتمات…" />
            <div className="sl-chips sl-chips--scroll">
              {visibleItems.map(i => (
                <Chip key={i.key} small active={f.items.has(i.key)} onClick={() => p.toggleItem(i.key)} label={i.name} count={i.count} />
              ))}
              {!visibleItems.length && <span className="sl-hint">لا توجد نتائج</span>}
            </div>
          </>
        )}
      </div>
    </div>
  );
}

// ═══════════════════════════════════════════════════════════════
//  تبويب الأرصدة
// ═══════════════════════════════════════════════════════════════

/**
 * سبب فراغ الجدول بدقة. كانت الرسالة واحدة دائماً («لا توجد أرصدة بعد — ابدأ
 * بالاستيراد») حتى حين تكون الأرصدة محسوبة فعلاً ويحجبها فلتر محلي أو نطاق
 * السوبر أدمن — فيُعاد الاستيراد مراراً بلا فائدة.
 */
function emptyReason(hasAnyBalances: boolean, meta: BalancesMeta | null): string {
  if (hasAnyBalances) return 'لا توجد أرصدة مطابقة للفلاتر الحالية — جرّب تعديلها أو «مسح الفلاتر».';
  if (meta && meta.hiddenByScope > 0) {
    return `محسوب ${fmtNum(meta.total)} رصيد لهذا الحساب، لكن نطاق شركات/ايتمات الستوك المحدّد له من لوحة السوبر أدمن يحجبها كلها — وسّع النطاق أو أفرغه (فارغ = بلا تقييد).`;
  }
  if (meta && meta.total === 0 && meta.movements > 0) {
    return `توجد ${fmtNum(meta.movements)} حركة مسجّلة لكن بلا أرصدة محسوبة — اضغط «تحديث»، وإن بقيت فارغة فأعد رفع الستوك الافتتاحي.`;
  }
  return 'لا توجد أرصدة بعد — ابدأ من تبويب «الدفعات» باستيراد الستوك الافتتاحي من ملف Stock.';
}
function BalancesTab(p: {
  rows: Balance[]; hasAnyBalances: boolean; meta: BalancesMeta | null;
  onlyAlerting: boolean; setOnlyAlerting: (v: boolean) => void;
  alertingKeys: Set<string>;
  canExport: boolean;
  anyFilter: boolean;
}) {
  const [limit, setLimit] = useState(200);
  const [history, setHistory] = useState<{ row: Balance; movements: Movement[] } | null>(null);
  useEffect(() => { setLimit(200); }, [p.rows]);

  // الترتيب: المحافظة ← المذخر ← الايتم (للتصدير)
  const rows = useMemo(() => [...p.rows].sort((a, b) =>
    a.region.localeCompare(b.region, 'ar') || a.warehouse.localeCompare(b.warehouse, 'ar') || a.itemName.localeCompare(b.itemName, 'ar')),
  [p.rows]);

  // ── مصفوفة: صف لكل ايتم × عمود لكل مذخر، الخانة = المتبقي ──
  const matrix = useMemo(() => {
    const whMap = new Map<number, { id: number; name: string; region: string }>();
    const itMap = new Map<string, { key: string; name: string; company: string | null; cells: Map<number, Balance>; total: number }>();
    for (const b of p.rows) {
      if (!whMap.has(b.warehouseId)) whMap.set(b.warehouseId, { id: b.warehouseId, name: b.warehouse, region: b.region });
      let it = itMap.get(b.itemKey);
      if (!it) { it = { key: b.itemKey, name: b.itemName, company: b.companyName, cells: new Map(), total: 0 }; itMap.set(b.itemKey, it); }
      it.cells.set(b.warehouseId, b);
      it.total += b.remaining;
    }
    const whs = [...whMap.values()].sort((a, b) => a.region.localeCompare(b.region, 'ar') || a.name.localeCompare(b.name, 'ar'));
    const items = [...itMap.values()].sort((a, b) =>
      (a.company ?? '').localeCompare(b.company ?? '', 'ar') || a.name.localeCompare(b.name, 'ar'));
    const colTotals = new Map<number, number>();
    for (const b of p.rows) colTotals.set(b.warehouseId, (colTotals.get(b.warehouseId) ?? 0) + b.remaining);
    const grand = p.rows.reduce((s, b) => s + b.remaining, 0);
    return { whs, items, colTotals, grand };
  }, [p.rows]);
  const singleWarehouse = matrix.whs.length === 1;

  const openHistory = async (row: Balance) => {
    const r = await fetch(
      `${API}/api/stock-ledger/warehouse/${row.warehouseId}/history?itemKey=${encodeURIComponent(row.itemKey)}`,
      { headers: authHeaders() });
    const j = await r.json();
    setHistory({ row, movements: j.success ? j.data : [] });
  };

  const exportXlsx = () => {
    const data = rows.map(b => ({
      'المحافظة': b.region, 'المذخر': b.warehouse, 'الشركة': b.companyName ?? '',
      'الايتم': b.itemName, 'الستوك الافتتاحي': b.opening, 'تاريخ الافتتاحي': fmtDate(b.openingAt),
      'تعزيزات ↑': b.inQty, 'مبيع ↓': b.outQty, 'المتبقي': b.remaining,
      'نسبة المتبقي %': b.pctLeft ?? '', 'آخر حركة': fmtDate(b.lastMovementAt),
    }));
    const ws = XLSX.utils.json_to_sheet(data);
    const wb = XLSX.utils.book_new();
    wb.Workbook = { Views: [{ RTL: true }] };
    XLSX.utils.book_append_sheet(wb, ws, 'أرصدة المذاخر');
    XLSX.writeFile(wb, `stock_balances_${todayISO()}.xlsx`);
  };

  return (
    <>
      <div className="sl-table-bar">
        <div className="sl-table-title">
          {singleWarehouse && rows.length
            ? <>{rows[0].warehouse} <span className="sl-dim-sm">— {rows[0].region}</span></>
            : 'أرصدة المذاخر'}
          <span className="sl-dim-sm"> · {fmtNum(matrix.items.length)} ايتم · {fmtNum(matrix.whs.length)} مذخر</span>
        </div>
        <div className="sl-actions">
          <button
            className={`filter-chip${p.onlyAlerting ? ' filter-chip--active' : ''}`}
            onClick={() => p.setOnlyAlerting(!p.onlyAlerting)}
            title="عرض ما يحتاج طلبية فقط"
          >
            <Icon name="alert" size={12} /> تحتاج طلبية فقط
          </button>
          {p.canExport && (
            <button className="btn btn--secondary btn--sm" onClick={exportXlsx} disabled={!rows.length} title="تصدير الأرصدة المعروضة إلى Excel">
              <Icon name="export" size={13} /> تصدير
            </button>
          )}
        </div>
      </div>

      {!rows.length ? (
        <div className="sl-empty">{emptyReason(p.hasAnyBalances, p.meta)}</div>
      ) : (
        <div className="table-wrapper sl-table-wrap sl-mx-wrap">
          <table className="sl-mx">
            <thead>
              <tr>
                <th className="sl-mx-idx">#</th>
                <th className="sl-mx-co">الشركة</th>
                <th className="sl-mx-item">الايتم</th>
                {matrix.whs.map(w => (
                  <th key={w.id} className="sl-mx-wh" title={`${w.name} — ${w.region}`}>
                    <span className="sl-mx-wh-name">{w.name}</span>
                    <span className="sl-mx-wh-reg">{w.region}</span>
                  </th>
                ))}
                <th className="sl-mx-total">المجموع</th>
              </tr>
            </thead>
            <tbody>
              {matrix.items.slice(0, limit).map((it, idx) => (
                <tr key={it.key}>
                  <td className="sl-mx-idx">{idx + 1}</td>
                  <td className="sl-mx-co">{it.company ?? '—'}</td>
                  <td className="sl-mx-item">{it.name}</td>
                  {matrix.whs.map(w => {
                    const b = it.cells.get(w.id);
                    if (!b) return <td key={w.id} className="sl-mx-cell sl-mx-cell--empty">—</td>;
                    const alerting = p.alertingKeys.has(`${b.warehouseId}|${b.itemKey}`);
                    const out = b.remaining <= 0;
                    return (
                      <td key={w.id}
                        className={`sl-mx-cell sl-mx-cell--click${out ? ' sl-mx-cell--out' : alerting ? ' sl-mx-cell--warn' : ''}`}
                        onClick={() => openHistory(b)}
                        title={`${w.name}\nالافتتاحي ${fmtNum(b.opening)} · تعزيز ${fmtNum(b.inQty)} · مبيع ${fmtNum(b.outQty)} · المتبقي ${fmtNum(b.remaining)}`}>
                        {fmtNum(b.remaining)}
                      </td>
                    );
                  })}
                  <td className={`sl-mx-total${it.total <= 0 ? ' sl-mx-total--neg' : ''}`}>{fmtNum(it.total)}</td>
                </tr>
              ))}
            </tbody>
            <tfoot>
              <tr>
                <td colSpan={3} className="sl-mx-foot-label">المجموع ({fmtNum(matrix.items.length)} ايتم)</td>
                {matrix.whs.map(w => <td key={w.id} className="sl-mx-cell sl-mx-foot">{fmtNum(matrix.colTotals.get(w.id) ?? 0)}</td>)}
                <td className="sl-mx-total">{fmtNum(matrix.grand)}</td>
              </tr>
            </tfoot>
          </table>
          <div className="sl-table-foot">
            <span>عرض {fmtNum(Math.min(limit, matrix.items.length))} من {fmtNum(matrix.items.length)} ايتم · {fmtNum(matrix.whs.length)} مذخر — الرقم = المتبقي، اضغطه لعرض الافتتاحي والتعزيز والمبيع والمتبقي</span>
            {limit < matrix.items.length && (
              <button className="btn btn--secondary btn--sm" onClick={() => setLimit(l => l + 200)}>عرض المزيد</button>
            )}
          </div>
        </div>
      )}

      {history && <HistoryModal data={history} onClose={() => setHistory(null)} />}
    </>
  );
}

/** شرح مصدر كل خانة في الصفحة */
function SourcesHelp() {
  const rows: [string, string][] = [
    ['الافتتاحي', 'آخر «ستوك افتتاحي» مستورد لهذا المذخر والايتم (تبويب الدفعات ← من ملف Stock بصفحة «ستوك المذاخر» أو ملف Excel). تاريخه هو نقطة البداية: أي تعزيز أو مبيع قبله لا يُحتسب.'],
    ['تعزيزات ↑', 'تُسحب تلقائياً من ملفات المكتب المرفوعة في «رفع المبيعات»: كل سطر زبونه مذخر (عمود التصنيف = «مذخر») يعني أن الشركة باعت للمذخر، فتدخل الكمية (+ البونص) إلى رصيده. إرجاع المذخر للمكتب يُطرح. يُضاف لها أي تعزيز رُفع يدوياً من تبويب الدفعات.'],
    ['مبيع ↓', 'يُسحب تلقائياً من ملفات ميركاتو المرفوعة (طلبيات تجهّزها المذاخر للصيدليات): المذخر = «اسم المذخر»، الكمية = الكمية + كمية البونص. تُحتسب الطلبية فقط حين تكون «جاهزة للتسليم» أو «تم التوصيل»، والمادة ليست «نعتذر عن التجهيز / غير متوفرة». يشمل مبيعات المذاخر المضافة يدوياً أو بصور الفواتير داخل ملف ميركاتو. إرجاع الصيدلية يُطرح. ويُضاف له ملف اللكوديشن كاملاً (مبيع مذاخر لم يدخل ميركاتو) — كل ما يُحفظ فيه يُحتسب، وأي مسح أو تعديل أو إضافة فيه ينعكس هنا مباشرة عند فتح الصفحة.'],
    ['المتبقي', 'الافتتاحي + التعزيزات − المبيع. هذا ما يُفترض أنه باقٍ فعلاً في المذخر.'],
    ['المتبقي %', 'المتبقي ÷ الافتتاحي. أحمر = قارب النفاد ← تحتاج طلبية (تبويب التنبيهات).'],
    ['آخر حركة', 'تاريخ آخر تعزيز أو مبيع لهذا الزوج.'],
  ];
  return (
    <div className="sl-review" style={{ marginBottom: 12 }}>
      <div className="sl-review-body">
        {rows.map(([k, v]) => (
          <div key={k} className="sl-review-line"><b>{k}:</b> <span className="sl-dim">{v}</span></div>
        ))}
        <div className="sl-review-line sl-dim">
          المطابقة: اسم المذخر في ملف المبيعات يُطابَق مع مذاخر الستوك (تطابق تام أو تشابه وحيد أو ربط محفوظ) — لا يُنشأ مذخر جديد من ملفات المبيعات، وغير المطابَق يظهر في «مراجعة غير المطابق» بتبويب الدفعات. السحب يتحدّث وحده عند رفع أو حذف أي ملف؛ زر «سحب من ملفات المبيعات» يفرضه يدوياً. اضغط اسم أي ايتم لترى كل حركة مع الصيدلية ورقم الطلبية والملف.
        </div>
      </div>
    </div>
  );
}

function HistoryModal({ data, onClose }: { data: { row: Balance; movements: Movement[] }; onClose: () => void }) {
  const { row, movements } = data;
  return (
    <div className="modal-overlay" onClick={onClose}>
      <div className="modal" style={{ maxWidth: 620 }} onClick={e => e.stopPropagation()}>
        <div className="modal-header">
          <div>
            <div style={{ fontWeight: 700 }}>{row.itemName}</div>
            <div className="sl-hint">{row.warehouse} — {row.region}</div>
          </div>
          <button className="btn-icon btn-icon--red" onClick={onClose}><Icon name="close" size={16} /></button>
        </div>
        <div className="modal-body">
          <div className="sl-kpis sl-kpis--modal">
            <Kpi label="الافتتاحي" value={fmtNum(row.opening)} />
            <Kpi label="تعزيزات" value={fmtNum(row.inQty)} />
            <Kpi label="مبيع" value={fmtNum(row.outQty)} />
            <Kpi label="المتبقي" value={fmtNum(row.remaining)} danger={row.remaining <= 0} />
          </div>
          <div className="table-wrapper sl-table-wrap sl-table-wrap--scroll">
            <table className="data-table sl-table">
              <thead><tr><th>التاريخ</th><th>النوع</th><th>الكمية</th><th>المصدر</th></tr></thead>
              <tbody>
                {movements.map(m => (
                  <tr key={m.id}>
                    <td className="sl-dim">{fmtDate(m.movementDate)}</td>
                    <td><span className={`badge ${KIND_META[m.direction].badge}`}>{KIND_META[m.direction].label}</span></td>
                    <td className="sl-strong">{fmtNum(m.qty)}</td>
                    <td className="sl-dim">{movementSource(m)}</td>
                  </tr>
                ))}
                {!movements.length && <tr><td colSpan={4} className="empty-row">لا حركات</td></tr>}
              </tbody>
            </table>
          </div>
        </div>
      </div>
    </div>
  );
}

// ═══════════════════════════════════════════════════════════════
//  تبويب التنبيهات
// ═══════════════════════════════════════════════════════════════
function AlertsTab(p: {
  data: AlertsData | null;
  pct: number; setPct: (v: number) => void;
  qty: number; setQty: (v: number) => void;
  canExport: boolean;
}) {
  const groups = p.data?.groups ?? [];

  const copyList = () => {
    const lines: string[] = [];
    for (const g of groups) {
      lines.push(`▪ ${g.warehouse} — ${g.region} (${g.total} ايتم)`);
      for (const it of g.items) {
        lines.push(`   • ${it.itemName}: متبقي ${fmtNum(it.remaining)} — يُقترح طلب ${fmtNum(it.suggestedQty)}`);
      }
      lines.push('');
    }
    navigator.clipboard.writeText(lines.join('\n'));
  };

  const exportXlsx = () => {
    const wb = XLSX.utils.book_new();
    wb.Workbook = { Views: [{ RTL: true }] };
    XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(groups.map(g => ({
      'المنطقة': g.region, 'المذخر': g.warehouse,
      'نفد': g.counts.out, 'حرج': g.counts.critical, 'منخفض': g.counts.low, 'المجموع': g.total,
    }))), 'ملخص المذاخر');
    const detail = groups.flatMap(g => g.items.map(it => ({
      'المنطقة': g.region, 'المذخر': g.warehouse, 'الشركة': it.companyName ?? '',
      'الايتم': it.itemName, 'الحالة': SEV_META[it.severity].label,
      'الافتتاحي': it.opening, 'تعزيزات': it.inQty, 'مبيع': it.outQty,
      'المتبقي': it.remaining, 'نسبة المتبقي %': it.pctLeft,
      'الكمية المقترحة للطلبية': it.suggestedQty, 'آخر حركة': fmtDate(it.lastMovementAt),
    })));
    XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(detail), 'تفصيل الطلبيات');
    XLSX.writeFile(wb, `reorder_alerts_${todayISO()}.xlsx`);
  };

  return (
    <>
      <div className="sl-filters">
        <div className="sl-field sl-field--xs">
          <label className="sl-label">أقل من % من الافتتاحي</label>
          <input className="form-input sl-input" type="number" min={0} max={100} value={p.pct}
            onChange={e => p.setPct(Math.max(0, Math.min(100, Number(e.target.value) || 0)))} />
        </div>
        <div className="sl-field sl-field--xs">
          <label className="sl-label">أو كمية أقل من</label>
          <input className="form-input sl-input" type="number" min={0} value={p.qty}
            onChange={e => p.setQty(Math.max(0, Number(e.target.value) || 0))} />
        </div>
        {p.data && (
          <div className="sl-badges">
            {(['out', 'critical', 'low'] as Severity[]).map(s => (
              <span key={s} className={`badge ${SEV_META[s].badge}`}>{SEV_META[s].label} {p.data!.totals[s]}</span>
            ))}
          </div>
        )}
        <div className="sl-actions">
          <button className="btn btn--secondary btn--sm" onClick={copyList} disabled={!groups.length} title="نسخ قائمة الطلبيات كنص">
            <Icon name="file" size={13} /> نسخ
          </button>
          {p.canExport && (
            <button className="btn btn--secondary btn--sm" onClick={exportXlsx} disabled={!groups.length} title="تصدير التنبيهات إلى Excel">
              <Icon name="export" size={13} /> تصدير
            </button>
          )}
        </div>
      </div>
      <div className="sl-hint sl-hint--block">يُطلق التنبيه بأيّ الشرطين تحقق أولاً — فايتم ستوكه 1000 لا يُعامَل كايتم ستوكه 30.</div>

      {!groups.length ? (
        <div className="sl-empty">لا يوجد مذخر يحتاج طلبية بهذه العتبات.</div>
      ) : (
        <div className="sl-groups">
          {groups.map(g => (
            <div key={g.warehouseId} className="table-wrapper sl-table-wrap">
              <div className="sl-group-head">
                <div>
                  <div className="sl-group-title">{g.warehouse}</div>
                  <div className="sl-hint">{g.region} — {g.total} ايتم يحتاج طلبية</div>
                </div>
                <div className="sl-badges">
                  {(['out', 'critical', 'low'] as Severity[]).filter(s => g.counts[s] > 0).map(s => (
                    <span key={s} className={`badge ${SEV_META[s].badge}`}>{SEV_META[s].label} {g.counts[s]}</span>
                  ))}
                </div>
              </div>
              <table className="data-table sl-table">
                <thead>
                  <tr><th>الحالة</th><th>الايتم</th><th>الشركة</th><th>الافتتاحي</th><th>المتبقي</th><th>%</th><th>الكمية المقترحة</th><th>آخر حركة</th></tr>
                </thead>
                <tbody>
                  {g.items.map((it, i) => (
                    <tr key={i}>
                      <td><span className={`badge ${SEV_META[it.severity].badge}`}>{SEV_META[it.severity].label}</span></td>
                      <td className="sl-strong">{it.itemName}</td>
                      <td className="sl-dim">{it.companyName ?? '—'}</td>
                      <td>{fmtNum(it.opening)}</td>
                      <td className="sl-strong" style={{ color: SEV_META[it.severity].color }}>{fmtNum(it.remaining)}</td>
                      <td className="sl-dim">{it.pctLeft}%</td>
                      <td className="sl-suggest">{fmtNum(it.suggestedQty)}</td>
                      <td className="sl-dim">{fmtDate(it.lastMovementAt)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ))}
        </div>
      )}
    </>
  );
}

// ═══════════════════════════════════════════════════════════════
//  تبويب الدفعات والرفع
// ═══════════════════════════════════════════════════════════════
function BatchesTab(p: {
  batches: Batch[]; stockFiles: StockFile[]; busy: string | null;
  onBaselineFromStock: (fileId: number, date: string) => void;
  onUpload: (file: File, kind: 'baseline' | 'in' | 'out', date: string, label: string) => void;
  onManual: (kind: 'baseline' | 'in' | 'out', date: string, rows: any[]) => void;
  onDelete: (b: Batch) => void;
  canBaseline: boolean; canUpload: boolean; canManual: boolean; canDelete: boolean;
}) {
  const [date, setDate] = useState(todayISO());
  const [stockFileId, setStockFileId] = useState<number | ''>('');
  const [showManual, setShowManual] = useState(false);
  const outRef = useRef<HTMLInputElement>(null);
  const inRef = useRef<HTMLInputElement>(null);
  const baseRef = useRef<HTMLInputElement>(null);

  const pick = (ref: React.RefObject<HTMLInputElement>) => ref.current?.click();
  const onPicked = (e: React.ChangeEvent<HTMLInputElement>, kind: 'baseline' | 'in' | 'out', label: string) => {
    const f = e.target.files?.[0];
    if (f) p.onUpload(f, kind, date, label);
    e.target.value = '';
  };

  const uploading = p.busy === 'upload';
  const reviewBatches = p.batches.filter(b => b.unmatched);
  // عمود «رفعها» يظهر فقط حين تكون بعض الدفعات من دفتر موظف مكتب يقرؤه المدير
  const showOwner = p.batches.some(b => b.ownerName);

  return (
    <>
      <div className="sl-toolbar">
        {/* صف 1: التاريخ أمام اختيار ملف Stock ثم زر الاستيراد — كلّها معاً بصف واحد */}
        {p.canBaseline && (
          <div className="sl-toolbar-row">
            <div className="sl-field sl-field--grow">
              <div className="sl-inline sl-inline--nowrap">
                <input className="form-input sl-input sl-date-input" type="date" value={date} onChange={e => setDate(e.target.value)} title="تاريخ السريان" />
                <select className="form-input sl-input sl-select-grow" value={stockFileId}
                  onChange={e => setStockFileId(e.target.value ? Number(e.target.value) : '')}
                  title="استيراد الافتتاحي من ملف Stock موجود">
                  <option value="">اختر ملف…</option>
                  {p.stockFiles.map(f => <option key={f.id} value={f.id}>{f.name}</option>)}
                </select>
                <button className="btn btn--primary btn--sm" disabled={!stockFileId || p.busy === 'baseline'}
                  onClick={() => stockFileId && p.onBaselineFromStock(stockFileId, date)}
                  title="استيراد الافتتاحي من ملف Stock موجود">
                  <Icon name={p.busy === 'baseline' ? 'refresh' : 'import'} size={13} className={p.busy === 'baseline' ? 'sl-spin' : undefined} /> استيراد
                </button>
              </div>
            </div>
          </div>
        )}

        {!p.canBaseline && (
          <div className="sl-toolbar-row">
            <div className="sl-field sl-field--sm">
              <input className="form-input sl-input" type="date" value={date} onChange={e => setDate(e.target.value)} title="تاريخ السريان" />
            </div>
          </div>
        )}

        {(p.canBaseline || p.canUpload || p.canManual) && <div className="sl-toolbar-divider" />}

        {/* صف 2: رفع حركة من ملف Excel، أو إدخال يدوي — مجموعتان منفصلتان بصرياً */}
        <div className="sl-toolbar-row">
          {(p.canBaseline || p.canUpload) && (
            <div className="sl-field">
              <div className="sl-action-group">
                {p.canBaseline && (
                  <button className="sl-action sl-action--blue" disabled={uploading} onClick={() => pick(baseRef)}
                    title="رفع ستوك افتتاحي من ملف Excel — يصفّر أزواج (مذخر+ايتم) الواردة فيه">
                    <span className="sl-action-icon"><Icon name="import" size={12} /></span> ملف افتتاحي
                  </button>
                )}
                {p.canUpload && (
                  <>
                    <button className="sl-action sl-action--green" disabled={uploading} onClick={() => pick(inRef)}
                      title="رفع تعزيز داخل إلى المذاخر — يزيد الرصيد">
                      <span className="sl-action-icon"><Icon name="uploadSales" size={12} /></span> تعزيز
                    </button>
                    <button className="sl-action sl-action--red" disabled={uploading} onClick={() => pick(outRef)}
                      title="رفع مبيع خارج من المذاخر — ينقص الرصيد">
                      <span className="sl-action-icon"><Icon name="uploadReturns" size={12} /></span> مبيع
                    </button>
                  </>
                )}
                {uploading && <Icon name="refresh" size={14} className="sl-spin" />}
              </div>
            </div>
          )}

          {p.canManual && (
            <button className="btn btn--secondary btn--sm sl-manual-btn" onClick={() => setShowManual(true)} title="إدخال حركة يدوية سطراً سطراً">
              <Icon name="edit" size={13} /> إدخال يدوي
            </button>
          )}
        </div>
      </div>

      <input ref={baseRef} type="file" accept=".xlsx,.xls,.csv" hidden onChange={e => onPicked(e, 'baseline', 'استُورد الستوك الافتتاحي')} />
      <input ref={outRef} type="file" accept=".xlsx,.xls,.csv" hidden onChange={e => onPicked(e, 'out', 'أُضيف المبيع')} />
      <input ref={inRef} type="file" accept=".xlsx,.xls,.csv" hidden onChange={e => onPicked(e, 'in', 'أُضيف التعزيز')} />

      {reviewBatches.length > 0 && <ReviewPanel batches={reviewBatches} />}

      <div className="table-wrapper sl-table-wrap">
        <div className="sl-group-head">
          <div className="sl-group-title">الدفعات المرفوعة ({p.batches.length})</div>
        </div>
        {!p.batches.length ? (
          <div className="sl-empty sl-empty--flat">لا دفعات بعد — ابدأ باستيراد الستوك الافتتاحي من ملف Stock.</div>
        ) : (
          <table className="data-table sl-table">
            <thead><tr><th>النوع</th><th>الاسم</th>{showOwner && <th>رفعها</th>}<th>تاريخ السريان</th><th>الأسطر</th><th>رُفعت</th><th></th></tr></thead>
            <tbody>
              {p.batches.map(b => (
                <tr key={b.id}>
                  <td><span className={`badge ${KIND_META[b.kind].badge}`}>{KIND_META[b.kind].label}</span></td>
                  <td className="sl-strong">{b.name}{b.auto && <span className="badge badge--gray" style={{ marginInlineStart: 6 }} title="مسحوبة تلقائياً من ملفات المبيعات — تتحدّث وحدها عند رفع/حذف ملف">تلقائي</span>}</td>
                  {showOwner && <td className={b.own ? 'sl-strong' : 'sl-dim'}>{b.own ? 'أنا' : (b.ownerName ?? '—')}</td>}
                  <td>{fmtDate(b.movementDate)}</td>
                  <td>{fmtNum(b.rowCount)}</td>
                  <td className="sl-dim">{fmtDate(b.uploadedAt)}</td>
                  <td>
                    {p.canDelete && !b.auto && (
                      <button className="btn-icon btn-icon--red" title="حذف الدفعة وإعادة الحساب"
                        disabled={p.busy === `del-${b.id}`} onClick={() => p.onDelete(b)}>
                        <Icon name="delete" size={14} />
                      </button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>

      {showManual && (
        <ManualModal
          date={date}
          busy={p.busy === 'manual'}
          onClose={() => setShowManual(false)}
          onSave={(kind, rows) => { p.onManual(kind, date, rows); setShowManual(false); }}
        />
      )}
    </>
  );
}

function ReviewPanel({ batches }: { batches: Batch[] }) {
  const [open, setOpen] = useState(false);
  const created = batches.flatMap(b => b.unmatched?.created ?? []);
  const fuzzy = batches.flatMap(b => b.unmatched?.fuzzyLinked ?? []);
  const orphans = batches.flatMap(b => b.unmatched?.itemsWithoutBaseline ?? []);
  const healed = batches.flatMap(b => b.unmatched?.healed ?? []);
  const unmatchedWh = batches.flatMap(b => b.unmatched?.unmatchedWarehouses ?? []);

  return (
    <div className="sl-review">
      <div className="sl-review-head" onClick={() => setOpen(o => !o)}>
        <div className="sl-review-title">
          <Icon name="warning" size={14} /> مراجعة غير المطابق — {created.length} مذخر جديد · {fuzzy.length} رُبط بالتشابه · {orphans.length} ايتم بلا افتتاحي{healed.length ? ` · ${healed.length} صُححت منطقته` : ''}{unmatchedWh.length ? ` · ${unmatchedWh.length} مذخر من ملفات المبيعات لم يُطابَق` : ''}
        </div>
        <span className="sl-hint">{open ? 'إخفاء ▲' : 'عرض ▼'}</span>
      </div>
      {open && (
        <div className="sl-review-body">
          {unmatchedWh.length > 0 && (
            <div>
              <div className="sl-review-sub">مذاخر وردت في ملفات المبيعات ولا يوجد لها ستوك افتتاحي بنفس الاسم — كمياتها لم تُحتسب. ارفع ستوكها، أو اربط اسمها بمذخر موجود عند الاستيراد القادم:</div>
              {unmatchedWh.slice(0, 60).map((u, i) => (
                <div key={i} className="sl-review-line sl-dim">
                  <b>{u.name}</b>{u.region ? ` — ${u.region}` : ''} · {u.kind === 'in' ? 'تعزيز' : 'مبيع'} {fmtNum(u.qty)}
                </div>
              ))}
              {unmatchedWh.length > 60 && <div className="sl-review-line sl-dim">… و{unmatchedWh.length - 60} غيرها</div>}
            </div>
          )}
          {healed.length > 0 && (
            <div>
              <div className="sl-review-sub">مذاخر كانت منطقتها فاسدة (من استيراد قديم معطوب) وصُححت تلقائياً الآن:</div>
              {healed.map((h, i) => <div key={i} className="sl-review-line sl-dim">{h.name} ← {h.region}</div>)}
            </div>
          )}
          {created.length > 0 && (
            <div>
              <div className="sl-review-sub">مذاخر أُنشئت جديدة (تأكد أنها ليست تكراراً لاسم موجود):</div>
              {created.map((c, i) => (
                <div key={i} className="sl-review-line">
                  <b>{c.name}</b> — {c.region}
                  {c.suggestions.length > 0 && (
                    <span className="sl-dim"> · قريب من: {c.suggestions.map(s => `${s.name} (${s.region})`).join('، ')}</span>
                  )}
                </div>
              ))}
            </div>
          )}
          {fuzzy.length > 0 && (
            <div>
              <div className="sl-review-sub">رُبطت تلقائياً بالتشابه:</div>
              {fuzzy.map((f, i) => <div key={i} className="sl-review-line sl-dim">{f.raw} ← {f.matchedTo}</div>)}
            </div>
          )}
          {orphans.length > 0 && (
            <div>
              <div className="sl-review-sub">ايتمات تحرّكت بلا ستوك افتتاحي (رصيدها سالب حتى ترفع ستوكها):</div>
              {orphans.slice(0, 40).map((o, i) => (
                <div key={i} className="sl-review-line sl-dim">{o.itemName} — {o.warehouse} ({o.region}) · خرج {fmtNum(o.qty)}</div>
              ))}
              {orphans.length > 40 && <div className="sl-review-line sl-dim">… و{orphans.length - 40} غيرها</div>}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

interface ManualRow { warehouse: string; region: string; itemName: string; companyName: string; qty: string }
const emptyManualRow = (): ManualRow => ({ warehouse: '', region: '', itemName: '', companyName: '', qty: '' });

function ManualModal(p: {
  date: string; busy: boolean;
  onClose: () => void;
  onSave: (kind: 'baseline' | 'in' | 'out', rows: any[]) => void;
}) {
  const [kind, setKind] = useState<'baseline' | 'in' | 'out'>('out');
  const [rows, setRows] = useState<ManualRow[]>([emptyManualRow()]);

  const set = (i: number, k: keyof ManualRow, v: string) =>
    setRows(rs => rs.map((r, j) => (j === i ? { ...r, [k]: v } : r)));

  // سطر جديد يرث المذخر والمنطقة من السطر السابق — أغلب الإدخال لمذخر واحد
  const addRow = () => setRows(rs => {
    const last = rs[rs.length - 1];
    return [...rs, { ...emptyManualRow(), warehouse: last?.warehouse ?? '', region: last?.region ?? '' }];
  });

  const valid = rows.filter(r => r.warehouse.trim() && r.itemName.trim() && Number(r.qty) > 0);

  return (
    <div className="modal-overlay" onClick={p.onClose}>
      <div className="modal" style={{ maxWidth: 780 }} onClick={e => e.stopPropagation()}>
        <div className="modal-header">
          <div style={{ fontWeight: 700 }}>إدخال حركة يدوية — {fmtDate(p.date)}</div>
          <button className="btn-icon btn-icon--red" onClick={p.onClose}><Icon name="close" size={16} /></button>
        </div>
        <div className="modal-body">
          <div className="tabs">
            {(['out', 'in', 'baseline'] as const).map(k => (
              <button key={k} className={`tab ${kind === k ? 'tab--active' : ''}`} onClick={() => setKind(k)}>
                <Icon name={KIND_META[k].icon} size={13} /> {KIND_META[k].label}
              </button>
            ))}
          </div>
          <div className="table-wrapper sl-table-wrap sl-table-wrap--scroll">
            <table className="data-table sl-table">
              <thead><tr><th>المذخر *</th><th>المنطقة</th><th>الايتم *</th><th>الشركة</th><th>الكمية *</th><th></th></tr></thead>
              <tbody>
                {rows.map((r, i) => (
                  <tr key={i}>
                    <td><input className="form-input sl-input" value={r.warehouse} onChange={e => set(i, 'warehouse', e.target.value)} /></td>
                    <td><input className="form-input sl-input" value={r.region} onChange={e => set(i, 'region', e.target.value)} /></td>
                    <td><input className="form-input sl-input" value={r.itemName} onChange={e => set(i, 'itemName', e.target.value)} /></td>
                    <td><input className="form-input sl-input" value={r.companyName} onChange={e => set(i, 'companyName', e.target.value)} /></td>
                    <td><input className="form-input sl-input" type="number" min={0} value={r.qty} onChange={e => set(i, 'qty', e.target.value)} style={{ width: 80 }} /></td>
                    <td>
                      {rows.length > 1 && (
                        <button className="btn-icon btn-icon--red" onClick={() => setRows(rs => rs.filter((_, j) => j !== i))}>
                          <Icon name="delete" size={14} />
                        </button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <button className="btn btn--secondary btn--sm" style={{ alignSelf: 'flex-start' }} onClick={addRow}>
            <Icon name="add" size={13} /> سطر جديد
          </button>
        </div>
        <div className="modal-footer">
          <button className="btn btn--secondary btn--sm" onClick={p.onClose}>إلغاء</button>
          <button className="btn btn--primary btn--sm" disabled={!valid.length || p.busy}
            onClick={() => p.onSave(kind, valid.map(r => ({
              warehouse: r.warehouse, region: r.region, itemName: r.itemName,
              companyName: r.companyName, qty: Number(r.qty),
            })))}>
            {p.busy ? 'جارٍ الحفظ…' : `حفظ ${valid.length} سطر`}
          </button>
        </div>
      </div>
    </div>
  );
}
