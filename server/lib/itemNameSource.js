// مصدر اسم ايتم في طابور المراجعة: الملف المرفوع، أو طريقة الإدخال إن لم يأتِ من ملف مبيعات.

const day = (d) => (d ? new Date(d).toLocaleDateString('en-GB', { timeZone: 'Asia/Baghdad' }) : '');

/**
 * دالة نقية: وصف مصدر صف مبيعات واحد.
 * @param {{rawData?:string|null, fileName?:string|null, batch?:{originalName:string, uploadedAt?:Date}|null}} row
 */
export function rowSource({ rawData, fileName, batch }) {
  let raw = {};
  try { raw = JSON.parse(rawData || '{}') || {}; } catch { /* صف تالف: يبقى اسم الملف */ }
  const at = day(batch?.uploadedAt);
  const entered = (label) => (at ? `${label} (${at})` : label);
  // صفوف insertManualSales تحمل source، واسم رفعتها «إدخال يدوي» العام لا يفيد
  if (raw.channel === 'province') return entered('ملف مسوقي المحافظات');
  if (raw.source === 'warehouse-gap-template') return entered('قالب المذاخر (إكسل)');
  if (raw.source === 'viber-order') return entered('طلبية فايبر');
  if (raw._botOrderId) return entered('طلبية واتساب');
  if (raw.source) return entered('إدخال يدوي');
  return batch?.originalName || fileName || null;
}

/** المصادر المختلفة لصفوف ايتم واحد، بلا تكرار (3 كحد أقصى). */
export function itemNameSources(rows) {
  return [...new Set(rows.map(rowSource).filter(Boolean))].slice(0, 3);
}
