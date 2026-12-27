// ════════════════════════════════════════════════════════════════════════════
// yazenTransit.js — ترانزيت المسوّق الموجود أيضاً في مبيع اليزن (طلب 2026-12-27: «ممكن
// تتكرر، يعني موجودة نفس الطلبية في اليزن ونفسها ترانزيت»).
//
// مكتب مسوّق اليزن = صفوف ميركاتو المرسَلة لمذخر اليزن، ويُضاف إليه ترانزيت «فارمسي» من ملف
// المكتب. الطلبية نفسها في المصدرين تُحسب مرة: يبقى صف اليزن (باسم المسوّق) ويُسقط الترانزيت.
// المطابقة محسوبة مسبقاً (yazenOfficeMatch.js): الايتم + الكمية + الصيدلية + الأيام، واحد لواحد.
// ════════════════════════════════════════════════════════════════════════════

import prisma from './prisma.js';
import { listTransitLite, officeFileIdsOf } from './transitOrders.js';
import { OFFICE_SOURCE_WAREHOUSE } from './pharmacyRep.js';
import { versionMemo, idsKey } from './versionMemo.js';

const SHIFT = 3 * 3600000; // ملف المكتب مخزَّن بمنتصف ليل بغداد
const day = (d, shift = 0) => (d ? new Date(new Date(d).getTime() + shift).toISOString().slice(0, 10) : '');
const parse = (s) => { try { return JSON.parse(s || '{}') || {}; } catch { return {}; } };

/**
 * صفوف الترانزيت المحسوبة أصلاً يزناً ضمن هذه الملفات. يُشترط أن صف اليزن نفسه محسوب: ملفه
 * مفعّل، غير مخفي، وصاحبه على طريقة «اليزن» — وإلا بقي الترانزيت فلا تضيع الطلبية من الاثنين.
 * @returns {Promise<Map<number, {transit:object, yazen:object}>>} معرّف صف الترانزيت ← المقارنة
 */
export function loadTransitInYazen(fileIds) {
  if (!fileIds?.length) return Promise.resolve(new Map());
  return versionMemo(`yazen-transit|${idsKey(fileIds)}`, async () => {
    const transits = await listTransitLite(await officeFileIdsOf(fileIds), 'pharmacy');
    if (!transits.length) return new Map();
    const matches = await prisma.yazenOfficeMatch.findMany({
      where: { officeSaleId: { in: transits.map(t => t.id) }, mercatoSale: { is: { isHidden: false, uploadedFileId: { in: fileIds } } } },
      select: {
        officeSaleId: true, marketerRepId: true,
        mercatoSale: { select: { id: true, saleDate: true, quantity: true, rawData: true, item: { select: { name: true } }, customer: { select: { name: true } }, area: { select: { name: true } }, representative: { select: { name: true } } } },
      },
    });
    const reps = await prisma.scientificRepresentative.findMany({
      where: { id: { in: [...new Set(matches.map(m => m.marketerRepId).filter(Boolean))] }, officeSource: OFFICE_SOURCE_WAREHOUSE }, select: { id: true },
    });
    const counted = new Set(reps.map(r => r.id));
    const byId = new Map(transits.map(t => [t.id, t]));
    const out = new Map();
    for (const m of matches) {
      if (!counted.has(m.marketerRepId)) continue;
      const t = byId.get(m.officeSaleId), y = m.mercatoSale, raw = parse(y.rawData);
      out.set(t.id, {
        transit: { id: t.id, date: day(t.saleDate, SHIFT), pharmacy: t.pharmacy, area: t.areaHint || '', warehouse: t.customer?.name ?? '', item: t.item?.name ?? '', quantity: Number(t.quantity) || 0 },
        yazen: { id: y.id, date: day(y.saleDate), pharmacy: String(raw.pharmacy || y.customer?.name || '').trim(), area: y.area?.name ?? '', item: y.item?.name ?? '', quantity: Number(y.quantity) || 0, rep: y.representative?.name ?? '' },
      });
    }
    return out;
  });
}

/** للعرض في «الطلبيات المكررة»: مقارنات شهر YYYY-MM (أو all)، الأحدث أولاً. */
export async function listTransitInYazen(fileIds, month = 'all') {
  const rows = [...(await loadTransitInYazen(fileIds)).values()];
  return rows.filter(r => !/^\d{4}-\d{2}$/.test(month || '') || r.transit.date.startsWith(month))
    .sort((a, b) => b.transit.date.localeCompare(a.transit.date));
}
