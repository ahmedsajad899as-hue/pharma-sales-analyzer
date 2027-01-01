// ════════════════════════════════════════════════════════════════════════════
// ai-reports — زر «إبلاغ عن الرد» تحت كل جواب ذكاء اصطناعي (ReportAiButton.tsx)، وصفحة
// السوبر أدمن «بلاغات ردود الذكاء». سياسة Google Play للمحتوى المولَّد تشترط الإبلاغ من
// داخل التطبيق، وتشترط أن يُراجَع: لا تُخفِ الزر عن أي واجهة جواب جديدة.
// ════════════════════════════════════════════════════════════════════════════
import { Router } from 'express';
import prisma from '../../lib/prisma.js';
import { requireAuth } from '../../middleware/authMiddleware.js';
import { requireMasterAdmin } from '../../middleware/superAdminMiddleware.js';

export const FEATURES = ['smart-ask', 'roleplay-chat', 'roleplay-eval', 'lecture-ask', 'item-analysis', 'file-analysis', 'install-help'];
export const REASONS = ['offensive', 'harmful', 'wrong', 'privacy', 'other'];
export const REPORT_DAYS = 365; // معلَنة في public/privacy.html
const PER_HOUR = 20;
const HOUR = 3_600_000;

const clip = (v, n) => (typeof v === 'string' ? v.replaceAll('\0', '').trim().slice(0, n) : '') || null;

const hits = new Map(); // مستخدم أو عنوان → { n, until }
function allow(key, now = Date.now()) {
  if (hits.size > 5000) for (const [k, v] of hits) if (v.until < now) hits.delete(k);
  let h = hits.get(key);
  if (!h || h.until < now) { h = { n: 0, until: now + HOUR }; hits.set(key, h); }
  return ++h.n <= PER_HOUR;
}

export async function createReport(req, res) {
  const { feature, reason, refId } = req.body ?? {};
  const content = clip(req.body?.content, 8000);
  if (!FEATURES.includes(feature) || !REASONS.includes(reason) || !content) return res.status(400).json({ error: 'اختر سبب الإبلاغ.' });
  const userId = req.user?.id ?? null;
  if (!userId && feature !== 'install-help') return res.status(401).json({ error: 'سجّل الدخول ثم أعد الإبلاغ.' });
  if (!allow(userId ? `u${userId}` : `ip${req.get('x-real-ip') || req.ip}`)) return res.status(429).json({ error: 'وصلت بلاغاتك كلها. جرّب إرسال بلاغ آخر بعد ساعة.' });
  try {
    await prisma.aiContentReport.create({
      data: {
        userId, feature, reason, content, question: clip(req.body.question, 1000), note: clip(req.body.note, 500),
        refId: Number.isInteger(refId) && refId > 0 && refId < 2 ** 31 ? refId : null,
      },
    });
    res.json({ success: true });
  } catch (e) {
    console.error('[ai-reports]', e?.message);
    res.status(500).json({ error: 'لم يُرسل البلاغ. جرّب مرة أخرى.' });
  }
}

export async function listReports(req, res) {
  try {
    const open = req.query.done !== '1';
    const [rows, openCount] = await Promise.all([
      prisma.aiContentReport.findMany({ where: { resolvedAt: open ? null : { not: null } }, orderBy: { createdAt: 'desc' }, take: 200 }),
      prisma.aiContentReport.count({ where: { resolvedAt: null } }),
    ]);
    const users = await prisma.user.findMany({
      where: { id: { in: [...new Set(rows.map(r => r.userId).filter(Boolean))] } },
      select: { id: true, username: true, displayName: true },
    });
    const name = new Map(users.map(u => [u.id, u.displayName || u.username]));
    res.json({ success: true, data: { openCount, rows: rows.map(r => ({ ...r, userName: r.userId ? name.get(r.userId) ?? 'حساب محذوف' : null })) } });
  } catch (e) {
    console.error('[ai-reports]', e?.message);
    res.status(500).json({ error: 'تعذّر تحميل البلاغات.' });
  }
}

export async function setResolved(req, res) {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || typeof req.body?.resolved !== 'boolean') return res.status(400).json({ error: 'طلب غير صحيح.' });
  try {
    const { count } = await prisma.aiContentReport.updateMany({ where: { id }, data: { resolvedAt: req.body.resolved ? new Date() : null } });
    if (!count) return res.status(404).json({ error: 'البلاغ غير موجود.' });
    res.json({ success: true });
  } catch (e) {
    console.error('[ai-reports]', e?.message);
    res.status(500).json({ error: 'لم يُحفظ التغيير.' });
  }
}

export const pruneReports = (now = Date.now()) =>
  prisma.aiContentReport.deleteMany({ where: { createdAt: { lt: new Date(now - REPORT_DAYS * 24 * HOUR) } } }).then(r => r.count);

export const aiReportRoutes = Router();
aiReportRoutes.post('/', (req, res, next) => (req.headers.authorization ? requireAuth(req, res, next) : next()), createReport);

export const aiReportSaRoutes = Router();
aiReportSaRoutes.use(requireMasterAdmin);
aiReportSaRoutes.get('/', listReports);
aiReportSaRoutes.put('/:id', setResolved);
