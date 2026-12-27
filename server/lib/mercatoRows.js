// ════════════════════════════════════════════════════════════════════════════
// mercatoRows — صفوف ملفات ميركاتو واللكوديشن لمدى واحد، تُقرأ مرة ويتشاركها كل من يحتاجها.
//
// فتح «مندوبين المحافظات» يطلب معاً: خريطة المندوبين، مجموع المحافظات، وفرق المحافظات — وكلها
// تقرأ الصفوف نفسها. صالحة لنسخة البيانات الحالية (lib/dataVersion.js) ودقيقة كحد أقصى، ثم
// تُحرَّر من الذاكرة. الصفوف مشتركة: لا تُعدَّل (انسخ الصف قبل أي إضافة عليه).
// ════════════════════════════════════════════════════════════════════════════

import prisma from './prisma.js';
import { getDataVersion } from './dataVersion.js';
import { idsKey } from './versionMemo.js';
import { dateRangeWhere } from './repLiquidation.js';

const TTL_MS = 60 * 1000;
const MAX = 3;
const cache = new Map(); // key -> { ver, promise }

const SELECT = {
  quantity: true, totalValue: true, recordType: true, saleDate: true, rawData: true, customerInfoNorm: true,
  itemId: true, areaId: true, customerId: true, representativeId: true, uploadedFileId: true,
  area: { select: { id: true, name: true, province: { select: { name: true } } } },
  item: { select: { id: true, name: true } },
  representative: { select: { id: true, name: true } },
  customer: { select: { name: true } },
  uploadedFile: { select: { detectedCurrency: true, exchangeRate: true, sourceSystem: true, mergeGroup: true } },
};

/**
 * @param {number[]} fileIds ملفات sourceSystem='mercato'
 * @param {{startDate?:Date|string, endDate?:Date|string}} range
 * @returns {Promise<{rows:object[], byRep:Map<number, number[]>}>} byRep: representativeId ← مواقع صفوفه
 */
export function loadMercatoRows(fileIds, range) {
  const where = dateRangeWhere(range, 'saleDate');
  const key = `${idsKey(fileIds)}|${where.saleDate?.gte?.getTime() ?? ''}|${where.saleDate?.lte?.getTime() ?? ''}`;
  const ver = getDataVersion();
  const hit = cache.get(key);
  if (hit && hit.ver === ver) return hit.promise;
  const promise = (async () => {
    const rows = await prisma.sale.findMany({
      where: { uploadedFileId: { in: fileIds }, isHidden: false, ...where }, select: SELECT, orderBy: { id: 'asc' },
    });
    const byRep = new Map();
    rows.forEach((r, i) => { const l = byRep.get(r.representativeId); if (l) l.push(i); else byRep.set(r.representativeId, [i]); });
    return { rows, byRep };
  })();
  const entry = { ver, promise };
  cache.delete(key);
  cache.set(key, entry);
  while (cache.size > MAX) cache.delete(cache.keys().next().value);
  const drop = () => { if (cache.get(key) === entry) cache.delete(key); };
  promise.then(() => setTimeout(drop, TTL_MS).unref(), drop);
  return promise;
}
