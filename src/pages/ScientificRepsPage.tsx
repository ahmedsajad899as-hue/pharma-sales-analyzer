import { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import { useBackHandler } from '../hooks/useBackHandler';
import { useAuth } from '../context/AuthContext';
import { useLanguage } from '../context/LanguageContext';
import PharmacyRepKindModal from '../components/PharmacyRepKindModal';

const API = import.meta.env.VITE_API_URL || '';

/** Normalize Arabic for fuzzy comparison: strip ال, unify أإآ→ا, ة/ه→ه, ى→ي, no diacritics */
const normalizeAr = (s: string): string =>
  s.trim()
    .toLowerCase()
    .replace(/[\u0623\u0625\u0622\u0671]/g, '\u0627')  // أ إ آ → ا
    .replace(/[\u0629\u0647]/g, '\u0647')               // ة/ه → ه
    .replace(/\u0649/g, '\u064A')                        // ى → ي
    .replace(/\u0640/g, '')                              // tatweel
    .replace(/[\u064B-\u065F]/g, '')                    // diacritics
    .replace(/(^|\s)\u0627\u0644/g, '$1')               // remove ال
    .replace(/\s+/g, ' ')
    .trim();

/**
 * مفتاح المكان: نفس منطق normalizeAreaName في الخادم
 * (server/lib/itemResolver.js) — يُسقط بادئات «حي/محله/قضاء/ناحيه» فوق
 * تطبيع normalizeAr، فيصير «حي الجامعه» و«جامعه» مكاناً واحداً.
 */
const normalizeAreaAr = (s: string): string =>
  normalizeAr(s).replace(/^(حي |محله |قضاء |ناحيه )/, '');

/**
 * يطوي صفوف المناطق التي تمثّل نفس المكان إلى عنصر واحد — للعرض فقط.
 *
 * لماذا: جدول Area يحمل صفاً منفصلاً لكل حساب (`@@unique([name, userId])`)،
 * والاستيراد يعيّن عمداً كل الصفوف المطابقة للاسم حتى لا تضيع مبيعة مرتبطة
 * بأي نسخة — فمنطقة واحدة كانت تظهر حتى ٥ مرات في الشاشة. كل المعرّفات تبقى
 * محفوظة في `ids` ليعمل الحذف على المجموعة كاملة، والحفظ يرسل selAreas كما هي.
 */
const collapseAreas = (areas: NamedItem[]): Array<NamedItem & { ids: number[] }> => {
  const byKey = new Map<string, NamedItem & { ids: number[] }>();
  for (const a of areas) {
    const key = normalizeAreaAr(a.name);
    const hit = byKey.get(key);
    if (!hit) { byKey.set(key, { ...a, ids: [a.id] }); continue; }
    hit.ids.push(a.id);
    // نُبقي الاسم الأوصف: «حي الجامعه» أوضح من «جامعه»
    if (a.name.length > hit.name.length) hit.name = a.name;
  }
  return [...byKey.values()];
};

/** Keep one entry per place by normalized name */
const deduplicateAreas = (areas: NamedItem[]): NamedItem[] =>
  collapseAreas(areas).map(({ ids, ...a }) => a);

interface NamedItem  { id: number; name: string; }
interface Company    { id: number; name: string; items: NamedItem[]; }
interface ScientificRep {
  id: number; name: string; phone?: string; email?: string; company?: string; notes?: string; isActive: boolean;
  areas: NamedItem[]; items: NamedItem[]; companies: NamedItem[]; commercialReps: NamedItem[];
  _isUser?: boolean; // true for company-linked reps (not standalone)
  repKind?: string;              // 'pharmacy' = فارمسي لاين (server/lib/pharmacyRep.js)
  customerInfoLabels?: string[];
  officeSource?: string | null;
  marketerScope?: 'baghdad' | 'province'; // للمسوقين فقط — تصنيفهم بدل الشركة
}

// المسوّق لا ينتمي لشركة: تُسند له كل شركات المكتب للعمل على ايتماتها فقط.
const isMarketer = (rep: { repKind?: string }) => rep.repKind === 'pharmacy';
const marketerGroupName = (rep: { marketerScope?: string }) =>
  rep.marketerScope === 'province' ? 'مسوقين المحافظات' : 'مسوقين بغداد';
const MarketerTag = ({ rep, small }: { rep: { marketerScope?: string }; small?: boolean }) => (
  <span className="tag" title="المسوّق يعمل على ايتمات شركات المكتب ولا يُصنَّف تحت شركة"
    style={{ background: '#ecfdf5', color: '#047857', border: '1px solid #a7f3d0', ...(small ? { fontSize: 11 } : {}) }}>
    🏪 {marketerGroupName(rep)}
  </span>
);

type ModalType = 'add' | 'edit' | 'assign' | null;
type AssignTab = 'areas' | 'companies' | 'items' | 'commercialReps';
type AreaViewMode = 'flat' | 'byRep';
interface CommercialWithAreas { id: number; name: string; areas: NamedItem[]; }

// ─── Global block panel — kinds a manager can hide from scientific-rep reports ──
type BlockKind = 'commercial' | 'area' | 'item' | 'pharmacy' | 'customerInfo';
const BLOCK_KIND_CONFIG: Record<BlockKind, { label: string; icon: string; placeholder: string; endpoint: string; hint?: string }> = {
  commercial:   { label: 'مندوب تجاري',      icon: '👤', placeholder: 'اكتب اسم مندوب تجاري…',              endpoint: 'blocked-commercials' },
  area:         { label: 'منطقة',            icon: '📍', placeholder: 'اكتب اسم منطقة…',                    endpoint: 'blocked/area' },
  item:         { label: 'آيتم',             icon: '💊', placeholder: 'اكتب اسم آيتم…',                      endpoint: 'blocked/item' },
  pharmacy:     { label: 'صيدلية',           icon: '🏥', placeholder: 'اكتب اسم صيدلية…',                    endpoint: 'blocked/pharmacy' },
  // حجب جزئي داخل حقل حر: أي اسم يُكتب هنا يُخفي كل صف يحتوي حقل «معلومات
  // الزبون» فيه على هذا الاسم كجزء من نصه — لا مطابقة تامة كبقية الأنواع أعلاه.
  customerInfo: { label: 'معلومات الزبون',   icon: '📇', placeholder: 'اكتب اسماً لحجبه من حقل معلومات الزبون…', endpoint: 'blocked/customerInfo',
    hint: 'يُخفي أي صف يحتوي حقل «معلومات الزبون» فيه على هذا الاسم، ولو كان جزءاً من نص أطول.' },
};

export default function ScientificRepsPage({ activeFileIds = [] }: { activeFileIds?: number[] }) {
  const { token, user } = useAuth();
  const { t } = useLanguage();
  const authH = () => ({ Authorization: `Bearer ${token}` });
  const [reps, setReps]         = useState<ScientificRep[]>([]);
  const [loading, setLoading]   = useState(true);
  const [error, setError]       = useState('');
  const [modal, setModal]       = useState<ModalType>(null);
  const [selected, setSelected] = useState<ScientificRep | null>(null);
  const [kindRep, setKindRep]   = useState<ScientificRep | null>(null); // مودال «فارمسي لاين»

  // Form fields
  const [fName, setFName]       = useState('');
  const [fPhone, setFPhone]     = useState('');
  const [fEmail, setFEmail]     = useState('');
  const [fCompany, setFCompany] = useState('');
  const [fNotes, setFNotes]     = useState('');

  // Assignment modal
  const [assignTab, setAssignTab]           = useState<AssignTab>('areas');
  const [selAreas, setSelAreas]             = useState<NamedItem[]>([]);
  const [selItems, setSelItems]             = useState<NamedItem[]>([]);
  const [selCommercial, setSelCommercial]   = useState<NamedItem[]>([]);
  const [itemsPopup, setItemsPopup]         = useState<number | null>(null); // rep.id whose items popup is open
  const itemsPopupRef                       = useRef<HTMLDivElement>(null);
  const [areasPopup, setAreasPopup]         = useState<number | null>(null); // rep.id whose areas popup is open
  const areasPopupRef                       = useRef<HTMLDivElement>(null);

  // Back button: close open modal/popup in priority order
  useBackHandler([
    [modal !== null,         () => setModal(null)],
    [itemsPopup !== null,    () => setItemsPopup(null)],
    [areasPopup !== null,    () => setAreasPopup(null)],
  ]);
  const [allAreas, setAllAreas]             = useState<NamedItem[]>([]);
  const [allItems, setAllItems]             = useState<NamedItem[]>([]);
  const [allCommercial, setAllCommercial]   = useState<NamedItem[]>([]);
  const [newAreaName, setNewAreaName]       = useState('');
  const [newItemName, setNewItemName]       = useState('');
  const [search, setSearch]                 = useState('');
  const [saving, setSaving]                 = useState(false);
  const [assignError, setAssignError]       = useState('');
  const [areaViewMode, setAreaViewMode]       = useState<AreaViewMode>('flat');
  const [allCommercialWithAreas, setAllCommercialWithAreas] = useState<CommercialWithAreas[]>([]);
  const [selectedCommRepId, setSelectedCommRepId] = useState<number | null>(null);
  const [allCompanies, setAllCompanies]           = useState<Company[]>([]);
  const [selCompanies, setSelCompanies]           = useState<NamedItem[]>([]);
  const [filterCompanyId, setFilterCompanyId]     = useState<number | 'all'>('all');

  // ─── Company-first browsing: group reps by company, drill in on click ──────
  const [companyFilterKey, setCompanyFilterKey]   = useState<string | null>(null);
  interface CompanyGroupView { key: string; name: string; reps: ScientificRep[] }
  const companyGroups = useMemo<CompanyGroupView[]>(() => {
    const map = new Map<string, CompanyGroupView>();
    for (const rep of reps) {
      if (isMarketer(rep)) {
        const key = `m:${rep.marketerScope === 'province' ? 'province' : 'baghdad'}`;
        if (!map.has(key)) map.set(key, { key, name: marketerGroupName(rep), reps: [] });
        map.get(key)!.reps.push(rep);
        continue;
      }
      const cos: NamedItem[] = (rep.companies && rep.companies.length > 0)
        ? rep.companies
        : (rep.company ? [{ id: -1, name: rep.company }] : []);
      if (cos.length === 0) {
        const key = '__none__';
        if (!map.has(key)) map.set(key, { key, name: t.sciReps.noCompanyGroup, reps: [] });
        map.get(key)!.reps.push(rep);
        continue;
      }
      for (const c of cos) {
        const key = `c:${normalizeAr(c.name).toLowerCase()}`;
        if (!map.has(key)) map.set(key, { key, name: c.name, reps: [] });
        const grp = map.get(key)!;
        if (!grp.reps.some(r => r.id === rep.id)) grp.reps.push(rep);
      }
    }
    // الشركات أولاً ثم مجموعات المسوقين (ليست شركات).
    const rank = (g: CompanyGroupView) => g.key.startsWith('m:') ? 1 : 0;
    return [...map.values()].sort((a, b) => rank(a) - rank(b) || a.name.localeCompare(b.name, 'ar'));
  }, [reps, t]);
  // Reset a stale filter (e.g. after the underlying reps/companies changed)
  useEffect(() => {
    if (companyFilterKey && !companyGroups.some(g => g.key === companyFilterKey)) setCompanyFilterKey(null);
  }, [companyGroups, companyFilterKey]);
  const showCompanyPicker = companyGroups.length > 1;
  const visibleReps = !showCompanyPicker
    ? reps
    : (companyFilterKey ? (companyGroups.find(g => g.key === companyFilterKey)?.reps ?? []) : []);

  // ─── Global block panel (commercial reps / areas / items) ──────────────────
  // Manager types a commercial rep / area / item name → matching sales/returns
  // are hidden from ALL scientific-rep reports (but stay visible in the overall
  // analysis). Collapsed behind a small icon by default.
  const [blockPanelOpen, setBlockPanelOpen] = useState(false);
  const [blockingEnabled, setBlockingEnabled] = useState(true); // master on/off (natural state = on)
  const [blockingToggling, setBlockingToggling] = useState(false);
  // استبعاد مبيعات/مرتجعات المذاخر عن تقارير المندوبين العلميين — مفتاح مستقل، مُفعّل افتراضياً
  const [excludeWarehouse, setExcludeWarehouse] = useState(true);
  const [excludeWarehouseToggling, setExcludeWarehouseToggling] = useState(false);
  // الحالة الفعلية من السيرفر وصلت؟ قبلها الزر معطّل — كانت الضغطة تقلب القيمة الافتراضية لا المحفوظة.
  const [excludeWarehouseReady, setExcludeWarehouseReady] = useState(false);
  // نطاق الاستبعاد: أسماء الشركات المشمولة (فارغ = كل الشركات).
  const [excludeWarehouseCompanies, setExcludeWarehouseCompanies] = useState<string[]>([]);
  const [whScopeOpen, setWhScopeOpen] = useState(false);
  // إظهار «المندوب العام» لمدراء الشركات في التحليل الشامل — مطفأ افتراضياً (مخفي).
  const [showGeneralRep, setShowGeneralRep] = useState(false);
  const [showGeneralRepToggling, setShowGeneralRepToggling] = useState(false);
  const [showGeneralRepReady, setShowGeneralRepReady] = useState(false);
  // الشركات الرئيسية لمدراء الشركات (null = لم تصل → تُعرض كل شركات المندوبين).
  const [whPrimaryCompanies, setWhPrimaryCompanies] = useState<string[] | null>(null);
  const whScopeRef = useRef<HTMLDivElement>(null);
  const [blockKind, setBlockKind]           = useState<BlockKind>('commercial');
  const [blockedLists, setBlockedLists]     = useState<Record<BlockKind, { id: number; name: string; enabled: boolean }[]>>({ commercial: [], area: [], item: [], pharmacy: [], customerInfo: [] });
  // حجب جزئي: مناطق محددة لمندوب تجاري محدد (لا المندوب كاملاً)
  const [blockedRepAreas, setBlockedRepAreas] = useState<{ id: number; commercialRepName: string; areaName: string; enabled: boolean }[]>([]);
  const [repAreaPickerRepId, setRepAreaPickerRepId] = useState<number | ''>('');
  // حجب جزئي: آيتم محدد مرتبط باسم معيّن داخل «معلومات الزبون» (لا الاسم كاملاً)
  const [blockedCustomerInfoItems, setBlockedCustomerInfoItems] = useState<{ id: number; customerInfoName: string; itemName: string; enabled: boolean }[]>([]);
  // منتقي أسماء متعدد مستقل عن blockInput فوق — يعرض كل القيم الفعلية الموجودة
  // بحقل «معلومات الزبون» (كفلتر إكسل) ليختار المستخدم منها اسماً أو أكثر دفعة
  // واحدة، فتُجلب الآيتمات المشتركة بين كل الأسماء المختارة معاً.
  const [ciSelectedNames, setCiSelectedNames] = useState<string[]>([]);
  const [ciNameInput, setCiNameInput] = useState('');
  const [showCiNameSuggest, setShowCiNameSuggest] = useState(false);
  const ciNameSuggestRef = useRef<HTMLDivElement>(null);
  const [ciItemsForPicked, setCiItemsForPicked] = useState<{ id: number; name: string }[]>([]);
  const [ciItemsLoading, setCiItemsLoading] = useState(false);
  const [blockInput, setBlockInput]         = useState('');
  const [blockSaving, setBlockSaving]       = useState(false);
  const [blockError, setBlockError]         = useState('');
  const [blockSuggestSources, setBlockSuggestSources] = useState<Record<BlockKind, string[]>>({ commercial: [], area: [], item: [], pharmacy: [], customerInfo: [] });
  const [showBlockSuggest, setShowBlockSuggest] = useState(false);
  const blockSuggestRef                     = useRef<HTMLDivElement>(null);
  // ─── Load ──────────────────────────────────────────────────
  const load = useCallback(async () => {
    setLoading(true);
    try {
      // company_manager: show only system reps (created by Master Admin, linked via company assignments)
      // Other roles: standalone mode — show only manually-created reps scoped to this user
      const isCompanyMgr = user?.role === 'company_manager';
      const apiUrl = isCompanyMgr
        ? `${API}/api/scientific-reps?excludeStandalone=1`
        : `${API}/api/scientific-reps?standalone=1`;
      const r = await fetch(apiUrl, { headers: authH() });
      let j: any;
      try { j = await r.json(); } catch { throw new Error(`${t.common.serverError} (HTTP ${r.status})`); }
      if (!r.ok) throw new Error(j.error || `HTTP ${r.status}`);
      setReps(Array.isArray(j.data) ? j.data : []);
    } catch (err: any) { setError(`${t.sciReps.errorLoad}: ${err.message || t.sciReps.errorUnknown}`); }
    finally { setLoading(false); }
  }, [token, user?.role]);

  useEffect(() => { load(); }, [load]);

  // Load the three block lists + their respective name pools (for autocomplete suggestions)
  const loadBlocked = useCallback(async () => {
    try {
      const parseList = async (r: Response) => {
        const j = await r.json().catch(() => ({}));
        return r.ok && Array.isArray(j.data) ? j.data : [];
      };
      const [bComm, bArea, bItem, bPharm, bCustInfo, bRepArea, bCustInfoItem, cRes, aRes, iRes, pRes, ciRes] = await Promise.all([
        fetch(`${API}/api/scientific-reps/blocked-commercials`,  { headers: authH() }),
        fetch(`${API}/api/scientific-reps/blocked/area`,         { headers: authH() }),
        fetch(`${API}/api/scientific-reps/blocked/item`,         { headers: authH() }),
        fetch(`${API}/api/scientific-reps/blocked/pharmacy`,     { headers: authH() }),
        fetch(`${API}/api/scientific-reps/blocked/customerInfo`, { headers: authH() }),
        fetch(`${API}/api/scientific-reps/blocked-rep-areas`,    { headers: authH() }),
        fetch(`${API}/api/scientific-reps/blocked-customer-info-items`, { headers: authH() }),
        fetch(`${API}/api/representatives`,                      { headers: authH() }),
        fetch(`${API}/api/areas`,                                { headers: authH() }),
        fetch(`${API}/api/items`,                                { headers: authH() }),
        fetch(`${API}/api/customers`,                            { headers: authH() }),
        fetch(`${API}/api/customer-info-values`,                 { headers: authH() }),
      ]);
      const [commList, areaBlockList, itemBlockList, pharmBlockList, customerInfoBlockList, repAreaList, customerInfoItemList] = await Promise.all([
        parseList(bComm), parseList(bArea), parseList(bItem), parseList(bPharm), parseList(bCustInfo), parseList(bRepArea), parseList(bCustInfoItem),
      ]);
      setBlockedLists({ commercial: commList, area: areaBlockList, item: itemBlockList, pharmacy: pharmBlockList, customerInfo: customerInfoBlockList });
      setBlockedRepAreas(repAreaList);
      setBlockedCustomerInfoItems(customerInfoItemList);

      // master on/off state
      fetch(`${API}/api/scientific-reps/blocking-enabled`, { headers: authH() })
        .then(r => r.json()).then(j => { if (typeof j?.data?.enabled === 'boolean') setBlockingEnabled(j.data.enabled); })
        .catch(() => {});

      const namesOf = async (r: Response) => {
        const j = await r.json().catch(() => ({}));
        const list = Array.isArray(j.data) ? j.data : (Array.isArray(j) ? j : []);
        return [...new Set(list.map((x: any) => x.name).filter(Boolean))] as string[];
      };
      const [commNames, areaNames, itemNames, pharmNames, customerInfoNames] = await Promise.all([
        namesOf(cRes), namesOf(aRes), namesOf(iRes), namesOf(pRes), namesOf(ciRes),
      ]);
      setBlockSuggestSources({ commercial: commNames, area: areaNames, item: itemNames, pharmacy: pharmNames, customerInfo: customerInfoNames });
    } catch { /* non-fatal */ }
  }, [token]);
  useEffect(() => { loadBlocked(); }, [loadBlocked]);

  // مفتاح المذاخر يُجلب وحده فوراً (لا ينتظر قوائم الحجب والأسماء الثقيلة أعلاه).
  useEffect(() => {
    let alive = true;
    fetch(`${API}/api/scientific-reps/exclude-warehouse-sales`, { headers: authH() })
      .then(r => r.json())
      .then(j => {
        if (!alive) return;
        if (typeof j?.data?.enabled === 'boolean') setExcludeWarehouse(j.data.enabled);
        if (Array.isArray(j?.data?.companies)) setExcludeWarehouseCompanies(j.data.companies);
        if (Array.isArray(j?.data?.primaryCompanies)) setWhPrimaryCompanies(j.data.primaryCompanies);
      })
      .catch(() => {})
      .finally(() => { if (alive) setExcludeWarehouseReady(true); });
    return () => { alive = false; };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [token]);

  useEffect(() => {
    let alive = true;
    fetch(`${API}/api/scientific-reps/show-general-rep`, { headers: authH() })
      .then(r => r.json())
      .then(j => { if (alive && typeof j?.data?.enabled === 'boolean') setShowGeneralRep(j.data.enabled); })
      .catch(() => {})
      .finally(() => { if (alive) setShowGeneralRepReady(true); });
    return () => { alive = false; };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [token]);

  useEffect(() => {
    if (!whScopeOpen) return;
    const h = (e: MouseEvent) => { if (whScopeRef.current && !whScopeRef.current.contains(e.target as Node)) setWhScopeOpen(false); };
    document.addEventListener('mousedown', h);
    return () => document.removeEventListener('mousedown', h);
  }, [whScopeOpen]);

  const toggleBlocking = async () => {
    const next = !blockingEnabled;
    setBlockingToggling(true);
    setBlockingEnabled(next); // optimistic
    try {
      const r = await fetch(`${API}/api/scientific-reps/blocking-enabled`, {
        method: 'PATCH', headers: { 'Content-Type': 'application/json', ...authH() }, body: JSON.stringify({ enabled: next }),
      });
      if (!r.ok) throw new Error('فشل');
      window.dispatchEvent(new CustomEvent('report-data-changed'));
    } catch { setBlockingEnabled(!next); }
    finally { setBlockingToggling(false); }
  };

  // حفظ مفتاح المذاخر (+ نطاق الشركات اختيارياً). بعد النجاح تُمسح تقارير المندوبين
  // المخزّنة في صفحة التقارير ويُعاد جلب المعروض — بدونه كان التقرير يبقى بالأرقام القديمة
  // حتى دقيقتين (والتحميل المسبق حتى 10 دقائق).
  const saveExcludeWarehouse = async (enabled: boolean, companies?: string[]) => {
    const prev = { enabled: excludeWarehouse, companies: excludeWarehouseCompanies };
    setExcludeWarehouseToggling(true);
    setExcludeWarehouse(enabled); // optimistic
    if (companies) setExcludeWarehouseCompanies(companies);
    try {
      const r = await fetch(`${API}/api/scientific-reps/exclude-warehouse-sales`, {
        method: 'PATCH', headers: { 'Content-Type': 'application/json', ...authH() },
        body: JSON.stringify(companies ? { enabled, companies } : { enabled }),
      });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(j?.message || 'فشل');
      if (typeof j?.data?.enabled === 'boolean') setExcludeWarehouse(j.data.enabled);
      if (Array.isArray(j?.data?.companies)) setExcludeWarehouseCompanies(j.data.companies);
      window.dispatchEvent(new CustomEvent('report-data-changed'));
    } catch {
      setExcludeWarehouse(prev.enabled);
      setExcludeWarehouseCompanies(prev.companies);
    } finally { setExcludeWarehouseToggling(false); }
  };
  const toggleExcludeWarehouse = () => saveExcludeWarehouse(!excludeWarehouse);

  // «المندوب العام»: إظهار مبيعه وارجاعه لمدراء الشركات في التحليل الشامل — مطفأ افتراضياً.
  const toggleShowGeneralRep = async () => {
    const next = !showGeneralRep;
    setShowGeneralRepToggling(true);
    setShowGeneralRep(next); // optimistic
    try {
      const r = await fetch(`${API}/api/scientific-reps/show-general-rep`, {
        method: 'PATCH', headers: { 'Content-Type': 'application/json', ...authH() }, body: JSON.stringify({ enabled: next }),
      });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error('فشل');
      if (typeof j?.data?.enabled === 'boolean') setShowGeneralRep(j.data.enabled);
      window.dispatchEvent(new CustomEvent('report-data-changed'));
    } catch { setShowGeneralRep(!next); }
    finally { setShowGeneralRepToggling(false); }
  };
  const WH_MARKETERS = '__marketers__';
  const whLabel = (c: string) => c === WH_MARKETERS ? 'المسوقين' : c;
  const toggleWhCompany = (name: string) => {
    const key = normalizeAr(name).toLowerCase();
    const has = excludeWarehouseCompanies.some(c => normalizeAr(c).toLowerCase() === key);
    const next = has
      ? excludeWarehouseCompanies.filter(c => normalizeAr(c).toLowerCase() !== key)
      : [...excludeWarehouseCompanies, name];
    saveExcludeWarehouse(excludeWarehouse, next);
  };

  const addBlock = async (rawName: string) => {
    const name = rawName.trim();
    if (!name) return;
    if (blockedLists[blockKind].some(b => normalizeAr(b.name) === normalizeAr(name))) { setBlockInput(''); setShowBlockSuggest(false); return; }
    setBlockSaving(true); setBlockError('');
    try {
      const r = await fetch(`${API}/api/scientific-reps/${BLOCK_KIND_CONFIG[blockKind].endpoint}`, {
        method: 'POST', headers: { 'Content-Type': 'application/json', ...authH() },
        body: JSON.stringify({ name }),
      });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(j.error || 'فشل الحجب');
      setBlockedLists(prev => ({
        ...prev,
        [blockKind]: prev[blockKind].some(b => b.id === j.data.id) ? prev[blockKind] : [...prev[blockKind], j.data],
      }));
      setBlockInput(''); setShowBlockSuggest(false);
    } catch (err: any) { setBlockError(err.message); }
    finally { setBlockSaving(false); }
  };

  const removeBlock = async (kind: BlockKind, id: number) => {
    setBlockedLists(prev => ({ ...prev, [kind]: prev[kind].filter(b => b.id !== id) })); // optimistic
    try {
      const r = await fetch(`${API}/api/scientific-reps/${BLOCK_KIND_CONFIG[kind].endpoint}/${id}`, { method: 'DELETE', headers: authH() });
      if (!r.ok) loadBlocked(); // resync on failure
    } catch { loadBlocked(); }
  };

  // تعليق/استئناف حجب اسم مؤقتاً بلا حذفه من القائمة — للحالات التي يحتاج فيها
  // المستخدم إظهار اسم محجوب في ملف معيّن دون فقدانه من قائمة الحجب كلياً.
  const toggleBlockEnabled = async (kind: BlockKind, id: number, next: boolean) => {
    setBlockedLists(prev => ({ ...prev, [kind]: prev[kind].map(b => (b.id === id ? { ...b, enabled: next } : b)) })); // optimistic
    try {
      const r = await fetch(`${API}/api/scientific-reps/${BLOCK_KIND_CONFIG[kind].endpoint}/${id}`, {
        method: 'PATCH', headers: { 'Content-Type': 'application/json', ...authH() }, body: JSON.stringify({ enabled: next }),
      });
      if (!r.ok) loadBlocked();
    } catch { loadBlocked(); }
  };

  // ─── حجب جزئي: مناطق محددة لمندوب تجاري محدد ───────────────────────────────
  const addBlockedRepArea = async (repName: string, areaName: string) => {
    try {
      const r = await fetch(`${API}/api/scientific-reps/blocked-rep-areas`, {
        method: 'POST', headers: { 'Content-Type': 'application/json', ...authH() },
        body: JSON.stringify({ repName, areaName }),
      });
      const j = await r.json().catch(() => ({}));
      if (r.ok && j.data) setBlockedRepAreas(prev => (prev.some(b => b.id === j.data.id) ? prev : [...prev, j.data]));
      else loadBlocked();
    } catch { loadBlocked(); }
  };

  const removeBlockedRepArea = async (id: number) => {
    setBlockedRepAreas(prev => prev.filter(b => b.id !== id)); // optimistic
    try {
      const r = await fetch(`${API}/api/scientific-reps/blocked-rep-areas/${id}`, { method: 'DELETE', headers: authH() });
      if (!r.ok) loadBlocked();
    } catch { loadBlocked(); }
  };

  const toggleBlockedRepArea = async (id: number, next: boolean) => {
    setBlockedRepAreas(prev => prev.map(b => (b.id === id ? { ...b, enabled: next } : b))); // optimistic
    try {
      const r = await fetch(`${API}/api/scientific-reps/blocked-rep-areas/${id}`, {
        method: 'PATCH', headers: { 'Content-Type': 'application/json', ...authH() }, body: JSON.stringify({ enabled: next }),
      });
      if (!r.ok) loadBlocked();
    } catch { loadBlocked(); }
  };

  // ─── حجب جزئي: آيتم محدد مرتبط باسم معيّن داخل «معلومات الزبون» ────────────
  const addBlockedCustomerInfoItem = async (customerInfoName: string, itemName: string) => {
    try {
      const r = await fetch(`${API}/api/scientific-reps/blocked-customer-info-items`, {
        method: 'POST', headers: { 'Content-Type': 'application/json', ...authH() },
        body: JSON.stringify({ customerInfoName, itemName }),
      });
      const j = await r.json().catch(() => ({}));
      if (r.ok && j.data) setBlockedCustomerInfoItems(prev => (prev.some(b => b.id === j.data.id) ? prev : [...prev, j.data]));
      else loadBlocked();
    } catch { loadBlocked(); }
  };

  const removeBlockedCustomerInfoItem = async (id: number) => {
    setBlockedCustomerInfoItems(prev => prev.filter(b => b.id !== id)); // optimistic
    try {
      const r = await fetch(`${API}/api/scientific-reps/blocked-customer-info-items/${id}`, { method: 'DELETE', headers: authH() });
      if (!r.ok) loadBlocked();
    } catch { loadBlocked(); }
  };

  const toggleBlockedCustomerInfoItem = async (id: number, next: boolean) => {
    setBlockedCustomerInfoItems(prev => prev.map(b => (b.id === id ? { ...b, enabled: next } : b))); // optimistic
    try {
      const r = await fetch(`${API}/api/scientific-reps/blocked-customer-info-items/${id}`, {
        method: 'PATCH', headers: { 'Content-Type': 'application/json', ...authH() }, body: JSON.stringify({ enabled: next }),
      });
      if (!r.ok) loadBlocked();
    } catch { loadBlocked(); }
  };

  // إفراغ الاختيار عند مغادرة تبويب «معلومات الزبون»
  useEffect(() => {
    if (blockKind !== 'customerInfo') { setCiSelectedNames([]); setCiNameInput(''); setShowCiNameSuggest(false); }
  }, [blockKind]);

  // Fetch items that actually appear (contains-match) across ALL selected customer-info
  // values — powers the item checkboxes below, on-demand (no broad preload like
  // allCommercialWithAreas, since the universe of customer-info values can be large).
  useEffect(() => {
    if (ciSelectedNames.length === 0) { setCiItemsForPicked([]); return; }
    setCiItemsLoading(true);
    const qs = ciSelectedNames.map(n => `names=${encodeURIComponent(n)}`).join('&');
    fetch(`${API}/api/customer-info-items?${qs}`, { headers: authH() })
      .then(r => r.json())
      .then(j => setCiItemsForPicked(Array.isArray(j.data) ? j.data : []))
      .catch(() => setCiItemsForPicked([]))
      .finally(() => setCiItemsLoading(false));
  }, [ciSelectedNames, token]);

  // Close the customer-info name suggestion dropdown on outside click (same
  // rationale as the blockSuggestRef effect below it).
  useEffect(() => {
    if (!showCiNameSuggest) return;
    const handler = (e: MouseEvent) => {
      if (ciNameSuggestRef.current && !ciNameSuggestRef.current.contains(e.target as Node)) setShowCiNameSuggest(false);
    };
    document.addEventListener('mousedown', handler);
    return () => document.removeEventListener('mousedown', handler);
  }, [showCiNameSuggest]);

  const toggleCiSelectedName = (name: string) => {
    setCiSelectedNames(prev => (
      prev.some(n => normalizeAr(n) === normalizeAr(name)) ? prev.filter(n => normalizeAr(n) !== normalizeAr(name)) : [...prev, name]
    ));
  };

  // آيتم واحد قد يكون محجوباً جزئياً لبعض الأسماء المختارة دون الأخرى — التفعيل
  // يحجبه لكل الأسماء المختارة معاً، والإلغاء يزيل كل أزواجه القائمة معها.
  const toggleItemForSelectedNames = (itemName: string) => {
    const pairs = ciSelectedNames.map(name => ({
      name,
      row: blockedCustomerInfoItems.find(b => normalizeAr(b.customerInfoName) === normalizeAr(name) && normalizeAr(b.itemName) === normalizeAr(itemName)),
    }));
    const allBlocked = pairs.every(p => p.row);
    if (allBlocked) pairs.forEach(p => p.row && removeBlockedCustomerInfoItem(p.row.id));
    else pairs.forEach(p => { if (!p.row) addBlockedCustomerInfoItem(p.name, itemName); });
  };

  // Close the block-suggestions dropdown on outside click — without this, it stays
  // open (nothing else dismisses it) and its absolutely-positioned overlay can sit on
  // top of the blocked-reps chip list right below, swallowing clicks meant for the
  // ✕ "remove" button on an already-blocked chip.
  useEffect(() => {
    if (!showBlockSuggest) return;
    const handler = (e: MouseEvent) => {
      if (blockSuggestRef.current && !blockSuggestRef.current.contains(e.target as Node)) {
        setShowBlockSuggest(false);
      }
    };
    document.addEventListener('mousedown', handler);
    return () => document.removeEventListener('mousedown', handler);
  }, [showBlockSuggest]);

  // Close items popup on outside click
  useEffect(() => {
    if (itemsPopup === null) return;
    const handler = (e: MouseEvent) => {
      if (itemsPopupRef.current && !itemsPopupRef.current.contains(e.target as Node)) {
        setItemsPopup(null);
      }
    };
    document.addEventListener('mousedown', handler);
    return () => document.removeEventListener('mousedown', handler);
  }, [itemsPopup]);

  // Close areas popup on outside click
  useEffect(() => {
    if (areasPopup === null) return;
    const handler = (e: MouseEvent) => {
      if (areasPopupRef.current && !areasPopupRef.current.contains(e.target as Node)) {
        setAreasPopup(null);
      }
    };
    document.addEventListener('mousedown', handler);
    return () => document.removeEventListener('mousedown', handler);
  }, [areasPopup]);

  // AI assistant page-action listener
  useEffect(() => {
    const handler = (e: Event) => {
      const { action } = (e as CustomEvent).detail || {};
      if (action === 'open-add-sci-rep') {
        setFName(''); setFPhone(''); setFEmail(''); setFCompany(''); setFNotes('');
        setModal('add');
      }
    };
    window.addEventListener('ai-page-action', handler);
    const pending = (window as any).__aiPendingAction;
    if (pending) { (window as any).__aiPendingAction = null; handler(new CustomEvent('ai-page-action', { detail: pending })); }
    return () => window.removeEventListener('ai-page-action', handler);
  }, []);

  const loadAllOptions = useCallback(async () => {
    const safe = (p: Promise<any>) => p.catch(() => ({ data: [] }));
    // Items: if active files are selected, show only items from those files
    const itemsUrl = activeFileIds.length > 0
      ? `${API}/api/items-by-files?fileIds=${activeFileIds.join(',')}`
      : `${API}/api/items`;
    const [ar, it, cr, crAreas, co] = await Promise.all([
      safe(fetch(`${API}/api/areas`,                              { headers: authH() }).then(r => r.json())),
      safe(fetch(itemsUrl,                                        { headers: authH() }).then(r => r.json())),
      safe(fetch(`${API}/api/representatives`,                    { headers: authH() }).then(r => r.json())),
      safe(fetch(`${API}/api/representatives/with-sales-areas`,   { headers: authH() }).then(r => r.json())),
      safe(fetch(`${API}/api/companies`,                          { headers: authH() }).then(r => r.json())),
    ]);
    setAllAreas(deduplicateAreas(Array.isArray(ar.data) ? ar.data : []));
    setAllItems(Array.isArray(it.data) ? it.data : []);
    setAllCompanies(Array.isArray(co.data) ? co.data : []);
    const crList = Array.isArray(cr.data) ? cr.data : (Array.isArray(cr) ? cr : []);
    setAllCommercial(crList);
    const crAreasList = Array.isArray(crAreas.data) ? crAreas.data : [];
    const crWithAreas: CommercialWithAreas[] = crAreasList.filter((r: any) => r.areas?.length > 0);
    setAllCommercialWithAreas(crWithAreas);
    return { crWithAreas };
  }, [token, activeFileIds]);

  // ─── Open modals ───────────────────────────────────────────
  const openAdd = () => {
    setFName(''); setFPhone(''); setFEmail(''); setFCompany(''); setFNotes('');
    setModal('add');
  };

  const openEdit = (rep: ScientificRep) => {
    setSelected(rep);
    setFName(rep.name); setFPhone(rep.phone || ''); setFEmail(rep.email || ''); setFCompany(rep.company || ''); setFNotes(rep.notes || '');
    setModal('edit');
  };

  const openAssign = async (rep: ScientificRep) => {
    setSelected(rep);
    setSelAreas(rep.areas ?? []);
    setSelItems(rep.items ?? []);
    setSelCompanies(rep.companies ?? []);
    setSelCommercial(rep.commercialReps ?? []);
    setAssignTab('areas');
    setSearch('');
    setNewAreaName('');
    setNewItemName('');
    setAreaViewMode('flat');
    setSelectedCommRepId(null);
    setFilterCompanyId('all');
    setAssignError('');
    setModal('assign');           // افتح المودال أولاً حتى لو فشل التحميل
    try {
      await loadAllOptions();
      // NOTE: Auto-add removed intentionally.
      // Previously, this block auto-added commercial reps whose sales areas matched
      // the scientific rep's assigned areas. This caused a bug: any rep removed by
      // the user would be re-added automatically on the next modal open, making
      // removal impossible. Area-based auto-add is handled by toggleArea() instead.
    } catch (err: any) {
      setError(`${t.sciReps.errorAssignLoad}: ${err.message}`);
    }
  };

  // ─── Save ──────────────────────────────────────────────────
  const saveRep = async () => {
    if (!fName.trim()) return;
    setSaving(true);
    try {
      const body = { name: fName.trim(), phone: fPhone || null, email: fEmail || null, company: fCompany || null, notes: fNotes || null };
      if (modal === 'add') {
        const r = await fetch(`${API}/api/scientific-reps`, { method: 'POST', headers: { 'Content-Type': 'application/json', ...authH() }, body: JSON.stringify(body) });
        if (!r.ok) { const e = await r.json(); throw new Error(e.message || t.sciReps.errorAdd); }
      } else if (modal === 'edit' && selected) {
        const r = await fetch(`${API}/api/scientific-reps/${selected.id}`, { method: 'PATCH', headers: { 'Content-Type': 'application/json', ...authH() }, body: JSON.stringify(body) });
        if (!r.ok) { const e = await r.json(); throw new Error(e.message || t.sciReps.errorEdit); }
      }
      setModal(null); load();
    } catch (err: any) { setError(err.message); }
    finally { setSaving(false); }
  };

  const saveAssign = async () => {
    if (!selected) return;
    setSaving(true);
    try {
      const id = selected.id;
      const [r1, r2, r3, r4] = await Promise.all([
        fetch(`${API}/api/scientific-reps/${id}/areas`, {
          method: 'PUT', headers: { 'Content-Type': 'application/json', ...authH() },
          body: JSON.stringify({ areaNames: selAreas.map(a => a.name) }),
        }),
        fetch(`${API}/api/scientific-reps/${id}/items`, {
          method: 'PUT', headers: { 'Content-Type': 'application/json', ...authH() },
          body: JSON.stringify({ itemNames: selItems.map(i => i.name) }),
        }),
        fetch(`${API}/api/scientific-reps/${id}/companies`, {
          method: 'PUT', headers: { 'Content-Type': 'application/json', ...authH() },
          body: JSON.stringify({ companyIds: selCompanies.map(c => c.id) }),
        }),
        fetch(`${API}/api/scientific-reps/${id}/commercial-reps`, {
          method: 'PUT', headers: { 'Content-Type': 'application/json', ...authH() },
          body: JSON.stringify({ commercialRepIds: selCommercial.map(c => c.id) }),
        }),
      ]);
      for (const r of [r1, r2, r3, r4]) {
        if (!r.ok) {
          const j = await r.json().catch(() => ({}));
          throw new Error(j.error || j.message || `فشل الحفظ (HTTP ${r.status})`);
        }
      }
      setModal(null); load();
    } catch (err: any) { setAssignError(err.message); }
    finally { setSaving(false); }
  };

  const deleteRep = async (id: number) => {
    if (!confirm(t.sciReps.deleteConfirm)) return;
    const r = await fetch(`${API}/api/scientific-reps/${id}`, { method: 'DELETE', headers: authH() });
    if (!r.ok) {
      const j = await r.json().catch(() => ({}));
      alert(j.error || j.message || 'فشل حذف المندوب');
      return;
    }
    load();
  };

  // ─── Toggle helpers ────────────────────────────────────────
  const toggleArea = (a: NamedItem) => {
    const isSelected = selAreas.some(x => x.id === a.id);
    setSelAreas(prev => isSelected ? prev.filter(x => x.id !== a.id) : [...prev, a]);

    // Auto-add/remove commercial reps whose sales areas include this area (matched by normalized name)
    const repsForArea = allCommercialWithAreas.filter(cr =>
      cr.areas.some(ca => normalizeAr(ca.name) === normalizeAr(a.name))
    );
    if (repsForArea.length === 0) return;

    if (isSelected) {
      // When deselecting an area: remove its reps only if they have NO other selected areas
      const remainingAreas = selAreas.filter(x => x.id !== a.id);
      setSelCommercial(prev => prev.filter(cr => {
        const repFull = allCommercialWithAreas.find(r => r.id === cr.id);
        if (!repFull) return true; // keep unknown
        const stillNeeded = repFull.areas.some(ra => remainingAreas.some(sel => normalizeAr(sel.name) === normalizeAr(ra.name)));
        return stillNeeded;
      }));
    } else {
      // When selecting an area: auto-add matching commercial reps
      setSelCommercial(prev => {
        const existingIds = new Set(prev.map(x => x.id));
        const toAdd = repsForArea.filter(r => !existingIds.has(r.id)).map(r => ({ id: r.id, name: r.name }));
        return toAdd.length > 0 ? [...prev, ...toAdd] : prev;
      });
    }
  };

  const toggleItem = (i: NamedItem) =>
    setSelItems(prev => prev.some(x => x.id === i.id) ? prev.filter(x => x.id !== i.id) : [...prev, i]);

  // When checking a company → add its items; when unchecking → remove its items
  // (only removes items not shared by another still-selected company)
  const toggleCompany = (co: Company) => {
    const isSelected = selCompanies.some(x => x.id === co.id);
    if (isSelected) {
      // Remove company from selection
      const remainingCompanies = selCompanies.filter(x => x.id !== co.id);
      setSelCompanies(remainingCompanies);
      // Collect item IDs still covered by the remaining selected companies
      const stillCoveredIds = new Set(
        remainingCompanies.flatMap(rc => {
          const full = allCompanies.find(c => c.id === rc.id);
          return full ? full.items.map(i => i.id) : [];
        })
      );
      // Remove this company's items that are no longer covered by any selected company
      const removeIds = new Set(co.items.map(i => i.id));
      setSelItems(prev => prev.filter(i => !removeIds.has(i.id) || stillCoveredIds.has(i.id)));
    } else {
      // Add company and its items
      setSelCompanies(prev => [...prev, { id: co.id, name: co.name }]);
      setSelItems(prev => {
        const existing = new Set(prev.map(x => x.id));
        const newOnes = co.items.filter(i => !existing.has(i.id));
        return newOnes.length > 0 ? [...prev, ...newOnes] : prev;
      });
    }
  };

  const [deletingCompany, setDeletingCompany] = useState<number | null>(null);
  const deleteCompany = async (id: number) => {
    setDeletingCompany(id);
    try {
      const res = await fetch(`${API}/api/companies/${id}`, { method: 'DELETE', headers: authH() });
      if (!res.ok) { const j = await res.json(); throw new Error(j.error); }
      setAllCompanies(prev => prev.filter(c => c.id !== id));
      setSelCompanies(prev => prev.filter(c => c.id !== id));
    } catch (err: any) { setError(err.message || t.sciReps.errorDelete); }
    finally { setDeletingCompany(null); }
  };

  const toggleCommercial = (c: NamedItem) =>
    setSelCommercial(prev => prev.some(x => x.id === c.id) ? prev.filter(x => x.id !== c.id) : [...prev, c]);

  const addCustomArea = () => {
    const name = newAreaName.trim();
    if (!name || selAreas.some(a => normalizeAr(a.name) === normalizeAr(name))) return;
    setSelAreas(prev => [...prev, { id: Date.now(), name }]);
    setNewAreaName('');
  };

  const addCustomItem = () => {
    const name = newItemName.trim();
    if (!name || selItems.some(i => i.name === name)) return;
    setSelItems(prev => [...prev, { id: Date.now(), name }]);
    setNewItemName('');
  };

  // ─── Render ────────────────────────────────────────────────
  return (
    <div className="page">
      <div className="page-header">
        <div>
          <h1 className="page-title">{t.sciReps.title}</h1>
          <p className="page-subtitle">{t.sciReps.subtitle}</p>
        </div>
        {user?.role !== 'scientific_rep' && (
          <button className="btn btn--primary" onClick={openAdd}>{t.sciReps.addBtn}</button>
        )}
      </div>

      {error && (
        <div className="alert alert--error" style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }} onClick={() => setError('')}>
          <span>{error}</span>
          <button
            onClick={e => { e.stopPropagation(); setError(''); load(); }}
            style={{ background: '#fca5a5', border: 'none', borderRadius: 6, padding: '4px 10px', fontSize: 12, cursor: 'pointer', fontWeight: 700, color: '#7f1d1d', whiteSpace: 'nowrap' }}
          >
            {t.sciReps.retry}
          </button>
        </div>
      )}

      {/* ── Global block panel (commercial reps / areas / items) ── */}
      {user?.role !== 'scientific_rep' && (
        <div style={{ margin: '0 0 18px', display: 'flex', flexWrap: 'wrap', gap: 10, alignItems: 'flex-start' }}>
          <div ref={whScopeRef} style={{ position: 'relative', display: 'flex', alignItems: 'center', gap: 4 }}>
          <button onClick={toggleExcludeWarehouse} disabled={excludeWarehouseToggling || !excludeWarehouseReady}
            title={excludeWarehouse
              ? 'استبعاد مبيعات ومرتجعات المذاخر عن تقارير المندوبين العلميين — مُفعّل (اضغط للإيقاف)'
              : 'استبعاد مبيعات ومرتجعات المذاخر متوقّف — اضغط للتفعيل'}
            style={{
              display: 'flex', alignItems: 'center', gap: 6, padding: '7px 12px', borderRadius: 20,
              cursor: excludeWarehouseToggling || !excludeWarehouseReady ? 'default' : 'pointer', fontSize: 12, fontWeight: 700,
              border: `1.5px solid ${excludeWarehouse ? '#16a34a' : '#cbd5e1'}`,
              background: excludeWarehouse ? '#dcfce7' : '#f1f5f9',
              color: excludeWarehouse ? '#166534' : '#64748b',
              opacity: excludeWarehouseToggling || !excludeWarehouseReady ? 0.6 : 1,
            }}>
            <span style={{ width: 30, height: 16, borderRadius: 10, background: excludeWarehouse ? '#16a34a' : '#cbd5e1', position: 'relative', flexShrink: 0 }}>
              <span style={{ position: 'absolute', top: 2, left: excludeWarehouse ? 16 : 2, width: 12, height: 12, borderRadius: '50%', background: '#fff', transition: 'left .15s' }} />
            </span>
            🏬 استبعاد مبيعات المذاخر
          </button>
          {excludeWarehouse && excludeWarehouseReady && (
            <button onClick={() => setWhScopeOpen(o => !o)}
              title="اختيار الشركات/التيمات التي يُطبَّق عليها الاستبعاد — بلا اختيار = كل الشركات"
              style={{
                padding: '6px 10px', borderRadius: 20, fontSize: 11, fontWeight: 700, cursor: 'pointer',
                border: '1.5px solid #86efac', background: '#fff', color: '#166534', whiteSpace: 'nowrap',
              }}>
              {excludeWarehouseCompanies.length === 0
                ? 'كل الشركات ▾'
                : excludeWarehouseCompanies.length <= 2
                  ? `${excludeWarehouseCompanies.map(whLabel).join('، ')} ▾`
                  : `${excludeWarehouseCompanies.length} شركات ▾`}
            </button>
          )}
          {whScopeOpen && excludeWarehouse && (() => {
            const keyOf = (n: string) => normalizeAr(n).toLowerCase();
            const allGroupNames = companyGroups.filter(g => g.key.startsWith('c:')).map(g => g.name);
            // فقط الشركات الرئيسية لمدراء الشركات — شركات المندوبين الفرعية (ALFURAT، savvy pharma…) لا تُعرض.
            const primarySet = whPrimaryCompanies && whPrimaryCompanies.length ? new Set(whPrimaryCompanies.map(keyOf)) : null;
            const inPrimary = primarySet ? allGroupNames.filter(n => primarySet.has(keyOf(n))) : allGroupNames;
            const groupNames = primarySet && inPrimary.length === 0 ? whPrimaryCompanies! : inPrimary;
            // المسوقون لا يُصنَّفون تحت شركة — خيار مستقل.
            const withMarketers = reps.some(r => r.repKind === 'pharmacy') ? [...groupNames, WH_MARKETERS] : groupNames;
            const known = new Set(withMarketers.map(keyOf));
            const names = [...withMarketers, ...excludeWarehouseCompanies.filter(c => !known.has(keyOf(c)))];
            const picked = new Set(excludeWarehouseCompanies.map(keyOf));
            return (
              <div style={{
                position: 'absolute', top: 'calc(100% + 6px)', insetInlineStart: 0, zIndex: 50, minWidth: 230, maxWidth: 'min(320px, 90vw)',
                background: '#fff', border: '1px solid #e2e8f0', borderRadius: 12, boxShadow: '0 10px 30px rgba(15,23,42,.15)', padding: 10,
              }}>
                <div style={{ fontSize: 11, color: '#64748b', marginBottom: 8, lineHeight: 1.5 }}>
                  الشركات المشمولة بالاستبعاد. بلا اختيار = كل الشركات. غير المختارة تبقى مبيعات مذاخرها ظاهرة.
                </div>
                <label style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '5px 4px', fontSize: 12, fontWeight: 700, cursor: 'pointer', borderBottom: '1px solid #f1f5f9', marginBottom: 4 }}>
                  <input type="checkbox" checked={excludeWarehouseCompanies.length === 0} disabled={excludeWarehouseToggling}
                    onChange={() => { if (excludeWarehouseCompanies.length) saveExcludeWarehouse(excludeWarehouse, []); }} />
                  كل الشركات
                </label>
                <div style={{ maxHeight: 260, overflowY: 'auto' }}>
                  {names.length === 0 && <div style={{ fontSize: 12, color: '#94a3b8', padding: 4 }}>لا توجد شركات</div>}
                  {names.map(n => (
                    <label key={n} style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '5px 4px', fontSize: 12, cursor: 'pointer' }}>
                      <input type="checkbox" checked={picked.has(keyOf(n))} disabled={excludeWarehouseToggling} onChange={() => toggleWhCompany(n)} />
                      <span style={{ direction: 'ltr', unicodeBidi: 'plaintext' }}>{n === WH_MARKETERS ? '🏪 المسوقين' : n}</span>
                    </label>
                  ))}
                </div>
              </div>
            );
          })()}
          </div>
          <button onClick={toggleShowGeneralRep} disabled={showGeneralRepToggling || !showGeneralRepReady}
            title={showGeneralRep
              ? 'مبيع وارجاع «المندوب العام» يُحسب ضمن شركات المدراء في التحليل الشامل — اضغط للإيقاف'
              : '«المندوب العام» لا يُحسب لأي شركة: يظهر في «الكل» وفي «باقي الايتمات» بتبويب المحافظات فقط — اضغط لاحتسابه للشركات'}
            style={{
              display: 'flex', alignItems: 'center', gap: 6, padding: '7px 12px', borderRadius: 20,
              cursor: showGeneralRepToggling || !showGeneralRepReady ? 'default' : 'pointer', fontSize: 12, fontWeight: 700,
              border: `1.5px solid ${showGeneralRep ? '#2563eb' : '#cbd5e1'}`,
              background: showGeneralRep ? '#dbeafe' : '#f1f5f9',
              color: showGeneralRep ? '#1e40af' : '#64748b',
              opacity: showGeneralRepToggling || !showGeneralRepReady ? 0.6 : 1,
            }}>
            <span style={{ width: 30, height: 16, borderRadius: 10, background: showGeneralRep ? '#2563eb' : '#cbd5e1', position: 'relative', flexShrink: 0 }}>
              <span style={{ position: 'absolute', top: 2, left: showGeneralRep ? 16 : 2, width: 12, height: 12, borderRadius: '50%', background: '#fff', transition: 'left .15s' }} />
            </span>
            👤 احتساب المندوب العام للشركات
          </button>
          {(() => {
            const totalBlocked = Object.values(blockedLists).reduce((sum, list) => sum + list.length, 0);
            return !blockPanelOpen ? (
              <button
                onClick={() => { setBlockPanelOpen(true); if (allCommercialWithAreas.length === 0) loadAllOptions(); }}
                title="حجب مندوب تجاري / منطقة / آيتم / صيدلية / اسم داخل معلومات الزبون عن تقارير المندوبين العلميين، وعن التحليل الشامل للملفات المحوّلة لهم"
                style={{
                  display: 'flex', alignItems: 'center', gap: 7,
                  background: '#fef2f2', border: '1.5px solid #fecaca', color: '#b91c1c',
                  borderRadius: 10, padding: '7px 14px', fontSize: 13, fontWeight: 700, cursor: 'pointer',
                }}
              >
                🚫 حجب عن تقارير المندوبين العلميين
                {totalBlocked > 0 && (
                  <span style={{ background: '#fecaca', color: '#7f1d1d', borderRadius: 999, padding: '1px 8px', fontSize: 11, fontWeight: 800 }}>
                    {totalBlocked}
                  </span>
                )}
              </button>
            ) : (
              <div style={{ background: '#fff', border: '1.5px solid #fecaca', borderRadius: 12, padding: '14px 16px', boxShadow: '0 1px 4px rgba(0,0,0,.05)', maxWidth: 640 }}>
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 10 }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                    <span style={{ fontSize: 18 }}>🚫</span>
                    <span style={{ fontWeight: 800, fontSize: 14, color: '#b91c1c' }}>حجب عن تقارير المندوبين العلميين</span>
                  </div>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                    {/* Master on/off toggle — keeps the names but turns blocking on/off */}
                    <button onClick={toggleBlocking} disabled={blockingToggling}
                      title={blockingEnabled ? 'الحجب مُفعّل — اضغط للإيقاف (تبقى الأسماء محفوظة)' : 'الحجب متوقّف — اضغط للتفعيل'}
                      style={{ display: 'flex', alignItems: 'center', gap: 6, padding: '4px 10px', borderRadius: 20, cursor: blockingToggling ? 'default' : 'pointer', fontSize: 12, fontWeight: 700,
                        border: `1.5px solid ${blockingEnabled ? '#16a34a' : '#cbd5e1'}`, background: blockingEnabled ? '#dcfce7' : '#f1f5f9', color: blockingEnabled ? '#166534' : '#64748b', opacity: blockingToggling ? 0.6 : 1 }}>
                      <span style={{ width: 30, height: 16, borderRadius: 10, background: blockingEnabled ? '#16a34a' : '#cbd5e1', position: 'relative', flexShrink: 0 }}>
                        <span style={{ position: 'absolute', top: 2, left: blockingEnabled ? 16 : 2, width: 12, height: 12, borderRadius: '50%', background: '#fff', transition: 'left .15s' }} />
                      </span>
                      {blockingEnabled ? 'الحجب مُفعّل' : 'الحجب متوقّف'}
                    </button>
                    <button onClick={() => setBlockPanelOpen(false)} title="طي"
                      style={{ background: 'none', border: 'none', cursor: 'pointer', color: '#94a3b8', fontSize: 16, fontWeight: 800, padding: 2, lineHeight: 1 }}>✕</button>
                  </div>
                </div>

                {!blockingEnabled && (
                  <div style={{ fontSize: 12, color: '#92400e', background: '#fffbeb', border: '1px solid #fde68a', borderRadius: 8, padding: '6px 10px', marginBottom: 10, direction: 'rtl' }}>
                    ⏸️ الحجب متوقّف حالياً — الأسماء محفوظة لكنها لا تُطبّق على التقارير. فعّله من الزر أعلاه.
                  </div>
                )}

                {/* Kind tabs */}
                <div style={{ display: 'flex', gap: 6, marginBottom: 10 }}>
                  {(Object.keys(BLOCK_KIND_CONFIG) as BlockKind[]).map(k => {
                    const cfg = BLOCK_KIND_CONFIG[k];
                    const active = blockKind === k;
                    const count = blockedLists[k].length;
                    return (
                      <button
                        key={k}
                        onClick={() => { setBlockKind(k); setBlockInput(''); setShowBlockSuggest(false); setBlockError(''); }}
                        style={{
                          display: 'flex', alignItems: 'center', gap: 5,
                          padding: '5px 10px', borderRadius: 8, fontSize: 12, fontWeight: 700, cursor: 'pointer',
                          border: active ? '1.5px solid #dc2626' : '1.5px solid #e2e8f0',
                          background: active ? '#fef2f2' : '#fff',
                          color: active ? '#b91c1c' : '#64748b',
                        }}
                      >
                        {cfg.icon} {cfg.label}
                        {count > 0 && (
                          <span style={{ background: active ? '#fecaca' : '#f1f5f9', color: active ? '#7f1d1d' : '#64748b', borderRadius: 999, padding: '0 6px', fontSize: 10, fontWeight: 800 }}>
                            {count}
                          </span>
                        )}
                      </button>
                    );
                  })}
                </div>

                <div ref={blockSuggestRef} style={{ position: 'relative', display: 'flex', gap: 8 }}>
                  <input
                    className="form-input"
                    style={{ flex: 1, fontSize: 13 }}
                    placeholder={BLOCK_KIND_CONFIG[blockKind].placeholder}
                    value={blockInput}
                    onChange={e => { setBlockInput(e.target.value); setShowBlockSuggest(true); }}
                    onFocus={() => setShowBlockSuggest(true)}
                    onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); addBlock(blockInput); } }}
                  />
                  <button
                    className="btn btn--primary"
                    disabled={blockSaving || !blockInput.trim()}
                    onClick={() => addBlock(blockInput)}
                    style={{ whiteSpace: 'nowrap', background: '#dc2626', borderColor: '#dc2626' }}
                  >
                    {blockSaving ? '…' : 'حجب'}
                  </button>
                  {showBlockSuggest && blockInput.trim() && (() => {
                    const q = normalizeAr(blockInput);
                    const blockedNorm = new Set(blockedLists[blockKind].map(b => normalizeAr(b.name)));
                    const sugg = blockSuggestSources[blockKind].filter(n => normalizeAr(n).includes(q) && !blockedNorm.has(normalizeAr(n))).slice(0, 8);
                    if (sugg.length === 0) return null;
                    return (
                      <div style={{ position: 'absolute', top: '108%', right: 0, left: 0, zIndex: 50, background: '#fff', border: '1px solid #e2e8f0', borderRadius: 8, boxShadow: '0 8px 24px rgba(0,0,0,.12)', maxHeight: 220, overflowY: 'auto' }}>
                        {sugg.map(n => (
                          <div key={n}
                            onMouseDown={e => { e.preventDefault(); addBlock(n); }}
                            style={{ padding: '8px 12px', fontSize: 13, cursor: 'pointer', borderBottom: '1px solid #f1f5f9' }}
                            onMouseEnter={e => ((e.currentTarget as HTMLElement).style.background = '#fef2f2')}
                            onMouseLeave={e => ((e.currentTarget as HTMLElement).style.background = '#fff')}>
                            {n}
                          </div>
                        ))}
                      </div>
                    );
                  })()}
                </div>
                {BLOCK_KIND_CONFIG[blockKind].hint && (
                  <div style={{ fontSize: 11.5, color: '#9a3412', background: '#fff7ed', border: '1px solid #fed7aa', borderRadius: 8, padding: '5px 10px', marginTop: 6 }}>
                    💡 {BLOCK_KIND_CONFIG[blockKind].hint}
                  </div>
                )}
                {blockError && <div style={{ color: '#dc2626', fontSize: 12, marginTop: 6 }}>{blockError}</div>}
                {blockedLists[blockKind].length > 0 && (
                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginTop: 10 }}>
                    {blockedLists[blockKind].map(b => (
                      <span key={b.id} title={b.enabled ? 'اضغط على الاسم لتعليق الحجب مؤقتاً (يبقى بالقائمة)' : 'مُعلَّق — اضغط على الاسم لإعادة تفعيل الحجب'}
                        style={{
                          display: 'inline-flex', alignItems: 'center', gap: 6, borderRadius: 20, padding: '4px 12px', fontSize: 12, fontWeight: 700,
                          background: b.enabled ? '#fef2f2' : '#f8fafc',
                          color: b.enabled ? '#991b1b' : '#94a3b8',
                          border: `1px solid ${b.enabled ? '#fecaca' : '#e2e8f0'}`,
                        }}>
                        <span onClick={() => toggleBlockEnabled(blockKind, b.id, !b.enabled)}
                          style={{ cursor: 'pointer', textDecoration: b.enabled ? 'none' : 'line-through' }}>
                          {b.enabled ? BLOCK_KIND_CONFIG[blockKind].icon : '⏸️'} {b.name}
                        </span>
                        <button onClick={() => removeBlock(blockKind, b.id)} title="حذف نهائي من القائمة"
                          style={{ background: 'none', border: 'none', cursor: 'pointer', color: 'inherit', padding: 0, lineHeight: 1, fontSize: 13, fontWeight: 800, opacity: 0.7 }}>✕</button>
                      </span>
                    ))}
                  </div>
                )}

                {/* ── حجب جزئي: مناطق محددة لمندوب تجاري محدد (بدل حجبه بالكامل) ── */}
                {blockKind === 'commercial' && (
                  <div style={{ marginTop: 16, paddingTop: 12, borderTop: '1px dashed #fecaca' }}>
                    <div style={{ fontSize: 12.5, fontWeight: 800, color: '#9a3412', marginBottom: 8 }}>
                      🧩 أو حجب مناطق محددة لمندوب فقط (بدل حجبه بالكامل)
                    </div>
                    <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
                      <select className="form-input" style={{ fontSize: 13, minWidth: 200 }}
                        value={repAreaPickerRepId}
                        onChange={e => setRepAreaPickerRepId(e.target.value ? Number(e.target.value) : '')}>
                        <option value="">اختر مندوباً تجارياً…</option>
                        {allCommercialWithAreas.map(r => (
                          <option key={r.id} value={r.id}>{r.name} ({r.areas.length} منطقة)</option>
                        ))}
                      </select>
                    </div>
                    {repAreaPickerRepId !== '' && (() => {
                      const rep = allCommercialWithAreas.find(r => r.id === repAreaPickerRepId);
                      if (!rep) return null;
                      const repNorm = normalizeAr(rep.name);
                      const rowByAreaNorm = new Map(
                        blockedRepAreas.filter(b => normalizeAr(b.commercialRepName) === repNorm).map(b => [normalizeAr(b.areaName), b]),
                      );
                      return (
                        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginTop: 10 }}>
                          {rep.areas.map(a => {
                            const row = rowByAreaNorm.get(normalizeAr(a.name));
                            const blocked = !!row;
                            return (
                              <label key={a.id}
                                style={{
                                  display: 'inline-flex', alignItems: 'center', gap: 5, borderRadius: 20, padding: '4px 10px', fontSize: 12, fontWeight: 600, cursor: 'pointer',
                                  background: blocked ? '#fff7ed' : '#fff',
                                  color: blocked ? '#9a3412' : '#475569',
                                  border: `1px solid ${blocked ? '#fdba74' : '#e2e8f0'}`,
                                }}>
                                <input type="checkbox" checked={blocked}
                                  onChange={() => (row ? removeBlockedRepArea(row.id) : addBlockedRepArea(rep.name, a.name))}
                                  style={{ margin: 0 }} />
                                📍 {a.name}
                              </label>
                            );
                          })}
                        </div>
                      );
                    })()}

                    {blockedRepAreas.length > 0 && (() => {
                      const byRep = new Map<string, typeof blockedRepAreas>();
                      for (const b of blockedRepAreas) {
                        const key = b.commercialRepName;
                        if (!byRep.has(key)) byRep.set(key, []);
                        byRep.get(key)!.push(b);
                      }
                      return (
                        <div style={{ display: 'flex', flexDirection: 'column', gap: 6, marginTop: 12 }}>
                          {[...byRep.entries()].map(([repName, list]) => (
                            <div key={repName} style={{ fontSize: 12, color: '#334155', display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 6 }}>
                              <strong>👤 {repName}:</strong>
                              {list.map(b => (
                                <span key={b.id} title={b.enabled ? 'اضغط لتعليق حجب هذه المنطقة مؤقتاً' : 'مُعلَّق — اضغط لإعادة التفعيل'}
                                  style={{
                                    display: 'inline-flex', alignItems: 'center', gap: 5, borderRadius: 20, padding: '3px 10px', fontSize: 11.5, fontWeight: 700,
                                    background: b.enabled ? '#fff7ed' : '#f8fafc',
                                    color: b.enabled ? '#9a3412' : '#94a3b8',
                                    border: `1px solid ${b.enabled ? '#fdba74' : '#e2e8f0'}`,
                                  }}>
                                  <span onClick={() => toggleBlockedRepArea(b.id, !b.enabled)}
                                    style={{ cursor: 'pointer', textDecoration: b.enabled ? 'none' : 'line-through' }}>
                                    {b.enabled ? '📍' : '⏸️'} {b.areaName}
                                  </span>
                                  <button onClick={() => removeBlockedRepArea(b.id)} title="حذف نهائي"
                                    style={{ background: 'none', border: 'none', cursor: 'pointer', color: 'inherit', padding: 0, lineHeight: 1, fontSize: 12, fontWeight: 800, opacity: 0.7 }}>✕</button>
                                </span>
                              ))}
                            </div>
                          ))}
                        </div>
                      );
                    })()}
                  </div>
                )}

                {/* ── حجب جزئي: آيتمات محددة لاسم أو أكثر داخل معلومات الزبون (بدل حجبها بالكامل) ──
                     منتقي مستقل بالكامل عن الحقل الرئيسي فوق — يعرض كل القيم الفعلية
                     كفلتر إكسل ويدعم اختيار أكثر من اسم دفعة واحدة. */}
                {blockKind === 'customerInfo' && (
                  <div style={{ marginTop: 16, paddingTop: 12, borderTop: '1px dashed #fecaca' }}>
                    <div style={{ fontSize: 12.5, fontWeight: 800, color: '#9a3412', marginBottom: 8 }}>
                      🧩 أو حجب آيتمات محددة فقط لاسم/أسماء مختارة (بدل حجب كل مبيعاتها)
                    </div>

                    <div ref={ciNameSuggestRef} style={{ position: 'relative' }}>
                      <input
                        className="form-input"
                        style={{ width: '100%', fontSize: 13 }}
                        placeholder="اختر اسماً واحداً أو أكثر من قيم حقل معلومات الزبون…"
                        value={ciNameInput}
                        onChange={e => { setCiNameInput(e.target.value); setShowCiNameSuggest(true); }}
                        onFocus={() => setShowCiNameSuggest(true)}
                      />
                      {showCiNameSuggest && (() => {
                        const q = normalizeAr(ciNameInput);
                        const pool = blockSuggestSources.customerInfo;
                        const list = (q ? pool.filter(n => normalizeAr(n).includes(q)) : pool).slice(0, 200);
                        if (list.length === 0) {
                          return (
                            <div style={{ position: 'absolute', top: '105%', right: 0, left: 0, zIndex: 50, background: '#fff', border: '1px solid #e2e8f0', borderRadius: 8, boxShadow: '0 8px 24px rgba(0,0,0,.12)', padding: '8px 12px', fontSize: 12, color: '#94a3b8' }}>
                              لا قيم مطابقة في بياناتك.
                            </div>
                          );
                        }
                        return (
                          <div style={{ position: 'absolute', top: '105%', right: 0, left: 0, zIndex: 50, background: '#fff', border: '1px solid #e2e8f0', borderRadius: 8, boxShadow: '0 8px 24px rgba(0,0,0,.12)', maxHeight: 240, overflowY: 'auto' }}>
                            {list.map(n => {
                              const checked = ciSelectedNames.some(s => normalizeAr(s) === normalizeAr(n));
                              return (
                                <label key={n}
                                  onMouseDown={e => e.preventDefault()}
                                  style={{ display: 'flex', alignItems: 'center', gap: 7, padding: '7px 12px', fontSize: 13, cursor: 'pointer', borderBottom: '1px solid #f1f5f9', background: checked ? '#fef2f2' : '#fff' }}>
                                  <input type="checkbox" checked={checked} onChange={() => toggleCiSelectedName(n)} style={{ margin: 0 }} />
                                  {n}
                                </label>
                              );
                            })}
                          </div>
                        );
                      })()}
                    </div>

                    {ciSelectedNames.length > 0 && (
                      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginTop: 8 }}>
                        {ciSelectedNames.map(n => (
                          <span key={n}
                            style={{ display: 'inline-flex', alignItems: 'center', gap: 6, borderRadius: 20, padding: '4px 12px', fontSize: 12, fontWeight: 700, background: '#fef2f2', color: '#991b1b', border: '1px solid #fecaca' }}>
                            📇 {n}
                            <button onClick={() => toggleCiSelectedName(n)} title="إزالة من الاختيار"
                              style={{ background: 'none', border: 'none', cursor: 'pointer', color: 'inherit', padding: 0, lineHeight: 1, fontSize: 13, fontWeight: 800, opacity: 0.7 }}>✕</button>
                          </span>
                        ))}
                      </div>
                    )}

                    {ciSelectedNames.length === 0 ? (
                      <div style={{ fontSize: 12, color: '#94a3b8', marginTop: 8 }}>اختر اسماً واحداً أو أكثر أعلاه ليظهر لك الآيتمات المرتبطة بها هنا.</div>
                    ) : ciItemsLoading ? (
                      <div style={{ fontSize: 12, color: '#94a3b8', marginTop: 8 }}>...جاري التحميل</div>
                    ) : ciItemsForPicked.length === 0 ? (
                      <div style={{ fontSize: 12, color: '#94a3b8', marginTop: 8 }}>لا توجد آيتمات مرتبطة بهذه الأسماء في بياناتك.</div>
                    ) : (
                      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginTop: 10 }}>
                        {ciItemsForPicked.map(it => {
                          const blockedForAll = ciSelectedNames.every(name =>
                            blockedCustomerInfoItems.some(b => normalizeAr(b.customerInfoName) === normalizeAr(name) && normalizeAr(b.itemName) === normalizeAr(it.name)),
                          );
                          return (
                            <label key={it.id}
                              title={ciSelectedNames.length > 1 ? 'يحجب هذا الآيتم لكل الأسماء المختارة معاً' : undefined}
                              style={{
                                display: 'inline-flex', alignItems: 'center', gap: 5, borderRadius: 20, padding: '4px 10px', fontSize: 12, fontWeight: 600, cursor: 'pointer',
                                background: blockedForAll ? '#fff7ed' : '#fff',
                                color: blockedForAll ? '#9a3412' : '#475569',
                                border: `1px solid ${blockedForAll ? '#fdba74' : '#e2e8f0'}`,
                              }}>
                              <input type="checkbox" checked={blockedForAll} onChange={() => toggleItemForSelectedNames(it.name)} style={{ margin: 0 }} />
                              💊 {it.name}
                            </label>
                          );
                        })}
                      </div>
                    )}

                    {blockedCustomerInfoItems.length > 0 && (() => {
                      const byName = new Map<string, typeof blockedCustomerInfoItems>();
                      for (const b of blockedCustomerInfoItems) {
                        const key = b.customerInfoName;
                        if (!byName.has(key)) byName.set(key, []);
                        byName.get(key)!.push(b);
                      }
                      return (
                        <div style={{ display: 'flex', flexDirection: 'column', gap: 6, marginTop: 12 }}>
                          {[...byName.entries()].map(([name, list]) => (
                            <div key={name} style={{ fontSize: 12, color: '#334155', display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 6 }}>
                              <strong>📇 {name}:</strong>
                              {list.map(b => (
                                <span key={b.id} title={b.enabled ? 'اضغط لتعليق حجب هذا الآيتم مؤقتاً' : 'مُعلَّق — اضغط لإعادة التفعيل'}
                                  style={{
                                    display: 'inline-flex', alignItems: 'center', gap: 5, borderRadius: 20, padding: '3px 10px', fontSize: 11.5, fontWeight: 700,
                                    background: b.enabled ? '#fff7ed' : '#f8fafc',
                                    color: b.enabled ? '#9a3412' : '#94a3b8',
                                    border: `1px solid ${b.enabled ? '#fdba74' : '#e2e8f0'}`,
                                  }}>
                                  <span onClick={() => toggleBlockedCustomerInfoItem(b.id, !b.enabled)}
                                    style={{ cursor: 'pointer', textDecoration: b.enabled ? 'none' : 'line-through' }}>
                                    {b.enabled ? '💊' : '⏸️'} {b.itemName}
                                  </span>
                                  <button onClick={() => removeBlockedCustomerInfoItem(b.id)} title="حذف نهائي"
                                    style={{ background: 'none', border: 'none', cursor: 'pointer', color: 'inherit', padding: 0, lineHeight: 1, fontSize: 12, fontWeight: 800, opacity: 0.7 }}>✕</button>
                                </span>
                              ))}
                            </div>
                          ))}
                        </div>
                      );
                    })()}
                  </div>
                )}

                <p style={{ fontSize: 11.5, color: '#94a3b8', margin: '8px 0 0', lineHeight: 1.6 }}>
                  مبيعات وارجاعات العنصر المحجوب تُخفى من <strong>تقارير المندوبين العلميين</strong> دائماً، ومن <strong>التحليل الشامل</strong> أيضاً عند عرضه من قبل مندوب أو تيم ليدر تم تحويل الملف له — وتبقى ظاهرة فقط في تحليلك الشامل الخاص كمدير.
                </p>
              </div>
            );
          })()}
        </div>
      )}

      {loading ? (
        <div className="loading-spinner">{t.sciReps.loading}</div>
      ) : (
        <>
          {/* ── Company picker: pick a company first, then see its reps ── */}
          {showCompanyPicker && (
            companyFilterKey === null ? (
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(220px, 1fr))', gap: 12, marginBottom: 22 }}>
                {companyGroups.map(g => (
                  <button
                    key={g.key}
                    className="quick-action-card"
                    onClick={() => setCompanyFilterKey(g.key)}
                    style={{ cursor: 'pointer' }}
                  >
                    <div className="quick-action-icon" style={{ background: g.key.startsWith('m:') ? '#047857' : '#c2410c' }}>{g.key.startsWith('m:') ? '🏪' : '🏢'}</div>
                    <div style={{ flex: 1, minWidth: 0 }}>
                      <div className="quick-action-label">{g.name}</div>
                      <div className="quick-action-desc">{g.reps.length} {t.sciReps.repsCountSuffix}</div>
                    </div>
                    <span className="quick-action-arrow">‹</span>
                  </button>
                ))}
              </div>
            ) : (
              <div style={{ display: 'flex', alignItems: 'center', gap: 12, marginBottom: 18, flexWrap: 'wrap' }}>
                <button className="btn btn--secondary btn--sm" onClick={() => setCompanyFilterKey(null)}>
                  ‹ {t.sciReps.backToCompanies}
                </button>
                <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontWeight: 800, fontSize: 14, color: companyFilterKey.startsWith('m:') ? '#047857' : '#c2410c' }}>
                  {companyFilterKey.startsWith('m:') ? '🏪' : '🏢'} {companyGroups.find(g => g.key === companyFilterKey)?.name}
                </span>
              </div>
            )
          )}

          {(!showCompanyPicker || companyFilterKey !== null) && (
          <>
          {/* ── Desktop table ── */}
          <div className="rep-desktop-table table-wrapper">
            <table className="data-table">
              <thead>
                <tr>
                  <th>{t.sciReps.colNum}</th>
                  <th>{t.sciReps.colName}</th>
                  <th>{t.sciReps.colPhone}</th>
                  <th>{t.sciReps.colCompany}</th>
                  <th>{t.sciReps.colAreas}</th>
                  <th>{t.sciReps.colItems}</th>
                  <th>{t.reps.colAreas} / {t.reps.colName}</th>
                  <th>{t.reps.colStatus}</th>
                  <th>{t.sciReps.colActions}</th>
                </tr>
              </thead>
              <tbody>
                {visibleReps.length === 0 ? (
                  <tr><td colSpan={9} className="empty-row">{t.sciReps.noReps}</td></tr>
                ) : visibleReps.map(rep => (
                  <tr key={rep.id}>
                    <td>{rep.id}</td>
                    <td><strong>{rep.name}</strong>{rep.repKind === 'pharmacy' && <span className="tag" style={{ background: '#ecfdf5', color: '#047857', border: '1px solid #a7f3d0', fontSize: 11, marginInlineStart: 6 }}>🏪 فارمسي لاين</span>}{rep.notes && <div className="row-note">{rep.notes}</div>}</td>
                    <td>{rep.phone || '—'}</td>
                    <td>
                      <div className="tag-list">
                        {isMarketer(rep)
                          ? <MarketerTag rep={rep} />
                          : (rep.companies ?? []).length > 0
                          ? (rep.companies ?? []).map(c => <span key={c.id} className="tag" style={{ background: '#fff7ed', color: '#c2410c', border: '1px solid #fed7aa' }}>{c.name}</span>)
                          // لا شركات مُعيَّنة للمندوب نفسه — نعرض الشركة الرئيسية المُعيَّنة لحساب المستخدم بدلاً من فراغ
                          : rep.company
                            ? <span className="tag" style={{ background: '#fff7ed', color: '#c2410c', border: '1px solid #fed7aa' }}>{rep.company}</span>
                            : <span style={{ color: '#94a3b8' }}>—</span>
                        }
                      </div>
                    </td>
                    <td>
                      {/* المناطق مطوية على المكان: نسخ «حي X»/«X» عبر الحسابات شريحة واحدة */}
                      {(() => { const repAreas = collapseAreas(rep.areas); return (
                      <div className="tag-list" style={{ position: 'relative' }}>
                        {repAreas.length === 0
                          ? <span className="tag tag--blue">{t.sciReps.allAreas}</span>
                          : repAreas.slice(0, 4).map(a => <span key={a.id} className="tag tag--gray">{a.name}</span>)
                        }
                        {repAreas.length > 4 && (
                          <span
                            className="tag tag--gray"
                            onClick={e => { e.stopPropagation(); setAreasPopup(areasPopup === rep.id ? null : rep.id); }}
                            style={{ cursor: 'pointer', userSelect: 'none', background: '#e0e7ff', color: '#3730a3', border: '1px solid #a5b4fc', fontWeight: 700 }}>
                            +{repAreas.length - 4}
                          </span>
                        )}
                        {areasPopup === rep.id && (
                          <div ref={areasPopupRef} style={{
                            position: 'absolute', top: '110%', right: 0, zIndex: 400,
                            background: '#fff', border: '1.5px solid #e2e8f0', borderRadius: 10,
                            boxShadow: '0 8px 24px rgba(0,0,0,0.13)', padding: '10px 12px',
                            minWidth: 200, maxWidth: 320, maxHeight: 260, overflowY: 'auto',
                            direction: 'rtl',
                          }}>
                            <p style={{ margin: '0 0 8px', fontSize: 11, fontWeight: 700, color: '#3730a3', display: 'flex', alignItems: 'center', gap: 5 }}>
                              📍 كل المناطق ({repAreas.length})
                            </p>
                            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 5 }}>
                              {repAreas.map(a => (
                                <span key={a.id} style={{
                                  background: '#eef2ff', color: '#3730a3', border: '1px solid #c7d2fe',
                                  borderRadius: 20, padding: '3px 10px', fontSize: 12, fontWeight: 600,
                                }}>
                                  {a.name}
                                </span>
                              ))}
                            </div>
                          </div>
                        )}
                      </div>
                      ); })()}
                    </td>
                    <td>
                      <div className="tag-list" style={{ position: 'relative' }}>
                        {rep.items.length === 0
                          ? <span className="tag tag--green">{t.sciReps.allItems}</span>
                          : rep.items.slice(0, 3).map(i => <span key={i.id} className="tag tag--purple">{i.name}</span>)
                        }
                        {rep.items.length > 3 && (
                          <span
                            className="tag tag--gray"
                            onClick={e => { e.stopPropagation(); setItemsPopup(itemsPopup === rep.id ? null : rep.id); }}
                            style={{ cursor: 'pointer', userSelect: 'none', background: '#ede9fe', color: '#6d28d9', border: '1px solid #c4b5fd', fontWeight: 700 }}>
                            +{rep.items.length - 3} {t.sciReps.moreItemsSuffix}
                          </span>
                        )}
                        {itemsPopup === rep.id && (
                          <div ref={itemsPopupRef} style={{
                            position: 'absolute', top: '110%', right: 0, zIndex: 400,
                            background: '#fff', border: '1.5px solid #e2e8f0', borderRadius: 10,
                            boxShadow: '0 8px 24px rgba(0,0,0,0.13)', padding: '10px 12px',
                            minWidth: 200, maxWidth: 280, maxHeight: 260, overflowY: 'auto',
                            direction: 'rtl',
                          }}>
                            <p style={{ margin: '0 0 8px', fontSize: 11, fontWeight: 700, color: '#6d28d9', display: 'flex', alignItems: 'center', gap: 5 }}>
                              💊 كل الايتمات ({rep.items.length})
                            </p>
                            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 5 }}>
                              {rep.items.map(i => (
                                <span key={i.id} style={{
                                  background: '#f5f3ff', color: '#5b21b6', border: '1px solid #ddd6fe',
                                  borderRadius: 20, padding: '3px 10px', fontSize: 12, fontWeight: 600,
                                }}>
                                  {i.name}
                                </span>
                              ))}
                            </div>
                          </div>
                        )}
                      </div>
                    </td>
                    <td>
                      <div className="tag-list">
                        {rep.repKind === 'pharmacy' && rep.officeSource === 'warehouse'
                          ? <span className="tag" style={{ background: '#eff6ff', color: '#1d4ed8', border: '1px solid #bfdbfe' }} title="مبيعات المكتب = ميركاتو المرسَل لمذخر اليزن">🏬 مكتب: اليزن</span>
                          : rep.repKind === 'pharmacy'
                          ? ((rep.customerInfoLabels ?? []).length
                              ? (rep.customerInfoLabels ?? []).map(l => <span key={l} className="tag" style={{ background: '#ecfdf5', color: '#047857', border: '1px solid #a7f3d0' }}>📇 {l}</span>)
                              : <span className="tag" style={{ background: '#ecfdf5', color: '#047857', border: '1px solid #a7f3d0' }}>📇 كل الفارماسي</span>)
                          : rep.commercialReps.length === 0
                          ? <span className="tag tag--orange">{t.sciReps.allCommReps}</span>
                          : rep.commercialReps.slice(0, 2).map(c => <span key={c.id} className="tag tag--orange">{c.name}</span>)
                        }
                        {rep.repKind !== 'pharmacy' && rep.commercialReps.length > 2 && <span className="tag tag--gray">+{rep.commercialReps.length - 2}</span>}
                      </div>
                    </td>
                    <td>
                      <span className={`badge ${rep.isActive ? 'badge--green' : 'badge--red'}`}>
                        {rep.isActive ? t.sciReps.active : t.sciReps.inactive}
                      </span>
                    </td>
                    <td>
                      <div className="action-btns">
                        <button className="btn-icon btn-icon--blue"   onClick={() => openEdit(rep)}   title={t.sciReps.editTooltip}>✏️</button>
                        <button className="btn-icon btn-icon--green"  onClick={() => openAssign(rep)} title={t.sciReps.assignTooltip}>🔗</button>
                        <button className="btn-icon" onClick={() => setKindRep(rep)} title="نوع المندوب: علمي / فارمسي لاين">🏪</button>
                        {!rep._isUser && <button className="btn-icon btn-icon--red"    onClick={() => deleteRep(rep.id)} title={t.sciReps.deleteTooltip}>🗑️</button>}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          {/* ── Mobile card list ── */}
          <div className="rep-mobile-cards">
            {visibleReps.length === 0 ? (
              <div style={{ textAlign: 'center', color: '#94a3b8', padding: '32px 0', fontSize: 14 }}>{t.sciReps.noRepsHint}</div>
            ) : visibleReps.map(rep => (
              <div key={rep.id} className="rep-mobile-card">
                <div className="rep-mobile-card-header">
                  <div>
                    <div className="rep-mobile-card-name">{rep.name}{rep.repKind === 'pharmacy' && <span className="tag" style={{ background: '#ecfdf5', color: '#047857', border: '1px solid #a7f3d0', fontSize: 11, marginInlineStart: 6 }}>🏪 فارمسي لاين</span>}</div>
                    {rep.phone && <div style={{ fontSize: 12, color: '#64748b', marginTop: 2 }}>{rep.phone}</div>}
                    {rep.notes && <div style={{ fontSize: 11, color: '#94a3b8', marginTop: 2 }}>{rep.notes}</div>}
                  </div>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                    <span className={`badge ${rep.isActive ? 'badge--green' : 'badge--red'}`} style={{ fontSize: 11 }}>
                      {rep.isActive ? t.sciReps.active : t.sciReps.inactive}
                    </span>
                    <div className="rep-mobile-card-actions">
                      <button className="btn-icon btn-icon--blue"  onClick={() => openEdit(rep)}    title={t.sciReps.editTooltip}>✏️</button>
                      <button className="btn-icon btn-icon--green" onClick={() => openAssign(rep)}  title={t.sciReps.assignTooltip}>🔗</button>
                      <button className="btn-icon" onClick={() => setKindRep(rep)} title="نوع المندوب: علمي / فارمسي لاين">🏪</button>
                      {!rep._isUser && <button className="btn-icon btn-icon--red"   onClick={() => deleteRep(rep.id)} title={t.sciReps.deleteTooltip}>🗑️</button>}
                    </div>
                  </div>
                </div>

                {(isMarketer(rep) || (rep.companies ?? []).length > 0 || rep.company) && (
                  <div className="rep-mobile-card-row">
                    <span className="rep-mobile-card-label">{t.sciReps.labelCompany}</span>
                    <div className="tag-list" style={{ flex: 1 }}>
                      {isMarketer(rep)
                        ? <MarketerTag rep={rep} small />
                        : (rep.companies ?? []).length > 0
                        ? (rep.companies ?? []).map(c => <span key={c.id} className="tag" style={{ background: '#fff7ed', color: '#c2410c', border: '1px solid #fed7aa', fontSize: 11 }}>{c.name}</span>)
                        : <span className="tag" style={{ background: '#fff7ed', color: '#c2410c', border: '1px solid #fed7aa', fontSize: 11 }}>{rep.company}</span>
                      }
                    </div>
                  </div>
                )}

                <div className="rep-mobile-card-row">
                  <span className="rep-mobile-card-label">{t.sciReps.labelAreas}</span>
                  {(() => { const repAreas = collapseAreas(rep.areas); return (
                  <div className="tag-list" style={{ flex: 1 }}>
                    {repAreas.length === 0
                      ? <span className="tag tag--blue" style={{ fontSize: 11 }}>{t.sciReps.allAreas}</span>
                      : repAreas.slice(0, 4).map(a => <span key={a.id} className="tag tag--gray" style={{ fontSize: 11 }}>{a.name}</span>)
                    }
                    {repAreas.length > 4 && <span className="tag tag--gray" style={{ fontSize: 11 }}>+{repAreas.length - 4}</span>}
                  </div>
                  ); })()}
                </div>

                <div className="rep-mobile-card-row">
                  <span className="rep-mobile-card-label">{t.sciReps.labelItems}</span>
                  <div className="tag-list" style={{ flex: 1 }}>
                    {rep.items.length === 0
                      ? <span className="tag tag--green" style={{ fontSize: 11 }}>{t.sciReps.allItems}</span>
                      : <>
                          {rep.items.slice(0, 4).map(i => <span key={i.id} className="tag tag--purple" style={{ fontSize: 11 }}>{i.name}</span>)}
                          {rep.items.length > 4 && <span className="tag tag--gray" style={{ fontSize: 11 }}>+{rep.items.length - 4}</span>}
                        </>
                    }
                  </div>
                </div>

                {rep.commercialReps.length > 0 && (
                  <div className="rep-mobile-card-row">
                    <span className="rep-mobile-card-label">{t.sciReps.labelCommercial}</span>
                    <div className="tag-list" style={{ flex: 1 }}>
                      {rep.commercialReps.slice(0, 3).map(c => <span key={c.id} className="tag tag--orange" style={{ fontSize: 11 }}>{c.name}</span>)}
                      {rep.commercialReps.length > 3 && <span className="tag tag--gray" style={{ fontSize: 11 }}>+{rep.commercialReps.length - 3}</span>}
                    </div>
                  </div>
                )}
              </div>
            ))}
          </div>
          </>
          )}
        </>
      )}

      {kindRep && (
        <PharmacyRepKindModal rep={kindRep} token={token} activeFileIds={activeFileIds}
          onClose={() => setKindRep(null)}
          onSaved={() => { setKindRep(null); load(); }} />
      )}

      {/* Add / Edit Modal */}
      {(modal === 'add' || modal === 'edit') && (
        <div className="modal-overlay" onClick={() => setModal(null)}>
          <div className="modal" onClick={e => e.stopPropagation()}>
            <div className="modal-header">
              <h2>{modal === 'add' ? `➕ ${t.sciReps.addTitle}` : `✏️ ${t.sciReps.editTitle}`}</h2>
              <button className="modal-close" onClick={() => setModal(null)}>✕</button>
            </div>
            <div className="modal-body">
              <div className="form-group">
                <label className="form-label">{t.sciReps.formLabelName}</label>
                <input className="form-input" value={fName} onChange={e => setFName(e.target.value)} placeholder={t.sciReps.namePlaceholderFull} />
              </div>
              <div className="form-group">
                <label className="form-label">{t.sciReps.formLabelPhone}</label>
                <input className="form-input" value={fPhone} onChange={e => setFPhone(e.target.value)} placeholder="05xxxxxxxx" />
              </div>
              <div className="form-group">
                <label className="form-label">{t.sciReps.formLabelCompany}</label>
                <input className="form-input" value={fCompany} onChange={e => setFCompany(e.target.value)} placeholder={t.sciReps.companyNamePlaceholder} />
              </div>
              <div className="form-group">
                <label className="form-label">{t.sciReps.formLabelEmail}</label>
                <input className="form-input" value={fEmail} onChange={e => setFEmail(e.target.value)} placeholder="email@example.com" />
              </div>
              <div className="form-group">
                <label className="form-label">{t.sciReps.formLabelNotes}</label>
                <input className="form-input" value={fNotes} onChange={e => setFNotes(e.target.value)} placeholder={t.sciReps.notesOptionalPlaceholder} />
              </div>
            </div>
            <div className="modal-footer">
              <button className="btn btn--secondary" onClick={() => setModal(null)}>{t.sciReps.cancel}</button>
              <button className="btn btn--primary" onClick={saveRep} disabled={saving || !fName.trim()}>
                {saving ? t.sciReps.savingIcon : t.sciReps.save}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Assign Modal */}
      {modal === 'assign' && selected && (
        <div className="modal-overlay" onClick={() => setModal(null)}>
          <div className="modal modal--wide" onClick={e => e.stopPropagation()}>
            <div className="modal-header">
              <h2>🔗 {t.sciReps.assignTitle} — <span style={{ color: '#6366f1' }}>{selected.name}</span></h2>
              <button className="modal-close" onClick={() => setModal(null)}>✕</button>
            </div>

            {/* Tabs */}
            <div style={{ padding: '0 24px' }}>
              <div className="tabs">
                <button className={`tab ${assignTab === 'areas' ? 'tab--active' : ''}`} onClick={() => setAssignTab('areas')}>
                  📍 {t.sciReps.tabAreas} ({selAreas.length || t.sciReps.allLabel})
                </button>
                <button className={`tab ${assignTab === 'companies' ? 'tab--active' : ''}`} onClick={() => setAssignTab('companies')}>
                  🏢 {t.sciReps.tabCompanies} ({selCompanies.length || '—'})
                </button>
                <button className={`tab ${assignTab === 'items' ? 'tab--active' : ''}`} onClick={() => setAssignTab('items')}>
                  💊 {t.sciReps.tabItems} ({selItems.length || t.sciReps.allLabel})
                </button>
                <button className={`tab ${assignTab === 'commercialReps' ? 'tab--active' : ''}`} onClick={() => setAssignTab('commercialReps')}>
                  👤 {t.sciReps.tabCommReps} ({selCommercial.length || t.sciReps.allLabel})
                </button>
              </div>
            </div>

            <div className={`modal-body assign-body${assignTab !== 'commercialReps' ? ' assign-body--dual' : ''}`}>

              {/* ── Companies tab ────────────────────────────────────────── */}
              {assignTab === 'companies' ? (
                <div style={{ display: 'flex', flex: 1, overflow: 'hidden', height: '100%' }}>

                  {/* LEFT — available companies checklist */}
                  <div style={{ flex: '0 0 52%', borderLeft: '1px solid #e2e8f0', display: 'flex', flexDirection: 'column', padding: '16px 14px' }}>
                    {(() => {
                      const realCos   = allCompanies.filter(c => c.items.length > 0);
                      const orphanCos = allCompanies.filter(c => c.items.length === 0);
                      return (
                        <>
                          <div style={{ fontWeight: 700, fontSize: '13px', color: '#475569', marginBottom: '8px' }}>
                            {t.sciReps.availableCompanies}
                            <span style={{ marginRight: '6px', background: '#e2e8f0', borderRadius: '999px', padding: '1px 8px', fontSize: '11px', color: '#64748b' }}>
                              {realCos.length}
                            </span>
                          </div>
                          {realCos.length === 0 ? (
                            <p className="form-hint" style={{ color: '#f59e0b' }}>{t.sciReps.noCompaniesWarning}</p>
                          ) : (
                            <div className="options-list" style={{ flex: 1 }}>
                              {realCos.map(co => (
                                <label key={co.id} className="option-row" style={{ alignItems: 'flex-start', gap: '8px', padding: '8px 4px' }}>
                                  <input
                                    type="checkbox"
                                    checked={selCompanies.some(x => x.id === co.id)}
                                    onChange={() => toggleCompany(co)}
                                    style={{ marginTop: '2px', accentColor: '#c2410c' }}
                                  />
                                  <div style={{ flex: 1 }}>
                                    <div style={{ fontWeight: 700, color: '#1e293b', fontSize: '13px' }}>{co.name}</div>
                                    <div style={{ fontSize: '11px', color: '#64748b', marginTop: '2px' }}>
                                      {co.items.length} {t.sciReps.itemSingular}: {co.items.slice(0, 4).map(i => i.name).join(t.sciReps.listSep)}
                                      {co.items.length > 4 && ` … +${co.items.length - 4}`}
                                    </div>
                                    {selCompanies.some(x => x.id === co.id) ? (
                                      <div
                                        style={{ fontSize: '11px', color: '#2563eb', marginTop: '3px', cursor: 'pointer', textDecoration: 'underline' }}
                                        onClick={e => { e.preventDefault(); setFilterCompanyId(co.id); setSearch(''); setAssignTab('items'); }}
                                      >
                                        {t.sciReps.viewInItemsTabPre} {co.items.length} {t.sciReps.viewInItemsTabPost}
                                      </div>
                                    ) : null}
                                  </div>
                                </label>
                              ))}
                            </div>
                          )}

                          {/* Orphan companies — 0 items: likely customer/pharmacy names */}
                          {orphanCos.length > 0 && (
                            <div style={{ marginTop: '10px', borderTop: '1px dashed #fca5a5', paddingTop: '8px' }}>
                              <div style={{ fontSize: '12px', color: '#ef4444', fontWeight: 700, marginBottom: '6px' }}>
                                {t.sciReps.orphanCompaniesPrefix} ({orphanCos.length}) {t.sciReps.orphanCompaniesSuffix}
                              </div>
                              {orphanCos.map(co => (
                                <div key={co.id} style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '5px 4px', borderRadius: '6px', background: '#fff1f2', marginBottom: '4px' }}>
                                  <span style={{ fontSize: '13px', color: '#6b7280' }}>🚫 {co.name}</span>
                                  <button
                                    onClick={() => deleteCompany(co.id)}
                                    disabled={deletingCompany === co.id}
                                    style={{ background: '#fee2e2', color: '#b91c1c', border: 'none', borderRadius: '5px', padding: '2px 8px', fontSize: '11px', cursor: 'pointer', fontWeight: 700 }}
                                  >
                                    {deletingCompany === co.id ? '...' : t.sciReps.deleteCompanyBtn}
                                  </button>
                                </div>
                              ))}
                            </div>
                          )}
                        </>
                      );
                    })()}
                  </div>

                  {/* RIGHT — selected companies tags */}
                  <div style={{ flex: '0 0 48%', display: 'flex', flexDirection: 'column', padding: '16px 14px', background: '#fafafa', overflow: 'hidden' }}>
                    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: '10px' }}>
                      <span style={{ fontWeight: 700, fontSize: '13px', color: '#475569' }}>{t.sciReps.selectedCompanies}</span>
                      {selCompanies.length > 0 && (
                        <button onClick={() => setSelCompanies([])}
                          style={{ background: '#fee2e2', color: '#b91c1c', border: 'none', borderRadius: '6px', padding: '3px 8px', fontSize: '11px', cursor: 'pointer', fontWeight: 600 }}>
                          {t.sciReps.clearAll}
                        </button>
                      )}
                    </div>
                    {selCompanies.length === 0 ? (
                      <div style={{ flex: 1, display: 'flex', alignItems: 'center', justifyContent: 'center', flexDirection: 'column', color: '#94a3b8', gap: '8px' }}>
                        <span style={{ fontSize: '32px' }}>🏢</span>
                        <p style={{ fontSize: '13px', textAlign: 'center' }}>{t.sciReps.noCompanySelected}</p>
                      </div>
                    ) : (
                      <div style={{ display: 'flex', flexWrap: 'wrap', gap: '6px', marginTop: '4px' }}>
                        {selCompanies.map(co => (
                          <span key={co.id} style={{ display: 'inline-flex', alignItems: 'center', gap: '4px', background: '#fff7ed', color: '#c2410c', border: '1px solid #fed7aa', borderRadius: '8px', padding: '5px 10px', fontSize: '13px', fontWeight: 600 }}>
                            🏢 {co.name}
                            <button onClick={() => setSelCompanies(prev => prev.filter(x => x.id !== co.id))}
                              style={{ background: 'none', border: 'none', cursor: 'pointer', color: '#9a3412', padding: 0, lineHeight: 1, fontSize: '12px', fontWeight: 700 }}>✕</button>
                          </span>
                        ))}
                      </div>
                    )}
                    {selCompanies.length > 0 && (
                      <>
                        <div style={{ marginTop: '16px', padding: '10px', background: '#eff6ff', borderRadius: '8px', fontSize: '12px', color: '#1e40af', border: '1px solid #93c5fd' }}>
                          {t.sciReps.autoAddHint}
                        </div>

                        {/* Items preview grouped by company */}
                        <div style={{ marginTop: '14px', flex: 1, overflowY: 'auto' }}>
                          <div style={{ fontWeight: 700, fontSize: '12px', color: '#475569', marginBottom: '8px' }}>
                            {t.sciReps.companyItemsTitle}
                            <span style={{ marginRight: '6px', background: '#e2e8f0', borderRadius: '999px', padding: '1px 7px', fontSize: '11px', color: '#64748b' }}>
                              {selCompanies.reduce((acc, sc) => {
                                const full = allCompanies.find(c => c.id === sc.id);
                                return acc + (full?.items.length ?? 0);
                              }, 0)}
                            </span>
                          </div>
                          {selCompanies.map(sc => {
                            const full = allCompanies.find(c => c.id === sc.id);
                            if (!full || full.items.length === 0) return null;
                            return (
                              <div key={sc.id} style={{ marginBottom: '10px' }}>
                                <div style={{ fontSize: '11px', fontWeight: 700, color: '#c2410c', marginBottom: '5px', paddingBottom: '3px', borderBottom: '1px dashed #fed7aa' }}>
                                  🏢 {sc.name}
                                </div>
                                <div style={{ display: 'flex', flexWrap: 'wrap', gap: '4px' }}>
                                  {full.items.map(item => (
                                    <span
                                      key={item.id}
                                      style={{
                                        fontSize: '10px',
                                        padding: '2px 7px',
                                        borderRadius: '999px',
                                        background: selItems.some(i => i.id === item.id) ? '#dcfce7' : '#f1f5f9',
                                        color: selItems.some(i => i.id === item.id) ? '#15803d' : '#64748b',
                                        border: `1px solid ${selItems.some(i => i.id === item.id) ? '#86efac' : '#e2e8f0'}`,
                                        fontWeight: selItems.some(i => i.id === item.id) ? 700 : 400,
                                        whiteSpace: 'nowrap',
                                        lineHeight: '1.6',
                                      }}
                                    >
                                      {selItems.some(i => i.id === item.id) ? '✓ ' : ''}{item.name}
                                    </span>
                                  ))}
                                </div>
                              </div>
                            );
                          })}
                        </div>
                      </>
                    )}
                  </div>
                </div>

              ) : assignTab === 'items' ? (
                <div style={{ display: 'flex', flex: 1, overflow: 'hidden', height: '100%' }}>

                  {/* LEFT PANE — available checklist */}
                  <div style={{ flex: '0 0 52%', borderLeft: '1px solid #e2e8f0', display: 'flex', flexDirection: 'column', padding: '16px 14px' }}>
                    <div style={{ fontWeight: 700, fontSize: '13px', color: '#475569', marginBottom: '8px', display: 'flex', alignItems: 'center', gap: '8px' }}>
                      {t.sciReps.availableItems}
                      {activeFileIds.length > 0 && (
                        <span style={{ fontSize: '11px', background: '#dbeafe', color: '#1d4ed8', borderRadius: '6px', padding: '2px 8px', fontWeight: 600 }}>
                          📂 من الملف المفعّل
                        </span>
                      )}
                    </div>

                    {/* Company filter */}
                    {allCompanies.length > 0 && (
                      <div style={{ marginBottom: '8px' }}>
                        <select
                          className="form-input"
                          style={{ fontSize: '13px', background: filterCompanyId === 'all' ? '#fff' : '#fff7ed', color: filterCompanyId === 'all' ? '#374151' : '#c2410c', fontWeight: filterCompanyId === 'all' ? 400 : 700, borderColor: filterCompanyId === 'all' ? '#e2e8f0' : '#fcd34d' }}
                          value={filterCompanyId}
                          onChange={e => { setFilterCompanyId(e.target.value === 'all' ? 'all' : Number(e.target.value)); setSearch(''); }}
                        >
                          <option value="all">{t.sciReps.allCompaniesOption}</option>
                          {allCompanies.map(co => (
                            <option key={co.id} value={co.id}>{co.name} ({co.items.length} {t.sciReps.itemSingular})</option>
                          ))}
                        </select>
                      </div>
                    )}

                    {/* Search */}
                    <input
                      className="form-input"
                      style={{ marginBottom: '8px', fontSize: '13px' }}
                      placeholder={t.sciReps.searchItems}
                      value={search}
                      onChange={e => setSearch(e.target.value)}
                    />

                    {/* Add custom item */}
                    <div className="input-row" style={{ marginBottom: '8px' }}>
                      <input className="form-input" style={{ fontSize: '13px' }} value={newItemName}
                        onChange={e => setNewItemName(e.target.value)}
                        onKeyDown={e => e.key === 'Enter' && addCustomItem()}
                        placeholder={t.sciReps.addNewItem} />
                      <button className="btn btn--primary" onClick={addCustomItem} style={{ whiteSpace: 'nowrap', fontSize: '12px', padding: '6px 10px' }}>{t.sciReps.addBtnShort}</button>
                    </div>

                    {/* Select All row */}
                    {(() => {
                      const companyItems = filterCompanyId === 'all' ? allItems : (allCompanies.find(co => co.id === filterCompanyId)?.items ?? []);
                      const filtered = companyItems.filter(i => i.name.toLowerCase().includes(search.toLowerCase()));
                      if (filtered.length === 0) return null;
                      const allChecked = filtered.every(i => selItems.some(x => x.name === i.name));
                      const someChecked = !allChecked && filtered.some(i => selItems.some(x => x.name === i.name));
                      return (
                        <label style={{ display: 'flex', alignItems: 'center', gap: '8px', padding: '6px 4px', borderBottom: '1.5px solid #e2e8f0', marginBottom: '4px', fontWeight: 700, color: '#6366f1', fontSize: '13px', cursor: 'pointer' }}>
                          <input
                            type="checkbox"
                            checked={allChecked}
                            ref={el => { if (el) el.indeterminate = someChecked; }}
                            onChange={() => {
                              if (allChecked) {
                                const names = new Set(filtered.map(x => x.name));
                                setSelItems(prev => prev.filter(x => !names.has(x.name)));
                              } else {
                                setSelItems(prev => { const names = new Set(prev.map(x => x.name)); return [...prev, ...filtered.filter(i => !names.has(i.name))]; });
                              }
                            }}
                            style={{ accentColor: '#6366f1' }}
                          />
                          <span>{allChecked ? t.sciReps.deselectAll : t.sciReps.selectAll} ({filtered.length})</span>
                        </label>
                      );
                    })()}

                    {/* Checklist */}
                    <div className="options-list" style={{ flex: 1 }}>
                      {(filterCompanyId === 'all' ? allItems : (allCompanies.find(co => co.id === filterCompanyId)?.items ?? []))
                        .filter(i => i.name.toLowerCase().includes(search.toLowerCase()))
                        .map(i => (
                          <label key={i.id} className="option-row">
                            <input type="checkbox" checked={selItems.some(x => x.name === i.name)} onChange={() => toggleItem(i)} />
                            <span>{i.name}</span>
                          </label>
                        ))
                      }
                      {allItems.length === 0 && <p className="form-hint">{t.sciReps.noItemsHint}</p>}
                      {allItems.length > 0 && filterCompanyId !== 'all' && (allCompanies.find(co => co.id === filterCompanyId)?.items ?? []).length === 0 && (
                        <p className="form-hint">{t.sciReps.noItemsForCompany}</p>
                      )}
                    </div>
                  </div>

                  {/* RIGHT PANE — selected items grouped alphabetically */}
                  <div style={{ flex: '0 0 48%', display: 'flex', flexDirection: 'column', padding: '16px 14px', background: '#fafafa' }}>
                    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: '10px' }}>
                      <span style={{ fontWeight: 700, fontSize: '13px', color: '#475569' }}>{t.sciReps.selectedItems}</span>
                      <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
                        <span style={{ background: '#6366f1', color: '#fff', borderRadius: '999px', padding: '2px 10px', fontSize: '12px', fontWeight: 700 }}>
                          {selItems.length}
                        </span>
                        {selItems.length > 0 && (
                          <button
                            onClick={() => setSelItems([])}
                            style={{ background: '#fee2e2', color: '#b91c1c', border: 'none', borderRadius: '6px', padding: '3px 8px', fontSize: '11px', cursor: 'pointer', fontWeight: 600 }}
                          >
                            {t.sciReps.clearAll}
                          </button>
                        )}
                      </div>
                    </div>

                    {selItems.length === 0 ? (
                      <div style={{ flex: 1, display: 'flex', alignItems: 'center', justifyContent: 'center', flexDirection: 'column', color: '#94a3b8', gap: '8px' }}>
                        <span style={{ fontSize: '32px' }}>💊</span>
                        <p style={{ fontSize: '13px', textAlign: 'center' }}>{t.sciReps.noItemsSelected}<br/><span style={{ fontSize: '11px' }}>{t.sciReps.allItemsIncluded}</span></p>
                      </div>
                    ) : (
                      <div style={{ flex: 1, overflowY: 'auto' }}>
                        {/* Group by first character */}
                        {Object.entries(
                          selItems.slice().sort((a, b) => a.name.localeCompare(b.name, 'ar')).reduce<Record<string, NamedItem[]>>((acc, item) => {
                            const key = item.name.charAt(0).toUpperCase();
                            if (!acc[key]) acc[key] = [];
                            acc[key].push(item);
                            return acc;
                          }, {})
                        ).map(([letter, group]) => (
                          <div key={letter} style={{ marginBottom: '10px' }}>
                            <div style={{ fontSize: '11px', fontWeight: 700, color: '#6366f1', background: '#ede9fe', borderRadius: '4px', padding: '2px 8px', marginBottom: '4px', display: 'inline-block' }}>
                              {letter} · {group.length}
                            </div>
                            <div style={{ display: 'flex', flexWrap: 'wrap', gap: '4px' }}>
                              {group.map(i => (
                                <span
                                  key={i.id}
                                  style={{ display: 'inline-flex', alignItems: 'center', gap: '4px', background: '#f0fdf4', color: '#065f46', border: '1px solid #bbf7d0', borderRadius: '6px', padding: '3px 8px', fontSize: '12px', fontWeight: 500 }}
                                >
                                  {i.name}
                                  <button
                                    onClick={() => setSelItems(prev => prev.filter(x => x.id !== i.id))}
                                    style={{ background: 'none', border: 'none', cursor: 'pointer', color: '#064e3b', padding: 0, lineHeight: 1, fontSize: '11px', fontWeight: 700 }}
                                  >✕</button>
                                </span>
                              ))}
                            </div>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                </div>

              ) : assignTab === 'areas' ? (
                /* ── Areas: dual-pane layout ── */
                <div style={{ display: 'flex', flex: 1, overflow: 'hidden', height: '100%' }}>

                  {/* LEFT — checklist */}
                  <div style={{ flex: '0 0 52%', borderLeft: '1px solid #e2e8f0', display: 'flex', flexDirection: 'column', padding: '16px 14px' }}>

                    {/* View mode toggle */}
                    <div style={{ display: 'flex', gap: '6px', marginBottom: '10px' }}>
                      <button
                        onClick={() => { setAreaViewMode('flat'); setSearch(''); }}
                        style={{ flex: 1, padding: '5px 0', fontSize: '12px', fontWeight: 700, borderRadius: '6px', border: '1.5px solid', cursor: 'pointer',
                          background: areaViewMode === 'flat' ? '#6366f1' : '#f1f5f9',
                          color:      areaViewMode === 'flat' ? '#fff'    : '#475569',
                          borderColor: areaViewMode === 'flat' ? '#6366f1' : '#e2e8f0' }}
                      >{t.sciReps.flatMode}</button>
                      <button
                        onClick={() => { setAreaViewMode('byRep'); setSearch(''); }}
                        style={{ flex: 1, padding: '5px 0', fontSize: '12px', fontWeight: 700, borderRadius: '6px', border: '1.5px solid', cursor: 'pointer',
                          background: areaViewMode === 'byRep' ? '#0ea5e9' : '#f1f5f9',
                          color:      areaViewMode === 'byRep' ? '#fff'    : '#475569',
                          borderColor: areaViewMode === 'byRep' ? '#0ea5e9' : '#e2e8f0' }}
                      >{t.sciReps.byRepMode}</button>
                    </div>

                    {areaViewMode === 'flat' ? (
                      /* ─ Flat list mode ─ */
                      <>
                        <div style={{ fontWeight: 700, fontSize: '13px', color: '#475569', marginBottom: '8px' }}>
                          {t.sciReps.availableAreas}
                          <span style={{ marginRight: '6px', background: '#e2e8f0', borderRadius: '999px', padding: '1px 8px', fontSize: '11px', color: '#64748b' }}>
                            {allAreas.filter(a => a.name.toLowerCase().includes(search.toLowerCase())).length}
                          </span>
                        </div>
                        <input className="form-input" style={{ marginBottom: '8px', fontSize: '13px' }}
                          placeholder={t.sciReps.searchAreas}
                          value={search} onChange={e => setSearch(e.target.value)} />
                        <div className="input-row" style={{ marginBottom: '8px' }}>
                          <input className="form-input" style={{ fontSize: '13px' }} value={newAreaName}
                            onChange={e => setNewAreaName(e.target.value)}
                            onKeyDown={e => e.key === 'Enter' && addCustomArea()}
                            placeholder={t.sciReps.addNewArea} />
                          <button className="btn btn--primary" onClick={addCustomArea} style={{ whiteSpace: 'nowrap', fontSize: '12px', padding: '6px 10px' }}>{t.sciReps.addBtnShort}</button>
                        </div>
                        {(() => {
                          const filtered = allAreas.filter(a => a.name.toLowerCase().includes(search.toLowerCase()));
                          if (filtered.length === 0) return null;
                          const allChecked = filtered.every(a => selAreas.some(x => x.name === a.name));
                          const someChecked = !allChecked && filtered.some(a => selAreas.some(x => x.name === a.name));
                          return (
                            <label style={{ display: 'flex', alignItems: 'center', gap: '8px', padding: '6px 4px', borderBottom: '1.5px solid #e2e8f0', marginBottom: '4px', fontWeight: 700, color: '#6366f1', fontSize: '13px', cursor: 'pointer' }}>
                              <input type="checkbox" checked={allChecked}
                                ref={el => { if (el) el.indeterminate = someChecked; }}
                                onChange={() => {
                                  if (allChecked) { const names = new Set(filtered.map(x => x.name)); setSelAreas(prev => prev.filter(x => !names.has(x.name))); }
                                  else { setSelAreas(prev => { const names = new Set(prev.map(x => x.name)); return [...prev, ...filtered.filter(a => !names.has(a.name))]; }); }
                                }}
                                style={{ accentColor: '#6366f1' }} />
                              <span>{allChecked ? t.sciReps.deselectAll : t.sciReps.selectAll} ({filtered.length})</span>
                            </label>
                          );
                        })()}
                        <div className="options-list" style={{ flex: 1 }}>
                          {allAreas.filter(a => a.name.toLowerCase().includes(search.toLowerCase())).map(a => (
                            <label key={a.id} className="option-row">
                              <input type="checkbox" checked={selAreas.some(x => x.name === a.name)} onChange={() => toggleArea(a)} />
                              <span>{a.name}</span>
                            </label>
                          ))}
                          {allAreas.length === 0 && <p className="form-hint">{t.sciReps.noAreasHint}</p>}
                        </div>
                      </>
                    ) : (
                      /* ─ By-commercial-rep mode ─ */
                      <>
                        <style>{`
                          .rep-card { border:1.5px solid #e2e8f0; border-radius:8px; margin-bottom:4px; background:#fff; overflow:hidden; }
                          .rep-card-header { display:flex; align-items:center; gap:8px; padding:9px 12px; cursor:default; background:#fff; min-height:38px; }
                          .rep-card:hover { border-color:#0ea5e9; background:#f0f9ff; }
                          .rep-card:hover .rep-card-header { background:#f0f9ff; }
                          .rep-card-areas { display:flex; flex-direction:column; gap:2px; border-top:0px solid #bae6fd; padding:0 12px; background:#f8fbff; max-height:0; opacity:0; overflow:hidden; transition: max-height 0.25s ease 0.8s, opacity 0.2s ease 0.8s, padding 0.1s ease 0.8s, border-top-width 0s ease 0.8s; }
                          .rep-card:hover .rep-card-areas { max-height:400px; opacity:1; padding:6px 12px 10px; border-top-width:1px; }
                          .rep-area-row { display:flex; align-items:center; gap:8px; padding:4px 6px; border-radius:5px; cursor:pointer; }
                          .rep-area-row:hover { background:#e0f2fe; }
                          .rep-area-row.checked { background:#e0f2fe; }
                        `}</style>
                        <div style={{ flex: 1, overflowY: 'auto', minHeight: 0 }}>
                          {allCommercialWithAreas.length === 0 && (
                            <p style={{ fontSize: '12px', color: '#f59e0b', margin: '8px 0' }}>{t.sciReps.noCommercialWithAreas}</p>
                          )}
                          {allCommercialWithAreas.map(rep => {
                            const repAreas      = rep.areas;
                            const selCount      = repAreas.filter(a => selAreas.some(x => x.name === a.name)).length;
                            const allChecked    = selCount === repAreas.length && repAreas.length > 0;
                            const someChecked   = selCount > 0 && !allChecked;
                            const commRep       = allCommercial.find(c => c.id === rep.id) ?? { id: rep.id, name: rep.name };

                            // add/remove commercial rep based on whether any area of his is still selected
                            const syncCommRep = (newAreas: NamedItem[]) => {
                              const hasAnyArea = repAreas.some(a => newAreas.some(x => x.name === a.name));
                              setSelCommercial(prev => {
                                const already = prev.some(c => c.id === rep.id);
                                if (hasAnyArea && !already) return [...prev, commRep];
                                if (!hasAnyArea && already) return prev.filter(c => c.id !== rep.id);
                                return prev;
                              });
                            };

                            return (
                              <div key={rep.id} className="rep-card">
                                <div className="rep-card-header">
                                  <input type="checkbox" checked={allChecked}
                                    ref={el => { if (el) el.indeterminate = someChecked; }}
                                    onChange={() => {
                                      if (allChecked) {
                                        const names = new Set(repAreas.map(a => a.name));
                                        setSelAreas(prev => { const next = prev.filter(x => !names.has(x.name)); syncCommRep(next); return next; });
                                      } else {
                                        setSelAreas(prev => { const names = new Set(prev.map(x => x.name)); const next = [...prev, ...repAreas.filter(a => !names.has(a.name))]; syncCommRep(next); return next; });
                                      }
                                    }}
                                    style={{ accentColor: '#0ea5e9', width: '15px', height: '15px', flexShrink: 0 }}
                                  />
                                  <span style={{ flex: 1, fontWeight: 700, fontSize: '13px', color: '#1e40af', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{rep.name}</span>
                                  <span style={{ fontSize: '11px', background: selCount > 0 ? '#0ea5e9' : '#e2e8f0', color: selCount > 0 ? '#fff' : '#64748b', borderRadius: '999px', padding: '1px 8px', fontWeight: 700, flexShrink: 0 }}>
                                    {selCount > 0 ? `${selCount}/${repAreas.length}` : `${repAreas.length} ${t.sciReps.areaCountLabel}`}
                                  </span>
                                </div>
                                <div className="rep-card-areas">
                                  {repAreas.map(a => (
                                    <label key={a.id} className={`rep-area-row${selAreas.some(x => x.name === a.name) ? ' checked' : ''}`}>
                                      <input type="checkbox" checked={selAreas.some(x => x.name === a.name)}
                                        onChange={() => {
                                          setSelAreas(prev => {
                                            const next = prev.some(x => x.id === a.id)
                                              ? prev.filter(x => x.id !== a.id)
                                              : [...prev, a];
                                            syncCommRep(next);
                                            return next;
                                          });
                                        }}
                                        style={{ accentColor: '#0ea5e9', width: '14px', height: '14px', flexShrink: 0 }} />
                                      <span style={{ fontSize: '13px', color: '#0f172a' }}>{a.name}</span>
                                    </label>
                                  ))}
                                </div>
                              </div>
                            );
                          })}
                        </div>
                      </>
                    )}
                  </div>

                  {/* RIGHT — selected areas */}
                  <div style={{ flex: '0 0 48%', display: 'flex', flexDirection: 'column', padding: '16px 14px', background: '#fafafa' }}>
                    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: '10px' }}>
                      <span style={{ fontWeight: 700, fontSize: '13px', color: '#475569' }}>{t.sciReps.selectedAreas}</span>
                      <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
                        <span style={{ background: '#0ea5e9', color: '#fff', borderRadius: '999px', padding: '2px 10px', fontSize: '12px', fontWeight: 700 }}>
                          {collapseAreas(selAreas).length || t.sciReps.allLabel}
                        </span>
                        {selAreas.length > 0 && (
                          <button onClick={() => setSelAreas([])}
                            style={{ background: '#fee2e2', color: '#b91c1c', border: 'none', borderRadius: '6px', padding: '3px 8px', fontSize: '11px', cursor: 'pointer', fontWeight: 600 }}>
                            {t.sciReps.clearAll}
                          </button>
                        )}
                      </div>
                    </div>

                    {selAreas.length === 0 ? (
                      <div style={{ flex: 1, display: 'flex', alignItems: 'center', justifyContent: 'center', flexDirection: 'column', color: '#94a3b8', gap: '8px' }}>
                        <span style={{ fontSize: '32px' }}>📍</span>
                        <p style={{ fontSize: '13px', textAlign: 'center' }}>{t.sciReps.noAreasSelected}<br/><span style={{ fontSize: '11px' }}>{t.sciReps.allAreasIncluded}</span></p>
                      </div>
                    ) : (
                      <div style={{ flex: 1, overflowY: 'auto' }}>
                        {Object.entries(
                          // مطوية: «حي الجامعه» و«جامعه» و«حي جامعه» شريحة واحدة
                          collapseAreas(selAreas).sort((a, b) => a.name.localeCompare(b.name, 'ar')).reduce<Record<string, Array<NamedItem & { ids: number[] }>>>((acc, area) => {
                            const key = area.name.charAt(0).toUpperCase();
                            if (!acc[key]) acc[key] = [];
                            acc[key].push(area);
                            return acc;
                          }, {})
                        ).map(([letter, group]) => (
                          <div key={letter} style={{ marginBottom: '10px' }}>
                            <div style={{ fontSize: '11px', fontWeight: 700, color: '#0ea5e9', background: '#e0f2fe', borderRadius: '4px', padding: '2px 8px', marginBottom: '4px', display: 'inline-block' }}>
                              {letter} · {group.length}
                            </div>
                            <div style={{ display: 'flex', flexWrap: 'wrap', gap: '4px' }}>
                              {group.map(a => (
                                <span key={a.id} style={{ display: 'inline-flex', alignItems: 'center', gap: '4px', background: '#f0f9ff', color: '#0369a1', border: '1px solid #bae6fd', borderRadius: '6px', padding: '3px 8px', fontSize: '12px', fontWeight: 500 }}>
                                  {a.name}
                                  {/* الحذف يزيل كل نسخ المكان لا الصف الواحد المعروض */}
                                  <button onClick={() => setSelAreas(prev => prev.filter(x => !a.ids.includes(x.id)))}
                                    style={{ background: 'none', border: 'none', cursor: 'pointer', color: '#0c4a6e', padding: 0, lineHeight: 1, fontSize: '11px', fontWeight: 700 }}>✕</button>
                                </span>
                              ))}
                            </div>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                </div>

              ) : (
                /* ── Commercial Reps: standard single-pane layout ── */
                <>
                  <p className="form-hint">{t.sciReps.commercialRepsHint}</p>

                  <input
                    className="form-input"
                    style={{ marginBottom: '10px' }}
                    placeholder={t.common.search}
                    value={search}
                    onChange={e => setSearch(e.target.value)}
                  />

                  {/* Selected tags */}
                  <div className="tag-list tag-list--wrap" style={{ minHeight: '36px', marginBottom: '10px' }}>
                    {selCommercial.length === 0
                      ? <span className="tag tag--blue">{t.sciReps.allCommercialTag}</span>
                      : selCommercial.map(c => (
                        <span key={c.id} className="tag tag--removable" style={{ background: '#fff7ed', color: '#9a3412' }}>
                          {c.name}<button onClick={() => setSelCommercial(prev => prev.filter(x => x.id !== c.id))}>✕</button>
                        </span>
                      ))
                    }
                  </div>

                  {/* Select All / Deselect All */}
                  {(() => {
                    const filtered = allCommercial.filter(c => c.name.toLowerCase().includes(search.toLowerCase()));
                    const allChecked = filtered.length > 0 && filtered.every(c => selCommercial.some(x => x.id === (c as any).id));
                    const someChecked = !allChecked && filtered.some(c => selCommercial.some(x => x.id === (c as any).id));
                    const selectAll   = () => setSelCommercial(prev => { const ids = new Set(prev.map(x => x.id)); return [...prev, ...(filtered as any[]).filter(c => !ids.has(c.id))]; });
                    const deselectAll = () => { const ids = new Set((filtered as any[]).map(x => x.id)); setSelCommercial(prev => prev.filter(x => !ids.has(x.id))); };
                    if (filtered.length === 0) return null;
                    return (
                      <label className="option-row" style={{ borderBottom: '1.5px solid #e2e8f0', marginBottom: '4px', paddingBottom: '10px', fontWeight: 700, color: '#6366f1' }}>
                        <input type="checkbox" checked={allChecked}
                          ref={el => { if (el) el.indeterminate = someChecked; }}
                          onChange={() => allChecked ? deselectAll() : selectAll()}
                          style={{ accentColor: '#6366f1' }} />
                        <span>{allChecked ? t.sciReps.deselectAll : t.sciReps.selectAll} ({filtered.length})</span>
                      </label>
                    );
                  })()}

                  <div className="options-list">
                    {allCommercial
                      .filter(c => c.name.toLowerCase().includes(search.toLowerCase()))
                      .map(c => (
                        <label key={c.id} className="option-row">
                          <input type="checkbox" checked={selCommercial.some(x => x.id === c.id)} onChange={() => toggleCommercial(c)} />
                          <span>{c.name}</span>
                        </label>
                      ))
                    }
                    {allCommercial.length === 0 && <p className="form-hint">{t.sciReps.noCommercialReps}</p>}
                  </div>
                </>
              )}
            </div>

            {assignError && (
              <div style={{ margin: '0 20px 12px', padding: '10px 14px', background: '#fee2e2', color: '#b91c1c', borderRadius: 8, fontSize: 13, fontWeight: 600 }}>
                ⚠️ {assignError}
              </div>
            )}
            <div className="modal-footer">
              <button className="btn btn--secondary" onClick={() => setModal(null)}>{t.sciReps.cancel}</button>
              <button className="btn btn--primary" onClick={saveAssign} disabled={saving}>
                {saving ? t.sciReps.savingAssign : t.sciReps.saveAssignBtn}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
