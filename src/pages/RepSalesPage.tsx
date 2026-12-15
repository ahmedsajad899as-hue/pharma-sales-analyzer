// ════════════════════════════════════════════════════════════════════════════
// RepSalesPage — «مبيعات المندوبين».
// أرشيف كل طلبيات المندوب: مكتب، مذخر (هي نفسها في «طلبيات المذاخر»)، لكوديشن (بفاتورتها)،
// ميركاتو. غير مؤكدة حتى تظهر في ملفها أو يجهّزها المذخر، أو تُؤكَّد يدوياً أو بالفاتورة.
// المدير يرى ما سجّله فريقه ومجموع كل مندوب وكل ايتم.
// • المصدر: /api/rep-sales (server/modules/rep-sales) — سجلّ مستقل لا يدخل التقارير.
// ════════════════════════════════════════════════════════════════════════════

import { Fragment, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Plus, Trash2, Check, CheckCheck, MessageCircle, Trophy, RotateCcw, Pencil, X, Ban, ChevronDown, ChevronRight, Camera, Search, ReceiptText, Building2, Warehouse, Store, Smartphone, ArrowRight, type LucideIcon } from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { usePageReshow } from '../hooks/usePageReshow';
import { ItemPicker, itemCompany, normSearch, type CatalogItem } from '../components/OrderItemPicker';
import { compressImage } from '../lib/localImage';
import './RepOrdersPage.css';
import './RepSalesPage.css';

const API = import.meta.env.VITE_API_URL || '';

type Status = 'pending' | 'confirmed' | 'cancelled';
type SaleType = 'office' | 'warehouse' | 'condition' | 'mercato';
interface SaleLine { id: number; itemId: number | null; itemName: string; companyName: string | null; quantity: number; bonusQty: number; unitPrice: number | null; fileQty: number | null; fileBonus: number | null }
interface Sale {
  id: number; saleDate: string; createdById: number; repName: string;
  pharmacyName: string; areaName: string | null; warehouseName: string | null;
  invoiceNumber: string | null; notes: string | null; status: Status; invoiceImage: string | null;
  confirmedAt: string | null; confirmedBy: string | null; createdAt: string; lines: SaleLine[]; canEdit: boolean;
  saleType: SaleType | null; // null = سُجّلت قبل الأنواع أو من البوت
  order: { id: number; sentAt: string | null; status: string } | null; // طلبية المذخر المقابلة
  autoConfirmed: boolean; fileNote: string | null;
  confirmOpensAt: string | null; // متى يؤكد المندوب بلا فاتورة؛ null = بلا انتظار
}
type RepGroup = 'managers' | 'karkh' | 'rusafa' | 'provinces' | 'other';
interface RepInfo { id: number; name: string; province: string | null; side: string | null; group: RepGroup; kind: 'manager' | 'leader' | 'rep' }
interface ListResponse { sales: Sale[]; reps: RepInfo[]; truncated: boolean; serverNow: number; viewer: { id: number; isManager: boolean } }
type Api = <T = any>(path: string, init?: RequestInit) => Promise<T>;

type Period = 'today' | 'yesterday' | 'week' | 'month' | 'lastMonth' | 'all' | 'custom';
type StatusView = 'all' | Status;
type Tab = 'list' | 'reps' | 'items';

const PERIOD_LABEL: Record<Period, string> = { today: 'اليوم', yesterday: 'أمس', week: 'آخر 7 أيام', month: 'هذا الشهر', lastMonth: 'الشهر السابق', all: 'كل التواريخ', custom: 'تاريخ محدد' };
const STATUS_LABEL: Record<Status, string> = { confirmed: 'مؤكد', pending: 'غير مؤكد', cancelled: 'لم تتم' };
const SALE_TYPES: { key: SaleType; label: string; icon: LucideIcon; hint: string }[] = [
  { key: 'office', label: 'مكتب', icon: Building2, hint: 'تُؤكَّد من ملف المكتب، أو منك بعد 12 ساعة.' },
  { key: 'warehouse', label: 'مذخر', icon: Warehouse, hint: 'تُرسل من «طلبيات المذاخر». تُؤكَّد بتجهيزها أو بالفاتورة، أو منك بعد 12 ساعة.' },
  { key: 'condition', label: 'لكوديشن', icon: Store, hint: 'صورة الفاتورة إلزامية.' },
  { key: 'mercato', label: 'ميركاتو', icon: Smartphone, hint: 'تُؤكَّد من ملف ميركاتو، أو منك بعد 12 ساعة.' },
];
// المكتب وميركاتو لا فاتورة لهما هنا: يؤكدهما المندوب أو الملف
const usesInvoice = (s: Sale) => s.saleType !== 'office' && s.saleType !== 'mercato';
const missingInvoice = (s: Sale) => s.status === 'confirmed' && !s.invoiceImage && usesInvoice(s);
const typeOf = (t: SaleType | null) => SALE_TYPES.find(x => x.key === t);
const AUTO_SOURCE: Partial<Record<SaleType, string>> = { office: 'تلقائياً من ملف المكتب', mercato: 'تلقائياً من ملف ميركاتو', warehouse: 'بتجهيز المذخر' };
const REP_GROUPS: { key: RepGroup; label: string }[] = [
  { key: 'managers', label: 'المدراء' },
  { key: 'karkh', label: 'بغداد الكرخ' },
  { key: 'rusafa', label: 'بغداد الرصافة' },
  { key: 'provinces', label: 'المحافظات' },
  { key: 'other', label: 'بلا تصنيف' },
];
const repPlace = (r?: RepInfo) => [r?.kind === 'manager' ? 'مدير' : null, r?.province, r?.side].filter(Boolean).join(' · ');

const dayStr = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const today = () => dayStr(new Date());
const shiftDay = (days: number) => { const d = new Date(); d.setDate(d.getDate() + days); return dayStr(d); };
const fmtDay = (iso: string) => String(iso).slice(0, 10);
const fmtMoney = (n: number) => Math.round(n).toLocaleString('en-US');
// الوقت الباقي لتأكيد المندوب؛ null = انتهى الانتظار أو لا انتظار عليه
function waitLeft(s: Sale, now: number): string | null {
  const ms = s.confirmOpensAt ? new Date(s.confirmOpensAt).getTime() - now : 0;
  if (ms <= 0) return null;
  return ms >= 3600000 ? `${Math.ceil(ms / 3600000)} ساعة` : `${Math.ceil(ms / 60000)} دقيقة`;
}
const dayTitle = (day: string) => (day === today() ? `اليوم ${day}` : day === shiftDay(-1) ? `أمس ${day}` : day);

function periodRange(p: Period): [string, string] {
  const now = new Date();
  switch (p) {
    case 'today': return [today(), today()];
    case 'yesterday': return [shiftDay(-1), shiftDay(-1)];
    case 'week': return [shiftDay(-6), today()];
    case 'month': return [dayStr(new Date(now.getFullYear(), now.getMonth(), 1)), today()];
    case 'lastMonth': return [dayStr(new Date(now.getFullYear(), now.getMonth() - 1, 1)), dayStr(new Date(now.getFullYear(), now.getMonth(), 0))];
    default: return ['', ''];
  }
}

const lineValue = (l: SaleLine) => l.quantity * (l.unitPrice ?? 0);
const saleValue = (s: Sale) => s.lines.reduce((sum, l) => sum + lineValue(l), 0);
const saleQty = (s: Sale) => s.lines.reduce((sum, l) => sum + l.quantity, 0);
const searchTextOf = (s: Sale) => normSearch([
  s.pharmacyName, s.areaName, s.repName, s.warehouseName, s.invoiceNumber, s.notes,
  ...s.lines.flatMap(l => [l.itemName, l.companyName]),
].filter(Boolean).join(' '));

// المجموع: «لم تتم» خارج كل الحسابات، والمؤكد وغير المؤكد لا يُجمعان في رقم واحد
interface Tally { count: number; qty: number; value: number }
const emptyTally = (): Tally => ({ count: 0, qty: 0, value: 0 });
function addTo(t: Tally, s: Sale) { t.count += 1; t.qty += saleQty(s); t.value += saleValue(s); }

interface RepRow { id: number; name: string; confirmed: Tally; pending: Tally; noInvoice: number }
interface ItemRow { key: string; name: string; company: string | null; qty: number; bonus: number; value: number; pendingQty: number; pendingValue: number }

function useObjectUrl(file: Blob | null) {
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => {
    if (!file) { setUrl(null); return; }
    const u = URL.createObjectURL(file);
    setUrl(u);
    return () => URL.revokeObjectURL(u);
  }, [file]);
  return url;
}

export default function RepSalesPage() {
  const { token } = useAuth();
  const api = useCallback<Api>(async (path, init = {}) => {
    const isForm = init.body instanceof FormData;
    const res = await fetch(`${API}/api/rep-sales${path}`, {
      ...init,
      headers: { Authorization: `Bearer ${token}`, ...(init.body && !isForm ? { 'Content-Type': 'application/json' } : {}) },
      cache: 'no-store',
    });
    let body: any = null;
    try { body = await res.json(); } catch { /* بلا JSON */ }
    if (!res.ok || body?.success === false) throw new Error(body?.message || body?.error || `فشل الطلب (${res.status})`);
    return body;
  }, [token]);

  const [period, setPeriod] = useState<Period>('month');
  const [customFrom, setCustomFrom] = useState(today());
  const [customTo, setCustomTo] = useState(today());
  const [repFilter, setRepFilter] = useState('');
  const [query, setQuery] = useState('');
  const [view, setView] = useState<StatusView>('all');
  const [typeFilter, setTypeFilter] = useState<SaleType | 'none' | null>(null);
  const [tab, setTab] = useState<Tab | null>(null); // null = الافتراضي حسب الدور بعد أول تحميل

  const [data, setData] = useState<ListResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [openId, setOpenId] = useState<number | null>(null);
  const [teamOpen, setTeamOpen] = useState(false);
  const [editing, setEditing] = useState<Sale | 'new' | null>(null);
  const [confirming, setConfirming] = useState<Sale | null>(null);
  const [preview, setPreview] = useState<string | null>(null);

  // يعيد حساب الوقت الباقي للتأكيد والصفحة مفتوحة، بوقت الخادم لأن ساعة الهاتف قد تكون مخطئة
  const [clock, setClock] = useState(() => Date.now());
  const [clockOffset, setClockOffset] = useState(0);
  const now = clock + clockOffset;
  useEffect(() => {
    const t = setInterval(() => setClock(Date.now()), 60000);
    return () => clearInterval(t);
  }, []);

  const [from, to] = period === 'custom' ? [customFrom, customTo] : periodRange(period);

  const load = useCallback(async () => {
    if (!token) return;
    setLoading(true); setErr(null);
    const q = new URLSearchParams();
    if (from) q.set('from', from);
    if (to) q.set('to', to);
    try {
      const r = await api<ListResponse>(`?${q}`);
      setClock(Date.now());
      setClockOffset(r.serverNow - Date.now());
      setData(r);
    } catch (e: any) { setErr(e.message); } finally { setLoading(false); }
  }, [token, api, from, to]);
  useEffect(() => { load(); }, [load]);
  const pageRef = useRef<HTMLDivElement>(null);
  usePageReshow(pageRef, load); // طلبية كُتبت أو جُهّزت في «طلبيات المذاخر»

  const isManager = !!data?.viewer.isManager;
  const activeTab: Tab = tab ?? (isManager ? 'reps' : 'list');

  // الرجوع خطوة من مندوب واحد إلى كل الأسماء
  const showAllReps = useCallback(() => { setRepFilter(''); setTab('reps'); setOpenId(null); }, []);
  // ضغط «حسب المندوب» دائماً، أو ضغط التبويب المفتوح مرة ثانية وأنت داخل مندوب، يرجع لكل الأسماء
  const pickTab = (t: Tab) => {
    if (repFilter && (t === 'reps' || t === activeTab)) showAllReps();
    else setTab(t);
  };

  // زر الرجوع يغلق أعلى طبقة مفتوحة بدل مغادرة الصفحة (نفس عقد طلبيات المذاخر)
  useEffect(() => {
    const onBack = (e: Event) => {
      const ce = e as CustomEvent<{ activePage?: string }>;
      if (ce.detail?.activePage !== 'rep-sales' || ce.defaultPrevented) return;
      if (preview)         { ce.preventDefault(); setPreview(null); return; }
      if (confirming)      { ce.preventDefault(); setConfirming(null); return; }
      if (editing)         { ce.preventDefault(); setEditing(null); return; }
      if (teamOpen)        { ce.preventDefault(); setTeamOpen(false); return; }
      if (openId != null)  { ce.preventDefault(); setOpenId(null); return; }
      if (repFilter && activeTab !== 'reps') { ce.preventDefault(); showAllReps(); }
    };
    window.addEventListener('before-navigate-back', onBack);
    return () => window.removeEventListener('before-navigate-back', onBack);
  }, [preview, confirming, editing, teamOpen, openId, repFilter, activeTab, showAllReps]);

  // فلتر المندوب والبحث والنوع يحددون كل الأرقام؛ شرائح الحالة تفلتر القائمة فقط لأنها العدّاد نفسه
  const anyType = useMemo(() => {
    const terms = normSearch(query).split(/\s+/).filter(Boolean);
    return (data?.sales ?? []).filter(s =>
      (!repFilter || String(s.createdById) === repFilter) &&
      (!terms.length || terms.every(t => searchTextOf(s).includes(t))));
  }, [data, repFilter, query]);
  const typeCounts = useMemo(() => {
    const counts: Record<SaleType | 'none', number> = { office: 0, warehouse: 0, condition: 0, mercato: 0, none: 0 };
    for (const s of anyType) counts[s.saleType ?? 'none'] += 1;
    return counts;
  }, [anyType]);
  const filtered = useMemo(() => (typeFilter ? anyType.filter(s => (s.saleType ?? 'none') === typeFilter) : anyType), [anyType, typeFilter]);

  const totals = useMemo(() => {
    const confirmed = emptyTally(); const pending = emptyTally();
    let cancelled = 0;
    for (const s of filtered) {
      if (s.status === 'cancelled') { cancelled += 1; continue; }
      addTo(s.status === 'confirmed' ? confirmed : pending, s);
    }
    return { confirmed, pending, cancelled };
  }, [filtered]);

  const visible = useMemo(() => filtered.filter(s => view === 'all' || s.status === view), [filtered, view]);

  const days = useMemo(() => {
    const map = new Map<string, Sale[]>();
    for (const s of visible) {
      const d = fmtDay(s.saleDate);
      if (!map.has(d)) map.set(d, []);
      map.get(d)!.push(s);
    }
    return [...map];
  }, [visible]);

  const repById = useMemo(() => new Map((data?.reps ?? []).map(r => [r.id, r])), [data]);
  const repRows = useMemo<RepRow[]>(() => {
    const rows = new Map<number, RepRow>();
    const row = (id: number, name: string) => {
      if (!rows.has(id)) rows.set(id, { id, name, confirmed: emptyTally(), pending: emptyTally(), noInvoice: 0 });
      return rows.get(id)!;
    };
    // بلا بحث يظهر الفريق كله، فيُرى من لم يسجّل شيئاً بعد
    if (!query.trim() && !typeFilter) for (const r of data?.reps ?? []) if (!repFilter || String(r.id) === repFilter) row(r.id, r.name);
    for (const s of filtered) {
      if (s.status === 'cancelled') continue;
      const r = row(s.createdById, s.repName);
      addTo(s.status === 'confirmed' ? r.confirmed : r.pending, s);
      if (missingInvoice(s)) r.noInvoice += 1;
    }
    const pin = (id: number) => (repById.get(id)?.kind === 'manager' ? 0 : 1); // المدير أول الجدول
    return [...rows.values()].sort((a, b) => pin(a.id) - pin(b.id) || b.confirmed.value - a.confirmed.value || b.pending.value - a.pending.value || a.name.localeCompare(b.name, 'ar'));
  }, [data, filtered, query, typeFilter, repFilter, repById]);

  const itemRows = useMemo<ItemRow[]>(() => {
    const rows = new Map<string, ItemRow>();
    for (const s of filtered) {
      if (s.status === 'cancelled') continue;
      for (const l of s.lines) {
        const key = l.itemId ? `i${l.itemId}` : `n${normSearch(l.itemName)}`;
        if (!rows.has(key)) rows.set(key, { key, name: l.itemName, company: l.companyName, qty: 0, bonus: 0, value: 0, pendingQty: 0, pendingValue: 0 });
        const r = rows.get(key)!;
        if (s.status === 'confirmed') { r.qty += l.quantity; r.bonus += l.bonusQty; r.value += lineValue(l); } else { r.pendingQty += l.quantity; r.pendingValue += lineValue(l); }
      }
    }
    return [...rows.values()].sort((a, b) => b.value - a.value || b.qty - a.qty || b.pendingQty - a.pendingQty);
  }, [filtered]);

  const act = async (fn: () => Promise<unknown>) => {
    setErr(null);
    try { await fn(); await load(); } catch (e: any) { setErr(e.message); }
  };
  const setStatus = (s: Sale, status: Status) => act(() => api(`/${s.id}/status`, { method: 'POST', body: JSON.stringify({ status }) }));
  const removeText = (s: Sale) => {
    const base = `حذف مبيع «${s.pharmacyName}»؟`;
    if (!s.order) return base;
    return `${base}\nتُحذف من «طلبيات المذاخر» أيضاً.`;
  };
  const remove = (s: Sale) => { if (window.confirm(removeText(s))) act(() => api(`/${s.id}`, { method: 'DELETE' })); };
  const removeImage = (s: Sale) => { if (window.confirm('حذف صورة الفاتورة؟')) act(() => api(`/${s.id}/image`, { method: 'DELETE' })); };
  const attachImage = (s: Sale, file: File) => act(async () => {
    const fd = new FormData();
    fd.append('image', await compressImage(file), 'invoice.jpg');
    await api(`/${s.id}/image`, { method: 'POST', body: fd });
  });
  const openRep = (id: number) => { setRepFilter(String(id)); setTab('list'); setView('all'); };

  const periodPicker = (
    <>
      <select className="form-input ro-select" aria-label="الفترة" value={period} onChange={e => setPeriod(e.target.value as Period)}>
        {(Object.keys(PERIOD_LABEL) as Period[]).map(p => <option key={p} value={p}>{PERIOD_LABEL[p]}</option>)}
      </select>
      {period === 'custom' && (
        <span className="ro-dates">
          <input className="form-input" type="date" aria-label="من" value={customFrom} onChange={e => setCustomFrom(e.target.value)} />
          <input className="form-input" type="date" aria-label="إلى" value={customTo} onChange={e => setCustomTo(e.target.value)} />
        </span>
      )}
    </>
  );

  return (
    <div className="rs-page" ref={pageRef}>
      <div className="ro-bar">
        <button className="btn btn--primary btn--sm" onClick={() => setEditing('new')}><Plus size={15} /> تسجيل مبيع</button>
        {periodPicker}
        {isManager && (
          <select className="form-input ro-select" aria-label="المندوب" value={repFilter} onChange={e => setRepFilter(e.target.value)}>
            <option value="">كل المندوبين</option>
            {REP_GROUPS.map(g => {
              const list = (data?.reps ?? []).filter(r => r.group === g.key);
              return list.length > 0 && (
                <optgroup key={g.key} label={g.label}>
                  {list.map(r => <option key={r.id} value={r.id}>{r.name}</option>)}
                </optgroup>
              );
            })}
          </select>
        )}
        <span className="rs-search">
          <Search size={14} />
          <input className="form-input" type="search" placeholder="صيدلية، منطقة، ايتم…" aria-label="بحث" value={query} onChange={e => setQuery(e.target.value)} />
        </span>
      </div>

      {err && <div className="ro-note ro-note--warn">⚠️ {err}</div>}
      {data?.truncated && <div className="ro-note ro-note--warn">⚠️ النتائج أكثر من الحد المعروض والمجاميع ناقصة — اختر فترة أقصر.</div>}

      <div className="rs-filter" role="group" aria-label="نوع الطلبية">
        <button className={`ro-chip ${!typeFilter ? 'is-active' : ''}`} onClick={() => setTypeFilter(null)}>الكل <b>{anyType.length}</b></button>
        {SALE_TYPES.map(t => (
          <button key={t.key} className={`ro-chip ${typeFilter === t.key ? 'is-active' : ''}`} onClick={() => setTypeFilter(f => (f === t.key ? null : t.key))}><t.icon size={13} /> {t.label} <b>{typeCounts[t.key]}</b></button>
        ))}
        {(typeCounts.none > 0 || typeFilter === 'none') && <button className={`ro-chip ${typeFilter === 'none' ? 'is-active' : ''}`} onClick={() => setTypeFilter(f => (f === 'none' ? null : 'none'))}>بلا نوع <b>{typeCounts.none}</b></button>}
      </div>

      <div className="rs-tabs" role="tablist">
        <button role="tab" aria-selected={activeTab === 'list'} className={activeTab === 'list' ? 'is-active' : ''} onClick={() => pickTab('list')}>المبيعات</button>
        {isManager && <button role="tab" aria-selected={activeTab === 'reps'} className={activeTab === 'reps' ? 'is-active' : ''} onClick={() => pickTab('reps')}>حسب المندوب</button>}
        <button role="tab" aria-selected={activeTab === 'items'} className={activeTab === 'items' ? 'is-active' : ''} onClick={() => pickTab('items')}>حسب الايتم</button>
        <button role="tab" aria-selected={false} onClick={() => setTeamOpen(true)}>مبيع الفريق</button>
      </div>

      {repFilter && activeTab !== 'reps' && (
        <div className="rs-back">
          <button type="button" className="rs-back__btn" onClick={showAllReps}><ChevronRight size={15} /> كل المندوبين</button>
          <span className="ro-strong">{repById.get(Number(repFilter))?.name}</span>
          <span className="rs-cell-sub">{repPlace(repById.get(Number(repFilter)))}</span>
        </div>
      )}

      {activeTab === 'reps' && (
        <div className="rs-table-wrap">
          <table className="rs-table">
            <thead><tr><th className={repFilter ? 'rs-click' : ''} onClick={() => setRepFilter('')}>المندوب</th><th>مؤكد</th><th>غير مؤكد</th><th className="rs-num">بلا فاتورة</th></tr></thead>
            <tbody>
              {repRows.map(r => (
                <tr key={r.id} className="rs-click" onClick={() => openRep(r.id)}>
                  <td><span className="ro-strong">{r.name}</span>{repPlace(repById.get(r.id)) && <div className="rs-cell-sub">{repPlace(repById.get(r.id))}</div>}</td>
                  <td><b className="rs-ok">{fmtMoney(r.confirmed.value)}</b><div className="rs-cell-sub">{r.confirmed.count} مبيع · {r.confirmed.qty} قطعة</div></td>
                  <td><b className="rs-wait">{fmtMoney(r.pending.value)}</b><div className="rs-cell-sub">{r.pending.count} طلبية · {r.pending.qty} قطعة</div></td>
                  <td className="rs-num">{r.noInvoice || '—'}</td>
                </tr>
              ))}
              {!repRows.length && <tr><td colSpan={4} className="rs-empty-cell">{loading ? 'جارٍ التحميل…' : 'لا يوجد مندوبون في هذا النطاق.'}</td></tr>}
            </tbody>
          </table>
        </div>
      )}

      {activeTab === 'items' && (
        <div className="rs-table-wrap">
          <table className="rs-table">
            <thead><tr><th>الايتم</th><th className="rs-num">مؤكد</th><th className="rs-num">بونص</th><th className="rs-num">القيمة</th><th className="rs-num">غير مؤكد</th></tr></thead>
            <tbody>
              {itemRows.map(r => (
                <tr key={r.key}>
                  <td><span className="ro-strong">{r.name}</span>{r.company && <div className="rs-cell-sub">{r.company}</div>}</td>
                  <td className="rs-num"><b className="rs-ok">{r.qty}</b></td>
                  <td className="rs-num">{r.bonus || '—'}</td>
                  <td className="rs-num">{fmtMoney(r.value)}</td>
                  <td className="rs-num rs-wait">{r.pendingQty || '—'}</td>
                </tr>
              ))}
              {!itemRows.length && <tr><td colSpan={5} className="rs-empty-cell">{loading ? 'جارٍ التحميل…' : 'لا مبيعات في هذه الفترة.'}</td></tr>}
            </tbody>
          </table>
        </div>
      )}

      {activeTab === 'list' && (
        <>
          <div className="rs-filter" role="group" aria-label="الحالة">
            <button className={`ro-chip ${view === 'all' ? 'is-active' : ''}`} onClick={() => setView('all')}>الكل <b>{filtered.length}</b></button>
            <button className={`ro-chip ${view === 'confirmed' ? 'is-active' : ''}`} onClick={() => setView('confirmed')}>مؤكد <b>{totals.confirmed.count}</b></button>
            <button className={`ro-chip ${view === 'pending' ? 'is-active' : ''}`} onClick={() => setView('pending')}>غير مؤكد <b>{totals.pending.count}</b></button>
            <button className={`ro-chip ${view === 'cancelled' ? 'is-active' : ''}`} onClick={() => setView('cancelled')}>لم تتم <b>{totals.cancelled}</b></button>
          </div>

          {days.map(([day, list]) => (
            <section key={day} className="rs-day">
              <h3 className="rs-day__title">
                <span>{dayTitle(day)}</span>
                <span className="rs-cell-sub">{list.length} · مؤكد {fmtMoney(list.filter(s => s.status === 'confirmed').reduce((sum, s) => sum + saleValue(s), 0))}</span>
              </h3>
              {list.map(s => (
                <SaleCard
                  key={s.id} sale={s} open={openId === s.id} showRep={isManager} wait={waitLeft(s, now)}
                  onToggle={() => setOpenId(id => (id === s.id ? null : s.id))}
                  onConfirm={() => setConfirming(s)} onEdit={() => setEditing(s)} onDelete={() => remove(s)}
                  onStatus={st => setStatus(s, st)} onAttach={f => attachImage(s, f)}
                  onRemoveImage={() => removeImage(s)} onPreview={setPreview}
                />
              ))}
            </section>
          ))}
          {!days.length && (
            <div className="ro-empty">
              <ReceiptText size={28} className="ro-muted" />
              <div className="ro-empty__title">{loading ? 'جارٍ التحميل…' : 'لا مبيعات هنا'}</div>
              {!loading && <button className="btn btn--primary btn--sm" onClick={() => setEditing('new')}><Plus size={15} /> تسجيل مبيع</button>}
            </div>
          )}
        </>
      )}

      {teamOpen && <TeamChat api={api} from={from} to={to} periodPicker={periodPicker} onClose={() => setTeamOpen(false)} />}
      {editing && <SaleForm api={api} token={token} sale={editing === 'new' ? null : editing} onClose={() => setEditing(null)} onSaved={() => { setEditing(null); load(); }} />}
      {confirming && <ConfirmDialog api={api} sale={confirming} wait={waitLeft(confirming, now)} onClose={() => setConfirming(null)} onDone={() => { setConfirming(null); load(); }} />}
      {preview && (
        <div className="ro-modal" onClick={() => setPreview(null)}>
          <img className="ro-preview" src={`${API}${preview}`} alt="صورة الفاتورة" />
        </div>
      )}
    </div>
  );
}

// ─── مبيع الفريق (server/modules/rep-sales/rep-sales.peers.js) ──────────────

interface Peer { id: number; name: string; province: string | null; side: string | null; me: boolean; count: number; qty: number; value: number; pendingCount: number; pendingQty: number; items: { name: string; qty: number }[] }

interface PeerMessage { id: number; userId: number; at: string; saleDate: string; status: Status; saleType: SaleType | null; pharmacy: string; area: string | null; lines: { name: string; qty: number; bonus: number }[] }
type Member = Pick<Peer, 'id' | 'name' | 'province' | 'me'>;
interface FeedResponse { province: string | null; isManager: boolean; peers: Member[]; feed: PeerMessage[]; older: string | null }

const CHAT_COLORS = ['#c2410c', '#0f766e', '#7c3aed', '#be185d', '#1d4ed8', '#4d7c0f', '#b45309', '#0e7490'];
const chatColor = (id: number) => CHAT_COLORS[id % CHAT_COLORS.length];
const fmtTime = (iso: string) => new Date(iso).toLocaleTimeString('ar-IQ-u-nu-latn', { hour: 'numeric', minute: '2-digit' });
const CHAT_REFRESH_MS = 45000;

/** محادثة كروب تملأ الشاشة: كل طلبية رسالة من صاحبها، للمشاهدة فقط. الصعود يجلب الأقدم بلا حدّ فترة. */
function TeamChat({ api, from, to, periodPicker, onClose }: { api: Api; from: string; to: string; periodPicker: ReactNode; onClose: () => void }) {
  const [data, setData] = useState<FeedResponse | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [ranking, setRanking] = useState(false);
  const [away, setAway] = useState(false); // بعيد عن آخر رسالة
  const rootRef = useRef<HTMLDivElement>(null);
  const feedRef = useRef<HTMLDivElement>(null);
  const atBottom = useRef(true);
  const fromBottom = useRef<number | null>(null); // موضع القراءة قبل إضافة الأقدم فوقه
  const loadingOlder = useRef(false);

  useEffect(() => {
    let dead = false;
    const load = () => api<FeedResponse>('/peers?feed=1')
      .then((r) => {
        if (dead) return;
        setErr(null);
        setData((cur) => {
          if (!cur || !r.older) return r;
          // آخر صفحة تحلّ محل مثيلتها (حالة تغيّرت أو طلبية حُذفت)، وما حُمّل قبلها يبقى
          const start = Number(r.older.split('_')[0]);
          const ids = new Set(r.feed.map(m => m.id));
          const kept = cur.feed.filter(m => +new Date(m.at) <= start && !ids.has(m.id));
          if (!kept.length) return r;
          return { ...r, peers: mergeMembers(cur.peers, r.peers), feed: [...kept, ...r.feed], older: cur.older };
        });
      })
      .catch((e) => { if (!dead) setErr(e.message); });
    load();
    // رسائل جديدة والمحادثة مفتوحة؛ الصفحة المخفية لا تطلب شيئاً
    const t = setInterval(() => { if (document.visibilityState === 'visible' && rootRef.current?.getClientRects().length) load(); }, CHAT_REFRESH_MS);
    return () => { dead = true; clearInterval(t); };
  }, [api]);

  const older = data?.older ?? null;
  const loadOlder = useCallback(async () => {
    if (!older || loadingOlder.current) return;
    loadingOlder.current = true;
    try {
      const r = await api<FeedResponse>(`/peers?feed=1&before=${older}`);
      const el = feedRef.current;
      if (el && !atBottom.current) fromBottom.current = el.scrollHeight - el.scrollTop;
      setData((cur) => {
        if (!cur) return cur;
        const ids = new Set(cur.feed.map(m => m.id));
        return { ...cur, peers: mergeMembers(cur.peers, r.peers), feed: [...r.feed.filter(m => !ids.has(m.id)), ...cur.feed], older: r.older };
      });
    } catch (e: any) { setErr(e.message); } finally { loadingOlder.current = false; }
  }, [api, older]);

  // تبدأ من آخر رسالة، ومن صعد ليقرأ القديم يبقى موضعه عند إضافة الأقدم أو الأحدث
  useLayoutEffect(() => {
    const el = feedRef.current;
    if (!el || ranking) return;
    if (atBottom.current) el.scrollTop = el.scrollHeight;
    else if (fromBottom.current != null) el.scrollTop = el.scrollHeight - fromBottom.current;
    fromBottom.current = null;
    if (el.scrollHeight <= el.clientHeight + 50) loadOlder(); // لم تمتلئ الشاشة بعد
  }, [data, ranking, loadOlder]);

  const onScroll = () => {
    const el = feedRef.current;
    if (!el) return;
    atBottom.current = el.scrollHeight - el.scrollTop - el.clientHeight < 60;
    setAway(!atBottom.current);
    if (el.scrollTop < 300) loadOlder();
  };
  const toLatest = () => feedRef.current?.scrollTo({ top: feedRef.current.scrollHeight, behavior: 'smooth' });

  const byId = useMemo(() => new Map((data?.peers ?? []).map(p => [p.id, p])), [data]);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  return (
    <div className="rs-chat" ref={rootRef} role="dialog" aria-modal="true" aria-label="مبيع الفريق">
      <div className="rs-chat__head">
        <button type="button" className="rs-chat__back" aria-label="رجوع" onClick={onClose}><ArrowRight size={20} /></button>
        <span className="rs-chat__title"><b>مبيع الفريق</b>{data && <span>{[data.province, `${data.peers.length} عضو`].filter(Boolean).join(' · ')}</span>}</span>
        {ranking && periodPicker}
        <button type="button" className="rs-chat__rank" aria-pressed={ranking} onClick={() => setRanking(r => !r)}>{ranking ? <><MessageCircle size={14} /> المحادثة</> : <><Trophy size={14} /> الترتيب</>}</button>
      </div>
      {err && <div className="ro-note ro-note--warn">⚠️ {err}</div>}
      {ranking ? <div className="rs-chat__body"><TeamRanking api={api} from={from} to={to} /></div> : <div className="rs-chat__body" ref={feedRef} onScroll={onScroll}>
        {!data ? !err && <div className="rs-chat__day">جارٍ التحميل…</div> : (
          <>
            {!data.isManager && !data.province && <div className="rs-chat__day">محافظتك غير محددة في حسابك، فلا يظهر زملاؤك</div>}
            {!data.feed.length && <div className="rs-chat__day">لا طلبيات بعد</div>}
            {data.older && <div className="rs-chat__day">جارٍ تحميل الأقدم…</div>}
            {data.feed.map((m, i) => {
              const prev = data.feed[i - 1];
              const day = dayStr(new Date(m.at));
              const newDay = !prev || dayStr(new Date(prev.at)) !== day;
              const first = newDay || prev.userId !== m.userId;
              const who = byId.get(m.userId);
              const type = typeOf(m.saleType);
              return (
                <Fragment key={m.id}>
                  {newDay && <div className="rs-chat__day">{dayTitle(day)}</div>}
                  <div className={`rs-msg ${who?.me ? 'is-me' : ''} ${first ? 'is-first' : ''}`}>
                    <div className="rs-msg__head">
                      {first && !who?.me && <b className="rs-msg__name" style={{ color: chatColor(m.userId) }}>{who?.name}</b>}
                      {first && data.isManager && who?.province && who.province !== 'بغداد' && <span>{who.province}</span>}
                      {type && <span className="rs-msg__type"><type.icon size={11} /> {type.label}</span>}
                      <span className="rs-msg__time">{fmtDay(m.saleDate) !== day && `بتاريخ ${fmtDay(m.saleDate)} · `}{fmtTime(m.at)}</span>
                      {m.status === 'confirmed' ? <CheckCheck size={14} className="rs-msg__read" aria-label="مؤكدة" /> : <Check size={13} aria-label="غير مؤكدة" />}
                    </div>
                    <div className="rs-msg__place">{[m.pharmacy, m.area].filter(Boolean).join(' / ')}</div>
                    <div className="rs-msg__items">
                      {m.lines.map((l, k) => <span key={k} className="rs-msg__item"><bdi>{l.name}</bdi><b dir="ltr">{l.qty}{l.bonus ? <i>+{l.bonus}</i> : null}</b></span>)}
                    </div>
                  </div>
                </Fragment>
              );
            })}
          </>
        )}
      </div>}
      {!ranking && away && <button type="button" className="rs-chat__latest" aria-label="آخر المبيعات" onClick={toLatest}><ChevronDown size={22} /></button>}
    </div>
  );
}

const mergeMembers = (a: Member[], b: Member[]) => [...new Map([...a, ...b].map(p => [p.id, p])).values()];

function TeamRanking({ api, from, to }: { api: Api; from: string; to: string }) {
  const [peers, setPeers] = useState<Peer[] | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [open, setOpen] = useState<number | null>(null);
  useEffect(() => {
    let dead = false;
    setPeers(null); setErr(null);
    const q = new URLSearchParams({ ...(from ? { from } : {}), ...(to ? { to } : {}) });
    api<{ peers: Peer[] }>(`/peers?${q}`).then((r) => { if (!dead) setPeers(r.peers); }).catch((e) => { if (!dead) setErr(e.message); });
    return () => { dead = true; };
  }, [api, from, to]);
  if (!peers) return err ? <div className="ro-note ro-note--warn">⚠️ {err}</div> : <div className="rs-chat__day">جارٍ التحميل…</div>;
  const top = Math.max(1, ...peers.map(p => p.value));
  return (
    <div className="rs-peers">
      {peers.map((p, i) => (
        <div key={p.id} className={`rs-peer ${p.me ? 'is-me' : ''}`}>
          <button type="button" className="rs-peer__head" aria-expanded={open === p.id} disabled={!p.items.length} onClick={() => setOpen(o => (o === p.id ? null : p.id))}>
            <b className="rs-peer__rank">{p.count ? i + 1 : '—'}</b>
            <span className="rs-peer__name"><span className="ro-strong">{p.name}</span>{p.me && <span className="rs-badge rs-badge--type">أنت</span>}
              <span className="rs-cell-sub">{[p.side ?? p.province, `${p.count} مبيع`, `${p.qty} قطعة`, p.pendingCount ? `${p.pendingCount} غير مؤكد` : null].filter(Boolean).join(' · ')}</span>
            </span>
            <b className="rs-peer__value">{fmtMoney(p.value)}</b>
            <ChevronDown size={14} className={`rs-chevron ${open === p.id ? 'is-open' : ''}`} style={p.items.length ? undefined : { visibility: 'hidden' }} />
          </button>
          <div className="rs-peer__bar"><i style={{ width: `${(p.value / top) * 100}%` }} /></div>
          {open === p.id && <ul className="rs-peer__items">{p.items.map(it => <li key={it.name}><span>{it.name}</span><b>{it.qty}</b></li>)}</ul>}
        </div>
      ))}
    </div>
  );
}

// ─── بطاقة المبيع ─────────────────────────────────────────────────────────────

function SaleCard({ sale: s, open, showRep, wait, onToggle, onConfirm, onEdit, onDelete, onStatus, onAttach, onRemoveImage, onPreview }: {
  sale: Sale; open: boolean; showRep: boolean; wait: string | null;
  onToggle: () => void; onConfirm: () => void; onEdit: () => void; onDelete: () => void;
  onStatus: (st: Status) => void; onAttach: (f: File) => void; onRemoveImage: () => void; onPreview: (src: string) => void;
}) {
  const value = saleValue(s);
  const type = typeOf(s.saleType);
  const canAttach = usesInvoice(s) && s.status === 'confirmed' && (!s.invoiceImage || s.canEdit);
  return (
    <article className={`rs-card rs-card--${s.status}`}>
      <div className="rs-card__head">
        <button type="button" className="rs-card__summary" aria-expanded={open} onClick={onToggle}>
          <span className="rs-card__title">
            <span className="ro-strong">{s.pharmacyName}</span>
            {s.areaName && <span className="ro-muted"> — {s.areaName}</span>}
          </span>
          <span className="rs-card__meta">
            <span className={`rs-badge rs-badge--${s.status}`}>{STATUS_LABEL[s.status]}</span>
            {type && <span className="rs-badge rs-badge--type"><type.icon size={11} /> {type.label}</span>}
            {s.order && s.status === 'pending' && <span>{s.order.sentAt ? 'أُرسلت للمذخر' : 'لم تُرسل للمذخر'}</span>}
            {missingInvoice(s) && <span className="rs-badge">بلا فاتورة</span>}
            {s.status === 'pending' && s.canEdit && wait && <span>التأكيد بعد {wait}</span>}
            {showRep && <span>{s.repName}</span>}
            <b className="rs-card__value">{fmtMoney(value)}</b>
            <ChevronDown size={14} className={`rs-chevron ${open ? 'is-open' : ''}`} />
          </span>
          {s.fileNote && s.status !== 'cancelled' && <span className="rs-card__note">{s.fileNote}</span>}
        </button>
        {s.status === 'pending' && s.canEdit && (!wait || usesInvoice(s)) && (
          <button className={`btn btn--sm rs-card__confirm ${wait ? 'btn--secondary' : 'btn--primary'}`} onClick={onConfirm}>
            {wait ? <><Camera size={14} /> الفاتورة</> : <><Check size={14} /> تأكيد</>}
          </button>
        )}
      </div>

      {open && (
        <div className="rs-card__body">
          <div className="rs-table-wrap">
            <table className="rs-table">
              <thead><tr><th>الايتم</th><th className="rs-num">الكمية</th><th className="rs-num">بونص</th><th className="rs-num">القيمة</th></tr></thead>
              <tbody>
                {s.lines.map(l => (
                  <tr key={l.id}>
                    <td><span className="ro-strong">{l.itemName}</span>{l.companyName && <div className="rs-cell-sub">{l.companyName}</div>}</td>
                    <td className="rs-num">{l.quantity}</td>
                    <td className="rs-num">{l.bonusQty || '—'}</td>
                    <td className="rs-num">{l.unitPrice == null ? '—' : fmtMoney(lineValue(l))}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          <dl className="ro-info">
            {s.order && <><dt>طلبية المذخر</dt><dd>#{s.order.id} في «طلبيات المذاخر»</dd></>}
            {s.warehouseName && <><dt>المذخر</dt><dd>{s.warehouseName}</dd></>}
            {s.invoiceNumber && <><dt>رقم الفاتورة</dt><dd>{s.invoiceNumber}</dd></>}
            {s.notes && <><dt>ملاحظات</dt><dd>{s.notes}</dd></>}
            <dt>سجّله</dt><dd>{s.repName}</dd>
            {s.confirmedAt && <><dt>التأكيد</dt><dd>{fmtDay(s.confirmedAt)}{s.confirmedBy ? ` — ${s.confirmedBy}` : ''} ({s.autoConfirmed && s.saleType ? AUTO_SOURCE[s.saleType] : s.invoiceImage ? 'بالفاتورة' : 'بالأرقام'})</dd></>}
          </dl>

          {s.invoiceImage && (
            <div className="rs-thumb">
              <img src={`${API}${s.invoiceImage}`} alt="صورة الفاتورة" onClick={() => onPreview(s.invoiceImage!)} />
              {s.canEdit && s.saleType !== 'condition' && <button className="ro-link" onClick={onRemoveImage}><X size={13} /> حذف الصورة</button>}
            </div>
          )}

          <div className="rs-card__actions">
            {canAttach && (
              <label className="btn btn--secondary btn--sm">
                <Camera size={14} /> {s.invoiceImage ? 'استبدال الفاتورة' : 'إرفاق الفاتورة'}
                <input type="file" accept="image/*" hidden onChange={e => { const f = e.target.files?.[0]; e.target.value = ''; if (f) onAttach(f); }} />
              </label>
            )}
            {s.canEdit && s.status !== 'cancelled' && <button className="btn btn--secondary btn--sm" onClick={onEdit}><Pencil size={14} /> تعديل</button>}
            {s.canEdit && s.status === 'pending' && <button className="btn btn--secondary btn--sm" onClick={() => onStatus('cancelled')}><Ban size={14} /> لم تتم</button>}
            {s.canEdit && s.status !== 'pending' && <button className="btn btn--secondary btn--sm" onClick={() => onStatus('pending')}><RotateCcw size={14} /> إرجاعها غير مؤكدة</button>}
            {s.canEdit && <button className="btn btn--secondary btn--sm rs-danger" onClick={onDelete}><Trash2 size={14} /> حذف</button>}
            {!s.canEdit && <span className="rs-cell-sub">مؤكد — التعديل عليه من صلاحية المدير.</span>}
          </div>
        </div>
      )}
    </article>
  );
}

// ─── تأكيد طلبية معلّقة ───────────────────────────────────────────────────────

function ConfirmDialog({ api, sale, wait, onClose, onDone }: { api: Api; sale: Sale; wait: string | null; onClose: () => void; onDone: () => void }) {
  // ما ظهر في الملف أو جهّزه المذخر يسبق ما كُتب؛ الايتم الذي لم يظهر بعد يبقى بكميته
  const [rows, setRows] = useState(() => sale.lines.map((l) => {
    const quantity = l.fileQty ?? l.quantity;
    const bonusQty = l.fileQty != null ? l.fileBonus ?? 0 : l.bonusQty;
    return { id: l.id, itemName: l.itemName, quantity: String(quantity), bonusQty: bonusQty ? String(bonusQty) : '' };
  }));
  const [file, setFile] = useState<File | null>(null);
  const url = useObjectUrl(file);
  const [saving, setSaving] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  const changed = rows.some((r, i) => Number(r.quantity) !== sale.lines[i].quantity || (Number(r.bonusQty) || 0) !== sale.lines[i].bonusQty);
  // قبل انتهاء المهلة لا يؤكد المندوب إلا بالفاتورة
  const needsInvoice = sale.saleType === 'condition' && !sale.invoiceImage;
  const locked = !file && (!!wait || needsInvoice);
  const label = file ? 'تأكيد بالفاتورة' : locked ? 'أرفق الفاتورة للتأكيد' : changed ? 'تأكيد بالأرقام المعدّلة' : 'تأكيد بالأرقام نفسها';
  const setRow = (id: number, patch: Partial<(typeof rows)[number]>) => setRows(rs => rs.map(r => (r.id === id ? { ...r, ...patch } : r)));

  const submit = async () => {
    setSaving(true); setErr(null);
    try {
      const fd = new FormData();
      fd.append('lines', JSON.stringify(rows.map(r => ({ id: r.id, quantity: Number(r.quantity) || 0, bonusQty: Number(r.bonusQty) || 0 }))));
      if (file) fd.append('image', await compressImage(file), 'invoice.jpg');
      await api(`/${sale.id}/confirm`, { method: 'POST', body: fd });
      onDone();
    } catch (e: any) { setErr(e.message); setSaving(false); }
  };

  return (
    <div className="ro-modal" onClick={onClose}>
      <div className="ro-dialog ro-dialog--narrow" onClick={e => e.stopPropagation()}>
        <div className="ro-dialog__head">
          <strong>تأكيد مبيع «{sale.pharmacyName}»</strong>
          <button className="ro-icon-btn" aria-label="إغلاق" onClick={onClose}><X size={16} /></button>
        </div>
        <div className="ro-dialog__body">
          <div className="rs-confirm-lines">
            <div className="rs-confirm-line rs-confirm-line--head"><span>الايتم</span><span>الكمية</span><span>بونص</span></div>
            {rows.map(r => (
              <div key={r.id} className="rs-confirm-line">
                <span className="ro-strong">{r.itemName}</span>
                <input className="form-input" type="number" min={0} inputMode="numeric" aria-label={`كمية ${r.itemName}`} value={r.quantity} onChange={e => setRow(r.id, { quantity: e.target.value })} />
                <input className="form-input" type="number" min={0} inputMode="numeric" aria-label={`بونص ${r.itemName}`} value={r.bonusQty} onChange={e => setRow(r.id, { bonusQty: e.target.value })} />
              </div>
            ))}
          </div>
          {sale.fileNote && <div className="rs-wait-note">{sale.fileNote}</div>}
          {wait && <div className="rs-wait-note">يتاح التأكيد بالأرقام بعد {wait}، أو الآن بإرفاق الفاتورة.</div>}
          <div className="rs-hint">إن اختلف ما تجهّز عدّل الأرقام. الايتم الذي لم يتجهز اجعل كميته 0 فيُحذف من المبيع.</div>
          {usesInvoice(sale) && <InvoiceInput file={file} url={url} onChange={setFile} />}
          {err && <div className="ro-note ro-note--warn">⚠️ {err}</div>}
        </div>
        <div className="ro-dialog__foot">
          <button className="btn btn--primary" disabled={saving || locked} onClick={submit}>{saving ? 'جارٍ الحفظ…' : label}</button>
          <button className="btn btn--secondary" onClick={onClose}>إلغاء</button>
        </div>
      </div>
    </div>
  );
}

function InvoiceInput({ file, url, required = false, onChange }: { file: File | null; url: string | null; required?: boolean; onChange: (f: File | null) => void }) {
  return (
    <div className="rs-invoice">
      <label className="btn btn--secondary btn--sm">
        <Camera size={14} /> {file ? 'تغيير صورة الفاتورة' : 'إرفاق صورة الفاتورة'}{required && ' *'}
        <input type="file" accept="image/*" hidden onChange={e => { const f = e.target.files?.[0]; e.target.value = ''; if (f) onChange(f); }} />
      </label>
      {url && (
        <span className="rs-invoice__preview">
          <img src={url} alt="معاينة الفاتورة" />
          <button type="button" className="ro-link" onClick={() => onChange(null)}><X size={13} /> إزالة</button>
        </span>
      )}
    </div>
  );
}

// ─── نموذج تسجيل مبيع ─────────────────────────────────────────────────────────

interface FormLine { key: number; text: string; itemId: number | null; companyName: string; quantity: string; bonusQty: string }
const newLine = (text = '', itemId: number | null = null, companyName = ''): FormLine => ({ key: Date.now() + Math.random(), text, itemId, companyName, quantity: '', bonusQty: '' });

function SaleForm({ api, token, sale, onClose, onSaved }: { api: Api; token: string | null; sale: Sale | null; onClose: () => void; onSaved: () => void }) {
  const [items, setItems] = useState<CatalogItem[]>([]);
  const [areas, setAreas] = useState<string[]>([]);
  const [pharmacies, setPharmacies] = useState<{ name: string; areaName: string | null }[]>([]);
  const [warehouses, setWarehouses] = useState<string[]>([]);
  const [directory, setDirectory] = useState<{ id: number; name: string }[]>([]); // دليل «طلبيات المذاخر»
  const [saleType, setSaleType] = useState<SaleType | null>(sale?.saleType ?? null);
  const [head, setHead] = useState({
    saleDate: sale ? fmtDay(sale.saleDate) : today(),
    pharmacyName: sale?.pharmacyName ?? '',
    areaName: sale?.areaName ?? '',
    warehouseName: sale?.warehouseName ?? '',
    invoiceNumber: sale?.invoiceNumber ?? '',
    notes: sale?.notes ?? '',
  });
  const [lines, setLines] = useState<FormLine[]>(() => (sale?.lines ?? []).map(l => ({ key: Math.random(), text: l.itemName, itemId: l.itemId, companyName: l.companyName ?? '', quantity: String(l.quantity), bonusQty: l.bonusQty ? String(l.bonusQty) : '' })));
  const [file, setFile] = useState<File | null>(null);
  const url = useObjectUrl(file);
  const [pickItems, setPickItems] = useState(false);
  const [saving, setSaving] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const notesRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!token) return;
    const h = { Authorization: `Bearer ${token}` };
    fetch(`${API}/api/items`, { headers: h, cache: 'no-store' }).then(r => r.json()).then(j => setItems(Array.isArray(j?.data) ? j.data : [])).catch(() => {});
    fetch(`${API}/api/areas`, { headers: h }).then(r => r.json()).then(j => setAreas((j?.data ?? []).map((a: any) => a.name).filter(Boolean))).catch(() => {});
    const own = api<{ pharmacies: { name: string; areaName: string | null }[]; warehouses: string[] }>('/suggestions');
    own.then(r => setPharmacies(r.pharmacies)).catch(() => {});
    const listed = fetch(`${API}/api/rep-orders/warehouses`, { headers: h }).then(r => r.json()).then(j => (j?.warehouses ?? []).map((w: any) => ({ id: w.id as number, name: w.name as string }))).catch(() => [] as { id: number; name: string }[]);
    listed.then(setDirectory);
    Promise.all([own.catch(() => ({ warehouses: [] as string[] })), listed]).then(([o, d]) => setWarehouses([...new Set([...o.warehouses, ...d.map((w: { name: string }) => w.name)])]));
  }, [token, api]);

  const setLine = (key: number, patch: Partial<FormLine>) => setLines(ls => ls.map(l => (l.key === key ? { ...l, ...patch } : l)));
  const pickedIds = useMemo(() => new Set(lines.map(l => l.itemId).filter((x): x is number => x != null)), [lines]);
  const addItems = (picked: CatalogItem[], freeText: string | null) => {
    setLines(ls => [
      ...ls,
      ...picked.filter(i => !pickedIds.has(i.id)).map(i => newLine(i.name, i.id, itemCompany(i) ?? '')),
      ...(freeText ? [newLine(freeText)] : []),
    ]);
    setPickItems(false);
  };
  const onPharmacy = (name: string) => {
    const known = pharmacies.find(p => p.name === name);
    setHead(h => ({ ...h, pharmacyName: name, areaName: known?.areaName && !h.areaName ? known.areaName : h.areaName }));
  };
  // Enter و«التالي» بكيبورد الهاتف ينقلان للخانة التالية
  const onLinesKey = (e: React.KeyboardEvent<HTMLDivElement>) => {
    const el = e.target as HTMLInputElement;
    if (el.tagName !== 'INPUT' || e.key !== 'Enter') return;
    e.preventDefault();
    const fields = Array.from(e.currentTarget.querySelectorAll<HTMLInputElement>('input'));
    const target = fields[fields.indexOf(el) + 1] ?? notesRef.current;
    target?.focus();
    target?.select();
  };
  const type = typeOf(saleType);
  const isOrder = saleType === 'warehouse';
  // تحويل طلبية محفوظة إلى لكوديشن يطلب فاتورتها هنا، ما لم تكن مرفقة
  const invoiceRequired = saleType === 'condition' && (!sale || (sale.saleType !== 'condition' && !sale.invoiceImage));
  const linked = !!sale?.order; // طلبية مذخر قائمة: نوعها ثابت
  const knownWarehouse = directory.find(w => w.name === head.warehouseName.trim());
  const pickType = (t: SaleType) => {
    setSaleType(t);
    if (t !== 'condition') setFile(null);
  };

  const submit = async () => {
    setErr(null);
    if (!sale && !saleType) return setErr('اختر نوع الطلبية: مكتب أو مذخر أو لكوديشن أو ميركاتو');
    if (isOrder && !head.warehouseName.trim()) return setErr('اختر المذخر');
    const valid = lines.filter(l => l.text.trim() && Number(l.quantity) > 0);
    if (!head.pharmacyName.trim()) return setErr('اسم الصيدلية مطلوب');
    if (!head.areaName.trim()) return setErr('المنطقة مطلوبة');
    if (!valid.length) return setErr('أضف ايتماً واحداً على الأقل مع كميته');
    if (invoiceRequired && !file) return setErr('أرفق صورة الفاتورة — إلزامية لطلبية اللكوديشن');
    setSaving(true);
    try {
      const data = {
        ...head,
        saleType,
        ...(isOrder && knownWarehouse ? { warehouseId: knownWarehouse.id } : {}),
        lines: valid.map(l => ({ itemId: l.itemId, itemName: l.text.trim(), companyName: l.companyName || null, quantity: Number(l.quantity), bonusQty: Number(l.bonusQty) || 0 })),
      };
      const fd = new FormData();
      fd.append('data', JSON.stringify(data));
      if (file && invoiceRequired) fd.append('image', await compressImage(file), 'invoice.jpg');
      await api(sale ? `/${sale.id}` : '', { method: sale ? 'PUT' : 'POST', body: fd });
      onSaved();
    } catch (e: any) { setErr(e.message); setSaving(false); }
  };

  return (
    <div className="ro-modal" onClick={onClose}>
      <div className="ro-dialog" onClick={e => e.stopPropagation()}>
        <div className="ro-dialog__head">
          <strong>{sale ? 'تعديل المبيع' : 'تسجيل مبيع'}</strong>
          <button className="ro-icon-btn" aria-label="إغلاق" onClick={onClose}><X size={16} /></button>
        </div>
        <div className="ro-dialog__body">
          <div className="rs-types" role="radiogroup" aria-label="نوع الطلبية">
            {SALE_TYPES.map(t => (
              <button
                key={t.key} type="button" role="radio" aria-checked={saleType === t.key} className={saleType === t.key ? 'is-active' : ''}
                disabled={linked ? t.key !== 'warehouse' : !!sale && t.key === 'warehouse'} onClick={() => pickType(t.key)}
              >
                <t.icon size={18} /><b>{t.label}</b>
              </button>
            ))}
          </div>
          {type && <div className="rs-hint">{type.hint}</div>}

          <div className="ro-form-grid">
            <label className="ro-field">التاريخ
              <input className="form-input" type="date" value={head.saleDate} onChange={e => setHead(h => ({ ...h, saleDate: e.target.value }))} />
            </label>
            <label className="ro-field">الصيدلية *
              <input className="form-input" list="rs-pharmacies" value={head.pharmacyName} onChange={e => onPharmacy(e.target.value)} />
              <datalist id="rs-pharmacies">{pharmacies.map(p => <option key={p.name} value={p.name} />)}</datalist>
            </label>
            <label className="ro-field">المنطقة *
              <input className="form-input" list="rs-areas" value={head.areaName} onChange={e => setHead(h => ({ ...h, areaName: e.target.value }))} />
              <datalist id="rs-areas">{areas.map(a => <option key={a} value={a} />)}</datalist>
            </label>
            {saleType !== 'office' && (
              <label className="ro-field">{isOrder ? 'المذخر *' : 'المذخر'}
                <input className="form-input" list="rs-warehouses" value={head.warehouseName} onChange={e => setHead(h => ({ ...h, warehouseName: e.target.value }))} />
                <datalist id="rs-warehouses">{(isOrder ? directory.map(w => w.name) : warehouses).map(w => <option key={w} value={w} />)}</datalist>
              </label>
            )}
            {!isOrder && (
              <label className="ro-field">رقم الفاتورة
                <input className="form-input" value={head.invoiceNumber} onChange={e => setHead(h => ({ ...h, invoiceNumber: e.target.value }))} />
              </label>
            )}
          </div>
          {isOrder && head.warehouseName.trim() && !knownWarehouse && <div className="rs-wait-note">هذا المذخر ليس في دليل المذاخر: تُحفظ الطلبية، ولا تُرسل حتى يُختار لها مذخر من الدليل في «طلبيات المذاخر».</div>}

          <div className="ro-form-lines" onKeyDown={onLinesKey}>
            {lines.length > 0 && <div className="ro-form-line ro-form-line--head"><span>الايتم</span><span>الشركة</span><span>الكمية</span><span>بونص</span><span /></div>}
            {lines.map(l => (
              <div key={l.key} className="ro-form-line">
                <div className="ro-line-item"><span className="ro-strong">{l.text}</span>{l.itemId && l.companyName && <span className="ro-show-sm ro-muted ro-small"> — {l.companyName}</span>}</div>
                {l.itemId
                  ? <div className="ro-line-co ro-muted">{l.companyName || '—'}</div>
                  : <input className="form-input" enterKeyHint="next" placeholder="الشركة" value={l.companyName} onChange={e => setLine(l.key, { companyName: e.target.value })} />}
                <input className="form-input" type="number" min={1} inputMode="numeric" enterKeyHint="next" placeholder="الكمية" aria-label={`كمية ${l.text}`} value={l.quantity} onChange={e => setLine(l.key, { quantity: e.target.value })} />
                <input className="form-input" type="number" min={0} inputMode="numeric" enterKeyHint="next" placeholder="بونص" aria-label={`بونص ${l.text}`} value={l.bonusQty} onChange={e => setLine(l.key, { bonusQty: e.target.value })} />
                <button className="ro-icon-btn" tabIndex={-1} title="حذف السطر" onClick={() => setLines(ls => ls.filter(x => x.key !== l.key))}><Trash2 size={14} /></button>
              </div>
            ))}
            <button className="btn btn--secondary btn--sm ro-self-start" onClick={() => setPickItems(true)}><Plus size={14} /> {lines.length ? 'ايتمات أخرى' : 'اختيار الايتمات'}</button>
          </div>
          {pickItems && <ItemPicker items={items} have={pickedIds} onAdd={addItems} onClose={() => setPickItems(false)} />}

          <label className="ro-field">ملاحظات
            <input ref={notesRef} className="form-input" value={head.notes} onChange={e => setHead(h => ({ ...h, notes: e.target.value }))} />
          </label>
          {invoiceRequired && <InvoiceInput file={file} url={url} required onChange={setFile} />}

          {err && <div className="ro-note ro-note--warn">⚠️ {err}</div>}
        </div>
        <div className="ro-dialog__foot">
          <button className="btn btn--primary" disabled={saving} onClick={submit}>{saving ? 'جارٍ الحفظ…' : 'حفظ'}</button>
          <button className="btn btn--secondary" onClick={onClose}>إلغاء</button>
        </div>
      </div>
    </div>
  );
}
