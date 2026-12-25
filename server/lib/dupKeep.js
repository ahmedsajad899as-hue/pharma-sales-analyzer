// ════════════════════════════════════════════════════════════════════════════
// dupKeep.js — قرار «ليست مكررة — إبقاء» على زوج مشتبه بتكراره في ملف اللكوديشن.
//
// القرار يُحفظ داخل rawData.dupKeep لصف اللكوديشن نفسه (لا جدول مستقل): ينتقل مع الصف عند
// نقله بين الملفات، ويُحذف بحذفه، ويقرؤه كشف التكرار (manualDuplicateCheck) ومنع التكرار مع
// ميركاتو في التقارير (repLiquidation) من الصف مباشرة.
//
// كل مدخل: { kind: 'transit'|'mercato'|'self', id, sig, at, by }. الطرف الآخر يُعرف بمعرّفه
// أو ببصمة محتواه (sig): إعادة رفع ملف المكتب/ميركاتو تعطي الصف معرّفاً جديداً.
// ════════════════════════════════════════════════════════════════════════════

export const DUP_KINDS = ['transit', 'mercato', 'self'];

export function isKept(list, kind, id, sig = '') {
  if (!Array.isArray(list)) return false;
  return list.some(e => e?.kind === kind && ((id != null && e.id === id) || (sig && e.sig === sig)));
}

/** بصمة الطرف الآخر من قيم مطبَّعة مسبقاً (يوم، صيدلية، مفتاح ايتم، كمية، رقم فاتورة). */
export const dupSig = ({ day, pharmacy, itemKey, qty, invoice = '' }) =>
  [invoice || '', day ?? '', pharmacy || '', itemKey || '', Math.abs(Number(qty) || 0)].join('|').slice(0, 300);

/** يضيف القرار (بلا تكرار) ويُرجع القائمة الجديدة. */
export function addKeep(list, entry) {
  const cur = Array.isArray(list) ? list : [];
  return [...cur.filter(e => !(e?.kind === entry.kind && e.id === entry.id)), entry];
}
export const removeKeep = (list, kind, id) => (Array.isArray(list) ? list : []).filter(e => !(e?.kind === kind && e.id === id));
