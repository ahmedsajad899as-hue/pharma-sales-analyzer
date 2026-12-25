// ════════════════════════════════════════════════════════════════════════════
// dupKeep.js — قرار «ليست مكررة — إبقاء» على زوج مشتبه بتكراره في ملف اللكوديشن.
//
// القرار يُحفظ داخل rawData.dupKeep لصف اللكوديشن نفسه (لا جدول مستقل): ينتقل مع الصف عند
// نقله بين الملفات، ويُحذف بحذفه، ويقرؤه كشف التكرار (manualDuplicateCheck) ومنع التكرار مع
// ميركاتو في التقارير (repLiquidation) من الصف مباشرة.
//
// كل مدخل: { kind: 'transit'|'mercato'|'self', id, sig, at, by }. الطرف الآخر يُعرف بمعرّفه
// mode:'shared' = «مكررة — احسبها للمندوبين»: طلبية واحدة تُحسب لكلا المندوبين في المبيعات
// (كالإبقاء تماماً) لكنها تخرج من ستوك المذخر مرة واحدة (pickSharedSkips). بلا mode = طلبيتان.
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

/**
 * صفوف اللكوديشن التي لا تُحسب في الستوك لأن نظيرتها المشتركة محسوبة. من كل مجموعة مترابطة
 * يُحسب صف واحد: من عُرف مذخره أولاً، ثم الأكبر كمية (مع البونص)، ثم الأقدم حفظاً.
 * نظير مُسح أو خارج الصفوف الممرَّرة لا يُسقط أحداً.
 * @param {{id:number, dupKeep?:object[], matched:boolean, qty:number}[]} rows
 * @returns {Set<number>}
 */
export function pickSharedSkips(rows) {
  const byId = new Map(rows.map(r => [r.id, r]));
  const parent = new Map(rows.map(r => [r.id, r.id]));
  const find = (x) => { while (parent.get(x) !== x) x = parent.get(x); return x; };
  for (const r of rows) for (const e of r.dupKeep || []) {
    if (e?.kind === 'self' && e.mode === 'shared' && byId.has(e.id)) parent.set(find(r.id), find(e.id));
  }
  const best = new Map();
  const better = (a, b) => (b.matched - a.matched) || (b.qty - a.qty) || (a.id - b.id);
  for (const r of rows) { const g = find(r.id); if (!best.has(g) || better(r, best.get(g)) < 0) best.set(g, r); }
  return new Set(rows.filter(r => best.get(find(r.id)) !== r).map(r => r.id));
}

/** يضيف القرار (بلا تكرار) ويُرجع القائمة الجديدة. */
export function addKeep(list, entry) {
  const cur = Array.isArray(list) ? list : [];
  return [...cur.filter(e => !(e?.kind === entry.kind && e.id === entry.id)), entry];
}
export const removeKeep = (list, kind, id) => (Array.isArray(list) ? list : []).filter(e => !(e?.kind === kind && e.id === id));
