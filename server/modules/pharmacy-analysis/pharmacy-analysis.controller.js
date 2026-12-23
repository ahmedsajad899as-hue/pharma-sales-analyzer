import { getManagerRoster } from '../../lib/managerRoster.js';
import { computePharmacyAlerts } from './pharmacy-alerts.service.js';
import {
  norm, dedupCrossFile, getScopedSales, clearSalesCache,
  resolveCompanyItemScope, resolveRepAreaScopeIds, applyRosterFilters, scopeOpts,
  MARKETERS_GROUP, rosterMarketerUserIds, parseRepsParam,
} from './scoped-sales.js';
import { pharmacyKey } from '../../lib/pharmacyKey.js';
import {
  mergePharmacyAlias, removePharmacyAlias, suggestPharmacyMerges,
} from '../../lib/pharmacyResolver.js';
import prisma from '../../lib/prisma.js';
import { versionMemo } from '../../lib/versionMemo.js';
import { salesSourceVersion } from './sales-source.js';
import { PROVINCE_MARKETER_WHERE, PROVINCE_MARKETER_PROVINCES_SELECT, marketerProvinceIdsOf } from '../../lib/provinceScope.js';

/**
 * مجموعة كل مسوّق في القائمة كما في «التقارير»: مسوق محافظة → «مسوقو المحافظات» + اسم
 * محافظته؛ مسوق بغداد → «بغداد — <ليدره>» (قائد فريق المسوقين المدير له).
 * @returns {Promise<Map<number, {group: string, province?: string}>>}
 */
async function marketerGroupLabels(userIds) {
  const out = new Map();
  if (!userIds.length) return out;
  const [provRows, leaderRows, provinces] = await Promise.all([
    prisma.user.findMany({
      where: { id: { in: userIds }, ...PROVINCE_MARKETER_WHERE },
      select: { id: true, ...PROVINCE_MARKETER_PROVINCES_SELECT },
    }),
    prisma.userManagerAssignment.findMany({
      where: { userId: { in: userIds }, manager: { role: 'team_leader', isActive: true } },
      select: { userId: true, manager: { select: { displayName: true, username: true } } },
    }),
    prisma.province.findMany({ select: { id: true, name: true } }),
  ]);
  const provName = new Map(provinces.map(p => [p.id, p.name]));
  for (const r of provRows) {
    const names = marketerProvinceIdsOf(r).map(id => provName.get(id)).filter(Boolean);
    out.set(r.id, { group: 'مسوقو المحافظات', province: names.join(' / ') || 'بلا محافظة محددة' });
  }
  for (const l of leaderRows) {
    if (out.has(l.userId)) continue;
    out.set(l.userId, { group: `بغداد — ${l.manager.displayName || l.manager.username}` });
  }
  return out;
}

// ── GET /api/pharmacy-analysis/roster ──────────────────────────
// «الشركة الرئيسية ← المندوب» — نفس فريق المدير المعروض في تحليل الكولات
// (getManagerRoster، مصدر واحد مشترك)، لا كل شركة/مندوب ظهر عرَضاً في ملفات
// الفارمسي نت. قائمة قصيرة ومُنظَّمة بدل كل شركات النظام.
export async function getRoster(req, res, next) {
  try {
    const roster = await getManagerRoster(req.user);
    // المسوقون لا ينتمون لأي شركة (كل الشركات «رئيسية» لهم فكانوا يقعون تحت أولها) —
    // يُجمَعون في خيار مستقل «مسوقين» (feedback_pharma_marketers_no_company).
    const marketerIds = await rosterMarketerUserIds(roster.reps);
    if (marketerIds.size) {
      const labels = await marketerGroupLabels([...marketerIds]);
      for (const r of roster.reps) {
        if (!marketerIds.has(r.userId)) continue;
        r.company = MARKETERS_GROUP;
        const l = labels.get(r.userId);
        r.marketerGroup = l?.group ?? 'بغداد';
        if (l?.province) r.province = l.province;
      }
      const ids = new Set(roster.reps.filter(r => r.company && r.company.id !== MARKETERS_GROUP.id).map(r => r.company.id));
      roster.companies = [...roster.companies.filter(c => ids.has(c.id)), MARKETERS_GROUP];
    }
    // محافظة كل مندوب علمي بجانب اسمه — نفس loadRepLocations المستعمل في مندوبي المحافظات
    const sci = roster.reps.filter(r => !marketerIds.has(r.userId));
    if (sci.length) {
      const { loadRepLocations } = await import('../../lib/repLocation.js');
      const locs = await loadRepLocations(sci.map(r => r.userId)).catch(() => new Map());
      for (const r of sci) {
        const l = locs.get(r.userId);
        if (l?.province) r.province = l.side ? `${l.province} / ${l.side}` : l.province;
      }
    }
    res.json(roster);
  } catch (e) { next(e); }
}

/**
 * يحوّل قائمة نصوص حدود بحث خام إلى حدود مُحلَّلة: كل نص يُطابَق OR عبر اسم
 * الصيدلية/المنطقة/الايتم/المندوب التجاري مباشرة من صف المبيعة، أو اسم
 * «الشركة الرئيسية»/المندوب العلمي عبر فريق المدير (managerRoster) بنفس نطاق
 * الايتمات/المناطق المستعمل في applyRosterFilters أعلاه — مصدر واحد للمنطق،
 * لا نسخة موازية منه.
 *
 * @returns {Promise<Array<{term:string, itemIds?: number[]|null, areaIds?: Set<number>}>>}
 *   itemIds غائبة = لم يطابق الحدّ اسم شركة، null = طابق شركة بلا تقييد ايتمات.
 */
// أقصر حدّ يُطابَق على أسماء الشركات والمندوبين العلميين: حرف أو حرفان («م»، «با») يطابقان
// أغلب الأسماء فيتحول البحث إلى «كل شيء» ويُحسب نطاق كل شركة وكل مندوب. يبقى البحث بها في
// اسم الصيدلية/المنطقة/الايتم/المندوب التجاري كما هو.
const MIN_ROSTER_TERM = 3;

async function resolveTermsList(rawTerms, user) {
  const terms = [...new Set(rawTerms.map(t => norm(t)).filter(Boolean))];
  if (terms.length === 0) return [];

  const needRoster = terms.some(t => t.length >= MIN_ROSTER_TERM);
  const { reps, companies } = needRoster
    ? await versionMemo(`pn:roster:${user.id}:${user.role}`, () => getManagerRoster(user), 2 * 60 * 1000)
    : { reps: [], companies: [] };

  return Promise.all(terms.map(async term => {
    const rosterOk = term.length >= MIN_ROSTER_TERM;
    const matchedCompanies = rosterOk ? companies.filter(c => norm(c.name).includes(term)) : [];
    const matchedReps      = rosterOk ? reps.filter(r => r.linkedRepId && norm(r.name).includes(term)) : [];

    let itemIds; // undefined = لا شركة طابقت؛ null = طابقت شركة بلا تقييد؛ Array = طابقت شركة/أكثر بتقييد
    for (const c of matchedCompanies) {
      const scope = await resolveCompanyItemScope(c.id);
      if (!scope.valid) continue;
      if (scope.itemIds == null) itemIds = null;
      else if (itemIds !== null) itemIds = [...new Set([...(itemIds || []), ...scope.itemIds])];
    }

    let areaIds; // undefined = لا مندوب علمي طابق
    const repAreaSets = await Promise.all(matchedReps.map(r => resolveRepAreaScopeIds(r.linkedRepId)));
    for (const ids of repAreaSets) areaIds = areaIds ? new Set([...areaIds, ...ids]) : ids;

    // مفتاح الصيدلية بلا «ال» وبلا «صيدلية» (pharmacyKey) — «البصمه» يجب أن يجد «بصمه»
    const pharmTerm = pharmacyKey(term) || term;
    // Set لا Array: كان itemIds.includes يمرّ على مئات الايتمات لكل صف من عشرات الآلاف
    const itemIdSet = Array.isArray(itemIds) ? new Set(itemIds) : itemIds;
    return { term, pharmTerm, itemIds: itemIdSet, areaIds };
  }));
}

/**
 * فكّ خانة البحث الحرة إلى مرشَّحين: «الأساسي» و«الاحتياطي» عند الحاجة.
 *
 * أغلب أسماء الصيدليات/المناطق هنا مكوَّنة من أكثر من كلمة («طريق السلام»،
 * «حارثية شارع كندي») — فتقسيم كل مسافة إلى حدّ منفصل كان يفكّك اسماً واحداً
 * صحيحاً إلى كلمات OR مستقلة، فيُغرق نتيجة بحث دقيقة بصفوف غير ذات صلة تحوي
 * كلمة واحدة من الاسم فقط (وهذا ما شعر المستخدم أنه «خلل»). الحل: نص بلا
 * فاصلة صريحة يُختبر أولاً كعبارة واحدة كاملة (المرشَّح الأساسي)؛ فإن لم يطابق
 * أي صف إطلاقاً، عندها فقط يُفكَّك لكلماته كحدود OR مستقلة (المرشَّح
 * الاحتياطي) — وهذا بالضبط ما يعنيه «أكثر من اسم بمسافة واحدة». فاصلة صريحة
 * (عربية أو إنجليزية) تبقى نيّة قاطعة بعدة حدود فتُقسَّم عليها فوراً بلا
 * احتياطي.
 *
 * @returns {Promise<{primary: Array, fallback: Array|null}>} كل عنصر بشكل
 *   resolveTermsList أعلاه.
 */
async function resolveSearchCandidates(rawSearch, user) {
  const raw = String(rawSearch || '').trim();
  if (!raw) return { primary: [], fallback: null };

  let primaryStrings, fallbackStrings = null;
  if (/[,،]/.test(raw)) {
    primaryStrings = raw.split(/[,،]+/);
  } else if (/\s/.test(raw)) {
    primaryStrings = [raw];
    fallbackStrings = raw.split(/\s+/);
  } else {
    primaryStrings = [raw];
  }

  const allResolved = await resolveTermsList([...primaryStrings, ...(fallbackStrings || [])], user);
  const byTerm = new Map(allResolved.map(r => [r.term, r]));
  const toResolved = strs => [...new Set(strs.map(s => norm(s)).filter(Boolean))].map(t => byTerm.get(t)).filter(Boolean);

  return {
    primary:  toResolved(primaryStrings),
    fallback: fallbackStrings ? toResolved(fallbackStrings) : null,
  };
}

/** هل يطابق صف مبيعة واحد أيّاً من حدود البحث (OR بين الحدود، وOR بين حقول كل حدّ)؟ */
function rowMatchesSearch(s, searchTerms) {
  if (searchTerms.length === 0) return true;
  // _normArea/_normPharmaName محسوبة مسبقاً في getScopedSales — كان norm() يُستدعى هنا
  // مرتين لكل صف ولكل حدّ (عشرات آلاف الاستبدالات لكل حرف يكتبه المستخدم).
  return searchTerms.some(({ term, pharmTerm, itemIds, areaIds }) => {
    if (s._normPharma.includes(term) || (pharmTerm && s._normPharma.includes(pharmTerm))) return true;
    if (s._normPharmaName && s._normPharmaName.includes(term)) return true;
    if (s._normArea.includes(term)) return true;
    if (s._normItem.includes(term)) return true;
    if (s._normRep.includes(term)) return true;
    if (itemIds !== undefined && (itemIds === null || itemIds.has(s.itemId))) return true;
    if (areaIds && areaIds.has(s.areaId)) return true;
    return false;
  });
}

/** أسماء الصيدليات التي تطابق حدود البحث (أي صف من صفوفها بأي حقل). */
function findMatchingPharmaNames(deduped, searchTerms) {
  const names = new Set();
  for (const s of deduped) {
    if (!names.has(s._pharmaName) && rowMatchesSearch(s, searchTerms)) names.add(s._pharmaName);
  }
  return names;
}

// ── ذاكرة لكل نطاق محمَّل: الصفوف بعد فلتر الشركة/المندوب/المصدر وطيّ التكرار ──
// مربوطة بمصفوفة getScopedSales نفسها (WeakMap): تتجدد تلقائياً حين تتجدد الصفوف،
// فكل حرف في البحث لا يعيد الفلترة وطيّ التكرار على عشرات آلاف الصفوف — فقط المطابقة والتجميع.
const viewMemo = new WeakMap(); // sales0 -> Map(filterKey -> Promise<deduped>)
const payloadMemo = new WeakMap(); // sales0 -> Map(filterKey|search -> json)
function dedupedForList(sales0, opts) {
  const fk = `${opts.companyId ?? ''}|${opts.repId ?? ''}|${opts.repUserId ?? ''}|${opts.reps ? opts.reps.map(r => r.userId).join(',') : ''}|${opts.src ?? ''}`;
  let m = viewMemo.get(sales0);
  if (!m) { m = new Map(); viewMemo.set(sales0, m); }
  let p = m.get(fk);
  if (!p) {
    p = applyRosterFilters(sales0, opts).then(sales => dedupCrossFile(
      sales.filter(s => s._pharmaName),
      s => [s._normPharma, s._normItem, s._day, s.quantity, s._valKey ?? s.totalValue, s.recordType || 'sale'].join('|'),
    ));
    m.set(fk, p);
    p.catch(() => m.delete(fk));
  }
  return { fk, promise: p };
}

/** زر «تحديث» في الصفحة يرسل fresh=1: يُرمى مخبأ هذا الحساب فيُحسب من الملفات الآن. */
const takeFresh = (req) => { if (req.query.fresh === '1') clearSalesCache(req.user.id); };

// ── GET /api/pharmacy-analysis/pharmacies ─────────────────────
export async function listPharmacies(req, res, next) {
  try {
    const userId    = req.user.id;
    const fileIds   = req.query.fileIds || null;
    const companyId = req.query.companyId ? Number(req.query.companyId) : null;
    const repId     = req.query.repId ? Number(req.query.repId) : null;
    const repUserId = req.query.repUserId ? Number(req.query.repUserId) : null;

    takeFresh(req);
    const tStart = Date.now();
    const [sales0, searchCandidates] = await Promise.all([
      getScopedSales(userId, fileIds, scopeOpts(req)),
      resolveSearchCandidates(req.query.search, req.user),
    ]);
    const tLoad = Date.now();

    // التكرار يُطوى عبر الملفات المتداخلة فقط — قبل البحث، ليبقى القرار عالمياً
    // لا محصوراً بنتيجة البحث الحالية. (مُذكَّر لكل نطاق+فلتر — dedupedForList)
    const { fk, promise: dedupedP } = dedupedForList(sales0, { companyId, repId, repUserId, reps: parseRepsParam(req.query.reps), user: req.user, src: req.query.src });
    const searchKey = `${fk}|${String(req.query.search || '').trim()}`;
    let pm = payloadMemo.get(sales0);
    if (!pm) { pm = new Map(); payloadMemo.set(sales0, pm); }
    const cachedPayload = pm.get(searchKey);
    if (cachedPayload) {
      console.log(`[pharmacy-net:list] load=${tLoad - tStart}ms memo payload=${Math.round(cachedPayload.length / 1024)}KB`);
      return res.type('application/json').send(cachedPayload);
    }
    const deduped = await dedupedP;
    const tDedup = Date.now();

    // Group by pharmacy name (from customer or rawData)
    const map = new Map(); // pharmacyName → { ... }

    // بحث ذكي متعدد الحدود: يحدَّد أولاً أي الصيدليات «تطابق» (عبر أي صف من
    // صفوفها بأي حقل)، ثم يُبنى إجمالي كل صيدلية مطابقة من كل صفوفها كاملة —
    // لا من الصفوف المطابقة وحدها، فلا يظهر إجمالي جزئي (مثلاً: قيمة ايتم واحد
    // فقط) حين يكون سبب المطابقة ايتماً أو مندوباً لا اسم الصيدلية نفسه.
    // المرشَّح الأساسي أولاً (العبارة كاملة)؛ الاحتياطي (كلمات منفصلة) فقط إن
    // لم يُطابق الأساسي شيئاً — راجع تعليق resolveSearchCandidates.
    let matchingPharmaNames = null;
    if (searchCandidates.primary.length > 0) {
      matchingPharmaNames = findMatchingPharmaNames(deduped, searchCandidates.primary);
      if (matchingPharmaNames.size === 0 && searchCandidates.fallback) {
        matchingPharmaNames = findMatchingPharmaNames(deduped, searchCandidates.fallback);
      }
    }

    for (const s of deduped) {
      const pharmaName = s._pharmaName;
      const areaName = s._areaName;

      if (matchingPharmaNames && !matchingPharmaNames.has(pharmaName)) continue;

      if (!map.has(pharmaName)) {
        map.set(pharmaName, {
          name: pharmaName,
          key: s._normPharma,
          areaName,
          repName: s._repName,
          totalOrders: 0,
          totalQty: 0,
          totalValue: 0,
          returnsOrders: 0,
          returnsQty: 0,
          returnsValue: 0,
          firstOrder: null,
          lastOrder: null,
          firstTs: Infinity,
          lastTs: -Infinity,
          items: new Map(), // itemName → { qty, value, count }
        });
      }
      const p = map.get(pharmaName);
      const iqd = s._iqd;
      if (!p.areaName && areaName) p.areaName = areaName;
      if (!p.repName && s._repName) p.repName = s._repName;

      const isReturn = s._isReturn;
      const iName = s._itemName || 'غير محدد';
      if (isReturn) {
        p.returnsOrders++;
        p.returnsQty   += s.quantity;
        p.returnsValue += iqd;
        if (!p.items.has(iName)) p.items.set(iName, { qty: 0, value: 0, count: 0 });
        const ip = p.items.get(iName);
        ip.qty   += s.quantity;
        ip.value += iqd;
        ip.count++;
      } else {
        p.totalOrders++;
        p.totalQty   += s.quantity;
        p.totalValue += iqd;
        if (s._ts < p.firstTs) { p.firstTs = s._ts; p.firstOrder = s.saleDate; }
        if (s._ts > p.lastTs)  { p.lastTs  = s._ts; p.lastOrder  = s.saleDate; }
        if (!p.items.has(iName)) p.items.set(iName, { qty: 0, value: 0, count: 0 });
        const ip = p.items.get(iName);
        ip.qty   += s.quantity;
        ip.value += iqd;
        ip.count++;
      }
    }

    const tAgg = Date.now();
    const now = Date.now();
    const result = [...map.values()].map(p => ({
      name:          p.name,
      key:           p.key,
      areaName:      p.areaName,
      repName:       p.repName || '',
      totalOrders:   p.totalOrders,
      totalQty:      p.totalQty,
      totalValue:    Math.round(p.totalValue),
      returnsQty:    p.returnsQty,
      returnsValue:  Math.round(p.returnsValue),
      firstOrder:    p.firstOrder,
      lastOrder:     p.lastOrder,
      itemCount:     p.items.size,
      // كان يُحسب من firstOrder — فيظهر عمود «الأيام» 174 يوماً لصيدلية آخر
      // طلبية لها قبل 16 يوماً، ويُلوّن صيدليات نشطة بالأحمر.
      daysSinceLast: p.lastOrder ? Math.floor((now - p.lastTs) / 86400000) : 9999,
      topItems: [...p.items.entries()]
        .sort((a, b) => b[1].qty - a[1].qty)
        .slice(0, 5)
        .map(([name, d]) => ({ name, qty: d.qty, value: Math.round(d.value), count: d.count })),
    })).sort((a, b) => b.totalValue - a.totalValue);

    const payload = JSON.stringify({ pharmacies: result, total: result.length });
    pm.set(searchKey, payload);
    while (pm.size > 40) pm.delete(pm.keys().next().value);
    const tDone = Date.now();
    console.log(`[pharmacy-net:list] load=${tLoad - tStart}ms dedup=${tDedup - tLoad}ms agg=${tAgg - tDedup}ms build+json=${tDone - tAgg}ms payload=${Math.round(payload.length / 1024)}KB pharmacies=${result.length}`);
    res.type('application/json').send(payload);
  } catch (e) { next(e); }
}

// ── GET /api/pharmacy-analysis/pharmacy/:name ─────────────────
export async function pharmacyDetail(req, res, next) {
  try {
    const userId      = req.user.id;
    // مطابقة تامة على المفتاح الموحّد (لا احتواء): «نور» لا تسحب «نور الهدى»
    const pharmaQuery = pharmacyKey(req.params.name) || norm(req.params.name);
    const fileIds     = req.query.fileIds || null;
    const itemFilter  = req.query.item ? norm(req.query.item) : null;
    const companyId   = req.query.companyId ? Number(req.query.companyId) : null;
    const repId       = req.query.repId ? Number(req.query.repId) : null;
    const repUserId   = req.query.repUserId ? Number(req.query.repUserId) : null;

    let sales = await getScopedSales(userId, fileIds, scopeOpts(req));
    sales = await applyRosterFilters(sales, { companyId, repId, repUserId, reps: parseRepsParam(req.query.reps), user: req.user, src: req.query.src });

    const matching = sales.filter(s => {
      if (!s._pharmaName || s._normPharma !== pharmaQuery) return false;
      if (itemFilter && !s._normItem.includes(itemFilter)) return false;
      return true;
    });

    const dedupedRows = dedupCrossFile(
      matching,
      s => [s._normPharma, s._normItem, s._day, s.quantity, s._valKey ?? Math.round(s._iqd), s.recordType, s._normRep].join('|'),
    ).map(s => ({
      id: s.id,
      pharmaName: s._pharmaName,
      itemName:   s._itemName || 'غير محدد',
      areaName:   s._areaName,
      repName:    s._repName,
      quantity:   s.quantity,
      totalValue: Math.round(s._iqd),
      saleDate:   s.saleDate,
      recordType: s.recordType,
      uploadedFileId: s.uploadedFileId,
      source: s._source,
      kind: s._kind,
    }));

    // اسم المذخر لكل طلبية ميركاتو/لكوديشن — من صف الإكسل (rawData) لهذه الصفوف القليلة فقط.
    // صفوف المكتب لا: عمود «المخزن» فيها تصنيف داخلي (الرئيسي/الثانوي) لا هوية مذخر.
    const whIds = dedupedRows.filter(r => r.kind === 'mercato' || r.kind === 'condition').map(r => r.id);
    if (whIds.length) {
      const { warehouseNameFromRawData } = await import('../../lib/orderKey.js');
      const raws = await prisma.sale.findMany({ where: { id: { in: whIds } }, select: { id: true, rawData: true } });
      const whById = new Map(raws.map(r => [r.id, warehouseNameFromRawData(r.rawData)]));
      for (const r of dedupedRows) if (whById.get(r.id)) r.warehouse = whById.get(r.id);
    }

    // إجمالي كل مصدر (مكتب/ميركاتو) — لشريط التقسيم في الواجهة. الصافي للمبيع
    // والارجاع يُفصل بنوع الصف نفسه، فيبقى المجموع مطابقاً لـ totalValue أعلاه.
    const sourceTotals = { office: { orders: 0, sales: 0, returns: 0 }, mercato: { orders: 0, sales: 0, returns: 0 } };
    for (const r of dedupedRows) {
      const t = sourceTotals[r.source];
      t.orders += 1;
      if (r.recordType === 'return') t.returns += r.totalValue;
      else t.sales += r.totalValue;
    }

    // Group by item
    const byItem = new Map();
    for (const r of dedupedRows) {
      if (!byItem.has(r.itemName)) byItem.set(r.itemName, { name: r.itemName, orders: [], totalQty: 0, totalValue: 0 });
      const b = byItem.get(r.itemName);
      b.orders.push({ date: r.saleDate, qty: r.quantity, value: r.totalValue, rep: r.repName, type: r.recordType, source: r.source, kind: r.kind, warehouse: r.warehouse ?? null });
      b.totalQty   += r.quantity;
      b.totalValue += r.totalValue;
    }

    // الأسماء المدموجة في هذه الصيدلية — لعرضها وفكّ الدمج عند الحاجة
    const mergedFrom = await prisma.pharmacyAlias.findMany({
      where: { userId, toKey: pharmaQuery },
      select: { id: true, fromName: true },
      orderBy: { createdAt: 'asc' },
    }).catch(() => []); // الجدول قد لا يكون موجوداً بعد — لا يعطّل التفاصيل

    res.json({
      pharmacyName: req.params.name,
      pharmacyKey: pharmaQuery,
      mergedFrom,
      totalOrders: dedupedRows.length,
      sourceTotals,
      orders: dedupedRows,
      byItem: [...byItem.values()].sort((a, b) => b.totalQty - a.totalQty),
    });
  } catch (e) { next(e); }
}

// ── GET /api/pharmacy-analysis/pharmacy-matches ──────────────
// اقتراحات دمج بين صيدليات المبيعات الحالية + الدمج المحفوظ لهذا الحساب.
export async function getPharmacyMatches(req, res, next) {
  try {
    const userId  = req.user.id;
    const fileIds = req.query.fileIds || null;
    const sales   = await getScopedSales(userId, fileIds, scopeOpts(req));

    const groups = new Map();
    for (const s of sales) {
      if (!s._pharmaName || !s._normPharma) continue;
      let g = groups.get(s._normPharma);
      if (!g) { g = { key: s._normPharma, name: s._pharmaName, orders: 0, value: 0 }; groups.set(s._normPharma, g); }
      g.orders += 1;
      g.value  += s._iqd;
    }
    const pick = g => ({ key: g.key, name: g.name, orders: g.orders, value: Math.round(g.value) });
    const suggestions = suggestPharmacyMerges([...groups.values()].map(pick))
      .map(x => ({ score: x.score, a: x.a, b: x.b }));

    const aliases = await prisma.pharmacyAlias.findMany({
      where: { userId },
      orderBy: { createdAt: 'desc' },
      select: { id: true, fromName: true, toName: true, createdAt: true },
    }).catch(() => []);
    res.json({ suggestions, aliases });
  } catch (e) { next(e); }
}

// ── POST /api/pharmacy-analysis/pharmacy-aliases  { fromName, toName } ──
// «from» تُدمج داخل «to». الدمج يخصّ هذا الحساب فقط ويُفرَّغ الكاش فوراً.
export async function createPharmacyAlias(req, res, next) {
  try {
    const fromName = String(req.body?.fromName ?? '').trim();
    const toName   = String(req.body?.toName ?? '').trim();
    if (!fromName || !toName) return res.status(400).json({ error: 'fromName و toName مطلوبان' });
    const result = await mergePharmacyAlias({ userId: req.user.id, fromName, toName });
    if (result.merged) clearSalesCache();
    res.json(result);
  } catch (e) { next(e); }
}

// ── DELETE /api/pharmacy-analysis/pharmacy-aliases/:id ──────────
export async function deletePharmacyAlias(req, res, next) {
  try {
    const ok = await removePharmacyAlias({ userId: req.user.id, id: Number(req.params.id) });
    if (ok) clearSalesCache();
    res.json({ ok });
  } catch (e) { next(e); }
}

// ── GET /api/pharmacy-analysis/items ─────────────────────────
export async function listItems(req, res, next) {
  try {
    const userId    = req.user.id;
    const fileIds   = req.query.fileIds || null;
    const search    = req.query.search ? norm(req.query.search) : null;
    const companyId = req.query.companyId ? Number(req.query.companyId) : null;
    const repId     = req.query.repId ? Number(req.query.repId) : null;
    const repUserId = req.query.repUserId ? Number(req.query.repUserId) : null;

    takeFresh(req);
    const sales0 = await getScopedSales(userId, fileIds, scopeOpts(req));
    const sales  = await applyRosterFilters(sales0, { companyId, repId, repUserId, reps: parseRepsParam(req.query.reps), user: req.user, src: req.query.src });

    const map = new Map(); // itemName → { pharmacies, totalQty, totalValue, ... }
    const deduped = dedupCrossFile(
      sales,
      s => [s._normItem, s._normPharma, s._day, s.quantity, s._valKey ?? s.totalValue].join('|'),
    );
    for (const s of deduped) {
      const iName = s._itemName || 'غير محدد';
      if (search && !s._normItem.includes(search)) continue;

      const iqdVal = s._iqd;
      if (!map.has(iName)) map.set(iName, { name: iName, pharmacies: new Map(), totalQty: 0, totalValue: 0, firstOrder: s.saleDate, lastOrder: s.saleDate, firstTs: s._ts, lastTs: s._ts });
      const it = map.get(iName);
      it.totalQty   += s.quantity;
      it.totalValue += iqdVal;
      if (s._ts < it.firstTs) { it.firstTs = s._ts; it.firstOrder = s.saleDate; }
      if (s._ts > it.lastTs)  { it.lastTs  = s._ts; it.lastOrder  = s.saleDate; }

      const pharmaName = s._pharmaName || 'غير محدد';

      if (!it.pharmacies.has(pharmaName)) it.pharmacies.set(pharmaName, { name: pharmaName, areaName: s._areaName, qty: 0, value: 0 });
      const ph = it.pharmacies.get(pharmaName);
      ph.qty   += s.quantity;
      ph.value += iqdVal;
    }

    const result = [...map.values()].map(it => ({
      name:          it.name,
      totalQty:      it.totalQty,
      totalValue:    Math.round(it.totalValue),
      pharmacyCount: it.pharmacies.size,
      firstOrder:    it.firstOrder,
      lastOrder:     it.lastOrder,
      topPharmacies: [...it.pharmacies.values()].sort((a, b) => b.qty - a.qty).slice(0, 5),
    })).sort((a, b) => b.totalQty - a.totalQty);

    res.json({ items: result, total: result.length });
  } catch (e) { next(e); }
}

// ── GET /api/pharmacy-analysis/item/:name ─────────────────────
export async function itemDetail(req, res, next) {
  try {
    const userId     = req.user.id;
    const itemQuery  = norm(req.params.name);
    const fileIds    = req.query.fileIds || null;
    const companyId  = req.query.companyId ? Number(req.query.companyId) : null;
    const repId      = req.query.repId ? Number(req.query.repId) : null;
    const repUserId  = req.query.repUserId ? Number(req.query.repUserId) : null;

    const sales0 = await getScopedSales(userId, fileIds, scopeOpts(req));
    const sales  = await applyRosterFilters(sales0, { companyId, repId, repUserId, reps: parseRepsParam(req.query.reps), user: req.user, src: req.query.src });

    const filteredRows = sales.filter(s => s._normItem.includes(itemQuery));

    const rows = dedupCrossFile(
      filteredRows,
      s => [s._normItem, s._normPharma, s._day, s.quantity, s._valKey ?? s.totalValue, s.recordType, s._normRep].join('|'),
    );

    // Group by pharmacy
    const byPharma = new Map();
    for (const s of rows) {
      const pharmaName = s._pharmaName || 'غير محدد';

      if (!byPharma.has(pharmaName)) {
        byPharma.set(pharmaName, {
          name: pharmaName,
          areaName: s._areaName,
          repName: '',
          orders: [],
          totalQty: 0,
          saleQty: 0,
          returnQty: 0,
          totalValue: 0,
          saleValue: 0,
          returnValue: 0,
          orderCount: 0,
          firstOrder: null,
          firstTs: Infinity,
          lastOrder: s.saleDate,
          lastTs: s._ts,
        });
      }
      const p = byPharma.get(pharmaName);
      const iqd2 = Math.round(s._iqd);
      const isReturn = s._isReturn;
      p.orders.push({ date: s.saleDate, qty: s.quantity, value: iqd2, rep: s._repName, type: s.recordType, kind: s._kind });
      p.totalQty   += s.quantity;
      if (!p.areaName && s._areaName) p.areaName = s._areaName;
      if (!p.repName && s._repName) p.repName = s._repName;
      if (isReturn) {
        p.returnQty   += s.quantity;
        p.returnValue += iqd2;
      } else {
        p.saleQty     += s.quantity;
        p.saleValue   += iqd2;
        p.orderCount++;
        if (s._ts < p.firstTs) { p.firstTs = s._ts; p.firstOrder = s.saleDate; }
      }
      p.totalValue += iqd2;
      if (s._ts > p.lastTs) { p.lastTs = s._ts; p.lastOrder = s.saleDate; }
    }

    res.json({
      itemName:     req.params.name,
      totalOrders:  rows.length,
      pharmacies:   [...byPharma.values()]
        .sort((a, b) => b.totalQty - a.totalQty)
        .map(({ firstTs, lastTs, ...p }) => p), // حقول داخلية للمقارنة فقط
    });
  } catch (e) { next(e); }
}

// ── GET /api/pharmacy-analysis/alerts ─────────────────────────
export async function getAlerts(req, res, next) {
  try {
    // الحساب في pharmacy-alerts.service.js — مشترك مع المُجدوِل الذي يرسل
    // الإشعارات التلقائية، فلا يختلف ما يُعرض عمّا يُرسَل.
    takeFresh(req);
    const thresholdDays = parseInt(req.query.days || '30');
    const alerts = await computePharmacyAlerts(req.user.id, {
      fileIds: req.query.fileIds || null,
      withSales: req.query.withSales === '1',
      user: req.user,
      src: req.query.src,
      thresholdDays,
      companyId: req.query.companyId ? Number(req.query.companyId) : null,
      repId:     req.query.repId ? Number(req.query.repId) : null,
      repUserId: req.query.repUserId ? Number(req.query.repUserId) : null,
      reps:      parseRepsParam(req.query.reps),
    });
    res.json({ alerts, threshold: thresholdDays, total: alerts.length });
  } catch (e) { next(e); }
}

// ── GET /api/pharmacy-analysis/sources ────────────────────────
// ملفات «تحليل المبيعات» الداخلة في الصفحة (withSales=1) + ما أُسقط منها (اليزن،
// اللكوديشن المكرر في ميركاتو). نفس المُحمِّل المخزَّن مؤقتاً، فلا استعلام إضافي.
export async function getSources(req, res, next) {
  try {
    if (req.query.withSales !== '1') return res.json({ enabled: false });
    const sales = await getScopedSales(req.user.id, req.query.fileIds || null, { withSales: true });
    res.json({ enabled: true, ...(sales.sourceStats || {}) });
  } catch (e) { next(e); }
}

// ── GET /api/pharmacy-analysis/sources-version ────────────────
// بصمة المصدر بلا تحميل الصفوف. تغيّرت ⇒ الكاش القصير لهذا المستخدم قديم فيُرمى.
const lastVersion = new Map(); // userId → version
export async function getSourcesVersion(req, res, next) {
  try {
    if (req.query.withSales !== '1') return res.json({ version: null });
    const version = await salesSourceVersion(req.user.id, req.query.fileIds || null);
    const key = `${req.user.id}|${req.query.fileIds || ''}`;
    if (lastVersion.has(key) && lastVersion.get(key) !== version) clearSalesCache(req.user.id);
    lastVersion.set(key, version);
    if (lastVersion.size > 200) lastVersion.delete(lastVersion.keys().next().value);
    res.json({ version });
  } catch (e) { next(e); }
}
