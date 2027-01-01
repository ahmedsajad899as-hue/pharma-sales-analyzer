import { useState, useRef, useCallback, useEffect } from 'react';
import { useBackHandler } from '../hooks/useBackHandler';
import { useIsMobile } from '../hooks/useIsMobile';
import FileRowsEditor from '../components/FileRowsEditor';
import AnalysisRenderer from '../components/AnalysisRenderer';
import ReportAiButton from '../components/ReportAiButton';
import ManualSalesModal, { type PendingOrderDetail } from '../components/ManualSalesModal';
import ViberImportPanel from '../components/rep-orders/ViberImportPanel';
import WarehouseGapImportModal from '../components/WarehouseGapImportModal';
import RepNameMatchModal from '../components/RepNameMatchModal';
import { readDeferred, markDeferred, reviewQueue } from '../lib/deferredOrders';
import { AreaLinkBanner, checkNewAreas } from '../components/AreaLinkPrompt';
import CumulativeAuditModal from '../components/CumulativeAuditModal';
import ConditionFileModal from '../components/ConditionFileModal';
import { DuplicateReviewCard } from '../components/DuplicateReviewModal';
import SmartUploadModal, { type SmartUploadResult } from '../components/SmartUploadModal';
import SalesFolderPanel from '../components/SalesFolderPanel';
import OrderManagerVisibility from '../components/OrderManagerVisibility';
import { useAuth } from '../context/AuthContext';
import { useLanguage } from '../context/LanguageContext';
import { Icon } from '../config/icons';
import BatchMonthGroups, { type BatchItem } from '../components/BatchMonthGroups';

interface UploadedFile {
  id: number;
  originalName: string;
  rowCount: number;
  uploadedAt: string;
  fileType?: string;
  /** 'mercato' = ملف تطبيق ميركاتو (طلبيات عبر المذاخر، المندوب فيه علمي) */
  sourceSystem?: string | null;
  /** ملف تراكمي: تنصهر فيه رفعات كل الأشهر بدل ملف لكل شهر */
  isCumulative?: boolean;
  /** مفتاح مجموعة الدمج — لاحقة '|condition' = «ملف الكوديشن» */
  mergeGroup?: string | null;
  currencyMode?: string;
  exchangeRate?: number;
  detectedCurrency?: string;
  userId?: number | null;
  sharedWithRepId?: number | null;
  sharedWithRep?: { id: number; name: string } | null;
  // Multi-user sharing via junction table
  fileShares?: Array<{ userId: number; user: { id: number; displayName?: string; username: string } }>;
  _count?: { sales: number; columnFilters?: number; mergeBatches?: number };
}

interface Props {
  activeFileIds: number[];
  onFileActivated: (id: number | null) => void;
  onSwitchToItems?: () => void;
}

const API = '';

/** «ملف الكوديشن»: طلبيات البوت + إكسل الكوديشن، مصدره ميركاتو ويُعرض ملتصقاً به. */
const isConditionFile = (f: UploadedFile) => !!f.mergeGroup?.endsWith('|condition');
/** ملف ميركاتو التراكمي الذي يرتبط به ملف الكوديشن (نفس المالك والعملة). */
const isMercatoSiblingOf = (m: UploadedFile, c: UploadedFile) =>
  m.id !== c.id && m.sourceSystem === 'mercato' && !!m.isCumulative && !isConditionFile(m)
  && m.userId === c.userId && (m.detectedCurrency || 'IQD') === (c.detectedCurrency || 'IQD');

/** حجم الدفعة في الزر الصغير بجانب «مراجعة الكل». */
const REVIEW_CHUNK = 10;

export default function UploadPage({ activeFileIds, onFileActivated, onSwitchToItems }: Props) {
  const { token, hasFeature, user } = useAuth();
  const { t } = useLanguage();
  const [dragging, setDragging]   = useState(false);
  const [uploading, setUploading] = useState(false);
  const [progress, setProgress]   = useState(0);
  const [error, setError]         = useState('');
  const [errorDetail, setErrorDetail] = useState('');
  const [fileType, setFileType]   = useState<'sales' | 'returns' | 'auto'>('sales');

  // Pre-upload currency picker
  const [pendingFile, setPendingFile] = useState<File | null>(null);
  const [preCurrency, setPreCurrency] = useState<'IQD' | 'USD'>('IQD');
  // ── الملف التراكمي ─────────────────────────────────────────────────────────
  // الدمج هو الافتراضي: رفعة شهر 10 تنصهر داخل نفس الملف الذي يحمل شهر 9، وما
  // سبق إدخاله يُسقط بلا تكرار. standalone لرفعة يريدها المستخدم معزولة.
  const [standalone, setStandalone] = useState(false);
  // «رفع ذكي» (SmartUploadModal): null = مغلق، [] = مفتوح بلا ملفات بعد. مسار إضافي —
  // الأزرار الثلاثة ونافذة العملة أدناه باقية كما هي.
  const [smartFiles, setSmartFiles] = useState<File[] | null>(null);
  const smartOpenRef = useRef(false);
  smartOpenRef.current = smartFiles !== null;
  type MergeBatch = { id: number; originalName: string; uploadedAt: string; uploadedBy: string | null; rowsAdded: number; rowsSkipped: number; monthsLabel: string | null; storedFilename: string | null; isActive: boolean; ownedRows: number; firstDate: string | null; lastDate: string | null; items?: BatchItem[] };
  type BatchSummary = { total: number; active: number; firstDate: string | null; lastDate: string | null };
  const [batchSummary, setBatchSummary] = useState<BatchSummary | null>(null);
  const [togglingBatch, setTogglingBatch] = useState<number | null>(null);
  const [expandedBatchesId, setExpandedBatchesId] = useState<number | null>(null);
  const [batches, setBatches] = useState<MergeBatch[]>([]);
  const [batchesLoading, setBatchesLoading] = useState(false);
  const [deletingBatch, setDeletingBatch] = useState<number | null>(null);
  const [auditFile, setAuditFile] = useState<{ id: number; canFix: boolean } | null>(null);
  const [conditionView, setConditionView] = useState<UploadedFile | null>(null);
  type MergeGroup = { group: string; label: string; sourceSystem: string | null; detectedCurrency: string; targetFileId: number | null; totalRows: number; files: Array<{ id: number; originalName: string; rowCount: number; uploadedAt: string; isCumulative: boolean }> };
  const [mergeGroups, setMergeGroups] = useState<MergeGroup[] | null>(null);
  const [mergeLoading, setMergeLoading] = useState(false);
  const [mergingGroup, setMergingGroup] = useState<string | null>(null);
  const [mergeDoneMsg, setMergeDoneMsg] = useState('');
  const [mergeInfo, setMergeInfo] = useState<{ added: number; skipped: number; monthsLabel: string; fileName: string; totalRows: number; superseded?: { count?: number; skipped?: boolean } | null } | null>(null);
  const [uploadResult, setUploadResult] = useState<{
    salesCount?: number;
    returnsCount?: number;
    normalizations?: Array<{ from: string; to: string; source: string; entityType: string }>;
    unknownItems?: string[];
    unclearCompanyItems?: string[];
  } | null>(null);
  const [showNorm, setShowNorm] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);

  // Files list
  const [files, setFiles]             = useState<UploadedFile[]>([]);
  const [filesLoading, setFilesLoading] = useState(false);

  // Analysis
  const [analyzeFile, setAnalyzeFile] = useState<UploadedFile | null>(null);
  const [analysisText, setAnalysisText] = useState('');
  const [analyzing, setAnalyzing]     = useState(false);

  // الهاتف: بطاقات طلبيات وملفات مختصرة. الحاسوب لا يتغيّر.
  const isMobile = useIsMobile();

  // Manual / invoice-image sales entry
  const [showManualModal, setShowManualModal] = useState(false);
  // مساعدو مراجعة الطلبيات (2026-12-01): من جعله غيره «مساعداً» يرى طابوره ولو بلا الميزة.
  type HelpInfo = { helperIds: number[]; candidates: { id: number; name: string; role: string }[]; helpingFor: { id: number; name: string }[] };
  const [helpInfo, setHelpInfo] = useState<HelpInfo | null>(null);
  const [helpersOpen, setHelpersOpen] = useState(false);
  const [helpersDraft, setHelpersDraft] = useState<Set<number>>(new Set());
  const ownOrdersFeature = hasFeature('bot_orders_review');
  const ordersFeature = ownOrdersFeature || (helpInfo?.helpingFor.length ?? 0) > 0;
  // مرجع للعدّ كي يقرأه مؤقّت الاستقصاء بلا أن يُعاد بناؤه عند كل تغيّر بالقائمة.
  const pendingOrdersCountRef = useRef(0);
  // مبيعات مذاخر ناقصة من ميركاتو (نموذج إكسل مخصّص لمدير الشركة/قائد الفريق)
  const [showWarehouseGapModal, setShowWarehouseGapModal] = useState(false);
  const [warehouseGapMsg, setWarehouseGapMsg] = useState('');
  // مطابقة أسماء المندوبين لملف ميركاتو — يحمل معرّفات الملفات المراد فحصها
  const [repNameFileIds, setRepNameFileIds] = useState<number[] | null>(null);
  const [manualMsg, setManualMsg]             = useState('');
  // طلبيات وصلت عبر بوت (تلكرام/فايبر) واستُخرجت بالخادم — معلَّقة بانتظار مراجعة
  // هنا. null/[] = لا يوجد. التفصيل يُجلب عند الضغط على «مراجعة» فقط.
  const [pendingOrders, setPendingOrders]     = useState<any[]>([]);
  // الطلبيات المفتوحة للمراجعة — واحدة («مراجعة») أو كلها في جدول واحد («مراجعة الكل»).
  const [orderDetails, setOrderDetails]       = useState<PendingOrderDetail[]>([]);
  // مراجعة طلبيات البوت ببطاقات لوحة الفايبر (طلب صاحب المشروع 2026-11-18)؛ «الجدول» يفتح المودال القديم
  const [botPanel, setBotPanel]               = useState(false);
  // رقم الطلبية قيد الجلب، أو -1 = جلب الكل.
  const [loadingOrder, setLoadingOrder]       = useState<number | null>(null);

  // Use a ref so loadFiles doesn't re-run when activeFileIds changes (avoids re-fetch on toggle)
  const activeFileIdsRef = useRef<number[]>(activeFileIds);
  activeFileIdsRef.current = activeFileIds;
  const onFileActivatedRef = useRef(onFileActivated);
  onFileActivatedRef.current = onFileActivated;

  const loadFiles = useCallback(async () => {
    setFilesLoading(true);
    try {
      const res  = await fetch(`${API}/api/files`, { headers: { Authorization: `Bearer ${token}` } });
      const json = await res.json();
      const fetched: UploadedFile[] = Array.isArray(json.data) ? json.data : [];
      setFiles(fetched);
      // No auto-activation — the user must activate a file manually
    } catch { /* ignore */ }
    finally { setFilesLoading(false); }
    checkNewAreas(); // كل حفظ مبيعات ينتهي هنا
  }, [token]); // removed activeFileIds & onFileActivated — refs keep them up-to-date without re-triggering

  useEffect(() => { loadFiles(); }, [loadFiles]);

  // «مجلد المبيعات» (lib/salesFolder.ts) رفع ملفاً أو حُفظت مراجعته ← حدّث القائمة.
  useEffect(() => {
    const h = () => { loadFiles(); };
    window.addEventListener('sales-files-changed', h);
    return () => window.removeEventListener('sales-files-changed', h);
  }, [loadFiles]);

  // ── طلبيات البوت المعلَّقة ───────────────────────────────────────────────
  const loadPendingOrders = useCallback(async () => {
    if (!ordersFeature || !token) return;
    try {
      const res = await fetch(`${API}/api/orders/pending`, { headers: { Authorization: `Bearer ${token}` } });
      const j = await res.json();
      if (j.success && Array.isArray(j.data)) setPendingOrders(j.data);
    } catch { /* الشريط ليس حرجاً — فشل الجلب يُترك صامتاً */ }
  }, [ordersFeature, token]);

  useEffect(() => { loadPendingOrders(); }, [loadPendingOrders]);
  useEffect(() => { pendingOrdersCountRef.current = pendingOrders.length; }, [pendingOrders]);

  // App.tsx يُبقي الصفحات مُركَّبة بعد أول زيارة (keep-alive بسعة MAX_ALIVE)، فجلبُ
  // التركيب يعمل **مرة واحدة في الجلسة لا مرة كل زيارة**. طلبية تصل والتطبيق
  // مفتوح ما كانت ستظهر أبداً — وهذا بالضبط ما يحدث اليوم لشريط زيارات تلكرام في
  // DoctorsPage. فنُضيف استقصاءً كل دقيقة على نقطة العدّ (نداء count وحده، ~1ms)
  // مقيَّداً بكون التبويب مرئياً، مع إعادة جلب فورية عند العودة إليه.
  useEffect(() => {
    if (!ordersFeature || !token) return;
    let stop = false;

    const syncCount = async () => {
      if (document.visibilityState !== 'visible') return;
      try {
        const res = await fetch(`${API}/api/orders/pending/count`, { headers: { Authorization: `Bearer ${token}` } });
        const j = await res.json();
        if (stop || !j.success) return;
        if ((j.data?.count ?? 0) !== pendingOrdersCountRef.current) await loadPendingOrders();
      } catch { /* تجاهل */ }
    };

    const id = setInterval(syncCount, 60_000);
    const onVisible = () => { if (document.visibilityState === 'visible') syncCount(); };
    document.addEventListener('visibilitychange', onVisible);
    window.addEventListener('focus', onVisible);
    return () => {
      stop = true;
      clearInterval(id);
      document.removeEventListener('visibilitychange', onVisible);
      window.removeEventListener('focus', onVisible);
    };
  }, [ordersFeature, token, loadPendingOrders]);

  const fetchOrderDetail = useCallback(async (id: number): Promise<PendingOrderDetail> => {
    const res = await fetch(`${API}/api/orders/pending/${id}`, { headers: { Authorization: `Bearer ${token}` } });
    const j = await res.json();
    if (!res.ok || !j.success) throw new Error(j.error || 'تعذّر فتح الطلبية');
    return j.data;
  }, [token]);

  /** مسارات /api/rep-orders (اقتراحات المناطق واختيار المندوب) للوحة مراجعة طلبيات البوت. */
  const repOrdersApi = useCallback(async <T = any,>(path: string, init?: RequestInit): Promise<T> => {
    const res = await fetch(`${API}/api/rep-orders${path}`, {
      ...init,
      headers: { Authorization: `Bearer ${token}`, ...(init?.body && !(init.body instanceof FormData) ? { 'Content-Type': 'application/json' } : {}), ...(init?.headers || {}) },
    });
    const j = await res.json().catch(() => ({}));
    if (!res.ok || j.success === false) throw new Error(j.error || j.message || 'تعذّر الطلب');
    return j as T;
  }, [token]);

  /** يفتح طلبية للمراجعة — التفصيل (الصفوف) يُجلب عند الحاجة لا مع القائمة. */
  const reviewOrder = useCallback(async (id: number) => {
    setLoadingOrder(id);
    setManualMsg('');
    try {
      setOrderDetails([await fetchOrderDetail(id)]);
      setBotPanel(true);
    } catch (e: any) {
      setError(e.message || 'تعذّر فتح الطلبية');
    } finally {
      setLoadingOrder(null);
    }
  }, [fetchOrderDetail]);

  /**
   * كل الطلبيات المعلَّقة في جدول مراجعة واحد (الأقدم أولاً) — بدل تدقيق كل
   * طلبية في نافذة منفصلة. limit = أقدم N فقط (زر «10» الصغير). الجلب بدفعات صغيرة كي لا يُغرَق الخادم بعشرات الطلبات.
   */
  const reviewAllOrders = useCallback(async (limit?: number) => {
    // الدفعة: ما لم يُعرض أولاً، والمؤجَّل من دفعات سابقة آخر الدور (lib/deferredOrders.ts)
    const ids = reviewQueue(pendingOrders, limit ? readDeferred(user?.id) : {})
      .map(o => o.id as number)
      .slice(0, limit ?? pendingOrders.length);
    if (!ids.length) return;
    setLoadingOrder(-1);
    setManualMsg('');
    try {
      const out: PendingOrderDetail[] = [];
      let failed = 0;
      for (let i = 0; i < ids.length; i += 4) {
        const batch = await Promise.allSettled(ids.slice(i, i + 4).map(fetchOrderDetail));
        for (const b of batch) {
          if (b.status === 'fulfilled') out.push(b.value);
          else failed++;
        }
      }
      if (!out.length) throw new Error('تعذّر فتح الطلبيات');
      if (failed) setError(`تعذّر فتح ${failed} طلبية — بقيت في القائمة.`);
      if (limit) markDeferred(user?.id, ids, pendingOrders.map(o => o.id as number));
      setOrderDetails(out);
      setBotPanel(true);
    } catch (e: any) {
      setError(e.message || 'تعذّر فتح الطلبيات');
    } finally {
      setLoadingOrder(null);
    }
  }, [pendingOrders, fetchOrderDetail, user?.id]);

  // بلا confirm هنا عمداً — كل نقطة استدعاء (الشريط أو زر المودال) تؤكّد بنفسها.
  const cancelPendingOrders = useCallback(async (ids: number[]) => {
    await Promise.all(ids.map(id =>
      fetch(`${API}/api/orders/pending/${id}`, { method: 'DELETE', headers: { Authorization: `Bearer ${token}` } })
        .catch(() => { /* best-effort */ })));
    const gone = new Set(ids);
    setPendingOrders(prev => prev.filter(o => !gone.has(o.id)));
    setOrderDetails([]);
    setShowManualModal(false);
    setBotPanel(false);
  }, [token]);
  const cancelPendingOrder = useCallback((id: number) => cancelPendingOrders([id]), [cancelPendingOrders]);
  const [helpTry, setHelpTry] = useState(0);
  useEffect(() => {
    if (!token) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    fetch(`${API}/api/orders/helpers`, { headers: { Authorization: `Bearer ${token}` } })
      .then(r => r.json()).then(j => { if (!j?.success) throw new Error(); setHelpInfo(j.data); })
      // فشل عابر (السيرفر يُعاد تشغيله) كان يخفي زر «مساعدون» حتى تحديث الصفحة — يُعاد مرات معدودة.
      .catch(() => { if (helpTry < 5) timer = setTimeout(() => setHelpTry(n => n + 1), 5000); });
    return () => clearTimeout(timer);
  }, [token, helpTry]);
  const saveHelpers = useCallback(async () => {
    const r = await fetch(`${API}/api/orders/helpers`, {
      method: 'PUT', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ helperIds: [...helpersDraft] }),
    }).then(x => x.json()).catch(() => null);
    if (r?.success) { setHelpInfo(r.data); setHelpersOpen(false); } else window.alert('تعذّر الحفظ — حاول مرة أخرى.');
  }, [helpersDraft, token]);

  // زر «مساعدون» ونافذته: في شريط الطلبيات (حاسوب وهاتف) ووحده حين لا طلبيات معلَّقة.
  const helpersButton = ownOrdersFeature && (helpInfo?.candidates.length ?? 0) > 0 && (
              <button onClick={() => { setHelpersDraft(new Set(helpInfo!.helperIds)); setHelpersOpen(true); }}
                title="موظفون من مكتبك يرون هذه الطلبيات ويعدّلون ويحفظون ويلغون مثلك"
                style={{ padding: '7px 12px', background: '#fff', color: '#4338ca', border: '1px solid #c7d2fe', borderRadius: 8, fontWeight: 800, fontSize: 12.5, cursor: 'pointer', whiteSpace: 'nowrap' }}>
                👥 مساعدون{helpInfo!.helperIds.length ? ` (${helpInfo!.helperIds.length})` : ''}
              </button>
            );
  const helpersModal = helpersOpen && helpInfo && (
            <div onClick={() => setHelpersOpen(false)} style={{ position: 'fixed', inset: 0, background: 'rgba(15,23,42,.45)', zIndex: 1000, display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 16 }}>
              <div onClick={e => e.stopPropagation()} dir="rtl" style={{ background: '#fff', borderRadius: 12, padding: 18, width: 'min(420px, 100%)', maxHeight: '80vh', overflow: 'auto', boxShadow: '0 20px 50px rgba(0,0,0,.25)' }}>
                <div style={{ fontWeight: 800, fontSize: 15, marginBottom: 4 }}>👥 مساعدو مراجعة الطلبيات</div>
                <div style={{ fontSize: 12, color: '#64748b', marginBottom: 12 }}>
                  من تختاره يرى كل طلبياتك المحلَّلة ويعدّل ويحفظ ويلغي مثلك. من يحفظ أولاً تختفي الطلبية عند الباقين.
                </div>
                {helpInfo.candidates.map(c => (
                  <label key={c.id} style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '7px 4px', borderBottom: '1px solid #f1f5f9', cursor: 'pointer', fontSize: 13 }}>
                    <input type="checkbox" checked={helpersDraft.has(c.id)} onChange={e => {
                      const n = new Set(helpersDraft); if (e.target.checked) n.add(c.id); else n.delete(c.id); setHelpersDraft(n);
                    }} />
                    <span style={{ fontWeight: 700 }}>{c.name}</span>
                  </label>
                ))}
                <div style={{ display: 'flex', gap: 8, marginTop: 14, justifyContent: 'flex-end' }}>
                  <button onClick={() => setHelpersOpen(false)} style={{ padding: '7px 14px', background: '#fff', border: '1px solid #e2e8f0', borderRadius: 8, cursor: 'pointer' }}>إلغاء</button>
                  <button onClick={saveHelpers} style={{ padding: '7px 16px', background: '#4338ca', color: '#fff', border: 'none', borderRadius: 8, fontWeight: 800, cursor: 'pointer' }}>حفظ</button>
                </div>
              </div>
            </div>
          );

  // «إلغاء الكل» (2026-12-01): طلب واحد للسيرفر بدل مئات الطلبات المتوازية.
  const [cancellingAll, setCancellingAll] = useState(false);
  const [pendingListOpen, setPendingListOpen] = useState(false);
  const cancelAllPending = useCallback(async () => {
    const ids = pendingOrders.map(o => o.id);
    if (!ids.length) return;
    if (!window.confirm(`إلغاء كل الطلبيات (${ids.length}) نهائياً بلا حفظ أي شيء منها؟\nلا يمكن التراجع.`)) return;
    setCancellingAll(true);
    try {
      const r = await fetch(`${API}/api/orders/pending/cancel-many`, {
        method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ ids }),
      });
      const j = await r.json().catch(() => ({}));
      const done: number[] = j?.data?.done ?? [];
      const failed: number[] = j?.data?.failed ?? [];
      const gone = new Set(done);
      setPendingOrders(prev => prev.filter(o => !gone.has(o.id)));
      setOrderDetails([]); setShowManualModal(false); setBotPanel(false);
      if (!r.ok) window.alert('تعذّر الإلغاء — حاول مرة أخرى.');
      else if (failed.length) window.alert(`أُلغيت ${done.length} طلبية. بقيت ${failed.length} لأن مراجِعاً آخر يحفظها الآن.`);
    } finally { setCancellingAll(false); }
  }, [pendingOrders, token]);

  const uploadFile = useCallback(async (file: File, sourceCurrency: 'IQD' | 'USD', supersede?: { kinds: string[]; max: number }) => {
    if (!file.name.match(/\.(xlsx|xls|csv)$/i)) {
      setError(t.upload.invalidFile);
      return;
    }
    setError('');
    setErrorDetail('');
    setUploading(true);
    setProgress(20);
    const formData = new FormData();
    formData.append('file', file);
    formData.append('fileType', fileType);
    formData.append('sourceCurrency', sourceCurrency);
    if (standalone) formData.append('standalone', '1');
    // «استبدال الملف السابق»: صفوف الرفعات السابقة داخل فترة هذا الملف وغائبة عنه تُخفى
    // (رفعة موقوفة «مُستبدَل بـ…» يمكن إعادتها) — server/lib/cumulativeSupersede.js
    if (supersede && supersede.kinds.length) {
      formData.append('supersede', supersede.kinds.join(','));
      formData.append('supersedeMax', String(supersede.max));
    }
    try {
      setProgress(50);
      const res  = await fetch(`${API}/api/upload-sales`, { method: 'POST', body: formData, headers: { Authorization: `Bearer ${token}` } });
      setProgress(80);
      const data = await res.json();
      setProgress(100);
      if (!res.ok) {
        const msg = data.message || data.error || t.upload.uploadFailed;
        const detailMatch = msg.match(/Detected columns: \[(.+?)\]/);
        if (detailMatch) setErrorDetail(`${t.upload.columnsFound}: ${detailMatch[1]}`);
        throw new Error(msg.split('\n')[0]);
      }
      // Auto-activate new file
      const newFileId = data.data?.uploadedFile?.id ?? data.uploadedFile?.id;
      const norms = data.data?.normalizations ?? data.normalizations ?? [];
      const unknownItems = data.data?.unknownItems ?? data.unknownItems ?? [];
      const unclearCompanyItems = data.data?.unclearCompanyItems ?? data.unclearCompanyItems ?? [];
      setUploadResult({
        salesCount:  data.data?.salesCount,
        returnsCount: data.data?.returnsCount,
        normalizations: norms,
        unknownItems,
        unclearCompanyItems,
      });
      setShowNorm(norms.length > 0);
      // نتيجة الانصهار تُعرض صراحةً: المستخدم يرفع ملفاً فلا يرى ملفاً جديداً في
      // القائمة، ولا بد أن يعرف أين ذهبت صفوفه وكم صفاً أُسقط لأنه مكرر.
      setMergeInfo(data.data?.merge ?? null);
      setTimeout(() => { setUploadResult(null); setShowNorm(false); setMergeInfo(null); }, 18000);
      // toggle-activate the new file (if not already active)
      if (newFileId && !activeFileIds.includes(newFileId)) onFileActivated(newFileId);
      await loadFiles();
      // Suggest merging any newly-created near-duplicate items (confirmation modal)
      checkSimilarItemsRef.current(unknownItems);
      // ملف ميركاتو: افتح مطابقة أسماء المندوبين فوراً — بدونها تُنسب مبيعات
      // المندوب المكتوب اسمه مختصراً إلى لا أحد. نفحص أولاً فلا تظهر نافذة
      // فارغة حين لا يوجد اسم يحتاج قراراً.
      const uploadedSource = data.data?.uploadedFile?.sourceSystem ?? data.uploadedFile?.sourceSystem;
      if (newFileId && uploadedSource === 'mercato') {
        try {
          const chk = await fetch(`${API}/api/scientific-reps/rep-names/check?fileIds=${newFileId}`, { headers: { Authorization: `Bearer ${token}` } });
          const cj = await chk.json();
          if ((cj.data?.pending ?? []).length > 0) setRepNameFileIds([newFileId]);
        } catch { /* غير حرج — يبقى الزر على بطاقة الملف */ }
      }
    } catch (err: any) {
      setError(err.message || t.upload.error);
    } finally {
      setUploading(false);
      setTimeout(() => setProgress(0), 1000);
    }
  }, [loadFiles, onFileActivated, fileType, activeFileIds, token, standalone]);

  // ── الملف التراكمي: الرفعات بداخله، ودمج الملفات القائمة ────────────────────
  const loadBatches = useCallback(async (fileId: number, quiet = false) => {
    if (!quiet) { setBatchesLoading(true); setBatches([]); setBatchSummary(null); }
    try {
      const res = await fetch(`${API}/api/files/${fileId}/batches`, { headers: { Authorization: `Bearer ${token}` } });
      const j = await res.json();
      setBatches(Array.isArray(j.data) ? j.data : []);
      setBatchSummary(j.summary ?? null);
    } catch { setBatches([]); setBatchSummary(null); }
    finally { setBatchesLoading(false); }
  }, [token]);

  const toggleBatches = useCallback(async (fileId: number) => {
    if (expandedBatchesId === fileId) { setExpandedBatchesId(null); return; }
    setExpandedBatchesId(fileId);
    await loadBatches(fileId);
  }, [expandedBatchesId, loadBatches]);

  // إيقاف رفعة = تختفي من كل التقارير كأنها لم تُرفع، وتعود كما هي عند التفعيل.
  const toggleBatchActive = useCallback(async (fileId: number, b: MergeBatch) => {
    const next = !b.isActive;
    if (!next && !window.confirm(`إيقاف «${b.originalName}»؟ ستختفي بياناته من كل التحليلات كأنه لم يُرفع، ويمكنك إعادة تفعيله لاحقاً.`)) return;
    setTogglingBatch(b.id);
    try {
      const res = await fetch(`${API}/api/files/${fileId}/batches/${b.id}`, {
        method: 'PATCH',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ active: next }),
      });
      const j = await res.json();
      if (!res.ok) throw new Error(j.error || 'تعذّر تغيير حالة الرفعة');
      await Promise.all([loadBatches(fileId, true), loadFiles()]);
    } catch (e: any) { setError(e.message); }
    finally { setTogglingBatch(null); }
  }, [token, loadBatches, loadFiles]);

  const deleteBatch = useCallback(async (fileId: number, batchId: number, name: string) => {
    if (!window.confirm(`حذف «${name}» نهائياً من الملف التراكمي؟ تُحذف بياناته كأنه لم يُرفع، وما تحمله الملفات الأخرى يبقى عبرها. لا يمكن التراجع.`)) return;
    setDeletingBatch(batchId);
    try {
      const res = await fetch(`${API}/api/files/${fileId}/batches/${batchId}`, {
        method: 'DELETE', headers: { Authorization: `Bearer ${token}` },
      });
      const j = await res.json();
      if (!res.ok) throw new Error(j.error || 'تعذّر حذف الرفعة');
      await Promise.all([loadBatches(fileId, true), loadFiles()]);
    } catch (e: any) { setError(e.message); }
    finally { setDeletingBatch(null); }
  }, [token, loadFiles, loadBatches]);

  // التنزيل عبر fetch لا عبر <a href>: المسار محمي بـAuthorization، والرابط
  // المباشر لا يحمل الترويسة فيرجع 401.
  const downloadBatch = useCallback(async (fileId: number, batchId: number, name: string) => {
    try {
      const res = await fetch(`${API}/api/files/${fileId}/batches/${batchId}/download`, { headers: { Authorization: `Bearer ${token}` } });
      if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error || 'تعذّر تنزيل الملف');
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url; a.download = name;
      a.click();
      URL.revokeObjectURL(url);
    } catch (e: any) { setError(e.message); }
  }, [token]);

  const openMergeModal = useCallback(async () => {
    setMergeLoading(true);
    setMergeGroups([]);
    setMergeDoneMsg('');
    try {
      const res = await fetch(`${API}/api/files/merge-preview`, { headers: { Authorization: `Bearer ${token}` } });
      const j = await res.json();
      setMergeGroups(Array.isArray(j.data) ? j.data : []);
    } catch { setMergeGroups([]); }
    finally { setMergeLoading(false); }
  }, [token]);

  const runMerge = useCallback(async (g: MergeGroup) => {
    setMergingGroup(g.group);
    setMergeDoneMsg('');
    try {
      const res = await fetch(`${API}/api/files/merge`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({ fileIds: g.files.map(f => f.id) }),
      });
      const j = await res.json();
      if (!res.ok) throw new Error(j.error || 'تعذّر الدمج');
      const d = j.data;
      setMergeDoneMsg(`تم الدمج في «${d.fileName}» — نُقل ${d.moved.toLocaleString('ar-IQ')} صف، أُسقط ${d.skipped.toLocaleString('ar-IQ')} صف مكرر، إجمالي الملف ${d.totalRows.toLocaleString('ar-IQ')} صف.`);
      // الملف الهدف يُفعَّل تلقائياً: الملفات المصدر اختفت، ولو كانت إحداها هي
      // المفعّلة لبقيت الشاشات فارغة بلا سبب ظاهر.
      if (!activeFileIdsRef.current.includes(d.targetFileId)) onFileActivatedRef.current(d.targetFileId);
      await loadFiles();
      await openMergeModal();
    } catch (e: any) { setError(e.message); }
    finally { setMergingGroup(null); }
  }, [token, loadFiles, openMergeModal]);

  /** تأكيد مودال العملة: يفحص أولاً هل يوجد ملف سابق لنفس الفترة ويسأل عن استبداله. */
  const confirmPendingUpload = async () => {
    const f = pendingFile; if (!f) return;
    const cur = preCurrency;
    setPendingFile(null);
    if (standalone) { uploadFile(f, cur); return; }
    let supersede: { kinds: string[]; max: number } | undefined;
    setUploading(true); setProgress(10);
    try {
      const fd = new FormData();
      fd.append('file', f);
      fd.append('fileType', fileType);
      fd.append('sourceCurrency', cur);
      const res = await fetch(`${API}/api/upload-sales/preview`, { method: 'POST', body: fd, headers: { Authorization: `Bearer ${token}` } });
      const j = await res.json().catch(() => ({}));
      const sp = res.ok ? j.data?.supersede : null;
      const n = sp ? (sp.changed?.count ?? 0) + (sp.vanished?.count ?? 0) : 0;
      if (sp && n > 0) {
        const fmt = (d: string) => (d || '').slice(0, 10);
        const ok = window.confirm(
          `يوجد ملف سابق مرفوع لنفس الفترة (${fmt(sp.range.first)} → ${fmt(sp.range.last)}).\n\n` +
          `هل تريد استبداله واعتماد هذا الملف الجديد؟\n` +
          `• ${n.toLocaleString('en')} سطر من الرفعات السابقة تعدّل أو أُلغي في الملف الجديد وسيُستبعَد.\n` +
          `• الأشهر خارج فترة هذا الملف لا تُمسّ.\n\n` +
          `موافق = استبدال القديم بالجديد\nإلغاء = إبقاء القديم ودمج الجديد معه بلا تكرار`,
        );
        if (ok) supersede = { kinds: ['changed', 'vanished'], max: n };
      }
    } catch { /* الفحص غير حرج — يُرفع الملف بالدمج العادي */ }
    finally { setUploading(false); }
    uploadFile(f, cur, supersede);
  };

  const requestUpload = (file: File) => {
    if (!file.name.match(/\.(xlsx|xls|csv)$/i)) {
      setError(t.upload.invalidFile);
      return;
    }
    setPreCurrency('IQD');
    setPendingFile(file);
  };

  const handleDrop = (e: React.DragEvent) => {
    e.preventDefault();
    setDragging(false);
    // عدة ملفات معاً ← «رفع ذكي» (كان يُرفع الأول وحده ويُهمل الباقي بصمت).
    // وملف واحد كذلك: «رفع ذكي» هو مسار الرفع الوحيد الآن.
    if (e.dataTransfer.files.length > 0) setSmartFiles(Array.from(e.dataTransfer.files));
  };

  /** بعد «رفع ذكي»: نفس ما يفعله uploadFile بعد رفعة واحدة، لكل الملفات معاً. */
  const onSmartUploaded = useCallback(async (results: SmartUploadResult[]) => {
    const ids = [...new Set(results.map(r => r.fileId))];
    for (const id of ids) if (!activeFileIdsRef.current.includes(id)) onFileActivatedRef.current(id);
    await loadFiles();
    const unknown = [...new Set(results.flatMap(r => r.unknownItems))];
    if (unknown.length) checkSimilarItemsRef.current(unknown);
    const mercatoIds = [...new Set(results.filter(r => r.sourceSystem === 'mercato').map(r => r.fileId))];
    if (mercatoIds.length) {
      try {
        const chk = await fetch(`${API}/api/scientific-reps/rep-names/check?fileIds=${mercatoIds.join(',')}`, { headers: { Authorization: `Bearer ${token}` } });
        const cj = await chk.json();
        if ((cj.data?.pending ?? []).length > 0) setRepNameFileIds(mercatoIds);
      } catch { /* غير حرج — يبقى الزر على بطاقة الملف */ }
    }
  }, [loadFiles, token]);

  // Clipboard paste — lets user Ctrl+V a file copied from WhatsApp Desktop
  const requestUploadRef = useRef<(f: File) => void>(requestUpload);
  useEffect(() => { requestUploadRef.current = requestUpload; });
  useEffect(() => {
    const onPaste = (e: ClipboardEvent) => {
      if (smartOpenRef.current) return; // نافذة «رفع ذكي» مفتوحة — لا تفتح نافذة الرفع القديمة فوقها
      const items = e.clipboardData?.items;
      if (!items) return;
      for (const item of Array.from(items)) {
        if (item.kind === 'file') {
          const file = item.getAsFile();
          if (file) { requestUploadRef.current(file); break; }
        }
      }
    };
    document.addEventListener('paste', onPaste);
    return () => document.removeEventListener('paste', onPaste);
  }, []);

  const [deleting, setDeleting] = useState<number | null>(null);
  const [openMenuId, setOpenMenuId] = useState<number | null>(null);
  const [menuOpenUp, setMenuOpenUp] = useState(false);
  // محرّر صفوف الملف — يعدّل بيانات الملف نفسها فتنعكس في التقارير والتصدير
  const [editorFile, setEditorFile] = useState<{ id: number; name: string } | null>(null);
  const [expandedSharesId, setExpandedSharesId] = useState<number | null>(null);
  const [syncing, setSyncing] = useState<number | null>(null);
  const [syncDone, setSyncDone] = useState<number | null>(null);
  const [cleaning, setCleaning] = useState(false);
  const [cleanResult, setCleanResult] = useState<{areas: number; items: number} | null>(null);
  const [deduping, setDeduping] = useState(false);
  const [dedupResult, setDedupResult] = useState<{ count: number; normalizations: any[] } | null>(null);
  const [showDedupDetail, setShowDedupDetail] = useState(false);
  // Post-upload "merge similar items" confirmation modal
  type DedupEntry = { from: string; to: string; source: string; entityType: string };
  const [autoDedup, setAutoDedup] = useState<DedupEntry[] | null>(null);
  const [autoDedupSel, setAutoDedupSel] = useState<Set<number>>(new Set());
  const [autoDedupApplying, setAutoDedupApplying] = useState(false);
  // Auto-merge: remember confirmed merges and re-apply them silently on future uploads.
  // Toggle is persisted in localStorage (default ON) and gates both remembering & applying.
  const [autoMergeEnabled, setAutoMergeEnabled] = useState<boolean>(() => {
    try { return localStorage.getItem('autoMergeItems') !== 'off'; } catch { return true; }
  });
  useEffect(() => {
    try { localStorage.setItem('autoMergeItems', autoMergeEnabled ? 'on' : 'off'); } catch { /* ignore */ }
  }, [autoMergeEnabled]);
  const [autoMergedMsg, setAutoMergedMsg] = useState('');

  // Catalog resolve modal: link unknown (temp) items to the company catalog or add them.
  type CatalogSuggestion = { id: number; name: string; companyId: number | null };
  type CatalogItem = { name: string; tempItemId: number | null; suggestions: CatalogSuggestion[] };
  type CatalogCompany = { id: number; name: string };
  // action per row: 'skip' | { link: itemId } | { add: companyId }
  type CatalogAction = { type: 'skip' } | { type: 'link'; targetItemId: number } | { type: 'add'; companyId: number };
  const [catalogModal, setCatalogModal] = useState<{ items: CatalogItem[]; companies: CatalogCompany[] } | null>(null);
  const [catalogActions, setCatalogActions] = useState<Record<number, CatalogAction>>({});
  const [catalogLoading, setCatalogLoading] = useState(false);
  const [catalogApplying, setCatalogApplying] = useState(false);
  const [catalogMsg, setCatalogMsg] = useState('');

  // Currency conversion state
  const [redetecting, setRedetecting] = useState<number | null>(null);
  const [currencyModal, setCurrencyModal] = useState<UploadedFile | null>(null);
  const [currModalSource, setCurrModalSource] = useState<'IQD' | 'USD'>('IQD');
  const [currModalMode, setCurrModalMode] = useState<'IQD' | 'USD'>('IQD');
  const [currModalRate, setCurrModalRate] = useState<string>('1470');
  const [savingCurrency, setSavingCurrency] = useState(false);
  const [currSaveMsg, setCurrSaveMsg] = useState('');

  // Rename file (originalName) — shown to all accounts the file is shared with
  const [renameModal, setRenameModal] = useState<UploadedFile | null>(null);
  const [renameValue, setRenameValue] = useState('');
  const [savingRename, setSavingRename] = useState(false);
  const [renameSaveMsg, setRenameSaveMsg] = useState('');

  // File-rep sharing state (old: ScientificRep)
  const [shareModalFile, setShareModalFile] = useState<UploadedFile | null>(null);
  const [sciReps, setSciReps] = useState<{ id: number; name: string }[]>([]);
  const [sciRepsLoading, setSciRepsLoading] = useState(false);
  const [selectedRepId, setSelectedRepId] = useState<number | null>(null);
  // File-user sharing state (new: multi-user via junction table)
  const [linkedUsers, setLinkedUsers] = useState<{ id: number; name: string; role: string; areaCount: number; areas: string[] }[]>([]);
  const [linkedUsersLoading, setLinkedUsersLoading] = useState(false);
  const [selectedUserIds, setSelectedUserIds] = useState<Set<number>>(new Set());
  const [saving, setSaving] = useState(false);
  const [shareMsg, setShareMsg] = useState('');
  // Custom area overrides per user in share modal
  const [fileAreas, setFileAreas] = useState<{ id: number; name: string }[]>([]);
  const [customAreaOverrides, setCustomAreaOverrides] = useState<Map<number, Set<number>>>(new Map());
  const [expandedAreaUserId, setExpandedAreaUserId] = useState<number | null>(null);

  const openShareModal = async (f: UploadedFile) => {
    setShareModalFile(f);
    // Pre-select users that are already shared
    const already = new Set((f.fileShares ?? []).map(s => s.userId));
    setSelectedUserIds(already);
    setShareMsg('');
    setLinkedUsersLoading(true);
    try {
      const res  = await fetch(`${API}/api/files/linked-users`, { headers: { Authorization: `Bearer ${token}` } });
      const json = await res.json();
      setLinkedUsers(Array.isArray(json.data) ? json.data : []);
    } catch { /* ignore */ }
    finally { setLinkedUsersLoading(false); }
  };

  const toggleSelectUser = (uid: number) => {
    setSelectedUserIds(prev => {
      const next = new Set(prev);
      if (next.has(uid)) next.delete(uid); else next.add(uid);
      return next;
    });
  };

  const selectAllUsers = () => {
    setSelectedUserIds(new Set(linkedUsers.map(u => u.id)));
  };

  const confirmShare = async () => {
    if (!shareModalFile) return;
    setSaving(true);
    setShareMsg('');
    try {
      // Build areaOverrides object: { [userId]: areaId[] }
      const areaOverrides: Record<number, number[]> = {};
      customAreaOverrides.forEach((areaIds, userId) => {
        if (areaIds.size > 0) areaOverrides[userId] = [...areaIds];
      });
      const res  = await fetch(`${API}/api/files/${shareModalFile.id}/share-with-user`, {
        method:  'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body:    JSON.stringify({ userIds: [...selectedUserIds], areaOverrides }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || 'فشل التعيين');
      setShareMsg(selectedUserIds.size > 0 ? `✓ تمت المزامنة مع ${selectedUserIds.size} مستخدم` : '✓ تم إلغاء جميع المزامنات');
      await loadFiles();
      setTimeout(() => { setShareModalFile(null); setShareMsg(''); }, 1400);
    } catch (err: any) {
      setShareMsg(`⚠ ${err.message}`);
    } finally {
      setSaving(false);
    }
  };

  // Download filtered Excel for a user (by area assignments)
  const [exporting, setExporting] = useState<string | null>(null); // key = `${fileId}-${userId}`

  const downloadUserSalesExcel = async (fileId: number, userId?: number) => {
    const key = `${fileId}-${userId ?? 'me'}`;
    setExporting(key);
    try {
      const url = `${API}/api/files/${fileId}/export-user-sales${userId ? `?userId=${userId}` : ''}`;
      const res = await fetch(url, { headers: { Authorization: `Bearer ${token}` } });
      if (!res.ok) {
        const json = await res.json().catch(() => ({}));
        throw new Error(json.error || 'فشل التحميل');
      }
      const blob = await res.blob();
      const disposition = res.headers.get('Content-Disposition') ?? '';
      let filename = 'مبيعاتي.xlsx';
      const match = disposition.match(/filename\*?=UTF-8''([^;]+)/i) ?? disposition.match(/filename="?([^";]+)"?/i);
      if (match) filename = decodeURIComponent(match[1]);
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = filename;
      a.click();
      URL.revokeObjectURL(a.href);
    } catch (err: any) {
      alert(err.message);
    } finally {
      setExporting(null);
    }
  };

  // Back button: close open overlays in priority order
  useBackHandler([
    [catalogModal !== null, () => setCatalogModal(null)],
    [repNameFileIds !== null, () => setRepNameFileIds(null)],
    [autoDedup !== null,    () => setAutoDedup(null)],
    [shareModalFile !== null, () => setShareModalFile(null)],
    [currencyModal !== null, () => setCurrencyModal(null)],
    [renameModal !== null,   () => setRenameModal(null)],
    [analyzeFile !== null,   () => setAnalyzeFile(null)],
    [showNorm,               () => setShowNorm(false)],
  ]);

  const dedupNames = async (apply: boolean) => {
    setDeduping(true);
    setDedupResult(null);
    try {
      const res  = await fetch(`${API}/api/dedup-names`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({ apply }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || t.upload.dedupFailed);
      setDedupResult({ count: json.count, normalizations: json.normalizations ?? [] });
      setShowDedupDetail(false);
      setTimeout(() => setDedupResult(null), 15000);
    } catch (err: any) {
      setError(err.message || t.upload.dedupError);
    } finally {
      setDeduping(false);
    }
  };

  // After an upload, look for newly-created items that are near-duplicates of
  // existing ones and pop a confirmation modal so the user can merge them.
  // scopeNames = اسماء الايتمات الجديدة (غير المعروفة) التي أنشأها هذا الرفع تحديداً —
  // /api/dedup-names يفحص كل ايتمات الحساب (كل الملفات السابقة)، فبدون هذا الفلتر
  // كان يقترح دمج ايتمات قديمة لا علاقة لها بالملف المرفوع للتو، وهذا مربك للمستخدم.
  const checkSimilarItems = async (scopeNames: string[] = []) => {
    // 1. Auto-apply any remembered merge rules silently (no confirmation) when the
    //    feature is enabled. This handles re-uploaded files whose items were merged
    //    before, so the user isn't asked to confirm the same merge again.
    if (autoMergeEnabled) {
      try {
        const res  = await fetch(`${API}/api/merge-rules/apply`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        });
        const json = await res.json();
        if (res.ok && json.count > 0) {
          setAutoMergedMsg(`🔗 تم دمج ${json.count} ايتم تلقائياً حسب قواعد محفوظة سابقاً`);
          setTimeout(() => setAutoMergedMsg(''), 9000);
          await loadFiles();
        }
      } catch { /* non-fatal — fall through to manual suggestions */ }
    }
    // 2. Suggest merging any remaining newly-created near-duplicate items.
    try {
      const res  = await fetch(`${API}/api/dedup-names`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({ apply: false }),
      });
      const json = await res.json();
      if (!res.ok) return;
      const scopeSet = new Set(scopeNames);
      const items: DedupEntry[] = (json.normalizations ?? []).filter((e: DedupEntry) =>
        e.entityType === 'item' && (scopeSet.has(e.from) || scopeSet.has(e.to))
      );
      if (items.length > 0) { setAutoDedup(items); setAutoDedupSel(new Set(items.map((_, i) => i))); }
    } catch { /* non-fatal — skip the suggestion */ }
  };

  // Apply ONLY the item merges the user kept checked in the confirmation modal.
  const applyAutoDedup = async () => {
    if (!autoDedup) return;
    const merges = autoDedup
      .filter((_, i) => autoDedupSel.has(i))
      .map(e => ({ from: e.from, to: e.to, entityType: 'item' }));
    if (merges.length === 0) { setAutoDedup(null); return; }
    setAutoDedupApplying(true);
    try {
      const res = await fetch(`${API}/api/dedup-names`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({ apply: true, merges }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || t.upload.dedupFailed);
      // دمج جزئي (بعض الأزواج فشلت، متل سلسلة A→B→C بنفس الدفعة) ما عاد يوقف
      // الطلب كامل بالسيرفر — يرجع 200 مع errors[]. نعرضها للمستخدم بدل ما
      // نخفيها، لأن مو كل الأزواج المحدَّدة اندمجت فعلياً بهالحالة.
      if (Array.isArray(json.errors) && json.errors.length > 0) {
        setError(`تم دمج ${json.mergedCount ?? 0} من ${merges.length}، وتعذّر دمج ${json.errors.length} — جرّب ارفع الملف مرة ثانية`);
      }
      // Remember these confirmed merges so identical names in future uploads merge
      // automatically without asking again (only when the feature is enabled).
      if (autoMergeEnabled) {
        try {
          await fetch(`${API}/api/merge-rules`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
            body: JSON.stringify({ rules: merges.map(m => ({ from: m.from, to: m.to })) }),
          });
        } catch { /* non-fatal — merge still applied, just not remembered */ }
      }
      setAutoDedup(null);
      await loadFiles();
    } catch (err: any) {
      setError(err.message || t.upload.dedupError);
    } finally {
      setAutoDedupApplying(false);
    }
  };

  // Stable ref so the memoised uploadFile callback always calls the latest checker.
  const checkSimilarItemsRef = useRef(checkSimilarItems);
  useEffect(() => { checkSimilarItemsRef.current = checkSimilarItems; });

  // ── Catalog resolve: open the modal for the given unknown-item names ──
  const openCatalogModal = async (names: string[]) => {
    if (!names || names.length === 0) return;
    setCatalogMsg('');
    setCatalogLoading(true);
    setCatalogModal({ items: [], companies: [] });
    try {
      const res  = await fetch(`${API}/api/catalog/match`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({ names }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || 'تعذّر جلب بيانات الكتالوج');
      const items: CatalogItem[] = json.items ?? [];
      const companies: CatalogCompany[] = json.companies ?? [];
      // Default action per row: link to top suggestion, else add to the single company, else skip.
      const actions: Record<number, CatalogAction> = {};
      for (const it of items) {
        if (it.tempItemId == null) continue;
        if (it.suggestions.length > 0)      actions[it.tempItemId] = { type: 'link', targetItemId: it.suggestions[0].id };
        else if (companies.length > 0)      actions[it.tempItemId] = { type: 'add', companyId: companies[0].id };
        else                                actions[it.tempItemId] = { type: 'skip' };
      }
      setCatalogActions(actions);
      setCatalogModal({ items, companies });
    } catch (err: any) {
      setCatalogModal(null);
      setError(err.message || 'خطأ في معالجة الكتالوج');
    } finally {
      setCatalogLoading(false);
    }
  };

  const applyCatalogResolve = async () => {
    if (!catalogModal) return;
    const actions = Object.entries(catalogActions)
      .map(([tempItemId, a]) => {
        if (a.type === 'skip') return null;
        if (a.type === 'link') return { tempItemId: Number(tempItemId), type: 'link', targetItemId: a.targetItemId };
        return { tempItemId: Number(tempItemId), type: 'add', companyId: a.companyId };
      })
      .filter(Boolean);
    if (actions.length === 0) { setCatalogModal(null); return; }
    setCatalogApplying(true);
    try {
      const res  = await fetch(`${API}/api/catalog/resolve`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({ actions }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || 'فشل تطبيق التغييرات');
      const parts: string[] = [];
      if (json.linked)   parts.push(`ربط ${json.linked}`);
      if (json.added)    parts.push(`إضافة ${json.added} للكتالوج`);
      if (json.deferred) parts.push(`${json.deferred} أُرسل للمشرف`);
      setCatalogMsg(parts.length ? `✓ تم: ${parts.join(' · ')}` : '✓ تم');
      // فقط المرتبطة تُعدّ محسومة؛ المُرسَلة للمشرف (add) تبقى في قائمة غير المعروفة حتى يعالجها المشرف.
      const resolvedIds = new Set(actions.filter((a: any) => a.type === 'link').map((a: any) => a.tempItemId));
      const resolvedNames = new Set(
        catalogModal.items.filter(it => it.tempItemId != null && resolvedIds.has(it.tempItemId)).map(it => it.name)
      );
      setUploadResult(prev => prev ? { ...prev, unknownItems: (prev.unknownItems ?? []).filter(n => !resolvedNames.has(n)) } : prev);
      await loadFiles();
      setTimeout(() => { setCatalogModal(null); setCatalogMsg(''); }, 1300);
    } catch (err: any) {
      setCatalogMsg(`⚠ ${err.message}`);
    } finally {
      setCatalogApplying(false);
    }
  };

  const cleanupOrphans = async () => {
    setCleaning(true);
    setCleanResult(null);
    try {
      const res  = await fetch(`${API}/api/cleanup-orphans`, { method: 'POST', headers: { Authorization: `Bearer ${token}` } });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || t.upload.cleanFailed);
      setCleanResult({ areas: json.deletedAreas, items: json.deletedItems });
      setTimeout(() => setCleanResult(null), 5000);
    } catch (err: any) {
      setError(err.message || t.upload.cleanError);
    } finally {
      setCleaning(false);
    }
  };

  const syncAssignments = async (id: number) => {
    setSyncing(id);
    setSyncDone(null);
    try {
      const res  = await fetch(`${API}/api/files/${id}/sync-assignments`, { method: 'POST', headers: { Authorization: `Bearer ${token}` } });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || t.upload.syncFailed);
      setSyncDone(id);
      setTimeout(() => setSyncDone(null), 3000);
    } catch (err: any) {
      setError(err.message || t.upload.syncError);
    } finally {
      setSyncing(null);
    }
  };

  const deleteFile = async (id: number) => {
    setDeleting(id);
    try {
      const res = await fetch(`${API}/api/files/${id}`, { method: 'DELETE', headers: { Authorization: `Bearer ${token}` } });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || t.upload.deleteFailed);
      // Remove from active list if it was active
      if (activeFileIds.includes(id)) onFileActivated(id);
      await loadFiles();
    } catch (err: any) {
      setError(err.message || t.upload.deleteError);
    } finally {
      setDeleting(null);
    }
  };

  /**
   * ملف لكوديشن خاص بحساب (أُنشئ قبل توحيد الملف) ← ملف اللكوديشن المشترك للمكتب.
   * معاينة أولاً (الوجهة وعدد الصفوف) ثم تأكيد، والسيرفر يحذف الملف القديم فقط إن
   * دخل كل صف.
   */
  const moveConditionToShared = async (f: UploadedFile) => {
    const url = `${API}/api/files/${f.id}/move-to-shared-condition`;
    const headers = { Authorization: `Bearer ${token}` };
    try {
      const pre = await fetch(`${url}?dryRun=1`, { method: 'POST', headers });
      const pj = await pre.json();
      if (!pre.ok) throw new Error(pj.message || pj.error || 'تعذّرت المعاينة');
      const { target, rows, hidden } = pj.data;
      if (hidden > 0) {
        alert(`في الملف ${hidden} صف مخفي (رفعة موقوفة أو فلتر) — فعّلها أو احذفها أولاً كي لا تضيع بالنقل.`);
        return;
      }
      const dest = target ? `«${target.originalName}»${target.owner ? ` (حساب ${target.owner})` : ''}` : 'ملف اللكوديشن المشترك (سيُنشأ)';
      if (!window.confirm(`نقل ${rows} صف من «${f.originalName}» إلى ${dest}؟\nالمكرر المحفوظ أصلاً هناك يُسقط تلقائياً، ثم يُحذف هذا الملف.`)) return;
      setDeleting(f.id);
      const res = await fetch(url, { method: 'POST', headers });
      const j = await res.json();
      if (!res.ok) throw new Error(j.message || j.error || 'فشل النقل');
      const d = j.data;
      if (d.deleted) {
        if (activeFileIds.includes(f.id)) onFileActivated(f.id);
        if (d.target?.id && !activeFileIds.includes(d.target.id)) onFileActivated(d.target.id);
      }
      await loadFiles();
      alert(d.deleted
        ? `✅ نُقل ${d.added} صف${d.skipped ? ` وأُسقط ${d.skipped} مكرر محفوظ أصلاً` : ''}، وحُذف الملف القديم.`
        : `⚠️ دخل ${d.added + d.skipped} من ${d.total} صف فقط — أُبقي الملف القديم كما هو.`);
    } catch (err: any) {
      setError(err.message || 'فشل النقل');
    } finally {
      setDeleting(null);
    }
  };

  const handleAnalyze = async (file: UploadedFile) => {
    setAnalyzeFile(file);
    setAnalysisText('');
    setAnalyzing(true);
    try {
      const res  = await fetch(`${API}/api/analyze`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({ fileId: file.id }),
      });
      const data = await res.json();
      setAnalysisText(data.analysis || t.upload.analysisEmpty);
    } catch {
      setAnalysisText(t.upload.analysisFailed);
    } finally {
      setAnalyzing(false);
    }
  };

  const redetectCurrency = async (f: UploadedFile) => {
    setRedetecting(f.id);
    try {
      const res = await fetch(`${API}/api/files/${f.id}/redetect-currency`, { method: 'POST', credentials: 'include' });
      if (res.ok) loadFiles();
    } finally {
      setRedetecting(null);
    }
  };

  const openCurrencyModal = (f: UploadedFile) => {
    setCurrencyModal(f);
    setCurrModalSource(f.detectedCurrency === 'USD' ? 'USD' : 'IQD');
    setCurrModalMode(f.currencyMode === 'USD' ? 'USD' : 'IQD');
    setCurrModalRate(String(f.exchangeRate ?? 1470));
    setCurrSaveMsg('');
  };

  const saveCurrencySettings = async () => {
    if (!currencyModal) return;
    const rate = parseFloat(currModalRate);
    if (!isFinite(rate) || rate <= 0) return;
    setSavingCurrency(true);
    setCurrSaveMsg('');
    try {
      const res = await fetch(`${API}/api/files/${currencyModal.id}/currency`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({ currencyMode: currModalMode, exchangeRate: rate, sourceCurrency: currModalSource }),
      });
      if (!res.ok) throw new Error();
      setCurrSaveMsg(t.upload.currencySaved);
      await loadFiles();
      setTimeout(() => setCurrencyModal(null), 900);
    } catch {
      setCurrSaveMsg(t.upload.currencySaveFailed);
    } finally {
      setSavingCurrency(false);
    }
  };

  const openRenameModal = (f: UploadedFile) => {
    setRenameModal(f);
    setRenameValue(f.originalName);
    setRenameSaveMsg('');
  };

  const saveRename = async () => {
    if (!renameModal) return;
    const name = renameValue.trim();
    if (!name) return;
    setSavingRename(true);
    setRenameSaveMsg('');
    try {
      const res = await fetch(`${API}/api/files/${renameModal.id}/rename`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({ name }),
      });
      if (!res.ok) throw new Error();
      setRenameSaveMsg('تم الحفظ');
      await loadFiles();
      setTimeout(() => setRenameModal(null), 700);
    } catch {
      setRenameSaveMsg('فشل الحفظ');
    } finally {
      setSavingRename(false);
    }
  };

  const toggleCurrency = async (f: UploadedFile) => {
    const newMode = (f.currencyMode ?? f.detectedCurrency) === 'USD' ? 'IQD' : 'USD';
    const rate = f.exchangeRate ?? 1470;
    try {
      const res = await fetch(`${API}/api/files/${f.id}/currency`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({ currencyMode: newMode, exchangeRate: rate, sourceCurrency: f.detectedCurrency ?? newMode }),
      });
      if (res.ok) await loadFiles();
    } catch { /* silent */ }
  };

  const fmtDate = (d: string) => new Date(d).toLocaleDateString('ar-IQ-u-nu-latn');
  const activeFiles = files.filter(f => activeFileIds.includes(f.id));

  // ── Style tokens (PharmacyNet-style) ─────────────────────────
  const CARD: React.CSSProperties = {
    background: '#fff', border: '1px solid #e2e8f0', borderRadius: 8,
    padding: '12px 16px', marginBottom: 10, boxShadow: '0 1px 3px rgba(0,0,0,.04)',
  };
  const BTN_PRI: React.CSSProperties = {
    padding: '5px 14px', border: 'none', borderRadius: 6, background: 'var(--c-accent)',
    color: '#fff', fontWeight: 600, fontSize: 12, cursor: 'pointer',
  };
  const BTN_SEC: React.CSSProperties = {
    padding: '5px 12px', border: '1px solid #e2e8f0', borderRadius: 6, background: '#f8fafc',
    color: '#374151', fontSize: 12, cursor: 'pointer',
  };
  const BTN_GHOST: React.CSSProperties = {
    padding: '5px 12px', border: '1px solid #e2e8f0', borderRadius: 6, background: '#fff',
    color: '#64748b', fontSize: 12, cursor: 'pointer',
  };
  const BADGE = (bg: string, color: string, border = bg): React.CSSProperties => ({
    display: 'inline-flex', alignItems: 'center', gap: 4,
    padding: '2px 9px', borderRadius: 20, fontSize: 11, fontWeight: 600,
    background: bg, color, border: `1px solid ${border}`, whiteSpace: 'nowrap',
  });
  const MENU_ITEM_STYLE: React.CSSProperties = {
    display: 'block', width: '100%', padding: '7px 14px', background: 'none',
    border: 'none', textAlign: 'right', cursor: 'pointer', fontSize: 12,
    color: '#374151', whiteSpace: 'nowrap',
  };

  return (
    <div style={{ maxWidth: 900, margin: '0 auto', padding: '20px 16px', direction: 'rtl', fontFamily: 'inherit' }}>

      {/* ── Active files bar ────────────────────────────────── */}
      {activeFiles.length === 0 && (
        <div style={{ ...CARD, background: 'var(--c-warning-bg)', borderColor: 'var(--c-warning-border)', display: 'flex', alignItems: 'center', gap: 8, padding: '8px 14px' }}>
          <Icon name="warning" size={15} style={{ color: 'var(--c-warning)' }} />
          <span style={{ fontSize: 12, color: 'var(--c-warning)', fontWeight: 600 }}>{t.upload.noActiveFile}</span>
          <span style={{ fontSize: 11, color: 'var(--c-warning)' }}>— {t.upload.noActiveFileDesc}</span>
        </div>
      )}

      {/* ── Auto-merge toggle (compact) ─────────────────────── */}
      <div
        style={{ display: 'flex', alignItems: 'center', gap: 6, marginBottom: 8 }}
        title={autoMergeEnabled
          ? 'مُفعّل — أي دمج تؤكّده يُحفظ ويُطبَّق تلقائياً عند رفع نفس الأسماء لاحقاً'
          : 'مُعطّل — سيُطلب تأكيد الدمج في كل مرة'}
      >
        <button
          type="button"
          onClick={() => setAutoMergeEnabled(v => !v)}
          role="switch"
          aria-checked={autoMergeEnabled}
          className={`toggle-switch${autoMergeEnabled ? ' toggle-switch--on' : ''}`}
          style={{ width: 22, height: 12 }}
        >
          <span
            className="toggle-switch-knob"
            style={{ top: 1, width: 10, height: 10, right: autoMergeEnabled ? 11 : 1 }}
          />
        </button>
        <span style={{ fontSize: 10.5, color: '#94a3b8' }}>دمج تلقائي للايتمات</span>
      </div>

      {/* Auto-merge applied toast */}
      {autoMergedMsg && (
        <div style={{ ...CARD, background: 'var(--c-success-bg)', borderColor: 'var(--c-success-border)', padding: '8px 14px', fontSize: 12, color: '#065f46', fontWeight: 600 }}>
          {autoMergedMsg}
        </div>
      )}

      {/* ── Upload drop zone ────────────────────────────────── */}
      <div
        style={{
          ...CARD,
          borderStyle: dragging ? 'dashed' : 'dashed',
          borderColor: dragging ? '#93c5fd' : '#cbd5e1',
          background: dragging ? 'var(--c-accent-light)' : uploading ? '#f8fafc' : '#fafbfc',
          padding: '20px 16px',
          textAlign: 'center',
          cursor: 'default',
          transition: 'all 0.15s',
        }}
        onDragOver={e => { e.preventDefault(); setDragging(true); }}
        onDragLeave={e => { if (!e.currentTarget.contains(e.relatedTarget as Node)) setDragging(false); }}
        onDrop={handleDrop}
      >
        <input
          ref={fileRef} type="file" accept=".xlsx,.xls,.csv" style={{ display: 'none' }}
          onChange={e => { const f = e.target.files?.[0]; if (f) requestUpload(f); e.target.value = ''; }}
        />
        {uploading ? (
          <div style={{ color: '#64748b', fontSize: 13 }}>⏳ {t.upload.uploading}</div>
        ) : dragging ? (
          <div style={{ padding: '28px 0', display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 10, pointerEvents: 'none' }}>
            <Icon name="folder" size={48} style={{ color: 'var(--c-accent)' }} />
            <span style={{ fontSize: 16, fontWeight: 700, color: 'var(--c-accent)' }}>أفلت الملف هنا</span>
            <span style={{ fontSize: 12, color: '#60a5fa' }}>.xlsx · .xls · .csv</span>
          </div>
        ) : (
          <>
            <div style={{ display: 'flex', gap: 10, justifyContent: 'center', flexWrap: 'wrap' }}>
              {/* «رفع ذكي» وحده (2026-11-20): يعرف النوع (مبيعات/ارجاعات/مختلط) والعملة لكل ملف
                  ويُعدَّلان من المعاينة — فأزيلت أزرار مختلط/مبيعات فقط/ارجاعات فقط. */}
              <button onClick={() => setSmartFiles([])}
                title="ملفات اليوم كلها مرة واحدة: يُعرف النوع والعملة تلقائياً وتُعرض الصفوف الجديدة قبل الحفظ"
                style={{
                  padding: '12px 22px', borderRadius: 8, cursor: 'pointer', fontWeight: 700,
                  fontSize: 13, border: '1.5px solid var(--c-success-border, #6ee7b7)',
                  background: 'var(--c-success-bg, #ecfdf5)', color: 'var(--c-success, #059669)',
                  display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 6,
                  minWidth: 110, transition: 'opacity 0.1s',
                }}
              >
                <Icon name="import" size={24} />
                <span>رفع ذكي (عدة ملفات)</span>
              </button>
            </div>
            {!isMobile && hasFeature('sales_folder_link') && <SalesFolderPanel />}
          </>
        )}
      </div>

      <AreaLinkBanner />

      {smartFiles !== null && (
        <SmartUploadModal token={token} initialFiles={smartFiles} onClose={() => setSmartFiles(null)} onUploaded={onSmartUploaded} />
      )}

      {helpersModal}
      {/* لا طلبيات معلَّقة: الشريط مخفيّ، فيبقى الزران متاحين وحدهما */}
      {ownOrdersFeature && pendingOrders.length === 0 && (
        <div style={{ display: 'flex', flexWrap: 'wrap', justifyContent: 'flex-end', gap: 8 }}>
          {helpersButton}
          <OrderManagerVisibility api={API} token={token} onSaved={loadPendingOrders} />
        </div>
      )}

      {/* ── الهاتف: طلبيات البوت بسطرين لكل طلبية (المحتوى + المرسل/الوقت) ── */}
      {ordersFeature && pendingOrders.length > 0 && isMobile && (
        <div style={{ ...CARD, padding: '10px', background: 'var(--c-warning-bg, #fffbeb)', borderColor: 'var(--c-warning-border, #fde68a)' }}>
          <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 8, marginBottom: 8 }}>
            <span style={{ fontSize: 13, fontWeight: 800, color: 'var(--c-warning, #92400e)' }}>
              📋 {pendingOrders.length} طلبية بانتظار المراجعة
            </span>
            {pendingOrders.length > 1 && (
              <div style={{ marginInlineStart: 'auto', display: 'flex', flexShrink: 0, borderRadius: 8, overflow: 'hidden', background: 'var(--c-purple)' }}>
                <button onClick={() => reviewAllOrders()} disabled={loadingOrder != null}
                  style={{ padding: '6px 10px', background: 'transparent', color: '#fff', border: 'none', fontWeight: 800, fontSize: 12, cursor: 'pointer', whiteSpace: 'nowrap' }}>
                  {loadingOrder === -1 ? '⏳' : '🗂️ مراجعة الكل'}
                </button>
                {pendingOrders.length > REVIEW_CHUNK && (
                  <button onClick={() => reviewAllOrders(REVIEW_CHUNK)} disabled={loadingOrder != null}
                    title={`مراجعة أقدم ${REVIEW_CHUNK} طلبيات فقط`} aria-label={`مراجعة أقدم ${REVIEW_CHUNK} طلبيات فقط`}
                    style={{ padding: '6px 12px', background: 'rgba(255,255,255,.18)', color: '#fff', border: 'none', borderInlineStart: '1px solid rgba(255,255,255,.45)', fontWeight: 800, fontSize: 12, cursor: 'pointer' }}>
                    {REVIEW_CHUNK}
                  </button>
                )}
              </div>
            )}
            {pendingOrders.length > 1 && (
              <button onClick={cancelAllPending} disabled={cancellingAll || loadingOrder != null}
                style={{ padding: '6px 10px', background: '#fff', color: '#dc2626', border: '1px solid #fca5a5', borderRadius: 8, fontWeight: 800, fontSize: 12, cursor: 'pointer', whiteSpace: 'nowrap' }}>
                {cancellingAll ? '⏳' : '🗑️ إلغاء الكل'}
              </button>
            )}
            {helpersButton}
            {ownOrdersFeature && <OrderManagerVisibility api={API} token={token} onSaved={loadPendingOrders} />}
          </div>
          <button onClick={() => setPendingListOpen(v => !v)}
            style={{ width: '100%', padding: '7px', background: '#fff', color: '#92400e', border: '1px dashed #fbbf24', borderRadius: 8, fontWeight: 800, fontSize: 12.5, cursor: 'pointer', display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 6 }}>
            {pendingListOpen ? '▲ طيّ الطلبيات' : `▼ عرض الطلبيات (${pendingOrders.length})`}
          </button>
          {pendingListOpen && <div style={{ display: 'flex', flexDirection: 'column', gap: 6, marginTop: 6 }}>
            {pendingOrders.map(o => (
              <div key={o.id} style={{ display: 'flex', alignItems: 'center', gap: 6, background: '#fff', border: '1px solid #fde68a', borderRadius: 8, padding: '7px 8px' }}>
                <div onClick={() => { if (loadingOrder == null) reviewOrder(o.id); }} style={{ flex: 1, minWidth: 0, cursor: 'pointer' }}>
                  <div style={{ fontSize: 12.5, fontWeight: 700, color: '#1f2937', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                    {o.kind === 'photo' ? '🖼️ ' : ''}{o.preview || `${o.rowCount} صنف`}
                  </div>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 6, marginTop: 3, fontSize: 11, color: '#64748b', whiteSpace: 'nowrap', overflow: 'hidden' }}>
                    {o.rowCount > 1 && <span style={{ fontWeight: 700, color: '#334155' }}>{o.rowCount} صنف</span>}
                    {o.senderName && <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', minWidth: 0 }}>{o.senderName}</span>}
                    {o.ownerName && <span style={{ color: o.hiddenFromOwner ? '#b45309' : '#0f766e', fontWeight: 700, overflow: 'hidden', textOverflow: 'ellipsis', minWidth: 0 }}>{o.hiddenFromOwner ? '🚫' : '👤'} {o.ownerName}</span>}
                    {o.readBy === 'parser' && <span title="قُرئت بلا ذكاء" style={{ color: '#0891b2' }}>⚡</span>}
                    {o.readBy === 'review' && <span title="لم تُقرأ كاملة — أكمل الكميات/الخانات الناقصة" style={{ color: '#b45309', fontWeight: 700 }}>⚠️ تدقيق</span>}
                    <span style={{ marginInlineStart: 'auto', color: '#94a3b8', flexShrink: 0 }}>
                      {new Date(o.createdAt).toLocaleString('en-GB', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' })}
                    </span>
                  </div>
                  {o.claimedBy && <div style={{ fontSize: 11, fontWeight: 700, color: '#b91c1c', marginTop: 2 }}>✍️ يحفظها الآن {o.claimedBy}</div>}
                </div>
                <button onClick={() => reviewOrder(o.id)} disabled={loadingOrder === o.id}
                  style={{ padding: '7px 10px', background: 'var(--c-purple)', color: '#fff', border: 'none', borderRadius: 8, fontWeight: 700, fontSize: 12, cursor: 'pointer', whiteSpace: 'nowrap', flexShrink: 0 }}>
                  {loadingOrder === o.id ? '⏳' : 'مراجعة'}
                </button>
                <button onClick={() => { if (window.confirm('إلغاء هذه الطلبية نهائياً بلا حفظ أي شيء منها؟')) cancelPendingOrder(o.id); }}
                  title="إلغاء الطلبية"
                  style={{ width: 30, height: 30, padding: 0, background: '#fff', color: '#dc2626', border: '1px solid #fecaca', borderRadius: 8, fontWeight: 700, fontSize: 14, cursor: 'pointer', flexShrink: 0 }}>
                  ✕
                </button>
              </div>
            ))}
          </div>}
        </div>
      )}

      {/* ── طلبيات وصلت عبر البوت بانتظار المراجعة ──────────── */}
      {ordersFeature && pendingOrders.length > 0 && !isMobile && (
        <div style={{ ...CARD, padding: '12px 16px', background: 'var(--c-warning-bg, #fffbeb)', borderColor: 'var(--c-warning-border, #fde68a)' }}>
          <div style={{ fontSize: 12.5, fontWeight: 700, color: 'var(--c-warning, #92400e)', marginBottom: 10, display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 8 }}>
            <span>📋 لديك {pendingOrders.length} طلبية وصلت عبر البوت بانتظار المراجعة</span>
            <span style={{ fontWeight: 500, fontSize: 11.5, color: '#b45309' }}>
              لا تُحفَظ كمبيعات حتى تراجعها وتؤكدها
            </span>
            {pendingOrders.length > 1 && (
              <div style={{ marginInlineStart: 'auto', display: 'flex', flexShrink: 0, borderRadius: 8, overflow: 'hidden', background: 'var(--c-purple)' }}>
                <button onClick={() => reviewAllOrders()} disabled={loadingOrder != null}
                  title="كل الطلبيات في جدول تدقيق واحد — انقر رقم أي طلبية فيه لعرض رسالتها الأصلية"
                  style={{ padding: '7px 16px', background: 'transparent', color: '#fff', border: 'none', fontWeight: 800, fontSize: 12.5, cursor: 'pointer', whiteSpace: 'nowrap' }}>
                  {loadingOrder === -1 ? '⏳ جاري التجميع…' : `🗂️ مراجعة الكل في جدول واحد (${pendingOrders.length})`}
                </button>
                {pendingOrders.length > REVIEW_CHUNK && (
                  <button onClick={() => reviewAllOrders(REVIEW_CHUNK)} disabled={loadingOrder != null}
                    title={`مراجعة ${REVIEW_CHUNK} طلبيات فقط — اضغط مجدداً للدفعة التالية، وما لم تحفظه يُؤجَّل إلى الآخر`}
                    style={{ padding: '7px 12px', background: 'rgba(255,255,255,.18)', color: '#fff', border: 'none', borderInlineStart: '1px solid rgba(255,255,255,.45)', fontWeight: 800, fontSize: 12.5, cursor: 'pointer', whiteSpace: 'nowrap' }}>
                    {REVIEW_CHUNK} فقط
                  </button>
                )}
              </div>
            )}
            {pendingOrders.length > 1 && (
              <button onClick={cancelAllPending} disabled={cancellingAll || loadingOrder != null}
                title="إلغاء كل الطلبيات المعروضة دفعة واحدة بلا حفظ"
                style={{ padding: '7px 14px', background: '#fff', color: '#dc2626', border: '1px solid #fca5a5', borderRadius: 8, fontWeight: 800, fontSize: 12.5, cursor: 'pointer', whiteSpace: 'nowrap' }}>
                {cancellingAll ? '⏳ جاري الإلغاء…' : `🗑️ إلغاء الكل (${pendingOrders.length})`}
              </button>
            )}
            {helpersButton}
            {ownOrdersFeature && <OrderManagerVisibility api={API} token={token} onSaved={loadPendingOrders} />}
          </div>
          {(helpInfo?.helpingFor.length ?? 0) > 0 && (
            <div style={{ fontSize: 11.5, color: '#4338ca', marginTop: -4, marginBottom: 8 }}>
              👥 تساعد في مراجعة طلبيات: {helpInfo!.helpingFor.map(h => h.name).join('، ')}
            </div>
          )}
          <button onClick={() => setPendingListOpen(v => !v)}
            style={{ width: '100%', padding: '7px', background: '#fff', color: '#92400e', border: '1px dashed #fbbf24', borderRadius: 8, fontWeight: 800, fontSize: 12.5, cursor: 'pointer', display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 6 }}>
            {pendingListOpen ? '▲ طيّ الطلبيات' : `▼ عرض الطلبيات (${pendingOrders.length})`}
          </button>
          {pendingListOpen && <div style={{ display: 'flex', flexDirection: 'column', gap: 6, marginTop: 6 }}>
            {pendingOrders.map(o => (
              <div key={o.id} style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap', background: '#fff', border: '1px solid #fde68a', borderRadius: 8, padding: '7px 10px' }}>
                <span style={{ fontSize: 12.5, fontWeight: 600, color: '#1f2937' }}>
                  {o.kind === 'photo' ? '🖼️' : '💬'} {o.rowCount} صنف
                </span>
                {o.senderName && <span style={{ fontSize: 11.5, color: '#64748b' }}>من {o.senderName}</span>}
                {o.originName && (
                  <span title="حُوِّلت إليك لأن أصنافها من ايتماتك — تُحفَظ في ملف لكوديشن الحساب الأصلي"
                    style={{ fontSize: 11, fontWeight: 700, color: '#7c3aed', background: '#f5f3ff', border: '1px solid #ddd6fe', borderRadius: 999, padding: '1px 8px' }}>
                    ↪️ محوَّلة من {o.originName}
                  </span>
                )}
                {o.hiddenFromOwner ? (
                  <span title="لم توافق على ظهورها عند المدير — أنت من يراجعها ويحفظها"
                    style={{ fontSize: 11, fontWeight: 700, color: '#b45309', background: '#fffbeb', border: '1px solid #fcd34d', borderRadius: 999, padding: '1px 8px' }}>
                    🚫 لا تظهر عند {o.ownerName || 'المدير'}
                  </span>
                ) : o.ownerName && (
                  <span title="طلبية عند مدير الشركة صاحب الايتم — تظهر لك أيضاً، ومن يحفظها أولاً تختفي عند الآخر"
                    style={{ fontSize: 11, fontWeight: 700, color: '#0f766e', background: '#f0fdfa', border: '1px solid #99f6e4', borderRadius: 999, padding: '1px 8px' }}>
                    👤 عند {o.ownerName}
                  </span>
                )}
                {o.claimedBy && (
                  <span style={{ fontSize: 11, fontWeight: 700, color: '#b91c1c', background: '#fef2f2', border: '1px solid #fecaca', borderRadius: 999, padding: '1px 8px' }}>
                    ✍️ يحفظها الآن {o.claimedBy}
                  </span>
                )}
                {o.chatTitle && <span style={{ fontSize: 11.5, color: '#94a3b8' }}>({o.chatTitle})</span>}
                {o.readBy === 'parser' && (
                  <span title="قُرئت بالمحلل بلا ذكاء اصطناعي — راجِعها بعناية أثناء التجربة"
                    style={{ fontSize: 11, fontWeight: 700, color: '#0891b2', background: '#ecfeff', border: '1px solid #a5f3fc', borderRadius: 999, padding: '1px 8px' }}>
                    ⚡ بلا ذكاء
                  </span>
                )}
                {o.readBy === 'review' && (
                  <span title="شكلها طلبية لكن لم تُقرأ كاملة — أكمل الكميات والخانات الناقصة قبل الحفظ"
                    style={{ fontSize: 11, fontWeight: 700, color: '#b45309', background: '#fffbeb', border: '1px solid #fcd34d', borderRadius: 999, padding: '1px 8px' }}>
                    ⚠️ تحتاج تدقيق
                  </span>
                )}
                {o.preview && (
                  <span style={{ fontSize: 11.5, color: '#475569', flex: 1, minWidth: 140, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                    {o.preview}
                  </span>
                )}
                <span style={{ fontSize: 11, color: '#94a3b8', whiteSpace: 'nowrap' }}>
                  {new Date(o.createdAt).toLocaleString('en-GB', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' })}
                </span>
                <button onClick={() => reviewOrder(o.id)} disabled={loadingOrder === o.id}
                  style={{ padding: '6px 14px', background: 'var(--c-purple)', color: '#fff', border: 'none', borderRadius: 8, fontWeight: 700, fontSize: 12, cursor: 'pointer', whiteSpace: 'nowrap', marginInlineStart: 'auto' }}>
                  {loadingOrder === o.id ? '⏳' : 'مراجعة'}
                </button>
                <button onClick={() => { if (window.confirm('إلغاء هذه الطلبية نهائياً بلا حفظ أي شيء منها؟')) cancelPendingOrder(o.id); }}
                  style={{ padding: '6px 10px', background: '#fff', color: '#dc2626', border: '1px solid #fecaca', borderRadius: 8, fontWeight: 600, fontSize: 12, cursor: 'pointer', whiteSpace: 'nowrap' }}>
                  إلغاء
                </button>
              </div>
            ))}
          </div>}
        </div>
      )}

      {/* ── الطلبيات المكررة (ترانزيت / بوت / ميركاتو) — العدد وقرار المسح أو الإبقاء ── */}
      <DuplicateReviewCard token={token} style={CARD}
        files={files.filter(isConditionFile).map(f => ({ id: f.id, name: f.originalName, currency: (f.currencyMode ?? f.detectedCurrency) === 'USD' ? 'USD' : 'IQD' }))} />

      {/* ── Add manual / invoice-image sales ─────────────────── */}
      {hasFeature('manual_sales_entry') && (
      <div style={{ ...CARD, padding: '12px 16px', display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12, flexWrap: 'wrap', background: 'var(--c-purple-bg)', borderColor: 'var(--c-purple-border)' }}>
        <div style={{ fontSize: 12.5, color: '#6b21a8', fontWeight: 600, display: 'flex', alignItems: 'center', gap: 8 }}>
          <Icon name="file" size={18} />
          <span>مبيعات من فواتير المذاخر لا تظهر في الملفات؟ أضِفها من صورة الفاتورة أو يدوياً.</span>
        </div>
        <button onClick={() => { setManualMsg(''); setShowManualModal(true); }}
          style={{ padding: '9px 18px', background: 'var(--c-purple)', color: '#fff', border: 'none', borderRadius: 10, fontWeight: 700, fontSize: 13, cursor: 'pointer', whiteSpace: 'nowrap', display: 'inline-flex', alignItems: 'center', gap: 6 }}>
          <Icon name="add" size={15} /> إضافة مبيعات
        </button>
      </div>
      )}

      {manualMsg && (
        <div style={{ ...CARD, background: 'var(--c-success-bg)', borderColor: 'var(--c-success-border)', padding: '9px 14px', fontSize: 13, color: '#065f46', fontWeight: 600 }}>
          <Icon name="checkCircle" size={13} style={{ verticalAlign: 'middle', marginLeft: 4 }} /> {manualMsg}
        </div>
      )}

      {/* ── مبيعات مذاخر ناقصة من ميركاتو (أدوار الإدارة) ──── */}
      {hasFeature('warehouse_gap_import') && (
      <div style={{ ...CARD, padding: '12px 16px', display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12, flexWrap: 'wrap', background: 'var(--c-accent-light)', borderColor: 'var(--c-accent)' }}>
        <div style={{ fontSize: 12.5, color: '#075985', fontWeight: 600, display: 'flex', alignItems: 'center', gap: 8 }}>
          <Icon name="file" size={18} />
          <span>مبيعات صيدليات تمّت عبر المذاخر ولم تظهر في ملف ميركاتو؟ وثّقها عبر نموذج إكسل خاص بفريقك.</span>
        </div>
        <button onClick={() => { setWarehouseGapMsg(''); setShowWarehouseGapModal(true); }}
          style={{ padding: '9px 18px', background: '#0ea5e9', color: '#fff', border: 'none', borderRadius: 10, fontWeight: 700, fontSize: 13, cursor: 'pointer', whiteSpace: 'nowrap', display: 'inline-flex', alignItems: 'center', gap: 6 }}>
          <Icon name="add" size={15} /> نموذج المذاخر
        </button>
      </div>
      )}

      {warehouseGapMsg && (
        <div style={{ ...CARD, background: 'var(--c-success-bg)', borderColor: 'var(--c-success-border)', padding: '9px 14px', fontSize: 13, color: '#065f46', fontWeight: 600 }}>
          <Icon name="checkCircle" size={13} style={{ verticalAlign: 'middle', marginLeft: 4 }} /> {warehouseGapMsg}
        </div>
      )}

      {hasFeature('warehouse_gap_import') && showWarehouseGapModal && (
        <WarehouseGapImportModal
          token={token ?? ''}
          onClose={() => setShowWarehouseGapModal(false)}
          onSaved={async (msg, fileId) => {
            setShowWarehouseGapModal(false);
            setWarehouseGapMsg(msg);
            if (fileId && !activeFileIds.includes(fileId)) onFileActivated(fileId);
            await loadFiles();
            setTimeout(() => setWarehouseGapMsg(''), 12000);
          }}
        />
      )}

      {conditionView && (
        <ConditionFileModal
          fileId={conditionView.id}
          fileName={conditionView.originalName}
          currency={(conditionView.currencyMode ?? conditionView.detectedCurrency) === 'USD' ? 'USD' : 'IQD'}
          token={token}
          canEdit={conditionView.userId === user?.id}
          onClose={() => setConditionView(null)}
        />
      )}
      {auditFile && (
        <CumulativeAuditModal
          fileId={auditFile.id}
          token={token}
          canFix={auditFile.canFix}
          onClose={() => setAuditFile(null)}
          onFixed={() => { loadFiles(); setExpandedBatchesId(null); }}
        />
      )}

      {/* مراجعة طلبيات البوت: نفس بطاقات «طلبيات الفايبر» — تُحفظ في ملف اللكوديشن */}
      {ordersFeature && botPanel && orderDetails.length > 0 && (
        <ViberImportPanel
          api={repOrdersApi} token={token} warehouses={[]} reps={[]} canSend={false}
          botOrders={orderDetails}
          onLegacy={() => { setBotPanel(false); setShowManualModal(true); }}
          onClose={() => { setBotPanel(false); setOrderDetails([]); }}
          onBotCancel={async ids => {
            for (const id of ids) {
              const res = await fetch(`${API}/api/orders/pending/${id}`, { method: 'DELETE', headers: { Authorization: `Bearer ${token}` } });
              // 404 = حُفظت أو حُذفت من مكان آخر — النتيجة نفسها
              if (!res.ok && res.status !== 404) {
                const j = await res.json().catch(() => ({}));
                throw new Error(j.error || j.message || 'تعذّر حذف الطلبية');
              }
            }
            const gone = new Set(ids);
            setPendingOrders(prev => prev.filter(o => !gone.has(o.id)));
          }}
          onChanged={() => {}}
          onBotSaved={async (ids, fileId, summary, done) => {
            const saved = new Set(ids);
            setPendingOrders(prev => prev.filter(o => !saved.has(o.id)));
            if (done) { setBotPanel(false); setOrderDetails([]); }
            setManualMsg(`✅ ${summary}`);
            if (fileId && !activeFileIds.includes(fileId)) onFileActivated(fileId);
            await loadFiles();
            setTimeout(() => setManualMsg(''), 12000);
          }}
        />
      )}

      {/* مراجعة طلبية بوت تفتح نفس المودال بـinitialOrder — الإدخال اليدوي قد
          يكون معطَّلاً بالمميزات ومع ذلك تبقى مراجعة الطلبيات متاحة بمفتاحها. */}
      {(hasFeature('manual_sales_entry') || (ordersFeature && orderDetails.length > 0)) && showManualModal && (
        <ManualSalesModal
          token={token ?? ''}
          files={files.map(f => ({ id: f.id, originalName: f.originalName, detectedCurrency: f.detectedCurrency, rowCount: f.rowCount, uploadedAt: f.uploadedAt }))}
          initialOrders={orderDetails}
          onCancelPending={orderDetails.length ? () => cancelPendingOrders(orderDetails.map(o => o.id)) : undefined}
          onClose={() => { setShowManualModal(false); setOrderDetails([]); }}
          onSaved={async (msg, fileId) => {
            setShowManualModal(false);
            setManualMsg(msg);
            // الصف المعلَّق يحذفه الخادم بعد الحفظ (pendingOrderId) — نُزيله محلياً
            // كي يختفي الشريط فوراً بلا انتظار الاستقصاء.
            if (orderDetails.length) {
              const done = new Set(orderDetails.map(o => o.id));
              setPendingOrders(prev => prev.filter(o => !done.has(o.id)));
            }
            setOrderDetails([]);
            // بلا هذا يبقى ملف الفواتير اليدوية خارج «الملفات المفعّلة»، فتغيب
            // مبيعاته عن كل تقرير يعتمد عليها (الشامل، العلمي، لوحة التحكم) —
            // بخلاف الرفع العادي الذي يُفعّل ملفه الجديد تلقائياً (أعلاه).
            if (fileId && !activeFileIds.includes(fileId)) onFileActivated(fileId);
            await loadFiles();
            setTimeout(() => setManualMsg(''), 12000);
          }}
        />
      )}

      {repNameFileIds && (
        <RepNameMatchModal
          token={token ?? ''}
          fileIds={repNameFileIds}
          onClose={() => setRepNameFileIds(null)}
          onSaved={msg => { setManualMsg(msg); setTimeout(() => setManualMsg(''), 12000); }}
        />
      )}

      {progress > 0 && (
        <div style={{ height: 3, background: '#e2e8f0', borderRadius: 2, marginBottom: 8, overflow: 'hidden' }}>
          <div style={{ height: '100%', background: 'var(--c-accent)', width: `${progress}%`, transition: 'width 0.2s', borderRadius: 2 }} />
        </div>
      )}

      {error && (
        <div style={{ ...CARD, background: 'var(--c-danger-bg)', borderColor: 'var(--c-danger-border)', padding: '10px 14px', display: 'flex', flexDirection: 'column', gap: 4 }}>
          <div style={{ fontSize: 12, color: 'var(--c-danger)', fontWeight: 600, display: 'flex', alignItems: 'center', gap: 5 }}><Icon name="warning" size={13} /> {error}</div>
          {errorDetail && <div style={{ fontSize: 11, color: 'var(--c-danger)', fontFamily: 'monospace', background: '#fff', borderRadius: 4, padding: '4px 8px' }}>{errorDetail}</div>}
        </div>
      )}

      {/* Upload success */}
      {uploadResult && (uploadResult.salesCount !== undefined || uploadResult.returnsCount !== undefined) && (
        <div style={{ ...CARD, background: 'var(--c-success-bg)', borderColor: 'var(--c-success-border)', padding: '8px 14px', display: 'flex', alignItems: 'center', gap: 10, fontSize: 12 }}>
          <Icon name="checkCircle" size={15} style={{ color: 'var(--c-success)' }} />
          <strong style={{ color: 'var(--c-success)' }}>{t.upload.uploadSuccessTitle}</strong>
          {uploadResult.salesCount !== undefined && uploadResult.salesCount > 0 && <span style={{ color: 'var(--c-accent)', display: 'inline-flex', alignItems: 'center', gap: 4 }}><Icon name="uploadSales" size={13} /> {uploadResult.salesCount.toLocaleString('ar-IQ')} {t.upload.rowUnit}</span>}
          {uploadResult.returnsCount !== undefined && uploadResult.returnsCount > 0 && <span style={{ color: 'var(--c-danger)', display: 'inline-flex', alignItems: 'center', gap: 4 }}><Icon name="uploadReturns" size={13} /> {uploadResult.returnsCount.toLocaleString('ar-IQ')} {t.upload.rowUnit}</span>}
        </div>
      )}

      {/* نتيجة الانصهار في الملف التراكمي — أين ذهبت الصفوف، وكم أُسقط كمكرر */}
      {mergeInfo && (
        <div style={{ ...CARD, background: 'var(--c-accent-light)', borderColor: 'var(--c-accent)', padding: '10px 14px', display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap', fontSize: 12 }}>
          <Icon name="link" size={15} style={{ color: 'var(--c-accent)' }} />
          <strong style={{ color: 'var(--c-accent)' }}>دُمج في «{mergeInfo.fileName}»</strong>
          <span style={{ color: '#065f46' }}>أُضيف {mergeInfo.added.toLocaleString('ar-IQ')} صف</span>
          {mergeInfo.skipped > 0 && (
            <span style={{ color: '#b45309' }}>
              أُسقط {mergeInfo.skipped.toLocaleString('ar-IQ')} صف مكرر (موجود مسبقاً)
            </span>
          )}
          {mergeInfo.monthsLabel && <span style={{ color: '#6b7280' }}>الأشهر: {mergeInfo.monthsLabel}</span>}
          {(mergeInfo.superseded?.count ?? 0) > 0 && (
            <span style={{ color: '#b45309', fontWeight: 700 }}>استُبدل الملف السابق — استُبعد {mergeInfo.superseded!.count!.toLocaleString('ar-IQ')} سطر قديم</span>
          )}
          <span style={{ color: '#6b7280' }}>— إجمالي الملف الآن {mergeInfo.totalRows.toLocaleString('ar-IQ')} صف</span>
        </div>
      )}

      {/* Normalization panel */}
      {uploadResult?.normalizations && uploadResult.normalizations.length > 0 && (
        <div style={{ ...CARD, background: 'var(--c-warning-bg)', borderColor: '#fcd34d', padding: 0 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '8px 14px', cursor: 'pointer' }} onClick={() => setShowNorm(v => !v)}>
            <Icon name="warning" size={14} style={{ color: 'var(--c-warning)' }} />
            <span style={{ fontSize: 12, color: 'var(--c-warning)', fontWeight: 600 }}>{t.upload.normCount} {uploadResult.normalizations.length} {t.upload.normSuffix}</span>
            <span style={{ fontSize: 11, color: 'var(--c-warning)', marginRight: 'auto' }}>{showNorm ? '▲' : '▼'}</span>
          </div>
          {showNorm && (
            <div style={{ borderTop: '1px solid #fcd34d', padding: '8px 14px', overflowY: 'auto', maxHeight: 200 }}>
              <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 11 }}>
                <thead>
                  <tr style={{ background: '#fef3c7' }}>
                    {[t.upload.normColType, t.upload.normColFrom, t.upload.normColTo, t.upload.normColSource].map(h => (
                      <th key={h} style={{ padding: '4px 8px', textAlign: 'right', borderBottom: '1px solid #fcd34d', color: '#78350f' }}>{h}</th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {uploadResult.normalizations.map((n, i) => (
                    <tr key={i} style={{ borderBottom: '1px solid #fef3c7' }}>
                      <td style={{ padding: '3px 8px', color: 'var(--c-warning)' }}>{n.entityType === 'item' ? t.upload.entityItem : n.entityType === 'rep' ? t.upload.entityRep : t.upload.entityCompany}</td>
                      <td style={{ padding: '3px 8px', color: 'var(--c-danger)', textDecoration: 'line-through' }}>{n.from}</td>
                      <td style={{ padding: '3px 8px', color: 'var(--c-success)', fontWeight: 700 }}>{n.to}</td>
                      <td style={{ padding: '3px 8px', color: '#6b7280' }}>{n.source === 'db' ? t.upload.sourceDb : t.upload.sourceFile}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {/* Unknown items */}
      {uploadResult?.unknownItems && uploadResult.unknownItems.length > 0 && (
        <div style={{ ...CARD, background: '#fff7ed', borderColor: '#fb923c', padding: '8px 14px' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 6, flexWrap: 'wrap' }}>
            <div style={{ fontSize: 12, color: '#9a3412', fontWeight: 700 }}>🆕 {uploadResult.unknownItems.length} ايتم غير موجود في الكتالوج</div>
            <button
              onClick={() => openCatalogModal(uploadResult.unknownItems ?? [])}
              disabled={catalogLoading}
              style={{ marginRight: 'auto', background: '#ea580c', color: '#fff', border: 'none', borderRadius: 7, padding: '5px 14px', fontSize: 12, fontWeight: 700, cursor: catalogLoading ? 'wait' : 'pointer' }}
            >
              {catalogLoading ? <><Icon name="loading" size={12} className="icon-spin" /> جاري التحميل...</> : <><Icon name="folder" size={12} /> معالجة (ربط / إضافة للكتالوج)</>}
            </button>
          </div>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4 }}>
            {uploadResult.unknownItems.map((name, i) => (
              <span key={i} style={BADGE('var(--c-warning-bg)', 'var(--c-warning)', 'var(--c-warning-border)')}>{name}</span>
            ))}
          </div>
        </div>
      )}

      {/* Items with an unclear company value (e.g. "null"/"N-A" in the source file) —
          skipped instead of being turned into a fake company; user assigns manually. */}
      {uploadResult?.unclearCompanyItems && uploadResult.unclearCompanyItems.length > 0 && (
        <div style={{ ...CARD, background: '#fff7ed', borderColor: '#fb923c', padding: '8px 14px' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 6, flexWrap: 'wrap' }}>
            <div style={{ fontSize: 12, color: '#9a3412', fontWeight: 700 }}>
              ⚠️ {uploadResult.unclearCompanyItems.length} ايتم كانت قيمة الشركة له غير واضحة بالملف (مثل null/N-A) — لم يُربط بأي شركة تلقائياً، مبيعاته وإرجاعاته محفوظة بالكامل
            </div>
            {onSwitchToItems && (
              <button
                onClick={onSwitchToItems}
                style={{ marginRight: 'auto', background: '#ea580c', color: '#fff', border: 'none', borderRadius: 7, padding: '5px 14px', fontSize: 12, fontWeight: 700, cursor: 'pointer' }}
              >
                <Icon name="folder" size={12} /> تحديد الشركة من صفحة الايتمات
              </button>
            )}
          </div>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4 }}>
            {uploadResult.unclearCompanyItems.map((name, i) => (
              <span key={i} style={BADGE('var(--c-warning-bg)', 'var(--c-warning)', 'var(--c-warning-border)')}>{name}</span>
            ))}
          </div>
        </div>
      )}

      {/* Dedup result */}
      {dedupResult && showDedupDetail && dedupResult.count > 0 && (
        <div style={{ ...CARD, background: 'var(--c-accent-light)', borderColor: '#93c5fd', padding: '8px 14px' }}>
          <div style={{ fontSize: 12, fontWeight: 700, color: '#1e3a5f', marginBottom: 6 }}>{t.upload.dedupScanHeader} ({dedupResult.count})</div>
          <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 11 }}>
            <thead>
              <tr style={{ background: 'var(--c-accent-light)' }}>
                {[t.upload.normColType, t.upload.dedupColDuplicate, t.upload.dedupColMerge].map(h => (
                  <th key={h} style={{ padding: '3px 8px', textAlign: 'right', borderBottom: '1px solid #93c5fd', color: 'var(--c-accent)' }}>{h}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {dedupResult.normalizations.map((n: any, i: number) => (
                <tr key={i} style={{ borderBottom: '1px solid var(--c-accent-light)' }}>
                  <td style={{ padding: '3px 8px', color: 'var(--c-accent)' }}>{n.entityType === 'item' ? t.upload.entityItem : n.entityType === 'rep' ? t.upload.entityRep : t.upload.entityCompany}</td>
                  <td style={{ padding: '3px 8px', color: 'var(--c-danger)' }}>{n.from}</td>
                  <td style={{ padding: '3px 8px', color: 'var(--c-success)', fontWeight: 700 }}>{n.to}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <button onClick={() => dedupNames(true)} disabled={deduping} style={{ ...BTN_PRI, marginTop: 8, display: 'inline-flex', alignItems: 'center', gap: 5 }}>
            {deduping ? <Icon name="loading" size={13} className="icon-spin" /> : <Icon name="transfer" size={13} />} {t.upload.dedupApplyBtn}
          </button>
        </div>
      )}

      {cleanResult && (
        <div style={{ ...CARD, background: 'var(--c-success-bg)', borderColor: 'var(--c-success-border)', padding: '7px 14px', fontSize: 12, color: '#065f46', fontWeight: 600 }}>
          <Icon name="check" size={13} style={{ verticalAlign: 'middle', marginLeft: 4 }} /> {t.upload.cleanSuccessPrefix} {cleanResult.areas} {t.upload.cleanSuccessArea} {t.upload.cleanSuccessAnd} {cleanResult.items} {t.upload.cleanSuccessItem}
        </div>
      )}

      {dedupResult && !showDedupDetail && (
        <div style={{ ...CARD, background: 'var(--c-accent-light)', borderColor: '#93c5fd', padding: '7px 14px', fontSize: 12, color: '#1e3a5f', fontWeight: 600, cursor: dedupResult.count > 0 ? 'pointer' : 'default' }}
          onClick={() => dedupResult.count > 0 && setShowDedupDetail(v => !v)}>
          {dedupResult.count === 0 ? t.upload.dedupNoSimilar : (
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}><Icon name="transfer" size={13} /> {t.upload.dedupUnified} {dedupResult.count} {t.upload.dedupNamesUnit} — اضغط للتفاصيل ▼</span>
          )}
        </div>
      )}

      {/* Close 3-dots menu on outside click */}
      {openMenuId !== null && (
        <div style={{ position: 'fixed', inset: 0, zIndex: 999 }} onClick={() => setOpenMenuId(null)} />
      )}

      {/* ── Files List ──────────────────────────────────────── */}
      <div style={{ marginTop: 20 }}>
        <div style={{ fontSize: 13, fontWeight: 700, color: '#374151', marginBottom: 8, borderBottom: '1px solid #e2e8f0', paddingBottom: 6, display: 'flex', alignItems: 'center', gap: 6 }}>
          <Icon name="file" size={14} /> {t.upload.filesTitle}
          <button
            onClick={openMergeModal}
            style={{ marginRight: 'auto', border: '1px solid var(--c-purple-border)', background: 'var(--c-purple-bg)', color: 'var(--c-purple)', borderRadius: 8, padding: '4px 12px', fontSize: 11.5, fontWeight: 700, cursor: 'pointer', display: 'inline-flex', alignItems: 'center', gap: 5 }}
            title="اجمع ملفات الأشهر الحالية في ملف تراكمي واحد لكل مصدر، مع إسقاط الطلبيات المكررة بينها"
          >
            <Icon name="transfer" size={12} /> دمج الملفات الحالية
          </button>
        </div>

        {filesLoading ? (
          <div style={{ textAlign: 'center', padding: '28px', color: '#94a3b8', fontSize: 13 }}>⏳ {t.upload.filesLoading}</div>
        ) : files.length === 0 ? (
          <div style={{ textAlign: 'center', padding: '28px', color: '#94a3b8', background: '#f8fafc', borderRadius: 8, fontSize: 13 }}>{t.upload.noFiles}</div>
        ) : (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
            {(() => {
              // ملف الكوديشن يُعرض مباشرةً تحت ملف ميركاتو الشقيق (كأنهما ملف واحد).
              const conds = files.filter(isConditionFile);
              const placed = new Set<number>();
              const out: UploadedFile[] = [];
              for (const f of files) {
                if (isConditionFile(f)) continue;
                out.push(f);
                for (const c of conds) if (!placed.has(c.id) && isMercatoSiblingOf(f, c)) { out.push(c); placed.add(c.id); }
              }
              for (const c of conds) if (!placed.has(c.id)) out.push(c);
              return out;
            })().map(f => {
              const isActive = activeFileIds.includes(f.id);
              const isCond = isConditionFile(f);
              const mercatoSibling = isCond ? files.find(m => isMercatoSiblingOf(m, f)) : undefined;
              const condSibling = !isCond ? files.find(c => isConditionFile(c) && isMercatoSiblingOf(f, c)) : undefined;
              const shares = f.fileShares ?? [];
              const isSharedToMe = shares.some(s => s.userId === user?.id) && f.userId !== user?.id;
              const isSharedByMe = f.userId === user?.id && shares.length > 0;
              const shareCount   = shares.length;

              const typeMeta =
                f.fileType === 'returns' ? { label: t.upload.typeReturnsLabel, color: 'var(--c-danger)', bg: 'var(--c-danger-bg)', border: 'var(--c-danger-border)' } :
                f.fileType === 'auto'    ? { label: t.upload.typeAutoLabel,    color: 'var(--c-purple)', bg: 'var(--c-purple-bg)', border: 'var(--c-purple-border)' } :
                // 'matrix' folded from its own cyan into the danger-red family (3-hue reduction) — sales/auto
                // now share blue (purple already aliases to accent) while returns/matrix share red; the text
                // label still disambiguates the two red badges, so this doesn't cost the user any information.
                f.fileType === 'matrix' ? { label: t.upload.typeMatrixLabel,   color: 'var(--c-danger)', bg: 'var(--c-danger-bg)', border: 'var(--c-danger-border)' } :
                                          { label: t.upload.typeSalesLabel,    color: 'var(--c-accent)', bg: 'var(--c-accent-light)', border: 'var(--c-accent)' };

              const currIsDollar = (f.currencyMode ?? f.detectedCurrency) === 'USD';
              const fileChips = (() => {
                      const chip = (c: string, bg: string, bd: string, clickable = false): React.CSSProperties => ({
                        display: 'inline-flex', alignItems: 'center', gap: 3, height: 24, padding: '0 7px',
                        borderRadius: 999, border: `1px solid ${bd}`, background: bg, color: c,
                        fontSize: 10.5, fontWeight: 700, lineHeight: 1, flexShrink: 0,
                        cursor: clickable ? 'pointer' : 'default',
                      });
                      const typeIcon = f.fileType === 'returns' ? 'uploadReturns' : f.fileType === 'auto' ? 'uploadAuto' : f.fileType === 'matrix' ? 'netBalance' : 'uploadSales';
                      const chev = (open: boolean) => (
                        <span style={{ fontSize: 8, display: 'inline-block', transform: open ? 'rotate(180deg)' : 'none', transition: 'transform .15s' }}>▼</span>
                      );
                      return (
                        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4, flexWrap: 'wrap' }}>
                          {!(isMobile && (f.fileType ?? 'sales') === 'sales') && (
                          <span title={typeMeta.label.replace(/^\S+\s*/, '')} style={chip(typeMeta.color, typeMeta.bg, typeMeta.border)}>
                            <Icon name={typeIcon as any} size={12} />
                          </span>
                          )}
                          {isCond && (
                            <button
                              onClick={(e) => { e.stopPropagation(); setConditionView(f); }}
                              style={chip('var(--c-warning)', 'var(--c-warning-bg)', 'var(--c-warning-border)', true)}
                              title="ملف اللكوديشن — طلبيات بوت تلكرام وإكسل اللكوديشن، تُحتسب مع ميركاتو. اضغط لفتحه (شيت لكل مندوب) أو تصديره إكسل."
                            ><Icon name="file" size={12} /><span>لكوديشن</span></button>
                          )}
                          {f.sourceSystem === 'mercato' && !isCond && (
                            <button
                              onClick={(e) => { e.stopPropagation(); setRepNameFileIds([f.id]); }}
                              style={chip('var(--c-warning)', 'var(--c-warning-bg)', 'var(--c-warning-border)', true)}
                              title="ملف ميركاتو — طلبيات المندوبين العلميين عبر المذاخر العامة. اضغط لمطابقة أسماء المندوبين في الملف مع سجلاتهم في التطبيق."
                            ><Icon name="pharmacy" size={12} /></button>
                          )}
                          {f.isCumulative && (
                            <button
                              onClick={(e) => { e.stopPropagation(); toggleBatches(f.id); }}
                              style={chip('var(--c-purple)', 'var(--c-purple-bg)', 'var(--c-purple-border)', true)}
                              title={`ملف تراكمي — كل الأشهر بداخله${f._count?.mergeBatches ? ` (${f._count.mergeBatches} رفعة)` : ''}. اضغط لعرض الرفعات التي انصهرت فيه.`}
                            >
                              <Icon name="transfer" size={12} />
                              {!!f._count?.mergeBatches && <span>{f._count.mergeBatches}</span>}
                              {chev(expandedBatchesId === f.id)}
                            </button>
                          )}
                          {isActive && !isMobile && (
                            <span title={t.upload.statusActive} style={chip('var(--c-success)', 'var(--c-success-bg)', 'var(--c-success-border)')}>
                              <Icon name="checkCircle" size={12} />
                            </span>
                          )}
                          {isSharedByMe && (
                            <button
                              onClick={(e) => { e.stopPropagation(); setExpandedSharesId(expandedSharesId === f.id ? null : f.id); }}
                              style={chip('var(--c-purple)', expandedSharesId === f.id ? 'var(--c-purple-bg)' : 'var(--c-surface)', 'var(--c-purple-border)', true)}
                              title={`مُزامَن مع ${shareCount} مندوب — اضغط لعرضهم`}
                            >
                              <Icon name="link" size={12} /><span>{shareCount}</span>
                              {chev(expandedSharesId === f.id)}
                            </button>
                          )}
                          {isSharedToMe && (
                            <span title="مشارك معك" style={chip('var(--c-warning)', '#fef3c7', '#fcd34d')}>
                              <Icon name="import" size={12} />
                            </span>
                          )}
                        </span>
                      );
                    })();


              return (
                <div key={f.id} onClick={() => onFileActivated(f.id)} style={{
                  ...CARD,
                  marginBottom: 0,
                  cursor: 'pointer',
                  ...(isMobile ? { padding: '8px 10px' } : {}),
                  // ملتصق بملف ميركاتو أعلاه: إزاحة + خط ربط على جهة البداية.
                  ...(mercatoSibling ? { marginInlineStart: isMobile ? 14 : 28, marginTop: -4, borderInlineStart: '4px solid var(--c-warning-border)' } : {}),
                  borderColor: isActive ? 'var(--c-success-border)' : isSharedToMe ? 'var(--c-warning-border)' : '#e2e8f0',
                  background: isActive ? 'var(--c-success-bg)' : isSharedToMe ? 'var(--c-warning-bg)' : '#fff',
                }}>
                  {/* ── Row 1: name + badges + 3-dots menu ── */}
                  <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'nowrap' }}>
                    {/* 3-dots menu on visual left */}
                    <div style={{ position: 'relative', flexShrink: 0 }}>
                      <button
                        onClick={(e) => {
                          e.stopPropagation();
                          if (openMenuId === f.id) { setOpenMenuId(null); return; }
                          // Flip the menu upward when there isn't enough room below the
                          // button (e.g. the last file card in a long list) so its lower
                          // options aren't clipped by the viewport edge.
                          const rect = e.currentTarget.getBoundingClientRect();
                          setMenuOpenUp(window.innerHeight - rect.bottom < 280);
                          setOpenMenuId(f.id);
                        }}
                        style={{
                          width: 28, height: 28, border: '1px solid #e2e8f0', borderRadius: 6,
                          background: openMenuId === f.id ? '#f1f5f9' : '#fff',
                          cursor: 'pointer', fontSize: 16, color: '#64748b',
                          display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 0,
                        }}
                        title="الخيارات"
                      >⋮</button>

                      {openMenuId === f.id && (
                        <div onClick={e => e.stopPropagation()} style={{
                          position: 'absolute', right: 0, zIndex: 1000,
                          ...(menuOpenUp ? { bottom: 'calc(100% + 4px)' } : { top: 'calc(100% + 4px)' }),
                          background: '#fff', border: '1px solid #e2e8f0', borderRadius: 8,
                          boxShadow: '0 4px 16px rgba(0,0,0,0.12)', minWidth: 190,
                          maxHeight: '70vh', overflowY: 'auto',
                          padding: '4px 0', direction: 'rtl',
                        }}>
                          {/* Activate/Deactivate */}
                          <button onClick={() => { onFileActivated(f.id); setOpenMenuId(null); }} style={{ ...MENU_ITEM_STYLE, display: 'flex', alignItems: 'center', gap: 6 }}>
                            {isActive ? <><Icon name="checkCircle" size={13} /> إلغاء التفعيل</> : <><Icon name="target" size={13} /> تفعيل الملف</>}
                          </button>

                          {/* Analyze */}
                          <button onClick={() => { handleAnalyze(f); setOpenMenuId(null); }} disabled={analyzing && analyzeFile?.id === f.id} style={{ ...MENU_ITEM_STYLE, display: 'flex', alignItems: 'center', gap: 6 }}>
                            <Icon name="aiBot" size={13} /> تحليل الملف
                          </button>

                          {isCond && (
                            <button onClick={() => { setConditionView(f); setOpenMenuId(null); }} style={{ ...MENU_ITEM_STYLE, display: 'flex', alignItems: 'center', gap: 6 }}>
                              <Icon name="file" size={13} /> فتح اللكوديشن (شيت لكل مندوب)
                            </button>
                          )}

                          {isCond && !mercatoSibling && !['scientific_rep', 'commercial_rep'].includes(user?.role ?? '') && (
                            <button onClick={() => { setOpenMenuId(null); moveConditionToShared(f); }} disabled={deleting === f.id}
                              style={{ ...MENU_ITEM_STYLE, display: 'flex', alignItems: 'center', gap: 6 }}
                              title="انقل صفوف هذا الملف إلى ملف اللكوديشن المشترك للمكتب ثم احذفه">
                              <Icon name="transfer" size={13} /> نقل إلى ملف اللكوديشن المشترك
                            </button>
                          )}

                          {/* تعديل الملف — للمالك فقط */}
                          {f.userId === user?.id && (
                            <button onClick={() => { setEditorFile({ id: f.id, name: f.originalName }); setOpenMenuId(null); }} style={{ ...MENU_ITEM_STYLE, display: 'flex', alignItems: 'center', gap: 6 }}>
                              <Icon name="edit" size={13} /> تعديل الملف
                            </button>
                          )}

                          {/* إعادة تسمية — للمالك فقط، يظهر الاسم الجديد لكل من شارَكهم الملف */}
                          {f.userId === user?.id && (
                            <button onClick={() => { openRenameModal(f); setOpenMenuId(null); }} style={{ ...MENU_ITEM_STYLE, display: 'flex', alignItems: 'center', gap: 6 }}>
                              <Icon name="edit" size={13} /> إعادة تسمية
                            </button>
                          )}

                          {/* Currency convert */}
                          {hasFeature('currency_convert') && (
                            <button onClick={() => { openCurrencyModal(f); setOpenMenuId(null); }} style={{ ...MENU_ITEM_STYLE, display: 'flex', alignItems: 'center', gap: 6 }}>
                              <Icon name="money" size={13} /> تحويل العملة
                            </button>
                          )}

                          {/* Sync with reps — manager only */}
                          {f.userId === user?.id && ['admin','manager','company_manager','team_leader','supervisor','product_manager','office_manager','office_employee'].includes(user?.role ?? '') && (
                            <button onClick={() => { openShareModal(f); setOpenMenuId(null); }} style={{ ...MENU_ITEM_STYLE, display: 'flex', alignItems: 'center', gap: 6 }}>
                              <Icon name="link" size={13} /> {isSharedByMe ? `مزامنة (${shareCount})` : 'مزامنة مع مندوبين'}
                            </button>
                          )}

                          {/* Download my sales — shared recipient */}
                          {isSharedToMe && (
                            <button onClick={() => { downloadUserSalesExcel(f.id); setOpenMenuId(null); }} disabled={exporting === `${f.id}-me`} style={{ ...MENU_ITEM_STYLE, display: 'flex', alignItems: 'center', gap: 6 }}>
                              <Icon name="import" size={13} /> تحميل مبيعاتي
                            </button>
                          )}

                          <div style={{ height: 1, background: '#f1f5f9', margin: '4px 0' }} />

                          {/* Delete — immediate, no confirmation step */}
                          <button onClick={() => { setOpenMenuId(null); deleteFile(f.id); }} disabled={deleting === f.id}
                            style={{ ...MENU_ITEM_STYLE, color: 'var(--c-danger)', display: 'flex', alignItems: 'center', gap: 6 }}>
                            {deleting === f.id ? <Icon name="loading" size={13} className="icon-spin" /> : <Icon name="delete" size={13} />} حذف الملف
                          </button>
                        </div>
                      )}
                    </div>

                    {/* File name */}
                    <span style={{ fontSize: 13, fontWeight: 700, color: '#0f172a', flex: '1 1 160px', minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                      {f.originalName}
                      {mercatoSibling && !isMobile && (
                        <span style={{ fontSize: 10.5, fontWeight: 600, color: '#92400e', marginInlineStart: 8 }}>🔗 مرتبط بـ«{mercatoSibling.originalName}»</span>
                      )}
                    </span>
                    {/* ── حالة الملف: شارات أيقونية صغيرة بتلميحات — كل شارة تحتفظ بوظيفتها ── */}
                    {!isMobile && fileChips}
                  </div>

                  {/* ── Expanded reps row ── */}
                  {isSharedByMe && expandedSharesId === f.id && (
                    <div onClick={e => e.stopPropagation()} style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginTop: 8, paddingTop: 8, borderTop: '1px dashed #e2e8f0' }}>
                      {shares.map(s => (
                        <span key={s.userId} style={BADGE('var(--c-purple-bg)', 'var(--c-purple)', 'var(--c-purple-border)')}>
                          <Icon name="link" size={11} /> {s.user.displayName || s.user.username}
                        </span>
                      ))}
                    </div>
                  )}

                  {/* ── الرفعات داخل الملف التراكمي ── */}
                  {expandedBatchesId === f.id && (
                    <div onClick={e => e.stopPropagation()} style={{ marginTop: 8, paddingTop: 8, borderTop: '1px dashed #e2e8f0' }}>
                      <div style={{ display: 'flex', justifyContent: 'flex-end', marginBottom: 6 }}>
                        <button
                          onClick={() => setAuditFile({ id: f.id, canFix: f.userId === user?.id })}
                          title="فحص هل دخلت صفوف نفس الإكسل الملف مرتين عبر رفعتين — مع المبيع الصحيح لكل شهر"
                          style={{ border: '1px solid #fdba74', background: '#fff7ed', color: '#c2410c', borderRadius: 6, padding: '3px 10px', fontSize: 11.5, fontWeight: 700, cursor: 'pointer' }}
                        >
                          🔍 تدقيق التكرار
                        </button>
                      </div>
                      {batchesLoading ? (
                        <div style={{ fontSize: 12, color: '#94a3b8' }}>جاري التحميل…</div>
                      ) : batches.length === 0 ? (
                        <div style={{ fontSize: 12, color: '#94a3b8' }}>لا توجد رفعات مسجّلة بعد — الصفوف الحالية كانت في الملف قبل تفعيل التراكم.</div>
                      ) : (
                        <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                          {batchSummary && (
                            <div style={{ display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap', fontSize: 12, color: '#334155', background: '#eff6ff', border: '1px solid #bfdbfe', borderRadius: 8, padding: '6px 10px' }}>
                              <span style={{ fontWeight: 700 }}>📁 {batchSummary.total.toLocaleString('ar-IQ')} ملف مرفوع</span>
                              {batchSummary.active < batchSummary.total && (
                                <span style={{ color: '#b45309' }}>({batchSummary.active.toLocaleString('ar-IQ')} مفعّل، {(batchSummary.total - batchSummary.active).toLocaleString('ar-IQ')} موقوف)</span>
                              )}
                              {batchSummary.firstDate && batchSummary.lastDate && (
                                <span title="أول وآخر تاريخ طلبية في الملف (الملفات المفعّلة فقط)">
                                  🧾 الطلبيات من <b>{fmtDate(batchSummary.firstDate)}</b> إلى <b>{fmtDate(batchSummary.lastDate)}</b>
                                </span>
                              )}
                            </div>
                          )}
                          <BatchMonthGroups batches={batches} renderBatch={(b, i, itemsBtn) => (
                            <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap', background: b.isActive ? '#f8fafc' : '#f1f5f9', border: '1px solid #e2e8f0', borderRadius: 8, padding: '6px 10px', fontSize: 11.5, opacity: b.isActive ? 1 : 0.6 }}>
                              <span style={{ color: '#94a3b8', fontWeight: 700 }}>#{(batches.length - i).toLocaleString('ar-IQ')}</span>
                              <span style={{ fontWeight: 700, color: '#0f172a', flex: '1 1 140px', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', textDecoration: b.isActive ? 'none' : 'line-through' }}>{b.originalName}</span>
                              {!b.isActive && <span style={{ background: '#fef3c7', color: '#92400e', borderRadius: 999, padding: '1px 8px', fontWeight: 700 }}>موقوف</span>}
                              {b.monthsLabel && <span style={{ color: '#2563eb' }}>🗓️ {b.monthsLabel}</span>}
                              {b.firstDate && b.lastDate && (
                                <span style={{ color: '#475569' }} title="أول وآخر تاريخ طلبية في هذا الملف">
                                  🧾 {fmtDate(b.firstDate)} ← {fmtDate(b.lastDate)}
                                </span>
                              )}
                              <span style={{ color: '#065f46' }}>+{Math.max(0, b.rowsAdded).toLocaleString('ar-IQ')}</span>
                              {b.rowsSkipped > 0 && <span style={{ color: '#b45309' }}>مكرر {b.rowsSkipped.toLocaleString('ar-IQ')}</span>}
                              <span style={{ color: '#94a3b8' }} title="تاريخ الرفع">{fmtDate(b.uploadedAt)}</span>
                              {itemsBtn}
                              {f.userId === user?.id && (
                                <button
                                  onClick={() => toggleBatchActive(f.id, b)}
                                  disabled={togglingBatch === b.id}
                                  title={b.isActive ? 'إخفاء بيانات هذا الملف من كل التحليلات (بلا حذف)' : 'إعادة بيانات هذا الملف إلى التحليلات'}
                                  style={{ border: `1px solid ${b.isActive ? '#fcd34d' : '#86efac'}`, background: b.isActive ? '#fffbeb' : '#f0fdf4', color: b.isActive ? '#92400e' : '#166534', borderRadius: 6, padding: '2px 8px', fontSize: 11, cursor: 'pointer' }}
                                >
                                  {togglingBatch === b.id ? '…' : b.isActive ? 'إيقاف' : 'تفعيل'}
                                </button>
                              )}
                              {b.storedFilename && (
                                <button
                                  onClick={() => downloadBatch(f.id, b.id, b.originalName)}
                                  title="تنزيل ملف الإكسل الأصلي لهذه الرفعة"
                                  style={{ border: '1px solid #cbd5e1', background: '#fff', color: '#475569', borderRadius: 6, padding: '2px 8px', fontSize: 11, cursor: 'pointer' }}
                                >
                                  تنزيل
                                </button>
                              )}
                              <button
                                onClick={() => deleteBatch(f.id, b.id, b.originalName)}
                                disabled={deletingBatch === b.id}
                                title="حذف هذه الرفعة وحدها من الملف"
                                style={{ border: '1px solid var(--c-danger-border)', background: 'var(--c-danger-bg)', color: 'var(--c-danger)', borderRadius: 6, padding: '2px 8px', fontSize: 11, cursor: 'pointer' }}
                              >
                                {deletingBatch === b.id ? '…' : 'حذف'}
                              </button>
                            </div>
                          )} />
                        </div>
                      )}
                    </div>
                  )}

                  {/* ── Row 2: meta (no row count) ── */}
                  <div style={{ display: 'flex', alignItems: 'center', gap: isMobile ? 5 : 12, flexWrap: 'wrap', marginTop: isMobile ? 5 : 6, fontSize: 11, color: '#64748b' }}>
                    {isMobile && fileChips}
                    {isMobile
                      ? <span style={{ color: '#94a3b8' }}>{new Date(f.uploadedAt).toLocaleDateString('en-GB', { day: '2-digit', month: '2-digit' })}</span>
                      : <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}><Icon name="calendar" size={12} /> {fmtDate(f.uploadedAt)}</span>}
                    {!!f._count?.columnFilters && (
                      <button
                        onClick={(e) => { e.stopPropagation(); setEditorFile({ id: f.id, name: f.originalName }); setOpenMenuId(null); }}
                        title="بعض الأعمدة مفلترة في هذا الملف — القيم المستبعدة مخفية من كل التحليل والتقارير. اضغط لمراجعة الفلتر"
                        style={{ ...BADGE('var(--c-warning-bg)', 'var(--c-warning)', 'var(--c-warning-border)'), cursor: 'pointer' }}
                      >
                        🔽 مفلتر ({f._count.columnFilters})
                      </button>
                    )}
                    {/* الهاتف: الدينار هو الافتراضي فلا شارة له — الدولار وحده يُعلَّم */}
                    {isMobile && !currIsDollar ? null : hasFeature('currency_convert') ? (
                      <button
                        onClick={(e) => { e.stopPropagation(); toggleCurrency(f); }}
                        title={currIsDollar ? 'تحويل إلى دينار عراقي' : 'تحويل إلى دولار'}
                        style={{ ...BADGE(currIsDollar ? 'var(--c-warning-bg)' : 'var(--c-success-bg)', currIsDollar ? 'var(--c-warning)' : 'var(--c-success)', currIsDollar ? 'var(--c-warning-border)' : 'var(--c-success-border)'), cursor: 'pointer' }}
                      >
                        {currIsDollar ? (isMobile ? '$' : '$ USD') : (isMobile ? 'IQD' : 'IQD د.ع')}
                      </button>
                    ) : (
                      <span style={BADGE(currIsDollar ? 'var(--c-warning-bg)' : 'var(--c-success-bg)', currIsDollar ? 'var(--c-warning)' : 'var(--c-success)', currIsDollar ? 'var(--c-warning-border)' : 'var(--c-success-border)')}>
                        {currIsDollar ? (isMobile ? '$' : '$ USD') : (isMobile ? 'IQD' : 'IQD د.ع')}
                      </span>
                    )}
                    <button
                      onClick={(e) => { e.stopPropagation(); onFileActivated(f.id); }}
                      title={isActive ? 'إلغاء التفعيل' : 'تفعيل الملف'}
                      style={{
                        border: isActive ? '1px solid var(--c-success-border)' : '1px solid #cbd5e1',
                        borderRadius: 20,
                        padding: '2px 10px',
                        background: isActive ? 'var(--c-success-bg)' : '#f8fafc',
                        cursor: 'pointer',
                        fontSize: 11,
                        fontWeight: 700,
                        color: isActive ? 'var(--c-success)' : '#64748b',
                        transition: 'background 0.15s, border-color 0.15s',
                        flexShrink: 0,
                        display: 'inline-flex',
                        alignItems: 'center',
                        gap: 4,
                      }}
                    >
                      {isActive ? <><Icon name="checkCircle" size={11} /> نشط</> : <><Icon name="target" size={11} /> تفعيل</>}
                    </button>
                    {isCond && !isMobile && (
                      <button
                        onClick={(e) => { e.stopPropagation(); setConditionView(f); }}
                        title="فتح الملف — عرض البيانات (شيت لكل مندوب)"
                        style={{ border: '1px solid var(--c-warning-border)', borderRadius: 20, padding: '2px 10px', background: '#fff', color: 'var(--c-warning)', cursor: 'pointer', fontSize: 11, fontWeight: 700, flexShrink: 0 }}
                      >
                        فتح
                      </button>
                    )}
                    {condSibling && (() => {
                      // ميركاتو + الكوديشن كملف واحد: تفعيل/تعطيل الاثنين بضغطة (كلٌّ يبقى قابلاً للتبديل وحده).
                      const both = isActive && activeFileIds.includes(condSibling.id);
                      return (
                        <button
                          onClick={(e) => {
                            e.stopPropagation();
                            if (both) { onFileActivated(f.id); onFileActivated(condSibling.id); return; }
                            if (!isActive) onFileActivated(f.id);
                            if (!activeFileIds.includes(condSibling.id)) onFileActivated(condSibling.id);
                          }}
                          title={both ? 'إلغاء تفعيل ميركاتو واللكوديشن معاً' : 'تفعيل ميركاتو واللكوديشن معاً'}
                          style={{ border: '1px solid var(--c-warning-border)', borderRadius: 20, padding: '2px 10px', background: both ? 'var(--c-warning-bg)' : '#fff', color: 'var(--c-warning)', cursor: 'pointer', fontSize: 11, fontWeight: 700, flexShrink: 0 }}
                        >
                          🔗 {isMobile ? (both ? '✓ الاثنين' : '+ لكوديشن') : (both ? 'إلغاء الاثنين' : 'مع اللكوديشن')}
                        </button>
                      );
                    })()}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>


      {/* Analysis Output */}
      {analyzeFile && (
        <div className="analysis-output" style={{ marginTop: '1.5rem' }}>
          <h3 className="analysis-output-title">
            {t.upload.analysisTitle}: <em style={{ fontWeight: 400 }}>{analyzeFile.originalName}</em>
          </h3>
          {analyzing ? (
            <div style={{ padding: '2rem', textAlign: 'center', color: '#6b7280' }}>
              {t.upload.analyzingText}
            </div>
          ) : (
            <>
              <AnalysisRenderer text={analysisText} />
              {analysisText && <ReportAiButton feature="file-analysis" question={analyzeFile.originalName} content={analysisText} />}
            </>
          )}
        </div>
      )}

      {/* Currency Modal */}
      {currencyModal && (
        <div
          style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.45)', zIndex: 1000, display: 'flex', alignItems: 'center', justifyContent: 'center' }}
          onClick={() => setCurrencyModal(null)}
        >
          <div
            className="m-dialog"
            style={{ background: '#fff', borderRadius: 16, padding: '2rem', minWidth: 340, maxWidth: 420, boxShadow: '0 8px 32px rgba(0,0,0,0.18)', direction: 'rtl' }}
            onClick={e => e.stopPropagation()}
          >
            <h3 style={{ margin: '0 0 0.25rem', fontSize: '1.1rem', fontWeight: 700 }}>{t.upload.currencyModalTitle}</h3>
            <p style={{ margin: '0 0 1.25rem', fontSize: '0.85rem', color: '#6b7280' }}>{currencyModal.originalName}</p>

            {/* Source currency — what the file data is in */}
            <label style={{ display: 'block', fontSize: '0.85rem', fontWeight: 700, marginBottom: '0.5rem', color: '#374151' }}>
              {t.upload.currencySourceLabel}
            </label>
            <div style={{ display: 'flex', gap: '0.75rem', marginBottom: '1.25rem' }}>
              {(['IQD', 'USD'] as const).map(mode => (
                <label
                  key={mode}
                  style={{
                    flex: 1, display: 'flex', alignItems: 'center', gap: '0.5rem',
                    border: `2px solid ${currModalSource === mode ? (mode === 'USD' ? 'var(--c-warning)' : 'var(--c-accent)') : '#e5e7eb'}`,
                    borderRadius: 10, padding: '0.6rem 0.9rem', cursor: 'pointer',
                    background: currModalSource === mode ? (mode === 'USD' ? '#fef9c3' : 'var(--c-accent-light)') : '#f9fafb',
                    fontWeight: currModalSource === mode ? 700 : 400, fontSize: '0.9rem',
                  }}
                >
                  <input
                    type="radio"
                    name="currSource"
                    value={mode}
                    checked={currModalSource === mode}
                    onChange={() => setCurrModalSource(mode)}
                    style={{ accentColor: mode === 'USD' ? 'var(--c-warning)' : 'var(--c-accent)' }}
                  />
                  {mode === 'IQD' ? t.upload.currencyIQD : t.upload.currencyUSD}
                </label>
              ))}
            </div>

            {/* Target display currency — what to convert to */}
            <label style={{ display: 'block', fontSize: '0.85rem', fontWeight: 700, marginBottom: '0.5rem', color: '#374151' }}>
              {t.upload.currencyTargetLabel}
            </label>
            <div style={{ display: 'flex', gap: '0.75rem', marginBottom: '1.25rem' }}>
              {(['IQD', 'USD'] as const).map(mode => (
                <label
                  key={mode}
                  style={{
                    flex: 1, display: 'flex', alignItems: 'center', gap: '0.5rem',
                    border: `2px solid ${currModalMode === mode ? (mode === 'USD' ? 'var(--c-warning)' : 'var(--c-accent)') : '#e5e7eb'}`,
                    borderRadius: 10, padding: '0.6rem 0.9rem', cursor: 'pointer',
                    background: currModalMode === mode ? (mode === 'USD' ? '#fef9c3' : 'var(--c-accent-light)') : '#f9fafb',
                    fontWeight: currModalMode === mode ? 700 : 400, fontSize: '0.9rem',
                  }}
                >
                  <input
                    type="radio"
                    name="currMode"
                    value={mode}
                    checked={currModalMode === mode}
                    onChange={() => setCurrModalMode(mode)}
                    style={{ accentColor: mode === 'USD' ? 'var(--c-warning)' : 'var(--c-accent)' }}
                  />
                  {mode === 'IQD' ? t.upload.currencyIQD : t.upload.currencyUSD}
                </label>
              ))}
            </div>

            {/* Exchange rate — shown only when source ≠ target */}
            {currModalSource !== currModalMode && (
              <div style={{ marginBottom: '1.25rem' }}>
                <label style={{ display: 'block', fontSize: '0.85rem', fontWeight: 600, marginBottom: '0.4rem', color: '#374151' }}>
                  {t.upload.currencyRate}
                </label>
                <input
                  type="number"
                  min={1}
                  value={currModalRate}
                  onChange={e => setCurrModalRate(e.target.value)}
                  placeholder={t.upload.currencyRatePlaceholder}
                  style={{
                    width: '100%', padding: '0.55rem 0.75rem', border: '1px solid #d1d5db',
                    borderRadius: 8, fontSize: '1rem', outline: 'none', boxSizing: 'border-box',
                    direction: 'ltr', textAlign: 'left',
                  }}
                />
                <p style={{ fontSize: '0.78rem', color: '#6b7280', margin: '0.3rem 0 0' }}>
                  1 USD = {currModalRate || '?'} IQD
                </p>
              </div>
            )}

            {/* Save message */}
            {currSaveMsg && (
              <p style={{ color: currSaveMsg === t.upload.currencySaved ? 'var(--c-success)' : 'var(--c-danger)', fontSize: '0.85rem', marginBottom: '0.75rem', fontWeight: 600 }}>
                {currSaveMsg}
              </p>
            )}

            {/* Actions */}
            <div style={{ display: 'flex', gap: '0.75rem', justifyContent: 'flex-end' }}>
              <button
                style={{ padding: '7px 18px', background: '#f3f4f6', color: '#374151', border: '1px solid #d1d5db', borderRadius: 8, cursor: 'pointer', fontSize: '0.9rem' }}
                onClick={() => setCurrencyModal(null)}
              >
                {t.upload.cancel}
              </button>
              <button
                style={{ padding: '7px 20px', background: 'var(--c-warning)', color: '#fff', border: 'none', borderRadius: 8, fontWeight: 700, cursor: 'pointer', fontSize: '0.9rem', opacity: savingCurrency ? 0.7 : 1, display: 'inline-flex', alignItems: 'center', gap: 6 }}
                onClick={saveCurrencySettings}
                disabled={savingCurrency}
              >
                {savingCurrency ? <Icon name="loading" size={13} className="icon-spin" /> : <Icon name="checkCircle" size={13} />} {savingCurrency ? t.upload.currencySaving : t.upload.currencySave}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Rename Modal */}
      {renameModal && (
        <div
          style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.45)', zIndex: 1000, display: 'flex', alignItems: 'center', justifyContent: 'center' }}
          onClick={() => setRenameModal(null)}
        >
          <div
            className="m-dialog"
            style={{ background: '#fff', borderRadius: 16, padding: '2rem', minWidth: 340, maxWidth: 420, boxShadow: '0 8px 32px rgba(0,0,0,0.18)', direction: 'rtl' }}
            onClick={e => e.stopPropagation()}
          >
            <h3 style={{ margin: '0 0 1.25rem', fontSize: '1.1rem', fontWeight: 700 }}>إعادة تسمية الملف</h3>

            <input
              type="text"
              value={renameValue}
              onChange={e => setRenameValue(e.target.value)}
              onKeyDown={e => { if (e.key === 'Enter' && !savingRename && renameValue.trim()) saveRename(); }}
              autoFocus
              style={{
                width: '100%', padding: '0.55rem 0.75rem', border: '1px solid #d1d5db',
                borderRadius: 8, fontSize: '0.95rem', outline: 'none', boxSizing: 'border-box',
              }}
            />

            {renameSaveMsg && (
              <p style={{ color: renameSaveMsg === 'تم الحفظ' ? 'var(--c-success)' : 'var(--c-danger)', fontSize: '0.85rem', margin: '0.75rem 0 0', fontWeight: 600 }}>
                {renameSaveMsg}
              </p>
            )}

            <div style={{ display: 'flex', gap: '0.75rem', justifyContent: 'flex-end', marginTop: '1.25rem' }}>
              <button
                style={{ padding: '7px 18px', background: '#f3f4f6', color: '#374151', border: '1px solid #d1d5db', borderRadius: 8, cursor: 'pointer', fontSize: '0.9rem' }}
                onClick={() => setRenameModal(null)}
              >
                {t.upload.cancel}
              </button>
              <button
                style={{ padding: '7px 20px', background: 'var(--c-accent)', color: '#fff', border: 'none', borderRadius: 8, fontWeight: 700, cursor: 'pointer', fontSize: '0.9rem', opacity: (savingRename || !renameValue.trim()) ? 0.7 : 1, display: 'inline-flex', alignItems: 'center', gap: 6 }}
                onClick={saveRename}
                disabled={savingRename || !renameValue.trim()}
              >
                {savingRename ? <Icon name="loading" size={13} className="icon-spin" /> : <Icon name="checkCircle" size={13} />} {savingRename ? 'جارٍ الحفظ...' : 'حفظ'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Post-upload: confirm merging newly-detected similar items */}
      {autoDedup && (
        <div
          style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.55)', zIndex: 1200, display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 16 }}
          onClick={() => !autoDedupApplying && setAutoDedup(null)}
        >
          <div
            style={{ background: '#fff', borderRadius: 16, padding: '20px 22px', width: 'min(620px, 96vw)', maxHeight: '86vh', overflowY: 'auto', boxShadow: '0 10px 40px rgba(0,0,0,0.25)', direction: 'rtl' }}
            onClick={e => e.stopPropagation()}
          >
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 12, gap: 12 }}>
              <strong style={{ color: 'var(--c-warning)', fontSize: 15, display: 'flex', alignItems: 'center', gap: 6 }}>
                <Icon name="warning" size={15} /> تم اكتشاف {autoDedup.length} ايتم متشابه — اختَر ما تريد دمجه (يُحتفظ بالاسم الأطول)
              </strong>
              <button onClick={() => setAutoDedup(null)} disabled={autoDedupApplying} style={{ background: 'none', border: 'none', cursor: 'pointer', fontSize: 18, color: 'var(--c-warning)', display: 'flex' }}><Icon name="close" size={18} /></button>
            </div>
            <table style={{ width: '100%', fontSize: 13, borderCollapse: 'collapse', marginBottom: 14 }}>
              <thead>
                <tr style={{ background: '#fef3c7' }}>
                  <th style={{ padding: '6px 10px', textAlign: 'center', width: 34 }}>
                    <input
                      type="checkbox"
                      checked={autoDedupSel.size === autoDedup.length}
                      ref={cb => { if (cb) cb.indeterminate = autoDedupSel.size > 0 && autoDedupSel.size < autoDedup.length; }}
                      onChange={e => setAutoDedupSel(e.target.checked ? new Set(autoDedup.map((_, i) => i)) : new Set())}
                      title="تحديد الكل"
                    />
                  </th>
                  <th style={{ padding: '6px 10px', textAlign: 'right', fontWeight: 700 }}>سيُحذف</th>
                  <th style={{ padding: '6px 10px', textAlign: 'center', color: 'var(--c-warning)' }}>→</th>
                  <th style={{ padding: '6px 10px', textAlign: 'right', color: '#065f46', fontWeight: 700 }}>سيُبقى (الأطول)</th>
                </tr>
              </thead>
              <tbody>
                {autoDedup.map((e, i) => {
                  const keepLonger = e.from.length >= e.to.length;
                  const keep   = keepLonger ? e.from : e.to;
                  const remove = keepLonger ? e.to   : e.from;
                  const checked = autoDedupSel.has(i);
                  const toggle = () => setAutoDedupSel(prev => { const n = new Set(prev); n.has(i) ? n.delete(i) : n.add(i); return n; });
                  return (
                    <tr key={i} style={{ borderTop: '1px solid var(--c-warning-border)', background: checked ? 'transparent' : '#f8fafc', cursor: 'pointer' }} onClick={toggle}>
                      <td style={{ padding: '6px 10px', textAlign: 'center' }}>
                        <input type="checkbox" checked={checked} onChange={toggle} onClick={ev => ev.stopPropagation()} />
                      </td>
                      <td style={{ padding: '6px 10px', color: checked ? 'var(--c-danger)' : '#94a3b8', textDecoration: checked ? 'line-through' : 'none' }}>{remove}</td>
                      <td style={{ padding: '6px 10px', textAlign: 'center', color: 'var(--c-warning)' }}>→</td>
                      <td style={{ padding: '6px 10px', color: checked ? '#065f46' : '#94a3b8', fontWeight: 600 }}>{keep}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
            <div style={{ display: 'flex', gap: 10 }}>
              <button onClick={applyAutoDedup} disabled={autoDedupApplying || autoDedupSel.size === 0}
                style={{ background: autoDedupSel.size === 0 ? '#cbd5e1' : 'var(--c-warning)', color: '#fff', border: 'none', borderRadius: 8, padding: '9px 22px', fontSize: 14, fontWeight: 700, cursor: autoDedupSel.size === 0 ? 'not-allowed' : 'pointer', opacity: autoDedupApplying ? 0.7 : 1 }}>
                {autoDedupApplying ? <><Icon name="loading" size={13} className="icon-spin" /> جاري الدمج...</> : <><Icon name="transfer" size={13} /> دمج المحدد ({autoDedupSel.size})</>}
              </button>
              <button onClick={() => setAutoDedup(null)} disabled={autoDedupApplying}
                style={{ background: '#f1f5f9', color: '#475569', border: '1px solid #e2e8f0', borderRadius: 8, padding: '9px 18px', fontSize: 14, fontWeight: 600, cursor: 'pointer' }}>
                تخطّي
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Catalog resolve modal: link/add unknown items */}
      {catalogModal && (
        <div
          style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.55)', zIndex: 1200, display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 16 }}
          onClick={() => !catalogApplying && setCatalogModal(null)}
        >
          <div
            style={{ background: '#fff', borderRadius: 16, padding: '20px 22px', width: 'min(680px, 96vw)', maxHeight: '88vh', overflowY: 'auto', boxShadow: '0 10px 40px rgba(0,0,0,0.25)', direction: 'rtl' }}
            onClick={e => e.stopPropagation()}
          >
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 6, gap: 12 }}>
              <strong style={{ color: '#9a3412', fontSize: 15, display: 'flex', alignItems: 'center', gap: 6 }}><Icon name="folder" size={15} /> معالجة الايتمات غير الموجودة في الكتالوج</strong>
              <button onClick={() => setCatalogModal(null)} disabled={catalogApplying} style={{ background: 'none', border: 'none', cursor: 'pointer', fontSize: 18, color: '#9a3412', display: 'flex' }}><Icon name="close" size={18} /></button>
            </div>
            <p style={{ margin: '0 0 12px', fontSize: 11.5, color: '#78716c' }}>
              لكل ايتم: اربطه بايتم موجود في الكتالوج (يُدمج ويُتذكَّر للمرات القادمة). الأسماء الجديدة كلياً تُرسَل لمشرف الشركة لإضافتها للكتالوج (إضافة الايتمات الجديدة للكتالوج صلاحية المشرف).
            </p>

            {catalogLoading ? (
              <div style={{ padding: 30, textAlign: 'center', color: '#94a3b8', fontSize: 13, display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 6 }}><Icon name="loading" size={14} className="icon-spin" /> جاري التحميل...</div>
            ) : (
              <>
                {catalogModal.companies.length === 0 && (
                  <div style={{ background: 'var(--c-danger-bg)', border: '1px solid var(--c-danger-border)', borderRadius: 8, padding: '8px 12px', fontSize: 12, color: 'var(--c-danger)', marginBottom: 10, display: 'flex', alignItems: 'center', gap: 6 }}>
                    <Icon name="warning" size={13} /> حسابك غير مرتبط بأي شركة علمية — لا يمكن الإضافة للكتالوج، يمكنك فقط الربط إن وُجدت اقتراحات.
                  </div>
                )}
                {/* Quick actions */}
                <div style={{ display: 'flex', gap: 8, marginBottom: 10, flexWrap: 'wrap' }}>
                  <button
                    onClick={() => setCatalogActions(prev => {
                      const next = { ...prev };
                      for (const it of catalogModal.items) {
                        if (it.tempItemId != null && it.suggestions.length > 0) next[it.tempItemId] = { type: 'link', targetItemId: it.suggestions[0].id };
                      }
                      return next;
                    })}
                    style={{ background: 'var(--c-accent-light)', color: 'var(--c-accent)', border: '1px solid var(--c-accent-light)', borderRadius: 7, padding: '4px 12px', fontSize: 11.5, fontWeight: 600, cursor: 'pointer' }}
                  >ربط كل ما له اقتراح</button>
                  <button
                    onClick={() => setCatalogActions(prev => {
                      const next = { ...prev };
                      for (const it of catalogModal.items) { if (it.tempItemId != null) next[it.tempItemId] = { type: 'skip' }; }
                      return next;
                    })}
                    style={{ background: '#f1f5f9', color: '#475569', border: '1px solid #e2e8f0', borderRadius: 7, padding: '4px 12px', fontSize: 11.5, fontWeight: 600, cursor: 'pointer' }}
                  >تخطّي الكل</button>
                </div>

                <div style={{ display: 'flex', flexDirection: 'column', gap: 8, marginBottom: 14 }}>
                  {catalogModal.items.map((it, idx) => {
                    const tid = it.tempItemId;
                    if (tid == null) {
                      return (
                        <div key={idx} style={{ border: '1px solid #e5e7eb', borderRadius: 8, padding: '8px 12px', fontSize: 12, color: '#94a3b8', background: '#f8fafc' }}>
                          {it.name} — غير متاح (لم يُعثر على الايتم)
                        </div>
                      );
                    }
                    const action = catalogActions[tid] ?? { type: 'skip' as const };
                    const selValue = action.type === 'link' ? `link:${action.targetItemId}` : action.type === 'add' ? 'add' : 'skip';
                    return (
                      <div key={idx} style={{ border: '1px solid #fed7aa', borderRadius: 8, padding: '8px 12px', background: '#fffbf7' }}>
                        <div style={{ fontSize: 13, fontWeight: 700, color: '#9a3412', marginBottom: 6 }}>{it.name}</div>
                        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
                          <select
                            value={selValue}
                            onChange={e => {
                              const v = e.target.value;
                              setCatalogActions(prev => {
                                let a: CatalogAction;
                                if (v === 'skip') a = { type: 'skip' };
                                else if (v === 'add') a = { type: 'add', companyId: catalogModal.companies[0]?.id ?? 0 };
                                else a = { type: 'link', targetItemId: Number(v.split(':')[1]) };
                                return { ...prev, [tid]: a };
                              });
                            }}
                            style={{ flex: '1 1 260px', padding: '6px 8px', borderRadius: 6, border: '1px solid #d1d5db', fontSize: 12, background: '#fff' }}
                          >
                            {it.suggestions.map(s => (
                              <option key={s.id} value={`link:${s.id}`}>🔗 ربط ← {s.name}</option>
                            ))}
                            {catalogModal.companies.length > 0 && <option value="add">📤 إرسال للمشرف للإضافة كايتم جديد</option>}
                            <option value="skip">تخطّي</option>
                          </select>
                          {action.type === 'add' && catalogModal.companies.length > 1 && (
                            <select
                              value={action.companyId}
                              onChange={e => setCatalogActions(prev => ({ ...prev, [tid]: { type: 'add', companyId: Number(e.target.value) } }))}
                              style={{ padding: '6px 8px', borderRadius: 6, border: '1px solid #d1d5db', fontSize: 12, background: '#fff' }}
                            >
                              {catalogModal.companies.map(c => <option key={c.id} value={c.id}>{c.name}</option>)}
                            </select>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>

                {catalogMsg && (
                  <div style={{ fontSize: 12.5, fontWeight: 700, color: catalogMsg.startsWith('⚠') ? 'var(--c-danger)' : 'var(--c-success)', marginBottom: 10 }}>{catalogMsg}</div>
                )}

                <div style={{ display: 'flex', gap: 10 }}>
                  <button onClick={applyCatalogResolve} disabled={catalogApplying}
                    style={{ background: '#ea580c', color: '#fff', border: 'none', borderRadius: 8, padding: '9px 22px', fontSize: 14, fontWeight: 700, cursor: catalogApplying ? 'wait' : 'pointer', opacity: catalogApplying ? 0.7 : 1 }}>
                    {catalogApplying ? <><Icon name="loading" size={13} className="icon-spin" /> جاري التطبيق...</> : <><Icon name="checkCircle" size={13} /> تطبيق</>}
                  </button>
                  <button onClick={() => setCatalogModal(null)} disabled={catalogApplying}
                    style={{ background: '#f1f5f9', color: '#475569', border: '1px solid #e2e8f0', borderRadius: 8, padding: '9px 18px', fontSize: 14, fontWeight: 600, cursor: 'pointer' }}>
                    إلغاء
                  </button>
                </div>
              </>
            )}
          </div>
        </div>
      )}

      {/* Pre-upload currency picker modal */}
      {pendingFile && (
        <div
          style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.55)', zIndex: 1100, display: 'flex', alignItems: 'center', justifyContent: 'center' }}
          onClick={() => setPendingFile(null)}
        >
          <div
            className="m-dialog"
            style={{ background: '#fff', borderRadius: 18, padding: '2rem', minWidth: 340, maxWidth: 420, boxShadow: '0 10px 40px rgba(0,0,0,0.22)', direction: 'rtl' }}
            onClick={e => e.stopPropagation()}
          >
            <h3 style={{ margin: '0 0 0.3rem', fontSize: '1.15rem', fontWeight: 700 }}>
              {t.upload.preCurrencyTitle}
            </h3>
            <p style={{ margin: '0 0 1rem', fontSize: '0.84rem', color: '#6b7280', wordBreak: 'break-all' }}>
              {pendingFile.name}
            </p>

            {/* File type selector */}
            <label style={{ display: 'block', fontSize: '0.88rem', fontWeight: 700, marginBottom: '0.55rem', color: '#374151' }}>
              نوع الملف
            </label>
            <div style={{ display: 'flex', gap: '0.5rem', marginBottom: '1.3rem' }}>
              {([
                { type: 'auto',    label: 'مختلط (تلقائي)', icon: 'uploadAuto' as const,    color: 'var(--c-purple)', bg: 'var(--c-purple-bg)', border: 'var(--c-purple-border)' },
                { type: 'returns', label: 'ارجاعات فقط',    icon: 'uploadReturns' as const, color: 'var(--c-danger)', bg: 'var(--c-danger-bg)', border: 'var(--c-danger-border)' },
                { type: 'sales',   label: 'مبيعات فقط',     icon: 'uploadSales' as const,   color: 'var(--c-accent)', bg: 'var(--c-accent-light)', border: 'var(--c-accent)' },
              ] as const).map(opt => (
                <button key={opt.type} type="button"
                  onClick={() => setFileType(opt.type)}
                  style={{
                    flex: 1, padding: '8px 4px', borderRadius: 8, cursor: 'pointer', fontWeight: 600,
                    fontSize: 11, border: `2px solid ${fileType === opt.type ? opt.border : '#e5e7eb'}`,
                    background: fileType === opt.type ? opt.bg : '#f9fafb',
                    color: fileType === opt.type ? opt.color : '#9ca3af',
                    display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 3,
                    transition: 'all 0.1s',
                  }}
                >
                  <Icon name={opt.icon} size={18} />
                  <span>{opt.label}</span>
                </button>
              ))}
            </div>

            <label style={{ display: 'block', fontSize: '0.88rem', fontWeight: 700, marginBottom: '0.75rem', color: '#374151' }}>
              {t.upload.preCurrencyLabel}
            </label>

            <div style={{ display: 'flex', gap: '0.85rem', marginBottom: '1.75rem' }}>
              {(['IQD', 'USD'] as const).map(c => (
                <label
                  key={c}
                  style={{
                    flex: 1, display: 'flex', flexDirection: 'column', alignItems: 'center', gap: '0.4rem',
                    border: `2px solid ${preCurrency === c ? (c === 'USD' ? 'var(--c-warning)' : 'var(--c-accent)') : '#e5e7eb'}`,
                    borderRadius: 12, padding: '0.9rem 0.5rem', cursor: 'pointer',
                    background: preCurrency === c ? (c === 'USD' ? '#fef9c3' : 'var(--c-accent-light)') : '#f9fafb',
                    fontWeight: preCurrency === c ? 700 : 400,
                  }}
                >
                  <input
                    type="radio"
                    name="preCurr"
                    value={c}
                    checked={preCurrency === c}
                    onChange={() => setPreCurrency(c)}
                    style={{ accentColor: c === 'USD' ? 'var(--c-warning)' : 'var(--c-accent)' }}
                  />
                  <span style={{ fontSize: '1.6rem' }}>{c === 'IQD' ? '🇮🇶' : '🇺🇸'}</span>
                  <span style={{ fontSize: '0.9rem' }}>{c === 'IQD' ? t.upload.currencyIQD : t.upload.currencyUSD}</span>
                </label>
              ))}
            </div>

            {/* دمج تراكمي — مفعّل افتراضياً */}
            <label
              style={{
                display: 'flex', alignItems: 'flex-start', gap: 8, marginBottom: '1.2rem', cursor: 'pointer',
                background: standalone ? '#fff7ed' : 'var(--c-accent-light)',
                border: `1px solid ${standalone ? '#fdba74' : 'var(--c-accent)'}`,
                borderRadius: 10, padding: '10px 12px',
              }}
            >
              <input
                type="checkbox"
                checked={!standalone}
                onChange={e => setStandalone(!e.target.checked)}
                style={{ accentColor: 'var(--c-accent)', marginTop: 2 }}
              />
              <span style={{ fontSize: 12.5, lineHeight: 1.6, color: '#374151' }}>
                <b>دمج في الملف التراكمي</b>
                <br />
                <span style={{ color: '#6b7280', fontSize: 11.5 }}>
                  {standalone
                    ? 'سيُنشأ ملف مستقل لهذه الرفعة — لن يُدمج ولن يُفحص التكرار مع الملفات الأخرى.'
                    : 'كل الأشهر في ملف واحد، والطلبيات المكررة تُسقَط تلقائياً (رقم الطلبية + التاريخ + الصيدلية + الايتم + الشركة).'}
                </span>
              </span>
            </label>

            <div style={{ display: 'flex', gap: '0.75rem', justifyContent: 'flex-end' }}>
              <button
                style={{ padding: '8px 18px', background: '#f3f4f6', color: '#374151', border: '1px solid #d1d5db', borderRadius: 8, cursor: 'pointer', fontSize: '0.9rem' }}
                onClick={() => setPendingFile(null)}
              >
                {t.upload.cancel}
              </button>
              <button
                style={{ padding: '8px 22px', background: 'var(--c-accent)', color: '#fff', border: 'none', borderRadius: 8, fontWeight: 700, cursor: 'pointer', fontSize: '0.9rem' }}
                onClick={confirmPendingUpload}
              >
                {t.upload.preCurrencyConfirm}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ── مودال «دمج الملفات الحالية» ── */}
      {mergeGroups !== null && (
        <div
          style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.5)', zIndex: 1200, display: 'flex', alignItems: 'center', justifyContent: 'center' }}
          onClick={() => { if (!mergingGroup) setMergeGroups(null); }}
        >
          <div
            className="m-dialog"
            style={{ background: '#fff', borderRadius: 12, padding: '20px', minWidth: 340, maxWidth: 620, maxHeight: '86vh', overflowY: 'auto', boxShadow: '0 8px 32px rgba(0,0,0,0.18)', direction: 'rtl', width: '94%' }}
            onClick={e => e.stopPropagation()}
          >
            <div style={{ fontSize: 15, fontWeight: 800, color: '#0f172a', display: 'flex', alignItems: 'center', gap: 6, marginBottom: 4 }}>
              <Icon name="transfer" size={16} /> دمج الملفات الحالية
            </div>
            <div style={{ fontSize: 11.5, color: '#64748b', lineHeight: 1.7, marginBottom: 14 }}>
              كل مجموعة تنصهر في ملف تراكمي واحد. الطلبية المكررة بين الملفات تُحذف — تُعرَّف برقم الطلبية والتاريخ
              واسم الصيدلية والايتم والشركة. ملفات المكتب لا تُدمج مع ملفات ميركاتو، ولا ملفات الدينار مع الدولار
              (نسبة المندوب والعملة تُحسبان بمنطق مختلف لكل منها).
            </div>

            {mergeDoneMsg && (
              <div style={{ background: 'var(--c-success-bg)', border: '1px solid var(--c-success-border)', color: '#065f46', borderRadius: 8, padding: '8px 12px', fontSize: 12, marginBottom: 12, fontWeight: 600 }}>
                {mergeDoneMsg}
              </div>
            )}

            {mergeLoading ? (
              <div style={{ padding: 20, textAlign: 'center', color: '#94a3b8', fontSize: 13 }}>جاري الفحص…</div>
            ) : mergeGroups.length === 0 ? (
              <div style={{ padding: 16, background: '#f8fafc', borderRadius: 8, color: '#64748b', fontSize: 12.5, textAlign: 'center' }}>
                لا توجد ملفات تحتاج دمجاً — كل مجموعة صارت ملفاً تراكمياً واحداً.
              </div>
            ) : (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
                {mergeGroups.map(g => (
                  <div key={g.group} style={{ border: '1px solid #e2e8f0', borderRadius: 10, padding: 12 }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap', marginBottom: 8 }}>
                      <span style={{ fontSize: 13, fontWeight: 800, color: '#0f172a' }}>{g.label}</span>
                      <span style={BADGE('var(--c-accent-light)', 'var(--c-accent)', 'var(--c-accent)')}>
                        {g.files.length} ملف · {g.totalRows.toLocaleString('ar-IQ')} صف
                      </span>
                      <button
                        onClick={() => runMerge(g)}
                        disabled={!!mergingGroup}
                        style={{ marginRight: 'auto', border: 'none', background: 'var(--c-accent)', color: '#fff', borderRadius: 8, padding: '5px 14px', fontSize: 12, fontWeight: 700, cursor: mergingGroup ? 'wait' : 'pointer', opacity: mergingGroup && mergingGroup !== g.group ? 0.5 : 1 }}
                      >
                        {mergingGroup === g.group ? 'جاري الدمج…' : 'ادمج'}
                      </button>
                    </div>
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                      {g.files.map(f => (
                        <div key={f.id} style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 11.5, color: '#475569' }}>
                          <span style={{ flex: '1 1 auto', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                            {f.isCumulative ? '📦 ' : '📄 '}{f.originalName}
                          </span>
                          <span style={{ color: '#94a3b8' }}>{f.rowCount.toLocaleString('ar-IQ')} صف</span>
                        </div>
                      ))}
                    </div>
                  </div>
                ))}
              </div>
            )}

            <div style={{ display: 'flex', justifyContent: 'flex-end', marginTop: 16 }}>
              <button
                onClick={() => setMergeGroups(null)}
                disabled={!!mergingGroup}
                style={{ padding: '8px 18px', background: '#f3f4f6', color: '#374151', border: '1px solid #d1d5db', borderRadius: 8, cursor: 'pointer', fontSize: '0.9rem' }}
              >
                إغلاق
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ── Share with User (area-based) Modal ── */}
      {shareModalFile && (
        <div
          style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.5)', zIndex: 1200, display: 'flex', alignItems: 'center', justifyContent: 'center' }}
          onClick={() => setShareModalFile(null)}
        >
          <div
            className="m-dialog"
            style={{ background: '#fff', borderRadius: 12, padding: '20px 20px 16px', minWidth: 340, maxWidth: 500, boxShadow: '0 8px 32px rgba(0,0,0,0.18)', direction: 'rtl', width: '94%' }}
            onClick={e => e.stopPropagation()}
          >
            {/* Header */}
            <div style={{ marginBottom: 12 }}>
              <div style={{ fontSize: 14, fontWeight: 800, color: '#0f172a', display: 'flex', alignItems: 'center', gap: 6 }}><Icon name="link" size={15} /> مزامنة الملف مع مندوبين</div>
              <div style={{ fontSize: 12, color: '#64748b', marginTop: 2 }}>{shareModalFile.originalName}</div>
              <div style={{ fontSize: 11, color: '#94a3b8', marginTop: 4, lineHeight: 1.5 }}>
                اختر مندوبين أو أكثر — كل منهم سيرى بياناته المفلترة حسب مناطقه فقط
              </div>
            </div>

            {linkedUsersLoading ? (
              <div style={{ padding: '20px', textAlign: 'center', color: '#94a3b8', fontSize: 13, display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 6 }}><Icon name="loading" size={14} className="icon-spin" /> جاري التحميل...</div>
            ) : linkedUsers.length === 0 ? (
              <div style={{ padding: '12px', background: 'var(--c-danger-bg)', borderRadius: 8, color: 'var(--c-danger)', fontSize: 13 }}>
                لا يوجد مندوبون مرتبطون بك — عيّنهم من لوحة الماستر أولاً
              </div>
            ) : (
              <>
                {/* Select all / clear */}
                <div style={{ display: 'flex', gap: 8, marginBottom: 8, alignItems: 'center' }}>
                  <button onClick={selectAllUsers} style={{ ...BTN_SEC, fontSize: 11 }}>تحديد الكل</button>
                  <button onClick={() => setSelectedUserIds(new Set())} style={{ ...BTN_GHOST, fontSize: 11 }}>إلغاء الكل</button>
                  {selectedUserIds.size > 0 && (
                    <span style={{ fontSize: 11, color: 'var(--c-purple)', fontWeight: 700, marginRight: 4 }}>
                      {selectedUserIds.size} محدد
                    </span>
                  )}
                </div>

                {/* User list */}
                <div style={{ display: 'flex', flexDirection: 'column', gap: 5, maxHeight: 300, overflowY: 'auto', marginBottom: 12 }}>
                  {linkedUsers.map(u => {
                    const ROLE_AR: Record<string, string> = { scientific_rep: 'مندوب علمي', team_leader: 'قائد فريق', supervisor: 'مشرف', manager: 'مدير' };
                    const checked = selectedUserIds.has(u.id);
                    const isExpanded = expandedAreaUserId === u.id;
                    const overrides = customAreaOverrides.get(u.id);
                    const hasOverride = overrides && overrides.size > 0;
                    return (
                      <div key={u.id} style={{
                        borderRadius: 8,
                        border: `1.5px solid ${checked ? (hasOverride ? '#0891b2' : 'var(--c-purple)') : '#e2e8f0'}`,
                        background: checked ? (hasOverride ? '#ecfeff' : 'var(--c-purple-bg)') : '#fafafa',
                        overflow: 'hidden',
                        flexShrink: 0,
                      }}>
                        {/* Main row — checkbox + name only, no buttons here */}
                        <label style={{ display: 'flex', alignItems: 'center', gap: 12, padding: '10px 14px', cursor: 'pointer', userSelect: 'none' }}>
                          <input type="checkbox" checked={checked} onChange={() => toggleSelectUser(u.id)}
                            style={{ accentColor: 'var(--c-purple)', width: 16, height: 16, margin: 0, flexShrink: 0, cursor: 'pointer' }} />
                          <div style={{ flex: 1, minWidth: 0 }}>
                            <div
                              title={u.name}
                              style={{
                                fontSize: 13, fontWeight: checked ? 700 : 500, color: checked ? (hasOverride ? '#0e7490' : 'var(--c-purple)') : '#1e293b',
                                whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis',
                              }}
                            >
                              <Icon name="person" size={11} style={{ verticalAlign: 'middle', marginLeft: 3 }} /> {u.name}
                            </div>
                            <div style={{ fontSize: 11, color: '#94a3b8', marginTop: 2, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                              {ROLE_AR[u.role] ?? u.role}
                              {hasOverride
                                ? <span style={{ color: '#0891b2', fontWeight: 700, marginRight: 4, display: 'inline-flex', alignItems: 'center', gap: 3 }}>· <Icon name="location" size={10} /> {overrides!.size} منطقة مخصصة</span>
                                : u.areaCount > 0
                                  ? ` · ${u.areaCount} منطقة`
                                  : <span style={{ color: 'var(--c-warning)', marginRight: 4, display: 'inline-flex', alignItems: 'center', gap: 3 }}>· <Icon name="warning" size={10} /> لا مناطق</span>
                              }
                            </div>
                          </div>
                        </label>

                        {/* Action buttons row — shown only when checked */}
                        {checked && (
                          <div style={{ display: 'flex', gap: 6, padding: '0 14px 10px', flexWrap: 'wrap' }}>
                            {fileAreas.length > 0 && (
                              <button
                                onClick={() => setExpandedAreaUserId(isExpanded ? null : u.id)}
                                style={{
                                  padding: '4px 10px', borderRadius: 6, fontSize: 11, fontWeight: 700,
                                  border: `1px solid ${hasOverride ? '#0891b2' : '#a78bfa'}`,
                                  background: hasOverride ? '#cffafe' : 'var(--c-purple-bg)',
                                  color: hasOverride ? '#0e7490' : 'var(--c-purple)', cursor: 'pointer',
                                }}
                              >
                                {isExpanded ? '▲ إخفاء' : (hasOverride ? <><Icon name="location" size={11} /> {overrides!.size} منطقة</> : <><Icon name="location" size={11} /> تخصيص المناطق</>)}
                              </button>
                            )}
                            <button
                              onClick={() => downloadUserSalesExcel(shareModalFile!.id, u.id)}
                              disabled={exporting === `${shareModalFile!.id}-${u.id}`}
                              style={{ ...BTN_SEC, fontSize: 11, padding: '4px 10px' }}
                              title={`تحميل بيانات ${u.name}`}
                            >
                              {exporting === `${shareModalFile!.id}-${u.id}` ? <><Icon name="loading" size={11} className="icon-spin" /> جاري...</> : <><Icon name="import" size={11} /> تحميل</>}
                            </button>
                          </div>
                        )}

                        {/* Area picker panel */}
                        {checked && isExpanded && fileAreas.length > 0 && (
                          <div style={{ borderTop: '1px solid #e0f2fe', background: '#f0f9ff', padding: '8px 12px' }}>
                            <div style={{ display: 'flex', alignItems: 'center', gap: 6, marginBottom: 6 }}>
                              <span style={{ fontSize: 11, fontWeight: 700, color: '#0369a1', display: 'inline-flex', alignItems: 'center', gap: 4 }}><Icon name="location" size={11} /> اختر المناطق لـ {u.name}</span>
                              <button onClick={() => {
                                setCustomAreaOverrides(prev => {
                                  const next = new Map(prev);
                                  next.set(u.id, new Set(fileAreas.map(a => a.id)));
                                  return next;
                                });
                              }} style={{ fontSize: 10, padding: '2px 7px', borderRadius: 5, border: '1px solid #7dd3fc', background: '#e0f2fe', color: '#0369a1', cursor: 'pointer', fontWeight: 700 }}>الكل</button>
                              <button onClick={() => {
                                setCustomAreaOverrides(prev => {
                                  const next = new Map(prev);
                                  next.delete(u.id);
                                  return next;
                                });
                              }} style={{ fontSize: 10, padding: '2px 7px', borderRadius: 5, border: '1px solid #e2e8f0', background: '#fff', color: '#6b7280', cursor: 'pointer' }}>إلغاء التخصيص</button>
                            </div>
                            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 5 }}>
                              {fileAreas.map(area => {
                                const sel = overrides?.has(area.id) ?? false;
                                return (
                                  <button key={area.id} onClick={() => {
                                    setCustomAreaOverrides(prev => {
                                      const next = new Map(prev);
                                      const cur = new Set(next.get(u.id) ?? []);
                                      if (cur.has(area.id)) cur.delete(area.id); else cur.add(area.id);
                                      if (cur.size === 0) next.delete(u.id); else next.set(u.id, cur);
                                      return next;
                                    });
                                  }} style={{
                                    fontSize: 11, padding: '3px 9px', borderRadius: 20, cursor: 'pointer', fontWeight: sel ? 700 : 400,
                                    border: `1px solid ${sel ? '#0891b2' : '#cbd5e1'}`,
                                    background: sel ? '#0891b2' : '#fff',
                                    color: sel ? '#fff' : '#475569',
                                  }}>
                                    {area.name}
                                  </button>
                                );
                              })}
                            </div>
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              </>
            )}

            {shareMsg && (
              <div style={{ marginBottom: 10, fontSize: 13, fontWeight: 700, color: shareMsg.startsWith('✓') ? 'var(--c-success)' : 'var(--c-danger)' }}>
                {shareMsg}
              </div>
            )}

            <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end', flexWrap: 'wrap' }}>
              <button style={{ ...BTN_GHOST }} onClick={() => setShareModalFile(null)}>إلغاء</button>
              <button
                style={{ ...BTN_PRI, opacity: saving ? 0.7 : 1, display: 'inline-flex', alignItems: 'center', gap: 5 }}
                onClick={confirmShare}
                disabled={saving || linkedUsers.length === 0}
              >
                {saving ? <><Icon name="loading" size={12} className="icon-spin" /> جاري...</> : <><Icon name="check" size={12} /> حفظ المزامنة{selectedUserIds.size > 0 ? ` (${selectedUserIds.size})` : ''}</>}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* محرّر صفوف الملف — التعديلات تُطبَّق على بيانات الملف فتظهر في التقارير والتصدير */}
      {editorFile && (
        <FileRowsEditor
          fileId={editorFile.id}
          fileName={editorFile.name}
          onClose={() => setEditorFile(null)}
          onSaved={() => { loadFiles(); }}
        />
      )}
    </div>
  );
}