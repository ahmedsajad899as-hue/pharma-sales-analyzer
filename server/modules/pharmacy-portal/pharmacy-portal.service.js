// أرشيف الصيدلية: الفواتير وأسطرها ومجاميع الايتمات والبونص. كل استعلام مقيّد بـ accountId.
import prisma from '../../lib/prisma.js';
import { AppError } from '../../middleware/errorHandler.js';
import { catalogContext, dropImage } from './pharmacy-portal.reader.js';
import { accountLinks, repsOfAccount } from './pharmacy-portal.share.js';
import { bonusState, identifyItem, invoiceDate, itemTotals, num, text } from './pharmacy-portal.logic.js';

const PAGE = 30;
const has = (o, k) => Object.prototype.hasOwnProperty.call(o ?? {}, k);

const lineView = (l, repsOf) => ({
  id: l.id, rawName: l.rawName, itemName: l.itemName, itemKey: l.itemKey, company: l.company, quantity: l.quantity, bonusQty: l.bonusQty,
  unitPrice: l.unitPrice, total: l.total, manualLinkId: l.manualLinkId, reps: repsOf(l),
  state: bonusState(l), bonusDue: l.bonusDue, bonusNote: l.bonusNote, bonusDueAt: l.bonusDueAt,
  remindedAt: l.bonusRemindedAt, deliveredAt: l.bonusDeliveredAt, receivedAt: l.bonusReceivedAt,
});
const invoiceView = (i, repsOf) => ({
  id: i.id, status: i.status, error: i.error, warehouse: i.warehouse, invoiceNumber: i.invoiceNumber, date: i.date, dateKnown: i.dateKnown,
  note: i.note, createdAt: i.createdAt, lines: i.lines.map(l => lineView(l, repsOf)),
});

/** from/to بصيغة YYYY-MM-DD؛ التواريخ محفوظة ظهراً بتوقيت UTC. */
function dateRange(q) {
  const day = (v) => (/^\d{4}-\d{2}-\d{2}$/.test(v ?? '') && !Number.isNaN(Date.parse(v)) ? new Date(`${v}T00:00:00Z`) : null);
  const from = day(q.from), to = day(q.to);
  return from || to ? { date: { ...(from && { gte: from }), ...(to && { lt: new Date(+to + 86400_000) }) } } : {};
}

export async function listInvoices(accountId, q) {
  const s = text(q.q, 80);
  const like = { contains: s ?? '', mode: 'insensitive' };
  const where = {
    accountId, ...dateRange(q),
    ...(q.itemKey ? { lines: { some: { itemKey: String(q.itemKey).slice(0, 250) } } } : {}),
    ...(s ? { OR: [{ warehouse: like }, { invoiceNumber: like }, { note: like }, { lines: { some: { OR: [{ itemName: like }, { rawName: like }, { company: like }] } } }] } : {}),
  };
  const skip = Math.max(0, parseInt(q.skip, 10) || 0);
  const [total, rows, repsOf] = await Promise.all([
    prisma.pharmacyInvoice.count({ where }),
    prisma.pharmacyInvoice.findMany({ where, include: { lines: { orderBy: { id: 'asc' } } }, orderBy: [{ date: 'desc' }, { id: 'desc' }], skip, take: PAGE }),
    repsOfAccount(accountId),
  ]);
  // نفس رقم الفاتورة من نفس المذخر بصورتين مختلفتين
  const numbers = [...new Set(rows.map(r => r.invoiceNumber).filter(Boolean))];
  const twins = numbers.length ? await prisma.pharmacyInvoice.findMany({ where: { accountId, invoiceNumber: { in: numbers } }, select: { id: true, invoiceNumber: true, warehouse: true } }) : [];
  return {
    total, pageSize: PAGE,
    invoices: rows.map(r => ({ ...invoiceView(r, repsOf), duplicate: !!r.invoiceNumber && twins.some(t => t.id !== r.id && t.invoiceNumber === r.invoiceNumber && (t.warehouse ?? '') === (r.warehouse ?? '')) })),
  };
}

const ownInvoice = async (accountId, id) => {
  const i = await prisma.pharmacyInvoice.findFirst({ where: { id, accountId }, include: { lines: { orderBy: { id: 'asc' } } } });
  if (!i) throw new AppError('الفاتورة غير موجودة.', 404);
  return i;
};
const ownLine = async (accountId, id) => {
  const l = await prisma.pharmacyInvoiceLine.findFirst({ where: { id, invoice: { accountId } } });
  if (!l) throw new AppError('السطر غير موجود.', 404);
  return l;
};

export async function getInvoice(accountId, id) {
  const [i, repsOf] = await Promise.all([ownInvoice(accountId, id), repsOfAccount(accountId)]);
  return invoiceView(i, repsOf);
}
export const invoiceImage = async (accountId, id) => (await ownInvoice(accountId, id)).imageFile;

export async function updateInvoice(accountId, id, b) {
  await ownInvoice(accountId, id);
  const data = {};
  if (has(b, 'warehouse')) data.warehouse = text(b.warehouse, 120);
  if (has(b, 'invoiceNumber')) data.invoiceNumber = text(b.invoiceNumber, 40);
  if (has(b, 'note')) data.note = text(b.note, 500);
  if (has(b, 'date')) {
    const d = invoiceDate(b.date);
    if (!d) throw new AppError('التاريخ غير صحيح.', 400);
    Object.assign(data, { date: d, dateKnown: true });
  }
  await prisma.pharmacyInvoice.update({ where: { id }, data });
}

export async function deleteInvoice(accountId, id) {
  const i = await ownInvoice(accountId, id);
  await prisma.pharmacyInvoice.delete({ where: { id } });
  await dropImage(i.imageFile);
}

async function lineData(accountId, b, old) {
  const data = {};
  if (!old || has(b, 'itemName')) {
    const name = text(b.itemName, 200);
    if (!name) throw new AppError('اكتب اسم الايتم.', 400);
    if (name !== old?.itemName) {
      const f = identifyItem(name, await catalogContext());
      Object.assign(data, { itemName: f.itemName, itemKey: f.itemKey, itemId: f.itemId, ...(f.company ? { company: f.company } : {}) });
    }
  }
  if (has(b, 'company') && !data.company) data.company = text(b.company, 120);
  for (const k of ['quantity', 'bonusQty']) {
    if (!has(b, k)) continue;
    const n = num(b[k], 1e6);
    if (n == null) throw new AppError('الكمية غير صحيحة.', 400);
    data[k] = n;
  }
  if (has(b, 'manualLinkId')) {
    const v = b.manualLinkId;
    if (v !== null && v !== 0 && !(Number.isInteger(v) && await prisma.pharmacyRepLink.findFirst({ where: { id: v, accountId, status: 'active' } }))) throw new AppError('المندوب غير مرتبط.', 400);
    data.manualLinkId = v;
  }
  return data;
}

export async function addLine(accountId, invoiceId, b) {
  const i = await ownInvoice(accountId, invoiceId);
  if (i.status === 'reading') throw new AppError('انتظر انتهاء قراءة الصورة.', 409);
  const data = await lineData(accountId, b, null);
  await prisma.$transaction([
    prisma.pharmacyInvoiceLine.create({ data: { ...data, invoiceId, rawName: text(b.itemName, 200) } }),
    prisma.pharmacyInvoice.update({ where: { id: invoiceId }, data: { status: 'ready', error: null } }),
  ]);
}
export async function updateLine(accountId, id, b) {
  const old = await ownLine(accountId, id);
  await prisma.pharmacyInvoiceLine.update({ where: { id }, data: await lineData(accountId, b, old) });
}
export async function deleteLine(accountId, id) {
  await ownLine(accountId, id);
  await prisma.pharmacyInvoiceLine.delete({ where: { id } });
}

// ── البونص ──────────────────────────────────────────────────

/** qty = 0 يلغي الطلب. */
export async function setBonus(accountId, id, b) {
  const l = await ownLine(accountId, id);
  const qty = num(b?.qty, 1e6);
  if (qty == null) throw new AppError('كمية البونص غير صحيحة.', 400);
  await prisma.pharmacyInvoiceLine.update({
    where: { id },
    data: qty === 0
      ? { bonusDue: null, bonusNote: null, bonusDueAt: null, bonusRemindedAt: null, bonusDeliveredAt: null, bonusReceivedAt: null }
      : { bonusDue: qty, bonusNote: text(b.note, 300), bonusDueAt: l.bonusDueAt ?? new Date() },
  });
}
export async function remind(accountId, id) {
  const l = await ownLine(accountId, id);
  if (!l.bonusDue || l.bonusReceivedAt) throw new AppError('لا يوجد بونص مطلوب على هذا الايتم.', 400);
  if (!(await repsOfAccount(accountId))(l).length) throw new AppError('لا يوجد مندوب مرتبط بهذا الايتم. اربطه أولاً.', 400);
  // تذكير بعد «سلّمته» يعني أن البونص لم يصل
  await prisma.pharmacyInvoiceLine.update({ where: { id }, data: { bonusRemindedAt: new Date(), bonusDeliveredAt: null } });
}
export async function setReceived(accountId, id, received) {
  const l = await ownLine(accountId, id);
  if (!l.bonusDue) throw new AppError('لا يوجد بونص مطلوب على هذا الايتم.', 400);
  await prisma.pharmacyInvoiceLine.update({ where: { id }, data: { bonusReceivedAt: received ? new Date() : null } });
}

export async function listBonuses(accountId) {
  const [rows, repsOf] = await Promise.all([
    prisma.pharmacyInvoiceLine.findMany({
      where: { invoice: { accountId }, bonusDue: { gt: 0 } }, include: { invoice: { select: { id: true, date: true, warehouse: true, invoiceNumber: true } } },
      orderBy: [{ bonusReceivedAt: { sort: 'desc', nulls: 'first' } }, { bonusDueAt: 'asc' }], take: 500,
    }),
    repsOfAccount(accountId),
  ]);
  return rows.map(l => ({ ...lineView(l, repsOf), invoice: l.invoice }));
}

export async function listItems(accountId, q) {
  const s = text(q.q, 80);
  const like = { contains: s ?? '', mode: 'insensitive' };
  const rows = await prisma.pharmacyInvoiceLine.findMany({
    where: { invoice: { accountId, ...dateRange(q) }, ...(s ? { OR: [{ itemName: like }, { rawName: like }, { company: like }] } : {}) },
    select: { itemKey: true, itemName: true, company: true, quantity: true, bonusQty: true, bonusDue: true, bonusDeliveredAt: true, bonusReceivedAt: true, invoiceId: true, invoice: { select: { date: true } } },
  });
  return itemTotals(rows.map(({ invoice, ...r }) => ({ ...r, date: invoice.date })));
}

export async function home(accountId) {
  const [invoices, due, links] = await Promise.all([
    prisma.pharmacyInvoice.count({ where: { accountId } }),
    prisma.pharmacyInvoiceLine.count({ where: { invoice: { accountId }, bonusDue: { gt: 0 }, bonusReceivedAt: null } }),
    accountLinks(accountId),
  ]);
  return { invoices, due, links };
}
