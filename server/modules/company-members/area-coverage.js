// تغطية المناطق عند تعديل مناطق مندوب: أي منطقة عند مندوب آخر من نفس التيم (تنبيه
// بلا منع)، وأي منطقة بلا مندوب. المقارنة داخل تيم مدير الشركة وحده: مندوبان من
// شركتين مختلفتين في منطقة واحدة وضع طبيعي. التيم ليدر لا يُحسب مندوباً (مناطقه مناطق تيمه).
import prisma from '../../lib/prisma.js';
import { PHARMACY_KIND } from '../../lib/pharmacyRep.js';
import { areaHolders } from '../../lib/areaCoverageRules.js';
import { canManage, companyManagerMemberIds } from './company-members.controller.js';

/** مدراء الشركات فوق هذا الحساب (أو هو نفسه إن كان مدير شركة). */
async function companyManagersOf(user) {
  if (user.role === 'company_manager') return [user.id];
  const seen = new Set([user.id]);
  const found = new Set();
  let frontier = [user.id];
  for (let depth = 0; depth < 8 && frontier.length; depth++) {
    const rows = await prisma.userManagerAssignment.findMany({
      where: { userId: { in: frontier } },
      select: { managerId: true, manager: { select: { role: true, isActive: true } } },
    });
    frontier = [];
    for (const r of rows) {
      if (seen.has(r.managerId)) continue;
      seen.add(r.managerId);
      if (r.manager.role === 'company_manager') { if (r.manager.isActive) found.add(r.managerId); }
      else frontier.push(r.managerId);
    }
  }
  return [...found];
}

/** viewer = مدير الشركة الذي يعدّل (تيمه هو)، وإلا يُؤخذ تيم مدير/مدراء الحساب المستهدف. */
export async function areaCoverage(targetUserId, viewer = null) {
  const target = await prisma.user.findUnique({
    where: { id: targetUserId },
    select: { id: true, role: true, linkedRep: { select: { repKind: true } } },
  });
  if (!target) return { known: false, isRep: false, marketer: false, holders: {} };
  const marketer = target.linkedRep?.repKind === PHARMACY_KIND;
  const isRep = target.role === 'scientific_rep';

  const managerIds = viewer?.role === 'company_manager' ? [viewer.id] : await companyManagersOf(target);
  const teams = await Promise.all(managerIds.map(id => companyManagerMemberIds({ id, role: 'company_manager' })));
  const ids = [...new Set(teams.flatMap(t => [...t.ids]))].filter(id => id !== target.id);
  // بلا مدير شركة معروف لا نعرف التيم — لا نؤشّر شيئاً بدل تأشير كل المناطق خطأً
  if (!managerIds.length) return { known: false, isRep, marketer, holders: {} };

  const [reps, areas] = await Promise.all([
    ids.length ? prisma.user.findMany({
      where: { id: { in: ids }, role: 'scientific_rep', isActive: true },
      select: { id: true, username: true, displayName: true, linkedRep: { select: { repKind: true } } },
    }) : [],
    prisma.area.findMany({ select: { id: true, name: true, parentId: true, provinceId: true, subProvinceId: true } }),
  ]);
  const peers = reps.filter(r => (r.linkedRep?.repKind === PHARMACY_KIND) === marketer);
  const where = { userId: { in: peers.map(p => p.id) } };
  const [ua, up, us] = await Promise.all([
    prisma.userAreaAssignment.findMany({ where, select: { userId: true, areaId: true } }),
    prisma.userProvinceAssignment.findMany({ where, select: { userId: true, provinceId: true } }),
    prisma.userSubProvinceAssignment.findMany({ where, select: { userId: true, subProvinceId: true } }),
  ]);
  const holders = areaHolders(areas, peers.map(p => ({
    name: p.displayName || p.username,
    areaIds: ua.filter(r => r.userId === p.id).map(r => r.areaId),
    provinceIds: up.filter(r => r.userId === p.id).map(r => r.provinceId),
    subProvinceIds: us.filter(r => r.userId === p.id).map(r => r.subProvinceId),
  })));
  return { known: true, isRep, marketer, holders };
}

/** GET /api/company-members/:userId/area-coverage */
export async function getMemberAreaCoverage(req, res, next) {
  try {
    const id = +req.params.userId;
    if (!(await canManage(req.user, id))) return res.status(403).json({ error: 'ليس لديك صلاحية الوصول لهذا المستخدم.' });
    res.json({ success: true, data: await areaCoverage(id, req.user) });
  } catch (err) { next(err); }
}

/** GET /api/sa/users/:id/area-coverage */
export async function saGetAreaCoverage(req, res, next) {
  try { res.json({ success: true, data: await areaCoverage(+req.params.id) }); } catch (err) { next(err); }
}
