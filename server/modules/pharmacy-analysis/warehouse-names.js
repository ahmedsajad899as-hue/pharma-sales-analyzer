/**
 * warehouse-names.js — هل اسم الزبون في ملف المبيعات مذخر لا صيدلية؟
 *
 * ملف المكتب يبيع للصيدليات وللمذاخر معاً، وأسماء المذاخر غالباً بلا كلمة «مذخر»
 * («الفصول الاربعه»، «مزايا»، «سنايا»). المرجع هو أسماء المذاخر التي يعرفها النظام:
 *   • عمود «اسم المذخر» في ملفات ميركاتو (كل مذخر جهّز طلبية لمندوب)؛
 *   • مذاخر صفحات الستوك (StockWarehouse) وطلبيات المذاخر (OrderWarehouse).
 * المطابقة على مفتاح مُنظَّف: بلا «مذخر/شركة/للادوية…» وبلا «ال» وبلا ما بعد «/» أو «-».
 * الاسم يطابق إن تساوى المفتاحان، أو بدأ اسم الزبون باسم المذخر كاملاً متبوعاً بكلمة
 * («مزايا بغداد» ← «مزايا»).
 */

import prisma from '../../lib/prisma.js';

const GENERIC = new Set(['مذخر', 'مذاخر', 'شركه', 'شركة', 'للادويه', 'الادويه', 'ادويه', 'للتجاره', 'التجاره',
  'العلميه', 'للمستلزمات', 'الطبيه', 'المحدوده', 'مكتب', 'والمستلزمات']);

export function warehouseKey(name) {
  let s = String(name ?? '').split(/[\/\-–(]/)[0]
    .replace(/[أإآٱ]/g, 'ا').replace(/ة/g, 'ه').replace(/ى/g, 'ي')
    .replace(/[ـً-ٟ]/g, '').toLowerCase()
    .replace(/[^a-z0-9ء-ي\s]/g, ' ');
  const words = s.split(/\s+/).filter(Boolean)
    .filter(w => !GENERIC.has(w))
    .map(w => (w.length > 4 && w.startsWith('ال') ? w.slice(2) : w));
  return words.join(' ');
}

const TTL_MS = 15 * 60_000;
let cache = null; // { at, promise }

/** @returns {Promise<Set<string>>} مفاتيح أسماء المذاخر المعروفة */
export function loadWarehouseKeys() {
  if (cache && Date.now() - cache.at < TTL_MS) return cache.promise;
  const promise = (async () => {
    const [mercato, stock, order] = await Promise.all([
      prisma.$queryRawUnsafe(`
        SELECT DISTINCT substring(s."rawData" from '"(?:اسم المذخر|المذخر|warehouse)"[[:space:]]*:[[:space:]]*"([^"]+)"') AS name
          FROM sales s JOIN uploaded_files f ON f.id = s."uploadedFileId"
         WHERE f."sourceSystem" = 'mercato' AND s."isHidden" = false`).catch(() => []),
      prisma.stockWarehouse.findMany({ select: { name: true } }).catch(() => []),
      prisma.orderWarehouse.findMany({ select: { name: true } }).catch(() => []),
    ]);
    const keys = new Set();
    for (const r of [...mercato, ...stock, ...order]) {
      const k = warehouseKey(r.name);
      if (k && k.length >= 3) keys.add(k);
    }
    return keys;
  })();
  cache = { at: Date.now(), promise };
  promise.catch(() => { cache = null; });
  return promise;
}

/** مُطابِق مع ذاكرة لكل اسم — يُستدعى لكل صف (عشرات الآلاف) على بضع مئات من الأسماء. */
export function makeWarehouseMatcher(keys) {
  const memo = new Map();
  return (name) => {
    if (!name) return false;
    let v = memo.get(name);
    if (v !== undefined) return v;
    if (/مذخر|مذاخر/.test(name)) v = true;
    else if (/صيدلي/.test(name)) v = false; // «صيدلية X» صيدلية وإن شابه X اسم مذخر
    else {
      const k = warehouseKey(name);
      v = false;
      if (k) {
        if (keys.has(k)) v = true;
        else {
          const parts = k.split(' ');
          for (let i = parts.length - 1; i >= 1 && !v; i--) {
            const pre = parts.slice(0, i).join(' ');
            if (pre.length >= 4 && keys.has(pre)) v = true;
          }
        }
      }
    }
    memo.set(name, v);
    return v;
  };
}
