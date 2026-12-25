import { useState, useEffect, useCallback, useMemo, useRef, Fragment } from 'react';
import * as XLSX from 'xlsx';
import RepFieldSurveyAdmin from './RepFieldSurveyAdmin';
import {
  buildHeaderMap as buildSharedHeaderMap,
  detectDocField, detectPharmaField, normalizeHdr,
} from '../../lib/surveySheet';
import SurveySyncPanel from '../../components/SurveySyncPanel';

import { useSuperAdmin } from '../../context/SuperAdminContext';
import { parseExcelFile } from '../../services/excelParser';

// خانة «إظهار المعطَّلين»: «حذف» صار تعطيلاً لا محواً — الصف يبقى بكل زياراته
// وروابطه ويختفي من القوائم فقط. هذه هي الشاشة الوحيدة التي تُظهره ثانيةً
// وتتيح إرجاعه، فبدونها يبدو الحذف نهائياً وهو ليس كذلك.
function InactiveToggle({ on, onChange }: { on: boolean; onChange: (v: boolean) => void }) {
  return (
    <label style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 12.5, color: '#64748b', cursor: 'pointer', whiteSpace: 'nowrap' }}>
      <input type="checkbox" checked={on} onChange={e => onChange(e.target.checked)} />
      إظهار المعطَّلين
    </label>
  );
}
const inactiveRowStyle: React.CSSProperties = { background: '#fef2f2', opacity: 0.75 };

// ── Types ────────────────────────────────────────────────────
interface DocImportRow { name: string; specialty: string; areaName: string; pharmacyName: string; className: string; zoneName: string; phone: string; notes: string; }
type DocClassifyRow = DocImportRow & { rowKey?: string; matchedDoctorId?: number | null };
interface DocMatchSuggestion { id: number; name: string; score: number; areaName?: string | null; specialty?: string | null; pharmacyName?: string | null; }
interface DocMatchResolved { raw: string; key: string; status: 'linked' | 'exact'; doctor: { id: number; name: string } | null; }
interface DocMatchPending { raw: string; key: string; areaName?: string; specialty?: string; pharmacyName?: string; suggestions: DocMatchSuggestion[]; }
interface DocMatchUnrelated { raw: string; key: string; }
interface DocClassification { resolved: DocMatchResolved[]; pending: DocMatchPending[]; unrelated: DocMatchUnrelated[]; }
interface PharmaImportRow { name: string; ownerName: string; pharmacyName: string; phone: string; address: string; areaName: string; notes: string; }
interface Survey {
  id: number; name: string; description?: string; isActive: boolean;
  surveyType: string;
  createdAt: string;
  _count?: { doctors: number; pharmacies: number };
}
interface DrugEntry {
  id: number; surveyId: number;
  brandName: string; scientificName?: string; company?: string; dosageForm?: string; packaging?: string | null;
  priceOfficeToWholesaler?: number | null;
  priceWholesalerToPharmacy?: number | null;
  pricePharmacyToPatient?: number | null;
  notes?: string;
}
interface SurveyDoctor {
  id: number; surveyId: number; name: string; specialty?: string; areaName?: string;
  pharmacyName?: string; className?: string; zoneName?: string; phone?: string; notes?: string;
  isActive?: boolean;
  lastEditedAt?: string; lastEditedBy?: { username: string; displayName?: string };
}
interface SurveyPharmacy {
  id: number; surveyId: number; name: string; ownerName?: string; pharmacyName?: string; phone?: string;
  address?: string; areaName?: string; notes?: string;
  isActive?: boolean;
  lastEditedAt?: string; lastEditedBy?: { username: string; displayName?: string };
}
interface PharmaSuggestionMember {
  id: number; name: string; areaName?: string | null; ownerName?: string | null; phone?: string | null; doctorCount: number; exact?: boolean;
}
interface PharmaMergeSuggestion { suggestedKeepId: number; members: PharmaSuggestionMember[]; }
interface PharmaNameCleanupChange { id: number; oldName: string; newName: string; areaName?: string | null; }
interface VisibilityUser {
  id: number; username: string; displayName?: string; role: string; officeId?: number; hidden: boolean;
}
interface AreaBucket { areaName: string; count: number; }
interface Coverage {
  total: number;
  visibleToSomeone: number;
  noArea: { count: number; sample: { id: number; name: string }[] };
  notInCatalog:  AreaBucket[];
  unassignedAll: AreaBucket[];
  target: { userId: number; name: string; role: string; visible: number; outOfScope: AreaBucket[] } | null;
  users: { id: number; name: string; role: string }[];
}
interface VisibilityOffice { id: number; name: string; hidden: boolean; }
interface EditLog {
  id: number; entryType: string; entryId: number; action: string;
  oldData?: string; newData?: string; editedAt: string;
  editedBy?: { username: string; displayName?: string };
}

// ── Smart Excel column detection ──────────────────────────────
// الخرائط والكشف في src/lib/surveySheet.ts — مصدر واحد يخدم هذا الاستيراد
// وتصدير/رفع ملف مراجعة السيرفي معاً.
type DocField   = keyof DocImportRow;
type PharmaField = keyof PharmaImportRow;

function buildDocHeaderMap(row: Record<string,unknown>): Record<string, DocField> {
  return buildSharedHeaderMap('doctor', Object.keys(row)) as Record<string, DocField>;
}
function buildPharmaHeaderMap(row: Record<string,unknown>): Record<string, PharmaField> {
  return buildSharedHeaderMap('pharmacy', Object.keys(row)) as Record<string, PharmaField>;
}
function smartMapDocRow(row: Record<string,unknown>, headerMap: Record<string, DocField>): DocImportRow {
  const r: DocImportRow = { name:'', specialty:'', areaName:'', pharmacyName:'', className:'', zoneName:'', phone:'', notes:'' };
  for (const [header, field] of Object.entries(headerMap)) {
    const v = row[header];
    if (v != null && v !== '') r[field] = String(v).trim();
  }
  return r;
}
function smartMapPharmaRow(row: Record<string,unknown>, headerMap: Record<string, PharmaField>): PharmaImportRow {
  const r: PharmaImportRow = { name:'', ownerName:'', pharmacyName:'', phone:'', address:'', areaName:'', notes:'' };
  for (const [header, field] of Object.entries(headerMap)) {
    const v = row[header];
    if (v != null && v !== '') r[field] = String(v).trim();
  }
  return r;
}
function downloadTemplate(type: 'doctors' | 'pharmacies') {
  const [headers, example] = type === 'doctors'
    ? [['اسم الطبيب','الاختصاص','المنطقة','اسم الصيدلية','الكلاس','الزون','الهاتف','ملاحظات'], ['د. أحمد محمد','قلبية','الكرخ','صيدلية النور','A','Z1','07701234567','']]
    : [['اسم الصيدلية','صاحب الصيدلية','الصيدلية','الهاتف','العنوان','المنطقة','ملاحظات'], ['صيدلية النور','أحمد علي','مجموعة الرافدين','07701234567','شارع السعدون','الرصافة','']];
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([headers, example]), type === 'doctors' ? 'أطباء' : 'صيدليات');
  XLSX.writeFile(wb, type === 'doctors' ? 'نموذج_أطباء.xlsx' : 'نموذج_صيدليات.xlsx');
}

// ── Drug price smart Excel detection ─────────────────────────
type DrugField = 'brandName' | 'scientificName' | 'dosageForm' | 'company' | 'packaging' | 'priceOfficeToWholesaler' | 'priceWholesalerToPharmacy' | 'pricePharmacyToPatient' | 'notes';

const DRUG_FIELD_KEYWORDS: Array<[DrugField, string[]]> = [
  ['scientificName',           ['الاسم العلمي','الاسم الدوائي','اسم علمي','اسم دوائي','scientific name','scientificname','scientific','generic name','generic','chemical name']],
  ['brandName',                ['الاسم التجاري','اسم الايتم','اسم الدواء','الايتم','الاسم','brand name','brand','drug name','item','name','drug']],
  ['dosageForm',               ['الشكل الدوائي','الشكل','شكل','dosage form','form','dosageform','الصيغه','الصيغة','صيغه']],
  ['packaging',                ['التعبئة','تعبئة','العبوة','عبوة','التغليف','تغليف','packaging','pack','package','packing']],
  ['company',                  ['اسم الشركه','اسم المصنع','الشركه','المصنع','الشركة','المصنعة','company','manufacturer','manuf','الوكيل','الموزع']],
  ['priceOfficeToWholesaler',  ['سعر بيع المكتب','سعر المكتب','ثمن المكتب','مكتب→مستودع','مكتب-مستودع','سعر الوكيل','office','office to wholesaler','office wholesaler','مكتب','p1','price1','price 1','السعر الاول','السعر ١','سعر 1']],
  ['priceWholesalerToPharmacy',['سعر بيع المذخر','سعر المذخر','سعر بيع المستودع','سعر المستودع','ثمن المستودع','مستودع→صيدليه','مستودع-صيدليه','مستودع→صيدلية','مذخر','مستودع','wholesaler','wholesaler to pharmacy','wholesale','جمله','جملة','p2','price2','price 2','السعر الثاني','السعر ٢','سعر 2']],
  ['pricePharmacyToPatient',   ['سعر بيع الصيدليه','سعر الصيدليه','سعر بيع الصيدلية','سعر الصيدلية','ثمن الصيدلية','صيدليه→مريض','مفرق','سعر المفرق','للمريض','صيدلية','صيدليه','pharmacy','pharmacy to patient','patient','retail','p3','price3','price 3','السعر الثالث','السعر ٣','سعر 3']],
  ['notes',                    ['ملاحظات','ملاحظه','ملاحظة','notes','note','remarks','تعليق']],
];

// Convert any price-like value to number (handles comma-decimal, Arabic digits, currency symbols)
function parsePrice(v: unknown): number | null {
  if (v == null || v === '') return null;
  if (typeof v === 'number') return isNaN(v) ? null : v;
  let s = String(v).trim()
    // Arabic-Indic digits → Western
    .replace(/[٠١٢٣٤٥٦٧٨٩]/g, (d) => String('٠١٢٣٤٥٦٧٨٩'.indexOf(d)))
    // Remove currency symbols, spaces, Arabic letters
    .replace(/[^\d,.\ \-]/g, '').trim();
  // If comma appears before 1-2 digits at end: treat as decimal separator
  s = s.replace(/,(\d{1,2})$/, '.$1');
  // Remove remaining commas (thousands separators)
  s = s.replace(/,/g, '');
  const n = Number(s);
  return isNaN(n) ? null : n;
}

function detectDrugField(header: string): DrugField | null {
  const h = normalizeHdr(header);
  for (const [field, kws] of DRUG_FIELD_KEYWORDS) {
    for (const kw of kws) {
      const nkw = normalizeHdr(kw);
      if (h === nkw || h.includes(nkw) || nkw.includes(h)) return field;
    }
  }
  return null;
}
function buildDrugHeaderMap(
  firstRow: Record<string,unknown>,
  allRows?: Record<string,unknown>[],
): Record<string, DrugField> {
  const map: Record<string, DrugField> = {};
  const used = new Set<DrugField>();
  for (const header of Object.keys(firstRow)) {
    const field = detectDrugField(header);
    if (field && !used.has(field)) { map[header] = field; used.add(field); }
  }
  // Numeric fallback: if price fields not found by keywords, auto-detect numeric columns
  const priceFields: DrugField[] = ['priceOfficeToWholesaler','priceWholesalerToPharmacy','pricePharmacyToPatient'];
  const missingPrices = priceFields.filter(f => !used.has(f));
  if (missingPrices.length > 0 && allRows && allRows.length > 0) {
    const unmapped = Object.keys(firstRow).filter(h => !map[h]);
    const sample = allRows.slice(0, Math.min(20, allRows.length));
    const numericCols = unmapped.filter(h => {
      const vals = sample.map(r => r[h]).filter(v => v != null && v !== '');
      if (!vals.length) return false;
      const numCount = vals.filter(v => parsePrice(v) !== null).length;
      return numCount / vals.length >= 0.5;
    });
    for (let i = 0; i < Math.min(missingPrices.length, numericCols.length); i++) {
      map[numericCols[i]] = missingPrices[i];
      used.add(missingPrices[i]);
    }
  }
  return map;
}
function smartMapDrugRow(row: Record<string,unknown>, headerMap: Record<string, DrugField>): Partial<Record<DrugField, string | number | null>> {
  const r: Partial<Record<DrugField, string | number | null>> = {};
  for (const [header, field] of Object.entries(headerMap)) {
    const v = row[header];
    if (v == null || v === '') continue;
    if (['priceOfficeToWholesaler','priceWholesalerToPharmacy','pricePharmacyToPatient'].includes(field)) {
      r[field] = parsePrice(v);
    } else {
      r[field] = String(v).trim();
    }
  }
  return r;
}

// ── Small helpers ─────────────────────────────────────────────
const actionColor: Record<string,string> = { create: '#10b981', update: '#f59e0b', delete: '#ef4444', create_external: '#6366f1' };
const actionLabel: Record<string,string> = { create: 'أضاف', update: 'عدّل', delete: 'حذف', create_external: 'أضاف خارجياً' };

function Badge({ text, color }: { text: string; color: string }) {
  return (
    <span style={{
      background: `${color}18`, color, border: `1px solid ${color}40`,
      borderRadius: 6, padding: '2px 8px', fontSize: 11, fontWeight: 700,
    }}>{text}</span>
  );
}

function Spinner() {
  return (
    <div style={{ display: 'flex', justifyContent: 'center', padding: 40 }}>
      <div style={{ width: 28, height: 28, borderRadius: '50%', border: '3px solid #e2e8f0', borderTopColor: '#6366f1', animation: 'spin .6s linear infinite' }} />
      <style>{`@keyframes spin{to{transform:rotate(360deg)}}`}</style>
    </div>
  );
}

function ModalOverlay({ children, onClose }: { children: React.ReactNode; onClose: () => void }) {
  return (
    <div onClick={onClose} style={{
      position: 'fixed', inset: 0, zIndex: 1000, background: 'rgba(0,0,0,0.45)',
      display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 16,
    }}>
      <div onClick={e => e.stopPropagation()} style={{
        background: '#fff', borderRadius: 16, padding: 24, width: '100%', maxWidth: 500,
        maxHeight: '90vh', overflowY: 'auto', boxShadow: '0 20px 60px rgba(0,0,0,0.3)',
      }}>
        {children}
      </div>
    </div>
  );
}

// ── Main Component ────────────────────────────────────────────
/** المناطق لا تُنشأ من ملفات الاستيراد: أسماء تبقى غير مرئية للفرق حتى تُضاف من صفحة المناطق */
function warnUnknownAreas(names: Set<string>) {
  if (names.size) alert(`⚠️ ${names.size} منطقة غير موجودة في صفحة المناطق. حُفظت السجلات، ولا تظهر للفرق حتى تضيف المنطقة أو تصحّح اسمها:\n\n${[...names].slice(0, 40).join('، ')}${names.size > 40 ? '…' : ''}`);
}

export default function MasterSurveyPage() {
  const { token } = useSuperAdmin();
  const H = useCallback(() => ({ Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }), [token]);

  const [surveys,        setSurveys]        = useState<Survey[]>([]);
  const [loading,        setLoading]        = useState(true);
  const [apiError,       setApiError]       = useState<string | null>(null);
  const [selectedSurvey, setSelectedSurvey] = useState<(Survey & { doctors: SurveyDoctor[]; pharmacies: SurveyPharmacy[]; drugEntries?: DrugEntry[] }) | null>(null);
  const [tab,            setTab]            = useState<'doctors' | 'pharmacies' | 'sync' | 'drug_prices' | 'visibility' | 'logs'>('doctors');
  // الصفوف المعطَّلة مستبعَدة افتراضياً حتى هنا كي يطابق العدد ما يراه
  // المستخدمون فعلاً؛ هذه الخانة هي المدخل الوحيد لمراجعتها وإرجاعها.
  const [showInactive,   setShowInactive]   = useState(false);
  // سيرفي المندوبين (سيرفي المندوب الميداني) — جدول منفصل، معزول عن السيرفيات أعلاه
  const [showRepField,   setShowRepField]   = useState(false);
  const [repFieldStats,  setRepFieldStats]  = useState<{ doctors: number; pharmacies: number; reps: number } | null>(null);

  // modals
  const [showSurveyForm,   setShowSurveyForm]   = useState(false);
  const [editingSurvey,    setEditingSurvey]     = useState<Survey | null>(null);
  const [showDocForm,      setShowDocForm]       = useState(false);
  const [editingDoc,       setEditingDoc]        = useState<SurveyDoctor | null>(null);
  const [showPharmaForm,   setShowPharmaForm]    = useState(false);
  const [editingPharma,    setEditingPharma]     = useState<SurveyPharmacy | null>(null);
  const [showMergePharma,  setShowMergePharma]   = useState(false);
  const [merging,          setMerging]           = useState(false);
  const [showMergeSuggestions,     setShowMergeSuggestions]     = useState(false);
  const [pharmaSuggestions,        setPharmaSuggestions]        = useState<PharmaMergeSuggestion[]>([]);
  const [pharmaSuggestionsLoading, setPharmaSuggestionsLoading] = useState(false);
  const [pharmaAutoMerged,         setPharmaAutoMerged]         = useState(0);
  const [ignoredSuggestionKeys,    setIgnoredSuggestionKeys]    = useState<Set<string>>(new Set());
  const [suggestionKeep,           setSuggestionKeep]           = useState<Record<string, number>>({});
  const [suggestionMergeSelection, setSuggestionMergeSelection] = useState<Record<string, Set<number>>>({});
  const [expandedPharmaIds,        setExpandedPharmaIds]        = useState<Set<number>>(new Set());
  const [showNameCleanup,          setShowNameCleanup]          = useState(false);
  const [nameCleanupChanges,       setNameCleanupChanges]       = useState<PharmaNameCleanupChange[]>([]);
  const [nameCleanupLoading,       setNameCleanupLoading]       = useState(false);
  const [nameCleanupSelected,      setNameCleanupSelected]      = useState<Set<number>>(new Set());
  const [nameCleanupApplying,      setNameCleanupApplying]      = useState(false);
  const [nameCleanupProgress,      setNameCleanupProgress]      = useState<{ done: number; total: number } | null>(null);

  // visibility
  const [visUsers,   setVisUsers]   = useState<VisibilityUser[]>([]);
  const [visOffices, setVisOffices] = useState<VisibilityOffice[]>([]);
  const [visLoading, setVisLoading] = useState(false);

  // logs
  const [logs,       setLogs]       = useState<EditLog[]>([]);
  const [logsLoading, setLogsLoading] = useState(false);

  // doctor search filter
  const [docSearch, setDocSearch] = useState('');
  // pharmacy search filter
  const [pharmaSearch, setPharmaSearch] = useState('');
  // pharmacy multi-select (for merge)
  const [selectedPharmaIds, setSelectedPharmaIds] = useState<Set<number>>(new Set());
  const [fillingFromDoctors, setFillingFromDoctors] = useState(false);

  // فحص الظهور (لماذا يقلّ العدد عند المستخدمين)
  const [coverage,        setCoverage]        = useState<Coverage | null>(null);
  const [coverageLoading, setCoverageLoading] = useState(false);
  const [coverageUserId,  setCoverageUserId]  = useState<number | ''>('');
  const [showCoverage,    setShowCoverage]    = useState(false);

  // excel import
  const [importDoctorsPreview, setImportDoctorsPreview] = useState<DocClassifyRow[]>([]);
  const [showDoctorsImport,    setShowDoctorsImport]    = useState(false);
  const [docClassification,    setDocClassification]    = useState<DocClassification | null>(null);
  const [docMatchChoice,       setDocMatchChoice]        = useState<Record<string, number | 'new'>>({});
  const [classifyingDocs,      setClassifyingDocs]       = useState(false);
  const [importPharmasPreview, setImportPharmasPreview] = useState<PharmaImportRow[]>([]);
  const [showPharmasImport,    setShowPharmasImport]    = useState(false);

  // drug entries state
  const [drugEntries,          setDrugEntries]          = useState<DrugEntry[]>([]);
  const [drugEntriesLoading,   setDrugEntriesLoading]   = useState(false);
  const [drugEntriesTotal,     setDrugEntriesTotal]     = useState(0);
  const [drugEntriesPage,      setDrugEntriesPage]      = useState(1);
  const [drugEntriesPages,     setDrugEntriesPages]     = useState(1);
  const [showDrugEntryForm,    setShowDrugEntryForm]    = useState(false);
  const [editingDrugEntry,     setEditingDrugEntry]     = useState<DrugEntry | null>(null);
  const [drugEntrySearch,      setDrugEntrySearch]      = useState('');
  const [importDrugPreview,    setImportDrugPreview]    = useState<Partial<DrugEntry>[]>([]);
  const [showDrugImport,       setShowDrugImport]       = useState(false);
  const [importDrugMode,       setImportDrugMode]       = useState<'insert' | 'upsert'>('insert');
  const [detectedDrugFields,   setDetectedDrugFields]   = useState<Record<string, DrugField>>({});
  const drugFileRef = useRef<HTMLInputElement>(null);
  const drugSearchTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const [importing,            setImporting]            = useState(false);
  const [importProgress,       setImportProgress]       = useState('');
  const [detectedDocMapping,   setDetectedDocMapping]   = useState<Record<string,string>>({});
  const [detectedPharmaMapping,setDetectedPharmaMapping] = useState<Record<string,string>>({});
  const [unknownDocCols,       setUnknownDocCols]        = useState<string[]>([]);
  const [unknownPharmaCols,    setUnknownPharmaCols]     = useState<string[]>([]);
  const docFileRef    = useRef<HTMLInputElement>(null);
  const pharmaFileRef = useRef<HTMLInputElement>(null);

  // ── Fetch surveys list ──
  const fetchSurveys = useCallback(async () => {
    setLoading(true);
    setApiError(null);
    try {
      const r = await fetch('/api/super-admin/surveys', { headers: H() });
      const d = await r.json();
      if (d.success) setSurveys(d.data);
      else setApiError(d.error || d.message || `خطأ ${r.status}`);
    } catch (e) {
      setApiError('تعذّر الاتصال بالخادم');
    } finally { setLoading(false); }
  }, [H]);

  useEffect(() => { fetchSurveys(); }, [fetchSurveys]);
  useEffect(() => {
    if (showRepField) return;
    fetch('/api/super-admin/rep-field-survey/stats', { headers: H() })
      .then(r => r.json()).then(j => { if (j?.success) setRepFieldStats(j.data); }).catch(() => {});
  }, [H, showRepField]);

  // ── Fetch selected survey detail ──
  const fetchSurvey = useCallback(async (id: number, withInactive = showInactive) => {
    const qs = withInactive ? '?includeInactive=1' : '';
    const r = await fetch(`/api/super-admin/surveys/${id}${qs}`, { headers: H() });
    const d = await r.json();
    if (d.success) setSelectedSurvey(d.data);
  }, [H, showInactive]);

  // إرجاع صف معطَّل (طبيب أو صيدلية) للعمل
  const restoreRow = useCallback(async (kind: 'doctors' | 'pharmacies', id: number) => {
    const sid = selectedSurvey?.id;
    if (!sid) return;
    const r = await fetch(`/api/super-admin/surveys/${sid}/${kind}/${id}/restore`, { method: 'POST', headers: H() });
    if (r.ok) fetchSurvey(sid); else alert('تعذّر الإرجاع');
  }, [H, selectedSurvey?.id, fetchSurvey]);

  // ── فحص الظهور ──
  const loadCoverage = useCallback(async (surveyId: number, userId: number | '') => {
    setCoverageLoading(true);
    try {
      const qs = userId ? `?userId=${userId}` : '';
      const r = await fetch(`/api/super-admin/surveys/${surveyId}/coverage${qs}`, { headers: H() });
      const d = await r.json();
      if (d.success) setCoverage(d.data);
    } finally { setCoverageLoading(false); }
  }, [H]);

  // ── Fetch visibility ──
  const fetchVisibility = useCallback(async (id: number) => {
    setVisLoading(true);
    try {
      const r = await fetch(`/api/super-admin/surveys/${id}/visibility`, { headers: H() });
      const d = await r.json();
      if (d.success) { setVisUsers(d.data.users); setVisOffices(d.data.offices); }
    } finally { setVisLoading(false); }
  }, [H]);

  // ── Fetch logs ──
  const fetchLogs = useCallback(async (id: number) => {
    setLogsLoading(true);
    try {
      const r = await fetch(`/api/super-admin/surveys/${id}/logs`, { headers: H() });
      const d = await r.json();
      if (d.success) setLogs(d.data);
    } finally { setLogsLoading(false); }
  }, [H]);

  const openSurvey = (s: Survey) => {
    setTab(s.surveyType === 'drug_prices' ? 'drug_prices' : 'doctors');
    fetchSurvey(s.id);
  };

  // Fetch drug entries when drug_prices tab opened (server-side pagination + search)
  const fetchDrugEntries = useCallback(async (surveyId: number, search = '', page = 1) => {
    setDrugEntriesLoading(true);
    try {
      const qs = new URLSearchParams({ page: String(page), limit: '100' });
      if (search.trim()) qs.set('search', search.trim());
      const r = await fetch(`/api/super-admin/surveys/${surveyId}/drug-entries?${qs}`, { headers: H() });
      const d = await r.json();
      if (d.success) {
        setDrugEntries(d.data);
        setDrugEntriesTotal(d.total ?? 0);
        setDrugEntriesPage(d.page ?? 1);
        setDrugEntriesPages(d.pages ?? 1);
      }
    } finally { setDrugEntriesLoading(false); }
  }, [H]);

  useEffect(() => {
    if (!selectedSurvey) return;
    if (tab === 'visibility')  fetchVisibility(selectedSurvey.id);
    void showInactive; // إعادة الجلب تتم من onChange الخاص بالخانة أدناه
    if (tab === 'logs')        fetchLogs(selectedSurvey.id);
    if (tab === 'drug_prices') { setDrugEntrySearch(''); setDrugEntriesPage(1); fetchDrugEntries(selectedSurvey.id, '', 1); }
  }, [tab, selectedSurvey?.id]);

  useEffect(() => {
    setSelectedPharmaIds(new Set());
    setExpandedPharmaIds(new Set());
    setPharmaSuggestions([]);
    setIgnoredSuggestionKeys(new Set());
    setSuggestionKeep({});
  }, [selectedSurvey?.id]);

  // ── Excel import handlers ───────────────────────────────────
  const handleDocExcel = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0]; if (!file) return;
    const rows = await parseExcelFile(file);
    if (!rows.length) return;
    const headerMap = buildDocHeaderMap(rows[0] as Record<string,unknown>);
    const DOC_LABELS: Record<DocField, string> = { name:'الاسم', specialty:'الاختصاص', areaName:'المنطقة', pharmacyName:'الصيدلية', className:'الكلاس', zoneName:'الزون', phone:'الهاتف', notes:'ملاحظات' };
    const humanMap: Record<string,string> = {};
    for (const [h, f] of Object.entries(headerMap)) humanMap[h] = DOC_LABELS[f];
    setDetectedDocMapping(humanMap);
    const allHeaders = Object.keys(rows[0] as Record<string,unknown>);
    setUnknownDocCols(allHeaders.filter(h => !(h in headerMap)));
    const mapped = rows.map(r => smartMapDocRow(r as Record<string,unknown>, headerMap)).filter(r => r.name);
    setImportDoctorsPreview(mapped);
    setDocClassification(null);
    setDocMatchChoice({});
    setShowDoctorsImport(true); e.target.value = '';
    if (!selectedSurvey || !mapped.length) return;
    setClassifyingDocs(true);
    try {
      const r = await fetch(`/api/super-admin/surveys/${selectedSurvey.id}/doctors/bulk/extract`, {
        method: 'POST', headers: H(), body: JSON.stringify({ doctors: mapped }),
      });
      const d = await r.json();
      if (!r.ok) throw new Error(d.error || d.message || `خطأ ${r.status}`);
      setDocClassification(d.data);
      setImportDoctorsPreview(d.data.rows ?? mapped);
    } catch (err: any) {
      alert(`❌ فشل تصنيف الأطباء: ${err.message}`);
    } finally {
      setClassifyingDocs(false);
    }
  };
  const handlePharmaExcel = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0]; if (!file) return;
    const rows = await parseExcelFile(file);
    if (!rows.length) return;
    const headerMap = buildPharmaHeaderMap(rows[0] as Record<string,unknown>);
    const PHARMA_LABELS: Record<PharmaField, string> = { name:'الاسم', ownerName:'صاحب الصيدلية', pharmacyName:'الصيدلية', phone:'الهاتف', address:'العنوان', areaName:'المنطقة', notes:'ملاحظات' };
    const humanMap: Record<string,string> = {};
    for (const [h, f] of Object.entries(headerMap)) humanMap[h] = PHARMA_LABELS[f];
    setDetectedPharmaMapping(humanMap);
    const allHeaders = Object.keys(rows[0] as Record<string,unknown>);
    setUnknownPharmaCols(allHeaders.filter(h => !(h in headerMap)));
    setImportPharmasPreview(rows.map(r => smartMapPharmaRow(r as Record<string,unknown>, headerMap)).filter(r => r.name));
    setShowPharmasImport(true); e.target.value = '';
  };
  const pendingDocUnresolvedCount = docClassification
    ? docClassification.pending.filter(p => !docMatchChoice[p.key]).length
    : 0;

  const confirmImportDoctors = async () => {
    if (!selectedSurvey || !importDoctorsPreview.length || !docClassification) return;
    if (pendingDocUnresolvedCount > 0) {
      alert(`يوجد ${pendingDocUnresolvedCount} اسم بحاجة مراجعة قبل التأكيد`);
      return;
    }
    const pendingKeys = new Set(docClassification.pending.map(p => p.key));
    const rowsPayload = importDoctorsPreview.map(r => {
      const key = r.rowKey || '';
      const wasAsk = pendingKeys.has(key);
      let matchedDoctorId: number | null = r.matchedDoctorId ?? null;
      if (wasAsk) {
        const choice = docMatchChoice[key];
        matchedDoctorId = (choice && choice !== 'new') ? Number(choice) : null;
      }
      return { ...r, matchedDoctorId, wasAsk };
    });

    setImporting(true);
    const BATCH = 500;
    const total = rowsPayload.length;
    const unknownAreas = new Set<string>();
    try {
      for (let i = 0; i < total; i += BATCH) {
        const chunk = rowsPayload.slice(i, i + BATCH);
        setImportProgress(`جاري الاستيراد... ${Math.min(i + BATCH, total)}/${total}`);
        const r = await fetch(`/api/super-admin/surveys/${selectedSurvey.id}/doctors/bulk/commit`, {
          method: 'POST', headers: H(), body: JSON.stringify({ rows: chunk }),
        });
        const d = await r.json();
        if (!r.ok) throw new Error(d.error || d.message || `خطأ ${r.status}`);
        (d.unknownAreas ?? []).forEach((a: string) => unknownAreas.add(a));
      }
      warnUnknownAreas(unknownAreas);
      setShowDoctorsImport(false); setImportDoctorsPreview([]); setDocClassification(null); setDocMatchChoice({});
      fetchSurvey(selectedSurvey.id);
    } catch (e: any) {
      alert(`❌ فشل الاستيراد: ${e.message}`);
    } finally {
      setImporting(false); setImportProgress('');
    }
  };
  const confirmImportPharmas = async () => {
    if (!selectedSurvey || !importPharmasPreview.length) return;
    setImporting(true);
    const BATCH = 500;
    const total = importPharmasPreview.length;
    let totalSkipped = 0;
    const unknownAreas = new Set<string>();
    try {
      for (let i = 0; i < total; i += BATCH) {
        const chunk = importPharmasPreview.slice(i, i + BATCH);
        setImportProgress(`جاري الاستيراد... ${Math.min(i + BATCH, total)}/${total}`);
        const r = await fetch(`/api/super-admin/surveys/${selectedSurvey.id}/pharmacies/bulk`, {
          method: 'POST', headers: H(), body: JSON.stringify({ pharmacies: chunk }),
        });
        const d = await r.json();
        if (!r.ok) throw new Error(d.error || d.message || `خطأ ${r.status}`);
        totalSkipped += d.skipped || 0;
        (d.unknownAreas ?? []).forEach((a: string) => unknownAreas.add(a));
      }
      warnUnknownAreas(unknownAreas);
      setShowPharmasImport(false); setImportPharmasPreview([]);
      fetchSurvey(selectedSurvey.id);
      if (totalSkipped > 0) alert(`✅ تم الاستيراد. تم تجاهل ${totalSkipped} صيدلية لأنها مكررة (نفس الاسم والمنطقة موجودان مسبقاً).`);
    } catch (e: any) {
      alert(`❌ فشل الاستيراد: ${e.message}`);
    } finally {
      setImporting(false); setImportProgress('');
    }
  };

  // ── Fill pharmacies from doctors' pharmacy names ─────────────────────────
  const fillPharmaciesFromDoctors = async () => {
    if (!selectedSurvey) return;
    // Collect unique pharmacy names from doctors (skip empty)
    const existingNames = new Set(
      selectedSurvey.pharmacies.map(p => p.name?.trim().toLowerCase()).filter(Boolean)
    );
    const seen = new Set<string>();
    const newPharmacies: { name: string; areaName: string }[] = [];
    for (const doc of selectedSurvey.doctors) {
      const raw = doc.pharmacyName?.trim();
      if (!raw) continue;
      const key = raw.toLowerCase();
      if (seen.has(key) || existingNames.has(key)) continue;
      seen.add(key);
      newPharmacies.push({ name: raw, areaName: doc.areaName?.trim() || '' });
    }
    if (newPharmacies.length === 0) {
      alert('لا توجد صيدليات جديدة لإضافتها (جميع الأسماء موجودة مسبقاً أو فارغة)');
      return;
    }
    if (!confirm(`سيتم إضافة ${newPharmacies.length} صيدلية من بيانات الأطباء. تأكيد؟`)) return;
    setFillingFromDoctors(true);
    const BATCH = 500;
    let totalSkipped = 0;
    const unknownAreas = new Set<string>();
    try {
      for (let i = 0; i < newPharmacies.length; i += BATCH) {
        const chunk = newPharmacies.slice(i, i + BATCH);
        const r = await fetch(`/api/super-admin/surveys/${selectedSurvey.id}/pharmacies/bulk`, {
          method: 'POST', headers: H(), body: JSON.stringify({ pharmacies: chunk }),
        });
        const d = await r.json();
        if (!r.ok) throw new Error(d.error || d.message || `خطأ ${r.status}`);
        totalSkipped += d.skipped || 0;
        (d.unknownAreas ?? []).forEach((a: string) => unknownAreas.add(a));
      }
      warnUnknownAreas(unknownAreas);
      fetchSurvey(selectedSurvey.id);
      if (totalSkipped > 0) alert(`✅ تمت الإضافة. تم تجاهل ${totalSkipped} صيدلية لأنها مكررة (نفس الاسم والمنطقة موجودان مسبقاً).`);
    } catch (e: any) {
      alert(`❌ فشل: ${e.message}`);
    } finally {
      setFillingFromDoctors(false);
    }
  };

  // ── DocImportModal ───────────────────────────────────────────
  function DocImportModal() {
    return (
      <ModalOverlay onClose={() => setShowDoctorsImport(false)}>
        <h3 style={{ margin: '0 0 4px', fontSize: 16, fontWeight: 800, color: '#1e1b4b' }}>📥 استيراد أطباء من Excel</h3>
        <p style={{ margin: '0 0 10px', fontSize: 12, color: '#64748b' }}>تم العثور على <strong>{importDoctorsPreview.length}</strong> طبيب — تأكد من البيانات ثم اضغط استيراد</p>
        {Object.keys(detectedDocMapping).length > 0 && (
          <div style={{ marginBottom: 12, padding: '8px 12px', background: '#f0fdf4', border: '1px solid #86efac', borderRadius: 8, fontSize: 11 }}>
            <div style={{ fontWeight: 700, color: '#166534', marginBottom: 5 }}>🔍 الأعمدة المكتشفة تلقائياً:</div>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 5 }}>
              {Object.entries(detectedDocMapping).map(([excel, field]) => (
                <span key={excel} style={{ background: '#dcfce7', color: '#15803d', borderRadius: 4, padding: '2px 8px', border: '1px solid #86efac' }}>
                  {excel} → {field}
                </span>
              ))}
            </div>
          </div>
        )}
        {unknownDocCols.length > 0 && (
          <div style={{ marginBottom: 12, padding: '8px 12px', background: '#fffbeb', border: '1px solid #fcd34d', borderRadius: 8, fontSize: 11 }}>
            <div style={{ fontWeight: 700, color: '#92400e', marginBottom: 5 }}>⚠️ أعمدة لم تُعرف (تحقق من اسمائها):</div>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 5 }}>
              {unknownDocCols.map(col => (
                <span key={col} style={{ background: '#fef3c7', color: '#92400e', borderRadius: 4, padding: '2px 8px', border: '1px solid #fcd34d' }}>
                  {col}
                </span>
              ))}
            </div>
          </div>
        )}
        {classifyingDocs && (
          <div style={{ marginBottom: 12, padding: '10px 12px', background: '#eef2ff', border: '1px solid #c7d2fe', borderRadius: 8, fontSize: 12, fontWeight: 700, color: '#4338ca' }}>
            🔎 جارٍ مطابقة الأسماء مع أطباء السيرفي الحاليين...
          </div>
        )}
        {docClassification && !classifyingDocs && (
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, marginBottom: 12, fontSize: 12 }}>
            <span style={{ background: '#f0fdf4', color: '#166534', border: '1px solid #86efac', borderRadius: 20, padding: '3px 10px', fontWeight: 700 }}>
              ✅ تطابق تلقائي: {docClassification.resolved.length}
            </span>
            {docClassification.pending.length > 0 && (
              <span style={{ background: '#fffbeb', color: '#92400e', border: '1px solid #fcd34d', borderRadius: 20, padding: '3px 10px', fontWeight: 700 }}>
                ⏳ بحاجة مراجعة: {docClassification.pending.length - pendingDocUnresolvedCount}/{docClassification.pending.length}
              </span>
            )}
            <span style={{ background: '#eef2ff', color: '#4338ca', border: '1px solid #c7d2fe', borderRadius: 20, padding: '3px 10px', fontWeight: 700 }}>
              🆕 طبيب جديد: {docClassification.unrelated.length}
            </span>
          </div>
        )}
        {docClassification && docClassification.pending.length > 0 && (
          <div style={{ marginBottom: 14 }}>
            <div style={{ fontSize: 12.5, fontWeight: 800, color: '#92400e', marginBottom: 4 }}>
              🩺 تأكيد أسماء تشبه أطباء موجودين ({docClassification.pending.length - pendingDocUnresolvedCount}/{docClassification.pending.length})
            </div>
            <p style={{ margin: '0 0 8px', fontSize: 11.5, color: '#78716c' }}>
              الاسم في الملف يشبه طبيباً (أو أكثر) مسجَّلاً مسبقاً في هذا السيرفي — قارن المنطقة/الاختصاص/الصيدلية لتأكيد أنه نفس الطبيب، أو اختر إنشاء طبيب جديد. القرار يُحفظ فلا يُعاد سؤالك عن نفس الاسم لاحقاً (حتى من صفحة الزيارات).
            </p>
            <div style={{ maxHeight: '38vh', overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: 10 }}>
              {docClassification.pending.map(e => (
                <div key={e.key} style={matchCard}>
                  <div style={{ fontSize: 13.5, fontWeight: 800, color: '#0f172a', marginBottom: 4 }}>{e.raw}</div>
                  {(e.areaName || e.specialty || e.pharmacyName) && (
                    <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginBottom: 8, fontSize: 11 }}>
                      {e.areaName && <span style={matchChip}>📍 {e.areaName}</span>}
                      {e.specialty && <span style={matchChip}>🩺 {e.specialty}</span>}
                      {e.pharmacyName && <span style={matchChip}>🏪 {e.pharmacyName}</span>}
                    </div>
                  )}
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                    {e.suggestions.map(s => {
                      const selected = docMatchChoice[e.key] === s.id;
                      return (
                        <label key={s.id} style={{ ...candidateRow, ...(selected ? candidateRowOn : {}) }}>
                          <input type="radio" name={`survey-doc-${e.key}`} checked={selected}
                            onChange={() => setDocMatchChoice(p => ({ ...p, [e.key]: s.id }))} />
                          <div style={{ flex: 1, minWidth: 0 }}>
                            <div style={{ fontSize: 12.5, fontWeight: 700, color: '#0f172a' }}>
                              {s.name} <span style={{ fontWeight: 600, color: '#6366f1' }}>(تشابه {Math.round(s.score * 100)}%)</span>
                            </div>
                            {(s.areaName || s.specialty || s.pharmacyName) && (
                              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginTop: 3, fontSize: 10.5, color: '#64748b' }}>
                                {s.areaName && <span>📍 {s.areaName}</span>}
                                {s.specialty && <span>🩺 {s.specialty}</span>}
                                {s.pharmacyName && <span>🏪 {s.pharmacyName}</span>}
                              </div>
                            )}
                          </div>
                        </label>
                      );
                    })}
                    <label style={{ ...candidateRow, ...(docMatchChoice[e.key] === 'new' ? candidateRowOn : {}) }}>
                      <input type="radio" name={`survey-doc-${e.key}`} checked={docMatchChoice[e.key] === 'new'}
                        onChange={() => setDocMatchChoice(p => ({ ...p, [e.key]: 'new' }))} />
                      <span style={{ fontSize: 12.5, fontWeight: 700, color: '#334155' }}>🆕 ليس أياً منهم — أنشئ طبيباً جديداً بهذا الاسم</span>
                    </label>
                  </div>
                </div>
              ))}
            </div>
          </div>
        )}
        <details style={{ marginBottom: 16 }}>
          <summary style={{ cursor: 'pointer', fontSize: 12, fontWeight: 700, color: '#475569', marginBottom: 6 }}>عرض كل الصفوف ({importDoctorsPreview.length})</summary>
          <div style={{ maxHeight: 300, overflowY: 'auto', border: '1px solid #e8edf5', borderRadius: 10, marginTop: 8 }}>
            <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 12 }}>
              <thead><tr style={{ background: '#f8fafc' }}>
                {['الاسم','الاختصاص','المنطقة','الصيدلية','الكلاس','الزون','الهاتف'].map(h => (
                  <th key={h} style={{ padding: '8px 10px', textAlign: 'right', fontWeight: 700, color: '#374151', borderBottom: '2px solid #e8edf5' }}>{h}</th>
                ))}
              </tr></thead>
              <tbody>
                {importDoctorsPreview.map((d, i) => (
                  <tr key={i} style={{ borderBottom: '1px solid #f1f5f9' }}>
                    <td style={{ padding: '7px 10px', fontWeight: 600, color: '#1e293b' }}>{d.name}</td>
                    <td style={{ padding: '7px 10px', color: '#64748b' }}>{d.specialty || '—'}</td>
                    <td style={{ padding: '7px 10px', color: '#64748b' }}>{d.areaName || '—'}</td>
                    <td style={{ padding: '7px 10px', color: '#64748b' }}>{d.pharmacyName || '—'}</td>
                    <td style={{ padding: '7px 10px', color: '#64748b' }}>{d.className || '—'}</td>
                    <td style={{ padding: '7px 10px', color: '#64748b' }}>{d.zoneName || '—'}</td>
                    <td style={{ padding: '7px 10px', color: '#64748b' }}>{d.phone || '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </details>
        <div style={{ display: 'flex', gap: 10, justifyContent: 'flex-end', alignItems: 'center' }}>
          {importProgress && <span style={{ fontSize: 12, color: '#6366f1', fontWeight: 600 }}>{importProgress}</span>}
          <button onClick={() => setShowDoctorsImport(false)} disabled={importing} style={btnSecondary}>إلغاء</button>
          <button onClick={confirmImportDoctors} disabled={importing || classifyingDocs || !docClassification || pendingDocUnresolvedCount > 0} style={btnPrimary}>
            {importing ? (importProgress || 'جاري الاستيراد...') : `✅ استيراد ${importDoctorsPreview.length} طبيب`}
          </button>
        </div>
      </ModalOverlay>
    );
  }

  // ── PharmaImportModal ────────────────────────────────────────
  function PharmaImportModal() {
    return (
      <ModalOverlay onClose={() => setShowPharmasImport(false)}>
        <h3 style={{ margin: '0 0 4px', fontSize: 16, fontWeight: 800, color: '#1e1b4b' }}>📥 استيراد صيدليات من Excel</h3>
        <p style={{ margin: '0 0 10px', fontSize: 12, color: '#64748b' }}>تم العثور على <strong>{importPharmasPreview.length}</strong> صيدلية — تأكد من البيانات ثم اضغط استيراد</p>
        {Object.keys(detectedPharmaMapping).length > 0 && (
          <div style={{ marginBottom: 12, padding: '8px 12px', background: '#f0fdf4', border: '1px solid #86efac', borderRadius: 8, fontSize: 11 }}>
            <div style={{ fontWeight: 700, color: '#166534', marginBottom: 5 }}>🔍 الأعمدة المكتشفة تلقائياً:</div>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 5 }}>
              {Object.entries(detectedPharmaMapping).map(([excel, field]) => (
                <span key={excel} style={{ background: '#dcfce7', color: '#15803d', borderRadius: 4, padding: '2px 8px', border: '1px solid #86efac' }}>
                  {excel} → {field}
                </span>
              ))}
            </div>
          </div>
        )}
        {unknownPharmaCols.length > 0 && (
          <div style={{ marginBottom: 12, padding: '8px 12px', background: '#fffbeb', border: '1px solid #fcd34d', borderRadius: 8, fontSize: 11 }}>
            <div style={{ fontWeight: 700, color: '#92400e', marginBottom: 5 }}>⚠️ أعمدة لم تُعرف (تحقق من أسمائها):</div>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 5 }}>
              {unknownPharmaCols.map(col => (
                <span key={col} style={{ background: '#fef3c7', color: '#92400e', borderRadius: 4, padding: '2px 8px', border: '1px solid #fcd34d' }}>
                  {col}
                </span>
              ))}
            </div>
          </div>
        )}
        <div style={{ maxHeight: 300, overflowY: 'auto', border: '1px solid #e8edf5', borderRadius: 10, marginBottom: 16 }}>
          <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 12 }}>
            <thead><tr style={{ background: '#f8fafc' }}>
              {['الاسم','صاحب الصيدلية','الصيدلية','الهاتف','العنوان','المنطقة'].map(h => (
                <th key={h} style={{ padding: '8px 10px', textAlign: 'right', fontWeight: 700, color: '#374151', borderBottom: '2px solid #e8edf5' }}>{h}</th>
              ))}
            </tr></thead>
            <tbody>
              {importPharmasPreview.map((p, i) => (
                <tr key={i} style={{ borderBottom: '1px solid #f1f5f9' }}>
                  <td style={{ padding: '7px 10px', fontWeight: 600, color: '#1e293b' }}>{p.name}</td>
                  <td style={{ padding: '7px 10px', color: '#64748b' }}>{p.ownerName || '—'}</td>
                  <td style={{ padding: '7px 10px', color: '#64748b' }}>{p.pharmacyName || '—'}</td>
                  <td style={{ padding: '7px 10px', color: '#64748b' }}>{p.phone || '—'}</td>
                  <td style={{ padding: '7px 10px', color: '#64748b' }}>{p.address || '—'}</td>
                  <td style={{ padding: '7px 10px', color: '#64748b' }}>{p.areaName || '—'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <div style={{ display: 'flex', gap: 10, justifyContent: 'flex-end', alignItems: 'center' }}>
          {importProgress && <span style={{ fontSize: 12, color: '#6366f1', fontWeight: 600 }}>{importProgress}</span>}
          <button onClick={() => setShowPharmasImport(false)} disabled={importing} style={btnSecondary}>إلغاء</button>
          <button onClick={confirmImportPharmas} disabled={importing} style={btnPrimary}>
            {importing ? (importProgress || 'جاري الاستيراد...') : `✅ استيراد ${importPharmasPreview.length} صيدلية`}
          </button>
        </div>
      </ModalOverlay>
    );
  }

  // ── Survey Form ──────────────────────────────────────────────
  function SurveyForm() {
    const [name,        setName]        = useState(editingSurvey?.name ?? '');
    const [description, setDescription] = useState(editingSurvey?.description ?? '');
    const [isActive,    setIsActive]    = useState(editingSurvey?.isActive !== false);
    const [surveyType,  setSurveyType]  = useState(editingSurvey?.surveyType ?? 'general');
    const [saving, setSaving] = useState(false);

    const save = async () => {
      if (!name.trim()) return;
      setSaving(true);
      const url    = editingSurvey ? `/api/super-admin/surveys/${editingSurvey.id}` : '/api/super-admin/surveys';
      const method = editingSurvey ? 'PUT' : 'POST';
      try {
        const r = await fetch(url, { method, headers: H(), body: JSON.stringify({ name, description, isActive, surveyType }) });
        const d = await r.json();
        if (!r.ok || !d.success) {
          alert(`❌ فشل الحفظ: ${d?.error || r.status}`);
          setSaving(false);
          return;
        }
        setShowSurveyForm(false);
        setEditingSurvey(null);
        fetchSurveys();
        if (selectedSurvey && editingSurvey?.id === selectedSurvey.id) fetchSurvey(selectedSurvey.id);
      } catch (e) {
        alert('❌ تعذّر الاتصال بالخادم');
      }
      setSaving(false);
    };

    return (
      <ModalOverlay onClose={() => { setShowSurveyForm(false); setEditingSurvey(null); }}>
        <h3 style={{ margin: '0 0 18px', fontSize: 16, fontWeight: 800, color: '#1e1b4b' }}>
          {editingSurvey ? '✏️ تعديل السيرفي' : '➕ سيرفي جديد'}
        </h3>
        <label style={{ fontSize: 13, fontWeight: 600, color: '#374151', display: 'block', marginBottom: 6 }}>الاسم *</label>
        <input value={name} onChange={e => setName(e.target.value)} placeholder="اسم السيرفي" style={inputStyle} />
        <label style={{ fontSize: 13, fontWeight: 600, color: '#374151', display: 'block', margin: '12px 0 6px' }}>نوع السيرفي</label>
        <select value={surveyType} onChange={e => setSurveyType(e.target.value)} style={{ ...inputStyle, cursor: 'pointer' }} disabled={!!editingSurvey}>
          <option value="general">🩺 عام (أطباء وصيدليات)</option>
          <option value="drug_prices">💊 أسعار الأدوية</option>
        </select>
        {!!editingSurvey && <p style={{ fontSize: 11, color: '#94a3b8', margin: '4px 0 0' }}>لا يمكن تغيير نوع السيرفي بعد الإنشاء</p>}
        <label style={{ fontSize: 13, fontWeight: 600, color: '#374151', display: 'block', margin: '12px 0 6px' }}>الوصف</label>
        <textarea value={description} onChange={e => setDescription(e.target.value)} placeholder="وصف اختياري" rows={3} style={{ ...inputStyle, resize: 'vertical' }} />
        <div style={{ display: 'flex', alignItems: 'center', gap: 10, margin: '14px 0' }}>
          <input type="checkbox" id="isActive" checked={isActive} onChange={e => setIsActive(e.target.checked)} style={{ width: 16, height: 16 }} />
          <label htmlFor="isActive" style={{ fontSize: 13, fontWeight: 600, color: '#374151' }}>نشط (يظهر للمستخدمين)</label>
        </div>
        <div style={{ display: 'flex', gap: 10, justifyContent: 'flex-end', marginTop: 8 }}>
          <button onClick={() => { setShowSurveyForm(false); setEditingSurvey(null); }} style={btnSecondary}>إلغاء</button>
          <button onClick={save} disabled={saving || !name.trim()} style={btnPrimary}>{saving ? 'جاري الحفظ...' : 'حفظ'}</button>
        </div>
      </ModalOverlay>
    );
  }

  // ── Doctor Form ──────────────────────────────────────────────
  function DoctorForm() {
    const [form, setForm] = useState({
      name: editingDoc?.name ?? '', specialty: editingDoc?.specialty ?? '',
      areaName: editingDoc?.areaName ?? '', pharmacyName: editingDoc?.pharmacyName ?? '',
      className: editingDoc?.className ?? '', zoneName: editingDoc?.zoneName ?? '',
      phone: editingDoc?.phone ?? '', notes: editingDoc?.notes ?? '',
    });
    const [saving, setSaving] = useState(false);
    const set = (k: string) => (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => setForm(f => ({ ...f, [k]: e.target.value }));

    const save = async () => {
      if (!form.name.trim() || !selectedSurvey) return;
      setSaving(true);
      const url    = editingDoc ? `/api/super-admin/surveys/${selectedSurvey.id}/doctors/${editingDoc.id}` : `/api/super-admin/surveys/${selectedSurvey.id}/doctors`;
      const method = editingDoc ? 'PUT' : 'POST';
      await fetch(url, { method, headers: H(), body: JSON.stringify(form) });
      setShowDocForm(false); setEditingDoc(null);
      fetchSurvey(selectedSurvey.id);
      setSaving(false);
    };

    return (
      <ModalOverlay onClose={() => { setShowDocForm(false); setEditingDoc(null); }}>
        <h3 style={{ margin: '0 0 18px', fontSize: 16, fontWeight: 800, color: '#1e1b4b' }}>{editingDoc ? '✏️ تعديل طبيب' : '➕ إضافة طبيب'}</h3>
        {[
          ['الاسم *', 'name'], ['الاختصاص', 'specialty'], ['المنطقة', 'areaName'],
          ['اسم الصيدلية', 'pharmacyName'], ['الكلاس', 'className'], ['الزون', 'zoneName'], ['الهاتف', 'phone'],
        ].map(([label, key]) => (
          <div key={key} style={{ marginBottom: 12 }}>
            <label style={{ fontSize: 12, fontWeight: 600, color: '#6b7280', display: 'block', marginBottom: 4 }}>{label}</label>
            <input value={(form as any)[key]} onChange={set(key)} style={inputStyle} />
          </div>
        ))}
        <label style={{ fontSize: 12, fontWeight: 600, color: '#6b7280', display: 'block', marginBottom: 4 }}>ملاحظات</label>
        <textarea value={form.notes} onChange={set('notes')} rows={2} style={{ ...inputStyle, resize: 'vertical' }} />
        <div style={{ display: 'flex', gap: 10, justifyContent: 'flex-end', marginTop: 14 }}>
          <button onClick={() => { setShowDocForm(false); setEditingDoc(null); }} style={btnSecondary}>إلغاء</button>
          <button onClick={save} disabled={saving || !form.name.trim()} style={btnPrimary}>{saving ? 'جاري الحفظ...' : 'حفظ'}</button>
        </div>
      </ModalOverlay>
    );
  }

  // ── Pharmacy Form ────────────────────────────────────────────
  function PharmacyForm() {
    const [form, setForm] = useState({
      name: editingPharma?.name ?? '', ownerName: editingPharma?.ownerName ?? '',
      pharmacyName: editingPharma?.pharmacyName ?? '',
      phone: editingPharma?.phone ?? '', address: editingPharma?.address ?? '',
      areaName: editingPharma?.areaName ?? '', notes: editingPharma?.notes ?? '',
    });
    const [saving, setSaving] = useState(false);
    const set = (k: string) => (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => setForm(f => ({ ...f, [k]: e.target.value }));

    const save = async () => {
      if (!form.name.trim() || !selectedSurvey) return;
      setSaving(true);
      const url    = editingPharma ? `/api/super-admin/surveys/${selectedSurvey.id}/pharmacies/${editingPharma.id}` : `/api/super-admin/surveys/${selectedSurvey.id}/pharmacies`;
      const method = editingPharma ? 'PUT' : 'POST';
      const r = await fetch(url, { method, headers: H(), body: JSON.stringify(form) });
      if (!editingPharma && r.ok) {
        const d = await r.json().catch(() => null);
        if (d?.duplicate) alert('⚠️ هذه الصيدلية (نفس الاسم والمنطقة) موجودة مسبقاً في هذا السيرفي — لم تُنشأ نسخة جديدة.');
      }
      setShowPharmaForm(false); setEditingPharma(null);
      fetchSurvey(selectedSurvey.id);
      setSaving(false);
    };

    return (
      <ModalOverlay onClose={() => { setShowPharmaForm(false); setEditingPharma(null); }}>
        <h3 style={{ margin: '0 0 18px', fontSize: 16, fontWeight: 800, color: '#1e1b4b' }}>{editingPharma ? '✏️ تعديل صيدلية' : '➕ إضافة صيدلية'}</h3>
        {[
          ['الاسم *', 'name'], ['صاحب الصيدلية', 'ownerName'], ['الصيدلية', 'pharmacyName'], ['الهاتف', 'phone'],
          ['العنوان', 'address'], ['المنطقة', 'areaName'],
        ].map(([label, key]) => (
          <div key={key} style={{ marginBottom: 12 }}>
            <label style={{ fontSize: 12, fontWeight: 600, color: '#6b7280', display: 'block', marginBottom: 4 }}>{label}</label>
            <input value={(form as any)[key]} onChange={set(key)} style={inputStyle} />
          </div>
        ))}
        <label style={{ fontSize: 12, fontWeight: 600, color: '#6b7280', display: 'block', marginBottom: 4 }}>ملاحظات</label>
        <textarea value={form.notes} onChange={set('notes')} rows={2} style={{ ...inputStyle, resize: 'vertical' }} />
        <div style={{ display: 'flex', gap: 10, justifyContent: 'flex-end', marginTop: 14 }}>
          <button onClick={() => { setShowPharmaForm(false); setEditingPharma(null); }} style={btnSecondary}>إلغاء</button>
          <button onClick={save} disabled={saving || !form.name.trim()} style={btnPrimary}>{saving ? 'جاري الحفظ...' : 'حفظ'}</button>
        </div>
      </ModalOverlay>
    );
  }

  // ── Merge Pharmacies Modal ───────────────────────────────────
  // يعمل على الصيدليات المحدَّدة عبر مربعات الاختيار بجدول الصيدليات — يختار
  // السوبر أدمن أيّها يبقى، والباقي يُدمج فيها ويُحذف.
  function MergePharmacyModal() {
    const selected = (selectedSurvey?.pharmacies ?? []).filter(p => selectedPharmaIds.has(p.id));
    const [keepId, setKeepId] = useState<number | ''>(selected[0]?.id ?? '');
    const pharmaLabel = (p: SurveyPharmacy) => `${p.name}${p.areaName ? ` — ${p.areaName}` : ''}`;
    const mergeIds = selected.filter(p => p.id !== keepId).map(p => p.id);

    return (
      <ModalOverlay onClose={() => setShowMergePharma(false)}>
        <h3 style={{ margin: '0 0 6px', fontSize: 16, fontWeight: 800, color: '#1e1b4b' }}>🔗 دمج {selected.length} صيدليات</h3>
        <p style={{ margin: '0 0 14px', fontSize: 12, color: '#64748b', lineHeight: 1.6 }}>
          اختر الصيدلية التي سيبقى اسمها — الباقي سيُحذف وينتقل كل الأطباء المرتبطين بأسمائها إلى الاسم المختار.
        </p>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 8, maxHeight: '40vh', overflowY: 'auto', marginBottom: 8 }}>
          {selected.map(p => (
            <label key={p.id} style={{
              display: 'flex', alignItems: 'center', gap: 10, padding: '9px 12px', borderRadius: 10,
              border: `1.5px solid ${keepId === p.id ? '#6366f1' : '#e2e8f0'}`,
              background: keepId === p.id ? '#eef2ff' : '#fff', cursor: 'pointer',
            }}>
              <input type="radio" name="pharma-keep" checked={keepId === p.id} onChange={() => setKeepId(p.id)} />
              <div style={{ flex: 1, minWidth: 0 }}>
                <div style={{ fontSize: 13, fontWeight: 700, color: '#1e293b' }}>{pharmaLabel(p)}</div>
              </div>
              {keepId === p.id
                ? <Badge text="يبقى" color="#10b981" />
                : <Badge text="سيُدمج ويُحذف" color="#ef4444" />}
            </label>
          ))}
        </div>
        <div style={{ display: 'flex', gap: 10, justifyContent: 'flex-end', marginTop: 10 }}>
          <button onClick={() => setShowMergePharma(false)} disabled={merging} style={btnSecondary}>إلغاء</button>
          <button
            onClick={() => { if (keepId && mergeIds.length) mergePharmacies(keepId, mergeIds); }}
            disabled={!keepId || mergeIds.length === 0 || merging}
            style={btnPrimary}
          >{merging ? 'جاري الدمج...' : `🔗 دمج ${mergeIds.length || ''}`}</button>
        </div>
      </ModalOverlay>
    );
  }

  // ── Merge Suggestions Modal (اقتراحات دمج ذكية) ───────────────
  // يعرض مجموعات صيدليات يُحتمل أنها نفس الصيدلية بأسماء متشابهة (بادئة مختلفة،
  // خطأ إملائي، أو تكرار)، محسوبة على الخادم — يختار السوبر أدمن الاسم الذي
  // يبقى في كل مجموعة، أو يتجاهلها إن لم تكن فعلاً نفس الصيدلية.
  function MergeSuggestionsModal() {
    const visible = pharmaSuggestions.filter(g => !ignoredSuggestionKeys.has(suggestionGroupKey(g)));

    return (
      <ModalOverlay onClose={() => setShowMergeSuggestions(false)}>
        <h3 style={{ margin: '0 0 6px', fontSize: 16, fontWeight: 800, color: '#1e1b4b' }}>💡 اقتراحات دمج ذكية</h3>
        <p style={{ margin: '0 0 14px', fontSize: 12, color: '#64748b', lineHeight: 1.6 }}>
          مجموعات أسماء متقاربة بالشكل أو النطق (بادئة "صيدلية/ص." مختلفة، خطأ إملائي بسيط، أو تكرار) — راجع كل مجموعة، اختر بالدائرة الاسم الذي يبقى، وحدد بصندوق الاختيار أي الأسماء الأخرى تريد دمجها فعلاً معه (يمكن استثناء أسماء ليست نفس الصيدلية)، أو تجاهل المجموعة كاملة إن لم تكن فعلاً متطابقة.
          <br />
          <span style={{ color: '#dc2626', fontWeight: 700 }}>تطابق تام</span> = نفس الاسم بالحرف (دمج آمن 100%)، <span style={{ color: '#d97706', fontWeight: 700 }}>تشابه فقط</span> = اسم قريب وليس مطابقاً — راجعه قبل الدمج.
        </p>
        {pharmaAutoMerged > 0 && (
          <div style={{ marginBottom: 12, padding: '8px 12px', background: '#f0fdf4', border: '1px solid #86efac', borderRadius: 8, fontSize: 12, color: '#166534', fontWeight: 700 }}>
            ✅ تم دمج {pharmaAutoMerged} مجموعة تلقائياً بالخلفية (نفس الاسم والمنطقة معاً — بلا حاجة لمراجعة).
          </div>
        )}
        {pharmaSuggestionsLoading ? <Spinner /> : visible.length === 0 ? (
          <div style={{ textAlign: 'center', padding: 30, color: '#94a3b8', fontSize: 13 }}>
            {pharmaSuggestions.length > 0 ? 'تمت مراجعة كل الاقتراحات' : 'لا توجد أسماء متشابهة يُقترح دمجها حالياً'}
          </div>
        ) : (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 12, maxHeight: '55vh', overflowY: 'auto' }}>
            {visible.map(g => {
              const key = suggestionGroupKey(g);
              const keepId = suggestionKeep[key] ?? g.suggestedKeepId;
              const otherMembers = g.members.filter(m => m.id !== keepId);
              const selectedMerge = suggestionMergeSelection[key] ?? new Set(otherMembers.map(m => m.id));
              const mergeIds = otherMembers.filter(m => selectedMerge.has(m.id)).map(m => m.id);
              return (
                <div key={key} style={{ border: '1.5px solid #e8edf5', borderRadius: 12, padding: 12, background: '#fafbff' }}>
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 6, marginBottom: 10 }}>
                    {g.members.map(m => {
                      const isKeep = keepId === m.id;
                      const isChecked = isKeep || selectedMerge.has(m.id);
                      return (
                        <label key={m.id} style={{
                          display: 'flex', alignItems: 'center', gap: 10, padding: '7px 10px', borderRadius: 8,
                          border: `1.5px solid ${isKeep ? '#6366f1' : isChecked ? '#c7d2fe' : '#e2e8f0'}`,
                          background: isKeep ? '#eef2ff' : isChecked ? '#fff' : '#f8fafc',
                          cursor: 'pointer', opacity: isChecked ? 1 : 0.6,
                        }}>
                          <input type="radio" name={`suggestion-keep-${key}`} checked={isKeep}
                            title="سيبقى هذا الاسم"
                            onChange={() => {
                              setSuggestionKeep(prev => ({ ...prev, [key]: m.id }));
                              setSuggestionMergeSelection(prev => {
                                const next = { ...prev };
                                delete next[key];
                                return next;
                              });
                            }} />
                          {!isKeep && (
                            <input type="checkbox" checked={selectedMerge.has(m.id)}
                              title="دمج هذا الاسم في الاسم الذي سيبقى"
                              onChange={() => {
                                setSuggestionMergeSelection(prev => {
                                  const current = prev[key] ?? new Set(otherMembers.map(om => om.id));
                                  const nextSet = new Set(current);
                                  if (nextSet.has(m.id)) nextSet.delete(m.id); else nextSet.add(m.id);
                                  return { ...prev, [key]: nextSet };
                                });
                              }} />
                          )}
                          <div style={{ flex: 1, minWidth: 0 }}>
                            <div style={{ fontSize: 13, fontWeight: 700, color: '#1e293b' }}>{m.name}</div>
                            <div style={{ fontSize: 11, color: '#94a3b8' }}>
                              {m.areaName ? `📍 ${m.areaName} · ` : ''}👨‍⚕️ {m.doctorCount} طبيب
                            </div>
                          </div>
                          {!isKeep && (m.exact
                            ? <Badge text="تطابق تام" color="#dc2626" />
                            : <Badge text="تشابه فقط" color="#d97706" />)}
                          {isKeep && <Badge text="يبقى" color="#10b981" />}
                        </label>
                      );
                    })}
                  </div>
                  <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end' }}>
                    <button onClick={() => setIgnoredSuggestionKeys(prev => new Set(prev).add(key))} style={{ ...btnSecondary, padding: '6px 14px', fontSize: 12 }}>
                      تجاهل
                    </button>
                    <button
                      onClick={async () => {
                        await mergePharmacies(keepId, mergeIds);
                        setSuggestionKeep(prev => { const next = { ...prev }; delete next[key]; return next; });
                        setSuggestionMergeSelection(prev => { const next = { ...prev }; delete next[key]; return next; });
                        loadPharmaSuggestions();
                      }}
                      disabled={merging || mergeIds.length === 0}
                      style={{ ...btnPrimary, padding: '6px 14px', fontSize: 12 }}
                    >{merging ? 'جاري الدمج...' : `🔗 دمج (${mergeIds.length})`}</button>
                  </div>
                </div>
              );
            })}
          </div>
        )}
        <div style={{ display: 'flex', justifyContent: 'flex-end', marginTop: 16 }}>
          <button onClick={() => setShowMergeSuggestions(false)} style={btnSecondary}>إغلاق</button>
        </div>
      </ModalOverlay>
    );
  }

  // ── Name Cleanup Modal (🧹 تنظيف الأسماء) ──────────────────────
  // يعرض كل صيدلية سيتغيّر اسمها بإزالة بادئة تصنيفية (ص/صيدلية/الاسم/العميل)
  // وتوحيد نهاية الكلمات من ه إلى ة — السوبر أدمن يستثني بصندوق الاختيار أي اسم
  // لا يريد تعديله فعلاً، ثم يطبّق فقط على المحدَّد.
  function NameCleanupModal() {
    const allChecked = nameCleanupChanges.length > 0 && nameCleanupSelected.size === nameCleanupChanges.length;
    return (
      <ModalOverlay onClose={() => setShowNameCleanup(false)}>
        <h3 style={{ margin: '0 0 6px', fontSize: 16, fontWeight: 800, color: '#1e1b4b' }}>🧹 تنظيف أسماء الصيدليات</h3>
        <p style={{ margin: '0 0 14px', fontSize: 12, color: '#64748b', lineHeight: 1.6 }}>
          يزيل بادئة "ص/ص./صيدلية/الصيدلية/الاسم/العميل" قبل اسم الصيدلية ويوحّد نهاية الكلمات من "ه" إلى "ة" (مثل "قمه الدواء" ← "قمة الدواء") — بلا لمس الاسم الصريح نفسه. راجع القائمة وأزل التحديد عن أي اسم لا تريد تعديله.
        </p>
        {nameCleanupLoading ? <Spinner /> : nameCleanupChanges.length === 0 ? (
          <div style={{ textAlign: 'center', padding: 30, color: '#94a3b8', fontSize: 13 }}>
            لا توجد أسماء بحاجة تنظيف حالياً
          </div>
        ) : (
          <>
            <label style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 10, fontSize: 12, fontWeight: 700, color: '#334155', cursor: 'pointer' }}>
              <input type="checkbox" checked={allChecked}
                onChange={() => setNameCleanupSelected(allChecked ? new Set() : new Set(nameCleanupChanges.map(c => c.id)))} />
              تحديد الكل ({nameCleanupSelected.size} من {nameCleanupChanges.length})
            </label>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 6, maxHeight: '50vh', overflowY: 'auto' }}>
              {nameCleanupChanges.map(c => {
                const checked = nameCleanupSelected.has(c.id);
                return (
                  <label key={c.id} style={{
                    display: 'flex', alignItems: 'center', gap: 10, padding: '7px 10px', borderRadius: 8,
                    border: `1.5px solid ${checked ? '#7dd3fc' : '#e2e8f0'}`,
                    background: checked ? '#f0f9ff' : '#f8fafc', cursor: 'pointer', opacity: checked ? 1 : 0.6,
                  }}>
                    <input type="checkbox" checked={checked}
                      onChange={() => setNameCleanupSelected(prev => {
                        const next = new Set(prev);
                        if (next.has(c.id)) next.delete(c.id); else next.add(c.id);
                        return next;
                      })} />
                    <div style={{ flex: 1, minWidth: 0, fontSize: 13 }}>
                      <span style={{ color: '#94a3b8', textDecoration: 'line-through' }}>{c.oldName}</span>
                      {' '}←{' '}
                      <span style={{ color: '#0369a1', fontWeight: 700 }}>{c.newName}</span>
                      {c.areaName && <span style={{ color: '#94a3b8', fontSize: 11 }}> · 📍 {c.areaName}</span>}
                    </div>
                  </label>
                );
              })}
            </div>
          </>
        )}
        <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, marginTop: 16 }}>
          <button onClick={() => setShowNameCleanup(false)} style={btnSecondary}>إغلاق</button>
          {nameCleanupChanges.length > 0 && (
            <button onClick={applyNameCleanup} disabled={nameCleanupApplying || nameCleanupSelected.size === 0} style={btnPrimary}>
              {nameCleanupApplying ? `جاري التطبيق... (${nameCleanupProgress?.done ?? 0}/${nameCleanupProgress?.total ?? nameCleanupSelected.size})` : `✅ تطبيق (${nameCleanupSelected.size})`}
            </button>
          )}
        </div>
      </ModalOverlay>
    );
  }

  // ── Delete helpers ────────────────────────────────────────────
  const deleteSurvey = async (id: number) => {
    if (!confirm('حذف هذا السيرفي نهائياً؟ سيُحذف مع كل بياناته.')) return;
    await fetch(`/api/super-admin/surveys/${id}`, { method: 'DELETE', headers: H() });
    if (selectedSurvey?.id === id) setSelectedSurvey(null);
    fetchSurveys();
  };

  const deleteDoc = async (docId: number) => {
    if (!selectedSurvey || !confirm('حذف هذا الطبيب من السيرفي؟')) return;
    await fetch(`/api/super-admin/surveys/${selectedSurvey.id}/doctors/${docId}`, { method: 'DELETE', headers: H() });
    fetchSurvey(selectedSurvey.id);
  };

  const deletePharma = async (pharmaId: number) => {
    if (!selectedSurvey || !confirm('حذف هذه الصيدلية من السيرفي؟ سيُنقل الأطباء المرتبطون باسمها إلى أقرب اسم صيدلية مشابه، أو يبقون بلا اسم صيدلية إن لم يوجد شبيه.')) return;
    await fetch(`/api/super-admin/surveys/${selectedSurvey.id}/pharmacies/${pharmaId}`, { method: 'DELETE', headers: H() });
    setSelectedPharmaIds(prev => { const next = new Set(prev); next.delete(pharmaId); return next; });
    fetchSurvey(selectedSurvey.id);
  };

  const mergePharmacies = async (keepId: number, mergeIds: number[]) => {
    if (!selectedSurvey || !mergeIds.length) return;
    setMerging(true);
    try {
      const r = await fetch(`/api/super-admin/surveys/${selectedSurvey.id}/pharmacies/merge`, {
        method: 'POST', headers: H(), body: JSON.stringify({ keepId, mergeIds }),
      });
      const d = await r.json();
      if (!r.ok || !d.success) throw new Error(d.error || `خطأ ${r.status}`);
      alert(`✅ تم الدمج${d.reassignedDoctors ? ` — تم نقل ${d.reassignedDoctors} طبيب إلى الصيدلية الباقية` : ''}`);
      setShowMergePharma(false);
      setSelectedPharmaIds(new Set());
      fetchSurvey(selectedSurvey.id);
    } catch (e: any) {
      alert(`❌ فشل الدمج: ${e.message}`);
    } finally {
      setMerging(false);
    }
  };

  const toggleUserVisibility = async (userId: number, currentlyHidden: boolean) => {
    if (!selectedSurvey) return;
    const method = currentlyHidden ? 'DELETE' : 'POST';
    await fetch(`/api/super-admin/surveys/${selectedSurvey.id}/visibility/hide-user/${userId}`, { method, headers: H() });
    setVisUsers(v => v.map(u => u.id === userId ? { ...u, hidden: !currentlyHidden } : u));
  };

  const toggleOfficeVisibility = async (officeId: number, currentlyHidden: boolean) => {
    if (!selectedSurvey) return;
    const method = currentlyHidden ? 'DELETE' : 'POST';
    await fetch(`/api/super-admin/surveys/${selectedSurvey.id}/visibility/hide-office/${officeId}`, { method, headers: H() });
    setVisOffices(v => v.map(o => o.id === officeId ? { ...o, hidden: !currentlyHidden } : o));
  };

  // ── اقتراحات دمج ذكية للصيدليات المتشابهة ─────────────────────
  const loadPharmaSuggestions = useCallback(async () => {
    if (!selectedSurvey) return;
    setPharmaSuggestionsLoading(true);
    try {
      const r = await fetch(`/api/super-admin/surveys/${selectedSurvey.id}/pharmacies/merge-suggestions`, { headers: H() });
      const d = await r.json();
      if (d.success) { setPharmaSuggestions(d.data); setPharmaAutoMerged(d.autoMerged || 0); }
    } finally {
      setPharmaSuggestionsLoading(false);
    }
  }, [selectedSurvey?.id, H]);

  const suggestionGroupKey = (g: PharmaMergeSuggestion) => g.members.map(m => m.id).sort((a, b) => a - b).join('-');

  // ── تنظيف أسماء الصيدليات (إزالة بادئة ص/صيدلية/الاسم/العميل + توحيد ه↔ة) ──
  const loadNameCleanupPreview = useCallback(async () => {
    if (!selectedSurvey) return;
    setNameCleanupLoading(true);
    try {
      const r = await fetch(`/api/super-admin/surveys/${selectedSurvey.id}/pharmacies/cleanup-names/preview`, { headers: H() });
      const d = await r.json();
      if (d.success) {
        setNameCleanupChanges(d.data);
        setNameCleanupSelected(new Set(d.data.map((c: PharmaNameCleanupChange) => c.id)));
      }
    } finally {
      setNameCleanupLoading(false);
    }
  }, [selectedSurvey?.id, H]);

  // دفعات صغيرة (لا كل الأسماء بطلب واحد) — الخادم يعمل على VPS بذاكرة محدودة
  // (951MB) مُشترَك مع تطبيقات أخرى، وطلب واحد بآلاف الاستعلامات المتتالية قد
  // يستهلك وقتاً/ذاكرة تكفي لإسقاط العملية (لوحظ فعلاً: طلب دفعة 1379 اسم أدّى
  // لانقطاع الاتصال بمنتصف الطريق وصفحة خطأ HTML بدل JSON). العملية idempotent
  // (تعيد حساب الاسم النظيف وتتجاهل ما تغيّر فعلاً) فتكرار المحاولة على ما تبقّى آمن.
  const NAME_CLEANUP_BATCH_SIZE = 100;
  const applyNameCleanup = async () => {
    if (!selectedSurvey || nameCleanupSelected.size === 0) return;
    const allIds = [...nameCleanupSelected];
    setNameCleanupApplying(true);
    setNameCleanupProgress({ done: 0, total: allIds.length });
    let totalUpdated = 0, totalDoctors = 0, totalVisits = 0;
    try {
      for (let i = 0; i < allIds.length; i += NAME_CLEANUP_BATCH_SIZE) {
        const batch = allIds.slice(i, i + NAME_CLEANUP_BATCH_SIZE);
        const r = await fetch(`/api/super-admin/surveys/${selectedSurvey.id}/pharmacies/cleanup-names/apply`, {
          method: 'POST', headers: H(), body: JSON.stringify({ ids: batch }),
        });
        let d: any;
        try { d = await r.json(); } catch { throw new Error(`استجابة غير صالحة من الخادم (${r.status}) — أُنجزت ${totalUpdated} من ${allIds.length}، أعد المحاولة على البقية`); }
        if (!r.ok || !d.success) throw new Error(d.error || `خطأ ${r.status} — أُنجزت ${totalUpdated} من ${allIds.length}، أعد المحاولة على البقية`);
        totalUpdated += d.updated ?? 0;
        totalDoctors += d.affectedDoctors ?? 0;
        totalVisits  += d.affectedVisits ?? 0;
        setNameCleanupProgress({ done: Math.min(i + batch.length, allIds.length), total: allIds.length });
      }
      alert(`✅ تم تعديل ${totalUpdated} اسم${totalDoctors ? ` — تحديث ${totalDoctors} طبيب` : ''}${totalVisits ? ` و${totalVisits} زيارة` : ''}`);
      setShowNameCleanup(false);
      fetchSurvey(selectedSurvey.id);
    } catch (e: any) {
      alert(`❌ فشل التنظيف: ${e.message}`);
    } finally {
      setNameCleanupApplying(false);
      setNameCleanupProgress(null);
    }
  };

  // ── أطباء كل صيدلية (باسم الصيدلية) — لعرضهم عند الضغط على صف الصيدلية ─────
  const doctorsByPharmacyKey = useMemo(() => {
    const map = new Map<string, SurveyDoctor[]>();
    for (const d of selectedSurvey?.doctors ?? []) {
      const name = d.pharmacyName?.trim();
      if (!name) continue;
      const k = name.toLowerCase();
      if (!map.has(k)) map.set(k, []);
      map.get(k)!.push(d);
    }
    return map;
  }, [selectedSurvey?.doctors]);

  const togglePharmaExpand = (pharmaId: number) => {
    setExpandedPharmaIds(prev => {
      const next = new Set(prev);
      if (next.has(pharmaId)) next.delete(pharmaId); else next.add(pharmaId);
      return next;
    });
  };

  // ── Render ────────────────────────────────────────────────────
  if (showRepField) return <RepFieldSurveyAdmin onBack={() => setShowRepField(false)} />;
  if (!selectedSurvey) {
    // Surveys List View
    return (
      <div style={{ direction: 'rtl' }}>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 20 }}>
          <div>
            <h2 style={{ margin: 0, fontSize: 20, fontWeight: 800, color: '#1e1b4b' }}>🗂️ السيرفيات</h2>
            <p style={{ margin: '4px 0 0', fontSize: 13, color: '#64748b' }}>إدارة سيرفيات الأطباء والصيدليات المشتركة</p>
          </div>
          <button onClick={() => { setEditingSurvey(null); setShowSurveyForm(true); }} style={{ ...btnPrimary, padding: '10px 20px' }}>
            ➕ سيرفي جديد
          </button>
        </div>

        {loading ? <Spinner /> : surveys.length === 0 ? (
          <div style={{ textAlign: 'center', padding: 60, color: apiError ? '#ef4444' : '#94a3b8', fontSize: 15 }}>
            {apiError
              ? <><div style={{ fontSize: 18, marginBottom: 8 }}>⚠️</div><div>خطأ في الاتصال بالخادم:</div><div style={{ fontSize: 12, marginTop: 4, fontFamily: 'monospace', background: '#fef2f2', padding: '6px 12px', borderRadius: 8, display: 'inline-block', marginTop: 8 }}>{apiError}</div></>
              : 'لا توجد سيرفيات بعد — أنشئ أول سيرفي الآن'}
          </div>
        ) : (
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(300px,1fr))', gap: 16 }}>
            <div style={{
              background: '#fff', border: '1.5px solid #e8edf5', borderRadius: 14,
              padding: 18, boxShadow: '0 2px 10px rgba(99,102,241,0.06)',
            }}>
              <div style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: 10 }}>
                <div style={{ flex: 1 }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 4 }}>
                    <span style={{ fontSize: 16, fontWeight: 800, color: '#1e1b4b' }}>سيرفي المندوبين</span>
                    <Badge text="ميداني" color="#0ea5e9" />
                  </div>
                  <p style={{ margin: '0 0 10px', fontSize: 12, color: '#64748b', lineHeight: 1.5 }}>ما سجّله المندوبون من صفحة «سيرفي المندوب»</p>
                  <div style={{ display: 'flex', gap: 12 }}>
                    <span style={{ fontSize: 12, color: '#6366f1', fontWeight: 600 }}>🩺 {repFieldStats?.doctors ?? '…'} طبيب</span>
                    <span style={{ fontSize: 12, color: '#f97316', fontWeight: 600 }}>🏪 {repFieldStats?.pharmacies ?? '…'} صيدلية</span>
                    <span style={{ fontSize: 12, color: '#64748b', fontWeight: 600 }}>👤 {repFieldStats?.reps ?? '…'} مندوب</span>
                  </div>
                </div>
                <button onClick={() => setShowRepField(true)} style={{ ...btnPrimary, padding: '6px 12px', fontSize: 12 }}>إدارة</button>
              </div>
            </div>
            {surveys.map(s => (
              <div key={s.id} style={{
                background: '#fff', border: '1.5px solid #e8edf5', borderRadius: 14,
                padding: 18, boxShadow: '0 2px 10px rgba(99,102,241,0.06)',
                transition: 'box-shadow .2s', cursor: 'pointer',
              }}
                onMouseEnter={e => (e.currentTarget.style.boxShadow = '0 6px 24px rgba(99,102,241,0.14)')}
                onMouseLeave={e => (e.currentTarget.style.boxShadow = '0 2px 10px rgba(99,102,241,0.06)')}
              >
                <div style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: 10 }}>
                  <div style={{ flex: 1 }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 4 }}>
                      <span style={{ fontSize: 16, fontWeight: 800, color: '#1e1b4b' }}>{s.name}</span>
                      <Badge text={s.isActive ? 'نشط' : 'موقف'} color={s.isActive ? '#10b981' : '#94a3b8'} />
                    </div>
                    {s.description && <p style={{ margin: '0 0 10px', fontSize: 12, color: '#64748b', lineHeight: 1.5 }}>{s.description}</p>}
                    <div style={{ display: 'flex', gap: 12 }}>
                      {s.surveyType === 'drug_prices'
                        ? <span style={{ fontSize: 12, color: '#059669', fontWeight: 600 }}>💊 أسعار الأدوية</span>
                        : <>
                            <span style={{ fontSize: 12, color: '#6366f1', fontWeight: 600 }}>🩺 {s._count?.doctors ?? 0} طبيب</span>
                            <span style={{ fontSize: 12, color: '#f97316', fontWeight: 600 }}>🏪 {s._count?.pharmacies ?? 0} صيدلية</span>
                          </>
                      }
                    </div>
                  </div>
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                    <button onClick={e => { e.stopPropagation(); openSurvey(s); }} style={{ ...btnPrimary, padding: '6px 12px', fontSize: 12 }}>إدارة</button>
                    <button onClick={e => { e.stopPropagation(); setEditingSurvey(s); setShowSurveyForm(true); }} style={{ ...btnSecondary, padding: '6px 12px', fontSize: 12 }}>تعديل</button>
                    <button onClick={e => { e.stopPropagation(); deleteSurvey(s.id); }} style={{ ...btnDanger, padding: '6px 12px', fontSize: 12 }}>حذف</button>
                  </div>
                </div>
              </div>
            ))}
          </div>
        )}

        {showSurveyForm && <SurveyForm />}
      </div>
    );
  }

  // ── Survey Detail View ────────────────────────────────────────

  // Drug Entry Form (inside detail view scope)
  function DrugEntryForm() {
    const [form, setForm] = useState({
      brandName:                editingDrugEntry?.brandName ?? '',
      scientificName:           editingDrugEntry?.scientificName ?? '',
      company:                  editingDrugEntry?.company ?? '',
      dosageForm:               editingDrugEntry?.dosageForm ?? '',
      packaging:                editingDrugEntry?.packaging ?? '',
      priceOfficeToWholesaler:  editingDrugEntry?.priceOfficeToWholesaler?.toString() ?? '',
      priceWholesalerToPharmacy:editingDrugEntry?.priceWholesalerToPharmacy?.toString() ?? '',
      pricePharmacyToPatient:   editingDrugEntry?.pricePharmacyToPatient?.toString() ?? '',
      notes:                    editingDrugEntry?.notes ?? '',
    });
    const [saving, setSaving] = useState(false);
    const set = (k: string) => (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => setForm(f => ({ ...f, [k]: e.target.value }));

    const save = async () => {
      if (!form.brandName.trim() || !selectedSurvey) return;
      setSaving(true);
      const url    = editingDrugEntry ? `/api/super-admin/surveys/${selectedSurvey.id}/drug-entries/${editingDrugEntry.id}` : `/api/super-admin/surveys/${selectedSurvey.id}/drug-entries`;
      const method = editingDrugEntry ? 'PUT' : 'POST';
      const body = {
        brandName:                form.brandName.trim(),
        scientificName:           form.scientificName.trim() || null,
        company:                  form.company.trim() || null,
        dosageForm:               form.dosageForm.trim() || null,
        packaging:                form.packaging.trim() || null,
        priceOfficeToWholesaler:  form.priceOfficeToWholesaler  ? Number(form.priceOfficeToWholesaler)  : null,
        priceWholesalerToPharmacy:form.priceWholesalerToPharmacy? Number(form.priceWholesalerToPharmacy): null,
        pricePharmacyToPatient:   form.pricePharmacyToPatient   ? Number(form.pricePharmacyToPatient)   : null,
        notes:                    form.notes.trim() || null,
      };
      try {
        const r = await fetch(url, { method, headers: H(), body: JSON.stringify(body) });
        const d = await r.json();
        if (!r.ok || !d.success) { alert(`❌ فشل الحفظ: ${d?.error || r.status}`); setSaving(false); return; }
        setShowDrugEntryForm(false); setEditingDrugEntry(null);
        fetchDrugEntries(selectedSurvey.id);
      } catch { alert('❌ تعذّر الاتصال'); }
      setSaving(false);
    };

    const inputSt = { ...inputStyle, marginBottom: 0 };
    return (
      <ModalOverlay onClose={() => { setShowDrugEntryForm(false); setEditingDrugEntry(null); }}>
        <h3 style={{ margin: '0 0 16px', fontSize: 15, fontWeight: 800, color: '#1e1b4b' }}>
          {editingDrugEntry ? '✏️ تعديل دواء' : '➕ إضافة دواء'}
        </h3>
        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
          <div style={{ gridColumn: '1/-1' }}>
            <label style={{ fontSize: 12, fontWeight: 600, color: '#374151', display: 'block', marginBottom: 4 }}>الاسم التجاري *</label>
            <input value={form.brandName} onChange={set('brandName')} placeholder="مثال: Lipitor 20mg" style={inputSt} />
          </div>
          <div style={{ gridColumn: '1/-1' }}>
            <label style={{ fontSize: 12, fontWeight: 600, color: '#6366f1', display: 'block', marginBottom: 4 }}>الاسم العلمي (Scientific Name)</label>
            <input value={form.scientificName} onChange={set('scientificName')} placeholder="مثال: Atorvastatin" style={inputSt} />
          </div>
          <div>
            <label style={{ fontSize: 12, fontWeight: 600, color: '#374151', display: 'block', marginBottom: 4 }}>الشركة / المصنع</label>
            <input value={form.company} onChange={set('company')} placeholder="مثال: Pfizer" style={inputSt} />
          </div>
          <div>
            <label style={{ fontSize: 12, fontWeight: 600, color: '#374151', display: 'block', marginBottom: 4 }}>الشكل الدوائي</label>
            <input value={form.dosageForm} onChange={set('dosageForm')} placeholder="مثال: أقراص" style={inputSt} />
          </div>
          <div>
            <label style={{ fontSize: 12, fontWeight: 600, color: '#374151', display: 'block', marginBottom: 4 }}>التعبئة</label>
            <input value={form.packaging} onChange={set('packaging')} placeholder="مثال: 30 قرص" style={inputSt} />
          </div>
          <div>
            <label style={{ fontSize: 12, fontWeight: 600, color: '#059669', display: 'block', marginBottom: 4 }}>سعر المكتب ← المذخر</label>
            <input type="number" step="0.001" value={form.priceOfficeToWholesaler} onChange={set('priceOfficeToWholesaler')} placeholder="0.000" style={inputSt} />
          </div>
          <div>
            <label style={{ fontSize: 12, fontWeight: 600, color: '#d97706', display: 'block', marginBottom: 4 }}>سعر المذخر ← الصيدلية</label>
            <input type="number" step="0.001" value={form.priceWholesalerToPharmacy} onChange={set('priceWholesalerToPharmacy')} placeholder="0.000" style={inputSt} />
          </div>
          <div>
            <label style={{ fontSize: 12, fontWeight: 600, color: '#dc2626', display: 'block', marginBottom: 4 }}>سعر الصيدلية ← المريض</label>
            <input type="number" step="0.001" value={form.pricePharmacyToPatient} onChange={set('pricePharmacyToPatient')} placeholder="0.000" style={inputSt} />
          </div>
          <div style={{ gridColumn: '1/-1' }}>
            <label style={{ fontSize: 12, fontWeight: 600, color: '#374151', display: 'block', marginBottom: 4 }}>ملاحظات</label>
            <textarea value={form.notes} onChange={set('notes')} rows={2} style={{ ...inputSt, resize: 'vertical' }} />
          </div>
        </div>
        <div style={{ display: 'flex', gap: 10, justifyContent: 'flex-end', marginTop: 14 }}>
          <button onClick={() => { setShowDrugEntryForm(false); setEditingDrugEntry(null); }} style={btnSecondary}>إلغاء</button>
          <button onClick={save} disabled={saving || !form.brandName.trim()} style={btnPrimary}>{saving ? 'جاري الحفظ...' : 'حفظ'}</button>
        </div>
      </ModalOverlay>
    );
  }

  const tabs: { id: typeof tab; label: string; icon: string }[] = selectedSurvey.surveyType === 'drug_prices'
    ? [
        { id: 'drug_prices', label: `أسعار الأدوية (${(selectedSurvey._count as any)?.drugEntries ?? drugEntriesTotal})`, icon: '💊' },
        { id: 'visibility',  label: 'الصلاحيات',                                          icon: '👁️' },
        { id: 'logs',        label: 'سجل التعديلات',                                      icon: '📋' },
      ]
    : [
        { id: 'doctors',    label: `الأطباء (${selectedSurvey.doctors.length})`,       icon: '🩺' },
        { id: 'pharmacies', label: `الصيدليات (${selectedSurvey.pharmacies.length})`,  icon: '🏪' },
        { id: 'sync',       label: 'التحديثات الواردة',                                  icon: '🔄' },
        { id: 'visibility', label: 'الصلاحيات',                                         icon: '👁️' },
        { id: 'logs',       label: 'سجل التعديلات',                                     icon: '📋' },
      ];

  return (
    <div style={{ direction: 'rtl' }}>
      {/* Header */}
      <div style={{ display: 'flex', alignItems: 'center', gap: 12, marginBottom: 20 }}>
        <button onClick={() => setSelectedSurvey(null)} style={{ ...btnSecondary, padding: '8px 14px' }}>← رجوع</button>
        <div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <h2 style={{ margin: 0, fontSize: 18, fontWeight: 800, color: '#1e1b4b' }}>{selectedSurvey.name}</h2>
            <Badge text={selectedSurvey.isActive ? 'نشط' : 'موقف'} color={selectedSurvey.isActive ? '#10b981' : '#94a3b8'} />
          </div>
          {selectedSurvey.description && <p style={{ margin: '2px 0 0', fontSize: 12, color: '#64748b' }}>{selectedSurvey.description}</p>}
        </div>
        <button onClick={() => { setEditingSurvey(selectedSurvey); setShowSurveyForm(true); }} style={{ ...btnSecondary, padding: '8px 14px', marginRight: 'auto' }}>✏️ تعديل</button>
      </div>

      {/* Tabs */}
      <div style={{ display: 'flex', gap: 4, borderBottom: '2px solid #e8edf5', marginBottom: 20 }}>
        {tabs.map(t => (
          <button key={t.id} onClick={() => setTab(t.id)} style={{
            padding: '10px 16px', border: 'none', cursor: 'pointer', fontWeight: 700, fontSize: 13,
            background: 'transparent', borderBottom: tab === t.id ? '2px solid #6366f1' : '2px solid transparent',
            color: tab === t.id ? '#6366f1' : '#64748b', marginBottom: -2, transition: 'all .15s',
          }}>
            {t.icon} {t.label}
          </button>
        ))}
      </div>

      {/* Doctors Tab */}
      {tab === 'doctors' && (
        <div>
          <div style={{ display: 'flex', gap: 10, alignItems: 'center', marginBottom: 14, flexWrap: 'wrap' }}>
            <input
              value={docSearch}
              onChange={e => setDocSearch(e.target.value)}
              placeholder="🔍 بحث باسم الطبيب، الاختصاص، المنطقة، الصيدلية..."
              style={{ flex: 1, minWidth: 220, padding: '9px 14px', border: '1.5px solid #e2e8f0', borderRadius: 10, fontSize: 13, outline: 'none', direction: 'rtl' }}
            />
            {docSearch && (
              <span style={{ fontSize: 12, color: '#6366f1', fontWeight: 600, whiteSpace: 'nowrap' }}>
                {selectedSurvey.doctors.filter(d => {
                  const q = docSearch.trim().toLowerCase();
                  return (d.name?.toLowerCase().includes(q) || d.specialty?.toLowerCase().includes(q) || d.areaName?.toLowerCase().includes(q) || d.pharmacyName?.toLowerCase().includes(q) || d.zoneName?.toLowerCase().includes(q) || d.phone?.toLowerCase().includes(q));
                }).length} نتيجة
              </span>
            )}
            <div style={{ display: 'flex', gap: 8, marginRight: 'auto' }}>
              <button
                onClick={() => { setShowCoverage(true); loadCoverage(selectedSurvey.id, coverageUserId); }}
                style={{ ...btnSecondary, padding: '9px 18px', borderColor: '#f59e0b', color: '#b45309' }}
              >🔍 فحص الظهور</button>
              <InactiveToggle on={showInactive} onChange={v => { setShowInactive(v); fetchSurvey(selectedSurvey.id, v); }} />
              <button onClick={() => downloadTemplate('doctors')} style={{ ...btnSecondary, padding: '9px 18px' }}>📄 نموذج Excel</button>
              <button onClick={() => docFileRef.current?.click()} style={{ ...btnSecondary, padding: '9px 18px' }}>📥 استيراد Excel</button>
              <input ref={docFileRef} type="file" accept=".xlsx,.xls" style={{ display: 'none' }} onChange={handleDocExcel} />
              <button onClick={() => { setEditingDoc(null); setShowDocForm(true); }} style={{ ...btnPrimary, padding: '9px 18px' }}>➕ إضافة طبيب</button>
            </div>
          </div>
          {selectedSurvey.doctors.length === 0 ? (
            <div style={{ textAlign: 'center', padding: 40, color: '#94a3b8' }}>لا يوجد أطباء في هذا السيرفي بعد</div>
          ) : (() => {
            const q = docSearch.trim().toLowerCase();
            const filtered = q
              ? selectedSurvey.doctors.filter(d =>
                  d.name?.toLowerCase().includes(q) ||
                  d.specialty?.toLowerCase().includes(q) ||
                  d.areaName?.toLowerCase().includes(q) ||
                  d.pharmacyName?.toLowerCase().includes(q) ||
                  d.zoneName?.toLowerCase().includes(q) ||
                  d.phone?.toLowerCase().includes(q)
                )
              : selectedSurvey.doctors;
            return (
            <div style={{ overflowX: 'auto' }}>
              {filtered.length === 0 && (
                <div style={{ textAlign: 'center', padding: 30, color: '#94a3b8', fontSize: 13 }}>لا توجد نتائج تطابق "{docSearch}"</div>
              )}
              {filtered.length > 0 && (
              <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 13 }}>
                <thead>
                  <tr style={{ background: '#f8fafc' }}>
                    {['الاسم','الاختصاص','المنطقة','الصيدلية','الكلاس','الزون','الهاتف','آخر تعديل',''].map(h => (
                      <th key={h} style={{ padding: '10px 12px', textAlign: 'right', fontWeight: 700, color: '#374151', borderBottom: '2px solid #e8edf5', whiteSpace: 'nowrap' }}>{h}</th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {filtered.map(d => (
                    <tr key={d.id} style={{ borderBottom: '1px solid #f1f5f9', ...(d.isActive === false ? inactiveRowStyle : {}) }}
                      onMouseEnter={e => (e.currentTarget.style.background = '#f8fafc')}
                      onMouseLeave={e => (e.currentTarget.style.background = '')}>
                      <td style={{ padding: '10px 12px', fontWeight: 700, color: '#1e293b' }}>{d.name}</td>
                      <td style={{ padding: '10px 12px', color: '#64748b' }}>{d.specialty || '—'}</td>
                      <td style={{ padding: '10px 12px', color: '#64748b' }}>{d.areaName || '—'}</td>
                      <td style={{ padding: '10px 12px', color: '#64748b' }}>{d.pharmacyName || '—'}</td>
                      <td style={{ padding: '10px 12px', color: '#64748b' }}>{d.className || '—'}</td>
                      <td style={{ padding: '10px 12px', color: '#64748b' }}>{d.zoneName || '—'}</td>
                      <td style={{ padding: '10px 12px', color: '#64748b' }}>{d.phone || '—'}</td>
                      <td style={{ padding: '10px 12px', color: '#94a3b8', fontSize: 11 }}>
                        {d.lastEditedBy ? (
                          <span>{d.lastEditedBy.displayName || d.lastEditedBy.username}<br />{d.lastEditedAt ? new Date(d.lastEditedAt).toLocaleDateString('ar-IQ') : ''}</span>
                        ) : '—'}
                      </td>
                      <td style={{ padding: '10px 12px' }}>
                        <div style={{ display: 'flex', gap: 6 }}>
                          {(d as any).isActive === false ? (
                            <button onClick={() => restoreRow('doctors', d.id)} style={{ ...btnSecondary, padding: '4px 10px', fontSize: 11, borderColor: '#86efac', color: '#047857' }}>إرجاع</button>
                          ) : (<>
                            <button onClick={() => { setEditingDoc(d); setShowDocForm(true); }} style={{ ...btnSecondary, padding: '4px 10px', fontSize: 11 }}>تعديل</button>
                            <button onClick={() => deleteDoc(d.id)} style={{ ...btnDanger, padding: '4px 10px', fontSize: 11 }}>حذف</button>
                          </>)}
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
              )}
            </div>
            );
          })()}
        </div>
      )}

      {/* Pharmacies Tab */}
      {tab === 'pharmacies' && (
        <div>
          <div style={{ display: 'flex', gap: 10, alignItems: 'center', marginBottom: 14, flexWrap: 'wrap' }}>
            <input
              value={pharmaSearch}
              onChange={e => setPharmaSearch(e.target.value)}
              placeholder="🔍 بحث باسم الصيدلية أو المنطقة..."
              style={{ flex: 1, minWidth: 220, padding: '9px 14px', border: '1.5px solid #e2e8f0', borderRadius: 10, fontSize: 13, outline: 'none', direction: 'rtl' }}
            />
            <InactiveToggle on={showInactive} onChange={v => { setShowInactive(v); fetchSurvey(selectedSurvey.id, v); }} />
            {pharmaSearch && (
              <span style={{ fontSize: 12, color: '#6366f1', fontWeight: 600, whiteSpace: 'nowrap' }}>
                {selectedSurvey.pharmacies.filter(p => {
                  const q = pharmaSearch.trim().toLowerCase();
                  return (p.name?.toLowerCase().includes(q) || p.areaName?.toLowerCase().includes(q) || p.ownerName?.toLowerCase().includes(q) || p.pharmacyName?.toLowerCase().includes(q) || p.phone?.toLowerCase().includes(q));
                }).length} نتيجة
              </span>
            )}
            {selectedPharmaIds.size > 0 && (
              <span style={{ fontSize: 12, color: '#4338ca', fontWeight: 700, whiteSpace: 'nowrap', background: '#eef2ff', border: '1px solid #c7d2fe', borderRadius: 20, padding: '3px 10px' }}>
                ✓ محدَّد: {selectedPharmaIds.size}
                <button onClick={() => setSelectedPharmaIds(new Set())} style={{ marginRight: 6, border: 'none', background: 'none', color: '#4338ca', cursor: 'pointer', fontWeight: 700, textDecoration: 'underline' }}>إلغاء التحديد</button>
              </span>
            )}
            <div style={{ display: 'flex', gap: 8, marginRight: 'auto' }}>
              <button onClick={fillPharmaciesFromDoctors} disabled={fillingFromDoctors} style={{ ...btnSecondary, padding: '9px 18px', background: '#f0fdf4', border: '1px solid #86efac', color: '#16a34a' }}>
                {fillingFromDoctors ? '⏳ جاري الملء...' : '🔄 ملء من الأطباء'}
              </button>
              <button onClick={() => setShowMergePharma(true)} disabled={selectedPharmaIds.size < 2} style={{ ...btnSecondary, padding: '9px 18px', borderColor: '#6366f1', color: '#4338ca' }}>
                🔗 دمج المحدَّد{selectedPharmaIds.size >= 2 ? ` (${selectedPharmaIds.size})` : ''}
              </button>
              <button onClick={() => { setShowMergeSuggestions(true); loadPharmaSuggestions(); }} style={{ ...btnSecondary, padding: '9px 18px', borderColor: '#f59e0b', color: '#b45309' }}>
                💡 اقتراحات دمج ذكية
              </button>
              <button onClick={() => { setShowNameCleanup(true); loadNameCleanupPreview(); }} style={{ ...btnSecondary, padding: '9px 18px', borderColor: '#0ea5e9', color: '#0369a1' }}>
                🧹 تنظيف الأسماء
              </button>
              <button onClick={() => downloadTemplate('pharmacies')} style={{ ...btnSecondary, padding: '9px 18px' }}>📄 نموذج Excel</button>
              <button onClick={() => pharmaFileRef.current?.click()} style={{ ...btnSecondary, padding: '9px 18px' }}>📥 استيراد Excel</button>
              <input ref={pharmaFileRef} type="file" accept=".xlsx,.xls" style={{ display: 'none' }} onChange={handlePharmaExcel} />
              <button onClick={() => { setEditingPharma(null); setShowPharmaForm(true); }} style={{ ...btnPrimary, padding: '9px 18px' }}>➕ إضافة صيدلية</button>
            </div>
          </div>
          {selectedSurvey.pharmacies.length === 0 ? (
            <div style={{ textAlign: 'center', padding: 40, color: '#94a3b8' }}>لا توجد صيدليات في هذا السيرفي بعد</div>
          ) : (() => {
            const q = pharmaSearch.trim().toLowerCase();
            const filtered = q
              ? selectedSurvey.pharmacies.filter(p =>
                  p.name?.toLowerCase().includes(q) ||
                  p.areaName?.toLowerCase().includes(q) ||
                  p.ownerName?.toLowerCase().includes(q) ||
                  p.pharmacyName?.toLowerCase().includes(q) ||
                  p.phone?.toLowerCase().includes(q)
                )
              : selectedSurvey.pharmacies;
            return (
            <div style={{ overflowX: 'auto' }}>
              {filtered.length === 0 && (
                <div style={{ textAlign: 'center', padding: 30, color: '#94a3b8', fontSize: 13 }}>لا توجد نتائج تطابق "{pharmaSearch}"</div>
              )}
              {filtered.length > 0 && (
              <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 13 }}>
                <thead>
                  <tr style={{ background: '#f8fafc' }}>
                    <th style={{ padding: '10px 12px', textAlign: 'right', borderBottom: '2px solid #e8edf5', width: 1 }}>
                      <input
                        type="checkbox"
                        checked={filtered.length > 0 && filtered.every(p => selectedPharmaIds.has(p.id))}
                        onChange={e => {
                          setSelectedPharmaIds(prev => {
                            const next = new Set(prev);
                            if (e.target.checked) filtered.forEach(p => next.add(p.id));
                            else filtered.forEach(p => next.delete(p.id));
                            return next;
                          });
                        }}
                        style={{ width: 15, height: 15, cursor: 'pointer' }}
                      />
                    </th>
                    {['الاسم','صاحب الصيدلية','الصيدلية','الهاتف','العنوان','المنطقة','آخر تعديل',''].map(h => (
                      <th key={h} style={{ padding: '10px 12px', textAlign: 'right', fontWeight: 700, color: '#374151', borderBottom: '2px solid #e8edf5', whiteSpace: 'nowrap' }}>{h}</th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {filtered.map(p => {
                    const linkedDoctors = doctorsByPharmacyKey.get(p.name.trim().toLowerCase()) ?? [];
                    const expanded = expandedPharmaIds.has(p.id);
                    return (
                    <Fragment key={p.id}>
                    <tr style={{ borderBottom: expanded ? 'none' : '1px solid #f1f5f9', background: selectedPharmaIds.has(p.id) ? '#eef2ff' : undefined, ...(p.isActive === false ? inactiveRowStyle : {}) }}
                      onMouseEnter={e => { if (!selectedPharmaIds.has(p.id)) e.currentTarget.style.background = '#f8fafc'; }}
                      onMouseLeave={e => { if (!selectedPharmaIds.has(p.id)) e.currentTarget.style.background = ''; }}>
                      <td style={{ padding: '10px 12px' }}>
                        <input
                          type="checkbox"
                          checked={selectedPharmaIds.has(p.id)}
                          onChange={e => {
                            setSelectedPharmaIds(prev => {
                              const next = new Set(prev);
                              if (e.target.checked) next.add(p.id); else next.delete(p.id);
                              return next;
                            });
                          }}
                          style={{ width: 15, height: 15, cursor: 'pointer' }}
                        />
                      </td>
                      <td style={{ padding: '10px 12px' }}>
                        <button
                          onClick={() => togglePharmaExpand(p.id)}
                          title="عرض الأطباء المرتبطين بهذه الصيدلية"
                          style={{
                            display: 'flex', alignItems: 'center', gap: 6, border: 'none', background: 'none',
                            cursor: 'pointer', padding: 0, fontWeight: 700, color: '#1e293b', fontSize: 13,
                          }}
                        >
                          <span style={{ fontSize: 10, color: '#94a3b8', transform: expanded ? 'rotate(90deg)' : 'none', transition: 'transform .15s' }}>◀</span>
                          {p.name}
                          <span style={{
                            fontSize: 10.5, fontWeight: 700, borderRadius: 20, padding: '1px 7px',
                            background: linkedDoctors.length ? '#eef2ff' : '#f1f5f9',
                            color: linkedDoctors.length ? '#4338ca' : '#94a3b8',
                          }}>👨‍⚕️ {linkedDoctors.length}</span>
                        </button>
                      </td>
                      <td style={{ padding: '10px 12px', color: '#64748b' }}>{p.ownerName || '—'}</td>
                      <td style={{ padding: '10px 12px', color: '#64748b' }}>{p.pharmacyName || '—'}</td>
                      <td style={{ padding: '10px 12px', color: '#64748b' }}>{p.phone || '—'}</td>
                      <td style={{ padding: '10px 12px', color: '#64748b' }}>{p.address || '—'}</td>
                      <td style={{ padding: '10px 12px', color: '#64748b' }}>{p.areaName || '—'}</td>
                      <td style={{ padding: '10px 12px', color: '#94a3b8', fontSize: 11 }}>
                        {p.lastEditedBy ? (
                          <span>{p.lastEditedBy.displayName || p.lastEditedBy.username}<br />{p.lastEditedAt ? new Date(p.lastEditedAt).toLocaleDateString('ar-IQ') : ''}</span>
                        ) : '—'}
                      </td>
                      <td style={{ padding: '10px 12px' }}>
                        <div style={{ display: 'flex', gap: 6 }}>
                          <button onClick={() => { setEditingPharma(p); setShowPharmaForm(true); }} style={{ ...btnSecondary, padding: '4px 10px', fontSize: 11 }}>تعديل</button>
                          {(p as any).isActive === false
                            ? <button onClick={() => restoreRow('pharmacies', p.id)} style={{ ...btnSecondary, padding: '4px 10px', fontSize: 11, borderColor: '#86efac', color: '#047857' }}>إرجاع</button>
                            : <button onClick={() => deletePharma(p.id)} style={{ ...btnDanger, padding: '4px 10px', fontSize: 11 }}>حذف</button>}
                        </div>
                      </td>
                    </tr>
                    {expanded && (
                      <tr style={{ borderBottom: '1px solid #f1f5f9' }}>
                        <td></td>
                        <td colSpan={8} style={{ padding: '4px 12px 14px' }}>
                          {linkedDoctors.length === 0 ? (
                            <div style={{ fontSize: 12, color: '#94a3b8' }}>لا يوجد أطباء مرتبطون بهذا الاسم</div>
                          ) : (
                            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
                              {linkedDoctors.map(d => (
                                <span key={d.id} style={{
                                  fontSize: 11.5, fontWeight: 600, color: '#334155', background: '#f1f5f9',
                                  border: '1px solid #e2e8f0', borderRadius: 20, padding: '3px 10px',
                                }}>
                                  {d.name}{d.areaName ? <span style={{ color: '#94a3b8', fontWeight: 500 }}> · {d.areaName}</span> : ''}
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
              )}
            </div>
            );
          })()}
        </div>
      )}

      {/* Visibility Tab */}
      {tab === 'sync' && (
        <SurveySyncPanel surveyId={selectedSurvey.id} surveyName={selectedSurvey.name} H={H} />
      )}

      {tab === 'visibility' && (
        <div>
          {visLoading ? <Spinner /> : (
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 20 }}>
              {/* Users */}
              <div>
                <h4 style={{ margin: '0 0 14px', fontWeight: 800, color: '#1e1b4b', fontSize: 14 }}>👥 المستخدمون</h4>
                <div style={{ maxHeight: 400, overflowY: 'auto', border: '1px solid #e8edf5', borderRadius: 10 }}>
                  {visUsers.map(u => (
                    <div key={u.id} style={{
                      display: 'flex', alignItems: 'center', justifyContent: 'space-between',
                      padding: '10px 14px', borderBottom: '1px solid #f1f5f9',
                    }}>
                      <div>
                        <div style={{ fontWeight: 600, fontSize: 13, color: '#1e293b' }}>{u.displayName || u.username}</div>
                        <div style={{ fontSize: 11, color: '#94a3b8' }}>{u.role} {u.officeId ? `· مكتب #${u.officeId}` : ''}</div>
                      </div>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                        {u.hidden && <Badge text="مخفي" color="#ef4444" />}
                        <button
                          onClick={() => toggleUserVisibility(u.id, u.hidden)}
                          style={u.hidden ? { ...btnPrimary, padding: '5px 12px', fontSize: 11 } : { ...btnDanger, padding: '5px 12px', fontSize: 11 }}>
                          {u.hidden ? '✅ إظهار' : '🚫 إخفاء'}
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              </div>
              {/* Offices */}
              <div>
                <h4 style={{ margin: '0 0 14px', fontWeight: 800, color: '#1e1b4b', fontSize: 14 }}>🏢 المكاتب</h4>
                <p style={{ margin: '0 0 10px', fontSize: 12, color: '#64748b' }}>إخفاء المكتب يخفي السيرفي عن جميع مستخدمي ذلك المكتب</p>
                <div style={{ maxHeight: 400, overflowY: 'auto', border: '1px solid #e8edf5', borderRadius: 10 }}>
                  {visOffices.map(o => (
                    <div key={o.id} style={{
                      display: 'flex', alignItems: 'center', justifyContent: 'space-between',
                      padding: '10px 14px', borderBottom: '1px solid #f1f5f9',
                    }}>
                      <div style={{ fontWeight: 600, fontSize: 13, color: '#1e293b' }}>{o.name}</div>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                        {o.hidden && <Badge text="مخفي" color="#ef4444" />}
                        <button
                          onClick={() => toggleOfficeVisibility(o.id, o.hidden)}
                          style={o.hidden ? { ...btnPrimary, padding: '5px 12px', fontSize: 11 } : { ...btnDanger, padding: '5px 12px', fontSize: 11 }}>
                          {o.hidden ? '✅ إظهار' : '🚫 إخفاء'}
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            </div>
          )}
        </div>
      )}

      {/* Drug Prices Tab */}
      {tab === 'drug_prices' && (
        <div>
          {/* toolbar */}
          <div style={{ display: 'flex', gap: 10, alignItems: 'center', marginBottom: 14, flexWrap: 'wrap' }}>
            <input
              value={drugEntrySearch}
              onChange={e => {
                const val = e.target.value;
                setDrugEntrySearch(val);
                // debounce server-side search
                if (drugSearchTimer.current) clearTimeout(drugSearchTimer.current);
                drugSearchTimer.current = setTimeout(() => {
                  if (selectedSurvey) { setDrugEntriesPage(1); fetchDrugEntries(selectedSurvey.id, val, 1); }
                }, 400);
              }}
              placeholder="🔍 بحث بالاسم التجاري، الشركة، الشكل الدوائي..."
              style={{ flex: 1, minWidth: 220, padding: '9px 14px', border: '1.5px solid #e2e8f0', borderRadius: 10, fontSize: 13, outline: 'none', direction: 'rtl', position: 'relative', zIndex: 1 }}
            />
            {drugEntrySearch && (
              <button onClick={() => {
                setDrugEntrySearch('');
                if (selectedSurvey) fetchDrugEntries(selectedSurvey.id, '', 1);
              }} style={{ ...btnSecondary, padding: '9px 12px', fontSize: 12 }}>✕ مسح</button>
            )}
            <div style={{ display: 'flex', gap: 8, marginRight: 'auto' }}>
              <button onClick={() => {
                const hdrs = ['الاسم التجاري','الاسم العلمي','الشكل الدوائي','التعبئة','اسم الشركة/المصنع','سعر المكتب->المذخر','سعر المذخر->الصيدلية','سعر الصيدلية->المريض'];
                const ex   = ['Lipitor 20mg','Atorvastatin','أقراص','30 قرص','Pfizer','5.000','6.500','8.750'];
                const wb = XLSX.utils.book_new();
                XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([hdrs, ex]), 'أسعار الأدوية');
                XLSX.writeFile(wb, 'نموذج_أسعار_الأدوية.xlsx');
              }} style={{ ...btnSecondary, padding: '9px 18px' }}>📄 نموذج Excel</button>
              <button onClick={() => drugFileRef.current?.click()} style={{ ...btnSecondary, padding: '9px 18px' }}>📥 استيراد Excel</button>
              <input ref={drugFileRef} type="file" accept=".xlsx,.xls" style={{ display: 'none' }} onChange={async e => {
                const file = e.target.files?.[0]; if (!file) return;
                try {
                  const rows = await parseExcelFile(file);
                  if (!rows.length) { alert('⚠️ الملف فارغ أو لا يحتوي على بيانات. تأكد من أن الملف يحتوي على صفوف بيانات.'); e.target.value = ''; return; }
                  // Smart header detection — keyword-based + numeric fallback
                  const allRows = rows as Record<string,unknown>[];
                  const headerMap = buildDrugHeaderMap(allRows[0], allRows);
                  setDetectedDrugFields(headerMap);
                  setImportDrugMode('insert');
                  const mapped = allRows
                    .map(r => smartMapDrugRow(r, headerMap))
                    .filter(r => r.brandName && String(r.brandName).trim());
                  if (!mapped.length) {
                    alert('⚠️ لم يتم التعرف على عمود "الاسم التجاري" في الملف.\n\nتأكد أن ترويسات الأعمدة تحتوي على كلمات مثل:\n• الاسم التجاري\n• brand name\n• drug name\n\nيمكنك تحميل نموذج Excel للاستخدام كمرجع.');
                    e.target.value = '';
                    return;
                  }
                  setImportDrugPreview(mapped as Partial<DrugEntry>[]);
                  setShowDrugImport(true);
                  e.target.value = '';
                } catch (err: any) {
                  alert(`❌ فشل قراءة الملف: ${err?.message || 'خطأ غير معروف'}. تأكد أن الملف بصيغة xlsx أو xls صحيحة.`);
                  e.target.value = '';
                }
              }} />
              <button onClick={() => { setEditingDrugEntry(null); setShowDrugEntryForm(true); }} style={{ ...btnPrimary, padding: '9px 18px' }}>➕ إضافة دواء</button>
            </div>
          </div>

          {/* import preview modal */}
          {showDrugImport && importDrugPreview.length > 0 && (
            <ModalOverlay onClose={() => setShowDrugImport(false)}>
              <h3 style={{ margin: '0 0 10px', fontSize: 15, fontWeight: 800, color: '#1e1b4b' }}>استيراد {importDrugPreview.length.toLocaleString()} دواء</h3>

              {/* Column detection summary */}
              {(() => {
                const FIELD_LABELS: Record<string, string> = {
                  brandName: 'الاسم التجاري', scientificName: 'الاسم العلمي', dosageForm: 'الشكل الدوائي', packaging: 'التعبئة', company: 'الشركة',
                  priceOfficeToWholesaler: 'سعر المكتب', priceWholesalerToPharmacy: 'سعر المستودع', pricePharmacyToPatient: 'سعر الصيدلية',
                };
                const detected = Object.entries(detectedDrugFields);
                return (
                  <div style={{ background: '#f8fafc', border: '1px solid #e2e8f0', borderRadius: 8, padding: '8px 12px', marginBottom: 10, fontSize: 12 }}>
                    <strong style={{ color: '#374151' }}>الأعمدة المكتشفة:</strong>
                    <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4, marginTop: 6 }}>
                      {Object.keys(FIELD_LABELS).map(field => {
                        const col = detected.find(([,f]) => f === field)?.[0];
                        return (
                          <span key={field} style={{
                            padding: '2px 8px', borderRadius: 4, fontSize: 11,
                            background: col ? '#dcfce7' : '#fee2e2',
                            color: col ? '#16a34a' : '#dc2626',
                            border: `1px solid ${col ? '#86efac' : '#fca5a5'}`,
                          }}>
                            {col ? '✓' : '✗'} {FIELD_LABELS[field]}{col ? ` ← "${col}"` : ''}
                          </span>
                        );
                      })}
                    </div>
                    {Object.keys(FIELD_LABELS).filter(f => f.startsWith('price')).some(f => !detected.find(([,df]) => df === f)) && (
                      <div style={{ marginTop: 6, color: '#dc2626', fontSize: 11 }}>
                        ⚠️ بعض أعمدة الأسعار لم تُكتشف. تأكد أن عناوين الأعمدة في ملف Excel تحتوي على كلمات مثل: مكتب، مستودع، صيدلية.
                      </div>
                    )}
                  </div>
                );
              })()}

              {/* Import mode selector */}
              <div style={{ display: 'flex', gap: 16, marginBottom: 10, padding: '8px 12px', background: '#fffbeb', border: '1px solid #fde68a', borderRadius: 8, fontSize: 12 }}>
                <label style={{ display: 'flex', alignItems: 'center', gap: 6, cursor: 'pointer', fontWeight: importDrugMode === 'insert' ? 700 : 400 }}>
                  <input type="radio" checked={importDrugMode === 'insert'} onChange={() => setImportDrugMode('insert')} />
                  ➕ إضافة جديد (يضيف صفوف جديدة)
                </label>
                <label style={{ display: 'flex', alignItems: 'center', gap: 6, cursor: 'pointer', fontWeight: importDrugMode === 'upsert' ? 700 : 400 }}>
                  <input type="radio" checked={importDrugMode === 'upsert'} onChange={() => setImportDrugMode('upsert')} />
                  🔄 تحديث الأسعار فقط (يُحدّث الموجود بدون إضافة تكرار)
                </label>
              </div>

              <div style={{ maxHeight: 280, overflowY: 'auto', marginBottom: 12 }}>
                <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 12 }}>
                  <thead><tr style={{ background: '#f1f5f9' }}>
                    {['الاسم التجاري','الاسم العلمي','الشكل','التعبئة','الشركة','مكتب→مستودع','مستودع→صيدلية','صيدلية→مريض'].map(h => (
                      <th key={h} style={{ padding: '6px 8px', textAlign: 'right', fontWeight: 700, color: '#374151' }}>{h}</th>
                    ))}
                  </tr></thead>
                  <tbody>
                    {importDrugPreview.slice(0, 100).map((e, i) => (
                      <tr key={i} style={{ borderBottom: '1px solid #f1f5f9' }}>
                        <td style={{ padding: '5px 8px', fontWeight: 600 }}>{String(e.brandName ?? '')}</td>
                        <td style={{ padding: '5px 8px', color: '#6366f1' }}>{e.scientificName ? String(e.scientificName) : '—'}</td>
                        <td style={{ padding: '5px 8px', color: '#64748b' }}>{e.dosageForm ? String(e.dosageForm) : '—'}</td>
                        <td style={{ padding: '5px 8px', color: '#64748b' }}>{(e as any).packaging ? String((e as any).packaging) : '—'}</td>
                        <td style={{ padding: '5px 8px', color: '#64748b' }}>{e.company ? String(e.company) : '—'}</td>
                        <td style={{ padding: '5px 8px', color: '#059669', fontWeight: 600 }}>
                          {e.priceOfficeToWholesaler != null ? Number(e.priceOfficeToWholesaler).toFixed(3) : <span style={{ color: '#fca5a5' }}>—</span>}
                        </td>
                        <td style={{ padding: '5px 8px', color: '#d97706', fontWeight: 600 }}>
                          {e.priceWholesalerToPharmacy != null ? Number(e.priceWholesalerToPharmacy).toFixed(3) : <span style={{ color: '#fca5a5' }}>—</span>}
                        </td>
                        <td style={{ padding: '5px 8px', color: '#dc2626', fontWeight: 600 }}>
                          {e.pricePharmacyToPatient != null ? Number(e.pricePharmacyToPatient).toFixed(3) : <span style={{ color: '#fca5a5' }}>—</span>}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
                {importDrugPreview.length > 100 && (
                  <div style={{ textAlign: 'center', padding: 8, fontSize: 12, color: '#64748b' }}>
                    يُعرض 100 من أصل {importDrugPreview.length.toLocaleString()}
                  </div>
                )}
              </div>
              <div style={{ display: 'flex', gap: 10, justifyContent: 'flex-end', alignItems: 'center' }}>
                {importProgress && <span style={{ fontSize: 12, color: '#6366f1', fontWeight: 600 }}>{importProgress}</span>}
                <button onClick={() => setShowDrugImport(false)} disabled={importing} style={btnSecondary}>إلغاء</button>
                <button onClick={async () => {
                  if (!selectedSurvey) return;
                  setImporting(true);
                  const BATCH = 500;
                  try {
                    for (let i = 0; i < importDrugPreview.length; i += BATCH) {
                      setImportProgress(`جاري... ${Math.min(i + BATCH, importDrugPreview.length)}/${importDrugPreview.length}`);
                      const r = await fetch(`/api/super-admin/surveys/${selectedSurvey.id}/drug-entries/bulk`, {
                        method: 'POST', headers: H(),
                        body: JSON.stringify({ entries: importDrugPreview.slice(i, i + BATCH), mode: importDrugMode }),
                      });
                      if (!r.ok) { const d = await r.json(); throw new Error(d.error || r.status); }
                    }
                    setShowDrugImport(false); setImportDrugPreview([]);
                    setDrugEntrySearch('');
                    fetchDrugEntries(selectedSurvey.id, '', 1);
                    fetchSurveys();
                  } catch (err: any) { alert(`❌ فشل الاستيراد: ${err.message}`); }
                  finally { setImporting(false); setImportProgress(''); }
                }} disabled={importing} style={btnPrimary}>
                  {importing ? (importProgress || '...') : importDrugMode === 'upsert'
                    ? `🔄 تحديث أسعار ${importDrugPreview.length.toLocaleString()} دواء`
                    : `✅ استيراد ${importDrugPreview.length.toLocaleString()} دواء`}
                </button>
              </div>
            </ModalOverlay>
          )}

          {/* entries table */}
          {drugEntriesLoading ? <Spinner /> : drugEntries.length === 0 ? (
            <div style={{ textAlign: 'center', padding: 40, color: '#94a3b8' }}>
              {drugEntrySearch ? `لا توجد نتائج للبحث عن "${drugEntrySearch}"` : 'لا توجد أدوية في هذا السيرفي بعد'}
            </div>
          ) : (
            <>
              {/* count + pagination */}
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 10, fontSize: 12, color: '#64748b' }}>
                <span>{drugEntriesTotal.toLocaleString('ar-IQ')} دواء إجمالاً</span>
                {drugEntriesPages > 1 && (
                  <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
                    <button
                      disabled={drugEntriesPage <= 1}
                      onClick={() => { const p = drugEntriesPage - 1; setDrugEntriesPage(p); fetchDrugEntries(selectedSurvey.id, drugEntrySearch, p); }}
                      style={{ ...btnSecondary, padding: '4px 10px', fontSize: 12, opacity: drugEntriesPage <= 1 ? 0.4 : 1 }}>
                      ←
                    </button>
                    <span style={{ fontWeight: 600, color: '#374151' }}>{drugEntriesPage} / {drugEntriesPages}</span>
                    <button
                      disabled={drugEntriesPage >= drugEntriesPages}
                      onClick={() => { const p = drugEntriesPage + 1; setDrugEntriesPage(p); fetchDrugEntries(selectedSurvey.id, drugEntrySearch, p); }}
                      style={{ ...btnSecondary, padding: '4px 10px', fontSize: 12, opacity: drugEntriesPage >= drugEntriesPages ? 0.4 : 1 }}>
                      →
                    </button>
                  </div>
                )}
              </div>

              <div style={{ overflowX: 'auto', borderRadius: 10, border: '1px solid #e8edf5' }}>
                <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 13 }}>
                  <thead>
                    <tr style={{ background: '#f8fafc' }}>
                      {['الاسم التجاري','الاسم العلمي','الشكل الدوائي','التعبئة','الشركة','سعر المكتب→المذخر','سعر المذخر→الصيدلية','سعر الصيدلية→المريض','ملاحظات',''].map(h => (
                        <th key={h} style={{ padding: '10px 12px', textAlign: 'right', fontWeight: 700, color: '#374151', borderBottom: '2px solid #e8edf5', whiteSpace: 'nowrap', fontSize: 12 }}>{h}</th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {drugEntries.map((entry, i) => (
                      <tr key={entry.id} style={{ borderBottom: '1px solid #f1f5f9', background: i % 2 === 0 ? '#fff' : '#fafafa' }}>
                        <td style={{ padding: '8px 12px', fontWeight: 600, color: '#1e293b' }}>{entry.brandName}</td>
                        <td style={{ padding: '8px 12px', color: '#6366f1', fontSize: 12 }}>{entry.scientificName || '—'}</td>
                        <td style={{ padding: '8px 12px', color: '#64748b' }}>{entry.dosageForm || '—'}</td>
                        <td style={{ padding: '8px 12px', color: '#64748b' }}>{entry.packaging || '—'}</td>
                        <td style={{ padding: '8px 12px', color: '#64748b' }}>{entry.company || '—'}</td>
                        <td style={{ padding: '8px 12px', color: '#059669', fontWeight: 600 }}>
                          {entry.priceOfficeToWholesaler != null ? Number(entry.priceOfficeToWholesaler).toFixed(3) : <span style={{ color: '#cbd5e1' }}>—</span>}
                        </td>
                        <td style={{ padding: '8px 12px', color: '#d97706', fontWeight: 600 }}>
                          {entry.priceWholesalerToPharmacy != null ? Number(entry.priceWholesalerToPharmacy).toFixed(3) : <span style={{ color: '#cbd5e1' }}>—</span>}
                        </td>
                        <td style={{ padding: '8px 12px', color: '#dc2626', fontWeight: 600 }}>
                          {entry.pricePharmacyToPatient != null ? Number(entry.pricePharmacyToPatient).toFixed(3) : <span style={{ color: '#cbd5e1' }}>—</span>}
                        </td>
                        <td style={{ padding: '8px 12px', color: '#94a3b8', fontSize: 12, maxWidth: 120, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{entry.notes || '—'}</td>
                        <td style={{ padding: '8px 12px', whiteSpace: 'nowrap' }}>
                          <button onClick={() => { setEditingDrugEntry(entry); setShowDrugEntryForm(true); }} style={{ ...btnSecondary, padding: '4px 10px', fontSize: 12, marginLeft: 6 }}>تعديل</button>
                          <button onClick={async () => {
                            if (!selectedSurvey || !confirm('حذف هذا الدواء؟')) return;
                            await fetch(`/api/super-admin/surveys/${selectedSurvey.id}/drug-entries/${entry.id}`, { method: 'DELETE', headers: H() });
                            fetchDrugEntries(selectedSurvey.id, drugEntrySearch, drugEntriesPage);
                          }} style={{ ...btnDanger, padding: '4px 10px', fontSize: 12 }}>حذف</button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </>
          )}
        </div>
      )}

      {/* Logs Tab */}
      {tab === 'logs' && (
        <div>
          {logsLoading ? <Spinner /> : logs.length === 0 ? (
            <div style={{ textAlign: 'center', padding: 40, color: '#94a3b8' }}>لا توجد تعديلات بعد</div>
          ) : (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
              {logs.map(log => {
                let oldObj: Record<string,unknown> | null = null;
                let newObj: Record<string,unknown> | null = null;
                try { if (log.oldData) oldObj = JSON.parse(log.oldData); } catch {}
                try { if (log.newData) newObj = JSON.parse(log.newData); } catch {}
                const fields = ['name','specialty','areaName','pharmacyName','ownerName','phone','address','notes'];
                const changed = fields.filter(f => oldObj && newObj && oldObj[f] !== newObj[f]);

                return (
                  <div key={log.id} style={{
                    background: '#f8fafc', border: '1px solid #e8edf5', borderRadius: 12, padding: '14px 16px',
                    borderRight: `4px solid ${actionColor[log.action] ?? '#94a3b8'}`,
                  }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: changed.length ? 10 : 0 }}>
                      <Badge text={actionLabel[log.action] ?? log.action} color={actionColor[log.action] ?? '#94a3b8'} />
                      <span style={{ fontSize: 13, fontWeight: 700, color: '#1e293b' }}>
                        {log.entryType === 'doctor' ? '🩺 طبيب' : '🏪 صيدلية'}
                        {' — '}
                        {(newObj ?? oldObj)?.name as string ?? `#${log.entryId}`}
                      </span>
                      <span style={{ marginRight: 'auto', fontSize: 11, color: '#94a3b8' }}>
                        {log.editedBy?.displayName || log.editedBy?.username || 'الماستر'}
                        {' · '}
                        {new Date(log.editedAt).toLocaleString('ar-IQ')}
                      </span>
                    </div>
                    {changed.length > 0 && (
                      <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                        {changed.map(f => (
                          <div key={f} style={{ fontSize: 12, display: 'flex', alignItems: 'center', gap: 8 }}>
                            <span style={{ color: '#64748b', minWidth: 80 }}>{f}:</span>
                            <span style={{ color: '#ef4444', textDecoration: 'line-through' }}>{String(oldObj![f] ?? '—')}</span>
                            <span style={{ color: '#94a3b8' }}>→</span>
                            <span style={{ color: '#10b981' }}>{String(newObj![f] ?? '—')}</span>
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
      )}

      {showSurveyForm     && <SurveyForm />}
      {showDocForm        && <DoctorForm />}
      {showPharmaForm     && <PharmacyForm />}
      {showMergePharma    && <MergePharmacyModal />}
      {showMergeSuggestions && <MergeSuggestionsModal />}
      {showNameCleanup && <NameCleanupModal />}
      {showDrugEntryForm  && <DrugEntryForm />}
      {showDoctorsImport  && <DocImportModal />}
      {showPharmasImport  && <PharmaImportModal />}

      {showCoverage && (
        <div onClick={() => setShowCoverage(false)} style={{
          position: 'fixed', inset: 0, zIndex: 1000, background: 'rgba(0,0,0,0.45)',
          display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 16, direction: 'rtl',
        }}>
          <div onClick={e => e.stopPropagation()} style={{
            background: '#fff', borderRadius: 16, padding: 24, width: '100%', maxWidth: 760,
            maxHeight: '90vh', overflowY: 'auto', boxShadow: '0 20px 60px rgba(0,0,0,0.3)',
          }}>
            <h3 style={{ margin: '0 0 4px', fontSize: 17, fontWeight: 800, color: '#1e1b4b' }}>🔍 فحص ظهور الأطباء</h3>
            <p style={{ margin: '0 0 16px', fontSize: 12.5, color: '#64748b', lineHeight: 1.7 }}>
              الرقم هنا هو العدد الخام لكل أطباء السيرفي. المستخدم لا يرى إلا الطبيب الذي له
              <strong> اسم منطقة</strong> مطابق لإحدى <strong>مناطق نطاقه</strong>. هذا الفحص يوضّح أي أطباء سقطوا ولماذا.
            </p>

            {coverageLoading || !coverage ? (
              <div style={{ textAlign: 'center', padding: 40, color: '#94a3b8' }}>جاري الفحص...</div>
            ) : (() => {
              const notInCatalogTotal  = coverage.notInCatalog.reduce((s, a) => s + a.count, 0);
              const unassignedTotal    = coverage.unassignedAll.reduce((s, a) => s + a.count, 0);
              const Bucket = ({ title, count, color, hint, rows }: {
                title: string; count: number; color: string; hint: string; rows?: AreaBucket[];
              }) => (
                <div style={{ border: `1.5px solid ${color}33`, background: `${color}0d`, borderRadius: 12, padding: 14, marginBottom: 12 }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 4 }}>
                    <span style={{ fontSize: 20, fontWeight: 800, color }}>{count}</span>
                    <span style={{ fontSize: 13.5, fontWeight: 700, color: '#1e293b' }}>{title}</span>
                  </div>
                  <div style={{ fontSize: 12, color: '#64748b', lineHeight: 1.6 }}>{hint}</div>
                  {rows && rows.length > 0 && (
                    <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginTop: 10 }}>
                      {rows.slice(0, 40).map(r => (
                        <span key={r.areaName} style={{
                          background: '#fff', border: '1px solid #e2e8f0', borderRadius: 20,
                          padding: '3px 10px', fontSize: 11.5, color: '#475569', fontWeight: 600,
                        }}>{r.areaName} — {r.count}</span>
                      ))}
                      {rows.length > 40 && <span style={{ fontSize: 11.5, color: '#94a3b8' }}>+{rows.length - 40} منطقة أخرى</span>}
                    </div>
                  )}
                </div>
              );

              return (
                <>
                  <div style={{ display: 'flex', gap: 10, marginBottom: 16, flexWrap: 'wrap' }}>
                    <div style={{ flex: 1, minWidth: 150, background: '#f8fafc', borderRadius: 12, padding: '12px 14px' }}>
                      <div style={{ fontSize: 22, fontWeight: 800, color: '#1e1b4b' }}>{coverage.total}</div>
                      <div style={{ fontSize: 12, color: '#64748b' }}>إجمالي أطباء السيرفي</div>
                    </div>
                    <div style={{ flex: 1, minWidth: 150, background: '#f0fdf4', borderRadius: 12, padding: '12px 14px' }}>
                      <div style={{ fontSize: 22, fontWeight: 800, color: '#16a34a' }}>{coverage.visibleToSomeone}</div>
                      <div style={{ fontSize: 12, color: '#64748b' }}>ظاهرون لمستخدم واحد على الأقل</div>
                    </div>
                  </div>

                  {coverage.noArea.count > 0 && (
                    <Bucket
                      title="طبيب بلا اسم منطقة" count={coverage.noArea.count} color="#dc2626"
                      hint="لا يظهرون لأي مستخدم إطلاقاً — لا يوجد زر يصلحهم. الحل: افتح كل طبيب واملأ حقل المنطقة (أو أعِد استيرادهم من Excel مع عمود المنطقة)."
                    />
                  )}
                  {notInCatalogTotal > 0 && (
                    <Bucket
                      title="طبيب منطقته غير موجودة في قائمة المناطق" count={notInCatalogTotal} color="#f59e0b"
                      hint='الحل: صفحة "المناطق" ← زر "🔄 تحديث من السيرفي" لإنشائها، ثم أسندها للفريق المعني.'
                      rows={coverage.notInCatalog}
                    />
                  )}
                  {unassignedTotal > 0 && (
                    <Bucket
                      title="طبيب منطقته موجودة لكنها غير مُسندة لأي مستخدم" count={unassignedTotal} color="#7c3aed"
                      hint='الحل: أسند هذه المناطق للمندوب/الفريق المسؤول عنها (صفحة المندوبين العلميين ← المندوب ← تبويب المناطق).'
                      rows={coverage.unassignedAll}
                    />
                  )}

                  <div style={{ borderTop: '1.5px solid #e8edf5', marginTop: 18, paddingTop: 16 }}>
                    <div style={{ fontSize: 13, fontWeight: 700, color: '#1e293b', marginBottom: 8 }}>
                      قارن مع رقم مستخدم بعينه
                    </div>
                    <select
                      value={coverageUserId}
                      onChange={e => {
                        const v = e.target.value ? Number(e.target.value) : '';
                        setCoverageUserId(v);
                        if (selectedSurvey) loadCoverage(selectedSurvey.id, v);
                      }}
                      style={{ ...inputStyle, maxWidth: 340, cursor: 'pointer' }}
                    >
                      <option value="">— اختر مستخدماً —</option>
                      {coverage.users.map(u => (
                        <option key={u.id} value={u.id}>{u.name} ({u.role})</option>
                      ))}
                    </select>

                    {coverage.target && (
                      <div style={{ marginTop: 12 }}>
                        <div style={{ fontSize: 13, color: '#1e293b', marginBottom: 10 }}>
                          <strong>{coverage.target.name}</strong> يرى{' '}
                          <strong style={{ color: '#6366f1' }}>{coverage.target.visible}</strong> من {coverage.total} —
                          الفارق <strong style={{ color: '#dc2626' }}>{coverage.total - coverage.target.visible}</strong> طبيب.
                        </div>
                        {coverage.target.outOfScope.length > 0 && (
                          <Bucket
                            title="طبيب في مناطق خارج نطاقه هو (مُسندة لغيره)"
                            count={coverage.target.outOfScope.reduce((s, a) => s + a.count, 0)}
                            color="#0ea5e9"
                            hint="إن كانت هذه المناطق تخصّه فعلاً، أسندها له من صفحة المندوبين العلميين ← تبويب المناطق."
                            rows={coverage.target.outOfScope}
                          />
                        )}
                      </div>
                    )}
                  </div>

                  <div style={{ display: 'flex', justifyContent: 'flex-end', marginTop: 16 }}>
                    <button onClick={() => setShowCoverage(false)} style={btnSecondary}>إغلاق</button>
                  </div>
                </>
              );
            })()}
          </div>
        </div>
      )}
    </div>
  );
}

// ── Shared styles ─────────────────────────────────────────────
const inputStyle: React.CSSProperties = {
  width: '100%', padding: '9px 12px', border: '1.5px solid #e2e8f0',
  borderRadius: 9, fontSize: 13, outline: 'none', boxSizing: 'border-box',
  fontFamily: 'inherit', direction: 'rtl',
};
const btnPrimary: React.CSSProperties = {
  background: 'linear-gradient(135deg,#6366f1,#4f46e5)', color: '#fff',
  border: 'none', borderRadius: 9, cursor: 'pointer', fontWeight: 700,
  fontSize: 13, padding: '9px 20px', fontFamily: 'inherit',
};
const btnSecondary: React.CSSProperties = {
  background: '#f1f5f9', color: '#374151', border: '1.5px solid #e2e8f0',
  borderRadius: 9, cursor: 'pointer', fontWeight: 600, fontSize: 13,
  padding: '9px 20px', fontFamily: 'inherit',
};
const btnDanger: React.CSSProperties = {
  background: '#fef2f2', color: '#ef4444', border: '1.5px solid #fecaca',
  borderRadius: 9, cursor: 'pointer', fontWeight: 600, fontSize: 13,
  padding: '9px 20px', fontFamily: 'inherit',
};
const matchCard: React.CSSProperties = { border: '1px solid #e2e8f0', borderRadius: 10, padding: 10, background: '#f8fafc' };
const matchChip: React.CSSProperties = { background: '#fff', border: '1px solid #e2e8f0', borderRadius: 20, padding: '2px 9px', color: '#475569', fontWeight: 500 };
const candidateRow: React.CSSProperties = { display: 'flex', alignItems: 'center', gap: 8, padding: '6px 9px', borderRadius: 8, border: '1.5px solid #e2e8f0', background: '#fff', cursor: 'pointer' };
const candidateRowOn: React.CSSProperties = { borderColor: '#6366f1', background: '#eef2ff' };
