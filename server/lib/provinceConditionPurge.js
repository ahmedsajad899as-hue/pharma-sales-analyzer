// ════════════════════════════════════════════════════════════════════════════
// provinceConditionPurge.js — عرض ومسح مبيعات «مسوقي المحافظات» المرفوعة إلى ملف
// اللكوديشن (طلب المستخدم 2026-12-14: «امسح كل مبيعات مسوقي المحافظات المنزّلة من
// دوفايد أو من ملفات، وأريد زراً لمسح البيانات المرفوعة»).
//
// الصف المعنيّ = صف حفظته نافذة «إدخال مبيعات اللكوديشن — المحافظات» (سحب دوفايد أو
// ملف مرفوع): source='warehouse-gap-template' و
//   • channel='province' (يُكتب منذ 2026-12-14)، أو
//   • صف قديم: يحمل محافظة، أو اسم مندوبه «… مسوقين/فارمسي …» (تسمية دوفايد للمسوقين).
// طلبيات البوت (واتساب/تلكرام/فايبر) والفواتير اليدوية وإكسل نموذج المذاخر لمدراء الشركات
// لا تُمسّ. النطاق: ملفات اللكوديشن لحسابات مكتب المستخدم فقط.
// ════════════════════════════════════════════════════════════════════════════
import prisma from './prisma.js';
import { CONDITION_VARIANT } from './saleFingerprint.js';
import { refreshCumulativeFile } from './cumulativeFile.js';

const MARKETER_NAME_RE = /مسوق|فارمسي|pharmacy/i;
const parseRaw = (s) => { try { return JSON.parse(s || '{}') || {}; } catch { return {}; } };

/** دالة نقية: هل الصف من نافذة لكوديشن المحافظات؟ */
export function isProvinceUploadRow(raw, repName = '') {
  if (raw?.source !== 'warehouse-gap-template') return false;
  if (raw.channel === 'province') return true;
  if (String(raw.province ?? '').trim()) return true;
  return MARKETER_NAME_RE.test(String(repName || raw.scientificRep || ''));
}

async function officeConditionFileIds(userId) {
  const me = await prisma.user.findUnique({ where: { id: userId }, select: { officeId: true } });
  const owner = me?.officeId != null ? { user: { officeId: me.officeId } } : { userId };
  const files = await prisma.uploadedFile.findMany({
    where: { isCumulative: true, mergeGroup: { endsWith: `|${CONDITION_VARIANT}` }, ...owner },
    select: { id: true },
  });
  return files.map(f => f.id);
}

export async function loadProvinceRows(userId) {
  const fileIds = await officeConditionFileIds(userId);
  if (!fileIds.length) return [];
  const out = [];
  let cursor = 0;
  for (;;) {
    const rows = await prisma.sale.findMany({
      where: { uploadedFileId: { in: fileIds }, id: { gt: cursor }, rawData: { contains: '"source":"warehouse-gap-template"' } },
      orderBy: { id: 'asc' }, take: 5000,
      select: { id: true, uploadedFileId: true, mergeBatchId: true, saleDate: true, quantity: true, totalValue: true, rawData: true,
        itemId: true, representativeId: true, representative: { select: { name: true } },
        area: { select: { name: true } }, customer: { select: { name: true } }, item: { select: { name: true } } },
    });
    if (!rows.length) break;
    cursor = rows[rows.length - 1].id;
    for (const r of rows) {
      const raw = parseRaw(r.rawData);
      if (isProvinceUploadRow(raw, r.representative?.name)) out.push({ ...r, rawData: undefined, raw });
    }
  }
  return out;
}

/** الرفعات (دفعات الحفظ) التي تحمل صفوف مسوقي المحافظات، الأحدث أولاً. */
export async function listProvinceUploads(userId) {
  const rows = await loadProvinceRows(userId);
  const byBatch = new Map();
  for (const r of rows) {
    const k = r.mergeBatchId ?? `f${r.uploadedFileId}`;
    if (!byBatch.has(k)) byBatch.set(k, { batchId: r.mergeBatchId, fileId: r.uploadedFileId, rows: 0, total: 0, orders: new Set(), from: null, to: null });
    const b = byBatch.get(k);
    b.rows++;
    b.total += Number(r.totalValue) || 0;
    b.orders.add(String(r.raw.invoiceNumber ?? r.id));
    const d = r.saleDate && new Date(r.saleDate).getUTCFullYear() > 1971 ? new Date(r.saleDate).toISOString().slice(0, 10) : null;
    if (d) { if (!b.from || d < b.from) b.from = d; if (!b.to || d > b.to) b.to = d; }
  }
  const ids = [...byBatch.values()].map(b => b.batchId).filter(Boolean);
  const meta = new Map((ids.length ? await prisma.fileMergeBatch.findMany({
    where: { id: { in: ids } }, select: { id: true, originalName: true, uploadedAt: true, uploadedBy: true },
  }) : []).map(m => [m.id, m]));
  const batches = [...byBatch.values()].map(b => {
    const m = b.batchId ? meta.get(b.batchId) : null;
    return {
      batchId: b.batchId, fileId: b.fileId, name: m?.originalName || 'صفوف بلا رفعة', uploadedAt: m?.uploadedAt ?? null,
      uploadedBy: m?.uploadedBy ?? null, rows: b.rows, orders: b.orders.size, total: Math.round(b.total), from: b.from, to: b.to,
    };
  }).sort((a, b) => (b.uploadedAt ? new Date(b.uploadedAt).getTime() : 0) - (a.uploadedAt ? new Date(a.uploadedAt).getTime() : 0));
  return { rows: rows.length, orders: new Set(rows.map(r => String(r.raw.invoiceNumber ?? r.id))).size, batches };
}

/**
 * يمسح صفوف مسوقي المحافظات: all=true كلها، وإلا رفعات batchIds فقط (null = «صفوف بلا رفعة»).
 * صفوف الرفعة الأخرى (بوت/فاتورة) لا تُمسّ؛ الرفعة التي فرغت تُحذف، والملف يُعاد عدّه.
 */
export async function purgeProvinceUploads(userId, { all = false, batchIds = [] } = {}) {
  const rows = await loadProvinceRows(userId);
  const want = new Set(batchIds.map(b => (b == null ? null : Number(b))));
  const pick = all ? rows : rows.filter(r => want.has(r.mergeBatchId ?? null));
  if (!pick.length) return { deleted: 0, batchesRemoved: 0 };
  const ids = pick.map(r => r.id);
  // قرارات التكرار تعود لصفوفها عند إعادة الرفع. فشل حفظها يوقف المسح قبل أن يضيع شيء.
  const { rememberBeforePurge } = await import('./dupDecisionMemory.js');
  const remembered = await rememberBeforePurge(ids, await officeConditionFileIds(userId));
  for (let i = 0; i < ids.length; i += 2000) {
    await prisma.sale.deleteMany({ where: { id: { in: ids.slice(i, i + 2000) } } });
  }
  const fileIds = [...new Set(pick.map(r => r.uploadedFileId))];
  const touched = [...new Set(pick.map(r => r.mergeBatchId).filter(Boolean))];
  let batchesRemoved = 0;
  for (const bid of touched) {
    const left = await prisma.sale.count({ where: { mergeBatchId: bid } });
    if (left === 0) { await prisma.fileMergeBatch.deleteMany({ where: { id: bid } }); batchesRemoved++; }
    else await prisma.fileMergeBatch.update({ where: { id: bid }, data: { rowsAdded: left } }).catch(() => {});
  }
  for (const fid of fileIds) await refreshCumulativeFile(fid);
  console.log(`[province-purge] user ${userId}: deleted=${ids.length} batchesRemoved=${batchesRemoved} files=${fileIds.join(',')} all=${all} remembered=${remembered}`);
  return { deleted: ids.length, batchesRemoved, remembered };
}
