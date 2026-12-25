/**
 * رصيد المذاخر ← ملفات المبيعات المرفوعة في التطبيق (تلقائياً، بلا رفع ملف حركات).
 *
 *   مبيع ↓ (out)   = صفوف ملفات ميركاتو (طلبيات تجهّزها المذاخر للصيدليات):
 *                    المذخر = «اسم المذخر»، الكمية = الكمية + كمية البونص.
 *                    تُحتسب الطلبية فقط حين حالتها «جاهزة للتسليم» أو «تم التوصيل»
 *                    والمادة ليست «نعتذر عن التجهيز / غير متوفرة» (نفس قاعدة الرفع اليدوي).
 *                    يشمل ذلك مبيعات المذاخر المُدخلة يدوياً/بصور الفواتير داخل ملف ميركاتو.
 *   تعزيز ↑ (in)   = صفوف ملفات المكتب التي زبونها مذخر (عمود التصنيف = «مذخر»):
 *                    الشركة باعت للمذخر ⟵ دخلت كمية إلى رصيده. المذخر = اسم الزبون.
 *   الإرجاع        = يُطرح من نفس الجهة (إرجاع مذخر للمكتب ينقص التعزيز، إرجاع صيدلية
 *                    للمذخر ينقص المبيع).
 *
 * التنفيذ: دفعات StockMovementBatch عادية يبدأ اسمها بـ AUTO_PREFIX، تُعاد بناؤها
 * كاملةً كلما تغيّر شيء في الملفات (بصمة: عدد صفوف كل ملف وآخر id) — فحذف ملف أو
 * إخفاء صفوفه أو رفع ملف جديد ينعكس تلقائياً عند فتح الصفحة التالي. لا يُنشأ مذخر
 * جديد من ملفات المبيعات أبداً: يُطابَق فقط مع مذاخر الستوك الافتتاحي (رابط محفوظ /
 * تطابق تام / تشابه وحيد)، وغير المطابَق يُعرض في «تحتاج مراجعة».
 *   ملف اللكوديشن  = مبيع حقيقي من المذاخر للصيدليات لم يدخل ميركاتو ⟵ يُحتسب
 *                    مبيعاً **كاملاً** بلا فلترة حالة ولا إسقاط تكرار مع ميركاتو (قرار
 *                    المستخدم 2026-12-10): ما يُحفظ فيه يُحتسب حتى يمسحه المدير أو يعدّله.
 *                    ملفات لكوديشن المكتب كلها (لا ملفات الدفتر وحده). أي حذف/تعديل/إضافة
 *                    فيه يغيّر البصمة (md5 للصفوف) فيُعاد البناء عند فتح الصفحة التالي.
 *                    الاستثناء الوحيد (2026-12-25): طلبية قرّر المراجِع أنها «مكررة — احسبها
 *                    للمندوبين» تخرج من الستوك مرة واحدة (lib/dupKeep.js، mode='shared').
 * صفوف أقدم من أقدم ستوك افتتاحي لا تُقرأ.
 */

import prisma from '../../lib/prisma.js';
import { normalizeItemKey, resolveItemName } from '../../lib/itemResolver.js';
import { isWarehouseSaleRow, warehouseNameFromRawData, pharmacyNameFromRawData } from '../../lib/orderKey.js';
import { CONDITION_VARIANT } from '../../lib/saleFingerprint.js';
import {
  matchWarehouse, loadItemCtx, recomputeBalances, separateMergedBaselines,
  MERCATO_SALE_STATUSES, MERCATO_EXCLUDED_ITEM_STATUSES,
} from './stock-ledger.service.js';
import * as repo from './stock-ledger.repository.js';
import { loadRegistryForUser } from '../../lib/warehouseRegistry.js';
import { pickSharedSkips } from '../../lib/dupKeep.js';
import { mercatoRowSig } from '../../lib/repLiquidation.js';

export const AUTO_PREFIX = 'تلقائي · ';
export const isAutoBatchName = (name) => String(name ?? '').startsWith(AUTO_PREFIX);

const norm = (s) => String(s ?? '').trim().toLowerCase()
  .replace(/[أإآٱ]/g, 'ا').replace(/[ةه]/g, 'ه').replace(/ى/g, 'ي').replace(/\s+/g, ' ');

/** قيمة أول مفتاح في الصف يحقق الشرط على اسمه المطبَّع */
function pickBy(raw, test) {
  for (const k of Object.keys(raw)) {
    if (!test(norm(k))) continue;
    const v = raw[k];
    if (v !== undefined && v !== null && String(v).trim() !== '') return String(v).trim();
  }
  return '';
}
const num = (v) => { const n = parseFloat(String(v ?? '').replace(/,/g, '')); return Number.isFinite(n) ? n : 0; };

/** كمية البونص من الصف الخام — البونص يخرج من المذخر فعلاً كالكمية المدفوعة */
export function bonusOf(raw) {
  return Math.max(0, num(pickBy(raw, k =>
    (k.includes('بونص') || k === 'bonus' || k.includes('مجاني') || k.includes('مجانيه'))
    && !k.includes('سعر') && !k.includes('قيم') && !k.includes('مبلغ'))));
}
export const orderNoOf = (raw) => pickBy(raw, k => (k.includes('رقم') && (k.includes('طلبي') || k.includes('فاتور'))) || k === 'invoicenumber');
const orderStatusOf = (raw) => pickBy(raw, k => k.includes('حاله') && k.includes('طلبي') && !k.includes('ماده'));
const itemStatusOf = (raw) => pickBy(raw, k => k.includes('حاله') && k.includes('ماده'));
const regionOf = (raw) => pickBy(raw, k => k === 'المدينه' || k === 'المحافظه' || k === 'province' || k === 'city');

// ─── نطاق الملفات ────────────────────────────────────────────────
const isConditionFile = (f) => String(f.mergeGroup ?? '').endsWith(`|${CONDITION_VARIANT}`);

async function scopeFiles(readIds, writeId) {
  const sel = { id: true, originalName: true, sourceSystem: true, mergeGroup: true };
  const me = await prisma.user.findUnique({ where: { id: writeId }, select: { officeId: true } });
  const [own, conds] = await Promise.all([
    prisma.uploadedFile.findMany({
      where: { OR: [{ userId: { in: readIds } }, { fileShares: { some: { userId: { in: readIds } } } }] },
      select: sel,
    }),
    // ملفات اللكوديشن لكل المكتب — قد يملكها حساب آخر غير صاحب الدفتر
    me?.officeId != null
      ? prisma.uploadedFile.findMany({
          where: { mergeGroup: { endsWith: `|${CONDITION_VARIANT}` }, user: { isActive: true, officeId: me.officeId } },
          select: sel,
        })
      : Promise.resolve([]),
  ]);
  const byId = new Map([...own, ...conds].map(f => [f.id, { ...f, isCondition: isConditionFile(f) }]));
  // اللكوديشن آخراً: طلبية «مكررة — احسبها للمندوبين» مع ميركاتو تُسقط إن حُسب صف ميركاتو.
  return [...byId.values()].sort((a, b) => a.isCondition - b.isCondition || a.id - b.id);
}

const dupKeepOf = (rawData) => { try { const k = JSON.parse(rawData || '{}')?.dupKeep; return Array.isArray(k) ? k : []; } catch { return []; } };

/**
 * قرارات «مكررة — احسبها للمندوبين» في ملفات اللكوديشن:
 * skip = صفوف لكوديشن لا تُحسب (نظيرتها محسوبة)، mercato = صف ← نظائره في ميركاتو.
 */
async function loadSharedOrders(files, since, isMatched) {
  const fileIds = files.filter(f => f.isCondition).map(f => f.id);
  const none = { skip: new Set(), mercato: new Map(), ids: new Set(), sigs: new Set() };
  if (!fileIds.length) return none;
  const base = { uploadedFileId: { in: fileIds }, isHidden: false, saleDate: { gte: since } };
  const select = { id: true, quantity: true, rawData: true, customer: { select: { name: true } }, area: { select: { province: { select: { name: true } } } } };
  const marked = await prisma.sale.findMany({ where: { ...base, rawData: { contains: '"shared"' } }, select });
  if (!marked.length) return none;
  const have = new Set(marked.map(s => s.id));
  const sharedOf = (s) => dupKeepOf(s.rawData).filter(e => e?.mode === 'shared');
  const twins = [...new Set(marked.flatMap(s => sharedOf(s).filter(e => e.kind === 'self').map(e => e.id)))].filter(id => !have.has(id));
  const rows = twins.length ? [...marked, ...await prisma.sale.findMany({ where: { ...base, id: { in: twins } }, select })] : marked;
  const out = { ...none };
  out.skip = pickSharedSkips(rows.map(s => {
    let raw = {};
    try { raw = JSON.parse(s.rawData || '{}') || {}; } catch { /* صف تالف */ }
    return { id: s.id, dupKeep: sharedOf(s), matched: isMatched(s, raw), qty: Math.abs(s.quantity || 0) + bonusOf(raw) };
  }));
  for (const s of marked) {
    const list = sharedOf(s).filter(e => e.kind === 'mercato');
    if (!list.length) continue;
    out.mercato.set(s.id, list);
    for (const e of list) { out.ids.add(e.id); if (e.sig) out.sigs.add(e.sig); }
  }
  return out;
}

/** بصمة محتوى ملفات اللكوديشن — تلتقط تعديل الكمية/الايتم/المذخر لا الحذف والإضافة وحدهما */
async function conditionHash(fileIds, since) {
  if (!fileIds.length) return '';
  const rows = await prisma.$queryRawUnsafe(
    `SELECT "uploadedFileId" AS f, md5(string_agg(id::text || ':' || quantity::text || ':' || "itemId"::text || ':' || "recordType" || ':' || coalesce("rawData", ''), ',' ORDER BY id)) AS h
       FROM sales WHERE "uploadedFileId" = ANY($1::int[]) AND "isHidden" = false AND "saleDate" >= $2
      GROUP BY "uploadedFileId"`,
    fileIds, since,
  );
  return rows.map(r => `${r.f}:${r.h}`).sort().join(',');
}

async function earliestBaseline(writeId) {
  const b = await prisma.stockMovement.findFirst({
    where: { userId: writeId, direction: 'baseline' },
    orderBy: { movementDate: 'asc' }, select: { movementDate: true },
  });
  return b?.movementDate ?? null;
}

/** بصمة رخيصة لحالة المصادر — تتغيّر عند أي رفع/حذف/إخفاء/ربط اسم/ستوك جديد */
async function signatureOf(writeId, files, since) {
  if (!files.length || !since) return `none|${since?.toISOString() ?? ''}`;
  const me = await prisma.user.findUnique({ where: { id: writeId }, select: { officeId: true } });
  const [groups, links, whs, bases, reg] = await Promise.all([
    prisma.sale.groupBy({
      by: ['uploadedFileId'],
      where: { uploadedFileId: { in: files.map(f => f.id) }, isHidden: false, saleDate: { gte: since } },
      _count: { _all: true }, _max: { id: true }, _sum: { quantity: true },
    }),
    prisma.warehouseNameLink.aggregate({ where: { userId: writeId }, _count: { _all: true }, _max: { id: true } }),
    prisma.stockWarehouse.aggregate({ where: { userId: writeId }, _count: { _all: true }, _max: { id: true } }),
    prisma.stockMovementBatch.aggregate({ where: { userId: writeId, kind: 'baseline' }, _count: { _all: true }, _max: { id: true } }),
    // قاعدة المذاخر: تعديل اسم بديل/محافظة يعيد المطابقة
    me?.officeId != null
      ? prisma.orderWarehouse.aggregate({ where: { officeId: me.officeId }, _count: { _all: true }, _max: { updatedAt: true } })
      : Promise.resolve(null),
  ]);
  const g = groups.map(x => `${x.uploadedFileId}:${x._count._all}:${x._max.id}:${x._sum.quantity}`).sort().join(',');
  const ch = await conditionHash(files.filter(f => f.isCondition).map(f => f.id), since);
  return [since.toISOString(), g, ch, links._count._all, links._max.id, whs._count._all, whs._max.id, bases._count._all, bases._max.id,
    reg ? `${reg._count._all}:${reg._max.updatedAt?.toISOString() ?? ''}` : ''].join('|');
}

const lastSig = new Map();   // writeId → بصمة آخر مزامنة ناجحة
const separatedOnce = new Set(); // دفاتر فُحص افتتاحيها المدموج منذ تشغيل الخادم
const inflight = new Map();  // writeId → Promise (منع مزامنتين متوازيتين لنفس الدفتر)

/**
 * يضمن أن دفعات «تلقائي» في دفتر writeId تعكس ملفات المبيعات الحالية.
 * رخيص حين لا تغيير (بصمة فقط). force=true يعيد البناء دائماً.
 */
export async function ensureSalesFlowsSynced({ readIds, writeId }, { force = false } = {}) {
  if (inflight.has(writeId)) return inflight.get(writeId);
  const p = (async () => {
    for (const id of new Set([writeId, ...readIds])) {
      if (separatedOnce.has(id)) continue;
      try { await separateMergedBaselines(id); separatedOnce.add(id); }
      catch (err) { console.error('[stock-ledger] separate merged baselines failed', err); }
    }
    const files = await scopeFiles(readIds, writeId);
    const since = await earliestBaseline(writeId);
    const sig = await signatureOf(writeId, files, since);
    if (!force && lastSig.get(writeId) === sig) return { changed: false };
    const t0 = Date.now();
    const result = await rebuild(writeId, files, since);
    console.log(`[stock-ledger] sales sync ledger=${writeId} files=${files.length} in=${result.in} out=${result.out} ${Date.now() - t0}ms`);
    lastSig.set(writeId, sig);
    return { changed: true, ...result };
  })().finally(() => inflight.delete(writeId));
  inflight.set(writeId, p);
  return p;
}

/** مفتاح مضغوط للمقارنة: حروف وأرقام فقط */
const compactKey = (s) => normalizeItemKey(s).replace(/[^\p{L}\p{N}]/gu, '');

/**
 * ايتم ميركاتو/المكتب لم يلتقِ بايتم الستوك الافتتاحي لنفس المذخر (مثلاً
 * «POTAFAST 50MG 30SACHETS» مقابل «Potafast 50 mg») — يُطابَق إن كان أحد
 * الاسمين بادئةً للآخر بعد الضغط، ولا يقطع رقماً (5000 ≠ 50000)، والبادئة
 * ≥ 5 أحرف، والمرشّح وحيد. وإلا يبقى المفتاح كما هو.
 */
export function matchBaselineItemKey(itemKey, baselineKeys) {
  if (!baselineKeys || baselineKeys.has(itemKey)) return itemKey;
  const c = compactKey(itemKey);
  if (c.length < 5) return itemKey;
  const hits = [];
  for (const k of baselineKeys) {
    const b = compactKey(k);
    if (b.length < 5 || b === c) { if (b === c) hits.push(k); continue; }
    const [short, long] = b.length < c.length ? [b, c] : [c, b];
    if (short.length >= 5 && long.startsWith(short) && !(/\p{N}/u.test(short[short.length - 1]) && /\p{N}/u.test(long[short.length]))) hits.push(k);
  }
  if (hits.length) return hits.length === 1 ? hits[0] : itemKey;
  // «AMOKLAVIN BID 1000MG 10TAB» = «AMOKLAVIN 1000MG 10TAB»: BID تكرار جرعة لا ايتم آخر
  const noBid = (s) => compactKey(normalizeItemKey(s).replace(/(^|\s)bid(?=\s|$)/g, ' '));
  const nc = noBid(itemKey);
  const bidHits = [...baselineKeys].filter(k => noBid(k) === nc);
  return bidHits.length === 1 ? bidHits[0] : itemKey;
}

async function rebuild(writeId, files, since) {
  // حذف الدفعات التلقائية السابقة (الحركات تُحذف معها بالـ cascade)
  const old = await prisma.stockMovementBatch.findMany({
    where: { userId: writeId, name: { startsWith: AUTO_PREFIX } }, select: { id: true },
  });
  if (old.length) await prisma.stockMovementBatch.deleteMany({ where: { id: { in: old.map(b => b.id) } } });

  if (!since || !files.length) {
    if (old.length) await recomputeBalances(writeId);
    return { in: 0, out: 0 };
  }

  const [existing, links, countedLines, baseRows] = await Promise.all([
    repo.getWarehouses(writeId),
    prisma.warehouseNameLink.findMany({ where: { userId: writeId }, select: { fromKey: true, warehouseId: true } }),
    // طلبيات ميركاتو احتُسبت سلفاً برفع ملف حركات يدوي — لا تُحتسب مرتين
    prisma.stockOrderLine.findMany({ where: { userId: writeId }, select: { orderNumber: true, pharmacyKey: true, itemKey: true } }),
    // ايتمات الستوك الافتتاحي لكل مذخر — لربط اسم ايتم المبيع باسم الستوك عند اختلاف الصياغة
    prisma.stockMovement.findMany({
      where: { userId: writeId, direction: 'baseline' },
      distinct: ['warehouseId', 'itemKey'], select: { warehouseId: true, itemKey: true, itemName: true },
    }),
  ]);
  const baseKeys = new Map();   // warehouseId → Set(itemKey)
  const baseName = new Map();   // warehouseId|itemKey → itemName
  for (const r of baseRows) {
    if (!baseKeys.has(r.warehouseId)) baseKeys.set(r.warehouseId, new Set());
    baseKeys.get(r.warehouseId).add(r.itemKey);
    baseName.set(`${r.warehouseId}|${r.itemKey}`, r.itemName);
  }
  const linkByKey = new Map(links.map(l => [l.fromKey, l]));
  const registry = await loadRegistryForUser(writeId);
  const manualCounted = new Set(countedLines.map(l => `${l.orderNumber}|${l.pharmacyKey}|${l.itemKey}`));
  const whCache = new Map();
  const audit = { fuzzy: new Map(), miss: new Map(), files: [] };
  // regionIsHint: «المدينة» في ميركاتو/اللكوديشن مدينة الصيدلية لا المذخر — ترجّح ولا تحصر
  const resolveWh = (name, region, regionIsHint) => {
    const key = `${name}\u0000${region}\u0000${regionIsHint ? 1 : 0}`;
    if (whCache.has(key)) return whCache.get(key);
    const m = matchWarehouse(name, region, { linkByKey, existing, registry, regionIsHint });
    const w = (['linked', 'exact', 'high'].includes(m.status) && m.warehouseId)
      ? existing.find(x => x.id === m.warehouseId) ?? null : null;
    // تدقيق: كل ربط بالتشابه يُعرض للمراجعة، وكل اسم لم يُطابَق يُسجَّل مع مرشّحيه
    if (w && m.status === 'high') audit.fuzzy.set(name + '|' + region, { raw: region ? `${name} (${region})` : name, matchedTo: `${w.name} — ${w.region}` });
    if (!w) audit.miss.set(name + '|' + region, (m.candidates ?? []).slice(0, 4).map(c => c.name).join('، ') || (m.status === 'linked' ? 'رابط «مذخر مختلف»' : 'لا مرشّح'));
    whCache.set(key, w);
    return w;
  };

  const itemCtx = await loadItemCtx(writeId);
  const itemCache = new Map();
  const linkItem = async (name) => {
    const key = normalizeItemKey(name);
    if (itemCache.has(key)) return itemCache.get(key);
    let out = { itemId: null, itemName: String(name).trim(), itemKey: key };
    try {
      const r = await resolveItemName(name, itemCtx);
      if (r?.canonicalItem && ['alias', 'exact', 'high'].includes(r.confidence)) {
        out = { itemId: r.canonicalItem.id, itemName: r.canonicalItem.name, itemKey: normalizeItemKey(r.canonicalItem.name) };
      }
    } catch { /* اختياري */ }
    itemCache.set(key, out);
    return out;
  };

  const seenOrders = new Set();   // منع تكرار نفس سطر الطلبية بين ملفات ميركاتو متداخلة
  const shared = await loadSharedOrders(files, since, (s, raw) => {
    const name = warehouseNameFromRawData(s.rawData) || s.customer?.name || '';
    return Boolean(name && resolveWh(name, regionOf(raw) || s.area?.province?.name || '', true));
  });
  // صفوف ميركاتو المشتركة مع اللكوديشن التي حُسبت فعلاً في الستوك (بالمعرّف وبالبصمة).
  const mercatoCounted = { ids: new Set(), sigs: new Set() };
  const noteMercato = (s) => {
    if (!shared.mercato.size) return;
    if (shared.ids.has(s.id)) mercatoCounted.ids.add(s.id);
    if (shared.sigs.size) { const sig = mercatoRowSig(s); if (shared.sigs.has(sig)) mercatoCounted.sigs.add(sig); }
  };
  const totals = { in: 0, out: 0 };
  const touched = new Set();

  for (const f of files) {
    const isCondition = f.isCondition;
    const isMercato = isCondition || f.sourceSystem === 'mercato';
    const movements = { in: [], out: [] };
    const unmatched = new Map(); // اسم المذخر غير المطابَق → {name, region, qty, kind}
    const fuzzyHere = { in: new Map(), out: new Map() }; // ربط بالتشابه في هذا الملف — للمراجعة

    let cursor = 0;
    for (;;) {
      const page = await prisma.sale.findMany({
        where: {
          uploadedFileId: f.id, isHidden: false, saleDate: { gte: since },
          // ملف المكتب: فقط صفوف فيها كلمة «مذخر» (التصنيف) — تصفية في SQL قبل التحميل
          ...(isMercato ? {} : { rawData: { contains: 'مذخر' } }),
        },
        select: {
          id: true, quantity: true, saleDate: true, recordType: true, rawData: true,
          item: { select: { name: true } },
          customer: { select: { name: true } },
          area: { select: { name: true, province: { select: { name: true } } } },
        },
        orderBy: { id: 'asc' }, take: 3000,
        ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
      });
      if (!page.length) break;
      cursor = page[page.length - 1].id;

      for (const s of page) {
        if (isCondition && (shared.skip.has(s.id)
          || shared.mercato.get(s.id)?.some(e => mercatoCounted.ids.has(e.id) || (e.sig && mercatoCounted.sigs.has(e.sig))))) continue;
        let raw;
        try { raw = JSON.parse(s.rawData || '{}'); } catch { continue; }
        const sign = s.recordType === 'return' ? -1 : 1;
        let kind, whName;
        if (isMercato) {
          whName = warehouseNameFromRawData(s.rawData);
          // صف ترانزيت في اللكوديشن: المذخر محفوظ كزبون الصف
          if (!whName && isCondition) whName = s.customer?.name || '';
          if (!whName) continue;
        }
        if (isMercato && !isCondition) {
          const os = orderStatusOf(raw);
          if (os && !MERCATO_SALE_STATUSES.has(os)) continue;
          const is = itemStatusOf(raw);
          if (is && MERCATO_EXCLUDED_ITEM_STATUSES.has(is)) continue;
        }
        if (isMercato) {
          kind = 'out';
        } else {
          if (!isWarehouseSaleRow(s.rawData)) continue;
          whName = pharmacyNameFromRawData(s.rawData);
          if (!whName) continue;
          kind = 'in';
        }
        const baseQty = Math.abs(s.quantity || 0);
        const bonus = bonusOf(raw);
        const qty = (baseQty + bonus) * sign;
        if (!qty) continue;

        const pharmacy = isMercato ? pharmacyNameFromRawData(s.rawData) : '';
        const orderNo = orderNoOf(raw);
        const rawItem = s.item?.name || '';
        // اللكوديشن يُحتسب كاملاً — لا مقارنة مع ميركاتو ولا مع الرفع اليدوي
        if (isMercato && !isCondition && orderNo) {
          const k = `${orderNo}|${normalizeItemKey(pharmacy)}|${normalizeItemKey(rawItem)}`;
          if (manualCounted.has(k)) { noteMercato(s); continue; }
          const dk = `${k}|${sign}|${+s.saleDate}`;
          if (seenOrders.has(dk)) { noteMercato(s); continue; }
          seenOrders.add(dk);
        }

        const region = regionOf(raw) || s.area?.province?.name || '';
        const w = resolveWh(whName, region, isMercato);
        const fz = w ? audit.fuzzy.get(whName + '|' + region) : null;
        if (fz) fuzzyHere[kind].set(whName + '|' + region, fz);
        if (!w) {
          const uk = `${whName}|${region}`;
          const u = unmatched.get(uk) ?? { name: whName, region: region || null, qty: 0, kind };
          u.qty += qty;
          unmatched.set(uk, u);
          continue;
        }
        const it = await linkItem(rawItem);
        if (!it.itemKey) continue;
        const itemKey = matchBaselineItemKey(it.itemKey, baseKeys.get(w.id));
        const itemName = itemKey === it.itemKey ? it.itemName : (baseName.get(`${w.id}|${itemKey}`) ?? it.itemName);
        movements[kind].push({
          userId: writeId, warehouseId: w.id,
          itemKey, itemName, companyName: null, itemId: it.itemId,
          qty, direction: kind, movementDate: s.saleDate,
          rawRow: JSON.stringify({
            auto: true, file: f.originalName, saleId: s.id,
            src: isCondition ? 'condition' : (isMercato ? 'mercato' : 'office'),
            q: baseQty, b: bonus,
            ...(pharmacy ? { pharmacy } : {}), ...(orderNo ? { orderNo } : {}),
            ...(s.area?.name ? { area: s.area.name } : {}),
            ...(sign < 0 ? { ret: true } : {}),
          }),
        });
        touched.add(w.id);
        if (isMercato && !isCondition) noteMercato(s);
      }
      if (page.length < 3000) break;
    }

    for (const kind of ['in', 'out']) {
      const list = movements[kind];
      const miss = [...unmatched.values()].filter(u => u.kind === kind);
      const fileFuzzy = [...fuzzyHere[kind].values()];
      if (!list.length && !miss.length) continue;
      const label = kind === 'in' ? 'تعزيز من ملف: ' : (isCondition ? 'مبيع اللكوديشن: ' : 'مبيع من ملف: ');
      const maxDate = list.reduce((d, m) => (m.movementDate > d ? m.movementDate : d), since);
      const batch = await repo.createBatch({ userId: writeId, kind, name: AUTO_PREFIX + label + f.originalName, sourceFileId: null, movementDate: maxDate });
      await repo.bulkInsertMovements(list.map(m => ({ ...m, batchId: batch.id })));
      await repo.finalizeBatch(batch.id, {
        rowCount: list.length,
        unmatched: miss.length || fileFuzzy.length ? {
          created: [], fuzzyLinked: fileFuzzy, itemsWithoutBaseline: [], healed: [],
          unmatchedWarehouses: miss.sort((a, b) => Math.abs(b.qty) - Math.abs(a.qty)).slice(0, 200),
        } : null,
      });
      totals[kind] += list.length;
      audit.files.push(`${f.originalName}:${kind}=${list.length}${miss.length ? `/miss=${miss.length}` : ''}`);
    }
  }

  await recomputeBalances(writeId);
  console.log(`[stock-ledger] audit ledger=${writeId} files: ${audit.files.join(' · ')}`);
  for (const [k, c] of audit.miss) console.log(`[stock-ledger] audit unmatched «${k}» candidates: ${c}`);
  for (const f of audit.fuzzy.values()) console.log(`[stock-ledger] audit fuzzy «${f.raw}» -> «${f.matchedTo}»`);
  return totals;
}
