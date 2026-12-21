import { Router } from 'express';
import multer from 'multer';
import { requireAuth } from '../../middleware/authMiddleware.js';
import * as svc from './roleplay.service.js';

// محاكاة الزيارة — الميزة (roleplay) والدور يُتحقَّق منهما في loadActor لكل طلب.
const router = Router();
router.use(requireAuth);

const mem = (ok) => multer({
  storage: multer.memoryStorage(), limits: { fileSize: 15 * 1024 * 1024, files: 1 },
  fileFilter: (_req, f, cb) => cb(null, ok.test(f.mimetype)),
});
const cardFile = mem(/^(image\/(jpeg|png|webp)|application\/pdf)$/);
const audioFile = mem(/^audio\//);

const send = (fn) => async (req, res, next) => {
  try { res.json({ success: true, data: await fn(await svc.loadActor(req.user.id), req) }); } catch (err) { next(err); }
};
const id = (req) => { const n = Number(req.params.id); return Number.isInteger(n) && n > 0 && n < 2 ** 31 ? n : null; };

router.get('/bootstrap',              send((u) => svc.bootstrap(u)));
router.get('/cards/:id',              send((u, r) => svc.getCard(u, id(r))));
router.put('/cards/:id',              send((u, r) => svc.saveCard(u, id(r), r.body)));
router.post('/cards/:id/draft',       cardFile.single('file'), send((u, r) => svc.draftCard(u, id(r), { text: r.body?.text, file: r.file })));
router.get('/sessions',               send((u, r) => svc.listSessions(u, r.query)));
router.post('/sessions',              send((u, r) => svc.startSession(u, r.body)));
router.get('/sessions/:id',           send((u, r) => svc.getSession(u, id(r))));
router.post('/sessions/:id/say',      send((u, r) => svc.textTurn(u, id(r), r.body)));
router.post('/sessions/:id/audio',    audioFile.single('audio'), send((u, r) => svc.saveAudio(u, id(r), r.file)));
router.post('/sessions/:id/finish',   send((u, r) => svc.finishSession(u, id(r), r.body)));
router.post('/sessions/:id/evaluate', send((u, r) => svc.retryEvaluation(u, id(r))));
router.get('/sessions/:id/audio', async (req, res, next) => {
  try {
    const file = await svc.audioPath(await svc.loadActor(req.user.id), id(req));
    res.sendFile(file, { headers: { 'Cache-Control': 'private, no-store' } }, (err) => { if (err && !res.headersSent) next(err); });
  } catch (err) { next(err); }
});
router.get('/team',                   send((u) => svc.teamSummary(u)));
router.get('/exams',                  send((u) => svc.listExams(u)));
router.post('/exams',                 send((u, r) => svc.createExam(u, r.body)));
router.delete('/exams/:id',           send((u, r) => svc.cancelExam(u, id(r))));

export default router;
