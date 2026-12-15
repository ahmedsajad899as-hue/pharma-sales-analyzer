// ════════════════════════════════════════════════════════════════════════════
// rep-sales.peers.js — «مبيع الفريق» (طلب المستخدم 2026-12-15): المندوب يرى مجموع مبيعات
// زملائه عند مدير الشركة نفسه وفي محافظته نفسها، للتحفيز، بشكل محادثة كروب (feed) وترتيب (peers). مشاهدة فقط، وبلا صيدليات ولا فواتير.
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

const FEED_CAP = 300;

/** كل طلبية رسالة في المحادثة، الأقدم أولاً. بلا صيدلية ولا منطقة ولا مبلغ ولا فاتورة ولا ملاحظات. */
export function feedOf(sales) {
  return sales.filter(s => s.lines.length)
    .sort((a, b) => a.createdAt - b.createdAt || a.id - b.id)
    .slice(-FEED_CAP)
    .map(s => ({
      id: s.id, userId: s.createdById, at: s.createdAt, saleDate: s.saleDate, status: s.status, saleType: s.saleType,
      lines: s.lines.map(l => ({ name: l.itemName, qty: l.quantity, bonus: l.bonusQty })),
    }));
}

const SALE_SELECT = {
  id: true, createdById: true, createdAt: true, saleDate: true, status: true, saleType: true,
  lines: { select: { id: true, itemId: true, itemName: true, quantity: true, bonusQty: true, unitPrice: true }, orderBy: { id: 'asc' } },
};
const USER_SELECT = { id: true, displayName: true, username: true, linkedRep: { select: { repKind: true } } };

/** @param {{from?:string, to?:string}} q */
export async function listPeers(reqUser, q = {}) {
  const viewer = await loadViewer(reqUser);
  const saleDate = {
    ...(q.from ? { gte: new Date(`${String(q.from).slice(0, 10)}T00:00:00Z`) } : {}),
    ...(q.to ? { lte: new Date(`${String(q.to).slice(0, 10)}T23:59:59Z`) } : {}),
  };
  const where = { status: { in: ['confirmed', 'pending'] }, ...(Object.keys(saleDate).length ? { saleDate } : {}) };
  const [{ provinces, people, sales }, shorten] = await Promise.all([
    isRepRole(viewer.role) ? colleaguesOf(viewer, where) : teamOf(viewer, where),
    loadItemShortener(),
  ]);
  const named = sales.map(s => ({ ...s, lines: s.lines.map(l => ({ ...l, itemName: shorten(l.itemName) })) }));
  return { province: provinces?.join('، ') || null, isManager: !provinces, peers: summarizePeers(people, named), feed: feedOf(named) };
}

const personOf = (viewer, locations) => (u) => ({
  id: u.id, name: u.displayName || u.username, province: locations.get(u.id)?.province ?? null, side: locations.get(u.id)?.side ?? null, me: u.id === viewer.id,
});

/** المدير: فريقه كله ومن تحت تيم ليدراته، ومن سجّل ضمن نطاقه. هو نفسه يظهر فقط إن سجّل. */
async function teamOf(viewer, where) {
  // قائمة الفريق لا تضم المربوط بالتيم ليدر وحده، وزملاؤه يرونه هنا فلا يغيب عن مديره
  const under = [...await repIdsUnder(viewer.id)];
  const fetched = await prisma.repSale.findMany({
    where: { AND: [where, { OR: [await orderScopeWhere(viewer), { createdById: { in: under } }] }] }, select: SALE_SELECT,
  });
  const sales = await sharedRepRowsForViewer(viewer, fetched);
  const team = (await teamUserIds(viewer)).filter(id => id !== viewer.id);
  const ids = [...new Set([...team, ...under, ...sales.map(s => s.createdById)])];
  const [locations, users] = await Promise.all([loadRepLocations(ids), prisma.user.findMany({ where: { id: { in: ids } }, select: USER_SELECT })]);
  return { provinces: null, people: users.map(personOf(viewer, locations)), sales };
}

/** المندوب والتيم ليدر: زملاؤه عند مدرائه وفي محافظته. */
async function colleaguesOf(viewer, where) {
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

  const fetched = await prisma.repSale.findMany({ where: { ...where, createdById: { in: people.map(p => p.id) } }, select: SALE_SELECT });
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
  return { provinces: [...home], people, sales };
}
