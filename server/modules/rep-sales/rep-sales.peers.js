// ════════════════════════════════════════════════════════════════════════════
// rep-sales.peers.js — «مبيع الفريق» (طلب المستخدم 2026-12-15): المندوب يرى مجموع مبيعات
// زملائه عند مدير الشركة نفسه وفي محافظته نفسها، للتحفيز، بشكل محادثة كروب (feed) وترتيب (peers). مشاهدة فقط، وبلا مبالغ ولا فواتير في المحادثة.
// المدير يرى فريقه كله بكل المحافظات، بنفس نطاق بقية الصفحة.
// العلمي يرى العلميين والمسوق يرى المسوقين. مندوب بين شركتين يظهر منه ما يخص المدير المشترك.
// ════════════════════════════════════════════════════════════════════════════

import prisma from '../../lib/prisma.js';
import { companyManagersAbove } from '../../lib/mainItems.js';
import { isPharmacyRep } from '../../lib/pharmacyRep.js';
import { loadSharedRepScopes, visibleSharedLines } from '../../lib/provinceSeats.js';
import { loadRepLocations } from '../../lib/repLocation.js';
import { loadItemShortener } from '../../lib/shortItemName.js';
import { isFieldRole } from '../../lib/surveyDoctors.js';
import { loadViewer, orderScopeWhere, sharedRepRowsForViewer, teamUserIds } from '../rep-orders/rep-orders.service.js';

const isRepRole = (role) => isFieldRole(role) || role === 'team_leader';

const provincesOf = (loc) => String(loc?.province ?? '').split('،').map(p => p.trim()).filter(Boolean);

/** مندوبو المدير المباشرون ومن تحت تيم ليدراته. */
async function repIdsUnder(managerId) {
  const ids = new Set();
  let level = [managerId];
  for (let depth = 0; depth < 3 && level.length; depth++) {
    const links = await prisma.userManagerAssignment.findMany({
      where: { managerId: { in: level }, user: { isActive: true } },
      select: { user: { select: { id: true, role: true } } },
    });
    level = [];
    for (const { user: u } of links) {
      if (ids.has(u.id) || !isRepRole(u.role)) continue;
      ids.add(u.id);
      if (u.role === 'team_leader') level.push(u.id);
    }
  }
  return ids;
}

/**
 * مجموع كل مندوب: المؤكد وغير المؤكد وايتماته. «لم تتم» خارج الحساب.
 * @param {Array<{createdById:number, status:string, lines:Array}>} sales
 */
export function summarizePeers(people, sales) {
  const rows = new Map(people.map(p => [p.id, { ...p, count: 0, qty: 0, value: 0, pendingCount: 0, pendingQty: 0, items: new Map() }]));
  for (const s of sales) {
    const row = rows.get(s.createdById);
    if (!row || !s.lines.length || !['confirmed', 'pending'].includes(s.status)) continue;
    const qty = s.lines.reduce((t, l) => t + l.quantity, 0);
    if (s.status === 'pending') { row.pendingCount++; row.pendingQty += qty; continue; }
    row.count++; row.qty += qty;
    for (const l of s.lines) {
      row.value += l.quantity * (l.unitPrice ?? 0);
      const key = l.itemName; // الاسم المختصر يجمع نسخ الكتالوج للايتم الواحد
      const item = row.items.get(key) ?? { name: l.itemName, qty: 0 };
      item.qty += l.quantity;
      row.items.set(key, item);
    }
  }
  return [...rows.values()]
    .map(r => ({ ...r, items: [...r.items.values()].sort((a, b) => b.qty - a.qty) }))
    .sort((a, b) => b.value - a.value || b.qty - a.qty || b.pendingQty - a.pendingQty || a.name.localeCompare(b.name, 'ar'));
}

const FEED_PAGE = 60;

/** كل طلبية رسالة في المحادثة، الأقدم أولاً. بلا مبلغ ولا فاتورة ولا ملاحظات. */
export function feedOf(sales) {
  return sales.filter(s => s.lines.length)
    .sort((a, b) => a.createdAt - b.createdAt || a.id - b.id)
    .map(s => ({
      id: s.id, userId: s.createdById, at: s.createdAt, saleDate: s.saleDate, status: s.status, saleType: s.saleType,
      pharmacy: s.pharmacyName, area: s.areaName,
      lines: s.lines.map(l => ({ name: l.itemName, qty: l.quantity, bonus: l.bonusQty })),
    }));
}

const SALE_SELECT = {
  id: true, createdById: true, createdAt: true, saleDate: true, status: true, saleType: true, pharmacyName: true, areaName: true,
  lines: { select: { id: true, itemId: true, itemName: true, quantity: true, bonusQty: true, unitPrice: true }, orderBy: { id: 'asc' } },
};
const USER_SELECT = { id: true, displayName: true, username: true, linkedRep: { select: { repKind: true } } };

/**
 * feed=1: صفحة من المحادثة بلا فترة، الأحدث أو ما قبل المؤشر before (older من الرد السابق).
 * بدونها: ترتيب الفترة from/to.
 * @param {{from?:string, to?:string, feed?:string, before?:string}} q
 */
export async function listPeers(reqUser, q = {}) {
  const viewer = await loadViewer(reqUser);
  return q.feed ? feedPage(viewer, q.before) : ranking(viewer, q);
}

const ACTIVE = { status: { in: ['confirmed', 'pending'] } };

async function load(viewer, where, page = {}) {
  const [{ provinces, people, fetched, sales }, shorten] = await Promise.all([
    isRepRole(viewer.role) ? colleaguesOf(viewer, where, page) : teamOf(viewer, where, page),
    loadItemShortener(),
  ]);
  return {
    head: { province: provinces?.join('، ') || null, isManager: !provinces },
    people, fetched,
    sales: sales.map(s => ({ ...s, lines: s.lines.map(l => ({ ...l, itemName: shorten(l.itemName) })) })),
  };
}

async function feedPage(viewer, before) {
  const [ms, id] = String(before ?? '').split('_').map(Number);
  const at = new Date(ms);
  const older = before && id && !Number.isNaN(+at) ? { OR: [{ createdAt: { lt: at } }, { createdAt: at, id: { lt: id } }] } : {};
  const { head, people, fetched, sales } = await load(viewer, { AND: [ACTIVE, older] }, { orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], take: FEED_PAGE });
  // المؤشر من الصفوف قبل حجب أسطر الشركات الأخرى، وإلا توقّف التمرير عند صفحة محجوبة كلها
  const last = fetched.length === FEED_PAGE ? fetched[fetched.length - 1] : null;
  return { ...head, peers: people, feed: feedOf(sales), older: last && `${+last.createdAt}_${last.id}` };
}

async function ranking(viewer, q) {
  const saleDate = {
    ...(q.from ? { gte: new Date(`${String(q.from).slice(0, 10)}T00:00:00Z`) } : {}),
    ...(q.to ? { lte: new Date(`${String(q.to).slice(0, 10)}T23:59:59Z`) } : {}),
  };
  const { head, people, sales } = await load(viewer, { ...ACTIVE, ...(Object.keys(saleDate).length ? { saleDate } : {}) });
  return { ...head, peers: summarizePeers(people, sales) };
}

const personOf = (viewer, locations) => (u) => ({
  id: u.id, name: u.displayName || u.username, province: locations.get(u.id)?.province ?? null, side: locations.get(u.id)?.side ?? null, me: u.id === viewer.id,
});

/** المدير: فريقه كله ومن تحت تيم ليدراته، ومن سجّل ضمن نطاقه. هو نفسه يظهر فقط إن سجّل. */
async function teamOf(viewer, where, page) {
  // قائمة الفريق لا تضم المربوط بالتيم ليدر وحده، وزملاؤه يرونه هنا فلا يغيب عن مديره
  const under = [...await repIdsUnder(viewer.id)];
  const fetched = await prisma.repSale.findMany({
    where: { AND: [where, { OR: [await orderScopeWhere(viewer), { createdById: { in: under } }] }] }, select: SALE_SELECT, ...page,
  });
  const sales = await sharedRepRowsForViewer(viewer, fetched);
  const team = (await teamUserIds(viewer)).filter(id => id !== viewer.id);
  const ids = [...new Set([...team, ...under, ...sales.map(s => s.createdById)])];
  const [locations, users] = await Promise.all([loadRepLocations(ids), prisma.user.findMany({ where: { id: { in: ids } }, select: USER_SELECT })]);
  return { provinces: null, people: users.map(personOf(viewer, locations)), fetched, sales };
}

/** المندوب والتيم ليدر: زملاؤه عند مدرائه وفي محافظته. */
async function colleaguesOf(viewer, where, page) {
  const managers = await companyManagersAbove(viewer);
  const teams = await Promise.all(managers.map(async m => ({ ids: await repIdsUnder(m.id), shared: (await loadSharedRepScopes(m.id)).byUser })));

  const candidates = [...new Set([viewer.id, ...teams.flatMap(t => [...t.ids])])];
  const [locations, users] = await Promise.all([
    loadRepLocations(candidates),
    prisma.user.findMany({ where: { id: { in: candidates } }, select: USER_SELECT }),
  ]);
  const home = new Set(provincesOf(locations.get(viewer.id)));
  const marketer = isPharmacyRep(users.find(u => u.id === viewer.id)?.linkedRep);
  const people = users
    .filter(u => u.id === viewer.id || (isPharmacyRep(u.linkedRep) === marketer && provincesOf(locations.get(u.id)).some(p => home.has(p))))
    .map(personOf(viewer, locations));

  const fetched = await prisma.repSale.findMany({ where: { ...where, createdById: { in: people.map(p => p.id) } }, select: SALE_SELECT, ...page });
  const sales = fetched.map((s) => {
    if (s.createdById === viewer.id) return s;
    const ids = new Set();
    for (const t of teams) {
      if (!t.ids.has(s.createdById)) continue;
      const allowed = t.shared.get(s.createdById);
      for (const l of allowed ? visibleSharedLines(s.lines, allowed) : s.lines) ids.add(l.id);
    }
    return { ...s, lines: s.lines.filter(l => ids.has(l.id)) };
  });
  return { provinces: [...home], people, fetched, sales };
}
