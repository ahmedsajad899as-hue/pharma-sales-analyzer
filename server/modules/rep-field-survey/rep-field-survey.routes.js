import { Router } from 'express';
import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import { fileURLToPath } from 'url';
import multer from 'multer';
import * as ctrl from './rep-field-survey.controller.js';
import * as svc from './rep-field-survey.service.js';
import * as dup from './rep-field-survey.duplicates.js';
import * as smart from './rep-field-survey.smart.js';
import { repTrack, trackReps } from './survey-track.js';

// صور الواجهة: تُضغط في المتصفح (~150KB)، والحدّ هنا حارس فقط — القرص ضيّق.
// الاسم عشوائي لأن /uploads يُخدم بلا مصادقة.
export const PHOTO_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..', 'uploads', 'rep-survey');
const photoUpload = multer({
  storage: multer.diskStorage({
    destination: (_req, _file, cb) => { fs.mkdirSync(PHOTO_DIR, { recursive: true }); cb(null, PHOTO_DIR); },
    filename: (_req, _file, cb) => cb(null, `${crypto.randomBytes(16).toString('hex')}.jpg`),
  }),
  limits: { fileSize: 3 * 1024 * 1024 },
  fileFilter: (_req, file, cb) => cb(null, /^image\//.test(file.mimetype)),
});

const router = Router();

router.get('/entries',     ctrl.listEntries);
router.post('/doctors',    ctrl.createDoctor);
router.post('/pharmacies', ctrl.createPharmacy);
router.post('/entries/merge', ctrl.mergeEntries);
router.patch('/entries/:id', ctrl.updateEntry);
router.delete('/entries/:id', ctrl.deleteEntry);
router.post('/entries/:id/confirm', ctrl.confirmEntry);
router.post('/entries/:id/close', ctrl.closeEntry);
router.post('/photo', photoUpload.single('photo'), ctrl.uploadPhoto);
router.get('/confirmations',  ctrl.listConfirmations);
router.post('/confirmations/:id/review', ctrl.reviewConfirmation);
router.post('/areas/rename', ctrl.renameArea);
router.get('/areas/catalog', ctrl.areaCatalog);
router.post('/areas/link', ctrl.linkArea);
router.post('/areas/sub-areas', ctrl.setSubAreas);
router.post('/specialties/auto-merge', ctrl.autoMergeSpecialties);
const send = (fn) => async (req, res, next) => { try { res.json({ success: true, data: await fn(req.user, req.body ?? {}) }); } catch (err) { next(err); } };
router.get('/areas/mine',          send(svc.mySurveyAreas));
router.post('/areas/extra',        send(svc.addExtraSurveyArea));
router.post('/areas/extra/remove', send(svc.removeExtraSurveyArea));
router.get('/not-same',          send(dup.listNotSame));
router.post('/not-same',         send(dup.addNotSame));
router.post('/not-same/restore', send(dup.removeNotSame));
// إلغاء التكرار الذكي: معاينة ← حكم الذكاء ← دمج دفعات ← تراجع
router.post('/smart/plan',  send(smart.planMerge));
router.post('/smart/judge', send(smart.judge));
router.post('/smart/notes', send(smart.tidyNotes));
router.post('/smart/apply', send(smart.applyMerge));
router.get('/smart/runs',   send(smart.listRuns));
router.post('/smart/undo',  send(smart.undoRun));
// «مسار المندوب» على الشوارع — موظف المكتب المفعّلة له rep_survey_track
const read = (fn) => async (req, res, next) => { try { res.json({ success: true, data: await fn(req.user, req.query) }); } catch (err) { next(err); } };
router.get('/track/reps', read(trackReps));
router.get('/name-check', read(svc.checkName));
router.get('/track',      read(repTrack));
router.get('/compare',        ctrl.compare);
router.post('/compare/merge', ctrl.compareMerge);

export default router;
