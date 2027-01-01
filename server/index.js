import { fixProvinceNamedAreaCollisions } from './lib/provinceNameCollision.js';
import { migrateProvinceSurveyToProvinceAreas } from './lib/provinceVisitSurvey.js';
import express from 'express';
import compression from 'compression';
import multer from 'multer';
import cors from 'cors';
import XLSX from 'xlsx';
import XLSXStyle from 'xlsx-js-style'; // same API as xlsx, but writes cell styles (fills/fonts)
import dotenv from 'dotenv';
import path from 'path';
import { fileURLToPath } from 'url';
import fs from 'fs';
import bcrypt from 'bcryptjs';
import prisma from './lib/prisma.js';
import { ensurePrimaryCompanies } from './lib/ensurePrimaryCompanies.js';
import { hasNonProvinceSubordinates } from './lib/provinceScope.js';
import { detachScientificFromMarketerManagers } from './lib/companyManagerLink.js';
import { autoEnrollAllReps, cleanForeignManagerLinks, detachMarketersFromTeams } from './modules/province-teams/province-teams.service.js';
import { clearStaleMarketerKind } from './modules/admin-users/admin-users.controller.js';
import { backfillSalesDataFileOfficeSync } from './lib/backfillSalesDataFileOfficeSync.js';
import { backfillProductManagerFileShares } from './lib/backfillProductManagerFileShares.js';
import { backfillConditionFileShares } from './lib/officeFileShares.js';
import { backfillCustomerInfoNorm } from './lib/backfillCustomerInfoNorm.js';
import { backfillMercatoManualRows } from './lib/backfillMercatoManualRows.js';
import { repairSurveyAreaProvince } from './lib/repairSurveyAreaProvince.js';
import { backfillVisitImportDuplicates } from './lib/visitImportDedup.js';
import { updateConditionRow, deleteConditionRow, canEditConditionFile } from './modules/sales/sales.service.js';
import { loadConditionSheets, attachMarketerReportRows, scopeSheetsToRoster, buildCompanySheet, buildConditionWorkbook, migrateRowsToConditionFiles, transitSourceFiles, filterSheetsByProvince, renameConditionFiles, attachConditionTeams, filterConditionByTeam } from './lib/conditionFile.js';
import { buildDuplicateReview, refreshReview, deleteDuplicateRows, setDuplicateKeep } from './lib/duplicateReview.js';
import { listProvinceMismatches, resolveProvinceMismatch } from './modules/orders/province-check.js';
import { attachOrigins, attachAddedBy } from './lib/orderOrigin.js';
import { listDeletions, markLostToTransit, restoreDeletions, attachPriorDeletions, restoreDeletion, importDeletionsFromLog } from './lib/duplicateDeletions.js';
import { listTransitInYazen } from './lib/yazenTransit.js';
import { flagConditionRowsInMercato, flagConditionTransitDups, flagConditionSelfDups } from './lib/manualDuplicateCheck.js';

// ── New modules ──────────────────────────────────────────────
import { errorHandler } from './middleware/errorHandler.js';
import { requireAuth } from './middleware/authMiddleware.js';
import { heavyGetCache, bumpOnWrite, getDataVersion, startHeavyCachePersistence } from './middleware/heavyGetCache.js';
import { activityMiddleware } from './lib/activityLogger.js';
import { buildNormalizationMap, areSimilar, normalizeStr, similarity } from './lib/fuzzyMatch.js';
import { normalizeItemKey, normalizeAreaName, loadCompanyContext, resolveItemName } from './lib/itemResolver.js';
import { mergeAreaInto, mergeDuplicateAreasByName, listAreaMerges } from './lib/mergeAreas.js';
import { renameArea, linkArea, ownAreaRow } from './lib/areaUnify.js';
import { surveyNamesOf } from './lib/surveyAreaSync.js';
import { invalidateAreaSnapshot, buildKnownAreaLookup } from './lib/areaResolver.js';
import { addSubAreas, detachSubAreas, detachMismatched, idsWithChildren, loadHierarchySuggestions } from './lib/areaHierarchy.js';
import { getAreaOrigins, summarizeOrigins } from './lib/areaOrigins.js';
import { previewMergeGroups, mergeExistingFiles } from './lib/cumulativeMerge.js';
import {
  refreshCumulativeFile, ensureLegacyBatch, batchDateRanges, releaseBatch, reactivateBatch,
} from './lib/cumulativeFile.js';
import { UNDATED_CUTOFF, listSalesMonths, monthToRange } from './lib/salesMonths.js';
import { resyncHiddenRows } from './modules/sales/file-editor.controller.js';
import { auditCumulativeFile } from './lib/cumulativeAudit.js';
import { resolveAreaScope, isFieldRole } from './lib/surveyDoctors.js';
import {
  seedProvinces, autoMatchProvinces, seedSubProvinces, autoMatchSubProvinces,
  PROVINCE_COLUMN_ALIASES, buildProvinceLookup, matchProvinceName, extractRawColumnValue,
} from './lib/provinces.js';
import { startPharmacyAlertScheduler } from './modules/pharmacy-analysis/pharmacy-alerts.scheduler.js';
import { startRetention } from './modules/tracking/retention.js';
import { startRepFollowupScheduler } from './modules/rep-followup/rep-followup.scheduler.js';
import { startDispatchTimers } from './modules/warehouse-dispatch/dispatch.core.js';
import { backfillWarehouseWaIds } from './modules/warehouse-dispatch/dispatch.service.js';
import { backfillOrderSends, backfillWarehouseSeqs } from './modules/rep-orders/rep-orders.service.js';
import { resolveEffectiveAreaIds, resolveEffectiveAreas, syncUserAreaDerivedLinks, userIdsAssignedToProvinces, userIdsAssignedToSubProvinces } from './lib/areaScope.js';
import { resolveStockScope, filterStockFiles, loadCompanyLabelResolver, applyCompanyLabelsToFiles } from './lib/stockScope.js';
import {
  getAllItems, getAllReps, getAllCompanies,
  mergeItems, mergeReps, mergeCompanies,
  normalizeArabic, findOrCreateArea,
} from './modules/sales/sales.repository.js';
import { COLUMN_ALIASES } from './modules/sales/sales.service.js';
import { AREA_LEVELS } from './lib/areaLevels.js';
import authRoutes              from './modules/auth/auth.routes.js';
import usersRoutes             from './modules/users/users.routes.js';
import salesRoutes              from './modules/sales/sales.routes.js';
import representativesRoutes    from './modules/representatives/representatives.routes.js';
import reportsRoutes            from './modules/reports/reports.routes.js';
import scientificRepsRoutes     from './modules/scientific-reps/scientific-reps.routes.js';
import repFieldSurveyRoutes     from './modules/rep-field-survey/rep-field-survey.routes.js';
import { withLinkedRowText } from './lib/conditionRowText.js';
import { getRawSalesForExport, getGroupRawSalesForExport, expandOwnerIdsByCompany } from './modules/scientific-reps/scientific-reps.service.js';
import doctorsRoutes            from './modules/doctors/doctors.routes.js';
import monthlyPlansRoutes       from './modules/monthly-plans/monthly-plans.routes.js';
import smartMonthlyPlansRoutes  from './modules/smart-monthly-plans/smart-monthly-plans.routes.js';
import dailyPlansRoutes         from './modules/daily-plans/daily-plans.routes.js';
import superAdminRoutes         from './modules/super-admin/super-admin.routes.js';
import surveyAdminRoutes        from './modules/super-admin/survey-admin.routes.js';
import repFieldSurveyAdminRoutes from './modules/rep-field-survey/rep-field-survey.admin.routes.js';
import officesRoutes            from './modules/offices/offices.routes.js';
import companiesRoutes          from './modules/companies/companies.routes.js';
import catalogImportRoutes      from './modules/companies/catalog-import.routes.js';
import adminUsersRoutes         from './modules/admin-users/admin-users.routes.js';
import aiAssistantRoutes        from './modules/ai-assistant/ai-assistant.routes.js';
import quizAssistRoutes         from './modules/quiz-assist/quiz-assist.routes.js';
import commercialRoutes          from './modules/commercial/commercial.routes.js';
import trackingRoutes             from './modules/tracking/tracking.routes.js';
import masterSurveyRoutes        from './modules/master-survey/master-survey.routes.js';
import companyMembersRoutes      from './modules/company-members/company-members.routes.js';
import itemsCatalogRoutes        from './modules/items-catalog/items-catalog.routes.js';
import roleplayRoutes            from './modules/roleplay/roleplay.routes.js';
import distributorSalesRoutes    from './modules/distributor-sales/distributor-sales.routes.js';
import doctorArchiveRoutes       from './modules/doctor-archive/doctor-archive.routes.js';
import pharmacyAnalysisRoutes   from './modules/pharmacy-analysis/pharmacy-analysis.routes.js';
import itemAnalysisRoutes        from './modules/item-analysis/item-analysis.routes.js';
import showcaseRoutes            from './modules/showcase/showcase.routes.js';
import targetsRoutes              from './modules/targets/targets.routes.js';
import bonusSalesRoutes           from './modules/bonus-sales/bonus-sales.routes.js';
import stockLedgerRoutes         from './modules/stock-ledger/stock-ledger.routes.js';
import { userRouter as warehouseRegistryRoutes, saRouter as warehouseRegistrySaRoutes } from './modules/warehouse-registry/warehouse-registry.routes.js';
import { userRouter as clientRegistryRoutes, saRouter as clientRegistrySaRoutes } from './modules/client-registry/client-registry.routes.js';
import { removeBaselineForDeletedStockFile } from './modules/stock-ledger/stock-ledger.service.js';
import stockFlowRoutes           from './modules/stock-flow/stock-flow.routes.js';
import officeStockRoutes         from './modules/office-stock/office-stock.routes.js';
import installHelpRoutes        from './modules/install-help/install-help.routes.js';
import { aiReportRoutes, aiReportSaRoutes } from './modules/ai-reports/ai-reports.routes.js';
import smartAskRoutes           from './modules/smart-ask/smart-ask.routes.js';
import telegramRoutes            from './modules/telegram/telegram.routes.js';
import telegramLinksRoutes       from './modules/telegram/telegram-links.routes.js';
import { resumeInterruptedOrders } from './modules/telegram/telegram.service.js';
import { appUsageRoutes, appUsageSaRoutes } from './modules/app-usage/app-usage.routes.js';
import { portalRoutes as pharmacyPortalRoutes, repRoutes as pharmacyLinksRoutes, saRoutes as pharmacyAccountsSaRoutes } from './modules/pharmacy-portal/pharmacy-portal.routes.js';
import { resumePharmacyReads } from './modules/pharmacy-portal/pharmacy-portal.reader.js';
import aiCostsRoutes             from './modules/ai-costs/ai-costs.routes.js';
import aiUsageRoutes             from './modules/telegram/ai-usage.routes.js';
import ordersRoutes              from './modules/orders/orders.routes.js';
import viberRoutes               from './modules/viber/viber.routes.js';
import viberLinksRoutes          from './modules/viber/viber-links.routes.js';
import whatsappRoutes            from './modules/whatsapp/whatsapp.routes.js';
import whatsappLinksRoutes       from './modules/whatsapp/whatsapp-links.routes.js';
import { appRouter as waCampaignsRoutes, saRouter as waCampaignsSaRoutes } from './modules/wa-campaigns/wa-campaigns.routes.js';
import { resumeCampaigns } from './modules/wa-campaigns/wa-campaigns.service.js';
import { backfillParties } from './modules/whatsapp/wa-chat-log.js';
import engagementRoutes          from './modules/engagement/engagement.routes.js';
import repFollowupRoutes         from './modules/rep-followup/rep-followup.routes.js';
import provinceTeamsRoutes       from './modules/province-teams/province-teams.routes.js';
import repOrdersRoutes          from './modules/rep-orders/rep-orders.routes.js';
import repSalesRoutes           from './modules/rep-sales/rep-sales.routes.js';
import warehouseDispatchRoutes  from './modules/warehouse-dispatch/dispatch.routes.js';
import { resumeListenInbox } from './modules/wa-groups/wa-groups.listen.js';
import { backfillCardSamples } from './lib/invoiceCardAuto.js';
import dofiedRoutes from './modules/dofied/dofied.routes.js';
import repExternalLinksSaRoutes from './modules/scientific-reps/externalLinks.sa.routes.js';
import orderLearningSaRoutes from './modules/orders/order-learning.sa.routes.js';
import { startDofiedScheduler } from './modules/dofied/dofied.sync.js';
import { scheduleYazenMatchForFiles, scheduleYazenMatchForUser, startYazenMatchOnBoot } from './lib/yazenOfficeMatch.js';
import { startRepSaleReconcile } from './lib/repSaleReconcileTrigger.js';
import { internalRouter as waGroupsInternalRoutes, adminRouter as waGroupsAdminRoutes, saRouter as waGroupsSaRoutes } from './modules/wa-groups/wa-groups.routes.js';

dotenv.config();

const app = express();

// __serverDir must be defined before multer so uploads path is absolute
const __serverDir = path.dirname(fileURLToPath(import.meta.url));
const distPath    = path.join(__serverDir, '..', 'dist');

// Ensure uploads directory exists (Railway ephemeral filesystem)
const uploadsDir = path.join(__serverDir, 'uploads');
if (!fs.existsSync(uploadsDir)) fs.mkdirSync(uploadsDir, { recursive: true });

const upload = multer({ dest: uploadsDir });

// Shared rep-report exports (downloaded via a tokenised public link sent over WhatsApp)
const reportSharesDir = path.join(__serverDir, 'report-shares');
if (!fs.existsSync(reportSharesDir)) fs.mkdirSync(reportSharesDir, { recursive: true });
const REPORT_SHARE_TTL_MS = 7 * 24 * 60 * 60 * 1000; // links valid 7 days

// Multer for item images (keeps file extension, stores in uploads/items/)
const imageUpload = multer({
  storage: multer.diskStorage({
    destination: (req, file, cb) => {
      const dir = path.join(__serverDir, 'uploads', 'items');
      if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
      cb(null, dir);
    },
    filename: (req, file, cb) => {
      const ext = path.extname(file.originalname).toLowerCase() || '.jpg';
      cb(null, `item-${req.params.id}-${Date.now()}${ext}`);
    },
  }),
  limits: { fileSize: 5 * 1024 * 1024 },
  fileFilter: (req, file, cb) => {
    if (file.mimetype.startsWith('image/')) cb(null, true);
    else cb(new Error('ملفات الصور فقط مسموح بها'), false);
  },
});

app.use(cors());
// ── ضغط الاستجابات ────────────────────────────────────────────
// حزم الواجهة وردود الـAPI نصّية وتُضغط 4-5 أضعاف. بدون هذا كان المتصفح ينزّل
// عدة ميغابايت خام لكل جلسة جديدة، وهو أوضح سبب لبطء فتح الصفحات على اتصال ضعيف.
// threshold: لا فائدة من ضغط الردود الصغيرة (تكلفة CPU بلا مكسب) على سيرفر صغير.
app.use(compression({ threshold: 1024 }));
// ── سجلّ الطلبات البطيئة ─────────────────────────────────────
// nginx لا يسجّل مدة الطلب، فلا نعرف أي تقرير هو البطيء فعلاً. نكتب في سجل PM2
// كل طلب API استغرق أكثر من ثانية: `[slow] 2350ms GET /api/...`.
app.use('/api', (req, res, next) => {
  const t0 = Date.now();
  res.on('finish', () => {
    const ms = Date.now() - t0;
    if (ms >= 1000) console.log(`[slow] ${ms}ms ${req.method} ${req.originalUrl.slice(0, 200)}${req.headers['x-heavy-warm'] ? ' (warm)' : ''}${res.get('X-Heavy-Cache') ? ` [${res.get('X-Heavy-Cache')}]` : ''}`);
  });
  next();
});
// مخبأ تقارير المحافظات/بغداد الثقيلة + إبطاله بعد كل كتابة — server/middleware/heavyGetCache.js
app.use('/api', bumpOnWrite, heavyGetCache);
// توقيعا فايبر (X-Viber-Content-Signature) وواتساب (X-Hub-Signature-256) يُحسَبان على الجسم **الخام** الذي يستهلكه
// express.json ويرميه. نحفظه لذلك المسار وحده كي لا نُبقي 50 ميجا في الذاكرة على
// كل طلب عادي. راجع server/modules/viber/viber.controller.js.
app.use(express.json({
  limit: '50mb',
  verify: (req, _res, buf) => {
    if (req.originalUrl === '/api/viber/webhook' || req.originalUrl === '/api/whatsapp/webhook') req.rawBody = buf;
  },
}));
app.use(activityMiddleware); // Log non-GET authenticated actions

// ── إثبات ملكية الدومين لتطبيق أندرويد (TWA — مجلد android/) ─────
// بدونه يفتح التطبيق بشريط عنوان المتصفح. express.static يتجاهل مجلدات النقطة فكان
// المسار يعود بـindex.html. بعد أول رفع على Play تُضاف هنا بصمة «App signing key»
// من Play Console (Google توقّع النسخة المنشورة بمفتاحها) مع إبقاء بصمة الرفع.
const ANDROID_CERT_SHA256 = [
  'E2:4A:A1:B9:D6:04:BC:6F:33:4E:FA:BD:FE:39:21:E0:52:2E:38:7C:B7:D6:5A:EB:79:BC:A1:B5:E1:36:52:01', // مفتاح الرفع
];
app.get('/.well-known/assetlinks.json', (_req, res) => {
  res.json([{
    relation: ['delegate_permission/common.handle_all_urls'],
    target: { namespace: 'android_app', package_name: 'xyz.ordinesales.app', sha256_cert_fingerprints: ANDROID_CERT_SHA256 },
  }]);
});

// ── Serve React frontend in production (BEFORE auth) ─────────

// صفحتان عامتان يطلبهما متجر التطبيقات (بلا دخول)
app.get('/privacy', (_req, res) => res.sendFile(path.join(distPath, 'privacy.html')));
app.get('/delete-account', (_req, res) => res.sendFile(path.join(distPath, 'delete-account.html')));

if (process.env.NODE_ENV === 'production') {
  app.use(express.static(distPath, {
    // ملفات /assets تحمل بصمة محتوى في اسمها (index-a1b2c3.js) — أي تعديل يغيّر
    // الاسم، فتخزينها سنة كاملة آمن ويجعل كل زيارة تالية بلا تنزيل إطلاق.
    // index.html بلا بصمة، فيجب ألا يُخزَّن وإلا بقي المستخدم على نسخة قديمة
    // تشير إلى حزم حُذفت في آخر نشر (deploy.ps1 يمسح assets القديمة).
    setHeaders(res, filePath) {
      if (filePath.includes(`${path.sep}assets${path.sep}`)) {
        res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
      } else if (filePath.endsWith('index.html')) {
        res.setHeader('Cache-Control', 'no-cache');
      }
    },
  }));
  console.log('✓ Serving static files from:', distPath);
}

// ── Serve uploads (images etc.) — always available ─────────────
app.use('/uploads', express.static(path.join(__serverDir, 'uploads')));
// جذر المشروع/uploads (مرفقات الايتم وغيرها) — على الإنتاج يخدمه Nginx مباشرةً.
app.use('/uploads', express.static(path.join(__serverDir, '..', 'uploads')));

// ── Public download for a shared rep report (no auth — link is the secret) ──────
// Registered before the JWT middleware and the SPA catch-all so the rep can open it
// directly from WhatsApp without logging in.
app.get('/d/:token', (req, res) => {
  const token = String(req.params.token || '');
  if (!/^[A-Za-z0-9_-]+$/.test(token)) return res.status(400).send('رابط غير صالح');
  const filePath = path.join(reportSharesDir, `${token}.xlsx`);
  const metaPath = path.join(reportSharesDir, `${token}.json`);
  if (!fs.existsSync(filePath)) return res.status(404).send('الملف غير موجود أو انتهت صلاحيته');
  let name = 'report.xlsx';
  try {
    const meta = JSON.parse(fs.readFileSync(metaPath, 'utf8'));
    if (meta.exp && Date.now() > meta.exp) {
      try { fs.unlinkSync(filePath); fs.unlinkSync(metaPath); } catch {}
      return res.status(410).send('انتهت صلاحية الرابط');
    }
    if (meta.name) name = meta.name;
  } catch {}
  res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
  res.setHeader('Content-Disposition', `attachment; filename*=UTF-8''${encodeURIComponent(name)}`);
  fs.createReadStream(filePath).pipe(res);
});

// ── Share target (manifest.json) — يلتقطه sw.js عادةً؛ هذا احتياط حين لا يكون
// الـService Worker فعّالاً بعد: نفتح التطبيق بدل 404 (الصور لا تصل في هذه الحالة).
app.post('/share-target', (req, res) => res.redirect(303, '/?share-target=1'));

// ── Health check (PUBLIC — no auth required) ─────────────────
app.get('/api/health', (req, res) => {
  res.json({ status: 'OK', timestamp: new Date().toISOString() });
});

// ── تشخيص فشل تحديد الموقع (سيرفي المندوب على الآيفون) — يُكتب في سجل PM2 فقط ──
// عام بلا توكن عمداً: الفشل قد يقع قبل أي شيء آخر. الحجم مقصوص.
// مطفأ افتراضياً. التشغيل/الإطفاء بلا نشر ولا إعادة تشغيل — وجود الملف = مفعّل:
//   تشغيل:  mkdir -p /var/lib/pharma-sales && touch /var/lib/pharma-sales/geo-diag.on
//   إطفاء:  rm -f /var/lib/pharma-sales/geo-diag.on
const GEO_DIAG_FLAG = process.env.GEO_DIAG_FLAG || '/var/lib/pharma-sales/geo-diag.on';
app.post('/api/diag/geo', (req, res) => {
  if (!fs.existsSync(GEO_DIAG_FLAG)) return res.json({ ok: true, enabled: false });
  try {
    const s = JSON.stringify(req.body || {}).slice(0, 4000);
    console.log(`[geo-diag] ${new Date().toISOString()} ip=${req.headers['x-forwarded-for'] || req.ip} ${s}`);
  } catch { /* تجاهل */ }
  res.json({ ok: true });
});

// ── Auth routes (PUBLIC — no token required) ─────────────────
app.use('/api/auth', authRoutes);
app.use('/api/install-help', installHelpRoutes); // عام: يعمل قبل الدخول
app.use('/api/ai-reports', aiReportRoutes); // بلاغ عن جواب ذكاء: بالتوكن، أو بدونه لمساعد التثبيت وحده
app.use('/api/pharmacy-portal', pharmacyPortalRoutes); // أصحاب الصيدليات: توكن مستقل (/pharmacy)

// ── Super Admin routes (own JWT — no requireAuth middleware) ──
app.use('/api/super-admin',         superAdminRoutes);
app.use('/api/super-admin/surveys', surveyAdminRoutes);
app.use('/api/super-admin/rep-field-survey', repFieldSurveyAdminRoutes);
app.use('/api/sa/offices',        officesRoutes);
app.use('/api/sa/telegram-links', telegramLinksRoutes);
app.use('/api/sa/app-usage',      appUsageSaRoutes);
app.use('/api/sa/pharmacy-accounts', pharmacyAccountsSaRoutes);
app.use('/api/sa/ai-usage',       aiUsageRoutes);
app.use('/api/sa/ai-reports',     aiReportSaRoutes);
app.use('/api/sa/viber-links',    viberLinksRoutes);
app.use('/api/sa/whatsapp-links', whatsappLinksRoutes);
app.use('/api/sa/wa-campaigns',   waCampaignsSaRoutes);
app.use('/api/sa/dofied',         dofiedRoutes);
app.use('/api/sa/warehouse-registry', warehouseRegistrySaRoutes);
app.use('/api/sa/client-registry', clientRegistrySaRoutes);
app.use('/api/sa/rep-external-links', repExternalLinksSaRoutes);
app.use('/api/sa/order-learning', orderLearningSaRoutes);
app.use('/api/sa/wa-groups',      waGroupsSaRoutes);
app.use('/api/sa/companies',      companiesRoutes);
app.use('/api/sa/catalog-import', catalogImportRoutes);
app.use('/api/sa/users',          adminUsersRoutes);

// ── SA reference lookups (items + areas for user assignments) ─
import { requireSuperAdmin } from './middleware/superAdminMiddleware.js';
app.get('/api/sa/items', requireSuperAdmin, async (req, res) => {
  // Items are tenant-scoped (each user owns its own item rows + sales), so the raw
  // list shows the same drug once per user — visually noisy. Collapse the DISPLAY by
  // Arabic-normalised name WITHOUT merging any data: pick one representative per name
  // (prefer the global catalog row userId=null, else the lowest id). Sales are untouched.
  const items = await prisma.item.findMany({ select: { id: true, name: true, userId: true }, orderBy: { id: 'asc' } });
  const byNorm = new Map(); // normalizedName → chosen representative item
  for (const it of items) {
    const key = normalizeArabic(it.name);
    if (!key) continue;
    const cur = byNorm.get(key);
    if (!cur) { byNorm.set(key, it); continue; }
    // Prefer the global (userId=null) row as the canonical display entry
    if (cur.userId !== null && it.userId === null) byNorm.set(key, it);
  }
  const deduped = [...byNorm.values()]
    .map(({ id, name }) => ({ id, name }))
    .sort((a, b) => a.name.localeCompare(b.name, 'ar'));
  res.json({ success: true, data: deduped });
});
// حقول المنطقة التي تحتاجها لوحة السوبر أدمن: المحافظة لتجميع القائمة،
// و provinceConflict لعرض شارة تحذير حين ورد اسم المنطقة بمحافظة مختلفة.
/**
 * عدد أطباء السيرفي المرتبطين بمنطقة. MasterSurveyDoctor يخزّن اسم المنطقة
 * نصاً (areaName) بلا FK، فالمطابقة تتم بالاسم المطبَّع — وهذا أيضاً يلتقط
 * اختلافات التهجئة (الحارثية/الحارثيه) التي كان FK ليفوّتها أصلاً.
 */
async function countSurveyDoctorsByAreaName(areaId) {
  const area = await prisma.area.findUnique({ where: { id: areaId }, select: { name: true } });
  if (!area) return 0;
  const target = normalizeArabic(area.name);
  const rows = await prisma.masterSurveyDoctor.findMany({
    where: { areaName: { not: null }, isActive: true },
    select: { areaName: true },
  });
  return rows.filter(r => normalizeArabic(r.areaName || '') === target).length;
}

// المنطقة كتالوج مشترك الآن (مثل الايتمات/الشركات، بلا userId عادةً) — userId/
// user.username يبقيان في التحديد لعرض أي صف قديم لم يُدمج بعد (من قبل هذا
// التغيير) كصف "خاص" حساب معيّن، راجع lib/mergeAreas.js.
const AREA_SA_SELECT = {
  id: true, name: true, provinceId: true, provinceConflict: true, subProvinceId: true,
  userId: true, user: { select: { username: true } }, needsReview: true, parentId: true, adminLevel: true,
};

// ════════════════════════════════════════════════════════════════════════════
// المحافظات (Provinces) — إدارة السوبر أدمن
// ────────────────────────────────────────────────────────────────────────────
// المحافظة عالمية (بلا userId) بعكس المنطقة: قائمة العراق ثابتة ومشتركة.
// تعيينها لمستخدم يتم من PUT /api/sa/users/:id/provinces، وتوسيعها إلى مناطق
// يحدث وقت الاستعلام في lib/areaScope.js — لا تُسطَّح إلى صفوف مناطق.
// ════════════════════════════════════════════════════════════════════════════

// GET /api/sa/provinces — القائمة + عدد المناطق في كل محافظة
app.get('/api/sa/provinces', requireSuperAdmin, async (req, res) => {
  try {
    const provinces = await prisma.province.findMany({
      orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }],
      select: { id: true, name: true, sortOrder: true, _count: { select: { areas: true } } },
    });
    const unassignedCount = await prisma.area.count({ where: { provinceId: null } });
    res.json({
      success: true,
      data: provinces.map(p => ({
        id: p.id, name: p.name, sortOrder: p.sortOrder, areaCount: p._count.areas,
      })),
      unassignedCount,
    });
  } catch (err) {
    console.error('[provinces-list]', err);
    res.status(500).json({ success: false, error: err.message });
  }
});

// POST /api/sa/provinces — إضافة محافظة { name }
app.post('/api/sa/provinces', requireSuperAdmin, async (req, res) => {
  try {
    const name = String(req.body?.name ?? '').trim();
    if (!name) return res.status(400).json({ success: false, error: 'اسم المحافظة مطلوب' });
    const norm = normalizeArabic(name);
    const existing = await prisma.province.findMany({ select: { id: true, name: true } });
    if (existing.some(p => normalizeArabic(p.name) === norm)) {
      return res.status(409).json({ success: false, error: 'توجد محافظة بنفس الاسم بالفعل' });
    }
    const maxOrder = existing.length;
    await prisma.province.create({ data: { name, aliases: '[]', sortOrder: maxOrder + 1 } });
    res.json({ success: true });
  } catch (err) {
    console.error('[province-create]', err);
    res.status(500).json({ success: false, error: err.message });
  }
});

// PUT /api/sa/provinces/:id — تعديل الاسم { name }
app.put('/api/sa/provinces/:id', requireSuperAdmin, async (req, res) => {
  try {
    const id = Number(req.params.id);
    if (!Number.isInteger(id)) return res.status(400).json({ success: false, error: 'معرّف غير صالح' });
    const name = String(req.body?.name ?? '').trim();
    if (!name) return res.status(400).json({ success: false, error: 'اسم المحافظة مطلوب' });
    const norm = normalizeArabic(name);
    const others = await prisma.province.findMany({ where: { id: { not: id } }, select: { name: true } });
    if (others.some(p => normalizeArabic(p.name) === norm)) {
      return res.status(409).json({ success: false, error: 'توجد محافظة أخرى بنفس الاسم' });
    }
    await prisma.province.update({ where: { id }, data: { name } });
    res.json({ success: true });
  } catch (err) {
    console.error('[province-rename]', err);
    res.status(500).json({ success: false, error: err.message });
  }
});

// DELETE /api/sa/provinces/:id — حذف المحافظة فقط. مناطقها تعود «غير محدد»
// ولا تُحذف أي بيانات مبيعات؛ وتعيينات المستخدمين لها تختفي بـ Cascade.
app.delete('/api/sa/provinces/:id', requireSuperAdmin, async (req, res) => {
  try {
    const id = Number(req.params.id);
    if (!Number.isInteger(id)) return res.status(400).json({ success: false, error: 'معرّف غير صالح' });
    const affected = await prisma.userProvinceAssignment.findMany({
      where: { provinceId: id }, select: { userId: true },
    });
    await prisma.area.updateMany({ where: { provinceId: id }, data: { provinceId: null } });
    await prisma.province.delete({ where: { id } });

    // المستخدمون الذين فقدوا هذه المحافظة تغيّر نطاقهم — أعد بناء لقطاتهم
    for (const uid of [...new Set(affected.map(a => a.userId))]) {
      try { await syncUserAreaDerivedLinks(uid); } catch { /* غير حابس */ }
    }
    res.json({ success: true });
  } catch (err) {
    console.error('[province-delete]', err);
    res.status(500).json({ success: false, error: err.message });
  }
});

// PUT /api/sa/areas/province-bulk — إسناد مناطق لمحافظة دفعة واحدة
// { areaIds: number[], provinceId: number|null }  (null = إرجاعها «غير محدد»)
// يمسح provinceConflict لأن قرار المدير يحسم التعارض.
app.put('/api/sa/areas/province-bulk', requireSuperAdmin, async (req, res) => {
  try {
    const areaIds = (req.body?.areaIds ?? []).map(Number).filter(Number.isInteger);
    const provinceIdRaw = req.body?.provinceId;
    const provinceId = provinceIdRaw == null ? null : Number(provinceIdRaw);
    if (areaIds.length === 0) return res.status(400).json({ success: false, error: 'لم تُحدَّد أي منطقة' });
    if (provinceId != null && !Number.isInteger(provinceId)) {
      return res.status(400).json({ success: false, error: 'معرّف محافظة غير صالح' });
    }
    if (provinceId != null) {
      const p = await prisma.province.findUnique({ where: { id: provinceId }, select: { id: true } });
      if (!p) return res.status(404).json({ success: false, error: 'المحافظة غير موجودة' });
    }

    // الرئيسية تنتقل ومعها فرعياتها؛ والفرعية المنقولة وحدها لمحافظة أخرى تنفصل عنها
    const movedIds = await idsWithChildren(areaIds);
    await prisma.area.updateMany({
      where: { id: { in: movedIds } },
      data:  { provinceId, provinceConflict: null },
    });
    const prov = await prisma.area.findMany({
      where: { id: { in: movedIds }, parentId: { not: null } },
      select: { id: true, parent: { select: { provinceId: true } } },
    });
    const orphaned = prov.filter(a => a.parent.provinceId !== provinceId).map(a => a.id);
    if (orphaned.length) await detachSubAreas(orphaned);

    // نطاق كل مستخدم معيَّن على المحافظة (القديمة أو الجديدة) تغيّر
    if (provinceId != null) {
      for (const uid of await userIdsAssignedToProvinces([provinceId])) {
        try { await syncUserAreaDerivedLinks(uid); } catch { /* غير حابس */ }
      }
    }

    const finalAreas = await prisma.area.findMany({ select: AREA_SA_SELECT, orderBy: { name: 'asc' } });
    res.json({ success: true, data: finalAreas, updated: areaIds.length });
  } catch (err) {
    console.error('[area-province-bulk]', err);
    res.status(500).json({ success: false, error: err.message });
  }
});

// POST /api/sa/provinces/auto-match — إعادة تشغيل المطابقة التلقائية يدوياً.
// { all: true } يعيد مطابقة كل المناطق حتى المُسندة (يتجاوز تعديلات المدير — لا
// يُستعمل إلا عمداً)؛ الافتراضي يقتصر على المناطق بلا محافظة.
app.post('/api/sa/provinces/auto-match', requireSuperAdmin, async (req, res) => {
  try {
    const onlyUnassigned = req.body?.all !== true;
    const stats = await autoMatchProvinces(prisma, { onlyUnassigned });
    const finalAreas = await prisma.area.findMany({ select: AREA_SA_SELECT, orderBy: { name: 'asc' } });
    res.json({ success: true, stats, data: finalAreas });
  } catch (err) {
    console.error('[provinces-auto-match]', err);
    res.status(500).json({ success: false, error: err.message });
  }
});


// ─── الأقسام داخل المحافظة (الكرخ/الرصافة) ──────────────────────────────────

// GET /api/sa/sub-provinces — كل الأقسام + عدد مناطق كل قسم
app.get('/api/sa/sub-provinces', requireSuperAdmin, async (req, res) => {
  try {
    const subs = await prisma.subProvince.findMany({
      orderBy: [{ provinceId: 'asc' }, { sortOrder: 'asc' }, { name: 'asc' }],
      select: {
        id: true, name: true, provinceId: true, sortOrder: true,
        _count: { select: { areas: true } },
      },
    });
    res.json({
      success: true,
      data: subs.map(s => ({
        id: s.id, name: s.name, provinceId: s.provinceId,
        sortOrder: s.sortOrder, areaCount: s._count.areas,
      })),
    });
  } catch (err) {
    console.error('[sub-provinces-list]', err);
    res.status(500).json({ success: false, error: err.message });
  }
});

// POST /api/sa/sub-provinces — { name, provinceId }
app.post('/api/sa/sub-provinces', requireSuperAdmin, async (req, res) => {
  try {
    const name = String(req.body?.name ?? '').trim();
    const provinceId = Number(req.body?.provinceId);
    if (!name) return res.status(400).json({ success: false, error: 'اسم القسم مطلوب' });
    if (!Number.isInteger(provinceId)) return res.status(400).json({ success: false, error: 'المحافظة مطلوبة' });

    const prov = await prisma.province.findUnique({ where: { id: provinceId }, select: { id: true } });
    if (!prov) return res.status(404).json({ success: false, error: 'المحافظة غير موجودة' });

    const norm = normalizeArabic(name);
    const existing = await prisma.subProvince.findMany({ where: { provinceId }, select: { name: true } });
    if (existing.some(s => normalizeArabic(s.name) === norm)) {
      return res.status(409).json({ success: false, error: 'يوجد قسم بنفس الاسم في هذه المحافظة' });
    }
    await prisma.subProvince.create({ data: { name, provinceId, sortOrder: existing.length + 1 } });
    res.json({ success: true });
  } catch (err) {
    console.error('[sub-province-create]', err);
    res.status(500).json({ success: false, error: err.message });
  }
});

// PUT /api/sa/sub-provinces/:id — { name }
app.put('/api/sa/sub-provinces/:id', requireSuperAdmin, async (req, res) => {
  try {
    const id = Number(req.params.id);
    if (!Number.isInteger(id)) return res.status(400).json({ success: false, error: 'معرّف غير صالح' });
    const name = String(req.body?.name ?? '').trim();
    if (!name) return res.status(400).json({ success: false, error: 'اسم القسم مطلوب' });

    const sub = await prisma.subProvince.findUnique({ where: { id }, select: { provinceId: true } });
    if (!sub) return res.status(404).json({ success: false, error: 'القسم غير موجود' });

    const norm = normalizeArabic(name);
    const others = await prisma.subProvince.findMany({
      where: { provinceId: sub.provinceId, id: { not: id } }, select: { name: true },
    });
    if (others.some(s => normalizeArabic(s.name) === norm)) {
      return res.status(409).json({ success: false, error: 'يوجد قسم آخر بنفس الاسم في هذه المحافظة' });
    }
    await prisma.subProvince.update({ where: { id }, data: { name } });
    res.json({ success: true });
  } catch (err) {
    console.error('[sub-province-rename]', err);
    res.status(500).json({ success: false, error: err.message });
  }
});

// DELETE /api/sa/sub-provinces/:id — يحذف القسم فقط. مناطقه تعود لتتبع محافظتها
// مباشرة (subProvinceId = null) ولا تُحذف أي بيانات مبيعات.
app.delete('/api/sa/sub-provinces/:id', requireSuperAdmin, async (req, res) => {
  try {
    const id = Number(req.params.id);
    if (!Number.isInteger(id)) return res.status(400).json({ success: false, error: 'معرّف غير صالح' });
    const affected = await userIdsAssignedToSubProvinces([id]);
    await prisma.area.updateMany({ where: { subProvinceId: id }, data: { subProvinceId: null } });
    await prisma.subProvince.delete({ where: { id } });
    for (const uid of affected) {
      try { await syncUserAreaDerivedLinks(uid); } catch { /* غير حابس */ }
    }
    res.json({ success: true });
  } catch (err) {
    console.error('[sub-province-delete]', err);
    res.status(500).json({ success: false, error: err.message });
  }
});

// PUT /api/sa/areas/level-bulk — { areaIds, level: center|qada|nahiya } — تعريف فقط (lib/areaLevels.js)
app.put('/api/sa/areas/level-bulk', requireSuperAdmin, async (req, res) => {
  try {
    const areaIds = (req.body?.areaIds ?? []).map(Number).filter(Number.isInteger);
    const level = req.body?.level;
    if (areaIds.length === 0) return res.status(400).json({ success: false, error: 'لم تُحدَّد أي منطقة' });
    if (!AREA_LEVELS.includes(level)) return res.status(400).json({ success: false, error: 'تصنيف غير صالح' });
    await prisma.area.updateMany({ where: { id: { in: areaIds } }, data: { adminLevel: level } });
    const data = await prisma.area.findMany({ select: AREA_SA_SELECT, orderBy: { name: 'asc' } });
    res.json({ success: true, data });
  } catch (err) {
    console.error('[area-level-bulk]', err);
    res.status(500).json({ success: false, error: err.message });
  }
});

// PUT /api/sa/areas/sub-province-bulk — { areaIds, subProvinceId|null }
// نقل مناطق بين الكرخ/الرصافة دفعة واحدة. يضبط provinceId تلقائياً ليطابق
// محافظة القسم — منطقة تحت «الكرخ» يجب أن تكون في بغداد بالضرورة.
app.put('/api/sa/areas/sub-province-bulk', requireSuperAdmin, async (req, res) => {
  try {
    const areaIds = (req.body?.areaIds ?? []).map(Number).filter(Number.isInteger);
    const raw = req.body?.subProvinceId;
    const subProvinceId = raw == null ? null : Number(raw);
    if (areaIds.length === 0) return res.status(400).json({ success: false, error: 'لم تُحدَّد أي منطقة' });
    if (subProvinceId != null && !Number.isInteger(subProvinceId)) {
      return res.status(400).json({ success: false, error: 'معرّف قسم غير صالح' });
    }

    let data = { subProvinceId: null };
    if (subProvinceId != null) {
      const sub = await prisma.subProvince.findUnique({
        where: { id: subProvinceId }, select: { id: true, provinceId: true },
      });
      if (!sub) return res.status(404).json({ success: false, error: 'القسم غير موجود' });
      data = { subProvinceId: sub.id, provinceId: sub.provinceId, provinceConflict: null };
    }

    const movedIds = await idsWithChildren(areaIds);
    await prisma.area.updateMany({ where: { id: { in: movedIds } }, data });
    await detachMismatched(movedIds);

    if (subProvinceId != null) {
      for (const uid of await userIdsAssignedToSubProvinces([subProvinceId])) {
        try { await syncUserAreaDerivedLinks(uid); } catch { /* غير حابس */ }
      }
    }

    const finalAreas = await prisma.area.findMany({ select: AREA_SA_SELECT, orderBy: { name: 'asc' } });
    res.json({ success: true, data: finalAreas, updated: areaIds.length });
  } catch (err) {
    console.error('[area-sub-province-bulk]', err);
    res.status(500).json({ success: false, error: err.message });
  }
});

// POST /api/sa/sub-provinces/auto-match — توزيع مناطق بغداد على الكرخ/الرصافة
app.post('/api/sa/sub-provinces/auto-match', requireSuperAdmin, async (req, res) => {
  try {
    const onlyUnassigned = req.body?.all !== true;
    await seedSubProvinces(prisma);
    const stats = await autoMatchSubProvinces(prisma, { onlyUnassigned });
    const finalAreas = await prisma.area.findMany({ select: AREA_SA_SELECT, orderBy: { name: 'asc' } });
    res.json({ success: true, stats, data: finalAreas });
  } catch (err) {
    console.error('[sub-provinces-auto-match]', err);
    res.status(500).json({ success: false, error: err.message });
  }
});

app.get('/api/sa/areas', requireSuperAdmin, async (req, res) => {
  // ?all=true — كل صفوف Area بلا تصفية بالسيرفي. تحتاجها صفحة إدارة المناطق
  // (السوبر أدمن) لأن التصفية أدناه تُخفي مناطق موجودة فقط عبر ملفات مبيعات
  // (لا السيرفي) — بالضبط المناطق المكررة التي يريد المدير رؤيتها ليدمجها.
  if (req.query.all === 'true') {
    const areas = await prisma.area.findMany({ select: AREA_SA_SELECT, orderBy: { name: 'asc' } });
    return res.json({ success: true, data: areas });
  }
  // مناطق كل السيرفيات الفعّالة — لا آخر سيرفي فقط. سيرفي محافظة جديد (مثلاً
  // كربلاء من استيراد الزيارات) كان يصبح «الأحدث» فتختفي كل مناطق السيرفي
  // الرئيسي من صفحة المستخدم، وتظهر تعييناتهم المحفوظة «0 من 1».
  const activeSurveys = await prisma.masterSurvey.findMany({
    where: { isActive: true }, select: { id: true },
  });
  if (activeSurveys.length === 0) {
    const areas = await prisma.area.findMany({ select: AREA_SA_SELECT, orderBy: { name: 'asc' } });
    return res.json({ success: true, data: areas });
  }
  const surveyRows = await prisma.masterSurveyDoctor.findMany({
    where: { surveyId: { in: activeSurveys.map(s => s.id) }, areaName: { not: null } },
    select: { areaName: true },
    distinct: ['areaName'],
  });
  const surveyNames = [...new Set(surveyRows.map(r => r.areaName.trim()).filter(Boolean))].sort();
  // مطابقة فقط (اسم أو اسم مدموج) بلا إنشاء: كان فتح صفحة المستخدمين ينشئ منطقة بلا محافظة
  // لكل نص مجهول في السيرفي، فتعود المناطق التي أزالها السوبر أدمن (قاعدة 2026-12-21).
  const lookup = await buildKnownAreaLookup();
  // Return one canonical area per survey name (deduped by resolved area id).
  const seenIds = new Set();
  const result = [];
  for (const n of surveyNames) {
    const area = lookup(n);
    if (area && !seenIds.has(area.id)) { result.push(area); seenIds.add(area.id); }
  }
  // أي منطقة معيّنة فعلاً لمستخدم تظهر دائماً — وإلا لا يراها السوبر أدمن ولا
  // يستطيع إلغاءها، ويُحسب «المحدد» صفراً رغم وجود التعيين.
  const assigned = result.length === 0 ? [] // السيرفي بلا مناطق → الرجوع لكل الجدول أدناه
    : await prisma.userAreaAssignment.findMany({ select: { areaId: true }, distinct: ['areaId'] });
  for (const { areaId } of assigned) {
    if (!seenIds.has(areaId)) { seenIds.add(areaId); result.push({ id: areaId }); }
  }
  // الرئيسية وفرعياتها تظهر دائماً معاً — فرعية أُنشئت يدوياً لا ترد في السيرفي
  if (result.length > 0) {
    const tree = await prisma.area.findMany({
      where: { OR: [{ parentId: { not: null } }, { children: { some: {} } }] }, select: { id: true },
    });
    for (const { id } of tree) seenIds.add(id);
    // وكل منطقة معتمدة لها محافظة: المضافة حديثاً من صفحة المناطق لا سيرفي لها ولا تعيين بعد
    const approved = await prisma.area.findMany({ where: { needsReview: false, provinceId: { not: null } }, select: { id: true } });
    for (const { id } of approved) seenIds.add(id);
  }
  // If survey has no area data, fall back to all areas in the Area table (deduplicated by name)
  if (result.length === 0) {
    const allAreas = await prisma.area.findMany({ select: AREA_SA_SELECT, orderBy: { id: 'asc' } });
    const seen = new Map();
    for (const a of allAreas) {
      const key = normalizeArabic(a.name);
      if (!seen.has(key)) seen.set(key, a);
    }
    const deduped = [...seen.values()].sort((a, b) => a.name.localeCompare(b.name, 'ar'));
    return res.json({ success: true, data: deduped });
  }
  // lookup يحمل حقول المطابقة فقط (بلا subProvinceId) — والواجهة تجمّع بالقسم، فنعيد
  // قراءة الصفوف بكامل حقولها وإلا تقع كل مناطق الكرخ/الرصافة في «بلا قسم».
  const rows = await prisma.area.findMany({ where: { id: { in: [...seenIds] } }, select: AREA_SA_SELECT });
  rows.sort((a, b) => a.name.localeCompare(b.name, 'ar'));
  res.json({ success: true, data: rows });
});

// POST /api/sa/areas/reset-from-survey — clear all areas and reload from master survey
app.post('/api/sa/areas/reset-from-survey', requireSuperAdmin, async (req, res) => {
  try {
    // 1. Get distinct area names from master survey
    const surveyRows = await prisma.masterSurveyDoctor.findMany({
      where: { areaName: { not: null } },
      select: { areaName: true },
      distinct: ['areaName'],
    });
    const surveyNames = [...new Set(surveyRows.map(r => r.areaName.trim()).filter(Boolean))];

    // 2. Merge duplicates by Arabic-normalised name (ة↔ه, أإآ↔ا, diacritics).
    // Reroutes every FK to the lowest-id canonical, then deletes the dupes.
    await mergeDuplicateAreasByName(prisma, normalizeArabic);

    // 4. Add survey names not yet in Area table — المقارنة بالاسم المطبَّع لا
    // بالنص الخام: المقارنة الخام كانت تعيد إنشاء «الدورة - الطعمة» رغم وجود
    // «الدورة الطعمة» (وهما اسم واحد بعد التطبيع)، فتُبطل الدمج الذي جرى للتو
    // في الخطوة السابقة. ونطبّع أسماء السيرفي بينها أيضاً كي لا تُنشأ تهجئتان
    // منها في الدفعة نفسها.
    // + ذاكرة AreaAlias: اسم دُمج سابقاً لا يُعاد إنشاؤه.
    const knownArea = await buildKnownAreaLookup();
    // وما أزاله السوبر أدمن من «فحص المناطق» لا يعود
    const { areaDecisions } = await import('./lib/areaActions.js');
    const existingNorms = (await areaDecisions()).removedNames;
    const toCreate = [];
    for (const n of surveyNames) {
      const key = normalizeAreaName(n);
      if (knownArea(n) || existingNorms.has(key)) continue;
      existingNorms.add(key);
      toCreate.push(n);
    }
    if (toCreate.length > 0) {
      await prisma.area.createMany({
        data: toCreate.map(name => ({ name })),
        skipDuplicates: true,
      });
    }

    // 5. Delete areas NOT in survey AND having no sales/plan_areas (orphans)
    const surveySet = new Set(surveyNames);
    const allFinal = await prisma.area.findMany({ select: { ...AREA_SA_SELECT, addedManually: true } });
    // الرئيسية والفرعية والمضافة يدوياً تأسيس يدوي — لا تُحذف لمجرد غيابها عن السيرفي
    const parentIds = new Set(allFinal.map(a => a.parentId).filter(Boolean));
    const areasNotInSurvey = allFinal.filter(a => !a.addedManually && !surveySet.has(a.name.trim()) && !a.parentId && !parentIds.has(a.id));
    for (const area of areasNotInSurvey) {
      const [saleCount, planCount] = await Promise.all([
        prisma.sale.count({ where: { areaId: area.id } }),
        prisma.planArea.count({ where: { areaId: area.id } }),
      ]);
      if (saleCount === 0 && planCount === 0) {
        // Null out optional FK refs
        await prisma.doctor.updateMany({ where: { areaId: area.id }, data: { areaId: null } });
        await prisma.pharmacyVisit.updateMany({ where: { areaId: area.id }, data: { areaId: null } });
        await prisma.pharmacy.updateMany({ where: { areaId: area.id }, data: { areaId: null } });
        await prisma.scientificRepArea.deleteMany({ where: { areaId: area.id } });
        await prisma.representativeArea.deleteMany({ where: { areaId: area.id } });
        await prisma.userAreaAssignment.deleteMany({ where: { areaId: area.id } });
        await prisma.area.delete({ where: { id: area.id } });
      }
    }

    // المناطق التي أُنشئت للتو من السيرفي بلا محافظة — أسندها تلقائياً
    let provinceStats = null;
    try { provinceStats = await autoMatchProvinces(prisma); }
    catch (e) { console.warn('[reset-areas] autoMatchProvinces failed (non-fatal):', e.message); }

    const finalAreas = await prisma.area.findMany({ select: AREA_SA_SELECT, orderBy: { name: 'asc' } });
    res.json({ success: true, data: finalAreas, count: finalAreas.length, provinceStats });
  } catch (err) {
    console.error('[reset-areas]', err);
    res.status(500).json({ success: false, error: err.message });
  }
});

// POST /api/sa/areas/merge-duplicates — deterministic, non-destructive merge.
// Merges only areas that are IDENTICAL after Arabic normalisation (ة↔ه, أإآ↔ا,
// alef-maqsura, tatweel, diacritics). Reroutes all sales/visits/assignments to the
// canonical row; deletes nothing but the redundant duplicate Area rows. Unlike
// reset-from-survey it does NOT touch the survey or delete non-survey areas.
app.post('/api/sa/areas/merge-duplicates', requireSuperAdmin, async (req, res) => {
  try {
    const { mergedCount, groups } = await mergeDuplicateAreasByName(prisma, normalizeArabic);
    const finalAreas = await prisma.area.findMany({ select: AREA_SA_SELECT, orderBy: { name: 'asc' } });
    res.json({ success: true, data: finalAreas, mergedCount, groups, count: finalAreas.length });
  } catch (err) {
    console.error('[merge-duplicate-areas]', err);
    res.status(500).json({ success: false, error: err.message });
  }
});

// GET /api/sa/areas/merge-suggestions — fuzzy near-duplicate pairs for MANUAL review.
// Returns pairs that are similar but NOT identical after normalisation (those are
// already auto-merged), so the master admin can confirm/dismiss each one.
app.get('/api/sa/areas/merge-suggestions', requireSuperAdmin, async (req, res) => {
  try {
    const areas = await prisma.area.findMany({ select: AREA_SA_SELECT, orderBy: { id: 'asc' } });
    // Attach sale counts so the admin can pick the more-populated row as canonical.
    const counts = await prisma.sale.groupBy({ by: ['areaId'], _count: { _all: true } });
    const countByArea = new Map(counts.map(c => [c.areaId, c._count._all]));

    const suggestions = [];
    for (let i = 0; i < areas.length; i++) {
      for (let j = i + 1; j < areas.length; j++) {
        const a = areas[i], b = areas[j];
        // Skip identical-after-normalisation (handled by deterministic merge).
        if (normalizeArabic(a.name) === normalizeArabic(b.name)) continue;
        if (a.parentId === b.id || b.parentId === a.id) continue; // رئيسية وفرعيتها ليستا تكراراً
        if (areSimilar(a.name, b.name)) {
          suggestions.push({
            a: { id: a.id, name: a.name, sales: countByArea.get(a.id) || 0 },
            b: { id: b.id, name: b.name, sales: countByArea.get(b.id) || 0 },
          });
        }
      }
    }
    res.json({ success: true, data: suggestions });
  } catch (err) {
    console.error('[area-merge-suggestions]', err);
    res.status(500).json({ success: false, error: err.message });
  }
});

// ── المناطق الرئيسية والفرعية (lib/areaHierarchy.js) ─────────────────────────
// GET  /api/sa/areas/hierarchy-suggestions — اقتراحات للمراجعة، لا تُطبَّق وحدها
app.get('/api/sa/areas/hierarchy-suggestions', requireSuperAdmin, async (req, res) => {
  try {
    res.json({ success: true, data: await loadHierarchySuggestions() });
  } catch (err) {
    console.error('[area-hierarchy-suggestions]', err);
    res.status(500).json({ success: false, error: err.message });
  }
});

// POST /api/sa/areas/hierarchy { parentId, childIds?, names? } — parentId=null يفكّ childIds
app.post('/api/sa/areas/hierarchy', requireSuperAdmin, async (req, res) => {
  try {
    const childIds = (req.body?.childIds ?? []).map(Number).filter(Number.isInteger);
    const names = (Array.isArray(req.body?.names) ? req.body.names : []).map(n => String(n ?? '').trim()).filter(Boolean);
    const parentId = req.body?.parentId == null ? null : Number(req.body.parentId);
    if (!childIds.length && !names.length) return res.status(400).json({ success: false, error: 'لم تُحدَّد أي منطقة' });
    if (parentId != null && !Number.isInteger(parentId)) return res.status(400).json({ success: false, error: 'معرّف غير صالح' });
    const stats = parentId == null ? { detached: await detachSubAreas(childIds) } : await addSubAreas({ parentId, childIds, names });
    const data = await prisma.area.findMany({ select: AREA_SA_SELECT, orderBy: { name: 'asc' } });
    res.json({ success: true, data, stats });
  } catch (err) {
    if (!err.status) console.error('[area-hierarchy]', err);
    res.status(err.status || 500).json({ success: false, error: err.message });
  }
});

// GET /api/sa/areas/cleanup-scan — «فحص المناطق»: قرار مقترح لكل منطقة، بلا أي كتابة
app.get('/api/sa/areas/cleanup-scan', requireSuperAdmin, async (req, res) => {
  try {
    const { scanAreas } = await import('./lib/areaCleanup.js');
    res.json({ success: true, ...await scanAreas() });
  } catch (err) {
    console.error('[area-cleanup-scan]', err);
    res.status(500).json({ success: false, error: err.message });
  }
});

// POST /api/sa/areas/cleanup-action { action, id, targetId?, provinceId?, carryBlocks? } — areaActions.js
app.post('/api/sa/areas/cleanup-action', requireSuperAdmin, async (req, res) => {
  try {
    const { applyAreaAction } = await import('./lib/areaActions.js');
    const b = req.body ?? {};
    const id = Number(b.id);
    if (!Number.isInteger(id)) return res.status(400).json({ success: false, error: 'معرّف غير صالح' });
    res.json({ success: true, ...await applyAreaAction({
      action: String(b.action ?? ''), id, targetId: Number(b.targetId) || null, provinceId: Number(b.provinceId) || null, carryBlocks: b.carryBlocks === true,
    }, req.superAdmin?.username ?? null) });
  } catch (err) {
    if (!err.status) console.error('[area-action]', err);
    res.status(err.status || 500).json({ success: false, error: err.message, blocked: err.blocked });
  }
});

// GET /api/sa/areas/sales-counts — عدد أسطر المبيعات لكل منطقة { areaId: n } (نفس عدّ «فحص المناطق»)
app.get('/api/sa/areas/sales-counts', requireSuperAdmin, async (req, res) => {
  try {
    const rows = await prisma.sale.groupBy({ by: ['areaId'], _count: { _all: true } });
    res.json({ success: true, data: Object.fromEntries(rows.map(r => [r.areaId, r._count._all])) });
  } catch (err) {
    console.error('[area-sales-counts]', err);
    res.status(500).json({ success: false, error: err.message });
  }
});

// GET /api/sa/areas/merges — سجل الدمج والإجراءات · POST /api/sa/areas/merges/:id/undo — التراجع عنه
app.get('/api/sa/areas/merges', requireSuperAdmin, async (req, res) => {
  try {
    res.json({ success: true, data: await listAreaMerges(prisma) });
  } catch (err) {
    console.error('[area-merges]', err);
    res.status(500).json({ success: false, error: err.message });
  }
});
app.post('/api/sa/areas/merges/:id/undo', requireSuperAdmin, async (req, res) => {
  try {
    const { undoAreaAction } = await import('./lib/areaActions.js');
    const undone = await undoAreaAction(Number(req.params.id));
    const data = await prisma.area.findMany({ select: AREA_SA_SELECT, orderBy: { name: 'asc' } });
    res.json({ success: true, data, undone });
  } catch (err) {
    if (!err.status) console.error('[area-merge-undo]', err);
    res.status(err.status || 500).json({ success: false, error: err.message });
  }
});

// POST /api/sa/areas/merge — merge one confirmed pair { fromId, toId }.
// fromId is absorbed into toId (toId survives). Used to action a fuzzy suggestion.
app.post('/api/sa/areas/merge', requireSuperAdmin, async (req, res) => {
  try {
    const fromId = Number(req.body?.fromId);
    const toId   = Number(req.body?.toId);
    if (!Number.isInteger(fromId) || !Number.isInteger(toId) || fromId === toId) {
      return res.status(400).json({ success: false, error: 'fromId/toId غير صالحين' });
    }
    const [from, to] = await Promise.all([
      prisma.area.findUnique({ where: { id: fromId }, select: { id: true } }),
      prisma.area.findUnique({ where: { id: toId },   select: { id: true } }),
    ]);
    if (!from || !to) return res.status(404).json({ success: false, error: 'منطقة غير موجودة' });

    await mergeAreaInto(prisma, fromId, toId, { actor: req.superAdmin?.username ?? null, onBlock: req.body?.carryBlocks === true ? 'carry' : 'stop' });
    const finalAreas = await prisma.area.findMany({ select: AREA_SA_SELECT, orderBy: { name: 'asc' } });
    res.json({ success: true, data: finalAreas, count: finalAreas.length });
  } catch (err) {
    if (!err.status) console.error('[area-merge-pair]', err);
    res.status(err.status || 500).json({ success: false, error: err.message, blocked: err.blocked });
  }
});

// POST /api/sa/areas/:id/split-conflict — عكس الدمج: منطقة عليها بشارة
// provinceConflict تعني أن اسماً وارداً من ملف رُبط (تطابقاً تاماً أو ضبابياً)
// بهذا الصف رغم كونه مكاناً مختلفاً فعلاً بمحافظة أخرى (مثال حقيقي: "العامرية"
// في بغداد/الكرخ ابتلعت مبيعات "عامرية الفلوجة" في الأنبار). لا نخمّن أي صفوف
// تعود للمكان الآخر — نتحقق من عمود المحافظة الخام المحفوظ في Sale.rawData
// لكل صف (نفس أسلوب autoMatchProvinces)، وننقل فقط الصفوف التي تُثبت انتماءها
// فعلاً للمحافظة الجديدة إلى منطقة جديدة منفصلة. { newName, newProvinceId }
app.post('/api/sa/areas/:id/split-conflict', requireSuperAdmin, async (req, res) => {
  try {
    const id = Number(req.params.id);
    const newName = String(req.body?.newName ?? '').trim();
    const newProvinceId = Number(req.body?.newProvinceId);
    if (!Number.isInteger(id)) return res.status(400).json({ success: false, error: 'معرّف غير صالح' });
    if (!newName) return res.status(400).json({ success: false, error: 'اسم المنطقة الجديدة مطلوب' });
    if (!Number.isInteger(newProvinceId)) return res.status(400).json({ success: false, error: 'يجب اختيار محافظة' });

    const area = await prisma.area.findUnique({
      where: { id }, select: { id: true, name: true, provinceConflict: true },
    });
    if (!area) return res.status(404).json({ success: false, error: 'منطقة غير موجودة' });
    if (!area.provinceConflict) return res.status(400).json({ success: false, error: 'لا يوجد تعارض محافظة على هذه المنطقة لفصله' });

    const newProvince = await prisma.province.findUnique({ where: { id: newProvinceId }, select: { id: true } });
    if (!newProvince) return res.status(404).json({ success: false, error: 'المحافظة غير موجودة' });

    if (normalizeArabic(newName) === normalizeArabic(area.name)) {
      return res.status(400).json({ success: false, error: 'اسم المنطقة الجديدة يجب أن يختلف عن الاسم الحالي حتى لا تتكرر نفس المشكلة' });
    }

    // 1) حدّد صفوف المبيعات التي تُثبت — من عمود المحافظة الخام في صفّها نفسه
    //    — انتماءها فعلاً للمحافظة الجديدة، لا لمحافظة المنطقة الحالية.
    const provinces = await prisma.province.findMany();
    const provinceLookup = buildProvinceLookup(provinces);
    const sales = await prisma.sale.findMany({
      where: { areaId: id, rawData: { not: null } },
      select: { id: true, rawData: true },
    });

    const movingIds = [];
    for (const s of sales) {
      let raw;
      try { raw = JSON.parse(s.rawData); } catch { continue; }
      if (!raw || typeof raw !== 'object') continue;
      const provinceRaw = extractRawColumnValue(raw, PROVINCE_COLUMN_ALIASES);
      if (!provinceRaw) continue;
      const matched = matchProvinceName(provinceRaw, provinceLookup);
      if (matched && matched.id === newProvinceId) movingIds.push(s.id);
    }

    if (movingIds.length === 0) {
      return res.status(400).json({
        success: false,
        error: 'لم يُعثر على أي صفوف مبيعات ضمن هذه المنطقة تُثبت انتماءها لهذه المحافظة — تحقق من المحافظة المختارة',
      });
    }

    // 2) أنشئ المنطقة الجديدة المنفصلة وانقل إليها الصفوف المرشَّحة فقط
    const newArea = await prisma.area.create({
      data: { name: newName, provinceId: newProvinceId, userId: null, needsReview: false },
    });
    await prisma.sale.updateMany({ where: { id: { in: movingIds } }, data: { areaId: newArea.id } });

    // 3) إن كان alias ضبابي يربط هذا الاسم تحديداً بالمنطقة القديمة (سبب
    //    الدمج الخاطئ أصلاً) وجّهه للمنطقة الجديدة، وإلا سيُعيد أي ملف قادم
    //    بنفس الاسم نفس الخطأ فوراً رغم إصلاح areaResolver.js نفسه.
    await prisma.areaAlias.updateMany({
      where: { areaId: id, fromKey: normalizeAreaName(newName) },
      data:  { areaId: newArea.id },
    });

    // 4) التعارض انحسم لهذه المنطقة
    await prisma.area.update({ where: { id }, data: { provinceConflict: null } });
    invalidateAreaSnapshot();

    const finalAreas = await prisma.area.findMany({ select: AREA_SA_SELECT, orderBy: { name: 'asc' } });
    res.json({ success: true, data: finalAreas, movedSales: movingIds.length, newAreaId: newArea.id });
  } catch (err) {
    console.error('[area-split-conflict]', err);
    res.status(500).json({ success: false, error: err.message });
  }
});

// POST /api/sa/areas/:id/split-by-province — اسم واحد يقع فعلاً بمحافظتين
// (الدجيل: بغداد وصلاح الدين، هيت: صلاح الدين والأنبار). بدل منطقة واحدة عليها
// شارة تعارض دائمة: الصف الحالي يُعاد تسميته «الاسم + محافظته» ويحتفظ بكل
// بياناته، وتُنشأ «الاسم + محافظة التعارض» بتلك المحافظة وتأخذ صفوف المبيعات
// التي يُثبت عمود المحافظة الخام انتماءها إليها (صفر مقبول هنا). بعدها يختار
// المدير أيهما يعيّن للمندوب، والملفات القادمة تذهب حسب محافظتها
// (resolveAreaByName ← خطوة «الاسم + المحافظة»).
app.post('/api/sa/areas/:id/split-by-province', requireSuperAdmin, async (req, res) => {
  try {
    const id = Number(req.params.id);
    if (!Number.isInteger(id)) return res.status(400).json({ success: false, error: 'معرّف غير صالح' });
    const area = await prisma.area.findUnique({
      where: { id }, select: { id: true, name: true, provinceId: true, provinceConflict: true },
    });
    if (!area) return res.status(404).json({ success: false, error: 'منطقة غير موجودة' });
    if (!area.provinceConflict || area.provinceId == null) {
      return res.status(400).json({ success: false, error: 'المنطقة ليس عليها تعارض محافظة' });
    }
    const provinces = await prisma.province.findMany();
    const curProv = provinces.find(p => p.id === area.provinceId);
    const otherProv = provinces.find(p => p.name === area.provinceConflict);
    if (!curProv || !otherProv) return res.status(404).json({ success: false, error: 'تعذّر تحديد المحافظتين' });

    const baseName = area.name.trim();
    const nameCur = `${baseName} ${curProv.name}`;
    const nameOther = `${baseName} ${otherProv.name}`;
    const all = await prisma.area.findMany({ where: { id: { not: id } }, select: { id: true, name: true } });
    for (const n of [nameCur, nameOther]) {
      if (all.some(a => normalizeArabic(a.name) === normalizeArabic(n))) {
        return res.status(409).json({ success: false, error: `توجد منطقة باسم «${n}» مسبقاً — ادمجها أو غيّر اسمها أولاً` });
      }
    }

    const provinceLookup = buildProvinceLookup(provinces);
    const sales = await prisma.sale.findMany({
      where: { areaId: id, rawData: { not: null } }, select: { id: true, rawData: true },
    });
    const movingIds = [];
    for (const s of sales) {
      let raw;
      try { raw = JSON.parse(s.rawData); } catch { continue; }
      if (!raw || typeof raw !== 'object') continue;
      const provinceRaw = extractRawColumnValue(raw, PROVINCE_COLUMN_ALIASES);
      if (!provinceRaw) continue;
      const matched = matchProvinceName(provinceRaw, provinceLookup);
      if (matched && matched.id === otherProv.id) movingIds.push(s.id);
    }

    const newArea = await prisma.$transaction(async tx => {
      await tx.area.update({ where: { id }, data: { name: nameCur, provinceConflict: null } });
      const created = await tx.area.create({
        data: { name: nameOther, provinceId: otherProv.id, userId: null, needsReview: false },
      });
      if (movingIds.length) {
        await tx.sale.updateMany({ where: { id: { in: movingIds } }, data: { areaId: created.id } });
      }
      // الاسم المجرد بلا محافظة (سيرفي/ملف بلا عمود محافظة) يبقى على الصف الأصلي
      // الذي يحمل التاريخ كله؛ وجود محافظة في الملف يُحسم قبل الـalias في المحلِّل.
      const key = normalizeAreaName(baseName);
      await tx.areaAlias.upsert({
        where:  { fromKey: key },
        update: { fromName: baseName, areaId: id, confidence: 'confirmed' },
        create: { fromKey: key, fromName: baseName, areaId: id, confidence: 'confirmed' },
      });
      return created;
    });
    invalidateAreaSnapshot();

    const finalAreas = await prisma.area.findMany({ select: AREA_SA_SELECT, orderBy: { name: 'asc' } });
    res.json({ success: true, data: finalAreas, movedSales: movingIds.length, newAreaId: newArea.id, names: [nameCur, nameOther] });
  } catch (err) {
    console.error('[area-split-by-province]', err);
    res.status(500).json({ success: false, error: err.message });
  }
});

// GET /api/sa/areas/review-queue — مناطق أُنشئت تلقائياً (سيرفي/ملفات مرفوعة)
// بلا تطابق تام أو ثقة عالية كافية للربط الصامت (راجع areaResolver.js). لكل
// منطقة اقتراحات مرشّحين (بعتبات fuzzyMatch الافتراضية الأخف — إنسان سيقرر)
// مقابل المناطق المؤكَّدة فقط، ليقرر السوبر أدمن: دمج بموجودة / تأكيد كجديدة.
app.get('/api/sa/areas/review-queue', requireSuperAdmin, async (req, res) => {
  try {
    const pending   = await prisma.area.findMany({ where: { needsReview: true }, select: AREA_SA_SELECT, orderBy: { id: 'desc' } });
    const confirmed = await prisma.area.findMany({ where: { needsReview: false }, select: { id: true, name: true } });
    const data = pending.map(area => {
      const suggestions = confirmed
        .filter(c => areSimilar(area.name, c.name))
        .map(c => ({ id: c.id, name: c.name, score: similarity(normalizeStr(area.name), normalizeStr(c.name)) }))
        .sort((a, b) => b.score - a.score)
        .slice(0, 5);
      return { ...area, suggestions };
    });
    res.json({ success: true, data });
  } catch (err) {
    console.error('[area-review-queue]', err);
    res.status(500).json({ success: false, error: err.message });
  }
});

// POST /api/sa/areas/review-queue/confirm-bulk { ids } — تأكيد دفعة واحدة، تستعمله
// واجهة المراجعة للمناطق التي لا يشبهها أي اسم (لا قرار فعلياً فيها غير التأكيد).
app.post('/api/sa/areas/review-queue/confirm-bulk', requireSuperAdmin, async (req, res) => {
  try {
    const ids = (req.body?.ids ?? []).map(Number).filter(Number.isInteger);
    if (ids.length === 0) return res.status(400).json({ success: false, error: 'لم تُحدَّد أي منطقة' });
    const { count } = await prisma.area.updateMany({ where: { id: { in: ids }, needsReview: true }, data: { needsReview: false } });
    const finalAreas = await prisma.area.findMany({ select: AREA_SA_SELECT, orderBy: { name: 'asc' } });
    res.json({ success: true, data: finalAreas, updated: count });
  } catch (err) {
    console.error('[area-review-queue-confirm-bulk]', err);
    res.status(500).json({ success: false, error: err.message });
  }
});

// POST /api/sa/areas/review-queue/:id/confirm — تأكيد أن المنطقة جديدة فعلاً
// (لا تشبه أي منطقة موجودة) — تُزال من الطابور فقط، بلا دمج.
app.post('/api/sa/areas/review-queue/:id/confirm', requireSuperAdmin, async (req, res) => {
  try {
    const id = Number(req.params.id);
    if (!Number.isInteger(id)) return res.status(400).json({ success: false, error: 'معرّف غير صالح' });
    await prisma.area.update({ where: { id }, data: { needsReview: false } });
    const finalAreas = await prisma.area.findMany({ select: AREA_SA_SELECT, orderBy: { name: 'asc' } });
    res.json({ success: true, data: finalAreas });
  } catch (err) {
    console.error('[area-review-queue-confirm]', err);
    res.status(500).json({ success: false, error: err.message });
  }
});

// POST /api/sa/areas/review-queue/:id/link { targetAreaId } — دمج منطقة من
// الطابور داخل منطقة مختارة (mergeAreaInto نفسها المستخدمة في «دمج» اليدوي)،
// فيُسجَّل اسمها تلقائياً في AreaAlias ولا يعود يتكرر مستقبلاً.
app.post('/api/sa/areas/review-queue/:id/link', requireSuperAdmin, async (req, res) => {
  try {
    const id = Number(req.params.id);
    const targetAreaId = Number(req.body?.targetAreaId);
    if (!Number.isInteger(id) || !Number.isInteger(targetAreaId) || id === targetAreaId) {
      return res.status(400).json({ success: false, error: 'معرّفات غير صالحة' });
    }
    const target = await prisma.area.findUnique({ where: { id: targetAreaId }, select: { id: true } });
    if (!target) return res.status(404).json({ success: false, error: 'منطقة الوجهة غير موجودة' });

    await mergeAreaInto(prisma, id, targetAreaId, { actor: req.superAdmin?.username ?? null, onBlock: req.body?.carryBlocks === true ? 'carry' : 'stop' });
    const finalAreas = await prisma.area.findMany({ select: AREA_SA_SELECT, orderBy: { name: 'asc' } });
    res.json({ success: true, data: finalAreas });
  } catch (err) {
    if (!err.status) console.error('[area-review-queue-link]', err);
    res.status(err.status || 500).json({ success: false, error: err.message, blocked: err.blocked });
  }
});

// ─── «المناطق العامة» — أسماء مناطق زيارات لم تطابق منطقة موجودة (server/lib/generalAreas.js) ──
app.get('/api/sa/general-areas', requireSuperAdmin, async (req, res) => {
  try {
    const { listGeneralAreas, settleKnownGeneralAreas } = await import('./lib/generalAreas.js');
    await settleKnownGeneralAreas();
    res.json({ success: true, data: await listGeneralAreas() });
  } catch (e) { console.error('[general-areas]', e); res.status(500).json({ success: false, error: e.message }); }
});
app.post('/api/sa/general-areas/assign', requireSuperAdmin, async (req, res) => {
  try {
    const { assignGeneralArea } = await import('./lib/generalAreas.js');
    res.json({ success: true, data: await assignGeneralArea(req.body || {}, `SA ${req.superAdmin?.username ?? req.user?.username ?? ''}`.trim()) });
  } catch (e) { res.status(e.status || 500).json({ success: false, error: e.message }); }
});
// أسماء مناطق ملفات المبيعات التي تنتظر الربط، من كل الحسابات (server/lib/saleAreaLink.js)
app.get('/api/sa/pending-sale-areas', requireSuperAdmin, async (_req, res) => {
  try {
    const { listPendingAreas } = await import('./lib/saleAreaLink.js');
    res.json({ success: true, data: await listPendingAreas(null) });
  } catch (e) { console.error('[pending-sale-areas]', e); res.status(500).json({ success: false, error: e.message }); }
});
app.post('/api/sa/pending-sale-areas/:id/link', requireSuperAdmin, async (req, res) => {
  try {
    const { linkPendingArea } = await import('./lib/saleAreaLink.js');
    const username = req.superAdmin?.username ?? req.user?.username ?? 'SA';
    res.json({ success: true, data: await linkPendingArea({ id: Number(req.params.id) || 0, areaId: Number(req.body?.areaId) || 0, user: { username }, asAdmin: true }) });
  } catch (e) {
    if (!e.status) console.error('[pending-sale-areas link]', e);
    res.status(e.status || 500).json({ success: false, error: e.message });
  }
});
app.post('/api/sa/general-areas/delete', requireSuperAdmin, async (req, res) => {
  try {
    const { deleteGeneralArea } = await import('./lib/generalAreas.js');
    res.json({ success: true, data: await deleteGeneralArea(req.body || {}, req.superAdmin?.username ?? req.user?.username ?? null) });
  } catch (e) {
    if (!e.status) console.error('[general-areas delete]', e);
    res.status(e.status || 500).json({ success: false, error: e.message });
  }
});
app.post('/api/sa/general-areas/junk', requireSuperAdmin, async (req, res) => {
  try {
    const { moveJunkAreasToGeneral } = await import('./lib/generalAreas.js');
    res.json({ success: true, data: await moveJunkAreasToGeneral({ dryRun: req.body?.apply !== true, ids: Array.isArray(req.body?.ids) ? req.body.ids : null }) });
  } catch (e) { console.error('[general-areas junk]', e); res.status(500).json({ success: false, error: e.message }); }
});

// GET /api/sa/areas/:id/usage — count every record that references this area so the
// admin can be warned BEFORE deleting. `blocking` = refs that cannot be nulled out
// (sales have a required areaId) → such areas must be TRANSFERRED, not zeroed.
app.get('/api/sa/areas/:id/usage', requireSuperAdmin, async (req, res) => {
  try {
    const id = Number(req.params.id);
    if (!Number.isInteger(id)) return res.status(400).json({ success: false, error: 'معرّف غير صالح' });
    const area = await prisma.area.findUnique({ where: { id }, select: { id: true, name: true } });
    if (!area) return res.status(404).json({ success: false, error: 'منطقة غير موجودة' });

    const [sales, plans, doctors, pharmacies, pharmacyVisits, sciReps, reps, assignments, surveyDoctors, fieldSurvey] = await Promise.all([
      prisma.sale.count({ where: { areaId: id } }),
      prisma.planArea.count({ where: { areaId: id } }),
      prisma.doctor.count({ where: { areaId: id } }),
      prisma.pharmacy.count({ where: { areaId: id } }),
      prisma.pharmacyVisit.count({ where: { areaId: id, isActive: true } }),
      prisma.scientificRepArea.count({ where: { areaId: id } }),
      prisma.representativeArea.count({ where: { areaId: id } }),
      prisma.userAreaAssignment.count({ where: { areaId: id } }),
      // MasterSurveyDoctor يخزّن اسم المنطقة نصاً (areaName) ولا يملك areaId —
      // الاستعلام بـ areaId كان يرمي Unknown arg ويكسر هذه النقطة بالكامل.
      countSurveyDoctorsByAreaName(id),
      surveyNamesOf(id).then(names => (names.length ? prisma.repFieldSurveyEntry.count({ where: { areaName: { in: names } } }) : 0)),
    ]);
    const usage = { sales, plans, doctors, pharmacies, pharmacyVisits, sciReps, reps, assignments, surveyDoctors, fieldSurvey };
    const total = Object.values(usage).reduce((a, b) => a + b, 0);
    // sales (required FK) cannot be nulled → only a transfer can free the area.
    const blocking = sales > 0;

    // تفاصيل زيارات الصيدليات (مندوب + صيدلية) — ليعرف المدير قبل الحذف من زار
    // ماذا بالضبط، بدل رقم مجرّد. لا يوجد طبيب على PharmacyVisit أصلاً (فقط اسم
    // الصيدلية)، فلا داعي لجلب أي شيء متعلق بالأطباء هنا.
    let pharmacyVisitDetails = [];
    if (pharmacyVisits > 0) {
      const visits = await prisma.pharmacyVisit.findMany({
        where: { areaId: id, isActive: true },
        select: { pharmacyName: true, visitDate: true, scientificRep: { select: { name: true } } },
        orderBy: { visitDate: 'desc' },
        take: 50,
      });
      pharmacyVisitDetails = visits.map(v => ({
        repName: v.scientificRep?.name ?? null,
        pharmacyName: v.pharmacyName,
        visitDate: v.visitDate,
      }));
    }

    res.json({ success: true, area, usage, total, blocking, pharmacyVisitDetails });
  } catch (err) {
    console.error('[area-usage]', err);
    res.status(500).json({ success: false, error: err.message });
  }
});

// GET /api/sa/areas/origins — مصدر كل منطقة «جديدة» (بانتظار المراجعة، أو بلا
// محافظة، أو أُنشئت خلال آخر 60 يوماً): ميركاتو/مكتب/ارجاع/دوفايد/زيارة…،
// والمندوب والصيدلية أو الطبيب. لا تشمل كل الجدول: المناطق القديمة الكبيرة
// تحمل مئات آلاف صفوف المبيعات، وتفاصيلها تُطلب منفردة عند فتح اللوحة الجانبية.
let areaOriginsCache = null; // { at, data }
app.get('/api/sa/areas/origins', requireSuperAdmin, async (req, res) => {
  try {
    if (req.query.fresh !== '1' && areaOriginsCache && Date.now() - areaOriginsCache.at < 3 * 60 * 1000) {
      return res.json({ success: true, data: areaOriginsCache.data, cached: true });
    }
    const since = new Date(Date.now() - 60 * 24 * 3600 * 1000);
    const rows = await prisma.area.findMany({
      where: { OR: [{ needsReview: true }, { provinceId: null }, { createdAt: { gte: since } }] },
      select: { id: true }, orderBy: { id: 'desc' }, take: 600,
    });
    const origins = await getAreaOrigins(rows.map(r => r.id));
    const data = {};
    for (const { id } of rows) data[id] = summarizeOrigins(origins.get(id));
    areaOriginsCache = { at: Date.now(), data };
    res.json({ success: true, data });
  } catch (err) {
    console.error('[area-origins]', err);
    res.status(500).json({ success: false, error: err.message });
  }
});

// GET /api/sa/areas/:id/origin — كل مصادر منطقة واحدة بالتفصيل (للوحة الجانبية).
app.get('/api/sa/areas/:id/origin', requireSuperAdmin, async (req, res) => {
  try {
    const id = Number(req.params.id);
    if (!Number.isInteger(id)) return res.status(400).json({ success: false, error: 'معرّف غير صالح' });
    const area = await prisma.area.findUnique({ where: { id }, select: { id: true, createdAt: true } });
    if (!area) return res.status(404).json({ success: false, error: 'منطقة غير موجودة' });
    const origins = await getAreaOrigins([id]);
    res.json({ success: true, createdAt: area.createdAt, groups: origins.get(id) ?? [] });
  } catch (err) {
    console.error('[area-origin]', err);
    res.status(500).json({ success: false, error: err.message });
  }
});

// POST /api/sa/areas — create a new area manually { name, provinceId?, subProvinceId?, adopt? }.
// Rejects a name that already exists after Arabic normalisation to avoid
// spelling-variant duplicates. مع محافظة: تُضاف معتمدة داخلها مباشرة. الاسم الموجود
// في المحافظة نفسها بانتظار المراجعة يُعتمد؛ والموجود خارجها يُرجع existing لتسأل
// الواجهة، و adopt=true ينقله إلى هنا.
app.post('/api/sa/areas', requireSuperAdmin, async (req, res) => {
  try {
    const name = String(req.body?.name ?? '').trim();
    if (!name) return res.status(400).json({ success: false, error: 'اسم المنطقة مطلوب' });
    const norm = normalizeArabic(name);
    const provinceId = req.body?.provinceId == null ? null : Number(req.body.provinceId);
    const subProvinceId = req.body?.subProvinceId == null ? null : Number(req.body.subProvinceId);
    if ((provinceId != null && !Number.isInteger(provinceId)) || (subProvinceId != null && !Number.isInteger(subProvinceId))) {
      return res.status(400).json({ success: false, error: 'معرّف محافظة غير صالح' });
    }
    if (subProvinceId != null && !await prisma.subProvince.findFirst({ where: { id: subProvinceId, provinceId: provinceId ?? -1 }, select: { id: true } })) {
      return res.status(400).json({ success: false, error: 'القسم لا يتبع هذه المحافظة' });
    }
    const all = await prisma.area.findMany({ select: AREA_SA_SELECT });
    const ownId = (await ownAreaRow(name))?.id;
    // نسخة المحافظة المطلوبة أولاً إن تكرر الاسم في أكثر من محافظة
    const sameName = all.filter(a => a.id === ownId || normalizeArabic(a.name) === norm);
    const existing = sameName.find(a => provinceId != null && a.provinceId === provinceId) ?? sameName[0];
    let areaId, adopted = false;
    if (existing) {
      const here = provinceId != null && existing.provinceId === provinceId;
      const approve = here && existing.needsReview;
      const move = provinceId != null && !here && !existing.parentId && req.body?.adopt === true;
      if (!approve && !move) {
        return res.status(409).json({
          success: false,
          error: 'توجد منطقة بنفس الاسم بالفعل',
          existing: { id: existing.id, name: existing.name, provinceId: existing.provinceId, parentId: existing.parentId },
        });
      }
      if (move) await linkArea({ name: existing.name, provinceId, subProvinceId });
      await prisma.area.update({
        where: { id: existing.id },
        data: { needsReview: false, addedManually: true, ...(approve && subProvinceId != null ? { subProvinceId } : {}) },
      });
      invalidateAreaSnapshot();
      areaId = existing.id;
      adopted = true;
    } else if (provinceId != null) {
      ({ areaId } = await linkArea({ name, provinceId, subProvinceId }));
      await prisma.area.update({ where: { id: areaId }, data: { addedManually: true } });
    } else {
      areaId = (await prisma.area.create({ data: { name, addedManually: true } })).id;
      invalidateAreaSnapshot();
    }
    if (AREA_LEVELS.includes(req.body?.level)) await prisma.area.update({ where: { id: areaId }, data: { adminLevel: req.body.level } });
    const finalAreas = await prisma.area.findMany({ select: AREA_SA_SELECT, orderBy: { name: 'asc' } });
    // زيارات كانت بهذا الاسم في «منطقة غير معلومة» تنتقل إليها
    try { const { settleGeneralArea } = await import('./lib/generalAreas.js'); await settleGeneralArea(areaId); }
    catch (e) { console.warn('[area-create] settle:', e.message); }
    res.json({ success: true, data: finalAreas, count: finalAreas.length, areaId, adopted });
  } catch (err) {
    console.error('[area-create]', err);
    res.status(err.status || 500).json({ success: false, error: err.message });
  }
});

// PUT /api/sa/areas/:id — rename an area { name }. Blocks a rename that would
// collide with ANOTHER existing area after normalisation.
app.put('/api/sa/areas/:id', requireSuperAdmin, async (req, res) => {
  try {
    const id = Number(req.params.id);
    if (!Number.isInteger(id)) return res.status(400).json({ success: false, error: 'معرّف غير صالح' });
    const name = String(req.body?.name ?? '').trim();
    if (!name) return res.status(400).json({ success: false, error: 'اسم المنطقة مطلوب' });
    const area = await prisma.area.findUnique({ where: { id }, select: { id: true } });
    if (!area) return res.status(404).json({ success: false, error: 'منطقة غير موجودة' });
    const norm = normalizeArabic(name);
    const others = await prisma.area.findMany({ where: { id: { not: id } }, select: { id: true, name: true } });
    const clash = others.find(a => normalizeArabic(a.name) === norm);
    if (clash) {
      // existing: الواجهة تعرض دمج المنطقتين بدل رفض التسمية
      return res.status(409).json({ success: false, error: 'توجد منطقة أخرى بنفس الاسم', existing: clash });
    }
    // + سجلات سيرفي المندوب المكتوبة بالاسم القديم
    await renameArea(id, name);
    const finalAreas = await prisma.area.findMany({ select: AREA_SA_SELECT, orderBy: { name: 'asc' } });
    res.json({ success: true, data: finalAreas, count: finalAreas.length });
  } catch (err) {
    console.error('[area-rename]', err);
    res.status(500).json({ success: false, error: err.message });
  }
});

// DELETE /api/sa/areas/:id — delete an area in one of two modes:
//   { transferTo: <id> }  → move ALL data (incl. sales) into another area then delete (safe).
//   { mode: 'detach' }    → null-out optional refs (doctors/pharmacies/visits/survey),
//                           remove join rows (plans/reps/sci-reps/assignments), then delete.
// detach is REFUSED when the area still has sales, because Sale.areaId is required
// and cannot be zeroed — the admin must transfer instead.
app.delete('/api/sa/areas/:id', requireSuperAdmin, async (req, res) => {
  try {
    const id = Number(req.params.id);
    if (!Number.isInteger(id)) return res.status(400).json({ success: false, error: 'معرّف غير صالح' });
    const area = await prisma.area.findUnique({ where: { id }, select: { id: true } });
    if (!area) return res.status(404).json({ success: false, error: 'منطقة غير موجودة' });

    const transferTo = req.body?.transferTo != null ? Number(req.body.transferTo) : null;

    if (transferTo != null) {
      if (!Number.isInteger(transferTo) || transferTo === id) {
        return res.status(400).json({ success: false, error: 'منطقة النقل غير صالحة' });
      }
      const target = await prisma.area.findUnique({ where: { id: transferTo }, select: { id: true } });
      if (!target) return res.status(404).json({ success: false, error: 'منطقة النقل غير موجودة' });
      // mergeAreaInto reroutes every FK (incl. sales) from `id` onto the target, then deletes `id`.
      await mergeAreaInto(prisma, id, transferTo, { actor: req.superAdmin?.username ?? null, onBlock: req.body?.carryBlocks === true ? 'carry' : 'stop' });
    } else {
      // detach mode — refuse if sales exist (required FK cannot be nulled)
      const saleCount = await prisma.sale.count({ where: { areaId: id } });
      if (saleCount > 0) {
        return res.status(409).json({ success: false, error: `لا يمكن تصفير المنطقة لوجود ${saleCount} مبيعة مرتبطة بها — اختر نقل البيانات لمنطقة أخرى.` });
      }
      // Null-out optional FKs (keep the records, just unlink the area)
      await prisma.doctor.updateMany({ where: { areaId: id }, data: { areaId: null } });
      await prisma.pharmacyVisit.updateMany({ where: { areaId: id }, data: { areaId: null } });
      await prisma.pharmacy.updateMany({ where: { areaId: id }, data: { areaId: null } });
      // لا يوجد areaId لنُصفّره هنا — الحقل نصي، وأطباء السيرفي لا يُفكّ ارتباطهم
      // بحذف المنطقة (يظلون مرتبطين بالاسم). نتركهم كما هم عمداً.
      // Remove join rows that have a required areaId
      await prisma.planArea.deleteMany({ where: { areaId: id } });
      await prisma.scientificRepArea.deleteMany({ where: { areaId: id } });
      await prisma.representativeArea.deleteMany({ where: { areaId: id } });
      await prisma.userAreaAssignment.deleteMany({ where: { areaId: id } });
      await prisma.area.delete({ where: { id } });
    }

    const finalAreas = await prisma.area.findMany({ select: AREA_SA_SELECT, orderBy: { name: 'asc' } });
    res.json({ success: true, data: finalAreas, count: finalAreas.length });
  } catch (err) {
    if (!err.status) console.error('[area-delete]', err);
    res.status(err.status || 500).json({ success: false, error: err.message, blocked: err.blocked });
  }
});


// ─── إشعارات عامة لكل المستخدمين ────────────────────────────────────────────
// كانت الإشعارات تُقرأ من /api/commercial/notifications فقط، فلا يراها إلا
// المندوب التجاري. هذه النسخة عامة ليصل تنبيه الصيدليات لأي مستخدم.
app.get('/api/notifications', requireAuth, async (req, res) => {
  try {
    const userId = req.user.id;
    const limit = Math.min(100, Math.max(1, Number(req.query.limit) || 30));
    const [items, unread] = await Promise.all([
      prisma.appNotification.findMany({
        where: { userId }, orderBy: { createdAt: 'desc' }, take: limit,
        select: { id: true, type: true, title: true, body: true, isRead: true, data: true, createdAt: true },
      }),
      prisma.appNotification.count({ where: { userId, isRead: false } }),
    ]);
    res.json({ success: true, data: items, unread });
  } catch (err) {
    console.error('[notifications-list]', err);
    res.status(500).json({ success: false, error: err.message });
  }
});

// PATCH /api/notifications/:id/read  (id=all لتعليم الكل)
app.patch('/api/notifications/:id/read', requireAuth, async (req, res) => {
  try {
    const userId = req.user.id;
    if (req.params.id === 'all') {
      await prisma.appNotification.updateMany({ where: { userId, isRead: false }, data: { isRead: true } });
    } else {
      const id = Number(req.params.id);
      if (!Number.isInteger(id)) return res.status(400).json({ success: false, error: 'معرّف غير صالح' });
      // where يشمل userId كي لا يستطيع مستخدم تعليم إشعار غيره
      await prisma.appNotification.updateMany({ where: { id, userId }, data: { isRead: true } });
    }
    const unread = await prisma.appNotification.count({ where: { userId, isRead: false } });
    res.json({ success: true, unread });
  } catch (err) {
    console.error('[notification-read]', err);
    res.status(500).json({ success: false, error: err.message });
  }
});

// ── All /api routes below require a valid JWT ────────────────
// Skip auth for health check and auth routes (already handled above)
app.use('/api', (req, res, next) => {
  // Skip JWT for: health-check, auth, commercial webhook
  if (req.path === '/health' || req.path.startsWith('/auth') || req.path === '/commercial/invoices/webhook' || req.path === '/telegram/webhook' || req.path === '/viber/webhook' || req.path === '/whatsapp/webhook' || req.path.startsWith('/wa-groups/internal/')) return next();
  requireAuth(req, res, next);
});

// ── Upload a rep's report Excel for WhatsApp sharing → returns a tokenised link ──
app.post('/api/report-share', upload.single('file'), (req, res) => {
  try {
    if (!req.file) return res.status(400).json({ success: false, error: 'لا يوجد ملف' });
    const token = req.file.filename; // multer's random filename = the link token
    fs.renameSync(req.file.path, path.join(reportSharesDir, `${token}.xlsx`));
    const name = String(req.body?.name || 'report.xlsx').slice(0, 120);
    fs.writeFileSync(
      path.join(reportSharesDir, `${token}.json`),
      JSON.stringify({ name, exp: Date.now() + REPORT_SHARE_TTL_MS }),
    );
    res.json({ success: true, token, url: `/d/${token}` });
  } catch (e) {
    console.error('[report-share]', e);
    res.status(500).json({ success: false, error: e.message });
  }
});

// حساب مُعلَّم permissions.hiddenFromOrgChart=true — يُخفى من شجرة «الهيكلية» فقط
// (لا يمسّ صلاحياته/بياناته/فعالياته، ولا حتى /api/sa/companies/:id/org الذي
// يستعمله السوبر أدمن لإدارة الهيكل — الإخفاء لمن يتصفّح الشجرة فقط). حذفه من
// المصفوفة مباشرة كان سيُسقط كل مرؤوسيه معه (managerIds تشير لمعرّف لم يعد
// موجوداً فلا يُطابَق كجذر ولا كابن لأحد) — لذا يُعاد ربط كل مرؤوس مباشرة
// بأقرب مدير غير مخفي (تخطّي سلسلة كاملة من المخفيين إن تكرّرت) قبل الحذف.
function isHiddenFromOrgChart(permissionsJson) {
  try { return JSON.parse(permissionsJson || '{}').hiddenFromOrgChart === true; }
  catch { return false; }
}
function reparentAroundHidden(result, hiddenIds) {
  if (hiddenIds.size === 0) return result;
  const byId = new Map(result.map(u => [u.id, u]));
  const resolveVisible = (id, visited) => {
    if (visited.has(id)) return [];
    visited.add(id);
    if (!hiddenIds.has(id)) return [id];
    const u = byId.get(id);
    if (!u) return [];
    return u.managerIds.flatMap(mid => resolveVisible(mid, visited));
  };
  for (const u of result) {
    if (hiddenIds.has(u.id)) continue;
    u.managerIds = [...new Set(u.managerIds.flatMap(mid => resolveVisible(mid, new Set())))];
  }
  for (const u of result) {
    if (hiddenIds.has(u.id)) continue;
    u.subordinateIds = result.filter(o => !hiddenIds.has(o.id) && o.managerIds.includes(u.id)).map(o => o.id);
  }
  return result.filter(u => !hiddenIds.has(u.id));
}

// ── Org structure for the current user's company (الهيكلية) ──────────────────
app.get('/api/my-company-org', async (req, res) => {
  try {
    const userId = req.user?.id;
    if (!userId) return res.status(401).json({ success: false, error: 'غير مصرح' });

    // الشركة الرئيسية للمستخدم الحالي — الهيكل يُبنى على أساسها (fallback: كل شركاته لو لم تُحدَّد رئيسية)
    // مدير المكتب: لا فرق عنده بين رئيسية وثانوية — كل شركاته المُعيَّنة له تابعة له بالتساوي.
    const isOfficeManager = req.user?.role === 'office_manager';
    const mine = await prisma.userCompanyAssignment.findMany({ where: { userId }, select: { companyId: true, isPrimary: true } });
    const primaryMine = mine.filter(c => c.isPrimary);
    const companyIds = isOfficeManager
      ? [...new Set(mine.map(c => c.companyId))]
      : [...new Set((primaryMine.length ? primaryMine : mine).map(c => c.companyId))];
    if (companyIds.length === 0) return res.json({ success: true, data: { users: [] } });

    // كل المستخدمين الذين شركتهم (الرئيسية، أو أي شركة له لو كان مدير مكتب) ضمن هذه الشركات
    const assignments = await prisma.userCompanyAssignment.findMany({
      where: isOfficeManager
        ? { companyId: { in: companyIds } }
        : { companyId: { in: companyIds }, isPrimary: true },
      select: { userId: true },
    });
    const userIds = [...new Set(assignments.map(a => a.userId))];

    const users = await prisma.user.findMany({
      where: { id: { in: userIds } },
      select: {
        id: true, username: true, displayName: true, role: true, isActive: true, phone: true, permissions: true,
        linkedRep: { select: { repKind: true } },
        managersOfUser:     { select: { managerId: true } },
        subordinatesOfUser: { select: { userId: true } },
      },
    });
    // المسوقون لا ينتمون لأي شركة (كل شركات المكتب «رئيسية» عندهم للعمل فقط): هيكلية
    // العلميين بلا مسوقين، وهيكلية المسوق/مدير المسوقين بالمسوقين وحدهم.
    {
      const me = await prisma.user.findUnique({ where: { id: userId }, select: { linkedRep: { select: { repKind: true } } } });
      const viewerIsMarketer = me?.linkedRep?.repKind === 'pharmacy';
      const kept = users.filter(u => (u.linkedRep?.repKind === 'pharmacy') === viewerIsMarketer || u.id === userId);
      users.length = 0; users.push(...kept);
    }
    // قادة الفرق يرون هيكلهم الفرعي فقط (حسابهم + مندوبيهم)، وليس هيكل الشركة كاملاً
    const TEAM_LEADER_ROLES = new Set(['team_leader', 'commercial_team_leader']);
    let scopedUsers = users;
    const requester = users.find(u => u.id === userId);
    if (requester && TEAM_LEADER_ROLES.has(requester.role)) {
      const byId = new Map(users.map(u => [u.id, u]));
      const visible = new Set([userId]);
      let frontier = [userId];
      while (frontier.length > 0) {
        const next = [];
        for (const uid of frontier) {
          for (const s of byId.get(uid)?.subordinatesOfUser ?? []) {
            if (!visible.has(s.userId)) { visible.add(s.userId); next.push(s.userId); }
          }
        }
        frontier = next;
      }
      scopedUsers = users.filter(u => visible.has(u.id));
    }

    const idSet   = new Set(scopedUsers.map(u => u.id));
    const roleById = new Map(scopedUsers.map(u => [u.id, u.role]));
    // موظف المكتب قد يُعيَّن «مديراً» لمندوبين فقط للسماح له برؤية زياراتهم
    // (getManagerSubReps) — ليست إدارة فعلية، فلا يجب أن تُحتسب رابطاً في الهيكلية
    // (كانت تجعله يظهر كأب للمندوب بدل مديره الحقيقي عند وجود أكثر من مدير له).
    const result = scopedUsers.map(u => ({
      id: u.id, username: u.username, displayName: u.displayName, role: u.role, isActive: u.isActive, phone: u.phone,
      managerIds:     u.managersOfUser.map(m => m.managerId).filter(mid => idSet.has(mid) && roleById.get(mid) !== 'office_employee'),
      subordinateIds: u.role === 'office_employee' ? [] : u.subordinatesOfUser.map(s => s.userId).filter(sid => idSet.has(sid)),
    }));

    // مدير المكتب يُدير فعلياً كل شركاته الـ18 (راجع التعديل السابق)، لكن أي مدير
    // شركة/مندوب من هذه الشركات بلا UserManagerAssignment صريح يربطه به كان يظهر
    // في الشجرة كـ«جذر» منفصل بجانبه بدل أن يتفرّع من تحته — فتبدو الهيكلية مبتورة
    // (شركة واحدة فقط تحته، والباقي جذور متناثرة تحتاج تمرير أفقي لرؤيتها).
    // نُلحق هؤلاء بحسابه هنا (للعرض فقط، لا تعديل فعلي على UserManagerAssignment).
    if (requester?.role === 'office_manager') {
      for (const u of result) {
        if (u.id !== userId && u.managerIds.length === 0) u.managerIds = [userId];
      }
      const officeManagerRow = result.find(u => u.id === userId);
      if (officeManagerRow) {
        officeManagerRow.subordinateIds = [...new Set([
          ...officeManagerRow.subordinateIds,
          ...result.filter(u => u.id !== userId && u.managerIds.includes(userId)).map(u => u.id),
        ])];
      }
    }

    const hiddenIds = new Set(scopedUsers.filter(u => isHiddenFromOrgChart(u.permissions)).map(u => u.id));
    const visibleResult = reparentAroundHidden(result, hiddenIds);

    res.json({ success: true, data: { users: visibleResult } });
  } catch (e) {
    console.error('[my-company-org]', e);
    res.status(500).json({ success: false, error: e.message });
  }
});

// ── Admin: User management ───────────────────────────────────
app.use('/api/admin/users', usersRoutes);

// ── New Module Routes ────────────────────────────────────────
app.use('/api/representatives',   representativesRoutes);
app.use('/api/scientific-reps',   scientificRepsRoutes);
app.use('/api/rep-field-survey',   repFieldSurveyRoutes);
app.use('/api/reports',           reportsRoutes);
app.use('/api/doctors',           doctorsRoutes);
app.use('/api/monthly-plans',     monthlyPlansRoutes);
app.use('/api/smart-monthly-plans', smartMonthlyPlansRoutes);
app.use('/api/daily-plans',       dailyPlansRoutes);
app.use('/api/ai-assistant',      aiAssistantRoutes);
app.use('/api/quiz-assist',      quizAssistRoutes);
app.use('/api/commercial',        commercialRoutes);
app.use('/api/tracking',          trackingRoutes);
app.use('/api/master-surveys',    masterSurveyRoutes);
app.use('/api/company-members',   companyMembersRoutes);
app.use('/api/items-catalog',     itemsCatalogRoutes);
app.use('/api/roleplay',          roleplayRoutes);
app.use('/api/distributor-sales',    distributorSalesRoutes);
app.use('/api/doctor-archive',      doctorArchiveRoutes);
app.use('/api/pharmacy-analysis',   pharmacyAnalysisRoutes);
app.use('/api/item-analysis',       itemAnalysisRoutes);
app.use('/api/showcase',            showcaseRoutes);
app.use('/api/targets',           targetsRoutes);
app.use('/api/bonus-sales',       bonusSalesRoutes);
app.use('/api/stock-ledger',      stockLedgerRoutes);
app.use('/api/warehouse-registry', warehouseRegistryRoutes);
app.use('/api/client-registry',   clientRegistryRoutes);
app.use('/api/stock-flow',        stockFlowRoutes);
app.use('/api/office-stock',      officeStockRoutes);
app.use('/api/smart-ask',         smartAskRoutes);
app.use('/api/app-usage',         appUsageRoutes);
app.use('/api/pharmacy-links',    pharmacyLinksRoutes);
app.use('/api/ai-costs',          aiCostsRoutes);
app.use('/api/telegram',          telegramRoutes);
app.use('/api/orders',            ordersRoutes);
app.use('/api/viber',             viberRoutes);
app.use('/api/whatsapp',          whatsappRoutes);
app.use('/api/wa-campaigns',      waCampaignsRoutes);
app.use('/api/engagement',        engagementRoutes);
app.use('/api/rep-followup',      repFollowupRoutes);
app.use('/api/province-teams',    provinceTeamsRoutes);
app.use('/api/rep-orders',        repOrdersRoutes);
app.use('/api/rep-sales',         repSalesRoutes);
app.use('/api/warehouse-dispatch', warehouseDispatchRoutes);
app.use('/api/wa-groups/internal', waGroupsInternalRoutes);
app.use('/api/wa-groups/admin',   waGroupsAdminRoutes);
app.use('/api',                   salesRoutes);

// ── OSRM routing proxy (no API key required) ─────────────────
// Route a small chunk (≤10 waypoints) through OSRM demo server
async function osrmRouteChunk(chunk) {
  const coordStr = chunk.map(([lng, lat]) => `${lng},${lat}`).join(';');
  const url = `https://router.project-osrm.org/route/v1/driving/${coordStr}?overview=full&geometries=geojson`;
  const r = await fetch(url, { signal: AbortSignal.timeout(12000) });
  if (!r.ok) throw new Error(`OSRM ${r.status}`);
  const data = await r.json();
  if (data.code !== 'Ok' || !data.routes?.[0]?.geometry?.coordinates?.length)
    throw new Error('OSRM no route');
  return data.routes[0].geometry.coordinates; // [lng, lat][]
}

app.post('/api/ors/route', async (req, res) => {
  try {
    const { coordinates } = req.body; // array of [lng, lat]
    if (!Array.isArray(coordinates) || coordinates.length < 2)
      return res.status(400).json({ error: 'coordinates array required (min 2)' });

    // Break into small overlapping chunks for reliability
    const CHUNK = 8;
    const chunks = [];
    for (let i = 0; i < coordinates.length; i += CHUNK - 1) {
      const slice = coordinates.slice(i, Math.min(i + CHUNK, coordinates.length));
      if (slice.length >= 2) chunks.push(slice);
    }

    // Route each chunk in parallel (small requests → reliable)
    const results = await Promise.all(
      chunks.map(async (chunk) => {
        try {
          return { ok: true, coords: await osrmRouteChunk(chunk) };
        } catch (e) {
          console.warn('[OSRM chunk fallback]', e.message);
          return { ok: false, coords: chunk }; // straight-line fallback for this segment
        }
      })
    );

    // Merge segments (skip first point of each subsequent segment to avoid duplicates)
    const merged = [];
    results.forEach((seg, i) => {
      const start = i === 0 ? 0 : 1;
      for (let j = start; j < seg.coords.length; j++) merged.push(seg.coords[j]);
    });

    const anyRouted = results.some(r => r.ok);
    if (!anyRouted) {
      return res.json({ fallback: true, coordinates });
    }

    res.json({
      features: [{
        geometry: { coordinates: merged }
      }]
    });
  } catch (err) {
    console.error('[OSRM proxy] error:', err);
    res.json({ fallback: true, coordinates: req.body?.coordinates ?? [] });
  }
});

// ── Utility routes ───────────────────────────────────────────
app.get('/api/areas', async (req, res) => {
  try {
    const userId = req.user?.id ?? null;
    if (!userId) return res.json({ success: true, data: [] });

    const user = await prisma.user.findUnique({ where: { id: userId }, select: { role: true, linkedRepId: true } });
    const FIELD_ROLES = ['user', 'scientific_rep', 'supervisor', 'team_leader', 'commercial_rep'];

    if (user && FIELD_ROLES.includes(user.role)) {
      // مناطق المندوب المُعيّنة فقط (UserAreaAssignment + ScientificRepArea) — نفس نطاق
      // resolveAreaScope المستخدم في توحيد قوائم الأطباء. لا نُدرج مناطق "يملكها" المندوب
      // (Area.userId) لأنها غالباً بقايا مناطق مكرّرة من ثغرة قديمة (راجع
      // project_pharma_duplicate_area_bug) وتُظهر مناطق غير معيّنة له في قوائم الفلترة.
      const scope = await resolveAreaScope({ id: userId, role: user.role });
      const areas = [...scope.areaRecords].sort((a, b) => a.name.localeCompare(b.name, 'ar'));
      return res.json({ success: true, data: areas });
    }

    // Manager / admin: مناطقهم المُعيَّنة (UserAreaAssignment) — نفس منطق المندوب أعلاه، لا
    // Area.userId (المنطقة كتالوج مشترك الآن، فلم يعد لهذا الحساب "مناطق يملكها").
    const areas = (await resolveEffectiveAreas(userId)).sort((a, b) => a.name.localeCompare(b.name, 'ar'));
    res.json({ success: true, data: areas });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// GET /api/customers — أسماء الصيدليات/الزبائن لاقتراحات الإكمال التلقائي
// (تُستعمل في لوحة الحجب). مقيّدة بملفات المستخدم كي لا تتسرّب أسماء حسابات أخرى.
app.get('/api/customers', async (req, res) => {
  try {
    const userId = req.user?.id ?? null;
    const rows = await prisma.customer.findMany({
      where:  userId ? { OR: [{ userId }, { sales: { some: { userId } } }] } : {},
      select: { id: true, name: true },
      orderBy: { name: 'asc' },
      take: 3000,
    });
    // نفس الصيدلية تتكرر كصفوف Customer متعددة عبر الملفات — نوحّدها بالاسم
    const seen = new Set();
    const data = [];
    for (const c of rows) {
      const k = normalizeArabic(c.name || '');
      if (!k || seen.has(k)) continue;
      seen.add(k);
      data.push({ id: c.id, name: c.name });
    }
    res.json({ success: true, data });
  } catch (err) {
    console.error('[customers-list]', err);
    res.status(500).json({ error: err.message });
  }
});

// صفوف Sale المملوكة للمستخدم مباشرة، أو التابعة لملف شارَكه معه مالكه
// (FileUserShare) — ملفات المكتب تُعمَّم هكذا وSale.userId يبقى لرافع الملف
// الأصلي، فشرط userId الخام وحده يُخفي بيانات الملفات المُشارَكة تماماً (نفس
// الفخّ الموثَّق في fileScope.js، هنا كشرط Sale مباشر بلا حاجة لمعرّفات ملفات
// صريحة من الواجهة).
function saleOwnedOrSharedWith(userId) {
  return userId ? { OR: [{ userId }, { uploadedFile: { fileShares: { some: { userId } } } }] } : {};
}

// GET /api/customer-info-values — قيم عمود «معلومات الزبون» الفريدة (بعد التطبيع)
// من الملفات التي يحقّ لهذا المستخدم رؤيتها — تُستعمل فقط كاقتراحات إكمال
// تلقائي في تبويب حجب «معلومات الزبون» بلوحة الحجب.
// كثير من الملفات تملأ هذا العمود بنفس اسم الصيدلية أو اسم شخص (مندوب التوصيل/
// المسؤول بالصيدلية) حرفياً لا بمعلومة تصنيفية فعلية — مطابقة الاسم مقابل جدول
// Customer وحدها كانت تفوّت هذا (تطابق فقط ما هو مسجَّل كصيدلية بالاسم نفسه
// تماماً، فتترك كل الأسماء الشخصية وأي صيدلية غير مطابَقة normalization تتسرّب).
// البديل الأوثق: قيمة «معلومات الزبون» الحقيقية (نوع طلب/قناة) تتكرر عبر عشرات
// أو مئات الصيدليات المختلفة، بعكس نص يكرر هوية صيدلية/شخص بعينه فلا يظهر إلا
// مع صيدلية واحدة أو اثنتين — نحسب عدد الصيدليات (customerId) المميزة وراء كل
// قيمة ونستبعد ما دون الحد الأدنى، ونرتّب الأعم أولاً.
app.get('/api/customer-info-values', async (req, res) => {
  try {
    const userId = req.user?.id ?? null;
    const [rows, customers] = await Promise.all([
      prisma.sale.findMany({
        where: { customerInfoNorm: { not: null }, ...saleOwnedOrSharedWith(userId) },
        select: { customerInfoNorm: true, customerId: true },
      }),
      prisma.customer.findMany({
        where: userId ? { OR: [{ userId }, { sales: { some: { userId } } }] } : {},
        select: { name: true },
      }),
    ]);
    const pharmacyNamesNorm = new Set(customers.map(c => normalizeArabic(c.name || '')).filter(Boolean));
    const byValue = new Map(); // customerInfoNorm -> Set(customerId) رآها
    for (const r of rows) {
      if (!r.customerInfoNorm) continue;
      let ids = byValue.get(r.customerInfoNorm);
      if (!ids) { ids = new Set(); byValue.set(r.customerInfoNorm, ids); }
      if (r.customerId != null) ids.add(r.customerId);
    }
    const MIN_DISTINCT_PHARMACIES = 3;
    const data = [...byValue.entries()]
      .filter(([name, ids]) => ids.size >= MIN_DISTINCT_PHARMACIES && !pharmacyNamesNorm.has(normalizeArabic(name)))
      .sort((a, b) => b[1].size - a[1].size)
      .slice(0, 500)
      .map(([name]) => ({ name }));
    res.json({ success: true, data });
  } catch (err) {
    console.error('[customer-info-values]', err);
    res.status(500).json({ error: err.message });
  }
});

// GET /api/customer-info-items?names=a&names=b (أو name=a وحيداً للتوافق) —
// آيتمات ظهرت فعلياً مع أي من القيم المختارة (بعد التطبيع «يحتوي على») لعمود
// «معلومات الزبون» — تُغذّي منتقي «حجب جزئي: آيتم لاسم/أسماء مختارة» بتبويب
// معلومات الزبون، بنفس منطق مطابقة الحجب نفسه (contains) كي تُطابق ما سيُخفى فعلاً.
app.get('/api/customer-info-items', async (req, res) => {
  try {
    const userId = req.user?.id ?? null;
    const rawNames = req.query.names ?? req.query.name;
    const names = (Array.isArray(rawNames) ? rawNames : [rawNames]).map(n => String(n || '').trim()).filter(Boolean);
    if (names.length === 0) return res.json({ success: true, data: [] });
    const norms = [...new Set(names.map(normalizeArabic))];
    const rows = await prisma.sale.findMany({
      // AND (لا سبريد مباشر): saleOwnedOrSharedWith نفسه قد يرجّع مفتاح OR — سبريده
      // بجانب OR أسماء المطابقة كان سيُسقط أحدهما (آخر مفتاح يفوز بمفتاح مكرر بالكائن).
      where: { AND: [{ OR: norms.map(norm => ({ customerInfoNorm: { contains: norm, mode: 'insensitive' } })) }, saleOwnedOrSharedWith(userId)] },
      select: { item: { select: { id: true, name: true } } },
      distinct: ['itemId'],
      take: 500,
    });
    const seen = new Set();
    const data = [];
    for (const r of rows) {
      if (!r.item) continue;
      const k = normalizeArabic(r.item.name);
      if (seen.has(k)) continue;
      seen.add(k);
      data.push({ id: r.item.id, name: r.item.name });
    }
    data.sort((a, b) => a.name.localeCompare(b.name, 'ar'));
    res.json({ success: true, data });
  } catch (err) {
    console.error('[customer-info-items]', err);
    res.status(500).json({ error: err.message });
  }
});
app.post('/api/areas', async (req, res) => {
  try {
    const userId = req.user?.id ?? null;
    const { name } = req.body;
    if (!name || !String(name).trim()) return res.status(400).json({ error: 'name required' });
    const trimmed = String(name).trim();
    // كان upsert بالاسم الخام مقيَّداً بـ userId: أي فرق إملائي (أو نفس الاسم
    // من حساب آخر) يُنشئ صفّ منطقة جديداً. نمرّ الآن على نفس مطابقة الكتالوج
    // المشترك المستعملة في رفع المبيعات والسيرفي (تام → alias → ضبابي → جديد
    // معلَّم للمراجعة)، ويُسجَّل المستخدم كارتباط لا كمالك.
    const area = await findOrCreateArea(trimmed, userId);
    // المناطق تُنشأ من السوبر أدمن فقط (2026-12-25)
    if (!area) return res.status(400).json({ error: `«${trimmed}» غير موجودة ضمن المناطق. اختر منطقة موجودة، أو اطلب إضافتها من السوبر أدمن.` });
    res.json({ id: area.id, name: area.name });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// ── Raw sales rows for export (by commercial rep IDs) ────────
// GET /api/export/raw-sales?commRepIds=1,2&fileIds=3,4&startDate=...&endDate=...&recordType=sale|return
// Optional: sciRepId=X  → apply same area+item filtering as the report endpoint
app.get('/api/export/raw-sales', async (req, res) => {
  try {
    const { commRepIds, fileId, fileIds, recordType, sciRepId, areaName, itemName } = req.query;
    // شريحة الشهر (`month`) تفوز على startDate/endDate — نفس applyMonth في
    // scientific-reps.controller.js. بدونها كان تصدير «علمي بغداد» يُخرج كل الأشهر
    // بينما الشاشة تعرض الشهر المختار فقط.
    const monthRange = monthToRange(req.query.month);
    const startDate  = monthRange ? monthRange.startDate.toISOString() : req.query.startDate;
    const endDate    = monthRange ? monthRange.endDate.toISOString()   : req.query.endDate;

    // Support both fileIds=1,2,3 (multi) and legacy fileId=1 (single)
    const rawFileIds = fileIds || fileId;
    const parsedFileIds = rawFileIds
      ? String(rawFileIds).split(',').map(Number).filter(Boolean)
      : [];

    // ── Scientific rep export: delegate entirely to the SAME rep/area/item
    // resolution + shared-file + dedup logic used by the report endpoint, so
    // the export's totals can never drift from what the on-screen report shows.
    // (commRepIds is ignored here — getRawSalesForExport re-derives the full,
    // expanded commercial-rep set itself, which is broader than the explicit
    // links the frontend passes in.)
    // مجموعة مندوبين (المسوقون: بغداد/الكرخ/الرصافة) — صفوفهم معاً بلا تكرار.
    const groupIds = String(req.query.sciRepIds || '').split(',').map(Number).filter(n => n > 0);
    if (groupIds.length) {
      const sales = await getGroupRawSalesForExport(groupIds, {
        fileIds:    parsedFileIds.length > 0 ? parsedFileIds : null,
        startDate:  startDate || undefined,
        endDate:    endDate   || undefined,
        recordType: recordType || null,
        excludePharmacy: req.query.excludePharmacy === '1',
        excludeCommercial: req.query.excludeCommercial === '1',
      }, req.user?.id ?? null);
      return res.json({ success: true, data: sales });
    }
    const sciId = sciRepId ? Number(sciRepId) : NaN;
    if (!isNaN(sciId)) {
      const sales = await getRawSalesForExport(sciId, {
        fileIds:    parsedFileIds.length > 0 ? parsedFileIds : null,
        startDate:  startDate || undefined,
        endDate:    endDate   || undefined,
        recordType: recordType || null,
        excludePharmacy: req.query.excludePharmacy === '1',
        excludeCommercial: req.query.excludeCommercial === '1',
        liquidation: req.query.liquidation === '1',
        province: req.query.province || undefined,
      }, req.user?.id ?? null);
      return res.json({ success: true, data: sales });
    }

    // ── Commercial-rep export: plain rep/file/date/record filter ──────────
    const userId = req.user?.id ?? null;
    const repIds = commRepIds
      ? String(commRepIds).split(',').map(Number).filter(Boolean)
      : [];
    if (repIds.length === 0) return res.json({ success: true, data: [] });

    const fileIdsFilter = parsedFileIds.length === 0
      ? {}
      : parsedFileIds.length === 1
        ? { uploadedFileId: parsedFileIds[0] }
        : { uploadedFileId: { in: parsedFileIds } };

    const where = {
      representativeId: { in: repIds },
      isHidden: false,
      ...(userId ? { userId } : {}),
      ...fileIdsFilter,
      ...(startDate || endDate ? {
        saleDate: {
          ...(startDate ? { gte: new Date(startDate) } : {}),
          // آخر اليوم لا بدايته — راجع نفس الإصلاح في scientific-reps.service.js::resolveSciRepSales.
          ...(endDate   ? { lte: (() => { const d = new Date(endDate); d.setUTCHours(23, 59, 59, 999); return d; })() } : {}),
        },
      } : {}),
      // Filter by recordType if explicitly provided; otherwise export ALL (sales + returns)
      ...(recordType ? { recordType } : {}),
      // Optional row-level filter by area/item name (for single-row preview)
      ...(areaName ? { area: { name: { equals: String(areaName), mode: 'insensitive' } } } : {}),
      ...(itemName ? { item: { name: { equals: String(itemName), mode: 'insensitive' } } } : {}),
    };

    const sales = await prisma.sale.findMany({
      where,
      include: {
        representative: { select: { name: true } },
        // province تُستخدم كاحتياط عند رفع ملف بلا عمود «محافظة» (أو خانات
        // فارغة فيه) — التصدير يملأ المحافظة من مطابقة اسم المنطقة نفسها
        // (مثال: «الفلوجة» → «الأنبار» عبر aliases في provinces.js) بدل ترك
        // الخلية فارغة كما وردت حرفياً في الملف.
        area:           { select: { name: true, province: { select: { name: true } } } },
        item:           { select: { id: true, name: true, company: { select: { name: true } }, scientificCompany: { select: { name: true } } } },
        // Needed so the export can convert each row using its OWN source file's
        // currency — active files can mix USD and IQD, so a single global rate is wrong.
        uploadedFile:   { select: { detectedCurrency: true, exchangeRate: true, sourceSystem: true, mergeGroup: true } },
      },
      orderBy: { saleDate: 'asc' },
    });

    res.json({ success: true, data: sales.map(withLinkedRowText) });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.get('/api/items', async (req, res) => {
  try {
    let userId    = req.user?.id ?? null;
    let userRole  = req.user?.role ?? 'user';
    // المدراء يمررون ?repUserId= ليحصلوا على ايتمات ذلك المندوب (كتالوج شركاته
    // المرتبطة عبر UserCompanyAssignment) بدل ايتماتهم هم — تُستخدم في اقتراحات
    // حقل الإيتم بتبويب الأرشيف عند عرض أرشيف مندوب معيّن.
    if (req.query.repUserId && !isFieldRole(userRole)) {
      const targetId = parseInt(req.query.repUserId, 10);
      if (!isNaN(targetId)) {
        const targetUser = await prisma.user.findUnique({ where: { id: targetId }, select: { role: true } });
        if (targetUser) { userId = targetId; userRole = targetUser.role; }
      }
    }
    const companyId = req.query.companyId ? Number(req.query.companyId) : undefined;
    let items;
    const itemSelect = { id: true, name: true, scientificName: true, dosage: true, form: true, price: true, warehousePrice: true, scientificMessage: true, imageUrl: true, companyId: true, company: { select: { id: true, name: true } }, scientificCompanyId: true, scientificCompany: { select: { id: true, name: true } } };
    // القائمة البيضاء لايتمات المستخدم (UserItemAssignment، تُضبَط من تبويب «الايتمات» في
    // صفحة المستخدم): إن اختار المشرف ايتمات محددة فالمستخدم يعمل على تلك فقط من كتالوج
    // شركاته؛ إن لم يختر شيئاً (قائمة فارغة) يعمل على كل ايتمات شركاته — بما فيها أي ايتم
    // يُضاف للشركة لاحقاً. الفلتر يُطبَّق على مساهمة الكتالوج فقط، لا على المصادر الصريحة
    // الأخرى (ملفات مشتركة/ربط مندوب/بلان) كي لا تتأثر تلك التعيينات المستقلة.
    const itemWhitelistRows = userId ? await prisma.userItemAssignment.findMany({ where: { userId }, select: { itemId: true } }) : [];
    const itemWhitelist = new Set(itemWhitelistRows.map(r => r.itemId));
    const scopeCatalog = (list) => itemWhitelist.size ? list.filter(i => i && itemWhitelist.has(i.id)) : list;
    // scientific_rep/team_leader/supervisor: the items assigned to this rep — the
    // UNION of two sources, so the daily-plan target-item dropdown matches what the
    // rep actually has no matter how the manager set them up:
    //   (1) explicit ScientificRepItem assignments (منهج «تحليل ملفات المندوبين»), and
    //   (2) items appearing in files shared with the rep — the SAME source as the
    //       rep's read-only «الايتمات» page (getMySharedItems). Before this, only (1)
    //       was returned, so the dropdown came up empty whenever the rep's items were
    //       set via file-sharing instead of the explicit assign modal.
    if (['scientific_rep', 'team_leader', 'supervisor'].includes(userRole) && userId) {
      // قائمة ايتمات المندوب = كتالوج شركته المعيّنة (UserCompanyAssignment، isTemp=false)
      // ∪ ايتمات ملفات المبيعات المشتركة معه (كل ما يعمل عليه فعلاً — حتى المؤقتة التي لم
      // تُرقَّ للكتالوج بعد، لأنها لا تحمل scientificCompanyId). القائمة البيضاء
      // (UserItemAssignment) تُقيّد الكتالوج فقط، لا الملفات المشتركة. إن لم تكن له شركة
      // → يُرجَع السلوك القديم (تعيينات ScientificRepItem + الملفات المشتركة) كي لا تُفرَّغ
      // القائمة. الملفات المشتركة تُحسَب دائماً لأنها مصدر مشترك بين الحالتين.
      const userCompanies = await prisma.userCompanyAssignment.findMany({
        where: { userId },
        select: { companyId: true },
      });
      const sciCompanyIds = userCompanies.map(c => c.companyId);
      // Resolve via linkedRepId first (consistent with resolveMyRepId); a bare
      // findFirst-by-userId could pick a stale duplicate ScientificRepresentative.
      const userRec = await prisma.user.findUnique({ where: { id: userId }, select: { linkedRepId: true } });
      let repId = userRec?.linkedRepId ?? null;
      if (!repId) {
        const rep = await prisma.scientificRepresentative.findFirst({ where: { userId }, select: { id: true } });
        repId = rep?.id ?? null;
      }
      // شركات مرتبطة بالمندوب عبر مودال «🔗 ربط» القديم في صفحة تحليل المندوبين
      // (ScientificRepCompany → Company) — هذا هو المسار الذي يستخدمه قادة الفريق فعلياً
      // (وليس UserCompanyAssignment المتاح فقط من لوحة السوبر-أدمن)؛ نفس المصدر الذي
      // يعتمده تحليل الصوت في البلان الشهري (monthly-plans.controller.js). نجمعه مع
      // كتالوج ScientificCompany كي لا تختفي ايتمات أي مندوب رُبط بشركاته من أي الصفحتين.
      const legacyCompanyRows = repId ? await prisma.scientificRepCompany.findMany({
        where: { scientificRepId: repId },
        select: { companyId: true },
      }) : [];
      const legacyCompanyIds = legacyCompanyRows.map(r => r.companyId);
      // ايتمات ملفات المبيعات المشتركة معه (legacy per-rep share + FileUserShare)
      const [byRep, byUser] = await Promise.all([
        repId ? prisma.uploadedFile.findMany({ where: { sharedWithRepId: repId }, select: { id: true } }) : [],
        prisma.fileUserShare.findMany({ where: { userId }, select: { fileId: true } }),
      ]);
      const sharedFileIds = [...new Set([...byRep.map(f => f.id), ...byUser.map(s => s.fileId)])];
      const sharedRows = sharedFileIds.length ? await prisma.sale.findMany({
        where: { uploadedFileId: { in: sharedFileIds }, isHidden: false },
        select: { item: { select: itemSelect } },
        distinct: ['itemId'],
      }) : [];
      const seen = new Set();
      if (sciCompanyIds.length > 0 || legacyCompanyIds.length > 0) {
        // له شركة (جديدة و/أو قديمة) → كتالوج شركاته من كلا المصدرين (مقيّد بالقائمة
        // البيضاء) ∪ ايتمات ملفاته المشتركة
        const [newCatalogItems, legacyCatalogItems] = await Promise.all([
          sciCompanyIds.length ? prisma.item.findMany({
            where: { scientificCompanyId: { in: sciCompanyIds }, isTemp: false },
            select: itemSelect,
          }) : [],
          legacyCompanyIds.length ? prisma.item.findMany({
            where: { companyId: { in: legacyCompanyIds }, isTemp: false },
            select: itemSelect,
          }) : [],
        ]);
        items = [...scopeCatalog([...newCatalogItems, ...legacyCatalogItems]), ...sharedRows.map(r => r.item)]
          .filter(i => i && !seen.has(i.id) && (seen.add(i.id), true))
          .sort((a, b) => a.name.localeCompare(b.name));
      } else {
        // بلا شركة (بأي من النظامين) → السلوك القديم: تعيينات ScientificRepItem ∪ الملفات المشتركة
        const repItems = repId ? await prisma.scientificRepItem.findMany({
          where: { scientificRepId: repId },
          include: { item: { select: itemSelect } },
        }) : [];
        items = [...repItems.map(ri => ri.item), ...sharedRows.map(r => r.item)]
          .filter(i => i && !seen.has(i.id) && (seen.add(i.id), true))
          .sort((a, b) => a.name.localeCompare(b.name));
      }
    } else {
      // قائمة الايتمات = كتالوج شركات المستخدم (مقيّداً بالقائمة البيضاء) ∪ الايتمات
      // التي يعمل عليها فعلاً (المملوكة/المعيّنة/المرتبطة بمندوب/من البلان). كتالوج
      // الشركة أساس، والمصادر الأخرى تُضاف كي لا يختفي أي ايتم يستعمله المستخدم (بما
      // فيها المؤقتة غير المُرقّاة للكتالوج). القائمة البيضاء تُقيّد الكتالوج فقط.
      // 1. Items owned directly by this user
      const ownedItems = await prisma.item.findMany({
        where: { ...(userId ? { userId } : {}), ...(companyId ? { companyId } : {}) },
        select: itemSelect,
      });
      // 2. Items assigned via UserItemAssignment
      const assignedRows = userId ? await prisma.userItemAssignment.findMany({
        where: { userId },
        select: { item: { select: itemSelect } },
      }) : [];
      const assignedItems = assignedRows.map(r => r.item);
      // 3. Items assigned via RepresentativeItem (linked medical rep)
      let linkedRepItems = [];
      if (userId) {
        const userRecord = await prisma.user.findUnique({ where: { id: userId }, select: { linkedRepId: true } });
        if (userRecord?.linkedRepId) {
          const riRows = await prisma.representativeItem.findMany({
            where: { representativeId: userRecord.linkedRepId },
            select: { item: { select: itemSelect } },
          });
          linkedRepItems = riRows.map(r => r.item);
        }
      }
      // 4. Items from user's monthly plan entries (PlanEntryItem)
      let planEntryItems = [];
      if (userId) {
        const plans = await prisma.monthlyPlan.findMany({
          where: { OR: [{ userId }, { assignedUserId: userId }] },
          select: { entries: { select: { targetItems: { select: { item: { select: itemSelect } } } } } },
        });
        planEntryItems = plans.flatMap(p => p.entries.flatMap(e => e.targetItems.map(i => i.item)));
      }
      // 5. Catalog items from the user's scientific companies
      let catalogItems = [];
      if (userId) {
        const userCompanies = await prisma.userCompanyAssignment.findMany({
          where: { userId },
          select: { companyId: true },
        });
        const sciCompanyIds = userCompanies.map(c => c.companyId);
        if (sciCompanyIds.length > 0) {
          catalogItems = await prisma.item.findMany({
            where: { scientificCompanyId: { in: sciCompanyIds }, isTemp: false },
            select: itemSelect,
            orderBy: { name: 'asc' },
          });
        }
      }
      // Deduplicate and sort. The item whitelist scopes BOTH the company catalog
      // AND the user's own items — so when a manager has picked specific items,
      // stale owned items left over from deleted files (owned but no longer in any
      // sale) don't leak in. Explicit assignments (UserItemAssignment / rep-link /
      // plan) are NOT filtered, so the picked items always show. Empty whitelist =
      // show everything (unchanged).
      const seen = new Set();
      items = [...scopeCatalog(catalogItems), ...scopeCatalog(ownedItems), ...assignedItems, ...linkedRepItems, ...planEntryItems].filter(i => {
        if (seen.has(i.id)) return false;
        seen.add(i.id); return true;
      }).sort((a, b) => a.name.localeCompare(b.name));
    }
    res.json({ success: true, data: items });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// GET /api/items/assigned-scope — شركات المستخدم المعيّنة وايتماته فقط (بلا الايتمات
// المؤقتة/المملوكة من ملفات الرفع التي يخلطها /api/items). المصدر: تعيينات تبويب
// «الايتمات» (UserItemAssignment) إن وُجدت، وإلا كتالوج شركاته (UserCompanyAssignment —
// تُملأ تلقائياً بكل شركات المكتب للأدوار المكتبية مثل office_hr عبر officeScope.js).
// يُستخدم لنموذج إكسل التارگت كي يحمل ايتمات المدير وأسماء شركاتها فقط.
app.get('/api/items/assigned-scope', requireAuth, async (req, res) => {
  try {
    const userId = req.user.id;
    const [companyRows, assignedRows] = await Promise.all([
      prisma.userCompanyAssignment.findMany({
        where: { userId },
        select: { company: { select: { id: true, name: true } } },
      }),
      prisma.userItemAssignment.findMany({ where: { userId }, select: { itemId: true } }),
    ]);
    const companies = companyRows.map(r => r.company).filter(Boolean);
    const itemSel = {
      id: true, name: true,
      scientificCompany: { select: { id: true, name: true } },
      company: { select: { id: true, name: true } },
    };
    const raw = assignedRows.length
      ? await prisma.item.findMany({ where: { id: { in: assignedRows.map(r => r.itemId) } }, select: itemSel })
      : companies.length
        ? await prisma.item.findMany({ where: { scientificCompanyId: { in: companies.map(c => c.id) }, isTemp: false }, select: itemSel })
        : [];
    const items = raw
      .filter(i => !i.name.includes('(مؤقت)'))
      .map(i => ({ id: i.id, name: i.name, companyName: i.scientificCompany?.name ?? i.company?.name ?? '' }))
      .sort((a, b) => a.companyName.localeCompare(b.companyName) || a.name.localeCompare(b.name));
    res.json({ success: true, data: { companies, items, source: assignedRows.length ? 'items' : 'companies' } });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// GET /api/items-by-files?fileIds=1,2,3 — items that appear in specific uploaded files
app.get('/api/items-by-files', requireAuth, async (req, res) => {
  try {
    const fileIds = String(req.query.fileIds || '').split(',').map(Number).filter(n => n > 0);
    if (fileIds.length === 0) return res.json({ success: true, data: [] });
    const rows = await prisma.sale.findMany({
      where: { uploadedFileId: { in: fileIds }, isHidden: false },
      select: { item: { select: { id: true, name: true } } },
      distinct: ['itemId'],
    });
    const items = rows.map(r => r.item).sort((a, b) => a.name.localeCompare(b.name));
    res.json({ success: true, data: items });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

app.post('/api/items', async (req, res) => {
  try {
    const userId = req.user?.id ?? null;
    const { name, scientificName, dosage, form, price, scientificMessage, companyId } = req.body;
    if (!name || !String(name).trim()) return res.status(400).json({ error: 'name required' });
    const trimmed = String(name).trim();
    const itemSelect = { id: true, name: true, scientificName: true, dosage: true, form: true, price: true, scientificMessage: true, imageUrl: true, companyId: true, company: { select: { id: true, name: true } } };
    const item = await prisma.item.upsert({
      where:  { name_userId: { name: trimmed, userId } },
      update: {
        ...(scientificName    != null ? { scientificName:    scientificName?.trim()    || null } : {}),
        ...(dosage            != null ? { dosage:            dosage?.trim()            || null } : {}),
        ...(form              != null ? { form:              form?.trim()              || null } : {}),
        ...(price             != null ? { price:             price !== '' ? parseFloat(price) : null } : {}),
        ...(scientificMessage != null ? { scientificMessage: scientificMessage?.trim() || null } : {}),
        ...(companyId         != null ? { companyId:         companyId ? parseInt(companyId) : null } : {}),
      },
      create: {
        name: trimmed,
        userId,
        scientificName:    scientificName?.trim()    || null,
        dosage:            dosage?.trim()            || null,
        form:              form?.trim()              || null,
        price:             price != null && price !== '' ? parseFloat(price) : null,
        scientificMessage: scientificMessage?.trim() || null,
        ...(companyId ? { companyId: parseInt(companyId) } : {}),
      },
      select: itemSelect,
    });
    res.status(201).json({ success: true, data: item });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

app.patch('/api/items/:id', async (req, res) => {
  try {
    const id     = parseInt(req.params.id);
    const userId = req.user?.id ?? null;
    if (isNaN(id)) return res.status(400).json({ error: 'معرّف غير صالح' });
    // اسم الايتم مقفل لكل المستخدمين — يُحدَّد مرة واحدة عند الإضافة فقط ولا
    // يُغيَّر بعدها (حتى لو وصل ضمن الطلب، كطلب من نسخة واجهة قديمة)، فلا
    // يُقرأ من req.body إطلاقاً هنا. بقية الحقول تبقى قابلة للتعديل.
    const { scientificName, dosage, form, price, scientificMessage, companyName } = req.body;
    // Handle company: find by name+user or create
    let companyIdUpdate = {};
    if (companyName != null) {
      const trimmed = String(companyName).trim();
      if (trimmed) {
        const company = await prisma.company.upsert({
          where: { name_userId: { name: trimmed, userId: userId ?? 0 } },
          update: {},
          create: { name: trimmed, userId: userId ?? null },
        });
        companyIdUpdate = { companyId: company.id };
      } else {
        companyIdUpdate = { companyId: null };
      }
    }
    const updated = await prisma.item.update({
      where: { id },
      data: {
        ...(scientificName    != null ? { scientificName: scientificName?.trim() || null } : {}),
        ...(dosage            != null ? { dosage: dosage?.trim() || null }                 : {}),
        ...(form              != null ? { form: form?.trim() || null }                     : {}),
        ...(price             != null ? { price: price !== '' ? parseFloat(price) : null } : {}),
        ...(scientificMessage != null ? { scientificMessage: scientificMessage?.trim() || null } : {}),
        ...companyIdUpdate,
      },
      select: { id: true, name: true, scientificName: true, dosage: true, form: true, price: true, scientificMessage: true, imageUrl: true, companyId: true, company: { select: { id: true, name: true } } },
    });
    res.json({ success: true, data: updated });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// حذف الايتم مُعطَّل لكل المستخدمين — كان يُخاطر بفقدان مبيعات/زيارات مرتبطة
// بلا رجعة. منطق الحذف السابق (عدّ البيانات المرتبطة + حذف قسري) محفوظ في
// تاريخ git لو استُرجعت الميزة لاحقاً.
app.delete('/api/items/:id', (req, res) => {
  res.status(403).json({ error: 'حذف الايتمات مُعطَّل حالياً' });
});

// دمج الايتمات اليدوي مُعطَّل لكل المستخدمين — منطق الدمج (mergeItemInto) محفوظ
// في تاريخ git لو استُرجعت الميزة لاحقاً. (لا علاقة له بـ/api/dedup-names —
// ذاك مسار منفصل يستخدمه رفع الملفات ويبقى فعّالاً.)
app.post('/api/items/:sourceId/merge', requireAuth, (req, res) => {
  res.status(403).json({ error: 'دمج الايتمات مُعطَّل حالياً' });
});

// POST /api/items/:id/image — upload item image
app.post('/api/items/:id/image', requireAuth, imageUpload.single('image'), async (req, res) => {
  try {
    const id = parseInt(req.params.id);
    if (isNaN(id)) return res.status(400).json({ error: 'معرّف غير صالح' });
    if (!req.file) return res.status(400).json({ error: 'لا يوجد ملف صورة' });
    // Delete old image if exists
    const old = await prisma.item.findUnique({ where: { id }, select: { imageUrl: true } });
    if (old?.imageUrl) {
      const oldPath = path.join(__serverDir, old.imageUrl);
      if (fs.existsSync(oldPath)) fs.unlinkSync(oldPath);
    }
    const imageUrl = `/uploads/items/${req.file.filename}`;
    await prisma.item.update({ where: { id }, data: { imageUrl } });
    res.json({ success: true, imageUrl });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// DELETE /api/items/:id/image — remove item image
app.delete('/api/items/:id/image', requireAuth, async (req, res) => {
  try {
    const id = parseInt(req.params.id);
    if (isNaN(id)) return res.status(400).json({ error: 'معرّف غير صالح' });
    const item = await prisma.item.findUnique({ where: { id }, select: { imageUrl: true } });
    if (item?.imageUrl) {
      const filePath = path.join(__serverDir, item.imageUrl);
      if (fs.existsSync(filePath)) fs.unlinkSync(filePath);
      await prisma.item.update({ where: { id }, data: { imageUrl: null } });
    }
    res.json({ success: true });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// POST /api/items/import-excel — bulk import from xlsx
app.post('/api/items/import-excel', upload.single('file'), async (req, res) => {
  try {
    const userId = req.user?.id ?? null;
    if (!req.file) return res.status(400).json({ error: 'لا يوجد ملف' });

    const buf      = fs.readFileSync(req.file.path);
    fs.unlinkSync(req.file.path);
    const wb       = XLSX.read(buf, { type: 'buffer' });
    const sheet    = wb.Sheets[wb.SheetNames[0]];
    const rows     = XLSX.utils.sheet_to_json(sheet, { defval: '' });

    if (!rows.length) return res.status(400).json({ error: 'الملف فارغ أو لا يحتوي بيانات' });

    // Normalize column names (accept Arabic or English headers)
    const normalize = s => String(s ?? '').trim().toLowerCase().replace(/\s+/g, '_');
    const COL_MAP = {
      name:              ['name','اسم_الايتم','الاسم','الايتم','اسم'],
      scientificName:    ['scientificname','scientific_name','الاسم_العلمي','اسم_علمي'],
      dosage:            ['dosage','الجرعة','جرعة'],
      form:              ['form','الشكل','الشكل_الدوائي'],
      price:             ['price','السعر','سعر'],
      scientificMessage: ['scientificmessage','scientific_message','scientific_msg','المسج_العلمي','المسج','ملاحظات','notes'],
      companyName:       ['company','companyname','company_name','الشركة','اسم_الشركة'],
    };

    const mapRow = (raw) => {
      const out = {};
      const keys = Object.keys(raw);
      for (const [field, aliases] of Object.entries(COL_MAP)) {
        const found = keys.find(k => aliases.includes(normalize(k)));
        out[field] = found != null ? String(raw[found]).trim() : '';
      }
      return out;
    };

    let inserted = 0, skipped = 0, errors = [];

    for (const raw of rows) {
      const r = mapRow(raw);
      if (!r.name) { skipped++; continue; }
      try {
        // Optionally resolve company
        let companyId = null;
        if (r.companyName) {
          const co = await prisma.company.findFirst({ where: { name: r.companyName, ...(userId ? { userId } : {}) } });
          if (co) companyId = co.id;
        }
        await prisma.item.upsert({
          where: { name_userId: { name: r.name, userId } },
          create: {
            name: r.name, userId,
            scientificName:    r.scientificName    || null,
            dosage:            r.dosage            || null,
            form:              r.form              || null,
            price:             r.price !== '' ? parseFloat(r.price) || null : null,
            scientificMessage: r.scientificMessage || null,
            ...(companyId ? { companyId } : {}),
          },
          update: {
            scientificName:    r.scientificName    || null,
            dosage:            r.dosage            || null,
            form:              r.form              || null,
            price:             r.price !== '' ? parseFloat(r.price) || null : null,
            scientificMessage: r.scientificMessage || null,
            ...(companyId ? { companyId } : {}),
          },
        });
        inserted++;
      } catch (e) { errors.push(`${r.name}: ${e.message}`); }
    }

    res.json({ success: true, inserted, skipped, errors });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

app.get('/api/companies', async (req, res) => {
  try {
    const userId = req.user?.id ?? null;
    // User-scoped companies
    const companies = await prisma.company.findMany({
      where: userId ? { userId } : {},
      orderBy: { name: 'asc' },
      select: {
        id: true, name: true,
        items: { select: { id: true, name: true }, orderBy: { name: 'asc' } },
      },
    });
    // Scientific companies the user belongs to (via UserCompanyAssignment)
    let sciCompanies = [];
    if (userId) {
      const assignments = await prisma.userCompanyAssignment.findMany({
        where: { userId },
        select: { company: { select: { id: true, name: true } } },
      });
      sciCompanies = assignments.map(a => ({ ...a.company, _isSci: true, items: [] }));
    }
    // Merge, sci companies first; deduplicate by name
    const seen = new Set();
    const merged = [
      ...sciCompanies.map(c => ({ id: c.id, name: c.name, isSci: true, items: [] })),
      ...companies.map(c => ({ id: c.id, name: c.name, isSci: false, items: c.items })),
    ].filter(c => {
      if (seen.has(c.name)) return false;
      seen.add(c.name); return true;
    });
    res.json({ success: true, data: merged });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

app.delete('/api/companies/:id', async (req, res) => {
  const id = parseInt(req.params.id);
  if (isNaN(id)) return res.status(400).json({ error: 'معرّف غير صالح' });
  try {
    const userId = req.user?.id ?? null;
    const co = await prisma.company.findFirst({ where: { id, ...(userId ? { userId } : {}) } });
    if (!co) return res.status(404).json({ error: 'الشركة غير موجودة' });
    // Un-link items first, then delete scientific rep relations, then delete
    await prisma.$transaction([
      prisma.item.updateMany({ where: { companyId: id }, data: { companyId: null } }),
      prisma.scientificRepCompany.deleteMany({ where: { companyId: id } }),
      prisma.company.delete({ where: { id } }),
    ]);
    res.json({ success: true });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// ── Uploaded files list ──────────────────────────────────────
app.get('/api/files', async (req, res) => {
  try {
    const userId  = req.user?.id ?? null;
    const context = req.query.context ?? null; // 'filter_page' → show only filter files; 'pharmacy_net' → show only pharmacy_net files; else → hide both
    const typeFilter =
      context === 'filter_page'  ? { fileType: 'filter_page' } :
      context === 'pharmacy_net' ? { fileType: 'pharmacy_net' } :
      { NOT: { fileType: { in: ['filter_page', 'pharmacy_net'] } } };

    // If the current user is linked to a scientific rep, also include files shared with that rep
    let linkedRepId = null;
    if (userId) {
      const userRow = await prisma.user.findUnique({ where: { id: userId }, select: { linkedRepId: true } });
      linkedRepId = userRow?.linkedRepId ?? null;
    }

    let whereClause;
    if (userId) {
      // pharmacy_net files are private by default — إلا ما عُمِّم من حساب موظف
      // المكتب تلقائياً (FileUserShare)، وهي المشاركة الوحيدة الممكنة أصلاً هنا
      // بما أن هذه الملفات لا تُعرَض في مودال المشاركة اليدوي إطلاقاً.
      if (context === 'pharmacy_net') {
        whereClause = { OR: [{ userId, ...typeFilter }, { fileShares: { some: { userId } }, ...typeFilter }] };
      } else {
        const orClauses = [{ userId, ...typeFilter }];
        if (linkedRepId) orClauses.push({ sharedWithRepId: linkedRepId, ...typeFilter });
        // Files shared with this user via the junction table
        orClauses.push({ fileShares: { some: { userId } }, ...typeFilter });
        whereClause = { OR: orClauses };
      }
    } else {
      whereClause = { ...typeFilter };
    }

    const files = await prisma.uploadedFile.findMany({
      where: whereClause,
      orderBy: { uploadedAt: 'desc' },
      select: {
        id: true, originalName: true, rowCount: true, uploadedAt: true, uploadedBy: true, fileType: true,
        sourceSystem: true, // 'mercato' → شارة تمييز في قائمة الملفات
        isCumulative: true, // ملف تراكمي (تنصهر فيه رفعات كل الأشهر) → شارة + لوحة الرفعات
        mergeGroup: true,   // لاحقة '|condition' = ملف اللكوديشن (يُعرض ملتصقاً بملف ميركاتو)
        currencyMode: true, exchangeRate: true, detectedCurrency: true,
        userId: true,
        sharedWithRepId: true,
        sharedWithRep: { select: { id: true, name: true } },
        fileShares: { select: { userId: true, user: { select: { id: true, displayName: true, username: true } } } },
        _count: { select: { sales: true, columnFilters: true, mergeBatches: true } },
      },
    });
    res.json({ success: true, data: files });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// ── Share a file with a specific scientific rep ───────────────
// POST /api/files/:id/share-with-rep  body: { repId: number | null }
app.post('/api/files/:id/share-with-rep', requireAuth, async (req, res) => {
  try {
    const fileId = parseInt(req.params.id);
    const repId  = req.body.repId != null ? parseInt(req.body.repId) : null;
    const userId = req.user?.id ?? null;

    // Only allow manager-level roles to share files
    const ALLOWED = new Set(['admin', 'manager', 'company_manager', 'team_leader', 'supervisor', 'product_manager', 'office_manager', 'commercial_supervisor', 'commercial_team_leader']);
    if (!ALLOWED.has(req.user?.role)) {
      return res.status(403).json({ error: 'غير مصرح' });
    }

    // Verify the file belongs to this user
    const file = await prisma.uploadedFile.findFirst({ where: { id: fileId, userId } });
    if (!file) return res.status(404).json({ error: 'الملف غير موجود أو لا تملك صلاحية تعديله' });

    // Verify rep exists (if repId provided)
    if (repId !== null) {
      const rep = await prisma.scientificRepresentative.findFirst({ where: { id: repId, userId } });
      if (!rep) return res.status(404).json({ error: 'المندوب غير موجود' });
    }

    const updated = await prisma.uploadedFile.update({
      where: { id: fileId },
      data:  { sharedWithRepId: repId },
      select: { id: true, sharedWithRepId: true, sharedWithRep: { select: { id: true, name: true } } },
    });
    res.json({ success: true, data: updated });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// ════════════════════════════════════════════════════════════
// User-based file sharing (by area assignments from SA panel)
// ════════════════════════════════════════════════════════════

// ════════════════════════════════════════════════════════════════════════════
// الملف التراكمي — دمج الملفات القائمة، وقراءة/تراجع الرفعات داخل الملف
// ════════════════════════════════════════════════════════════════════════════

// GET /api/files/merge-preview
// مجموعات الدمج المقترحة لحساب الطالب: لكل (مصدر × عملة) الملفات التي ستنصهر
// في ملف واحد. قراءة فقط — لا تُغيّر شيئاً.
app.get('/api/files/merge-preview', requireAuth, async (req, res) => {
  try {
    const groups = await previewMergeGroups(req.user?.id ?? null);
    res.json({ success: true, data: groups });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// POST /api/files/merge   body: { fileIds: number[] }
// ينفّذ الدمج فعلياً: ينقل صفوف الملفات إلى ملف تراكمي واحد، يحذف المكرر بينها،
// يورّث المشاركات، ثم يحذف الملفات المصدر (صارت فارغة). المالك فقط.
app.post('/api/files/merge', requireAuth, async (req, res) => {
  try {
    const result = await mergeExistingFiles({
      userId:  req.user?.id ?? null,
      fileIds: Array.isArray(req.body?.fileIds) ? req.body.fileIds : [],
    });
    scheduleYazenMatchForUser(req.user?.id);
    res.json({ success: true, data: result });
  } catch (err) { res.status(400).json({ error: err.message }); }
});

// GET /api/files/:id/batches — الرفعات التي انصهرت داخل ملف تراكمي.
// هذا ما يجعل الملف الواحد الكبير مقروءاً: «شنو بالضبط موجود جوّاه؟».
app.get('/api/files/:id/batches', requireAuth, async (req, res) => {
  const id = parseInt(req.params.id);
  if (isNaN(id)) return res.status(400).json({ error: 'معرّف غير صالح' });
  try {
    const userId = req.user?.id ?? null;
    const file = await prisma.uploadedFile.findFirst({
      where: { id, OR: [{ userId }, { fileShares: { some: { userId } } }] },
      select: { id: true, isCumulative: true, filename: true, uploadedBy: true, fileType: true },
    });
    if (!file) return res.status(404).json({ error: 'الملف غير موجود أو لا تملك صلاحية عليه' });
    // الملف الأول (المُرقّى إلى حاوية) لا سجل رفعة له — يُنشأ هنا مرة واحدة.
    await ensureLegacyBatch(file);
    const [batches, ranges, liveCounts, overall] = await Promise.all([
      prisma.fileMergeBatch.findMany({ where: { fileId: id }, orderBy: { uploadedAt: 'desc' } }),
      batchDateRanges(id),
      prisma.sale.groupBy({ by: ['mergeBatchId'], where: { uploadedFileId: id }, _count: { _all: true } }),
      // أول/آخر طلبية في الملف كما تراه التقارير (الموقوف والمفلتر مستثنى).
      prisma.sale.aggregate({
        where: { uploadedFileId: id, isHidden: false, saleDate: { gte: UNDATED_CUTOFF } },
        _min: { saleDate: true }, _max: { saleDate: true },
      }),
    ]);
    const countOf = new Map(liveCounts.map(c => [c.mergeBatchId, c._count._all]));
    // ايتمات كل رفعة (كمية/قيمة صافية: الإرجاع بالسالب) — الواجهة تجمع الرفعات اليومية
    // تحت شهرها وتؤشّر الايتمات التي حملتها كل رفعة (خصوصاً آخرها).
    const itemRows = await prisma.sale.groupBy({
      by: ['mergeBatchId', 'itemId', 'recordType'],
      where: { uploadedFileId: id, mergeBatchId: { not: null } },
      _sum: { quantity: true, totalValue: true },
    });
    const itemNames = new Map((await prisma.item.findMany({
      where: { id: { in: [...new Set(itemRows.map(r => r.itemId))] } }, select: { id: true, name: true },
    })).map(i => [i.id, i.name]));
    const itemsOf = new Map();
    for (const r of itemRows) {
      const sign = String(r.recordType || '').toLowerCase() === 'return' ? -1 : 1;
      if (!itemsOf.has(r.mergeBatchId)) itemsOf.set(r.mergeBatchId, new Map());
      const m = itemsOf.get(r.mergeBatchId);
      const o = m.get(r.itemId) || { itemId: r.itemId, name: itemNames.get(r.itemId) || '—', qty: 0, value: 0 };
      o.qty += sign * (r._sum.quantity || 0); o.value += sign * (r._sum.totalValue || 0);
      m.set(r.itemId, o);
    }
    const data = batches.map(b => ({
      ...b,
      items: [...(itemsOf.get(b.id)?.values() || [])].sort((a, z) => z.value - a.value),
      ownedRows: countOf.get(b.id) || 0,
      firstDate: ranges.get(b.id)?.firstDate ?? null,
      lastDate:  ranges.get(b.id)?.lastDate ?? null,
    }));
    res.json({
      success: true,
      data,
      summary: {
        total:     batches.length,
        active:    batches.filter(b => b.isActive).length,
        firstDate: overall._min.saleDate,
        lastDate:  overall._max.saleDate,
      },
    });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// ── ملف الكوديشن: عرض «شيت لكل مندوب» + تصديره إكسل ──────────────
// GET /api/files/:id/condition-view?month=YYYY-MM
// GET /api/files/:id/condition-export?month=YYYY-MM
/** مكتب ملف اللكوديشن (مكتب مالكه — الملف مشترك للمكتب)، وإلا مكتب المُشاهِد. */
async function conditionOfficeId(ownerId, viewerId) {
  for (const uid of [ownerId, viewerId]) {
    if (uid == null) continue;
    const u = await prisma.user.findUnique({ where: { id: uid }, select: { officeId: true } });
    if (u?.officeId != null) return u.officeId;
  }
  return null;
}
async function findReadableFile(id, userId) {
  return prisma.uploadedFile.findFirst({
    where: { id, OR: [{ userId }, { fileShares: { some: { userId } } }] },
    select: { id: true, originalName: true, mergeGroup: true, userId: true },
  });
}
/** يبني ردّ condition-view كاملاً (2–5 ثوانٍ على الخادم). */
async function buildConditionView(id, user, monthParam) {
  const file = await findReadableFile(id, user?.id ?? null);
  if (!file) { const e = new Error('الملف غير موجود أو لا تملك صلاحية عليه'); e.status = 404; throw e; }
  // توقيت كل مرحلة — يُسجَّل حين يبطؤ الطلب (تشخيص بطء فتح الملف، 2026-11-17).
  const t0 = Date.now(); let tPrev = t0; const stages = [];
  const lap = (name) => { const t = Date.now(); stages.push(`${name}=${t - tPrev}`); tPrev = t; };
  // طلبيات الترانزيت من ملفات المكتب المفعّلة للمُشاهِد (lib/transitOrders.js).
  const transit = await transitSourceFiles(user?.id ?? null);
  const months = await listSalesMonths(prisma, [id, ...transit.officeFileIds], 'sale');
  lap('months');
  // month=latest (الافتراضي في الواجهة) ← آخر شهر فيه بيانات.
  const month = monthParam === 'latest' ? (months.latest || 'all') : (monthParam || null);
  const all = await attachMarketerReportRows(await loadConditionSheets(id, { month, transit }), { fileId: id, month, transit, viewerId: user?.id ?? null });
  lap('sheets+transit');
  // صفوف محسوبة أيضاً في إكسل ميركاتو (صورة فاتورة طلبية جهّزها ميركاتو) — تنبيه فقط.
  await flagConditionRowsInMercato(all, file.userId).catch(e => console.error('[condition] فحص ميركاتو:', e?.message));
  lap('mercato');
  // صف بوت/فاتورة يشبه طلبية ترانزيت من ملف المكتب (نفس الصيدلية/المذخر/الايتم/الكمية، تاريخ قريب).
  try { flagConditionTransitDups(all); } catch (e) { console.error('[condition] فحص الترانزيت:', e?.message); }
  // نفس الطلبية محفوظة مرتين داخل الملف (نفس الصيدلية/الايتم/الكمية خلال 3 أيام) — تنبيه فقط.
  try { flagConditionSelfDups(all); } catch (e) { console.error('[condition] فحص التكرار الداخلي:', e?.message); }
  const repKinds = await attachConditionTeams(all, await conditionOfficeId(file.userId, user?.id));
  lap('teams');
  const sheets = await scopeSheetsToRoster(all, user);
  const companySheet = await buildCompanySheet(all, sheets, user);
  const canEdit = await canEditConditionFile(id, user);
  lap('roster');
  if (Date.now() - t0 > 1000) console.log(`[condition-view] #${id} ${month} ${Date.now() - t0}ms — ${stages.join(' ')}`);
  return { file, sheets, companySheet, months, month: month || 'all', canEdit, repKinds };
}

// ── مخبأ condition-view على الخادم (2026-11-20، طلب صاحب المشروع: «من أول فتحة بدون انتظار»).
// المفتاح = المستخدم + الملف + الشهر (لا التوكن، فيبقى بعد إعادة الدخول). بعد أي كتابة
// تُعرض النسخة السابقة فوراً ويُعاد الحساب بالخلفية؛ ومؤقّت يحدّث مسبقاً كل ما فُتح خلال
// آخر 3 أيام، وقائمته تُحفظ في ملف فيُسخَّن المخبأ بعد كل إعادة تشغيل/نشر. fresh=1 (الجلب
// بعد تعديل خانة) يحسب فوراً كي لا يرى المستخدم قيمته القديمة.
const condViewCache = new Map(); // key -> { user, id, month, ver, at, used, data, pending }
const COND_KEEP_MS = 3 * 24 * 60 * 60 * 1000;
const COND_WARM_FILE = path.join(process.cwd(), 'data', 'condition-view-warm.json');
const condKey = (uid, id, month) => `${uid}|${id}|${month}`;
function saveCondWarmList() {
  try {
    const list = [...condViewCache.values()].filter(e => Date.now() - e.used < COND_KEEP_MS)
      .map(e => ({ user: e.user, id: e.id, month: e.month, used: e.used }));
    fs.mkdirSync(path.dirname(COND_WARM_FILE), { recursive: true });
    fs.writeFileSync(COND_WARM_FILE, JSON.stringify(list));
  } catch (e) { console.error('[condition-cache] save:', e?.message); }
}
function refreshCondView(entry) {
  if (entry.pending) return entry.pending;
  const ver = getDataVersion();
  entry.pending = buildConditionView(entry.id, entry.user, entry.month)
    .then(data => { entry.data = data; entry.ver = ver; entry.at = Date.now(); return data; })
    .finally(() => { entry.pending = null; });
  return entry.pending;
}
/** عرض الملف من المخبأ (أو محسوباً) — مشترك بين condition-view و«الطلبيات المكررة». */
async function getCondView(user, id, month, fresh) {
  const key = condKey(user?.id ?? 0, id, month);
  let entry = condViewCache.get(key);
  const isNew = !entry;
  if (!entry) { entry = { user, id, month, ver: -1, at: 0, used: 0, data: null, pending: null }; condViewCache.set(key, entry); }
  entry.user = user; entry.used = Date.now();
  if (isNew) saveCondWarmList();
  const stale = !entry.data || entry.ver !== getDataVersion() || Date.now() - entry.at > 10 * 60 * 1000;
  if (entry.data && (!stale || !fresh)) {
    if (stale) refreshCondView(entry).catch(e => console.error('[condition-cache] refresh:', e?.message));
    return { data: entry.data, tag: stale ? 'stale' : 'hit' };
  }
  // حساب جارٍ بدأ قبل تعديل المستخدم يحمل القيمة القديمة: يُنتظر ثم يُعاد مرة واحدة.
  const joined = fresh && !!entry.pending;
  let data = await refreshCondView(entry);
  if (joined && entry.ver !== getDataVersion()) data = await refreshCondView(entry);
  return { data, tag: 'fresh' };
}
app.get('/api/files/:id/condition-view', requireAuth, async (req, res) => {
  const id = parseInt(req.params.id);
  if (isNaN(id)) return res.status(400).json({ error: 'معرّف غير صالح' });
  try {
    const { data, tag } = await getCondView(req.user, id, String(req.query.month || 'all'), req.query.fresh === '1');
    res.set('X-Cond-Cache', tag);
    res.json({ success: true, data });
  } catch (err) { res.status(err.status || 500).json({ error: err.message }); }
});
/** الممسوح في شهر العرض، مع تعليم ما لم يعد محسوباً بعد إلغاء ترانزيت العلميين. فشل التعليم لا يُخفي القائمة. */
async function listLostDeletions(id, data, user) {
  const deleted = await listDeletions(id, data.month);
  try {
    const { officeFileIds } = await transitSourceFiles(user?.id ?? null);
    return await markLostToTransit(deleted, { officeFileIds, alive: [...data.sheets, ...(data.companySheet ? [data.companySheet] : [])].flatMap(s => s.rows) });
  } catch (e) { console.error('[dup-review] lost:', e?.message); return deleted; }
}
// ── «الطلبيات المكررة» (lib/duplicateReview.js): قائمة المشتبه بها + قرار مسح/إبقاء ──
app.get('/api/files/:id/duplicates', requireAuth, async (req, res) => {
  const id = parseInt(req.params.id);
  if (isNaN(id)) return res.status(400).json({ error: 'معرّف غير صالح' });
  try {
    const { data, tag } = await getCondView(req.user, id, String(req.query.month || 'latest'), req.query.fresh === '1');
    const stale = tag === 'stale';
    const built = buildDuplicateReview(data);
    const review = stale ? await refreshReview(built) : built;
    const [cases, deleted] = data.canEdit ? await Promise.all([attachPriorDeletions(review.cases).then(cs => attachOrigins(cs).catch(e => { console.error('[dup-review] origins:', e?.message); return cs; })).then(cs => attachAddedBy(cs).catch(e => { console.error('[dup-review] addedBy:', e?.message); return cs; })), listLostDeletions(id, data, req.user)])
      .catch(e => { console.error('[dup-review] deletions:', e?.message); return [review.cases, []]; }) : [review.cases, []];
    const yazenTransit = data.canEdit ? await transitSourceFiles(req.user?.id ?? null).then(t => listTransitInYazen(t.lookupFileIds, data.month))
      .catch(e => { console.error('[dup-review] yazen transit:', e?.message); return []; }) : [];
    res.json({ success: true, data: { ...review, cases, deleted, yazenTransit, stale, month: data.month, months: data.months?.months ?? [], canEdit: data.canEdit } });
  } catch (err) { res.status(err.status || 500).json({ error: err.message }); }
});
// ── «محافظة مختلفة» (orders/province-check.js): طلبية كروب محفوظة على محافظة/مندوب غير محافظته ──
app.get('/api/files/:id/province-check', requireAuth, async (req, res) => {
  const id = parseInt(req.params.id);
  if (isNaN(id)) return res.status(400).json({ error: 'معرّف غير صالح' });
  try {
    if (!(await canEditConditionFile(id, req.user))) return res.status(403).json({ error: 'لا تملك تعديل ملف اللكوديشن هذا' });
    res.json({ success: true, data: await listProvinceMismatches(id, String(req.query.month || 'all')) });
  } catch (err) { console.error('[province-check]', err?.message); res.status(err.status || 500).json({ error: err.message }); }
});
app.post('/api/files/:id/province-check/resolve', requireAuth, async (req, res) => {
  const fileId = parseInt(req.params.id);
  if (isNaN(fileId)) return res.status(400).json({ error: 'معرّف غير صالح' });
  try {
    if (!(await canEditConditionFile(fileId, req.user))) return res.status(403).json({ error: 'لا تملك تعديل ملف اللكوديشن هذا' });
    const { action, lines } = req.body || {};
    res.json({ success: true, data: await resolveProvinceMismatch({ fileId, user: req.user, action, lines }) });
  } catch (err) { res.status(err.status || err.statusCode || 500).json({ error: err.message }); }
});
app.post('/api/files/:id/duplicates/resolve', requireAuth, async (req, res) => {
  const fileId = parseInt(req.params.id);
  if (isNaN(fileId)) return res.status(400).json({ error: 'معرّف غير صالح' });
  try {
    if (!(await canEditConditionFile(fileId, req.user))) return res.status(403).json({ error: 'لا تملك تعديل ملف اللكوديشن هذا' });
    const { action, pairs } = req.body || {};
    let data;
    if (action === 'restore') data = await restoreDeletion({ fileId, id: req.body.deletionId });
    else if (action === 'restoreMany') data = await restoreDeletions({ fileId, ids: req.body.deletionIds });
    else if (action === 'delete') data = await deleteDuplicateRows({ fileId, pairs, user: req.user });
    else if (['keep', 'shared', 'undo'].includes(action)) data = await setDuplicateKeep({ fileId, pairs, user: req.user, keep: action !== 'undo', shared: action === 'shared' });
    else return res.status(400).json({ error: 'إجراء غير معروف' });
    res.json({ success: true, data });
  } catch (err) { res.status(err.status || err.statusCode || 500).json({ error: err.message }); }
});
setTimeout(() => {
  importDeletionsFromLog().then(n => n && console.log(`[dup-review] imported ${n} old deletions from log`))
    .catch(e => console.error('[dup-review] import:', e?.message));
}, 15 * 1000);
// تسخين: بعد الإقلاع بـ20 ثانية ثم كل دقيقتين — واحداً واحداً (السيرفر بمعالج واحد).
async function warmCondViews() {
  for (const e of [...condViewCache.values()]) {
    if (Date.now() - e.used > COND_KEEP_MS) { condViewCache.delete(condKey(e.user?.id ?? 0, e.id, e.month)); continue; }
    if (e.data && e.ver === getDataVersion() && Date.now() - e.at < 10 * 60 * 1000) continue;
    try { await refreshCondView(e); } catch (err) { console.error('[condition-cache] warm:', err?.message); }
  }
}
setTimeout(() => {
  try {
    const list = JSON.parse(fs.readFileSync(COND_WARM_FILE, 'utf8'));
    for (const w of list) {
      if (!w?.user?.id || Date.now() - w.used > COND_KEEP_MS) continue;
      const k = condKey(w.user.id, w.id, w.month);
      if (!condViewCache.has(k)) condViewCache.set(k, { user: w.user, id: w.id, month: w.month, ver: -1, at: 0, used: w.used, data: null, pending: null });
    }
  } catch { /* لا قائمة بعد */ }
  warmCondViews();
  setInterval(warmCondViews, 2 * 60 * 1000);
}, 20 * 1000);
// PATCH/DELETE /api/files/:id/condition-rows/:saleId — تعديل/حذف صف (المالك فقط)
app.patch('/api/files/:id/condition-rows/:saleId', requireAuth, async (req, res) => {
  try {
    const out = await updateConditionRow({ fileId: parseInt(req.params.id), saleId: parseInt(req.params.saleId), user: req.user, fields: req.body || {} });
    res.json({ success: true, data: out });
  } catch (err) { res.status(err.statusCode || err.status || 500).json({ error: err.message }); }
});
app.delete('/api/files/:id/condition-rows/:saleId', requireAuth, async (req, res) => {
  try {
    const out = await deleteConditionRow({ fileId: parseInt(req.params.id), saleId: parseInt(req.params.saleId), user: req.user });
    res.json({ success: true, data: out });
  } catch (err) { res.status(err.statusCode || err.status || 500).json({ error: err.message }); }
});
app.get('/api/files/:id/condition-export', requireAuth, async (req, res) => {
  const id = parseInt(req.params.id);
  if (isNaN(id)) return res.status(400).json({ error: 'معرّف غير صالح' });
  try {
    const file = await findReadableFile(id, req.user?.id ?? null);
    if (!file) return res.status(404).json({ error: 'الملف غير موجود أو لا تملك صلاحية عليه' });
    const transit = await transitSourceFiles(req.user?.id ?? null);
    let month = req.query.month || null;
    if (month === 'latest') month = (await listSalesMonths(prisma, [id, ...transit.officeFileIds], 'sale')).latest || 'all';
    // ?scope=baghdad|provinces — زرّا «بغداد / المحافظات» في العرض.
    const scope = req.query.scope || null;
    // ?team= — زر الشركة/المسوقين في العرض (نفس filterConditionByTeam).
    const team = String(req.query.team || '').trim() || null;
    const all = await attachMarketerReportRows(await loadConditionSheets(id, { month, transit }), { fileId: id, month, transit, viewerId: req.user?.id ?? null });
    await attachConditionTeams(all, await conditionOfficeId(file.userId, req.user?.id));
    const scopedSheets = filterSheetsByProvince(await scopeSheetsToRoster(all, req.user), scope);
    const [scopedCompany] = filterSheetsByProvince([await buildCompanySheet(all, scopedSheets, req.user)], scope);
    const { sheets, companySheet } = filterConditionByTeam(scopedSheets, scopedCompany, team);
    const scopeLabel = scope === 'baghdad' ? ' — بغداد' : scope === 'provinces' ? ' — المحافظات' : '';
    const title = `${file.originalName}${month && month !== 'all' ? ` — ${month}` : ''}${scopeLabel}${team ? ` — ${team}` : ''}`;
    const buf = buildConditionWorkbook(sheets, { title, companySheet });
    const name = `اللكوديشن${month && month !== 'all' ? `_${month}` : ''}.xlsx`;
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', `attachment; filename="condition.xlsx"; filename*=UTF-8''${encodeURIComponent(name)}`);
    res.send(buf);
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// PATCH /api/files/:id/batches/:batchId — { active: boolean } إيقاف/تفعيل رفعة.
// الموقوفة تختفي من كل التقارير كأنها لم تُرفع (صفوفها تُخفى لا تُحذف)، وما
// تحمله رفعة أخرى فعّالة يبقى ظاهراً عبرها. المالك فقط.
app.patch('/api/files/:id/batches/:batchId', requireAuth, async (req, res) => {
  const id      = parseInt(req.params.id);
  const batchId = parseInt(req.params.batchId);
  if (isNaN(id) || isNaN(batchId)) return res.status(400).json({ error: 'معرّف غير صالح' });
  if (typeof req.body?.active !== 'boolean') return res.status(400).json({ error: 'حدّد active' });
  try {
    const file = await prisma.uploadedFile.findFirst({ where: { id, userId: req.user?.id ?? null }, select: { id: true } });
    if (!file) return res.status(403).json({ error: 'ليس لديك صلاحية التعديل على هذا الملف' });
    const result = req.body.active
      ? await reactivateBatch({ fileId: id, batchId })
      : await releaseBatch({ fileId: id, batchId, mode: 'deactivate' });
    // صفوف ظهرت من جديد قد تكون مستبعدة بفلتر عمود — يُعاد تطبيقه.
    if (req.body.active) await resyncHiddenRows(id);
    scheduleYazenMatchForFiles([id]);
    res.json({ success: true, data: result });
  } catch (err) { res.status(err.status || 500).json({ error: err.message }); }
});

// GET /api/files/:id/audit — تدقيق التكرار داخل ملف تراكمي (معاينة، لا تكتب شيئاً).
// لكل شهر: المبيع قبل/بعد إزالة المكرر بين الرفعات، ولكل رفعة ما تكرّر منها.
// راجع server/lib/cumulativeAudit.js لسبب الخلل (بصمة v1 كانت تعتمد itemId).
app.get('/api/files/:id/audit', requireAuth, async (req, res) => {
  const id = parseInt(req.params.id);
  if (isNaN(id)) return res.status(400).json({ error: 'معرّف غير صالح' });
  try {
    const userId = req.user?.id ?? null;
    const file = await prisma.uploadedFile.findFirst({
      where: { id, OR: [{ userId }, { fileShares: { some: { userId } } }] },
      select: { id: true, isCumulative: true },
    });
    if (!file) return res.status(404).json({ error: 'الملف غير موجود أو لا تملك صلاحية عليه' });
    if (!file.isCumulative) return res.status(400).json({ error: 'التدقيق متاح للملف التراكمي فقط' });
    const report = await auditCumulativeFile(id, { apply: false });
    res.json({ success: true, data: report });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// POST /api/files/:id/audit/fix — حذف الصفوف المكررة بين الرفعات + ختم البصمات
// الجديدة. المالك فقط: الحذف يمسّ ما يراه كل من شورك معه الملف.
app.post('/api/files/:id/audit/fix', requireAuth, async (req, res) => {
  const id = parseInt(req.params.id);
  if (isNaN(id)) return res.status(400).json({ error: 'معرّف غير صالح' });
  try {
    const file = await prisma.uploadedFile.findFirst({ where: { id, userId: req.user?.id ?? null }, select: { id: true, isCumulative: true } });
    if (!file) return res.status(403).json({ error: 'الإصلاح متاح لصاحب الملف فقط' });
    if (!file.isCumulative) return res.status(400).json({ error: 'التدقيق متاح للملف التراكمي فقط' });
    const report = await auditCumulativeFile(id, { apply: true });
    res.json({ success: true, data: report });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// DELETE /api/files/:id/batches/:batchId — تراجع عن رفعة واحدة داخل الملف.
// يحذف صفوف تلك الرفعة وحدها ويترك باقي الأشهر على حالها. المالك فقط: الحذف
// يمسّ بيانات يراها كل من شورك معه الملف.
//
// صفوف الرفعة التي تحملها رفعة أخرى باقية تُورَّث لها ولا تُحذف — فلا تفقد
// الرفعات الباقية شيئاً (راجع releaseBatch في cumulativeFile.js).
app.delete('/api/files/:id/batches/:batchId', requireAuth, async (req, res) => {
  const id      = parseInt(req.params.id);
  const batchId = parseInt(req.params.batchId);
  if (isNaN(id) || isNaN(batchId)) return res.status(400).json({ error: 'معرّف غير صالح' });
  try {
    const file = await prisma.uploadedFile.findFirst({ where: { id, userId: req.user?.id ?? null } });
    if (!file) return res.status(403).json({ error: 'ليس لديك صلاحية التعديل على هذا الملف' });

    const { handed, released } = await releaseBatch({ fileId: id, batchId, mode: 'delete' });
    if (handed > 0) await resyncHiddenRows(id);
    const refreshed = await refreshCumulativeFile(id);
    scheduleYazenMatchForFiles([id]);
    res.json({ success: true, data: { removed: released, handed, totalRows: refreshed.rowCount } });
  } catch (err) { res.status(err.status || 500).json({ error: err.message }); }
});

// GET /api/files/linked-users — list subordinate users (for share modal)
app.get('/api/files/linked-users', requireAuth, async (req, res) => {
  try {
    const managerId = req.user?.id ?? null;
    const MANAGER_ROLES = new Set(['admin', 'manager', 'company_manager', 'team_leader', 'supervisor', 'product_manager', 'office_manager']);

    // موظف المكتب ليس مديراً لأحد — يُعمِّم على حسابات مدير المكتب / HR المكتب / مدير الشركة وباقي موظفي المكتب
    if (req.user?.role === 'office_employee') {
      const me = await prisma.user.findUnique({ where: { id: managerId }, select: { officeId: true } });
      const allUsers = await prisma.user.findMany({
        where: {
          isActive: true, id: { not: managerId },
          OR: [
            { role: { in: ['office_manager', 'office_hr', 'company_manager', 'office_employee'] } },
            ...(me?.officeId ? [{ role: 'product_manager', officeId: me.officeId }] : []),
          ],
        },
        select: {
          id: true, username: true, displayName: true, role: true,
          areaAssignments: { select: { areaId: true, area: { select: { name: true } } } },
        },
      });
      const data = allUsers.map(u => ({
        id: u.id,
        name: u.displayName || u.username,
        role: u.role,
        areaCount: u.areaAssignments.length,
        areas: u.areaAssignments.map(a => a.area.name).slice(0, 10),
      }));
      return res.json({ success: true, data });
    }

    if (!MANAGER_ROLES.has(req.user?.role)) return res.status(403).json({ error: 'غير مصرح' });

    const assignments = await prisma.userManagerAssignment.findMany({
      where: { managerId },
      select: {
        user: {
          select: {
            id: true, username: true, displayName: true, role: true, isActive: true,
            areaAssignments: { select: { areaId: true, area: { select: { name: true } } } },
          },
        },
      },
    });

    const REP_ROLES = new Set(['scientific_rep', 'team_leader', 'supervisor', 'manager', 'product_manager']);
    const users = assignments
      .map(a => a.user)
      .filter(u => u.isActive && REP_ROLES.has(u.role))
      .map(u => ({
        id: u.id,
        name: u.displayName || u.username,
        role: u.role,
        areaCount: u.areaAssignments.length,
        areas: u.areaAssignments.map(a => a.area.name).slice(0, 10),
      }));

    res.json({ success: true, data: users });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// GET /api/files/:id/areas — distinct areas that have sales in this file
app.get('/api/files/:id/areas', requireAuth, async (req, res) => {
  try {
    const fileId   = parseInt(req.params.id);
    const callerId = req.user?.id ?? null;
    const file = await prisma.uploadedFile.findFirst({
      where: { id: fileId, OR: [{ userId: callerId }, { fileShares: { some: { userId: callerId } } }] },
      select: { id: true },
    });
    if (!file) return res.status(404).json({ error: 'الملف غير موجود' });
    const areas = await prisma.sale.findMany({
      where:  { uploadedFileId: fileId, areaId: { not: null }, isHidden: false },
      select: { area: { select: { id: true, name: true } } },
      distinct: ['areaId'],
      orderBy: { area: { name: 'asc' } },
    });
    const data = areas.filter(a => a.area).map(a => a.area);
    res.json({ success: true, data });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// POST /api/files/:id/share-with-user  body: { userId: number | null }
app.post('/api/files/:id/share-with-user', requireAuth, async (req, res) => {
  try {
    const fileId   = parseInt(req.params.id);
    const callerId = req.user?.id ?? null;

    // Accept either a single userId or an array of userIds (frontend sends userIds array)
    let targetIds = [];
    if (Array.isArray(req.body.userIds)) {
      targetIds = req.body.userIds.map(Number).filter(Boolean);
    } else if (req.body.userId != null) {
      const id = parseInt(req.body.userId);
      if (!isNaN(id)) targetIds = [id];
    }

    const ALLOWED = new Set(['admin', 'manager', 'company_manager', 'team_leader', 'supervisor', 'product_manager', 'office_manager', 'office_employee']);
    if (!ALLOWED.has(req.user?.role)) return res.status(403).json({ error: 'غير مصرح' });

    const file = await prisma.uploadedFile.findFirst({ where: { id: fileId, userId: callerId } });
    if (!file) return res.status(404).json({ error: 'الملف غير موجود أو لا تملك صلاحية تعديله' });

    // موظف المكتب يُعمِّم على حسابات مدير المكتب / HR المكتب / مدير الشركة وباقي موظفي المكتب — بلا قيد "مرؤوس"
    if (req.user?.role === 'office_employee') {
      const me = await prisma.user.findUnique({ where: { id: callerId }, select: { officeId: true } });
      for (const targetId of targetIds) {
        const target = await prisma.user.findFirst({
          where: {
            id: targetId, isActive: true,
            OR: [
              { role: { in: ['office_manager', 'office_hr', 'company_manager', 'office_employee'] } },
              ...(me?.officeId ? [{ role: 'product_manager', officeId: me.officeId }] : []),
            ],
          },
        });
        if (!target) return res.status(404).json({ error: 'المستخدم غير موجود أو ليس مدير مكتب / HR مكتب / مدير شركة / موظف مكتب' });
      }
    } else {
      // Verify all target users are subordinates of the caller
      for (const targetId of targetIds) {
        const asgn = await prisma.userManagerAssignment.findFirst({ where: { userId: targetId, managerId: callerId } });
        if (!asgn) return res.status(403).json({ error: 'هذا المستخدم غير مرتبط بك' });
      }
    }

    // areaOverrides: { [userId]: areaId[] } — optional custom area list per user
    const areaOverrides = (req.body.areaOverrides && typeof req.body.areaOverrides === 'object')
      ? req.body.areaOverrides
      : {};

    // Replace all existing shares for this file with the new set
    await prisma.fileUserShare.deleteMany({ where: { fileId } });
    if (targetIds.length > 0) {
      for (const userId of targetIds) {
        const overrideIds = areaOverrides[userId];
        const customAreaIds = Array.isArray(overrideIds) && overrideIds.length > 0
          ? JSON.stringify(overrideIds.map(Number))
          : null;
        await prisma.fileUserShare.create({ data: { fileId, userId, customAreaIds } });
      }
    }
    res.json({ success: true, data: { id: fileId, sharedCount: targetIds.length } });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// GET /api/files/:id/export-user-sales?userId=X
// Exports rows filtered by target user's UserAreaAssignment
app.get('/api/files/:id/export-user-sales', requireAuth, async (req, res) => {
  try {
    const fileId   = parseInt(req.params.id);
    const callerId = req.user?.id ?? null;
    const targetId = req.query.userId ? parseInt(req.query.userId) : callerId;

    // Access check: caller owns the file OR file is shared with caller (via junction table)
    const file = await prisma.uploadedFile.findFirst({
      where: {
        id: fileId,
        OR: [
          { userId: callerId },
          { fileShares: { some: { userId: callerId } } },
          { fileShares: { some: { userId: targetId } }, userId: callerId },
        ],
      },
      select: { id: true, originalName: true },
    });
    if (!file) return res.status(404).json({ error: 'الملف غير موجود أو لا تملك صلاحية الوصول إليه' });

    // Load target user's area assignments
    const targetUser = await prisma.user.findUnique({
      where: { id: targetId },
      select: {
        id: true, displayName: true, username: true, linkedRepId: true,
        areaAssignments: { select: { areaId: true } },
      },
    });
    if (!targetUser) return res.status(404).json({ error: 'المستخدم غير موجود' });

    // Check if there are custom area overrides on the share record
    const shareRecord = await prisma.fileUserShare.findUnique({
      where: { fileId_userId: { fileId, userId: targetId } },
      select: { customAreaIds: true },
    });
    let areaIds;
    if (shareRecord?.customAreaIds) {
      // تخصيص المشاركة يتقدّم دائماً على نطاق المستخدم — قرار صريح لهذا الملف
      try { areaIds = JSON.parse(shareRecord.customAreaIds); } catch { areaIds = []; }
    } else {
      // النطاق الفعلي: المناطق المحددة ∪ مناطق المحافظات المعيّنة (areaScope.js)
      areaIds = await resolveEffectiveAreaIds(targetId, { linkedRepId: targetUser.linkedRepId ?? null });
    }
    const userName = targetUser.displayName || targetUser.username;

    const sales = areaIds.length > 0
      ? await prisma.sale.findMany({
          where: { uploadedFileId: fileId, areaId: { in: areaIds }, isHidden: false },
          select: {
            representative: { select: { name: true } },
            area:           { select: { name: true } },
            item:           { select: { id: true, name: true } },
            quantity:   true,
            totalValue: true,
            recordType: true,
            saleDate:   true,
            rawData:    true,
          },
          orderBy: [{ saleDate: 'asc' }, { id: 'asc' }],
        })
      : [];

    // ── Collect all original column headers from rawData ───────────────
    const allRawKeys = new Set();
    for (const s of sales) {
      if (s.rawData) {
        try { Object.keys(JSON.parse(s.rawData)).forEach(k => allRawKeys.add(k)); } catch {}
      }
    }
    // Build headers: use original Excel columns if available, otherwise fallback
    const useRaw = allRawKeys.size > 0;
    const rawHeaders = useRaw ? [...allRawKeys] : [];

    // Column names used for merging السعر الكلي → مبلغ الإجمالي
    const COL_TOTAL_AMOUNT = 'مبلغ الإجمالي';
    const COL_TOTAL_PRICE  = 'السعر الكلي';

    // Strip السعر الكلي from output headers (its value will be merged into مبلغ الإجمالي)
    let outputHeaders = useRaw
      ? rawHeaders.filter(h => h !== COL_TOTAL_PRICE)
      : ['المندوب التجاري', 'المنطقة', 'الايتم', 'الكمية', 'القيمة', 'النوع', 'التاريخ'];

    // Reorder raw columns so the total amount comes right after the core columns —
    // i.e. BEFORE the note (ملاحظة) and the internal _sheetName column.
    if (useRaw) {
      const isTotal = h => h === COL_TOTAL_AMOUNT;
      const isNote  = h => /ملاحظ/.test(h);
      const isSheet = h => h === '_sheetName' || /sheet.?name/i.test(h);
      const base  = outputHeaders.filter(h => !isTotal(h) && !isNote(h) && !isSheet(h));
      const total = outputHeaders.filter(isTotal);
      const note  = outputHeaders.filter(isNote);
      const sheet = outputHeaders.filter(isSheet);
      outputHeaders = [...base, ...total, ...note, ...sheet];
    }

    // Strip time portion from ISO datetime strings (e.g. "2026-03-08T00:00:00" → "2026-03-08")
    const stripDatetime = (v) => {
      if (typeof v === 'string' && /^\d{4}-\d{2}-\d{2}T/.test(v)) return v.slice(0, 10);
      if (v instanceof Date) return v.toISOString().slice(0, 10);
      return v;
    };

    const salesRows  = sales.filter(s => s.recordType !== 'return').map(withLinkedRowText);
    const returnRows = sales.filter(s => s.recordType === 'return').map(withLinkedRowText);

    // Sheet helper
    const makeRows = (rows, negate = false) => rows.map(s => {
      if (useRaw && s.rawData) {
        try {
          const raw = JSON.parse(s.rawData);
          // Merge السعر الكلي into مبلغ الإجمالي: use whichever is non-zero
          const rawAmount = raw[COL_TOTAL_AMOUNT];
          const rawPrice  = raw[COL_TOTAL_PRICE];
          const numAmount = typeof rawAmount === 'number' ? rawAmount : (parseFloat(rawAmount) || 0);
          const numPrice  = typeof rawPrice  === 'number' ? rawPrice  : (parseFloat(rawPrice)  || 0);
          const merged    = numPrice !== 0 ? numPrice : numAmount;
          const finalTotal = negate ? -Math.abs(merged) : Math.abs(merged);

          return outputHeaders.map(k => {
            if (k === COL_TOTAL_AMOUNT) return Math.round(finalTotal);
            let v = raw[k];
            if (v === undefined || v === null) return '';
            v = stripDatetime(v);
            if (typeof v === 'number') return Math.round(v);
            return v;
          });
        } catch {}
      }
      // Fallback: structured fields
      const qty = negate ? -(Math.abs(s.quantity)) : s.quantity;
      const val = negate ? -Math.abs(s.totalValue) : Math.abs(s.totalValue);
      return [
        s.representative?.name ?? '',
        s.area?.name          ?? '',
        s.item?.name          ?? '',
        qty, Math.round(val),
        s.recordType === 'return' ? 'مرتجع' : 'مبيعات',
        s.saleDate ? new Date(s.saleDate).toLocaleDateString('ar-IQ') : '',
      ];
    });

    const colWidths = outputHeaders.map(h => ({ wch: Math.max(14, String(h).length + 4) }));

    // Rows added via the manual / invoice-image entry carry source:'manual-invoice'
    // in rawData. We tint them amber in the main sheets AND collect them into a
    // dedicated sheet, so imported invoice sales are easy to spot in the export.
    const isManual = (s) => { try { const src = JSON.parse(s.rawData || '{}').source; return src === 'manual-invoice' || /-order$/.test(String(src ?? '')); } catch { return false; } };
    const AMBER = { fill: { patternType: 'solid', fgColor: { rgb: 'FFF3C7' } } };
    const highlightManual = (ws, rowSources) => {
      rowSources.forEach((s, ri) => {
        if (!isManual(s)) return;
        for (let C = 0; C < outputHeaders.length; C++) {
          const addr = XLSX.utils.encode_cell({ r: ri + 1, c: C }); // +1 skips header row
          if (!ws[addr]) ws[addr] = { t: 's', v: '' };
          ws[addr].s = AMBER;
        }
      });
    };

    const wb = XLSX.utils.book_new();

    // Sheet 1 – مبيعات (sales only, totals positive)
    const wsSales = XLSX.utils.aoa_to_sheet([outputHeaders, ...makeRows(salesRows)]);
    wsSales['!cols'] = colWidths;
    highlightManual(wsSales, salesRows);
    XLSX.utils.book_append_sheet(wb, wsSales, 'مبيعات');

    // Sheet 2 – ارجاع (returns, totals positive in their own sheet)
    const wsReturns = XLSX.utils.aoa_to_sheet([outputHeaders, ...makeRows(returnRows)]);
    wsReturns['!cols'] = colWidths;
    XLSX.utils.book_append_sheet(wb, wsReturns, 'ارجاع');

    // Sheet 3 – الصافي (sales positive, returns negative so SUM = sales – returns)
    const netRows = [
      ...makeRows(salesRows),
      ...makeRows(returnRows, true),   // returns shown as negative
    ];
    const wsNet = XLSX.utils.aoa_to_sheet([outputHeaders, ...netRows]);
    wsNet['!cols'] = colWidths;
    highlightManual(wsNet, [...salesRows, ...returnRows]); // net sheet = sales then returns
    XLSX.utils.book_append_sheet(wb, wsNet, 'الصافي (مبيع - ارجاع)');

    // Sheet 4 – ملخص
    const totalSalesVal   = Math.round(salesRows.reduce((a, s)  => a + s.totalValue, 0));
    const totalReturnsVal = Math.round(returnRows.reduce((a, s) => a + s.totalValue, 0));

    // ── Per-item NET quantity (sold − returned), e.g. 20 sold − 18 returned = 2 ──
    const itemAgg = new Map(); // itemId → { name, net }
    for (const s of sales) {
      if (!s.item) continue;
      if (!itemAgg.has(s.item.id)) itemAgg.set(s.item.id, { name: s.item.name, net: 0 });
      const q = s.quantity || 0;
      itemAgg.get(s.item.id).net += (s.recordType === 'return' ? -q : q);
    }

    // ── Targets: resolve the user's scientific rep, sum monthly targets across the
    //    month(s) the file's data covers, per item ──
    let sciRepId = targetUser.linkedRepId ?? null;
    if (!sciRepId) {
      const sr = await prisma.scientificRepresentative.findFirst({ where: { userId: targetUser.id }, select: { id: true } });
      sciRepId = sr?.id ?? null;
    }
    const targetByItem = new Map(); // itemId → summed target
    if (sciRepId && itemAgg.size > 0) {
      const periods = new Set();
      for (const s of sales) {
        if (!s.saleDate) continue;
        const d = new Date(s.saleDate);
        periods.add(`${d.getMonth() + 1}-${d.getFullYear()}`);
      }
      const periodList = [...periods].map(p => { const [m, y] = p.split('-').map(Number); return { month: m, year: y }; });
      if (periodList.length > 0) {
        const tRows = await prisma.repItemTarget.findMany({
          where: {
            repType: 'scientific', repId: sciRepId,
            itemId: { in: [...itemAgg.keys()] },
            OR: periodList,
          },
          select: { itemId: true, target: true },
        });
        for (const tr of tRows) targetByItem.set(tr.itemId, (targetByItem.get(tr.itemId) || 0) + (tr.target || 0));
      }
    }

    const itemTableRows = [...itemAgg.entries()]
      .sort((a, b) => String(a[1].name).localeCompare(String(b[1].name), 'ar'))
      .map(([id, v]) => {
        const tgt = targetByItem.get(id) || 0;
        const pct = tgt > 0 ? `${Math.round((v.net / tgt) * 100)}%` : '—';
        return [v.name, Math.round(v.net), tgt > 0 ? Math.round(tgt) : '—', pct];
      });

    const wsSummary = XLSX.utils.aoa_to_sheet([
      ['ملخص بيانات المستخدم'],
      [''],
      ['المستخدم',                 userName],
      ['عدد المناطق المعيّنة',      areaIds.length],
      ['إجمالي صفوف المبيعات',     salesRows.length],
      ['إجمالي صفوف المرتجعات',    returnRows.length],
      ['إجمالي قيمة المبيعات',     totalSalesVal],
      ['إجمالي قيمة المرتجعات',    totalReturnsVal],
      ['الصافي',                   totalSalesVal - totalReturnsVal],
      [''],
      ['تفصيل الايتمات (النت = المبيع − الإرجاع)'],
      ['الايتم', 'النت مبيع', 'التاركت', 'نسبة التحقيق'],
      ...itemTableRows,
    ]);
    wsSummary['!cols'] = [{ wch: 30 }, { wch: 12 }, { wch: 12 }, { wch: 14 }];
    XLSX.utils.book_append_sheet(wb, wsSummary, 'الملخص');

    // Sheet 5 – مبيعات الفواتير (rows added manually / from invoice images), with
    // their own clean columns pulled from rawData. Only added when such rows exist.
    const manualSales = sales.filter(isManual);
    if (manualSales.length > 0) {
      const mHead = ['المذخر', 'رقم الفاتورة', 'التاريخ', 'المادة', 'الشركة', 'الكمية', 'سعر الوحدة', 'السعر الكلي', 'البونص', 'الصيدلية', 'المنطقة', 'النوع'];
      const mData = manualSales.map(s => {
        let raw = {}; try { raw = JSON.parse(s.rawData || '{}'); } catch {}
        const d = s.saleDate ? new Date(s.saleDate).toISOString().slice(0, 10) : '';
        return [
          raw.warehouse ?? '', raw.invoiceNumber ?? '', d,
          s.item?.name ?? '', raw.company ?? '',
          s.quantity, raw.unitPrice ?? '', Math.round(Math.abs(s.totalValue)),
          raw.bonus ?? '', raw.pharmacy ?? '', s.area?.name ?? '',
          s.recordType === 'return' ? 'مرتجع' : 'مبيعات',
        ];
      });
      const wsManual = XLSX.utils.aoa_to_sheet([mHead, ...mData]);
      wsManual['!cols'] = mHead.map(h => ({ wch: Math.max(12, h.length + 3) }));
      // Amber-bold header so the sheet reads as "these are the imported invoice rows"
      for (let C = 0; C < mHead.length; C++) {
        const addr = XLSX.utils.encode_cell({ r: 0, c: C });
        if (wsManual[addr]) wsManual[addr].s = { fill: { patternType: 'solid', fgColor: { rgb: 'FDE68A' } }, font: { bold: true } };
      }
      XLSX.utils.book_append_sheet(wb, wsManual, 'مبيعات الفواتير');
    }

    // Write with the style-aware fork so the amber highlights are preserved.
    const buf   = XLSXStyle.write(wb, { type: 'buffer', bookType: 'xlsx' });
    const fname = `مبيعات_${userName}_${new Date().toLocaleDateString('ar-IQ').replace(/\//g, '-')}.xlsx`;
    res.setHeader('Content-Disposition', `attachment; filename*=UTF-8''${encodeURIComponent(fname)}`);
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    return res.send(buf);
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// ايتم «يتيم» = بقايا رفعٍ لم يعد له أي مبيعة. لا يشمل ايتمات الكتالوج:
// كان الشرط «بلا مبيعات» وحده يحذف ايتم كتالوج بسعره لمجرد أنه لم تُسجَّل له
// مبيعة بعد — فمسح حذفُ ملفٍ واحد عشرات ايتمات الكتالوج المستوردة.
const CATALOG_SAFE_ORPHAN = {
  sales:               { none: {} },
  scientificReps:      { none: {} },
  planEntryItems:      { none: {} },
  userItemAssignments: { none: {} },  // مُعيَّن لمستخدم = مقصود، لا بقايا
  scientificCompanyId: null,          // في كتالوج شركة = مقصود
  price:               null,          // يحمل سعراً = بيانات كتالوج
};
// ── Cleanup orphan areas & items (not referenced by any sale) ─
app.post('/api/cleanup-orphans', async (req, res) => {
  try {
    // Protect areas/items still assigned to a scientific rep — those are set manually by the user
    const [orphanAreas, orphanItems] = await Promise.all([
      prisma.area.findMany({
        where: { sales: { none: {} }, scientificReps: { none: {} } },
        select: { id: true, name: true },
      }),
      prisma.item.findMany({
        where: CATALOG_SAFE_ORPHAN,
        select: { id: true, name: true },
      }),
    ]);
    const areaIds = orphanAreas.map(a => a.id);
    const itemIds = orphanItems.map(i => i.id);
    await Promise.all([
      areaIds.length > 0 ? prisma.area.deleteMany({ where: { id: { in: areaIds } } }) : Promise.resolve(),
      itemIds.length > 0 ? prisma.item.deleteMany({ where: { id: { in: itemIds } } }) : Promise.resolve(),
    ]);
    res.json({
      success: true,
      deletedAreas: areaIds.length,
      deletedItems: itemIds.length,
      areas: orphanAreas.map(a => a.name),
      items: orphanItems.map(i => i.name),
    });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// ── Deduplicate near-duplicate names in DB (dry-run or apply) ────────────────
// POST /api/dedup-names  body: { apply?: boolean, entityTypes?: ('item'|'rep'|'company')[] }
// dry-run (apply=false) → returns what WOULD be merged; apply=true → actually merges.
// entityTypes limits which kinds get merged on apply (default: all). The post-upload
// confirmation flow passes ['item'] so it only merges the items shown to the user.
app.post('/api/dedup-names', async (req, res) => {
  try {
    const userId  = req.user?.id ?? null;
    const apply   = req.body?.apply === true;
    const entityTypes = Array.isArray(req.body?.entityTypes) && req.body.entityTypes.length
      ? req.body.entityTypes
      : ['item', 'rep', 'company'];
    // Optional explicit selection: merge ONLY these {from, to, entityType} pairs
    // (the ones the user checked) instead of every detected pair.
    const selected = Array.isArray(req.body?.merges) ? req.body.merges : null;

    const [allItemObjs, allRepObjs, allCompanyObjs] = await Promise.all([
      getAllItems(userId),
      getAllReps(userId),
      getAllCompanies(userId),
    ]);

    // Build normalisation maps (incoming = ALL existing names, existing = empty → intra-DB dedup)
    const itemDedup    = buildNormalizationMap(allItemObjs.map(i => i.name),    [], 'item');
    const repDedup     = buildNormalizationMap(allRepObjs.map(r => r.name),     [], 'rep');
    const companyDedup = buildNormalizationMap(allCompanyObjs.map(c => c.name), [], 'company');

    const log = [...itemDedup.log, ...repDedup.log, ...companyDedup.log];

    if (apply) {
      // Helper: get id for a name in an entity array
      const id = (arr, name) => arr.find(x => x.name === name)?.id;
      // خرائط إعادة توجيه (id قديم → id حي فعلياً) — تُحدَّث بعد كل دمج ناجح.
      // ضرورية لأن الدفعة قد تحوي سلاسل (A يُدمَج بـB، وB نفسه يُدمَج بـC بصف
      // آخر بنفس الدفعة): بدونها، الدمج الثاني يحاول العمل على ايتم B بعد ما
      // انحذف فعلاً بالدمج الأول (id عالق من لقطة allItemObjs الأصلية)، فيفشل
      // بخطأ "السجل غير موجود" ويوقف كل الدفعة — حتى الصفوف اللي بعده بالطابور.
      const itemRedirect = new Map(), repRedirect = new Map(), companyRedirect = new Map();
      const resolve = (map, x) => { while (map.has(x)) x = map.get(x); return x; };
      const errors = [];
      let mergedCount = 0;

      const mergeOne = async (entityType, from, to) => {
        try {
          if (entityType === 'item') {
            let a = id(allItemObjs, from), b = id(allItemObjs, to);
            if (!a || !b) return;
            a = resolve(itemRedirect, a); b = resolve(itemRedirect, b);
            if (a === b) return; // اندمجا فعلاً سوية عبر صف سابق بنفس الدفعة
            const keepId   = from.length >= to.length ? a : b;
            const deleteId = from.length >= to.length ? b : a;
            await mergeItems(deleteId, keepId);
            itemRedirect.set(deleteId, keepId);
          } else if (entityType === 'rep') {
            let a = id(allRepObjs, from), b = id(allRepObjs, to);
            if (!a || !b) return;
            a = resolve(repRedirect, a); b = resolve(repRedirect, b);
            if (a === b) return;
            await mergeReps(a, b);
            repRedirect.set(a, b);
          } else if (entityType === 'company') {
            let a = id(allCompanyObjs, from), b = id(allCompanyObjs, to);
            if (!a || !b) return;
            a = resolve(companyRedirect, a); b = resolve(companyRedirect, b);
            if (a === b) return;
            await mergeCompanies(a, b);
            companyRedirect.set(a, b);
          }
          mergedCount++;
        } catch (e) {
          // صف واحد فاشل لا يوقف بقية الدفعة — يُسجَّل ويُكمل البقية
          errors.push({ entityType, from, to, error: e.message });
        }
      };

      if (selected) {
        // Merge only the explicitly-selected pairs
        for (const m of selected) {
          if (m && m.from && m.to) await mergeOne(m.entityType || 'item', m.from, m.to);
        }
      } else if (log.length > 0) {
        // No explicit selection → merge every detected pair within entityTypes
        if (entityTypes.includes('item'))    for (const e of itemDedup.log)    await mergeOne('item', e.from, e.to);
        if (entityTypes.includes('rep'))     for (const e of repDedup.log)     await mergeOne('rep', e.from, e.to);
        if (entityTypes.includes('company')) for (const e of companyDedup.log) await mergeOne('company', e.from, e.to);
      }

      return res.json({ success: true, applied: apply, count: log.length, mergedCount, errors, normalizations: log });
    }

    res.json({ success: true, applied: apply, count: log.length, normalizations: log });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// ════════════════════════════════════════════════════════════════════════════
// ITEM MERGE RULES — قواعد دمج الايتمات المحفوظة (تطبيق تلقائي عند الرفع)
// ════════════════════════════════════════════════════════════════════════════

// GET /api/merge-rules → قائمة القواعد المحفوظة للمستخدم
app.get('/api/merge-rules', async (req, res) => {
  try {
    const userId = req.user?.id ?? null;
    if (!userId) return res.status(401).json({ error: 'غير مصرح' });
    const rules = await prisma.itemMergeRule.findMany({
      where: { userId },
      orderBy: { updatedAt: 'desc' },
      select: { id: true, fromName: true, toName: true, createdAt: true },
    });
    res.json({ success: true, rules });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// POST /api/merge-rules  body: { rules: [{ from, to }] } → حفظ/تحديث القواعد
// نحفظ اسم "from" (المدموج/المحذوف) → اسم "to" (المُبقى). المفتاح = from بعد التطبيع.
// النطاق = الشركة (مشترك بين كل مستخدميها). عند غياب الشركة نرجع للنطاق القديم (per-user).
app.post('/api/merge-rules', async (req, res) => {
  try {
    const userId = req.user?.id ?? null;
    if (!userId) return res.status(401).json({ error: 'غير مصرح' });
    const rules = Array.isArray(req.body?.rules) ? req.body.rules : [];

    const sciCompanyIds = await getUserSciCompanyIds(userId);
    const scientificCompanyId = sciCompanyIds[0] ?? null;
    // فهرس الكتالوج لتحديد toItemId (الهوية القانونية) عند توفّرها
    const catByKey = new Map();
    if (scientificCompanyId) {
      const catalog = await prisma.item.findMany({ where: { scientificCompanyId: { in: sciCompanyIds }, isTemp: false }, select: { id: true, name: true } });
      for (const c of catalog) { const k = normalizeItemKey(c.name); if (!catByKey.has(k)) catByKey.set(k, c); }
    }

    let saved = 0;
    for (const r of rules) {
      if (!r || !r.from || !r.to) continue;
      // نحدّد المُبقى = الاسم الأطول (نفس منطق mergeItems) حتى تكون القاعدة متسقة
      const keep   = r.from.length >= r.to.length ? r.from : r.to;
      const remove = r.from.length >= r.to.length ? r.to   : r.from;
      if (keep === remove) continue;

      if (scientificCompanyId) {
        // قاعدة شركة (مشتركة) — مع toItemId إن كان "المُبقى" ايتم كتالوج
        const fromKey = normalizeItemKey(remove);
        if (!fromKey) continue;
        const toItem = catByKey.get(normalizeItemKey(keep)) || null;
        await prisma.itemMergeRule.upsert({
          where:  { scientificCompanyId_fromKey: { scientificCompanyId, fromKey } },
          update: { fromName: remove, toName: keep, toItemId: toItem?.id ?? null },
          create: { scientificCompanyId, fromKey, fromName: remove, toName: keep, toItemId: toItem?.id ?? null },
        });
      } else {
        // لا شركة → السلوك القديم (per-user)
        const fromKey = normalizeStr(remove);
        if (!fromKey) continue;
        await prisma.itemMergeRule.upsert({
          where:  { userId_fromKey: { userId, fromKey } },
          update: { fromName: remove, toName: keep },
          create: { userId, fromKey, fromName: remove, toName: keep },
        });
      }
      saved++;
    }
    res.json({ success: true, saved });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// DELETE /api/merge-rules/:id → حذف قاعدة واحدة
app.delete('/api/merge-rules/:id', async (req, res) => {
  try {
    const userId = req.user?.id ?? null;
    if (!userId) return res.status(401).json({ error: 'غير مصرح' });
    const id = parseInt(req.params.id);
    if (isNaN(id)) return res.status(400).json({ error: 'معرّف غير صالح' });
    await prisma.itemMergeRule.deleteMany({ where: { id, userId } });
    res.json({ success: true });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// POST /api/merge-rules/apply → طبّق قواعد التوحيد المحفوظة على ايتمات المستخدم الحالية
// (تنظيف الايتمات المؤقتة التي أُنشئت قبل حفظ القاعدة). يُستدعى بعد كل رفع.
// company: نستخدم قواعد الشركة (toItemId) وندمج ايتمات المستخدم المطابِقة داخل الكتالوج.
// no-company: نرجع للسلوك القديم (per-user by name).
app.post('/api/merge-rules/apply', async (req, res) => {
  try {
    const userId = req.user?.id ?? null;
    if (!userId) return res.status(401).json({ error: 'غير مصرح' });

    const sciCompanyIds = await getUserSciCompanyIds(userId);

    if (sciCompanyIds.length > 0) {
      // ── مسار الشركة ──────────────────────────────────────────────────────────
      const [rules, userItems, catalogItems] = await Promise.all([
        prisma.itemMergeRule.findMany({ where: { scientificCompanyId: { in: sciCompanyIds } }, select: { fromKey: true, fromName: true, toName: true, toItemId: true } }),
        prisma.item.findMany({ where: { userId }, select: { id: true, name: true, isTemp: true, scientificCompanyId: true } }),
        prisma.item.findMany({ where: { scientificCompanyId: { in: sciCompanyIds }, isTemp: false }, select: { id: true, name: true } }),
      ]);
      if (rules.length === 0) return res.json({ success: true, applied: [], count: 0 });

      // المصدر (القابل للحذف) = ايتمات المستخدم غير المشتركة — نستثني ايتم الكتالوج المشترك
      // (المُرقّى يحتفظ بـuserId) حمايةً له من الحذف.
      const deletable = userItems.filter(i => !(i.scientificCompanyId && !i.isTemp));
      const deletableByKey = new Map();
      for (const it of deletable) { const k = normalizeItemKey(it.name); if (!deletableByKey.has(k)) deletableByKey.set(k, it); }
      const catalogById = new Map(catalogItems.map(c => [c.id, c]));
      const catalogByKey = new Map();
      for (const c of catalogItems) { const k = normalizeItemKey(c.name); if (!catalogByKey.has(k)) catalogByKey.set(k, c); }
      const deletableIds = new Set(deletable.map(i => i.id));

      const applied = [];
      for (const rule of rules) {
        const fromItem = deletableByKey.get(rule.fromKey);   // ايتم المستخدم المطابق للمصدر
        if (!fromItem || !deletableIds.has(fromItem.id)) continue;
        // الهدف = ايتم الكتالوج القانوني (toItemId أولاً، ثم بالاسم)
        const toItem = (rule.toItemId && catalogById.get(rule.toItemId)) || catalogByKey.get(normalizeItemKey(rule.toName));
        if (!toItem || fromItem.id === toItem.id) continue;
        await mergeItems(fromItem.id, toItem.id);
        applied.push({ from: rule.fromName, to: toItem.name });
        deletableByKey.delete(rule.fromKey);
        deletableIds.delete(fromItem.id);
      }
      return res.json({ success: true, applied, count: applied.length });
    }

    // ── مسار "لا شركة" (السلوك القديم per-user) ─────────────────────────────────
    const [rules, userItems] = await Promise.all([
      prisma.itemMergeRule.findMany({ where: { userId, scientificCompanyId: null }, select: { fromKey: true, fromName: true, toName: true } }),
      prisma.item.findMany({ where: { userId }, select: { id: true, name: true } }),
    ]);
    if (rules.length === 0) return res.json({ success: true, applied: [], count: 0 });

    const deletableIds = new Set(userItems.map(i => i.id));
    const byKey = new Map();
    for (const it of userItems) { const k = normalizeStr(it.name); if (!byKey.has(k)) byKey.set(k, it); }

    const applied = [];
    for (const rule of rules) {
      const fromItem = byKey.get(rule.fromKey);
      const toItem   = byKey.get(normalizeStr(rule.toName));
      if (!fromItem || !toItem || fromItem.id === toItem.id) continue;
      if (!deletableIds.has(fromItem.id)) continue;
      await mergeItems(fromItem.id, toItem.id);
      applied.push({ from: rule.fromName, to: rule.toName });
      byKey.delete(rule.fromKey);
      deletableIds.delete(fromItem.id);
    }
    res.json({ success: true, applied, count: applied.length });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// ════════════════════════════════════════════════════════════════════════════
// CATALOG RESOLVE — معالجة الايتمات «غير الموجودة في الكتالوج»
// لكل ايتم مؤقت: إما ربطه بايتم كتالوج موجود (باسم مختلف) أو إضافته للكتالوج المشترك.
// ════════════════════════════════════════════════════════════════════════════

// أدوات مساعدة: الشركات العلمية التي ينتمي إليها المستخدم
async function getUserSciCompanyIds(userId) {
  const rows = await prisma.userCompanyAssignment.findMany({ where: { userId }, select: { companyId: true } });
  return rows.map(r => r.companyId);
}

// POST /api/catalog/match  body: { names: string[] }
// يعيد لكل اسم: معرّف الايتم المؤقت + اقتراحات كتالوج متشابهة، إضافةً لقائمة شركات المستخدم.
app.post('/api/catalog/match', async (req, res) => {
  try {
    const userId = req.user?.id ?? null;
    if (!userId) return res.status(401).json({ error: 'غير مصرح' });
    const names = Array.isArray(req.body?.names) ? req.body.names.filter(Boolean) : [];

    const sciCompanyIds = await getUserSciCompanyIds(userId);
    const [companies, catalog, tempItems] = await Promise.all([
      sciCompanyIds.length > 0
        ? prisma.scientificCompany.findMany({ where: { id: { in: sciCompanyIds } }, select: { id: true, name: true }, orderBy: { name: 'asc' } })
        : Promise.resolve([]),
      sciCompanyIds.length > 0
        ? prisma.item.findMany({ where: { scientificCompanyId: { in: sciCompanyIds }, isTemp: false }, select: { id: true, name: true, scientificCompanyId: true } })
        : Promise.resolve([]),
      prisma.item.findMany({ where: { userId, isTemp: true }, select: { id: true, name: true } }),
    ]);

    const tempByKey = new Map();
    for (const it of tempItems) { const k = normalizeArabic(it.name); if (!tempByKey.has(k)) tempByKey.set(k, it); }

    const items = names.map(name => {
      const temp = tempByKey.get(normalizeArabic(name)) || null;
      const suggestions = catalog
        .map(c => ({ c, sim: similarity(normalizeStr(name), normalizeStr(c.name)), ok: areSimilar(name, c.name) }))
        .filter(x => x.ok)
        .sort((a, b) => b.sim - a.sim)
        .slice(0, 6)
        .map(x => ({ id: x.c.id, name: x.c.name, companyId: x.c.scientificCompanyId }));
      return { name, tempItemId: temp?.id ?? null, suggestions };
    });

    res.json({ success: true, companies, items });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// POST /api/catalog/resolve  body: { actions: [{ tempItemId, type:'link'|'add', targetItemId?, companyId? }] }
// link → دمج الايتم المؤقت داخل ايتم الكتالوج (نُبقي الكتالوج) + حفظ قاعدة دمج.
// add  → ترقية الايتم المؤقت لكتالوج الشركة المشترك (isTemp=false + scientificCompanyId).
app.post('/api/catalog/resolve', async (req, res) => {
  try {
    const userId = req.user?.id ?? null;
    if (!userId) return res.status(401).json({ error: 'غير مصرح' });
    const actions = Array.isArray(req.body?.actions) ? req.body.actions : [];
    const sciCompanyIds = await getUserSciCompanyIds(userId);

    // نحفظ القاعدة بنطاق الشركة (مشتركة بين كل مستخدميها) + toItemId للهوية القانونية.
    // ملاحظة: قواعد الشركة تُخزَّن بـ userId=null (القيد الفريد userId_fromKey للقواعد القديمة فقط)
    // لتفادي تعارض عندما ينتمي المستخدم لأكثر من شركة بنفس المفتاح.
    const rememberRule = async (fromName, toItem, scientificCompanyId) => {
      const fromKey = normalizeItemKey(fromName);
      if (!fromKey || !scientificCompanyId) return;
      if (normalizeItemKey(toItem.name) === fromKey) return;
      await prisma.itemMergeRule.upsert({
        where:  { scientificCompanyId_fromKey: { scientificCompanyId, fromKey } },
        update: { fromName, toName: toItem.name, toItemId: toItem.id },
        create: { scientificCompanyId, fromKey, fromName, toName: toItem.name, toItemId: toItem.id },
      });
    };

    // ملاحظة الصلاحية: إنشاء ايتمات كتالوج جديدة صلاحية السوبر أدمن فقط. المندوب هنا
    // يستطيع الربط فقط (alias = تعيين مطابقة لا يعدّل الكتالوج). أي اسم غير مطابق يبقى
    // ايتماً مؤقتاً ويظهر في طابور مراجعة السوبر أدمن (deferred).
    const result = { linked: 0, added: 0, skipped: 0, deferred: 0 };
    for (const a of actions) {
      if (!a || !a.tempItemId) { result.skipped++; continue; }
      // الايتم المؤقت يجب أن يخصّ المستخدم وأن يكون isTemp
      const temp = await prisma.item.findFirst({ where: { id: a.tempItemId, userId, isTemp: true }, select: { id: true, name: true } });
      if (!temp) { result.skipped++; continue; }

      if (a.type === 'link' && a.targetItemId) {
        // الهدف يجب أن يكون ايتم كتالوج ضمن شركات المستخدم
        const target = await prisma.item.findFirst({
          where: { id: a.targetItemId, scientificCompanyId: { in: sciCompanyIds }, isTemp: false },
          select: { id: true, name: true, scientificCompanyId: true },
        });
        if (!target || target.id === temp.id) { result.skipped++; continue; }
        await mergeItems(temp.id, target.id);                          // نُبقي الكتالوج (target)
        await rememberRule(temp.name, target, target.scientificCompanyId); // قاعدة شركة تُطبَّق تلقائياً مستقبلاً
        result.linked++;
      } else if (a.type === 'add' && a.companyId) {
        if (!sciCompanyIds.includes(a.companyId)) { result.skipped++; continue; }
        // إن وُجد ايتم كتالوج بنفس الاسم → هذا ربط فعلي (مسموح): ندمج + alias.
        const catalog = await prisma.item.findMany({ where: { scientificCompanyId: a.companyId, isTemp: false }, select: { id: true, name: true } });
        const dup = catalog.find(c => normalizeArabic(c.name) === normalizeArabic(temp.name));
        if (dup) {
          await mergeItems(temp.id, dup.id);
          await rememberRule(temp.name, dup, a.companyId);
          result.linked++;
        } else {
          // اسم جديد كلياً → لا يُنشئ المندوب كتالوجاً؛ يُترك المؤقت لطابور مراجعة السوبر أدمن.
          result.deferred++;
        }
      } else { result.skipped++; }
    }

    res.json({ success: true, ...result });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// ── Sync rep-area/item assignments from existing sales data ──
app.post('/api/files/:id/sync-assignments', async (req, res) => {
  const fileId = parseInt(req.params.id);
  if (isNaN(fileId)) return res.status(400).json({ error: 'معرّف غير صالح' });
  try {
    const file = await prisma.uploadedFile.findUnique({ where: { id: fileId } });
    if (!file) return res.status(404).json({ error: 'الملف غير موجود' });

    // Fetch all distinct (repId, areaId, itemId) combos from this file's sales
    const sales = await prisma.sale.findMany({
      where: { uploadedFileId: fileId, isHidden: false },
      select: { representativeId: true, areaId: true, itemId: true },
    });

    const repAreaPairs = [...new Map(
      sales.map(s => [`${s.representativeId}-${s.areaId}`, { representativeId: s.representativeId, areaId: s.areaId }])
    ).values()];

    const repItemPairs = [...new Map(
      sales.map(s => [`${s.representativeId}-${s.itemId}`, { representativeId: s.representativeId, itemId: s.itemId }])
    ).values()];

    await Promise.all([
      repAreaPairs.length > 0
        ? prisma.representativeArea.createMany({ data: repAreaPairs, skipDuplicates: true })
        : Promise.resolve(),
      repItemPairs.length > 0
        ? prisma.representativeItem.createMany({ data: repItemPairs, skipDuplicates: true })
        : Promise.resolve(),
    ]);

    res.json({ success: true, assignedAreas: repAreaPairs.length, assignedItems: repItemPairs.length });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// ── Delete uploaded file ─────────────────────────────────────
app.delete('/api/files/:id', requireAuth, async (req, res) => {
  const id       = parseInt(req.params.id);
  const callerId = req.user?.id ?? null;
  if (isNaN(id)) return res.status(400).json({ error: 'معرّف غير صالح' });
  try {
    // Check file exists
    const file = await prisma.uploadedFile.findUnique({ where: { id } });
    if (!file) return res.status(404).json({ error: 'الملف غير موجود' });

    // ── If caller is NOT the file owner, only remove their share record ──
    // This prevents a shared rep from deleting the manager's original file.
    if (file.userId !== callerId) {
      const deleted = await prisma.fileUserShare.deleteMany({
        where: { fileId: id, userId: callerId },
      });
      if (deleted.count === 0) return res.status(403).json({ error: 'ليس لديك صلاحية حذف هذا الملف' });
      return res.json({ success: true, message: 'تمت إزالة الملف من قائمتك' });
    }

    // مطابقة اليزن↔المكتب: النطاق يُحسم الآن قبل حذف الملف، والحساب في الخلفية.
    await scheduleYazenMatchForFiles([id]);

    // 1. Find all commercial reps that have sales in this file
    const repIdsInFile = await prisma.sale.findMany({
      where: { uploadedFileId: id },
      select: { representativeId: true },
      distinct: ['representativeId'],
    }).then(rows => rows.map(r => r.representativeId));

    // 2. Delete all sales linked to this file
    await prisma.sale.deleteMany({ where: { uploadedFileId: id } });

    // 3. Find which of those reps now have ZERO remaining sales (came only from this file)
    const repsWithSalesElsewhere = await prisma.sale.findMany({
      where: { representativeId: { in: repIdsInFile } },
      select: { representativeId: true },
      distinct: ['representativeId'],
    }).then(rows => new Set(rows.map(r => r.representativeId)));

    const orphanRepIds = repIdsInFile.filter(rid => !repsWithSalesElsewhere.has(rid));

    // 4. Delete orphan reps — skip any that are still linked to a scientific rep as a commercial rep
    if (orphanRepIds.length > 0) {
      const linkedToSciRep = await prisma.scientificRepCommercial.findMany({
        where: { commercialRepId: { in: orphanRepIds } },
        select: { commercialRepId: true },
      }).then(rows => new Set(rows.map(r => r.commercialRepId)));

      const safeToDelete = orphanRepIds.filter(rid => !linkedToSciRep.has(rid));
      if (safeToDelete.length > 0) {
        await prisma.medicalRepresentative.deleteMany({
          where: { id: { in: safeToDelete } },
        });
      }
    }

    // 5. Delete the DB file record
    await prisma.uploadedFile.delete({ where: { id } });

    // 6. Remove physical file from disk if it still exists
    // نفس المواضع الأربعة التي يبحث فيها التحميل — وإلا بقيت ملفات يتيمة
    const __sd = path.dirname(fileURLToPath(import.meta.url));
    for (const candidate of [
      path.join(__sd,             'uploads', 'excel-files', file.filename),
      path.join(__sd, '..',       'uploads', 'excel-files', file.filename),
      path.join(__sd,             'uploads', file.filename),
      path.join(__sd, '..',       'uploads', file.filename),
    ]) {
      if (fs.existsSync(candidate)) { try { fs.unlinkSync(candidate); } catch { /* ignore */ } }
    }

    // 7. Clean up orphan areas and items (no longer referenced by any sale)
    //    IMPORTANT: Do NOT delete areas/items that are still assigned to a scientific rep —
    //    those assignments are set manually by the user and must be preserved regardless of
    //    whether the underlying file/sales data changes.
    const [orphanAreas, orphanItems] = await Promise.all([
      prisma.area.findMany({
        where: {
          sales:         { none: {} },  // no sales remain
          scientificReps: { none: {} }, // NOT assigned to any scientific rep
        },
        select: { id: true },
      }),
      prisma.item.findMany({
        where: CATALOG_SAFE_ORPHAN,
        select: { id: true },
      }),
    ]);
    const orphanAreaIds = orphanAreas.map(a => a.id);
    const orphanItemIds = orphanItems.map(i => i.id);
    await Promise.all([
      orphanAreaIds.length > 0 ? prisma.area.deleteMany({ where: { id: { in: orphanAreaIds } } }) : Promise.resolve(),
      orphanItemIds.length > 0 ? prisma.item.deleteMany({ where: { id: { in: orphanItemIds } } }) : Promise.resolve(),
    ]);

    res.json({
      success: true,
      message: `تم حذف الملف وبياناته بنجاح`,
      deletedReps: orphanRepIds.length,
      deletedAreas: orphanAreaIds.length,
      deletedItems: orphanItemIds.length,
    });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// ── Download original Excel file ──────────────────────────────
// GET /api/files/:id/download
app.get('/api/files/:id/download', requireAuth, async (req, res) => {
  const id = parseInt(req.params.id);
  if (isNaN(id)) return res.status(400).json({ error: 'معرّف غير صالح' });
  try {
    const userId = req.user?.id ?? null;
    const file = await prisma.uploadedFile.findFirst({
      where: { id, ...(userId ? { userId } : {}) },
      select: { id: true, filename: true, originalName: true, fileContent: true },
    });
    if (!file) return res.status(404).json({ error: 'الملف غير موجود' });

    // Try disk first (excel-files subfolder, then legacy root)
    // الرافع يكتب في <root>/uploads/excel-files بينما القارئ كان يقرأ من
    // <root>/server/uploads/excel-files — مجلدان مختلفان، فلم يُعثر على شيء.
    // نبحث في الاثنين (والقديم) كي تعمل الملفات القديمة والجديدة معاً.
    const rootDir   = path.join(__serverDir, '..');
    const candidates = [
      path.join(__serverDir, 'uploads', 'excel-files', file.filename),
      path.join(rootDir,     'uploads', 'excel-files', file.filename),
      path.join(__serverDir, 'uploads', file.filename),
      path.join(rootDir,     'uploads', file.filename),
    ];
    let filePath = candidates.find(p => fs.existsSync(p)) || candidates[0];

    if (fs.existsSync(filePath)) {
      return res.download(filePath, file.originalName || file.filename);
    }

    // Fallback: serve from DB base64 content (filter_page files survive Railway restarts)
    if (file.fileContent) {
      const buf = Buffer.from(file.fileContent, 'base64');
      res.setHeader('Content-Disposition', `attachment; filename*=UTF-8''${encodeURIComponent(file.originalName || file.filename)}`);
      res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
      return res.send(buf);
    }

    return res.status(404).json({ error: 'الملف الأصلي غير متوفر على القرص' });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// ── تنزيل إكسل رفعة بعينها داخل ملف تراكمي ────────────────────
// GET /api/files/:id/batches/:batchId/download
// الملف التراكمي لا يقابله ملف واحد على القرص (هو حاوية لعدة رفعات)، فتنزيل
// «الملف الأصلي» يخصّ الرفعة لا الحاوية. كل رفعة تحتفظ باسم ملفها المحفوظ.
app.get('/api/files/:id/batches/:batchId/download', requireAuth, async (req, res) => {
  const id      = parseInt(req.params.id);
  const batchId = parseInt(req.params.batchId);
  if (isNaN(id) || isNaN(batchId)) return res.status(400).json({ error: 'معرّف غير صالح' });
  try {
    const userId = req.user?.id ?? null;
    const file = await prisma.uploadedFile.findFirst({
      where: { id, OR: [{ userId }, { fileShares: { some: { userId } } }] },
      select: { id: true },
    });
    if (!file) return res.status(404).json({ error: 'الملف غير موجود أو لا تملك صلاحية عليه' });
    const batch = await prisma.fileMergeBatch.findFirst({ where: { id: batchId, fileId: id } });
    if (!batch?.storedFilename) return res.status(404).json({ error: 'لا يوجد ملف أصلي محفوظ لهذه الرفعة' });

    const rootDir = path.join(__serverDir, '..');
    const candidates = [
      path.join(__serverDir, 'uploads', 'excel-files', batch.storedFilename),
      path.join(rootDir,     'uploads', 'excel-files', batch.storedFilename),
      path.join(__serverDir, 'uploads', batch.storedFilename),
      path.join(rootDir,     'uploads', batch.storedFilename),
    ];
    const filePath = candidates.find(p => fs.existsSync(p));
    if (!filePath) return res.status(404).json({ error: 'الملف الأصلي غير متوفر على القرص' });
    return res.download(filePath, batch.originalName || batch.storedFilename);
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// ── Export filtered sales for a specific scientific rep as Excel ──
// GET /api/files/:id/export-rep-sales?repId=X
//   - Scientific rep calls with no repId (uses their own linkedRepId)
//   - Manager calls with ?repId=X to preview/download what the rep sees
app.get('/api/files/:id/export-rep-sales', requireAuth, async (req, res) => {
  try {
    const fileId  = parseInt(req.params.id);
    const userId  = req.user?.id ?? null;

    // Resolve which rep to export for
    let repId = req.query.repId ? parseInt(req.query.repId) : null;

    if (!repId) {
      // Scientific rep calling for themselves
      const userRow = await prisma.user.findUnique({ where: { id: userId }, select: { linkedRepId: true } });
      repId = userRow?.linkedRepId ?? null;
    }
    if (!repId || isNaN(repId)) return res.status(400).json({ error: 'لم يتم تحديد المندوب' });

    // Load the file (must be accessible to this user: owned by them OR shared with their rep)
    const userRow2 = await prisma.user.findUnique({ where: { id: userId }, select: { linkedRepId: true } });
    const myRepId  = userRow2?.linkedRepId ?? null;
    const file = await prisma.uploadedFile.findFirst({
      where: {
        id: fileId,
        OR: [
          { userId },
          { sharedWithRepId: myRepId ?? -1 },
          { sharedWithRepId: repId },  // manager checking a rep's file
        ],
      },
      select: { id: true, originalName: true, userId: true },
    });
    if (!file) return res.status(404).json({ error: 'الملف غير موجود أو لا تملك صلاحية الوصول إليه' });

    // Load rep assignments
    const rep = await prisma.scientificRepresentative.findUnique({
      where: { id: repId },
      select: {
        name: true,
        areas:          { select: { areaId: true } },
        items:          { select: { itemId: true } },
        commercialReps: { select: { commercialRepId: true } },
      },
    });
    if (!rep) return res.status(404).json({ error: 'المندوب العلمي غير موجود' });

    const areaIds        = rep.areas.map(a => a.areaId);
    const itemIds        = rep.items.map(i => i.itemId);
    const commRepIds     = rep.commercialReps.map(c => c.commercialRepId);

    // Build OR filter from non-empty assignment lists
    const orClauses = [];
    if (areaIds.length)    orClauses.push({ areaId:            { in: areaIds } });
    if (itemIds.length)    orClauses.push({ itemId:            { in: itemIds } });
    if (commRepIds.length) orClauses.push({ representativeId:  { in: commRepIds } });

    if (orClauses.length === 0) {
      // No assignments — return empty file
      const wb  = XLSX.utils.book_new();
      const ws  = XLSX.utils.aoa_to_sheet([['المندوب التجاري','المنطقة','الايتم','الكمية','القيمة','النوع','التاريخ']]);
      XLSX.utils.book_append_sheet(wb, ws, 'مبيعاتي');
      const buf = XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' });
      const fname = `مبيعات_${rep.name}.xlsx`;
      res.setHeader('Content-Disposition', `attachment; filename*=UTF-8''${encodeURIComponent(fname)}`);
      res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
      return res.send(buf);
    }

    // Fetch matching sales
    const sales = await prisma.sale.findMany({
      where: {
        uploadedFileId: fileId,
        isHidden: false,
        OR: orClauses,
      },
      select: {
        representative: { select: { name: true } },
        area:           { select: { name: true } },
        item:           { select: { name: true } },
        quantity:       true,
        totalValue:     true,
        recordType:     true,
        saleDate:       true,
      },
      orderBy: [{ saleDate: 'asc' }, { id: 'asc' }],
    });

    // Build Excel
    const headers = ['المندوب التجاري', 'المنطقة', 'الايتم', 'الكمية', 'القيمة', 'النوع', 'التاريخ'];
    const rows = sales.map(s => [
      s.representative?.name ?? '',
      s.area?.name          ?? '',
      s.item?.name          ?? '',
      s.quantity,
      s.totalValue,
      s.recordType === 'return' ? 'مرتجع' : 'مبيعات',
      s.saleDate ? new Date(s.saleDate).toLocaleDateString('ar-IQ') : '',
    ]);

    const wb = XLSX.utils.book_new();
    const ws = XLSX.utils.aoa_to_sheet([headers, ...rows]);

    // Column widths
    ws['!cols'] = [{ wch: 20 }, { wch: 18 }, { wch: 22 }, { wch: 10 }, { wch: 14 }, { wch: 10 }, { wch: 14 }];

    XLSX.utils.book_append_sheet(wb, ws, 'مبيعاتي');

    // Summary sheet
    const salesRows    = sales.filter(s => s.recordType !== 'return');
    const returnRows   = sales.filter(s => s.recordType === 'return');
    const totalSales   = salesRows.reduce((a, s) => a + s.totalValue, 0);
    const totalReturns = returnRows.reduce((a, s) => a + s.totalValue, 0);
    const wsSummary = XLSX.utils.aoa_to_sheet([
      ['ملخص بيانات المندوب العلمي'],
      [''],
      ['المندوب العلمي', rep.name],
      ['إجمالي صفوف المبيعات', salesRows.length],
      ['إجمالي صفوف المرتجعات', returnRows.length],
      ['إجمالي قيمة المبيعات', totalSales],
      ['إجمالي قيمة المرتجعات', totalReturns],
      ['صافي القيمة', totalSales - totalReturns],
    ]);
    XLSX.utils.book_append_sheet(wb, wsSummary, 'الملخص');

    const buf  = XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' });
    const fname = `مبيعات_${rep.name}_${new Date().toLocaleDateString('ar-IQ').replace(/\//g, '-')}.xlsx`;
    res.setHeader('Content-Disposition', `attachment; filename*=UTF-8''${encodeURIComponent(fname)}`);
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    return res.send(buf);
  } catch (err) { res.status(500).json({ error: err.message }); }
});
// GET  /api/filter-presets       — get all presets for current user
// POST /api/filter-presets       — create or update a preset  { name, data }
// DELETE /api/filter-presets/:id — delete a preset
app.get('/api/filter-presets', requireAuth, async (req, res) => {
  try {
    const userId = req.user?.id;
    const presets = await prisma.filterPreset.findMany({
      where: { userId },
      orderBy: { updatedAt: 'desc' },
      select: { id: true, name: true, data: true, updatedAt: true },
    });
    res.json({ success: true, data: presets });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

app.post('/api/filter-presets', requireAuth, async (req, res) => {
  try {
    const userId = req.user?.id;
    const { name, data } = req.body;
    if (!name || !data) return res.status(400).json({ error: 'name and data required' });
    const preset = await prisma.filterPreset.upsert({
      where: { userId_name: { userId, name } },
      update: { data: JSON.stringify(data), updatedAt: new Date() },
      create: { userId, name, data: JSON.stringify(data) },
      select: { id: true, name: true, data: true, updatedAt: true },
    });
    res.json({ success: true, data: preset });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

app.delete('/api/filter-presets/:id', requireAuth, async (req, res) => {
  try {
    const id = parseInt(req.params.id);
    const userId = req.user?.id;
    if (isNaN(id)) return res.status(400).json({ error: 'معرّف غير صالح' });
    await prisma.filterPreset.deleteMany({ where: { id, userId } });
    res.json({ success: true });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// ── Sales Data Files (synced across devices) ─────────────────
// GET    /api/sales-data-files       — list all files for current user
// POST   /api/sales-data-files       — create new file
// DELETE /api/sales-data-files/:id   — delete one file
app.get('/api/sales-data-files', requireAuth, async (req, res) => {
  try {
    const userId = req.user?.id;
    const files = await prisma.salesDataFile.findMany({
      where: { userId },
      orderBy: { uploadedAt: 'desc' },
    });
    const [scope, resolveLabel] = await Promise.all([
      resolveStockScope(userId),
      loadCompanyLabelResolver(userId),
    ]);
    const labeled = applyCompanyLabelsToFiles(files, resolveLabel);
    res.json({ success: true, data: filterStockFiles(labeled, scope) });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

app.post('/api/sales-data-files', requireAuth, async (req, res) => {
  try {
    const userId = req.user?.id;
    const { name, fixedCols, areaCols, rows, regions, sourceFileIds, uploadedAt } = req.body;
    if (!name || !Array.isArray(fixedCols) || !Array.isArray(areaCols) || !Array.isArray(rows) || !Array.isArray(regions)) {
      return res.status(400).json({ error: 'بيانات الملف غير مكتملة' });
    }
    const fileData = {
      name,
      uploadedAt: uploadedAt ? new Date(uploadedAt) : new Date(),
      fixedCols,
      areaCols,
      rows,
      regions,
      sourceFileIds: sourceFileIds ?? null,
    };
    const file = await prisma.salesDataFile.create({ data: { userId, ...fileData } });

    // موظف المكتب: يُعمَّم ملف الستوك (نفس البيانات) فوراً على بقية حسابات نفس
    // المكتب — مدير المكتب/الشركة وموظفي المكتب الآخرين (زملاؤه) — كل واحد
    // يحصل على نسخته الخاصة (لا مشاركة/قراءة موحّدة هنا، مثل رصيد المذاخر
    // تماماً)، فتظهر في صفحة "Stock" عندهم مباشرة. مقصور على نفس officeId
    // (وإلا لا أهداف إطلاقاً) لمنع تسرّب الملف لمكتب آخر.
    // syncedFromFileId يربط كل نسخة بالملف الأصل — فحذف الأصل (أدناه) يحذفها
    // تلقائياً معه (onDelete: Cascade في الـ schema) من كل تلك الحسابات.
    if (req.user?.role === 'office_employee') {
      try {
        const uploader = await prisma.user.findUnique({ where: { id: userId }, select: { officeId: true } });
        const officeId = uploader?.officeId ?? null;
        const targets = await prisma.user.findMany({
          where: {
            isActive: true,
            id: { not: userId },
            role: { in: ['office_manager', 'office_hr', 'company_manager', 'office_employee'] },
            ...(officeId ? { officeId } : { id: -1 }),
          },
          select: { id: true },
        });
        for (const target of targets) {
          await prisma.salesDataFile.create({ data: { userId: target.id, ...fileData, syncedFromFileId: file.id } }).catch(err => {
            console.error('[autoSyncSalesDataFile]', target.id, err);
          });
        }
      } catch (syncErr) { console.error('[autoSyncSalesDataFile]', syncErr); }
    }

    res.json({ success: true, data: file });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

app.delete('/api/sales-data-files/:id', requireAuth, async (req, res) => {
  try {
    const id = parseInt(req.params.id);
    const userId = req.user?.id;
    if (isNaN(id)) return res.status(400).json({ error: 'معرّف غير صالح' });
    // نسخ الملف المعمَّمة على حسابات المدراء (syncedFromFileId) تُحذف معه بالتتالي —
    // تُلتقط معرّفاتها قبل الحذف لأن مديراً قد يكون استورد الستوك الافتتاحي من
    // نسخته هو (sourceFileId = معرّف النسخة لا الأصل) إلى دفتر المكتب.
    const copies = await prisma.salesDataFile.findMany({ where: { syncedFromFileId: id }, select: { id: true } });
    const { count } = await prisma.salesDataFile.deleteMany({ where: { id, userId } });
    // إن كان هذا الملف (أو إحدى نسخه) قد استُورد كستوك افتتاحي في رصيد المذاخر،
    // يُحذف ذلك الرصيد أيضاً فلا يبقى يتيماً.
    if (count > 0) {
      for (const fid of [id, ...copies.map(c => c.id)]) {
        try { await removeBaselineForDeletedStockFile(req.user, fid); }
        catch (syncErr) { console.error('[removeBaselineForDeletedStockFile]', fid, syncErr); }
      }
    }
    res.json({ success: true });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// ── الحساب (Account Builder) — synced across devices ──────────
// GET   /api/account-builder       — list all accounts for current user
// POST  /api/account-builder       — create new account { name }
// PATCH /api/account-builder/:id   — update { name?, bonusMethod?, items? }
// DELETE /api/account-builder/:id  — delete one account
app.get('/api/account-builder', requireAuth, async (req, res) => {
  try {
    const userId = req.user?.id;
    const accounts = await prisma.accountBuilderAccount.findMany({
      where: { userId },
      orderBy: { id: 'asc' },
    });
    const data = accounts.map(a => ({
      id: a.id, name: a.name, bonusMethod: a.bonusMethod,
      items: JSON.parse(a.itemsJson || '[]'),
      updatedAt: a.updatedAt,
    }));
    res.json({ success: true, data });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

app.post('/api/account-builder', requireAuth, async (req, res) => {
  try {
    const userId = req.user?.id;
    const { name } = req.body;
    if (!name) return res.status(400).json({ error: 'name required' });
    const account = await prisma.accountBuilderAccount.create({
      data: { userId, name, bonusMethod: 'proportional', itemsJson: '[]' },
    });
    res.json({ success: true, data: { id: account.id, name: account.name, bonusMethod: account.bonusMethod, items: [], updatedAt: account.updatedAt } });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

app.patch('/api/account-builder/:id', requireAuth, async (req, res) => {
  try {
    const id = parseInt(req.params.id);
    const userId = req.user?.id;
    if (isNaN(id)) return res.status(400).json({ error: 'معرّف غير صالح' });
    const { name, bonusMethod, items } = req.body;
    const updateData = {};
    if (typeof name === 'string' && name.trim()) updateData.name = name.trim();
    if (typeof bonusMethod === 'string') updateData.bonusMethod = bonusMethod;
    if (Array.isArray(items)) updateData.itemsJson = JSON.stringify(items);
    const result = await prisma.accountBuilderAccount.updateMany({ where: { id, userId }, data: updateData });
    if (result.count === 0) return res.status(404).json({ error: 'الحساب غير موجود' });
    res.json({ success: true });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

app.delete('/api/account-builder/:id', requireAuth, async (req, res) => {
  try {
    const id = parseInt(req.params.id);
    const userId = req.user?.id;
    if (isNaN(id)) return res.status(400).json({ error: 'معرّف غير صالح' });
    await prisma.accountBuilderAccount.deleteMany({ where: { id, userId } });
    res.json({ success: true });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// Builds a Prisma `where` fragment matching any file the given user can see:
// owns it, it's shared with their linked rep, or shared with them directly.
// Mirrors the visibility rules in GET /api/files — team leaders/managers who
// only have shared (not owned) access to a file must still pass this check.
async function fileAccessWhere(userId) {
  if (!userId) return {};
  const userRow = await prisma.user.findUnique({ where: { id: userId }, select: { linkedRepId: true } });
  const linkedRepId = userRow?.linkedRepId ?? null;
  const orClauses = [{ userId }];
  if (linkedRepId) orClauses.push({ sharedWithRepId: linkedRepId });
  orClauses.push({ fileShares: { some: { userId } } });
  return { OR: orClauses };
}

// PATCH /api/files/:id/rename  body: { name }
// Owner-only. originalName is the single field the file list reads for every
// account that can see this file (owner + fileShares + sharedWithRepId), so
// updating it here is all that's needed for the new name to show everywhere.
app.patch('/api/files/:id/rename', requireAuth, async (req, res) => {
  const id = parseInt(req.params.id);
  if (isNaN(id)) return res.status(400).json({ error: 'معرّف غير صالح' });
  const name = (req.body?.name ?? '').trim();
  if (!name) return res.status(400).json({ error: 'الاسم مطلوب' });
  if (name.length > 255) return res.status(400).json({ error: 'الاسم طويل جداً' });
  try {
    const file = await prisma.uploadedFile.findFirst({ where: { id, userId: req.user?.id } });
    if (!file) return res.status(404).json({ error: 'الملف غير موجود' });
    await prisma.uploadedFile.update({ where: { id }, data: { originalName: name } });
    res.json({ success: true });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// ── Currency settings per file ───────────────────────────────
// PATCH /api/files/:id/currency  body: { currencyMode, exchangeRate, sourceCurrency? }
app.patch('/api/files/:id/currency', requireAuth, async (req, res) => {  const id = parseInt(req.params.id);
  if (isNaN(id)) return res.status(400).json({ error: 'معرّف غير صالح' });
  const { currencyMode, exchangeRate, sourceCurrency } = req.body;
  if (!['IQD', 'USD'].includes(currencyMode)) {
    return res.status(400).json({ error: 'currencyMode يجب أن يكون IQD أو USD' });
  }
  const rate = parseFloat(exchangeRate);
  if (!isFinite(rate) || rate <= 0) {
    return res.status(400).json({ error: 'exchangeRate يجب أن يكون رقماً موجباً' });
  }
  try {
    const file = await prisma.uploadedFile.findFirst({
      where: { id, ...(await fileAccessWhere(req.user?.id)) },
    });
    if (!file) return res.status(404).json({ error: 'الملف غير موجود' });
    const updateData = { currencyMode, exchangeRate: rate };
    if (sourceCurrency && ['IQD', 'USD'].includes(sourceCurrency)) {
      updateData.detectedCurrency = sourceCurrency;
    }
    await prisma.uploadedFile.update({ where: { id }, data: updateData });
    res.json({ success: true });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// POST /api/files/:id/redetect-currency  — re-run auto-detection on existing file
app.post('/api/files/:id/redetect-currency', requireAuth, async (req, res) => {
  const id = parseInt(req.params.id);
  if (isNaN(id)) return res.status(400).json({ error: 'معرّف غير صالح' });
  try {
    const file = await prisma.uploadedFile.findFirst({
      where: { id, ...(await fileAccessWhere(req.user?.id)) },
    });
    if (!file) return res.status(404).json({ error: 'الملف غير موجود' });

    const rows = await prisma.sale.findMany({
      where: { uploadedFileId: id },
      select: { totalValue: true },
    });
    const nonZero = rows.map(r => r.totalValue || 0).filter(v => v > 0).sort((a, b) => a - b);
    const median = nonZero.length > 0 ? nonZero[Math.floor(nonZero.length / 2)] : 0;
    const detectedCurrency = median >= 100000 ? 'IQD' : 'USD';

    await prisma.uploadedFile.update({
      where: { id },
      data: { detectedCurrency, currencyMode: detectedCurrency },
    });
    res.json({ success: true, detectedCurrency, median });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// ── Dashboard stats ──────────────────────────────────────────
app.get('/api/dashboard/stats', async (req, res) => {
  try {
    const userId = req.user?.id ?? null;
    const userFilter = userId ? { userId } : {};
    // Sale/UploadedFile صفوف مملوكة لمن رفعها، وScientificRepresentative لمن
    // أنشأه — حسابات موظف المكتب/HR المكتب نادراً ما تملك أياً منهما مباشرة،
    // فهي ترى فقط ملفات شارَكها زميل (FileUserShare) ومندوبين يملكهم زميل بنفس
    // الشركة. شرط `userId` الخام كان يُصفّر هذه البطاقات رغم أن نفس البيانات
    // تظهر بشكل صحيح في كل صفحة أخرى بالتطبيق (نفس الفخ في fileScope.js
    // وrepresentatives.service.js — التوسيع هنا بنفس المنطق).
    const [repOwnerIds, accessibleFiles] = await Promise.all([
      userId ? expandOwnerIdsByCompany([userId]) : null,
      userId ? prisma.uploadedFile.findMany({ where: await fileAccessWhere(userId), select: { id: true } }) : null,
    ]);
    const repFilter  = repOwnerIds ? { userId: { in: repOwnerIds } } : userFilter;
    const fileIds    = accessibleFiles ? accessibleFiles.map(f => f.id) : null;
    const saleFilter = fileIds ? { uploadedFileId: { in: fileIds } } : userFilter;

    // areasCount = مناطق المستخدم المُعيَّنة (UserAreaAssignment) لا Area.userId — المنطقة
    // كتالوج مشترك الآن، فتعيين الحساب صار عبر جدول التعيين لا ملكية الصف نفسه.
    const [sciRepsCount, filesCount, areasCount, totalSales, totalReturns] = await Promise.all([
      prisma.scientificRepresentative.count({ where: { isActive: true, ...repFilter } }),
      fileIds ? fileIds.length : prisma.uploadedFile.count({ where: userFilter }),
      // النطاق الفعلي لا صفوف التعيين وحدها: المحافظات تُوسَّع وقت الاستعلام،
      // وراية «كل المناطق تلقائياً» تُلغي التعيين اليدوي أصلاً (areaScope.js).
      userId ? resolveEffectiveAreaIds(userId).then(ids => ids.length) : prisma.area.count(),
      prisma.sale.count({ where: { ...saleFilter, isHidden: false, recordType: 'sale' } }),
      prisma.sale.count({ where: { ...saleFilter, isHidden: false, recordType: 'return' } }),
    ]);
    res.json({ success: true, data: { sciRepsCount, filesCount, areasCount, totalSales, totalReturns } });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// ── Active-files monetary stats ──────────────────────────────
app.get('/api/dashboard/active-stats', async (req, res) => {
  try {
    const userId  = req.user?.id ?? null;
    const rawIds  = req.query.fileIds;
    const fileIds = rawIds ? String(rawIds).split(',').map(Number).filter(n => !isNaN(n)) : [];

    if (fileIds.length === 0) {
      return res.json({ success: true, data: { totalSalesValue: 0, totalReturnsValue: 0, files: [] } });
    }

    // نتحقق من الملفات المسموح بها فعلياً (ملك أو مُشارَكة عبر FileUserShare أو
    // مع المندوب المرتبط) بدل تصفية Sale بـ userId الخام — وإلا فمجاميع ملف
    // مُشارَك تظهر صفراً لموظف المكتب/HR رغم أن الملف نفسه قابل للاختيار "نشط"
    // في لوحة الملفات (fileAccessWhere أعلاه بنفس المنطق).
    const accessWhere = userId ? await fileAccessWhere(userId) : {};
    const fileList = await prisma.uploadedFile.findMany({
      where: { id: { in: fileIds }, ...accessWhere },
      select: { id: true, originalName: true },
    });
    const verifiedIds = fileList.map(f => f.id);
    const fileFilter  = { uploadedFileId: { in: verifiedIds }, isHidden: false };

    const [salesAgg, returnsAgg] = await Promise.all([
      prisma.sale.aggregate({ where: { ...fileFilter, recordType: 'sale'   }, _sum: { totalValue: true } }),
      prisma.sale.aggregate({ where: { ...fileFilter, recordType: 'return' }, _sum: { totalValue: true } }),
    ]);

    const files = await Promise.all(fileList.map(async f => {
      const fw = { uploadedFileId: f.id, isHidden: false };
      const [sa, ra] = await Promise.all([
        prisma.sale.aggregate({ where: { ...fw, recordType: 'sale'   }, _sum: { totalValue: true } }),
        prisma.sale.aggregate({ where: { ...fw, recordType: 'return' }, _sum: { totalValue: true } }),
      ]);
      return { id: f.id, name: f.originalName, salesValue: sa._sum.totalValue ?? 0, returnsValue: ra._sum.totalValue ?? 0 };
    }));

    res.json({
      success: true,
      data: {
        totalSalesValue:   salesAgg._sum.totalValue   ?? 0,
        totalReturnsValue: returnsAgg._sum.totalValue ?? 0,
        files,
      },
    });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// ── Legacy Analysis Routes ───────────────────────────────────

// رفع الملف وقراءة البيانات
app.post('/api/upload', upload.single('file'), async (req, res) => {
  try {
    if (!req.file) {
      return res.status(400).json({ error: 'لا يوجد ملف' });
    }

    // قراءة الملف من النظام
    const fileBuffer = fs.readFileSync(req.file.path);
    const workbook = XLSX.read(fileBuffer, { type: 'buffer' });
    const sheetName = workbook.SheetNames[0];
    const data = XLSX.utils.sheet_to_json(workbook.Sheets[sheetName]);
    
    // حذف الملف المؤقت بعد المعالجة
    fs.unlinkSync(req.file.path);
    
    res.json({ 
      success: true, 
      data, 
      rowCount: data.length,
      columns: Object.keys(data[0] || {})
    });
  } catch (error) {
    console.error('Upload error:', error);
    res.status(500).json({ error: error.message });
  }
});

// دالة محلية لتحليل البيانات
function analyzePharmaSalesData(data, filters) {
  if (!data || data.length === 0) {
    return 'لا توجد بيانات للتحليل';
  }

  let filteredData = data;
  
  // تطبيق الفلاتر
  if (filters.salesRep && filters.salesRep.trim()) {
    filteredData = filteredData.filter(row => 
      Object.values(row).some(val => 
        String(val).includes(filters.salesRep)
      )
    );
  }

  if (filters.region && filters.region.trim()) {
    filteredData = filteredData.filter(row => 
      Object.values(row).some(val => 
        String(val).includes(filters.region)
      )
    );
  }

  if (filters.drugName && filters.drugName.trim()) {
    filteredData = filteredData.filter(row => 
      Object.values(row).some(val => 
        String(val).toLowerCase().includes(filters.drugName.toLowerCase())
      )
    );
  }

  if (filteredData.length === 0) {
    return 'لا توجد بيانات تطابق الفلاتر المحددة';
  }

  // إيجاد أعمدة المندوبين والمناطق والمنتجات والقيمة/الكمية باستخدام قائمة المرادفات
  // الموحّدة (نفس ما يستخدمه محلّل الرفع) — يطابق أي اسم عمود عربي/إنجليزي مثل
  // المندوب/الموقع/المادة/الكمية/القيمة/السعر الكلي بدل الكلمات الإنجليزية فقط.
  const headers = Object.keys(data[0]);
  const findCol = (aliases) => {
    const norm = s => String(s).toLowerCase().trim();
    const al = aliases.map(norm);
    // تطابق تام أولاً، ثم احتواء (لالتقاط "اسم المندوب" ↔ "مندوب")
    return headers.find(h => al.includes(norm(h)))
        || headers.find(h => al.some(a => a.length > 2 && norm(h).includes(a)));
  };
  const repColumn    = findCol(COLUMN_ALIASES.repName);
  // نفس تراجع محلّل الرفع: «محافظة» لم تعد alias للمنطقة، فملف يحمل عمود
  // المحافظة وحده كان سيفقد التجميع الجغرافي هنا لولا هذا التراجع.
  const regionColumn = findCol(COLUMN_ALIASES.area) || findCol(COLUMN_ALIASES.province);
  const drugColumn   = findCol(COLUMN_ALIASES.item);
  const qtyColumn    = findCol(COLUMN_ALIASES.quantity);
  // عمود القيمة: نفضّل عمود الإجمالي/القيمة؛ وإن غاب نحسبه لاحقاً من الكمية × سعر الوحدة
  const valueColumn  = findCol(COLUMN_ALIASES.totalValue);
  const unitPriceCol = findCol(COLUMN_ALIASES.unitPrice);

  const toNum = v => {
    const n = parseFloat(String(v ?? '').replace(/[^\d.\-]/g, ''));
    return Number.isFinite(n) ? n : 0;
  };

  // بناء البيانات حسب المندوب والمنطقة — نتتبّع الكمية والقيمة معاً
  const repRegionSales = {};
  filteredData.forEach(row => {
    const rep    = repColumn    ? row[repColumn]    : 'غير محدد';
    const region = regionColumn ? row[regionColumn] : 'غير محدد';
    const drug   = drugColumn   ? row[drugColumn]   : 'غير محدد';
    const qty    = qtyColumn    ? toNum(row[qtyColumn]) : 0;
    const value  = valueColumn
      ? toNum(row[valueColumn])
      : (unitPriceCol ? qty * toNum(row[unitPriceCol]) : 0);

    const key = `${rep}|${region}`;
    if (!repRegionSales[key]) {
      repRegionSales[key] = { rep, region, products: {}, totalQty: 0, total: 0 };
    }
    if (!repRegionSales[key].products[drug]) {
      repRegionSales[key].products[drug] = { qty: 0, value: 0 };
    }
    repRegionSales[key].products[drug].qty   += qty;
    repRegionSales[key].products[drug].value += value;
    repRegionSales[key].totalQty += qty;
    repRegionSales[key].total    += value;
  });

  // حساب الإجمالي الكلي
  const totalSales = Object.values(repRegionSales).reduce((sum, item) => sum + item.total, 0);
  const totalQty   = Object.values(repRegionSales).reduce((sum, item) => sum + item.totalQty, 0);

  // إنشاء التقرير
  let report = `
📊 تقرير تحليل مبيعات الأدوية
━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

📈 ملخص البيانات:
• إجمالي السجلات المحللة: ${filteredData.length}
• عدد المندوبين: ${Object.keys(repRegionSales).length}
• إجمالي الكمية: ${totalQty.toFixed(0)}
• إجمالي المبيعات: ${totalSales.toFixed(2)}

`;

  // عرض البيانات حسب المندوب والمنطقة
  report += `👥 المندوبين والمناطق:
`;

  Object.values(repRegionSales).forEach((item, idx) => {
    report += `\n${idx + 1}. المندوب: ${item.rep} | المنطقة: ${item.region}
   `;
    Object.entries(item.products).forEach(([drug, p]) => {
      report += `\n   • ${drug}: ${p.qty.toFixed(0)} وحدة — ${p.value.toFixed(2)}`;
    });
    report += `\n   📊 الإجمالي للمندوب: ${item.totalQty.toFixed(0)} وحدة — ${item.total.toFixed(2)}\n`;
  });

  report += `
✅ تم التحليل بنجاح
━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
  `;

  return report;
}

// تحليل البيانات
app.post('/api/analyze', async (req, res) => {
  try {
    let { data, filters, fileId } = req.body;
    filters = filters || {};

    // جلب إعداد العملة للملف — خارج أي block حتى يكون متاحاً في الـ prompt
    let fileCurrencyMode   = 'IQD'; // العملة المراد عرضها (الهدف)
    let fileSourceCurrency = 'IQD'; // العملة الأصلية للملف
    let fileExchangeRate   = 1470;
    if (fileId) {
      const fileInfo = await prisma.uploadedFile.findUnique({
        where: { id: Number(fileId) },
        select: { currencyMode: true, exchangeRate: true, detectedCurrency: true },
      });
      if (fileInfo) {
        fileCurrencyMode   = fileInfo.currencyMode     || 'IQD';
        fileExchangeRate   = fileInfo.exchangeRate     || 1470;
        fileSourceCurrency = fileInfo.detectedCurrency || 'IQD';
      }
    }
    // دالة تحويل: IQD→USD تقسيم، USD→IQD ضرب، نفس العملة لا تحويل
    const convertValue = (v) => {
      const n = v || 0;
      if (fileSourceCurrency === 'IQD' && fileCurrencyMode === 'USD') return Math.round(n / fileExchangeRate);
      if (fileSourceCurrency === 'USD' && fileCurrencyMode === 'IQD') return Math.round(n * fileExchangeRate);
      return Math.round(n);
    };

    // إذا لم تُرسل بيانات، نجلبها من قاعدة البيانات
    if (!data || data.length === 0) {
      const dbSales = await prisma.sale.findMany({
        where: {
          isHidden: false,
          ...(fileId ? { uploadedFileId: Number(fileId) } : {}),
          ...(req.user?.id ? { userId: req.user.id } : {}),
        },
        include: {
          representative: { select: { name: true } },
          area:           { select: { name: true } },
          item:           { select: { name: true } },
        },
        take: 2000, // حد أقصى لتجنب البطء
      });

      if (dbSales.length === 0) {
        return res.json({
          success: true,
          analysis: 'لا توجد بيانات مبيعات في قاعدة البيانات. قم برفع ملف Excel أولاً.',
          aiPowered: false,
        });
      }

      // تحويل إلى صيغة مقروءة للـ AI مع تطبيق تحويل العملة إن كان مفعّلاً
      data = dbSales.map(s => ({
        'اسم المندوب': s.representative?.name ?? 'غير محدد',
        'المنطقة':     s.area?.name           ?? 'غير محدد',
        'الصنف':       s.item?.name           ?? 'غير محدد',
        'الكمية':      Math.round(s.quantity  || 0),
        'القيمة':      convertValue(s.totalValue),
      }));
    }

    // تقريب القيم الرقمية لتجنب الكسور العشرية الطويلة (floating-point)
    data = data.map(row => {
      const cleaned = {};
      for (const [k, v] of Object.entries(row)) {
        cleaned[k] = (typeof v === 'number' && !Number.isInteger(v)) ? Math.round(v) : v;
      }
      return cleaned;
    });

    // التحليل المحلي الأساسي (كاحتياط)
    const localAnalysis = analyzePharmaSalesData(data, filters);

    // كان هنا تحليل Gemini يرسل كل صفوف الملف في نداء واحد — أُزيل (تكلفة غير محدودة
    // على الملفات الكبيرة، ولا استخدام فعلي منذ تقاعد النموذج). يبقى التحليل المحلي.
    const finalAnalysis = localAnalysis;

    res.json({ 
      success: true,
      analysis: finalAnalysis,
      aiPowered: false
    });
  } catch (error) {
    console.error('Analysis error:', error);
    res.status(500).json({ error: error.message });
  }
});

// ── Pharmacy Visits API ────────────────────────────────────────
// GET /api/pharmacies/all — return all pharmacy names for this user
app.get('/api/pharmacies/all', requireAuth, async (req, res) => {
  try {
    const userId = req.user?.id ?? null;
    const userFilter = userId ? { userId } : {};
    const visits = await prisma.pharmacyVisit.findMany({
      where: { ...userFilter, isActive: true },
      select: { pharmacyName: true },
      distinct: ['pharmacyName'],
      orderBy: { visitDate: 'desc' },
    });
    const doctors = await prisma.doctor.findMany({
      where: { ...userFilter, pharmacyName: { not: null } },
      select: { pharmacyName: true },
      distinct: ['pharmacyName'],
    });
    const names = new Set();
    visits.forEach(v => { if (v.pharmacyName) names.add(v.pharmacyName); });
    doctors.forEach(d => { if (d.pharmacyName) names.add(d.pharmacyName); });
    res.json([...names].sort((a, b) => a.localeCompare(b)));
  } catch (e) {
    res.json([]);
  }
});

// GET /api/pharmacies/suggestions — autocomplete pharmacy names
app.get('/api/pharmacies/suggestions', requireAuth, async (req, res) => {
  try {
    const { q } = req.query;
    if (!q?.trim()) return res.json([]);
    const userId = req.user?.id ?? null;
    const userFilter = userId ? { userId } : {};
    const qLower = String(q).trim().toLowerCase();
    const visits = await prisma.pharmacyVisit.findMany({
      where: { ...userFilter, pharmacyName: { contains: String(q).trim() }, isActive: true },
      select: { pharmacyName: true },
      distinct: ['pharmacyName'],
      orderBy: { visitDate: 'desc' },
      take: 10,
    });
    // Also check Doctor.pharmacyName field
    const doctors = await prisma.doctor.findMany({
      where: { ...userFilter, pharmacyName: { contains: String(q).trim(), not: null } },
      select: { pharmacyName: true },
      distinct: ['pharmacyName'],
      take: 8,
    });
    const names = new Set();
    visits.forEach(v => { if (v.pharmacyName) names.add(v.pharmacyName); });
    doctors.forEach(d => { if (d.pharmacyName) names.add(d.pharmacyName); });
    // Sort: exact match first, then starts-with, then contains
    const sorted = [...names].sort((a, b) => {
      const al = a.toLowerCase(), bl = b.toLowerCase();
      const as = al.startsWith(qLower), bs = bl.startsWith(qLower);
      if (as && !bs) return -1;
      if (!as && bs) return 1;
      return al.localeCompare(bl);
    });
    res.json(sorted.slice(0, 10));
  } catch (e) {
    res.json([]);
  }
});

// GET /api/pharmacy-area-lookup — auto-fill area for a pharmacy name
app.get('/api/pharmacy-area-lookup', requireAuth, async (req, res) => {
  try {
    const { name } = req.query;
    if (!name?.trim()) return res.json({ areaId: null, areaName: '' });
    const userId = req.user?.id ?? null;
    const userFilter = userId ? { userId } : {};
    const normalize = s => String(s ?? '').trim().toLowerCase().replace(/\s+/g, ' ');
    const n = normalize(name);
    // 1. Search previous pharmacy visits for matching pharmacy name with an area
    const prevVisits = await prisma.pharmacyVisit.findMany({
      where: { ...userFilter, areaId: { not: null }, isActive: true },
      select: { pharmacyName: true, area: { select: { id: true, name: true } } },
      orderBy: { visitDate: 'desc' },
    });
    const matchedPrev = prevVisits.find(pv => {
      const pvn = normalize(pv.pharmacyName);
      return pvn === n || pvn.includes(n) || n.includes(pvn);
    });
    if (matchedPrev?.area) return res.json({ areaId: matchedPrev.area.id, areaName: matchedPrev.area.name });
    // 2. Search doctors table for same pharmacyName
    const doctors = await prisma.doctor.findMany({
      where: { ...userFilter, pharmacyName: { not: null } },
      select: { pharmacyName: true, area: { select: { id: true, name: true } } },
    });
    const matchedDoc = doctors.find(d => {
      const dn = normalize(d.pharmacyName);
      return dn === n || dn.includes(n) || n.includes(dn);
    });
    if (matchedDoc?.area) return res.json({ areaId: matchedDoc.area.id, areaName: matchedDoc.area.name });
    res.json({ areaId: null, areaName: '' });
  } catch (e) {
    res.json({ areaId: null, areaName: '' });
  }
});

// POST /api/pharmacy-visits  — create a pharmacy visit with items
app.post('/api/pharmacy-visits', async (req, res) => {
  try {
    const userId = req.user?.id ?? null;
    const { pharmacyName, areaId, areaName, items, notes, latitude, longitude, visitDate, isDoubleVisit } = req.body;

    if (!pharmacyName || !pharmacyName.trim()) {
      return res.status(400).json({ error: 'اسم الصيدلية مطلوب' });
    }

    // ── requireGps check ──────────────────────────────────────
    if (userId) {
      const _u = await prisma.user.findUnique({ where: { id: userId }, select: { permissions: true } });
      try { const _p = JSON.parse(_u?.permissions || '{}'); if (_p.requireGps !== false && latitude == null) return res.status(400).json({ error: 'يجب تفعيل الموقع الجغرافي لإرسال هذا التقرير' }); } catch {}
    }

    // Find the linked scientific rep for the current user — managers always get null
    const role = req.user?.role ?? '';
    const MANAGER_ROLES_PH = new Set(['admin', 'manager', 'company_manager', 'supervisor', 'product_manager',
                                       'office_manager', 'commercial_supervisor', 'commercial_team_leader']);
    let scientificRepId = null;
    if (!MANAGER_ROLES_PH.has(role)) {
      scientificRepId = req.user?.linkedRepId ?? null;
      if (!scientificRepId) {
        const rep = await prisma.scientificRepresentative.findFirst({ where: { userId } });
        if (rep) scientificRepId = rep.id;
      }
      // 'user' role must be linked to a rep; other rep roles (scientific_rep, team_leader,
      // commercial_rep, etc.) are tracked via userId when no rep record exists yet.
      if (!scientificRepId && role === 'user') {
        return res.status(400).json({ error: 'لا يوجد مندوب مرتبط بهذا الحساب' });
      }
    }

    // Resolve areaId: from explicit areaId, or look up areaName in areas table
    const normalize = s => String(s ?? '').trim().toLowerCase().replace(/\s+/g, ' ');
    let resolvedAreaId = areaId ? parseInt(areaId) : null;
    if (!resolvedAreaId && areaName?.trim()) {
      const allAreas = await prisma.area.findMany({ select: { id: true, name: true } });
      const an = normalize(areaName);
      const matchedArea = allAreas.find(a => normalize(a.name) === an || normalize(a.name).includes(an) || an.includes(normalize(a.name)));
      if (matchedArea) resolvedAreaId = matchedArea.id;
    }

    // Resolve items: try itemId first, then fuzzy-match by itemName
    const allItems = await prisma.item.findMany({ where: userId ? { userId } : {}, select: { id: true, name: true } });
    const findItemByName = rawName => {
      const n = normalize(rawName);
      if (!n) return null;
      const exact = allItems.find(i => normalize(i.name) === n);
      if (exact) return exact;
      return allItems.find(i => normalize(i.name).includes(n) || n.includes(normalize(i.name))) || null;
    };
    // Build items list (optional — pharmacy visits can exist without items)
    const itemsToCreate = !Array.isArray(items) ? [] : items
      .map(it => {
        let resolvedItemId = it.itemId ? parseInt(it.itemId) : null;
        let resolvedItemName = null;
        if (!resolvedItemId && it.itemName?.trim()) {
          const matched = findItemByName(it.itemName);
          if (matched) resolvedItemId = matched.id;
          else resolvedItemName = it.itemName.trim();
        }
        return { itemId: resolvedItemId || null, itemName: resolvedItemName, notes: it.notes?.trim() || null };
      })
      .filter(it => it.itemId || it.itemName);

    const finalVisitDate = visitDate ? new Date(visitDate) : new Date();

    const pharmacyVisit = await prisma.pharmacyVisit.create({
      data: {
        pharmacyName: pharmacyName.trim(),
        areaId: resolvedAreaId,
        areaName: resolvedAreaId ? null : (areaName?.trim() || null),
        scientificRepId,
        visitDate: finalVisitDate,
        notes: notes?.trim() || null,
        isDoubleVisit: isDoubleVisit === true || isDoubleVisit === 'true',
        latitude:  latitude  ?? null,
        longitude: longitude ?? null,
        userId,
        items: { create: itemsToCreate },
      },
      include: {
        area:  { select: { id: true, name: true } },
        items: { include: { item: { select: { id: true, name: true } } } },
      },
    });

    res.json({ success: true, data: pharmacyVisit });
  } catch (err) {
    console.error('Pharmacy visit create error:', err);
    res.status(500).json({ error: err.message });
  }
});

// ════════════════════════════════════════════════════════════
// FMS — Free Monthly Samples (عينات مجانية شهرية)
// ════════════════════════════════════════════════════════════

// GET /api/fms — list all plans (company_manager / admin sees all for their users)
app.get('/api/fms', requireAuth, async (req, res) => {
  try {
    const userId = req.user?.id ?? null;
    const role   = req.user?.role ?? '';
    const { month, year, repId } = req.query;
    const MANAGER_ROLES = ['admin', 'manager', 'company_manager', 'product_manager', 'office_manager'];

    const where = {};
    if (!MANAGER_ROLES.includes(role)) {
      where.userId = userId;
    } else if (userId) {
      where.userId = userId;
    }
    if (month) where.month = parseInt(month);
    if (year)  where.year  = parseInt(year);
    if (repId) where.scientificRepId = parseInt(repId);

    const plans = await prisma.fmsPlan.findMany({
      where,
      include: {
        scientificRep: { select: { id: true, name: true } },
        items: true,
      },
      orderBy: [{ year: 'desc' }, { month: 'desc' }, { scientificRepId: 'asc' }],
    });
    res.json({ success: true, data: plans });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// POST /api/fms — create / upsert a monthly sample plan for a rep
app.post('/api/fms', requireAuth, async (req, res) => {
  try {
    const userId = req.user?.id ?? null;
    const { scientificRepId, month, year, notes, items } = req.body;

    if (!scientificRepId || !month || !year) {
      return res.status(400).json({ error: 'المندوب والشهر والسنة مطلوبة' });
    }
    if (!Array.isArray(items) || items.length === 0) {
      return res.status(400).json({ error: 'يجب إضافة صنف واحد على الأقل' });
    }

    // Upsert: delete existing items and recreate
    const existing = await prisma.fmsPlan.findUnique({
      where: { scientificRepId_month_year: { scientificRepId: parseInt(scientificRepId), month: parseInt(month), year: parseInt(year) } },
    });

    let plan;
    if (existing) {
      // Merge: append new items (skip items with same name that already exist)
      const existingItems = await prisma.fmsPlanItem.findMany({ where: { fmsPlanId: existing.id } });
      const existingNames = new Set(existingItems.map(it => it.itemName.toLowerCase()));
      const newItems = items.filter(it => !existingNames.has(String(it.itemName).toLowerCase()));
      plan = await prisma.fmsPlan.update({
        where: { id: existing.id },
        data: {
          notes: notes?.trim() || existing.notes,
          items: { create: newItems.map(it => ({ itemId: it.itemId ? parseInt(it.itemId) : null, itemName: String(it.itemName), quantity: parseInt(it.quantity) || 0 })) },
        },
        include: { scientificRep: { select: { id: true, name: true } }, items: true },
      });
    } else {
      plan = await prisma.fmsPlan.create({
        data: {
          scientificRepId: parseInt(scientificRepId),
          month: parseInt(month),
          year:  parseInt(year),
          notes: notes?.trim() || null,
          userId,
          items: { create: items.map(it => ({ itemId: it.itemId ? parseInt(it.itemId) : null, itemName: String(it.itemName), quantity: parseInt(it.quantity) || 0 })) },
        },
        include: { scientificRep: { select: { id: true, name: true } }, items: true },
      });
    }
    res.json({ success: true, data: plan });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// PATCH /api/fms/cell — update a single item quantity in a plan
app.patch('/api/fms/cell', requireAuth, async (req, res) => {
  try {
    const { planId, itemName, quantity } = req.body;
    if (!planId || !itemName || quantity === undefined) {
      return res.status(400).json({ error: 'planId, itemName, quantity مطلوبة' });
    }
    const qty = parseInt(quantity);
    // Find the item in the plan
    const existing = await prisma.fmsPlanItem.findFirst({
      where: { fmsPlanId: parseInt(planId), itemName: String(itemName) },
    });
    if (existing) {
      if (qty <= 0) {
        await prisma.fmsPlanItem.delete({ where: { id: existing.id } });
      } else {
        await prisma.fmsPlanItem.update({ where: { id: existing.id }, data: { quantity: qty } });
      }
    } else if (qty > 0) {
      await prisma.fmsPlanItem.create({
        data: { fmsPlanId: parseInt(planId), itemName: String(itemName), quantity: qty },
      });
    }
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// DELETE /api/fms/:id
app.delete('/api/fms/:id', requireAuth, async (req, res) => {
  try {
    await prisma.fmsPlan.delete({ where: { id: parseInt(req.params.id) } });
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ── POST /api/doctor-visits — save a doctor visit without a monthly plan ─────
app.post('/api/doctor-visits', async (req, res) => {
  try {
    const userId = req.user?.id ?? null;
    const role   = req.user?.role ?? '';
    const { doctorId: rawDocId, doctorName, specialty, pharmacyName, areaId, areaName,
            itemId, itemName, feedback, notes, visitDate, latitude, longitude, isDoubleVisit } = req.body;

    // ── requireGps check ──────────────────────────────────────
    if (userId) {
      const _u = await prisma.user.findUnique({ where: { id: userId }, select: { permissions: true } });
      try { const _p = JSON.parse(_u?.permissions || '{}'); if (_p.requireGps !== false && latitude == null) return res.status(400).json({ error: 'يجب تفعيل الموقع الجغرافي لإرسال هذا التقرير' }); } catch {}
    }

    // Resolve scientificRepId — field reps only; managers always get null (tracked by userId)
    // Priority must match GET /api/doctor-visits/daily: linkedRepId first, then ScientificRepresentative.findFirst
    const MANAGER_ROLES = new Set(['admin', 'manager', 'company_manager', 'supervisor', 'product_manager',
                                   'office_manager', 'commercial_supervisor', 'commercial_team_leader']);
    let scientificRepId = null;
    if (!MANAGER_ROLES.has(role)) {
      const repUserRow = await prisma.user.findUnique({ where: { id: userId }, select: { linkedRepId: true } });
      scientificRepId = repUserRow?.linkedRepId ?? null;
      if (!scientificRepId) {
        const repRow = await prisma.scientificRepresentative.findFirst({ where: { userId }, select: { id: true } });
        scientificRepId = repRow?.id ?? null;
      }
      // 'user' role must be linked to a rep; other rep roles (scientific_rep, team_leader,
      // commercial_rep, etc.) are tracked via userId when no rep record exists yet.
      if (!scientificRepId && role === 'user') {
        return res.status(400).json({ error: 'حسابك غير مرتبط بمندوب — تواصل مع المدير' });
      }
    }

    // Resolve areaId from areaName if only text was provided
    let resolvedAreaId = areaId ? parseInt(areaId) : null;
    if (!resolvedAreaId && areaName?.trim()) {
      const nameNorm = areaName.trim().toLowerCase();
      const allAreas = await prisma.area.findMany({ select: { id: true, name: true } });
      const found = allAreas.find(a => a.name.trim().toLowerCase() === nameNorm);
      if (found) resolvedAreaId = found.id;
    }

    // Resolve or create doctor
    let doctorId = rawDocId ? parseInt(rawDocId) : null;
    if (!doctorId && doctorName?.trim()) {
      const existing = await prisma.doctor.findFirst({ where: { name: doctorName.trim(), userId } });
      if (existing) { doctorId = existing.id; }
      else {
        const created = await prisma.doctor.create({
          data: { name: doctorName.trim(), specialty: specialty || null, pharmacyName: pharmacyName || null,
                  areaId: resolvedAreaId, userId },
        });
        doctorId = created.id;
      }
    }
    if (!doctorId) return res.status(400).json({ error: 'doctorId أو doctorName مطلوب' });

    // Update existing doctor's null fields if new data was provided (fill missing specialty/pharmacy/area)
    if (rawDocId && (specialty || pharmacyName || resolvedAreaId)) {
      try {
        const docCheck = await prisma.doctor.findUnique({ where: { id: doctorId }, select: { specialty: true, pharmacyName: true, areaId: true } });
        if (docCheck) {
          const docUpd = {};
          if (!docCheck.specialty    && specialty)      docUpd.specialty    = specialty;
          if (!docCheck.pharmacyName && pharmacyName)   docUpd.pharmacyName = pharmacyName;
          if (!docCheck.areaId       && resolvedAreaId) docUpd.areaId       = resolvedAreaId;
          if (Object.keys(docUpd).length > 0) {
            await prisma.doctor.update({ where: { id: doctorId }, data: docUpd });
          }
        }
      } catch (_) { /* non-critical — don't block visit creation */ }
    }

    // Resolve itemId by name if not provided
    let resolvedItemId = itemId ? parseInt(itemId) : null;
    if (!resolvedItemId && itemName?.trim()) {
      const n = String(itemName).trim().toLowerCase();
      let candidates;
      if (['scientific_rep', 'team_leader', 'supervisor'].includes(role)) {
        const ri = await prisma.scientificRepItem.findMany({ where: { scientificRepId }, include: { item: { select: { id: true, name: true } } } });
        candidates = ri.map(r => r.item);
      } else {
        candidates = await prisma.item.findMany({ where: { userId }, select: { id: true, name: true } });
      }
      const match = candidates.find(it => it.name.toLowerCase() === n)
                 || candidates.find(it => it.name.toLowerCase().includes(n) || n.includes(it.name.toLowerCase()));
      if (match) resolvedItemId = match.id;
    }

    const visit = await prisma.doctorVisit.create({
      data: {
        doctorId, scientificRepId, planEntryId: null,
        visitDate:     visitDate ? new Date(visitDate) : new Date(),
        itemId:        resolvedItemId,
        feedback:      feedback ?? 'pending',
        notes:         notes ?? '',
        isDoubleVisit: isDoubleVisit === true || isDoubleVisit === 'true',
        latitude:      latitude  != null ? parseFloat(latitude)  : null,
        longitude:     longitude != null ? parseFloat(longitude) : null,
        userId,
      },
      include: { item: { select: { id: true, name: true } } },
    });
    res.status(201).json(visit);
  } catch (e) {
    console.error('[POST /api/doctor-visits] error:', e);
    res.status(500).json({ error: e.message });
  }
});

// ── Daily doctor visits for dashboard ────────────────────────
// GET /api/doctor-visits/daily?date=YYYY-MM-DD&repId=5
// Also supports: ?dateFrom=YYYY-MM-DD&dateTo=YYYY-MM-DD for multi-day range
app.get('/api/doctor-visits/daily', async (req, res) => {
  try {
    const userId = req.user?.id ?? null;
    const role   = req.user?.role ?? 'user';

    // Support both single date and date range
    const rawFrom = req.query.dateFrom ? String(req.query.dateFrom) : (req.query.date ? String(req.query.date) : null);
    const rawTo   = req.query.dateTo   ? String(req.query.dateTo)   : rawFrom;
    // Parse boundaries as Iraq time (UTC+3) so early-morning visits are not cut off.
    // e.g. "2026-03-11T00:00:00+03:00" = 2026-03-10T21:00:00Z (correct start for March 11 Iraq)
    const todayIQ = () => { const n = new Date(); return `${n.getFullYear()}-${String(n.getMonth()+1).padStart(2,'0')}-${String(n.getDate()).padStart(2,'0')}`; };
    const safeFrom = rawFrom || todayIQ();
    const safeTo   = rawTo   || safeFrom;
    const dayStart = new Date(safeFrom + 'T00:00:00+03:00');
    const dayEnd   = new Date(safeTo   + 'T23:59:59.999+03:00');

    const repId = req.query.repId ? parseInt(String(req.query.repId)) : null;

    // Resolved scientificRepresentative id for rep roles (shared between doctor & pharmacy filters)
    let resolvedRepId = null;

    // Build where filter
    const where = {
      visitDate: { gte: dayStart, lte: dayEnd },
    };

    // admin/manager see ALL visits (optionally filtered by repId)
    // user role sees only visits they recorded, scoped to their linked rep
    if (role === 'user') {
      if (userId) where.userId = userId;
      if (req.user?.linkedRepId) where.scientificRepId = req.user.linkedRepId;
    } else if (['scientific_rep', 'commercial_rep'].includes(role)) {
      // Rep sees visits they created (by userId) OR attributed to any of their ScientificRepresentative records.
      // Collect all possible scientificRepresentative IDs for this user.
      const repUserRow = await prisma.user.findUnique({ where: { id: userId }, select: { linkedRepId: true } });
      const repLinkedId = repUserRow?.linkedRepId ?? null;
      resolvedRepId = repLinkedId;
      // Also collect any ScientificRepresentative records where userId matches
      const allRepRecords = await prisma.scientificRepresentative.findMany({ where: { userId }, select: { id: true } });
      const allRepIds = [...new Set([repLinkedId, ...allRepRecords.map(r => r.id)].filter(Boolean))];
      // Fallback: also include visits from plan entries assigned to this user.
      // This covers visits recorded by a manager on behalf of this rep from the rep's plan.
      const assignedEntries = await prisma.planEntry.findMany({
        where: { plan: { assignedUserId: userId } },
        select: { id: true },
      });
      const assignedEntryIds = assignedEntries.map(e => e.id);
      // Use OR: match by userId (visits I created) OR any of my scientificRepId values OR plan entries on my plans
      where.OR = [
        { userId },
        ...(allRepIds.length > 0 ? [{ scientificRepId: { in: allRepIds } }] : []),
        ...(assignedEntryIds.length > 0 ? [{ planEntryId: { in: assignedEntryIds } }] : []),
      ];
    } else if (role === 'manager') {
      // manager can filter by rep
      if (repId) where.scientificRepId = repId;
    } else if (['company_manager', 'team_leader', 'supervisor', 'product_manager', 'office_manager', 'office_employee'].includes(role)) {
      if (repId) {
        if (repId < 0) {
          // Negative repId = manager's own visits (encoded as -userId)
          where.userId = -repId;
        } else {
          // Specific scientific rep selected → filter directly
          where.scientificRepId = repId;
        }
      } else {
        // No specific rep → scope visits to assigned subordinates (or own for team_leader with no subs)
        // Priority 1: show only explicitly assigned subordinates' visits
        const subordinateRows = await prisma.userManagerAssignment.findMany({
          where: { managerId: userId },
          select: { userId: true },
        });
        if (role === 'company_manager' ? await hasNonProvinceSubordinates(subordinateRows) : subordinateRows.length > 0) {
          const subUserIds = subordinateRows.map(r => r.userId);
          // Get repIds via linkedRepId AND via ScientificRepresentative.userId (covers all link types)
          const [subUsersWithLink, subRepRecords] = await Promise.all([
            prisma.user.findMany({
              where: { id: { in: subUserIds }, linkedRepId: { not: null } },
              select: { linkedRepId: true },
            }),
            prisma.scientificRepresentative.findMany({
              where: { userId: { in: subUserIds } },
              select: { id: true },
            }),
          ]);
          const subRepIds = [...new Set([
            ...subUsersWithLink.map(u => u.linkedRepId).filter(Boolean),
            ...subRepRecords.map(r => r.id),
          ])];
          where.OR = [
            ...(subRepIds.length > 0 ? [{ scientificRepId: { in: subRepIds } }] : []),
            { userId: { in: subUserIds } },  // visits recorded directly by sub user accounts
            { userId },  // manager's own visits
          ];
        } else if (role === 'team_leader') {
          // team_leader with no subordinates: show only own visits (like a rep)
          const repUserRow2 = await prisma.user.findUnique({ where: { id: userId }, select: { linkedRepId: true } });
          const repLinkedId2 = repUserRow2?.linkedRepId ?? null;
          const allRepRecords2 = await prisma.scientificRepresentative.findMany({ where: { userId }, select: { id: true } });
          const allRepIds2 = [...new Set([repLinkedId2, ...allRepRecords2.map(r => r.id)].filter(Boolean))];
          where.OR = [
            { userId },
            ...(allRepIds2.length > 0 ? [{ scientificRepId: { in: allRepIds2 } }] : []),
          ];
        } else {
          // Fallback for company_manager/supervisor/product_manager/office_manager with no subordinates:
          // show reps whose PRIMARY company is the manager's PRIMARY company (التيم على أساس الرئيسية)
          // — باستثناء مدير المكتب: لا فرق عنده بين رئيسية وثانوية، كل شركاته تابعة له بالتساوي.
          const isOfficeManager = role === 'office_manager';
          const [assignments, managerRow] = await Promise.all([
            prisma.userCompanyAssignment.findMany({ where: { userId }, select: { companyId: true, isPrimary: true } }),
            prisma.user.findUnique({ where: { id: userId }, select: { officeId: true } }),
          ]);
          const primaryAssignments = assignments.filter(a => a.isPrimary);
          const companyIds = isOfficeManager
            ? assignments.map(a => a.companyId)
            : (primaryAssignments.length ? primaryAssignments : assignments).map(a => a.companyId);
          const managerOfficeId = managerRow?.officeId ?? null;
          if (companyIds.length > 0) {
            const repUsersWhere = {
              companyAssignments: { some: isOfficeManager ? { companyId: { in: companyIds } } : { companyId: { in: companyIds }, isPrimary: true } },
              linkedRepId: { not: null },
              ...(managerOfficeId ? { officeId: managerOfficeId } : { id: -1 }),
            };
            const repUsers = await prisma.user.findMany({
              where: { OR: [repUsersWhere, { id: { in: subordinateRows.map(r => r.userId) }, linkedRepId: { not: null } }] },
              select: { linkedRepId: true },
            });
            // مندوب محافظة تابع لهذا المدير يدخل ولو لم تكن شركته الرئيسية شركة المدير: المندوب
            // المشترك رئيسية حسابه شركة واحدة، وزياراته تظهر كاملة عند كل مدرائه.
            const repIds = [...new Set(repUsers.map(u => u.linkedRepId).filter(Boolean))];
            where.OR = [
              ...(repIds.length > 0 ? [{ scientificRepId: { in: repIds } }] : []),
              { userId },
            ];
          } else {
            where.userId = userId;
          }
        }
      }
    } else {
      // admin: optionally filter by rep
      if (repId) where.scientificRepId = repId;
    }

    // isActive=false → زيارات ملف استيراد إكسل مُعطَّل (VisitImportFile) — تُستبعد من كل مكان.
    const visits = await prisma.doctorVisit.findMany({
      where: { ...where, isActive: true },
      include: {
        doctor:        { select: { id: true, name: true, specialty: true, pharmacyName: true, area: { select: { name: true } } } },
        scientificRep: { select: { id: true, name: true } },
        user:          { select: { id: true, displayName: true, username: true } },
        item:          { select: { id: true, name: true } },
        likes:         { select: { id: true, userId: true, user: { select: { id: true, username: true } } } },
        comments:      { select: { id: true, userId: true, content: true, createdAt: true, user: { select: { id: true, username: true } } }, orderBy: { createdAt: 'asc' } },
      },
      orderBy: { visitDate: 'asc' },
    });
    // Mark out-of-plan visits (planEntryId is null means doctor was added outside the plan)
    const visitsWithFlag = visits.map(v => ({ ...v, _outOfPlan: v.planEntryId == null, _visitType: 'doctor', _isDoubleVisit: v.isDoubleVisit ?? false }));

    // ── Pharmacy visits for the same date/rep filter ────────
    let pharmVisitsNorm = [];
    try {
    const pharmWhere = {
      visitDate: { gte: dayStart, lte: dayEnd },
    };
    if (role === 'user') {
      if (userId) pharmWhere.userId = userId;
      if (req.user?.linkedRepId) pharmWhere.scientificRepId = req.user.linkedRepId;
    } else if (['scientific_rep', 'commercial_rep'].includes(role)) {
      // Same OR logic as doctor visits: userId OR any scientificRepId
      // Strip planEntryId conditions — PharmacyVisit has no planEntryId field.
      const pharmOR = (where.OR || []).filter(c => !c.planEntryId);
      if (pharmOR.length > 0) pharmWhere.OR = pharmOR;
      else pharmWhere.userId = userId;
    } else if (role === 'manager') {
      if (repId) pharmWhere.scientificRepId = repId;
    } else if (['company_manager', 'team_leader', 'supervisor', 'product_manager', 'office_manager', 'office_employee'].includes(role)) {
      if (repId) {
        if (repId < 0) {
          pharmWhere.userId = -repId;
        } else {
          pharmWhere.scientificRepId = repId;
        }
      } else {
        // Mirror the doctor visits OR clause (already computed above for subordinate scoping)
        if (where.OR) pharmWhere.OR = where.OR;
        else if (where.scientificRepId) pharmWhere.scientificRepId = where.scientificRepId;
        else pharmWhere.userId = userId;
      }
    } else {
      if (repId) pharmWhere.scientificRepId = repId;
    }
    const pharmacyVisits = await prisma.pharmacyVisit.findMany({
      where: { ...pharmWhere, isActive: true },
      include: {
        area:          { select: { id: true, name: true } },
        scientificRep: { select: { id: true, name: true } },
        user:          { select: { id: true, displayName: true, username: true } },
        items:         { include: { item: { select: { id: true, name: true } } } },
        likes:         { select: { id: true, userId: true, user: { select: { id: true, username: true } } } },
      },
      orderBy: { visitDate: 'asc' },
    });
    // areaName is a plain scalar on PharmacyVisit — included automatically in select
    // Normalize pharmacy visits to match the doctor visit shape for the table
    pharmVisitsNorm = pharmacyVisits.map(pv => ({
      id:           pv.id,
      visitDate:    pv.visitDate,
      latitude:     pv.latitude,
      longitude:    pv.longitude,
      feedback:     'pharmacy',
      notes:        pv.notes,
      scientificRep: pv.scientificRep,
      user:         pv.user ?? null,
      _visitType:   'pharmacy',
      // Mimic the doctor shape so the table renderer can reuse existing columns
      doctor: {
        id:           0,
        name:         pv.pharmacyName,
        specialty:    null,
        pharmacyName: null,
        area:         pv.area ?? (pv.areaName ? { id: 0, name: pv.areaName } : null),
      },
      item:    pv.items[0]?.item ?? null, // primary item for the map
      pharmItems: pv.items,               // all items, for the table
      likes:   pv.likes ?? [],
      _isDoubleVisit: pv.isDoubleVisit ?? false,
    }));
    } catch (pharmErr) {
      console.warn('[daily] PharmacyVisit query skipped:', pharmErr.message);
    }

    // Merge and sort by visitDate
    const allVisits = [...visitsWithFlag, ...pharmVisitsNorm]
      .sort((a, b) => new Date(a.visitDate).getTime() - new Date(b.visitDate).getTime());

    // List of distinct reps who have visits (for filter dropdown)
    // Also includes manager-as-rep entries where scientificRep is null
    const repMap = new Map();
    allVisits.forEach(v => {
      if (v.scientificRep && !repMap.has(v.scientificRep.id)) {
        repMap.set(v.scientificRep.id, v.scientificRep);
      } else if (!v.scientificRep && v.user) {
        // Manager's own visit — use negative userId as numeric id so frontend Number() works
        const key = -(v.user.id);
        if (!repMap.has(key)) {
          repMap.set(key, { id: key, name: v.user.displayName || v.user.username });
        }
      }
    });

    res.json({
      success: true,
      data: {
        visits: allVisits,
        reps: Array.from(repMap.values()),
        total: allVisits.length,
      },
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// POST /api/pharmacy-visits/:id/like  — toggle like (manager/admin only)
app.post('/api/pharmacy-visits/:id/like', async (req, res) => {
  try {
    const userId  = req.user?.id;
    const role    = req.user?.role;
    if (!userId || (role !== 'admin' && role !== 'manager')) return res.status(403).json({ error: 'Forbidden' });
    const visitId = parseInt(req.params.id);
    const existing = await prisma.pharmacyVisitLike.findUnique({ where: { visitId_userId: { visitId, userId } } });
    if (existing) {
      await prisma.pharmacyVisitLike.delete({ where: { visitId_userId: { visitId, userId } } });
    } else {
      await prisma.pharmacyVisitLike.create({ data: { visitId, userId } });
    }
    const likes = await prisma.pharmacyVisitLike.findMany({ where: { visitId }, select: { id: true, userId: true, user: { select: { id: true, username: true } } } });
    res.json({ liked: !existing, likes });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ── Catch-all: serve index.html for React Router (production) ─
if (process.env.NODE_ENV === 'production') {
  app.get('*', (req, res, next) => {
    if (req.path.startsWith('/api')) return next();
    // نفس سبب no-cache أعلاه: index.html هو ما يربط المستخدم بأسماء الحزم الحالية.
    res.setHeader('Cache-Control', 'no-cache');
    res.sendFile(path.join(distPath, 'index.html'));
  });
}

// ── Global Error Handler (must be last) ──────────────────────
app.use(errorHandler);

// ─── Seed admin user on first startup ────────────────────────
async function seedAdminIfNeeded() {
  try {
    const count = await prisma.user.count();
    if (count === 0) {
      const hash = await bcrypt.hash('1231234a', 10);
      const admin = await prisma.user.create({
        data: { username: 'admin', passwordHash: hash, role: 'admin' },
      });
      await Promise.all([
        prisma.area.updateMany({ where: { userId: null }, data: { userId: admin.id } }),
        prisma.item.updateMany({ where: { userId: null }, data: { userId: admin.id } }),
        prisma.medicalRepresentative.updateMany({ where: { userId: null }, data: { userId: admin.id } }),
        prisma.scientificRepresentative.updateMany({ where: { userId: null }, data: { userId: admin.id } }),
        prisma.uploadedFile.updateMany({ where: { userId: null }, data: { userId: admin.id } }),
        prisma.sale.updateMany({ where: { userId: null }, data: { userId: admin.id } }),
      ]);
      console.log('✓ Admin user created → username: admin  |  password: 1231234a');
    } else {
      // Update existing admin password if needed
      const adminUser = await prisma.user.findUnique({ where: { username: 'admin' } });
      if (adminUser) {
        const hash = await bcrypt.hash('1231234a', 10);
        await prisma.user.update({ where: { id: adminUser.id }, data: { passwordHash: hash } });
        console.log('✓ Admin password updated');
      }
    }
  } catch (e) {
    console.error('Seed error:', e.message);
  }
}

// In Vercel serverless, we export the app instead of calling listen
if (process.env.VERCEL) {
  seedAdminIfNeeded().catch(console.error);
} else {
  const PORT = process.env.PORT || 8080;
  // مخبأ التقارير الثقيلة: يُسترجع من القرص فوراً ويُحفظ دورياً وعند الإطفاء.
  startHeavyCachePersistence();
  app.listen(PORT, '0.0.0.0', async () => {
    console.log(`✓ الخادم يعمل على http://localhost:${PORT}`);
    console.log(`✓ الشبكة المحلية: http://0.0.0.0:${PORT}`);
    await seedAdminIfNeeded();
    // ضمان شركة رئيسية لكل مستخدم (backfill للبيانات القديمة) — idempotent وغير حابس
    ensurePrimaryCompanies()
      .then(n => { if (n) console.log(`✓ تم تعيين شركة رئيسية لـ ${n} مستخدم (backfill)`); })
      .catch(e => console.error('[ensurePrimaryCompanies]', e.message));
    // ملفات موظفي المكتب القديمة ← مشاركتها مع مديري المنتج في نفس المكتب (idempotent)
    backfillProductManagerFileShares()
      .then(n => { if (n) console.log(`✓ شورِكت ${n} ملف مع مديري المنتج (backfill)`); })
      .catch(e => console.error('[backfillProductManagerFileShares]', e.message));
    // ملف الكوديشن ← كل الأدوار المكتبية ومدراء الشركات في مكتبه ممن فاتتهم المشاركة (idempotent)
    backfillConditionFileShares()
      .then(n => { if (n) console.log(`✓ شورِك ملف الكوديشن مع ${n} حساب (backfill)`); })
      .catch(e => console.error('[backfillConditionFileShares]', e.message));
    renameConditionFiles()
      .then(n => { if (n) console.log(`✓ صُحّح اسم ${n} ملف لكوديشن («اللكوديشن»)`); })
      .catch(e => console.error('[renameConditionFiles]', e.message));
    // مسوقون سابقون صاروا موظفي مكتب وغيره: أزل علامة «فارمسي» عن سجل مندوبهم
    clearStaleMarketerKind()
      .catch(e => console.error('[clearStaleMarketerKind]', e.message));
    detachScientificFromMarketerManagers()
      .catch(e => console.error('[detachScientificFromMarketerManagers]', e.message));
    // المسوقون خارج فرق العلميين أولاً: مقاعدهم تُحرَّر قبل تسجيل العلميين (idempotent)
    detachMarketersFromTeams()
      .then(r => { if (r.assignments || r.leaders) console.log(`✓ أُخرج المسوقون من فرق المحافظات: ${r.assignments} تعيين، ${r.leaders} قائد، ${r.links} رابط`); })
      .catch(e => console.error('[detachMarketersFromTeams]', e.message))
      // مندوبون علميون لهم محافظات سلفاً ← تسجيلهم في فرق محافظاتهم (idempotent، إضافة فقط)
      .then(() => autoEnrollAllReps())
      .then(n => { if (n) console.log(`✓ سُجّل ${n} تعيين مندوب في فرق المحافظات (backfill)`); })
      .catch(e => console.error('[autoEnrollAllReps]', e.message))
      .then(() => cleanForeignManagerLinks())
      .catch(e => console.error('[cleanForeignManagerLinks]', e.message));
    // ملفات Stock القديمة لموظفي المكتب: تعميم على الزملاء الذين لم تكن أهدافاً بعد
    backfillSalesDataFileOfficeSync()
      .then(n => { if (n) console.log(`✓ تم تعميم ${n} ملف Stock على زملاء المكتب (backfill)`); })
      .catch(e => console.error('[backfillSalesDataFileOfficeSync]', e.message));
    // معلومات الزبون للملفات المرفوعة قبل ميزة الحجب بهذا الحقل — idempotent (MigrationFlag)
    // بعده (لا بالتوازي): طلبيات البوت/إكسل الكوديشن داخل ملفات ميركاتو ← ملف الكوديشن
    backfillMercatoManualRows()
      .then(n => { if (n) console.log(`✓ تم ترحيل ${n} صف فاتورة يدوية إلى شكل ميركاتو (backfill)`); })
      .catch(e => console.error('[backfillMercatoManualRows]', e.message))
      .then(() => migrateRowsToConditionFiles())
      .then(n => { if (n) console.log(`✓ نُقل ${n} صف طلبيات بوت/كوديشن إلى ملف الكوديشن`); })
      .catch(e => console.error('[migrateRowsToConditionFiles]', e.message));
    // سجلات سيرفي حوّلتها قاعدة تسمية قديمة إلى منطقة بمحافظة أخرى — عدّ فقط، بلا تغيير
    repairSurveyAreaProvince({ dryRun: true })
      .catch(e => console.error('[survey-area-province]', e.message));
    // زيارات مكرّرة بين ملفات استيراد مفعّلة رُفعت قبل ميزة منع التكرار — idempotent
    backfillVisitImportDuplicates()
      .then(n => { if (n) console.log(`✓ ${n} زيارة مكرّرة بين ملفات الاستيراد لن تُحسب مرتين`); })
      .catch(e => console.error('[backfillVisitImportDuplicates]', e.message));
    backfillCustomerInfoNorm()
      .then(n => { if (n) console.log(`✓ تم تعبئة معلومات الزبون لـ ${n} صف مبيعات قديم (backfill)`); })
      .catch(e => console.error('[backfillCustomerInfoNorm]', e.message));
    // محافظات العراق الـ18 — idempotent، لا يلمس أي تسمية عدّلها المدير
    startPharmacyAlertScheduler();
    startRepFollowupScheduler();
    startRetention(); // حذف نقاط الموقع (90 يوماً) والتسجيلات الصوتية (30 يوماً)
    // إرسال الطلبيات للمذاخر: مهلة الرد ⇒ «لا رد» / تحويل للمذخر البديل
    startDispatchTimers();
    // ربط دوفايد: سحب يومي لتقارير الزيارات إلى طابور المراجعة
    startDofiedScheduler();
    // مطابقة اليزن↔المكتب («بدون الفارمسي»): كل نطاق تغيّرت بصمته يُعاد بعد دقيقة من الإقلاع.
    startYazenMatchOnBoot();
    startRepSaleReconcile(); // تأكيد طلبيات المندوبين من الملفات والمذاخر
    backfillWarehouseWaIds();
    // رسائل كروبات المندوبين الصامتة قطعتها إعادة التشغيل أثناء قراءتها ← تُعاد
    resumeListenInbox()
      .then(n => { if (n) console.log(`✓ استؤنفت ${n} رسالة كروب مندوبين منقطعة`); })
      .catch(e => console.error('[resumeListenInbox]', e.message));
    backfillOrderSends().then(() => backfillWarehouseSeqs());
    // محادثات البوت: الرسائل القديمة بلا جهة ← تُنسب لصاحبها (مذخر/حساب/زبون حملة)
    backfillParties();
    // بطاقات المذاخر التلقائية: صور كروبات المذاخر المقروءة سابقاً ← عيّنات (مرة لكل مذخر)،
    // بعد دقيقتين كي لا تزاحم الإقلاع
    setTimeout(() => { backfillCardSamples().catch(e => console.error('[backfillCardSamples]', e?.message)); }, 120_000).unref?.();
    // فواتير صيدليات قطعتها إعادة التشغيل أثناء القراءة ← تُعاد
    resumePharmacyReads().catch(e => console.error('[resumePharmacyReads]', e.message));
    // حملات واتساب كانت قيد الإرسال لحظة إعادة التشغيل ← تُتابع
    resumeCampaigns()
      .then(n => { if (n) console.log(`✓ استؤنفت ${n} حملة واتساب`); })
      .catch(e => console.error('[resumeCampaigns]', e.message));
    // طلبيات تلكرام قطعتها إعادة التشغيل (نشر) أثناء قراءتها ← تُعاد قراءتها
    resumeInterruptedOrders()
      .then(n => { if (n) console.log(`✓ استؤنفت ${n} طلبية تلكرام منقطعة`); })
      .catch(e => console.error('[resumeInterruptedOrders]', e.message));
    seedProvinces(prisma)
      .then(async n => {
        console.log(`✓ المحافظات جاهزة (${n})`);
        const s = await seedSubProvinces(prisma);
        console.log(`✓ أقسام المحافظات جاهزة (${s})`);
        // منطقة باسم المحافظة نفسها تصطدم بحيّ (القادسية المحافظة ↔ القادسية/الكرخ)
        const fixed = await fixProvinceNamedAreaCollisions(prisma, mergeAreaInto);
        for (const f of fixed) console.log(`✓ فُصل تصادم الاسم: «${f.from}» (${f.province}) دُمج في «${f.into}» — أُعيد ${f.returnedSales} صف مبيعات لحيّه`);
        // سيرفي المحافظات منطقته المحافظة نفسها لا الحيّ — ترحيل الصفوف القديمة (idempotent)
        const moved = await migrateProvinceSurveyToProvinceAreas();
        if (moved.doctors || moved.pharmacies) console.log(`✓ سيرفي المحافظات: نُقل ${moved.doctors} طبيب و${moved.pharmacies} صيدلية لمنطقة محافظتهم`);
      })
      .catch(e => console.error('[seedProvinces]', e.message));
  });
}

export default app;
