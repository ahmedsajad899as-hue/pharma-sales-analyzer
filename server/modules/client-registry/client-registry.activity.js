/**
 * نشاط الزبائن من كل المصادر: مبيع وإرجاع المكتب، ميركاتو، اللكوديشن، الزيارات، طلبيات
 * المذاخر ومبيعات المندوبين. كل مصدر يُجمَّع على (الاسم الخام + المنطقة) ثم يُربط بالقاعدة
 * وقت القراءة — فملف يُرفع غداً يُربط من نفسه، ولا يُعدَّل صف واحد في أي ملف.
 */
import prisma from '../../lib/prisma.js';
import { CONDITION_VARIANT } from '../../lib/saleFingerprint.js';
import { getScopedSales, dedupCrossFile } from '../pharmacy-analysis/scoped-sales.js';
import { loadWarehouseKeys, makeWarehouseMatcher } from '../pharmacy-analysis/warehouse-names.js';

const SALES_ROLES = ['office_employee', 'office_manager', 'office_hr'];
const hasFiles = (u) => { try { return JSON.parse(u.activeFileIds || '[]').length > 0; } catch { return false; } };

/** الحساب الذي تُقرأ مبيعاته: حساب المستخدم، وإلا حساب إداري في المكتب له ملفات مفعّلة.
 *  ownOnly (مدير الشركة): حسابه وحده، فلا يرى مبيعات ايتمات غيره. */
export async function pickSalesAccount(officeId, userId, ownOnly = false) {
  const rows = await prisma.user.findMany({
    where: { isActive: true, OR: [{ id: userId ?? -1 }, ...(ownOnly ? [] : [{ officeId, role: { in: SALES_ROLES } }])] },
    select: { id: true, username: true, displayName: true, role: true, activeFileIds: true },
    orderBy: { id: 'asc' },
  });
  const withFiles = rows.filter(hasFiles);
  const u = withFiles.find(r => r.id === userId)
    ?? SALES_ROLES.map(role => withFiles.find(r => r.role === role)).find(Boolean);
  return u ? { id: u.id, name: u.displayName?.trim() || u.username, own: u.id === userId } : null;
}

/** صفوف المبيعات الفعّالة بلا تكرار — نفس صفوف Pharmacy Net مع «ملفات تحليل المبيعات». */
const dedupMemo = new WeakMap();
export async function accountSales(accountId) {
  const sales = await getScopedSales(accountId, '', { withSales: true });
  let rows = dedupMemo.get(sales);
  if (!rows) {
    // صف بلا اسم زبون لا يُطوى مع غيره (مفتاحه معرّفه) كي لا يضيع من المجموع
    rows = dedupCrossFile(sales, s => [s._normPharma || `#${s.id}`, s._normItem, s._day, s.quantity, s._valKey ?? s.totalValue, s.recordType || 'sale'].join('|'));
    dedupMemo.set(sales, rows);
  }
  return { rows, undatedDropped: sales.sourceStats?.undatedDropped ?? 0 };
}

/** office | mercato | condition | returns */
export const channelOf = (s) => (s._isReturn ? 'returns' : s._kind);

/** فترة بالأشهر 'YYYY-MM' شاملة الطرفين. toTs غير شامل. */
export function parsePeriod({ from, to } = {}) {
  const ts = (m, add) => {
    const x = String(m ?? '').match(/^(\d{4})-(0[1-9]|1[0-2])$/);
    return x ? Date.UTC(Number(x[1]), Number(x[2]) - 1 + add, 1) : null;
  };
  return { fromTs: ts(from, 0), toTs: ts(to, 1) };
}
export const inPeriod = (t, p) => (p.fromTs == null || t >= p.fromTs) && (p.toTs == null || t < p.toTs);
/** شرط Prisma للفترة، أو undefined لكل الفترات */
export const dateWhere = (p) => (p.fromTs == null && p.toTs == null ? undefined
  : { ...(p.fromTs != null ? { gte: new Date(p.fromTs) } : {}), ...(p.toTs != null ? { lt: new Date(p.toTs) } : {}) });

export const pairKey = (name, area) => JSON.stringify([name, area ?? '']);

/** مبيعات مجمَّعة: اسم خام + منطقة ← لكل قناة { n, qty, iqd, last } */
export function aggregateSales(rows, period) {
  const map = new Map();
  const noName = { n: 0, qty: 0, iqd: 0 };
  const months = new Set();
  for (const s of rows) {
    months.add(s._day.slice(0, 7));
    if (!inPeriod(s._ts, period)) continue;
    const qty = Math.abs(s.quantity), iqd = Math.abs(s._iqd), ch = channelOf(s);
    if (!s._rawPharma) {
      const sign = ch === 'returns' ? -1 : 1;
      noName.n++; noName.qty += sign * qty; noName.iqd += sign * iqd;
      continue;
    }
    const k = pairKey(s._rawPharma, s._areaName);
    let g = map.get(k);
    if (!g) { g = { name: s._rawPharma, areaName: s._areaName || null, warehouse: s._isWarehouse, ch: {} }; map.set(k, g); }
    const c = g.ch[ch] ?? (g.ch[ch] = { n: 0, qty: 0, iqd: 0, last: 0 });
    c.n++; c.qty += qty; c.iqd += iqd;
    if (s._ts > c.last) c.last = s._ts;
  }
  return { groups: [...map.values()], noName, months: [...months].filter(Boolean).sort().reverse() };
}

/** زيارات الصيدليات لحسابات المكتب مجمَّعة على الاسم + المنطقة */
export async function aggregateVisits(userIds, period) {
  const visitDate = dateWhere(period);
  const [groups, areas] = await Promise.all([
    prisma.pharmacyVisit.groupBy({
      by: ['pharmacyName', 'areaId', 'areaName'],
      where: { userId: { in: userIds }, isActive: true, ...(visitDate ? { visitDate } : {}) },
      _count: { _all: true }, _max: { visitDate: true },
    }),
    prisma.area.findMany({ select: { id: true, name: true } }),
  ]);
  const areaName = new Map(areas.map(a => [a.id, a.name]));
  return groups.map(g => ({
    name: g.pharmacyName, areaId: g.areaId, rawAreaName: g.areaName,
    areaName: (g.areaId != null ? areaName.get(g.areaId) : null) ?? g.areaName ?? null,
    n: g._count._all, last: g._max.visitDate?.getTime() ?? 0,
  }));
}

/** طلبيات المذاخر + مبيعات المندوبين: عدد فقط، لا تدخل أي مجموع مبيعات */
export async function aggregateOrders(where, period) {
  const d = dateWhere(period);
  const [orders, repSales] = await Promise.all([
    prisma.repOrder.groupBy({
      by: ['pharmacyName', 'areaName'], where: { ...where, status: { not: 'cancelled' }, ...(d ? { orderDate: d } : {}) },
      _count: { _all: true }, _max: { orderDate: true },
    }),
    // repOrderId: الطلبية نفسها مسجّلة في القائمتين
    prisma.repSale.groupBy({
      by: ['pharmacyName', 'areaName'], where: { ...where, status: { not: 'cancelled' }, repOrderId: null, ...(d ? { saleDate: d } : {}) },
      _count: { _all: true }, _max: { saleDate: true },
    }),
  ]);
  return [...orders, ...repSales].map(g => ({
    name: g.pharmacyName, areaName: g.areaName, n: g._count._all, last: (g._max.orderDate ?? g._max.saleDate)?.getTime() ?? 0,
  }));
}

// كل اسم زبون ورد في أي ملف مبيعات لحسابات المكتب، المفعّل منها وغير المفعّل — كي يُعرف
// الاسم ويُربط قبل تفعيل الملف. عدد الصفوف هنا للترتيب لا للمجاميع (الملفات تتداخل).
const FILE_NAMES_TTL = 10 * 60_000;
const fileNamesCache = new Map(); // scope.key → { at, promise }
export function clearFileNames() { fileNamesCache.clear(); }
export function officeFileNames(key, userIds) {
  const hit = fileNamesCache.get(key);
  if (hit && Date.now() - hit.at < FILE_NAMES_TTL) return hit.promise;
  const entry = { at: Date.now(), promise: loadFileNames(key, userIds) };
  fileNamesCache.set(key, entry);
  entry.promise.catch(() => { if (fileNamesCache.get(key) === entry) fileNamesCache.delete(key); });
  return entry.promise;
}

async function loadFileNames(key, userIds) {
  if (!userIds.length) return [];
  const t0 = Date.now();
  const [rows, keys] = await Promise.all([
    prisma.$queryRawUnsafe(`
      SELECT c.name AS name, a.name AS area,
             CASE WHEN s."recordType" = 'return' THEN 'returns'
                  WHEN f."sourceSystem" = 'mercato' AND coalesce(f."mergeGroup", '') LIKE '%|' || $2::text THEN 'condition'
                  WHEN f."sourceSystem" = 'mercato' THEN 'mercato' ELSE 'office' END AS ch,
             count(*)::int AS n, max(s."saleDate") AS last
        FROM sales s
        JOIN uploaded_files f ON f.id = s."uploadedFileId"
        JOIN customers c ON c.id = s."customerId"
        JOIN areas a ON a.id = s."areaId"
       WHERE f."userId" = ANY($1::int[]) AND s."isHidden" = false AND f."fileType" <> 'filter_page'
       GROUP BY 1, 2, 3`, userIds, CONDITION_VARIANT),
    loadWarehouseKeys().catch(() => new Set()),
  ]);
  const isWarehouse = makeWarehouseMatcher(keys);
  console.log(`[client-registry] file names scope=${key} groups=${rows.length} ${Date.now() - t0}ms`);
  return rows.map(r => ({ name: r.name, areaName: r.area, ch: r.ch, n: r.n, last: r.last?.getTime?.() ?? 0, warehouse: isWarehouse(r.name) }));
}
