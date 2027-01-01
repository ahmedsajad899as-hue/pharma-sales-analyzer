// من يرى ماذا: سطر الفاتورة يظهر لكل مندوب مرتبط بالصيدلية الايتم من ايتماته (أو اختاره الصيدلاني
// بيده). يُحسب وقت العرض، فتغيّر ايتمات المندوب أو ربط جديد يسري على الأرشيف كله فوراً.
import prisma from '../../lib/prisma.js';
import { AppError } from '../../middleware/errorHandler.js';
import { resolveEffectiveItemIds } from '../../lib/itemScope.js';
import { normalizeItemKey } from '../../lib/itemResolver.js';
import { versionMemo } from '../../lib/versionMemo.js';
import { getManagerRoster } from '../../lib/managerRoster.js';
import { resolveSciRepItemIds } from '../scientific-reps/scientific-reps.service.js';
import { limit, newCode } from './pharmacy-portal.auth.js';
import { bonusState, lineVisibleTo, parseCode } from './pharmacy-portal.logic.js';

const HOUR = 3600_000;
export const REP_ROLES = ['scientific_rep', 'commercial_rep', 'team_leader', 'supervisor', 'commercial_team_leader', 'commercial_supervisor'];
const USER = { select: { id: true, displayName: true, username: true, phone: true, isActive: true, companyAssignments: { select: { isPrimary: true, company: { select: { name: true } } } } } };
const nameOf = (u) => u.displayName || u.username;
const companyOf = (u) => (u.companyAssignments.find(c => c.isPrimary) ?? (u.companyAssignments.length === 1 ? u.companyAssignments[0] : null))?.company.name ?? null;
const repCard = (u) => ({ name: nameOf(u), company: companyOf(u), phone: u.phone });

/** ايتمات المندوب، أو null إن لم تُحدَّد له (لا شيء تلقائياً). */
export const repScope = (userId) => versionMemo(`pharmacyPortal:scope|${userId}`, async () => {
  const u = await prisma.user.findUnique({ where: { id: userId }, select: { linkedRepId: true } });
  const ids = u?.linkedRepId ? (await resolveSciRepItemIds(u.linkedRepId)).itemIds : await resolveEffectiveItemIds(userId);
  if (!ids?.length) return null;
  const items = await prisma.item.findMany({ where: { id: { in: ids } }, select: { id: true, name: true } });
  const byKey = new Map();
  for (const i of items) { const k = normalizeItemKey(i.name); if (k && !byKey.has(k)) byKey.set(k, i); }
  const catalog = [...byKey.values()];
  return { ids: new Set(ids), keys: new Set(byKey.keys()), ctx: { catalog, catalogById: new Map(catalog.map(c => [c.id, c])), aliasMap: new Map() } };
});

// ── جهة الصيدلية ─────────────────────────────────────────────

/** دالة: سطر ← المندوبون الذين يرونه. */
export async function repsOfAccount(accountId) {
  const links = await prisma.pharmacyRepLink.findMany({ where: { accountId, status: 'active', user: { isActive: true } }, include: { user: USER } });
  const full = await Promise.all(links.map(async l => ({ id: l.id, name: nameOf(l.user), scope: await repScope(l.userId) })));
  return (line) => full.filter(l => lineVisibleTo(line, l.id, l.scope)).map(({ id, name }) => ({ id, name }));
}

export async function accountLinks(accountId) {
  const links = await prisma.pharmacyRepLink.findMany({ where: { accountId, status: { in: ['active', 'pending'] } }, include: { user: USER }, orderBy: { id: 'desc' } });
  return Promise.all(links.filter(l => l.user.isActive).map(async l => ({
    id: l.id, status: l.status, shareImage: l.shareImage, ...repCard(l.user), hasItems: !!await repScope(l.userId),
  })));
}

async function repByCode(accountId, raw) {
  if (!limit(`code:p${accountId}`, 40, HOUR)) throw new AppError('محاولات كثيرة، حاول بعد ساعة.', 429);
  const code = parseCode(raw);
  const row = code ? await prisma.pharmacyRepCode.findUnique({ where: { code }, include: { user: USER } }) : null;
  if (!row?.user.isActive) throw new AppError('لا يوجد مندوب بهذا الرقم.', 404);
  return row.user;
}
export const previewRep = async (accountId, code) => repCard(await repByCode(accountId, code));

/** الصيدلاني أدخل رقم المندوب = موافقته، فالربط فعّال مباشرة. */
export async function linkRep(accountId, code, shareImage) {
  const u = await repByCode(accountId, code);
  const data = { status: 'active', acceptedAt: new Date(), shareImage: shareImage !== false };
  await prisma.pharmacyRepLink.upsert({ where: { accountId_userId: { accountId, userId: u.id } }, update: data, create: { accountId, userId: u.id, ...data } });
}

const ownLink = async (accountId, id) => {
  const l = await prisma.pharmacyRepLink.findFirst({ where: { id, accountId } });
  if (!l) throw new AppError('الربط غير موجود.', 404);
  return l;
};
export async function updateLink(accountId, id, body) {
  const l = await ownLink(accountId, id);
  const data = {};
  if (typeof body?.shareImage === 'boolean') data.shareImage = body.shareImage;
  if (body?.accept === true && l.status === 'pending') Object.assign(data, { status: 'active', acceptedAt: new Date() });
  await prisma.pharmacyRepLink.update({ where: { id }, data });
}
/** يبقى الصف «مرفوضاً» كي لا يعيد المندوب الطلب؛ الصيدلاني يستطيع ربطه برقمه متى شاء. */
export async function removeLink(accountId, id) {
  await ownLink(accountId, id);
  await prisma.$transaction([
    prisma.pharmacyInvoiceLine.updateMany({ where: { manualLinkId: id, invoice: { accountId } }, data: { manualLinkId: null } }),
    prisma.pharmacyRepLink.update({ where: { id }, data: { status: 'rejected' } }),
  ]);
}

// ── جهة المندوب ومديره ──────────────────────────────────────

export async function myCode(userId) {
  const row = await prisma.pharmacyRepCode.findUnique({ where: { userId } });
  if (row) return row.code;
  const code = await newCode(c => prisma.pharmacyRepCode.findUnique({ where: { code: c }, select: { userId: true } }));
  // فتح الصفحة مرتين معاً: من سبق يبقى رقمه
  return (await prisma.pharmacyRepCode.upsert({ where: { userId }, update: {}, create: { userId, code } })).code;
}

export async function requestLink(userId, raw) {
  if (!limit(`code:u${userId}`, 40, HOUR)) throw new AppError('محاولات كثيرة، حاول بعد ساعة.', 429);
  const code = parseCode(raw);
  const a = code ? await prisma.pharmacyAccount.findUnique({ where: { code } }) : null;
  if (!a?.isActive) throw new AppError('لا توجد صيدلية بهذا الرقم.', 404);
  const key = { accountId: a.id, userId };
  const old = await prisma.pharmacyRepLink.findUnique({ where: { accountId_userId: key } });
  if (old?.status === 'active') throw new AppError(`أنت مرتبط بصيدلية ${a.name}.`, 409);
  if (old?.status === 'rejected') throw new AppError('ألغت الصيدلية الربط. أعطِ صاحبها رقمك ليربطك بنفسه.', 403);
  if (!old) await prisma.pharmacyRepLink.create({ data: key });
  return { name: a.name };
}

export async function cancelLink(userId, id) {
  const l = await prisma.pharmacyRepLink.findFirst({ where: { id, userId, status: { in: ['active', 'pending'] } } });
  if (!l) throw new AppError('الربط غير موجود.', 404);
  await prisma.$transaction([
    prisma.pharmacyInvoiceLine.updateMany({ where: { manualLinkId: id, invoice: { accountId: l.accountId } }, data: { manualLinkId: null } }),
    prisma.pharmacyRepLink.delete({ where: { id } }),
  ]);
}

/** روابط من يفتح الصفحة: هو، ومن تحته إن كان مديراً. */
async function visibleLinks(user, extra = {}) {
  const roster = await getManagerRoster(user, { includeTeamLead: true });
  return prisma.pharmacyRepLink.findMany({
    where: { userId: { in: [...new Set([user.id, ...roster.reps.map(r => r.userId)])] }, account: { isActive: true }, ...extra },
    include: { user: USER, account: { select: { id: true, name: true, phone: true, province: true, area: true } } }, orderBy: { id: 'desc' },
  });
}

export async function repOverview(user, days) {
  const links = await visibleLinks(user, { status: { in: ['active', 'pending'] } });
  const active = links.filter(l => l.status === 'active');
  const since = new Date(Date.now() - days * 24 * HOUR);
  const invoices = active.length ? await prisma.pharmacyInvoice.findMany({
    where: {
      accountId: { in: [...new Set(active.map(l => l.accountId))] }, status: { not: 'reading' },
      OR: [{ date: { gte: since } }, { lines: { some: { bonusDue: { gt: 0 }, bonusReceivedAt: null } } }], // البونص المفتوح يبقى مهما قدم
    },
    include: { lines: { orderBy: { id: 'asc' } } }, orderBy: [{ date: 'desc' }, { id: 'desc' }], take: 1000,
  }) : [];
  const scopes = new Map(await Promise.all([...new Set(active.map(l => l.userId))].map(async id => [id, await repScope(id)])));
  const out = [];
  for (const inv of invoices) {
    for (const link of active) {
      if (link.accountId !== inv.accountId) continue;
      const lines = inv.lines.filter(l => lineVisibleTo(l, link.id, scopes.get(link.userId)));
      if (!lines.length) continue;
      out.push({
        id: inv.id, linkId: link.id, pharmacy: link.account.name, phone: link.account.phone, place: [link.account.province, link.account.area].filter(Boolean).join(' / '),
        rep: nameOf(link.user), mine: link.userId === user.id, date: inv.date, warehouse: inv.warehouse, invoiceNumber: inv.invoiceNumber, hasImage: link.shareImage,
        lines: lines.map(l => ({
          id: l.id, itemName: l.itemName, quantity: l.quantity, bonusQty: l.bonusQty, state: bonusState(l), bonusDue: l.bonusDue, bonusNote: l.bonusNote,
          bonusDueAt: l.bonusDueAt, remindedAt: l.bonusRemindedAt, deliveredAt: l.bonusDeliveredAt, receivedAt: l.bonusReceivedAt,
        })),
      });
    }
  }
  return {
    links: links.map(l => ({ id: l.id, status: l.status, mine: l.userId === user.id, rep: nameOf(l.user), pharmacy: l.account.name, phone: l.account.phone, place: [l.account.province, l.account.area].filter(Boolean).join(' / ') })),
    invoices: out, hasItems: !!await repScope(user.id),
  };
}

export async function repImage(user, invoiceId) {
  const inv = await prisma.pharmacyInvoice.findUnique({ where: { id: invoiceId }, include: { lines: true } });
  const links = inv ? await visibleLinks(user, { accountId: inv.accountId, status: 'active', shareImage: true }) : [];
  for (const l of links) {
    const scope = await repScope(l.userId);
    if (inv.lines.some(x => lineVisibleTo(x, l.id, scope))) return inv.imageFile;
  }
  throw new AppError('الصورة غير متاحة.', 404);
}

/** المندوب يؤشر أنه سلّم البونص؛ الإغلاق بيد الصيدلاني. */
export async function markDelivered(userId, lineId, delivered) {
  const line = await prisma.pharmacyInvoiceLine.findUnique({ where: { id: lineId }, include: { invoice: { select: { accountId: true } } } });
  const link = line && await prisma.pharmacyRepLink.findFirst({ where: { accountId: line.invoice.accountId, userId, status: 'active', account: { isActive: true } } });
  if (!link || !lineVisibleTo(line, link.id, await repScope(userId))) throw new AppError('السطر غير موجود.', 404);
  if (!line.bonusDue || line.bonusReceivedAt) throw new AppError('لا يوجد بونص مطلوب على هذا الايتم.', 400);
  await prisma.pharmacyInvoiceLine.update({ where: { id: lineId }, data: { bonusDeliveredAt: delivered ? new Date() : null } });
}
