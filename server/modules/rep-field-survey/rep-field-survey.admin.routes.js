// /api/super-admin/rep-field-survey — سيرفي المندوبين للسوبر أدمن (ماستر فقط)
import { Router } from 'express';
import { requireMasterAdmin } from '../../middleware/superAdminMiddleware.js';
import * as svc from './rep-field-survey.service.js';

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

export default router;
