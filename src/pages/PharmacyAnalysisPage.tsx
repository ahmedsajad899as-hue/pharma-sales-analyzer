import { useState, useEffect, useCallback, useRef, useMemo } from 'react';
import { useAuth } from '../context/AuthContext';
import { usePopupBack } from '../hooks/useBackHandler';
import { usePharmacyNetFiles } from '../hooks/usePharmacyNetFiles';
import * as XLSX from 'xlsx';
import { Icon } from '../config/icons';
import { usePageActive } from '../context/PageActiveContext';
import { sendEngagementPing } from '../lib/engagementPing';
import { useIsMobile } from '../hooks/useIsMobile';
import PharmacyNetLoader from '../components/PharmacyNetLoader';
import RepMultiPicker, { type PickerGroup, type PickerPreset } from '../components/RepMultiPicker';

const API = import.meta.env.VITE_API_URL || '';

// ── Types ─────────────────────────────────────────────────────
interface PharmacySummary {
  name: string; areaName: string; repName: string;
  totalOrders: number; totalQty: number; totalValue: number;
  returnsQty: number; returnsValue: number;
  firstOrder: string | null; lastOrder: string | null; itemCount: number; daysSinceLast: number;
  topItems: { name: string; qty: number; value: number; count: number }[];
}

interface ItemSummary {
  name: string; totalQty: number; totalValue: number;
  pharmacyCount: number; firstOrder: string; lastOrder: string;
  topPharmacies: { name: string; areaName: string; qty: number; value: number }[];
}

interface Alert {
  pharmaName: string; itemName: string; areaName: string;
  lastOrder: string; daysSinceLast: number; totalQty: number; orderCount: number;
  isWarehouse?: boolean;
  lastKind?: 'office' | 'mercato' | 'condition';
}

interface PharmacyOrder {
  id: number; itemName: string; areaName: string; repName: string;
  quantity: number; totalValue: number; saleDate: string; recordType: string;
}

interface PharmacyDetail {
  pharmacyName: string; totalOrders: number;
  orders: PharmacyOrder[];
  byItem: { name: string; orders: any[]; totalQty: number; totalValue: number }[];
}

// ── Helpers ───────────────────────────────────────────────────
/**
 * تصدير أي جدول معروض إلى ملف إكسل.
 *
 * يُصدَّر ما هو ظاهر فعلاً على الشاشة (بعد البحث/الفلترة/الترتيب) لا كل البيانات،
 * حتى يطابق الملفُ ما يراه المستخدم — وإلا صدّر أرقاماً لا تطابق الجدول أمامه.
 * الأعمدة تُمرَّر كأزواج [العنوان, القيمة] للحفاظ على ترتيب أعمدة الجدول نفسه.
 */
function exportRowsToExcel<T>(
  rows: T[],
  columns: { header: string; value: (row: T) => string | number }[],
  sheetName: string,
  fileName: string,
) {
  if (rows.length === 0) { alert('لا توجد بيانات للتصدير'); return; }
  const aoa = [
    columns.map(c => c.header),
    ...rows.map(r => columns.map(c => c.value(r))),
  ];
  const ws = XLSX.utils.aoa_to_sheet(aoa);
  ws['!cols'] = columns.map(c => ({ wch: Math.max(12, Math.min(34, c.header.length + 8)) }));
  // RTL يجعل إكسل يفتح الورقة من اليمين — الجداول كلها عربية هنا
  (ws as any)['!views'] = [{ RTL: true }];
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, sheetName.slice(0, 31));
  const stamp = new Date().toISOString().slice(0, 10);
  XLSX.writeFile(wb, `${fileName}-${stamp}.xlsx`);
}

function fmt(n: number) { return n.toLocaleString('ar-IQ'); }
function fmtDate(d: string) {
  try { return new Date(d).toLocaleDateString('ar-IQ', { year: 'numeric', month: '2-digit', day: '2-digit' }); }
  catch { return d; }
}
function dayColor(d: number): { bg: string; color: string } {
  if (d < 15)  return { bg: 'var(--c-success-bg)', color: 'var(--c-success)' };
  // ثلاث درجات من نفس لون الخطر (بدل لون منفصل) — تدرّج بالكثافة لا بالهوية
  if (d < 30)  return { bg: 'color-mix(in srgb, var(--c-danger) 10%, white)', color: 'var(--c-danger)' };
  if (d < 60)  return { bg: 'var(--c-warning-bg)', color: 'var(--c-warning)' };
  return              { bg: 'var(--c-danger-bg)', color: 'var(--c-danger)' };
}
// شارة مصدر الطلبية في جدول طلبيات الصيدلية
const SOURCE_BADGE: Record<string, { label: string; title: string; bg: string; color: string }> = {
  office:    { label: 'مكتب',     title: 'ملف مبيعات المكتب',                 bg: 'var(--c-accent-light)', color: 'var(--c-accent)' },
  mercato:   { label: 'ميركاتو',  title: 'ملف ميركاتو (مذخر عام)',            bg: '#f3e8ff',               color: '#7e22ce' },
  condition: { label: 'لكوديشن', title: 'ملف اللكوديشن (طلبيات البوت/المذاخر)', bg: 'var(--c-warning-bg)',  color: 'var(--c-warning)' },
};
const TABS = [
  { id: 'pharmacies',   label: 'الصيدليات',  icon: 'pharmacy' },
  { id: 'items',        label: 'الايتمات',   icon: 'drug' },
  { id: 'alerts',       label: 'التنبيهات',  icon: 'alert' },
] as const;
type Tab = typeof TABS[number]['id'];
type GroupBy = 'none' | 'area' | 'rep' | 'item' | 'date';

// ── Main Page ─────────────────────────────────────────────────
/** تطبيع عربي للبحث المحلي الفوري — نفس norm() في الخادم (scoped-sales.js). */
function normAr(x: string): string {
  return String(x || '').trim()
    .replace(/[أإآٱ]/g, 'ا').replace(/ة/g, 'ه').replace(/ـ/g, '')
    .replace(/[\u064B-\u065F]/g, '').replace(/\s+/g, ' ').toLowerCase();
}
/** نص مطبَّع واحد لكل صيدلية (اسم + منطقة + مندوب + أعلى ايتماتها) يُبنى مرة عند التحميل. */
function pharmaIndexText(p: PharmacySummary): string {
  return normAr([p.name, p.areaName || '', p.repName || '', ...(p.topItems || []).map(i => i.name)].join(' | '));
}

export default function PharmacyAnalysisPage() {
  const { token, user } = useAuth();
  // الهاتف: بطاقات مضغوطة تُظهر كل أعمدة الصيدلية بلا تمرير أفقي (نفس الأرقام تماماً)
  const isMobile = useIsMobile();
  const headers = { Authorization: `Bearer ${token}` };

  const {
    files, selFiles, filesLoading, fileIdsParam: pnFileIdsParam, fileQuery,
    withSales, setWithSales,
    toggleFile, selectAll, selectNone,
    uploading, uploadMsg, dragOver, setDragOver, showUpload, setShowUpload,
    requestUpload, uploadFile, handleDrop, uploadInputRef,
    pendingFile, setPendingFile, preCurrency, setPreCurrency, preRate, setPreRate,
    clearing, showClearConfirm, setShowClearConfirm, clearAllData: pnClearAllData,
    confirmDeleteFileId, setConfirmDeleteFileId, deletingFileId, deleteOneFile: pnDeleteOneFile,
  } = usePharmacyNetFiles(token, user?.id, { salesSource: true });
  // مفتاح إعادة التحميل: الملفات المختارة + مصدر «تحليل المبيعات» (يغيّر البيانات أيضاً)
  // dataTick: يزيد حين تتغيّر ملفات «تحليل المبيعات» (رفعة جديدة/تفعيل) فتُعاد التحميلات
  const [dataTick, setDataTick] = useState(0);
  const fileIdsParam = pnFileIdsParam + (withSales ? `|S${dataTick}` : '');

  // تحديث تلقائي: الصفحة تبقى مركّبة مخفية، فعند العودة إليها (أو إلى التبويب) تُسأل بصمة
  // المصدر الرخيصة — وتُعاد التحميلات فقط إن رُفع ملف أو تغيّر التفعيل في تحليل المبيعات.
  const pageActive = usePageActive();
  const sourceVersionRef = useRef<string | null>(null);
  useEffect(() => { sourceVersionRef.current = null; }, [pnFileIdsParam, withSales]);
  useEffect(() => {
    if (!withSales || !token) return;
    const check = () => {
      if (document.visibilityState !== 'visible' || !pageActive) return;
      fetch(`${API}/api/pharmacy-analysis/sources-version${fileQuery}`, { headers })
        .then(r => r.json())
        .then(d => {
          const v = d?.version ?? null;
          if (sourceVersionRef.current !== null && v !== sourceVersionRef.current) setDataTick(t => t + 1);
          sourceVersionRef.current = v;
        })
        .catch(() => {});
    };
    check();
    document.addEventListener('visibilitychange', check);
    window.addEventListener('report-data-changed', check);
    return () => { document.removeEventListener('visibilitychange', check); window.removeEventListener('report-data-changed', check); };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pageActive, withSales, pnFileIdsParam, token]);
  const [showSourceFiles, setShowSourceFiles] = useState(false);
  // بطاقة الملفات مطويّة افتراضياً (تُحفظ لكل مستخدم). الطيّ عرض فقط — التفعيل لا يتغيّر.
  const foldKey = `pharmacyNetFilesOpen_${user?.id ?? 'anon'}`;
  const [filesOpen, setFilesOpenRaw] = useState<boolean>(() => {
    try { return localStorage.getItem(foldKey) === '1'; } catch { return false; }
  });
  const setFilesOpen = (v: boolean) => {
    setFilesOpenRaw(v);
    try { localStorage.setItem(foldKey, v ? '1' : '0'); } catch {}
  };
  // لا مصدر بيانات: لا ملف فارمسي نت مختار ولا «ملفات تحليل المبيعات» — كلٌّ منهما يكفي وحده
  const noSource = selFiles.size === 0 && !withSales;

  // ملفات «تحليل المبيعات» الداخلة في الصفحة + ما أُسقط منها (اليزن / لكوديشن مكرر)
  interface SourceFile { id: number; name: string; kind: 'office' | 'mercato' | 'condition' | 'pharmacyNet'; rows: number; }
  const [sourceInfo, setSourceInfo] = useState<{ files: SourceFile[]; yazenDropped: number; conditionDropped: number; undatedDropped: number } | null>(null);
  useEffect(() => {
    if (!withSales) { setSourceInfo(null); return; }
    let cancelled = false;
    fetch(`${API}/api/pharmacy-analysis/sources${fileQuery}`, { headers })
      .then(r => r.json())
      .then(d => { if (!cancelled && d?.enabled) setSourceInfo({ files: d.files || [], yazenDropped: d.yazenDropped || 0, conditionDropped: d.conditionDropped || 0, undatedDropped: d.undatedDropped || 0 }); })
      .catch(() => {});
    return () => { cancelled = true; };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fileIdsParam, token]);

  const [tab, setTab]               = useState<Tab>(() => {
    const s = sessionStorage.getItem('pharma_page_tab');
    return TABS.some(t => t.id === s) ? (s as Tab) : 'pharmacies';
  });
  useEffect(() => { sessionStorage.setItem('pharma_page_tab', tab); }, [tab]);

  // Pharmacies
  const [pharmacies, setPharmacies]         = useState<PharmacySummary[]>([]);
  const [pharmaLoading, setPharmaLoading]   = useState(false);
  const [pharmaSearch, setPharmaSearch]     = useState('');
  const [groupBy, setGroupBy]               = useState<GroupBy>('none');
  // البحث الذي تخص نتيجةُ الخادم الحالية (pharmacies) — حين يختلف عمّا في الخانة، تُعرض
  // فوراً فلترة محلية من القائمة الكاملة إلى أن يصل رد الخادم (فلا انتظار مع كل حرف).
  const [pharmaResultSearch, setPharmaResultSearch] = useState('');
  const pharmaBaseRef = useRef<{ key: string; rows: PharmacySummary[]; idx: string[] } | null>(null);
  const pharmaReqSeq = useRef(0);
  // الجدول يرسم أول PHARMA_PAGE صفاً فقط (آلاف الصفوف × 11 خلية كانت تجمّد الصفحة مع كل
  // حرف في البحث). الترتيب والتصدير والإجماليات تبقى على القائمة كاملة.
  const PHARMA_PAGE = 200;
  const [pharmaShown, setPharmaShown] = useState(PHARMA_PAGE);

  // فلترة «الشركة الرئيسية» ثم «المندوب» — نفس فريق المدير المعروض في تحليل
  // الكولات (endpoint واحد مشترك)، لا كل شركة/مندوب ظهر عرَضاً في الملفات.
  // تقتصر الصيدليات المعروضة على ايتمات الشركة المختارة، وعند اختيار مندوب
  // أيضاً على مناطقه المُعيَّنة فقط (بلا عرض أسماء المناطق في الواجهة).
  interface RosterCompany { id: number; name: string; }
  interface RosterRep { userId: number; name: string; linkedRepId: number | null; company: RosterCompany | null; marketerGroup?: string; province?: string; }
  const [rosterReps, setRosterReps]               = useState<RosterRep[]>([]);
  const [rosterCompanies, setRosterCompanies]     = useState<RosterCompany[]>([]);
  const [selectedCompanyId, setSelectedCompanyId] = useState<number | null>(null);
  // زر المصدر: الكل ← المكتب فقط ← مذاخر (ميركاتو) + لكوديشن ← الكل
  const [srcMode, setSrcMode] = useState<'all' | 'office' | 'warehouse'>('all');
  // اختيار متعدد: [] = كل المندوبين؛ مندوب واحد ⇒ repId/repUserId كالسابق؛ أكثر ⇒ reps=uid:rid,…
  // (repUserId = حساب المندوب، يُستعمل كنطاق ايتمات احتياطي حين لا توجد شركات)
  const [selectedRepUserIds, setSelectedRepUserIds] = useState<number[]>([]);
  const [collapsedGroups, setCollapsedGroups] = useState<Set<string>>(new Set());
  const [pharmaDetail, setPharmaDetail]     = useState<PharmacyDetail | null>(null);
  const [pharmaDetailLoading, setPharmaDetailLoading] = useState(false);
  const [selectedPharma, setSelectedPharma] = useState<string | null>(null);
  const [detailItem, setDetailItem]         = useState<string | null>(null);
  const [expandedRows, setExpandedRows]     = useState<Set<string>>(new Set());

  // تجميع «الايتم»: صفوف كل ايتم تُجلب عند فتح المجموعة فقط. الصيدلية الواحدة
  // تشتري عشرات الايتمات، فتحميل كل أزواج (صيدلية × ايتم) دفعةً واحدة يعني
  // عشرات آلاف الصفوف في استجابة واحدة — لذا التحميل عند الطلب.
  const [itemGroupRows, setItemGroupRows]       = useState<Record<string, PharmacySummary[]>>({});
  const [itemGroupLoading, setItemGroupLoading] = useState<Set<string>>(new Set());

  // Sort
  const [pharmaSortCol, setPharmaSortCol] = useState<string | null>(null);
  const [pharmaSortDir, setPharmaSortDir] = useState<'asc' | 'desc'>('asc');
  const [itemSortCol, setItemSortCol]     = useState<string | null>(null);
  const [itemSortDir, setItemSortDir]     = useState<'asc' | 'desc'>('asc');
  const [alertSortCol, setAlertSortCol]   = useState<string | null>(null);
  const [alertSortDir, setAlertSortDir]   = useState<'asc' | 'desc'>('asc');

  // Items
  const [items, setItems]               = useState<ItemSummary[]>([]);
  const [itemsLoading, setItemsLoading] = useState(false);
  const [itemSearch, setItemSearch]     = useState('');
  const [selectedItem, setSelectedItem] = useState<string | null>(null);
  const [itemDetail, setItemDetail]     = useState<any | null>(null);
  const [itemDetailLoading, setItemDetailLoading] = useState(false);
  const [itemDetailDaysSort, setItemDetailDaysSort] = useState<'asc' | 'desc' | null>(null);

  // Alerts
  const [alerts, setAlerts]             = useState<Alert[]>([]);
  const [alertsLoading, setAlertsLoading] = useState(false);
  const [alertDays, setAlertDays]       = useState(30);
  const [alertSearch, setAlertSearch]   = useState('');
  // اختيار متعدد: نفس النوع = «أو» (ايتم أ أو ب)، أنواع مختلفة = «و» (ايتمات × منطقة)
  const [alertPicks, setAlertPicks]     = useState<{ kind: 'item' | 'pharma' | 'area'; value: string }[]>([]);
  const [alertSuggestOpen, setAlertSuggestOpen] = useState(false);
  usePopupBack(alertSuggestOpen, () => setAlertSuggestOpen(false));
  // إعدادات التنبيهات التلقائية (المُجدوِل في السيرفر يقرأها)
  // التنبيهات تُحسب لكل زوج (صيدلية × ايتم)، فتبلغ عشرات الآلاف على ملف كبير
  // (24,725 زوجاً ⇒ 19,541 تنبيهاً). رسمها كلها دفعةً واحدة يعني ~160 ألف عنصر
  // DOM ويجمّد الصفحة ثوانيَ — الخادم نفسه ينهي عمله في أقل من نصف ثانية.
  // البحث والترتيب والتصدير تبقى على المجموعة كاملة؛ المحدود هو المرسوم فقط.
  const ALERTS_PAGE = 300;
  const [alertsShown, setAlertsShown] = useState(ALERTS_PAGE);

  const [alertSettings, setAlertSettings] = useState<any>(null);
  const [showAlertSettings, setShowAlertSettings] = useState(false);
  const [alertSaving, setAlertSaving] = useState(false);

  // Upload
  // Currency display toggle
  const [dispCurrency, setDispCurrency] = useState<'IQD' | 'USD'>('IQD');
  const [dispRate, setDispRate]         = useState<number>(1470);
  const [showRateEdit, setShowRateEdit] = useState(false);
  const [rateInput, setRateInput]       = useState('1470');
  // cv: convert IQD value for display
  const cv = (v: number) => dispCurrency === 'USD' ? v / dispRate : v;
  const fmtV = (v: number) => dispCurrency === 'USD'
    ? (v / dispRate).toLocaleString('en-US', { minimumFractionDigits: 0, maximumFractionDigits: 0 })
    : fmt(Math.round(v));
  const currLabel = dispCurrency === 'IQD' ? 'د.ع' : '$';

  const searchTimer = useRef<ReturnType<typeof setTimeout>>();

  // حفظ موضع التمرير عند الدخول لتفاصيل صيدلية، واستعادته عند «رجوع». .app-main
  // لا يُمرَّر فعلياً هنا (لا ارتفاع مُقيَّد على .app-shell كما في لوحة السوبر أدمن)
  // — النافذة/المستند هي التي تُمرَّر، فنتعامل مع window.scrollY لا scrollTop عنصر.
  const savedScrollRef = useRef<number>(0);

  // ── Wrap the shared hook's file mutators so this page's own tab state resets too ──
  const clearAllData = async () => {
    await pnClearAllData();
    setPharmacies([]);
    setItems([]);
    setAlerts([]);
    setSelectedPharma(null);
    setSelectedItem(null);
  };

  const deleteOneFile = async (id: number) => {
    await pnDeleteOneFile(id);
    if (selectedPharma) { setSelectedPharma(null); setDetailItem(null); }
    if (selectedItem)   setSelectedItem(null);
  };

  // ── Expose pharmacy-net context for AI Assistant ──────────
  useEffect(() => {
    if (files.length === 0) {
      delete (window as any).__pharmNetDigest;
      return;
    }
    const pharmNames = [...new Set(pharmacies.map(p => p.name))].slice(0, 80);
    const areaNames  = [...new Set(pharmacies.map(p => p.areaName).filter(Boolean))].slice(0, 40);
    const itmNames   = [...new Set(items.map(i => i.name))].slice(0, 80);
    (window as any).__pharmNetDigest = {
      fileCount: files.length,
      fileIds: [...selFiles].join(','),
      pharmacyNames: pharmNames,
      areaNames,
      itemNames: itmNames,
    };
    return () => { delete (window as any).__pharmNetDigest; };
  }, [files, selFiles, pharmacies, items]);

  // بنفس صيغة fileQuery — تُلحَق باستدعاءات التبويبات الثلاثة كلها (صيدليات/
  // ايتمات/تنبيهات، قائمة وتفاصيل) كي يتّسق نطاق الايتمات بينها (راجع
  // applyRosterFilters في الخادم).
  const rosterFilterQuery =
    (srcMode !== 'all' ? `&src=${srcMode}` : '') +
    (selectedCompanyId != null ? `&companyId=${selectedCompanyId}` : '') +
    (() => {
      const picked = selectedRepUserIds.map(id => rosterReps.find(r => r.userId === id)).filter(Boolean) as RosterRep[];
      if (picked.length === 1) {
        const r = picked[0];
        return (r.linkedRepId != null ? `&repId=${r.linkedRepId}` : '') + `&repUserId=${r.userId}`;
      }
      if (picked.length > 1) return `&reps=${picked.map(r => `${r.userId}:${r.linkedRepId ?? ''}`).sort().join(',')}`;
      return '';
    })();

  // fresh: زر «تحديث» — الخادم يرمي مخبأه لهذا الحساب ويقرأ الملفات من جديد.
  const loadPharmacies = useCallback((search = pharmaSearch, fresh = false) => {
    const seq = ++pharmaReqSeq.current;
    if (noSource) { setPharmacies([]); setPharmaResultSearch(''); setPharmaLoading(false); return; }
    const term = (search || '').trim();
    sendEngagementPing(term ? 'search' : 'calculate', 'pharmacy-analysis');
    setPharmaLoading(true);
    const baseKey = fileIdsParam + rosterFilterQuery;
    const q = fileQuery + (term ? `&search=${encodeURIComponent(term)}` : '') + rosterFilterQuery + (fresh ? '&fresh=1' : '');
    fetch(`${API}/api/pharmacy-analysis/pharmacies${q}`, { headers })
      .then(r => r.json())
      .then(d => {
        if (seq !== pharmaReqSeq.current) return; // رد قديم وصل بعد طلب أحدث — يُهمل
        const rows: PharmacySummary[] = d.pharmacies || [];
        setPharmacies(rows);
        setPharmaResultSearch(term);
        if (!term) pharmaBaseRef.current = { key: baseKey, rows, idx: rows.map(pharmaIndexText) };
      })
      .catch(() => {})
      .finally(() => { if (seq === pharmaReqSeq.current) setPharmaLoading(false); });
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fileIdsParam, pharmaSearch, token, rosterFilterQuery]);

  // ── «الشركة الرئيسية ← المندوب»: فريق المدير — لا يعتمد على الملفات المختارة،
  // نفس مصدر تحليل الكولات (endpoint واحد مشترك: managerRoster.js). ─────────
  useEffect(() => {
    fetch(`${API}/api/pharmacy-analysis/roster`, { headers })
      .then(r => r.json())
      .then(d => { setRosterReps(d.reps || []); setRosterCompanies(d.companies || []); })
      .catch(() => {});
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [token]);

  const loadItems = useCallback((search = itemSearch) => {
    if (noSource) { setItems([]); setItemsLoading(false); return; }
    sendEngagementPing(search ? 'search' : 'calculate', 'pharmacy-analysis');
    setItemsLoading(true);
    const q = fileQuery + (search ? `&search=${encodeURIComponent(search)}` : '') + rosterFilterQuery;
    fetch(`${API}/api/pharmacy-analysis/items${q}`, { headers })
      .then(r => r.json()).then(d => setItems(d.items || [])).catch(() => {}).finally(() => setItemsLoading(false));
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fileIdsParam, itemSearch, token, rosterFilterQuery]);

  const loadAlertSettings = useCallback(() => {
    fetch(`${API}/api/pharmacy-analysis/alert-settings`, { headers })
      .then(r => r.json()).then(d => { if (d.success) setAlertSettings(d.data); })
      .catch(() => {});
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const saveAlertSettings = async () => {
    if (!alertSettings) return;
    setAlertSaving(true);
    try {
      const r = await fetch(`${API}/api/pharmacy-analysis/alert-settings`, {
        method: 'PUT', headers: { ...headers, 'Content-Type': 'application/json' },
        body: JSON.stringify(alertSettings),
      });
      const d = await r.json();
      if (d.success) { setAlertSettings(d.data); alert('✅ تم حفظ الإعدادات'); }
      else alert('❌ ' + (d.error || 'فشل الحفظ'));
    } catch { alert('❌ تعذّر الاتصال بالخادم'); }
    finally { setAlertSaving(false); }
  };

  const runAlertsNow = async () => {
    setAlertSaving(true);
    try {
      const r = await fetch(`${API}/api/pharmacy-analysis/alert-settings/run-now`, {
        method: 'POST', headers: { ...headers, 'Content-Type': 'application/json' }, body: '{}',
      });
      const d = await r.json();
      if (d.success) {
        const x = d.result || {};
        alert(`✅ تم الإرسال

• تنبيهات مطابقة: ${x.alerts ?? 0}
• مندوبون أُشعروا: ${x.repNotifs ?? 0}
• ملخّص المدير: ${x.managerNotifs ? 'نعم' : 'لا'}

ما لم يُرسَل غالباً ضمن فترة عدم التكرار.`);
        loadAlertSettings();
      } else alert('❌ ' + (d.error || 'فشل الإرسال'));
    } catch { alert('❌ تعذّر الاتصال بالخادم'); }
    finally { setAlertSaving(false); }
  };

  const loadAlerts = useCallback(() => {
    if (noSource) { setAlerts([]); setAlertsLoading(false); return; }
    sendEngagementPing('calculate', 'pharmacy-analysis');
    setAlertsLoading(true);
    fetch(`${API}/api/pharmacy-analysis/alerts${fileQuery}&days=${alertDays}${rosterFilterQuery}`, { headers })
      .then(r => r.json()).then(d => setAlerts(d.alerts || [])).catch(() => {}).finally(() => setAlertsLoading(false));
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fileIdsParam, alertDays, token, rosterFilterQuery]);

  useEffect(() => { if (tab === 'pharmacies') loadPharmacies(); }, [fileIdsParam]);
  useEffect(() => { if (tab === 'items')      loadItems();      }, [fileIdsParam]);
  useEffect(() => { if (tab === 'alerts')     loadAlerts();     }, [fileIdsParam, alertDays]);
  useEffect(() => {
    if (tab === 'pharmacies') loadPharmacies();
    else if (tab === 'items') loadItems();
    else if (tab === 'alerts') loadAlerts();
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rosterFilterQuery]);
  useEffect(() => { if (tab === 'alerts' && !alertSettings) loadAlertSettings(); }, [tab]);
  useEffect(() => {
    if (tab === 'pharmacies') loadPharmacies();
    else if (tab === 'items') loadItems();
    else if (tab === 'alerts') loadAlerts();
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tab]);

  // تجميع «الايتم» يبني مجموعاته من قائمة الايتمات نفسها (تبويب الايتمات)
  useEffect(() => {
    if (groupBy === 'item' && items.length === 0 && !itemsLoading) loadItems('');
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [groupBy]);

  // مجموعات الايتمات تبدأ مطوية — صفوف كل مجموعة تُجلب عند فتحها
  useEffect(() => {
    setCollapsedGroups(groupBy === 'item' ? new Set(items.map(i => i.name)) : new Set());
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [groupBy, items.length]);

  // أي تغيير في البحث/الترتيب/المدة يبدأ العرض من أول صفحة
  useEffect(() => { setAlertsShown(ALERTS_PAGE); }, [alertSearch, alertPicks, alertSortCol, alertSortDir, alertDays, fileIdsParam]);

  // تغيّر اختيار الملفات أو الشركة/المندوب ⇒ الصفوف المحمّلة لكل ايتم لم تعد
  // صالحة. تُطوى المجموعات أيضاً وإلا بقيت مجموعة مفتوحة بلا صفوف ولا إعادة جلب.
  useEffect(() => {
    setItemGroupRows({});
    if (groupBy === 'item') setCollapsedGroups(new Set(items.map(i => i.name)));
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fileIdsParam, rosterFilterQuery]);

  // itemName: عند الدخول من مجموعة ايتم، التفاصيل تُقصر على ذلك الايتم وحده —
  // وإلا عُرضت كل ايتمات الصيدلية وضاع سياق الايتم الذي جاء منه المستخدم.
  const openPharma = (name: string, itemName?: string | null) => {
    if (!selectedPharma) savedScrollRef.current = window.scrollY;
    setSelectedPharma(name);
    setDetailItem(itemName || null);
    setPharmaDetailLoading(true);
    requestAnimationFrame(() => requestAnimationFrame(() => window.scrollTo(0, 0)));
    const q = (itemName ? `${fileQuery}&item=${encodeURIComponent(itemName)}` : fileQuery) + rosterFilterQuery;
    fetch(`${API}/api/pharmacy-analysis/pharmacy/${encodeURIComponent(name)}${q}`, { headers })
      .then(r => r.json()).then(d => setPharmaDetail(d)).catch(() => {}).finally(() => setPharmaDetailLoading(false));
  };
  const closePharma = () => {
    setSelectedPharma(null); setPharmaDetail(null); setDetailItem(null);
    requestAnimationFrame(() => requestAnimationFrame(() => window.scrollTo(0, savedScrollRef.current)));
  };
  const openItem = (name: string) => {
    setSelectedItem(name); setItemDetailLoading(true); setItemDetailDaysSort(null);
    fetch(`${API}/api/pharmacy-analysis/item/${encodeURIComponent(name)}${fileQuery}${rosterFilterQuery}`, { headers })
      .then(r => r.json()).then(d => setItemDetail(d)).catch(() => {}).finally(() => setItemDetailLoading(false));
  };

  const handleItemDetailDaysSort = () => setItemDetailDaysSort(d => d === 'asc' ? 'desc' : 'asc');

  const onPharmaSearch = (v: string) => { setPharmaSearch(v); clearTimeout(searchTimer.current); searchTimer.current = setTimeout(() => loadPharmacies(v), 350); };
  const onItemSearch   = (v: string) => { setItemSearch(v);   clearTimeout(searchTimer.current); searchTimer.current = setTimeout(() => loadItems(v),    350); };

  // صيدليات ايتم واحد — نفس مصدر تبويب «الايتمات» (بلا سقف على عدد الصيدليات).
  const loadItemGroup = useCallback((itemName: string) => {
    setItemGroupLoading(prev => { const s = new Set(prev); s.add(itemName); return s; });
    fetch(`${API}/api/pharmacy-analysis/item/${encodeURIComponent(itemName)}${fileQuery}${rosterFilterQuery}`, { headers })
      .then(r => r.json())
      .then(d => {
        const now = Date.now();
        const rows: PharmacySummary[] = (d.pharmacies || []).map((ph: any) => ({
          name:          ph.name,
          areaName:      ph.areaName || '',
          repName:       ph.repName || '',
          totalOrders:   ph.orderCount ?? 0,
          totalQty:      ph.saleQty ?? 0,
          totalValue:    Math.round(ph.saleValue ?? 0),
          returnsQty:    ph.returnQty ?? 0,
          returnsValue:  Math.round(ph.returnValue ?? 0),
          firstOrder:    ph.firstOrder ?? null,
          lastOrder:     ph.lastOrder ?? null,
          itemCount:     1,
          daysSinceLast: ph.lastOrder ? Math.floor((now - new Date(ph.lastOrder).getTime()) / 86400000) : 9999,
          topItems:      [{ name: itemName, qty: ph.totalQty ?? 0, value: Math.round(ph.totalValue ?? 0), count: ph.orders?.length ?? 0 }],
        }));
        setItemGroupRows(prev => ({ ...prev, [itemName]: rows }));
      })
      .catch(() => {})
      .finally(() => setItemGroupLoading(prev => { const s = new Set(prev); s.delete(itemName); return s; }));
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fileQuery, token, rosterFilterQuery]);

  const toggleGroup = (key: string) => {
    const wasCollapsed = collapsedGroups.has(key);
    setCollapsedGroups(prev => { const s = new Set(prev); s.has(key) ? s.delete(key) : s.add(key); return s; });
    if (wasCollapsed && groupBy === 'item' && !itemGroupRows[key] && !itemGroupLoading.has(key)) loadItemGroup(key);
  };
  const toggleRow   = (key: string) => setExpandedRows(prev => { const s = new Set(prev); s.has(key) ? s.delete(key) : s.add(key); return s; });

  // البحث: كل كلمة يجب أن توجد (بأي ترتيب) في الصيدلية/الايتم/المنطقة — «amoklavin 1000»
  // يطابق «AMOKLAVIN BID 1000MG». اختيار اقتراح يجعل المطابقة تامة على ذلك الحقل.
  const alertWords = alertSearch.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const filteredAlerts = alerts.filter(a => {
    if (alertPicks.length) {
      for (const kind of ['item', 'pharma', 'area'] as const) {
        const vals = alertPicks.filter(p => p.kind === kind).map(p => p.value);
        if (!vals.length) continue;
        const v = kind === 'item' ? a.itemName : kind === 'pharma' ? a.pharmaName : (a.areaName || '');
        if (!vals.includes(v)) return false;
      }
    }
    if (!alertWords.length) return true;
    const hay = `${a.pharmaName} ${a.itemName} ${a.areaName || ''}`.toLowerCase();
    return alertWords.every(w => hay.includes(w));
  });
  // اقتراحات أثناء الكتابة: الايتمات أولاً ثم الصيدليات ثم المناطق، مع عدد التنبيهات لكلٍّ
  type AlertPickKind = 'item' | 'pharma' | 'area';
  const alertSuggestions = (() => {
    if (!alertWords.length) return [];
    const pickedKeys = new Set(alertPicks.map(p => p.kind + '|' + p.value));
    const out: { kind: AlertPickKind; value: string; count: number }[] = [];
    const add = (kind: AlertPickKind, pick: (a: any) => string) => {
      const m = new Map<string, number>();
      for (const a of alerts) {
        const v = pick(a);
        if (!v || pickedKeys.has(kind + '|' + v)) continue;
        const low = v.toLowerCase();
        if (alertWords.every(w => low.includes(w))) m.set(v, (m.get(v) || 0) + 1);
      }
      for (const [value, count] of [...m].sort((x, y) => y[1] - x[1]).slice(0, 8)) out.push({ kind, value, count });
    };
    add('item', a => a.itemName);
    add('pharma', a => a.pharmaName);
    // زبون مذخر يُعلَّم «مذخر» لا «صيدلية» (الخادم يعرف أسماء المذاخر من ميركاتو والستوك)
    const whNames = new Set(alerts.filter(a => a.isWarehouse).map(a => a.pharmaName));
    for (const o of out) if (o.kind === 'pharma' && whNames.has(o.value)) (o as any).warehouse = true;
    add('area', a => a.areaName || '');
    return out.slice(0, 12);
  })();
  const pickAlertSuggestion = (sg: { kind: AlertPickKind; value: string }) => {
    // يُضاف للاختيارات وتُفرَّغ الخانة لاختيار التالي (بلا كتابة الاسم يبقى البحث نصياً فقط)
    setAlertPicks(ps => ps.some(p => p.kind === sg.kind && p.value === sg.value) ? ps : [...ps, { kind: sg.kind, value: sg.value }]);
    setAlertSearch(''); setAlertSuggestOpen(false);
  };

  // ── Sort handlers ─────────────────────────────────────────────
  const handlePharmaSort = (col: string) => {
    if (pharmaSortCol === col) setPharmaSortDir(d => d === 'asc' ? 'desc' : 'asc');
    else { setPharmaSortCol(col); setPharmaSortDir('asc'); }
  };
  const handleItemSort = (col: string) => {
    if (itemSortCol === col) setItemSortDir(d => d === 'asc' ? 'desc' : 'asc');
    else { setItemSortCol(col); setItemSortDir('asc'); }
  };
  const handleAlertSort = (col: string) => {
    if (alertSortCol === col) setAlertSortDir(d => d === 'asc' ? 'desc' : 'asc');
    else { setAlertSortCol(col); setAlertSortDir('asc'); }
  };
  const sortArrow = (col: string, activeCol: string | null, dir: 'asc' | 'desc') =>
    activeCol === col ? (dir === 'asc' ? ' ↑' : ' ↓') : '';

  const sortPharmacyRows = (list: PharmacySummary[]): PharmacySummary[] => {
    if (!pharmaSortCol) return list;
    return [...list].sort((a, b) => {
      let av: any, bv: any;
      if      (pharmaSortCol === 'name')   { av = a.name;            bv = b.name; }
      else if (pharmaSortCol === 'area')   { av = a.areaName || '';  bv = b.areaName || ''; }
      else if (pharmaSortCol === 'orders') { av = a.totalOrders;     bv = b.totalOrders; }
      else if (pharmaSortCol === 'qty')    { av = a.totalQty;        bv = b.totalQty; }
      else if (pharmaSortCol === 'value')   { av = a.totalValue;        bv = b.totalValue; }
      else if (pharmaSortCol === 'returns')  { av = a.returnsQty;        bv = b.returnsQty; }
      else if (pharmaSortCol === 'items')    { av = a.itemCount;          bv = b.itemCount; }
      else if (pharmaSortCol === 'last')     { av = new Date(a.lastOrder ?? 0).getTime(); bv = new Date(b.lastOrder ?? 0).getTime(); }
      else if (pharmaSortCol === 'days')   { av = a.daysSinceLast;   bv = b.daysSinceLast; }
      else return 0;
      if (typeof av === 'string') return pharmaSortDir === 'asc' ? av.localeCompare(bv, 'ar') : bv.localeCompare(av, 'ar');
      return pharmaSortDir === 'asc' ? av - bv : bv - av;
    });
  };

  // ما يُعرض: نتيجة الخادم، أو — ما دام بحث جديد في الطريق — فلترة فورية للقائمة الكاملة
  // المحمّلة (اسم/منطقة/مندوب/أعلى الايتمات). رد الخادم يكمّلها (شركة، مندوب علمي، كل الايتمات).
  const pharmaSearchNow = pharmaSearch.trim();
  const pharmaView: PharmacySummary[] = useMemo(() => {
    const base = pharmaBaseRef.current;
    if (pharmaSearchNow === pharmaResultSearch || !base || base.key !== fileIdsParam + rosterFilterQuery) return pharmacies;
    if (!pharmaSearchNow) return base.rows;
    const pick = (terms: string[]) => base.rows.filter((_, i) => terms.some(t => base.idx[i].includes(t)));
    if (/[,،]/.test(pharmaSearchNow)) return pick(pharmaSearchNow.split(/[,،]+/).map(normAr).filter(Boolean));
    const whole = pick([normAr(pharmaSearchNow)]);
    return whole.length || !/\s/.test(pharmaSearchNow) ? whole : pick(pharmaSearchNow.split(/\s+/).map(normAr).filter(Boolean));
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pharmacies, pharmaSearchNow, pharmaResultSearch, fileIdsParam, rosterFilterQuery]);

  const sortedPharmacies: PharmacySummary[] = useMemo(() => sortPharmacyRows(pharmaView),
  // eslint-disable-next-line react-hooks/exhaustive-deps
  [pharmaView, pharmaSortCol, pharmaSortDir]);

  useEffect(() => { setPharmaShown(PHARMA_PAGE); }, [pharmaSearchNow, pharmaSortCol, pharmaSortDir, groupBy, pharmacies, rosterFilterQuery]);

  const sortedItems: ItemSummary[] = (() => {
    if (!itemSortCol) return items;
    return [...items].sort((a, b) => {
      let av: any, bv: any;
      if      (itemSortCol === 'name')    { av = a.name;           bv = b.name; }
      else if (itemSortCol === 'qty')    { av = a.totalQty;       bv = b.totalQty; }
      else if (itemSortCol === 'value')  { av = a.totalValue;     bv = b.totalValue; }
      else if (itemSortCol === 'pharmas'){ av = a.pharmacyCount;  bv = b.pharmacyCount; }
      else if (itemSortCol === 'first')  { av = new Date(a.firstOrder).getTime(); bv = new Date(b.firstOrder).getTime(); }
      else if (itemSortCol === 'last')   { av = new Date(a.lastOrder).getTime();  bv = new Date(b.lastOrder).getTime(); }
      else return 0;
      if (typeof av === 'string') return itemSortDir === 'asc' ? av.localeCompare(bv, 'ar') : bv.localeCompare(av, 'ar');
      return itemSortDir === 'asc' ? av - bv : bv - av;
    });
  })();

  // ترتيب صيدليات تفاصيل الايتم حسب الأيام (asc = من الأقدم إلى الأحدث)
  const sortedItemDetailPharmacies: any[] = (() => {
    const list = itemDetail?.pharmacies || [];
    if (!itemDetailDaysSort) return list;
    return [...list].sort((a: any, b: any) => {
      const at = new Date(a.lastOrder).getTime();
      const bt = new Date(b.lastOrder).getTime();
      return itemDetailDaysSort === 'asc' ? at - bt : bt - at;
    });
  })();

  const sortedAlerts = (() => {
    const base = filteredAlerts;
    if (!alertSortCol) return base;
    return [...base].sort((a, b) => {
      let av: any, bv: any;
      if      (alertSortCol === 'pharma') { av = a.pharmaName;       bv = b.pharmaName; }
      else if (alertSortCol === 'item')   { av = a.itemName;         bv = b.itemName; }
      else if (alertSortCol === 'area')   { av = a.areaName || '';   bv = b.areaName || ''; }
      else if (alertSortCol === 'qty')    { av = a.totalQty;         bv = b.totalQty; }
      else if (alertSortCol === 'orders') { av = a.orderCount;       bv = b.orderCount; }
      else if (alertSortCol === 'last')   { av = new Date(a.lastOrder).getTime(); bv = new Date(b.lastOrder).getTime(); }
      else if (alertSortCol === 'days')   { av = a.daysSinceLast;    bv = b.daysSinceLast; }
      else return 0;
      if (typeof av === 'string') return alertSortDir === 'asc' ? av.localeCompare(bv, 'ar') : bv.localeCompare(av, 'ar');
      return alertSortDir === 'asc' ? av - bv : bv - av;
    });
  })();

  // ميزانية الصفوف المرسومة عبر كل المجموعات (تُصفَّر في بداية tbody)
  const rowBudget = useRef(0);
  const takeRows = (rows: PharmacySummary[]) => {
    const n = Math.max(0, Math.min(rows.length, rowBudget.current));
    rowBudget.current -= n;
    return n === rows.length ? rows : rows.slice(0, n);
  };

  // ── Group pharmacies ─────────────────────────────────────────
  type Group = { key: string; label: string; rows: PharmacySummary[]; count: number; lazy?: boolean };
  const grouped: Group[] = (() => {
    if (groupBy === 'none') return [{ key: '__all__', label: '', rows: sortedPharmacies, count: sortedPharmacies.length }];

    // تجميع «الايتم» مختلف جوهرياً عن البقية: الصيدلية تشتري ايتمات كثيرة، فلا
    // يصحّ وضعها في مجموعة واحدة. (كان يضعها تحت ايتمها الأعلى مبيعاً فقط، فتبدو
    // بقية صيدليات الايتم «مفقودة».) هنا المجموعة = ايتم، وصفوفها = كل صيدلياته
    // بأرقام ذلك الايتم وحده، تُجلب عند فتح المجموعة.
    if (groupBy === 'item') {
      const q = pharmaSearch.trim().toLowerCase();
      return sortedItems.map(it => {
        const loaded = itemGroupRows[it.name];
        if (!loaded) return { key: it.name, label: it.name, rows: [], count: it.pharmacyCount, lazy: true };
        const visible = q
          ? loaded.filter(r => r.name.toLowerCase().includes(q) || (r.areaName || '').toLowerCase().includes(q))
          : loaded;
        return { key: it.name, label: it.name, rows: sortPharmacyRows(visible), count: visible.length, lazy: true };
      });
    }

    const map = new Map<string, PharmacySummary[]>();
    for (const p of sortedPharmacies) {
      let key: string;
      if (groupBy === 'area')   key = p.areaName?.trim() || 'غير محدد';
      else if (groupBy === 'rep')  key = p.repName?.trim() || 'غير محدد';
      else if (groupBy === 'date') key = p.lastOrder ? new Date(p.lastOrder).toLocaleDateString('ar-IQ', { year: 'numeric', month: 'long' }) : 'غير محدد';
      else key = 'غير محدد';
      if (!map.has(key)) map.set(key, []);
      map.get(key)!.push(p);
    }
    return [...map.entries()].sort((a, b) => a[0].localeCompare(b[0], 'ar')).map(([k, rows]) => ({ key: k, label: k, rows, count: rows.length }));
  })();

  // ─────────────────────────────────────────────────────────────
  return (
    <div dir="rtl" className="pn-page" style={{ fontFamily: 'Segoe UI, Tahoma, Arial, sans-serif', background: 'var(--page-bg, #f0f4f8)', minHeight: '100vh', padding: isMobile ? '8px 6px' : '16px 18px' }}>

      {/* ── Pre-upload currency dialog ─────────────────────── */}
      {pendingFile && (
        <div style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.45)', zIndex: 9999, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
          <div className="m-dialog" style={{ background: '#fff', borderRadius: 14, padding: '28px 32px', minWidth: 320, boxShadow: '0 8px 32px rgba(0,0,0,0.18)', textAlign: 'center' }} dir="rtl">
            <div style={{ fontSize: 22, marginBottom: 6, display: 'flex', justifyContent: 'center' }}><Icon name="money" size={26} /></div>
            <div style={{ fontWeight: 700, fontSize: 16, color: 'var(--c-text-primary)', marginBottom: 4 }}>عملة الملف</div>
            <div style={{ fontSize: 12, color: 'var(--c-text-secondary)', marginBottom: 18 }}>{pendingFile.name}</div>
            <div style={{ display: 'flex', gap: 10, justifyContent: 'center', marginBottom: 16 }}>
              {(['IQD', 'USD'] as const).map(c => (
                <button key={c} onClick={() => setPreCurrency(c)} style={{
                  padding: '8px 22px', borderRadius: 8, border: `2px solid ${preCurrency === c ? 'var(--c-accent)' : 'var(--c-border)'}`,
                  background: preCurrency === c ? 'var(--c-accent-light)' : 'var(--c-bg)',
                  color: preCurrency === c ? 'var(--c-accent)' : 'var(--c-text-secondary)',
                  fontWeight: preCurrency === c ? 700 : 500, fontSize: 14, cursor: 'pointer',
                }}>
                  {c === 'IQD' ? 'د.ع دينار عراقي' : '$ دولار'}
                </button>
              ))}
            </div>
            {preCurrency === 'USD' && (
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 8, marginBottom: 16 }}>
                <span style={{ fontSize: 12, color: 'var(--c-text-secondary)' }}>سعر الصرف (دولار → دينار):</span>
                <input
                  type="number" min="1" value={preRate}
                  onChange={e => setPreRate(e.target.value)}
                  style={{ width: 90, padding: '5px 8px', borderRadius: 7, border: '1.5px solid var(--c-text-muted)', fontSize: 13, textAlign: 'center' }}
                />
              </div>
            )}
            <div style={{ display: 'flex', gap: 10, justifyContent: 'center' }}>
              <button
                onClick={() => {
                  const rate = parseFloat(preRate);
                  uploadFile(pendingFile, preCurrency, isFinite(rate) && rate > 0 ? rate : 1470);
                  setPendingFile(null);
                }}
                style={{ padding: '9px 24px', borderRadius: 8, background: 'var(--c-accent)', color: '#fff', border: 'none', fontWeight: 700, fontSize: 14, cursor: 'pointer', display: 'inline-flex', alignItems: 'center', gap: 6, justifyContent: 'center' }}
              >
                <Icon name="checkCircle" size={14} /> رفع الملف
              </button>
              <button
                onClick={() => setPendingFile(null)}
                style={{ padding: '9px 20px', borderRadius: 8, background: 'var(--c-bg)', color: 'var(--c-text-secondary)', border: 'none', fontWeight: 500, fontSize: 14, cursor: 'pointer' }}
              >
                إلغاء
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ── File Selector card ──────────────────────────────── */}
      <div className="pn-filecard" style={CARD}>
        {/* Clear confirm dialog */}
        {showClearConfirm && (
          <div style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.45)', zIndex: 9999, display: 'flex', alignItems: 'center', justifyContent: 'center' }} onClick={() => !clearing && setShowClearConfirm(false)}>
            <div className="m-dialog" style={{ background: '#fff', borderRadius: 14, padding: '28px 32px', minWidth: 300, boxShadow: '0 8px 32px rgba(0,0,0,0.18)', textAlign: 'center' }} dir="rtl" onClick={e => e.stopPropagation()}>
              <div style={{ fontSize: 26, marginBottom: 8, display: 'flex', justifyContent: 'center' }}><Icon name="delete" size={28} /></div>
              <div style={{ fontWeight: 700, fontSize: 15, color: 'var(--c-text-primary)', marginBottom: 6 }}>مسح كل البيانات</div>
              <div style={{ fontSize: 12, color: 'var(--c-text-secondary)', marginBottom: 20 }}>سيتم حذف جميع الملفات ({files.length}) وبياناتها نهائياً. هل أنت متأكد؟</div>
              <div style={{ display: 'flex', gap: 10, justifyContent: 'center' }}>
                <button onClick={clearAllData} disabled={clearing} style={{ padding: '9px 24px', borderRadius: 8, background: 'var(--c-danger)', color: '#fff', border: 'none', fontWeight: 700, fontSize: 14, cursor: clearing ? 'default' : 'pointer', opacity: clearing ? .7 : 1, display: 'inline-flex', alignItems: 'center', gap: 6, justifyContent: 'center' }}>
                  {clearing ? <><Icon name="loading" size={14} className="icon-spin" /> جاري الحذف...</> : <><Icon name="checkCircle" size={14} /> نعم، احذف</>}
                </button>
                <button onClick={() => setShowClearConfirm(false)} disabled={clearing} style={{ padding: '9px 20px', borderRadius: 8, background: 'var(--c-bg)', color: 'var(--c-text-secondary)', border: 'none', fontWeight: 500, fontSize: 14, cursor: 'pointer' }}>إلغاء</button>
              </div>
            </div>
          </div>
        )}
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: filesOpen ? 10 : 0, flexWrap: 'wrap' }}>
          <button
            onClick={() => setFilesOpen(!filesOpen)}
            aria-expanded={filesOpen}
            title={filesOpen ? 'طيّ الملفات' : 'عرض الملفات وإدارتها'}
            style={{ display: 'inline-flex', alignItems: 'center', gap: 6, border: 'none', background: 'transparent', cursor: 'pointer', padding: 0, fontSize: 12, fontWeight: 700, color: 'var(--c-text-primary)' }}
          >
            <span style={{ display: 'inline-flex', transform: filesOpen ? 'rotate(-90deg)' : 'none', transition: 'transform .15s', color: 'var(--c-text-muted)' }}>
              <Icon name="chevronLeft" size={13} />
            </span>
            الملفات:
          </button>
          {!filesOpen && (
            <span onClick={() => setFilesOpen(true)} style={{ display: 'inline-flex', alignItems: 'center', gap: 6, flexWrap: 'wrap', fontSize: 11.5, color: 'var(--c-text-secondary)', cursor: 'pointer' }}>
              <span>{selFiles.size} / {files.length} ملف مفعّل</span>
              {withSales && (
                <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4, color: 'var(--c-success)', background: 'var(--c-success-bg)', border: '1px solid var(--c-success-border)', borderRadius: 6, padding: '1px 8px', fontWeight: 600 }}>
                  <Icon name="checkCircle" size={11} /> ملفات تحليل المبيعات{sourceInfo ? ` (${sourceInfo.files.filter(f => f.kind !== 'pharmacyNet').length})` : ''}
                </span>
              )}
            </span>
          )}
          {filesOpen && <>
          <button onClick={selectAll}  style={PILL_BTN('var(--c-accent-light)','var(--c-accent)')}>تحديد الكل</button>
          <button onClick={selectNone} style={PILL_BTN('var(--c-bg)','var(--c-text-secondary)')}>إلغاء الكل</button>
          {files.length > 0 && (
            <button onClick={() => setShowClearConfirm(true)} style={{ ...PILL_BTN('var(--c-danger-bg)','var(--c-danger)'), border: '1px solid var(--c-danger-border)', display: 'inline-flex', alignItems: 'center', gap: 4 }}><Icon name="delete" size={12} /> مسح كل البيانات</button>
          )}
          <span style={{ marginRight: 'auto', fontSize: 11, color: 'var(--c-text-muted)' }}>{selFiles.size} / {files.length} ملف</span>
          </>}
        </div>
        {/* Confirm single-file delete dialog */}
        {confirmDeleteFileId !== null && (() => {
          const cf = files.find(f => f.id === confirmDeleteFileId);
          return (
            <div style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.45)', zIndex: 9999, display: 'flex', alignItems: 'center', justifyContent: 'center' }} onClick={() => !deletingFileId && setConfirmDeleteFileId(null)}>
              <div className="m-dialog" style={{ background: '#fff', borderRadius: 14, padding: '24px 28px', minWidth: 300, boxShadow: '0 8px 32px rgba(0,0,0,0.18)', textAlign: 'center' }} dir="rtl" onClick={e => e.stopPropagation()}>
                <div style={{ fontSize: 26, marginBottom: 8, display: 'flex', justifyContent: 'center' }}><Icon name="delete" size={28} /></div>
                <div style={{ fontWeight: 700, fontSize: 14, color: 'var(--c-text-primary)', marginBottom: 6 }}>حذف الملف</div>
                <div style={{ fontSize: 12, color: 'var(--c-text-secondary)', marginBottom: 18, wordBreak: 'break-all' }}>{cf?.originalName}</div>
                <div style={{ display: 'flex', gap: 10, justifyContent: 'center' }}>
                  <button onClick={() => deleteOneFile(confirmDeleteFileId)} disabled={!!deletingFileId} style={{ padding: '8px 22px', borderRadius: 8, background: 'var(--c-danger)', color: '#fff', border: 'none', fontWeight: 700, fontSize: 13, cursor: deletingFileId ? 'default' : 'pointer', opacity: deletingFileId ? .7 : 1, display: 'inline-flex', alignItems: 'center', gap: 6, justifyContent: 'center' }}>
                    {deletingFileId ? <><Icon name="loading" size={13} className="icon-spin" /> جاري الحذف...</> : <><Icon name="checkCircle" size={13} /> نعم، احذف</>}
                  </button>
                  <button onClick={() => setConfirmDeleteFileId(null)} disabled={!!deletingFileId} style={{ padding: '8px 18px', borderRadius: 8, background: 'var(--c-bg)', color: 'var(--c-text-secondary)', border: 'none', fontWeight: 500, fontSize: 13, cursor: 'pointer' }}>إلغاء</button>
                </div>
              </div>
            </div>
          );
        })()}

        {filesOpen && <>
        {filesLoading ? <span style={{ fontSize: 12, color: 'var(--c-text-muted)' }}>جاري التحميل...</span> : (
          <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
            {files.map(f => (
              <div key={f.id} style={{
                display: 'flex', alignItems: 'center', gap: 0,
                borderRadius: 6, fontSize: 12,
                border: selFiles.has(f.id) ? '1.5px solid var(--c-accent)' : '1.5px solid var(--c-border)',
                background: selFiles.has(f.id) ? 'var(--c-accent-light)' : '#fff',
                color: selFiles.has(f.id) ? 'var(--c-accent)' : 'var(--c-text-secondary)',
                fontWeight: selFiles.has(f.id) ? 600 : 400,
                overflow: 'hidden',
              }}>
                <span onClick={() => toggleFile(f.id)} style={{ padding: '5px 10px', cursor: 'pointer', display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                  {selFiles.has(f.id) ? <Icon name="check" size={12} /> : ''}{f.originalName}
                  <span style={{ opacity: .55, marginRight: 4 }}>({f.rowCount})</span>
                </span>
                <button
                  onClick={e => { e.stopPropagation(); setConfirmDeleteFileId(f.id); }}
                  title="حذف الملف"
                  style={{
                    padding: '5px 7px', border: 'none', background: 'transparent',
                    cursor: 'pointer', color: 'var(--c-text-muted)', fontSize: 13, lineHeight: 1,
                    borderRight: selFiles.has(f.id) ? '1px solid var(--c-accent-light)' : '1px solid var(--c-border)',
                    order: -1, display: 'inline-flex', alignItems: 'center',
                  }}
                ><Icon name="close" size={11} /></button>
              </div>
            ))}
            {files.length === 0 && <span style={{ fontSize: 12, color: 'var(--c-text-muted)' }}>لا توجد ملفات</span>}
          </div>
        )}

        {/* مصدر إضافي: الملفات المفعّلة في «تحليل المبيعات» */}
        <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap', marginTop: 10 }}>
          <button
            onClick={() => setWithSales(!withSales)}
            title="مبيع وارجاع المكتب + ميركاتو (بدون المرسل لمذخر اليزن) + ملف اللكوديشن — من الملفات المفعّلة في صفحة تحليل المبيعات، بلا تكرار"
            style={{
              ...PILL_BTN(withSales ? 'var(--c-success-bg)' : 'var(--c-bg)', withSales ? 'var(--c-success)' : 'var(--c-text-secondary)'),
              border: `1.5px solid ${withSales ? 'var(--c-success-border)' : 'var(--c-border)'}`,
              display: 'inline-flex', alignItems: 'center', gap: 4,
            }}
          >
            <Icon name={withSales ? 'checkCircle' : 'add'} size={12} /> ملفات تحليل المبيعات
            {withSales && sourceInfo && <span style={{ opacity: .7 }}>({sourceInfo.files.filter(f => f.kind !== 'pharmacyNet').length})</span>}
          </button>
          {withSales && (
            <button
              onClick={() => setShowSourceFiles(v => !v)}
              title={showSourceFiles ? 'إخفاء الملفات' : 'عرض الملفات الداخلة'}
              aria-expanded={showSourceFiles}
              style={{ ...PILL_BTN('var(--c-bg)', 'var(--c-text-secondary)'), padding: '4px 8px', display: 'inline-flex', alignItems: 'center' }}
            >
              <span style={{ display: 'inline-flex', transform: showSourceFiles ? 'rotate(-90deg)' : 'none', transition: 'transform .15s' }}>
                <Icon name="chevronLeft" size={12} />
              </span>
            </button>
          )}
        </div>
        {withSales && showSourceFiles && (
        <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap', marginTop: 6 }}>
          {!sourceInfo && <span style={{ fontSize: 11.5, color: 'var(--c-text-muted)' }}>جاري التحميل...</span>}
          {sourceInfo && (() => {
            const KIND: Record<string, string> = { office: 'المكتب', mercato: 'ميركاتو', condition: 'اللكوديشن' };
            const sf = sourceInfo.files.filter(f => f.kind !== 'pharmacyNet');
            if (sf.length === 0) return <span style={{ fontSize: 11.5, color: 'var(--c-warning)' }}>لا توجد ملفات مفعّلة في صفحة تحليل المبيعات</span>;
            return (
              <>
                {sf.map(f => (
                  <span key={f.id} title={f.name} style={{ fontSize: 11.5, padding: '3px 8px', borderRadius: 6, background: 'var(--c-bg)', color: 'var(--c-text-secondary)', border: '1px solid var(--c-border)', maxWidth: 260, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                    <b style={{ color: 'var(--c-text-primary)' }}>{KIND[f.kind]}</b> · {f.name} <span style={{ opacity: .6 }}>({fmt(f.rows)})</span>
                  </span>
                ))}
                {(() => {
                  const parts = [
                    sourceInfo.yazenDropped > 0 && `${fmt(sourceInfo.yazenDropped)} صف ميركاتو لمذخر اليزن`,
                    sourceInfo.conditionDropped > 0 && `${fmt(sourceInfo.conditionDropped)} صف لكوديشن موجود في ميركاتو`,
                    sourceInfo.undatedDropped > 0 && `${fmt(sourceInfo.undatedDropped)} صف بلا تاريخ في الإكسل`,
                  ].filter(Boolean);
                  return parts.length > 0 && <div style={{ flexBasis: '100%', fontSize: 11, color: 'var(--c-text-muted)' }}>مستبعد: {parts.join(' · ')}</div>;
                })()}
              </>
            );
          })()}
        </div>
        )}

        {/* Upload row */}
        <div style={{ borderTop: '1px solid var(--c-bg)', marginTop: 10, paddingTop: 8 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <button onClick={() => setShowUpload(v => !v)} style={{ ...PILL_BTN('var(--c-accent-light)','var(--c-accent)'), border: '1.5px dashed var(--c-accent)', display: 'inline-flex', alignItems: 'center', gap: 4 }}>
              {showUpload ? <><Icon name="close" size={12} /> إخفاء</> : <><Icon name="import" size={12} /> رفع ملف جديد</>}
            </button>
            {uploadMsg && <span style={{ fontSize: 12, color: uploadMsg.ok ? 'var(--c-success)' : 'var(--c-danger)' }}>{uploadMsg.text}</span>}
          </div>
          {showUpload && (
            <div
              onDragOver={e => { e.preventDefault(); setDragOver(true); }}
              onDragLeave={() => setDragOver(false)} onDrop={handleDrop}
              onClick={() => !uploading && uploadInputRef.current?.click()}
              style={{ border: `2px dashed ${dragOver ? 'var(--c-accent)' : 'color-mix(in srgb, var(--c-accent) 35%, white)'}`, borderRadius: 10, background: dragOver ? 'var(--c-accent-light)' : '#fafbff', padding: '18px 16px', textAlign: 'center', cursor: uploading ? 'default' : 'pointer', marginTop: 8 }}
            >
              <input ref={uploadInputRef} type="file" accept=".xlsx,.xls,.csv" style={{ display: 'none' }}
                onChange={e => { const f = e.target.files?.[0]; if (f) { requestUpload(f); e.target.value = ''; } }} />
              {uploading
                ? <span style={{ color: 'var(--c-accent)', fontSize: 13, fontWeight: 600, display: 'inline-flex', alignItems: 'center', gap: 5 }}><Icon name="loading" size={13} className="icon-spin" /> جاري الرفع...</span>
                : <><div style={{ fontSize: 11, fontWeight: 600, color: 'var(--c-accent)' }}>اسحب وأفلت أو اضغط للاختيار — أو الصق (Ctrl+V)</div><div style={{ fontSize: 10, color: 'var(--c-text-muted)' }}>.xlsx / .xls / .csv — يمكن لصق ملف منسوخ من الواتساب أو من الحاسوب</div></>
              }
            </div>
          )}
        </div>
        </>}
      </div>

      {/* ── Tabs ───────────────────────────────────────────── */}
      <div className="pn-tabsrow" style={{ display: 'flex', marginBottom: isMobile ? 8 : 14, alignItems: 'center' }}>
        <div className="tabs">
          {TABS.map(t => (
            <button key={t.id} className={`tab${tab === t.id ? ' tab--active' : ''}`} onClick={() => { setTab(t.id); setSelectedPharma(null); setSelectedItem(null); }} style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
              <Icon name={t.icon} size={16} />
              {t.label}
              {t.id === 'alerts' && filteredAlerts.length > 0 && (
                <span style={{ background: 'var(--c-danger)', color: '#fff', borderRadius: 10, padding: '0 6px', fontSize: 10, fontWeight: 700, marginRight: 5 }}>{fmt(filteredAlerts.length)}</span>
              )}
            </button>
          ))}
        </div>

        {/* الشركة الرئيسية + المندوب — قائمتان منسدلتان مدمجتان، بلا تلوث بصري.
            مشتركتان بين التبويبات الثلاثة (صيدليات/ايتمات/تنبيهات): نفس الاختيار
            يقصر بيانات أيٍّ منها على الشركة/المندوب المختار. */}
        {(rosterCompanies.length > 0 || rosterReps.length > 0) && (() => {
          const compactSelect: React.CSSProperties = {
            fontSize: 11, color: 'var(--c-text-muted)', opacity: 0.85,
            border: '1px solid var(--c-border)', borderRadius: 6,
            padding: '4px 6px', background: '#fff', cursor: 'pointer', maxWidth: 128,
          };
          const visibleReps = selectedCompanyId === null
            ? rosterReps
            : rosterReps.filter(r => r.company?.id === selectedCompanyId);
          return (
            <div style={{ display: 'flex', alignItems: 'center', gap: 6, marginRight: 14 }}>
              {rosterCompanies.length > 0 && (
                <select
                  value={selectedCompanyId ?? ''}
                  onChange={e => {
                    const v = e.target.value;
                    setSelectedCompanyId(v ? Number(v) : null);
                    setSelectedRepUserIds([]);
                    setSelectedPharma(null); setSelectedItem(null);
                  }}
                  style={compactSelect}
                  title="الشركة الرئيسية"
                >
                  <option value="">🏢 كل الشركات</option>
                  {rosterCompanies.map(c => <option key={c.id} value={c.id}>{c.id === -1 ? `🏪 ${c.name}` : c.name}</option>)}
                </select>
              )}
              {rosterReps.length > 0 && (rosterCompanies.length === 0 || selectedCompanyId !== null) && (
                (() => {
                  let groups: PickerGroup[];
                  let presets: PickerPreset[] = [];
                  const lbl = (r: RosterRep) => (r.province ? `${r.name} — ${r.province}` : r.name);
                  if (selectedCompanyId === -1) {
                    // مثل «التقارير»: بغداد حسب الليدر، ثم مسوقو المحافظات مع اسم المحافظة
                    const m = new Map<string, RosterRep[]>();
                    for (const r of visibleReps) {
                      const g = r.marketerGroup || 'بغداد';
                      if (!m.has(g)) m.set(g, []);
                      m.get(g)!.push(r);
                    }
                    const order = [...m.keys()].sort((a, b) =>
                      (a === 'مسوقو المحافظات' ? 1 : 0) - (b === 'مسوقو المحافظات' ? 1 : 0) || a.localeCompare(b, 'ar'));
                    groups = order.map(g => ({
                      label: g,
                      reps: m.get(g)!.sort((a, b) => (a.province || '').localeCompare(b.province || '', 'ar') || a.name.localeCompare(b.name, 'ar'))
                        .map(r => ({ userId: r.userId, label: lbl(r) })),
                    }));
                    presets = [{ label: 'بغداد كلها', userIds: order.filter(g => g !== 'مسوقو المحافظات').flatMap(g => m.get(g)!.map(r => r.userId)) }];
                  } else {
                    // العلميون: الكرخ ثم الرصافة ثم بقية بغداد ثم المحافظات (أبجدياً) ثم بلا محافظة
                    const rank = (p?: string) => !p ? 4 : /كرخ/.test(p) ? 0 : /رصاف/.test(p) ? 1 : p.startsWith('بغداد') ? 2 : 3;
                    const LABEL = ['بغداد / الكرخ', 'بغداد / الرصافة', 'بغداد', 'المحافظات', 'بلا محافظة'];
                    const sorted = [...visibleReps].sort((a, b) =>
                      rank(a.province) - rank(b.province)
                      || (a.province || '').localeCompare(b.province || '', 'ar')
                      || a.name.localeCompare(b.name, 'ar'));
                    groups = [];
                    for (const r of sorted) {
                      const label = LABEL[rank(r.province)];
                      if (groups[groups.length - 1]?.label !== label) groups.push({ label, reps: [] });
                      groups[groups.length - 1].reps.push({ userId: r.userId, label: lbl(r) });
                    }
                    const byRank = (k: number[]) => sorted.filter(r => k.includes(rank(r.province))).map(r => r.userId);
                    presets = [
                      { label: 'بغداد كلها', userIds: byRank([0, 1, 2]) },
                      { label: 'الكرخ', userIds: byRank([0]) },
                      { label: 'الرصافة', userIds: byRank([1]) },
                      { label: 'المحافظات', userIds: byRank([3]) },
                    ];
                  }
                  return (
                    <RepMultiPicker
                      groups={groups}
                      presets={presets}
                      selected={selectedRepUserIds}
                      onChange={ids => { setSelectedRepUserIds(ids); setSelectedPharma(null); setSelectedItem(null); }}
                      allLabel={selectedCompanyId === -1 ? 'كل المسوقين' : 'كل المندوبين'}
                      style={compactSelect}
                    />
                  );
                })()
              )}
            </div>
          );
        })()}

        {/* Currency toggle — pinned to left */}
        <div style={{ marginRight: 'auto', marginBottom: -2, display: 'flex', alignItems: 'center', gap: 6, paddingBottom: 6 }}>
          {showRateEdit && (
            <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
              <span style={{ fontSize: 11, color: 'var(--c-text-secondary)' }}>سعر الصرف:</span>
              <input
                value={rateInput}
                onChange={e => setRateInput(e.target.value)}
                onBlur={() => { const r = parseFloat(rateInput); if (r > 0) { setDispRate(r); } setShowRateEdit(false); }}
                onKeyDown={e => { if (e.key === 'Enter') { const r = parseFloat(rateInput); if (r > 0) { setDispRate(r); } setShowRateEdit(false); } }}
                autoFocus
                style={{ width: 72, padding: '3px 7px', borderRadius: 5, border: '1px solid var(--c-text-muted)', fontSize: 12, textAlign: 'center' }}
              />
            </div>
          )}
          {!showRateEdit && dispCurrency === 'USD' && (
            <button onClick={() => { setRateInput(String(dispRate)); setShowRateEdit(true); }}
              style={{ fontSize: 10, color: 'var(--c-text-muted)', background: 'none', border: 'none', cursor: 'pointer', padding: '0 2px', display: 'inline-flex', alignItems: 'center', gap: 3 }}
              title="تعديل سعر الصرف"
            ><Icon name="edit" size={11} /> {dispRate}</button>
          )}
          {(() => {
            const SRC = {
              all:       { label: 'الكل',            icon: 'file',     title: 'كل البيانات — اضغط: المكتب فقط',                  bg: '#fff',                  color: 'var(--c-text-secondary)', border: 'var(--c-border)' },
              office:    { label: 'مكتب',            icon: 'home',     title: 'المكتب فقط — اضغط: مذاخر (ميركاتو) + لكوديشن',    bg: 'var(--c-accent-light)', color: 'var(--c-accent)',         border: 'var(--c-accent)' },
              warehouse: { label: 'مذاخر + لكوديشن', icon: 'transfer', title: 'ميركاتو + اللكوديشن — اضغط: الكل',                bg: 'var(--c-warning-bg)',   color: 'var(--c-warning)',        border: 'var(--c-warning)' },
            } as const;
            const cur = SRC[srcMode];
            return (
              <button
                onClick={() => {
                  setSrcMode(m => m === 'all' ? 'office' : m === 'office' ? 'warehouse' : 'all');
                  setSelectedPharma(null); setSelectedItem(null);
                }}
                title={cur.title}
                style={{
                  display: 'inline-flex', alignItems: 'center', gap: 5, height: 30, padding: '0 10px', borderRadius: 6,
                  border: `1.5px solid ${cur.border}`, background: cur.bg, color: cur.color,
                  fontSize: 12, fontWeight: 700, cursor: 'pointer', whiteSpace: 'nowrap',
                }}
              >
                <Icon name={cur.icon as any} size={13} /> {cur.label}
              </button>
            );
          })()}
          <button
            onClick={() => setDispCurrency(v => v === 'IQD' ? 'USD' : 'IQD')}
            style={{
              display: 'flex', alignItems: 'center', justifyContent: 'center',
              width: 42, height: 30, borderRadius: 6,
              border: `1.5px solid ${dispCurrency === 'USD' ? '#f59e0b' : 'var(--c-accent)'}`,
              background: dispCurrency === 'USD' ? '#fffbeb' : 'var(--c-accent-light)',
              color: dispCurrency === 'USD' ? '#b45309' : 'var(--c-accent)',
              fontSize: 13, fontWeight: 800, cursor: 'pointer',
            }}
            title={dispCurrency === 'IQD' ? 'التحويل إلى دولار' : 'التحويل إلى دينار عراقي'}
          >
            {dispCurrency === 'IQD' ? '$' : 'IQ'}
          </button>
        </div>
      </div>

      {/* ════════ PHARMACIES TAB ════════ */}
      {tab === 'pharmacies' && !selectedPharma && (
        <div>
          {noSource ? (
            <div style={{ textAlign: 'center', padding: '60px 20px', color: 'var(--c-text-muted)' }}>
              <div style={{ fontSize: 40, marginBottom: 12, display: 'flex', justifyContent: 'center' }}><Icon name="folder" size={40} /></div>
              <div style={{ fontWeight: 700, fontSize: 15, color: 'var(--c-text-secondary)', marginBottom: 6 }}>لا توجد ملفات محددة</div>
              <div style={{ fontSize: 12 }}>اختر ملفاً أو ارفع ملفاً جديداً لعرض بيانات الصيدليات</div>
            </div>
          ) : (
          <>
          {/* Toolbar */}
          <div className="pn-toolbar" style={{ display: 'flex', gap: 8, marginBottom: isMobile ? 6 : 12, alignItems: 'center', flexWrap: 'wrap' }}>
            <input value={pharmaSearch} onChange={e => onPharmaSearch(e.target.value)}
              placeholder="بحث ذكي: صيدلية، منطقة، ايتم، مندوب، شركة... (اترك مسافة بين كل اسم واسم)"
              title="يمكنك كتابة أكثر من اسم — بينها مسافة فقط — ويُبحث في اسم الصيدلية والمنطقة والايتم والمندوب التجاري والمندوب العلمي والشركة الرئيسية معاً"
              style={{ flex: 1, minWidth: 200, maxWidth: 420, padding: '7px 12px', borderRadius: 6, border: '1px solid var(--c-border)', fontSize: 12, background: '#fff' }} />

            {/* Group by */}
            <div style={{ display: 'flex', alignItems: 'center', gap: 4, background: '#fff', border: '1px solid var(--c-border)', borderRadius: 6, padding: '3px 4px' }}>
              <span style={{ fontSize: 11, color: 'var(--c-text-secondary)', padding: '0 6px' }}>تجميع:</span>
              {([['none','بدون'],['area','المنطقة'],['rep','المندوب'],['item','الايتم'],['date','التاريخ']] as [GroupBy,string][]).map(([v, label]) => (
                <button key={v} onClick={() => setGroupBy(v)} style={{
                  padding: '4px 10px', border: 'none', borderRadius: 4, cursor: 'pointer', fontSize: 11, fontWeight: 600,
                  background: groupBy === v ? 'var(--c-accent)' : 'transparent',
                  color: groupBy === v ? '#fff' : 'var(--c-text-primary)',
                }}>{label}</button>
              ))}
            </div>

            <button
              onClick={() => exportRowsToExcel(
                sortedPharmacies,
                [
                  { header: 'الصيدلية',       value: p => p.name },
                  { header: 'المنطقة',        value: p => p.areaName || '' },
                  { header: 'المندوب',        value: p => p.repName || '' },
                  { header: 'عدد الطلبيات',   value: p => p.totalOrders },
                  { header: 'عدد الايتمات',   value: p => p.itemCount },
                  { header: 'الكمية',         value: p => p.totalQty },
                  { header: 'القيمة',         value: p => p.totalValue },
                  { header: 'كمية الراجع',    value: p => p.returnsQty },
                  { header: 'قيمة الراجع',    value: p => p.returnsValue },
                  { header: 'أول طلبية',      value: p => p.firstOrder ? new Date(p.firstOrder).toISOString().slice(0, 10) : '' },
                  { header: 'آخر طلبية',      value: p => p.lastOrder ? new Date(p.lastOrder).toISOString().slice(0, 10) : '' },
                  { header: 'الأيام منذ آخر طلبية', value: p => p.daysSinceLast },
                ],
                'الصيدليات',
                'تحليل-الصيدليات',
              )}
              disabled={sortedPharmacies.length === 0}
              title="تصدير الصيدليات المعروضة (بعد البحث والترتيب) إلى إكسل"
              style={{ padding: '7px 14px', border: '1px solid var(--c-success)', borderRadius: 6, background: sortedPharmacies.length === 0 ? 'var(--c-bg)' : 'var(--c-success)', color: sortedPharmacies.length === 0 ? 'var(--c-text-muted)' : '#fff', cursor: sortedPharmacies.length === 0 ? 'not-allowed' : 'pointer', fontSize: 12, fontWeight: 600 }}
            ><Icon name="export" size={13} /> تصدير إكسل</button>
            <button onClick={() => loadPharmacies(pharmaSearch, true)} title="إعادة قراءة الملفات الآن (تجاوز الذاكرة المؤقتة)" style={{ padding: '7px 14px', border: '1px solid var(--c-border)', borderRadius: 6, background: '#fff', cursor: 'pointer', fontSize: 12, color: 'var(--c-text-primary)', display: 'inline-flex', alignItems: 'center', gap: 4 }}><Icon name="refresh" size={13} /> تحديث</button>
            <span style={{ fontSize: 12, color: 'var(--c-text-secondary)', display: 'inline-flex', alignItems: 'center', gap: 6 }}>
              {pharmaView.length} صيدلية
              {pharmaLoading && pharmaView.length > 0 && <span style={{ fontSize: 11, color: 'var(--c-text-muted)' }}>{pharmaSearchNow !== pharmaResultSearch ? '… جارٍ البحث الكامل' : '… جارٍ التحديث'}</span>}
            </span>
          </div>

          {pharmaLoading && pharmaView.length === 0 ? <PharmacyNetLoader /> : isMobile ? (
            <div style={{ opacity: pharmaLoading && pharmaSearchNow === pharmaResultSearch ? 0.55 : 1, transition: 'opacity .15s' }}>
              {/* ترتيب — بديل رؤوس الأعمدة على الهاتف */}
              <div style={{ display: 'flex', alignItems: 'center', gap: 6, marginBottom: 6 }}>
                <span style={{ fontSize: 11, color: 'var(--c-text-secondary)' }}>ترتيب:</span>
                <select value={pharmaSortCol ?? ''} onChange={e => { const v = e.target.value; if (!v) { setPharmaSortCol(null); } else { setPharmaSortCol(v); setPharmaSortDir(v === 'name' || v === 'area' ? 'asc' : 'desc'); } }}
                  style={{ flex: 1, fontSize: 12, padding: '5px 6px', borderRadius: 6, border: '1px solid var(--c-border)', background: '#fff' }}>
                  <option value="">الافتراضي</option>
                  <option value="name">الصيدلية</option>
                  <option value="area">المنطقة</option>
                  <option value="orders">الطلبيات</option>
                  <option value="qty">الكمية</option>
                  <option value="value">القيمة</option>
                  <option value="returns">الارجاعات</option>
                  <option value="items">الايتمات</option>
                  <option value="last">آخر طلبية</option>
                  <option value="days">الأيام</option>
                </select>
                {pharmaSortCol && (
                  <button onClick={() => setPharmaSortDir(d => d === 'asc' ? 'desc' : 'asc')} style={{ padding: '5px 10px', borderRadius: 6, border: '1px solid var(--c-border)', background: '#fff', fontSize: 12, cursor: 'pointer' }}>
                    {pharmaSortDir === 'asc' ? '▲ تصاعدي' : '▼ تنازلي'}
                  </button>
                )}
              </div>
              {(() => { rowBudget.current = pharmaShown; return null; })()}
              {grouped.map(g => (
                <div key={`mg-${g.key}`} style={{ marginBottom: groupBy !== 'none' ? 8 : 0 }}>
                  {groupBy !== 'none' && (() => {
                    const totalVal    = g.rows.reduce((s, p) => s + p.totalValue,   0);
                    const totalRetVal = g.rows.reduce((s, p) => s + p.returnsValue, 0);
                    return (
                      <div onClick={() => toggleGroup(g.key)} style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap', background: '#e8f0fe', borderRadius: 6, padding: '6px 8px', marginBottom: 4, cursor: 'pointer', fontSize: 12 }}>
                        <span style={{ fontWeight: 700, color: 'var(--c-accent)' }}>{collapsedGroups.has(g.key) ? '▶' : '▼'} {g.label}</span>
                        <span style={{ color: 'var(--c-text-secondary)', fontSize: 11 }}>({g.count} صيدلية)</span>
                        {itemGroupLoading.has(g.key) && <span style={{ color: 'var(--c-text-muted)', fontSize: 11 }}>… جارٍ التحميل</span>}
                        <span style={{ marginRight: 'auto', fontWeight: 800, color: '#047857' }}>{fmtV(totalVal)}</span>
                        {totalRetVal > 0 && <span style={{ fontWeight: 700, color: 'var(--c-danger)', fontSize: 11 }}>↩ {fmtV(totalRetVal)}</span>}
                      </div>
                    );
                  })()}
                  {!collapsedGroups.has(g.key) && takeRows(g.rows).map((p, i) => {
                    const dc = dayColor(p.daysSinceLast);
                    const rowKey = `${g.key}|${p.name}`;
                    const expanded = expandedRows.has(rowKey);
                    const open = () => openPharma(p.name, groupBy === 'item' ? g.key : null);
                    const stat = (label: string, val: React.ReactNode, color?: string) => (
                      <div style={{ textAlign: 'center', minWidth: 0 }}>
                        <div style={{ fontSize: 9.5, color: 'var(--c-text-muted)', lineHeight: 1.1 }}>{label}</div>
                        <div style={{ fontSize: 12, fontWeight: 700, color: color || 'var(--c-text-primary)', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{val}</div>
                      </div>
                    );
                    return (
                      <div key={rowKey} style={{ background: '#fff', border: '1px solid var(--c-border)', borderRadius: 7, padding: '5px 8px', marginBottom: 4 }}>
                        <div onClick={open} style={{ display: 'flex', alignItems: 'center', gap: 6, cursor: 'pointer' }}>
                          <span style={{ fontSize: 10, color: 'var(--c-text-muted)', minWidth: 16 }}>{i + 1}</span>
                          <span style={{ fontWeight: 700, fontSize: 12.5, color: 'var(--c-text-primary)', flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{p.name}</span>
                          <span style={{ fontSize: 11, color: 'var(--c-text-secondary)', whiteSpace: 'nowrap', maxWidth: '38%', overflow: 'hidden', textOverflow: 'ellipsis' }}>{p.areaName || '—'}</span>
                          <span title="الأيام منذ آخر طلبية" style={{ background: dc.bg, color: dc.color, borderRadius: 4, padding: '1px 6px', fontWeight: 700, fontSize: 11 }}>{p.daysSinceLast}</span>
                        </div>
                        <div onClick={open} style={{ display: 'grid', gridTemplateColumns: 'repeat(5, minmax(0,1fr))', gap: 4, marginTop: 3, cursor: 'pointer' }}>
                          {stat('طلبيات', p.totalOrders)}
                          {stat('كمية', fmt(p.totalQty))}
                          {stat(`قيمة ${currLabel}`, fmtV(p.totalValue), '#047857')}
                          {stat('ايتمات', p.itemCount)}
                          {stat('آخر طلبية', p.lastOrder ? fmtDate(p.lastOrder) : '—', 'var(--c-text-secondary)')}
                        </div>
                        {(p.returnsQty > 0 || p.repName) && (
                          <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginTop: 2, fontSize: 10.5 }}>
                            {p.repName && <span style={{ color: 'var(--c-text-muted)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', minWidth: 0 }}>👤 {p.repName}</span>}
                            {p.returnsQty > 0 && <span style={{ color: 'var(--c-danger)', fontWeight: 700, whiteSpace: 'nowrap', marginRight: 'auto' }}>ارجاع {fmt(p.returnsQty)} · {fmtV(p.returnsValue)}</span>}
                          </div>
                        )}
                        <div onClick={() => toggleRow(rowKey)} style={{ textAlign: 'center', fontSize: 10, color: 'var(--c-text-muted)', cursor: 'pointer', lineHeight: 1.2 }}>{expanded ? '▲ إخفاء الايتمات' : '▼ الايتمات'}</div>
                        {expanded && (
                          <div style={{ display: 'flex', gap: 4, flexWrap: 'wrap', marginTop: 3 }}>
                            {p.topItems.map(it => (
                              <span key={it.name} style={{ background: '#e0e7ff', color: '#3730a3', borderRadius: 4, padding: '1px 6px', fontSize: 10.5 }}>{it.name}&nbsp;<b>×{it.qty}</b></span>
                            ))}
                            {p.topItems.length === 0 && <span style={{ fontSize: 11, color: 'var(--c-text-muted)' }}>—</span>}
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              ))}
              {(() => {
                const total = grouped.reduce((n, g) => n + (collapsedGroups.has(g.key) ? 0 : g.rows.length), 0);
                if (total <= pharmaShown) return null;
                return (
                  <div style={{ textAlign: 'center', padding: 10, display: 'flex', gap: 6, justifyContent: 'center', flexWrap: 'wrap', alignItems: 'center' }}>
                    <span style={{ fontSize: 11, color: 'var(--c-text-secondary)' }}>يُعرض {fmt(pharmaShown)} من {fmt(total)}</span>
                    <button onClick={() => setPharmaShown(n => n + 500)} style={{ padding: '5px 12px', border: '1px solid var(--c-accent)', borderRadius: 6, background: '#fff', color: 'var(--c-accent)', fontSize: 12, fontWeight: 600 }}>عرض {fmt(Math.min(500, total - pharmaShown))} أخرى</button>
                    <button onClick={() => setPharmaShown(total)} style={{ padding: '5px 12px', border: '1px solid var(--c-border)', borderRadius: 6, background: '#fff', fontSize: 12 }}>عرض الكل</button>
                  </div>
                );
              })()}
              {pharmaView.length === 0 && !pharmaLoading && (
                <div style={{ textAlign: 'center', padding: 30, color: 'var(--c-text-muted)', fontSize: 13 }}>{pharmaSearch.trim() ? 'لا توجد صيدلية تطابق البحث.' : 'لا توجد بيانات. ارفع ملفات مبيعات أولاً.'}</div>
              )}
              {pharmaView.length > 0 && groupBy === 'item' && grouped.length === 0 && (
                <div style={{ textAlign: 'center', padding: 24, color: 'var(--c-text-muted)', fontSize: 13 }}>{itemsLoading ? 'جارٍ تحميل الايتمات…' : 'لا توجد ايتمات لعرضها'}</div>
              )}
            </div>
          ) : (
            <div className="m-xscroll" style={{ background: '#fff', border: '1px solid var(--c-border)', borderRadius: 8, overflow: 'hidden', opacity: pharmaLoading && pharmaSearchNow === pharmaResultSearch ? 0.55 : 1, transition: 'opacity .15s' }}>
              {/* Table header */}
              <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 12 }}>
                <thead>
                  <tr style={{ background: 'var(--c-accent)', color: '#fff' }}>
                    <th style={TH}>#</th>
                    <th style={{ ...TH, textAlign: 'right', minWidth: 160, cursor: 'pointer', userSelect: 'none' }} onClick={() => handlePharmaSort('name')}>الصيدلية{sortArrow('name', pharmaSortCol, pharmaSortDir)}</th>
                    <th style={{ ...TH, cursor: 'pointer', userSelect: 'none' }} onClick={() => handlePharmaSort('area')}>المنطقة{sortArrow('area', pharmaSortCol, pharmaSortDir)}</th>
                    <th style={{ ...TH, cursor: 'pointer', userSelect: 'none' }} onClick={() => handlePharmaSort('orders')}>الطلبيات{sortArrow('orders', pharmaSortCol, pharmaSortDir)}</th>
                    <th style={{ ...TH, cursor: 'pointer', userSelect: 'none' }} onClick={() => handlePharmaSort('qty')}>الكمية{sortArrow('qty', pharmaSortCol, pharmaSortDir)}</th>
                    <th style={{ ...TH, cursor: 'pointer', userSelect: 'none' }} onClick={() => handlePharmaSort('value')}>القيمة ({currLabel}){sortArrow('value', pharmaSortCol, pharmaSortDir)}</th>
                    <th style={{ ...TH, cursor: 'pointer', userSelect: 'none' }} onClick={() => handlePharmaSort('returns')}>الارجاعات{sortArrow('returns', pharmaSortCol, pharmaSortDir)}</th>
                    <th style={{ ...TH, cursor: 'pointer', userSelect: 'none' }} onClick={() => handlePharmaSort('items')}>الايتمات{sortArrow('items', pharmaSortCol, pharmaSortDir)}</th>
                    <th style={{ ...TH, cursor: 'pointer', userSelect: 'none' }} onClick={() => handlePharmaSort('last')}>آخر طلبية{sortArrow('last', pharmaSortCol, pharmaSortDir)}</th>
                    <th style={{ ...TH, cursor: 'pointer', userSelect: 'none' }} onClick={() => handlePharmaSort('days')}>الأيام{sortArrow('days', pharmaSortCol, pharmaSortDir)}</th>
                    <th style={{ ...TH, width: 32 }}></th>
                  </tr>
                </thead>
                <tbody>
                  {(() => { rowBudget.current = pharmaShown; return null; })()}
                  {grouped.map(g => (
                    <>
                      {/* Group header */}
                      {groupBy !== 'none' && (
                        <tr key={`gh-${g.key}`} style={{ background: '#e8f0fe', cursor: 'pointer' }} onClick={() => toggleGroup(g.key)}>
                          <td colSpan={11} style={{ padding: '7px 14px', fontWeight: 700, fontSize: 12, color: 'var(--c-accent)' }}>
                            {collapsedGroups.has(g.key) ? '▶' : '▼'}&nbsp;
                            {g.label}
                            <span style={{ fontWeight: 400, color: 'var(--c-text-secondary)', marginRight: 8, fontSize: 11 }}>({g.count} صيدلية)</span>
                            {itemGroupLoading.has(g.key) && <span style={{ fontWeight: 400, color: 'var(--c-text-muted)', marginRight: 8, fontSize: 11 }}>… جارٍ التحميل</span>}
                          </td>
                        </tr>
                      )}
                      {/* Rows */}
                      {!collapsedGroups.has(g.key) && takeRows(g.rows).map((p, i) => {
                        const dc = dayColor(p.daysSinceLast);
                        // الصيدلية نفسها تتكرر عبر مجموعات ايتمات مختلفة — فمفتاح
                        // الصف (والتوسيع) يجب أن يشمل المجموعة، وإلا انفتحت نسخها كلها معاً.
                        const rowKey = `${g.key}|${p.name}`;
                        const expanded = expandedRows.has(rowKey);
                        return (
                          <>
                            <tr key={rowKey}
                              style={{ background: i % 2 === 0 ? '#fff' : 'var(--c-bg)', cursor: 'pointer', transition: 'background .1s' }}
                              onMouseOver={e => (e.currentTarget as HTMLElement).style.background = 'var(--c-accent-light)'}
                              onMouseOut={e  => (e.currentTarget as HTMLElement).style.background  = i % 2 === 0 ? '#fff' : 'var(--c-bg)'}
                            >
                              <td style={TD} onClick={() => openPharma(p.name, groupBy === 'item' ? g.key : null)}>{i + 1}</td>
                              <td style={{ ...TD, fontWeight: 600, color: 'var(--c-text-primary)', textAlign: 'right' }} onClick={() => openPharma(p.name, groupBy === 'item' ? g.key : null)}>{p.name}</td>
                              <td style={{ ...TD, color: 'var(--c-text-secondary)' }}       onClick={() => openPharma(p.name, groupBy === 'item' ? g.key : null)}>{p.areaName || '—'}</td>
                              <td style={{ ...TD, textAlign: 'right' }}    onClick={() => openPharma(p.name, groupBy === 'item' ? g.key : null)}>{p.totalOrders}</td>
                              <td style={{ ...TD, textAlign: 'right' }}    onClick={() => openPharma(p.name, groupBy === 'item' ? g.key : null)}>{fmt(p.totalQty)}</td>
                              <td style={{ ...TD, textAlign: 'right', color: '#047857' }} onClick={() => openPharma(p.name, groupBy === 'item' ? g.key : null)}>{fmtV(p.totalValue)}</td>
                              <td style={{ ...TD, textAlign: 'center' }} onClick={() => openPharma(p.name, groupBy === 'item' ? g.key : null)}>
                                {p.returnsQty > 0 ? (
                                  <div style={{ display: 'flex', flexDirection: 'column', gap: 1, alignItems: 'center' }}>
                                    <span style={{ color: 'var(--c-danger)', fontWeight: 700, fontSize: 12 }}>{fmt(p.returnsQty)}</span>
                                    <span style={{ color: 'var(--c-danger)', fontSize: 10 }}>{fmtV(p.returnsValue)}</span>
                                  </div>
                                ) : <span style={{ color: 'var(--c-border)', fontSize: 11 }}>—</span>}
                              </td>
                              <td style={{ ...TD, textAlign: 'right' }}    onClick={() => openPharma(p.name, groupBy === 'item' ? g.key : null)}>{p.itemCount}</td>
                              <td style={{ ...TD, color: 'var(--c-text-secondary)' }}       onClick={() => openPharma(p.name, groupBy === 'item' ? g.key : null)}>{p.lastOrder ? fmtDate(p.lastOrder) : '—'}</td>
                              <td style={{ ...TD, textAlign: 'center' }}    onClick={() => openPharma(p.name, groupBy === 'item' ? g.key : null)}>
                                <span style={{ background: dc.bg, color: dc.color, borderRadius: 4, padding: '2px 7px', fontWeight: 700, fontSize: 11 }}>{p.daysSinceLast}</span>
                              </td>
                              <td style={{ ...TD, textAlign: 'center' }} onClick={() => toggleRow(rowKey)}>
                                <span style={{ fontSize: 10, color: 'var(--c-text-muted)', cursor: 'pointer' }}>{expanded ? '▲' : '▼'}</span>
                              </td>
                            </tr>
                            {/* Expanded: top items as small chips */}
                            {expanded && (
                              <tr key={`exp-${rowKey}`} style={{ background: 'var(--c-bg)' }}>
                                <td colSpan={11} style={{ padding: '8px 16px', borderBottom: '1px solid var(--c-border)' }}>
                                  <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>
                                    <span style={{ fontSize: 11, color: 'var(--c-text-secondary)', fontWeight: 600 }}>الايتمات:</span>
                                    {p.topItems.map(it => (
                                      <span key={it.name} style={{ background: '#e0e7ff', color: '#3730a3', borderRadius: 4, padding: '2px 8px', fontSize: 11 }}>
                                        {it.name}&nbsp;<b>×{it.qty}</b>
                                      </span>
                                    ))}
                                    {p.topItems.length === 0 && <span style={{ fontSize: 11, color: 'var(--c-text-muted)' }}>—</span>}
                                  </div>
                                </td>
                              </tr>
                            )}
                          </>
                        );
                      })}
                      {/* Group summary row */}
                      {!collapsedGroups.has(g.key) && groupBy !== 'none' && (() => {
                        const totalVal    = g.rows.reduce((s, p) => s + p.totalValue,   0);
                        const totalRetQty = g.rows.reduce((s, p) => s + p.returnsQty,   0);
                        const totalRetVal = g.rows.reduce((s, p) => s + p.returnsValue, 0);
                        return (
                          <tr key={`gs-${g.key}`} style={{ background: '#eef2ff', borderTop: '2px solid #c7d2fe' }}>
                            <td colSpan={5} style={{ padding: '5px 12px', textAlign: 'right', fontSize: 11, fontWeight: 700, color: '#4338ca' }}>الإجمالي</td>
                            <td style={{ ...TD, textAlign: 'right', fontWeight: 800, color: '#047857', fontSize: 12 }}>{fmtV(totalVal)}</td>
                            <td style={{ ...TD, textAlign: 'center', fontWeight: 800, fontSize: 12 }}>
                              {totalRetQty > 0 ? (
                                <span style={{ color: 'var(--c-danger)', fontWeight: 700, fontSize: 12 }}>{fmtV(totalRetVal)}</span>
                              ) : <span style={{ color: 'var(--c-border)', fontSize: 11 }}>—</span>}
                            </td>
                            <td colSpan={4} />
                          </tr>
                        );
                      })()}
                    </>
                  ))}
                  {(() => {
                    const total = grouped.reduce((n, g) => n + (collapsedGroups.has(g.key) ? 0 : g.rows.length), 0);
                    if (total <= pharmaShown) return null;
                    return (
                      <tr><td colSpan={11} style={{ textAlign: 'center', padding: 12, background: 'var(--c-bg)' }}>
                        <span style={{ fontSize: 12, color: 'var(--c-text-secondary)', marginLeft: 10 }}>يُعرض {fmt(pharmaShown)} من {fmt(total)} صيدلية</span>
                        <button onClick={() => setPharmaShown(n => n + 500)} style={{ padding: '5px 14px', border: '1px solid var(--c-accent)', borderRadius: 6, background: '#fff', color: 'var(--c-accent)', cursor: 'pointer', fontSize: 12, fontWeight: 600, marginLeft: 6 }}>عرض {fmt(Math.min(500, total - pharmaShown))} أخرى</button>
                        <button onClick={() => setPharmaShown(total)} style={{ padding: '5px 14px', border: '1px solid var(--c-border)', borderRadius: 6, background: '#fff', color: 'var(--c-text-primary)', cursor: 'pointer', fontSize: 12 }}>عرض الكل</button>
                      </td></tr>
                    );
                  })()}
                  {pharmaView.length === 0 && !pharmaLoading && (
                    <tr><td colSpan={11} style={{ textAlign: 'center', padding: 40, color: 'var(--c-text-muted)', fontSize: 13 }}>{pharmaSearch.trim() ? 'لا توجد صيدلية تطابق البحث.' : 'لا توجد بيانات. ارفع ملفات مبيعات أولاً.'}</td></tr>
                  )}
                  {pharmaView.length > 0 && groupBy === 'item' && grouped.length === 0 && (
                    <tr><td colSpan={11} style={{ textAlign: 'center', padding: 30, color: 'var(--c-text-muted)', fontSize: 13 }}>
                      {itemsLoading ? 'جارٍ تحميل الايتمات…' : 'لا توجد ايتمات لعرضها'}
                    </td></tr>
                  )}
                </tbody>
              </table>
            </div>
          )}
          </>
          )}
        </div>
      )}

      {/* ── Pharmacy Detail ───────────────────────────────── */}
      {tab === 'pharmacies' && selectedPharma && (
        <div>
          <button onClick={closePharma} style={{ ...BACK_BTN, display: 'inline-flex', alignItems: 'center', gap: 5 }}><Icon name="chevronLeft" size={13} /> رجوع</button>
          <div style={{ ...CARD, marginTop: 10 }}>
            <h2 style={{ margin: '0 0 6px', fontSize: isMobile ? 14.5 : 16, fontWeight: 700, color: 'var(--c-text-primary)' }}>{selectedPharma}</h2>
            {detailItem && (
              <div style={{ display: 'flex', alignItems: 'center', gap: 8, margin: '0 0 14px', flexWrap: 'wrap' }}>
                <span style={{ background: '#e0e7ff', color: '#3730a3', borderRadius: 5, padding: '3px 10px', fontSize: 12, fontWeight: 700 }}>
                  {detailItem}
                </span>
                <span style={{ fontSize: 11, color: 'var(--c-text-muted)' }}>الأرقام أدناه لهذا الإيتم وحده</span>
                <button
                  onClick={() => openPharma(selectedPharma, null)}
                  style={{ padding: '3px 10px', border: '1px solid var(--c-border)', borderRadius: 5, background: '#fff', color: 'var(--c-text-secondary)', cursor: 'pointer', fontSize: 11 }}
                >عرض كل ايتمات الصيدلية</button>
              </div>
            )}
            {pharmaDetailLoading ? <Loader /> : pharmaDetail && (
              <>
                <div style={{ display: 'flex', gap: 10, marginBottom: isMobile ? 10 : 16, flexWrap: 'wrap' }}>
                  <KPI label="إجمالي الطلبيات" value={fmt(pharmaDetail.totalOrders)} />
                </div>
                {pharmaDetail.byItem.map(b => {
                  // آخر تاريخ بيع (غير مرتجع) لهذا الايتم
                  const lastSaleOrder = b.orders
                    .filter((o: any) => o.type !== 'return' && o.date)
                    .map((o: any) => o.date)
                    .sort()
                    .at(-1);
                  const itemDays = lastSaleOrder
                    ? Math.floor((Date.now() - new Date(lastSaleOrder).getTime()) / 86400000)
                    : null;
                  const idc = itemDays !== null ? dayColor(itemDays) : null;
                  return (
                  <div key={b.name} style={{ marginBottom: isMobile ? 10 : 16, ...(isMobile ? { border: '1px solid var(--c-border)', borderRadius: 8, overflow: 'hidden' } : {}) }}>
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: isMobile ? 'flex-start' : 'center', flexDirection: isMobile ? 'column' : 'row', gap: isMobile ? 4 : 0, padding: isMobile ? '7px 10px' : '7px 12px', background: 'var(--c-bg)', borderRadius: '6px 6px 0 0', borderBottom: '1px solid var(--c-border)' }}>
                      <span dir="ltr" style={{ fontWeight: 700, fontSize: isMobile ? 12.5 : 13, color: 'var(--c-text-primary)', textAlign: 'right', alignSelf: isMobile ? 'stretch' : undefined, lineHeight: 1.35 }}>{b.name}</span>
                      <div style={{ display: 'flex', gap: isMobile ? 10 : 16, fontSize: isMobile ? 11 : 12, alignItems: 'center', flexWrap: 'wrap' }}>
                        <span style={{ color: 'var(--c-text-primary)' }}>الكمية: <b>{fmt(b.totalQty)}</b></span>
                        {!isMobile && <span style={{ color: '#047857' }}>القيمة: <b>{fmtV(b.totalValue)}</b></span>}
                        {idc !== null && itemDays !== null && (
                          <span style={{ background: idc.bg, color: idc.color, borderRadius: 5, padding: '2px 9px', fontWeight: 700, fontSize: 11, whiteSpace: 'nowrap' }}>
                            ⏱ {itemDays} يوم
                          </span>
                        )}
                      </div>
                    </div>
                    {/* عرض أعمدة ثابت: كل جداول الايتمات تصطف عمودياً مهما اختلف محتواها
                        (مكتب بلا اسم مذخر / ميركاتو باسم مذخر طويل) */}
                    {isMobile ? (
                      // الهاتف: سطران لكل طلبية بدل جدول من 6 أعمدة ضيّقة متداخلة
                      <div>
                        {b.orders.map((o: any, i: number) => {
                          const k = SOURCE_BADGE[o.kind as string] ?? SOURCE_BADGE[o.source as string] ?? SOURCE_BADGE.office;
                          const ret = o.type === 'return';
                          return (
                            <div key={i} style={{ padding: '6px 10px', background: i % 2 === 0 ? '#fff' : 'var(--c-bg)', borderTop: i ? '1px solid var(--c-border-light, #eef2f7)' : undefined, fontSize: 11.5, color: 'var(--c-text-primary)' }}>
                              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', gap: 8 }}>
                                <span style={{ minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                                  <span style={{ color: 'var(--c-text-muted)' }}>{fmtDate(o.date)}</span>
                                  <span style={{ color: 'var(--c-text-muted)', margin: '0 5px' }}>·</span>
                                  <span style={{ fontWeight: 600 }}>{o.rep || '—'}</span>
                                </span>
                                <span style={{ whiteSpace: 'nowrap', flexShrink: 0 }}>
                                  <b style={{ color: ret ? 'var(--c-danger)' : undefined }}>{fmt(o.qty)}</b>
                                </span>
                              </div>
                              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, marginTop: 3 }}>
                                <span style={{ display: 'flex', alignItems: 'center', gap: 6, minWidth: 0 }}>
                                  <span title={k.title} style={{ background: k.bg, color: k.color, borderRadius: 4, padding: '0 6px', fontSize: 10, fontWeight: 700, flexShrink: 0 }}>{k.label}</span>
                                  {o.warehouse && <span style={{ fontSize: 10.5, color: 'var(--c-text-muted)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{o.warehouse}</span>}
                                </span>
                                <span style={{ background: ret ? 'var(--c-danger-bg)' : '#dcfce7', color: ret ? 'var(--c-danger)' : '#15803d', borderRadius: 4, padding: '0 6px', fontSize: 10, fontWeight: 700, flexShrink: 0 }}>
                                  {ret ? 'مرتجع' : 'بيع'}
                                </span>
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    ) : (
                    <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 12, tableLayout: 'fixed' }}>
                      <colgroup>
                        <col style={{ width: '13%' }} />
                        <col style={{ width: '9%' }} />
                        <col style={{ width: '13%' }} />
                        <col style={{ width: '24%' }} />
                        <col style={{ width: '31%' }} />
                        <col style={{ width: '10%' }} />
                      </colgroup>
                      <thead>
                        <tr style={{ background: 'var(--c-bg)' }}>
                          {['التاريخ','الكمية',`القيمة (${currLabel})`,'المندوب','المصدر','النوع'].map(h => <th key={h} style={{ ...TH2, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{h}</th>)}
                        </tr>
                      </thead>
                      <tbody>
                        {b.orders.map((o: any, i: number) => (
                          <tr key={i} style={{ background: i % 2 === 0 ? '#fff' : 'var(--c-bg)' }}>
                            <td style={TD2}>{fmtDate(o.date)}</td>
                            <td style={{ ...TD2, textAlign: 'right' }}>{fmt(o.qty)}</td>
                            <td style={{ ...TD2, textAlign: 'right', color: '#047857' }}>{fmtV(o.value)}</td>
                            <td style={{ ...TD2, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }} title={o.rep || ''}>{o.rep || '—'}</td>
                            <td style={{ ...TD2, overflow: 'hidden' }}>
                              {(() => {
                                // مصدر الطلبية: مكتب / ميركاتو / لكوديشن (يحدده ملفها على الخادم)
                                const k = SOURCE_BADGE[o.kind as string] ?? SOURCE_BADGE[o.source as string] ?? SOURCE_BADGE.office;
                                return (
                                  <span style={{ display: 'flex', alignItems: 'center', gap: 6, whiteSpace: 'nowrap', maxWidth: '100%' }}>
                                    <span title={k.title} style={{ background: k.bg, color: k.color, borderRadius: 4, padding: '1px 7px', fontSize: 10, fontWeight: 700, flexShrink: 0 }}>{k.label}</span>
                                    {o.warehouse && (
                                      <span title={`المذخر: ${o.warehouse}`} style={{ fontSize: 10.5, color: 'var(--c-text-muted)', minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis' }}>
                                        {o.warehouse}
                                      </span>
                                    )}
                                  </span>
                                );
                              })()}
                            </td>
                            <td style={TD2}>
                              <span style={{ background: o.type === 'return' ? 'var(--c-danger-bg)' : '#dcfce7', color: o.type === 'return' ? 'var(--c-danger)' : '#15803d', borderRadius: 4, padding: '1px 7px', fontSize: 10, fontWeight: 700 }}>
                                {o.type === 'return' ? 'مرتجع' : 'بيع'}
                              </span>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                    )}
                  </div>
                  );
                })}
              </>
            )}
          </div>
        </div>
      )}

      {/* ════════ ITEMS TAB ════════ */}
      {tab === 'items' && !selectedItem && (
        <div>
          {noSource ? (
            <div style={{ textAlign: 'center', padding: '60px 20px', color: 'var(--c-text-muted)' }}>
              <div style={{ fontSize: 40, marginBottom: 12, display: 'flex', justifyContent: 'center' }}><Icon name="folder" size={40} /></div>
              <div style={{ fontWeight: 700, fontSize: 15, color: 'var(--c-text-secondary)', marginBottom: 6 }}>لا توجد ملفات محددة</div>
              <div style={{ fontSize: 12 }}>اختر ملفاً أو ارفع ملفاً جديداً لعرض بيانات الايتمات</div>
            </div>
          ) : (
          <>
          <div style={{ display: 'flex', gap: 8, marginBottom: 12, alignItems: 'center', flexWrap: 'wrap' }}>
            <input value={itemSearch} onChange={e => onItemSearch(e.target.value)} placeholder="بحث باسم الايتم..."
              style={{ flex: 1, minWidth: 200, maxWidth: 320, padding: '7px 12px', borderRadius: 6, border: '1px solid var(--c-border)', fontSize: 12, background: '#fff' }} />
            <button
              onClick={() => exportRowsToExcel(
                sortedItems,
                [
                  { header: 'الايتم',         value: i => i.name },
                  { header: 'عدد الصيدليات',  value: i => i.pharmacyCount },
                  { header: 'الكمية',         value: i => i.totalQty },
                  { header: 'القيمة',         value: i => i.totalValue },
                  { header: 'أول طلبية',      value: i => i.firstOrder ? new Date(i.firstOrder).toISOString().slice(0, 10) : '' },
                  { header: 'آخر طلبية',      value: i => i.lastOrder ? new Date(i.lastOrder).toISOString().slice(0, 10) : '' },
                ],
                'الايتمات',
                'تحليل-الايتمات',
              )}
              disabled={sortedItems.length === 0}
              title="تصدير الايتمات المعروضة (بعد البحث والترتيب) إلى إكسل"
              style={{ padding: '7px 14px', border: '1px solid var(--c-success)', borderRadius: 6, background: sortedItems.length === 0 ? 'var(--c-bg)' : 'var(--c-success)', color: sortedItems.length === 0 ? 'var(--c-text-muted)' : '#fff', cursor: sortedItems.length === 0 ? 'not-allowed' : 'pointer', fontSize: 12, fontWeight: 600 }}
            ><Icon name="export" size={13} /> تصدير إكسل</button>
            <button onClick={() => loadItems()} style={{ padding: '7px 14px', border: '1px solid var(--c-border)', borderRadius: 6, background: '#fff', cursor: 'pointer', fontSize: 12, display: 'inline-flex', alignItems: 'center', gap: 4 }}><Icon name="refresh" size={13} /> تحديث</button>
            <span style={{ fontSize: 12, color: 'var(--c-text-secondary)' }}>{items.length} ايتم</span>
          </div>
          {itemsLoading ? <PharmacyNetLoader /> : (
            <div className="m-xscroll" style={{ background: '#fff', border: '1px solid var(--c-border)', borderRadius: 8, overflow: 'hidden' }}>
              <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 12 }}>
                <thead>
                  <tr style={{ background: 'var(--c-accent)', color: '#fff' }}>
                    <th style={TH}>#</th>
                    <th style={{ ...TH, textAlign: 'right', minWidth: 180, cursor: 'pointer', userSelect: 'none' }} onClick={() => handleItemSort('name')}>الايتم{sortArrow('name', itemSortCol, itemSortDir)}</th>
                    <th style={{ ...TH, cursor: 'pointer', userSelect: 'none' }} onClick={() => handleItemSort('qty')}>الكمية{sortArrow('qty', itemSortCol, itemSortDir)}</th>
                    <th style={{ ...TH, cursor: 'pointer', userSelect: 'none' }} onClick={() => handleItemSort('value')}>القيمة ({currLabel}){sortArrow('value', itemSortCol, itemSortDir)}</th>
                    <th style={{ ...TH, cursor: 'pointer', userSelect: 'none' }} onClick={() => handleItemSort('pharmas')}>الصيدليات{sortArrow('pharmas', itemSortCol, itemSortDir)}</th>
                    <th style={{ ...TH, cursor: 'pointer', userSelect: 'none' }} onClick={() => handleItemSort('first')}>أول طلبية{sortArrow('first', itemSortCol, itemSortDir)}</th>
                    <th style={{ ...TH, cursor: 'pointer', userSelect: 'none' }} onClick={() => handleItemSort('last')}>آخر طلبية{sortArrow('last', itemSortCol, itemSortDir)}</th>
                  </tr>
                </thead>
                <tbody>
                  {sortedItems.map((it, i) => (
                    <tr key={it.name} style={{ background: i % 2 === 0 ? '#fff' : 'var(--c-bg)', cursor: 'pointer' }}
                      onClick={() => openItem(it.name)}
                      onMouseOver={e => (e.currentTarget as HTMLElement).style.background = 'var(--c-accent-light)'}
                      onMouseOut={e  => (e.currentTarget as HTMLElement).style.background  = i % 2 === 0 ? '#fff' : 'var(--c-bg)'}
                    >
                      <td style={TD}>{i + 1}</td>
                      <td style={{ ...TD, fontWeight: 600, color: 'var(--c-text-primary)', textAlign: 'right' }}>{it.name}</td>
                      <td style={{ ...TD, textAlign: 'right' }}>{fmt(it.totalQty)}</td>
                      <td style={{ ...TD, textAlign: 'right', color: '#047857' }}>{fmtV(it.totalValue)}</td>
                      <td style={{ ...TD, textAlign: 'center' }}>{it.pharmacyCount}</td>
                      <td style={{ ...TD, color: 'var(--c-text-secondary)' }}>{fmtDate(it.firstOrder)}</td>
                      <td style={{ ...TD, color: 'var(--c-text-secondary)' }}>{fmtDate(it.lastOrder)}</td>
                    </tr>
                  ))}
                  {items.length === 0 && <tr><td colSpan={7} style={{ textAlign: 'center', padding: 40, color: 'var(--c-text-muted)', fontSize: 13 }}>لا توجد بيانات.</td></tr>}
                </tbody>
              </table>
            </div>
          )}
          </>
          )}
        </div>
      )}

      {/* ── Item Detail ───────────────────────────────────── */}
      {tab === 'items' && selectedItem && (
        <div>
          <button onClick={() => { setSelectedItem(null); setItemDetail(null); }} style={{ ...BACK_BTN, display: 'inline-flex', alignItems: 'center', gap: 5 }}><Icon name="chevronLeft" size={13} /> رجوع</button>
          <div className="m-xscroll" style={{ ...CARD, marginTop: 10 }}>
            <h2 style={{ margin: '0 0 14px', fontSize: 16, fontWeight: 700, color: 'var(--c-text-primary)' }}>{selectedItem}</h2>
            {itemDetailLoading ? <Loader /> : itemDetail && (
              <>
                <div style={{ display: 'flex', gap: 10, marginBottom: 16, flexWrap: 'wrap' }}>
                  <KPI label="الصيدليات" value={fmt(itemDetail.pharmacies?.length || 0)} />
                  <KPI label="إجمالي الطلبيات" value={fmt(itemDetail.totalOrders || 0)} />
                </div>
                <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 12 }}>
                  <thead>
                    <tr style={{ background: 'var(--c-bg)' }}>
                      <th style={TH2}>الصيدلية</th>
                      <th style={TH2}>المنطقة</th>
                      <th style={TH2}>الكمية</th>
                      <th style={TH2}>آخر طلبية</th>
                      <th style={{ ...TH2, cursor: 'pointer', userSelect: 'none' }} onClick={handleItemDetailDaysSort} title="ترتيب من الأقدم إلى الأحدث">
                        الأيام{itemDetailDaysSort ? (itemDetailDaysSort === 'asc' ? ' ↑' : ' ↓') : ''}
                      </th>
                    </tr>
                  </thead>
                  <tbody>
                    {sortedItemDetailPharmacies.map((ph: any, i: number) => {
                      const days = Math.floor((Date.now() - new Date(ph.lastOrder).getTime()) / 86400000);
                      const dc = dayColor(days);
                      return (
                        <tr key={ph.name} style={{ background: i % 2 === 0 ? '#fff' : 'var(--c-bg)' }}>
                          <td style={{ ...TD2, fontWeight: 600 }}>{ph.name}</td>
                          <td style={{ ...TD2, color: 'var(--c-text-secondary)' }}>{ph.areaName || '—'}</td>
                          <td style={{ ...TD2, textAlign: 'right' }}>
                            {fmt(ph.saleQty ?? ph.totalQty)}
                            {(ph.returnQty ?? 0) > 0 && (
                              <> / <span style={{ color: 'var(--c-danger)', fontWeight: 700 }}>{fmt(ph.returnQty)}</span></>
                            )}
                          </td>
                          <td style={{ ...TD2, color: 'var(--c-text-secondary)' }}>{fmtDate(ph.lastOrder)}</td>
                          <td style={{ ...TD2, textAlign: 'center' }}>
                            <span style={{ background: dc.bg, color: dc.color, borderRadius: 4, padding: '2px 7px', fontWeight: 700, fontSize: 11 }}>{days}</span>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </>
            )}
          </div>
        </div>
      )}

      {/* ════════ ALERTS TAB ════════ */}
      {tab === 'alerts' && (
        <div>
          {noSource ? (
            <div style={{ textAlign: 'center', padding: '60px 20px', color: 'var(--c-text-muted)' }}>
              <div style={{ fontSize: 40, marginBottom: 12, display: 'flex', justifyContent: 'center' }}><Icon name="folder" size={40} /></div>
              <div style={{ fontWeight: 700, fontSize: 15, color: 'var(--c-text-secondary)', marginBottom: 6 }}>لا توجد ملفات محددة</div>
              <div style={{ fontSize: 12 }}>اختر ملفاً أو ارفع ملفاً جديداً لعرض التنبيهات</div>
            </div>
          ) : (
          <>
          {/* Alert controls */}
          <div style={{ ...CARD, display: 'flex', gap: 10, flexWrap: 'wrap', alignItems: 'center', marginBottom: 12 }}>
            <span style={{ fontSize: 12, fontWeight: 600, color: 'var(--c-text-primary)' }}>حد التنبيه:</span>
            {[14, 30, 60, 90].map(d => (
              <button key={d} onClick={() => setAlertDays(d)} style={{
                padding: '4px 12px', borderRadius: 6, border: 'none', cursor: 'pointer', fontSize: 12,
                background: alertDays === d ? 'var(--c-accent)' : 'var(--c-bg)',
                color: alertDays === d ? '#fff' : 'var(--c-text-primary)', fontWeight: alertDays === d ? 700 : 500,
              }}>{d} يوم</button>
            ))}
            <input type="number" value={alertDays} min={1} max={365} onChange={e => setAlertDays(Number(e.target.value))}
              style={{ width: 64, padding: '4px 8px', borderRadius: 6, border: '1px solid var(--c-border)', fontSize: 12, textAlign: 'center' }} />
            {alertPicks.length > 0 && (
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4, alignItems: 'center', marginRight: 'auto', maxWidth: 520 }}>
                {alertPicks.map(p => (
                  <span key={p.kind + p.value} style={{ display: 'inline-flex', alignItems: 'center', gap: 4, fontSize: 11, padding: '2px 4px 2px 8px', borderRadius: 12,
                    background: p.kind === 'item' ? 'var(--c-accent-light)' : p.kind === 'pharma' ? 'var(--c-success-bg)' : 'var(--c-bg)',
                    color: p.kind === 'item' ? 'var(--c-accent)' : p.kind === 'pharma' ? 'var(--c-success)' : 'var(--c-text-secondary)', fontWeight: 600 }}>
                    {p.value}
                    <button onClick={() => setAlertPicks(ps => ps.filter(x => !(x.kind === p.kind && x.value === p.value)))} title="إزالة"
                      style={{ border: 'none', background: 'transparent', cursor: 'pointer', color: 'inherit', padding: 1, display: 'inline-flex' }}>
                      <Icon name="close" size={10} />
                    </button>
                  </span>
                ))}
                {alertPicks.length > 1 && (
                  <button onClick={() => setAlertPicks([])} style={{ fontSize: 10, border: 'none', background: 'transparent', color: 'var(--c-danger)', cursor: 'pointer' }}>مسح الكل</button>
                )}
              </div>
            )}
            <div style={{ position: 'relative', marginRight: alertPicks.length ? 0 : 'auto' }}>
              <input
                value={alertSearch}
                onChange={e => { setAlertSearch(e.target.value); setAlertSuggestOpen(true); }}
                onFocus={() => setAlertSuggestOpen(true)}
                onBlur={() => setTimeout(() => setAlertSuggestOpen(false), 150)}
                onKeyDown={e => {
                  if (e.key === 'Escape') setAlertSuggestOpen(false);
                  if (e.key === 'Enter' && alertSuggestions[0]) pickAlertSuggestion(alertSuggestions[0]);
                  if (e.key === 'Backspace' && !alertSearch && alertPicks.length) setAlertPicks(ps => ps.slice(0, -1));
                }}
                placeholder={alertPicks.length ? 'أضف ايتم/صيدلية/منطقة أخرى…' : 'بحث: ايتم، صيدلية، منطقة...'}
                style={{ padding: '4px 10px', paddingLeft: alertSearch ? 24 : 10, borderRadius: 6, border: `1px solid ${alertPicks.length ? 'var(--c-accent)' : 'var(--c-border)'}`, fontSize: 12, width: 220, maxWidth: '100%', boxSizing: 'border-box' }}
              />
              {alertSearch && (
                <button onMouseDown={e => e.preventDefault()} onClick={() => { setAlertSearch(''); }} title="مسح"
                  style={{ position: 'absolute', left: 4, top: '50%', transform: 'translateY(-50%)', border: 'none', background: 'transparent', cursor: 'pointer', color: 'var(--c-text-muted)', padding: 2, display: 'inline-flex' }}>
                  <Icon name="close" size={11} />
                </button>
              )}
              {alertSuggestOpen && alertSuggestions.length > 0 && (
                <div style={{ position: 'absolute', top: '100%', right: 0, marginTop: 4, zIndex: 50, background: '#fff', border: '1px solid var(--c-border)', borderRadius: 8, boxShadow: '0 6px 20px rgba(0,0,0,.12)', minWidth: 280, maxWidth: 'min(420px, 90vw)', maxHeight: 320, overflowY: 'auto', padding: 4 }}>
                  {alertSuggestions.map(sg => (
                    <div key={sg.kind + sg.value}
                      onMouseDown={e => e.preventDefault()}
                      onClick={() => pickAlertSuggestion(sg)}
                      onMouseEnter={e => (e.currentTarget.style.background = 'var(--c-bg)')}
                      onMouseLeave={e => (e.currentTarget.style.background = 'transparent')}
                      style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '6px 8px', borderRadius: 6, cursor: 'pointer', fontSize: 12 }}
                    >
                      <span style={{ fontSize: 10, fontWeight: 700, borderRadius: 4, padding: '1px 6px', whiteSpace: 'nowrap',
                        background: (sg as any).warehouse ? 'var(--c-warning-bg)' : sg.kind === 'item' ? 'var(--c-accent-light)' : sg.kind === 'pharma' ? 'var(--c-success-bg)' : 'var(--c-bg)',
                        color: (sg as any).warehouse ? 'var(--c-warning)' : sg.kind === 'item' ? 'var(--c-accent)' : sg.kind === 'pharma' ? 'var(--c-success)' : 'var(--c-text-secondary)' }}>
                        {(sg as any).warehouse ? 'مذخر' : sg.kind === 'item' ? 'ايتم' : sg.kind === 'pharma' ? 'صيدلية' : 'منطقة'}
                      </span>
                      <span style={{ flex: 1, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', color: 'var(--c-text-primary)' }}>{sg.value}</span>
                      <span style={{ fontSize: 11, color: 'var(--c-text-muted)' }}>{fmt(sg.count)}</span>
                    </div>
                  ))}
                </div>
              )}
            </div>
            <button
              onClick={() => exportRowsToExcel(
                sortedAlerts,
                [
                  { header: 'الصيدلية',        value: a => a.pharmaName },
                  { header: 'المنطقة',         value: a => a.areaName || '' },
                  { header: 'الايتم',          value: a => a.itemName },
                  { header: 'الكمية السابقة',  value: a => a.totalQty },
                  { header: 'عدد الطلبيات',    value: a => a.orderCount },
                  { header: 'آخر طلبية',       value: a => a.lastOrder ? new Date(a.lastOrder).toISOString().slice(0, 10) : '' },
                  { header: 'الأيام منذ آخر طلبية', value: a => a.daysSinceLast },
                  { header: 'مصدر آخر طلبية', value: a => a.lastKind === 'condition' ? 'لكوديشن' : a.lastKind === 'mercato' ? 'مذخر (ميركاتو)' : 'مكتب' },
                ],
                'التنبيهات',
                `تنبيهات-تجاوزت-${alertDays}-يوم`,
              )}
              disabled={sortedAlerts.length === 0}
              title="تصدير التنبيهات المعروضة (بعد البحث والترتيب) إلى ملف إكسل"
              style={{ padding: '5px 12px', border: '1px solid var(--c-success)', borderRadius: 6, background: sortedAlerts.length === 0 ? 'var(--c-bg)' : 'var(--c-success)', color: sortedAlerts.length === 0 ? 'var(--c-text-muted)' : '#fff', cursor: sortedAlerts.length === 0 ? 'not-allowed' : 'pointer', fontSize: 12, fontWeight: 600 }}
            ><Icon name="export" size={13} /> تصدير إكسل</button>
            <button onClick={loadAlerts} style={{ padding: '5px 12px', border: '1px solid var(--c-border)', borderRadius: 6, background: '#fff', cursor: 'pointer', fontSize: 12, display: 'inline-flex', alignItems: 'center' }}><Icon name="refresh" size={13} /></button>
            <button
              onClick={() => { setShowAlertSettings(v => !v); if (!alertSettings) loadAlertSettings(); }}
              title="إعدادات التنبيهات التلقائية"
              style={{ padding: '5px 12px', border: '1px solid var(--c-accent)', borderRadius: 6, background: showAlertSettings ? 'var(--c-accent)' : '#fff', color: showAlertSettings ? '#fff' : 'var(--c-accent)', cursor: 'pointer', fontSize: 12, fontWeight: 600, display: 'inline-flex', alignItems: 'center', gap: 4 }}
            ><Icon name="settings" size={13} /> تلقائي{alertSettings?.enabled ? <Icon name="check" size={12} /> : ''}</button>
            <span style={{ fontSize: 11, color: 'var(--c-text-muted)', display: 'inline-flex', alignItems: 'center', gap: 8 }}>
              <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}><span style={{ width: 8, height: 8, borderRadius: '50%', background: 'var(--c-accent)' }} />مكتب</span>
              <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}><span style={{ width: 8, height: 8, borderRadius: '50%', background: 'var(--c-danger)' }} />مذخر / لكوديشن</span>
              <span>{filteredAlerts.length} تنبيه</span>
            </span>
          </div>

          {/* ── إعدادات التنبيهات التلقائية ── */}
          {showAlertSettings && alertSettings && (
            <div style={{ ...CARD, marginBottom: 12, border: '1px solid var(--c-accent)', background: 'var(--c-accent-light)' }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 10 }}>
                <strong style={{ fontSize: 13, color: 'var(--c-accent)', display: 'inline-flex', alignItems: 'center', gap: 5 }}><Icon name="settings" size={14} /> التنبيهات التلقائية</strong>
                <span style={{ fontSize: 11, color: 'var(--c-text-secondary)' }}>يفحص النظام دورياً ويُشعر المعنيين داخل التطبيق</span>
                <button onClick={() => setShowAlertSettings(false)} style={{ marginRight: 'auto', background: 'none', border: 'none', cursor: 'pointer', fontSize: 13, color: 'var(--c-text-secondary)', display: 'inline-flex', alignItems: 'center' }}><Icon name="close" size={13} /></button>
              </div>

              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 14, alignItems: 'center', fontSize: 12 }}>
                <label style={{ display: 'flex', alignItems: 'center', gap: 6, cursor: 'pointer', fontWeight: 700, color: 'var(--c-text-primary)' }}>
                  <input type="checkbox" checked={alertSettings.enabled}
                    onChange={e => setAlertSettings({ ...alertSettings, enabled: e.target.checked })} />
                  تفعيل
                </label>

                <label style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                  التكرار:
                  <select value={alertSettings.frequency}
                    onChange={e => setAlertSettings({ ...alertSettings, frequency: e.target.value })}
                    style={{ padding: '3px 8px', borderRadius: 6, border: '1px solid var(--c-text-muted)', fontSize: 12 }}>
                    <option value="daily">يومياً</option>
                    <option value="weekly">أسبوعياً</option>
                  </select>
                </label>

                {alertSettings.frequency === 'weekly' && (
                  <label style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                    اليوم:
                    <select value={alertSettings.weekday}
                      onChange={e => setAlertSettings({ ...alertSettings, weekday: Number(e.target.value) })}
                      style={{ padding: '3px 8px', borderRadius: 6, border: '1px solid var(--c-text-muted)', fontSize: 12 }}>
                      {['الأحد','الاثنين','الثلاثاء','الأربعاء','الخميس','الجمعة','السبت'].map((d, i) => (
                        <option key={i} value={i}>{d}</option>
                      ))}
                    </select>
                  </label>
                )}

                <label style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                  الساعة (بغداد):
                  <input type="number" min={0} max={23} value={alertSettings.hour}
                    onChange={e => setAlertSettings({ ...alertSettings, hour: Number(e.target.value) })}
                    style={{ width: 56, padding: '3px 6px', borderRadius: 6, border: '1px solid var(--c-text-muted)', fontSize: 12, textAlign: 'center' }} />
                </label>

                <label style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                  يُعتبر متأخراً بعد:
                  <input type="number" min={1} max={365} value={alertSettings.thresholdDays}
                    onChange={e => setAlertSettings({ ...alertSettings, thresholdDays: Number(e.target.value) })}
                    style={{ width: 60, padding: '3px 6px', borderRadius: 6, border: '1px solid var(--c-text-muted)', fontSize: 12, textAlign: 'center' }} /> يوم
                </label>

                <label style={{ display: 'flex', alignItems: 'center', gap: 6 }} title="لا يُعاد التنبيه على نفس الصيدلية/الايتم قبل مرور هذه المدة">
                  لا يتكرر قبل:
                  <input type="number" min={1} max={180} value={alertSettings.cooldownDays}
                    onChange={e => setAlertSettings({ ...alertSettings, cooldownDays: Number(e.target.value) })}
                    style={{ width: 60, padding: '3px 6px', borderRadius: 6, border: '1px solid var(--c-text-muted)', fontSize: 12, textAlign: 'center' }} /> يوم
                </label>

                <label style={{ display: 'flex', alignItems: 'center', gap: 6, cursor: 'pointer' }} title="كل مندوب يستلم صيدليات مناطقه فقط">
                  <input type="checkbox" checked={alertSettings.notifyReps}
                    onChange={e => setAlertSettings({ ...alertSettings, notifyReps: e.target.checked })} />
                  إشعار المندوبين (حسب المنطقة)
                </label>

                <label style={{ display: 'flex', alignItems: 'center', gap: 6, cursor: 'pointer' }}>
                  <input type="checkbox" checked={alertSettings.notifyManager}
                    onChange={e => setAlertSettings({ ...alertSettings, notifyManager: e.target.checked })} />
                  ملخّص لي
                </label>

                <div style={{ display: 'flex', gap: 8, marginRight: 'auto' }}>
                  <button onClick={saveAlertSettings} disabled={alertSaving}
                    style={{ padding: '5px 14px', border: 'none', borderRadius: 6, background: 'var(--c-accent)', color: '#fff', cursor: 'pointer', fontSize: 12, fontWeight: 700, opacity: alertSaving ? 0.6 : 1 }}>
                    {alertSaving ? '...' : '💾 حفظ'}
                  </button>
                  <button onClick={runAlertsNow} disabled={alertSaving}
                    title="إرسال فوري للتجربة — يحترم فترة عدم التكرار"
                    style={{ padding: '5px 14px', border: '1px solid var(--c-accent)', borderRadius: 6, background: '#fff', color: 'var(--c-accent)', cursor: 'pointer', fontSize: 12, fontWeight: 600, opacity: alertSaving ? 0.6 : 1 }}>
                    ▶️ إرسال الآن
                  </button>
                </div>
              </div>

              {alertSettings.lastRunAt && (
                <div style={{ fontSize: 11, color: 'var(--c-text-secondary)', marginTop: 8 }}>
                  آخر إرسال: {new Date(alertSettings.lastRunAt).toLocaleString('ar-IQ')}
                </div>
              )}
            </div>
          )}

          {alertsLoading ? <PharmacyNetLoader /> : (
            <div className="m-xscroll" style={{ background: '#fff', border: '1px solid var(--c-border)', borderRadius: 8, overflow: 'hidden' }}>
              <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 12 }}>
                <thead>
                  <tr style={{ background: 'var(--c-accent)', color: '#fff' }}>
                    <th style={{ ...TH, textAlign: 'right', minWidth: 160, cursor: 'pointer', userSelect: 'none' }} onClick={() => handleAlertSort('pharma')}>الصيدلية{sortArrow('pharma', alertSortCol, alertSortDir)}</th>
                    <th style={{ ...TH, cursor: 'pointer', userSelect: 'none' }} onClick={() => handleAlertSort('item')}>الايتم{sortArrow('item', alertSortCol, alertSortDir)}</th>
                    <th style={{ ...TH, cursor: 'pointer', userSelect: 'none' }} onClick={() => handleAlertSort('area')}>المنطقة{sortArrow('area', alertSortCol, alertSortDir)}</th>
                    <th style={{ ...TH, cursor: 'pointer', userSelect: 'none' }} onClick={() => handleAlertSort('qty')}>الكمية السابقة{sortArrow('qty', alertSortCol, alertSortDir)}</th>
                    <th style={{ ...TH, cursor: 'pointer', userSelect: 'none' }} onClick={() => handleAlertSort('orders')}>الطلبيات{sortArrow('orders', alertSortCol, alertSortDir)}</th>
                    <th style={{ ...TH, cursor: 'pointer', userSelect: 'none' }} onClick={() => handleAlertSort('last')}>آخر طلبية{sortArrow('last', alertSortCol, alertSortDir)}</th>
                    <th style={{ ...TH, cursor: 'pointer', userSelect: 'none' }} onClick={() => handleAlertSort('days')}>الأيام{sortArrow('days', alertSortCol, alertSortDir)}</th>
                  </tr>
                </thead>
                <tbody>
                  {sortedAlerts.slice(0, alertsShown).map((a, i) => {
                    const dc = dayColor(a.daysSinceLast);
                    return (
                      <tr key={i} style={{ background: i % 2 === 0 ? '#fff' : 'var(--c-bg)' }}>
                        <td style={{ ...TD, fontWeight: 600, color: 'var(--c-text-primary)', textAlign: 'right' }}>
                          {/* نقطة مصدر آخر طلبية: زرقاء = مكتب، حمراء = مذخر (ميركاتو) / لكوديشن */}
                          <span
                            title={a.lastKind === 'office' || !a.lastKind ? 'آخر طلبية: مكتب' : a.lastKind === 'condition' ? 'آخر طلبية: لكوديشن' : 'آخر طلبية: مذخر (ميركاتو)'}
                            style={{ display: 'inline-block', width: 8, height: 8, borderRadius: '50%', marginLeft: 7, verticalAlign: 'middle',
                              background: a.lastKind === 'office' || !a.lastKind ? 'var(--c-accent)' : 'var(--c-danger)' }}
                          />
                          {a.pharmaName}
                        </td>
                        <td style={TD}>{a.itemName}</td>
                        <td style={{ ...TD, color: 'var(--c-text-secondary)' }}>{a.areaName || '—'}</td>
                        <td style={{ ...TD, textAlign: 'center' }}>{fmt(a.totalQty)}</td>
                        <td style={{ ...TD, textAlign: 'center' }}>{a.orderCount}</td>
                        <td style={{ ...TD, color: 'var(--c-text-secondary)' }}>{fmtDate(a.lastOrder)}</td>
                        <td style={{ ...TD, textAlign: 'center' }}>
                          <span style={{ background: dc.bg, color: dc.color, borderRadius: 4, padding: '2px 7px', fontWeight: 700 }}>{a.daysSinceLast}</span>
                        </td>
                      </tr>
                    );
                  })}
                  {sortedAlerts.length > alertsShown && (
                    <tr><td colSpan={7} style={{ textAlign: 'center', padding: '14px 16px', background: 'var(--c-bg)', borderTop: '1px solid var(--c-border)' }}>
                      <span style={{ fontSize: 12, color: 'var(--c-text-secondary)', marginLeft: 10 }}>
                        يُعرض {fmt(alertsShown)} من {fmt(sortedAlerts.length)} تنبيه
                      </span>
                      <button
                        onClick={() => setAlertsShown(n => n + ALERTS_PAGE)}
                        style={{ padding: '5px 14px', border: '1px solid var(--c-accent)', borderRadius: 6, background: '#fff', color: 'var(--c-accent)', cursor: 'pointer', fontSize: 12, fontWeight: 600 }}
                      >عرض {fmt(Math.min(ALERTS_PAGE, sortedAlerts.length - alertsShown))} أخرى</button>
                      <span style={{ fontSize: 11, color: 'var(--c-text-muted)', marginRight: 10 }}>
                        (البحث والترتيب والتصدير تعمل على الكل)
                      </span>
                    </td></tr>
                  )}
                  {sortedAlerts.length === 0 && (
                    <tr><td colSpan={7} style={{ textAlign: 'center', padding: 40, color: 'var(--c-text-muted)', fontSize: 13 }}>
                      {alertSearch ? 'لا يوجد تنبيه يطابق البحث.' : (
                        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>لا توجد صيدلية متأخرة عن {alertDays} يوم. <Icon name="checkCircle" size={13} /></span>
                      )}
                    </td></tr>
                  )}
                </tbody>
              </table>
            </div>
          )}
          </>
          )}
        </div>
      )}

    </div>
  );
}

// ── Small reusable components ─────────────────────────────────
function KPI({ label, value }: { label: string; value: string }) {
  return (
    <div style={{ background: 'var(--c-bg)', border: '1px solid var(--c-border)', borderRadius: 6, padding: '8px 14px' }}>
      <div style={{ fontSize: 10, color: 'var(--c-text-secondary)' }}>{label}</div>
      <div style={{ fontSize: 16, fontWeight: 700, color: 'var(--c-text-primary)' }}>{value}</div>
    </div>
  );
}
function Loader() {
  return (
    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', height: 100, color: 'var(--c-text-muted)', gap: 8 }}>
      <div style={{ width: 20, height: 20, borderRadius: '50%', border: '2.5px solid #dde3ef', borderTopColor: 'var(--c-accent)', animation: 'spin .7s linear infinite' }} />
      <style>{`@keyframes spin { to { transform: rotate(360deg); } }`}</style>
      <span style={{ fontSize: 13 }}>جاري التحميل...</span>
    </div>
  );
}

// ── Style constants ───────────────────────────────────────────
const CARD: React.CSSProperties = {
  background: '#fff', border: '1px solid var(--c-border)', borderRadius: 8,
  padding: '12px 16px', marginBottom: 14, boxShadow: '0 1px 3px rgba(0,0,0,.04)',
};
const TH: React.CSSProperties = {
  padding: '9px 12px', textAlign: 'right', fontWeight: 600, fontSize: 12,
  whiteSpace: 'nowrap', borderLeft: '1px solid rgba(255,255,255,.15)',
};
const TD: React.CSSProperties = {
  padding: '7px 12px', borderBottom: '1px solid var(--c-bg)', fontSize: 12, color: 'var(--c-text-primary)',
};
const TH2: React.CSSProperties = {
  padding: '7px 12px', textAlign: 'right', fontWeight: 600, fontSize: 12, color: 'var(--c-text-primary)',
  borderBottom: '1.5px solid var(--c-border)', whiteSpace: 'nowrap',
};
const TD2: React.CSSProperties = {
  padding: '6px 12px', borderBottom: '1px solid var(--c-bg)', fontSize: 12, color: 'var(--c-text-primary)',
};
const BACK_BTN: React.CSSProperties = {
  padding: '6px 14px', border: '1px solid var(--c-border)', borderRadius: 6,
  background: '#fff', cursor: 'pointer', fontSize: 12, color: 'var(--c-text-primary)',
};
function PILL_BTN(bg: string, color: string): React.CSSProperties {
  return { padding: '3px 10px', borderRadius: 6, border: 'none', background: bg, color, fontWeight: 600, fontSize: 11, cursor: 'pointer' };
}
