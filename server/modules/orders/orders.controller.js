// ════════════════════════════════════════════════════════════════════════════
// orders.controller.js — واجهة HTTP لطابور طلبيات البوت. كل معالج مقيَّد بـ
// req.user.id؛ لا نقطة هنا تقبل userId من العميل.
// ════════════════════════════════════════════════════════════════════════════

import fs from 'fs';
import prisma from '../../lib/prisma.js';
import { recordLessons, recordCorrectionCase } from '../../lib/orderLearning.js';
import {
  listPendingOrders, getPendingOrder, deletePendingOrder, renamePendingSender,
  countVisiblePendingOrders, getPendingOrderImagePath, listOfficeScientificReps,
  refreshReviewRow, catalogSuggestions, listReviewHelpers, setReviewHelpers,
} from './orders.service.js';
import { listManagerVisibility, setManagerVisibility } from './manager-visibility.js';

// ── GET/PUT /api/orders/helpers — مساعدو مراجعة الطلبيات (2026-12-01) ─────────
export async function getHelpers(req, res, next) {
  try { res.json({ success: true, data: await listReviewHelpers(req.user.id) }); } catch (e) { next(e); }
}
export async function putHelpers(req, res, next) {
  try { res.json({ success: true, data: await setReviewHelpers(req.user.id, req.body?.helperIds) }); } catch (e) { next(e); }
}

// ── GET/PUT /api/orders/manager-visibility — ظهور الطلبيات عند المدراء (2027-01-01) ──
export async function getManagerVisibility(req, res, next) {
  try { res.json({ success: true, data: await listManagerVisibility(req.user.id) }); } catch (e) { next(e); }
}
export async function putManagerVisibility(req, res, next) {
  try {
    if (!Array.isArray(req.body?.hiddenIds)) return res.status(400).json({ success: false, error: 'قائمة المدراء مطلوبة.' });
    res.json({ success: true, data: await setManagerVisibility(req.user.id, req.body.hiddenIds) });
  } catch (e) { next(e); }
}

// ── POST /api/orders/refresh-row — إعادة تخمين صفّ بعد تغيير مادته/منطقته ────
export async function refreshRow(req, res, next) {
  try {
    const changed = req.body?.changed === 'item' ? 'item' : 'area';
    res.json({ success: true, data: await refreshReviewRow(req.user.id, { row: req.body?.row || {}, changed }) });
  } catch (e) { next(e); }
}

// ── GET /api/orders/catalog-suggest — اقتراحات المادة/الشركة/المنطقة ─────────
export async function catalogSuggest(req, res, next) {
  try {
    res.json({ success: true, data: await catalogSuggestions(req.user.id) });
  } catch (e) { next(e); }
}

// ── GET /api/orders/pending — قائمة خفيفة للشريط (بلا صفوف الطلبية) ─────────
export async function listPending(req, res, next) {
  try {
    res.json({ success: true, data: await listPendingOrders(req.user.id) });
  } catch (e) { next(e); }
}

// ── GET /api/orders/pending/count — نداء count وحده، هذا ما يستجوبه الاستقصاء ──
export async function getPendingCount(req, res, next) {
  try {
    res.json({ success: true, data: { count: await countVisiblePendingOrders(req.user.id) } });
  } catch (e) { next(e); }
}

// ── GET /api/orders/pending/:id — طلبية واحدة مُسطَّحة لشبكة المراجعة ────────
export async function getPending(req, res, next) {
  try {
    res.json({ success: true, data: await getPendingOrder(req.user.id, req.params.id) });
  } catch (e) { next(e); }
}

// ── GET /api/orders/pending/:id/image/:idx ──────────────────────────────────
// بثّ من القرص بعد فحص الملكية. عمداً ليس عبر مسار /uploads الساكن: ذاك مُركَّب
// فوق بوابة JWT في server/index.js فيجعل كل صورة فاتورة مقروءة للعالم بالرابط.
export async function getPendingImage(req, res, next) {
  try {
    const filePath = await getPendingOrderImagePath(req.user.id, req.params.id, req.params.idx);
    res.type(filePath.toLowerCase().endsWith('.pdf') ? 'application/pdf' : 'image/jpeg');
    const stream = fs.createReadStream(filePath);
    stream.on('error', () => {
      if (!res.headersSent) res.status(404).json({ success: false, error: 'الصورة غير موجودة.' });
      else res.destroy();
    });
    stream.pipe(res);
  } catch (e) { next(e); }
}

// ── POST /api/orders/pending/:id/sender-name { name } — تسمية مرسل كروب واتساب ──
export async function renamePendingSenderCtrl(req, res, next) {
  try {
    res.json({ success: true, data: await renamePendingSender(req.user.id, req.params.id, req.body?.name) });
  } catch (e) { next(e); }
}

// ── DELETE /api/orders/pending/:id — إلغاء بلا حفظ ──────────────────────────
export async function deletePending(req, res, next) {
  try {
    await deletePendingOrder(req.user.id, req.params.id);
    res.json({ success: true });
  } catch (e) { next(e); }
}

// ── POST /api/orders/pending/cancel-many { ids } — «إلغاء الكل» (2026-12-01) ──
// تسلسلياً بنفس فحوص الإلغاء الفردي (الرؤية + حجز مراجِع آخر). ما لم يُلغَ يُعاد في failed.
export async function deletePendingMany(req, res, next) {
  try {
    const ids = [...new Set((Array.isArray(req.body?.ids) ? req.body.ids : []).map(Number).filter(n => Number.isInteger(n) && n > 0))].slice(0, 2000);
    const done = [], failed = [];
    for (const id of ids) {
      try { await deletePendingOrder(req.user.id, id); done.push(id); }
      catch (e) { (e?.code === 'ORDER_NOT_FOUND' ? done : failed).push(id); }
    }
    res.json({ success: true, data: { done, failed } });
  } catch (e) { next(e); }
}

// ── GET /api/orders/scientific-reps — خيارات خانة المندوب العلمي في المراجعة ──
export async function listScientificReps(req, res, next) {
  try {
    res.json({ success: true, data: await listOfficeScientificReps(req.user.id) });
  } catch (e) { next(e); }
}

// ── POST /api/orders/learn — ذاكرة التصحيحات بعد حفظ طلبية بوت ────────────────
// best-effort من الواجهة بعد نجاح الحفظ: الدروس (منطقة/صيدلية/مذخر/مندوب) +
// «رسالة صحّحها المراجعون» حين تغيّرت الأسطر أو الكميات. راجع lib/orderLearning.js.
export async function learnFromReview(req, res, next) {
  try {
    const user = await prisma.user.findUnique({ where: { id: req.user.id }, select: { id: true, username: true, displayName: true } });
    if (!user) return res.status(401).json({ success: false, error: 'غير مصرّح' });
    const lessons = await recordLessons(user, req.body?.corrections);
    const kase = await recordCorrectionCase(user, req.body?.case);
    res.json({ success: true, data: { ...lessons, caseId: kase?.id ?? null } });
  } catch (e) { next(e); }
}
