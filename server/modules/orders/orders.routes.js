import { Router } from 'express';
import * as ctrl from './orders.controller.js';

const router = Router();

// JWT مطلوب لكل ما تحت /api (بوابة server/index.js) — لا تخطّي هنا.
// ترتيب حسّاس: '/pending/count' قبل '/pending/:id' وإلا التقط :id القيمة 'count'.
router.get   ('/scientific-reps',        ctrl.listScientificReps);
router.get   ('/catalog-suggest',        ctrl.catalogSuggest);
router.post  ('/refresh-row',            ctrl.refreshRow);
router.post  ('/learn',                  ctrl.learnFromReview);
router.get   ('/helpers',                ctrl.getHelpers);
router.put   ('/helpers',                ctrl.putHelpers);
router.get   ('/manager-visibility',     ctrl.getManagerVisibility);
router.put   ('/manager-visibility',     ctrl.putManagerVisibility);
router.get   ('/pending/count',          ctrl.getPendingCount);
router.get   ('/pending',                ctrl.listPending);
router.post  ('/pending/cancel-many',    ctrl.deletePendingMany);
router.get   ('/pending/:id',            ctrl.getPending);
router.get   ('/pending/:id/image/:idx', ctrl.getPendingImage);
router.post  ('/pending/:id/sender-name', ctrl.renamePendingSenderCtrl);
router.delete('/pending/:id',            ctrl.deletePending);

export default router;
