/**
 * قاعدة الزبائن العامة (صيدليات + أطباؤها + مذاخر المكتب):
 *   /api/client-registry      — المكاتب ومدراء الشركات، ميزة اشتراك client_registry: عرض وإضافة وتعديل
 *   /api/sa/client-registry   — السوبر أدمن (?officeId= اختياري): + المصادر والدمج والسجل
 */
import { Router } from 'express';
import prisma from '../../lib/prisma.js';
import { requireSuperAdmin } from '../../middleware/superAdminMiddleware.js';
import { userFeatureOn } from '../../lib/userFeatures.js';
import * as svc from './client-registry.service.js';

export const FEATURE_KEY = 'client_registry';

const wrap = (fn) => async (req, res) => {
  try { await fn(req, res); }
  catch (err) {
    const known = err instanceof svc.ClientError;
    if (!known) console.error('[client-registry]', err);
    res.status(err.status || 500).json({ success: false, error: known ? err.message : 'تعذّر تنفيذ الطلب' });
  }
};

function mount(router, ctxOf, admin = false) {
  const on = (method, path, fn) => router[method](path, wrap(async (req, res) => {
    const ctx = await ctxOf(req);
    if (req.query.fresh === '1') svc.refresh();
    if (method === 'get') await svc.syncSales(); // أسماء ملفات المبيعات الجديدة تدخل قبل العرض
    const out = await fn(ctx, req);
    res.json({ success: true, ...(out ?? {}) });
  }));
  on('get', '/', (c, req) => svc.overview(c, req.query));
  on('get', '/unlinked', c => svc.unlinked(c));
  on('get', '/doctors', () => svc.doctors());
  on('post', '/doctors', (c, req) => svc.saveDoctor(c, null, req.body));
  on('put', '/doctors/:id', (c, req) => svc.saveDoctor(c, req.params.id, req.body));
  on('get', '/warehouses', (c, req) => svc.warehouses(c, req.query));
  on('put', '/warehouses/:id', (c, req) => svc.updateWarehouse(c, req.params.id, req.body));
  on('post', '/link', (c, req) => svc.linkName(c, req.body));
  on('delete', '/names/:id', (c, req) => svc.unlinkName(c, req.params.id));
  on('post', '/bulk', (c, req) => svc.bulk(c, req.body));
  on('post', '/', (c, req) => svc.create(c, req.body));
  // ما يغيّر القاعدة المشتركة على الجميع: السوبر أدمن وحده
  if (admin) {
    on('get', '/duplicates', () => svc.duplicates());
    on('post', '/merge', (c, req) => svc.merge(c, req.body));
    on('post', '/not-same', (_c, req) => svc.notSame(req.body));
    on('post', '/:id/unmerge', (c, req) => svc.unmerge(c, req.params.id));
    on('get', '/doctors/duplicates', () => svc.doctorDuplicates());
    on('post', '/doctors/merge', (c, req) => svc.mergeDoctors(c, req.body));
    on('post', '/doctors/not-same', (_c, req) => svc.notSameDoctors(req.body));
    on('post', '/doctors/:id/unmerge', (c, req) => svc.unmergeDoctor(c, req.params.id));
    on('get', '/sources', c => svc.sources(c));
    on('post', '/imports', (c, req) => svc.importFile(c, req.body));
    on('delete', '/imports/:id', (_c, req) => svc.deleteImport(req.params.id));
    on('get', '/history', (_c, req) => svc.history(req.query));
    on('post', '/history/:id/undo', (_c, req) => svc.undo(req.params.id));
  }
  on('get', '/:id', (c, req) => svc.profile(c, req.params.id, req.query));
  on('put', '/:id', (c, req) => svc.update(c, req.params.id, req.body));
  return router;
}

const ROLES = new Set(['office_employee', 'office_manager', 'office_hr', 'company_manager']);
export const userRouter = mount(Router(), async (req) => {
  const u = await prisma.user.findUnique({ where: { id: req.user.id }, select: { isActive: true, role: true, officeId: true, permissions: true } });
  if (!ROLES.has(u?.role)) throw new svc.ClientError('قاعدة الزبائن للمكاتب ومدراء الشركات', 403);
  if (!u.isActive || !userFeatureOn(u, FEATURE_KEY, { optIn: true })) throw new svc.ClientError('صفحة «قاعدة الزبائن» غير مفعّلة لحسابك', 403);
  if (u.officeId == null && u.role !== 'company_manager') throw new svc.ClientError('حسابك غير مرتبط بمكتب', 400);
  return { sa: false, role: u.role, officeId: u.officeId, userId: req.user.id };
});

const sa = Router();
sa.use(requireSuperAdmin);
sa.get('/offices', wrap(async (_req, res) => {
  res.json({ success: true, offices: await prisma.scientificOffice.findMany({ select: { id: true, name: true }, orderBy: { name: 'asc' } }) });
}));
export const saRouter = mount(sa, async (req) => {
  const officeId = Number(req.query.officeId);
  return { sa: true, role: 'super_admin', userId: null, officeId: Number.isInteger(officeId) && officeId > 0 ? officeId : null };
}, true);
