/**
 * Sales Controller
 * Handles HTTP request/response for the sales upload endpoint.
 * Delegates all business logic to the service layer.
 */

import { matchInvoiceCustomers } from '../../lib/invoiceCustomerMatch.js';
import { consumePendingOrder, enrichRowsFromCatalog, attachScientificRepGuess, loadOrderOrigins, claimPendingOrders } from '../orders/orders.service.js';
import { stampGroupProvinces } from '../orders/group-province.js';
import { resolveConditionAreas } from '../../lib/conditionAreaGuard.js';
import { resolveConditionItems, loadConditionItemContext, itemPickMessage } from '../../lib/conditionItemGuard.js';
import { processUploadedFile, extractInvoiceRows, filterRowsToAssignedItems, insertManualSales,
  checkManualNames, buildWarehouseGapTemplateForUser, parseWarehouseGapFile, getWarehouseGapScope,
  resolveSharedConditionOwner, moveConditionFileToShared } from './sales.service.js';
import { matchConditionNames } from '../../lib/conditionNameMatch.js';
import { loadMarketerRules, applyItemRules } from '../../lib/marketerNameRules.js';
import { scheduleYazenMatchForFiles, scheduleYazenMatchForUser } from '../../lib/yazenOfficeMatch.js';
import { scheduleRepSaleReconcile } from '../../lib/repSaleReconcileTrigger.js';
import { AppError } from '../../middleware/errorHandler.js';
import prisma from '../../lib/prisma.js';
import { listSalesMonths, monthToRange, UNDATED_CUTOFF } from '../../lib/salesMonths.js';
import { resolveFileScope } from '../../lib/fileScope.js';
import { checkManualDuplicates } from '../../lib/manualDuplicateCheck.js';
import { settleConfirmedDuplicates } from '../../lib/dupConfirmOnSave.js';
import { restoreAfterSave } from '../../lib/dupDecisionMemory.js';
import { parseSupersedeKinds } from '../../lib/cumulativeSupersede.js';
import { autoUploadBlockers, autoSupersedePlan, nothingToUpload } from '../../lib/uploadPreview.js';

/**
 * PUT /api/active-files — يحفظ «الملفات المفعّلة» لهذا الحساب على السيرفر.
 *
 * التفعيل حالة متصفح (localStorage) لا يراها السيرفر إلا حين ترسلها الصفحة مع
 * كل طلب تقرير. أي ميزة تعمل بلا متصفح — بوت تلكرام تحديداً — لم يكن أمامها إلا
 * افتراض «كل ملفات المكتب»، فتخرج بأرقام أعلى من التطبيق لأنها تضمّ ملفات لم
 * يفعّلها المستخدم. هذه الصورة المحفوظة تُغلق الفجوة: البوت يقرأ نفس المجموعة.
 */
export async function saveActiveFiles(req, res, next) {
  try {
    const ids = Array.isArray(req.body?.fileIds)
      ? [...new Set(req.body.fileIds.map(Number).filter(Number.isInteger))]
      : null;
    if (!ids) return res.status(400).json({ success: false, error: 'fileIds مطلوبة كمصفوفة' });
    // يُرسَل عند كل فتح للتطبيق — لا نكتب إن لم يتغيّر (كل كتابة تُبطل مخابئ التقارير).
    const json = JSON.stringify(ids);
    const me = await prisma.user.findUnique({ where: { id: req.user.id }, select: { activeFileIds: true } });
    if (me?.activeFileIds !== json) {
      await prisma.user.update({ where: { id: req.user.id }, data: { activeFileIds: json } });
    }
    res.json({ success: true, count: ids.length });
  } catch (err) { next(err); }
}

// موظف المكتب: كل ملف يرفعه يُعمَّم فوراً على حسابات مدير المكتب / HR المكتب /
// مدير الشركة وباقي موظفي المكتب (زملاؤه) — بلا خطوة "مشاركة" يدوية (نفس أثر
// الضغط على "تحديد الكل" في UploadPage، حيث أصبحت القائمة هناك أيضاً بنفس هذه
// الأدوار). يشمل pharmacy_net أيضاً (استثناء من قاعدة "خصوصية pharmacy_net"
// العامة، مقصور على هذا الدور فقط — GET /api/files ومسارات
// pharmacy-analysis.controller.js عُدِّلت لتتحقق من FileUserShare بدل الاكتفاء
// بملكية userId).
// filter_page يبقى مستثنى: أداة تنظيف عمل شخصية بلا قيمة تُشارَك.
export async function autoSyncIfOfficeEmployee(user, fileId, fileType) {
  if (!user || user.role !== 'office_employee' || !fileId) return;
  if (fileType === 'filter_page') return;
  // مدير المنتج يُضاف مقيّداً بنفس مكتب الرافع كي لا تتسرّب الملفات بين المكاتب.
  const uploader = await prisma.user.findUnique({ where: { id: user.id }, select: { officeId: true } });
  const targets = await prisma.user.findMany({
    where: {
      isActive: true, id: { not: user.id },
      OR: [
        { role: { in: ['office_manager', 'office_hr', 'company_manager', 'office_employee'] } },
        ...(uploader?.officeId ? [{ role: 'product_manager', officeId: uploader.officeId }] : []),
      ],
    },
    select: { id: true },
  });
  if (targets.length === 0) return;
  await prisma.fileUserShare.createMany({
    data: targets.map(u => ({ fileId, userId: u.id })),
    skipDuplicates: true,
  });
}

/** ما بعد كل رفعة مبيعات (الرفع العادي والتلقائي من المجلد). */
async function afterSalesUpload(user, result, fileType) {
  // لا تُسقط نجاح الرفع لو فشلت خطوة التعميم التلقائي لسبب عابر
  try {
    await autoSyncIfOfficeEmployee(user, result?.uploadedFile?.id, fileType);
  } catch (syncErr) {
    console.error('[autoSyncIfOfficeEmployee]', syncErr);
  }
  // مطابقة اليزن↔المكتب («بدون الفارمسي») تُعاد في الخلفية — lib/yazenOfficeMatch.js.
  if (result?.uploadedFile?.id) scheduleYazenMatchForFiles([result.uploadedFile.id]);
  else scheduleYazenMatchForUser(user?.id);
  scheduleRepSaleReconcile(30_000); // طلبيات المندوبين «مكتب» و«ميركاتو» تُؤكَّد من الملف
}

/**
 * POST /api/upload-sales/auto — «مجلد المبيعات» (المرحلة 3): ملف واحد وصل من مجلد ربطه
 * المستخدم في المتصفح. يُعاين كالرفع الذكي، ثم:
 *   - action 'nothing': لا جديد ولا تصحيح — لا يُكتب شيء.
 *   - action 'review':  غير مألوف (autoUploadBlockers) — لا يُكتب شيء، والواجهة تفتحه للمراجعة.
 *   - action 'uploaded': يُرفع بالمسار القائم نفسه (النوع والعملة المحسومَين، و«أحدث ملف
 *     هو الصحيح» بقسمَي التعديل والإلغاء فقط) — ملف واحد ينقل بايتاته مرة واحدة.
 */
export async function autoUploadSales(req, res, next) {
  try {
    if (!req.file) {
      throw new AppError('No file uploaded. Send a multipart/form-data request with key "file".', 400, 'NO_FILE');
    }
    const userId = req.user?.id ?? null;
    const preview = await processUploadedFile(req.file, { userId, fileType: 'smart', dryRun: true });
    if (nothingToUpload(preview)) return res.json({ success: true, data: { action: 'nothing', preview } });
    const reasons = autoUploadBlockers(preview);
    if (reasons.length) return res.json({ success: true, data: { action: 'review', reasons, preview } });

    const plan = autoSupersedePlan(preview);
    const result = await processUploadedFile(req.file, {
      uploadedBy:     req.user?.username || null,
      userId,
      fileType:       preview.fileType,
      sourceCurrency: preview.currency,
      supersedeKinds: plan.kinds,
      supersedeMax:   plan.max,
    });
    await afterSalesUpload(req.user, result, preview.fileType);
    console.log(`[folder-auto] user ${userId} «${preview.fileName}»: +${result?.merge?.added ?? 0}، أُخفي ${result?.merge?.superseded?.count ?? 0}`);
    return res.status(201).json({ success: true, data: { action: 'uploaded', preview, result } });
  } catch (err) {
    next(err);
  }
}

/**
 * POST /api/upload-sales
 * Accepts a multipart Excel file and optional metadata.
 *
 * Request (multipart/form-data):
 *   - file:         Excel file (required)
 *   - uploadedBy:   string (optional)
 *   - repNameCol:   Excel column header for rep name (optional)
 *   - areaCol:      Excel column header for area (optional)
 *   - itemCol:      Excel column header for item (optional)
 *   - quantityCol:  Excel column header for quantity (optional)
 *   - totalValueCol: Excel column header for total value (optional)
 *
 * Response 201:
 *   { success, data: { rowCount, skipped, uploadedFile } }
 */
export async function uploadSales(req, res, next) {
  try {
    if (!req.file) {
      throw new AppError('No file uploaded. Send a multipart/form-data request with key "file".', 400, 'NO_FILE');
    }

    // Build optional column mapping from request body
    const columnMapping = {
      repName:    req.body.repNameCol    || undefined,
      area:       req.body.areaCol       || undefined,
      item:       req.body.itemCol       || undefined,
      quantity:   req.body.quantityCol   || undefined,
      totalValue: req.body.totalValueCol || undefined,
    };

    const fileType = req.body.fileType || 'sales';
    // الافتراضي: الانصهار داخل الملف التراكمي. الواجهة ترسل standalone=1 حين
    // يطلب المستخدم صراحةً ملفاً مستقلاً لهذه الرفعة (ملف تجريبي أو رفعة يريد
    // أن يبقى قادراً على حذفها بضغطة واحدة).
    const standalone = req.body.standalone === 'true' || req.body.standalone === '1';
    const result = await processUploadedFile(req.file, {
      uploadedBy:     req.body.uploadedBy || req.user?.username || null,
      columnMapping,
      userId:         req.user?.id ?? null,
      fileType,
      sourceCurrency: req.body.sourceCurrency || null,  // user-specified: 'IQD' | 'USD' | null
      mergeIntoCumulative: !standalone,
      // «الرفع الذكي» وحده يرسلهما: إخفاء صفوف رفعات سابقة غابت عن هذا الملف في فترته،
      // بحدّ أقصى ما وافق عليه المستخدم في المعاينة (lib/cumulativeSupersede.js).
      supersedeKinds: parseSupersedeKinds(req.body.supersede),
      supersedeMax:   Number(req.body.supersedeMax) || 0,
    });

    await afterSalesUpload(req.user, result, fileType);

    return res.status(201).json({
      success: true,
      data:    result,
    });
  } catch (err) {
    next(err);
  }
}

/**
 * POST /api/upload-sales/preview — «الرفع الذكي»: معاينة بلا أي كتابة (lib/uploadPreview.js).
 * نفس حقول /upload-sales؛ fileType الافتراضي 'smart' (يُحسم من اسم الملف وأوراقه)،
 * وsourceCurrency الفارغ = عملة الملف التراكمي القائم أو الكشف بالقيم. الرفع الفعلي بعدها
 * يرسل fileType وsourceCurrency المحسومَين هنا إلى /upload-sales كما هو.
 */
export async function previewUploadSales(req, res, next) {
  try {
    if (!req.file) {
      throw new AppError('No file uploaded. Send a multipart/form-data request with key "file".', 400, 'NO_FILE');
    }
    const fileType = ['smart', 'sales', 'returns', 'auto'].includes(req.body.fileType) ? req.body.fileType : 'smart';
    const sourceCurrency = ['IQD', 'USD'].includes(req.body.sourceCurrency) ? req.body.sourceCurrency : null;
    const data = await processUploadedFile(req.file, {
      userId: req.user?.id ?? null,
      fileType,
      sourceCurrency,
      mergeIntoCumulative: !(req.body.standalone === 'true' || req.body.standalone === '1'),
      dryRun: true,
    });
    return res.json({ success: true, data });
  } catch (err) {
    next(err);
  }
}

/**
 * POST /api/sales/extract-invoice
 * Accepts one or more invoice IMAGES (multipart, field "images") and returns
 * AI-extracted sale rows for review. Does NOT save anything.
 *
 * Body field "onlyAssignedItems" (optional, string 'true'/'1'): when set, rows
 * whose item doesn't confidently match one of the user's assigned items
 * (UserItemAssignment) are dropped, and kept rows' item names are rewritten to
 * the assigned item's canonical name.
 *
 * Response 200: { success, data: { rows: [...], droppedCount } }
 */
export async function extractInvoice(req, res, next) {
  try {
    const files = req.files || [];
    if (files.length === 0) {
      throw new AppError('لم يتم إرسال أي صورة. أرسل ملفات الصور في الحقل "images".', 400, 'NO_IMAGES');
    }
    const images = files.map(f => ({ mimeType: f.mimetype, base64: f.buffer.toString('base64') }));
    let rows = await extractInvoiceRows(images, { logContext: { source: 'site', userId: req.user?.id ?? null, userName: req.user?.displayName || req.user?.username } });
    await matchInvoiceCustomers(rows); // أسماء الصيدلية/المنطقة القانونية من الماستر أدمن
    let droppedCount = 0;
    const onlyAssigned = req.body?.onlyAssignedItems === 'true' || req.body?.onlyAssignedItems === '1';
    if (onlyAssigned) {
      ({ rows, droppedCount } = await filterRowsToAssignedItems(rows, req.user?.id ?? null));
    }
    // تخمين المندوب العلمي من (المنطقة + شركة الصنف + تعيين الصنف) — نفس مسار
    // طلبيات البوت. كان رفع الصورة يدوياً يتخطّاه كلياً فتبقى الخانة فارغة دائماً.
    // تحسين لا شرط: فشله يُعيد الصفوف كما هي.
    if (req.user?.id && rows.length) {
      try {
        await enrichRowsFromCatalog(rows, req.user.id, { linkOnly: true });
        const actor = await prisma.user.findUnique({ where: { id: req.user.id }, select: { id: true, officeId: true } });
        if (actor) await attachScientificRepGuess(rows, actor);
      } catch (e) {
        console.error('[extract-invoice] تعذّر تخمين المندوب العلمي:', e?.message);
      }
    }
    return res.json({ success: true, data: { rows, droppedCount } });
  } catch (err) {
    next(err);
  }
}

/**
 * POST /api/sales/manual
 * Persist manually-entered / invoice-extracted sale rows as Sale records,
 * merged into an existing file or into a new one.
 *
 * Body (application/json):
 *   rows:   [{ repName, item, company?, quantity, totalValue, unitPrice?, pharmacy?, warehouse?, area?, date?, invoiceNumber?, bonus? }]
 *   target: { fileId } | { newFileName, sourceCurrency? }
 *   pendingOrderId?: صفّ PendingBotOrder الذي رُوجعت صفوفه هنا — يُستهلَك (يُحذَف)
 *       بعد نجاح الحفظ. الحذف من السيرفر لا من العميل عمداً: لو مات التبويب بين
 *       الـ201 وطلب الحذف يبقى صفّ يتيم فتُحفَظ الطلبية مرتين.
 *
 * Response 201: { success, data: { addedCount, merged, unknownItems, uploadedFile } }
 */
export async function addManualSales(req, res, next) {
  try {
    const { rows, target, rememberItems, pendingOrderId, pendingOrderIds, confirmedDupSaleIds } = req.body || {};
    if (!Array.isArray(rows) || rows.length === 0) {
      throw new AppError('لا توجد صفوف للحفظ.', 400, 'NO_ROWS');
    }
    const reviewerId = req.user?.id ?? null;
    // مراجعة مجمَّعة: عدة طلبيات بوت في جدول واحد (pendingOrderIds) — والقديم
    // pendingOrderId (طلبية واحدة) ما زال مقبولاً.
    const orderIds = [...new Set([...(Array.isArray(pendingOrderIds) ? pendingOrderIds : []), pendingOrderId]
      .map(Number).filter(n => Number.isFinite(n) && n > 0))];
    const tgt = target || {};

    // الايتم من ايتمات المندوب المعيّنة له، ولا يُنشأ ايتم من هذا المسار (conditionItemGuard.js).
    const itemRes = await resolveConditionItems(rows, reviewerId);
    const badItems = itemRes.map((x, i) => (x.status === 'need_pick' ? `الصف ${i + 1}: ${itemPickMessage(String(rows[i]?.item ?? '').trim(), x)}` : null)).filter(Boolean);
    if (badItems.length) {
      throw new AppError(`${badItems.slice(0, 4).join('، ')}${badItems.length > 4 ? ` … و${badItems.length - 4} غيرها` : ''}.`, 422, 'ITEM_PICK_REQUIRED');
    }
    itemRes.forEach((x, i) => {
      if (x.status !== 'ok') return;
      const written = String(rows[i].item ?? '').trim();
      if (written && written !== x.item.name) rows[i].itemRaw = written;
      rows[i].item = x.item.name;
      rows[i].itemId = x.item.id;
      rows[i].company = x.item.scientificCompany?.name || rows[i].company;
    });
    const itemsVerified = itemRes.every(x => x.status === 'ok');

    // لكوديشن: لا منطقة جديدة — منطقة موجودة أو اسم المحافظة، ومندوب بغداد بلا تطابق
    // يجب أن تُختار منطقته من مناطقه (conditionAreaGuard.js). يُفحص قبل أي حفظ.
    if (tgt.condition) {
      await stampGroupProvinces(rows, reviewerId, orderIds); // طلبية كروب ⇒ محافظة كروبها
      const res = await resolveConditionAreas(rows, req.user?.id ?? null);
      const pick = res.map((x, i) => x.status === 'need_pick' ? i + 1 : 0).filter(Boolean);
      if (pick.length) {
        throw new AppError(`اختر منطقة الطلبية من مناطق المندوب للصفوف: ${pick.join('، ')} — الاسم المكتوب ليس من مناطق بغداد.`, 422, 'AREA_PICK_REQUIRED');
      }
      res.forEach((x, i) => {
        if (x.skipped || !rows[i]) return;
        if (x.area && String(rows[i].area ?? '').trim() !== x.area) rows[i].areaRaw = rows[i].area ?? null;
        rows[i].area = x.area;
        if (x.province && x.province !== 'بغداد' && !String(rows[i].province ?? '').trim()) rows[i].province = x.province;
      });
    }

    // الطلبية يراها مدير الشركة وموظف المكتب معاً: من يحفظ أولاً يحجزها، والثاني
    // يُرفَض بـ409 بدل أن تُحفَظ مرتين. الحجز يُحرَّر إن فشل الحفظ.
    const t0 = Date.now(); const tm = {}; // [1211] توقيت خطوات الحفظ — يُسجَّل إن طال
    const releaseClaim = await claimPendingOrders(reviewerId, orderIds, req.user?.displayName || req.user?.username);
    tm.claim = Date.now() - t0;
    const partitions = new Map(); // ownerId → rows
    const results = [];
    try {

    // طلبية محوَّلة لمدير الشركة تُحفَظ في ملف كوديشن **حساب الكروب الأصلي**
    // (الملف المشترك مع إدارة المكتب) لا في ملف شخصي عند المدير. loadOrderOrigins
    // يفحص أن الطلبية تخصّ المراجِع — فلا يكتب أحد في ملف غيره إلا بطلبية حُوِّلت له.
    const origins = (tgt.condition && orderIds.length) ? await loadOrderOrigins(reviewerId, orderIds) : new Map();
    // ملف اللكوديشن واحد للمكتب: طلبية البوت (أياً كان مُرسِلها — حساب الكروب أو
    // مدير يرسل من حسابه) وصور الفواتير اليدوية كلها تذهب لملف المكتب المشترك،
    // وإلا صار لكل مُرسِل/رافع «مبيعات اللكوديشن» خاصاً به.
    const sharedCond = tgt.condition && !tgt.fileId;
    const ownerCache = new Map();
    const condOwnerOf = async (uid) => {
      if (!sharedCond) return uid;
      if (!ownerCache.has(uid)) ownerCache.set(uid, await resolveSharedConditionOwner({ id: uid }));
      return ownerCache.get(uid);
    };
    for (const r of rows) {
      const { pendingOrderId: rowOrderId, botOrderId: _ignored, ...clean } = r || {};
      // رقم الطلبية يبقى مع الصف: حذف المندوب لرسالته لاحقاً يجد صفوفها به (revokedSavedOrders.js)
      const botOrderId = orderIds.length === 1 ? orderIds[0] : Number(rowOrderId);
      if (orderIds.includes(botOrderId)) clean.botOrderId = botOrderId;
      const owner = await condOwnerOf(origins.get(Number(rowOrderId)) ?? reviewerId);
      if (!partitions.has(owner)) partitions.set(owner, []);
      partitions.get(owner).push(clean);
    }

    let firstPart = true;
    for (const [ownerId, ownerRows] of partitions) {
      const tIns = Date.now();
      const result = await insertManualSales({
        rows:       ownerRows,
        target:     tgt,
        userId:     ownerId,
        actorId:    reviewerId,
        itemsVerified,
        uploadedBy: req.user?.username || null,
        // قرارات التوحيد تُحفَظ مرة واحدة (قواعد بنطاق الشركة لا الحساب).
        rememberItems: firstPart && Array.isArray(rememberItems) ? rememberItems : [],
      });
      firstPart = false;
      tm.insert = (tm.insert || 0) + (Date.now() - tIns);
      // أكّد المراجِع حفظ طلبية مكررة مع مسوق ⇒ قرار محسوم لا يعود لـ«الطلبيات المكررة». الفشل لا يُسقط الحفظ.
      if (tgt.condition && result?.batchId && Array.isArray(confirmedDupSaleIds) && confirmedDupSaleIds.length) {
        try {
          const n = await settleConfirmedDuplicates({ fileId: result.uploadedFile?.id, batchId: result.batchId, confirmedIds: confirmedDupSaleIds, ownerId, user: req.user });
          console.log(`[dup-confirm] file=${result.uploadedFile?.id} batch=${result.batchId} user=${reviewerId} settled=${n}`);
        } catch (e) { console.error('[dup-confirm]', e?.message); }
      }
      // ملف مسوقي محافظات أُعيد رفعه بعد مسحه ⇒ تعود قرارات التكرار السابقة. الفشل لا يُسقط الحفظ.
      if (tgt.condition && result?.batchId && ownerRows.some(r => r.channel === 'province')) {
        try {
          const d = await restoreAfterSave({ fileId: result.uploadedFile?.id, batchId: result.batchId, user: req.user });
          result.dupRestored = d.restored;
          result.dupRedeleted = d.redeleted;
          if (d.restored || d.redeleted) console.log(`[dup-memory] file=${result.uploadedFile?.id} batch=${result.batchId} restored=${d.restored} redeleted=${d.redeleted}`);
        } catch (e) { console.error('[dup-memory]', e?.message); }
      }
      const tPost = Date.now();
      const owner = ownerId === reviewerId
        ? req.user
        : await prisma.user.findUnique({ where: { id: ownerId }, select: { id: true, role: true } });
      try {
        await autoSyncIfOfficeEmployee(owner, result?.uploadedFile?.id, 'sales');
      } catch (syncErr) {
        console.error('[autoSyncIfOfficeEmployee]', syncErr);
      }
      if (orderIds.length || ownerId !== reviewerId) {
        try {
          await shareWithItemAssignees(result?.uploadedFile?.id, ownerId, reviewerId, result?.itemIds);
        } catch (shareErr) {
          console.error('[shareWithItemAssignees]', shareErr);
        }
      }
      tm.share = (tm.share || 0) + (Date.now() - tPost);
      results.push(result);
    }
    } catch (saveErr) {
      await releaseClaim();
      throw saveErr;
    }

    // الطلبية "استُهلكت" — نفس نمط commitVisitsImport، best-effort لا يُسقط الحفظ.
    const tCons = Date.now();
    if (reviewerId) for (const id of orderIds) await consumePendingOrder(reviewerId, id);
    tm.consume = Date.now() - tCons;
    const total = Date.now() - t0;
    if (total > 1500) console.log(`[manual-save] ${total}ms rows=${rows.length} orders=${orderIds.length} parts=${partitions.size} ${Object.entries(tm).map(([k, v]) => `${k}=${v}`).join(' ')}`);

    const first = results[0] || {};
    const data = results.length <= 1 ? first : {
      ...first,
      addedCount:      results.reduce((s, r) => s + (r.addedCount || 0), 0),
      skippedCount:    results.reduce((s, r) => s + (r.skippedCount || 0), 0),
      rememberedCount: results.reduce((s, r) => s + (r.rememberedCount || 0), 0),
      unknownItems:    results.flatMap(r => r.unknownItems || []),
      newAreaCount:    results.reduce((s, r) => s + (r.newAreaCount || 0), 0),
      // الملف الذي يراه المراجِع: ملفه هو إن وُجد، وإلا الأول (مُشارَك معه أعلاه).
      uploadedFile:    (results.find((_, i) => [...partitions.keys()][i] === reviewerId) || first).uploadedFile,
    };
    return res.status(201).json({ success: true, data });
  } catch (err) {
    next(err);
  }
}

/**
 * طلبيات البوت المحفوظة في ملف كوديشن تظهر «عند كل الأشخاص المعنيين الذين أُسنِد
 * لهم هذا الايتم» (طلب صاحب المشروع): مشاركة الملف (FileUserShare) مع كل مستخدم نشط
 * في مكتب صاحب الملف له UserItemAssignment على ايتم من المحفوظ، ومع المراجِع نفسه.
 * المشاركة لا توسّع الرؤية داخل الملف — نطاق ايتمات كل مستخدم يبقى يفلتر صفوفه.
 */
async function shareWithItemAssignees(fileId, ownerId, reviewerId, itemIds) {
  if (!fileId) return;
  const owner = await prisma.user.findUnique({ where: { id: ownerId }, select: { officeId: true } });
  const ids = Array.isArray(itemIds) ? itemIds.filter(Boolean) : [];
  const assignees = ids.length
    ? await prisma.userItemAssignment.findMany({
        where: {
          itemId: { in: ids },
          user: { isActive: true, ...(owner?.officeId != null ? { officeId: owner.officeId } : {}) },
        },
        select: { userId: true },
      })
    : [];
  const userIds = new Set(assignees.map(a => a.userId));
  if (reviewerId) userIds.add(reviewerId);
  userIds.delete(ownerId);
  if (!userIds.size) return;
  await prisma.fileUserShare.createMany({
    data: [...userIds].map(userId => ({ fileId, userId })),
    skipDuplicates: true,
  });
}

/**
 * POST /api/files/:id/move-to-shared-condition[?dryRun=1]
 * ينقل ملف لكوديشن خاصاً بحساب إلى ملف اللكوديشن المشترك للمكتب ثم يحذفه.
 * راجع moveConditionFileToShared في sales.service.js.
 */
export async function moveConditionToShared(req, res, next) {
  try {
    const fileId = Number(req.params.id);
    if (!Number.isInteger(fileId)) throw new AppError('معرّف غير صالح', 400, 'BAD_ID');
    const dryRun = req.query.dryRun === '1';
    const data = await moveConditionFileToShared({ fileId, user: req.user, dryRun });
    if (!dryRun) console.log(`[condition-move] file #${fileId} by user ${req.user?.id}:`, JSON.stringify(data));
    return res.json({ success: true, data });
  } catch (err) {
    next(err);
  }
}

/**
 * POST /api/sales/condition-match
 * مطابقة أسماء ايتمات/شركات ملف لكوديشن المحافظات بكتالوج المكتب — قراءة فقط.
 * Body: { pairs: [{ item, company }] }
 * 200: { success, data: { catalog, companyList, items, companies } }
 */
export async function conditionMatch(req, res, next) {
  try {
    const pairs = Array.isArray(req.body?.pairs) ? req.body.pairs.slice(0, 5000) : [];
    const [matched, rules] = await Promise.all([matchConditionNames(req.user, pairs), loadMarketerRules(req.user.id)]);
    const data = applyItemRules(matched, rules);
    return res.json({ success: true, data });
  } catch (err) {
    next(err);
  }
}

/**
 * POST /api/sales/check-names
 * يفحص أسماء الايتمات والشركات في الصفوف قبل حفظها ويُرجع ما يحتاج تأكيد
 * المستخدم. قراءة فقط — لا يُنشئ ولا يُعدّل شيئاً.
 *
 * Body: { rows: [{ item, company }] }
 * 200: { success, data: { items, companies, scope } }
 */
export async function checkNames(req, res, next) {
  try {
    const { rows } = req.body || {};
    const data = await checkManualNames({ rows, userId: req.user?.id ?? null });
    return res.json({ success: true, data });
  } catch (err) {
    next(err);
  }
}

/**
 * POST /api/sales/check-duplicates
 * هل الفواتير/الطلبيات المراجَعة محفوظة سابقاً (ملف الكوديشن + ملف الوجهة)؟
 * قراءة فقط — للتنبيه في شبكة المراجعة قبل الحفظ. راجع lib/manualDuplicateCheck.js.
 *
 * Body: { rows: [{ group, invoiceNumber, date, pharmacy, area, item, company, quantity }], target?, receivedAt? }
 * 200: { success, data: { groups, rows, checkedFiles } }
 */
export async function checkDuplicates(req, res, next) {
  try {
    const { rows, target, receivedAt, pendingOrderIds, looseWarehouse } = req.body || {};
    const at = receivedAt ? new Date(receivedAt) : null;
    // طلبيات محوَّلة لمدير الشركة تُحفَظ في ملف كوديشن حساب الكروب — فالتكرار
    // يُفحَص مقابل ذلك الملف لا ملف المدير.
    let userId = req.user?.id ?? null;
    if (target?.condition && Array.isArray(pendingOrderIds) && pendingOrderIds.length) {
      const origins = [...new Set((await loadOrderOrigins(userId, pendingOrderIds)).values())];
      if (origins.length === 1) userId = origins[0];
    }
    // ملف اللكوديشن المشترك للمكتب — نفس وجهة الحفظ في addManualSales.
    if (target?.condition && !target?.fileId) {
      userId = await resolveSharedConditionOwner({ id: userId });
    }
    const data = await checkManualDuplicates({
      rows, target: target || {}, userId,
      receivedAt: at && isFinite(at.getTime()) ? at : null,
      looseWarehouse: looseWarehouse === true,
    });
    return res.json({ success: true, data });
  } catch (err) {
    next(err);
  }
}

/**
 * GET /api/sales/warehouse-gap-scope
 * يُرجع نطاق المستخدم (شركاته/ايتماته/فريقه/مذاخره الاقتراحية) بصيغة JSON —
 * لتغذية اقتراحات ذكية (كتابة حرّة + فلترة فورية) في واجهة الإدخال المباشر
 * داخل التطبيق، بعكس /warehouse-gap-template الذي يبني ملف إكسل للتنزيل.
 */
export async function getWarehouseGapScopeJson(req, res, next) {
  try {
    if (!req.user) throw new AppError('غير مصرّح.', 401, 'UNAUTHORIZED');
    const data = await getWarehouseGapScope(req.user);
    return res.json({ success: true, data });
  } catch (err) {
    next(err);
  }
}

/**
 * GET /api/sales/warehouse-gap-template
 * يُنزّل ملف إكسل خاص بالمستخدم الحالي (شركاته/ايتماته/فريقه) لتوثيق مبيعات
 * مذاخر غابت عن ملف ميركاتو. يُملأ ويُعاد رفعه عبر /api/sales/warehouse-gap-parse.
 */
export async function downloadWarehouseGapTemplate(req, res, next) {
  try {
    if (!req.user) throw new AppError('غير مصرّح.', 401, 'UNAUTHORIZED');
    const { buffer, filename } = await buildWarehouseGapTemplateForUser(req.user, { withProvince: req.query.province === '1' });
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', `attachment; filename="${encodeURIComponent(filename)}"`);
    return res.send(buffer);
  } catch (err) {
    next(err);
  }
}

/**
 * POST /api/sales/warehouse-gap-parse
 * Multipart: file (نموذج المذاخر المُعبَّأ). معاينة فقط — لا يكتب في قاعدة
 * البيانات؛ الحفظ الفعلي يتم بعدها عبر POST /api/sales/manual (نفس مسار
 * المبيعات اليدوية) بعد مراجعة المستخدم وفحص الأسماء.
 */
export async function parseWarehouseGapUpload(req, res, next) {
  try {
    if (!req.file) throw new AppError('لم يتم إرفاق ملف.', 400, 'NO_FILE');
    const data = await parseWarehouseGapFile(req.file.buffer, req.user?.id ?? null);
    // ملف طلبيات (دوفايد/المسوقين): طلبية محفوظة سابقاً في اللكوديشن تُعلَّم «مكررة» كما في السحب.
    if (data.format === 'tasks' && data.rows?.length) {
      const { markSavedBefore } = await import('../dofied/dofied.orders.js');
      data.rows = await markSavedBefore(data.rows);
    }
    return res.json({ success: true, data });
  } catch (err) {
    next(err);
  }
}
/**
 * GET /api/sales/months?fileIds=1,2&recordType=sale
 *
 * الأشهر الموجودة فعلاً داخل الملفات المفعّلة — تُغذّي شرائح اختيار الشهر في
 * «التحليل الشامل» و«علمي» و«تجاري». تُرجع أيضاً `latest` (آخر شهر فيه بيانات)
 * وهو ما تختاره الواجهة افتراضياً، و`undatedCount` لشريحة «بلا تاريخ».
 *
 * 200: { success, data: { months: [{ ym, label, short, count }], undatedCount, latest } }
 */
export async function getSalesMonths(req, res, next) {
  try {
    const ids = String(req.query.fileIds || '').split(',').map(Number).filter(Boolean);
    if (ids.length === 0) {
      return res.json({ success: true, data: { months: [], undatedCount: 0, latest: null } });
    }
    // نفس بوّابة الوصول التي تحرس كل استعلامات المبيعات: مالك أو مُشارَك معه.
    // بدونها كان بالإمكان استكشاف أشهر ملفات حسابات أخرى بتخمين المعرّفات.
    const scope = await resolveFileScope(req.user?.id ?? null, ids.join(','));
    const allowed = scope?.uploadedFileId?.in ?? (scope?.uploadedFileId ? [scope.uploadedFileId] : []);
    const recordType = req.query.recordType === 'sale' || req.query.recordType === 'return'
      ? req.query.recordType : null;
    const data = await listSalesMonths(prisma, allowed, recordType);
    return res.json({ success: true, data });
  } catch (err) { next(err); }
}

/**
 * GET /api/sales/date-range?fileIds=1,2&month=2026-12  (أو startDate/endDate)
 * أول وآخر يوم فيه مبيع مرفوع داخل الملفات المفعّلة ضمن الفترة — «المبيع من 1-12 إلى 10-12»
 * في شريط صفحة التقارير (SalesCoverageStrip). المبيع فقط بلا إرجاعات، ولا يتجاوز اليوم:
 * تاريخ مستقبلي (خطأ إدخال أو صف سُجّل بآخر الشهر) ليس «آخر يوم مرفوع». bySource: أول/آخر يوم لكل مصدر (المكتب / ميركاتو / اللكوديشن).
 */
export async function getSalesDateRange(req, res, next) {
  try {
    const ids = String(req.query.fileIds || '').split(',').map(Number).filter(Boolean);
    const empty = { first: null, last: null, bySource: {} };
    if (ids.length === 0) return res.json({ success: true, data: empty });
    const scope = await resolveFileScope(req.user?.id ?? null, ids.join(','));
    const allowed = (scope?.uploadedFileId?.in ?? (scope?.uploadedFileId ? [scope.uploadedFileId] : [])).map(Number).filter(Number.isInteger);
    if (allowed.length === 0) return res.json({ success: true, data: empty });
    let range = req.query.month ? monthToRange(String(req.query.month)) : null;
    const sd = req.query.startDate ? new Date(String(req.query.startDate)) : null;
    const ed = req.query.endDate ? new Date(String(req.query.endDate)) : null;
    if (!range && sd && !isNaN(sd) && ed && !isNaN(ed)) range = { startDate: sd, endDate: new Date(ed.getTime() + 86400000 - 1) };
    const from = range && range.startDate > UNDATED_CUTOFF ? range.startDate : UNDATED_CUTOFF;
    const today = new Date(Date.now() + 3 * 3600000); // بتوقيت بغداد
    today.setUTCHours(23, 59, 59, 999);
    const params = [from, range && range.endDate < today ? range.endDate : today];
    const rows = await prisma.$queryRawUnsafe(
      `SELECT CASE WHEN f."mergeGroup" LIKE '%|condition' THEN 'condition'
                   WHEN f."sourceSystem" = 'mercato' THEN 'mercato' ELSE 'office' END AS src,
              to_char(MIN(s."saleDate" AT TIME ZONE 'UTC'), 'YYYY-MM-DD') AS first,
              to_char(MAX(s."saleDate" AT TIME ZONE 'UTC'), 'YYYY-MM-DD') AS last
         FROM sales s
         JOIN uploaded_files f ON f.id = s."uploadedFileId"
        WHERE s."uploadedFileId" IN (${allowed.join(',')})
          AND s."isHidden" = false
          AND s."recordType" = 'sale'
          AND s."saleDate" >= $1 AND s."saleDate" <= $2
        GROUP BY 1`, ...params);
    const bySource = {};
    let first = null, last = null;
    for (const r of rows) {
      bySource[r.src] = { first: r.first, last: r.last };
      if (!first || r.first < first) first = r.first;
      if (!last || r.last > last) last = r.last;
    }
    res.json({ success: true, data: { first, last, bySource } });
  } catch (err) { next(err); }
}


const itemOption = (i) => ({ id: i.id, name: i.name, price: i.price ?? null, warehousePrice: i.warehousePrice ?? null, scientificCompany: i.scientificCompany ?? null });

/**
 * POST /api/sales/manual/item-check — نفس فحص الايتم في الحفظ، للواجهة قبل الحفظ.
 * Body: { rows: [{ item, itemId?, scientificRep?, source?, channel? }] }
 * Response: { data: [{ status, item?, rep?, reason?, message?, options? }] }
 */
export async function checkManualItems(req, res, next) {
  try {
    const rows = Array.isArray(req.body?.rows) ? req.body.rows.slice(0, 2000) : [];
    const out = await resolveConditionItems(rows, req.user?.id ?? null);
    res.json({ success: true, data: out.map((x, i) => ({
      status: x.status, rep: x.rep ?? null,
      ...(x.item ? { item: itemOption(x.item) } : {}),
      ...(x.status === 'need_pick' ? { reason: x.reason, message: itemPickMessage(String(rows[i]?.item ?? '').trim(), x), options: x.options.map(itemOption) } : {}),
    })) });
  } catch (e) { next(e); }
}

/** GET /api/sales/rep-items?rep=<الاسم> — ايتمات المندوب للاختيار (بلا مندوب معروف: كتالوج المكتب). */
export async function listRepItems(req, res, next) {
  try {
    const ctx = await loadConditionItemContext(req.user?.id ?? null);
    const { rep, items } = await ctx.scopeOf(String(req.query.rep ?? ''));
    res.json({ success: true, data: { enabled: ctx.enabled, rep, items: items.map(itemOption) } });
  } catch (e) { next(e); }
}

/**
 * POST /api/sales/manual/area-check — نفس فحص المنطقة في الحفظ، للواجهة قبل الحفظ.
 * Body: { rows: [{ area, province?, scientificRep?, repName? }] }
 * Response: { data: [{ status, area, province, options? }] }
 */
export async function checkManualAreas(req, res, next) {
  try {
    const rows = Array.isArray(req.body?.rows) ? req.body.rows.slice(0, 2000) : [];
    await stampGroupProvinces(rows, req.user?.id ?? null);
    res.json({ success: true, data: await resolveConditionAreas(rows, req.user?.id ?? null) });
  } catch (e) { next(e); }
}
