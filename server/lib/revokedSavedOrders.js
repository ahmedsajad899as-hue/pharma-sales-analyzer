// ════════════════════════════════════════════════════════════════════════════
// revokedSavedOrders.js — المندوب حذف رسالته «للجميع» بعد أن حُفظت طلبيتها في اللكوديشن:
// تُمسح صفوفها تلقائياً (قرار صاحب المشروع 2027-01-01) بنسخة كاملة تُسترجع من «المحسومة».
// الرسالة ← رقم الطلبية من سجل القراءات (InvoiceReadLog.routedTo.messageId)، ورقم الطلبية ← صفوفها
// من rawData._botOrderId (يُختم عند الحفظ) أو الرقم التركيبي BOT-<رقم> لما حُفظ قبله.
// ════════════════════════════════════════════════════════════════════════════

import prisma from './prisma.js';
import { CONDITION_VARIANT } from './saleFingerprint.js';
import { refreshCumulativeFile } from './cumulativeFile.js';
import { botOrderIdOf } from './orderOrigin.js';
import { deleteAndRecord } from './duplicateDeletions.js';

const WINDOW_MS = 8 * 86400_000; // سجلّ الرسائل المحذوفة نفسه يُحفظ 7 أيام
export const REVOKED_KIND = 'revoked';
const BY = { displayName: 'تلقائي' };
const parse = (s) => { try { return JSON.parse(s || '{}') || {}; } catch { return {}; } };

/** نقيّ: رقم طلبية الكروب التي جاء منها الصف المحفوظ، أو null. */
export const orderIdOfRaw = (raw) => Number(raw?._botOrderId) || botOrderIdOf(raw?.invoiceNumber);

/** نقيّ: أرقام الطلبيات التي أنشأتها الرسالة. */
export function orderIdsOfMessage(logs, msgId) {
  const ids = new Set();
  for (const l of logs) for (const r of Array.isArray(l.routedTo) ? l.routedTo : []) {
    if (r?.orderId && r.messageId != null && String(r.messageId) === String(msgId)) ids.add(Number(r.orderId));
  }
  return ids;
}

/**
 * نقيّ: أي صفوف تُمسح؟ صف مُسحت سابقاً طلبية أخرى (من رسالة غير محذوفة) على أساس أنه نظيرها
 * يبقى: هو من يحسب تلك الطلبية الآن، ومسحه يُضيع الاثنتين.
 * @param {{id:number, raw:object}[]} sales
 * @param {{otherId:number, raw:object}[]} priors ممسوحات غير مسترجعة مقابل هذه الصفوف
 */
export function pickRevokedRows(sales, priors, orderIds) {
  const standsFor = new Set(priors.filter(p => !orderIds.has(orderIdOfRaw(p.raw))).map(p => p.otherId));
  const mine = sales.filter(s => orderIds.has(orderIdOfRaw(s.raw)));
  return { remove: mine.filter(s => !standsFor.has(s.id)), kept: mine.filter(s => standsFor.has(s.id)) };
}

/** @returns {Promise<{removed:number, kept:number, orders:number[]}>} */
export async function deleteSavedOrdersOfMessage(msgId) {
  const none = { removed: 0, kept: 0, orders: [] };
  if (!msgId) return none;
  const since = new Date(Date.now() - WINDOW_MS);
  const logs = await prisma.invoiceReadLog.findMany({ where: { createdAt: { gte: since } }, select: { routedTo: true } });
  const orderIds = orderIdsOfMessage(logs, msgId);
  if (!orderIds.size) return none;
  const files = await prisma.uploadedFile.findMany({ where: { isCumulative: true, mergeGroup: { endsWith: `|${CONDITION_VARIANT}` } }, select: { id: true } });
  if (!files.length) return none;
  // contains يجلب «BOT-12» مع «BOT-123»؛ المطابقة الدقيقة في pickRevokedRows.
  const found = await prisma.sale.findMany({
    where: {
      uploadedFileId: { in: files.map(f => f.id) }, createdAt: { gte: since },
      OR: [...orderIds].flatMap(id => [{ rawData: { contains: `"_botOrderId":${id}` } }, { rawData: { contains: `BOT-${id}` } }]),
    },
    select: { id: true, uploadedFileId: true, rawData: true },
  });
  if (!found.length) return none;
  const priors = await prisma.duplicateDeletion.findMany({ where: { otherId: { in: found.map(s => s.id) }, restoredAt: null }, select: { otherId: true, snapshot: true } });
  const { remove, kept } = pickRevokedRows(
    found.map(s => ({ ...s, raw: parse(s.rawData) })),
    priors.map(p => ({ otherId: p.otherId, raw: parse(parse(p.snapshot).rawData) })), orderIds);
  let removed = 0;
  for (const fileId of new Set(remove.map(s => s.uploadedFileId))) {
    const pairs = remove.filter(s => s.uploadedFileId === fileId).map(s => ({ saleId: s.id, otherId: 0, kind: REVOKED_KIND }));
    removed += (await deleteAndRecord({ fileId, pairs, user: BY })).length;
    await refreshCumulativeFile(fileId);
  }
  return { removed, kept: kept.length, orders: [...orderIds] };
}
