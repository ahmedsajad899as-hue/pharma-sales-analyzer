import { useEffect, useMemo, useRef, useState, lazy, Suspense } from 'react';
import { usePopupBack } from '../hooks/useBackHandler';
import type { PageId } from '../App';
import AnalysisRenderer from '../components/AnalysisRenderer';
import ReportAiButton from '../components/ReportAiButton';
import LocationSharing from '../components/LocationSharing';
import DailyCallsMap, { type VisitPoint } from '../components/DailyCallsMap';
const RepTrackingMap = lazy(() => import('../components/RepTrackingMap'));
import { useAuth, isMarketerUser } from '../context/AuthContext';
import { useLanguage } from '../context/LanguageContext';
import { Icon, type IconName } from '../config/icons';
import ProvinceRepsToggle, { useProvinceRepScope, filterByProvinceScope } from '../components/ProvinceRepsToggle';

interface Stats { sciRepsCount: number; filesCount: number; areasCount: number; totalSales: number; totalReturns: number; }
interface UploadedFile { id: number; originalName: string; rowCount: number; uploadedAt: string; _count?: { sales: number }; }
interface FileMonetary { id: number; name: string; salesValue: number; returnsValue: number; }
interface ActiveStats { totalSalesValue: number; totalReturnsValue: number; files: FileMonetary[]; }
interface DailyRep { id: number; name: string; }
interface DailyCallsData { visits: VisitPoint[]; reps: DailyRep[]; total: number; }

// Arabic normalization for search matching (handles أإآ→ا, ة→ه, ى→ي, tashkeel)
const normArabic = (s: string) => String(s ?? '').normalize('NFKC').trim().toLowerCase()
  .replace(/أ|إ|آ/g, 'ا').replace(/ة/g, 'ه').replace(/ى/g, 'ي')
  .replace(/[ًٌٍَُِّْ]/g, '').replace(/\s+/g, ' ');

export default function DashboardPage({ onNavigate, activeFileIds, onFileActivated }: { onNavigate: (p: PageId) => void; activeFileIds: number[]; onFileActivated: (id: number) => void }) {
  const { token, user, hasFeature, requiresGps, getDoctorFilterPlanMode } = useAuth();
  const { t } = useLanguage();
  const authH = () => ({ Authorization: `Bearer ${token}` });
  // المسوّق: زيارات صيدليات فقط، تسجيلاً وعرضاً
  const isMarketer = isMarketerUser(user);
  const [stats, setStats]         = useState<Stats>({ sciRepsCount: 0, filesCount: 0, areasCount: 0, totalSales: 0, totalReturns: 0 });
  const [loading, setLoading]     = useState(true);

  // Active-files monetary stats
  const [activeStats, setActiveStats]       = useState<ActiveStats>({ totalSalesValue: 0, totalReturnsValue: 0, files: [] });
  const [activeStatsLoading, setActiveStatsLoading] = useState(false);
  const [openDropdown, setOpenDropdown]     = useState<'sales' | 'returns' | 'net' | null>(null);
  const [dropdownPos, setDropdownPos]       = useState<{ top: number; left: number; width: number } | null>(null);
  const dropdownRef = useRef<HTMLDivElement>(null);

  // Files panel
  const [showFiles, setShowFiles] = useState(false);
  const [files, setFiles]         = useState<UploadedFile[]>([]);
  const [filesLoading, setFilesLoading] = useState(false);

  // Areas panel
  const [showAreas, setShowAreas]     = useState(false);
  const [areas, setAreas]             = useState<{ id: number; name: string }[]>([]);
  const [areasLoading, setAreasLoading] = useState(false);
  const [areaSearch, setAreaSearch]   = useState('');

  // Per-file analysis
  const [analyzeFile, setAnalyzeFile]   = useState<UploadedFile | null>(null);
  const [analysisText, setAnalysisText] = useState('');
  const [analyzeLoading, setAnalyzeLoading] = useState(false);

  // ── Daily Calls ───────────────────────────────────────────
  const _todayLocal = new Date();
  const todayStr = `${_todayLocal.getFullYear()}-${String(_todayLocal.getMonth() + 1).padStart(2, '0')}-${String(_todayLocal.getDate()).padStart(2, '0')}`;
  const [callsDateFrom, setCallsDateFrom] = useState<string>(todayStr);
  const [callsDateTo,   setCallsDateTo]   = useState<string>(todayStr);
  const [callsRepId, setCallsRepId]       = useState<number | ''>('');
  const [rawCallsData, setCallsData]    = useState<DailyCallsData | null>(null);
  const [callsLoading, setCallsLoading] = useState(false);
  const [showMap, setShowMap]           = useState(false);
  const isCompanyManager = ['company_manager', 'team_leader', 'office_manager', 'office_employee', 'office_hr'].includes(user?.role ?? '');
  const [showCallsSection, setShowCallsSection] = useState(() =>
    ['company_manager', 'team_leader', 'office_manager', 'office_employee', 'office_hr'].includes(user?.role ?? '') ? true : localStorage.getItem('dash_calls_open') === 'true'
  );
  const [showCallStats, setShowCallStats] = useState(false);
  const isManagerOrAdmin = useAuth().isManagerOrAdmin;
  // Pre-fetched rep list for managers — shown in dropdown even when today has no visits
  const [dashRepsAll, setDashReps] = useState<{ id: number; name: string; isProvinceMember?: boolean }[]>([]);
  // بغداد افتراضياً؛ زر «مندوبي المحافظات» يعرض زياراتهم وحدهم. الفلترة على
  // البيانات نفسها (لا القائمة فقط) كي لا تختلط زيارات المحافظات بـ«كل المندوبين».
  const [onlyProvince, setOnlyProvince] = useProvinceRepScope('daily-calls');
  const dashReps = useMemo(() => filterByProvinceScope(dashRepsAll, onlyProvince), [dashRepsAll, onlyProvince]);
  const callsData = useMemo<DailyCallsData | null>(() => {
    if (!rawCallsData) return rawCallsData;
    const provinceIds = new Set(dashRepsAll.filter(r => r.isProvinceMember).map(r => r.id));
    if (provinceIds.size === 0 && !isMarketer) return rawCallsData;
    const keep = (repId: number | null | undefined) => provinceIds.size === 0 || (repId != null && provinceIds.has(repId)) === onlyProvince;
    const visits = rawCallsData.visits.filter(v => keep(v.scientificRep?.id) && (!isMarketer || (v as any)._visitType === 'pharmacy'));
    return { ...rawCallsData, visits, reps: rawCallsData.reps.filter(r => keep(r.id)), total: visits.length };
  }, [rawCallsData, dashRepsAll, onlyProvince, isMarketer]);
  const changeProvinceScope = (v: boolean) => {
    setOnlyProvince(v);
    if (callsRepId !== '') { setCallsRepId(''); loadDailyCalls(callsDateFrom, callsDateTo, ''); }
  };
  const isScientificRep  = ['scientific_rep', 'supervisor'].includes(user?.role ?? '');
  const canHavePlan      = ['user', 'scientific_rep', 'team_leader', 'supervisor', 'commercial_rep'].includes(user?.role ?? '');
  const [likingVisit, setLikingVisit]   = useState<number | null>(null);
  const [showLikersId, setShowLikersId] = useState<number | null>(null);
  const [showItemNotesId, setShowItemNotesId] = useState<number | null>(null);
  const [visitInfoPopup, setVisitInfoPopup] = useState<number | null>(null);
  const likeTimer = useRef<any>(null);

  // ── Quick Call Log ──────────────────────────────────────────
  const [showCallLog, setShowCallLog]         = useState(false);
  const [callsCompact, setCallsCompact]        = useState(true);
  const [activePlan, setActivePlan]           = useState<any>(null);
  const [clDoctor, setClDoctor]               = useState('');
  const [clSuggestions, setClSuggestions]     = useState<any[]>([]);
  const [clShowSugg, setClShowSugg]           = useState(false);
  const [clSelectedEntry, setClSelectedEntry] = useState<any>(null);
  const [clNotInPlan, setClNotInPlan]         = useState(false);
  const [clAddToPlan, setClAddToPlan]         = useState(false);
  const [clOtherDocId, setClOtherDocId]       = useState<number | null>(null);
  const [clOtherDoc, setClOtherDoc]           = useState<any>(null);     // catalog doctor full object
  const [clManualMode, setClManualMode]       = useState(false);         // no match anywhere
  const [clEditDocOpen, setClEditDocOpen]         = useState(false);
  const [clEditDocSpecialty, setClEditDocSpecialty]   = useState('');
  const [clEditDocSpecialtySugg, setClEditDocSpecialtySugg] = useState<string[]>([]);
  const [clEditDocSpecialtyShow, setClEditDocSpecialtyShow] = useState(false);
  const [clEditDocPharmacy, setClEditDocPharmacy]     = useState('');
  const [clEditDocPharmacySugg, setClEditDocPharmacySugg] = useState<string[]>([]);
  const [clEditDocPharmacyShow, setClEditDocPharmacyShow] = useState(false);
  const [clEditDocAreaId, setClEditDocAreaId]         = useState('');
  const [clEditDocAreaName, setClEditDocAreaName]     = useState('');
  const [clEditDocAreaSugg, setClEditDocAreaSugg]     = useState<any[]>([]);
  const [clEditDocAreaShow, setClEditDocAreaShow]     = useState(false);
  const [clEditDocSaving, setClEditDocSaving]         = useState(false);
  const [clEditDocError, setClEditDocError]           = useState('');
  const [clManualSpecialty, setClManualSpecialty] = useState('');
  const [clManualSpecialtySugg, setClManualSpecialtySugg] = useState<string[]>([]);
  const [clManualSpecialtyShow, setClManualSpecialtyShow] = useState(false);
  const [clManualPharmacy, setClManualPharmacy]   = useState('');
  const [clManualPharmacySugg, setClManualPharmacySugg] = useState<string[]>([]);
  const [clManualPharmacyShow, setClManualPharmacyShow] = useState(false);
  const [clManualAreaId, setClManualAreaId]       = useState('');
  const [clManualAreaName, setClManualAreaName]   = useState('');
  const [clManualAreaSugg, setClManualAreaSugg]   = useState<any[]>([]);
  const [clManualAreaShow, setClManualAreaShow]   = useState(false);
  const [clMissingFields, setClMissingFields]     = useState<string[]>([]);  // missing fields for existing doctor
  const [clDidYouMean, setClDidYouMean]           = useState<{ candidate: any; _inPlan: boolean } | null>(null);
  const [clAreas, setClAreas]                 = useState<any[]>([]);
  const [clItemId, setClItemId]               = useState('');
  const [clItemName, setClItemName]           = useState('');
  const [clItemSugg, setClItemSugg]           = useState<any[]>([]);
  const [clItemShowSugg, setClItemShowSugg]   = useState(false);
  const [clAllItems, setClAllItems]           = useState<any[]>([]);
  const [clFeedback, setClFeedback]           = useState<string[]>(['pending']);
  const [clDualFeedback, setClDualFeedback]   = useState(false); // allow 2 feedback choices
  const [showItemsPopup, setShowItemsPopup]   = useState(false);
  const [itemsPopupSearch, setItemsPopupSearch] = useState('');
  const [itemsPopupLoading, setItemsPopupLoading] = useState(false);
  const [clNotes, setClNotes]                 = useState('');
  const [clSaving, setClSaving]               = useState(false);
  const [clError, setClError]                 = useState('');
  const [clNow, setClNow]                     = useState('');
  const [clLat, setClLat]                     = useState<number | null>(null);
  const [clLng, setClLng]                     = useState<number | null>(null);
  const [clAccuracy, setClAccuracy]           = useState<number | null>(null);
  const [clGpsStatus, setClGpsStatus]         = useState<'idle'|'getting'|'got'|'denied'>('idle');
  const [clGpsWarning, setClGpsWarning]         = useState(false); // show GPS alert before submit
  const [clGpsRefining, setClGpsRefining]       = useState(false); // GPS watch still running, accuracy may still improve
  const [waitingForSettings, setWaitingForSettings] = useState(false); // waiting for user to return from location settings
  const clTimerRef = useRef<any>(null);
  const itemInputRef = useRef<HTMLInputElement>(null);
  const fillCallLogRef    = useRef<typeof fillCallLogFromVoiceData>(async () => {});
  const fillPharmacyRef   = useRef<typeof fillPharmacyFromVoiceData>(() => {});
  const openCallLogNoResetRef = useRef<typeof openCallLog_noReset>(() => {});
  const clGpsWatchRef = useRef<number | null>(null);
  const clGpsBestAccRef = useRef<number>(Infinity);
  // ── Silent Location Tracking ─────────────────────────────
  const trackingActiveRef   = useRef(false);
  const trackingIntervalRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const lastCallTimeRef     = useRef<number | null>(null); // ms timestamp of last saved call
  // موافقة المندوب على إرسال موقعه: undefined = لم تُحمَّل أو لا تخصّ هذا الحساب
  const [locConsent, setLocConsent] = useState<boolean | null | undefined>(undefined);
  const [locAsking, setLocAsking]   = useState(false);
  const [locBusy, setLocBusy]       = useState(false);
  const [locError, setLocError]     = useState('');
  const [locSharing, setLocSharing] = useState(false);
  const fabHoldTimerRef     = useRef<ReturnType<typeof setTimeout> | null>(null);
  const fabLongFiredRef     = useRef(false);
  // Tracking-map modal state
  const [trackingMapRepId, setTrackingMapRepId] = useState<number | null>(null);
  // ── Call Type (doctor / pharmacy) ─────────────────────────
  const [callTypeRaw, setCallType]            = useState<'doctor' | 'pharmacy'>('doctor');
  const callType = isMarketer ? 'pharmacy' : callTypeRaw;
  const [isDoubleVisit, setIsDoubleVisit]     = useState(false);
  // ── Pharmacy Call Fields ───────────────────────────────────
  const [clPharmacyName, setClPharmacyName]       = useState('');
  const [clPharmacyAreaId, setClPharmacyAreaId]   = useState('');
  const [clPharmacyAreaName, setClPharmacyAreaName] = useState('');
  interface PharmacyItem { tempId: number; itemId: string; itemName: string; notes: string; showSugg: boolean; sugg: any[]; }
  const [clPharmacyItems, setClPharmacyItems]     = useState<PharmacyItem[]>([{ tempId: 1, itemId: '', itemName: '', notes: '', showSugg: false, sugg: [] }]);
  const clPharmacyItemCounter = useRef(2);
  const pharmItemInputRefs = useRef<Map<number, HTMLInputElement>>(new Map());
  const [clPharmacyAreaSugg, setClPharmacyAreaSugg]         = useState<any[]>([]);
  const [clPharmacyAreaShowSugg, setClPharmacyAreaShowSugg] = useState(false);
  const [clPharmacyNameSugg, setClPharmacyNameSugg]         = useState<string[]>([]);
  const [clPharmacyNameShowSugg, setClPharmacyNameShowSugg] = useState(false);
  const [clPharmacyIsNew, setClPharmacyIsNew]               = useState(false);
  const [clAllPharmacies, setClAllPharmacies]               = useState<string[]>([]);
  const pharmInputRef = useRef<HTMLInputElement>(null);
  // ── Calls list filter / single-visit map ──────────────────
  const [mapSingleVisit, setMapSingleVisit] = useState<VisitPoint | null>(null);
  const [fSearch, setFSearch]               = useState('');
  const [fType, setFType]                   = useState<'all' | 'doctor' | 'pharmacy'>('all');
  const [fDouble, setFDouble]               = useState(false);
  // ── Voice ──────────────────────────────────────────────────
  const [voiceListening, setVoiceListening]   = useState(false);
  const [voiceParsing, setVoiceParsing]       = useState(false);
  const [voiceOverlay, setVoiceOverlay]       = useState(false);
  const [voiceReady, setVoiceReady]           = useState(false); // panel open, not recording yet
  const [voiceError, setVoiceError]           = useState('');
  const voiceMediaRef  = useRef<MediaRecorder | null>(null);
  const voiceChunksRef = useRef<Blob[]>([]);
  const voiceStartRef  = useRef<number>(0);
  const voiceAutoStop  = useRef<any>(null);

  // ── Commercial Rep dashboard state ─────────────────────────
  const isCommercialRep = user?.role === 'commercial_rep';
  interface CommRepDash {
    monthlySales: number; monthlyReturns: number; netSales: number;
    myAreas: { id: number; name: string }[];
    sciReps: { id: number; name: string; company: string; phone: string; areas: string[] }[];
    salesByCompany: { name: string; total: number }[];
  }
  const [commDash, setCommDash]               = useState<CommRepDash | null>(null);
  const [commDashLoading, setCommDashLoading] = useState(false);
  const [commDashError, setCommDashError]     = useState<string | null>(null);
  const [showSciRepsPanel, setShowSciRepsPanel] = useState(false);
  const [showMyAreasPanel, setShowMyAreasPanel] = useState(false);
  const [showSalesBreakdown, setShowSalesBreakdown] = useState<'sales' | 'returns' | 'net' | null>(null);
  const now0 = new Date();
  const [commDashMonth, setCommDashMonth] = useState<{ month: number; year: number } | null>(() => ({
    month: now0.getMonth() + 1, year: now0.getFullYear(),
  }));

  const loadDailyCalls = (dateFrom: string, dateTo: string, repId: number | '') => {
    setCallsLoading(true);
    const params = new URLSearchParams({ dateFrom, dateTo });
    if (repId) params.set('repId', String(repId));
    fetch(`/api/doctor-visits/daily?${params}`, { headers: authH() })
      .then(r => r.json())
      .then(json => { if (json.success) setCallsData(json.data); })
      .catch(() => {})
      .finally(() => setCallsLoading(false));
  };

  // Pre-fetch available reps so manager rep-filter works even when today has no visits
  useEffect(() => {
    if (!isManagerOrAdmin) return;
    fetch(`/api/scientific-reps`, { headers: authH() })
      .then(r => r.json())
      .then(json => {
        const list: { id: number; name: string }[] = Array.isArray(json) ? json : (Array.isArray(json.data) ? json.data : []);
        setDashReps(list);
      }).catch(() => {});
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [token, isManagerOrAdmin]);

  // Load commercial rep dashboard data
  useEffect(() => {
    if (!isCommercialRep) return;
    setCommDashLoading(true);
    setCommDashError(null);
    const params = commDashMonth ? `?month=${commDashMonth.month}&year=${commDashMonth.year}` : '';
    fetch(`/api/commercial/rep-dashboard${params}`, { headers: authH() })
      .then(r => { if (!r.ok) throw new Error(`خطأ ${r.status}`); return r.json(); })
      .then(data => setCommDash(data))
      .catch(e => setCommDashError(e.message))
      .finally(() => setCommDashLoading(false));
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isCommercialRep, token, commDashMonth]);

  const toggleDashLike = async (visitId: number) => {
    if (likingVisit === visitId) return;
    setLikingVisit(visitId);
    try {
      const res = await fetch(`/api/monthly-plans/visits/${visitId}/like`, { method: 'POST', headers: { ...authH(), 'Content-Type': 'application/json' } });
      if (res.ok) {
        const { likes } = await res.json();
        setCallsData(prev => prev ? { ...prev, visits: prev.visits.map(v => v.id === visitId ? { ...v, likes } : v) } : prev);
      }
    } finally { setLikingVisit(null); }
  };

  const togglePharmLike = async (visitId: number) => {
    const key = -visitId;
    if (likingVisit === key) return;
    setLikingVisit(key);
    try {
      const res = await fetch(`/api/pharmacy-visits/${visitId}/like`, { method: 'POST', headers: { ...authH(), 'Content-Type': 'application/json' } });
      if (res.ok) {
        const { likes } = await res.json();
        setCallsData(prev => prev ? { ...prev, visits: prev.visits.map(v => (v as any)._visitType === 'pharmacy' && v.id === visitId ? { ...v, likes } : v) } : prev);
      }
    } finally { setLikingVisit(null); }
  };

  useEffect(() => { loadDailyCalls(todayStr, todayStr, ''); }, []); // eslint-disable-line react-hooks/exhaustive-deps

  // Close visit-info popup and notes popup on outside click
  useEffect(() => {
    const handler = () => {
      setVisitInfoPopup(null);
      setShowItemNotesId(null);
    };
    document.addEventListener('click', handler);
    return () => document.removeEventListener('click', handler);
  }, []);

  // AI assistant page-action listener
  // Use refs so handler always calls the LATEST version of async functions
  // (avoids stale-closure bug where activePlan is null from first render)
  useEffect(() => { fillCallLogRef.current = fillCallLogFromVoiceData; });
  useEffect(() => { fillPharmacyRef.current = fillPharmacyFromVoiceData; });
  useEffect(() => { openCallLogNoResetRef.current = openCallLog_noReset; });

  useEffect(() => {
    const handler = (e: Event) => {
      const { action, param } = (e as CustomEvent).detail || {};
      switch (action) {
        case 'open-call-log':   setShowCallLog(true); break;
        case 'open-voice-call': setShowCallLog(true); setVoiceOverlay(true); setVoiceReady(true); break;
        case 'open-map':        setShowMap(true); break;
        case 'fill-visit-form': {
          const visitData = typeof param === 'object' && param ? param : {};
          fillCallLogRef.current(visitData).then(() => openCallLogNoResetRef.current());
          break;
        }
        case 'fill-pharmacy-visit': {
          const pharmData = typeof param === 'object' && param ? param : {};
          fillPharmacyRef.current(pharmData);
          openCallLogNoResetRef.current();
          break;
        }
      }
    };
    window.addEventListener('ai-page-action', handler);
    const pending = (window as any).__aiPendingAction;
    if (pending) { (window as any).__aiPendingAction = null; handler(new CustomEvent('ai-page-action', { detail: pending })); }
    return () => window.removeEventListener('ai-page-action', handler);
  }, []);

  // Mobile hardware back button: close any open modal instead of navigating away
  useEffect(() => {
    const handleBackNav = (e: Event) => {
      const ce = e as CustomEvent;
      const layers: Array<[boolean | unknown, () => void]> = [
        [voiceOverlay || voiceReady,        () => { setVoiceReady(false); setVoiceOverlay(false); }],
        [trackingMapRepId !== null,          () => setTrackingMapRepId(null)],
        [showMap,                            () => setShowMap(false)],
        [showCallLog,                        () => setShowCallLog(false)],
        [visitInfoPopup !== null,            () => setVisitInfoPopup(null)],
        [showLikersId !== null,              () => setShowLikersId(null)],
        [showItemNotesId !== null,           () => setShowItemNotesId(null)],
        [showItemsPopup,                     () => setShowItemsPopup(false)],
        [showCallStats,                      () => setShowCallStats(false)],
        [showSciRepsPanel,                   () => setShowSciRepsPanel(false)],
        [showMyAreasPanel,                   () => setShowMyAreasPanel(false)],
        [showSalesBreakdown !== null,        () => setShowSalesBreakdown(null)],
      ];
      for (const [cond, close] of layers) {
        if (cond) { ce.preventDefault(); close(); return; }
      }
    };
    window.addEventListener('before-navigate-back', handleBackNav);
    return () => window.removeEventListener('before-navigate-back', handleBackNav);
  }, [voiceOverlay, voiceReady, trackingMapRepId, showMap, showCallLog, visitInfoPopup,
      showLikersId, showItemNotesId, showItemsPopup, showCallStats,
      showSciRepsPanel, showMyAreasPanel, showSalesBreakdown]);

  // Load active plan (used by Quick Call Log for doctor matching)
  useEffect(() => {
    if (!canHavePlan) return;
    fetch(`/api/monthly-plans`, { headers: authH() })
      .then(r => r.json())
      .then(plans => {
        if (!Array.isArray(plans) || plans.length === 0) return;
        const now = new Date();
        const plan = plans.find((p: any) => p.month === now.getMonth() + 1 && p.year === now.getFullYear()) || plans[0];
        setActivePlan(plan || null);
      })
      .catch(() => {});
  }, [canHavePlan]); // eslint-disable-line react-hooks/exhaustive-deps

  const handleCallsDateFromChange = (d: string) => {
    setCallsDateFrom(d);
    // if from > to, snap to to = from
    const to = d > callsDateTo ? d : callsDateTo;
    setCallsDateTo(to);
    loadDailyCalls(d, to, callsRepId);
  };

  const handleCallsDateToChange = (d: string) => {
    setCallsDateTo(d);
    // if to < from, snap from = to
    const from = d < callsDateFrom ? d : callsDateFrom;
    setCallsDateFrom(from);
    loadDailyCalls(from, d, callsRepId);
  };

  const handleCallsRepChange = (rid: number | '') => {
    setCallsRepId(rid);
    loadDailyCalls(callsDateFrom, callsDateTo, rid);
  };

  // مندوبو المحافظات بلا خيار «كل المندوبين»: مندوب واحد دائماً، الأول ما لم يُختر غيره
  useEffect(() => {
    if (!isManagerOrAdmin || !onlyProvince || dashReps.length === 0) return;
    if (!dashReps.some(r => r.id === callsRepId)) handleCallsRepChange(dashReps[0].id);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isManagerOrAdmin, onlyProvince, dashReps, callsRepId]);

  // Feedback words that must NOT be treated as item/drug names
  const FEEDBACK_AR_WORDS = new Set(['مهتم','مهتمه','غير مهتم','مو مهتم','يكتب','كاتب','نزل','معلق','غير متوفر','مو موجود','بانتظار الفيدباك','انتظار','يوجد كومبتتر','متابعة','متابعه','تذكير']);

  // Non-blocking beep — fire and forget, never throws
  const safeBeep = (freq: number, dur = 0.18) => {
    try {
      const ctx = new (window.AudioContext || (window as any).webkitAudioContext)();
      const osc = ctx.createOscillator(); const g = ctx.createGain();
      osc.connect(g); g.connect(ctx.destination);
      osc.frequency.value = freq; g.gain.setValueAtTime(0.35, ctx.currentTime);
      g.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + dur);
      osc.start(ctx.currentTime); osc.stop(ctx.currentTime + dur);
      setTimeout(() => { try { ctx.close(); } catch {} }, (dur + 0.1) * 1000);
    } catch {}
  };

  // ── Voice handlers ─────────────────────────────────────────
  // Step 1: open reminder panel (no recording yet)
  const openVoicePanel = () => {
    setVoiceError(''); setVoiceReady(true); setVoiceOverlay(true);
  };
  // Step 2: start actual mic recording
  const startRecordingNow = async () => {
    setVoiceReady(false);
    // beeps are non-blocking — don't await
    safeBeep(660); setTimeout(() => safeBeep(880), 130);
    setVoiceError('');
    // navigator.mediaDevices is undefined over plain HTTP on mobile browsers
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      setVoiceError('الميكروفون غير متاح — يجب فتح التطبيق عبر HTTPS أو من localhost');
      setVoiceReady(false); return;
    }
    let stream: MediaStream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    } catch (err: any) {
      const msg = (err?.name === 'NotAllowedError' || err?.name === 'PermissionDeniedError')
        ? 'لم يُسمح بالوصول للميكروفون — تحقق من الإذن في إعدادات الهاتف'
        : `خطأ في الميكروفون: ${err?.message ?? err}`;
      setVoiceError(msg); setVoiceReady(false); return;
    }
    voiceChunksRef.current = [];
    // Detect best supported MIME safely — iOS only supports audio/mp4
    let mime = '';
    const candidateMimes = ['audio/webm;codecs=opus','audio/webm','audio/ogg;codecs=opus','audio/mp4;codecs=mp4a.40.2','audio/mp4'];
    try { mime = candidateMimes.find(t => MediaRecorder.isTypeSupported(t)) ?? ''; } catch {}
    let rec: MediaRecorder;
    try {
      rec = mime ? new MediaRecorder(stream, { mimeType: mime }) : new MediaRecorder(stream);
    } catch {
      try { rec = new MediaRecorder(stream); } catch (e2: any) {
        stream.getTracks().forEach(t => t.stop());
        setVoiceError(`لا يدعم هذا الجهاز التسجيل: ${e2?.message ?? ''}`); return;
      }
    }
    voiceMediaRef.current = rec;
    rec.ondataavailable = e => { if (e.data && e.data.size > 0) voiceChunksRef.current.push(e.data); };
    rec.onerror = (e: any) => {
      setVoiceError(`خطأ في التسجيل: ${e?.error?.message ?? 'unknown'}`);
      setVoiceListening(false); setVoiceOverlay(false);
      stream.getTracks().forEach(t => t.stop());
    };
    rec.onstop = async () => {
      stream.getTracks().forEach(t => t.stop());
      safeBeep(880); setTimeout(() => safeBeep(550), 130);
      setVoiceListening(false);
      const finalMime = rec.mimeType || mime || 'audio/webm';
      const blob = new Blob(voiceChunksRef.current, { type: finalMime });
      const dur = (Date.now() - voiceStartRef.current) / 1000;
      if (blob.size < 300 || dur < 1.5) { setVoiceOverlay(false); setVoiceError('التسجيل قصير جداً — حاول مجدداً'); return; }
      setVoiceParsing(true);
      try {
        const ext = finalMime.split('/')[1]?.split(';')[0]?.replace('mpeg','mp3') ?? 'webm';
        const fd = new FormData();
        fd.append('audio', blob, `voice.${ext}`);

        // ── Pharmacy voice path ─────────────────────────────
        if (callType === 'pharmacy') {
          const r = await fetch('/api/pharmacy-visits/voice-record', {
            method: 'POST', headers: { Authorization: `Bearer ${token}` }, body: fd
          });
          if (!r.ok) { const errBody = await r.json().catch(() => ({})); throw new Error(errBody.error || `HTTP ${r.status}`); }
          const data = await r.json();
          if (data.pharmacyName) setClPharmacyName(data.pharmacyName);
          if (data.areaId)       { setClPharmacyAreaId(String(data.areaId)); setClPharmacyAreaName(data.areaName || ''); }
          else if (data.areaName){ setClPharmacyAreaName(data.areaName); }
          if (Array.isArray(data.items) && data.items.length > 0) {
            const parsed = data.items.map((it: any, idx: number) => ({
              tempId:   clPharmacyItemCounter.current + idx,
              itemId:   it.itemId ? String(it.itemId) : '',
              itemName: it.itemName || '',
              notes:    it.notes   || '',
              showSugg: false,
              sugg:     [],
            }));
            clPharmacyItemCounter.current += parsed.length;
            setClPharmacyItems(parsed.length > 0 ? parsed : [{ tempId: clPharmacyItemCounter.current++, itemId: '', itemName: '', notes: '', showSugg: false, sugg: [] }]);
          }
          setVoiceOverlay(false);
          openCallLog_noReset();
          return;
        }

        // ── Doctor voice path ───────────────────────────────
        const voiceUrl = activePlan
          ? `/api/monthly-plans/${activePlan.id}/voice-record`
          : '/api/doctor-visits/voice-record';
        const r = await fetch(voiceUrl, {
          method: 'POST', headers: { Authorization: `Bearer ${token}` }, body: fd
        });
        if (!r.ok) { const errBody = await r.json().catch(() => ({})); throw new Error(errBody.error || `HTTP ${r.status}`); }
        const data = await r.json();
        const visits: any[] = data.visits ?? [];
        if (visits.length === 0) { setVoiceError('لم يتم التعرف على اسم الطبيب — ابدأ بذكر اسم الطبيب بوضوح ثم حاول مجدداً'); return; }
        const v = visits[0];

        await fillCallLogFromVoiceData(v);
        setVoiceOverlay(false);
        openCallLog_noReset();
      } catch (e: any) { setVoiceError('خطأ في التحليل: ' + (e.message ?? '')); }
      finally { setVoiceParsing(false); }
    };
    try {
      rec.start(500); // 500ms timeslice — safer on iOS than 250ms
    } catch (startErr: any) {
      stream.getTracks().forEach(t => t.stop());
      setVoiceError(`فشل بدء التسجيل: ${startErr?.message ?? startErr}`); return;
    }
    voiceStartRef.current = Date.now(); setVoiceListening(true);
    voiceAutoStop.current = setTimeout(() => {
      try { if (voiceMediaRef.current?.state === 'recording') voiceMediaRef.current.stop(); } catch {}
    }, 60000);
  };
  const stopVoice = () => {
    if (voiceReady) { setVoiceReady(false); setVoiceOverlay(false); return; }
    clearTimeout(voiceAutoStop.current);
    try {
      if (voiceMediaRef.current?.state === 'recording') voiceMediaRef.current.stop();
      else { setVoiceOverlay(false); setVoiceListening(false); }
    } catch { setVoiceOverlay(false); setVoiceListening(false); }
  };

  // ── Shared GPS helper ──────────────────────────────────────
  // Uses watchPosition to keep improving accuracy until ≤15m or the hard-stop timeout.
  // Falls back to low-accuracy on permission-only browsers.
  const stopGpsWatch = () => {
    if (clGpsWatchRef.current !== null) {
      navigator.geolocation.clearWatch(clGpsWatchRef.current);
      clGpsWatchRef.current = null;
    }
    setClGpsRefining(false);
  };

  const startGpsCapture = () => {
    // GPS requires a Secure Context (HTTPS or localhost).
    // On plain HTTP (local network IP) mobile browsers block it entirely.
    const isSecure = window.isSecureContext ||
      location.hostname === 'localhost' ||
      location.hostname === '127.0.0.1';
    if (!isSecure) { setClGpsStatus('denied'); return; }
    if (!navigator.geolocation) { setClGpsStatus('denied'); return; }
    stopGpsWatch();
    setClLat(null); setClLng(null); setClAccuracy(null); setClGpsStatus('getting');
    setClGpsRefining(true);
    clGpsBestAccRef.current = Infinity;

    const GOOD_ACCURACY = 15; // metres — keep refining until accuracy reaches this, then stop

    const applyPosition = (pos: GeolocationPosition) => {
      const acc = pos.coords.accuracy;
      // Only update if this reading is better than the current best
      if (acc < clGpsBestAccRef.current) {
        clGpsBestAccRef.current = acc;
        setClLat(pos.coords.latitude);
        setClLng(pos.coords.longitude);
        setClAccuracy(Math.round(acc));
        setClGpsStatus('got');
        // GPS acquired — clear any location warnings
        setClGpsWarning(false);
        setWaitingForSettings(false);
      }
      // Stop watching once accuracy is good enough
      if (acc <= GOOD_ACCURACY) { stopGpsWatch(); }
    };

    // Step 1: get an immediate network/WiFi-based position (fast, ~100–500 m accuracy)
    // This makes the dot turn green quickly even before real GPS locks in
    navigator.geolocation.getCurrentPosition(
      applyPosition,
      () => {}, // ignore quick-fail — high-accuracy watch below will handle it
      { enableHighAccuracy: false, timeout: 6000, maximumAge: 60000 }
    );

    // Step 2: watch for accurate GPS — do NOT stop on TIMEOUT/UNAVAILABLE errors;
    // watchPosition will keep retrying automatically on those.
    const handleWatchError = (err: GeolocationPositionError) => {
      if (err.code === 1 /* PERMISSION_DENIED */) {
        stopGpsWatch();
        if (clGpsBestAccRef.current === Infinity) setClGpsStatus('denied');
      }
      // err.code 2 (POSITION_UNAVAILABLE) or 3 (TIMEOUT): do nothing —
      // watchPosition keeps trying on its own; we already have a network fix from step 1.
    };

    clGpsWatchRef.current = navigator.geolocation.watchPosition(
      applyPosition,
      handleWatchError,
      { enableHighAccuracy: true, timeout: 60000, maximumAge: 0 }
    );

    // Hard stop after 90 s — keep whatever best reading we got
    setTimeout(() => {
      if (clGpsWatchRef.current !== null) {
        stopGpsWatch();
        // If still no reading at all (step 1 also failed), try one last low-accuracy call
        if (clGpsBestAccRef.current === Infinity) {
          navigator.geolocation.getCurrentPosition(
            applyPosition,
            () => setClGpsStatus('denied'),
            { enableHighAccuracy: false, timeout: 8000, maximumAge: 120000 }
          );
        }
      }
    }, 90000);
  };

  // Open device location settings
  // NOTE: intent:// and chrome:// URLs are blocked by Chrome from web pages (security policy).
  // The only working approach is: re-trigger geolocation prompt + show manual instructions.
  const openLocationSettings = () => {
    setWaitingForSettings(true);
    startGpsCapture();
  };

  // Detect if running on plain HTTP (local IP) — GPS not available
  const isInsecureHttp = !window.isSecureContext &&
    location.hostname !== 'localhost' && location.hostname !== '127.0.0.1';

  // Retry GPS
  const retryGps = () => {
    if (clGpsStatus === 'denied') {
      setWaitingForSettings(true);
    } else {
      setClGpsWarning(false);
    }
    startGpsCapture();
  };

  // open call log without resetting already-filled fields (used after voice parse)
  const openCallLog_noReset = () => {
    const tick = () => setClNow(new Date().toLocaleTimeString('ar-IQ-u-nu-latn', { hour: '2-digit', minute: '2-digit', second: '2-digit' }));
    tick(); clTimerRef.current = setInterval(tick, 1000);
    startGpsCapture();
    setShowCallLog(true);
    // Load areas + items for autocomplete (same as openCallLog) — always fresh,
    // not gated on current state, so company/catalog changes show up on every open.
    fetch('/api/areas', { headers: authH() })
      .then(r => r.json())
      .then(json => setClAreas(Array.isArray(json.data) ? json.data : []))
      .catch(() => {});
    fetch('/api/items', { headers: authH() })
      .then(r => r.json())
      .then(json => setClAllItems(Array.isArray(json.data) ? json.data : []))
      .catch(() => {});
  };
  const openCallLog = () => {
    setVoiceError('');
    setCallType('doctor');
    setClDoctor(''); setClSelectedEntry(null); setClNotInPlan(false);
    setClAddToPlan(false); setClOtherDocId(null); setClOtherDoc(null);
    setClManualMode(false); setClManualSpecialty(''); setClManualPharmacy(''); setClManualAreaId(''); setClManualAreaName(''); setClMissingFields([]);
    setClEditDocOpen(false); setClEditDocSpecialty(''); setClEditDocPharmacy(''); setClEditDocAreaId(''); setClEditDocAreaName(''); setClEditDocError('');
    setClManualSpecialtySugg([]); setClManualSpecialtyShow(false);
    setClManualPharmacySugg([]); setClManualPharmacyShow(false);
    setClManualAreaSugg([]); setClManualAreaShow(false);
    setClItemId(''); setClItemName(''); setClItemSugg([]); setClItemShowSugg(false);
    setClFeedback(['pending']); setClDualFeedback(false); setClNotes('');
    setClPharmacyName(''); setClPharmacyAreaId(''); setClPharmacyAreaName('');
    setClPharmacyAreaSugg([]); setClPharmacyAreaShowSugg(false);
    setClPharmacyNameSugg([]); setClPharmacyNameShowSugg(false); setClPharmacyIsNew(false);
    setClPharmacyItems([{ tempId: 1, itemId: '', itemName: '', notes: '', showSugg: false, sugg: [] }]);
    clPharmacyItemCounter.current = 2;
    setClError(''); setClSaving(false); setClShowSugg(false); setClGpsWarning(false);
    // Live clock
    const tick = () => setClNow(new Date().toLocaleTimeString('ar-IQ-u-nu-latn', { hour: '2-digit', minute: '2-digit', second: '2-digit' }));
    tick();
    clTimerRef.current = setInterval(tick, 1000);
    // GPS
    startGpsCapture();
    setShowCallLog(true);
    // Load areas + items for autocomplete — always fresh, not gated on current
    // state, so company/catalog changes show up on every open (not just the first).
    fetch('/api/areas', { headers: authH() })
      .then(r => r.json())
      .then(json => setClAreas(Array.isArray(json.data) ? json.data : []))
      .catch(() => {});
    fetch('/api/items', { headers: authH() })
      .then(r => r.json())
      .then(json => setClAllItems(Array.isArray(json.data) ? json.data : []))
      .catch(() => {});
  };

  const handleClDoctorChange = (val: string) => {
    setClDoctor(val);
    setClSelectedEntry(null);
    setClNotInPlan(false);
    setClAddToPlan(false);
    setClOtherDocId(null);
    setClOtherDoc(null);
    setClManualMode(false);
    setClDidYouMean(null);
    if (!val.trim()) { setClSuggestions([]); setClShowSugg(false); return; }

    // Build set of plan doctor IDs + their entry refs (for in-plan marking)
    const planEntries: any[] = activePlan?.entries ?? [];
    const planDocIds = new Set<number>(planEntries.map((e: any) => e.doctor.id));
    const planById   = new Map<number, any>(planEntries.map((e: any) => [e.doctor.id, e]));

    // Show plan matches immediately (local filter for instant feedback)
    // Uses Arabic normalization so أحمد matches احمد, ة matches ه, etc.
    const normVal = normArabic(val);
    const planMatches = planEntries
      .filter((e: any) => normArabic(e.doctor.name).includes(normVal))
      .map((e: any) => ({ ...e, _inPlan: true }));
    setClSuggestions(planMatches);
    setClShowSugg(planMatches.length > 0);

    // Search all company doctors via API (fixed for field reps: uses manager's userId)
    // Skip API call in plan_only mode (local plan matches are sufficient)
    if (val.trim().length >= 2 && getDoctorFilterPlanMode() !== 'plan_only') {
      fetch(`/api/doctors?q=${encodeURIComponent(val)}`, { headers: authH() })
        .then(r => r.json())
        .then(docs => {
          if (!Array.isArray(docs)) return;
          const alreadyShownIds = new Set(planMatches.map((e: any) => e.doctor.id));
          const apiResults = docs
            .filter((d: any) => !alreadyShownIds.has(d.id))
            .slice(0, 8)
            .map((d: any) => {
              if (planDocIds.has(d.id)) {
                // Doctor is in plan — use the plan entry to get entry id
                const entry = planById.get(d.id);
                return entry ? { ...entry, _inPlan: true } : { doctor: d, id: null, _inPlan: true };
              }
              return { doctor: d, id: null, _inPlan: false };
            });
          setClSuggestions(prev => {
            // Merge: keep local plan matches + add new API results (deduplicated)
            const seenIds = new Set<number>();
            const all: any[] = [];
            // First add all previous items (local plan matches)
            for (const x of prev) {
              if (!seenIds.has(x.doctor.id)) { seenIds.add(x.doctor.id); all.push(x); }
            }
            // Then add API results
            for (const x of apiResults) {
              if (!seenIds.has(x.doctor.id)) { seenIds.add(x.doctor.id); all.push(x); }
            }
            // Always: in-plan first, out-of-plan last
            all.sort((a: any, b: any) => (a._inPlan === b._inPlan ? 0 : a._inPlan ? -1 : 1));
            return all;
          });
          setClShowSugg(true);
        })
        .catch(() => {});
    }
  };

  const selectClEntry = (entry: any) => {
    setClDoctor(entry.doctor.name);
    setClSuggestions([]);
    setClShowSugg(false);
    setClDidYouMean(null);
    setClManualMode(false);

    if (entry._inPlan) {
      // ── In-plan doctor ──
      // If entry.id is null (came from API result matched to plan by doctorId),
      // find the real plan entry from activePlan to get the correct entryId.
      let resolvedEntry = entry;
      if (!entry.id && entry.doctor?.id && activePlan) {
        const found = (activePlan.entries ?? []).find((e: any) => e.doctor.id === entry.doctor.id);
        if (found) resolvedEntry = { ...found, _inPlan: true };
      }
      setClSelectedEntry(resolvedEntry);
      setClNotInPlan(false);
      setClAddToPlan(false);
      setClOtherDocId(null);
      setClOtherDoc(null);
      // Compute missing fields for in-plan doctor
      const missing: string[] = [];
      if (!entry.doctor.specialty) missing.push('specialty');
      if (!entry.doctor.pharmacyName) missing.push('pharmacy');
      if (!entry.doctor.area?.name) missing.push('area');
      setClMissingFields(missing);
      // Prefill any missing fields from existing data
      setClManualSpecialty(entry.doctor.specialty || '');
      setClManualPharmacy(entry.doctor.pharmacyName || '');
      setClManualAreaId(entry.doctor.areaId ? String(entry.doctor.areaId) : '');
      setClManualAreaName(entry.doctor.area?.name || '');
      // Auto-select first target item if assigned
      const items = entry.targetItems ?? [];
      if (items.length > 0) {
        setClItemId(String(items[0].item.id));
        setClItemName(items[0].item.name);
      }
    } else {
      // ── Catalog (out-of-plan) doctor ──
      setClSelectedEntry(null);
      setClNotInPlan(true);
      setClAddToPlan(true);
      setClOtherDocId(entry.doctor.id);
      setClOtherDoc(entry.doctor);
      // Always show all 3 fields for confirmation/editing (even if they exist)
      setClMissingFields(['specialty', 'pharmacy', 'area']);
      setClManualSpecialty(entry.doctor.specialty || '');
      setClManualPharmacy(entry.doctor.pharmacyName || '');
      setClManualAreaId(entry.doctor.areaId ? String(entry.doctor.areaId) : '');
      setClManualAreaName(entry.doctor.area?.name || '');
    }
  };

  // ─── Shared: fill call log from voice/AI data ─────────────────
  const TITLE_RE_SHARED = /^(دكتور|دكتوره|د\.|استاذ|استاذه|أستاذ|أستاذه|صيدلاني|صيدلانيه|مهندس|مهندسه|حاج|حاجه)\s+/g;
  const cleanN_shared = (s: string) => normArabic(s.replace(TITLE_RE_SHARED, ''));
  const stripAl_shared = (t: string) => t.startsWith('ال') && t.length > 4 ? t.slice(2) : t;
  // Levenshtein edit-distance ratio (0–1, higher = more similar)
  const charSim_shared = (a: string, b: string): number => {
    if (a === b) return 1;
    const la = a.length, lb = b.length;
    if (!la || !lb) return 0;
    let prev = Array.from({ length: lb + 1 }, (_, j) => j);
    for (let i = 1; i <= la; i++) {
      const curr = [i];
      for (let j = 1; j <= lb; j++)
        curr[j] = a[i - 1] === b[j - 1] ? prev[j - 1] : 1 + Math.min(prev[j], curr[j - 1], prev[j - 1]);
      prev = curr;
    }
    return 1 - prev[lb] / Math.max(la, lb);
  };
  // Token match: includes OR character similarity ≥ 70%
  const tokMatch_shared = (a: string, b: string): boolean =>
    a.includes(b) || b.includes(a) || (Math.min(a.length, b.length) >= 2 && charSim_shared(a, b) >= 0.70);
  const tokenOverlap_shared = (a: string, b: string): number => {
    const ta = cleanN_shared(a).split(' ').filter(t => t.length >= 2).map(stripAl_shared);
    const tb = cleanN_shared(b).split(' ').filter(t => t.length >= 2).map(stripAl_shared);
    if (ta.length === 0 || tb.length === 0) return 0;
    // Family name rule: the SHORTER name's last token must be found in the other
    const shorter = ta.length <= tb.length ? ta : tb;
    const longer  = ta.length <= tb.length ? tb : ta;
    if (shorter.length >= 2) {
      const fam = shorter[shorter.length - 1];
      if (!longer.some(t => tokMatch_shared(fam, t))) return 0;
    }
    // Count how many tokens of the shorter name match the longer name
    const matched = shorter.filter(tv => longer.some(tc => tokMatch_shared(tv, tc))).length;
    const shortCoverage = matched / shorter.length;
    const longCoverage  = matched / longer.length;
    return shortCoverage * 0.7 + longCoverage * 0.3;
  };

  const fillCallLogFromVoiceData = async (v: { doctorName?: string; itemName?: string; itemId?: number; feedback?: string; notes?: string; specialty?: string; pharmacyName?: string; areaName?: string; entryId?: number }) => {
    // ── Reset all fields before filling new voice data ──
    setCallType('doctor');
    setClDoctor(''); setClSelectedEntry(null); setClNotInPlan(false);
    setClAddToPlan(false); setClOtherDocId(null); setClOtherDoc(null);
    setClManualMode(false); setClManualSpecialty(''); setClManualPharmacy(''); setClManualAreaId(''); setClManualAreaName(''); setClMissingFields([]);
    setClItemId(''); setClItemName(''); setClItemSugg([]); setClItemShowSugg(false);
    setClFeedback(['pending']); setClDualFeedback(false); setClNotes('');
    setClError(''); setClShowSugg(false); setClSuggestions([]); setClDidYouMean(null);

    const transcribedName = v.doctorName || '';
    const voiceTokenCount = cleanN_shared(transcribedName).split(' ').filter(t => t.length >= 2).map(stripAl_shared).length;
    const autoSelectThreshold = voiceTokenCount >= 2 ? 0.80 : 0.85;
    const voicePlanMode = getDoctorFilterPlanMode();
    let matchedFromPlan = false;

    // Step A0: if entryId provided, use it directly
    if (v.entryId && activePlan) {
      const geminiEntry = (activePlan.entries ?? []).find((e: any) => e.id === v.entryId);
      if (geminiEntry) { selectClEntry({ ...geminiEntry, _inPlan: true }); matchedFromPlan = true; }
    }

    // Step A: ALWAYS fuzzy match against active plan entries first (regardless of planMode)
    if (!matchedFromPlan && activePlan && transcribedName) {
      const planEntries: any[] = activePlan.entries ?? [];
      let exactEntry: any = null, partialEntry: any = null, partialScore = 0;
      for (const e of planEntries) {
        const score = tokenOverlap_shared(transcribedName, e.doctor.name);
        if (score >= autoSelectThreshold) { exactEntry = e; break; }
        if (score >= 0.6 && score > partialScore) { partialScore = score; partialEntry = e; }
      }
      if (exactEntry) { selectClEntry({ ...exactEntry, _inPlan: true }); matchedFromPlan = true; }
      else if (partialEntry) {
        setClDoctor(transcribedName); setClSuggestions([]); setClSelectedEntry(null);
        setClNotInPlan(false); setClManualMode(false);
        setClDidYouMean({ candidate: { ...partialEntry, _inPlan: true }, _inPlan: true });
        matchedFromPlan = true;
      }
    }

    // Step B: search catalog (and cross-reference with plan)
    if (!matchedFromPlan && transcribedName && voicePlanMode !== 'plan_only') {
      try {
        const normalizedTokens = cleanN_shared(transcribedName).split(' ').filter(t => t.length >= 2).map(stripAl_shared);
        const origTokens = transcribedName.trim().split(/\s+/).filter(t => t.length >= 2)
          .map(t => t.startsWith('ال') && t.length > 4 ? t.slice(2) : t);
        const normFirst = normalizedTokens[0] ?? '', normLast = normalizedTokens.length > 1 ? normalizedTokens[normalizedTokens.length - 1] : '';
        const origFirst = origTokens[0] ?? '', origLast = origTokens.length > 1 ? origTokens[origTokens.length - 1] : '';
        const mkUrl = (q: string) => `/api/doctors?q=${encodeURIComponent(q)}`;
        const headers = { Authorization: `Bearer ${token}` };
        const querySet = [...new Set([normFirst, normLast, origFirst, origLast].filter(q => q.length >= 2))];
        const results = await Promise.all(querySet.map(q => fetch(mkUrl(q), { headers }).then(r => r.json()).catch(() => [])));
        const seen = new Set<number>(); const docs: any[] = [];
        for (const list of results) { if (!Array.isArray(list)) continue; for (const d of list) { if (!seen.has(d.id)) { seen.add(d.id); docs.push(d); } } }
        let exactDoc: any = null, partialDoc: any = null, partialScore = 0;
        for (const d of docs) {
          const score = tokenOverlap_shared(transcribedName, d.name);
          if (score >= autoSelectThreshold) { exactDoc = d; break; }
          if (score >= 0.6 && score > partialScore) { partialScore = score; partialDoc = d; }
        }
        // If found in catalog, check if doctor is also in plan → prefer plan entry
        const bestDoc = exactDoc || partialDoc;
        const isExact = !!exactDoc;
        if (bestDoc && activePlan) {
          const planMatch = (activePlan.entries ?? []).find((e: any) => e.doctor.id === bestDoc.id);
          if (planMatch) {
            if (isExact) { selectClEntry({ ...planMatch, _inPlan: true }); matchedFromPlan = true; }
            else {
              setClDoctor(transcribedName); setClSuggestions([]); setClSelectedEntry(null);
              setClNotInPlan(false); setClManualMode(false);
              setClDidYouMean({ candidate: { ...planMatch, _inPlan: true }, _inPlan: true });
              matchedFromPlan = true;
            }
          }
        }
        if (!matchedFromPlan && exactDoc) { selectClEntry({ doctor: exactDoc, id: null, targetItems: [], _inPlan: false }); matchedFromPlan = true; }
        else if (!matchedFromPlan && partialDoc) {
          setClDoctor(transcribedName); setClSuggestions([]); setClSelectedEntry(null);
          setClNotInPlan(false); setClManualMode(false);
          setClDidYouMean({ candidate: { doctor: partialDoc, id: null, targetItems: [], _inPlan: false }, _inPlan: false });
          matchedFromPlan = true;
        }
      } catch { /* network error — fall through to manual */ }
    }

    // Step C: no match → manual entry
    if (!matchedFromPlan) {
      setClDoctor(transcribedName); setClSuggestions([]); setClSelectedEntry(null);
      setClOtherDocId(null); setClOtherDoc(null); setClAddToPlan(false);
      setClNotInPlan(true); setClManualMode(true);
      setClManualSpecialty(v.specialty || ''); setClManualPharmacy(v.pharmacyName || '');
      setClManualAreaId(''); setClManualAreaName(v.areaName || '');
      setClMissingFields(['specialty', 'pharmacy', 'area']); setClDidYouMean(null);
    }

    // Fill shared fields (item, feedback, notes)
    if (v.itemName && !['مهتم','غير مهتم','مو مهتم','يكتب','كاتب','نزل','معلق','غير متوفر','مو موجود','بانتظار الفيدباك','انتظار','يوجد كومبتتر','متابعة','متابعه','تذكير'].includes(v.itemName.trim())) {
      if (v.itemId) setClItemId(String(v.itemId));
      setClItemName(v.itemName);
    }
    if (v.feedback) setClFeedback(v.feedback ? v.feedback.split(',').map((s:string) => s.trim()).filter(Boolean) : ['pending']);
    if (v.notes)    setClNotes(v.notes);
  };

  const fillPharmacyFromVoiceData = (v: { pharmacyName?: string; areaName?: string; areaId?: number; items?: { itemName?: string; itemId?: number; notes?: string }[]; notes?: string }) => {
    // ── Reset all fields before filling new pharmacy voice data ──
    setCallType('pharmacy');
    setClPharmacyName(''); setClPharmacyAreaId(''); setClPharmacyAreaName('');
    setClPharmacyAreaSugg([]); setClPharmacyAreaShowSugg(false);
    setClPharmacyNameSugg([]); setClPharmacyNameShowSugg(false); setClPharmacyIsNew(false);
    setClPharmacyItems([{ tempId: 1, itemId: '', itemName: '', notes: '', showSugg: false, sugg: [] }]);
    clPharmacyItemCounter.current = 2;
    setClNotes(''); setClError('');

    if (v.pharmacyName) setClPharmacyName(v.pharmacyName);
    if (v.areaId) { setClPharmacyAreaId(String(v.areaId)); setClPharmacyAreaName(v.areaName || ''); }
    else if (v.areaName) { setClPharmacyAreaName(v.areaName); }
    if (Array.isArray(v.items) && v.items.length > 0) {
      const parsed = v.items.map((it, idx) => ({
        tempId:   clPharmacyItemCounter.current + idx,
        itemId:   it.itemId ? String(it.itemId) : '',
        itemName: it.itemName || '',
        notes:    it.notes   || '',
        showSugg: false,
        sugg:     [] as any[],
      }));
      clPharmacyItemCounter.current += parsed.length;
      setClPharmacyItems(parsed);
    }
    if (v.notes) setClNotes(v.notes);
  };

  // ─── إرسال الموقع الدوري — بعد موافقة المندوب فقط ──────────────────────────────
  const captureLocation = () => {
    if (!trackingActiveRef.current) return;
    // Only capture if a call was made AND it was within the last 30 minutes
    if (lastCallTimeRef.current === null) return; // no call recorded yet — skip
    const elapsed = Date.now() - lastCallTimeRef.current;
    if (elapsed > 30 * 60 * 1000) { setLocSharing(false); return; } // more than 30 min since last call — skip
    navigator.geolocation.getCurrentPosition(
      pos => {
        fetch('/api/tracking/location', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', ...authH() },
          body: JSON.stringify({
            latitude:  pos.coords.latitude,
            longitude: pos.coords.longitude,
            accuracy:  pos.coords.accuracy,
            workDate:  callsDateFrom,
          }),
        }).catch(() => {}); // silent failure
      },
      () => {}, // silent failure — never show any error
      { enableHighAccuracy: true, timeout: 10000, maximumAge: 0 }
    );
  };

  const startTracking = () => {
    if (trackingActiveRef.current) return;
    trackingActiveRef.current = true;
    captureLocation(); // immediate first capture
    trackingIntervalRef.current = setInterval(captureLocation, 10 * 60 * 1000); // every 10 min
  };

  // eslint-disable-next-line react-hooks/exhaustive-deps
  function stopTracking() {
    trackingActiveRef.current = false;
    setLocSharing(false);
    if (trackingIntervalRef.current) {
      clearInterval(trackingIntervalRef.current);
      trackingIntervalRef.current = null;
    }
  }

  const decideLocation = async (granted: boolean) => {
    if (!granted) stopTracking(); // الإيقاف فوري حتى لو تعذّر الحفظ
    setLocBusy(true); setLocError('');
    try {
      const r = await fetch('/api/tracking/consent', {
        method: 'PUT', headers: { 'Content-Type': 'application/json', ...authH() }, body: JSON.stringify({ granted }),
      });
      if (!r.ok) throw new Error();
      setLocConsent(granted); setLocAsking(false);
      if (granted) startTracking();
    } catch { setLocError('تعذّر حفظ اختيارك. تأكد من الإنترنت وحاول مرة أخرى.'); }
    finally { setLocBusy(false); }
  };

  const detectNotInPlan = () => {
    if (!clDoctor.trim() || clSelectedEntry || clOtherDocId) return;
    if (!activePlan) {
      // No plan — if nothing was selected from suggestions, go manual
      if (!clOtherDocId) { setClNotInPlan(true); setClManualMode(true); setClShowSugg(false); }
      return;
    }
    const lv = normArabic(clDoctor);
    // Exact match OR substring match (in case name in plan has extra tokens)
    const match = (activePlan.entries ?? []).find((e: any) => {
      const en = normArabic(e.doctor.name);
      return en === lv || en.includes(lv) || lv.includes(en);
    });
    if (match) {
      // Silently select this plan entry without triggering out-of-plan UI
      selectClEntry({ ...match, _inPlan: true });
      return;
    }
    // Doctor not found anywhere — open extra fields automatically
    setClNotInPlan(true);
    setClShowSugg(false);
    setClManualMode(true);
  };

  const submitCallLog = async () => {
    // ── Pharmacy call path ─────────────────────────────────
    if (callType === 'pharmacy') {
      if (!clPharmacyName.trim()) { setClError('الرجاء إدخال اسم الصيدلية'); return; }
      const validItems = clPharmacyItems.filter(it => it.itemId || it.itemName.trim());
      if (clGpsStatus !== 'got') {
        setClGpsWarning(true);
        if (requiresGps() || !clGpsWarning) return;
      }
      setClGpsWarning(false);
      setClSaving(true); setClError('');
      try {
        const now       = new Date();
        const [vy, vm, vd] = callsDateFrom.split('-').map(Number);
        const visitDate = new Date(vy, vm - 1, vd, now.getHours(), now.getMinutes(), now.getSeconds()).toISOString();
        const res = await fetch('/api/pharmacy-visits', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', ...authH() },
          body: JSON.stringify({
            pharmacyName: clPharmacyName.trim(),
            areaId:       clPharmacyAreaId || undefined,
            areaName:     clPharmacyAreaName.trim() || undefined,
            items:        validItems.map(it => ({ itemId: it.itemId || null, itemName: it.itemName || null, notes: it.notes })),
            notes:        clNotes.trim() || undefined,
            isDoubleVisit,
            visitDate,
            ...(clLat != null ? { latitude: clLat, longitude: clLng } : {}),
          }),
        });
        if (!res.ok) { const e = await res.json().catch(() => ({})); throw new Error(e.error || 'فشل تسجيل زيارة الصيدلية'); }
        clearInterval(clTimerRef.current);
        setShowCallLog(false);
        setIsDoubleVisit(false);
        loadDailyCalls(callsDateFrom, callsDateTo, callsRepId);
        if (canHavePlan) { lastCallTimeRef.current = Date.now(); setLocSharing(trackingActiveRef.current); } // extend 30-min window
      } catch (err: any) {
        setClError(err.message || 'حدث خطأ أثناء الحفظ');
      } finally {
        setClSaving(false);
      }
      return;
    }
    // ── Doctor call path ───────────────────────────────────
    if (!activePlan) {
      // No plan — save visit directly (planEntryId = null)
      if (!clOtherDocId && !clManualMode && !clDoctor.trim()) {
        setClManualMode(true); return;
      }
      // Doctor typed but not selected from suggestions → force manual mode to collect required info
      if (!clManualMode && !clOtherDocId && clDoctor.trim()) {
        setClManualMode(true); setClNotInPlan(true); return;
      }
      if (clManualMode && !clDoctor.trim()) { setClError('الرجاء إدخال اسم الطبيب'); return; }
      if (clManualMode) {
        if (!clManualSpecialty.trim()) { setClError('الرجاء إدخال الاختصاص'); return; }
        if (!clManualPharmacy.trim())  { setClError('الرجاء إدخال اسم الصيدلية'); return; }
        if (!clManualAreaId && !clManualAreaName.trim()) { setClError('الرجاء إدخال المنطقة'); return; }
      }
      // Validate missing fields for existing catalog doctor
      if (clOtherDocId && clMissingFields.length > 0) {
        if (clMissingFields.includes('specialty') && !clManualSpecialty.trim()) { setClError('الرجاء إدخال اختصاص الطبيب'); return; }
        if (clMissingFields.includes('pharmacy') && !clManualPharmacy.trim()) { setClError('الرجاء إدخال صيدلية الطبيب'); return; }
        if (clMissingFields.includes('area') && !clManualAreaId && !clManualAreaName.trim()) { setClError('الرجاء إدخال منطقة الطبيب'); return; }
      }
      if (clGpsStatus !== 'got') {
        setClGpsWarning(true);
        if (requiresGps() || !clGpsWarning) return;
      }
      setClGpsWarning(false);
      setClSaving(true); setClError('');
      try {
        const now = new Date();
        const [vy2, vm2, vd2] = callsDateFrom.split('-').map(Number);
        const visitDate = new Date(vy2, vm2 - 1, vd2, now.getHours(), now.getMinutes(), now.getSeconds()).toISOString();
        let resolvedItemId = clItemId;
        if (!resolvedItemId && clItemName.trim()) {
          const lv = clItemName.trim().toLowerCase();
          const found = clAllItems.find((i: any) => i.name.toLowerCase().includes(lv) || lv.includes(i.name.toLowerCase()));
          if (found) resolvedItemId = String(found.id);
        }
        const visitRes = await fetch('/api/doctor-visits', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', ...authH() },
          body: JSON.stringify({
            doctorId:     clOtherDocId || null,
            doctorName:   clDoctor.trim() || (clOtherDoc as any)?.name || null,
            specialty:    clManualSpecialty.trim() || null,
            pharmacyName: clManualPharmacy.trim() || null,
            areaId:       clManualAreaId || null,
            areaName:     (!clManualAreaId && clManualAreaName.trim()) ? clManualAreaName.trim() : null,
            feedback: clFeedback.join(','), notes: clNotes,
            itemId:   resolvedItemId || null,
            itemName: clItemName.trim() || null,
            visitDate, isDoubleVisit,
            ...(clLat != null ? { latitude: clLat, longitude: clLng } : {}),
          }),
        });
        if (!visitRes.ok) { const e = await visitRes.json().catch(() => ({})); throw new Error(e.error || 'فشل تسجيل الزيارة'); }
        clearInterval(clTimerRef.current);
        setShowCallLog(false); setIsDoubleVisit(false);
        loadDailyCalls(callsDateFrom, callsDateTo, callsRepId);
        if (canHavePlan) { lastCallTimeRef.current = Date.now(); setLocSharing(trackingActiveRef.current); }
      } catch (err: any) { setClError(err.message || 'حدث خطأ أثناء الحفظ'); }
      finally { setClSaving(false); }
      return;
    }
    if (!clSelectedEntry && !clOtherDocId && !clManualMode) {
      setClError('الرجاء اختيار طبيب أو إدخال بياناته يدوياً');
      return;
    }
    if (clManualMode && !clDoctor.trim()) { setClError('الرجاء إدخال اسم الطبيب'); return; }
    if (clManualMode) {
      if (!clManualSpecialty.trim()) { setClError('الرجاء إدخال الاختصاص'); return; }
      if (!clManualPharmacy.trim())  { setClError('الرجاء إدخال اسم الصيدلية'); return; }
      if (!clManualAreaId && !clManualAreaName.trim()) { setClError('الرجاء إدخال المنطقة'); return; }
    }
    // Validate missing fields for existing doctor (in-plan or catalog)
    if (!clManualMode && clMissingFields.length > 0) {
      if (clMissingFields.includes('specialty') && !clManualSpecialty.trim()) { setClError('الرجاء إدخال اختصاص الطبيب'); return; }
      if (clMissingFields.includes('pharmacy') && !clManualPharmacy.trim()) { setClError('الرجاء إدخال صيدلية الطبيب'); return; }
      if (clMissingFields.includes('area') && !clManualAreaId && !clManualAreaName.trim()) { setClError('الرجاء إدخال منطقة الطبيب'); return; }
    }
    // GPS check — warn user if location not obtained yet
    if (clGpsStatus !== 'got') {
      setClGpsWarning(true);
      if (requiresGps() || !clGpsWarning) return;
    }
    setClGpsWarning(false);
    setClSaving(true);
    setClError('');
    try {
      let entryId = clSelectedEntry?.id;
      // Update existing doctor's missing fields if user filled them in
      const existingDoctorId = clSelectedEntry?.doctor?.id ?? (clManualMode ? null : clOtherDocId);
      if (existingDoctorId && clMissingFields.length > 0) {
        const upd: any = {};
        if (clMissingFields.includes('specialty') && clManualSpecialty.trim()) upd.specialty = clManualSpecialty.trim();
        if (clMissingFields.includes('pharmacy') && clManualPharmacy.trim()) upd.pharmacyName = clManualPharmacy.trim();
        if (clMissingFields.includes('area')) {
          if (clManualAreaId) upd.areaId = parseInt(clManualAreaId);
          else if (clManualAreaName.trim()) upd.areaName = clManualAreaName.trim();
        }
        if (Object.keys(upd).length > 0) {
          await fetch(`/api/doctors/${existingDoctorId}`, {
            method: 'PUT', headers: { 'Content-Type': 'application/json', ...authH() },
            body: JSON.stringify(upd),
          }).catch(() => {});
        }
      }
      if (!clSelectedEntry) {
        let doctorId = clOtherDocId;
        // Manual mode: create the doctor first
        if (clManualMode) {
          const docRes = await fetch('/api/doctors', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', ...authH() },
            body: JSON.stringify({
              name: clDoctor.trim(),
              specialty: clManualSpecialty.trim() || undefined,
              pharmacyName: clManualPharmacy.trim() || undefined,
              areaId: clManualAreaId ? parseInt(clManualAreaId) : undefined,
              areaName: (!clManualAreaId && clManualAreaName.trim()) ? clManualAreaName.trim() : undefined,
            }),
          });
          if (!docRes.ok) { const e = await docRes.json().catch(() => ({})); throw new Error(e.error || 'فشل إنشاء الطبيب'); }
          const newDoc = await docRes.json();
          doctorId = newDoc.id;
        }
        const addRes = await fetch(`/api/monthly-plans/${activePlan.id}/entries`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', ...authH() },
          body: JSON.stringify({ doctorId, isExtraVisit: true }),
        });
        if (addRes.status === 409) {
          // Doctor already in plan — find their existing entry and use it
          const existingEntry = (activePlan.entries ?? []).find((e: any) => e.doctor?.id === doctorId);
          if (existingEntry) {
            entryId = existingEntry.id;
          } else {
            // activePlan stale — re-fetch to find the entry
            const freshPlans = await fetch('/api/monthly-plans', { headers: authH() }).then(r => r.json()).catch(() => []);
            const freshPlan = Array.isArray(freshPlans) ? freshPlans.find((x: any) => x.id === activePlan.id) : null;
            const freshEntry = freshPlan?.entries?.find((e: any) => e.doctor?.id === doctorId);
            if (freshEntry) {
              entryId = freshEntry.id;
              setActivePlan(freshPlan);
            } else {
              const e = await addRes.json().catch(() => ({}));
              throw new Error(e.error || 'فشل إضافة الطبيب للبلان');
            }
          }
        } else if (!addRes.ok) {
          const e = await addRes.json().catch(() => ({})); throw new Error(e.error || 'فشل إضافة الطبيب للبلان');
        } else {
          const newEntry = await addRes.json();
          entryId = newEntry.id;
        }
      }
      const now      = new Date();
      const [vy2, vm2, vd2] = callsDateFrom.split('-').map(Number);
      const visitDate = new Date(vy2, vm2 - 1, vd2, now.getHours(), now.getMinutes(), now.getSeconds()).toISOString();
      // Resolve itemId locally if possible; also send itemName so server can resolve as fallback
      let resolvedItemId = clItemId;
      if (!resolvedItemId && clItemName.trim()) {
        const lv = clItemName.trim().toLowerCase();
        const found = clAllItems.find((i: any) => i.name.toLowerCase().includes(lv) || lv.includes(i.name.toLowerCase()));
        if (found) resolvedItemId = String(found.id);
      }
      const visitRes  = await fetch(`/api/monthly-plans/${activePlan.id}/entries/${entryId}/visits`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...authH() },
        body: JSON.stringify({ visitDate, feedback: clFeedback.join(','), notes: clNotes, isDoubleVisit, ...(resolvedItemId ? { itemId: resolvedItemId } : {}), ...(clItemName.trim() ? { itemName: clItemName.trim() } : {}), ...(clLat != null ? { latitude: clLat, longitude: clLng } : {}) }),
      });
      if (!visitRes.ok) { const e = await visitRes.json().catch(() => ({})); throw new Error(e.error || 'فشل تسجيل الزيارة'); }
      clearInterval(clTimerRef.current);
      setShowCallLog(false);
      setIsDoubleVisit(false);
      loadDailyCalls(callsDateFrom, callsDateTo, callsRepId);
        if (canHavePlan) { lastCallTimeRef.current = Date.now(); setLocSharing(trackingActiveRef.current); } // extend 30-min window
        // Refresh plan entries
        fetch(`/api/monthly-plans`, { headers: authH() })
        .then(r => r.json())
        .then(plans => {
          if (!Array.isArray(plans) || plans.length === 0) return;
          const n = new Date();
          const p = plans.find((x: any) => x.month === n.getMonth() + 1 && x.year === n.getFullYear()) || plans[0];
          setActivePlan(p || null);
        }).catch(() => {});
    } catch (err: any) {
      setClError(err.message || 'حدث خطأ أثناء الحفظ');
    } finally {
      setClSaving(false);
    }
  };

  // Start tracking on mount (for sci-reps) + cleanup on unmount
  useEffect(() => {
    let gone = false;
    // الدخول نيابةً عن المندوب لا يقرّر عنه ولا يرسل موقع غيره
    if (canHavePlan && sessionStorage.getItem('_is_impersonating') !== '1') {
      fetch('/api/tracking/consent', { headers: authH() })
        .then(r => (r.ok ? r.json() : null))
        .then(j => {
          if (gone || !j?.required) return;
          setLocConsent(j.consent);
          if (j.consent === true) startTracking();
        })
        .catch(() => {}); // بلا جواب من السيرفر ⇒ لا إرسال
    }
    const onUnload = () => stopTracking();
    window.addEventListener('beforeunload', onUnload);
    return () => {
      gone = true;
      window.removeEventListener('beforeunload', onUnload);
      stopTracking();
    };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  // Load dashboard stats
  useEffect(() => {
    fetch(`/api/dashboard/stats`, { headers: authH() })
      .then(r => r.json())
      .then(json => { if (json.success) setStats(json.data); })
      .catch(() => {})
      .finally(() => setLoading(false));
  }, []);

  // Load active-files monetary stats whenever activeFileIds changes
  useEffect(() => {
    if (activeFileIds.length === 0) {
      setActiveStats({ totalSalesValue: 0, totalReturnsValue: 0, files: [] });
      return;
    }
    setActiveStatsLoading(true);
    fetch(`/api/dashboard/active-stats?fileIds=${activeFileIds.join(',')}`, { headers: authH() })
      .then(r => r.json())
      .then(json => { if (json.success) setActiveStats(json.data); })
      .catch(() => {})
      .finally(() => setActiveStatsLoading(false));
  }, [activeFileIds, token]);

  // رجوع الهاتف يغلق القائمة المفتوحة فقط
  usePopupBack(clEditDocSpecialtyShow, () => setClEditDocSpecialtyShow(false));
  usePopupBack(clEditDocPharmacyShow, () => setClEditDocPharmacyShow(false));
  usePopupBack(clEditDocAreaShow, () => setClEditDocAreaShow(false));
  usePopupBack(clManualSpecialtyShow, () => setClManualSpecialtyShow(false));
  usePopupBack(clManualPharmacyShow, () => setClManualPharmacyShow(false));
  usePopupBack(clManualAreaShow, () => setClManualAreaShow(false));
  usePopupBack(clPharmacyAreaShowSugg, () => setClPharmacyAreaShowSugg(false));
  usePopupBack(visitInfoPopup !== null || showItemNotesId !== null, () => { setVisitInfoPopup(null); setShowItemNotesId(null); });
  usePopupBack(openDropdown !== null, () => setOpenDropdown(null), dropdownRef);
  // Close dropdown on outside click
  useEffect(() => {
    const handler = (e: MouseEvent) => {
      if (dropdownRef.current && !dropdownRef.current.contains(e.target as Node)) {
        setOpenDropdown(null);
      }
    };
    if (openDropdown) document.addEventListener('mousedown', handler);
    return () => document.removeEventListener('mousedown', handler);
  }, [openDropdown]);

  const toggleDropdown = (type: 'sales' | 'returns' | 'net', e: React.MouseEvent<HTMLDivElement>) => {
    if (openDropdown === type) { setOpenDropdown(null); return; }
    const rect = (e.currentTarget as HTMLDivElement).getBoundingClientRect();
    setDropdownPos({ top: rect.bottom + window.scrollY + 6, left: rect.left + window.scrollX, width: Math.max(rect.width, 280) });
    setOpenDropdown(type);
  };

  const fmtMoney = (v: number) => v.toLocaleString('ar-IQ-u-nu-latn', { minimumFractionDigits: 0, maximumFractionDigits: 0 });

  // Load areas list when panel opens
  const openAreasPanel = () => {
    setShowAreas(true);
    setAreaSearch('');
    setAreasLoading(true);
    fetch(`/api/areas`, { headers: authH() })
      .then(r => r.json())
      .then(json => setAreas(Array.isArray(json.data) ? json.data : []))
      .catch(() => {})
      .finally(() => setAreasLoading(false));
  };

  // Load files list when panel opens
  const openFilesPanel = () => {
    setShowFiles(true);
    setFilesLoading(true);
    fetch(`/api/files`, { headers: authH() })
      .then(r => r.json())
      .then(json => setFiles(Array.isArray(json.data) ? json.data : []))
      .catch(() => {})
      .finally(() => setFilesLoading(false));
  };

  // Trigger AI analysis for a specific file
  const runAnalysis = async (file: UploadedFile) => {
    setAnalyzeFile(file);
    setAnalysisText('');
    setAnalyzeLoading(true);
    try {
      const res  = await fetch(`/api/analyze`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...authH() },
        body: JSON.stringify({ fileId: file.id }),
      });
      const json = await res.json();
      setAnalysisText(json.analysis || t.dashboard.noAnalysis);
    } catch {
      setAnalysisText(t.dashboard.analysisError);
    } finally {
      setAnalyzeLoading(false);
    }
  };

  const TZ = 'Asia/Baghdad';
  const fmtDate    = (d: string) => new Date(d).toLocaleDateString('ar-IQ-u-nu-latn', { timeZone: TZ });
  const fmtTime    = (d: string) => new Date(d).toLocaleTimeString('ar-IQ-u-nu-latn', { hour: '2-digit', minute: '2-digit', timeZone: TZ });
  const fmtDateTime = (d: string) => {
    const dt = new Date(d);
    const dateStr = dt.toLocaleDateString('ar-IQ-u-nu-latn', { weekday: 'short', month: 'numeric', day: 'numeric', timeZone: TZ });
    const timeStr = dt.toLocaleTimeString('ar-IQ-u-nu-latn', { hour: '2-digit', minute: '2-digit', timeZone: TZ });
    return `${dateStr} — ${timeStr}`;
  };
  const fmtDateAndTime = (d: string) => {
    const dt = new Date(d);
    const dateStr = dt.toLocaleDateString('ar-IQ-u-nu-latn', { day: 'numeric', month: 'numeric', timeZone: TZ });
    const timeStr = dt.toLocaleTimeString('ar-IQ-u-nu-latn', { hour: '2-digit', minute: '2-digit', timeZone: TZ });
    return { date: dateStr, time: timeStr };
  };
  const isMultiDay  = callsDateFrom !== callsDateTo;

  const feedbackLabel = (fb: string) => {
    const td = t.dashboard as any;
    const map: Record<string, string> = {
      writing:        td.feedbackWriting,
      stocked:        td.feedbackStocked,
      interested:     td.feedbackInterested,
      not_interested: td.feedbackNotInterested,
      unavailable:    td.feedbackUnavailable,
      pending:        td.feedbackPending,
    };
    // Handle comma-separated multi-feedback
    if (fb && fb.includes(',')) {
      return fb.split(',').map(f => map[f.trim()] ?? f.trim()).join(' + ');
    }
    return map[fb] ?? fb;
  };
  const feedbackColor: Record<string, string> = {
    writing:       '#475569', stocked: '#475569', interested: '#475569',
    not_interested:'#475569', unavailable: '#475569', pending: '#475569',
  };
  // Render one or two feedback badges for a visit
  const renderFeedbackBadges = (fb: string) => {
    const parts = fb ? fb.split(',').map(s => s.trim()).filter(Boolean) : ['pending'];
    return (
      <span style={{ display: 'inline-flex', gap: '4px', flexWrap: 'wrap' }}>
        {parts.map((f, i) => (
          <span key={i} style={{
            background: (feedbackColor[f] ?? '#e5e7eb') + '22',
            color:      feedbackColor[f] ?? '#374151',
            border:     `1px solid ${feedbackColor[f] ?? '#e5e7eb'}55`,
            borderRadius: '6px', padding: '2px 8px', fontSize: '12px', fontWeight: 500,
          }}>{feedbackLabel(f)}</span>
        ))}
      </span>
    );
  };

  const quickActions = [
    { label: 'تحليل المبيعات', desc: 'رفع البيانات وإدارة المندوبين', icon: 'folder' as IconName, page: 'rep-analysis' as PageId, color: 'var(--c-accent)' },
    { label: t.dashboard.viewReports,  desc: t.dashboard.viewReportsDesc,  icon: 'navReports' as IconName, page: 'reports'       as PageId, color: 'var(--c-success)' },
  ];

  const netValue = activeStats.totalSalesValue - activeStats.totalReturnsValue;

  const moneyCards: { type: 'sales' | 'returns' | 'net'; label: string; value: string; icon: IconName; color: string; bg: string }[] = [
    {
      type: 'sales',
      label: t.dashboard.totalSales,
      value: activeStatsLoading ? '...' : activeFileIds.length === 0 ? '—' : fmtMoney(activeStats.totalSalesValue),
      icon: 'navDistributorSales', color: 'var(--c-success)', bg: 'var(--c-success-bg)',
    },
    {
      type: 'returns',
      label: t.dashboard.returns,
      value: activeStatsLoading ? '...' : activeFileIds.length === 0 ? '—' : fmtMoney(activeStats.totalReturnsValue),
      icon: 'transfer', color: 'var(--c-danger)', bg: 'var(--c-danger-bg)',
    },
    {
      type: 'net',
      label: t.dashboard.net,
      value: activeStatsLoading ? '...' : activeFileIds.length === 0 ? '—' : fmtMoney(netValue),
      icon: 'netBalance', color: 'var(--c-accent)', bg: 'var(--c-accent-light)',
    },
  ];

  const statCards = [
    ...moneyCards.map(c => ({ ...c, onClick: undefined as undefined | (() => void) })),
    {
      label: t.dashboard.sciReps, value: loading ? '...' : stats.sciRepsCount,
      icon: 'navPharmacyAnalysis' as IconName, color: 'var(--c-purple)', bg: 'var(--c-purple-bg)', onClick: () => onNavigate('rep-analysis'),
      type: undefined,
    },
    {
      label: t.dashboard.areas, value: loading ? '...' : stats.areasCount,
      icon: 'location' as IconName, color: 'var(--c-danger)', bg: 'var(--c-danger-bg)', onClick: openAreasPanel,
      type: undefined,
    },
    {
      label: t.dashboard.uploadedFiles, value: loading ? '...' : stats.filesCount,
      icon: 'folder' as IconName, color: 'var(--c-success)', bg: 'var(--c-success-bg)', onClick: openFilesPanel,
      type: undefined,
    },
    {
      label: t.dashboard.aiAnalysis, value: loading ? '...' : '✓',
      icon: 'aiBot' as IconName, color: 'var(--c-warning)', bg: 'var(--c-warning-bg)', onClick: undefined as undefined | (() => void),
      type: undefined,
    },
  ];

  // Filtered visits (shared between both dashboard views)
  const filteredVisits = (callsData?.visits ?? []).filter(v => {
    if (fType === 'doctor' && (v as any)._visitType === 'pharmacy') return false;
    if (fType === 'pharmacy' && (v as any)._visitType !== 'pharmacy') return false;
    if (fDouble && !(v as any)._isDoubleVisit) return false;
    if (fSearch.trim()) {
      const q = fSearch.trim().toLowerCase();
      const hit = v.doctor.name.toLowerCase().includes(q)
        || (v.doctor.pharmacyName?.toLowerCase().includes(q) ?? false)
        || (v.doctor.area?.name.toLowerCase().includes(q) ?? false)
        || (v.item?.name.toLowerCase().includes(q) ?? false)
        || ((v as any).pharmItems?.some((pi: any) =>
            pi.item?.name?.toLowerCase().includes(q) || pi.itemName?.toLowerCase().includes(q)
          ) ?? false);
      if (!hit) return false;
    }
    return true;
  });

  // شاشة الموافقة وشريطها: تُعرض في كل صور هذه الصفحة (المندوب / المدير / التجاري)
  const locationSharing = locConsent !== undefined && (
    <LocationSharing consent={locConsent} asking={locAsking} sharing={locSharing} busy={locBusy} error={locError}
      onDecide={decideLocation} onAsk={() => { setLocError(''); setLocAsking(true); }} onCancel={() => setLocAsking(false)} />
  );

  // ── Commercial Rep dashboard: monthly invoices stats ──────
  if (isCommercialRep) {
    const fmtNum = (n: number) => n.toLocaleString('ar-IQ-u-nu-latn', { minimumFractionDigits: 0, maximumFractionDigits: 0 });
    const MONTHS_AR = ['يناير','فبراير','مارس','أبريل','مايو','يونيو','يوليو','أغسطس','سبتمبر','أكتوبر','نوفمبر','ديسمبر'];
    const selectedMonthName = commDashMonth
      ? `${MONTHS_AR[commDashMonth.month - 1]} ${commDashMonth.year}`
      : 'كل الفترات';
    // Build last 6 month options
    const nowRef = new Date();
    const monthOptions: { month: number; year: number; label: string }[] = [];
    for (let i = 0; i < 6; i++) {
      const d = new Date(nowRef.getFullYear(), nowRef.getMonth() - i, 1);
      monthOptions.push({ month: d.getMonth() + 1, year: d.getFullYear(), label: `${MONTHS_AR[d.getMonth()]} ${d.getFullYear()}` });
    }

    const commCards = [
      {
        label: 'مبيعات إجمالية',
        value: commDashLoading ? '...' : fmtNum(commDash?.monthlySales ?? 0),
        icon: 'navDistributorSales' as IconName, color: 'var(--c-success)', bg: 'var(--c-success-bg)',
        desc: '',
        onClick: () => setShowSalesBreakdown('sales'),
      },
      {
        label: 'ارجاعات',
        value: commDashLoading ? '...' : fmtNum(commDash?.monthlyReturns ?? 0),
        icon: 'transfer' as IconName, color: 'var(--c-danger)', bg: 'var(--c-danger-bg)',
        desc: '',
        onClick: () => setShowSalesBreakdown('returns'),
      },
      {
        label: 'صافي (نت)',
        value: commDashLoading ? '...' : fmtNum(commDash?.netSales ?? 0),
        icon: 'netBalance' as IconName, color: 'var(--c-accent)', bg: 'var(--c-accent-light)',
        desc: '',
        onClick: () => setShowSalesBreakdown('net'),
      },
      {
        label: 'المندوبون العلميون',
        value: commDashLoading ? '...' : (commDash?.sciReps.length ?? 0),
        icon: 'navPharmacyAnalysis' as IconName, color: 'var(--c-purple)', bg: 'var(--c-purple-bg)',
        desc: '',
        onClick: () => setShowSciRepsPanel(true),
      },
      {
        label: 'المناطق',
        value: commDashLoading ? '...' : (commDash?.myAreas.length ?? 0),
        icon: 'location' as IconName, color: 'var(--c-danger)', bg: 'var(--c-danger-bg)',
        desc: '',
        onClick: () => setShowMyAreasPanel(true),
      },
    ];

    return (
      <div className="page">
        {locationSharing}
        {/* Month selector */}
        <div style={{ display: 'flex', alignItems: 'center', gap: 6, marginBottom: 20, flexWrap: 'wrap', direction: 'rtl' }}>
          <span style={{ fontSize: 12, color: '#64748b', fontWeight: 600, display: 'inline-flex', alignItems: 'center', gap: 4 }}><Icon name="calendar" size={12} /> الشهر:</span>
          {monthOptions.map(o => {
            const active = commDashMonth?.month === o.month && commDashMonth?.year === o.year;
            return (
              <button key={`${o.month}-${o.year}`}
                onClick={() => setCommDashMonth({ month: o.month, year: o.year })}
                style={{
                  fontSize: 11, fontWeight: active ? 700 : 400, padding: '4px 10px', borderRadius: 14,
                  border: `1px solid ${active ? 'var(--c-success)' : '#e2e8f0'}`,
                  background: active ? 'var(--c-success-bg)' : 'transparent',
                  color: active ? 'var(--c-success)' : '#94a3b8', cursor: 'pointer',
                }}>{o.label}</button>
            );
          })}
        </div>

        {commDashError && (
          <div style={{ background: 'var(--c-danger-bg)', border: '1px solid var(--c-danger-border)', borderRadius: 10, padding: '10px 14px', marginBottom: 16, color: 'var(--c-danger)', fontSize: 13, display: 'flex', alignItems: 'center', gap: 6 }}>
            <Icon name="warning" size={14} /> {commDashError}
          </div>
        )}

        {/* Stat Cards */}
        <div className="stats-grid">
          {commCards.map(card => (
            <div
              key={card.label}
              className="stat-card"
              style={{ borderTop: `4px solid ${card.color}`, cursor: card.onClick ? 'pointer' : 'default' }}
              onClick={card.onClick}
            >
              <div className="stat-card-icon" style={{ background: card.bg, color: card.color }}><Icon name={card.icon} size={22} /></div>
              <div className="stat-card-body">
                <div className="stat-card-value" style={{ color: card.color }}>{card.value}</div>
                <div className="stat-card-label">{card.label}</div>
                <div style={{ fontSize: 11, color: '#94a3b8', marginTop: 2 }}>{card.desc}</div>
              </div>
              {card.onClick && <span style={{ color: card.color, fontSize: '1.1rem' }}><Icon name="chevronLeft" size={16} /></span>}
            </div>
          ))}
        </div>

        {/* Sci-Reps Panel */}
        {showSciRepsPanel && (
          <div className="modal-overlay" style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.4)', zIndex: 9999, display: 'flex', alignItems: 'center', justifyContent: 'center' }}
            onClick={() => setShowSciRepsPanel(false)}>
            <div style={{ background: '#fff', borderRadius: 16, padding: 24, maxWidth: 480, width: '90%', maxHeight: '75vh', overflowY: 'auto', direction: 'rtl' }}
              onClick={e => e.stopPropagation()}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 16 }}>
                <h2 style={{ margin: 0, fontSize: 18, fontWeight: 800, display: 'flex', alignItems: 'center', gap: 8 }}><Icon name="navPharmacyAnalysis" size={18} /> المندوبون العلميون في مناطقك</h2>
                <button onClick={() => setShowSciRepsPanel(false)} style={{ background: 'none', border: 'none', fontSize: 20, cursor: 'pointer', color: '#64748b' }}><Icon name="close" size={18} /></button>
              </div>
              {(commDash?.sciReps.length ?? 0) === 0 ? (
                <p style={{ color: '#94a3b8', textAlign: 'center', padding: '24px 0' }}>لا يوجد مندوبون علميون على مناطقك حالياً</p>
              ) : (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
                  {commDash!.sciReps.map(rep => (
                    <div key={rep.id} style={{ background: '#f8fafc', borderRadius: 12, padding: '12px 14px', display: 'flex', alignItems: 'center', gap: 12 }}>
                      <div style={{ width: 40, height: 40, borderRadius: '50%', background: 'var(--c-purple-bg)', color: 'var(--c-purple)', display: 'flex', alignItems: 'center', justifyContent: 'center', fontWeight: 900, fontSize: 18, flexShrink: 0 }}>
                        {rep.name[0]?.toUpperCase() ?? '?'}
                      </div>
                      <div style={{ flex: 1, minWidth: 0 }}>
                        <div style={{ fontWeight: 700, fontSize: 15 }}>{rep.name}</div>
                        {rep.company && <div style={{ fontSize: 12, color: 'var(--c-accent)' }}>🏢 {rep.company}</div>}
                        {rep.phone && <div style={{ fontSize: 12, color: '#64748b' }}>📞 {rep.phone}</div>}
                        <div style={{ fontSize: 11, color: '#94a3b8', marginTop: 2 }}>📍 {rep.areas.join('، ')}</div>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        )}

        {/* My Areas Panel */}
        {showMyAreasPanel && (
          <div className="modal-overlay" style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.4)', zIndex: 9999, display: 'flex', alignItems: 'center', justifyContent: 'center' }}
            onClick={() => setShowMyAreasPanel(false)}>
            <div style={{ background: '#fff', borderRadius: 16, padding: 24, maxWidth: 400, width: '90%', maxHeight: '70vh', overflowY: 'auto', direction: 'rtl' }}
              onClick={e => e.stopPropagation()}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 16 }}>
                <h2 style={{ margin: 0, fontSize: 18, fontWeight: 800, display: 'flex', alignItems: 'center', gap: 8 }}><Icon name="location" size={18} /> مناطق عملك</h2>
                <button onClick={() => setShowMyAreasPanel(false)} style={{ background: 'none', border: 'none', fontSize: 20, cursor: 'pointer', color: '#64748b' }}><Icon name="close" size={18} /></button>
              </div>
              {(commDash?.myAreas.length ?? 0) === 0 ? (
                <p style={{ color: '#94a3b8', textAlign: 'center', padding: '24px 0' }}>لم يتم تعيين مناطق لك بعد</p>
              ) : (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                  {commDash!.myAreas.map(area => (
                    <div key={area.id} style={{ background: '#f0f9ff', borderRadius: 10, padding: '10px 14px', color: 'var(--c-accent)', fontWeight: 600, fontSize: 14 }}>
                      📍 {area.name}
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        )}

        {/* Sales Breakdown Panel */}
        {showSalesBreakdown && (() => {
          const byCompany = commDash?.salesByCompany ?? [];
          const totalSales = commDash?.monthlySales ?? 0;
          const totalReturns = commDash?.monthlyReturns ?? 0;
          const totalNet = commDash?.netSales ?? 0;
          const maxVal = byCompany[0]?.total ?? 1;
          const titleMap: Record<'sales' | 'returns' | 'net', { icon: IconName; label: string; color: string; totalLabel: string; total: number }> = {
            sales:   { icon: 'navDistributorSales', label: 'المبيعات الإجمالية حسب الشركة', color: 'var(--c-success)', totalLabel: 'إجمالي المبيعات', total: totalSales },
            returns: { icon: 'transfer',            label: 'الارجاعات',                       color: 'var(--c-danger)', totalLabel: 'إجمالي الارجاعات', total: totalReturns },
            net:     { icon: 'netBalance',          label: 'صافي المبيع حسب الشركة',          color: 'var(--c-accent)', totalLabel: 'صافي المبيع',      total: totalNet },
          };
          const t2 = titleMap[showSalesBreakdown];
          return (
            <div className="modal-overlay" style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.45)', zIndex: 9999, display: 'flex', alignItems: 'center', justifyContent: 'center' }}
              onClick={() => setShowSalesBreakdown(null)}>
              <div style={{ background: '#fff', borderRadius: 18, padding: 24, maxWidth: 500, width: '92%', maxHeight: '80vh', overflowY: 'auto', direction: 'rtl', boxShadow: '0 20px 60px rgba(0,0,0,0.25)' }}
                onClick={e => e.stopPropagation()}>

                {/* Header */}
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 18 }}>
                  <h2 style={{ margin: 0, fontSize: 17, fontWeight: 800, color: t2.color, display: 'flex', alignItems: 'center', gap: 8 }}><Icon name={t2.icon} size={17} /> {t2.label}</h2>
                  <button onClick={() => setShowSalesBreakdown(null)} style={{ background: 'none', border: 'none', fontSize: 20, cursor: 'pointer', color: '#94a3b8' }}><Icon name="close" size={18} /></button>
                </div>

                {/* Total badge */}
                <div style={{ background: `${t2.color}18`, borderRadius: 12, padding: '10px 16px', marginBottom: 20, display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                  <span style={{ fontSize: 13, color: '#64748b', fontWeight: 600 }}>{t2.totalLabel}</span>
                  <span style={{ fontSize: 20, fontWeight: 900, color: t2.color }}>{fmtNum(t2.total)} د.ع</span>
                </div>

                {/* Company breakdown (shown for sales and net) */}
                {showSalesBreakdown !== 'returns' && (
                  <>
                    {byCompany.length === 0 ? (
                      <p style={{ textAlign: 'center', color: '#94a3b8', padding: '20px 0', fontSize: 14 }}>لا توجد بيانات تفصيلية للشركات هذا الشهر</p>
                    ) : (
                      <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                        {byCompany.map((co, idx) => {
                          const barPct = maxVal > 0 ? (co.total / maxVal) * 100 : 0;
                          const rowColor = [t2.color, 'var(--c-warning)', '#0ea5e9', 'var(--c-purple)', '#ec4899', '#14b8a6'][idx % 6];
                          const displayTotal = showSalesBreakdown === 'net'
                            ? co.total - (totalReturns * (totalSales > 0 ? co.total / totalSales : 0))
                            : co.total;
                          return (
                            <div key={co.name} style={{ background: '#f8fafc', borderRadius: 12, padding: '10px 14px' }}>
                              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 6 }}>
                                <span style={{ fontWeight: 700, fontSize: 14, color: '#1e293b' }}>🏢 {co.name}</span>
                                <span style={{ fontWeight: 800, fontSize: 15, color: rowColor }}>{fmtNum(Math.round(displayTotal))} د.ع</span>
                              </div>
                              <div style={{ height: 7, background: '#e2e8f0', borderRadius: 8, overflow: 'hidden' }}>
                                <div style={{ height: '100%', width: `${barPct}%`, background: rowColor, borderRadius: 8, transition: 'width 0.5s ease' }} />
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    )}
                  </>
                )}

                {/* Returns: show note */}
                {showSalesBreakdown === 'returns' && (
                  <div style={{ textAlign: 'center', padding: '16px 0', color: '#64748b', fontSize: 13 }}>
                    <div style={{ fontSize: 40, marginBottom: 10, display: 'flex', justifyContent: 'center' }}><Icon name="file" size={40} /></div>
                    <p style={{ margin: 0 }}>الارجاعات مسجلة على مستوى الفاتورة الإجمالية</p>
                    <p style={{ margin: '6px 0 0', color: '#94a3b8', fontSize: 12 }}>لا يتوفر تفصيل حسب الشركة للارجاعات حالياً</p>
                  </div>
                )}

                {showSalesBreakdown === 'net' && byCompany.length > 0 && (
                  <p style={{ fontSize: 11, color: '#94a3b8', marginTop: 12, textAlign: 'center' }}>* صافي الشركة = مبيعات الشركة − حصتها من الارجاعات الإجمالية</p>
                )}
              </div>
            </div>
          );
        })()}

        {/* Quick Actions */}
        <h2 className="section-title">{t.dashboard.quickActions}</h2>
        <div className="quick-actions-grid">
          <button className="quick-action-card" onClick={() => onNavigate('commercial' as PageId)} style={{ borderColor: 'var(--c-accent)' }}>
            <div className="quick-action-icon" style={{ background: 'var(--c-accent)' }}><Icon name="money" size={20} style={{ color: '#fff' }} /></div>
            <div className="quick-action-body">
              <div className="quick-action-label">الاستحصالات والفواتير</div>
              <div className="quick-action-desc">متابعة فواتير الصيدليات</div>
            </div>
            <span className="quick-action-arrow" style={{ color: 'var(--c-accent)' }}><Icon name="chevronLeft" size={16} /></span>
          </button>
        </div>
      </div>
    );
  }

  // ── Scientific Rep dashboard: daily calls only ─────────────
  if (isScientificRep || isCompanyManager) {
    return (
      <div className="page">
        {locationSharing}
        <div className="page-header" style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'nowrap', gap: '10px' }}>
          <h1 className="page-title" style={{ margin: 0, fontSize: '16px', display: 'flex', alignItems: 'center', gap: 6 }}><Icon name="call" size={16} /> {(t.dashboard as any).dailyCalls}</h1>
          <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexShrink: 0 }}>
            <button
              title={isDoubleVisit ? 'زيارة مزدوجة — اضغط لإيقاف' : 'زيارة منفردة — اضغط لتفعيل الزيارة المزدوجة'}
              onClick={() => setIsDoubleVisit(p => !p)}
              style={{
                padding: '6px 10px', fontSize: '20px', display: 'flex', alignItems: 'center', justifyContent: 'center', gap: '4px',
                background: isDoubleVisit ? '#374151' : 'var(--c-accent-light)',
                border: `2px solid ${isDoubleVisit ? '#374151' : 'var(--c-accent)'}`,
                borderRadius: '10px', color: isDoubleVisit ? '#fff' : 'var(--c-accent)',
                fontWeight: 700, cursor: 'pointer', transition: 'all .2s', whiteSpace: 'nowrap', lineHeight: 1, minWidth: 40,
              }}
            >
              {isDoubleVisit ? <Icon name="navUsers" size={18} /> : <Icon name="person" size={18} />}
            </button>
            {hasFeature('daily_map') && callsData && callsData.visits.length > 0 && (
              <button
                className="btn btn--primary"
                style={{ flexShrink: 0, padding: '6px 10px', fontSize: '20px', display: 'flex', alignItems: 'center', justifyContent: 'center', borderRadius: '10px', lineHeight: 1, minWidth: 40 }}
                onClick={() => setShowMap(true)}
                title="عرض على الخريطة"
              >🗺️</button>
            )}
          </div>
        </div>

        {/* Controls */}
        <div style={{ display: 'flex', flexDirection: 'column', gap: '10px', marginBottom: '16px' }}>
          {/* Row 1: Date range pickers */}
          <div style={{ display: 'flex', alignItems: 'center', gap: '6px', background: 'var(--c-bg)', borderRadius: '8px', padding: '4px 10px', border: '1px solid var(--c-border)', alignSelf: 'flex-start', flexWrap: 'nowrap' }}>
              <span style={{ fontSize: '11px', color: 'var(--c-text-secondary)', whiteSpace: 'nowrap', display: 'inline-flex', alignItems: 'center', gap: '3px' }}><Icon name="calendar" size={12} /> من:</span>
              <input
                type="date"
                className="form-input"
                style={{ padding: '2px 4px', fontSize: '11px', width: 110, border: 'none', background: 'transparent', outline: 'none', lineHeight: 1.5 }}
                value={callsDateFrom}
                onChange={e => handleCallsDateFromChange(e.target.value)}
              />
              <span style={{ fontSize: '11px', color: 'var(--c-border)', whiteSpace: 'nowrap' }}>|</span>
              <span style={{ fontSize: '11px', color: 'var(--c-text-secondary)', whiteSpace: 'nowrap' }}>إلى:</span>
              <input
                type="date"
                className="form-input"
                style={{ padding: '2px 4px', fontSize: '11px', width: 110, border: 'none', background: 'transparent', outline: 'none', lineHeight: 1.5 }}
                value={callsDateTo}
                min={callsDateFrom}
                onChange={e => handleCallsDateToChange(e.target.value)}
              />
              {callsDateFrom !== callsDateTo && (
                <button
                  onClick={() => { setCallsDateFrom(todayStr); setCallsDateTo(todayStr); loadDailyCalls(todayStr, todayStr, callsRepId); }}
                  title="العودة لليوم الحالي"
                  style={{ background: 'none', border: 'none', cursor: 'pointer', fontSize: '11px', color: 'var(--c-accent)', fontWeight: 700, padding: '1px 4px', whiteSpace: 'nowrap' }}
                >اليوم</button>
              )}
          </div>

          {/* Row 2: Rep filter — company_manager only */}
          {isCompanyManager && dashRepsAll.length > 0 && (
            <div style={{ display: 'flex', alignItems: 'center', gap: '6px', background: 'var(--c-bg)', borderRadius: '8px', padding: '4px 10px', border: '1px solid var(--c-border)', alignSelf: 'flex-start' }}>
              <span style={{ fontSize: '11px', color: 'var(--c-text-secondary)', whiteSpace: 'nowrap', display: 'inline-flex', alignItems: 'center', gap: '3px' }}><Icon name="person" size={12} /> المندوب:</span>
              <select
                value={callsRepId}
                onChange={e => handleCallsRepChange(e.target.value ? Number(e.target.value) : '')}
                style={{ fontSize: '11px', border: 'none', background: 'transparent', outline: 'none', cursor: 'pointer', color: 'var(--c-text-primary)', fontWeight: 600 }}
              >
                {!onlyProvince && <option value="">كل المندوبين</option>}
                {dashReps.map(r => <option key={r.id} value={r.id}>{r.name}</option>)}
              </select>
              <ProvinceRepsToggle reps={dashRepsAll} value={onlyProvince} onChange={changeProvinceScope} compact />
            </div>
          )}

        </div>

        {/* Table card */}
        <div style={{ background: 'var(--c-surface)', border: '2px solid var(--c-accent)', borderRadius: '14px', overflow: 'hidden', boxShadow: '0 4px 16px rgba(26,86,219,0.12)' }}>
          {callsLoading ? (
            <div style={{ padding: '2rem', textAlign: 'center', color: '#6b7280' }}>
              {(t.dashboard as any).dailyCallsLoading}
            </div>
          ) : !callsData || callsData.visits.length === 0 ? (
            <div style={{ padding: '2rem', textAlign: 'center', color: '#9ca3af', fontSize: '14px', display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 6 }}>
              <Icon name="empty" size={22} /> {(t.dashboard as any).dailyCallsNoData}
            </div>
          ) : (
            <>

              {/* Filter bar */}
              <div style={{ padding: '5px 8px', background: '#f1f5f9', borderBottom: '1px solid #e2e8f0', display: 'flex', gap: '4px', alignItems: 'center', flexWrap: 'nowrap' }}>
                <input
                  type="text"
                  placeholder="🔍 بحث..."
                  value={fSearch}
                  onChange={e => setFSearch(e.target.value)}
                  style={{ flex: 1, minWidth: 80, padding: '3px 8px', fontSize: '11px', borderRadius: '6px', border: '1px solid #d1d5db', outline: 'none', direction: 'rtl', background: '#fff', height: '26px' }}
                />
                {!isMarketer && (
                  <>
                    <button onClick={() => setFType(fType === 'doctor' ? 'all' : 'doctor')}
                      style={{ padding: '3px 8px', fontSize: '10px', borderRadius: '6px', border: `1.5px solid ${fType === 'doctor' ? '#374151' : '#d1d5db'}`, background: fType === 'doctor' ? '#f1f5f9' : '#fff', color: fType === 'doctor' ? '#1e293b' : '#6b7280', fontWeight: fType === 'doctor' ? 700 : 400, cursor: 'pointer', whiteSpace: 'nowrap', height: '26px', display: 'flex', alignItems: 'center', gap: '3px' }}>
                      <Icon name="doctor" size={12} /><span>طبيب</span>
                    </button>
                    <button onClick={() => setFType(fType === 'pharmacy' ? 'all' : 'pharmacy')}
                      style={{ padding: '3px 8px', fontSize: '10px', borderRadius: '6px', border: `1.5px solid ${fType === 'pharmacy' ? '#374151' : '#d1d5db'}`, background: fType === 'pharmacy' ? '#f1f5f9' : '#fff', color: fType === 'pharmacy' ? '#1e293b' : '#6b7280', fontWeight: fType === 'pharmacy' ? 700 : 400, cursor: 'pointer', whiteSpace: 'nowrap', height: '26px', display: 'flex', alignItems: 'center', gap: '3px' }}>
                      <Icon name="pharmacy" size={12} /><span>صيدلية</span>
                    </button>
                  </>
                )}
                <button onClick={() => setFDouble(p => !p)}
                  style={{ padding: '3px 8px', fontSize: '14px', borderRadius: '6px', border: `1.5px solid ${fDouble ? '#374151' : 'var(--c-accent)'}`, background: fDouble ? '#374151' : 'var(--c-accent-light)', color: fDouble ? '#fff' : 'var(--c-accent)', fontWeight: 700, cursor: 'pointer', whiteSpace: 'nowrap', height: '26px', display: 'flex', alignItems: 'center', gap: '3px', lineHeight: 1 }}>
                  <Icon name="navUsers" size={14} />
                </button>
                {(fSearch || fType !== 'all' || fDouble) && (
                  <button onClick={() => { setFSearch(''); setFType('all'); setFDouble(false); }}
                    style={{ padding: '3px 8px', fontSize: '10px', borderRadius: '6px', border: '1.5px solid var(--c-danger)', background: '#fff', color: 'var(--c-danger)', fontWeight: 600, cursor: 'pointer', whiteSpace: 'nowrap', height: '26px' }}>
                    <Icon name="close" size={12} />
                  </button>
                )}
              </div>
              <div
                data-no-sidebar-swipe
                style={{ maxHeight: callsCompact ? '75vh' : '520px', overflowY: 'auto', padding: '6px 8px', display: 'flex', flexDirection: 'column', gap: 5 }}
              >
                {filteredVisits
                  .slice()
                  .sort((a, b) => new Date(a.visitDate).getTime() - new Date(b.visitDate).getTime())
                  .reduce<React.ReactNode[]>((rows, v, idx, arr) => {
                    // Date separator in multi-day view
                    const _spansDays = new Set(filteredVisits.map(fv => new Date(fv.visitDate).toLocaleDateString('ar-IQ'))).size > 1;
                    if (_spansDays) {
                      const curDay  = new Date(v.visitDate).toLocaleDateString('ar-IQ');
                      const prevDay = idx > 0 ? new Date(arr[idx - 1].visitDate).toLocaleDateString('ar-IQ') : null;
                      if (curDay !== prevDay) {
                        rows.push(
                          <div key={`sep-${curDay}`} style={{ display: 'flex', alignItems: 'center', gap: 0, margin: idx === 0 ? '0 0 2px' : '6px 0 2px' }}>
                            <div style={{ flex: 1, height: 1, background: '#e2e8f0' }} />
                            <span style={{ fontSize: 11, fontWeight: 800, color: '#fff', background: '#475569', borderRadius: 6, padding: '3px 12px', whiteSpace: 'nowrap', display: 'inline-flex', alignItems: 'center', gap: 4 }}><Icon name="calendar" size={11} /> {curDay}</span>
                            <div style={{ flex: 1, height: 1, background: '#e2e8f0' }} />
                          </div>
                        );
                      }
                    }

                    const isPharmacy  = (v as any)._visitType === 'pharmacy';
                    const isDouble    = (v as any)._isDoubleVisit;
                    const isOutOfPlan = (v as any)._outOfPlan;
                    const isPharm     = isPharmacy;
                    const likeKey     = isPharm ? -v.id : v.id;
                    const likes       = (v as any).likes ?? [];
                    const likeCount   = likes.length;
                    const { time, date } = fmtDateAndTime(v.visitDate);
                    const repName     = (v as any).scientificRep?.name || (v as any).user?.displayName || (v as any).user?.username || '';
                    const areaName    = v.doctor?.area?.name ?? '';
                    const pharmName   = v.doctor?.pharmacyName ?? '';
                    const items: string[] = isPharmacy
                      ? ((v as any).pharmItems ?? []).map((pi: any) => pi.item?.name || pi.itemName).filter(Boolean)
                      : (v.item?.name || (v as any).itemName ? [v.item?.name || (v as any).itemName] : []);

                    rows.push(
                      <div key={isPharm ? `ph-${v.id}` : v.id} style={{
                        background: '#f8fafc',
                        border: '1px solid #e2e8f0',
                        borderRadius: 9,
                        padding: '7px 10px',
                        display: 'flex',
                        alignItems: 'center',
                        gap: 8,
                        direction: 'rtl',
                      }}>
                        {/* Index + Time */}
                        <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 1, flexShrink: 0 }}>
                          <span style={{ fontSize: 10, color: '#94a3b8' }}>{time}</span>
                          <span style={{ fontSize: 10, color: '#cbd5e1', fontWeight: 700 }}>{idx + 1}</span>
                        </div>

                        {/* Main info */}
                        <div style={{ flex: 1, minWidth: 0 }}>
                          <div style={{ display: 'flex', alignItems: 'center', gap: 4, flexWrap: 'wrap' }}>
                            {isPharmacy && <span style={{ fontSize: 11, display: 'inline-flex' }}><Icon name="pharmacy" size={11} /></span>}
                            <span style={{ position: 'relative' }}>
                              <span
                                style={{ fontWeight: 700, fontSize: 12, color: '#1e293b', cursor: 'pointer', borderBottom: '1px dotted #94a3b8' }}
                                onClick={e => { e.stopPropagation(); setVisitInfoPopup(visitInfoPopup === v.id ? null : v.id); }}
                              >{v.doctor.name}</span>
                              {visitInfoPopup === v.id && (
                                <div
                                  style={{ position: 'absolute', top: '100%', right: 0, background: '#fff', border: '1px solid #e2e8f0', borderRadius: 10, padding: '10px 14px', fontSize: 12, zIndex: 1000, boxShadow: '0 8px 24px rgba(0,0,0,0.15)', minWidth: 180, direction: 'rtl', lineHeight: 1.9, whiteSpace: 'nowrap' }}
                                  onClick={e => e.stopPropagation()}
                                >
                                  {v.doctor.specialty && !isPharmacy && <div><span style={{ color: '#94a3b8', fontSize: 11 }}>الاختصاص: </span><span style={{ color: '#1e293b', fontWeight: 600 }}>{v.doctor.specialty}</span></div>}
                                  {pharmName && <div><span style={{ color: '#94a3b8', fontSize: 11 }}>الصيدلية: </span><span style={{ color: '#1e293b', fontWeight: 600 }}>{pharmName}</span></div>}
                                  {areaName  && <div><span style={{ color: '#94a3b8', fontSize: 11 }}>المنطقة: </span><span style={{ color: '#1e293b', fontWeight: 600 }}>{areaName}</span></div>}
                                </div>
                              )}
                            </span>
                            {isDouble && <span style={{ fontSize: 13, lineHeight: 1, filter: 'grayscale(1)', opacity: 0.7, display: 'inline-flex' }}><Icon name="navUsers" size={13} /></span>}
                            {isOutOfPlan && <span style={{ fontSize: 10, background: '#f1f5f9', color: '#475569', borderRadius: 4, padding: '1px 5px', fontWeight: 600 }}>خارج البلان</span>}
                          </div>
                          <div style={{ display: 'flex', alignItems: 'center', gap: 6, marginTop: 2, flexWrap: 'wrap' }}>
                            {items.length > 0 && <span style={{ fontSize: 10, color: '#475569', fontWeight: 600 }}>{items.join(' · ')}</span>}
                            {isManagerOrAdmin && repName && <span style={{ fontSize: 10, color: '#64748b' }}>👤 {repName}</span>}
                          </div>
                        </div>

                        {/* Feedback */}
                        <div style={{ flexShrink: 0 }}>
                          {isPharmacy ? (
                            <span style={{ background: '#f1f5f9', color: '#475569', borderRadius: 6, padding: '2px 7px', fontSize: 11, fontWeight: 600 }}>صيدلية</span>
                          ) : (
                            <span style={{ display: 'inline-flex', gap: 3, flexWrap: 'wrap' }}>
                              {(v.feedback || 'pending').split(',').map((f: string, i: number) => (
                                <span key={i} style={{
                                  background: (feedbackColor[f.trim()] ?? '#e5e7eb') + '22',
                                  color: feedbackColor[f.trim()] ?? '#374151',
                                  border: `1px solid ${feedbackColor[f.trim()] ?? '#e5e7eb'}55`,
                                  borderRadius: 6, padding: '2px 7px', fontSize: 11, fontWeight: 500,
                                }}>{feedbackLabel(f.trim())}</span>
                              ))}
                            </span>
                          )}
                        </div>

                        {/* Actions: notes + location + like stacked vertically */}
                        <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 6, flexShrink: 0 }}>
                          {/* Notes */}
                          <div style={{ position: 'relative' }}>
                            <button
                              onClick={e => { e.stopPropagation(); v.notes && setShowItemNotesId(showItemNotesId === v.id ? null : v.id); }}
                              style={{ background: 'none', border: 'none', padding: 0, fontSize: 14, lineHeight: 1, cursor: v.notes ? 'pointer' : 'default', opacity: v.notes ? 1 : 0.2, filter: v.notes ? 'drop-shadow(0 0 4px var(--c-warning))' : 'none', display: 'flex' }}
                            ><Icon name="file" size={14} /></button>
                            {showItemNotesId === v.id && v.notes && (
                              <div style={{ position: 'absolute', top: '100%', left: '50%', transform: 'translateX(-50%)', background: '#1e293b', color: '#fff', borderRadius: 8, padding: '7px 11px', fontSize: 11, zIndex: 1000, boxShadow: '0 4px 16px rgba(0,0,0,0.3)', minWidth: 150, maxWidth: 230, whiteSpace: 'normal', direction: 'rtl', marginTop: 4 }}
                                onClick={e => e.stopPropagation()}>{v.notes}</div>
                            )}
                          </div>
                          {/* Location */}
                          <button
                            onClick={() => v.latitude != null && setMapSingleVisit(v)}
                            style={{ background: 'none', border: 'none', padding: 0, fontSize: 14, lineHeight: 1, cursor: v.latitude != null ? 'pointer' : 'default', opacity: v.latitude != null ? 1 : 0.2, display: 'flex' }}
                          ><Icon name="location" size={14} /></button>
                          {/* Like */}
                          <div style={{ position: 'relative' }}>
                            <button
                              disabled={!isManagerOrAdmin || likingVisit === likeKey}
                              onClick={() => isManagerOrAdmin && (isPharm ? togglePharmLike(v.id) : toggleDashLike(v.id))}
                              onMouseDown={() => { likeTimer.current = setTimeout(() => setShowLikersId(likeKey), 600); }}
                              onMouseUp={() => clearTimeout(likeTimer.current)}
                              onMouseLeave={() => clearTimeout(likeTimer.current)}
                              onTouchStart={() => { likeTimer.current = setTimeout(() => setShowLikersId(likeKey), 600); }}
                              onTouchEnd={() => clearTimeout(likeTimer.current)}
                              style={{ position: 'relative', display: 'inline-flex', alignItems: 'center', justifyContent: 'center', width: 22, height: 22, borderRadius: '50%', border: 'none', background: 'transparent', cursor: isManagerOrAdmin ? 'pointer' : 'default' }}>
                              <svg viewBox="0 0 24 24" width="13" height="13" fill={likeCount > 0 ? 'var(--c-danger)' : 'none'} stroke={likeCount > 0 ? 'var(--c-danger)' : '#cbd5e1'} strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M20.84 4.61a5.5 5.5 0 0 0-7.78 0L12 5.67l-1.06-1.06a5.5 5.5 0 0 0-7.78 7.78l1.06 1.06L12 21.23l7.78-7.78 1.06-1.06a5.5 5.5 0 0 0 0-7.78z"/></svg>
                              {likeCount > 0 && <span style={{ position: 'absolute', top: -4, right: -4, background: 'var(--c-danger)', color: '#fff', borderRadius: '50%', fontSize: 8, fontWeight: 800, width: 13, height: 13, display: 'flex', alignItems: 'center', justifyContent: 'center', border: '1.5px solid #fff' }}>{likeCount}</span>}
                            </button>
                            {showLikersId === likeKey && (
                              <div style={{ position: 'absolute', bottom: 26, left: '50%', transform: 'translateX(-50%)', background: '#1e293b', color: '#fff', borderRadius: 8, padding: '6px 10px', fontSize: 11, whiteSpace: 'nowrap', zIndex: 999, boxShadow: '0 4px 12px rgba(0,0,0,0.25)', minWidth: 110 }}
                                onClick={() => setShowLikersId(null)}>
                                <div style={{ fontWeight: 700, marginBottom: 4, borderBottom: '1px solid rgba(255,255,255,0.15)', paddingBottom: 3, display: 'flex', alignItems: 'center', gap: 4 }}><Icon name="thumbsUp" size={12} /> المعجبون</div>
                                {likeCount === 0 ? <div style={{ color: '#94a3b8' }}>لا أحد بعد</div> : likes.map((l: any) => <div key={l.id}>👤 {l.user.username}</div>)}
                              </div>
                            )}
                          </div>
                        </div>
                      </div>
                    );
                    return rows;
                  }, [])}
              </div>

              {/* ── Statistics summary ── */}
              {(() => {
                const doctorCalls   = filteredVisits.filter(v => (v as any)._visitType !== 'pharmacy');
                const pharmacyCalls = filteredVisits.filter(v => (v as any)._visitType === 'pharmacy');

                // Count calls per item
                const itemCounts: Record<string, number> = {};
                filteredVisits.forEach(v => {
                  if ((v as any)._visitType === 'pharmacy') {
                    const items: any[] = (v as any).pharmItems ?? [];
                    if (items.length === 0) {
                      const k = '—';
                      itemCounts[k] = (itemCounts[k] ?? 0) + 1;
                    } else {
                      items.forEach((pi: any) => {
                        const k = pi.item?.name ?? pi.itemName ?? '—';
                        itemCounts[k] = (itemCounts[k] ?? 0) + 1;
                      });
                    }
                  } else {
                    const k = (v as any).item?.name ?? '—';
                    itemCounts[k] = (itemCounts[k] ?? 0) + 1;
                  }
                });
                const itemEntries = Object.entries(itemCounts).sort((a, b) => b[1] - a[1]);

                return (
                  <div style={{ margin: '8px 0 4px', padding: '10px 12px', background: '#f8fafc', border: '1px solid #e2e8f0', borderRadius: '10px', direction: 'rtl' }}>
                    <button
                      onClick={() => setShowCallStats(v => !v)}
                      style={{ width: '100%', display: 'flex', alignItems: 'center', justifyContent: 'space-between', background: 'none', border: 'none', cursor: 'pointer', padding: 0, marginBottom: showCallStats ? 8 : 0 }}
                    >
                      <div style={{ fontWeight: 700, fontSize: 12, color: '#1e293b', display: 'flex', alignItems: 'center', gap: 5 }}><Icon name="navReports" size={13} /> إحصائيات الكولات</div>
                      <span style={{ fontSize: 16, color: 'var(--c-accent)', transition: 'transform 0.2s', transform: showCallStats ? 'rotate(180deg)' : 'rotate(0deg)', display: 'inline-block' }}>⌄</span>
                    </button>
                    {showCallStats && (
                    <>
                    {/* Totals row */}
                    <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginBottom: 8 }}>
                      {!isMarketer && (
                        <div style={{ display: 'flex', alignItems: 'center', gap: 5, background: '#fff', border: '1px solid #e2e8f0', borderRadius: 8, padding: '4px 10px' }}>
                          <span style={{ fontSize: 12, display: 'inline-flex', color: 'var(--c-accent)' }}><Icon name="doctor" size={12} /></span>
                          <div>
                            <div style={{ fontSize: 9, color: '#64748b', lineHeight: 1 }}>أطباء</div>
                            <div style={{ fontSize: 14, fontWeight: 800, color: 'var(--c-accent)', lineHeight: 1.2 }}>{doctorCalls.length}</div>
                          </div>
                        </div>
                      )}
                      <div style={{ display: 'flex', alignItems: 'center', gap: 5, background: '#fff', border: '1px solid #e2e8f0', borderRadius: 8, padding: '4px 10px' }}>
                        <span style={{ fontSize: 12, display: 'inline-flex', color: 'var(--c-success)' }}><Icon name="pharmacy" size={12} /></span>
                        <div>
                          <div style={{ fontSize: 9, color: '#64748b', lineHeight: 1 }}>صيدليات</div>
                          <div style={{ fontSize: 14, fontWeight: 800, color: 'var(--c-success)', lineHeight: 1.2 }}>{pharmacyCalls.length}</div>
                        </div>
                      </div>
                    </div>
                    {/* Per-item counts */}
                    {itemEntries.length > 0 && (
                      <>
                        <div style={{ fontSize: 10, fontWeight: 700, color: '#475569', marginBottom: 5, display: 'flex', alignItems: 'center', gap: 4 }}><Icon name="drug" size={11} /> حسب الايتم</div>
                        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 5 }}>
                          {itemEntries.map(([name, count]) => (
                            <div key={name} style={{ display: 'flex', alignItems: 'center', gap: 4, background: '#fff', border: '1px solid #e2e8f0', borderRadius: 6, padding: '3px 8px', fontSize: 11 }}>
                              <span style={{ fontWeight: 600, color: '#1e293b' }}>{name}</span>
                              <span style={{ background: 'var(--c-accent-light)', color: 'var(--c-accent)', borderRadius: 4, padding: '1px 6px', fontWeight: 800, fontSize: 11 }}>{count}</span>
                            </div>
                          ))}
                        </div>
                      </>
                    )}
                    </>
                    )}
                  </div>
                );
              })()}
            </>
          )}
        </div>

        {/* ── Edit Doctor Modal ── */}
        {clEditDocOpen && (() => {
          const activeDoctorId = clSelectedEntry?.doctor?.id ?? clOtherDocId;
          const saveDocEdit = async () => {
            if (!activeDoctorId) return;
            setClEditDocSaving(true); setClEditDocError('');
            try {
              const body: any = {};
              if (clEditDocSpecialty.trim()) body.specialty = clEditDocSpecialty.trim();
              if (clEditDocPharmacy.trim()) body.pharmacyName = clEditDocPharmacy.trim();
              if (clEditDocAreaId) body.areaId = parseInt(clEditDocAreaId);
              else if (clEditDocAreaName.trim()) body.areaName = clEditDocAreaName.trim();
              const res = await fetch(`/api/doctors/${activeDoctorId}`, {
                method: 'PUT', headers: { 'Content-Type': 'application/json', ...authH() },
                body: JSON.stringify(body),
              });
              if (!res.ok) { const e = await res.json().catch(() => ({})); throw new Error(e.error || 'فشل التحديث'); }
              const updated = await res.json();
              if (clSelectedEntry) {
                setClSelectedEntry((prev: any) => ({
                  ...prev,
                  doctor: {
                    ...prev.doctor,
                    specialty: updated.specialty ?? prev.doctor.specialty,
                    pharmacyName: updated.pharmacyName ?? prev.doctor.pharmacyName,
                    area: updated.area ?? prev.doctor.area,
                    areaId: updated.areaId ?? prev.doctor.areaId,
                  },
                }));
              } else if (clOtherDoc) {
                setClOtherDoc((prev: any) => ({
                  ...prev,
                  specialty: updated.specialty ?? prev.specialty,
                  pharmacyName: updated.pharmacyName ?? prev.pharmacyName,
                  area: updated.area ?? prev.area,
                  areaId: updated.areaId ?? prev.areaId,
                }));
              }
              // Also update missing fields
              const stillMissing: string[] = [];
              if (!updated.specialty) stillMissing.push('specialty');
              if (!updated.pharmacyName) stillMissing.push('pharmacy');
              if (!updated.area?.name) stillMissing.push('area');
              setClMissingFields(stillMissing);
              setClEditDocOpen(false);
            } catch (err: any) {
              setClEditDocError(err.message || 'حدث خطأ');
            } finally {
              setClEditDocSaving(false);
            }
          };
          return (
            <div
              style={{ position: 'fixed', inset: 0, backgroundColor: 'rgba(0,0,0,0.55)', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 1100, padding: '16px' }}
              onClick={e => { if (e.target === e.currentTarget) setClEditDocOpen(false); }}
            >
              <div style={{ background: '#fff', borderRadius: '16px', padding: '22px', width: '100%', maxWidth: '420px', direction: 'rtl', boxShadow: '0 20px 60px rgba(0,0,0,0.3)' }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '18px' }}>
                  <h3 style={{ margin: 0, fontSize: '16px', fontWeight: 700, color: '#111827', display: 'flex', alignItems: 'center', gap: 6 }}><Icon name="edit" size={15} /> تعديل بيانات الطبيب</h3>
                  <button onClick={() => setClEditDocOpen(false)} style={{ background: 'none', border: 'none', fontSize: '20px', cursor: 'pointer', color: '#6b7280', display: 'flex' }}><Icon name="close" size={18} /></button>
                </div>

                {/* Specialty */}
                <div style={{ marginBottom: '12px', position: 'relative' }}>
                  <label style={{ fontSize: '12px', fontWeight: 600, color: '#374151', display: 'flex', alignItems: 'center', gap: 4, marginBottom: '4px' }}><Icon name="navPharmacyAnalysis" size={12} /> الاختصاص</label>
                  <div style={{ position: 'relative' }}>
                    <input type="text" className="form-input" placeholder="اكتب الاختصاص..." value={clEditDocSpecialty} autoComplete="off"
                      onChange={async e => {
                        const v = e.target.value; setClEditDocSpecialty(v);
                        if (!v.trim()) { setClEditDocSpecialtySugg([]); setClEditDocSpecialtyShow(false); return; }
                        try { const r = await fetch(`/api/doctors/specialties?q=${encodeURIComponent(v.trim())}`, { headers: authH() }); const list: string[] = await r.json(); setClEditDocSpecialtySugg(list); setClEditDocSpecialtyShow(list.length > 0); } catch {}
                      }}
                      onFocus={() => { if (clEditDocSpecialtySugg.length > 0) setClEditDocSpecialtyShow(true); }}
                      onBlur={() => setTimeout(() => setClEditDocSpecialtyShow(false), 200)}
                      style={{ width: '100%', boxSizing: 'border-box', paddingLeft: '30px' }}
                    />
                    <button type="button" onMouseDown={e => e.preventDefault()} onClick={async () => {
                      if (clEditDocSpecialtyShow) { setClEditDocSpecialtyShow(false); return; }
                      try { const r = await fetch('/api/doctors/specialties', { headers: authH() }); const list: string[] = await r.json(); setClEditDocSpecialtySugg(list); setClEditDocSpecialtyShow(list.length > 0); } catch {}
                    }} style={{ position: 'absolute', left: '6px', top: '50%', transform: 'translateY(-50%)', background: 'none', border: 'none', cursor: 'pointer', padding: '2px', color: '#9ca3af', fontSize: '10px' }}>▼</button>
                  </div>
                  {clEditDocSpecialtyShow && clEditDocSpecialtySugg.length > 0 && (
                    <div style={{ position: 'absolute', top: '100%', right: 0, left: 0, zIndex: 500, background: '#fff', border: '1px solid #e2e8f0', borderRadius: '8px', boxShadow: '0 4px 16px rgba(0,0,0,0.12)', marginTop: '2px', overflow: 'hidden', maxHeight: '180px', overflowY: 'auto' }}>
                      {clEditDocSpecialtySugg.map((s, i) => (
                        <div key={i} onMouseDown={() => { setClEditDocSpecialty(s); setClEditDocSpecialtyShow(false); }} style={{ padding: '8px 12px', cursor: 'pointer', fontSize: '13px', borderBottom: '1px solid #f1f5f9' }} onMouseEnter={e => (e.currentTarget.style.background = '#f8fafc')} onMouseLeave={e => (e.currentTarget.style.background = '')}>{s}</div>
                      ))}
                    </div>
                  )}
                </div>

                {/* Pharmacy */}
                <div style={{ marginBottom: '12px', position: 'relative' }}>
                  <label style={{ fontSize: '12px', fontWeight: 600, color: '#374151', display: 'flex', alignItems: 'center', gap: 4, marginBottom: '4px' }}><Icon name="pharmacy" size={12} /> اسم الصيدلية</label>
                  <div style={{ position: 'relative' }}>
                    <input type="text" className="form-input" placeholder="اكتب اسم الصيدلية..." value={clEditDocPharmacy} autoComplete="off"
                      onChange={async e => {
                        const v = e.target.value; setClEditDocPharmacy(v);
                        if (!v.trim()) { setClEditDocPharmacySugg([]); setClEditDocPharmacyShow(false); return; }
                        try { const r = await fetch(`/api/doctors/pharmacy-names?q=${encodeURIComponent(v.trim())}`, { headers: authH() }); const list: string[] = await r.json(); setClEditDocPharmacySugg(list); setClEditDocPharmacyShow(list.length > 0); } catch {}
                      }}
                      onFocus={() => { if (clEditDocPharmacySugg.length > 0) setClEditDocPharmacyShow(true); }}
                      onBlur={() => setTimeout(() => setClEditDocPharmacyShow(false), 200)}
                      style={{ width: '100%', boxSizing: 'border-box', paddingLeft: '30px' }}
                    />
                    <button type="button" onMouseDown={e => e.preventDefault()} onClick={async () => {
                      if (clEditDocPharmacyShow) { setClEditDocPharmacyShow(false); return; }
                      try { const r = await fetch('/api/doctors/pharmacy-names', { headers: authH() }); const list: string[] = await r.json(); setClEditDocPharmacySugg(list); setClEditDocPharmacyShow(list.length > 0); } catch {}
                    }} style={{ position: 'absolute', left: '6px', top: '50%', transform: 'translateY(-50%)', background: 'none', border: 'none', cursor: 'pointer', padding: '2px', color: '#9ca3af', fontSize: '10px' }}>▼</button>
                  </div>
                  {clEditDocPharmacyShow && clEditDocPharmacySugg.length > 0 && (
                    <div style={{ position: 'absolute', top: '100%', right: 0, left: 0, zIndex: 500, background: '#fff', border: '1px solid #e2e8f0', borderRadius: '8px', boxShadow: '0 4px 16px rgba(0,0,0,0.12)', marginTop: '2px', overflow: 'hidden', maxHeight: '180px', overflowY: 'auto' }}>
                      {clEditDocPharmacySugg.map((s, i) => (
                        <div key={i} onMouseDown={() => { setClEditDocPharmacy(s); setClEditDocPharmacyShow(false); }} style={{ padding: '8px 12px', cursor: 'pointer', fontSize: '13px', borderBottom: '1px solid #f1f5f9' }} onMouseEnter={e => (e.currentTarget.style.background = '#f8fafc')} onMouseLeave={e => (e.currentTarget.style.background = '')}>{s}</div>
                      ))}
                    </div>
                  )}
                </div>

                {/* Area */}
                <div style={{ marginBottom: '16px', position: 'relative' }}>
                  <label style={{ fontSize: '12px', fontWeight: 600, color: '#374151', display: 'flex', alignItems: 'center', gap: 4, marginBottom: '4px' }}><Icon name="location" size={12} /> المنطقة</label>
                  <input type="text" className="form-input" placeholder="اكتب اسم المنطقة..." value={clEditDocAreaName} autoComplete="off"
                    onChange={e => {
                      const v = e.target.value; setClEditDocAreaName(v); setClEditDocAreaId('');
                      if (!v.trim()) { setClEditDocAreaSugg([]); setClEditDocAreaShow(false); return; }
                      const matches = clAreas.filter((a: any) => a.name.toLowerCase().includes(v.toLowerCase()));
                      setClEditDocAreaSugg(matches.slice(0, 6)); setClEditDocAreaShow(matches.length > 0);
                    }}
                    onFocus={() => { if (clEditDocAreaSugg.length > 0) setClEditDocAreaShow(true); }}
                    onBlur={() => setTimeout(() => setClEditDocAreaShow(false), 200)}
                    style={{ width: '100%', boxSizing: 'border-box' }}
                  />
                  {clEditDocAreaShow && clEditDocAreaSugg.length > 0 && (
                    <div style={{ position: 'absolute', top: '100%', right: 0, left: 0, zIndex: 500, background: '#fff', border: '1px solid #e2e8f0', borderRadius: '8px', boxShadow: '0 4px 16px rgba(0,0,0,0.12)', marginTop: '2px', overflow: 'hidden' }}>
                      {clEditDocAreaSugg.map((a: any) => (
                        <div key={a.id} onMouseDown={() => { setClEditDocAreaName(a.name); setClEditDocAreaId(String(a.id)); setClEditDocAreaShow(false); }} style={{ padding: '8px 12px', cursor: 'pointer', fontSize: '13px', borderBottom: '1px solid #f1f5f9' }} onMouseEnter={e => (e.currentTarget.style.background = '#f8fafc')} onMouseLeave={e => (e.currentTarget.style.background = '')}>{a.name}</div>
                      ))}
                    </div>
                  )}
                </div>

                {clEditDocError && <p style={{ color: 'var(--c-danger)', fontSize: '12px', marginBottom: '10px' }}>{clEditDocError}</p>}
                <div style={{ display: 'flex', gap: '10px', justifyContent: 'flex-end' }}>
                  <button onClick={() => setClEditDocOpen(false)} style={{ padding: '8px 16px', borderRadius: '8px', border: '1px solid #e2e8f0', background: '#fff', cursor: 'pointer', fontSize: '13px' }}>إلغاء</button>
                  <button onClick={saveDocEdit} disabled={clEditDocSaving} style={{ padding: '8px 18px', borderRadius: '8px', border: 'none', background: 'var(--c-danger)', color: '#fff', cursor: 'pointer', fontSize: '13px', fontWeight: 600, opacity: clEditDocSaving ? 0.7 : 1, display: 'flex', alignItems: 'center', gap: 6 }}>{clEditDocSaving ? <><Icon name="loading" size={13} className="icon-spin" /> جاري الحفظ...</> : <><Icon name="check" size={13} /> حفظ</>}</button>
                </div>
              </div>
            </div>
          );
        })()}

        {/* Voice overlay — two-step: reminder panel then recording */}
        {voiceOverlay && (() => {
          // Collect unique target items across all plan entries
          const planItems: string[] = activePlan
            ? [...new Set<string>((activePlan.entries ?? []).flatMap((e: any) =>
                (e.targetItems ?? []).map((ti: any) => String(ti.item?.name ?? '')).filter(Boolean)
              ))]
            : [];
          return (
            <div
              onClick={voiceListening || voiceParsing ? undefined : stopVoice}
              style={{ position: 'fixed', inset: 0, zIndex: 2000, background: 'rgba(0,0,0,0.78)',
                display: 'flex', alignItems: 'center', justifyContent: 'center',
                cursor: voiceListening || voiceParsing ? 'default' : 'pointer' }}
            >
              <div onClick={e => e.stopPropagation()}
                style={{ background: '#fff', borderRadius: '20px', padding: '28px 24px 24px',
                  maxWidth: 360, width: '94%', textAlign: 'center', direction: 'rtl',
                  boxShadow: '0 20px 60px rgba(0,0,0,0.35)' }}
              >
                {/* ── Step 1: Reminder panel (before recording) ── */}
                {voiceReady && !voiceListening && !voiceParsing && (
                  <>
                    <div style={{ fontSize: 44, marginBottom: 8, display: 'flex', justifyContent: 'center', color: 'var(--c-danger)' }}><Icon name="mic" size={44} /></div>
                    <div style={{ fontWeight: 800, fontSize: 16, color: '#111827', marginBottom: 10 }}>نوع الزيارة الصوتية</div>
                    {/* Call type selector */}
                    {!isMarketer && <div style={{ display: 'flex', gap: '8px', marginBottom: 14, justifyContent: 'center' }}>
                      <button
                        onClick={() => setCallType('doctor')}
                        style={{ flex: 1, padding: '8px 12px', borderRadius: '10px', fontSize: 13, fontWeight: 700, cursor: 'pointer',
                          display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 6,
                          border: `2px solid ${callType === 'doctor' ? 'var(--c-accent)' : '#e5e7eb'}`,
                          background: callType === 'doctor' ? 'var(--c-accent-light)' : '#fff',
                          color: callType === 'doctor' ? 'var(--c-accent)' : '#6b7280' }}
                      ><Icon name="doctor" size={14} /> طبيب</button>
                      <button
                        onClick={() => setCallType('pharmacy')}
                        style={{ flex: 1, padding: '8px 12px', borderRadius: '10px', fontSize: 13, fontWeight: 700, cursor: 'pointer',
                          display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 6,
                          border: `2px solid ${callType === 'pharmacy' ? 'var(--c-success)' : '#e5e7eb'}`,
                          background: callType === 'pharmacy' ? 'var(--c-success-bg)' : '#fff',
                          color: callType === 'pharmacy' ? 'var(--c-success)' : '#6b7280' }}
                      ><Icon name="pharmacy" size={14} /> صيدلية</button>
                    </div>}
                    {callType === 'doctor' ? (
                      <>
                        <div style={{ fontSize: 12, color: '#6b7280', marginBottom: 14 }}>اذكر بالترتيب: اسم الطبيب ← الايتم ← النتيجة ← ملاحظات</div>
                        {planItems.length > 0 && (
                          <div style={{ background: 'var(--c-success-bg)', border: '1px solid var(--c-success-border)', borderRadius: '12px',
                            padding: '10px 14px', marginBottom: 16, textAlign: 'right' }}>
                            <div style={{ fontSize: 12, fontWeight: 700, color: 'var(--c-success)', marginBottom: 6, display: 'flex', alignItems: 'center', gap: 4, justifyContent: 'flex-end' }}><Icon name="drug" size={12} /> الايتمات في بلانك:</div>
                            <div style={{ display: 'flex', flexWrap: 'wrap', gap: '6px', justifyContent: 'flex-end' }}>
                              {planItems.map((name, i) => (
                                <span key={i} style={{ background: 'var(--c-success-bg)', color: 'var(--c-success)', borderRadius: '6px',
                                  padding: '3px 10px', fontSize: 12, fontWeight: 600 }}>{name}</span>
                              ))}
                            </div>
                          </div>
                        )}
                      </>
                    ) : (
                      <div style={{ background: 'var(--c-success-bg)', border: '1px solid var(--c-success-border)', borderRadius: '12px',
                        padding: '10px 14px', marginBottom: 16, textAlign: 'right' }}>
                        <div style={{ fontSize: 12, fontWeight: 700, color: 'var(--c-success)', marginBottom: 4, display: 'flex', alignItems: 'center', gap: 4, justifyContent: 'flex-end' }}><Icon name="pharmacy" size={12} /> اذكر بالترتيب لزيارة الصيدلية:</div>
                        <div style={{ fontSize: 12, color: '#374151' }}>اسم الصيدلية ← المنطقة ← الايتمات (مع ملاحظة كل ايتم)</div>
                      </div>
                    )}
                    <button
                      onClick={startRecordingNow}
                      style={{ width: '100%', background: callType === 'pharmacy' ? 'var(--c-success)' : 'var(--c-warning)', color: '#fff', border: 'none',
                        borderRadius: '10px', padding: '11px', fontSize: 15, fontWeight: 800, cursor: 'pointer',
                        marginBottom: 8, display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 6 }}
                    >
                      <Icon name="mic" size={16} /> ابدأ التسجيل
                    </button>
                    <button onClick={stopVoice}
                      style={{ width: '100%', background: '#f1f5f9', color: '#374151', border: 'none',
                        borderRadius: '10px', padding: '9px', fontSize: 13, cursor: 'pointer' }}
                    >
                      إلغاء
                    </button>
                  </>
                )}

                {/* ── Step 2: Recording in progress ── */}
                {voiceListening && !voiceParsing && (
                  <>
                    <div style={{ fontSize: 52, marginBottom: 8, animation: 'clGpsPulse 1.2s ease-in-out infinite', color: 'var(--c-danger)', display: 'flex', justifyContent: 'center' }}><Icon name="mic" size={52} /></div>
                    <div style={{ fontWeight: 800, fontSize: 17, color: '#111827', marginBottom: 4 }}>{callType === 'pharmacy' ? 'جاري تسجيل زيارة صيدلية...' : 'جاري التسجيل...'}</div>
                    {callType === 'doctor' && planItems.length > 0 && (
                      <div style={{ display: 'flex', flexWrap: 'wrap', gap: '5px', justifyContent: 'center',
                        marginBottom: 14 }}>
                        {planItems.map((name, i) => (
                          <span key={i} style={{ background: 'var(--c-warning-bg)', color: 'var(--c-warning)', borderRadius: '6px',
                            padding: '2px 8px', fontSize: 11, fontWeight: 600 }}>{name}</span>
                        ))}
                      </div>
                    )}
                    <p style={{ fontSize: 12, color: '#6b7280', margin: '0 0 14px' }}>
                      {callType === 'pharmacy'
                        ? 'اذكر: الصيدلية ← المنطقة ← الايتمات ← الملاحظات'
                        : 'اذكر: الطبيب ← الايتم ← النتيجة ← ملاحظات'}
                    </p>
                    <button onClick={stopVoice}
                      style={{ background: 'var(--c-danger)', color: '#fff', border: 'none', borderRadius: '10px',
                        padding: '10px 32px', fontSize: 14, fontWeight: 700, cursor: 'pointer' }}
                    >
                      ⏹ إيقاف التسجيل
                    </button>
                  </>
                )}

                {/* ── Parsing / loading ── */}
                {voiceParsing && (
                  <>
                    <div style={{ fontSize: 52, marginBottom: 8, display: 'flex', justifyContent: 'center' }}><Icon name="loading" size={52} className="icon-spin" /></div>
                    <div style={{ fontWeight: 700, fontSize: 16, color: '#111827' }}>جاري تحليل الكلام...</div>
                  </>
                )}

                {voiceError && (
                  <div style={{ marginTop: 14, textAlign: 'center' }}>
                    <p style={{ fontSize: 13, color: 'var(--c-danger)', marginBottom: 12, display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 6 }}><Icon name="warning" size={14} /> {voiceError}</p>
                    <div style={{ display: 'flex', gap: 8, justifyContent: 'center' }}>
                      <button
                        onClick={() => { setVoiceError(''); setVoiceReady(true); }}
                        style={{ background: 'var(--c-warning)', color: '#fff', border: 'none', borderRadius: '8px', padding: '8px 20px', fontSize: 13, fontWeight: 700, cursor: 'pointer', display: 'flex', alignItems: 'center', gap: 6 }}
                      ><Icon name="mic" size={14} /> حاول مجدداً</button>
                      <button
                        onClick={stopVoice}
                        style={{ background: '#f1f5f9', color: '#374151', border: '1px solid #e2e8f0', borderRadius: '8px', padding: '8px 16px', fontSize: 13, cursor: 'pointer' }}
                      >إغلاق</button>
                    </div>
                  </div>
                )}
              </div>
            </div>
          );
        })()}

        {showMap && callsData && (
          <DailyCallsMap
            visits={callsData.visits}
            onClose={() => setShowMap(false)}
            onShowRoute={() => setTrackingMapRepId(0)}
          />
        )}
        {mapSingleVisit && (
          <DailyCallsMap visits={[mapSingleVisit]} onClose={() => setMapSingleVisit(null)} />
        )}

        {/* ── Rep Tracking Map Modal (sci-rep own view) ── */}
        {trackingMapRepId !== null && (
          <Suspense fallback={null}>
            <RepTrackingMap
              repId={0}
              repName={user?.displayName || user?.username || 'أنا'}
              date={callsDateFrom}
              visitMarkers={(callsData?.visits || [])
                .filter(v => v.latitude != null)
                .map(v => ({
                  lat:   v.latitude as number,
                  lng:   v.longitude as number,
                  label: v.doctor?.name || 'زيارة',
                  time:  new Date(v.visitDate).toLocaleTimeString('ar-IQ-u-nu-latn', { hour: '2-digit', minute: '2-digit' }),
                }))
              }
              onClose={() => setTrackingMapRepId(null)}
              onBack={() => setShowMap(true)}
            />
          </Suspense>
        )}

        {/* ── Quick Call Log Modal ── */}
        {showCallLog && (
          <div
            style={{ position: 'fixed', inset: 0, backgroundColor: 'rgba(0,0,0,0.55)', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 1000, padding: '16px' }}
            onClick={e => { if (e.target === e.currentTarget) setShowCallLog(false); }}
          >
            <div style={{ background: '#fff', borderRadius: '16px', padding: '24px', width: '100%', maxWidth: '500px', direction: 'rtl', boxShadow: '0 20px 60px rgba(0,0,0,0.3)', maxHeight: '92vh', overflowY: 'auto' }}>

              {/* Header */}
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '20px' }}>
                <h3 style={{ margin: 0, fontSize: '18px', fontWeight: 700, color: '#111827', display: 'flex', alignItems: 'center', gap: 8 }}>
                  {callType === 'pharmacy' ? <><Icon name="pharmacy" size={17} /> تسجيل زيارة صيدلية</> : <><Icon name="edit" size={17} /> تسجيل زيارة طبيب</>}
                </h3>
                {/* Date / time / GPS */}
                <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                  <div style={{ textAlign: 'left', lineHeight: 1.3 }}>
                    <div style={{ fontSize: '11px', color: '#6b7280', whiteSpace: 'nowrap' }}>
                      {new Date().toLocaleDateString('ar-IQ-u-nu-latn', { weekday: 'short', year: 'numeric', month: 'numeric', day: 'numeric' })}
                    </div>
                    <div style={{ fontSize: '13px', fontWeight: 600, color: '#374151', fontVariantNumeric: 'tabular-nums', whiteSpace: 'nowrap' }}>{clNow}</div>
                  </div>
                  {/* GPS status widget — tap to retry */}
                  <div
                    onClick={() => { if (clGpsStatus !== 'got') startGpsCapture(); }}
                    title={
                      clGpsStatus === 'got'
                        ? `تم تحديد الموقع${clAccuracy !== null ? ` ±${clAccuracy}م` : ''}`
                        : clGpsStatus === 'getting' ? 'جاري تحديد الموقع...'
                        : 'فشل GPS — اضغط للإعادة'
                    }
                    style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: '2px',
                      cursor: clGpsStatus !== 'got' ? 'pointer' : 'default', userSelect: 'none', flexShrink: 0 }}
                  >
                    {/* Ripple dot */}
                    <div style={{ position: 'relative', width: 22, height: 22, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
                      {(clGpsStatus === 'got' || clGpsStatus === 'getting') && (
                        <div
                          className="gps-ripple"
                          style={{
                            background: clGpsStatus === 'got' ? 'var(--c-success)' : 'var(--c-warning)',
                            animation: 'gpsRipple 1.6s ease-out infinite',
                          }}
                        />
                      )}
                      <div style={{
                        width: 12, height: 12, borderRadius: '50%', position: 'relative', zIndex: 1, flexShrink: 0,
                        background: clGpsStatus === 'got' ? 'var(--c-success)' : clGpsStatus === 'getting' ? 'var(--c-warning)' : 'var(--c-danger)',
                        animation: clGpsStatus === 'getting' ? 'clGpsPulse 1s ease-in-out infinite' : 'none',
                      }} />
                    </div>
                    {/* Status label */}
                    <span style={{ fontSize: '9px', fontWeight: 700, whiteSpace: 'nowrap', lineHeight: 1,
                      color: clGpsStatus === 'got' ? 'var(--c-success)' : clGpsStatus === 'getting' ? 'var(--c-warning)' : 'var(--c-danger)' }}>
                      {clGpsStatus === 'got'
                        ? (clAccuracy !== null ? `±${clAccuracy}م` : <><Icon name="check" size={9} /> محدَّد</>)
                        : clGpsStatus === 'getting' ? 'جاري...'
                        : <><Icon name="close" size={9} /> موقع</>}
                    </span>
                    {/* Still refining hint — a tighter reading may still arrive */}
                    {clGpsStatus === 'got' && clGpsRefining && clAccuracy !== null && clAccuracy > 15 && (
                      <span style={{ fontSize: '8px', fontWeight: 600, color: 'var(--c-warning)', whiteSpace: 'nowrap', lineHeight: 1 }}>
                        ↓ يحسّن…
                      </span>
                    )}
                  </div>
                  <button onClick={() => { clearInterval(clTimerRef.current); stopGpsWatch(); setShowCallLog(false); }} style={{ background: 'none', border: 'none', fontSize: '22px', cursor: 'pointer', color: '#6b7280', lineHeight: 1, padding: '0 4px', display: 'flex' }}><Icon name="close" size={18} /></button>
                </div>
              </div>

              {/* Plan info */}
              {activePlan && callType === 'doctor' && (
                <div style={{ background: 'var(--c-success-bg)', border: '1px solid var(--c-success-border)', borderRadius: '8px', padding: '8px 12px', marginBottom: '16px', fontSize: '13px', color: 'var(--c-success)', display: 'flex', alignItems: 'center', gap: 6 }}>
                  <Icon name="navMonthlyPlans" size={14} /> البلان: شهر {activePlan.month}/{activePlan.year} — {activePlan.entries?.length ?? 0} طبيب
                </div>
              )}

              {/* HTTP warning — GPS blocked on plain HTTP */}
              {isInsecureHttp && (
                <div style={{ background: 'var(--c-danger-bg)', border: '1.5px solid var(--c-danger-border)', borderRadius: '8px', padding: '10px 12px', marginBottom: '14px', fontSize: '12px', color: 'var(--c-danger)', display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '8px', flexWrap: 'wrap' }}>
                  <span style={{ display: 'flex', alignItems: 'center', gap: 5 }}><Icon name="warning" size={13} /> GPS لا يعمل على HTTP — استخدم الرابط الآمن للهاتف</span>
                  <a href="https://ordine-sales.up.railway.app" target="_blank" rel="noopener noreferrer"
                    style={{ background: 'var(--c-success)', color: '#fff', borderRadius: '6px', padding: '4px 10px', fontSize: '12px', fontWeight: 700, textDecoration: 'none', whiteSpace: 'nowrap', display: 'flex', alignItems: 'center', gap: 5 }}>
                    <Icon name="link" size={12} /> فتح الرابط الآمن
                  </a>
                </div>
              )}

              {/* ── Call Type Tabs ── */}
              {!isMarketer && <div style={{ display: 'flex', gap: '6px', marginBottom: '18px' }}>
                <button
                  onClick={() => setCallType('doctor')}
                  style={{ flex: 1, padding: '9px 10px', borderRadius: '10px', fontSize: '13px', fontWeight: 700, cursor: 'pointer',
                    display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 6,
                    border: `2px solid ${callType === 'doctor' ? 'var(--c-accent)' : '#e5e7eb'}`,
                    background: callType === 'doctor' ? 'var(--c-accent-light)' : '#f9fafb',
                    color: callType === 'doctor' ? 'var(--c-accent)' : '#6b7280' }}
                ><Icon name="doctor" size={15} /> زيارة طبيب</button>
                <button
                  onClick={() => setCallType('pharmacy')}
                  style={{ flex: 1, padding: '9px 10px', borderRadius: '10px', fontSize: '13px', fontWeight: 700, cursor: 'pointer',
                    display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 6,
                    border: `2px solid ${callType === 'pharmacy' ? 'var(--c-success)' : '#e5e7eb'}`,
                    background: callType === 'pharmacy' ? 'var(--c-success-bg)' : '#f9fafb',
                    color: callType === 'pharmacy' ? 'var(--c-success)' : '#6b7280' }}
                ><Icon name="pharmacy" size={15} /> زيارة صيدلية</button>
              </div>}

              {/* ── Pharmacy Form ─────────────────────────────── */}
              {callType === 'pharmacy' && (
                <div>
                  {/* Pharmacy Name with autocomplete */}
                  <div style={{ marginBottom: '14px' }}>
                    <label style={{ fontSize: '13px', fontWeight: 600, color: '#374151', display: 'flex', alignItems: 'center', gap: 5, marginBottom: '6px' }}>
                      <Icon name="pharmacy" size={13} /> اسم الصيدلية <span style={{ color: 'var(--c-danger)' }}>*</span>
                      {clPharmacyIsNew && clPharmacyName.trim() && (
                        <span style={{ marginRight: '8px', fontSize: '11px', background: 'var(--c-warning-bg)', color: 'var(--c-warning)', borderRadius: '6px', padding: '2px 8px', fontWeight: 700 }}>جديد</span>
                      )}
                      {!clPharmacyIsNew && clPharmacyName.trim() && (
                        <span style={{ marginRight: '8px', fontSize: '11px', background: 'var(--c-success-bg)', color: 'var(--c-success)', borderRadius: '6px', padding: '2px 8px', fontWeight: 700, display: 'inline-flex', alignItems: 'center', gap: 3 }}><Icon name="check" size={10} /> موجود</span>
                      )}
                    </label>
                    <div style={{ position: 'relative' }}>
                      <input
                        type="text"
                        className="form-input"
                        placeholder="اكتب اسم الصيدلية..."
                        value={clPharmacyName}
                        autoComplete="off"
                        onChange={async e => {
                          const val = e.target.value;
                          setClPharmacyName(val);
                          if (!val.trim()) {
                            setClPharmacyNameSugg([]); setClPharmacyNameShowSugg(false); setClPharmacyIsNew(false);
                            return;
                          }
                          try {
                            const r = await fetch(`/api/pharmacies/suggestions?q=${encodeURIComponent(val.trim())}`, { headers: authH() });
                            const names: string[] = await r.json();
                            setClPharmacyNameSugg(names);
                            setClPharmacyNameShowSugg(names.length > 0);
                            const exactMatch = names.some(n => n.toLowerCase() === val.trim().toLowerCase());
                            setClPharmacyIsNew(!exactMatch);
                          } catch {
                            setClPharmacyNameSugg([]); setClPharmacyIsNew(true);
                          }
                        }}
                        onFocus={() => { if (clPharmacyNameSugg.length > 0) setClPharmacyNameShowSugg(true); }}
                        onBlur={async e => {
                          setTimeout(() => setClPharmacyNameShowSugg(false), 200);
                          const name = e.target.value.trim();
                          if (!name || clPharmacyAreaId || clPharmacyAreaName) return;
                          try {
                            const r = await fetch(`/api/pharmacy-area-lookup?name=${encodeURIComponent(name)}`, { headers: authH() });
                            const data = await r.json();
                            if (data.areaId) { setClPharmacyAreaId(String(data.areaId)); setClPharmacyAreaName(data.areaName); }
                          } catch {}
                        }}
                        style={{ width: '100%', boxSizing: 'border-box' }}
                      />
                      {clPharmacyNameShowSugg && clPharmacyNameSugg.length > 0 && (
                        <div
                          style={{ position: 'absolute', top: '100%', right: 0, left: 0, zIndex: 400, background: '#fff', border: '1px solid #e2e8f0', borderRadius: '8px', boxShadow: '0 4px 16px rgba(0,0,0,0.14)', marginTop: '2px', maxHeight: '200px', overflowY: 'auto', touchAction: 'pan-y', overscrollBehavior: 'contain' }}
                          onMouseDown={e => e.preventDefault()}
                        >
                          {clPharmacyNameSugg.map((name, i) => (
                            <div
                              key={i}
                              onClick={async e => {
                                e.stopPropagation();
                                setClPharmacyName(name);
                                setClPharmacyIsNew(false);
                                setClPharmacyNameShowSugg(false);
                                if (!clPharmacyAreaId && !clPharmacyAreaName) {
                                  try {
                                    const r = await fetch(`/api/pharmacy-area-lookup?name=${encodeURIComponent(name)}`, { headers: authH() });
                                    const data = await r.json();
                                    if (data.areaId) { setClPharmacyAreaId(String(data.areaId)); setClPharmacyAreaName(data.areaName); }
                                  } catch {}
                                }
                              }}
                              style={{ padding: '9px 12px', cursor: 'pointer', borderBottom: '1px solid #f1f5f9', fontSize: '13px', color: '#111827', display: 'flex', alignItems: 'center', gap: '6px' }}
                              onMouseEnter={e => (e.currentTarget.style.background = '#f8fafc')}
                              onMouseLeave={e => (e.currentTarget.style.background = '')}
                            >
                              <Icon name="check" size={11} style={{ color: 'var(--c-success)' }} /> {name}
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                  </div>
                  {/* Area */}
                  <div style={{ marginBottom: '14px' }}>
                    <label style={{ fontSize: '13px', fontWeight: 600, color: '#374151', display: 'flex', alignItems: 'center', gap: 4, marginBottom: '6px' }}><Icon name="location" size={13} /> المنطقة</label>
                    <div style={{ position: 'relative' }}>
                      <input
                        type="text"
                        className="form-input"
                        placeholder="اكتب اسم المنطقة..."
                        value={clPharmacyAreaName}
                        autoComplete="off"
                        onChange={e => {
                          const v = e.target.value;
                          setClPharmacyAreaName(v);
                          setClPharmacyAreaId('');
                          if (v.trim()) {
                            const lv = v.toLowerCase();
                            const sugg = clAreas.filter((a: any) => a.name.toLowerCase().includes(lv)).slice(0, 8);
                            setClPharmacyAreaSugg(sugg);
                            setClPharmacyAreaShowSugg(true);
                          } else {
                            setClPharmacyAreaSugg([]);
                            setClPharmacyAreaShowSugg(false);
                          }
                        }}
                        onBlur={() => setTimeout(() => setClPharmacyAreaShowSugg(false), 200)}
                        onFocus={() => { if (clPharmacyAreaSugg.length > 0) setClPharmacyAreaShowSugg(true); }}
                        style={{ width: '100%', boxSizing: 'border-box', fontSize: '13px', paddingLeft: clPharmacyAreaId ? '28px' : undefined }}
                      />
                      {clPharmacyAreaId && (
                        <span style={{ position: 'absolute', left: '8px', top: '50%', transform: 'translateY(-50%)', fontSize: '11px', color: 'var(--c-success)', fontWeight: 700, display: 'flex' }}><Icon name="check" size={11} /></span>
                      )}
                      {clPharmacyAreaShowSugg && clPharmacyAreaSugg.length > 0 && (
                        <div style={{ position: 'absolute', top: '100%', right: 0, left: 0, zIndex: 300, background: '#fff', border: '1px solid #e2e8f0', borderRadius: '8px', boxShadow: '0 4px 16px rgba(0,0,0,0.12)', marginTop: '2px', overflow: 'hidden' }}>
                          {clPharmacyAreaSugg.map((a: any) => (
                            <div
                              key={a.id}
                              onMouseDown={() => { setClPharmacyAreaName(a.name); setClPharmacyAreaId(String(a.id)); setClPharmacyAreaShowSugg(false); }}
                              style={{ padding: '8px 12px', cursor: 'pointer', borderBottom: '1px solid #f1f5f9', fontSize: '13px', color: '#111827' }}
                              onMouseEnter={e => (e.currentTarget.style.background = '#f8fafc')}
                              onMouseLeave={e => (e.currentTarget.style.background = '')}
                            >{a.name}</div>
                          ))}
                        </div>
                      )}
                    </div>
                  </div>
                  {/* Items list */}
                  <div style={{ marginBottom: '14px' }}>
                    <label style={{ fontSize: '13px', fontWeight: 600, color: '#374151', display: 'flex', alignItems: 'center', gap: 4, marginBottom: '8px' }}><Icon name="drug" size={13} /> الايتمات <span style={{ color: 'var(--c-danger)' }}>*</span></label>
                    {clPharmacyItems.map((pit, idx) => (
                      <div key={pit.tempId} style={{ border: '1px solid #e5e7eb', borderRadius: '10px', padding: '10px 12px', marginBottom: '8px', background: '#fafafa', position: 'relative' }}>
                        {/* Item search */}
                        <div style={{ position: 'relative', marginBottom: '6px' }}>
                          <input
                            ref={el => { if (el) pharmItemInputRefs.current.set(pit.tempId, el); else pharmItemInputRefs.current.delete(pit.tempId); }}
                            type="text"
                            className="form-input"
                            placeholder="ابحث باسم الايتم..."
                            value={pit.itemName}
                            autoComplete="off"
                            onChange={e => {
                              const v = e.target.value;
                              setClPharmacyItems(prev => prev.map(p => p.tempId === pit.tempId ? { ...p, itemName: v, itemId: '' } : p));
                              if (!v.trim()) {
                                setClPharmacyItems(prev => prev.map(p => p.tempId === pit.tempId ? { ...p, sugg: [], showSugg: false } : p));
                                return;
                              }
                              const lv = v.toLowerCase();
                              const matches = clAllItems.filter((i: any) => i.name.toLowerCase().includes(lv));
                              setClPharmacyItems(prev => prev.map(p => p.tempId === pit.tempId ? { ...p, sugg: matches, showSugg: true } : p));
                            }}
                            onClick={() => { if (pit.showSugg) setClPharmacyItems(prev => prev.map(p => p.tempId === pit.tempId ? { ...p, showSugg: false } : p)); }}
                            onFocus={() => { if (pit.sugg.length > 0) setClPharmacyItems(prev => prev.map(p => p.tempId === pit.tempId ? { ...p, showSugg: true } : p)); }}
                            style={{ width: '100%', boxSizing: 'border-box', fontSize: '13px', paddingLeft: '38px' }}
                          />
                          {/* Arrow button inside input on the left */}
                          <button
                            type="button"
                            onPointerDown={e => e.stopPropagation()}
                            onClick={() => {
                              if (pit.showSugg) {
                                setClPharmacyItems(prev => prev.map(p => p.tempId === pit.tempId ? { ...p, showSugg: false } : p));
                                return;
                              }
                              const showAll = (items: any[]) => {
                                const lv = pit.itemName.toLowerCase();
                                const filtered = lv ? items.filter((i: any) => i.name.toLowerCase().includes(lv)) : items;
                                setClPharmacyItems(prev => prev.map(p => p.tempId === pit.tempId ? { ...p, sugg: filtered, showSugg: true } : p));
                              };
                              // Always fetch fresh — a cached clAllItems from earlier in the
                              // session can be stale (company/catalog assignment changes).
                              fetch('/api/items', { headers: authH() })
                                .then(r => r.json())
                                .then(json => {
                                  const items = Array.isArray(json.data) ? json.data : [];
                                  setClAllItems(items);
                                  showAll(items);
                                })
                                .catch(() => {});
                            }}
                            style={{
                              position: 'absolute', left: '5px', top: '50%', transform: 'translateY(-50%)',
                              background: 'var(--c-accent-light)', border: '1px solid #bfdbfe', borderRadius: '5px',
                              color: 'var(--c-accent)', fontSize: '14px', fontWeight: 700, cursor: 'pointer',
                              padding: '2px 7px', lineHeight: '1.4', touchAction: 'none', zIndex: 2,
                            }}
                            title="اختر ايتم من القائمة"
                          ><Icon name="chevronLeft" size={13} /></button>
                          {pit.itemId && (
                            <span style={{ position: 'absolute', right: '8px', top: '50%', transform: 'translateY(-50%)', fontSize: '11px', color: 'var(--c-success)', fontWeight: 700, display: 'flex' }}><Icon name="check" size={11} /></span>
                          )}
                          {pit.showSugg && pit.sugg.length > 0 && (
                            <>
                              <div
                                style={{ position: 'fixed', inset: 0, zIndex: 299 }}
                                onClick={() => setClPharmacyItems(prev => prev.map(p => p.tempId === pit.tempId ? { ...p, showSugg: false } : p))}
                              />
                              <div
                                style={{ position: 'absolute', top: '100%', right: 0, left: 0, zIndex: 300, background: '#fff', border: '1px solid #e2e8f0', borderRadius: '8px', boxShadow: '0 4px 16px rgba(0,0,0,0.12)', marginTop: '2px', maxHeight: '200px', overflowY: 'auto', touchAction: 'pan-y', overscrollBehavior: 'contain' }}
                              >
                                {pit.sugg.map((item: any) => (
                                  <div
                                    key={item.id}
                                    onClick={e => { e.stopPropagation(); setClPharmacyItems(prev => prev.map(p => p.tempId === pit.tempId ? { ...p, itemId: String(item.id), itemName: item.name, sugg: [], showSugg: false } : p)); }}
                                    style={{ padding: '8px 12px', cursor: 'pointer', borderBottom: '1px solid #f1f5f9', fontSize: '13px', color: '#111827' }}
                                    onMouseEnter={e => (e.currentTarget.style.background = '#f8fafc')}
                                    onMouseLeave={e => (e.currentTarget.style.background = '')}
                                  >
                                    {item.name}
                                  </div>
                                ))}
                              </div>
                            </>
                          )}
                        </div>
                        {/* Per-item notes */}
                        <input
                          type="text"
                          className="form-input"
                          placeholder="ملاحظات هذا الايتم (اختياري)..."
                          value={pit.notes}
                          onChange={e => setClPharmacyItems(prev => prev.map(p => p.tempId === pit.tempId ? { ...p, notes: e.target.value } : p))}
                          style={{ width: '100%', boxSizing: 'border-box', fontSize: '12px' }}
                        />
                        {/* Remove button (only if more than 1 item) */}
                        {clPharmacyItems.length > 1 && (
                          <button
                            onClick={() => setClPharmacyItems(prev => prev.filter(p => p.tempId !== pit.tempId))}
                            style={{ position: 'absolute', top: '6px', left: '8px', background: 'none', border: 'none', fontSize: '16px', cursor: 'pointer', color: 'var(--c-danger)', lineHeight: 1, padding: 0, display: 'flex' }}
                            title="حذف الايتم"
                          ><Icon name="delete" size={14} /></button>
                        )}
                      </div>
                    ))}
                    <button
                      onClick={() => {
                        const newId = clPharmacyItemCounter.current++;
                        setClPharmacyItems(prev => [...prev, { tempId: newId, itemId: '', itemName: '', notes: '', showSugg: false, sugg: [] }]);
                      }}
                      style={{ fontSize: '13px', color: 'var(--c-success)', background: 'none', border: '1px dashed var(--c-success-border)', borderRadius: '8px', padding: '6px 14px', cursor: 'pointer', width: '100%', display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 5 }}
                    >
                      <Icon name="add" size={13} /> إضافة ايتم آخر
                    </button>
                  </div>
                  {/* General notes */}
                  <div style={{ marginBottom: '18px' }}>
                    <label style={{ fontSize: '13px', fontWeight: 600, color: '#374151', display: 'flex', alignItems: 'center', gap: 4, marginBottom: '6px' }}><Icon name="edit" size={13} /> ملاحظات عامة</label>
                    <textarea
                      className="form-input"
                      placeholder="ملاحظات الزيارة..."
                      value={clNotes}
                      onChange={e => setClNotes(e.target.value)}
                      rows={2}
                      style={{ width: '100%', boxSizing: 'border-box', resize: 'vertical', fontSize: '13px' }}
                    />
                  </div>
                </div>
              )}

              {/* ── Doctor Form (shown when callType === 'doctor') ── */}
              {callType === 'doctor' && (
                <div>

              {/* Doctor Name */}
              <div style={{ marginBottom: '16px', position: 'relative' }}>
                <label style={{ fontSize: '13px', fontWeight: 600, color: '#374151', display: 'flex', alignItems: 'center', gap: 5, marginBottom: '6px' }}>
                  <Icon name="doctor" size={13} /> اسم الطبيب <span style={{ color: 'var(--c-danger)' }}>*</span>
                </label>
                <input
                  type="text"
                  className="form-input"
                  placeholder="اكتب اسم الطبيب للبحث..."
                  value={clDoctor}
                  onChange={e => handleClDoctorChange(e.target.value)}
                  onBlur={() => { setTimeout(() => { setClShowSugg(false); if (!clSelectedEntry && clDoctor.trim()) detectNotInPlan(); }, 200); }}
                  onFocus={() => { if (clSuggestions.length > 0) setClShowSugg(true); }}
                  style={{ width: '100%', boxSizing: 'border-box' }}
                  autoComplete="off"
                />
                {/* Autocomplete dropdown */}
                {clShowSugg && clSuggestions.length > 0 && (
                  <div style={{ position: 'absolute', top: '100%', right: 0, left: 0, zIndex: 200, background: '#fff', border: '1px solid #e2e8f0', borderRadius: '8px', boxShadow: '0 4px 16px rgba(0,0,0,0.12)', marginTop: '4px', overflow: 'hidden' }}>
                    {[...clSuggestions].sort((a: any, b: any) => (a._inPlan === b._inPlan ? 0 : a._inPlan ? -1 : 1)).map((entry: any) => (
                      <div
                        key={entry.doctor?.id ?? entry.id}
                        onMouseDown={() => selectClEntry(entry)}
                        style={{ padding: '10px 14px', cursor: 'pointer', borderBottom: '1px solid #f1f5f9' }}
                        onMouseEnter={e => (e.currentTarget.style.background = '#f8fafc')}
                        onMouseLeave={e => (e.currentTarget.style.background = '')}
                      >
                        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: '8px' }}>
                          <div>
                            <div style={{ fontWeight: 600, fontSize: '14px', color: '#111827' }}>{entry.doctor.name}</div>
                            {entry.doctor.specialty && <div style={{ fontSize: '12px', color: '#6b7280' }}>{entry.doctor.specialty}</div>}
                            {(entry.doctor.pharmacyName || entry.doctor.area?.name) && (
                              <div style={{ fontSize: '11px', color: '#9ca3af' }}>
                                {[entry.doctor.pharmacyName, entry.doctor.area?.name].filter(Boolean).join(' — ')}
                              </div>
                            )}
                          </div>
                          {entry._inPlan
                            ? <span style={{ fontSize: '10px', background: 'var(--c-success-bg)', color: 'var(--c-success)', padding: '2px 7px', borderRadius: '4px', whiteSpace: 'nowrap', flexShrink: 0, display: 'inline-flex', alignItems: 'center', gap: 3 }}><Icon name="check" size={10} /> في البلان</span>
                            : <span style={{ fontSize: '10px', background: 'var(--c-warning-bg)', color: 'var(--c-warning)', padding: '2px 7px', borderRadius: '4px', whiteSpace: 'nowrap', flexShrink: 0 }}>خارج البلان</span>
                          }
                        </div>
                      </div>
                    ))}
                  </div>
                )}
                {/* Selected doctor badge */}
                {clSelectedEntry && (
                  <div style={{ marginTop: '6px', display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
                    <span style={{ background: 'var(--c-success-bg)', color: 'var(--c-success)', borderRadius: '6px', padding: '3px 10px', fontSize: '12px', fontWeight: 600, display: 'inline-flex', alignItems: 'center', gap: 4 }}><Icon name="check" size={11} /> في البلان</span>
                    {clSelectedEntry.doctor.specialty && <span style={{ fontSize: '12px', color: '#6b7280' }}>{clSelectedEntry.doctor.specialty}</span>}
                    {(clSelectedEntry.doctor.pharmacyName || clSelectedEntry.doctor.area?.name) && (
                      <span style={{ fontSize: '12px', color: '#9ca3af' }}>
                        {[clSelectedEntry.doctor.pharmacyName, clSelectedEntry.doctor.area?.name].filter(Boolean).join(' — ')}
                      </span>
                    )}
                    <button
                      type="button"
                      onClick={() => {
                        const d = clSelectedEntry.doctor;
                        setClEditDocSpecialty(d.specialty || '');
                        setClEditDocPharmacy(d.pharmacyName || '');
                        setClEditDocAreaId(d.areaId ? String(d.areaId) : '');
                        setClEditDocAreaName(d.area?.name || '');
                        setClEditDocError(''); setClEditDocOpen(true);
                      }}
                      style={{ fontSize: '11px', background: '#f1f5f9', border: '1px solid #e2e8f0', borderRadius: '5px', padding: '2px 8px', cursor: 'pointer', color: '#374151', display: 'inline-flex', alignItems: 'center', gap: 3 }}
                    ><Icon name="edit" size={11} /> تعديل</button>
                  </div>
                )}
              </div>

              {/* Not-in-plan: catalog doctor found — show their details */}
              {clNotInPlan && clOtherDoc && (
                <div style={{ background: 'var(--c-warning-bg)', border: '1px solid var(--c-warning-border)', borderRadius: '8px', padding: '10px 14px', fontSize: '13px', color: 'var(--c-warning)', marginBottom: '16px' }}>
                  <div style={{ fontWeight: 600, marginBottom: '6px', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                    <span style={{ display: 'flex', alignItems: 'center', gap: 5 }}><Icon name="warning" size={13} /> الطبيب خارج البلان — سيُضاف تلقائياً عند التسجيل</span>
                    <button
                      type="button"
                      onClick={() => {
                        setClEditDocSpecialty(clOtherDoc.specialty || '');
                        setClEditDocPharmacy(clOtherDoc.pharmacyName || '');
                        setClEditDocAreaId(clOtherDoc.areaId ? String(clOtherDoc.areaId) : '');
                        setClEditDocAreaName(clOtherDoc.area?.name || '');
                        setClEditDocError(''); setClEditDocOpen(true);
                      }}
                      style={{ fontSize: '11px', background: '#fff', border: '1px solid var(--c-warning-border)', borderRadius: '5px', padding: '2px 8px', cursor: 'pointer', color: 'var(--c-warning)', display: 'inline-flex', alignItems: 'center', gap: 3 }}
                    ><Icon name="edit" size={11} /> تعديل</button>
                  </div>
                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: '10px', color: '#374151', fontSize: '12px' }}>
                    {clOtherDoc.specialty && (
                      <span style={{ background: '#fff', border: '1px solid #e5e7eb', borderRadius: '5px', padding: '2px 8px' }}>🔬 {clOtherDoc.specialty}</span>
                    )}
                    {clOtherDoc.pharmacyName && (
                      <span style={{ background: '#fff', border: '1px solid #e5e7eb', borderRadius: '5px', padding: '2px 8px' }}>🏪 {clOtherDoc.pharmacyName}</span>
                    )}
                    {clOtherDoc.area?.name && (
                      <span style={{ background: '#fff', border: '1px solid #e5e7eb', borderRadius: '5px', padding: '2px 8px' }}>📍 {clOtherDoc.area.name}</span>
                    )}
                  </div>
                </div>
              )}

              {/* ── "هل تقصد؟" block — shown after voice input when partial match found ── */}
              {clDidYouMean && (
                <div style={{ background: 'var(--c-accent-light)', border: '1px solid #93c5fd', borderRadius: '8px', padding: '12px 14px', marginBottom: '16px', display: 'flex', alignItems: 'center', gap: '12px', flexWrap: 'wrap' }}>
                  <span style={{ fontSize: '18px', display: 'flex' }}><Icon name="search" size={18} /></span>
                  <span style={{ fontSize: '13px', color: '#1e3a5f', flex: 1 }}>
                    هل تقصد <strong style={{ color: 'var(--c-accent)' }}>{clDidYouMean.candidate.doctor.name}</strong>؟
                    {clDidYouMean.candidate.doctor.specialty && <span style={{ color: '#6b7280', marginRight: '6px', fontSize: '12px' }}> — {clDidYouMean.candidate.doctor.specialty}</span>}
                  </span>
                  <div style={{ display: 'flex', gap: '8px' }}>
                    <button
                      type="button"
                      onMouseDown={() => selectClEntry(clDidYouMean.candidate)}
                      style={{ background: 'var(--c-accent)', color: '#fff', border: 'none', borderRadius: '6px', padding: '5px 14px', fontSize: '13px', cursor: 'pointer', fontWeight: 600, display: 'flex', alignItems: 'center', gap: 4 }}
                    >نعم <Icon name="check" size={12} /></button>
                    <button
                      type="button"
                      onMouseDown={() => { setClDidYouMean(null); setClManualMode(true); setClNotInPlan(true); setClMissingFields(['specialty','pharmacy','area']); }}
                      style={{ background: '#f1f5f9', color: '#374151', border: '1px solid #e2e8f0', borderRadius: '6px', padding: '5px 14px', fontSize: '13px', cursor: 'pointer' }}
                    >لا، اسمه مختلف</button>
                  </div>
                </div>
              )}

              {/* Missing fields block for existing doctor (in-plan or catalog) */}
              {!clManualMode && !clDidYouMean && clMissingFields.length > 0 && (clSelectedEntry || clOtherDoc) && (
                <div style={{ background: clNotInPlan && clOtherDoc ? 'var(--c-accent-light)' : 'var(--c-warning-bg)', border: `2px solid ${clNotInPlan && clOtherDoc ? '#93c5fd' : 'var(--c-warning)'}`, borderRadius: '8px', padding: '14px', marginBottom: '16px' }}>
                  <div style={{ fontWeight: 700, fontSize: '13px', color: clNotInPlan && clOtherDoc ? 'var(--c-accent)' : 'var(--c-warning)', marginBottom: '10px', display: 'flex', alignItems: 'center', gap: 5 }}>
                    {clNotInPlan && clOtherDoc
                      ? <><Icon name="file" size={13} /> تفاصيل الطبيب — راجع وعدّل إذا لزم</>
                      : <><Icon name="warning" size={13} /> بيانات الطبيب غير مكتملة — يرجى تعبئة الحقول التالية قبل الإرسال</>
                    } <span style={{ color: 'var(--c-danger)' }}>*</span>
                  </div>
                  <div style={{ display: 'grid', gap: '10px' }}>
                    {clMissingFields.includes('specialty') && (
                      <div style={{ position: 'relative' }}>
                        <label style={{ fontSize: '12px', color: '#374151', display: 'flex', alignItems: 'center', gap: 4, marginBottom: '4px' }}><Icon name="navPharmacyAnalysis" size={12} /> الاختصاص <span style={{ color: 'var(--c-danger)' }}>*</span></label>
                        <input type="text" className="form-input" placeholder="اكتب الاختصاص..." value={clManualSpecialty} autoComplete="off"
                          onChange={async e => {
                            const v = e.target.value; setClManualSpecialty(v);
                            if (!v.trim()) { setClManualSpecialtySugg([]); setClManualSpecialtyShow(false); return; }
                            try { const r = await fetch(`/api/doctors/specialties?q=${encodeURIComponent(v.trim())}`, { headers: authH() }); const list: string[] = await r.json(); setClManualSpecialtySugg(list); setClManualSpecialtyShow(list.length > 0); } catch {}
                          }}
                          onFocus={() => { if (clManualSpecialtySugg.length > 0) setClManualSpecialtyShow(true); }}
                          onBlur={() => setTimeout(() => setClManualSpecialtyShow(false), 200)}
                          style={{ width: '100%', boxSizing: 'border-box', fontSize: '13px' }}
                        />
                        {clManualSpecialtyShow && clManualSpecialtySugg.length > 0 && (
                          <div style={{ position: 'absolute', top: '100%', right: 0, left: 0, zIndex: 400, background: '#fff', border: '1px solid #e2e8f0', borderRadius: '8px', boxShadow: '0 4px 16px rgba(0,0,0,0.12)', marginTop: '2px', overflow: 'hidden' }}>
                            {clManualSpecialtySugg.map((s, i) => (
                              <div key={i} onMouseDown={() => { setClManualSpecialty(s); setClManualSpecialtyShow(false); }} style={{ padding: '8px 12px', cursor: 'pointer', fontSize: '13px', borderBottom: '1px solid #f1f5f9' }} onMouseEnter={e => (e.currentTarget.style.background = '#f8fafc')} onMouseLeave={e => (e.currentTarget.style.background = '')}>{s}</div>
                            ))}
                          </div>
                        )}
                      </div>
                    )}
                    {clMissingFields.includes('pharmacy') && (
                      <div style={{ position: 'relative' }}>
                        <label style={{ fontSize: '12px', color: '#374151', display: 'flex', alignItems: 'center', gap: 4, marginBottom: '4px' }}><Icon name="pharmacy" size={12} /> اسم الصيدلية <span style={{ color: 'var(--c-danger)' }}>*</span></label>
                        <input type="text" className="form-input" placeholder="اكتب اسم الصيدلية..." value={clManualPharmacy} autoComplete="off"
                          onChange={async e => {
                            const v = e.target.value; setClManualPharmacy(v);
                            if (!v.trim()) { setClManualPharmacySugg([]); setClManualPharmacyShow(false); return; }
                            try { const r = await fetch(`/api/doctors/pharmacy-names?q=${encodeURIComponent(v.trim())}`, { headers: authH() }); const list: string[] = await r.json(); setClManualPharmacySugg(list); setClManualPharmacyShow(list.length > 0); } catch {}
                          }}
                          onFocus={() => { if (clManualPharmacySugg.length > 0) setClManualPharmacyShow(true); }}
                          onBlur={() => setTimeout(() => setClManualPharmacyShow(false), 200)}
                          style={{ width: '100%', boxSizing: 'border-box', fontSize: '13px' }}
                        />
                        {clManualPharmacyShow && clManualPharmacySugg.length > 0 && (
                          <div style={{ position: 'absolute', top: '100%', right: 0, left: 0, zIndex: 400, background: '#fff', border: '1px solid #e2e8f0', borderRadius: '8px', boxShadow: '0 4px 16px rgba(0,0,0,0.12)', marginTop: '2px', overflow: 'hidden' }}>
                            {clManualPharmacySugg.map((s, i) => (
                              <div key={i} onMouseDown={() => { setClManualPharmacy(s); setClManualPharmacyShow(false); }} style={{ padding: '8px 12px', cursor: 'pointer', fontSize: '13px', borderBottom: '1px solid #f1f5f9' }} onMouseEnter={e => (e.currentTarget.style.background = '#f8fafc')} onMouseLeave={e => (e.currentTarget.style.background = '')}>{s}</div>
                            ))}
                          </div>
                        )}
                      </div>
                    )}
                    {clMissingFields.includes('area') && (
                      <div style={{ position: 'relative' }}>
                        <label style={{ fontSize: '12px', color: '#374151', display: 'flex', alignItems: 'center', gap: 4, marginBottom: '4px' }}><Icon name="location" size={12} /> المنطقة <span style={{ color: 'var(--c-danger)' }}>*</span></label>
                        <input type="text" className="form-input" placeholder="اكتب اسم المنطقة..." value={clManualAreaName} autoComplete="off"
                          onChange={e => {
                            const v = e.target.value; setClManualAreaName(v); setClManualAreaId('');
                            if (!v.trim()) { setClManualAreaSugg([]); setClManualAreaShow(false); return; }
                            const matches = clAreas.filter((a: any) => a.name.toLowerCase().includes(v.toLowerCase()));
                            setClManualAreaSugg(matches.slice(0, 6)); setClManualAreaShow(matches.length > 0);
                          }}
                          onFocus={() => { if (clManualAreaSugg.length > 0) setClManualAreaShow(true); }}
                          onBlur={() => setTimeout(() => setClManualAreaShow(false), 200)}
                          style={{ width: '100%', boxSizing: 'border-box', fontSize: '13px' }}
                        />
                        {clManualAreaShow && clManualAreaSugg.length > 0 && (
                          <div style={{ position: 'absolute', top: '100%', right: 0, left: 0, zIndex: 400, background: '#fff', border: '1px solid #e2e8f0', borderRadius: '8px', boxShadow: '0 4px 16px rgba(0,0,0,0.12)', marginTop: '2px', overflow: 'hidden' }}>
                            {clManualAreaSugg.map((a: any) => (
                              <div key={a.id} onMouseDown={() => { setClManualAreaName(a.name); setClManualAreaId(String(a.id)); setClManualAreaShow(false); }} style={{ padding: '8px 12px', cursor: 'pointer', fontSize: '13px', borderBottom: '1px solid #f1f5f9' }} onMouseEnter={e => (e.currentTarget.style.background = '#f8fafc')} onMouseLeave={e => (e.currentTarget.style.background = '')}>{a.name}</div>
                            ))}
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                </div>
              )}

              {/* Not-in-plan: catalog suggestions still visible above manual fields */}
              {clNotInPlan && !clOtherDoc && !clManualMode && (
                <div style={{ marginBottom: '16px' }}>
                  {clSuggestions.filter((s: any) => !s._inPlan).length > 0 && (
                    <div style={{ border: '1px solid #e2e8f0', borderRadius: '8px', overflow: 'hidden', marginBottom: '8px' }}>
                      {clSuggestions.filter((s: any) => !s._inPlan).map((entry: any) => (
                        <div
                          key={entry.doctor.id}
                          onMouseDown={() => selectClEntry(entry)}
                          style={{ padding: '8px 14px', borderBottom: '1px solid #f1f5f9', cursor: 'pointer', background: '#fff' }}
                          onMouseEnter={e => (e.currentTarget.style.background = '#fefce8')}
                          onMouseLeave={e => (e.currentTarget.style.background = '')}
                        >
                          <div style={{ fontWeight: 600, fontSize: '13px' }}>{entry.doctor.name}</div>
                          <div style={{ fontSize: '11px', color: '#6b7280', marginTop: '2px', display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
                            {entry.doctor.specialty && <span>🔬 {entry.doctor.specialty}</span>}
                            {entry.doctor.pharmacyName && <span>🏪 {entry.doctor.pharmacyName}</span>}
                            {entry.doctor.area?.name && <span>📍 {entry.doctor.area.name}</span>}
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              )}

              {/* Manual mode: fill in doctor details */}
              {clManualMode && (
                <div style={{ background: '#f0f9ff', border: '1px solid #bae6fd', borderRadius: '8px', padding: '14px', marginBottom: '16px' }}>
                  <div style={{ fontWeight: 600, fontSize: '13px', color: 'var(--c-danger)', marginBottom: '10px', display: 'flex', alignItems: 'center', gap: 5 }}><Icon name="file" size={13} /> "{clDoctor}" — طبيب جديد، يرجى تعبئة الحقول التالية <span style={{ color: 'var(--c-danger)' }}>*</span></div>
                  <div style={{ display: 'grid', gap: '10px' }}>
                    {/* Specialty */}
                    <div style={{ position: 'relative' }}>
                      <label style={{ fontSize: '12px', color: '#374151', display: 'flex', alignItems: 'center', gap: 4, marginBottom: '4px' }}><Icon name="navPharmacyAnalysis" size={12} /> الاختصاص <span style={{ color: 'var(--c-danger)' }}>*</span></label>
                      <input
                        type="text" className="form-input"
                        placeholder="اكتب الاختصاص..."
                        value={clManualSpecialty}
                        autoComplete="off"
                        onChange={async e => {
                          const v = e.target.value;
                          setClManualSpecialty(v);
                          if (!v.trim()) { setClManualSpecialtySugg([]); setClManualSpecialtyShow(false); return; }
                          try {
                            const r = await fetch(`/api/doctors/specialties?q=${encodeURIComponent(v.trim())}`, { headers: authH() });
                            const list: string[] = await r.json();
                            setClManualSpecialtySugg(list);
                            setClManualSpecialtyShow(list.length > 0);
                          } catch { setClManualSpecialtySugg([]); }
                        }}
                        onFocus={() => { if (clManualSpecialtySugg.length > 0) setClManualSpecialtyShow(true); }}
                        onBlur={() => setTimeout(() => setClManualSpecialtyShow(false), 200)}
                        style={{ width: '100%', boxSizing: 'border-box', fontSize: '13px' }}
                      />
                      {clManualSpecialtyShow && clManualSpecialtySugg.length > 0 && (
                        <div style={{ position: 'absolute', top: '100%', right: 0, left: 0, zIndex: 400, background: '#fff', border: '1px solid #e2e8f0', borderRadius: '8px', boxShadow: '0 4px 16px rgba(0,0,0,0.12)', marginTop: '2px', overflow: 'hidden' }}>
                          {clManualSpecialtySugg.map((s, i) => (
                            <div key={i} onMouseDown={() => { setClManualSpecialty(s); setClManualSpecialtyShow(false); }}
                              style={{ padding: '8px 12px', cursor: 'pointer', borderBottom: '1px solid #f1f5f9', fontSize: '13px', color: '#111827' }}
                              onMouseEnter={e => (e.currentTarget.style.background = '#f8fafc')}
                              onMouseLeave={e => (e.currentTarget.style.background = '')}
                            >{s}</div>
                          ))}
                        </div>
                      )}
                    </div>
                    {/* Pharmacy name */}
                    <div style={{ position: 'relative' }}>
                      <label style={{ fontSize: '12px', color: '#374151', display: 'flex', alignItems: 'center', gap: 4, marginBottom: '4px' }}><Icon name="pharmacy" size={12} /> اسم الصيدلية <span style={{ color: 'var(--c-danger)' }}>*</span></label>
                      <input
                        type="text" className="form-input"
                        placeholder="اكتب اسم الصيدلية..."
                        value={clManualPharmacy}
                        autoComplete="off"
                        onChange={async e => {
                          const v = e.target.value;
                          setClManualPharmacy(v);
                          if (!v.trim()) { setClManualPharmacySugg([]); setClManualPharmacyShow(false); return; }
                          try {
                            const r = await fetch(`/api/doctors/pharmacy-names?q=${encodeURIComponent(v.trim())}`, { headers: authH() });
                            const list: string[] = await r.json();
                            setClManualPharmacySugg(list);
                            setClManualPharmacyShow(list.length > 0);
                          } catch { setClManualPharmacySugg([]); }
                        }}
                        onFocus={() => { if (clManualPharmacySugg.length > 0) setClManualPharmacyShow(true); }}
                        onBlur={() => setTimeout(() => setClManualPharmacyShow(false), 200)}
                        style={{ width: '100%', boxSizing: 'border-box', fontSize: '13px' }}
                      />
                      {clManualPharmacyShow && clManualPharmacySugg.length > 0 && (
                        <div style={{ position: 'absolute', top: '100%', right: 0, left: 0, zIndex: 400, background: '#fff', border: '1px solid #e2e8f0', borderRadius: '8px', boxShadow: '0 4px 16px rgba(0,0,0,0.12)', marginTop: '2px', overflow: 'hidden' }}>
                          {clManualPharmacySugg.map((s, i) => (
                            <div key={i} onMouseDown={() => { setClManualPharmacy(s); setClManualPharmacyShow(false); }}
                              style={{ padding: '8px 12px', cursor: 'pointer', borderBottom: '1px solid #f1f5f9', fontSize: '13px', color: '#111827' }}
                              onMouseEnter={e => (e.currentTarget.style.background = '#f8fafc')}
                              onMouseLeave={e => (e.currentTarget.style.background = '')}
                            >{s}</div>
                          ))}
                        </div>
                      )}
                    </div>
                    {/* Area with autocomplete */}
                    <div style={{ position: 'relative' }}>
                      <label style={{ fontSize: '12px', color: '#374151', display: 'flex', alignItems: 'center', gap: 4, marginBottom: '4px' }}><Icon name="location" size={12} /> المنطقة <span style={{ color: 'var(--c-danger)' }}>*</span></label>
                      <input
                        type="text" className="form-input"
                        placeholder="اكتب اسم المنطقة..."
                        value={clManualAreaName}
                        autoComplete="off"
                        onChange={e => {
                          const v = e.target.value;
                          setClManualAreaName(v);
                          setClManualAreaId('');
                          if (!v.trim()) { setClManualAreaSugg([]); setClManualAreaShow(false); return; }
                          const lv = v.toLowerCase();
                          const sugg = clAreas.filter((a: any) => a.name.toLowerCase().includes(lv)).slice(0, 8);
                          setClManualAreaSugg(sugg);
                          setClManualAreaShow(sugg.length > 0);
                        }}
                        onFocus={() => { if (clManualAreaSugg.length > 0) setClManualAreaShow(true); }}
                        onBlur={() => setTimeout(() => setClManualAreaShow(false), 200)}
                        style={{ width: '100%', boxSizing: 'border-box', fontSize: '13px', paddingLeft: clManualAreaId ? '28px' : undefined }}
                      />
                      {clManualAreaId && (
                        <span style={{ position: 'absolute', left: '8px', top: '50%', transform: 'translateY(4px)', fontSize: '11px', color: 'var(--c-success)', fontWeight: 700, display: 'flex' }}><Icon name="check" size={11} /></span>
                      )}
                      {clManualAreaShow && clManualAreaSugg.length > 0 && (
                        <div style={{ position: 'absolute', top: '100%', right: 0, left: 0, zIndex: 400, background: '#fff', border: '1px solid #e2e8f0', borderRadius: '8px', boxShadow: '0 4px 16px rgba(0,0,0,0.12)', marginTop: '2px', overflow: 'hidden' }}>
                          {clManualAreaSugg.map((a: any) => (
                            <div key={a.id} onMouseDown={() => { setClManualAreaName(a.name); setClManualAreaId(String(a.id)); setClManualAreaShow(false); }}
                              style={{ padding: '8px 12px', cursor: 'pointer', borderBottom: '1px solid #f1f5f9', fontSize: '13px', color: '#111827' }}
                              onMouseEnter={e => (e.currentTarget.style.background = '#f8fafc')}
                              onMouseLeave={e => (e.currentTarget.style.background = '')}
                            >{a.name}</div>
                          ))}
                        </div>
                      )}
                    </div>
                  </div>
                </div>
              )}

              {/* Item selector */}
              {clNotInPlan && (
                <div style={{ background: 'var(--c-warning-bg)', border: '1px solid var(--c-warning-border)', borderRadius: '8px', padding: '8px 14px', marginBottom: '14px', fontSize: '13px', color: 'var(--c-warning)', display: 'flex', alignItems: 'center', gap: '8px' }}>
                  <span style={{ fontSize: 16, display: 'flex' }}><Icon name="warning" size={16} /></span>
                  <span><strong>الطبيب خارج الخطة</strong> — تأكد من تفاصيل الزيارة قبل الحفظ</span>
                </div>
              )}

              {/* Item selector */}
              <div style={{ marginBottom: '16px' }}>
                <label style={{ fontSize: '13px', fontWeight: 600, color: '#374151', display: 'flex', alignItems: 'center', gap: 4, marginBottom: '6px' }}><Icon name="drug" size={13} /> الايتم</label>
                <div style={{ position: 'relative' }}>
                  <input
                    type="text"
                    className="form-input"
                    placeholder="ابحث باسم الايتم..."
                    value={clItemName}
                    autoComplete="off"
                    onChange={e => {
                      const v = e.target.value;
                      setClItemName(v);
                      setClItemId('');
                      if (!v.trim()) { setClItemSugg([]); setClItemShowSugg(false); return; }
                      const lv = v.toLowerCase();
                      const matches = clAllItems.filter((i: any) => i.name.toLowerCase().includes(lv));
                      setClItemSugg(matches);
                      setClItemShowSugg(true);
                    }}
                    onClick={() => { if (clItemShowSugg) setClItemShowSugg(false); }}
                    ref={itemInputRef}
                    onFocus={() => { if (clItemSugg.length > 0) setClItemShowSugg(true); }}
                    style={{ width: '100%', boxSizing: 'border-box', paddingLeft: '38px' }}
                  />
                  {/* Arrow button inside input on the left */}
                  <button
                    type="button"
                    onPointerDown={e => e.stopPropagation()}
                    onClick={() => {
                      if (clItemShowSugg) { setClItemShowSugg(false); return; }
                      // Always fetch fresh — a cached clAllItems from earlier in the
                      // session can be stale (company/catalog assignment changes).
                      fetch('/api/items', { headers: authH() })
                        .then(r => r.json())
                        .then(json => {
                          const items = Array.isArray(json.data) ? json.data : [];
                          setClAllItems(items);
                          const lv = clItemName.toLowerCase();
                          setClItemSugg(lv ? items.filter((i: any) => i.name.toLowerCase().includes(lv)) : items);
                          setClItemShowSugg(true);
                        });
                    }}
                    style={{
                      position: 'absolute', left: '5px', top: '50%', transform: 'translateY(-50%)',
                      background: 'var(--c-accent-light)', border: '1px solid #bfdbfe', borderRadius: '5px',
                      color: 'var(--c-accent)', fontSize: '14px', fontWeight: 700, cursor: 'pointer',
                      padding: '2px 7px', lineHeight: '1.4', touchAction: 'none', zIndex: 2,
                    }}
                    title="اختر ايتم من القائمة"
                  ><Icon name="chevronLeft" size={13} /></button>
                  {clItemId && (
                    <span style={{ position: 'absolute', right: '10px', top: '50%', transform: 'translateY(-50%)', fontSize: '11px', color: 'var(--c-success)', fontWeight: 600, display: 'flex' }}><Icon name="check" size={11} /></span>
                  )}
                  {clItemShowSugg && clItemSugg.length > 0 && (
                    <>
                      <div
                        style={{ position: 'fixed', inset: 0, zIndex: 199 }}
                        onClick={() => setClItemShowSugg(false)}
                      />
                      <div style={{ position: 'absolute', top: '100%', right: 0, left: 0, zIndex: 200, background: '#fff', border: '1px solid #e2e8f0', borderRadius: '8px', boxShadow: '0 4px 16px rgba(0,0,0,0.12)', marginTop: '4px', maxHeight: '200px', overflowY: 'auto', touchAction: 'pan-y', overscrollBehavior: 'contain' }}>
                        {clItemSugg.map((item: any) => (
                          <div
                            key={item.id}
                            onClick={() => { setClItemId(String(item.id)); setClItemName(item.name); setClItemSugg([]); setClItemShowSugg(false); }}
                            style={{ padding: '9px 14px', cursor: 'pointer', borderBottom: '1px solid #f1f5f9', fontSize: '13px', color: '#111827' }}
                            onMouseEnter={e => (e.currentTarget.style.background = '#f8fafc')}
                            onMouseLeave={e => (e.currentTarget.style.background = '')}
                          >
                            {item.name}
                          </div>
                        ))}
                      </div>
                    </>
                  )}
                </div>
              </div>

              {/* Feedback */}
              <div style={{ marginBottom: '16px' }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: '8px', marginBottom: '8px' }}>
                  <label style={{ fontSize: '13px', fontWeight: 600, color: '#374151' }}>💬 نتيجة الزيارة</label>
                  {/* Dual-mode toggle dot */}
                  <button
                    type="button"
                    title={clDualFeedback ? 'تعطيل اختيار ثنائي' : 'تفعيل اختيار نتيجتين'}
                    onClick={() => {
                      const next = !clDualFeedback;
                      setClDualFeedback(next);
                      if (!next) setClFeedback([clFeedback[0] || 'pending']);
                    }}
                    style={{
                      width: 13, height: 13, borderRadius: '50%', border: '2px solid',
                      borderColor: clDualFeedback ? 'var(--c-accent)' : '#d1d5db',
                      background: clDualFeedback ? 'var(--c-accent)' : '#fff',
                      cursor: 'pointer', padding: 0, flexShrink: 0, transition: 'all 0.2s',
                      display: 'flex', alignItems: 'center', justifyContent: 'center',
                    }}
                  >
                    {clDualFeedback && <Icon name="check" size={8} style={{ color: '#fff' }} />}
                  </button>
                </div>
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: '6px' }}>
                  {(['writing', 'pending', 'interested', 'not_interested', 'stocked', 'unavailable'] as const).map(fb => {
                    const isSelected = clFeedback.includes(fb);
                    return (
                      <button
                        key={fb}
                        onClick={() => {
                          if (isSelected) {
                            if (!clDualFeedback) return; // single mode: can't deselect, must pick another
                            const next = clFeedback.filter(x => x !== fb);
                            setClFeedback(next.length === 0 ? ['pending'] : next);
                          } else {
                            if (!clDualFeedback) {
                              setClFeedback([fb]); // single mode: just replace
                            } else {
                              // dual mode: max 2, sliding window
                              const base = clFeedback.length >= 2 ? clFeedback.slice(1) : clFeedback;
                              setClFeedback([...base, fb]);
                            }
                          }
                        }}
                        style={{
                          padding: '5px 12px', borderRadius: '6px', fontSize: '12px', fontWeight: 600,
                          cursor: 'pointer', transition: 'all 0.15s',
                          border: `2px solid ${isSelected ? (feedbackColor[fb] ?? '#374151') : '#e5e7eb'}`,
                          background: isSelected ? ((feedbackColor[fb] ?? '#374151') + '22') : '#fff',
                          color: isSelected ? (feedbackColor[fb] ?? '#374151') : '#6b7280',
                        }}
                      >
                        {feedbackLabel(fb)}
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* Notes — doctor only */}
              {callType === 'doctor' && (
              <div style={{ marginBottom: '20px' }}>
                <label style={{ fontSize: '13px', fontWeight: 600, color: '#374151', display: 'flex', alignItems: 'center', gap: 4, marginBottom: '6px' }}><Icon name="edit" size={13} /> ملاحظات</label>
                <textarea
                  className="form-input"
                  placeholder="أكتب ملاحظات الزيارة..."
                  value={clNotes}
                  onChange={e => setClNotes(e.target.value)}
                  rows={2}
                  style={{ width: '100%', boxSizing: 'border-box', resize: 'vertical', fontSize: '13px', padding: '6px 10px' }}
                />
              </div>
              )}

              {/* Close doctor form wrapper */}
              {callType === 'doctor' && (
                <div style={{ display: 'none' }}/>
              )}
              </div>
              )}
              {/* ── End of conditional forms ── */}

              {/* GPS Warning — shown when user tries to submit without location */}
              {clGpsWarning && clGpsStatus !== 'got' && (
                <div style={{ background: 'var(--c-warning-bg)', border: '2px solid var(--c-warning)', borderRadius: '10px', padding: '14px', marginBottom: '14px', textAlign: 'center' }}>
                  <div style={{ fontSize: '15px', fontWeight: 700, color: 'var(--c-warning)', display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 6 }}>
                    <Icon name="location" size={15} /> الموقع الجغرافي غير مفعّل، يرجى تفعيل الموقع
                  </div>
                </div>
              )}

              {/* Error */}
              {clError && (
                <div style={{ background: 'var(--c-danger-bg)', border: '1px solid var(--c-danger-border)', borderRadius: '8px', padding: '10px 12px', marginBottom: '14px', fontSize: '13px', color: 'var(--c-danger)', display: 'flex', alignItems: 'center', gap: 6 }}>
                  <Icon name="close" size={13} /> {clError}
                </div>
              )}

              {/* Action Buttons */}
              <div style={{ display: 'flex', gap: '10px', justifyContent: 'flex-end' }}>
                <button
                  onClick={() => setShowCallLog(false)}
                  style={{ padding: '8px 20px', background: '#f3f4f6', border: '1px solid #d1d5db', borderRadius: '8px', fontSize: '14px', cursor: 'pointer', color: '#374151' }}
                >
                  إلغاء
                </button>
                <button
                  onClick={submitCallLog}
                  disabled={clSaving || (
                    callType === 'doctor'
                      ? (activePlan
                          ? (!clSelectedEntry && !clOtherDocId && !(clManualMode && clDoctor.trim()))
                          : (!clOtherDocId && !clDoctor.trim()))
                      : !clPharmacyName.trim()
                  )}
                  style={{
                    padding: '8px 24px', background: 'var(--c-success)', border: 'none', borderRadius: '8px',
                    fontSize: '14px', cursor: 'pointer', color: '#fff', fontWeight: 700,
                    display: 'flex', alignItems: 'center', gap: 6,
                    opacity: (clSaving || (callType === 'doctor'
                      ? (activePlan
                          ? (!clSelectedEntry && !clOtherDocId && !(clManualMode && clDoctor.trim()))
                          : (!clOtherDocId && !clDoctor.trim()))
                      : !clPharmacyName.trim())) ? 0.5 : 1,
                  }}
                >
                  {clSaving ? <><Icon name="loading" size={14} className="icon-spin" /> جاري الحفظ...</> : <><Icon name="checkCircle" size={14} /> تسجيل الزيارة</>}
                </button>
              </div>
            </div>
          </div>
        )}

        {/* ── Floating Action Button: tap = call log ── */}
        {hasFeature('call_log') && !showCallLog && (
          <div className="fab-ring">
            <button
              onMouseDown={() => {
                fabLongFiredRef.current = false;
              }}
              onTouchStart={e => {
                e.preventDefault();
                fabLongFiredRef.current = false;
              }}
              onMouseUp={() => { if (fabHoldTimerRef.current) { clearTimeout(fabHoldTimerRef.current); fabHoldTimerRef.current = null; } }}
              onMouseLeave={() => { if (fabHoldTimerRef.current) { clearTimeout(fabHoldTimerRef.current); fabHoldTimerRef.current = null; } }}
              onTouchEnd={e => {
                e.preventDefault();
                if (fabHoldTimerRef.current) { clearTimeout(fabHoldTimerRef.current); fabHoldTimerRef.current = null; }
                if (!fabLongFiredRef.current) { try { navigator.vibrate?.(40); } catch {} openCallLog(); }
              }}
              onClick={() => { if (!fabLongFiredRef.current) { try { navigator.vibrate?.(40); } catch {} openCallLog(); } }}
              title="اضغط: تسجيل زيارة"
              className="fab-btn fab-btn--accent"
              style={{
                fontSize: 28,
                fontWeight: 700,
                position: 'relative',
                zIndex: 1,
                lineHeight: 1,
                userSelect: 'none',
                WebkitUserSelect: 'none',
              }}
            ><Icon name="add" size={28} /></button>
          </div>
        )}
      </div>
    );
  }

  return (
    <div className="page">
      {locationSharing}
      {/* Stat Cards */}
      <div className="stats-grid">
        {statCards.map(card => {
          const isMoney = (card as any).type === 'sales' || (card as any).type === 'returns' || (card as any).type === 'net';
          const isOpen  = isMoney && openDropdown === (card as any).type;
          return (
            <div
              className="stat-card"
              key={card.label}
              style={{ borderTop: `4px solid ${card.color}`, cursor: isMoney || card.onClick ? 'pointer' : 'default', outline: isOpen ? `2px solid ${card.color}` : undefined, position: 'relative' }}
              onClick={isMoney ? (e) => toggleDropdown((card as any).type, e as React.MouseEvent<HTMLDivElement>) : card.onClick}
            >
              <div className="stat-card-icon" style={{ background: card.bg, color: card.color }}><Icon name={card.icon} size={22} /></div>
              <div className="stat-card-body">
                <div className="stat-card-value" style={{ color: card.color }}>{card.value}</div>
                <div className="stat-card-label">
                  {card.label}
                  {isMoney && activeFileIds.length > 0 && (
                    <span style={{ fontSize: '10px', marginRight: '4px', opacity: 0.65 }}>({activeFileIds.length} ملف)</span>
                  )}
                </div>
              </div>
              {(isMoney || card.onClick) && <span style={{ color: card.color, fontSize: '1.1rem' }}>{isMoney ? (isOpen ? '↑' : '↓') : <Icon name="chevronLeft" size={16} />}</span>}
            </div>
          );
        })}
      </div>

      {/* ─── Money Dropdown ─── */}
      {openDropdown && dropdownPos && (
        <div
          ref={dropdownRef}
          style={{
            position: 'fixed',
            top: dropdownPos.top,
            left: dropdownPos.left,
            minWidth: dropdownPos.width,
            maxWidth: 360,
            zIndex: 9999,
            background: '#fff',
            border: '1px solid #e2e8f0',
            borderRadius: '12px',
            boxShadow: '0 8px 32px rgba(0,0,0,0.14)',
            overflow: 'hidden',
          }}
        >
          {/* Header */}
          <div style={{ padding: '10px 14px', background: openDropdown === 'sales' ? 'var(--c-success-bg)' : openDropdown === 'returns' ? 'var(--c-danger-bg)' : 'var(--c-accent-light)', borderBottom: '1px solid #e2e8f0', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
            <span style={{ fontWeight: 700, fontSize: '13px', color: openDropdown === 'sales' ? 'var(--c-success)' : openDropdown === 'returns' ? 'var(--c-danger)' : 'var(--c-accent)', display: 'flex', alignItems: 'center', gap: 5 }}>
              {openDropdown === 'sales' ? <><Icon name="navDistributorSales" size={13} /> {t.dashboard.totalSales}</> : openDropdown === 'returns' ? <><Icon name="transfer" size={13} /> {t.dashboard.returns}</> : <><Icon name="netBalance" size={13} /> {t.dashboard.net}</>}
            </span>
            <span style={{ fontWeight: 800, fontSize: '15px', color: openDropdown === 'sales' ? 'var(--c-success)' : openDropdown === 'returns' ? 'var(--c-danger)' : 'var(--c-accent)' }}>
              {fmtMoney(openDropdown === 'sales' ? activeStats.totalSalesValue : openDropdown === 'returns' ? activeStats.totalReturnsValue : netValue)}
            </span>
          </div>
          {/* Per-file list */}
          <div style={{ maxHeight: '260px', overflowY: 'auto' }}>
            {activeStats.files.length === 0 ? (
              <div style={{ padding: '14px', textAlign: 'center', color: '#94a3b8', fontSize: '13px' }}>لا توجد فايلات مفعلة</div>
            ) : (
              activeStats.files.map(f => {
                const val = openDropdown === 'sales' ? f.salesValue : openDropdown === 'returns' ? f.returnsValue : f.salesValue - f.returnsValue;
                const color = openDropdown === 'sales' ? 'var(--c-success)' : openDropdown === 'returns' ? 'var(--c-danger)' : 'var(--c-accent)';
                return (
                  <div key={f.id} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '9px 14px', borderBottom: '1px solid #f1f5f9', gap: '10px' }}>
                    <span style={{ fontSize: '12px', color: '#475569', flex: 1, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>📄 {f.name}</span>
                    <span style={{ fontWeight: 700, fontSize: '13px', color, whiteSpace: 'nowrap' }}>{fmtMoney(val)}</span>
                  </div>
                );
              })
            )}
          </div>
        </div>
      )}

      {/* Quick Actions */}
      <h2 className="section-title">{t.dashboard.quickActions}</h2>
      <div className="quick-actions-grid">
        {quickActions.map(action => (
          <button key={action.page} className="quick-action-card" onClick={() => onNavigate(action.page)} style={{ borderColor: action.color }}>
            <div className="quick-action-icon" style={{ background: action.color }}><Icon name={action.icon} size={20} style={{ color: '#fff' }} /></div>
            <div className="quick-action-body">
              <div className="quick-action-label">{action.label}</div>
              <div className="quick-action-desc">{action.desc}</div>
            </div>
            <span className="quick-action-arrow" style={{ color: action.color }}><Icon name="chevronLeft" size={16} /></span>
          </button>
        ))}
      </div>

      {/* About */}
      <div className="info-banner">
        <span className="info-banner-icon"><Icon name="aiBot" size={26} /></span>
        <div>
          <strong>{t.dashboard.aiPowered}</strong>
          <p>{t.dashboard.aiDesc}</p>
        </div>
      </div>

      {/* ─── Daily Calls Section ─── */}
      <div style={{ marginTop: '2rem' }}>
        {/* Collapsible header */}
        <button
          onClick={() => setShowCallsSection(v => { const n = !v; localStorage.setItem('dash_calls_open', String(n)); return n; })}
          style={{
            width: '100%', display: 'flex', alignItems: 'center', justifyContent: 'space-between',
            background: 'var(--c-surface)', border: '1px solid var(--c-border)', borderRadius: showCallsSection ? '12px 12px 0 0' : 12,
            padding: '12px 18px', cursor: 'pointer', marginBottom: showCallsSection ? 0 : 0,
            boxShadow: '0 1px 4px rgba(0,0,0,0.05)', transition: 'border-radius 0.2s',
          }}
        >
          <h2 className="section-title" style={{ margin: 0, fontSize: 16, display: 'flex', alignItems: 'center', gap: 6 }}>
            <Icon name="call" size={16} /> {(t.dashboard as any).dailyCalls}
            {callsData && callsData.total > 0 && (
              <span style={{ marginRight: 8, fontSize: 12, fontWeight: 600, background: 'var(--c-accent-light)', color: 'var(--c-accent)', borderRadius: 20, padding: '2px 10px' }}>{callsData.total}</span>
            )}
          </h2>
          <span style={{ fontSize: 20, color: 'var(--c-accent)', transition: 'transform 0.2s', transform: showCallsSection ? 'rotate(180deg)' : 'rotate(0deg)', display: 'inline-block' }}>⌄</span>
        </button>

        {showCallsSection && (
        <div style={{ border: '1px solid var(--c-border)', borderTop: 'none', borderRadius: '0 0 12px 12px', overflow: 'hidden', background: 'var(--c-surface)', boxShadow: '0 1px 4px rgba(0,0,0,0.05)' }}>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'flex-end', flexWrap: 'wrap', gap: '10px', padding: '10px 16px 6px' }}>
            {/* Date range pickers */}
            <div style={{ display: 'flex', alignItems: 'center', gap: '6px', background: 'var(--c-bg)', borderRadius: '10px', padding: '5px 10px', border: '1px solid var(--c-border)' }}>
              <span style={{ fontSize: '13px', color: 'var(--c-text-secondary)', whiteSpace: 'nowrap', display: 'inline-flex', alignItems: 'center', gap: '3px' }}><Icon name="calendar" size={13} /> من:</span>
              <input
                type="date"
                className="form-input"
                style={{ padding: '4px 8px', fontSize: '13px', minWidth: 130, border: 'none', background: 'transparent', outline: 'none' }}
                value={callsDateFrom}
                onChange={e => handleCallsDateFromChange(e.target.value)}
              />
              <span style={{ fontSize: '13px', color: 'var(--c-text-secondary)', whiteSpace: 'nowrap' }}>إلى:</span>
              <input
                type="date"
                className="form-input"
                style={{ padding: '4px 8px', fontSize: '13px', minWidth: 130, border: 'none', background: 'transparent', outline: 'none' }}
                value={callsDateTo}
                min={callsDateFrom}
                onChange={e => handleCallsDateToChange(e.target.value)}
              />
              {callsDateFrom !== callsDateTo && (
                <button
                  onClick={() => { setCallsDateFrom(todayStr); setCallsDateTo(todayStr); loadDailyCalls(todayStr, todayStr, callsRepId); }}
                  title="العودة لليوم الحالي"
                  style={{ background: 'none', border: 'none', cursor: 'pointer', fontSize: '13px', color: 'var(--c-accent)', fontWeight: 700, padding: '2px 4px', whiteSpace: 'nowrap' }}
                >اليوم</button>
              )}
            </div>
            {/* Rep filter — only for admin/manager */}
            {isManagerOrAdmin && (() => {
              // المحافظات تعرض مندوباً واحداً دائماً، وبياناته قد لا تحوي غيره — القائمة الكاملة كي يبقى التبديل ممكناً
              const repList = (!onlyProvince && callsData && callsData.reps.length > 0) ? callsData.reps : dashReps;
              if (repList.length === 0 && dashRepsAll.length === 0) return null;
              return (
                <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
                  <label style={{ fontSize: '13px', color: 'var(--c-text-secondary)', whiteSpace: 'nowrap', display: 'inline-flex', alignItems: 'center', gap: '3px' }}>
                    <Icon name="person" size={13} /> {(t.dashboard as any).dailyCallsRep}:
                  </label>
                  <select
                    className="form-input"
                    style={{ padding: '5px 10px', fontSize: '13px' }}
                    value={callsRepId}
                    onChange={e => handleCallsRepChange(e.target.value ? Number(e.target.value) : '')}
                  >
                    {!onlyProvince && <option value="">{(t.dashboard as any).dailyCallsAllReps}</option>}
                    {repList.map(r => (
                      <option key={r.id} value={r.id}>{r.name}</option>
                    ))}
                  </select>
                  <ProvinceRepsToggle reps={dashRepsAll} value={onlyProvince} onChange={changeProvinceScope} compact />
                </div>
              );
            })()}
            {/* Map button */}
            {callsData && callsData.visits.length > 0 && (
              <button
                className="btn btn--primary"
                style={{ padding: '6px 14px', fontSize: '13px', display: 'flex', alignItems: 'center', gap: '6px' }}
                onClick={() => setShowMap(true)}
              >
                <Icon name="location" size={14} /> {(t.dashboard as any).dailyCallsMapBtn}
              </button>
            )}
            {/* Tracking route button(s) */}
            {isScientificRep && (
              <button
                className="btn btn--secondary"
                style={{ padding: '6px 14px', fontSize: '13px', display: 'flex', alignItems: 'center', gap: '6px' }}
                onClick={() => setTrackingMapRepId(0)}
              >
                <Icon name="location" size={14} /> مساري اليوم
              </button>
            )}
            {isManagerOrAdmin && callsData && callsData.reps.map(r => (
              <button
                key={r.id}
                className="btn btn--secondary"
                style={{ padding: '6px 12px', fontSize: '12px', display: 'flex', alignItems: 'center', gap: '5px' }}
                onClick={() => setTrackingMapRepId(r.id)}
              >
                📍 {r.name}
              </button>
            ))}
          </div>

          {/* Table card */}
          <div style={{ background: '#fff', borderTop: '1px solid #e2e8f0' }}>
          {callsLoading ? (
            <div style={{ padding: '2rem', textAlign: 'center', color: '#6b7280' }}>
              {(t.dashboard as any).dailyCallsLoading}
            </div>
          ) : !callsData || callsData.visits.length === 0 ? (
            <div style={{ padding: '2rem', textAlign: 'center', color: '#9ca3af', fontSize: '14px', display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 6 }}>
              <Icon name="empty" size={22} /> {(t.dashboard as any).dailyCallsNoData}
            </div>
          ) : (
            <>
              {/* Summary bar */}
              <div style={{ padding: '10px 16px', background: '#f8fafc', borderBottom: '1px solid #e2e8f0', display: 'flex', gap: '10px', alignItems: 'center', flexWrap: 'wrap' }}>
                <span style={{ fontWeight: 600, fontSize: '14px', color: '#374151', display: 'inline-flex', alignItems: 'center', gap: 5 }}>
                  <Icon name="call" size={14} /> {(t.dashboard as any).dailyCallsTotal}: {filteredVisits.length}{filteredVisits.length !== callsData.visits.length && <span style={{ fontWeight: 400, color: '#9ca3af', fontSize: '12px' }}> / {callsData.visits.length}</span>}
                </span>
                {/* Per-rep counts */}
                {callsData.reps.map(rep => {
                  const cnt = callsData.visits.filter(v =>
                    v.scientificRep?.id === rep.id ||
                    (!v.scientificRep && (v as any).user && `user:${(v as any).user.id}` === String(rep.id))
                  ).length;
                  return (
                    <span key={String(rep.id)} style={{ fontSize: '12px', background: 'var(--c-accent-light)', color: 'var(--c-accent)', borderRadius: '8px', padding: '2px 10px' }}>
                      👤 {rep.name}: {cnt}
                    </span>
                  );
                })}
              </div>
              {/* Filter bar */}
              <div style={{ padding: '8px 10px', background: '#f1f5f9', borderBottom: '1px solid #e2e8f0', display: 'flex', gap: '6px', alignItems: 'center', flexWrap: 'wrap' }}>
                <input
                  type="text"
                  placeholder={isMarketer ? '🔍 بحث: صيدلية، منطقة، ايتم...' : '🔍 بحث: طبيب، صيدلية، منطقة، ايتم...'}
                  value={fSearch}
                  onChange={e => setFSearch(e.target.value)}
                  style={{ flex: 1, minWidth: 150, padding: '5px 10px', fontSize: '12px', borderRadius: '8px', border: '1px solid #d1d5db', outline: 'none', direction: 'rtl', background: '#fff' }}
                />
                {!isMarketer && (
                  <>
                    <button onClick={() => setFType(fType === 'doctor' ? 'all' : 'doctor')}
                      style={{ padding: '5px 10px', fontSize: '11px', borderRadius: '8px', border: `1.5px solid ${fType === 'doctor' ? 'var(--c-accent)' : '#d1d5db'}`, background: fType === 'doctor' ? 'var(--c-accent-light)' : '#fff', color: fType === 'doctor' ? 'var(--c-accent)' : '#6b7280', fontWeight: fType === 'doctor' ? 700 : 400, cursor: 'pointer', whiteSpace: 'nowrap', display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                      <Icon name="doctor" size={12} /> طبيب
                    </button>
                    <button
                      onClick={() => setFType(fType === 'pharmacy' ? 'all' : 'pharmacy')}
                      style={{ padding: '5px 10px', fontSize: '11px', borderRadius: '8px', border: `1.5px solid ${fType === 'pharmacy' ? 'var(--c-success)' : '#d1d5db'}`, background: fType === 'pharmacy' ? 'var(--c-success-bg)' : '#fff', color: fType === 'pharmacy' ? 'var(--c-success)' : '#6b7280', fontWeight: fType === 'pharmacy' ? 700 : 400, cursor: 'pointer', whiteSpace: 'nowrap', display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                      <Icon name="pharmacy" size={12} /> صيدلية
                    </button>
                  </>
                )}
                <button onClick={() => setFDouble(p => !p)}
                  style={{ padding: '5px 10px', fontSize: '11px', borderRadius: '8px', border: `1.5px solid ${fDouble ? 'var(--c-accent)' : '#d1d5db'}`, background: fDouble ? 'var(--c-accent-light)' : '#fff', color: fDouble ? 'var(--c-accent)' : '#6b7280', fontWeight: fDouble ? 700 : 400, cursor: 'pointer', whiteSpace: 'nowrap', display: 'inline-flex', alignItems: 'center' }}>
                  <Icon name="navUsers" size={13} />
                </button>
                {(fSearch || fType !== 'all' || fDouble) && (
                  <button onClick={() => { setFSearch(''); setFType('all'); setFDouble(false); }}
                    style={{ padding: '5px 10px', fontSize: '11px', borderRadius: '8px', border: '1.5px solid var(--c-danger)', background: '#fff', color: 'var(--c-danger)', fontWeight: 600, cursor: 'pointer', whiteSpace: 'nowrap', display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                    <Icon name="close" size={11} /> مسح
                  </button>
                )}
              </div>

              {/* Cards List */}
              <div style={{ maxHeight: 420, overflowY: 'auto', padding: '8px 10px', display: 'flex', flexDirection: 'column', gap: 6 }}>
                {filteredVisits.map((v, idx) => {
                  const isPharmacy = (v as any)._visitType === 'pharmacy';
                  const isDouble   = (v as any)._isDoubleVisit;
                  const isOutOfPlan = (v as any)._outOfPlan;
                  const likes      = (v as any).likes ?? [];
                  const likeCount  = likes.length;
                  const { time, date } = fmtDateAndTime(v.visitDate);
                  const repName    = v.scientificRep?.name || (v as any).user?.displayName || (v as any).user?.username || '';
                  const items: string[] = isPharmacy
                    ? ((v as any).pharmItems ?? []).map((pi: any) => pi.item?.name || pi.itemName).filter(Boolean)
                    : (v.item?.name || (v as any).itemName ? [v.item?.name || (v as any).itemName] : []);
                  const areaName   = v.doctor?.area?.name ?? '';

                  return (
                    <div key={isPharmacy ? `ph-${v.id}` : `doc-${v.id}`} style={{
                      background: isOutOfPlan ? 'var(--c-warning-bg)' : '#f8fafc',
                      border: `1px solid ${isOutOfPlan ? 'var(--c-warning-border)' : '#e2e8f0'}`,
                      borderRadius: 10,
                      padding: '9px 12px',
                      display: 'flex',
                      alignItems: 'center',
                      gap: 10,
                      direction: 'rtl',
                    }}>
                      {/* Index + Time */}
                      <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 1, flexShrink: 0 }}>
                        <span style={{ fontSize: 10, color: '#94a3b8' }}>{time}</span>
                        <span style={{ fontSize: 10, color: '#cbd5e1', fontWeight: 700 }}>{idx + 1}</span>
                      </div>

                      {/* Main info */}
                      <div style={{ flex: 1, minWidth: 0 }}>
                        <div style={{ display: 'flex', alignItems: 'center', gap: 4, flexWrap: 'wrap' }}>
                          {isPharmacy && <span style={{ fontSize: 11, display: 'inline-flex' }}><Icon name="pharmacy" size={11} /></span>}
                          <span style={{ position: 'relative' }}>
                            <span
                              style={{ fontWeight: 700, fontSize: 12, color: '#1e293b', cursor: 'pointer', borderBottom: '1px dotted #94a3b8' }}
                              onClick={e => { e.stopPropagation(); setVisitInfoPopup(visitInfoPopup === v.id ? null : v.id); }}
                            >{v.doctor.name}</span>
                            {visitInfoPopup === v.id && (
                              <div
                                style={{ position: 'absolute', top: '100%', right: 0, background: '#fff', border: '1px solid #e2e8f0', borderRadius: 10, padding: '10px 14px', fontSize: 12, zIndex: 1000, boxShadow: '0 8px 24px rgba(0,0,0,0.15)', minWidth: 180, direction: 'rtl', lineHeight: 1.9, whiteSpace: 'nowrap' }}
                                onClick={e => e.stopPropagation()}
                              >
                                {v.doctor.specialty && !isPharmacy && <div><span style={{ color: '#94a3b8', fontSize: 11 }}>الاختصاص: </span><span style={{ color: '#1e293b', fontWeight: 600 }}>{v.doctor.specialty}</span></div>}
                                {pharmName && <div><span style={{ color: '#94a3b8', fontSize: 11 }}>الصيدلية: </span><span style={{ color: '#1e293b', fontWeight: 600 }}>{pharmName}</span></div>}
                                {areaName  && <div><span style={{ color: '#94a3b8', fontSize: 11 }}>المنطقة: </span><span style={{ color: '#1e293b', fontWeight: 600 }}>{areaName}</span></div>}
                              </div>
                            )}
                          </span>
                          {isDouble && <span style={{ fontSize: 13, lineHeight: 1, filter: 'grayscale(1)', opacity: 0.7, display: 'inline-flex' }}><Icon name="navUsers" size={13} /></span>}
                          {isOutOfPlan && <span style={{ fontSize: 10, background: 'var(--c-warning-bg)', color: 'var(--c-warning)', borderRadius: 4, padding: '1px 5px', fontWeight: 600 }}>خارج البلان</span>}
                        </div>
                        <div style={{ display: 'flex', alignItems: 'center', gap: 6, marginTop: 2, flexWrap: 'wrap' }}>
                          {items.length > 0 && <span style={{ fontSize: 10, color: 'var(--c-accent)', fontWeight: 600 }}>{items.join(' · ')}</span>}
                          {isManagerOrAdmin && repName && <span style={{ fontSize: 10, color: '#64748b' }}>👤 {repName}</span>}
                        </div>
                      </div>

                      {/* Feedback */}
                      <div style={{ flexShrink: 0 }}>
                        {renderFeedbackBadges(v.feedback || 'pending')}
                      </div>

                      {/* Actions: notes + location + like stacked vertically */}
                      <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 6, flexShrink: 0 }}>
                        {/* Notes */}
                        <div style={{ position: 'relative' }}>
                          <button
                            onClick={e => { e.stopPropagation(); v.notes && setShowItemNotesId(showItemNotesId === v.id ? null : v.id); }}
                            style={{ background: 'none', border: 'none', padding: 0, fontSize: 15, lineHeight: 1, cursor: v.notes ? 'pointer' : 'default', opacity: v.notes ? 1 : 0.2, filter: v.notes ? 'drop-shadow(0 0 4px var(--c-warning))' : 'none', display: 'flex' }}
                          ><Icon name="file" size={15} /></button>
                          {showItemNotesId === v.id && v.notes && (
                            <div style={{ position: 'absolute', top: '100%', left: '50%', transform: 'translateX(-50%)', background: '#1e293b', color: '#fff', borderRadius: 8, padding: '7px 11px', fontSize: 11, zIndex: 1000, boxShadow: '0 4px 16px rgba(0,0,0,0.3)', minWidth: 150, maxWidth: 230, whiteSpace: 'normal', direction: 'rtl', marginTop: 4 }}
                              onClick={e => e.stopPropagation()}>{v.notes}</div>
                          )}
                        </div>
                        {/* Location */}
                        <button
                          onClick={() => v.latitude != null && setMapSingleVisit(v)}
                          style={{ background: 'none', border: 'none', padding: 0, fontSize: 15, lineHeight: 1, cursor: v.latitude != null ? 'pointer' : 'default', opacity: v.latitude != null ? 1 : 0.2, display: 'flex' }}
                        ><Icon name="location" size={15} /></button>
                        {/* Like */}
                        <div style={{ position: 'relative' }}>
                          <button
                            disabled={!isManagerOrAdmin || likingVisit === v.id}
                            onClick={() => isManagerOrAdmin && toggleDashLike(v.id)}
                            onMouseDown={() => { likeTimer.current = setTimeout(() => setShowLikersId(v.id), 600); }}
                            onMouseUp={() => clearTimeout(likeTimer.current)}
                            onMouseLeave={() => clearTimeout(likeTimer.current)}
                            onTouchStart={() => { likeTimer.current = setTimeout(() => setShowLikersId(v.id), 600); }}
                            onTouchEnd={() => clearTimeout(likeTimer.current)}
                            style={{ position: 'relative', display: 'inline-flex', alignItems: 'center', justifyContent: 'center', width: 24, height: 24, borderRadius: '50%', border: 'none', background: 'transparent', cursor: isManagerOrAdmin ? 'pointer' : 'default' }}>
                            <svg viewBox="0 0 24 24" width="14" height="14" fill={likeCount > 0 ? 'var(--c-danger)' : 'none'} stroke={likeCount > 0 ? 'var(--c-danger)' : '#cbd5e1'} strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M20.84 4.61a5.5 5.5 0 0 0-7.78 0L12 5.67l-1.06-1.06a5.5 5.5 0 0 0-7.78 7.78l1.06 1.06L12 21.23l7.78-7.78 1.06-1.06a5.5 5.5 0 0 0 0-7.78z"/></svg>
                            {likeCount > 0 && <span style={{ position: 'absolute', top: -4, right: -4, background: 'var(--c-danger)', color: '#fff', borderRadius: '50%', fontSize: 9, fontWeight: 800, width: 14, height: 14, display: 'flex', alignItems: 'center', justifyContent: 'center', border: '1.5px solid #fff' }}>{likeCount}</span>}
                          </button>
                          {showLikersId === v.id && (
                            <div style={{ position: 'absolute', bottom: 28, left: '50%', transform: 'translateX(-50%)', background: '#1e293b', color: '#fff', borderRadius: 8, padding: '6px 10px', fontSize: 11, whiteSpace: 'nowrap', zIndex: 999, boxShadow: '0 4px 12px rgba(0,0,0,0.25)', minWidth: 110 }}
                              onClick={() => setShowLikersId(null)}>
                              <div style={{ fontWeight: 700, marginBottom: 4, borderBottom: '1px solid rgba(255,255,255,0.15)', paddingBottom: 3, display: 'flex', alignItems: 'center', gap: 4 }}><Icon name="thumbsUp" size={12} /> المعجبون</div>
                              {likeCount === 0 ? <div style={{ color: '#94a3b8' }}>لا أحد بعد</div> : likes.map((l: any) => <div key={l.id}>👤 {l.user.username}</div>)}
                            </div>
                          )}
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
            </>
          )}
          </div>
        </div>
        )}
      </div>

      {/* ─── Map Modal ─── */}
      {showMap && callsData && (
        <DailyCallsMap
          visits={callsData.visits}
          repName={
            callsRepId
              ? callsData.reps.find(r => r.id === callsRepId)?.name
              : callsData.reps.length === 1 ? callsData.reps[0].name : undefined
          }
          onClose={() => setShowMap(false)}
        />
      )}
      {mapSingleVisit && (
        <DailyCallsMap visits={[mapSingleVisit]} onClose={() => setMapSingleVisit(null)} />
      )}

      {/* ─── Rep Tracking Map Modal ─── */}
      {trackingMapRepId !== null && (
        <Suspense fallback={null}>
          <RepTrackingMap
            repId={trackingMapRepId}
            repName={
              trackingMapRepId === 0
                ? (user?.displayName || user?.username || 'أنا')
                : (callsData?.reps.find(r => r.id === trackingMapRepId)?.name || '')
            }
            date={callsDateFrom}
            visitMarkers={(callsData?.visits || [])
              .filter(v =>
                v.latitude != null &&
                (trackingMapRepId === 0 || (v.scientificRep as any)?.id === trackingMapRepId)
              )
              .map(v => ({
                lat:   v.latitude as number,
                lng:   v.longitude as number,
                label: v.doctor?.name || 'زيارة',
                time:  new Date(v.visitDate).toLocaleTimeString('ar-IQ-u-nu-latn', { hour: '2-digit', minute: '2-digit' }),
              }))
            }
            onClose={() => setTrackingMapRepId(null)}
          />
        </Suspense>
      )}

      {/* ─── Areas Panel Modal ─── */}
      {showAreas && (
        <div className="modal-overlay" onClick={() => setShowAreas(false)}>
          <div className="modal modal--wide" style={{ maxWidth: 640 }} onClick={e => e.stopPropagation()}>
            <div className="modal-header">
              <h2 className="modal-title" style={{ display: 'flex', alignItems: 'center', gap: 8 }}><Icon name="location" size={18} /> {t.dashboard.areasModal} ({areas.length})</h2>
              <button className="modal-close" onClick={() => setShowAreas(false)}><Icon name="close" size={18} /></button>
            </div>

            <div style={{ padding: '16px 24px 8px' }}>
              <input
                className="form-input"
                placeholder={t.dashboard.areasSearch}
                value={areaSearch}
                onChange={e => setAreaSearch(e.target.value)}
              />
            </div>

            <div style={{ padding: '8px 24px 24px', maxHeight: '440px', overflowY: 'auto' }}>
              {areasLoading ? (
                <div style={{ textAlign: 'center', padding: '2rem', color: '#6b7280' }}>{t.dashboard.loading}</div>
              ) : areas.length === 0 ? (
                <div style={{ textAlign: 'center', padding: '2rem', color: '#6b7280' }}>{t.dashboard.noAreas}</div>
              ) : (() => {
                const filtered = areas.filter(a => a.name.toLowerCase().includes(areaSearch.toLowerCase()));
                if (filtered.length === 0) return <div style={{ textAlign: 'center', padding: '1.5rem', color: '#6b7280' }}>{t.dashboard.noResults}</div>;
                // Group alphabetically
                const groups = filtered.reduce<Record<string, typeof filtered>>((acc, a) => {
                  const key = a.name.charAt(0).toUpperCase();
                  if (!acc[key]) acc[key] = [];
                  acc[key].push(a);
                  return acc;
                }, {});
                return (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: '16px' }}>
                    {Object.entries(groups).sort(([a], [b]) => a.localeCompare(b, 'ar')).map(([letter, group]) => (
                      <div key={letter}>
                        <div style={{ fontSize: '11px', fontWeight: 700, color: 'var(--c-danger)', background: 'var(--c-danger-bg)', borderRadius: '4px', padding: '2px 10px', display: 'inline-block', marginBottom: '8px' }}>
                          {letter} · {group.length}
                        </div>
                        <div style={{ display: 'flex', flexWrap: 'wrap', gap: '6px' }}>
                          {group.map(a => (
                            <span key={a.id} style={{ background: '#f0f9ff', border: '1px solid #bae6fd', borderRadius: '8px', padding: '5px 12px', fontSize: '13px', color: 'var(--c-accent)', fontWeight: 500 }}>
                              📍 {a.name}
                            </span>
                          ))}
                        </div>
                      </div>
                    ))}
                  </div>
                );
              })()}
            </div>
          </div>
        </div>
      )}

      {/* ─── Files Panel Modal ─── */}
      {showFiles && (
        <div className="modal-overlay" onClick={() => { setShowFiles(false); setAnalyzeFile(null); setAnalysisText(''); }}>
          <div className="modal modal--wide" style={{ maxWidth: 780 }} onClick={e => e.stopPropagation()}>
            <div className="modal-header">
              <h2 className="modal-title" style={{ display: 'flex', alignItems: 'center', gap: 8 }}><Icon name="folder" size={18} /> {t.dashboard.filesModal}</h2>
              <button className="modal-close" onClick={() => { setShowFiles(false); setAnalyzeFile(null); setAnalysisText(''); }}><Icon name="close" size={18} /></button>
            </div>

            {filesLoading ? (
              <div style={{ padding: '2rem', textAlign: 'center', color: '#6b7280' }}>{t.dashboard.loading}</div>
            ) : files.length === 0 ? (
              <div style={{ padding: '2rem', textAlign: 'center', color: '#6b7280' }}>{t.dashboard.noFiles}</div>
            ) : (
              <div className="table-wrapper" style={{ maxHeight: analyzeFile ? '200px' : '400px', overflowY: 'auto' }}>
                <table className="data-table">
                  <thead>
                    <tr>
                      <th>{t.dashboard.colNum}</th>
                      <th>{t.dashboard.colName}</th>
                      <th>{t.dashboard.colRows}</th>
                      <th>{t.dashboard.colRecords}</th>
                      <th>{t.dashboard.colDate}</th>
                      <th>{t.dashboard.colAction}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {files.map((f, i) => (
                      <tr key={f.id} style={{ background: activeFileIds.includes(f.id) ? 'var(--c-success-bg)' : analyzeFile?.id === f.id ? '#fefce8' : undefined }}>
                        <td>{i + 1}</td>
                        <td><strong>{f.originalName}</strong>{activeFileIds.includes(f.id) && <span style={{ marginRight: '6px', fontSize: '0.75rem', background: 'var(--c-success-bg)', color: 'var(--c-success)', borderRadius: '4px', padding: '2px 6px' }}>{t.dashboard.active}</span>}</td>
                        <td>{f.rowCount.toLocaleString('ar-IQ-u-nu-latn')}</td>
                        <td>{f._count?.sales?.toLocaleString('ar-IQ-u-nu-latn') ?? '—'}</td>
                        <td>{fmtDate(f.uploadedAt)}</td>
                        <td style={{ display: 'flex', gap: '6px' }}>
                          <button
                            className="btn btn--primary"
                            style={{ padding: '4px 12px', fontSize: '0.8rem', background: activeFileIds.includes(f.id) ? 'var(--c-success)' : undefined }}
                            onClick={() => { onFileActivated(f.id); }}
                          >
                            {activeFileIds.includes(f.id) ? t.dashboard.deactivate : t.dashboard.activate}
                          </button>
                          <button
                            className="btn btn--secondary"
                            style={{ padding: '4px 12px', fontSize: '0.8rem' }}
                            onClick={() => runAnalysis(f)}
                            disabled={analyzeLoading}
                          >
                            {analyzeLoading && analyzeFile?.id === f.id ? <Icon name="loading" size={13} className="icon-spin" /> : t.dashboard.analyze}
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}

            {/* Analysis result */}
            {analyzeFile && (
              <div style={{ marginTop: '1rem' }}>
                <div style={{ fontWeight: 600, marginBottom: '0.5rem', color: '#374151' }}>
                  {t.dashboard.analysisLabel} <em>{analyzeFile.originalName}</em>
                </div>
                {analyzeLoading ? (
                  <div style={{ padding: '1.5rem', textAlign: 'center', color: '#6b7280' }}>
                    {t.dashboard.analyzing}
                  </div>
                ) : analysisText ? (
                  <div style={{ maxHeight: 360, overflowY: 'auto', border: '1px solid #e5e7eb', borderRadius: 8, padding: '0.75rem' }}>
                    <AnalysisRenderer text={analysisText} />
                    <ReportAiButton feature="file-analysis" question={analyzeFile.originalName} content={analysisText} />
                  </div>
                ) : null}
              </div>
            )}
          </div>
        </div>
      )}


    </div>
  );
}
