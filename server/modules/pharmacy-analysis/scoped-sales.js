/**
 * scoped-sales.js — مصدر واحد لصفوف المبيعات التي تقرأها صفحة Pharmacy Net.
 *
 * لماذا مُستخرَج: كانت كل من pharmacy-analysis.controller.js (تبويبا الصيدليات
 * والايتمات) و pharmacy-alerts.service.js (تبويب التنبيهات + المُجدوِل) تجلب
 * النطاق نفسه باستعلام خاص بها، ولكلٍّ نسخته من resolveFileScope ومن منطق
 * إسقاط التكرار — فاختلفت أرقام التبويبات، ودُفع ثمن الاستعلام الضخم مرتين.
 */

import prisma from '../../lib/prisma.js';
import { buildItemScopeFilter, resolveEffectiveItemIds } from '../../lib/itemScope.js';
import { resolveFileScope } from '../../lib/fileScope.js';
import { pharmacyKey } from '../../lib/pharmacyKey.js';
import { loadPharmacyAliasMap } from '../../lib/pharmacyResolver.js';
import { isUndatedDate } from '../../lib/salesMonths.js';
import { getDataVersion } from '../../lib/dataVersion.js';
import { versionMemo } from '../../lib/versionMemo.js';
import { loadWarehouseKeys, makeWarehouseMatcher } from './warehouse-names.js';
import { resolveSalesSourceScope, dropSalesSourceDuplicates, fileKind } from './sales-source.js';

/** خيارات النطاق من الاستعلام: withSales=1 يضيف ملفات «تحليل المبيعات» المفعّلة. */
export const scopeOpts = (req) => ({ withSales: req.query.withSales === '1' });

/** تطبيع عربي للمطابقة الضبابية. */
export function norm(s = '') {
  return String(s).trim()
    .replace(/[أإآٱ]/g, 'ا')
    .replace(/ة/g, 'ه')
    .replace(/ـ/g, '')
    .replace(/[ً-ٟ]/g, '')
    .replace(/\s+/g, ' ')
    .toLowerCase();
}

export const dayKey = (d) => (d ? new Date(d).toISOString().slice(0, 10) : '');

/** تحويل القيمة المخزَّنة إلى الدينار حسب عملة الملف. */
export function toIQD(value, uploadedFile) {
  if (!uploadedFile) return value || 0;
  const rate = uploadedFile.exchangeRate || 1500;
  const mode = uploadedFile.currencyMode || uploadedFile.detectedCurrency || 'IQD';
  return mode === 'USD' ? (value || 0) * rate : (value || 0);
}

// المنطق في server/lib/fileScope.js — مشترك مع «تحليل الإيتم» وغيره.
// (مستورد محلياً لأن getScopedSales أدناه يستدعيه، و`export ... from` وحده
// لا يُنشئ ربطاً محلياً.)
export { resolveFileScope };

// المنطق في server/lib/crossFileDedup.js — مشترك مع «تحليل الإيتم» وغيره.
export { dedupCrossFile } from '../../lib/crossFileDedup.js';

// أعمدة Sale وحدها بلا أي علاقة متشعّبة: طلب العلاقات عبر select المتشعّب يجعل
// Prisma يبني لكل صف من الـ48 ألف كائناً متداخلاً لكل علاقة (خمسة كائنات
// إضافية للصف الواحد). نجلب الأسماء من جداولها مرة واحدة ونربطها بخرائط.
const SALE_SCALAR_SELECT = {
  id: true, quantity: true, totalValue: true, saleDate: true, recordType: true,
  uploadedFileId: true, customerId: true, itemId: true, areaId: true, representativeId: true,
};

const nameMap = async (model, ids) => {
  if (ids.length === 0) return new Map();
  const rows = await model.findMany({ where: { id: { in: ids } }, select: { id: true, name: true } });
  return new Map(rows.map(r => [r.id, r.name]));
};

// ── مخبأ الصفوف: يُخدَم فوراً ويُحدَّث في الخلفية ─────────────────────────────
// كان عمره 15 ثانية فقط، وحساب النطاق مع «ملفات تحليل المبيعات» يأخذ 3–16 ثانية على
// الإنتاج (أغلبها مطابقة اللكوديشن مع ميركاتو) — فكل فتح للصفحة وكل بحث بعد ربع دقيقة
// كان يعيد الحساب كله والمستخدم ينتظر. الآن:
//   • النتيجة تبقى حتى SALES_MAX_AGE_MS، وتُخدَم فوراً.
//   • تغيّرت البيانات (lib/dataVersion.js) ⇒ تُخدَم القديمة فوراً ويُعاد الحساب في
//     الخلفية مرة واحدة (لا أكثر من مرة كل REFRESH_MIN_GAP_MS)، والطلب التالي يأخذ الجديدة.
//   • رفعة/تفعيل ملف لهذا الحساب (sources-version) أو دمج صيدلية أو زر «تحديث» ⇒
//     clearSalesCache فيُحسب من جديد وينتظره الطلب.
//   • الذاكرة: أقصى SALES_MAX_ENTRIES نطاقات، وما لم يُطلب منذ SALES_IDLE_MS يُرمى.
const SALES_MAX_AGE_MS   = 30 * 60 * 1000;
const SALES_IDLE_MS      = 15 * 60 * 1000;
const SALES_MAX_ENTRIES  = 6;
const REFRESH_MIN_GAP_MS = 45 * 1000;
const salesCache = new Map(); // key -> { promise, value, ver, at, lastUsed, refreshing }

setInterval(() => {
  const now = Date.now();
  for (const [k, e] of salesCache) if (e.value && now - e.lastUsed > SALES_IDLE_MS && !e.refreshing) salesCache.delete(k);
}, 60 * 1000).unref();

/**
 * يُفرَّغ بعد أي دمج/فك دمج كي لا تُقرأ هويات قديمة من الذاكرة المؤقتة.
 * userId: يُفرَّغ مخبأ ذلك الحساب وحده (رفعته الجديدة لا تخص غيره).
 */
export function clearSalesCache(userId = null) {
  if (userId == null) { salesCache.clear(); return; }
  for (const k of [...salesCache.keys()]) if (k.startsWith(`${userId}|`)) salesCache.delete(k);
}

/**
 * صفوف المبيعات ضمن نطاق (مستخدم × ملفات) مع كل الحقول المشتقّة محسوبة مسبقاً.
 *
 * والحقول المشتقّة (`_`) تُحسب هنا مرة واحدة بدل إعادة حسابها لكل صف في كل مسار
 * استهلاك: التطبيع (norm) ست استبدالات regex، ومفتاح اليوم إنشاء Date + تنسيق ISO.
 * القيمة مشتركة بين الطلبات: لا تُعدَّل (filter/map فقط).
 */
export function getScopedSales(userId, fileIds, { withSales = false } = {}) {
  const key = `${userId}|${fileIds || ''}|${withSales ? 'S' : ''}`;
  const now = Date.now();
  const ver = getDataVersion();
  const hit = salesCache.get(key);
  if (hit) {
    hit.lastUsed = now;
    salesCache.delete(key); salesCache.set(key, hit); // LRU
    if (!hit.value) return hit.promise;                // الحساب الأول ما زال جارياً
    if (now - hit.at < SALES_MAX_AGE_MS) {
      if (hit.ver !== ver && !hit.refreshing && now - hit.at >= REFRESH_MIN_GAP_MS) {
        const startVer = ver, startAt = now;
        hit.refreshing = computeScopedSales(userId, fileIds, withSales)
          .then(v => { hit.value = v; hit.promise = Promise.resolve(v); hit.ver = startVer; hit.at = startAt; })
          .catch(e => console.error('[pharmacy-net] background refresh:', e?.message))
          .finally(() => { hit.refreshing = null; });
      }
      return hit.promise;
    }
    if (hit.refreshing) return hit.refreshing.then(() => hit.promise);
  }

  const entry = { promise: null, value: null, ver, at: now, lastUsed: now, refreshing: null };
  entry.promise = computeScopedSales(userId, fileIds, withSales);
  entry.promise.then(v => { entry.value = v; }, () => { if (salesCache.get(key) === entry) salesCache.delete(key); }); // لا تُخزَّن نتيجة فاشلة
  salesCache.set(key, entry);
  while (salesCache.size > SALES_MAX_ENTRIES) salesCache.delete(salesCache.keys().next().value);
  return entry.promise;
}

async function computeScopedSales(userId, fileIds, withSales) {
  const t0 = Date.now();
  const [itemScope, fileScope, source] = await Promise.all([
    buildItemScopeFilter(userId),
    withSales ? null : resolveFileScope(userId, fileIds),
    withSales ? resolveSalesSourceScope(userId, fileIds) : null,
  ]);
  const tScope = Date.now();

  const where = { isHidden: false, ...(source ? source.where : fileScope), ...itemScope };
  let sales = await prisma.sale.findMany({
    where,
    select: SALE_SCALAR_SELECT,
    orderBy: { saleDate: 'desc' },
  });
  // صف بلا تاريخ في الإكسل يُخزَّن في الملفات التراكمية بعلامة 1970-01-01 (UNDATED_SENTINEL).
  // هذه الصفحة كلها «متى آخر طلبية»، فكان يظهر في التنبيهات «20787 يوم» — يُستبعد ويُعدّ.
  const datedCount = sales.length;
  sales = sales.filter(s => !isUndatedDate(s.saleDate));
  const undatedDropped = datedCount - sales.length;
  const tFetch = Date.now();

  const ids = (pick) => [...new Set(sales.map(pick).filter(v => v != null))];
  const [customers, items, areas, reps, files, aliasMap] = await Promise.all([
    nameMap(prisma.customer, ids(s => s.customerId)),
    nameMap(prisma.item, ids(s => s.itemId)),
    nameMap(prisma.area, ids(s => s.areaId)),
    nameMap(prisma.medicalRepresentative, ids(s => s.representativeId)),
    prisma.uploadedFile.findMany({
      where:  { id: { in: ids(s => s.uploadedFileId) } },
      select: { id: true, currencyMode: true, exchangeRate: true, detectedCurrency: true, sourceSystem: true, mergeGroup: true, fileType: true },
    }),
    loadPharmacyAliasMap(userId),
  ]);
  const fileById = new Map(files.map(f => [f.id, f]));

  // ملفات تحليل المبيعات: بلا صفوف اليزن، وبلا لكوديشن مكرر في ميركاتو (sales-source.js)
  let sourceStats = null;
  if (source) {
    const before = sales.length;
    const r = await dropSalesSourceDuplicates(sales, source.files, { items, customers, areas });
    sales = r.sales;
    const rowsByFile = new Map();
    for (const s of sales) rowsByFile.set(s.uploadedFileId, (rowsByFile.get(s.uploadedFileId) || 0) + 1);
    sourceStats = {
      files: source.files.map(f => ({ id: f.id, name: f.originalName, kind: fileKind(f), rows: rowsByFile.get(f.id) || 0 })),
      yazenDropped: r.yazenDropped, conditionDropped: r.conditionDropped, undatedDropped, rowsBefore: before, rows: sales.length,
    };
  }
  const tLookup = Date.now();

  // rawData = صف الإكسل الأصلي كاملاً كـJSON لكل صف. على ملف بـ48 ألف صف هو
  // أضخم ما يُنقل من قاعدة البيانات، ولا يُستعمل إلا كخطة بديلة لاسم الصيدلية
  // حين لا يكون للصف عميل مرتبط. فيُجلب لتلك الصفوف وحدها — وفي ملف يُقرأ فيه
  // عمود العميل صحيحاً لا يُجلب إطلاقاً.
  let rawById = null;
  if (sales.some(s => s.customerId == null)) {
    const rawRows = await prisma.sale.findMany({
      where:  { ...where, customerId: null },
      select: { id: true, rawData: true },
    });
    rawById = new Map(rawRows.map(r => [r.id, r.rawData]));
  }

  const areaNormById = new Map(); // للبحث: تطبيع اسم المنطقة مرة لكل منطقة لا لكل صف
  for (const s of sales) {
    let pharmaName = (s.customerId != null ? customers.get(s.customerId) : null) || null;
    const rawJson = pharmaName ? null : rawById?.get(s.id);
    if (rawJson) {
      try {
        const raw = JSON.parse(rawJson);
        pharmaName = raw.pharmacyName || raw.pharmacy || raw.customer || raw.Customer || raw['اسم الصيدلية'] || raw['الصيدلية'] || raw['العميل'] || null;
      } catch { /* صف بلا rawData صالح */ }
    }
    const itemName = items.get(s.itemId) || '';
    const repName  = reps.get(s.representativeId) || '';

    s._rawPharma  = pharmaName;
    s._itemName   = itemName;
    s._areaName   = areas.get(s.areaId) || '';
    let na = areaNormById.get(s.areaId);
    if (na === undefined) { na = norm(s._areaName); areaNormById.set(s.areaId, na); }
    s._normArea   = na;
    s._repName    = repName;
    s._normItem   = norm(itemName);
    s._normRep    = repName ? norm(repName) : '';
    s._day        = dayKey(s.saleDate);
    s._iqd        = toIQD(s.totalValue, fileById.get(s.uploadedFileId));
    // مصدر الطلبية: ملف ميركاتو/المذخر أو ملف مبيعات المكتب (علامة على الملف كله)
    s._source     = fileById.get(s.uploadedFileId)?.sourceSystem === 'mercato' ? 'mercato' : 'office';
    s._isReturn   = s.recordType === 'return';
    // للعرض لكل طلبية: مكتب / ميركاتو / لكوديشن (ملف الفارمسي نت = تصدير المكتب)
    { const f = fileById.get(s.uploadedFileId); const k = f ? fileKind(f) : 'office'; s._kind = k === 'pharmacyNet' ? 'office' : k; }
    // مفتاح القيمة في dedupCrossFile: مع ملفات تحليل المبيعات قد يكون ملف الفارمسي نت
    // وملف المكتب التصدير نفسه بعملتين (USD/IQD) فلا تتطابق القيمة — فيُطابَق بالمصدر
    // بدلها، كي لا يُطوى مكتب على ميركاتو. null = المفتاح القديم بالقيمة.
    s._valKey     = withSales ? s._source : null;
    // مقارنات التواريخ في حلقات التجميع كانت تُنشئ كائنَي Date لكل صف
    // (‏new Date(a) > new Date(b)‎) — أي عشرات آلاف الكائنات لكل طلب.
    s._ts         = s.saleDate ? s.saleDate.getTime() : 0;
  }
  // ── هوية الصيدلية: المفتاح الموحّد + الدمج اليدوي (PharmacyAlias) ─────────
  // كل اسم خام يُختزل إلى pharmacyKey، ثم يُتبع الدمج إلى الهدف النهائي. الاسم
  // المعروض لكل هدف = أكثر الأسماء ورودًا بين أسمائه الأصلية (أو اسم الهدف
  // المحفوظ). وإن اختزل الاسم إلى مفتاح فارغ (كلمات عامة فقط) نعود لتطبيعه الأصلي.
  const keyMemo = new Map();
  const keyOf = (raw) => {
    let k = keyMemo.get(raw);
    if (k === undefined) { k = pharmacyKey(raw) || norm(raw); keyMemo.set(raw, k); }
    return k;
  };
  const ownNames = new Map(); // هدف → Map(اسم خام → عدد) للأسماء التي مفتاحها هو الهدف نفسه
  for (const s of sales) {
    if (!s._rawPharma) continue;
    const own = keyOf(s._rawPharma);
    const canon = aliasMap.get(own)?.toKey ?? own;
    s._pharmKey = canon;
    if (own === canon) {
      if (!ownNames.has(canon)) ownNames.set(canon, new Map());
      const c = ownNames.get(canon);
      c.set(s._rawPharma, (c.get(s._rawPharma) || 0) + 1);
    }
  }
  const displayOf = new Map();
  for (const [canon, names] of ownNames) {
    displayOf.set(canon, [...names].sort((a, b) => b[1] - a[1])[0][0]);
  }
  for (const a of aliasMap.values()) if (!displayOf.has(a.toKey)) displayOf.set(a.toKey, a.toName);
  // زبون مذخر لا صيدلية (warehouse-names.js) — للوسم في البحث ولاستبعاده عن المندوب العلمي
  const nameNormMemo = new Map();
  const nameNorm = (n) => { let v = nameNormMemo.get(n); if (v === undefined) { v = norm(n); nameNormMemo.set(n, v); } return v; };
  const isWarehouse = makeWarehouseMatcher(await loadWarehouseKeys().catch(() => new Set()));
  for (const s of sales) {
    if (!s._rawPharma) { s._pharmaName = null; s._normPharma = ''; s._normPharmaName = ''; s._isWarehouse = false; continue; }
    s._pharmaName = displayOf.get(s._pharmKey) ?? s._rawPharma;
    s._normPharmaName = nameNorm(s._pharmaName);
    s._normPharma = s._pharmKey;
    s._isWarehouse = isWarehouse(s._pharmaName) || isWarehouse(s._rawPharma);
  }
  const tDerive = Date.now();

  console.log(`[pharmacy-net] scope=${tScope - t0}ms fetch=${tFetch - tScope}ms lookups=${tLookup - tFetch}ms derive=${tDerive - tLookup}ms rows=${sales.length}${sourceStats ? ` withSales yazen-=${sourceStats.yazenDropped} cond-=${sourceStats.conditionDropped}` : ''}`);
  sales.sourceStats = sourceStats; // للشريط في الواجهة (GET /sources)؛ الفلاتر تُنشئ مصفوفات جديدة بدونه
  return sales;
}

/**
 * ايتمات نطاق «شركة رئيسية» بعينها: مدير الشركة (company_manager) صاحب
 * التعيين الأساسي (isPrimary) هو مصدر UserItemAssignment — لا مطابقة اسم
 * الشركة في عمود الإكسل. مُستخرَجة لتُستعمل من applyRosterFilters (اختيار
 * الشريط) ومن resolveSearchTerms في الكنترولر (كتابة اسم الشركة في خانة
 * البحث) معاً.
 *
 * @returns {Promise<{valid: boolean, itemIds: number[]|null}>} valid=false يعني
 *   شركة بلا مدير قابل للتحديد؛ itemIds=null (مع valid=true) يعني بلا تقييد.
 */
export function resolveCompanyItemScope(companyId) {
  // مُذكَّرة: البحث يستدعيها لكل شركة يطابق اسمها ما يُكتب، مع كل حرف.
  return versionMemo(`pn:companyScope:${companyId}`, () => loadCompanyItemScope(companyId), 5 * 60 * 1000);
}
async function loadCompanyItemScope(companyId) {
  const mgrAssignment = await prisma.userCompanyAssignment.findFirst({
    where: { companyId, isPrimary: true, user: { role: 'company_manager', isActive: true } },
    select: { userId: true },
  });
  if (!mgrAssignment) return { valid: false, itemIds: null };
  const itemIds = await resolveEffectiveItemIds(mgrAssignment.userId);
  return { valid: true, itemIds };
}

/**
 * مناطق «مندوب علمي» بعينه — بنفس منطق توسيع الاسم المطبَّع المستخدم في
 * resolveSciRepSales، لأن نفس المنطقة قد تتكرر بمعرّفات مختلفة عبر
 * الحسابات/الملفات (راجع مذكرة duplicate-area-bug). مُستخرَجة لنفس سبب
 * resolveCompanyItemScope أعلاه.
 */
export function resolveRepAreaScopeIds(repId) {
  // مُذكَّرة لكل مندوب، والقيمة مشتركة: Set للقراءة فقط (has) — لا تُعدَّل.
  // كان البحث بحرف واحد («م») يطابق عشرات المندوبين، فيقرأ لكل واحد جدول المناطق
  // كله ويطبّعه — 25 إلى 129 ثانية لطلب بحث واحد على الإنتاج.
  return versionMemo(`pn:repAreas:${repId}`, () => loadRepAreaScopeIds(repId), 5 * 60 * 1000);
}
const normalizedAreas = () => versionMemo('pn:allAreasNorm', async () => {
  const all = await prisma.area.findMany({ select: { id: true, name: true } });
  return all.map(a => ({ id: a.id, n: norm(a.name) }));
}, 5 * 60 * 1000);
async function loadRepAreaScopeIds(repId) {
  const areaLinks = await prisma.scientificRepArea.findMany({ where: { scientificRepId: repId }, select: { areaId: true } });
  const directIds = areaLinks.map(a => a.areaId);
  const areaIdSet = new Set(directIds);
  if (directIds.length > 0) {
    const allAreas = await normalizedAreas();
    const directSet = new Set(directIds);
    const assignedNorms = new Set(allAreas.filter(a => directSet.has(a.id)).map(a => a.n));
    for (const a of allAreas) if (assignedNorms.has(a.n)) areaIdSet.add(a.id);
  }
  return areaIdSet;
}

/**
 * صفوف المسوّق (أو كل مسوقي الفريق) كما يحسبها تقريره: مكتب (بالتصنيف أو اليزن) + ميركاتو
 * باسمه + اللكوديشن. صف يزن أُسقط من الصفحة (طلبيته في ملف المكتب) يُستبدل بصف المكتب
 * المطابق له (YazenOfficeMatch) كي لا يضيع مبيع مكتب المسوّق على طريقة «المذخر».
 */
async function filterToMarketerSales(sales, { repId, repIds: pickedIds = null, user }) {
  let repIds;
  if (pickedIds) repIds = pickedIds;
  else if (repId) repIds = [repId];
  else {
    if (!user) return [];
    const { getManagerRoster } = await import('../../lib/managerRoster.js');
    const { reps } = await getManagerRoster(user);
    const mIds = await rosterMarketerUserIds(reps);
    repIds = [...new Set(reps.filter(r => mIds.has(r.userId) && r.linkedRepId).map(r => r.linkedRepId))];
  }
  if (!repIds.length) return [];
  const fileIds = [...new Set(sales.map(s => s.uploadedFileId).filter(v => v != null))];
  const { resolveRepSaleIds } = await import('../scientific-reps/scientific-reps.service.js');
  const ids = new Set();
  for (const rid of repIds) {
    for (const id of await resolveRepSaleIds(rid, fileIds, user?.id ?? null)) ids.add(id);
  }
  if (ids.size) {
    const matches = await prisma.yazenOfficeMatch.findMany({
      where: { mercatoSaleId: { in: [...ids] } }, select: { officeSaleId: true },
    }).catch(() => []);
    for (const m of matches) ids.add(m.officeSaleId);
  }
  return sales.filter(s => ids.has(s.id));
}

/** خيار «مسوقين» في شريط الشركات — معرّف حارس سالب، لا شركة حقيقية. */
export const MARKETERS_GROUP = Object.freeze({ id: -1, name: 'مسوقين' });

/** حسابات الفريق التي هي مسوقون (linkedRep.repKind='pharmacy'). */
export async function rosterMarketerUserIds(reps) {
  const repIds = reps.map(r => r.linkedRepId).filter(Boolean);
  if (!repIds.length) return new Set();
  const rows = await prisma.scientificRepresentative.findMany({
    where: { id: { in: repIds }, repKind: 'pharmacy' }, select: { id: true },
  });
  const ph = new Set(rows.map(r => r.id));
  return new Set(reps.filter(r => r.linkedRepId && ph.has(r.linkedRepId)).map(r => r.userId));
}

/**
 * فلترة «الشركة الرئيسية»/«المندوب» على صفوف Sale المُحمَّلة مسبقاً (getScopedSales).
 *
 * كل «شركة» في الشريط هي نطاق مدير شركة (company_manager) بعينه ضمن نفس
 * المكتب — لا نص «الشركة» الحر في عمود الإكسل. اختيار مندوب دون شركة (حسابات
 * بلا هيكل مكتب) يستعمل ايتمات المندوب نفسه.
 *
 * مشتركة بين تبويبات الصيدليات/الايتمات/التنبيهات كلها (وحساب التنبيهات
 * التلقائية في pharmacy-alerts.service.js) — نفس الشريط، نفس منطق النطاق، لا
 * نسخة موازية لكل تبويب.
 *
 * @param {Array} sales
 * @param {{companyId?: number|null, repId?: number|null, repUserId?: number|null}} opts
 */
export async function applyRosterFilters(sales, { companyId, repId, repUserId, reps = null, user = null, src = null }) {
  // زر المصدر في الصفحة: office = ملف المكتب وحده؛ warehouse = ميركاتو + اللكوديشن معاً
  if (src === 'office') sales = sales.filter(s => s._kind === 'office');
  else if (src === 'warehouse') sales = sales.filter(s => s._kind === 'mercato' || s._kind === 'condition');
  // اختيار متعدد (بغداد كلها / الكرخ / الرصافة / مندوبون محددون): اتحاد ما يراه كل
  // مندوب بمفرده — ايتماته × مناطقه — لا اتحاد الايتمات مع اتحاد المناطق (يخلط بين الاثنين).
  if (Array.isArray(reps) && reps.length) {
    if (companyId === MARKETERS_GROUP.id) {
      return filterToMarketerSales(sales, { repIds: reps.map(r => r.repId).filter(Boolean), user });
    }
    const ids = new Set();
    let anyArea = false;
    for (const r of reps) {
      if (r.repId) anyArea = true;
      const part = await applyRosterFiltersOne(sales, { companyId, repId: r.repId, repUserId: r.userId, keepWarehouse: true });
      for (const s of part) ids.add(s.id);
    }
    const union = sales.filter(s => ids.has(s.id));
    return anyArea ? dropWarehouseCustomers(union) : union;
  }
  if (companyId === MARKETERS_GROUP.id) {
    // «مسوقين»: نفس مبيعات المسوّق في «التقارير» (resolveSciRepSales) — لا ايتمات×مناطق.
    return filterToMarketerSales(sales, { repId, user });
  }
  return applyRosterFiltersOne(sales, { companyId, repId, repUserId });
}

/** reps=«userId:repId,userId:repId» (repId قد يكون فارغاً) ← [{userId, repId}] أو null. */
export function parseRepsParam(v) {
  if (!v) return null;
  const out = [];
  for (const part of String(v).split(',')) {
    const [u, r] = part.split(':');
    const userId = Number(u);
    if (!userId) continue;
    out.push({ userId, repId: r ? Number(r) || null : null });
  }
  return out.length ? out : null;
}

async function applyRosterFiltersOne(sales, { companyId, repId, repUserId, keepWarehouse = false }) {
  let allowedItemIds = null; // null = بلا تقييد
  if (companyId) {
    const scope = await resolveCompanyItemScope(companyId);
    if (!scope.valid) return []; // شركة بلا مدير قابل للتحديد — لا نُظهر بيانات غير موثوقة النطاق
    allowedItemIds = scope.itemIds;
  } else if (repUserId) {
    allowedItemIds = await resolveEffectiveItemIds(repUserId);
  }

  if (allowedItemIds) { // null = بلا تقييد (كل الايتمات)
    const idSet = new Set(allowedItemIds);
    sales = sales.filter(s => idSet.has(s.itemId));
  }

  if (repId) {
    const areaIdSet = await resolveRepAreaScopeIds(repId);
    sales = sales.filter(s => areaIdSet.has(s.areaId));
    // طلب المستخدم (2026-12-01): مبيع المكتب لمذخر ليس مبيعاً للمندوب العلمي — صيدليات فقط.
    if (!keepWarehouse) sales = await dropWarehouseCustomers(sales);
  }

  return sales;
}

// زبون «مذخر»: اسمه فيه مذخر/مذاخر، أو خلية تصنيف في صف الإكسل قيمتها «مذخر» بالضبط
// (نفس isWarehouseSaleRow في orderKey.js — عمود «صنف» في بعض الملفات)، بـSQL كي لا يُحمَّل rawData.
const WAREHOUSE_NAME_RE = /مذخر|مذاخر/;
const WAREHOUSE_CELL_SQL = `"rawData" ~ ':[[:space:]]*"[[:space:]]*(ال)?مذخر[0-9]*[[:space:]]*"'`;
async function dropWarehouseCustomers(sales) {
  const byName = sales.filter(s => !s._isWarehouse && !WAREHOUSE_NAME_RE.test(s._rawPharma || ''));
  if (!byName.length) return byName;
  const ids = byName.map(s => s.id);
  const hits = new Set();
  for (let i = 0; i < ids.length; i += 5000) {
    const chunk = ids.slice(i, i + 5000);
    const rows = await prisma.$queryRawUnsafe(`SELECT id FROM sales WHERE id IN (${chunk.join(',')}) AND ${WAREHOUSE_CELL_SQL}`);
    for (const r of rows) hits.add(Number(r.id));
  }
  return hits.size ? byName.filter(s => !hits.has(s.id)) : byName;
}
