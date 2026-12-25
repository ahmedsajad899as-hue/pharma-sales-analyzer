// ════════════════════════════════════════════════════════════════════════════
// قواعد شركات/ايتمات الأعضاء وتعميم نطاق المدير — منطق نقيّ بلا قاعدة بيانات.
// اختبار: scripts/test-scope-broadcast.mjs
//
// قائمة ايتمات فارغة = بلا تحديد (كل ايتمات شركاته، وللمندوب العلمي ايتمات مديره).
// ════════════════════════════════════════════════════════════════════════════

const uniq = (list) => [...new Set(list)];
export const sameSet = (a, b) => {
  const x = new Set(a); const y = new Set(b);
  return x.size === y.size && [...x].every(v => y.has(v));
};

/** من يشملهم التعميم: التيم ليدر/المشرف والمندوب العلمي (والمسوّق مع مدير المسوقين). */
export const BROADCAST_ROLES = ['team_leader', 'supervisor', 'scientific_rep'];

/**
 * موقع عضو من تعميم مدير:
 *   'replace' تيمه وحده ← نسخة من شركات وايتمات المدير
 *   'merge'   مشترك مع مدير آخر أو قائد محافظة ← يُضاف له فقط ولا يُحذف شيء
 *   'other'   مندوب مدير آخر وصلناه عبر قائد محافظة مشترك ← لا يُمَس
 * @param {{ managerId:number, directManagerIds:number[], leadManagerIds:number[],
 *   isProvinceLeader:boolean, primaryCompanyId:number|null, managerPrimaryId:number|null }} p
 *   directManagerIds = مدراء الشركات المرتبطون به مباشرة؛ leadManagerIds = مدراء الشركات فوق قائده.
 */
export function broadcastMode({ managerId, directManagerIds, leadManagerIds, isProvinceLeader, primaryCompanyId, managerPrimaryId }) {
  const direct = uniq(directManagerIds);
  if (direct.length) {
    if (!direct.includes(managerId)) return isProvinceLeader ? 'merge' : 'other';
    return direct.length > 1 || isProvinceLeader ? 'merge' : 'replace';
  }
  if (isProvinceLeader) return 'merge';
  const viaLead = uniq(leadManagerIds);
  if (viaLead.every(id => id === managerId)) return 'replace';
  // قائده يتبع أكثر من مدير: شركته الرئيسية تحسم
  return primaryCompanyId != null && primaryCompanyId === managerPrimaryId ? 'replace' : 'other';
}

/**
 * مزامنة السوبر أدمن «مع كل التابعين»: نفس قواعد التعميم، وتعمل أيضاً من حساب غير مدير شركة
 * (تيم ليدر، مدير منتج…). المندوب المشترك لا تُحذف شركاته ولا ايتماته عند مديره الآخر.
 * @param {Parameters<typeof broadcastMode>[0] & { sourceIsCompanyManager:boolean,
 *   sourceManagerIds:number[], seatCount:number }} p
 *   sourceManagerIds = مدراء الشركات فوق المصدر؛ seatCount = مقاعد العضو في فرق المحافظات.
 */
export function syncMode({ sourceIsCompanyManager, sourceManagerIds, seatCount, ...p }) {
  let mode;
  if (sourceIsCompanyManager) mode = broadcastMode(p);
  else {
    const direct = uniq(p.directManagerIds);
    const shared = direct.length > 1 || direct.some(id => !sourceManagerIds.includes(id));
    mode = shared || p.isProvinceLeader ? 'merge' : 'replace';
  }
  // مشترك بمقاعد المحافظة بلا رابط مباشر بمدرائه
  return mode === 'replace' && seatCount > 1 ? 'merge' : mode;
}

/**
 * شركات وايتمات العضو بعد التعميم.
 * @param {{companyIds:number[], itemIds:number[], primaryCompanyId:number|null}} manager
 * @param {{companyIds:number[], itemIds:number[], primaryCompanyId:number|null}} member
 * @param {'replace'|'merge'} mode
 * @param {number[]} managerCatalog ايتمات كتالوج شركات المدير (حين لا تحديد عند المدير)
 */
export function broadcastScope(manager, member, mode, managerCatalog) {
  const merge = mode === 'merge';
  const companyIds = merge ? uniq([...member.companyIds, ...manager.companyIds]) : uniq(manager.companyIds);
  let itemIds;
  if (!merge) itemIds = uniq(manager.itemIds);
  // المشترك بلا تحديد يعمل أصلاً على كل ايتماته: قائمة صريحة كانت ستضيّقه على ايتمات هذا المدير
  else if (!member.itemIds.length) itemIds = [];
  else itemIds = uniq([...member.itemIds, ...(manager.itemIds.length ? manager.itemIds : managerCatalog)]);
  const primaryCompanyId = companyIds.includes(member.primaryCompanyId) ? member.primaryCompanyId
    : companyIds.includes(manager.primaryCompanyId) ? manager.primaryCompanyId : companyIds[0] ?? null;
  return {
    companyIds, itemIds, primaryCompanyId,
    companiesChanged: !sameSet(companyIds, member.companyIds),
    itemsChanged: !sameSet(itemIds, member.itemIds),
  };
}

/**
 * الايتمات المحفوظة بعد تعديل يدوي.
 * @param {{ mode:'list'|'manager'|'all', stored:number[], shown:number[], wanted:number[],
 *   visible:Set<number>, catalog:number[] }} p
 *   stored = المحفوظ؛ shown = ما ظهر مؤشَّراً للمعدِّل؛ visible = كل ايتمات كتالوج المكتب؛
 *   catalog = ايتمات الشركات المختارة الآن.
 * @returns {number[]|null} null = لا تغيير
 */
export function editedItems({ mode, stored, shown, wanted, visible, catalog }) {
  if (sameSet(wanted, shown)) return null;
  // «كل ايتمات شركاته» تبقى كذلك عند إضافة/حذف شركة كاملة: لا تتحوّل إلى قائمة ثابتة
  if (mode === 'all' && catalog.length && sameSet(wanted, catalog)) return stored.length ? [] : null;
  // ما لا يراه المعدِّل (ايتم خارج كتالوج المكتب) يبقى كما هو
  return uniq([...stored.filter(id => !visible.has(id)), ...wanted]);
}
