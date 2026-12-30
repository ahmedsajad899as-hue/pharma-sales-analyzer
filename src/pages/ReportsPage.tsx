import { useState, useCallback, useEffect, useRef, useMemo, Fragment } from 'react';
import { usePopupBack } from '../hooks/useBackHandler';
import * as XLSX from 'xlsx-js-style';
import { buildTargetActuals, normalizeItemName, fuzzyItemMatch } from '../utils/itemNameMatch';
import { useAuth } from '../context/AuthContext';
import { useLanguage } from '../context/LanguageContext';
import { usePageActive } from '../context/PageActiveContext';
import type { PageId } from '../App';
import { Icon } from '../config/icons';
import RepSelectOptions, { type GroupableRep, groupRepsByTeam } from '../components/RepSelectOptions';
import MultiPickDropdown from '../components/MultiPickDropdown';
import { sendEngagementPing } from '../lib/engagementPing';
import IraqRepsMap from '../components/IraqRepsMap';
import AllProvincesLiquidation from '../components/AllProvincesLiquidation';
import WarehouseGapImportModal from '../components/WarehouseGapImportModal';
import SourceLinesModal from '../components/SourceLinesModal';
import { useExternalRepLinks, ExternalLinkMark } from '../components/ExternalLinkMark';
import RepLinkPrompt from '../components/RepLinkPrompt';
import DofiedLink from '../components/DofiedLink';
import { dofiedPeriod } from '../utils/dofiedLink';
import { useRepPeriods, periodName, startsAfter, RepPeriodNote, type RepPeriod } from '../components/RepPeriods';
import SalesCoverageStrip from '../components/SalesCoverageStrip';
import { lastGet, lastSet, slimRows } from '../lib/lastPage';
import MonthChips, { useSalesMonths, monthDateRange, MONTH_CUSTOM } from '../components/MonthChips';

/* Normalise Arabic area/name text so spelling variants collapse: unify alef/teh-marbuta,
   drop tatweel/diacritics, strip the definite article «ال», and collapse separators
   (-, –, —, ،, comma, /) between words so "الدورة - الصحة" matches "الدورة الصحة".
   Mirrors the backend normalizeArabic so matching is consistent between client and server. */
const normalizeAr = (s: string): string =>
  String(s ?? '')
    .trim()
    .replace(/[أإآٱ]/g, 'ا')   // أ إ آ ٱ → ا
    .replace(/[ةه]/g, 'ه')                // ة/ه → ه
    .replace(/ى/g, 'ي')                        // ى → ي
    .replace(/ـ/g, '')                              // tatweel
    .replace(/[ً-ٟ]/g, '')                    // diacritics
    .replace(/[-–—,،/\\]+/g, ' ')        // separators (dash/comma/slash) → space
    .replace(/(^|\s)ال/g, '$1')               // remove ال (definite article)
    .replace(/\s+/g, ' ')
    .trim();

/* ترتيب أعمدة التصدير = ترتيب الملف الأصلي.

   كان هنا تصفيط «قانوني» بقائمة ثابتة يُعيد ترتيب الأعمدة على هواه، فيخرج
   الملف المُصدَّر بترتيب مختلف عن الملف المرفوع ويصعب مطابقتهما. الآن يُحفظ
   ترتيب الملف كما هو: مفاتيح rawData تُحفظ بترتيب أعمدة الإكسل الأصلي (JSON
   يحفظ ترتيب الإدراج)، والأعمدة الجديدة من ملفات لاحقة تُلحق بعدها.

   الأعمدة التي يضيفها التطبيق ولا وجود لها في الملف (نوع السجل، اسم المندوب
   العلمي) تُلحق في النهاية، ولا تُدرج إلا إذا حملت معلومة فعلية. */
/** يُبقي الأعمدة بترتيب ورودها ويزيل التكرار — لا إعادة تصفيط. */
const keepSourceOrder = (headers: string[]): string[] => {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const h of headers) { if (!seen.has(h)) { seen.add(h); out.push(h); } }
  return out;
};

// Raw-file columns that should never appear in the export (not useful to reps/managers).
const isExcludedColumn = (h: string): boolean => /حالة.*مذخر|حالة.*طلبي/i.test(h);

// يفصل صفوف ملف ميركاتو عن صفوف ملف المكتب داخل نفس مجموعة صفوف التصدير — يُستعمل
// لإضافة شيت «مبيعات ميركاتو» منفصل حين يُدمَج ملف ميركاتو مع ملف مكتب في نفس التحليل.
// صفوف اللكوديشن (ملف mergeGroup بلاحقة «|condition»، أو صف فاتورة مصوّرة/طلبية بوت
// أينما حُفظ) تُفصل عن ميركاتو في شيت «مبيعات اللكوديشن» خاص — ملف اللكوديشن
// sourceSystem='mercato' فكانت صفوفه تختلط بشيت «مبيعات ميركاتو».
const MANUAL_SOURCE_RE = /"source"\s*:\s*"(manual-invoice|[a-z-]+-order)"/;
const isConditionSale = (s: any): boolean =>
  String(s.uploadedFile?.mergeGroup ?? '').endsWith('|condition')
  || (typeof s.rawData === 'string' && MANUAL_SOURCE_RE.test(s.rawData));
const splitMercatoSales = (sales: any[]): { office: any[]; mercato: any[]; condition: any[] } => {
  const condition = sales.filter(isConditionSale);
  const rest      = sales.filter(s => !isConditionSale(s));
  // officeViaWarehouse: صف ميركاتو مرسَل لمذخر اليزن لمسوّق مكتبه من اليزن = مكتب.
  const mercato = rest.filter(s => s.uploadedFile?.sourceSystem === 'mercato' && !s.officeViaWarehouse);
  const office  = rest.filter(s => s.uploadedFile?.sourceSystem !== 'mercato' || s.officeViaWarehouse);
  return { office, mercato, condition };
};
// شيتات المصدر الإضافية في تصدير متعدد المندوبين: ميركاتو/اللكوديشن كلٌّ وحده، فقط حين
// يختلط مع مصدر آخر (مصدر وحيد = الشيت الرئيسي نفسه، فلا داعي لتكراره).
const extraSourceSheets = (sales: any[]): { label: string; sales: any[] }[] => {
  const { office, mercato, condition } = splitMercatoSales(sales);
  const nonEmpty = [office, mercato, condition].filter(a => a.length).length;
  if (nonEmpty < 2) return [];
  return [
    ...(mercato.length   ? [{ label: 'مبيعات ميركاتو',   sales: mercato }]   : []),
    ...(condition.length ? [{ label: 'مبيعات اللكوديشن', sales: condition }] : []),
  ];
};

// عدد الطلبيات الفعلي ضمن مجموعة صفوف — سطر منفصل لكل صنف ضمن نفس الطلبية (نفس رقم
// الطلبية والتاريخ/الوقت والصيدلية والمذخر) يُحسب كطلبية واحدة، لا طلبية لكل سطر. رقم
// الطلبية والمذخر لا يقابلهما عمود مُهيكَل (يعيشان في rawData فقط)، فالاستخراج يمرّ
// عبره حصراً — نفس مجموعات الأسماء البديلة المستعملة في buildSheet/buildMergedSheet
// أعلاه ونفس منطق lib/orderKey.js في الباك-إند (يُبقي صندوق الشاشة وملف Excel متطابقين).
const ORDER_NO_ALIASES  = ['رقم الفاتورة', 'رقم الفاتوره', 'رقم طلبية المذخر', 'رقم طلبيه المذخر', 'رقم الطلبية', 'رقم الطلبيه', 'رقم الطلب'];
const ORDER_WAREHOUSE_ALIASES = ['المذخر', 'اسم المذخر', 'المخزن', 'اسم المخزن', 'المستودع', 'اسم المستودع'];
const ORDER_PHARMACY_ALIASES  = ['الصيدلية', 'اسم الصيدلية', 'العميل', 'اسم العميل', 'الزبون', 'اسم الزبون', 'اسم الشركة', 'اسم الشركه'];
const ORDER_DATE_ALIASES = ['التاريخ', 'تاريخ', 'تاريخ البيع', 'تاريخ الفاتورة', 'تاريخ الطلب', 'تاريخ العملية',
  'أنشات بتاريخ', 'انشات بتاريخ', 'أنشأت بتاريخ', 'انشأت بتاريخ', 'تاريخ الانشاء', 'تاريخ الإنشاء'];
const pickOrderAlias = (raw: Record<string, any>, aliases: string[]): string => {
  for (const key of Object.keys(raw)) {
    if (aliases.some(a => a.toLowerCase() === key.trim().toLowerCase())) {
      const v = raw[key];
      if (v !== undefined && v !== null && String(v).trim() !== '') return String(v).trim();
    }
  }
  return '';
};
const orderKeyFromRawData = (rawData: any): string | null => {
  if (!rawData) return null;
  let raw: any;
  try { raw = JSON.parse(rawData); } catch { return null; }
  const orderNo = pickOrderAlias(raw, ORDER_NO_ALIASES);
  if (!orderNo) return null;
  const dateVal   = pickOrderAlias(raw, ORDER_DATE_ALIASES);
  const warehouse = normalizeAr(pickOrderAlias(raw, ORDER_WAREHOUSE_ALIASES));
  const pharmacy  = normalizeAr(pickOrderAlias(raw, ORDER_PHARMACY_ALIASES));
  return `${orderNo}|${dateVal}|${pharmacy}|${warehouse}`;
};
const countDistinctOrders = (sales: any[]): number => {
  const keys = new Set<string>();
  let unkeyed = 0;
  for (const s of sales) {
    const key = orderKeyFromRawData(s.rawData);
    if (key) keys.add(key); else unkeyed++;
  }
  return keys.size + unkeyed;
};

/* Excel forbids : \ / ? * [ ] in a sheet name (and caps it at 31 chars) — book_append_sheet
   throws otherwise. Rep display names here can legitimately contain "/" (e.g. combined with
   a team-leader label, "الاسم / ليدر المنطقة"), so every sheet-name build must go through
   this instead of a bare `.slice(0, 31)`. */
const sanitizeSheetName = (name: string): string => {
  const cleaned = String(name ?? '').replace(/[:\\/?*[\]]/g, '-').trim();
  return (cleaned || 'sheet').slice(0, 31);
};

/* Apply the shared export look (teal header, borders, column width) to a freshly-built
   worksheet. `aoa` is the same array-of-arrays used to build `ws`. Data rows are tinted
   by source (see classifyRowSource below) — plain white when no source column exists. */
const HEADER_FILL = 'FF2F8F8F';
const BORDER_RGB  = 'FFB9C6C6';
// كود تنسيق إكسل قياسي للفواصل بين كل 3 أرقام — الحرف الظاهر فعلياً (نقطة أو
// فاصلة) يعتمد على إعدادات النظام الإقليمية لدى المستخدم لا على هذا الكود.
const NUM_FMT_THOUSANDS = '#,##0';
const applyNumFmt = (ws: XLSX.WorkSheet, addr: string, fmt: string = NUM_FMT_THOUSANDS) => {
  if (ws[addr]) ws[addr].s = { ...ws[addr].s, numFmt: fmt };
};

/* تمييز كل صف بلون خفيف حسب مصدره: ميركاتو / مبيع مكتب / ارجاع مكتب. يُقرأ من عمود
   «_sheetName» الخام نفسه — buildSheet/buildMergedSheet يطبّعان قيمته الآن إلى واحدة
   من "ميركاتو"/"مبيع"/"ارجاع" (بدل اسم شيت الملف الأصلي الحرفي مثل "Sheet1")، فيصير
   هذا العمود مصدر الحقيقة لكل من العرض والتلوين معاً. ألوان فاتحة جداً كي تبقى العين
   مرتاحة (لا تلوّث بصري) — RGB مطابق بين نسخة Excel (ARGB) ونسخة الشاشة (CSS). */
type RowSourceKind = 'mercato' | 'officeSale' | 'officeReturn';
const RETURN_TAG_RE = /ارجاع|إرجاع|مرتجع|رجيع|return/i;
const SHEET_TAG_COL_RE = /sheetname/i;
const ROW_FILL_ARGB: Record<RowSourceKind, string> = {
  mercato:      'FFEAF2FB',
  officeSale:   'FFEFF7EF',
  officeReturn: 'FFFBEBEB',
};
const ROW_FILL_CSS: Record<RowSourceKind, string> = {
  mercato:      '#EAF2FB',
  officeSale:   '#EFF7EF',
  officeReturn: '#FBEBEB',
};
const classifyRowSource = (headerRow: any[] = [], row: any[] = []): RowSourceKind | null => {
  const idx = headerRow.findIndex(h => SHEET_TAG_COL_RE.test(String(h ?? '')));
  if (idx === -1) return null;
  const tag = String(row?.[idx] ?? '');
  if (tag.includes('ميركاتو')) return 'mercato';
  if (RETURN_TAG_RE.test(tag)) return 'officeReturn';
  return 'officeSale';
};

/* لوحة ألوان هادئة لتمييز كل شركة في رأس عمود «كل المندوبين العلميين». مرّت
   بمحاولتين: باهتة جداً فبدت بلا فرق فعلي داخل إكسل، ثم مشبَّعة جداً فبدت
   صارخة/غير مريحة — هذه نسخة وسط بينهما (تشبّع 26-28% لا 20% ولا 40%). النطاق
   محصور عمداً بين الأزرق والبنفسجي (200°-320°) بلا أي درجة من الأحمر/الأصفر/
   الأخضر، كي لا تتصادم ألوان الشركات مع دلالتي أحمر=سالب/أخضر=موجب المستعملتين
   لصافي المبيع بنفس الجدول، ولا تبدو الألوان مشوَّهة بصرياً. hex بدل hsl()
   مباشرة كي يُستعمل نفسه في تدرّج CSS على الشاشة وفي تعبئة ARGB بالإكسل. */
const hslToHex = (h: number, s: number, l: number): string => {
  const sf = s / 100, lf = l / 100;
  const k = (n: number) => (n + h / 30) % 12;
  const a = sf * Math.min(lf, 1 - lf);
  const f = (n: number) => lf - a * Math.max(-1, Math.min(k(n) - 3, Math.min(9 - k(n), 1)));
  const toHex = (x: number) => Math.round(x * 255).toString(16).padStart(2, '0');
  return `#${toHex(f(0))}${toHex(f(8))}${toHex(f(4))}`;
};
const companyColorPair = (index: number): [light: string, dark: string] => {
  const hue = 200 + ((index * 26) % 120); // أزرق ← بنفسجي فقط، بعيداً عن الأحمر/الأصفر/الأخضر
  return [hslToHex(hue, 27, 63), hslToHex(hue, 23, 46)];
};
const hexToARGB = (hex: string): string => 'FF' + hex.replace('#', '').toUpperCase();

/* عرض العمود حسب محتواه: أطول نص فيه (الترويسة العريضة أو أي قيمة) + هامش، بين حدّين —
   بدل عرض ثابت 22 لكل الأعمدة. صفوف الخلية الواحدة (عناوين مثل «ملخص بيانات المستخدم»)
   لا تُحتسب حين للشيت أكثر من عمود: تفيض في الخلايا المجاورة الفارغة بدل توسيع العمود كله. */
const COL_W_MIN = 6;
const COL_W_MAX = 50;
const autoColWidth = (aoa: any[][], c: number, nCols: number, headerRows: number): number => {
  let w = 0;
  aoa.forEach((row, r) => {
    if (nCols > 1 && row.length === 1) return;
    const v = row[c];
    if (v === undefined || v === null || v === '') return;
    const text = typeof v === 'number' ? v.toLocaleString('en-US', { maximumFractionDigits: 2 }) : String(v);
    const len = Math.max(...text.split('\n').map(l => l.length));
    w = Math.max(w, r < headerRows ? Math.ceil(len * 1.15) : len); // الترويسة عريضة وبخط أكبر
  });
  return Math.min(COL_W_MAX, Math.max(COL_W_MIN, w + 3));
};

const styleSheet = (ws: XLSX.WorkSheet, aoa: any[][], colWidths?: number[], headerRows = 1) => {
  const nRows = aoa.length;
  const nCols = aoa.reduce((m, r) => Math.max(m, r.length), 0);
  ws['!cols'] = Array.from({ length: nCols }, (_, i) => ({ wch: colWidths?.[i] ?? autoColWidth(aoa, i, nCols, headerRows) }));
  const thinBorder = { style: 'thin', color: { rgb: BORDER_RGB } };
  const headerRow = aoa[headerRows - 1] ?? [];
  for (let r = 0; r < nRows; r++) {
    const isHeader = r < headerRows;
    const kind = isHeader ? null : classifyRowSource(headerRow, aoa[r]);
    const rowFill = isHeader ? HEADER_FILL : (kind ? ROW_FILL_ARGB[kind] : 'FFFFFFFF');
    for (let c = 0; c < nCols; c++) {
      const addr = XLSX.utils.encode_cell({ r, c });
      if (!ws[addr]) continue;
      ws[addr].s = {
        font: isHeader
          ? { bold: true, sz: 11, color: { rgb: 'FFFFFFFF' } }
          : { sz: 10, color: { rgb: 'FF1F2937' } },
        fill: {
          patternType: 'solid',
          fgColor: { rgb: rowFill },
        },
        alignment: { horizontal: isHeader ? 'center' : 'right', vertical: 'center' },
        border: { top: thinBorder, bottom: thinBorder, left: thinBorder, right: thinBorder },
      };
    }
  }
};

/* ─────────────────────────────────────────────────────────────────────────────
   ExcelPreviewModal — spreadsheet-like editor before export
───────────────────────────────────────────────────────────────────────────── */
// role: في تصدير المندوب الواحد، شيتات «part» (مبيعات المكتب / ارجاعات المكتب / مبيعات
// ميركاتو) أجزاء متتالية من شيت «whole» (الكل) — تعديل جزء يعيد بناء الكل ثم «الملخص».
interface PreviewSheet { name: string; rows: string[][]; noTotals?: boolean; role?: 'part' | 'whole'; }

// Normalise a phone number to an international (Iraq-default) wa.me target: digits
// only, leading 0 → 964, 00 prefix dropped, bare local numbers get 964 prepended.
const toWaNumber = (raw?: string | null): string => {
  let d = String(raw ?? '').replace(/\D/g, '');
  if (!d) return '';
  if (d.startsWith('00')) d = d.slice(2);
  if (d.startsWith('964')) return d;
  if (d.startsWith('0')) return '964' + d.slice(1);
  if (d.length <= 10) return '964' + d; // bare local (e.g. 7701234567)
  return d;
};

function ExcelPreviewModal({ sheets: initSheets, onClose, fileName }: {
  sheets: PreviewSheet[];
  onClose: () => void;
  fileName: string;
}) {
  const { t } = useLanguage();
  const [sheets, setSheets]           = useState<PreviewSheet[]>(initSheets);
  const [activeIdx, setActiveIdx]     = useState(0);
  const [editCell, setEditCell]       = useState<{ r: number; c: number } | null>(null);
  const [editVal, setEditVal]         = useState('');
  const [dragCol, setDragCol]         = useState<number | null>(null);
  const [dragOverCol, setDragOverCol] = useState<number | null>(null);
  const [selStart, setSelStart]       = useState<{ r: number; c: number } | null>(null);
  const [selEnd, setSelEnd]           = useState<{ r: number; c: number } | null>(null);
  const [isSelecting, setIsSelecting] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const gridRef  = useRef<HTMLDivElement>(null);

  // ── Auto-scroll while dragging selection near edges ──────
  const handleGridMouseMove = (e: React.MouseEvent<HTMLDivElement>) => {
    if (!isSelecting || !gridRef.current) return;
    const el = gridRef.current;
    const rect = el.getBoundingClientRect();
    const thr = 50; const spd = 14;
    if      (e.clientY < rect.top    + thr) el.scrollTop  -= spd;
    else if (e.clientY > rect.bottom - thr) el.scrollTop  += spd;
    if      (e.clientX < rect.left   + thr) el.scrollLeft -= spd;
    else if (e.clientX > rect.right  - thr) el.scrollLeft += spd;
  };

  const sheet = sheets[activeIdx];

  // Recompute the single-rep «الملخص» sheet (monetary totals + per-item NET table) from
  // the rep's edited data sheet, so deleting a row / editing any value live-updates the
  // summary. Data-sheet values are already currency-converted, so we only re-sum & re-group
  // — no currency logic here. repName and per-item targets are preserved from the old summary.
  const recalcUserSummary = (summaryRows: string[][], dataRows: string[][]): string[][] => {
    const norm = (h: any) => String(h ?? '').trim();
    const VALUE_HEADERS = new Set(['السعر الكلي', 'المجموع الكلي', 'مبلغ الإجمالي', 'إجمالي القيمة ($)']);
    // نفس مجموعة الايتم في ALIAS_GROUPS أعلاه — «الصنف»/«اسم الصنف» ليسا هنا عمداً
    // (في ميركاتو هما الشركة المصنّعة لا اسم المادة)، و«اسم المادة بالمكتب» أُضيف
    // لأنه قد يصبح ترويسة العمود الموحَّدة الفعلية بعد الدمج.
    const ITEM_HEADERS  = new Set(['المادة', 'اسم المادة', 'اسم المادة بالمكتب', 'المنتج', 'اسم المنتج', 'الدواء', 'اسم الدواء', 'المستحضر', 'اسم المستحضر', 'الايتم', 'ايتم', 'آيتم', 'الآيتم']);
    const QTY_HEADERS   = new Set(['الكمية', 'كمية', 'الكميه', 'كميه']);

    const header  = (dataRows[0] ?? []).map(norm);
    const valCol  = header.findIndex(h => VALUE_HEADERS.has(h) || (!/سعر\s*الوحد|unit\s*price/i.test(h) && /إجمالي\s*القيمة|السعر\s*الكلي|المجموع\s*الكلي/.test(h)));
    const itemCol = header.findIndex(h => ITEM_HEADERS.has(h));
    const qtyCol  = header.findIndex(h => QTY_HEADERS.has(h));
    const rtCol   = header.findIndex(h => /نوع.*سجل|record.?type/i.test(h));
    // أعمدة مفتاح الطلبية — نفس مجموعات الأسماء البديلة المستعملة في countDistinctOrders
    // أعلاه (رقم الطلبية/المذخر لا يقابلهما عمود مُهيكَل في الشيت أصلاً غير هذه الأعمدة).
    const orderNoCol   = header.findIndex(h => ORDER_NO_ALIASES.some(a => a.toLowerCase() === h.toLowerCase()));
    const orderDateCol = header.findIndex(h => ORDER_DATE_ALIASES.some(a => a.toLowerCase() === h.toLowerCase()));
    const pharmacyCol  = header.findIndex(h => ORDER_PHARMACY_ALIASES.some(a => a.toLowerCase() === h.toLowerCase()));
    const warehouseCol = header.findIndex(h => ORDER_WAREHOUSE_ALIASES.some(a => a.toLowerCase() === h.toLowerCase()));

    const num = (v: any) => { const n = parseFloat(String(v ?? '').replace(/,/g, '')); return isNaN(n) ? 0 : n; };
    const fmtT = (n: number) => Math.round(n || 0).toLocaleString('en-US');
    const body = dataRows.slice(1);

    // ── Monetary totals (only when a value column is present) ──
    let salesVal = 0, returnsVal = 0;
    const itemNet = new Map<string, number>();
    const orderKeys = new Set<string>();
    let unkeyedOrders = 0;
    // تفصيل الطلبيات حسب المصدر (ميركاتو/مكتب) — يُستنتج من عمود «_sheetName» نفسه
    // عبر classifyRowSource (نفس الدالة المستعملة لتلوين الصفوف)، فيبقى العدّان
    // متزامنين مع أي تعديل يدوي على الشيت (حذف/تحرير صف) بلا حاجة لحالة منفصلة.
    const mercatoOrderKeys = new Set<string>();
    const officeOrderKeys  = new Set<string>();
    let mercatoUnkeyed = 0, officeUnkeyed = 0;
    for (const row of body) {
      const val   = valCol >= 0 ? num(row[valCol]) : 0;
      // Returns are marked either by a record-type column or (raw exports) by a negative value
      const isRet = rtCol >= 0 ? /↩|ارجاع|إرجاع|return/i.test(norm(row[rtCol])) : val < 0;
      if (isRet) returnsVal += Math.abs(val); else salesVal += Math.abs(val);
      if (itemCol >= 0 && qtyCol >= 0) {
        const name = norm(row[itemCol]);
        if (name) itemNet.set(name, (itemNet.get(name) || 0) + num(row[qtyCol])); // qty already signed for returns
      }
      // عدد الطلبيات: من صفوف المبيع فقط — الإرجاع ليس طلبية جديدة.
      if (!isRet && orderNoCol >= 0) {
        const orderNo = norm(row[orderNoCol]);
        const isMercatoRow = classifyRowSource(dataRows[0], row) === 'mercato';
        if (!orderNo) {
          unkeyedOrders++;
          if (isMercatoRow) mercatoUnkeyed++; else officeUnkeyed++;
        } else {
          const key = [
            orderNo,
            orderDateCol  >= 0 ? norm(row[orderDateCol]) : '',
            pharmacyCol   >= 0 ? normalizeAr(norm(row[pharmacyCol])) : '',
            warehouseCol  >= 0 ? normalizeAr(norm(row[warehouseCol])) : '',
          ].join('|');
          orderKeys.add(key);
          (isMercatoRow ? mercatoOrderKeys : officeOrderKeys).add(key);
        }
      }
    }

    // Preserve repName + per-item targets from the previous summary
    const repName = summaryRows.find(r => r[0] === 'المستخدم')?.[1] ?? '';
    const itemHdrIdx = summaryRows.findIndex(r => r[0] === 'الايتم');
    // Key targets by NORMALISED item name so raw-Excel spellings in the data sheet still
    // match the DB-named items the original summary used (slash/space/pack-suffix variants).
    const targetByItem = new Map<string, string>();
    if (itemHdrIdx >= 0) for (const r of summaryRows.slice(itemHdrIdx + 1)) {
      if (r[0]) targetByItem.set(normalizeItemName(String(r[0])), String(r[2] ?? '—'));
    }

    // Totals row cells — recompute when a value column exists, else keep the originals
    const orig = (label: string) => summaryRows.find(r => r[0] === label)?.[1] ?? '0';
    const salesCell   = valCol >= 0 ? fmtT(salesVal)             : orig('إجمالي قيمة المبيعات');
    const returnsCell = valCol >= 0 ? fmtT(returnsVal)           : orig('إجمالي قيمة المرتجعات');
    const netCell     = valCol >= 0 ? fmtT(salesVal - returnsVal): orig('الصافي');
    // بلا عمود رقم طلبية في الشيت المُعدَّل (حُذف عمود الملف الخام مثلاً) — أبقِ القيمة
    // القديمة من الملخص بدل احتسابها صفراً خطأً.
    const orderCountCell = orderNoCol >= 0 ? String(orderKeys.size + unkeyedOrders) : orig('عدد الطلبيات');
    // إظهار تفصيل ميركاتو/مكتب فقط إن كان موجوداً أصلاً بالملخص القديم (الشيت يحوي
    // طلبيات ميركاتو) أو ظهرت طلبيات ميركاتو الآن ضمن التعديل — يبقى القسم متزامناً
    // بلا اختفاء/ظهور مفاجئ لسبب لا علاقة له بوجود ميركاتو فعلياً.
    const hadMercatoBreakdown = summaryRows.some(r => r[0] === 'عدد الطلبيات - ميركاتو');
    const mercatoOrderCountCell = orderNoCol >= 0 ? String(mercatoOrderKeys.size + mercatoUnkeyed) : orig('عدد الطلبيات - ميركاتو');
    const officeOrderCountCell  = orderNoCol >= 0 ? String(officeOrderKeys.size + officeUnkeyed)   : orig('عدد الطلبيات - المكتب');
    const showMercatoBreakdown = hadMercatoBreakdown || (mercatoOrderKeys.size + mercatoUnkeyed) > 0;

    // Per-item NET table — rebuild when item+qty columns exist, else keep the originals
    const itemTable: string[][] = (itemCol >= 0 && qtyCol >= 0)
      ? [...itemNet.entries()]
          .sort((a, b) => a[0].localeCompare(b[0], 'ar'))
          .map(([name, q]) => {
            const tgtStr = targetByItem.get(normalizeItemName(name)) ?? '—';
            const tgt = num(tgtStr), netQ = Math.round(q);
            return [name, String(netQ), tgtStr, tgt > 0 ? `${Math.round((netQ / tgt) * 100)}%` : '—'];
          })
      : (itemHdrIdx >= 0 ? summaryRows.slice(itemHdrIdx + 1).map(r => [...r]) : []);

    return [
      ['ملخص بيانات المستخدم'],
      [''],
      ['المستخدم', String(repName)],
      ['إجمالي قيمة المبيعات',  salesCell],
      ['إجمالي قيمة المرتجعات', returnsCell],
      ['الصافي',                netCell],
      ['عدد الطلبيات',          orderCountCell],
      ...(showMercatoBreakdown ? [
        ['عدد الطلبيات - ميركاتو', mercatoOrderCountCell],
        ['عدد الطلبيات - المكتب',  officeOrderCountCell],
      ] : []),
      [''],
      ['تفصيل الايتمات (النت = المبيع − الإرجاع)'],
      ['الايتم', 'النت مبيع', 'التاركت', 'نسبة التحقيق'],
      ...itemTable,
    ];
  };

  // ── Sync summary sheet after any edit to a data sheet ────
  const recalcSummary = (sheetIdx: number, newRows: string[][], prev: PreviewSheet[]): PreviewSheet[] => {
    const updated = prev.map((s, i) => i === sheetIdx ? { ...s, rows: newRows } : s);

    // ── Case A: cross-rep export = [data sheet×N, «ملخص-Name»×N] ──
    // Editing a per-rep «ملخص-Name» sheet directly changes nothing else. Editing a
    // DATA sheet (named «ت-Name»/«ع-Name») re-sums its qty/value into that rep's own
    // «ملخص-Name» sheet (via the same recalcUserSummary used for single-rep exports).
    const editedName = prev[sheetIdx]?.name ?? '';
    const commPrefix = `${t.reports.exportCommPrefix}-`;
    const sciPrefix  = `${t.reports.exportSciPrefix}-`;
    const repName = editedName.startsWith(commPrefix) ? editedName.slice(commPrefix.length)
      : editedName.startsWith(sciPrefix) ? editedName.slice(sciPrefix.length)
      : null;
    if (repName !== null) {
      const ownSummaryIdx = prev.findIndex(s => s.name === sanitizeSheetName(`ملخص-${repName}`));
      if (ownSummaryIdx >= 0) {
        const recomputed = recalcUserSummary(prev[ownSummaryIdx].rows, newRows);
        return updated.map((s, i) => i === ownSummaryIdx ? { ...s, rows: recomputed } : s);
      }
      return updated;
    }

    // ── Case B: single-rep preview = [مبيعات المكتب, ارجاعات المكتب, مبيعات ميركاتو, مبيعات اللكوديشن, الكل, الملخص] ──
    // «الكل» (role 'whole') هو مصدر «الملخص». تعديل أحد الأجزاء (role 'part') يعيد بناء
    // «الكل» منها بالترتيب نفسه (مبيع ← ارجاع ← ميركاتو) مطابقاً الأعمدة بالاسم — فحذف
    // عمود/إعادة ترتيبه في «الكل» تبقى، أما تعديل خلية داخل «الكل» نفسه فيُستبدل عند
    // تعديل جزء لاحقاً (لا هوية للصف تربط الاتجاهين).
    const summaryIdx = prev.findIndex(s => s.rows[0]?.[0] === 'ملخص بيانات المستخدم');
    const wholeIdx   = prev.findIndex(s => s.role === 'whole');
    if (summaryIdx >= 0 && wholeIdx >= 0 && prev[sheetIdx]?.role === 'part') {
      const wholeHeader = prev[wholeIdx].rows[0] ?? [];
      const rebuilt: string[][] = [wholeHeader];
      for (const part of updated.filter(s => s.role === 'part')) {
        const partHeader = part.rows[0] ?? [];
        const colOf = wholeHeader.map(h => partHeader.indexOf(h));
        for (const row of part.rows.slice(1)) rebuilt.push(colOf.map(ci => ci >= 0 ? (row[ci] ?? '') : ''));
      }
      const recomputed = recalcUserSummary(prev[summaryIdx].rows, rebuilt);
      return updated.map((s, i) => i === wholeIdx ? { ...s, rows: rebuilt }
        : i === summaryIdx ? { ...s, rows: recomputed } : s);
    }
    // تعديل «الكل» مباشرة (أو الشيت الأول في معاينة قديمة بلا أدوار) → «الملخص» فقط.
    const mainIdx = wholeIdx >= 0 ? wholeIdx : 0;
    if (summaryIdx >= 0 && sheetIdx === mainIdx && sheetIdx !== summaryIdx) {
      const recomputed = recalcUserSummary(prev[summaryIdx].rows, newRows);
      return updated.map((s, i) => i === summaryIdx ? { ...s, rows: recomputed } : s);
    }

    return updated;
  };

  const setRows = (rows: string[][]) =>
    setSheets(prev => recalcSummary(activeIdx, rows, prev));

  // ── Cell edit ────────────────────────────────────────────
  const startEdit = (r: number, c: number) => {
    setEditCell({ r, c });
    setEditVal(sheet.rows[r]?.[c] ?? '');
    setTimeout(() => inputRef.current?.select(), 0);
  };
  const commitEdit = () => {
    if (!editCell) return;
    const newRows = sheet.rows.map((row, ri) =>
      ri === editCell.r ? row.map((v, ci) => ci === editCell.c ? editVal : v) : row
    );
    setRows(newRows);
    setEditCell(null);
  };

  // ── Delete row / col ─────────────────────────────────────
  const deleteRow = (ri: number) => setRows(sheet.rows.filter((_, i) => i !== ri));
  const deleteCol = (ci: number) => setRows(sheet.rows.map(row => row.filter((_, i) => i !== ci)));

  // ── Column drag-reorder ───────────────────────────────────
  const onDragStart = (ci: number) => setDragCol(ci);
  const onDragOver  = (e: React.DragEvent, ci: number) => { e.preventDefault(); setDragOverCol(ci); };
  const onDrop      = (ci: number) => {
    if (dragCol === null || dragCol === ci) { setDragCol(null); setDragOverCol(null); return; }
    const newRows = sheet.rows.map(row => {
      const r = [...row];
      const [removed] = r.splice(dragCol, 1);
      r.splice(ci, 0, removed);
      return r;
    });
    setRows(newRows);
    setDragCol(null);
    setDragOverCol(null);
  };

  // ── Export modified data ──────────────────────────────────
  // Grid rows are strings (needed for in-place text editing), but writing them
  // to xlsx as-is makes every cell text — Excel then can't sum a selection or
  // filter numerically. Convert numeric-looking cells back to real numbers,
  // rounded to 2 decimals, before building the worksheet.
  const numericCellPattern = /^-?\d+(\.\d+)?$/;
  const toCellValue = (v: string): string | number => {
    const trimmed = v.trim();
    if (!numericCellPattern.test(trimmed)) return v;
    if (trimmed.length > 1 && trimmed.replace('-', '').startsWith('0') && !trimmed.includes('.')) return v; // preserve codes like "0123"
    return Math.round(parseFloat(trimmed) * 100) / 100;
  };

  const exportModified = () => {
    const wb = XLSX.utils.book_new();
    sheets.forEach(s => {
      const aoa = s.rows.map((row, ri) => ri === 0 ? row : row.map(toCellValue));
      const ws = XLSX.utils.aoa_to_sheet(aoa);
      styleSheet(ws, aoa);
      XLSX.utils.book_append_sheet(wb, ws, sanitizeSheetName(s.name));
    });
    XLSX.writeFile(wb, fileName);
  };

  // Widest row, not just row 0 — summary-style sheets (e.g. «الملخص») start with a
  // short title row but have wider data rows below, so deriving the column count
  // from row 0 alone would hide every value column.
  const colCount = sheet.rows.reduce((m, r) => Math.max(m, r.length), 0);

  // Clear selection when switching sheets
  useEffect(() => { setSelStart(null); setSelEnd(null); }, [activeIdx]);

  const isInSel = (r: number, c: number) => {
    if (!selStart || !selEnd) return false;
    return r >= Math.min(selStart.r, selEnd.r) && r <= Math.max(selStart.r, selEnd.r)
        && c >= Math.min(selStart.c, selEnd.c) && c <= Math.max(selStart.c, selEnd.c);
  };

  // Column totals — sum numeric values in data rows
  // Skip: unit-price columns, and the synthetic grand-total footer row (identified by
  // its label text, not by an empty first cell — on raw per-rep sheets the first real
  // data column is often legitimately blank on many rows, which would otherwise drop
  // those rows from the sum entirely and produce a total lower than the real one).
  const GRAND_TOTAL_LABELS = ['مجموع عام', 'Grand Total'];
  const isGrandTotalRow = (row: string[]) => row.some(cell => GRAND_TOTAL_LABELS.includes(cell));
  const colTotals: (number | null)[] = Array.from({ length: colCount }, (_, ci) => {
    const header = (sheet.rows[0]?.[ci] ?? '');
    // \b word-boundary doesn't work on Arabic text in JS regex (Arabic letters aren't
    // \w), so match the Arabic phrase directly instead of relying on \b here
    if (/سعر\s*الوحد|unit\s*price|price\s*per/i.test(header)) return null;
    return sheet.rows.slice(1)
      .filter(row => !isGrandTotalRow(row))
      .reduce((acc, row) => {
        const v = parseFloat(row[ci] ?? '');
        return acc + (isNaN(v) ? 0 : v);
      }, 0);
  });

  // Selection stats
  const selNums: number[] = [];
  if (selStart && selEnd) {
    for (let r = Math.min(selStart.r, selEnd.r); r <= Math.max(selStart.r, selEnd.r); r++) {
      for (let c = Math.min(selStart.c, selEnd.c); c <= Math.max(selStart.c, selEnd.c); c++) {
        const v = parseFloat(sheet.rows[r]?.[c] ?? '');
        if (!isNaN(v)) selNums.push(v);
      }
    }
  }
  const selSum = selNums.reduce((a, b) => a + b, 0);
  const selNumericCount = selNums.length;
  const selCellCount = selStart && selEnd
    ? (Math.abs(selStart.r - selEnd.r) + 1) * (Math.abs(selStart.c - selEnd.c) + 1)
    : 0;

  return (
    <div className="modal-overlay" onClick={onClose} style={{ zIndex: 1100 }}>
      <div
        onClick={e => e.stopPropagation()}
        style={{
          background: '#fff', borderRadius: 16, width: '96vw', maxWidth: 1200,
          maxHeight: '92vh', display: 'flex', flexDirection: 'column',
          boxShadow: '0 25px 60px rgba(0,0,0,.25)', overflow: 'hidden',
        }}
      >
        {/* Header */}
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '14px 20px', borderBottom: '1px solid #e5e7eb', background: '#f8fafc' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
            <span style={{ fontSize: 22 }}>📊</span>
            <div>
              <div style={{ fontWeight: 700, fontSize: 15 }}>معاينة وتحرير بيانات التصدير</div>
              <div style={{ fontSize: 11, color: '#6b7280' }}>{fileName}</div>
            </div>
          </div>
          <div style={{ display: 'flex', gap: 8 }}>
            <button
              onClick={exportModified}
              style={{
                padding: '7px 18px', borderRadius: 8, border: 'none', cursor: 'pointer',
                background: 'linear-gradient(135deg,#10b981,#059669)', color: '#fff', fontWeight: 700, fontSize: 13,
                display: 'flex', alignItems: 'center', gap: 6,
              }}
            >
              📥 تصدير Excel
            </button>
            <button onClick={onClose} className="modal-close" style={{ position: 'static' }}>✕</button>
          </div>
        </div>

        {/* Sheet Tabs */}
        <div style={{ display: 'flex', gap: 4, padding: '8px 16px 0', background: '#f8fafc', borderBottom: '1px solid #e5e7eb', overflowX: 'auto', flexShrink: 0 }}>
          {sheets.map((s, i) => (
            <button key={i} onClick={() => setActiveIdx(i)} style={{
              padding: '5px 14px', borderRadius: '8px 8px 0 0', border: '1px solid',
              borderBottomColor: 'transparent', cursor: 'pointer', whiteSpace: 'nowrap', fontSize: 12, fontWeight: 600,
              background: i === activeIdx ? '#fff' : '#f1f5f9',
              borderColor: i === activeIdx ? '#e5e7eb' : 'transparent',
              color: i === activeIdx ? '#1e293b' : '#64748b',
              marginBottom: -1,
            }}>
              {s.name}
            </button>
          ))}
        </div>

        {/* Hints */}
        <div style={{ padding: '6px 16px', background: '#fffbeb', borderBottom: '1px solid #fde68a', fontSize: 11, color: '#92400e', display: 'flex', gap: 16, flexWrap: 'wrap' }}>
          <span>✏️ انقر على خلية للتعديل</span>
          <span>↔️ اسحب رأس العمود لإعادة الترتيب</span>
          <span>✕ حذف الصف / العمود</span>
          <span>🖱️ اسحب بالماوس لتحديد خلايا ومعرفة مجموعها</span>
        </div>

        {/* Grid */}
        <div
          ref={gridRef}
          style={{ flex: 1, overflow: 'auto', padding: '0' }}
          onMouseUp={() => setIsSelecting(false)}
          onMouseLeave={() => setIsSelecting(false)}
          onMouseMove={handleGridMouseMove}
        >
          <table style={{ borderCollapse: 'collapse', minWidth: '100%', fontSize: 12 }}>
            <thead>
              <tr style={{ background: '#f1f5f9', position: 'sticky', top: 0, zIndex: 10 }}>
                {/* Row-delete gutter */}
                <th style={{ width: 28, minWidth: 28, borderRight: '1px solid #e5e7eb', background: '#f8fafc' }} />
                {/* Col number header */}
                {Array.from({ length: colCount }, (_, ci) => (
                  <th
                    key={ci}
                    draggable
                    onDragStart={() => onDragStart(ci)}
                    onDragOver={e => onDragOver(e, ci)}
                    onDrop={() => onDrop(ci)}
                    onDragEnd={() => { setDragCol(null); setDragOverCol(null); }}
                    style={{
                      padding: '4px 6px', border: '1px solid #e5e7eb', textAlign: 'center',
                      cursor: 'grab', userSelect: 'none', whiteSpace: 'nowrap',
                      background: dragOverCol === ci ? '#dbeafe' : ci === dragCol ? '#fef3c7' : '#f1f5f9',
                      position: 'relative', minWidth: 80,
                    }}
                  >
                    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 4 }}>
                      <span style={{ color: '#94a3b8', fontSize: 10 }}>⠿</span>
                      <span>{String.fromCharCode(65 + ci)}</span>
                      <button
                        onClick={() => deleteCol(ci)}
                        title="حذف العمود"
                        style={{ padding: '0 3px', background: '#fee2e2', color: '#dc2626', border: 'none', borderRadius: 4, cursor: 'pointer', fontSize: 10, lineHeight: '14px', marginRight: 2 }}
                      >✕</button>
                    </div>
                  </th>
                ))}
              </tr>
              {/* Actual header row (row 0) */}
              <tr style={{ background: '#e0f2fe', position: 'sticky', top: 28, zIndex: 9 }}>
                <td style={{ width: 28, minWidth: 28, borderRight: '1px solid #e5e7eb', textAlign: 'center', background: '#f8fafc' }}>
                  <button onClick={() => deleteRow(0)} title="حذف السطر" style={{ background: 'none', border: 'none', color: '#fca5a5', cursor: 'pointer', fontSize: 12, lineHeight: 1 }}>✕</button>
                </td>
                {Array.from({ length: colCount }, (_, ci) => {
                  const cell = sheet.rows[0]?.[ci] ?? '';
                  return (
                  <td
                    key={ci}
                    onDoubleClick={() => startEdit(0, ci)}
                    onMouseDown={() => { setSelStart({ r: 0, c: ci }); setSelEnd({ r: 0, c: ci }); setIsSelecting(true); setEditCell(null); }}
                    onMouseEnter={() => { if (isSelecting) setSelEnd({ r: 0, c: ci }); }}
                    style={{ padding: '4px 8px', border: `1px solid ${isInSel(0, ci) ? '#93c5fd' : '#bae6fd'}`, fontWeight: 700, color: '#0c4a6e', cursor: 'cell', whiteSpace: 'nowrap', background: isInSel(0, ci) ? '#bfdbfe' : '#e0f2fe', userSelect: 'none' }}
                  >
                    {editCell?.r === 0 && editCell.c === ci ? (
                      <input
                        ref={inputRef}
                        value={editVal}
                        onChange={e => setEditVal(e.target.value)}
                        onBlur={commitEdit}
                        onKeyDown={e => { if (e.key === 'Enter') commitEdit(); if (e.key === 'Escape') setEditCell(null); }}
                        style={{ border: '1.5px solid #3b82f6', borderRadius: 4, padding: '1px 4px', width: '100%', minWidth: 60, fontSize: 12 }}
                        autoFocus
                      />
                    ) : String(cell ?? '')}
                  </td>
                  );
                })}
              </tr>
            </thead>
            <tbody>
              {sheet.rows.slice(1).map((row, ri) => {
                const actualRi = ri + 1;
                const sourceKind = classifyRowSource(sheet.rows[0], row);
                const rowBg = sourceKind ? ROW_FILL_CSS[sourceKind] : (actualRi % 2 === 0 ? '#f8fafc' : '#fff');
                return (
                  <tr key={actualRi} style={{ background: rowBg }}>
                    <td style={{ width: 28, minWidth: 28, textAlign: 'center', borderRight: '1px solid #e5e7eb', color: '#9ca3af', fontSize: 10 }}>
                      <button onClick={() => deleteRow(actualRi)} title="حذف السطر" style={{ background: 'none', border: 'none', color: '#fca5a5', cursor: 'pointer', fontSize: 12, lineHeight: 1 }}>✕</button>
                    </td>
                    {Array.from({ length: colCount }, (_, ci) => (
                      <td
                        key={ci}
                        onDoubleClick={() => startEdit(actualRi, ci)}
                        onMouseDown={() => { setSelStart({ r: actualRi, c: ci }); setSelEnd({ r: actualRi, c: ci }); setIsSelecting(true); setEditCell(null); }}
                        onMouseEnter={() => { if (isSelecting) setSelEnd({ r: actualRi, c: ci }); }}
                        style={{ padding: '3px 8px', border: `1px solid ${isInSel(actualRi, ci) ? '#93c5fd' : '#e5e7eb'}`, cursor: 'cell', whiteSpace: 'nowrap', userSelect: 'none',
                          background: editCell?.r === actualRi && editCell.c === ci ? '#eff6ff' : isInSel(actualRi, ci) ? '#dbeafe' : undefined }}
                      >
                        {editCell?.r === actualRi && editCell.c === ci ? (
                          <input
                            ref={inputRef}
                            value={editVal}
                            onChange={e => setEditVal(e.target.value)}
                            onBlur={commitEdit}
                            onKeyDown={e => { if (e.key === 'Enter') commitEdit(); if (e.key === 'Escape') setEditCell(null); }}
                            style={{ border: '1.5px solid #3b82f6', borderRadius: 4, padding: '1px 4px', width: '100%', minWidth: 60, fontSize: 12 }}
                            autoFocus
                          />
                        ) : String(row[ci] ?? '')}
                      </td>
                    ))}
                  </tr>
                );
              })}
            </tbody>
            {/* Column-Σ footer — skipped on summary sheets («الملخص»), whose columns mix
                heterogeneous values (area count, row counts, monetary values, item net
                quantities) so a per-column sum would be meaningless. */}
            {!sheet.noTotals && (
            <tfoot>
              <tr style={{ background: '#f0fdf4', fontWeight: 700 }}>
                <td style={{ width: 28, minWidth: 28, borderRight: '1px solid #e5e7eb', background: '#dcfce7', textAlign: 'center', fontSize: 11, color: '#16a34a', padding: '4px 0' }}>Σ</td>
                {colTotals.map((total, ci) => (
                  <td key={ci} style={{ padding: '4px 8px', border: '1px solid #bbf7d0', textAlign: 'right', color: total !== 0 ? '#15803d' : '#d1d5db', whiteSpace: 'nowrap', fontSize: 12, direction: 'ltr' }}>
                    {total === null ? '' : total !== 0 ? total.toLocaleString('en', { minimumFractionDigits: 0, maximumFractionDigits: 2 }) : '−'}
                  </td>
                ))}
              </tr>
            </tfoot>
            )}
          </table>
        </div>

        {/* Footer */}
        <div style={{ padding: '10px 20px', borderTop: '1px solid #e5e7eb', background: '#f8fafc', display: 'flex', justifyContent: 'space-between', alignItems: 'center', fontSize: 12, color: '#6b7280', gap: 8, flexWrap: 'wrap' }}>
          <span>📋 {sheet.rows.length > 0 ? sheet.rows.length - 1 : 0} صف · {colCount} عمود</span>
          {selNumericCount > 0 && (
            <span style={{ color: '#1d4ed8', fontWeight: 600, background: '#dbeafe', padding: '3px 10px', borderRadius: 6 }}>
              خلايا: {selCellCount} &nbsp;·&nbsp; أرقام: {selNumericCount} &nbsp;·&nbsp; المجموع: {selSum.toLocaleString('en', { minimumFractionDigits: 0, maximumFractionDigits: 2 })}
            </span>
          )}
          <button
            onClick={exportModified}
            style={{
              padding: '7px 22px', borderRadius: 8, border: 'none', cursor: 'pointer',
              background: 'linear-gradient(135deg,#10b981,#059669)', color: '#fff', fontWeight: 700, fontSize: 13,
            }}
          >
            📥 تصدير هذا الملف
          </button>
        </div>
      </div>
    </div>
  );
}

/** Quantity cell — hidden by default, click to reveal, click again to hide.
 *  forceReveal overrides local state when provided (used by global toggle). */
function HiddenQty({ value, fmt, style, signed, forceReveal }: { value: number; fmt: (n: number) => string; style?: React.CSSProperties; signed?: boolean; forceReveal?: boolean }) {
  const [revealed, setRevealed] = useState(false);
  // global forceReveal OR individual click — either one shows the value
  const show = !!forceReveal || revealed;
  const formatted = signed
    ? (value >= 0 ? `+${fmt(Math.abs(value))}` : `-${fmt(Math.abs(value))}`)
    : fmt(value);
  return (
    <span
      onClick={() => setRevealed(r => !r)}
      title={show ? 'انقر للإخفاء' : 'انقر لعرض الكمية'}
      style={{ cursor: 'pointer', userSelect: 'none', ...style }}
    >
      {show ? formatted : (
        <span style={{
          display: 'inline-flex', alignItems: 'center', gap: 3,
          background: '#f1f5f9', borderRadius: 6,
          padding: '1px 8px', fontSize: 12,
          color: '#94a3b8', letterSpacing: 2,
        }}>
          •••
        </span>
      )}
    </span>
  );
}

interface Rep extends GroupableRep { phone?: string | null; side?: string | null; officeSource?: string | null }
// آخر نتائج «التحليل الشامل» لكل استعلام — تُعرض فوراً عند العودة للتبويب/الصفحة ثم تُحدَّث
// بصمت في الخلفية (بدل شاشة تحميل فارغة كل مرة). على مستوى الوحدة كي تبقى بعد إعادة التركيب.
const OVERALL_CACHE = new Map<string, { sales: any; returns: any; rawBlocked: boolean; from: string; to: string }>();
// تقارير المندوبين (علمي/تجاري) لكل استعلام — تُملأ عند الطلب وبالتحميل المسبق في
// الخلفية (راجع «التحميل المسبق» داخل المكوّن). at = وقت الجلب: الأحدث من
// REPORT_FRESH_MS يُعرض بلا طلب جديد، والأقدم يُعرض فوراً ثم يُحدَّث بصمت.
// stale = السيرفر أرسل رداً محفوظاً من قبل آخر تغيّر بالبيانات ويحسب الجديد الآن
// (heavyGetCache) — يُعرض فوراً ثم يُستبدل بطلب fresh ينتظر ذلك الحساب.
type ReportPair = { sales: any; returns: any; at: number; stale?: boolean };
const SCI_REPORT_CACHE = new Map<string, ReportPair>();
const COMM_REPORT_CACHE = new Map<string, ReportPair>();
const REPORT_FRESH_MS = 2 * 60 * 1000;
const REPORT_CACHE_MAX = 150;
// الطلبات الجارية حسب المفتاح: نقرة على مندوب يُجلب مسبقاً الآن تنتظر نفس الطلب بدل تكراره.
const REPORT_INFLIGHT = new Map<string, Promise<ReportPair>>();
let sciReportSeq = 0;
let commReportSeq = 0;
// إعداد يغيّر أرقام تقارير المندوبين (استبعاد المذاخر، مفتاح الحجب) حُفظ في صفحة أخرى ←
// تصير تقاريرهم المخزّنة قديمة فوراً: تُعرض مع «يُحدَّث…» ويُطلب الجديد حتماً. على مستوى الوحدة كي يعمل حتى والصفحة غير مركّبة. الجيل
// يمنع طلباً بدأ قبل التغيير من إعادة تخزين أرقام قديمة.
let repCacheGen = 0;
if (typeof window !== 'undefined') {
  window.addEventListener('report-data-changed', () => {
    repCacheGen++;
    SCI_REPORT_CACHE.forEach(e => { e.at = 0; });
    COMM_REPORT_CACHE.forEach(e => { e.at = 0; });
    REPORT_INFLIGHT.clear();
  });
}
function fetchReportPair(
  cache: Map<string, ReportPair>, key: string, base: string,
  headers: Record<string, string>, parse: (d: any) => any, errMsg: string, fresh = false,
): Promise<ReportPair> {
  const flightKey = fresh ? `${key}|fresh` : key;
  const running = REPORT_INFLIGHT.get(flightKey);
  if (running) return running;
  const gen = repCacheGen;
  const h = fresh ? { ...headers, 'X-Heavy-Fresh': '1' } : headers;
  const p = (async () => {
    const [salesRes, returnsRes] = await Promise.all([
      fetch(`${base}&recordType=sale`, { headers: h }),
      fetch(`${base}&recordType=return`, { headers: h }),
    ]);
    const stale = salesRes.headers.get('X-Heavy-Cache') === 'stale' || returnsRes.headers.get('X-Heavy-Cache') === 'stale';
    const [salesJson, returnsJson] = await Promise.all([salesRes.json(), returnsRes.json()]);
    if (!salesRes.ok) throw new Error(salesJson.message || errMsg);
    // عطل مؤقت بطلب الإرجاعات: لا يُعرض صافٍ بلا إرجاعاته ولا يُحفظ.
    if (returnsRes.status >= 500) throw new Error(returnsJson.message || errMsg);
    const pair: ReportPair = {
      sales: parse(salesJson.data ?? salesJson),
      returns: returnsRes.ok ? parse(returnsJson.data ?? returnsJson) : null,
      // القديم يُخزَّن بعمر صفر: الفتح التالي يعرضه فوراً ثم يحدّثه بصمت.
      at: stale ? 0 : Date.now(),
      stale,
    };
    if (gen !== repCacheGen) pair.at = 0;
    else {
      cache.delete(key); cache.set(key, pair);
      if (cache.size > REPORT_CACHE_MAX) cache.delete(cache.keys().next().value!);
    }
    return pair;
  })().finally(() => { if (REPORT_INFLIGHT.get(flightKey) === p) REPORT_INFLIGHT.delete(flightKey); });
  REPORT_INFLIGHT.set(flightKey, p);
  return p;
}
const wait = (ms: number) => new Promise(r => setTimeout(r, ms));
const REP_KIND_TOGGLE_ROLES = new Set(['office_manager', 'office_hr', 'office_employee', 'company_manager', 'product_manager']);

interface WarehouseBreakdown { name: string; orderCount: number; value: number; }
// ملخص صافي المبيع + طلبيات المكتب/المذخر + أسماء المذاخر لمندوب علمي واحد —
// صف واحد من القائمة الثانوية «كل المندوبين العلميين».
interface RepItemNet { itemId: number; itemName: string; qty: number; value: number; }
interface RepItemTargetRow { itemId: number; itemName: string; target: number; }
interface RepWarehouseSummary { id: number; name: string; netValue: number; officeOrderCount: number; officeValue: number; warehouseOrderCount: number; warehouseValue?: number; warehouses: WarehouseBreakdown[]; byClass?: Record<string, number>; items?: RepItemNet[]; targets?: RepItemTargetRow[]; }
interface BreakdownRow { name: string; repName?: string; totalQty: number; totalValue: number; isZero?: boolean; companyName?: string; }
interface CommReport {
  repName: string;
  totalQty: number;
  totalValue: number;
  orderCount: number;
  byArea: BreakdownRow[];
  byItem: BreakdownRow[];
}
interface SciReport {
  repName: string;
  totalQty: number;
  totalValue: number;
  orderCount: number;
  assignedAreas: Rep[];
  assignedItems: Rep[];
  assignedCommercialReps: Rep[];
  byArea: BreakdownRow[];
  byItem: BreakdownRow[];
  byRep: BreakdownRow[];
  // توزيع مبيع الملف حسب مصدره (مكتب/ميركاتو) — موجود فقط حين يحوي التحليل
  // الحالي صفوفاً فعلية (سواء من نوع واحد أو من الاثنين معاً).
  // حسب «معلومات الزبون» في ملف المكتب — other = بلا تصنيف (ميركاتو/الكوديشن).
  byCustomerClass?: Record<'scientific' | 'commercial' | 'pharmacy' | 'other', {
    totalQty: number; totalValue: number;
    byArea: BreakdownRow[]; byItem: BreakdownRow[]; byRep: BreakdownRow[];
  }> | null;
  bySource: { office: { totalQty: number; totalValue: number; orderCount: number }; mercato: { totalQty: number; totalValue: number; orderCount: number }; condition?: { totalQty: number; totalValue: number; orderCount: number }; mercatoOnly?: { totalQty: number; totalValue: number; orderCount: number }; hasOffice: boolean; hasMercato: boolean; hasCondition?: boolean } | null;
  // فئات ايتمات المسوّق (رئيسي/ثانوي) — server/lib/itemTiers.js. modes: وضع الثانوية لكل
  // عضو بفئات (count | separate | hide). null = لا فئات لهذا التقرير.
  byItemTier?: { modes: string[]; main: TierCell; secondary: TierCell } | null;
  // تقرير المحافظات: أسطر مكررة بين ميركاتو واللكوديشن فلم تُحسب مرتين.
  repSaleDuplicates?: number;
  // بداية احتساب المندوب + أسماء أصحاب الحساب السابقين (server/lib/repPeriods.js)
  period?: (RepPeriod & { formerNames?: string[] }) | null;
}
type TierCell = { totalQty: number; totalValue: number; orderCount: number };

const parseCommReport = (d: any): CommReport => ({
  repName:    d.representative?.name ?? '—',
  totalQty:   d.summary?.totalQuantity ?? 0,
  totalValue: d.summary?.totalValue    ?? 0,
  orderCount: d.summary?.orderCount    ?? 0,
  byArea: (d.byArea ?? []).map((r: any) => ({ name: r.areaName ?? r.name, repName: r.repName ?? undefined, totalQty: r.totalQuantity ?? 0, totalValue: r.totalValue ?? 0 })),
  byItem: (d.byItem ?? []).map((r: any) => ({ name: r.itemName ?? r.name, totalQty: r.totalQuantity ?? 0, totalValue: r.totalValue ?? 0 })),
});

function parseSciReport(d: any): SciReport {
  const salesItems = (d.byItem ?? []).map((r: any) => ({ name: r.itemName ?? r.name, totalQty: r.totalQuantity ?? 0, totalValue: r.totalValue ?? 0 }));
  const assignedItemsList: Rep[] = d.assignedItems ?? [];
  const salesItemNames = new Set(salesItems.map((r: BreakdownRow) => r.name));
  const zeroItems: BreakdownRow[] = assignedItemsList
    .filter(i => !salesItemNames.has(i.name))
    .map(i => ({ name: i.name, totalQty: 0, totalValue: 0, isZero: true }));

  const rawSalesAreas = (d.byArea ?? []).map((r: any) => ({ name: r.areaName ?? r.name, repName: r.repName ?? undefined, totalQty: r.totalQuantity ?? 0, totalValue: r.totalValue ?? 0 }));
  // Consolidate sales rows that are the same place spelled differently
  // (الشعب/شعب…) into one row, summing quantities/values.
  const salesAreaByNorm = new Map<string, BreakdownRow>();
  for (const r of rawSalesAreas) {
    const k = normalizeAr(r.name);
    const ex = salesAreaByNorm.get(k);
    if (ex) { ex.totalQty += r.totalQty; ex.totalValue += r.totalValue; if (!ex.repName) ex.repName = r.repName; }
    else salesAreaByNorm.set(k, { ...r });
  }
  const salesAreas: BreakdownRow[] = [...salesAreaByNorm.values()];
  const assignedAreasList: Rep[] = d.assignedAreas ?? [];
  // Match assigned areas to sales by NORMALISED name so spelling variants
  // (الشعب/شعب, الحسينية/حسينيه…) aren't falsely flagged "لا مبيعات".
  const salesAreaNorms = new Set([...salesAreaByNorm.keys()]);
  const zeroAreas: BreakdownRow[] = assignedAreasList
    .filter(a => !salesAreaNorms.has(normalizeAr(a.name)))
    .map(a => ({ name: a.name, totalQty: 0, totalValue: 0, isZero: true }));

  return {
    repName:    d.scientificRep?.name ?? '—',
    totalQty:   d.summary?.totalQuantity ?? 0,
    totalValue: d.summary?.totalValue    ?? 0,
    orderCount: d.summary?.orderCount    ?? 0,
    assignedAreas:          assignedAreasList,
    assignedItems:          assignedItemsList,
    assignedCommercialReps: d.assignedCommercialReps ?? [],
    byArea: [...salesAreas, ...zeroAreas],
    byItem: [...salesItems, ...zeroItems],
    byRep:  (d.byRep  ?? []).map((r: any) => ({ name: r.repName  ?? r.name, totalQty: r.totalQuantity ?? 0, totalValue: r.totalValue ?? 0 })),
    bySource: d.bySource ? {
      office:  { totalQty: d.bySource.office?.totalQuantity  ?? 0, totalValue: d.bySource.office?.totalValue  ?? 0, orderCount: d.bySource.office?.orderCount  ?? 0 },
      mercato: { totalQty: d.bySource.mercato?.totalQuantity ?? 0, totalValue: d.bySource.mercato?.totalValue ?? 0, orderCount: d.bySource.mercato?.orderCount ?? 0 },
      hasOffice:  !!d.bySource.hasOffice,
      hasMercato: !!d.bySource.hasMercato,
      // ملف الكوديشن (Liquidation) — جزء من Mercato أعلاه، سطر فرعي تجريبي.
      condition: { totalQty: d.bySource.condition?.totalQuantity ?? 0, totalValue: d.bySource.condition?.totalValue ?? 0, orderCount: d.bySource.condition?.orderCount ?? 0 },
      mercatoOnly: { totalQty: d.bySource.mercatoOnly?.totalQuantity ?? 0, totalValue: d.bySource.mercatoOnly?.totalValue ?? 0, orderCount: d.bySource.mercatoOnly?.orderCount ?? 0 },
      hasCondition: !!d.bySource.hasCondition,
    } : null,
    byItemTier: d.byItemTier ? {
      modes: d.byItemTier.modes ?? [],
      main:      { totalQty: d.byItemTier.main?.totalQuantity ?? 0,      totalValue: d.byItemTier.main?.totalValue ?? 0,      orderCount: d.byItemTier.main?.orderCount ?? 0 },
      secondary: { totalQty: d.byItemTier.secondary?.totalQuantity ?? 0, totalValue: d.byItemTier.secondary?.totalValue ?? 0, orderCount: d.byItemTier.secondary?.orderCount ?? 0 },
    } : null,
    byCustomerClass: d.byCustomerClass ? Object.fromEntries(
      (['scientific', 'commercial', 'pharmacy', 'other'] as const).map(k => [k, parseClassCell(d.byCustomerClass[k])]),
    ) as SciReport['byCustomerClass'] : null,
    repSaleDuplicates: d.repSaleDuplicates ?? 0,
    period: d.scientificRep?.period ?? null,
  };
}

type ClassCell = NonNullable<SciReport['byCustomerClass']>['scientific'];
function parseClassCell(c: any): ClassCell {
  const rows = (list: any[]): BreakdownRow[] => (list ?? []).map(r => ({ name: r.name, totalQty: r.totalQuantity ?? 0, totalValue: r.totalValue ?? 0 }));
  return { totalQty: c?.totalQuantity ?? 0, totalValue: c?.totalValue ?? 0, byArea: rows(c?.byArea), byItem: rows(c?.byItem), byRep: rows(c?.byRep) };
}
// مذاخر المسوقين لايتمات مجموعة الشركة (زر «فارمسي: مكتب + مذاخر») — صافٍ جاهز من الخادم.
const MKT_WH_CACHE = new Map<string, { data: ClassCell | null; at: number }>();

type Mode = 'commercial' | 'scientific' | 'overall' | 'provinces';
type ReportView = 'sales' | 'returns' | 'net';
interface AreaItemRow { areaName: string; itemName: string; totalQty: number; totalValue: number; }
interface ProvinceCompanyRow { provinceName: string; companyName: string; totalQty: number; totalValue: number; }
interface ProvinceItemRow { provinceName: string; itemName: string; totalQty: number; }
// مذاخر بغداد: صف واحد لكل (مندوب تجاري × مذخر × ايتم) — دقة أعلى من اللازم لجدول
// (مندوب×مذخر) الرئيسي عمداً، كي يُبنى منها أيضاً تفصيل الايتمات داخل كل مذخر
// بلا طلب خادم إضافي. راجع byBaghdadWarehouse في server/modules/reports/reports.routes.js.
interface BaghdadWarehouseRow { repName: string; warehouseName: string; itemName: string; companyName: string; totalQty: number; totalValue: number; }
/** عمود جدول محافظة × شركة لمبيع الايتمات غير المُسنَدة لأي مدير شركة (شريحة «الكل» فقط). */
const OTHER_ITEMS_COL = 'باقي الايتمات';
interface OverallReport { totalQuantity: number; totalValue: number; byItem: BreakdownRow[]; byArea: BreakdownRow[]; byAreaItem: AreaItemRow[]; byCompany: BreakdownRow[]; byProvince: BreakdownRow[]; byProvinceCompany: ProvinceCompanyRow[]; byProvinceItem: ProvinceItemRow[]; byProvinceOther?: BreakdownRow[]; byBaghdadWarehouse: BaghdadWarehouseRow[]; minDate?: string | null; maxDate?: string | null; recordCount?: number; undatedExcluded?: number; }

// مطابقة اسم متسامحة مع حالة الأحرف والتشكيل العربي — الشركة/المنطقة/الايتم قد
// تصل بحالة أحرف مختلفة بين استعلام المبيعات واستعلام الإرجاع المنفصلين
// (كلٌ منهما يُوحِّد الأسماء داخلياً فقط، فـ"HUMANIS" و"humanis" يمكن أن تصلا
// بصيغتين مختلفتين رغم كونهما نفس الشركة) — بدون هذا التطبيع تظهر كصفّين.
const normReportName = (s: string) => s.trim()
  .replace(/[أإآٱ]/g, 'ا').replace(/ة/g, 'ه').replace(/ـ/g, '')
  .replace(/[ً-ٟ]/g, '').replace(/\s+/g, ' ').toLowerCase();

// aiSalesTarget: نسخة التقارير داخل «تحليل المبيعات» فقط تستقبل أوامر المساعد
// «open-sales» — نسخة صفحة reports المستقلة قد تبقى حيّة (keep-alive) فلا تتنافسان.
interface Props { activeFileIds: number[]; onNavigate?: (page: PageId) => void; aiSalesTarget?: boolean; }

// طلب «افتح مبيعات ...» كما فهمه المساعد (الذكاء الاصطناعي) — الأسماء كما نُطقت، تُطابَق هنا.
interface AiSalesReq {
  company?: string | null; companyLatin?: string | null; repName?: string | null;
  warehouseName?: string | null; itemName?: string | null; areaName?: string | null; view?: string | null;
  period?: string | null; reportView?: string | null;
}
type AiSalesStep = 'route' | 'month' | 'load' | 'tags' | 'done';

// مطابقة اسم منطوق مع قائمة أسماء: تام ← بلا لاحقة «/ ...» ← احتواء ← كل الكلمات.
// ترجع كل المرشحين بالمستوى الأول الذي وجد تطابقاً كي ننبّه عند الالتباس.
const aiMatchNames = (query: string | null | undefined, names: string[]): string[] => {
  const q = normReportName(String(query ?? '').split('/')[0]);
  if (!q) return [];
  const core = (n: string) => normReportName(n.split('/')[0]);
  const uniq = [...new Set(names.filter(Boolean))];
  const levels: ((n: string) => boolean)[] = [
    n => normReportName(n) === q,
    n => core(n) === q,
    n => { const c = core(n); return c.length >= 3 && (c.includes(q) || q.includes(c)); },
    n => { const toks = q.split(' ').filter(t => t.length > 1); return toks.length > 0 && toks.every(t => core(n).includes(t)); },
  ];
  for (const test of levels) { const hit = uniq.filter(test); if (hit.length) return hit; }
  return [];
};

// تبويب «تجاري» مخفي مؤقتاً — غيّرها إلى true لإظهاره من جديد.
const SHOW_COMMERCIAL_MODE = false;

/** شريحة «others» في «الشركة الرئيسية» — قيمة حارسة لا تطابق أي معرّف مستخدم. */
const OTHERS_TEAM_ID = -1;

export default function ReportsPage({ activeFileIds: activeFileIdsProp, onNavigate, aiSalesTarget }: Props) {
  // مرتّبة: ترتيب التفعيل يختلف بين الجلسات، وكان يغيّر عنوان الطلب فيضيع المحفوظ عند المتصفح والسيرفر.
  const activeFilesKey = [...activeFileIdsProp].sort((a, b) => a - b).join(',');
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const activeFileIds = useMemo(() => [...activeFileIdsProp].sort((a, b) => a - b), [activeFilesKey]);
  const { token, user, getDefaultReportView, hasFeature } = useAuth();
  const { t } = useLanguage();
  const authH = () => ({ Authorization: `Bearer ${token}` });
  // سهم صندوق Office/Mercato/Liquidation ← سطور ذلك المصدر كما في الملف (SourceLinesModal)
  const [srcLines, setSrcLines] = useState<{ url: string; title: string } | null>(null);
  const [mode, setMode]           = useState<Mode>(() => {
    const saved = sessionStorage.getItem('rpt_mode') as Mode | null;
    return (saved && (SHOW_COMMERCIAL_MODE || saved !== 'commercial')) ? saved : 'scientific';
  });
  const isMobile = typeof window !== 'undefined' && window.innerWidth < 768;
  // تركيز فوري على جذر الصفحة عند الفتح — بعض المتصفحات/النوافذ لا تمنح أي
  // عنصر تركيزاً افتراضياً عند التحميل، فتُسقَط أحداث keydown (اختصارات
  // الأسهم/Enter أدناه) حتى أول نقرة يدوية على الشاشة. tabIndex={-1} يسمح
  // بالتركيز برمجياً دون إدخاله في ترتيب Tab العادي للصفحة.
  const pageRootRef = useRef<HTMLDivElement>(null);
  useEffect(() => { pageRootRef.current?.focus({ preventScroll: true }); }, []);

  // Commercial
  const [commReps, setCommReps]   = useState<Rep[]>([]);
  const [commRepId, setCommRepId] = useState(() => sessionStorage.getItem('rpt_commRepId') || '');
  const [commReport, setCommReport]                   = useState<CommReport | null>(null);
  const [commReturnsReport, setCommReturnsReport]     = useState<CommReport | null>(null);

  // Scientific
  const [sciRepsAll, setSciReps]  = useState<Rep[]>([]);
  // زر «علميين / مسوقين (فارمسي لاين)» — لإدارة المكتب ومدراء الشركات/المنتج وقائد فريق الفارمسي.
  // البقية بلا زر ولا تصفية (المندوب يرى نفسه، والتيم ليدر العلمي فريقه).
  const myRepKind = sciRepsAll.find(r => r.id === user?.linkedRepId)?.repKind;
  // «مدير المسوقين» = company_manager مسوّق (repKind من /me) — ليس مدير شركة
  const isMarketersManager = user?.role === 'company_manager' && user?.repKind === 'pharmacy';
  const canToggleRepKind = REP_KIND_TOGGLE_ROLES.has(user?.role ?? '') || (user?.role === 'team_leader' && myRepKind === 'pharmacy');
  const [repKindViewRaw, setRepKindView] = useState<'scientific' | 'pharmacy'>(() => sessionStorage.getItem('rpt_repKind') === 'pharmacy' ? 'pharmacy' : 'scientific');
  // مدير المسوقين على مسوقيه دائماً بلا زر؛ لا يرى العلميين في تبويبي المندوبين (طلب 2026-11-04).
  const repKindView = isMarketersManager ? 'pharmacy' : repKindViewRaw;
  // قائد فريق الفارمسي يبدأ على مسوقيه ما لم يختر غير ذلك.
  const startsOnMarketers = myRepKind === 'pharmacy' && user?.role === 'team_leader';
  useEffect(() => {
    if (startsOnMarketers && !sessionStorage.getItem('rpt_repKind')) setRepKindView('pharmacy');
  }, [startsOnMarketers]);
  // ما أُسند لمدير المسوقين: تبويب المحافظات لا يظهر إلا بمحافظات مسنَدة، وتبويب بغداد يختفي عمّن
  // أُسندت له محافظات بلا بغداد. null = لم يُجلب بعد (أو ليس مدير مسوقين).
  const [marketersScope, setMarketersScope] = useState<{ baghdad: boolean; provinces: string[] } | null>(null);
  useEffect(() => {
    if (!isMarketersManager || !token) return;
    let dead = false;
    fetch('/api/scientific-reps/my-marketers-scope', { headers: { Authorization: `Bearer ${token}` } })
      .then(r => (r.ok ? r.json() : null))
      .then(j => { if (!dead) setMarketersScope(j?.data ?? { baghdad: true, provinces: [] }); })
      .catch(() => { if (!dead) setMarketersScope({ baghdad: true, provinces: [] }); });
    return () => { dead = true; };
  }, [isMarketersManager, token]);
  const provincesTabAllowed = !isMarketersManager || !!marketersScope?.provinces.length;
  const baghdadTabAllowed = !isMarketersManager || !marketersScope || marketersScope.baghdad || !marketersScope.provinces.length;
  // المسوقون لا شركة رئيسية لهم (متعددو الشركات) — يُجمَّعون بالكرخ/الرصافة (rep.side من
  // مناطقهم) في مكان الشركة: القائمة المنسدلة وسطر الأزرار السريعة وتصدير «حسب الشركة».
  const filterByKind = useCallback((list: Rep[], kind: 'scientific' | 'pharmacy') => {
    const out = list.filter(r => !(r as any).isProvinceMember && (!canToggleRepKind || (r.repKind === 'pharmacy') === (kind === 'pharmacy')));
    return canToggleRepKind && kind === 'pharmacy' ? out.map(r => ({ ...r, company: r.side || 'بلا قسم' })) : out;
  }, [canToggleRepKind]);
  // «علمي بغداد» لا تعرض تيم ليدرية/مندوبي المحافظات (فرق المحافظات)؛ الخريطة تبقى بالقائمة الكاملة
  const sciReps = useMemo(() => filterByKind(sciRepsAll, repKindView), [sciRepsAll, repKindView, filterByKind]);
  // علامة «مربوط بميركاتو» بجانب أسماء المندوبين العلميين (M خضراء / حمراء مفرّغة)
  const mercatoLinks = useExternalRepLinks('repIds', useMemo(() => sciRepsAll.map(r => r.id), [sciRepsAll]));
  // «مندوبين المحافظات»: نفس زر العلميين / المسوقين بحالة مستقلة — تبديله لا يمسّ تقرير «علمي بغداد».
  const [provKindRaw, setProvKind] = useState<'scientific' | 'pharmacy'>(() => sessionStorage.getItem('rpt_provKind') === 'pharmacy' ? 'pharmacy' : 'scientific');
  const provKind = isMarketersManager ? 'pharmacy' : provKindRaw;
  useEffect(() => {
    if (startsOnMarketers && !sessionStorage.getItem('rpt_provKind')) setProvKind('pharmacy');
  }, [startsOnMarketers]);
  const provReps = useMemo(
    () => (canToggleRepKind ? sciRepsAll.filter(r => (r.repKind === 'pharmacy') === (provKind === 'pharmacy')) : sciRepsAll),
    [sciRepsAll, provKind, canToggleRepKind],
  );
  // كوديشن المحافظات من إكسل ← ملف الكوديشن، ويُقارَن بمبيع كل محافظة في الخريطة
  const canProvCondition = hasFeature('province_condition_import') && user?.role !== 'scientific_rep';
  const [showProvCondition, setShowProvCondition] = useState(false);
  // «لكوديشن كل المحافظات» سطراً سطراً (زر بجانب العملة)
  const [showAllProvLiq, setShowAllProvLiq] = useState(false);
  const [provCondRev, setProvCondRev] = useState(0);
  const [provCondMsg, setProvCondMsg] = useState('');
  // اسم ضُغط في عرض أسماء المحافظات: تقرير المندوب نفسه يظهر تحت الجدول داخل التبويب.
  const [provRepOpen, setProvRepOpen] = useState(false);
  // المحافظة التي ضُغط الاسم منها: التقرير محصور بها.
  const [provRepProvince, setProvRepProvince] = useState<string | null>(null);
  const provReportRef = useRef<HTMLDivElement>(null);
  const provReportOpen = mode === 'provinces' && provRepOpen;
  // عرض علميي المحافظات: مبيع المندوب = ميركاتو واللكوديشن باسمه (lib/repLiquidation.js).
  const provLiquidation = !isMarketersManager && !(canToggleRepKind && provKind === 'pharmacy');
  const provLiqReport = provReportOpen && provLiquidation;
  // وضع التقرير الفعلي: تقرير مندوب المحافظة يتصرّف كتقرير «مندوبين بغداد» (معاينة، عرض، تصدير).
  const repMode: Mode = provReportOpen ? 'scientific' : mode;
  // المسوقون: تقرير مجموعة — «grp:all» = بغداد (كل المسوقين)، «grp:<القسم>» = الكرخ/الرصافة.
  // يُفتح «بغداد» افتراضياً عند دخول المسوقين، ثم يمكن تضييقه لقسم أو مندوب.
  const marketersView = canToggleRepKind && repKindView === 'pharmacy';
  const allRepsLabel = marketersView ? 'كل المسوقين' : 'كل المندوبين العلميين';
  const repColumnLabel = marketersView ? 'المسوق' : 'المندوب العلمي';
  const isGroupId = (id: string) => id.startsWith('grp:');
  const groupOf = (id: string, list: Rep[] = sciReps) => {
    const side = id.slice(4);
    const reps = side === 'all' ? list : list.filter(r => (r.company || '') === side);
    return { repIds: reps.map(r => r.id), label: side === 'all' ? 'بغداد' : side };
  };
  // بلا مندوب محدَّد: المسوقون ← «بغداد»، والإدارة ← مبيع الشركة الأولى كلها (كل من تحتها).
  const defaultSciPick = (current: string, list: Rep[] = sciReps, marketers = marketersView) => {
    if (marketers) return 'grp:all';
    if (canToggleRepKind) {
      const firstCo = groupRepsByTeam(list).find(g => g.company)?.company;
      if (firstCo) return `grp:${firstCo}`;
    }
    return autoPickRep(isGroupId(current) ? '' : current, list);
  };
  // «بدون الفارمسي»: يعزل من تقرير العلميين صفوف المكتب المحسوبة للمسوقين (server: resolvePharmacyOfficeSaleIds).
  // الأزرار الأربعة ميزات اختيارية (OPT_IN_FEATURES) — معطّلة ما لم يفعّلها السوبر أدمن؛
  // والقيمة الفعلية = الحالة ∧ الميزة، كي لا تبقى حالة محفوظة بالجلسة تصفّي بزر مخفي.
  const canExPharm = hasFeature('sci_exclude_pharmacy');
  const canExComm = hasFeature('sci_exclude_commercial');
  // جدول «علمي / تجاري / فارمسي» ودمج المذاخر مع العلمي لا معنى لهما عند مدير المسوقين.
  const canClassTable = hasFeature('sci_class_table') && !isMarketersManager;
  const canMergeWh = hasFeature('sci_merge_warehouses') && !isMarketersManager;
  const [excludePharmacyRaw, setExcludePharmacy] = useState(() => sessionStorage.getItem('rpt_exPharm') === '1');
  const excludePharmacy = excludePharmacyRaw && canExPharm;
  // تقرير المحافظات لا يحوي صفوف المكتب التي يعزلها الزران.
  const showExcludePharmacy = canToggleRepKind && !provReportOpen && !marketersView;
  // «بدون التجاري»: يعزل صفوف المكتب التي «معلومات الزبون» فيها تجاري (server: looksLikeCommercialInfo).
  const [excludeCommercialRaw, setExcludeCommercial] = useState(() => sessionStorage.getItem('rpt_exComm') === '1');
  const excludeCommercial = excludeCommercialRaw && canExComm;
  const [showClassTableRaw, setShowClassTable] = useState(false); // جدول الصافي: علمي/تجاري/فارمسي
  const showClassTable = showClassTableRaw && canClassTable;
  // «مذاخر» = صفوف بلا «معلومات زبون» (ميركاتو/الكوديشن) — عملها المندوب العلمي أيضاً، فيُدمج اختيارياً مع علمي.
  const [mergeWarehousesRaw, setMergeWarehouses] = useState(() => sessionStorage.getItem('rpt_mergeWh') === '1');
  const mergeWarehouses = mergeWarehousesRaw && canMergeWh;
  const [linkAskId, setLinkAskId] = useState(''); // المندوب الذي ضغطه المستخدم الآن — طلب ربط ميركاتو يظهر له وحده
  const [sciRepId, setSciRepId]   = useState(() => sessionStorage.getItem('rpt_sciRepId') || '');
  // «فارمسي: مكتب + مذاخر»: يضيف لعمود فارمسي مبيع المسوقين من المذاخر (ميركاتو/لكوديشن) لايتمات
  // الشركة — تقرير مجموعة فقط (مندوب واحد يغطي بعض المناطق، والمذاخر بلا تقييد منطقة). للمقارنة فقط.
  const canPharmWh = hasFeature('sci_pharmacy_warehouses');
  const [pharmWhRaw, setPharmWh] = useState(() => sessionStorage.getItem('rpt_pharmWh') === '1');
  const pharmWhAvailable = canPharmWh && showExcludePharmacy && isGroupId(sciRepId);
  const pharmWh = pharmWhRaw && pharmWhAvailable;
  type CustomerClass = 'scientific' | 'commercial' | 'pharmacy' | 'other';
  const pharmLabel = pharmWh ? '🏪 فارمسي (مكتب + مذاخر)' : '🏪 فارمسي';
  const classCols: (readonly [CustomerClass, string])[] = mergeWarehouses
    ? [['scientific', '🩺 علمي + 🏬 مذاخر'], ['commercial', '💼 تجاري'], ['pharmacy', pharmLabel]]
    : [['scientific', '🩺 علمي'], ['other', '🏬 مذاخر'], ['commercial', '💼 تجاري'], ['pharmacy', pharmLabel]];
  const classBucket = (k: CustomerClass): CustomerClass => (mergeWarehouses && k === 'other' ? 'scientific' : k);
  const ALL_CLASSES: CustomerClass[] = ['scientific', 'commercial', 'pharmacy', 'other'];
  const [excelMenuOpen, setExcelMenuOpen] = useState(false); // زر Excel الموحّد: المعروض / تصدير عدة مندوبين
  // وضع «تحليل كامل»: يتجاهل قائمة ايتمات الحساب ونطاق مناطقه، ويعرض كل ما
  // في الملف كما يراه صاحبه — يسري على أي ملف لك صلاحية وصول عليه (مالك أو
  // مُشارَك معك)، لا الملفات المملوكة فقط.
  const [overallRaw, setOverallRaw] = useState(() => sessionStorage.getItem('rpt_overallRaw') === '1');
  const [overallRawBlocked, setOverallRawBlocked] = useState(false);
  const [sciReport, setSciReport]                     = useState<SciReport | null>(null);
  const [sciReturnsReport, setSciReturnsReport]       = useState<SciReport | null>(null);
  // المعروض محفوظ من قبل: busy = يُجلب الجديد الآن، failed = تعذّر جلبه فبقي المحفوظ.
  const [sciRefresh, setSciRefresh] = useState<'' | 'busy' | 'failed'>('');

  // Shared
  const [fromDate, setFromDate]   = useState(() => sessionStorage.getItem('rpt_fromDate') || '');
  const [toDate, setToDate]       = useState(() => sessionStorage.getItem('rpt_toDate') || '');
  const [loading, setLoading]     = useState(false);
  const [error, setError]         = useState('');
  // التبويب (منطقة/ايتم/مندوب) يبقى عند تبديل المندوب، ويعود «المنطقة» عند مغادرة الصفحة أو التحديث.
  const [activeTab, setActiveTab] = useState<'area' | 'item' | 'rep'>('area');
  const pageActive = usePageActive();
  useEffect(() => { if (!pageActive) setActiveTab('area'); }, [pageActive]);
  // تقرير التجاري بلا تبويب «المندوب».
  useEffect(() => { if (mode !== 'scientific') setLinkAskId(''); }, [mode]);
  useEffect(() => { if (mode !== 'scientific' && activeTab === 'rep') setActiveTab('area'); }, [mode, activeTab]);
  const [showInfoTags, setShowInfoTags] = useState(false);
  // تفاصيل مكتب/مذخر لكل المندوبين العلميين دفعة واحدة — يفتحها زر «كل المندوبين العلميين»
  const [showAllRepsWarehouseModal, setShowAllRepsWarehouseModal] = useState(false);
  const [allRepsWarehouseLoading, setAllRepsWarehouseLoading]     = useState(false);
  const [allRepsWarehouseData, setAllRepsWarehouseData]           = useState<RepWarehouseSummary[] | null>(null);
  const [expandedWarehouseRepId, setExpandedWarehouseRepId]       = useState<number | null>(null);
  const [warehouseViewMode, setWarehouseViewMode] = useState<'list' | 'pivot' | 'items'>('list');
  // عرض «حسب الايتم»: فلتر ايتم واحد ('' = الكل) ومندوب واحد ('' = الكل).
  const [itemsViewItems, setItemsViewItems] = useState<string[]>([]);
  const [itemsViewReps, setItemsViewReps] = useState<string[]>([]);
  // شكل عرض «حسب الايتم»: مصفوفة (مندوب × ايتم بشاشة/صورة واحدة) أو تفصيلي (صف لكل ايتم).
  const [itemsLayout, setItemsLayout] = useState<'matrix' | 'detail'>('matrix');
  const [itemsCell, setItemsCell] = useState<'qty' | 'value'>('qty');
  // المصفوفة: إظهار التارگت بجانب رقم المبيع («120 / 200») أو المبيع وحده
  const [itemsShowTarget, setItemsShowTarget] = useState<boolean>(() => {
    try { return localStorage.getItem('rpt_itemsShowTarget') !== '0'; } catch { return true; }
  });
  const toggleItemsShowTarget = () => setItemsShowTarget(v => {
    try { localStorage.setItem('rpt_itemsShowTarget', v ? '0' : '1'); } catch { /* ignore */ }
    return !v;
  });
  const itemsMatrixRef = useRef<HTMLDivElement>(null);
  const [itemsImgBusy, setItemsImgBusy] = useState(false);
  // زر TL: يبدّل بين مندوبي المبيع العاديين (الافتراضي، بلا قادة فرق) وقادة الفرق أنفسهم
  const [warehouseShowLeaders, setWarehouseShowLeaders] = useState(false);
  // فلتر الشركة المعروضة داخل القائمة الثانوية — '' = كل الشركات (نفس سلوك
  // شرائح الشركات في «ملخص زيارات كل المندوبين»: شركة واحدة أو الكل)
  const [warehouseCompanyFilter, setWarehouseCompanyFilter] = useState('');
  const [reportView, setReportView] = useState<ReportView>(() => (sessionStorage.getItem('rpt_view') as ReportView) || getDefaultReportView());
  const [exporting, setExporting]           = useState(false);
  const [showExportModal, setShowExportModal] = useState(false);
  const [selCommIds, setSelCommIds]           = useState<Set<number>>(new Set());
  const [selSciIds, setSelSciIds]             = useState<Set<number>>(new Set());
  const [exportProgress, setExportProgress]   = useState('');
  const [commViewMode, setCommViewMode] = useState<'qty' | 'value'>('qty');
  const [sciViewMode,  setSciViewMode]  = useState<'qty' | 'value'>('qty');

  // Overall / comprehensive analysis
  const [overallSales, setOverallSales]     = useState<OverallReport | null>(null);
  const [overallReturns, setOverallReturns] = useState<OverallReport | null>(null);
  const [overallSearch, setOverallSearch]   = useState('');
  const [overallSuggOpen, setOverallSuggOpen] = useState(false);
  usePopupBack(overallSuggOpen, () => setOverallSuggOpen(false));
  const [overallSelectedTags, setOverallSelectedTags] = useState<{name: string; type: 'item'|'area'|'company'}[]>([]);
  const [showOverallModal, setShowOverallModal] = useState(false);
  const [modalOverallQuery, setModalOverallQuery] = useState('');;
  const [overallTab, setOverallTab]         = useState<'area' | 'item' | 'company' | 'province' | 'baghdadWarehouse'>('area');
  // صفوف مفتوحة (تفصيل الايتمات) في جدول «مذاخر بغداد» — مفتاح الصف = مندوب::مذخر.
  const [expandedBaghdadWarehouses, setExpandedBaghdadWarehouses] = useState<Set<string>>(new Set());
  const [showProvinceItemTable, setShowProvinceItemTable] = useState(false);
  // عمود «باقي الايتمات» بجدول المحافظات: يظهر عنوانه دائماً عند «الكل» لكن أرقامه
  // لا تُعرض ولا تُجمَع مع الإجمالي إلا بعد تفعيله من زر رأس العمود — مطفأ افتراضياً.
  const [showOtherItemsCol, setShowOtherItemsCol] = useState(false);
  // طريقة عرض تبويب «مذاخر بغداد»: مندوب×مذخر (تفصيلي) أو حسب الايتم (تجميعي
  // عبر كل المذاخر معاً — «كم بِيع من هذا الايتم بكل بغداد»).
  const [baghdadViewMode, setBaghdadViewMode] = useState<'repWarehouse' | 'byItem'>('repWarehouse');
  const [overallExcluded, setOverallExcluded] = useState<Set<string>>(new Set());
  const [overallViewMode, setOverallViewMode] = useState<'qty' | 'value'>('qty');
  // Overall mode supports analysing several files at once — their matching areas/items/
  // companies are summed together (the backend aggregates by the shared area/item records).
  const [overallFileIds, setOverallFileIds] = useState<number[]>([]);

  // ── شريحة الشهر ────────────────────────────────────────────────────────────
  // الملف صار تراكمياً (كل الأشهر داخله)، فالفترة المعروضة تُختار هنا لا بتفعيل
  // ملف الشهر. الافتراضي = آخر شهر فيه بيانات. تُمرَّر كـ`month` لكل مسارات
  // التقارير الثلاثة **ولمسارات التصدير معها** — افتراقُ التصدير عن الشاشة علّة
  // متكررة في هذا المشروع (راجع ذاكرة project_pharma_scirep_report_scope).
  const monthFileIds = mode === 'overall' && overallFileIds.length > 0 ? overallFileIds : activeFileIds;
  // اختيار شهر (من المستخدم أو الافتراضي التلقائي) يُزامن حقلَي «من/إلى» في نفس
  // الدفعة: شهرٌ → أول يوم وآخر يوم منه، «الكل»/«بلا تاريخ» → فارغان. بلا هذا
  // بقيت الحقول على مدى قديم محفوظ بالجلسة فتناقضت مع الشريحة المضاءة.
  const syncDatesToMonth = (m: string) => {
    if (m === MONTH_CUSTOM) return;
    const r = monthDateRange(m);
    setFromDate(r?.from ?? ''); setToDate(r?.to ?? '');
    setAutoDatesRef(null);
  };
  const monthsState  = useSalesMonths(monthFileIds, token, syncDatesToMonth, user?.id, mode === 'scientific');
  const { month: selMonth, applyTo: applyMonth, ready: monthsReady } = monthsState;
  // اسم المندوب حسب الفترة المعروضة (حساب استلمه مندوب جديد) + بداية احتساب الحسابات الجديدة.
  const repPeriods = useRepPeriods();
  const repLabel = (r: { id: number | string; name: string }) => periodName(r.name, repPeriods[Number(r.id)], toDate || null);
  const repTitle = (r: { id: number | string }) => {
    const p = repPeriods[Number(r.id)];
    return startsAfter(p, toDate || null) ? `حساب جديد — مبيعه يُحسب من ${p!.start}` : undefined;
  };
  const [showDatePop, setShowDatePop] = useState(false);
  const [quickCompany, setQuickCompany] = useState<string | null>(null);
  const [overallFilesOpen, setOverallFilesOpen] = useState(false);
  // True once the office-vs-Mercato default group (below) has resolved for the
  // current activeFileIds — the auto-run effect waits on this so it never fires
  // with the raw (mixed office+Mercato) activeFileIds while that's in flight.
  const overallFilesReady = useRef(false);
  // تيمات المكتب (كل تيم = حساب مدير شركة + كل شركاته) — شرائح لعزل مبيع/ارجاع
  // تيم واحد بالضبط كما يراه مديره، بدل كل أسماء الشركات الخام من الملف.
  interface OverallTeam { managerId: number; managerName: string; name: string }
  const [overallTeams, setOverallTeams] = useState<OverallTeam[]>([]);
  const [overallTeamId, setOverallTeamId] = useState<number | null>(null);
  // شريحة «others» = الايتمات غير المُسنَدة لأي مدير شركة (الخادم: teamManagerId=others).
  // معها يظهر عمود «باقي الايتمات» في تبويب المحافظات دائماً — هو كل مبيعها.
  const showOther = showOtherItemsCol || overallTeamId === OTHERS_TEAM_ID;
  // مدير الشركة: نختار شريحة شركته هو افتراضياً بدل «الكل» عند دخول التحليل
  // الشامل (طلب صريح) — يبقى بإمكانه التبديل لـ«الكل» أو شركة غيره يدوياً.
  // يُستخدم كبوابة ثانية (مع overallFilesReady) أمام التشغيل التلقائي كي لا
  // يُحسب أول تقرير بـ«الكل» ثم يُستبدَل لاحقاً بشريحته (نفس سباق overallFilesReady).
  // تبدأ false دائماً — تبديل الحساب من الشريط الجانبي لا يُعيد تركيب هذا
  // المكوّن، فقيمة useRef الابتدائية المشتقة من أول user تبقى عالقة بعد
  // التبديل؛ الـ effect أدناه (معتمِد على token) يعيد ضبطها فعلياً عند كل تبديل.
  // حالة (لإعادة تشغيل التحميل التلقائي عند الحسم) + مرآة ref تقرأها
  // loadOverallReport لحظياً دون انتظار إعادة التصيير.
  const [overallTeamReady, setOverallTeamReady] = useState(false);
  const [overallTeamsLoaded, setOverallTeamsLoaded] = useState(false);
  const [sciRepsLoaded, setSciRepsLoaded] = useState(false);
  // فلتر مندوب داخل «مذاخر بغداد» — يضبطه المساعد («مبيعات المذاخر لمحمود بلال»).
  const [baghdadRepFilter, setBaghdadRepFilter] = useState<string | null>(null);
  // وفلتر مذخر («طلعلي مبيعات مذخر الناقوس»)
  const [baghdadWarehouseFilter, setBaghdadWarehouseFilter] = useState<string | null>(null);
  // أمر المساعد الجاري تطبيقه على مراحل (المسار → الشهر → التحميل → الفلاتر)
  const [aiSalesReq, setAiSalesReq] = useState<AiSalesReq | null>(null);
  const [aiSalesStep, setAiSalesStep] = useState<AiSalesStep>('done');
  const aiSalesPlan = useRef<{ sciRepId: string | null; teamMatched: boolean; parts: string[]; warns: string[] }>({ sciRepId: null, teamMatched: false, parts: [], warns: [] });
  const [aiSalesNote, setAiSalesNote] = useState<{ parts: string[]; warns: string[] } | null>(null);
  const overallTeamDefaultReady = useRef(false);
  const markTeamReady = (v: boolean) => { overallTeamDefaultReady.current = v; setOverallTeamReady(v); };
  // رقم تسلسلي لكل طلب «تحليل شامل» — نتيجة طلب أقدم تُهمَل إن كان طلب أحدث قد
  // انطلق بعده (طلبان متزامنان بنطاقين مختلفين كان أبطأهما يفوز على الشاشة).
  const overallReqSeq = useRef(0);
  // الطلب الجاري الآن (مفتاح معاملاته + رقمه التسلسلي) — لمنع إطلاق نفس الطلب مرتين معاً.
  const overallInflight = useRef<{ key: string; seq: number }>({ key: '', seq: 0 });
  // Remembers the last AUTO-populated date range so we can tell it apart from dates the
  // user typed. Auto dates must NOT be sent as a hard filter (they'd re-exclude a file
  // whose rows are all date-defaulted); only user-chosen dates filter the result.
  // ⚠️ يُحفظ في sessionStorage لا في الذاكرة فقط: fromDate/toDate يبقيان بعد تحديث
  // الصفحة (sessionStorage) بينما كان هذا المرجع يعود null، فتُقرأ نفس التواريخ
  // مرةً كـ«تلقائية» ومرةً كـ«اختيار المستخدم» — وهو ما جعل الشاشة تتأرجح بين
  // رقمين للإرجاع مع كل «تحليل» و«ريفرش».
  const overallAutoDatesRef = useRef<{ from: string; to: string } | null>(
    (() => { try { return JSON.parse(sessionStorage.getItem('rpt_autoDates') || 'null'); } catch { return null; } })(),
  );
  const setAutoDatesRef = (v: { from: string; to: string } | null) => {
    overallAutoDatesRef.current = v;
    try {
      if (v) sessionStorage.setItem('rpt_autoDates', JSON.stringify(v));
      else sessionStorage.removeItem('rpt_autoDates');
    } catch { /* ignore */ }
  };
  const [availableFiles, setAvailableFiles] = useState<{id: number; filename: string; rowCount?: number; uploadedAt?: string; isMercato: boolean}[]>([]);

  // Preview modal state
  const [showPreviewModal, setShowPreviewModal]   = useState(false);
  const [previewSheets, setPreviewSheets]         = useState<PreviewSheet[]>([]);
  const [previewLoading, setPreviewLoading]       = useState(false);
  const [previewFileName, setPreviewFileName]     = useState(`تقرير_${new Date().toISOString().slice(0,10)}.xlsx`);

  // Row-level preview state
  const [rowPreviewKey, setRowPreviewKey]         = useState<string | null>(null);

  // Target comparison state
  const [showTargets, setShowTargets]           = useState(false);
  const [showOverallTargets, setShowOverallTargets] = useState(false);
  const [targetData, setTargetData]             = useState<{ itemId: number; itemName: string; target: number }[]>([]);
  const [targetsLoading, setTargetsLoading]     = useState(false);
  const [hideEmptyTargetRows, setHideEmptyTargetRows] = useState(true);
  // عدد المندوبين حين يكون التارگت المعروض مجموع فريق التيم ليدر (لا تارگت له)، وإلا null.
  const [targetTeamMembers, setTargetTeamMembers] = useState<number | null>(null);
  const [targetExportBusy, setTargetExportBusy] = useState<string | null>(null);

  // حُمّل التقرير الافتراضي لهذه الملفات/القائمة (راجع «Auto-reload last report»)
  const autoLoaded = useRef(false);
  const modeRef = useRef(mode);
  modeRef.current = mode;

  // Currency conversion — loaded from active file settings
  const [fileCurrencyMode, setFileCurrencyMode] = useState<'IQD' | 'USD'>('IQD');
  const [fileSourceCurrency, setFileSourceCurrency] = useState<'IQD' | 'USD'>('IQD');
  const [fileExchangeRate, setFileExchangeRate] = useState<number>(1470);

  // AI assistant page-action listener
  useEffect(() => {
    const handler = (e: Event) => {
      const { action } = (e as CustomEvent).detail || {};
      if (action === 'open-export-report') setShowExportModal(true);
    };
    window.addEventListener('ai-page-action', handler);
    const pending = (window as any).__aiPendingAction;
    // نستهلك أمرنا فقط — هذا الـeffect (ابن) يعمل قبل effect الأب RepAnalysisPage،
    // فاستهلاك أي أمر هنا كان يبتلع «open-sales» قبل أن يصل لصاحبه.
    if (pending?.action === 'open-export-report') { (window as any).__aiPendingAction = null; handler(new CustomEvent('ai-page-action', { detail: pending })); }
    return () => window.removeEventListener('ai-page-action', handler);
  }, []);

// Always load scientific reps — doctor-visit reports don't require uploaded Excel files
  useEffect(() => {
    // Mirror ScientificRepsPage logic:
    // - scientific_rep: standalone=1 (only their own record)
    // - company_manager: excludeStandalone=1 (company-linked system reps)
    // - others (manager, admin): no params (all reps via repo.listAll)
    const qs = user?.role === 'scientific_rep'
      ? '?standalone=1'
      : user?.role === 'company_manager'
        ? '?excludeStandalone=1'
        : '';
    // القائمة المحفوظة أولاً كي يبدأ التقرير بلا انتظارها، ثم تُصحَّح من السيرفر.
    const listKey = `reps|${user?.id}`;
    const saved = user?.id ? lastGet<Rep[]>(listKey) : null;
    let cancelled = false;
    if (saved?.length) setSciReps(saved);
    fetch(`/api/scientific-reps${qs}`, { headers: authH() })
      .then(async r => {
        if (!r.ok && saved?.length && r.status >= 500) throw new Error(String(r.status)); // عطل مؤقت: تبقى المحفوظة
        return r.json();
      })
      .then(json => {
        if (cancelled) return;
        const list: Rep[] = Array.isArray(json) ? json : (Array.isArray(json.data) ? json.data : []);
        const slim = slimRows(list);
        if (user?.id) lastSet(listKey, slim);
        // تغيّرت القائمة عن المحفوظة: يُعاد اختيار المعروض وجلبه بالقائمة الصحيحة.
        if (saved?.length && modeRef.current === 'scientific' && JSON.stringify(slim) !== JSON.stringify(saved)) {
          autoLoaded.current = false;
          if (!list.length) { setSciReport(null); setSciReturnsReport(null); }
        }
        setSciReps(list);
        setSciRepsLoaded(true);
      }).catch(() => { if (!cancelled) setSciRepsLoaded(true); });
    return () => { cancelled = true; };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [token]);

  // يعيد ضبط حالة شريحة «التيم» عند تبديل الحساب من الشريط الجانبي (بلا إعادة
  // تحميل الصفحة) — وإلا تبقى شريحة/بيانات الحساب القديم عالقة على الشاشة
  // لحظياً (أو تُرسَل مع الحساب الجديد كـteamManagerId لا ينتمي لمكتبه، فيفشل
  // selectedTeam بالباك إند ويُحسب المجموع الكلي بلا تقييد تيم) قبل أن تصل
  // بيانات تيمات الحساب الجديد وتُصحِّحها.
  useEffect(() => {
    markTeamReady(user?.role !== 'company_manager');
    setOverallTeamId(null);
    setOverallSales(null);
    setOverallReturns(null);
    overallAutoRan.current = '';
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [token]);

  // تيمات المكتب لشرائح «الشركة الرئيسية» في التحليل الشامل — فارغة لمن لا
  // يملك officeId (مثل company_manager نفسه) فلا تظهر الشرائح أصلاً.
  useEffect(() => {
    fetch('/api/reports/overall-teams', { headers: authH() })
      .then(r => r.json())
      .then(json => {
        const teams: OverallTeam[] = Array.isArray(json?.data?.teams) ? json.data.teams : [];
        setOverallTeams(teams);
        if (user?.role === 'company_manager') {
          const own = teams.find(t => t.managerId === user.id);
          if (own) setOverallTeamId(own.managerId);
          markTeamReady(true);
        }
        setOverallTeamsLoaded(true);
      })
      .catch(() => { markTeamReady(true); setOverallTeamsLoaded(true); });
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [token]);

  useEffect(() => {
    autoLoaded.current = false; // Reset so auto-load re-fires when reps reload for new files
    // Always clear stale report data immediately when active files change
    setCommReport(null);
    setSciReport(null);
    setCommReturnsReport(null);
    setSciReturnsReport(null);
    setOverallSales(null);
    setOverallReturns(null);
    // Block the "تحليل شامل" auto-run effect until the office-vs-Mercato default
    // group below has been resolved, so it never falls back to the full
    // (mixed-source) activeFileIds while this fetch is still in flight.
    overallFilesReady.current = false;
    if (activeFileIds.length === 0) {
      setCommReps([]);
      setFileCurrencyMode('IQD');
      setFileSourceCurrency('IQD');
      setFileExchangeRate(1470);
      overallFilesReady.current = true;
      return;
    }
    // عملة آخر زيارة: التقرير المحفوظ يظهر قبل وصول إعداد الملف، وبدونها تُعرض قيم الدولار كأنها دينار.
    const curKey = `cur|${user?.id}`;
    const savedCur = user?.id ? lastGet<{ mode: 'IQD' | 'USD'; rate: number }>(curKey) : null;
    if (savedCur) { setFileCurrencyMode(savedCur.mode); setFileSourceCurrency('USD'); setFileExchangeRate(savedCur.rate); }
    // Load currency settings from the first active file
    fetch(`/api/files`, { headers: authH() })
      .then(r => r.json())
      .then((json: any) => {
        const allFiles: any[] = Array.isArray(json.data) ? json.data : [];
        // Filter to only active files and store for overall mode file picker
        const activeFiles = allFiles.filter((f: any) => activeFileIds.includes(f.id));
        const mappedFiles = activeFiles.map((f: any) => ({
          id: f.id,
          filename: f.originalName || f.filename || `ملف ${f.id}`,
          rowCount: f._count?.sales ?? f.rowCount,
          uploadedAt: f.uploadedAt,
          isMercato: f.sourceSystem === 'mercato',
        }));
        setAvailableFiles(mappedFiles);
        // Default to selecting all files of ONE source only — mixing مكتب
        // وميركاتو بنفس التحليل الشامل يعطي أرقاماً غير قابلة للمقارنة
        // (عملات/وحدات مختلفة)، فنفضّل ملفات المكتب حين تتوفر، وإلا كل ميركاتو.
        const officeFiles = mappedFiles.filter(f => !f.isMercato);
        const defaultGroup = officeFiles.length > 0 ? officeFiles : mappedFiles.filter(f => f.isMercato);
        if (defaultGroup.length > 0) {
          setOverallFileIds(defaultGroup.map(f => f.id));
          setFromDate('');
          setToDate('');
        }
        overallFilesReady.current = true;
        const activeFile = allFiles.find((f: any) => activeFileIds.includes(f.id));
        if (activeFile) {
          setFileCurrencyMode(activeFile.currencyMode === 'USD' ? 'USD' : 'IQD');
          // Aggregated report endpoints (overall / commercial / scientific) now
          // normalize every row to USD server-side using each row's OWN file
          // currency, so mixing files of different currencies sums correctly.
          // The reported values are therefore ALWAYS in USD — treat the source as
          // USD here and let currencyMode + exchangeRate drive the display only.
          setFileSourceCurrency('USD');
          setFileExchangeRate(activeFile.exchangeRate || 1470);
          if (user?.id) lastSet(curKey, { mode: activeFile.currencyMode === 'USD' ? 'USD' : 'IQD', rate: activeFile.exchangeRate || 1470 });
        } else {
          setFileCurrencyMode('IQD');
          setFileSourceCurrency('IQD');
          setFileExchangeRate(1470);
        }
      }).catch(() => { overallFilesReady.current = true; });

    const repsUrl = `/api/representatives?fileIds=${activeFileIds.join(',')}`;
    fetch(repsUrl, { headers: authH() })
      .then(r => r.json())
      .then(json => {
        const list = Array.isArray(json) ? json : (Array.isArray(json.data) ? json.data : []);
        setCommReps(list);
      }).catch(() => {});
  }, [activeFileIds.join(',')]);

  // Persist key state to sessionStorage whenever it changes
  useEffect(() => { sessionStorage.setItem('rpt_mode', mode); }, [mode]);
  useEffect(() => { sessionStorage.setItem('rpt_commRepId', commRepId); }, [commRepId]);
  useEffect(() => { sessionStorage.setItem('rpt_sciRepId', sciRepId); }, [sciRepId]);
  useEffect(() => { sessionStorage.setItem('rpt_overallRaw', overallRaw ? '1' : '0'); }, [overallRaw]);
  useEffect(() => { sessionStorage.setItem('rpt_fromDate', fromDate); }, [fromDate]);
  useEffect(() => { sessionStorage.setItem('rpt_toDate', toDate); }, [toDate]);
  useEffect(() => { sessionStorage.setItem('rpt_view', reportView); }, [reportView]);

  // ترتيب المندوبين العلميين كما يظهر فعلياً في قائمة RepSelectOptions
  // (قائد الفريق ثم مندوبوه، فالباقون، لكل شركة أبجدياً) — يُستخدم للتنقّل
  // بالأسهم فوق/تحت كي يطابق تسلسل القائمة المعروضة بدل ترتيب الجلب الخام.
  const sciRepsOrdered = useMemo(
    () => groupRepsByTeam(sciReps).flatMap(g => g.rows.map(row => row.rep)) as Rep[],
    [sciReps]
  );

  // ── Keyboard shortcuts for the commercial/scientific reports ──
  // Up/Down arrows  → navigate between reps (auto-loads each new rep's report).
  // Left/Right arrows → cycle the view toggle (مبيعات / ارجاعات / نت); skips ارجاعات
  //   when the rep has no returns.
  // Enter → toggles the كمية ↔ قيمة view mode.
  // All shortcuts ignore presses while typing in a field; Enter also yields to a focused button/link.
  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      const isNav = e.key === 'ArrowUp' || e.key === 'ArrowDown';
      const isView = e.key === 'ArrowLeft' || e.key === 'ArrowRight';
      if (!isNav && !isView && e.key !== 'Enter') return;
      if (mode !== 'commercial' && mode !== 'scientific') return;

      // Don't hijack keys while typing / inside an input, select or textarea
      const el = document.activeElement as HTMLElement | null;
      const tag = el?.tagName ?? '';
      if (/^(INPUT|SELECT|TEXTAREA)$/.test(tag) || el?.isContentEditable) return;

      // ── Up/Down: navigate reps ──
      if (isNav) {
        // نفس ترتيب القائمة المعروضة فعلياً (RepSelectOptions يجمّع المندوب
        // العلمي حسب الشركة/الفريق)، لا ترتيب sciReps الخام — وإلا يقفز
        // السهم بين أسماء غير متتالية بصرياً.
        const reps = mode === 'commercial' ? commReps : sciRepsOrdered;
        if (reps.length === 0) return;
        e.preventDefault();
        const currentId = mode === 'commercial' ? commRepId : sciRepId;
        const currIdx = reps.findIndex(r => String(r.id) === currentId);
        const delta = e.key === 'ArrowDown' ? 1 : -1;
        const nextIdx = currIdx < 0
          ? (delta > 0 ? 0 : reps.length - 1)
          : (currIdx + delta + reps.length) % reps.length;
        const nextId = String(reps[nextIdx].id);
        setReportView(getDefaultReportView()); // الخانة الافتراضية لهذا المستخدم عند فتح مندوب جديد
        if (mode === 'commercial') { setCommRepId(nextId); loadCommReport(nextId); }
        else                       { setSciRepId(nextId);  loadSciReport(nextId);  }
        return;
      }

      // ── Left/Right & Enter: only once a report is on screen ──
      const reportShown = (mode === 'commercial' && !!commReport) || (mode === 'scientific' && !!sciReport);
      if (!reportShown) return;

      if (e.key === 'Enter') {
        if (/^(BUTTON|A)$/.test(tag)) return;
        e.preventDefault();
        if (mode === 'commercial') setCommViewMode(v => v === 'qty' ? 'value' : 'qty');
        else                       setSciViewMode(v => v === 'qty' ? 'value' : 'qty');
        return;
      }

      const hasRet = mode === 'commercial'
        ? (commReturnsReport?.totalQty ?? 0) > 0
        : (sciReturnsReport?.totalQty ?? 0) > 0;
      const views: ReportView[] = ['sales', ...(hasRet ? (['returns'] as ReportView[]) : []), 'net'];

      e.preventDefault();
      setReportView(prev => {
        let idx = views.indexOf(prev);
        if (idx < 0) idx = 0;
        // RTL layout: مبيعات (يمين) → ارجاعات → نت (يسار).
        // السهم الأيسر يتقدّم نحو «نت»، والأيمن يرجع نحو «مبيعات»، مع التفاف دائري.
        const delta = e.key === 'ArrowLeft' ? 1 : -1;
        return views[(idx + delta + views.length) % views.length];
      });
    };
    window.addEventListener('keydown', handler);
    return () => window.removeEventListener('keydown', handler);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mode, commReps, sciRepsOrdered, commRepId, sciRepId, commReport, sciReport, commReturnsReport, sciReturnsReport]);

  // ── Keyboard shortcuts for the OVERALL analysis («تحليل شامل») only ──
  //  • Left/Right arrows cycle the sub-tabs المنطقة → الايتم → الشركة
  //    (RTL: السهم الأيسر يتقدّم، الأيمن يرجع، بالتفاف).
  //  • Enter toggles the كمية ↔ قيمة view mode (same as clicking that button).
  // Ignores presses while typing in a field; Enter also yields to a focused
  // button/link so it keeps activating those natively.
  useEffect(() => {
    if (mode !== 'overall') return;
    const handler = (e: KeyboardEvent) => {
      if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight' && e.key !== 'Enter') return;
      if (!overallSales) return; // only once the overall report is on screen
      const el = document.activeElement as HTMLElement | null;
      const tag = el?.tagName ?? '';
      if (/^(INPUT|SELECT|TEXTAREA)$/.test(tag) || el?.isContentEditable) return;

      if (e.key === 'Enter') {
        // Let Enter activate a focused button/link instead of hijacking it
        if (/^(BUTTON|A)$/.test(tag)) return;
        e.preventDefault();
        setOverallViewMode(v => v === 'qty' ? 'value' : 'qty');
        return;
      }

      const tabs: Array<'area' | 'item' | 'company' | 'province' | 'baghdadWarehouse'> = ['area', 'item', 'company', 'province', 'baghdadWarehouse'];
      e.preventDefault();
      setOverallTab(prev => {
        let idx = tabs.indexOf(prev);
        if (idx < 0) idx = 0;
        const delta = e.key === 'ArrowLeft' ? 1 : -1;
        return tabs[(idx + delta + tabs.length) % tabs.length];
      });
    };
    window.addEventListener('keydown', handler);
    return () => window.removeEventListener('keydown', handler);
  }, [mode, overallSales]);

  // المندوب المعروض عند فتح تبويب: المحفوظ إن كان ما يزال ضمن القائمة، وإلا الأول.
  const autoPickRep = (currentId: string, reps: { id: number }[]): string => {
    if (reps.length === 0) return '';
    if (currentId && reps.some(r => String(r.id) === currentId)) return currentId;
    return String(reps[0].id);
  };
  // Auto-reload last report after page refresh (once reps list is loaded)
  useEffect(() => {
    if (autoLoaded.current) return;
    // ننتظر حسم الشهر الافتراضي (آخر شهر): التحميل قبله كان يعرض «الكل» أو مدىً
    // قديماً ثم يتبدّل — وهو سبب ظهور مبيع الشهر السابق/الشهرين معاً عند الفتح.
    if (!monthsReady) return;

    // scientific_rep role: auto-select their linked rep by linkedRepId or name match
    if (user?.role === 'scientific_rep' && sciReps.length > 0) {
      let targetId: string | null = null;

      // Primary: match by linkedRepId (set when manager used company_manager mode)
      if (user.linkedRepId && sciReps.some(r => r.id === user.linkedRepId)) {
        targetId = String(user.linkedRepId);
      }
      // Fallback: match by display name / username
      if (!targetId) {
        const myName = (user.displayName || user.username || '').toLowerCase().trim();
        if (myName) {
          const byName = sciReps.find(r => r.name.toLowerCase().trim() === myName);
          if (byName) targetId = String(byName.id);
        }
      }

      if (targetId) {
        autoLoaded.current = true;
        setSciRepId(prev => prev || targetId!);
        setMode('scientific');
        loadSciReport(targetId);
        return;
      }
    }

    // أول زيارة بلا مندوب محفوظ: نختار الأول تلقائياً بدل ترك الصفحة فارغة
    // حتى يضغط المستخدم «تحليل».
    if (mode === 'commercial' && commReps.length > 0) {
      const id = commRepId || String(commReps[0].id);
      autoLoaded.current = true;
      if (!commRepId) setCommRepId(id);
      loadCommReport(id);
    } else if (mode === 'scientific' && sciReps.length > 0) {
      // مندوب/مجموعة محفوظة وما زالت ضمن القائمة ← تبقى؛ وإلا الافتراضي (الشركة/بغداد كاملة).
      const keep = !!sciRepId && (isGroupId(sciRepId)
        ? (sciRepId !== 'grp:all' || marketersView) && groupOf(sciRepId).repIds.length > 0
        : sciReps.some(r => String(r.id) === sciRepId));
      const id = keep ? sciRepId : defaultSciPick('');
      autoLoaded.current = true;
      if (id !== sciRepId) setSciRepId(id);
      loadSciReport(id);
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [commReps, sciReps, monthsReady]);

  // معاملات الاستعلام المشتركة (الفترة + الملفات + الشهر) لتقريرَي المندوب.
  const repReportParams = () => {
    const params = new URLSearchParams();
    // مع شهر محدّد السيرفر يأخذ مدى الشهر ويتجاهل التاريخين؛ إرسالهما كان يصنع عنوانين لنفس التقرير.
    if (!monthDateRange(selMonth)) {
      if (fromDate)  params.set('startDate', fromDate);
      if (toDate)    params.set('endDate', toDate);
    }
    if (activeFileIds.length > 0) params.set('fileIds', activeFileIds.join(','));
    applyMonth(params);
    return params;
  };
  const setLiquidationParams = (params: URLSearchParams, province: string | null) => {
    params.set('liquidation', '1');
    if (province) params.set('province', province);
  };
  const commReportReq = (id: string) => {
    const params = repReportParams();
    return { key: `comm|${user?.id ?? ''}|${id}|${params}`, base: `/api/reports/representative/${id}?${params}` };
  };
  // null = مجموعة بلا مندوبين (لا شيء يُطلب).
  const sciReportReq = (id: string, opts: { list?: Rep[]; exPharm?: boolean; exComm?: boolean; liquidation?: boolean; province?: string } = {}) => {
    // من قائمة المسوقين مباشرة لا sciReps: عند التبديل للمسوقين يُطلب التقرير قبل إعادة الرسم.
    // القائمة تُمرَّر عند التبديل علميين/مسوقين — sciReps هنا ما زالت قائمة العرض السابق.
    const list = opts.list ?? (provReportOpen && !isGroupId(id) ? provReps : sciReps);
    const group = isGroupId(id) ? groupOf(id, list) : null;
    if (group && !group.repIds.length) return null;
    const params = repReportParams();
    const isMarketersList = list.some(r => r.repKind === 'pharmacy');
    if ((opts.exPharm ?? excludePharmacy) && canToggleRepKind && !isMarketersList) params.set('excludePharmacy', '1');
    if ((opts.exComm ?? excludeCommercial) && canToggleRepKind && !isMarketersList) params.set('excludeCommercial', '1');
    // الضغطة الأولى على الاسم تسبق إعادة الرسم، فلا تقرأ provReportOpen — تمرّر liquidation صراحةً.
    if ((opts.liquidation ?? provReportOpen) && provLiquidation) setLiquidationParams(params, opts.province ?? provRepProvince);
    const repIds = group ? [...group.repIds].sort((a, b) => a - b).join(',') : '';
    const base = group
      ? `/api/scientific-reps/group-report?repIds=${repIds}&label=${encodeURIComponent(group.label)}&${params}`
      : `/api/scientific-reps/${id}/report?${params}`;
    // مفتاح «آخر ما شوهد»: نفس الاختيار والشهر والأزرار، بلا الملفات ولا أعضاء المجموعة — تبدّلهما
    // يعني أرقاماً أحدث لنفس الصفحة، فيُعرض المحفوظ حتى تصل.
    const view = new URLSearchParams(params);
    view.delete('fileIds');
    const snap = user?.id ? `rep|${user.id}|${isMarketersList ? 'm' : 's'}|${id}|${view}` : '';
    return { key: `sci|${user?.id ?? ''}|${id}|${repIds}|${params}`, base, snap };
  };
  // طلبات يطلبها المستخدم الآن — التحميل المسبق يتوقف مؤقتاً حتى تنتهي.
  const userLoads = useRef(0);
  // يزيد مع «report-data-changed» — يُعيد تشغيل التحميل المسبق بعد رمي الكاش.
  const [repDataGen, setRepDataGen] = useState(0);
  const resetReportView = () => {
    setReportView(getDefaultReportView());
    setShowTargets(false);
    setTargetData([]);
    setTargetTeamMembers(null);
  };

  const loadCommReport = async (repIdOverride?: string) => {
    const id = repIdOverride ?? commRepId;
    if (!id) { setError(t.reports.errSelectComm); return; }
    const { key, base } = commReportReq(id);
    const myReq = ++commReportSeq;
    setError('');
    const cached = COMM_REPORT_CACHE.get(key);
    if (cached) {
      // جاهز (من طلب سابق أو التحميل المسبق) — عرض فوري، وتحديث صامت فقط إن قدُم.
      setCommReport(cached.sales); setCommReturnsReport(cached.returns);
      resetReportView(); setLoading(false);
      if (Date.now() - cached.at < REPORT_FRESH_MS) return;
    } else {
      setLoading(true); setCommReport(null); setCommReturnsReport(null);
    }
    userLoads.current++;
    try {
      const pair = await fetchReportPair(COMM_REPORT_CACHE, key, base, authH(), parseCommReport, t.reports.errLoad);
      if (myReq !== commReportSeq) return; // طلب أحدث (مندوب آخر) انطلق بعده
      setCommReport(pair.sales);
      setCommReturnsReport(pair.returns);
      // رد قديم (البيانات تغيّرت بعده): الأرقام الجديدة تُستبدل بصمت حين يكتمل حسابها.
      if (pair.stale) fetchReportPair(COMM_REPORT_CACHE, key, base, authH(), parseCommReport, t.reports.errLoad, true)
        .then(p2 => { if (myReq === commReportSeq) { setCommReport(p2.sales); setCommReturnsReport(p2.returns); } })
        .catch(() => {});
      // التحديث الصامت لا يُعيد ضبط التبويب/العرض الذي اختاره المستخدم أثناء ذلك.
      if (!cached) resetReportView();
    } catch (err: any) { if (myReq === commReportSeq && !cached) setError(err.message); }
    finally { userLoads.current--; if (myReq === commReportSeq) setLoading(false); }
  };

  const loadSciReport = async (repIdOverride?: string, opts: { list?: Rep[]; exPharm?: boolean; exComm?: boolean; liquidation?: boolean; province?: string; keepView?: boolean } = {}) => {
    const id = repIdOverride ?? sciRepId;
    if (!id) { setError(marketersView ? 'اختر مسوّقاً أولاً' : t.reports.errSelectSci); return; }
    const req = sciReportReq(id, opts);
    if (!req) { setSciReport(null); setSciReturnsReport(null); return; }
    const myReq = ++sciReportSeq;
    setError('');
    // من الذاكرة، وإلا آخر ما شاهده المستخدم لهذه الصفحة (محفوظ على جهازه، at=0 فيُحدَّث حتماً).
    const savedPair = SCI_REPORT_CACHE.has(req.key) || !req.snap ? null : lastGet<{ sales: SciReport; returns: SciReport | null }>(req.snap);
    const cached = SCI_REPORT_CACHE.get(req.key) ?? (savedPair ? { ...savedPair, at: 0 } : undefined);
    const keep = (p: ReportPair) => { if (req.snap && p.at > 0 && p.sales) lastSet(req.snap, { sales: p.sales, returns: p.returns }); };
    setSciRefresh('');
    if (cached) {
      // جاهز (من طلب سابق أو التحميل المسبق) — عرض فوري، وتحديث صامت فقط إن قدُم.
      setSciReport(cached.sales); setSciReturnsReport(cached.returns);
      if (!opts.keepView) resetReportView();
      setLoading(false);
      if (Date.now() - cached.at < REPORT_FRESH_MS) { keep(cached); return; }
      setSciRefresh('busy');
    } else {
      setLoading(true); setSciReport(null); setSciReturnsReport(null);
    }
    userLoads.current++;
    try {
      const pair = await fetchReportPair(SCI_REPORT_CACHE, req.key, req.base, authH(), parseSciReport, t.reports.errLoad);
      if (myReq !== sciReportSeq) return; // طلب أحدث (مندوب آخر) انطلق بعده
      setSciReport(pair.sales);
      setSciReturnsReport(pair.returns);
      keep(pair);
      setSciRefresh(pair.stale ? 'busy' : '');
      // رد قديم (البيانات تغيّرت بعده): الأرقام الجديدة تُستبدل بصمت حين يكتمل حسابها.
      if (pair.stale) fetchReportPair(SCI_REPORT_CACHE, req.key, req.base, authH(), parseSciReport, t.reports.errLoad, true)
        .then(p2 => { keep(p2); if (myReq === sciReportSeq) { setSciReport(p2.sales); setSciReturnsReport(p2.returns); setSciRefresh(''); } })
        .catch(() => { if (myReq === sciReportSeq) setSciRefresh('failed'); });
      // التحديث الصامت لا يُعيد ضبط التبويب/العرض الذي اختاره المستخدم أثناء ذلك.
      if (!cached) resetReportView();
    } catch (err: any) { if (myReq === sciReportSeq) { if (cached) setSciRefresh('failed'); else setError(err.message); } }
    finally { userLoads.current--; if (myReq === sciReportSeq) setLoading(false); }
  };

  const sciRefreshNote = sciRefresh === 'busy'
    ? <span title="المعروض آخر أرقام محفوظة، وتتبدّل وحدها إن تغيّر شيء" style={{ fontSize: 11, color: '#94a3b8' }}>يُحدَّث…</span>
    : sciRefresh === 'failed'
      ? <span style={{ fontSize: 11, color: '#b45309' }}>تعذّر التحديث، والمعروض آخر أرقام محفوظة. اضغط «تحليل» للمحاولة من جديد.</span>
      : null;

  // ضغطة ثانية على الاسم نفسه تغلق تقريره.
  const openProvRep = (repId: number, province: string) => {
    const id = String(repId);
    if (provRepOpen && id === sciRepId && province === provRepProvince) { setProvRepOpen(false); return; }
    setProvRepOpen(true);
    setProvRepProvince(province);
    setSciRepId(id);
    setReportView(getDefaultReportView());
    loadSciReport(id, { list: provReps, liquidation: true, province });
    requestAnimationFrame(() => provReportRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' }));
  };

  // تبويب محفوظ بالجلسة لم يعد ضمن ما أُسند لمدير المسوقين ← ينتقل لما أُسند له.
  useEffect(() => {
    if (!marketersScope) return;
    if (mode === 'provinces' && !provincesTabAllowed) {
      setProvRepOpen(false);
      setMode('scientific');
      const rid = defaultSciPick(sciRepId);
      if (rid) { if (rid !== sciRepId) setSciRepId(rid); loadSciReport(rid); }
    } else if (mode === 'scientific' && !baghdadTabAllowed) {
      setMode('provinces');
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [marketersScope, mode]);

  // مذاخر المسوقين — يُطلب فقط والزر وجدول التصنيف ظاهران (حسابه ثقيل: كل المسوقين).
  const mktWhReq = (() => {
    if (!pharmWh || !showClassTable || mode !== 'scientific') return null;
    const g = groupOf(sciRepId);
    if (!g.repIds.length || !activeFileIds.length) return null;
    const params = repReportParams();
    params.set('company', g.label); // ايتمات مدير الشركة (للإدارة: مدير هذه الشركة)
    return { key: `${user?.id ?? ''}|${params}`, url: `/api/scientific-reps/marketers-warehouse?${params}` };
  })();
  const [mktWh, setMktWh] = useState<{ key: string; data: ClassCell | null; error?: string } | null>(null);
  useEffect(() => {
    if (!mktWhReq) return;
    const { key, url } = mktWhReq;
    const c = MKT_WH_CACHE.get(key);
    if (c && Date.now() - c.at < REPORT_FRESH_MS) { setMktWh({ key, data: c.data }); return; }
    let cancelled = false;
    (async () => {
      try {
        const res = await fetch(url, { headers: authH() });
        const j = await res.json();
        if (!res.ok) throw new Error(j.error || j.message || t.reports.errLoad);
        if (j.data?.noCompanyItems) throw new Error('لا ايتمات مُسنَدة لمدير الشركة («الايتمات» بالسوبر أدمن)');
        const data = j.data ? parseClassCell(j.data) : null;
        MKT_WH_CACHE.set(key, { data, at: Date.now() });
        if (MKT_WH_CACHE.size > 40) MKT_WH_CACHE.delete(MKT_WH_CACHE.keys().next().value!);
        if (!cancelled) setMktWh({ key, data });
      } catch (e: any) { if (!cancelled) setMktWh({ key, data: null, error: e.message }); }
    })();
    return () => { cancelled = true; };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mktWhReq?.key]);
  const mktWhReady = !!mktWhReq && mktWh?.key === mktWhReq.key;
  const mktWhData = mktWhReady ? mktWh!.data : null;

  // ── التحميل المسبق ──────────────────────────────────────────────────────
  // بعد ظهور أول تقرير، نجلب بالخفاء تقارير بقية المندوبين (ومجموعات الشركات
  // للإدارة) بنفس الفلاتر الحالية، واحداً تلو الآخر، فيُفتح أي مندوب فوراً من
  // الكاش. طلب واحد في كل مرة (السيرفر بمعالج واحد)، ويتوقف مؤقتاً أثناء أي طلب
  // يطلبه المستخدم أو حين يكون التبويب مخفياً، ويُلغى عند تغيّر أي فلتر.
  const hasRepReport = mode === 'scientific' ? !!sciReport : mode === 'commercial' ? !!commReport : false;
  const prefetchIds = mode === 'commercial' ? commReps.map(r => r.id).join(',') : sciRepsOrdered.map(r => r.id).join(',');
  useEffect(() => {
    if ((mode !== 'scientific' && mode !== 'commercial') || !hasRepReport || !monthsReady) return;
    if (selMonth.includes('@')) return; // «لغاية يوم»: لا نحسب كل المندوبين مع كل ضغطة على يوم
    const sci = mode === 'scientific';
    const ids = (sci ? sciRepsOrdered : commReps).map(r => String(r.id));
    // الأقرب للمندوب الحالي أولاً (التنقّل بالأسهم ↑↓ يطلبه تالياً).
    const cur = Math.max(0, ids.indexOf(sci ? sciRepId : commRepId));
    const byDistance = ids.map((id, i) => ({ id, d: Math.min(Math.abs(i - cur), ids.length - Math.abs(i - cur)) }))
      .sort((a, b) => a.d - b.d).map(x => x.id);
    // مجموعات الشركات/الأقسام التي تظهر بالقائمة للإدارة — أكثر ما يُفتح.
    const groups = sci && canToggleRepKind
      ? [...(marketersView ? ['grp:all'] : []),
         ...[...new Set(sciReps.map(r => r.company || '').filter(Boolean))].map(c => `grp:${c}`)]
      : [];
    type Job = { id: string; opts?: { exPharm?: boolean; exComm?: boolean } };
    // أزرار «بدون الفارمسي» و«بدون التجاري» للاختيار الحالي أولاً: الضغطة عليها تُفتح فوراً
    // من الكاش بدل حساب جديد (كانت أبطأ نقطة في التنقل).
    const curId = sci ? sciRepId : '';
    const variants: Job[] = sci && curId && showExcludePharmacy
      ? [
          ...(canExPharm ? [{ id: curId, opts: { exPharm: !excludePharmacy } }] : []),
          ...(canExComm ? [{ id: curId, opts: { exComm: !excludeCommercial } }] : []),
          ...(canExPharm && canExComm ? [{ id: curId, opts: { exPharm: !excludePharmacy, exComm: !excludeCommercial } }] : []),
        ]
      : [];
    const queue: Job[] = [...variants, ...[...groups, ...byDistance].slice(0, 80).map(id => ({ id }))];
    let cancelled = false;
    (async () => {
      await wait(1200); // نترك الصفحة تستقر أولاً
      for (const { id, opts } of queue) {
        while (!cancelled && (userLoads.current > 0 || document.hidden)) await wait(500);
        if (cancelled) return;
        const req = sci ? sciReportReq(id, opts) : commReportReq(id);
        if (!req) continue;
        const cache = sci ? SCI_REPORT_CACHE : COMM_REPORT_CACHE;
        const c = cache.get(req.key);
        if (c && Date.now() - c.at < 10 * 60 * 1000) continue;
        try {
          await fetchReportPair(cache, req.key, req.base, authH(), sci ? parseSciReport : parseCommReport, t.reports.errLoad);
        } catch { /* مندوب واحد فشل — نكمل البقية */ }
        await wait(300);
      }
    })();
    return () => { cancelled = true; };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mode, hasRepReport, monthsReady, prefetchIds, fromDate, toDate, activeFileIds.join(','), selMonth, excludePharmacy, excludeCommercial, repKindView, user?.id, repDataGen, sciRepId, showExcludePharmacy]);

  // ملخص صافي المبيع + طلبيات المكتب/المذخر لكل المندوبين العلميين المرئيين
  // للمستخدم دفعة واحدة — القائمة الثانوية «كل المندوبين العلميين».
  // الحجب والإظهار نفسه المطبَّق على التحليل المعروض (نفس شرط sciReportReq) — القائمة وإكسلها يطابقان الشاشة.
  const allRepsExclusions = () => {
    const on = canToggleRepKind && !sciReps.some(r => r.repKind === 'pharmacy');
    return { exPharm: on && excludePharmacy, exComm: on && excludeCommercial };
  };
  // أعمدة التصنيف في القائمة: صافي كل مندوب لا يشمل مذاخر المسوقين (إضافة على مستوى الشركة فقط).
  const warehouseClassCols = showClassTable
    ? classCols.map(([k, label]) => [k, k === 'pharmacy' ? '🏪 فارمسي' : label] as const)
    : [];
  const repClassValue = (r: RepWarehouseSummary, col: CustomerClass) =>
    ALL_CLASSES.filter(k => classBucket(k) === col).reduce((s, k) => s + (r.byClass?.[k] ?? 0), 0);
  // صافي قيمة طلبيات المذخر — رد قديم من المخبأ بلا warehouseValue يُجمع من المذاخر
  const repWarehouseValue = (r: RepWarehouseSummary) => r.warehouseValue ?? r.warehouses.reduce((s, w) => s + (w.value || 0), 0);
  const allRepsAppliedLabels = (withClass = true) => {
    const ex = allRepsExclusions();
    const cls = withClass && showClassTable;
    return [
      ex.exPharm && '🏪 بدون الفارمسي',
      ex.exComm && '💼 بدون التجاري',
      cls && '📊 علمي / تجاري / فارمسي',
      cls && mergeWarehouses && '🔗 علمي + مذاخر (مدموج)',
    ].filter(Boolean) as string[];
  };
  const loadAllRepsWarehouseSummary = async () => {
    if (sciReps.length === 0) { setAllRepsWarehouseData([]); return; }
    setAllRepsWarehouseLoading(true); setAllRepsWarehouseData(null); setExpandedWarehouseRepId(null);
    try {
      const params = new URLSearchParams();
      params.set('repIds', sciReps.map(r => r.id).join(','));
      if (fromDate) params.set('startDate', fromDate);
      if (toDate)   params.set('endDate', toDate);
      if (activeFileIds.length > 0) params.set('fileIds', activeFileIds.join(','));
      applyMonth(params);
      const ex = allRepsExclusions();
      if (ex.exPharm) params.set('excludePharmacy', '1');
      if (ex.exComm)  params.set('excludeCommercial', '1');
      const res = await fetch(`/api/scientific-reps/warehouse-summary?${params}`, { headers: authH() });
      const json = await res.json();
      if (!res.ok) throw new Error(json.message || t.reports.errLoad);
      setAllRepsWarehouseData(json.data ?? []);
    } catch (err: any) { setError(err.message); setAllRepsWarehouseData([]); }
    finally { setAllRepsWarehouseLoading(false); }
  };

  // تبديل وضع «تحليل كامل» يعيد التحليل فوراً — الزر بلا أثر مرئي لولا ذلك.
  // ⚠️ يُعاد التحميل عند **تغيّر** القيمة فقط (مقارنة بآخر قيمة رآها)، لا بعلامة «أول تشغيل»:
  // React (StrictMode) يُشغّل الـeffect مرتين عند التركيب بنفس المراجع، فكانت العلامة تُستهلك
  // في المرة الأولى ويُطلق التشغيل الثاني تحليلاً قبل حسم الملفات والشهر — بكل الملفات المفعّلة
  // (مكتب + ميركاتو + اللكوديشن) وبلا شهر، فيظهر مبيع كل الأشهر مضاعفاً تحت شريحة شهر واحد.
  // ولا يُطلَق قبل حسم مجموعة الملفات الافتراضية والشهر — نفس بوابتَي التشغيل التلقائي أدناه.
  const rawSeen = useRef(overallRaw);
  useEffect(() => {
    if (rawSeen.current === overallRaw) return;
    rawSeen.current = overallRaw;
    if (mode !== 'overall' || !overallFilesReady.current || !monthsReady) return;
    const ids = overallFileIds.length > 0 ? overallFileIds : activeFileIds;
    if (ids.length === 0) return;
    loadOverallReport();
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [overallRaw]);
  // teamOverride: undefined = اقرأ overallTeamId الحالي من الحالة، وإلا استعمل
  // القيمة المُمرَّرة مباشرة — ضروري لأن onClick الشريحة يستدعي setOverallTeamId
  // ثم يطلب تحميلاً فورياً قبل أن تُحدَّث الحالة (إغلاق قديم/stale closure).
  const loadOverallReport = async (teamOverride?: number | null) => {
    // بوابة مركزية — لا في الـ effects: مُطلِقات هذه الدالة متعددة (تشغيل تلقائي،
    // تبديل «تحليل كامل»، زر «تحليل»)، وكان يكفي أن يفلت واحد منها قبل وصول
    // تيمات المكتب ليخرج الطلب بلا teamManagerId وبكل الملفات المفعّلة، فيُحتسب
    // مبيع الملف كله ويطغى على نتيجة الشريحة الصحيحة التي سبقته.
    // الاستدعاء الصريح (بـ teamOverride، ولو null من زر «الكل») يمرّ دائماً.
    if (teamOverride === undefined && !overallTeamDefaultReady.current) return;
    // Selected files (multi). Fall back to all active files when none explicitly picked.
    const fileIds = overallFileIds.length > 0 ? overallFileIds : activeFileIds;
    if (fileIds.length === 0) { setError('يرجى اختيار ملف للتحليل'); return; }
    // Only send dates the USER chose. Auto-populated dates (matching the ref) are
    // treated as "no filter" so the backend's per-file detection runs and every
    // selected file is included (a file whose rows are all date-defaulted would
    // otherwise be re-excluded by its own auto-detected range).
    const datesAreAuto = !!overallAutoDatesRef.current
      && overallAutoDatesRef.current.from === fromDate
      && overallAutoDatesRef.current.to === toDate;
    const useUserDates = (!!fromDate || !!toDate) && !datesAreAuto;
    const params = new URLSearchParams();
    if (useUserDates && fromDate) params.set('startDate', fromDate);
    if (useUserDates && toDate)   params.set('endDate', toDate);
    // Scope to all selected files — the backend sums matching areas/items/companies.
    params.set('fileIds', fileIds.join(','));
    applyMonth(params);
    if (overallRaw) params.set('raw', '1');
    const activeTeamId = teamOverride !== undefined ? teamOverride : overallTeamId;
    if (activeTeamId) params.set('teamManagerId', activeTeamId === OTHERS_TEAM_ID ? 'others' : String(activeTeamId));
    const cacheKey = `${user?.id ?? ''}|${params}`;
    // نفس الطلب بالمعاملات نفسها جارٍ الآن (تشغيل تلقائي + أمر المساعد أو زر «تحليل»
    // معاً) — نتيجته ستصل؛ لا نُطلقه مرتين على سيرفر بمعالج واحد. معاملات مختلفة تمرّ.
    if (overallInflight.current.key === cacheKey) return;
    // حارس تسلسل: استجابة طلب أقدم يجب ألا تكتب فوق نتيجة طلب أحدث سبقها وصولاً.
    const myReq = ++overallReqSeq.current;
    overallInflight.current = { key: cacheKey, seq: myReq };
    setError(''); setShowOverallTargets(false); setTargetData([]);
    try {
      const parseOverall = (d: any): OverallReport => ({
        totalQuantity: d.totalQuantity ?? 0,
        totalValue:    d.totalValue    ?? 0,
        byItem: (d.byItem ?? []).map((r: any) => ({ name: r.itemName ?? r.name, totalQty: r.totalQuantity ?? 0, totalValue: r.totalValue ?? 0, companyName: r.companyName ?? undefined })),
        byArea: (d.byArea ?? []).map((r: any) => ({ name: r.areaName ?? r.name, totalQty: r.totalQuantity ?? 0, totalValue: r.totalValue ?? 0 })),
        byAreaItem: (d.byAreaItem ?? []).map((r: any) => ({ areaName: r.areaName ?? '', itemName: r.itemName ?? '', totalQty: r.totalQuantity ?? 0, totalValue: r.totalValue ?? 0 })),
        byCompany: (d.byCompany ?? []).map((r: any) => ({ name: r.companyName ?? r.name, totalQty: r.totalQuantity ?? 0, totalValue: r.totalValue ?? 0 })),
        byProvince: (d.byProvince ?? []).map((r: any) => ({ name: r.provinceName ?? r.name, totalQty: r.totalQuantity ?? 0, totalValue: r.totalValue ?? 0 })),
        byProvinceCompany: (d.byProvinceCompany ?? []).map((r: any) => ({ provinceName: r.provinceName, companyName: r.companyName, totalQty: r.totalQuantity ?? 0, totalValue: r.totalValue ?? 0 })),
        byProvinceItem: (d.byProvinceItem ?? []).map((r: any) => ({ provinceName: r.provinceName, itemName: r.itemName, totalQty: r.totalQuantity ?? 0 })),
        byProvinceOther: (d.byProvinceOther ?? []).map((r: any) => ({ name: r.provinceName, totalQty: r.totalQuantity ?? 0, totalValue: r.totalValue ?? 0 })),
        byBaghdadWarehouse: (d.byBaghdadWarehouse ?? []).map((r: any) => ({ repName: r.repName, warehouseName: r.warehouseName, itemName: r.itemName, companyName: r.companyName ?? 'غير مصنّف', totalQty: r.totalQuantity ?? 0, totalValue: r.totalValue ?? 0 })),
        minDate: d.minDate ?? null,
        maxDate: d.maxDate ?? null,
        recordCount: d.recordCount ?? null,
        undatedExcluded: d.undatedExcluded ?? 0,
      });
      const cached = OVERALL_CACHE.get(cacheKey);
      if (cached) {
        // عرض فوري لآخر نتيجة، والطلب أدناه يحدّثها بلا شاشة تحميل.
        setOverallSales(cached.sales); setOverallReturns(cached.returns); setOverallRawBlocked(cached.rawBlocked);
        if (!useUserDates) { setFromDate(cached.from); setToDate(cached.to); setAutoDatesRef({ from: cached.from, to: cached.to }); }
        setLoading(false);
      } else {
        setLoading(true); setOverallSales(null); setOverallReturns(null);
      }
      const [salesRes, returnsRes] = await Promise.all([
        fetch(`/api/reports/overall?${params}&recordType=sale`,   { headers: authH() }),
        fetch(`/api/reports/overall?${params}&recordType=return`, { headers: authH() }),
      ]);
      const [salesJson, returnsJson] = await Promise.all([salesRes.json(), returnsRes.json()]);
      if (myReq !== overallReqSeq.current) return; // انطلق طلب أحدث — أهمِل هذه النتيجة
      if (!salesRes.ok) throw new Error(salesJson.message || salesJson.error || 'فشل تحميل البيانات');
      const salesData = salesJson.data ?? salesJson;
      // السيرفر يرفض الوضع الكامل على ملف محوَّل إليك — نعرض ذلك بصدق بدل
      // إبقاء الزر مضاءً وكأن القيود رُفعت.
      setOverallRawBlocked(!!salesData.rawRequested && !salesData.rawApplied);
      // Auto-populate date inputs from file's actual date range when no filter was set.
      // Use LOCAL date (not UTC slice) to avoid timezone off-by-one: Iraq is UTC+3 so
      // midnight local = 21:00 UTC previous day — slice(0,10) on UTC would give wrong date.
      const toLocalDate = (iso: string) => {
        const d = new Date(iso);
        const y = d.getFullYear();
        const m = String(d.getMonth() + 1).padStart(2, '0');
        const day = String(d.getDate()).padStart(2, '0');
        return `${y}-${m}-${day}`;
      };
      // Reflect the detected range in the inputs whenever we did NOT filter by
      // user dates, and remember it so the next run still treats it as "auto".
      const nf = salesData.minDate ? toLocalDate(salesData.minDate) : '';
      const nt = salesData.maxDate ? toLocalDate(salesData.maxDate) : '';
      if (!useUserDates) {
        setFromDate(nf); setToDate(nt);
        setAutoDatesRef({ from: nf, to: nt });
      }
      const parsedSales = parseOverall(salesData);
      const parsedReturns = returnsRes.ok ? parseOverall(returnsJson.data ?? returnsJson) : null;
      setOverallSales(parsedSales);
      setOverallReturns(parsedReturns);
      OVERALL_CACHE.set(cacheKey, { sales: parsedSales, returns: parsedReturns, rawBlocked: !!salesData.rawRequested && !salesData.rawApplied, from: nf, to: nt });
      if (OVERALL_CACHE.size > 30) OVERALL_CACHE.delete(OVERALL_CACHE.keys().next().value!);
      // رد قديم من ذاكرة السيرفر (البيانات تغيّرت بعده — heavyGetCache): يبقى معروضاً، وطلب
      // fresh ينتظر الحساب الجديد الجاري بالخلفية ويستبدل الأرقام بصمت.
      if (salesRes.headers.get('X-Heavy-Cache') === 'stale' || returnsRes.headers.get('X-Heavy-Cache') === 'stale') {
        const fh = { ...authH(), 'X-Heavy-Fresh': '1' };
        Promise.all([
          fetch(`/api/reports/overall?${params}&recordType=sale`,   { headers: fh }),
          fetch(`/api/reports/overall?${params}&recordType=return`, { headers: fh }),
        ]).then(async ([fs, fr]) => {
          if (!fs.ok) return;
          const [js, jr] = await Promise.all([fs.json(), fr.json()]);
          if (myReq !== overallReqSeq.current) return;
          const ps = parseOverall(js.data ?? js);
          const pr = fr.ok ? parseOverall(jr.data ?? jr) : null;
          setOverallSales(ps); setOverallReturns(pr);
          const prev = OVERALL_CACHE.get(cacheKey);
          if (prev) OVERALL_CACHE.set(cacheKey, { ...prev, sales: ps, returns: pr });
        }).catch(() => { /* الأرقام المعروضة تبقى */ });
      }
    } catch (err: any) { if (myReq === overallReqSeq.current) setError(err.message); }
    finally {
      if (myReq === overallReqSeq.current) setLoading(false);
      if (overallInflight.current.seq === myReq) overallInflight.current = { key: '', seq: 0 };
    }
  };

  // ── تشغيل «التحليل الشامل» تلقائياً بمجرد دخول التبويب ──────────────────
  // كان المستخدم مضطراً للضغط على «تحليل» في كل مرة رغم أن الملفات مختارة
  // مسبقاً. نُشغّله مرة واحدة لكل مجموعة ملفات (المفتاح = معرّفات الملفات)،
  // فلا يتكرر عند التنقل بين التبويبات ويعاد تلقائياً عند تغيّر الملفات.
  const overallAutoRan = useRef('');
  useEffect(() => {
    if (mode !== 'overall') return;
    // لا تُشغّل بـ activeFileIds الخام (مكتب+ميركاتو معاً) قبل أن يُحدَّد overallFileIds
    // الافتراضي (ملفات مصدر واحد فقط) في الـ effect أعلاه — وإلا تُحتسب مجموعة مختلطة.
    if (!overallFilesReady.current) return;
    // ولا قبل تحديد شريحة شركة مدير الشركة الافتراضية (أعلاه) — وإلا يُحسب أول
    // تقرير بـ«الكل» ثم تُستبدَل الشريحة لاحقاً دون إعادة التحميل تلقائياً.
    if (!overallTeamReady) return;
    if (!monthsReady || selMonth === MONTH_CUSTOM) return; // الشهر لم يُحسم بعد / مدى يدوي ينتظر «تحليل»
    const ids = overallFileIds.length > 0 ? overallFileIds : activeFileIds;
    if (ids.length === 0) return;
    // الشهر المختار جزء من المفتاح: تبديل الشريحة يجب أن يُعيد الحساب، وإلا
    // بقيت الأرقام على شهرٍ آخر بينما الشريحة تقول غيره.
    const key = `${[...ids].sort((a, b) => a - b).join(',')}|${overallTeamId ?? ''}|${selMonth}`;
    if (overallAutoRan.current === key) return;
    overallAutoRan.current = key;
    // لا «if (loading) return» هنا: كان يُعلِّم المفتاح الجديد «تمّ» ثم يتخطّاه لأن طلباً
    // أقدم جارٍ، فتبقى نتيجة ذلك الطلب القديم (ملفات/شهر مختلفان) على الشاشة تحت الشريحة
    // الجديدة بلا أي إعادة. تكرار نفس الطلب يمنعه overallInflight داخل loadOverallReport،
    // والطلب الأحدث بمعاملات مختلفة يفوز بحارس التسلسل.
    loadOverallReport();
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mode, overallFileIds.join(','), activeFileIds.join(','), overallTeamId, overallTeamReady, selMonth, monthsReady]);

  // تبديل الشهر في وضعَي «علمي»/«تجاري» يُعيد تحميل التقرير المعروض فوراً —
  // بلا هذا كان على المستخدم الضغط على «عرض» بعد كل شريحة، فيرى أرقام شهر
  // سابق تحت عنوان شهر آخر.
  const monthReloadRef = useRef<string>('');
  useEffect(() => {
    const key = `${mode}|${selMonth}`;
    if (monthReloadRef.current === '') { monthReloadRef.current = key; return; }
    if (monthReloadRef.current === key) return;
    monthReloadRef.current = key;
    if (!monthsReady || selMonth === MONTH_CUSTOM) return;
    // حتى أثناء التحميل: الشهر المحفوظ قد يُستبدل بأحدث منه قبل وصول تقريره — الطلب الأخير يفوز.
    if (repMode === 'scientific' && sciRepId && (sciReport || loading)) loadSciReport();
    if (loading) return;
    if (mode === 'commercial' && commRepId && commReport) loadCommReport();
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selMonth, mode]);

  // إعداد يغيّر الأرقام حُفظ (استبعاد المذاخر/الحجب) — الكاش رُمي على مستوى الوحدة؛ هنا
  // يُعاد جلب التقرير المعروض فوراً بدل انتظار ضغطة «عرض» أو انتهاء عمر الكاش.
  const reloadShownRef = useRef<() => void>(() => {});
  reloadShownRef.current = () => {
    if (provReportOpen && sciRepId && sciReport) loadSciReport(sciRepId, { list: provReps, liquidation: true, province: provRepProvince ?? undefined, keepView: true });
    else if (repMode === 'scientific' && sciRepId && (sciReport || loading)) loadSciReport(sciRepId, { keepView: true });
    if (mode === 'commercial' && commRepId && commReport) loadCommReport();
  };
  useEffect(() => {
    const h = () => { setRepDataGen(g => g + 1); reloadShownRef.current(); };
    window.addEventListener('report-data-changed', h);
    return () => window.removeEventListener('report-data-changed', h);
  }, []);

  // أسماء التقرير الفعلية → المساعد الصوتي (يطابق بها النطق العامي). تُحفظ لكل
  // مستخدم في localStorage كي تتوفر حتى لو لم تكن صفحة التقارير مفتوحة.
  useEffect(() => {
    if (!user?.id || (!overallSales && !sciRepsLoaded)) return;
    const key = `ai_sales_names_${user.id}`;
    let prev: any = {};
    try { prev = JSON.parse(localStorage.getItem(key) || '{}') || {}; } catch { /* ignore */ }
    const bw = overallSales?.byBaghdadWarehouse ?? [];
    const uniq = (a: string[]) => [...new Set(a.filter(Boolean))];
    const next = {
      teams:          overallTeams.length ? uniq(overallTeams.map(t => t.name)) : (prev.teams ?? []),
      // اتحاد مع المحفوظ: تحليل مصفّى بتيم/شهر واحد لا يُنسي المساعد بقية الأسماء
      companies:      uniq([...(overallSales?.byCompany.map(c => c.name) ?? []), ...(prev.companies ?? [])]).slice(0, 300),
      warehouses:     uniq([...bw.map(r => r.warehouseName), ...(prev.warehouses ?? [])]).filter(n => n !== 'غير محدد').slice(0, 300),
      commercialReps: uniq([...bw.map(r => r.repName), ...(prev.commercialReps ?? [])]).slice(0, 300),
      sciReps:        sciRepsAll.length ? uniq(sciRepsAll.map(r => r.name)) : (prev.sciReps ?? []),
    };
    try { localStorage.setItem(key, JSON.stringify(next)); } catch { /* ignore */ }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [overallSales, sciRepsAll, overallTeams, sciRepsLoaded, user?.id]);

  // ── أمر المساعد «open-sales» ─────────────────────────────────────────────
  // يصل من RepAnalysisPage عبر __aiSalesRequest (عند التركيب) أو حدث ai-open-sales.
  useEffect(() => {
    if (!aiSalesTarget) return;
    const take = () => {
      const req = (window as any).__aiSalesRequest as AiSalesReq | null;
      if (!req) return;
      (window as any).__aiSalesRequest = null;
      aiSalesPlan.current = { sciRepId: null, teamMatched: false, parts: [], warns: [] };
      setAiSalesNote(null);
      setAiSalesReq(req);
      setAiSalesStep('route');
    };
    take();
    window.addEventListener('ai-open-sales', take);
    return () => window.removeEventListener('ai-open-sales', take);
  }, [aiSalesTarget]);

  // يُطبَّق على مراحل لأن كل مرحلة تنتظر بيانات تصل بعد سابقتها:
  // route (يحتاج قائمة المندوبين/التيمات) → month (قائمة أشهر الوضع الجديد) →
  // load (تقرير العلمي؛ الشامل يحمّله تأثيره التلقائي) → tags (أسماء التقرير الفعلية).
  useEffect(() => {
    const req = aiSalesReq;
    if (!req || aiSalesStep === 'done') return;
    const plan = aiSalesPlan.current;
    const finish = () => {
      setAiSalesStep('done');
      setAiSalesNote({ parts: plan.parts, warns: plan.warns });
    };
    const ambiguous = (label: string, spoken: string, hits: string[]) => {
      if (hits.length > 1) plan.warns.push(`«${spoken}» يطابق أكثر من ${label}: ${hits.slice(0, 4).join('، ')} — تم اختيار «${hits[0]}»`);
    };
    const wantsWarehouses = req.view === 'warehouses' || !!req.warehouseName;

    if (aiSalesStep === 'route') {
      if (req.repName && !wantsWarehouses && !sciRepsLoaded) return;

      const sciHits = req.repName && !wantsWarehouses ? aiMatchNames(req.repName, sciReps.map(r => r.name)) : [];
      const sciRep = sciHits.length ? sciReps.find(r => r.name === sciHits[0]) : undefined;
      if (sciRep) {
        ambiguous('مندوب', req.repName!, sciHits);
        plan.sciRepId = String(sciRep.id);
        plan.parts.push(`المندوب العلمي: ${sciRep.name}`);
        autoLoaded.current = true; // لا يسبقنا التحميل التلقائي بمندوب آخر
        setMode('scientific'); setError(''); setSciReport(null); setSciReturnsReport(null);
        setSciRepId(String(sciRep.id));
        if (req.company) plan.warns.push(`تقرير المندوب العلمي لا يُصفّى بالشركة — تجاهلنا «${req.company}»`);
      } else {
        // الشامل: ننتظر التيمات وشريحة مدير الشركة الافتراضية كي لا نُطغى عليها بعدنا
        if (!overallTeamsLoaded || !overallTeamReady) return;
        if (mode !== 'overall') {
          setMode('overall'); setError(''); setOverallSales(null); setOverallReturns(null); setShowOverallTargets(false);
          overallAutoRan.current = ''; // البيانات مُسحت — اسمح للتحميل التلقائي بالعمل من جديد
        }
        setOverallSelectedTags([]); setOverallSearch(''); setBaghdadRepFilter(null); setBaghdadWarehouseFilter(null);
        if (req.company) {
          const teamNames = overallTeams.flatMap(t => [t.name, t.managerName]);
          let hits = aiMatchNames(req.company, teamNames);
          if (!hits.length && req.companyLatin) hits = aiMatchNames(req.companyLatin, teamNames);
          const team = hits.length ? overallTeams.find(t => t.name === hits[0] || t.managerName === hits[0]) : undefined;
          if (team) {
            plan.teamMatched = true;
            plan.parts.push(`الشركة: ${team.name}`);
            setOverallTeamId(team.managerId);
          }
        }
        if (wantsWarehouses || req.repName) { setOverallTab('baghdadWarehouse'); plan.parts.push('مذاخر بغداد'); }
        else if (req.view === 'area' || req.view === 'item' || req.view === 'company' || req.view === 'province') setOverallTab(req.view);
        else if (req.company) setOverallTab(plan.teamMatched ? 'company' : 'item');
      }
      if (req.reportView === 'sales' || req.reportView === 'returns' || req.reportView === 'net') {
        setReportView(req.reportView);
        plan.parts.push(req.reportView === 'returns' ? 'الإرجاعات' : req.reportView === 'net' ? 'الصافي' : 'المبيع');
      }
      setAiSalesStep('month');
      return;
    }

    if (aiSalesStep === 'month') {
      if (!monthsReady) return;
      const p = req.period;
      if (p) {
        const now = new Date();
        const ym = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
        const target = p === 'this_month' ? ym(now)
          : p === 'last_month' ? ym(new Date(now.getFullYear(), now.getMonth() - 1, 1))
          : p === 'all' ? 'all'
          : /^\d{4}-\d{2}$/.test(p) ? p : null;
        if (target === 'all') { monthsState.setMonth('all'); plan.parts.push('كل الأشهر'); }
        else if (target && monthsState.months.some(m => m.ym === target)) {
          monthsState.setMonth(target);
          plan.parts.push(monthsState.months.find(m => m.ym === target)?.label ?? target);
        } else if (target) plan.warns.push(`لا توجد بيانات لشهر ${target} — بقي الشهر المعروض`);
      }
      setAiSalesStep('load');
      return;
    }

    if (aiSalesStep === 'load') {
      if (plan.sciRepId) {
        setReportView(v => (req.reportView ? v : getDefaultReportView()));
        loadSciReport(plan.sciRepId);
        finish();
        return;
      }
      // تحميل صريح بالشريحة والشهر المحسومَين: التشغيل التلقائي قد يكون انطلق
      // بقيم وسطية (تبديل الوضع ثم الشهر) ثم يتخطى الأحدث لأن طلباً جارياً —
      // حارس التسلسل في loadOverallReport يضمن فوز هذا الطلب الأخير.
      if ((overallFileIds.length > 0 ? overallFileIds : activeFileIds).length === 0) {
        plan.warns.push('لا توجد ملفات مبيعات مفعّلة — فعّل ملفاً من «رفع الملفات» أولاً');
        finish();
        return;
      }
      if (!overallFilesReady.current) return;
      if (selMonth !== MONTH_CUSTOM) loadOverallReport(overallTeamId);
      setAiSalesStep('tags');
      return;
    }

    if (aiSalesStep === 'tags') {
      if (loading) return;
      if (!overallSales) { if (error) finish(); return; }
      const tags: { name: string; type: 'item' | 'area' | 'company' }[] = [];
      if (req.company && !plan.teamMatched) {
        const names = overallSales.byCompany.map(c => c.name);
        let hits = aiMatchNames(req.company, names);
        if (!hits.length && req.companyLatin) hits = aiMatchNames(req.companyLatin, names);
        if (hits.length) { ambiguous('شركة', req.company, hits); tags.push({ name: hits[0], type: 'company' }); plan.parts.push(`الشركة: ${hits[0]}`); }
        else plan.warns.push(`ما لگيت شركة باسم «${req.company}» ضمن الملفات المفعّلة`);
      }
      if (req.itemName) {
        const hits = aiMatchNames(req.itemName, [...overallSales.byItem.map(i => i.name), ...(overallReturns?.byItem ?? []).map(i => i.name)]);
        if (hits.length) { ambiguous('ايتم', req.itemName, hits); tags.push({ name: hits[0], type: 'item' }); plan.parts.push(`الايتم: ${hits[0]}`); }
        else plan.warns.push(`ما لگيت ايتم باسم «${req.itemName}»`);
      }
      if (req.areaName) {
        const hits = aiMatchNames(req.areaName, overallSales.byArea.map(a => a.name));
        if (hits.length) { ambiguous('منطقة', req.areaName, hits); tags.push({ name: hits[0], type: 'area' }); plan.parts.push(`المنطقة: ${hits[0]}`); }
        else plan.warns.push(`ما لگيت منطقة باسم «${req.areaName}»`);
      }
      if (tags.length) setOverallSelectedTags(tags);
      if (req.repName) {
        const repNames = [...(overallSales.byBaghdadWarehouse ?? []), ...(overallReturns?.byBaghdadWarehouse ?? [])].map(r => r.repName);
        const hits = aiMatchNames(req.repName, repNames);
        if (hits.length) { ambiguous('مندوب', req.repName, hits); setBaghdadRepFilter(hits[0]); plan.parts.push(`المندوب: ${hits[0]}`); }
        else plan.warns.push(`ما لگيت مندوب باسم «${req.repName}» لا بالمندوبين العلميين ولا بمبيعات مذاخر بغداد`);
      }
      if (req.warehouseName) {
        const whNames = [...(overallSales.byBaghdadWarehouse ?? []), ...(overallReturns?.byBaghdadWarehouse ?? [])].map(r => r.warehouseName);
        // «مذخر الناقوس» و«الناقوس» نفس الشيء — نجرّب الاسم كما هو ثم بلا كلمة مذخر
        let hits = aiMatchNames(req.warehouseName, whNames);
        if (!hits.length) hits = aiMatchNames(req.warehouseName.replace(/^\s*(مذخر|مذاخر|المذخر)\s+/, ''), whNames);
        if (hits.length) { ambiguous('مذخر', req.warehouseName, hits); setBaghdadWarehouseFilter(hits[0]); plan.parts.push(`المذخر: ${hits[0]}`); }
        else plan.warns.push(`ما لگيت مذخر باسم «${req.warehouseName}» بمبيعات مذاخر بغداد للفترة المعروضة`);
      }
      finish();
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [aiSalesReq, aiSalesStep, sciRepsLoaded, overallTeamsLoaded, overallTeamReady, monthsReady, loading, overallSales, error, overallFileIds.join(',')]);

  const fmt = (n: number) => Math.round(n || 0).toLocaleString('ar-IQ-u-nu-latn');

  // Load targets for a rep + derive period from fromDate or current month
  // شهر التارگت = شريحة الشهر المختارة، وإلا بداية الفترة، وإلا الشهر الحالي.
  const targetPeriod = () => {
    const m = /^(\d{4})-(\d{2})(?:@\d+)?$/.exec(selMonth || '');
    if (m) return { year: Number(m[1]), month: Number(m[2]) };
    const refDate = fromDate ? new Date(fromDate) : new Date();
    return { year: refDate.getFullYear(), month: refDate.getMonth() + 1 };
  };
  // teamFallback: تيم ليدر بلا تارگت ⇒ الخادم يعيد مجموع تارگتات مندوبيه.
  const fetchCompareTargets = async (repType: 'scientific' | 'commercial', repId: string) => {
    const { month, year } = targetPeriod();
    const qs = new URLSearchParams({ repType, repId, month: String(month), year: String(year) });
    if (repType === 'scientific') qs.set('teamFallback', '1');
    const res = await fetch(`/api/targets?${qs}`, { headers: authH() });
    const json = await res.json();
    const rows: { itemId: number; itemName: string; target: number }[] = (json.data ?? []).map((t: any) => ({
      itemId: t.itemId,
      itemName: t.item?.name ?? '—',
      target: t.target ?? 0,
    }));
    return { rows, teamMembers: (json.teamFallback?.members as number | undefined) ?? null, month, year };
  };
  const loadTargetsForRep = async (repType: 'scientific' | 'commercial', repId: string) => {
    if (!repId || isGroupId(repId)) { setTargetData([]); setTargetTeamMembers(null); return; }
    setTargetsLoading(true);
    try {
      const { rows, teamMembers } = await fetchCompareTargets(repType, repId);
      setTargetData(rows);
      setTargetTeamMembers(teamMembers);
    } finally {
      setTargetsLoading(false);
    }
  };

  // صفوف جدول المقارنة لمندوب واحد (نفس قواعد الجدول المعروض: «إخفاء الفارغة» + إجمالي الايتمات ذات التارگت فقط).
  const targetCompareAoa = (rows: { itemId: number; itemName: string; target: number }[], net: Map<number, number>, hideEmpty: boolean) => {
    const header = ['المادة', 'التارگت', 'صافي الكمية', 'نسبة التحقق'];
    const body = rows
      .filter(r => !hideEmpty || r.target > 0 || (net.get(r.itemId) ?? 0) !== 0)
      .map(r => {
        const q = net.get(r.itemId) ?? 0;
        return [r.itemName, r.target, q, r.target > 0 ? Math.round((q / r.target) * 100) / 100 : ''];
      });
    const targeted = rows.filter(r => r.target > 0);
    const tT = targeted.reduce((s, r) => s + r.target, 0);
    const tN = targeted.reduce((s, r) => s + (net.get(r.itemId) ?? 0), 0);
    const aoa: any[][] = [header, ...body, ['الإجمالي', tT, tN, tT > 0 ? Math.round((tN / tT) * 100) / 100 : '']];
    return { aoa, totalTarget: tT, totalNet: tN };
  };
  const targetSheet = (aoa: any[][]) => {
    const ws = XLSX.utils.aoa_to_sheet(aoa);
    styleSheet(ws, aoa, [40, 12, 14, 13]);
    for (let r = 1; r < aoa.length; r++) {
      applyNumFmt(ws, XLSX.utils.encode_cell({ r, c: 1 }));
      applyNumFmt(ws, XLSX.utils.encode_cell({ r, c: 2 }));
      applyNumFmt(ws, XLSX.utils.encode_cell({ r, c: 3 }), '0%');
    }
    const last = aoa.length - 1;
    for (let c = 0; c < 4; c++) {
      const a = XLSX.utils.encode_cell({ r: last, c });
      if (ws[a]) ws[a].s = { ...ws[a].s, font: { bold: true, sz: 11, color: { rgb: 'FF065F46' } }, fill: { patternType: 'solid', fgColor: { rgb: 'FFF0FDF4' } } };
    }
    ws['!views'] = [{ RTL: true }];
    return ws;
  };
  const targetFileStamp = () => { const { month, year } = targetPeriod(); return `${year}-${String(month).padStart(2, '0')}`; };

  // إكسل المندوب المختار — نفس ما يظهر في الجدول.
  const exportRepTargetsExcel = (repName: string, net: Map<number, number>) => {
    const { aoa } = targetCompareAoa(targetData, net, hideEmptyTargetRows);
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, targetSheet(aoa), sanitizeSheetName(repName || 'المندوب'));
    XLSX.writeFile(wb, `تارگت-${repName || 'مندوب'}_${targetFileStamp()}.xlsx`.replace(/[\\/:*?"<>|]/g, '-'));
  };

  // إكسل واحد: شيت ملخص + شيت لكل مندوب في القائمة (نفس تقرير الشاشة لكل مندوب + تارگته).
  const exportAllRepsTargetsExcel = async () => {
    if (targetExportBusy) return;
    const reps = sciRepsOrdered;
    if (!reps.length) return;
    setTargetExportBusy(`0/${reps.length}`);
    try {
      const results: ({ rep: Rep; rows: { itemId: number; itemName: string; target: number }[]; net: Map<number, number>; teamMembers: number | null } | null)[] = new Array(reps.length).fill(null);
      let next = 0, done = 0;
      const worker = async () => {
        while (next < reps.length) {
          const i = next++;
          const rep = reps[i];
          try {
            const tg = await fetchCompareTargets('scientific', String(rep.id));
            if (tg.rows.some(r => r.target > 0)) {
              const req = sciReportReq(String(rep.id), { list: sciReps });
              const pair = req ? await fetchReportPair(SCI_REPORT_CACHE, req.key, req.base, authH(), parseSciReport, t.reports.errLoad) : null;
              const net = buildTargetActuals(tg.rows, pair?.sales?.byItem ?? [], pair?.returns?.byItem ?? []);
              results[i] = { rep, rows: tg.rows, net, teamMembers: tg.teamMembers };
            }
          } catch { /* مندوب فشل جلبه يُتخطّى ولا يُسقط الملف كله */ }
          setTargetExportBusy(`${++done}/${reps.length}`);
        }
      };
      await Promise.all([worker(), worker(), worker()]);
      const ok = results.filter(Boolean) as NonNullable<typeof results[number]>[];
      if (!ok.length) { setError('لا يوجد تارگت مسجل لأي مندوب في هذا الشهر'); return; }
      const wb = XLSX.utils.book_new();
      const summary: any[][] = [['المندوب', 'التارگت', 'صافي الكمية', 'نسبة التحقق', 'ملاحظة']];
      const sheets: { name: string; ws: XLSX.WorkSheet }[] = [];
      const used = new Set<string>(['ملخص']);
      for (const r of ok) {
        const { aoa, totalTarget, totalNet } = targetCompareAoa(r.rows, r.net, hideEmptyTargetRows);
        summary.push([r.rep.name, totalTarget, totalNet, totalTarget > 0 ? Math.round((totalNet / totalTarget) * 100) / 100 : '',
          r.teamMembers ? `تارگت الفريق (${r.teamMembers} مندوب)` : '']);
        let name = sanitizeSheetName(r.rep.name);
        for (let k = 2; used.has(name); k++) name = sanitizeSheetName(`${r.rep.name.slice(0, 26)} (${k})`);
        used.add(name);
        sheets.push({ name, ws: targetSheet(aoa) });
      }
      const sumWs = XLSX.utils.aoa_to_sheet(summary);
      styleSheet(sumWs, summary, [30, 12, 14, 13, 24]);
      for (let r = 1; r < summary.length; r++) {
        applyNumFmt(sumWs, XLSX.utils.encode_cell({ r, c: 1 }));
        applyNumFmt(sumWs, XLSX.utils.encode_cell({ r, c: 2 }));
        applyNumFmt(sumWs, XLSX.utils.encode_cell({ r, c: 3 }), '0%');
      }
      sumWs['!views'] = [{ RTL: true }];
      XLSX.utils.book_append_sheet(wb, sumWs, 'ملخص');
      sheets.forEach(s => XLSX.utils.book_append_sheet(wb, s.ws, s.name));
      XLSX.writeFile(wb, `تارگت-كل-المندوبين_${targetFileStamp()}.xlsx`);
    } finally {
      setTargetExportBusy(null);
    }
  };
  const fmtSigned = (n: number) => (n >= 0 ? '+' : '') + fmt(n);

  // Currency-aware value formatting
  // IQD file → USD display: divide by rate
  // USD file → IQD display: multiply by rate
  // same currency: no change
  const convertVal = (n: number) => {
    const v = n || 0;
    if (fileSourceCurrency === 'IQD' && fileCurrencyMode === 'USD') return v / fileExchangeRate;
    if (fileSourceCurrency === 'USD' && fileCurrencyMode === 'IQD') return v * fileExchangeRate;
    return v;
  };
  // Per-row currency conversion for raw sale exports — when several active files are
  // mixed (some USD, some IQD), each sale must convert using its OWN source file's
  // currency/rate rather than the single globally-detected fileSourceCurrency above.
  const convertSaleVal = (s: any, n: number) => {
    const v = n || 0;
    const srcCurrency = s?.uploadedFile?.detectedCurrency || fileSourceCurrency;
    const rate        = s?.uploadedFile?.exchangeRate || fileExchangeRate;
    if (srcCurrency === 'IQD' && fileCurrencyMode === 'USD') return v / rate;
    if (srcCurrency === 'USD' && fileCurrencyMode === 'IQD') return v * rate;
    return v;
  };
  const fmtVal = (n: number) => {
    const v = convertVal(n || 0);
    return fileCurrencyMode === 'USD'
      ? Math.round(v).toLocaleString('en-US')
      : Math.round(v).toLocaleString('ar-IQ-u-nu-latn');
  };
  const fmtValSigned = (n: number) => n >= 0 ? `+${fmtVal(Math.abs(n))}` : `-${fmtVal(Math.abs(n))}`;
  // Group an ALREADY-currency-converted integer with thousands separators (commas) so
  // large «الملخص» figures (millions) read clearly. Currency-agnostic — adds commas only,
  // no further conversion (the value was already converted per-row via convertSaleVal).
  const fmtThousands = (n: number) => Math.round(n || 0).toLocaleString('en-US');
  const currColHeader  = fileCurrencyMode === 'USD' ? `القيمة ($)` : t.reports.colValDinar;
  const currStatTotal  = fileCurrencyMode === 'USD' ? `إجمالي القيمة ($)` : t.reports.statTotalVal;
  const currStatNet    = fileCurrencyMode === 'USD' ? `صافي القيمة ($)` : t.reports.statNetVal;

  /* ─── Net breakdown table ─── */
  const renderNetTable = (sales: BreakdownRow[], returns: BreakdownRow[], nameLabel: string, hideQtyCols = false, forceMode?: 'qty' | 'value' | 'both', excludedKeys?: Set<string>, onToggleKey?: (key: string) => void, rowType?: 'area' | 'item' | 'rep') => {
    const hasRep = sales.some(r => r.repName) || returns.some(r => r.repName);
    const rowKey = (r: BreakdownRow) => hasRep ? `${normReportName(r.name)}||${r.repName ?? ''}` : normReportName(r.name);
    const salesMap  = Object.fromEntries(sales.map(r => [rowKey(r), r]));
    const retMap    = Object.fromEntries(returns.map(r => [rowKey(r), r]));
    const allKeys = [...new Set([...sales.map(rowKey), ...returns.map(rowKey)])].filter(key => {
      const s = salesMap[key]  ?? { totalQty: 0, totalValue: 0 };
      const r = retMap[key]    ?? { totalQty: 0, totalValue: 0 };
      return s.totalQty !== 0 || s.totalValue !== 0 || r.totalQty !== 0 || r.totalValue !== 0;
    });
    const activeKeys = excludedKeys ? allKeys.filter(k => !excludedKeys.has(k)) : allKeys;
    const effShowQty = forceMode ? (forceMode === 'qty' || forceMode === 'both') : !hideQtyCols;
    const effShowVal = forceMode ? (forceMode === 'value' || forceMode === 'both') : hideQtyCols;
    const colSpanEmpty = (hasRep ? 3 : 2) + 3;

    // ── PharmacyNet-style table styles ──────────────────────
    const thStyle: React.CSSProperties = {
      padding: isMobile ? '7px 6px' : '10px 14px',
      textAlign: 'center', fontWeight: 700,
      fontSize: isMobile ? 11 : 13,
      whiteSpace: 'nowrap', verticalAlign: 'middle',
      borderLeft: '1px solid rgba(255,255,255,.15)',
      color: '#fff',
    };
    const tdStyle: React.CSSProperties = {
      padding: isMobile ? '6px 5px' : '8px 14px',
      textAlign: 'center', fontSize: isMobile ? 11 : 13,
      verticalAlign: 'middle', borderBottom: '1px solid #f1f5f9',
    };
    const tdNameStyle: React.CSSProperties = {
      padding: isMobile ? '6px 5px' : '8px 14px',
      textAlign: 'right', fontSize: isMobile ? 11 : 13,
      fontWeight: 600, verticalAlign: 'middle',
      borderBottom: '1px solid #f1f5f9',
      wordBreak: 'break-word', whiteSpace: isMobile ? 'normal' : 'nowrap',
    };

    return (
      <div style={{ background: '#fff', border: '1px solid #e2e8f0', borderRadius: 10, overflow: 'hidden', marginTop: 4, boxShadow: '0 1px 4px rgba(0,0,0,.05)' }}>
        <div style={{ overflowX: 'auto' }}>
          <table style={{ width: '100%', borderCollapse: 'collapse', tableLayout: isMobile ? 'fixed' : 'auto' }}>
            <colgroup>
              <col style={{ width: isMobile ? 26 : 40 }} />
              <col />
              {hasRep && <col style={{ width: isMobile ? 52 : undefined }} />}
              {effShowQty && <col style={{ width: isMobile ? 46 : undefined }} />}
              {effShowVal && <col style={{ width: isMobile ? 60 : undefined }} />}
              {effShowQty && <col style={{ width: isMobile ? 46 : undefined }} />}
              {effShowVal && <col style={{ width: isMobile ? 60 : undefined }} />}
              {effShowQty && <col style={{ width: isMobile ? 50 : undefined }} />}
              {effShowVal && <col style={{ width: isMobile ? 60 : undefined }} />}
            </colgroup>
            <thead>
              <tr style={{ background: '#1e40af' }}>
                <th style={{ ...thStyle, textAlign: 'center', width: isMobile ? 26 : 40 }}>#</th>
                <th style={{ ...thStyle, textAlign: 'right' }}>{nameLabel}</th>
                {hasRep && <th style={thStyle}><Icon name="person" size={13} /></th>}
                {effShowQty && (
                  <th style={thStyle} title={t.reports.colSalesQty}>
                    <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 1 }}>
                      <Icon name="uploadSales" size={14} />
                      {!isMobile && <span style={{ fontSize: 10, opacity: .85, fontWeight: 500 }}>مبيعات</span>}
                    </div>
                  </th>
                )}
                {effShowVal && (
                  <th style={thStyle} title={t.reports.colSalesVal}>
                    <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 1 }}>
                      <Icon name="money" size={14} />
                      {!isMobile && <span style={{ fontSize: 10, opacity: .85, fontWeight: 500 }}>قيمة البيع</span>}
                    </div>
                  </th>
                )}
                {effShowQty && (
                  <th style={thStyle} title={t.reports.colRetQty}>
                    <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 1 }}>
                      <Icon name="uploadReturns" size={14} />
                      {!isMobile && <span style={{ fontSize: 10, opacity: .85, fontWeight: 500 }}>ارجاع</span>}
                    </div>
                  </th>
                )}
                {effShowVal && (
                  <th style={thStyle} title={t.reports.colRetVal}>
                    <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 1 }}>
                      <Icon name="money" size={14} />
                      {!isMobile && <span style={{ fontSize: 10, opacity: .85, fontWeight: 500 }}>قيمة الارجاع</span>}
                    </div>
                  </th>
                )}
                {effShowQty && (
                  <th style={{ ...thStyle, background: 'rgba(255,255,255,.12)' }} title={t.reports.colNetQty}>
                    <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 1 }}>
                      <Icon name="checkCircle" size={14} />
                      {!isMobile && <span style={{ fontSize: 10, opacity: .85, fontWeight: 500 }}>صافي</span>}
                    </div>
                  </th>
                )}
                {effShowVal && (
                  <th style={{ ...thStyle, background: 'rgba(255,255,255,.12)' }} title={t.reports.colNetVal}>
                    <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 1 }}>
                      <Icon name="netBalance" size={14} />
                      {!isMobile && <span style={{ fontSize: 10, opacity: .85, fontWeight: 500 }}>صافي القيمة</span>}
                    </div>
                  </th>
                )}
              </tr>
            </thead>
            <tbody>
              {allKeys.map((key, i) => {
                const s = salesMap[key]  ?? { totalQty: 0, totalValue: 0 };
                const r = retMap[key]    ?? { totalQty: 0, totalValue: 0 };
                const row = salesMap[key] ?? retMap[key];
                const netQty = s.totalQty - r.totalQty;
                const netVal = s.totalValue - r.totalValue;
                const isExcluded = excludedKeys?.has(key) ?? false;
                const rowBg = i % 2 === 0 ? '#fff' : '#f9fafb';
                return (
                  <tr key={key}
                    style={{ background: rowBg, opacity: isExcluded ? 0.35 : 1, transition: 'background .1s, opacity 0.2s', cursor: onToggleKey ? 'pointer' : 'default' }}
                    onMouseEnter={e => !isExcluded && ((e.currentTarget as HTMLElement).style.background = '#eff6ff')}
                    onMouseLeave={e => ((e.currentTarget as HTMLElement).style.background = rowBg)}
                  >
                    <td style={{ ...tdStyle, color: isExcluded ? '#ef4444' : '#94a3b8', userSelect: 'none', fontWeight: isExcluded ? 700 : 400 }}
                      onClick={() => onToggleKey?.(key)}
                      title={isExcluded ? 'انقر لإعادة التضمين' : onToggleKey ? 'انقر للاستبعاد' : undefined}>
                      {isExcluded ? <Icon name="close" size={11} /> : i + 1}
                    </td>
                    <td style={{ ...tdNameStyle, textDecoration: isExcluded ? 'line-through' : 'none', color: isExcluded ? '#94a3b8' : '#1e293b' }}>{row.name}</td>
                    {hasRep && <td style={{ ...tdStyle, color: '#374151', fontWeight: 600 }}>{row.repName ?? '—'}</td>}
                    {effShowQty && <td style={{ ...tdStyle, color: '#1d4ed8', fontWeight: 600 }}>{fmt(s.totalQty)}</td>}
                    {effShowVal && <td style={{ ...tdStyle, color: '#92400e' }}>{fmtVal(s.totalValue)}</td>}
                    {effShowQty && <td style={{ ...tdStyle, color: '#dc2626', fontWeight: 600 }}>{fmt(r.totalQty)}</td>}
                    {effShowVal && <td style={{ ...tdStyle, color: '#92400e' }}>{fmtVal(r.totalValue)}</td>}
                    {effShowQty && (
                      <td style={{ ...tdStyle, fontWeight: 700, color: netQty >= 0 ? '#065f46' : '#991b1b' }}>
                        <span style={{ background: netQty >= 0 ? '#ecfdf5' : '#fef2f2', color: netQty >= 0 ? '#065f46' : '#991b1b', borderRadius: 5, padding: '2px 8px', fontSize: isMobile ? 10 : 12, fontWeight: 800 }}>
                          {fmtSigned(netQty)}
                        </span>
                      </td>
                    )}
                    {effShowVal && (
                      <td style={{ ...tdStyle, fontWeight: 700 }}>
                        <span style={{ background: netVal >= 0 ? '#ecfdf5' : '#fef2f2', color: netVal >= 0 ? '#065f46' : '#991b1b', borderRadius: 5, padding: '2px 8px', fontSize: isMobile ? 10 : 12, fontWeight: 800 }}>
                          {fmtValSigned(netVal)}
                        </span>
                      </td>
                    )}
                  </tr>
                );
              })}
              {allKeys.length === 0 && (
                <tr><td colSpan={colSpanEmpty} style={{ textAlign: 'center', padding: 40, color: '#94a3b8', fontSize: 13 }}>{t.reports.noDataTable}</td></tr>
              )}
            </tbody>
            {allKeys.length > 0 && (() => {
              const activeSales   = sales.filter(r => activeKeys.includes(rowKey(r)));
              const activeReturns = returns.filter(r => activeKeys.includes(rowKey(r)));
              const totSalesQty = activeSales.reduce((s, r) => s + r.totalQty, 0);
              const totSalesVal = activeSales.reduce((s, r) => s + r.totalValue, 0);
              const totRetQty   = activeReturns.reduce((s, r) => s + r.totalQty, 0);
              const totRetVal   = activeReturns.reduce((s, r) => s + r.totalValue, 0);
              const excludedCount = excludedKeys ? allKeys.filter(k => excludedKeys.has(k)).length : 0;
              const tNetQty = totSalesQty - totRetQty;
              const tNetVal = totSalesVal - totRetVal;
              const ftd: React.CSSProperties = { padding: isMobile ? '7px 5px' : '10px 14px', textAlign: 'center', fontSize: isMobile ? 11 : 13, fontWeight: 800 };
              return (
                <tfoot>
                  <tr style={{ background: '#f0fdf4', borderTop: '2px solid #bbf7d0' }}>
                    <td style={ftd}></td>
                    <td style={{ ...ftd, textAlign: 'right', color: '#065f46' }}>
                      {t.reports.totalLabel}
                      {excludedCount > 0 && <span style={{ fontSize: 10, fontWeight: 400, color: '#ef4444', marginRight: 4 }}>({excludedCount} مستبعد)</span>}
                    </td>
                    {hasRep && <td></td>}
                    {effShowQty && <td style={{ ...ftd, color: '#1d4ed8' }}>{fmt(totSalesQty)}</td>}
                    {effShowVal && <td style={{ ...ftd, color: '#92400e' }}>{fmtVal(totSalesVal)}</td>}
                    {effShowQty && <td style={{ ...ftd, color: '#dc2626' }}>{fmt(totRetQty)}</td>}
                    {effShowVal && <td style={{ ...ftd, color: '#92400e' }}>{fmtVal(totRetVal)}</td>}
                    {effShowQty && <td style={{ ...ftd, color: tNetQty >= 0 ? '#065f46' : '#991b1b' }}>{fmtSigned(tNetQty)}</td>}
                    {effShowVal && <td style={{ ...ftd, color: tNetVal >= 0 ? '#065f46' : '#991b1b' }}>{fmtValSigned(tNetVal)}</td>}
                  </tr>
                </tfoot>
              );
            })()}
          </table>
        </div>
      </div>
    );
  };

  /* ─── كبسولة الأدوات الموحّدة: تصدير | Excel | كمية/قيمة | $ ↔ د.ع ───────────
     كل أدوات «عرض/إخراج النتائج» بتصميم واحد وفي مكان واحد. تبديل العملة هنا
     للعرض في هذه الجلسة فقط: يغيّر fileCurrencyMode محلياً ولا يلمس
     currencyMode الملف المحفوظ (ذلك من صفحة رفع الملفات). */
  const renderToolsCapsule = (o: {
    withExport?: boolean;
    align?: 'flex-start' | 'flex-end' | 'center';
    viewMode: 'qty' | 'value';
    setViewMode: (f: (v: 'qty' | 'value') => 'qty' | 'value') => void;
  }) => {
    const seg: React.CSSProperties = {
      display: 'inline-flex', alignItems: 'center', gap: 4, padding: '0 9px', height: '100%',
      border: 'none', background: 'transparent', fontSize: 11.5, fontWeight: 600, cursor: 'pointer', whiteSpace: 'nowrap',
    };
    const sep = <span style={{ width: 1, alignSelf: 'stretch', background: '#e2e8f0' }} />;
    const showExport = o.withExport && user?.role !== 'scientific_rep';
    const isUsd = fileCurrencyMode === 'USD';
    const busyRow = rowPreviewKey === '__top__';
    // Excel واحد: «المعروض» (كل صفوف المندوب/المجموعة) + «تصدير عدة مندوبين». خيار واحد متاح ← يعمل مباشرة.
    const excelActions = [
      ...(o.withExport ? [{ key: 'row', label: '📄 بيانات المعروض', run: () => fetchRowPreview('__top__', 'area') }] : []),
      ...(showExport ? [{ key: 'multi', label: '📦 تصدير عدة مندوبين', run: () => setShowExportModal(true) }] : []),
    ];
    const menuItem: React.CSSProperties = { display: 'block', width: '100%', textAlign: 'right', padding: '7px 12px', border: 'none', background: 'transparent', fontSize: 12, cursor: 'pointer', whiteSpace: 'nowrap', fontFamily: 'inherit', color: '#334155' };
    return (
      <div style={{ position: 'relative', display: 'inline-flex', alignSelf: o.align ?? 'flex-end', flexShrink: 0 }}>
      <div style={{ display: 'inline-flex', alignItems: 'center', height: 28, border: '1px solid #cbd5e1', borderRadius: 999, background: '#fff', overflow: 'hidden' }}>
        {excelActions.length > 0 && (
          <>
            <button
              title={excelActions.length > 1 ? 'Excel — بيانات المعروض أو تصدير عدة مندوبين' : 'فتح كامل البيانات في Excel'}
              disabled={busyRow || exporting}
              onClick={() => excelActions.length === 1 ? excelActions[0].run() : setExcelMenuOpen(v => !v)}
              style={{ ...seg, color: 'var(--c-purple)', opacity: busyRow || exporting ? 0.6 : 1, cursor: busyRow || exporting ? 'wait' : 'pointer' }}>
              <Icon name={busyRow || exporting ? 'loading' : 'excel'} size={12} className={busyRow || exporting ? 'icon-spin' : undefined} /> Excel{excelActions.length > 1 ? ' ▾' : ''}
            </button>
            {sep}
          </>
        )}
        <button
          onClick={() => o.setViewMode(v => v === 'qty' ? 'value' : 'qty')}
          title={o.viewMode === 'qty' ? 'يعرض الكمية — اضغط لعرض القيمة' : 'يعرض القيمة — اضغط لعرض الكمية'}
          style={{ ...seg, color: o.viewMode === 'qty' ? '#1e40af' : '#b45309', background: o.viewMode === 'qty' ? '#eff6ff' : '#fffbeb' }}>
          {o.viewMode === 'qty' ? <><Icon name="count" size={12} /> كمية</> : <><Icon name="money" size={12} /> قيمة</>}
        </button>
        {sep}
        <button
          onClick={() => setFileCurrencyMode(m => m === 'USD' ? 'IQD' : 'USD')}
          title={isUsd ? 'العرض بالدولار — اضغط للتحويل إلى الدينار (لهذه الجلسة فقط، عملة الملف لا تتغير)' : 'العرض بالدينار — اضغط للتحويل إلى الدولار (لهذه الجلسة فقط، عملة الملف لا تتغير)'}
          style={{ ...seg, color: isUsd ? '#15803d' : '#0f172a', fontWeight: 800, minWidth: 56, justifyContent: 'center' }}>
          {isUsd ? '$ USD' : 'د.ع IQD'}
        </button>
      </div>
      {excelMenuOpen && excelActions.length > 1 && (
        <>
          <div onClick={() => setExcelMenuOpen(false)} style={{ position: 'fixed', inset: 0, zIndex: 40 }} />
          <div style={{ position: 'absolute', top: 'calc(100% + 4px)', right: 0, zIndex: 41, background: '#fff', border: '1px solid #e2e8f0', borderRadius: 10, boxShadow: '0 6px 20px rgba(15,23,42,.12)', padding: 4, minWidth: 170 }}>
            {excelActions.map(a => (
              <button key={a.key} type="button" style={menuItem}
                onMouseEnter={e => (e.currentTarget.style.background = '#f1f5f9')}
                onMouseLeave={e => (e.currentTarget.style.background = 'transparent')}
                onClick={() => { setExcelMenuOpen(false); a.run(); }}>{a.label}</button>
            ))}
          </div>
        </>
      )}
      </div>
    );
  };

  /* ─── Report view toggle ─── */
  const renderViewToggle = (hasSales: boolean, hasReturns: boolean, withTools = true) => (
    <div style={{ display: 'flex', gap: 10, margin: '16px 0 0', flexWrap: 'wrap', alignItems: 'flex-end', width: '100%', justifyContent: 'space-between' }}>
    <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', alignItems: 'flex-end' }}>
      {[
        { key: 'sales'   as ReportView, icon: 'uploadSales' as const,   label: t.reports.colSalesQty, bg: 'var(--c-accent)',  glow: 'rgba(26,86,219,0.27)',  border: 'var(--c-accent)' },
        { key: 'returns' as ReportView, icon: 'uploadReturns' as const, label: t.reports.colRetQty,  bg: 'var(--c-danger)',  glow: 'rgba(220,38,38,0.27)',  border: 'var(--c-danger)' },
        { key: 'net'     as ReportView, icon: 'netBalance' as const,    label: t.reports.viewNet,     bg: 'var(--c-success)', glow: 'rgba(13,159,110,0.27)', border: 'var(--c-success)' },
      ].map(({ key, icon, label, bg, glow, border }) => {
        const isActive = reportView === key;
        const isDisabled = key === 'returns' && !hasReturns;
        return (
          <button
            key={key}
            onClick={() => setReportView(key)}
            disabled={isDisabled}
            title={label + (isDisabled ? ' — لا يوجد بيانات ارجاعات' : '')}
            style={{
              display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 2,
              padding: isActive ? '10px 16px 8px' : '7px 12px 6px',
              borderRadius: 12,
              border: isActive ? `2.5px solid ${border}` : '2.5px solid transparent',
              cursor: isDisabled ? 'not-allowed' : 'pointer',
              background: isActive ? bg : 'var(--c-bg)',
              color: isActive ? '#fff' : 'var(--c-text-secondary)',
              opacity: isDisabled ? 0.4 : 1,
              boxShadow: isActive ? `0 4px 18px ${glow}, 0 2px 6px ${glow}` : '0 1px 3px #0001',
              transform: isActive ? 'scale(1.12) translateY(-3px)' : 'scale(1)',
              transition: 'all 0.2s cubic-bezier(.34,1.56,.64,1)',
              minWidth: 48,
              position: 'relative',
            }}>
            <Icon name={icon} size={isActive ? 22 : 17} style={{ transition: 'all 0.2s' }} />
            <span style={{ fontSize: 11, fontWeight: 600, lineHeight: 1.2, marginTop: 2, opacity: isActive ? 1 : 0.7 }}>{label}</span>
            {isActive && (
              <span style={{
                position: 'absolute', bottom: -8, left: '50%', transform: 'translateX(-50%)',
                width: 8, height: 8, borderRadius: '50%', background: border,
                boxShadow: `0 0 6px ${border}`,
              }} />
            )}
          </button>
        );
      })}
    </div>
    {withTools && renderToolsCapsule({
      withExport: true,
      align: 'flex-start',
      viewMode:    repMode === 'scientific' ? sciViewMode : commViewMode,
      setViewMode: repMode === 'scientific' ? setSciViewMode : setCommViewMode,
    })}
    </div>
  );

  // Unified date formatter — strips time and renders DD/MM/YYYY regardless of the source
  // format (Date object, Excel serial, ISO string, "DD/MM/YYYY[ HH:MM]" string). Numbers
  // outside the plausible Excel-serial range (e.g. "cv"'s opaque time code on return rows)
  // are left untouched since they don't represent a real calendar date.
  const formatDateUnified = (v: any): any => {
    const pad2 = (n: number) => n.toString().padStart(2, '0');
    if (v instanceof Date) {
      return isNaN(v.getTime()) ? v : `${pad2(v.getDate())}/${pad2(v.getMonth() + 1)}/${v.getFullYear()}`;
    }
    if (typeof v === 'number') {
      if (v > 20000 && v < 80000) {
        const d = new Date(Math.round((v - 25569) * 86400 * 1000));
        if (!isNaN(d.getTime())) return `${pad2(d.getDate())}/${pad2(d.getMonth() + 1)}/${d.getFullYear()}`;
      }
      return v;
    }
    if (typeof v === 'string') {
      const ddmmyyyy = v.match(/^(\d{1,2})[\/\-](\d{1,2})[\/\-](\d{4})/);
      if (ddmmyyyy) {
        const [, dd, mm, yyyy] = ddmmyyyy;
        return `${dd.padStart(2, '0')}/${mm.padStart(2, '0')}/${yyyy}`;
      }
      const d = new Date(v);
      if (!isNaN(d.getTime())) return `${pad2(d.getDate())}/${pad2(d.getMonth() + 1)}/${d.getFullYear()}`;
    }
    return v;
  };

  /**
   * مبيعات الفواتير المصوّرة/اليدوية تُخزّن rawData بمفاتيح إنجليزية
   * (warehouse/pharmacy/unitPrice/bonus/company/invoiceNumber) بينما ملفات الإكسل
   * تحمل ترويسات عربية — فكانت تظهر في التصدير كأعمدة منفصلة بجانب الأصلية بدل
   * أن تنزل تحتها في نفس الأعمدة.
   *
   * كما أن rawData هذه لا تحوي الحقول الأساسية (المندوب/المنطقة/المادة/الكمية/
   * المجموع/التاريخ) لأنها محفوظة على صف Sale نفسه، فكانت خلاياها فارغة.
   *
   * هذه الدالة تُرجع نسخة بمفاتيح عربية قانونية تندمج مع مجموعات الـALIAS،
   * وتملأ الحقول الأساسية من صف المبيعة. صفوف الإكسل تمر كما هي بلا تغيير.
   */
  const isManualRaw = (raw: any) => !!raw && (raw.source === 'manual-invoice' || /-order$/.test(String(raw.source ?? '')));
  const COMPANY_KEYS = ['الصنف', 'اسم الصنف', 'الشركة', 'الشركه', 'القسم'];
  /** itemId → اسم الشركة كما يكتبه ملف الإكسل نفسه (عمود «الصنف»/«الشركة») —
   *  تأخذه صفوف الكوديشن/الفواتير التي لا تحمل الشركة بصيغة الملف. */
  const buildItemCompanyMap = (sales: any[]): Map<number, string> => {
    const map = new Map<number, string>();
    for (const s of sales) {
      const id = s.itemId ?? s.item?.id;
      if (!id || map.has(id) || !s.rawData) continue;
      let raw: any; try { raw = JSON.parse(s.rawData); } catch { continue; }
      if (isManualRaw(raw)) continue;
      for (const k of COMPANY_KEYS) {
        const v = raw[k];
        if (v !== undefined && v !== null && String(v).trim() !== '') { map.set(id, String(v).trim()); break; }
      }
    }
    return map;
  };
  const companyForManual = (s: any, raw: any, itemCompany?: Map<number, string>) =>
    itemCompany?.get(s.itemId ?? s.item?.id)
    || raw.company || s.item?.company?.name || s.item?.scientificCompany?.name || '';

  const enrichRawForExport = (s: any, raw: any, itemCompany?: Map<number, string>): any => {
    if (!isManualRaw(raw)) return raw;
    // صف مكتوب بترويسات ميركاتو أصلاً: يمرّ كصف إكسل عادي بلا مفاتيحنا الداخلية.
    if (raw._mercatoShaped) {
      const clean: any = {};
      const INTERNAL = new Set(['invoiceNumber', 'warehouse', 'pharmacy', 'unitPrice', 'bonus', 'company', 'notes', 'scientificRep', 'source']);
      // صفوف الكوديشن كُتبت بترويسات افتراضية لا تطابق ملف ميركاتو الفعلي
      // («أنشئت بتاريخ»/«المجموع») فظهرت أعمدةً منفصلة فارغة بجانب الأصلية.
      const RENAME: Record<string, string> = { 'أنشئت بتاريخ': 'أنشات بتاريخ', 'المجموع': 'المجموع الكلي' };
      for (const k of Object.keys(raw)) {
        if (INTERNAL.has(k) || k.startsWith('_')) continue;
        const key = RENAME[k] ?? k;
        if (clean[key] === undefined || clean[key] === '') clean[key] = raw[k];
      }
      // «الصنف» = الشركة المصنّعة لا اسم المادة (كانت تُكتب اسم المادة خطأً).
      const company = companyForManual(s, raw, itemCompany);
      const companyKey = COMPANY_KEYS.find(k => k in clean) ?? 'الصنف';
      if (company) clean[companyKey] = company;
      // تاريخ الطلبية: الصف المخزَّن قد لا يحمل التاريخ نصاً — نأخذه من صف المبيعة.
      const dateKey = Object.keys(clean).find(k => /تاريخ/.test(k)) ?? 'أنشات بتاريخ';
      if ((clean[dateKey] === undefined || clean[dateKey] === '') && s.saleDate && new Date(s.saleDate).getFullYear() >= 2000) {
        clean[dateKey] = s.saleDate;
      }
      if (clean['المجموع الكلي'] === undefined || clean['المجموع الكلي'] === '') clean['المجموع الكلي'] = s.totalValue;
      clean['المصدر'] = 'فاتورة مصوّرة';
      return clean;
    }
    const put = (o: any, k: string, v: any) => {
      if (v !== undefined && v !== null && v !== '') o[k] = v;
    };
    const out: any = {};
    // الحقول الأساسية من صف المبيعة (غير موجودة في rawData اليدوية)
    put(out, 'اسم المندوب', s.representative?.name);
    put(out, 'المنطقة',     s.area?.name);
    put(out, 'المادة',      s.item?.name);
    put(out, 'الكمية',      s.quantity);
    put(out, 'المجموع الكلي', s.totalValue);
    put(out, 'التاريخ',     s.saleDate);
    // المفاتيح الإنجليزية → نظيراتها العربية القانونية
    put(out, 'رقم الفاتورة', raw.invoiceNumber);
    put(out, 'المذخر',       raw.warehouse);
    put(out, 'الصيدلية',     raw.pharmacy ?? s.customer?.name);
    put(out, 'السعر',        raw.unitPrice);
    put(out, 'كمية البونص',  raw.bonus);
    put(out, 'الشركة',       companyForManual(s, raw, itemCompany));
    out['المصدر'] = 'فاتورة مصوّرة';
    return out;
  };

  /* بعض الملفات المستوردة صُنّفت صفوفها sale/return بشكل خاطئ (recordType) رغم
     أن الصف الخام نفسه يحمل إشارة صريحة (عمود أصل الشيت الداخلي «_sheetName» —
     قيمته اسم شيت الملف الأصلي، مثل «مبيع»/«ارجاع»). نثق بـ recordType أولاً،
     ونستعين بهذه الإشارة الخام كاحتياط حتى تُصدَّر الكمية والسعر الكلي بالإشارة
     الصحيحة أيضاً على الملفات القديمة التي لم تُصنَّف بشكل صحيح وقت الاستيراد.
     RETURN_TAG_RE مُعرَّف على مستوى الملف (بجانب classifyRowSource) ويُستعمل هنا أيضاً. */
  const isReturnSale = (s: any): boolean => {
    if (s.recordType === 'return') return true;
    if (!s.rawData) return false;
    try {
      const raw = JSON.parse(s.rawData);
      for (const k of Object.keys(raw)) {
        if (/sheetname/i.test(k) && RETURN_TAG_RE.test(String(raw[k] ?? ''))) return true;
      }
    } catch {}
    return false;
  };

  /* ─── Build sheet AOA from raw sales (shared by doExport + buildPreviewData) ─── */
  const buildSheet = (sales: any[], sciRepName?: string): any[][] => {
    if (sales.length === 0) return [[t.reports.noDataTable]];
    const isDateKey = (k: string) => /تاريخ|date/i.test(k);
    const TOTAL_VALUE_GROUP = ['السعر الكلي', 'المجموع الكلي', 'مبلغ الإجمالي'];
    // .includes() وحده كان يفشل بصمت إن حمل عمود الملف الخام مسافة/محرفاً غير
    // مرئي إضافياً (شائع في ملفات إكسل حقيقية) — فيسقط الحقل لفرع التحويل العام
    // بلا تفعيل إشارة الإرجاع رغم تطابق النص ظاهرياً. نفس نمط valCol في
    // recalcUserSummary أعلاه (مطابقة جزئية عبر regex) يتحمّل هذه الفروق.
    const isTotalPriceKey  = (k: string) => TOTAL_VALUE_GROUP.includes(k)
      || (!/سعر\s*الوحد|unit\s*price/i.test(k) && /السعر\s*الكلي|المجموع\s*الكلي|مبلغ\s*الإجمالي/.test(k));
    // "الكمية المجانية"/"كمية البونص" (free/bonus qty) must stay positive على المرتجعات
    const isQtyKey = (k: string) => /كمية|quantity|qty/i.test(k) && !/مجاني|free|بونص|bonus/i.test(k);
    const isCompanyKey  = (k: string) => k === 'الشركة' || k === 'الشركه';
    const isItemCodeKey = (k: string) => /^رقم\s*الماد[ةه]$/.test(k);
    // نفس مجموعة «المحافظة» أدناه في ALIAS_GROUPS — مرجع واحد كي نتعرّف على
    // عمود المحافظة لاحقاً (groupOf(h) === PROVINCE_GROUP) ونملأ خلاياه
    // الفارغة من s.area.province بدل تركها فارغة كما وردت حرفياً في الملف.
    // «المدينة» في ميركاتو = نفس مفهوم المحافظة هناك (راجع mercatoColumnMap:
    // province يطابق أي عمود يحوي «مدين») — تُضم هنا لنفس السبب.
    const PROVINCE_GROUP = ['المحافظة', 'محافظة', 'المحافظه', 'محافظه', 'المدينة', 'مدينة'];
    // نفس مجموعة الايتم أدناه في ALIAS_GROUPS — مرجع واحد كي نستبدل قيمة الخلية
    // باسم الايتم الموحَّد من قاعدة البيانات (s.item.name) بدل النص الخام كما ورد
    // في الملف، الذي قد يختلف بين ميركاتو والمكتب لنفس الايتم فعلياً (راجع itemResolver
    // — التوحيد يحصل وقت الرفع على مستوى قاعدة البيانات، لا في التصدير قبل هذا التعديل).
    const ITEM_GROUP = ['المادة', 'اسم المادة', 'اسم المادة بالمكتب', 'المنتج', 'اسم المنتج',
      'الدواء', 'اسم الدواء', 'المستحضر', 'اسم المستحضر', 'الايتم', 'ايتم', 'آيتم', 'الآيتم'];
    const toNum = (v: any) => { const n = parseFloat(String(v ?? '').replace(/,/g, '')); return isNaN(n) ? 0 : n; };
    const allKeys = new Set<string>();
    let hasRaw = false;
    const itemCompany = buildItemCompanyMap(sales);
    sales.forEach(s => {
      if (!s.rawData) return;
      hasRaw = true;
      try {
        const r = enrichRawForExport(s, JSON.parse(s.rawData), itemCompany);
        Object.keys(r).forEach((k: string) => allKeys.add(k));
      } catch {}
    });
    if (hasRaw && allKeys.size > 0) {
      // Same alias merge as buildMergedSheet — different active files can label the
      // same logical column differently (e.g. "الصيدلية" vs "اسم الصيدلية" vs "المذخر").
      const ALIAS_GROUPS: string[][] = [
        // «اسم الشركة» هنا لا في مجموعة الشركة المصنّعة أدناه: في ملفات ميركاتو
        // القيمة فعلياً اسم الصيدلية المشترية (العميل) — أكّد صاحب البيانات هذا
        // على ملفاته فعلياً (راجع أيضاً MERCATO_PHARMACY_ALIASES في reports.routes.js).
        ['الصيدلية', 'اسم الصيدلية', 'العميل', 'اسم العميل', 'الزبون', 'اسم الزبون', 'اسم الشركة', 'اسم الشركه'],
        // Warehouse/depot — a distinct field from the customer/pharmacy above; some
        // source files carry both on the same row (e.g. delivery routed through a
        // depot to a pharmacy), so merging them would silently drop one value.
        ['المذخر', 'اسم المذخر', 'المخزن', 'اسم المخزن', 'المستودع', 'اسم المستودع'],
        ['اسم المندوب', 'المندوب', 'مندوب'],
        ['المنطقة', 'منطقة', 'المنطقه', 'منطقه', 'الموقع', 'موقع'],
        // المحافظة مجموعة مستقلة عن المنطقة عمداً: صارت مستوى جغرافياً أعلى
        // (Area.provinceId)، فدمجها مع المنطقة كان سيفقد أحد المستويين في
        // التصدير المدمج. المجموعة تمنع تفرّق تهجئاتها إلى أعمدة متعددة.
        PROVINCE_GROUP,
        // «اسم المادة بالمكتب» (ميركاتو) = نفس «المادة» في ملفات أخرى — بدونها
        // كانت تظهر عموداً منفصلاً بجانب «المادة» بدل الاندماج معه.
        // «الصنف»/«اسم الصنف» أُزيلا من هنا عمداً: في ميركاتو «الصنف» هو الشركة
        // المصنّعة لا اسم المادة (راجع mercatoColumnMap) — أُضيفا لمجموعة الشركة أدناه.
        ITEM_GROUP,
        ['الكمية المجانية', 'الكمية المجانيه', 'الكميه المجانية', 'الكميه المجانيه',
         'كمية البونص', 'الكمية البونص', 'كميه البونص', 'البونص'],
        ['الكمية', 'كمية', 'الكميه', 'كميه'],
        ['سعر الوحدة', 'سعر الوحده', 'السعر', 'سعر'],
        // Date — mirrors server COLUMN_ALIASES.date so files that used "أنشات بتاريخ"
        // (created-at date) for the sale date still merge into one "التاريخ" column
        // instead of showing up as a separate column next to another file's "تاريخ".
        ['التاريخ', 'تاريخ', 'cv', 'تاريخ البيع', 'تاريخ الفاتورة', 'تاريخ الطلب',
         'تاريخ العملية', 'أنشات بتاريخ', 'انشات بتاريخ', 'أنشأت بتاريخ', 'انشأت بتاريخ',
         'تاريخ الانشاء', 'تاريخ الإنشاء'],
        // «الصنف» في ميركاتو و«القسم» في بعض ملفات المكتب = الشركة المصنّعة فعلياً.
        ['الشركة', 'الشركه', 'الصنف', 'اسم الصنف', 'القسم'],
        // Invoice/order number — same logical field, different label per source file
        // (e.g. "رقم الفاتورة" vs "رقم طلبية المذخر").
        ['رقم الفاتورة', 'رقم الفاتوره', 'رقم طلبية المذخر', 'رقم طلبيه المذخر',
         'رقم الطلبية', 'رقم الطلبيه', 'رقم الطلب'],
        TOTAL_VALUE_GROUP,
      ];
      const groupOf = (k: string) => {
        const norm = k.trim().toLowerCase();
        return ALIAS_GROUPS.find(g => g.some(alias => alias.toLowerCase() === norm));
      };
      const labelForGroup = new Map<string[], string>();
      const headers: string[] = [];
      const sourceKeysOf = new Map<string, string[]>();
      for (const k of allKeys) {
        if (isExcludedColumn(k)) continue;
        const grp = groupOf(k);
        if (!grp) { headers.push(k); sourceKeysOf.set(k, [k]); continue; }
        let label = labelForGroup.get(grp);
        if (!label) { label = k; labelForGroup.set(grp, label); headers.push(label); sourceKeysOf.set(label, []); }
        sourceKeysOf.get(label)!.push(k);
      }

      const companyKey    = headers.find(isCompanyKey);
      const itemCodeKey   = headers.find(isItemCodeKey);
      const provinceKey   = headers.find(h => groupOf(h) === PROVINCE_GROUP);
      const itemKey       = headers.find(h => groupOf(h) === ITEM_GROUP);
      const sciHeader  = marketersView ? 'اسم المسوق' : t.reports.exportColSciRep;
      const typeHeader = t.reports.exportColRecordType;
      // «رقم الفاتورة → تاريخ → المندوب → … → ملاحظة» first; sciHeader/typeHeader don't
      // match any canonical slot so they naturally fall after «ملاحظة» with the rest.
      // «نوع السجل» عمود يضيفه التطبيق: لا يُدرج إلا إذا كان الملف يحوي إرجاعات
      // فعلاً، وإلا كان عموداً ثابت القيمة لا فائدة منه ولا وجود له في الأصل.
      const hasReturns = sales.some(s => isReturnSale(s));
      const finalHeaders = keepSourceOrder([
        ...headers,
        ...(sciRepName ? [sciHeader] : []),
        ...(hasReturns ? [typeHeader] : []),
      ]);
      return [
        finalHeaders,
        ...sales.map(s => {
          let raw: any = {};
          try { if (s.rawData) raw = enrichRawForExport(s, JSON.parse(s.rawData), itemCompany); } catch {}
          const isRet = isReturnSale(s);
          const typeLabel = isRet ? t.reports.exportTypeReturn : t.reports.exportTypeSales;
          const rawGet = (h: string) => {
            for (const sk of sourceKeysOf.get(h) ?? [h]) {
              const v = raw[sk];
              if (v !== undefined && v !== null && v !== '') return v;
            }
            return undefined;
          };
          return finalHeaders.map(h => {
            if (h === sciHeader) return sciRepName;
            if (h === typeHeader) return typeLabel;
            // عمود «_sheetName» الخام (اسم شيت الملف الأصلي) يُطبَّع هنا إلى مصدر الصف
            // الفعلي بدل تركه اسماً حرفياً غير مفيد (مثل "Sheet1" لملفات ميركاتو) — نفس
            // القيمة تُستعمل لاحقاً لتلوين الصف (راجع classifyRowSource أعلى الملف).
            if (SHEET_TAG_COL_RE.test(h)) return s.uploadedFile?.sourceSystem === 'mercato' ? 'ميركاتو' : (isRet ? 'ارجاع' : 'مبيع');
            // اسم الايتم الموحَّد من قاعدة البيانات بدل النص الخام كما ورد في الملف —
            // نفس الايتم قد يُكتب بصيغتين مختلفتين بين ملف ميركاتو وملف المكتب
            // (مثلاً "Mantazol 15g Cream" مقابل "MANTAZOL CREAM 1%/0.1% 15G")، فيظهر
            // كصنفين منفصلين بالتصدير رغم أن itemResolver وحّدهما لنفس Item وقت الرفع.
            if (h === itemKey) return s.item?.name ?? rawGet(h) ?? '';
            // total-value group is blank on return rows in some source files — fall back to
            // whichever aliased column actually holds the return amount and show it negative
            if (isTotalPriceKey(h)) {
              const merged = toNum(rawGet(h));
              if (!merged) return '';
              const signed = isRet ? -Math.abs(merged) : Math.abs(merged);
              return Math.round(convertSaleVal(s, signed) * 100) / 100;
            }
            // خلية «المحافظة» فارغة في الملف الأصلي — نستنتجها من المنطقة نفسها
            // (مطابقة اسم عبر aliases، «الفلوجة» → «الأنبار» مثلاً) بدل تركها
            // فارغة، ما دامت لم تُكتب صراحةً في الصف.
            if (h === provinceKey) {
              const v = rawGet(h);
              if (v !== undefined && v !== null && String(v).trim() !== '') return v;
              return s.area?.province?.name ?? '';
            }
            // "رقم المادة" carries the company code on rows where "الشركة" is blank
            // (e.g. return rows) — move it into الشركة column instead
            if (companyKey && itemCodeKey && h === companyKey) {
              const v = rawGet(h);
              if (v !== undefined && v !== null && String(v).trim() !== '') return v;
              return rawGet(itemCodeKey) ?? '';
            }
            if (companyKey && itemCodeKey && h === itemCodeKey) return '';
            const v = rawGet(h);
            if (isDateKey(h)) return formatDateUnified(v);
            // إرجاع: الكمية تصير سالبة أيضاً (مثل السعر الكلي أعلاه) حتى ينزّل
            // مجموع Excel قيمة المرتجعات من المبيعات تلقائياً بلا تدخّل يدوي
            if (isRet && isQtyKey(h)) {
              const n = toNum(v);
              if (n !== 0) return Math.round(-Math.abs(n) * 100) / 100;
            }
            if (typeof v !== 'number') return v ?? '';
            const isPriceCol = /سعر|price|value|قيمة|total|مبلغ|cost|ثمن/i.test(h);
            return Math.round((isPriceCol ? convertSaleVal(s, v) : v) * 100) / 100;
          });
        }),
      ];
    }
    const sciHeader  = marketersView ? 'اسم المسوق' : t.reports.exportColSciRep;
    const typeHeader = t.reports.exportColRecordType;
    const baseHeaders = [t.reports.exportColRepName, t.reports.colArea, t.reports.colItem, t.reports.colQty, t.reports.exportColValTotal, t.reports.exportColDate];
    // لا rawData هنا (بيانات مُجمَّعة من التطبيق لا من ملف) — الأعمدة كلها من
    // صنع التطبيق، فنُبقيها بترتيبها المنطقي.
    const hasReturns = sales.some(s => isReturnSale(s));
    const finalHeaders = keepSourceOrder([
      ...baseHeaders,
      ...(sciRepName ? [sciHeader] : []),
      ...(hasReturns ? [typeHeader] : []),
    ]);
    return [
      finalHeaders,
      ...sales.map(s => {
        const isRet = isReturnSale(s);
        const typeLabel = isRet ? t.reports.exportTypeReturn : t.reports.exportTypeSales;
        const valuesByHeader: Record<string, any> = {
          [t.reports.exportColRepName]: s.representative?.name ?? '',
          [t.reports.colArea]: s.area?.name ?? '',
          [t.reports.colItem]: s.item?.name ?? '',
          [t.reports.colQty]: Math.round(s.quantity || 0) * (isRet ? -1 : 1),
          [t.reports.exportColValTotal]: Math.round(convertSaleVal(s, s.totalValue || 0)) * (isRet ? -1 : 1),
          [t.reports.exportColDate]: formatDateUnified(s.saleDate),
        };
        return finalHeaders.map(h => h === sciHeader ? sciRepName : h === typeHeader ? typeLabel : (valuesByHeader[h] ?? ''));
      }),
    ];
  };

  /* ─── Build preview sheets for overall analysis ─── */
  const buildOverallPreviewSheets = (
    visibleAreas: { sales: BreakdownRow[]; returns: BreakdownRow[] },
    visibleItems: { sales: BreakdownRow[]; returns: BreakdownRow[] },
    searchLabel: string,
    detailAreaItem: { sales: AreaItemRow[]; returns: AreaItemRow[] } | null = null,
  ): PreviewSheet[] => {
    if (!overallSales) return [];
    const selIds  = overallFileIds.length > 0 ? overallFileIds : activeFileIds;
    const fileMeta = selIds.length === 1 ? availableFiles.find(f => f.id === selIds[0]) : null;
    const fileName = selIds.length === 1
      ? ((fileMeta as any)?.originalName || fileMeta?.filename || `ملف ${selIds[0]}`)
      : `تحليل شامل (${selIds.length} ملفات)`;
    const cur = fileCurrencyMode === 'USD' ? '$' : 'IQD';

    // ── helper: merge sales + returns into combined rows ──
    const mergeRows = (salesRows: BreakdownRow[], retRows: BreakdownRow[]): string[][] => {
      const retMap = Object.fromEntries(retRows.map(r => [r.name, r]));
      const rows = salesRows.map((s, i) => {
        const r = retMap[s.name] ?? { totalQty: 0, totalValue: 0 };
        return [
          String(i + 1), s.name,
          String(Math.round(s.totalQty)), fmtVal(s.totalValue),
          String(Math.round(r.totalQty)), fmtVal(r.totalValue),
          String(Math.round(s.totalQty - r.totalQty)), fmtValSigned(s.totalValue - r.totalValue),
        ];
      });
      // add total row
      const totSQ = salesRows.reduce((a, r) => a + r.totalQty, 0);
      const totSV = salesRows.reduce((a, r) => a + r.totalValue, 0);
      const totRQ = retRows.reduce((a, r) => a + r.totalQty, 0);
      const totRV = retRows.reduce((a, r) => a + r.totalValue, 0);
      rows.push(['', 'الإجمالي', String(Math.round(totSQ)), fmtVal(totSV), String(Math.round(totRQ)), fmtVal(totRV), String(Math.round(totSQ - totRQ)), fmtValSigned(totSV - totRV)]);
      return rows;
    };

    const header = (label: string): string[][] => [[
      '#', label,
      `كمية المبيعات`, `قيمة المبيعات (${cur})`,
      `كمية المرتجعات`, `قيمة المرتجعات (${cur})`,
      `صافي الكمية`, `صافي القيمة (${cur})`,
    ]];

    const isFiltered = searchLabel.trim() !== '';

    // Filtered totals come from the area×item detail (the single source of truth): summing
    // the area breakdown AND the item breakdown would double-count the same sales.
    const sumQ = (rows: AreaItemRow[]) => rows.reduce((a, r) => a + r.totalQty, 0);
    const sumV = (rows: AreaItemRow[]) => rows.reduce((a, r) => a + r.totalValue, 0);
    const detSales = detailAreaItem?.sales   ?? [];
    const detRet   = detailAreaItem?.returns ?? [];

    // ── Sheet 1: Summary ──
    const summaryRows: string[][] = [
      ['الملف', fileName],
      ['الفترة', fromDate && toDate ? `${fromDate} → ${toDate}` : fromDate || toDate || 'كل الفترات'],
      ...(isFiltered ? [['فلتر البحث', searchLabel]] : []),
      [''],
      ['إجمالي الكميات المباعة', String(Math.round(isFiltered ? sumQ(detSales) : overallSales.totalQuantity))],
      ['إجمالي الكميات المرتجعة', String(Math.round(isFiltered ? sumQ(detRet) : (overallReturns?.totalQuantity ?? 0)))],
      ['إجمالي قيمة المبيعات', fmtVal(isFiltered ? sumV(detSales) : overallSales.totalValue)],
      ['إجمالي قيمة المرتجعات', fmtVal(isFiltered ? sumV(detRet) : (overallReturns?.totalValue ?? 0))],
    ];

    // ── Sheet 2: By Area (visible) ──
    const areaRows = mergeRows(visibleAreas.sales, visibleAreas.returns);

    // ── Sheet 3: By Item (visible) ──
    const itemRows = mergeRows(visibleItems.sales, visibleItems.returns);

    const sheets: PreviewSheet[] = [
      { name: 'ملخص', rows: summaryRows },
      { name: 'حسب المنطقة', rows: [...header('المنطقة'), ...areaRows] },
      { name: 'حسب المادة', rows: [...header('المادة'), ...itemRows] },
    ];

    // ── Sheet 4: Area × Item breakdown ──
    // When a filter (selected tags or text search) is active, show ONLY the selected
    // options' rows; otherwise show the whole file's area×item breakdown.
    const aiSales = isFiltered ? detSales : overallSales.byAreaItem;
    const aiRet   = isFiltered ? detRet   : (overallReturns?.byAreaItem ?? []);
    if (aiSales.length > 0) {
      const areaItemHeader: string[][] = [['#', 'المنطقة', 'المادة', `كمية المبيعات`, `قيمة المبيعات (${cur})`, `كمية المرتجعات`, `قيمة المرتجعات (${cur})`, `صافي الكمية`, `صافي القيمة (${cur})`]];
      const retAIMap = Object.fromEntries(aiRet.map(r => [`${r.areaName}::${r.itemName}`, r]));
      const areaItemRows: string[][] = aiSales.map((s, i) => {
        const r = retAIMap[`${s.areaName}::${s.itemName}`] ?? { totalQty: 0, totalValue: 0 };
        return [String(i + 1), s.areaName, s.itemName, String(Math.round(s.totalQty)), fmtVal(s.totalValue), String(Math.round(r.totalQty)), fmtVal(r.totalValue), String(Math.round(s.totalQty - r.totalQty)), fmtValSigned(s.totalValue - r.totalValue)];
      });
      sheets.push({ name: 'تفصيل منطقة × مادة', rows: [...areaItemHeader, ...areaItemRows] });
    }

    return sheets;
  };

  /* ─── Fetch a rep's monthly item targets (no state mutation) — used to fill the
        التاركت / نسبة التحقيق columns of the «الملخص» sheet during export. ─── */
  const fetchRepTargets = async (
    repType: 'scientific' | 'commercial',
    repId: string | number,
  ): Promise<{ itemId: number; itemName: string; target: number }[]> => {
    try {
      const refDate = fromDate ? new Date(fromDate) : new Date();
      const qs = new URLSearchParams({
        repType, repId: String(repId),
        month: String(refDate.getMonth() + 1), year: String(refDate.getFullYear()),
      });
      const res  = await fetch(`/api/targets?${qs}`, { headers: authH() });
      const json = await res.json();
      return (json.data ?? []).map((t: any) => ({
        itemId: t.itemId, itemName: t.item?.name ?? '—', target: t.target ?? 0,
      }));
    } catch { return []; }
  };

  /* ─── Build the «الملخص» summary sheet — mirrors the server export-user-sales
        format (رفع الملفات export): rep name, assigned-area count, sales/return row
        counts & values, net, and a per-item NET (sold − returned) table with
        target + achievement %. Values use convertSaleVal so they match the
        on-screen currency. ─── */
  const buildSummarySheet = (
    repName: string,
    sales: any[],
    opts: { areaCount?: number | null; targets?: { itemId: number; itemName: string; target: number }[] } = {},
  ): (string | number)[][] => {
    const saleRows   = sales.filter(s => !isReturnSale(s));
    const returnRows = sales.filter(s => isReturnSale(s));
    const totalSalesVal   = Math.round(saleRows.reduce((a, s)   => a + convertSaleVal(s, s.totalValue || 0), 0));
    const totalReturnsVal = Math.round(returnRows.reduce((a, s) => a + convertSaleVal(s, s.totalValue || 0), 0));

    // Per-item NET quantity (sold − returned), keyed by item name
    const itemAgg = new Map<string, number>();
    for (const s of sales) {
      const name = s.item?.name ?? s.itemName;
      if (!name) continue;
      const q = s.quantity || 0;
      itemAgg.set(name, (itemAgg.get(name) || 0) + (isReturnSale(s) ? -q : q));
    }

    const targets = opts.targets ?? [];
    const targetFor = (itemName: string): number => {
      const norm  = normalizeItemName(itemName);
      const exact = targets.find(t => normalizeItemName(t.itemName) === norm);
      if (exact) return exact.target || 0;
      const fuzzy = targets.find(t => fuzzyItemMatch(itemName, t.itemName));
      return fuzzy?.target || 0;
    };

    const itemRows: (string | number)[][] = [...itemAgg.entries()]
      .sort((a, b) => String(a[0]).localeCompare(String(b[0]), 'ar'))
      .map(([name, net]) => {
        const tgt = targetFor(name);
        const pct = tgt > 0 ? `${Math.round((net / tgt) * 100)}%` : '—';
        return [name, Math.round(net), tgt > 0 ? Math.round(tgt) : '—', pct];
      });

    // عدد الطلبيات الفعلي (لا عدد أسطر المبيعات — راجع countDistinctOrders أعلاه):
    // من صفوف المبيع فقط، فالإرجاع ليس طلبية جديدة.
    const orderCount = countDistinctOrders(saleRows);
    // تفصيل عدد الطلبيات حسب المصدر (ميركاتو مقابل المكتب) — يُضاف فقط حين توجد
    // طلبيات ميركاتو فعلاً، وإلا كان سطراً مكرراً بلا فائدة على الحسابات المكتبية البحتة.
    const mercatoSaleRows = saleRows.filter(s => s.uploadedFile?.sourceSystem === 'mercato' && !s.officeViaWarehouse);
    const hasMercatoOrders = mercatoSaleRows.length > 0;
    const mercatoOrderCount = hasMercatoOrders ? countDistinctOrders(mercatoSaleRows) : 0;
    const officeOrderCount  = hasMercatoOrders
      ? countDistinctOrders(saleRows.filter(s => s.uploadedFile?.sourceSystem !== 'mercato' || s.officeViaWarehouse))
      : 0;

    // Note: «عدد المناطق المعيّنة» / «إجمالي صفوف المبيعات» / «إجمالي صفوف المرتجعات»
    // were intentionally dropped from the summary per request — only the monetary totals
    // (with thousands separators) and the per-item NET table remain.
    const rows: (string | number)[][] = [
      ['ملخص بيانات المستخدم'],
      [''],
      ['المستخدم', repName],
      ['إجمالي قيمة المبيعات',  fmtThousands(totalSalesVal)],
      ['إجمالي قيمة المرتجعات', fmtThousands(totalReturnsVal)],
      ['الصافي',                fmtThousands(totalSalesVal - totalReturnsVal)],
      ['عدد الطلبيات',          orderCount],
      ...(hasMercatoOrders ? [
        ['عدد الطلبيات - ميركاتو', mercatoOrderCount] as (string | number)[],
        ['عدد الطلبيات - المكتب',  officeOrderCount]  as (string | number)[],
      ] : []),
      [''],
      ['تفصيل الايتمات (النت = المبيع − الإرجاع)'],
      ['الايتم', 'النت مبيع', 'التاركت', 'نسبة التحقيق'],
      ...itemRows,
    ];
    return rows;
  };

  /* ─── Build preview sheets (same data as export, returned as AOA) ─── */
  const buildPreviewData = async (): Promise<PreviewSheet[]> => {
    const qp = new URLSearchParams();
    if (fromDate)    qp.set('startDate', fromDate);
    if (toDate)      qp.set('endDate',   toDate);
    if (activeFileIds.length > 0) qp.set('fileIds', activeFileIds.join(','));
    applyMonth(qp);
    const qStr = qp.toString();

    const result: PreviewSheet[] = [];
    // Per-rep «الملخص» sheets are collected separately and appended AFTER all the
    // data sheets, so the cross-rep summary's row→sheet index mapping (used by the
    // preview's auto-recalc) stays 1:1 with the data sheets.
    const perRepSummaries: PreviewSheet[] = [];
    const toStr = (rows: (string | number)[][]) => rows.map(r => r.map(v => String(v ?? '')));

    for (const repId of Array.from(selCommIds)) {
      const rep = commReps.find(r => r.id === repId);
      const repName = rep?.name ?? `${t.reports.exportCommType} ${repId}`;
      const res  = await fetch(`/api/export/raw-sales?commRepIds=${repId}&${qStr}`, { headers: authH() });
      const json = await res.json();
      const sales: any[] = json.data ?? [];
      const rows = buildSheet(sales);
      result.push({ name: sanitizeSheetName(`${t.reports.exportCommPrefix}-${repName}`), rows: rows.map(r => r.map(v => String(v ?? ''))) });
      const targets = await fetchRepTargets('commercial', repId);
      perRepSummaries.push({ name: sanitizeSheetName(`ملخص-${repName}`), rows: toStr(buildSummarySheet(repName, sales, { targets })), noTotals: true });
    }

    for (const repId of Array.from(selSciIds)) {
      const rep = sciReps.find(r => r.id === repId);
      const rRes  = await fetch(`/api/scientific-reps/${repId}/report?${qStr}`, { headers: authH() });
      const rJson = await rRes.json();
      const d = rJson.data ?? rJson;
      const sciName       = d.scientificRep?.name ?? rep?.name ?? `${t.reports.exportSciType} ${repId}`;
      const areaCount     = Array.isArray(d.assignedAreas) ? d.assignedAreas.length : null;
      const assignedIds: number[] = (d.assignedCommercialReps ?? []).map((r: any) => r.id).filter(Boolean);
      let sales2: any[] = [];
      { // الخادم يشتقّ النطاق بنفسه (commRepIds مُهمَل مع sciRepId) — مندوب الفارمسي/ميركاتو بلا تجاريين
        const sRes  = await fetch(`/api/export/raw-sales?commRepIds=${assignedIds.join(',')}&sciRepId=${repId}&${qStr}`, { headers: authH() });
        const sJson = await sRes.json();
        sales2 = sJson.data ?? [];
      }
      const rows = buildSheet(sales2, sciName);
      result.push({ name: sanitizeSheetName(`${t.reports.exportSciPrefix}-${sciName}`), rows: rows.map(r => r.map(v => String(v ?? ''))) });
      // مصادر مختلطة لهذا المندوب العلمي → شيت إضافي لميركاتو وآخر لللكوديشن.
      for (const x of extraSourceSheets(sales2)) {
        result.push({ name: sanitizeSheetName(`${x.label}-${sciName}`), rows: buildSheet(x.sales, sciName).map(r => r.map(v => String(v ?? ''))) });
      }
      const targets = await fetchRepTargets('scientific', repId);
      perRepSummaries.push({ name: sanitizeSheetName(`ملخص-${sciName}`), rows: toStr(buildSummarySheet(sciName, sales2, { areaCount, targets })), noTotals: true });
    }

    result.push(...perRepSummaries);
    return result;
  };

  /* ─── Row-level full-rep Excel download ─── */
  const buildMergedSheet = (sales: any[], recordFilter?: 'sale' | 'return' | 'both'): any[][] => {
    let rows = sales;
    if (recordFilter === 'sale')   rows = sales.filter(s => !isReturnSale(s));
    if (recordFilter === 'return') rows = sales.filter(s => isReturnSale(s));
    if (!rows.length) return [['لا توجد بيانات']];

    const isDateKey  = (k: string) => /تاريخ|date/i.test(k);
    // "الكمية المجانية"/"كمية البونص" (free/bonus qty) must stay positive — exclude from qty negation
    const isQtyKey   = (k: string) => /كمية|quantity|qty/i.test(k) && !/مجاني|free|بونص|bonus/i.test(k);
    const TOTAL_VALUE_GROUP = ['السعر الكلي', 'المجموع الكلي', 'مبلغ الإجمالي'];
    // مطابقة جزئية عبر regex كاحتياط لـ .includes() الحرفي — راجع نفس التعليق في buildSheet أعلاه
    const isTotalPriceKey  = (k: string) => TOTAL_VALUE_GROUP.includes(k)
      || (!/سعر\s*الوحد|unit\s*price/i.test(k) && /السعر\s*الكلي|المجموع\s*الكلي|مبلغ\s*الإجمالي/.test(k));
    const isTotalAmountKey = (k: string) => k === 'مبلغ الإجمالي';
    const isCompanyKey  = (k: string) => k === 'الشركة' || k === 'الشركه';
    const isItemCodeKey = (k: string) => /^رقم\s*الماد[ةه]$/.test(k);
    // نفس مجموعة «المحافظة» أدناه في ALIAS_GROUPS — مرجع واحد كي نتعرّف على
    // عمود المحافظة لاحقاً (groupOf(h) === PROVINCE_GROUP) ونملأ خلاياه
    // الفارغة من s.area.province بدل تركها فارغة كما وردت حرفياً في الملف.
    // «المدينة» في ميركاتو = نفس مفهوم المحافظة هناك (راجع mercatoColumnMap:
    // province يطابق أي عمود يحوي «مدين») — تُضم هنا لنفس السبب.
    const PROVINCE_GROUP = ['المحافظة', 'محافظة', 'المحافظه', 'محافظه', 'المدينة', 'مدينة'];
    // نفس مجموعة الايتم أدناه في ALIAS_GROUPS — راجع نفس التعليق في buildSheet أعلاه.
    const ITEM_GROUP = ['المادة', 'اسم المادة', 'اسم المادة بالمكتب', 'المنتج', 'اسم المنتج',
      'الدواء', 'اسم الدواء', 'المستحضر', 'اسم المستحضر', 'الايتم', 'ايتم', 'آيتم', 'الآيتم'];
    const toNum = (v: any) => { const n = parseFloat(String(v ?? '').replace(/,/g, '')); return isNaN(n) ? 0 : n; };
    const round2 = (n: number) => Math.round(n * 100) / 100;

    const hasRaw = rows.some(s => s.rawData);

    if (hasRaw) {
      // Different source files can label the same logical column differently
      // (e.g. "الصيدلية" vs "اسم الصيدلية" vs "المذخر" all mean pharmacy/customer name).
      // When several files are active together, merge each group into one combined
      // column instead of showing them side by side — columns unique to one file
      // (no match in any group) keep standing on their own via the Set-union below.
      const ALIAS_GROUPS: string[][] = [
        // «اسم الشركة» هنا لا في مجموعة الشركة المصنّعة أدناه: في ملفات ميركاتو
        // القيمة فعلياً اسم الصيدلية المشترية (العميل) — أكّد صاحب البيانات هذا
        // على ملفاته فعلياً (راجع أيضاً MERCATO_PHARMACY_ALIASES في reports.routes.js).
        ['الصيدلية', 'اسم الصيدلية', 'العميل', 'اسم العميل', 'الزبون', 'اسم الزبون', 'اسم الشركة', 'اسم الشركه'],
        // Warehouse/depot — a distinct field from the customer/pharmacy above; some
        // source files carry both on the same row (e.g. delivery routed through a
        // depot to a pharmacy), so merging them would silently drop one value.
        ['المذخر', 'اسم المذخر', 'المخزن', 'اسم المخزن', 'المستودع', 'اسم المستودع'],
        ['اسم المندوب', 'المندوب', 'مندوب'],
        ['المنطقة', 'منطقة', 'المنطقه', 'منطقه', 'الموقع', 'موقع'],
        // المحافظة مجموعة مستقلة عن المنطقة عمداً: صارت مستوى جغرافياً أعلى
        // (Area.provinceId)، فدمجها مع المنطقة كان سيفقد أحد المستويين في
        // التصدير المدمج. المجموعة تمنع تفرّق تهجئاتها إلى أعمدة متعددة.
        PROVINCE_GROUP,
        // «اسم المادة بالمكتب» (ميركاتو) = نفس «المادة» في ملفات أخرى — بدونها
        // كانت تظهر عموداً منفصلاً بجانب «المادة» بدل الاندماج معه.
        // «الصنف»/«اسم الصنف» أُزيلا من هنا عمداً: في ميركاتو «الصنف» هو الشركة
        // المصنّعة لا اسم المادة (راجع mercatoColumnMap) — أُضيفا لمجموعة الشركة أدناه.
        ITEM_GROUP,
        ['الكمية المجانية', 'الكمية المجانيه', 'الكميه المجانية', 'الكميه المجانيه',
         'كمية البونص', 'الكمية البونص', 'كميه البونص', 'البونص'],
        ['الكمية', 'كمية', 'الكميه', 'كميه'],
        ['سعر الوحدة', 'سعر الوحده', 'السعر', 'سعر'],
        // Date — mirrors server COLUMN_ALIASES.date so files that used "أنشات بتاريخ"
        // (created-at date) for the sale date still merge into one "التاريخ" column
        // instead of showing up as a separate column next to another file's "تاريخ".
        ['التاريخ', 'تاريخ', 'cv', 'تاريخ البيع', 'تاريخ الفاتورة', 'تاريخ الطلب',
         'تاريخ العملية', 'أنشات بتاريخ', 'انشات بتاريخ', 'أنشأت بتاريخ', 'انشأت بتاريخ',
         'تاريخ الانشاء', 'تاريخ الإنشاء'],
        // «الصنف» في ميركاتو و«القسم» في بعض ملفات المكتب = الشركة المصنّعة فعلياً.
        ['الشركة', 'الشركه', 'الصنف', 'اسم الصنف', 'القسم'],
        // Invoice/order number — same logical field, different label per source file
        // (e.g. "رقم الفاتورة" vs "رقم طلبية المذخر").
        ['رقم الفاتورة', 'رقم الفاتوره', 'رقم طلبية المذخر', 'رقم طلبيه المذخر',
         'رقم الطلبية', 'رقم الطلبيه', 'رقم الطلب'],
        TOTAL_VALUE_GROUP,
      ];
      const groupOf = (k: string) => {
        const norm = k.trim().toLowerCase();
        return ALIAS_GROUPS.find(g => g.some(alias => alias.toLowerCase() === norm));
      };

      const allKeys = new Set<string>();
      const itemCompany = buildItemCompanyMap(rows);
      const parsed = rows.map(s => {
        let raw: any = {};
        try { if (s.rawData) raw = enrichRawForExport(s, JSON.parse(s.rawData), itemCompany); } catch {}
        Object.keys(raw).forEach(k => allKeys.add(k));
        return { s, raw };
      });

      // Collapse aliased keys into one canonical header (the first literal spelling
      // encountered) and remember which literal keys feed into each header.
      const labelForGroup = new Map<string[], string>();
      const headers: string[] = [];
      const sourceKeysOf = new Map<string, string[]>();
      for (const k of allKeys) {
        if (isExcludedColumn(k)) continue;
        const grp = groupOf(k);
        if (!grp) {
          headers.push(k);
          sourceKeysOf.set(k, [k]);
          continue;
        }
        let label = labelForGroup.get(grp);
        if (!label) {
          label = k;
          labelForGroup.set(grp, label);
          headers.push(label);
          sourceKeysOf.set(label, []);
        }
        sourceKeysOf.get(label)!.push(k);
      }

      const companyKey  = headers.find(isCompanyKey);
      const itemCodeKey = headers.find(isItemCodeKey);
      const provinceKey = headers.find(h => groupOf(h) === PROVINCE_GROUP);
      const itemKey     = headers.find(h => groupOf(h) === ITEM_GROUP);
      // «رقم الفاتورة → تاريخ → المندوب → … → ملاحظة» first; unrecognised columns fall
      // after «ملاحظة» instead of appearing in their original raw-file order.
      const finalHeaders = keepSourceOrder(headers);
      const dataRows = parsed.map(({ s, raw }) => {
        const isRet = isReturnSale(s);
        const rawGet = (h: string) => {
          for (const sk of sourceKeysOf.get(h) ?? [h]) {
            const v = raw[sk];
            if (v !== undefined && v !== null && v !== '') return v;
          }
          return undefined;
        };
        return finalHeaders.map(k => {
          // عمود «_sheetName» الخام يُطبَّع هنا إلى مصدر الصف الفعلي — راجع نفس التعليق
          // في buildSheet أعلاه (يُستعمل أيضاً لتلوين الصف عبر classifyRowSource).
          if (SHEET_TAG_COL_RE.test(k)) return s.uploadedFile?.sourceSystem === 'mercato' ? 'ميركاتو' : (isRet ? 'ارجاع' : 'مبيع');
          // اسم الايتم الموحَّد من قاعدة البيانات — راجع نفس التعليق في buildSheet أعلاه.
          if (k === itemKey) return s.item?.name ?? rawGet(k) ?? '';
          // total-value group is blank on return rows in some source files — fall back to
          // whichever aliased column actually holds the return amount and show it negative
          if (isTotalPriceKey(k)) {
            const merged = toNum(rawGet(k));
            if (!merged) return '';
            const signed = isRet ? -Math.abs(merged) : Math.abs(merged);
            return round2(convertSaleVal(s, signed));
          }
          // "رقم المادة" carries the company code on rows where "الشركة" is blank
          // (e.g. return rows) — move it into the الشركة column instead
          if (companyKey && itemCodeKey && k === companyKey) {
            const v = rawGet(k);
            if (v !== undefined && v !== null && String(v).trim() !== '') return v;
            return rawGet(itemCodeKey) ?? '';
          }
          if (companyKey && itemCodeKey && k === itemCodeKey) return '';
          // خلية «المحافظة» فارغة في الملف الأصلي — نستنتجها من المنطقة نفسها
          // (مطابقة اسم عبر aliases، «الفلوجة» → «الأنبار» مثلاً) بدل تركها
          // فارغة، ما دامت لم تُكتب صراحةً في الصف.
          if (k === provinceKey) {
            const v = rawGet(k);
            if (v !== undefined && v !== null && String(v).trim() !== '') return v;
            return s.area?.province?.name ?? '';
          }
          let v = rawGet(k);
          if (v === undefined || v === null || v === '') return '';
          if (isDateKey(k)) return formatDateUnified(v);
          // For returns: only negate quantity/total-amount fields, keep unit price & free qty positive
          if (isRet && (isQtyKey(k) || isTotalAmountKey(k))) {
            const n = toNum(v);
            if (n !== 0) return round2(-Math.abs(n));
          }
          // Source values can carry long float artifacts (e.g. currency-converted unit prices) —
          // round to 2 decimals to match the original file's display precision
          if (typeof v === 'number') {
            const isPriceCol = /سعر|price|قيمة|مبلغ|cost|ثمن/i.test(k);
            return round2(isPriceCol ? convertSaleVal(s, v) : v);
          }
          return v;
        });
      });
      return [finalHeaders, ...dataRows];
    }

    // Fallback: no rawData
    const header = keepSourceOrder(['نوع السجل', 'اسم المندوب', 'المنطقة', 'المادة', 'الكمية', 'إجمالي القيمة ($)', 'التاريخ']);
    const dataRows = rows.map(s => {
      const isRet = isReturnSale(s);
      const valuesByHeader: Record<string, any> = {
        'نوع السجل': isRet ? 'إرجاع' : 'مبيع',
        'اسم المندوب': s.representative?.name ?? '',
        'المنطقة': s.area?.name ?? '',
        'المادة': s.item?.name ?? '',
        'الكمية': isRet ? -Math.abs(s.quantity ?? 0) : (s.quantity ?? 0),
        'إجمالي القيمة ($)': isRet ? -Math.abs(convertSaleVal(s, s.totalValue ?? 0)) : convertSaleVal(s, s.totalValue ?? 0),
        'التاريخ': formatDateUnified(s.saleDate),
      };
      return header.map(h => valuesByHeader[h] ?? '');
    });
    return [header, ...dataRows];
  };

  const fetchRowPreview = async (rowName: string, _rowType: 'area' | 'item' | 'rep') => {
    const key = rowName + _rowType;
    setRowPreviewKey(key);
    try {
      const qp = new URLSearchParams();
      if (fromDate)             qp.set('startDate', fromDate);
      if (toDate)               qp.set('endDate',   toDate);
      if (activeFileIds.length) qp.set('fileIds',   activeFileIds.join(','));
      applyMonth(qp);
      if (repMode === 'scientific' && excludePharmacy && showExcludePharmacy) qp.set('excludePharmacy', '1');
      if (repMode === 'scientific' && excludeCommercial && showExcludePharmacy) qp.set('excludeCommercial', '1');
      if (provLiqReport) setLiquidationParams(qp, provRepProvince);

      let sales: any[] = [];
      let areaCount: number | null = null;            // assigned areas (scientific only)

      if (mode === 'commercial' && commRepId) {
        const res  = await fetch(`/api/export/raw-sales?commRepIds=${commRepId}&${qp.toString()}`, { headers: authH() });
        const json = await res.json();
        sales = json.data ?? [];
      } else if (repMode === 'scientific' && sciRepId && isGroupId(sciRepId)) {
        const g = groupOf(sciRepId);
        const sRes  = await fetch(`/api/export/raw-sales?sciRepIds=${g.repIds.join(',')}&${qp.toString()}`, { headers: authH() });
        sales = (await sRes.json()).data ?? [];
      } else if (repMode === 'scientific' && sciRepId) {
        const rRes  = await fetch(`/api/scientific-reps/${sciRepId}/report?${qp.toString()}`, { headers: authH() });
        const rJson = await rRes.json();
        const d = rJson.data ?? rJson;
        areaCount = Array.isArray(d.assignedAreas) ? d.assignedAreas.length : null;
        const assignedIds: number[] = (d.assignedCommercialReps ?? []).map((r: any) => r.id).filter(Boolean);
        { // الخادم يشتقّ النطاق بنفسه (commRepIds مُهمَل مع sciRepId) — مندوب الفارمسي/ميركاتو بلا تجاريين
          const sRes  = await fetch(`/api/export/raw-sales?commRepIds=${assignedIds.join(',')}&sciRepId=${sciRepId}&${qp.toString()}`, { headers: authH() });
          const sJson = await sRes.json();
          sales = sJson.data ?? [];
        }
      }

      const repName = mode === 'commercial'
        ? (commReps.find(r => String(r.id) === commRepId)?.name ?? 'تقرير')
        : isGroupId(sciRepId) ? (marketersView ? `مسوقين ${groupOf(sciRepId).label}` : groupOf(sciRepId).label)
        : (sciRepsAll.find(r => String(r.id) === sciRepId)?.name ?? 'تقرير');

      // الشيتات: مبيعات المكتب ← ارجاعات المكتب ← مبيعات ميركاتو ← مبيعات اللكوديشن ← الكل ← الملخص.
      // «الكل» يُبنى مرة واحدة من الصفوف مرتّبة بنفس التسلسل، والأجزاء الثلاثة شرائح
      // متتالية منه بنفس ترويساته (تُحذف فقط الأعمدة الفارغة كلياً داخل الجزء) — فتبقى
      // مطابقة الأعمدة بالاسم صالحة حين يعيد المحرّر بناء «الكل» من الأجزاء. «الكل» يحوي
      // كل صفوف المبيع والإرجاع مهما كان وضع العرض، لأن «الملخص» يُعاد حسابه منه.
      const toStrRows = (rows: any[][]) => rows.map(row => row.map(v => v === null || v === undefined ? '' : String(v)));
      const { office: officeSales, mercato: mercatoSales, condition: conditionSales } = splitMercatoSales(sales);
      const officeSaleRows   = officeSales.filter(s => !isReturnSale(s));
      const officeReturnRows = officeSales.filter(s => isReturnSale(s));
      const wholeRows = toStrRows(buildMergedSheet([...officeSaleRows, ...officeReturnRows, ...mercatoSales, ...conditionSales], 'both'));
      const sliceWhole = (from: number, count: number): string[][] => {
        const [hdr = [], ...body] = wholeRows;
        const part = body.slice(from, from + count);
        if (!part.length) return [['لا توجد بيانات']];
        const keep = hdr.map((_, c) => part.some(r => (r[c] ?? '') !== ''));
        return [hdr.filter((_, c) => keep[c]), ...part.map(r => r.filter((_, c) => keep[c]))];
      };
      const partSheets: PreviewSheet[] = [
        ...(officeSales.length ? [
          { name: 'مبيعات المكتب',  rows: sliceWhole(0, officeSaleRows.length), role: 'part' as const },
          { name: 'ارجاعات المكتب', rows: sliceWhole(officeSaleRows.length, officeReturnRows.length), role: 'part' as const },
        ] : []),
        ...(mercatoSales.length ? [
          { name: 'مبيعات ميركاتو', rows: sliceWhole(officeSales.length, mercatoSales.length), role: 'part' as const },
        ] : []),
        ...(conditionSales.length ? [
          { name: 'مبيعات اللكوديشن', rows: sliceWhole(officeSales.length + mercatoSales.length, conditionSales.length), role: 'part' as const },
        ] : []),
      ];

      // ── Build the «الملخص» sheet (always full net, regardless of the data view) ──
      const targets = mode === 'commercial'
        ? (commRepId ? await fetchRepTargets('commercial', commRepId) : [])
        : (sciRepId && !isGroupId(sciRepId) ? await fetchRepTargets('scientific', sciRepId) : []);
      const summaryRows = buildSummarySheet(repName, sales, { areaCount, targets })
        .map(row => row.map(v => v === null || v === undefined ? '' : String(v)));

      // Show data in the preview/editor modal — no auto-download; user saves via "تصدير Excel" when ready
      setPreviewFileName(`${repName}_${new Date().toISOString().slice(0, 10)}.xlsx`);
      setPreviewSheets([
        ...partSheets,
        { name: 'الكل', rows: wholeRows, role: 'whole' },
        { name: 'الملخص', rows: summaryRows, noTotals: true },
      ]);
      setShowPreviewModal(true);
    } catch (err) {
      console.error('fetchRowPreview error:', err);
    } finally {
      setRowPreviewKey(null);
    }
  };

  /* ─── Export with rep selection ─── */
  // Build a SINGLE rep's Excel as a Blob (reuses the per-rep logic of doExport).
  const buildOneRepBlob = async (kind: 'sci' | 'comm', rep: Rep): Promise<{ blob: Blob; fileName: string }> => {
    const qp = new URLSearchParams();
    if (fromDate) qp.set('startDate', fromDate);
    if (toDate)   qp.set('endDate',   toDate);
    if (activeFileIds.length > 0) qp.set('fileIds', activeFileIds.join(','));
    applyMonth(qp);
    const qStr = qp.toString();

    let sales: any[] = [];
    let sciName: string | undefined;
    let areaCount: number | null = null;
    if (kind === 'comm') {
      const res = await fetch(`/api/export/raw-sales?commRepIds=${rep.id}&${qStr}`, { headers: authH() });
      sales = (await res.json()).data ?? [];
    } else {
      const rRes = await fetch(`/api/scientific-reps/${rep.id}/report?${qStr}`, { headers: authH() });
      const d = (await rRes.json()).data ?? {};
      sciName = d.scientificRep?.name ?? rep.name;
      areaCount = Array.isArray(d.assignedAreas) ? d.assignedAreas.length : null;
      const assignedIds: number[] = (d.assignedCommercialReps ?? []).map((r: any) => r.id).filter(Boolean);
      { // الخادم يشتقّ النطاق بنفسه (commRepIds مُهمَل مع sciRepId) — مندوب الفارمسي/ميركاتو بلا تجاريين
        const sRes = await fetch(`/api/export/raw-sales?commRepIds=${assignedIds.join(',')}&sciRepId=${rep.id}&${qStr}`, { headers: authH() });
        sales = (await sRes.json()).data ?? [];
      }
    }

    const rows = buildSheet(sales, sciName);
    const wb = XLSX.utils.book_new();
    const ws = XLSX.utils.aoa_to_sheet(rows);
    styleSheet(ws, rows);
    XLSX.utils.book_append_sheet(wb, ws, sanitizeSheetName(rep.name));
    // مصادر مختلطة لهذا المندوب العلمي → شيت إضافي لميركاتو وآخر لللكوديشن.
    if (kind === 'sci') {
      for (const x of extraSourceSheets(sales)) {
        const xRows = buildSheet(x.sales, sciName);
        const wsX = XLSX.utils.aoa_to_sheet(xRows);
        styleSheet(wsX, xRows);
        XLSX.utils.book_append_sheet(wb, wsX, sanitizeSheetName(`${x.label}-${sciName ?? rep.name}`));
      }
    }
    // «الملخص» sheet — same format as the رفع الملفات export
    const targets    = await fetchRepTargets(kind === 'comm' ? 'commercial' : 'scientific', rep.id);
    const summaryRows = buildSummarySheet(sciName ?? rep.name, sales, { areaCount, targets });
    const wsSummary  = XLSX.utils.aoa_to_sheet(summaryRows);
    styleSheet(wsSummary, summaryRows, [30, 12, 12, 14]);
    XLSX.utils.book_append_sheet(wb, wsSummary, 'الملخص');
    const out = XLSX.write(wb, { type: 'array', bookType: 'xlsx' });
    const fileName = `${rep.name}_${new Date().toISOString().slice(0, 10)}.xlsx`;
    return { blob: new Blob([out], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }), fileName };
  };

  // Build the rep's Excel, upload it for a tokenised link, then open their WhatsApp
  // chat with the download link in the message (wa.me can't attach files directly).
  const sendRepWhatsApp = async (kind: 'sci' | 'comm', rep: Rep) => {
    const wa = toWaNumber(rep.phone);
    if (!wa) { alert(`لا يوجد رقم واتساب محفوظ للمندوب «${rep.name}» — أضِف رقمه في صفحة المندوبين أولاً.`); return; }
    let link = '';
    try {
      setExportProgress(`${t.reports.exportProgressMsg}: ${rep.name}...`);
      setExporting(true);
      const { blob, fileName } = await buildOneRepBlob(kind, rep);
      const fd = new FormData();
      fd.append('file', blob, fileName);
      fd.append('name', fileName);
      const res = await fetch('/api/report-share', { method: 'POST', headers: { Authorization: `Bearer ${token}` }, body: fd });
      const j = await res.json();
      if (!j.success) throw new Error(j.error || 'فشل رفع الملف');
      link = `${window.location.origin}${j.url}`;
    } catch (e: any) {
      setError('فشل تجهيز/رفع ملف المندوب: ' + e.message); setExporting(false); return;
    }
    setExporting(false);
    const msg = `مرحباً ${rep.name}، إليك تقرير مبيعاتك (Excel) — اضغط الرابط للتحميل:\n${link}`;
    window.open(`https://wa.me/${wa}?text=${encodeURIComponent(msg)}`, '_blank');
  };

  const doExport = async () => {
    if (selCommIds.size === 0 && selSciIds.size === 0) {
      setError(t.reports.exportSelectError); return;
    }
    setShowExportModal(false);
    setExporting(true);
    setExportProgress(t.reports.exportPreparing);
    try {
      const wb = XLSX.utils.book_new();

      const qp = new URLSearchParams();
      if (fromDate)    qp.set('startDate', fromDate);
      if (toDate)      qp.set('endDate',   toDate);
      if (activeFileIds.length > 0) qp.set('fileIds', activeFileIds.join(','));
      applyMonth(qp);
      const qStr = qp.toString();

      const addSheet = (name: string, rows: any[][]) => {
        const ws = XLSX.utils.aoa_to_sheet(rows);
        styleSheet(ws, rows);
        XLSX.utils.book_append_sheet(wb, ws, sanitizeSheetName(name));
      };

      // ── Commercial reps ───────────────────────────────
      for (const repId of Array.from(selCommIds)) {
        const rep = commReps.find(r => r.id === repId);
        const repName = rep?.name ?? `${t.reports.exportCommType} ${repId}`;
        setExportProgress(`${t.reports.exportProgressMsg}: ${repName}...`);
        const res  = await fetch(`/api/export/raw-sales?commRepIds=${repId}&${qStr}`, { headers: authH() });
        const json = await res.json();
        const sales: any[] = json.data ?? [];
        addSheet(`${t.reports.exportCommPrefix}-${repName}`, buildSheet(sales));  // no sciRepName for commercial
        const targets = await fetchRepTargets('commercial', repId);
        addSheet(`ملخص-${repName}`, buildSummarySheet(repName, sales, { targets }));
      }

      // ── Scientific reps (show sales of their assigned commercial reps) ─
      for (const repId of Array.from(selSciIds)) {
        const rep = sciReps.find(r => r.id === repId);
        setExportProgress(`${t.reports.exportProgressMsg}: ${rep?.name ?? repId}...`);
        const rRes  = await fetch(`/api/scientific-reps/${repId}/report?${qStr}`, { headers: authH() });
        const rJson = await rRes.json();
        const d = rJson.data ?? rJson;
        const sciName       = d.scientificRep?.name ?? rep?.name ?? `${t.reports.exportSciType} ${repId}`;
        const areaCount     = Array.isArray(d.assignedAreas) ? d.assignedAreas.length : null;
        const assignedIds: number[] = (d.assignedCommercialReps ?? []).map((r: any) => r.id).filter(Boolean);
        let sales: any[] = [];
        { // الخادم يشتقّ النطاق بنفسه (commRepIds مُهمَل مع sciRepId) — مندوب الفارمسي/ميركاتو بلا تجاريين
          const sRes  = await fetch(`/api/export/raw-sales?commRepIds=${assignedIds.join(',')}&sciRepId=${repId}&${qStr}`, { headers: authH() });
          const sJson = await sRes.json();
          sales = sJson.data ?? [];
        }
        addSheet(`${t.reports.exportSciPrefix}-${sciName}`, buildSheet(sales, sciName));  // pass sciRepName
        // مصادر مختلطة لهذا المندوب العلمي → شيت إضافي لميركاتو وآخر لللكوديشن.
        for (const x of extraSourceSheets(sales)) addSheet(`${x.label}-${sciName}`, buildSheet(x.sales, sciName));
        const targets = await fetchRepTargets('scientific', repId);
        addSheet(`ملخص-${sciName}`, buildSummarySheet(sciName, sales, { areaCount, targets }));
      }

      setExportProgress(t.reports.exportSavingFile);
      XLSX.writeFile(wb, `${t.reports.exportFileName}_${new Date().toISOString().slice(0,10)}.xlsx`);
    } catch (e: any) {
      setError(t.reports.exportFailed + e.message);
    } finally {
      setExporting(false);
      setExportProgress('');
    }
  };

  const renderBreakdownTable = (rows: BreakdownRow[], totalValue: number, nameLabel: string, hideQtyCols = false, forceMode?: 'qty' | 'value') => {
    const hasRep   = rows.some(r => r.repName);
    const salesRows = rows.filter(r => !r.isZero);
    const zeroRows  = rows.filter(r => r.isZero);
    const effShowQtyBD = forceMode ? forceMode === 'qty' : !hideQtyCols;
    const effShowValBD = forceMode ? forceMode === 'value' : hideQtyCols;
    const colCount = hasRep ? 4 : 3;
    const thBD: React.CSSProperties = isMobile
      ? { fontSize: 11, padding: '6px 5px', whiteSpace: 'nowrap', verticalAlign: 'middle', textAlign: 'center' }
      : { fontSize: 13, padding: '9px 10px', whiteSpace: 'nowrap', fontWeight: 700, verticalAlign: 'middle', textAlign: 'center' };
    const tdBD: React.CSSProperties = isMobile
      ? { fontSize: 12, padding: '6px 5px', textAlign: 'center', verticalAlign: 'middle' }
      : { fontSize: 14, padding: '9px 10px', textAlign: 'center', verticalAlign: 'middle' };
    const tdNameBD: React.CSSProperties = isMobile
      ? { fontSize: 12, padding: '6px 5px', wordBreak: 'break-word', whiteSpace: 'normal', verticalAlign: 'middle' }
      : { fontSize: 14, padding: '9px 10px', fontWeight: 600, verticalAlign: 'middle' };
    const tdRepBD: React.CSSProperties = isMobile
      ? { fontSize: 11, padding: '6px 4px', textAlign: 'center', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', color: '#4f46e5', fontWeight: 600, verticalAlign: 'middle' }
      : { fontSize: 13, padding: '9px 10px', textAlign: 'center', color: '#4f46e5', fontWeight: 600, verticalAlign: 'middle' };
    return (
    <>
    <div style={{ overflow: isMobile ? 'hidden' : 'auto' }}>
      <table style={{ width: '100%', borderCollapse: 'collapse', tableLayout: isMobile ? 'fixed' : 'auto' }}>
        <colgroup>
          <col style={{ width: isMobile ? 26 : 36 }} />
          <col />
          {hasRep && <col style={{ width: isMobile ? 60 : undefined }} />}
          {effShowQtyBD && <col style={{ width: isMobile ? 64 : undefined }} />}
          {effShowValBD && <col style={{ width: isMobile ? 80 : undefined }} />}
        </colgroup>
        <thead>
          <tr style={{ background: '#f8fafc', borderBottom: '2px solid #e2e8f0' }}>
            <th style={{ ...thBD, textAlign: 'center', color: '#94a3b8' }}>#</th>
            <th style={{ ...thBD, textAlign: 'right' }}>{nameLabel}</th>
            {hasRep && <th style={{ ...thBD, textAlign: 'center' }}><Icon name="person" size={13} /></th>}
            {effShowQtyBD && <th style={{ ...thBD, background: '#dbeafe', color: '#1e40af' }}>{t.reports.colQty}</th>}
            {effShowValBD && <th style={{ ...thBD, background: '#fffbeb', color: '#b45309' }}>{currColHeader}</th>}
          </tr>
        </thead>
        <tbody>
          {salesRows.map((row, i) => {
            return (
              <tr key={i} style={{ borderBottom: '1px solid #f1f5f9' }}>
                <td style={{ ...tdBD, color: '#94a3b8' }}>{i + 1}</td>
                <td style={tdNameBD}><strong>{row.name}</strong></td>
                {hasRep && <td style={tdRepBD}>{row.repName ?? '—'}</td>}
                {effShowQtyBD && <td style={{ ...tdBD, color: '#1d4ed8' }}>{fmt(row.totalQty)}</td>}
                {effShowValBD && <td style={{ ...tdBD, background: '#fffbeb', color: '#92400e' }}>{fmtVal(row.totalValue)}</td>}
              </tr>
            );
          })}
          {salesRows.length === 0 && zeroRows.length === 0 && (
            <tr><td colSpan={colCount} style={{ textAlign: 'center', color: '#94a3b8', padding: '20px 8px', fontSize: 12 }}>{t.reports.noDataTable}</td></tr>
          )}

          {/* ─── Zero-sales divider row ─── */}
          {zeroRows.length > 0 && (
            <tr>
              <td colSpan={colCount} style={{
                padding: '10px 16px',
                background: 'linear-gradient(90deg, #f8fafc 0%, #f1f5f9 100%)',
                borderTop: '2px dashed #cbd5e1',
                borderBottom: '2px dashed #cbd5e1',
                color: '#64748b',
                fontSize: '12px',
                fontWeight: 700,
                textAlign: 'center',
                letterSpacing: '0.05em',
              }}>
                <Icon name="warning" size={12} style={{ verticalAlign: 'middle', marginLeft: 4 }} /> {t.reports.zeroItemsMsg} — {zeroRows.length} {t.reports.zeroItemsUnit}
              </td>
            </tr>
          )}
          {zeroRows.map((row, i) => (
            <tr key={`zero-${i}`} style={{ background: '#fafafa', opacity: 0.75, borderBottom: '1px solid #f1f5f9' }}>
              <td style={{ ...tdBD, color: '#94a3b8' }}>{salesRows.length + i + 1}</td>
              <td style={tdNameBD}>
                <span style={{ color: '#475569', fontWeight: 500 }}>{row.name}</span>
                <span style={{ marginRight: '4px', fontSize: '10px', background: '#fee2e2', color: '#dc2626', borderRadius: '4px', padding: '1px 4px', fontWeight: 600 }}>
                  {t.reports.noSalesLabel}
                </span>
              </td>
              {hasRep && <td style={{ ...tdRepBD, color: '#94a3b8', fontWeight: 400 }}>—</td>}
              {effShowQtyBD && <td style={{ ...tdBD, color: '#94a3b8' }}>0</td>}
              {effShowValBD && <td style={{ ...tdBD, color: '#94a3b8' }}>0</td>}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
    </>
    );
  };

  // يرتّب مندوبي القائمة الثانوية حسب الشركة (نفس تجميع قائمة اختيار المندوب
  // RepSelectOptions — قائد الفريق ثم مندوبوه، فالباقون، لكل شركة بالترتيب
  // الأبجدي) بدل ترتيب صافي المبيع العشوائي، فيتضح فوراً كل شخص تابع لأي
  // شركة. يُرجع النسخة المُرتَّبة من allRepsWarehouseData + حدود كل شركة
  // (البداية وعدد الأعمدة) لعرض رأس عمود مُجمَّع (Company) يمتد فوق أعمدتها.
  //
  // leadersOnly=false (الافتراضي): يستبعد قادة الفرق تماماً من الجدول العادي —
  // بطلب المستخدم، لا يظهرون بين المندوبين. leadersOnly=true: يعرض قادة الفرق
  // فقط (زر TL) بنفس شكل الجدول/القائمة.
  //
  // companyFilter: اسم شركة واحدة ('' = الكل) — يُطبَّق على المجموعات الجاهزة
  // لا على الصفوف، فتبقى حدود spans مطابقة لعدد أعمدة cols دائماً.
  const getOrderedWarehouseColumns = (data: RepWarehouseSummary[], leadersOnly = false, companyFilter = '') => {
    const keepCompany = (cols: RepWarehouseSummary[], spans: { company: string; start: number; count: number }[]) => {
      if (!companyFilter) return { cols, spans };
      const outCols: RepWarehouseSummary[] = [];
      const outSpans: { company: string; start: number; count: number }[] = [];
      for (const s of spans) {
        if (s.company !== companyFilter) continue;
        outSpans.push({ company: s.company, start: outCols.length, count: s.count });
        outCols.push(...cols.slice(s.start, s.start + s.count));
      }
      return { cols: outCols, spans: outSpans };
    };
    const byId = new Map(data.map(r => [r.id, r]));
    const groups = groupRepsByTeam(sciReps.filter(r => byId.has(r.id)));
    const cols: RepWarehouseSummary[] = [];
    const spans: { company: string; start: number; count: number }[] = [];
    // كل من ظهر ضمن أي مجموعة (بصرف النظر عن فلترة isLeader أدناه) — يُميَّزه
    // عن التائه فعلاً (لم يرد في sciReps أصلاً)، كي لا يُعاد إقحام قادة الفرق
    // المُستبعَدين عمداً هنا ضمن دلو «أخرى» في آخر الجدول (كانا يظهران معاً).
    const matchedIds = new Set<number>();
    for (const g of groups) {
      const start = cols.length;
      for (const row of g.rows) {
        matchedIds.add(row.rep.id);
        if (row.isLeader !== leadersOnly) continue;
        const d = byId.get(row.rep.id);
        if (d) cols.push(d);
      }
      const count = cols.length - start;
      if (count > 0) spans.push({ company: g.company || 'بدون شركة', start, count });
    }
    if (leadersOnly) return keepCompany(cols, spans);
    // أي بيانات لم تَرِد في sciReps أصلاً (احتياط — نادر) تُلحَق في النهاية ضمن
    // مجموعة خاصة بها، كي يبقى مجموع أعمدة spans مطابقاً دائماً لعدد أعمدة cols.
    const leftoverStart = cols.length;
    for (const r of data) if (!matchedIds.has(r.id)) cols.push(r);
    if (cols.length > leftoverStart) spans.push({ company: 'أخرى', start: leftoverStart, count: cols.length - leftoverStart });
    return keepCompany(cols, spans);
  };

  // عرض «حسب الايتم» (مثل جدول تارگت التيم): لكل مندوب صف لكل ايتم = التارگت، المحقق
  // (صافي الكمية)، الغير محقق (المحقق − التارگت)، المبالغ. مجمَّع تحت التيم ليدر،
  // والمجموعات والمندوبون داخلها مرتَّبون تنازلياً بالمبالغ. الايتم يُطابَق بالاسم
  // (لا itemId) كي يجمع الفلتر نفس الايتم عبر حسابات الشركات المختلفة.
  type ItemViewRow = { itemName: string; target: number; achieved: number; value: number };
  type ItemViewRep = { rep: RepWarehouseSummary; rows: ItemViewRow[]; value: number; target: number; achieved: number };
  const itemKey = (n: string) => String(n || '').trim().replace(/\s+/g, ' ').toUpperCase();
  const buildItemsView = (cols: RepWarehouseSummary[]) => {
    const leaderOf = new Map<number, string>();
    for (const g of groupRepsByTeam(sciReps)) {
      let current = '';
      for (const row of g.rows) {
        if (row.isLeader) { current = row.rep.name; leaderOf.set(row.rep.id, row.rep.name); continue; }
        leaderOf.set(row.rep.id, row.isMember ? current : `بدون تيم ليدر${g.company ? ` — ${g.company}` : ''}`);
      }
    }
    const allItems = new Map<string, string>();
    const reps: (ItemViewRep & { leader: string })[] = [];
    for (const rep of cols) {
      const byItem = new Map<string, ItemViewRow>();
      const rowOf = (name: string) => {
        const k = itemKey(name);
        if (!allItems.has(k)) allItems.set(k, name);
        if (!byItem.has(k)) byItem.set(k, { itemName: allItems.get(k)!, target: 0, achieved: 0, value: 0 });
        return byItem.get(k)!;
      };
      for (const i of rep.items ?? []) { const r = rowOf(i.itemName); r.achieved += i.qty; r.value += i.value; }
      for (const t of rep.targets ?? []) rowOf(t.itemName).target += t.target;
      if (itemsViewReps.length && !itemsViewReps.includes(String(rep.id))) continue;
      let rows = [...byItem.values()].filter(r => r.target !== 0 || r.achieved !== 0 || r.value !== 0);
      if (itemsViewItems.length) rows = rows.filter(r => itemsViewItems.includes(itemKey(r.itemName)));
      if (rows.length === 0) continue;
      rows.sort((a, b) => b.value - a.value || a.itemName.localeCompare(b.itemName));
      const sum = (f: (r: ItemViewRow) => number) => rows.reduce((s, r) => s + f(r), 0);
      reps.push({ rep, rows, leader: warehouseShowLeaders ? '' : (leaderOf.get(rep.id) || 'أخرى'), value: sum(r => r.value), target: sum(r => r.target), achieved: sum(r => r.achieved) });
    }
    const groupMap = new Map<string, ItemViewRep[]>();
    for (const r of reps) { if (!groupMap.has(r.leader)) groupMap.set(r.leader, []); groupMap.get(r.leader)!.push(r); }
    const groups = [...groupMap.entries()].map(([leader, list]) => ({
      leader,
      reps: list.sort((a, b) => b.value - a.value),
      value: list.reduce((s, r) => s + r.value, 0),
      target: list.reduce((s, r) => s + r.target, 0),
      achieved: list.reduce((s, r) => s + r.achieved, 0),
    })).sort((a, b) => b.value - a.value);
    const itemOptions = [...allItems.entries()].map(([key, name]) => ({ key, name })).sort((a, b) => a.name.localeCompare(b.name));
    return { groups, itemOptions };
  };

  // صورة المصفوفة كاملة (بلا قصّ التمرير): نسخة خارج الشاشة بعرضها الكامل ثم html2canvas.
  const saveItemsMatrixImage = async () => {
    const src = itemsMatrixRef.current;
    if (!src || itemsImgBusy) return;
    setItemsImgBusy(true);
    const clone = src.cloneNode(true) as HTMLElement;
    clone.style.maxHeight = 'none'; clone.style.overflow = 'visible';
    const wrap = document.createElement('div');
    wrap.setAttribute('dir', 'rtl');
    const table = src.querySelector('table');
    wrap.style.cssText = `position:fixed;top:0;left:-99999px;background:#fff;padding:16px;font-family:Arial,Tahoma,sans-serif;width:${(table?.scrollWidth ?? src.scrollWidth) + 34}px;box-sizing:border-box;`;
    wrap.appendChild(clone);
    document.body.appendChild(wrap);
    try {
      const html2canvas = (await import('html2canvas')).default;
      const canvas = await html2canvas(wrap, { backgroundColor: '#ffffff', scale: 2, useCORS: true, logging: false, width: wrap.offsetWidth, windowWidth: wrap.offsetWidth });
      const blob: Blob | null = await new Promise(res => canvas.toBlob(b => res(b), 'image/png'));
      if (!blob) throw new Error('تعذّر إنشاء الصورة');
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = `مبيعات-المندوبين-حسب-الايتم_${new Date().toISOString().slice(0, 10)}.png`;
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 5000);
    } catch (err: any) { setError(err?.message || 'تعذّر حفظ الصورة'); }
    finally { wrap.remove(); setItemsImgBusy(false); }
  };

  // يحوّل بيانات القائمة (مندوب لكل صف، بعد ترتيبها حسب الشركة) إلى شكل جدول
  // محوري: صف لكل مذخر (+ صف «مكتب» للطلبيات بلا مذخر محدَّد) وعمود لكل
  // مندوب علمي — بنفس شكل شيت الإكسل المرجعي.
  const buildWarehousePivot = (data: RepWarehouseSummary[]) => {
    const warehouseNames = new Set<string>();
    data.forEach(r => r.warehouses.forEach(w => warehouseNames.add(w.name)));
    const rowNames = ['مكتب', ...[...warehouseNames].sort()];
    const rows = rowNames.map(name => {
      const cells = data.map(r => name === 'مكتب' ? r.officeOrderCount : (r.warehouses.find(w => w.name === name)?.orderCount ?? 0));
      const valueCells = data.map(r => name === 'مكتب' ? r.officeValue : (r.warehouses.find(w => w.name === name)?.value ?? 0));
      const total = cells.reduce((a, b) => a + b, 0);
      const valueTotal = valueCells.reduce((a, b) => a + b, 0);
      return { name, cells, total, valueTotal };
    }).filter(row => row.total > 0)
      .sort((a, b) => a.name === 'مكتب' ? -1 : b.name === 'مكتب' ? 1 : b.total - a.total);
    const colTotals = data.map((_, i) => rows.reduce((s, row) => s + row.cells[i], 0));
    const grandTotal = colTotals.reduce((a, b) => a + b, 0);
    const grandValueTotal = rows.reduce((s, row) => s + row.valueTotal, 0);
    return { rows, colTotals, grandTotal, grandValueTotal };
  };

  // تصدير جدول «كل المندوبين العلميين» (بشكله الحالي — قائمة أو محوري) إلى إكسل.
  // بلا أصفار ظاهرة بالخلايا الفردية (فراغ بدلها)، مرتَّب حسب الشركة، ورأس
  // العمود بالجدول المحوري ثلاثي (الشركة/الاسم/صافي المبيع) بدمج خلايا حقيقي.
  const exportWarehouseSummaryToExcel = () => {
    if (!allRepsWarehouseData || allRepsWarehouseData.length === 0) return;
    const { cols, spans } = getOrderedWarehouseColumns(allRepsWarehouseData, warehouseShowLeaders, warehouseCompanyFilter);
    const wb = XLSX.utils.book_new();
    const blank = (n: number) => (n === 0 ? '' : n);
    if (warehouseViewMode === 'items') {
      const cv = (n: number) => +convertVal(n).toFixed(2);
      const { groups } = buildItemsView(cols);
      const header = [warehouseShowLeaders ? 'قادة الفرق' : 'اسم التيم ليدر', repColumnLabel, 'اسم المادة', 'التارگت', 'الغير محقق', 'المحقق', 'نسبة التحقيق', `المبالغ (${fileCurrencyMode === 'USD' ? '$' : 'د.ع'})`];
      const body: any[][] = [];
      const merges: any[] = [];
      for (const g of groups) {
        const gStart = body.length + 1;
        for (const r of g.reps) {
          const rStart = body.length + 1;
          r.rows.forEach((row, i) => body.push([
            i === 0 && r === g.reps[0] ? g.leader : '', i === 0 ? r.rep.name : '', row.itemName,
            blank(row.target), row.target > 0 ? row.achieved - row.target : '', row.achieved,
            row.target > 0 ? `${Math.round((row.achieved / row.target) * 100)}%` : '', cv(row.value),
          ]));
          if (r.rows.length > 1) merges.push({ s: { r: rStart, c: 1 }, e: { r: body.length, c: 1 } });
        }
        if (body.length + 1 - gStart > 1) merges.push({ s: { r: gStart, c: 0 }, e: { r: body.length, c: 0 } });
      }
      const all = groups.flatMap(g => g.reps.flatMap(r => r.rows));
      const tTarget = all.reduce((s, r) => s + r.target, 0);
      const tAch = all.reduce((s, r) => s + r.achieved, 0);
      body.push(['الإجمالي', '', '', blank(tTarget), '', tAch, '', cv(all.reduce((s, r) => s + r.value, 0))]);
      const aoa: any[][] = [header, ...body];
      const ws = XLSX.utils.aoa_to_sheet(aoa);
      styleSheet(ws, aoa, [26, 24, 34, 11, 12, 11, 12, 18]);
      ws['!merges'] = merges;
      for (let r = 1; r <= body.length; r++) applyNumFmt(ws, XLSX.utils.encode_cell({ r, c: 7 }));
      XLSX.utils.book_append_sheet(wb, ws, sanitizeSheetName('حسب الايتم'));
      XLSX.writeFile(wb, `مبيعات-المندوبين-حسب-الايتم_${new Date().toISOString().slice(0, 10)}.xlsx`);
      return;
    }
    if (warehouseViewMode === 'pivot') {
      const { rows, colTotals, grandTotal, grandValueTotal } = buildWarehousePivot(cols);
      const nameCol = 0;
      const totalCol1 = 1 + cols.length;
      const totalCol2 = 2 + cols.length;
      // خلايا totalCol1/totalCol2 مدمجة رأسياً (الصفوف 0-2)، فنصّها الظاهر
      // يجب أن يكون في الصف الأول (companyRow) — المحتوى بصفوف الدمج التالية
      // يبقى فارغاً وإلا اختفى بصرياً خلف الدمج.
      // صافي المبيع محفوظ بالخادم بالدولار دائماً (توحيد عملات الملفات) — بلا
      // تحويل هنا يصدَّر الرقم الخام بالدولار فوق عمود اسمه «دينار»، فيبدو
      // مضاعَفاً/مغلوطاً حين يكون وضع العرض الحالي ديناراً. نفس convertVal
      // المستعملة في fmtVal لعرض الشاشة (fileCurrencyMode/fileSourceCurrency).
      const cv = (n: number) => +convertVal(n).toFixed(2);
      const valueColLabel = `إجمالي صافي القيمة (${fileCurrencyMode === 'USD' ? '$' : 'د.ع'})`;
      const companyRow = ['اسم المذخر', ...cols.map(() => ''), 'إجمالي الطلبيات', valueColLabel];
      spans.forEach(s => { companyRow[1 + s.start] = s.company; });
      const nameRow  = ['', ...cols.map(c => c.name), '', ''];
      const netRow   = ['', ...cols.map(c => cv(c.netValue)), '', ''];
      const body = rows.map(row => [row.name, ...row.cells.map(blank), row.total, cv(row.valueTotal)]);
      const officeGrand    = cols.reduce((s, c) => s + c.officeOrderCount, 0);
      const warehouseGrand = cols.reduce((s, c) => s + c.warehouseOrderCount, 0);
      const footerOffice    = ['إجمالي المكتب',  ...cols.map(c => blank(c.officeOrderCount)),    officeGrand,    ''];
      const footerWarehouse = ['إجمالي المذاخر', ...cols.map(c => blank(c.warehouseOrderCount)), warehouseGrand, ''];
      const footerTotal     = ['الإجمالي الكلي', ...colTotals, grandTotal, cv(grandValueTotal)];
      const aoa: any[][] = [companyRow, nameRow, netRow, ...body, footerOffice, footerWarehouse, footerTotal];
      const footerTotalRow = aoa.length - 1;
      const applied = allRepsAppliedLabels(false); // أعمدة التصنيف لا تظهر بالجدول المحوري
      if (applied.length) aoa.push([], ['مطبَّق من التحليل:', applied.join(' · ')]);
      const ws = XLSX.utils.aoa_to_sheet(aoa);
      styleSheet(ws, aoa, [24, ...cols.map(() => 15), 15, 18], 3);
      ws['!merges'] = [
        { s: { r: 0, c: nameCol },   e: { r: 2, c: nameCol } },
        { s: { r: 0, c: totalCol1 }, e: { r: 2, c: totalCol1 } },
        { s: { r: 0, c: totalCol2 }, e: { r: 2, c: totalCol2 } },
        ...spans.filter(s => s.count > 1).map(s => ({ s: { r: 0, c: 1 + s.start }, e: { r: 0, c: s.start + s.count } })),
      ];
      // نفس ألوان الشركات الهادئة المستعملة على الشاشة، لكل خلايا صف الشركة
      // (الصف صفر) ضمن عمود كل شركة — كي يظهر الدمج بلون موحَّد ولا يعتمد
      // على عرض الخلية الأولى فقط في بعض قارئات الإكسل.
      spans.forEach((s, si) => {
        const fill = { patternType: 'solid', fgColor: { rgb: hexToARGB(companyColorPair(si)[1]) } };
        for (let c = 1 + s.start; c < 1 + s.start + s.count; c++) {
          const addr = XLSX.utils.encode_cell({ r: 0, c });
          if (ws[addr]) ws[addr].s = { ...ws[addr].s, fill };
        }
      });
      // فواصل الآلاف لأعمدة القيمة (صافي المبيع لكل مندوب، وإجمالي صافي القيمة
      // لكل صف/الإجمالي الكلي) — أعمدة العدّ (الطلبيات) تبقى بلا تنسيق، أرقامها
      // صغيرة ولا تحتاج فواصل.
      cols.forEach((_, ci) => applyNumFmt(ws, XLSX.utils.encode_cell({ r: 2, c: 1 + ci })));
      for (let r = 3; r < 3 + body.length; r++) applyNumFmt(ws, XLSX.utils.encode_cell({ r, c: totalCol2 }));
      applyNumFmt(ws, XLSX.utils.encode_cell({ r: footerTotalRow, c: totalCol2 }));
      XLSX.utils.book_append_sheet(wb, ws, sanitizeSheetName('مذخر × مندوب'));
    } else {
      const cv = (n: number) => +convertVal(n).toFixed(2);
      const companyById = new Map(sciReps.map(r => [r.id, r.company || 'بدون شركة']));
      const header = ['#', 'الشركة', repColumnLabel, `صافي المبيع (${fileCurrencyMode === 'USD' ? '$' : 'د.ع'})`,
        ...warehouseClassCols.map(([, label]) => label), 'طلبيات المكتب', 'طلبيات المذخر', 'الإجمالي'];
      // نفس خانة الشاشة: العدد وتحته بين قوسين صافي مبيعه (نص بسطرين)
      const cntVal = (cnt: number, val: number) =>
        [cnt > 0 ? String(cnt) : '', val !== 0 ? `(${fmtVal(val)})` : ''].filter(Boolean).join('\n');
      const body = cols.map((r, i) => [
        i + 1, companyById.get(r.id) || '', r.name, cv(r.netValue),
        ...warehouseClassCols.map(([k]) => cv(repClassValue(r, k))),
        cntVal(r.officeOrderCount, r.officeValue), cntVal(r.warehouseOrderCount, repWarehouseValue(r)),
        r.officeOrderCount + r.warehouseOrderCount,
      ]);
      const aoa: any[][] = [header, ...body];
      const applied = allRepsAppliedLabels();
      if (applied.length) aoa.push([], ['', 'مطبَّق من التحليل:', applied.join(' · ')]);
      const ws = XLSX.utils.aoa_to_sheet(aoa);
      styleSheet(ws, aoa, [5, 18, 26, 16, ...warehouseClassCols.map(() => 16), 16, 16, 12]);
      // فواصل الآلاف لأعمدة القيمة: صافي المبيع (index 3) + أعمدة التصنيف بعده
      const officeCol = 4 + warehouseClassCols.length;
      ws['!rows'] = [{ hpt: 20 }, ...body.map(() => ({ hpt: 32 }))];
      for (let r = 1; r <= body.length; r++) {
        for (let c = 3; c <= 3 + warehouseClassCols.length; c++) applyNumFmt(ws, XLSX.utils.encode_cell({ r, c }));
        // خانتا الطلبيات: سطران (العدد ثم المبلغ) في الوسط
        for (const c of [officeCol, officeCol + 1]) {
          const cell = ws[XLSX.utils.encode_cell({ r, c })];
          if (cell) cell.s = { ...(cell.s ?? {}), alignment: { ...(cell.s?.alignment ?? {}), wrapText: true, vertical: 'center', horizontal: 'center' } };
        }
      }
      XLSX.utils.book_append_sheet(wb, ws, sanitizeSheetName(allRepsLabel));
    }
    XLSX.writeFile(wb, `مكتب-مذخر-المندوبين_${new Date().toISOString().slice(0, 10)}.xlsx`);
  };

  // جدول محوري محافظة × شركة: أعمدة = الشركات، أسطر = المحافظات، كل خلية =
  // صافي (مبيع - ارجاع) تلك الشركة في تلك المحافظة. مبني من byProvinceCompany
  // بنفس منطق صافي renderNetTable (مفتاح موحَّد بين المبيع والارجاع).
  // الأعمدة = شركات المكتب الرئيسية كلها (overallTeams، نفس شرائح «الشركة
  // الرئيسية» الظاهرة أعلى الصفحة) — ثابتة دائماً بصرف النظر عمّن له مبيع في
  // التقرير الحالي، فتظهر كل شركة بعمودها حتى لو صفراً («كل مدير شركة تظهر
  // مبيعاته» — طلب صريح) — يليها أي اسم آخر ورد في البيانات ولم يُطابَق أي تيم
  // («غير مصنّف» من الخادم)، كي يبقى مجموع كل سطر = صافي المحافظة الحقيقي ولا
  // يختفي أي مبيع بصمت. الأسطر: كل محافظة لها صافي فعلي.
  const buildProvinceCompanyPivot = () => {
    const EMPTY = { companies: [] as string[], companyTotals: [] as number[], rows: [] as { provinceName: string; cells: number[]; rowTotal: number }[], grandTotal: 0, otherIdx: -1, assignedTotal: 0 };
    if (!overallSales) return EMPTY;
    const rowKey = (r: ProvinceCompanyRow) => `${normReportName(r.provinceName)}::${normReportName(r.companyName)}`;
    const salesRows = overallSales.byProvinceCompany ?? [];
    const retRows   = overallReturns?.byProvinceCompany ?? [];
    const salesMap  = new Map(salesRows.map(r => [rowKey(r), r]));
    const retMap    = new Map(retRows.map(r => [rowKey(r), r]));
    const allKeys   = new Set([...salesRows.map(rowKey), ...retRows.map(rowKey)]);

    const netByKey = new Map<string, number>(); // "pKey::cKey" → صافي
    const provinceNames = new Map<string, string>(); // pKey → اسم للعرض
    const extraNames = new Map<string, string>();    // cKey ليس تيماً → اسم للعرض
    const teamKeys = new Set(overallTeams.map(t => normReportName(t.name)));
    for (const key of allKeys) {
      const s = salesMap.get(key), r = retMap.get(key);
      const netValue = (s?.totalValue ?? 0) - (r?.totalValue ?? 0);
      if (netValue === 0) continue;
      netByKey.set(key, netValue);
      const info = (s ?? r)!;
      provinceNames.set(normReportName(info.provinceName), info.provinceName);
      const cKey = normReportName(info.companyName);
      if (!teamKeys.has(cKey)) extraNames.set(cKey, info.companyName);
    }

    // «باقي الايتمات»: صافي مبيع الايتمات غير المُسنَدة لأي مدير شركة — يرسله
    // الخادم (byProvinceOther) عند شريحة «الكل» وحدها، فيظهر عموداً أخيراً.
    const otherNet = new Map<string, number>();
    for (const r of overallSales.byProvinceOther ?? []) {
      const pKey = normReportName(r.name);
      otherNet.set(pKey, (otherNet.get(pKey) ?? 0) + r.totalValue);
      if (!provinceNames.has(pKey)) provinceNames.set(pKey, r.name);
    }
    for (const r of overallReturns?.byProvinceOther ?? []) {
      const pKey = normReportName(r.name);
      otherNet.set(pKey, (otherNet.get(pKey) ?? 0) - r.totalValue);
      if (!provinceNames.has(pKey)) provinceNames.set(pKey, r.name);
    }
    const hasOther = [...otherNet.values()].some(v => v !== 0);

    const companies   = [...overallTeams.map(t => t.name), ...extraNames.values(), ...(hasOther ? [OTHER_ITEMS_COL] : [])];
    const companyKeys = companies.map(normReportName);
    const otherIdx = hasOther ? companies.length - 1 : -1;
    const provinceOrder = [...provinceNames.keys()];

    const rows = provinceOrder.map(pKey => {
      // عمود «باقي الايتمات» المطفأ = صفر في الحساب (لا يدخل الإجمالي) ويُعرض فارغاً.
      const cells = companyKeys.map((cKey, ci) => ci === otherIdx ? (showOther ? (otherNet.get(pKey) ?? 0) : 0) : (netByKey.get(`${pKey}::${cKey}`) ?? 0));
      const rowTotal = cells.reduce((s, v) => s + v, 0);
      return { provinceName: provinceNames.get(pKey)!, cells, rowTotal };
    }).filter(row => row.cells.some(v => v !== 0)).sort((a, b) => b.rowTotal - a.rowTotal);
    const companyTotals = companyKeys.map((_, ci) => rows.reduce((s, row) => s + row.cells[ci], 0));
    const grandTotal = companyTotals.reduce((s, v) => s + v, 0);
    // للتحقّق الذاتي أمام byProvince (ايتمات مُسنَدة فقط): المجموع بلا عمود «باقي الايتمات».
    const assignedTotal = grandTotal - (otherIdx >= 0 ? companyTotals[otherIdx] : 0);
    return { companies, companyTotals, rows, grandTotal, otherIdx, assignedTotal };
  };

  // جدول محافظة × ايتم بالكمية الصافية (مبيع - مرتجع) — نفس شرط تبويب المحافظة
  // (الايتم المُسنَد لتيم فقط). الأعمدة: الايتمات التي لها صافي غير صفري.
  const buildProvinceItemPivot = () => {
    const EMPTY = { provinces: [] as string[], provinceTotals: [] as number[], itemRows: [] as { itemName: string; cells: number[]; rowTotal: number }[], grandTotal: 0 };
    if (!overallSales) return EMPTY;
    const keyOf = (provinceName: string, itemName: string) => `${normReportName(provinceName)}::${normReportName(itemName)}`;
    const netByKey = new Map<string, number>();
    const provinceNames = new Map<string, string>();
    const itemNames = new Map<string, string>();
    const apply = (rows: ProvinceItemRow[], sign: number) => {
      for (const r of rows) {
        const k = keyOf(r.provinceName, r.itemName);
        netByKey.set(k, (netByKey.get(k) ?? 0) + sign * r.totalQty);
        provinceNames.set(normReportName(r.provinceName), r.provinceName);
        itemNames.set(normReportName(r.itemName), r.itemName);
      }
    };
    apply(overallSales.byProvinceItem ?? [], 1);
    apply(overallReturns?.byProvinceItem ?? [], -1);

    const provinceKeys = [...provinceNames.keys()]
      .map(pKey => ({ pKey, total: [...itemNames.keys()].reduce((s, iKey) => s + (netByKey.get(`${pKey}::${iKey}`) ?? 0), 0) }))
      .filter(x => x.total !== 0)
      .sort((a, b) => b.total - a.total)
      .map(x => x.pKey);
    const itemRows = [...itemNames.keys()].map(iKey => {
      const cells = provinceKeys.map(pKey => netByKey.get(`${pKey}::${iKey}`) ?? 0);
      return { itemName: itemNames.get(iKey)!, cells, rowTotal: cells.reduce((s, v) => s + v, 0) };
    }).filter(row => row.rowTotal !== 0).sort((a, b) => b.rowTotal - a.rowTotal);
    const provinces = provinceKeys.map(pKey => provinceNames.get(pKey)!);
    const provinceTotals = provinceKeys.map((_, ci) => itemRows.reduce((s, row) => s + row.cells[ci], 0));
    const grandTotal = provinceTotals.reduce((s, v) => s + v, 0);
    return { provinces, provinceTotals, itemRows, grandTotal };
  };

  const exportProvinceCompanyToExcel = () => {
    const pivot = buildProvinceCompanyPivot();
    if (pivot.rows.length === 0) return;
    // «باقي الايتمات» المطفأ لا يُصدَّر عموداً من الأصفار — يُحذف كما هو مخفيّ الأرقام بالشاشة.
    const drop = pivot.otherIdx >= 0 && !showOther ? pivot.otherIdx : -1;
    const keep = <T,>(arr: T[]) => arr.filter((_, i) => i !== drop);
    const companies = keep(pivot.companies);
    const companyTotals = keep(pivot.companyTotals);
    const rows = pivot.rows.map(r => ({ ...r, cells: keep(r.cells) }));
    const grandTotal = pivot.grandTotal;
    const cv = (n: number) => +convertVal(n).toFixed(2);
    const valueColLabel = `صافي المبيع (${fileCurrencyMode === 'USD' ? '$' : 'د.ع'})`;
    const header = ['المحافظة', ...companies, `الإجمالي (${valueColLabel})`];
    const body = rows.map(row => [row.provinceName, ...row.cells.map(cv), cv(row.rowTotal)]);
    const footer = ['الإجمالي الكلي', ...companyTotals.map(cv), cv(grandTotal)];
    const aoa = [header, ...body, footer];
    const ws = XLSX.utils.aoa_to_sheet(aoa);
    styleSheet(ws, aoa, [20, ...companies.map(() => 16), 18]);
    for (let r = 1; r < aoa.length; r++) for (let c = 1; c <= companies.length + 1; c++) applyNumFmt(ws, XLSX.utils.encode_cell({ r, c }));
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, sanitizeSheetName('المحافظات والشركات'));
    XLSX.writeFile(wb, `المحافظات-والشركات_${new Date().toISOString().slice(0, 10)}.xlsx`);
  };

  // مذاخر بغداد: صفوف مبيع تجارية بمحافظة بغداد وُسِمَت "مذخر" في عمود الصنف الخام
  // (isWarehouseSaleRow بالخادم) — جدول مسطَّح (مندوب × مذخر) لا محوري كجدول
  // المحافظات، لأن تراكيب (مندوب، مذخر) كثيرة ومتغيّرة بخلاف قائمة الشركات
  // الثابتة هناك. صافي = مبيع - ارجاع بنفس مفتاح (مندوب::مذخر::ايتم) الموحَّد
  // بين الاستدعاءين (overallSales/overallReturns byBaghdadWarehouse)، وصفوف
  // صافيها صفر تُستبعد كبقية جداول هذه الصفحة.
  type BaghdadNetRow = { repName: string; warehouseName: string; itemName: string; companyName: string; netQty: number; netValue: number };
  // صافي (مبيع - ارجاع) كل صف (مندوب × مذخر × ايتم) بمحافظة بغداد — القاعدة
  // المشتركة خلف تبويبي «مندوب × مذخر» و«حسب الايتم» أدناه، فلا يتكرر منطق
  // التصفية بينهما. صفوف صافيها صفر تُستبعد كبقية جداول هذه الصفحة.
  const buildBaghdadWarehouseNetRows = (): BaghdadNetRow[] => {
    if (!overallSales) return [];
    const rowKey = (r: BaghdadWarehouseRow) => `${normReportName(r.repName)}::${normReportName(r.warehouseName)}::${normReportName(r.itemName)}`;
    const salesRows = overallSales.byBaghdadWarehouse ?? [];
    const retRows    = overallReturns?.byBaghdadWarehouse ?? [];
    const salesMap   = new Map(salesRows.map(r => [rowKey(r), r]));
    const retMap     = new Map(retRows.map(r => [rowKey(r), r]));
    const allKeys    = new Set([...salesRows.map(rowKey), ...retRows.map(rowKey)]);

    const out: BaghdadNetRow[] = [];
    for (const key of allKeys) {
      const s = salesMap.get(key), r = retMap.get(key);
      const netQty   = (s?.totalQty   ?? 0) - (r?.totalQty   ?? 0);
      const netValue = (s?.totalValue ?? 0) - (r?.totalValue ?? 0);
      if (netQty === 0 && netValue === 0) continue;
      const info = (s ?? r)!;
      if (baghdadRepFilter && normReportName(info.repName) !== normReportName(baghdadRepFilter)) continue;
      if (baghdadWarehouseFilter && normReportName(info.warehouseName) !== normReportName(baghdadWarehouseFilter)) continue;
      out.push({ repName: info.repName, warehouseName: info.warehouseName, itemName: info.itemName, companyName: info.companyName || 'غير مصنّف', netQty, netValue });
    }
    return out;
  };

  // ترتيب عناصر (ايتم بصافي كمية/قيمة) حسب الشركة: مجموعة شركة كاملة قبل
  // التالية — ترتيب الشركات بصافي قيمتها الإجمالية تنازلياً، والايتمات داخل كل
  // شركة بصافي قيمتها تنازلياً أيضاً. طلب صريح: «كل ايتمات شركة قبل الأخرى».
  // تطبيع اسم الشركة قبل التجميع — ضروري لأن المبيع والارجاع يُجلَبان باستدعاءين
  // منفصلين (overallSales بـrecordType=sale وoverallReturns بـrecordType=return)،
  // ولكل استدعاء ذاكرة "أول صيغة واردة" خاصة به على الخادم (companyDisplayByKey
  // في reports.routes.js) — فقد تصل الشركة نفسها بصيغتين مختلفتين حرفياً (مثلاً
  // "DEVA" من جهة المبيع و"Deva" من جهة الارجاع)، فيُقسَّم ايتماتها خطأً إلى
  // قسمين منفصلين بدل قسم واحد. التطبيع هنا (نفس normReportName المستعملة أصلاً
  // لمطابقة المندوب/المذخر/الايتم بين الاستدعاءين) يوحّدهما، وصيغة العرض الثابتة
  // = أول صيغة وردت بعد الترتيب الأصلي للمصفوفة.
  const sortByCompanyGroup = <T extends { companyName: string; netValue: number }>(items: T[]): T[] => {
    const companyTotals  = new Map<string, number>(); // مفتاح مطبَّع → مجموع صافي القيمة
    const companyDisplay = new Map<string, string>();  // مفتاح مطبَّع → صيغة العرض الثابتة
    for (const it of items) {
      const key = normReportName(it.companyName);
      companyTotals.set(key, (companyTotals.get(key) ?? 0) + it.netValue);
      if (!companyDisplay.has(key)) companyDisplay.set(key, it.companyName);
    }
    return items
      .map(it => { const key = normReportName(it.companyName); return { it, key, display: companyDisplay.get(key)! }; })
      .sort((a, b) =>
        (companyTotals.get(b.key)! - companyTotals.get(a.key)!) ||
        a.display.localeCompare(b.display, 'ar') ||
        (b.it.netValue - a.it.netValue))
      .map(({ it, display }) => ({ ...it, companyName: display }));
  };

  const buildBaghdadWarehouseRows = () => {
    type ItemBreakdown = { itemName: string; companyName: string; netQty: number; netValue: number };
    type WhRow = { key: string; repName: string; warehouseName: string; netQty: number; netValue: number; items: ItemBreakdown[] };

    const byWarehouse = new Map<string, WhRow>(); // "مندوب::مذخر" → صف
    for (const info of buildBaghdadWarehouseNetRows()) {
      const whKey = `${normReportName(info.repName)}::${normReportName(info.warehouseName)}`;
      if (!byWarehouse.has(whKey)) {
        byWarehouse.set(whKey, { key: whKey, repName: info.repName, warehouseName: info.warehouseName, netQty: 0, netValue: 0, items: [] });
      }
      const row = byWarehouse.get(whKey)!;
      row.netQty   += info.netQty;
      row.netValue += info.netValue;
      row.items.push({ itemName: info.itemName, companyName: info.companyName, netQty: info.netQty, netValue: info.netValue });
    }

    const warehouseRows = [...byWarehouse.values()].map(row => ({ ...row, items: sortByCompanyGroup(row.items) }));

    // تجميع المذاخر بالتوالي تحت مندوبها: كل مندوب وكل مذاخره تباعاً قبل الانتقال
    // لمندوب آخر — طلب صريح. ترتيب المندوبين فيما بينهم بمجموع صافي مبيعهم
    // تنازلياً، وترتيب مذاخر كل مندوب بصافي قيمتها تنازلياً (نفس الترتيب القديم
    // لكن ضمن حدود المندوب لا عبر كل الصفوف).
    const byRep = new Map<string, { repName: string; total: number; rows: WhRow[] }>();
    for (const row of warehouseRows) {
      const rKey = normReportName(row.repName);
      if (!byRep.has(rKey)) byRep.set(rKey, { repName: row.repName, total: 0, rows: [] });
      const g = byRep.get(rKey)!;
      g.total += row.netValue;
      g.rows.push(row);
    }
    return [...byRep.values()]
      .sort((a, b) => b.total - a.total)
      .flatMap(g => g.rows.sort((a, b) => b.netValue - a.netValue));
  };

  // تبويب «حسب الايتم»: نفس بيانات مذاخر بغداد لكن مجمَّعة بالايتم عبر كل
  // المذاخر/المندوبين معاً — "كم بِيع من هذا الايتم بكل مذاخر بغداد مجتمعة"،
  // بدل تفصيله مذخراً بمذخر. مجمّعة بالشركة بنفس منطق تفصيل الايتمات أعلاه.
  const buildBaghdadItemRows = () => {
    // warehouses: المذاخر التي اشترت الايتم (مجمَّعة بالمذخر عبر كل المندوبين) — تُعرض عند الضغط على الايتم.
    type WhPart = { warehouseName: string; netQty: number; netValue: number };
    type ItemRow = { key: string; itemName: string; companyName: string; netQty: number; netValue: number; whMap: Map<string, WhPart> };
    const byItem = new Map<string, ItemRow>();
    for (const info of buildBaghdadWarehouseNetRows()) {
      const iKey = normReportName(info.itemName);
      if (!byItem.has(iKey)) byItem.set(iKey, { key: iKey, itemName: info.itemName, companyName: info.companyName, netQty: 0, netValue: 0, whMap: new Map() });
      const row = byItem.get(iKey)!;
      row.netQty   += info.netQty;
      row.netValue += info.netValue;
      const wKey = normReportName(info.warehouseName);
      if (!row.whMap.has(wKey)) row.whMap.set(wKey, { warehouseName: info.warehouseName, netQty: 0, netValue: 0 });
      const w = row.whMap.get(wKey)!;
      w.netQty   += info.netQty;
      w.netValue += info.netValue;
    }
    return sortByCompanyGroup([...byItem.values()].map(({ whMap, ...r }) => ({
      ...r,
      warehouses: [...whMap.values()].filter(w => w.netQty !== 0 || w.netValue !== 0).sort((a, b) => (b.netQty - a.netQty) || (b.netValue - a.netValue)),
    })));
  };

  const exportBaghdadWarehouseToExcel = () => {
    const rows = buildBaghdadWarehouseRows();
    if (rows.length === 0) return;
    const cv = (n: number) => +convertVal(n).toFixed(2);
    const valueColLabel = `صافي المبيع (${fileCurrencyMode === 'USD' ? '$' : 'د.ع'})`;
    const wb = XLSX.utils.book_new();

    const summaryHeader = ['#', 'المندوب التجاري', 'المذخر', 'صافي الكمية', valueColLabel];
    const summaryBody = rows.map((row, i) => [i + 1, row.repName, row.warehouseName, row.netQty, cv(row.netValue)]);
    const summaryAoa = [summaryHeader, ...summaryBody];
    const summaryWs = XLSX.utils.aoa_to_sheet(summaryAoa);
    styleSheet(summaryWs, summaryAoa, [6, 22, 22, 14, 18]);
    for (let r = 1; r < summaryAoa.length; r++) { applyNumFmt(summaryWs, XLSX.utils.encode_cell({ r, c: 3 })); applyNumFmt(summaryWs, XLSX.utils.encode_cell({ r, c: 4 })); }
    XLSX.utils.book_append_sheet(wb, summaryWs, sanitizeSheetName('مذاخر بغداد'));

    const itemHeader = ['المندوب التجاري', 'المذخر', 'الشركة', 'الايتم', 'صافي الكمية', valueColLabel];
    const itemBody = rows.flatMap(row => row.items.map(it => [row.repName, row.warehouseName, it.companyName, it.itemName, it.netQty, cv(it.netValue)]));
    const itemAoa = [itemHeader, ...itemBody];
    const itemWs = XLSX.utils.aoa_to_sheet(itemAoa);
    styleSheet(itemWs, itemAoa, [22, 22, 18, 24, 14, 18]);
    for (let r = 1; r < itemAoa.length; r++) { applyNumFmt(itemWs, XLSX.utils.encode_cell({ r, c: 4 })); applyNumFmt(itemWs, XLSX.utils.encode_cell({ r, c: 5 })); }
    XLSX.utils.book_append_sheet(wb, itemWs, sanitizeSheetName('تفصيل الايتمات'));

    XLSX.writeFile(wb, `مذاخر-بغداد_${new Date().toISOString().slice(0, 10)}.xlsx`);
  };

  const exportBaghdadItemsToExcel = () => {
    const rows = buildBaghdadItemRows();
    if (rows.length === 0) return;
    const cv = (n: number) => +convertVal(n).toFixed(2);
    const valueColLabel = `صافي المبيع (${fileCurrencyMode === 'USD' ? '$' : 'د.ع'})`;
    const header = ['#', 'الشركة', 'الايتم', 'صافي الكمية', valueColLabel];
    const body = rows.map((row, i) => [i + 1, row.companyName, row.itemName, row.netQty, cv(row.netValue)]);
    const aoa = [header, ...body];
    const ws = XLSX.utils.aoa_to_sheet(aoa);
    styleSheet(ws, aoa, [6, 20, 28, 14, 18]);
    for (let r = 1; r < aoa.length; r++) { applyNumFmt(ws, XLSX.utils.encode_cell({ r, c: 3 })); applyNumFmt(ws, XLSX.utils.encode_cell({ r, c: 4 })); }
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, sanitizeSheetName('مذاخر بغداد - حسب الايتم'));
    const whHeader = ['الشركة', 'الايتم', 'المذخر', 'صافي الكمية', valueColLabel];
    const whAoa = [whHeader, ...rows.flatMap(row => row.warehouses.map(w => [row.companyName, row.itemName, w.warehouseName, w.netQty, cv(w.netValue)]))];
    const whWs = XLSX.utils.aoa_to_sheet(whAoa);
    styleSheet(whWs, whAoa, [20, 28, 24, 14, 18]);
    for (let r = 1; r < whAoa.length; r++) { applyNumFmt(whWs, XLSX.utils.encode_cell({ r, c: 3 })); applyNumFmt(whWs, XLSX.utils.encode_cell({ r, c: 4 })); }
    XLSX.utils.book_append_sheet(wb, whWs, sanitizeSheetName('الايتم × المذخر'));
    XLSX.writeFile(wb, `مذاخر-بغداد-حسب-الايتم_${new Date().toISOString().slice(0, 10)}.xlsx`);
  };

  return (
    <div className="page" ref={pageRootRef} tabIndex={-1} style={{ outline: 'none' }}>
      {/* ما طبّقه المساعد الصوتي — كي يعرف المستخدم ما فُتح ويصحّحه يدوياً إن لزم */}
      {(aiSalesNote || aiSalesStep !== 'done') && (
        <div style={{ display: 'flex', alignItems: 'flex-start', gap: 8, margin: '0 0 10px', padding: '8px 12px', borderRadius: 10, background: '#f5f3ff', border: '1px solid #ddd6fe', direction: 'rtl', fontSize: 13 }}>
          <span>🤖</span>
          <div style={{ flex: 1 }}>
            {aiSalesStep !== 'done'
              ? <span style={{ color: '#6d28d9', fontWeight: 600 }}>المساعد يفتح المبيعات المطلوبة…</span>
              : <>
                  <span style={{ color: '#5b21b6', fontWeight: 700 }}>
                    تم فتح: {aiSalesNote!.parts.length ? aiSalesNote!.parts.join(' · ') : 'المبيعات'}
                  </span>
                  {aiSalesNote!.warns.map((w, i) => (
                    <div key={i} style={{ color: '#b45309', marginTop: 3 }}>⚠️ {w}</div>
                  ))}
                </>}
          </div>
          {aiSalesStep === 'done' && (
            <button onClick={() => setAiSalesNote(null)} title="إخفاء"
              style={{ background: 'none', border: 'none', cursor: 'pointer', color: '#7c3aed', fontSize: 16, padding: 0, lineHeight: 1 }}>×</button>
          )}
        </div>
      )}
      {/* Mode toggle — على الهاتف تتقاسم التبويبات عرض الشاشة (أيقونة فوق الاسم) بلا تمرير جانبي */}
      <div className={isMobile ? undefined : 'm-scroll-row'} style={{ display: 'flex', gap: 2, borderBottom: '1px solid #e2e8f0', alignItems: isMobile ? 'stretch' : 'flex-end', marginBottom: 0 }}>
        {([['overall','تحليل شامل','navReports'], ['scientific','مندوبين بغداد','navFms'], ['commercial',t.reports.modeCommercial,'navCommercial'], ['provinces','مندوبين المحافظات','location']] as [string,string,import('../config/icons').IconName][])
          .filter(([id]) => !((id === 'commercial' || id === 'provinces') && user?.role === 'scientific_rep') && (SHOW_COMMERCIAL_MODE || id !== 'commercial')
            && (id !== 'provinces' || provincesTabAllowed) && (id !== 'scientific' || baghdadTabAllowed))
          .map(([id, label, icon]) => (
          <button key={id} onClick={() => {
            if (id === 'provinces') { setMode('provinces'); setError(''); setProvRepOpen(false); }
            if (id === 'overall') { setMode('overall'); setError(''); setOverallSales(null); setOverallReturns(null); setShowOverallTargets(false); }
            // التبديل كان يمسح التقرير بلا إعادة تحميل، فيبقى التبويب فارغاً حتى
            // يضغط المستخدم «تحليل». نحمّله فوراً بمندوب محفوظ أو بأول مندوب.
            if (id === 'scientific') {
              setMode('scientific'); setError(''); setSciReport(null);
              const rid = defaultSciPick(sciRepId);
              if (rid) { if (rid !== sciRepId) setSciRepId(rid); loadSciReport(rid); }
            }
            if (id === 'commercial') {
              setMode('commercial'); setError(''); setCommReport(null);
              const rid = autoPickRep(commRepId, commReps);
              if (rid) { if (rid !== commRepId) setCommRepId(rid); loadCommReport(rid); }
            }
          }} style={{
            padding: '8px 16px', border: 'none', borderRadius: '4px 4px 0 0', cursor: 'pointer',
            background: 'transparent',
            color: mode === id ? '#111827' : '#6b7280',
            fontWeight: mode === id ? 700 : 400, fontSize: 13,
            borderBottom: mode === id ? '2px solid #111827' : '2px solid transparent',
            marginBottom: -1, display: 'inline-flex', alignItems: 'center', gap: 6,
            ...(isMobile ? {
              flex: '1 1 0', minWidth: 0, flexDirection: 'column' as const, justifyContent: 'center',
              gap: 3, padding: '7px 1px 8px', fontSize: 12, lineHeight: 1.25,
              whiteSpace: 'normal' as const, textAlign: 'center' as const,
            } : {}),
          }}>
            <Icon name={icon} size={isMobile ? 16 : 14} /> {isMobile ? <span>{label}</span> : label}
          </button>
        ))}
      </div>

      {/* Filters Card */}
      {mode !== 'provinces' && (
      <div className="filter-card">
        {/* علميين / مسوقين — سطر مستقل فوق بقية أدوات التحليل */}
        {mode === 'scientific' && canToggleRepKind && !isMarketersManager && (
          <div style={{ display: 'flex', gap: 2, background: '#f1f5f9', borderRadius: 8, padding: 2, alignSelf: 'flex-start', width: 'fit-content', marginBottom: 8 }}>
            {([['scientific', '🩺 العلميين'], ['pharmacy', '🏪 المسوقين']] as const).map(([k, label]) => (
              <button key={k} type="button"
                onClick={() => {
                  if (k === repKindView) return;
                  setRepKindView(k);
                  try { sessionStorage.setItem('rpt_repKind', k); } catch { /* ignore */ }
                  const rid = defaultSciPick('', filterByKind(sciRepsAll, k), canToggleRepKind && k === 'pharmacy');
                  setQuickCompany(null);
                  const nextList = filterByKind(sciRepsAll, k);
                  setSciRepId(rid); setSciReport(null);
                  if (rid) { setReportView(getDefaultReportView()); loadSciReport(rid, { list: nextList }); }
                }}
                style={{
                  border: 'none', borderRadius: 6, padding: '3px 10px', fontSize: 12, cursor: 'pointer',
                  background: repKindView === k ? '#fff' : 'transparent',
                  color: repKindView === k ? '#0f172a' : '#64748b',
                  fontWeight: repKindView === k ? 700 : 500,
                  boxShadow: repKindView === k ? '0 1px 2px rgba(0,0,0,.08)' : 'none',
                }}>{label}</button>
            ))}
          </div>
        )}
        <div style={{ display: 'flex', alignItems: 'flex-start', gap: 8, flexWrap: 'wrap' }}>

          {/* Rep / file selector */}
          {mode === 'commercial' ? (
            <select className="form-input m-full" style={{ flex: '1 1 160px', maxWidth: 280 }} value={commRepId}
              onChange={e => {
                // إفلات التركيز فور الاختيار — وإلا يبقى select محتفظاً بالتركيز
                // (سلوك المتصفح الطبيعي) فتتجاهله اختصارات لوحة المفاتيح أدناه
                // (الأسهم/Enter) بلا داعٍ حتى ينقر المستخدم مكاناً آخر.
                e.target.blur();
                setCommRepId(e.target.value); if (e.target.value) { setReportView(getDefaultReportView()); loadCommReport(e.target.value); }
              }}>
              <option value="">-- {t.reports.selectCommRep} --</option>
              {commReps.map(r => <option key={r.id} value={r.id}>{r.name}</option>)}
            </select>
          ) : mode === 'scientific' ? (
            <div className="m-full" style={{ flex: '1 1 160px', maxWidth: 280, display: 'flex', flexDirection: 'column', gap: 3 }}>
            <select className="form-input" style={{ width: '100%' }} value={sciRepId}
              onChange={e => {
                e.target.blur();
                setSciRepId(e.target.value); setLinkAskId(e.target.value); if (e.target.value) { setReportView(getDefaultReportView()); loadSciReport(e.target.value); }
              }}>
              <option value="">-- {marketersView ? 'اختر مسوّقاً' : t.reports.selectSciRep} --</option>
              {canToggleRepKind && (
                <optgroup label="المجموع">
                  {marketersView && <option value="grp:all">🏙️ بغداد — كل المسوقين</option>}
                  {[...new Set(sciReps.map(r => r.company).filter(Boolean))].map(co => (
                    <option key={co as string} value={`grp:${co}`}>{marketersView ? '📍' : '🏭'} {co} — كل من تحتها</option>
                  ))}
                </optgroup>
              )}
              <RepSelectOptions reps={sciReps} />
            </select>
            </div>
          ) : (
            <div className="m-full" style={{ position: 'relative', flex: '1 1 240px', maxWidth: 420 }}>
              <button
                type="button"
                className="form-input"
                onClick={() => setOverallFilesOpen(o => !o)}
                style={{ width: '100%', textAlign: 'right', cursor: 'pointer', display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, background: '#fff' }}
              >
                <span style={{ color: '#6b7280', fontSize: 11 }}>{overallFilesOpen ? '▲' : '▼'}</span>
                <span style={{ whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis', flex: 1 }}>
                  {overallFileIds.length === 0
                    ? '-- اختر ملف(ات) --'
                    : overallFileIds.length === 1
                      ? (() => {
                          // نفس اسم الإكسل قد يتكرر لملفات مختلفة (رفع نفس
                          // الملف أكثر من مرة) — الاسم وحده لا يميّز، فنضيف
                          // عدد الصفوف والتاريخ كما في قائمة التحديد أدناه.
                          const sel = availableFiles.find(f => f.id === overallFileIds[0]);
                          if (!sel) return `ملف ${overallFileIds[0]}`;
                          const meta = [sel.rowCount != null ? `${sel.rowCount} صف` : '', sel.uploadedAt ? new Date(sel.uploadedAt).toLocaleDateString('ar-IQ') : '']
                            .filter(Boolean).join(' — ');
                          return meta ? `${sel.filename} (${meta})` : sel.filename;
                        })()
                      : `${overallFileIds.length} ملفات مختارة`}
                </span>
              </button>
              {overallFilesOpen && (
                <>
                  {/* click-outside backdrop */}
                  <div onClick={() => setOverallFilesOpen(false)} style={{ position: 'fixed', inset: 0, zIndex: 199 }} />
                  <div style={{ position: 'absolute', top: '100%', right: 0, left: 0, zIndex: 200, background: '#fff', border: '1px solid #d1d5db', borderRadius: 8, marginTop: 4, boxShadow: '0 8px 24px rgba(0,0,0,0.12)', maxHeight: 300, overflowY: 'auto' }}>
                    <div style={{ display: 'flex', justifyContent: 'flex-end', padding: '8px 12px', borderBottom: '1px solid #eee', fontSize: 12, position: 'sticky', top: 0, background: '#fff' }}>
                      <button type="button" onClick={() => { setOverallFileIds([]); setOverallSales(null); setOverallReturns(null); }} style={{ background: 'none', border: 'none', color: '#dc2626', cursor: 'pointer', fontWeight: 700 }}>إلغاء الكل</button>
                    </div>
                    {availableFiles.length === 0
                      ? <div style={{ padding: 12, color: '#9ca3af', fontSize: 13 }}>لا توجد ملفات مفعّلة — فعّل ملفات من «رفع الملفات»</div>
                      : [
                        { key: 'office', label: '📄 ملفات المكتب', files: availableFiles.filter(f => !f.isMercato) },
                        { key: 'mercato', label: '🛒 ملفات ميركاتو', files: availableFiles.filter(f => f.isMercato) },
                      ].filter(g => g.files.length > 0).map(group => (
                        <div key={group.key}>
                          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '6px 12px', background: '#f9fafb', fontSize: 12, fontWeight: 700, color: '#374151' }}>
                            <span>{group.label}</span>
                            <button type="button" onClick={() => {
                              // اختيار ملفات مجموعة واحدة فقط (مكتب أو ميركاتو) — لا
                              // نخلطهما بنفس التحليل الشامل لأن الأرقام غير قابلة للمقارنة
                              setOverallFileIds(group.files.map(f => f.id));
                              setOverallSales(null); setOverallReturns(null); setFromDate(''); setToDate('');
                            }} style={{ background: 'none', border: 'none', color: '#059669', cursor: 'pointer', fontWeight: 700, fontSize: 12 }}>تحديد الكل</button>
                          </div>
                          {group.files.map(f => {
                            const checked = overallFileIds.includes(f.id);
                            return (
                              <label key={f.id} style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '8px 12px', cursor: 'pointer', background: checked ? '#f0fdf4' : '#fff', borderBottom: '1px solid #f3f4f6' }}>
                                <input type="checkbox" checked={checked} onChange={e => {
                                  setOverallFileIds(prev => {
                                    if (!e.target.checked) return prev.filter(id => id !== f.id);
                                    // منع خلط مكتب/ميركاتو: اختيار ملف من مجموعة مختلفة
                                    // يستبدل التحديد الحالي بدل إضافته إليه
                                    const prevFromOtherGroup = prev.some(id => {
                                      const pf = availableFiles.find(af => af.id === id);
                                      return pf && pf.isMercato !== f.isMercato;
                                    });
                                    return prevFromOtherGroup ? [f.id] : [...prev, f.id];
                                  });
                                  setOverallSales(null); setOverallReturns(null); setFromDate(''); setToDate('');
                                }} />
                                <span style={{ fontSize: 13 }}>
                                  {f.filename}{f.rowCount != null ? ` (صفوف: ${f.rowCount.toLocaleString()})` : ''}{f.uploadedAt ? ` — ${new Date(f.uploadedAt).toLocaleDateString('ar-IQ')}` : ''}
                                </span>
                              </label>
                            );
                          })}
                        </div>
                      ))}
                  </div>
                </>
              )}
            </div>
          )}

          {/* شرائح الشهر — المصدر الأساسي لتحديد الفترة بعد أن صار الملف تراكمياً.
              حقلا «من/إلى» يبقيان لمدى مخصّص داخل شهر أو عبر عدة أشهر. */}
          <MonthChips
            months={monthsState.months}
            undatedCount={monthsState.undatedCount}
            value={selMonth}
            onChange={monthsState.setMonth}
            loading={monthsState.loading}
          />

          {/* مدى تواريخ مخصّص — مطويّ افتراضياً (الشرائح كافية في الغالب). تعديل أي
              حقل يُلغي الشريحة المختارة ويعتمد المدى اليدوي. */}
          <div style={{ position: 'relative', flexShrink: 0 }}>
            <button
              type="button"
              onClick={() => setShowDatePop(v => !v)}
              title="مدى تواريخ مخصّص"
              style={{ display: 'inline-flex', alignItems: 'center', gap: 5, border: `1px solid ${selMonth === MONTH_CUSTOM ? 'var(--c-accent, #2563eb)' : '#d1d5db'}`, background: selMonth === MONTH_CUSTOM ? 'var(--c-accent-light, #eff6ff)' : '#fff', color: '#475569', borderRadius: 999, padding: isMobile ? '0 8px' : '0 10px', height: 32, fontSize: isMobile ? 11.5 : 12, cursor: 'pointer', whiteSpace: 'nowrap' }}
            >
              <Icon name="calendar" size={12} />
              {fromDate || toDate
                ? `${(fromDate || '…').slice(5).replace('-', '/')} ← ${(toDate || '…').slice(5).replace('-', '/')}`
                : 'مدى مخصّص'}
              <span style={{ fontSize: 9 }}>▾</span>
            </button>
            {showDatePop && (
              <>
                <div style={{ position: 'fixed', inset: 0, zIndex: 40 }} onClick={() => setShowDatePop(false)} />
                <div style={{ position: 'absolute', top: 'calc(100% + 6px)', insetInlineStart: 0, zIndex: 41, background: '#fff', border: '1px solid #e2e8f0', borderRadius: 10, boxShadow: '0 8px 24px rgba(0,0,0,.12)', padding: 10, display: 'flex', flexDirection: 'column', gap: 8, minWidth: 190 }}>
                  <label style={{ fontSize: 11, color: '#6b7280', display: 'flex', flexDirection: 'column', gap: 3 }}>من
                    <input type="date" value={fromDate} onChange={e => { setFromDate(e.target.value); monthsState.setMonth(MONTH_CUSTOM); }}
                      className="form-input" style={{ padding: '5px 8px', fontSize: 12.5 }} />
                  </label>
                  <label style={{ fontSize: 11, color: '#6b7280', display: 'flex', flexDirection: 'column', gap: 3 }}>إلى
                    <input type="date" value={toDate} onChange={e => { setToDate(e.target.value); monthsState.setMonth(MONTH_CUSTOM); }}
                      className="form-input" style={{ padding: '5px 8px', fontSize: 12.5 }} />
                  </label>
                  {(fromDate || toDate) && (
                    <button type="button" onClick={() => { monthsState.setMonth('all'); setShowDatePop(false); }}
                      style={{ background: 'none', border: '1px solid #d1d5db', borderRadius: 6, padding: '4px 8px', fontSize: 12, color: '#6b7280', cursor: 'pointer' }}>
                      مسح (الكل)
                    </button>
                  )}
                </div>
              </>
            )}
          </div>

          {/* مدير الشركة يرى كل بيانات شركته/تيمه دائماً دون حاجة لـ«تحليل كامل»
              (نفس استثناء نطاق الايتمات/المناطق في الباك إند) — فالزر وتحذيره
              غير ذَوَي صلة له ويُخفَيان كي لا يظهر تحذير وصول مُربِك بلا داعٍ. */}
          {mode === 'overall' && overallRawBlocked && user?.role !== 'company_manager' && (
            <span style={{ fontSize: 11, color: '#b45309', background: '#fffbeb', border: '1px solid #fcd34d', borderRadius: 8, padding: '4px 10px', whiteSpace: 'nowrap', display: 'inline-flex', alignItems: 'center', gap: 4 }}>
              <Icon name="warning" size={11} /> لا تملك صلاحية وصول على أحد الملفات المحدَّدة، فتعذَّر عرض بياناتها كاملة
            </span>
          )}
          {/* زر «تحليل كامل» — يظهر في التحليل الشامل فقط */}
          {mode === 'overall' && user?.role !== 'company_manager' && (
            <button
              onClick={() => setOverallRaw(v => !v)}
              disabled={loading}
              title={overallRaw
                ? 'الوضع الحالي: كل بيانات الملف (كل الشركات والايتمات والمناطق والمناديب) — اضغط للرجوع إلى نطاقك المحدَّد'
                : 'الوضع الحالي: نطاقك المحدَّد فقط — اضغط لتحليل كل بيانات الملف بغض النظر عن التقسيمات'}
              style={{
                // الهاتف: بنفس ارتفاع زر التاريخ وزر «تحليل» كي تجتمع الثلاثة في سطر واحد
                padding: isMobile ? '0 10px' : '7px 14px', height: isMobile ? 32 : undefined, borderRadius: isMobile ? 999 : 6, flexShrink: 0, fontSize: isMobile ? 12 : 13, fontWeight: 700,
                border: `1px solid ${overallRaw ? 'var(--c-accent)' : '#d1d5db'}`,
                background: overallRaw ? 'var(--c-accent)' : '#fff',
                color: overallRaw ? '#fff' : '#6b7280',
                cursor: loading ? 'not-allowed' : 'pointer', opacity: loading ? 0.5 : 1,
                whiteSpace: 'nowrap', display: 'inline-flex', alignItems: 'center', gap: 6,
              }}
            >
              {overallRaw ? <><Icon name="language" size={13} /> تحليل كامل</> : <><Icon name="blocked" size={13} /> نطاقي فقط</>}
            </button>
          )}

          {/* تحليل + كل المندوبين العلميين — كبسولة واحدة صغيرة */}
          <div style={{ display: 'inline-flex', alignItems: 'center', border: '1px solid #cbd5e1', borderRadius: 999, background: '#fff', overflow: 'hidden', flexShrink: 0, height: 32 }}>
            <button
              onClick={() => { sendEngagementPing('calculate', 'rep-analysis'); mode === 'commercial' ? loadCommReport() : mode === 'scientific' ? loadSciReport() : loadOverallReport(); }}
              disabled={loading}
              title="تحليل"
              style={{ padding: isMobile ? '0 10px' : '0 12px', height: '100%', border: 'none', background: 'transparent', color: '#111827', fontSize: 12, fontWeight: 700, cursor: loading ? 'not-allowed' : 'pointer', opacity: loading ? 0.5 : 1, display: 'inline-flex', alignItems: 'center', gap: 5 }}
            >
              {loading ? <><Icon name="loading" size={12} className="icon-spin" /> جاري…</> : <><Icon name="search" size={12} /> تحليل</>}
            </button>
            {mode === 'scientific' && (
              <>
                <span style={{ width: 1, alignSelf: 'stretch', background: '#e2e8f0' }} />
                <button
                  onClick={() => { setShowAllRepsWarehouseModal(true); setWarehouseCompanyFilter(''); loadAllRepsWarehouseSummary(); }}
                  title={`${allRepsLabel} — مكتب/مذخر`}
                  style={{ padding: '0 10px', height: '100%', border: 'none', background: '#eff6ff', color: '#1d4ed8', fontSize: 11.5, fontWeight: 700, cursor: 'pointer', display: 'inline-flex', alignItems: 'center', gap: 5, whiteSpace: 'nowrap' }}
                ><Icon name="pharmacy" size={13} /> {allRepsLabel}</button>
              </>
            )}
          </div>

        </div>
        {/* آخر يوم مبيع مرفوع ضمن الفترة المختارة */}
        <SalesCoverageStrip fileIds={monthFileIds} token={token} month={selMonth} fromDate={fromDate} toDate={toDate} ready={monthsReady} onPick={monthsState.setMonth} />
        {mode === 'scientific' && sciReport && sciRefreshNote}
        {/* شركات/أقسام ثم مندوبوها — بعرض البطاقة كاملاً: لكل تيم ليدر سطران فقط لمندوبيه */}
        {mode === 'scientific' && (() => {
          const groups = groupRepsByTeam(sciReps).filter(g => g.company);
          if (groups.length === 0) return null;
          const selRep = sciReps.find(r => String(r.id) === sciRepId);
          const selGroupSide = isGroupId(sciRepId) ? sciRepId.slice(4) : null;
          // المسوقون: كل الأقسام وأسماؤها ظاهرة دائماً مهما كان الاختيار (طلب 2026-11-04).
          // العلميون: أسماء الشركة المختارة فقط.
          const activeCo = quickCompany ?? (selGroupSide && selGroupSide !== 'all' ? selGroupSide : selRep ? (selRep.company || 'بدون شركة') : groups[0].company);
          const rows = marketersView ? groups.flatMap(g => g.rows) : (groups.find(g => g.company === activeCo)?.rows ?? []);
          // سطر لكل تيم ليدر: القائد أولاً ثم فاصل صغير ثم مندوبوه. من لا قائد
          // لهم يُجمعون في سطر أخير بلا قائد.
          const lines: { leader: Rep | null; members: Rep[] }[] = [];
          for (const row of rows) {
            if (row.isLeader) lines.push({ leader: row.rep as Rep, members: [] });
            else if (row.isMember && lines.length > 0) lines[lines.length - 1].members.push(row.rep as Rep);
            else {
              const last = lines[lines.length - 1];
              if (last && !last.leader) last.members.push(row.rep as Rep);
              else lines.push({ leader: null, members: [row.rep as Rep] });
            }
          }
          const faint = (on: boolean, leader = false, big = false): React.CSSProperties => ({
            background: 'none', border: 'none', padding: '0 1px', cursor: 'pointer',
            // أكبر وأثخن، بارتفاع سطر أقل فيبقى ارتفاع السطر نفسه (~20px) ولا ينزل شيء تحته
            fontSize: big ? 14 : 13.5, lineHeight: 1.5, color: on ? '#0f172a' : '#334155',
            opacity: on ? 1 : leader || big ? 0.95 : 0.9, fontWeight: on || leader || big ? 800 : 700,
            textDecoration: on ? 'underline' : 'none', textUnderlineOffset: 3,
          });
          const pick = (rep: Rep) => { setSciRepId(String(rep.id)); setLinkAskId(String(rep.id)); setReportView(getDefaultReportView()); loadSciReport(String(rep.id)); };
          // المسوقون: الضغط على «بغداد»/القسم يفتح تقرير المجموعة نفسها.
          const pickGroup = (gid: string) => { setQuickCompany(gid === 'grp:all' ? null : gid.slice(4)); setSciRepId(gid); setReportView(getDefaultReportView()); loadSciReport(gid); };
          return (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 2, marginTop: 10, paddingTop: 8, borderTop: '1px solid #f1f5f9' }}>
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0 10px' }}>
                {marketersView && (
                  <button type="button" style={faint(sciRepId === 'grp:all', false, true)} onClick={() => pickGroup('grp:all')}>بغداد</button>
                )}
                {groups.map(g => (
                  <button key={g.company} type="button" style={faint(canToggleRepKind ? sciRepId === `grp:${g.company}` : g.company === activeCo, false, true)}
                    title={canToggleRepKind ? `مبيع ${g.company} كاملاً — كل من تحتها` : undefined}
                    onClick={() => canToggleRepKind ? pickGroup(`grp:${g.company}`) : setQuickCompany(g.company)}>{g.company}</button>
                ))}
                {/* «مبيع المكتب» للمسوقين (معلومات الزبون / مذخر اليزن) صار يُضبط من السوبر أدمن
                    ← المستخدمون ← «مسوقين بغداد» (UsersDirectory.tsx). */}
              </div>
              {lines.map((ln, idx) => {
                // المندوبون على سطرين متوازنين بجانب اسم قائدهم.
                const half = Math.ceil(ln.members.length / 2);
                const memberRows = [ln.members.slice(0, half), ln.members.slice(half)].filter(r => r.length);
                return (
                  <div key={idx} style={{ display: 'flex', alignItems: 'flex-start', gap: 10, paddingTop: 4, borderTop: idx ? '1px dashed #eef2f7' : 'none' }}>
                    <div style={{ minWidth: 170, flexShrink: 0 }}>
                      {ln.leader
                        ? <button type="button" style={faint(String(ln.leader.id) === sciRepId, true)} onClick={() => pick(ln.leader!)} title={repTitle(ln.leader)}>{repLabel(ln.leader)}<ExternalLinkMark source="mercato" info={mercatoLinks.byId[ln.leader.id]} known={mercatoLinks.known('mercato')} quiet /></button>
                        : <span style={{ fontSize: 11.5, color: '#94a3b8' }}>بلا تيم ليدر</span>}
                    </div>
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 1, minWidth: 0 }}>
                      {memberRows.map((row, ri) => (
                        <div key={ri} style={{ display: 'flex', flexWrap: 'wrap', gap: '0 12px' }}>
                          {row.map(m => (
                            <button key={m.id} type="button" style={faint(String(m.id) === sciRepId)} onClick={() => pick(m)} title={repTitle(m)}>{repLabel(m)}<ExternalLinkMark source="mercato" info={mercatoLinks.byId[m.id]} known={mercatoLinks.known('mercato')} quiet /></button>
                          ))}
                        </div>
                      ))}
                    </div>
                  </div>
                );
              })}
            </div>
          );
        })()}
        {/* المندوب/المسوّق المختار ← صفحته في دوفايد لنفس الفترة (طلب 2026-12-31) */}
        {mode === 'scientific' && (() => {
          const rep = sciReps.find(r => String(r.id) === sciRepId);
          if (!rep || !marketersView) return null; // العلمي بلا زر هنا: تقاريره في «تحليل الكولات»
          const p = { info: mercatoLinks.byId[rep.id]?.dofied.ref, label: rep.name, period: dofiedPeriod(selMonth, fromDate, toDate), text: true };
          return (
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginTop: 8, fontSize: 12.5, color: '#475569' }}>
              <span>{rep.name}:</span>
              <DofiedLink kind="orders" {...p} />
              <DofiedLink kind="reports" {...p} />
            </div>
          );
        })()}
        {/* عند الضغط على اسم مندوب غير مربوط بميركاتو فقط ← زر ربط صغير (مدير الشركة وموظف المكتب) */}
        {mode === 'scientific' && !!sciRepId && linkAskId === sciRepId && !marketersView && mercatoLinks.known('mercato') && mercatoLinks.byId[Number(sciRepId)]?.mercato?.linked === false && (
          <RepLinkPrompt key={sciRepId} source="mercato" repId={Number(sciRepId)} onLinked={mercatoLinks.reload} />
        )}
      </div>
      )}

      {mode === 'provinces' && provincesTabAllowed && (
        <>
          <div className="filter-card" style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
            {canToggleRepKind && !isMarketersManager && (
              <div style={{ display: 'flex', gap: 2, background: '#f1f5f9', borderRadius: 8, padding: 2, width: 'fit-content' }}>
                {([['scientific', '🩺 العلميين'], ['pharmacy', '🏪 المسوقين']] as const).map(([k, label]) => (
                  <button key={k} type="button"
                    onClick={() => { setProvKind(k); setProvRepOpen(false); try { sessionStorage.setItem('rpt_provKind', k); } catch { /* ignore */ } }}
                    style={{
                      border: 'none', borderRadius: 6, padding: '3px 10px', fontSize: 12, cursor: 'pointer',
                      background: provKind === k ? '#fff' : 'transparent',
                      color: provKind === k ? '#0f172a' : '#64748b',
                      fontWeight: provKind === k ? 700 : 500,
                      boxShadow: provKind === k ? '0 1px 2px rgba(0,0,0,.08)' : 'none',
                    }}>{label}</button>
                ))}
              </div>
            )}
            <MonthChips months={monthsState.months} undatedCount={monthsState.undatedCount} value={selMonth} onChange={monthsState.setMonth} loading={monthsState.loading} />
            <span style={{ flex: 1 }} />
            {/* العلميون: /province-teams/all-lines — المسوقون: /scientific-reps/marketer-all-lines */}
            {(
              <button type="button" onClick={() => setShowAllProvLiq(true)}
                title="كل سطور لكوديشن المحافظات: محافظة ← مندوب ← طلبياته — لكل الأيام أو اليوم فقط، مع فلتر محافظة / مندوب / ايتم"
                style={{ border: '1px solid #0f766e', background: '#0f766e', color: '#fff', borderRadius: 999, padding: '5px 14px', fontSize: 12.5, fontWeight: 800, cursor: 'pointer', whiteSpace: 'nowrap' }}>
                🧾 لكوديشن كل المحافظات
              </button>
            )}
            <div style={{ display: 'inline-flex', border: '1px solid #cbd5e1', borderRadius: 999, overflow: 'hidden', background: '#fff' }}>
              {(['IQD', 'USD'] as const).map(c => (
                <button key={c} type="button" onClick={() => setFileCurrencyMode(c)} style={{ padding: '5px 14px', border: 'none', cursor: 'pointer', fontSize: 12, fontWeight: 700, background: fileCurrencyMode === c ? '#0f172a' : 'transparent', color: fileCurrencyMode === c ? '#fff' : '#475569' }}>{c === 'IQD' ? 'د.ع' : '$'}</button>
              ))}
            </div>
            <SalesCoverageStrip fileIds={activeFileIds} token={token} month={selMonth} fromDate={fromDate} toDate={toDate} ready={monthsReady} onPick={monthsState.setMonth} />
          </div>
          {provCondMsg && (
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, margin: '10px 0 0', padding: '8px 12px', borderRadius: 10, background: '#ecfdf5', border: '1px solid #a7f3d0', color: '#065f46', fontSize: 13, fontWeight: 600 }}>
              <span style={{ flex: 1 }}>✅ {provCondMsg}</span>
              <button type="button" onClick={() => setProvCondMsg('')} title="إخفاء"
                style={{ background: 'none', border: 'none', cursor: 'pointer', color: '#047857', fontSize: 16, padding: 0, lineHeight: 1 }}>×</button>
            </div>
          )}
          <IraqRepsMap reps={provReps} token={token} fileIds={activeFileIds} applyMonth={applyMonth} months={monthsState.months.map(m => m.ym)} ready={monthsReady} repsLoaded={sciRepsLoaded} monthKey={selMonth} fromDate={fromDate} toDate={toDate} fmtVal={fmtVal} currencyLabel={fileCurrencyMode === 'USD' ? '$' : 'د.ع'}
            repKind={canToggleRepKind ? provKind : undefined}
            scopedProvinces={isMarketersManager ? marketersScope?.provinces : undefined}
            conditionRev={provCondRev}
            onAddCondition={canProvCondition && !provLiquidation ? () => { setProvCondMsg(''); setShowProvCondition(true); } : undefined}
            onOpenRep={openProvRep}
            selectedRepId={provRepOpen ? sciRepId : null}
            selectedProvince={provRepOpen ? provRepProvince : null} />
          {provRepOpen && (
            <div ref={provReportRef} style={{ display: 'flex', alignItems: 'center', gap: 10, marginTop: 14, padding: '8px 12px', background: '#f8fafc', border: '1px solid #e2e8f0', borderRadius: 10, scrollMarginTop: 12 }}>
              <span style={{ fontSize: 14, fontWeight: 800, color: '#0f172a' }}>تقرير {sciRepsAll.find(r => String(r.id) === sciRepId)?.name ?? ''}{provLiquidation && provRepProvince ? ` — ${provRepProvince}` : ''}</span>
              {loading && <span style={{ fontSize: 12, color: '#64748b' }}>جاري التحميل…</span>}
              {!loading && sciRefreshNote}
              <span style={{ flex: 1 }} />
              <button type="button" onClick={() => setProvRepOpen(false)}
                style={{ border: '1px solid #cbd5e1', background: '#fff', borderRadius: 999, padding: '4px 12px', fontSize: 12, fontWeight: 700, color: '#475569', cursor: 'pointer' }}>إغلاق التقرير</button>
            </div>
          )}
          {showAllProvLiq && (
            <AllProvincesLiquidation token={token} fileIds={activeFileIds} applyMonth={applyMonth} fmtVal={fmtVal}
              currencyLabel={fileCurrencyMode === 'USD' ? '$' : 'د.ع'} onClose={() => setShowAllProvLiq(false)}
              marketerRepIds={provLiquidation ? undefined : provReps.map(r => Number(r.id)).filter(n => Number.isInteger(n) && n > 0)}
              scopedProvinces={isMarketersManager ? marketersScope?.provinces : undefined}
              periodLabel={selMonth === 'all' ? 'الكل' : selMonth === 'none' ? 'بلا تاريخ' : selMonth === 'custom' ? `${fromDate} إلى ${toDate}` : selMonth.replace('@', ' لغاية يوم ')} />
          )}
          {showProvCondition && token && (
            <WarehouseGapImportModal token={token} provinceMode
              onClose={() => setShowProvCondition(false)}
              onSaved={(msg) => { setShowProvCondition(false); setProvCondMsg(msg); setProvCondRev(v => v + 1); window.dispatchEvent(new CustomEvent('sales-files-changed')); }}
              onProgress={(msg) => { setProvCondMsg(msg); setProvCondRev(v => v + 1); window.dispatchEvent(new CustomEvent('sales-files-changed')); }} />
          )}
        </>
      )}

      {error && (
        <div style={{
          background: 'linear-gradient(135deg, #fff1f2 0%, #ffe4e6 100%)',
          borderLeft: '4px solid #f43f5e',
          borderRadius: '0 14px 14px 0',
          padding: '14px 18px',
          display: 'flex', alignItems: 'center', gap: 12,
          boxShadow: '0 4px 20px rgba(244,63,94,0.12)',
          marginBottom: 4,
        }}>
          <div style={{
            width: 34, height: 34, borderRadius: '50%',
            background: '#fecdd3',
            display: 'flex', alignItems: 'center', justifyContent: 'center',
            fontSize: 16, flexShrink: 0,
          }}><Icon name="warning" size={17} /></div>
          <span style={{ flex: 1, color: '#881337', fontSize: 13, fontWeight: 500 }}>{error}</span>
        </div>
      )}

      {/* ─── Overall / Comprehensive Analysis ─── */}
      {mode === 'overall' && overallSales && (() => {

        const handleOverallPreview = () => {
          // Area×item detail scoped to the active filter: selected tags → text query → whole file.
          const detailSales = hasTags ? salesTaggedRows
            : q ? overallSales!.byAreaItem.filter(r => normalise(r.areaName).includes(q) || normalise(r.itemName).includes(q))
            : overallSales!.byAreaItem;
          const detailRet = hasTags ? retTaggedRows
            : q ? (overallReturns?.byAreaItem ?? []).filter(r => normalise(r.areaName).includes(q) || normalise(r.itemName).includes(q))
            : (overallReturns?.byAreaItem ?? []);
          // Label the active filter (tag names, else the typed text) so the export is marked
          // as scoped — this is what flips `isFiltered` on inside buildOverallPreviewSheets.
          const filterLabel = hasTags ? overallSelectedTags.map(t => t.name).join('، ') : overallSearch.trim();
          const sheets = buildOverallPreviewSheets(
            { sales: salesAreasFiltered, returns: retAreasFiltered },
            { sales: salesItemsFiltered, returns: retItemsFiltered },
            filterLabel,
            { sales: detailSales, returns: detailRet },
          );
          setPreviewSheets(sheets);
          setShowPreviewModal(true);
        };

        // Smart search filter (normalises Arabic)
        const normalise = (s: string) => s.trim()
          .replace(/[\u0623\u0625\u0622\u0671]/g, '\u0627')
          .replace(/\u0629/g, '\u0647')
          .replace(/\u0640/g, '')
          .replace(/[\u064B-\u065F]/g, '')
          .replace(/\s+/g, ' ')
          .toLowerCase();

        const hasTags = overallSelectedTags.length > 0;
        const tagItemNorms    = overallSelectedTags.filter(t => t.type === 'item').map(t => normalise(t.name));
        const tagAreaNorms    = overallSelectedTags.filter(t => t.type === 'area').map(t => normalise(t.name));
        const tagCompanyNorms = overallSelectedTags.filter(t => t.type === 'company').map(t => normalise(t.name));

        // Text query — only active when no tags selected
        const q = hasTags ? '' : normalise(overallSearch);
        const filterRowsByText = (rows: BreakdownRow[]) =>
          q ? rows.filter(r => normalise(r.name).includes(q)) : rows;

        const allAreas = [...overallSales.byArea, ...(overallReturns?.byArea ?? [])];
        const areaMatch = !hasTags && q ? allAreas.some(a => normalise(a.name).includes(q)) : false;
        const itemMatch = !hasTags && q ? [...overallSales.byItem, ...(overallReturns?.byItem ?? [])].some(i => normalise(i.name).includes(q)) : false;
        const companyMatch = !hasTags && q ? overallSales.byCompany.some(c => normalise(c.name).includes(q)) : false;

        // ─── Unified tag filtering ────────────────────────────────────────────
        // Filters byAreaItem rows where ALL active tag types match simultaneously (AND logic).
        const filterTaggedRows = (byAreaItem: AreaItemRow[], byItem: BreakdownRow[]): AreaItemRow[] => {
          const companyItemNames = tagCompanyNorms.length > 0
            ? new Set(byItem.filter(r => r.companyName && tagCompanyNorms.some(cn => normalise(r.companyName!).includes(cn))).map(r => r.name))
            : null;
          return byAreaItem.filter(r => {
            // Areas: restrict rows to selected areas (AND with item/company filter)
            if (tagAreaNorms.length > 0 && !tagAreaNorms.some(na => normalise(r.areaName).includes(na))) return false;
            // Items & companies: OR logic — row passes if itemName matches any item tag OR belongs to any selected company
            const hasItemOrCompany = tagItemNorms.length > 0 || companyItemNames !== null;
            if (hasItemOrCompany) {
              const matchesItem    = tagItemNorms.length > 0 && tagItemNorms.some(ni => normalise(r.itemName).includes(ni));
              const matchesCompany = companyItemNames !== null && companyItemNames.has(r.itemName);
              if (!matchesItem && !matchesCompany) return false;
            }
            return true;
          });
        };
        const aggAreas = (rows: AreaItemRow[]): BreakdownRow[] => {
          const map = new Map<string, BreakdownRow>();
          for (const r of rows) {
            if (!map.has(r.areaName)) map.set(r.areaName, { name: r.areaName, totalQty: 0, totalValue: 0 });
            const row = map.get(r.areaName)!; row.totalQty += r.totalQty; row.totalValue += r.totalValue;
          }
          return [...map.values()].sort((a, b) => b.totalValue - a.totalValue);
        };
        const aggItems = (rows: AreaItemRow[], byItem: BreakdownRow[]): BreakdownRow[] => {
          const itemInfoMap = new Map(byItem.map(r => [r.name, r]));
          const map = new Map<string, BreakdownRow>();
          for (const r of rows) {
            if (!map.has(r.itemName)) {
              const info = itemInfoMap.get(r.itemName);
              map.set(r.itemName, { name: r.itemName, totalQty: 0, totalValue: 0, companyName: info?.companyName });
            }
            const row = map.get(r.itemName)!; row.totalQty += r.totalQty; row.totalValue += r.totalValue;
          }
          return [...map.values()].sort((a, b) => a.name.localeCompare(b.name));
        };
        const aggCompanies = (rows: AreaItemRow[], byItem: BreakdownRow[]): BreakdownRow[] => {
          const itemInfoMap = new Map(byItem.map(r => [r.name, r]));
          const map = new Map<string, BreakdownRow>();
          for (const r of rows) {
            const co = itemInfoMap.get(r.itemName)?.companyName; if (!co) continue;
            if (!map.has(co)) map.set(co, { name: co, totalQty: 0, totalValue: 0 });
            const row = map.get(co)!; row.totalQty += r.totalQty; row.totalValue += r.totalValue;
          }
          return [...map.values()].sort((a, b) => b.totalValue - a.totalValue);
        };
        // Single-text helpers (text mode only)
        const buildItemsFromArea = (byAreaItem: AreaItemRow[]): BreakdownRow[] => {
          const filtered = byAreaItem.filter(r => normalise(r.areaName).includes(q));
          return aggItems(filtered, overallSales.byItem);
        };
        const buildAreasFromItem = (byAreaItem: AreaItemRow[]): BreakdownRow[] => {
          const filtered = byAreaItem.filter(r => normalise(r.itemName).includes(q));
          return aggAreas(filtered);
        };

        // Compute filtered rows once for each dataset
        const salesTaggedRows = hasTags ? filterTaggedRows(overallSales.byAreaItem, overallSales.byItem) : [];
        const retTaggedRows   = hasTags ? filterTaggedRows(overallReturns?.byAreaItem ?? [], overallReturns?.byItem ?? []) : [];

        // Area tab filtering
        const salesAreasFiltered = hasTags
          ? aggAreas(salesTaggedRows)
          : (overallTab === 'area' && itemMatch && !areaMatch)
            ? buildAreasFromItem(overallSales.byAreaItem)
            : (overallTab === 'area' && companyMatch && !areaMatch)
              ? overallSales.byArea
              : filterRowsByText(overallSales.byArea);
        const retAreasFiltered = hasTags
          ? aggAreas(retTaggedRows)
          : (overallTab === 'area' && itemMatch && !areaMatch)
            ? buildAreasFromItem(overallReturns?.byAreaItem ?? [])
            : filterRowsByText(overallReturns?.byArea ?? []);

        // Item tab filtering
        const salesItemsFiltered = hasTags
          ? aggItems(salesTaggedRows, overallSales.byItem)
          : (overallTab === 'item' && areaMatch && !itemMatch)
            ? buildItemsFromArea(overallSales.byAreaItem)
            : filterRowsByText(overallSales.byItem);
        const retItemsFiltered = hasTags
          ? aggItems(retTaggedRows, overallReturns?.byItem ?? [])
          : (overallTab === 'item' && areaMatch && !itemMatch)
            ? buildItemsFromArea(overallReturns?.byAreaItem ?? [])
            : filterRowsByText(overallReturns?.byItem ?? []);

        // Company tab filtering
        const salesCompanyFiltered = hasTags
          ? aggCompanies(salesTaggedRows, overallSales.byItem)
          : filterRowsByText(overallSales.byCompany);
        const retCompanyFiltered = hasTags
          ? aggCompanies(retTaggedRows, overallReturns?.byItem ?? [])
          : filterRowsByText(overallReturns?.byCompany ?? []);

        // ─── Cross-tab exclusion propagation ──────────────────────────────────
        // Classify each excluded key (normalised — see normReportName) by which tab it
        // came from, and collect every RAW name variant that maps to it — the same
        // company/area/item can appear under different casing in the sales-side vs.
        // returns-side arrays (two independently-normalised backend calls), so a single
        // exact-name lookup would miss the returns-only variant.
        const excItemNames    = new Set<string>();
        const excAreaNames    = new Set<string>();
        const excCompanyNames = new Set<string>();
        if (overallExcluded.size > 0) {
          const collect = (rows: BreakdownRow[] | undefined, target: Set<string>) => {
            for (const r of rows ?? []) if (overallExcluded.has(normReportName(r.name))) target.add(r.name);
          };
          collect(overallSales.byItem,    excItemNames);
          collect(overallReturns?.byItem, excItemNames);
          collect(overallSales.byArea,    excAreaNames);
          collect(overallReturns?.byArea, excAreaNames);
          collect(overallSales.byCompany,    excCompanyNames);
          collect(overallReturns?.byCompany, excCompanyNames);
        }

        // Items that belong to excluded companies (used to propagate company exclusion)
        const itemsOfExcCompanies = excCompanyNames.size > 0
          ? new Set(overallSales.byItem.filter(r => r.companyName && excCompanyNames.has(r.companyName)).map(r => r.name))
          : new Set<string>();

        // All effective item exclusions: explicit + implied by company
        const allExcItemNames = new Set([...excItemNames, ...itemsOfExcCompanies]);

        // Areas: exclude contributions from excluded items AND excluded areas AND company-implied items
        const crossAreas = (rows: BreakdownRow[], bai: AreaItemRow[]): BreakdownRow[] => {
          if (allExcItemNames.size === 0 && excAreaNames.size === 0) return rows;
          const allowed = new Set(rows.map(r => r.name));
          const map = new Map<string, BreakdownRow>();
          for (const r of rows) map.set(r.name, { ...r, totalQty: 0, totalValue: 0 });
          for (const r of bai) {
            if (!allowed.has(r.areaName)) continue;
            if (allExcItemNames.has(r.itemName)) continue;  // item excluded
            if (excAreaNames.has(r.areaName)) continue;     // area itself excluded (keep row but zero)
            const row = map.get(r.areaName)!;
            row.totalQty += r.totalQty; row.totalValue += r.totalValue;
          }
          return [...map.values()].sort((a, b) => b.totalValue - a.totalValue);
        };

        // Items: exclude contributions from excluded areas AND hide excluded items (incl. company-implied)
        const crossItems = (rows: BreakdownRow[], bai: AreaItemRow[]): BreakdownRow[] => {
          if (excAreaNames.size === 0 && allExcItemNames.size === 0) return rows;
          // Remove items that are explicitly or implicitly (via company) excluded
          const visibleRows = allExcItemNames.size > 0 ? rows.filter(r => !allExcItemNames.has(r.name)) : rows;
          if (excAreaNames.size === 0) return visibleRows;
          // Rebuild totals subtracting excluded area contributions
          const allowed = new Set(visibleRows.map(r => r.name));
          const map = new Map<string, BreakdownRow>();
          for (const r of visibleRows) map.set(r.name, { ...r, totalQty: 0, totalValue: 0 });
          for (const r of bai) {
            if (!allowed.has(r.itemName)) continue;
            if (excAreaNames.has(r.areaName)) continue;
            const row = map.get(r.itemName)!;
            row.totalQty += r.totalQty; row.totalValue += r.totalValue;
          }
          return [...map.values()].sort((a, b) => b.totalValue - a.totalValue);
        };

        // Companies: exclude contributions from excluded items, excluded areas, and hide excluded companies
        const crossCompanies = (rows: BreakdownRow[], bai: AreaItemRow[], allItems: BreakdownRow[]): BreakdownRow[] => {
          if (allExcItemNames.size === 0 && excAreaNames.size === 0 && excCompanyNames.size === 0) return rows;
          // Remove excluded companies from the list entirely
          const visibleRows = excCompanyNames.size > 0 ? rows.filter(r => !excCompanyNames.has(r.name)) : rows;
          if (allExcItemNames.size === 0 && excAreaNames.size === 0) return visibleRows;
          const allowed = new Set(visibleRows.map(r => r.name));
          const map = new Map<string, BreakdownRow>();
          for (const r of visibleRows) map.set(r.name, { ...r, totalQty: 0, totalValue: 0 });
          // Build per-item totals excluding areas
          const itemTotals = new Map<string, { qty: number; val: number; company: string }>();
          for (const item of allItems) {
            if (allExcItemNames.has(item.name)) continue;
            const co = item.companyName;
            if (!co || !allowed.has(co)) continue;
            if (!itemTotals.has(item.name)) itemTotals.set(item.name, { qty: 0, val: 0, company: co });
          }
          for (const r of bai) {
            if (excAreaNames.has(r.areaName)) continue;
            if (allExcItemNames.has(r.itemName)) continue;
            const entry = itemTotals.get(r.itemName);
            if (!entry) continue;
            entry.qty += r.totalQty; entry.val += r.totalValue;
          }
          for (const entry of itemTotals.values()) {
            const row = map.get(entry.company);
            if (!row) continue;
            row.totalQty += entry.qty; row.totalValue += entry.val;
          }
          return [...map.values()].sort((a, b) => b.totalValue - a.totalValue);
        };

        const finalSalesAreas   = crossAreas(salesAreasFiltered,   overallSales.byAreaItem);
        const finalRetAreas     = crossAreas(retAreasFiltered,     overallReturns?.byAreaItem ?? []);
        const finalSalesItems   = crossItems(salesItemsFiltered,   overallSales.byAreaItem);
        const finalRetItems     = crossItems(retItemsFiltered,     overallReturns?.byAreaItem ?? []);
        const finalSalesCompany = crossCompanies(salesCompanyFiltered, overallSales.byAreaItem, salesItemsFiltered);
        const finalRetCompany   = crossCompanies(retCompanyFiltered,   overallReturns?.byAreaItem ?? [], retItemsFiltered);
        const toggleExcluded = (k: string) => setOverallExcluded(prev => { const n = new Set(prev); n.has(k) ? n.delete(k) : n.add(k); return n; });
        // Net qty per target item, matched tolerantly (slash/space, pack suffixes…) — see itemNameMatch.ts
        const targetActualNet = buildTargetActuals(targetData, finalSalesItems, finalRetItems);

        // ─── KPI totals: use filtered items tab (most stable aggregation) ────
        const isFiltered = hasTags || (normalise(overallSearch).length > 0);
        const activeSalesRows = finalSalesItems;
        const activeRetRows   = finalRetItems;
        const salesQ = isFiltered ? activeSalesRows.reduce((s, r) => s + r.totalQty, 0)   : overallSales.totalQuantity;
        const salesV = isFiltered ? activeSalesRows.reduce((s, r) => s + r.totalValue, 0) : overallSales.totalValue;
        const retQ   = isFiltered ? activeRetRows.reduce((s, r) => s + r.totalQty, 0)     : (overallReturns?.totalQuantity ?? 0);
        const retV   = isFiltered ? activeRetRows.reduce((s, r) => s + r.totalValue, 0)   : (overallReturns?.totalValue    ?? 0);
        const netQ   = salesQ - retQ;
        const netV   = salesV - retV;

        return (
          <>
            {/* ── Team chips ── */}
            {overallTeams.length > 1 && (
              <div style={{ marginTop: 8, marginBottom: 8 }}>
                <div style={{ fontSize: 11, fontWeight: 600, color: '#6b7280', marginBottom: 6, display: 'flex', alignItems: 'center', gap: 4 }}>
                  <Icon name="navCommercial" size={11} /> الشركة الرئيسية
                </div>
                {/* الهاتف: كل الشرائح بسطر أفقي واحد بعرض الشاشة — تتقاسم العرض بالتساوي */}
                <div style={{ display: 'flex', gap: isMobile ? 4 : 6, flexWrap: isMobile ? 'nowrap' : 'wrap', overflowX: isMobile ? 'auto' : undefined, scrollbarWidth: 'none' }}>
                  <button
                    disabled={loading}
                    onClick={() => { setOverallTeamId(null); loadOverallReport(null); }}
                    style={{
                      ...(isMobile ? { flex: '0 0 auto', whiteSpace: 'nowrap' } : {}),
                      padding: isMobile ? '4px 5px' : '5px 14px', borderRadius: 20, fontSize: isMobile ? 10.5 : 12, fontWeight: 700, cursor: loading ? 'not-allowed' : 'pointer',
                      border: `1.5px solid ${overallTeamId === null ? '#1e40af' : '#d1d5db'}`,
                      background: overallTeamId === null ? '#eff6ff' : '#fff',
                      color: overallTeamId === null ? '#1e40af' : '#6b7280',
                      opacity: loading ? 0.6 : 1,
                    }}
                  >الكل</button>
                  {overallTeams.map(team => (
                    <button
                      key={team.managerId}
                      disabled={loading}
                      title={team.managerName}
                      onClick={() => { setOverallTeamId(team.managerId); loadOverallReport(team.managerId); }}
                      style={{
                        padding: isMobile ? '4px 5px' : '5px 14px', borderRadius: 20, fontSize: isMobile ? 10.5 : 12, fontWeight: 700, cursor: loading ? 'not-allowed' : 'pointer',
                        ...(isMobile ? { flex: '1 1 auto', minWidth: 0, whiteSpace: 'nowrap' } : {}),
                        border: `1.5px solid ${overallTeamId === team.managerId ? '#1e40af' : '#d1d5db'}`,
                        background: overallTeamId === team.managerId ? '#eff6ff' : '#fff',
                        color: overallTeamId === team.managerId ? '#1e40af' : '#6b7280',
                        opacity: loading ? 0.6 : 1,
                      }}
                    >{team.name}</button>
                  ))}
                  {/* «others» — الايتمات/الشركات غير المُسنَدة لأي مدير شركة */}
                  <button
                    disabled={loading}
                    title="الايتمات والشركات غير المعيّنة لأي مدير شركة"
                    onClick={() => { setOverallTeamId(OTHERS_TEAM_ID); loadOverallReport(OTHERS_TEAM_ID); }}
                    style={{
                      padding: isMobile ? '4px 5px' : '5px 14px', borderRadius: 20, fontSize: isMobile ? 10.5 : 12, fontWeight: 700, cursor: loading ? 'not-allowed' : 'pointer',
                      ...(isMobile ? { flex: '1 1 auto', minWidth: 0, whiteSpace: 'nowrap' } : {}),
                      border: `1.5px solid ${overallTeamId === OTHERS_TEAM_ID ? '#1e40af' : '#d1d5db'}`,
                      background: overallTeamId === OTHERS_TEAM_ID ? '#eff6ff' : '#fff',
                      color: overallTeamId === OTHERS_TEAM_ID ? '#1e40af' : '#6b7280',
                      opacity: loading ? 0.6 : 1,
                    }}
                  >others</button>
                </div>
              </div>
            )}

            {/* ── KPI Summary ── */}
            <div style={{ background: '#fff', border: '1px solid #e2e8f0', borderRadius: 10, overflow: 'hidden', marginTop: 8, marginBottom: 8 }}>
              {/* Header row */}
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 1fr', borderBottom: '1px solid #e2e8f0', background: '#f8fafc' }}>
                <div style={{ padding: '8px 0', textAlign: 'center', fontSize: 12, fontWeight: 700, color: '#374151', borderLeft: '1px solid #e2e8f0' }}></div>
                <div style={{ padding: '8px 0', textAlign: 'center', fontSize: 12, fontWeight: 700, color: '#374151', borderLeft: '1px solid #e2e8f0' }}>الكمية</div>
                <div style={{ padding: '8px 0', textAlign: 'center', fontSize: 12, fontWeight: 700, color: '#374151' }}>القيمة</div>
              </div>
              {/* مبيع */}
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 1fr', borderBottom: '1px solid #f1f5f9' }}>
                <div style={{ padding: '11px 14px', fontSize: 12, fontWeight: 600, color: '#374151', borderLeft: '1px solid #f1f5f9', display: 'flex', alignItems: 'center', justifyContent: 'flex-end' }}>مبيع</div>
                <div style={{ padding: '11px 0', textAlign: 'center', fontSize: 15, fontWeight: 800, color: '#1e293b', borderLeft: '1px solid #f1f5f9' }}>{fmt(salesQ)}</div>
                <div style={{ padding: '11px 0', textAlign: 'center', fontSize: 14, fontWeight: 700, color: '#1e293b' }}>{fmtVal(salesV)}</div>
              </div>
              {/* ارجاع */}
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 1fr', borderBottom: '1px solid #f1f5f9' }}>
                <div style={{ padding: '11px 14px', fontSize: 12, fontWeight: 600, color: '#374151', borderLeft: '1px solid #f1f5f9', display: 'flex', alignItems: 'center', justifyContent: 'flex-end' }}>ارجاع</div>
                <div style={{ padding: '11px 0', textAlign: 'center', fontSize: 15, fontWeight: 800, color: '#dc2626', borderLeft: '1px solid #f1f5f9' }}>{fmt(retQ)}</div>
                <div style={{ padding: '11px 0', textAlign: 'center', fontSize: 14, fontWeight: 700, color: '#dc2626' }}>{fmtVal(retV)}</div>
              </div>
              {/* نت */}
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 1fr', background: '#f8fafc' }}>
                <div style={{ padding: '11px 14px', fontSize: 12, fontWeight: 600, color: '#374151', borderLeft: '1px solid #e2e8f0', display: 'flex', alignItems: 'center', justifyContent: 'flex-end' }}>نت</div>
                <div style={{ padding: '11px 0', textAlign: 'center', fontSize: 15, fontWeight: 800, color: netQ >= 0 ? '#065f46' : '#991b1b', borderLeft: '1px solid #e2e8f0' }}>{fmt(netQ)}</div>
                <div style={{ padding: '11px 0', textAlign: 'center', fontSize: 14, fontWeight: 700, color: netV >= 0 ? '#065f46' : '#991b1b' }}>{fmtVal(netV)}</div>
              </div>
              {/* نسبة الارجاع */}
              <div style={{ borderTop: '1px solid #e2e8f0', padding: '8px 14px', display: 'flex', alignItems: 'center', justifyContent: 'space-between', background: '#fff' }}>
                <span style={{ fontSize: 12, color: '#6b7280', fontWeight: 500 }}>نسبة الارجاع</span>
                <span style={{ fontSize: 15, fontWeight: 800, color: salesQ > 0 ? (retQ / salesQ > 0.2 ? '#dc2626' : '#374151') : '#9ca3af' }}>
                  {salesQ > 0 ? `${Math.round((retQ / salesQ) * 100)}%` : '—'}
                </span>
              </div>
              {/* صفوف بلا تاريخ في الإكسل — تُستبعد من التحليل. كان الاستبعاد صامتاً
                  فيرى المستخدم إجمالياً أقل مما في الملف بلا تفسير. */}
              {(() => {
                const undated = (overallSales?.undatedExcluded ?? 0) + (overallReturns?.undatedExcluded ?? 0);
                if (undated <= 0) return null;
                return (
                  <div
                    title="صفوف لم يحمل الإكسل لها تاريخاً، فأخذت تاريخ لحظة الرفع. تُستبعد دائماً من التحليل حتى لا يتغيّر الإجمالي بتغيّر المدى الزمني."
                    style={{ borderTop: '1px solid #e2e8f0', padding: '7px 14px', fontSize: 11, color: '#92400e', background: '#fffbeb' }}
                  >
                    ⚠️ {fmt(undated)} صف بلا تاريخ في الملف — مستبعَد من التحليل
                  </div>
                );
              })()}
            </div>

            {/* Smart search — modal style */}
            {(() => {
              const allSuggItems = [...new Set([...overallSales.byItem, ...(overallReturns?.byItem ?? [])].map(i => i.name))];
              const allSuggAreas = [...new Set([...overallSales.byArea, ...(overallReturns?.byArea ?? [])].map(a => a.name))];
              const allSuggCompanies = [...new Set(overallSales.byCompany.map(c => c.name))];
              const normaliseS = (s: string) => s.trim().replace(/[\u0623\u0625\u0622\u0671]/g, '\u0627').replace(/\u0629/g, '\u0647').replace(/\u0640/g, '').replace(/[\u064B-\u065F]/g, '').replace(/\s+/g, ' ').toLowerCase();
              const alreadySelected = new Set(overallSelectedTags.map(t => t.type + t.name));

              // Results for modal
              const mq = normaliseS(modalOverallQuery);
              const modalResults: { name: string; type: 'item' | 'area' | 'company' }[] = !mq ? [] : [
                ...allSuggCompanies.filter(n => normaliseS(n).includes(mq) && !alreadySelected.has('company' + n)).slice(0, 3).map(n => ({ name: n, type: 'company' as const })),
                ...allSuggItems.filter(n => normaliseS(n).includes(mq) && !alreadySelected.has('item' + n)).slice(0, 6).map(n => ({ name: n, type: 'item' as const })),
                ...allSuggAreas.filter(n => normaliseS(n).includes(mq) && !alreadySelected.has('area' + n)).slice(0, 5).map(n => ({ name: n, type: 'area' as const })),
              ].slice(0, 10);

              // All items/areas for empty-query browsing
              const browseItems = mq ? [] : allSuggItems.filter(n => !alreadySelected.has('item' + n)).slice(0, 6).map(n => ({ name: n, type: 'item' as const }));
              const browseAreas = mq ? [] : allSuggAreas.filter(n => !alreadySelected.has('area' + n)).slice(0, 4).map(n => ({ name: n, type: 'area' as const }));
              const browseCompanies = mq ? [] : allSuggCompanies.filter(n => !alreadySelected.has('company' + n)).slice(0, 4).map(n => ({ name: n, type: 'company' as const }));
              const displayResults = mq ? modalResults : [...browseCompanies, ...browseAreas, ...browseItems].slice(0, 10);

              // ── helpers ──
              const addTag = (name: string, type: 'item' | 'area', keepOpen: boolean) => {
                if (alreadySelected.has(type + name)) return;
                setOverallSelectedTags(prev => [...prev, { name, type }]);
                if (!keepOpen) {
                  setOverallSearch('');
                  setOverallSuggOpen(false);
                }
                // keepOpen=true → don't clear search, don't close dropdown
              };

              // Build inline suggestion list from overallSearch
              const sq = normaliseS(overallSearch);
              const suggItems: { name: string; type: 'item' | 'area' | 'company' }[] = !overallSearch.trim() ? [] : [
                ...allSuggCompanies.filter(n => normaliseS(n).includes(sq) && !alreadySelected.has('company' + n)).slice(0, 3).map(n => ({ name: n, type: 'company' as const })),
                ...allSuggAreas.filter(n => normaliseS(n).includes(sq) && !alreadySelected.has('area' + n)).slice(0, 5).map(n => ({ name: n, type: 'area' as const })),
                ...allSuggItems.filter(n => normaliseS(n).includes(sq) && !alreadySelected.has('item' + n)).slice(0, 6).map(n => ({ name: n, type: 'item' as const })),
              ].slice(0, 10);

              return (
                <div style={{ margin: '12px 0 6px' }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                    {/* Search input with suggestions */}
                    <div className="m-grow" style={{ flex: 1, maxWidth: 340, position: 'relative' }}>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 6, padding: '6px 12px', borderRadius: overallSuggOpen && suggItems.length > 0 ? '10px 10px 0 0' : 10, border: `1.5px solid ${overallSearch ? '#6366f1' : '#e2e8f0'}`, background: overallSearch ? '#f5f3ff' : '#f8fafc', boxShadow: overallSearch ? '0 0 0 3px rgba(99,102,241,0.1)' : 'none', transition: 'border-radius 0.1s' }}>
                        <Icon name="search" size={14} />
                        <input
                          value={overallSearch}
                          onChange={e => { setOverallSearch(e.target.value); setOverallSuggOpen(true); }}
                          onFocus={() => setOverallSuggOpen(true)}
                          onBlur={() => setTimeout(() => setOverallSuggOpen(false), 160)}
                          placeholder="بحث عن مادة أو منطقة..."
                          style={{ flex: 1, border: 'none', outline: 'none', background: 'transparent', fontSize: 13, color: '#1e293b', direction: 'rtl' }}
                        />
                        {overallSearch && (
                          <button onMouseDown={e => { e.preventDefault(); setOverallSearch(''); setOverallSuggOpen(false); }} style={{ background: 'none', border: 'none', cursor: 'pointer', color: '#94a3b8', fontSize: 16, padding: 0, lineHeight: 1 }}>×</button>
                        )}
                      </div>

                      {/* ── Suggestions dropdown ── */}
                      {overallSuggOpen && suggItems.length > 0 && (
                        <div style={{ position: 'absolute', top: '100%', right: 0, left: 0, background: '#fff', border: '1.5px solid #6366f1', borderTop: 'none', borderRadius: '0 0 10px 10px', boxShadow: '0 8px 24px rgba(99,102,241,0.12)', zIndex: 200, overflow: 'hidden' }}>
                          {suggItems.map((s, i) => (
                            <div key={i} style={{ display: 'flex', borderBottom: i < suggItems.length - 1 ? '1px solid #f1f5f9' : 'none' }}>
                              {/* Right half — main text — click: select + CLOSE */}
                              <div
                                onMouseDown={e => { e.preventDefault(); addTag(s.name, s.type, false); }}
                                style={{ flex: 1, padding: '9px 12px', cursor: 'pointer', fontSize: 13, color: '#1e293b', direction: 'rtl', display: 'flex', alignItems: 'center', gap: 6, userSelect: 'none', transition: 'background 0.12s' }}
                                onMouseEnter={e => (e.currentTarget.style.background = '#f5f3ff')}
                                onMouseLeave={e => (e.currentTarget.style.background = 'transparent')}
                              >
                                <span style={{ fontSize: 11, padding: '2px 6px', borderRadius: 6, background: s.type === 'area' ? '#fef9c3' : s.type === 'company' ? '#fce7f3' : '#e0e7ff', color: s.type === 'area' ? '#854d0e' : s.type === 'company' ? '#9d174d' : '#3730a3', fontWeight: 700, flexShrink: 0, display: 'inline-flex' }}>
                                  <Icon name={s.type === 'area' ? 'location' : s.type === 'company' ? 'navCommercial' : 'drug'} size={11} />
                                </span>
                                {s.name}
                              </div>
                              {/* Left half — "+" button — click: select + KEEP OPEN */}
                              <div
                                onMouseDown={e => { e.preventDefault(); addTag(s.name, s.type, true); }}
                                title="إضافة واختيار آخر"
                                style={{ width: 36, display: 'flex', alignItems: 'center', justifyContent: 'center', cursor: 'pointer', borderRight: '1px solid #e0e7ff', color: '#6366f1', fontSize: 18, fontWeight: 700, flexShrink: 0, userSelect: 'none', transition: 'background 0.12s' }}
                                onMouseEnter={e => (e.currentTarget.style.background = '#e0e7ff')}
                                onMouseLeave={e => (e.currentTarget.style.background = 'transparent')}
                              >
                                +
                              </div>
                            </div>
                          ))}
                        </div>
                      )}
                    </div>

                    <button
                      onClick={handleOverallPreview}
                      title="معاينة وتصدير التحليلات إلى Excel"
                      style={{ padding: '6px 14px', borderRadius: 8, border: '1.5px solid #10b981', background: '#f0fdf4', cursor: 'pointer', fontSize: 13, fontWeight: 700, color: '#065f46', display: 'flex', alignItems: 'center', gap: 6 }}>
                      <Icon name="export" size={13} /> تصدير
                    </button>
                  </div>

                  {/* Selected tags */}
                  {overallSelectedTags.length > 0 && (
                    <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginTop: 8 }}>
                      {overallSelectedTags.map((tag, i) => (
                        <span key={i} style={{ display: 'inline-flex', alignItems: 'center', gap: 4, padding: '3px 10px', borderRadius: 20, fontSize: 12, fontWeight: 600, background: tag.type === 'area' ? '#fef9c3' : tag.type === 'company' ? '#fce7f3' : '#e0e7ff', color: tag.type === 'area' ? '#854d0e' : tag.type === 'company' ? '#9d174d' : '#3730a3', border: `1px solid ${tag.type === 'area' ? '#fde68a' : tag.type === 'company' ? '#fbcfe8' : '#c7d2fe'}` }}>
                          <Icon name={tag.type === 'area' ? 'location' : tag.type === 'company' ? 'navCommercial' : 'drug'} size={10} /> {tag.name}
                          <button onMouseDown={e => { e.preventDefault(); setOverallSelectedTags(prev => prev.filter((_, j) => j !== i)); }} style={{ background: 'none', border: 'none', cursor: 'pointer', color: tag.type === 'area' ? '#b45309' : tag.type === 'company' ? '#be185d' : '#4338ca', fontSize: 14, padding: 0, lineHeight: 1, marginRight: 2 }}>×</button>
                        </span>
                      ))}
                      <button onMouseDown={e => { e.preventDefault(); setOverallSelectedTags([]); }} style={{ background: 'none', border: '1px solid #e2e8f0', borderRadius: 20, cursor: 'pointer', fontSize: 11, color: '#94a3b8', padding: '3px 8px' }}>مسح الكل</button>
                    </div>
                  )}
                </div>
              );
            })()}

            {/* Sub-tabs: area / item / company */}
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 8, marginBottom: 6 }}>
              {/* على الهاتف: التبويبات الخمسة تتقاسم عرض الشاشة (أيقونة فوق الاسم) بلا تمرير جانبي */}
              <div className={isMobile ? undefined : 'm-scroll-row'} style={{ display: 'flex', gap: 2, borderBottom: '2px solid #e2e8f0', alignItems: isMobile ? 'stretch' : 'flex-end', ...(isMobile ? { width: '100%' } : {}) }}>
                {([['area', 'location', t.reports.colArea], ['item', 'drug', t.reports.colItem], ['company', 'navCommercial', 'الشركة'], ['province', 'language', 'المحافظات'], ['baghdadWarehouse', 'navStockLedger', 'مذاخر بغداد']] as [string, import('../config/icons').IconName, string][]).map(([id, icon, label]) => {
                  const active = overallTab === id;
                  // «المحافظات» و«مذاخر بغداد» تبويبان مُميَّزان بطلب صريح: حبّة بتدرّج
                  // بنفسجي تبقى ظاهرة حتى وهي غير مختارة، بدل التبويب الرمادي المسطّح.
                  const featured = id === 'province' || id === 'baghdadWarehouse';
                  return (
                    <button key={id} onClick={() => setOverallTab(id as 'area' | 'item' | 'company' | 'province' | 'baghdadWarehouse')} style={{
                      padding: featured ? '7px 18px' : '7px 16px', cursor: 'pointer',
                      border: featured && !active ? '1px solid #c7d2fe' : 'none',
                      borderRadius: featured ? '12px 12px 5px 5px' : '6px 6px 0 0',
                      background: featured
                        ? (active ? 'linear-gradient(135deg, #4f46e5, #7c3aed)' : 'linear-gradient(135deg, #eef2ff, #f5f3ff)')
                        : (active ? '#fff' : 'transparent'),
                      color: featured ? (active ? '#fff' : '#4338ca') : (active ? '#1e40af' : '#6b7280'),
                      fontWeight: featured || active ? 700 : 500, fontSize: 13,
                      borderBottom: featured
                        ? `2px solid ${active ? '#4f46e5' : '#c7d2fe'}`
                        : (active ? '2px solid #1e40af' : '2px solid transparent'),
                      boxShadow: featured
                        ? (active ? '0 4px 14px rgba(79, 70, 229, 0.35)' : '0 1px 4px rgba(79, 70, 229, 0.14)')
                        : 'none',
                      marginBottom: -2, display: 'flex', alignItems: 'center', gap: 5,
                      transition: 'background .18s ease, box-shadow .18s ease, color .18s ease',
                      ...(isMobile ? {
                        flex: '1 1 0', minWidth: 0, flexDirection: 'column' as const, justifyContent: 'center', gap: 3,
                        padding: '6px 1px 7px', fontSize: 11, lineHeight: 1.2, whiteSpace: 'nowrap' as const, overflow: 'hidden',
                        borderRadius: featured ? '10px 10px 4px 4px' : '6px 6px 0 0',
                      } : {}),
                    }}>
                      <Icon name={icon} size={isMobile ? 15 : (featured ? 14 : 13)} /><span>{label}</span>
                    </button>
                  );
                })}
              </div>
              <div style={{ display: 'flex', gap: 6, alignItems: 'center', paddingBottom: 4 }}>
                {overallExcluded.size > 0 && (
                  <button onClick={() => setOverallExcluded(new Set())} style={{ fontSize: 12, padding: '5px 12px', borderRadius: 8, border: '1px solid #fca5a5', background: '#fff1f2', color: '#dc2626', cursor: 'pointer', fontWeight: 600, display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                    <Icon name="refresh" size={11} /> إعادة الكل ({overallExcluded.size})
                  </button>
                )}
                {renderToolsCapsule({ viewMode: overallViewMode, setViewMode: setOverallViewMode })}
              </div>
            </div>

            {overallTab === 'area'    && renderNetTable(finalSalesAreas,   finalRetAreas,   t.reports.colArea, false, overallViewMode, overallExcluded, toggleExcluded)}
            {overallTab === 'item'    && renderNetTable(finalSalesItems,   finalRetItems,   t.reports.colItem, false, overallViewMode, overallExcluded, toggleExcluded)}
            {overallTab === 'company' && renderNetTable(finalSalesCompany, finalRetCompany, 'الشركة',          false, overallViewMode, overallExcluded, toggleExcluded)}

            {/* ── تبويب المحافظة: جدول محوري (محافظة × شركة رئيسية) دائماً ظاهر —
                 لا جدول مبسَّط منفصل ولا قائمة تُطوى/تُفتح، طلب صريح. ── */}
            {overallTab === 'province' && (() => {
              const { companies, companyTotals, rows, grandTotal, otherIdx, assignedTotal } = buildProvinceCompanyPivot();
              if (rows.length === 0) {
                return <div style={{ marginTop: 14, textAlign: 'center', padding: 30, color: '#94a3b8', fontSize: 13, background: '#fff', border: '1px solid #e2e8f0', borderRadius: 10 }}>لا توجد بيانات شركات مطابَقة لعرضها محافظةً بمحافظة</div>;
              }
              // تصميم رسمي صافٍ بطلب المستخدم: أبيض/أسود/رمادي فقط، بلا تدرّجات
              // ألوان ولا شارات ولا انتقالات حركية — حدود رفيعة كاملة كجدول دفتر.
              const BORDER = '1px solid #cbd5e1';
              // الهاتف: كل الشركات بعرض الشاشة — حشوة وخط أصغر، العناوين بسطر واحد، والأرقام
              // كاملة كما هي. عمود «باقي الايتمات» يُخفى ما لم يُفعَّل.
              const PM = isMobile;
              const pivotTh: React.CSSProperties = { padding: PM ? '6px 3px' : '9px 10px', background: '#f1f5f9', color: '#111827', textAlign: 'center', position: 'sticky', top: 0, whiteSpace: 'nowrap', fontSize: PM ? 10.5 : 12.5, fontWeight: 700, border: BORDER };
              const pivotTd: React.CSSProperties = { padding: PM ? '6px 3px' : '7px 10px', textAlign: 'center', whiteSpace: 'nowrap', fontSize: PM ? 11 : 12.5, color: '#111827', border: BORDER };
              const fmtCell = (v: number) => fmtValSigned(v);
              const colShown = (ci: number) => !PM || ci !== otherIdx || showOther;
              // تحقّق ذاتي: مجموع الجدول يجب أن يساوي صافي كل المحافظات كما يحسبه
              // الخادم مستقلاً (byProvince). فرق معتدّ به = مبيع ضاع في الطريق،
              // يُعرض صراحةً بدل أن يظهر الجدول ناقصاً بلا تفسير.
              const provinceNetTotal =
                overallSales.byProvince.reduce((s, p) => s + p.totalValue, 0)
                - (overallReturns?.byProvince ?? []).reduce((s, p) => s + p.totalValue, 0);
              const coverageGap = provinceNetTotal - assignedTotal;
              // عمود «باقي الايتمات» مميَّز بخلفية رمادية خفيفة كي لا يُقرأ كشركة.
              const otherBg = '#f8fafc';
              return (
                <div style={{ marginTop: 14 }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8, flexWrap: 'wrap', gap: 8 }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                      <span style={{ fontSize: 13, fontWeight: 700, color: '#111827' }}>صافي المبيع — محافظة × شركة</span>
                      <button onClick={() => setShowProvinceItemTable(v => !v)}
                        style={{ padding: '6px 14px', borderRadius: 4, border: `1px solid ${showProvinceItemTable ? '#4f46e5' : '#94a3b8'}`, background: showProvinceItemTable ? '#eef2ff' : '#fff', color: showProvinceItemTable ? '#4338ca' : '#111827', fontSize: 12, fontWeight: 700, cursor: 'pointer', display: 'inline-flex', alignItems: 'center', gap: 5 }}
                      ><Icon name="count" size={12} /> {showProvinceItemTable ? 'إخفاء المحافظات × الايتمات' : 'المحافظات × الايتمات (كمية)'}</button>
                    </div>
                    <button onClick={exportProvinceCompanyToExcel}
                      style={{ padding: '6px 14px', borderRadius: 4, border: '1px solid #94a3b8', background: '#fff', color: '#111827', fontSize: 12, fontWeight: 700, cursor: 'pointer', display: 'inline-flex', alignItems: 'center', gap: 5 }}
                    ><Icon name="export" size={12} /> تصدير Excel</button>
                  </div>
                  {/* بلا قيد ارتفاع ولا تمرير داخلي بطلب صريح: عدد المحافظات ثابت
                      وقليل (≤19)، فالجدول كاملاً + سطر الإجمالي يظهران دفعة واحدة
                      بلا حاجة للنزول. overflowX وحده يبقى للشاشات الضيقة. */}
                  {isMobile && otherIdx >= 0 && (
                    <label style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: 11.5, color: '#475569', marginBottom: 6 }}>
                      <input type="checkbox" checked={showOtherItemsCol} onChange={() => setShowOtherItemsCol(v => !v)} />
                      إظهار {companies[otherIdx]}
                    </label>
                  )}
                  <div style={{ overflowX: 'auto', border: '1px solid #94a3b8' }}>
                    <table style={{ borderCollapse: 'collapse', width: '100%' }}>
                      <thead>
                        <tr>
                          <th style={{ ...pivotTh, textAlign: 'right', right: 0 }}>المحافظة</th>
                          {companies.map((c, ci) => !colShown(ci) ? null : ci === otherIdx ? (
                            <th key={c} style={{ ...pivotTh, color: '#475569' }} title="مبيع الايتمات غير المُسنَدة لأي مدير شركة — فعّله لعرض أرقامه وجمعها مع الإجمالي">
                              <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                                <span style={{ fontStyle: 'italic' }}>{c}</span>
                                <button type="button" role="switch" aria-checked={showOtherItemsCol} aria-label="إظهار أرقام باقي الايتمات"
                                  onClick={() => setShowOtherItemsCol(v => !v)}
                                  style={{ position: 'relative', width: 30, height: 16, borderRadius: 999, border: 'none', padding: 0, cursor: 'pointer', background: showOtherItemsCol ? '#4f46e5' : '#cbd5e1', transition: 'background .15s', flexShrink: 0 }}>
                                  <span style={{ position: 'absolute', top: 2, width: 12, height: 12, borderRadius: '50%', background: '#fff', insetInlineStart: showOtherItemsCol ? 16 : 2, transition: 'inset-inline-start .15s' }} />
                                </button>
                              </span>
                            </th>
                          ) : <th key={c} style={pivotTh}>{c}</th>)}
                          <th style={pivotTh}>{PM ? 'الكل' : 'الإجمالي'}</th>
                        </tr>
                      </thead>
                      <tbody>
                        {rows.map(row => (
                          <tr key={row.provinceName}>
                            <td style={{ ...pivotTd, textAlign: 'right', fontWeight: 700, position: 'sticky', right: 0, background: '#fff' }}>{row.provinceName}</td>
                            {row.cells.map((v, ci) => !colShown(ci) ? null : (
                              <td key={ci} title={v !== 0 ? fmtValSigned(v) : undefined} style={{ ...pivotTd, fontWeight: v !== 0 ? 700 : 400, background: v < 0 ? 'rgba(239, 68, 68, 0.12)' : ci === otherIdx ? otherBg : undefined }}>
                                {ci === otherIdx && !showOther ? '' : v !== 0 ? fmtCell(v) : '—'}
                              </td>
                            ))}
                            <td title={fmtValSigned(row.rowTotal)} style={{ ...pivotTd, fontWeight: 800, background: row.rowTotal < 0 ? 'rgba(239, 68, 68, 0.12)' : '#f8fafc' }}>{fmtCell(row.rowTotal)}</td>
                          </tr>
                        ))}
                      </tbody>
                      <tfoot>
                        <tr>
                          <td style={{ ...pivotTd, textAlign: 'right', fontWeight: 800, position: 'sticky', right: 0, background: '#f1f5f9' }}>{PM ? 'الكلي' : 'الإجمالي الكلي'}</td>
                          {companyTotals.map((v, ci) => !colShown(ci) ? null : (
                            <td key={ci} title={fmtValSigned(v)} style={{ ...pivotTd, fontWeight: 800, background: v < 0 ? 'rgba(239, 68, 68, 0.16)' : '#f1f5f9' }}>{ci === otherIdx && !showOther ? '' : fmtCell(v)}</td>
                          ))}
                          <td title={fmtValSigned(grandTotal)} style={{ ...pivotTd, fontWeight: 900, background: grandTotal < 0 ? 'rgba(239, 68, 68, 0.2)' : '#e2e8f0' }}>{fmtCell(grandTotal)}</td>
                        </tr>
                      </tfoot>
                    </table>
                  </div>
                  {Math.abs(coverageGap) > 1 && (
                    <div style={{ marginTop: 8, padding: '8px 12px', border: '1px solid #94a3b8', background: '#f8fafc', fontSize: 12, color: '#111827' }}>
                      تنبيه: مجموع أعمدة الشركات ({fmtValSigned(assignedTotal)}) يقلّ عن صافي كل المحافظات ({fmtValSigned(provinceNetTotal)}) بمقدار {fmtValSigned(coverageGap)} — مبيع لم يُنسَب لأي شركة.
                    </div>
                  )}
                  {showProvinceItemTable && (() => {
                    const { provinces, provinceTotals, itemRows, grandTotal: itemGrand } = buildProvinceItemPivot();
                    if (itemRows.length === 0) {
                      return <div style={{ marginTop: 10, textAlign: 'center', padding: 24, color: '#94a3b8', fontSize: 13, background: '#fff', border: '1px solid #e2e8f0', borderRadius: 10 }}>لا توجد كميات صافية لعرضها</div>;
                    }
                    const qtyBorder = '1px solid #cbd5e1';
                    // الهاتف: أكبر عدد من المحافظات بالشاشة — خط وحشوة أصغر، اسم المحافظة يلتف لسطرين،
                    // واسم الايتم بعمود ضيّق يلتف بدل أن يأخذ نصف العرض.
                    const QM = isMobile;
                    const qtyTh: React.CSSProperties = { padding: QM ? '5px 2px' : '9px 10px', background: '#f1f5f9', color: '#111827', textAlign: 'center', position: 'sticky', top: 0, whiteSpace: QM ? 'normal' : 'nowrap', fontSize: QM ? 10 : 12.5, fontWeight: 700, border: qtyBorder, lineHeight: QM ? 1.25 : undefined };
                    const qtyTd: React.CSSProperties = { padding: QM ? '5px 2px' : '7px 10px', textAlign: 'center', whiteSpace: 'nowrap', fontSize: QM ? 10.5 : 12.5, color: '#111827', border: qtyBorder };
                    const itemCell: React.CSSProperties = QM ? { whiteSpace: 'normal', overflowWrap: 'anywhere', fontSize: 9.5, lineHeight: 1.25, minWidth: 78, maxWidth: 96, padding: '4px 4px' } : {};
                    return (
                      <div style={{ marginTop: 14 }}>
                        <div style={{ marginBottom: 8, fontSize: 13, fontWeight: 700, color: '#111827' }}>الكمية الصافية (قطع نت) — ايتم × محافظة</div>
                        <div style={{ overflowX: 'auto', border: '1px solid #94a3b8' }}>
                          <table style={{ borderCollapse: 'collapse', width: '100%' }}>
                            <thead>
                              <tr>
                                <th style={{ ...qtyTh, textAlign: 'right', right: 0, zIndex: 2, ...(QM ? { minWidth: 78, maxWidth: 96, padding: '5px 4px' } : {}) }}>الايتم</th>
                                {provinces.map(name => <th key={name} style={qtyTh}>{name}</th>)}
                                <th style={qtyTh}>{QM ? 'الكل' : 'الإجمالي'}</th>
                              </tr>
                            </thead>
                            <tbody>
                              {itemRows.map(row => (
                                <tr key={row.itemName}>
                                  <td style={{ ...qtyTd, textAlign: 'right', fontWeight: 700, position: 'sticky', right: 0, background: '#fff', ...itemCell }}>{row.itemName}</td>
                                  {row.cells.map((v, ci) => (
                                    <td key={ci} style={{ ...qtyTd, fontWeight: v !== 0 ? 700 : 400, background: v < 0 ? 'rgba(239, 68, 68, 0.12)' : undefined }}>
                                      {v !== 0 ? v : '—'}
                                    </td>
                                  ))}
                                  <td style={{ ...qtyTd, fontWeight: 800, background: row.rowTotal < 0 ? 'rgba(239, 68, 68, 0.12)' : '#f8fafc' }}>{row.rowTotal}</td>
                                </tr>
                              ))}
                            </tbody>
                            <tfoot>
                              <tr>
                                <td style={{ ...qtyTd, textAlign: 'right', fontWeight: 800, position: 'sticky', right: 0, background: '#f1f5f9', ...itemCell }}>{QM ? 'الكلي' : 'الإجمالي الكلي'}</td>
                                {provinceTotals.map((v, ci) => (
                                  <td key={ci} style={{ ...qtyTd, fontWeight: 800, background: v < 0 ? 'rgba(239, 68, 68, 0.16)' : '#f1f5f9' }}>{v}</td>
                                ))}
                                <td style={{ ...qtyTd, fontWeight: 900, background: itemGrand < 0 ? 'rgba(239, 68, 68, 0.2)' : '#e2e8f0' }}>{itemGrand}</td>
                              </tr>
                            </tfoot>
                          </table>
                        </div>
                      </div>
                    );
                  })()}
                </div>
              );
            })()}

            {/* ── تبويب «مذاخر بغداد»: صفوف مبيع تجارية بمحافظة بغداد وُسِمَت "مذخر" في
                 عمود الصنف الخام — جدول مسطَّح (مندوب × مذخر) قابل لتوسيع كل صف لعرض
                 تفصيل الايتمات وكمياتها، بنفس تصميم جدول «محافظة × شركة» الرسمي. ── */}
            {overallTab === 'baghdadWarehouse' && (() => {
              const BORDER = '1px solid #cbd5e1';
              // الهاتف: الجدول بعرض الشاشة — حشوة أقل، خط أصغر، النصوص الطويلة تلتف لسطر ثانٍ،
              // والمندوب + المذخر في عمود واحد (المذخر تحت اسم المندوب) بدل التمرير الأفقي.
              const M = isMobile;
              const pivotTh: React.CSSProperties = { padding: M ? '7px 4px' : '9px 10px', background: '#f1f5f9', color: '#111827', textAlign: 'center', position: 'sticky', top: 0, whiteSpace: M ? 'normal' : 'nowrap', fontSize: M ? 11.5 : 12.5, fontWeight: 700, border: BORDER };
              const pivotTd: React.CSSProperties = { padding: M ? '6px 4px' : '7px 10px', textAlign: 'center', whiteSpace: M ? 'normal' : 'nowrap', overflowWrap: 'anywhere', fontSize: M ? 11.5 : 12.5, color: '#111827', border: BORDER };
              const numTd: React.CSSProperties = M ? { whiteSpace: 'nowrap', width: '1%' } : {};
              const qtyLabel = M ? 'الكمية' : 'صافي الكمية', valLabel = M ? 'المبيع' : 'صافي المبيع';
              const toggleRow = (key: string) => setExpandedBaghdadWarehouses(prev => {
                const next = new Set(prev);
                if (next.has(key)) next.delete(key); else next.add(key);
                return next;
              });

              const viewToggle = (
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8, flexWrap: 'wrap', gap: 8 }}>
                  <div style={{ display: 'flex', gap: 4 }}>
                    <button onClick={() => setBaghdadViewMode('repWarehouse')}
                      style={{ padding: '6px 14px', borderRadius: 8, border: `1.5px solid ${baghdadViewMode === 'repWarehouse' ? '#4f46e5' : '#e2e8f0'}`, background: baghdadViewMode === 'repWarehouse' ? '#eef2ff' : '#fff', color: baghdadViewMode === 'repWarehouse' ? '#4338ca' : '#6b7280', fontSize: 12, fontWeight: 700, cursor: 'pointer' }}
                    >مندوب × مذخر</button>
                    <button onClick={() => setBaghdadViewMode('byItem')}
                      style={{ padding: '6px 14px', borderRadius: 8, border: `1.5px solid ${baghdadViewMode === 'byItem' ? '#4f46e5' : '#e2e8f0'}`, background: baghdadViewMode === 'byItem' ? '#eef2ff' : '#fff', color: baghdadViewMode === 'byItem' ? '#4338ca' : '#6b7280', fontSize: 12, fontWeight: 700, cursor: 'pointer' }}
                    >حسب الايتم</button>
                  </div>
                  {baghdadWarehouseFilter && (
                    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, padding: '4px 10px', borderRadius: 20, background: '#eff6ff', border: '1px solid #bfdbfe', color: '#1d4ed8', fontSize: 12, fontWeight: 700 }}>
                      المذخر: {baghdadWarehouseFilter}
                      <button onClick={() => setBaghdadWarehouseFilter(null)} title="إزالة الفلتر"
                        style={{ background: 'none', border: 'none', cursor: 'pointer', color: '#1d4ed8', fontSize: 14, padding: 0, lineHeight: 1 }}>×</button>
                    </span>
                  )}
                  {baghdadRepFilter && (
                    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, padding: '4px 10px', borderRadius: 20, background: '#ecfdf5', border: '1px solid #a7f3d0', color: '#047857', fontSize: 12, fontWeight: 700 }}>
                      المندوب: {baghdadRepFilter}
                      <button onClick={() => setBaghdadRepFilter(null)} title="إزالة الفلتر"
                        style={{ background: 'none', border: 'none', cursor: 'pointer', color: '#047857', fontSize: 14, padding: 0, lineHeight: 1 }}>×</button>
                    </span>
                  )}
                  <button onClick={baghdadViewMode === 'repWarehouse' ? exportBaghdadWarehouseToExcel : exportBaghdadItemsToExcel}
                    style={{ padding: '6px 14px', borderRadius: 4, border: '1px solid #94a3b8', background: '#fff', color: '#111827', fontSize: 12, fontWeight: 700, cursor: 'pointer', display: 'inline-flex', alignItems: 'center', gap: 5 }}
                  ><Icon name="export" size={12} /> تصدير Excel</button>
                </div>
              );

              if (baghdadViewMode === 'byItem') {
                const itemRows = buildBaghdadItemRows();
                if (itemRows.length === 0) {
                  return <div style={{ marginTop: 14 }}>{viewToggle}<div style={{ textAlign: 'center', padding: 30, color: '#94a3b8', fontSize: 13, background: '#fff', border: '1px solid #e2e8f0', borderRadius: 10 }}>لا توجد مبيعات مذاخر في بغداد ضمن النطاق الحالي</div></div>;
                }
                const grandQty   = itemRows.reduce((s, r) => s + r.netQty, 0);
                const grandValue = itemRows.reduce((s, r) => s + r.netValue, 0);
                return (
                  <div style={{ marginTop: 14 }}>
                    {viewToggle}
                    <div style={{ marginBottom: 8, fontSize: 13, fontWeight: 700, color: '#111827' }}>صافي المبيع — مذاخر بغداد حسب الايتم (كل المذاخر مجتمعة)</div>
                    <div style={{ overflowX: 'auto', border: '1px solid #94a3b8' }}>
                      <table style={{ borderCollapse: 'collapse', width: '100%' }}>
                        <thead>
                          <tr>
                            <th style={{ ...pivotTh, textAlign: 'right' }}>الايتم</th>
                            <th style={pivotTh}>{qtyLabel}</th>
                            <th style={pivotTh}>{valLabel}</th>
                          </tr>
                        </thead>
                        <tbody>
                          {(() => {
                            let companyQty = 0, companyValue = 0;
                            return itemRows.map((it, ii) => {
                              const newCompany = ii === 0 || itemRows[ii - 1].companyName !== it.companyName;
                              if (newCompany) { companyQty = 0; companyValue = 0; }
                              companyQty += it.netQty; companyValue += it.netValue;
                              const isLastOfCompany = ii === itemRows.length - 1 || itemRows[ii + 1].companyName !== it.companyName;
                              return (
                                <Fragment key={ii}>
                                  {newCompany && (
                                    <tr style={{ background: '#eef2ff' }}>
                                      <td colSpan={3} style={{ ...pivotTd, textAlign: 'right', fontWeight: 800, fontSize: 13, color: '#3730a3', padding: '6px 10px' }}>{it.companyName}</td>
                                    </tr>
                                  )}
                                  {(() => {
                                    const openKey = `item:${it.key}`;
                                    const open = expandedBaghdadWarehouses.has(openKey);
                                    return <>
                                      <tr onClick={() => toggleRow(openKey)} style={{ cursor: 'pointer', background: open ? '#f5f3ff' : undefined }} title="اضغط لعرض المذاخر التي اشترت هذا الايتم">
                                        <td style={{ ...pivotTd, textAlign: 'right' }}>
                                          <span style={{ display: 'inline-block', width: 14, color: '#6366f1', fontSize: 10 }}>{open ? '▼' : '◀'}</span>
                                          <span style={{ fontWeight: open ? 700 : 400 }}>{it.itemName}</span>
                                          <span style={{ marginInlineStart: 6, fontSize: 11, color: '#64748b' }}>({it.warehouses.length} مذخر)</span>
                                        </td>
                                        <td style={{ ...pivotTd, ...numTd }}>{it.netQty}</td>
                                        <td style={{ ...pivotTd, ...numTd, fontWeight: 700, background: it.netValue < 0 ? 'rgba(239, 68, 68, 0.12)' : '#f8fafc' }}>{fmtValSigned(it.netValue)}</td>
                                      </tr>
                                      {open && it.warehouses.map((w, wi) => (
                                        <tr key={`w${wi}`} style={{ background: '#fafaff' }}>
                                          <td style={{ ...pivotTd, textAlign: 'right', paddingInlineStart: M ? 18 : 34, color: '#334155' }}>🏬 {w.warehouseName}</td>
                                          <td style={{ ...pivotTd, color: '#334155' }}>{w.netQty}</td>
                                          <td style={{ ...pivotTd, color: '#334155', background: w.netValue < 0 ? 'rgba(239, 68, 68, 0.12)' : undefined }}>{fmtValSigned(w.netValue)}</td>
                                        </tr>
                                      ))}
                                    </>;
                                  })()}
                                  {isLastOfCompany && (
                                    <tr style={{ background: '#f8fafc' }}>
                                      <td style={{ ...pivotTd, textAlign: 'right', fontWeight: 700, color: '#475569' }}>إجمالي {it.companyName}</td>
                                      <td style={{ ...pivotTd, fontWeight: 700, color: '#475569' }}>{companyQty}</td>
                                      <td style={{ ...pivotTd, fontWeight: 800, color: '#334155' }}>{fmtValSigned(companyValue)}</td>
                                    </tr>
                                  )}
                                </Fragment>
                              );
                            });
                          })()}
                        </tbody>
                        <tfoot>
                          <tr>
                            <td style={{ ...pivotTd, textAlign: 'right', fontWeight: 800, background: '#f1f5f9' }}>الإجمالي الكلي</td>
                            <td style={{ ...pivotTd, fontWeight: 800, background: '#f1f5f9' }}>{grandQty}</td>
                            <td style={{ ...pivotTd, fontWeight: 900, background: grandValue < 0 ? 'rgba(239, 68, 68, 0.2)' : '#e2e8f0' }}>{fmtValSigned(grandValue)}</td>
                          </tr>
                        </tfoot>
                      </table>
                    </div>
                  </div>
                );
              }

              const rows = buildBaghdadWarehouseRows();
              if (rows.length === 0) {
                return <div style={{ marginTop: 14 }}>{viewToggle}<div style={{ textAlign: 'center', padding: 30, color: '#94a3b8', fontSize: 13, background: '#fff', border: '1px solid #e2e8f0', borderRadius: 10 }}>لا توجد مبيعات مذاخر في بغداد ضمن النطاق الحالي</div></div>;
              }
              const grandTotal = rows.reduce((s, r) => s + r.netValue, 0);
              return (
                <div style={{ marginTop: 14 }}>
                  {viewToggle}
                  <div style={{ overflowX: 'auto', border: '1px solid #94a3b8' }}>
                    <table style={{ borderCollapse: 'collapse', width: '100%' }}>
                      <thead>
                        <tr>
                          <th style={{ ...pivotTh, width: M ? 16 : 28 }}></th>
                          {M
                            ? <th style={{ ...pivotTh, textAlign: 'right' }}>المذخر / المندوب</th>
                            : <><th style={{ ...pivotTh, textAlign: 'right' }}>المندوب التجاري</th>
                                <th style={{ ...pivotTh, textAlign: 'right' }}>المذخر</th></>}
                          <th style={pivotTh}>{qtyLabel}</th>
                          <th style={pivotTh}>{valLabel}</th>
                        </tr>
                      </thead>
                      <tbody>
                        {rows.map(row => {
                          const expanded = expandedBaghdadWarehouses.has(row.key);
                          return (
                            <Fragment key={row.key}>
                              <tr onClick={() => toggleRow(row.key)} style={{ cursor: 'pointer' }}>
                                <td style={{ ...pivotTd, color: '#64748b' }}>{expanded ? '▾' : '◂'}</td>
                                {M
                                  ? <td style={{ ...pivotTd, textAlign: 'right' }}>
                                      <div style={{ fontWeight: 700 }}>🏬 {row.warehouseName}</div>
                                      <div style={{ fontSize: 10.5, color: '#64748b', marginTop: 1 }}>{row.repName}</div>
                                    </td>
                                  : <><td style={{ ...pivotTd, textAlign: 'right', fontWeight: 700 }}>{row.repName}</td>
                                      <td style={{ ...pivotTd, textAlign: 'right' }}>{row.warehouseName}</td></>}
                                <td style={{ ...pivotTd, ...numTd }}>{row.netQty}</td>
                                <td style={{ ...pivotTd, ...numTd, fontWeight: 800, background: row.netValue < 0 ? 'rgba(239, 68, 68, 0.12)' : '#f8fafc' }}>{fmtValSigned(row.netValue)}</td>
                              </tr>
                              {expanded && (() => {
                                let companyQty = 0, companyValue = 0;
                                return row.items.map((it, ii) => {
                                  const newCompany = ii === 0 || row.items[ii - 1].companyName !== it.companyName;
                                  if (newCompany) { companyQty = 0; companyValue = 0; }
                                  companyQty += it.netQty; companyValue += it.netValue;
                                  const isLastOfCompany = ii === row.items.length - 1 || row.items[ii + 1].companyName !== it.companyName;
                                  return (
                                    <Fragment key={ii}>
                                      {newCompany && (
                                        <tr style={{ background: '#eef2ff' }}>
                                          <td colSpan={M ? 4 : 5} style={{ ...pivotTd, textAlign: 'right', fontWeight: 800, fontSize: 13, color: '#3730a3', padding: '6px 10px' }}>{it.companyName}</td>
                                        </tr>
                                      )}
                                      <tr style={{ background: '#fafbfc' }}>
                                        <td style={pivotTd}></td>
                                        <td style={pivotTd} colSpan={M ? 1 : 2}><span style={{ color: '#6b7280', fontSize: M ? 11 : 12 }}>{it.itemName}</span></td>
                                        <td style={{ ...pivotTd, ...numTd, color: '#6b7280' }}>{it.netQty}</td>
                                        <td style={{ ...pivotTd, ...numTd, color: '#6b7280' }}>{fmtValSigned(it.netValue)}</td>
                                      </tr>
                                      {isLastOfCompany && (
                                        <tr style={{ background: '#f1f5f9' }}>
                                          <td style={pivotTd}></td>
                                          <td style={{ ...pivotTd, fontWeight: 700, color: '#475569' }} colSpan={M ? 1 : 2}>إجمالي {it.companyName}</td>
                                          <td style={{ ...pivotTd, fontWeight: 700, color: '#475569' }}>{companyQty}</td>
                                          <td style={{ ...pivotTd, fontWeight: 800, color: '#334155' }}>{fmtValSigned(companyValue)}</td>
                                        </tr>
                                      )}
                                    </Fragment>
                                  );
                                });
                              })()}
                            </Fragment>
                          );
                        })}
                      </tbody>
                      <tfoot>
                        <tr>
                          <td colSpan={M ? 2 : 3} style={{ ...pivotTd, textAlign: 'right', fontWeight: 800, background: '#f1f5f9' }}>الإجمالي الكلي</td>
                          <td style={{ ...pivotTd, fontWeight: 800, background: '#f1f5f9' }}>{rows.reduce((s, r) => s + r.netQty, 0)}</td>
                          <td style={{ ...pivotTd, fontWeight: 900, background: grandTotal < 0 ? 'rgba(239, 68, 68, 0.2)' : '#e2e8f0' }}>{fmtValSigned(grandTotal)}</td>
                        </tr>
                      </tfoot>
                    </table>
                  </div>
                </div>
              );
            })()}

            {/* ── Target vs Net comparison — shown only for scientific_rep in Items tab ── */}
            {overallTab === 'item' && user?.role === 'scientific_rep' && sciRepId && (
              <div style={{ marginTop: 16 }}>
                <button
                  style={{ marginBottom: 10, fontSize: 13, padding: '7px 18px', borderRadius: 8, border: '1.5px solid #6366f1', background: showOverallTargets ? '#eef2ff' : '#f9fafb', color: '#4f46e5', fontWeight: 700, cursor: 'pointer', display: 'inline-flex', alignItems: 'center', gap: 6 }}
                  onClick={() => {
                    if (!showOverallTargets) { loadTargetsForRep('scientific', sciRepId); setShowOverallTargets(true); }
                    else { setShowOverallTargets(false); }
                  }}
                >
                  <Icon name="target" size={13} /> {showOverallTargets ? 'إخفاء مقارنة التارگت' : 'مقارنة التارگت بالمبيعات'}
                </button>
                {showOverallTargets && (
                  targetsLoading ? <div style={{ textAlign: 'center', padding: 20, color: '#6b7280' }}>جاري التحميل...</div> : (
                    <div style={{ background: '#fff', border: '1px solid #e2e8f0', borderRadius: 10, overflow: 'hidden', boxShadow: '0 1px 4px rgba(0,0,0,.05)' }}>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '10px 14px', borderBottom: '1px solid #f1f5f9', background: '#f8fafc' }}>
                        <span style={{ fontWeight: 700, fontSize: 13, color: '#1e40af', display: 'flex', alignItems: 'center', gap: 5 }}><Icon name="target" size={13} /> مقارنة التارگت بالمبيعات</span>
                        <button onClick={() => setHideEmptyTargetRows(v => !v)} style={{ marginRight: 'auto', padding: '4px 12px', borderRadius: 20, border: 'none', cursor: 'pointer', fontSize: 12, fontWeight: 700, background: hideEmptyTargetRows ? '#1a56db' : '#f1f5f9', color: hideEmptyTargetRows ? '#fff' : '#374151', display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                          {hideEmptyTargetRows ? <><Icon name="view" size={12} /> إظهار كل الايتمات</> : <><Icon name="blocked" size={12} /> إخفاء الفارغة</>}
                        </button>
                      </div>
                      <div style={{ overflowX: 'auto' }}>
                        <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 13 }}>
                          <thead>
                            <tr style={{ background: '#1e40af' }}>
                              <th style={{ padding: '10px 14px', textAlign: 'right', fontWeight: 700, fontSize: 13, color: '#fff', borderLeft: '1px solid rgba(255,255,255,.15)' }}>المادة</th>
                              <th style={{ padding: '10px 14px', textAlign: 'center', fontWeight: 700, fontSize: 13, color: '#fff', borderLeft: '1px solid rgba(255,255,255,.15)' }}>التارگت</th>
                              <th style={{ padding: '10px 14px', textAlign: 'center', fontWeight: 700, fontSize: 13, color: '#fff', background: 'rgba(255,255,255,.12)', borderLeft: '1px solid rgba(255,255,255,.15)' }}>صافي الكمية</th>
                              <th style={{ padding: '10px 14px', textAlign: 'center', fontWeight: 700, fontSize: 13, color: '#fff', background: 'rgba(255,255,255,.12)' }}>نسبة التحقق</th>
                            </tr>
                          </thead>
                          <tbody>
                            {targetData.length === 0 ? (
                              <tr><td colSpan={4} style={{ textAlign: 'center', color: '#9ca3af', padding: 28, fontSize: 13 }}>لا يوجد تارگت مسجل لهذا المندوب في الفترة المحددة</td></tr>
                            ) : targetData.filter(td => {
                              if (!hideEmptyTargetRows) return true;
                              const netQty   = targetActualNet.get(td.itemId) ?? 0;
                              return td.target > 0 || netQty !== 0;
                            }).map((td, i) => {
                              const netQty   = targetActualNet.get(td.itemId) ?? 0;
                              const pct      = td.target > 0 ? (netQty / td.target) * 100 : null;
                              const color    = pct === null ? '#6b7280' : pct >= 100 ? '#059669' : pct >= 80 ? '#d97706' : '#dc2626';
                              const rowBg    = i % 2 === 0 ? '#fff' : '#f9fafb';
                              return (
                                <tr key={td.itemId} style={{ background: rowBg }} onMouseEnter={e => (e.currentTarget.style.background = '#eff6ff')} onMouseLeave={e => (e.currentTarget.style.background = rowBg)}>
                                  <td style={{ padding: '8px 14px', textAlign: 'right', fontWeight: 600, color: '#1e293b', borderBottom: '1px solid #f1f5f9' }}>{td.itemName}</td>
                                  <td style={{ padding: '8px 14px', textAlign: 'center', color: '#1d4ed8', fontWeight: 600, borderBottom: '1px solid #f1f5f9' }}>{fmt(td.target)}</td>
                                  <td style={{ padding: '8px 14px', textAlign: 'center', borderBottom: '1px solid #f1f5f9' }}>
                                    <span style={{ background: netQty >= 0 ? '#ecfdf5' : '#fef2f2', color: netQty >= 0 ? '#065f46' : '#991b1b', borderRadius: 5, padding: '2px 8px', fontWeight: 800, fontSize: 12 }}>{fmtSigned(netQty)}</span>
                                  </td>
                                  <td style={{ padding: '8px 14px', textAlign: 'center', borderBottom: '1px solid #f1f5f9' }}>
                                    {pct !== null ? (
                                      <span style={{ background: color + '22', color, borderRadius: 5, padding: '2px 10px', fontWeight: 800, fontSize: 13 }}>{Math.round(pct)}%</span>
                                    ) : '—'}
                                  </td>
                                </tr>
                              );
                            })}
                          </tbody>
                          {targetData.length > 0 && (() => {
                            // Only items that actually carry a target count toward the overall ratio —
                            // sales of non-targeted items (target = 0, shown as "—" per-row) must not
                            // inflate the total achievement %.
                            const targetedRows = targetData.filter(td => td.target > 0);
                            const totalTarget = targetedRows.reduce((s, td) => s + td.target, 0);
                            const totalNet    = targetedRows.reduce((s, td) => s + (targetActualNet.get(td.itemId) ?? 0), 0);
                            const totalPct  = totalTarget > 0 ? Math.round((totalNet / totalTarget) * 100) : null;
                            const pctColor  = totalPct === null ? '#6b7280' : totalPct >= 100 ? '#059669' : totalPct >= 80 ? '#d97706' : '#dc2626';
                            return (
                              <tfoot>
                                <tr style={{ background: '#f0fdf4', borderTop: '2px solid #bbf7d0', fontWeight: 800 }}>
                                  <td style={{ padding: '10px 14px', color: '#065f46', textAlign: 'right' }}>الإجمالي</td>
                                  <td style={{ padding: '10px 14px', color: '#1d4ed8', textAlign: 'center' }}>{fmt(totalTarget)}</td>
                                  <td style={{ padding: '10px 14px', textAlign: 'center' }}><span style={{ background: totalNet >= 0 ? '#ecfdf5' : '#fef2f2', color: totalNet >= 0 ? '#065f46' : '#991b1b', borderRadius: 5, padding: '2px 8px', fontWeight: 800, fontSize: 13 }}>{fmtSigned(totalNet)}</span></td>
                                  <td style={{ padding: '10px 14px', textAlign: 'center' }}>{totalPct !== null ? <span style={{ background: pctColor + '22', color: pctColor, borderRadius: 5, padding: '2px 10px', fontWeight: 800, fontSize: 15 }}>{totalPct}%</span> : '—'}</td>
                                </tr>
                              </tfoot>
                            );
                          })()}
                        </table>
                      </div>
                    </div>
                  )
                )}
              </div>
            )}
          </>
        );
      })()}

      {/* ─── Commercial Rep Report ─── */}
      {mode === 'commercial' && commReport && (() => {
        const viewData    = reportView === 'returns' ? commReturnsReport! : commReport;
        const netValTotal = (commReport?.totalValue ?? 0) - (commReturnsReport?.totalValue ?? 0);
        const isNet = reportView === 'net';
        const hasRet = (commReturnsReport?.totalQty ?? 0) > 0;
        // Net qty per target item, matched tolerantly (slash/space, pack suffixes…) — see itemNameMatch.ts
        const targetActualNet = buildTargetActuals(targetData, commReport.byItem, commReturnsReport?.byItem ?? []);
        return (
        <>
          {/* KPI Cards — Commercial */}
          <div style={{ marginTop: 8, marginBottom: 4 }}>
            {renderViewToggle(true, hasRet)}
            {isNet ? (
              <div style={{ background: netValTotal >= 0 ? '#ecfdf5' : '#fef2f2', border: `1.5px solid ${netValTotal >= 0 ? '#6ee7b7' : '#fca5a5'}`, borderRadius: 10, padding: '10px 16px', display: 'flex', alignItems: 'center', gap: 14, marginTop: 10, boxShadow: '0 2px 8px rgba(0,0,0,.06)' }}>
                <div style={{ background: netValTotal >= 0 ? '#d1fae5' : '#fee2e2', borderRadius: 8, width: 44, height: 44, display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: 22, flexShrink: 0 }}>{netValTotal >= 0 ? <Icon name="checkCircle" size={22} style={{ color: '#065f46' }} /> : <Icon name="warning" size={22} style={{ color: '#991b1b' }} />}</div>
                <div>
                  <div style={{ fontSize: 22, fontWeight: 900, color: netValTotal >= 0 ? '#065f46' : '#991b1b', lineHeight: 1 }}>{fmtValSigned(netValTotal)}</div>
                  <div style={{ fontSize: 11, color: '#6b7280', marginTop: 3 }}>{currStatNet}</div>
                </div>
                <div style={{ borderRight: '1.5px dashed #cbd5e1', paddingRight: 14, marginRight: 2, display: 'flex', alignItems: 'center', gap: 8 }} title="عدد الطلبيات الفعلي — صفوف نفس الطلبية (عدة أصناف) تُحسب كطلبية واحدة">
                  <Icon name="checkCircle" size={18} style={{ color: '#1d4ed8' }} />
                  <div>
                    <div style={{ fontSize: 18, fontWeight: 900, color: '#1d4ed8', lineHeight: 1 }}>{fmt(commReport.orderCount)}</div>
                    <div style={{ fontSize: 10, color: '#6b7280', marginTop: 2 }}>عدد الطلبيات</div>
                  </div>
                </div>
              </div>
            ) : (
              <div style={{ background: reportView === 'returns' ? '#fef2f2' : '#ecfdf5', border: `1.5px solid ${reportView === 'returns' ? '#fca5a5' : '#6ee7b7'}`, borderRadius: 10, padding: '10px 16px', display: 'flex', alignItems: 'center', gap: 14, marginTop: 10, boxShadow: '0 2px 8px rgba(0,0,0,.06)' }}>
                <div style={{ background: reportView === 'returns' ? '#fee2e2' : '#d1fae5', borderRadius: 8, width: 44, height: 44, display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: 22, flexShrink: 0 }}><Icon name="money" size={22} style={{ color: reportView === 'returns' ? '#991b1b' : '#065f46' }} /></div>
                <div>
                  <div style={{ fontSize: 22, fontWeight: 900, color: reportView === 'returns' ? '#991b1b' : '#065f46', lineHeight: 1 }}>{fmtVal(viewData?.totalValue ?? 0)}</div>
                  <div style={{ fontSize: 11, color: '#6b7280', marginTop: 3 }}>{currStatTotal}</div>
                </div>
                <div style={{ borderRight: '1.5px dashed #cbd5e1', paddingRight: 14, marginRight: 2, display: 'flex', alignItems: 'center', gap: 8 }} title="عدد الطلبيات الفعلي — صفوف نفس الطلبية (عدة أصناف) تُحسب كطلبية واحدة">
                  <Icon name="checkCircle" size={18} style={{ color: '#1d4ed8' }} />
                  <div>
                    <div style={{ fontSize: 18, fontWeight: 900, color: '#1d4ed8', lineHeight: 1 }}>{fmt(viewData?.orderCount ?? 0)}</div>
                    <div style={{ fontSize: 10, color: '#6b7280', marginTop: 2 }}>عدد الطلبيات</div>
                  </div>
                </div>
              </div>
            )}
          </div>
          {/* Sub-tabs — Commercial */}
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 8, marginBottom: 6 }}>
            <div className="m-scroll-row" style={{ display: 'flex', gap: 2, borderBottom: '2px solid #e2e8f0', alignItems: 'flex-end' }}>
              {([['area','location',t.reports.tabByArea], ['item','drug',t.reports.tabByItem]] as [string, import('../config/icons').IconName, string][]).map(([id, icon, label]) => (
                <button key={id} onClick={() => setActiveTab(id as 'area' | 'item')} title={label} style={{
                  padding: '7px 16px', border: 'none', borderRadius: '6px 6px 0 0', cursor: 'pointer',
                  background: activeTab === id ? '#fff' : 'transparent',
                  color: activeTab === id ? '#1e40af' : '#6b7280',
                  fontWeight: activeTab === id ? 700 : 500, fontSize: 13,
                  borderBottom: activeTab === id ? '2px solid #1e40af' : '2px solid transparent',
                  marginBottom: -2, display: 'flex', alignItems: 'center', gap: 4,
                }}><Icon name={icon} size={13} /><span>{label}</span></button>
              ))}
            </div>
          </div>
          {isNet ? (
            <>
              {activeTab === 'area' && renderNetTable(commReport.byArea, commReturnsReport?.byArea ?? [], t.reports.colArea, false, commViewMode, undefined, undefined, 'area')}
              {activeTab === 'item' && renderNetTable(commReport.byItem, commReturnsReport?.byItem ?? [], t.reports.colItem, false, commViewMode, undefined, undefined, 'item')}
            </>
          ) : (
            <>
              {activeTab === 'area' && renderBreakdownTable(viewData?.byArea ?? [], viewData?.totalValue ?? 0, t.reports.colArea, false, commViewMode)}
              {activeTab === 'item' && renderBreakdownTable(viewData?.byItem ?? [], viewData?.totalValue ?? 0, t.reports.colItem, false, commViewMode)}
            </>
          )}
          {activeTab === 'item' && commRepId && (
            <div style={{ marginTop: 16 }}>
              <button
                style={{ marginBottom: 10, fontSize: 13, padding: '7px 18px', borderRadius: 8, border: '1.5px solid #6366f1', background: showTargets ? '#eef2ff' : '#f9fafb', color: '#4f46e5', fontWeight: 700, cursor: 'pointer', display: 'inline-flex', alignItems: 'center', gap: 6 }}
                onClick={() => {
                  if (!showTargets) { loadTargetsForRep('commercial', commRepId); setShowTargets(true); }
                  else { setShowTargets(false); }
                }}
              >
                <Icon name="target" size={13} /> {showTargets ? 'إخفاء مقارنة التارگت' : 'مقارنة التارگت بالمبيعات'}
              </button>
              {showTargets && (
                targetsLoading ? <div style={{ textAlign: 'center', padding: 20, color: '#6b7280' }}>جاري التحميل...</div> : (
                  <div style={{ background: '#fff', border: '1px solid #e2e8f0', borderRadius: 10, overflow: 'hidden', boxShadow: '0 1px 4px rgba(0,0,0,.05)' }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '10px 14px', borderBottom: '1px solid #f1f5f9', background: '#f8fafc' }}>
                      <span style={{ fontWeight: 700, fontSize: 13, color: '#1e40af', display: 'flex', alignItems: 'center', gap: 5 }}><Icon name="target" size={13} /> مقارنة التارگت بالمبيعات</span>
                      <button onClick={() => setHideEmptyTargetRows(v => !v)} style={{ marginRight: 'auto', padding: '4px 12px', borderRadius: 20, border: 'none', cursor: 'pointer', fontSize: 12, fontWeight: 700, background: hideEmptyTargetRows ? '#1a56db' : '#f1f5f9', color: hideEmptyTargetRows ? '#fff' : '#374151', display: 'inline-flex', alignItems: 'center', gap: 4 }} title="إخفاء الايتمات التي ليس لها مبيع ولا تارگت">
                        {hideEmptyTargetRows ? <><Icon name="view" size={12} /> إظهار كل الايتمات</> : <><Icon name="blocked" size={12} /> إخفاء الفارغة</>}
                      </button>
                    </div>
                    <div style={{ overflowX: 'auto' }}>
                    <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 13 }}>
                      <thead>
                        <tr style={{ background: '#1e40af' }}>
                          <th style={{ padding: '10px 14px', textAlign: 'right', fontWeight: 700, fontSize: 13, color: '#fff', borderLeft: '1px solid rgba(255,255,255,.15)' }}>المادة</th>
                          <th style={{ padding: '10px 14px', textAlign: 'center', fontWeight: 700, fontSize: 13, color: '#fff', borderLeft: '1px solid rgba(255,255,255,.15)' }}>التارگت</th>
                          <th style={{ padding: '10px 14px', textAlign: 'center', fontWeight: 700, fontSize: 13, color: '#fff', background: 'rgba(255,255,255,.12)', borderLeft: '1px solid rgba(255,255,255,.15)' }}>صافي الكمية</th>
                          <th style={{ padding: '10px 14px', textAlign: 'center', fontWeight: 700, fontSize: 13, color: '#fff', background: 'rgba(255,255,255,.12)' }}>نسبة التحقق</th>
                        </tr>
                      </thead>
                      <tbody>
                        {targetData.length === 0 ? (
                          <tr><td colSpan={4} style={{ textAlign: 'center', color: '#9ca3af', padding: 28, fontSize: 13 }}>لا يوجد تارگت مسجل لهذا المندوب في الفترة المحددة</td></tr>
                        ) : targetData.filter(td => {
                          if (!hideEmptyTargetRows) return true;
                          const netQty   = targetActualNet.get(td.itemId) ?? 0;
                          return td.target > 0 || netQty !== 0;
                        }).map((td, i) => {
                          const netQty    = targetActualNet.get(td.itemId) ?? 0;
                          const pct       = td.target > 0 ? (netQty / td.target) * 100 : null;
                          const color     = pct === null ? '#6b7280' : pct >= 100 ? '#059669' : pct >= 80 ? '#d97706' : '#dc2626';
                          const rowBg = i % 2 === 0 ? '#fff' : '#f9fafb';
                          return (
                            <tr key={td.itemId} style={{ background: rowBg }} onMouseEnter={e => (e.currentTarget.style.background = '#eff6ff')} onMouseLeave={e => (e.currentTarget.style.background = rowBg)}>
                              <td style={{ padding: '8px 14px', textAlign: 'right', fontWeight: 600, color: '#1e293b', borderBottom: '1px solid #f1f5f9' }}>{td.itemName}</td>
                              <td style={{ padding: '8px 14px', textAlign: 'center', color: '#1d4ed8', fontWeight: 600, borderBottom: '1px solid #f1f5f9' }}>{fmt(td.target)}</td>
                              <td style={{ padding: '8px 14px', textAlign: 'center', borderBottom: '1px solid #f1f5f9' }}>
                                <span style={{ background: netQty >= 0 ? '#ecfdf5' : '#fef2f2', color: netQty >= 0 ? '#065f46' : '#991b1b', borderRadius: 5, padding: '2px 8px', fontWeight: 800, fontSize: 12 }}>{fmtSigned(netQty)}</span>
                              </td>
                              <td style={{ padding: '8px 14px', textAlign: 'center', borderBottom: '1px solid #f1f5f9' }}>
                                {pct !== null ? (
                                  <span style={{ background: color + '22', color, borderRadius: 5, padding: '2px 10px', fontWeight: 800, fontSize: 13 }}>{Math.round(pct)}%</span>
                                ) : '—'}
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                      {targetData.length > 0 && (() => {
                        // Only items that actually carry a target count toward the overall ratio —
                        // sales of non-targeted items (target = 0, shown as "—" per-row) must not
                        // inflate the total achievement %.
                        const targetedRows = targetData.filter(td => td.target > 0);
                        const totalTarget = targetedRows.reduce((s, td) => s + td.target, 0);
                        const totalNet    = targetedRows.reduce((s, td) => s + (targetActualNet.get(td.itemId) ?? 0), 0);
                        const totalPct    = totalTarget > 0 ? Math.round((totalNet / totalTarget) * 100) : null;
                        const pctColor    = totalPct === null ? '#6b7280' : totalPct >= 100 ? '#059669' : totalPct >= 80 ? '#d97706' : '#dc2626';
                        return (
                          <tfoot>
                            <tr style={{ background: '#f0fdf4', borderTop: '2px solid #bbf7d0', fontWeight: 800 }}>
                              <td style={{ padding: '10px 14px', color: '#065f46', textAlign: 'right' }}>الإجمالي</td>
                              <td style={{ padding: '10px 14px', color: '#1d4ed8', textAlign: 'center' }}>{fmt(totalTarget)}</td>
                              <td style={{ padding: '10px 14px', textAlign: 'center' }}><span style={{ background: totalNet >= 0 ? '#ecfdf5' : '#fef2f2', color: totalNet >= 0 ? '#065f46' : '#991b1b', borderRadius: 5, padding: '2px 8px', fontWeight: 800, fontSize: 13 }}>{fmtSigned(totalNet)}</span></td>
                              <td style={{ padding: '10px 14px', textAlign: 'center' }}>{totalPct !== null ? <span style={{ background: pctColor + '22', color: pctColor, borderRadius: 5, padding: '2px 10px', fontWeight: 800, fontSize: 15 }}>{totalPct}%</span> : '—'}</td>
                            </tr>
                          </tfoot>
                        );
                      })()}
                    </table>
                    </div>
                  </div>
                )
              )}
            </div>
          )}
        </>
        );
      })()}

      {srcLines && <SourceLinesModal url={srcLines.url} title={srcLines.title} headers={authH()} onClose={() => setSrcLines(null)} />}
      {/* ─── Scientific Rep Report ─── */}
      {repMode === 'scientific' && sciReport?.period && !isGroupId(sciRepId) && (
        <RepPeriodNote period={sciReport.period} name={sciReport.repName} returns={sciReturnsReport?.period}
          fmtValue={n => `${n < 0 ? '-' : ''}${fmtVal(Math.abs(n))} ${fileCurrencyMode === 'USD' ? 'دولار' : 'دينار'}`} />
      )}
      {repMode === 'scientific' && sciReport && (() => {
        const viewData    = reportView === 'returns' ? sciReturnsReport! : sciReport;
        const netValTotal = (sciReport?.totalValue ?? 0) - (sciReturnsReport?.totalValue ?? 0);
        const isNet = reportView === 'net';
        const hasRet = (sciReturnsReport?.totalQty ?? 0) > 0;
        // Net qty per target item, matched tolerantly (slash/space, pack suffixes…) — see itemNameMatch.ts
        const targetActualNet = buildTargetActuals(targetData, sciReport.byItem, sciReturnsReport?.byItem ?? []);
        // توزيع الصافي حسب مصدر الملف (مكتب/ميركاتو) — يظهر فقط حين يكون التحليل
        // الحالي مبنياً على دمج ملف مكتب مع ملف ميركاتو معاً (كلاهما له صفوف فعلية).
        const src = sciReport.bySource;
        // الكوديشن (ومنه طلبيات الترانزيت من ملف المكتب) يُظهر الصندوق بلا ملف ميركاتو أيضاً.
        // يظهر دائماً (حتى لمندوب بلا مكتب/ميركاتو/لكوديشن) — القسم الفارغ يُعرض صفراً.
        const hasMixedSources = true;
        const officeNetVal  = (src?.office.totalValue  ?? 0) - (sciReturnsReport?.bySource?.office.totalValue  ?? 0);
        // حين يوجد كوديشن، سطر Mercato = ميركاتو بدونه، كي تُجمَع الأسطر الثلاثة للإجمالي.
        const mercOf = (b: any) => (b?.hasCondition && b?.mercatoOnly) ? b.mercatoOnly : b?.mercato;
        const mercatoNetVal = (mercOf(src)?.totalValue ?? 0) - (mercOf(sciReturnsReport?.bySource)?.totalValue ?? 0);
        // نفس التوزيع لكن لقيمة الخانة المعروضة حالياً فقط (مبيع أو ارجاع) بدل الصافي —
        // يظهر في كل الخانات لا الصافي وحده، للمقارنة بين الملفين مباشرة أياً كانت الخانة.
        const viewSrc = viewData?.bySource;
        const viewHasMixedSources = true;
        // صندوق واحد مدمج (قيمة + عدد طلبيات معاً) لكل مصدر ملف — Office/Mercato
        // بدل الشرح العربي الطويل، للدلالة المختصرة فقط.
        const condNetVal = (src?.condition?.totalValue ?? 0) - (sciReturnsReport?.bySource?.condition?.totalValue ?? 0);
        const srcArrow = (kind: 'office' | 'mercato' | 'condition', label: string) => (
          <button type="button" title={`عرض سطور ${label} كما في الملف`}
            onClick={() => {
              const req = sciReportReq(sciRepId);
              if (!req) return;
              setSrcLines({ url: `${req.base}&sourceLines=${kind}`, title: `${label} — ${sciReport.repName ?? ''}` });
            }}
            style={{ width: 22, height: 22, padding: 0, border: '1px solid #c7d2fe', background: '#eef2ff', color: '#4338ca', borderRadius: 6, cursor: 'pointer', fontSize: 12, fontWeight: 800, lineHeight: 1 }}>
            ‹
          </button>
        );
        const renderSourceBox = (officeValStr: string, mercatoValStr: string, officeColor: string, mercatoColor: string, officeCount: number, mercatoCount: number,
          liq?: { valStr: string; color: string; count: number } | null) => (
          <div style={{ background: '#f8fafc', border: '1.5px solid #e2e8f0', borderRadius: 10, padding: '8px 14px', display: 'flex', alignItems: 'center', boxShadow: '0 2px 8px rgba(0,0,0,.06)' }}
            title="توزيع القيمة وعدد الطلبيات حسب مصدر الملف (Office = ملف المكتب، Mercato = ميركاتو)">
            <div style={{ display: 'grid', gridTemplateColumns: 'auto auto auto auto', columnGap: 8, rowGap: 5, alignItems: 'center' }}>
              {!provLiqReport && (<>
                {srcArrow('office', 'Office')}
                <Icon name="navOrgStructure" size={13} style={{ color: '#64748b' }} />
                <span style={{ fontSize: 11, fontWeight: 700, color: '#64748b' }}>Office</span>
                <span style={{ fontSize: 12.5, fontWeight: 800, color: officeColor, whiteSpace: 'nowrap' }}>{officeValStr} <span style={{ fontSize: 14, fontWeight: 800, color: '#1d4ed8' }}>· {fmt(officeCount)}🧾</span></span>
              </>)}
              {srcArrow('mercato', 'Mercato')}
              <Icon name="pharmacy" size={13} style={{ color: '#64748b' }} />
              <span style={{ fontSize: 11, fontWeight: 700, color: '#64748b' }}>Mercato</span>
              <span style={{ fontSize: 12.5, fontWeight: 800, color: mercatoColor, whiteSpace: 'nowrap' }}>{mercatoValStr} <span style={{ fontSize: 14, fontWeight: 800, color: '#1d4ed8' }}>· {fmt(mercatoCount)}🧾</span></span>
              {liq && (<>
                {srcArrow('condition', 'Liquidation')}
                <Icon name="uploadSales" size={13} style={{ color: '#64748b' }} />
                <span style={{ fontSize: 11, fontWeight: 700, color: '#64748b' }} title={provLiqReport ? 'ملف اللكوديشن باسم المندوب، عدا الموجود منه في Mercato' : 'ملف اللكوديشن (طلبيات البوت والفواتير)، وللمسوقين ترانزيت الفارمسي من ملف المكتب — مفصول عن Mercato وOffice'}>Liquidation</span>
                <span style={{ fontSize: 12.5, fontWeight: 800, color: liq.color, whiteSpace: 'nowrap' }}>{liq.valStr} <span style={{ fontSize: 14, fontWeight: 800, color: '#1d4ed8' }}>· {fmt(liq.count)}🧾</span></span>
              </>)}
              {provLiqReport && (sciReport.repSaleDuplicates ?? 0) > 0 && (
                <span style={{ gridColumn: '1 / -1', fontSize: 10.5, color: '#64748b' }}>{fmt(sciReport.repSaleDuplicates ?? 0)} سطر مكرر حُسب مرة واحدة</span>
              )}
            </div>
          </div>
        );
        // ⭐ رئيسي / ◽ ثانوي — مقارنة ايتمات المسوّق (server/lib/itemTiers.js). تظهر متى ضبط
        // السوبر أدمن فئات لهذا المسوّق أو مديره. صافٍ في خانة الصافي، وإلا قيمة الخانة.
        const tierBox = (() => {
          const bt = sciReport.byItemTier;
          if (!bt) return null;
          const pick = (k: 'main' | 'secondary') => isNet
            ? { val: bt[k].totalValue - (sciReturnsReport?.byItemTier?.[k].totalValue ?? 0), orders: bt[k].orderCount }
            : { val: viewData?.byItemTier?.[k].totalValue ?? 0, orders: viewData?.byItemTier?.[k].orderCount ?? 0 };
          const main = pick('main'), sec = pick('secondary');
          const hidden = bt.modes.length > 0 && bt.modes.every(m => m === 'hide');
          const uncounted = bt.modes.includes('separate');
          const base = Math.abs(main.val) + Math.abs(sec.val);
          const pct = (v: number) => (base ? Math.round(Math.abs(v) / base * 100) : 0);
          const f = isNet ? fmtValSigned : fmtVal;
          const line = (icon: string, label: string, v: { val: number; orders: number }, color: string, badge?: string) => (<>
            <span style={{ fontSize: 13 }}>{icon}</span>
            <span style={{ fontSize: 11.5, fontWeight: 800, color }}>{label}</span>
            <span style={{ fontSize: 12.5, fontWeight: 800, color: v.val >= 0 ? '#1e293b' : '#991b1b', whiteSpace: 'nowrap' }}>{f(v.val)}</span>
            <span style={{ fontSize: 11.5, fontWeight: 700, color: '#64748b', whiteSpace: 'nowrap' }}>
              {pct(v.val)}% · <span style={{ color: '#1d4ed8' }}>{fmt(v.orders)}🧾</span>
              {badge && <span style={{ marginRight: 6, fontSize: 10, fontWeight: 800, color: '#9a3412', background: '#ffedd5', border: '1px solid #fed7aa', borderRadius: 6, padding: '1px 6px' }}>{badge}</span>}
            </span>
          </>);
          return (
            <div style={{ background: '#fffbeb', border: '1.5px solid #fde68a', borderRadius: 10, padding: '8px 14px', boxShadow: '0 2px 8px rgba(0,0,0,.06)' }}
              title="مبيع الايتمات الرئيسية مقابل الثانوية لهذا المسوّق — الفئات تُضبط من السوبر أدمن ← المستخدم ← «رئيسي / ثانوي»">
              <div style={{ display: 'grid', gridTemplateColumns: 'auto auto auto auto', columnGap: 8, rowGap: 5, alignItems: 'center' }}>
                {line('⭐', 'رئيسية', main, '#a16207')}
                {hidden
                  ? (<><span style={{ fontSize: 13 }}>◽</span><span style={{ fontSize: 11.5, fontWeight: 800, color: '#64748b', gridColumn: 'span 3' }}>الثانوية مخفية لهذا المسوّق</span></>)
                  : line('◽', 'ثانوية', sec, '#475569', uncounted ? 'خارج المجموع' : undefined)}
              </div>
              {!hidden && base > 0 && (
                <div style={{ display: 'flex', height: 5, borderRadius: 3, overflow: 'hidden', marginTop: 7, background: '#e2e8f0' }}>
                  <div style={{ width: `${pct(main.val)}%`, background: '#f59e0b' }} />
                  <div style={{ width: `${pct(sec.val)}%`, background: '#94a3b8' }} />
                </div>
              )}
            </div>
          );
        })();
        // الأزرار الأربعة (ميزات اختيارية) بحجم واحد في مجموعة واحدة على يسار صف البطاقات.
        // label: نص واحد، أو [الطويل للكمبيوتر, المختصر للهاتف]. على الهاتف: شرائح صغيرة بشبكة بعرض الشاشة.
        const toggleBtn = (key: string, on: boolean, label: string | [string, string], title: string, onClick: () => void, onColors = { bg: '#d1fae5', bd: '#6ee7b7', fg: '#065f46' }) => (
          <button key={key} onClick={onClick} title={title}
            style={{ width: isMobile ? '100%' : 172, height: isMobile ? 30 : 36, minWidth: 0, display: 'inline-flex', alignItems: 'center', justifyContent: 'center', gap: 4, whiteSpace: 'nowrap', overflow: 'hidden',
              padding: isMobile ? '0 4px' : undefined,
              background: on ? onColors.bg : '#fff', border: `1.5px solid ${on ? onColors.bd : '#e2e8f0'}`, borderRadius: isMobile ? 8 : 10, cursor: 'pointer',
              fontSize: isMobile ? 11.5 : 12, fontWeight: 800, color: on ? onColors.fg : '#475569', fontFamily: 'inherit', boxShadow: isMobile ? 'none' : '0 2px 8px rgba(0,0,0,.06)' }}>
            {typeof label === 'string' ? label : (isMobile ? label[1] : label[0])}
          </button>
        );
        const sciTogglesList = [
          showExcludePharmacy && canExPharm && toggleBtn('exPharm', excludePharmacy, ['🏪 بدون الفارمسي', '🏪 بلا فارمسي'],
            excludePharmacy
              ? 'مبيعات/مرتجعات المكتب المحسوبة للفارمسي لاين معزولة — اضغط لإرجاعها'
              : 'عزل مبيعات وارجاعات المكتب المحسوبة للفارمسي لاين (بمعلومات الزبون، أو بمطابقة طلبيات اليزن حسب إعداد الشركة)',
            () => {
              const v = !excludePharmacy;
              setExcludePharmacy(v);
              try { sessionStorage.setItem('rpt_exPharm', v ? '1' : '0'); } catch { /* ignore */ }
              if (sciRepId) loadSciReport(sciRepId, { exPharm: v });
            }),
          showExcludePharmacy && canExComm && toggleBtn('exComm', excludeCommercial, ['💼 بدون التجاري', '💼 بلا تجاري'],
            excludeCommercial ? 'مبيعات/مرتجعات المكتب المصنّفة «تجاري» معزولة — اضغط لإرجاعها' : 'عزل مبيعات وارجاعات المكتب المصنّفة «تجاري» في معلومات الزبون',
            () => {
              const v = !excludeCommercial;
              setExcludeCommercial(v);
              try { sessionStorage.setItem('rpt_exComm', v ? '1' : '0'); } catch { /* ignore */ }
              if (sciRepId) loadSciReport(sciRepId, { exComm: v });
            }),
          sciReport.byCustomerClass && canClassTable && toggleBtn('classTable', showClassTable, ['📊 علمي / تجاري / فارمسي', '📊 التصنيف'],
            'صافي المبيعات (كمية وقيمة) حسب «معلومات الزبون»: علمي / مذاخر / تجاري / فارمسي',
            () => { const v = !showClassTable; setShowClassTable(v); if (v && !isNet) setReportView('net'); },
            { bg: '#ede9fe', bd: '#c4b5fd', fg: '#6d28d9' }),
          sciReport.byCustomerClass && canMergeWh && toggleBtn('mergeWh', mergeWarehouses, mergeWarehouses ? ['🔗 علمي + مذاخر (مدموج)', '🔗 مدموج'] : ['🔗 دمج المذاخر مع العلمي', '🔗 دمج المذاخر'],
            mergeWarehouses ? 'المذاخر مدموجة مع العلمي في جدول التصنيف — اضغط لفصلها' : 'دمج المذاخر (ميركاتو / لكوديشن) مع العلمي في حقل واحد في جدول التصنيف',
            () => {
              const v = !mergeWarehouses;
              setMergeWarehouses(v);
              try { sessionStorage.setItem('rpt_mergeWh', v ? '1' : '0'); } catch { /* ignore */ }
            },
            { bg: '#dbeafe', bd: '#93c5fd', fg: '#1d4ed8' }),
          sciReport.byCustomerClass && pharmWhAvailable && toggleBtn('pharmWh', pharmWh, pharmWh ? ['🏪 فارمسي: مكتب + مذاخر', '🏪 فارمسي+مذاخر'] : ['🏪 أضف مذاخر الفارمسي', '🏪 مذاخر فارمسي'],
            pharmWh ? 'عمود فارمسي يشمل مبيع المسوقين من المذاخر (للمقارنة فقط) — اضغط لإرجاعه للمكتب فقط' : 'إضافة مبيع المسوقين من المذاخر (ميركاتو / لكوديشن) لايتمات الشركة إلى عمود فارمسي — للمقارنة فقط، لا يدخل صافي التقرير',
            () => {
              const v = !pharmWh;
              setPharmWh(v);
              try { sessionStorage.setItem('rpt_pharmWh', v ? '1' : '0'); } catch { /* ignore */ }
              if (v && !showClassTable) { setShowClassTable(true); if (!isNet) setReportView('net'); }
            },
            { bg: '#fce7f3', bd: '#f9a8d4', fg: '#9d174d' }),
        ].filter(Boolean);
        // marginRight:auto في RTL يدفع المجموعة إلى يسار الصف.
        const sciToggles = sciTogglesList.length > 0 && (
          <div style={isMobile
            ? { width: '100%', display: 'grid', gridTemplateColumns: `repeat(${Math.min(3, sciTogglesList.length)}, minmax(0, 1fr))`, gap: 6 }
            : { marginRight: 'auto', alignSelf: 'center', display: 'flex', flexWrap: 'wrap', gap: 8, justifyContent: 'flex-end' }}>
            {sciTogglesList}
          </div>
        );
        return (
        <>
          {/* Info tags */}
          <div style={{ margin: '8px 0 4px' }}>
            {/* صف واحد: زر التفاصيل (يمين) + كبسولة الأدوات (يسار) بنفس المستوى */}
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap' }}>
            <button onClick={() => setShowInfoTags(v => !v)} style={{ background: showInfoTags ? '#ede9fe' : '#f3f4f6', border: `1px solid ${showInfoTags ? '#c4b5fd' : '#e5e7eb'}`, borderRadius: 20, padding: '4px 14px', cursor: 'pointer', fontSize: '1rem', color: showInfoTags ? '#6d28d9' : '#6b7280' }} title={showInfoTags ? 'إخفاء التفاصيل' : 'عرض المناطق والمندوبين والأيتمات'}>
              {showInfoTags ? '🔼' : '🔽'}
            </button>
            {renderToolsCapsule({ withExport: true, align: 'center', viewMode: sciViewMode, setViewMode: setSciViewMode })}
            </div>
            {showInfoTags && (
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.5rem', marginTop: '0.6rem' }}>
                {sciReport.assignedCommercialReps.map(r => (<span key={r.id} className="tag tag--green"><Icon name="money" size={11} /> {r.name}</span>))}
                {sciReport.assignedAreas.map(a => (<span key={a.id} className="tag tag--purple"><Icon name="location" size={11} /> {a.name}</span>))}
                {sciReport.assignedItems.map(i => (<span key={i.id} className="tag tag--orange"><Icon name="drug" size={11} /> {i.name}</span>))}
                {sciReport.assignedCommercialReps.length === 0 && !isGroupId(sciRepId) && sciRepsAll.find(r => String(r.id) === sciRepId)?.repKind !== 'pharmacy' && (<span className="tag" style={{ background: '#fee2e2', color: '#dc2626' }}><Icon name="warning" size={11} /> {t.reports.noCommRepsAssigned}</span>)}
              </div>
            )}
          </div>

          {/* KPI Cards — Scientific */}
          <div style={{ marginBottom: 4 }}>
            {renderViewToggle(true, hasRet, false)}
            {isNet ? (
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 10, marginTop: 10 }}>
              <div style={{ background: netValTotal >= 0 ? '#ecfdf5' : '#fef2f2', border: `1.5px solid ${netValTotal >= 0 ? '#6ee7b7' : '#fca5a5'}`, borderRadius: 10, padding: '10px 16px', display: 'flex', alignItems: 'center', gap: 14, boxShadow: '0 2px 8px rgba(0,0,0,.06)' }}>
                <div style={{ background: netValTotal >= 0 ? '#d1fae5' : '#fee2e2', borderRadius: 8, width: 44, height: 44, display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: 22, flexShrink: 0 }}>{netValTotal >= 0 ? <Icon name="checkCircle" size={22} style={{ color: '#065f46' }} /> : <Icon name="warning" size={22} style={{ color: '#991b1b' }} />}</div>
                <div>
                  <div style={{ fontSize: 22, fontWeight: 900, color: netValTotal >= 0 ? '#065f46' : '#991b1b', lineHeight: 1 }}>{fmtValSigned(netValTotal)}</div>
                  <div style={{ fontSize: 11, color: '#6b7280', marginTop: 3 }}>{currStatNet}</div>
                </div>
                <div style={{ borderRight: '1.5px dashed #cbd5e1', paddingRight: 14, marginRight: 2, display: 'flex', alignItems: 'center', gap: 8 }} title="عدد الطلبيات الفعلي — صفوف نفس الطلبية (عدة أصناف) تُحسب كطلبية واحدة">
                  <Icon name="checkCircle" size={18} style={{ color: '#1d4ed8' }} />
                  <div>
                    <div style={{ fontSize: 18, fontWeight: 900, color: '#1d4ed8', lineHeight: 1 }}>{fmt(sciReport.orderCount)}</div>
                    <div style={{ fontSize: 10, color: '#6b7280', marginTop: 2 }}>عدد الطلبيات</div>
                  </div>
                </div>
              </div>
              {hasMixedSources && renderSourceBox(
                fmtValSigned(officeNetVal), fmtValSigned(mercatoNetVal),
                officeNetVal >= 0 ? '#065f46' : '#991b1b', mercatoNetVal >= 0 ? '#065f46' : '#991b1b',
                src?.office.orderCount ?? 0, mercOf(src)?.orderCount ?? 0,
                { valStr: fmtValSigned(condNetVal), color: condNetVal >= 0 ? '#065f46' : '#991b1b', count: src?.condition?.orderCount ?? 0 },
              )}
              {tierBox}
              {sciToggles}
              </div>
            ) : null}
            {isNet && showClassTable && sciReport.byCustomerClass && (() => {
              const cls = sciReport.byCustomerClass!, ret = sciReturnsReport?.byCustomerClass;
              const shown = classCols.map(([col, label]) => {
                const ks = ALL_CLASSES.filter(k => classBucket(k) === col);
                // مذاخر المسوقين تُضاف لفارمسي هنا فقط (للمقارنة) — لا لصافي التقرير أعلاه.
                const wh = col === 'pharmacy' && pharmWh ? mktWhData : null;
                return {
                  k: col, label, wh,
                  qty: ks.reduce((s, k) => s + cls[k].totalQty - (ret?.[k].totalQty ?? 0), 0) + (wh?.totalQty ?? 0),
                  val: ks.reduce((s, k) => s + cls[k].totalValue - (ret?.[k].totalValue ?? 0), 0) + (wh?.totalValue ?? 0),
                };
              });
              const rows = shown;
              const totQty = rows.reduce((s, r) => s + r.qty, 0), totVal = rows.reduce((s, r) => s + r.val, 0);
              // نسبة مشاركة كل تصنيف من مجموع القيمة الصافية.
              const share = (v: number) => (totVal > 0 ? `${((v / totVal) * 100).toFixed(1)}%` : '—');
              const th: React.CSSProperties = { padding: '8px 12px', textAlign: 'right', fontSize: 12, color: '#64748b', fontWeight: 700, borderBottom: '1.5px solid #e2e8f0' };
              const td: React.CSSProperties = { padding: '8px 12px', fontSize: 13, fontWeight: 700, borderBottom: '1px solid #f1f5f9', whiteSpace: 'nowrap' };
              return (
                <div style={{ marginTop: 10, overflowX: 'auto', border: '1.5px solid #e2e8f0', borderRadius: 10, background: '#fff', maxWidth: 660 }}>
                  <table style={{ width: '100%', borderCollapse: 'collapse' }}>
                    <thead><tr style={{ background: '#f8fafc' }}><th style={th}>التصنيف</th><th style={th}>الكمية (صافي)</th><th style={th}>القيمة (صافي)</th><th style={th}>النسبة</th></tr></thead>
                    <tbody>
                      {shown.map(r => (
                        <tr key={r.k}>
                          <td style={td}>
                            {r.label}
                            {r.k === 'pharmacy' && pharmWh && (
                              <div style={{ fontSize: 10.5, fontWeight: 600, color: '#9d174d', marginTop: 2 }}>
                                {!mktWhReady ? '⏳ جاري حساب مذاخر المسوقين…'
                                  : mktWh?.error ? `⚠️ ${mktWh.error}`
                                  : `🏢 مكتب ${fmtValSigned(r.val - (r.wh?.totalValue ?? 0))} · 🏬 مذاخر ${fmtValSigned(r.wh?.totalValue ?? 0)}`}
                              </div>
                            )}
                          </td>
                          <td style={{ ...td, color: '#1d4ed8' }}>{fmt(r.qty)}</td>
                          <td style={{ ...td, color: r.val >= 0 ? '#065f46' : '#991b1b' }}>{fmtValSigned(r.val)}</td>
                          <td style={{ ...td, color: '#475569' }}>{share(r.val)}</td>
                        </tr>
                      ))}
                      <tr style={{ background: '#f8fafc' }}>
                        <td style={{ ...td, fontWeight: 900 }}>المجموع</td>
                        <td style={{ ...td, fontWeight: 900, color: '#1d4ed8' }}>{fmt(totQty)}</td>
                        <td style={{ ...td, fontWeight: 900, color: totVal >= 0 ? '#065f46' : '#991b1b' }}>{fmtValSigned(totVal)}</td>
                        <td style={{ ...td, fontWeight: 900, color: '#475569' }}>{totVal > 0 ? '100%' : '—'}</td>
                      </tr>
                    </tbody>
                  </table>
                  {pharmWh && (
                    <div style={{ padding: '6px 12px', fontSize: 11, color: '#64748b', borderTop: '1px solid #f1f5f9', whiteSpace: 'normal' }}>
                      🏬 مذاخر الفارمسي = مبيع المسوقين من ميركاتو / اللكوديشن للايتمات المشتركة بينهم وبين مدير الشركة فقط — للمقارنة، غير محسوب في صافي القيمة أعلاه.
                    </div>
                  )}
                </div>
              );
            })()}
            {isNet ? null : (
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 10, marginTop: 10 }}>
              <div style={{ background: reportView === 'returns' ? '#fef2f2' : '#ecfdf5', border: `1.5px solid ${reportView === 'returns' ? '#fca5a5' : '#6ee7b7'}`, borderRadius: 10, padding: '10px 16px', display: 'flex', alignItems: 'center', gap: 14, boxShadow: '0 2px 8px rgba(0,0,0,.06)' }}>
                <div style={{ background: reportView === 'returns' ? '#fee2e2' : '#d1fae5', borderRadius: 8, width: 44, height: 44, display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: 22, flexShrink: 0 }}><Icon name="money" size={22} style={{ color: reportView === 'returns' ? '#991b1b' : '#065f46' }} /></div>
                <div>
                  <div style={{ fontSize: 22, fontWeight: 900, color: reportView === 'returns' ? '#991b1b' : '#065f46', lineHeight: 1 }}>{fmtVal(viewData?.totalValue ?? 0)}</div>
                  <div style={{ fontSize: 11, color: '#6b7280', marginTop: 3 }}>{currStatTotal}</div>
                </div>
                <div style={{ borderRight: '1.5px dashed #cbd5e1', paddingRight: 14, marginRight: 2, display: 'flex', alignItems: 'center', gap: 8 }} title="عدد الطلبيات الفعلي — صفوف نفس الطلبية (عدة أصناف) تُحسب كطلبية واحدة">
                  <Icon name="checkCircle" size={18} style={{ color: '#1d4ed8' }} />
                  <div>
                    <div style={{ fontSize: 18, fontWeight: 900, color: '#1d4ed8', lineHeight: 1 }}>{fmt(viewData?.orderCount ?? 0)}</div>
                    <div style={{ fontSize: 10, color: '#6b7280', marginTop: 2 }}>عدد الطلبيات</div>
                  </div>
                </div>
              </div>
              {viewHasMixedSources && renderSourceBox(
                fmtVal(viewSrc?.office.totalValue ?? 0), fmtVal(mercOf(viewSrc)?.totalValue ?? 0),
                '#1e293b', '#1e293b',
                viewSrc?.office.orderCount ?? 0, mercOf(viewSrc)?.orderCount ?? 0,
                { valStr: fmtVal(viewSrc?.condition?.totalValue ?? 0), color: '#1e293b', count: viewSrc?.condition?.orderCount ?? 0 },
              )}
              {tierBox}
              {sciToggles}
              </div>
            )}
          </div>

          {/* Sub-tabs — Scientific */}
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 8, marginBottom: 6 }}>
            <div className="m-scroll-row" style={{ display: 'flex', gap: 2, borderBottom: '2px solid #e2e8f0', alignItems: 'flex-end' }}>
              {([['area','location',t.reports.tabByArea], ['item','drug',t.reports.tabByItem], ['rep','person',t.reports.tabByCommRep]] as [string, import('../config/icons').IconName, string][]).map(([id, icon, label]) => (
                <button key={id} onClick={() => setActiveTab(id as 'area' | 'item' | 'rep')} title={label} style={{
                  padding: '7px 16px', border: 'none', borderRadius: '6px 6px 0 0', cursor: 'pointer',
                  background: activeTab === id ? '#fff' : 'transparent',
                  color: activeTab === id ? '#1e40af' : '#6b7280',
                  fontWeight: activeTab === id ? 700 : 500, fontSize: 13,
                  borderBottom: activeTab === id ? '2px solid #1e40af' : '2px solid transparent',
                  marginBottom: -2, display: 'flex', alignItems: 'center', gap: 4,
                }}><Icon name={icon} size={13} /><span>{label}</span></button>
              ))}
            </div>
          </div>
          {isNet && showClassTable && sciReport.byCustomerClass ? (() => {
            // الجدول السفلي مقسَّماً علمي/تجاري/فارمسي (صافي: مبيع − ارجاع) لكل منطقة/ايتم/مندوب.
            const key = activeTab === 'area' ? 'byArea' : activeTab === 'item' ? 'byItem' : 'byRep';
            const norm = (n: string) => activeTab === 'area' ? normalizeAr(n) : n;
            type Cell = { q: number; v: number };
            const map = new Map<string, { name: string; cells: Record<string, Cell> }>();
            const add = (rows: BreakdownRow[] | undefined, k: string, sign: number) => {
              for (const r of rows ?? []) {
                const id = norm(r.name);
                if (!map.has(id)) map.set(id, { name: r.name, cells: {} });
                const c = (map.get(id)!.cells[k] ??= { q: 0, v: 0 });
                c.q += sign * r.totalQty; c.v += sign * r.totalValue;
              }
            };
            for (const k of ALL_CLASSES) {
              add(sciReport.byCustomerClass![k][key], classBucket(k), 1);
              add(sciReturnsReport?.byCustomerClass?.[k][key], classBucket(k), -1);
            }
            if (pharmWh && mktWhData) add(mktWhData[key], 'pharmacy', 1); // صافٍ جاهز من الخادم
            const cols = classCols;
            const tot = (r: { cells: Record<string, Cell> }) => Object.values(r.cells).reduce((s, c) => ({ q: s.q + c.q, v: s.v + c.v }), { q: 0, v: 0 });
            const rows = [...map.values()].sort((a, b) => sciViewMode === 'qty' ? tot(b).q - tot(a).q : tot(b).v - tot(a).v);
            const colTot = (k: string) => rows.reduce((s, r) => ({ q: s.q + (r.cells[k]?.q ?? 0), v: s.v + (r.cells[k]?.v ?? 0) }), { q: 0, v: 0 });
            const grand = rows.reduce((s, r) => { const t2 = tot(r); return { q: s.q + t2.q, v: s.v + t2.v }; }, { q: 0, v: 0 });
            const th: React.CSSProperties = { padding: '9px 10px', textAlign: 'center', fontSize: 12, fontWeight: 800, color: '#fff', background: '#1e3a8a', whiteSpace: 'nowrap', position: 'sticky', top: 0 };
            const td: React.CSSProperties = { padding: '6px 10px', textAlign: 'center', borderBottom: '1px solid #f1f5f9', whiteSpace: 'nowrap' };
            const cell = (c: Cell | undefined, bold = false) => (!c || (!c.q && !c.v)) ? <span style={{ color: '#cbd5e1' }}>—</span> : (
              <div style={{ lineHeight: 1.25 }}>
                <div style={{ fontSize: 13, fontWeight: bold ? 900 : 800, color: '#1d4ed8' }}>{fmt(c.q)}</div>
                <div style={{ fontSize: 11, fontWeight: 700, color: c.v >= 0 ? '#065f46' : '#991b1b' }}>{fmtValSigned(c.v)}</div>
              </div>
            );
            const label = activeTab === 'area' ? t.reports.colArea : activeTab === 'item' ? t.reports.colItem : t.reports.colCommRep;
            return (
              <div style={{ overflowX: 'auto', border: '1.5px solid #e2e8f0', borderRadius: 10, background: '#fff' }}>
                <table style={{ width: '100%', borderCollapse: 'collapse' }}>
                  <thead><tr>
                    <th style={th}>#</th>
                    <th style={{ ...th, textAlign: 'right' }}>{label}</th>
                    {cols.map(([k, l]) => <th key={k} style={th}>{l}<div style={{ fontSize: 10, fontWeight: 600, opacity: .8 }}>كمية / قيمة</div></th>)}
                    <th style={{ ...th, background: '#065f46' }}>المجموع</th>
                  </tr></thead>
                  <tbody>
                    {rows.map((r, i) => (
                      <tr key={r.name} style={{ background: i % 2 ? '#fafafa' : '#fff' }}>
                        <td style={{ ...td, color: '#94a3b8', fontSize: 12 }}>{i + 1}</td>
                        <td style={{ ...td, textAlign: 'right', fontWeight: 700, fontSize: 13 }}>{r.name}</td>
                        {cols.map(([k]) => <td key={k} style={td}>{cell(r.cells[k])}</td>)}
                        <td style={{ ...td, background: '#f0fdf4' }}>{cell(tot(r), true)}</td>
                      </tr>
                    ))}
                    <tr style={{ background: '#f1f5f9' }}>
                      <td style={td} />
                      <td style={{ ...td, textAlign: 'right', fontWeight: 900 }}>المجموع</td>
                      {cols.map(([k]) => <td key={k} style={td}>{cell(colTot(k), true)}</td>)}
                      <td style={{ ...td, background: '#dcfce7' }}>{cell(grand, true)}</td>
                    </tr>
                  </tbody>
                </table>
              </div>
            );
          })() : isNet ? (
            <>
              {activeTab === 'area' && renderNetTable(sciReport.byArea, sciReturnsReport?.byArea ?? [], t.reports.colArea, false, sciViewMode, undefined, undefined, 'area')}
              {activeTab === 'item' && renderNetTable(sciReport.byItem, sciReturnsReport?.byItem ?? [], t.reports.colItem, false, sciViewMode, undefined, undefined, 'item')}
              {activeTab === 'rep'  && renderNetTable(sciReport.byRep,  sciReturnsReport?.byRep  ?? [], t.reports.colCommRep, false, sciViewMode, undefined, undefined, 'rep')}
            </>
          ) : (
            <>
              {activeTab === 'area' && renderBreakdownTable(viewData?.byArea ?? [], viewData?.totalValue ?? 0, t.reports.colArea, false, sciViewMode)}
              {activeTab === 'item' && renderBreakdownTable(viewData?.byItem ?? [], viewData?.totalValue ?? 0, t.reports.colItem, false, sciViewMode)}
              {activeTab === 'rep'  && renderBreakdownTable(viewData?.byRep  ?? [], viewData?.totalValue ?? 0, t.reports.colCommRep, false, sciViewMode)}
            </>
          )}
          {activeTab === 'item' && sciRepId && (
            <div style={{ marginTop: 16 }}>
              <button
                style={{ marginBottom: 10, fontSize: 13, padding: '7px 18px', borderRadius: 8, border: '1.5px solid #6366f1', background: showTargets ? '#eef2ff' : '#f9fafb', color: '#4f46e5', fontWeight: 700, cursor: 'pointer', display: 'inline-flex', alignItems: 'center', gap: 6 }}
                onClick={() => {
                  if (!showTargets) { loadTargetsForRep('scientific', sciRepId); setShowTargets(true); }
                  else { setShowTargets(false); }
                }}
              >
                <Icon name="target" size={13} /> {showTargets ? 'إخفاء مقارنة التارگت' : 'مقارنة التارگت بالمبيعات'}
              </button>
              {showTargets && (
                targetsLoading ? <div style={{ textAlign: 'center', padding: 20, color: '#6b7280' }}>جاري التحميل...</div> : (
                  <div style={{ background: '#fff', border: '1px solid #e2e8f0', borderRadius: 10, overflow: 'hidden', boxShadow: '0 1px 4px rgba(0,0,0,.05)' }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '10px 14px', borderBottom: '1px solid #f1f5f9', background: '#f8fafc', flexWrap: 'wrap' }}>
                      <span style={{ fontWeight: 700, fontSize: 13, color: '#1e40af', display: 'flex', alignItems: 'center', gap: 5 }}><Icon name="target" size={13} /> مقارنة التارگت بالمبيعات</span>
                      {targetTeamMembers != null && (
                        <span title="لا يوجد تارگت معيَّن لهذا التيم ليدر — التارگت المعروض مجموع تارگتات مندوبيه" style={{ fontSize: 11.5, fontWeight: 700, color: '#92400e', background: '#fef3c7', borderRadius: 20, padding: '3px 10px' }}>
                          تارگت الفريق — مجموع {targetTeamMembers} مندوب
                        </span>
                      )}
                      {!isGroupId(sciRepId) && targetData.length > 0 && (
                        <button onClick={() => exportRepTargetsExcel(sciReport?.repName || sciReps.find(r => String(r.id) === sciRepId)?.name || '', targetActualNet)}
                          title="إكسل للمندوب المختار" style={{ marginRight: 'auto', padding: '4px 12px', borderRadius: 20, border: '1px solid #16a34a', cursor: 'pointer', fontSize: 12, fontWeight: 700, background: '#f0fdf4', color: '#15803d', display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                          <Icon name="excel" size={12} /> Excel المندوب
                        </button>
                      )}
                      {!provReportOpen && (
                        <button onClick={exportAllRepsTargetsExcel} disabled={!!targetExportBusy}
                          title="ملف إكسل واحد: شيت ملخص + شيت لكل مندوب له تارگت بهذا الشهر" style={{ marginRight: isGroupId(sciRepId) || targetData.length === 0 ? 'auto' : undefined, padding: '4px 12px', borderRadius: 20, border: '1px solid #16a34a', cursor: targetExportBusy ? 'wait' : 'pointer', fontSize: 12, fontWeight: 700, background: '#16a34a', color: '#fff', display: 'inline-flex', alignItems: 'center', gap: 4, opacity: targetExportBusy ? 0.7 : 1 }}>
                          <Icon name="excel" size={12} /> {targetExportBusy ? `جاري التجهيز ${targetExportBusy}` : 'Excel كل المندوبين (شيت لكل مندوب)'}
                        </button>
                      )}
                      <button onClick={() => setHideEmptyTargetRows(v => !v)} style={{ padding: '4px 12px', borderRadius: 20, border: 'none', cursor: 'pointer', fontSize: 12, fontWeight: 700, background: hideEmptyTargetRows ? '#1a56db' : '#f1f5f9', color: hideEmptyTargetRows ? '#fff' : '#374151', display: 'inline-flex', alignItems: 'center', gap: 4 }} title="إخفاء الايتمات التي ليس لها مبيع ولا تارگت">
                        {hideEmptyTargetRows ? <><Icon name="view" size={12} /> إظهار كل الايتمات</> : <><Icon name="blocked" size={12} /> إخفاء الفارغة</>}
                      </button>
                    </div>
                    <div style={{ overflowX: 'auto' }}>
                    <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 13 }}>
                      <thead>
                        <tr style={{ background: '#1e40af' }}>
                          <th style={{ padding: '10px 14px', textAlign: 'right', fontWeight: 700, fontSize: 13, color: '#fff', borderLeft: '1px solid rgba(255,255,255,.15)' }}>المادة</th>
                          <th style={{ padding: '10px 14px', textAlign: 'center', fontWeight: 700, fontSize: 13, color: '#fff', borderLeft: '1px solid rgba(255,255,255,.15)' }}>التارگت</th>
                          <th style={{ padding: '10px 14px', textAlign: 'center', fontWeight: 700, fontSize: 13, color: '#fff', background: 'rgba(255,255,255,.12)', borderLeft: '1px solid rgba(255,255,255,.15)' }}>صافي الكمية</th>
                          <th style={{ padding: '10px 14px', textAlign: 'center', fontWeight: 700, fontSize: 13, color: '#fff', background: 'rgba(255,255,255,.12)' }}>نسبة التحقق</th>
                        </tr>
                      </thead>
                      <tbody>
                        {targetData.length === 0 ? (
                          <tr><td colSpan={4} style={{ textAlign: 'center', color: '#9ca3af', padding: 28, fontSize: 13 }}>لا يوجد تارگت مسجل لهذا المندوب في الفترة المحددة</td></tr>
                        ) : targetData.filter(td => {
                          if (!hideEmptyTargetRows) return true;
                          const netQty   = targetActualNet.get(td.itemId) ?? 0;
                          return td.target > 0 || netQty !== 0;
                        }).map((td, i) => {
                          const netQty    = targetActualNet.get(td.itemId) ?? 0;
                          const pct       = td.target > 0 ? (netQty / td.target) * 100 : null;
                          const color     = pct === null ? '#6b7280' : pct >= 100 ? '#059669' : pct >= 80 ? '#d97706' : '#dc2626';
                          const rowBg = i % 2 === 0 ? '#fff' : '#f9fafb';
                          return (
                            <tr key={td.itemId} style={{ background: rowBg }} onMouseEnter={e => (e.currentTarget.style.background = '#eff6ff')} onMouseLeave={e => (e.currentTarget.style.background = rowBg)}>
                              <td style={{ padding: '8px 14px', textAlign: 'right', fontWeight: 600, color: '#1e293b', borderBottom: '1px solid #f1f5f9' }}>{td.itemName}</td>
                              <td style={{ padding: '8px 14px', textAlign: 'center', color: '#1d4ed8', fontWeight: 600, borderBottom: '1px solid #f1f5f9' }}>{fmt(td.target)}</td>
                              <td style={{ padding: '8px 14px', textAlign: 'center', borderBottom: '1px solid #f1f5f9' }}>
                                <span style={{ background: netQty >= 0 ? '#ecfdf5' : '#fef2f2', color: netQty >= 0 ? '#065f46' : '#991b1b', borderRadius: 5, padding: '2px 8px', fontWeight: 800, fontSize: 12 }}>{fmtSigned(netQty)}</span>
                              </td>
                              <td style={{ padding: '8px 14px', textAlign: 'center', borderBottom: '1px solid #f1f5f9' }}>
                                {pct !== null ? (
                                  <span style={{ background: color + '22', color, borderRadius: 5, padding: '2px 10px', fontWeight: 800, fontSize: 13 }}>{Math.round(pct)}%</span>
                                ) : '—'}
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                      {targetData.length > 0 && (() => {
                        // Only items that actually carry a target count toward the overall ratio —
                        // sales of non-targeted items (target = 0, shown as "—" per-row) must not
                        // inflate the total achievement %.
                        const targetedRows = targetData.filter(td => td.target > 0);
                        const totalTarget = targetedRows.reduce((s, td) => s + td.target, 0);
                        const totalNet    = targetedRows.reduce((s, td) => s + (targetActualNet.get(td.itemId) ?? 0), 0);
                        const totalPct    = totalTarget > 0 ? Math.round((totalNet / totalTarget) * 100) : null;
                        const pctColor    = totalPct === null ? '#6b7280' : totalPct >= 100 ? '#059669' : totalPct >= 80 ? '#d97706' : '#dc2626';
                        return (
                          <tfoot>
                            <tr style={{ background: '#f0fdf4', borderTop: '2px solid #bbf7d0', fontWeight: 800 }}>
                              <td style={{ padding: '10px 14px', color: '#065f46', textAlign: 'right' }}>الإجمالي</td>
                              <td style={{ padding: '10px 14px', color: '#1d4ed8', textAlign: 'center' }}>{fmt(totalTarget)}</td>
                              <td style={{ padding: '10px 14px', textAlign: 'center' }}><span style={{ background: totalNet >= 0 ? '#ecfdf5' : '#fef2f2', color: totalNet >= 0 ? '#065f46' : '#991b1b', borderRadius: 5, padding: '2px 8px', fontWeight: 800, fontSize: 13 }}>{fmtSigned(totalNet)}</span></td>
                              <td style={{ padding: '10px 14px', textAlign: 'center' }}>{totalPct !== null ? <span style={{ background: pctColor + '22', color: pctColor, borderRadius: 5, padding: '2px 10px', fontWeight: 800, fontSize: 15 }}>{totalPct}%</span> : '—'}</td>
                            </tr>
                          </tfoot>
                        );
                      })()}
                    </table>
                    </div>
                  </div>
                )
              )}
            </div>
          )}
        </>
        );
      })()}

      {/* ─── Export Selection Modal ─── */}
      {showExportModal && (
        <div className="modal-overlay" onClick={() => !exporting && setShowExportModal(false)}>
          <div className="modal modal--wide" style={{ maxWidth: 700 }} onClick={e => e.stopPropagation()}>
            <div className="modal-header">
              <h2 className="modal-title">{t.reports.exportTitle}</h2>
              <button className="modal-close" onClick={() => setShowExportModal(false)}><Icon name="close" size={16} /></button>
            </div>

            <div style={{ padding: '12px 24px 4px', fontSize: 12, color: '#6b7280', background: '#fffbeb', borderBottom: '1px solid #fde68a' }}>
              {t.reports.exportOldFileNote}
            </div>

            <div className="export-modal-grid" style={{ padding: '20px 24px', display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 20 }}>
              {/* Scientific Reps */}
              <div>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 10 }}>
                  <strong style={{ color: '#374151', fontSize: 14, display: 'inline-flex', alignItems: 'center', gap: 5 }}><Icon name="navFms" size={13} /> {marketersView ? 'المسوقون' : t.reports.exportSciLabel} ({sciReps.length})</strong>
                  <button style={{ fontSize: 12, color: '#10b981', background: 'none', border: 'none', cursor: 'pointer', fontWeight: 700 }}
                    onClick={() => {
                      const s = new Set(selSciIds);
                      sciReps.every(r => s.has(r.id)) ? sciReps.forEach(r => s.delete(r.id)) : sciReps.forEach(r => s.add(r.id));
                      setSelSciIds(s);
                    }}>
                    {sciReps.every(r => selSciIds.has(r.id)) && sciReps.length > 0 ? t.reports.exportDeselectAll : t.reports.exportSelectAll}
                  </button>
                </div>
                <div style={{ maxHeight: 300, overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: 5 }}>
                  {sciReps.length === 0
                    ? <span style={{ color: '#9ca3af', fontSize: 13 }}>{t.reports.exportNoReps}</span>
                    : sciReps.map(r => (
                      <div key={r.id} style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                        <label style={{ flex: 1, display: 'flex', alignItems: 'center', gap: 8, cursor: 'pointer', padding: '7px 10px', borderRadius: 8, background: selSciIds.has(r.id) ? '#f0fdf4' : '#f9fafb', border: `1px solid ${selSciIds.has(r.id) ? '#86efac' : '#e5e7eb'}` }}>
                          <input type="checkbox" checked={selSciIds.has(r.id)} onChange={e => {
                            const s = new Set(selSciIds);
                            e.target.checked ? s.add(r.id) : s.delete(r.id);
                            setSelSciIds(s);
                          }} />
                          <span style={{ fontSize: 13, fontWeight: 500 }}>{r.name}</span>
                        </label>
                        {toWaNumber(r.phone) && (
                          <button type="button" title={`إرسال تقرير ${r.name} على واتساب`} disabled={exporting}
                            onClick={() => sendRepWhatsApp('sci', r)}
                            style={{ flexShrink: 0, padding: '6px 9px', borderRadius: 8, border: 'none', cursor: 'pointer', background: 'linear-gradient(135deg,#25D366,#128C7E)', color: '#fff', fontWeight: 700, fontSize: 14, display: 'inline-flex', alignItems: 'center' }}>
                            <Icon name="call" size={14} />
                          </button>
                        )}
                      </div>
                    ))}
                </div>
              </div>

              {/* Commercial Reps */}
              <div>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 10 }}>
                  <strong style={{ color: '#374151', fontSize: 14, display: 'inline-flex', alignItems: 'center', gap: 5 }}><Icon name="navCommercial" size={13} /> {t.reports.exportCommLabel} ({commReps.length})</strong>
                  <button style={{ fontSize: 12, color: '#6366f1', background: 'none', border: 'none', cursor: 'pointer', fontWeight: 700 }}
                    onClick={() => {
                      const s = new Set(selCommIds);
                      commReps.every(r => s.has(r.id)) ? commReps.forEach(r => s.delete(r.id)) : commReps.forEach(r => s.add(r.id));
                      setSelCommIds(s);
                    }}>
                    {commReps.every(r => selCommIds.has(r.id)) && commReps.length > 0 ? t.reports.exportDeselectAll : t.reports.exportSelectAll}
                  </button>
                </div>
                <div style={{ maxHeight: 300, overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: 5 }}>
                  {commReps.length === 0
                    ? <span style={{ color: '#9ca3af', fontSize: 13 }}>{t.reports.exportNoReps}</span>
                    : commReps.map(r => (
                      <div key={r.id} style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                        <label style={{ flex: 1, display: 'flex', alignItems: 'center', gap: 8, cursor: 'pointer', padding: '7px 10px', borderRadius: 8, background: selCommIds.has(r.id) ? '#eef2ff' : '#f9fafb', border: `1px solid ${selCommIds.has(r.id) ? '#a5b4fc' : '#e5e7eb'}` }}>
                          <input type="checkbox" checked={selCommIds.has(r.id)} onChange={e => {
                            const s = new Set(selCommIds);
                            e.target.checked ? s.add(r.id) : s.delete(r.id);
                            setSelCommIds(s);
                          }} />
                          <span style={{ fontSize: 13, fontWeight: 500 }}>{r.name}</span>
                        </label>
                        {toWaNumber(r.phone) && (
                          <button type="button" title={`إرسال تقرير ${r.name} على واتساب`} disabled={exporting}
                            onClick={() => sendRepWhatsApp('comm', r)}
                            style={{ flexShrink: 0, padding: '6px 9px', borderRadius: 8, border: 'none', cursor: 'pointer', background: 'linear-gradient(135deg,#25D366,#128C7E)', color: '#fff', fontWeight: 700, fontSize: 14, display: 'inline-flex', alignItems: 'center' }}>
                            <Icon name="call" size={14} />
                          </button>
                        )}
                      </div>
                    ))}
                </div>
              </div>
            </div>

            <div style={{ padding: '14px 24px', background: '#f9fafb', borderTop: '1px solid #e5e7eb', display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
              <div style={{ fontSize: 13, color: '#6b7280', display: 'flex', alignItems: 'center', gap: 5 }}>
                {(selCommIds.size + selSciIds.size) > 0
                  ? <><Icon name="checkCircle" size={13} /> {selCommIds.size + selSciIds.size} {t.reports.exportSelectedCount}</>
                  : t.reports.exportSelectHint}
              </div>
              <div style={{ display: 'flex', gap: 8 }}>
                <button className="btn btn--secondary" style={{ padding: '8px 16px' }} onClick={() => setShowExportModal(false)}>{t.reports.exportCancel}</button>
                <button
                  onClick={async () => {
                    if (selCommIds.size + selSciIds.size === 0) return;
                    setPreviewLoading(true);
                    try {
                      const sheets = await buildPreviewData();
                      setPreviewSheets(sheets);
                      setShowPreviewModal(true);
                    } catch (e: any) { setError('فشل تحميل المعاينة: ' + e.message); }
                    finally { setPreviewLoading(false); }
                  }}
                  disabled={selCommIds.size + selSciIds.size === 0 || previewLoading}
                  style={{
                    padding: '8px 18px', borderRadius: 8, border: '1.5px solid #6366f1',
                    cursor: (selCommIds.size + selSciIds.size) === 0 ? 'not-allowed' : 'pointer',
                    background: '#f5f3ff', color: '#4f46e5', fontWeight: 700, fontSize: 14,
                    display: 'flex', alignItems: 'center', gap: 6,
                    opacity: (selCommIds.size + selSciIds.size) === 0 ? 0.5 : 1,
                  }}
                >
                  {previewLoading ? <Icon name="loading" size={13} className="icon-spin" /> : <Icon name="view" size={13} />} معاينة
                </button>
                <button
                  onClick={doExport}
                  disabled={selCommIds.size + selSciIds.size === 0}
                  style={{
                    padding: '8px 22px', borderRadius: 8, border: 'none',
                    cursor: (selCommIds.size + selSciIds.size) === 0 ? 'not-allowed' : 'pointer',
                    background: (selCommIds.size + selSciIds.size) === 0 ? '#d1d5db' : 'linear-gradient(135deg,#10b981,#059669)',
                    color: '#fff', fontWeight: 700, fontSize: 14,
                  }}
                >
                  {t.reports.exportStart}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* ── Excel Preview Modal ── */}
      {showPreviewModal && previewSheets.length > 0 && (
        <ExcelPreviewModal
          sheets={previewSheets}
          fileName={previewFileName}
          onClose={() => setShowPreviewModal(false)}
        />
      )}

      {/* ── كل المندوبين العلميين دفعة واحدة: صافي + مكتب/مذخر + أسماء المذاخر ── */}
      {showAllRepsWarehouseModal && (
        <div className="modal-overlay" onClick={() => setShowAllRepsWarehouseModal(false)}>
          <div className="modal modal--wide" style={{ maxWidth: warehouseViewMode === 'pivot' ? '95vw' : warehouseViewMode === 'items' ? (itemsLayout === 'matrix' ? '96vw' : 1100) : 780 + warehouseClassCols.length * 120 }} onClick={e => e.stopPropagation()}>
            <div className="modal-header">
              <h2 className="modal-title">{warehouseShowLeaders ? (marketersView ? 'قادة الفرق' : 'قادة الفرق العلميون') : allRepsLabel} — مكتب / مذخر</h2>
              <button className="modal-close" onClick={() => setShowAllRepsWarehouseModal(false)}><Icon name="close" size={16} /></button>
            </div>
            <div style={{ padding: '14px 22px 22px' }}>
              {allRepsAppliedLabels().length > 0 && (
                <div style={{ marginBottom: 10, display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap', fontSize: 11.5, color: '#475569' }}>
                  <span style={{ fontWeight: 700 }}>مطبَّق من التحليل:</span>
                  {allRepsAppliedLabels().map(l => (
                    <span key={l} style={{ background: '#f1f5f9', border: '1px solid #cbd5e1', borderRadius: 12, padding: '2px 10px', fontWeight: 700, color: '#334155' }}>{l}</span>
                  ))}
                </div>
              )}
              {/* فلتر الشركات — شركة واحدة فقط أو الكل (نفس شرائح «ملخص زيارات
                  كل المندوبين»). الأسماء مأخوذة من تجميع الشركات نفسه الذي
                  يرتّب الجدول، بلا فلترة، كي تبقى كل الشركات معروضة دائماً. */}
              {(() => {
                if (allRepsWarehouseLoading || !allRepsWarehouseData || allRepsWarehouseData.length === 0) return null;
                const companies = [...new Set(getOrderedWarehouseColumns(allRepsWarehouseData, warehouseShowLeaders).spans.map(s => s.company))];
                if (companies.length <= 1) return null;
                const chip = (active: boolean): React.CSSProperties => ({
                  padding: '5px 14px', borderRadius: 20, fontSize: 12, fontWeight: 600, cursor: 'pointer',
                  border: `1.5px solid ${active ? 'var(--c-accent)' : 'var(--c-border)'}`,
                  background: active ? 'var(--c-accent-light)' : 'var(--c-bg)',
                  color: active ? 'var(--c-accent)' : 'var(--c-text-secondary)',
                });
                return (
                  <div style={{ marginBottom: 12 }}>
                    <div style={{ fontSize: 11, fontWeight: 600, color: 'var(--c-text-muted)', marginBottom: 6, display: 'flex', alignItems: 'center', gap: 4 }}>
                      <Icon name="navOrgStructure" size={11} /> الشركة المعروضة
                    </div>
                    <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                      <button onClick={() => { setWarehouseCompanyFilter(''); setExpandedWarehouseRepId(null); }}
                        style={chip(warehouseCompanyFilter === '')}>الكل</button>
                      {companies.map(c => (
                        <button key={c}
                          onClick={() => { setWarehouseCompanyFilter(warehouseCompanyFilter === c ? '' : c); setExpandedWarehouseRepId(null); }}
                          style={chip(warehouseCompanyFilter === c)}>{c}</button>
                      ))}
                    </div>
                  </div>
                );
              })()}

              {/* شريط أدوات واحد: شكل العرض + مندوبون/قادة فرق (يمين) — صورة + إكسل (يسار) */}
              {(() => {
                const seg = (active: boolean, first: boolean): React.CSSProperties => ({
                  padding: '6px 14px', border: 'none', borderRight: first ? 'none' : '1px solid #cbd5e1',
                  background: active ? '#1e293b' : '#fff', color: active ? '#fff' : '#334155',
                  fontSize: 12, fontWeight: 700, cursor: 'pointer', display: 'inline-flex', alignItems: 'center', gap: 5, whiteSpace: 'nowrap',
                });
                const segBox: React.CSSProperties = { display: 'inline-flex', border: '1px solid #cbd5e1', borderRadius: 6, overflow: 'hidden' };
                const actBtn: React.CSSProperties = { padding: '6px 14px', borderRadius: 6, border: '1px solid #94a3b8', background: '#fff', color: '#111827', fontSize: 12, fontWeight: 700, cursor: 'pointer', display: 'inline-flex', alignItems: 'center', gap: 5, whiteSpace: 'nowrap' };
                const hasData = !!allRepsWarehouseData && allRepsWarehouseData.length > 0;
                return (
                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 10, marginBottom: 10, padding: '8px 10px', background: '#f8fafc', border: '1px solid #e2e8f0', borderRadius: 8 }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
                      <div style={segBox}>
                        <button onClick={() => setWarehouseViewMode('list')} style={seg(warehouseViewMode === 'list', true)}><Icon name="menu" size={12} /> قائمة</button>
                        <button onClick={() => setWarehouseViewMode('pivot')} style={seg(warehouseViewMode === 'pivot', false)}><Icon name="excel" size={12} /> مذخر × مندوب</button>
                        <button onClick={() => setWarehouseViewMode('items')} style={seg(warehouseViewMode === 'items', false)}>🎯 حسب الايتم</button>
                      </div>
                      {/* قادة الفرق مستبعَدون من الجدول العادي — «قادة الفرق» يعرض بياناتهم هم فقط بدلاً منهم */}
                      <div style={segBox}>
                        {([[false, marketersView ? 'المسوقون' : 'المندوبون'], [true, 'قادة الفرق (TL)']] as const).map(([v, l], i) => (
                          <button key={l} onClick={() => { if (warehouseShowLeaders !== v) { setWarehouseShowLeaders(v); setExpandedWarehouseRepId(null); setWarehouseCompanyFilter(''); setItemsViewReps([]); } }}
                            style={seg(warehouseShowLeaders === v, i === 0)}>{l}</button>
                        ))}
                      </div>
                    </div>
                    {hasData && (
                      <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                        {warehouseViewMode === 'items' && itemsLayout === 'matrix' && (
                          <button onClick={saveItemsMatrixImage} disabled={itemsImgBusy} style={actBtn}>📷 {itemsImgBusy ? '...' : 'حفظ كصورة'}</button>
                        )}
                        <button onClick={exportWarehouseSummaryToExcel} style={actBtn}><Icon name="export" size={12} /> تصدير Excel</button>
                      </div>
                    )}
                  </div>
                );
              })()}

              {allRepsWarehouseLoading ? (
                <div style={{ textAlign: 'center', padding: '50px 0', color: '#94a3b8', fontSize: 13 }}>
                  <Icon name="loading" size={20} className="icon-spin" /><div style={{ marginTop: 8 }}>جاري التحميل...</div>
                </div>
              ) : !allRepsWarehouseData || allRepsWarehouseData.length === 0 ? (
                <div style={{ textAlign: 'center', padding: '50px 0', color: '#94a3b8', fontSize: 13 }}>{marketersView ? 'لا توجد بيانات للمسوقين' : 'لا يوجد مندوبون علميون بيانات'}</div>
              ) : warehouseViewMode === 'items' ? (() => {
                const { cols } = getOrderedWarehouseColumns(allRepsWarehouseData, warehouseShowLeaders, warehouseCompanyFilter);
                const { groups, itemOptions } = buildItemsView(cols);
                const BORDER = '1px solid #cbd5e1';
                const th: React.CSSProperties = { padding: '9px 10px', background: '#f1f5f9', color: '#111827', textAlign: 'center', fontWeight: 700, border: BORDER, position: 'sticky', top: 0, zIndex: 1, whiteSpace: 'nowrap' };
                const td: React.CSSProperties = { padding: '7px 10px', textAlign: 'center', color: '#111827', border: BORDER, whiteSpace: 'nowrap' };
                const segBox: React.CSSProperties = { display: 'inline-flex', border: '1px solid #cbd5e1', borderRadius: 6, overflow: 'hidden' };
                const seg = (active: boolean, first: boolean): React.CSSProperties => ({
                  padding: '6px 12px', border: 'none', borderRight: first ? 'none' : '1px solid #cbd5e1',
                  background: active ? '#e2e8f0' : '#fff', color: '#111827', fontSize: 12, fontWeight: active ? 800 : 600, cursor: 'pointer', whiteSpace: 'nowrap',
                });
                const valTxt = (n: number) => (n < 0 ? fmtValSigned(n) : fmtVal(n));
                const all = groups.flatMap(g => g.reps.flatMap(r => r.rows));
                const tTarget = all.reduce((s, r) => s + r.target, 0);
                const tAch = all.reduce((s, r) => s + r.achieved, 0);
                const tVal = all.reduce((s, r) => s + r.value, 0);
                const hasTargets = tTarget > 0;
                const showTL = !warehouseShowLeaders;
                return (
                  <>
                    {/* الفلاتر (يمين) + طريقة العرض (يسار) */}
                    <div style={{ display: 'flex', gap: 12, flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', marginBottom: 8 }}>
                      <div style={{ display: 'flex', gap: 12, flexWrap: 'wrap', alignItems: 'center' }}>
                        <MultiPickDropdown label="الايتمات" allLabel="كل الايتمات" ltrOptions
                          options={itemOptions.map(o => ({ value: o.key, label: o.name }))}
                          value={itemsViewItems} onChange={setItemsViewItems} />
                        <MultiPickDropdown label={warehouseShowLeaders ? 'قادة الفرق' : (marketersView ? 'المسوقون' : 'المندوبون')} allLabel="الكل"
                          options={cols.map(c => ({ value: String(c.id), label: c.name }))}
                          value={itemsViewReps} onChange={setItemsViewReps} minWidth={180} />
                        {(itemsViewItems.length > 0 || itemsViewReps.length > 0) && (
                          <button onClick={() => { setItemsViewItems([]); setItemsViewReps([]); }}
                            style={{ padding: '5px 10px', borderRadius: 6, border: 'none', background: 'none', color: '#64748b', fontSize: 12, fontWeight: 700, cursor: 'pointer', textDecoration: 'underline' }}>مسح الفلاتر</button>
                        )}
                      </div>
                      <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
                        {itemsLayout === 'matrix' && (
                          <div style={segBox}>
                            {([['qty', 'الكمية'], ['value', 'المبالغ']] as const).map(([k, l], i) => (
                              <button key={k} onClick={() => setItemsCell(k)} style={seg(itemsCell === k, i === 0)}>{l}</button>
                            ))}
                          </div>
                        )}
                        {itemsLayout === 'matrix' && itemsCell === 'qty' && hasTargets && (
                          <button onClick={toggleItemsShowTarget} title={itemsShowTarget ? 'إخفاء التارگت بجانب رقم المبيع' : 'إظهار التارگت بجانب رقم المبيع'}
                            style={{ ...seg(itemsShowTarget, true), border: '1px solid #cbd5e1', borderRadius: 6 }}>
                            {itemsShowTarget ? '🎯 إخفاء التارگت' : '🎯 إظهار التارگت'}
                          </button>
                        )}
                        <div style={segBox}>
                          {([['matrix', 'مصفوفة'], ['detail', 'تفصيلي']] as const).map(([k, l], i) => (
                            <button key={k} onClick={() => setItemsLayout(k)} style={seg(itemsLayout === k, i === 0)}>{l}</button>
                          ))}
                        </div>
                      </div>
                    </div>
                    {!hasTargets && <div style={{ fontSize: 11.5, color: '#64748b', marginBottom: 8 }}>لا يوجد تارگت مُدخل لهذا الشهر — يظهر المبيع فقط.</div>}
                    {groups.length === 0 ? (
                      <div style={{ textAlign: 'center', padding: '50px 0', color: '#94a3b8', fontSize: 13 }}>لا توجد مبيعات أو تارگت لهذا الاختيار</div>
                    ) : itemsLayout === 'matrix' ? (() => {
                      // مصفوفة: صف لكل مندوب (تحت صف تيم ليدر بمجموع فريقه)، عمود لكل ايتم مرتَّب بالمبالغ.
                      type Cell = { target: number; achieved: number; value: number };
                      const cellsOf = (rows: ItemViewRow[]) => {
                        const m = new Map<string, Cell>();
                        for (const r of rows) {
                          const k = itemKey(r.itemName);
                          const c = m.get(k) ?? { target: 0, achieved: 0, value: 0 };
                          c.target += r.target; c.achieved += r.achieved; c.value += r.value;
                          m.set(k, c);
                        }
                        return m;
                      };
                      const colTotals = new Map<string, Cell & { name: string }>();
                      for (const r of all) {
                        const k = itemKey(r.itemName);
                        const c = colTotals.get(k) ?? { name: r.itemName, target: 0, achieved: 0, value: 0 };
                        c.target += r.target; c.achieved += r.achieved; c.value += r.value;
                        colTotals.set(k, c);
                      }
                      // ترتيب أبجدي للايتمات (لا بالمبيع).
                      const itemCols = [...colTotals.entries()].sort((a, b) => a[1].name.localeCompare(b[1].name, 'en', { sensitivity: 'base', numeric: true }));
                      // تصميم رسمي: أبيض/رمادي فقط بلا ألوان تحقيق؛ الخلية = المبيع / التارگت (التارگت خفيف).
                      const mTh: React.CSSProperties = { padding: '7px 5px', background: '#f1f5f9', color: '#111827', border: BORDER, fontWeight: 700, fontSize: 10.5, lineHeight: 1.25, position: 'sticky', top: 0, zIndex: 2 };
                      const mTd: React.CSSProperties = { padding: '5px 6px', textAlign: 'center', border: BORDER, fontSize: 12, color: '#111827', whiteSpace: 'nowrap' };
                      const isEmpty = (c?: Cell) => !c || (c.achieved === 0 && c.value === 0 && c.target === 0);
                      const cellText = (c: Cell) => (itemsCell === 'qty'
                        ? <>{fmt(c.achieved)}{itemsShowTarget && c.target > 0 && <span style={{ color: '#94a3b8', fontWeight: 400, fontSize: 10.5 }}> / {fmt(c.target)}</span>}</>
                        : <>{valTxt(c.value)}</>);
                      // بلا صفوف التيم ليدر (مجاميع الفرق): المندوبون وحدهم مرتَّبون بمبالغهم
                      const flatReps = groups.flatMap(g => g.reps).sort((a, b) => b.value - a.value);
                      return (
                        <div ref={itemsMatrixRef} style={{ maxHeight: '64vh', overflow: 'auto', border: '1px solid #94a3b8', background: '#fff' }}>
                          <table style={{ borderCollapse: 'collapse', width: '100%' }}>
                            <thead>
                              <tr>
                                <th style={{ ...mTh, width: 26 }}>#</th>
                                <th style={{ ...mTh, textAlign: 'right', minWidth: 110 }}>{repColumnLabel}</th>
                                {itemCols.map(([k, c]) => <th key={k} style={{ ...mTh, minWidth: 64, maxWidth: 96, whiteSpace: 'normal', direction: 'ltr' }}>{c.name}</th>)}
                                <th style={{ ...mTh, minWidth: 90 }}>إجمالي المبالغ</th>
                              </tr>
                            </thead>
                            <tbody>
                              {flatReps.map((r, ri) => {
                                const cells = cellsOf(r.rows);
                                return (
                                  <tr key={r.rep.id}>
                                    <td style={{ ...mTd, color: '#64748b' }}>{ri + 1}</td>
                                    <td style={{ ...mTd, textAlign: 'right', fontWeight: 600, whiteSpace: 'normal' }}>{r.rep.name}</td>
                                    {itemCols.map(([k]) => {
                                      const c = cells.get(k);
                                      return <td key={k} style={{ ...mTd, fontWeight: 600 }}>{isEmpty(c) ? '' : cellText(c!)}</td>;
                                    })}
                                    <td style={{ ...mTd, fontWeight: 700, background: '#f8fafc' }}>{valTxt(r.value)}</td>
                                  </tr>
                                );
                              })}
                              <tr>
                                <td style={{ ...mTd, background: '#e2e8f0' }} />
                                <td style={{ ...mTd, textAlign: 'right', fontWeight: 900, background: '#e2e8f0' }}>الإجمالي</td>
                                {itemCols.map(([k, c]) => (
                                  <td key={k} style={{ ...mTd, fontWeight: 900, background: '#e2e8f0' }}>{cellText(c)}</td>
                                ))}
                                <td style={{ ...mTd, fontWeight: 900, background: '#e2e8f0' }}>{valTxt(tVal)}</td>
                              </tr>
                            </tbody>
                          </table>
                        </div>
                      );
                    })() : (
                      <div style={{ maxHeight: '62vh', overflow: 'auto', border: '1px solid #94a3b8' }}>
                        <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 12.5 }}>
                          <thead>
                            <tr>
                              {[...(showTL ? ['اسم التيم ليدر'] : []), repColumnLabel, 'اسم المادة', 'التارگت', 'الغير محقق', 'المحقق', 'النسبة', 'المبالغ'].map(h => <th key={h} style={th}>{h}</th>)}
                            </tr>
                          </thead>
                          <tbody>
                            {groups.map((g, gi) => {
                              const gRows = g.reps.reduce((s, r) => s + r.rows.length, 0);
                              const bg = gi % 2 === 0 ? '#fff' : '#f7fbef';
                              return g.reps.map((r, ri) => r.rows.map((row, i) => {
                                const gap = row.achieved - row.target;
                                return (
                                  <tr key={`${g.leader}-${r.rep.id}-${row.itemName}`} style={{ background: bg }}>
                                    {showTL && ri === 0 && i === 0 && (
                                      <td rowSpan={gRows} style={{ ...td, fontWeight: 800, background: '#f1f5f9', whiteSpace: 'normal', minWidth: 130, verticalAlign: 'middle' }}>
                                        {g.leader}
                                        <div style={{ fontSize: 10.5, color: '#475569', marginTop: 4 }}>{valTxt(g.value)}</div>
                                      </td>
                                    )}
                                    {i === 0 && (
                                      <td rowSpan={r.rows.length} style={{ ...td, fontWeight: 700, textAlign: 'right', whiteSpace: 'normal', minWidth: 120, verticalAlign: 'middle' }}>
                                        {r.rep.name}
                                        {r.rows.length > 1 && <div style={{ fontSize: 10.5, color: '#475569', marginTop: 3 }}>{valTxt(r.value)}</div>}
                                      </td>
                                    )}
                                    <td style={{ ...td, textAlign: 'left', direction: 'ltr', fontWeight: 700 }}>{row.itemName}</td>
                                    <td style={td}>{row.target > 0 ? fmt(row.target) : ''}</td>
                                    <td style={{ ...td, fontWeight: 700, color: row.target > 0 ? (gap < 0 ? '#dc2626' : '#15803d') : undefined }}>{row.target > 0 ? (gap > 0 ? `+${fmt(gap)}` : fmt(gap)) : ''}</td>
                                    <td style={{ ...td, fontWeight: 700 }}>{fmt(row.achieved)}</td>
                                    <td style={{ ...td, color: '#475569' }}>{row.target > 0 ? `${Math.round((row.achieved / row.target) * 100)}%` : ''}</td>
                                    <td style={{ ...td, fontWeight: 700, background: row.value < 0 ? 'rgba(239, 68, 68, 0.12)' : undefined }}>{valTxt(row.value)}</td>
                                  </tr>
                                );
                              }));
                            })}
                            <tr style={{ background: '#e2e8f0', fontWeight: 800 }}>
                              <td colSpan={showTL ? 3 : 2} style={{ ...td, fontWeight: 800 }}>الإجمالي</td>
                              <td style={{ ...td, fontWeight: 800 }}>{tTarget > 0 ? fmt(tTarget) : ''}</td>
                              <td style={{ ...td, fontWeight: 800, color: tTarget > 0 ? (tAch - tTarget < 0 ? '#dc2626' : '#15803d') : undefined }}>{tTarget > 0 ? fmt(tAch - tTarget) : ''}</td>
                              <td style={{ ...td, fontWeight: 800 }}>{fmt(tAch)}</td>
                              <td style={{ ...td, fontWeight: 800 }}>{tTarget > 0 ? `${Math.round((tAch / tTarget) * 100)}%` : ''}</td>
                              <td style={{ ...td, fontWeight: 800 }}>{valTxt(tVal)}</td>
                            </tr>
                          </tbody>
                        </table>
                      </div>
                    )}
                  </>
                );
              })() : warehouseViewMode === 'list' ? (() => {
                const { cols } = getOrderedWarehouseColumns(allRepsWarehouseData, warehouseShowLeaders, warehouseCompanyFilter);
                const companyById = new Map(sciReps.map(r => [r.id, r.company || '']));
                if (cols.length === 0) {
                  return <div style={{ textAlign: 'center', padding: '50px 0', color: '#94a3b8', fontSize: 13 }}>{warehouseCompanyFilter ? `لا يوجد ${warehouseShowLeaders ? 'قادة فرق' : 'مندوبون'} ضمن شركة ${warehouseCompanyFilter}` : (warehouseShowLeaders ? 'لا يوجد قادة فرق' : 'لا يوجد مندوبون')}</div>;
                }
                // تصميم رسمي صافٍ (مطابق لجدول «مذخر × مندوب» المحوري وجدول «صافي
                // المبيع — محافظة × شركة»): أبيض/أسود/رمادي فقط، بلا تدرّجات ألوان
                // ولا شارات شركة ملوَّنة — حدود رفيعة كاملة كجدول دفتر. القيمة
                // السالبة وحدها تُميَّز بخلفية حمراء شفافة (نفس اصطلاح الجداول
                // الأخرى)، لا بلونَي تيل/برتقالي كما كان سابقاً.
                const BORDER = '1px solid #cbd5e1';
                const listTh: React.CSSProperties = { padding: '9px 10px', background: '#f1f5f9', color: '#111827', textAlign: 'center', fontWeight: 700, border: BORDER, position: 'sticky', top: 0, zIndex: 1 };
                const listTd: React.CSSProperties = { padding: '8px 10px', textAlign: 'center', color: '#111827', border: BORDER };
                return (
                <div style={{ maxHeight: '65vh', overflowY: 'auto', border: '1px solid #94a3b8' }}>
                  <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 13 }}>
                    <thead>
                      <tr>
                        {['#', repColumnLabel, 'صافي المبيع', ...warehouseClassCols.map(([, label]) => label), 'طلبيات المكتب', 'طلبيات المذخر', 'الإجمالي', ''].map((h, hi, all) => (
                          <th key={hi} style={{
                            ...listTh,
                            textAlign: hi === 1 ? 'right' : 'center',
                            width: hi === 0 ? 34 : hi === all.length - 1 ? 30 : undefined,
                          }}>{h}</th>
                        ))}
                      </tr>
                    </thead>
                    <tbody>
                      {cols.map((r, i) => {
                        const isExpanded = expandedWarehouseRepId === r.id;
                        const company = companyById.get(r.id);
                        const rowBg = i % 2 === 0 ? '#fff' : '#f8fafc';
                        return (
                          <Fragment key={r.id}>
                            <tr onClick={() => setExpandedWarehouseRepId(isExpanded ? null : r.id)} style={{ cursor: 'pointer' }}>
                              <td style={{ ...listTd, background: rowBg, color: '#64748b' }}>{i + 1}</td>
                              <td style={{ ...listTd, textAlign: 'right', fontWeight: 700, background: rowBg }}>
                                {r.name}
                                {company && <span style={{ marginRight: 6, fontSize: 10, fontWeight: 700, background: '#f1f5f9', color: '#334155', border: BORDER, borderRadius: 4, padding: '1px 8px' }}>{company}</span>}
                              </td>
                              <td style={{ ...listTd, fontWeight: 800, background: r.netValue < 0 ? 'rgba(239, 68, 68, 0.12)' : rowBg }}>{fmtValSigned(r.netValue)}</td>
                              {warehouseClassCols.map(([k]) => {
                                const v = repClassValue(r, k);
                                return <td key={k} style={{ ...listTd, fontWeight: 600, background: v < 0 ? 'rgba(239, 68, 68, 0.12)' : rowBg }}>{v !== 0 ? fmtValSigned(v) : ''}</td>;
                              })}
                              {/* عدد الطلبيات وتحته بين قوسين صافي مبيعها — في نفس الخانة */}
                              {([[r.officeOrderCount, r.officeValue], [r.warehouseOrderCount, repWarehouseValue(r)]] as const).map(([cnt, val], ci) => (
                                <td key={ci} style={{ ...listTd, fontWeight: 600, background: rowBg, lineHeight: 1.25 }}>
                                  {cnt > 0 && <div>{fmt(cnt)}</div>}
                                  {val !== 0 && (
                                    <div style={{ fontSize: 11, fontWeight: 600, color: val < 0 ? '#be123c' : '#64748b', whiteSpace: 'nowrap', direction: 'ltr' }}>
                                      ({fmtVal(val)})
                                    </div>
                                  )}
                                </td>
                              ))}
                              <td style={{ ...listTd, fontWeight: 800, background: '#f1f5f9' }}>{fmt(r.officeOrderCount + r.warehouseOrderCount)}</td>
                              <td style={{ ...listTd, color: '#94a3b8', fontSize: 11, background: rowBg }}>{isExpanded ? '▲' : '▼'}</td>
                            </tr>
                            {isExpanded && (
                              <tr>
                                <td colSpan={7 + warehouseClassCols.length} style={{ ...listTd, background: '#f8fafc', padding: '10px 16px', textAlign: 'right' }}>
                                  {r.warehouses.length === 0 ? (
                                    <span style={{ color: '#94a3b8', fontSize: 12 }}>لا توجد طلبيات عبر مذاخر لهذا المندوب</span>
                                  ) : (
                                    <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
                                      {r.warehouses.map((w, wi) => (
                                        <span key={wi} style={{ background: w.value < 0 ? 'rgba(239, 68, 68, 0.12)' : '#fff', border: BORDER, borderRadius: 4, padding: '4px 10px', fontSize: 12, display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                                          <strong style={{ color: '#111827' }}>{w.name}</strong>
                                          <span style={{ color: '#111827', fontWeight: 800 }}>{fmt(w.orderCount)}</span>
                                          <span style={{ color: '#111827', fontWeight: 700 }}>{fmtValSigned(w.value)}</span>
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
              })() : (() => {
                const { cols, spans } = getOrderedWarehouseColumns(allRepsWarehouseData, warehouseShowLeaders, warehouseCompanyFilter);
                if (cols.length === 0) {
                  return <div style={{ textAlign: 'center', padding: '50px 0', color: '#94a3b8', fontSize: 13 }}>{warehouseCompanyFilter ? `لا يوجد ${warehouseShowLeaders ? 'قادة فرق' : 'مندوبون'} ضمن شركة ${warehouseCompanyFilter}` : (warehouseShowLeaders ? 'لا يوجد قادة فرق' : 'لا يوجد مندوبون')}</div>;
                }
                const { rows, colTotals, grandTotal, grandValueTotal } = buildWarehousePivot(cols);
                if (rows.length === 0) {
                  return <div style={{ textAlign: 'center', padding: '50px 0', color: '#94a3b8', fontSize: 13 }}>لا توجد طلبيات لعرضها</div>;
                }
                const officeGrand    = cols.reduce((s, c) => s + c.officeOrderCount, 0);
                const warehouseGrand = cols.reduce((s, c) => s + c.warehouseOrderCount, 0);
                // تصميم رسمي صافٍ (مطابق لجدول «صافي المبيع — محافظة × شركة»):
                // أبيض/أسود/رمادي فقط، بلا تدرّجات ألوان لكل شركة ولا شارات — حدود
                // رفيعة كاملة كجدول دفتر. مجموعات الشركات تتمايز بظلّين رماديين فقط.
                const BORDER = '1px solid #cbd5e1';
                const pivotTh: React.CSSProperties = { padding: '8px 10px', background: '#f1f5f9', color: '#111827', textAlign: 'center', position: 'sticky', zIndex: 2, whiteSpace: 'nowrap', fontWeight: 700, border: BORDER };
                const pivotTd: React.CSSProperties = { padding: '7px 10px', textAlign: 'center', whiteSpace: 'nowrap', color: '#111827', border: BORDER };
                return (
                  <div style={{ maxHeight: '70vh', overflow: 'auto', border: '1px solid #94a3b8' }}>
                    <table style={{ borderCollapse: 'collapse', fontSize: 12.5, width: '100%' }}>
                      <thead>
                        {/* صف الشركة: يمتد فوق كل أعمدة مندوبيها — يوضّح فوراً كل شخص تابع لأي شركة */}
                        <tr>
                          <th rowSpan={2} style={{ ...pivotTh, textAlign: 'right', top: 0, right: 0, zIndex: 3 }}>اسم المذخر</th>
                          {spans.map((s, si) => (
                            <th key={s.company + s.start} colSpan={s.count} style={{ ...pivotTh, top: 0, height: 34, boxSizing: 'border-box', background: si % 2 === 0 ? '#f1f5f9' : '#e2e8f0', fontSize: 11.5 }}>{s.company}</th>
                          ))}
                          <th rowSpan={2} style={{ ...pivotTh, top: 0 }}>الإجمالي<br />(طلبيات)</th>
                          <th rowSpan={2} style={{ ...pivotTh, top: 0 }}>الإجمالي<br />(صافي القيمة)</th>
                        </tr>
                        <tr>
                          {cols.map(r => (
                            <th key={r.id} style={{ ...pivotTh, top: 34 }}>
                              <div>{r.name}</div>
                              <div style={{ fontSize: 10.5, fontWeight: 600, marginTop: 2, color: '#475569' }}>{fmtValSigned(r.netValue)}</div>
                            </th>
                          ))}
                        </tr>
                      </thead>
                      <tbody>
                        {rows.map((row, ri) => (
                          <tr key={row.name}>
                            <td style={{
                              ...pivotTd, textAlign: 'right', fontWeight: 700,
                              position: 'sticky', right: 0, zIndex: 1,
                              background: ri % 2 === 0 ? '#fff' : '#f8fafc',
                            }}>{row.name}</td>
                            {row.cells.map((c, ci) => (
                              <td key={ci} style={{ ...pivotTd, background: ri % 2 === 0 ? '#fff' : '#f8fafc', fontWeight: c > 0 ? 700 : 400 }}>{c > 0 ? fmt(c) : ''}</td>
                            ))}
                            <td style={{ ...pivotTd, fontWeight: 800, background: '#f8fafc' }}>{fmt(row.total)}</td>
                            <td style={{ ...pivotTd, fontWeight: 800, background: '#f8fafc' }}>{fmtValSigned(row.valueTotal)}</td>
                          </tr>
                        ))}
                        {/* 3 صفوف إجمالي بدل صف واحد: مكتب + مذاخر = الإجمالي الكلي، لكل مندوب */}
                        <tr>
                          <td style={{ ...pivotTd, textAlign: 'right', fontWeight: 700, position: 'sticky', right: 0, background: '#f1f5f9' }}>إجمالي المكتب</td>
                          {cols.map((c, ci) => (
                            <td key={ci} style={{ ...pivotTd, fontWeight: 700, background: '#f1f5f9' }}>{c.officeOrderCount > 0 ? fmt(c.officeOrderCount) : ''}</td>
                          ))}
                          <td style={{ ...pivotTd, fontWeight: 800, background: '#e2e8f0' }}>{fmt(officeGrand)}</td>
                          <td style={{ ...pivotTd, background: '#f1f5f9' }}></td>
                        </tr>
                        <tr>
                          <td style={{ ...pivotTd, textAlign: 'right', fontWeight: 700, position: 'sticky', right: 0, background: '#f1f5f9' }}>إجمالي المذاخر</td>
                          {cols.map((c, ci) => (
                            <td key={ci} style={{ ...pivotTd, fontWeight: 700, background: '#f1f5f9' }}>{c.warehouseOrderCount > 0 ? fmt(c.warehouseOrderCount) : ''}</td>
                          ))}
                          <td style={{ ...pivotTd, fontWeight: 800, background: '#e2e8f0' }}>{fmt(warehouseGrand)}</td>
                          <td style={{ ...pivotTd, background: '#f1f5f9' }}></td>
                        </tr>
                        <tr>
                          <td style={{ ...pivotTd, textAlign: 'right', fontWeight: 800, position: 'sticky', right: 0, background: '#e2e8f0' }}>الإجمالي الكلي</td>
                          {colTotals.map((c, ci) => (
                            <td key={ci} style={{ ...pivotTd, fontWeight: 800, background: '#e2e8f0' }}>{fmt(c)}</td>
                          ))}
                          <td style={{ ...pivotTd, fontWeight: 900, background: '#cbd5e1' }}>{fmt(grandTotal)}</td>
                          <td style={{ ...pivotTd, fontWeight: 900, background: '#cbd5e1' }}>{fmtValSigned(grandValueTotal)}</td>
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

      {/* ── Bottom warning bar when no file is active ── */}
      {activeFileIds.length === 0 && (
        <div style={{
          position: 'sticky', bottom: 0, left: 0, right: 0,
          background: 'linear-gradient(135deg, #1e1b4b 0%, #3730a3 50%, #6d28d9 100%)',
          padding: '14px 24px',
          display: 'flex', alignItems: 'center', gap: 14,
          fontSize: 13, color: '#e0e7ff', fontWeight: 500,
          zIndex: 100,
          boxShadow: '0 -6px 32px rgba(99,102,241,0.45)',
        }}>
          <div style={{
            width: 38, height: 38, borderRadius: '50%',
            background: 'rgba(255,255,255,0.15)',
            backdropFilter: 'blur(6px)',
            border: '1px solid rgba(255,255,255,0.25)',
            display: 'flex', alignItems: 'center', justifyContent: 'center',
            color: '#fff', flexShrink: 0,
          }}><Icon name="navReports" size={18} /></div>
          <div style={{ flex: 1 }}>
            <div style={{ color: '#fff', fontWeight: 700, fontSize: 14, marginBottom: 2 }}>
              {t.reports.noActiveFileTitle}
            </div>
            <div style={{ opacity: 0.75, fontSize: 12 }}>
              {t.reports.noActiveFileDesc}
            </div>
          </div>
          <div
            onClick={() => onNavigate?.('upload')}
            className="upload-badge-pulse"
            style={{
              padding: '7px 18px',
              backdropFilter: 'blur(8px)',
              borderRadius: 24,
              fontSize: 12, fontWeight: 700, color: '#fff',
              border: '1px solid rgba(255,255,255,0.3)',
              whiteSpace: 'nowrap', letterSpacing: '0.3px',
              cursor: 'pointer',
            }}
          >{t.common.uploadPageBtn}</div>
        </div>
      )}
    </div>
  );
}
