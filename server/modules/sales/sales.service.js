/**
 * Sales Service
 * Business logic for parsing Excel files and inserting sales data.
 * Orchestrates repository calls — no direct DB access here.
 */

import { setRowCompany } from '../../lib/conditionRowText.js';
import { resolveConditionItems, itemPickMessage } from '../../lib/conditionItemGuard.js';
import { canRotate, rotateJpeg, cropJpeg, downscaleJpeg } from '../../lib/invoiceImage.js';
import { loadInvoiceCards, matchCard, noteCardUse, CARD_BASE_PROMPT, parseCardReply } from '../../lib/invoiceCards.js';
import { getAiMode, AI_MODELS, diagnoseInvoiceRows } from '../../lib/aiModelSettings.js';
import { detectOrientationLocal } from '../../lib/invoiceOrientation.js';
import { isPdf, extractPdfText } from '../../lib/invoicePdf.js';
import { collectCardSample } from '../../lib/invoiceCardAuto.js';
import { aiCallScope } from '../../lib/geminiAi.js';
import { saveInvoiceReadLog } from '../../lib/invoiceReadLog.js';
import { randomUUID } from 'node:crypto';
import { customerKnownScore } from '../../lib/invoiceCustomerMatch.js';
import { linkMarketerDofiedIds } from '../../lib/marketerDofiedIds.js';
import { recordExternalRepNames, DOFIED } from '../../lib/externalRepNames.js';
import { repCoreName, buildRepIndex, matchRepName, isNamePrefixOf } from '../../lib/repNameMatch.js';
import XLSX from 'xlsx';
import { readFileSync, writeFileSync, mkdirSync, existsSync } from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import {
  findOrCreateArea,
  findOrCreateItem,
  findOrCreateCompany,
  findOrCreateCustomer,
  findRepByName,
  bulkCreateSales,
  createUploadedFile,
  getAllCompanies,
  normalizeArabic,
} from './sales.repository.js';
import { buildNormalizationMap, areSimilar, similarity } from '../../lib/fuzzyMatch.js';
import { previewParsedUpload } from '../../lib/uploadPreview.js';
import { uploadIndex, applySupersede } from '../../lib/cumulativeSupersede.js';
import { isPlaceholderCompanyValue } from '../../lib/companyResolver.js';
import { PROVINCE_COLUMN_ALIASES, buildProvinceLookup, matchProvinceName, provinceFromText } from '../../lib/provinces.js';
import { userIdsAssignedToProvinces, syncUserAreaDerivedLinks, resolveEffectiveAreaIds } from '../../lib/areaScope.js';
import { loadResolutionContext, resolveItemName, normalizeItemKey, normalizeAreaName } from '../../lib/itemResolver.js';
import { getAssignedItemsCatalog } from '../../lib/itemScope.js';
import { getManagerRoster } from '../../lib/managerRoster.js';
import {
  isMergeableType, resolveCumulativeTarget, openMergeBatch,
  appendRowsToCumulative, closeMergeBatch, refreshCumulativeFile,
} from '../../lib/cumulativeFile.js';
import { CONDITION_VARIANT } from '../../lib/saleFingerprint.js';
import { loadMarketerRules, applyRulesToRows } from '../../lib/marketerNameRules.js';
import { loadProvinceAreaIndex, applyProvinceAreas } from '../../lib/provinceAreaMatch.js';
import { UNDATED_SENTINEL } from '../../lib/salesMonths.js';
import { resolveLedgerScope } from '../../lib/stockLedgerScope.js';
import { getWarehouses } from '../stock-ledger/stock-ledger.repository.js';
import { buildWarehouseGapWorkbook, parseWarehouseGapWorkbook } from '../../lib/warehouseGapTemplate.js';
import { resolveSaleAreas, markHeld, savePendingAreas, loadAreaNameCheck } from '../../lib/saleAreaLink.js';
import { syncCommercialsForNewSales } from '../scientific-reps/scientific-reps.service.js';
import { ExcelRowSchema } from './sales.dto.js';
import { AppError } from '../../middleware/errorHandler.js';
import prisma from '../../lib/prisma.js';
import { callAI } from '../../lib/geminiAi.js';

const __filename2 = fileURLToPath(import.meta.url);
const __dirname2  = path.dirname(__filename2);
// Folder where we persist the original Excel files
const EXCEL_UPLOADS_DIR = path.join(__dirname2, '..', '..', '..', 'uploads', 'excel-files');

function ensureExcelUploadsDir() {
  if (!existsSync(EXCEL_UPLOADS_DIR)) mkdirSync(EXCEL_UPLOADS_DIR, { recursive: true });
}

/**
 * Column name variants the parser will accept (case-insensitive).
 * Extend this map to support more Excel header names.
 */
export const COLUMN_ALIASES = {
  repName:    [
    'representative name', 'rep name', 'rep', 'sales rep', 'salesman', 'agent',
    'مندوب', 'اسم المندوب', 'المندوب', 'اسم الممثل', 'الممثل', 'البائع',
    'اسم البائع', 'موظف المبيعات', 'مندوب المبيعات',
  ],
  // المحافظة لم تعد هنا — صارت حقلاً مستقلاً (province) أدناه. كانت الترويستان
  // «محافظة» و«الموقع» في نفس القائمة، و resolveColumns يأخذ أول alias يطابق
  // ترويسة موجودة، فيفوز عمود واحد ويُهمل الآخر تماماً.
  area:       [
    'area', 'region', 'territory', 'zone', 'city', 'location', 'district',
    'منطقة', 'المنطقة', 'المدينة', 'مدينة', 'المنطقه', 'منطقه',
    'الفرع', 'فرع', 'الموقع',
  ],
  // المستوى الجغرافي الأعلى. القائمة مشتركة مع autoMatchProvinces الذي يقرأ
  // نفس الترويسات من Sale.rawData للملفات المرفوعة قبل هذه الميزة.
  province:   [...PROVINCE_COLUMN_ALIASES],
  item:       [
    // NOTE: order matters — resolveColumns() picks the FIRST alias that matches a
    // header. Explicit drug/item-name headers come first so a file that has both
    // an ambiguous "صنف" (often = customer type: تجاري/حكومي) and a real "المادة"
    // column resolves item to "المادة", not "صنف". Ambiguous/generic terms go last
    // as a fallback for files that only carry them.
    'item name', 'product name', 'drug name', 'name of item', 'Item Name',
    'اسم المادة', 'المادة', 'اسم الدواء', 'الدواء', 'اسم المنتج', 'المنتج',
    'اسم الصنف', 'اسم الايتم', 'الايتم', 'ايتم', 'آيتم', 'الآيتم',
    'المستحضر', 'اسم المستحضر', 'اسم العلاج',
    'item', 'drug', 'product', 'medicine', 'brand', 'trade name', 'material',
    'صنف', 'الصنف', 'مادة', 'دواء', 'منتج', 'بند', 'description',
  ],
  quantity:   [
    'quantity', 'qty', 'units', 'boxes', 'packs', 'count', 'no', 'pieces',
    'كمية', 'الكمية', 'عدد', 'العدد', 'الوحدات', 'عدد الوحدات',
    'كميه', 'الكميه', 'حجم', 'الحجم',
  ],
  totalValue: [
    'total value', 'totalvalue', 'value', 'total', 'amount',
    'sales value', 'net value', 'net amount', 'total sales', 'revenue',
    'net sale', 'net sales', 'netsale', 'netsales',
    'قيمة المبيعات', 'إجمالي المبيعات', 'اجمالي المبيعات',
    'القيمة الإجمالية', 'قيمة الطلب', 'الإجمالي', 'إجمالي', 'اجمالي',
    'قيمة', 'القيمة', 'قيمه', 'القيمه',
    'المجموع الكلي', 'مجموع كلي', 'المجموع', 'مجموع', 'الإجمالي الكلي',
    'اجمالي كلي', 'total amount', 'grand total', 'net total',
    'السعر الكلي', 'سعر كلي', 'السعر الاجمالي', 'السعر الإجمالي', 'القيمة الكلية',
    'مبلغ الإجمالي', 'مبلغ الاجمالي', 'المبلغ الإجمالي', 'المبلغ الاجمالي',
  ],
  unitPrice: [
    'price', 'unit price', 'unit cost', 'selling price', 'cost', 'rate',
    'price per unit', 'cost per unit',
    'السعر', 'سعر', 'سعر الوحدة', 'سعر الوحده', 'سعر الوحدات',
    'المبلغ', 'مبلغ', 'سعر المبيع', 'سعر البيع',
  ],
  customer: [
    'customer', 'client', 'pharmacy', 'hospital', 'clinic', 'buyer', 'account',
    'pharmacist', 'dr', 'doctor', 'distributor', 'wholesaler',
    'زبون', 'الزبون', 'عميل', 'العميل', 'صيدلية', 'الصيدلية', 'مستشفى', 'المستشفى',
    'عيادة', 'العيادة', 'جهة', 'اسم الزبون', 'اسم العميل', 'اسم الصيدلية',
    'الموزع', 'موزع', 'تاجر', 'التاجر', 'أسم العميل', 'طبيب',
    'مذخر', 'المذخر', 'اسم المذخر', 'مخزن', 'المخزن', 'اسم المخزن',
    'مستودع', 'المستودع', 'اسم المستودع', 'warehouse', 'store', 'depot',
  ],
  date: [
    'date', 'sale date', 'invoice date', 'order date', 'transaction date', 'period',
    'تاريخ', 'التاريخ', 'تاريخ البيع', 'تاريخ الفاتورة', 'تاريخ الطلب',
    'تاريخ العملية', 'الفترة', 'الشهر', 'شهر',
    'أنشات بتاريخ', 'انشات بتاريخ', 'تاريخ الانشاء', 'تاريخ الإنشاء',
    'created at', 'created date', 'order created',
  ],
  company: [
    'company', 'company name', 'manufacturer', 'brand company', 'pharma company',
    'شركة', 'شركه', 'اسم الشركة', 'اسم الشركه', 'الشركة', 'الشركه',
    'المورد', 'مورد', 'اسم المورد', 'المصنع', 'مصنع', 'اسم المصنع',
    'الشركة المصنعة', 'اسم الشركه المصنعه',
  ],
  // حقل حر منفصل عن «customer» أعلاه (اسم الصيدلية/العميل نفسه) — يُستعمل فقط
  // لتغذية Sale.customerInfoNorm الذي يطابقه «حجب أسماء داخل معلومات الزبون».
  // عبارات مركّبة عمداً (لا كلمات مفردة كـ«الزبون») كي لا تتزاحم مع partial
  // matching لحقل customer حين لا يوجد عمود «العميل/الزبون» منفصل بالملف.
  customerInfo: [
    'معلومات الزبون', 'معلومات العميل', 'بيانات الزبون', 'بيانات العميل',
    'تفاصيل الزبون', 'تفاصيل العميل', 'وصف الزبون', 'وصف العميل',
    'customer info', 'customer information', 'customer details',
  ],
};

/**
 * Process an uploaded Excel file:
 *  1. Parse the workbook
 *  2. Validate each row
 *  3. Auto-create areas/items/reps if new
 *  4. Bulk-insert sales
 *  5. Record the upload
 *
 * @param {Express.Multer.File} file
 * @param {{ uploadedBy?: string, columnMapping?: object }} options
 * @returns {{ rowCount, skipped, uploadedFile }}
 */
export async function processUploadedFile(file, options = {}) {
  // rawOriginalName: يتخطّى تصحيح latin1→utf8 أدناه (مطلوب فقط لأسماء ملفات
  // multipart القادمة من متصفح/multer — عطل ترميز معروف). مصادر أخرى (تلكرام
  // مثلاً) ترسل file.originalname كنص UTF-8 صحيح أصلاً؛ تمريره لنفس التحويل
  // كان سيُفسده بدل تصحيحه.
  // dryRun: «الرفع الذكي» — يقرأ الملف كاملاً ويعيد معاينة (جديد/موجود/التواريخ/اليزن)
  // بلا أي كتابة؛ يتوقف قبل _finishProcessing (lib/uploadPreview.js). fileType='smart'
  // يُحسم هنا من اسم الملف وأوراقه (decideSmartFileType) — المعاينة وحدها ترسله، والرفع
  // الفعلي بعدها يرسل النوع المحسوم فيمرّ بالمسار القائم نفسه.
  // supersedeKinds/supersedeMax: «الرفع الذكي» فقط — «أحدث ملف هو الصحيح لفترته»
  // (lib/cumulativeSupersede.js). فارغة في كل مسار آخر فلا يتغير شيء.
  const { uploadedBy, columnMapping = {}, userId = null, fileType: requestedType = 'sales', sourceCurrency = null, rawOriginalName = false, mergeIntoCumulative = true, dryRun = false, supersedeKinds = [], supersedeMax = 0 } = options;
  let fileType = requestedType;
  const fixOriginalName = (name) => rawOriginalName ? name : Buffer.from(name, 'latin1').toString('utf8');
  const diag = { sheets: [], hiddenByFilter: 0, droppedCrossSheet: 0, smartReason: null };

  // ── 0. filter_page — just store the file, skip all sales processing ──────────
  if (fileType === 'filter_page') {
    const fileBuffer = file.buffer || readFileSync(file.path);
    const originalName = fixOriginalName(file.originalname);
    // Save to disk (best-effort — ephemeral on Railway)
    ensureExcelUploadsDir();
    const safeOriginalName = originalName.replace(/[^a-zA-Z0-9\u0600-\u06FF._-]/g, '_');
    const savedFilename = `${Date.now()}_${safeOriginalName}`;
    const savedFilePath = path.join(EXCEL_UPLOADS_DIR, savedFilename);
    try { writeFileSync(savedFilePath, fileBuffer); } catch (e) {
      console.warn('[upload] could not save filter_page file to disk:', e.message);
    }
    // Also save base64 content to DB — survives Railway ephemeral disk restarts
    const fileContent = fileBuffer.toString('base64');
    const uploadedFile = await createUploadedFile({
      filename:     savedFilename,
      originalName: originalName,
      rowCount:     0,
      uploadedBy:   uploadedBy || null,
      userId,
      fileType:     'filter_page',
      fileContent,
    });
    return { rowCount: 0, skipped: 0, uploadedFile, normalizationLog: [] };
  }

  // ── 1. Parse workbook ────────────────────────────────────
  const fileBuffer = file.buffer || readFileSync(file.path);
  // cellStyles: true → يحمّل !rows (تشمل hidden) من ملف الإكسل، لازمة لاحترام
  // فلتر الإكسل (AutoFilter) عند القراءة أدناه (skipHidden).
  const workbook   = XLSX.read(fileBuffer, { type: 'buffer', cellDates: true, cellStyles: true });

  if (fileType === 'smart') {
    const decided = decideSmartFileType(workbook, fixOriginalName(file.originalname || ''));
    fileType = decided.fileType;
    diag.smartReason = decided.reason;
  }

  console.log(`[upload] fileType="${fileType}"${dryRun ? ' (dry-run)' : ''} | sheets in workbook:`, workbook.SheetNames);

  // ── 1b. Matrix (cross-tabular pivot) format shortcut ─────
  if (fileType === 'matrix') {
    const ws         = workbook.Sheets[workbook.SheetNames[0]];
    const matrixRows = parseMatrixSheet(ws);

    if (matrixRows.length === 0) {
      throw new AppError(
        'لم يتم العثور على بيانات صالحة في ملف المصفوفة.\n' +
        'تأكد من هيكل الملف: الصف الأول = أسماء المناطق (مدموجة ومُلوّنة)، ' +
        'الصف الثاني = أسماء المذاخر، الأعمدة الأولى = كود الصنف، اسم الصنف، السعر.',
        422,
        'MATRIX_EMPTY',
      );
    }

    if (dryRun) {
      return previewParsedUpload({
        salesRows: matrixRows, returnsRows: [], skippedRows: [], userId, fileType: 'sales', requestedType,
        sourceCurrency, sourceSystem: null, mergeIntoCumulative, diag, originalName: fixOriginalName(file.originalname || ''),
      });
    }
    // Inject the matrix flat rows directly as salesRows and skip the tabular parser
    return await _finishProcessing({
      salesRows:      matrixRows,
      returnsRows:    [],
      skippedRows:    [],
      totalRows:      matrixRows.length,
      file,
      uploadedBy,
      userId,
      columnMapping,
      fileType:       'sales',   // matrix output is always treated as sales
      sourceCurrency,
      rawOriginalName,
      mergeIntoCumulative,
    });
  }

  // ── Standard tabular format below ────────────────────────

  // Decide which sheets to process and whether they are forced-return sheets
  const sheetsToProcess = [];
  if (fileType === 'auto') {
    // Multi-sheet: process ALL sheets; detect type by sheet name
    for (const sn of workbook.SheetNames) {
      sheetsToProcess.push({ sheetName: sn, forceReturn: isReturnSheet(sn) });
    }
  } else {
    // Always process first sheet with the selected fileType
    sheetsToProcess.push({ sheetName: workbook.SheetNames[0], forceReturn: fileType === 'returns' });
    // Smart multi-sheet: also process additional sheets whose names indicate sales or returns
    for (let i = 1; i < workbook.SheetNames.length; i++) {
      const sn = workbook.SheetNames[i];
      if (isReturnSheet(sn)) {
        sheetsToProcess.push({ sheetName: sn, forceReturn: true });
      } else if (isSalesSheet(sn)) {
        sheetsToProcess.push({ sheetName: sn, forceReturn: false });
      } else {
        // شيت إضافي في ملف ميركاتو (مثل شيت مبيعات مذخر اليزن للمسوقين، أياً كان اسمه) —
        // يُقرأ فقط إن حمل توقيع ميركاتو، وصفّه المكرَّر من الشيت الأول يُسقط (أدناه).
        sheetsToProcess.push({ sheetName: sn, forceReturn: false, onlyIfMercato: true });
      }
    }
  }

  // Collect all raw rows with their sheet-level return flag + per-sheet colMap
  const allRawEntries = [];
  let totalRows = 0;
  let isMercatoFile = false;   // أي ورقة بتوقيع ميركاتو تجعل الملف كله ميركاتو
  for (const { sheetName, forceReturn, onlyIfMercato } of sheetsToProcess) {
    const ws = workbook.Sheets[sheetName];
    // Skip leading title/metadata rows: start parsing from the detected header row.
    const headerRowIdx = detectHeaderRow(ws, columnMapping);
    let rows = XLSX.utils.sheet_to_json(ws, { defval: '', range: headerRowIdx });
    const sheetDiag = { name: sheetName, rows: rows.length, hidden: 0, forceReturn: !!forceReturn, read: false, mercato: false };
    diag.sheets.push(sheetDiag);
    if (rows.length === 0) continue;
    // فلتر الإكسل (AutoFilter): الصفوف التي أخفاها المستخدم بفلتر في الملف الأصلي
    // (قبل الرفع) تبقى مستبعدة هنا فلا تُستورد — أي فلتره في الإكسل يستمر مفعوله
    // داخل التطبيق. لا نلمس الأعمدة المخفية (قد تكون مخفية لأسباب شكلية فقط
    // وبياناتها ما زالت مطلوبة)، فقط الصفوف عبر ws['!rows'][r].hidden.
    const hiddenRowInfo = ws['!rows'];
    if (hiddenRowInfo && hiddenRowInfo.length) {
      const beforeFilter = rows.length;
      rows = rows.filter(row => !hiddenRowInfo[row.__rowNum__]?.hidden);
      if (rows.length < beforeFilter) {
        console.log(`[upload] Sheet "${sheetName}": استبعدنا ${beforeFilter - rows.length} صف مخفي بفلتر الإكسل (AutoFilter).`);
        sheetDiag.hidden = beforeFilter - rows.length;
        diag.hiddenByFilter += sheetDiag.hidden;
      }
      if (rows.length === 0) continue;
    }
    // Resolve columns independently per sheet (each sheet may have different header names)
    const sheetHeaders = Object.keys(rows[0]);
    if (onlyIfMercato && !detectMercatoFormat(sheetHeaders)) {
      console.log(`[upload] Sheet "${sheetName}": ليس بتوقيع ميركاتو — تُرك.`);
      continue;
    }
    sheetDiag.read = true;
    sheetDiag.rows = rows.length;
    const sheetColMap  = resolveColumns(sheetHeaders, columnMapping);
    // ميركاتو: نفرض خريطته الصريحة فوق المطابقة العامة (تُخطئ في المادة/الشركة/
    // الزبون هنا) — مع إبقاء أي override صريح من المستخدم فوق الجميع.
    if (detectMercatoFormat(sheetHeaders)) {
      isMercatoFile = true;
      sheetDiag.mercato = true;
      for (const [field, col] of Object.entries(mercatoColumnMap(sheetHeaders))) {
        if (columnMapping[field] && sheetHeaders.includes(columnMapping[field])) continue;
        sheetColMap[field] = col;
      }
      console.log(`[upload] Sheet "${sheetName}" detected as MERCATO — using explicit column map.`);
    }
    console.log(`[upload] Sheet: "${sheetName}" | forceReturn=${forceReturn} | rows=${rows.length} | cols:`, sheetColMap);
    for (const row of rows) allRawEntries.push({ raw: { ...row, _sheetName: sheetName }, forceReturn, colMap: sheetColMap, extraSheet: !!onlyIfMercato });
    totalRows += rows.length;
  }

  if (allRawEntries.length === 0) {
    throw new AppError('Excel file is empty or has no data rows.', 400, 'EMPTY_FILE');
  }

  // ── شيت ميركاتو إضافي: صف موجود أصلاً في الشيتات الأساسية يُسقط (عدّاً لا مجموعةً،
  // فالتكرار المشروع داخل الشيت الأساسي يبقى) — كي لا تُحسب طلبية اليزن مرتين حين
  // يحملها الشيت العام وشيتها الخاص معاً.
  if (allRawEntries.some(e => e.extraSheet)) {
    const keyOf = ({ raw, colMap: rc }) => {
      const order = Object.keys(raw).find(k => /رقم\s*طلبي/.test(k));
      return [rc.repName, rc.item, rc.customer, rc.quantity, rc.totalValue, rc.date]
        .map(c => { const v = raw[c]; return v instanceof Date ? v.toISOString() : String(v ?? '').trim(); })
        .concat(order ? String(raw[order] ?? '').trim() : '').join('|');
    };
    const baseCounts = new Map();
    for (const e of allRawEntries) if (!e.extraSheet) { const k = keyOf(e); baseCounts.set(k, (baseCounts.get(k) || 0) + 1); }
    let droppedCross = 0;
    for (let i = allRawEntries.length - 1; i >= 0; i--) {
      const e = allRawEntries[i];
      if (!e.extraSheet) continue;
      const k = keyOf(e), n = baseCounts.get(k) || 0;
      if (n > 0) { baseCounts.set(k, n - 1); allRawEntries.splice(i, 1); droppedCross++; }
    }
    if (droppedCross) console.log(`[upload] أُسقط ${droppedCross} صف مكرر بين الشيتات (موجود في الشيت الأساسي).`);
    diag.droppedCrossSheet = droppedCross;
  }

  // ── تواريخ قلبها الإكسل (يوم↔شهر) ─────────────────────────────────────────────
  // تصدير بتواريخ نصية dd/mm يفتحه إكسل بإعداد أمريكي فيحوّل الملتبس منها (اليوم ≤ 12)
  // إلى تاريخ حقيقي مقلوب: 1/11 (1 تشرين الثاني) ← 11 كانون الثاني، وما لا يُقلب
  // (16/11) يبقى نصاً صحيحاً. النتيجة ملف شهر واحد موزَّع على 12 شهراً. القرار للملف
  // كله: إن جمع قلبُ الملتبس التواريخَ في مدى قصير (≤ 62 يوماً) بينما هي مبعثرة
  // كما هي (> 62) فهي مقلوبة. ملف متعدد الأشهر حقيقي لا يتجمّع بالقلب فلا يُمسّ.
  const entryDates = allRawEntries.map(e => parseExcelDateInfo(e.raw[e.colMap.date]));
  {
    const valid = x => x && x.date && x.date.getUTCFullYear() >= 2000;
    const spanOf = arr => { const t = arr.filter(Boolean).map(d => d.getTime()); return t.length ? Math.max(...t) - Math.min(...t) : 0; };
    const DAY = 86400000;
    // خلايا التاريخ الحقيقية (قلبها الإكسل) والنصية (بقيت كما صُدِّرت) قد تختلف اتجاهاً
    // في الملف نفسه — يُقرَّر لكل نوع وحده، والنوع الآخر مرساة كما هو.
    for (const kind of ['date', 'text']) {
      const asIs = entryDates.filter(valid).map(x => x.date);
      const flipped = entryDates.filter(valid).map(x => (x.kind === kind && x.ambiguous ? x.swapped : x.date));
      if (entryDates.some(x => valid(x) && x.kind === kind && x.ambiguous) && spanOf(asIs) > 62 * DAY && spanOf(flipped) <= 62 * DAY) {
        let n = 0;
        for (const x of entryDates) if (valid(x) && x.kind === kind && x.ambiguous) { x.date = x.swapped; n++; }
        console.log(`[upload] تواريخ مقلوبة (يوم↔شهر، ${kind}) صُحِّحت: ${n} صف.`);
      }
    }
    // خلايا شاذة مقلوبة وسط ملف سليم (ملف ميركاتو 11/2026: 951 تاريخاً سليماً و29 صفاً
    // يدوياً بلا وقت قلبها الإكسل، 9/11 ← 11 أيلول، 12/11 ← 11 كانون الأول): حين يغلب على
    // الملف شهر واحد (≥ 80% من صفوفه)، الخلية الملتبسة خارجه التي يُدخلها القلب فيه تُقلب.
    const ymOf = d => d.toISOString().slice(0, 7);
    const monthCounts = new Map();
    for (const x of entryDates) if (valid(x)) monthCounts.set(ymOf(x.date), (monthCounts.get(ymOf(x.date)) || 0) + 1);
    const totalDated = [...monthCounts.values()].reduce((a, b) => a + b, 0);
    const [domMonth, domCount] = [...monthCounts.entries()].sort((a, b) => b[1] - a[1])[0] ?? [null, 0];
    if (totalDated >= 10 && domCount >= 0.8 * totalDated) {
      let n = 0;
      for (const x of entryDates) {
        if (valid(x) && x.ambiguous && ymOf(x.date) !== domMonth && ymOf(x.swapped) === domMonth) { x.date = x.swapped; n++; }
      }
      if (n) console.log(`[upload] تواريخ شاذة مقلوبة (يوم↔شهر) صُحِّحت إلى ${domMonth}: ${n} صف.`);
    }
  }

  // ── 2. Column map is now per-row (set above per-sheet)
  const colMap = allRawEntries[0].colMap; // used only for error messages below

  // ── 3. Parse + validate each row ────────────────────────
  const salesRows   = [];   // recordType = 'sale'
  const returnsRows = [];   // recordType = 'return'
  const skippedRows = [];
  // اسم الايتم لكل صف كانت قيمة عمود «الشركة» فيه نصاً غير فارغ لكنه بلا معنى
  // فعلي (null/N-A/undefined...) — تُعرض للمستخدم بعد الرفع ليحدد شركتها يدوياً
  // بدل ربطها بشركة وهمية بصمت.
  const unclearCompanyItems = new Set();
  const isAreaName = await loadAreaNameCheck();

  for (let i = 0; i < allRawEntries.length; i++) {
    const { raw, forceReturn, colMap: rc } = allRawEntries[i];

    const rawQty   = parseNumeric(raw[rc.quantity]);
    const rawTotal = parseNumeric(raw[rc.totalValue]);
    const rawPrice = parseNumeric(raw[rc.unitPrice]);
    const qty      = Math.abs(rawQty || 0);

    // Skip summary/total rows — these have qty=0 and a large totalValue (e.g. grand total footer rows in Excel)
    if (qty === 0) {
      skippedRows.push({ row: i + 2, errors: { quantity: ['zero quantity – likely a summary row'] }, data: raw });
      continue;
    }

    // totalValue logic:
    // 1. If an explicit total column is mapped and has a value → use it
    // 2. Else if a unit-price column is mapped → qty × unitPrice
    // 3. Else fall back to whatever totalValue column returned
    let totalVal;
    if (rc.totalValue !== 'totalValue' && Math.abs(rawTotal) > 0) {
      totalVal = Math.abs(rawTotal);
    } else if (rc.unitPrice !== 'unitPrice' && Math.abs(rawPrice) > 0) {
      totalVal = qty * Math.abs(rawPrice);
    } else {
      totalVal = Math.abs(rawTotal);
    }

    // ── Determine record type ──────────────────────────────
    let rowRecordType;
    if (fileType === 'auto') {
      rowRecordType = (forceReturn || rawQty < 0 || rawTotal < 0) ? 'return' : 'sale';
    } else {
      // forceReturn is set when the sheet name indicates returns (e.g. "الارجاعات")
      rowRecordType = (fileType === 'returns' || forceReturn || rawQty < 0 || rawTotal < 0) ? 'return' : 'sale';
    }

    // قيمة عمود المحافظة — تُحفظ على Area لاحقاً، لا على Sale (المحافظة تُشتق
    // من المنطقة). null إن لم يوجد عمود محافظة في الملف.
    const provinceVal = String(raw[rc.province] || '').trim() || null;

    // تراجع: ملف فيه «محافظة» فقط بلا عمود منطقة كان يعمل قبل فصل الحقلين
    // (كانت «محافظة» alias للمنطقة). نُبقيه يعمل باستعمال المحافظة اسماً
    // للمنطقة أيضاً، وإلا صارت كل صفوفه «غير محدد».
    // اسم الشيت يُستعمل كمنطقة فقط حين يكون اسم منطقة أو محافظة **معروفة** (ملف
    // مقسّم شيت لكل منطقة). غيره («مذاخر»، «Sheet1»…) ليس منطقة: الصف «غير محدد»
    // ولا يُسأل رافع الملف عن ربطه (2026-12-25).
    const sheetNameVal = String(raw['_sheetName'] || '').trim();
    const areaVal = String(raw[rc.area] || '').trim()
      || provinceVal
      || (isAreaName(sheetNameVal) ? sheetNameVal : '')
      || 'غير محدد';

    const itemNameVal   = String(raw[rc.item] || '').trim() || 'غير محدد';
    const companyRawVal = String(raw[rc.company] || '').trim();
    if (companyRawVal && isPlaceholderCompanyValue(companyRawVal)) {
      unclearCompanyItems.add(itemNameVal);
    }

    const parsed = {
      repName:    String(raw[rc.repName]    || '').trim() || 'غير محدد',
      // اسم الشيت يُستعمل كمنطقة حين لا يوجد عمود منطقة ولا محافظة في الصف
      area:       areaVal,
      province:   provinceVal,
      item:       itemNameVal,
      company:    (companyRawVal && !isPlaceholderCompanyValue(companyRawVal)) ? companyRawVal : undefined,
      quantity:   qty,
      totalValue: totalVal,
      customer:   (String(raw[rc.customer] || '').trim()) || undefined,
      customerInfoNorm: (() => {
        const v = String(raw[rc.customerInfo] || '').trim();
        return v ? normalizeArabic(v) : undefined;
      })(),
      date:       entryDates[i]?.date ?? undefined,
      rawData:    JSON.stringify(raw),
    };

    const result = ExcelRowSchema.safeParse(parsed);
    if (!result.success) {
      skippedRows.push({ row: i + 2, errors: result.error.flatten().fieldErrors, data: parsed });
      continue;
    }

    if (rowRecordType === 'return') {
      returnsRows.push(result.data);
    } else {
      salesRows.push(result.data);
    }
  }

  const validRows = [...salesRows, ...returnsRows];

  if (validRows.length === 0) {
    const actualHeaders = Object.keys(allRawEntries[0]?.raw || {});
    const firstBadRow = skippedRows[0];
    throw new AppError(
      `No valid rows found. All ${allRawEntries.length} rows failed validation.\n` +
      `Detected columns: [${actualHeaders.join(', ')}]\n` +
      `Mapped to: rep=${colMap.repName}, area=${colMap.area}, item=${colMap.item}, qty=${colMap.quantity}, value=${colMap.totalValue}\n` +
      `First row sample: ${JSON.stringify(firstBadRow?.data)}`,
      422,
      'ALL_ROWS_INVALID',
    );
  }

  if (dryRun) {
    return previewParsedUpload({
      salesRows, returnsRows, skippedRows, userId, fileType, requestedType, sourceCurrency,
      sourceSystem: isMercatoFile ? 'mercato' : null, mergeIntoCumulative, diag,
      originalName: fixOriginalName(file.originalname || ''),
    });
  }

  // ── 3b–7. Shared finishing logic ─────────────────────────
  return _finishProcessing({ salesRows, returnsRows, skippedRows, file, uploadedBy, userId, fileType, sourceCurrency, sourceSystem: isMercatoFile ? 'mercato' : null, unclearCompanyItems: [...unclearCompanyItems], rawOriginalName, mergeIntoCumulative, supersedeKinds, supersedeMax });
}

// ─── _finishProcessing ─────────────────────────────────────────────────────────
// Everything from fuzzy normalisation to bulk insert — shared by both the
// standard tabular path and the matrix (cross-tabular) path.
async function _finishProcessing({ salesRows, returnsRows, skippedRows, file, uploadedBy, userId, fileType, sourceCurrency, sourceSystem = null, unclearCompanyItems = [], rawOriginalName = false, mergeIntoCumulative = true, supersedeKinds = [], supersedeMax = 0 }) {
  const fixOriginalName = (name) => rawOriginalName ? name : Buffer.from(name, 'latin1').toString('utf8');
  const validRows = [...salesRows, ...returnsRows];

  // ── 3b. Fuzzy-name normalisation ─────────────────────────────────────────────
  // Compare incoming names against existing DB names (same userId) so that minor
  // spelling variants across files get collapsed to a single canonical name.
  let normalizationLog = [];

  // Fetch the scientific companies the uploader belongs to (for catalog matching)
  let sciCompanyIds = [];
  if (userId) {
    const userCompanies = await prisma.userCompanyAssignment.findMany({
      where: { userId },
      select: { companyId: true },
    });
    sciCompanyIds = userCompanies.map(c => c.companyId);
  }

  if (userId) {
    const [existingCompanies] = await Promise.all([
      getAllCompanies(userId),
    ]);

    const incomingCompanies = [...new Set(validRows.map(r => r.company).filter(Boolean))];

    const companyDedup = buildNormalizationMap(incomingCompanies, existingCompanies.map(c => c.name), 'company');

    normalizationLog = [...companyDedup.log];

    if (normalizationLog.length > 0) {
      for (const row of validRows) {
        if (row.company && companyDedup.map[row.company]) row.company = companyDedup.map[row.company];
      }
      console.log(`[upload] Fuzzy normalizations (${normalizationLog.length}):`, normalizationLog);
    }
  }

  // ── 4. Resolve/create Areas, Items, Reps, Companies (de-duped) ─────────────
  // Normalize Arabic names before deduplication so الأعظمية/الاعظمية → same entry.
  const normalizeAr = s => String(s)
    .trim()
    .replace(/[\u0623\u0625\u0622\u0671]/g, '\u0627')
    .replace(/\u0629/g, '\u0647')
    .replace(/\u0640/g, '')
    .replace(/[\u064B-\u065F]/g, '')
    .replace(/\s+/g, ' ')
    .trim();

  const areaLabels = new Map(); // الاسم كما كتبه الملف — لسؤال المستخدم عنه
  for (const row of validRows) {
    const areaText = String(row.area ?? '').trim();
    row.area    = normalizeAr(row.area);
    if (!areaLabels.has(row.area)) areaLabels.set(row.area, areaText);
    row.item    = normalizeAr(row.item);
    row.repName = normalizeAr(row.repName);
    if (row.customer) row.customer = normalizeAr(row.customer);
    if (row.company)  row.company  = normalizeAr(row.company);
  }

  // المحافظة تُكتب على Area لا على Sale — تُشتق لاحقاً عبر Area.provinceId
  const areaProvinceMap = await buildAreaProvinceMap(validRows);
  const uniqueAreas     = [...new Set(validRows.map(r => r.area))];
  const uniqueItems     = [...new Set(validRows.map(r => r.item))];
  const uniqueReps      = [...new Set(validRows.map(r => r.repName))];
  const uniqueCustomers = [...new Set(validRows.map(r => r.customer).filter(Boolean))];
  const uniqueCompanies = [...new Set(validRows.map(r => r.company).filter(Boolean))];

  // نحمّل سياق التوحيد (كتالوج الشركة + ايتمات المستخدم + aliases) مرة واحدة ونمرّره
  // لكل استدعاء findOrCreateItem بدل تحميله لكل اسم (يمنع استعلامات متكرّرة).
  const itemCtx = sciCompanyIds.length > 0
    ? await loadResolutionContext({ scientificCompanyIds: sciCompanyIds, userId })
    : null;

  // منطقة غير معروفة لا تُنشأ: تُعلَّق ويُسأل عنها رافع الملف (saleAreaLink.js)
  const [{ areaMap, held: heldAreas }, itemMap, repMap, customerMap, companyMap] = await Promise.all([
    resolveSaleAreas(uniqueAreas, userId, areaProvinceMap),
    resolveEntities(uniqueItems,     name => findOrCreateItem(name, userId, sciCompanyIds, itemCtx)),
    resolveEntities(uniqueReps,      name => findOrCreateRep(name, userId)),
    resolveEntities(uniqueCustomers, name => findOrCreateCustomer(name, userId)),
    resolveEntities(uniqueCompanies, name => findOrCreateCompany(name, userId)),
  ]);

  // المستخدمون المعيَّنون على المحافظات الواردة في هذا الملف قد تكون دخلت
  // نطاقَهم مناطقُ جديدة للتو. فلترتهم وقت الاستعلام تلتقط ذلك تلقائياً، لكن
  // اللقطات المشتقة (ScientificRepArea/Commercial) لا — فنعيد بناءها.
  // غير حابس: فشلُه لا يُفشل الرفع.
  const touchedProvinceIds = [...new Set(Object.values(areaProvinceMap))];
  if (touchedProvinceIds.length > 0) {
    try {
      const uids = await userIdsAssignedToProvinces(touchedProvinceIds);
      for (const uid of uids) {
        await syncUserAreaDerivedLinks(uid).catch(() => {});
      }
    } catch (e) {
      console.warn('[upload] province re-sync failed (non-fatal):', e.message);
    }
  }

  // Track which items are temporary (not in any company catalog)
  const tempItemNames = [];
  if (sciCompanyIds.length > 0) {
    const resolvedItemIds = Object.values(itemMap).filter(Boolean);
    const tempItems = await prisma.item.findMany({
      where: { id: { in: resolvedItemIds }, isTemp: true },
      select: { name: true },
    });
    tempItemNames.push(...tempItems.map(i => i.name));
  }

  // Link each item to its company (from the first row that maps item → company)
  if (uniqueCompanies.length > 0) {
    const itemCompanyMap = {}; // itemName → companyName
    for (const row of validRows) {
      if (row.company && row.item && !itemCompanyMap[row.item]) {
        itemCompanyMap[row.item] = row.company;
      }
    }
    await Promise.all(
      Object.entries(itemCompanyMap).map(([itemName, companyName]) => {
        const itemId    = itemMap[itemName];
        const companyId = companyMap[companyName];
        if (itemId && companyId) {
          return prisma.item.updateMany({ where: { id: itemId, companyId: null }, data: { companyId } });
        }
      }).filter(Boolean)
    );
  }

  // ── Determine currency: user-specified takes priority over auto-detection ──
  let detectedCurrency;
  if (sourceCurrency === 'IQD' || sourceCurrency === 'USD') {
    detectedCurrency = sourceCurrency;
  } else {
    const CURRENCY_THRESHOLD = 100000;
    const nonZeroValues = validRows.map(r => r.totalValue || 0).filter(v => v > 0).sort((a, b) => a - b);
    const median = nonZeroValues.length > 0
      ? nonZeroValues[Math.floor(nonZeroValues.length / 2)]
      : 0;
    detectedCurrency = median >= CURRENCY_THRESHOLD ? 'IQD' : 'USD';
  }

  // ── 5. Record the file upload ────────────────────────────
  const originalName = fixOriginalName(file.originalname);
  const storedFileType = fileType === 'auto'
    ? (salesRows.length > 0 && returnsRows.length > 0 ? 'auto' : returnsRows.length > 0 ? 'returns' : 'sales')
    : (fileType === 'matrix' ? 'sales' : fileType);

  // ── Save original file to disk so we can serve it later ──
  ensureExcelUploadsDir();
  const safeOriginalName = originalName.replace(/[^a-zA-Z0-9\u0600-\u06FF._-]/g, '_');
  const savedFilename = `${Date.now()}_${safeOriginalName}`;
  const savedFilePath = path.join(EXCEL_UPLOADS_DIR, savedFilename);
  try {
    // كان يشير إلى fileBuffer غير الموجود في هذا النطاق، فترمي ReferenceError
    // ويبتلعها catch — فلم يُحفَظ أي ملف أصلي على القرص منذ ذلك الحين، وصار
    // «تحميل الملف الأصلي» يرجّع 404. نشتقّ البايتات هنا كما في بقية المسارات.
    const originalBytes = file.buffer || (file.path ? readFileSync(file.path) : null);
    if (!originalBytes) throw new Error('لا توجد بايتات للملف (لا buffer ولا path)');
    writeFileSync(savedFilePath, originalBytes);
  } catch (e) {
    console.warn('[upload] could not save original file to disk:', e.message);
  }

  // ── 6. صفوف الإدراج (بلا وجهة بعد — تُحدَّد أدناه) ────────
  // saleDate يبقى null حين لا يحمل الإكسل تاريخاً: مسار الملف المستقل يحوّله
  // إلى undefined فيأخذ @default(now()) كما كان دائماً، بينما المسار التراكمي
  // يكتب UNDATED_SENTINEL صراحةً (راجع salesMonths.js).
  const buildInsert = (rows) => rows.map(r => ({
    representativeId: repMap[r.repName],
    areaId:           areaMap[r.area],
    itemId:           itemMap[r.item],
    customerId:       r.customer ? (customerMap[r.customer] ?? null) : null,
    quantity:         r.quantity,
    totalValue:       r.totalValue,
    saleDate:         r.date ?? null,
    rawData:          markHeld(r.rawData ?? null, heldAreas.get(r.area)),
    customerInfoNorm: r.customerInfoNorm ?? null,
  }));

  // ── 6b. الوجهة: ملف تراكمي (الافتراضي) أم ملف مستقل؟ ────
  // التراكم هو السلوك الافتراضي: رفعة شهر 10 تنصهر داخل نفس الملف الذي يحمل
  // شهر 9، والصفوف التي سبق إدخالها تُسقَط بقيد (uploadedFileId, dedupKey)
  // الفريد — فإعادة رفع الملف نفسه مرتين لا تُضاعف شيئاً. المستخدم يستطيع
  // إيقافه لرفعة بعينها (standalone=1) حين يريد ملفاً معزولاً يسهل حذفه.
  const wantsMerge = mergeIntoCumulative && userId != null && isMergeableType(storedFileType);
  let uploadedFile;
  let mergeInfo = null;

  if (wantsMerge) {
    const { file: target, created } = await resolveCumulativeTarget({ userId, sourceSystem, detectedCurrency });
    const batch = await openMergeBatch({
      fileId:         target.id,
      originalName,
      uploadedBy:     uploadedBy || null,
      fileType:       storedFileType,
      storedFilename: savedFilename,
    });
    const { added, skipped, monthsLabel } = await appendRowsToCumulative({
      fileId:     target.id,
      batchId:    batch.id,
      saleRows:   buildInsert(salesRows),
      returnRows: buildInsert(returnsRows),
      userId,
    });
    await closeMergeBatch(batch.id, { rowsAdded: added, rowsSkipped: skipped, monthsLabel });
    // «أحدث ملف هو الصحيح لفترته» — باختيار المستخدم في «الرفع الذكي» فقط. الصفوف أُدرجت
    // فعلاً، فخطأ هنا لا يُفشل الرفع: يُبلَّغ ولا يُخفى شيء.
    let superseded = null;
    if (supersedeKinds.length) {
      try {
        const idx = uploadIndex(buildInsert(salesRows), buildInsert(returnsRows));
        superseded = await applySupersede({
          fileId: target.id, keySet: idx.keySet, orders: idx.orders,
          dates: [...salesRows, ...returnsRows].map(r => r.date ?? null), fileType,
          counts: { sales: salesRows.length, returns: returnsRows.length },
          kinds: supersedeKinds, max: supersedeMax, uploadName: originalName, uploadedBy: uploadedBy || null,
        });
      } catch (e) {
        console.error('[supersede] failed (upload kept):', e);
        superseded = { skipped: true, reason: 'error', count: 0 };
      }
    }
    uploadedFile = await refreshCumulativeFile(target.id);
    mergeInfo = {
      merged:      true,
      createdFile: created,
      batchId:     batch.id,
      added,
      skipped,
      monthsLabel,
      fileName:    uploadedFile.originalName,
      totalRows:   uploadedFile.rowCount,
      superseded,
    };
    console.log(`[upload] merged into cumulative #${target.id}: +${added} صف، ${skipped} مكرر مُسقط (${monthsLabel})`);
  } else {
    uploadedFile = await createUploadedFile({
      filename:         savedFilename,
      originalName:     originalName,
      rowCount:         validRows.length,
      uploadedBy:       uploadedBy || null,
      userId,
      fileType:         storedFileType,
      sourceSystem,
      detectedCurrency: detectedCurrency,
      currencyMode:     detectedCurrency,
    });

    if (salesRows.length > 0) {
      await bulkCreateSales(buildInsert(salesRows), uploadedFile.id, userId, 'sale');
    }
    if (returnsRows.length > 0) {
      await bulkCreateSales(buildInsert(returnsRows), uploadedFile.id, userId, 'return');
    }
  }

  // ── 7. Auto-assign areas & items to each rep ────────────
  const newAreaCount = await savePendingAreas({ held: heldAreas, fileId: uploadedFile.id, userId, labels: areaLabels });
  const repAreaPairs = [...new Map(
    validRows.filter(r => !heldAreas.has(r.area)).map(r => [`${repMap[r.repName]}-${areaMap[r.area]}`, { representativeId: repMap[r.repName], areaId: areaMap[r.area] }])
  ).values()];

  const repItemPairs = [...new Map(
    validRows.map(r => [`${repMap[r.repName]}-${itemMap[r.item]}`, { representativeId: repMap[r.repName], itemId: itemMap[r.item] }])
  ).values()];

  await Promise.all([
    repAreaPairs.length > 0
      ? prisma.representativeArea.createMany({ data: repAreaPairs, skipDuplicates: true })
      : Promise.resolve(),
    repItemPairs.length > 0
      ? prisma.representativeItem.createMany({ data: repItemPairs, skipDuplicates: true })
      : Promise.resolve(),
  ]);

  return {
    rowCount:       validRows.length,
    salesCount:     salesRows.length,
    returnsCount:   returnsRows.length,
    skipped:        skippedRows,
    normalizations: normalizationLog,
    unknownItems:   tempItemNames,
    newAreaCount,
    unclearCompanyItems,
    uploadedFile: {
      id:           uploadedFile.id,
      originalName: uploadedFile.originalName,
      uploadedAt:   uploadedFile.uploadedAt,
      sourceSystem: uploadedFile.sourceSystem ?? null,
      isCumulative: uploadedFile.isCumulative ?? false,
    },
    // تفاصيل الانصهار — الواجهة تعرض منها «أُضيف X صف، أُسقط Y مكرر».
    merge: mergeInfo,
  };
}

// ─── Helpers ─────────────────────────────────────────────────

/**
 * Returns true if a sheet name strongly suggests it contains returns/refunds.
 * Matches common Arabic & English naming conventions used in Iraqi pharma Excel files.
 */
function isReturnSheet(sheetName) {
  const s = String(sheetName).trim();
  // «رجاع» تغطي ارجاع/استرجاع/استرجاعات/إرجاع — «استرجاعات مع تفاصيل» كان يفلت فيُقرأ مبيعاً.
  return /[اإ]?رجاع|استرجاع|مسترجع|اراجيع|رجيع|مرتجع|مرتجعات|المرتجع|المرتجعات|return|returns|refund|refunds|credit note|credit|debit note/i
    .test(s);
}

/**
 * Returns true if a sheet name indicates it contains sales data.
 */
function isSalesSheet(sheetName) {
  const s = String(sheetName).trim();
  return /مبيع|مبيعات|المبيع|المبيعات|sale|sales/i.test(s);
}

/**
 * «الرفع الذكي»: نوع الرفعة من اسم الملف وأوراقه، بمعاني الأزرار الثلاثة نفسها.
 *  - 'returns': اسم الملف أو الورقة الأولى يدل على إرجاع لا على مبيع.
 *  - 'sales' لميركاتو دائماً: 'auto' يقرأ كل الأوراق بلا إسقاط صفوف ورقة اليزن المكررة
 *    من الورقة العامة، فتُحسب طلبية اليزن مرتين.
 *  - 'auto': ملف مكتب فيه ورقة إضافية بالأعمدة نفسها (ملف مقسّم ورقة لكل منطقة) —
 *    'sales' كان سيقرأ الأولى وحدها. ورقة ملخص بأعمدة أخرى لا تكفي.
 *  - 'sales' للباقي: الورقة الأولى + أوراق «مبيعات/ارجاعات» بأسمائها، والكمية السالبة إرجاع.
 * @returns {{ fileType: 'sales'|'returns'|'auto', reason: string }}
 */
export function decideSmartFileType(workbook, originalName = '') {
  const names = workbook.SheetNames || [];
  const first = names[0] ?? '';
  const base = String(originalName).replace(/\.[^.]+$/, '');
  const looksReturn = (s) => isReturnSheet(s) && !isSalesSheet(s);
  if (looksReturn(base)) return { fileType: 'returns', reason: 'file-name' };
  if (looksReturn(first)) return { fileType: 'returns', reason: 'sheet-name' };

  const headersOf = (sn) => {
    const ws = workbook.Sheets[sn];
    if (!ws || !ws['!ref']) return null;
    const aoa = XLSX.utils.sheet_to_json(ws, { header: 1, defval: '', range: detectHeaderRow(ws), blankrows: false });
    if (aoa.length < 2) return null; // ترويسة + صف بيانات واحد على الأقل
    return aoa[0].map(c => String(c ?? '').trim()).filter(Boolean);
  };
  const firstHeaders = headersOf(first);
  if (!firstHeaders) return { fileType: 'sales', reason: 'default' };
  if (detectMercatoFormat(firstHeaders)) return { fileType: 'sales', reason: 'mercato' };

  // الاسم لم يحسم ولا يقول «مبيعات» صراحةً → نقرأ المحتوى (returnsContentSignals).
  if (!isSalesSheet(base) && !isSalesSheet(first)) {
    const sig = returnsContentSignals(workbook.Sheets[first], firstHeaders);
    if (sig.score >= 2) {
      console.log('[upload] smart: محتوى الملف يدل على ارجاع —', sig);
      return { fileType: 'returns', reason: 'content' };
    }
  }

  const firstSet = new Set(firstHeaders);
  const sameShape = (h) => {
    const cm = resolveColumns(h, {});
    if (!h.includes(cm.item) || !h.includes(cm.quantity)) return false;
    return firstHeaders.filter(x => h.includes(x)).length >= Math.ceil(firstSet.size * 0.7);
  };
  const extraData = names.slice(1).filter(sn => !isReturnSheet(sn) && !isSalesSheet(sn)).some((sn) => {
    const h = headersOf(sn);
    return h && !detectMercatoFormat(h) && sameShape(h);
  });
  if (extraData) return { fileType: 'auto', reason: 'multi-sheet' };
  return { fileType: 'sales', reason: 'default' };
}

/**
 * علامات محتوى تميّز ملف الإرجاع عن المبيع حين لا يقولها الاسم (ملاحظات المستخدم):
 *  1. location — عمود «الموقع» بلا عمود محافظة (ملف المبيع يحمل المحافظة).
 *  2. qty      — كميات غير منتظمة (13، 17، 22، 59…) بدل مضاعفات الخمسة (5، 10، 20، 50).
 *  3. price    — سعر وحدة يتغيّر للايتم نفسه داخل الملف: الإرجاع يُحسب بسعر صافٍ
 *                (net price بعد خصم البونص) فيختلف من صف لآخر، والمبيع بسعر ثابت.
 * الحسم بعلامتين من ثلاث على الأقل — علامة وحدها قد تظهر في ملف مبيع.
 */
export function returnsContentSignals(ws, headers) {
  const out = { score: 0, location: false, qty: false, price: false };
  if (!ws) return out;
  const cm = resolveColumns(headers, {});
  const has = f => cm[f] && cm[f] !== f && headers.includes(cm[f]);
  const norm = s => String(s ?? '').trim().replace(/[أإآ]/g, 'ا');

  out.location = headers.some(h => /^(ال)?موقع$/.test(norm(h)) || /^location$/i.test(norm(h))) && !has('province');

  if (has('quantity') && has('item')) {
    const rows = XLSX.utils.sheet_to_json(ws, { defval: '', range: detectHeaderRow(ws) });
    let big = 0, irregular = 0;
    const prices = new Map(); // item → Set(سعر الوحدة مقرَّباً)
    for (const r of rows) {
      const q = Math.abs(parseNumeric(r[cm.quantity]));
      if (!q) continue;
      if (q >= 5) { big++; if (q % 5 !== 0) irregular++; }
      const item = norm(r[cm.item]).toLowerCase();
      const unit = has('unitPrice') ? Math.abs(parseNumeric(r[cm.unitPrice]))
        : has('totalValue') ? Math.abs(parseNumeric(r[cm.totalValue])) / q : 0;
      if (item && unit > 0) {
        if (!prices.has(item)) prices.set(item, []);
        prices.get(item).push(Math.round(unit));
      }
    }
    out.qty = big >= 10 && irregular / big >= 0.35;
    const multi = [...prices.values()].filter(p => p.length >= 2);
    const varying = multi.filter(p => new Set(p).size > 1).length;
    out.price = multi.length >= 3 && varying / multi.length >= 0.5;
  }
  out.score = [out.location, out.qty, out.price].filter(Boolean).length;
  return out;
}

/**
 * Robustly parse a numeric value coming from Excel.
 * Handles: Arabic numerals, comma-thousands separators, spaces, currency symbols.
 */
export function parseNumeric(val) {
  if (val === null || val === undefined || val === '') return 0;
  if (typeof val === 'number') return isFinite(val) ? val : 0;
  const str = String(val)
    // Convert Arabic-Indic numerals (٠-٩) → ASCII
    .replace(/[٠١٢٣٤٥٦٧٨٩]/g, d => '٠١٢٣٤٥٦٧٨٩'.indexOf(d).toString())
    // Remove thousands separators (comma or Arabic comma ،)
    .replace(/[,،]/g, '')
    // Remove currency symbols and spaces
    .replace(/[^\d.\-]/g, '')
    .trim();
  const n = parseFloat(str);
  return isFinite(n) ? n : 0;
}

/**
 * Parse a date value from an Excel cell.
 * XLSX with cellDates:true returns JS Date objects for date cells.
 * Also handles string dates in common formats.
 * Returns undefined if unparseable.
 */
export function parseExcelDate(val) {
  return parseExcelDateInfo(val)?.date;
}

/**
 * مثل parseExcelDate مع علم الالتباس: ambiguous = اليوم والشهر كلاهما ≤ 12 فقد يكون
 * مقلوباً، وswapped = نفس التاريخ بقلب اليوم والشهر (للتصحيح على مستوى الملف كاملاً).
 */
export function parseExcelDateInfo(val) {
  if (!val) return undefined;
  if (val instanceof Date && isFinite(val.getTime())) {
    // xlsx يبني الخلية بتوقيت الخادم المحلي (مكوّناتها المحلية = ساعة الإكسل). نثبّت تلك
    // الساعة كـ UTC — كالتاريخ النصي — كي لا يقع 00:06 من أول الشهر في الشهر السابق
    // بشرائح الشهر (UTC). على خادم بتوقيت UTC لا يتغيّر شيء.
    const Y = val.getFullYear(), d = val.getDate(), m = val.getMonth() + 1;
    const mk = (dd, mm) => new Date(Date.UTC(Y, mm - 1, dd, val.getHours(), val.getMinutes(), val.getSeconds()));
    if (d > 12 || d === m) return { date: mk(d, m), kind: 'date', ambiguous: false };
    return { date: mk(d, m), kind: 'date', ambiguous: true, swapped: mk(m, d) };
  }
  if (typeof val === 'string') {
    // dd/mm/yyyy مع وقت اختياري («12/11/2026 18:37»، «1/11/2026 2:05 PM») — كان الوقت
    // يُسقطه إلى new Date() الأمريكي (mm/dd) فيقلب التاريخ.
    const t = val.trim().match(/^(\d{1,2})[\/\-\.](\d{1,2})[\/\-\.](\d{4})(?:[ T]+(\d{1,2}):(\d{2})(?::(\d{2}))?\s*(am|pm|ص|م)?)?$/i);
    if (t) {
      let [, a, b, y, hh, mi, ss, ap] = t;
      a = Number(a); b = Number(b);
      let day = a, mon = b;
      if (a <= 12 && b > 12) { day = b; mon = a; } // لا يكون الشهر > 12
      if (mon < 1 || mon > 12 || day < 1 || day > 31) return undefined;
      let h = Number(hh || 0);
      if (ap && /pm|م/i.test(ap) && h < 12) h += 12;
      if (ap && /am|ص/i.test(ap) && h === 12) h = 0;
      const mk = (dd, mm) => new Date(Date.UTC(Number(y), mm - 1, dd, h, Number(mi || 0), Number(ss || 0)));
      const date = mk(day, mon);
      if (!isFinite(date.getTime())) return undefined;
      const ambiguous = day <= 12 && mon <= 12 && day !== mon;
      return { date, kind: 'text', ambiguous, swapped: ambiguous ? mk(mon, day) : undefined };
    }
  }
  const d = parseExcelDateLegacy(val);
  return d ? { date: d, ambiguous: false } : undefined;
}

function parseExcelDateLegacy(val) {
  if (!val) return undefined;
  if (val instanceof Date && isFinite(val.getTime())) return val;
  if (typeof val === 'number') {
    // Excel serial date number (days since 1900-01-01)
    const date = XLSX.SSF.parse_date_code(val);
    if (date) return new Date(Date.UTC(date.y, date.m - 1, date.d));
    return undefined;
  }
  if (typeof val === 'string') {
    const s = val.trim();
    if (!s) return undefined;
    // Try common formats: dd/mm/yyyy, mm/dd/yyyy, yyyy-mm-dd
    const parts = s.match(/^(\d{1,4})[\/\-\.](\d{1,2})[\/\-\.](\d{2,4})$/);
    if (parts) {
      const [, a, b, c] = parts;
      // If first part > 31, it's yyyy-mm-dd
      if (Number(a) > 31) {
        const d = new Date(`${a}-${String(b).padStart(2,'0')}-${String(c).padStart(2,'0')}`);
        return isFinite(d.getTime()) ? d : undefined;
      }
      // Otherwise assume dd/mm/yyyy (Iraqi default)
      const d = new Date(`${c}-${String(b).padStart(2,'0')}-${String(a).padStart(2,'0')}`);
      return isFinite(d.getTime()) ? d : undefined;
    }
    const d = new Date(s);
    return isFinite(d.getTime()) ? d : undefined;
  }
  return undefined;
}

/**
 * Headers that should NEVER be used as item/rep/area/etc. — status & notes columns.
 * If a header contains any of these patterns, it is excluded from partial matching.
 */
const EXCLUDED_HEADER_PATTERNS = [
  'حالة', 'ملاحظة', 'ملاحظات', 'رقم', 'كود', 'كود', 'رمز',
  'status', 'note', 'notes', 'remark', 'remarks', 'code', 'no.',
  'id', '#', 'serial', 'تسلسل', 'مسلسل',
];

/**
 * Returns true if this header looks like a status/notes/ID column that
 * should NOT be used as a data field via partial matching.
 */
function isExcludedHeader(header) {
  const lower = header.toLowerCase().trim();
  return EXCLUDED_HEADER_PATTERNS.some(p => lower.includes(p.toLowerCase()));
}

// ─── Matrix (Cross-tabular Pivot) Format ─────────────────────────────────────

/**
 * Column header patterns that indicate an "item info" column (not a pharmacy column).
 * Used by parseMatrixSheet to distinguish item-info columns from pharmacy-data columns.
 */
const ITEM_INFO_HEADER_PATTERNS = [
  // Item code / ID
  'item code', 'product code', 'drug code', 'code', 'sku', 'barcode',
  'كود الصنف', 'كود', 'رمز الصنف', 'رمز', 'رقم الصنف',
  // Item name
  'item name', 'item', 'product name', 'product', 'drug name', 'drug',
  'medicine name', 'medicine', 'brand name', 'brand',
  'اسم الصنف', 'اسم المادة', 'اسم الدواء', 'اسم المنتج',
  'صنف', 'مادة', 'دواء', 'منتج',
  // Price
  'unit price', 'price', 'cost', 'rate',
  'سعر الوحدة', 'سعر الوحده', 'سعر', 'السعر', 'الثمن', 'ثمن', 'التكلفة', 'تكلفة',
  // Currency
  'currency', 'عملة', 'العملة',
];

/**
 * Returns true if a header cell value matches known item-info column patterns.
 * Used to distinguish fixed item-info columns (code / name / price) from
 * dynamic pharmacy-quantity columns in a cross-tabular Excel matrix.
 */
function isItemInfoHeader(val) {
  const lower = String(val).toLowerCase().trim();
  return ITEM_INFO_HEADER_PATTERNS.some(p => lower === p || lower.includes(p));
}

/**
 * Returns true if a header cell looks like a grand-total / subtotal column.
 * Such columns must be excluded from the pharmacy-column map so their values
 * are never recorded as sales to a specific warehouse/pharmacy.
 */
function isTotalHeader(val) {
  const lower = String(val).toLowerCase().trim();
  return /مجموع|اجمالي|إجمالي|الاجمالي|الإجمالي|مجموع كلي|الكلي|grand.?total|total.?iraq|total.?all|sub.?total|subtotal|overall|sum/.test(lower);
}

/**
 * Try to extract a company name from an item code.
 * Example: "ALBALSAMIRAQIN/A"  →  "ALBALSAMIRAQIN"
 *          "DevaTurkeyN/A"     →  "DevaTurkey"
 * Returns empty string if no company can be inferred.
 */
function extractCompanyFromCode(code) {
  if (!code || isPlaceholderCompanyValue(code)) return '';
  // Take the leading alphabetic sequence before / - N _ or digit
  const match = String(code).match(/^([A-Za-z\u0600-\u06FF]+)/);
  const result = match ? match[1].trim() : '';
  return isPlaceholderCompanyValue(result) ? '' : result;
}

/**
 * Parse a cross-tabular (matrix / pivot) Excel sheet where:
 *
 *   Row 0  — Region names, typically in merged cells that each span several
 *             pharmacy columns.  Columns A-C (or however many item-info cols
 *             there are) are blank or have a fixed label in this row.
 *   Row 1  — Pharmacy / warehouse names.  The first few columns hold labels
 *             like "Item code", "Item", "Price".
 *   Row 2+ — Data rows: col 0 = item code, col 1 = item name, col 2 = price,
 *             remaining cols = quantity sold at each pharmacy.
 *
 * Returns an array of flat sale-record objects ready for entity resolution.
 */
function parseMatrixSheet(ws) {
  const ref = ws['!ref'];
  if (!ref) return [];

  const range  = XLSX.utils.decode_range(ref);
  const merges = ws['!merges'] || [];

  // Helper: read the raw value of a cell (r=row, c=col, both absolute 0-based)
  const cellVal = (r, c) => {
    const addr = XLSX.utils.encode_cell({ r, c });
    const cell = ws[addr];
    return cell !== undefined ? cell.v : '';
  };

  // ── Step 1: Build colRegionMap using merge ranges in row 0 ──────────────────
  // merged cell in row 0 → all its columns share the same region name
  const colRegionMap = {}; // absolute col index → region name string

  for (const merge of merges) {
    if (merge.s.r !== range.s.r) continue; // only row-0 merges
    const addr = XLSX.utils.encode_cell({ r: merge.s.r, c: merge.s.c });
    const cell = ws[addr];
    const regionName = cell ? String(cell.v || '').trim() : '';
    if (!regionName) continue;
    if (isTotalHeader(regionName)) continue; // skip total/sum merged headers
    for (let c = merge.s.c; c <= merge.e.c; c++) {
      colRegionMap[c] = regionName;
    }
  }

  // Also pick up unmerged single-cell region names in row 0 that are not item-info
  for (let c = range.s.c; c <= range.e.c; c++) {
    if (colRegionMap[c]) continue; // already set by a merge
    const val = String(cellVal(range.s.r, c) || '').trim();
    if (val && !isItemInfoHeader(val) && !isTotalHeader(val)) {
      colRegionMap[c] = val;
    }
  }

  // ── Step 2: Scan row 1 to identify item-info cols vs pharmacy cols ──────────
  const colPharmacyMap  = {}; // absolute col index → pharmacy name
  const itemInfoColsAbs = new Set();

  for (let c = range.s.c; c <= range.e.c; c++) {
    const val = String(cellVal(range.s.r + 1, c) || '').trim();
    if (!val) continue;

    if (isItemInfoHeader(val)) {
      itemInfoColsAbs.add(c);
    } else if (isTotalHeader(val)) {
      // Skip total/sum columns entirely — they are not pharmacies
    } else if (colRegionMap[c]) {
      // Has a region → pharmacy column
      colPharmacyMap[c] = val;
    }
  }

  // ── Step 3: Identify roles within item-info columns ────────────────────────
  let itemCodeCol = -1;
  let itemNameCol = -1;
  let priceCol    = -1;

  for (const c of itemInfoColsAbs) {
    const val = String(cellVal(range.s.r + 1, c) || '').trim().toLowerCase();
    if (val.match(/code|كود|رمز|رقم/)) {
      itemCodeCol = c;
    } else if (val.match(/price|سعر|ثمن|تكلفة|cost/)) {
      priceCol = c;
    } else if (val.match(/item|name|صنف|دواء|مادة|منتج|اسم/)) {
      itemNameCol = c;
    }
  }

  // Positional fallback: first 3 item-info cols → code, name, price
  if (itemCodeCol === -1 || itemNameCol === -1 || priceCol === -1) {
    const sorted = [...itemInfoColsAbs].sort((a, b) => a - b);
    if (itemCodeCol === -1 && sorted.length >= 1) itemCodeCol = sorted[0];
    if (itemNameCol === -1 && sorted.length >= 2) itemNameCol = sorted[1];
    if (priceCol    === -1 && sorted.length >= 3) priceCol    = sorted[2];
  }

  // Last-resort fallback: if NO item-info cols were detected at all,
  // assume first 3 absolute columns are code / name / price
  if (itemInfoColsAbs.size === 0) {
    itemCodeCol = range.s.c;
    itemNameCol = range.s.c + 1;
    priceCol    = range.s.c + 2;
  }

  // ── Step 4: Parse data rows (row 2 onwards) ────────────────────────────────
  const flatRows = [];

  for (let r = range.s.r + 2; r <= range.e.r; r++) {
    const itemName = itemNameCol >= 0 ? String(cellVal(r, itemNameCol) || '').trim() : '';
    if (!itemName) continue; // skip blank rows
    if (isTotalHeader(itemName)) continue; // skip grand-total / subtotal rows

    const itemCode = itemCodeCol >= 0 ? String(cellVal(r, itemCodeCol) || '').trim() : '';
    const price    = priceCol    >= 0 ? parseNumeric(cellVal(r, priceCol)) : 0;

    // Build a raw-row snapshot for audit logging
    const rawRow = {};
    for (let c = range.s.c; c <= range.e.c; c++) {
      const v = cellVal(r, c);
      if (v !== '' && v !== undefined) rawRow[c] = v;
    }

    // Iterate all pharmacy columns for this item row
    for (const [colStr, pharmacyName] of Object.entries(colPharmacyMap)) {
      const c   = parseInt(colStr, 10);
      const qty = parseNumeric(cellVal(r, c));
      if (qty <= 0) continue; // no sale at this pharmacy

      const regionName = colRegionMap[c] || 'غير محدد';
      const totalVal   = price > 0 ? qty * price : qty;

      flatRows.push({
        repName:    'غير محدد',
        area:       regionName,
        item:       itemName,
        company:    extractCompanyFromCode(itemCode) || undefined,
        quantity:   qty,
        totalValue: totalVal,
        customer:   pharmacyName,
        date:       undefined,
        rawData:    JSON.stringify(rawRow),
      });
    }
  }

  console.log(`[matrix] Parsed ${flatRows.length} sale records from matrix sheet.`,
    `Regions: [${[...new Set(Object.values(colRegionMap))].join(', ')}]`,
    `Pharmacies: ${Object.keys(colPharmacyMap).length}`,
  );

  return flatRows;
}

// ─── ميركاتو: ملفات تطبيق الطلبيات عبر المذاخر العامة ────────────────────────
// نوعا ملفات المبيعات مختلفان جوهرياً:
//   • ملف سستم المكتب العلمي — طلبيات مباشرة من المكتب/الشركة بلا مذاخر،
//     و«اسم المندوب» فيه مندوب تجاري.
//   • ملف ميركاتو — المندوب العلمي يرسل الطلبية إلى مذخر عام يجهّزها، و«اسم
//     المندوب» فيه هو المندوب العلمي نفسه.
//
// ولملف ميركاتو معانٍ مختلفة لنفس الترويسات، فالمطابقة العامة تُخطئ فيه ثلاث
// مرات (تحقّق فعلي على ملف إنتاج):
//   «الصنف» → يُقرأ كمادة فتصير كل الأدوية باسم الشركة (Deva…)
//   «اسم الشركة» → يُقرأ كشركة وهو في الحقيقة اسم الصيدلية
//   «اسم المذخر» → يُقرأ كزبون وهو المذخر المجهِّز لا المشتري
// لذلك نكتشفه بتوقيع أعمدته ونفرض عليه خريطة صريحة.
const _mNorm = s => String(s ?? '').toLowerCase().trim()
  .replace(/[أإآٱ]/g, 'ا').replace(/ة/g, 'ه').replace(/ى/g, 'ي')
  .replace(/ـ/g, '').replace(/[ً-ٟ]/g, '').replace(/\s+/g, ' ');
/** هل تحتوي الترويسة كل هذه الأجزاء (بعد التطبيع)؟ */
const _mHas = (header, ...parts) => {
  const h = _mNorm(header);
  return parts.every(p => h.includes(_mNorm(p)));
};

/**
 * توقيع ملف ميركاتو: عمود «اسم المذخر» + (عمود «رقم طلبية المذخر» أو عمود
 * «اسم المادة بالمكتب») معاً. وجود «اسم المذخر» وحده لا يكفي — فهو alias زبون
 * في ملفات أخرى.
 *
 * بعض تصديرات ميركاتو (مثل تقرير بلا عمود رقم طلبية) لا تحمل «رقم طلبية
 * المذخر» فكانت تفلت من الاكتشاف فتُقرأ بالمطابقة العامة، التي تُخطئ حصراً في
 * حقل الايتم: exact-match tier في resolveColumns تلتقط «الصنف» (alias صريح
 * في قائمة الايتم) قبل الوصول لـ partial-match الذي كان سيفضّل «اسم المادة
 * بالمكتب» — فتتحوّل أسماء الشركات (Deva/ALBALSAM…) لايتمات جديدة في طابور
 * المراجعة. «اسم المادة بالمكتب» توقيع فريد بما يكفي (عبارة "بالمكتب" غير
 * موجودة في أي ترويسة أخرى بالتطبيق) فنعتمده كبديل لعمود رقم الطلبية.
 */
export function detectMercatoFormat(headers) {
  const hasWarehouse     = headers.some(h => _mHas(h, 'اسم', 'مذخر'));
  const hasOrderNum      = headers.some(h => _mHas(h, 'رقم', 'طلبيه', 'مذخر'));
  const hasOfficeItemCol = headers.some(h => _mHas(h, 'ماده', 'بالمكتب'));
  return hasWarehouse && (hasOrderNum || hasOfficeItemCol);
}

/**
 * خريطة أعمدة ميركاتو الصريحة. تُرجع الحقول التي عُثر عليها فقط، فما لم يُعثر
 * عليه يبقى على نتيجة المطابقة العامة.
 */
export function mercatoColumnMap(headers) {
  const pick = pred => headers.find(pred);
  const map = {};
  const set = (field, col) => { if (col) map[field] = col; };

  set('repName',    pick(h => _mHas(h, 'مندوب')));
  set('area',       pick(h => _mHas(h, 'منطق')));
  set('province',   pick(h => _mHas(h, 'مدين')));
  // «اسم المادة بالمكتب» — نستبعد «حالة المادة بطلبية المذخر» (تحوي «المادة» أيضاً)
  set('item',       pick(h => _mHas(h, 'ماده') && !_mHas(h, 'حال') && !_mHas(h, 'رقم')));
  // «الصنف» في ميركاتو = الشركة المصنّعة (Deva / HUMANIS)
  set('company',    pick(h => ['الصنف', 'صنف'].includes(_mNorm(h))));
  // «اسم الشركة» في ميركاتو = الصيدلية المشترية (الزبون)
  set('customer',   pick(h => _mHas(h, 'شرك') && !_mHas(h, 'مذخر')));
  set('quantity',   pick(h => _mHas(h, 'كميه') && !_mHas(h, 'بونص')));
  set('unitPrice',  pick(h => ['السعر', 'سعر'].includes(_mNorm(h))));
  set('totalValue', pick(h => _mHas(h, 'مجموع')));
  set('date',       pick(h => _mHas(h, 'بتاريخ') || ['التاريخ', 'تاريخ'].includes(_mNorm(h))));
  // الحقول التالية لا تُقرأ في مسار المبيعات العادي (لا حقل يطلبها) — أُضيفت
  // خصيصاً لرصيد المذاخر (stock-ledger.service.js) الذي يحتاج حالة الطلبية/المادة
  // لتقرير هل الصف مبيع فعلي يُخصم من الستوك، ورقم الطلبية لمنع تكرار احتسابها
  // عند إعادة رفع نفس الملف. لا تأثير على هذا المسار.
  set('orderNumber', pick(h => _mHas(h, 'رقم', 'طلبيه', 'مذخر'))); // نفس معيار hasOrderNum في detectMercatoFormat
  set('orderStatus', pick(h => _mHas(h, 'حاله', 'طلبيه') && !_mHas(h, 'ماده'))); // «حالة طلبية المذخر» — تُستبعد «حالة المادة بطلبية المذخر»
  set('itemStatus',  pick(h => _mHas(h, 'حاله', 'ماده'))); // «حالة المادة بطلبية المذخر»
  set('bonusQty',    pick(h => _mHas(h, 'كميه') && _mHas(h, 'بونص'))); // «كمية البونص»
  return map;
}

/**
 * Resolve column headers from the Excel file against known aliases.
 * @param {string[]} headers   - Actual Excel column headers
 * @param {object}   overrides - Manual overrides from request
 */
// أعضاء قائمة الايتم المذكورون في تعليق COLUMN_ALIASES.item أعلاه كـ"احتياط أخير
// للملفات التي لا تحمل غيرهم" — لكن مرحلتي المطابقة أدناه (تام ثم جزئي) كانتا
// مستقلتين، فعمود اسمه حرفياً "الصنف" كان يفوز بالمطابقة التامة قبل أن تصل
// الدالة أصلاً لمرحلة المطابقة الجزئية التي كانت ستُفضّل "اسم المادة" — فتتحوّل
// أسماء الشركات في ملفات كهذه لايتمات جديدة في طابور المراجعة. حل: هذه الأسماء
// تُستبعد من كل المراحل ولا تُجرَّب إلا إن فشلت بقية القائمة تماماً (تام وجزئي).
// «اسم الصنف» أيضاً — نفس الالتباس، وبلا استبعاده كانت مطابقة "يحوي" العكسية
// (alias.includes(header)) تجعل عموداً اسمه حرفياً "الصنف" وحده يطابق alias
// "اسم الصنف" (لأنها تحويه) فيتسلل نفس الخطأ من باب خلفي رغم استبعاد "الصنف" أعلاه.
const AMBIGUOUS_ALIASES = {
  item: new Set(['صنف', 'الصنف', 'اسم الصنف']),
};

export function resolveColumns(headers, overrides) {
  const result = {};
  const lowerHeaders = headers.map(h => String(h).toLowerCase().trim());

  const resolveField = (aliasList) => {
    // 1. Exact alias match (no exclusions — if user named it exactly, use it)
    const exactMatch = aliasList.find(alias =>
      lowerHeaders.includes(alias.toLowerCase())
    );
    if (exactMatch) return headers[lowerHeaders.indexOf(exactMatch.toLowerCase())];
    // 2. Partial / contains match — skip headers that look like status/notes/ID columns
    const partialIdx = lowerHeaders.findIndex((h, idx) => {
      if (isExcludedHeader(headers[idx])) return false; // skip status/notes columns
      return aliasList.some(alias => h.includes(alias.toLowerCase()) || alias.toLowerCase().includes(h));
    });
    return partialIdx !== -1 ? headers[partialIdx] : null;
  };

  for (const [field, aliases] of Object.entries(COLUMN_ALIASES)) {
    // 1. Manual override takes priority
    if (overrides[field] && headers.includes(overrides[field])) {
      result[field] = overrides[field];
      continue;
    }
    const ambiguous = AMBIGUOUS_ALIASES[field];
    const specificAliases = ambiguous ? aliases.filter(a => !ambiguous.has(a)) : aliases;
    // 2-3. Try every non-ambiguous alias first (exact, then partial); only if
    // none of them match anything do we fall back to the ambiguous ones.
    result[field] = resolveField(specificAliases)
      ?? (ambiguous ? resolveField(aliases) : null)
      // 4. Final fallback: use the field name itself (may be undefined in the row)
      ?? field;
  }
  return result;
}

/**
 * Count how many known fields a candidate header row resolves to an ACTUAL
 * column (not the resolveColumns() fallback, which just returns the field name).
 * Higher score = more likely to be the real header row.
 */
function scoreHeaderRow(cells, overrides) {
  const cm = resolveColumns(cells, overrides);
  let score = 0;
  for (const [field, col] of Object.entries(cm)) {
    if (col && col !== field && cells.includes(col)) score++;
  }
  return score;
}

/**
 * Find the real header row in a worksheet.
 *
 * Many exported reports start with title/metadata rows (e.g. a
 * "From :01/07/2026 To :31/07/2026" banner, a "الكل" filter line) BEFORE the
 * actual column headers. sheet_to_json() treats the very first row as headers,
 * so those files parse as __EMPTY / __EMPTY_1 columns and every row fails.
 *
 * We scan the first rows as arrays, score each as a potential header row via the
 * column aliases, and return the 0-indexed sheet row with the best score. When no
 * row scores high enough we fall back to the sheet's first row (legacy behavior),
 * so normal files (headers on row 0) are unaffected.
 *
 * @returns {number} absolute sheet row index to pass as sheet_to_json `range`
 */
export function detectHeaderRow(ws, overrides = {}) {
  if (!ws || !ws['!ref']) return 0;
  let range;
  try { range = XLSX.utils.decode_range(ws['!ref']); } catch { return 0; }
  const startRow = range.s.r;
  const aoa = XLSX.utils.sheet_to_json(ws, { header: 1, defval: '', blankrows: true });
  const LOOK = Math.min(aoa.length, 25); // real headers appear near the top
  const MIN_SCORE = 3;                   // need at least this many matched fields to trust detection

  let bestIdx = 0, bestScore = -1;
  for (let i = 0; i < LOOK; i++) {
    const cells = (aoa[i] || []).map(c => String(c ?? '').trim()).filter(Boolean);
    if (cells.length < 3) continue;      // header rows span several columns
    const score = scoreHeaderRow(cells, overrides);
    if (score > bestScore) { bestScore = score; bestIdx = i; }
  }

  if (bestScore < MIN_SCORE) return startRow; // not confident → first row (legacy)
  return startRow + bestIdx;
}

/**
 * Resolve a list of entity names to their DB IDs, creating missing ones.
 * Returns a { name → id } map.
 * @param {string[]} names
 * @param {Function} upsertFn
 */
/**
 * خريطة: اسم المنطقة ← معرّف المحافظة، مبنية من صفوف الملف.
 *
 * تصويت بالأغلبية لأن نفس المنطقة قد ترد بمحافظات مختلفة داخل الملف الواحد
 * (خطأ إدخال، أو اسم منطقة متكرر بين محافظتين). نأخذ الأكثر تكراراً بدل أول
 * صف يصادفنا، فلا يقرّر صفٌّ شاذّ محافظةَ المنطقة كلها.
 *
 * @returns {Promise<Record<string, number>>} فارغة إن لم يحمل الملف عمود محافظة
 */
async function buildAreaProvinceMap(validRows) {
  const withProvince = validRows.filter(r => r.province);
  if (withProvince.length === 0) return {};

  const provinces = await prisma.province.findMany();
  if (provinces.length === 0) return {};
  const lookup = buildProvinceLookup(provinces);

  const votes = new Map(); // areaName -> Map(provinceId -> count)
  const unmatched = new Set();
  for (const r of withProvince) {
    const p = matchProvinceName(r.province, lookup);
    if (!p) { unmatched.add(r.province); continue; }
    if (!votes.has(r.area)) votes.set(r.area, new Map());
    const m = votes.get(r.area);
    m.set(p.id, (m.get(p.id) || 0) + 1);
  }

  if (unmatched.size > 0) {
    console.warn('[upload] محافظات غير معروفة (تُتجاهل):', [...unmatched].join(', '));
  }

  const out = {};
  for (const [areaName, m] of votes) {
    let bestId = null, bestCount = -1;
    for (const [pid, count] of m) if (count > bestCount) { bestId = pid; bestCount = count; }
    if (bestId != null) out[areaName] = bestId;
  }
  return out;
}

// Runs `fn` over `items` with at most `limit` in flight at once — unbounded
// Promise.all over hundreds of unique names (one Postgres round-trip each)
// starves the connection pool (connection_limit=3 on the small VPS) and
// times out with "Timed out fetching a new connection from the pool".
async function mapWithConcurrency(items, limit, fn) {
  const results = new Array(items.length);
  let next = 0;
  async function worker() {
    while (next < items.length) {
      const i = next++;
      results[i] = await fn(items[i], i);
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return results;
}

async function resolveEntities(names, upsertFn) {
  const entries = await mapWithConcurrency(names, 3, async name => [name, (await upsertFn(name)).id]);
  return Object.fromEntries(entries);
}

/**
 * Find or create a MedicalRepresentative by name.
 * Auto-creates a placeholder rep if none exists.
 */
async function findOrCreateRep(name, userId) {
  const existing = await findRepByName(name, userId);
  if (existing) return existing;
  return prisma.medicalRepresentative.create({ data: { name, userId } });
}

// ═══════════════════════════════════════════════════════════════════════════
// Manual / invoice-image sales entry
// Sales that come as warehouse (مذخر) invoices and never appear in the uploaded
// Excel files. Two entry paths (image → AI extract, or manual typing) both end
// up as reviewed flat rows that get persisted as Sale records — either merged
// into an existing UploadedFile or into a new one — reusing the same entity
// resolution + auto-assign logic as the Excel upload (without touching
// _finishProcessing).
// ═══════════════════════════════════════════════════════════════════════════

export const INVOICE_PROMPT = `أنت خبير في قراءة فواتير مذاخر الأدوية العراقية واستخراج بياناتها.
الصورة المرفقة فاتورة بيع من مذخر أدوية (البائع) إلى صيدلية/زبون (المشتري). نماذج الفواتير تختلف
من مذخر لآخر (ترتيب الأعمدة، المسميات، وقد يكون الخط مطبوعاً أو يدوياً) — افهم *معنى* الحقول لا مواضعها.

استخرج التالي:
• من ترويسة الفاتورة (تنطبق على كل أصناف هذه الفاتورة): اسم المذخر (البائع، غالباً بأعلى الفاتورة مع الشعار)،
  رقم الفاتورة، التاريخ، اسم الصيدلية/الزبون المشتري، ومنطقة الصيدلية.
• لكل صنف (سطر) في جدول الفاتورة: اسم المادة/الدواء، الشركة المصنّعة، الكمية،
  سعر الوحدة (الإفرادي/المفرد)، السعر الكلي للسطر، والبونص = الكمية المجانية. **افحص رؤوس أعمدة الجدول كلها:**
  إن وُجد عمود اسمه «كمية مجانية» أو «مجاني» أو «البونص» أو «بونص» أو «هدية» أو «free» أو «bonus» فقيمته في كل سطر هي bonus
  (لا تتركه 0 وفيه رقم).

أعِد **مصفوفة JSON فقط** (JSON array) — بلا أي نص أو شرح قبلها أو بعدها — كل عنصر يمثّل صنفاً واحداً
بهذا الشكل بالضبط:
[
  {
    "item": "اسم المادة كاملاً",
    "company": "الشركة المصنّعة أو null",
    "quantity": 10,
    "unitPrice": 9900,
    "total": 99000,
    "bonus": 0,
    "priceShown": true,
    "pharmacy": "اسم الصيدلية فقط",
    "warehouse": "اسم المذخر",
    "area": "منطقة الصيدلية أو null",
    "warehouseAddress": "عنوان المذخر المطبوع في ترويسته أو null",
    "date": "2026-08-19",
    "invoiceNumber": "22287",
    "box": [ymin, xmin, ymax, xmax],
    "box_customer": [ymin, xmin, ymax, xmax],
    "box_header": [ymin, xmin, ymax, xmax]
  }
]

قواعد صارمة:
- **مواضع المناطق (box):** لكل صنف أضف ثلاثة مستطيلات تحيط بـ**مناطق واسعة** في الصورة (تحديد المنطقة الأوسع أدقّ بكثير من الحقل المفرد الصغير):
  • "box" = **سطر هذا الصنف كاملاً** في جدول الفاتورة (من اسم المادة حتى آخر أسعاره).
  • "box_customer" = **كتلة الزبون كاملة** (اسم الصيدلية والمنطقة).
  • "box_header" = **كتلة ترويسة الفاتورة كاملة** التي تضمّ اسم المذخر ورقم الفاتورة والتاريخ معاً.
  كل مستطيل أربعة أعداد صحيحة **بمقياس 0 إلى 1000** بالترتيب [ymin, xmin, ymax, xmax] (y من الأعلى للأسفل، x من اليسار لليمين). اجعل المستطيل يحيط بالمنطقة/الكتلة **كاملةً بسخاء** (لا بحقل مفرد ضيّق). إن تعذّر تحديد موضعٍ اجعله null. تُستخدم لتكبير الصورة على كل منطقة عند المراجعة.
- **اسم المادة (item):** انسخه كاملاً كما هو مكتوب في الفاتورة بلا اختصار أو حذف (الاسم + التركيز + الشكل، مثل "DEVA … 457MG SYRUP").
- **اسم الصيدلية (pharmacy):** الاسم الفعلي فقط، بلا أي بادئة أو لقب قبله مثل: "ص"، "ص."، "صيدلية"، "الصيدلية"، "صيدليه"، "زبون"، "الزبون"، "عميل"، "العميل"، "اسم"، "الاسم"، "د"، "دكتور"، ولا عنوان الحقل الإنجليزي "Client name" أو "Customer" (في «Client name : صيدلية ‹اسم›» يكون pharmacy = ‹اسم› فقط)، وبلا المنطقة (انظر القاعدة التالية).
- **الصورة قد تكون مائلة أو مُدارة 90° أو مقلوبة** — اقرأ النص باتجاهه الصحيح.
- **أين تجد اسم الصيدلية:** يأتي عادةً بعد عنوان حقل مثل: «اسم الزبون»، «الزبون»، «السيد»، «السادة»، «حضرة»، «الاسم»، «الصيدلية»، «صيدلية»، «ص»، «العميل»، «اسم العميل»، «المشتري» (شكله: «السيد : صيدلية ‹اسم›/ ‹منطقة›» ⇒ pharmacy=‹اسم›، area=‹منطقة›) — وقد يُكتب **بلا أي عنوان**. العنوان نفسه ليس جزءاً من الاسم. احذر: «اسم المندوب»، «المندوب»، «الكاشير»، «المجهز»، «منظم الفاتورة»، «السائق» حقول أشخاص من طرف المذخر — **ليست** الصيدلية.
- **أين تجد المنطقة:** بعد عنوان مثل «المنطقة»، «منطقة»، «الزون»، «الموقع»، «المكان»، «المحلة»، «العنوان» — أو **بعد اسم الصيدلية مباشرةً** مفصولة بشرطة «-» أو «/» أو فاصلة أو نقطتين «:»، وأحياناً **بلا فاصل** («‹اسم› ‹منطقة›»). إن كان العنوان «محافظة - حي» فالمنطقة هي **الحيّ** لا المحافظة. انسخ اسم المنطقة كما هو مكتوب ولا تترجمه.
- **فصل الصيدلية عن المنطقة:** كثيراً ما يُكتب اسم الصيدلية والمنطقة معاً في خانة الزبون مفصولين بشرطة «-» أو فاصلة، بالشكل «‹اسم› - ‹منطقة›». الجزء الأول هو اسم الصيدلية (pharmacy)، والجزء الأخير بعد الشرطة هو المنطقة (area). ضع كلاً في حقله المناسب ولا تدمجهما في حقل واحد.
- **سطر الزبون في نماذج «طلبية المكاتب»:** كثير من مذاخر العراق لا تضع للزبون خانةً مُعنونة، بل تكتبه **سطراً واحداً في أعلى الورقة** — غالباً فوق الباركود وفوق اسم المذخر الكبير. يبدأ بـ«ص» أو «صيدلية»، ثم اسم الصيدلية، ثم فاصل (شرطة «-» أو «ـ» أو «/»)، ثم المنطقة، وقد ينتهي بـ«م» متبوعاً باسم المندوب. شكله: «ص ‹اسم› ـ ‹منطقة› م ‹مندوب›» ⇒ pharmacy = ‹اسم›، area = ‹منطقة›، و‹مندوب› **يُهمَل ولا يُوضَع في أي من الحقلين**. ابحث عن هذا السطر دائماً قبل أن تُعيد pharmacy فارغاً، ولا تخلط بينه وبين اسم المذخر الذي يظهر بخط كبير مع الشعار.
- **المنطقة (area):** منطقة **الصيدلية المشترية** فقط — تأتي عادةً في خانة خاصة أو مباشرةً بعد اسم الصيدلية (بعد الشرطة). لا تضع فيها عنوان المذخر، ولا اسم الشعبة/المندوب، ولا أي نص من ترويسة البائع.
- **خانة «المنطقة» المُعنونة تتقدّم على كل شيء:** إن وُجد في كتلة الزبون حقل عنوانه «المنطقة» أو «منطقة» فقيمته هي area حرفياً، حتى لو ظهر اسم حيّ آخر في مكان غيره من الورقة.
- **عنوان المذخر (warehouseAddress):** المذخر يطبع عنوانه في ترويسته قرب اسمه وشعاره وأرقام هواتفه («الإدارة»، «كول سنتر»)، غالباً بالشكل «‹محافظة› - ‹حي› - ‹شارع›». انسخه في warehouseAddress — وهذا العنوان **ليس** منطقة الصيدلية أبداً ولا يوضع في area.
- المذخر (warehouse) هو البائع أعلى الفاتورة، والصيدلية (pharmacy) هي المشتري — لا تخلط بينهما. **اسم المذخر/الشعار (حتى لو كان لاتينياً مثل «Aspirin Drug store») لا يوضع أبداً في pharmacy.**
- **البونص (bonus) = عدد القطع المجانية** المُجهَّزة مع الصنف بلا سعر. يظهر بأحد الأشكال:
  • عمود مستقل بعنوان مثل «كمية مجانية»، «مجاني»، «البونص»، «بونص»، «هدية»، «free»، «bonus» ⇒ قيمته في bonus.
  • داخل خانة الكمية بصيغة «10+2» أو «10 + 2» ⇒ quantity = 10، bonus = 2.
  • **سطر مستقل لنفس المادة** سعره صفر أو فارغ (بعد سطرها المدفوع) ⇒ أضف كميته إلى bonus سطرها المدفوع **ولا تُعِده صفاً منفصلاً**.
  لا تضع البونص في quantity، ولا تحسب السعر الكلي عليه. إن لم يوجد فاجعله 0.
- **priceShown:** هل خانة السعر أو المبلغ **مطبوعة فعلاً بأرقام** في هذا السطر من الصورة؟ إن كانت الخانتان فارغتين فـ priceShown = false و unitPrice = null و total = null —
  **ممنوع** أن تنسخ سعر سطر آخر أو تحسب المبلغ بنفسك لسطر لا سعر فيه. هذا السطر غالباً سطر البونص.
- **لا تحذف ولا تدمج الأسطر المتكرّرة:** إن تكرّرت نفس المادة في سطرين (الثاني بلا سعر = بونص) فأعِد السطرين كما هما كلاً بصفّه.
- انتبه: المبالغ قد تُكتب بفاصل آلاف شكله «'» أو «.» أو «,» («76'800» = 76800، «7'680» = 7680).
- كرّر قيم الترويسة (warehouse, pharmacy, invoiceNumber, date, area) في كل صف من هذه الفاتورة.
- الأرقام أرقام حقيقية بلا فواصل آلاف ولا رموز عملة (مثال: 99000 وليس "99,000").
- إن لم تجد قيمة حقلٍ فاجعلها null — لا تختلق ولا تخمّن قيماً.
- التاريخ بصيغة YYYY-MM-DD إن أمكن، وإلا كما هو مكتوب.
- إن كانت الصورة غير واضحة أو ليست فاتورة، أعِد مصفوفة فارغة [].`;

// Common prefixes/titles that get typed before a pharmacy/customer name on
// Iraqi invoices. We strip them so the stored customer is the clean name.
// العناوين الإنجليزية («Client name :»، «Customer :») تُطبع في فواتير مذاخر ثنائية اللغة.
const PHARMACY_PREFIX_RE = /^\s*((?:client|customer)\s*name|client|customer|name|اسم\s+الزبون|السيد|السادة|الساده|حضرة|ص\.?|صيدلية|الصيدلية|صيدليه|الصيدليه|زبون|الزبون|عميل|العميل|اسم|الاسم|د\.?|دكتور|dr\.?)(?:\s*[:：]\s*|\s+)/i;
export function cleanPharmacyName(name) {
  let s = String(name ?? '').trim();
  // Strip repeatedly in case of stacked prefixes (e.g. "اسم الزبون ...")
  // ويُسقَط بينها أي فاصل طرفي: تُكتب خانة الزبون كثيراً «ص / ماء الرسيل / سيدية»،
  // فبعد إسقاط «ص» يبقى «/ ماء الرسيل» بشرطة مائلة مُعلّقة في أول الاسم.
  for (let i = 0; i < 4; i++) {
    const before = s;
    s = s.replace(PHARMACY_PREFIX_RE, '').trim();
    s = s.replace(/^[/\-\u2013،,.|]+/, '').trim().replace(/[/\-\u2013،,|]+$/, '').trim();
    if (s === before) break;
  }
  return s;
}

// Invoices often write "pharmacy name - area" in one customer field, e.g.
// "اروى علي احمد - التاجي". Split on the LAST " - " (or " / "): the tail is the
// area, the head is the pharmacy. The tail wins over a mis-read area because the
// invoice puts the area right after the pharmacy name.
export function splitPharmacyArea(pharmacy, area) {
  // «ـ» (تطويل) تُستعمل في فواتير المذاخر كشرطة فاصلة: «نديم عدنان ـ الطارمية».
  // تُحوَّل إلى شرطة عادية **فقط حين تكون محاطة بمسافات** — التطويل داخل الكلمة
  // زخرفة لا فاصل، وتقسيمُه كان سيشطر أسماء الأدوية («دافـلون»).
  const dashed = String(pharmacy ?? '').replace(/\s+\u0640+\s+/g, ' - ')
    // لاحقة المندوب تُسقَط من **المدخل** لا من الناتج: في «محمد فارس محسن -
    // حي المستنصرية م محمد علي» تجعل اللاحقةُ الذيلَ خمس كلمات فيتجاوز حدّ
    // الأربع أدناه، فلا ينفصل شيء ويدخل السطر كلّه في خانة الصيدلية.
    .replace(/\s+م(?:\s+[^\s\d]{2,}){1,3}\s*$/, '')
    .trim();
  let ph = cleanPharmacyName(dashed);
  let ar = String(area ?? '').trim();
  // «الحرية ص. العترة»: سطر المنطقة دُمج قبل سطر الصيدلية (طلبيات الكروبات تكتب
  // المنطقة سطراً مستقلاً فوق «ص …»). «ص» منفردة بعد كلمة = بداية اسم الصيدلية،
  // وما قبلها منطقة. «ص» يجب أن تتبعها مسافة أو نقطة كي لا تُقصّ «صباح».
  const emb = ph.match(/^([^\d/\-–]+?)\s+(?:صيدلي[ةه]|ص)(?:\s*[.:]\s*|\s+)(\S.*)$/);
  if (emb && emb[1].trim().split(/\s+/).length <= 4) {
    ph = cleanPharmacyName(emb[2]);
    ar = emb[1].trim(); // نفس قاعدة الذيل أدناه: منطقة سطر الزبون أوثق من خانة الموديل
  }
  const m = ph.match(/^(.*\S)\s*[-\/–]\s*(\S.*)$/); // last " - " or " / " separator
  if (m) {
    const head = m[1].trim();
    const tail = m[2].trim();
    // Only split when the tail looks like a short area label (not part of a long name)
    if (head && tail && tail.split(/\s+/).length <= 4) {
      ph = head;
      ar = tail; // pharmacy-line area is the reliable one
    }
  }
  // لاحقة المندوب في سطر الزبون: «الطارمية م بشار» ⇒ المنطقة «الطارمية».
  // «م» هنا اختصار «مندوب»، ويتبعها اسم من كلمة إلى ثلاث («م محمد عباس»).
  // الشرط يستثني الأرقام عمداً كي تبقى منطقة حقيقية مثل «حي الجامعة م 304»
  // سليمة، حيث «م» هناك اختصار «محلّة» لا «مندوب».
  ar = ar.replace(/\s+م(?:\s+[^\s\d]{2,}){1,3}\s*$/, '').trim();

  return { pharmacy: ph, area: ar };
}

/**
 * هل «المنطقة» المقروءة هي في الحقيقة عنوان المذخر (البائع) من ترويسته؟
 * حدث فعلاً (2026-10-16): فاتورة «مذخر بوابة عشتار» عنوانه «بغداد - نفق الشرطة -
 * حي حطين» وخانة الزبون «المنطقة: الدورة» — قُرئت المنطقة «بغداد - نفق الشرطة»
 * فضاع الحيّ الحقيقي وتعذّر تخمين المندوب. منطقة تطابق جزءاً من عنوان المذخر
 * تُرمى، وتبقى الخانة فارغة لتُملأ من سيرفي الصيدلية أو يملأها المراجِع.
 */
export function isWarehouseAddressArea(area, warehouseAddress) {
  const key = (s) => normalizeItemKey(String(s ?? '')).replace(/\s+/g, ' ').trim();
  const a = key(area), w = key(warehouseAddress);
  if (!a || !w) return false;
  if (a === w) return true;
  // منطقة من كلمة واحدة («الدورة») تبقى ولو ورد اسمها في عنوان المذخر — المذخر
  // والصيدلية قد يكونان في الحيّ نفسه. يُرمى فقط ما يبدو **عنواناً منسوخاً**:
  // جزءان فأكثر بفاصل («بغداد - نفق الشرطة») كلّها موجودة في عنوان المذخر.
  const parts = String(area).split(/[-/،,–]/).map(key).filter(x => x.length >= 2);
  return parts.length >= 2 && parts.every(x => w.includes(x));
}

/** Validate a Gemini bounding box → [ymin, xmin, ymax, xmax] in 0-1000, or null. */
export function normalizeBox(b) {
  if (!Array.isArray(b) || b.length !== 4) return null;
  const n = b.map(Number);
  if (n.some(v => !isFinite(v))) return null;
  return n;
}

/** Parse Gemini's reply into an array of invoice rows (mirrors analyzeSurveyEntriesBatched). */
export function parseInvoiceJson(raw) {
  if (!raw) return [];
  let cleaned = String(raw).replace(/```json\s*/gi, '').replace(/```\s*/g, '').trim();
  const match = cleaned.match(/\[[\s\S]*\]/); // first [...] block if wrapped in prose
  if (match) cleaned = match[0];
  let arr;
  try { arr = JSON.parse(cleaned); } catch { return []; }
  if (!Array.isArray(arr)) return [];
  return arr.filter(r => r && typeof r === 'object');
}

// ─── نداء ثانٍ مركَّز: سطر الزبون وحده ──────────────────────────────────────
// سطر الزبون في «طلبية المكاتب» سطرٌ صغير باهت أعلى الورقة فوق الباركود، بلا
// عنوان حقل. قياساً على فواتير حقيقية: البرومبت الكامل يُعيده فارغاً باستمرار
// مهما شُدِّدت قاعدته — فهو تفصيل صغير وسط تعليمات كثيرة. النداء المركَّز يقرأه
// بموثوقية، ولا يُستدعى إلا حين تفشل القراءة الأولى، فكلفته صفر في الحالة
// الطبيعية.
const buildCustomerLinePrompt = (warehouse) => `هذه صورة فاتورة/«طلبية مكاتب» من مذخر أدوية عراقي.

**تنبيه:** الصورة قد تكون مُلتقَطة مائلةً أو مُدارة 90° أو مقلوبة — اقرأ النص باتجاهه الصحيح أياً كان دوران الورقة.

مهمتك **قراءة سطر واحد فقط** من **هذه الصورة بالذات**: سطر الزبون (الصيدلية المشترية). ‹اسم› و‹منطقة› أدناه رموز لمكان القيمة لا قيم حقيقية — **اكتب ما تراه في الصورة حرفياً**. للسطر أشكال:
1) حقل مُعنون في ترويسة الفاتورة بعد «اسم الزبون» أو «الزبون» أو «الاسم» أو «الصيدلية» أو «العميل»، شكله: «اسم الزبون : ‹اسم› - ‹منطقة›». (حقل «العنوان» المجاور قد يحمل المنطقة أيضاً بالشكل «‹محافظة› - ‹منطقة›».)
2) حقل بعد «السيد» أو «السادة» أو «حضرة» (وقد يتبعه «المحترم»)، شكله: «السيد : صيدلية ‹اسم›/ ‹منطقة›» — ما قبل «/» اسم الصيدلية وما بعدها المنطقة.
3) سطر بلا عنوان في **أعلى الورقة**، فوق الباركود وفوق اسم المذخر الكبير، بخط صغير وربما على خلفية رمادية فاتحة. شكله:
«ص ‹اسم› ـ ‹منطقة› م ‹مندوب›»
«اسم المندوب» و«الكاشير» و«المجهز» و«منظم الفاتورة» أشخاص من طرف المذخر — ليسوا الزبون ولا المنطقة.

انظر إلى أعلى الصورة بتمعّن واقرأ ذلك السطر، ثم أعِد **كائن JSON فقط** بلا أي نص آخر وبلا أسوار:
{"line":"السطر كما هو حرفياً","pharmacy":"اسم الصيدلية فقط","area":"المنطقة","areaField":"قيمة حقل «المنطقة» المُعنون في كتلة الزبون أو null"}

قواعد:
- إن وُجد في كتلة الزبون حقل مُعنون «المنطقة» أو «منطقة» فانسخ قيمته حرفياً في areaField — هو المرجع للمنطقة.
- عنوان المذخر المطبوع في ترويسته قرب أرقام الهواتف («‹محافظة› - ‹حي› - ‹شارع›») **ليس** منطقة الزبون — لا تضعه في area ولا areaField.
- «ص» أو «ص.» أو «صيدلية» في أول السطر بادئة — تُحذف من pharmacy.
- الفاصل بين اسم الصيدلية والمنطقة قد يكون «-» أو «ـ» أو «/» أو «،». ما قبله اسم الصيدلية وما بعده المنطقة.
- ما يأتي بعد «م» منفردة هو **اسم المندوب** — لا تضعه في pharmacy ولا في area.
- لا تخلط بين هذا السطر واسم المذخر (ولا شعاره اللاتيني) ولا مع «طلبية المكاتب» ولا مع أي عنوان مطبوع في الترويسة.${warehouse ? `\n- **اسم المذخر في هذه الفاتورة بالذات هو «${warehouse}» — هذا هو البائع وليس الزبون. ممنوع منعاً باتاً أن تُعيده في pharmacy.**` : ''}
- المذخر يُكتب بخط كبير عريض بجانب الباركود. أما الزبون فسطر صغير **فوقه**.
- اكتب الكلمات **متصلة** كما هي في الورقة — لا تُدخل مسافة داخل الكلمة الواحدة («روعة» لا «رو عة»)، فالاسم يُطابَق لاحقاً بقائمة صيدليات والمسافة الزائدة تُنشئ زبوناً مكرّراً.
- إن لم تجد سطراً كهذا إطلاقاً فأعِد {"line":null,"pharmacy":null,"area":null}.`;

/** يلتقط أول كائن JSON من ردّ Gemini (نظير parseInvoiceJson للمصفوفات). */
function parseJsonObject(raw) {
  if (!raw) return null;
  let cleaned = String(raw).replace(/```json\s*/gi, '').replace(/```\s*/g, '').trim();
  const m = cleaned.match(/\{[\s\S]*\}/);
  if (m) cleaned = m[0];
  try {
    const o = JSON.parse(cleaned);
    return o && typeof o === 'object' && !Array.isArray(o) ? o : null;
  } catch { return null; }
}

/**
 * حارس النسخ من البرومبت: قراءة صيدلية تظهر **حرفياً** داخل نص التعليمات ليست من
 * الصورة بل نُسخت من مثال. حدث فعلاً (2026-10-13): فاتورة «محمد فارس محسن - حي
 * المستنصرية» قُرئت «محمد عبد الامير الرفيعي / العطيفية» = المثال الذي كان في
 * البرومبت. الأمثلة صارت رموزاً (‹اسم›)، وهذا خط دفاع ثانٍ إن عاد مثال حقيقي يوماً.
 */
export function isCopiedFromPrompt(pharmacy, promptText) {
  const k = normalizeItemKey(pharmacy).replace(/\s+/g, '');
  if (k.length < 5) return false;
  return normalizeItemKey(promptText).replace(/\s+/g, '').includes(k);
}

/**
 * يقرأ سطر الزبون من صورة فاتورة. يُعيد { pharmacy, area } أو null.
 * لا يرمي أبداً — فشله يترك الحقلين فارغين ليملأهما المراجِع.
 */
// رقم هاتف (7 أرقام فأكثر، وقد تتخلّله مسافات/شرطات) مع عنوانه إن وُجد — يُحذف من
// سطر الزبون قبل فحص «الأرقام = جدول». «رقم الهاتف: 0781 229 7498» ليس جزءاً من الاسم.
export function stripPhones(s) {
  return String(s ?? '')
    .replace(/(?:رقم\s+)?(?:الهاتف|هاتف|الموبايل|موبايل|تلفون|الجوال|جوال|tel|mob(?:ile)?|phone)\s*[:：.]?\s*(?=[+\d٠-٩])/gi, ' ')
    .replace(/\+?[\d٠-٩](?:[\s\-]?[\d٠-٩]){6,}/g, ' ')
    .replace(/\s{2,}/g, ' ')
    .trim();
}

export async function extractCustomerLine(img, { timeoutMs = 45_000, warehouse = '', thinkingBudget = 0, cropped = false } = {}) {
  try {
    const promptText = cropped
      ? `${buildCustomerLinePrompt(warehouse)}\n\n**ملاحظة:** هذه الصورة **قصاصة مكبّرة** من منطقة الزبون في الفاتورة (لا الورقة كاملة) — سطر الزبون داخلها وليس بالضرورة في أعلاها.`
      : buildCustomerLinePrompt(warehouse);
    const text = await callAI(
      [promptText, { inlineData: { mimeType: img.mimeType || 'image/jpeg', data: img.base64 } }],
      { timeoutMs, thinkingBudget, feature: 'invoice-customer-line' },
    );
    const o = parseJsonObject(text);
    if (!o) return null;

    // لاحقة المندوب تُسقَط **قبل** الفصل لا بعده: في «محمد فارس محسن - حي
    // المستنصرية م محمد علي» تجعل اللاحقةُ الذيلَ خمس كلمات، فيتجاوز حدّ
    // splitPharmacyArea (أربع كلمات) ولا ينفصل شيء إطلاقاً.
    const line = stripPhones(String(o.line ?? '')).replace(/\s+م(?:\s+[^\s\d]{2,}){1,3}\s*$/, '').trim();
    const areaField = String(o.areaField ?? '').trim().replace(/^(?:المنطقة|المنطقه|منطقة|منطقه)\s*[:：]?\s*/, '');
    // السطر الحرفي أولاً، ثم حقل pharmacy المنظَّف كاحتياط: في فواتير مثل «طريق
    // السلام» يُطبع الهاتف وحقول أخرى بجانب الزبون فيحمل السطرُ أرقاماً تُسقطه،
    // بينما pharmacy المُعاد معه صحيح — كان يُرمى معه فتبقى الخانة فارغة.
    const tries = [];
    if (line) tries.push(splitPharmacyArea(line, o.area ?? ''));
    if (o.pharmacy) tries.push(splitPharmacyArea(stripPhones(String(o.pharmacy)), o.area ?? ''));
    const prompt = buildCustomerLinePrompt(warehouse);
    for (const split of tries) {
      if (areaField && areaField.toLowerCase() !== 'null') split.area = areaField;
      if (!split.pharmacy) continue;
      // رقم من 3 خانات فأكثر = سعر/هاتف/كمية قُرئت من الجدول لا اسم صيدلية.
      if (/\d{3,}/.test(split.pharmacy.replace(/[\s,.'٬]/g, '')) || /[٠-٩]{3,}/.test(split.pharmacy)) continue;
      if (/\d{3,}/.test(String(split.area ?? '').replace(/[\s,.'٬]/g, ''))) split.area = '';
      if (isCopiedFromPrompt(split.pharmacy, prompt)) {
        console.error('[invoice-extract] رُفضت قراءة منسوخة من مثال البرومبت:', split.pharmacy);
        continue;
      }
      // حارس: النداء المركَّز يُعيد أحياناً اسم المذخر (البائع) بدل الزبون. كتابة
      // المذخر في خانة الصيدلية أسوأ من تركها فارغة — تُنشئ زبوناً وهمياً باسم
      // مذخر يلتصق بالمبيعات، فنرفضه.
      if (isWarehouseAsPharmacy(split.pharmacy, warehouse)) {
        console.error('[invoice-extract] رُفض سطر زبون يطابق المذخر:', split.pharmacy);
        continue;
      }
      return split;
    }
    if (tries.length) console.error('[invoice-extract] رُفض سطر الزبون:', String(o.line ?? o.pharmacy ?? '').slice(0, 120));
    return null;
  } catch (err) {
    console.error('[invoice-extract] فشل قراءة سطر الزبون:', String(err?.message || '').slice(0, 150));
    return null;
  }
}

// ─── تنظيف حتمي بعد قراءة الصورة ────────────────────────────────────────────

const WAREHOUSE_WORD_RE = /مذخر|مخزن|مستودع|drug\s*store|pharma\s*store/i;
const warehouseKey = (s) => normalizeItemKey(String(s ?? '')
  .replace(/مذخر|مخزن|مستودع|ادويه|أدوية|ادوية|drug\s*store|store|for\s+drugs?/gi, ' ')).replace(/\s+/g, '');

/**
 * هل «الصيدلية» المقروءة هي في الحقيقة المذخر البائع؟ الشعار الكبير اللاتيني
 * («Aspirin Drug store») يُقرأ أحياناً كزبون. كتابة المذخر في خانة الصيدلية تُنشئ
 * زبوناً وهمياً يلتصق بالمبيعات — أسوأ من خانة فارغة يكملها النداء المركَّز.
 */
// حقول أشخاص من طرف المذخر تتسرّب أحياناً لخانة الصيدلية («المجهز: حسين فالح»،
// «المندوب: عبد الرحمن مسلم 0772…»). رقم هاتف (7 أرقام فأكثر) دليل مثله.
const STAFF_FIELD_RE = /^\s*(اسم\s+)?(المجهز|مجهز|المندوب|مندوب|الكاشير|كاشير|منظم\s+الفاتور[ةه]|السائق|سائق|الحسابات)\s*[:：]?/;
export function isStaffField(pharmacy) {
  const ph = String(pharmacy ?? '').trim();
  return !!ph && (STAFF_FIELD_RE.test(ph) || /\d{7,}/.test(ph.replace(/\s+/g, '')));
}

export function isWarehouseAsPharmacy(pharmacy, warehouse) {
  const ph = String(pharmacy ?? '').trim();
  if (!ph) return false;
  if (isStaffField(ph)) return true;
  if (WAREHOUSE_WORD_RE.test(ph)) return true;
  const a = warehouseKey(ph), b = warehouseKey(warehouse);
  if (!a || !b) return false;
  // الاحتواء بحدّ 6 أحرف: «الحياة» قد تكون صيدلية ومذخراً معاً — التساوي وحده يحسمها.
  return a === b || (a.length >= 6 && b.includes(a)) || (b.length >= 6 && a.includes(b));
}

const isZeroish = (v) => v == null || v === '' || !Number(v);
// قراءة الموديل أن خانتي السعر فارغتان في الصورة. مقيس (2026-10-15) على فاتورة
// «طريق السلام»: سطر البونص (5 بلا سعر) كان يعود بسعر منسوخ من السطر المدفوع
// ومبلغ محسوب (6057 × 5)، فلا يتعرّف عليه الطيّ أدناه ويبقى بيعاً مدفوعاً.
const isPriceless = (r) => r.priceShown === false || r.priceShown === 'false'
  || (isZeroish(r.total) && isZeroish(r.unitPrice));

/**
 * البونص: (1) «10+2» داخل الكمية ⇒ كمية 10 وبونص 2. (2) سطر مستقل لنفس المادة
 * بلا سعر ⇒ يُضاف لبونص سطرها المدفوع ويُحذف. يعمل على صفوف صورة واحدة.
 */
export function foldBonusRows(rows) {
  for (const r of rows) {
    const q = String(r.quantity ?? '').trim();
    const m = q.match(/^(\d+(?:\.\d+)?)\s*\+\s*(\d+(?:\.\d+)?)$/);
    if (m) {
      r.quantity = Number(m[1]);
      r.bonus = (Number(r.bonus) || 0) + Number(m[2]);
    }
  }
  // علامة نهاية الفاتورة «***** انتهى *****» تُطبع تحت آخر سطر فتلتصق باسمه
  // («Amoklavin-BID ***** انتهى») فيضيع تطابقه مع سطره المدفوع.
  for (const r of rows) {
    if (typeof r.item === 'string') r.item = r.item.replace(/\*{3,}.*$/s, '').replace(/\s*انتهى\s*$/, '').trim() || r.item;
  }
  // المادة المكرّرة التي يحمل أحد أسطرها مبلغاً مطبوعاً: ذلك السطر هو المدفوع،
  // وتكرارها بلا مبلغ بونص حتى لو نسخ الموديل سعر الوحدة إليه أو أخطأ priceShown.
  // priceShown=false يغلب أي مبلغ أعاده الموديل: مقيس (2026-10-16) — سطر بونص
  // «AMOKLAVIN 5» بلا سعر مطبوع عاد بمبلغ محسوب (6.057 × 5 = 30.285) فبقي طلبية
  // ثانية لأن الفحص كان ينظر للمبلغ وحده متى وُجد سطر مدفوع.
  const noPrintedPrice = (r) => r.priceShown === false || r.priceShown === 'false';
  // مبلغ «مُستعار»: مقيس (2026-10-16، فاتورة طريق السلام 675630) — سطر البونص
  // «Amoklavin 1000 × 5» بلا سعر عاد بمبلغ السطر التالي (83'400) وسعر وحدة لا
  // يطابقه (5'693)، مع priceShown=true. المبلغ الحقيقي يساوي الكمية × السعر؛
  // ومبلغ يتكرّر على سطر آخر يطابقه هناك فهو مبلغ ذلك السطر لا هذا.
  const consistent = (r) => {
    const q = Number(r.quantity), u = Number(r.unitPrice), t = Number(r.total);
    return q > 0 && u > 0 && t > 0 && Math.abs(q * u - t) <= Math.max(1, t * 0.02);
  };
  const borrowedTotal = (r) => !isZeroish(r.total) && !consistent(r)
    && rows.some(o => o !== r && consistent(o) && Math.abs(Number(o.total) - Number(r.total)) < 0.5);
  const withTotal = new Map();
  for (const pass of [true, false]) { // السطر المتّسق حسابياً أولاً
    for (const r of rows) {
      const k = normalizeItemKey(r.item ?? '');
      if (k && !isZeroish(r.total) && !noPrintedPrice(r) && !borrowedTotal(r) && (!pass || consistent(r)) && !withTotal.has(k)) withTotal.set(k, r);
    }
  }
  const keyOf = (r) => normalizeItemKey(r.item ?? '');
  const isFree = (r) => {
    const paid = withTotal.get(keyOf(r));
    if (paid) {
      if (paid === r) return false;
      if (isZeroish(r.total) || noPrintedPrice(r) || borrowedTotal(r)) return true;
      // تكرار لصنف سطره المدفوع متّسق، وهذا السطر لا يتّسق مبلغه مع كميته وسعره.
      if (consistent(paid) && !consistent(r) && !isZeroish(r.unitPrice)) return true;
      // سعر وحدة منسوخ حرفياً من السطر المدفوع ومبلغ محسوب عليه (6 × 4'389 =
      // 26'334): سطر لاحق بنفس السعر وكمية أقلّ هو سطر البونص في فواتير المذاخر —
      // الطلبية المدفوعة الثانية لنفس الصنف بنفس السعر تُجمع في سطر واحد.
      const pu = Number(paid.unitPrice), ru = Number(r.unitPrice);
      return pu > 0 && Math.abs(pu - ru) <= pu * 0.005
        && Number(r.quantity) < Number(paid.quantity) && rows.indexOf(r) > rows.indexOf(paid);
    }
    return isPriceless(r);
  };
  const paidByItem = new Map(withTotal);
  for (const r of rows) {
    const k = keyOf(r);
    if (k && !isFree(r) && !paidByItem.has(k)) paidByItem.set(k, r);
  }
  // اسم سطر البونص يُقرأ أحياناً مبتوراً («Amoklavin-BID» من «Amoklavin-BID 1000mg
  // 10 tab deva») — بادئة كلمة كاملة من اسم سطر مدفوع واحد فقط تكفي.
  const findPaid = (k) => {
    if (paidByItem.has(k)) return paidByItem.get(k);
    if (k.length < 5) return null;
    const hits = [...paidByItem.entries()].filter(([pk]) => pk.startsWith(k + ' ') || k.startsWith(pk + ' '));
    return hits.length === 1 ? hits[0][1] : null;
  };
  return rows.filter(r => {
    const k = keyOf(r);
    if (!k || !isFree(r)) return true;
    const paid = findPaid(k);
    if (!paid || paid === r) return true;
    paid.bonus = (Number(paid.bonus) || 0) + (Number(r.quantity) || 0) + (Number(r.bonus) || 0);
    return false;
  });
}

// ─── اتجاه الصورة ───────────────────────────────────────────────────────────
// أربع نسخ مصغّرة من الصورة (0/90/180/270) في نداء واحد، والموديل يختار القائمة منها.
// مقيس 2026-11-09 على 5 فواتير حقيقية × 4 تدويرات، ثلاث مرات: 60/60 صحيح، بينما
// الطريقة القديمة (سؤال «كم درجة تدوير» ×3 تصويتات على الصورة كاملة) أصابت 16/20 —
// كانت تخلط 90 بـ270 فتقلب الصورة الجانبية رأساً على عقب — وبكلفة ~7 أضعاف.
// الاختيار بين بدائل مرئية أسهل على الموديل من حساب اتجاه الدوران.
const ORIENTATION_PICK_PROMPT = 'هذه أربع نسخ من نفس الفاتورة بتدويرات مختلفة، مرقّمة 1 إلى 4. أيّها تُقرأ فيها الكتابة بشكل طبيعي (قائمة، غير مقلوبة ولا جانبية)؟ أجب برقم واحد فقط.';
const ORIENTATION_PICK2_PROMPT = 'هاتان نسختان من نفس الفاتورة بتدويرين مختلفين، مرقّمتان 1 و2. أيّهما تُقرأ فيها الكتابة بشكل طبيعي (قائمة، غير مقلوبة)؟ أجب برقم واحد فقط.';
const ORIENTATION_CANDIDATES = [0, 90, 180, 270];

/**
 * التدوير اللازم (0/90/180/270 مع عقارب الساعة) ومذخر الفاتورة — بأقل كلفة ممكنة:
 *  1) **محلياً بلا ذكاء** (invoiceOrientation.js، 0 خطأ على 52 حالة حقيقية): حين يتأكد
 *     الفحص لا يُسأل الذكاء عن الاتجاه إطلاقاً.
 *  2) **المذخر معروف من مصدر الصورة** (كروب/رقم مذخر مربوط) ⇒ لا سؤال عنه ولا توكن —
 *     حتى لو لم تكن له بطاقة بعد (طلب صاحب المشروع 2026-11-13).
 *  3) ما بقي يُسأل في نداء واحد بنسخ مصغّرة LOW: أربع نسخ، أو نسختان حين يُعرف أن السطور
 *     أفقية/عمودية ولا يُعرف إلا القلب، أو نسخة واحدة قائمة لسؤال المذخر وحده.
 * يُعيد { deg, card, by: 'local'|'ai'|'none' } — deg = 0 و card = null عند أي فشل.
 */
export async function detectInvoiceRotationAndCard(img, { warehouseHint = null, forceAi = false } = {}) {
  const cards = await loadInvoiceCards(); // لا ترمي (فشل القاعدة = بلا بطاقات)
  const known = warehouseHint && cards.length ? matchCard(cards, warehouseHint) : null;
  try {
    const askWarehouse = !warehouseHint && cards.length > 0;
    const buf = Buffer.from(img.base64, 'base64');
    const local = forceAi ? null : detectOrientationLocal(buf);
    if (local?.sure && !askWarehouse) return { deg: local.deg, card: known, by: 'local' };
    const candidates = local?.sure ? [local.deg]
      : local?.family === 'upright' ? [0, 180]
        : local?.family === 'sideways' ? [90, 270]
          : ORIENTATION_CANDIDATES;
    const small = downscaleJpeg(buf, 768);
    const whQ = `ما اسم المذخر (البائع) المطبوع بخط كبير في أعلى الفاتورة؟ اختر من القائمة: ${cards.map(c => c.name).join('، ')} — أو «غيره» إن كان مذخراً آخر.`;
    let prompt;
    if (candidates.length === 1) prompt = `${whQ}\nأجب بالاسم فقط.`;
    else {
      const pick = candidates.length === 4 ? ORIENTATION_PICK_PROMPT : ORIENTATION_PICK2_PROMPT;
      prompt = askWarehouse
        ? `${pick.replace('أجب برقم واحد فقط.', '')}\nثم: ${whQ}\nأجب بسطر واحد فقط بالشكل: ‹رقم النسخة›|‹اسم المذخر›`
        : pick;
    }
    const parts = [prompt];
    candidates.forEach((deg, i) => {
      if (candidates.length > 1) parts.push(`النسخة ${i + 1}:`);
      parts.push({ inlineData: { mimeType: 'image/jpeg', data: (deg ? rotateJpeg(small, deg) : small).toString('base64') } });
    });
    const reply = String(await callAI(parts, { timeoutMs: 25_000, thinkingBudget: 0, feature: 'invoice-orient', mediaResolution: 'MEDIA_RESOLUTION_LOW' }));
    if (candidates.length === 1) return { deg: candidates[0], card: matchCard(cards, reply), by: 'local' };
    const [pick, name = ''] = reply.split('|');
    const n = Number((pick.match(/[1-4]/) || [])[0]);
    return {
      deg: n && n <= candidates.length ? candidates[n - 1] : 0,
      card: known || (askWarehouse ? matchCard(cards, name) : null),
      by: 'ai',
    };
  } catch { return { deg: 0, card: known, by: 'none' }; }
}

/** التدوير وحده — للمستدعين الذين لا يحتاجون البطاقة. */
export async function detectInvoiceRotation(img) {
  return (await detectInvoiceRotationAndCard(img)).deg;
}

/**
 * يُعيد صندوقاً [ymin,xmin,ymax,xmax] (0-1000) مأخوذاً من صورة مُدارة `deg` درجة مع
 * عقارب الساعة إلى إحداثيات الصورة الأصلية — بتحويل زواياه ثم أخذ الحدود.
 */
export function unrotateBox(box, deg) {
  if (!box || !deg) return box;
  const [y1, x1, y2, x2] = box;
  const pts = [[x1, y1], [x2, y1], [x1, y2], [x2, y2]].map(([nx, ny]) => {
    if (deg === 90)  return [ny, 1000 - nx];
    if (deg === 180) return [1000 - nx, 1000 - ny];
    return [1000 - ny, nx]; // 270
  });
  const xs = pts.map(p => p[0]), ys = pts.map(p => p[1]);
  return [Math.min(...ys), Math.min(...xs), Math.max(...ys), Math.max(...xs)].map(v => Math.max(0, Math.min(1000, Math.round(v))));
}

/**
 * يُدير الصورة للوضع القائم إن لزم. يُعيد { mimeType, base64, rotated, card, orient }.
 * orient = { deg, by: 'local'|'ai'|'none' } — يُسجَّل في «الطلبيات المحلَّلة».
 */
export async function orientInvoiceImage(img, { warehouseHint = null, forceAi = false } = {}) {
  const hinted = async () => (warehouseHint ? matchCard(await loadInvoiceCards(), warehouseHint) : null);
  try {
    const buf = Buffer.from(img.base64, 'base64');
    if (!canRotate(buf)) return { ...img, rotated: 0, card: await hinted(), orient: { deg: 0, by: 'none' } };
    const { deg, card, by } = await detectInvoiceRotationAndCard(img, { warehouseHint, forceAi });
    const orient = { deg, by };
    if (!deg) return { ...img, rotated: 0, card, orient };
    const out = rotateJpeg(buf, deg);
    return { mimeType: 'image/jpeg', base64: out.toString('base64'), rotated: deg, card, orient };
  } catch (e) {
    console.error('[invoice-extract] تعذّر تعديل اتجاه الصورة:', String(e?.message || '').slice(0, 120));
    return { ...img, rotated: 0, card: await hinted().catch(() => null), orient: { deg: 0, by: 'none' } };
  }
}

/**
 * ثلاث قراءات مركَّزة متوازية لسطر الزبون (+ قراءة النداء الكامل) ثم تصويت. السطر صغير وقد تكون الصورة
 * مُدارة، فالقراءة الواحدة تتذبذب («النعيمي» ثم «اللبني») — مقيس على صورة حقيقية
 * مُدارة 90°: المنطقة ثابتة والاسم صحيح في ~4 من 5. الأغلبية تُسقط الشاذّ،
 * والتعادل يحسمه ما تؤكّده بيانات الماستر. نداءات lite سريعة (~2 ث معاً).
 * يُعيد { pharmacy, area, score } أو null.
 */
async function extractCustomerLineVoted(img, opts, n = 3, priorRead = null) {
  // flash لا lite: مقيس (2026-10-13) على 3 فواتير × 3 تشغيلات — flash صحيح 9/9، وlite
  // قرأ الأسعار والجدول («HUMANIS / 20,452») في فاتورتين بعد إزالة المثال من البرومبت.
  // (lite تفوّق سابقاً على الصورة المُدارة فقط — والتدوير صار يُصحَّح قبل القراءة.)
  const reads = (await Promise.all(Array.from({ length: n }, () => extractCustomerLine(img, { ...opts })))).filter(Boolean);
  // قراءة النداء الكامل صوتٌ إضافي — كانت صحيحة غالباً فلا تُرمى لمجرّد أنها
  // غير معروفة في الماستر (صيدلية جديدة).
  // وزنها صوتان: النداء الكامل يعمل بالموديل الأقوى (flash) والمركَّز بـlite.
  if (priorRead?.pharmacy) reads.push(priorRead, priorRead);
  if (!reads.length) return null;
  const groups = new Map();
  for (const r of reads) {
    const k = normalizeItemKey(r.pharmacy);
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k).push(r);
  }
  let best = null;
  for (const list of groups.values()) {
    const r = list[0];
    const score = await customerKnownScore(r.pharmacy, r.area);
    const areaVotes = new Map();
    for (const x of list) if (x.area) areaVotes.set(x.area, (areaVotes.get(x.area) || 0) + 1);
    const area = [...areaVotes.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? r.area;
    const cand = { pharmacy: r.pharmacy, area, score, votes: list.length };
    if (!best || cand.votes > best.votes || (cand.votes === best.votes && cand.score > best.score)) best = cand;
  }
  return best;
}

// ─── قراءة الفاتورة: صورة أو PDF ────────────────────────────────────────────

const PURPOSES = new Set(['sales', 'compare', 'match']);

/** مفتاح اسم مذخر/بطاقة للبحث في نص: حروف موحّدة بلا فواصل. */
const nameKey = (s) => String(s ?? '').replace(/[أإآ]/g, 'ا').replace(/ة/g, 'ه').replace(/ى/g, 'ي')
  .toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');

/**
 * تنظيف صفوف قراءة ملف واحد (مشترك بين الصورة والـPDF): فصل الصيدلية عن المنطقة، حارسا
 * «المذخر في خانة الصيدلية» و«منسوخ من البرومبت»، صناديق التكبير لإحداثيات الأصل، طيّ البونص.
 * المذخر معروف من مصدر الصورة (كروب المذخر) ⇒ يُكتب هو في الصفوف بلا اعتماد على القراءة.
 */
function cleanInvoiceRows(raw, { idx, guardPrompt, rotated = 0, card = null, warehouseHint = null }) {
  let rows = [];
  let warehouseAddress = '';
  let custBox = null; // كتلة الزبون بإحداثيات الصورة المُدارة (لقصّها)
  for (const row of raw) {
    delete row.grandTotal;
    if (!warehouseAddress && row.warehouseAddress) warehouseAddress = String(row.warehouseAddress);
    if (!custBox) custBox = normalizeBox(row.box_customer);
    const split = splitPharmacyArea(row.pharmacy, row.area); // clean prefixes + split "name - area"
    const asWarehouse = isWarehouseAsPharmacy(split.pharmacy, row.warehouse)
      || (warehouseHint && isWarehouseAsPharmacy(split.pharmacy, warehouseHint));
    row.pharmacy = (asWarehouse || isCopiedFromPrompt(split.pharmacy, guardPrompt)) ? '' : split.pharmacy;
    row.area = isWarehouseAddressArea(split.area, row.warehouseAddress) ? '' : split.area;
    delete row.warehouseAddress;
    if (warehouseHint) row.warehouse = warehouseHint;
    row._imageIndex = idx;
    row._box = unrotateBox(normalizeBox(row.box), rotated);                  // this item's whole row in the image
    row._boxCustomer = unrotateBox(normalizeBox(row.box_customer), rotated); // pharmacy/area block
    row._boxHeader = unrotateBox(normalizeBox(row.box_header), rotated);     // whole header block (warehouse+invoice#+date)
    delete row.box; delete row.box_customer; delete row.box_header;
    rows.push(row);
  }
  // بطاقة «البونص عمود»: الأسطر المكرّرة لنفس المادة مبيع حقيقي — لا تُطوى بونصاً.
  if (card?.bonusStyle !== 'column') rows = foldBonusRows(rows);
  for (const r of rows) delete r.priceShown;
  return { rows, warehouseAddress, custBox };
}

// ─── «تلقائي»: الأقوى للجزء المتعذّر وحده ───────────────────────────────────
// طلب صاحب المشروع (2026-11-13): يبدأ الأرخص، وما تعذّر عليه وحده يُعاد بالأقوى — قصاصة
// الأسطر التي لم تتّسق أرقامها، أو قصاصة كتلة الزبون. القراءة الكاملة بالأقوى لا تُعاد إلا حين
// لا يمكن تحديد الجزء: لا أصناف، مجموع لا يطابق وأسطره متّسقة، أكثر من نصف الأسطر، أو أسطر بلا موضع.

const ROWS_CROP_PROMPT = `هذه قصاصة مكبّرة من جدول أصناف فاتورة مذخر أدوية: سطر أو أسطر قليلة، وقد لا يظهر رأس الجدول.
اقرأ كل سطر صنف يظهر فيها كاملاً. أعِد **كائن JSON واحداً فقط** بلا أي نص آخر:
{"r":[["اسم المادة كاملاً",الكمية,البونص,سعر_الوحدة,مجموع_السطر,السعر_مطبوع]]}
- مجموع السطر = الكمية × سعر الوحدة عادةً — استعمله للتمييز بين الكمية والسعر.
- السعر_مطبوع = true/false: هل خانة السعر أو المبلغ مطبوعة فعلاً بأرقام في هذا السطر.
- الأرقام بلا فواصل آلاف («137'150» = 137150). ما لا تجده = null، لا تختلق.`;

/** يعيد قراءة أسطر بعينها بالأقوى من قصاصة بعرض الورقة تضمّها. يُعيد الصفوف بعد الإصلاح، أو null. */
export async function rereadRowsStrong(img, rows, badIdx, { card = null } = {}) {
  try {
    const boxes = badIdx.map(i => normalizeBox(rows[i].box)).filter(Boolean);
    if (!boxes.length || boxes.length !== badIdx.length) return null;
    const top = Math.max(0, Math.min(...boxes.map(b => Math.min(b[0], b[2]))) - 20);
    const bottom = Math.min(1000, Math.max(...boxes.map(b => Math.max(b[0], b[2]))) + 20);
    // عرض الورقة كاملاً: صندوق السطر قد لا يشمل كل أعمدة أسعاره
    const crop = cropJpeg(Buffer.from(img.base64, 'base64'), [top, 0, bottom, 1000], { pad: 8 });
    if (!crop) return null;
    const prompt = card ? `${ROWS_CROP_PROMPT}\n\nوصف نموذج هذا المذخر (لترتيب الأعمدة):\n${card.prompt}` : ROWS_CROP_PROMPT;
    const text = await callAI([prompt, { inlineData: { mimeType: 'image/jpeg', data: crop.toString('base64') } }],
      { timeoutMs: 45_000, thinkingBudget: 0, feature: 'invoice-rows-fix', model: AI_MODELS.strong });
    const got = parseCardReply(text, parseInvoiceJson).filter(g => g.item);
    if (!got.length) return null;
    const out = rows.map(r => ({ ...r }));
    const used = new Set();
    for (const i of badIdx) {
      const key = normalizeItemKey(rows[i].item ?? '');
      let best = -1, bestS = 0;
      got.forEach((g, j) => {
        if (used.has(j)) return;
        const s = similarity(key, normalizeItemKey(g.item ?? ''));
        if (s > bestS) { bestS = s; best = j; }
      });
      // سطر خاطئ واحد وقصاصة بسطر واحد ⇒ هو نفسه ولو اختلفت قراءة اسمه قليلاً
      if (best < 0 || (bestS < 0.55 && !(got.length === 1 && badIdx.length === 1))) continue;
      used.add(best);
      const g = got[best];
      Object.assign(out[i], { quantity: g.quantity, bonus: g.bonus, unitPrice: g.unitPrice, total: g.total, priceShown: g.priceShown });
      if (String(g.item ?? '').length > String(out[i].item ?? '').length) out[i].item = g.item;
    }
    return used.size ? out : null;
  } catch (e) {
    console.error('[invoice-extract] إصلاح الأسطر بالأقوى:', String(e?.message || '').slice(0, 120));
    return null;
  }
}

/** قصاصة كتلة الزبون وحدها بالأقوى — نداء واحد. */
async function readCustomerCropStrong(img, rows) {
  try {
    const box = rows.map(r => normalizeBox(r.box_customer)).find(Boolean) || [0, 0, 550, 1000];
    const crop = cropJpeg(Buffer.from(img.base64, 'base64'), box);
    if (!crop) return null;
    return await extractCustomerLine({ mimeType: 'image/jpeg', base64: crop.toString('base64') },
      { warehouse: rows.find(r => r.warehouse)?.warehouse || '', cropped: true, timeoutMs: 40_000 });
  } catch { return null; }
}

/**
 * وضع «تلقائي» بعد قراءة الأرخص: ما تعذّر وحده يُعاد بالأقوى.
 * @returns {Promise<{ rows:object[], retried:boolean, part:string|null, customerTried:boolean }>}
 */
export async function repairWithStrong(raw, { img, card, readFull, needPharmacy, left }) {
  const grandTotal = raw.find(r => r.grandTotal != null)?.grandTotal ?? null;
  const d = diagnoseInvoiceRows(raw, { grandTotal, needPharmacy });
  if (d.ok) return { rows: raw, retried: false, part: null, customerTried: false };
  const full = async (why) => {
    console.log(`[invoice-extract] تلقائي: إعادة كاملة بالأقوى (${String(why).slice(0, 80)})`);
    try {
      const rows = await readFull();
      return { rows: rows.length ? rows : raw, retried: true, part: 'full', customerTried: false };
    } catch (e) {
      console.error('[invoice-extract] فشلت الإعادة بالأقوى، تُبقى قراءة الأرخص:', String(e?.message || '').slice(0, 120));
      return { rows: raw, retried: false, part: null, customerTried: false };
    }
  };
  const tooMany = d.badRows.length > Math.max(1, Math.floor(raw.length / 2));
  const unboxed = d.badRows.some(i => !normalizeBox(raw[i].box));
  if (d.noRows || (d.sumMismatch && !d.badRows.length) || tooMany || unboxed) return full(d.problem);

  let rows = raw;
  const parts = [];
  if (d.badRows.length && left() > 15_000) {
    const fixed = await rereadRowsStrong(img, rows, d.badRows, { card });
    if (!fixed) return full(`أسطر: ${d.problem}`);
    rows = fixed;
    parts.push('rows');
    // بعد إصلاح الأسطر ما زال مجموع الفاتورة لا يطابق ⇒ سطر ناقص على الأرجح ⇒ قراءة كاملة
    const d2 = diagnoseInvoiceRows(rows, { grandTotal, needPharmacy: false });
    if (d2.sumMismatch) return full(d2.problem);
  }
  let customerTried = false;
  if (d.noPharmacy && left() > 12_000) {
    customerTried = true;
    const cust = await readCustomerCropStrong(img, rows);
    if (cust?.pharmacy) rows = rows.map(r => ({ ...r, pharmacy: cust.pharmacy, area: cust.area || r.area }));
    parts.push('customer');
  }
  if (parts.length) console.log(`[invoice-extract] تلقائي: أُعيد بالأقوى الجزء المتعذّر فقط (${parts.join('+')})`);
  return { rows, retried: parts.length > 0, part: parts.join('+') || null, customerTried };
}

/** اسم مذخر مطبوع ← اسم بطاقة: بلا «مذخر/أدوية/شركة» («مذخر ادوية مزايا بغداد» ← «مزايا بغداد»). */
function cleanWarehouseTitle(s) {
  const t = String(s ?? '')
    .replace(/\b(drug\s*store|pharma(cy)?\s*store|for\s+drugs?)\b/gi, ' ')
    .replace(/(^|\s)(مذخر|مذاخر|شركة|شركه|ادوية|أدوية|ادويه|للأدوية|للادوية|للادويه)(?=\s|$)/g, ' ')
    .replace(/\s+/g, ' ').trim();
  return t.length >= 3 ? t.slice(0, 60) : '';
}

/**
 * صور البوت (طلب صاحب المشروع 2026-11-13): فاتورة مذخر بلا بطاقة تصير عيّنة لبطاقة تلقائية باسمه
 * المطبوع — كي تنخفض كلفة صور البوت كما انخفضت كلفة كروبات المذاخر. لا يمسّ مسار الكروبات
 * (المذخر هناك معروف: warehouseHint) ولا الفواتير المقروءة ببطاقة أصلاً. لا يرمي ولا يُنتظر.
 */
function collectBotSample(image, rows, { card, warehouseHint, purpose }) {
  if (warehouseHint || card || purpose !== 'sales' || !rows?.length) return;
  const name = cleanWarehouseTitle(rows.find(r => r.warehouse)?.warehouse);
  if (!name) return;
  try {
    collectCardSample({ warehouse: name, buffer: Buffer.from(image.base64 || '', 'base64'), rows, source: 'bot', fuzzy: true });
  } catch { /* لا يُفشل القراءة */ }
}

/** صورة فاتورة واحدة ← صفوف بعد التنظيف. imgLog يُملأ لسجلّ «الطلبيات المحلَّلة». */
async function readInvoiceImage(image, { idx, warehouseHint, extraContext, purpose, fallbackPharmacy, left, imgLog, modelMode = null }) {
  // اتجاه الصورة أولاً: فاتورة مُدارة 90° تُقرأ بتذبذب («النعيمي» بدل «النبض») وبعد تدويرها
  // قائمةً تُقرأ صحيحة. صناديق التكبير تُعاد لإحداثيات الأصل لأن المراجعة تعرض الأصل.
  let img = await orientInvoiceImage(image, { warehouseHint });
  imgLog.orient = img.orient || null;
  const card = img.card;
  // مذخر معروف ⇒ برومبت مختصر + بطاقته (~1,850 token بدل ~3,650، نفس الدقة).
  const basePrompt = card ? `${CARD_BASE_PROMPT}${card.prompt}` : INVOICE_PROMPT;
  if (card) noteCardUse(card);
  const promptText = extraContext
    ? `${basePrompt}

ملاحظة من مُرسِل الصورة (نصّ حرّ قد يصحّح أو يكمل ما في الصورة — اعتمده حين يتعارض مع قراءة غير واضحة): «${extraContext}»`
    : basePrompt;
  // النموذج حسب اختيار الماستر (aiModelSettings): strong | lite | auto (الأرخص، ثم الأقوى للجزء المتعذّر).
  const readFeature = card ? 'invoice-read-card' : 'invoice-read';
  // زر «تحليل الصور» للكروب (modelMode) يتجاوز الإعداد العام
  const readMode = modelMode || await getAiMode(readFeature);
  imgLog.mode = readMode; imgLog.card = card;
  const parseRaw = (t) => (card ? parseCardReply(t, parseInvoiceJson) : parseInvoiceJson(t));
  const readOnce = async (model, tag) => parseRaw(await callAI(
    [promptText, { inlineData: { mimeType: img.mimeType || 'image/jpeg', data: img.base64 } }],
    { timeoutMs: 70_000, maxTotalMs: left(), thinkingBudget: 0, feature: tag, model },
  ));
  const firstModel = readMode === 'strong' ? AI_MODELS.strong : AI_MODELS.lite;
  let raw = await readOnce(firstModel, readFeature);

  // الاتجاه المحلي «متأكد» ولم تُقرأ أي أصناف: لعلّه أخطأ ⇒ يُسأل الذكاء عن الاتجاه وتُعاد مرة.
  if (!raw.length && img.orient?.by === 'local' && left() > 25_000) {
    const again = await orientInvoiceImage(image, { warehouseHint, forceAi: true });
    if (again.rotated !== img.rotated) {
      console.log(`[invoice-extract] الاتجاه المحلي ${img.rotated}° لم يُقرأ — الذكاء اختار ${again.rotated}°`);
      img = { ...again, card };
      imgLog.orient = { ...(again.orient || {}), localWas: imgLog.orient?.deg ?? null };
      raw = await readOnce(firstModel, readFeature);
    }
  }

  const needPharmacy = purpose === 'sales' || (purpose === 'match' && !fallbackPharmacy);
  let customerTried = false;
  if (readMode === 'auto') {
    const fixed = await repairWithStrong(raw, {
      img, card, needPharmacy, left, readFull: () => readOnce(AI_MODELS.strong, `${readFeature}-retry`),
    });
    raw = fixed.rows;
    imgLog.retried = fixed.retried;
    imgLog.retryPart = fixed.part;
    customerTried = fixed.customerTried;
  }

  const { rows: imageRows, warehouseAddress: whAddress, custBox: custBoxOriented } = cleanInvoiceRows(raw, {
    idx, guardPrompt: basePrompt, rotated: img.rotated, card, warehouseHint,
  });

  // كروب المذخر: الطلبية المعروفة (compare) لا تحتاج الصيدلية، والتخمين (match) يكفيه اسم الفحص
  // السريع — فلا تصويت ولا قصاصات (كانت 3 نداءات بالصورة كاملة ≈ نصف كلفة الصورة).
  if (purpose !== 'sales') {
    if (purpose === 'match' && fallbackPharmacy && imageRows.length && !imageRows.some(r => r.pharmacy)) {
      for (const r of imageRows) r.pharmacy = fallbackPharmacy;
    }
    return imageRows;
  }
  // «تلقائي» قرأ كتلة الزبون بالأقوى أصلاً — قراءته هي الجواب، بلا تصويت فوقها.
  if (customerTried) { collectBotSample(image, imageRows, { card, warehouseHint, purpose }); return imageRows; }

  // احتياطي سطر الزبون: نداء مركَّز للصورة حين لم تُقرأ الصيدلية، **أو** قُرئت لكن الصيدلية غير
  // محسومة في سيرفي الماستر. الحالة الثانية مقيسة: فاتورة «طريق السلام» المصوَّرة مُدارة 90° أعاد
  // النداء الكامل فيها «اللحمي»/«**** النقدي» بدل «النعيمي»، بينما قرأ النداء المركَّز السطر صحيحاً.
  // ثم تُختار القراءة التي تؤكّدها بيانات الماستر أكثر (التعادل للمركَّز).
  const first = imageRows.find(r => r.pharmacy) || imageRows[0];
  const firstScore = first?.pharmacy ? await customerKnownScore(first.pharmacy, first.area) : -1;
  // مسار البطاقة: الموديل يعرف مكان الزبون وشكله، فالتصويت (3 نداءات بالصورة كاملة،
  // ~4,500-6,000 token) لا يُشغَّل ما دام الاسم قُرئ — كان يرفع الفاتورة لـ~10,000 token
  // كلما كانت الصيدلية جديدة على الماستر. مقيس: أسماء البطاقة صحيحة 62/65 بلا تصويت.
  // اسم فارغ ⇒ احتياطي القصاصة أدناه كما هو.
  const skipVote = Boolean(card && first?.pharmacy);
  // «تلقائي» (طلب صاحب المشروع 2026-11-13): اسم مقروء لكنه جديد على الماستر ⇒ قراءة **واحدة**
  // بالأقوى لقصاصة كتلة الزبون بدل 3 قراءات بالصورة كاملة (~0.0015$ بدل ~0.005$). القصاصة مكبّرة
  // فتُقرأ أدقّ؛ ويُختار ما تؤكّده بيانات الماستر أكثر، والتعادل للقصاصة (كما في التصويت).
  if (readMode === 'auto' && imageRows.length > 0 && first?.pharmacy && firstScore < 2 && !skipVote) {
    let crop = null;
    try { crop = cropJpeg(Buffer.from(img.base64, 'base64'), custBoxOriented || [0, 0, 550, 1000]); } catch { crop = null; }
    const cust = crop
      ? await extractCustomerLine({ mimeType: 'image/jpeg', base64: crop.toString('base64') },
        { warehouse: imageRows.find(r => r.warehouse)?.warehouse || '', cropped: true, timeoutMs: Math.min(40_000, Math.max(10_000, left())) })
      : null;
    if (cust?.pharmacy) {
      if (isWarehouseAddressArea(cust.area, whAddress)) cust.area = '';
      const custScore = await customerKnownScore(cust.pharmacy, cust.area);
      if (custScore >= Math.max(0, firstScore)) {
        for (const r of imageRows) {
          r.pharmacy = cust.pharmacy;
          if (cust.area || !r.area) r.area = cust.area;
        }
      }
    }
    imgLog.retried = true;
    imgLog.retryPart = imgLog.retryPart ? `${imgLog.retryPart}+customer` : 'customer';
    collectBotSample(image, imageRows, { card, warehouseHint, purpose });
    return imageRows;
  }
  if (imageRows.length > 0 && firstScore < 2 && !skipVote) {
    const cust = await extractCustomerLineVoted(img, {
      timeoutMs: Math.min(45_000, Math.max(10_000, left())),
      warehouse: imageRows.find(r => r.warehouse)?.warehouse || '',
    }, 3, first?.pharmacy ? { pharmacy: first.pharmacy, area: first.area } : null);
    if (cust && isWarehouseAddressArea(cust.area, whAddress)) cust.area = '';
    if (cust && cust.score >= Math.max(0, firstScore)) {
      for (const r of imageRows) {
        r.pharmacy = cust.pharmacy;
        if (cust.area || !r.area) r.area = cust.area;
      }
    }
  }

  // آخر محاولة: الصيدلية ما زالت فارغة ⇒ قصاصة مكبّرة لكتلة الزبون. الصورة الكاملة تُصغَّر عند
  // الموديل فيقرأ أصناف الجدول الكبيرة ويضيع سطر الزبون الصغير (خصوصاً الصور المائلة). بلا
  // صندوق من القراءة الأولى نقصّ النصف العلوي — مكان الترويسة.
  if (imageRows.length > 0 && !imageRows.some(r => r.pharmacy) && left() > 15_000) {
    let crop = null;
    try {
      crop = cropJpeg(Buffer.from(img.base64, 'base64'), custBoxOriented || [0, 0, 550, 1000]);
    } catch (e) {
      console.error('[invoice-extract] تعذّر قصّ كتلة الزبون:', String(e?.message || '').slice(0, 120));
    }
    if (crop) {
      const cust = await extractCustomerLineVoted({ mimeType: 'image/jpeg', base64: crop.toString('base64') }, {
        timeoutMs: Math.min(45_000, Math.max(10_000, left())),
        warehouse: imageRows.find(r => r.warehouse)?.warehouse || '',
        cropped: true,
      }, 3);
      if (cust && isWarehouseAddressArea(cust.area, whAddress)) cust.area = '';
      if (cust?.pharmacy) {
        for (const r of imageRows) {
          r.pharmacy = cust.pharmacy;
          if (cust.area || !r.area) r.area = cust.area;
        }
      }
    }
  }
  collectBotSample(image, imageRows, { card, warehouseHint, purpose });
  return imageRows;
}

// ─── فاتورة PDF ─────────────────────────────────────────────────────────────

const PDF_TEXT_PROMPT = `هذا نصّ فاتورة/طلبية مذخر أدوية مستخرج من ملف PDF: كل سطر كما في الورقة، والخانات مفصولة بـ « | » بترتيب رأس الجدول نفسه.
أعِد **كائن JSON واحداً فقط** بلا أي نص قبله أو بعده، بهذا الشكل بالضبط:
{"h":{"warehouse":"اسم المذخر","pharmacy":"اسم الصيدلية فقط","area":"منطقة الصيدلية أو null","date":"YYYY-MM-DD","invoiceNumber":"22287","grandTotal":"مجموع مبلغ الفاتورة المطبوع أو null"},
 "r":[["اسم المادة كاملاً",الكمية,البونص,سعر_الوحدة,مجموع_السطر,السعر_مطبوع]]}
- r: صف لكل سطر صنف بالترتيب: [item, quantity, bonus, unitPrice, total, priceShown(true/false)].
- طابق كل خانة برأس عمودها: الكمية، البونص («مجاني»/«هدية»/«free»)، سعر الوحدة (الإفرادي/السعر)، مجموع السطر (المبلغ/القيمة). «10+2» في خانة الكمية ⇒ الكمية 10 والبونص 2. سطر مكرّر لنفس المادة بلا مبلغ ⇒ صف مستقل priceShown=false.
- pharmacy: الزبون المشتري فقط — بعد «المتعامل» أو «اسم العميل» أو «السيد» أو «الزبون» أو «الصيدلية» — بلا «ص»/«صيدلية» وبلا المنطقة، وليس المذخر ولا المندوب.
- area: منطقة الصيدلية فقط، لا عنوان المذخر.
- الأرقام بلا فواصل آلاف. ما لا تجده = null، لا تختلق.`;

/**
 * فاتورة PDF ← صفوف. نصّ الملف يُستخرج محلياً بلا ذكاء (invoicePdf.js)، ثم نداء **نصّي** رخيص
 * (بلا صورة ولا اتجاه ولا قصاصات) يرتّبه صفوفاً. PDF ممسوح ضوئياً (بلا نص) يُرسل الملف نفسه.
 */
async function readInvoicePdf(buf, { idx, warehouseHint, extraContext, purpose, fallbackPharmacy, left, imgLog, modelMode = null }) {
  const cards = await loadInvoiceCards();
  const pdf = await extractPdfText(buf);
  imgLog.pdf = { pages: pdf.pages, how: pdf.hasText ? 'text' : 'native' };
  let card = warehouseHint && cards.length ? matchCard(cards, warehouseHint) : null;
  // بلا مصدر يحدّد المذخر: اسم بطاقة مكتوب في نص الفاتورة نفسه — بلا ذكاء
  if (!card && !warehouseHint && pdf.hasText) {
    const t = nameKey(pdf.text);
    card = cards.find(c => { const k = nameKey(c.name); return k.length >= 3 && t.includes(k); }) || null;
  }
  if (card) noteCardUse(card);
  imgLog.card = card;
  const note = extraContext ? `\n\nملاحظة من مُرسِل الملف (نصّ حرّ قد يصحّح أو يكمل ما فيه): «${extraContext}»` : '';
  const needPharmacy = purpose === 'sales' || (purpose === 'match' && !fallbackPharmacy);
  let raw = [];
  let guardPrompt = PDF_TEXT_PROMPT;
  if (pdf.hasText) {
    const mode = modelMode || await getAiMode('invoice-pdf');
    imgLog.mode = mode;
    const instructions = `${PDF_TEXT_PROMPT}${card ? `\n\nوصف نموذج فواتير هذا المذخر:\n${card.prompt}` : ''}`;
    guardPrompt = instructions; // بلا نص الفاتورة نفسه — وإلا عُدّ كل اسم فيه «منسوخاً من البرومبت»
    const prompt = `${instructions}${note}\n\nنص الفاتورة:\n${pdf.text}`;
    const ask = async (model, tag) => parseCardReply(await callAI([prompt],
      { timeoutMs: 60_000, maxTotalMs: left(), thinkingBudget: 0, feature: tag, model }), parseInvoiceJson);
    raw = await ask(mode === 'strong' ? AI_MODELS.strong : AI_MODELS.lite, 'invoice-pdf');
    if (mode === 'auto') {
      const d = diagnoseInvoiceRows(raw, { grandTotal: raw.find(r => r.grandTotal != null)?.grandTotal, needPharmacy });
      if (!d.ok) {
        // نصّ لا صورة: إعادته كاملاً بالأقوى رخيصة (~1-2 ألف token)، فلا قصاصات هنا
        console.log(`[invoice-extract] PDF تلقائي: إعادة النص بالأقوى (${String(d.problem).slice(0, 80)})`);
        imgLog.retried = true; imgLog.retryPart = 'text';
        try {
          const again = await ask(AI_MODELS.strong, 'invoice-pdf-retry');
          if (again.length) raw = again;
        } catch (e) {
          console.error('[invoice-extract] إعادة PDF بالأقوى:', String(e?.message || '').slice(0, 120));
        }
      }
    }
  }
  if (!raw.length) {
    // ممسوح ضوئياً، أو تعذّر فهم نصّه ⇒ الملف نفسه للذكاء (صفحاته تُقرأ كصور)
    imgLog.pdf.how = pdf.hasText ? 'text+native' : 'native';
    const basePrompt = card ? `${CARD_BASE_PROMPT}${card.prompt}` : INVOICE_PROMPT;
    guardPrompt = basePrompt;
    const feature = card ? 'invoice-read-card' : 'invoice-read';
    const mode = modelMode || await getAiMode(feature);
    imgLog.mode = imgLog.mode || mode;
    const text = await callAI([`${basePrompt}${note}`, { inlineData: { mimeType: 'application/pdf', data: buf.toString('base64') } }],
      { timeoutMs: 70_000, maxTotalMs: left(), thinkingBudget: 0, feature, model: mode === 'lite' ? AI_MODELS.lite : AI_MODELS.strong });
    raw = card ? parseCardReply(text, parseInvoiceJson) : parseInvoiceJson(text);
    // صناديق صفحة PDF لا تقابل صورة تُعرض في المراجعة
    for (const r of raw) { r.box = null; r.box_customer = null; r.box_header = null; }
  }
  const { rows } = cleanInvoiceRows(raw, { idx, guardPrompt, rotated: 0, card, warehouseHint });
  if (purpose === 'match' && fallbackPharmacy && rows.length && !rows.some(r => r.pharmacy)) {
    for (const r of rows) r.pharmacy = fallbackPharmacy;
  }
  return rows;
}

/**
 * Extract sale rows from one or more invoice images — or PDF files — via Gemini.
 * Returns flat, UNSAVED rows for the user to review before saving.
 * @param {{ mimeType: string, base64: string }[]} images صور أو ملفات PDF (النوع يُكشف من البايتات)
 * @param {object} [opts]
 *   extraContext     نص حرّ أرسله صاحب الصورة (كابشن رسالة بوت مثلاً) يُلحَق بالبرومبت كسياق
 *                    مساعد. حين لا يُمرَّر يبقى نص البرومبت مطابقاً حرفياً — مسار /extract-invoice سليم.
 *   warehouseHint    اسم المذخر حين يُعرف من مصدر الصورة (كروب/رقم مذخر) ⇒ بطاقته مباشرة، بلا
 *                    أي سؤال أو توكن عن المذخر، ويُكتب في الصفوف.
 *   purpose          'sales' (الافتراضي — مبيعات تُراجَع: الصيدلية مهمّة، كما كان) |
 *                    'compare' (فاتورة لطلبية معروفة: الأصناف والكميات فقط) |
 *                    'match' (تخمين الطلبية بين المفتوحة: اسم الفحص السريع يكفي).
 *   fallbackPharmacy اسم الزبون من الفحص السريع (match) — بدل نداءات سطر الزبون.
 *   priorCalls       نداءات سبقت القراءة لنفس الصورة (الفحص السريع) — تُضمّ لسجلّها.
 *   modelMode        'auto'|'strong'|'lite' — يتجاوز إعداد «استهلاك الذكاء» لقراءة هذه الصور
 *                    (زر «تحليل الصور» لكروب المندوبين). null = الإعداد العام.
 * @returns {Promise<object[]>}
 */
export async function extractInvoiceRows(images, {
  extraContext, budgetMs, logContext = null, warehouseHint = null,
  purpose = 'sales', fallbackPharmacy = null, priorCalls = null, modelMode = null,
} = {}) {
  if (!Array.isArray(images) || images.length === 0) {
    throw new AppError('لم يتم إرسال أي صورة.', 400, 'NO_IMAGES');
  }
  const why = PURPOSES.has(purpose) ? purpose : 'sales';
  // 190s: stay under Nginx's 300s proxy timeout. Callers outside an HTTP request
  // (the bots) pass a larger budget — otherwise the tail of a 10-photo album is
  // silently skipped by the `break` below.
  const OVERALL_BUDGET_MS = budgetMs ?? 190_000;
  const started = Date.now();
  const left = () => OVERALL_BUDGET_MS - (Date.now() - started);
  const allRows = [];
  let processed = 0;
  let lastErr = null;

  // Process each image separately so multi-invoice uploads keep per-image header
  // details (warehouse / invoiceNumber / date / pharmacy / area). `_imageIndex`
  // lets the UI link each row back to the invoice photo it came from.
  for (let idx = 0; idx < images.length; idx++) {
    if (left() <= 0) break;
    // كل نداءات هذه الصورة (فحص سريع، اتجاه، قراءة، إصلاح، سطر زبون) تُجمع في imgCalls لسجلّها.
    const imgCalls = idx === 0 && Array.isArray(priorCalls) ? [...priorCalls] : [];
    const imgStarted = Date.now();
    const imgLog = { card: null, mode: null, retried: false, retryPart: null, rows: [], kind: 'photo', orient: null, pdf: null };
    const readKey = randomUUID(); // يُلصق بالصفوف فيربط سجلّ الصورة بالطلبيات المُنشأة منها
    const fileBuf = Buffer.from(images[idx].base64 || '', 'base64');
    let imgErr = null;
    try {
      await aiCallScope.run(imgCalls, async () => {
        const opts = { idx, warehouseHint, extraContext, purpose: why, fallbackPharmacy, left, imgLog,
          modelMode: ['auto', 'strong', 'lite'].includes(modelMode) ? modelMode : null };
        let imageRows;
        if (isPdf(fileBuf)) {
          imgLog.kind = 'pdf';
          imageRows = await readInvoicePdf(fileBuf, opts);
        } else {
          imageRows = await readInvoiceImage(images[idx], opts);
        }
        for (const r of imageRows) r._readKey = readKey;
        imgLog.rows = imageRows;
        allRows.push(...imageRows);
        processed++;
      });
    } catch (err) {
      imgErr = err;
      lastErr = err;
      console.error('[invoice-extract] image failed:', String(err?.message || '').slice(0, 200));
    }
    saveInvoiceReadLog({
      ctx: logContext || {}, calls: imgCalls, image: fileBuf, kind: imgLog.kind,
      rows: imgLog.rows, card: imgLog.card, mode: imgLog.mode, retried: imgLog.retried, retryPart: imgLog.retryPart,
      ok: !imgErr && imgLog.rows.length > 0, error: imgErr?.message || (imgLog.rows.length ? null : 'لا أصناف'),
      durationMs: Date.now() - imgStarted, readKey,
      extra: { orient: imgLog.orient, pdf: imgLog.pdf, purpose: why === 'sales' ? undefined : why },
    });
  }

  if (processed === 0 && lastErr) {
    throw new AppError('تعذّر تحليل الفاتورة عبر الذكاء الاصطناعي. جرّب صورة أوضح أو أدخل البيانات يدوياً.', 502, 'AI_EXTRACT_FAILED');
  }
  return allRows;
}

/**
 * ميزة "استخراج ايتماتي المعينة فقط": تُهمِل فقط صفوف الاستخراج التي لا تشبه
 * أي ايتم من ايتمات المستخدم المعيّنة له (UserItemAssignment) إطلاقاً —
 * الباقي يُبقى ليصل إلى شبكة المراجعة.
 *
 * ثلاث حالات حسب resolveItemName:
 *  - alias/exact/high (مرشّح واحد واثق) → توحَّد الاسم فوراً مع الايتم المعيّن.
 *  - medium (تشابه لكن أكثر من مرشّح محتمل، أو تشابه غير قاطع) → يُبقى الصف
 *    باسمه كما استُخرج بلا تخمين، ليسأل عنه فحص الأسماء قبل الحفظ
 *    (checkManualNames / نافذة «أسماء متشابهة») لاحقاً — لا نخمّن هنا ولا نُهمِل
 *    صفاً قد يكون فعلاً أحد ايتمات المستخدم فقط لأن التشابه لم يكن قاطعاً.
 *  - none (لا تشابه إطلاقاً) → يُهمَل، هذا هو المقصود الفعلي بـ"غير معيّن لي".
 *
 * بلا تعيينات محفوظة للمستخدم = بلا تقييد (كل الصفوف تُبقى كما استُخرجت)، نفس
 * اصطلاح resolveEffectiveItemIds — تعيين فارغ لا يعني "صفر ايتمات".
 *
 * @param {object[]} rows نتيجة extractInvoiceRows
 * @param {number|null} userId
 * @returns {Promise<{ rows: object[], droppedCount: number }>}
 */
export async function filterRowsToAssignedItems(rows, userId) {
  const catalog = await getAssignedItemsCatalog(userId);
  if (!catalog) return { rows, droppedCount: 0 }; // بلا تعيينات = بلا تقييد
  const catalogById = new Map(catalog.map(c => [c.id, c]));
  const ctx = { catalog, catalogById, aliasMap: new Map() };

  const kept = [];
  for (const row of rows) {
    const name = String(row.item ?? '').trim();
    if (!name) continue;
    const r = await resolveItemName(name, ctx);
    if (r.canonicalItem) {
      row.item = r.canonicalItem.name; // ثقة عالية — توحيد مباشر مع الايتم المعيّن
      kept.push(row);
    } else if (r.suggestions.length > 0) {
      // تشابه غير قاطع — يُبقى كما استُخرج، سيُسأل عنه المستخدم لاحقاً قبل الحفظ
      kept.push(row);
    }
    // else: لا تشابه إطلاقاً مع ايتمات المستخدم المعيّنة → يُهمَل
  }
  return { rows: kept, droppedCount: rows.length - kept.length };
}

/**
 * فحص أسماء الايتمات والشركات قبل حفظ صفوف الإدخال اليدوي / فاتورة الصورة.
 *
 * لا يكتب شيئاً — يُرجع لكل اسم حالته كي تسأل الواجهة المستخدم عند الشك بدل أن
 * يقرّر النظام صامتاً. الحالات:
 *   exact : تطابق تام أو قاعدة توحيد محفوظة → يُوحَّد الاسم بلا سؤال
 *   ask   : تشابه غير قاطع (مرشّح واحد أو أكثر) → يؤكّد المستخدم
 *   new   : لا شبيه → يُضاف كاسم جديد بلا سؤال
 *
 * ملاحظة على «مرشّح واحد»: مسار رفع الإكسل يربطه تلقائياً (ثقة high)، لكن هنا
 * نسأل عنه أيضاً — فأسماء الفواتير تأتي من قراءة صورة وقد تُخطئ حرفاً، والسؤال
 * مرة واحدة أرخص من مبيعات تُنسب لايتم خاطئ.
 *
 * نطاق مطابقة الايتمات: الايتمات المعيَّنة للمستخدم إن وُجدت (وهي ما يعنيه
 * المستخدم بـ«ايتماته»)، وإلا كتالوج شركاته العلمية — نفس اصطلاح
 * resolveEffectiveItemIds: تعيين فارغ لا يعني صفر ايتمات.
 *
 * @param {object}   opts
 * @param {object[]} opts.rows   صفوف فيها { item, company }
 * @param {number|null} opts.userId
 * @returns {Promise<{ items: object[], companies: object[], scope: string }>}
 */
export async function checkManualNames({ rows, userId = null }) {
  const list = Array.isArray(rows) ? rows : [];
  const uniq = key => [...new Set(list.map(r => String(r?.[key] ?? '').trim()).filter(Boolean))];
  const itemNames    = uniq('item');
  const companyNames = uniq('company').filter(c => !isPlaceholderCompanyValue(c));

  // ── سياق الايتمات ──
  let ctx = null;
  let scope = 'none';
  const assigned = await getAssignedItemsCatalog(userId);
  if (assigned && assigned.length > 0) {
    ctx = { catalog: assigned, catalogById: new Map(assigned.map(c => [c.id, c])), aliasMap: new Map() };
    scope = 'assigned';
  } else if (userId) {
    const ua = await prisma.userCompanyAssignment.findMany({ where: { userId }, select: { companyId: true } });
    const ids = ua.map(c => c.companyId).filter(Boolean);
    ctx = await loadResolutionContext({ scientificCompanyIds: ids, userId });
    scope = ids.length > 0 ? 'catalog' : 'user-items';
  }

  const items = [];
  for (const raw of itemNames) {
    if (!ctx || ctx.catalog.length === 0) { items.push({ raw, status: 'new', suggestions: [] }); continue; }
    const r = await resolveItemName(raw, ctx);
    if (r.confidence === 'alias' || r.confidence === 'exact') {
      items.push({ raw, status: 'exact', canonical: r.canonicalItem, suggestions: [] });
    } else if (r.suggestions.length > 0) {
      items.push({ raw, status: 'ask', suggestions: r.suggestions.slice(0, 5) });
    } else {
      items.push({ raw, status: 'new', suggestions: [] });
    }
  }

  // ── الشركات: تُطابَق مع شركات المستخدم القائمة (نموذج Company لا الكتالوج العلمي) ──
  const existingCompanies = userId ? await getAllCompanies(userId) : [];
  const companies = [];
  for (const raw of companyNames) {
    const key = normalizeItemKey(raw);
    const exact = existingCompanies.find(c => normalizeItemKey(c.name) === key);
    if (exact) {
      companies.push({ raw, status: 'exact', canonical: { id: exact.id, name: exact.name }, suggestions: [] });
      continue;
    }
    const cands = existingCompanies
      .filter(c => areSimilar(raw, c.name))
      .map(c => ({ id: c.id, name: c.name, sim: similarity(key, normalizeItemKey(c.name)) }))
      .sort((a, b) => b.sim - a.sim)
      .slice(0, 5);
    companies.push({ raw, status: cands.length > 0 ? 'ask' : 'new', suggestions: cands });
  }

  return { items, companies, scope };
}

/**
 * يجمع نطاق مدير الشركة/قائد الفريق (شركاته، ايتماته المعيّنة، أسماء فريقه)
 * لبناء نموذج إكسل مذاخر خاص به — نفس مصادر النطاق المستعملة في فحص الأسماء
 * أعلاه (UserCompanyAssignment و getAssignedItemsCatalog) بالإضافة لفريق
 * المدير عبر getManagerRoster (managerRoster.js) الذي يحدّد نطاق الاستيراد
 * بالفعل في صفحات أخرى (Pharmacy Net، تحليل الكولات).
 *
 * @param {{id:number, role:string}} user
 * @returns {Promise<{ reps: string[], items: string[], companies: string[] }>}
 */
/**
 * ايتمات المستخدم المعيّنة مع سعر المذخر المعروف لكل منها (Item.warehousePrice،
 * وإلا Item.price كبديل) — تُستعمل لملء السعر تلقائياً حين يُترك حقلا السعر
 * فارغين في نموذج المذاخر، فلا حاجة لكتابة سعر معروف أصلاً عند التطبيق.
 * @param {number} userId
 * @returns {Promise<{name:string, unitPrice:number|null}[]>}
 */
export async function getWarehouseGapItemCatalog(userId) {
  const assigned = await getAssignedItemsCatalog(userId);
  if (!assigned || assigned.length === 0) return [];
  const rows = await prisma.item.findMany({
    where:  { id: { in: assigned.map(a => a.id) } },
    select: {
      name: true, price: true, warehousePrice: true,
      scientificCompany: { select: { name: true } },
      company:           { select: { name: true } },
    },
  });
  return rows.map(r => ({
    name:        r.name,
    unitPrice:   r.warehousePrice ?? r.price ?? null,
    companyName: r.scientificCompany?.name ?? r.company?.name ?? null,
  }));
}

/**
 * محافظة/محافظات عمل فريق المدير — تُشتق من مناطق مندوبيه الفعلية
 * (resolveEffectiveAreaIds لكل مندوب ← Area.province)، لا من إعداد صريح، لأن
 * لا تعيين محافظة مباشر على المدير نفسه. تُستعمل حصراً لتضييق قائمة اقتراح
 * المذاخر (StockWarehouse.region نص حر بلا ربط بـArea/Province) على محافظة
 * الفريق بدل كل مذاخر المكتب المشترك (قد تضم محافظات فرق أخرى بنفس المكتب).
 * @param {{userId:number, linkedRepId:number|null}[]} reps
 * @returns {Promise<{id:number,name:string}[]>}
 */
async function provincesForRoster(reps) {
  if (!reps || reps.length === 0) return [];
  const areaIdSets = await Promise.all(
    reps.map(r => resolveEffectiveAreaIds(r.userId, { linkedRepId: r.linkedRepId }).catch(() => [])),
  );
  const areaIds = [...new Set(areaIdSets.flat())];
  if (areaIds.length === 0) return [];
  const areas = await prisma.area.findMany({
    where:  { id: { in: areaIds } },
    select: { province: { select: { id: true, name: true } } },
  });
  const map = new Map();
  for (const a of areas) if (a.province) map.set(a.province.id, a.province);
  return [...map.values()];
}

export async function getWarehouseGapScope(user) {
  const [userCompanies, itemCatalog, roster, ledgerWarehouses] = await Promise.all([
    prisma.userCompanyAssignment.findMany({ where: { userId: user.id }, select: { company: { select: { name: true } } } }),
    getWarehouseGapItemCatalog(user.id),
    getManagerRoster(user, { includeTeamLead: true }),
    // قائمة مذاخر اقتراحية فقط (دفتر رصيد المذاخر) — لا تقييد، راجع buildWarehouseGapWorkbook.
    resolveLedgerScope(user).then(({ readIds }) => readIds.length ? getWarehouses(readIds) : []).catch(() => []),
  ]);

  const companies = [...new Set(userCompanies.map(c => c.company?.name).filter(Boolean))].sort((a, b) => a.localeCompare(b, 'ar'));
  const items = [...new Set(itemCatalog.map(i => i.name).filter(Boolean))].sort((a, b) => a.localeCompare(b, 'ar'));
  const reps = [...new Set(roster.reps.map(r => r.name).filter(Boolean))].sort((a, b) => a.localeCompare(b, 'ar'));

  // تضييق المذاخر على محافظة فريق المدير إن أمكن تحديدها — وإلا كل مذاخر
  // الدفتر المشترك كما كانت (احتياط آمن، لا قائمة فارغة بسبب بيانات ناقصة).
  let scopedWarehouses = ledgerWarehouses;
  const teamProvinces = await provincesForRoster(roster.reps).catch(() => []);
  if (teamProvinces.length > 0) {
    const targetKeys = teamProvinces.map(p => normalizeAreaName(p.name));
    const filtered = ledgerWarehouses.filter(w => {
      const regionKey = normalizeAreaName(w.region || '');
      return regionKey && targetKeys.some(t => regionKey.includes(t) || t.includes(regionKey));
    });
    if (filtered.length > 0) scopedWarehouses = filtered;
  }
  const warehouses = [...new Set(scopedWarehouses.map(w => w.name).filter(Boolean))].sort((a, b) => a.localeCompare(b, 'ar'));

  // ربط الايتم بشركته (لعمود الشركة التلقائي في النموذج) — أول شركة لكل ايتم.
  const itemCompanyMap = new Map();
  for (const i of itemCatalog) {
    if (i.name && i.companyName && !itemCompanyMap.has(i.name)) itemCompanyMap.set(i.name, i.companyName);
  }
  const itemCompanies = [...itemCompanyMap.entries()]
    .map(([item, company]) => ({ item, company }))
    .sort((a, b) => a.item.localeCompare(b.item, 'ar'));

  // عمود «المحافظة» في كوديشن «مندوبين المحافظات» — الأسماء الرسمية كما تطابقها التقارير.
  const provinces = (await prisma.province.findMany({ select: { name: true } }).catch(() => []))
    .map(p => p.name).filter(Boolean).sort((a, b) => a.localeCompare(b, 'ar'));

  return { reps, items, companies, warehouses, itemCompanies, provinces };
}

/**
 * يبني ملف الإكسل الخاص بمستخدم واحد (Buffer جاهز للتنزيل).
 * @param {{id:number, role:string, displayName?:string, username?:string}} user
 */
export async function buildWarehouseGapTemplateForUser(user, { withProvince = false } = {}) {
  const scope = await getWarehouseGapScope(user);
  // عمود المحافظة لنموذج «مندوبين المحافظات» وحده — نموذج بغداد يبقى كما هو.
  const buffer = await buildWarehouseGapWorkbook({ ...scope, provinces: withProvince ? scope.provinces.filter(p => p.trim() !== 'بغداد') : [] });
  const who = (user.displayName || user.username || 'مستخدم').replace(/[\\/:*?"<>|]/g, '').trim();
  return { buffer, filename: `${withProvince ? 'نموذج لكوديشن المحافظات' : 'نموذج مبيعات مذاخر'} - ${who}.xlsx` };
}

/**
 * يقرأ ملف نموذج المذاخر المُعبَّأ ويُرجع صفوفاً بشكل صفوف insertManualSales —
 * بلا كتابة في قاعدة البيانات (معاينة فقط، يُستدعى قبل /api/sales/manual).
 *
 * للصفوف التي تُركت فيها "سعر الوحدة" و"القيمة الإجمالية" فارغتين معاً (لأن
 * الايتم يُختار من قائمة منسدلة، لا حاجة لمعرفة سعره يدوياً)، يُستكمل السعر من
 * Item.warehousePrice/price المسجَّل لذلك الايتم ضمن ايتمات المستخدم المعيّنة.
 * إن لم يكن له سعر مسجَّل، يبقى الحقلان فارغين مع تنبيه يطلب إدخال السعر يدوياً.
 *
 * @param {Buffer} buffer
 * @param {number|null} userId
 */
export async function parseWarehouseGapFile(buffer, userId = null) {
  const parsed = parseWarehouseGapWorkbook(buffer);
  const { warnings, format = 'template' } = parsed;
  if (format === 'tasks' && parsed.rows.length) {
    // تهجئة المسوقين الأصلية في دوفايد — زر «D» في مسوقي المحافظات يبحث بها (لا يرمي)
    await recordExternalRepNames(DOFIED, parsed.rows.map(r => r.repName));
    warnings.push(...await linkMarketerDofiedIds(parsed.repIds, userId));
    await attachTaskProvinces(parsed.rows, warnings);
  }
  if (parsed.rows.length === 0 || !userId) return { rows: parsed.rows, warnings, format };
  // أسماء اعتمدها المستخدم بالتعديل من «لكوديشن المسوق» (صفوف المحافظات فقط)
  const ruled = applyRulesToRows(parsed.rows, await loadMarketerRules(userId));
  if (ruled.changed) warnings.push(`طُبّقت الأسماء المعتمدة على ${ruled.changed} صف.`);
  // منطقة الطلبية: منطقة من مناطق محافظتها إن ذُكرت في عمود المنطقة، وإلا اسم المحافظة (provinceAreaMatch.js)
  const rows = applyProvinceAreas(ruled.rows, await loadProvinceAreaIndex()).map(({ areaLocked, ...r }) => r);

  const needsPrice   = rows.some(r => !r.unitPrice && !r.totalValue);
  const needsCompany = rows.some(r => !r.company);
  if (!needsPrice && !needsCompany) return { rows, warnings, format };

  const catalog = await getWarehouseGapItemCatalog(userId);
  const byKey = new Map(catalog.map(i => [normalizeItemKey(i.name), i]));

  // الشركة تُستكمل من الايتم إن تُركت فارغة (احتياط لو لم تُحسب الصيغة عند التعبئة)،
  // والسعر يُستكمل كما كان.
  // تنبيه واحد لكل ايتم بلا سعر (ملف طلبيات المسوقين: آلاف الصفوف بلا سعر — تُسعَّر في النافذة بعد «مطابقة الأسماء»).
  const unpriced = new Set();
  const enriched = rows.map(r => {
    const cat = byKey.get(normalizeItemKey(r.item));
    const withCompany = !r.company && cat?.companyName ? { ...r, company: cat.companyName } : r;
    if (withCompany.unitPrice || withCompany.totalValue) return withCompany;
    const price = cat?.unitPrice;
    if (price == null) { unpriced.add(r.item); return withCompany; }
    return { ...withCompany, unitPrice: price, totalValue: price * r.quantity };
  });
  if (unpriced.size && format !== 'tasks') {
    warnings.push(`${unpriced.size} ايتم بلا سعر مذخر مسجَّل (${[...unpriced].slice(0, 5).join('، ')}${unpriced.size > 5 ? '…' : ''}) — أدخل السعر يدوياً قبل الحفظ.`);
  }

  return { rows: enriched, warnings, format };
}

/**
 * ملف مهام المسوقين بلا عمود محافظة: المحافظة من اسم المندوب («… - مسوقين -
 * الديوانية»، «… فارمسي الكوت»)، وإلا من اسم المذخر ثم الصيدلية — بالاسم الرسمي
 * (الكوت ← واسط) كي تُجمَّع مع مبيع المحافظة نفسها في المقارنة.
 */
async function attachTaskProvinces(rows, warnings) {
  const lookup = buildProvinceLookup(await prisma.province.findMany({ select: { id: true, name: true, aliases: true } }));
  const missing = new Set();
  for (const r of rows) {
    // عمود محافظة صريح (ملف الصفوف المتجاوزة بعد ملئه) يسبق الاستنتاج من الاسم.
    if (r.province) {
      const p = matchProvinceName(r.province, lookup) || provinceFromText(`_ - ${r.province}`, lookup);
      if (p) r.province = p.name;
      continue;
    }
    const p = provinceFromText(r.repName, lookup) || provinceFromText(r.warehouse, lookup) || provinceFromText(r.pharmacy, lookup);
    if (p) r.province = p.name;
    else missing.add(r.repName);
  }
  if (missing.size) {
    warnings.push(`لم تُعرف المحافظة من اسم ${missing.size} مندوب (${[...missing].slice(0, 5).join('، ')}${missing.size > 5 ? '…' : ''}) — صفوفهم تُتجاوز عند الحفظ، أو حدّد محافظتها في الجدول.`);
  }
}

// ─── مبيعات يدوية داخل ملف ميركاتو: كتابة القيم تحت ترويسات الملف الفعلية ───
// كانت الصفوف اليدوية تحمل مفاتيح إنجليزية (invoiceNumber/warehouse/…) فتظهر في
// محرّر ملف ميركاتو أعمدةً فارغة: رقم طلبية المذخر وحالتها والمذخر والبونص
// والسعر واسم المادة بالمكتب كلها فارغة، والمندوب «وليد» (حساب الكروب) لا العلمي
// المختار. الآن تُكتب القيم تحت **ترويسات الملف نفسه** (تُقرأ من صفوفه الأصلية).
const MERCATO_DEFAULT_HEADERS = {
  orderNumber: 'رقم طلبية المذخر', orderStatus: 'حالة طلبية المذخر', date: 'أنشات بتاريخ',
  customer: 'اسم الشركة', area: 'المنطقة', repName: 'اسم المندوب', company: 'الصنف',
  item: 'اسم المادة بالمكتب', quantity: 'الكمية', bonusQty: 'كمية البونص', unitPrice: 'السعر',
  totalValue: 'المجموع الكلي', warehouse: 'اسم المذخر',
};
/** حالة طلبية المذخر لكل الفواتير المحلَّلة — «جاهزة للتسليم» تُحتسب مبيعاً في رصيد المذاخر. */
/**
 * فهرس أسماء المندوبين الموجودين فعلاً في الملف. المندوب العلمي المختار عند التحليل
 * يُكتب غالباً مختصراً («حسين قحطان») بينما الملف يحمل الاسم كما يسجّله ميركاتو
 * («حسين قحطان العبيدي») — فيظهر الاسمان كمندوبَين مختلفَين في الملف ذاته.
 */
export async function loadFileRepIndex(fileId) {
  if (!fileId) return null;
  const groups = await prisma.sale.groupBy({ by: ['representativeId'], where: { uploadedFileId: Number(fileId) } });
  const ids = groups.map(g => g.representativeId).filter(Boolean);
  if (!ids.length) return null;
  const reps = await prisma.medicalRepresentative.findMany({ where: { id: { in: ids } }, select: { id: true, name: true } });
  if (!reps.length) return null;
  const index = buildRepIndex(reps);
  // [1211c] أسماء أشخاص مسجّلين (مندوبون علميون ومسوقون وحسابات) — اسم في الملف يخصّ شخصاً
  // مسجّلاً آخر لا يُطابَق عليه (بابل 2026-12-11: «حسن خالد» العلمي صار «حسن خالد سامي» المسوق).
  const [sci, users] = await Promise.all([
    prisma.scientificRepresentative.findMany({ where: { isActive: true }, select: { name: true } }),
    prisma.user.findMany({ where: { isActive: true }, select: { displayName: true, username: true } }),
  ]);
  const regKey = (n) => normalizeItemKey(repCoreName(String(n ?? '')) || String(n ?? ''));
  // [1215] اسم الدخول اسمٌ مسجّل أيضاً: حساب أُعيدت تسميته («حسين علي» ← «حسين فاضل») تبقى طلبياته
  // القديمة باسمه السابق = اسم دخوله، وبدونه مُدَّ «حسين علي» (ذي قار) إلى «حسين علي عبدالله» (الرصافة).
  index._registered = new Set([...sci.map(r => r.name), ...users.flatMap(u => [u.displayName, u.username])].map(regKey).filter(Boolean));
  // اسم الدخول ← الاسم الحالي، حين لا يكون اسم الدخول اسماً حالياً لأحد (وإلا فهو ملتبس).
  const displayKeys = new Set(users.map(u => regKey(u.displayName)).filter(Boolean));
  const loginToCurrent = new Map(), clash = new Set();
  for (const u of users) {
    const lk = regKey(u.username), cur = String(u.displayName ?? '').trim();
    if (!lk || !cur || lk === regKey(cur) || displayKeys.has(lk)) continue;
    if (loginToCurrent.has(lk) && loginToCurrent.get(lk) !== cur) clash.add(lk); else loginToCurrent.set(lk, cur);
  }
  for (const k of clash) loginToCurrent.delete(k);
  index._loginToCurrent = loginToCurrent;
  return index;
}

/** هل الاسمان لشخصين مسجّلين مختلفين (مندوب علمي/مسوّق/حساب)؟ يحتاج فهرس loadFileRepIndex. */
export function areDifferentRegisteredPeople(a, b, index) {
  const key = (n) => normalizeItemKey(repCoreName(String(n ?? '')) || String(n ?? ''));
  const ka = key(a), kb = key(b);
  return !!ka && !!kb && ka !== kb && !!index?._registered?.has(ka) && index._registered.has(kb);
}

/** الاسم المطابق في الملف إن وُجد مرشّح واحد بلا لبس، وإلا الاسم كما هو. */
export function alignRepToFile(name, index) {
  const core = repCoreName(String(name ?? '')) || String(name ?? '').trim();
  if (!core || !index) return core;
  const m = matchRepName(core, index);
  const coreKey = normalizeItemKey(core);
  const otherPerson = (n) => { const k = normalizeItemKey(repCoreName(n) || n); return k !== coreKey && !!index._registered?.has(k) && index._registered.has(coreKey); };
  // [1211c] «فاضل عباس» ≠ «عباس فاضل»: مطابقة «تامة» بترتيب آخر لاسم شخص مسجّل آخر لا تُعتمد.
  if (m.status === 'exact' && m.rep?.name) return otherPerson(m.rep.name) ? core : m.rep.name;
  // «حسين قحطان» ⊂ «حسين قحطان العبيدي»: matchRepName يُعيد 'ask' باقتراحات. نحسم
  // تلقائياً فقط حين يتفرّد مرشّح (أو يتطابق الاسم الأول والثاني حرفياً كحسابين لنفس
  // الشخص)، أما لبس بين شخصين مختلفين فيبقى الاسم كما اختاره المراجِع.
  // والمرشّح يجب أن يبدأ بالاسم المختار كلمةً بكلمة: كلمة زائدة في الوسط تعني أباً آخر.
  const top = (m.suggestions || []).filter(x => x.score >= 0.7 && isNamePrefixOf(core, x.name) && !otherPerson(x.name));
  if (!top.length) return core;
  const names = new Set(top.map(x => normalizeItemKey(x.name)));
  const lead = top[0], second = top.find(x => normalizeItemKey(x.name) !== normalizeItemKey(lead.name));
  if (names.size === 1 || !second || lead.score - second.score >= 0.15) return lead.name;
  return core;
}

/**
 * هل rawData.source يخصّ صفاً أُدخل يدوياً أو من فاتورة/طلبية؟ المسار اليدوي يكتب
 * 'manual-invoice' أما طلبيات البوت فتكتب 'telegram-order' / 'viber-order'
 * (ManualSalesModal يضيف اللاحقة -order). الاقتصار على القيمة الأولى كان يُسقط
 * صفوف البوت من ترجمة أعمدة المحرّر ومن التصدير ومن الترحيل.
 */
// 'warehouse-gap-template' = صفوف إكسل الكوديشن (WarehouseGapImportModal) — نفس
// المفاتيح الإنجليزية المساعدة، فتُعامَل مثلها في المحرّر واكتشاف الترويسات.
export const isManualInvoiceSource = (src) => src === 'manual-invoice' || src === 'warehouse-gap-template' || /-order$/.test(String(src ?? ''));

export const MERCATO_READY_STATUS = 'جاهزة للتسليم';

/** ترويسات ميركاتو للملف الهدف، أو null إن لم يكن ملف ميركاتو. */
export async function resolveMercatoHeaders(target, userId) {
  let sourceSystem = (target.sourceSystem === 'mercato' || target.condition) ? 'mercato' : null;
  const keys = [];
  if (target.fileId) {
    const file = await prisma.uploadedFile.findFirst({
      where: { id: Number(target.fileId), userId }, select: { id: true, sourceSystem: true },
    });
    if (!file) return null; // يُرفض لاحقاً بخطأ «الملف غير موجود»
    sourceSystem = file.sourceSystem || sourceSystem;
    const sample = await prisma.sale.findMany({
      where: { uploadedFileId: file.id }, select: { rawData: true }, orderBy: { id: 'asc' }, take: 60,
    });
    const seen = new Set();
    for (const row of sample) {
      let raw; try { raw = JSON.parse(row.rawData || '{}'); } catch { continue; }
      if (isManualInvoiceSource(raw?.source)) continue; // مفاتيحنا لا تُحدّد الترويسات
      for (const k of Object.keys(raw)) if (!k.startsWith('_') && !seen.has(k)) { seen.add(k); keys.push(k); }
    }
  }
  const isMercato = sourceSystem === 'mercato' || (keys.length > 0 && detectMercatoFormat(keys));
  if (!isMercato) return null;
  const found = keys.length ? mercatoColumnMap(keys) : {};
  const warehouseKey = keys.find(h => _mHas(h, 'اسم', 'مذخر') && !_mHas(h, 'رقم') && !_mHas(h, 'حال'));
  if (warehouseKey) found.warehouse = warehouseKey;
  return { ...MERCATO_DEFAULT_HEADERS, ...found };
}

/**
 * Persist manual / invoice-extracted sale rows as Sale records — merged into an
 * existing UploadedFile or into a new one. Reuses the same normalization,
 * entity-resolution and rep auto-assignment as the Excel upload path.
 *
 * @param {object}   opts
 * @param {object[]} opts.rows   flat rows: { repName, item, company?, quantity, totalValue, unitPrice?, pharmacy?, warehouse?, area?, date?, invoiceNumber?, bonus? }
 * @param {object}   opts.target { fileId?: number } | { newFileName?: string, sourceCurrency?: 'IQD'|'USD' }
 * @param {number|null} opts.userId
 * @param {string|null} opts.uploadedBy
 * @param {boolean} opts.itemsVerified معرّفات الايتمات حسمها conditionItemGuard — تُعتمد كما هي
 * @param {number|null} opts.actorId من يُسأل عن المناطق غير المعروفة (userId هو مالك الملف وقد يكون حساب الكروب)
 */
export async function insertManualSales({ rows, target = {}, userId = null, uploadedBy = null, rememberItems = [], batchName = null, actorId = null, itemsVerified = false }) {
  const normalizeAr = s => String(s ?? '')
    .trim()
    .replace(/[أإآٱ]/g, 'ا')
    .replace(/ة/g, 'ه')
    .replace(/ـ/g, '')
    .replace(/[ً-ٟ]/g, '')
    .replace(/\s+/g, ' ')
    .trim();

  const mercato = await resolveMercatoHeaders(target, userId);
  // ملف الكوديشن يُطابق أسماء المندوبين بملف ميركاتو الشقيق (هو من يحمل الأسماء
  // كما يسجّلها ميركاتو)، وإلا ظهر «حسين قحطان» و«حسين قحطان العبيدي» مندوبَين.
  const repIndexFileId = target.fileId || (target.condition && userId
    ? (await prisma.uploadedFile.findFirst({
        where: { userId, sourceSystem: 'mercato', isCumulative: true, NOT: { mergeGroup: { endsWith: `|${CONDITION_VARIANT}` } } },
        orderBy: { id: 'asc' }, select: { id: true },
      }))?.id
    : null);
  const fileRepIndex = (mercato && repIndexFileId) ? await loadFileRepIndex(repIndexFileId).catch(() => null) : null;

  // ── 1. Coerce + validate incoming rows ──
  const areaLabels = new Map(); // الاسم كما كُتب — لسؤال المستخدم عنه
  const validRows = [];
  for (const r of (Array.isArray(rows) ? rows : [])) {
    const quantity  = Math.abs(Number(r.quantity) || 0);
    const unitPrice = Number(r.unitPrice) || 0;
    let totalValue  = Math.abs(Number(r.totalValue) || 0);
    if (!totalValue && unitPrice) totalValue = quantity * unitPrice; // derive if only unit price given
    const itemName = String(r.item ?? '').trim();
    if (!itemName || quantity === 0) continue; // every row needs at least an item + quantity

    // ملف ميركاتو: «اسم المندوب» = المندوب العلمي المختار عند التحليل (لا حساب الكروب).
    // أسماء الحسابات تحمل لاحقة «/ المنطقة ph» فتُسقَط.
    const sciRep = r.scientificRep ? alignRepToFile(r.scientificRep, fileRepIndex) : '';
    const repForRow = (mercato && sciRep) ? sciRep : r.repName;
    const mercatoRaw = {};
    if (mercato) {
      const h = mercato;
      const d = r.date ? parseExcelDate(r.date) : null;
      const cleanPharmacy = r.pharmacy ? cleanPharmacyName(r.pharmacy) : '';
      const price = unitPrice || (quantity ? Math.round((totalValue / quantity) * 100) / 100 : 0);
      mercatoRaw[h.orderNumber] = r.invoiceNumber ?? '';
      mercatoRaw[h.orderStatus] = MERCATO_READY_STATUS;
      mercatoRaw[h.date]        = d instanceof Date && !isNaN(d) ? d.toISOString().slice(0, 10) : '';
      mercatoRaw[h.customer]    = cleanPharmacy;   // «اسم الشركة» في ميركاتو = الصيدلية المشترية
      mercatoRaw[h.area]        = r.area ?? '';
      mercatoRaw[h.repName]     = repForRow ?? '';
      mercatoRaw[h.company]     = r.company || ''; // «الصنف» = الشركة المصنّعة لا اسم المادة
      mercatoRaw[h.item]        = itemName;        // «اسم المادة بالمكتب»
      mercatoRaw[h.quantity]    = quantity;
      mercatoRaw[h.bonusQty]    = Number(r.bonus) || 0; // 0 حين لا بونص
      mercatoRaw[h.unitPrice]   = price || '';
      mercatoRaw[h.totalValue]  = totalValue;
      mercatoRaw[h.warehouse]   = r.warehouse ?? '';
      mercatoRaw._mercatoShaped = true;
    }

    const rawData = JSON.stringify({
      ...mercatoRaw,
      invoiceNumber: r.invoiceNumber ?? null,
      warehouse:     r.warehouse ?? null,
      pharmacy:      r.pharmacy ?? null,
      unitPrice:     unitPrice || null,
      bonus:         r.bonus ?? null,
      company:       r.company ?? null,
      notes:         r.notes ?? null,
      // المندوب العلمي صاحب الطلبية (من طلبيات البوت) — لا عمود مُهيكَل له في
      // Sale، فيُحفَظ في rawData كبقية حقول الفاتورة (المذخر/البونص/رقم الفاتورة).
      scientificRep: r.scientificRep ?? null,
      // نص المنطقة الأصلي حين استُبدل بمنطقة موجودة/اسم المحافظة (conditionAreaGuard.js).
      ...(r.areaRaw && String(r.areaRaw).trim() !== String(r.area ?? '').trim() ? { _areaBefore: String(r.areaRaw).trim() } : {}),
      // الايتم كما كُتب في الطلبية حين رُبط بايتم باسم آخر (conditionItemGuard.js).
      ...(r.itemRaw ? { _itemBefore: String(r.itemRaw).trim() } : {}),
      // محافظة الصف (كوديشن «مندوبين المحافظات») — التقارير تقرأ مفتاح province حين
      // لا محافظة لمنطقة الصف (resolveRawProvinceName / loadProvinceResolver).
      province:      String(r.province ?? '').trim() || null,
      source:        r.source || 'manual-invoice',
      // 'province' = نافذة لكوديشن مسوقي المحافظات — يميّزها للمسح (provinceConditionPurge.js).
      ...(r.channel === 'province' ? { channel: 'province' } : {}),
      ...(r.botOrderId ? { _botOrderId: r.botOrderId } : {}),
    });

    const areaNorm = normalizeAr(r.area);
    if (areaNorm && !areaLabels.has(areaNorm)) areaLabels.set(areaNorm, String(r.area).trim());
    validRows.push({
      itemId:   Number.isInteger(Number(r.itemId)) && Number(r.itemId) > 0 ? Number(r.itemId) : null,
      repName:  normalizeAr(repForRow) || 'غير محدد',
      area:     areaNorm || 'غير محدد',
      // تملأ محافظة منطقة جديدة/بلا محافظة فقط (findOrCreateArea لا يكتب فوق محافظة
      // محفوظة). بلا منطقة لا تُمرَّر، وإلا أُسندت المحافظة لمنطقة «غير محدد» المشتركة.
      province: areaNorm ? (String(r.province ?? '').trim() || undefined) : undefined,
      item:     normalizeAr(itemName),
      company:  (r.company && !isPlaceholderCompanyValue(r.company)) ? normalizeAr(r.company) : undefined,
      customer: r.pharmacy ? normalizeAr(cleanPharmacyName(r.pharmacy)) : undefined, // pharmacy = buyer = Customer (strip prefixes)
      quantity,
      totalValue,
      date:     r.date ? parseExcelDate(r.date) : undefined,
      rawData,
    });
  }

  if (validRows.length === 0) {
    throw new AppError('لا توجد صفوف صالحة للحفظ — كل صف يحتاج اسم مادة وكمية أكبر من صفر.', 422, 'NO_VALID_MANUAL_ROWS');
  }

  // ── 2. Company fuzzy-normalization (same as _finishProcessing) ──
  let sciCompanyIds = [];
  if (userId) {
    const userCompanies = await prisma.userCompanyAssignment.findMany({ where: { userId }, select: { companyId: true } });
    sciCompanyIds = userCompanies.map(c => c.companyId);
    const existingCompanies = await getAllCompanies(userId);
    const incomingCompanies = [...new Set(validRows.map(r => r.company).filter(Boolean))];
    const companyDedup = buildNormalizationMap(incomingCompanies, existingCompanies.map(c => c.name), 'company');
    if (companyDedup.log.length > 0) {
      for (const row of validRows) {
        if (row.company && companyDedup.map[row.company]) row.company = companyDedup.map[row.company];
      }
    }
  }

  // ايتم اختاره المستخدم بمعرّفه من كتالوج المكتب («مطابقة الأسماء» في لكوديشن
  // المحافظات) يُحفَظ عليه حرفياً — المطابقة بالاسم قد تقع على ايتم مكرَّر الاسم في
  // شركة أخرى، أو على ايتم خارج شركات الرافع فيُنشأ مؤقتاً ويسقط من المقارنة.
  // يُقبل فقط ايتم كتالوج حقيقي من شركات الرافع أو مكتبه.
  const pickedIds = [...new Set(validRows.map(r => r.itemId).filter(Boolean))];
  if (pickedIds.length && !itemsVerified) {
    const officeId = userId ? (await prisma.user.findUnique({ where: { id: userId }, select: { officeId: true } }))?.officeId ?? null : null;
    const ok = new Set((await prisma.item.findMany({
      where: {
        id: { in: pickedIds }, isTemp: false,
        OR: [
          { scientificCompanyId: { in: sciCompanyIds } },
          ...(officeId != null ? [{ scientificCompany: { officeId } }] : []),
        ],
      },
      select: { id: true },
    })).map(i => i.id));
    for (const r of validRows) if (r.itemId && !ok.has(r.itemId)) r.itemId = null;
  }
  const itemIdOf = r => r.itemId ?? itemMap[r.item];

  // ── 3. Resolve/create entities (de-duped) ──
  // المحافظة تُكتب على Area لا على Sale — تُشتق لاحقاً عبر Area.provinceId
  const areaProvinceMap = await buildAreaProvinceMap(validRows);
  const uniqueAreas     = [...new Set(validRows.map(r => r.area))];
  // صف بمعرّف ايتم محسوم لا يُطابَق بالاسم (وإلا أُنشئ له ايتم مؤقت بلا داعٍ).
  const uniqueItems     = [...new Set(validRows.filter(r => !r.itemId).map(r => r.item))];
  const uniqueReps      = [...new Set(validRows.map(r => r.repName))];
  const uniqueCustomers = [...new Set(validRows.map(r => r.customer).filter(Boolean))];
  const uniqueCompanies = [...new Set(validRows.map(r => r.company).filter(Boolean))];

  const itemCtx = sciCompanyIds.length > 0
    ? await loadResolutionContext({ scientificCompanyIds: sciCompanyIds, userId })
    : null;

  // منطقة غير معروفة لا تُنشأ: تُعلَّق ويُسأل عنها رافع الملف (saleAreaLink.js)
  const [{ areaMap, held: heldAreas }, itemMap, repMap, customerMap, companyMap] = await Promise.all([
    resolveSaleAreas(uniqueAreas, userId, areaProvinceMap),
    resolveEntities(uniqueItems,     name => findOrCreateItem(name, userId, sciCompanyIds, itemCtx)),
    resolveEntities(uniqueReps,      name => findOrCreateRep(name, userId)),
    resolveEntities(uniqueCustomers, name => findOrCreateCustomer(name, userId)),
    resolveEntities(uniqueCompanies, name => findOrCreateCompany(name, userId)),
  ]);

  // Track temp/unknown items (catalog users only)
  const unknownItems = [];
  if (sciCompanyIds.length > 0) {
    const resolvedItemIds = Object.values(itemMap).filter(Boolean);
    const tempItems = await prisma.item.findMany({ where: { id: { in: resolvedItemIds }, isTemp: true }, select: { name: true } });
    unknownItems.push(...tempItems.map(i => i.name));
  }

  // Link each item to its company (first row that maps item → company)
  if (uniqueCompanies.length > 0) {
    const itemCompanyMap = {};
    for (const row of validRows) {
      if (row.company && row.item && !itemCompanyMap[row.item]) itemCompanyMap[row.item] = row.company;
    }
    await Promise.all(Object.entries(itemCompanyMap).map(([itemName, companyName]) => {
      const itemId = itemMap[itemName], companyId = companyMap[companyName];
      if (itemId && companyId) return prisma.item.updateMany({ where: { id: itemId, companyId: null }, data: { companyId } });
    }).filter(Boolean));
  }

  // ── 4. Currency ──
  let detectedCurrency;
  if (target.sourceCurrency === 'IQD' || target.sourceCurrency === 'USD') {
    detectedCurrency = target.sourceCurrency;
  } else {
    const nonZero = validRows.map(r => r.totalValue || 0).filter(v => v > 0).sort((a, b) => a - b);
    const median = nonZero.length ? nonZero[Math.floor(nonZero.length / 2)] : 0;
    detectedCurrency = median >= 100000 ? 'IQD' : 'USD';
  }

  // ── 5. Resolve destination file (existing → merge, else create new) ──
  let uploadedFile;
  let merged = false;
  if (target.condition && !target.fileId) {
    // ملف الكوديشن: حاوية تراكمية واحدة لكل (حساب × عملة)، مصدرها ميركاتو كي
    // تُحتسب في كل مؤشرات ميركاتو، لكنها تُفعَّل/تُعطَّل وحدها.
    ({ file: uploadedFile } = await resolveCumulativeTarget({
      userId, sourceSystem: 'mercato', detectedCurrency, variant: CONDITION_VARIANT,
    }));
    merged = true;
  } else if (target.fileId) {
    uploadedFile = await prisma.uploadedFile.findFirst({ where: { id: Number(target.fileId), userId } });
    if (!uploadedFile) throw new AppError('الملف المحدد غير موجود أو لا يخصّك.', 404, 'FILE_NOT_FOUND');
    merged = true;
  } else {
    const name = String(target.newFileName || '').trim() || `مبيعات يدوية ${new Date().toLocaleDateString('en-GB')}`;
    uploadedFile = await createUploadedFile({
      filename:         `${Date.now()}_manual`,
      originalName:     name,
      rowCount:         validRows.length,
      uploadedBy:       uploadedBy || null,
      userId,
      fileType:         'sales',
      detectedCurrency,
      currencyMode:     detectedCurrency,
      // مبيعات مذاخر أُدخلت لتعويض نقص ملف ميركاتو تُعلَّم sourceSystem='mercato'
      // صراحةً كي تُحتسب مع بقية ملفات ميركاتو في كل تقارير المناديب العلميين
      // (bySource.mercato في scientific-reps.service.js) بدل أن تُحسب "مكتب".
      sourceSystem:     target.sourceSystem === 'mercato' ? 'mercato' : null,
    });
  }

  // ── 6. Bulk insert (all treated as sales) ──
  const built = validRows.map(r => ({
    representativeId: repMap[r.repName],
    areaId:           areaMap[r.area],
    itemId:           itemIdOf(r),
    customerId:       r.customer ? (customerMap[r.customer] ?? null) : null,
    quantity:         r.quantity,
    totalValue:       r.totalValue,
    saleDate:         r.date ?? null,
    rawData:          markHeld(r.rawData, heldAreas.get(r.area)),
  }));

  // الإدخال اليدوي/فاتورة الصورة داخل ملف تراكمي يمرّ بنفس بوّابة منع التكرار:
  // نفس الفاتورة إن حُفظت مرتين (تبويب أُعيد إرساله، أو طلبية بوت رُوجعت مرتين)
  // تُسقَط صفوفها الثانية بدل أن تُضاعف المبيع. rawData هنا يحمل invoiceNumber
  // وpharmacy بمفاتيح إنجليزية، وهي ضمن أسماء البصمة البديلة أصلاً.
  let manualAdded = built.length;
  let manualSkipped = 0;
  let manualBatchId = null;
  if (uploadedFile.isCumulative) {
    const batch = await openMergeBatch({
      fileId:       uploadedFile.id,
      originalName: batchName || `إدخال يدوي — ${new Date().toLocaleDateString('en-GB')}`,
      uploadedBy:   uploadedBy || null,
      fileType:     'sales',
    });
    const res = await appendRowsToCumulative({ fileId: uploadedFile.id, batchId: batch.id, saleRows: built, userId });
    await closeMergeBatch(batch.id, { rowsAdded: res.added, rowsSkipped: res.skipped, monthsLabel: res.monthsLabel });
    await refreshCumulativeFile(uploadedFile.id);
    manualAdded = res.added;
    manualBatchId = batch.id;
    manualSkipped = res.skipped;
  } else {
    await bulkCreateSales(built, uploadedFile.id, userId, 'sale');
  }

  // ── 7. Auto-assign areas & items to each rep ──
  const newAreaCount = await savePendingAreas({ held: heldAreas, fileId: uploadedFile.id, userId: actorId ?? userId, labels: areaLabels });
  const repAreaPairs = [...new Map(validRows.filter(r => !heldAreas.has(r.area)).map(r => [`${repMap[r.repName]}-${areaMap[r.area]}`, { representativeId: repMap[r.repName], areaId: areaMap[r.area] }])).values()];
  const repItemPairs = [...new Map(validRows.map(r => [`${repMap[r.repName]}-${itemIdOf(r)}`, { representativeId: repMap[r.repName], itemId: itemIdOf(r) }])).values()];
  await Promise.all([
    repAreaPairs.length > 0
      ? prisma.representativeArea.createMany({ data: repAreaPairs, skipDuplicates: true })
      : Promise.resolve(),
    repItemPairs.length > 0
      ? prisma.representativeItem.createMany({ data: repItemPairs, skipDuplicates: true })
      : Promise.resolve(),
  ]);

  // ── 7ب. ربط المندوبين التجاريين الجدد بأي مندوب علمي مناطقه تتقاطع معهم ──
  // بلا هذا، صفوف تُضاف إلى ملف مفعّل أصلاً تبقى غائبة عن «تحليل المندوبين
  // العلميين» حتى يُعاد تفعيل/تعطيل ملف ما (وهو ما يُطلق المزامنة الكاملة
  // في الواجهة) — إضافة فقط، لا تحذف أي رابط قائم.
  await syncCommercialsForNewSales(repAreaPairs).catch(() => {}); // لا يُفشل الحفظ لو تعذّرت المزامنة

  // Merging into an existing file → keep its rowCount accurate.
  // الملف التراكمي حُدِّث عدده فعلياً في refreshCumulativeFile أعلاه (عدّ حقيقي
  // لا زيادة عمياء)، فزيادته هنا كانت ستحتسب حتى الصفوف المُسقطة كمكررة.
  if (merged && !uploadedFile.isCumulative) {
    await prisma.uploadedFile
      .update({ where: { id: uploadedFile.id }, data: { rowCount: { increment: validRows.length } } })
      .catch(() => {});
  }

  // ── 8. حفظ قرارات التوحيد التي أكّدها المستخدم ──
  // «هذا الاسم هو نفسه ذاك» يُسأل مرة واحدة فقط: القاعدة تُخزَّن بنطاق الشركة
  // العلمية للايتم الهدف، فتصير المطابقة تالياً بثقة alias بلا سؤال — في هذا
  // المسار وفي رفع الإكسل معاً.
  let rememberedCount = 0;
  for (const link of (Array.isArray(rememberItems) ? rememberItems : [])) {
    const toItemId = Number(link?.toItemId);
    const fromKey  = normalizeItemKey(link?.from ?? '');
    if (!fromKey || !Number.isFinite(toItemId)) continue;
    const target = await prisma.item.findUnique({
      where: { id: toItemId }, select: { id: true, name: true, scientificCompanyId: true },
    });
    // بلا شركة علمية لا نطاق للقاعدة — نتخطّاها بدل كتابة قاعدة عامة تخصّ الجميع
    if (!target?.scientificCompanyId) continue;
    if (normalizeItemKey(target.name) === fromKey) continue; // الاسمان متطابقان أصلاً
    await prisma.itemMergeRule.upsert({
      where:  { scientificCompanyId_fromKey: { scientificCompanyId: target.scientificCompanyId, fromKey } },
      update: { fromName: String(link.from), toName: target.name, toItemId: target.id },
      create: { scientificCompanyId: target.scientificCompanyId, fromKey, fromName: String(link.from), toName: target.name, toItemId: target.id, userId },
    }).catch(() => {}); // تذكّر القرار رفاهية — لا يُفشل حفظ المبيعات
    rememberedCount++;
  }

  return {
    addedCount:   manualAdded,
    skippedCount: manualSkipped,
    batchId: manualBatchId,
    merged,
    unknownItems,
    newAreaCount,
    rememberedCount,
    // الايتمات المحفوظة — لمشاركة ملف الكوديشن مع من أُسنِدت لهم (طلبيات البوت).
    itemIds: [...new Set(validRows.map(itemIdOf).filter(Boolean))],
    uploadedFile: { id: uploadedFile.id, originalName: uploadedFile.originalName, isCumulative: uploadedFile.isCumulative ?? false },
  };
}

// ═══════════════════════════════════════════════════════════════════════════
// تعديل صف داخل «ملف الكوديشن» (كل الخانات) وحذفه — للمالك ولمن شورك الملف معه
// من غير المندوبين (مدير الشركة/التيم ليدر/المكتب). الكيانات الجديدة (ايتم،
// صيدلية، منطقة، مندوب) تُنشأ باسم **مالك الملف** لا المُعدِّل — المنطقة لكل حساب،
// ومنطقة باسم المُعدِّل كانت ستُخرج الصف من تقارير الحساب المالك.
// الصف مخزَّن بشكلين متزامنين: أعمدة Sale (كمية/قيمة/تاريخ/ايتم/منطقة/زبون/مندوب)
// وrawData (مفاتيح إنجليزية + ترويسات ميركاتو). التعديل يُحدّث الاثنين معاً، وإلا
// عرض المحرّر/التصدير يقرأ rawData فيُظهر القيمة القديمة. dedupKey لا يُمسّ عمداً:
// تغييره كان سيُسقط الصف أو يُكرّره عند إعادة إدخال الأصل.
// ═══════════════════════════════════════════════════════════════════════════

const CONDITION_READONLY_ROLES = new Set(['scientific_rep', 'commercial_rep']);

/**
 * صاحب ملف اللكوديشن المشترك للمكتب — كل ما يُحفَظ «في ملف اللكوديشن» (طلبية بوت
 * من أي مُرسِل، أو صور فواتير رفعها أي مستخدم: مدير شركة، موظف، مندوب) يذهب إليه.
 * طلب صاحب المشروع: ملف لكوديشن واحد مشترك، لا ملف لكل حساب؛ وكلٌّ يرى منه ما يخصّ
 * فريقه وايتماته (نطاق العرض يقع في conditionFile.js والتقارير، لا في الملكية).
 *
 * الملف المختار من ملفات اللكوديشن لحسابات المكتب النشطة: صاحب ملف ميركاتو تراكمي
 * أولاً (حساب الكروب — الملف المرتبط بميركاتو)، ثم الأكثر صفوفاً، ثم الأقدم. بلا
 * ملف لكوديشن في المكتب: صاحب أقدم ملف ميركاتو (يُنشأ له). بلا مكتب: ملف المستخدم.
 */
export async function resolveSharedConditionOwner(user) {
  const uid = user?.id ?? null;
  if (!uid) return uid;
  const me = await prisma.user.findUnique({ where: { id: uid }, select: { officeId: true } });
  if (me?.officeId == null) return uid;
  const inOffice = { user: { isActive: true, officeId: me.officeId } };
  const [conds, mercato] = await Promise.all([
    prisma.uploadedFile.findMany({
      where: { isCumulative: true, mergeGroup: { endsWith: `|${CONDITION_VARIANT}` }, ...inOffice },
      select: { id: true, userId: true, _count: { select: { sales: true } } },
      orderBy: { id: 'asc' },
    }),
    prisma.uploadedFile.findMany({
      where: { isCumulative: true, sourceSystem: 'mercato', NOT: { mergeGroup: { endsWith: `|${CONDITION_VARIANT}` } }, ...inOffice },
      select: { userId: true },
      orderBy: { id: 'asc' },
    }),
  ]);
  const mercatoOwners = new Set(mercato.map(f => f.userId));
  const best = [...conds].sort((a, b) =>
    (Number(mercatoOwners.has(b.userId)) - Number(mercatoOwners.has(a.userId)))
    || (b._count.sales - a._count.sales)
    || (a.id - b.id))[0];
  return best?.userId ?? mercato[0]?.userId ?? uid;
}

/**
 * نقل ملف لكوديشن «شارد» (أُنشئ لحساب رفع فواتير بنفسه قبل توحيد الملف) إلى
 * ملف اللكوديشن المشترك ثم حذفه. الصفوف تُعاد عبر insertManualSales باسم صاحب
 * الملف المشترك — المنطقة/المندوب/الزبون كيانات لكل حساب، فنقل uploadedFileId
 * وحده كان سيترك الصفوف تشير لمناطق حساب آخر فتسقط من تقاريره. البصمة تُسقط ما
 * هو محفوظ أصلاً في الملف المشترك (نفس الفاتورة حُفظت في الملفين).
 *
 * dryRun: معاينة فقط — { target, rows, hidden }.
 * الملف القديم لا يُحذف إلا إذا دخل كل صف (أُضيف أو أُسقط كمكرر).
 */
export async function moveConditionFileToShared({ fileId, user, dryRun = false }) {
  if (!(await canEditConditionFile(fileId, user))) {
    throw new AppError('لا تملك صلاحية على ملف اللكوديشن هذا.', 403, 'FORBIDDEN');
  }
  const file = await prisma.uploadedFile.findUnique({
    where: { id: fileId },
    select: { id: true, userId: true, originalName: true, detectedCurrency: true, user: { select: { id: true, role: true } } },
  });
  const ownerId = await resolveSharedConditionOwner(file.user);
  if (!ownerId || ownerId === file.userId) {
    throw new AppError('هذا هو ملف اللكوديشن المشترك نفسه — لا يوجد ملف آخر يُنقل إليه.', 409, 'ALREADY_SHARED');
  }
  const group = `${ownerId}|mercato|${file.detectedCurrency || 'IQD'}|${CONDITION_VARIANT}`;
  const targetFile = await prisma.uploadedFile.findFirst({
    where: { userId: ownerId, isCumulative: true, mergeGroup: group },
    select: { id: true, originalName: true, user: { select: { username: true, displayName: true } } },
  });
  const [rowsCount, hidden] = await Promise.all([
    prisma.sale.count({ where: { uploadedFileId: fileId } }),
    prisma.sale.count({ where: { uploadedFileId: fileId, isHidden: true } }),
  ]);
  const target = targetFile
    ? { id: targetFile.id, originalName: targetFile.originalName, owner: targetFile.user?.displayName || targetFile.user?.username || '' }
    : null;
  if (dryRun) return { target, rows: rowsCount, hidden };
  if (hidden > 0) {
    throw new AppError(`في الملف ${hidden} صف مخفي (رفعة موقوفة أو فلتر) — فعّلها أو احذفها أولاً كي لا تضيع بالنقل.`, 409, 'HAS_HIDDEN_ROWS');
  }

  const sales = await prisma.sale.findMany({
    where: { uploadedFileId: fileId },
    orderBy: { id: 'asc' },
    select: {
      itemId: true, quantity: true, totalValue: true, saleDate: true, rawData: true,
      item: { select: { name: true } }, area: { select: { name: true } },
      customer: { select: { name: true } }, representative: { select: { name: true } },
    },
  });
  const rows = sales.map(s => {
    let raw = {};
    try { raw = JSON.parse(s.rawData || '{}') || {}; } catch { /* rawData تالف — الأعمدة تكفي */ }
    const undated = !s.saleDate || s.saleDate.getTime() === UNDATED_SENTINEL.getTime();
    const area = s.area?.name && s.area.name !== 'غير محدد' ? s.area.name : '';
    return {
      item: s.item?.name || '', itemId: s.itemId,
      company: raw.company ?? null,
      quantity: s.quantity, totalValue: s.totalValue,
      unitPrice: raw.unitPrice ?? null, bonus: raw.bonus ?? null,
      pharmacy: raw.pharmacy ?? s.customer?.name ?? null,
      area, warehouse: raw.warehouse ?? null, invoiceNumber: raw.invoiceNumber ?? null,
      date: undated ? undefined : s.saleDate,
      scientificRep: raw.scientificRep ?? null,
      repName: s.representative?.name || '',
      province: raw.province ?? null, notes: raw.notes ?? null, source: raw.source || 'manual-invoice',
    };
  });

  const res = rows.length
    ? await insertManualSales({
        rows, userId: ownerId, actorId: user.id ?? null, uploadedBy: user.username || null,
        target: { condition: true, sourceCurrency: file.detectedCurrency || 'IQD' },
        batchName: `منقول من «${file.originalName}» (#${file.id})`,
      })
    : { addedCount: 0, skippedCount: 0, uploadedFile: target };
  const moved = (res.addedCount || 0) + (res.skippedCount || 0);
  if (moved < rows.length) {
    // لم يدخل كل صف — نُبقي الملف القديم كما هو كي لا يضيع شيء.
    return { added: res.addedCount, skipped: res.skippedCount, total: rows.length, deleted: false, target: res.uploadedFile };
  }

  // كل من كان يرى الملف القديم يرى المشترك (وصاحبه القديم أيضاً).
  const newFileId = res.uploadedFile?.id;
  if (newFileId) {
    const viewers = new Set((await prisma.fileUserShare.findMany({ where: { fileId }, select: { userId: true } })).map(x => x.userId));
    viewers.add(file.userId);
    viewers.delete(ownerId);
    if (viewers.size) {
      await prisma.fileUserShare.createMany({ data: [...viewers].map(userId => ({ fileId: newFileId, userId })), skipDuplicates: true });
    }
  }
  await prisma.sale.deleteMany({ where: { uploadedFileId: fileId } });
  await prisma.uploadedFile.delete({ where: { id: fileId } });
  return { added: res.addedCount, skipped: res.skippedCount, total: rows.length, deleted: true, target: res.uploadedFile };
}

/** هل يعدّل هذا المستخدم ملف الكوديشن؟ المالك، أو مَن شورك معه وليس مندوباً. */
export async function canEditConditionFile(fileId, user) {
  if (!user?.id) return false;
  const file = await prisma.uploadedFile.findFirst({
    where: { id: fileId, OR: [{ userId: user.id }, { fileShares: { some: { userId: user.id } } }] },
    select: { userId: true, mergeGroup: true },
  });
  if (!file || !String(file.mergeGroup || '').endsWith(`|${CONDITION_VARIANT}`)) return false;
  return file.userId === user.id || !CONDITION_READONLY_ROLES.has(user.role);
}

async function loadEditableConditionRow(fileId, saleId, user) {
  if (!(await canEditConditionFile(fileId, user))) {
    throw new AppError('ملف اللكوديشن غير موجود أو لا تملك تعديله.', 404, 'FILE_NOT_FOUND');
  }
  const sale = await prisma.sale.findFirst({ where: { id: saleId, uploadedFileId: fileId } });
  if (!sale) throw new AppError('الصف غير موجود.', 404, 'ROW_NOT_FOUND');
  const { userId: ownerId } = await prisma.uploadedFile.findUnique({ where: { id: fileId }, select: { userId: true } });
  return { sale, ownerId };
}

/** area = منطقة محسومة بمعرّفها (تصحيح محافظة الكروب) — الاسم وحده قد يقع على حيّ بمحافظة أخرى. */
export async function updateConditionRow({ fileId, saleId, user, fields, area = null }) {
  const { sale, ownerId } = await loadEditableConditionRow(fileId, saleId, user);
  const userId = ownerId; // الكيانات الجديدة باسم المالك (راجع أعلاه)
  const f = fields || {};
  const has = k => Object.prototype.hasOwnProperty.call(f, k);
  const str = k => String(f[k] ?? '').trim();
  const numOf = k => { const n = Number(String(f[k] ?? '').replace(/,/g, '')); return Number.isFinite(n) ? n : null; };

  let raw = {}; try { raw = JSON.parse(sale.rawData || '{}') || {}; } catch { /* */ }
  const h = await resolveMercatoHeaders({ fileId }, userId);
  const data = {};
  const setRaw = (key, val) => { raw[key] = val; };

  // الكمية والقيمة والسعر
  let qty = sale.quantity, total = sale.totalValue;
  if (has('quantity')) { const n = numOf('quantity'); if (n == null || n <= 0) throw new AppError('الكمية يجب أن تكون أكبر من صفر.', 422, 'BAD_QTY'); qty = n; data.quantity = n; }
  if (has('total'))    { const n = numOf('total');    if (n == null || n < 0)  throw new AppError('القيمة غير صالحة.', 422, 'BAD_TOTAL'); total = n; data.totalValue = n; }
  if (has('unitPrice') && !has('total')) {
    const n = numOf('unitPrice');
    if (n == null || n < 0) throw new AppError('السعر غير صالح.', 422, 'BAD_PRICE');
    total = Math.round(n * qty * 100) / 100; data.totalValue = total;
  }
  if (has('quantity') || has('total') || has('unitPrice')) {
    const price = has('unitPrice') ? numOf('unitPrice') : (qty ? Math.round((total / qty) * 100) / 100 : 0);
    raw.unitPrice = price || null;
    if (h) { setRaw(h.quantity, qty); setRaw(h.totalValue, total); setRaw(h.unitPrice, price || ''); }
  }
  if (has('bonus')) { const n = numOf('bonus') ?? 0; raw.bonus = n; if (h) setRaw(h.bonusQty, n); }

  // التاريخ
  if (has('date')) {
    const v = str('date');
    const d = v ? parseExcelDate(v) : null;
    if (v && !(d instanceof Date && !isNaN(d))) throw new AppError('التاريخ غير صالح.', 422, 'BAD_DATE');
    data.saleDate = d ?? UNDATED_SENTINEL;
    if (h) setRaw(h.date, d ? d.toISOString().slice(0, 10) : '');
  }
  if (has('invoice'))   { raw.invoiceNumber = str('invoice') || null; if (h) setRaw(h.orderNumber, str('invoice')); }
  if (has('warehouse')) { raw.warehouse = str('warehouse') || null;   if (h) setRaw(h.warehouse, str('warehouse')); }

  // الكيانات
  if (has('item')) {
    const name = str('item');
    if (!name) throw new AppError('اسم الايتم مطلوب.', 422, 'BAD_ITEM');
    // من ايتمات مندوب الصف فقط، ولا يُنشأ ايتم (conditionItemGuard.js).
    const rowRep = str('rep') || raw.scientificRep || (await prisma.medicalRepresentative.findUnique({ where: { id: sale.representativeId }, select: { name: true } }))?.name;
    const [picked] = await resolveConditionItems([{ item: name, scientificRep: rowRep }], user.id);
    if (picked.status === 'need_pick') throw new AppError(`${itemPickMessage(name, picked)}.`, 422, 'ITEM_PICK_REQUIRED');
    const item = picked.item ?? await findOrCreateItem(name, userId);
    data.itemId = item.id;
    if (h) setRaw(h.item, item.name);
    const co = await prisma.item.findUnique({ where: { id: item.id }, select: { scientificCompany: { select: { name: true } }, company: { select: { name: true } } } });
    const coName = co?.scientificCompany?.name || co?.company?.name;
    if (coName) setRowCompany(raw, coName, h?.company);
  }
  // بعد الايتم: الشركة المكتوبة صراحةً تغلب شركة الايتم.
  if (has('company')) setRowCompany(raw, str('company'), h?.company);
  if (has('pharmacy')) {
    const name = cleanPharmacyName(str('pharmacy'));
    raw.pharmacy = name || null;
    data.customerId = name ? (await findOrCreateCustomer(name, userId)).id : null;
    if (h) setRaw(h.customer, name);
  }
  if (has('area')) {
    const name = str('area');
    const a = await findOrCreateArea(name || 'غير محدد', userId, null, { create: !name });
    if (!a) throw new AppError(`المنطقة «${name}» غير موجودة — اختر اسم منطقة موجودة.`, 422, 'BAD_AREA');
    data.areaId = a.id;
    if (h) setRaw(h.area, name);
  }
  if (area) { data.areaId = area.id; if (h) setRaw(h.area, area.name); if (raw.province) raw.province = area.name; delete raw._areaPending; }
  if (has('rep')) {
    const name = str('rep');
    if (!name) throw new AppError('اسم المندوب مطلوب.', 422, 'BAD_REP');
    const idx = await loadFileRepIndex(fileId).catch(() => null);
    const aligned = alignRepToFile(name, idx) || name;
    raw.scientificRep = aligned;
    data.representativeId = (await findOrCreateRep(aligned, userId)).id;
    if (h) setRaw(h.repName, aligned);
  }

  data.rawData = JSON.stringify(raw);
  await prisma.sale.update({ where: { id: saleId }, data });
  return { id: saleId };
}

export async function deleteConditionRow({ fileId, saleId, user }) {
  await loadEditableConditionRow(fileId, saleId, user);
  await prisma.sale.delete({ where: { id: saleId } });
  await refreshCumulativeFile(fileId);
  return { id: saleId };
}
