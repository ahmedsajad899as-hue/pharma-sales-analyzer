// ════════════════════════════════════════════════════════════════════════════
// warehouseGapTemplate.js — نموذج إكسل شخصي لكل مدير شركة/قائد فريق لتوثيق
// مبيعات صيدليات تمّت عبر المذاخر لكن غابت عن ملف ميركاتو. يُبنى بناءً على
// شركات/ايتمات/مندوبي ذلك المستخدم تحديداً (لا نموذج عام واحد للجميع)، ويُقرأ
// عند إعادة رفعه بنفس ترتيب الأعمدة الثابت الذي يُنشئه buildWarehouseGapWorkbook.
// الصفوف الناتجة بنفس شكل صفوف insertManualSales (sales.service.js) لإعادة
// استخدام نفس منطق الحل/الإنشاء والربط بالمندوبين والمناطق والايتمات بلا تكرار.
//
// البناء يستعمل exceljs (لا xlsx) لأن مكتبة xlsx (SheetJS CE) المستعملة في
// باقي المشروع لا تكتب Data Validation ولا صيغاً حيّة (Formulas) — وهذا النموذج
// يحتاج كليهما. القراءة عند الرفع تبقى بمكتبة xlsx كسابقاً.
// ════════════════════════════════════════════════════════════════════════════

import ExcelJS from 'exceljs';
import * as XLSX from 'xlsx';
import { taskRepIds } from './marketerDofiedIds.js';

export const DATA_SHEET = 'البيانات';
const INSTR_SHEET = 'تعليمات';
const REF_SHEET   = 'القوائم المرجعية';
const MAX_ROWS    = 300; // عدد صفوف البيانات المدعومة بالقوائم المنسدلة والصيغة التلقائية

// صفوف اليوم (1-31) كقائمة منسدلة مُضمَّنة — لا حاجة لنطاق مرجعي لهذه فقط.
const DAY_LIST_FORMULA = `"${Array.from({ length: 31 }, (_, i) => i + 1).join(',')}"`;

function normalizeHeader(s) {
  return String(s ?? '').trim().replace(/\s+/g, ' ');
}
// يُزيل أي ملاحظة بين قوسين من آخر الترويسة ("اليوم (شهر 10/2026)" → "اليوم")
// كي تبقى مطابقة الأعمدة عند القراءة غير مرتبطة بنص الملاحظة الديناميكي.
function headerKey(s) {
  return normalizeHeader(s).replace(/\s*\([^)]*\)\s*$/, '').trim();
}

/**
 * يبني ملف إكسل (Buffer) مخصّصاً لمستخدم واحد:
 *   - المندوب/الشركة/الايتم: قوائم منسدلة صارمة (اختيار فقط، الكتابة اليدوية تُرفض).
 *   - اليوم: قائمة منسدلة سريعة 1-31 (الشهر مكتوب في الترويسة)، مع السماح بكتابة
 *     تاريخ كامل بدلاً منها لمبيعة من شهر آخر.
 *   - المذخر: قائمة منسدلة من مذاخر دفتر "رصيد المذاخر" الخاص بالمستخدم، مع
 *     السماح بكتابة اسم مختلف غير موجود فيها (قائمة اقتراح لا تقييد).
 *   - القيمة الإجمالية: صيغة حيّة = الكمية × سعر الوحدة، تتحدّث تلقائياً.
 *   - المحافظة (اختياري، provinces غير فارغة — نموذج «مندوبين المحافظات»): عمود
 *     أخير بقائمة المحافظات. أخيراً لا وسطاً كي لا تتزحزح أعمدة الصيغ (E/F/G/H) والبذور.
 * @param {{ reps: string[], items: string[], companies: string[], warehouses?: string[], itemCompanies?: {item: string, company: string}[], provinces?: string[] }} scope
 * @returns {Promise<Buffer>}
 */
export async function buildWarehouseGapWorkbook({ reps = [], items = [], companies = [], warehouses = [], itemCompanies = [], provinces = [] }) {
  const now = new Date();
  const mm = String(now.getMonth() + 1).padStart(2, '0');
  const yyyy = now.getFullYear();
  const monthLabel = now.toLocaleDateString('ar-IQ', { month: 'long', year: 'numeric' });

  // الايتم قبل الشركة: الشركة تُملأ تلقائياً من الايتم المختار (عمود الشركة صيغة).
  const HEADERS = [
    `اليوم (شهر ${mm}/${yyyy})`, 'اسم الصيدلية', 'المنطقة', 'المندوب', 'الايتم', 'الشركة',
    'الكمية', 'سعر الوحدة (اختياري)', 'القيمة الإجمالية (تُحسب تلقائياً)', 'اسم المذخر', 'رقم الفاتورة', 'ملاحظات',
    ...(provinces.length ? ['المحافظة'] : []),
  ];
  const COL_ITEM = 5, COL_COMPANY = 6, COL_PROVINCE = 13;

  const wb = new ExcelJS.Workbook();

  // ── 1) تبويب البيانات ──
  const dataSheet = wb.addWorksheet(DATA_SHEET, { views: [{ rightToLeft: true, state: 'frozen', ySplit: 1 }] });
  dataSheet.addRow(HEADERS);
  dataSheet.getRow(1).font = { bold: true };
  dataSheet.columns = [
    { width: 16 }, { width: 24 }, { width: 16 }, { width: 20 }, { width: 24 }, { width: 20 },
    { width: 10 }, { width: 16 }, { width: 20 }, { width: 18 }, { width: 14 }, { width: 24 },
    ...(provinces.length ? [{ width: 16 }] : []),
  ];

  // ── 2) تبويب القوائم المرجعية — مصدر القوائم المنسدلة ──
  // الأعمدة E/F = جدول ربط (ايتم ← شركته) تستعمله صيغة عمود الشركة بـ INDEX/MATCH.
  const refSheet = wb.addWorksheet(REF_SHEET, { views: [{ rightToLeft: true }] });
  refSheet.addRow(['المندوب', 'الشركة', 'الايتم', 'المذخر', 'ربط: الايتم', 'ربط: الشركة', 'المحافظة']);
  refSheet.getRow(1).font = { bold: true };
  const maxLen = Math.max(reps.length, items.length, companies.length, warehouses.length, itemCompanies.length, provinces.length, 1);
  for (let i = 0; i < maxLen; i++) {
    refSheet.addRow([
      reps[i] ?? '', companies[i] ?? '', items[i] ?? '', warehouses[i] ?? '',
      itemCompanies[i]?.item ?? '', itemCompanies[i]?.company ?? '', provinces[i] ?? '',
    ]);
  }
  refSheet.columns = [{ width: 22 }, { width: 22 }, { width: 26 }, { width: 22 }, { width: 26 }, { width: 22 }, { width: 18 }];

  // ── قوائم منسدلة صارمة (اختيار فقط) على المندوب/الشركة/الايتم. بلا رسالة
  // توجيهية (Input Message): جُرِّبت وأُزيلت — المستخدم وجدها معيقة (تغطي
  // الخلية المجاورة وتتطلّب إغلاقها يدوياً)، وفتح القائمة أهم. ──
  // الشركة: تبقى قائمة صارمة كاحتياط عند تعذّر ربط الايتم (تُكتب يدوياً من القائمة فقط).
  const strictCols = [
    { col: 4, refCol: 'A', len: reps.length, label: 'المندوب' },
    { col: COL_COMPANY, refCol: 'B', len: companies.length, label: 'الشركة' },
    { col: COL_ITEM, refCol: 'C', len: items.length, label: 'الايتم' },
    // المحافظة صارمة: اسم خارج القائمة لن يُطابَق بمحافظة فيضيع صفّه من المقارنة.
    { col: COL_PROVINCE, refCol: 'G', len: provinces.length, label: 'المحافظة' },
  ];
  for (const { col, refCol, len, label } of strictCols) {
    if (len === 0) continue; // لا قائمة متاحة لهذا المستخدم — يبقى العمود نصاً حراً كاحتياط
    const formula = `'${REF_SHEET}'!$${refCol}$2:$${refCol}$${len + 1}`;
    for (let r = 2; r <= MAX_ROWS + 1; r++) {
      dataSheet.getCell(r, col).dataValidation = {
        type: 'list',
        allowBlank: true,
        formulae: [formula],
        showErrorMessage: true,
        errorStyle: 'error',
        errorTitle: 'قيمة غير متاحة',
        error: `اختر ${label} من القائمة المنسدلة فقط — لا تتم الكتابة يدوياً.`,
      };
    }
  }

  // ── قوائم منسدلة مرنة (اقتراح لا تقييد — اختيار أو كتابة شيء مختلف) ──
  // اليوم (عمود 1): قائمة 1-31 مُضمَّنة، بلا نطاق مرجعي.
  for (let r = 2; r <= MAX_ROWS + 1; r++) {
    dataSheet.getCell(r, 1).dataValidation = { type: 'list', allowBlank: true, formulae: [DAY_LIST_FORMULA] };
  }
  // المذخر (عمود 10): قائمة من دفتر رصيد المذاخر إن وُجدت.
  if (warehouses.length > 0) {
    const formula = `'${REF_SHEET}'!$D$2:$D$${warehouses.length + 1}`;
    for (let r = 2; r <= MAX_ROWS + 1; r++) {
      dataSheet.getCell(r, 10).dataValidation = { type: 'list', allowBlank: true, formulae: [formula] };
    }
  }

  // ── صيغة الشركة تلقائياً من الايتم المختار (عمود E ← جدول الربط في القوائم
  // المرجعية E/F). فارغة إن لم يُعثر على الايتم في الجدول — يبقى للمستخدم
  // الاختيار يدوياً من قائمة الشركات (الاحتياط). الخلية غير مقفلة فيمكن تعديلها.
  if (itemCompanies.length > 0) {
    const lastLinkRow = itemCompanies.length + 1;
    const itemRange = `'${REF_SHEET}'!$E$2:$E$${lastLinkRow}`;
    const compRange = `'${REF_SHEET}'!$F$2:$F$${lastLinkRow}`;
    for (let r = 2; r <= MAX_ROWS + 1; r++) {
      dataSheet.getCell(r, COL_COMPANY).value = {
        formula: `IFERROR(INDEX(${compRange},MATCH(E${r},${itemRange},0)),"")`,
      };
    }
  }

  // ── صيغة حيّة: القيمة الإجمالية (عمود 9) = الكمية (G) × سعر الوحدة (H) ──
  // تظهر فارغة ما لم يُدخَل الحقلان معاً، وتتحدّث تلقائياً مع أي تعديل رقمي —
  // بلا حاجة لأي حساب يدوي من المستخدم.
  for (let r = 2; r <= MAX_ROWS + 1; r++) {
    dataSheet.getCell(r, 9).value = { formula: `IF(AND(G${r}<>"",H${r}<>""),G${r}*H${r},"")` };
  }

  // ── تحقق على الكمية (عمود 7): رقم صحيح أكبر من صفر — يمنع خطأ شائع (نص/صفر/سالب)
  // قبل الرفع بدل اكتشافه بعد الرفع بتجاهل الصف صامتاً. ──
  for (let r = 2; r <= MAX_ROWS + 1; r++) {
    dataSheet.getCell(r, 7).dataValidation = {
      type: 'whole', operator: 'greaterThan', formulae: [0], allowBlank: true,
      showErrorMessage: true, errorStyle: 'error', errorTitle: 'كمية غير صالحة',
      error: 'أدخل رقماً صحيحاً أكبر من صفر.',
    };
  }

  // ── تنسيق أرقام (فواصل آلاف) للوضوح — لا يغيّر القيمة المخزَّنة، عرض فقط. ──
  for (let r = 2; r <= MAX_ROWS + 1; r++) {
    dataSheet.getCell(r, 7).numFmt = '#,##0';
    dataSheet.getCell(r, 8).numFmt = '#,##0.00';
    dataSheet.getCell(r, 9).numFmt = '#,##0.00';
  }

  // ── قيم مخفية بنفس أعمدة القوائم الصارمة/المرنة (أسفل نطاق البيانات الفعلي،
  // صفوف مخفية) — بلا أي دور في التحقق أو القراءة (القارئ يتوقف عند MAX_ROWS)،
  // غرضها الوحيد تفعيل ميزة إكسل الأصلية "الإكمال التلقائي لقيم الخلايا"
  // (تقترح إكسل تلقائياً أثناء الكتابة أي قيمة أخرى موجودة بنفس العمود): بإضافة
  // كل الأسماء الصالحة في نفس العمود (ولو مخفية)، يبدأ إكسل باقتراحها فور
  // كتابة أول حرف مطابق — أقرب سلوك ممكن لاقتراح فوري بلا حاجة لحساب بالتطبيق.
  const seedStart = MAX_ROWS + 5;
  const seedLists = { 4: reps, 5: items, 6: companies, 10: warehouses, ...(provinces.length ? { [COL_PROVINCE]: provinces } : {}) };
  let seedMaxLen = 0;
  for (const list of Object.values(seedLists)) seedMaxLen = Math.max(seedMaxLen, list.length);
  for (let i = 0; i < seedMaxLen; i++) {
    const r = seedStart + i;
    for (const [colStr, list] of Object.entries(seedLists)) {
      const v = list[i];
      if (v) dataSheet.getCell(r, Number(colStr)).value = v;
    }
    dataSheet.getRow(r).hidden = true;
  }

  // ── 3) تبويب التعليمات ──
  const instrSheet = wb.addWorksheet(INSTR_SHEET, { views: [{ rightToLeft: true }] });
  const instrRows = [
    ['تعليمات تعبئة نموذج مبيعات المذاخر الناقصة من ميركاتو'],
    [''],
    ['1', 'هذا الملف خاص بك: يحتوي فقط على شركاتك وايتماتك المعيّنة وأسماء مندوبي فريقك.'],
    ['2', 'استخدمه لتسجيل مبيعات صيدليات تمّت فعلاً عبر أحد المذاخر، لكنها لم تظهر ضمن ملف ميركاتو.'],
    ['3', 'في تبويب "' + DATA_SHEET + '" — صف واحد = عملية بيع واحدة. لا تُغيّر أسماء الأعمدة أو ترتيبها.'],
    ['4', 'أعمدة المندوب والايتم قوائم منسدلة إلزامية — اضغط على الخلية واختر منها، لا تكتب فيها يدوياً.'],
    ['4-أ', 'عمود "الشركة" يُملأ تلقائياً عند اختيار الايتم (لا تحتاج لإدخاله). إن ظهر فارغاً لايتم معيّن، اختر الشركة يدوياً من قائمتها.'],
    ['5', `عمود "اليوم": اختر رقم اليوم فقط من القائمة (1-31) — الشهر ${monthLabel} مكتوب تلقائياً في عنوان العمود. لمبيعة من شهر آخر، اكتب تاريخاً كاملاً بصيغة YYYY-MM-DD في نفس الخانة بدل اختيار يوم.`],
    ['6', 'عمود "اسم المذخر": قائمة اقتراحية من مذاخرك المسجَّلة في رصيد المذاخر — يمكن اختيار أحدها أو كتابة اسم مختلف إن كان المذخر غير مُدرَج.'],
    ['7', 'اترك "سعر الوحدة" فارغاً إن لم تعرفه — يُستكمل تلقائياً من سعر المذخر المسجَّل لهذا الايتم عند الحفظ. إن أدخلته، يظهر "القيمة الإجمالية" تلقائياً (الكمية × السعر) بلا حاجة لحسابه يدوياً.'],
    ['8', 'إن لم يكن للايتم سعر مذخر مسجَّل عند التطبيق ولم تُدخل سعراً، سيُطلب منك إدخال السعر يدوياً قبل الحفظ (تنبيه يظهر بعد الرفع).'],
    ['9', 'عند الكتابة في خانة مندوب/شركة/ايتم/مذخر، يقترح إكسل تلقائياً القيم المطابقة لما تكتبه (تكتب حرفاً أو حرفين فتظهر القيم المطابقة) — هذه ميزة إكسل نفسه، تعمل بلا أي حساب أو إنترنت. لعرض القائمة كاملة فوراً بلا كتابة، اضغط ▼ يمين الخلية أو Alt+↓.'],
    ['10', 'الورقة محمية جزئياً لمنع تغيير الترويسات أو القوائم بالخطأ — خانات التعبئة فقط (صفوف البيانات) قابلة للتحرير، وهذا لا يمنعك من إدخال أي بيع.'],
    ['11', 'الحقول الإلزامية: اليوم، اسم الصيدلية، المندوب، الايتم، الكمية. (الشركة تُحسب تلقائياً من الايتم.)'],
    ['12', 'بعد التعبئة احفظ الملف وارفعه من نفس الشاشة التي حمّلت منها هذا النموذج (أو أرسله لمن يملك حساباً في التطبيق ليرفعه) — ستُحتسب هذه المبيعات تلقائياً ضمن ميركاتو في كل التقارير.'],
    ...(provinces.length ? [['13', 'عمود "المحافظة" (آخر عمود): اختر محافظة البيع من القائمة — عليه تُقارَن مبيعات اللكوديشن بمبيع المحافظة الكلي في «مندوبين المحافظات». إن تُرك فارغاً تُستنتج المحافظة من المنطقة.']] : []),
  ];
  instrSheet.addRows(instrRows);
  instrSheet.columns = [{ width: 4 }, { width: 100 }];

  // ── حماية الأوراق: يبقى نطاق التعبئة الفعلي (صفوف 2..301، كل الأعمدة) قابلاً
  // للتحرير، وكل شيء آخر (الترويسة، القوائم المرجعية، التعليمات، الصفوف
  // المخفية) مقفل — يمنع مستلماً بلا حساب في التطبيق من تغيير ترويسة بالخطأ
  // فيفشل القارئ لاحقاً، أو حذف/تعديل قوائم التحقق والإكمال التلقائي. بلا
  // كلمة سر (حماية من الخطأ لا سرّية) فـ"إزالة الحماية" تعمل فوراً من القائمة.
  for (let r = 2; r <= MAX_ROWS + 1; r++) {
    for (let c = 1; c <= HEADERS.length; c++) {
      dataSheet.getCell(r, c).protection = { locked: false };
    }
  }
  await dataSheet.protect('', { selectLockedCells: true, selectUnlockedCells: true });
  await refSheet.protect('', { selectLockedCells: true, selectUnlockedCells: false });
  await instrSheet.protect('', { selectLockedCells: true, selectUnlockedCells: false });

  const arrayBuffer = await wb.xlsx.writeBuffer();
  return Buffer.from(arrayBuffer);
}

/** يحوّل قيمة خانة "اليوم" إلى تاريخ: رقم يوم (1-31) يُركَّب مع شهر/سنة الترويسة،
 * أو أي قيمة أخرى (تاريخ كامل مكتوب، أو رقم تسلسلي من إكسل) تمر كما هي لتُفسَّر
 * لاحقاً عبر parseExcelDate (sales.service.js) الذي يفهم كلا الشكلين أصلاً. */
function resolveDayCell(raw, year, month) {
  if (raw === null || raw === undefined || raw === '') return undefined;
  const asDay = Number(raw);
  if (Number.isInteger(asDay) && asDay >= 1 && asDay <= 31 && String(raw).trim().length <= 2) {
    return new Date(Date.UTC(year, month - 1, asDay));
  }
  return raw;
}

/**
 * يقرأ ملفاً مُعبَّأً بنفس شكل buildWarehouseGapWorkbook ويُرجع صفوفاً بشكل
 * صفوف insertManualSales: { repName, item, company?, quantity, totalValue?,
 * unitPrice?, pharmacy?, warehouse?, area?, date?, invoiceNumber?, notes?, province? }
 * @param {Buffer} buffer
 * @returns {{ rows: object[], warnings: string[] }}
 */
export function parseWarehouseGapWorkbook(buffer) {
  const wb = XLSX.read(buffer, { type: 'buffer', cellDates: false });
  const warnings = [];

  const sheetName = wb.SheetNames.find(n => normalizeHeader(n) === DATA_SHEET) || wb.SheetNames[0];
  const sheet = wb.Sheets[sheetName];
  if (!sheet) return { rows: [], warnings: ['لم يُعثر على أي تبويب في الملف.'] };

  const raw = XLSX.utils.sheet_to_json(sheet, { header: 1, defval: '' });
  if (raw.length < 1) return { rows: [], warnings: ['الملف فارغ.'] };

  const orders = parseTaskOrdersExport(raw);
  if (orders) return { ...orders, repIds: taskRepIds(raw) };
  const tasks = parseTaskExport(raw);
  if (tasks) return { ...tasks, repIds: taskRepIds(raw) };

  const headerRowRaw = raw[0];
  const headerRow = headerRowRaw.map(headerKey);
  const colIdx = name => headerRow.findIndex(h => h === name);

  // الشهر/السنة المضمَّنان في ترويسة عمود اليوم، مثل "اليوم (شهر 10/2026)".
  const dayHeaderIdx = colIdx('اليوم');
  let ymYear = new Date().getFullYear(), ymMonth = new Date().getMonth() + 1;
  if (dayHeaderIdx !== -1) {
    const m = normalizeHeader(headerRowRaw[dayHeaderIdx]).match(/شهر\s*(\d{1,2})\s*\/\s*(\d{4})/);
    if (m) { ymMonth = parseInt(m[1], 10); ymYear = parseInt(m[2], 10); }
  }

  const idx = {
    date:          dayHeaderIdx,
    pharmacy:      colIdx('اسم الصيدلية'),
    area:          colIdx('المنطقة'),
    repName:       colIdx('المندوب'),
    company:       colIdx('الشركة'),
    item:          colIdx('الايتم'),
    quantity:      colIdx('الكمية'),
    unitPrice:     colIdx('سعر الوحدة'),
    totalValue:    colIdx('القيمة الإجمالية'),
    warehouse:     colIdx('اسم المذخر'),
    invoiceNumber: colIdx('رقم الفاتورة'),
    notes:         colIdx('ملاحظات'),
    province:      colIdx('المحافظة'),
  };

  if (idx.item === -1 || idx.quantity === -1 || idx.repName === -1) {
    return {
      rows: [],
      warnings: ['تعذّر التعرف على أعمدة الملف — تأكد من استخدام النموذج المُحمَّل من التطبيق بلا تعديل أسماء الأعمدة.'],
    };
  }

  // الحد الأعلى MAX_ROWS+1 يتجاهل عمداً الصفوف المخفية بعده (بذرة الإكمال
  // التلقائي لإكسل في buildWarehouseGapWorkbook) كي لا تُقرأ كصفوف مبيعات حقيقية.
  const lastRow = Math.min(raw.length, MAX_ROWS + 1);
  const rows = [];
  for (let i = 1; i < lastRow; i++) {
    const r = raw[i];
    if (!r || r.every(c => String(c ?? '').trim() === '')) continue; // صف فارغ

    const item     = String(r[idx.item] ?? '').trim();
    const repName  = String(r[idx.repName] ?? '').trim();
    const quantity = Number(String(r[idx.quantity] ?? '').replace(/,/g, '')) || 0;
    if (!item || !repName || quantity <= 0) {
      warnings.push(`صف ${i + 1}: تم تجاهله — يحتاج مندوباً ومادة وكمية أكبر من صفر.`);
      continue;
    }

    rows.push({
      repName,
      item,
      company:       idx.company       !== -1 ? (String(r[idx.company]       ?? '').trim() || undefined) : undefined,
      quantity,
      unitPrice:     idx.unitPrice     !== -1 ? (Number(String(r[idx.unitPrice]  ?? '').replace(/,/g, '')) || undefined) : undefined,
      totalValue:    idx.totalValue    !== -1 ? (Number(String(r[idx.totalValue] ?? '').replace(/,/g, '')) || undefined) : undefined,
      pharmacy:      idx.pharmacy      !== -1 ? (String(r[idx.pharmacy]      ?? '').trim() || undefined) : undefined,
      warehouse:     idx.warehouse     !== -1 ? (String(r[idx.warehouse]     ?? '').trim() || undefined) : undefined,
      area:          idx.area          !== -1 ? (String(r[idx.area]         ?? '').trim() || undefined) : undefined,
      date:          idx.date          !== -1 ? resolveDayCell(r[idx.date], ymYear, ymMonth) : undefined,
      invoiceNumber: idx.invoiceNumber !== -1 ? (String(r[idx.invoiceNumber] ?? '').trim() || undefined) : undefined,
      notes:         idx.notes         !== -1 ? (String(r[idx.notes]        ?? '').trim() || undefined) : undefined,
      province:      idx.province      !== -1 ? (String(r[idx.province]     ?? '').trim() || undefined) : undefined,
    });
  }

  if (rows.length === 0 && warnings.length === 0) {
    warnings.push('لم يتم العثور على أي صف بيانات في تبويب "' + DATA_SHEET + '".');
  }

  return { rows, warnings };
}

// ─── ملف مهام مسوقي المحافظات (تصدير المنصة) ─────────────────────────────────
// ترويسات إنجليزية ثابتة: task_id, product_name, brand, price, quantity,
// total_price, bonus, rep_name, client, associated_client, status — بلا عمود
// منطقة ولا محافظة: المحافظة مكتوبة داخل اسم المندوب («… - مسوقين - الديوانية»)
// وتُحَل في parseWarehouseGapFile (تحتاج جدول المحافظات).
const TASK_COLS = {
  invoiceNumber: ['task_id', 'task', 'order_id'],
  item:          ['product_name', 'product', 'item'],
  company:       ['brand', 'company'],
  unitPrice:     ['price', 'unit_price'],
  quantity:      ['quantity', 'qty'],
  totalValue:    ['total_price', 'total', 'amount'],
  bonus:         ['bonus', 'bonus_qty'],
  repName:       ['rep_name', 'rep', 'representative'],
  pharmacy:      ['client', 'client_name', 'pharmacy'],
  warehouse:     ['associated_client', 'warehouse'],
  status:        ['status'],
  // orders_export (دوفايد 2026-12): created + scheduled_date — كانا غير معروفين فصار كل الملف «بلا تاريخ».
  date:          ['date', 'task_date', 'order_date', 'created', 'created_at', 'scheduled_date', 'schedule', 'completed_at', 'delivered_at'],
  area:          ['client_address', 'area'],
  city:          ['client_city'],
  // اختياري: ملف «الصفوف بلا محافظة» المُنزَّل من النافذة بعد ملء محافظاته.
  province:      ['province', 'governorate', 'المحافظة', 'محافظة', 'المحافظه', 'محافظه'],
};
// تاريخ إكسل الرقمي (عدد الأيام) ← YYYY-MM-DD؛ «2026-12-14 14:51:47» ← يومه فقط.
const taskDate = v => {
  if (typeof v === 'number' && v > 20000 && v < 80000) return new Date(Math.round((v - 25569) * 86400000)).toISOString().slice(0, 10);
  const s = String(v ?? '').trim();
  const m = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/);
  if (m) return `${m[1]}-${m[2].padStart(2, '0')}-${m[3].padStart(2, '0')}`;
  return s || undefined;
};
const taskKey = h => String(h ?? '').trim().toLowerCase().replace(/[\s-]+/g, '_');
// «1,547 د.ع.» أو 1547 — أول رقم في الخلية (نقاط «د.ع.» ليست كسوراً).
const taskNum = v => {
  if (typeof v === 'number') return v;
  const m = String(v ?? '').match(/-?\d[\d,]*(?:\.\d+)?/);
  return m ? Number(m[0].replace(/,/g, '')) : 0;
};
const TASK_DONE_RE = /^(?!.*(?:not|un|غير))(?=.*(?:complete|done|deliver|مكتمل|منجز|مسلم))/i;

// ─── ملف طلبيات مسوقي المحافظات (tasks_export، تبويب Tasks) ──────────────────
// اعتمده المستخدم 2026-12-03 كمصدر لكوديشن مسوقي المحافظات. طلبية لكل صف، وايتماتها
// نصاً في order-details: «Dikloron Deva 50 g Gel ⏎ (Quantity: 10 / Bonus: 3)» — بلا سعر
// (يُسعَّر من الكتالوج بعد «مطابقة الأسماء»). id = رقم الطلبية، task-to = المسوق،
// client = الصيدلية، created = تاريخ الإنشاء، client-city = محافظة الصيدلية بالإنكليزي،
// associated-client = المذخر المجهِّز.
const ORDER_QTY_RE = /^\(\s*quantity\s*:\s*([\d.,]+)\s*(?:\/\s*bonus\s*:\s*([\d.,]+)\s*)?\)$/i;
const CITY_PROVINCE = {
  baghdad: 'بغداد', basra: 'البصرة', basrah: 'البصرة', nineveh: 'نينوى', ninawa: 'نينوى', mosul: 'نينوى',
  erbil: 'أربيل', arbil: 'أربيل', sulaymaniyah: 'السليمانية', sulaimaniyah: 'السليمانية', duhok: 'دهوك', dohuk: 'دهوك',
  kirkuk: 'كركوك', diyala: 'ديالى', alanbar: 'الأنبار', anbar: 'الأنبار', babil: 'بابل', babylon: 'بابل',
  karbala: 'كربلاء', najaf: 'النجف', alnajaf: 'النجف', wasit: 'واسط', kut: 'واسط', salahaddin: 'صلاح الدين', salahuddin: 'صلاح الدين',
  aldiwaniyah: 'القادسية', diwaniyah: 'القادسية', qadisiyah: 'القادسية', alqadisiyah: 'القادسية',
  maysan: 'ميسان', missan: 'ميسان', dhiqar: 'ذي قار', thiqar: 'ذي قار', nasiriyah: 'ذي قار',
  almuthanna: 'المثنى', muthanna: 'المثنى', samawah: 'المثنى',
};
/** «al-anbar» / «Dhi Qar» → الاسم الرسمي، أو '' */
export function provinceFromCity(city) {
  const k = String(city ?? '').toLowerCase().replace(/[^a-z]/g, '');
  return CITY_PROVINCE[k] || '';
}
/** نص order-details ← [{item, quantity, bonus}] — أسطر «Note:» تُتجاوز. نقيّ. */
export function parseOrderDetails(text) {
  const out = [];
  let name = [];
  for (const raw of String(text ?? '').split(/\r?\n/)) {
    const l = raw.trim();
    if (!l || /^note\s*:/i.test(l)) continue;
    const m = l.match(ORDER_QTY_RE);
    if (!m) { name.push(l.replace(/\s+/g, ' ')); continue; }
    const item = name.join(' ').trim();
    name = [];
    const quantity = Number(m[1].replace(/,/g, '')) || 0;
    if (item && quantity > 0) out.push({ item, quantity, bonus: m[2] ? Number(m[2].replace(/,/g, '')) || 0 : 0 });
  }
  return out;
}

/** @returns {{rows:object[], warnings:string[], format:'tasks'}|null} null = ليس ملف طلبيات */
function parseTaskOrdersExport(raw) {
  const head = (raw[0] || []).map(taskKey);
  const col = name => head.indexOf(name);
  const idx = {
    id: col('id'), repName: col('task_to'), pharmacy: col('client'), status: col('status'), created: col('created'),
    schedule: col('schedule'), details: col('order_details'), city: col('client_city'), warehouse: col('associated_client'),
    type: col('task_type'),
  };
  if (idx.details === -1 || idx.repName === -1) return null;
  const cell = (r, f) => (idx[f] !== -1 ? r[idx[f]] : '');
  const text = (r, f) => String(cell(r, f) ?? '').trim();
  const day = (v) => {
    if (typeof v === 'number' && v > 20000 && v < 80000) return new Date(Math.round((v - 25569) * 86400000)).toISOString().slice(0, 10);
    const m = String(v ?? '').match(/(\d{4})-(\d{1,2})-(\d{1,2})/);
    return m ? `${m[1]}-${m[2].padStart(2, '0')}-${m[3].padStart(2, '0')}` : undefined;
  };
  const warnings = [];
  const rows = [];
  const skippedStatus = new Map();
  let noItems = 0, notOrder = 0;
  const unknownCity = new Set();
  for (let i = 1; i < raw.length; i++) {
    const r = raw[i];
    if (!r || r.every(c => String(c ?? '').trim() === '')) continue;
    const status = text(r, 'status');
    if (status && !TASK_DONE_RE.test(status)) { skippedStatus.set(status, (skippedStatus.get(status) || 0) + 1); continue; }
    const type = text(r, 'type');
    if (type && !/order|طلب/i.test(type)) { notOrder++; continue; }
    const lines = parseOrderDetails(cell(r, 'details'));
    const repName = text(r, 'repName');
    if (!lines.length || !repName) { noItems++; continue; }
    const city = text(r, 'city');
    const province = provinceFromCity(city);
    if (city && !province) unknownCity.add(city);
    const base = {
      repName,
      pharmacy: text(r, 'pharmacy') || undefined,
      warehouse: text(r, 'warehouse') || undefined,
      invoiceNumber: text(r, 'id') || undefined,
      date: day(cell(r, 'created')) || day(cell(r, 'schedule')),
      // فارغة ← تُستنتج من اسم المسوق ثم المذخر (attachTaskProvinces).
      province: province || undefined,
    };
    for (const l of lines) rows.push({ ...base, item: l.item, quantity: l.quantity, ...(l.bonus ? { bonus: l.bonus } : {}) });
  }
  for (const [st, n] of skippedStatus) warnings.push(`تم تجاهل ${n} طلبية حالتها «${st}» (المكتملة فقط تُحتسب مبيعاً).`);
  if (notOrder) warnings.push(`تم تجاهل ${notOrder} مهمة ليست طلبية.`);
  if (noItems) warnings.push(`تم تجاهل ${noItems} طلبية بلا ايتمات أو بلا مسوق.`);
  if (unknownCity.size) warnings.push(`مدينة غير معروفة (${[...unknownCity].slice(0, 5).join('، ')}) — المحافظة تُستنتج من اسم المسوق.`);
  return { rows, warnings, format: 'tasks' };
}

/** @returns {{rows:object[], warnings:string[], format:'tasks'}|null} null = ليس ملف مهام */
function parseTaskExport(raw) {
  const head = (raw[0] || []).map(taskKey);
  const idx = {};
  // الأولوية لترتيب الأسماء لا لترتيب الأعمدة: في orders_export عمود «company» (= المكتب)
  // يسبق «brand» (= الشركة الحقيقية)، فكان يُقرأ المكتب كشركة.
  for (const [field, names] of Object.entries(TASK_COLS)) {
    idx[field] = -1;
    for (const n of names) { const i = head.indexOf(n); if (i !== -1) { idx[field] = i; break; } }
  }
  if (idx.item === -1 || idx.quantity === -1 || idx.repName === -1 || !head.includes('product_name')) return null;

  const warnings = [];
  const rows = [];
  const skippedStatus = new Map();
  let incomplete = 0;
  const cell = (r, f) => (idx[f] !== -1 ? r[idx[f]] : '');
  const text = (r, f) => String(cell(r, f) ?? '').trim();
  for (let i = 1; i < raw.length; i++) {
    const r = raw[i];
    if (!r || r.every(c => String(c ?? '').trim() === '')) continue;
    const status = text(r, 'status');
    // مهمة لم تكتمل (ملغاة/معلّقة) ليست مبيعاً.
    if (status && !TASK_DONE_RE.test(status)) { skippedStatus.set(status, (skippedStatus.get(status) || 0) + 1); continue; }
    const item = text(r, 'item');
    const repName = text(r, 'repName');
    const quantity = taskNum(cell(r, 'quantity'));
    if (!item || !repName || quantity <= 0) { incomplete++; continue; }
    rows.push({
      repName,
      item,
      company:       text(r, 'company') || undefined,
      quantity,
      unitPrice:     taskNum(cell(r, 'unitPrice')) || undefined,
      totalValue:    taskNum(cell(r, 'totalValue')) || undefined,
      bonus:         taskNum(cell(r, 'bonus')) || undefined,
      pharmacy:      text(r, 'pharmacy') || undefined,
      warehouse:     text(r, 'warehouse') || undefined,
      invoiceNumber: text(r, 'invoiceNumber') || undefined,
      date:          taskDate(cell(r, 'date')),
      area:          text(r, 'area') || undefined,
      province:      text(r, 'province') || provinceFromCity(text(r, 'city')) || undefined,
    });
  }
  for (const [st, n] of skippedStatus) warnings.push(`تم تجاهل ${n} صف حالته «${st}» (المكتملة فقط تُحتسب مبيعاً).`);
  if (incomplete) warnings.push(`تم تجاهل ${incomplete} صف بلا مادة أو مندوب أو كمية.`);
  return { rows, warnings, format: 'tasks' };
}
