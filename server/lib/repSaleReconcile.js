// ════════════════════════════════════════════════════════════════════════════
// repSaleReconcile.js — تأكيد طلبيات «مبيعات المندوبين» تلقائياً من مصدرها.
//
//   mercato    صفوف ملف ميركاتو باسم المندوب نفسه، وحالتها مجهّزة (mercatoStatus.js). المطابقة
//              هي نفسها التي تمنع التكرار بين الملفين (matchLinesToMercato).
//   office     صفوف ملف المكتب: الايتم والصيدلية والكمية خلال أيام (matchYazenToOffice). الملف
//              لا يحمل اسم المندوب العلمي، فالكمية المختلفة تُعرض ولا تؤكِّد.
//   warehouse  الطلبية المقابلة في «طلبيات المذاخر»: تتبعها محتوىً وحالةً حتى تُؤكَّد.
//
// لا يُلغي شيئاً من الملفات: غياب الطلبية عنها قد يعني أن الملف لم يُرفع بعد.
// لا يكتب إلا ما تغيّر، فكل كتابة تُبطل مخابئ التقارير.
// ════════════════════════════════════════════════════════════════════════════

import prisma from './prisma.js';
import { normalizeArabic, normalizeItemKey } from './itemResolver.js';
import { isFieldRole } from './surveyDoctors.js';
import { normalizeRepName } from './repNameMatch.js';
import { CONDITION_VARIANT } from './saleFingerprint.js';
import { matchHelpers } from './manualDuplicateCheck.js';
import { mercatoRowState } from './mercatoStatus.js';
import { isPureMercatoRow, matchLinesToMercato, SAME_QTY_WINDOW_DAYS } from './repLiquidation.js';
import { saleOfOrder } from './repSaleTypes.js';
import { loadIdentityContext, matchYazenToOffice, prepareOfficeRow, prepareYazenRow } from './yazenOfficeMatch.js';

const DAY = 86400000;
/** أقدم طلبية تُنتظر: بعدها لا يُعاد قراءة الملفات من أجلها. */
const LOOKBACK_DAYS = 60;
export const CONFIRM_WAIT_HOURS = 12;
export const CONFIRM_WAIT_MS = CONFIRM_WAIT_HOURS * 60 * 60 * 1000;

const int = (v) => Math.max(0, Math.round(Math.abs(Number(v) || 0)));
const parseRaw = (s) => { try { return JSON.parse(s || '{}') || {}; } catch { return {}; } };
const lineKey = (l) => (l.itemId ? `i${l.itemId}` : `n${normalizeItemKey(l.itemName ?? '')}`);

// ─── القرار (بلا قاعدة بيانات — scripts/test-rep-sale-types.mjs) ──────────────

/**
 * ما وُجد لكل سطر ← هل تُؤكَّد الطلبية؟ تُؤكَّد حين يُحسم كل سطر (جُهّز أو اعتذر المذخر عنه)
 * ويكون واحد منها على الأقل قد جُهّز.
 * @param {{lines:Array}} sale
 * @param {Map<object, {state:'ready'|'refused'|'waiting'|'differs', qty:number, bonus:number, label?:string}>} found
 * @param {string} source اسم المصدر في الملاحظة
 * @returns {{confirm:boolean, note:string|null, lines:Array<{id:number, fileQty:number|null, fileBonus:number|null}>}}
 */
export function decideFromFile(sale, found, source) {
  const of = (state) => sale.lines.filter(l => found.get(l)?.state === state);
  const ready = of('ready'), refused = of('refused'), waiting = of('waiting'), differs = of('differs');
  const total = sale.lines.length;
  const confirm = ready.length > 0 && ready.length + refused.length === total;
  const names = (list) => list.map(l => l.itemName).join('، ');
  const parts = [];
  if (refused.length) parts.push(`اعتذر المذخر عن: ${names(refused)}`);
  if (!confirm && ready.length) parts.push(`تجهّز ${ready.length} من ${total} ايتم`);
  if (waiting.length) parts.push(`الحالة: ${[...new Set(waiting.map(l => found.get(l).label))].join('، ')}`);
  if (differs.length) parts.push(`بكمية مختلفة: ${differs.map(l => `${l.itemName} (${found.get(l).qty})`).join('، ')}`);
  return {
    confirm,
    note: parts.length ? `${source} — ${parts.join(' · ')}`.slice(0, 480) : null,
    lines: sale.lines.map((l) => {
      const f = found.get(l);
      if (!f || f.state === 'waiting') return { id: l.id, fileQty: null, fileBonus: null };
      return f.state === 'refused' ? { id: l.id, fileQty: 0, fileBonus: 0 } : { id: l.id, fileQty: f.qty, fileBonus: f.bonus };
    }),
  };
}

/** كمية صف ميركاتو بلغة المندوب: الملف قد يعدّ البونص ضمن الكمية، فأرقام المندوب تبقى إن ساوته. */
export function mercatoLineQty(line, row) {
  const qty = int(row.quantity);
  if (qty === line.quantity || qty === line.quantity + line.bonusQty) return { qty: line.quantity, bonus: line.bonusQty };
  const raw = parseRaw(row.rawData);
  return { qty, bonus: int(raw.bonus ?? raw['كمية البونص']) };
}

/**
 * الملف نفسه قد يكون مرفوعاً بأكثر من حساب: الصف رقم n من محتوى واحد يُؤخذ مرة عبر الملفات،
 * والنسخة المجهّزة تغلب نسخة أقدم بحالة سابقة.
 */
export function uniqueMercatoRows(rows) {
  const perFile = new Map();
  const picked = new Map();
  const rank = { ready: 2, refused: 1, waiting: 0 };
  const sorted = rows.map(row => ({ row, rank: rank[mercatoRowState(row.rawData).state] })).sort((a, b) => b.rank - a.rank);
  for (const { row, rank: r } of sorted) {
    const raw = parseRaw(row.rawData);
    const key = [
      normalizeRepName(row.representative?.name ?? ''), raw['رقم طلبية المذخر'] ?? '', normalizeItemKey(row.item?.name ?? ''),
      normalizeArabic(row.customer?.name ?? ''), matchHelpers.dayOf(row.saleDate), row.quantity,
    ].join('|');
    const n = perFile.get(`${row.uploadedFileId}|${key}`) ?? 0;
    perFile.set(`${row.uploadedFileId}|${key}`, n + 1);
    const cur = picked.get(`${key}#${n}`);
    if (!cur || r > cur.r) picked.set(`${key}#${n}`, { row, r });
  }
  return [...picked.values()].map(p => p.row);
}

/**
 * ما يجب أن تكون عليه طلبية مذخر من حال الطلبية المقابلة في «طلبيات المذاخر».
 * المندوب لا يؤكد بنفسه قبل المهلة إلا بفاتورة، وتعليمه «تم التجهيز» هناك لا يتجاوز ذلك.
 * @returns {{status:string, lines:Array, invoiceImage:string|null, auto:boolean, note:string|null}|null} null = لا تتبعها
 */
export function planWarehouseSale(sale, order, { preparedByField = false, warehouseReplied = false, now = Date.now() } = {}) {
  // أكّدها إنسان بأرقامه: لا يغيّرها تجهيز لاحق
  if (sale.status === 'confirmed' && !sale.autoConfirmed) return null;
  const asOrdered = order.lines.map(l => ({ ...pickLine(l), quantity: l.quantity, bonusQty: l.bonusQty }));
  if (order.status === 'cancelled') return { status: 'cancelled', lines: asOrdered, invoiceImage: null, auto: false, note: null };

  const trusted = order.preparedImage || warehouseReplied || !preparedByField || now - new Date(sale.createdAt).getTime() >= CONFIRM_WAIT_MS;
  if (order.status === 'prepared' && trusted) {
    const actual = order.lines
      .map(l => ({ ...pickLine(l), quantity: l.preparedQty ?? l.quantity, bonusQty: l.preparedQty == null ? l.bonusQty : (l.preparedBonus ?? 0) }))
      .filter(l => l.quantity > 0 || l.bonusQty > 0);
    // عُلّمت مجهّزة يدوياً بعد رد مذخر بلا كميات: الأصفار ليست ما جُهّز
    return { status: 'confirmed', lines: actual.some(l => l.quantity > 0) ? actual : asOrdered, invoiceImage: order.preparedImage ?? null, auto: true, note: null };
  }
  const got = order.lines.filter(l => (l.preparedQty ?? 0) > 0);
  const note = order.status === 'prepared' ? `عُلّمت مجهّزة — تُؤكَّد بفاتورة المذخر أو بعد ${CONFIRM_WAIT_HOURS} ساعة`
    : got.length ? `المذخر — تجهّز ${got.filter(l => l.preparedQty >= l.quantity).length} من ${order.lines.length} ايتم كاملاً` : null;
  return {
    status: 'pending', auto: false, note, invoiceImage: null,
    lines: asOrdered.map((l, i) => ({ ...l, fileQty: order.lines[i].preparedQty ?? null, fileBonus: order.lines[i].preparedBonus ?? null })),
  };
}

const pickLine = (l) => ({ itemId: l.itemId ?? null, itemName: l.itemName, companyName: l.companyName ?? null, unitPrice: l.unitPrice ?? null });
const linesSig = (lines) => JSON.stringify(lines.map(l => [lineKey(l), l.itemName, l.quantity, l.bonusQty, l.fileQty ?? null, l.fileBonus ?? null]));

// ─── الكتابة ──────────────────────────────────────────────────────────────────

/** يطبّق قرار الملف. الشرط على الحالة داخل التحديث: المندوب قد يكون أكّدها أو عدّلها للتو. */
async function applyFileDecision(sale, d) {
  const guard = { id: sale.id, status: 'pending', autoHold: false, updatedAt: sale.updatedAt };
  const byId = new Map(sale.lines.map(l => [l.id, l]));
  if (d.confirm) {
    return prisma.$transaction(async (tx) => {
      const r = await tx.repSale.updateMany({ where: guard, data: { status: 'confirmed', autoConfirmed: true, confirmedAt: new Date(), confirmedById: null, fileNote: d.note } });
      if (!r.count) return false;
      for (const l of d.lines) {
        if (!l.fileQty && !l.fileBonus) await tx.repSaleLine.delete({ where: { id: l.id } });
        else await tx.repSaleLine.update({ where: { id: l.id }, data: { quantity: l.fileQty, bonusQty: l.fileBonus ?? 0, fileQty: l.fileQty, fileBonus: l.fileBonus } });
      }
      return true;
    });
  }
  const changed = d.lines.filter(l => byId.get(l.id).fileQty !== l.fileQty || byId.get(l.id).fileBonus !== l.fileBonus);
  if (!changed.length && (sale.fileNote ?? null) === d.note) return false;
  await prisma.$transaction(async (tx) => {
    const r = await tx.repSale.updateMany({ where: guard, data: { fileNote: d.note } });
    if (!r.count) return;
    for (const l of changed) await tx.repSaleLine.update({ where: { id: l.id }, data: { fileQty: l.fileQty, fileBonus: l.fileBonus } });
  });
  return false;
}

// ─── ميركاتو ──────────────────────────────────────────────────────────────────

const notCondition = (f) => !String(f.mergeGroup ?? '').endsWith(`|${CONDITION_VARIANT}`);

/** طلبيات النوع: المعلّقة المنتظرة، والمؤكدة في مداها لأنها تستهلك صفوفها أولاً. */
async function loadTyped(saleType) {
  const since = new Date(Date.now() - LOOKBACK_DAYS * DAY);
  const include = { lines: { orderBy: { id: 'asc' } } };
  const pending = await prisma.repSale.findMany({ where: { saleType, status: 'pending', autoHold: false, saleDate: { gte: since } }, include });
  if (!pending.length) return null;
  const days = pending.map(s => new Date(s.saleDate).getTime());
  const from = new Date(Math.min(...days) - SAME_QTY_WINDOW_DAYS * DAY);
  const to = new Date(Math.max(...days) + (SAME_QTY_WINDOW_DAYS + 1) * DAY);
  const confirmed = await prisma.repSale.findMany({ where: { saleType, status: 'confirmed', saleDate: { gte: new Date(from.getTime() - SAME_QTY_WINDOW_DAYS * DAY), lte: to } }, include });
  return { pending, confirmed, from, to };
}

async function reconcileMercato() {
  const load = await loadTyped('mercato');
  if (!load) return 0;
  const { pending, confirmed, from, to } = load;

  // أسماء كل مندوب في الملف: اسم حسابه وسجله، وما رُبط بهما
  const userIds = [...new Set(pending.map(s => s.createdById))];
  const users = await prisma.user.findMany({
    where: { id: { in: userIds } },
    select: { id: true, displayName: true, username: true, linkedRepId: true, linkedRep: { select: { name: true } } },
  });
  const links = await prisma.sciRepNameLink.findMany({
    where: { scientificRepId: { in: users.map(u => u.linkedRepId).filter(Boolean) } }, select: { fromKey: true, scientificRepId: true },
  });
  const namesOf = new Map(users.map(u => [u.id, new Set([
    normalizeRepName(u.linkedRep?.name ?? ''), normalizeRepName(u.displayName || u.username || ''),
    ...links.filter(l => l.scientificRepId === u.linkedRepId).map(l => l.fromKey),
  ].filter(Boolean))]));
  const wanted = new Set([...namesOf.values()].flatMap(s => [...s]));

  const [files, reps] = await Promise.all([
    prisma.uploadedFile.findMany({ where: { sourceSystem: 'mercato', NOT: { fileType: { in: ['filter_page', 'pharmacy_net'] } } }, select: { id: true, mergeGroup: true } }),
    prisma.medicalRepresentative.findMany({ select: { id: true, name: true } }),
  ]);
  const fileIds = files.filter(notCondition).map(f => f.id);
  const repIds = reps.filter(r => wanted.has(normalizeRepName(r.name))).map(r => r.id);
  if (!fileIds.length || !repIds.length) return 0;

  const sales = await prisma.sale.findMany({
    where: { uploadedFileId: { in: fileIds }, representativeId: { in: repIds }, isHidden: false, recordType: 'sale', saleDate: { gte: from, lte: to } },
    select: {
      id: true, uploadedFileId: true, itemId: true, quantity: true, recordType: true, saleDate: true, rawData: true,
      item: { select: { name: true } }, customer: { select: { name: true } }, area: { select: { name: true } },
      representative: { select: { name: true } }, uploadedFile: { select: { sourceSystem: true, mergeGroup: true } },
    },
  });
  const rows = uniqueMercatoRows(sales.filter(isPureMercatoRow));

  let done = 0;
  const used = new Set(); // يتشاركه حسابان بالاسم نفسه
  const ownRows = (userId) => rows.filter(r => namesOf.get(userId)?.has(normalizeRepName(r.representative?.name ?? '')));
  for (const userId of userIds) matchLinesToMercato(confirmed.filter(s => s.createdById === userId), ownRows(userId), used);
  for (const userId of userIds) {
    const mine = pending.filter(s => s.createdById === userId);
    const matched = matchLinesToMercato(mine, ownRows(userId), used);
    for (const sale of mine) {
      const found = new Map();
      for (const l of sale.lines) {
        const row = matched.get(l);
        if (!row) continue;
        const got = { ...mercatoRowState(row.rawData), ...mercatoLineQty(l, row) };
        found.set(l, got.qty + got.bonus > 0 ? got : { ...got, state: 'refused' });
      }
      if (await applyFileDecision(sale, decideFromFile(sale, found, 'ملف ميركاتو'))) done++;
    }
  }
  return done;
}

// ─── المكتب ───────────────────────────────────────────────────────────────────

const tick = () => new Promise(r => setImmediate(r));

/** سطر المندوب بشكل صف يزن، كي تمرّ عليه مطابقة ملف المكتب القائمة نفسها. */
export const lineAsYazenRow = (sale, l, ctx) => prepareYazenRow({
  id: l.id, itemId: l.itemId, item: { name: l.itemName }, quantity: l.quantity, recordType: 'sale',
  customer: { name: sale.pharmacyName }, area: { name: sale.areaName }, saleDate: sale.saleDate,
  rawData: JSON.stringify({ bonus: l.bonusQty }),
}, null, ctx);

/** نتيجة سطر المكتب: نفس الكمية (بالبونص أو بدونه) تؤكِّد، والمختلفة تُعرض فقط. */
export function officeLineState(line, row) {
  const qty = int(row.quantity);
  const same = [line.quantity, line.quantity + line.bonusQty].includes(qty);
  return same ? { state: 'ready', qty: line.quantity, bonus: line.bonusQty } : { state: 'differs', qty, bonus: 0 };
}

async function reconcileOffice() {
  const load = await loadTyped('office');
  if (!load) return 0;
  const { pending, confirmed, from, to } = load;
  const files = await prisma.uploadedFile.findMany({
    where: { OR: [{ sourceSystem: null }, { sourceSystem: { not: 'mercato' } }], NOT: { fileType: { in: ['filter_page', 'pharmacy_net'] } } },
    select: { id: true },
  });
  if (!files.length) return 0;
  const inWindow = { uploadedFileId: { in: files.map(f => f.id) }, isHidden: false, recordType: 'sale', saleDate: { gte: from, lte: to } };

  // الملف يحمل عشرات آلاف الصفوف: نقرأ صفوف الصيدليات المطلوبة وحدها
  const wanted = [...new Set([...pending, ...confirmed].map(s => matchHelpers.pharmKey(s.pharmacyName)).filter(Boolean))];
  const customerIds = (await prisma.sale.groupBy({ by: ['customerId'], where: { ...inWindow, customerId: { not: null } } })).map(g => g.customerId);
  const customers = [];
  for (let i = 0; i < customerIds.length; i += 1000) {
    const batch = await prisma.customer.findMany({ where: { id: { in: customerIds.slice(i, i + 1000) } }, select: { id: true, name: true } });
    for (const c of batch) {
      const k = matchHelpers.pharmKey(c.name);
      if (wanted.some(w => matchHelpers.namesMatch(w, k) === true)) customers.push(c.id);
    }
    await tick();
  }
  if (!customers.length) return 0;
  const rows = await prisma.sale.findMany({
    where: { ...inWindow, customerId: { in: customers } },
    select: {
      id: true, uploadedFileId: true, itemId: true, quantity: true, recordType: true, saleDate: true,
      item: { select: { name: true } }, customer: { select: { name: true } }, area: { select: { name: true } },
    },
    take: 50_000,
  });

  const ctx = await loadIdentityContext();
  const lineById = new Map();
  const asRows = (sales) => sales.flatMap(s => s.lines.map((l) => { lineById.set(l.id, l); return lineAsYazenRow(s, l, ctx); }));
  const confirmedRows = asRows(confirmed);
  const pendingRows = asRows(pending);
  const rowById = new Map(rows.map(r => [r.id, r]));
  const best = new Map(); // سطر ← أفضل نتيجة عبر الملفات (نسخ الملف نفسه بحسابات مختلفة)
  for (const fileId of new Set(rows.map(r => r.uploadedFileId))) {
    const office = rows.filter(r => r.uploadedFileId === fileId).map(r => prepareOfficeRow(r, ctx));
    const taken = new Set(matchYazenToOffice(confirmedRows, office).map(m => m.officeSaleId));
    for (const m of matchYazenToOffice(pendingRows, office.filter(o => !taken.has(o.id)))) {
      const line = lineById.get(m.mercatoSaleId);
      const st = officeLineState(line, rowById.get(m.officeSaleId));
      if (best.get(line)?.state !== 'ready') best.set(line, st);
    }
    await tick();
  }

  let done = 0;
  for (const sale of pending) {
    const found = new Map(sale.lines.filter(l => best.has(l)).map(l => [l, best.get(l)]));
    if (await applyFileDecision(sale, decideFromFile(sale, found, 'ملف المكتب'))) done++;
  }
  return done;
}

// ─── المذاخر ──────────────────────────────────────────────────────────────────

const BACKFILL_BATCH = 500;

/** طلبيات «طلبيات المذاخر» المكتوبة قبل أن تُنشأ الطلبية في الصفحتين معاً. يعيد معرّفات سجلّاتها الجديدة. */
async function mirrorMissingOrders() {
  const created = [];
  for (let after = 0; ;) {
    const orders = await prisma.repOrder.findMany({
      where: { id: { gt: after }, repSale: { is: null } },
      include: { lines: { orderBy: { id: 'asc' } } }, orderBy: { id: 'asc' }, take: BACKFILL_BATCH,
    });
    for (const o of orders) {
      const sale = await prisma.repSale.create({
        data: { ...saleOfOrder(o), repOrderId: o.id, createdAt: o.createdAt, lines: { create: o.lines.map(l => ({ ...pickLine(l), quantity: l.quantity, bonusQty: l.bonusQty })) } },
        select: { id: true },
      }).catch((e) => { if (['P2002', 'P2003', 'P2025'].includes(e.code)) return null; throw e; }); // أُنشئ أو حُذفت الطلبية للتو
      if (sale) created.push(sale.id);
    }
    if (orders.length < BACKFILL_BATCH) break;
    after = orders[orders.length - 1].id;
    await tick();
  }
  if (created.length) console.log(`[rep-sale-reconcile] ${created.length} طلبية مذخر أُضيفت إلى «مبيعات المندوبين»`);
  return created;
}

async function reconcileWarehouse() {
  const mirrored = await mirrorMissingOrders();
  const sales = await prisma.repSale.findMany({
    where: {
      saleType: 'warehouse', repOrderId: { not: null },
      AND: [
        { OR: [{ status: { not: 'confirmed' } }, { autoConfirmed: true }] },
        { OR: [{ createdAt: { gte: new Date(Date.now() - 120 * DAY) } }, { id: { in: mirrored } }] },
      ],
    },
    include: { lines: { orderBy: { id: 'asc' } }, repOrder: { include: { lines: { orderBy: { id: 'asc' } } } } },
  });
  if (!sales.length) return 0;
  const prepared = sales.filter(s => s.repOrder?.status === 'prepared');
  const [preparers, replies] = await Promise.all([
    prisma.user.findMany({ where: { id: { in: [...new Set(prepared.map(s => s.repOrder.preparedById).filter(Boolean))] } }, select: { id: true, role: true } }),
    prisma.warehouseDispatch.findMany({ where: { repOrderId: { in: prepared.map(s => s.repOrderId) }, status: 'prepared' }, select: { repOrderId: true } }),
  ]);
  const fieldIds = new Set(preparers.filter(u => isFieldRole(u.role)).map(u => u.id));
  const replied = new Set(replies.map(r => r.repOrderId));

  let done = 0;
  for (const sale of sales) {
    const order = sale.repOrder;
    if (!order) continue;
    const plan = planWarehouseSale(sale, order, { preparedByField: fieldIds.has(order.preparedById), warehouseReplied: replied.has(order.id) });
    if (!plan) continue;
    const head = {
      ...saleOfOrder(order),
      invoiceNumber: order.invoiceNumber ?? sale.invoiceNumber,
      // صورة أرفقها المندوب بنفسه في هذه الصفحة تبقى
      invoiceImage: plan.invoiceImage ?? (String(sale.invoiceImage ?? '').startsWith('/uploads/rep-orders/') ? null : sale.invoiceImage),
      status: plan.status, autoConfirmed: plan.auto, fileNote: plan.note,
    };
    const same = Object.entries(head).every(([k, v]) => (v instanceof Date ? v.getTime() === new Date(sale[k]).getTime() : (sale[k] ?? null) === (v ?? null)));
    const linesSame = linesSig(plan.lines) === linesSig(sale.lines);
    if (same && linesSame) continue;
    const becameConfirmed = plan.status === 'confirmed' && sale.status !== 'confirmed';
    await prisma.$transaction(async (tx) => {
      const r = await tx.repSale.updateMany({
        where: { id: sale.id, updatedAt: sale.updatedAt },
        data: {
          ...head,
          ...(plan.status !== 'confirmed' ? { confirmedAt: null, confirmedById: null } : becameConfirmed ? { confirmedAt: order.preparedAt ?? new Date(), confirmedById: order.preparedById ?? null } : {}),
        },
      });
      if (!r.count || linesSame) return;
      await tx.repSaleLine.deleteMany({ where: { saleId: sale.id } });
      await tx.repSaleLine.createMany({ data: plan.lines.map(l => ({ ...l, saleId: sale.id })) });
    });
    if (becameConfirmed) done++;
  }
  return done;
}

// ─── التشغيل ──────────────────────────────────────────────────────────────────

let chain = Promise.resolve();

/** واحد في كل لحظة. فشل مصدر لا يوقف غيره. */
export function reconcileRepSales() {
  chain = chain.then(async () => {
    const t0 = Date.now();
    const out = {};
    for (const [name, fn] of [['warehouse', reconcileWarehouse], ['mercato', reconcileMercato], ['office', reconcileOffice]]) {
      try { out[name] = await fn(); } catch (e) { out[name] = 0; console.error(`[rep-sale-reconcile] ${name}:`, e.message); }
    }
    const total = out.warehouse + out.mercato + out.office;
    if (total || Date.now() - t0 > 3000) console.log(`[rep-sale-reconcile] مذخر ${out.warehouse}، ميركاتو ${out.mercato}، مكتب ${out.office} — ${Date.now() - t0}ms`);
    return out;
  });
  return chain;
}
