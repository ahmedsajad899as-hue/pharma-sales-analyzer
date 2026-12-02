/**
 * Office Stock Routes — «ستوك المكتب»
 * المصادقة موروثة من بوابة app.use('/api', requireAuth) في server/index.js،
 * والميزة (office_stock، اشتراك) يُتحقَّق منها داخل الكنترولر.
 */

import { Router } from 'express';
import multer from 'multer';
import { overview, itemDetail, extract, commit, update, remove } from './office-stock.controller.js';

const router = Router();

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 20 * 1024 * 1024 },
  fileFilter: (_req, file, cb) => {
    if (file.originalname.match(/\.(xlsx|xls|csv)$/i)) cb(null, true);
    else cb(new Error('يُسمح بملفات Excel (.xlsx, .xls) وCSV فقط'));
  },
});

router.get('/overview', overview);           // ?snapshotId=&fileIds=
router.get('/item', itemDetail);             // ?key=&snapshotId=&fileIds=
router.post('/extract', upload.single('file'), extract);
router.post('/snapshots', commit);
router.patch('/snapshots/:id', update);
router.delete('/snapshots/:id', remove);

export default router;
