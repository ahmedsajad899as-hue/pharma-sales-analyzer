// ════════════════════════════════════════════════════════════════════════════
// officeScope.js — تعيين شركات تلقائي للأدوار المكتبية (office_manager/office_hr/
// office_employee). هذه الأدوار تخدم المكتب كله لا شركة بعينها، فيجب أن تتفاعل
// مع كل بيانات المكتب — بلا اختيار يدوي، وبلا حاجة لتحديثه كل مرة تُضاف شركة جديدة.
// ════════════════════════════════════════════════════════════════════════════

import prisma from './prisma.js';

export const OFFICE_SCOPED_ROLES = new Set(['office_manager', 'office_hr', 'office_employee']);

export function isOfficeScopedRole(role) {
  return OFFICE_SCOPED_ROLES.has(role);
}

/**
 * مدير المنتج يُعامَل كالأدوار المكتبية في «فريق المدير» (تحليل الكولات وما يشاركه):
 * يرى مندوبي كل شركات مكتبه، لا مرؤوسيه المُعيَّنين فقط. شركاته تبقى يدوية
 * (لا يُعاد تعيينها تلقائياً كالأدوار المكتبية)، فيُوسَّع نطاقه عند القراءة فقط.
 */
export function isOfficeWideRosterRole(role) {
  return OFFICE_SCOPED_ROLES.has(role) || role === 'product_manager';
}

/** شركات النطاق لدور مكتبي/مدير منتج: تعييناته ∪ (لمدير المنتج) كل شركات مكتبه. */
export async function getRosterCompanyIds(user) {
  const mine = await prisma.userCompanyAssignment.findMany({
    where: { userId: user.id },
    select: { companyId: true },
  });
  const ids = new Set(mine.map(c => c.companyId));
  if (user.role === 'product_manager') {
    const u = await prisma.user.findUnique({ where: { id: user.id }, select: { officeId: true } });
    if (u?.officeId) {
      const all = await prisma.scientificCompany.findMany({ where: { officeId: u.officeId }, select: { id: true } });
      for (const c of all) ids.add(c.id);
    }
  }
  return [...ids];
}

/**
 * يستبدل UserCompanyAssignment الخاص بمستخدم بكل شركات مكتبه الحالية (isPrimary
 * للجميع — نفس اصطلاح مدير المكتب في setUserCompanies: لا فرق بين رئيسية
 * وثانوية لهذه الأدوار، كل شركات المكتب تابعة له بالتساوي).
 * @returns {Promise<number[]>} معرّفات الشركات المُعيَّنة فعلاً
 */
export async function syncOfficeScopedCompanies(userId, officeId) {
  // بلا مكتب: لا نمسح شيئاً — المسح هنا كان يُفرغ شركات موظف المكتب كلها عند أي
  // حفظ من السوبر أدمن لحساب حقل مكتبه فارغ، فتختفي قائمة «المستخدمين» عنده.
  if (!officeId) {
    const keep = await prisma.userCompanyAssignment.findMany({ where: { userId }, select: { companyId: true } });
    return keep.map(c => c.companyId);
  }
  const companies = await prisma.scientificCompany.findMany({ where: { officeId }, select: { id: true } });
  const ids = companies.map(c => c.id);

  await prisma.$transaction([
    prisma.userCompanyAssignment.deleteMany({ where: { userId } }),
    ...(ids.length ? [prisma.userCompanyAssignment.createMany({
      data: ids.map(companyId => ({ userId, companyId, isPrimary: true })),
      skipDuplicates: true,
    })] : []),
  ]);

  return ids;
}

/**
 * عند إنشاء شركة جديدة داخل مكتب: كل مستخدمي المكتب بالأدوار المكتبية يحصلون
 * عليها فوراً بلا انتظار تعديل يدوي.
 */
export async function syncOfficeScopedUsersForOffice(officeId) {
  if (!officeId) return;
  const users = await prisma.user.findMany({
    where: { officeId, role: { in: [...OFFICE_SCOPED_ROLES] } },
    select: { id: true },
  });
  for (const u of users) await syncOfficeScopedCompanies(u.id, officeId);
}

/**
 * ايتم كتالوج جديد (أو ايتم مؤقت رُقّي للكتالوج) يُحدَّد تلقائياً لحسابات إدارة
 * المكتب التي لديها قائمة ايتمات مختارة — فيظهر عندهم مع بياناته فوراً، ويبقى
 * بإمكان السوبر أدمن إلغاؤه يدوياً بعدها. الحساب بلا اختيار (= كل الايتمات) لا
 * يحتاج شيئاً. يشمل: الأدوار المكتبية في مكتب الشركة + مدير المنتج المعيَّن لها.
 * لا يرمي أبداً — فشل هنا لا يجب أن يُسقط إنشاء الايتم.
 * @param {number[]} itemIds
 */
export async function autoAssignNewCatalogItems(itemIds) {
  try {
    const ids = [...new Set((itemIds || []).filter(Number.isInteger))];
    if (!ids.length) return;
    const items = await prisma.item.findMany({
      where:  { id: { in: ids }, isTemp: false, scientificCompanyId: { not: null } },
      select: { id: true, scientificCompanyId: true, scientificCompany: { select: { officeId: true } } },
    });
    if (!items.length) return;
    const companyIds = [...new Set(items.map(i => i.scientificCompanyId))];
    const officeIds  = [...new Set(items.map(i => i.scientificCompany?.officeId).filter(Boolean))];

    const users = await prisma.user.findMany({
      where: {
        itemAssignments: { some: {} },
        OR: [
          ...(officeIds.length ? [{ role: { in: [...OFFICE_SCOPED_ROLES] }, officeId: { in: officeIds } }] : []),
          { role: 'product_manager', companyAssignments: { some: { companyId: { in: companyIds } } } },
        ],
      },
      select: { id: true, role: true, officeId: true, companyAssignments: { select: { companyId: true } } },
    });

    for (const u of users) {
      const mine = OFFICE_SCOPED_ROLES.has(u.role)
        ? items.filter(i => i.scientificCompany?.officeId === u.officeId)
        : items.filter(i => u.companyAssignments.some(c => c.companyId === i.scientificCompanyId));
      if (!mine.length) continue;
      await prisma.userItemAssignment.createMany({
        data: mine.map(i => ({ userId: u.id, itemId: i.id })),
        skipDuplicates: true,
      });
    }
  } catch (e) {
    console.warn('[autoAssignNewCatalogItems] failed (non-fatal):', e.message);
  }
}
