// صفحة «مصاريف الذكاء» — المصادقة من app.use('/api', requireAuth)، والميزة (ai_costs، اشتراك) تُفحص هنا.
import { Router } from 'express';
import prisma from '../../lib/prisma.js';
import { userFeatureOn } from '../../lib/userFeatures.js';
import { buildCostReport, FEATURE_KEY } from '../../lib/aiBilling.js';

const router = Router();

router.get('/', async (req, res) => {
  try {
    const user = req.user?.id
      ? await prisma.user.findUnique({ where: { id: req.user.id }, select: { isActive: true, permissions: true } }) : null;
    if (!user?.isActive || !userFeatureOn(user, FEATURE_KEY, { optIn: true })) {
      return res.status(403).json({ error: 'صفحة «مصاريف الذكاء» غير مفعّلة لحسابك.' });
    }
    res.json({ success: true, data: await buildCostReport(req.query.month) });
  } catch (e) {
    console.error('[ai-costs]', e);
    res.status(500).json({ error: 'تعذّر جلب المصاريف' });
  }
});

export default router;
