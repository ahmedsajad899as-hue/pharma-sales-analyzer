// ════════════════════════════════════════════════════════════════════════════
// stockScope.js — نطاق شركات/ايتمات الستوك (UserStockCompanyAssignment /
// UserStockItemAssignment) لصفحة «Stock» (الجدول الخام) و«رصيد المذاخر».
//
// مستقل عمداً عن UserCompanyAssignment (تُديره officeScope.js تلقائياً بكل شركات
// المكتب لمدير/موظف المكتب — إعادة استعماله هنا كانت ستكسر ذلك). بُعد الايتمات
// فقط يرث تلقائياً من UserItemAssignment (نطاق المبيعات، تبويب «الايتمات») متى
// لم يُضبط نطاق ستوك صريح لهذا المستخدم — راجع resolveStockScope؛ تبويب «📦 نطاق
// الستوك» يبقى قادراً على تحديد نطاق مختلف يتجاوز هذا الافتراضي متى ضُبط صراحةً.
// نفس اصطلاح itemScope.js: قائمة فارغة = بلا تقييد (كل الشركات/الايتمات)، لا «صفر».
// ════════════════════════════════════════════════════════════════════════════

import prisma from './prisma.js';
import { normalizeItemKey } from './itemResolver.js';
import { areSimilar, normalizeStr, hasDifferentRoutes } from './fuzzyMatch.js';
import { asArray, detectCompanyCol, detectItemNameCol } from './stockMatrix.js';

/**
 * يوسِّع سطور تعيين ايتمات (itemId + اسمه) إلى {itemIds, itemNameKeys} — نفس الايتم
 * قد يتكرر كصفوف Item متعددة (كتالوج/مؤقت/لكل حساب) فالتوسيع بالاسم ضروري لالتقاطها كلها.
 */
async function expandItemAssignments(assigns) {
  if (!assigns.length) return { itemIds: null, itemNameKeys: null, itemAliasKeys: null };
  const itemNameKeys = new Set(assigns.map(a => normalizeItemKey(a.item?.name || '')).filter(Boolean));
  const directIds = assigns.map(a => a.itemId);
  if (!itemNameKeys.size) return { itemIds: [...new Set(directIds)], itemNameKeys, itemAliasKeys: new Set() };
  const allItems = await prisma.item.findMany({ select: { id: true, name: true, scientificCompanyId: true, isTemp: true } });
  const matchingIds = allItems.filter(i => itemNameKeys.has(normalizeItemKey(i.name || ''))).map(i => i.id);
  const itemIds = [...new Set([...directIds, ...matchingIds])];
  return { itemIds, itemNameKeys, itemAliasKeys: await loadScopeAliasKeys(itemIds, itemNameKeys, allItems) };
}

/**
 * مفاتيح الأسماء البديلة (ItemMergeRule) التي هدفها ايتم ضمن النطاق. ملف الستوك
 * يكتب «DEVIT-3 50000 I.U Cap» والكتالوج «DEVIT 3 50.000IU 8CAP» — لا احتواء ولا
 * تشابه كافٍ بينهما، فكان الصف يُحجب رغم وجود قاعدة توحيد محفوظة (2026-12-21).
 * تُطابَق تماماً فقط (لا احتواء/تشابه): القواعد فيها أسماء قصيرة ونصوص حرة.
 * وكما في resolveItemNameSync: اسم ايتم كتالوج قائم يسبق القاعدة، وقاعدة تخلط
 * IM بـIV لا تُطبَّق.
 */
async function loadScopeAliasKeys(itemIds, itemNameKeys, allItems) {
  const idSet = new Set(itemIds);
  const nameById = new Map(allItems.map(i => [i.id, i.name || '']));
  const catalogKeys = new Set(allItems.filter(i => i.scientificCompanyId && !i.isTemp).map(i => normalizeItemKey(i.name || '')));
  const rules = await prisma.itemMergeRule.findMany({ select: { fromKey: true, toItemId: true, toName: true } });
  const out = new Set();
  for (const r of rules) {
    if (!r.fromKey || catalogKeys.has(r.fromKey)) continue;
    const alive = r.toItemId != null && nameById.has(r.toItemId);
    const inScope = alive ? idSet.has(r.toItemId) : itemNameKeys.has(normalizeItemKey(r.toName || ''));
    if (!inScope) continue;
    const target = alive ? nameById.get(r.toItemId) : r.toName;
    if (hasDifferentRoutes(r.fromKey, normalizeStr(target))) continue;
    out.add(r.fromKey);
  }
  return out;
}

/**
 * نطاق ستوك المستخدم — كل بُعد null إن لم يكن مقيَّداً.
 * @param {number|null} userId
 * @returns {Promise<{
 *   itemIds: number[]|null, itemNameKeys: Set<string>|null, itemAliasKeys: Set<string>|null,
 *   companyIds: number[]|null, companyNameKeys: Set<string>|null,
 * }>}
 */
export async function resolveStockScope(userId) {
  const empty = { itemIds: null, itemNameKeys: null, itemAliasKeys: null, companyIds: null, companyNameKeys: null };
  if (!userId) return empty;

  const [stockItemAssigns, companyAssigns] = await Promise.all([
    prisma.userStockItemAssignment.findMany({ where: { userId }, select: { itemId: true, item: { select: { name: true } } } }),
    prisma.userStockCompanyAssignment.findMany({ where: { userId }, select: { companyId: true, company: { select: { name: true } } } }),
  ]);

  // تبويب «📦 نطاق الستوك» له الأولوية دائماً إن ضُبط صراحةً لهذا المستخدم. لو لم
  // يُضبط إطلاقاً (لا سطر واحد)، نرث نطاق المبيعات العادي (تبويب «الايتمات»،
  // UserItemAssignment) كافتراضي — أغلب من يعيّن ايتمات مستخدم يفعل ذلك من تبويب
  // واحد ويتوقع أن يتقيّد به المستخدم في كل الصفحات، لا في المبيعات فقط. كانت
  // ايتمات مُقيَّدة هناك تظهر كاملة بلا تقييد في Stock/رصيد المذاخر رغم ذلك.
  let itemAssigns = stockItemAssigns;
  if (!itemAssigns.length) {
    itemAssigns = await prisma.userItemAssignment.findMany({
      where: { userId }, select: { itemId: true, item: { select: { name: true } } },
    });
  }
  const { itemIds, itemNameKeys, itemAliasKeys } = await expandItemAssignments(itemAssigns);

  let companyIds = null, companyNameKeys = null;
  if (companyAssigns.length) {
    companyIds = [...new Set(companyAssigns.map(a => a.companyId))];
    companyNameKeys = new Set(companyAssigns.map(a => normalizeItemKey(a.company?.name || '')).filter(Boolean));
  }

  return { itemIds, itemNameKeys, itemAliasKeys, companyIds, companyNameKeys };
}

/** هل النطاق بلا أي تقييد على الإطلاق — تفادي أي معالجة إضافية للحالة الشائعة */
export function isUnrestricted(scope) {
  return !scope || (scope.itemIds === null && scope.companyIds === null);
}

// أحرف/أرقام فقط (بكل اللغات) — يُسقط الفواصل والرموز التي تُلصَق بها الأعمدة
// الملصَقة في ملفات الستوك الخام دون أن يُسقط حروف عربية أو تشكيل الايتمات.
const alnumKey = (s) => normalizeItemKey(s).replace(/[^\p{L}\p{N}]/gu, '');
const MIN_CONTAIN_LEN = 3; // دون هذا الطول احتمال تطابق عرضي بريء مرتفع جداً

/**
 * هل يقع نص حر ضمن مجموعة مفاتيح أسماء النطاق — تام، ثم احتواء بعد تجريد كل حرف
 * غير أبجدي/رقمي، ثم تشابه. مشترك بين صفحة Stock الخام (filterStockMatrixRows)
 * وأرصدة رصيد المذاخر (makeBalanceScopeFilter) كي لا تتفق الصفحتان على البيانات
 * وتختلفا على من يراها. keys=null يعني بُعداً غير مقيَّد.
 */
function matchesNameScope(raw, keys) {
  if (!keys) return true;
  const key = normalizeItemKey(raw);
  if (!key) return false;
  if (keys.has(key)) return true;
  const rawAlnum = alnumKey(raw);
  if (rawAlnum.length >= MIN_CONTAIN_LEN) {
    for (const k of keys) {
      const kAlnum = alnumKey(k);
      if (kAlnum.length >= MIN_CONTAIN_LEN && (rawAlnum.includes(kAlnum) || kAlnum.includes(rawAlnum))) return true;
    }
  }
  for (const k of keys) if (areSimilar(raw, k)) return true;
  return false;
}

/**
 * مُرشِّح StockBalance بنطاق المستخدم — يدمج بُعدي الشركة/الايتم (AND)، كل بُعد
 * يُطبَّق فقط إن كان مقيَّداً.
 *
 * كان هذا شرط Prisma (buildStockBalanceWhere) يطابق بُعدين بطريقة تُصفّر النتيجة:
 *   • الايتم بالـ FK وحده (itemId) — وهو null لكل ايتم لم يُربط بالكتالوج بثقة
 *     alias/exact/high وقت الاستيعاب، فكل رصيد لايتم غير مربوط كان يختفي للأبد
 *     حتى لو كان اسمه نفسه ضمن ايتمات النطاق.
 *   • الشركة بأسماء ScientificCompany، بينما StockBalance.companyName يُكتب من
 *     كتالوج Company (جدول آخر، resolveCompanyLabel) — تطابق تام عبر جدولين
 *     مختلفين يفشل عند أي فرق تهجئة، فتُحجب كل الأرصدة.
 * النتيجة كانت صفحة Stock الخام تعرض الصفوف و«رصيد المذاخر» فارغة تماماً. الآن
 * كلتاهما تستعملان matchesNameScope نفسها، والايتم يُقبل بالـ FK أو بمفتاح اسمه.
 *
 * @param {Awaited<ReturnType<typeof resolveStockScope>>} scope
 * @returns {(b: {itemId: number|null, itemKey: string, itemName: string, companyName: string|null}) => boolean}
 */
export function makeBalanceScopeFilter(scope) {
  if (isUnrestricted(scope)) return () => true;
  const itemIdSet = scope.itemIds ? new Set(scope.itemIds) : null;
  return (b) => {
    if (itemIdSet) {
      const byId = b.itemId != null && itemIdSet.has(b.itemId);
      // itemKey مُطبَّع بنفس normalizeItemKey المستعمل في بناء itemNameKeys
      const byKey = !!(scope.itemNameKeys?.has(b.itemKey) || scope.itemAliasKeys?.has(b.itemKey));
      if (!byId && !byKey && !matchesNameScope(b.itemName, scope.itemNameKeys)) return false;
    }
    if (scope.companyNameKeys?.size && !matchesNameScope(b.companyName ?? '', scope.companyNameKeys)) return false;
    return true;
  };
}

/**
 * فلترة صفوف ملف Stock الخام (SalesDataFile.rows) بنطاق المستخدم — اسم
 * الشركة/الايتم هنا نص حر لم يمرّ بأي مطابقة مسبقة (بعكس StockBalance)، وغالباً
 * مُلصَق بلا فواصل (شوهد فعلياً: "AL-HAYATIRAQIN/A" لشركة كتالوجها "AL-HAYATI"،
 * "DevaTurkeyN/A" لـ"Deva") — تشابه Levenshtein (areSimilar) يفشل مع هذا
 * الإلصاق (نسب تشابه ~0.3-0.5، تحت العتبة) رغم أن الاسم موجود فعلاً داخل النص.
 * لذا المطابقة: تامة أولاً، وإلا احتواء بعد تجريد كل حرف غير أبجدي/رقمي (تُطابِق
 * "alhayati" داخل "alhayatiraqina")، وإلا تشابه كاحتياط أخير لفروق الكتابة
 * الحقيقية (لا الإلصاق).
 * @param {any[]} rows
 * @param {string[]} fixedCols
 * @param {Awaited<ReturnType<typeof resolveStockScope>>} scope
 */
export function filterStockMatrixRows(rows, fixedCols, scope) {
  if (isUnrestricted(scope)) return rows;

  const itemCol = detectItemNameCol(fixedCols);
  const companyCol = detectCompanyCol(fixedCols);

  return rows.filter(row => {
    const rawItem = String(row?.[itemCol] ?? '').trim();
    const itemOk = !!scope.itemAliasKeys?.has(normalizeItemKey(rawItem)) || matchesNameScope(rawItem, scope.itemNameKeys);
    const companyOk = matchesNameScope(String(row?.[companyCol] ?? '').trim(), scope.companyNameKeys);
    return itemOk && companyOk;
  });
}

/** يفلتر rows كل ملفات Stock (SalesDataFile) دفعة واحدة — يُستعمل في GET /api/sales-data-files */
export function filterStockFiles(files, scope) {
  if (isUnrestricted(scope)) return files;
  return files.map(f => ({
    ...f,
    rows: filterStockMatrixRows(asArray(f.rows), asArray(f.fixedCols), scope),
  }));
}

// ════════════════════════════════════════════════════════════════════════════
// توحيد اسم الشركة على صفحة Stock الخام — نفس آلية StockCompanyNameLink المستعملة
// أصلاً في stock-ledger.service.js (resolveCompanyLabel) عند استيعاب حركات رصيد
// المذاخر، لكنها لم تكن مُطبَّقة إطلاقاً على صفحة «Stock» (الجدول الخام) نفسها —
// فنفس الشركة تظهر بتهجئتين مختلفتين بين ملف وآخر («Marcyrl» مقابل
// «REMASEEygptN/A») بلا أي توحيد. هذا لا يُعدّل الملف المرفوع الأصلي (SalesDataFile
// يبقى كما رُفع) — التوحيد يحصل عند القراءة فقط، فيمكن تصحيحه لاحقاً بلا فقدان بيانات.
// ════════════════════════════════════════════════════════════════════════════

/**
 * مُحلِّل اسم شركة جاهز لمستخدم — رابط محفوظ (StockCompanyNameLink) أولاً، وإلا
 * تطابق تام مع كتالوج Company الخاص به، وإلا يبقى الاسم كما ورد. نفس منطق
 * resolveCompanyLabel المحلي في stock-ledger.service.js، مُصدَّر هنا ليُعاد استعماله
 * في قراءة صفحة Stock أيضاً (ولسكربتات الترحيل التي تحتاج نفس القرار).
 * @param {number} userId
 * @returns {Promise<(raw: string) => string>}
 */
export async function loadCompanyLabelResolver(userId) {
  const [links, cos] = await Promise.all([
    prisma.stockCompanyNameLink.findMany({ where: { userId }, select: { fromKey: true, companyId: true } }),
    prisma.company.findMany({ where: { userId }, select: { id: true, name: true } }),
  ]);
  const linkByKey = new Map(links.map(l => [l.fromKey, l.companyId]));
  const nameById = new Map(cos.map(c => [c.id, c.name]));
  const nameByKey = new Map(cos.map(c => [normalizeItemKey(c.name), c.name]));

  return (raw) => {
    const trimmed = String(raw ?? '').trim();
    if (!trimmed) return trimmed;
    const key = normalizeItemKey(trimmed);
    if (linkByKey.has(key)) {
      const companyId = linkByKey.get(key);
      return companyId ? (nameById.get(companyId) ?? trimmed) : trimmed;
    }
    return nameByKey.get(key) ?? trimmed;
  };
}

/** يُطبِّق مُحلِّل اسم الشركة على عمود الشركة في rows كل ملفات Stock — يُستعمل في
 *  GET /api/sales-data-files قبل الفلترة، كي تُطابِق rows القانونية نطاق المستخدم. */
export function applyCompanyLabelsToFiles(files, resolveLabel) {
  return files.map(f => {
    const fixedCols = asArray(f.fixedCols);
    const companyCol = detectCompanyCol(fixedCols);
    if (!companyCol) return f;
    const rows = asArray(f.rows).map(r => (r && Object.prototype.hasOwnProperty.call(r, companyCol))
      ? { ...r, [companyCol]: resolveLabel(r[companyCol]) }
      : r);
    return { ...f, rows };
  });
}
