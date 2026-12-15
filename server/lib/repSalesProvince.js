// ════════════════════════════════════════════════════════════════════════════
// repSalesProvince.js — توزيع مبيع المندوبين من ملفات ميركاتو واللكوديشن على المحافظات.
// هذا ما يظهر في حقل اللكوديشن بتبويب «مندوبين المحافظات».
// ════════════════════════════════════════════════════════════════════════════

/**
 * الصافي لكل محافظة وشركة بالدولار. الإرجاع يُطرح.
 *
 * @param {Array<{itemId:number|null, recordType?:string}>} rows
 * @param {object} ctx
 * @param {(row:object)=>string|null} ctx.provinceOf
 * @param {(row:object)=>number} ctx.usdOf
 * @param {(itemId:number|null)=>string|null} ctx.teamOfItem  null = ايتم بلا مدير: يدخل المحافظة لا الشركات
 * @param {(itemId:number|null)=>boolean} [ctx.allowItem]     نطاق المدير؛ بلا قيمة = كل الايتمات
 * @returns {{province:string, company:string|null, kind:string, usd:number}[]}
 */
export function aggregateFileRowsByProvince(rows, { provinceOf, usdOf, teamOfItem, allowItem = () => true }) {
  const out = new Map();
  for (const row of rows) {
    if (!allowItem(row.itemId)) continue;
    const province = provinceOf(row);
    if (!province) continue;
    const company = teamOfItem(row.itemId);
    const key = `${province}|${company ?? ''}`;
    const cell = out.get(key) ?? { province, company, kind: 'scientific', usd: 0 };
    const sign = String(row.recordType ?? '').trim().toLowerCase() === 'return' ? -1 : 1;
    cell.usd += sign * usdOf(row);
    out.set(key, cell);
  }
  return [...out.values()];
}
