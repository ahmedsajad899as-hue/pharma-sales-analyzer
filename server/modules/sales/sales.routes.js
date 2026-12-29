/**
 * Sales Routes
 * POST /api/upload-sales
 */

import { Router } from 'express';
import multer from 'multer';
import { uploadSales, previewUploadSales, autoUploadSales, extractInvoice, addManualSales, checkManualItems, listRepItems, checkManualAreas, checkNames, checkDuplicates, conditionMatch, moveConditionToShared,
  downloadWarehouseGapTemplate, parseWarehouseGapUpload, getWarehouseGapScopeJson,
  saveActiveFiles, getSalesMonths, getSalesDateRange } from './sales.controller.js';
import {
  getFileRows, saveFileRows, restoreFileRows,
  getColumnFilters, setColumnFilter, clearColumnFilters,
} from './file-editor.controller.js';

const router = Router();

// Store file in memory for direct buffer access (no temp files)
const upload = multer({
  storage: multer.memoryStorage(),
  limits:  { fileSize: 50 * 1024 * 1024 }, // 50 MB
  fileFilter: (_req, file, cb) => {
    const allowed = [
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', // .xlsx
      'application/vnd.ms-excel',                                           // .xls
      'text/csv',                                                            // .csv
    ];
    if (allowed.includes(file.mimetype) || file.originalname.match(/\.(xlsx|xls|csv)$/i)) {
      cb(null, true);
    } else {
      cb(new Error('Only Excel (.xlsx, .xls) and CSV files are allowed.'));
    }
  },
});

// Image uploader for invoice extraction (memory, images only)
const imageUpload = multer({
  storage: multer.memoryStorage(),
  limits:  { fileSize: 12 * 1024 * 1024, files: 10 }, // 12 MB each, up to 10 images
  fileFilter: (_req, file, cb) => {
    // PDF: فاتورة من نظام المذخر — نصّها يُقرأ بلا صورة (extractInvoiceRows يميّزه من البايتات)
    if (/^image\//.test(file.mimetype) || file.mimetype === 'application/pdf') cb(null, true);
    else cb(new Error('Only image or PDF files are allowed.'));
  },
});

/**
 * POST /api/upload-sales
 * Upload an Excel file with sales data.
 *
 * Form fields:
 *   file         (required) - Excel/CSV file
 *   uploadedBy   (optional) - user identifier
 *   repNameCol   (optional) - override column name for rep
 *   areaCol      (optional) - override column name for area
 *   itemCol      (optional) - override column name for item
 *   quantityCol  (optional) - override column name for quantity
 *   totalValueCol (optional) - override column name for total value
 */
router.post('/upload-sales', upload.single('file'), uploadSales);

/**
 * POST /api/upload-sales/preview — «الرفع الذكي»: نفس حقول /upload-sales، بلا أي كتابة.
 * يعيد: النوع والعملة المحسومَين، كم صفاً جديداً/موجوداً، التواريخ، صفوف اليزن، الأوراق.
 */
router.post('/upload-sales/preview', upload.single('file'), previewUploadSales);

/**
 * POST /api/upload-sales/auto — «مجلد المبيعات»: معاينة ثم رفع تلقائي إن كان الملف سليماً،
 * وإلا { action: 'review', reasons } بلا أي كتابة.
 */
router.post('/upload-sales/auto', upload.single('file'), autoUploadSales);

/**
 * POST /api/sales/extract-invoice
 * Multipart: images[] (one or more invoice photos). Returns AI-extracted rows for review.
 */
router.post('/sales/extract-invoice', imageUpload.array('images', 10), extractInvoice);

/**
 * POST /api/sales/manual
 * JSON: { rows: [...], target: { fileId } | { newFileName, sourceCurrency? } }.
 * Persists reviewed rows as Sale records.
 */
router.post('/sales/manual/area-check', checkManualAreas);
router.post('/sales/manual/item-check', checkManualItems);
router.get('/sales/rep-items', listRepItems);
router.post('/sales/manual', addManualSales);

/**
 * POST /api/sales/check-names
 * JSON: { rows: [{ item, company }] }. يُرجع الأسماء المتشابهة التي تحتاج تأكيداً.
 */
router.post('/sales/check-names', checkNames);

/**
 * POST /api/sales/condition-match
 * JSON: { pairs: [{ item, company }] }. مطابقة أسماء ملف لكوديشن المحافظات بايتمات وشركات المكتب.
 */
router.post('/sales/condition-match', conditionMatch);

/**
 * POST /api/files/:id/move-to-shared-condition[?dryRun=1]
 * نقل ملف لكوديشن خاص بحساب إلى ملف اللكوديشن المشترك ثم حذفه.
 */
router.post('/files/:id/move-to-shared-condition', moveConditionToShared);

/**
 * POST /api/sales/check-duplicates
 * JSON: { rows, target?, receivedAt? }. أيّ الفواتير/الأصناف محفوظة سابقاً — للتنبيه قبل الحفظ.
 */
router.post('/sales/check-duplicates', checkDuplicates);

/**
 * GET /api/sales/months?fileIds=1,2
 * الأشهر الموجودة داخل الملفات المفعّلة — لشرائح اختيار الشهر في شاشات التحليل.
 */
router.get('/sales/months', getSalesMonths);

/** أسماء مناطق جديدة وردت في ملفات هذا المستخدم وتنتظر ربطها بمنطقة موجودة (lib/saleAreaLink.js). */
const areaLink = (fn) => async (req, res) => {
  if (!req.user?.id) return res.status(401).json({ success: false, error: 'Unauthorized' });
  try { res.json({ success: true, data: await fn(await import('../../lib/saleAreaLink.js'), req) }); }
  catch (e) {
    if (!e.status) console.error('[area-link]', e);
    res.status(e.status || 500).json({ success: false, error: e.status ? e.message : 'تعذّر تنفيذ الطلب' });
  }
};
router.get('/sales/pending-areas', areaLink((m, req) => m.listPendingAreas(req.user.id)));
router.post('/sales/pending-areas/:id/link', areaLink((m, req) => m.linkPendingArea({ id: +req.params.id, areaId: +req.body?.areaId || 0, user: req.user })));
router.post('/sales/pending-areas/undo/:logId', areaLink((m, req) => m.undoOwnLink(+req.params.logId, req.user)));
router.get('/sales/date-range', getSalesDateRange); // ?fileIds=&month= — أول/آخر يوم مرفوع

/**
 * GET /api/sales/warehouse-gap-scope
 * JSON: { reps, items, companies, warehouses } لتغذية اقتراحات الإدخال المباشر.
 */
router.get('/sales/warehouse-gap-scope', getWarehouseGapScopeJson);

/**
 * GET /api/sales/warehouse-gap-template
 * يُنزّل نموذج إكسل مخصّص للمستخدم الحالي لتوثيق مبيعات مذاخر غابت عن ميركاتو.
 */
router.get('/sales/warehouse-gap-template', downloadWarehouseGapTemplate);

/**
 * POST /api/sales/warehouse-gap-parse
 * Multipart: file (النموذج أعلاه بعد تعبئته). يُرجع صفوفاً للمعاينة فقط.
 */
router.post('/sales/warehouse-gap-parse', upload.single('file'), parseWarehouseGapUpload);

/**
 * «سحب اللكوديشن من دوفايد» (نافذة لكوديشن مندوبين المحافظات، 2026-12-05):
 * POST { month: 'YYYY-MM' } يبدأ السحب بالخلفية؛ GET ?take=1 حالته، ومع take تُسلَّم
 * الصفوف مرة واحدة بنفس شكل /sales/warehouse-gap-parse. استيراد متأخّر (حلقة dofied↔sales).
 */
router.get('/sales/condition-dofied-pull', async (req, res, next) => {
  try {
    const { ordersPullStatus } = await import('../dofied/dofied.orders.js');
    res.json({ success: true, data: await ordersPullStatus(req.user.id, { take: req.query.take === '1' }) });
  } catch (e) { next(e); }
});
router.post('/sales/condition-dofied-pull', async (req, res) => {
  try {
    const { startOrdersPull } = await import('../dofied/dofied.orders.js');
    res.json({ success: true, data: await startOrdersPull(req.user.id, req.body?.month) });
  } catch (e) {
    res.status(e?.status || 500).json({ success: false, error: e?.message || 'تعذّر بدء السحب' });
  }
});

/**
 * «المرفوعات السابقة» في نافذة لكوديشن المحافظات (2026-12-14): GET قائمة رفعات صفوف
 * مسوقي المحافظات في ملفات لكوديشن المكتب، وPOST /delete { all | batchIds } يمسحها.
 * نفس صلاحية السحب من دوفايد (ميزة province_condition_import، وليس مندوباً علمياً).
 */
async function provinceUploadsGate(req) {
  const { userFeatureOn } = await import('../../lib/userFeatures.js');
  const { default: prisma } = await import('../../lib/prisma.js');
  const u = await prisma.user.findUnique({ where: { id: req.user.id }, select: { role: true, permissions: true, isActive: true } });
  if (!u?.isActive || u.role === 'scientific_rep' || !userFeatureOn(u, 'province_condition_import')) {
    throw Object.assign(new Error('هذه الميزة غير مفعّلة لحسابك'), { status: 403 });
  }
}
router.get('/sales/province-condition-uploads', async (req, res) => {
  try {
    await provinceUploadsGate(req);
    const { listProvinceUploads } = await import('../../lib/provinceConditionPurge.js');
    res.json({ success: true, data: await listProvinceUploads(req.user.id) });
  } catch (e) { res.status(e?.status || 500).json({ success: false, error: e?.message || 'تعذّر التحميل' }); }
});
router.post('/sales/province-condition-uploads/delete', async (req, res) => {
  try {
    await provinceUploadsGate(req);
    const all = req.body?.all === true;
    const batchIds = Array.isArray(req.body?.batchIds) ? req.body.batchIds : [];
    if (!all && !batchIds.length) return res.status(400).json({ success: false, error: 'حدّد ما يُمسح' });
    const { purgeProvinceUploads } = await import('../../lib/provinceConditionPurge.js');
    res.json({ success: true, data: await purgeProvinceUploads(req.user.id, { all, batchIds }) });
  } catch (e) { res.status(e?.status || 500).json({ success: false, error: e?.message || 'تعذّر المسح' }); }
});

/**
 * تعديل خانات «لكوديشن المسوق» (lib/marketerLineEdit.js) — نفس صلاحية رفع ملف المسوقين.
 * GET /options · GET /:saleId/scopes?field= · PATCH /:saleId { field, value, scope, currency } · DELETE /rules/:id
 */
const marketerEdit = (fn) => async (req, res) => {
  try {
    await provinceUploadsGate(req);
    res.json({ success: true, data: await fn(await import('../../lib/marketerLineEdit.js'), req) });
  } catch (e) {
    if (!e?.status) console.error('[marketer-edit]', e?.message);
    res.status(e?.status || 500).json({ success: false, error: e?.status ? e.message : 'تعذّر حفظ التعديل' });
  }
};
router.get('/sales/marketer-lines/options', marketerEdit((m, req) => m.marketerEditOptions(req.user)));
router.get('/sales/marketer-lines/:saleId/scopes', marketerEdit((m, req) => m.marketerLineScopes(req.user.id, +req.params.saleId, String(req.query.field))));
router.patch('/sales/marketer-lines/:saleId', marketerEdit((m, req) => m.editMarketerLine(req.user, +req.params.saleId, req.body || {})));
router.delete('/sales/marketer-lines/rules/:id', marketerEdit((m, req) => m.deleteMarketerRule(req.user, +req.params.id)));

/**
 * PUT /api/active-files
 * JSON: { fileIds: number[] } — صورة «الملفات المفعّلة» بمتصفح هذا الحساب، كي
 * تستعملها الميزات التي تعمل بلا متصفح (بوت تلكرام) فتطابق أرقام التطبيق.
 */
router.put('/active-files', saveActiveFiles);

/**
 * محرّر الملف المرفوع — تعديل صفوف الإكسل بعد رفعه.
 * التعديلات تُطبَّق على صفوف Sale مباشرةً فتنعكس في التقارير والتصدير فوراً.
 */
router.get('/files/:id/rows',     getFileRows);
router.put('/files/:id/rows',     saveFileRows);
router.post('/files/:id/restore', restoreFileRows);

/**
 * فلترة أعمدة الملف (مثل AutoFilter بالإكسل) — القيم المستبعدة تُخفي صفوفها
 * من كل التحليل والتقارير عبر Sale.isHidden، لا من هذا المحرّر فقط.
 */
router.get('/files/:id/column-filters',              getColumnFilters);
router.put('/files/:id/column-filters/:columnKey',   setColumnFilter);
router.delete('/files/:id/column-filters',            clearColumnFilters);

export default router;
