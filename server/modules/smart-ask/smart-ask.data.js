// ════════════════════════════════════════════════════════════════════════════
// smart-ask.data — مصادر بيانات «اسأل بياناتك» بصلاحيات المستخدم نفسها.
//
// المبيعات: الملفات المفعّلة في التطبيق التي يملكها المستخدم أو عُمِّمت عليه، ونفس
// نطاق /api/reports/overall (ايتماته ومناطقه؛ مدير الشركة يرى المكتب كله). الصفوف
// تُقرأ على دفعات ويُرمى rawData فوراً (ذاكرة السيرفر محدودة).
// ════════════════════════════════════════════════════════════════════════════

import prisma from '../../lib/prisma.js';
import { resolveActiveFileIds } from '../../lib/activeFiles.js';
import { buildItemScopeFilter } from '../../lib/itemScope.js';
import { resolveEffectiveAreaIds } from '../../lib/areaScope.js';
import { isOfficeWideRosterRole } from '../../lib/officeScope.js';
import { UNDATED_CUTOFF } from '../../lib/salesMonths.js';
import { generalRepIdsToExclude } from '../../lib/generalRepFilter.js';
import { buildUserCanonMap, normalizeItemKey } from '../../lib/itemResolver.js';
import { PROVINCE_COLUMN_ALIASES, extractRawColumnValue, buildProvinceLookup, matchProvinceName } from '../../lib/provinces.js';
import { isWarehouseSaleRow, warehouseNameFromRawData, pharmacyNameFromRawData } from '../../lib/orderKey.js';
import { loadRegistryForUser, resolveInRegistry } from '../../lib/warehouseRegistry.js';
import { provinceOfRegion, provinceOfWarehouseName, stripRegionSuffix } from '../../lib/warehouseNames.js';
import { getManagerRoster } from '../../lib/managerRoster.js';
import { versionMemo } from '../../lib/versionMemo.js';
import { dedupCrossFile } from '../../lib/crossFileDedup.js';
import { saleValueUSD } from '../sales/sales.repository.js';
import { loadOfficeTeams } from '../reports/reports.routes.js';
import { fileKind, dropSalesSourceDuplicates } from '../pharmacy-analysis/sales-source.js';
import { loadWarehouseKeys, makeWarehouseMatcher, warehouseKey } from '../pharmacy-analysis/warehouse-names.js';
import { bonusOf, orderNoOf } from '../stock-ledger/stock-ledger.sales-sync.js';

const PAGE = 4000;
const MAX_SALES = 150_000;
const MEMO_MS = 5 * 60_000;
export const CHANNEL_LABEL = { office: 'ملف المكتب', mercato: 'ميركاتو', condition: 'اللكوديشن' };
const UNKNOWN_PROVINCE = 'غير محددة';

export class AskError extends Error {}

const day = (d) => (d ? new Date(d).toISOString().slice(0, 10) : null);
const dmy = (d) => (d ? d.split('-').map(Number).reverse().join('/') : '…');
const dateWhere = (f) => {
  const w = {};
  if (f.from) w.gte = new Date(`${f.from}T00:00:00.000Z`);
  if (f.to) { const d = new Date(`${f.to}T00:00:00.000Z`); d.setUTCDate(d.getUTCDate() + 1); w.lt = d; }
  return w;
};

// ── نطاق المبيعات ───────────────────────────────────────────────────────────────
/** الملفات والقيود — تُحسب مرة لكل سؤال */
export async function loadSalesScope(user) {
  const active = await resolveActiveFileIds(user.id);
  const files = active.ids.length ? await prisma.uploadedFile.findMany({
    where: {
      id: { in: active.ids },
      NOT: { fileType: { in: ['filter_page', 'pharmacy_net'] } },
      OR: [{ userId: user.id }, { fileShares: { some: { userId: user.id } } }],
    },
    select: { id: true, originalName: true, userId: true, uploadedAt: true, isCumulative: true, fileType: true, sourceSystem: true, mergeGroup: true, detectedCurrency: true, exchangeRate: true },
    orderBy: { id: 'asc' },
  }) : [];
  for (const f of files) f.kind = fileKind(f);

  // نفس حارس «بلا تاريخ» في التحليل الشامل: صف بلا تاريخ أخذ لحظة الرفع
  const cut = new Map();
  await Promise.all(files.filter(f => !f.isCumulative && f.uploadedAt).map(async f => {
    const n = await prisma.sale.count({ where: { uploadedFileId: f.id, isHidden: false, saleDate: { lt: f.uploadedAt } } });
    if (n > 0) cut.set(f.id, f.uploadedAt);
  }));

  const wide = user.role === 'company_manager';
  const itemScope = wide ? {} : await buildItemScopeFilter(user.id);
  let areaIds = null;
  if (!wide && files.some(f => f.userId !== user.id)) {
    const ids = await resolveEffectiveAreaIds(user.id);
    if (ids.length) areaIds = ids;
  }
  return { files, fileById: new Map(files.map(f => [f.id, f])), cut, itemIds: itemScope.itemId?.in ?? null, areaIds, wide };
}

const fileConds = (scope, files) => files.map(f => ({
  uploadedFileId: f.id,
  saleDate: { gte: UNDATED_CUTOFF, ...(scope.cut.has(f.id) ? { lt: scope.cut.get(f.id) } : {}) },
}));

const intersect = (a, b) => (a == null ? b : b == null ? a : (() => { const s = new Set(b); return a.filter(x => s.has(x)); })());

/** شرط Sale موحّد. itemIds/repIds = null ⇒ بلا قيد */
function saleWhere(scope, files, { itemIds = null, dates = null, excludeRepIds = [] } = {}) {
  const items = intersect(scope.itemIds, itemIds);
  const AND = [{ OR: fileConds(scope, files) }];
  if (dates && Object.keys(dates).length) AND.push({ saleDate: dates });
  if (items) AND.push({ itemId: { in: items } });
  if (scope.areaIds) AND.push({ areaId: { in: scope.areaIds } });
  if (excludeRepIds.length) AND.push({ representativeId: { notIn: excludeRepIds } });
  return { isHidden: false, AND };
}

// ── القوائم المرجعية (للمطابقة وللذكاء) ────────────────────────────────────────────
/** ايتمات الملفات بأسمائها الموحّدة: { list:[{name, company, ids}], byId } */
export function loadItems(user, scope) {
  const key = `ask:items:${user.id}:${scope.files.map(f => f.id).join(',')}`;
  return versionMemo(key, async () => {
    const teams = await loadOfficeTeams(user.id);
    const teamItemIds = teams.flatMap(t => t.itemIds);
    const used = scope.files.length ? await prisma.sale.findMany({
      where: { uploadedFileId: { in: scope.files.map(f => f.id) }, isHidden: false }, distinct: ['itemId'], select: { itemId: true },
    }) : [];
    let ids = [...new Set([...used.map(u => u.itemId), ...teamItemIds])];
    if (scope.itemIds) { const s = new Set(scope.itemIds); ids = ids.filter(i => s.has(i)); }
    const rows = await prisma.item.findMany({ where: { id: { in: ids } }, select: { id: true, name: true, company: { select: { name: true } }, scientificCompany: { select: { name: true } } } });
    const canon = await buildUserCanonMap(user.id, rows.map(r => r.name));
    const byKey = new Map(), byId = new Map();
    for (const r of rows) {
      const name = canon(r.name) || r.name;
      const k = normalizeItemKey(name);
      let e = byKey.get(k);
      if (!e) { e = { name: String(name).trim(), company: null, ids: [] }; byKey.set(k, e); }
      e.company ??= r.scientificCompany?.name ?? r.company?.name ?? null;
      e.ids.push(r.id);
      byId.set(r.id, e);
    }
    return { list: [...byKey.values()].sort((a, b) => a.name.localeCompare(b.name)), byId, teams };
  }, MEMO_MS);
}

const loadAreas = () => versionMemo('ask:areas', async () => {
  const rows = await prisma.area.findMany({ select: { id: true, name: true, province: { select: { name: true } } } });
  return new Map(rows.map(a => [a.id, { name: a.name, province: a.province?.name ?? null }]));
}, MEMO_MS);
const loadProvinceLookup = () => versionMemo('ask:prov', async () => buildProvinceLookup(await prisma.province.findMany()), MEMO_MS);

/** أسماء للذكاء وللمطابقة: محافظات، مذاخر القاعدة، المندوبون */
export async function loadNames(user, scope) {
  const [prov, registry, roster, reps] = await Promise.all([
    prisma.province.findMany({ select: { name: true }, orderBy: { sortOrder: 'asc' } }),
    loadRegistryForUser(user.id),
    loadRoster(user),
    versionMemo(`ask:reps:${scope.files.map(f => f.id).join(',')}`, async () => {
      if (!scope.files.length) return [];
      const d = await prisma.sale.findMany({ where: { uploadedFileId: { in: scope.files.filter(f => f.kind === 'office').map(f => f.id) }, isHidden: false }, distinct: ['representativeId'], select: { representative: { select: { name: true } } } });
      return [...new Set(d.map(r => r.representative?.name).filter(Boolean))];
    }, MEMO_MS),
  ]);
  return { provinces: prov.map(p => p.name), warehouses: [...new Set(registry.entries.map(e => e.name))], reps, sciReps: roster.filter(r => r.linkedRepId).map(r => r.name) };
}

const loadRoster = (user) => versionMemo(`ask:roster:${user.id}`, async () => (await getManagerRoster(user, { includeTeamLead: true })).reps, MEMO_MS);

// ── تصنيف الزبون (مذخر/صيدلية) واسم المذخر الموحّد ───────────────────────────────────
// خلية التصنيف في صف الإكسل تحسم؛ وإلا قاعدة أسماء المذاخر نفسها المستعملة في Pharmacy Net.
const PHARM_CELL = /^(?:ال)?صيدلي[ةه]\d*$/;
function buildClassifier(isWarehouseName) {
  return (rawJson, name) => {
    if (rawJson && rawJson.includes('مذخر') && isWarehouseSaleRow(rawJson)) return 'warehouse';
    if (rawJson && rawJson.includes('صيدلي')) {
      try { if (Object.values(JSON.parse(rawJson)).some(v => typeof v === 'string' && PHARM_CELL.test(v.trim()))) return 'pharmacy'; } catch { /* تالف */ }
    }
    return isWarehouseName(name) ? 'warehouse' : 'pharmacy';
  };
}

/** نوع كل زبون في ملفات المكتب (بمسح واحد في قاعدة البيانات) + مناطقه ومندوبوه وآخر حركة */
function loadOfficeBuyers(user, scope) {
  const files = scope.files.filter(f => f.kind === 'office');
  if (!files.length) return Promise.resolve([]);
  const ids = files.map(f => f.id).join(',');
  return versionMemo(`ask:buyers:${user.id}:${ids}`, async () => {
    const [flags, matcherKeys] = await Promise.all([
      prisma.$queryRawUnsafe(`
        SELECT "customerId" AS id,
               bool_or("rawData" ~ ':[[:space:]]*"[[:space:]]*(ال)?مذخر[0-9]*[[:space:]]*"') AS wh,
               bool_or("rawData" ~ ':[[:space:]]*"[[:space:]]*(ال)?صيدلي[ةه][0-9]*[[:space:]]*"') AS ph
          FROM sales WHERE "uploadedFileId" IN (${ids}) AND "isHidden" = false AND "customerId" IS NOT NULL
         GROUP BY 1`),
      loadWarehouseKeys().catch(() => new Set()),
    ]);
    const isWh = makeWarehouseMatcher(matcherKeys);
    const names = new Map((await prisma.customer.findMany({ where: { id: { in: flags.map(f => Number(f.id)) } }, select: { id: true, name: true } })).map(c => [c.id, c.name]));
    return flags.map(f => {
      const name = names.get(Number(f.id)) ?? '';
      return { id: Number(f.id), name, type: f.wh ? 'warehouse' : f.ph ? 'pharmacy' : isWh(name) ? 'warehouse' : 'pharmacy' };
    });
  }, MEMO_MS);
}

/** (زبون × منطقة × مندوب [× ايتم]) مع آخر تاريخ مبيع — لمن لم يسحب ولتاريخ آخر سحب */
async function lastByBuyer(scope, files, { customerIds = null, itemIds = null, byItem = false }) {
  if (!files.length || (customerIds && !customerIds.length)) return [];
  const where = saleWhere(scope, files, { itemIds });
  where.AND.push({ recordType: 'sale' });
  if (customerIds) where.AND.push({ customerId: { in: customerIds } });
  const by = ['customerId', 'areaId', 'representativeId', ...(byItem ? ['itemId'] : [])];
  const rows = await prisma.sale.groupBy({ by, where, _max: { saleDate: true } });
  return rows.map(r => ({ ...r, last: day(r._max.saleDate) })).sort((a, b) => (a.last < b.last ? 1 : -1));
}

function makeWarehouseNamer(registry) {
  const dupNames = new Set();
  const seenNames = new Set();
  for (const e of registry.entries) { if (seenNames.has(e.name)) dupNames.add(e.name); seenNames.add(e.name); }
  const entryOut = (e, prov) => {
    const province = e.province ?? prov ?? UNKNOWN_PROVINCE;
    return { warehouse: dupNames.has(e.name) ? `${e.name} - ${province}` : e.name, province };
  };
  const loose = new Map(); // مفتاح الاسم → { display, provs }
  const memo = new Map();
  const identify = (name, prov, hint) => {
    const mk = `${name}\u0001${prov ?? ''}\u0001${hint ? 1 : 0}`;
    let v = memo.get(mk);
    if (v !== undefined) return v;
    const e = resolveInRegistry(registry, name, prov ?? '', { regionIsHint: hint });
    if (e) v = { entry: e, prov };
    else {
      const base = stripRegionSuffix(name, prov ?? '') || String(name).trim();
      const p = provinceOfWarehouseName(name) ?? (hint ? null : prov) ?? null;
      const key = warehouseKey(base) || base;
      if (!loose.has(key)) loose.set(key, { display: base, provs: new Set() });
      if (p) loose.get(key).provs.add(p);
      v = { key, prov: p };
    }
    memo.set(mk, v);
    return v;
  };
  return {
    /** يُستدعى لكل الأسماء أولاً كي يُعرف أي اسم مشترك بين محافظتين */
    learn: (name, prov, hint) => { if (name) identify(name, prov, hint); },
    of: (name, prov, hint = false) => {
      if (!name) return { warehouse: null, province: prov ?? UNKNOWN_PROVINCE };
      const v = identify(name, prov, hint);
      if (v.entry) return entryOut(v.entry, v.prov);
      const l = loose.get(v.key);
      // مذخر ميركاتو بلا محافظة في اسمه: محافظته الوحيدة المعروفة من ملف المكتب
      const p = v.prov ?? (l.provs.size === 1 ? [...l.provs][0] : null);
      return { warehouse: l.provs.size > 1 && p ? `${l.display} - ${p}` : l.display, province: p ?? UNKNOWN_PROVINCE };
    },
    registryRows: () => registry.entries.map(e => entryOut(e, null)),
  };
}

// ── صفوف المبيعات ───────────────────────────────────────────────────────────────
/**
 * @param {object} f فلاتر محلولة: { from, to, channels, buyerType, itemIds, excludeRepIds, sciReps:[{name,linkedRepId}] }
 * @returns {{ rows, population:(section)=>object[], lastEver, meta }}
 */
export async function loadSales(user, scope, f, section) {
  const { files, fileById } = scope;
  const items = await loadItems(user, scope);
  const useFiles = f.sciReps ? files : files.filter(x => f.channels.includes(x.kind));
  if (!files.length) throw new AskError('لا توجد ملفات مبيعات مفعّلة لحسابك — فعّل ملفاً من صفحة رفع المبيعات.');
  if (!useFiles.length) throw new AskError(`لا يوجد ملف مفعّل من نوع: ${f.channels.map(c => CHANNEL_LABEL[c]).join('، ')}`);

  const where = saleWhere(scope, useFiles, { itemIds: f.itemIds, dates: dateWhere(f), excludeRepIds: f.excludeRepIds });
  const count = await prisma.sale.count({ where });
  if (count > MAX_SALES) throw new AskError(`الطلب يشمل ${count.toLocaleString('en-US')} سطر مبيع — حدّد شهراً أو ايتماً أو شركة.`);

  const needWarehouse = section.groupBy.includes('warehouse') || section.pivot === 'warehouse' || f.buyerType || section.groupBy.includes('province')
    || section.pivot === 'province' || section.filters.provinces || section.filters.excludeProvinces || section.filters.warehouses || section.groupBy.includes('pharmacy');
  const [areas, provLookup, registry, matcherKeys, buyers] = await Promise.all([
    loadAreas(), loadProvinceLookup(), loadRegistryForUser(user.id), loadWarehouseKeys().catch(() => new Set()),
    needWarehouse || section.includeZero ? loadOfficeBuyers(user, scope) : [],
  ]);
  const classify = buildClassifier(makeWarehouseMatcher(matcherKeys));
  const buyerById = new Map(buyers.map(b => [b.id, b]));
  const namer = makeWarehouseNamer(registry);
  const areaProvince = (areaId, raw) => {
    const a = areas.get(areaId);
    if (a?.province) return a.province;
    const rp = raw ? extractRawColumnValue(raw, PROVINCE_COLUMN_ALIASES) : null;
    return (rp && (matchProvinceName(rp, provLookup)?.name ?? provinceOfRegion(rp))) || provinceOfRegion(a?.name) || null;
  };

  // كل (مذخر × منطقة) في ملفات المكتب بلا قيد تاريخ/ايتم: تعريف الأسماء + من لم يسحب
  const officeFiles = files.filter(x => x.kind === 'office');
  const whIds = buyers.filter(b => b.type === 'warehouse').map(b => b.id);
  const whTuples = needWarehouse ? await lastByBuyer(scope, officeFiles, { customerIds: whIds }) : [];
  for (const t of whTuples) namer.learn(buyerById.get(t.customerId)?.name, areaProvince(t.areaId), false);

  let sciMap = null; // saleId → أسماء المندوبين العلميين (نفس احتساب تقريرهم)
  if (f.sciReps) {
    sciMap = new Map();
    const { resolveRepSaleIds } = await import('../scientific-reps/scientific-reps.service.js');
    for (const r of f.sciReps) {
      for (const id of await resolveRepSaleIds(r.linkedRepId, files.map(x => x.id), user.id)) {
        if (!sciMap.has(id)) sciMap.set(id, []);
        sciMap.get(id).push(r.name);
      }
    }
  }

  let rows = [];
  const names = { customers: new Map(), areas: new Map([...areas].map(([id, a]) => [id, a.name])), items: new Map() };
  let cursor = 0;
  for (;;) {
    const page = await prisma.sale.findMany({
      where: cursor ? { ...where, id: { gt: cursor } } : where,
      select: {
        id: true, quantity: true, totalValue: true, saleDate: true, recordType: true, uploadedFileId: true, customerId: true,
        itemId: true, areaId: true, representativeId: true, rawData: true,
        customer: { select: { name: true } }, representative: { select: { name: true } },
      },
      orderBy: { id: 'asc' }, take: PAGE,
    });
    if (!page.length) break;
    cursor = page[page.length - 1].id;
    for (const s of page) {
      if (sciMap && !sciMap.has(s.id)) continue;
      const file = fileById.get(s.uploadedFileId);
      let raw = {};
      try { raw = JSON.parse(s.rawData || '{}') || {}; } catch { /* صف تالف */ }
      const buyer = s.customer?.name || pharmacyNameFromRawData(s.rawData) || null;
      const prov = areaProvince(s.areaId, raw);
      const office = file.kind === 'office';
      const type = office ? classify(s.rawData, buyer) : 'pharmacy';
      if (f.buyerType && type !== f.buyerType) continue;
      const supplier = office ? null : (warehouseNameFromRawData(s.rawData) || null);
      if (supplier) namer.learn(supplier, prov, true);
      const it = items.byId.get(s.itemId);
      if (s.customerId != null && buyer) names.customers.set(s.customerId, buyer);
      if (it) names.items.set(s.itemId, it.name);
      const usd = saleValueUSD({ totalValue: s.totalValue, uploadedFile: file });
      const iqd = file.detectedCurrency === 'IQD' ? (s.totalValue || 0) : (s.totalValue || 0) * (file.exchangeRate || 1470);
      const ret = s.recordType === 'return';
      const orderNo = orderNoOf(raw) || null;
      rows.push({
        // حقول الإسقاط (dropSalesSourceDuplicates / dedupCrossFile)
        id: s.id, uploadedFileId: s.uploadedFileId, itemId: s.itemId, customerId: s.customerId, areaId: s.areaId, representativeId: s.representativeId,
        saleDate: s.saleDate, quantity: s.quantity, _kind: file.kind, _usd: usd, _type: type, _buyer: buyer, _sup: supplier, _prov: prov,
        // أبعاد
        area: areas.get(s.areaId)?.name ?? null, item: it?.name ?? null, company: it?.company ?? null, rep: s.representative?.name ?? null,
        date: day(s.saleDate), month: day(s.saleDate)?.slice(0, 7) ?? null, orderNo, channel: CHANNEL_LABEL[file.kind], recordType: ret ? 'إرجاع' : 'مبيع',
        // مقاييس
        qty: ret ? 0 : s.quantity, returnQty: ret ? Math.abs(s.quantity) : 0, netQty: ret ? -Math.abs(s.quantity) : s.quantity,
        bonus: ret ? 0 : bonusOf(raw), valueUSD: ret ? 0 : usd, returnValueUSD: ret ? Math.abs(usd) : 0, netValueUSD: ret ? -Math.abs(usd) : usd, valueIQD: ret ? 0 : iqd,
        _customer: buyer, _order: ret ? null : `${orderNo ?? `#${s.id}`}|${day(s.saleDate)}|${buyer ?? ''}`,
      });
    }
    if (page.length < PAGE) break;
  }

  // ميركاتو المرسلة ليزن واللكوديشن المكررة: طلبيتها محسوبة أصلاً — فقط حين يُجمع أكثر من مصدر
  let dropped = 0;
  if (!sciMap) {
    const kinds = new Set(rows.map(r => r._kind));
    if (kinds.size > 1) {
      const before = rows.length;
      const kept = (await dropSalesSourceDuplicates(rows.map(r => Object.assign(r, { _rt: r.recordType, recordType: r.recordType === 'إرجاع' ? 'return' : 'sale' })), useFiles, names)).sales;
      const keep = new Set(kept.map(r => r.id));
      // بلا ملف مكتب في الطلب لا شيء يغطي طلبيات يزن فتبقى
      rows = rows.filter(r => keep.has(r.id) || (!kinds.has('office') && r._kind === 'mercato'));
      for (const r of rows) r.recordType = r._rt;
      dropped += before - rows.length;
    }
    if (useFiles.length > 1) {
      const before = rows.length;
      rows = dedupCrossFile(rows, r => [r._kind, r.itemId, r.recordType, r.quantity, Math.round(r._usd), r.date, r.customerId ?? '', r.representativeId, r.areaId].join('|'));
      dropped += before - rows.length;
    }
  }

  const place = (r) => {
    if (r._type === 'warehouse') { const w = namer.of(r._buyer, r._prov); r.warehouse = w.warehouse; r.province = w.province; r.pharmacy = null; r.customer = w.warehouse; r._customer = w.warehouse; }
    else { r.warehouse = r._sup ? namer.of(r._sup, r._prov, true).warehouse : 'مباشر من المكتب'; r.province = r._prov ?? UNKNOWN_PROVINCE; r.pharmacy = r._buyer; r.customer = r._buyer; }
    return r;
  };
  rows.forEach(place);
  if (sciMap) rows = rows.flatMap(r => sciMap.get(r.id).map(n => ({ ...r, sciRep: n })));

  // ── من لم يتحرّك + آخر حركة ─────────────────────────────────────────────────────
  let population = null, lastEver = null;
  if (section.includeZero) {
    const g = section.groupBy;
    const whMode = f.buyerType === 'warehouse' || (g.includes('warehouse'));
    const wantItems = f.itemIds ? items.list.filter(i => i.ids.some(id => f.itemIds.includes(id))) : items.list;
    const needTuples = g.some(d => ['warehouse', 'pharmacy', 'customer', 'rep', 'area', 'province'].includes(d));
    const popFiles = f.buyerType === 'warehouse' ? officeFiles : useFiles;
    const custIds = f.buyerType === 'warehouse' ? whIds : null;
    const tuple = (t, itemName = null) => {
      const b = buyerById.get(t.customerId);
      const it = itemName ? items.list.find(i => i.name === itemName) : null;
      return place({
        _type: b?.type ?? 'pharmacy', _buyer: b?.name ?? null, _sup: null, _prov: areaProvince(t.areaId),
        area: areas.get(t.areaId)?.name ?? null, rep: t.representativeId != null ? repNames.get(t.representativeId) ?? null : null,
        item: it?.name ?? null, company: it?.company ?? null, _last: t.last,
      });
    };
    const base = needTuples ? (f.buyerType === 'warehouse' ? whTuples : await lastByBuyer(scope, popFiles, { customerIds: custIds })) : [];
    const recent = needTuples || g.includes('item') ? await lastByBuyer(scope, popFiles, { customerIds: custIds, itemIds: f.itemIds, byItem: g.includes('item') }) : [];
    // زبائن ملفات غير المكتب ليسوا في buyers
    const missing = [...new Set([...base, ...recent].map(t => t.customerId).filter(id => id != null && !buyerById.has(id)))];
    if (missing.length) for (const c of await prisma.customer.findMany({ where: { id: { in: missing } }, select: { id: true, name: true } })) buyerById.set(c.id, { id: c.id, name: c.name, type: 'pharmacy' });
    const repIds = [...new Set(base.concat(recent).map(t => t.representativeId))];
    const repNames = new Map((await prisma.medicalRepresentative.findMany({ where: { id: { in: repIds } }, select: { id: true, name: true } })).map(r => [r.id, r.name]));

    population = [];
    if (needTuples) {
      let ents = base.filter(t => !f.buyerType || (buyerById.get(t.customerId)?.type ?? 'pharmacy') === f.buyerType).map(t => tuple(t));
      // مذاخر القاعدة التي لم تظهر في أي ملف مبيع أصلاً
      if (whMode && f.buyerType === 'warehouse') ents = ents.concat(namer.registryRows().map(w => ({ ...w, customer: w.warehouse, area: null, rep: null, item: null })));
      if (whMode) ents = ents.filter(e => e.warehouse && e.warehouse !== 'مباشر من المكتب');
      if (g.includes('item') || g.includes('company')) {
        if (g.includes('item') && ents.length * wantItems.length <= 60_000) {
          for (const e of ents) for (const i of wantItems) population.push({ ...e, item: i.name, company: i.company });
        } else throw new AskError('قائمة «لم يسحب» لكل ايتم كبيرة جداً — حدّد ايتماً أو شركة.');
      } else population = ents;
    } else if (g.includes('item')) population = wantItems.map(i => ({ item: i.name, company: i.company }));

    const entDims = g.filter(d => ['warehouse', 'pharmacy', 'customer', 'item'].includes(d) || (d === 'area' && g.some(x => ['pharmacy', 'customer'].includes(x))));
    const keyDims = entDims.length ? entDims : g.filter(d => ['rep', 'area', 'province'].includes(d));
    const last = new Map();
    const keyOf = (r) => keyDims.map(d => r[d] ?? '').join('\u0001');
    for (const t of recent) {
      if (f.buyerType && (buyerById.get(t.customerId)?.type ?? 'pharmacy') !== f.buyerType) continue;
      const k = keyOf(tuple(t, t.itemId != null ? items.byId.get(t.itemId)?.name : null));
      if (!last.has(k) || last.get(k) < t.last) last.set(k, t.last);
    }
    lastEver = (r) => last.get(keyOf(r)) ?? null;
  }

  const range = await prisma.sale.aggregate({ where: saleWhere(scope, useFiles), _max: { saleDate: true }, _min: { saleDate: true } });
  return {
    rows, population, lastEver,
    meta: { files: useFiles.map(x => x.originalName), dataFrom: day(range._min.saleDate), dataTo: day(range._max.saleDate), dropped, scanned: count },
  };
}

export async function excludedGeneralReps(scope) { return generalRepIdsToExclude(scope.files.map(f => f.id)); }
export { loadRoster };

// ── رصيد المذاخر / ستوك المكتب ─────────────────────────────────────────────────────
export async function loadWarehouseStock(user) {
  const [{ resolveStockScope, makeBalanceScopeFilter }, { resolveLedgerScope }, { getBalances }, { ensureSalesFlowsSynced }] = await Promise.all([
    import('../../lib/stockScope.js'), import('../../lib/stockLedgerScope.js'),
    import('../stock-ledger/stock-ledger.repository.js'), import('../stock-ledger/stock-ledger.sales-sync.js'),
  ]);
  const [scope, ledger] = await Promise.all([resolveStockScope(user.id), resolveLedgerScope(user)]);
  try { await ensureSalesFlowsSynced(ledger); } catch (e) { console.error('[smart-ask] stock sync', e?.message); }
  const all = (await getBalances(ledger.readIds)).filter(makeBalanceScopeFilter(scope));
  return all.map(b => ({
    warehouse: b.warehouse.name, province: provinceOfRegion(b.warehouse.region) ?? provinceOfWarehouseName(b.warehouse.name) ?? b.warehouse.region ?? UNKNOWN_PROVINCE,
    item: b.itemName, company: b.companyName, opening: b.opening, inQty: b.inQty, outQty: b.outQty, remaining: b.remaining,
  }));
}

export async function loadOfficeStock(user) {
  const { buildOverview } = await import('../office-stock/office-stock.service.js');
  const ov = await buildOverview(user);
  if (!ov.snapshot) throw new AskError('لا يوجد جرد مرفوع في صفحة ستوك المكتب.');
  return {
    rows: ov.items.map(i => ({ item: i.itemName, company: i.company, stockQty: i.stockQty, outQty: i.out, returnQty: i.returned, current: i.current })),
    note: `جرد ${dmy(day(ov.snapshot.stockDate))} والحركة من ${dmy(ov.window.from)}`,
  };
}

// ── الزيارات ───────────────────────────────────────────────────────────────────
const FEEDBACK = { writing: 'يكتب', stocked: 'يوجد كومبتتر', interested: 'مهتم', not_interested: 'غير مهتم', unavailable: 'متابعة وتذكير', pending: 'بانتظار الفيدباك' };
const MAX_VISITS = 120_000;

async function visitScope(user) {
  const roster = await loadRoster(user);
  const userIds = new Set([user.id, ...roster.map(r => r.userId)]);
  // زيارات مستوردة من الإكسل يملكها موظف المكتب، ومندوبها في scientificRepId
  if (isOfficeWideRosterRole(user.role) && user.officeId != null) {
    for (const u of await prisma.user.findMany({ where: { officeId: user.officeId }, select: { id: true } })) userIds.add(u.id);
  }
  const repIds = roster.map(r => r.linkedRepId).filter(Boolean);
  if (user.linkedRepId) repIds.push(user.linkedRepId);
  return { userIds: [...userIds], where: { isActive: true, OR: [{ userId: { in: [...userIds] } }, ...(repIds.length ? [{ scientificRepId: { in: repIds } }] : [])] } };
}
const visitDates = (f) => { const d = dateWhere(f); return Object.keys(d).length ? { visitDate: d } : {}; };
const provOfArea = (a) => a?.province ?? provinceOfRegion(a?.name) ?? UNKNOWN_PROVINCE;

export async function loadDoctorVisits(user, f, section) {
  const { where, userIds } = await visitScope(user);
  const w = { ...where, ...visitDates(f) };
  if (await prisma.doctorVisit.count({ where: w }) > MAX_VISITS) throw new AskError('عدد الزيارات كبير جداً — حدّد شهراً.');
  const areas = await loadAreas();
  const visits = await prisma.doctorVisit.findMany({
    where: w,
    select: {
      visitDate: true, feedback: true, itemName: true, item: { select: { name: true } }, user: { select: { displayName: true, username: true } },
      scientificRep: { select: { name: true } }, doctor: { select: { name: true, specialty: true, areaId: true } },
    },
  });
  const dims = (d) => {
    const a = areas.get(d.areaId);
    return { doctor: d.name, specialty: d.specialty, area: a?.name ?? null, province: provOfArea(a) };
  };
  const rows = visits.map(v => ({
    ...dims(v.doctor), rep: v.scientificRep?.name ?? v.user?.displayName ?? v.user?.username ?? null, item: v.item?.name ?? v.itemName ?? null,
    feedback: FEEDBACK[v.feedback] ?? v.feedback, date: day(v.visitDate), month: day(v.visitDate).slice(0, 7), visits: 1, _doctor: `${v.doctor.name}|${v.doctor.areaId ?? ''}`,
  }));
  const population = section.includeZero
    ? (await prisma.doctor.findMany({ where: { isActive: true, userId: { in: userIds } }, select: { name: true, specialty: true, areaId: true } })).map(dims) : null;
  return { rows, population };
}

export async function loadPharmacyVisits(user, f, section) {
  const { where } = await visitScope(user);
  const w = { ...where, ...visitDates(f) };
  if (await prisma.pharmacyVisit.count({ where: w }) > MAX_VISITS) throw new AskError('عدد الزيارات كبير جداً — حدّد شهراً.');
  const areas = await loadAreas();
  const sel = { pharmacyName: true, areaId: true, areaName: true, visitDate: true, user: { select: { displayName: true, username: true } }, scientificRep: { select: { name: true } } };
  const map = (v) => {
    const a = areas.get(v.areaId) ?? (v.areaName ? { name: v.areaName, province: null } : null);
    return {
      pharmacy: v.pharmacyName, area: a?.name ?? null, province: provOfArea(a), rep: v.scientificRep?.name ?? v.user?.displayName ?? v.user?.username ?? null,
      date: day(v.visitDate), month: day(v.visitDate).slice(0, 7), visits: 1, _customer: `${v.pharmacyName}|${a?.name ?? ''}`,
    };
  };
  const rows = (await prisma.pharmacyVisit.findMany({ where: w, select: sel })).map(map);
  // «لم تُزر» = صيدليات زارها الفريق سابقاً وليس في هذه المدة
  const population = section.includeZero
    ? (await prisma.pharmacyVisit.findMany({ where, distinct: ['pharmacyName', 'areaId'], orderBy: { visitDate: 'desc' }, select: sel, take: MAX_VISITS })).map(map) : null;
  return { rows, population };
}
