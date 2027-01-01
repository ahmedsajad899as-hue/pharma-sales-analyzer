import { useState, useEffect, useCallback, useRef, Component, lazy, Suspense } from 'react';
import type { ReactNode } from 'react';
import { AuthProvider, useAuth, isMarketerUser, MARKETER_HIDDEN_PAGES } from './context/AuthContext';
import { closeTopOverlay, closeTopPopup } from './hooks/useBackHandler';
import { getAuthUserRaw } from './lib/authStorage';
import { LanguageProvider, useLanguage } from './context/LanguageContext';
import Sidebar from './components/layout/Sidebar';
import LoginPage from './pages/LoginPage';
import InstallGuide from './components/InstallGuide';
import RepNameMatchModal from './components/RepNameMatchModal';
import AreaLinkPrompt, { checkNewAreas } from './components/AreaLinkPrompt';
import SalesFolderWatcher from './components/SalesFolderWatcher';
import type { FolderUploadResult } from './lib/salesFolder';
import { Icon } from './config/icons';
import { getPageHeader, getPageHeaderIcon } from './config/pageHeaders';
import { AI_ASSISTANT_ON, NAV_ITEMS, FEATURE_PAGE_MAP } from './config/featureConfig';
import { sendEngagementPing, pingAppOpenIfNewDay } from './lib/engagementPing';
import { useEngagementHeartbeat } from './hooks/useEngagementHeartbeat';
import { useTimeOfDay } from './lib/timeTheme';
import { PageActiveContext } from './context/PageActiveContext';
import { reloadIfUpdatePending, UPDATE_TARGET_KEY } from './lib/autoUpdate';
import './App.css';

// Lazy-load heavy pages — each becomes its own JS chunk loaded on first visit
// lazyWithRetry: on chunk load failure, hard-reload once to bust stale cache
function lazyWithRetry<T extends React.ComponentType<any>>(factory: () => Promise<{ default: T }>) {
  return lazy(() =>
    factory().catch(() => {
      const key = 'chunkErrReload';
      if (!sessionStorage.getItem(key)) {
        sessionStorage.setItem(key, '1');
        window.location.reload();
      }
      return factory(); // retry once after reload
    })
  );
}

const _importDashboard       = () => import('./pages/DashboardPage');
const _importRepAnalysis     = () => import('./pages/RepAnalysisPage');
const _importUpload          = () => import('./pages/UploadPage');
const _importRepresentatives = () => import('./pages/RepresentativesPage');
const _importScientificReps  = () => import('./pages/ScientificRepsPage');
const _importDoctors         = () => import('./pages/DoctorsPage');
const _importMonthlyPlans    = () => import('./pages/MonthlyPlansPage');
const _importDailyPlan       = () => import('./pages/DailyPlanPage');
const _importReports         = () => import('./pages/ReportsPage');
const _importUsers           = () => import('./pages/UsersPage');
const _importCommercial      = () => import('./pages/CommercialRepPage');
const _importAI              = () => import('./components/AIAssistant');
const _importSurvey          = () => import('./pages/SurveyPage');
const _importFMS             = () => import('./pages/FMSPage');
const _importSalesData       = () => import('./pages/SalesDataPage');
const _importStockLedger     = () => import('./pages/StockLedgerPage');
const _importStockFlow       = () => import('./pages/StockFlowPage');
const _importAppUsage        = () => import('./pages/AppUsagePage');
const _importAiCosts         = () => import('./pages/AiCostsPage');
const _importSmartAsk        = () => import('./pages/SmartAskPage');
const _importOfficeStock     = () => import('./pages/OfficeStockPage');
const _importWarehouseRegistry = () => import('./pages/WarehouseRegistryPage');
const _importClientRegistry   = () => import('./pages/ClientRegistryPage');
const _importDistributorSales = () => import('./pages/DistributorSalesPage');
const _importFileFilter          = () => import('./pages/FileFilterPage');
const _importPharmacyAnalysis    = () => import('./pages/PharmacyAnalysisPage');
const _importItemAnalysis        = () => import('./pages/ItemAnalysisPage');
const _importHome                = () => import('./pages/HomePage');
const _importQuizAssist          = () => import('./pages/QuizAssistPage');
const _importShowcase            = () => import('./pages/ShowcasePage');
const _importBonusSales          = () => import('./pages/BonusSalesPage');
const _importOrgStructure        = () => import('./pages/OrgStructurePage');
const _importAccountBuilder      = () => import('./pages/AccountBuilderPage');
const _importAqdarExport         = () => import('./pages/AqdarExportPage');
const _importTeamEngagement      = () => import('./pages/TeamEngagementPage');
const _importRepFieldSurvey      = () => import('./pages/RepFieldSurveyPage');
const _importRepFollowup         = () => import('./pages/RepFollowupPage');
const _importMotivation          = () => import('./pages/MotivationPage');
const _importProvinceTeams       = () => import('./pages/ProvinceTeamsPage');
const _importRepOrders           = () => import('./pages/RepOrdersPage');
const _importRepSales            = () => import('./pages/RepSalesPage');
const _importWarehouseDispatch   = () => import('./pages/WarehouseDispatchPage');
const _importWaChats             = () => import('./pages/WaChatsPage');
const _importWaCampaigns         = () => import('./pages/WaCampaignsPage');
const _importItemsCatalog        = () => import('./pages/ItemsCatalogManagePage');
const _importPharmacyLinks       = () => import('./pages/PharmacyLinksPage');
const _importRoleplay            = () => import('./pages/RoleplayPage');

const DashboardPage       = lazyWithRetry(_importDashboard);
const RepAnalysisPage     = lazyWithRetry(_importRepAnalysis);
const UploadPage          = lazyWithRetry(_importUpload);
const RepresentativesPage = lazyWithRetry(_importRepresentatives);
const ScientificRepsPage  = lazyWithRetry(_importScientificReps);
const DoctorsPage         = lazyWithRetry(_importDoctors);
const MonthlyPlansPage    = lazyWithRetry(_importMonthlyPlans);
const DailyPlanPage       = lazyWithRetry(_importDailyPlan);
const ReportsPage         = lazyWithRetry(_importReports);
const UsersPage           = lazyWithRetry(_importUsers);
const CommercialRepPage   = lazyWithRetry(_importCommercial);
const AIAssistant         = lazyWithRetry(_importAI);
const SurveyPage          = lazyWithRetry(_importSurvey);
const FMSPage             = lazyWithRetry(_importFMS);
const SalesDataPage           = lazyWithRetry(_importSalesData);
const StockLedgerPage         = lazyWithRetry(_importStockLedger);
const StockFlowPage           = lazyWithRetry(_importStockFlow);
const GeoFixedNotice          = lazyWithRetry(() => import('./components/GeoFixedNotice'));
const AppUsagePage            = lazyWithRetry(_importAppUsage);
const AiCostsPage             = lazyWithRetry(_importAiCosts);
const SmartAskPage            = lazyWithRetry(_importSmartAsk);
const OfficeStockPage         = lazyWithRetry(_importOfficeStock);
const WarehouseRegistryPage   = lazyWithRetry(_importWarehouseRegistry);
const ClientRegistryPage      = lazyWithRetry(_importClientRegistry);
const DistributorSalesPage    = lazyWithRetry(_importDistributorSales);
const FileFilterPage          = lazyWithRetry(_importFileFilter);
const PharmacyAnalysisPage    = lazyWithRetry(_importPharmacyAnalysis);
const ItemAnalysisPage        = lazyWithRetry(_importItemAnalysis);
const HomePage                = lazyWithRetry(_importHome);
const QuizAssistPage          = lazyWithRetry(_importQuizAssist);
const ShowcasePage            = lazyWithRetry(_importShowcase);
const BonusSalesPage          = lazyWithRetry(_importBonusSales);
const OrgStructurePage        = lazyWithRetry(_importOrgStructure);
const AccountBuilderPage      = lazyWithRetry(_importAccountBuilder);
const AqdarExportPage         = lazyWithRetry(_importAqdarExport);
const TeamEngagementPage      = lazyWithRetry(_importTeamEngagement);
const RepFieldSurveyPage      = lazyWithRetry(_importRepFieldSurvey);
const RepFollowupPage         = lazyWithRetry(_importRepFollowup);
const MotivationPage          = lazyWithRetry(_importMotivation);
const ProvinceTeamsPage       = lazyWithRetry(_importProvinceTeams);
const RepOrdersPage           = lazyWithRetry(_importRepOrders);
const RepSalesPage            = lazyWithRetry(_importRepSales);
const WarehouseDispatchPage   = lazyWithRetry(_importWarehouseDispatch);
const WaChatsPage             = lazyWithRetry(_importWaChats);
const WaCampaignsPage         = lazyWithRetry(_importWaCampaigns);
const ItemsCatalogManagePage  = lazyWithRetry(_importItemsCatalog);
const PharmacyLinksPage       = lazyWithRetry(_importPharmacyLinks);
const RoleplayPage            = lazyWithRetry(_importRoleplay);

// Minimal spinner shown while a page chunk is loading
function PageLoader() {
  return (
    // data-splash-wait: شاشة البداية (index.html) لا تختفي وهذا المؤشّر ظاهر
    <div data-splash-wait="" style={{
      display: 'flex', alignItems: 'center', justifyContent: 'center',
      height: '60vh', flexDirection: 'column', gap: 14, color: '#94a3b8',
    }}>
      <div style={{
        width: 36, height: 36, borderRadius: '50%',
        border: '3px solid #dde3ef', borderTopColor: '#1a56db',
        animation: 'spin 0.7s linear infinite',
      }} />
      <span style={{ fontSize: 13, fontWeight: 500 }}>جاري التحميل...</span>
      <style>{`@keyframes spin { to { transform: rotate(360deg); } }`}</style>
    </div>
  );
}

export type PageId =
  | 'home'
  | 'dashboard'
  | 'org-structure'
  | 'upload'
  | 'representatives'
  | 'scientific-reps'
  | 'doctors'
  | 'monthly-plans'
  | 'daily-plan'
  | 'reports'
  | 'users'
  | 'rep-analysis'
  | 'commercial'
  | 'master-survey'
  | 'rep-field-survey'
  | 'fms'
  | 'sales-data'
  | 'stock-ledger'
  | 'stock-flow'
  | 'smart-ask'
  | 'ai-costs'
  | 'app-usage'
  | 'office-stock'
  | 'warehouse-registry'
  | 'client-registry'
  | 'pharmacy-links'
  | 'distributor-sales'
  | 'file-filter'
  | 'pharmacy-analysis'
  | 'item-analysis'
  | 'quiz-assist'
  | 'showcase-3d'
  | 'rep-followup'
  | 'motivation'
  | 'province-teams'
  | 'rep-orders'
  | 'rep-sales'
  | 'warehouse-dispatch'
  | 'wa-chats'
  | 'wa-campaigns'
  | 'items-catalog'
  | 'roleplay'
  | 'bonus-sales'
  | 'account-builder'
  | 'aqdar-export'
  | 'team-engagement';

// خطأ ناتج عن ترجمة المتصفّح التلقائية للصفحة (Edge/Chrome Translate)
function isTranslationDomError(msg: string): boolean {
  return (
    (msg.includes('removeChild') || msg.includes('insertBefore')) &&
    (msg.includes('not a child') || msg.includes('NotFoundError'))
  );
}

class ErrorBoundary extends Component<{ children: ReactNode }, { hasError: boolean; error: any }> {
  constructor(props: any) {
    super(props);
    this.state = { hasError: false, error: null };
  }
  static getDerivedStateFromError(error: any) {
    return { hasError: true, error };
  }
  componentDidCatch(error: any, info: any) {
    // Auto-reload on chunk load failures (stale cache after new deployment)
    const msg: string = String(error?.message ?? error);
    const isChunkError =
      msg.includes('Failed to fetch dynamically imported module') ||
      msg.includes('Importing a module script failed') ||
      msg.includes('error loading dynamically imported module') ||
      msg.includes('ChunkLoadError') ||
      /Loading chunk .* failed/.test(msg) ||
      /Loading CSS chunk .* failed/.test(msg);
    if (isChunkError) {
      // Reload once — guard against infinite reload loop
      const reloadKey = 'chunkErrReload';
      if (!sessionStorage.getItem(reloadKey)) {
        sessionStorage.setItem(reloadKey, '1');
        window.location.reload();
        return;
      }
    }
    // Browser auto-translation (Edge/Chrome) swaps React's text nodes for its own,
    // so React later fails to remove a node it no longer owns:
    //   NotFoundError: Failed to execute 'removeChild' on 'Node'
    // index.html carries notranslate markers, but a user may still be on an older
    // cached page — reload once, then show a clear message.
    if (isTranslationDomError(msg)) {
      const reloadKey = 'domErrReload';
      if (!sessionStorage.getItem(reloadKey)) {
        sessionStorage.setItem(reloadKey, '1');
        window.location.reload();
        return;
      }
    }
    // eslint-disable-next-line no-console
    console.error('React ErrorBoundary:', error, info);
  }
  render() {
    if (this.state.hasError) {
      const msg: string = String(this.state.error?.message ?? this.state.error);
      const isChunkError =
        msg.includes('Failed to fetch dynamically imported module') ||
        msg.includes('ChunkLoadError') ||
        /Loading chunk .* failed/.test(msg);
      if (isChunkError) {
        return (
          <div style={{ padding: 32, textAlign: 'center', color: '#6366f1' }}>
            <div style={{ fontSize: 32, marginBottom: 12 }}>🔄</div>
            <p style={{ fontSize: 15, fontWeight: 600 }}>جاري إعادة تحميل التطبيق...</p>
          </div>
        );
      }
      if (isTranslationDomError(msg)) {
        return (
          <div translate="no" className="notranslate" style={{ padding: 32, color: '#92400e', background: '#fffbeb', fontSize: 16, textAlign: 'center', direction: 'rtl' }}>
            <div style={{ fontSize: 40, marginBottom: 10 }}>🌐</div>
            <h2 style={{ margin: '0 0 10px' }}>ترجمة المتصفّح توقِف التطبيق</h2>
            <p style={{ fontSize: 15, lineHeight: 1.9, maxWidth: 520, margin: '0 auto' }}>
              المتصفّح يترجِم صفحات التطبيق تلقائيًا، وهذا يُفسِد بنية الصفحة ويوقِفها.
              <br />من شريط العنوان اضغط على أيقونة الترجمة ثم اختر <b>إظهار النص الأصلي</b>،
              أو عطّل ترجمة هذا الموقع نهائيًا، ثم أعد التحميل.
            </p>
            <button onClick={() => { try { sessionStorage.removeItem('domErrReload'); } catch {} window.location.reload(); }}
              style={{ marginTop: 18, padding: '10px 24px', borderRadius: 8, border: 'none', background: '#6366f1', color: '#fff', fontSize: 14, fontWeight: 700, cursor: 'pointer' }}>
              🔄 إعادة التحميل
            </button>
          </div>
        );
      }
      return (
        <div style={{ padding: 32, color: '#b91c1c', background: '#fef2f2', fontSize: 18, textAlign: 'center' }}>
          <h2>حدث خطأ في التطبيق</h2>
          <pre style={{ color: '#991b1b', background: '#fee2e2', padding: 12, borderRadius: 8, direction: 'ltr', textAlign: 'left', overflowX: 'auto' }}>{String(this.state.error)}</pre>
          <button onClick={() => window.location.reload()}
            style={{ marginTop: 16, padding: '10px 24px', borderRadius: 8, border: 'none', background: '#6366f1', color: '#fff', fontSize: 14, fontWeight: 700, cursor: 'pointer' }}>
            🔄 إعادة التحميل
          </button>
          <button onClick={() => {
            try { localStorage.clear(); sessionStorage.clear(); } catch {}
            if ('caches' in window) {
              caches.keys().then(keys => Promise.all(keys.map(k => caches.delete(k)))).finally(() => window.location.reload());
            } else { window.location.reload(); }
          }}
            style={{ marginTop: 16, marginRight: 10, padding: '10px 24px', borderRadius: 8, border: 'none', background: '#dc2626', color: '#fff', fontSize: 14, fontWeight: 700, cursor: 'pointer' }}>
            🗑️ مسح البيانات وإعادة التحميل
          </button>
        </div>
      );
    }
    // Clear the reload guard once the app loads successfully
    sessionStorage.removeItem('chunkErrReload');
    sessionStorage.removeItem('domErrReload');
    return this.props.children;
  }
}

function ImpersonationBanner() {
  const { user, logout } = useAuth();
  if (sessionStorage.getItem('_is_impersonating') !== '1') return null;
  return (
    <div style={{
      position: 'fixed', top: 0, left: 0, right: 0, zIndex: 9999,
      background: 'linear-gradient(90deg, #92400e, #b45309)',
      color: '#fff', padding: '8px 20px',
      display: 'flex', alignItems: 'center', gap: 12,
      fontSize: 13, fontWeight: 600, direction: 'rtl',
      boxShadow: '0 2px 12px rgba(0,0,0,0.4)',
    }}>
      <span style={{ fontSize: 16 }}>👁️</span>
      <span>وضع المراقبة — تشاهد كـ:</span>
      <span style={{ background: 'rgba(255,255,255,0.2)', borderRadius: 6, padding: '2px 10px' }}>
        {user?.username} ({user?.role})
      </span>
      <span style={{ marginRight: 'auto', fontSize: 11, opacity: 0.8 }}>القراءة فقط — إغلاق التبويب للخروج</span>
      <button onClick={logout} style={{
        background: 'rgba(255,255,255,0.15)', border: '1px solid rgba(255,255,255,0.3)',
        borderRadius: 6, color: '#fff', cursor: 'pointer', padding: '3px 12px', fontSize: 12, fontWeight: 700,
      }}>✕ إغلاق</button>
    </div>
  );
}

// Max number of pages kept mounted (alive in the DOM) at once. Older visited
// pages get unmounted (LRU) so we don't accumulate 22 heavy pages worth of
// DOM + data + timers, which is what made everything sluggish on the small VPS.
const MAX_ALIVE = 5;

// Add `page` to the mounted set as most-recently-used, dropping the oldest past
// the LRU cap. A Set preserves insertion order, so we rebuild it in recency order.
function keepMounted(prev: Set<PageId>, page: PageId): Set<PageId> {
  const order = [...prev].filter(p => p !== page);
  order.push(page);
  while (order.length > MAX_ALIVE) order.shift();
  return new Set(order);
}

function AppInner() {
  const { user, hasFeature, token, userVerified } = useAuth();
  // ثيم الوقت: null ما لم يفعّله السوبر أدمن لهذا الحساب (src/lib/timeTheme.ts)
  const tod = useTimeOfDay();
  const isImpersonating = sessionStorage.getItem('_is_impersonating') === '1';

  // On mobile (< 768px) start with sidebar closed
  const [activePage, setActivePage]       = useState<PageId>(() => {
    // تحميل نسخة جديدة أثناء الانتقال (lib/autoUpdate.ts): نفتح الصفحة التي طُلبت.
    try {
      const target = sessionStorage.getItem(UPDATE_TARGET_KEY) as PageId | null;
      if (target) { sessionStorage.removeItem(UPDATE_TARGET_KEY); return target; }
    } catch {}
    try { if (sessionStorage.getItem('pharmacy-code')) return 'pharmacy-links'; } catch {}
    // صورة مُشارَكة من واتساب (share_target في manifest.json) ← صفحة «طلبيات المذاخر» لربطها بطلبية
    try { if (sessionStorage.getItem('ro-share') === '1') return 'rep-orders'; } catch {}
    try {
      const u = JSON.parse(getAuthUserRaw() || 'null');
      if (u?.role === 'commercial_rep') return 'commercial';
      // company_manager now uses the merged rep-analysis page
      const companyMgrIndividualPages: string[] = ['upload', 'representatives', 'scientific-reps', 'reports'];
      if (u?.role === 'company_manager') {
        const saved = localStorage.getItem('lastPage');
        if (saved && companyMgrIndividualPages.includes(saved)) return 'rep-analysis';
      }
    } catch {}
    const saved = localStorage.getItem('lastPage') as PageId | null;
    if (saved) return saved;
    try {
      const u = JSON.parse(getAuthUserRaw() || 'null');
      const homeRoles = NAV_ITEMS.find(n => n.id === 'home')?.roles ?? [];
      if (u?.role && homeRoles.includes(u.role)) return 'home';
    } catch {}
    return 'dashboard';
  });
  // التابلت (<1200px): القائمة تطفو فوق الصفحة، فتبدأ مغلقة حتى لا تغطي المحتوى
  const [sidebarOpen, setSidebarOpen]     = useState(() => window.innerWidth >= 1200);
  const [showAI, setShowAI]               = useState(() => localStorage.getItem('showAIAssistant') !== 'false');

  // إشارة "فتح تطبيق" مرة واحدة لكل يوم لكل مستخدم — راجع src/lib/engagementPing.ts
  useEffect(() => {
    if (!user) return;
    pingAppOpenIfNewDay(user.id);
  }, [user?.id]);
  useEngagementHeartbeat(activePage, !!user, user?.id);
  // تفعيل الملفات يُحفظ لكل مستخدم على حدة (وليس بمفتاح واحد مشترك)، ويبقى كما
  // هو عبر الريفرش أو تسجيل الخروج/الدخول لنفس الحساب، إلى أن يغيّره المستخدم بنفسه.
  const [activeFileIds, setActiveFileIds] = useState<number[]>(() => {
    try {
      const u = JSON.parse(getAuthUserRaw() || 'null');
      const saved = localStorage.getItem(u?.id ? `activeFileIds_${u.id}` : 'activeFileIds');
      if (saved) return JSON.parse(saved) as number[];
    } catch {}
    return [];
  });
  // إعادة تحميل تفعيل الملفات الخاص بالحساب الحالي عند تغيّر المستخدم المسجّل
  // دخوله (تبديل حساب، أو خروج ثم دخول) دون الحاجة لإعادة تحميل الصفحة بالكامل.
  // ملفات ميركاتو تحتاج تأكيد مطابقة أسماء مندوبيها — راجع الـuseEffect أدناه.
  const [mercatoRepNameCheckIds, setMercatoRepNameCheckIds] = useState<number[] | null>(null);
  // آخر قيمة لـactiveFileIds لمن يحتاجها خارج دورة الرسم («مجلد المبيعات» أدناه).
  const activeFileIdsNowRef = useRef<number[]>(activeFileIds);
  activeFileIdsNowRef.current = activeFileIds;
  const activeFileIdsUserRef = useRef<number | null | undefined>(user?.id ?? null);
  useEffect(() => {
    const uid = user?.id ?? null;
    if (activeFileIdsUserRef.current === uid) return;
    activeFileIdsUserRef.current = uid;
    try {
      const saved = uid ? localStorage.getItem(`activeFileIds_${uid}`) : null;
      setActiveFileIds(saved ? JSON.parse(saved) : []);
    } catch { setActiveFileIds([]); }
  }, [user?.id]);

  // ── تفعيل الملفات التراكمية (مبيعات المكتب / ميركاتو) تلقائياً لكل الحسابات ──
  // الملف التراكمي هو مصدر المبيعات الأساسي، فيُفعَّل افتراضياً عند الدخول وكلما
  // عادت النافذة للواجهة (تلتقط ملفاً وصل من حساب زميل أو من بوت). المستخدم حرّ
  // في تعطيله: تعطيله اليدوي يُسجَّل في `inactiveCumulative_<uid>` فلا يُعاد
  // تفعيله تلقائياً، إلى أن يُشغّله بنفسه (أو يرفع إليه رفعة جديدة).
  const cumulativeIdsRef = useRef<Set<number>>(new Set());
  const activateCumulative = useCallback(async () => {
    if (!token || !user?.id) return;
    try {
      const res = await fetch('/api/files', { headers: { Authorization: `Bearer ${token}` } });
      const j = await res.json();
      const files: any[] = Array.isArray(j.data) ? j.data : [];
      const ids = files.filter(f => f.isCumulative).map(f => f.id as number);
      cumulativeIdsRef.current = new Set(ids);
      let off: number[] = [];
      try { off = JSON.parse(localStorage.getItem(`inactiveCumulative_${user.id}`) || '[]'); } catch {}
      const toAdd = ids.filter(id => !off.includes(id));
      if (toAdd.length === 0) return;
      const key = `activeFileIds_${user.id}`;
      setActiveFileIds(prev => {
        const missing = toAdd.filter(id => !prev.includes(id));
        if (missing.length === 0) return prev;
        const next = [...prev, ...missing];
        try { localStorage.setItem(key, JSON.stringify(next)); } catch {}
        return next;
      });
    } catch { /* غير حرج — يبقى التفعيل اليدوي متاحاً */ }
  }, [token, user?.id]);

  useEffect(() => {
    activateCumulative();
    const onVisible = () => { if (document.visibilityState === 'visible') activateCumulative(); };
    document.addEventListener('visibilitychange', onVisible);
    // ملف تراكمي أُنشئ للتو (أول رفع لكوديشن المحافظات من «التقارير») يُفعَّل فوراً لا عند عودة النافذة.
    window.addEventListener('sales-files-changed', activateCumulative);
    return () => { document.removeEventListener('visibilitychange', onVisible); window.removeEventListener('sales-files-changed', activateCumulative); };
  }, [activateCumulative]);

  // مزامنة «الملفات المفعّلة» إلى السيرفر. التفعيل حالة متصفح بحتة، فبوت تلكرام
  // (يعمل بلا متصفح) كان مضطراً لافتراض «كل ملفات المكتب» فيخرج بأرقام أعلى مما
  // يعرضه التطبيق. تُرسَل عند كل تغيير وعند أول تحميل كي تبقى الصورة حيّة.
  useEffect(() => {
    if (!token || !user?.id) return;
    const t = setTimeout(() => {
      fetch('/api/active-files', {
        method: 'PUT',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ fileIds: activeFileIds }),
      }).catch(() => {});
    }, 800);
    return () => clearTimeout(t);
  }, [activeFileIds, token, user?.id]);

  // Re-derive each scientific rep's commercial reps from the ACTIVE file(s) whenever
  // the active set changes. Different files attribute commercial reps to areas
  // differently, so a rep belongs to a sci-rep only if they have a sale/return in
  // one of the sci-rep's areas within the active file(s). Debounced.
  useEffect(() => {
    if (!token || activeFileIds.length === 0) return;
    // نفس الملفات خلال 10 دقائق ⇒ لا إعادة (كان يُطلب عند كل فتح/تبويب ويُثقل السيرفر).
    const key = [...activeFileIds].sort((a, b) => a - b).join(',');
    try {
      const last = JSON.parse(localStorage.getItem('sciCommSync') || 'null');
      if (last?.key === key && Date.now() - last.at < 10 * 60_000) return;
    } catch { /* ignore */ }
    const t = setTimeout(() => {
      try { localStorage.setItem('sciCommSync', JSON.stringify({ key, at: Date.now() })); } catch { /* ignore */ }
      fetch('/api/scientific-reps/sync-commercials-by-file', {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ fileIds: activeFileIds }),
      }).catch(() => {});
    }, 800);
    return () => clearTimeout(t);
  }, [activeFileIds, token]);

  // مطابقة أسماء مندوبي ميركاتو: كانت تُفحص فقط لحظة الرفع من صفحة «رفع الملفات»
  // (UploadPage) — فأي ملف ميركاتو يُفعَّل لاحقاً من صفحة أخرى (أو يصل عبر بوت
  // تيليغرام الذي لا يمر بتلك الصفحة إطلاقاً) كان يبقى بأسماء غير محسومة للأبد:
  // مبيعاته غير منسوبة لأي مندوب علمي فتظهر تقاريره صفراً رغم تفعيل الملف. الفحص
  // هنا يعمل عند أي تغيّر في مجموعة الملفات المفعّلة أياً كانت الصفحة التي فعّلتها.
  useEffect(() => {
    if (!token || activeFileIds.length === 0) return;
    const t = setTimeout(() => {
      fetch(`/api/scientific-reps/rep-names/check?fileIds=${activeFileIds.join(',')}`, {
        headers: { Authorization: `Bearer ${token}` },
      })
        .then(r => r.json())
        .then(j => { if ((j.data?.pending ?? []).length > 0) setMercatoRepNameCheckIds(activeFileIds); })
        .catch(() => {});
    }, 800);
    return () => clearTimeout(t);
  }, [activeFileIds, token]);

  // Keep a ref so the popstate closure always sees the latest activePage
  const activePageRef = useRef(activePage);
  const pageScrollRef = useRef<Partial<Record<PageId, number>>>({}); // مكان كل صفحة لحظة مغادرتها
  useEffect(() => { activePageRef.current = activePage; }, [activePage]);

  // Keep a ref so the popstate closure always sees the latest sidebarOpen
  const sidebarOpenRef = useRef(sidebarOpen);
  useEffect(() => { sidebarOpenRef.current = sidebarOpen; }, [sidebarOpen]);

  // Sync with browser history so mobile back button navigates within the app
  useEffect(() => {
    // المتصفح يعيد التمرير القديم مع كل رجوع فتقفز الصفحة لأعلاها عند إغلاق نافذة — نديره نحن
    history.scrollRestoration = 'manual';
    const saved = (localStorage.getItem('lastPage') as PageId) || 'dashboard';
    // Single base entry – when popped we know user wants to exit
    history.replaceState({ page: saved }, '');
    // Working entry – user always sits here when no layers open.
    // Except when launched from the share sheet (Viber/WhatsApp → Ordine): a page may only
    // close itself (window.close) while its history has a single entry, and the share flow
    // closes the app after saving to return the user to the chat. Back then simply exits.
    if (!(window as any).__ordineShareLaunch) history.pushState({ page: saved, appShell: true }, '');

    let exitPending = false;
    let exitTimer: ReturnType<typeof setTimeout> | null = null;
    let toastEl: HTMLDivElement | null = null;

    const clearExitState = () => {
      exitPending = false;
      if (exitTimer) { clearTimeout(exitTimer); exitTimer = null; }
      if (toastEl) { toastEl.style.opacity = '0'; setTimeout(() => { toastEl?.remove(); toastEl = null; }, 150); }
    };

    const showExitToast = () => {
      toastEl = document.createElement('div');
      toastEl.textContent = 'اضغط مرة أخرى للخروج';
      Object.assign(toastEl.style, {
        position: 'fixed', bottom: '80px', left: '50%',
        transform: 'translateX(-50%)',
        background: 'rgba(15,23,42,0.88)', color: '#fff',
        padding: '10px 22px', borderRadius: '24px', fontSize: '14px',
        fontWeight: '600', zIndex: '99999', pointerEvents: 'none',
        backdropFilter: 'blur(6px)', direction: 'rtl',
        boxShadow: '0 4px 20px rgba(0,0,0,0.35)',
        opacity: '0', transition: 'opacity .15s',
      });
      document.body.appendChild(toastEl);
      requestAnimationFrame(() => { if (toastEl) toastEl.style.opacity = '1'; });
    };

    const handlePopState = (e: PopStateEvent) => {
      // 0. Close mobile sidebar first if it's open
      if (sidebarOpenRef.current && window.innerWidth < 768) {
        setSidebarOpen(false);
        history.pushState({ page: activePageRef.current, appShell: true }, '');
        clearExitState();
        return;
      }

      // 0b. قائمة اقتراحات مفتوحة تُغلق وحدها قبل أي نافذة تحتها
      if (closeTopPopup()) {
        history.pushState({ page: activePageRef.current, appShell: true }, '');
        clearExitState();
        return;
      }

      // 1. Let open layers intercept (CommercialRepPage listens to this)
      const layerEv = new CustomEvent('before-navigate-back', {
        cancelable: true,
        detail: { activePage: activePageRef.current },
      });
      window.dispatchEvent(layerEv);
      if (layerEv.defaultPrevented) {
        // A layer was closed – re-push working entry immediately so
        // the stack depth is restored with no visible navigation
        history.pushState({ page: activePageRef.current, appShell: true }, '');
        clearExitState();
        return;
      }

      // 1a. نافذة مفتوحة لم تربطها صفحتها بالرجوع
      if (closeTopOverlay()) {
        history.pushState({ page: activePageRef.current, appShell: true }, '');
        clearExitState();
        return;
      }

      // 1b. If we landed on a navEntry (pushed by navigateTo), skip it silently.
      //     This happens when the user closes a drawer then presses back a second
      //     time — the navigateTo entry for the current page sits below the
      //     appShell entry and must be jumped over to reach the real previous page.
      if (e.state?.navEntry) {
        history.back();
        return;
      }

      // 2. Normal page back-navigation (entries pushed by navigateTo)
      const targetPage = e.state?.page as PageId | undefined;
      if (targetPage && targetPage !== activePageRef.current) {
        localStorage.setItem('lastPage', targetPage);
        // Ensure the target is mounted before showing it — with LRU keep-alive it
        // may have been unmounted, and a bare setActivePage would show a blank page.
        setMountedPages(prev => keepMounted(prev, targetPage));
        setActivePage(targetPage);
        const top = pageScrollRef.current[targetPage] ?? 0;
        requestAnimationFrame(() => requestAnimationFrame(() => window.scrollTo({ top, behavior: 'instant' })));
        clearExitState();
        return;
      }

      // 3. Same page or no page state → exit candidate
      // Re-push working entry immediately so browser shows NO navigation animation
      history.pushState({ page: activePageRef.current, appShell: true }, '');

      if (exitPending) {
        // Second press within 1s → exit for real (go back twice to leave the app)
        clearExitState();
        history.go(-2);
        return;
      }

      exitPending = true;
      navigator.vibrate?.(40);
      showExitToast();
      exitTimer = setTimeout(clearExitState, 1000);
    };

    window.addEventListener('popstate', handlePopState);
    return () => {
      window.removeEventListener('popstate', handlePopState);
      clearExitState();
    };
  }, [])

  // Track which pages have been visited — only those get mounted
  const [mountedPages, setMountedPages] = useState<Set<PageId>>(() => new Set([activePage]));
  const prevActivePage = activePage;

  // Prefetch page CODE (JS chunks) in the background, one at a time during idle,
  // so the FIRST navigation to any page is instant (no chunk download wait).
  // Crucially this does NOT mount the pages — no data fetch, no DOM, no timers.
  // That cost stays on-demand: a page only mounts (and fetches) when actually visited.
  useEffect(() => {
    const importers = [
      _importHome, _importDashboard, _importUpload, _importRepresentatives, _importScientificReps,
      _importDoctors, _importMonthlyPlans, _importDailyPlan, _importReports, _importUsers,
      _importRepAnalysis, _importCommercial, _importSurvey, _importFMS, _importSalesData,
      _importDistributorSales, _importFileFilter, _importPharmacyAnalysis, _importItemAnalysis,
      _importBonusSales, _importOrgStructure, _importAccountBuilder, _importAqdarExport,
      _importTeamEngagement, _importRepFollowup, _importProvinceTeams, _importMotivation,
    ];

    // على شبكة بطيئة أو وضع توفير البيانات، سحب ~6MB من الشيفرة مقدّماً يضرّ أكثر
    // مما ينفع: يزاحم طلبات الـAPI التي تنتظرها الصفحة المفتوحة فعلاً. نكتفي
    // حينها بالتحميل عند الزيارة.
    const conn = (navigator as any).connection;
    if (conn?.saveData) return;
    if (typeof conn?.effectiveType === 'string' && /2g/.test(conn.effectiveType)) return;

    let i = 0;
    let cancelled = false;
    const idle = (window as any).requestIdleCallback ?? ((cb: () => void) => setTimeout(cb, 400));
    const pump = () => {
      if (cancelled || i >= importers.length) return;
      importers[i++]().catch(() => {}); // load next chunk, ignore failures
      idle(pump);                        // schedule the one after it
    };
    // مهلة بدء: تُترك الشبكة أولاً لطلبات بيانات الصفحة الحالية، فالمستخدم ينتظر
    // تلك لا شيفرة صفحات لم يفتحها بعد.
    const startTimer = setTimeout(() => idle(pump), 2500);
    return () => { cancelled = true; clearTimeout(startTimer); };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const navigateTo = useCallback((page: PageId) => {
    localStorage.setItem('lastPage', page);
    // نسخة جديدة نُشرت: الانتقال لصفحة أخرى لحظة آمنة لتحميلها — تفتح الصفحة المطلوبة.
    if (page !== activePageRef.current && reloadIfUpdatePending(page)) return;
    // Only push a new history entry when moving to a different page.
    // Pushing same-page entries creates orphan entries that cause false exit triggers.
    if (page !== activePageRef.current) {
      pageScrollRef.current[activePageRef.current] = window.scrollY;
      history.pushState({ page, navEntry: true }, '');
      sendEngagementPing('page_view', page);
    }
    setActivePage(page);
    // التابلت: القائمة طافية فوق الصفحة — تُغلق بعد اختيار الصفحة
    if (window.innerWidth >= 768 && window.innerWidth < 1200) setSidebarOpen(false);
    // Keep-alive with an LRU cap so recently-used pages stay instant to return to
    // while stale ones are freed (see keepMounted / MAX_ALIVE).
    setMountedPages(prev => keepMounted(prev, page));
  }, []);
  // صفحة أُطفئت من «المميزات» لا تُفتح حتى لو كانت آخر صفحة محفوظة (lastPage) —
  // ننتقل لأول صفحة مسموحة في القائمة الجانبية لهذا الدور.
  useEffect(() => {
    const isHidden = (pageId: string) =>
      (isMarketerUser(user) && MARKETER_HIDDEN_PAGES.has(pageId))
      || Object.entries(FEATURE_PAGE_MAP).some(([k, p]) => p === pageId && !hasFeature(k));
    // ننتظر تأكيد /api/auth/me: لقطة مخزّنة قديمة (تبديل حساب/تبويب جديد) كانت تطرد
    // المستخدم من صفحة مفعّلة فعلاً قبل أن تصل صلاحياته الحقيقية بلحظات.
    if (!user || !userVerified || !isHidden(activePage)) return;
    const fallback = NAV_ITEMS.find(n =>
      (n.roles.length === 0 || n.roles.includes(user.role)) && !isHidden(n.id));
    if (fallback) navigateTo(fallback.id as PageId);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activePage, user, userVerified]);


  // Also mount the initial page
  useEffect(() => {
    setMountedPages(prev => { const s = new Set(prev); s.add(prevActivePage); return s; });
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const toggleFileActive = useCallback((id: number | null) => {
    const key = user?.id ? `activeFileIds_${user.id}` : 'activeFileIds';
    const offKey = `inactiveCumulative_${user?.id ?? ''}`;
    // تعطيل ملف تراكمي يدوياً يُحفظ كي لا يعيد التفعيل التلقائي تشغيله (عمليات
    // مجموعة idempotent فلا تتأثر بتنفيذ الـupdater مرتين في StrictMode).
    const setOff = (cid: number, off: boolean) => {
      try {
        const cur: number[] = JSON.parse(localStorage.getItem(offKey) || '[]');
        const next = off ? [...new Set([...cur, cid])] : cur.filter(x => x !== cid);
        localStorage.setItem(offKey, JSON.stringify(next));
      } catch {}
    };
    if (id === null) {
      cumulativeIdsRef.current.forEach(cid => setOff(cid, true));
      setActiveFileIds([]);
      localStorage.removeItem(key);
      return;
    }
    setActiveFileIds(prev => {
      const wasOn = prev.includes(id);
      const next = wasOn ? prev.filter(x => x !== id) : [...prev, id];
      if (cumulativeIdsRef.current.has(id)) setOff(id, wasOn);
      localStorage.setItem(key, JSON.stringify(next));
      return next;
    });
  }, [user?.id]);

  // «مجلد المبيعات» رفع ملفاً تلقائياً: نفس ما يلي رفعة من صفحة «رفع الملفات» — تفعيل
  // الملف، رمي كاش التقارير، تحديث القائمة، وفحص أسماء ميركاتو الجديدة.
  const onFolderUploaded = useCallback((r: FolderUploadResult) => {
    if (!activeFileIdsNowRef.current.includes(r.fileId)) toggleFileActive(r.fileId);
    window.dispatchEvent(new CustomEvent('report-data-changed'));
    window.dispatchEvent(new CustomEvent('sales-files-changed'));
    checkNewAreas();
    if (r.sourceSystem === 'mercato' && token) {
      fetch(`/api/scientific-reps/rep-names/check?fileIds=${r.fileId}`, { headers: { Authorization: `Bearer ${token}` } })
        .then(res => res.json())
        .then(j => { if ((j.data?.pending ?? []).length > 0) setMercatoRepNameCheckIds([r.fileId]); })
        .catch(() => {});
    }
  }, [toggleFileActive, token]);

  // Show login page when not authenticated
  if (!user) return <LoginPage />;

  // Page definitions — each page only mounts once and stays in DOM (hidden when inactive)
  const allPages: { id: PageId; node: React.ReactNode }[] = [
    { id: 'home',            node: <HomePage activeFileIds={activeFileIds} onNavigate={navigateTo} /> },
    { id: 'dashboard',       node: <DashboardPage onNavigate={navigateTo} activeFileIds={activeFileIds} onFileActivated={toggleFileActive} /> },
    { id: 'upload',          node: <UploadPage activeFileIds={activeFileIds} onFileActivated={toggleFileActive} /> },
    { id: 'representatives', node: <RepresentativesPage activeFileIds={activeFileIds} onNavigate={navigateTo} /> },
    { id: 'scientific-reps', node: <ScientificRepsPage /> },
    { id: 'doctors',         node: <DoctorsPage /> },
    { id: 'monthly-plans',   node: <MonthlyPlansPage /> },
    { id: 'daily-plan',      node: <DailyPlanPage /> },
    { id: 'reports',         node: <ReportsPage activeFileIds={activeFileIds} onNavigate={navigateTo} /> },
    { id: 'users',           node: <UsersPage /> },
    { id: 'rep-analysis',    node: <RepAnalysisPage onNavigate={navigateTo} activeFileIds={activeFileIds} onFileActivated={toggleFileActive} /> },
    { id: 'commercial',      node: <CommercialRepPage /> },
    { id: 'master-survey',   node: <SurveyPage /> },
    { id: 'rep-field-survey', node: <RepFieldSurveyPage /> },
    { id: 'fms',             node: <FMSPage /> },
    { id: 'sales-data',      node: <SalesDataPage /> },
    { id: 'stock-ledger',    node: <StockLedgerPage /> },
    { id: 'stock-flow',      node: <StockFlowPage /> },
    { id: 'app-usage',       node: <AppUsagePage /> },
    { id: 'ai-costs',        node: <AiCostsPage /> },
    { id: 'smart-ask',       node: <SmartAskPage /> },
    { id: 'office-stock',    node: <OfficeStockPage /> },
    { id: 'warehouse-registry', node: <WarehouseRegistryPage /> },
    { id: 'client-registry',    node: <ClientRegistryPage /> },
    { id: 'pharmacy-links',     node: <PharmacyLinksPage /> },
    { id: 'distributor-sales', node: <DistributorSalesPage /> },
    { id: 'file-filter',        node: <FileFilterPage /> },
    { id: 'pharmacy-analysis',  node: <PharmacyAnalysisPage /> },
    { id: 'item-analysis',      node: <ItemAnalysisPage /> },
    { id: 'quiz-assist',        node: <QuizAssistPage /> },
    { id: 'showcase-3d',        node: <ShowcasePage /> },
    { id: 'bonus-sales',        node: <BonusSalesPage /> },
    { id: 'org-structure',      node: <OrgStructurePage /> },
    { id: 'account-builder',    node: <AccountBuilderPage /> },
    { id: 'aqdar-export',       node: <AqdarExportPage /> },
    { id: 'team-engagement',    node: <TeamEngagementPage /> },
    { id: 'rep-followup',       node: <RepFollowupPage /> },
    { id: 'motivation',         node: <MotivationPage /> },
    { id: 'province-teams',     node: <ProvinceTeamsPage activeFileIds={activeFileIds} /> },
    { id: 'rep-orders',         node: <RepOrdersPage /> },
    { id: 'rep-sales',          node: <RepSalesPage /> },
    { id: 'warehouse-dispatch', node: <WarehouseDispatchPage /> },
    { id: 'wa-chats', node: <WaChatsPage /> },
    { id: 'wa-campaigns',       node: <WaCampaignsPage /> },
    { id: 'items-catalog',      node: <ItemsCatalogManagePage /> },
    { id: 'roleplay',           node: <RoleplayPage /> },
  ];

  return (
    <div className={`app-shell ${tod ? 'tod-on' : ''}`} data-tod={tod ?? undefined} dir="rtl">
      <ImpersonationBanner />
      <Sidebar
        activePage={activePage}
        onNavigate={navigateTo}
        isOpen={sidebarOpen}
        onToggle={() => setSidebarOpen(!sidebarOpen)}
        activeFileIds={activeFileIds}
        showAI={showAI}
        onAIToggle={!AI_ASSISTANT_ON ? undefined : () => setShowAI(v => { const n = !v; localStorage.setItem('showAIAssistant', String(n)); return n; })}
      />
      {sidebarOpen && <div className="sidebar-tablet-backdrop" onClick={() => setSidebarOpen(false)} />}
      <main className={`app-main ${sidebarOpen ? 'sidebar-open' : 'sidebar-closed'}`}
        style={isImpersonating ? { paddingTop: 40 } : undefined}>
        <div className="app-topbar sidebar--desktop-only">
          {!sidebarOpen && (
            <button className="app-topbar-reopen" onClick={() => setSidebarOpen(true)} title="إظهار القائمة الجانبية">
              <Icon name="menu" size={20} />
            </button>
          )}
          <span className="app-topbar-icon"><Icon name={getPageHeaderIcon(activePage)} size={20} /></span>
          <div style={{ minWidth: 0 }}>
            {(() => {
              const fallbackTitle = NAV_ITEMS.find(n => n.id === activePage)?.labelAr ?? '';
              const header = getPageHeader(activePage, fallbackTitle, isMarketerUser(user));
              return (
                <>
                  <div className="app-topbar-title">{header.title}</div>
                  {header.subtitle && <div className="app-topbar-subtitle">{header.subtitle}</div>}
                </>
              );
            })()}
          </div>
        </div>
        {allPages.map(({ id, node }) => {
          const isMounted = mountedPages.has(id);
          const isActive  = activePage === id;
          if (!isMounted) return null;
          return (
            <Suspense key={id} fallback={<PageLoader />}>
              <div style={isActive ? undefined : { display: 'none', visibility: 'hidden', pointerEvents: 'none' }}>
                <PageActiveContext.Provider value={isActive}>{node}</PageActiveContext.Provider>
              </div>
            </Suspense>
          );
        })}
      </main>
      {AI_ASSISTANT_ON && hasFeature('ai_assistant') && showAI && (
        <Suspense fallback={null}>
          <AIAssistant activePage={activePage} navigateTo={navigateTo} />
        </Suspense>
      )}
      {token && user?.id != null && hasFeature('sales_folder_link') && (
        <SalesFolderWatcher userId={user.id} token={token} onUploaded={onFolderUploaded} />
      )}
      {token && <AreaLinkPrompt token={token} />}
      {token && user?.role === 'office_employee' && hasFeature('app_usage') && (
        <Suspense fallback={null}><GeoFixedNotice base="/api/app-usage" token={token} onOpen={() => navigateTo('app-usage')} /></Suspense>
      )}
      {mercatoRepNameCheckIds && token && (
        <RepNameMatchModal
          token={token}
          fileIds={mercatoRepNameCheckIds}
          onClose={() => setMercatoRepNameCheckIds(null)}
        />
      )}
    </div>
  );
}

export default function App() {
  return (
    <ErrorBoundary>
      <AuthProvider>
        <LanguageProvider>
          <AppInner />
          <InstallGuide />
        </LanguageProvider>
      </AuthProvider>
    </ErrorBoundary>
  );
}
