// ════════════════════════════════════════════════════════════════════════════
// repSaleTypes.js — أنواع الطلبية في «مبيعات المندوبين» (طلب المستخدم 2026-12-15).
//
//   office     مكتب: يجهّزها المكتب للصيدلية مباشرةً، وتُؤكَّد حين تظهر في ملف مبيعات المكتب.
//   warehouse  مذخر: تُرسل لمذخر خارج ميركاتو، وهي نفسها طلبية في «طلبيات المذاخر» (repOrderId).
//   condition  لكوديشن: الصيدلية سحبت من المذخر بلا المندوب، فهي تمّت وتُسجَّل مؤكدة بفاتورتها (إلزامية).
//   mercato    ميركاتو: أُرسلت من تطبيق ميركاتو، وتُؤكَّد من ملفه.
//   null       سُجّلت قبل الأنواع، أو من البوت ونموذج واتساب.
// ════════════════════════════════════════════════════════════════════════════

export const SALE_TYPES = ['office', 'warehouse', 'condition', 'mercato'];

export const parseSaleType = (v) => (SALE_TYPES.includes(v) ? v : null);

/** رأس سجلّ «مبيعات المندوبين» لطلبية من «طلبيات المذاخر»: الحقول المشتركة بين الصفحتين. */
export const saleOfOrder = (order) => ({
  saleType: 'warehouse',
  saleDate: order.orderDate,
  pharmacyName: order.pharmacyName,
  areaName: order.areaName ?? null,
  warehouseName: order.warehouseName,
  notes: order.notes ?? null,
  createdById: order.createdById,
  officeId: order.officeId ?? null,
});
