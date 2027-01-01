import { Router } from 'express';
import { getConsent, setConsent, saveLocation, getLocations, deleteLocations } from './tracking.controller.js';

const router = Router();

router.get('/consent',      getConsent);
router.put('/consent',      setConsent);
router.post('/location',    saveLocation);
router.get('/locations',    getLocations);
router.delete('/locations', deleteLocations);

export default router;
