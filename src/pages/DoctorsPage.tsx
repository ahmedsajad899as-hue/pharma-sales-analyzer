import { Star } from 'lucide-react';
import { useState, useEffect, useCallback, useRef, useMemo, Fragment } from 'react';
import { useBackHandler, usePopupBack } from '../hooks/useBackHandler';
import { useAuth, isMarketerUser } from '../context/AuthContext';
import DoctorVisitsImportModal from '../components/DoctorVisitsImportModal';
import { type Src, type SourceTotals } from '../components/PharmacySourceBits';
import PharmacyComparePopup, { type ComparePopupState } from '../components/PharmacyComparePopup';
import { pharmacyKey, matchNetPharmacies } from '../lib/pharmacyKey';
import { Icon } from '../config/icons';
import { sendEngagementPing, sendSearchPingDebounced } from '../lib/engagementPing';
import * as XLSX from 'xlsx';
import { ProvinceScopeSwitch, useProvinceRepScope, useProvinceViewMode, filterByProvinceScope, hasProvinceReps, sortRepsByProvince, groupRepsByProvince } from '../components/ProvinceRepsToggle';
import type { RepProvince } from '../components/ProvinceRepsToggle';
import { usePageActive } from '../context/PageActiveContext';
import { useExternalRepLinks, ExternalLinkMark, ExternalLinkLegend } from '../components/ExternalLinkMark';
import RepLinkPrompt from '../components/RepLinkPrompt';
import DofiedLink from '../components/DofiedLink';
import { dofiedPeriod } from '../utils/dofiedLink';

const API = import.meta.env.VITE_API_URL || '';

// ── Smart Search Component ─────────────────────────────────────
function SmartSearch({ value, onChange, suggestions, placeholder, style, inputStyle, onKeyDown, autoFocus }: {
  value: string;
  onChange: (v: string) => void;
  suggestions: string[];
  placeholder?: string;
  style?: React.CSSProperties;
  inputStyle?: React.CSSProperties;
  onKeyDown?: (e: React.KeyboardEvent<HTMLInputElement>) => void;
  autoFocus?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const q = value.trim().toLowerCase();
  const filtered = q.length >= 1
    ? suggestions.filter(s => s.toLowerCase().includes(q) && s.toLowerCase() !== q).slice(0, 8)
    : [];
  usePopupBack(open && filtered.length > 0, () => setOpen(false), ref);

  useEffect(() => {
    const handler = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener('mousedown', handler);
    return () => document.removeEventListener('mousedown', handler);
  }, []);

  return (
    <div ref={ref} style={{ position: 'relative', ...style }}>
      <input
        value={value}
        autoFocus={autoFocus}
        onChange={e => { onChange(e.target.value); setOpen(true); }}
        onFocus={() => setOpen(true)}
        onKeyDown={onKeyDown}
        placeholder={placeholder || 'بحث...'}
        style={{ width: '100%', padding: '7px 12px', borderRadius: 8, border: '1.5px solid var(--c-border)', fontSize: 13, outline: 'none', boxSizing: 'border-box', direction: 'rtl', ...inputStyle }}
      />
      {open && filtered.length > 0 && (
        <div style={{
          position: 'absolute', top: '100%', right: 0, left: 0, zIndex: 200,
          background: '#fff', border: '1px solid var(--c-border)', borderRadius: 8,
          boxShadow: '0 4px 16px rgba(0,0,0,0.1)', marginTop: 2, overflow: 'hidden',
        }}>
          {filtered.map(s => (
            <div key={s} onMouseDown={() => { onChange(s); setOpen(false); }}
              style={{ padding: '8px 14px', cursor: 'pointer', fontSize: 13, direction: 'rtl', borderBottom: '1px solid var(--c-border-light)' }}
              onMouseEnter={e => (e.currentTarget.style.background = 'var(--c-bg)')}
              onMouseLeave={e => (e.currentTarget.style.background = '#fff')}>
              {s}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

interface Area   { id: number; name: string; }
interface Item   { id: number; name: string; }
interface Doctor {
  id: number;
  name: string;
  specialty?: string;
  pharmacyName?: string;
  className?: string;
  notes?: string;
  isActive: boolean;
  area?: Area;
  targetItem?: Item;
}

interface VisitRecord {
  id: number;
  visitDate: string;
  feedback: string;
  feedbackSource?: string | null;
  notes?: string;
  item?: Item;
  geoCorrect?: boolean | null;
  repName?: string | null;
}
interface VisitDoctor {
  id: number; name: string; specialty?: string;
  pharmacyName?: string; className?: string | null;
  area?: { id: number; name: string } | null;
  rawArea?: string | null; // نص المنطقة كما ورد في الملف — خانة «منطقة غير معلومة»
  targetItem?: Item; isActive: boolean;
  visited: boolean; isWriting: boolean;
  visits: VisitRecord[];
}
interface HiddenVisit {
  id: number; visitDate: string; repName: string | null;
  doctorName: string | null; areaName: string | null; linkedToSurvey: boolean;
}
/** خانة «منطقة غير معلومة» (server/lib/unknownAreaVisits.js) */
const UNKNOWN_AREA_ID = -1;
interface VisitArea {
  id: number | null; name: string;
  totalDoctors: number; visitedCount: number; writingCount: number; totalVisits: number;
  doctors: VisitDoctor[];
}

const FEEDBACK_LABEL: Record<string, { label: string; color: string; bg: string }> = {
  writing:       { label: 'يكتب ✓',        color: 'var(--c-accent)', bg: 'var(--c-accent-light)' },
  interested:    { label: 'مهتم',           color: 'var(--c-text-secondary)', bg: 'var(--c-bg)' },
  stocked:       { label: 'مخزن',           color: 'var(--c-text-secondary)', bg: 'var(--c-bg)' },
  not_interested:{ label: 'غير مهتم',       color: 'var(--c-text-secondary)', bg: 'var(--c-bg)' },
  unavailable:   { label: 'غير متواجد',     color: 'var(--c-text-muted)', bg: 'var(--c-bg)' },
  pending:       { label: 'لم يُقرر',       color: 'var(--c-text-muted)', bg: 'var(--c-bg)' },
};

function fmt(dateStr: string) {
  const d = new Date(dateStr);
  return `${d.getDate()}/${d.getMonth()+1}/${d.getFullYear()}`;
}

interface NetPharm {
  name: string; areaName: string; repName?: string;
  totalOrders: number; totalValue: number;
  returnsQty: number; returnsValue: number;
  lastOrder: string | null;
}

interface PharmOrderEntry { date: string; qty: number; value: number; rep: string; type: string; source?: Src; }
interface PharmByItem { name: string; orders: PharmOrderEntry[]; totalQty: number; totalValue: number; }
interface PharmDetailData { byItem: PharmByItem[]; totalOrders: number; sourceTotals?: SourceTotals; mergedFrom?: { id: number; fromName: string }[]; }

// مفتاح المطابقة الموحّد للصيدليات — نفس قواعد السيرفر (server/lib/pharmacyKey.js)
function normPharm(s: string) {
  return pharmacyKey(s);
}

function findNetMatches(pharmName: string, list: NetPharm[], areaName?: string | null): { exact: NetPharm | null; similar: NetPharm[] } {
  const q = normPharm(pharmName);
  const exact = list.find(p => normPharm(p.name) === q) ?? null;
  // When areaName provided, restrict similar matches to that area only
  const pool = areaName
    ? list.filter(p => normPharm(p.areaName) === normPharm(areaName))
    : list;
  const similar = pool.filter(p => {
    const n = normPharm(p.name);
    return n !== q && (n.includes(q) || q.includes(n));
  }).slice(0, 6);
  return { exact, similar };
}

function getAreaPharmStats(
  doctors: Array<{ pharmacyName?: string | null }>,
  netList: NetPharm[]
): { total: number; withSales: string[]; withReturnsOnly: string[]; noData: string[] } {
  const names = [...new Set(
    doctors.map(d => d.pharmacyName?.trim()).filter((n): n is string => Boolean(n))
  )];
  const withSales: string[] = [];
  const withReturnsOnly: string[] = [];
  const noData: string[] = [];
  for (const name of names) {
    const { exact } = findNetMatches(name, netList);
    if (exact && exact.totalValue > 0) withSales.push(name);
    else if (exact) withReturnsOnly.push(name);
    else noData.push(name);
  }
  return { total: names.length, withSales, withReturnsOnly, noData };
}

// O(1) lookup version — uses a pre-normalised Map instead of scanning the array
// Deduplication is done by NORMALISED name so "ص الوافي" and "الوافي" count as one
function getAreaPharmStatsFast(
  doctors: Array<{ pharmacyName?: string | null }>,
  normMap: Map<string, NetPharm>
): { total: number; withSales: string[]; withReturnsOnly: string[]; noData: string[] } {
  // Build a map: normalisedKey → first raw name seen (deduplicates by normalised name)
  const seen = new Map<string, string>();
  for (const d of doctors) {
    const raw = d.pharmacyName?.trim();
    if (!raw) continue;
    const key = normPharm(raw);
    if (!seen.has(key)) seen.set(key, raw);
  }
  const withSales: string[] = [];
  const withReturnsOnly: string[] = [];
  const noData: string[] = [];
  for (const [normKey, rawName] of seen) {
    const exact = normMap.get(normKey) ?? null;
    if (exact && exact.totalValue > 0) withSales.push(rawName);
    else if (exact) withReturnsOnly.push(rawName);
    else noData.push(rawName);
  }
  return { total: seen.size, withSales, withReturnsOnly, noData };
}

interface OtherProvinceVisit { areaName: string; count: number; }
/** زيارات مندوبي العرض الحالي في محافظات خارجه: لا تدخل أرقامه، وتُذكر هنا كي لا تختفي. */
function OtherProvinceNote({ rows }: { rows: OtherProvinceVisit[] }) {
  if (!rows.length) return null;
  return (
    <div style={{ marginBottom: 12, fontSize: 12.5, color: '#64748b', direction: 'rtl' }}>
      زيارات في محافظات أخرى غير محسوبة هنا: {rows.map(r => `${r.areaName} (${r.count})`).join('، ')}
    </div>
  );
}

/** أشهر التيم ليدر: شريط واحد بعرض الشاشة — «الكل» ثم آخر أربعة أشهر، بلا أيام. */
type MonthPick = { month: number; year: number };
function MonthBar({ options, value, onChange }: { options: (MonthPick & { label: string })[]; value: MonthPick | null; onChange: (v: MonthPick | null) => void }) {
  // شهر أقدم مختار تلقائياً (آخر شهر فيه بيانات) يبقى ظاهراً في الشريط
  const listed = !value || options.some(o => o.month === value.month && o.year === value.year);
  const all = [{ key: 'all', label: 'الكل', pick: null as MonthPick | null },
    ...options.map(o => ({ key: `${o.month}-${o.year}`, label: o.label, pick: { month: o.month, year: o.year } })),
    ...(listed || !value ? [] : [{ key: `${value.month}-${value.year}`, label: `${value.month}/${String(value.year).slice(2)}`, pick: value }])];
  return (
    <div role="group" aria-label="الشهر" style={{ display: 'flex', gap: 2, padding: 2, marginBottom: 12, borderRadius: 10, border: '1px solid var(--c-border)', background: '#fff', maxWidth: 520 }}>
      {all.map(o => {
        const active = o.pick ? o.pick.month === value?.month && o.pick.year === value?.year : !value;
        return (
          <button key={o.key} type="button" aria-pressed={active} onClick={() => onChange(o.pick)}
            style={{ flex: o.pick ? '1 1 0' : '0 0 auto', padding: '5px 6px', border: 'none', borderRadius: 8, whiteSpace: 'nowrap', cursor: 'pointer', fontFamily: 'inherit',
              fontSize: 11, fontWeight: active ? 700 : 500, background: active ? 'var(--c-accent-light)' : 'transparent', color: active ? 'var(--c-accent)' : 'var(--c-text-secondary)' }}>{o.label}</button>
        );
      })}
    </div>
  );
}

export default function DoctorsPage() {
  const { token, user, hasFeature } = useAuth();
  const isCommercialRep = user?.role === 'commercial_rep';
  const FIELD_ROLES = ['user', 'scientific_rep', 'supervisor', 'commercial_rep'];
  const isFieldRep  = FIELD_ROLES.includes(user?.role ?? '');
  const canSeePharmNet = ['company_manager', 'team_leader', 'office_manager', 'office_employee', 'office_hr'].includes(user?.role ?? '');
  // «قائمة الطلبات» (تعليم طبيب لتذكير المدير بتضمينه بالبلان القادم) قرار
  // مدير حصراً — لا تظهر لموظف المكتب ولا أي دور آخر غير هذه الثلاثة.
  // المسوّق يزور الصيدليات فقط: تبويب الزيارات وحده، بعرض الصيدليات، بلا قائمة الأطباء والأرشيف.
  // من كانت له قائمة الأطباء أو الأرشيف فقط تبقى له الصفحة عبر الزيارات، بدل صفحة فارغة.
  const isMarketer = isMarketerUser(user);
  const canSeeWishlist = !isMarketer && ['team_leader', 'company_manager', 'product_manager'].includes(user?.role ?? '');
  const showDoctorFields    = hasFeature('doctor_fields');
  // التيم ليدر: الزيارات وحدها وبشكل مبسّط — بلا الأطباء والأرشيف وأيام الشهر وفلاتر القائمة وطلبات المندوبين (طلب 2026-12-31).
  const isTL                = user?.role === 'team_leader';
  const showVisitAnalysis   = hasFeature('visit_analysis_tab') || ((isMarketer || isTL) && (hasFeature('doctors_list_tab') || hasFeature('archive_tab')));
  const showDoctorsList     = !isMarketer && !isTL && hasFeature('doctors_list_tab');
  const showMyVisits        = hasFeature('my_visits_tab');
  const showPharmacies      = hasFeature('pharmacies_tab');
  const showArchiveTab      = !isMarketer && !isTL && hasFeature('archive_tab');
  const showVisitsImport    = !isMarketer && hasFeature('visits_import');
  const [showVisitsImportModal, setShowVisitsImportModal] = useState(false);
  const [visitsImportMsg, setVisitsImportMsg] = useState('');
  // ملف زيارات رفعه بوت تلكرام واستُخرج بالخادم (PendingVisitsImport) — بانتظار
  // مراجعة يدوية هنا؛ null = لا يوجد. visitsModalInitialData يُملأ فقط حين يُفتح
  // المودال عبر زر "إكمال المطابقة" بالشريط (لا عبر زر الرفع اليدوي العادي).
  const [pendingVisitsImport, setPendingVisitsImport] = useState<any>(null);
  const [visitsModalInitialData, setVisitsModalInitialData] = useState<any>(null);
  const H = () => ({ Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' });

  // ── «استيراد الكولات من دوفايد» (ميزة اشتراك visits_dofied_pull) ──────────
  // السحب يجري بالخادم في الخلفية (من آخر يوم فيه كولات لمندوبي الحساب ← اليوم،
  // بلا ما رُفع سابقاً)، والنتيجة تصير ملفاً معلَّقاً تُفتح له نافذة التدقيق نفسها.
  const showDofiedPull = !isMarketer && !isFieldRep && hasFeature('visits_dofied_pull');
  const [dofiedInfo, setDofiedInfo] = useState<{ enabled?: boolean; window?: { from: string; to: string; lastPulled?: string | null } | null; repCount?: number; configured?: boolean; job?: any } | null>(null);
  const [dofiedJob, setDofiedJob] = useState<any>(null);
  const dofiedPollRef = useRef<number | null>(null);

  const openPendingVisitsImport = async () => {
    try {
      const j = await (await fetch(`${API}/api/doctors/visits/pending-import`, { headers: H() })).json();
      if (j.success && j.data) {
        setPendingVisitsImport(j.data);
        setVisitsModalInitialData(j.data);
        setShowVisitsImportModal(true);
      }
    } catch { /* الشريط يبقى طريقاً بديلاً */ }
  };

  // الاستطلاع على /status الخفيف (2026-11-29) — المسار الكامل يحسب المدى في كل طلب فيأخذ
  // ثوانيَ ويزاحم السحب نفسه. المدى يُحدَّث مرة واحدة بعد انتهاء السحب.
  const refreshDofiedInfo = () => {
    fetch(`${API}/api/doctors/visits/dofied-pull`, { headers: H(), cache: 'no-store' })
      .then(r => r.json()).then(j => { if (j.success) setDofiedInfo(j.data); }).catch(() => {});
  };
  const pollDofied = () => {
    if (dofiedPollRef.current) window.clearTimeout(dofiedPollRef.current);
    dofiedPollRef.current = window.setTimeout(async () => {
      try {
        const j = await (await fetch(`${API}/api/doctors/visits/dofied-pull/status`, { headers: H(), cache: 'no-store' })).json();
        if (!j.success) { pollDofied(); return; }
        const job = j.data.job;
        setDofiedJob(job);
        if (job?.state === 'running') { pollDofied(); return; }
        refreshDofiedInfo();
        if (job?.state === 'done' && job.imported > 0) { openPendingVisitsImport(); return; }
        // السحب يعيش في ذاكرة الخادم — تحديث للخادم أثناءه يمحوه، فكان الزر يتوقّف بصمت
        const msg = !job ? '⚠️ دوفايد: انقطع السحب لأن الخادم أُعيد تشغيله — اضغط الزر مرة أخرى'
          : job.state === 'error' ? `⚠️ دوفايد: ${job.message}` : `☁️ ${job.message}`;
        setVisitsImportMsg(msg);
        setTimeout(() => setVisitsImportMsg(''), 15000);
      } catch { pollDofied(); }
    }, 1500); // /status خفيف (ذاكرة فقط) ⇒ استطلاع أسرع يفتح نافذة التدقيق فور انتهاء السحب
  };

  useEffect(() => {
    if (!showDofiedPull) return;
    fetch(`${API}/api/doctors/visits/dofied-pull`, { headers: H() })
      .then(r => r.json())
      .then(j => {
        if (!j.success) return;
        setDofiedInfo(j.data);
        if (j.data.job?.state === 'running') { setDofiedJob(j.data.job); pollDofied(); }
      })
      .catch(() => {});
    return () => { if (dofiedPollRef.current) window.clearTimeout(dofiedPollRef.current); };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [showDofiedPull]);

  const startDofiedPull = async () => {
    if (pendingVisitsImport) { alert('لديك ملف زيارات بانتظار المراجعة — أكمله أو ألغِه أولاً.'); return; }
    const w = dofiedInfo?.window;
    if (w && !confirm(`سحب كولات مندوبيك من دوفايد من ${w.from} إلى ${w.to}؟\n${w.lastPulled ? `آخر يوم مسحوب: ${w.lastPulled} — يُعاد احتياطاً لأنه ربما سُحب ناقصاً.\n` : 'لا كولات مسحوبة مؤخراً — يبدأ من أول الشهر.\n'}الكولات المرفوعة سابقاً لن تتكرّر، وكل شيء يُعرض عليك للتدقيق قبل الحفظ.`)) return;
    try {
      const res = await fetch(`${API}/api/doctors/visits/dofied-pull`, { method: 'POST', headers: H() });
      const j = await res.json();
      if (!j.success) { alert(j.error || 'تعذّر بدء السحب'); return; }
      setDofiedJob(j.data);
      pollDofied();
    } catch { alert('تعذّر الوصول إلى الخادم'); }
  };
  const dofiedRunning = dofiedJob?.state === 'running';

  // الملف المعلَّق قد يُنشأ والصفحة مفتوحة (سحب الماستر أدمن اليومي/«سحب الآن»، بوت
  // تلكرام) — والصفحة تبقى مركَّبة بعد أول زيارة، فالفحص يُعاد عند العودة إليها وعند
  // رجوع التركيز للمتصفح، لا عند التركيب فقط (2026-11-27: ملف دوفايد لم يظهر).
  const pageActive = usePageActive();
  useEffect(() => {
    if ((!showVisitsImport && !showDofiedPull) || isFieldRep || !pageActive) return;
    let alive = true;
    const check = () => {
      fetch(`${API}/api/doctors/visits/pending-import`, { headers: H(), cache: 'no-store' })
        .then(r => r.json())
        .then(j => { if (alive && j.success) setPendingVisitsImport(j.data || null); })
        .catch(() => {});
    };
    check();
    const onVisible = () => { if (document.visibilityState === 'visible') check(); };
    document.addEventListener('visibilitychange', onVisible);
    return () => { alive = false; document.removeEventListener('visibilitychange', onVisible); };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [showVisitsImport, showDofiedPull, isFieldRep, pageActive]);

  // بلا confirm هنا عمداً — كل نقطة استدعاء (الشريط أو زر المودال الداخلي) تؤكّد بنفسها أولاً.
  const cancelPendingVisitsImport = async () => {
    try { await fetch(`${API}/api/doctors/visits/pending-import`, { method: 'DELETE', headers: H() }); } catch { /* best-effort */ }
    setPendingVisitsImport(null);
    setVisitsModalInitialData(null);
    setShowVisitsImportModal(false);
  };

  // ── Tab ──────────────────────────────────────────────────────
  const [activeTab, setActiveTab] = useState<'list' | 'visits' | 'pharmacies' | 'myvisits' | 'archive'>(() => {
    // Always open on the Visits tab when it's available (user preference) —
    // ignore the previously-saved tab so entering the page always lands on الزيارات.
    if (showVisitAnalysis) return 'visits';
    if (showArchiveTab) return 'archive';
    const saved = localStorage.getItem('doctors_active_tab');
    return (saved && ['list','visits','pharmacies','myvisits','archive'].includes(saved)) ? saved as any : 'list';
  });
  useEffect(() => { localStorage.setItem('doctors_active_tab', activeTab); }, [activeTab]);

  // Redirect away from a tab that was disabled via permissions
  useEffect(() => {
    const allowed: Record<string, boolean> = {
      visits:      showVisitAnalysis,
      list:        showDoctorsList,
      myvisits:    isCommercialRep && showMyVisits,
      pharmacies:  isCommercialRep && showPharmacies,
      archive:     showArchiveTab,
    };
    if (!allowed[activeTab]) {
      const fallback = (['visits', 'list', 'archive', 'myvisits', 'pharmacies'] as const).find(t => allowed[t]);
      if (fallback) setActiveTab(fallback);
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [showVisitAnalysis, showDoctorsList, showMyVisits, showPharmacies, showArchiveTab]);

  // ── Doctors list ─────────────────────────────────────────────
  const [doctors, setDoctors]   = useState<Doctor[]>([]);
  const [areas, setAreas]       = useState<Area[]>([]);
  const [items, setItems]       = useState<Item[]>([]);
  const [loading, setLoading]   = useState(true);
  const [error, setError]       = useState('');
  const [search, setSearch]     = useState('');
  const [filterArea, setFilterArea] = useState<string>('all');
  const [filterClass, setFilterClass] = useState<string>('all');

  // modal
  const [modal, setModal]     = useState<'add' | 'edit' | null>(null);
  const [selected, setSelected] = useState<Doctor | null>(null);
  const [saving, setSaving]   = useState(false);

  // form
  const [fName, setFName]               = useState('');
  const [fSpecialty, setFSpecialty]     = useState('');
  const [fPharmacy, setFPharmacy]       = useState('');
  const [fNotes, setFNotes]             = useState('');
  const [fAreaId, setFAreaId]           = useState('');
  const [fAreaName, setFAreaName]       = useState('');
  const [fAreaSugg, setFAreaSugg]       = useState<Area[]>([]);
  const [fAreaShowSugg, setFAreaShowSugg] = useState(false);
  const [fItemId, setFItemId]           = useState('');
  const [fItemName, setFItemName]       = useState('');
  const [fItemSugg, setFItemSugg]       = useState<Item[]>([]);
  const [fItemShowSugg, setFItemShowSugg] = useState(false);
  const [fActive, setFActive]           = useState(true);

  // excel import
  const fileRef = useRef<HTMLInputElement>(null);
  const [importing, setImporting]     = useState(false);
  const [importResult, setImportResult] = useState<{
    imported: number; skipped: number; errors: any[];
    colMap?: Record<string, string | null>;
    detectedCols?: string[];
    error?: string; hint?: string;
  } | null>(null);
  const [showImportPanel, setShowImportPanel] = useState(false);

  // ── Visits analysis ─────────────────────────────────────────
  const [visitAreas, setVisitAreas]         = useState<VisitArea[]>([]);
  const [noAreaStats, setNoAreaStats]       = useState<{ total: number; visited: number; writing: number; totalVisits: number }>({ total: 0, visited: 0, writing: 0, totalVisits: 0 });
  const [hiddenVisits, setHiddenVisits]     = useState<HiddenVisit[]>([]);
  const [otherProvVisits, setOtherProvVisits] = useState<OtherProvinceVisit[]>([]);
  // عدد الزيارات لكل يوم من الشهر المختار — يلوّن شريط أيام الشهر بجانب فلتر الشهر
  const [visitDayCounts, setVisitDayCounts] = useState<Record<number, number>>({});
  // يوم مختار من شريط الأيام — مربوط بشهره، فتغيير الشهر يُلغيه تلقائياً بلا جلب مزدوج
  const [visitDaySel, setVisitDaySel] = useState<{ month: number; year: number; day: number } | null>(null);
  const [showHiddenVisits, setShowHiddenVisits] = useState(false);
  const [visitLoading, setVisitLoading]     = useState(false);
  const [visitMonthFilter, setVisitMonthFilter] = useState<{ month: number; year: number } | null>(null);
  const visitDayFilter = visitDaySel && visitMonthFilter && visitDaySel.month === visitMonthFilter.month && visitDaySel.year === visitMonthFilter.year
    ? visitDaySel.day : null;
  // يمنع تحميل الزيارات بفلتر "الكل" أولاً ثم إعادته فوراً بفلتر الشهر الافتراضي
  // بمجرد وصوله (كانا يُطلَقان معاً عند فتح الصفحة فتُستدعى visits-by-area مرتين
  // متتاليتين — الأولى مهدورة بالكامل — وتضاعف وقت الانتظار الظاهر للمستخدم).
  const [visitMonthReady, setVisitMonthReady] = useState(false);
  const [showVisitMonthPicker, setShowVisitMonthPicker] = useState(false);
  // ── Rep filter (for managers only) ─────────────────────────
  interface ManagerCompany { id: number; name: string; }
  interface ManagerRep { userId: number; name: string; linkedRepId: number | null; company: ManagerCompany | null; isProvinceMember?: boolean; provinces?: RepProvince[]; isLeader?: boolean; teamLeader?: { userId: number; name: string } | null; }
  const [managerRepsAll, setManagerReps]    = useState<ManagerRep[]>([]);
  // بغداد افتراضياً؛ زر «مندوبي المحافظات» يعرضهم وحدهم. يُرسَل للخادم كـ
  // provinceScope فتُفصل أرقام «الكل» نفسها لا شرائح المندوبين فقط.
  const [provinceChoice, setOnlyProvince] = useProvinceRepScope('calls-analysis', { persist: false }); // تفتح الصفحة على بغداد دائماً
  // تيم ليدر محافظة (من الخادم): مندوبوه المباشرون كلهم في قائمة واحدة — بلا بغداد/محافظات
  // ولا طريقة عرض ولا زر استيراد.
  const [isProvinceLeader, setIsProvinceLeader] = useState(false);
  const onlyProvince = isProvinceLeader || provinceChoice;
  // علامة «مربوط بدوفايد» على شرائح المندوبين (D خضراء / حمراء مفرّغة)
  const dofiedLinks = useExternalRepLinks('userIds', useMemo(() => managerRepsAll.map(r => r.userId), [managerRepsAll]));
  const managerReps = useMemo(() => {
    const list = isProvinceLeader ? managerRepsAll : filterByProvinceScope(managerRepsAll, onlyProvince);
    return onlyProvince ? sortRepsByProvince(list) : list;
  }, [managerRepsAll, onlyProvince, isProvinceLeader]);
  const provinceParam: 'baghdad' | 'province' | null = hasProvinceReps(managerRepsAll) ? (onlyProvince ? 'province' : 'baghdad') : null;
  // العرض الثاني لمندوبي المحافظات: محافظة ← مندوبوها وزياراتهم من كل الشركات
  const [provinceViewMode, setProvinceViewMode] = useProvinceViewMode('calls-analysis');
  const byProvinceView = !isProvinceLeader && onlyProvince && provinceViewMode === 'province';
  const provinceGroups = useMemo(() => groupRepsByProvince(managerReps).filter(g => g.id !== null), [managerReps]);
  const [visitProvinceFilter, setVisitProvinceFilter] = useState<number | null>(null); // null = لم يُختر بعد ⇒ أول محافظة
  // عرض المحافظة يعرض محافظة واحدة دائماً: المختارة، وإلا أولى المحافظات بترتيب النظام
  const activeProvinceId = byProvinceView
    ? (provinceGroups.some(g => g.id === visitProvinceFilter) ? visitProvinceFilter : provinceGroups[0]?.id ?? null)
    : null;
  const provinceIdParam = activeProvinceId;
  // وسم المحافظة على الشرائح يفيد فقط حين تختلف المحافظات بين المندوبين
  const showProvinceTag = onlyProvince && new Set(managerReps.map(r => (r.provinces ?? []).map(p => p.id).join())).size > 1;
  const [managerCompanies, setManagerCompanies] = useState<ManagerCompany[]>([]);
  const [visitRepChoice, setVisitRepFilter] = useState<number | null>(null); // null = all
  // فلترة إضافية بـ«الشركة الرئيسية» — للأدوار المكتبية (مدير/HR/موظف المكتب) التي تشرف على أكثر من شركة.
  // اختيار شركة يُظهر زيارات كل مندوبيها مجتمعة، ويضيّق قائمة شرائح المندوبين أدناه.
  const [visitCompanyChoice, setVisitCompanyFilter] = useState<number | null>(null); // null = all companies
  // مندوبو المحافظات بلا خيار «الكل»: شركة واحدة ومندوب واحد دائماً. ما لم يختر المستخدم
  // (أو صار اختياره خارج القائمة) يُعتمد الأول — مشتقّ لا useEffect، فلا يخرج طلب للخادم
  // بنطاق «الكل» قبل أن يستقرّ الاختيار.
  const provinceCompanies = useMemo(
    () => (onlyProvince ? managerCompanies.filter(c => managerReps.some(r => r.company?.id === c.id)) : managerCompanies),
    [onlyProvince, managerCompanies, managerReps],
  );
  const visitCompanyFilter = onlyProvince && !byProvinceView && provinceCompanies.length > 0
    ? (provinceCompanies.some(c => c.id === visitCompanyChoice) ? visitCompanyChoice : provinceCompanies[0].id)
    : visitCompanyChoice;
  const visitRepCandidates = useMemo(() => {
    if (byProvinceView) return provinceGroups.find(g => g.id === activeProvinceId)?.reps ?? managerReps;
    return visitCompanyFilter === null ? managerReps : managerReps.filter(rep => rep.company?.id === visitCompanyFilter);
  }, [byProvinceView, provinceGroups, activeProvinceId, managerReps, visitCompanyFilter]);
  const visitRepFilter = onlyProvince
    ? (visitRepCandidates.some(r => r.userId === visitRepChoice) ? visitRepChoice : visitRepCandidates[0]?.userId ?? null)
    : visitRepChoice;

  // فترة زر R (تقارير المندوب في دوفايد): اليوم المختار، وإلا الشهر المختار
  const dofiedPer = useMemo<[string, string] | null>(() => {
    if (!visitMonthFilter) return null;
    const ym = `${visitMonthFilter.year}-${String(visitMonthFilter.month).padStart(2, '0')}`;
    if (!visitDayFilter) return dofiedPeriod(ym);
    const d = `${ym}-${String(visitDayFilter).padStart(2, '0')}`;
    return [d, d];
  }, [visitMonthFilter, visitDayFilter]);

  // ── ملخص كل المندوبين دفعة واحدة (زر «كل المندوبين» — نظير زر «كل المندوبين
  // العلميين» في خانة التقارير لكن لبيانات الزيارات لا المبيعات) ──────────────
  interface RepVisitsAreaRow {
    areaName: string; totalDoctors: number; visitedDoctors: number; doctorVisitCount: number;
    totalPharmacies: number; pharmacyVisitCount: number;
  }
  interface RepVisitsDayRow { day: number; doctorVisitCount: number; pharmacyVisitCount: number; }
  interface RepVisitsSummaryRow {
    userId: number; name: string; company: ManagerCompany | null;
    totalDoctors: number; visitedDoctors: number; doctorVisitCount: number;
    totalPharmacies: number; pharmacyVisitCount: number; coveragePct: number;
    /** المتوقَّع الشهري من معايير المكتب (زيارات/يوم × أيام العمل) — كان 150 مزروعاً */
    expectedDoctorVisits?: number;
    visitedPharmacies?: number; activeDays?: number; repId?: number | null;
    provinceName?: string | null;
    /** تغطية بقسمين بأهداف ثابتة: أطباء ÷ 140، صيدليات ÷ 200 */
    doctorTarget?: number; pharmacyTarget?: number;
    doctorCoveragePct?: number; pharmacyCoveragePct?: number;
    otherProvinceDoctorVisits?: OtherProvinceVisit[]; otherProvincePharmacyVisits?: OtherProvinceVisit[];
    areas: RepVisitsAreaRow[]; days: RepVisitsDayRow[];
  }
  const [showRepsSummaryModal, setShowRepsSummaryModal]           = useState(false);
  const [repsSummaryLoading, setRepsSummaryLoading]               = useState(false);
  const [repsSummaryData, setRepsSummaryData]                     = useState<RepVisitsSummaryRow[] | null>(null);
  const [repsSummaryCompanies, setRepsSummaryCompanies]           = useState<ManagerCompany[]>([]);
  const [repsSummaryCompanyFilter, setRepsSummaryCompanyFilter]   = useState<Set<number>>(new Set()); // فارغ = كل الشركات
  const [repsSummaryViewMode, setRepsSummaryViewMode]             = useState<'list' | 'pivot'>('list');
  const [repsSummaryMetricRaw, setRepsSummaryMetric]              = useState<'doctors' | 'pharmacies'>('doctors');
  const repsSummaryMetric = isMarketer ? 'pharmacies' : repsSummaryMetricRaw;
  const [expandedRepsSummaryUserId, setExpandedRepsSummaryUserId] = useState<number | null>(null);
  // Manager wishlist view — show each rep's wishlist
  interface RepWishEntry { doctorId: number; doctorName: string; specialty?: string; pharmacyName?: string; areaName?: string; itemName?: string; }
  interface RepWishData  { rep: { id: number; name: string }; wishlist: RepWishEntry[]; loading: boolean; open: boolean; openDetails: Set<number>; }
  const [repWishlists, setRepWishlists]     = useState<Record<number, RepWishData>>({});
  const [teamWishList, setTeamWishList]     = useState<Array<{ rep: { id: number; name: string }; wishlist: RepWishEntry[] }>>([]);
  const [teamWishLoaded, setTeamWishLoaded] = useState(false);
  const [teamWishLoading, setTeamWishLoading] = useState(false);
  const [teamWishPanelOpen, setTeamWishPanelOpen] = useState(false);

  const loadTeamWishlists = () => {
    if (teamWishLoading) return;
    setTeamWishLoading(true);
    fetch(`${API}/api/doctors/wishlist/teams`, { headers: { Authorization: `Bearer ${token}` } })
      .then(r => r.ok ? r.json() : { teams: [] })
      .then(data => {
        const teams: Array<{ rep: { id: number; name: string }; wishlist: RepWishEntry[] }> = data.teams ?? [];
        setTeamWishList(teams);
        setTeamWishLoaded(true);
        setTeamWishLoading(false);
        setRepWishlists(prev => {
          const next = { ...prev };
          for (const t of teams) {
            next[t.rep.id] = { rep: t.rep, wishlist: t.wishlist, loading: false, open: prev[t.rep.id]?.open ?? false, openDetails: prev[t.rep.id]?.openDetails ?? new Set() };
          }
          return next;
        });
      })
      .catch(() => { setTeamWishLoaded(true); setTeamWishLoading(false); });
  };

  const loadRepWishlist = (repUserId: number) => {
    setRepWishlists(prev => ({ ...prev, [repUserId]: { ...(prev[repUserId] ?? { rep: { id: repUserId, name: '' }, wishlist: [], openDetails: new Set() }), loading: true, open: true } }));
    fetch(`${API}/api/doctors/wishlist/rep/${repUserId}`, { headers: { Authorization: `Bearer ${token}` } })
      .then(r => r.ok ? r.json() : { rep: { id: repUserId, name: '—' }, wishlist: [] })
      .then(data => setRepWishlists(prev => ({ ...prev, [repUserId]: { rep: data.rep, wishlist: data.wishlist ?? [], loading: false, open: true, openDetails: prev[repUserId]?.openDetails ?? new Set() } })))
      .catch(() => setRepWishlists(prev => ({ ...prev, [repUserId]: { ...prev[repUserId], loading: false } })));
  };
  const [expandedAreas, setExpandedAreas]   = useState<Set<string>>(new Set());
  const [visitSearch, setVisitSearch]       = useState('');
  const [visitItemFilter, setVisitItemFilter] = useState('');
  const [showOnlyVisited, setShowOnlyVisited] = useState(false);  const [showCoveragePopup, setShowCoveragePopup] = useState(false);
  const coverageCardRef = useRef<HTMLDivElement>(null);
  const [showTotalPopup, setShowTotalPopup] = useState(false);
  const totalCardRef = useRef<HTMLDivElement>(null);
  const [expandedVisits, setExpandedVisits] = useState<Set<number>>(new Set());
  const [editingVisitItemId, setEditingVisitItemId] = useState<number | null>(null);
  const [savingVisitItemId, setSavingVisitItemId] = useState<number | null>(null);
  const [renamingPharmNotesId, setRenamingPharmNotesId] = useState<number | null>(null);
  const [openItemDropdowns, setOpenItemDropdowns] = useState<Set<number>>(new Set());
  const toggleItemDrop = (id: number, force?: boolean) => setOpenItemDropdowns(prev => {
    const next = new Set(prev);
    const open = force !== undefined ? force : !next.has(id);
    open ? next.add(id) : next.delete(id);
    return next;
  });
  // Per-user localStorage keys — prevents one user seeing another user's wish list
  const wishKey  = `wishedDoctors_${user?.id ?? 'guest'}`;
  const itemsKey = `wishedItems_${user?.id ?? 'guest'}`;
  const namesKey = `wishedDoctorNames_${user?.id ?? 'guest'}`;
  const infoKey  = `wishedDoctorInfo_${user?.id ?? 'guest'}`;

  const [wishedDoctors, setWishedDoctors] = useState<Set<number>>(() => {
    try { return new Set(JSON.parse(localStorage.getItem(`wishedDoctors_${user?.id ?? 'guest'}`) || '[]')); }
    catch { return new Set(); }
  });
  const [wishedItems, setWishedItems] = useState<Record<number, string>>(() => {
    try { return JSON.parse(localStorage.getItem(`wishedItems_${user?.id ?? 'guest'}`) || '{}'); }
    catch { return {}; }
  });
  // Doctor id→name cache stored so MonthlyPlansPage can display names
  const [wishedNames, setWishedNames] = useState<Record<number, string>>(() => {
    try { return JSON.parse(localStorage.getItem(`wishedDoctorNames_${user?.id ?? 'guest'}`) || '{}'); }
    catch { return {}; }
  });
  // Extra doctor info (specialty, pharmacy, area, addedBy)
  const [wishedInfo, setWishedInfo] = useState<Record<number, { specialty?: string; pharmacyName?: string; areaName?: string; addedBy?: string }>>(() => {
    try { return JSON.parse(localStorage.getItem(`wishedDoctorInfo_${user?.id ?? 'guest'}`) || '{}'); }
    catch { return {}; }
  });
  const [openWishDetails, setOpenWishDetails] = useState<Set<number>>(new Set());
  const [showWishPanel, setShowWishPanel] = useState(false);
  const [wishSyncing, setWishSyncing] = useState(false);
  const [wishSyncMsg, setWishSyncMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const syncWishlistToBackend = async () => {
    if (wishSyncing) return;
    setWishSyncing(true);
    setWishSyncMsg(null);
    const h = { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' };
    const ids = [...wishedDoctors];
    if (ids.length === 0) {
      setWishSyncing(false);
      setWishSyncMsg({ ok: true, text: 'لا يوجد أطباء للمزامنة' });
      setTimeout(() => setWishSyncMsg(null), 3000);
      return;
    }
    let failed = 0;
    let errMsg = '';
    await Promise.all(ids.map(async docId => {
      const info = wishedInfo[docId] ?? {};
      try {
        const r = await fetch(`${API}/api/doctors/wishlist`, {
          method: 'POST', headers: h,
          body: JSON.stringify({ doctorId: docId, itemName: wishedItems[docId] ?? undefined, specialty: info.specialty, pharmacyName: info.pharmacyName, areaName: info.areaName }),
        });
        if (!r.ok) {
          failed++;
          const j = await r.json().catch(() => ({}));
          errMsg = j?.error ?? j?.message ?? `status ${r.status}`;
        }
      } catch (e: any) { failed++; errMsg = e?.message ?? 'network error'; }
    }));
    setWishSyncing(false);
    if (failed > 0) {
      setWishSyncMsg({ ok: false, text: `فشل ${failed} من ${ids.length} — ${errMsg}` });
    } else {
      setWishSyncMsg({ ok: true, text: `✓ تمت مزامنة ${ids.length} طبيب` });
    }
    setTimeout(() => setWishSyncMsg(null), 6000);
  };
  const [showWritingPopup, setShowWritingPopup] = useState(false);

  // ── Visits analysis toggle (doctors vs pharmacies) ─────────────
  const [visitAnalysisTypeRaw, setVisitAnalysisType] = useState<'doctors' | 'pharmacies'>('doctors');
  const visitAnalysisType = isMarketer ? 'pharmacies' : visitAnalysisTypeRaw;
  // pharmacy visits state
  interface PharmVisitItem { id: number; name: string; }
  interface PharmVisitRecord { id: number; visitDate: string; notes?: string | null; items: PharmVisitItem[]; }
  interface PharmEntry { name: string; rawArea?: string | null; visits: PharmVisitRecord[]; }
  interface PharmAreaGroup { id: number | null; name: string; pharmacies: PharmEntry[]; totalPharmacies: number; totalVisits: number; }
  const [pharmVisitAreas, setPharmVisitAreas]       = useState<PharmAreaGroup[]>([]);
  const [pharmVisitLoading, setPharmVisitLoading]   = useState(false);
  const [pharmVisitMonthFilter, setPharmVisitMonthFilter] = useState<{ month: number; year: number } | null>(null);
  const [showPharmMonthPicker, setShowPharmMonthPicker] = useState(false);
  const [pharmExpandedAreas, setPharmExpandedAreas] = useState<Set<string>>(new Set());
  const [pharmSearch, setPharmSearch]               = useState('');
  const [expandedPharma, setExpandedPharma]         = useState<Set<string>>(new Set());

  // ── Visit fetch: abort + cache refs (for instant rep-switching) ────────────
  const visitFetchAbortRef      = useRef<AbortController | null>(null);
  const pharmVisitFetchAbortRef = useRef<AbortController | null>(null);
  const visitCacheRef      = useRef(new Map<string, { areas: VisitArea[]; noAreaStats: { total: number; visited: number; writing: number; totalVisits: number }; hidden: HiddenVisit[]; dayCounts: Record<number, number>; other: OtherProvinceVisit[] }>());
  const pharmVisitCacheRef = useRef(new Map<string, { areas: PharmAreaGroup[]; other: OtherProvinceVisit[] }>());
  const [otherProvPharmVisits, setOtherProvPharmVisits] = useState<OtherProvinceVisit[]>([]);

  // ── Survey pharmacies (for commercial rep) ───────────────────
  interface SurveyPharmacy { id: number; name: string; ownerName?: string | null; phone?: string | null; address?: string | null; areaName?: string | null; area?: { id: number; name: string } | null; }
  const [surveyPharmacies, setSurveyPharmacies]         = useState<SurveyPharmacy[]>([]);
  const [surveyPharmLoading, setSurveyPharmLoading]     = useState(false);
  const [surveyPharmSearch, setSurveyPharmSearch]       = useState('');
  const [surveyPharmArea, setSurveyPharmArea]           = useState('all');
  const [surveyPharmLoaded, setSurveyPharmLoaded]       = useState(false);
  // Add pharmacy modal state
  const [pharmModal, setPharmModal]                     = useState<'add' | 'edit' | null>(null);
  const [pharmEditTarget, setPharmEditTarget]           = useState<SurveyPharmacy | null>(null);
  const [pharmFName, setPharmFName]                     = useState('');
  const [pharmFOwner, setPharmFOwner]                   = useState('');
  const [pharmFPhone, setPharmFPhone]                   = useState('');
  const [pharmFAddress, setPharmFAddress]               = useState('');
  const [pharmFAreaName, setPharmFAreaName]             = useState('');
  const [pharmSaving, setPharmSaving]                   = useState(false);
  const [pharmSaveErr, setPharmSaveErr]                 = useState('');
  // Import pharmacies state
  const [showPharmImport, setShowPharmImport]           = useState(false);
  const [pharmImporting, setPharmImporting]             = useState(false);
  const [pharmImportResult, setPharmImportResult]       = useState<{ imported: number; skipped: number; errors: {name:string;error:string}[]; detectedCols?: Record<string,string> } | null>(null);
  const pharmFileRef = useRef<HTMLInputElement>(null);
  const [writingItemFilter, setWritingItemFilter] = useState<string | null>(null);
  const [showVisitedPopup, setShowVisitedPopup] = useState(false);
  const [expandedDocIds, setExpandedDocIds] = useState<Set<number>>(() => new Set<number>());
  const toggleDocExpand = (id: number) => setExpandedDocIds(prev => { const s = new Set<number>(prev); s.has(id) ? s.delete(id) : s.add(id); return s; });
  const writingCardRef = useRef<HTMLDivElement>(null);
  const visitedCardRef = useRef<HTMLDivElement>(null);

  // ── Archive tab state ────────────────────────────────────────
  interface ArchiveDoctor {
    entryId: number | null; ownerUserId?: number | null; surveyDoctorId: number | null; doctorId?: number | null;
    name: string; specialty: string | null; areaName: string | null; pharmacyName: string | null; className: string | null;
    isVisited: boolean; isWriting: boolean; visitItems: string[]; writingItems: string[]; notes: string | null;
  }
  interface ArchiveArea { name: string; doctors: ArchiveDoctor[]; }
  const [archiveAreas, setArchiveAreas]           = useState<ArchiveArea[]>([]);
  const [archiveLoading, setArchiveLoading]       = useState(false);
  const [archiveTotal, setArchiveTotal]           = useState(0);
  const [archiveTotalVisited, setArchiveTotalVisited] = useState(0);
  const [archiveTotalWriting, setArchiveTotalWriting] = useState(0);
  const archiveStarKey = `archiveStarred_${user?.id ?? 'guest'}`;
  const [archiveStarred, setArchiveStarred]       = useState<Set<number>>(() => {
    try { return new Set<number>(JSON.parse(localStorage.getItem(`archiveStarred_${user?.id ?? 'guest'}`) || '[]')); }
    catch { return new Set<number>(); }
  });
  const [showArchiveWishPanel, setShowArchiveWishPanel] = useState(false);
  const [archiveSearch, setArchiveSearch]         = useState('');
  const [archiveAreaFilter, setArchiveAreaFilter] = useState('all');
  const [archiveExpandedAreas, setArchiveExpandedAreas] = useState<Set<string>>(new Set());
  const [archiveSubPopup, setArchiveSubPopup]     = useState<null | 'visited' | 'writing' | 'items'>(null);
  const [archiveRepChoice, setArchiveRepFilter]   = useState<number | null>(null);
  // نفس قاعدة الزيارات: مندوبو المحافظات بلا «الكل» ⇒ الأول ما لم يُختر غيره
  const archiveRepFilter = onlyProvince && managerReps.length > 0
    ? (managerReps.some(r => r.userId === archiveRepChoice) ? archiveRepChoice : managerReps[0].userId)
    : archiveRepChoice;
  // ايتمات مقيّدة بشركات المندوب المعروض أرشيفه (null = استخدم items العامة)
  const [archiveRepItems, setArchiveRepItems]     = useState<Item[] | null>(null);
  const [importingFromVisits, setImportingFromVisits] = useState(false);
  const [importFromVisitsResult, setImportFromVisitsResult] = useState<{ imported: number; alreadyExists: number; total: number } | null>(null);
  // Add from survey modal
  const [showAddModal, setShowAddModal]           = useState(false);
  const [surveyDoctors, setSurveyDoctors]         = useState<{ id: number; name: string; specialty: string | null; areaName: string | null; pharmacyName: string | null; className: string | null }[]>([]);
  const [surveyDocLoading, setSurveyDocLoading]   = useState(false);
  const [surveyDocSearch, setSurveyDocSearch]     = useState('');
  const [surveyDocSelectedAreas, setSurveyDocSelectedAreas] = useState<Set<string>>(new Set()); // empty = all
  const [showAreaDropdown, setShowAreaDropdown]   = useState(false);
  const [addingIds, setAddingIds]                 = useState<Set<number>>(new Set());
  const [importingAll, setImportingAll]           = useState(false);
  // Inline item input per doctor
  const [itemInputId, setItemInputId]             = useState<number | null>(null);
  const [itemInputVal, setItemInputVal]           = useState('');
  // Inline visit item input per doctor
  const [visitItemInputId, setVisitItemInputId]   = useState<number | null>(null);
  const [visitItemInputVal, setVisitItemInputVal] = useState('');
  // Inline notes edit
  const [notesEditId, setNotesEditId]             = useState<number | null>(null);
  const [notesEditVal, setNotesEditVal]           = useState('');
  // Custom new doctor form
  const [showNewDocForm, setShowNewDocForm]       = useState(false);
  // Where the form was opened from: 'archive' tab's own button, or a per-area
  // "+" in the الزيارات tab — decides which list refreshes after saving and
  // which area names feed the dropdown/duplicate-check.
  const [newDocOrigin, setNewDocOrigin]           = useState<'archive' | 'visits'>('archive');
  const [newDocAreaKey, setNewDocAreaKey]         = useState<string | null>(null); // visitAreas key to auto-expand after saving
  const [newDocName, setNewDocName]               = useState('');
  const [newDocSpecialty, setNewDocSpecialty]     = useState('');
  const [newDocArea, setNewDocArea]               = useState('');
  const [newDocPharmacy, setNewDocPharmacy]       = useState('');
  const [newDocClass, setNewDocClass]             = useState('');
  const [newDocSaving, setNewDocSaving]           = useState(false);
  const [newDocErr, setNewDocErr]                 = useState('');
  // Edit existing doctor form
  const [editDocId, setEditDocId]                 = useState<number | null>(null);
  const [editDocName, setEditDocName]             = useState('');
  const [editDocSpecialty, setEditDocSpecialty]   = useState('');
  const [editDocArea, setEditDocArea]             = useState('');
  const [editDocPharmacy, setEditDocPharmacy]     = useState('');
  const [editDocClass, setEditDocClass]           = useState('');
  const [editDocSaving, setEditDocSaving]         = useState(false);
  const [editDocErr, setEditDocErr]               = useState('');
  // Pharmacy Net comparison
  const [netPharmacies, setNetPharmacies]         = useState<NetPharm[]>([]);
  const [netPharmFileIds, setNetPharmFileIds]     = useState<string>('');
  const [pharmComparePopup, setPharmComparePopup] = useState<{ docName: string; pharmName: string; areaName: string | null; exact: NetPharm | null; similar: NetPharm[] } | null>(null);
  const [pharmDetail, setPharmDetail]             = useState<PharmDetailData | null>(null);
  const [pharmDetailLoading, setPharmDetailLoading] = useState(false);
  const [pharmDetailFor, setPharmDetailFor]       = useState<string | null>(null);
  const [areaStatsPopup, setAreaStatsPopup]       = useState<{ areaName: string; total: number; withSales: string[]; withReturnsOnly: string[]; noData: string[] } | null>(null);

  // Back button: close open modals/panels in priority order
  usePopupBack(fAreaShowSugg, () => setFAreaShowSugg(false));
  usePopupBack(fItemShowSugg, () => setFItemShowSugg(false));
  usePopupBack(openItemDropdowns.size > 0, () => setOpenItemDropdowns(new Set()));
  useBackHandler([
    [modal !== null,               () => setModal(null)],
    [pharmModal !== null,          () => setPharmModal(null)],
    [showImportPanel,              () => setShowImportPanel(false)],
    [showPharmImport,              () => setShowPharmImport(false)],
    [showWishPanel,                () => setShowWishPanel(false)],
    [showWritingPopup,             () => setShowWritingPopup(false)],
    [showCoveragePopup,            () => setShowCoveragePopup(false)],
    [showTotalPopup,               () => setShowTotalPopup(false)],
    [showVisitedPopup,             () => setShowVisitedPopup(false)],
    [showVisitMonthPicker,         () => setShowVisitMonthPicker(false)],
    [showPharmMonthPicker,         () => setShowPharmMonthPicker(false)],
    [expandedDocIds.size > 0,      () => setExpandedDocIds(new Set())],
    [expandedAreas.size > 0,       () => setExpandedAreas(new Set())],
    [expandedVisits.size > 0,      () => setExpandedVisits(new Set())],
    [expandedPharma.size > 0,      () => setExpandedPharma(new Set())],
    [pharmExpandedAreas.size > 0,  () => setPharmExpandedAreas(new Set())],
    [showAddModal,                 () => { setShowAddModal(false); setShowAreaDropdown(false); setSurveyDocSelectedAreas(new Set()); }],
    [showArchiveWishPanel,         () => setShowArchiveWishPanel(false)],
    [archiveSubPopup !== null,      () => setArchiveSubPopup(null)],
    [showNewDocForm,               () => { setShowNewDocForm(false); setNewDocErr(''); }],
    [editDocId !== null,           () => { setEditDocId(null); setEditDocErr(''); }],
    [archiveExpandedAreas.size > 0, () => setArchiveExpandedAreas(new Set())],
    [areaStatsPopup !== null,         () => setAreaStatsPopup(null)],
    [pharmComparePopup !== null,    () => setPharmComparePopup(null)],
  ]);

  const toggleWish = (id: number, name?: string, extra?: { specialty?: string; pharmacyName?: string; areaName?: string }) => {
    const adding = !wishedDoctors.has(id);
    setWishedDoctors(prev => {
      const next = new Set(prev);
      next.has(id) ? next.delete(id) : next.add(id);
      localStorage.setItem(wishKey, JSON.stringify([...next]));
      return next;
    });
    if (name) {
      setWishedNames(prev => {
        const next = { ...prev, [id]: name };
        localStorage.setItem(namesKey, JSON.stringify(next));
        return next;
      });
    }
    if (extra) {
      setWishedInfo(prev => {
        const next = { ...prev, [id]: { ...extra, addedBy: user?.displayName ?? user?.username ?? '' } };
        localStorage.setItem(infoKey, JSON.stringify(next));
        return next;
      });
    }
    // Sync to backend
    const h = { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' };
    if (adding) {
      fetch(`${API}/api/doctors/wishlist`, {
        method: 'POST', headers: h,
        body: JSON.stringify({ doctorId: id, specialty: extra?.specialty, pharmacyName: extra?.pharmacyName, areaName: extra?.areaName }),
      }).catch(() => {/* silent */});
    } else {
      fetch(`${API}/api/doctors/wishlist/${id}`, { method: 'DELETE', headers: h }).catch(() => {/* silent */});
    }
  };
  const setWishedItem = (docId: number, itemName: string) => {
    setWishedItems(prev => {
      const next = { ...prev, [docId]: itemName };
      localStorage.setItem(itemsKey, JSON.stringify(next));
      return next;
    });
    // Update backend item name
    const h = { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' };
    fetch(`${API}/api/doctors/wishlist`, {
      method: 'POST', headers: h,
      body: JSON.stringify({ doctorId: docId, itemName }),
    }).catch(() => {/* silent */});
  };
  const toggleVisitExpand = (id: number) => setExpandedVisits(prev => {
    const next = new Set(prev); next.has(id) ? next.delete(id) : next.add(id); return next;
  });
  // تعديل ايتم زيارة مستورَدة من CRM يدوياً — بعضها يصل بلا ايتم محسوم (راجع
  // report-details في doctor-visits-import.js)، فيتيح هذا للمدير تصحيحه مباشرة
  // من نفس جدول الزيارات بدل لوحة السوبر أدمن.
  const saveVisitItem = async (visitId: number, itemId: number | null) => {
    setSavingVisitItemId(visitId);
    try {
      const r = await fetch(`${API}/api/doctors/visits/${visitId}/item`, {
        method: 'PATCH', headers: H(), body: JSON.stringify({ itemId }),
      });
      if (!r.ok) { const j = await r.json().catch(() => ({})); throw new Error(j.error ?? `خطأ ${r.status}`); }
      await loadVisits(true);
    } catch (e: any) {
      alert(e.message ?? 'تعذّر حفظ الايتم');
    } finally {
      setSavingVisitItemId(null);
      setEditingVisitItemId(null);
    }
  };
  // استبدال اسم الصيدلية الحالي للطبيب باسم أدق لاحظه المستخدم داخل نص ملاحظات
  // الزيارة — تحديد نص داخل خانة الملاحظات ثم تأكيد يستبدله في كل مكان عبر
  // السيرفي (الخادم يعيد اشتقاق الاسم القديم من الطبيب نفسه، لا من الواجهة).
  const renamePharmacyFromNotes = async (visitId: number, oldName: string, newName: string) => {
    if (!window.confirm(`استبدال اسم الصيدلية "${oldName}" بـ "${newName}" لكل المستخدمين والسيرفي؟`)) return;
    setRenamingPharmNotesId(visitId);
    try {
      const r = await fetch(`${API}/api/doctors/visits/${visitId}/pharmacy-name`, {
        method: 'PATCH', headers: H(), body: JSON.stringify({ newName }),
      });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(j.error ?? `خطأ ${r.status}`);
      await Promise.all([load(), loadVisits(true)]);
    } catch (e: any) {
      alert(e.message ?? 'تعذّر تبديل اسم الصيدلية');
    } finally {
      setRenamingPharmNotesId(null);
    }
  };
  const load = useCallback(async () => {
    setLoading(true); setError('');
    try {
      const h = { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' };
      const [dr, ar, it] = await Promise.all([
        fetch(`${API}/api/doctors`, { headers: h }),
        fetch(`${API}/api/areas`,   { headers: h }),
        fetch(`${API}/api/items`,   { headers: h }),
      ]);
      const [drJson, arJson, itJson] = await Promise.all([dr.json(), ar.json(), it.json()]);
      if (!dr.ok) throw new Error(drJson.error ?? `خطأ ${dr.status}`);
      if (!ar.ok) throw new Error(arJson.error ?? `خطأ ${ar.status}`);
      if (!it.ok) throw new Error(itJson.error ?? `خطأ ${it.status}`);
      setDoctors(Array.isArray(drJson) ? drJson : []);
      const arArr = Array.isArray(arJson) ? arJson : (Array.isArray(arJson?.data) ? arJson.data : []);
      const itArr = Array.isArray(itJson) ? itJson : (Array.isArray(itJson?.data) ? itJson.data : []);
      setAreas(arArr);
      setItems(itArr);
    } catch (e: any) { setError(e.message ?? 'خطأ في التحميل'); }
    finally { setLoading(false); }
  }, [token]);

  const loadVisits = useCallback(async (forceRefresh = false) => {
    sendEngagementPing('calculate', 'doctors');
    // Cancel any previous in-flight request
    if (visitFetchAbortRef.current) visitFetchAbortRef.current.abort();
    const ctrl = new AbortController();
    visitFetchAbortRef.current = ctrl;

    // Return cached data instantly if available (unless explicit refresh)
    const companyParam = byProvinceView ? null : visitCompanyFilter; // عرض المحافظة يجمع كل الشركات
    const cacheKey = `${provinceParam ?? 'any'}_${provinceIdParam ?? 'allp'}_${companyParam ?? 'all'}_${visitRepFilter ?? 'all'}_${visitMonthFilter?.month ?? 'all'}_${visitMonthFilter?.year ?? 'all'}_${visitDayFilter ?? 'all'}`;
    if (!forceRefresh) {
      const cached = visitCacheRef.current.get(cacheKey);
      if (cached) {
        setVisitAreas(cached.areas);
        setNoAreaStats(cached.noAreaStats);
        setHiddenVisits(cached.hidden);
        setOtherProvVisits(cached.other);
        setVisitDayCounts(cached.dayCounts);
        return;
      }
    } else {
      // تحديث صريح (بعد إلغاء/تعطيل ملف استيراد مثلاً) لا يعني أن بيانات هذا
      // الفلتر فقط تغيّرت — قد يمسّ ملف واحد زيارات أكثر من مندوب. مسح الكاش
      // كله بدل مفتاح الفلتر الحالي فقط، وإلا بقيت تبويبات أخرى (مثل «الكل»)
      // تعرض أرقاماً قديمة محفوظة محلياً حتى لو حُدِّثت في السيرفر.
      visitCacheRef.current.clear();
    }

    setVisitLoading(true);
    try {
      const ps = new URLSearchParams();
      if (visitMonthFilter) { ps.set('month', String(visitMonthFilter.month)); ps.set('year', String(visitMonthFilter.year)); }
      if (visitDayFilter) ps.set('day', String(visitDayFilter));
      if (visitRepFilter !== null) ps.set('repUserId', String(visitRepFilter));
      else if (companyParam !== null) ps.set('companyId', String(companyParam));
      if (provinceParam) ps.set('provinceScope', provinceParam);
      if (provinceIdParam !== null) ps.set('provinceId', String(provinceIdParam));
      const r = await fetch(`${API}/api/doctors/visits-by-area?${ps}`, { headers: H(), signal: ctrl.signal });
      const j = await r.json();
      console.log('[visitsByArea] status:', r.status, 'response:', j);
      const areas = Array.isArray(j.areas) ? j.areas : [];
      const stats = j.noAreaStats ?? { total: 0, visited: 0, writing: 0, totalVisits: 0 };
      const hidden: HiddenVisit[] = Array.isArray(j.hiddenVisits) ? j.hiddenVisits : [];
      setVisitAreas(areas);
      setNoAreaStats(stats);
      const dayCounts: Record<number, number> = j.dayCounts && typeof j.dayCounts === 'object' ? j.dayCounts : {};
      setHiddenVisits(hidden);
      const other: OtherProvinceVisit[] = Array.isArray(j.otherProvinceVisits) ? j.otherProvinceVisits : [];
      setOtherProvVisits(other);
      setVisitDayCounts(dayCounts);
      visitCacheRef.current.set(cacheKey, { areas, noAreaStats: stats, hidden, dayCounts, other });
    } catch (e: any) {
      if (e.name !== 'AbortError') console.error('[visitsByArea] fetch error:', e);
    } finally {
      if (!ctrl.signal.aborted) setVisitLoading(false);
    }
  }, [token, visitMonthFilter, visitDayFilter, visitRepFilter, visitCompanyFilter, provinceParam, byProvinceView, provinceIdParam]);

  // Default the doctors-visits month filter to the current month, or — if it has
  // no reports yet — the most recent month that does. "الكل" stays one click away
  // via the month picker for anyone who wants every month at once.
  const visitMonthDefaultAppliedRef = useRef(false);
  useEffect(() => {
    if (visitMonthDefaultAppliedRef.current || !showVisitAnalysis) { setVisitMonthReady(true); return; }
    visitMonthDefaultAppliedRef.current = true;
    (async () => {
      try {
        const r = await fetch(`${API}/api/doctors/visits-latest-month`, { headers: H() });
        const j = await r.json();
        if (j.month && j.year) setVisitMonthFilter({ month: j.month, year: j.year });
      } catch (e) { console.error('[visitsLatestMonth] fetch error:', e); }
      finally { setVisitMonthReady(true); }
    })();
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [showVisitAnalysis]);

  const loadManagerReps = useCallback(async () => {
    if (isFieldRep) return;
    try {
      // مدير الشركة فقط يرى قائد الفريق كشريحة منفصلة (زيارات منسوبة له عبر
      // استيراد ملف) — مدير المكتب وموظف المكتب لا يريان زياراته إطلاقاً.
      const qs = user?.role === 'company_manager' ? '?includeTeamLead=1' : '';
      const r = await fetch(`${API}/api/doctors/sub-reps${qs}`, { headers: H() });
      const j = await r.json();
      setIsProvinceLeader(!!j.isProvinceLeader);
      setManagerReps(Array.isArray(j.reps) ? j.reps : []);
      setManagerCompanies(Array.isArray(j.companies) ? j.companies : []);
    } catch (e) { console.error('[sub-reps] fetch error:', e); }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [token]);

  // ملخص زيارات كل المندوبين دفعة واحدة — يفتحه زر «كل المندوبين». نفس فلتر
  // الشهر المطبَّق حالياً على خانة الزيارات (visitMonthFilter)، بلا حاجة لإعادة اختياره.
  const loadRepsVisitsSummary = async () => {
    setRepsSummaryLoading(true); setRepsSummaryData(null); setExpandedRepsSummaryUserId(null);
    try {
      const ps = new URLSearchParams();
      if (repsSummaryCompanyFilter.size > 0) ps.set('companyIds', [...repsSummaryCompanyFilter].join(','));
      // مندوب مباشر لتيم ليدر المحافظة لم يُضف لفريق المحافظة بعد لا يسقط من الملخص
      if (provinceParam && !(isProvinceLeader && managerRepsAll.some(m => !m.isProvinceMember))) ps.set('provinceScope', provinceParam);
      if (provinceIdParam !== null) ps.set('provinceId', String(provinceIdParam));
      if (visitMonthFilter) { ps.set('month', String(visitMonthFilter.month)); ps.set('year', String(visitMonthFilter.year)); }
      const r = await fetch(`${API}/api/doctors/visits/all-reps-summary?${ps}`, { headers: H() });
      const j = await r.json();
      if (!r.ok) throw new Error(j.message || 'فشل تحميل ملخص المندوبين');
      setRepsSummaryData(Array.isArray(j.reps) ? j.reps : []);
      setRepsSummaryCompanies(Array.isArray(j.companies) ? j.companies : []);
    } catch (e) { console.error('[all-reps-summary] fetch error:', e); setRepsSummaryData([]); }
    finally { setRepsSummaryLoading(false); }
  };

  // أعمدة الجدول (مندوب واحد لكل عمود) مرتَّبة حسب الشركة (تُجمَّع فيزيائياً)
  // ثم بالاسم أبجدياً ضمن كل شركة — نفس فكرة getOrderedWarehouseColumns في خانة
  // التقارير، لكن هنا العمود نفسه هو صف بيانات المندوب (RepVisitsSummaryRow) لا
  // ملخص طلبيات، فلا حاجة لدالة منفصلة لبناء "الأعمدة" غير هذا الترتيب/التجميع.
  const getOrderedRepsSummaryColumns = (data: RepVisitsSummaryRow[], companyFilter: Set<number>) => {
    const filtered = companyFilter.size > 0 ? data.filter(r => r.company && companyFilter.has(r.company.id)) : data;
    const byCompany = new Map<string, RepVisitsSummaryRow[]>();
    for (const r of filtered) {
      const key = r.company ? String(r.company.id) : '__none__';
      if (!byCompany.has(key)) byCompany.set(key, []);
      byCompany.get(key)!.push(r);
    }
    const companyKeys = [...byCompany.keys()].sort((a, b) => {
      if (a === '__none__') return 1;
      if (b === '__none__') return -1;
      return byCompany.get(a)![0].company!.name.localeCompare(byCompany.get(b)![0].company!.name, 'ar');
    });
    const cols: RepVisitsSummaryRow[] = [];
    const spans: { company: string; start: number; count: number }[] = [];
    for (const key of companyKeys) {
      const group = [...byCompany.get(key)!].sort((a, b) => a.name.localeCompare(b.name, 'ar'));
      spans.push({ company: key === '__none__' ? 'بدون شركة' : group[0].company!.name, start: cols.length, count: group.length });
      cols.push(...group);
    }
    return { cols, spans };
  };

  // اسم يوم الأسبوع (الأحد..السبت) لرقم يوم بالشهر — يعتمد الشهر/السنة
  // المحدَّدين حالياً بأعلى الصفحة (visitMonthFilter)، وإلا الشهر الحالي فعلياً
  // كافتراض معقول حين لا فلتر شهر محدَّد ("الكل"). يرجع null لرقم يوم لا وجود
  // له فعلياً بذلك الشهر (مثل 30/31 بشهر فبراير) — لا يُعرض له اسم يوم.
  const ARABIC_WEEKDAYS = ['الأحد', 'الاثنين', 'الثلاثاء', 'الأربعاء', 'الخميس', 'الجمعة', 'السبت'];
  const getDayWeekday = (day: number): string | null => {
    const ctx = visitMonthFilter ?? { month: new Date().getMonth() + 1, year: new Date().getFullYear() };
    const daysInMonth = new Date(ctx.year, ctx.month, 0).getDate();
    if (day > daysInMonth) return null;
    return ARABIC_WEEKDAYS[new Date(ctx.year, ctx.month - 1, day).getDay()];
  };

  // جدول محوري يوم الشهر (1-31) × مندوب لمقياس واحد (زيارات الأطباء أو
  // الصيدليات) — يوزّع عدد الكولات على أيام الشهر بدل المناطق. كل الأيام 1-31
  // تظهر دائماً (حتى بلا أي زيارة) لأنه عرض تقويمي كامل لا قائمة بالأيام النشطة فقط.
  const buildRepsDayPivot = (cols: RepVisitsSummaryRow[], metric: 'doctors' | 'pharmacies') => {
    const rows = Array.from({ length: 31 }, (_, i) => {
      const day = i + 1;
      const cells = cols.map(c => {
        const d = c.days.find(x => x.day === day);
        if (!d) return 0;
        return metric === 'doctors' ? d.doctorVisitCount : d.pharmacyVisitCount;
      });
      return { name: String(day), weekday: getDayWeekday(day), cells, total: cells.reduce((s, v) => s + v, 0) };
    });
    const colTotals = cols.map((_, ci) => rows.reduce((s, r) => s + r.cells[ci], 0));
    const grandTotal = colTotals.reduce((s, v) => s + v, 0);
    return { rows, colTotals, grandTotal };
  };

  // تصدير ملخص كل المندوبين إلى Excel بنفس شكل الجدول المعروض في التطبيق:
  // شيت واحد فقط (#، المندوب، الشركة، المحافظة، زيارات الأطباء، زيارات
  // الصيدليات، نسبة التغطية بقسمين أطباء/صيدليات) — مع تنسيق الألوان والحدود.
  const exportRepsSummaryToExcel = async () => {
    if (!repsSummaryData || repsSummaryData.length === 0) return;
    const { cols } = getOrderedRepsSummaryColumns(repsSummaryData, repsSummaryCompanyFilter);
    if (cols.length === 0) return;
    const XS = await import('xlsx-js-style');
    const docT = cols[0]?.doctorTarget ?? 140, phT = cols[0]?.pharmacyTarget ?? 200;

    const border = { style: 'thin', color: { rgb: 'CBD5E1' } };
    const borders = { top: border, bottom: border, left: border, right: border };
    const thS = { font: { bold: true, color: { rgb: '111827' } }, fill: { fgColor: { rgb: 'F1F5F9' } }, alignment: { horizontal: 'center', vertical: 'center', wrapText: true }, border: borders };
    const cellS = (bg: string, extra: Record<string, unknown> = {}) => ({ fill: { fgColor: { rgb: bg } }, alignment: { horizontal: 'center', vertical: 'center' }, border: borders, ...extra });
    const covStyle = (p: number) => {
      const [fg, bg] = p >= 100 ? ['047857', 'D1FAE5'] : p >= 60 ? ['1E40AF', 'DBEAFE'] : ['B91C1C', 'FEE2E2'];
      return cellS(bg, { font: { bold: true, color: { rgb: fg } } });
    };

    // رأس بسطرين كما في التطبيق: «نسبة التغطية» مدموجة فوق «أطباء» و«صيدليات»
    const top = isMarketer
      ? ['#', 'المندوب', 'الشركة', 'المحافظة', 'زيارات الصيدليات']
      : ['#', 'المندوب', 'الشركة', 'المحافظة', 'زيارات الأطباء', 'زيارات الصيدليات', 'نسبة التغطية', ''];
    const sub = isMarketer ? null : ['', '', '', '', '', '', `أطباء (من ${docT})`, `صيدليات (من ${phT})`];
    const aoa: (string | number)[][] = sub ? [top, sub] : [top];
    for (const [i, r] of cols.entries()) {
      const dPct = r.doctorCoveragePct ?? r.coveragePct, pPct = r.pharmacyCoveragePct ?? 0;
      aoa.push(isMarketer
        ? [i + 1, r.name, r.company?.name || '', r.provinceName || '', r.pharmacyVisitCount || '']
        : [i + 1, r.name, r.company?.name || '', r.provinceName || '', r.doctorVisitCount || '', r.pharmacyVisitCount || '',
           `${dPct}%  (${r.doctorVisitCount}/${docT})`, `${pPct}%  (${r.pharmacyVisitCount}/${phT})`]);
    }
    const ws = XS.utils.aoa_to_sheet(aoa);
    const headRows = sub ? 2 : 1;
    const nCols = top.length;
    if (sub) {
      ws['!merges'] = [
        ...[0, 1, 2, 3, 4, 5].map(c => ({ s: { r: 0, c }, e: { r: 1, c } })),
        { s: { r: 0, c: 6 }, e: { r: 0, c: 7 } },
      ];
    }
    for (let R = 0; R < aoa.length; R++) {
      const rowBg = R < headRows ? '' : ((R - headRows) % 2 === 0 ? 'FFFFFF' : 'F8FAFC');
      for (let C = 0; C < nCols; C++) {
        const ref = XS.utils.encode_cell({ r: R, c: C });
        if (!ws[ref]) ws[ref] = { t: 's', v: '' };
        if (R < headRows) { ws[ref].s = thS; continue; }
        const r = cols[R - headRows];
        if (!isMarketer && C === 6) ws[ref].s = covStyle(r.doctorCoveragePct ?? r.coveragePct);
        else if (!isMarketer && C === 7) ws[ref].s = covStyle(r.pharmacyCoveragePct ?? 0);
        else if (C === 1) ws[ref].s = cellS(rowBg, { font: { bold: true, color: { rgb: '111827' } }, alignment: { horizontal: 'right', vertical: 'center' } });
        else if (C === 0) ws[ref].s = cellS(rowBg, { font: { color: { rgb: '64748B' } } });
        else if (C === 3) ws[ref].s = cellS(rowBg, { font: { color: { rgb: '94A3B8' } } });
        else if (C === 2) ws[ref].s = cellS(rowBg, { font: { sz: 10, color: { rgb: '334155' } } });
        else ws[ref].s = cellS(rowBg, { font: { bold: true, color: { rgb: '111827' } } });
      }
    }
    ws['!cols'] = (isMarketer ? [5, 24, 14, 14, 16] : [5, 24, 14, 14, 14, 16, 20, 20]).map(w => ({ wch: w }));
    ws['!rows'] = Array.from({ length: aoa.length }, () => ({ hpt: 22 }));
    const wb = XS.utils.book_new();
    XS.utils.book_append_sheet(wb, ws, 'ملخص المندوبين');
    // اتجاه الشيت من اليمين لليسار كما في التطبيق
    (wb as unknown as { Workbook: { Views: { RTL: boolean }[] } }).Workbook = { Views: [{ RTL: true }] };
    XS.writeFile(wb, `ملخص_زيارات_المندوبين_${new Date().toISOString().slice(0, 10)}.xlsx`);
  };

  // إعادة التحميل عند فتح المودال أو تغيير فلتر الشركات — لا عند تغيير
  // repsSummaryCompanyFilter نفسه بمعزل عن استدعاء مباشر (يتفادى مشكلة القراءة
  // من نسخة قديمة من الحالة لو نُودي التحميل مباشرة بعد setRepsSummaryCompanyFilter).
  useEffect(() => {
    if (!showRepsSummaryModal) return;
    loadRepsVisitsSummary();
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [showRepsSummaryModal, repsSummaryCompanyFilter]);

  useEffect(() => { if (!isMarketer) load(); }, [load, isMarketer]);

  // Re-fetch areas when they change (added/removed) or when user returns to the page
  useEffect(() => {
    const refreshAreas = () => {
      fetch(`${API}/api/areas`, { headers: H() })
        .then(r => r.json())
        .then(json => {
          const arr = Array.isArray(json) ? json : (Array.isArray(json?.data) ? json.data : []);
          setAreas(arr);
        })
        .catch(() => {});
    };
    const onVisible = () => { if (document.visibilityState === 'visible') refreshAreas(); };
    document.addEventListener('visibilitychange', onVisible);
    window.addEventListener('areas-changed', refreshAreas);
    return () => {
      document.removeEventListener('visibilitychange', onVisible);
      window.removeEventListener('areas-changed', refreshAreas);
    };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [token]);

  // When user changes (login/switch), reload wishlist from correct per-user key
  // and remove old generic keys to prevent bleed-over
  useEffect(() => {
    if (!user?.id) return;
    const key  = `wishedDoctors_${user.id}`;
    const kIt  = `wishedItems_${user.id}`;
    const kNm  = `wishedDoctorNames_${user.id}`;
    const kInf = `wishedDoctorInfo_${user.id}`;
    try { setWishedDoctors(new Set(JSON.parse(localStorage.getItem(key) || '[]'))); } catch { setWishedDoctors(new Set()); }
    try { setWishedItems(JSON.parse(localStorage.getItem(kIt) || '{}')); }           catch { setWishedItems({}); }
    try { setWishedNames(JSON.parse(localStorage.getItem(kNm) || '{}')); }           catch { setWishedNames({}); }
    try { setWishedInfo(JSON.parse(localStorage.getItem(kInf) || '{}')); }           catch { setWishedInfo({}); }
    // Remove old generic keys so they no longer pollute any session
    localStorage.removeItem('wishedDoctors');
    localStorage.removeItem('wishedItems');
    localStorage.removeItem('wishedDoctorNames');

    // Load from backend — the backend is authoritative. REPLACE local state with
    // exactly what it returns instead of unioning into it: a union would silently
    // resurrect (and even re-POST!) any doctor that was just removed server-side,
    // including one removed by another manager's global delete on the same
    // real-world doctor (see removeWishlist's masterSurveyDoctorId cascade) — a
    // stale localStorage cache must not be able to undo that. Only on a genuine
    // fetch failure (offline/server error) do we keep showing localStorage as-is.
    fetch(`${API}/api/doctors/wishlist`, { headers: { Authorization: `Bearer ${token}` } })
      .then(r => r.ok ? r.json() : null)
      .then((items: Array<{ doctorId: number; doctorName: string; specialty?: string; pharmacyName?: string; areaName?: string; itemName?: string }> | null) => {
        if (!Array.isArray(items)) return; // error from backend — keep localStorage

        const ids = items.map(w => w.doctorId);
        setWishedDoctors(new Set(ids));
        localStorage.setItem(key, JSON.stringify(ids));

        const names: Record<number, string> = {};
        const wItems: Record<number, string> = {};
        items.forEach(w => {
          names[w.doctorId] = w.doctorName;
          if (w.itemName) wItems[w.doctorId] = w.itemName;
        });
        setWishedNames(names);
        localStorage.setItem(kNm, JSON.stringify(names));
        setWishedItems(wItems);
        localStorage.setItem(kIt, JSON.stringify(wItems));

        setWishedInfo(prev => {
          const next: typeof prev = {};
          items.forEach(w => {
            next[w.doctorId] = { specialty: w.specialty, pharmacyName: w.pharmacyName, areaName: w.areaName, addedBy: prev[w.doctorId]?.addedBy };
          });
          localStorage.setItem(kInf, JSON.stringify(next));
          return next;
        });
      })
      .catch(() => {/* offline/server error — keep whatever localStorage already loaded above */});
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [user?.id]);

  // AI assistant page-action listener
  const pendingAreaRef = useRef<{ action: string; param: string } | null>(null);
  useEffect(() => {
    const normA = (s: string) => s.trim().toLowerCase().replace(/أ|إ|آ/g, 'ا').replace(/ة/g, 'ه').replace(/ى/g, 'ي');
    const matchArea = (param: string) => {
      if (!param?.trim() || areas.length === 0) return null;
      const q = normA(param);
      return areas.find(a => normA(a.name) === q)
        || areas.find(a => normA(a.name).includes(q) || q.includes(normA(a.name)))
        || null;
    };
    const applyAreaFilter = (action: string, param: string) => {
      const match = matchArea(param);
      if (match) {
        setFilterArea(String(match.id));
        pendingAreaRef.current = null;
      } else if (areas.length === 0) {
        // Areas not loaded yet — defer
        pendingAreaRef.current = { action, param };
      }
    };
    // Resolve any pending area filter now that areas may have loaded
    if (pendingAreaRef.current && areas.length > 0) {
      applyAreaFilter(pendingAreaRef.current.action, pendingAreaRef.current.param);
    }
    const handler = (e: Event) => {
      const { action, param } = (e as CustomEvent).detail || {};
      switch (action) {
        case 'open-add-doctor':     openAdd(); break;
        case 'open-import-doctors': setShowImportPanel(true); break;
        case 'open-coverage':       setShowCoveragePopup(true); break;
        case 'open-wish-list':      setActiveTab('list'); setShowWishPanel(true); break;
        case 'open-wish-list-area': {
          setActiveTab('list');
          setShowWishPanel(true);
          if (typeof param === 'string') applyAreaFilter(action, param);
          break;
        }
        case 'open-doctors-area': {
          setActiveTab('list');
          setShowWishPanel(false);
          if (typeof param === 'string') applyAreaFilter(action, param);
          break;
        }
      }
    };
    window.addEventListener('ai-page-action', handler);
    const pending = (window as any).__aiPendingAction;
    if (pending) { (window as any).__aiPendingAction = null; handler(new CustomEvent('ai-page-action', { detail: pending })); }
    return () => window.removeEventListener('ai-page-action', handler);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [areas]);

  // Sync wished doctor names to localStorage whenever doctors list loads
  useEffect(() => {
    if (doctors.length === 0) return;
    const stored = wishedDoctors;
    if (stored.size === 0) return;
    setWishedNames(prev => {
      const next = { ...prev };
      let changed = false;
      doctors.forEach(d => {
        if (stored.has(d.id) && !next[d.id]) {
          next[d.id] = d.name;
          changed = true;
        }
      });
      if (changed) localStorage.setItem('wishedDoctorNames', JSON.stringify(next));
      return changed ? next : prev;
    });
  }, [doctors]);
  useEffect(() => {
    if (activeTab === 'visits') loadManagerReps();
  }, [activeTab, loadManagerReps]);

  useEffect(() => {
    // ينتظر استقرار فلتر الشهر الافتراضي أولاً (راجع تعليق visitMonthReady أعلاه)
    // بدل تحميل "الكل" فوراً ثم استبداله بفلتر الشهر بعد وصوله بلحظات. لا يشمل
    // loadManagerReps فوق — بياناته (قائمة المندوبين) مستقلة عن فلتر الشهر.
    if (activeTab === 'visits' && visitMonthReady && !isMarketer) loadVisits();
  }, [activeTab, visitMonthReady, loadVisits, isMarketer]);

  // Auto-load + auto-refresh team wishlists for managers (no clicks needed)
  useEffect(() => {
    if (activeTab !== 'visits' || !canSeeWishlist || isTL) return;
    // Initial load
    loadTeamWishlists();
    // Refresh every 30 seconds while user is on visits tab
    const interval = setInterval(() => {
      if (document.visibilityState === 'visible') loadTeamWishlists();
    }, 30000);
    // Refresh when tab becomes visible again
    const onVisible = () => { if (document.visibilityState === 'visible') loadTeamWishlists(); };
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      clearInterval(interval);
      document.removeEventListener('visibilitychange', onVisible);
    };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeTab, canSeeWishlist]);

  // (auto-open removed — panel is collapsed by default, user must click to open)

  // بيانات المبيع لزر الصيدلية: ملفات Pharmacy Net + ملفات تحليل المبيعات المفعّلة (withSales)
  // كصفحة Pharmacy Net نفسها. كانت الأولى وحدها، فيختفي الزر كلياً لحساب بلا ملف Pharmacy Net.
  const netLoadedAtRef = useRef(0);
  const loadNetPharmacies = useCallback(async () => {
    if (!canSeePharmNet) return;
    // العودة للنافذة تُطلق هذا كل مرة؛ القائمة كبيرة فلا تُعاد خلال دقيقتين
    if (Date.now() - netLoadedAtRef.current < 2 * 60 * 1000) return;
    netLoadedAtRef.current = Date.now();
    try {
      const fr = await fetch(`${API}/api/files?context=pharmacy_net`, { headers: H() });
      if (!fr.ok) throw new Error(`files ${fr.status}`);
      const { data: files } = await fr.json();
      const ids = (Array.isArray(files) ? files : []).map((f: { id: number }) => f.id).join(',');
      const r = await fetch(`${API}/api/pharmacy-analysis/pharmacies?withSales=1&fileIds=${ids}`, { headers: H() });
      if (!r.ok) throw new Error(`pharmacies ${r.status}`);
      const d = await r.json();
      setNetPharmFileIds(ids);
      setNetPharmacies(d.pharmacies || []);
    } catch (e) {
      // انقطاع لحظي (إعادة تشغيل السيرفر) لا يمسح الأزرار الظاهرة؛ يُعاد عند العودة للنافذة
      netLoadedAtRef.current = 0;
      console.error('[pharmacy-net] load failed:', e);
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [token, canSeePharmNet]);

  // بعد ظهور الأطباء لا قبلهم: حساب المبيع أول مرة يأخذ ثوانٍ على السيرفر فلا يؤخّر الصفحة
  const netNeeded = visitAreas.length > 0 || archiveAreas.length > 0;
  useEffect(() => {
    if (!netNeeded) return;
    loadNetPharmacies();
    window.addEventListener('focus', loadNetPharmacies);
    return () => window.removeEventListener('focus', loadNetPharmacies);
  }, [loadNetPharmacies, netNeeded]);

  // Load detailed orders (all items + dates) for a specific pharmacy
  const loadPharmDetail = useCallback(async (pharmName: string) => {
    setPharmDetailLoading(true);
    setPharmDetail(null);
    setPharmDetailFor(pharmName);
    try {
      const fileParam = `?withSales=1&fileIds=${netPharmFileIds}`;
      const r = await fetch(`${API}/api/pharmacy-analysis/pharmacy/${encodeURIComponent(pharmName)}${fileParam}`, { headers: H() });
      if (r.ok) setPharmDetail(await r.json());
    } catch {}
    finally { setPharmDetailLoading(false); }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [token, netPharmFileIds]);

  // Auto-load detail when popup opens with an exact match
  useEffect(() => {
    if (!pharmComparePopup?.exact || !canSeePharmNet) {
      setPharmDetail(null); setPharmDetailFor(null); return;
    }
    loadPharmDetail(pharmComparePopup.exact.name);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pharmComparePopup?.exact?.name]);

  // معاينة صيدلية متشابهة — حالة مستقلة لا تستبدل تفاصيل الصيدلية الأساسية
  const fetchPharmPreview = useCallback(async (name: string): Promise<PharmDetailData | null> => {
    const fileParam = `?withSales=1&fileIds=${netPharmFileIds}`;
    try {
      const r = await fetch(`${API}/api/pharmacy-analysis/pharmacy/${encodeURIComponent(name)}${fileParam}`, { headers: H() });
      return r.ok ? await r.json() : null;
    } catch { return null; }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [token, netPharmFileIds]);

  // بعد الدمج أو فكّه: نُعيد جلب قائمة المبيع ونُعيد حساب المطابقة للنافذة المفتوحة
  const refreshNetAfterAlias = useCallback(async (popup: ComparePopupState) => {
    try {
      const r = await fetch(`${API}/api/pharmacy-analysis/pharmacies?withSales=1&fileIds=${netPharmFileIds}`, { headers: H() });
      const d = r.ok ? await r.json() : { pharmacies: [] };
      const fresh: NetPharm[] = d.pharmacies || [];
      setNetPharmacies(fresh);
      const m = matchNetPharmacies(fresh, popup.pharmName, popup.areaName);
      setPharmComparePopup(p => (p ? { ...p, exact: m.exact, similar: m.similar } : p));
      if (m.exact) loadPharmDetail(m.exact.name);
    } catch { /* تبقى النافذة كما هي */ }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [token, netPharmFileIds, loadPharmDetail]);

  const handlePharmMerge = useCallback(async (fromName: string, toName: string): Promise<boolean> => {
    const r = await fetch(`${API}/api/pharmacy-analysis/pharmacy-aliases`, {
      method: 'POST', headers: { ...H(), 'Content-Type': 'application/json' },
      body: JSON.stringify({ fromName, toName }),
    });
    if (!r.ok) return false;
    if (pharmComparePopup) await refreshNetAfterAlias(pharmComparePopup);
    return true;
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [token, pharmComparePopup, refreshNetAfterAlias]);

  const handlePharmUnmerge = useCallback(async (id: number): Promise<boolean> => {
    const r = await fetch(`${API}/api/pharmacy-analysis/pharmacy-aliases/${id}`, { method: 'DELETE', headers: H() });
    if (!r.ok) return false;
    if (pharmComparePopup) await refreshNetAfterAlias(pharmComparePopup);
    return true;
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [token, pharmComparePopup, refreshNetAfterAlias]);

  const loadPharmVisits = useCallback(async (forceRefresh = false) => {
    sendEngagementPing('calculate', 'doctors');
    // Cancel any previous in-flight request
    if (pharmVisitFetchAbortRef.current) pharmVisitFetchAbortRef.current.abort();
    const ctrl = new AbortController();
    pharmVisitFetchAbortRef.current = ctrl;

    // Return cached data instantly if available (unless explicit refresh)
    const companyParam = byProvinceView ? null : visitCompanyFilter;
    const cacheKey = `${provinceParam ?? 'any'}_${provinceIdParam ?? 'allp'}_${companyParam ?? 'all'}_${visitRepFilter ?? 'all'}_${pharmVisitMonthFilter?.month ?? 'all'}_${pharmVisitMonthFilter?.year ?? 'all'}`;
    if (!forceRefresh) {
      const cached = pharmVisitCacheRef.current.get(cacheKey);
      if (cached) {
        setPharmVisitAreas(cached.areas);
        setOtherProvPharmVisits(cached.other);
        return;
      }
    } else {
      // نفس سبب مسح كاش زيارات الأطباء أعلاه — ملف واحد قد يمسّ أكثر من مندوب.
      pharmVisitCacheRef.current.clear();
    }

    setPharmVisitLoading(true);
    try {
      const ps = new URLSearchParams();
      if (pharmVisitMonthFilter) { ps.set('month', String(pharmVisitMonthFilter.month)); ps.set('year', String(pharmVisitMonthFilter.year)); }
      if (visitRepFilter !== null) ps.set('repUserId', String(visitRepFilter));
      else if (companyParam !== null) ps.set('companyId', String(companyParam));
      if (provinceParam) ps.set('provinceScope', provinceParam);
      if (provinceIdParam !== null) ps.set('provinceId', String(provinceIdParam));
      const r = await fetch(`${API}/api/doctors/pharmacy-visits-by-area?${ps}`, { headers: H(), signal: ctrl.signal });
      const j = await r.json();
      const areas = Array.isArray(j.areas) ? j.areas : [];
      setPharmVisitAreas(areas);
      const other: OtherProvinceVisit[] = Array.isArray(j.otherProvinceVisits) ? j.otherProvinceVisits : [];
      setOtherProvPharmVisits(other);
      pharmVisitCacheRef.current.set(cacheKey, { areas, other });
    } catch (e: any) {
      if (e.name !== 'AbortError') console.error(e);
    } finally {
      if (!ctrl.signal.aborted) setPharmVisitLoading(false);
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [token, pharmVisitMonthFilter, visitRepFilter, visitCompanyFilter, provinceParam, byProvinceView, provinceIdParam]);

  // Same default-month behavior as the doctors visits view, for the pharmacies sub-view.
  const pharmVisitMonthDefaultAppliedRef = useRef(false);
  useEffect(() => {
    if (pharmVisitMonthDefaultAppliedRef.current || !showVisitAnalysis) return;
    pharmVisitMonthDefaultAppliedRef.current = true;
    (async () => {
      try {
        const r = await fetch(`${API}/api/doctors/pharmacy-visits-latest-month`, { headers: H() });
        const j = await r.json();
        if (j.month && j.year) setPharmVisitMonthFilter({ month: j.month, year: j.year });
      } catch (e) { console.error('[pharmacyVisitsLatestMonth] fetch error:', e); }
    })();
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [showVisitAnalysis]);

  const loadSurveyPharmacies = useCallback(async () => {
    if (!isCommercialRep) return;
    setSurveyPharmLoading(true);
    try {
      const r = await fetch(`${API}/api/commercial/survey-pharmacies`, { headers: H() });
      const j = await r.json();
      setSurveyPharmacies(Array.isArray(j) ? j : []);
      setSurveyPharmLoaded(true);
    } catch (e) { console.error(e); }
    finally { setSurveyPharmLoading(false); }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [token, isCommercialRep]);

  // ── Archive loaders ──────────────────────────────────────────
  const loadArchive = useCallback(async () => {
    setArchiveLoading(true);
    try {
      const url = archiveRepFilter !== null
        ? `${API}/api/doctor-archive?repUserId=${archiveRepFilter}`
        : `${API}/api/doctor-archive`;
      const r = await fetch(url, { headers: H() });
      const j = await r.json();
      if (j.success) {
        setArchiveAreas(j.areas ?? []);
        setArchiveTotal(j.total ?? 0);
        setArchiveTotalVisited(j.totalVisited ?? 0);
        setArchiveTotalWriting(j.totalWriting ?? 0);
      }
    } catch (e) { console.error(e); }
    finally { setArchiveLoading(false); }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [token, archiveRepFilter]);

  // ايتمات مقيّدة بشركات المندوب المعروض أرشيفه (لاقتراحات حقل الإيتم بالزيارة/الكتابة)
  const loadArchiveRepItems = useCallback(async () => {
    if (archiveRepFilter === null) { setArchiveRepItems(null); return; }
    try {
      const r = await fetch(`${API}/api/items?repUserId=${archiveRepFilter}`, { headers: H() });
      const j = await r.json();
      const arr = Array.isArray(j) ? j : (Array.isArray(j?.data) ? j.data : []);
      setArchiveRepItems(arr);
    } catch (e) { console.error(e); setArchiveRepItems(null); }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [token, archiveRepFilter]);

  const importFromVisitsHandler = useCallback(async () => {
    setImportingFromVisits(true);
    setImportFromVisitsResult(null);
    try {
      const body: Record<string, unknown> = {};
      if (archiveRepFilter !== null) body.repUserId = archiveRepFilter;
      const r = await fetch(`${API}/api/doctor-archive/import-from-visits`, {
        method: 'POST',
        headers: { ...H(), 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      const j = await r.json();
      if (j.success) {
        setImportFromVisitsResult({ imported: j.imported, alreadyExists: j.alreadyExists, total: j.total });
        if (j.imported > 0) loadArchive();
      }
    } catch (e) { console.error(e); }
    finally { setImportingFromVisits(false); }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [token, archiveRepFilter, loadArchive]);

  const loadSurveyDoctors = useCallback(async () => {
    setSurveyDocLoading(true);
    try {
      const r = await fetch(`${API}/api/doctor-archive/survey-doctors`, { headers: H() });
      const j = await r.json();
      setSurveyDoctors(j.success ? (j.doctors ?? []) : []);
    } catch (e) { console.error(e); }
    finally { setSurveyDocLoading(false); }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [token]);

  const addToArchive = async (surveyDoctorId: number) => {
    setAddingIds(prev => new Set(prev).add(surveyDoctorId));
    try {
      const r = await fetch(`${API}/api/doctor-archive/${surveyDoctorId}`, { method: 'POST', headers: H() });
      const j = await r.json();
      if (j.success) {
        setSurveyDoctors(prev => prev.filter(d => d.id !== surveyDoctorId));
        loadArchive();
      }
    } catch (e) { console.error(e); }
    finally { setAddingIds(prev => { const s = new Set(prev); s.delete(surveyDoctorId); return s; }); }
  };

  const submitCustomDoctor = async () => {
    if (!newDocName.trim()) { setNewDocErr('الاسم مطلوب'); return; }
    setNewDocSaving(true); setNewDocErr('');
    try {
      const r = await fetch(`${API}/api/doctor-archive/custom-doctor`, {
        method: 'POST', headers: H(),
        body: JSON.stringify({
          name:         newDocName.trim(),
          specialty:    newDocSpecialty.trim() || null,
          areaName:     newDocArea.trim()      || null,
          pharmacyName: newDocPharmacy.trim()  || null,
          className:    newDocClass.trim()     || null,
        }),
      });
      const j = await r.json();
      if (!j.success) throw new Error(j.error ?? 'فشل الحفظ');
      setShowNewDocForm(false);
      setNewDocName(''); setNewDocSpecialty(''); setNewDocArea(''); setNewDocPharmacy(''); setNewDocClass(''); setNewDocErr('');
      // الطبيب يُنشأ داخل السيرفي الأصلي (createSurveyDoctor) ويُشارك مع الجميع تلقائياً
      // حسب نطاق منطقته؛ فقط نحدّث القائمة التي فتحنا منها النموذج.
      if (newDocOrigin === 'visits') {
        loadVisits(true);
        if (newDocAreaKey) setExpandedAreas(prev => new Set(prev).add(newDocAreaKey));
      } else loadArchive();
    } catch (e: any) { setNewDocErr(e.message); }
    finally { setNewDocSaving(false); }
  };

  // Opens the "new doctor" modal pre-scoped to one area from the الزيارات tab —
  // reuses the same custom-doctor endpoint as the أرشيف tab's button, which
  // creates the doctor inside the original master survey (شارك مع الجميع).
  const openAddDoctorToArea = (areaKey: string, areaName: string) => {
    setNewDocOrigin('visits');
    setNewDocName(''); setNewDocSpecialty(''); setNewDocPharmacy(''); setNewDocClass(''); setNewDocErr('');
    setNewDocArea(areaName);
    setNewDocAreaKey(areaKey);
    setShowNewDocForm(true);
  };

  const openEditDoc = (doc: Pick<ArchiveDoctor, 'surveyDoctorId' | 'name' | 'specialty' | 'areaName' | 'pharmacyName' | 'className'>) => {
    setEditDocId(doc.surveyDoctorId);
    setEditDocName(doc.name);
    setEditDocSpecialty(doc.specialty ?? '');
    setEditDocArea(doc.areaName ?? '');
    setEditDocPharmacy(doc.pharmacyName ?? '');
    setEditDocClass(doc.className ?? '');
    setEditDocErr('');
  };

  const submitEditDoctor = async () => {
    if (!editDocName.trim()) { setEditDocErr('الاسم مطلوب'); return; }
    if (editDocId === null) return;
    setEditDocSaving(true); setEditDocErr('');
    try {
      const r = await fetch(`${API}/api/doctor-archive/doctor/${editDocId}`, {
        method: 'PATCH', headers: H(),
        body: JSON.stringify({
          name:         editDocName.trim(),
          specialty:    editDocSpecialty.trim() || null,
          areaName:     editDocArea.trim()      || null,
          pharmacyName: editDocPharmacy.trim()  || null,
          className:    editDocClass.trim()     || null,
        }),
      });
      const j = await r.json();
      if (!j.success) throw new Error(j.error ?? 'فشل الحفظ');
      setEditDocId(null);
      // التعديل قد يكون فُتح من تبويب الزيارات أو الأرشيف — كلاهما يعرض نفس
      // طبيب السيرفي، فنحدّث الاثنين كي لا يبقى أحدهما بقيمة قديمة مخزّنة.
      loadArchive();
      loadVisits(true);
    } catch (e: any) { setEditDocErr(e.message); }
    finally { setEditDocSaving(false); }
  };

  const addAllToArchive = async (ids: number[]) => {
    if (ids.length === 0 || importingAll) return;
    setImportingAll(true);
    setAddingIds(new Set(ids));
    try {
      await Promise.all(ids.map(id =>
        fetch(`${API}/api/doctor-archive/${id}`, { method: 'POST', headers: H() }).then(r => r.json())
      ));
      setSurveyDoctors(prev => prev.filter(d => !ids.includes(d.id)));
      loadArchive();
    } catch (e) { console.error(e); }
    finally { setAddingIds(new Set()); setImportingAll(false); }
  };

  const patchArchive = async (doc: ArchiveDoctor, patch: Record<string, unknown>) => {
    const surveyDoctorId = doc.surveyDoctorId;
    const doctorId = doc.doctorId;
    // Optimistic update on archiveAreas
    setArchiveAreas(prev => prev.map(area => ({
      ...area,
      doctors: area.doctors.map(d =>
        (surveyDoctorId && d.surveyDoctorId === surveyDoctorId) || (doctorId && d.doctorId === doctorId)
          ? { ...d, ...patch } : d
      ),
    })));
    // Recalculate stats optimistically
    setArchiveAreas(areas => {
      const allDocs = areas.flatMap(a => a.doctors);
      setArchiveTotalVisited(allDocs.filter(d => d.isVisited).length);
      setArchiveTotalWriting(allDocs.filter(d => d.isWriting).length);
      return areas;
    });
    try {
      const params = new URLSearchParams();
      // في عرض "الكل" (بدون فلتر مندوب) نستهدف صاحب الإدخال الفعلي (ownerUserId) بدل
      // إنشاء إدخال منفصل باسم المشاهد نفسه — وإلا يبقى إدخال المندوب الأصلي (isVisited)
      // كما هو ويظل يظهر مؤشَّراً رغم إلغاء التأشير من هذا العرض.
      const targetUserId = archiveRepFilter !== null ? archiveRepFilter : (doc.ownerUserId ?? null);
      if (targetUserId !== null) params.set('forUserId', String(targetUserId));
      if (!surveyDoctorId && doctorId) params.set('doctorId', String(doctorId));
      const qs = params.toString() ? `?${params}` : '';
      const sid = surveyDoctorId ?? 0;
      await fetch(`${API}/api/doctor-archive/${sid}${qs}`, {
        method: 'PATCH', headers: H(), body: JSON.stringify(patch),
      });
    } catch (e) { console.error(e); loadArchive(); }
  };

  const removeFromArchive = async (surveyDoctorId: number) => {
    if (!confirm('إزالة هذا الطبيب من الأرشيف؟')) return;
    setArchiveAreas(prev => {
      const next = prev.map(area => ({ ...area, doctors: area.doctors.filter(d => d.surveyDoctorId !== surveyDoctorId) }))
        .filter(area => area.doctors.length > 0);
      const allDocs = next.flatMap(a => a.doctors);
      setArchiveTotal(allDocs.length);
      setArchiveTotalVisited(allDocs.filter(d => d.isVisited).length);
      setArchiveTotalWriting(allDocs.filter(d => d.isWriting).length);
      return next;
    });
    try {
      const qs = archiveRepFilter !== null ? `?forUserId=${archiveRepFilter}` : '';
      await fetch(`${API}/api/doctor-archive/${surveyDoctorId}${qs}`, { method: 'DELETE', headers: H() });
      loadSurveyDoctors(); // refresh survey list so removed doctor reappears
    } catch (e) { console.error(e); loadArchive(); }
  };

  const removeAreaFromArchive = async (areaName: string, doctorIds: number[]) => {
    if (!confirm(`حذف منطقة "${areaName}" (${doctorIds.length} طبيب) من الأرشيف؟`)) return;
    setArchiveAreas(prev => {
      const next = prev.filter(a => a.name !== areaName);
      const allDocs = next.flatMap(a => a.doctors);
      setArchiveTotal(allDocs.length);
      setArchiveTotalVisited(allDocs.filter(d => d.isVisited).length);
      setArchiveTotalWriting(allDocs.filter(d => d.isWriting).length);
      return next;
    });
    try {
      const qs = archiveRepFilter !== null ? `?forUserId=${archiveRepFilter}` : '';
      await Promise.all(doctorIds.map(id =>
        fetch(`${API}/api/doctor-archive/${id}${qs}`, { method: 'DELETE', headers: H() })
      ));
      loadSurveyDoctors();
    } catch (e) { console.error(e); loadArchive(); }
  };

  const toggleArchiveStar = (surveyDoctorId: number) => {
    setArchiveStarred(prev => {
      const next = new Set(prev);
      next.has(surveyDoctorId) ? next.delete(surveyDoctorId) : next.add(surveyDoctorId);
      localStorage.setItem(archiveStarKey, JSON.stringify([...next]));
      return next;
    });
  };

  const openAddPharm = () => {
    setPharmEditTarget(null);
    setPharmFName(''); setPharmFOwner(''); setPharmFPhone(''); setPharmFAddress(''); setPharmFAreaName('');
    setPharmSaveErr(''); setPharmModal('add');
  };
  const openEditPharm = (p: SurveyPharmacy) => {
    setPharmEditTarget(p);
    setPharmFName(p.name); setPharmFOwner(p.ownerName ?? ''); setPharmFPhone(p.phone ?? '');
    setPharmFAddress(p.address ?? ''); setPharmFAreaName(p.areaName ?? '');
    setPharmSaveErr(''); setPharmModal('edit');
  };
  const savePharm = async () => {
    if (!pharmFName.trim()) { setPharmSaveErr('اسم الصيدلية مطلوب'); return; }
    setPharmSaving(true); setPharmSaveErr('');
    try {
      const body = { name: pharmFName.trim(), ownerName: pharmFOwner.trim() || null, phone: pharmFPhone.trim() || null, address: pharmFAddress.trim() || null, areaName: pharmFAreaName.trim() || null };
      const url    = pharmModal === 'edit' ? `${API}/api/commercial/pharmacies/${pharmEditTarget!.id}` : `${API}/api/commercial/pharmacies`;
      const method = pharmModal === 'edit' ? 'PATCH' : 'POST';
      const r = await fetch(url, { method, headers: H(), body: JSON.stringify(body) });
      const j = await r.json();
      if (!r.ok) throw new Error(j.error ?? 'فشل الحفظ');
      if (pharmModal === 'edit') {
        setSurveyPharmacies(prev => prev.map(p => p.id === j.id ? j : p));
      } else {
        setSurveyPharmacies(prev => [j, ...prev]);
      }
      setPharmModal(null);
    } catch (e: any) { setPharmSaveErr(e.message); }
    finally { setPharmSaving(false); }
  };
  const deletePharm = async (id: number) => {
    if (!confirm('هل تريد حذف هذه الصيدلية؟')) return;
    try {
      const r = await fetch(`${API}/api/commercial/pharmacies/${id}`, { method: 'DELETE', headers: H() });
      if (!r.ok) { const j = await r.json(); throw new Error(j.error ?? 'فشل الحذف'); }
      setSurveyPharmacies(prev => prev.filter(p => p.id !== id));
    } catch (e: any) { alert(e.message); }
  };
  const importPharmExcel = async (file: File) => {
    setPharmImporting(true); setPharmImportResult(null);
    const fd = new FormData(); fd.append('file', file);
    try {
      const r = await fetch(`${API}/api/commercial/pharmacies/import`, { method: 'POST', headers: { Authorization: `Bearer ${token}` }, body: fd });
      const j = await r.json();
      setPharmImportResult(j);
      if (r.ok && j.imported > 0) { setSurveyPharmLoaded(false); loadSurveyPharmacies(); }
    } catch (e: any) { alert(e.message); }
    finally { setPharmImporting(false); if (pharmFileRef.current) pharmFileRef.current.value = ''; }
  };

  // Load pharmacy visits when toggling to pharmacies in visits tab
  useEffect(() => {
    if (activeTab === 'visits' && visitAnalysisType === 'pharmacies') loadPharmVisits();
  }, [activeTab, visitAnalysisType, loadPharmVisits]);

  // Load survey pharmacies when tab opens
  useEffect(() => {
    if (activeTab === 'pharmacies' && !surveyPharmLoaded) loadSurveyPharmacies();
  }, [activeTab, surveyPharmLoaded, loadSurveyPharmacies]);

  // Load archive when tab opens
  useEffect(() => {
    if (activeTab === 'archive') { loadArchive(); loadManagerReps(); loadArchiveRepItems(); }
  }, [activeTab, loadArchive, loadManagerReps, loadArchiveRepItems]);

  // Load survey doctors when add modal opens
  useEffect(() => {
    if (showAddModal) { loadSurveyDoctors(); }
  }, [showAddModal, loadSurveyDoctors]);
  // Also load them for the "طبيب جديد" modal's name/pharmacy suggestions — keeps
  // duplicate/pharmacy-name matching aware of the whole survey, not just the
  // currently-scoped tab. Skipped once already loaded (survey rarely changes shape).
  useEffect(() => {
    if (showNewDocForm && surveyDoctors.length === 0 && !surveyDocLoading) loadSurveyDoctors();
  }, [showNewDocForm, surveyDoctors.length, surveyDocLoading, loadSurveyDoctors]);
  useEffect(() => {
    if (!showCoveragePopup) return;
    const handler = (e: MouseEvent) => {
      if (coverageCardRef.current && !coverageCardRef.current.contains(e.target as Node))
        setShowCoveragePopup(false);
    };
    document.addEventListener('mousedown', handler);
    return () => document.removeEventListener('mousedown', handler);
  }, [showCoveragePopup]);
  useEffect(() => {
    if (!showTotalPopup) return;
    const handler = (e: MouseEvent) => {
      if (totalCardRef.current && !totalCardRef.current.contains(e.target as Node))
        setShowTotalPopup(false);
    };
    document.addEventListener('mousedown', handler);
    return () => document.removeEventListener('mousedown', handler);
  }, [showTotalPopup]);
  useEffect(() => {
    if (!showWritingPopup) return;
    const handler = (e: MouseEvent) => {
      if (writingCardRef.current && !writingCardRef.current.contains(e.target as Node))
        { setShowWritingPopup(false); setWritingItemFilter(null); setExpandedDocIds(new Set<number>()); }
    };
    document.addEventListener('mousedown', handler);
    return () => document.removeEventListener('mousedown', handler);
  }, [showWritingPopup]);
  useEffect(() => {
    if (!showVisitedPopup) return;
    const handler = (e: MouseEvent) => {
      if (visitedCardRef.current && !visitedCardRef.current.contains(e.target as Node))
        { setShowVisitedPopup(false); setExpandedDocIds(new Set<number>()); }
    };
    document.addEventListener('mousedown', handler);
    return () => document.removeEventListener('mousedown', handler);
  }, [showVisitedPopup]);

  const openAdd = () => {
    setSelected(null);
    setFName(''); setFSpecialty(''); setFPharmacy(''); setFNotes('');
    setFAreaId(''); setFAreaName(''); setFAreaSugg([]); setFAreaShowSugg(false);
    setFItemId(''); setFItemName(''); setFItemSugg([]); setFItemShowSugg(false);
    setFActive(true);
    setModal('add');
  };

  const openEdit = (d: Doctor) => {
    setSelected(d);
    setFName(d.name); setFSpecialty(d.specialty ?? ''); setFPharmacy(d.pharmacyName ?? '');
    setFNotes(d.notes ?? '');
    setFAreaId(d.area?.id?.toString() ?? ''); setFAreaName(d.area?.name ?? ''); setFAreaSugg([]); setFAreaShowSugg(false);
    setFItemId(d.targetItem?.id?.toString() ?? ''); setFItemName(d.targetItem?.name ?? ''); setFItemSugg([]); setFItemShowSugg(false);
    setFActive(d.isActive);
    setModal('edit');
  };

  const save = async () => {
    if (!fName.trim()) { alert('اسم الطبيب مطلوب'); return; }
    setSaving(true);
    try {
      // Resolve or create area
      let resolvedAreaId = fAreaId;
      if (fAreaName.trim() && !resolvedAreaId) {
        const r = await fetch(`${API}/api/areas`, { method: 'POST', headers: H(), body: JSON.stringify({ name: fAreaName.trim() }) });
        if (!r.ok) throw new Error((await r.json().catch(() => null))?.error ?? 'تعذّر حفظ المنطقة');
        { const j = await r.json(); resolvedAreaId = String(j.id); setAreas(prev => prev.some(a => a.id === j.id) ? prev : [...prev, j].sort((a, b) => a.name.localeCompare(b.name))); window.dispatchEvent(new Event('areas-changed')); }
      } else if (!fAreaName.trim()) { resolvedAreaId = ''; }
      // Resolve or create item
      let resolvedItemId = fItemId;
      if (fItemName.trim() && !resolvedItemId) {
        const r = await fetch(`${API}/api/items`, { method: 'POST', headers: H(), body: JSON.stringify({ name: fItemName.trim() }) });
        if (r.ok) { const j = await r.json(); const item = j.data ?? j; resolvedItemId = String(item.id); setItems(prev => prev.some(i => i.id === item.id) ? prev : [...prev, item].sort((a, b) => a.name.localeCompare(b.name))); }
      } else if (!fItemName.trim()) { resolvedItemId = ''; }

      const body = { name: fName.trim(), specialty: fSpecialty.trim() || null, pharmacyName: fPharmacy.trim() || null,
        notes: fNotes.trim() || null, areaId: resolvedAreaId || null, targetItemId: resolvedItemId || null, isActive: fActive };
      const url  = modal === 'edit' ? `${API}/api/doctors/${selected!.id}` : `${API}/api/doctors`;
      const resp = await fetch(url, { method: modal === 'edit' ? 'PUT' : 'POST', headers: H(), body: JSON.stringify(body) });
      if (!resp.ok) { const j = await resp.json(); throw new Error(j.error ?? 'فشل الحفظ'); }
      await load(); setModal(null);
    } catch (e: any) { alert(e.message); }
    finally { setSaving(false); }
  };

  const remove = async (id: number) => {
    if (!confirm('هل تريد حذف هذا الطبيب؟')) return;
    await fetch(`${API}/api/doctors/${id}`, { method: 'DELETE', headers: H() });
    await load();
  };

  const deleteAll = async () => {
    if (!confirm(`⚠️ هل تريد مسح جميع الأطباء (${doctors.length} طبيب)؟\nهذه العملية لا يمكن التراجع عنها.`)) return;
    try {
      const r = await fetch(`${API}/api/doctors/all`, { method: 'DELETE', headers: H() });
      if (!r.ok) { const j = await r.json(); throw new Error(j.error ?? 'فشل الحذف'); }
      setImportResult(null);
      await load();
    } catch (e: any) { alert(e.message); }
  };

  const importExcel = async (file: File) => {
    setImporting(true); setImportResult(null);
    const fd = new FormData();
    fd.append('file', file);
    try {
      const r = await fetch(`${API}/api/doctors/import`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}` },
        body: fd,
      });
      const j = await r.json();
      // Always store the result (even errors contain detectedCols)
      setImportResult(j);
      if (r.ok && j.imported > 0) await load();
    } catch (e: any) { alert(e.message); }
    finally { setImporting(false); if (fileRef.current) fileRef.current.value = ''; }
  };

  const filtered = useMemo(() => doctors.filter(d => {
    const matchSearch = !search || d.name.includes(search) || (d.specialty ?? '').includes(search) || (d.pharmacyName ?? '').includes(search);
    const matchArea   = filterArea === 'all' || d.area?.id?.toString() === filterArea;
    const matchClass  = filterClass === 'all' || (d.className ?? '') === filterClass;
    return matchSearch && matchArea && matchClass;
  }), [doctors, search, filterArea, filterClass]);

  const uniqueClasses = useMemo(
    () => [...new Set(doctors.map(d => d.className).filter(Boolean) as string[])].sort(),
    [doctors]
  );

  const doctorNameSuggestions = useMemo(
    () => doctors.flatMap(d => [d.name, d.specialty ?? '', d.pharmacyName ?? '']).filter(Boolean) as string[],
    [doctors]
  );

  // Suggestions for the "طبيب جديد" modal — merged from every doctor list already
  // in memory (الزيارات + الأرشيف + كامل قائمة السيرفي) so existing names surface
  // as the user types, whichever tab the "+" was opened from, catching duplicates
  // that live in areas other than the one being edited.
  const newDocNameSuggestions = useMemo(() => {
    const names = new Set<string>();
    visitAreas.forEach(a => a.doctors.forEach(d => names.add(d.name)));
    archiveAreas.forEach(a => a.doctors.forEach(d => names.add(d.name)));
    surveyDoctors.forEach(d => names.add(d.name));
    return [...names];
  }, [visitAreas, archiveAreas, surveyDoctors]);

  // Pharmacy-name suggestions — prefers the canonical Pharmacy Net list (real sales
  // data) when visible, plus every pharmacy name already typed against a doctor,
  // so the new doctor gets linked to the correctly-spelled existing pharmacy.
  const newDocPharmacySuggestions = useMemo(() => {
    const names = new Set<string>();
    if (canSeePharmNet) netPharmacies.forEach(p => p.name && names.add(p.name));
    visitAreas.forEach(a => a.doctors.forEach(d => d.pharmacyName && names.add(d.pharmacyName)));
    archiveAreas.forEach(a => a.doctors.forEach(d => d.pharmacyName && names.add(d.pharmacyName)));
    surveyDoctors.forEach(d => d.pharmacyName && names.add(d.pharmacyName));
    return [...names];
  }, [canSeePharmNet, netPharmacies, visitAreas, archiveAreas, surveyDoctors]);

  // Fast normalised lookup map for pharmacy net — rebuilt only when netPharmacies changes
  const netPharmNormMap = useMemo(() => {
    const m = new Map<string, NetPharm>();
    for (const p of netPharmacies) m.set(normPharm(p.name), p);
    return m;
  }, [netPharmacies]);

  // Precomputed area stats for visits tab — rebuilt only when areas or net data changes
  const visitAreaStatsMap = useMemo(() => {
    const m = new Map<string, ReturnType<typeof getAreaPharmStatsFast>>();
    if (!canSeePharmNet || netPharmNormMap.size === 0) return m;
    for (const area of visitAreas) m.set(area.name, getAreaPharmStatsFast(area.doctors, netPharmNormMap));
    return m;
  }, [visitAreas, netPharmNormMap, canSeePharmNet]);

  // Precomputed area stats for archive tab
  const archiveAreaStatsMap = useMemo(() => {
    const m = new Map<string, ReturnType<typeof getAreaPharmStatsFast>>();
    if (!canSeePharmNet || netPharmNormMap.size === 0) return m;
    for (const area of archiveAreas) m.set(area.name, getAreaPharmStatsFast(area.doctors, netPharmNormMap));
    return m;
  }, [archiveAreas, netPharmNormMap, canSeePharmNet]);

  // Suggestions for archive item inputs = items linked to the viewed rep's companies
  // (archiveRepItems, scoped via ?repUserId= when viewing another rep's archive; falls
  // back to the viewer's own items) + all previously entered archive items
  const archiveItemSuggestions = useMemo(() => {
    const names = new Set<string>();
    (archiveRepItems ?? items).forEach(it => names.add(it.name));
    archiveAreas.forEach(area => area.doctors.forEach(doc => {
      doc.visitItems?.forEach(n => { if (n) names.add(n); });
      doc.writingItems?.forEach(n => { if (n) names.add(n); });
    }));
    return [...names].sort((a, b) => a.localeCompare(b));
  }, [items, archiveRepItems, archiveAreas]);

  // مناطق الزيارات مرتّبة + قائمة الأطباء بعد الفلترة/الترتيب لكل منطقة — محسوبة
  // مرة واحدة فقط عند تغيّر البيانات أو معايير الفلترة الفعلية. كانت هذه العملية
  // تُعاد لكل مناطق التبويب (482 طبيباً لمنطقة، 373 لأخرى، ...) في كل إعادة رسم
  // للمكوّن — بما فيها إعادة رسم لا علاقة لها بهذا التبويب إطلاقاً (فتح لوحة
  // جانبية، كتابة حرف في حقل آخر) — وهذا هو المصدر الرئيسي للتقطّع عند التنقّل.
  const visitAreasSorted = useMemo(
    () => [...visitAreas].sort((a, b) => Number(b.id === UNKNOWN_AREA_ID) - Number(a.id === UNKNOWN_AREA_ID) || b.totalDoctors - a.totalDoctors),
    [visitAreas],
  );
  const visitDoctorsByArea = useMemo(() => {
    const searchQ = visitSearch.trim().toLowerCase();
    const m = new Map<string, VisitDoctor[]>();
    for (const area of visitAreas) {
      const filtered = area.doctors.filter(d => {
        if (showOnlyVisited && !d.visited) return false;
        if (searchQ && !d.name.toLowerCase().includes(searchQ) && !(d.specialty ?? '').toLowerCase().includes(searchQ)) return false;
        if (visitItemFilter && !d.visits.some(v => v.item?.name === visitItemFilter)) return false;
        return true;
      });
      const sorted = [...filtered].sort((a, b) => {
        if (a.visited !== b.visited) return a.visited ? -1 : 1;
        return (a.name ?? '').localeCompare(b.name ?? '');
      });
      m.set(String(area.id), sorted);
    }
    return m;
  }, [visitAreas, showOnlyVisited, visitSearch, visitItemFilter]);

  // مطابقة صيدلية الطبيب مع بيانات الصيدليات نت — نسخة سريعة تستعمل netPharmNormMap
  // (بحث O(1)) بدل findNetMatches التي كانت تُستدعى لكل طبيب ظاهر في كل إعادة رسم
  // وتفحص كامل قائمة netPharmacies ثلاث مرات (تطابق تام + فلترة منطقة + تشابه).
  const netPharmByAreaNorm = useMemo(() => {
    const m = new Map<string, NetPharm[]>();
    for (const p of netPharmacies) {
      const k = normPharm(p.areaName);
      if (!m.has(k)) m.set(k, []);
      m.get(k)!.push(p);
    }
    return m;
  }, [netPharmacies]);
  const findNetMatchesFast = (pharmName: string, areaName?: string | null): { exact: NetPharm | null; similar: NetPharm[] } => {
    const q = normPharm(pharmName);
    const exact = netPharmNormMap.get(q) ?? null;
    const pool = areaName ? (netPharmByAreaNorm.get(normPharm(areaName)) ?? []) : netPharmacies;
    const similar = pool.filter(p => {
      const n = normPharm(p.name);
      return n !== q && (n.includes(q) || q.includes(n));
    }).slice(0, 6);
    return { exact, similar };
  };

  const toggleArea = (key: string) => setExpandedAreas(prev => {
    const next = new Set(prev);
    next.has(key) ? next.delete(key) : next.add(key);
    return next;
  });

  const fieldLabels: Record<string, string> = {
    name: 'الاسم', specialty: 'التخصص', area: 'المنطقة',
    pharmacy: 'الصيدلية', item: 'الايتم', notes: 'ملاحظات',
  };

  return (
    <div className="page-container" dir="rtl">
      {/* Header — التبويبات وأزرار التبويب الحالي في صف واحد مضغوط (كانا صفّين يأكلان أعلى الصفحة) */}
      {!isTL && <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 12, borderBottom: '2px solid var(--c-border)', flexWrap: 'wrap' }}>
      {/* Tab bar */}
      <div style={{ display: 'flex', gap: 0, flex: '1 1 200px', minWidth: 0 }}>
        {([
          ...(showVisitAnalysis                    ? [{ tab: 'visits',     icon: 'location'      as const, label: 'الزيارات' }]  : []),
          ...(showDoctorsList                       ? [{ tab: 'list',       icon: 'navMasterSurvey' as const, label: 'الأطباء' }]  : []),
          ...(showArchiveTab                        ? [{ tab: 'archive',    icon: 'folder'        as const, label: 'أرشيف' }]      : []),
          ...(isCommercialRep && showMyVisits       ? [{ tab: 'myvisits',   icon: 'edit'          as const, label: 'زياراتي' }]   : []),
          ...(isCommercialRep && showPharmacies     ? [{ tab: 'pharmacies', icon: 'pharmacy'      as const, label: 'الصيدليات' }] : []),
        ] as { tab: 'list' | 'visits' | 'pharmacies' | 'myvisits' | 'archive'; icon: import('../config/icons').IconName; label: string }[]).map(({ tab, icon, label }) => (
          <button key={tab} onClick={() => setActiveTab(tab)} style={{
            background: 'none', border: 'none', cursor: 'pointer',
            padding: '7px 10px', fontSize: 12, fontWeight: 600, whiteSpace: 'nowrap', flex: 1,
            color: activeTab === tab ? 'var(--c-accent)' : 'var(--c-text-secondary)',
            borderBottom: activeTab === tab ? '2px solid var(--c-accent)' : '2px solid transparent',
            marginBottom: -2, transition: 'all 0.15s',
            display: 'inline-flex', alignItems: 'center', justifyContent: 'center', gap: 5,
          }}><Icon name={icon} size={13} /> {label}</button>
        ))}
      </div>
      <div style={{ display: 'flex', alignItems: 'center', gap: 6, paddingBottom: 4 }}>
        {activeTab === 'list' && (
          <div style={{ display: 'flex', gap: 6 }}>
            <button onClick={() => { setShowImportPanel(v => !v); setImportResult(null); }}
              className="btn-icon btn-icon--green" title="استيراد Excel"><Icon name="import" /></button>
            <button onClick={openAdd} className="btn-icon btn-icon--blue" title="إضافة طبيب"><Icon name="add" /></button>
            {doctors.length > 0 && (
              <button onClick={deleteAll} className="btn-icon btn-icon--red" title="مسح جميع الأطباء"><Icon name="delete" /></button>
            )}
          </div>
        )}
        {activeTab === 'visits' && visitAnalysisType === 'doctors' && (
          <button onClick={() => loadVisits(true)} disabled={visitLoading} title="تحديث" aria-label="تحديث"
            className="btn-icon btn-icon--blue" style={{ display: 'inline-flex', alignItems: 'center', justifyContent: 'center', padding: 0, opacity: visitLoading ? 0.7 : 1 }}>
            <Icon name="refresh" size={14} className={visitLoading ? 'icon-spin' : undefined} />
          </button>
        )}
        {activeTab === 'visits' && visitAnalysisType === 'pharmacies' && (
          <button onClick={() => loadPharmVisits(true)} disabled={pharmVisitLoading} title="تحديث" aria-label="تحديث"
            className="btn-icon btn-icon--blue" style={{ display: 'inline-flex', alignItems: 'center', justifyContent: 'center', padding: 0, opacity: pharmVisitLoading ? 0.7 : 1 }}>
            <Icon name="refresh" size={14} className={pharmVisitLoading ? 'icon-spin' : undefined} />
          </button>
        )}
        {activeTab === 'pharmacies' && (
          <button onClick={loadSurveyPharmacies} disabled={surveyPharmLoading}
            style={{ ...btnStyle('var(--c-accent)'), padding: '4px 12px', fontSize: 12, opacity: surveyPharmLoading ? 0.7 : 1, display: 'inline-flex', alignItems: 'center', gap: 5 }}>
            <Icon name="refresh" size={14} className={surveyPharmLoading ? 'icon-spin' : undefined} /> تحديث
          </button>
        )}
        {activeTab === 'archive' && showArchiveTab && (
          <div style={{ display: 'flex', gap: 6 }}>
            <button onClick={() => setShowAddModal(true)}
              title="إضافة من السيرفي"
              className="btn-icon btn-icon--purple">
              <Icon name="navMasterSurvey" />
            </button>
            <button onClick={importFromVisitsHandler} disabled={importingFromVisits}
              title="استيراد من تحليل الزيارات"
              className="btn-icon btn-icon--blue" style={{ opacity: importingFromVisits ? 0.7 : 1 }}>
              {importingFromVisits ? <Icon name="loading" /> : <Icon name="import" />}
            </button>
            <button onClick={() => { setNewDocOrigin('archive'); setShowNewDocForm(true); }}
              title="إضافة طبيب جديد"
              className="btn-icon" style={{ background: 'var(--c-text-secondary)', color: '#fff' }}>
              <Icon name="add" />
            </button>
          </div>
        )}
      </div>
      </div>}

      {/* ── LIST TAB ─────────────────────────────────────── */}
      {activeTab === 'list' && showDoctorsList && (<>
      {/* Excel import panel */}
      {showImportPanel && (
        <div style={{ background: 'var(--c-success-bg)', border: '1px solid var(--c-success-border)', borderRadius: 12, padding: 20, marginBottom: 20 }}>
          <h3 style={{ margin: '0 0 8px', fontSize: 15, color: 'var(--c-success)', display: 'flex', alignItems: 'center', gap: 6 }}><Icon name="file" size={15} /> استيراد قائمة السيرفي من Excel</h3>
          <p style={{ margin: '0 0 12px', fontSize: 13, color: 'var(--c-success)', lineHeight: 1.7 }}>
            النظام يكتشف الأعمدة تلقائياً من ملفك. ارفع الملف وسيظهر لك أي أعمدة تم التعرف عليها.
            <br />
            <span style={{ fontSize: 12, color: 'var(--c-success)' }}>
              الأعمدة المدعومة (بأي تسمية): اسم الطبيب · التخصص · المنطقة · الصيدلية · الايتم · ملاحظات
            </span>
          </p>
          <div style={{ display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
            <input ref={fileRef} type="file" accept=".xlsx,.xls" style={{ display: 'none' }}
              onChange={e => e.target.files?.[0] && importExcel(e.target.files[0])} />
            <button onClick={() => fileRef.current?.click()} disabled={importing}
              style={{ ...btnStyle('var(--c-accent)'), opacity: importing ? 0.7 : 1, display: 'inline-flex', alignItems: 'center', gap: 6 }}>
              {importing ? <><Icon name="loading" size={13} className="icon-spin" /> جاري الاستيراد...</> : <><Icon name="folder" size={13} /> اختر ملف Excel</>}
            </button>
            {importResult && !importResult.error && (
              <div style={{ fontSize: 13, color: importResult.imported > 0 ? 'var(--c-success)' : 'var(--c-warning)', fontWeight: 600, display: 'flex', alignItems: 'center', gap: 5 }}>
                {importResult.imported > 0
                  ? <><Icon name="checkCircle" size={13} /> تم استيراد {importResult.imported} طبيب</>
                  : <><Icon name="warning" size={13} /> لم يتم استيراد أي طبيب</>}
                {(importResult.skipped ?? 0) > 0 && <span style={{ color: 'var(--c-warning)', marginRight: 8 }}> | تخطي صفوف: {importResult.skipped}</span>}
                {(importResult.errors?.length ?? 0) > 0 && <span style={{ color: 'var(--c-danger)', marginRight: 8 }}> | أخطاء: {importResult.errors.length}</span>}
              </div>
            )}
          </div>
          {importResult?.colMap && (
            <div style={{ marginTop: 12, background: '#fff', borderRadius: 8, padding: 12, border: '1px solid var(--c-success-bg)' }}>
              <p style={{ margin: '0 0 8px', fontSize: 12, fontWeight: 700, color: 'var(--c-text-secondary)', display: 'flex', alignItems: 'center', gap: 5 }}><Icon name="search" size={12} /> الأعمدة المكتشفة في ملفك:</p>
              <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                {Object.entries(importResult.colMap).map(([field, col]) => (
                  <span key={field} style={{ padding: '3px 10px', borderRadius: 8, fontSize: 12, fontWeight: 600, background: col ? 'var(--c-success-bg)' : 'var(--c-danger-bg)', color: col ? 'var(--c-success)' : 'var(--c-danger)', display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                    {fieldLabels[field] ?? field}: {col ? `"${col}"` : <><Icon name="close" size={11} /> غير موجود</>}
                  </span>
                ))}
              </div>
            </div>
          )}
          {importResult?.error && (
            <div style={{ marginTop: 10, background: 'var(--c-danger-bg)', borderRadius: 8, padding: 12, fontSize: 13 }}>
              <p style={{ margin: '0 0 6px', fontWeight: 700, color: 'var(--c-danger)', display: 'flex', alignItems: 'center', gap: 5 }}><Icon name="close" size={13} /> {importResult.error}</p>
              {importResult.hint && <p style={{ margin: '0 0 8px', color: 'var(--c-danger)' }}>{importResult.hint}</p>}
              {importResult.detectedCols && (
                <div>
                  <p style={{ margin: '0 0 4px', color: 'var(--c-text-secondary)', fontWeight: 600 }}>الأعمدة الموجودة في ملفك:</p>
                  <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                    {importResult.detectedCols.map((c, i) => (
                      <span key={i} style={{ padding: '2px 8px', background: 'var(--c-warning-bg)', color: 'var(--c-warning)', borderRadius: 6, fontFamily: 'monospace', fontSize: 12 }}>{c}</span>
                    ))}
                  </div>
                </div>
              )}
            </div>
          )}
          {(importResult?.errors?.length ?? 0) > 0 && (
            <div style={{ marginTop: 10, background: 'var(--c-danger-bg)', borderRadius: 8, padding: 10, fontSize: 12, color: 'var(--c-danger)', maxHeight: 120, overflowY: 'auto' }}>
              {importResult!.errors.map((e, i) => (<div key={i}>صف {e.row}: {e.name} — {e.error}</div>))}
            </div>
          )}
        </div>
      )}

      {error && <div style={alertStyle}>{error}</div>}

      {/* Search & filter bar */}
      <div style={{ display: 'flex', gap: 10, marginBottom: 16, flexWrap: 'wrap', alignItems: 'center' }}>
        <SmartSearch
          value={search}
          onChange={v => { setSearch(v); sendSearchPingDebounced('doctors', 'doctors-name'); }}
          placeholder="🔍 بحث..."
          suggestions={doctorNameSuggestions}
          style={{ maxWidth: 260, minWidth: 180 }}
        />
        <select value={filterArea} onChange={e => setFilterArea(e.target.value)} style={{ ...inputStyle, maxWidth: 180 }}>
          <option value="all">📍 كل المناطق</option>
          {areas.map(a => <option key={a.id} value={String(a.id)}>{a.name}</option>)}
        </select>
        {uniqueClasses.length > 0 && (
          <select value={filterClass} onChange={e => setFilterClass(e.target.value)} style={{ ...inputStyle, maxWidth: 130 }}>
            <option value="all">🏅 كل الكلاسات</option>
            {uniqueClasses.map(c => <option key={c} value={c}>كلاس {c}</option>)}
          </select>
        )}
        <span style={{ fontSize: 12, color: 'var(--c-text-muted)', marginRight: 'auto' }}>
          {filtered.length} طبيب
        </span>
      </div>

      {/* Cards list */}
      {loading ? (
        <div style={{ textAlign: 'center', color: 'var(--c-text-muted)', padding: 40, fontSize: 15 }}>جاري التحميل...</div>
      ) : filtered.length === 0 ? (
        <div style={{ textAlign: 'center', color: 'var(--c-text-muted)', padding: 40, fontSize: 14 }}>لا توجد بيانات</div>
      ) : (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
          {filtered.map((d, idx) => (
            <div key={d.id} style={{
              background: '#fff', borderRadius: 14, border: '1px solid var(--c-border)',
              boxShadow: '0 1px 6px rgba(0,0,0,0.04)',
              padding: '12px 18px', direction: 'rtl',
              display: 'flex', alignItems: 'center', gap: 14,
            }}>
              {/* Number badge */}
              <span style={{
                width: 28, height: 28, borderRadius: '50%', flexShrink: 0,
                background: 'var(--c-accent-light)', color: 'var(--c-accent)', fontSize: 12, fontWeight: 700,
                display: 'flex', alignItems: 'center', justifyContent: 'center',
              }}>{idx + 1}</span>

              {/* Main info */}
              <div style={{ flex: 1, minWidth: 0 }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                  <span style={{ fontSize: 14, fontWeight: 700, color: 'var(--c-text-primary)' }}>{d.name}</span>
                  {d.isActive === false && (
                    <span style={{
                      fontSize: 10, fontWeight: 700, padding: '1px 7px', borderRadius: 10,
                      background: 'var(--c-danger-bg)', color: 'var(--c-danger)',
                    }}>غير نشط</span>
                  )}
                </div>
                <div style={{ display: 'flex', gap: 12, marginTop: 5, flexWrap: 'wrap' }}>
                  {showDoctorFields && d.specialty && (
                    <span style={{ fontSize: 11, color: 'var(--c-text-secondary)', display: 'flex', alignItems: 'center', gap: 3 }}>
                      <Icon name="doctor" size={11} /> {d.specialty}
                    </span>
                  )}
                  {showDoctorFields && d.area && (
                    <span style={{ fontSize: 11, color: 'var(--c-accent)', display: 'flex', alignItems: 'center', gap: 3 }}>
                      <Icon name="location" size={11} /> {d.area.name}
                    </span>
                  )}
                  {showDoctorFields && d.pharmacyName && (
                    <span style={{ fontSize: 11, color: 'var(--c-accent)', display: 'flex', alignItems: 'center', gap: 3 }}>
                      <Icon name="pharmacy" size={11} /> {d.pharmacyName}
                    </span>
                  )}
                  {showDoctorFields && d.targetItem && (
                    <span style={{ fontSize: 11, background: 'var(--c-purple-bg)', color: 'var(--c-purple)', borderRadius: 8, padding: '1px 8px', fontWeight: 600, display: 'inline-flex', alignItems: 'center', gap: 3 }}>
                      <Icon name="drug" size={11} /> {d.targetItem.name}
                    </span>
                  )}
                  {showDoctorFields && d.className && (
                    <span style={{ fontSize: 11, background: 'var(--c-warning-bg)', color: 'var(--c-warning)', borderRadius: 8, padding: '1px 8px', fontWeight: 700, border: '1px solid var(--c-warning-border)' }}>
                      {d.className}
                    </span>
                  )}
                </div>
              </div>

              {/* Actions */}
              <div style={{ display: 'flex', gap: 4, flexShrink: 0, alignItems: 'center' }}>
                {/* Wish star */}
                {canSeeWishlist && (() => { const isW = wishedDoctors.has(d.id); return (
                  <button onClick={() => toggleWish(d.id, d.name, { specialty: d.specialty, pharmacyName: d.pharmacyName, areaName: d.area?.name })} title={isW ? 'إزالة من قائمة الطلبات' : 'أضف لقائمة الطلبات'} style={{
                    background: isW ? 'var(--c-accent-light)' : 'transparent', border: `1.5px solid ${isW ? 'var(--c-accent)' : 'var(--c-border)'}`,
                    borderRadius: 8, width: 30, height: 30, cursor: 'pointer', fontSize: 15,
                    display: 'flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0,
                    opacity: isW ? 1 : 0.45, transition: 'all 0.15s',
                  }}>⭐</button>
                ); })()}
                <button onClick={() => openEdit(d)} title="تعديل" style={{
                  fontSize: 15, padding: '4px 8px', borderRadius: 8,
                  border: '1px solid var(--c-accent)', background: 'var(--c-accent-light)', color: 'var(--c-accent)',
                  cursor: 'pointer', display: 'inline-flex', alignItems: 'center',
                }}><Icon name="edit" size={13} /></button>
                <button onClick={() => remove(d.id)} title="حذف" style={{
                  fontSize: 15, padding: '4px 8px', borderRadius: 8,
                  border: '1px solid var(--c-danger-border)', background: 'var(--c-danger-bg)', color: 'var(--c-danger)',
                  cursor: 'pointer', display: 'inline-flex', alignItems: 'center',
                }}><Icon name="delete" size={13} /></button>
              </div>
            </div>
          ))}
        </div>
      )}
      </>)}

      {/* ── VISITS TAB ───────────────────────────────────── */}
      {activeTab === 'visits' && showVisitAnalysis && (
        <div>
          {/* الشريط العلوي: نطاق المندوبين وطريقة العرض يميناً، والاستيراد زر صغير يساراً */}
          {!isFieldRep && (!isProvinceLeader || (showDofiedPull && dofiedInfo?.enabled)) && (
            <div style={{ display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: 6, marginBottom: 10 }}>
              {!isProvinceLeader && <ProvinceScopeSwitch compact reps={managerRepsAll} value={onlyProvince} onChange={v => { setOnlyProvince(v); setVisitRepFilter(null); setArchiveRepFilter(null); }} />}
              {onlyProvince && !isProvinceLeader && managerReps.length > 0 && (
                <div role="group" aria-label="طريقة العرض" style={{ display: 'inline-flex', gap: 2, padding: 1.5, borderRadius: 999, border: '1px solid var(--c-border)', background: 'var(--c-bg)' }}>
                  {([['company', 'الشركة'], ['province', 'المحافظة']] as const).map(([mode, label]) => {
                    const active = provinceViewMode === mode;
                    return (
                      <button key={mode} type="button" aria-pressed={active} title={`عرض المندوبين حسب ${label}`}
                        onClick={() => { setProvinceViewMode(mode); if (mode === 'company') setVisitProvinceFilter(null); setVisitRepFilter(null); }}
                        style={{ padding: '2px 9px', borderRadius: 999, border: 'none', cursor: 'pointer', fontSize: 11.5, fontWeight: 700, fontFamily: 'inherit',
                          background: active ? 'var(--c-accent-light)' : 'transparent', color: active ? 'var(--c-accent)' : 'var(--c-text-secondary)' }}>{label}</button>
                    );
                  })}
                </div>
              )}
              {showVisitsImport && !isProvinceLeader && <button
                onClick={() => { setVisitsModalInitialData(null); setShowVisitsImportModal(true); }}
                title="استيراد زيارات الأطباء بالجملة من ملف إكسل خارجي — بدل تسجيلها واحدة تلو الأخرى"
                style={{
                  marginInlineStart: 'auto', display: 'inline-flex', alignItems: 'center', gap: 4,
                  padding: '4px 10px', borderRadius: 999, fontSize: 11, fontWeight: 700, cursor: 'pointer',
                  border: '1px solid var(--c-border)', background: 'var(--c-bg)', color: 'var(--c-text-secondary)',
                }}><Icon name="import" size={12} /> استيراد</button>}
              {/* 2026-12-12: الخادم يسمح به للحساب المستلم في «ربط دوفايد» فقط (enabled) */}
              {showDofiedPull && dofiedInfo?.enabled && <button
                onClick={startDofiedPull}
                disabled={dofiedRunning || dofiedInfo?.configured === false}
                title={dofiedRunning ? (dofiedJob?.message || 'جارِ السحب…')
                  : dofiedInfo?.configured === false ? 'ربط دوفايد غير مُعدّ بعد — تواصل مع الإدارة'
                  : dofiedInfo?.window ? `سحب كولات مندوبيك من دوفايد: ${dofiedInfo.window.from} ← ${dofiedInfo.window.to}${dofiedInfo.window.lastPulled ? ` (آخر يوم مسحوب ${dofiedInfo.window.lastPulled})` : ''}`
                  : 'سحب كولات مندوبيك من دوفايد'}
                style={{
                  marginInlineStart: showVisitsImport && !isProvinceLeader ? 0 : 'auto', display: 'inline-flex', alignItems: 'center', gap: 4,
                  padding: '4px 10px', borderRadius: 999, fontSize: 11, fontWeight: 700,
                  cursor: dofiedRunning ? 'progress' : 'pointer', opacity: dofiedInfo?.configured === false ? 0.5 : 1,
                  border: '1px solid var(--c-accent)', background: 'var(--c-accent-light)', color: 'var(--c-accent)',
                }}><Icon name={dofiedRunning ? 'loading' : 'export'} size={12} className={dofiedRunning ? 'animate-spin' : undefined} />
                {dofiedRunning
                  ? (dofiedJob?.progress?.total ? `دوفايد: يوم ${dofiedJob.progress.done} من ${dofiedJob.progress.total}…`
                    : /المطابقة/.test(dofiedJob?.message || '') ? 'دوفايد: جارِ المطابقة…' : 'جارِ السحب من دوفايد…')
                  : 'استيراد الكولات من دوفايد'}</button>}
            </div>
          )}

          {!isFieldRep && (showVisitsImport || showDofiedPull) && pendingVisitsImport && (
            <div style={{
              display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 10,
              marginBottom: 14, padding: '10px 14px', borderRadius: 10,
              background: 'var(--c-warning-bg, #fffbeb)', border: '1px solid var(--c-warning-border, #fde68a)',
            }}>
              <span style={{ fontSize: 12.5, fontWeight: 600, color: 'var(--c-warning, #92400e)' }}>
                📋 لديك ملف زيارات {pendingVisitsImport.source === 'dofied' ? 'مسحوب من دوفايد' : 'مرفوع من تلكرام'} بانتظار المراجعة — "{pendingVisitsImport.fileName}"
                {' '}({(pendingVisitsImport.doctorRows?.length ?? 0)} طبيب / {(pendingVisitsImport.pharmacyRows?.length ?? 0)} صيدلية)
              </span>
              <div style={{ display: 'flex', gap: 8 }}>
                <button
                  onClick={() => { setVisitsModalInitialData(pendingVisitsImport); setShowVisitsImportModal(true); }}
                  style={{ padding: '6px 14px', borderRadius: 8, fontSize: 12, fontWeight: 700, cursor: 'pointer', border: '1.5px solid var(--c-accent)', background: 'var(--c-accent-light)', color: 'var(--c-accent)' }}
                >إكمال المطابقة</button>
                <button
                  onClick={() => { if (confirm('إلغاء ملف الزيارات المعلَّق نهائياً بلا حفظ أي شيء منه؟')) cancelPendingVisitsImport(); }}
                  style={{ padding: '6px 14px', borderRadius: 8, fontSize: 12, fontWeight: 700, cursor: 'pointer', border: '1.5px solid #fecaca', background: '#fff', color: '#dc2626' }}
                >إلغاء الملف</button>
              </div>
            </div>
          )}

          {/* عرض المحافظة: اختيار المحافظة */}
          {!isFieldRep && byProvinceView && managerReps.length > 0 && (
            <div style={{ display: 'flex', gap: 5, flexWrap: 'wrap', marginBottom: 10 }}>
              {provinceGroups.map(g => {
                const active = activeProvinceId === g.id;
                return (
                  <button key={g.id} onClick={() => { setVisitProvinceFilter(g.id); setVisitRepFilter(null); }}
                    style={{
                      padding: '3px 10px', borderRadius: 20, fontSize: 11.5, fontWeight: 600, cursor: 'pointer',
                      border: `1px solid ${active ? 'var(--c-accent)' : 'var(--c-border)'}`,
                      background: active ? 'var(--c-accent-light)' : 'var(--c-bg)',
                      color: active ? 'var(--c-accent)' : 'var(--c-text-secondary)',
                    }}>
                    {g.name} <span style={{ opacity: .65, fontWeight: 700 }}>({g.reps.length})</span>
                  </button>
                );
              })}
            </div>
          )}

          {/* Company selector (office roles — oversee multiple main companies; server returns companies only for them) */}
          {!isFieldRep && managerCompanies.length > 0 && !byProvinceView && (
            <div style={{ marginBottom: 10 }}>
              <div style={{ display: 'flex', gap: 5, flexWrap: 'wrap' }}>
                {!onlyProvince && <button
                  onClick={() => { setVisitCompanyFilter(null); setVisitRepFilter(null); }}
                  style={{
                    padding: '3px 10px', borderRadius: 20, fontSize: 11.5, fontWeight: 600, cursor: 'pointer',
                    border: `1px solid ${visitCompanyFilter === null ? 'var(--c-accent)' : 'var(--c-border)'}`,
                    background: visitCompanyFilter === null ? 'var(--c-accent-light)' : 'var(--c-bg)',
                    color: visitCompanyFilter === null ? 'var(--c-accent)' : 'var(--c-text-secondary)',
                  }}>الكل</button>}
                {provinceCompanies.map(c => (
                  <button
                    key={c.id}
                    onClick={() => { setVisitCompanyFilter(c.id); setVisitRepFilter(null); }}
                    title="إظهار زيارات كل مندوبي هذه الشركة مجتمعة"
                    style={{
                      padding: '3px 10px', borderRadius: 20, fontSize: 11.5, fontWeight: 600, cursor: 'pointer',
                      border: `1px solid ${visitCompanyFilter === c.id ? 'var(--c-accent)' : 'var(--c-border)'}`,
                      background: visitCompanyFilter === c.id ? 'var(--c-accent-light)' : 'var(--c-bg)',
                      color: visitCompanyFilter === c.id ? 'var(--c-accent)' : 'var(--c-text-secondary)',
                    }}>{c.name}</button>
                ))}
              </div>
            </div>
          )}

          {/* Rep selector (managers only) — hidden until a specific company is chosen when multiple companies exist */}
          {!isFieldRep && managerRepsAll.length > 0 && (managerCompanies.length === 0 || visitCompanyFilter !== null || byProvinceView) && (() => {
            const visibleReps = visitRepCandidates;
            return (
            <div style={{ marginBottom: 10 }}>
              {(() => {
                // ترتيب الشرائح مجموعات: كل قائد فريق ثم مندوبوه في صف، والقائد التالي
                // في الصف أسفله. حين لا يكون القائد نفسه ضمن القائمة (حسابات المدراء
                // غير مدير الشركة) يبقى نفس التجميع بلا شريحته. مَن بلا قائد في الآخر.
                const chip = (rep: ManagerRep, isLeader = false) => {
                  const active = visitRepFilter === rep.userId;
                  return (
                    <span key={rep.userId} style={{ display: 'inline-flex', alignItems: 'center' }}>
                    <button
                      onClick={() => setVisitRepFilter(rep.userId)}
                      title={isLeader ? 'قائد الفريق' : undefined}
                      style={{
                        padding: '3px 10px', borderRadius: 20, fontSize: 11.5, fontWeight: isLeader ? 800 : 600, cursor: 'pointer',
                        border: `1px solid ${active ? 'var(--c-accent)' : isLeader ? 'var(--c-text-secondary)' : 'var(--c-border)'}`,
                        background: active ? 'var(--c-accent-light)' : 'var(--c-bg)',
                        color: active ? 'var(--c-accent)' : isLeader ? 'var(--c-text-primary)' : 'var(--c-text-secondary)',
                      }}>
                        {isLeader && '★ '}{rep.name}
                        <ExternalLinkMark source="dofied" info={dofiedLinks.byId[rep.userId]} known={dofiedLinks.known('dofied')} quiet />
                        {/* وسم خفيف بما لا يظهر في الشريحة أعلاها: شركته في عرض المحافظة، ومحافظته في عرض الشركة */}
                        {(byProvinceView ? rep.company?.name : showProvinceTag && rep.provinces?.map(p => p.name).join('، ')) && (
                          <span style={{ marginInlineStart: 6, fontSize: 10.5, fontWeight: 500, opacity: .6 }}>
                            {byProvinceView ? rep.company?.name : rep.provinces?.map(p => p.name).join('، ')}
                          </span>
                        )}
                      </button>
                      <DofiedLink kind="reports" info={dofiedLinks.byId[rep.userId]?.dofied.ref} label={rep.name} period={dofiedPer} />
                    </span>
                  );
                };
                const groups = new Map<number, { leader: ManagerRep | null; members: ManagerRep[] }>();
                for (const rep of visibleReps) {
                  const tl = rep.teamLeader;
                  if (tl && tl.userId !== rep.userId) {
                    if (!groups.has(tl.userId)) groups.set(tl.userId, { leader: null, members: [] });
                    groups.get(tl.userId)!.members.push(rep);
                  }
                }
                const loose: ManagerRep[] = [];
                for (const rep of visibleReps) {
                  if (groups.has(rep.userId)) groups.get(rep.userId)!.leader = rep;
                  else if (!(rep.teamLeader && rep.teamLeader.userId !== rep.userId)) loose.push(rep);
                }
                const rowStyle = { display: 'flex', gap: 5, flexWrap: 'wrap' as const, alignItems: 'center' };
                const allBtn = (
                  <button
                    onClick={() => setVisitRepFilter(null)}
                    style={{
                      padding: '3px 10px', borderRadius: 20, fontSize: 11.5, fontWeight: 600, cursor: 'pointer',
                      border: `1px solid ${visitRepFilter === null ? 'var(--c-accent)' : 'var(--c-border)'}`,
                      background: visitRepFilter === null ? 'var(--c-accent-light)' : 'var(--c-bg)',
                      color: visitRepFilter === null ? 'var(--c-accent)' : 'var(--c-text-secondary)',
                    }}>الكل</button>
                );
                // مندوبو المحافظات صف أفقي واحد مرتَّب (المحافظة ثم القائد ثم الاسم)
                if (onlyProvince) return <div style={rowStyle}>{visibleReps.map(r => chip(r, !!r.isLeader))}</div>;
                if (groups.size === 0) return <div style={rowStyle}>{allBtn}{visibleReps.map(r => chip(r))}</div>;
                return (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                    <div style={rowStyle}>{allBtn}</div>
                    {[...groups.entries()].map(([tlId, g]) => (
                      <div key={tlId} style={{ ...rowStyle, paddingTop: 6, borderTop: '1px dashed var(--c-border)' }}>
                        {g.leader && chip(g.leader, true)}
                        {g.members.map(r => chip(r))}
                      </div>
                    ))}
                    {loose.length > 0 && (
                      <div style={{ ...rowStyle, paddingTop: 6, borderTop: '1px dashed var(--c-border)' }}>{loose.map(r => chip(r))}</div>
                    )}
                  </div>
                );
              })()}
              {dofiedLinks.known('dofied') && visibleReps.some(r => dofiedLinks.byId[r.userId]?.dofied?.linked === false) && <ExternalLinkLegend source="dofied" />}
              {/* مندوب مختار غير مربوط بدوفايد ← تنبيه + ربطه من هنا (موظف المكتب) */}
              {visitRepFilter != null && dofiedLinks.known('dofied') && dofiedLinks.byId[visitRepFilter]?.dofied?.linked === false && (
                <RepLinkPrompt key={visitRepFilter} source="dofied" userId={visitRepFilter} onLinked={dofiedLinks.reload} />
              )}
            </div>
            );
          })()}

          {/* الأطباء / الصيدليات + ملخص كل المندوبين — سطر واحد */}
          {(!isMarketer || !isFieldRep) && <div style={{ display: 'flex', alignItems: 'center', gap: 6, marginBottom: 10, flexWrap: 'wrap' }}>
            {!isMarketer && (
              <div role="group" aria-label="نوع التحليل" style={{ display: 'inline-flex', gap: 2, padding: 1.5, borderRadius: 999, border: '1px solid var(--c-border)', background: 'var(--c-bg)' }}>
                {([['doctors', 'doctor', 'الأطباء'], ['pharmacies', 'pharmacy', 'الصيدليات']] as const).map(([type, icon, label]) => {
                  const active = visitAnalysisType === type;
                  return (
                    <button key={type} type="button" aria-pressed={active} onClick={() => setVisitAnalysisType(type)}
                      style={{
                        display: 'inline-flex', alignItems: 'center', gap: 4, padding: '3px 11px', borderRadius: 999, border: 'none',
                        fontSize: 12, fontWeight: 700, fontFamily: 'inherit', cursor: 'pointer',
                        background: active ? 'var(--c-accent)' : 'transparent', color: active ? '#fff' : 'var(--c-text-secondary)',
                      }}><Icon name={icon} size={12} /> {label}</button>
                  );
                })}
              </div>
            )}
            {!isFieldRep && (
              <button
                onClick={() => setShowRepsSummaryModal(true)}
                title="ملخص زيارات كل المندوبين دفعة واحدة"
                style={{
                  marginInlineStart: 'auto', display: 'inline-flex', alignItems: 'center', gap: 4,
                  padding: '4px 10px', borderRadius: 999, fontSize: 11.5, fontWeight: 700, cursor: 'pointer',
                  border: '1px solid var(--c-accent)', background: 'var(--c-accent-light)', color: 'var(--c-accent)',
                }}
              ><Icon name="menu" size={12} /> كل المندوبين</button>
            )}
            {isTL && (() => {
              const busy = visitAnalysisType === 'doctors' ? visitLoading : pharmVisitLoading;
              return (
                <button onClick={() => (visitAnalysisType === 'doctors' ? loadVisits(true) : loadPharmVisits(true))} disabled={busy} title="تحديث" aria-label="تحديث"
                  style={{ width: 28, height: 28, padding: 0, borderRadius: '50%', border: '1px solid var(--c-border)', background: '#fff', color: 'var(--c-accent)', cursor: 'pointer', display: 'inline-flex', alignItems: 'center', justifyContent: 'center', opacity: busy ? 0.7 : 1 }}>
                  <Icon name="refresh" size={13} className={busy ? 'icon-spin' : undefined} />
                </button>
              );
            })()}
          </div>}

          {/* ─── DOCTORS ANALYSIS ───────────────────────────── */}
          {visitAnalysisType === 'doctors' && (<>
          {/* Month filter bar */}
          {(() => {
            const now = new Date();
            const MONTHS = ['يناير','فبراير','مارس','أبريل','مايو','يونيو','يوليو','أغسطس','سبتمبر','أكتوبر','نوفمبر','ديسمبر'];
            const options: { month: number; year: number; label: string }[] = [];
            for (let i = 0; i < 4; i++) {
              const d = new Date(now.getFullYear(), now.getMonth() - i, 1);
              options.push({ month: d.getMonth() + 1, year: d.getFullYear(), label: `${MONTHS[d.getMonth()]} ${String(d.getFullYear()).slice(2)}` });
            }
            const currentLabel = visitMonthFilter
              ? (options.find(o => o.month === visitMonthFilter.month && o.year === visitMonthFilter.year)?.label
                  ?? `${MONTHS[visitMonthFilter.month - 1]} ${String(visitMonthFilter.year).slice(2)}`)
              : 'الكل';
            if (isTL) return <MonthBar options={options} value={visitMonthFilter} onChange={setVisitMonthFilter} />;
            // يظهر في الوضعين (الشهر المختار مطويّاً أو قائمة الأشهر مفتوحة)
            const dayStrip = visitMonthFilter && (() => {
                    // شريط أيام الشهر: كل يوم رُفعت له زيارة يُلوَّن بلون واحد (للدلالة فقط).
                    // الضغط على يوم مُلوَّن يعرض زيارات ذلك اليوم وحده؛ ضغطة ثانية تُلغيه.
                    const daysInMonth = new Date(visitMonthFilter.year, visitMonthFilter.month, 0).getDate();
                    const isCurrentMonth = now.getMonth() + 1 === visitMonthFilter.month && now.getFullYear() === visitMonthFilter.year;
                    return (
                      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 2, marginInlineStart: 8, flex: '1 1 auto', minWidth: 0, opacity: visitLoading ? 0.5 : 1, transition: 'opacity .2s' }}>
                        {Array.from({ length: daysInMonth }, (_, i) => i + 1).map(day => {
                          const count = visitDayCounts[day] ?? 0;
                          const isToday = isCurrentMonth && day === now.getDate();
                          const selected = visitDayFilter === day;
                          // الجمعة عطلة — تُميَّز باللون
                          const isFriday = new Date(visitMonthFilter.year, visitMonthFilter.month - 1, day).getDay() === 5;
                          return (
                            <span key={day}
                              onClick={count ? () => setVisitDaySel(selected ? null : { month: visitMonthFilter.month, year: visitMonthFilter.year, day }) : undefined}
                              title={(isFriday ? 'جمعة (عطلة) — ' : '') + (count ? `${day}/${visitMonthFilter.month} — ${count} زيارة${selected ? ' (اضغط لإلغاء الفلتر)' : ' — اضغط لعرض زيارات هذا اليوم فقط'}` : `${day}/${visitMonthFilter.month} — لا زيارات`)}
                              style={{
                                width: 15, height: 15, borderRadius: 4, display: 'inline-flex', alignItems: 'center', justifyContent: 'center',
                                fontSize: 8.5, fontWeight: count ? 700 : 500, cursor: count ? 'pointer' : 'default',
                                background: selected ? 'var(--c-accent)' : count ? 'color-mix(in srgb, var(--c-accent) 22%, transparent)' : 'var(--c-bg)',
                                color: selected ? '#fff' : count ? 'var(--c-accent)' : 'var(--c-text-muted)',
                                border: selected ? '1px solid var(--c-accent)' : count ? '1px solid color-mix(in srgb, var(--c-accent) 35%, transparent)' : isToday ? '1.5px solid var(--c-accent)' : '1px solid var(--c-border)',
                                boxShadow: selected ? '0 0 0 2px var(--c-accent-light)' : undefined,
                                // الجمعة: لون أحمر خافت — تمييز واضح كعطلة
                                ...(isFriday ? {
                                  borderStyle: 'dashed', borderColor: 'var(--c-danger, #ef4444)',
                                  ...(selected ? {} : { color: 'var(--c-danger, #ef4444)', background: count ? 'color-mix(in srgb, var(--c-danger, #ef4444) 18%, transparent)' : 'color-mix(in srgb, var(--c-danger, #ef4444) 7%, transparent)' }),
                                } : {}),
                              }}>{day}</span>
                          );
                        })}
                        {visitDayFilter && (
                          <button onClick={() => setVisitDaySel(null)}
                            style={{ fontSize: 10, fontWeight: 700, padding: '0 7px', height: 15, borderRadius: 8, border: '1px solid var(--c-accent)', background: 'var(--c-accent-light)', color: 'var(--c-accent)', cursor: 'pointer', whiteSpace: 'nowrap' }}
                          >يوم {visitDayFilter} ✕</button>
                        )}
                      </div>
                    );
                  })();
            return (
              !showVisitMonthPicker ? (
                <div style={{ display: 'flex', alignItems: 'center', gap: 5, marginBottom: 14, direction: 'rtl' }}>
                  <span style={{ fontSize: 11, fontWeight: 600, color: 'var(--c-text-muted)', flexShrink: 0, display: 'inline-flex' }}><Icon name="calendar" size={12} /></span>
                  <button
                    style={{
                      fontSize: 11, fontWeight: 700, padding: '3px 9px', borderRadius: 14, flexShrink: 0,
                      border: '1px solid var(--c-accent)', background: 'var(--c-accent-light)', color: 'var(--c-accent)',
                      cursor: 'default', whiteSpace: 'nowrap',
                    }}>{currentLabel}</button>
                  <button
                    onClick={() => setShowVisitMonthPicker(true)}
                    style={{
                      fontSize: 13, padding: '2px 8px', borderRadius: 14, flexShrink: 0,
                      border: '1px solid var(--c-border)', background: 'transparent', color: 'var(--c-text-muted)',
                      cursor: 'pointer', lineHeight: 1,
                    }}>‹</button>
                  {dayStrip}
                </div>
              ) : (<>
                <div style={{ display: 'flex', alignItems: 'center', gap: 5, marginBottom: 14, direction: 'rtl', overflowX: 'auto', flexWrap: 'nowrap', paddingBottom: 2, WebkitOverflowScrolling: 'touch' as any }}>
                  <span style={{ fontSize: 11, fontWeight: 600, color: 'var(--c-text-muted)', flexShrink: 0, display: 'inline-flex' }}><Icon name="calendar" size={12} /></span>
                  <button
                    onClick={() => { setVisitMonthFilter(null); setShowVisitMonthPicker(false); }}
                    style={{
                      fontSize: 11, fontWeight: 700, padding: '3px 9px', borderRadius: 14, flexShrink: 0,
                      border: `1px solid ${visitMonthFilter === null ? 'var(--c-accent)' : 'var(--c-border)'}`,
                      background: visitMonthFilter === null ? 'var(--c-accent-light)' : 'transparent',
                      color: visitMonthFilter === null ? 'var(--c-accent)' : 'var(--c-text-muted)',
                      cursor: 'pointer', whiteSpace: 'nowrap',
                    }}>الكل</button>
                  {options.map(o => {
                    const active = visitMonthFilter?.month === o.month && visitMonthFilter?.year === o.year;
                    return (
                      <button key={`${o.month}-${o.year}`}
                        onClick={() => setVisitMonthFilter({ month: o.month, year: o.year })}
                        style={{
                          fontSize: 11, fontWeight: active ? 700 : 400, padding: '3px 9px', borderRadius: 14, flexShrink: 0,
                          border: `1px solid ${active ? 'var(--c-accent)' : 'var(--c-border)'}`,
                          background: active ? 'var(--c-accent-light)' : 'transparent',
                          color: active ? 'var(--c-accent)' : 'var(--c-text-muted)',
                          cursor: 'pointer', whiteSpace: 'nowrap',
                        }}>{o.label}</button>
                    );
                  })}
                </div>
                {dayStrip && <div style={{ display: 'flex', marginTop: -8, marginBottom: 14 }}>{dayStrip}</div>}
                </>
              )
            );
          })()}

          {/* Summary strip */}
          {!visitLoading && visitAreas.length > 0 && (() => {
            const total   = visitAreas.reduce((s, a) => s + a.totalDoctors, 0) + noAreaStats.total;
            const visited = visitAreas.reduce((s, a) => s + a.visitedCount, 0) + noAreaStats.visited;
            const writing = visitAreas.reduce((s, a) => s + a.writingCount, 0) + noAreaStats.writing;
            const totalVisits = visitAreas.reduce((s, a) => s + a.totalVisits, 0) + noAreaStats.totalVisits;
            const pct = total > 0 ? Math.round(visited / total * 100) : 0;
            const sortedAreas = [...visitAreas].sort((a, b) => {
              const pa = a.totalDoctors > 0 ? a.visitedCount / a.totalDoctors : 0;
              const pb = b.totalDoctors > 0 ? b.visitedCount / b.totalDoctors : 0;
              return pb - pa;
            });
            return (
              <div style={{ display: 'flex', gap: 6, marginBottom: 12 }}>
                {[
                  { label: 'الأطباء', value: total,   icon: 'doctor' as const,      accent: 'var(--c-accent)',  clickable: 'total',   sub: undefined as string | undefined },
                  { label: 'الزيارات',    value: totalVisits, icon: 'checkCircle' as const, accent: 'var(--c-success)', clickable: 'visited', sub: totalVisits !== visited ? `${visited} طبيب` : undefined },
                  { label: 'يكتبون',  value: writing, icon: 'edit' as const,        accent: 'var(--c-purple)',  clickable: 'writing', sub: undefined as string | undefined },
                  { label: 'التغطية',   value: `${pct}%`, icon: 'navSalesData' as const, accent: 'var(--c-warning)', clickable: 'coverage', sub: undefined as string | undefined },
                ].map(s => {
                  const isActiveCard = s.clickable === 'coverage' ? showCoveragePopup : s.clickable === 'writing' ? showWritingPopup : s.clickable === 'visited' ? showVisitedPopup : s.clickable === 'total' ? showTotalPopup : false;
                  const borderColor  = isActiveCard ? s.accent : 'var(--c-border)';
                  const handleClick  = s.clickable === 'coverage' ? () => setShowCoveragePopup(v => !v)
                                     : s.clickable === 'writing'  ? () => setShowWritingPopup(v => !v)
                                     : s.clickable === 'visited'  ? () => setShowVisitedPopup(v => !v)
                                     : s.clickable === 'total'    ? () => setShowTotalPopup(v => !v)
                                     : undefined;
                  return (
                  <div key={s.label}
                    ref={s.clickable === 'coverage' ? coverageCardRef : s.clickable === 'writing' ? writingCardRef : s.clickable === 'visited' ? visitedCardRef : s.clickable === 'total' ? totalCardRef : undefined}
                    onClick={handleClick}
                    style={{
                      flex: '1 1 0', minWidth: 0, background: '#fff', borderRadius: 10, padding: '7px 4px',
                      border: `1px solid ${borderColor}`,
                      textAlign: 'center', boxShadow: '0 1px 4px rgba(0,0,0,0.04)',
                      cursor: s.clickable ? 'pointer' : 'default',
                      position: 'relative', transition: 'border-color 0.15s',
                    }}>
                    <div style={{ fontSize: 17, fontWeight: 700, color: s.accent, lineHeight: 1.2 }}>{s.value}</div>
                    <div style={{ fontSize: 11, color: 'var(--c-text-muted)', marginTop: 1, display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 3 }}><Icon name={s.icon} size={11} /> {s.label}</div>
                    {s.sub && <div style={{ fontSize: 10, color: 'var(--c-text-muted)' }}>({s.sub})</div>}

                    {/* Visited doctors popup */}
                    {s.clickable === 'total' && showTotalPopup && (() => {
                      const sorted = [...visitAreas].sort((a, b) => b.totalDoctors - a.totalDoctors);
                      return (
                        <>
                          <div onClick={e => { e.stopPropagation(); setShowTotalPopup(false); }} style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.4)', zIndex: 998 }} />
                          <div
                            onClick={e => e.stopPropagation()}
                            style={{
                              position: 'fixed', top: '50%', left: '50%',
                              transform: 'translate(-50%,-50%)',
                              background: '#fff', borderRadius: 16, border: '1px solid var(--c-border)',
                              boxShadow: '0 12px 48px rgba(0,0,0,0.22)', zIndex: 999,
                              width: 'min(92vw,380px)', maxHeight: '80vh',
                              display: 'flex', flexDirection: 'column', direction: 'rtl',
                            }}>
                          <div style={{ padding: '12px 16px 10px', borderBottom: '1px solid var(--c-border-light)', display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexShrink: 0 }}>
                            <span style={{ fontSize: 14, fontWeight: 700, color: 'var(--c-accent)', display: 'inline-flex', alignItems: 'center', gap: 5 }}><Icon name="person" size={14} /> توزيع الأطباء بالمناطق</span>
                            <button onClick={() => setShowTotalPopup(false)} style={{ background: 'none', border: 'none', cursor: 'pointer', color: 'var(--c-text-muted)', fontSize: 18, lineHeight: 1, display: 'flex' }}><Icon name="close" size={18} /></button>
                          </div>
                          <div style={{ overflowY: 'auto', flex: 1, padding: '8px 0' }}>
                            {sorted.map((area, idx) => {
                              const pctArea = area.totalDoctors > 0 ? Math.round(area.visitedCount / area.totalDoctors * 100) : 0;
                              const barColor = pctArea >= 80 ? 'var(--c-success)' : pctArea >= 50 ? 'var(--c-accent)' : pctArea > 0 ? 'var(--c-warning)' : 'var(--c-text-muted)';
                              return (
                                <div key={String(area.id)} style={{ padding: '7px 16px', borderBottom: idx < sorted.length - 1 ? '1px solid var(--c-bg)' : 'none' }}>
                                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 4 }}>
                                    <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                                      <Icon name="location" size={12} style={{ color: 'var(--c-text-muted)' }} />
                                      <span style={{ fontSize: 13, fontWeight: 600, color: 'var(--c-text-primary)' }}>{area.name}</span>
                                    </div>
                                    <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                                      <span style={{ fontSize: 12, fontWeight: 700, color: 'var(--c-accent)', background: 'var(--c-accent-light)', padding: '1px 9px', borderRadius: 10 }}>{area.totalDoctors}</span>
                                      <span style={{ fontSize: 11, color: barColor, fontWeight: 600 }}>{pctArea}%</span>
                                    </div>
                                  </div>
                                  <div style={{ height: 4, background: 'var(--c-bg)', borderRadius: 4, overflow: 'hidden' }}>
                                    <div style={{ width: `${pctArea}%`, height: '100%', background: barColor, borderRadius: 4, transition: 'width 0.3s' }} />
                                  </div>
                                </div>
                              );
                            })}
                          </div>
                          <div style={{ padding: '8px 16px 2px', borderTop: '1px solid var(--c-border-light)', display: 'flex', justifyContent: 'space-between', flexShrink: 0 }}>
                            <span style={{ fontSize: 11, color: 'var(--c-text-muted)' }}>الإجمالي</span>
                            <span style={{ fontSize: 12, fontWeight: 700, color: 'var(--c-accent)' }}>{total} طبيب في {sorted.length} منطقة</span>
                          </div>
                          </div>
                        </>
                      );
                    })()}

                    {/* Visited doctors popup */}
                    {s.clickable === 'visited' && showVisitedPopup && (() => {
                      const visitedDocs = visitAreas.flatMap(a => a.doctors.filter(d => d.visited));
                      return (
                        <>
                          <div onClick={e => { e.stopPropagation(); setShowVisitedPopup(false); setExpandedDocIds(new Set<number>()); }} style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.4)', zIndex: 998 }} />
                          <div
                            onClick={e => e.stopPropagation()}
                            style={{
                              position: 'fixed', top: '50%', left: '50%',
                              transform: 'translate(-50%,-50%)',
                              background: '#fff', borderRadius: 16, border: '1px solid var(--c-border)',
                              boxShadow: '0 12px 48px rgba(0,0,0,0.22)', zIndex: 999,
                              width: 'min(92vw,440px)', maxHeight: '80vh',
                              display: 'flex', flexDirection: 'column', direction: 'rtl',
                            }}>
                          <div style={{ padding: '14px 16px 12px', borderBottom: '1px solid var(--c-border-light)', display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexShrink: 0 }}>
                            <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                              <div style={{ width: 32, height: 32, borderRadius: 8, background: 'var(--c-success)', display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: 15, color: '#fff' }}><Icon name="checkCircle" size={17} /></div>
                              <div>
                                <div style={{ fontSize: 14, fontWeight: 700, color: 'var(--c-text-primary)' }}>الأطباء المُزارون</div>
                                <div style={{ fontSize: 11, color: 'var(--c-text-muted)' }}>{visitedDocs.length} طبيب</div>
                              </div>
                            </div>
                            <button onClick={() => { setShowVisitedPopup(false); setExpandedDocIds(new Set<number>()); }}
                              style={{ width: 28, height: 28, borderRadius: '50%', background: 'var(--c-bg)', border: 'none', cursor: 'pointer', color: 'var(--c-text-secondary)', fontSize: 14, display: 'flex', alignItems: 'center', justifyContent: 'center' }}><Icon name="close" size={14} /></button>
                          </div>
                          {visitedDocs.length === 0 ? (
                            <div style={{ padding: '14px 16px', color: 'var(--c-text-muted)', fontSize: 13 }}>لا توجد زيارات</div>
                          ) : (
                            <div style={{ overflowY: 'auto', flex: 1 }}>
                              {visitedDocs.map((doc, idx) => {
                                const lastVisit = doc.visits[0];
                                const item = lastVisit?.item ?? doc.targetItem;
                                const isExpanded = expandedDocIds.has(doc.id);
                                const hasDetails = showDoctorFields && (doc.specialty || doc.area || (doc as any).pharmacyName);
                                return (
                                  <div key={doc.id} style={{
                                    padding: '11px 16px',
                                    borderBottom: idx < visitedDocs.length - 1 ? '1px solid var(--c-border-light)' : 'none',
                                    direction: 'rtl',
                                  }}>
                                    {/* Name row */}
                                    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, marginBottom: hasDetails ? 5 : 0 }}>
                                      <div style={{ display: 'flex', alignItems: 'center', gap: 7 }}>
                                        <span style={{ width: 22, height: 22, borderRadius: '50%', background: 'var(--c-success)', color: '#fff', fontSize: 11, fontWeight: 700, display: 'flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0 }}>{idx + 1}</span>
                                        <span style={{ fontSize: 14, fontWeight: 700, color: 'var(--c-text-primary)' }}>{doc.name}</span>
                                        {doc.visits.length > 1 && (
                                          <span title={`${doc.visits.length} زيارات خلال الفترة المحددة`} style={{ fontSize: 10, fontWeight: 700, background: 'var(--c-success-bg)', color: 'var(--c-success)', borderRadius: 20, padding: '2px 7px', border: '1px solid var(--c-success)', whiteSpace: 'nowrap', flexShrink: 0 }}>×{doc.visits.length}</span>
                                        )}
                                        {hasDetails && (
                                          <button onClick={() => toggleDocExpand(doc.id)} style={{ background: 'none', border: 'none', cursor: 'pointer', padding: '2px 4px', color: 'var(--c-text-muted)', fontSize: 11, lineHeight: 1, transition: 'transform 0.2s', transform: isExpanded ? 'rotate(180deg)' : 'rotate(0deg)' }}>▾</button>
                                        )}
                                      </div>
                                      {item && (
                                        <span style={{ fontSize: 10, background: 'var(--c-danger-bg)', color: 'var(--c-danger)', borderRadius: 20, padding: '3px 9px', fontWeight: 700, whiteSpace: 'nowrap', border: '1px solid var(--c-danger-border)', display: 'inline-flex', alignItems: 'center', gap: 3 }}><Icon name="drug" size={10} /> {item.name}</span>
                                      )}
                                    </div>
                                    {/* Collapsible detail chips */}
                                    {isExpanded && hasDetails && (
                                      <div style={{ paddingRight: 29, display: 'flex', flexWrap: 'wrap', gap: 5, marginTop: 6 }}>
                                        {doc.specialty && (
                                          <span style={{ fontSize: 10, fontWeight: 600, background: 'var(--c-bg)', color: 'var(--c-text-secondary)', borderRadius: 6, padding: '3px 8px', border: '1px solid var(--c-border)', display: 'inline-flex', alignItems: 'center', gap: 3 }}><Icon name="doctor" size={10} /> {doc.specialty}</span>
                                        )}
                                        {doc.area && (
                                          <span style={{ fontSize: 10, fontWeight: 600, background: 'var(--c-danger-bg)', color: 'var(--c-danger)', borderRadius: 6, padding: '3px 8px', border: '1px solid var(--c-danger-border)', display: 'inline-flex', alignItems: 'center', gap: 3 }}><Icon name="location" size={10} /> {doc.area.name}</span>
                                        )}
                                        {(doc as any).pharmacyName && (
                                          <span style={{ fontSize: 10, fontWeight: 600, background: 'var(--c-accent-light)', color: 'var(--c-accent)', borderRadius: 6, padding: '3px 8px', border: '1px solid var(--c-accent)', display: 'inline-flex', alignItems: 'center', gap: 3 }}><Icon name="navDoctors" size={10} /> {(doc as any).pharmacyName}</span>
                                        )}
                                      </div>
                                    )}
                                  </div>
                                );
                              })}
                            </div>
                          )}
                          </div>
                        </>
                      );
                    })()}

                    {/* Coverage popup */}
                    {s.clickable === 'coverage' && showCoveragePopup && (
                      <>
                        <div onClick={e => { e.stopPropagation(); setShowCoveragePopup(false); }} style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.4)', zIndex: 998 }} />
                        <div
                          onClick={e => e.stopPropagation()}
                          style={{
                            position: 'fixed', top: '50%', left: '50%',
                            transform: 'translate(-50%,-50%)',
                            background: '#fff', borderRadius: 16, border: '1px solid var(--c-border)',
                            boxShadow: '0 12px 48px rgba(0,0,0,0.22)', zIndex: 999,
                            width: 'min(92vw,360px)', maxHeight: '80vh',
                            display: 'flex', flexDirection: 'column', direction: 'rtl',
                          }}>
                        <div style={{ padding: '12px 16px 10px', borderBottom: '1px solid var(--c-border-light)', display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexShrink: 0, marginBottom: 6 }}>
                          <span style={{ fontSize: 14, fontWeight: 700, color: 'var(--c-text-primary)', display: 'inline-flex', alignItems: 'center', gap: 5 }}><Icon name="navSalesData" size={14} /> التغطية بالمناطق</span>
                          <button onClick={() => setShowCoveragePopup(false)}
                            style={{ background: 'none', border: 'none', cursor: 'pointer', color: 'var(--c-text-muted)', fontSize: 18, lineHeight: 1, display: 'flex' }}><Icon name="close" size={18} /></button>
                        </div>
                        <div style={{ overflowY: 'auto', flex: 1, padding: '0 16px 8px' }}>
                          {sortedAreas.map(area => {
                            const ap = area.totalDoctors > 0 ? Math.round(area.visitedCount / area.totalDoctors * 100) : 0;
                            const barColor = ap >= 80 ? 'var(--c-success)' : ap >= 50 ? 'var(--c-accent)' : ap > 0 ? 'var(--c-warning)' : 'var(--c-border)';
                            return (
                              <div key={String(area.id)} style={{ marginBottom: 11 }}>
                                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 4 }}>
                                  <span style={{ fontSize: 12, fontWeight: 600, color: 'var(--c-text-secondary)' }}>{area.name}</span>
                                  <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                                    <span style={{ fontSize: 11, color: 'var(--c-text-muted)' }}>{area.visitedCount}/{area.totalDoctors}</span>
                                    <span style={{ fontSize: 12, fontWeight: 700, color: barColor, minWidth: 34, textAlign: 'left' }}>{ap}%</span>
                                  </div>
                                </div>
                                <div style={{ height: 6, borderRadius: 99, background: 'var(--c-bg)', overflow: 'hidden' }}>
                                  <div style={{
                                    height: '100%', borderRadius: 99,
                                    width: `${ap}%`, background: barColor,
                                    transition: 'width 0.4s ease',
                                  }} />
                                </div>
                              </div>
                            );
                          })}
                        </div>
                        </div>
                      </>
                    )}

                    {/* Writing doctors popup */}
                    {s.clickable === 'writing' && showWritingPopup && (() => {
                      const allWritingDocs = visitAreas.flatMap(a => a.doctors.filter(d => d.isWriting))
                        .map(doc => ({ ...doc, _item: doc.visits.find(v => v.feedback === 'writing')?.item ?? doc.targetItem }));
                      // collect unique item names sorted alphabetically
                      const itemNames = [...new Set(
                        allWritingDocs.map(d => d._item?.name).filter(Boolean) as string[]
                      )].sort((a, b) => a.localeCompare(b));
                      const filtered = writingItemFilter
                        ? allWritingDocs.filter(d => d._item?.name === writingItemFilter)
                        : allWritingDocs;
                      return (
                        <>
                          <div onClick={e => { e.stopPropagation(); setShowWritingPopup(false); setWritingItemFilter(null); setExpandedDocIds(new Set<number>()); }} style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.4)', zIndex: 998 }} />
                          <div
                            onClick={e => e.stopPropagation()}
                            style={{
                              position: 'fixed', top: '50%', left: '50%',
                              transform: 'translate(-50%,-50%)',
                              background: '#fff', borderRadius: 16, border: '1px solid var(--c-border)',
                              boxShadow: '0 12px 48px rgba(0,0,0,0.22)', zIndex: 999,
                              width: 'min(92vw,460px)', maxHeight: '80vh',
                              display: 'flex', flexDirection: 'column', direction: 'rtl',
                            }}>
                          {/* Header */}
                          <div style={{ padding: '14px 16px 12px', borderBottom: '1px solid var(--c-border-light)', display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexShrink: 0 }}>
                            <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                              <div style={{ width: 32, height: 32, borderRadius: 8, background: 'var(--c-danger)', display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: 15, color: '#fff' }}><Icon name="edit" size={16} /></div>
                              <div>
                                <div style={{ fontSize: 14, fontWeight: 700, color: 'var(--c-text-primary)' }}>الأطباء الكاتبون</div>
                                <div style={{ fontSize: 11, color: 'var(--c-text-muted)' }}>{filtered.length}{writingItemFilter ? `/${allWritingDocs.length}` : ''} طبيب</div>
                              </div>
                            </div>
                            <button onClick={() => { setShowWritingPopup(false); setWritingItemFilter(null); setExpandedDocIds(new Set()); }}
                              style={{ width: 28, height: 28, borderRadius: '50%', background: 'var(--c-bg)', border: 'none', cursor: 'pointer', color: 'var(--c-text-secondary)', fontSize: 14, lineHeight: 1, display: 'flex', alignItems: 'center', justifyContent: 'center' }}><Icon name="close" size={14} /></button>
                          </div>
                          {/* Item filter pills */}
                          {itemNames.length > 0 && (
                            <div style={{ padding: '10px 16px', borderBottom: '1px solid var(--c-border-light)', display: 'flex', flexWrap: 'wrap', gap: 6, background: 'var(--c-bg)' }}>
                              <button
                                onClick={() => setWritingItemFilter(null)}
                                style={{
                                  fontSize: 11, fontWeight: 600, padding: '4px 12px', borderRadius: 20,
                                  border: `1.5px solid ${writingItemFilter === null ? 'var(--c-danger)' : '#E0E0E0'}`,
                                  background: writingItemFilter === null ? 'var(--c-danger)' : '#fff',
                                  color: writingItemFilter === null ? '#fff' : 'var(--c-text-secondary)',
                                  cursor: 'pointer', transition: 'all 0.15s',
                                }}>الكل</button>
                              {itemNames.map(name => (
                                <button key={name}
                                  onClick={() => setWritingItemFilter(prev => prev === name ? null : name)}
                                  style={{
                                    fontSize: 11, fontWeight: 600, padding: '4px 12px', borderRadius: 20,
                                    border: `1.5px solid ${writingItemFilter === name ? 'var(--c-danger)' : '#E0E0E0'}`,
                                    background: writingItemFilter === name ? 'var(--c-danger-bg)' : '#fff',
                                    color: writingItemFilter === name ? 'var(--c-danger)' : 'var(--c-text-secondary)',
                                    cursor: 'pointer', transition: 'all 0.15s',
                                  }}><Icon name="drug" size={11} style={{ verticalAlign: 'middle', marginLeft: 3 }} /> {name}</button>
                              ))}
                            </div>
                          )}
                          {/* Doctors list */}
                          {filtered.length === 0 ? (
                            <div style={{ padding: '14px 16px', color: 'var(--c-text-muted)', fontSize: 13 }}>لا يوجد أطباء لهذا الايتم</div>
                          ) : (
                            <div style={{ overflowY: 'auto', flex: 1 }}>
                              {filtered.map((doc, idx) => {
                                const isExpanded = expandedDocIds.has(doc.id);
                                const hasDetails = showDoctorFields && (doc.specialty || doc.area || (doc as any).pharmacyName);
                                return (
                                  <div key={doc.id} style={{
                                    padding: '11px 16px',
                                    borderBottom: idx < filtered.length - 1 ? '1px solid var(--c-border-light)' : 'none',
                                    direction: 'rtl',
                                  }}>
                                    {/* Name row */}
                                    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, marginBottom: hasDetails ? 5 : 0 }}>
                                      <div style={{ display: 'flex', alignItems: 'center', gap: 7 }}>
                                        <span style={{ width: 22, height: 22, borderRadius: '50%', background: 'var(--c-danger)', color: '#fff', fontSize: 11, fontWeight: 700, display: 'flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0 }}>{idx + 1}</span>
                                        <span style={{ fontSize: 14, fontWeight: 700, color: 'var(--c-text-primary)' }}>{doc.name}</span>
                                        {hasDetails && (
                                          <button onClick={() => toggleDocExpand(doc.id)} style={{ background: 'none', border: 'none', cursor: 'pointer', padding: '2px 4px', color: 'var(--c-text-muted)', fontSize: 11, lineHeight: 1, transition: 'transform 0.2s', transform: isExpanded ? 'rotate(180deg)' : 'rotate(0deg)' }}>▾</button>
                                        )}
                                      </div>
                                      {doc._item && !writingItemFilter && (
                                        <span style={{ fontSize: 10, background: 'var(--c-danger-bg)', color: 'var(--c-danger)', borderRadius: 20, padding: '3px 9px', fontWeight: 700, whiteSpace: 'nowrap', border: '1px solid var(--c-danger-border)', display: 'inline-flex', alignItems: 'center', gap: 3 }}><Icon name="drug" size={10} /> {doc._item.name}</span>
                                      )}
                                    </div>
                                    {/* Collapsible detail chips */}
                                    {isExpanded && hasDetails && (
                                      <div style={{ paddingRight: 29, display: 'flex', flexWrap: 'wrap', gap: 5, marginTop: 6 }}>
                                        {doc.specialty && (
                                          <span style={{ fontSize: 10, fontWeight: 600, background: 'var(--c-bg)', color: 'var(--c-text-secondary)', borderRadius: 6, padding: '3px 8px', border: '1px solid var(--c-border)', display: 'inline-flex', alignItems: 'center', gap: 3 }}><Icon name="doctor" size={10} /> {doc.specialty}</span>
                                        )}
                                        {doc.area && (
                                          <span style={{ fontSize: 10, fontWeight: 600, background: 'var(--c-danger-bg)', color: 'var(--c-danger)', borderRadius: 6, padding: '3px 8px', border: '1px solid var(--c-danger-border)', display: 'inline-flex', alignItems: 'center', gap: 3 }}><Icon name="location" size={10} /> {doc.area.name}</span>
                                        )}
                                        {(doc as any).pharmacyName && (
                                          <span style={{ fontSize: 10, fontWeight: 600, background: 'var(--c-accent-light)', color: 'var(--c-accent)', borderRadius: 6, padding: '3px 8px', border: '1px solid var(--c-accent)', display: 'inline-flex', alignItems: 'center', gap: 3 }}><Icon name="navDoctors" size={10} /> {(doc as any).pharmacyName}</span>
                                        )}
                                      </div>
                                    )}
                                  </div>
                                );
                              })}
                            </div>
                          )}
                          </div>
                        </>
                      );
                    })()}
                  </div>
                  );
                })}
              </div>
            );
          })()}

          {!visitLoading && <OtherProvinceNote rows={otherProvVisits} />}

          {/* Visits saved in scope but whose doctor isn't in any area shown below */}
          {!visitLoading && hiddenVisits.length > 0 && (
            <div style={{ marginTop: -8, marginBottom: 16, border: '1px solid #fde68a', background: '#fffbeb', borderRadius: 10, padding: '8px 12px', direction: 'rtl' }}>
              <button onClick={() => setShowHiddenVisits(v => !v)}
                style={{ background: 'none', border: 'none', cursor: 'pointer', padding: 0, fontSize: 12.5, fontWeight: 700, color: '#92400e', fontFamily: 'inherit', textAlign: 'right' }}>
                ⚠️ {hiddenVisits.length} زيارة محفوظة لا تظهر في القائمة — طبيبها معطَّل أو غير مربوط بالسيرفي {showHiddenVisits ? '▲' : '▼'}
              </button>
              {showHiddenVisits && (
                <div style={{ marginTop: 8, maxHeight: 260, overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: 4 }}>
                  {hiddenVisits.map(v => (
                    <div key={v.id} style={{ display: 'flex', gap: 10, flexWrap: 'wrap', fontSize: 12, color: '#475569', background: '#fff', borderRadius: 6, padding: '4px 8px' }}>
                      <span style={{ fontWeight: 700, color: '#1e293b' }}>{v.doctorName || '—'}</span>
                      <span>📍 {v.areaName || 'بلا منطقة'}</span>
                      {!v.linkedToSurvey && <span style={{ color: '#b45309' }}>غير مربوط بالسيرفي</span>}
                      <span>👤 {v.repName || '—'}</span>
                      <span>{fmt(v.visitDate)}</span>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}

          {/* Search + filter */}
          <div style={{ display: 'flex', gap: 6, marginBottom: 16, alignItems: 'center', flexWrap: 'wrap' }}>
            <SmartSearch
              value={visitSearch}
              onChange={v => { setVisitSearch(v); sendSearchPingDebounced('doctors', 'doctors-visit'); }}
              placeholder="بحث..."
              suggestions={visitAreas.flatMap(a => a.doctors.map((d: any) => d.name))}
              style={isTL ? { flex: '1 1 180px', minWidth: 0 } : { maxWidth: 260, minWidth: 180 }}
            />
            {!isTL && <>
            <select value={visitItemFilter} onChange={e => setVisitItemFilter(e.target.value)}
              title="اعرض فقط الأطباء الذين لهم زيارة تخص هذا الايتم"
              style={{
                padding: '4px 8px', borderRadius: 8,
                border: `1px solid ${visitItemFilter ? 'var(--c-accent)' : 'var(--c-border)'}`,
                background: visitItemFilter ? 'var(--c-accent-light)' : '#fff',
                color: visitItemFilter ? 'var(--c-accent)' : 'var(--c-text-secondary)',
                fontSize: 12, fontWeight: 600, direction: 'rtl', outline: 'none', cursor: 'pointer', maxWidth: 180,
              }}>
              <option value="">كل الايتمات</option>
              {[...items].sort((a, b) => a.name.localeCompare(b.name)).map(it => (
                <option key={it.id} value={it.name}>{it.name}</option>
              ))}
            </select>
            <button onClick={() => setShowOnlyVisited(v => !v)} style={{ display: 'inline-flex', alignItems: 'center', gap: 4, whiteSpace: 'nowrap',
              padding: '4px 10px', borderRadius: 8, border: `1px solid ${showOnlyVisited ? 'var(--c-success)' : 'var(--c-border)'}`,
              background: showOnlyVisited ? 'var(--c-success-bg)' : '#fff', color: showOnlyVisited ? 'var(--c-success)' : 'var(--c-text-secondary)',
              cursor: 'pointer', fontSize: 12, fontWeight: 600, transition: 'all 0.15s',
            }}>
              {showOnlyVisited ? <><Icon name="checkCircle" size={13} /> المُزارون فقط</> : <><Icon name="person" size={13} /> جميع الأطباء</>}
            </button>
            {/* «فتح الكل» = عرض المُزارين فقط داخل المناطق التي فيها زيارات فعلاً —
                فتح 482 طبيباً في منطقة زُير منها 4 لا يفيد أحداً. */}
            <button onClick={() => {
              if (expandedAreas.size > 0) { setExpandedAreas(new Set()); return; }
              setShowOnlyVisited(true);
              setExpandedAreas(new Set(visitAreas.filter(a => a.visitedCount > 0).map(a => String(a.id))));
            }} style={{
              padding: '4px 10px', borderRadius: 8, border: '1px solid var(--c-border)',
              background: '#fff', color: 'var(--c-text-secondary)', cursor: 'pointer', fontSize: 12, fontWeight: 600,
            }}>
              {expandedAreas.size > 0 ? '▲ طي الكل' : '▼ فتح الكل'}
            </button>
            </>}
            {canSeeWishlist && wishedDoctors.size > 0 && (
              <button onClick={() => setShowWishPanel(v => !v)} style={{
                padding: '4px 10px', borderRadius: 8,
                border: `1px solid ${showWishPanel ? 'var(--c-accent)' : 'var(--c-border)'}`,
                background: showWishPanel ? 'var(--c-accent-light)' : 'var(--c-bg)',
                color: 'var(--c-accent)', cursor: 'pointer', fontSize: 12, fontWeight: 700,
              }}>
                ⭐ قائمة الطلبات ({wishedDoctors.size})
              </button>
            )}
          </div>

          {/* Wished doctors panel */}
          {canSeeWishlist && showWishPanel && wishedDoctors.size > 0 && (() => {
            const allDocsMap: Record<number, (typeof visitAreas)[0]['doctors'][0]> = {};
            visitAreas.flatMap(a => a.doctors).forEach(d => { allDocsMap[d.id] = d; });
            // Build wished list from wishedDoctors Set — include doctors even if they have no visits
            const wished = [...wishedDoctors].map(id => allDocsMap[id] ?? { id, name: wishedNames[id] ?? `دكتور #${id}`, specialty: undefined, area: undefined, targetItem: undefined });
            return (
              <div style={{
                background: 'var(--c-bg)',
                border: '1.5px solid var(--c-border)', borderRadius: 16,
                padding: '16px 18px', marginBottom: 18,
                boxShadow: '0 2px 12px rgba(99,102,241,0.07)',
              }}>
                {/* Header */}
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 14 }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                    <Icon name="navMasterSurvey" size={18} style={{ color: 'var(--c-accent)' }} />
                    <span style={{ fontSize: 15, fontWeight: 700, color: 'var(--c-accent)' }}>أطباء مطلوبون في البلان</span>
                    <span style={{
                      background: 'var(--c-accent)', color: '#fff', borderRadius: 99,
                      fontSize: 11, fontWeight: 700, padding: '1px 8px', minWidth: 22, textAlign: 'center',
                    }}>{wished.length}</span>
                  </div>
                  <button onClick={() => {
                    setWishedDoctors(new Set());
                    setWishedItems({});
                    setWishedNames({});
                    localStorage.removeItem(wishKey);
                    localStorage.removeItem(itemsKey);
                    localStorage.removeItem(namesKey);
                  }} style={{
                    background: 'none', border: '1px solid var(--c-border)', borderRadius: 7,
                    padding: '3px 10px', fontSize: 11, color: 'var(--c-text-secondary)', cursor: 'pointer', fontWeight: 600,
                  }}>مسح الكل</button>
                  <button
                    onClick={syncWishlistToBackend}
                    disabled={wishSyncing}
                    style={{
                      background: wishSyncMsg ? (wishSyncMsg.ok ? 'var(--c-success-bg)' : 'var(--c-danger-bg)') : 'var(--c-accent-light)',
                      border: `1px solid ${wishSyncMsg ? (wishSyncMsg.ok ? 'var(--c-success-border)' : 'var(--c-danger-border)') : 'var(--c-accent)'}`,
                      borderRadius: 7, padding: '3px 10px', fontSize: 11,
                      color: wishSyncMsg ? (wishSyncMsg.ok ? 'var(--c-success)' : 'var(--c-danger)') : 'var(--c-accent)',
                      cursor: wishSyncing ? 'default' : 'pointer', fontWeight: 600,
                    }}
                  >{wishSyncing ? <><Icon name="loading" size={12} className="icon-spin" /> جاري...</> : wishSyncMsg ? wishSyncMsg.text : <><Icon name="refresh" size={12} /> مزامنة</>}</button>
                </div>

                {/* Cards grid */}
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(190px, 1fr))', gap: 10 }}>
                  {wished.map((d, idx) => {
                    const currentItem = wishedItems[d.id] ?? d.targetItem?.name ?? '';
                    const showDrop = openItemDropdowns.has(d.id);
                    const filteredItems = currentItem.trim()
                      ? items.filter(it => it.name.toLowerCase().includes(currentItem.toLowerCase()))
                      : items;
                    // Extra info: prefer live data from map, fall back to stored wishedInfo
                    const info = wishedInfo[d.id] ?? {};
                    const specialty   = (d as any).specialty   ?? info.specialty;
                    const pharmacyName= (d as any).pharmacyName?? info.pharmacyName;
                    const areaName    = (d as any).area?.name  ?? info.areaName;
                    const addedBy     = info.addedBy;
                    const hasDetails  = !!(specialty || pharmacyName || areaName || addedBy);
                    const detailOpen  = openWishDetails.has(d.id);
                    return (
                      <div key={d.id} style={{
                        background: '#fff', borderRadius: 12, padding: '12px 12px 10px',
                        border: '1.5px solid var(--c-border)', direction: 'rtl',
                        boxShadow: '0 1px 4px rgba(0,0,0,0.04)',
                        position: 'relative',
                      }}>
                        {/* Remove button */}
                        <button onClick={() => toggleWish(d.id, d.name)} style={{
                          position: 'absolute', top: 8, left: 8,
                          background: 'none', border: 'none', cursor: 'pointer',
                          fontSize: 15, color: 'var(--c-text-muted)', lineHeight: 1, padding: 2,
                        }}>×</button>

                        {/* Number badge */}
                        <span style={{
                          position: 'absolute', top: 8, right: 10,
                          background: 'var(--c-accent-light)', color: 'var(--c-accent)',
                          borderRadius: 99, fontSize: 10, fontWeight: 700,
                          padding: '1px 6px',
                        }}>{idx + 1}</span>

                        <div style={{ marginTop: 14, marginBottom: 6 }}>
                          <div style={{ fontSize: 13, fontWeight: 700, color: 'var(--c-text-primary)' }}>{d.name}</div>
                        </div>

                        {/* Collapsible details */}
                        {hasDetails && (
                          <div style={{ marginBottom: 7 }}>
                            <button
                              onClick={() => setOpenWishDetails(prev => { const s = new Set(prev); s.has(d.id) ? s.delete(d.id) : s.add(d.id); return s; })}
                              style={{ display: 'flex', alignItems: 'center', gap: 4, background: 'none', border: 'none', cursor: 'pointer', padding: 0, color: 'var(--c-text-muted)' }}
                            >
                              <span style={{ fontSize: 10, display: 'inline-block', transition: 'transform 0.2s', transform: detailOpen ? 'rotate(180deg)' : 'rotate(0deg)' }}>▼</span>
                              <span style={{ fontSize: 10, fontWeight: 600 }}>{detailOpen ? 'إخفاء التفاصيل' : 'تفاصيل'}</span>
                            </button>
                            {detailOpen && (
                              <div style={{ marginTop: 5, display: 'flex', flexDirection: 'column', gap: 3 }}>
                                {specialty && (
                                  <div style={{ display: 'flex', alignItems: 'center', gap: 4, fontSize: 11 }}>
                                    <Icon name="doctor" size={12} style={{ color: 'var(--c-text-muted)', flexShrink: 0 }} />
                                    <span style={{ color: 'var(--c-text-secondary)', fontWeight: 600 }}>{specialty}</span>
                                  </div>
                                )}
                                {pharmacyName && (
                                  <div style={{ display: 'flex', alignItems: 'center', gap: 4, fontSize: 11 }}>
                                    <Icon name="navDoctors" size={12} style={{ color: 'var(--c-text-muted)', flexShrink: 0 }} />
                                    <span style={{ color: 'var(--c-text-secondary)', fontWeight: 600 }}>{pharmacyName}</span>
                                  </div>
                                )}
                                {areaName && (
                                  <div style={{ display: 'flex', alignItems: 'center', gap: 4, fontSize: 11 }}>
                                    <Icon name="location" size={12} style={{ color: 'var(--c-text-muted)', flexShrink: 0 }} />
                                    <span style={{ color: 'var(--c-text-secondary)', fontWeight: 600 }}>{areaName}</span>
                                  </div>
                                )}
                                {addedBy && (
                                  <div style={{ display: 'flex', alignItems: 'center', gap: 4, fontSize: 11 }}>
                                    <Icon name="person" size={12} style={{ color: 'var(--c-text-muted)', flexShrink: 0 }} />
                                    <span style={{ color: 'var(--c-text-secondary)', fontWeight: 600 }}>{addedBy}</span>
                                  </div>
                                )}
                              </div>
                            )}
                          </div>
                        )}

                        {/* Item dropdown */}
                        <div style={{ position: 'relative' }}>
                          <div style={{
                            display: 'flex', alignItems: 'center',
                            border: '1.5px solid var(--c-border)', borderRadius: 8,
                            background: 'var(--c-bg)', overflow: 'hidden',
                          }}>
                            <input
                              value={currentItem}
                              onChange={e => { setWishedItem(d.id, e.target.value); toggleItemDrop(d.id, true); }}
                              onFocus={() => toggleItemDrop(d.id, true)}
                              onBlur={() => setTimeout(() => toggleItemDrop(d.id, false), 160)}
                              placeholder="اختر الايتم..."
                              style={{
                                flex: 1, padding: '5px 8px', fontSize: 12, border: 'none',
                                background: 'transparent', color: 'var(--c-accent)', fontWeight: 600,
                                outline: 'none', direction: 'rtl', minWidth: 0,
                              }}
                            />
                            <button
                              onMouseDown={e => { e.preventDefault(); toggleItemDrop(d.id); }}
                              style={{
                                background: 'none', border: 'none', cursor: 'pointer',
                                padding: '0 8px', color: 'var(--c-accent)', fontSize: 12, flexShrink: 0,
                              }}>▾</button>
                          </div>
                          {showDrop && filteredItems.length > 0 && (
                            <div style={{
                              position: 'absolute', top: 'calc(100% + 3px)', right: 0, left: 0, zIndex: 200,
                              background: '#fff', border: '1px solid var(--c-border)', borderRadius: 9,
                              boxShadow: '0 4px 16px rgba(0,0,0,0.1)',
                              maxHeight: 160, overflowY: 'auto',
                            }}>
                              {filteredItems.map(it => (
                                <div key={it.id}
                                  onMouseDown={() => { setWishedItem(d.id, it.name); toggleItemDrop(d.id, false); }}
                                  style={{
                                    padding: '7px 12px', fontSize: 12, cursor: 'pointer',
                                    color: 'var(--c-accent)', fontWeight: 600,
                                    borderBottom: '1px solid var(--c-bg)',
                                    background: currentItem === it.name ? 'var(--c-accent-light)' : '#fff',
                                  }}
                                  onMouseEnter={e => (e.currentTarget.style.background = 'var(--c-bg)')}
                                  onMouseLeave={e => (e.currentTarget.style.background = currentItem === it.name ? 'var(--c-accent-light)' : '#fff')}
                                >{it.name}</div>
                              ))}
                            </div>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>

                <div style={{
                  marginTop: 12, fontSize: 12, color: 'var(--c-accent)',
                  padding: '7px 12px', background: 'var(--c-accent-light)', borderRadius: 9,
                  display: 'flex', alignItems: 'center', gap: 6,
                }}>
                  <Icon name="help" size={14} />
                  <span>هؤلاء الأطباء محفوظون لتذكير المدير بتضمينهم في البلان القادم</span>
                </div>
              </div>
            );
          })()}

          {/* ── Manager: wishlists of assigned reps (collapsible panel) ── */}
          {canSeeWishlist && !isTL && (
            <div style={{ marginBottom: 18, border: '2px solid var(--c-accent)', borderRadius: 14, overflow: 'hidden', direction: 'rtl' }}>
              {/* Panel header — always visible, click to open/close */}
              <div
                onClick={() => {
                  const opening = !teamWishPanelOpen;
                  setTeamWishPanelOpen(opening);
                  if (opening) loadTeamWishlists(); // always refresh on open
                }}
                style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '13px 16px', background: teamWishPanelOpen ? 'var(--c-accent-light)' : 'var(--c-bg)', cursor: 'pointer', userSelect: 'none' }}
              >
                <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                  <Icon name="person" size={17} style={{ color: 'var(--c-accent)' }} />
                  <span style={{ fontSize: 14, fontWeight: 700, color: 'var(--c-accent)' }}>قائمة طلبات المندوبين</span>
                  {teamWishLoaded && teamWishList.length > 0 && (
                    <span style={{ background: 'var(--c-accent)', color: '#fff', borderRadius: 99, fontSize: 11, fontWeight: 700, padding: '2px 9px' }}>
                      {teamWishList.length} مندوب
                    </span>
                  )}
                </div>
                <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                  {teamWishPanelOpen && (
                    <button
                      onClick={e => { e.stopPropagation(); loadTeamWishlists(); }}
                      disabled={teamWishLoading}
                      title="تحديث"
                      style={{ background: '#fff', border: '1px solid var(--c-accent)', borderRadius: 7, padding: '3px 9px', fontSize: 11, color: 'var(--c-accent)', cursor: teamWishLoading ? 'default' : 'pointer', fontWeight: 600 }}
                    >{teamWishLoading ? <Icon name="loading" size={11} className="icon-spin" /> : <><Icon name="refresh" size={11} /> تحديث</>}</button>
                  )}
                  <span style={{ fontSize: 13, color: 'var(--c-text-muted)', display: 'inline-block', transition: 'transform 0.2s', transform: teamWishPanelOpen ? 'rotate(180deg)' : 'rotate(0deg)' }}>▼</span>
                </div>
              </div>

              {/* Panel body */}
              {teamWishPanelOpen && (
                <div style={{ padding: '12px 14px', background: '#fff', display: 'flex', flexDirection: 'column', gap: 8 }}>
                  {teamWishLoading ? (
                    <div style={{ textAlign: 'center', padding: '20px 0', color: 'var(--c-text-muted)', fontSize: 13, display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 6 }}><Icon name="loading" size={13} className="icon-spin" /> جاري تحميل البيانات...</div>
                  ) : !teamWishLoaded ? null
                  : teamWishList.length === 0 ? (
                    <div style={{ textAlign: 'center', padding: '18px 0', color: 'var(--c-text-muted)', fontSize: 13 }}>لا يوجد مندوبون معيّنون</div>
                  ) : (
                    teamWishList.map(teamEntry => {
                      const repId = teamEntry.rep.id;
                      const rw = repWishlists[repId] ?? { rep: teamEntry.rep, wishlist: teamEntry.wishlist, loading: false, open: false, openDetails: new Set() };
                      const isOpen = rw?.open ?? false;
                      const wishCount = rw?.wishlist?.length ?? 0;
                      return (
                        <div key={repId} style={{ border: '1.5px solid var(--c-accent-light)', borderRadius: 10, overflow: 'hidden' }}>
                          {/* Rep row */}
                          <div
                            onClick={() => {
                              if (isOpen) {
                                setRepWishlists(prev => ({ ...prev, [repId]: { ...prev[repId], open: false } }));
                              } else {
                                // Always re-fetch fresh data from backend on open
                                loadRepWishlist(repId);
                              }
                            }}
                            style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '9px 13px', background: isOpen ? '#f0f4ff' : 'var(--c-bg)', cursor: 'pointer' }}
                          >
                            <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                              <Icon name="person" size={13} />
                              <span style={{ fontSize: 13, fontWeight: 600, color: 'var(--c-text-primary)' }}>{teamEntry.rep.name}</span>
                              <span style={{ background: wishCount > 0 ? 'var(--c-accent)' : 'var(--c-border)', color: wishCount > 0 ? '#fff' : 'var(--c-text-muted)', borderRadius: 99, fontSize: 11, fontWeight: 700, padding: '1px 8px', minWidth: 20, textAlign: 'center' }}>
                                {rw?.loading ? '...' : wishCount}
                              </span>
                            </div>
                            <span style={{ fontSize: 11, color: 'var(--c-text-muted)', display: 'inline-block', transition: 'transform 0.2s', transform: isOpen ? 'rotate(180deg)' : 'rotate(0deg)' }}>▼</span>
                          </div>
                          {/* Rep wishlist */}
                          {isOpen && (
                            <div style={{ padding: '10px 13px', background: '#fff', borderTop: '1px solid var(--c-accent-light)' }}>
                              {rw?.loading ? (
                                <div style={{ textAlign: 'center', padding: '12px 0', color: 'var(--c-text-muted)', fontSize: 12, display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 5 }}><Icon name="loading" size={12} className="icon-spin" /> جاري التحميل...</div>
                              ) : wishCount === 0 ? (
                                <div style={{ textAlign: 'center', padding: '10px 0', color: 'var(--c-text-muted)', fontSize: 12 }}>لا يوجد أطباء مطلوبون</div>
                              ) : (
                                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(170px, 1fr))', gap: 7 }}>
                                  {rw.wishlist.map((w, idx) => {
                                    const detailOpen = rw.openDetails.has(w.doctorId);
                                    const hasDetails = !!(w.specialty || w.pharmacyName || w.areaName);
                                    return (
                                      <div key={w.doctorId} style={{ background: 'var(--c-bg)', borderRadius: 9, padding: '9px 11px', border: '1px solid var(--c-border)', position: 'relative' }}>
                                        <span style={{ position: 'absolute', top: 6, right: 8, background: 'var(--c-accent-light)', color: 'var(--c-accent)', borderRadius: 99, fontSize: 9, fontWeight: 700, padding: '1px 5px' }}>{idx + 1}</span>
                                        <div style={{ marginTop: 13, marginBottom: 3, fontSize: 12, fontWeight: 700, color: 'var(--c-text-primary)' }}>{w.doctorName}</div>
                                        {w.itemName && <div style={{ fontSize: 10, color: 'var(--c-accent)', fontWeight: 600, marginBottom: 3, display: 'flex', alignItems: 'center', gap: 3 }}><Icon name="drug" size={10} /> {w.itemName}</div>}
                                        {hasDetails && (
                                          <div>
                                            <button
                                              onClick={e => { e.stopPropagation(); setRepWishlists(prev => {
                                                const cur = prev[repId];
                                                const s = new Set(cur.openDetails);
                                                s.has(w.doctorId) ? s.delete(w.doctorId) : s.add(w.doctorId);
                                                return { ...prev, [repId]: { ...cur, openDetails: s } };
                                              }); }}
                                              style={{ display: 'flex', alignItems: 'center', gap: 3, background: 'none', border: 'none', cursor: 'pointer', padding: 0, color: 'var(--c-text-muted)' }}
                                            >
                                              <span style={{ fontSize: 9, display: 'inline-block', transition: 'transform 0.2s', transform: detailOpen ? 'rotate(180deg)' : 'rotate(0deg)' }}>▼</span>
                                              <span style={{ fontSize: 10, fontWeight: 600 }}>{detailOpen ? 'إخفاء' : 'تفاصيل'}</span>
                                            </button>
                                            {detailOpen && (
                                              <div style={{ marginTop: 4, display: 'flex', flexDirection: 'column', gap: 2 }}>
                                                {w.specialty && <div style={{ fontSize: 10, color: 'var(--c-text-secondary)', display: 'flex', alignItems: 'center', gap: 3 }}><Icon name="doctor" size={10} /> {w.specialty}</div>}
                                                {w.pharmacyName && <div style={{ fontSize: 10, color: 'var(--c-text-secondary)', display: 'flex', alignItems: 'center', gap: 3 }}><Icon name="navDoctors" size={10} /> {w.pharmacyName}</div>}
                                                {w.areaName && <div style={{ fontSize: 10, color: 'var(--c-text-secondary)', display: 'flex', alignItems: 'center', gap: 3 }}><Icon name="location" size={10} /> {w.areaName}</div>}
                                              </div>
                                            )}
                                          </div>
                                        )}
                                      </div>
                                    );
                                  })}
                                </div>
                              )}
                            </div>
                          )}
                        </div>
                      );
                    })
                  )}
                </div>
              )}
            </div>
          )}
          {visitLoading && visitAreas.length === 0 && (
            <div style={{ textAlign: 'center', padding: 60, color: 'var(--c-text-muted)' }}>
              <div style={{ fontSize: 32, marginBottom: 12, display: 'flex', justifyContent: 'center' }}><Icon name="loading" size={32} className="icon-spin" /></div>
              جاري التحميل...
            </div>
          )}

          {!visitLoading && visitAreas.length === 0 && (
            <div style={{ textAlign: 'center', padding: 60, color: 'var(--c-text-muted)' }}>
              <div style={{ fontSize: 44, marginBottom: 12, display: 'flex', justifyContent: 'center' }}><Icon name="empty" size={44} /></div>
              لا توجد بيانات زيارات
            </div>
          )}

          <div style={{ opacity: visitLoading ? 0.45 : 1, transition: 'opacity 0.15s', pointerEvents: visitLoading ? 'none' : 'auto' }}>
          {visitAreasSorted.map(area => {
            const key     = String(area.id);
            const isOpen  = expandedAreas.has(key);
            const pct     = area.totalDoctors > 0 ? Math.round(area.visitedCount / area.totalDoctors * 100) : 0;
            const pctColor = pct >= 80 ? 'var(--c-success)' : pct >= 50 ? 'var(--c-accent)' : 'var(--c-warning)';
            const searchQ = visitSearch.trim().toLowerCase();

            const sorted = visitDoctorsByArea.get(key) ?? [];
            if (sorted.length === 0 && (searchQ || visitItemFilter)) return null;

            return (
              <div key={key} style={{
                background: '#fff', borderRadius: 14, border: '1px solid var(--c-border)',
                marginBottom: 12, overflow: 'hidden',
                boxShadow: '0 1px 6px rgba(0,0,0,0.04)',
                transition: 'box-shadow 0.15s',
              }}>
                {/* Area header */}
                <button onClick={() => toggleArea(key)} style={{
                  width: '100%', display: 'flex', alignItems: 'center', gap: 10,
                  padding: '9px 12px', background: 'none', border: 'none', cursor: 'pointer',
                  textAlign: 'right', direction: 'rtl',
                }}>
                  <div style={{ width: 30, height: 30, borderRadius: '50%', flexShrink: 0, background: 'var(--c-accent-light)', display: 'flex', alignItems: 'center', justifyContent: 'center' }}><Icon name="doctor" size={14} style={{ color: 'var(--c-accent)' }} /></div>
                  <div style={{ flex: 1, textAlign: 'right' }}>
                    <div style={{ fontSize: 13.5, fontWeight: 700, color: 'var(--c-text-primary)' }}>{area.name}</div>
                    <div style={{ display: 'flex', gap: 8, marginTop: 1, flexWrap: 'wrap', fontSize: 11, fontWeight: 600 }}>
                      <span style={{ color: 'var(--c-text-muted)' }}>{area.totalDoctors} طبيب</span>
                      <span style={{ color: 'var(--c-success)' }}>زُير {area.visitedCount}</span>
                      <span style={{ color: pctColor }}>{pct}%</span>
                    </div>
                  </div>
                  {area.id !== UNKNOWN_AREA_ID && <button onClick={e => { e.stopPropagation(); openAddDoctorToArea(key, area.name); }}
                    title="إضافة طبيب جديد لهذه المنطقة"
                    style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', width: 26, height: 26, padding: 0, borderRadius: 7, border: '1px solid var(--c-accent)', background: 'var(--c-accent-light)', color: 'var(--c-accent)', cursor: 'pointer', flexShrink: 0 }}>
                    <Icon name="add" size={13} />
                  </button>}
                  {canSeePharmNet && (() => {
                    const stats = visitAreaStatsMap.get(area.name);
                    if (!stats || stats.total === 0) return null;
                    const pctSales = Math.round(stats.withSales.length / stats.total * 100);
                    const bc = pctSales >= 80 ? 'var(--c-success)' : pctSales >= 50 ? 'var(--c-warning)' : 'var(--c-danger)';
                    return (
                      <button onClick={e => { e.stopPropagation(); setAreaStatsPopup({ areaName: area.name, ...stats }); }}
                        title="إحصائية الصيدليات"
                        style={{ display: 'flex', alignItems: 'center', gap: 3, fontSize: 11, color: bc, background: `color-mix(in srgb, ${bc} 8%, transparent)`, border: `1px solid color-mix(in srgb, ${bc} 31%, transparent)`, borderRadius: 6, padding: '2px 8px', cursor: 'pointer', fontWeight: 700, flexShrink: 0 }}>
                        {stats.withSales.length}/{stats.total} ص
                      </button>
                    );
                  })()}

                  <span style={{ fontSize: 18, color: 'var(--c-text-muted)', transition: 'transform 0.2s', transform: isOpen ? 'rotate(180deg)' : 'rotate(0deg)' }}>
                    ▾
                  </span>
                </button>

                {/* Doctors list */}
                {isOpen && (
                  <div style={{ borderTop: '1px solid var(--c-border-light)', padding: '4px 0 8px' }}>
                    {sorted.length === 0 && (
                      <div style={{ padding: '16px 20px', color: 'var(--c-text-muted)', fontSize: 13 }}>لا توجد نتائج</div>
                    )}
                    {sorted.map(doc => {
                      const lastVisit = doc.visits[0];
                      const isVisitOpen = expandedVisits.has(doc.id);
                      const isWished    = wishedDoctors.has(doc.id);
                      return (
                        <div key={doc.id} style={{ borderBottom: '1px solid var(--c-border-light)' }}>
                          {/* Main row — clicking anywhere in it toggles the visits list open/closed
                              (not only the dedicated "N زيارة ▾" button), matching how the rest of
                              the row already reads as one clickable unit. */}
                          <div
                            onClick={() => doc.visits.length > 0 && toggleVisitExpand(doc.id)}
                            style={{
                              display: 'flex', alignItems: 'center', gap: 8,
                              padding: '6px 12px', direction: 'rtl',
                              cursor: doc.visits.length > 0 ? 'pointer' : 'default',
                            }}
                          >
                            {/* Status dot */}
                            <span style={{
                              width: 7, height: 7, borderRadius: '50%', flexShrink: 0,
                              background: doc.isWriting ? 'var(--c-accent)' : doc.visited ? 'var(--c-text-muted)' : 'var(--c-border)',
                            }} />

                            {/* الاسم، وتحته سطر واحد: الاختصاص · الصيدلية · صاحب آخر زيارة (حين تُعرض زيارات أكثر من مندوب) */}
                            <div style={{ flex: 1, minWidth: 0 }}>
                              <div style={{ fontSize: 12.5, fontWeight: 600, lineHeight: 1.5, color: 'var(--c-text-primary)', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{doc.name}</div>
                              {(() => {
                                const sub = [doc.specialty, doc.pharmacyName, visitRepFilter === null ? lastVisit?.repName : null].filter(Boolean).join(' · ');
                                return sub && <div title={sub} style={{ fontSize: 10.5, lineHeight: 1.5, color: 'var(--c-text-muted)', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{sub}</div>;
                              })()}
                              {area.id === UNKNOWN_AREA_ID && <div style={{ fontSize: 10.5, color: 'var(--c-warning)' }}>المنطقة في الملف: {doc.rawArea || 'فارغة'}</div>}
                            </div>

                            {/* Visit count with expand toggle */}
                            {doc.visits.length > 0 ? (
                              <button onClick={e => { e.stopPropagation(); toggleVisitExpand(doc.id); }} title={doc.visits.some(v => v.geoCorrect === false) ? 'إحدى الزيارات مسجَّلة بعيداً عن موقع الطبيب' : undefined} style={{
                                display: 'flex', alignItems: 'center', gap: 4,
                                fontSize: 11, color: 'var(--c-accent)', fontWeight: 600, whiteSpace: 'nowrap',
                                background: isVisitOpen ? 'var(--c-accent-light)' : 'var(--c-accent-light)',
                                padding: '2px 8px', borderRadius: 10, flexShrink: 0,
                                border: doc.visits.some(v => v.geoCorrect === false) ? '1.5px solid var(--c-danger)' : 'none',
                                cursor: 'pointer', transition: 'background 0.12s',
                              }}>
                                {doc.visits.length} زيارة
                                <span style={{ fontSize: 10, transition: 'transform 0.2s', display: 'inline-block', transform: isVisitOpen ? 'rotate(180deg)' : 'rotate(0deg)' }}>▾</span>
                              </button>
                            ) : null}

                            {/* Last visit date */}
                            {!isTL && lastVisit && (
                              <span className="doc-row-date" style={{ fontSize: 11.5, color: 'var(--c-text-secondary)', flexShrink: 0 }}>{fmt(lastVisit.visitDate)}</span>
                            )}

                            {/* الأزرار آخر الصف (يساراً) بمقاس واحد فتصطفّ عمودياً بين الأطباء */}
                            {canSeePharmNet && doc.pharmacyName && (() => {
                              const { exact, similar } = findNetMatchesFast(doc.pharmacyName!, doc.area?.name);
                              if (!exact && similar.length === 0) return null;
                              const c = exact ? (exact.totalValue > 0 ? 'var(--c-success)' : 'var(--c-warning)') : 'var(--c-accent)';
                              return (
                                <button onClick={e => { e.stopPropagation(); setPharmComparePopup({ docName: doc.name, pharmName: doc.pharmacyName!, areaName: doc.area?.name ?? null, exact, similar }); }}
                                  title="مقارنة بيانات المبيع" style={{ background: `color-mix(in srgb, ${c} 10%, transparent)`, border: `1px solid ${c}`, borderRadius: 7, padding: 0, width: 24, height: 24, color: c, cursor: 'pointer', flexShrink: 0, display: 'inline-flex', alignItems: 'center', justifyContent: 'center' }}>
                                  <Icon name="navSalesData" size={12} />
                                </button>
                              );
                            })()}
                            {/* Wish button */}
                            {canSeeWishlist && doc.id > 0 && (
                              <button onClick={e => { e.stopPropagation(); toggleWish(doc.id, doc.name, { specialty: doc.specialty, pharmacyName: doc.pharmacyName, areaName: doc.area?.name }); }} title={isWished ? 'إزالة من القائمة' : 'أضف للبلان'} style={{
                                background: isWished ? 'var(--c-accent-light)' : 'transparent', border: `1px solid ${isWished ? 'var(--c-accent)' : 'var(--c-border)'}`,
                                borderRadius: 7, width: 24, height: 24, padding: 0, cursor: 'pointer',
                                color: isWished ? '#f59e0b' : 'var(--c-text-muted)',
                                display: 'flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0,
                                transition: 'all 0.15s',
                              }}><Star size={12} fill={isWished ? 'currentColor' : 'none'} /></button>
                            )}

                            {/* Edit button — مدراء فقط. تعديل من هنا يمس طبيب السيرفي الموحّد
                                (MasterSurveyDoctor) مباشرة عبر نفس آلية تبويب الأرشيف: يُطبَّق
                                فوراً على كل المستخدمين المرتبطين بهذا الطبيب + يُسجَّل بسجل
                                تعديلات السيرفي الذي يراه السوبر أدمن. */}
                            {!isFieldRep && doc.id > 0 && (
                              <button onClick={e => { e.stopPropagation(); openEditDoc({
                                surveyDoctorId: doc.id, name: doc.name,
                                specialty: doc.specialty ?? null, areaName: doc.area?.name ?? doc.rawArea ?? null,
                                pharmacyName: doc.pharmacyName ?? null, className: doc.className ?? null,
                              }); }} title="تعديل بيانات الطبيب" style={{
                                background: 'transparent', border: '1px solid var(--c-border)',
                                borderRadius: 7, width: 24, height: 24, padding: 0, cursor: 'pointer',
                                display: 'flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0,
                                color: 'var(--c-text-muted)', transition: 'all 0.15s',
                              }}><Icon name="edit" size={11} /></button>
                            )}
                          </div>

                          {/* Expanded visits */}
                          {isVisitOpen && doc.visits.length > 0 && (
                            <div className="m-xscroll" style={{ background: 'var(--c-bg)', borderTop: '1px solid var(--c-border-light)', padding: '8px 18px 8px 18px' }}>
                              <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 12, direction: 'rtl' }}>
                                <thead>
                                  <tr style={{ color: 'var(--c-text-muted)', fontWeight: 600 }}>
                                    <th style={{ textAlign: 'right', padding: '4px 8px', fontWeight: 600 }}>#</th>
                                    <th style={{ textAlign: 'right', padding: '4px 8px', fontWeight: 600 }}>التاريخ</th>
                                    <th style={{ textAlign: 'right', padding: '4px 8px', fontWeight: 600 }}>المندوب</th>
                                    <th style={{ textAlign: 'right', padding: '4px 8px', fontWeight: 600 }}>الايتم</th>
                                    <th style={{ textAlign: 'right', padding: '4px 8px', fontWeight: 600 }}>الفيدباك</th>
                                    <th style={{ textAlign: 'center', padding: '4px 8px', fontWeight: 600 }}>الموقع</th>
                                    <th style={{ textAlign: 'right', padding: '4px 8px', fontWeight: 600 }}>ملاحظات</th>
                                  </tr>
                                </thead>
                                <tbody>
                                  {doc.visits.map((v, idx) => {
                                    const vfb = FEEDBACK_LABEL[v.feedback] ?? FEEDBACK_LABEL.pending;
                                    return (
                                      <tr key={v.id} style={{ borderTop: '1px solid var(--c-border-light)' }}>
                                        <td style={{ padding: '5px 8px', color: 'var(--c-text-muted)' }}>{idx + 1}</td>
                                        <td style={{ padding: '5px 8px', color: 'var(--c-text-secondary)', whiteSpace: 'nowrap' }}>{fmt(v.visitDate)}</td>
                                        <td style={{ padding: '5px 8px', color: 'var(--c-text-secondary)', whiteSpace: 'nowrap' }}>{v.repName ?? '—'}</td>
                                        <td style={{ padding: '5px 8px', color: 'var(--c-text-secondary)' }}>
                                          {editingVisitItemId === v.id ? (
                                            <select
                                              autoFocus
                                              disabled={savingVisitItemId === v.id}
                                              defaultValue={v.item?.id ?? ''}
                                              onChange={e => saveVisitItem(v.id, e.target.value ? parseInt(e.target.value) : null)}
                                              onBlur={() => setEditingVisitItemId(null)}
                                              style={{ fontSize: 12, padding: '2px 4px', maxWidth: 160 }}
                                            >
                                              <option value="">— بلا ايتم —</option>
                                              {items.map(it => <option key={it.id} value={it.id}>{it.name}</option>)}
                                            </select>
                                          ) : (
                                            <span
                                              onClick={() => setEditingVisitItemId(v.id)}
                                              title="اضغط لتعديل الايتم"
                                              style={{ cursor: 'pointer', borderBottom: '1px dashed var(--c-border)' }}
                                            >
                                              {savingVisitItemId === v.id ? '...' : (v.item?.name ?? '—')}
                                            </span>
                                          )}
                                        </td>
                                        <td style={{ padding: '5px 8px' }}>
                                          <span style={{ padding: '2px 8px', borderRadius: 8, fontSize: 11, fontWeight: 700, background: vfb.bg, color: vfb.color }}>{vfb.label}</span>
                                          {v.feedbackSource === 'import_ai' && (
                                            <span title="اقتراح تلقائي بالذكاء الاصطناعي من نص الملاحظات — راجعه وعدّله عند الحاجة" style={{ marginRight: 4, fontSize: 11 }}>✨</span>
                                          )}
                                        </td>
                                        <td style={{ padding: '5px 8px', textAlign: 'center' }}>
                                          {v.geoCorrect === true ? (
                                            <span title="الزيارة قريبة من موقع الطبيب" style={{ display: 'inline-block', width: 9, height: 9, borderRadius: '50%', background: 'var(--c-success)' }} />
                                          ) : v.geoCorrect === false ? (
                                            <span title="الزيارة بعيدة عن موقع الطبيب — تحقّق منها" style={{ display: 'inline-block', width: 9, height: 9, borderRadius: '50%', background: 'var(--c-danger)' }} />
                                          ) : (
                                            <span style={{ color: 'var(--c-text-muted)' }}>—</span>
                                          )}
                                        </td>
                                        <td
                                          title={doc.pharmacyName ? 'حدِّد اسم الصيدلية الصحيح هنا لاستبدال الاسم الحالي به في كل مكان' : undefined}
                                          onMouseUp={() => {
                                            if (!doc.pharmacyName || renamingPharmNotesId === v.id) return;
                                            const sel = window.getSelection();
                                            const text = sel?.toString().trim();
                                            if (!text || text.length < 2) return;
                                            if (text.toLowerCase() === doc.pharmacyName.trim().toLowerCase()) return;
                                            sel?.removeAllRanges();
                                            renamePharmacyFromNotes(v.id, doc.pharmacyName, text);
                                          }}
                                          style={{
                                            padding: '5px 8px', color: 'var(--c-text-secondary)',
                                            whiteSpace: 'normal', wordBreak: 'break-word', minWidth: 220,
                                            cursor: doc.pharmacyName ? 'text' : 'default',
                                          }}
                                        >
                                          {renamingPharmNotesId === v.id ? '... جارٍ الاستبدال' : (v.notes ?? '—')}
                                        </td>
                                      </tr>
                                    );
                                  })}
                                </tbody>
                              </table>
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            );
          })}
          </div>{/* end opacity wrapper */}
          </>)}

          {/* ─── PHARMACIES ANALYSIS ────────────────────────── */}
          {visitAnalysisType === 'pharmacies' && (
            <div>
              {/* Month filter bar */}
              {(() => {
                const now = new Date();
                const MONTHS = ['يناير','فبراير','مارس','أبريل','مايو','يونيو','يوليو','أغسطس','سبتمبر','أكتوبر','نوفمبر','ديسمبر'];
                const options: { month: number; year: number; label: string }[] = [];
                for (let i = 0; i < 4; i++) {
                  const d = new Date(now.getFullYear(), now.getMonth() - i, 1);
                  options.push({ month: d.getMonth() + 1, year: d.getFullYear(), label: `${MONTHS[d.getMonth()]} ${String(d.getFullYear()).slice(2)}` });
                }
                const currentLabel = pharmVisitMonthFilter
                  ? (options.find(o => o.month === pharmVisitMonthFilter.month && o.year === pharmVisitMonthFilter.year)?.label
                      ?? `${MONTHS[pharmVisitMonthFilter.month - 1]} ${String(pharmVisitMonthFilter.year).slice(2)}`)
                  : 'الكل';
                if (isTL) return <MonthBar options={options} value={pharmVisitMonthFilter} onChange={setPharmVisitMonthFilter} />;
                return (
                  !showPharmMonthPicker ? (
                    <div style={{ display: 'flex', alignItems: 'center', gap: 5, marginBottom: 14, direction: 'rtl' }}>
                      <span style={{ fontSize: 11, fontWeight: 600, color: 'var(--c-text-muted)', flexShrink: 0, display: 'inline-flex' }}><Icon name="calendar" size={12} /></span>
                      <button style={{
                        fontSize: 11, fontWeight: 700, padding: '3px 9px', borderRadius: 14, flexShrink: 0,
                        border: '1px solid var(--c-accent)', background: 'var(--c-accent-light)', color: 'var(--c-accent)',
                        cursor: 'default', whiteSpace: 'nowrap',
                      }}>{currentLabel}</button>
                      <button
                        onClick={() => setShowPharmMonthPicker(true)}
                        style={{
                          fontSize: 13, padding: '2px 8px', borderRadius: 14, flexShrink: 0,
                          border: '1px solid var(--c-border)', background: 'transparent', color: 'var(--c-text-muted)',
                          cursor: 'pointer', lineHeight: 1,
                        }}>‹</button>
                    </div>
                  ) : (
                    <div style={{ display: 'flex', alignItems: 'center', gap: 5, marginBottom: 14, direction: 'rtl', overflowX: 'auto', flexWrap: 'nowrap', paddingBottom: 2, WebkitOverflowScrolling: 'touch' as any }}>
                      <span style={{ fontSize: 11, fontWeight: 600, color: 'var(--c-text-muted)', flexShrink: 0, display: 'inline-flex' }}><Icon name="calendar" size={12} /></span>
                      <button onClick={() => { setPharmVisitMonthFilter(null); setShowPharmMonthPicker(false); }} style={{
                        fontSize: 11, fontWeight: 700, padding: '3px 9px', borderRadius: 14, flexShrink: 0,
                        border: `1px solid ${pharmVisitMonthFilter === null ? 'var(--c-accent)' : 'var(--c-border)'}`,
                        background: pharmVisitMonthFilter === null ? 'var(--c-accent-light)' : 'transparent',
                        color: pharmVisitMonthFilter === null ? 'var(--c-accent)' : 'var(--c-text-muted)', cursor: 'pointer', whiteSpace: 'nowrap',
                      }}>الكل</button>
                      {options.map(o => {
                        const active = pharmVisitMonthFilter?.month === o.month && pharmVisitMonthFilter?.year === o.year;
                        return (
                          <button key={`${o.month}-${o.year}`}
                            onClick={() => setPharmVisitMonthFilter({ month: o.month, year: o.year })}
                            style={{
                              fontSize: 11, fontWeight: active ? 700 : 400, padding: '3px 9px', borderRadius: 14, flexShrink: 0,
                              border: `1px solid ${active ? 'var(--c-accent)' : 'var(--c-border)'}`,
                              background: active ? 'var(--c-accent-light)' : 'transparent',
                              color: active ? 'var(--c-accent)' : 'var(--c-text-muted)', cursor: 'pointer', whiteSpace: 'nowrap',
                            }}>{o.label}</button>
                        );
                      })}
                    </div>
                  )
                );
              })()}

              {/* Summary strip */}
              {!pharmVisitLoading && <OtherProvinceNote rows={otherProvPharmVisits} />}
              {!pharmVisitLoading && pharmVisitAreas.length > 0 && (() => {
                const totalPharma = pharmVisitAreas.reduce((s, a) => s + a.totalPharmacies, 0);
                const totalVisits = pharmVisitAreas.reduce((s, a) => s + a.totalVisits, 0);
                return (
                  <div style={{ display: 'flex', gap: 6, marginBottom: 12 }}>
                    {[
                      { label: 'الصيدليات', value: totalPharma, icon: 'pharmacy' as const, accent: 'var(--c-accent)' },
                      { label: 'الزيارات',  value: totalVisits, icon: 'location' as const, accent: 'var(--c-accent)' },
                      { label: 'المناطق',       value: pharmVisitAreas.length, icon: 'navOrgStructure' as const, accent: 'var(--c-accent)' },
                    ].map(s => (
                      <div key={s.label} style={{
                        flex: '1 1 0', minWidth: 0, background: '#fff', borderRadius: 10,
                        padding: '7px 4px', border: `1px solid var(--c-border)`,
                        textAlign: 'center', boxShadow: '0 1px 4px rgba(0,0,0,0.04)',
                      }}>
                        <div style={{ fontSize: 17, fontWeight: 700, color: s.accent, lineHeight: 1.2 }}>{s.value}</div>
                        <div style={{ fontSize: 11, color: 'var(--c-text-muted)', marginTop: 1, display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 3 }}><Icon name={s.icon} size={11} /> {s.label}</div>
                      </div>
                    ))}
                  </div>
                );
              })()}

              {/* Search + expand/collapse */}
              <div style={{ display: 'flex', gap: 6, marginBottom: 14, alignItems: 'center', flexWrap: 'wrap' }}>
                <SmartSearch
                  value={pharmSearch}
                  onChange={v => { setPharmSearch(v); sendSearchPingDebounced('doctors', 'doctors-pharm'); }}
                  placeholder="بحث..."
                  suggestions={pharmVisitAreas.flatMap(a => a.pharmacies.map((p: any) => p.name))}
                  style={isTL ? { flex: '1 1 180px', minWidth: 0 } : { maxWidth: 260, minWidth: 180 }}
                />
                {!isTL && <button onClick={() => setPharmExpandedAreas(
                  pharmExpandedAreas.size > 0 ? new Set() : new Set(pharmVisitAreas.map((a, i) => a.id != null ? String(a.id) : `name-${i}-${a.name}`))
                )} style={{
                  padding: '4px 10px', borderRadius: 8, border: '1px solid var(--c-border)',
                  background: '#fff', color: 'var(--c-text-secondary)', cursor: 'pointer', fontSize: 12, fontWeight: 600,
                }}>
                  {pharmExpandedAreas.size > 0 ? '▲ طي الكل' : '▼ فتح الكل'}
                </button>}
              </div>

              {/* Loading — first load only */}
              {pharmVisitLoading && pharmVisitAreas.length === 0 && (
                <div style={{ textAlign: 'center', padding: 60, color: 'var(--c-text-muted)' }}>
                  <div style={{ fontSize: 32, marginBottom: 12, display: 'flex', justifyContent: 'center' }}><Icon name="loading" size={32} className="icon-spin" /></div>
                  جاري التحميل...
                </div>
              )}

              {/* Empty */}
              {!pharmVisitLoading && pharmVisitAreas.length === 0 && (
                <div style={{ textAlign: 'center', padding: 60, color: 'var(--c-text-muted)' }}>
                  <div style={{ fontSize: 44, marginBottom: 12, display: 'flex', justifyContent: 'center' }}><Icon name="pharmacy" size={44} /></div>
                  لا توجد بيانات زيارات صيدليات
                </div>
              )}

              {/* Area groups — keep visible during refresh with opacity */}
              <div style={{ opacity: pharmVisitLoading ? 0.45 : 1, transition: 'opacity 0.15s', pointerEvents: pharmVisitLoading ? 'none' : 'auto' }}>
              {pharmVisitAreas.map((area, aIdx) => {
                const key    = area.id != null ? String(area.id) : `name-${aIdx}-${area.name}`;
                const isOpen = pharmExpandedAreas.has(key);
                const searchQ = pharmSearch.trim().toLowerCase();
                const filteredPharmas = area.pharmacies.filter(p =>
                  !searchQ || p.name.toLowerCase().includes(searchQ)
                );
                if (filteredPharmas.length === 0 && searchQ) return null;
                return (
                  <div key={key} style={{
                    background: '#fff', borderRadius: 14, border: '1px solid var(--c-border)',
                    marginBottom: 12, overflow: 'hidden', boxShadow: '0 1px 6px rgba(0,0,0,0.04)',
                  }}>
                    {/* Area header */}
                    <button onClick={() => setPharmExpandedAreas(prev => {
                      const next = new Set(prev);
                      next.has(key) ? next.delete(key) : next.add(key);
                      return next;
                    })} style={{
                      width: '100%', display: 'flex', alignItems: 'center', gap: 10,
                      padding: '9px 12px', background: 'none', border: 'none', cursor: 'pointer',
                      textAlign: 'right', direction: 'rtl',
                    }}>
                      <div style={{ width: 30, height: 30, borderRadius: '50%', flexShrink: 0, background: 'var(--c-accent-light)', display: 'flex', alignItems: 'center', justifyContent: 'center' }}><Icon name="pharmacy" size={14} style={{ color: 'var(--c-accent)' }} /></div>
                      <div style={{ flex: 1, textAlign: 'right' }}>
                        <div style={{ fontSize: 13.5, fontWeight: 700, color: 'var(--c-text-primary)' }}>{area.name}</div>
                        <div style={{ display: 'flex', gap: 8, marginTop: 1, flexWrap: 'wrap', fontSize: 11, fontWeight: 600 }}>
                          <span style={{ color: 'var(--c-text-muted)' }}>{area.totalPharmacies} صيدلية</span>
                          <span style={{ color: 'var(--c-success)' }}>{area.totalVisits} زيارة</span>
                        </div>
                      </div>
                      <span style={{ fontSize: 18, color: 'var(--c-text-muted)', transition: 'transform 0.2s', transform: isOpen ? 'rotate(180deg)' : 'rotate(0deg)' }}>▾</span>
                    </button>

                    {/* Pharmacies list */}
                    {isOpen && (
                      <div style={{ borderTop: '1px solid var(--c-border-light)', padding: '4px 0 8px' }}>
                        {filteredPharmas.map(pharm => {
                          const pharmKey = `${key}-${pharm.name}-${pharm.rawArea ?? ''}`;
                          const isExpanded = expandedPharma.has(pharmKey);
                          return (
                            <div key={pharmKey} style={{ borderBottom: '1px solid var(--c-border-light)' }}>
                              <div style={{
                                display: 'flex', alignItems: 'center', gap: 8,
                                padding: '7px 12px', direction: 'rtl',
                              }}>
                                <span style={{ width: 8, height: 8, borderRadius: '50%', flexShrink: 0, background: 'var(--c-accent)' }} />
                                <div style={{ flex: 1, minWidth: 0, fontSize: 12.5, fontWeight: 600, color: 'var(--c-text-primary)' }}>
                                  {pharm.name}
                                  {area.id === UNKNOWN_AREA_ID && <div style={{ fontSize: 11, fontWeight: 400, color: 'var(--c-warning)', marginTop: 1 }}>المنطقة في الملف: {pharm.rawArea || 'فارغة'}</div>}
                                </div>
                                {pharm.visits.length > 0 ? (
                                  <button onClick={() => setExpandedPharma(prev => {
                                    const next = new Set(prev);
                                    next.has(pharmKey) ? next.delete(pharmKey) : next.add(pharmKey);
                                    return next;
                                  })} style={{
                                    fontSize: 12, color: 'var(--c-accent)', fontWeight: 600,
                                    background: isExpanded ? 'var(--c-accent-light)' : 'var(--c-accent-light)',
                                    padding: '3px 8px', borderRadius: 10, flexShrink: 0,
                                    border: 'none', cursor: 'pointer',
                                  }}>
                                    {pharm.visits.length} زيارة
                                    <span style={{ fontSize: 10, marginRight: 3, display: 'inline-block', transform: isExpanded ? 'rotate(180deg)' : 'rotate(0deg)' }}>▾</span>
                                  </button>
                                ) : (
                                  <span style={{ fontSize: 12, color: 'var(--c-text-muted)', minWidth: 58 }}>—</span>
                                )}
                                {!isTL && <span style={{ fontSize: 11.5, color: 'var(--c-text-secondary)', minWidth: 72, textAlign: 'center' }}>
                                  {pharm.visits[0] ? fmt(pharm.visits[0].visitDate) : '—'}
                                </span>}
                              </div>
                              {isExpanded && pharm.visits.length > 0 && (
                                <div className="m-xscroll" style={{ background: 'var(--c-bg)', borderTop: '1px solid var(--c-border-light)', padding: '8px 18px' }}>
                                  <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 12, direction: 'rtl' }}>
                                    <thead>
                                      <tr style={{ color: 'var(--c-text-muted)', fontWeight: 600 }}>
                                        <th style={{ textAlign: 'right', padding: '4px 8px' }}>#</th>
                                        <th style={{ textAlign: 'right', padding: '4px 8px' }}>التاريخ</th>
                                        <th style={{ textAlign: 'right', padding: '4px 8px' }}>الايتمات</th>
                                        <th style={{ textAlign: 'right', padding: '4px 8px' }}>ملاحظات</th>
                                      </tr>
                                    </thead>
                                    <tbody>
                                      {pharm.visits.map((v, idx) => (
                                        <tr key={v.id} style={{ borderTop: '1px solid var(--c-border-light)' }}>
                                          <td style={{ padding: '5px 8px', color: 'var(--c-text-muted)' }}>{idx + 1}</td>
                                          <td style={{ padding: '5px 8px', color: 'var(--c-text-secondary)', whiteSpace: 'nowrap' }}>{fmt(v.visitDate)}</td>
                                          <td style={{ padding: '5px 8px' }}>
                                            {v.items.length > 0
                                              ? v.items.map(it => (
                                                  <span key={it.id} style={{ fontSize: 11, background: 'var(--c-purple-bg)', color: 'var(--c-purple)', borderRadius: 8, padding: '2px 7px', marginLeft: 4, fontWeight: 600, display: 'inline-flex', alignItems: 'center', gap: 3 }}><Icon name="drug" size={10} /> {it.name}</span>
                                                ))
                                              : <span style={{ color: 'var(--c-text-muted)' }}>—</span>
                                            }
                                          </td>
                                          <td style={{ padding: '5px 8px', color: 'var(--c-text-secondary)' }}>{v.notes ?? '—'}</td>
                                        </tr>
                                      ))}
                                    </tbody>
                                  </table>
                                </div>
                              )}
                            </div>
                          );
                        })}
                      </div>
                    )}
                  </div>
                );
              })}
              </div>{/* end opacity wrapper */}
            </div>
          )}
        </div>
      )}

      {/* ── PHARMACIES TAB ───────────────────────────────── */}
      {activeTab === 'pharmacies' && showPharmacies && (
        <div>
          {/* Action buttons */}
          <div style={{ display: 'flex', gap: 8, marginBottom: 16, flexWrap: 'wrap' }}>
            <button onClick={openAddPharm} style={{ ...btnStyle('var(--c-success)'), display: 'inline-flex', alignItems: 'center', gap: 6 }}><Icon name="add" size={14} /> إضافة صيدلية</button>
            <button onClick={() => { setShowPharmImport(v => !v); setPharmImportResult(null); }} style={{ ...btnStyle('var(--c-accent)'), display: 'inline-flex', alignItems: 'center', gap: 6 }}><Icon name="file" size={14} /> استيراد Excel</button>
          </div>

          {/* Import panel */}
          {showPharmImport && (
            <div style={{ background: 'var(--c-success-bg)', border: '1px solid var(--c-success-border)', borderRadius: 12, padding: 18, marginBottom: 18 }}>
              <h3 style={{ margin: '0 0 8px', fontSize: 14, color: 'var(--c-success)', display: 'flex', alignItems: 'center', gap: 6 }}><Icon name="file" size={14} /> استيراد قائمة الصيدليات من Excel</h3>
              <p style={{ margin: '0 0 12px', fontSize: 12, color: 'var(--c-success)', lineHeight: 1.7 }}>
                الأعمدة المدعومة: <strong>الاسم *</strong> · المالك · الهاتف · العنوان · المنطقة · ملاحظات
              </p>
              <div style={{ display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap' }}>
                <input ref={pharmFileRef} type="file" accept=".xlsx,.xls,.csv" disabled={pharmImporting}
                  onChange={e => { const f = e.target.files?.[0]; if (f) importPharmExcel(f); }}
                  style={{ fontSize: 13 }} />
                {pharmImporting && <span style={{ fontSize: 13, color: 'var(--c-success)', display: 'inline-flex', alignItems: 'center', gap: 5 }}><Icon name="loading" size={13} className="icon-spin" /> جاري الاستيراد...</span>}
              </div>
              {pharmImportResult && (
                <div style={{ marginTop: 12, fontSize: 13 }}>
                  <div style={{ color: 'var(--c-success)', fontWeight: 700, display: 'flex', alignItems: 'center', gap: 5 }}>
                    <Icon name="checkCircle" size={13} /> تم استيراد {pharmImportResult.imported} صيدلية
                    {pharmImportResult.skipped > 0 && <span style={{ color: 'var(--c-warning)', marginRight: 8 }}>· تم تخطي {pharmImportResult.skipped} موجود مسبقاً</span>}
                  </div>
                  {pharmImportResult.detectedCols && (
                    <div style={{ marginTop: 6, color: 'var(--c-text-secondary)' }}>
                      الأعمدة المكتشفة: {Object.entries(pharmImportResult.detectedCols).map(([k, v]) => `${k} → "${v}"`).join(' · ')}
                    </div>
                  )}
                  {pharmImportResult.errors.length > 0 && (
                    <div style={{ marginTop: 6, color: 'var(--c-danger)' }}>
                      أخطاء: {pharmImportResult.errors.map(e => e.name).join('، ')}
                    </div>
                  )}
                </div>
              )}
            </div>
          )}

          {/* Search + area filter */}
          <div style={{ display: 'flex', gap: 10, marginBottom: 16, alignItems: 'center', flexWrap: 'wrap' }}>
            <SmartSearch
              value={surveyPharmSearch}
              onChange={setSurveyPharmSearch}
              placeholder="بحث..."
              suggestions={surveyPharmacies.flatMap(p => [p.name, p.ownerName ?? '', p.areaName ?? '']).filter(Boolean)}
              style={{ maxWidth: 280, minWidth: 180 }}
            />
            {(() => {
              const areas = [...new Set(surveyPharmacies.map(p => p.areaName ?? '').filter(Boolean))].sort();
              return (
                <div style={{ display: 'flex', gap: 5, flexWrap: 'wrap', alignItems: 'center' }}>
                  <button onClick={() => setSurveyPharmArea('all')} style={{
                    fontSize: 12, fontWeight: 700, padding: '4px 12px', borderRadius: 20, cursor: 'pointer',
                    border: `1.5px solid ${surveyPharmArea === 'all' ? 'var(--c-accent)' : 'var(--c-border)'}`,
                    background: surveyPharmArea === 'all' ? 'var(--c-accent-light)' : 'var(--c-bg)',
                    color: surveyPharmArea === 'all' ? 'var(--c-accent)' : 'var(--c-text-secondary)',
                  }}>الكل</button>
                  {areas.map(a => (
                    <button key={a} onClick={() => setSurveyPharmArea(prev => prev === a ? 'all' : a)} style={{
                      fontSize: 12, fontWeight: 600, padding: '4px 12px', borderRadius: 20, cursor: 'pointer',
                      border: `1.5px solid ${surveyPharmArea === a ? 'var(--c-accent)' : 'var(--c-border)'}`,
                      background: surveyPharmArea === a ? 'var(--c-accent-light)' : 'var(--c-bg)',
                      color: surveyPharmArea === a ? 'var(--c-accent)' : 'var(--c-text-secondary)',
                    }}>{a}</button>
                  ))}
                </div>
              );
            })()}
          </div>

          {/* Loading */}
          {surveyPharmLoading && (
            <div style={{ textAlign: 'center', padding: 60, color: 'var(--c-text-muted)' }}>
              <div style={{ fontSize: 32, marginBottom: 12, display: 'flex', justifyContent: 'center' }}><Icon name="loading" size={32} className="icon-spin" /></div>
              جاري التحميل...
            </div>
          )}

          {/* Cards grid */}
          {!surveyPharmLoading && (() => {
            const q = surveyPharmSearch.trim().toLowerCase();
            const filtered = surveyPharmacies.filter(p => {
              if (surveyPharmArea !== 'all' && p.areaName !== surveyPharmArea) return false;
              if (q && !p.name.toLowerCase().includes(q) && !(p.ownerName ?? '').toLowerCase().includes(q)) return false;
              return true;
            });
            if (filtered.length === 0) return (
              <div style={{ textAlign: 'center', padding: 60, color: 'var(--c-text-muted)' }}>
                <div style={{ fontSize: 44, marginBottom: 12, display: 'flex', justifyContent: 'center' }}><Icon name="pharmacy" size={44} /></div>
                {surveyPharmacies.length === 0 ? 'لا توجد صيدليات — أضف أو استورد من Excel' : 'لا توجد نتائج للبحث'}
              </div>
            );
            return (
              <>
                <div style={{ fontSize: 13, color: 'var(--c-text-secondary)', marginBottom: 12 }}>
                  {filtered.length} صيدلية{surveyPharmArea !== 'all' && ` في ${surveyPharmArea}`}
                </div>
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(240px, 1fr))', gap: 12 }}>
                  {filtered.map(p => (
                    <div key={p.id} style={{
                      background: '#fff', borderRadius: 14, padding: '14px 16px',
                      border: '1.5px solid var(--c-border)', boxShadow: '0 1px 6px rgba(0,0,0,0.04)',
                      direction: 'rtl', position: 'relative',
                    }}>
                      {/* Edit / Delete buttons */}
                      <div style={{ position: 'absolute', top: 8, left: 8, display: 'flex', gap: 4 }}>
                        <button onClick={() => openEditPharm(p)} title="تعديل"
                          style={{ background: 'var(--c-bg)', border: '1px solid var(--c-border)', borderRadius: 7, padding: '3px 7px', fontSize: 12, cursor: 'pointer', color: 'var(--c-text-secondary)', display: 'inline-flex', alignItems: 'center' }}><Icon name="edit" size={11} /></button>
                        <button onClick={() => deletePharm(p.id)} title="حذف"
                          style={{ background: 'var(--c-danger-bg)', border: '1px solid var(--c-danger-border)', borderRadius: 7, padding: '3px 7px', fontSize: 12, cursor: 'pointer', color: 'var(--c-danger)', display: 'inline-flex', alignItems: 'center' }}><Icon name="delete" size={11} /></button>
                      </div>
                      <div style={{ fontSize: 15, fontWeight: 700, color: 'var(--c-text-primary)', marginBottom: 8, paddingLeft: 56, display: 'flex', alignItems: 'center', gap: 6 }}><Icon name="pharmacy" size={14} /> {p.name}</div>
                      <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
                        {p.ownerName && (
                          <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 13, color: 'var(--c-text-secondary)' }}>
                            <Icon name="person" size={12} style={{ color: 'var(--c-text-muted)' }} /><span>{p.ownerName}</span>
                          </div>
                        )}
                        {p.phone && (
                          <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 13, color: 'var(--c-text-secondary)' }}>
                            <Icon name="call" size={12} style={{ color: 'var(--c-text-muted)' }} /><span dir="ltr">{p.phone}</span>
                          </div>
                        )}
                        {p.address && (
                          <div style={{ display: 'flex', alignItems: 'flex-start', gap: 6, fontSize: 13, color: 'var(--c-text-secondary)' }}>
                            <Icon name="location" size={12} style={{ color: 'var(--c-text-muted)', marginTop: 1 }} /><span>{p.address}</span>
                          </div>
                        )}
                        {p.areaName && (
                          <div style={{ marginTop: 4 }}>
                            <span style={{ fontSize: 11, fontWeight: 600, background: 'var(--c-accent-light)', color: 'var(--c-accent)', borderRadius: 20, padding: '2px 10px' }}>
                              {p.areaName}
                            </span>
                          </div>
                        )}
                      </div>
                    </div>
                  ))}
                </div>
              </>
            );
          })()}
        </div>
      )}

      {/* ── MY VISITS TAB (زياراتي - for commercial rep) ─── */}
      {activeTab === 'myvisits' && showMyVisits && (
        <div style={{ background: '#fff', borderRadius: 14, padding: 24, boxShadow: '0 1px 8px rgba(0,0,0,0.06)' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 20 }}>
            <Icon name="edit" size={22} style={{ color: 'var(--c-text-primary)' }} />
            <div>
              <div style={{ fontWeight: 700, fontSize: 16, color: 'var(--c-text-primary)' }}>زياراتي الميدانية</div>
              <div style={{ fontSize: 13, color: 'var(--c-text-secondary)', marginTop: 2 }}>سجل زياراتك للأطباء والصيدليات</div>
            </div>
          </div>
          <div style={{ textAlign: 'center', color: 'var(--c-text-muted)', padding: '40px 0', fontSize: 14 }}>
            <div style={{ fontSize: 40, marginBottom: 12, display: 'flex', justifyContent: 'center' }}><Icon name="rocket" size={40} /></div>
            قريباً — سيتم إضافة سجل الزيارات الميدانية
          </div>
        </div>
      )}

      {/* ── ARCHIVE TAB (أرشيف السيرفي) ────────────────── */}
      {activeTab === 'archive' && showArchiveTab && (() => {
        const normQ = (s: string) => s.trim().toLowerCase().replace(/[أإآ]/g, 'ا').replace(/ة/g, 'ه').replace(/ى/g, 'ي');
        const q = normQ(archiveSearch);
        const filteredAreas = archiveAreas
          .map(area => ({
            ...area,
            doctors: area.doctors.filter(d => {
              const matchArea = archiveAreaFilter === 'all' || normQ(area.name) === normQ(archiveAreaFilter);
              if (!matchArea) return false;
              if (!q) return true;
              return normQ(d.name).includes(q) || normQ(d.specialty ?? '').includes(q) || normQ(d.pharmacyName ?? '').includes(q) || normQ(d.areaName ?? '').includes(q);
            }),
          }))
          .filter(area => (archiveAreaFilter === 'all' || normQ(area.name) === normQ(archiveAreaFilter)) && area.doctors.length > 0);

        // Auto-expand areas that have matching doctors when searching
        const autoExpandedAreas: Set<string> = q
          ? new Set(filteredAreas.map(a => a.name))
          : archiveExpandedAreas;
        const effectiveExpanded = q ? autoExpandedAreas : archiveExpandedAreas;

        const uniqueAreas = [...new Set(archiveAreas.map(a => a.name))];

        return (
          <div>
            {/* Rep selector (managers only) */}
            {!isFieldRep && managerRepsAll.length > 0 && (
              <div style={{ marginBottom: 14, direction: 'rtl' }}>
                <div style={{ fontSize: 11, fontWeight: 600, color: 'var(--c-text-muted)', marginBottom: 6, display: 'flex', alignItems: 'center', gap: 8 }}><span style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}><Icon name="person" size={11} /> المندوب</span>
                  {!isProvinceLeader && <ProvinceScopeSwitch compact reps={managerRepsAll} value={onlyProvince} onChange={v => { setOnlyProvince(v); setVisitRepFilter(null); setArchiveRepFilter(null); setArchiveAreaFilter('all'); }} />}
                </div>
                <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                  {!onlyProvince && <button
                    onClick={() => { setArchiveRepFilter(null); setArchiveAreaFilter('all'); }}
                    style={{
                      padding: '3px 10px', borderRadius: 20, fontSize: 11.5, fontWeight: 600, cursor: 'pointer',
                      border: `1.5px solid ${archiveRepFilter === null ? 'var(--c-accent)' : 'var(--c-border)'}`,
                      background: archiveRepFilter === null ? 'var(--c-accent-light)' : 'var(--c-bg)',
                      color: archiveRepFilter === null ? 'var(--c-accent)' : 'var(--c-text-secondary)',
                    }}>الكل</button>}
                  {managerReps.map(rep => (
                    <button
                      key={rep.userId}
                      onClick={() => { setArchiveRepFilter(rep.userId); setArchiveAreaFilter('all'); }}
                      style={{
                        padding: '3px 10px', borderRadius: 20, fontSize: 11.5, fontWeight: 600, cursor: 'pointer',
                        border: `1.5px solid ${archiveRepFilter === rep.userId ? 'var(--c-accent)' : 'var(--c-border)'}`,
                        background: archiveRepFilter === rep.userId ? 'var(--c-accent-light)' : 'var(--c-bg)',
                        color: archiveRepFilter === rep.userId ? 'var(--c-accent)' : 'var(--c-text-secondary)',
                      }}>
                        {rep.name}
                        {showProvinceTag && !!rep.provinces?.length && (
                          <span style={{ marginInlineStart: 6, fontSize: 10.5, fontWeight: 700, opacity: .65 }}>{rep.provinces.map(p => p.name).join('، ')}</span>
                        )}
                      </button>
                  ))}
                </div>
              </div>
            )}
            {/* Stats row */}
            {(() => {
              const allDocsFlat = archiveAreas.flatMap(a => a.doctors);
              const allUniqueItems = [...new Set(allDocsFlat.filter(d => d.isWriting).flatMap(d => d.writingItems))];
              const stats = [
                { icon: 'person' as const,      val: archiveTotal,          key: null,       label: 'إجمالي' },
                { icon: 'checkCircle' as const, val: archiveTotalVisited,   key: 'visited',  label: 'زيارة' },
                { icon: 'edit' as const,        val: archiveTotalWriting,   key: 'writing',  label: 'كتابة' },
                { icon: 'drug' as const,        val: allUniqueItems.length, key: 'items',    label: 'إيتم' },
              ] as const;
              return (
                <div style={{ display: 'flex', background: '#fff', border: '1px solid var(--c-border)', borderRadius: 10, marginBottom: 16, overflow: 'hidden', direction: 'rtl' }}>
                  {stats.map((s, i) => (
                    <div key={s.label}
                      onClick={() => s.key && (s.val as number) > 0 && setArchiveSubPopup(s.key as any)}
                      style={{
                        flex: 1, padding: '12px 10px', textAlign: 'center',
                        borderLeft: i < stats.length - 1 ? '1px solid var(--c-border)' : 'none',
                        cursor: s.key && (s.val as number) > 0 ? 'pointer' : 'default',
                        background: '#fff', transition: 'background .12s',
                      }}
                      onMouseEnter={e => { if (s.key && (s.val as number) > 0) (e.currentTarget as HTMLDivElement).style.background = 'var(--c-bg)'; }}
                      onMouseLeave={e => { (e.currentTarget as HTMLDivElement).style.background = '#fff'; }}>
                      <div style={{ fontSize: 11, color: 'var(--c-text-muted)', marginBottom: 2, display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 3 }}><Icon name={s.icon} size={11} /> {s.label}</div>
                      <div style={{ fontSize: 20, fontWeight: 700, color: 'var(--c-text-primary)', lineHeight: 1 }}>{s.val}</div>
                    </div>
                  ))}
                </div>
              );
            })()}

            {/* Search + filter bar */}
            <div style={{ display: 'flex', gap: 8, marginBottom: 14, flexWrap: 'wrap', alignItems: 'center' }}>
              <input value={archiveSearch} onChange={e => setArchiveSearch(e.target.value)}
                placeholder="️و بحث..."
                style={{ flex: '1 1 160px', padding: '7px 11px', borderRadius: 8, border: '1px solid var(--c-border)', fontSize: 13, direction: 'rtl', outline: 'none', background: 'var(--c-bg)' }} />
              <select value={archiveAreaFilter} onChange={e => setArchiveAreaFilter(e.target.value)}
                style={{ padding: '7px 10px', borderRadius: 8, border: '1px solid var(--c-border)', fontSize: 13, direction: 'rtl', background: 'var(--c-bg)', outline: 'none', maxWidth: 160, color: 'var(--c-text-secondary)' }}>
                <option value="all">كل المناطق</option>
                {uniqueAreas.map(a => <option key={a} value={a}>{a}</option>)}
              </select>
              {archiveStarred.size > 0 && (
                <button onClick={() => setShowArchiveWishPanel(v => !v)}
                  title="للبلان"
                  style={{ padding: '7px 12px', borderRadius: 8, border: `1px solid ${showArchiveWishPanel ? 'var(--c-text-secondary)' : 'var(--c-border)'}`,
                    background: showArchiveWishPanel ? 'var(--c-text-primary)' : 'var(--c-bg)', color: showArchiveWishPanel ? '#fff' : 'var(--c-text-secondary)',
                    fontWeight: 600, fontSize: 13, cursor: 'pointer', whiteSpace: 'nowrap', display: 'flex', alignItems: 'center', gap: 5 }}>
                  ★ {archiveStarred.size}
                </button>
              )}
              <button onClick={loadArchive} disabled={archiveLoading} title="تحديث"
                style={{ padding: '7px 11px', borderRadius: 8, border: '1px solid var(--c-border)', background: 'var(--c-bg)', color: 'var(--c-text-secondary)', fontSize: 14, cursor: 'pointer', opacity: archiveLoading ? 0.5 : 1, display: 'inline-flex', alignItems: 'center' }}>
                {archiveLoading ? <Icon name="loading" size={13} className="icon-spin" /> : <Icon name="refresh" size={13} />}
              </button>
            </div>

            {/* Import from visits result banner */}
            {importFromVisitsResult && (
              <div style={{ background: importFromVisitsResult.imported > 0 ? 'var(--c-success-bg)' : 'var(--c-bg)', border: `1px solid ${importFromVisitsResult.imported > 0 ? 'var(--c-success-border)' : 'var(--c-border)'}`, borderRadius: 8, padding: '8px 14px', marginBottom: 12, direction: 'rtl', display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                <span style={{ fontSize: 13, color: 'var(--c-text-secondary)', display: 'inline-flex', alignItems: 'center', gap: 5 }}>
                  {importFromVisitsResult.imported > 0
                    ? <><Icon name="checkCircle" size={13} /> تم استيراد {importFromVisitsResult.imported} طبيب جديد من أصل {importFromVisitsResult.total}</>
                    : <>جميع الأطباء ({importFromVisitsResult.total}) موجودون في الأرشيف مسبقاً</>}
                </span>
                <button onClick={() => setImportFromVisitsResult(null)} style={{ background: 'none', border: 'none', cursor: 'pointer', fontSize: 14, color: 'var(--c-text-muted)', lineHeight: 1, padding: '0 4px', display: 'flex' }}><Icon name="close" size={14} /></button>
              </div>
            )}

            {/* Starred panel */}
            {showArchiveWishPanel && archiveStarred.size > 0 && (() => {
              const allDocsFlat = archiveAreas.flatMap(a => a.doctors);
              const starredDocs = allDocsFlat.filter(d => archiveStarred.has(d.surveyDoctorId));
              return (
                <div style={{ background: '#fff', border: '1px solid var(--c-border)', borderRadius: 10, padding: '12px 16px', marginBottom: 14, direction: 'rtl' }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 10 }}>
                    <span style={{ fontSize: 13, fontWeight: 700, color: 'var(--c-text-primary)' }}>★ للبلان <span style={{ fontWeight: 400, color: 'var(--c-text-secondary)', fontSize: 12 }}>({starredDocs.length})</span></span>
                    <button onClick={() => { setArchiveStarred(new Set()); localStorage.removeItem(archiveStarKey); }}
                      style={{ background: 'none', border: '1px solid var(--c-border)', borderRadius: 6, padding: '3px 9px', fontSize: 11, color: 'var(--c-text-muted)', cursor: 'pointer' }}>
                      مسح
                    </button>
                  </div>
                  <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(160px, 1fr))', gap: 6 }}>
                    {starredDocs.map((d, idx) => (
                      <div key={d.surveyDoctorId} style={{ background: 'var(--c-bg)', borderRadius: 8, padding: '8px 10px', border: '1px solid var(--c-border)', position: 'relative' }}>
                        <button onClick={() => toggleArchiveStar(d.surveyDoctorId)} style={{ position: 'absolute', top: 5, left: 7, background: 'none', border: 'none', cursor: 'pointer', fontSize: 13, color: 'var(--c-text-muted)', lineHeight: 1, padding: 0 }}>×</button>
                        <span style={{ position: 'absolute', top: 5, right: 7, fontSize: 10, color: 'var(--c-text-muted)', fontWeight: 600 }}>{idx + 1}</span>
                        <div style={{ marginTop: 12, fontSize: 13, fontWeight: 700, color: 'var(--c-text-primary)' }}>{d.name}</div>
                        {d.specialty && <div style={{ fontSize: 11, color: 'var(--c-text-muted)', marginTop: 1 }}>{d.specialty}</div>}
                        {d.areaName && <div style={{ fontSize: 11, color: 'var(--c-text-secondary)', marginTop: 1, display: 'flex', alignItems: 'center', gap: 3 }}><Icon name="location" size={10} /> {d.areaName}</div>}
                        {d.isVisited && <div style={{ fontSize: 10, color: 'var(--c-text-secondary)', marginTop: 3, display: 'flex', alignItems: 'center', gap: 3 }}><Icon name="checkCircle" size={10} />{d.visitItems?.length > 0 ? ` ${d.visitItems.join(' · ')}` : ''}</div>}
                        {d.isWriting && d.writingItems.length > 0 && (
                          <div style={{ fontSize: 10, color: 'var(--c-text-secondary)', marginTop: 2, display: 'flex', alignItems: 'center', gap: 3 }}><Icon name="edit" size={10} /> {d.writingItems.join(' · ')}</div>
                        )}
                      </div>
                    ))}
                  </div>
                </div>
              );
            })()}

            {archiveLoading ? (
              <div style={{ textAlign: 'center', color: 'var(--c-text-muted)', padding: 40 }}>جاري التحميل...</div>
            ) : filteredAreas.length === 0 ? (
              <div style={{ textAlign: 'center', padding: '60px 20px', direction: 'rtl' }}>
                <div style={{ fontSize: 48, marginBottom: 12, display: 'flex', justifyContent: 'center' }}><Icon name="folder" size={48} /></div>
                <div style={{ fontSize: 16, fontWeight: 700, color: 'var(--c-text-primary)', marginBottom: 8 }}>الأرشيف فارغ</div>
                <div style={{ fontSize: 13, color: 'var(--c-text-secondary)', marginBottom: 20 }}>أضف أطباء من السيرفي لتتبّعهم هنا بشكل مستقل عن الكولات</div>
                <button onClick={() => setShowAddModal(true)}
                  style={{ padding: '10px 24px', background: 'var(--c-purple)', color: '#fff', border: 'none', borderRadius: 10, fontSize: 14, fontWeight: 700, cursor: 'pointer' }}>
                  ＋ إضافة من السيرفي
                </button>
              </div>
            ) : (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
                {filteredAreas.map(area => {
                  const isExpanded = effectiveExpanded.has(area.name);
                  const visitedCount = area.doctors.filter(d => d.isVisited).length;
                  const writingCount = area.doctors.filter(d => d.isWriting).length;
                  const pct = area.doctors.length > 0 ? Math.round(visitedCount / area.doctors.length * 100) : 0;
                  return (
                    <div key={area.name} style={{
                      background: '#fff', borderRadius: 14, border: '1px solid var(--c-border)',
                      overflow: 'hidden', boxShadow: '0 1px 6px rgba(0,0,0,0.04)',
                    }}>
                      {/* Area header — formal/clean */}
                      <button onClick={() => setArchiveExpandedAreas(prev => { const s = new Set(prev); s.has(area.name) ? s.delete(area.name) : s.add(area.name); return s; })}
                        style={{ width: '100%', display: 'flex', alignItems: 'center', gap: 12, padding: '11px 16px', background: 'var(--c-bg)', border: 'none', cursor: 'pointer', textAlign: 'right', direction: 'rtl' }}>
                        <div style={{ flex: 1, textAlign: 'right' }}>
                          <span style={{ fontSize: 14, fontWeight: 700, color: 'var(--c-text-primary)' }}>{area.name}</span>
                          <span style={{ fontSize: 12, color: 'var(--c-text-secondary)', marginRight: 10 }}>
                            {area.doctors.length} طبيب
                            {visitedCount > 0 && ` · ${visitedCount} زيارة`}
                            {writingCount > 0 && ` · ${writingCount} كتابة`}
                            {(area.doctors.length - visitedCount) > 0 && ` · ${area.doctors.length - visitedCount} لم يُزار`}
                          </span>
                        </div>
                        <span style={{
                          fontSize: 11, fontWeight: 700,
                          color: pct >= 80 ? 'var(--c-success)' : pct >= 50 ? 'var(--c-accent)' : 'var(--c-warning)',
                          background: pct >= 80 ? 'var(--c-success-bg)' : pct >= 50 ? 'var(--c-accent-light)' : 'var(--c-warning-bg)',
                          border: `1px solid ${pct >= 80 ? 'var(--c-success-border)' : pct >= 50 ? 'var(--c-accent)' : 'var(--c-warning-border)'}`,
                          borderRadius: 6, padding: '2px 8px', flexShrink: 0,
                        }}>{pct}%</span>
                        {canSeePharmNet && (() => {
                          const stats = archiveAreaStatsMap.get(area.name);
                          if (!stats || stats.total === 0) return null;
                          const pctSales = Math.round(stats.withSales.length / stats.total * 100);
                          const bc = pctSales >= 80 ? 'var(--c-success)' : pctSales >= 50 ? 'var(--c-warning)' : 'var(--c-danger)';
                          return (
                            <button onClick={e => { e.stopPropagation(); setAreaStatsPopup({ areaName: area.name, ...stats }); }}
                              title="إحصائية الصيدليات"
                              style={{ display: 'flex', alignItems: 'center', gap: 3, fontSize: 11, color: bc, background: `color-mix(in srgb, ${bc} 8%, transparent)`, border: `1px solid color-mix(in srgb, ${bc} 31%, transparent)`, borderRadius: 6, padding: '2px 8px', cursor: 'pointer', fontWeight: 700, flexShrink: 0 }}>
                              {stats.withSales.length}/{stats.total} ص
                            </button>
                          );
                        })()}
                        <button
                          onClick={e => { e.stopPropagation(); removeAreaFromArchive(area.name, area.doctors.map(d => d.surveyDoctorId)); }}
                          title="حذف المنطقة"
                          style={{ background: 'none', border: '1px solid var(--c-danger-border)', borderRadius: 6, padding: '3px 7px', fontSize: 12, cursor: 'pointer', color: 'var(--c-danger-border)', flexShrink: 0, lineHeight: 1 }}>
                          ×
                        </button>
                        <span style={{ fontSize: 16, color: 'var(--c-text-muted)', transition: 'transform 0.2s', transform: isExpanded ? 'rotate(180deg)' : 'rotate(0deg)', flexShrink: 0 }}>▾</span>
                      </button>

                      {/* Doctor list */}
                      {isExpanded && (
                        <div style={{ borderTop: '1px solid var(--c-border-light)', padding: '4px 0 8px' }}>
                          {[...area.doctors]
                            // Marked doctors (visited or writing) float to the top of the
                            // area, regardless of alphabetical order; unmarked keep their
                            // (alphabetical) order below. Array.sort is stable in V8.
                            .sort((a, b) => (a.isVisited || a.isWriting ? 0 : 1) - (b.isVisited || b.isWriting ? 0 : 1))
                            .map(doc => (
                            <div key={doc.surveyDoctorId} style={{ borderBottom: '1px solid var(--c-border-light)' }}>
                              <div style={{
                                display: 'flex', alignItems: 'flex-start', gap: 10,
                                padding: '11px 18px', direction: 'rtl',
                              }}>
                                {/* Status dot */}
                                <span style={{
                                  width: 7, height: 7, borderRadius: '50%', flexShrink: 0, marginTop: 6,
                                  background: doc.isWriting ? 'var(--c-accent)' : doc.isVisited ? 'var(--c-text-muted)' : 'var(--c-border)',
                                }} />

                                {/* Main info */}
                                <div style={{ flex: 1, minWidth: 0 }}>
                                  {/* Name row */}
                                  <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                                    <span style={{ fontSize: 14, fontWeight: 700, color: 'var(--c-text-primary)' }}>{doc.name}</span>
                                    {doc.className && (
                                      <span style={{ fontSize: 10, background: 'var(--c-bg)', color: 'var(--c-text-secondary)', borderRadius: 6, padding: '1px 7px', fontWeight: 600 }}>{doc.className}</span>
                                    )}
                                  </div>
                                  {/* Specialty + area */}
                                  <div style={{ display: 'flex', gap: 6, marginTop: 2, flexWrap: 'wrap', alignItems: 'center' }}>
                                    {doc.specialty && <span style={{ fontSize: 11, color: 'var(--c-text-muted)' }}>{doc.specialty}</span>}
                                    {doc.pharmacyName && (
                                      <>
                                        <span style={{ fontSize: 11, color: 'var(--c-text-muted)' }}>· {doc.pharmacyName}</span>
                                        {canSeePharmNet && (() => {
                                          const { exact, similar } = findNetMatchesFast(doc.pharmacyName!, doc.areaName);
                                          if (!exact && similar.length === 0) return null;
                                          const c = exact ? (exact.totalValue > 0 ? 'var(--c-success)' : 'var(--c-warning)') : 'var(--c-accent)';
                                          return (
                                            <button onClick={e => { e.stopPropagation(); setPharmComparePopup({ docName: doc.name, pharmName: doc.pharmacyName!, areaName: doc.areaName ?? null, exact, similar }); }}
                                              title="مقارنة بيانات المبيع" style={{ background: `color-mix(in srgb, ${c} 15%, transparent)`, border: `2px solid ${c}`, borderRadius: 7, padding: '2px 7px', fontSize: 11, color: c, cursor: 'pointer', flexShrink: 0, lineHeight: 1.4, fontWeight: 700, display: 'inline-flex' }}>
                                              <Icon name="navSalesData" size={12} />
                                            </button>
                                          );
                                        })()}
                                      </>
                                    )}
                                  </div>

                                  {/* Toggle buttons row */}
                                  <div style={{ display: 'flex', gap: 6, marginTop: 7, flexWrap: 'wrap', alignItems: 'center' }}>
                                    <button onClick={() => patchArchive(doc, { isVisited: !doc.isVisited })}
                                      title="تمت الزيارة"
                                      style={{
                                        padding: '3px 10px', borderRadius: 6, fontSize: 11, fontWeight: 600, cursor: 'pointer',
                                        border: `1px solid ${doc.isVisited ? 'var(--c-success)' : 'var(--c-border)'}`,
                                        background: doc.isVisited ? 'var(--c-success-bg)' : 'var(--c-bg)',
                                        color: doc.isVisited ? 'var(--c-success)' : 'var(--c-text-muted)',
                                        transition: 'all .15s',
                                      }}>
                                      {doc.isVisited ? <><Icon name="check" size={11} /> زيارة</> : 'زيارة'}
                                    </button>
                                    <button onClick={() => patchArchive(doc, { isWriting: !doc.isWriting })}
                                      title="يكتب"
                                      style={{
                                        padding: '3px 10px', borderRadius: 6, fontSize: 11, fontWeight: 600, cursor: 'pointer',
                                        border: `1px solid ${doc.isWriting ? 'var(--c-accent)' : 'var(--c-border)'}`,
                                        background: doc.isWriting ? 'var(--c-accent-light)' : 'var(--c-bg)',
                                        color: doc.isWriting ? 'var(--c-accent)' : 'var(--c-text-muted)',
                                        transition: 'all .15s',
                                      }}>
                                      {doc.isWriting ? <><Icon name="edit" size={11} /> كتابة</> : 'كتابة'}
                                    </button>
                                  </div>

                                  {/* Visit items */}
                                  {doc.isVisited && (
                                    <div style={{ marginTop: 7 }}>
                                      <div style={{ display: 'flex', gap: 4, flexWrap: 'wrap', alignItems: 'center' }}>
                                        {doc.visitItems.map((item, i) => (
                                          <span key={i} style={{ background: 'var(--c-bg)', color: 'var(--c-text-secondary)', border: '1px solid var(--c-border)', borderRadius: 6, padding: '2px 9px', fontSize: 11, fontWeight: 600, display: 'flex', alignItems: 'center', gap: 4 }}>
                                            {item}
                                            <button onClick={() => patchArchive(doc, { visitItems: doc.visitItems.filter((_, idx) => idx !== i) })}
                                              style={{ background: 'none', border: 'none', cursor: 'pointer', color: 'var(--c-text-muted)', padding: 0, fontSize: 12, lineHeight: 1 }}>×</button>
                                          </span>
                                        ))}
                                        {visitItemInputId === (doc.surveyDoctorId ?? doc.doctorId) ? (
                                          <div style={{ position: 'relative' }}>
                                            <input autoFocus value={visitItemInputVal} onChange={e => setVisitItemInputVal(e.target.value)}
                                              onKeyDown={e => {
                                                if (e.key === 'Enter' && visitItemInputVal.trim()) {
                                                  patchArchive(doc, { visitItems: [...doc.visitItems, visitItemInputVal.trim()] });
                                                  setVisitItemInputVal(''); setVisitItemInputId(null);
                                                } else if (e.key === 'Escape') { setVisitItemInputVal(''); setVisitItemInputId(null); }
                                              }}
                                              onBlur={() => { if (visitItemInputVal.trim()) { patchArchive(doc, { visitItems: [...doc.visitItems, visitItemInputVal.trim()] }); } setVisitItemInputVal(''); setVisitItemInputId(null); }}
                                              style={{ padding: '3px 9px', borderRadius: 6, border: '1px solid var(--c-accent)', fontSize: 11, outline: 'none', width: 90, background: 'var(--c-bg)', color: 'var(--c-text-secondary)' }}
                                              placeholder="إيتم..." />
                                            {(() => {
                                              const q = visitItemInputVal.trim().toLowerCase();
                                              const sugs = q ? archiveItemSuggestions.filter(s => s.toLowerCase().includes(q) && !doc.visitItems.includes(s)) : [];
                                              return sugs.length > 0 ? (
                                                <div style={{ position: 'absolute', top: '100%', right: 0, background: '#fff', border: '1px solid var(--c-border)', borderRadius: 6, boxShadow: '0 4px 12px rgba(0,0,0,0.1)', zIndex: 200, minWidth: 140, maxHeight: 150, overflowY: 'auto', marginTop: 2, direction: 'rtl' }}>
                                                  {sugs.slice(0, 8).map(s => (
                                                    <button key={s} onMouseDown={() => { patchArchive(doc, { visitItems: [...doc.visitItems, s] }); setVisitItemInputVal(''); setVisitItemInputId(null); }}
                                                      onMouseEnter={e => (e.currentTarget.style.background = 'var(--c-bg)')}
                                                      onMouseLeave={e => (e.currentTarget.style.background = 'none')}
                                                      style={{ display: 'block', width: '100%', background: 'none', border: 'none', padding: '5px 10px', textAlign: 'right', cursor: 'pointer', fontSize: 11, color: 'var(--c-text-secondary)' }}>
                                                      {s}
                                                    </button>
                                                  ))}
                                                </div>
                                              ) : null;
                                            })()}
                                          </div>
                                        ) : (
                                          <button onClick={() => setVisitItemInputId(doc.surveyDoctorId ?? doc.doctorId ?? null)}
                                            style={{ background: 'none', border: '1px dashed var(--c-border)', borderRadius: 4, padding: '1px 7px', fontSize: 11, color: 'var(--c-text-muted)', cursor: 'pointer' }}>
                                            +
                                          </button>
                                        )}
                                      </div>
                                    </div>
                                  )}

                                  {/* Writing items */}
                                  {doc.isWriting && (
                                    <div style={{ marginTop: 7 }}>
                                      <div style={{ display: 'flex', gap: 4, flexWrap: 'wrap', alignItems: 'center' }}>
                                        {doc.writingItems.map((item, i) => (
                                          <span key={i} style={{ background: 'var(--c-accent-light)', color: 'var(--c-accent)', border: '1px solid var(--c-accent)', borderRadius: 6, padding: '2px 9px', fontSize: 11, fontWeight: 600, display: 'flex', alignItems: 'center', gap: 4 }}>
                                            {item}
                                            <button onClick={() => patchArchive(doc, { writingItems: doc.writingItems.filter((_, idx) => idx !== i) })}
                                              style={{ background: 'none', border: 'none', cursor: 'pointer', color: 'var(--c-text-muted)', padding: 0, fontSize: 12, lineHeight: 1 }}>×</button>
                                          </span>
                                        ))}
                                        {itemInputId === (doc.surveyDoctorId ?? doc.doctorId) ? (
                                          <div style={{ position: 'relative' }}>
                                            <input autoFocus value={itemInputVal} onChange={e => setItemInputVal(e.target.value)}
                                              onKeyDown={e => {
                                                if (e.key === 'Enter' && itemInputVal.trim()) {
                                                  patchArchive(doc, { writingItems: [...doc.writingItems, itemInputVal.trim()] });
                                                  setItemInputVal(''); setItemInputId(null);
                                                } else if (e.key === 'Escape') { setItemInputVal(''); setItemInputId(null); }
                                              }}
                                              onBlur={() => { if (itemInputVal.trim()) { patchArchive(doc, { writingItems: [...doc.writingItems, itemInputVal.trim()] }); } setItemInputVal(''); setItemInputId(null); }}
                                              style={{ padding: '3px 9px', borderRadius: 6, border: '1px solid var(--c-accent)', fontSize: 11, outline: 'none', width: 90, background: 'var(--c-bg)', color: 'var(--c-text-secondary)' }}
                                              placeholder="إيتم..." />
                                            {(() => {
                                              const q = itemInputVal.trim().toLowerCase();
                                              const sugs = q ? archiveItemSuggestions.filter(s => s.toLowerCase().includes(q) && !doc.writingItems.includes(s)) : [];
                                              return sugs.length > 0 ? (
                                                <div style={{ position: 'absolute', top: '100%', right: 0, background: '#fff', border: '1px solid var(--c-border)', borderRadius: 6, boxShadow: '0 4px 12px rgba(0,0,0,0.1)', zIndex: 200, minWidth: 140, maxHeight: 150, overflowY: 'auto', marginTop: 2, direction: 'rtl' }}>
                                                  {sugs.slice(0, 8).map(s => (
                                                    <button key={s} onMouseDown={() => { patchArchive(doc, { writingItems: [...doc.writingItems, s] }); setItemInputVal(''); setItemInputId(null); }}
                                                      onMouseEnter={e => (e.currentTarget.style.background = 'var(--c-bg)')}
                                                      onMouseLeave={e => (e.currentTarget.style.background = 'none')}
                                                      style={{ display: 'block', width: '100%', background: 'none', border: 'none', padding: '5px 10px', textAlign: 'right', cursor: 'pointer', fontSize: 11, color: 'var(--c-text-secondary)' }}>
                                                      {s}
                                                    </button>
                                                  ))}
                                                </div>
                                              ) : null;
                                            })()}
                                          </div>
                                        ) : (
                                          <button onClick={() => setItemInputId(doc.surveyDoctorId ?? doc.doctorId ?? null)}
                                            style={{ background: 'none', border: '1px dashed var(--c-border)', borderRadius: 4, padding: '1px 7px', fontSize: 11, color: 'var(--c-text-muted)', cursor: 'pointer' }}>
                                            +
                                          </button>
                                        )}
                                      </div>
                                    </div>
                                  )}

                                  {/* Notes */}
                                  {notesEditId === (doc.surveyDoctorId ?? doc.doctorId) ? (
                                    <div style={{ marginTop: 8 }}>
                                      <input autoFocus value={notesEditVal} onChange={e => setNotesEditVal(e.target.value)}
                                        onKeyDown={e => {
                                          if (e.key === 'Enter') { patchArchive(doc, { notes: notesEditVal || null }); setNotesEditId(null); }
                                          else if (e.key === 'Escape') setNotesEditId(null);
                                        }}
                                        onBlur={() => { patchArchive(doc, { notes: notesEditVal || null }); setNotesEditId(null); }}
                                        style={{ width: '100%', padding: '6px 10px', borderRadius: 8, border: '1.5px solid var(--c-border)', fontSize: 13, outline: 'none', boxSizing: 'border-box', direction: 'rtl' }}
                                        placeholder="ملاحظات..." />
                                    </div>
                                  ) : doc.notes ? (
                                    <div onClick={() => { setNotesEditId(doc.surveyDoctorId ?? doc.doctorId ?? null); setNotesEditVal(doc.notes ?? ''); }}
                                      style={{ marginTop: 5, fontSize: 11, color: 'var(--c-text-secondary)', background: 'var(--c-bg)', padding: '3px 8px', borderRadius: 6, cursor: 'pointer', display: 'inline-flex', alignItems: 'center', gap: 4, border: '1px solid var(--c-border)' }}>
                                      {doc.notes}
                                    </div>
                                  ) : (
                                    <button onClick={() => { setNotesEditId(doc.surveyDoctorId ?? doc.doctorId ?? null); setNotesEditVal(''); }}
                                      style={{ marginTop: 6, background: 'none', border: 'none', fontSize: 11, color: 'var(--c-border)', cursor: 'pointer', padding: 0 }}>
                                      + ملاحظة
                                    </button>
                                  )}
                                </div>

                                {/* Action buttons: star, edit, remove */}
                                <div style={{ display: 'flex', flexDirection: 'column', gap: 4, flexShrink: 0 }}>
                                  <button onClick={() => toggleArchiveStar(doc.surveyDoctorId)} title={archiveStarred.has(doc.surveyDoctorId) ? 'إزالة من البلان' : 'أضف للبلان'}
                                    style={{
                                      background: archiveStarred.has(doc.surveyDoctorId) ? 'var(--c-warning-bg)' : 'transparent',
                                      border: `1px solid ${archiveStarred.has(doc.surveyDoctorId) ? 'var(--c-warning)' : 'var(--c-border)'}`,
                                      borderRadius: 6, width: 28, height: 28, cursor: 'pointer', fontSize: 14,
                                      display: 'flex', alignItems: 'center', justifyContent: 'center',
                                      color: archiveStarred.has(doc.surveyDoctorId) ? 'var(--c-warning)' : 'var(--c-text-muted)',
                                      transition: 'all .15s', padding: 0,
                                    }}>
                                    {archiveStarred.has(doc.surveyDoctorId) ? '★' : '☆'}
                                  </button>
                                  <button onClick={() => openEditDoc(doc)} title="تعديل"
                                    style={{ background: 'transparent', border: '1px solid var(--c-border)', borderRadius: 6, width: 28, height: 28, fontSize: 13, cursor: 'pointer', color: 'var(--c-text-muted)', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 0, transition: 'all .15s' }}>
                                    <Icon name="edit" size={13} />
                                  </button>
                                  <button onClick={() => removeFromArchive(doc.surveyDoctorId)} title="إزالة"
                                    style={{ background: 'transparent', border: '1px solid var(--c-border)', borderRadius: 6, width: 28, height: 28, fontSize: 13, cursor: 'pointer', color: 'var(--c-text-muted)', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 0, transition: 'all .15s' }}>
                                    <Icon name="close" size={13} />
                                  </button>
                                </div>
                              </div>
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        );
      })()}

      {/* ── Archive Sub-Popups (visited / writing / items) ─── */}
      {archiveSubPopup !== null && (() => {
        const allDocsFlat = archiveAreas.flatMap(a => a.doctors);
        let title: React.ReactNode = '';
        let body: React.ReactNode = null;

        if (archiveSubPopup === 'visited') {
          title = <><Icon name="checkCircle" size={16} style={{ verticalAlign: 'middle', marginLeft: 6 }} /> زيارات</>;
          const visitedDocs = allDocsFlat.filter(d => d.isVisited);
          if (visitedDocs.length === 0) {
            body = <div style={{ textAlign: 'center', color: 'var(--c-text-muted)', padding: 30 }}>لا يوجد</div>;
          } else {
            const areaMap = new Map<string, typeof visitedDocs>();
            visitedDocs.forEach(d => {
              const a = d.areaName ?? 'غير محددة';
              if (!areaMap.has(a)) areaMap.set(a, []);
              areaMap.get(a)!.push(d);
            });
            body = (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
                {[...areaMap.entries()].map(([areaName, docs]) => (
                  <div key={areaName}>
                    <div style={{ fontSize: 11, fontWeight: 700, color: 'var(--c-text-secondary)', background: 'var(--c-bg)', borderRadius: 6, padding: '4px 10px', marginBottom: 5, direction: 'rtl', border: '1px solid var(--c-border)', display: 'flex', alignItems: 'center', gap: 4 }}>
                      <Icon name="location" size={11} /> {areaName} <span style={{ fontWeight: 400 }}>({docs.length})</span>
                    </div>
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                      {docs.map(d => (
                        <div key={d.surveyDoctorId} style={{ padding: '7px 12px', borderRadius: 6, background: 'var(--c-bg)', border: '1px solid var(--c-border)', direction: 'rtl' }}>
                          <div style={{ fontSize: 13, fontWeight: 600, color: 'var(--c-text-primary)' }}>{d.name}</div>
                          <div style={{ display: 'flex', gap: 6, marginTop: 2, flexWrap: 'wrap' }}>
                            {d.specialty && <span style={{ fontSize: 11, color: 'var(--c-text-muted)' }}>{d.specialty}</span>}
                            {d.pharmacyName && <span style={{ fontSize: 11, color: 'var(--c-text-muted)' }}>· {d.pharmacyName}</span>}
                          </div>
                          {d.visitItems.length > 0 && (
                            <div style={{ marginTop: 4, display: 'flex', gap: 3, flexWrap: 'wrap' }}>
                              {d.visitItems.map((item, i) => (
                                <span key={i} style={{ background: 'var(--c-bg)', color: 'var(--c-text-secondary)', borderRadius: 4, padding: '1px 7px', fontSize: 11 }}>{item}</span>
                              ))}
                            </div>
                          )}
                        </div>
                      ))}
                    </div>
                  </div>
                ))}
              </div>
            );
          }
        } else if (archiveSubPopup === 'writing') {
          title = <><Icon name="edit" size={16} style={{ verticalAlign: 'middle', marginLeft: 6 }} /> كتابة</>;
          const writingDocs = allDocsFlat.filter(d => d.isWriting);
          if (writingDocs.length === 0) {
            body = <div style={{ textAlign: 'center', color: 'var(--c-text-muted)', padding: 30 }}>لا يوجد</div>;
          } else {
            const areaMap = new Map<string, typeof writingDocs>();
            writingDocs.forEach(d => {
              const a = d.areaName ?? 'غير محددة';
              if (!areaMap.has(a)) areaMap.set(a, []);
              areaMap.get(a)!.push(d);
            });
            body = (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
                {[...areaMap.entries()].map(([areaName, docs]) => (
                  <div key={areaName}>
                    <div style={{ fontSize: 11, fontWeight: 700, color: 'var(--c-text-secondary)', background: 'var(--c-bg)', borderRadius: 6, padding: '4px 10px', marginBottom: 5, direction: 'rtl', border: '1px solid var(--c-border)', display: 'flex', alignItems: 'center', gap: 4 }}>
                      <Icon name="location" size={11} /> {areaName} <span style={{ fontWeight: 400 }}>({docs.length})</span>
                    </div>
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                      {docs.map(d => (
                        <div key={d.surveyDoctorId} style={{ padding: '7px 12px', borderRadius: 6, background: 'var(--c-bg)', border: '1px solid var(--c-border)', direction: 'rtl' }}>
                          <div style={{ fontSize: 13, fontWeight: 600, color: 'var(--c-text-primary)' }}>{d.name}</div>
                          <div style={{ display: 'flex', gap: 6, marginTop: 2, flexWrap: 'wrap' }}>
                            {d.specialty && <span style={{ fontSize: 11, color: 'var(--c-text-muted)' }}>{d.specialty}</span>}
                            {d.writingItems.length > 0 && (
                              <span style={{ fontSize: 11, color: 'var(--c-text-secondary)' }}>{d.writingItems.join(' · ')}</span>
                            )}
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>
                ))}
              </div>
            );
          }
        } else if (archiveSubPopup === 'items') {
          title = <><Icon name="drug" size={16} style={{ verticalAlign: 'middle', marginLeft: 6 }} /> إيتمات</>;
          const writingDocs = allDocsFlat.filter(d => d.isWriting && d.writingItems.length > 0);
          const itemMap = new Map<string, typeof writingDocs>();
          writingDocs.forEach(d => {
            d.writingItems.forEach(item => {
              if (!itemMap.has(item)) itemMap.set(item, []);
              itemMap.get(item)!.push(d);
            });
          });
          const sortedItems = [...itemMap.entries()].sort((a, b) => b[1].length - a[1].length);
          body = sortedItems.length === 0
            ? <div style={{ textAlign: 'center', color: 'var(--c-text-muted)', padding: 30 }}>لا توجد إيتمات</div>
            : <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                {sortedItems.map(([item, docs]) => (
                  <div key={item} style={{ borderRadius: 6, border: '1px solid var(--c-border)', background: '#fff', overflow: 'hidden' }}>
                    <div style={{ padding: '7px 12px', background: 'var(--c-bg)', direction: 'rtl', display: 'flex', alignItems: 'center', gap: 8, borderBottom: '1px solid var(--c-border)' }}>
                      <span style={{ fontSize: 13, fontWeight: 600, color: 'var(--c-text-primary)', flex: 1 }}>{item}</span>
                      <span style={{ fontSize: 11, color: 'var(--c-text-secondary)', background: 'var(--c-border)', borderRadius: 20, padding: '1px 8px' }}>{docs.length}</span>
                    </div>
                    <div style={{ padding: '6px 12px', direction: 'rtl', display: 'flex', flexDirection: 'column', gap: 3 }}>
                      {docs.map(d => (
                        <div key={d.surveyDoctorId} style={{ fontSize: 12, color: 'var(--c-text-secondary)', display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                          <span style={{ fontWeight: 600, color: 'var(--c-text-primary)' }}>{d.name}</span>
                          {d.areaName && <span style={{ color: 'var(--c-text-muted)' }}>{d.areaName}</span>}
                          {d.specialty && <span style={{ color: 'var(--c-text-muted)' }}>· {d.specialty}</span>}
                        </div>
                      ))}
                    </div>
                  </div>
                ))}
              </div>;
        }

        return (
          <div style={overlayStyle} onClick={() => setArchiveSubPopup(null)}>
            <div style={{ ...modalStyle, maxWidth: 520, maxHeight: '80vh', display: 'flex', flexDirection: 'column' }} onClick={e => e.stopPropagation()}>
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 14 }}>
                <h2 style={{ margin: 0, fontSize: 16, fontWeight: 700, direction: 'rtl' }}>{title}</h2>
                <button onClick={() => setArchiveSubPopup(null)} style={{ background: 'none', border: 'none', fontSize: 18, cursor: 'pointer', color: 'var(--c-text-secondary)', display: 'flex' }}><Icon name="close" size={18} /></button>
              </div>
              <div style={{ overflowY: 'auto', flex: 1 }}>{body}</div>
            </div>
          </div>
        );
      })()}

      {/* ── Edit Doctor Modal ──────────────────────────────── */}
      {editDocId !== null && (
        <div style={overlayStyle} onClick={() => { setEditDocId(null); setEditDocErr(''); }}>
          <div style={{ ...modalStyle, maxWidth: 400 }} onClick={e => e.stopPropagation()} dir="rtl">
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 16 }}>
              <span style={{ fontSize: 15, fontWeight: 700, color: 'var(--c-text-primary)' }}>تعديل بيانات الطبيب</span>
              <button onClick={() => { setEditDocId(null); setEditDocErr(''); }} style={{ background: 'none', border: 'none', fontSize: 18, cursor: 'pointer', color: 'var(--c-text-muted)', lineHeight: 1, display: 'flex' }}><Icon name="close" size={18} /></button>
            </div>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
              <div>
                <label style={{ fontSize: 11, color: 'var(--c-text-secondary)', fontWeight: 600, display: 'block', marginBottom: 4 }}>الاسم *</label>
                <input autoFocus value={editDocName} onChange={e => setEditDocName(e.target.value)}
                  onKeyDown={e => e.key === 'Enter' && submitEditDoctor()}
                  style={{ width: '100%', padding: '7px 10px', borderRadius: 7, border: `1px solid ${editDocErr && !editDocName.trim() ? 'var(--c-danger)' : 'var(--c-border)'}`, fontSize: 13, outline: 'none', boxSizing: 'border-box', background: 'var(--c-bg)' }} />
              </div>
              <div>
                <label style={{ fontSize: 11, color: 'var(--c-text-secondary)', fontWeight: 600, display: 'block', marginBottom: 4 }}>التخصص</label>
                <input value={editDocSpecialty} onChange={e => setEditDocSpecialty(e.target.value)}
                  style={{ width: '100%', padding: '7px 10px', borderRadius: 7, border: '1px solid var(--c-border)', fontSize: 13, outline: 'none', boxSizing: 'border-box', background: 'var(--c-bg)' }}
                  placeholder="مثال: قلب، عيون..." />
              </div>
              <div>
                <label style={{ fontSize: 11, color: 'var(--c-text-secondary)', fontWeight: 600, display: 'block', marginBottom: 4 }}>المنطقة</label>
                <input value={editDocArea} onChange={e => setEditDocArea(e.target.value)}
                  style={{ width: '100%', padding: '7px 10px', borderRadius: 7, border: '1px solid var(--c-border)', fontSize: 13, outline: 'none', boxSizing: 'border-box', background: 'var(--c-bg)' }} />
              </div>
              <div>
                <label style={{ fontSize: 11, color: 'var(--c-text-secondary)', fontWeight: 600, display: 'block', marginBottom: 4 }}>الصيدلية</label>
                <input value={editDocPharmacy} onChange={e => setEditDocPharmacy(e.target.value)}
                  style={{ width: '100%', padding: '7px 10px', borderRadius: 7, border: '1px solid var(--c-border)', fontSize: 13, outline: 'none', boxSizing: 'border-box', background: 'var(--c-bg)' }} />
              </div>
              <div>
                <label style={{ fontSize: 11, color: 'var(--c-text-secondary)', fontWeight: 600, display: 'block', marginBottom: 4 }}>الكلاس</label>
                <input value={editDocClass} onChange={e => setEditDocClass(e.target.value)}
                  style={{ width: '100%', padding: '7px 10px', borderRadius: 7, border: '1px solid var(--c-border)', fontSize: 13, outline: 'none', boxSizing: 'border-box', background: 'var(--c-bg)' }}
                  placeholder="مثال: A, B, C" />
              </div>
            </div>
            {editDocErr && (
              <div style={{ marginTop: 10, fontSize: 12, color: 'var(--c-danger)', background: 'var(--c-danger-bg)', borderRadius: 6, padding: '6px 10px' }}>{editDocErr}</div>
            )}
            <div style={{ display: 'flex', gap: 8, marginTop: 16 }}>
              <button onClick={submitEditDoctor} disabled={editDocSaving}
                style={{ flex: 1, padding: '9px 0', background: 'var(--c-text-primary)', color: '#fff', border: 'none', borderRadius: 8, fontSize: 13, fontWeight: 600, cursor: 'pointer', opacity: editDocSaving ? 0.7 : 1 }}>
                {editDocSaving ? 'جاري الحفظ...' : 'حفظ التعديلات'}
              </button>
              <button onClick={() => { setEditDocId(null); setEditDocErr(''); }}
                style={{ padding: '9px 16px', background: 'var(--c-bg)', color: 'var(--c-text-secondary)', border: 'none', borderRadius: 8, fontSize: 13, cursor: 'pointer' }}>
                إلغاء
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ── New Custom Doctor Modal ────────────────────────── */}
      {showNewDocForm && (() => {
        // المناطق تُنشأ من السوبر أدمن فقط: الاختيار من الموجود، بلا كتابة حرة
        const areaOptions = [...new Set([
          ...(newDocOrigin === 'visits' ? visitAreas.filter(a => a.id !== UNKNOWN_AREA_ID) : archiveAreas).map(a => a.name),
          ...areas.map(a => a.name).filter(n => n !== 'غير محدد'),
        ])].sort((a, b) => a.localeCompare(b, 'ar'));
        const normN = (s: string) => s.trim().toLowerCase()
          .replace(/[أإآ]/g, 'ا').replace(/ة/g, 'ه').replace(/ى/g, 'ي')
          .replace(/[ًٌٍَُِّْ]/g, '').replace(/\s+/g, ' ').trim();
        const wordsOf = (s: string) => normN(s).split(' ').filter(Boolean);
        const namesOverlap = (a: string, b: string) => {
          const wa = wordsOf(a); const wb = wordsOf(b);
          if (wa.length === 0 || wb.length === 0) return false;
          const [shorter, longer] = wa.length <= wb.length ? [wa, wb] : [wb, wa];
          return shorter.every(w => longer.includes(w));
        };
        const dupPool: { name: string; areaName: string | null }[] = [
          ...(newDocOrigin === 'visits'
            ? visitAreas.flatMap(a => a.doctors.map(d => ({ name: d.name, areaName: d.area?.name ?? null })))
            : archiveAreas.flatMap(a => a.doctors.map(d => ({ name: d.name, areaName: d.areaName })))),
          ...surveyDoctors.map(d => ({ name: d.name, areaName: d.areaName })),
        ];
        const dupMatch = newDocName.trim().length > 1
          ? dupPool.find(d => namesOverlap(d.name, newDocName))
          : null;
        return (
          <div style={overlayStyle} onClick={() => { setShowNewDocForm(false); setNewDocErr(''); }}>
            <div style={{ ...modalStyle, maxWidth: 400 }} onClick={e => e.stopPropagation()} dir="rtl">
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 16 }}>
                <span style={{ fontSize: 15, fontWeight: 700, color: 'var(--c-text-primary)' }}>
                  طبيب جديد{newDocOrigin === 'visits' && newDocArea ? ` — ${newDocArea}` : ''}
                </span>
                <button onClick={() => { setShowNewDocForm(false); setNewDocErr(''); }} style={{ background: 'none', border: 'none', fontSize: 18, cursor: 'pointer', color: 'var(--c-text-muted)', lineHeight: 1, display: 'flex' }}><Icon name="close" size={18} /></button>
              </div>

              <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                {/* Name */}
                <div>
                  <label style={{ fontSize: 11, color: 'var(--c-text-secondary)', fontWeight: 600, display: 'block', marginBottom: 4 }}>الاسم *</label>
                  <SmartSearch autoFocus value={newDocName} onChange={setNewDocName}
                    suggestions={newDocNameSuggestions}
                    onKeyDown={e => e.key === 'Enter' && submitCustomDoctor()}
                    inputStyle={{ padding: '7px 10px', borderRadius: 7, border: `1px solid ${dupMatch ? 'var(--c-warning)' : newDocErr && !newDocName.trim() ? 'var(--c-danger)' : 'var(--c-border)'}`, background: 'var(--c-bg)' }}
                    placeholder="اسم الطبيب" />
                  {dupMatch && (
                    <div style={{ marginTop: 5, fontSize: 11, color: 'var(--c-warning)', background: 'var(--c-warning-bg)', border: '1px solid var(--c-warning-border)', borderRadius: 6, padding: '5px 9px', display: 'flex', alignItems: 'center', gap: 5 }}>
                      <Icon name="warning" size={11} /> الاسم موجود مسبقاً في {dupMatch.areaName || (newDocOrigin === 'visits' ? 'القائمة' : 'الأرشيف')}
                    </div>
                  )}
                </div>

                {/* Specialty */}
                <div>
                  <label style={{ fontSize: 11, color: 'var(--c-text-secondary)', fontWeight: 600, display: 'block', marginBottom: 4 }}>التخصص</label>
                  <input value={newDocSpecialty} onChange={e => setNewDocSpecialty(e.target.value)}
                    style={{ width: '100%', padding: '7px 10px', borderRadius: 7, border: '1px solid var(--c-border)', fontSize: 13, outline: 'none', boxSizing: 'border-box', background: 'var(--c-bg)' }}
                    placeholder="مثال: قلب، عيون..." />
                </div>

                {/* Area — dropdown from existing areas + free text */}
                <div>
                  <label style={{ fontSize: 11, color: 'var(--c-text-secondary)', fontWeight: 600, display: 'block', marginBottom: 4 }}>المنطقة</label>
                  {areaOptions.length > 0 ? (
                    <select value={newDocArea} onChange={e => setNewDocArea(e.target.value)}
                      style={{ width: '100%', padding: '7px 10px', borderRadius: 7, border: '1px solid var(--c-border)', fontSize: 13, outline: 'none', background: 'var(--c-bg)', color: newDocArea ? 'var(--c-text-primary)' : 'var(--c-text-muted)' }}>
                      <option value="">— اختر منطقة —</option>
                      {areaOptions.map(a => <option key={a} value={a}>{a}</option>)}
                    </select>
                  ) : (
                    <input value={newDocArea} onChange={e => setNewDocArea(e.target.value)}
                      style={{ width: '100%', padding: '7px 10px', borderRadius: 7, border: '1px solid var(--c-border)', fontSize: 13, outline: 'none', boxSizing: 'border-box', background: 'var(--c-bg)' }}
                      placeholder="اسم المنطقة" />
                  )}
                </div>

                {/* Pharmacy */}
                <div>
                  <label style={{ fontSize: 11, color: 'var(--c-text-secondary)', fontWeight: 600, display: 'block', marginBottom: 4 }}>الصيدلية</label>
                  <SmartSearch value={newDocPharmacy} onChange={setNewDocPharmacy}
                    suggestions={newDocPharmacySuggestions}
                    inputStyle={{ padding: '7px 10px', borderRadius: 7, border: '1px solid var(--c-border)', background: 'var(--c-bg)' }}
                    placeholder="اسم الصيدلية" />
                </div>

                {/* Class */}
                <div>
                  <label style={{ fontSize: 11, color: 'var(--c-text-secondary)', fontWeight: 600, display: 'block', marginBottom: 4 }}>الكلاس</label>
                  <input value={newDocClass} onChange={e => setNewDocClass(e.target.value)}
                    style={{ width: '100%', padding: '7px 10px', borderRadius: 7, border: '1px solid var(--c-border)', fontSize: 13, outline: 'none', boxSizing: 'border-box', background: 'var(--c-bg)' }}
                    placeholder="مثال: A, B, C" />
                </div>
              </div>

              {newDocErr && (
                <div style={{ marginTop: 10, fontSize: 12, color: 'var(--c-danger)', background: 'var(--c-danger-bg)', borderRadius: 6, padding: '6px 10px' }}>{newDocErr}</div>
              )}

              <div style={{ display: 'flex', gap: 8, marginTop: 16 }}>
                <button onClick={submitCustomDoctor} disabled={newDocSaving}
                  style={{ flex: 1, padding: '9px 0', background: 'var(--c-text-primary)', color: '#fff', border: 'none', borderRadius: 8, fontSize: 13, fontWeight: 600, cursor: 'pointer', opacity: newDocSaving ? 0.7 : 1 }}>
                  {newDocSaving ? 'جاري الحفظ...' : 'حفظ'}
                </button>
                <button onClick={() => { setShowNewDocForm(false); setNewDocErr(''); }}
                  style={{ padding: '9px 16px', background: 'var(--c-bg)', color: 'var(--c-text-secondary)', border: 'none', borderRadius: 8, fontSize: 13, cursor: 'pointer' }}>
                  إلغاء
                </button>
              </div>
            </div>
          </div>
        );
      })()}

      {/* ── Add from Survey Modal ──────────────────────────── */}
      {showAddModal && (
        <div style={overlayStyle} onClick={() => { setShowAddModal(false); setShowAreaDropdown(false); setSurveyDocSelectedAreas(new Set()); }}>
          <div style={{ ...modalStyle, maxWidth: 560, maxHeight: '85vh', display: 'flex', flexDirection: 'column' }} onClick={e => e.stopPropagation()}>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 16 }}>
              <h2 style={{ margin: 0, fontSize: 17, fontWeight: 700, display: 'flex', alignItems: 'center', gap: 6 }}><Icon name="folder" size={17} /> إضافة أطباء من السيرفي</h2>
              <button onClick={() => { setShowAddModal(false); setShowAreaDropdown(false); setSurveyDocSelectedAreas(new Set()); }} style={{ background: 'none', border: 'none', fontSize: 18, cursor: 'pointer', color: 'var(--c-text-secondary)', display: 'flex' }}><Icon name="close" size={18} /></button>
            </div>

            {/* Search + area multi-select */}
            <div style={{ display: 'flex', gap: 8, marginBottom: 12, flexWrap: 'wrap' }}>
              <input value={surveyDocSearch} onChange={e => setSurveyDocSearch(e.target.value)}
                placeholder="🔍 بحث..."
                style={{ flex: '1 1 160px', padding: '7px 12px', borderRadius: 8, border: '1.5px solid var(--c-border)', fontSize: 13, direction: 'rtl', outline: 'none' }} />
              {/* Area multi-select dropdown */}
              {(() => {
                const allAreas = [...new Set(surveyDoctors.map(d => d.areaName).filter(Boolean) as string[])].sort();
                const selectedCount = surveyDocSelectedAreas.size;
                const label = selectedCount === 0 ? 'كل المناطق' : `${selectedCount} منطقة`;
                return (
                  <div style={{ position: 'relative' }}>
                    <button onClick={() => setShowAreaDropdown(v => !v)}
                      style={{ padding: '7px 12px', borderRadius: 8, border: '1.5px solid var(--c-border)', fontSize: 13, direction: 'rtl', background: selectedCount > 0 ? 'var(--c-purple-bg)' : '#fff', color: selectedCount > 0 ? 'var(--c-purple)' : 'var(--c-text-secondary)', cursor: 'pointer', display: 'flex', alignItems: 'center', gap: 6, whiteSpace: 'nowrap' }}>
                      <Icon name="location" size={12} /> {label} <span style={{ fontSize: 10 }}>▼</span>
                    </button>
                    {showAreaDropdown && (
                      <div style={{ position: 'absolute', top: '110%', right: 0, zIndex: 999, background: '#fff', border: '1.5px solid var(--c-border)', borderRadius: 10, boxShadow: '0 4px 20px rgba(0,0,0,0.12)', minWidth: 200, maxHeight: 260, overflowY: 'auto', padding: '6px 0' }}>
                        {/* Select all / clear */}
                        <div style={{ display: 'flex', gap: 6, padding: '6px 12px 8px', borderBottom: '1px solid var(--c-border-light)' }}>
                          <button onClick={() => setSurveyDocSelectedAreas(new Set())}
                            style={{ flex: 1, padding: '4px 8px', fontSize: 11, borderRadius: 6, border: '1px solid var(--c-border)', background: 'var(--c-bg)', cursor: 'pointer', color: 'var(--c-text-secondary)' }}>
                            الكل
                          </button>
                          <button onClick={() => setSurveyDocSelectedAreas(new Set(allAreas))}
                            style={{ flex: 1, padding: '4px 8px', fontSize: 11, borderRadius: 6, border: '1px solid var(--c-border)', background: 'var(--c-bg)', cursor: 'pointer', color: 'var(--c-text-secondary)' }}>
                            تحديد الكل
                          </button>
                        </div>
                        {allAreas.map(a => (
                          <label key={a} style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '7px 14px', cursor: 'pointer', fontSize: 13, color: 'var(--c-text-primary)', direction: 'rtl' }}>
                            <input type="checkbox" checked={surveyDocSelectedAreas.has(a)}
                              onChange={() => setSurveyDocSelectedAreas(prev => {
                                const next = new Set(prev);
                                next.has(a) ? next.delete(a) : next.add(a);
                                return next;
                              })}
                              style={{ accentColor: 'var(--c-purple)', width: 14, height: 14 }} />
                            {a}
                          </label>
                        ))}
                      </div>
                    )}
                  </div>
                );
              })()}
            </div>

            {/* List */}
            <div style={{ overflowY: 'auto', flex: 1 }} onClick={() => setShowAreaDropdown(false)}>
              {surveyDocLoading ? (
                <div style={{ textAlign: 'center', color: 'var(--c-text-muted)', padding: 30 }}>جاري التحميل...</div>
              ) : (() => {
                const normQ2 = (s: string) => s.trim().toLowerCase().replace(/[أإآ]/g, 'ا').replace(/ة/g, 'ه').replace(/ى/g, 'ي');
                const sq = normQ2(surveyDocSearch);
                const filtered2 = surveyDoctors.filter(d => {
                  const matchArea = surveyDocSelectedAreas.size === 0 || surveyDocSelectedAreas.has(d.areaName ?? '');
                  if (!matchArea) return false;
                  if (!sq) return true;
                  return normQ2(d.name).includes(sq) || normQ2(d.specialty ?? '').includes(sq) || normQ2(d.areaName ?? '').includes(sq) || normQ2(d.pharmacyName ?? '').includes(sq);
                });
                if (filtered2.length === 0) return (
                  <div style={{ textAlign: 'center', color: 'var(--c-text-muted)', padding: 30 }}>لا توجد أطباء متاحون للإضافة</div>
                );
                const filteredIds = filtered2.map(d => d.id);
                return (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                    {/* Import all bar */}
                    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '8px 12px', background: 'var(--c-bg)', borderRadius: 10, border: '1px solid var(--c-border)', marginBottom: 2 }}>
                      <span style={{ fontSize: 12, color: 'var(--c-text-secondary)' }}>{filtered2.length} طبيب</span>
                      <button onClick={() => addAllToArchive(filteredIds)} disabled={importingAll}
                        style={{ padding: '5px 14px', background: 'var(--c-purple)', color: '#fff', border: 'none', borderRadius: 8, fontSize: 12, fontWeight: 700, cursor: importingAll ? 'not-allowed' : 'pointer', opacity: importingAll ? 0.7 : 1, display: 'inline-flex', alignItems: 'center', gap: 5 }}>
                        {importingAll ? <><Icon name="loading" size={12} className="icon-spin" /> جاري الاستيراد...</> : <><Icon name="import" size={12} /> استيراد الكل</>}
                      </button>
                    </div>
                    {filtered2.map(d => (
                      <div key={d.id} style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '10px 14px', borderRadius: 10, border: '1px solid var(--c-border-light)', direction: 'rtl', background: 'var(--c-bg)' }}>
                        <div style={{ flex: 1, minWidth: 0 }}>
                          <div style={{ fontSize: 13, fontWeight: 700, color: 'var(--c-text-primary)' }}>{d.name}</div>
                          <div style={{ display: 'flex', gap: 8, marginTop: 3, flexWrap: 'wrap' }}>
                            {d.specialty && <span style={{ fontSize: 11, color: 'var(--c-text-secondary)', display: 'inline-flex', alignItems: 'center', gap: 3 }}><Icon name="doctor" size={10} /> {d.specialty}</span>}
                            {d.areaName  && <span style={{ fontSize: 11, color: 'var(--c-accent)', display: 'inline-flex', alignItems: 'center', gap: 3 }}><Icon name="location" size={10} /> {d.areaName}</span>}
                            {d.pharmacyName && <span style={{ fontSize: 11, color: 'var(--c-accent)', display: 'inline-flex', alignItems: 'center', gap: 3 }}><Icon name="pharmacy" size={10} /> {d.pharmacyName}</span>}
                          </div>
                        </div>
                        <button onClick={() => addToArchive(d.id)} disabled={addingIds.has(d.id)}
                          style={{ padding: '5px 12px', background: 'var(--c-purple)', color: '#fff', border: 'none', borderRadius: 8, fontSize: 12, fontWeight: 700, cursor: 'pointer', opacity: addingIds.has(d.id) ? 0.6 : 1, flexShrink: 0, display: 'inline-flex', alignItems: 'center' }}>
                          {addingIds.has(d.id) ? '...' : <Icon name="add" size={12} />}
                        </button>
                      </div>
                    ))}
                  </div>
                );
              })()}
            </div>
          </div>
        </div>
      )}

      {/* ── Add/Edit Pharmacy Modal ───────────────────────── */}
      {pharmModal && (
        <div style={overlayStyle} onClick={() => setPharmModal(null)}>
          <div style={{ ...modalStyle, maxWidth: 420 }} onClick={e => e.stopPropagation()}>
            <h2 style={{ margin: '0 0 18px', fontSize: 17, display: 'flex', alignItems: 'center', gap: 6 }}>
              {pharmModal === 'add' ? <><Icon name="add" size={16} /> إضافة صيدلية</> : <><Icon name="edit" size={16} /> تعديل الصيدلية</>}
            </h2>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
              <label style={labelStyle}>
                اسم الصيدلية *
                <input value={pharmFName} onChange={e => setPharmFName(e.target.value)} style={inputStyle} placeholder="اسم الصيدلية" />
              </label>
              <label style={labelStyle}>
                اسم المالك
                <input value={pharmFOwner} onChange={e => setPharmFOwner(e.target.value)} style={inputStyle} placeholder="اسم صاحب الصيدلية" />
              </label>
              <label style={labelStyle}>
                رقم الهاتف
                <input value={pharmFPhone} onChange={e => setPharmFPhone(e.target.value)} style={inputStyle} placeholder="07xx xxx xxxx" dir="ltr" />
              </label>
              <label style={labelStyle}>
                العنوان / الموقع
                <input value={pharmFAddress} onChange={e => setPharmFAddress(e.target.value)} style={inputStyle} placeholder="الشارع / المنطقة التفصيلية" />
              </label>
              <label style={labelStyle}>
                المنطقة
                <input value={pharmFAreaName} onChange={e => setPharmFAreaName(e.target.value)} style={inputStyle} placeholder="اسم المنطقة" />
              </label>
            </div>
            {pharmSaveErr && (
              <div style={{ marginTop: 10, padding: '8px 12px', background: 'var(--c-danger-bg)', borderRadius: 8, color: 'var(--c-danger)', fontSize: 13, display: 'flex', alignItems: 'center', gap: 5 }}>
                <Icon name="warning" size={13} /> {pharmSaveErr}
              </div>
            )}
            <div style={{ display: 'flex', gap: 10, marginTop: 18, justifyContent: 'flex-end' }}>
              <button onClick={() => setPharmModal(null)} style={{ ...btnStyle('var(--c-text-muted)'), background: 'var(--c-bg)', color: 'var(--c-text-secondary)' }}>إلغاء</button>
              <button onClick={savePharm} disabled={pharmSaving} style={{ ...btnStyle('var(--c-success)'), opacity: pharmSaving ? 0.7 : 1, display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                {pharmSaving ? <><Icon name="loading" size={13} className="icon-spin" /> جاري الحفظ...</> : <><Icon name="checkCircle" size={13} /> حفظ</>}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Modal */}
      {modal && (
        <div style={overlayStyle} onClick={() => setModal(null)}>
          <div style={modalStyle} onClick={e => e.stopPropagation()}>
            <h2 style={{ margin: '0 0 20px', fontSize: 18 }}>{modal === 'add' ? '+ إضافة طبيب' : 'تعديل بيانات الطبيب'}</h2>
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12 }}>
              <label style={labelStyle}>
                اسم الطبيب *
                <input value={fName} onChange={e => setFName(e.target.value)} style={inputStyle} />
              </label>
              <label style={labelStyle}>
                التخصص
                <input value={fSpecialty} onChange={e => setFSpecialty(e.target.value)} style={inputStyle} />
              </label>
              <label style={labelStyle}>
                المنطقة
                <div style={{ position: 'relative' }}>
                  <input
                    type="text"
                    value={fAreaName}
                    autoComplete="off"
                    placeholder="اكتب اسم المنطقة..."
                    style={{ ...inputStyle, paddingLeft: fAreaId ? '28px' : undefined }}
                    onChange={e => {
                      const v = e.target.value;
                      setFAreaName(v); setFAreaId('');
                      if (!v.trim()) { setFAreaSugg([]); setFAreaShowSugg(false); return; }
                      const lv = v.toLowerCase();
                      const m = areas.filter(a => a.name.toLowerCase().includes(lv)).slice(0, 7);
                      setFAreaSugg(m); setFAreaShowSugg(true);
                    }}
                    onBlur={() => setTimeout(() => setFAreaShowSugg(false), 180)}
                    onFocus={() => { if (fAreaSugg.length > 0) setFAreaShowSugg(true); }}
                  />
                  {fAreaId && <Icon name="check" size={13} style={{ position: 'absolute', left: 8, top: '50%', transform: 'translateY(-50%)', color: 'var(--c-success)' }} />}
                  {!fAreaId && fAreaName.trim() && <span style={{ position: 'absolute', left: 8, top: '50%', transform: 'translateY(-50%)', fontSize: 10, color: 'var(--c-warning)', fontWeight: 600 }}>غير موجودة</span>}
                  {fAreaShowSugg && fAreaSugg.length > 0 && (
                    <div style={{ position: 'absolute', top: '100%', right: 0, left: 0, zIndex: 300, background: '#fff', border: '1px solid var(--c-border)', borderRadius: 8, boxShadow: '0 4px 16px rgba(0,0,0,0.1)', marginTop: 2, overflow: 'hidden' }}>
                      {fAreaSugg.map(a => (
                        <div key={a.id}
                          onMouseDown={() => { setFAreaId(String(a.id)); setFAreaName(a.name); setFAreaSugg([]); setFAreaShowSugg(false); }}
                          style={{ padding: '8px 12px', cursor: 'pointer', fontSize: 13, borderBottom: '1px solid var(--c-border-light)' }}
                          onMouseEnter={e => (e.currentTarget.style.background = 'var(--c-bg)')}
                          onMouseLeave={e => (e.currentTarget.style.background = '')}>
                          {a.name}
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              </label>
              <label style={labelStyle}>
                اسم الصيدلية
                <input value={fPharmacy} onChange={e => setFPharmacy(e.target.value)} style={inputStyle} />
              </label>
              <label style={labelStyle}>
                الايتم المستهدف
                <div style={{ position: 'relative' }}>
                  <input
                    type="text"
                    value={fItemName}
                    autoComplete="off"
                    placeholder="اكتب اسم الصنف..."
                    style={{ ...inputStyle, paddingLeft: fItemId ? '28px' : undefined }}
                    onChange={e => {
                      const v = e.target.value;
                      setFItemName(v); setFItemId('');
                      if (!v.trim()) { setFItemSugg([]); setFItemShowSugg(false); return; }
                      const lv = v.toLowerCase();
                      const m = items.filter(i => i.name.toLowerCase().includes(lv)).slice(0, 7);
                      setFItemSugg(m); setFItemShowSugg(true);
                    }}
                    onBlur={() => setTimeout(() => setFItemShowSugg(false), 180)}
                    onFocus={() => { if (fItemSugg.length > 0) setFItemShowSugg(true); }}
                  />
                  {fItemId && <Icon name="check" size={13} style={{ position: 'absolute', left: 8, top: '50%', transform: 'translateY(-50%)', color: 'var(--c-success)' }} />}
                  {!fItemId && fItemName.trim() && <span style={{ position: 'absolute', left: 8, top: '50%', transform: 'translateY(-50%)', fontSize: 10, color: 'var(--c-warning)', fontWeight: 600 }}>جديد</span>}
                  {fItemShowSugg && fItemSugg.length > 0 && (
                    <div style={{ position: 'absolute', top: '100%', right: 0, left: 0, zIndex: 300, background: '#fff', border: '1px solid var(--c-border)', borderRadius: 8, boxShadow: '0 4px 16px rgba(0,0,0,0.1)', marginTop: 2, overflow: 'hidden' }}>
                      {fItemSugg.map(i => (
                        <div key={i.id}
                          onMouseDown={() => { setFItemId(String(i.id)); setFItemName(i.name); setFItemSugg([]); setFItemShowSugg(false); }}
                          style={{ padding: '8px 12px', cursor: 'pointer', fontSize: 13, borderBottom: '1px solid var(--c-border-light)' }}
                          onMouseEnter={e => (e.currentTarget.style.background = 'var(--c-bg)')}
                          onMouseLeave={e => (e.currentTarget.style.background = '')}>
                          {i.name}
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              </label>
              <label style={labelStyle}>
                الحالة
                <select value={fActive ? 'true' : 'false'} onChange={e => setFActive(e.target.value === 'true')} style={inputStyle}>
                  <option value="true">نشط</option>
                  <option value="false">غير نشط</option>
                </select>
              </label>
            </div>
            <label style={{ ...labelStyle, gridColumn: 'span 2', marginTop: 8 }}>
              ملاحظات
              <textarea value={fNotes} onChange={e => setFNotes(e.target.value)} rows={3} style={{ ...inputStyle, resize: 'vertical' }} />
            </label>
            <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end', marginTop: 20 }}>
              <button onClick={() => setModal(null)} style={btnStyle('var(--c-text-muted)')}>إلغاء</button>
              <button onClick={save} disabled={saving} style={btnStyle('var(--c-accent)')}>{saving ? 'جاري الحفظ...' : 'حفظ'}</button>
            </div>
          </div>
        </div>
      )}

      {/* ── Area Pharmacy Stats Popup ──────────────────────────── */}
      {areaStatsPopup && canSeePharmNet && (
        <>
          <div onClick={() => setAreaStatsPopup(null)}
            style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.45)', zIndex: 1200 }} />
          <div onClick={e => e.stopPropagation()}
            style={{
              position: 'fixed', top: '50%', left: '50%',
              transform: 'translate(-50%,-50%)',
              background: '#fff', borderRadius: 16, border: '1px solid var(--c-border)',
              boxShadow: '0 16px 48px rgba(0,0,0,0.22)', zIndex: 1201,
              width: 'min(94vw,420px)', maxHeight: '85vh',
              display: 'flex', flexDirection: 'column', direction: 'rtl',
              overflow: 'hidden',
            }}>
            {/* Header */}
            <div style={{ padding: '14px 16px 12px', borderBottom: '1px solid var(--c-border-light)', background: 'var(--c-bg)', flexShrink: 0 }}>
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                <div>
                  <div style={{ fontSize: 13, fontWeight: 700, color: 'var(--c-text-primary)', display: 'flex', alignItems: 'center', gap: 5 }}><Icon name="pharmacy" size={13} /> إحصائية صيدليات المنطقة</div>
                  <div style={{ fontSize: 12, color: 'var(--c-text-secondary)', marginTop: 2, display: 'flex', alignItems: 'center', gap: 4 }}><Icon name="location" size={11} /> {areaStatsPopup.areaName}</div>
                </div>
                <button onClick={() => setAreaStatsPopup(null)}
                  style={{ background: 'none', border: 'none', cursor: 'pointer', color: 'var(--c-text-muted)', fontSize: 22, lineHeight: 1, padding: '0 4px', display: 'flex' }}><Icon name="close" size={20} /></button>
              </div>
              {/* Coverage bar */}
              {areaStatsPopup.total > 0 && (() => {
                const pct = Math.round(areaStatsPopup.withSales.length / areaStatsPopup.total * 100);
                const bc  = pct >= 80 ? 'var(--c-success)' : pct >= 50 ? 'var(--c-warning)' : 'var(--c-danger)';
                return (
                  <div style={{ marginTop: 10 }}>
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 5 }}>
                      <span style={{ fontSize: 11, color: 'var(--c-text-secondary)' }}>
                        نسبة الصيدليات مع مبيع: <strong style={{ color: bc }}>{areaStatsPopup.withSales.length}/{areaStatsPopup.total}</strong>
                      </span>
                      <span style={{ fontSize: 13, fontWeight: 700, color: bc }}>{pct}%</span>
                    </div>
                    <div style={{ height: 8, borderRadius: 99, background: 'var(--c-bg)', overflow: 'hidden' }}>
                      <div style={{ height: '100%', borderRadius: 99, width: `${pct}%`, background: bc, transition: 'width 0.4s ease' }} />
                    </div>
                  </div>
                );
              })()}
            </div>
            {/* Body */}
            <div style={{ overflowY: 'auto', flex: 1, padding: '12px 16px 16px' }}>
              {/* With Sales */}
              {areaStatsPopup.withSales.length > 0 && (
                <div style={{ marginBottom: 14 }}>
                  <div style={{ fontSize: 11, fontWeight: 700, color: 'var(--c-success)', marginBottom: 6, display: 'flex', alignItems: 'center', gap: 5 }}>
                    <Icon name="checkCircle" size={12} /> مع مبيع ({areaStatsPopup.withSales.length})
                  </div>
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                    {areaStatsPopup.withSales.map((n, i) => (
                      <div key={i} style={{ fontSize: 12, padding: '6px 10px', background: 'var(--c-success-bg)', borderRadius: 8, color: 'var(--c-success)', border: '1px solid var(--c-success-border)' }}>
                        <Icon name="pharmacy" size={11} style={{ verticalAlign: 'middle', marginLeft: 3 }} /> {n}
                      </div>
                    ))}
                  </div>
                </div>
              )}
              {/* Returns only */}
              {areaStatsPopup.withReturnsOnly.length > 0 && (
                <div style={{ marginBottom: 14 }}>
                  <div style={{ fontSize: 11, fontWeight: 700, color: 'var(--c-warning)', marginBottom: 6, display: 'flex', alignItems: 'center', gap: 5 }}>
                    <Icon name="refresh" size={12} /> ارجاع فقط ({areaStatsPopup.withReturnsOnly.length})
                  </div>
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                    {areaStatsPopup.withReturnsOnly.map((n, i) => (
                      <div key={i} style={{ fontSize: 12, padding: '6px 10px', background: 'var(--c-warning-bg)', borderRadius: 8, color: 'var(--c-warning)', border: '1px solid var(--c-warning-border)' }}>
                        <Icon name="pharmacy" size={11} style={{ verticalAlign: 'middle', marginLeft: 3 }} /> {n}
                      </div>
                    ))}
                  </div>
                </div>
              )}
              {/* No data */}
              {areaStatsPopup.noData.length > 0 && (
                <div>
                  <div style={{ fontSize: 11, fontWeight: 700, color: 'var(--c-danger)', marginBottom: 6, display: 'flex', alignItems: 'center', gap: 5 }}>
                    <Icon name="close" size={12} /> بدون مبيع ({areaStatsPopup.noData.length})
                  </div>
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                    {areaStatsPopup.noData.map((n, i) => (
                      <div key={i} style={{ fontSize: 12, padding: '6px 10px', background: 'var(--c-danger-bg)', borderRadius: 8, color: 'var(--c-danger)', border: '1px solid var(--c-danger-border)' }}>
                        <Icon name="pharmacy" size={11} style={{ verticalAlign: 'middle', marginLeft: 3 }} /> {n}
                      </div>
                    ))}
                  </div>
                </div>
              )}
              {areaStatsPopup.total === 0 && (
                <div style={{ textAlign: 'center', color: 'var(--c-text-muted)', padding: '24px 0', fontSize: 13 }}>
                  لا توجد صيدليات مسجلة لأطباء هذه المنطقة
                </div>
              )}
            </div>
          </div>
        </>
      )}

      {/* ── Pharmacy Net Comparison Popup ──────────────────────── */}
      {pharmComparePopup && canSeePharmNet && (
        <PharmacyComparePopup
          popup={pharmComparePopup}
          detail={pharmDetail}
          detailLoading={pharmDetailLoading}
          detailFor={pharmDetailFor}
          onClose={() => setPharmComparePopup(null)}
          onPreview={fetchPharmPreview}
          onMerge={handlePharmMerge}
          onUnmerge={handlePharmUnmerge}
          fmtDate={fmt}
        />
      )}

      {showVisitsImportModal && (
        <DoctorVisitsImportModal
          token={token ?? ''}
          initialData={visitsModalInitialData}
          onCancelPending={cancelPendingVisitsImport}
          onClose={() => { setShowVisitsImportModal(false); setVisitsModalInitialData(null); loadVisits(true); loadPharmVisits(true); }}
          onSaved={msg => {
            setVisitsImportMsg(msg);
            setPendingVisitsImport(null);
            setVisitsModalInitialData(null);
            loadVisits(true);
            loadPharmVisits(true);
            setTimeout(() => setVisitsImportMsg(''), 15000);
          }}
        />
      )}

      {/* ── ملخص كل المندوبين دفعة واحدة (زيارات أطباء/صيدليات + نسبة تغطية + تفصيل مناطق) ── */}
      {showRepsSummaryModal && (
        <div style={overlayStyle} onClick={() => setShowRepsSummaryModal(false)}>
          <div
            onClick={e => e.stopPropagation()}
            style={{
              background: '#fff', borderRadius: 16, border: '1px solid var(--c-border)',
              boxShadow: '0 16px 48px rgba(0,0,0,0.22)',
              width: repsSummaryViewMode === 'pivot' ? '95vw' : 'min(94vw, 920px)',
              maxWidth: repsSummaryViewMode === 'pivot' ? 1400 : 920,
              maxHeight: '90vh', display: 'flex', flexDirection: 'column', direction: 'rtl', overflow: 'hidden',
            }}
          >
            <div style={{ padding: '16px 20px 14px', borderBottom: '1px solid var(--c-border-light)', background: 'var(--c-bg)', flexShrink: 0, display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <Icon name="person" size={16} />
                <span style={{ fontSize: 15, fontWeight: 700, color: 'var(--c-text-primary)' }}>ملخص زيارات كل المندوبين</span>
              </div>
              <button onClick={() => setShowRepsSummaryModal(false)}
                style={{ background: 'none', border: 'none', cursor: 'pointer', color: 'var(--c-text-muted)', display: 'flex' }}>
                <Icon name="close" size={20} />
              </button>
            </div>

            <div style={{ padding: '14px 20px 20px', overflowY: 'auto', flex: 1 }}>
              {/* فلتر الشركات — شركة واحدة فقط أو الكل (اختيار شركة جديدة يستبدل السابقة) */}
              {repsSummaryCompanies.length > 1 && (
                <div style={{ marginBottom: 12 }}>
                  <div style={{ fontSize: 11, fontWeight: 600, color: 'var(--c-text-muted)', marginBottom: 6, display: 'flex', alignItems: 'center', gap: 4 }}>
                    <Icon name="navOrgStructure" size={11} /> الشركة المعروضة
                  </div>
                  <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                    <button
                      onClick={() => setRepsSummaryCompanyFilter(new Set())}
                      style={{
                        padding: '5px 14px', borderRadius: 20, fontSize: 12, fontWeight: 600, cursor: 'pointer',
                        border: `1.5px solid ${repsSummaryCompanyFilter.size === 0 ? 'var(--c-accent)' : 'var(--c-border)'}`,
                        background: repsSummaryCompanyFilter.size === 0 ? 'var(--c-accent-light)' : 'var(--c-bg)',
                        color: repsSummaryCompanyFilter.size === 0 ? 'var(--c-accent)' : 'var(--c-text-secondary)',
                      }}
                    >الكل</button>
                    {repsSummaryCompanies.map(c => {
                      const active = repsSummaryCompanyFilter.has(c.id);
                      return (
                        <button key={c.id}
                          onClick={() => setRepsSummaryCompanyFilter(active ? new Set() : new Set([c.id]))}
                          style={{
                            padding: '5px 14px', borderRadius: 20, fontSize: 12, fontWeight: 600, cursor: 'pointer',
                            border: `1.5px solid ${active ? 'var(--c-accent)' : 'var(--c-border)'}`,
                            background: active ? 'var(--c-accent-light)' : 'var(--c-bg)',
                            color: active ? 'var(--c-accent)' : 'var(--c-text-secondary)',
                          }}
                        >{c.name}</button>
                      );
                    })}
                  </div>
                </div>
              )}

              {/* شريط أدوات: شكل العرض + المقياس (محوري فقط) + تصدير */}
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 8, marginBottom: 12 }}>
                <div style={{ display: 'flex', gap: 6 }}>
                  <button onClick={() => setRepsSummaryViewMode('list')}
                    style={{ padding: '6px 14px', borderRadius: 8, border: `1.5px solid ${repsSummaryViewMode === 'list' ? 'var(--c-accent)' : 'var(--c-border)'}`, background: repsSummaryViewMode === 'list' ? 'var(--c-accent-light)' : '#fff', color: repsSummaryViewMode === 'list' ? 'var(--c-accent)' : 'var(--c-text-muted)', fontSize: 12, fontWeight: 700, cursor: 'pointer', display: 'inline-flex', alignItems: 'center', gap: 5 }}
                  ><Icon name="menu" size={12} /> قائمة</button>
                  <button onClick={() => setRepsSummaryViewMode('pivot')}
                    style={{ padding: '6px 14px', borderRadius: 8, border: `1.5px solid ${repsSummaryViewMode === 'pivot' ? 'var(--c-accent)' : 'var(--c-border)'}`, background: repsSummaryViewMode === 'pivot' ? 'var(--c-accent-light)' : '#fff', color: repsSummaryViewMode === 'pivot' ? 'var(--c-accent)' : 'var(--c-text-muted)', fontSize: 12, fontWeight: 700, cursor: 'pointer', display: 'inline-flex', alignItems: 'center', gap: 5 }}
                  ><Icon name="excel" size={12} /> جدول (يوم × مندوب)</button>
                </div>
                <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
                  {repsSummaryViewMode === 'pivot' && !isMarketer && (
                    <button onClick={() => setRepsSummaryMetric(m => m === 'doctors' ? 'pharmacies' : 'doctors')}
                      style={{ padding: '6px 14px', borderRadius: 8, border: `1.5px solid ${repsSummaryMetric === 'doctors' ? 'var(--c-accent)' : 'var(--c-success-border)'}`, background: repsSummaryMetric === 'doctors' ? 'var(--c-accent-light)' : 'var(--c-success-bg)', color: repsSummaryMetric === 'doctors' ? 'var(--c-accent)' : 'var(--c-success)', fontSize: 12, fontWeight: 700, cursor: 'pointer', display: 'inline-flex', alignItems: 'center', gap: 5 }}
                    >{repsSummaryMetric === 'doctors' ? <><Icon name="doctor" size={12} /> زيارات الأطباء</> : <><Icon name="pharmacy" size={12} /> زيارات الصيدليات</>}</button>
                  )}
                  {repsSummaryData && repsSummaryData.length > 0 && (
                    <button onClick={exportRepsSummaryToExcel}
                      style={{ padding: '6px 14px', borderRadius: 8, border: '1.5px solid var(--c-success-border)', background: 'var(--c-success-bg)', color: 'var(--c-success)', fontSize: 12, fontWeight: 700, cursor: 'pointer', display: 'inline-flex', alignItems: 'center', gap: 5 }}
                    ><Icon name="export" size={12} /> تصدير Excel</button>
                  )}
                </div>
              </div>

              {!repsSummaryLoading && repsSummaryData && (() => {
                const { cols } = getOrderedRepsSummaryColumns(repsSummaryData, repsSummaryCompanyFilter);
                const counts = new Map<string, number>();
                for (const r of cols) for (const o of (repsSummaryMetric === 'doctors' ? r.otherProvinceDoctorVisits : r.otherProvincePharmacyVisits) ?? [])
                  counts.set(o.areaName, (counts.get(o.areaName) ?? 0) + o.count);
                return <OtherProvinceNote rows={[...counts].map(([areaName, count]) => ({ areaName, count })).sort((a, b) => b.count - a.count)} />;
              })()}
              {repsSummaryLoading ? (
                <div style={{ textAlign: 'center', padding: '50px 0', color: 'var(--c-text-muted)', fontSize: 13 }}>
                  <Icon name="loading" size={20} className="icon-spin" /><div style={{ marginTop: 8 }}>جاري التحميل...</div>
                </div>
              ) : !repsSummaryData || repsSummaryData.length === 0 ? (
                <div style={{ textAlign: 'center', padding: '50px 0', color: 'var(--c-text-muted)', fontSize: 13 }}>لا يوجد مندوبون لعرضهم</div>
              ) : (() => {
                const { cols, spans } = getOrderedRepsSummaryColumns(repsSummaryData, repsSummaryCompanyFilter);
                if (cols.length === 0) {
                  return <div style={{ textAlign: 'center', padding: '50px 0', color: 'var(--c-text-muted)', fontSize: 13 }}>لا يوجد مندوبون ضمن الشركات المحددة</div>;
                }

                // تصميم رسمي صافٍ (مطابق لجداول التحليل الشامل: «صافي المبيع —
                // محافظة × شركة» وجدول «مذخر × مندوب»): أبيض/أسود/رمادي فقط، بلا
                // تدرّجات ألوان ولا شارات شركة ملوَّنة — حدود رفيعة كاملة كجدول
                // دفتر. نسبة التغطية وحدها تبقى مُلوَّنة لأنها مؤشّر حالة فعلي
                // (كالقيمة السالبة في الجداول الأخرى)، لا زخرفة.
                const listBorder = '1px solid #cbd5e1';
                const listTh: React.CSSProperties = { padding: '9px 10px', background: '#f1f5f9', color: '#111827', fontWeight: 700, border: listBorder, position: 'sticky', top: 0, zIndex: 1 };
                const listTd: React.CSSProperties = { padding: '8px 10px', textAlign: 'center', color: '#111827', border: listBorder };

                if (repsSummaryViewMode === 'list') return (
                  <div style={{ maxHeight: '60vh', overflowY: 'auto', border: '1px solid #94a3b8' }}>
                    <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 13 }}>
                      <thead>
                        <tr>
                          {(isMarketer ? ['#', 'المندوب', 'زيارات الصيدليات', ''] : ['#', 'المندوب', 'زيارات الأطباء', 'زيارات الصيدليات', 'نسبة التغطية', '']).map((h, hi) => (
                            <th key={hi} style={{
                              ...listTh,
                              textAlign: hi === 1 ? 'right' : 'center',
                              width: hi === 0 ? 34 : h === '' ? 30 : undefined,
                            }}>{h}</th>
                          ))}
                        </tr>
                      </thead>
                      <tbody>
                        {cols.map((r, i) => {
                          const isExpanded = expandedRepsSummaryUserId === r.userId;
                          const covColor = (p: number) => p >= 100 ? '#047857' : p >= 60 ? '#1e40af' : '#b91c1c';
                          const covBg = (p: number) => p >= 100 ? 'rgba(16, 185, 129, 0.14)' : p >= 60 ? 'rgba(59, 130, 246, 0.12)' : 'rgba(239, 68, 68, 0.14)';
                          // تغطية بقسمين داخل نفس الخانة: أطباء (من 140) ثم صيدليات (من 200)
                          const covParts = [
                            { label: 'أطباء', pct: r.doctorCoveragePct ?? r.coveragePct, done: r.doctorVisitCount, target: r.doctorTarget ?? 140 },
                            { label: 'صيدليات', pct: r.pharmacyCoveragePct ?? 0, done: r.pharmacyVisitCount, target: r.pharmacyTarget ?? 200 },
                          ];
                          const rowBg = i % 2 === 0 ? '#fff' : '#f8fafc';
                          return (
                            <Fragment key={r.userId}>
                              <tr onClick={() => setExpandedRepsSummaryUserId(isExpanded ? null : r.userId)} style={{ cursor: 'pointer' }}>
                                <td style={{ ...listTd, background: rowBg, color: '#64748b' }}>{i + 1}</td>
                                <td style={{ ...listTd, textAlign: 'right', fontWeight: 700, background: rowBg }}>
                                  {r.name}
                                  {r.company && <span style={{ marginRight: 6, fontSize: 10, fontWeight: 700, background: '#f1f5f9', color: '#334155', border: listBorder, borderRadius: 4, padding: '1px 8px' }}>{r.company.name}</span>}
                                  {r.provinceName && <div style={{ fontSize: 10.5, fontWeight: 500, color: '#94a3b8', marginTop: 2 }}>{r.provinceName}</div>}
                                </td>
                                {!isMarketer && <td style={{ ...listTd, fontWeight: 700, background: rowBg }}>{r.doctorVisitCount || ''}</td>}
                                <td style={{ ...listTd, fontWeight: 700, background: rowBg }}>{r.pharmacyVisitCount || ''}</td>
                                {!isMarketer && (
                                  <td style={{ ...listTd, background: rowBg, padding: '6px 8px' }}>
                                    <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 6 }}>
                                      {covParts.map(c => (
                                        <div key={c.label} style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 2 }}>
                                          <span style={{ fontSize: 9.5, color: '#64748b', fontWeight: 600 }}>{c.label}</span>
                                          <span style={{ background: covBg(c.pct), color: covColor(c.pct), borderRadius: 4, padding: '1px 8px', fontWeight: 800, fontSize: 12 }}>{c.pct}%</span>
                                          <span style={{ fontSize: 9.5, color: '#94a3b8' }}>{c.done}/{c.target}</span>
                                        </div>
                                      ))}
                                    </div>
                                  </td>
                                )}
                                <td style={{ ...listTd, color: '#94a3b8', fontSize: 11, background: rowBg }}>{isExpanded ? '▲' : '▼'}</td>
                              </tr>
                              {isExpanded && (
                                <tr>
                                  <td colSpan={isMarketer ? 4 : 6} style={{ ...listTd, background: '#f8fafc', padding: '10px 16px', textAlign: 'right' }}>
                                    {r.areas.length === 0 ? (
                                      <span style={{ color: '#94a3b8', fontSize: 12 }}>لا توجد زيارات مسجَّلة لهذا المندوب</span>
                                    ) : (
                                      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
                                        {r.areas.map((a, ai) => (
                                          <span key={ai} style={{ background: '#fff', border: listBorder, borderRadius: 4, padding: '5px 10px', fontSize: 12, display: 'inline-flex', alignItems: 'center', gap: 8 }}>
                                            <strong style={{ color: '#111827' }}>{a.areaName}</strong>
                                            {!isMarketer && <span style={{ color: '#111827', fontWeight: 700, display: 'inline-flex', alignItems: 'center', gap: 3 }}><Icon name="doctor" size={10} /> {a.doctorVisitCount}</span>}
                                            <span style={{ color: '#111827', fontWeight: 700, display: 'inline-flex', alignItems: 'center', gap: 3 }}><Icon name="pharmacy" size={10} /> {a.pharmacyVisitCount}</span>
                                            {!isMarketer && a.totalDoctors > 0 && <span style={{ color: '#64748b', fontSize: 11 }}>({a.visitedDoctors}/{a.totalDoctors} تغطية)</span>}
                                          </span>
                                        ))}
                                      </div>
                                    )}
                                  </td>
                                </tr>
                              )}
                            </Fragment>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                );

                const { rows, colTotals, grandTotal } = buildRepsDayPivot(cols, repsSummaryMetric);
                // نفس التصميم الرسمي أعلاه: رأس رمادي ثابت بلا تدرّجات، حدود كاملة،
                // ومجموعات الشركات تتمايز بظلّين رماديين فقط (كجدول «مذخر × مندوب»).
                const pivotTh: React.CSSProperties = { padding: '8px 10px', background: '#f1f5f9', color: '#111827', textAlign: 'center', position: 'sticky', zIndex: 2, whiteSpace: 'nowrap', fontWeight: 700, border: listBorder };
                const pivotTd: React.CSSProperties = { padding: '7px 6px', textAlign: 'center', whiteSpace: 'nowrap', color: '#111827', border: listBorder };
                // خط أصغر + التفاف سطرين بدل عمود عريض واحد لكل اسم مندوب — عند
                // اختيار شركة واحدة، أو حين لا توجد أصلاً أكثر من مجموعة شركة
                // واحدة بالبيانات (مثل حساب مدير الشركة: شركته فقط/بدون شركة،
                // فزر فلتر الشركات لا يظهر أصلاً ولا تُختار شركة يدوياً). عند
                // تعدد الشركات فعلاً («الكل») يبقى الخط الأصلي — عدد المندوبين
                // هناك قد يتجاوز ما يسع الشاشة أياً كان حجم الخط، فلا فائدة من
                // التصغير، ويبقى الخط الأصلي أوضح للقراءة.
                const isSingleCompanyPivot = repsSummaryCompanyFilter.size > 0 || spans.length <= 1;
                const pivotRepTh: React.CSSProperties = isSingleCompanyPivot
                  ? {
                      ...pivotTh, top: 34, fontSize: 10, fontWeight: 600, lineHeight: 1.25,
                      whiteSpace: 'normal', wordBreak: 'break-word', padding: '6px 3px', maxWidth: 74,
                    }
                  : { ...pivotTh, top: 34 };
                return (
                  <div style={{ maxHeight: '68vh', overflow: 'auto', border: '1px solid #94a3b8' }}>
                    <table style={{ borderCollapse: 'collapse', fontSize: 12.5, width: isSingleCompanyPivot ? '100%' : undefined }}>
                      <thead>
                        <tr>
                          <th rowSpan={2} style={{ ...pivotTh, textAlign: 'right', top: 0, right: 0, zIndex: 3 }}>اليوم</th>
                          {spans.map((s, si) => (
                            <th key={s.company + s.start} colSpan={s.count} style={{ ...pivotTh, top: 0, height: 34, boxSizing: 'border-box', background: si % 2 === 0 ? '#f1f5f9' : '#e2e8f0', fontSize: 11.5 }}>{s.company}</th>
                          ))}
                          <th rowSpan={2} style={{ ...pivotTh, top: 0 }}>الإجمالي</th>
                        </tr>
                        <tr>
                          {cols.map(c => (
                            <th key={c.userId} style={pivotRepTh}>{c.name}</th>
                          ))}
                        </tr>
                      </thead>
                      <tbody>
                        {rows.map((row, ri) => (
                          <tr key={row.name}>
                            <td style={{ ...pivotTd, textAlign: 'right', fontWeight: 700, position: 'sticky', right: 0, background: ri % 2 === 0 ? '#fff' : '#f8fafc' }}>
                              {row.name}
                              {row.weekday && <div style={{ fontSize: 10, fontWeight: 400, color: '#64748b' }}>{row.weekday}</div>}
                            </td>
                            {row.cells.map((c, ci) => (
                              <td key={ci} style={{ ...pivotTd, background: ri % 2 === 0 ? '#fff' : '#f8fafc', fontWeight: c > 0 ? 700 : 400 }}>{c > 0 ? c : ''}</td>
                            ))}
                            <td style={{ ...pivotTd, fontWeight: 800, background: '#f8fafc' }}>{row.total}</td>
                          </tr>
                        ))}
                        <tr>
                          <td style={{ ...pivotTd, textAlign: 'right', fontWeight: 800, position: 'sticky', right: 0, background: '#f1f5f9' }}>الإجمالي الكلي</td>
                          {colTotals.map((c, ci) => (
                            <td key={ci} style={{ ...pivotTd, fontWeight: 800, background: '#f1f5f9' }}>{c || ''}</td>
                          ))}
                          <td style={{ ...pivotTd, fontWeight: 900, background: '#e2e8f0' }}>{grandTotal}</td>
                        </tr>
                      </tbody>
                    </table>
                  </div>
                );
              })()}
            </div>
          </div>
        </div>
      )}

      {visitsImportMsg && (() => {
        // الأخطاء (⚠️) كانت تظهر بلون النجاح وعلامة ✓ — فشل دوفايد 403 بدا كأنه نجح (2026-12-12)
        const isErr = visitsImportMsg.startsWith('⚠️');
        const tone = isErr ? 'danger' : 'success';
        return (
          <div style={{
            position: 'fixed', bottom: 20, insetInlineStart: 20, zIndex: 10001, maxWidth: 380,
            background: `var(--c-${tone}-bg)`, border: `1px solid var(--c-${tone}-border)`, borderRadius: 10, padding: '10px 14px',
            color: `var(--c-${tone})`, fontSize: 12.5, whiteSpace: 'pre-line', boxShadow: '0 8px 24px rgba(0,0,0,0.15)',
          }}>
            {!isErr && <Icon name="checkCircle" size={13} style={{ verticalAlign: 'middle', marginLeft: 4 }} />} {visitsImportMsg}
          </div>
        );
      })()}
    </div>
  );
}

// ── Styles ────────────────────────────────────────────────────
const btnStyle = (bg: string) => ({
  background: bg, color: '#fff', border: 'none', borderRadius: 8,
  padding: '8px 18px', cursor: 'pointer', fontWeight: 600, fontSize: 14,
});
const btnSmall = (bg: string) => ({
  background: bg, color: '#fff', border: 'none', borderRadius: 6,
  padding: '4px 10px', cursor: 'pointer', fontSize: 12,
});
const inputStyle: React.CSSProperties = {
  width: '100%', padding: '8px 10px', border: '1px solid var(--c-border)', borderRadius: 8,
  fontSize: 14, boxSizing: 'border-box', direction: 'rtl',
};
const labelStyle: React.CSSProperties = { display: 'flex', flexDirection: 'column', gap: 4, fontSize: 13, fontWeight: 600, color: 'var(--c-text-secondary)' };
const tableStyle: React.CSSProperties = { width: '100%', borderCollapse: 'collapse', fontSize: 14 };
const thStyle: React.CSSProperties    = { textAlign: 'right', padding: '10px 12px', fontWeight: 700, fontSize: 13, color: 'var(--c-text-secondary)', borderBottom: '2px solid var(--c-border)' };
const tdStyle: React.CSSProperties    = { padding: '10px 12px', color: 'var(--c-text-primary)', verticalAlign: 'middle' };
const alertStyle: React.CSSProperties = { background: 'var(--c-danger-bg)', color: 'var(--c-danger)', border: '1px solid var(--c-danger-border)', borderRadius: 8, padding: '10px 14px', marginBottom: 16 };
const overlayStyle: React.CSSProperties = { position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.45)', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 1000 };
const modalStyle: React.CSSProperties   = { background: '#fff', borderRadius: 12, padding: 28, width: '90%', maxWidth: 620, maxHeight: '90vh', overflowY: 'auto', direction: 'rtl' };
