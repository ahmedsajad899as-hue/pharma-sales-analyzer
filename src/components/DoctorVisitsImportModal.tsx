import { useState, useRef, useMemo, useEffect } from 'react';
import * as XLSX from 'xlsx';
import VisitImportFilesPanel from './VisitImportFilesPanel';

/**
 * استيراد زيارات الأطباء والصيدليات بالجملة من ملف إكسل خارجي — بديل عن
 * تسجيلها واحدة واحدة من داخل التطبيق. تدفّق العمل: رفع → مطابقة أسماء
 * المندوبين (مرة واحدة لكل اسم مختلف، وليس لكل صف) → مراجعة/تصحيح الصفوف في
 * جدول (تبويب منفصل للأطباء وللصيدليات إن وُجد النوعان معاً) → حفظ.
 *
 * يدعم الخادم صيغتين للملف تُكتشَف تلقائياً: قالبنا البسيط (أطباء فقط)، أو
 * تصدير CRM خارجي يخلط أطباء وصيدليات في ملف واحد.
 */

const API = import.meta.env.VITE_API_URL || '';

/**
 * مسودة المراجعة في المتصفّح. مطابقة أسماء 1700 صف عمل بشري طويل، وكان يُفقد
 * بالكامل عند أي انقطاع اتصال أو إغلاق/تحديث للصفحة لأن كل شيء كان في ذاكرة
 * React فقط. تُحفظ الحالة كلها محلياً بعد كل تعديل، فتُستأنف من حيث توقّفت.
 * محلية بالكامل (localStorage) — لا تُرسل للخادم ولا تُشارَك بين الحسابات.
 */
const DRAFT_KEY = 'pharma.visitsImportDraft.v1';
const readDraft = (): any | null => {
  try { const raw = localStorage.getItem(DRAFT_KEY); return raw ? JSON.parse(raw) : null; } catch { return null; }
};
const clearDraft = () => { try { localStorage.removeItem(DRAFT_KEY); } catch { /* تخزين ممتلئ/محظور */ } };

const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));
/** بصمة عملية حفظ — تُعاد مع كل محاولة تلقائية لنفس الدفعة فلا تتكرّر بالخادم. */
const newSaveToken = () =>
  (globalThis.crypto?.randomUUID?.() ?? `t${Date.now()}-${Math.random().toString(36).slice(2)}`);

// id سالب = مستخدم مكتب بلا سجل مندوب بعد (-userId) — يُنشأ سجله عند تطبيق المطابقة
interface RepOpt { id: number; name: string; company?: string | null; province?: string; linked?: boolean; role?: string | null }
interface RepNameEntry { raw: string; key: string; status: string; rep: RepOpt | null; suggestions: { id: number; name: string; company?: string | null; score: number }[] }
interface DoctorSuggestion { id: number; name: string; score: number; areaId?: number | null; areaName: string | null; specialty: string | null; pharmacyName: string | null; crossArea?: boolean }
interface DoctorNameEntry { raw: string; key: string; areaName?: string; specialty?: string; pharmacyName?: string; dates?: string[]; suggestions: DoctorSuggestion[] }
interface DoctorRow {
  _row: number;
  repName: string; repId: number | null;
  doctorName: string; doctorId: number | null; doctorKey?: string;
  // طبيب مطابَق في السيرفي بلا صف Doctor محلي بعد — يُنشأ ويُربط به عند الحفظ
  surveyDoctorId?: number | null;
  // المستخدم اختار «ليس أياً منهم» — يُنشأ طبيب جديد عند الحفظ بلا مطابقة تشابه
  forceNewDoctor?: boolean;
  // صيدلية مستخرَجة من الملف (لا من بيانات الطبيب في التطبيق/السيرفي — كانت فارغة)
  // — تُعرض قابلة للتعديل ومميَّزة للمراجعة؛ إبقاؤها عند الحفظ يحفظها في سجل الطبيب.
  pharmacyFromFile?: boolean;
  // ضمن pharmacyFromFile: القيمة استنتجها الذكاء الاصطناعي من نص الملاحظة (لا
  // استخراج قطعي ببادئة "ص.") — شارة ✨ إضافية تُنبّه أنها أقل قطعية وتحتاج مراجعة أدق.
  pharmacyFromAI?: boolean;
  // قيَم الملف قبل تبنّي هوية الطبيب المسجَّل في التطبيق — للاطلاع فقط (tooltip)
  rawDoctorName?: string; rawSpecialty?: string; rawAreaName?: string; rawPharmacyName?: string;
  // عنوان الملف الخام، وهل الزبون في بغداد بنص الملف — لتمييز صفوف سيرفي المحافظات
  rawAreaText?: string; clientCity?: string; baghdadClient?: boolean;
  // محافظة الزيارة من client-city/rep-city — provinceFile = محافظة غير بغداد (بلا مطابقة أطباء)
  repCity?: string; fileProvince?: string | null; repProvince?: string | null; provinceFile?: boolean;
  specialty: string; areaName: string; areaId: number | null;
  pharmacyName: string;
  itemName: string; itemId: number | null;
  rawItemName?: string; // نص الايتم كما ورد في الملف — يُحفظ كقاعدة توحيد إن صُحِّح يدوياً
  // اقتراح "هل تقصد؟" حين لم يُحسم الايتم تلقائياً — يظهر كزر تأكيد سريع
  itemSuggestionId?: number | null; itemSuggestionName?: string | null;
  date: string; time: string; feedback: string; notes: string; isDoubleVisit: boolean;
  lat: number | null; lng: number | null; geoCorrect: boolean | null;
}
interface PharmacyRow {
  _row: number;
  repName: string; repId: number | null;
  pharmacyName: string;
  rawAreaText?: string; clientCity?: string; baghdadClient?: boolean;
  // محافظة الزيارة من client-city/rep-city — provinceFile = محافظة غير بغداد (بلا مطابقة أطباء)
  repCity?: string; fileProvince?: string | null; repProvince?: string | null; provinceFile?: boolean;
  areaName: string; areaId: number | null;
  itemName: string; itemId: number | null; // مستخرَجان من حقل note (يُحفظان كـ PharmacyVisitItem)
  rawItemName?: string;
  itemSuggestionId?: number | null; itemSuggestionName?: string | null;
  date: string; time: string; notes: string; isDoubleVisit: boolean;
  lat: number | null; lng: number | null; geoCorrect: boolean | null;
}

const FEEDBACK_OPTS: { value: string; label: string }[] = [
  { value: 'pending',        label: '⏳ لم تُحدَّد' },
  { value: 'writing',        label: '✍️ كتابة' },
  { value: 'stocked',        label: '📦 متوفر/مخزَّن' },
  { value: 'interested',     label: '👍 مهتم' },
  { value: 'not_interested', label: '👎 غير مهتم' },
  { value: 'unavailable',    label: '🚫 غير متوفر' },
];

export default function DoctorVisitsImportModal({ token, onClose, onSaved, initialData, onCancelPending }: {
  token: string;
  onClose: () => void;
  onSaved?: (msg: string) => void;
  // ملف رفعه بوت تلكرام واستُخرج مسبقاً بالخادم (PendingVisitsImport) — يُملأ
  // مباشرة بلا رفع/استخراج جديد؛ إغلاق المودال العادي لا يحذفه (يبقى معلَّقاً).
  initialData?: any;
  // "إلغاء الملف نهائياً" — يظهر فقط حين جاء من initialData؛ الأب يتولى الحذف
  // بالخادم وإخفاء الشريط.
  onCancelPending?: () => void;
}) {
  const authH = { Authorization: `Bearer ${token}` };
  const fileInputRef = useRef<HTMLInputElement>(null);

  const [extracting, setExtracting] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [info, setInfo] = useState('');
  const [idNotes, setIdNotes] = useState<string[]>([]); // أرقام دوفايد التي رُبطت من الملف / تحتاج مراجعة

  const [docRows, setDocRows] = useState<DoctorRow[]>([]);
  const [pharmRows, setPharmRows] = useState<PharmacyRow[]>([]);
  const [fileName, setFileName] = useState('');
  const [gridTab, setGridTab] = useState<'doctors' | 'pharmacies'>('doctors');
  const [reps, setReps] = useState<RepOpt[]>([]);
  const [pendingNames, setPendingNames] = useState<RepNameEntry[]>([]);
  const [unrelatedNames, setUnrelatedNames] = useState<{ raw: string; key: string }[]>([]);
  // اختيار المستخدم لكل اسم مندوب غير محسوم: معرّف المندوب، أو 'none'
  const [nameChoice, setNameChoice] = useState<Record<string, string>>({});
  const [nameApplied, setNameApplied] = useState(false);
  const [rememberChoices, setRememberChoices] = useState(true);
  // قائمة الاختيار تعرض غير المربوطين فقط؛ هذا يعيد إظهار الكل عند الحاجة
  const [showLinkedReps, setShowLinkedReps] = useState(false);

  // مطابقة أسماء الأطباء المشكوك بها (خطوة ثانية بعد حسم أسماء المندوبين)
  const [pendingDoctorNames, setPendingDoctorNames] = useState<DoctorNameEntry[]>([]);
  // اختيار المستخدم لكل اسم طبيب غير محسوم: معرّف الطبيب، أو 'new'
  const [doctorChoice, setDoctorChoice] = useState<Record<string, string>>({});
  const [doctorNamesApplied, setDoctorNamesApplied] = useState(false);
  const [rememberDoctorChoices, setRememberDoctorChoices] = useState(true);
  // أسماء ايتمات كتالوج الشركة (من الخادم) — اقتراحات خانة الايتم لما لم يُطابَق تلقائياً
  const [itemOptions, setItemOptions] = useState<string[]>([]);
  // مندوبو المحافظات: زياراتهم بلا مطابقة أطباء، تبني سيرفي المنطقة عند الحفظ
  const [provinceRepIds, setProvinceRepIds] = useState<number[]>([]);

  const totalRows = docRows.length + pharmRows.length;

  const provinceRepSet = useMemo(() => new Set(provinceRepIds), [provinceRepIds]);
  // الملف يحدّد المحافظة (client-city/rep-city) ⇒ هو الحَكَم؛ بلا مدينة ⇒ عضوية المندوب كالسابق
  const isProvinceRow = (r: { repId: number | null; baghdadClient?: boolean; fileProvince?: string | null; provinceFile?: boolean }) =>
    r.provinceFile ? true : (!r.fileProvince && !!r.repId && provinceRepSet.has(r.repId) && !r.baghdadClient);
  const provinceRowCount = docRows.filter(r => r.repId && isProvinceRow(r)).length
    + pharmRows.filter(r => r.repId && isProvinceRow(r)).length;
  // سؤال طبيب كل صفوفه صارت لمندوبي محافظات (بعد مطابقة المندوب) لا معنى له
  const visiblePendingDoctors = useMemo(
    () => pendingDoctorNames.filter(e => docRows.some(r => r.doctorKey === e.key && !isProvinceRow(r))),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [pendingDoctorNames, docRows, provinceRepSet],
  );
  const doctorGateOpen = visiblePendingDoctors.length > 0 && !doctorNamesApplied;

  /** يبني ملف إكسل نموذجي بالأعمدة والصيغة المتوقّعة + صفوف مثال + ورقة تعليمات. */
  const downloadTemplate = () => {
    const headers = [
      'اسم المندوب', 'اسم الطبيب', 'الاختصاص', 'المنطقة', 'اسم الصيدلية',
      'اسم الايتم', 'التاريخ', 'الفيدباك', 'الملاحظات', 'الموقع',
    ];
    const examples = [
      ['أحمد محمد علي', 'د. سارة أحمد',  'باطنية', 'الكرادة',  'صيدلية النور',   'AMOKLAVIN BID 457MG', '2026-08-20', 'مهتم',  'طلب عينات', '33.3152,44.3661'],
      ['أحمد محمد علي', 'د. علي حسين',   'أطفال',  'المنصور',  'صيدلية الشفاء',  'DEVIT 3',              '2026-08-21', 'كتابة', '',          ''],
      ['حسين قحطان',    'د. مريم كاظم',  'نسائية', 'الحارثية', 'صيدلية الحياة',  'PANTACTIVE 20MG',      '21/08/2026', 'متوفر', 'زيارة ثانية', ''],
    ];
    const ws = XLSX.utils.aoa_to_sheet([headers, ...examples]);
    ws['!cols'] = headers.map(() => ({ wch: 22 }));
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, 'زيارات الأطباء');

    const legend = [
      ['ملاحظات حول تعبئة الملف'],
      [''],
      ['اسم المندوب: اسم المندوب العلمي كما هو مسجَّل في التطبيق (أو مقارب له — إن لم يتطابق تماماً سيُطلب تأكيده مرة واحدة عند الرفع)'],
      ['اسم الطبيب: حقل مطلوب — أي صف بلا اسم طبيب يُتجاهل تلقائياً'],
      ['التاريخ: بصيغة YYYY-MM-DD (مثل 2026-08-20) أو DD/MM/YYYY (مثل 20/08/2026)'],
      ['الفيدباك: مهتم / غير مهتم / كتابة / متوفر (أو مخزّن) / غير متوفر — أي نص آخر أو خانة فارغة تُعامَل كـ"لم تُحدَّد"'],
      ['الموقع: اختياري — يُكتب كخلية واحدة بصيغة "خط العرض,خط الطول" كما في المثال، أو استبدل هذا العمود بعمودين منفصلين بعنوان "خط العرض" و"خط الطول"'],
      ['يمكن حذف صفوف المثال أعلاه قبل تعبئة بياناتك الفعلية.'],
      [''],
      ['ملاحظة: يقبل الاستيراد أيضاً ملفات تصدير من أنظمة CRM خارجية بترويسات مختلفة (task-to/client/client-category…) وتُكتشَف تلقائياً — يفصل حينها بين زيارات الأطباء وزيارات الصيدليات تلقائياً حسب نوع العميل في الملف.'],
    ];
    const wsLegend = XLSX.utils.aoa_to_sheet(legend);
    wsLegend['!cols'] = [{ wch: 95 }];
    XLSX.utils.book_append_sheet(wb, wsLegend, 'تعليمات');

    XLSX.writeFile(wb, 'نموذج_استيراد_زيارات_الأطباء.xlsx');
  };

  // ملف جاء من تلكرام (PendingVisitsImport) — إغلاق عادي لا يحذفه بالخادم.
  const [fromPendingImport, setFromPendingImport] = useState(false);

  // مسودة مراجعة سابقة وُجدت في المتصفّح وتنتظر قرار المستخدم (استئناف/تجاهل)
  const [draftFound, setDraftFound] = useState<any | null>(null);
  const [draftSavedAt, setDraftSavedAt] = useState<number | null>(null);

  // ── استعادة المسودة ──────────────────────────────────────────────────────
  // تُعرض فقط حين فُتح المودال فارغاً (لا ملف تلكرام جاهز) — أي الحالة التي
  // كان المستخدم يُضطر فيها لإعادة رفع الملف ومطابقة كل الأسماء من الصفر.
  useEffect(() => {
    if (initialData) return;
    const d = readDraft();
    if (d && ((d.docRows?.length ?? 0) + (d.pharmRows?.length ?? 0)) > 0) setDraftFound(d);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const restoreDraft = () => {
    const d = draftFound;
    if (!d) return;
    setFileName(d.fileName ?? '');
    setDocRows(d.docRows ?? []);
    setPharmRows(d.pharmRows ?? []);
    setGridTab(d.gridTab ?? 'doctors');
    setReps(d.reps ?? []);
    setPendingNames(d.pendingNames ?? []);
    setUnrelatedNames(d.unrelatedNames ?? []);
    setNameChoice(d.nameChoice ?? {});
    setNameApplied(!!d.nameApplied);
    setPendingDoctorNames(d.pendingDoctorNames ?? []);
    setDoctorChoice(d.doctorChoice ?? {});
    setDoctorNamesApplied(!!d.doctorNamesApplied);
    setItemOptions(d.itemOptions ?? []);
    setProvinceRepIds(d.provinceRepIds ?? []);
    setRememberChoices(d.rememberChoices ?? true);
    setRememberDoctorChoices(d.rememberDoctorChoices ?? true);
    setInfo(d.info ?? '');
    setDraftFound(null);
  };

  const discardDraft = () => { clearDraft(); setDraftFound(null); };

  // ── حفظ المسودة تلقائياً بعد كل تعديل (بتأخير بسيط كي لا يُكتب مع كل ضغطة) ──
  useEffect(() => {
    if (totalRows === 0) return;
    const t = setTimeout(() => {
      try {
        localStorage.setItem(DRAFT_KEY, JSON.stringify({
          savedAt: Date.now(), fileName, docRows, pharmRows, gridTab, reps,
          pendingNames, unrelatedNames, nameChoice, nameApplied,
          pendingDoctorNames, doctorChoice, doctorNamesApplied,
          itemOptions, provinceRepIds, rememberChoices, rememberDoctorChoices, info,
        }));
        setDraftSavedAt(Date.now());
      } catch { /* تخزين المتصفّح ممتلئ — المسودة ترف لا شرط لعمل الاستيراد */ }
    }, 700);
    return () => clearTimeout(t);
  }, [totalRows, fileName, docRows, pharmRows, gridTab, reps, pendingNames, unrelatedNames,
      nameChoice, nameApplied, pendingDoctorNames, doctorChoice, doctorNamesApplied,
      itemOptions, provinceRepIds, rememberChoices, rememberDoctorChoices, info]);

  /** يملأ كل حالات المراجعة من ناتج extractVisitsFromExcel — مشترك بين رفع
   * ملف جديد (import-extract) وتحميل ملف معلَّق جاهز مسبقاً (initialData). */
  const applyExtractedData = (data: any) => {
    const dRows: DoctorRow[] = data.doctorRows ?? [];
    const pRows: PharmacyRow[] = data.pharmacyRows ?? [];
    setDocRows(dRows);
    setPharmRows(pRows);
    setGridTab(dRows.length > 0 || pRows.length === 0 ? 'doctors' : 'pharmacies');
    setReps(data.repNames?.reps ?? []);
    setPendingNames(data.repNames?.pending ?? []);
    setUnrelatedNames(data.repNames?.unrelated ?? []);
    setPendingDoctorNames(data.doctorNames?.pending ?? []);
    setItemOptions(Array.isArray(data.itemOptions) ? data.itemOptions : []);
    setProvinceRepIds(Array.isArray(data.provinceRepIds) ? data.provinceRepIds : []);
    setIdNotes(Array.isArray(data.dofiedIdNotes) ? data.dofiedIdNotes : []);
    // زيارات موجودة أصلاً في رفعة سابقة (لأي حساب، لنفس المندوب) أُسقطت بالخادم قبل العرض
    const already = Number(data.alreadyImported) || 0;
    const alreadyNote = already > 0 ? ` — وأُسقطت ${already} زيارة مرفوعة سابقاً (لن تتكرّر).` : '';
    if (dRows.length === 0 && pRows.length === 0) {
      setInfo(already > 0
        ? `كل زيارات الملف (${already}) مرفوعة سابقاً — لا جديد للحفظ.`
        : 'لم يُستخرج أي صف — تأكّد أن الملف يحتوي عمود اسم الطبيب (أو أنه بصيغة معروفة).');
    } else if (dRows.length > 0) {
      const uniqueDoctors = new Set(dRows.map(r => r.doctorKey || r.doctorName)).size;
      setInfo((pRows.length > 0
        ? `اكتُشف ملف يحتوي زيارات أطباء وصيدليات معاً — ${dRows.length} زيارة طبيب (${uniqueDoctors} طبيب) و${pRows.length} زيارة صيدلية.`
        : `اكتُشف ${dRows.length} زيارة طبيب (${uniqueDoctors} طبيب).`) + alreadyNote);
    } else if (already > 0) {
      setInfo(`اكتُشف ${pRows.length} زيارة صيدلية${alreadyNote}`);
    }
    // لا حاجة لمطابقة إضافية إن لم تكن هناك أسماء غير محسومة
    if ((data.repNames?.pending ?? []).length === 0 && (data.repNames?.unrelated ?? []).length === 0) {
      setNameApplied(true);
    }
    if ((data.doctorNames?.pending ?? []).length === 0) {
      setDoctorNamesApplied(true);
    }
  };

  // ملف معلَّق جاء جاهزاً من تلكرام — يُعبَّأ فور فتح المودال بلا رفع/استخراج جديد.
  useEffect(() => {
    if (!initialData) return;
    setFromPendingImport(true);
    setFileName(initialData.fileName || 'ملف من تلكرام');
    applyExtractedData(initialData);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [initialData]);

  const onFile = async (fileList: FileList | null) => {
    const file = fileList?.[0];
    if (!file) return;
    setError(''); setInfo(''); setExtracting(true);
    setDocRows([]); setPharmRows([]); setNameApplied(false); setDoctorNamesApplied(false);
    setNameChoice({}); setDoctorChoice({}); setFileName(file.name);
    try {
      const fd = new FormData();
      fd.append('file', file);
      const res = await fetch(`${API}/api/doctors/visits/import-extract`, { method: 'POST', body: fd, headers: authH });
      const j = await res.json();
      if (!res.ok || !j.success) throw new Error(j.error || j.message || 'فشل قراءة الملف');
      applyExtractedData(j.data);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'تعذّرت قراءة الملف');
    } finally {
      setExtracting(false);
      if (fileInputRef.current) fileInputRef.current.value = '';
    }
  };

  // لصق ملف (Ctrl+V) قبل اختيار أي ملف — يعمل سواء كان الملف منسوخاً من الواتساب أو من الحاسوب
  useEffect(() => {
    if (totalRows > 0) return;
    const onPaste = (e: ClipboardEvent) => {
      if (e.clipboardData?.files?.length) { e.preventDefault(); onFile(e.clipboardData.files); }
    };
    document.addEventListener('paste', onPaste);
    return () => document.removeEventListener('paste', onPaste);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [totalRows]);

  /** محافظة اسم المندوب كما في الملف (rep-city، وإلا client-city) — للترتيب والتجميع. */
  const provinceOfName = useMemo(() => {
    const m = new Map<string, string>();
    for (const r of [...docRows, ...pharmRows]) {
      const k = r.repName ? normalizeLocal(r.repName) : '';
      const p = r.repProvince || r.fileProvince;
      if (k && p && !m.has(k)) m.set(k, p);
    }
    return m;
  }, [docRows, pharmRows]);
  const needsDecision = useMemo(() => {
    const all = [...pendingNames, ...unrelatedNames.map(u => ({ ...u, status: 'none', rep: null, suggestions: [] as any[] }))];
    const pv = (k: string) => provinceOfName.get(k) ?? '￿';
    return all.sort((a, b) => pv(a.key).localeCompare(pv(b.key), 'ar') || a.raw.localeCompare(b.raw, 'ar'));
  }, [pendingNames, unrelatedNames, provinceOfName]);

  /**
   * خيارات مندوب لاسم واحد: غير المربوطين فقط (لا رابط محفوظ ولا اختيار لاسم آخر هنا)،
   * مجمَّعين «الشركة — المحافظة»، ومجموعات محافظة الاسم في الملف أولاً.
   */
  const repGroupsFor = (key: string) => {
    const takenHere = new Set(Object.entries(nameChoice)
      .filter(([k, v]) => k !== key && v && v !== 'none').map(([, v]) => Number(v)));
    const current = Number(nameChoice[key]) || null;
    const namePv = provinceOfName.get(key);
    // المحافظات: مجموعة لكل محافظة تضم كل منتسبيها بمختلف شركاتهم؛ بغداد: مجموعة لكل شركة.
    const groups = new Map<string, { label: string; top: boolean; baghdad: boolean; reps: RepOpt[] }>();
    for (const r of reps) {
      const hidden = !showLinkedReps && (r.linked || takenHere.has(r.id));
      if (hidden && r.id !== current) continue;
      const pv = r.province || 'بغداد';
      const baghdad = pv === 'بغداد';
      const label = baghdad ? `بغداد — ${r.company || 'إدارة وموظفو المكتب'}` : `📍 ${pv}`;
      if (!groups.has(label)) groups.set(label, { label, baghdad, top: !!namePv && pv.includes(namePv), reps: [] });
      groups.get(label)!.reps.push(r);
    }
    return [...groups.values()]
      .map(g => ({ ...g, reps: g.reps.sort((a, b) => (a.company || '').localeCompare(b.company || '', 'ar') || a.name.localeCompare(b.name, 'ar')) }))
      .sort((a, b) => Number(b.top) - Number(a.top) || Number(a.baghdad) - Number(b.baghdad) || a.label.localeCompare(b.label, 'ar'));
  };
  const unlinkedRepCount = reps.filter(r => !r.linked).length;
  const decidedCount = needsDecision.filter(e => nameChoice[e.key]).length;

  const countForName = (key: string) =>
    docRows.filter(r => r.repName && normalizeLocal(r.repName) === key).length
    + pharmRows.filter(r => r.repName && normalizeLocal(r.repName) === key).length;

  /** يطبّق قرارات المطابقة على صفوف الأطباء والصيدليات معاً دفعة واحدة. */
  const applyNameMatching = async () => {
    // مستخدمو مكتب بلا سجل مندوب (id سالب) ⇒ يُنشأ سجلهم أولاً فتحمل صفوفهم repId حقيقياً
    const toEnsure = [...new Set(Object.values(nameChoice).map(Number).filter(n => n < 0).map(n => -n))];
    let choices = nameChoice;
    if (toEnsure.length) {
      try {
        const res = await fetch(`${API}/api/doctors/visits/import-ensure-reps`, {
          method: 'POST', headers: { ...authH, 'Content-Type': 'application/json' }, body: JSON.stringify({ userIds: toEnsure }),
        });
        const j = await res.json();
        if (!res.ok || !j.success) throw new Error(j.error || 'تعذّر تجهيز المستخدمين المختارين');
        const map: Record<string, number> = j.data?.map ?? {};
        const swap = (v: string) => { const n = Number(v); return n < 0 && map[-n] ? String(map[-n]) : v; };
        choices = Object.fromEntries(Object.entries(nameChoice).map(([k, v]) => [k, swap(v)]));
        if (Object.values(choices).some(v => Number(v) < 0)) throw new Error('بعض المستخدمين المختارين خارج مكتبك');
        setReps(rs => rs.map(r => (r.id < 0 && map[-r.id] ? { ...r, id: map[-r.id] } : r)));
        setNameChoice(choices);
      } catch (e) {
        setError(e instanceof Error ? e.message : 'تعذّر تجهيز المستخدمين المختارين');
        return;
      }
    }
    const choiceByKey = new Map<string, number | null>();
    for (const e of needsDecision) {
      const c = choices[e.key];
      if (!c) continue;
      choiceByKey.set(e.key, c === 'none' ? null : Number(c));
    }
    const apply = <T extends { repName: string; repId: number | null; areaName: string; areaId: number | null; rawAreaText?: string; baghdadClient?: boolean }>(list: T[]): T[] => list.map(r => {
      if (r.repId) return r; // محسوم أصلاً (تطابق تام/رابط محفوظ)
      const key = r.repName ? normalizeLocal(r.repName) : '';
      if (!choiceByKey.has(key)) return r;
      const row = { ...r, repId: choiceByKey.get(key) ?? null };
      if (!isProvinceRow(row)) return row;
      // صار لمندوب محافظة ⇒ يعود لنص الملف بدل ما حسمته مطابقة بغداد (منطقة/هوية طبيب)
      const asDoctor = row as unknown as DoctorRow;
      return {
        ...row,
        areaName: r.rawAreaText ?? r.areaName, areaId: null,
        ...('doctorName' in row ? {
          doctorName: asDoctor.rawDoctorName ?? asDoctor.doctorName,
          specialty: asDoctor.rawSpecialty ?? asDoctor.specialty,
          pharmacyName: asDoctor.rawPharmacyName ?? asDoctor.pharmacyName,
          doctorId: null, surveyDoctorId: null, forceNewDoctor: false,
        } : {}),
      } as unknown as T;
    });
    setDocRows(apply);
    setPharmRows(apply);
    setNameApplied(true);
  };

  const doctorDecidedCount = visiblePendingDoctors.filter(e => doctorChoice[e.key]).length;
  const countForDoctorName = (key: string) => docRows.filter(r => r.doctorKey === key).length;

  /**
   * يطبّق قرارات مطابقة أسماء الأطباء على صفوف الأطباء (لا صلة لها بالصيدليات).
   * عند اختيار طبيب موجود تُتبنّى هويته من التطبيق كاملةً (الاسم/الاختصاص/
   * المنطقة/الصيدلية) بدل قيَم الملف — المطابقة تربط الزيارة بالطبيب ولا تُعيد
   * تعريفه. قيَم الملف تبقى في حقول raw* للاطلاع فقط.
   */
  const applyDoctorMatching = () => {
    const choiceByKey = new Map<string, number | null>();
    const docByKey    = new Map<string, DoctorSuggestion>();
    for (const e of visiblePendingDoctors) {
      const c = doctorChoice[e.key];
      if (!c) continue;
      choiceByKey.set(e.key, c === 'new' ? null : Number(c));
      if (c !== 'new') {
        const picked = e.suggestions.find(s => String(s.id) === String(c));
        if (picked) docByKey.set(e.key, picked);
      }
    }
    setDocRows(rs => rs.map(r => {
      if (!r.doctorKey || !choiceByKey.has(r.doctorKey) || isProvinceRow(r)) return r;
      const doc = docByKey.get(r.doctorKey);
      return {
        ...r,
        doctorId: choiceByKey.get(r.doctorKey) ?? null,
        forceNewDoctor: !doc,
        ...(doc ? {
          rawDoctorName:   r.rawDoctorName   ?? r.doctorName,
          rawSpecialty:    r.rawSpecialty    ?? r.specialty,
          rawAreaName:     r.rawAreaName     ?? r.areaName,
          rawPharmacyName: r.rawPharmacyName ?? r.pharmacyName,
          doctorName:   doc.name,
          specialty:    doc.specialty    ?? '',
          areaName:     doc.areaName     ?? '',
          areaId:       doc.areaId       ?? null,
          pharmacyName: doc.pharmacyName ?? '',
        } : {}),
      };
    }));
    setDoctorNamesApplied(true);
  };

  /**
   * خانة مقفلة لصف طابق طبيباً مسجَّلاً في التطبيق: تعرض قيمة التطبيق نفسها
   * (لا قيمة الملف)، وقيمة الملف تظهر في الـtooltip للمقارنة. تُعيد null لصف
   * غير مطابَق فتُعرض خانة إدخال عادية بدلاً منها.
   */
  const isMatchedDoctor = (r: DoctorRow) => !!(r.doctorId || r.surveyDoctorId);
  const lockedCell = (matched: boolean, value: string, rawValue: string | undefined, minWidth: number) => {
    if (!matched) return null;
    const differs = !!rawValue && rawValue !== value;
    return (
      <div title={differs ? `في الملف: ${rawValue}` : 'من بيانات الطبيب في التطبيق'}
        style={{
          ...cellInp, minWidth, background: '#f8fafc', borderColor: '#e2e8f0',
          color: value ? '#334155' : '#94a3b8', cursor: 'default',
          whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis',
        }}>
        {value || '—'}
      </div>
    );
  };

  const setDocCell = (i: number, patch: Partial<DoctorRow>) => setDocRows(rs => rs.map((r, idx) => (idx === i ? { ...r, ...patch } : r)));
  const removeDocRow = (i: number) => setDocRows(rs => rs.filter((_, idx) => idx !== i));
  const setPharmCell = (i: number, patch: Partial<PharmacyRow>) => setPharmRows(rs => rs.map((r, idx) => (idx === i ? { ...r, ...patch } : r)));
  const removePharmRow = (i: number) => setPharmRows(rs => rs.filter((_, idx) => idx !== i));

  const docReady = docRows.filter(r => r.repId).length;
  const pharmReady = pharmRows.filter(r => r.repId).length;
  const readyCount = docReady + pharmReady;
  const missingRepCount = totalRows - readyCount;

  const save = async () => {
    if (totalRows === 0) return;
    // صف بلا مندوب لا يُحفَظ إطلاقاً. كان يُهمَل صامتاً فتظهر أعداد الزيارات أقل
    // من الملف بلا سبب ظاهر — يُسأل عنه صراحةً مع أسماء المندوبين المتأثرين.
    if (missingRepCount > 0) {
      const byName = new Map<string, number>();
      for (const r of [...docRows, ...pharmRows]) {
        if (r.repId) continue;
        const who = (r.repName || '').trim() || '(بلا اسم مندوب)';
        byName.set(who, (byName.get(who) ?? 0) + 1);
      }
      const lines = [...byName.entries()].sort((a, b) => b[1] - a[1]).slice(0, 10)
        .map(([n, c]) => `• ${n}: ${c} صف`).join('\n');
      if (!confirm(`⚠️ ${missingRepCount} صف بلا مندوب مطابَق ولن يُحفَظ:\n\n${lines}\n\nالأفضل الرجوع وتطابق هذه الأسماء أولاً. متابعة الحفظ بدونها؟`)) return;
    }
    setSaving(true); setError('');
    try {
      const rememberRepLinks = rememberChoices
        ? needsDecision.filter(e => nameChoice[e.key]).map(e => ({
            fromName: e.raw,
            scientificRepId: nameChoice[e.key] === 'none' ? null : Number(nameChoice[e.key]),
          }))
        : [];
      const rememberDoctorLinks = rememberDoctorChoices
        ? visiblePendingDoctors.filter(e => doctorChoice[e.key]).map(e => ({
            fromName: e.raw,
            areaName: e.areaName || null,
            doctorId: doctorChoice[e.key] === 'new' ? null : Number(doctorChoice[e.key]),
            // «ليس أياً منهم» يرفض المرشّحين المعروضين الآن تحديداً — تُحفظ قائمتهم
            // كي لا يُعاد السؤال نفسه، ويُعاد فقط إن ظهر مرشّح جديد لاحقاً.
            rejectedIds: doctorChoice[e.key] === 'new' ? e.suggestions.map(s => s.id) : undefined,
          }))
        : [];
      // بصمة واحدة لكل ضغطة «حفظ» — تُعاد مع المحاولات التلقائية لنفس الدفعة
      // فيتعرّف الخادم أنها هي نفسها ولا يكرّرها؛ ضغطة حفظ جديدة تولّد بصمة جديدة.
      const clientToken = newSaveToken();
      const body = JSON.stringify({
        doctorRows: docRows, pharmacyRows: pharmRows,
        rememberRepLinks, rememberDoctorLinks, fileName, clientToken,
        source: fromPendingImport ? (initialData?.source === 'dofied' ? 'dofied' : 'telegram') : 'excel',
      });

      // الخلل الذي كان يُفقِد العمل: انقطاع اتصال لحظي أثناء الحفظ يرفع
      // «Failed to fetch» الخام من المتصفّح (الطلب لا يصل الخادم إطلاقاً)، فتبدو
      // الرسالة وكأنها خطأ في البيانات بينما هي انقطاع شبكة. تُعاد المحاولة
      // تلقائياً، ويُشرح السبب بالعربية إن فشلت كل المحاولات.
      const ATTEMPTS = 3;
      let j: any = null;
      let netErr: Error | null = null;
      for (let attempt = 1; attempt <= ATTEMPTS; attempt++) {
        try {
          const res = await fetch(`${API}/api/doctors/visits/import-commit`, {
            method: 'POST', headers: { 'Content-Type': 'application/json', ...authH }, body,
          });
          // 502/504 من البوّابة يعودان HTML لا JSON — قراءة الردّ نصاً أولاً
          // تمنع استبدال السبب الحقيقي بخطأ تحليل JSON غامض.
          const text = await res.text();
          let parsed: any = null;
          try { parsed = text ? JSON.parse(text) : null; } catch { /* ردّ غير JSON */ }

          if (res.ok && parsed?.success) { j = parsed; break; }

          const msg = parsed?.error || parsed?.message
            || (res.status === 502 || res.status === 504
                ? 'انتهت مهلة الخادم أثناء الحفظ'
                : `فشل الحفظ (رمز ${res.status})`);
          // أخطاء الخادم المؤقّتة فقط تُعاد محاولتها؛ أخطاء البيانات (4xx) لا.
          if (res.status < 500) throw new Error(msg);
          netErr = new Error(msg);
        } catch (e) {
          // رفض fetch نفسه = انقطاع اتصال/تعذّر وصول، لا ردّ من الخادم إطلاقاً.
          if (e instanceof TypeError) netErr = new Error('تعذّر الوصول إلى الخادم (انقطاع اتصال)');
          else throw e;
        }
        if (attempt < ATTEMPTS) {
          setInfo(`⚠️ تعذّر الوصول إلى الخادم — إعادة المحاولة تلقائياً (${attempt}/${ATTEMPTS - 1})…`);
          await sleep(2500 * attempt);
        }
      }
      if (!j) {
        throw new Error(
          `${netErr?.message || 'فشل الحفظ'}.\n\n`
          + '✅ لم يُفقد شيء: مراجعتك ومطابقة الأسماء محفوظة في هذا المتصفّح — '
          + 'حتى لو أغلقت الصفحة أو حدّثتها ستُستأنف من حيث توقّفت. '
          + 'تحقّق من الاتصال بالإنترنت ثم اضغط «حفظ» مرة أخرى.'
        );
      }
      const d = j.data;
      clearDraft(); // حُفِظت فعلاً — المسودة لم تعد تمثّل عملاً غير محفوظ
      onSaved?.((d.alreadyImported ? 'هذه الدفعة كانت محفوظة مسبقاً — ' : '')
        + `تمت إضافة ${d.imported} زيارة (${d.doctor?.imported ?? 0} طبيب، ${d.pharmacy?.imported ?? 0} صيدلية)`
        + `${d.skipped > 0 ? ` — تم تجاهل ${d.skipped} صف` : ''}.`
        + (d.errors?.length ? `\n${d.errors.slice(0, 12).join('\n')}` : ''));
      onClose();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'فشل الحفظ');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div style={overlay} onClick={onClose}>
      <div style={panel} dir="rtl" onClick={e => e.stopPropagation()}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 6 }}>
          <h3 style={{ margin: 0, fontSize: 17, fontWeight: 800, color: '#1e293b' }}>📥 استيراد زيارات من إكسل</h3>
          <button onClick={onClose} style={xBtn}>✕</button>
        </div>
        <p style={{ margin: '0 0 14px', fontSize: 12.5, color: '#64748b', lineHeight: 1.7 }}>
          ارفع ملف إكسل يحتوي زيارات الأطباء (وصيدليات إن وُجدت) — سيتم ملء زيارات كل مندوب
          حسب اسمه في الملف. راجع النتيجة وصحّحها قبل الحفظ النهائي.
          <br />يمكنك أيضاً لصق الملف مباشرة (Ctrl+V) — سواء كان منسوخاً من الواتساب أو من الحاسوب.
        </p>

        {totalRows === 0 && draftFound && (
          <div style={draftBox}>
            <div style={{ fontWeight: 800, fontSize: 13, marginBottom: 4 }}>
              🕓 لديك مراجعة لم تُحفَظ بعد
            </div>
            <div style={{ fontSize: 12.2, lineHeight: 1.7, marginBottom: 9 }}>
              ملف «{draftFound.fileName || 'بدون اسم'}» —{' '}
              {(draftFound.docRows?.length ?? 0) + (draftFound.pharmRows?.length ?? 0)} صف
              {draftFound.savedAt ? ` (آخر حفظ محلي: ${new Date(draftFound.savedAt).toLocaleString('ar-IQ')})` : ''}.
              <br />استأنفها لتعود كل مطابقات أسماء المندوبين والأطباء كما تركتها — بلا إعادة رفع الملف.
            </div>
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
              <button onClick={restoreDraft} style={applyBtn}>↩️ استئناف المراجعة</button>
              <button onClick={() => { if (confirm('حذف المراجعة المحفوظة نهائياً والبدء من ملف جديد؟')) discardDraft(); }}
                style={{ ...cancelBtn, padding: '7px 14px', fontSize: 12.5 }}>
                🗑️ تجاهلها والبدء من جديد
              </button>
            </div>
          </div>
        )}

        {totalRows === 0 && !draftFound && (
          <>
            <VisitImportFilesPanel token={token} />
            <div style={dropZone}>
              <input ref={fileInputRef} type="file" accept=".xlsx,.xls,.csv" style={{ display: 'none' }}
                onChange={e => onFile(e.target.files)} />
              <button onClick={() => fileInputRef.current?.click()} disabled={extracting} style={imgBtn}>
                {extracting ? '⏳ جاري القراءة…' : '📄 اختر ملف إكسل'}
              </button>
              <button onClick={downloadTemplate} title="تنزيل ملف إكسل بالأعمدة الصحيحة وصفوف مثال وورقة تعليمات"
                style={templateBtn}>
                ⬇️ تحميل نموذج الملف
              </button>
            </div>
          </>
        )}

        {error && <div style={errBox}>⚠️ {error}</div>}
        {info && <div style={infoBox}>{info}</div>}
        {idNotes.map((n, i) => (
          <details key={i} style={infoBox}>
            <summary style={{ cursor: 'pointer' }}>{n.split(':')[0]}</summary>
            <div style={{ marginTop: 4, lineHeight: 1.8 }}>{n.slice(n.indexOf(':') + 1)}</div>
          </details>
        ))}

        {totalRows > 0 && !nameApplied && needsDecision.length > 0 && (
          <div style={{ marginTop: 10 }}>
            <div style={{ fontSize: 12.5, fontWeight: 800, color: '#92400e', marginBottom: 8 }}>
              🔗 طابِق أسماء المندوبين أولاً ({decidedCount}/{needsDecision.length}) — يُطبَّق على كل صفوف كل اسم دفعة واحدة
            </div>
            <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 8, flexWrap: 'wrap', fontSize: 11.5, color: '#64748b' }}>
              <span>القائمة تعرض كل مستخدمي المكتب غير المربوطين ({unlinkedRepCount}): المحافظات كلٌّ تحت محافظته بمختلف الشركات، وبغداد حسب الشركة — ⭐ = محافظة الاسم في الملف.</span>
              <label style={{ display: 'flex', alignItems: 'center', gap: 4, cursor: 'pointer', color: '#334155' }}>
                <input type="checkbox" checked={showLinkedReps} onChange={ev => setShowLinkedReps(ev.target.checked)} />
                إظهار المربوطين أيضاً
              </label>
            </div>
            <div style={{ maxHeight: '38vh', overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: 8 }}>
              {needsDecision.map(e => {
                const count = countForName(e.key);
                const pv = provinceOfName.get(e.key);
                const groups = repGroupsFor(e.key);
                return (
                  <div key={e.key} style={card}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 6, flexWrap: 'wrap' }}>
                      <div style={{ fontSize: 13.5, fontWeight: 800, color: '#0f172a' }}>{e.raw}</div>
                      {pv && (
                        <span style={{ fontSize: 10.5, fontWeight: 700, padding: '1px 8px', borderRadius: 999,
                          background: pv === 'بغداد' ? '#e0f2fe' : '#fef3c7', color: pv === 'بغداد' ? '#075985' : '#92400e' }}>
                          📍 {pv}
                        </span>
                      )}
                      <span style={{ fontSize: 10.5, color: '#94a3b8' }}>({count} صف)</span>
                    </div>
                    <select
                      value={nameChoice[e.key] ?? ''}
                      onChange={ev => setNameChoice(p => ({ ...p, [e.key]: ev.target.value }))}
                      style={{ width: '100%', padding: '6px 8px', borderRadius: 8, border: '1px solid #cbd5e1', fontSize: 12.5, fontFamily: 'inherit' }}>
                      <option value="">— اختر —</option>
                      {groups.map(g => (
                        <optgroup key={g.label} label={`${g.top ? '⭐ ' : ''}${g.label}`}>
                          {g.reps.map(r => (
                            <option key={r.id} value={r.id}>
                              {r.name}{!g.baghdad && r.company ? ` — ${r.company}` : ''}{r.role && r.role !== 'مندوب' ? ` · ${r.role}` : ''}{r.linked ? ' (مربوط)' : ''}
                            </option>
                          ))}
                        </optgroup>
                      ))}
                      <option value="none">🚫 ليس مندوباً — تجاهل صفوفه</option>
                    </select>
                  </div>
                );
              })}
            </div>
            <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginTop: 10, flexWrap: 'wrap' }}>
              <label style={{ display: 'flex', alignItems: 'center', gap: 5, fontSize: 12, color: '#334155', cursor: 'pointer' }}>
                <input type="checkbox" checked={rememberChoices} onChange={e => setRememberChoices(e.target.checked)} />
                تذكّر هذه المطابقة لملفات لاحقة (ميركاتو والاستيراد القادم)
              </label>
              <button onClick={applyNameMatching} style={{ ...applyBtn, marginInlineStart: 'auto' }}>
                {decidedCount > 0 ? `تطبيق المطابقة على الجدول (${decidedCount})` : 'متابعة بدون مطابقة'}
              </button>
            </div>
          </div>
        )}

        {totalRows > 0 && nameApplied && doctorGateOpen && (
          <div style={{ marginTop: 10 }}>
            <div style={{ fontSize: 12.5, fontWeight: 800, color: '#92400e', marginBottom: 4 }}>
              🩺 تأكيد أسماء أطباء مشابهة ({doctorDecidedCount}/{visiblePendingDoctors.length})
            </div>
            <p style={{ margin: '0 0 8px', fontSize: 11.5, color: '#78716c' }}>
              الاسم في الملف يشبه طبيباً (أو أكثر) مسجَّلاً مسبقاً — قارن المنطقة/الاختصاص/الصيدلية أدناه لتأكيد أنه نفس الشخص، أو اختر إنشاء طبيب جديد إن لم يكن كذلك.
            </p>
            <div style={{ maxHeight: '42vh', overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: 10 }}>
              {visiblePendingDoctors.map(e => {
                const count = countForDoctorName(e.key);
                return (
                  <div key={e.key} style={card}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 4 }}>
                      <div style={{ fontSize: 13.5, fontWeight: 800, color: '#0f172a' }}>{e.raw}</div>
                      <span style={{ fontSize: 10.5, color: '#94a3b8' }}>({count} صف)</span>
                    </div>
                    {(e.areaName || e.specialty || e.pharmacyName || e.dates?.length) && (
                      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginBottom: 8, fontSize: 11 }}>
                        {e.areaName && <span style={chipMuted}>📍 {e.areaName}</span>}
                        {e.specialty && <span style={chipMuted}>🩺 {e.specialty}</span>}
                        {e.pharmacyName && <span style={chipMuted}>🏪 {e.pharmacyName}</span>}
                        {!!e.dates?.length && <span style={chipMuted}>📅 {e.dates.join('، ')}</span>}
                      </div>
                    )}
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                      {e.suggestions.map(s => {
                        const selected = doctorChoice[e.key] === String(s.id);
                        return (
                          <label key={s.id} style={{ ...candidateRow, ...(selected ? candidateRowOn : {}) }}>
                            <input type="radio" name={`doc-${e.key}`} checked={selected}
                              onChange={() => setDoctorChoice(p => ({ ...p, [e.key]: String(s.id) }))} />
                            <div style={{ flex: 1, minWidth: 0 }}>
                              <div style={{ fontSize: 12.5, fontWeight: 700, color: '#0f172a' }}>
                                {s.name} <span style={{ fontWeight: 600, color: '#6366f1' }}>(تشابه {Math.round(s.score * 100)}%)</span>
                                {s.crossArea && (
                                  <span title="لا يوجد مرشّح بنفس منطقة هذا الصف — هذا المرشّح من منطقة مختلفة، راجعه بعناية أكبر قبل التأكيد"
                                    style={{ marginInlineStart: 6, fontSize: 10.5, fontWeight: 700, color: '#b45309', background: '#fffbeb', border: '1px solid #fbbf24', borderRadius: 6, padding: '1px 6px' }}>
                                    ⚠️ منطقة مختلفة
                                  </span>
                                )}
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
                      <label style={{ ...candidateRow, ...(doctorChoice[e.key] === 'new' ? candidateRowOn : {}) }}>
                        <input type="radio" name={`doc-${e.key}`} checked={doctorChoice[e.key] === 'new'}
                          onChange={() => setDoctorChoice(p => ({ ...p, [e.key]: 'new' }))} />
                        <span style={{ fontSize: 12.5, fontWeight: 700, color: '#334155' }}>🆕 ليس أياً منهم — أنشئ طبيباً جديداً بهذا الاسم</span>
                      </label>
                    </div>
                  </div>
                );
              })}
            </div>
            <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginTop: 10, flexWrap: 'wrap' }}>
              <label style={{ display: 'flex', alignItems: 'center', gap: 5, fontSize: 12, color: '#334155', cursor: 'pointer' }}>
                <input type="checkbox" checked={rememberDoctorChoices} onChange={e => setRememberDoctorChoices(e.target.checked)} />
                تذكّر هذه المطابقة لملفات لاحقة بنفس الاسم (حتى لو كُتب بصيغة مختلفة قليلاً)
              </label>
              <button onClick={applyDoctorMatching} style={{ ...applyBtn, marginInlineStart: 'auto' }}>
                {doctorDecidedCount > 0 ? `تطبيق المطابقة على الجدول (${doctorDecidedCount})` : 'متابعة بدون مطابقة'}
              </button>
            </div>
          </div>
        )}

        {totalRows > 0 && nameApplied && !doctorGateOpen && (
          <>
            <datalist id="visit-item-options">
              {itemOptions.map(n => <option key={n} value={n} />)}
            </datalist>
            {provinceRowCount > 0 && (
              <div style={{ margin: '10px 0 0', padding: '8px 12px', borderRadius: 10, background: '#ecfdf5', border: '1px solid #a7f3d0', color: '#065f46', fontSize: 12.2, fontWeight: 600, lineHeight: 1.7 }}>
                🗺️ {provinceRowCount} زيارة في المحافظات (حسب client-city / rep-city في الملف) تُحفظ مباشرة باسم مندوبها بلا مطابقة أطباء بغداد: يُسجَّل الطبيب أو الصيدلية في سيرفي المحافظة مرة واحدة، وتُضاف الزيارة تحته.
              </div>
            )}
            <div style={{ display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap', margin: '10px 0' }}>
              <span style={{ fontSize: 12, fontWeight: 700, color: '#166534' }}>✅ {readyCount} صف جاهز</span>
              {(() => {
                const unmatched = docRows.filter(r => r.itemName && !r.itemId).length + pharmRows.filter(r => r.itemName && !r.itemId).length;
                return unmatched > 0 ? (
                  <span style={{ fontSize: 12, fontWeight: 700, color: '#b45309' }}>💊 {unmatched} ايتم غير مطابَق للكتالوج — اختر اسمه الصحيح من خانة الايتم</span>
                ) : null;
              })()}
              {(() => {
                const aiPharmacies = docRows.filter(r => r.pharmacyFromAI).length;
                return aiPharmacies > 0 ? (
                  <span style={{ fontSize: 12, fontWeight: 700, color: '#b45309' }}>✨ {aiPharmacies} صيدلية اقترحها الذكاء الاصطناعي — راجعها في الخانات الصفراء</span>
                ) : null;
              })()}
              {missingRepCount > 0 && (
                <span style={{ fontSize: 12, fontWeight: 700, color: '#b91c1c' }}>⚠️ {missingRepCount} صف بلا مندوب — صحّحه أدناه أو سيُتجاهل</span>
              )}
              {visiblePendingDoctors.length > 0 && (
                <button onClick={() => setDoctorNamesApplied(false)} style={bulkBtn}>🩺 إعادة مطابقة أسماء الأطباء</button>
              )}
              <button onClick={() => setNameApplied(false)} style={{ ...bulkBtn, marginInlineStart: 'auto' }}>🔗 إعادة مطابقة الأسماء</button>
            </div>

            {docRows.length > 0 && pharmRows.length > 0 && (
              <div style={{ display: 'flex', gap: 6, marginBottom: 10 }}>
                <button onClick={() => setGridTab('doctors')} style={gridTab === 'doctors' ? tabBtnOn : tabBtnOff}>
                  👨‍⚕️ زيارات الأطباء ({docRows.length})
                </button>
                <button onClick={() => setGridTab('pharmacies')} style={gridTab === 'pharmacies' ? tabBtnOn : tabBtnOff}>
                  🏪 زيارات الصيدليات ({pharmRows.length})
                </button>
              </div>
            )}

            {(gridTab === 'doctors' || pharmRows.length === 0) && docRows.length > 0 && (
              <div style={{ overflowX: 'auto', border: '1px solid #e2e8f0', borderRadius: 10, maxHeight: '46vh', overflowY: 'auto' }}>
                <table style={{ borderCollapse: 'collapse', fontSize: 12.5, width: '100%' }}>
                  <thead>
                    <tr style={{ background: '#f8fafc', position: 'sticky', top: 0, zIndex: 1 }}>
                      {['المندوب', 'الطبيب', 'الاختصاص', 'المنطقة', 'الصيدلية', 'الايتم', 'التاريخ', 'الفيدباك', 'الموقع', 'الملاحظات', ''].map(h => (
                        <th key={h} style={th}>{h}</th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {docRows.map((r, i) => (
                      <tr key={i} style={{ background: !r.repId ? '#fef2f2' : i % 2 ? '#fafbfc' : '#fff' }}>
                        <td style={td}>
                          <select value={r.repId ?? ''} onChange={e => setDocCell(i, { repId: e.target.value ? Number(e.target.value) : null })}
                            style={{ ...cellInp, minWidth: 130, borderColor: r.repId ? '#e2e8f0' : '#fca5a5' }}>
                            <option value="">{r.repName || '— اختر —'}</option>
                            {reps.filter(rp => rp.id > 0 || rp.id === r.repId).map(rp => <option key={rp.id} value={rp.id}>{rp.name}</option>)}
                          </select>
                        </td>
                        <td style={td}>
                          {/* طبيب مطابَق لطبيب موجود: يُعرض اسمه كما هو في التطبيق ولا يُعدَّل هنا —
                              الزيارة تُضاف إليه فقط، واسمه في التطبيق يبقى دون تغيير. */}
                          {isMatchedDoctor(r) ? (
                            <div title={[
                                r.doctorId ? 'مطابَق لطبيب موجود في التطبيق' : 'مطابَق لطبيب في السيرفي — سيُربط به عند الحفظ',
                                r.rawDoctorName && r.rawDoctorName !== r.doctorName ? `في الملف: ${r.rawDoctorName}` : '',
                              ].filter(Boolean).join(' · ')}
                              style={{ ...cellInp, minWidth: 140, background: '#f0fdf4', borderColor: '#bbf7d0', display: 'flex', alignItems: 'center', gap: 4, cursor: 'default' }}>
                              <span>🔗</span><span style={{ fontWeight: 600 }}>{r.doctorName}</span>
                            </div>
                          ) : (
                            <input value={r.doctorName} onChange={e => setDocCell(i, { doctorName: e.target.value })} style={{ ...cellInp, minWidth: 140 }} />
                          )}
                        </td>
                        {/* الاختصاص/المنطقة/الصيدلية لطبيب مطابَق تُعرض من بيانات التطبيق
                            الأصلية ولا تُعدَّل من الملف — الملف يضيف زيارة فقط. */}
                        <td style={td}>{lockedCell(isMatchedDoctor(r), r.specialty, r.rawSpecialty, 90)
                          ?? <input value={r.specialty} onChange={e => setDocCell(i, { specialty: e.target.value })} style={{ ...cellInp, minWidth: 90 }} />}</td>
                        <td style={td}>{lockedCell(isMatchedDoctor(r), r.areaName, r.rawAreaName, 90)
                          ?? <input value={r.areaName} onChange={e => setDocCell(i, { areaName: e.target.value, areaId: null })} style={{ ...cellInp, minWidth: 90 }} />}</td>
                        {/* صيدلية الطبيب مقفلة كباقي هويته إلا حين تكون فارغة عنده أصلاً في
                            التطبيق/السيرفي واستُخرجت من الملف — تُعرض قابلة للتعديل ومميَّزة
                            بلون تنبيه كي يراجعها المستخدم ويؤكّدها أو يمسحها. */}
                        <td style={td}>{(isMatchedDoctor(r) && !r.pharmacyFromFile) ? lockedCell(true, r.pharmacyName, r.rawPharmacyName, 110) : (
                          <>
                            <input value={r.pharmacyName} onChange={e => setDocCell(i, { pharmacyName: e.target.value, pharmacyFromAI: false })}
                              title={r.pharmacyFromFile
                                ? (r.pharmacyFromAI ? 'اقترحها الذكاء الاصطناعي من نص الملاحظة — راجعها بعناية، عدّلها أو امسحها؛ وستُحفظ في سجل الطبيب عند التأكيد' : 'مستخرَجة من الملف — راجعها وعدّلها أو امسحها، وستُحفظ في سجل الطبيب عند التأكيد')
                                : undefined}
                              style={{ ...cellInp, minWidth: 110, ...(r.pharmacyFromFile ? { background: '#fffbeb', borderColor: '#fbbf24' } : {}) }} />
                            {r.pharmacyFromAI && <span style={{ fontSize: 11, marginRight: 4 }} title="اقتراح ذكاء اصطناعي">✨</span>}
                          </>
                        )}</td>
                        <td style={td}>
                          <input list="visit-item-options" value={r.itemName} onChange={e => setDocCell(i, { itemName: e.target.value, itemId: null, itemSuggestionId: null, itemSuggestionName: null })}
                            title={r.itemId ? 'مطابَق لايتم في التطبيق — يُحفظ بالاسم القانوني' : (r.itemName ? 'ايتم غير مطابَق — اختر الاسم الصحيح من القائمة ليُحفظ بالاسم القانوني ويُتذكَّر للمرات القادمة' : undefined)}
                            style={{ ...cellInp, minWidth: 110, ...(r.itemId ? { background: '#f0fdf4', borderColor: '#bbf7d0', fontWeight: 600 } : {}) }} />
                          {!r.itemId && r.itemSuggestionName && (
                            <button onClick={() => setDocCell(i, { itemName: r.itemSuggestionName!, itemSuggestionId: null, itemSuggestionName: null })}
                              title="اضغط لتأكيد هذا الاسم"
                              style={{ display: 'block', marginTop: 3, fontSize: 11, padding: '2px 6px', borderRadius: 6, border: '1px solid #fbbf24', background: '#fffbeb', color: '#92400e', cursor: 'pointer', whiteSpace: 'nowrap' }}>
                              هل تقصد: {r.itemSuggestionName}؟
                            </button>
                          )}
                        </td>
                        <td style={td}><input type="date" value={r.date} onChange={e => setDocCell(i, { date: e.target.value })} style={{ ...cellInp, minWidth: 120 }} /></td>
                        <td style={td}>
                          <select value={r.feedback} onChange={e => setDocCell(i, { feedback: e.target.value })} style={{ ...cellInp, minWidth: 100 }}>
                            {FEEDBACK_OPTS.map(o => <option key={o.value} value={o.value}>{o.label}</option>)}
                          </select>
                        </td>
                        <td style={{ ...td, textAlign: 'center' }}>{geoBadge(r.geoCorrect)}</td>
                        <td style={td}><input value={r.notes} onChange={e => setDocCell(i, { notes: e.target.value })} style={{ ...cellInp, minWidth: 120 }} /></td>
                        <td style={{ ...td, textAlign: 'center' }}>
                          <button onClick={() => removeDocRow(i)} title="حذف الصف" style={delBtn}>×</button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}

            {(gridTab === 'pharmacies' || docRows.length === 0) && pharmRows.length > 0 && (
              <div style={{ overflowX: 'auto', border: '1px solid #e2e8f0', borderRadius: 10, maxHeight: '46vh', overflowY: 'auto' }}>
                <table style={{ borderCollapse: 'collapse', fontSize: 12.5, width: '100%' }}>
                  <thead>
                    <tr style={{ background: '#f8fafc', position: 'sticky', top: 0, zIndex: 1 }}>
                      {['المندوب', 'الصيدلية', 'المنطقة', 'الايتم', 'التاريخ', 'الموقع', 'الملاحظات', ''].map(h => (
                        <th key={h} style={th}>{h}</th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {pharmRows.map((r, i) => (
                      <tr key={i} style={{ background: !r.repId ? '#fef2f2' : i % 2 ? '#fafbfc' : '#fff' }}>
                        <td style={td}>
                          <select value={r.repId ?? ''} onChange={e => setPharmCell(i, { repId: e.target.value ? Number(e.target.value) : null })}
                            style={{ ...cellInp, minWidth: 130, borderColor: r.repId ? '#e2e8f0' : '#fca5a5' }}>
                            <option value="">{r.repName || '— اختر —'}</option>
                            {reps.filter(rp => rp.id > 0 || rp.id === r.repId).map(rp => <option key={rp.id} value={rp.id}>{rp.name}</option>)}
                          </select>
                        </td>
                        <td style={td}><input value={r.pharmacyName} onChange={e => setPharmCell(i, { pharmacyName: e.target.value })} style={{ ...cellInp, minWidth: 160 }} /></td>
                        <td style={td}><input value={r.areaName} onChange={e => setPharmCell(i, { areaName: e.target.value, areaId: null })} style={{ ...cellInp, minWidth: 100 }} /></td>
                        <td style={td}>
                          <input list="visit-item-options" value={r.itemName} onChange={e => setPharmCell(i, { itemName: e.target.value, itemId: null, itemSuggestionId: null, itemSuggestionName: null })}
                            title={r.itemId ? 'مطابَق لايتم في التطبيق — يُحفظ بالاسم القانوني' : (r.itemName ? 'ايتم غير مطابَق — اختر الاسم الصحيح من القائمة ليُحفظ بالاسم القانوني ويُتذكَّر للمرات القادمة' : undefined)}
                            style={{ ...cellInp, minWidth: 110, ...(r.itemId ? { background: '#f0fdf4', borderColor: '#bbf7d0', fontWeight: 600 } : {}) }} />
                          {!r.itemId && r.itemSuggestionName && (
                            <button onClick={() => setPharmCell(i, { itemName: r.itemSuggestionName!, itemSuggestionId: null, itemSuggestionName: null })}
                              title="اضغط لتأكيد هذا الاسم"
                              style={{ display: 'block', marginTop: 3, fontSize: 11, padding: '2px 6px', borderRadius: 6, border: '1px solid #fbbf24', background: '#fffbeb', color: '#92400e', cursor: 'pointer', whiteSpace: 'nowrap' }}>
                              هل تقصد: {r.itemSuggestionName}؟
                            </button>
                          )}
                        </td>
                        <td style={td}><input type="date" value={r.date} onChange={e => setPharmCell(i, { date: e.target.value })} style={{ ...cellInp, minWidth: 120 }} /></td>
                        <td style={{ ...td, textAlign: 'center' }}>{geoBadge(r.geoCorrect)}</td>
                        <td style={td}><input value={r.notes} onChange={e => setPharmCell(i, { notes: e.target.value })} style={{ ...cellInp, minWidth: 160 }} /></td>
                        <td style={{ ...td, textAlign: 'center' }}>
                          <button onClick={() => removePharmRow(i)} title="حذف الصف" style={delBtn}>×</button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </>
        )}

        <div style={{ display: 'flex', gap: 10, justifyContent: 'flex-start', marginTop: 16 }}>
          {totalRows > 0 && nameApplied && !doctorGateOpen && (
            <button onClick={save} disabled={saving || readyCount === 0} style={{ ...saveBtn, opacity: saving || readyCount === 0 ? 0.6 : 1 }}>
              {saving ? '⏳ جاري الحفظ…' : `💾 حفظ ${readyCount} زيارة`}
            </button>
          )}
          <button onClick={onClose} style={cancelBtn}>إغلاق</button>
          {totalRows > 0 && draftSavedAt && (
            <span title="المراجعة محفوظة في هذا المتصفّح — لن تُفقد عند تحديث الصفحة أو انقطاع الاتصال"
              style={{ alignSelf: 'center', fontSize: 11.5, color: '#16a34a', fontWeight: 700 }}>
              ✓ المراجعة محفوظة محلياً
            </span>
          )}
          {fromPendingImport && onCancelPending && (
            <button
              onClick={() => { if (confirm('إلغاء هذا الملف نهائياً بلا حفظ أي شيء منه؟')) onCancelPending(); }}
              style={{ ...cancelBtn, color: '#dc2626', borderColor: '#fecaca' }}
            >
              🗑️ إلغاء الملف نهائياً
            </button>
          )}
        </div>
      </div>
    </div>
  );
}

/** تطبيع محلي مطابق لِـ normalizeRepName في الخادم — لتجميع صفوف نفس اسم المندوب. */
function normalizeLocal(s: string): string {
  return s.trim()
    .replace(/[أإآٱ]/g, 'ا')
    .replace(/ة/g, 'ه')
    .replace(/ـ/g, '')
    .replace(/[ً-ٟ]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

/** شارة صحة الموقع (عمود correct-geo في ملفات CRM): أخضر = قريب من موقع الطبيب، أحمر = بعيد، شرطة = غير متوفر بالملف. */
function geoBadge(geoCorrect: boolean | null) {
  if (geoCorrect === true) return <span title="قريب من موقع الطبيب" style={{ display: 'inline-block', width: 10, height: 10, borderRadius: '50%', background: '#16a34a' }} />;
  if (geoCorrect === false) return <span title="بعيد عن موقع الطبيب" style={{ display: 'inline-block', width: 10, height: 10, borderRadius: '50%', background: '#dc2626' }} />;
  return <span style={{ color: '#94a3b8' }}>—</span>;
}

// ── styles ──
const overlay: React.CSSProperties = { position: 'fixed', inset: 0, background: 'rgba(15,23,42,0.55)', display: 'flex', alignItems: 'flex-start', justifyContent: 'center', zIndex: 9999, padding: '24px 12px', overflowY: 'auto' };
const panel: React.CSSProperties = { background: '#fff', borderRadius: 16, padding: 20, width: '100%', maxWidth: 1080, boxShadow: '0 20px 60px rgba(0,0,0,0.3)' };
const xBtn: React.CSSProperties = { background: 'none', border: 'none', fontSize: 19, color: '#94a3b8', cursor: 'pointer', lineHeight: 1 };
const dropZone: React.CSSProperties = { display: 'flex', gap: 12, alignItems: 'center', justifyContent: 'center', padding: 22, border: '2px dashed #c7d2fe', borderRadius: 12, background: '#eef2ff' };
const imgBtn: React.CSSProperties = { padding: '9px 18px', background: '#6366f1', color: '#fff', border: 'none', borderRadius: 10, fontWeight: 700, fontSize: 14, cursor: 'pointer' };
const templateBtn: React.CSSProperties = { padding: '9px 18px', background: '#fff', color: '#4338ca', border: '1.5px solid #c7d2fe', borderRadius: 10, fontWeight: 700, fontSize: 13.5, cursor: 'pointer' };
const card: React.CSSProperties = { border: '1px solid #e2e8f0', borderRadius: 10, padding: 10, background: '#f8fafc' };
const chipMuted: React.CSSProperties = { background: '#fff', border: '1px solid #e2e8f0', borderRadius: 20, padding: '2px 9px', color: '#475569', fontWeight: 500 };
const candidateRow: React.CSSProperties = { display: 'flex', alignItems: 'center', gap: 8, padding: '6px 9px', borderRadius: 8, border: '1.5px solid #e2e8f0', background: '#fff', cursor: 'pointer' };
const candidateRowOn: React.CSSProperties = { borderColor: '#6366f1', background: '#eef2ff' };
const th: React.CSSProperties = { padding: '7px 6px', fontSize: 11, fontWeight: 700, color: '#64748b', textAlign: 'right', whiteSpace: 'nowrap', borderBottom: '2px solid #e2e8f0' };
const td: React.CSSProperties = { padding: '3px 4px', borderBottom: '1px solid #f1f5f9' };
const cellInp: React.CSSProperties = { width: '100%', padding: '5px 7px', border: '1px solid #e2e8f0', borderRadius: 6, fontSize: 12, direction: 'rtl', outline: 'none', fontFamily: 'inherit', boxSizing: 'border-box' };
const delBtn: React.CSSProperties = { background: 'none', border: '1px solid #fecaca', color: '#f87171', borderRadius: 6, padding: '1px 8px', cursor: 'pointer', fontSize: 13, lineHeight: 1.4 };
const bulkBtn: React.CSSProperties = { border: '1px solid #cbd5e1', background: '#fff', borderRadius: 8, padding: '5px 11px', fontSize: 11.5, fontWeight: 700, color: '#334155', cursor: 'pointer', fontFamily: 'inherit' };
const applyBtn: React.CSSProperties = { border: 'none', background: '#4f46e5', color: '#fff', borderRadius: 8, padding: '7px 16px', fontSize: 12.5, fontWeight: 800, cursor: 'pointer', fontFamily: 'inherit' };
const draftBox: React.CSSProperties = { marginTop: 10, padding: '12px 14px', background: '#fffbeb', border: '1.5px solid #fcd34d', borderRadius: 12, color: '#78350f' };
const errBox: React.CSSProperties = { marginTop: 10, padding: '8px 12px', background: '#fef2f2', border: '1px solid #fecaca', borderRadius: 8, color: '#b91c1c', fontSize: 12.5, whiteSpace: 'pre-line' };
const infoBox: React.CSSProperties = { marginTop: 10, padding: '8px 12px', background: '#eff6ff', border: '1px solid #bfdbfe', borderRadius: 8, color: '#1d4ed8', fontSize: 12.5 };
const cancelBtn: React.CSSProperties = { border: '1px solid #cbd5e1', background: '#fff', borderRadius: 10, padding: '9px 16px', fontSize: 13, fontWeight: 700, color: '#475569', cursor: 'pointer', fontFamily: 'inherit' };
const saveBtn: React.CSSProperties = { padding: '10px 22px', background: '#16a34a', color: '#fff', border: 'none', borderRadius: 10, fontWeight: 700, fontSize: 14, cursor: 'pointer' };
const tabBtnBase: React.CSSProperties = { padding: '6px 14px', borderRadius: 20, fontSize: 12.5, fontWeight: 700, cursor: 'pointer', border: '1.5px solid #e2e8f0' };
const tabBtnOn: React.CSSProperties = { ...tabBtnBase, background: '#eef2ff', color: '#4338ca', borderColor: '#6366f1' };
const tabBtnOff: React.CSSProperties = { ...tabBtnBase, background: '#f8fafc', color: '#64748b' };
