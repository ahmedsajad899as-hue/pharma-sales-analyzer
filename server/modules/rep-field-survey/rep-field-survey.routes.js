import { Router } from 'express';
import * as ctrl from './rep-field-survey.controller.js';

const router = Router();

router.get('/entries',     ctrl.listEntries);
router.post('/doctors',    ctrl.createDoctor);
router.post('/pharmacies', ctrl.createPharmacy);
router.patch('/entries/:id', ctrl.updateEntry);
router.delete('/entries/:id', ctrl.deleteEntry);
router.post('/entries/:id/confirm', ctrl.confirmEntry);
router.get('/compare',        ctrl.compare);
router.post('/compare/merge', ctrl.compareMerge);

export default router;
