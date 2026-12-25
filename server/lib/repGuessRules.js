// ════════════════════════════════════════════════════════════════════════════
// repGuessRules.js — من يحقّ له أن يكون «المندوب العلمي» المقترَح لصف طلبية.
// قواعد نقية بلا قاعدة بيانات (npm run test:rep-guess) يستعملها
// attachScientificRepGuess في orders.service.js.
// ════════════════════════════════════════════════════════════════════════════

import { REP_ROLES } from './areaScope.js';

/**
 * سجلّ ScientificRepresentative لا يمثّل مندوباً: ensureLinkedRepId يُنشئ سجلاً لأي
 * حساب تُعيَّن له مناطق، ومنهم مدراء الشركات. مناطق ذلك السجلّ كانت تجعل المدير
 * مرشّحاً، ولو كان وحده في المنطقة حُسم مندوباً للطلبية.
 *
 * @param {string[]} linkedRoles أدوار الحسابات المرتبطة بالسجلّ
 * @param {string} nameKey repCoreKey لاسم السجلّ
 * @param {Set<string>} nonRepNameKeys أسماء الحسابات غير المندوبين في المكتب
 */
export function isManagementRepRecord(linkedRoles, nameKey, nonRepNameKeys) {
  if (linkedRoles.some(r => REP_ROLES.has(r))) return false;
  return linkedRoles.length > 0 || nonRepNameKeys.has(nameKey);
}

/**
 * فهرس أسماء المحافظات (وأسمائها البديلة) ← معرّفها.
 * @param {{id:number,name:string,aliases?:string|null}[]} provinces
 * @param {(s:string)=>string} normalize normalizeAreaName
 */
export function provinceIdByNameKey(provinces, normalize) {
  const map = new Map();
  for (const p of provinces || []) {
    let aliases = [];
    try { aliases = JSON.parse(p.aliases || '[]'); } catch { aliases = []; }
    for (const n of [p.name, ...(Array.isArray(aliases) ? aliases : [])]) {
      const k = normalize(String(n ?? ''));
      if (k && !map.has(k)) map.set(k, p.id);
    }
  }
  return map;
}

/**
 * محافظة صفّ Area. المناطق لكل حساب، وكثير منها بلا provinceId («ناصريه» لمندوب ذي قار،
 * 2026-11-23) فلا يغطّي مندوبُها طلبيةً كُتب فيها اسم المحافظة. بالترتيب:
 * provinceId المسجّل ← سمِيّ مربوط بمحافظة **واحدة** ← اسم المنطقة اسمُ/بديلُ محافظة.
 * @returns {(a:{id:number,name:string,provinceId:number|null}) => number|null}
 */
export function areaProvinceResolver(areas, provinceByKey, normalize) {
  const byName = new Map(); // اسم ← محافظات سميّاته المربوطة
  for (const a of areas || []) {
    if (a.provinceId == null) continue;
    const k = normalize(String(a.name ?? ''));
    if (!k) continue;
    if (!byName.has(k)) byName.set(k, new Set());
    byName.get(k).add(a.provinceId);
  }
  return (a) => {
    if (a.provinceId != null) return a.provinceId;
    const k = normalize(String(a.name ?? ''));
    if (!k) return null;
    // السميّ المربوط أولاً: «القادسية» منطقة في الكرخ واسم محافظة معاً — مناطقها المربوطة
    // ببغداد تحسم. سميّات بمحافظتين = لبس، لا رجوع لاسم المحافظة.
    const peers = byName.get(k);
    if (peers) return peers.size === 1 ? [...peers][0] : null;
    return provinceByKey.get(k) ?? null;
  };
}

/**
 * النطاق الجغرافي لصف طلبية. طلبيات المحافظات كثيراً ما تكتب اسم المحافظة («النجف») لا
 * منطقة داخلها، فلا يطابق صفّ Area ويسقط فلتر المنطقة فيُقترح مندوبو بغداد. المنطقة
 * المطابقة تبقى الأولى: «القادسية» منطقة في الكرخ ومحافظة معاً.
 */
export function rowCoverage({ areaIds, areaKey, provinceByKey, areaIdsByProvince }) {
  if (areaIds.size > 0) return { areaIds, provinceId: null };
  const provinceId = areaKey ? (provinceByKey.get(areaKey) ?? null) : null;
  if (provinceId == null) return { areaIds, provinceId: null };
  return { areaIds: new Set(areaIdsByProvince.get(provinceId) || []), provinceId };
}

/** هل يغطّي المرشّح نطاق الصف؟ بمنطقة منه، أو بتعيين/فريق على المحافظة نفسها. */
export function candidateCoversRow(c, { areaIds, provinceId }) {
  if (provinceId != null && c.provinces?.has(provinceId)) return true;
  for (const id of areaIds) if (c.areas.has(id)) return true;
  return false;
}

/**
 * نطاق صف طلبية كروب **معروف المحافظة** (WaGroupLink.provinceId، 2026-12-25). اسم المحافظة قد
 * يكون اسم حيّ في محافظة أخرى («المثنى» حيّ في النجف ومحافظة السماوة) فكان الحيّ يغلب ويُقترح
 * مندوبو النجف. المحافظة هنا بالمعرّف لا بالاسم، فلا لبس:
 *  • المنطقة تُقبل فقط إن كانت داخل محافظة الكروب، وإلا فالمحافظة كلها.
 *  • المندوب من المحافظة: معيَّن لها/لفريقها، أو له منطقة مسجّلة فيها (home). إن لم يوجد أحد
 *    فمن تُنسب منطقته لها بالاسم.
 *  • بغداد (soft): كروبها يستقبل طلبيات محافظات، فمنطقة/محافظة مكتوبة خارجها ⇒ null (القاعدة العامة).
 * @returns {{ coverage:{areaIds:Set<number>,provinceId:number|null}, scope:object[], pool:object[] }|null}
 */
export function boundRowScope({ provinceId, soft = false, areaIds, namedProvinceId = null, provinceOfArea, provinceAreaIds, candidates }) {
  const inside = [...areaIds].filter(id => provinceOfArea(id) === provinceId);
  if (soft && !inside.length && (areaIds.size > 0 || (namedProvinceId != null && namedProvinceId !== provinceId))) return null;
  const whole = { areaIds: new Set(provinceAreaIds || []), provinceId };
  const home = candidates.filter(c => c.home?.has(provinceId));
  const scope = home.length ? home : candidates.filter(c => candidateCoversRow(c, whole));
  if (inside.length) {
    const coverage = { areaIds: new Set(inside), provinceId: null };
    const pool = scope.filter(c => candidateCoversRow(c, coverage));
    if (pool.length) return { coverage, scope, pool };
  }
  return { coverage: whole, scope, pool: scope };
}

/**
 * هل الصنف مُعيَّن لهذا المندوب بعينه؟ (قرار صاحب المشروع 2026-11-06) تعيين الايتم هو
 * المعيار في بغداد والمحافظات، لا الشركة التي ينتمي لها المندوب: من عُيِّن له الصنف يغلب من
 * يغطّيه بتعيين الشركة. المصدران: تعيين الحساب (items) وتعيين الفريق/السجلّ (ownedItems)،
 * والمطابقة بالاسم لأن الصنف نفسه قد يكون بصفّ كتالوج آخر.
 */
export function candidateHoldsItem(c, { itemId = null, itemKey = '' }) {
  if (itemId != null && (c.items?.has(itemId) || c.ownedItems?.has(itemId))) return true;
  return Boolean(itemKey && c.heldKeys?.has(itemKey));
}

/**
 * هل يمكن أن يكون هذا المرشّح صاحب الصنف؟ تعيين صريح لا يضمّ الصنف ينفي الملكية،
 * وغياب أي تعيين يعني «الكل». العلامة التجارية تكفي لأن الجرعة قد تكون صفّاً آخر.
 * صنف غير مربوط بالكتالوج لا يُنفى باسمه: القراءة قد تكون بتهجئة مختلفة.
 */
export function candidateOwnsItem(c, { itemId = null, itemKey = '', brand = '', sciId = null }) {
  if (candidateHoldsItem(c, { itemId, itemKey })) return true;
  if (sciId != null && c.allItemCompanies?.has(sciId)) return true;
  if (itemId != null && c.explicitItems.size > 0) {
    return c.explicitItems.has(itemId)
      || (itemKey && c.itemKeys.has(itemKey))
      || (brand && c.brands.has(brand))
      || false;
  }
  if (sciId != null && c.explicitItems.size === 0) {
    const assigned = c.companies.size + c.ownedCompanies.size;
    return assigned === 0 || c.companies.has(sciId) || c.ownedCompanies.has(sciId);
  }
  return true;
}

/**
 * (طلب صاحب المشروع 2026-11-07) حين تبقى الأدلة بلا حسم، لا تُترك الخانة فارغة:
 * - مندوب واحد (غير تيم ليدر) بين المرشّحين ⇒ هو المندوب.
 * - لا مندوب، أو أكثر من مندوب بلا ما يفرّق بينهم ⇒ التيم ليدر: قائد نطاق الصف
 *   (فريق المحافظة / قائد مندوبي المنطقة) أولاً، وإلا القائد الوحيد بين المرشّحين.
 * @param {{id:number,name:string}[]} candidates
 * @param {(c:{id:number,name:string})=>boolean} isLeader
 * @param {{id:number,name:string}|null} scopeLeader
 * @returns {{ pick: {id:number,name:string}, kind: 'rep'|'leader' } | null}
 */
export function pickRepOrLeader(candidates, isLeader, scopeLeader = null) {
  const list = candidates || [];
  const reps = list.filter(c => !isLeader(c));
  if (reps.length === 1) return { pick: reps[0], kind: 'rep' };
  if (scopeLeader) return { pick: scopeLeader, kind: 'leader' };
  const leaders = list.filter(c => isLeader(c));
  if (leaders.length === 1) return { pick: leaders[0], kind: 'leader' };
  return null;
}
