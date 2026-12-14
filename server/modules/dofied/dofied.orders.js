// ════════════════════════════════════════════════════════════════════════════
// dofied.orders.js — «سحب اللكوديشن من دوفايد» في نافذة لكوديشن «مندوبين المحافظات»
// (2026-12-05، طلب المستخدم: «مثل طريقة استيراد الزيارات من دوفايد، باعتبار لكوديشن
// المسوقين يطلع من دوفايد أيضاً»).
//
// ملف المسوقين المعتمد (tasks_export_*.xlsx) هو نفسه تصدير صفحة المهام في دوفايد مع
// فلتر النوع = Order. فهنا: نفس بيانات دخول دوفايد (صفحة الماستر أدمن «ربط دوفايد»)،
// نفس قفل الدخول (dofiedLock)، تصدير الطلبيات المكتملة لشهر مختار ← نفس قارئ الملف
// المرفوع يدوياً (parseWarehouseGapFile) ← تُعرض الصفوف في النافذة نفسها للمطابقة
// والمراجعة. لا شيء يُحفظ قبل ضغطة «حفظ» من المستخدم.
//
// الطلبيات المحفوظة سابقاً في أي ملف لكوديشن (نفس رقم الطلبية) تُعلَّم savedBefore وتُعرض
// (لا تُسقط بصمت) — النافذة تتركها خارج الحفظ افتراضياً. (الحفظ نفسه يُسقط المكرّر ببصمة الصف أيضاً.)
// ════════════════════════════════════════════════════════════════════════════
import prisma from '../../lib/prisma.js';
import { decryptPassword } from '../../lib/passwordCrypto.js';
import { userFeatureOn } from '../../lib/userFeatures.js';
import { CONDITION_VARIANT } from '../../lib/saleFingerprint.js';
import { login, exportRange, TASK_TYPE_ORDER } from './dofied.client.js';
import { getConfig, baghdadNow, dofiedLock } from './dofied.sync.js';

export const ORDERS_FEATURE = 'province_condition_import';
const COOLDOWN_MS = 60 * 1000;        // كل دخول لدوفايد يظهر في سجلّاتهم — لا ضغطات متلاحقة
const RESULT_TTL_MS = 30 * 60 * 1000; // نتيجة لم تُستلم تُنسى بعد نصف ساعة
const MAX_BACK_MONTHS = 3;

const jobs = new Map(); // userId → { state, ym, from, to, message, progress, result?, finishedAt }

/** مدى الشهر YYYY-MM: من أوله إلى آخره، أو إلى اليوم إن كان الشهر الجاري. نقيّ. */
export function monthWindow(ym, today) {
  const m = /^(\d{4})-(\d{2})$/.exec(String(ym ?? ''));
  if (!m) return null;
  const y = Number(m[1]), mo = Number(m[2]);
  if (mo < 1 || mo > 12) return null;
  const from = `${ym}-01`;
  const last = new Date(Date.UTC(y, mo, 0)).toISOString().slice(0, 10);
  if (from > today) return null; // شهر قادم
  // أقدم شهر مسموح: MAX_BACK_MONTHS قبل الشهر الجاري
  const [ty, tm] = today.split('-').map(Number);
  if ((ty - y) * 12 + (tm - mo) > MAX_BACK_MONTHS) return null;
  return { from, to: last < today ? last : today };
}

/** رقم الطلبية كما يُخزَّن (invoiceNumber) — نص بلا مسافات/فواصل عشرية من إكسل. */
export const orderKey = (v) => String(v ?? '').trim().replace(/\.0+$/, '');

/**
 * ملف مرفوع يدوياً (لا سحب دوفايد): نفس تعليم savedBefore. بدونه أُعيد حفظ طلبيات
 * محفوظة سابقاً (2026-12-14) — والبصمة لم تُسقطها لأن السعر اختلف (سعر الكتالوج في
 * النسخة الأولى، وسعر الملف في orders_export) فظهرت الطلبية مرتين بسعرين.
 */
export async function markSavedBefore(rows) {
  const dates = rows.map(r => String(r.date ?? '').slice(0, 10)).filter(d => /^\d{4}-\d{2}-\d{2}$/.test(d)).sort();
  if (!dates.length) return rows;
  const saved = await savedOrderIds(new Set(rows.map(r => orderKey(r.invoiceNumber))), dates[0], dates[dates.length - 1]);
  return saved.size ? rows.map(r => (saved.has(orderKey(r.invoiceNumber)) ? { ...r, savedBefore: true } : r)) : rows;
}

/** أرقام الطلبيات المحفوظة سابقاً في أي ملف لكوديشن ضمن مدى التاريخ (± يومان). */
async function savedOrderIds(ids, from, to) {
  const want = new Set([...ids].filter(Boolean));
  if (!want.size) return new Set();
  const files = await prisma.uploadedFile.findMany({
    where: { isCumulative: true, mergeGroup: { endsWith: `|${CONDITION_VARIANT}` } },
    select: { id: true },
  });
  if (!files.length) return new Set();
  const lo = new Date(`${from}T00:00:00Z`); lo.setUTCDate(lo.getUTCDate() - 2);
  const hi = new Date(`${to}T00:00:00Z`); hi.setUTCDate(hi.getUTCDate() + 3);
  const rows = await prisma.sale.findMany({
    where: { uploadedFileId: { in: files.map(f => f.id) }, saleDate: { gte: lo, lt: hi } },
    select: { rawData: true },
  });
  const found = new Set();
  for (const r of rows) {
    let inv = null;
    try { inv = JSON.parse(r.rawData || '{}')?.invoiceNumber; } catch { /* صف قديم بلا JSON */ }
    const k = orderKey(inv);
    if (k && want.has(k)) found.add(k);
  }
  return found;
}

async function loadUser(userId) {
  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: { id: true, role: true, permissions: true, isActive: true },
  });
  if (!user?.isActive) throw Object.assign(new Error('الحساب غير موجود أو معطّل'), { status: 403 });
  if (user.role === 'scientific_rep' || !userFeatureOn(user, ORDERS_FEATURE)) {
    throw Object.assign(new Error('هذه الميزة غير مفعّلة لحسابك'), { status: 403 });
  }
  return user;
}

/** حالة آخر سحب. النتيجة (الصفوف) تُسلَّم مرة واحدة ثم تُحذف من الذاكرة. */
export async function ordersPullStatus(userId, { take = false } = {}) {
  const cfg = await getConfig();
  const configured = Boolean(cfg.username && cfg.passwordEnc);
  const job = jobs.get(userId) ?? null;
  if (job?.finishedAt && Date.now() - job.finishedAt > RESULT_TTL_MS) delete job.result;
  const out = { configured, job: job ? { ...job, result: undefined, hasResult: Boolean(job.result) } : null };
  if (take && job?.result) {
    out.result = job.result;
    delete job.result;
  }
  return out;
}

/** يبدأ السحب بالخلفية ويُرجع فوراً. ym = 'YYYY-MM' (افتراضياً الشهر الجاري). */
export async function startOrdersPull(userId, ym) {
  const cur = jobs.get(userId);
  if (cur?.state === 'running') return { ...cur, result: undefined };
  if (cur?.finishedAt && cur.state !== 'error' && Date.now() - cur.finishedAt < COOLDOWN_MS) {
    throw Object.assign(new Error('سُحب للتوّ — انتظر دقيقة قبل سحب جديد'), { status: 429 });
  }
  const user = await loadUser(userId);
  const cfg = await getConfig();
  if (!cfg.username || !cfg.passwordEnc) {
    throw Object.assign(new Error('ربط دوفايد غير مُعدّ بعد — تواصل مع الإدارة'), { status: 400 });
  }
  const today = baghdadNow().date;
  const month = ym || today.slice(0, 7);
  const win = monthWindow(month, today);
  if (!win) throw Object.assign(new Error('شهر غير صالح للسحب'), { status: 400 });

  const job = { state: 'running', ym: month, from: win.from, to: win.to, startedAt: Date.now(), message: 'جارِ الاتصال بدوفايد…' };
  jobs.set(userId, job);
  runOrdersPull(job, { user, cfg }).catch(e => {
    console.error(`[dofied-orders] user ${userId}:`, e?.message);
    Object.assign(job, { state: 'error', message: e?.code ? e.message : `تعذّر السحب: ${String(e?.message || e).slice(0, 200)}`, finishedAt: Date.now() });
  });
  return { ...job, result: undefined };
}

async function runOrdersPull(job, { user, cfg }) {
  await dofiedLock.run(async () => {
    const t0 = Date.now();
    job.message = 'جارِ تسجيل الدخول لدوفايد…';
    const jar = await login(cfg.username, decryptPassword(cfg.passwordEnc));
    const tLogin = Date.now();
    job.message = `جارِ سحب الطلبيات من ${job.from} إلى ${job.to}…`;
    // ملف طلبيات شهر كامل (~3000 طلبية) يُصدَّر عندهم بطلب واحد؛ إن رفضوه أو تأخّر يُقسَّم يوماً بيوم.
    const { buffer, taskRows } = await exportRange(jar, job.from, job.to, {
      taskType: TASK_TYPE_ORDER,
      maxWholeDays: 31,
      onProgress: (done, total) => { job.progress = { done, total }; job.message = `سحب الأيام من دوفايد: ${done} من ${total}…`; },
    });
    const tExport = Date.now();
    job.progress = null;
    job.taskRows = taskRows;
    if (!taskRows) {
      Object.assign(job, { state: 'done', rows: 0, message: `لا طلبيات في دوفايد من ${job.from} إلى ${job.to}`, finishedAt: Date.now() });
      return;
    }
    job.message = `وصل ${taskRows} سجل — جارِ القراءة والتسعير…`;
    // استيراد متأخّر: sales.service ← … ← dofied (تجنّب الحلقة عند التحميل)
    const { parseWarehouseGapFile } = await import('../sales/sales.service.js');
    const data = await parseWarehouseGapFile(buffer, user.id);
    if (data.format !== 'tasks') {
      throw Object.assign(new Error('ملف دوفايد لم يُقرأ كملف طلبيات — ربما تغيّر شكل التصدير عندهم'), { code: 'FORMAT' });
    }
    const orderIds = new Set(data.rows.map(r => orderKey(r.invoiceNumber)));
    const saved = await savedOrderIds(orderIds, job.from, job.to);
    // المحفوظة سابقاً لا تُحذف بصمت (طلب المستخدم 2026-12-10): تُعلَّم savedBefore وتُعرض
    // في الجدول بلون مميز، والنافذة تتركها خارج الحفظ ما لم يخترها المستخدم.
    const rows = saved.size ? data.rows.map(r => (saved.has(orderKey(r.invoiceNumber)) ? { ...r, savedBefore: true } : r)) : data.rows;
    const newOrders = new Set(rows.filter(r => !r.savedBefore).map(r => orderKey(r.invoiceNumber))).size;
    const dupRows = rows.filter(r => r.savedBefore).length;
    console.log(`[dofied-orders] user ${user.id} ${job.from}..${job.to}: tasks=${taskRows} rows=${data.rows.length} saved=${saved.size} login=${tLogin - t0}ms export=${tExport - tLogin}ms parse=${Date.now() - tExport}ms`);
    const warnings = [...(data.warnings || [])];
    const fileName = `دوفايد طلبيات ${job.from}${job.from === job.to ? '' : ` إلى ${job.to}`}`;
    Object.assign(job, {
      state: 'done', rows: rows.length, orders: newOrders, already: saved.size, finishedAt: Date.now(),
      result: rows.length ? { rows, warnings, format: 'tasks', fileName } : undefined,
      message: `${newOrders} طلبية جديدة (${rows.length - dupRows} صف ايتم)`
        + (saved.size ? ` — و${saved.size} طلبية (${dupRows} صف) محفوظة سابقاً في اللكوديشن، معلَّمة بالأحمر في الجدول` : '')
        + (newOrders ? ' — جاهزة للمراجعة' : ''),
    });
  });
}
