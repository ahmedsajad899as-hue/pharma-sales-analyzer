/**
 * قاعدة الزبائن (صيدليات + مذاخر):
 *   /api/client-registry      — موظف المكتب (مكتبه هو)، ميزة اشتراك client_registry
 *   /api/sa/client-registry   — السوبر أدمن (?officeId=)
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

function mount(router, ctxOf) {
  const on = (method, path, fn) => router[method](path, wrap(async (req, res) => {
    const out = await fn(await ctxOf(req), req);
    res.json({ success: true, ...(out ?? {}) });
  }));
  on('get', '/', (c, req) => {
    if (req.query.fresh === '1') svc.refresh(c.officeId);
    return svc.overview(c.officeId, c.userId, req.query);
  });
  on('get', '/unlinked', c => svc.unlinked(c.officeId));
  on('get', '/duplicates', c => svc.duplicates(c.officeId));
  on('get', '/warehouses', (c, req) => svc.warehouses(c.officeId, c.userId, req.query));
  on('put', '/warehouses/:id', (c, req) => svc.updateWarehouse(c.officeId, req.params.id, req.body));
  on('post', '/link', (c, req) => svc.linkName(c.officeId, c.userId, req.body));
  on('delete', '/names/:id', (c, req) => svc.unlinkName(c.officeId, req.params.id));
  on('post', '/bulk', (c, req) => svc.bulk(c.officeId, c.userId, req.body));
  on('post', '/merge', (c, req) => svc.merge(c.officeId, c.userId, req.body ?? {}));
  on('post', '/not-same', (c, req) => svc.notSame(c.officeId, req.body ?? {}));
  on('post', '/', (c, req) => svc.create(c.officeId, c.userId, req.body));
  on('get', '/:id', (c, req) => svc.profile(c.officeId, c.userId, req.params.id, req.query));
  on('put', '/:id', (c, req) => svc.update(c.officeId, c.userId, req.params.id, req.body));
  on('post', '/:id/unmerge', (c, req) => svc.unmerge(c.officeId, c.userId, req.params.id));
  return router;
}

export const userRouter = mount(Router(), async (req) => {
  if (req.user?.role !== 'office_employee') throw new svc.ClientError('قاعدة الزبائن لموظف المكتب فقط', 403);
  const u = await prisma.user.findUnique({ where: { id: req.user.id }, select: { isActive: true, officeId: true, permissions: true } });
  if (!u?.isActive || !userFeatureOn(u, FEATURE_KEY, { optIn: true })) throw new svc.ClientError('صفحة «قاعدة الزبائن» غير مفعّلة لحسابك', 403);
  if (u.officeId == null) throw new svc.ClientError('حسابك غير مرتبط بمكتب', 400);
  return { officeId: u.officeId, userId: req.user.id };
});

const sa = Router();
sa.use(requireSuperAdmin);
sa.get('/offices', wrap(async (_req, res) => {
  res.json({ success: true, offices: await prisma.scientificOffice.findMany({ select: { id: true, name: true }, orderBy: { name: 'asc' } }) });
}));
export const saRouter = mount(sa, async (req) => {
  const officeId = Number(req.query.officeId);
  if (!Number.isInteger(officeId) || officeId <= 0) throw new svc.ClientError('اختر المكتب', 400);
  return { officeId, userId: null };
});
