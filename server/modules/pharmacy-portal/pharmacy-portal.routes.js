/**
 * أرشيف الصيدليات:
 *   /api/pharmacy-portal       — صاحب الصيدلية (تسجيل ذاتي، توكن مستقل)
 *   /api/pharmacy-links        — المندوب ومديره، ميزة اشتراك pharmacy_links
 *   /api/sa/pharmacy-accounts  — الماستر أدمن: إيقاف حساب، كلمة مرور جديدة، فتح/إيقاف التسجيل
 */
import { Router } from 'express';
import multer from 'multer';
import prisma from '../../lib/prisma.js';
import { AppError } from '../../middleware/errorHandler.js';
import { requireMasterAdmin } from '../../middleware/superAdminMiddleware.js';
import { userFeatureOn } from '../../lib/userFeatures.js';
import * as auth from './pharmacy-portal.auth.js';
import * as svc from './pharmacy-portal.service.js';
import * as share from './pharmacy-portal.share.js';
import { addInvoice, imagePath, retryInvoice, DAILY_PER_ACCOUNT, DAILY_TOTAL } from './pharmacy-portal.reader.js';

export const FEATURE_KEY = 'pharmacy_links';

const run = (fn) => async (req, res) => {
  try {
    const data = await fn(req, res);
    if (!res.headersSent) res.json({ success: true, data: data ?? null });
  } catch (e) {
    const known = e instanceof AppError;
    if (!known) console.error('[pharmacy-portal]', e);
    if (!res.headersSent) res.status(known ? e.statusCode : 500).json({ error: known ? e.message : 'حدث خطأ، حاول مرة أخرى.', code: known ? e.code : undefined });
  }
};
const idOf = (req) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id < 1 || id > 2147483647) throw new AppError('رقم غير صالح.', 400);
  return id;
};
const sendImage = (res, file) => new Promise((done, fail) => {
  res.setHeader('Cache-Control', 'private, max-age=86400');
  res.type('jpeg').sendFile(imagePath(file), { cacheControl: false }, (e) => (e && !res.headersSent ? fail(new AppError('الصورة غير موجودة.', 404)) : done()));
});
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 6 * 1024 * 1024, files: 1 } }).single('image');
const uploadImage = (req, res, next) => upload(req, res, (e) => (e ? res.status(400).json({ error: e.code === 'LIMIT_FILE_SIZE' ? 'الصورة كبيرة جداً.' : 'تعذّر استلام الصورة.' }) : next()));

// ── صاحب الصيدلية ───────────────────────────────────────────
export const portalRoutes = Router();
{
  const r = portalRoutes;
  const acc = (req) => req.pharmacy.id;
  r.get('/signup', run(async () => ({ open: await auth.signupOpen() })));
  r.post('/register', run(auth.register));
  r.post('/login', run(auth.login));
  r.use(auth.requirePharmacy);
  r.get('/me', run(async (req) => ({ account: auth.publicAccount(req.pharmacy), ...await svc.home(acc(req)) })));
  r.put('/me', run(auth.updateProfile));
  r.post('/password', run(auth.changePassword));

  r.get('/invoices', run(req => svc.listInvoices(acc(req), req.query)));
  r.post('/invoices', uploadImage, run(async req => ({ id: await addInvoice(acc(req), req.file?.buffer) })));
  r.get('/invoices/:id', run(req => svc.getInvoice(acc(req), idOf(req))));
  r.patch('/invoices/:id', run(req => svc.updateInvoice(acc(req), idOf(req), req.body)));
  r.delete('/invoices/:id', run(req => svc.deleteInvoice(acc(req), idOf(req))));
  r.post('/invoices/:id/retry', run(req => retryInvoice(acc(req), idOf(req))));
  r.get('/invoices/:id/image', run(async (req, res) => sendImage(res, await svc.invoiceImage(acc(req), idOf(req)))));
  r.post('/invoices/:id/lines', run(req => svc.addLine(acc(req), idOf(req), req.body)));
  r.patch('/lines/:id', run(req => svc.updateLine(acc(req), idOf(req), req.body)));
  r.delete('/lines/:id', run(req => svc.deleteLine(acc(req), idOf(req))));
  r.put('/lines/:id/bonus', run(req => svc.setBonus(acc(req), idOf(req), req.body)));
  r.post('/lines/:id/remind', run(req => svc.remind(acc(req), idOf(req))));
  r.put('/lines/:id/received', run(req => svc.setReceived(acc(req), idOf(req), req.body?.received !== false)));
  r.get('/items', run(req => svc.listItems(acc(req), req.query)));
  r.get('/bonuses', run(req => svc.listBonuses(acc(req))));

  r.get('/links', run(req => share.accountLinks(acc(req))));
  r.post('/links/preview', run(req => share.previewRep(acc(req), req.body?.code)));
  r.post('/links', run(req => share.linkRep(acc(req), req.body?.code, req.body?.shareImage)));
  r.patch('/links/:id', run(req => share.updateLink(acc(req), idOf(req), req.body)));
  r.delete('/links/:id', run(req => share.removeLink(acc(req), idOf(req))));
}

// ── المندوب ومديره ──────────────────────────────────────────
export const repRoutes = Router();
{
  const r = repRoutes;
  r.use(async (req, res, next) => {
    try {
      const u = req.user?.id ? await prisma.user.findUnique({ where: { id: req.user.id }, select: { id: true, role: true, officeId: true, isActive: true, permissions: true } }) : null;
      if (!u?.isActive || !userFeatureOn(u, FEATURE_KEY, { optIn: true })) return res.status(403).json({ error: 'صفحة «صيدلياتي والبونص» غير مفعّلة لحسابك.' });
      req.viewer = u;
      next();
    } catch (e) { next(e); }
  });
  const rep = (req) => {
    if (!share.REP_ROLES.includes(req.viewer.role)) throw new AppError('الربط بالصيدليات للمندوبين.', 403);
    return req.viewer.id;
  };
  r.get('/', run(async (req) => {
    const days = Math.min(730, Math.max(1, parseInt(req.query.days, 10) || 90));
    const isRep = share.REP_ROLES.includes(req.viewer.role);
    return { isRep, code: isRep ? await share.myCode(req.viewer.id) : null, ...await share.repOverview(req.viewer, days) };
  }));
  r.post('/request', run(req => share.requestLink(rep(req), req.body?.code)));
  r.delete('/links/:id', run(req => share.cancelLink(rep(req), idOf(req))));
  r.put('/lines/:id/delivered', run(req => share.markDelivered(rep(req), idOf(req), req.body?.delivered !== false)));
  r.get('/invoices/:id/image', run(async (req, res) => sendImage(res, await share.repImage(req.viewer, idOf(req)))));
}

// ── الماستر أدمن ────────────────────────────────────────────
export const saRoutes = Router();
{
  const r = saRoutes;
  r.use(requireMasterAdmin);
  r.get('/', run(async () => {
    const since = new Date(Date.now() - 24 * 3600_000);
    const [accounts, today, open] = await Promise.all([
      prisma.pharmacyAccount.findMany({
        orderBy: { id: 'desc' }, take: 2000,
        select: { id: true, code: true, name: true, ownerName: true, phone: true, province: true, area: true, isActive: true, lastSeenAt: true, createdAt: true,
          _count: { select: { invoices: true, links: { where: { status: 'active' } } } } },
      }),
      prisma.pharmacyInvoice.count({ where: { createdAt: { gte: since } } }),
      auth.signupOpen(),
    ]);
    return { signupOpen: open, today, dailyTotal: DAILY_TOTAL, dailyPerAccount: DAILY_PER_ACCOUNT, accounts: accounts.map(({ _count, ...a }) => ({ ...a, invoices: _count.invoices, links: _count.links })) };
  }));
  r.put('/signup', run(req => auth.setSignupOpen(req.body?.open === true)));
  r.put('/:id', run(async (req) => {
    const id = idOf(req);
    if (!await prisma.pharmacyAccount.findUnique({ where: { id }, select: { id: true } })) throw new AppError('الحساب غير موجود.', 404);
    if (typeof req.body?.isActive === 'boolean') await prisma.pharmacyAccount.update({ where: { id }, data: { isActive: req.body.isActive } });
    if (req.body?.password) await auth.setPassword(id, req.body.password);
  }));
}
