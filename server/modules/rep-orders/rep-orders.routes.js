import { Router } from 'express';
import fs from 'fs';
import crypto from 'crypto';
import multer from 'multer';
import * as ctrl from './rep-orders.controller.js';
import { INVOICE_DIR } from './rep-orders.service.js';

// صورة الفاتورة: تُضغط في المتصفح قبل الرفع (~200KB)، والحدّ هنا حارس فقط —
// القرص ضيّق على السيرفر. الاسم عشوائي لأن /uploads يُخدم بلا مصادقة.
const invoiceUpload = multer({
  storage: multer.diskStorage({
    destination: (_req, _file, cb) => { fs.mkdirSync(INVOICE_DIR, { recursive: true }); cb(null, INVOICE_DIR); },
    filename: (_req, _file, cb) => cb(null, `${crypto.randomBytes(16).toString('hex')}.jpg`),
  }),
  limits: { fileSize: 4 * 1024 * 1024 },
  fileFilter: (_req, file, cb) => cb(null, /^image\//.test(file.mimetype)),
});

// صورة فاتورة للقراءة والمطابقة — تبقى pending-* حتى يؤكّد المستخدم ربطها (applyInvoice)
const readUpload = multer({
  storage: multer.diskStorage({
    destination: (_req, _file, cb) => { fs.mkdirSync(INVOICE_DIR, { recursive: true }); cb(null, INVOICE_DIR); },
    filename: (_req, _file, cb) => cb(null, `pending-${crypto.randomBytes(16).toString('hex')}.jpg`),
  }),
  limits: { fileSize: 4 * 1024 * 1024 },
  fileFilter: (_req, file, cb) => cb(null, /^image\//.test(file.mimetype)),
});

// سكرين شوت كروب الفايبر — يُقرأ ولا يُحفظ (ذاكرة فقط)
const shotUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 6 * 1024 * 1024, files: 8 },
  fileFilter: (_req, file, cb) => cb(null, /^image\//.test(file.mimetype)),
});

const router = Router();

router.get('/warehouses', ctrl.listWarehouses);
router.post('/warehouses', ctrl.createWarehouse);
router.put('/warehouses/:id', ctrl.updateWarehouse);
router.delete('/warehouses/:id', ctrl.deleteWarehouse);

// الايتمات الأساسية في نافذة اختيار الايتمات (مدير الشركة يرتّبها لمندوبيه) — قبل PUT /:id
router.get('/main-items', ctrl.listMainItems);
router.put('/main-items', ctrl.saveMainItems);

router.get('/suggestions', ctrl.suggestions);
router.post('/invoice/read', readUpload.single('image'), ctrl.readInvoice);
router.post('/status', ctrl.setStatus);
router.post('/mark-sent', ctrl.markSent);
// «📥 استيراد من الفايبر»: مسوّدات للمراجعة فقط — الحفظ بـ POST / العادي
router.post('/import/text', ctrl.importText);
router.post('/import/screenshot', shotUpload.array('images', 8), ctrl.importShots);
router.get('/import/areas', ctrl.importAreas);
router.post('/import/rep-for-area', ctrl.importRepForArea);

router.get('/', ctrl.listOrders);
router.post('/', ctrl.createOrder);
router.put('/:id', ctrl.updateOrder);
router.delete('/:id', ctrl.deleteOrder);
// :kind = invoice (ختم الصيدلية مع الطلبية) | prepared (فاتورة المذخر بعد التجهيز ← تُعلِّم الطلبية مجهّزة)
router.post('/:id/image/:kind', invoiceUpload.single('image'), ctrl.attachImage);
router.delete('/:id/image/:kind', ctrl.removeImage);
router.post('/:id/apply-invoice', ctrl.applyInvoice);
router.post('/:id/feedback-copied', ctrl.feedbackCopied);
// ما جهّزه المذخر لكل سطر (كامل/جزئي/لا شيء) + فاتورته اختيارياً ← الباقي يُرسل للمذخر التالي
router.post('/:id/prepare', invoiceUpload.single('image'), ctrl.prepareOrder);

export default router;
