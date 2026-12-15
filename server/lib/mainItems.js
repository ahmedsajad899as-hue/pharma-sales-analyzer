// ════════════════════════════════════════════════════════════════════════════
// mainItems.js — الايتمات الأساسية في نافذة «اختيار الايتمات» (طلب المستخدم 2026-12-15).
//
// مدير الشركة يختار حتى 5 ايتمات ويرتّبها (User.mainItemIds)، فتظهر أولاً عند كل مندوبيه في
// «مبيعات المندوبين» و«طلبيات المذاخر»، والبقية خلف «المزيد». مندوب بأكثر من مدير: ايتمات كلٍّ
// منهم بالتتابع. الواجهة تعرض منها ما في كتالوج المندوب وحده.
// ════════════════════════════════════════════════════════════════════════════

import prisma from './prisma.js';
import { AppError } from '../middleware/errorHandler.js';
import { isFieldRole } from './surveyDoctors.js';

export const MAX_MAIN_ITEMS = 5;
const MANAGER_ROLE = 'company_manager';
const REP_ROLES = new Set(['team_leader', 'commercial_team_leader', 'commercial_supervisor']);

/** مدراء الشركات فوق المندوب: المباشرون أو عبر التيم ليدر. */
export async function companyManagersAbove(user) {
  const seen = new Set([user.id]);
  const managers = new Map();
  let level = [user.id];
  for (let depth = 0; depth < 3 && level.length; depth++) {
    const links = await prisma.userManagerAssignment.findMany({
      where: { userId: { in: level } },
      select: { manager: { select: { id: true, role: true, isActive: true, mainItemIds: true } } },
      orderBy: { managerId: 'asc' },
    });
    level = [];
    for (const { manager: m } of links) {
      if (!m || seen.has(m.id)) continue;
      seen.add(m.id);
      if (m.role === MANAGER_ROLE) { if (m.isActive) managers.set(m.id, m); } else level.push(m.id);
    }
  }
  return [...managers.values()];
}

/** بلا مدير مباشر: مدراء مكتبه. */
async function managersForItems(user) {
  const above = await companyManagersAbove(user);
  if (above.length || !user.officeId) return above;
  return prisma.user.findMany({
    where: { role: MANAGER_ROLE, officeId: user.officeId, isActive: true },
    select: { id: true, mainItemIds: true }, orderBy: { id: 'asc' },
  });
}

/** يأخذ من كل مدير بالتتابع: الأول عند كلٍّ منهم، ثم الثاني… فلا يُدفن مدير تحت آخر. */
export function interleave(lists) {
  const out = new Set();
  for (let i = 0; lists.some(l => i < l.length); i++) for (const l of lists) if (i < l.length) out.add(l[i]);
  return [...out];
}

/** @returns {Promise<{items:{id:number,name:string}[], canEdit:boolean, max:number}>} بترتيب المدير */
export async function listMainItems(reqUser) {
  const user = await prisma.user.findUnique({ where: { id: reqUser.id }, select: { id: true, role: true, officeId: true, mainItemIds: true } });
  const canEdit = user?.role === MANAGER_ROLE;
  const ids = !user ? []
    : canEdit ? user.mainItemIds
      : isFieldRole(user.role) || REP_ROLES.has(user.role) ? interleave((await managersForItems(user)).map(m => m.mainItemIds)) : [];
  const rows = ids.length ? await prisma.item.findMany({ where: { id: { in: ids } }, select: { id: true, name: true } }) : [];
  const byId = new Map(rows.map(r => [r.id, r]));
  return { items: ids.map(id => byId.get(id)).filter(Boolean), canEdit, max: MAX_MAIN_ITEMS };
}

export async function saveMainItems(reqUser, rawIds) {
  const user = await prisma.user.findUnique({ where: { id: reqUser.id }, select: { id: true, role: true } });
  if (user?.role !== MANAGER_ROLE) throw new AppError('اختيار الايتمات الأساسية لمدير الشركة', 403);
  const ids = [...new Set((Array.isArray(rawIds) ? rawIds : []).map(Number).filter(n => Number.isInteger(n) && n > 0))];
  if (ids.length > MAX_MAIN_ITEMS) throw new AppError(`الحد ${MAX_MAIN_ITEMS} ايتمات أساسية`, 400);
  if (ids.length && await prisma.item.count({ where: { id: { in: ids } } }) !== ids.length) throw new AppError('ايتم غير موجود', 400);
  await prisma.user.update({ where: { id: user.id }, data: { mainItemIds: ids } });
  return listMainItems(reqUser);
}
