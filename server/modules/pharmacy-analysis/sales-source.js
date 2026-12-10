/**
 * sales-source.js — «ملفات تحليل المبيعات» كمصدر إضافي لصفحة Pharmacy Net.
 *
 * طلب المستخدم (2026-11-30): تُكمَّل بيانات الصفحة من الملفات المفعّلة في «تحليل
 * المبيعات» نفسها — مبيع وارجاع المكتب + ميركاتو + ملف اللكوديشن — بلا تكرار:
 *   • صفوف ميركاتو المرسلة لمذخر اليزن لا تُحسب: اليزن مذخر المكتب، فطلبيته موجودة
 *     أصلاً في ملف مبيع المكتب (نفس كاشف isOfficeWarehouseRow، بصيغة SQL).
 *   • صف اللكوديشن الموجود في ميركاتو يُسقط وميركاتو يُحسب — نفس قاعدة اللكوديشن
 *     (dropConditionRowsFoundInMercato)، وصفوف اليزن «تمتصّ» ما يطابقها دون أن تُحسب.
 *   • تداخل ملف الفارمسي نت مع ملف المكتب (نفس التصدير) يطويه dedupCrossFile في كل
 *     endpoint كما كان.
 *
 * الملفات = User.activeFileIds (ما فعّله الحساب في صفحة الرفع، يحفظه PUT /api/active-files)
 * ∪ ملفات الفارمسي نت المختارة، بعد التحقق من الصلاحية (مالك أو مُشارَك معه).
 */

import prisma from '../../lib/prisma.js';
import { CONDITION_VARIANT, fileVariant } from '../../lib/saleFingerprint.js';
import { OFFICE_WAREHOUSE_SQL } from '../../lib/pharmacyRep.js';

const HIDDEN_TYPES = new Set(['filter_page', 'pharmacy_net']);

const parseIds = (v) => [...new Set(String(v || '').split(',').map(Number).filter(n => Number.isInteger(n) && n > 0))];

function parseActive(json) {
  try { const a = JSON.parse(json || '[]'); return Array.isArray(a) ? a.map(Number).filter(Number.isInteger) : []; }
  catch { return []; }
}

/** نوع الملف كما يُعرض في شريط المصادر. */
export function fileKind(f) {
  if (f.fileType === 'pharmacy_net') return 'pharmacyNet';
  if (f.sourceSystem === 'mercato') return fileVariant(f) === CONDITION_VARIANT ? 'condition' : 'mercato';
  return 'office';
}

/**
 * @returns {Promise<{where: object, files: Array}>} where = شرط Sale؛ files = الملفات المتحقَّق منها
 */
export async function resolveSalesSourceScope(userId, fileIds) {
  const pnIds = parseIds(fileIds);
  const user = await prisma.user.findUnique({ where: { id: userId }, select: { activeFileIds: true } });
  const activeIds = parseActive(user?.activeFileIds);
  const ids = [...new Set([...pnIds, ...activeIds])];
  if (!ids.length) return { where: { id: -1 }, files: [] };

  const accessible = await prisma.uploadedFile.findMany({
    where: { id: { in: ids }, OR: [{ userId }, { fileShares: { some: { userId } } }] },
    select: { id: true, originalName: true, fileType: true, sourceSystem: true, mergeGroup: true, rowCount: true },
  });
  const pnSet = new Set(pnIds);
  const activeSet = new Set(activeIds);
  // ملف الفارمسي نت يدخل باختياره في الصفحة؛ ملف تحليل المبيعات بتفعيله هناك.
  const files = accessible.filter(f => (HIDDEN_TYPES.has(f.fileType) ? pnSet.has(f.id) && f.fileType === 'pharmacy_net' : activeSet.has(f.id)));
  if (!files.length) return { where: { id: -1 }, files: [] };
  return { where: { uploadedFileId: { in: files.map(f => f.id) } }, files };
}

// ── مذكّرة نتيجة الإسقاط ─────────────────────────────────────────────────────────
// استعلام اليزن (regex على rawData كل صفوف ميركاتو) + مطابقة اللكوديشن الضبابية أخذا معاً
// 2–15 ثانية على الإنتاج لكل حساب للصفحة. النتيجة (أي المعرّفات تُسقط) لا تتغيّر ما دامت
// صفوف ملفات ميركاتو/اللكوديشن نفسها — فتُذكَّر ببصمة تلك الصفوف (العدد + مجموع/خلط
// المعرّفات + الكميات والتواريخ)، لا برقم نسخة البيانات الذي يتغيّر كل دقيقة لأسباب لا تخصها.
const DROP_MEMO_TTL_MS = 60 * 60 * 1000;
const DROP_MEMO_MAX = 24;
const dropMemo = new Map(); // key -> { at, promise: Promise<{yazenIds:Set, droppedCondition:Set}> }

function mercatoFingerprint(sales, mercatoSet) {
  let n = 0, sum = 0, mix = 0;
  for (const s of sales) {
    if (!mercatoSet.has(s.uploadedFileId)) continue;
    n++;
    const t = s.saleDate ? s.saleDate.getTime() / 86400000 : 0;
    sum = (sum + s.id) % 4294967296;
    mix = (Math.imul(mix ^ s.id, 16777619) + Math.imul((s.quantity * 1000) | 0, 31) + (t | 0) + (s.itemId || 0)) >>> 0;
  }
  return `${n}:${sum}:${mix}`;
}

/**
 * يُسقط صفوف اليزن وصفوف اللكوديشن المكررة في ميركاتو. يعمل على صفوف getScopedSales الخام
 * (قبل الحقول المشتقة) ويحتاج خرائط الأسماء التي جلبها.
 *
 * @returns {Promise<{sales: Array, yazenDropped: number, conditionDropped: number}>}
 */
export async function dropSalesSourceDuplicates(sales, files, ctx) {
  const mercatoIds = files.filter(f => f.sourceSystem === 'mercato').map(f => f.id);
  if (!mercatoIds.length) return { sales, yazenDropped: 0, conditionDropped: 0 };
  const mercatoSet = new Set(mercatoIds);
  const key = `${files.map(f => `${f.id}:${f.sourceSystem}:${f.mergeGroup ?? ''}`).sort().join(',')}|${mercatoFingerprint(sales, mercatoSet)}`;
  let m = dropMemo.get(key);
  if (!m || Date.now() - m.at > DROP_MEMO_TTL_MS) {
    m = { at: Date.now(), promise: computeDropSets(sales, files, ctx, mercatoIds) };
    dropMemo.set(key, m);
    while (dropMemo.size > DROP_MEMO_MAX) dropMemo.delete(dropMemo.keys().next().value);
    const entry = m;
    m.promise.catch(() => { if (dropMemo.get(key) === entry) dropMemo.delete(key); });
  } else {
    console.log(`[pharmacy-net] condition dedup: memo hit`);
  }
  const { yazenIds, droppedCondition } = await m.promise;

  let yazenDropped = 0;
  const kept = sales.filter(s => {
    if (yazenIds.has(s.id)) { yazenDropped++; return false; }
    return !droppedCondition.has(s.id);
  });
  return { sales: kept, yazenDropped, conditionDropped: droppedCondition.size };
}

async function computeDropSets(sales, files, { items, customers, areas }, mercatoIds) {
  const fileById = new Map(files.map(f => [f.id, f]));

  const t0 = Date.now();
  const yazenRows = await prisma.$queryRawUnsafe(
    `SELECT id FROM sales WHERE "uploadedFileId" IN (${mercatoIds.join(',')}) AND "isHidden" = false AND ${OFFICE_WAREHOUSE_SQL}`);
  const yazenIds = new Set(yazenRows.map(r => Number(r.id)));
  const tYazen = Date.now();

  // اللكوديشن مقابل ميركاتو: يحتاج rawData (المذخر/رقم الفاتورة/البونص) لصفوف الملفين فقط.
  const conditionIds = new Set(files.filter(f => fileKind(f) === 'condition').map(f => f.id));
  const droppedCondition = new Set();
  if (conditionIds.size && sales.some(s => conditionIds.has(s.uploadedFileId))) {
    // مقارنة كل صف لكوديشن بكل ميركاتو (آلاف × مئات، بمطابقة أسماء ضبابية) أخذت ~18 ثانية
    // على الإنتاج. صف ميركاتو لا يطابق إلا بايتم مشابه وتاريخ ضمن النافذة (أو رقم فاتورة،
    // وهذا أيضاً لا يتجاوز الايتم) — فيُصفّى المرشحون قبل المطابقة.
    const { normalizeItemKey } = await import('../../lib/itemResolver.js');
    const { areSimilar } = await import('../../lib/fuzzyMatch.js');
    const mercatoSet = new Set(mercatoIds);
    const condSales = sales.filter(s => conditionIds.has(s.uploadedFileId));
    const condItemIds = new Set(condSales.map(s => s.itemId).filter(v => v != null));
    const condKeys = [...new Set(condSales.map(s => normalizeItemKey(items.get(s.itemId) ?? '')).filter(Boolean))];
    const itemOk = new Map(); // itemId → مشابه لايتم لكوديشن؟
    const similarItem = (itemId) => {
      if (condItemIds.has(itemId)) return true;
      let v = itemOk.get(itemId);
      if (v === undefined) {
        const k = normalizeItemKey(items.get(itemId) ?? '');
        v = !!k && condKeys.some(c => c === k || areSimilar(c, k));
        itemOk.set(itemId, v);
      }
      return v;
    };
    const DAY = 86400000, PAD = 8 * DAY;
    const condTs = condSales.map(s => (s.saleDate ? s.saleDate.getTime() : null));
    const hasUndated = condTs.some(t => t == null);
    const dated = condTs.filter(t => t != null);
    const minTs = dated.length ? Math.min(...dated) - PAD : -Infinity;
    const maxTs = dated.length ? Math.max(...dated) + PAD : Infinity;
    const scoped = sales.filter(s => {
      if (!mercatoSet.has(s.uploadedFileId)) return false;
      if (conditionIds.has(s.uploadedFileId)) return true;
      if (!similarItem(s.itemId)) return false;
      const t = s.saleDate ? s.saleDate.getTime() : null;
      return hasUndated || t == null || (t >= minTs && t <= maxTs);
    });
    const raw = await prisma.sale.findMany({ where: { id: { in: scoped.map(s => s.id) } }, select: { id: true, rawData: true } });
    const rawById = new Map(raw.map(r => [r.id, r.rawData]));
    const asRow = (s) => ({
      id: s.id, itemId: s.itemId, quantity: s.quantity, recordType: s.recordType, saleDate: s.saleDate,
      rawData: rawById.get(s.id) ?? null,
      item: { name: items.get(s.itemId) ?? '' },
      customer: { name: customers.get(s.customerId) ?? '' },
      area: { name: areas.get(s.areaId) ?? '' },
      uploadedFile: fileById.get(s.uploadedFileId),
    });
    const rows = scoped.filter(s => !yazenIds.has(s.id)).map(asRow);
    const absorbers = scoped.filter(s => yazenIds.has(s.id) && !conditionIds.has(s.uploadedFileId)).map(asRow);
    // استيراد عند الاستدعاء: repLiquidation → manualDuplicateCheck → sales.service سلسلة ثقيلة.
    const { dropConditionRowsFoundInMercato } = await import('../../lib/repLiquidation.js');
    // مجموعة لكل ايتم لكوديشن: صفوفه + صفوف ميركاتو بايتم مشابه فقط. المطابقة الكاملة دفعة
    // واحدة كانت 783×4172 مقارنة ضبابية (~14 ثانية). used مشتركة فلا يُستعمل صف ميركاتو مرتين.
    const keyOfItem = new Map();
    const itemKey = (id) => {
      let k = keyOfItem.get(id);
      if (k === undefined) { k = normalizeItemKey(items.get(id) ?? ''); keyOfItem.set(id, k); }
      return k;
    };
    const simMemo = new Map();
    const itemsSimilar = (a, b) => {
      if (a === b) return true;
      const ka = itemKey(a), kb = itemKey(b);
      if (!ka || !kb) return false;
      if (ka === kb) return true;
      const mk = a < b ? `${a}|${b}` : `${b}|${a}`;
      let v = simMemo.get(mk);
      if (v === undefined) { v = areSimilar(ka, kb); simMemo.set(mk, v); }
      return v;
    };
    const condByItem = new Map();
    const others = [];
    for (const r of rows) {
      if (conditionIds.has(r.uploadedFile?.id)) {
        if (!condByItem.has(r.itemId)) condByItem.set(r.itemId, []);
        condByItem.get(r.itemId).push(r);
      } else others.push(r);
    }
    const used = new Set();
    for (const [itemId, condRows] of condByItem) {
      const pool = others.filter(m => itemsSimilar(itemId, m.itemId));
      const abs = absorbers.filter(m => itemsSimilar(itemId, m.itemId));
      if (!pool.length && !abs.length) continue;
      const { dropped } = dropConditionRowsFoundInMercato([...condRows, ...pool], used, abs);
      for (const r of dropped) droppedCondition.add(r.id);
    }
    console.log(`[pharmacy-net] condition dedup: ${condSales.length} condition vs ${scoped.length - condSales.length} mercato candidates → dropped ${droppedCondition.size} (yazen sql ${tYazen - t0}ms, match ${Date.now() - tYazen}ms)`);
  }

  return { yazenIds, droppedCondition };
}

/**
 * بصمة رخيصة لمحتوى المصدر (الملفات + عدد صفوفها + أعلى معرّف) — الصفحة تسألها حين يعود
 * المستخدم إليها، فتعيد التحميل فقط إن رُفع شيء أو تغيّر التفعيل في «تحليل المبيعات».
 */
export async function salesSourceVersion(userId, fileIds) {
  const { where, files } = await resolveSalesSourceScope(userId, fileIds);
  if (!files.length) return 'none';
  const agg = await prisma.sale.aggregate({ where: { ...where, isHidden: false }, _count: { _all: true }, _max: { id: true } });
  return `${files.map(f => f.id).sort((a, b) => a - b).join(',')}|${agg._count._all}|${agg._max.id ?? 0}`;
}
