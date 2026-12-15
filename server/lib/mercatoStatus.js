// ════════════════════════════════════════════════════════════════════════════
// mercatoStatus.js — حالة الطلبية والمادة في صفوف ملف ميركاتو الخام.
// يقرؤها رصيد المذاخر (stock-ledger) وتأكيد طلبيات المندوبين (repSaleReconcile.js).
// ════════════════════════════════════════════════════════════════════════════

/** حالات «حالة طلبية المذخر» التي تعني أن الطلبية جُهّزت. */
export const MERCATO_SALE_STATUSES = new Set(['جاهزة للتسليم', 'تم التوصيل']);
/** حالات «حالة المادة بطلبية المذخر» التي تعني أن المادة لن تُجهَّز. */
export const MERCATO_EXCLUDED_ITEM_STATUSES = new Set(['نعتذر عن التجهيز', 'المادة غير متوفرة']);

const normKey = (s) => String(s ?? '').trim().replace(/[أإآٱ]/g, 'ا').replace(/ة/g, 'ه').replace(/\s+/g, ' ');
const isItemStatusKey = (k) => k.includes('حاله') && k.includes('ماده');
const isOrderStatusKey = (k) => k.includes('حاله') && k.includes('طلبي') && !k.includes('ماده');
const parse = (raw) => {
  if (raw && typeof raw === 'object') return raw;
  try { return JSON.parse(raw || '{}') || {}; } catch { return {}; }
};

/** أعمدة الحالة المعبّأة كما وردت: {اسم العمود: القيمة}. */
export function mercatoStatusFields(rawData) {
  const raw = parse(rawData);
  const out = {};
  for (const k of Object.keys(raw)) {
    const n = normKey(k);
    if ((isOrderStatusKey(n) || isItemStatusKey(n)) && String(raw[k] ?? '').trim()) out[k] = raw[k];
  }
  return out;
}

/** الصف الخام بعد تحديث حالته، أو null إن لم يتغيّر شيء. */
export function withStatusFields(rawData, status) {
  const raw = parse(rawData);
  const keys = Object.keys(status ?? {}).filter(k => String(raw[k] ?? '').trim() !== String(status[k]).trim());
  if (!keys.length) return null;
  for (const k of keys) raw[k] = status[k];
  return JSON.stringify(raw);
}

/**
 * @returns {{state:'ready'|'refused'|'waiting', label:string}} ملف بلا عمود حالة: الصف مبيع
 *          فعلي كما تعامله التقارير، فهو ready.
 */
export function mercatoRowState(rawData) {
  let order = '';
  let item = '';
  for (const [k, v] of Object.entries(mercatoStatusFields(rawData))) {
    if (isItemStatusKey(normKey(k))) item ||= String(v).trim();
    else order ||= String(v).trim();
  }
  if (MERCATO_EXCLUDED_ITEM_STATUSES.has(item)) return { state: 'refused', label: item };
  if (order && !MERCATO_SALE_STATUSES.has(order)) return { state: 'waiting', label: order };
  return { state: 'ready', label: order };
}
