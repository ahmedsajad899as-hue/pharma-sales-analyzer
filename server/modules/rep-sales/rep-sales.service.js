// ════════════════════════════════════════════════════════════════════════════
// rep-sales.service.js — «مبيعات المندوبين».
//
// لكل طلبية نوع (lib/repSaleTypes.js): مكتب، مذخر، لكوديشن، ميركاتو. نوع المذخر هو نفسه طلبية في
// «طلبيات المذاخر» (repOrderId)، والتأكيد التلقائي من الملفات والمذاخر في lib/repSaleReconcile.js.
//
// المندوب يسجّل مبيعه اليومي من الصفحة أو من البوت بكلمة «مبيعي» (rep-sales.bot.js): مؤكد مباشرةً، أو طلبية غير مؤكدة تبقى معلّقة حتى يؤكدها
// بالأرقام نفسها أو بصورة الفاتورة. مديره يرى ما سُجّل بنفس نطاق «طلبيات المذاخر».
//
// **لا يُكتب في Sale** — ملفات الإكسل تحتسب المبيع نفسه لاحقاً. يُقرأ منه المؤكد فقط لمبيع المندوب
// في «مندوبين المحافظات»: عمود اللكوديشن (provinceSummary) وتقرير المندوب (lib/repLiquidation.js).
// ════════════════════════════════════════════════════════════════════════════

import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import prisma from '../../lib/prisma.js';
import { AppError } from '../../middleware/errorHandler.js';
import { isFieldRole } from '../../lib/surveyDoctors.js';
import { loadRepLocations } from '../../lib/repLocation.js';
import { resolveEffectiveItemIds } from '../../lib/itemScope.js';
import { loadManagerSeat, loadSeatManagers, loadSharedRepScopes } from '../../lib/provinceSeats.js';
import { aggregateProvinceSales, addMercatoToProvinces } from '../../lib/repSalesProvince.js';
import { dateRangeWhere } from '../../lib/repLiquidation.js';
import { monthToRange } from '../../lib/salesMonths.js';
import { saleValueUSD } from '../sales/sales.repository.js';
import { liquidationProvinces, loadLiquidationData, REP_SALE_SELECT } from '../scientific-reps/scientific-reps.service.js';
import {
  buildLines, cleanText, createOrder, deleteOrder, loadViewer, orderScopeWhere, parseDay, recordPreparation,
  setStatus as setOrderStatus, sharedRepRowsForViewer, teamUserIds, updateOrder,
} from '../rep-orders/rep-orders.service.js';
import { createFromRepOrder } from '../warehouse-dispatch/dispatch.core.js';
import { LIQUIDATION_SALE_WHERE, parseSaleType } from '../../lib/repSaleTypes.js';
import { CONFIRM_WAIT_MS } from '../../lib/repSaleReconcile.js';
import { scheduleRepSaleReconcile } from '../../lib/repSaleReconcileTrigger.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
// جذر المشروع/uploads — Nginx يخدم /uploads/ منه مباشرةً على الإنتاج (لا من server/uploads)
export const SALE_IMAGE_DIR = path.join(__dirname, '..', '..', '..', 'uploads', 'rep-sales');

const LIST_CAP = 5000;
const KIND_ORDER = { manager: 0, leader: 1, rep: 2 };
const userName = (u) => (u ? (u.displayName || u.username) : null);
const imageUrl = (file) => `/uploads/rep-sales/${path.basename(file.path)}`;
const removeImageFile = (rel) => {
  if (rel) fs.promises.unlink(path.join(SALE_IMAGE_DIR, path.basename(rel))).catch(() => {});
};

/** multer يحفظ الصورة قبل التحقق من الطلب، فالطلب المرفوض يجب ألّا يترك ملفاً على القرص الضيّق. */
async function withUpload(file, fn) {
  try {
    return await fn();
  } catch (e) {
    if (file) fs.promises.unlink(file.path).catch(() => {});
    throw e;
  }
}

/** نماذج multipart ترسل الحقول نصاً — data = JSON الطلب كله، lines = أسطر التأكيد. */
function parseJsonField(raw, fallback) {
  if (raw == null || raw === '') return fallback;
  if (typeof raw !== 'string') return raw;
  try { return JSON.parse(raw); } catch { throw new AppError('بيانات الطلب غير صالحة', 400); }
}

async function getVisibleSale(viewer, id) {
  const sale = await prisma.repSale.findFirst({
    where: { AND: [{ id: Number(id) }, await orderScopeWhere(viewer)] },
    include: { lines: { orderBy: { id: 'asc' } }, repOrder: { include: { lines: true } } },
  });
  if (!sale) throw new AppError('المبيع غير موجود', 404, 'NOT_FOUND');
  return sale;
}

// المؤكد رقم يحاسَب عليه المندوب، فتصحيحه بعد التأكيد لمديره
export const canEditSale = (viewer, sale) =>
  !isFieldRole(viewer.role) || (sale.createdById === viewer.id && sale.status !== 'confirmed');

function assertCanEdit(viewer, sale) {
  if (canEditSale(viewer, sale)) return;
  throw new AppError(sale.status === 'confirmed' ? 'المبيع مؤكد — التعديل عليه من صلاحية المدير فقط' : 'لا يمكنك تعديل هذا المبيع', 403);
}

/** الحفظ يعيد كتابة كل الأسطر: مدير لا يرى أسطر الشركة الأخرى لا يعدّل مبيعاً فيه منها. */
async function assertSeesAllLines(viewer, sale) {
  const [row] = await sharedRepRowsForViewer(viewer, [sale]);
  if (row?.partialForViewer) throw new AppError('فيه ايتمات لشركة أخرى — يعدّله المندوب أو التيم ليدر', 403);
}

/**
 * متى يستطيع هذا المُشاهِد تأكيد الطلبية بلا فاتورة: المندوب يكتبها قبل أن يعرف هل ستتجهز،
 * فينتظر 24 ساعة من كتابتها. null = بلا انتظار (المدير يؤكد أي وقت).
 */
const confirmOpensAt = (viewer, sale) =>
  (isFieldRole(viewer.role) ? new Date(new Date(sale.createdAt).getTime() + CONFIRM_WAIT_MS) : null);

function assertWaitOver(viewer, sale) {
  const at = confirmOpensAt(viewer, sale);
  if (!at || at.getTime() <= Date.now()) return;
  const hours = Math.ceil((at.getTime() - Date.now()) / 3600000);
  throw new AppError(`يتاح التأكيد بعد مرور 24 ساعة على الطلبية (باقي ${hours} ساعة) — أو الآن بإرفاق صورة الفاتورة`, 403);
}

async function buildSaleData(body) {
  const pharmacyName = cleanText(body?.pharmacyName, 160);
  if (!pharmacyName) throw new AppError('اسم الصيدلية مطلوب', 400);
  const areaName = cleanText(body?.areaName, 120);
  if (!areaName) throw new AppError('المنطقة مطلوبة', 400);
  const lines = await buildLines(body?.lines);
  if (!lines.length) throw new AppError('أضف ايتماً واحداً على الأقل مع كميته', 400);
  return {
    head: {
      saleDate: parseDay(body?.saleDate),
      pharmacyName,
      areaName,
      warehouseName: cleanText(body?.warehouseName, 120),
      invoiceNumber: cleanText(body?.invoiceNumber, 60),
      notes: cleanText(body?.notes, 500),
    },
    lines,
  };
}

// ─── القراءة ──────────────────────────────────────────────────────────────────

/** @param {{from?:string, to?:string, repUserId?:string}} q */
export async function listSales(reqUser, q = {}) {
  const viewer = await loadViewer(reqUser);
  const and = [await orderScopeWhere(viewer)];
  if (q.from) and.push({ saleDate: { gte: new Date(`${String(q.from).slice(0, 10)}T00:00:00Z`) } });
  if (q.to) and.push({ saleDate: { lte: new Date(`${String(q.to).slice(0, 10)}T23:59:59Z`) } });
  if (q.repUserId) and.push({ createdById: Number(q.repUserId) });

  const fetched = await prisma.repSale.findMany({
    where: { AND: and },
    orderBy: [{ saleDate: 'desc' }, { id: 'desc' }],
    take: LIST_CAP,
    include: { lines: { orderBy: { id: 'asc' } }, repOrder: { select: { status: true, sentAt: true } } },
  });
  const rows = await sharedRepRowsForViewer(viewer, fetched);

  const isManager = !isFieldRole(viewer.role);
  // قائمة المدير: فريقه كله ليُرى من لم يسجّل بعد، + من ظهر في النتائج (ومنهم المدير إن سجّل لنفسه)
  const repIds = new Set(rows.flatMap(r => [r.createdById, r.confirmedById]).filter(Boolean));
  const teamIds = isManager ? (await teamUserIds(viewer)).filter(id => id !== viewer.id) : [];
  for (const id of teamIds) repIds.add(id);
  const users = repIds.size
    ? await prisma.user.findMany({ where: { id: { in: [...repIds] } }, select: { id: true, displayName: true, username: true } })
    : [];
  const nameById = new Map(users.map(u => [u.id, userName(u)]));
  const filterIds = new Set([...teamIds, ...rows.map(r => r.createdById)]);
  const locations = isManager ? await loadRepLocations([...filterIds]) : new Map();

  return {
    viewer: { id: viewer.id, name: userName(viewer), isManager },
    reps: [...filterIds]
      .map(id => ({ id, name: nameById.get(id) ?? '—', ...(locations.get(id) ?? { province: null, side: null, group: 'other', kind: 'rep' }) }))
      .sort((a, b) => KIND_ORDER[a.kind] - KIND_ORDER[b.kind] || a.name.localeCompare(b.name, 'ar')),
    truncated: rows.length === LIST_CAP,
    serverNow: Date.now(),
    sales: rows.map(r => ({
      id: r.id,
      saleDate: r.saleDate,
      createdById: r.createdById,
      repName: nameById.get(r.createdById) ?? '—',
      pharmacyName: r.pharmacyName,
      areaName: r.areaName,
      warehouseName: r.warehouseName,
      invoiceNumber: r.invoiceNumber,
      notes: r.notes,
      status: r.status,
      saleType: r.saleType,
      order: r.repOrder ? { id: r.repOrderId, sentAt: r.repOrder.sentAt, status: r.repOrder.status } : null,
      autoConfirmed: r.autoConfirmed,
      fileNote: r.fileNote,
      invoiceImage: r.invoiceImage,
      confirmedAt: r.confirmedAt,
      confirmedBy: r.confirmedById ? (nameById.get(r.confirmedById) ?? null) : null,
      createdAt: r.createdAt,
      lines: r.lines.map(l => ({ id: l.id, itemId: l.itemId, itemName: l.itemName, companyName: l.companyName, quantity: l.quantity, bonusQty: l.bonusQty, unitPrice: l.unitPrice, fileQty: l.fileQty, fileBonus: l.fileBonus })),
      canEdit: !r.partialForViewer && canEditSale(viewer, r),
      confirmOpensAt: r.status === 'pending' ? confirmOpensAt(viewer, r) : null,
    })),
  };
}

/** اقتراحات النموذج من سجلّ المندوب نفسه: مبيعاته وطلبياته السابقة. */
export async function suggestions(reqUser) {
  const viewer = await loadViewer(reqUser);
  const select = { pharmacyName: true, areaName: true, warehouseName: true };
  const [sales, orders] = await Promise.all([
    prisma.repSale.findMany({ where: { createdById: viewer.id }, select, orderBy: { id: 'desc' }, take: 1500 }),
    prisma.repOrder.findMany({ where: { createdById: viewer.id }, select, orderBy: { id: 'desc' }, take: 1500 }),
  ]);
  const pharmacies = new Map();
  const warehouses = new Set();
  for (const r of [...sales, ...orders]) {
    if (!pharmacies.has(r.pharmacyName)) pharmacies.set(r.pharmacyName, r.areaName);
    if (r.warehouseName) warehouses.add(r.warehouseName);
  }
  return {
    pharmacies: [...pharmacies].map(([name, areaName]) => ({ name, areaName })),
    warehouses: [...warehouses].sort((a, b) => a.localeCompare(b, 'ar')),
  };
}

/** حسابات المندوبين ضمن نطاق المُشاهِد: نفس orderScopeWhere مكتوباً على User. */
function userScopeWhere(scope, seat) {
  if (!scope.OR) return {};
  return {
    OR: [
      ...scope.OR.map(c => (c.createdById ? { id: c.createdById } : { officeId: c.officeId })),
      ...(seat ? [{ officeId: seat.officeId }] : []),
    ],
  };
}

/**
 * حقل اللكوديشن في «مندوبين المحافظات» لكل محافظة وشركة ونوع مندوب.
 * بملفات نشطة (عرض العلميين): المؤكد + صفوف ميركاتو واللكوديشن بأسماء العلميين، والمكرر بينها لا
 * يُحسب مرتين. بلا ملفات (عرض المسوقين): المؤكد وحده.
 * مدير الشركة: كل مبيع مكتبه على ايتماته، أياً كان البائع، كما يُحسب مبيع المحافظة الذي يُقارَن به
 * (مندوبو الفرق والمسوقون كثيراً لا يتبعونه في UserManagerAssignment).
 * @param {{month?:string, startDate?:string, endDate?:string, fileIds?:string}} q
 */
export async function provinceSummary(reqUser, q = {}) {
  const ctx = await loadScopedLiquidation(reqUser, q);
  if (!ctx) return { rows: [] };
  const { sales, mercatoRows, provinces, kindByUser, teamOfItem, allowItem } = ctx;
  const repSaleRows = aggregateProvinceSales(sales, {
    provinceOf: (sale) => (kindByUser.get(sale.createdById) === 'pharmacy' ? provinces.ofMarketerSale(sale) : provinces.ofSale(sale)),
    kindOf: (id) => kindByUser.get(id) ?? 'scientific',
    teamOfItem,
    allowItem,
  });
  return {
    rows: addMercatoToProvinces(mercatoRows, {
      provinceOf: provinces.ofRow,
      usdOf: saleValueUSD,
      teamOfItem,
      allowItem,
    }, repSaleRows),
  };
}

const dayKey = (d) => (d ? new Date(d).toISOString().slice(0, 10) : null);
const isReturnRow = (row) => String(row.recordType ?? '').trim().toLowerCase() === 'return';

/**
 * مبيع اللكوديشن اليومي للمحافظات (زر «اللكوديشن اليومي» في الرئيسية): نفس عمود اللكوديشن في
 * «مندوبين المحافظات» بعرض العلميين (provinceSummary بملفات نشطة، بلا المسوقين)، مقسوماً على الأيام
 * ثم المحافظة ثم المندوب ثم الايتم — بالكمية فقط (الرئيسية بلا فلوس، طلب صريح). الإرجاع يُطرح.
 * @param {{month?:string, fileIds?:string}} q
 */
export async function dailyLiquidation(reqUser, q = {}) {
  const ctx = await loadScopedLiquidation(reqUser, q);
  if (!ctx) return { days: [] };
  const { sales, mercatoRows, ownerOfRow, provinces, kindByUser, allowItem = () => true } = ctx;

  const ownerIds = mercatoRows.map(r => ownerOfRow(r)).filter(Boolean);
  const users = await prisma.user.findMany({
    where: { id: { in: [...new Set([...sales.map(s => s.createdById), ...ownerIds])] } },
    select: { id: true, displayName: true, username: true },
  });
  const nameById = new Map(users.map(u => [u.id, userName(u)]));

  // يوم → محافظة → مندوب → ايتم → كمية
  const days = new Map();
  const add = (day, province, rep, item, qty) => {
    if (!day || !qty) return;
    const prov = province || 'غير محدد';
    if (!days.has(day)) days.set(day, new Map());
    const provs = days.get(day);
    if (!provs.has(prov)) provs.set(prov, new Map());
    const reps = provs.get(prov);
    if (!reps.has(rep)) reps.set(rep, new Map());
    const items = reps.get(rep);
    items.set(item, (items.get(item) ?? 0) + qty);
  };

  for (const sale of sales) {
    if (kindByUser.get(sale.createdById) === 'pharmacy') continue; // اللكوديشن = العلميون (كعرض liqMode)
    const province = provinces.ofSale(sale);
    const rep = nameById.get(sale.createdById) ?? '—';
    for (const line of sale.lines) {
      if (!allowItem(line.itemId)) continue;
      add(dayKey(sale.saleDate), province, rep, line.itemName || '—', Number(line.quantity) || 0);
    }
  }
  for (const row of mercatoRows) {
    if (!allowItem(row.itemId)) continue;
    const owner = ownerOfRow(row);
    const rep = (owner && nameById.get(owner)) || row.representative?.name || '—';
    const qty = (Number(row.quantity) || 0) * (isReturnRow(row) ? -1 : 1);
    add(dayKey(row.saleDate), provinces.ofRow(row), rep, row.item?.name || '—', qty);
  }

  const sum = (arr) => arr.reduce((t, x) => t + x.qty, 0);
  const out = [...days].map(([day, provs]) => {
    const provinceList = [...provs].map(([name, reps]) => {
      const repList = [...reps].map(([repName, items]) => {
        const itemList = [...items].map(([itemName, qty]) => ({ name: itemName, qty }))
          .filter(i => i.qty).sort((a, b) => b.qty - a.qty);
        return { name: repName, qty: sum(itemList), items: itemList };
      }).filter(r => r.items.length).sort((a, b) => b.qty - a.qty);
      return { name, qty: sum(repList), reps: repList };
    }).filter(p => p.reps.length).sort((a, b) => b.qty - a.qty);
    return { day, qty: sum(provinceList), provinces: provinceList };
  }).filter(d => d.provinces.length).sort((a, b) => a.day.localeCompare(b.day));
  return { days: out };
}

/**
 * القسم المشترك بين provinceSummary وdailyLiquidation: مبيعات المندوبين المؤكدة + صفوف ميركاتو
 * واللكوديشن ضمن نطاق المُشاهِد، بعد إسقاط المكرر وتطبيق ملكية المندوب المشترك. null = لا شيء.
 */
async function loadScopedLiquidation(reqUser, q) {
  const viewer = await loadViewer(reqUser);
  const seat = viewer.role === 'company_manager' ? await loadManagerSeat(viewer.id) : null;
  const scope = await orderScopeWhere(viewer);
  const fileIds = String(q.fileIds ?? '').split(',').map(Number).filter(n => n > 0);
  const range = monthToRange(q.month) ?? { startDate: q.startDate, endDate: q.endDate };
  const repSaleWhere = seat ? { OR: [scope, { officeId: seat.officeId }] } : scope;
  let { sales, mercatoRows, ownerOfRow } = fileIds.length
    ? await loadLiquidationData({ fileIds, range, repSaleWhere, userWhere: userScopeWhere(scope, seat), viewerId: viewer.id })
    : {
        sales: await prisma.repSale.findMany({
          where: { AND: [repSaleWhere, LIQUIDATION_SALE_WHERE, dateRangeWhere(range, 'saleDate')] },
          select: REP_SALE_SELECT,
        }),
        mercatoRows: [],
        ownerOfRow: () => null,
      };
  if (!sales.length && !mercatoRows.length) return null;

  // المندوب المشترك: ايتم مسند لمديريه معاً يُحسب عند مالكه فقط.
  const sharedScopes = seat ? await loadSharedRepScopes(viewer.id) : null;
  const ownedByViewer = (scope, itemId) => !scope || scope.has(itemId);
  sales = sales.map(s => ({ ...s, lines: s.lines.filter(l => ownedByViewer(sharedScopes?.byUser.get(s.createdById), l.itemId)) }));
  mercatoRows = mercatoRows.filter(r => (r.repIds ?? []).every(id => ownedByViewer(sharedScopes?.byRep.get(id), r.itemId)));

  const repIds = [...new Set(sales.map(s => s.createdById))];
  const itemIds = [...new Set([...sales.flatMap(s => s.lines.map(l => l.itemId)), ...mercatoRows.map(r => r.itemId)].filter(Boolean))];
  const [provinces, users, items, seats, ownItems] = await Promise.all([
    liquidationProvinces(sales, mercatoRows, ownerOfRow),
    prisma.user.findMany({ where: { id: { in: repIds } }, select: { id: true, linkedRep: { select: { repKind: true } } } }),
    prisma.item.findMany({ where: { id: { in: itemIds } }, select: { id: true, scientificCompanyId: true } }),
    loadSeatManagers(viewer.officeId ? [viewer.officeId] : null),
    seat ? resolveEffectiveItemIds(seat.userId) : null,
  ]);

  // اسم الشركة = فريق مدير الايتم، كما يعرضها مبيع المحافظة (byProvinceCompany)
  const companyOfItem = new Map(items.map(i => [i.id, i.scientificCompanyId]));
  const teamByItem = new Map();
  for (const s of seats) for (const i of s.items) if (!teamByItem.has(i.id)) teamByItem.set(i.id, s.companyName);
  const wholeCompanySeats = new Map(seats.filter(s => !s.items.length).map(s => [s.companyId, s.companyName]));
  const kindByUser = new Map(users.map(u => [u.id, u.linkedRep?.repKind === 'pharmacy' ? 'pharmacy' : 'scientific']));
  const ownSet = ownItems ? new Set(ownItems) : null;
  const teamOfItem = (id) => (id ? teamByItem.get(id) ?? wholeCompanySeats.get(companyOfItem.get(id)) ?? null : null);
  const allowItem = seat
    ? (id) => (ownSet ? ownSet.has(id) : companyOfItem.get(id) === seat.companyId)
    : undefined;
  return { sales, mercatoRows, ownerOfRow, provinces, kindByUser, teamOfItem, allowItem };
}

// ─── الكتابة ──────────────────────────────────────────────────────────────────

/** طلبية مذخر: تُنشأ في «طلبيات المذاخر» أولاً، وإرسالها للمذخر من هناك. */
async function createWarehouseSale(reqUser, viewer, body, head, lines) {
  const order = await createOrder(reqUser, { ...body, orderDate: body.saleDate, repUserId: null });
  try {
    return await prisma.repSale.create({
      data: {
        ...head, warehouseName: order.warehouseName, officeId: viewer.officeId ?? null, createdById: viewer.id,
        saleType: 'warehouse', repOrderId: order.id, status: 'pending', lines: { create: lines },
      },
      include: { lines: { orderBy: { id: 'asc' } } },
    });
  } catch (e) {
    await prisma.repOrder.delete({ where: { id: order.id } }).catch(() => {});
    throw e;
  }
}

const orderLineKey = (l) => (l.itemId ? `i${l.itemId}` : `n${String(l.itemName ?? '').trim().toLowerCase()}`);

/** تأكيد طلبية مذخر من هنا يسجَّل تجهيزاً في «طلبيات المذاخر» بالكميات نفسها. */
async function pushPreparation(viewer, sale, lines) {
  if (!sale.repOrder || sale.repOrder.status === 'prepared') return;
  const left = new Map(lines.map(l => [orderLineKey(l), l]));
  try {
    await recordPreparation(viewer, sale.repOrderId, {
      lines: sale.repOrder.lines.map((l) => {
        const x = left.get(orderLineKey(l));
        left.delete(orderLineKey(l));
        return { lineId: l.id, qty: x?.quantity ?? 0, bonus: x?.bonusQty ?? 0 };
      }),
    });
  } catch (e) {
    console.error('[rep-sales] تسجيل تجهيز طلبية المذخر:', e.message);
  }
}

export const createSale = (reqUser, rawData, file) => withUpload(file, async () => {
  const viewer = await loadViewer(reqUser);
  const body = parseJsonField(rawData, {});
  const saleType = parseSaleType(body.saleType);
  const { head, lines } = await buildSaleData(body);
  if (saleType === 'warehouse') {
    if (file) throw new AppError('طلبية المذخر تُرفق فاتورتها بعد التجهيز', 400);
    return createWarehouseSale(reqUser, viewer, body, head, lines);
  }
  if (saleType === 'office') head.warehouseName = null;
  // الفاتورة دليل التأكيد، فمبيع مرفق بصورتها لا يبقى معلّقاً. بدونها يؤكد المدير فقط:
  // المندوب ينتظر 24 ساعة، والتسجيل مؤكداً مباشرةً كان سيتجاوز ذلك.
  // اللكوديشن طلبية تمّت بين الصيدلية والمذخر، فلا تجهيز يُنتظر ولا مهلة.
  const done = saleType === 'condition';
  const wantsConfirmed = done || body.status === 'confirmed';
  if (wantsConfirmed && !done && !file && isFieldRole(viewer.role)) throw new AppError('لتسجيل المبيع مؤكداً أرفق صورة الفاتورة', 403);
  const confirmed = wantsConfirmed || !!file;
  const sale = await prisma.repSale.create({
    data: {
      ...head,
      saleType,
      officeId: viewer.officeId ?? null,
      createdById: viewer.id,
      status: confirmed ? 'confirmed' : 'pending',
      confirmedAt: confirmed ? new Date() : null,
      confirmedById: confirmed ? viewer.id : null,
      invoiceImage: file ? imageUrl(file) : null,
      lines: { create: lines },
    },
    include: { lines: { orderBy: { id: 'asc' } } },
  });
  // قد يكون ملفها مرفوعاً قبلها
  if (!confirmed) scheduleRepSaleReconcile();
  return sale;
});

/** النوع بعد التعديل. المذخر مرتبط بطلبية في صفحة أخرى، فلا يُحوَّل منه ولا إليه. */
function editedType(sale, raw) {
  const next = parseSaleType(raw) ?? sale.saleType;
  if (next === sale.saleType) return next;
  if (sale.saleType === 'warehouse') throw new AppError('طلبية المذخر لا يتغيّر نوعها — احذفها وسجّلها بالنوع الصحيح', 400);
  if (next === 'warehouse') throw new AppError('لتحويلها إلى طلبية مذخر سجّلها طلبيةً جديدة', 400);
  return next;
}

export async function updateSale(reqUser, id, body) {
  const viewer = await loadViewer(reqUser);
  const sale = await getVisibleSale(viewer, id);
  assertCanEdit(viewer, sale);
  await assertSeesAllLines(viewer, sale);
  const { head, lines } = await buildSaleData(body);
  const saleType = editedType(sale, body?.saleType);
  if (saleType === 'office') head.warehouseName = null;
  if (sale.repOrder && sale.status !== 'confirmed') {
    const order = await updateOrder(reqUser, sale.repOrderId, {
      ...body, orderDate: body.saleDate, repUserId: null, backupWarehouseIds: sale.repOrder.backupWarehouseIds,
    });
    head.warehouseName = order.warehouseName;
    await createFromRepOrder(order.id, { allowNew: false });
  }
  const becameDone = saleType === 'condition' && sale.saleType !== 'condition' && sale.status === 'pending';
  const updated = await prisma.$transaction(async (tx) => {
    await tx.repSaleLine.deleteMany({ where: { saleId: sale.id } });
    return tx.repSale.update({
      where: { id: sale.id },
      data: {
        ...head, saleType, lines: { create: lines },
        // أرقام عدّلها إنسان لا تعود المطابقة لتغييرها، والمعلّقة تُطابَق من جديد
        autoConfirmed: false, autoHold: false, fileNote: null,
        ...(becameDone ? { status: 'confirmed', confirmedAt: new Date(), confirmedById: viewer.id } : {}),
      },
      include: { lines: { orderBy: { id: 'asc' } } },
    });
  });
  scheduleRepSaleReconcile();
  return updated;
}

/**
 * تأكيد طلبية معلّقة بالأرقام نفسها، أو بالفاتورة، أو بما جُهّز فعلاً حين يختلف.
 * rawLines اختيارية [{id, quantity, bonusQty}]: سطر بلا كمية ولا بونص لم يُجهَّز فيُحذف.
 */
export const confirmSale = (reqUser, id, rawLines, file) => withUpload(file, async () => {
  const viewer = await loadViewer(reqUser);
  const sale = await getVisibleSale(viewer, id);
  assertCanEdit(viewer, sale);
  if (sale.status !== 'pending') throw new AppError('يُؤكَّد المبيع غير المؤكد فقط', 400);
  if (!file) assertWaitOver(viewer, sale);

  const toInt = (v) => Math.max(0, Math.floor(Number(v) || 0));
  const given = new Map((parseJsonField(rawLines, null) ?? []).map(l => [Number(l.id), l]));
  const next = sale.lines.map((l) => {
    const g = given.get(l.id);
    return g ? { id: l.id, quantity: toInt(g.quantity), bonusQty: toInt(g.bonusQty) } : { id: l.id, quantity: l.quantity, bonusQty: l.bonusQty };
  });
  if (!next.some(l => l.quantity > 0)) throw new AppError('لا توجد كميات مبيعة — إن لم تتجهز الطلبية علّمها «لم تتم»', 400);

  const updated = await prisma.$transaction(async (tx) => {
    for (const l of next) {
      if (l.quantity > 0 || l.bonusQty > 0) await tx.repSaleLine.update({ where: { id: l.id }, data: { quantity: l.quantity, bonusQty: l.bonusQty } });
      else await tx.repSaleLine.delete({ where: { id: l.id } });
    }
    return tx.repSale.update({
      where: { id: sale.id },
      data: {
        status: 'confirmed',
        confirmedAt: new Date(),
        confirmedById: viewer.id,
        autoConfirmed: false,
        fileNote: null,
        ...(file ? { invoiceImage: imageUrl(file) } : {}),
      },
      include: { lines: { orderBy: { id: 'asc' } } },
    });
  });
  if (file) removeImageFile(sale.invoiceImage);
  await pushPreparation(viewer, sale, updated.lines);
  return updated;
});

/** pending = إرجاعها غير مؤكدة، cancelled = لم تتم. */
export async function setStatus(reqUser, id, status) {
  if (!['pending', 'cancelled'].includes(status)) throw new AppError('حالة غير معروفة', 400);
  const viewer = await loadViewer(reqUser);
  const sale = await getVisibleSale(viewer, id);
  assertCanEdit(viewer, sale);
  // طلبية المذخر حالتها واحدة في الصفحتين
  if (sale.repOrder && sale.repOrder.status !== status) await setOrderStatus(reqUser, [sale.repOrderId], status);
  const updated = await prisma.repSale.update({
    where: { id: sale.id },
    data: { status, confirmedAt: null, confirmedById: null, autoConfirmed: false, fileNote: null, autoHold: sale.autoConfirmed && !sale.repOrder },
  });
  scheduleRepSaleReconcile();
  return updated;
}

/**
 * إرفاق الفاتورة: يؤكد الطلبية المعلّقة بأرقامها. المؤكدة بلا صورة تقبل أول صورة من صاحبها
 * لأنها لا تغيّر الأرقام؛ استبدال صورة قائمة تعديل يخضع لقفل التأكيد.
 */
export const attachImage = (reqUser, id, file) => withUpload(file, async () => {
  if (!file) throw new AppError('لا توجد صورة', 400);
  const viewer = await loadViewer(reqUser);
  const sale = await getVisibleSale(viewer, id);
  if (sale.status === 'cancelled') throw new AppError('أرجع الطلبية غير مؤكدة أولاً', 400);
  if (sale.invoiceImage || sale.status === 'pending') assertCanEdit(viewer, sale);
  const url = imageUrl(file);
  await prisma.repSale.update({
    where: { id: sale.id },
    data: {
      invoiceImage: url,
      ...(sale.status === 'pending' ? { status: 'confirmed', confirmedAt: new Date(), confirmedById: viewer.id, autoConfirmed: false, fileNote: null } : {}),
    },
  });
  removeImageFile(sale.invoiceImage);
  if (sale.status === 'pending') await pushPreparation(viewer, sale, sale.lines);
  return { invoiceImage: url };
});

export async function removeImage(reqUser, id) {
  const viewer = await loadViewer(reqUser);
  const sale = await getVisibleSale(viewer, id);
  assertCanEdit(viewer, sale);
  await prisma.repSale.update({ where: { id: sale.id }, data: { invoiceImage: null } });
  removeImageFile(sale.invoiceImage);
}

export async function deleteSale(reqUser, id) {
  const viewer = await loadViewer(reqUser);
  const sale = await getVisibleSale(viewer, id);
  assertCanEdit(viewer, sale);
  // طلبية مذخر لم تُرسل تُحذف من الصفحتين. المُرسلة أو المجهّزة تبقى سجلاً في «طلبيات المذاخر».
  const dropOrder = sale.repOrder && !sale.repOrder.sentAt && sale.repOrder.status !== 'prepared';
  if (dropOrder) await deleteOrder(reqUser, sale.repOrderId); // يحذف المبيع المعلّق المرتبط أيضاً
  await prisma.repSale.deleteMany({ where: { id: sale.id } });
  removeImageFile(sale.invoiceImage);
}
