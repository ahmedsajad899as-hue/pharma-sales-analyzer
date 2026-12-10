// /api/super-admin/rep-field-survey — سيرفي المندوبين للسوبر أدمن (ماستر فقط)
import { Router } from 'express';
import { requireMasterAdmin } from '../../middleware/superAdminMiddleware.js';
import * as svc from './rep-field-survey.service.js';
import * as camp from './rep-field-survey.campaign.js';

const router = Router();
router.use(requireMasterAdmin);

const idOf = (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) { res.status(400).json({ success: false, message: 'معرّف غير صالح' }); return null; }
  return id;
};

router.get('/stats', async (req, res, next) => {
  try { res.json({ success: true, data: await svc.adminStats() }); } catch (err) { next(err); }
});

// إعداد عام: إخفاء أسماء المندوبين السابقين من سجلات المندوب (مفعّل افتراضياً)
router.get('/settings', async (req, res, next) => {
  try { res.json({ success: true, data: { hidePeerNames: await svc.isHidePeerNamesOn() } }); } catch (err) { next(err); }
});
router.put('/settings', async (req, res, next) => {
  try {
    const data = {};
    if (typeof req.body?.hidePeerNames === 'boolean') data.hidePeerNames = await svc.setHidePeerNames(req.body.hidePeerNames);
    else data.hidePeerNames = await svc.isHidePeerNamesOn();
    res.json({ success: true, data });
  } catch (err) { next(err); }
});

router.get('/entries', async (req, res, next) => {
  try { res.json({ success: true, data: await svc.adminListEntries() }); } catch (err) { next(err); }
});

router.patch('/entries/:id', async (req, res, next) => {
  try {
    const id = idOf(req, res); if (id == null) return;
    res.json({ success: true, data: await svc.adminUpdateEntry(id, req.body ?? {}) });
  } catch (err) { next(err); }
});

router.delete('/entries/:id', async (req, res, next) => {
  try {
    const id = idOf(req, res); if (id == null) return;
    res.json({ success: true, data: await svc.adminDeleteEntry(id) });
  } catch (err) { next(err); }
});

// مقارنة سيرفي مندوب بالسيرفي السابق لمناطقه + دمج زوج (نفس خدمة المدير، بلا قيد فريق)
const SA_VIEWER = { id: null, role: 'admin' };
router.get('/compare', async (req, res, next) => {
  try {
    const repUserId = Number(req.query.repUserId);
    if (!Number.isInteger(repUserId) || repUserId <= 0) return res.status(400).json({ success: false, message: 'اختر مندوباً' });
    res.json({ success: true, data: await svc.compareRepSurvey(SA_VIEWER, repUserId) });
  } catch (err) { next(err); }
});
router.post('/compare/merge', async (req, res, next) => {
  try { res.json({ success: true, data: await svc.mergeComparedEntries(SA_VIEWER, req.body ?? {}) }); } catch (err) { next(err); }
});

// سجل التأكيدات + مراجعة تعديلات المندوبين (اعتماد / إلغاء وإرجاع القديم)
router.get('/confirmations', async (req, res, next) => {
  try {
    const status = ['pending', 'approved', 'reverted', 'none', 'changes'].includes(req.query.status) ? req.query.status : null;
    res.json({ success: true, data: await svc.listConfirmations(SA_VIEWER, { status }) });
  } catch (err) { next(err); }
});
router.post('/confirmations/:id/review', async (req, res, next) => {
  try {
    const id = idOf(req, res); if (id == null) return;
    res.json({ success: true, data: await svc.reviewConfirmation(SA_VIEWER, id, req.body ?? {}) });
  } catch (err) { next(err); }
});

// ── حملة السيرفي الشامل: الفترة + لوحة المتابعة ──
router.get('/campaigns', async (req, res, next) => {
  try { res.json({ success: true, data: await camp.listCampaigns() }); } catch (err) { next(err); }
});
router.post('/campaigns', async (req, res, next) => {
  try { res.json({ success: true, data: await camp.saveCampaign(req.body ?? {}) }); } catch (err) { next(err); }
});
router.delete('/campaigns/:id', async (req, res, next) => {
  try {
    const id = idOf(req, res); if (id == null) return;
    res.json({ success: true, data: await camp.deleteCampaign(id) });
  } catch (err) { next(err); }
});
router.get('/campaigns/:id/dashboard', async (req, res, next) => {
  try {
    const id = idOf(req, res); if (id == null) return;
    res.json({ success: true, data: await camp.campaignDashboard(id) });
  } catch (err) { next(err); }
});

export default router;
