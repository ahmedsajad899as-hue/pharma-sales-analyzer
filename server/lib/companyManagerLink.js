import prisma from './prisma.js';
import { PHARMACY_KIND } from './pharmacyRep.js';

/** حسابات المندوبين التي يُربط بها مدير شركتها الرئيسية تلقائياً. */
const REP_ROLES = ['scientific_rep', 'commercial_rep'];

const IS_MARKETER = { linkedRep: { is: { repKind: PHARMACY_KIND } } };

/**
 * عند الإقلاع (idempotent): فك المندوبين العلميين عن مدراء المسوقين — روابط أنشأها
 * linkPrimaryCompanyManager قبل 2026-12-16. المسوقون والعلميون لا صلة بينهم.
 */
export async function detachScientificFromMarketerManagers() {
  const rows = await prisma.userManagerAssignment.findMany({
    where: {
      manager: { role: 'company_manager', ...IS_MARKETER },
      user: { role: 'scientific_rep', linkedRep: { is: { repKind: { not: PHARMACY_KIND } } } },
    },
    select: { userId: true, managerId: true, user: { select: { username: true } }, manager: { select: { username: true } } },
  });
  if (!rows.length) return 0;
  console.log('[detachScientificFromMarketerManagers] removed', JSON.stringify(rows));
  await prisma.userManagerAssignment.deleteMany({ where: { OR: rows.map(r => ({ userId: r.userId, managerId: r.managerId })) } });
  return rows.length;
}

/** مدراء الشركة (company_manager نشطون) لشركة: من شركتهم الرئيسية هي، وإلا من لهم أي تعيين عليها. */
export async function companyManagersOf(companyId) {
  const rows = await prisma.userCompanyAssignment.findMany({
    // مدير المسوقين company_manager وكل الشركات «رئيسية» له: بلا هذا الاستثناء صار مديراً
    // لكل مندوب علمي تُحفظ شركته (12-16: رفاه مزاحم ظهر موظفاً عند مدير مسوقي المحافظات).
    where: { companyId, user: { role: 'company_manager', isActive: true, NOT: IS_MARKETER } },
    select: { userId: true, isPrimary: true },
  });
  const primary = rows.filter(r => r.isPrimary).map(r => r.userId);
  return primary.length ? primary : rows.map(r => r.userId);
}

/**
 * عند تعيين/تغيير الشركة الرئيسية لمندوب: يصير مدير تلك الشركة مديراً له
 * (UserManagerAssignment — نفس تبويب «المدراء» عند السوبر أدمن)، ويُفك رابط
 * مدراء شركات أخرى (company_manager) إن تغيّرت الرئيسية. لا يمس التيم ليدر
 * ولا موظفي المكتب. المسوقون (لاين الفارمسي) بلا شركة — خارج القاعدة.
 * @returns {Promise<number[]>} مدراء الشركة المربوطون الآن
 */
export async function linkPrimaryCompanyManager(userId) {
  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: { role: true, linkedRep: { select: { repKind: true } },
      companyAssignments: { where: { isPrimary: true }, select: { companyId: true } } },
  });
  if (!user || !REP_ROLES.includes(user.role) || user.linkedRep?.repKind === PHARMACY_KIND) return [];
  const primaryId = user.companyAssignments[0]?.companyId;
  if (!primaryId) return [];
  const managerIds = (await companyManagersOf(primaryId)).filter(id => id !== userId);

  const stale = await prisma.userManagerAssignment.findMany({
    where: { userId, managerId: { notIn: managerIds }, manager: { role: 'company_manager' } },
    select: { managerId: true },
  });
  await prisma.$transaction([
    ...(stale.length ? [prisma.userManagerAssignment.deleteMany({ where: { userId, managerId: { in: stale.map(s => s.managerId) } } })] : []),
    ...(managerIds.length ? [prisma.userManagerAssignment.createMany({ data: managerIds.map(managerId => ({ userId, managerId })), skipDuplicates: true })] : []),
  ]);
  return managerIds;
}
