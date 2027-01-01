// صورة الفاتورة: حفظها في private/ (لا يخدمه nginx ولا express) وقراءتها بالخلفية واحدة واحدة.
import fs from 'node:fs';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import prisma from '../../lib/prisma.js';
import { AppError } from '../../middleware/errorHandler.js';
import { isJpeg } from '../../lib/invoiceImage.js';
import { normalizeItemKey } from '../../lib/itemResolver.js';
import { versionMemo } from '../../lib/versionMemo.js';
import { extractInvoiceRows } from '../sales/sales.service.js';
import { limit } from './pharmacy-portal.auth.js';
import { rowsToInvoice } from './pharmacy-portal.logic.js';

const DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..', 'private', 'pharmacy-invoices');
const DAY = 24 * 3600_000;
// التسجيل مفتوح للجميع وكل صورة لها كلفة ذكاء: حد لكل صيدلية وحد للتطبيق كله
export const DAILY_PER_ACCOUNT = 40;
export const DAILY_TOTAL = 400;
const MAX_ATTEMPTS = 4;

export const imagePath = (file) => path.join(DIR, path.basename(file));
export const dropImage = (file) => fs.promises.rm(imagePath(file), { force: true }).catch(() => {});

/** كتالوج الشركات كله: اسم الايتم ← شركته. */
export const catalogContext = () => versionMemo('pharmacyPortal:catalog', async () => {
  const items = await prisma.item.findMany({
    where: { isTemp: false, scientificCompanyId: { not: null } }, orderBy: { id: 'asc' },
    select: { id: true, name: true, scientificCompanyId: true, scientificCompany: { select: { name: true } } },
  });
  const byKey = new Map();
  for (const i of items) {
    const k = normalizeItemKey(i.name);
    if (k && !byKey.has(k)) byKey.set(k, { id: i.id, name: i.name, scientificCompanyId: i.scientificCompanyId, company: i.scientificCompany?.name ?? null });
  }
  const catalog = [...byKey.values()];
  return { catalog, catalogById: new Map(catalog.map(c => [c.id, c])), aliasMap: new Map() };
}, 10 * 60_000);

async function takeQuota(accountId) {
  const since = new Date(Date.now() - DAY);
  const [mine, all] = await Promise.all([
    prisma.pharmacyInvoice.count({ where: { accountId, createdAt: { gte: since } } }),
    prisma.pharmacyInvoice.count({ where: { createdAt: { gte: since } } }),
  ]);
  // العدّاد في الذاكرة يشمل ما حُذف وما أُعيدت قراءته
  if (mine >= DAILY_PER_ACCOUNT || !limit(`read:${accountId}`, DAILY_PER_ACCOUNT, DAY)) throw new AppError(`وصلت حد اليوم (${DAILY_PER_ACCOUNT} صورة). أكمل غداً.`, 429);
  if (all >= DAILY_TOTAL || !limit('read:all', DAILY_TOTAL, DAY)) throw new AppError('الخدمة مزدحمة اليوم. حاول غداً.', 429);
}

export async function addInvoice(accountId, buf) {
  if (!buf?.length || !isJpeg(buf)) throw new AppError('الملف ليس صورة صالحة.', 400);
  const imageHash = createHash('sha256').update(buf).digest('hex');
  const dup = () => new AppError('هذه الصورة محفوظة في أرشيفك.', 409, 'DUPLICATE');
  if (await prisma.pharmacyInvoice.findUnique({ where: { accountId_imageHash: { accountId, imageHash } }, select: { id: true } })) throw dup();
  await takeQuota(accountId);
  const imageFile = `${accountId}-${randomUUID()}.jpg`;
  await fs.promises.mkdir(DIR, { recursive: true });
  await fs.promises.writeFile(imagePath(imageFile), buf);
  try {
    const inv = await prisma.pharmacyInvoice.create({ data: { accountId, imageFile, imageHash } });
    enqueue(inv.id);
    return inv.id;
  } catch (e) {
    await dropImage(imageFile);
    if (e?.code === 'P2002') throw dup();
    throw e;
  }
}

export async function retryInvoice(accountId, id) {
  const inv = await prisma.pharmacyInvoice.findFirst({ where: { id, accountId } });
  if (!inv) throw new AppError('الفاتورة غير موجودة.', 404);
  if (inv.status !== 'failed') throw new AppError('هذه الفاتورة مقروءة.', 400);
  if (inv.attempts >= MAX_ATTEMPTS) throw new AppError('تعذّرت قراءتها عدة مرات. صوّرها من جديد أو أضف الايتمات بيدك.', 400);
  await takeQuota(accountId);
  // شرط الحالة في التحديث نفسه: ضغطتان متتاليتان = قراءة واحدة
  const { count } = await prisma.pharmacyInvoice.updateMany({ where: { id, status: 'failed' }, data: { status: 'reading', error: null } });
  if (count) enqueue(id);
}

// ── طابور القراءة: واحدة في كل مرة (السيرفر صغير) ──
const queue = [];
let busy = false;
function enqueue(id) { if (!queue.includes(id)) queue.push(id); pump(); }
async function pump() {
  if (busy) return;
  busy = true;
  try { while (queue.length) await readOne(queue.shift()); } finally { busy = false; }
}

async function readOne(id) {
  try {
    const inv = await prisma.pharmacyInvoice.findUnique({ where: { id }, include: { account: { select: { name: true } } } });
    if (!inv || inv.status !== 'reading') return;
    await prisma.pharmacyInvoice.update({ where: { id }, data: { attempts: { increment: 1 } } });
    const buf = await fs.promises.readFile(imagePath(inv.imageFile));
    const rows = await extractInvoiceRows([{ mimeType: 'image/jpeg', base64: buf.toString('base64') }], {
      purpose: 'compare', budgetMs: 150_000, // الأصناف والترويسة فقط: الصيدلية معروفة
      logContext: { source: 'pharmacy', userName: inv.account.name, noImage: true },
    });
    const out = rowsToInvoice(rows, await catalogContext());
    if (!out.lines.length) throw new AppError('لم تُقرأ ايتمات من الصورة. صوّرها أوضح، أو أضف الايتمات بيدك.', 422);
    await prisma.pharmacyInvoice.update({
      where: { id },
      data: {
        status: 'ready', error: null,
        // ما كتبه الصيدلاني بيده أثناء القراءة لا يُستبدل
        ...(inv.warehouse ? {} : { warehouse: out.warehouse }), ...(inv.invoiceNumber ? {} : { invoiceNumber: out.invoiceNumber }),
        ...(out.date && !inv.dateKnown ? { date: out.date, dateKnown: true } : {}),
        lines: { create: out.lines },
      },
    });
  } catch (e) {
    console.error(`[pharmacy-portal] read ${id}:`, String(e?.message || '').slice(0, 200));
    // خدمة الذكاء نفسها لم ترد: ليس عيب الصورة، فلا تُحسب محاولة
    const down = e?.code === 'AI_EXTRACT_FAILED';
    const error = down ? 'خدمة قراءة الصور متوقفة مؤقتاً. صورتك محفوظة، أعد القراءة لاحقاً أو أضف الايتمات بيدك.'
      : e instanceof AppError ? e.message : 'تعذّرت قراءة الصورة. أعد المحاولة.';
    await prisma.pharmacyInvoice.updateMany({ where: { id, status: 'reading' }, data: { status: 'failed', error, ...(down && { attempts: { decrement: 1 } }) } }).catch(() => {});
  }
}

/** بعد إعادة تشغيل الخادم: ما كان قيد القراءة يُعاد، وما أسقط الخادم مراراً يُعلَّم فاشلاً. */
export async function resumePharmacyReads() {
  await prisma.pharmacyInvoice.updateMany({ where: { status: 'reading', attempts: { gte: MAX_ATTEMPTS } }, data: { status: 'failed', error: 'تعذّرت قراءة الصورة.' } });
  const rows = await prisma.pharmacyInvoice.findMany({ where: { status: 'reading' }, select: { id: true }, orderBy: { id: 'asc' } });
  for (const r of rows) enqueue(r.id);
}
