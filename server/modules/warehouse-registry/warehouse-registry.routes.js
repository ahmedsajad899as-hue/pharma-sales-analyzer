/**
 * قاعدة المذاخر:
 *   /api/warehouse-registry      — موظف المكتب (مكتبه هو)
 *   /api/sa/warehouse-registry   — السوبر أدمن (?officeId=)
 * التعديل لهذين فقط (قرار 2026-12-12).
 */
import { Router } from 'express';
import prisma from '../../lib/prisma.js';
import { requireSuperAdmin } from '../../middleware/superAdminMiddleware.js';
import * as svc from './warehouse-registry.service.js';
import { userFeatureOn } from '../../lib/userFeatures.js';

export const FEATURE_KEY = 'warehouse_registry';

const wrap = (fn) => async (req, res) => {
  try { await fn(req, res); }
  catch (err) {
    if (!(err instanceof svc.RegistryError)) console.error('[wh-registry]', err);
    res.status(err.status || 500).json({ success: false, error: err.message || 'خطأ' });
  }
};

function mount(router, ctxOf) {
  router.get('/', wrap(async (req, res) => { const c = await ctxOf(req); res.json({ success: true, ...(await svc.list(c.officeId)) }); }));
  router.get('/suggestions', wrap(async (req, res) => { const c = await ctxOf(req); res.json({ success: true, ...(await svc.suggestions(c.officeId)) }); }));
  router.get('/stock-files', wrap(async (req, res) => { const c = await ctxOf(req); res.json({ success: true, files: await svc.stockFiles(c.officeId) }); }));
  // noLoose: «اسم|محافظة» لتوحيدات بالتشابه رفضها المستخدم (المعاينة POST لتحملها)
  const looseOpts = (req) => ({ noLoose: Array.isArray(req.body?.noLoose) ? req.body.noLoose.slice(0, 500) : [] });
  router.get('/stock-files/:fileId/preview', wrap(async (req, res) => { const c = await ctxOf(req); res.json({ success: true, ...(await svc.stockFilePreview(c.officeId, req.params.fileId)) }); }));
  router.post('/stock-files/:fileId/preview', wrap(async (req, res) => { const c = await ctxOf(req); res.json({ success: true, ...(await svc.stockFilePreview(c.officeId, req.params.fileId, looseOpts(req))) }); }));
  router.post('/stock-files/:fileId/apply', wrap(async (req, res) => { const c = await ctxOf(req); res.json({ success: true, ...(await svc.stockFileApply(c.officeId, c.userId, req.params.fileId, looseOpts(req))) }); }));
  router.get('/province-fixes', wrap(async (req, res) => { const c = await ctxOf(req); res.json({ success: true, ...(await svc.provinceFixesPreview(c.officeId)) }); }));
  router.post('/province-fixes/apply', wrap(async (req, res) => { const c = await ctxOf(req); res.json({ success: true, ...(await svc.applyProvinceFixes(c.officeId)) }); }));
  router.post('/suggestions/ai', wrap(async (req, res) => { const c = await ctxOf(req); res.json({ success: true, ...(await svc.aiSuggestions(c.officeId)) }); }));
  router.post('/bulk', wrap(async (req, res) => { const c = await ctxOf(req); res.json({ success: true, ...(await svc.applyBulk(c.officeId, c.userId, req.body)) }); }));
  router.post('/', wrap(async (req, res) => { const c = await ctxOf(req); res.json({ success: true, data: await svc.create(c.officeId, c.userId, req.body) }); }));
  router.put('/:id', wrap(async (req, res) => { const c = await ctxOf(req); res.json({ success: true, data: await svc.update(c.officeId, req.params.id, req.body) }); }));
  router.post('/:id/alias', wrap(async (req, res) => { const c = await ctxOf(req); res.json({ success: true, data: await svc.addAlias(c.officeId, req.params.id, req.body?.alias) }); }));
  return router;
}

// موظف المكتب — المصادقة من بوابة /api العامة (requireAuth)
export const userRouter = mount(Router(), async (req) => {
  if (req.user?.role !== 'office_employee') throw new svc.RegistryError('قاعدة المذاخر لموظف المكتب فقط', 403);
  const u = await prisma.user.findUnique({ where: { id: req.user.id } });
  if (!u?.isActive || !userFeatureOn(u, FEATURE_KEY, { optIn: true })) throw new svc.RegistryError('صفحة «قاعدة المذاخر» غير مفعّلة لحسابك', 403);
  if (u?.officeId == null) throw new svc.RegistryError('حسابك غير مرتبط بمكتب', 400);
  return { officeId: u.officeId, userId: req.user.id };
});

// السوبر أدمن — أي مكتب
const sa = Router();
sa.use(requireSuperAdmin);
sa.get('/offices', wrap(async (_req, res) => {
  const offices = await prisma.scientificOffice.findMany({ select: { id: true, name: true }, orderBy: { name: 'asc' } });
  res.json({ success: true, offices });
}));
export const saRouter = mount(sa, async (req) => {
  const officeId = Number(req.query.officeId ?? req.body?.officeId);
  if (!Number.isInteger(officeId) || officeId <= 0) throw new svc.RegistryError('اختر المكتب', 400);
  return { officeId, userId: null };
});
