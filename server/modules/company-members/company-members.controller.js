import prisma from '../../lib/prisma.js';
import { forgetAccount } from '../../middleware/authMiddleware.js';
import { loginNameForRename } from '../../lib/loginName.js';
import { recordRepRename, setUserSalesStart, syncRepRecordName } from '../../lib/repPeriods.js';
import { normalizeAreaName } from '../../lib/itemResolver.js';
import { provinceMemberUserIds, provinceIdsByMember, provinceLeaderIds } from '../../lib/provinceScope.js';
import { provinceByAreaName } from '../../lib/repLocation.js';
import {
  resolveEffectiveAreas, resolveEffectiveAreaIds, userHasAllAreas, saveUserAreaAssignments,
} from '../../lib/areaScope.js';
import { syncOfficeScopedCompanies } from '../../lib/officeScope.js';
import { loadSeatManagers } from '../../lib/provinceSeats.js';
import { PHARMACY_KIND } from '../../lib/pharmacyRep.js';
import { managesProvinceMarketersPosition } from '../../lib/marketersManagerScope.js';
import { pickExternalIdentity, pickExternalShown, applyExternalIdentity, dofiedIdConflict } from '../../lib/externalRepIdentity.js';
import { invalidateQuickLoginCache } from '../auth/quickLogin.js';
import { membersUsage } from '../app-usage/app-usage.service.js';
import { repTeamCompany } from '../province-teams/province-teams.rules.js';
import { syncTeamsWithManagers } from '../province-teams/province-teams.service.js';

/** أدوار تشرف على شركات مكتبها كلها (رئيسية وثانوية بالتساوي)، لا على شركتها الرئيسية فقط. */
const OFFICE_WIDE_ROLES = new Set(['office_manager', 'office_hr', 'office_employee']);
/** أدوار ترى القائمة فقط بلا تعديل (مناطق/اسم/تفعيل). موظف المكتب صار يعدّل (2026-11-15). */
const READ_ONLY_ROLES = new Set([]);
/** حسابات بمستوى المكتب أو أعلى — لا يعدّلها موظف المكتب (يعدّل المندوبين والمدراء فقط). */
const OFFICE_LEVEL_ROLES = new Set(['office_manager', 'office_hr', 'office_employee', 'admin', 'super_admin']);
const isOfficeWide = role => OFFICE_WIDE_ROLES.has(role);

/** Helper: get the PRIMARY company IDs of the requesting manager.
 *  التيم يُبنى على أساس الشركة الرئيسية؛ إن لم تُحدَّد رئيسية بعد نرجع كل الشركات (سلوك قديم آمن).
 *  استثناء: مدير المكتب / HR لا فرق عندهما بين رئيسية وثانوية — كل شركاتهما تابعة لهما بالتساوي. */
async function getManagerCompanyIds(userId, role) {
  const assignments = await prisma.userCompanyAssignment.findMany({
    where: { userId },
    select: { companyId: true, isPrimary: true },
  });
  if (isOfficeWide(role)) {
    // الأدوار المكتبية = كل شركات مكتبها، تُقرأ من المكتب مباشرة لا من التعيينات
    // وحدها (قد تُفرَغ التعيينات فتختفي القائمة كلها). ونُصلح التعيينات إن نقصت.
    const ids = new Set(assignments.map(a => a.companyId));
    const u = await prisma.user.findUnique({ where: { id: userId }, select: { officeId: true } });
    if (u?.officeId) {
      const office = await prisma.scientificCompany.findMany({ where: { officeId: u.officeId }, select: { id: true } });
      const missing = office.some(c => !ids.has(c.id));
      for (const c of office) ids.add(c.id);
      if (missing) await syncOfficeScopedCompanies(userId, u.officeId).catch(() => {});
    }
    return [...ids];
  }
  const primary = assignments.filter(a => a.isPrimary).map(a => a.companyId);
  return primary.length ? primary : assignments.map(a => a.companyId);
}

/** Helper: verify a target user's company (PRIMARY, or any company for an office-wide role) is one of the manager's companies */
async function verifyInSameCompany(managerCompanyIds, targetUserId, officeWide = false) {
  if (managerCompanyIds.length === 0) return false;
  const match = await prisma.userCompanyAssignment.findFirst({
    where: officeWide
      ? { userId: targetUserId, companyId: { in: managerCompanyIds } }
      : { userId: targetUserId, companyId: { in: managerCompanyIds }, isPrimary: true },
  });
  return match !== null;
}

/**
 * مدير الشركة يرى فقط من تحته في التسلسل الإداري (UserManagerAssignment) —
 * مباشرةً أو عبر تيم ليدر/مشرف تحته — لا كل من شركته الرئيسية شركتُه (كان
 * يُظهر مدير المكتب وموظفي الشركات الأخرى المرتبطين بالشركة).
 */
async function hierarchySubordinateIds(managerId) {
  const seen = new Set();
  let frontier = [managerId];
  for (let depth = 0; depth < 8 && frontier.length; depth++) {
    const rows = await prisma.userManagerAssignment.findMany({
      where:  { managerId: { in: frontier } },
      select: { userId: true },
    });
    frontier = [];
    for (const r of rows) {
      if (r.userId === managerId || seen.has(r.userId)) continue;
      seen.add(r.userId);
      frontier.push(r.userId);
    }
  }
  return seen;
}

/** أدوار التيم ليدر التي يختار منها مدير الشركة للمندوب. */
const TEAM_LEAD_ROLES = ['team_leader', 'supervisor', 'commercial_team_leader', 'commercial_supervisor'];

/**
 * مندوبون بلا تيم ليدر: شركتهم الرئيسية = شركة مدير الشركة، ولا تيم ليدر/مشرف
 * بين مدرائهم. يراهم مدير الشركة ليعيّن لهم تيم ليدر.
 */
async function unassignedCompanyRepIds(manager) {
  const companyIds = await getManagerCompanyIds(manager.id, manager.role);
  if (!companyIds.length) return new Set();
  const reps = await prisma.user.findMany({
    where: {
      id: { not: manager.id },
      role: { in: ['scientific_rep', 'commercial_rep'] },
      companyAssignments: { some: { companyId: { in: companyIds }, isPrimary: true } },
      // المسوقون (لاين الفارمسي) لا شركة لهم — خارج هذه القائمة
      NOT: { linkedRep: { repKind: PHARMACY_KIND } },
    },
    select: { id: true, managersOfUser: { select: { manager: { select: { role: true } } } } },
  });
  return new Set(reps
    // بلا تيم ليدر = بانتظار التعيين (مدير الشركة نفسه يُربط تلقائياً بشركته الرئيسية — لا يكفي)
    .filter(r => !r.managersOfUser.some(x => TEAM_LEAD_ROLES.includes(x.manager.role)))
    .map(r => r.id));
}

/**
 * من يراهم مدير الشركة في «المستخدمين» ويعدّلهم: تابعوه + مندوبو شركته بلا تيم ليدر.
 * «مدير المسوقين» (company_manager بسجل repKind='pharmacy') يرى المسوقين وحدهم: لا مندوب
 * علمي ولا تيم ليدر علمي، ولو كان مربوطاً به أو شركته الرئيسية من شركاته (طلب 2026-12-16).
 */
export async function companyManagerMemberIds(manager) {
  const [me, subs] = await Promise.all([
    prisma.user.findUnique({ where: { id: manager.id }, select: { linkedRep: { select: { repKind: true } } } }),
    hierarchySubordinateIds(manager.id),
  ]);
  if (me?.linkedRep?.repKind !== PHARMACY_KIND) {
    const unassigned = await unassignedCompanyRepIds(manager);
    return { ids: new Set([...subs, ...unassigned]), unassigned };
  }
  const rows = await prisma.user.findMany({
    where: { id: { in: [...subs] } },
    select: { id: true, role: true, linkedRep: { select: { repKind: true } } },
  });
  const ids = new Set(rows
    .filter(u => !['scientific_rep', 'team_leader'].includes(u.role) || u.linkedRep?.repKind === PHARMACY_KIND)
    .map(u => u.id));
  return { ids, unassigned: new Set() };
}

/**
 * هل يربط هذا الحساب المندوبَ بدوفايد/ميركاتو (رقم واسم)؟ طلب 2026-12-23: موظفو المكتب، ومدير
 * الشركة والتيم ليدر لمندوبيهم فقط. التيم ليدر: تابعوه المباشرون + مندوبو فريق محافظته + نفسه
 * (canManage يعطيه الشركة كلها — أوسع مما يحتاج الربط).
 */
export async function canLinkRepIdentity(user, targetUserId) {
  if (!user?.id || !targetUserId) return false;
  if (['office_manager', 'office_hr', 'office_employee', 'admin', 'super_admin'].includes(user.role)) return true;
  if (user.role === 'company_manager') return targetUserId === user.id || canManage(user, targetUserId);
  if (user.role !== 'team_leader') return false;
  if (targetUserId === user.id) return true;
  const [sub, province] = await Promise.all([
    prisma.userManagerAssignment.findFirst({ where: { managerId: user.id, userId: targetUserId }, select: { userId: true } }),
    prisma.provinceRepAssignment.findFirst({ where: { repUserId: targetUserId, isActive: true, team: { isActive: true, leaderUserId: user.id } }, select: { id: true } }),
  ]);
  return !!(sub || province);
}

/**
 * مندوبو التيم ليدر في صفحة «المستخدمين» (عرض فقط): تابعوه المباشرون + مندوبو فريق محافظته.
 * المسوقون عند قائد المسوقين وحده، والعلميون عند التيم ليدر العلمي وحده.
 */
export async function teamLeaderMemberIds(userId) {
  const [me, subs, province] = await Promise.all([
    prisma.user.findUnique({ where: { id: userId }, select: { linkedRep: { select: { repKind: true } } } }),
    prisma.userManagerAssignment.findMany({ where: { managerId: userId }, select: { userId: true } }),
    prisma.provinceRepAssignment.findMany({
      where: { isActive: true, team: { isActive: true, leaderUserId: userId } }, select: { repUserId: true },
    }),
  ]);
  const ids = [...new Set([...subs.map(r => r.userId), ...province.map(r => r.repUserId)])].filter(id => id !== userId);
  if (!ids.length) return [];
  const rows = await prisma.user.findMany({
    where: { id: { in: ids }, role: { in: ['scientific_rep', 'commercial_rep'] } },
    select: { id: true, linkedRep: { select: { repKind: true } } },
  });
  const marketers = me?.linkedRep?.repKind === PHARMACY_KIND;
  return rows.filter(u => (u.linkedRep?.repKind === PHARMACY_KIND) === marketers).map(u => u.id);
}

export async function canManage(manager, targetUserId) {
  if (!targetUserId || targetUserId === manager.id) return false;
  if (READ_ONLY_ROLES.has(manager.role)) return false;
  if (manager.role === 'office_employee') {
    const target = await prisma.user.findUnique({ where: { id: targetUserId }, select: { role: true } });
    if (!target || OFFICE_LEVEL_ROLES.has(target.role)) return false;
  }
  if (manager.role === 'company_manager') {
    return (await companyManagerMemberIds(manager)).ids.has(targetUserId);
  }
  const companyIds = await getManagerCompanyIds(manager.id, manager.role);
  return verifyInSameCompany(companyIds, targetUserId, isOfficeWide(manager.role));
}

/** صفوف Area بلا تكرار اسم (نفس الاسم بعد التطبيع = منطقة واحدة) للعرض. */
function dedupeByName(areas) {
  const seen = new Map();
  for (const a of areas) {
    const k = normalizeAreaName(a.name);
    if (!seen.has(k)) seen.set(k, a);
  }
  return [...seen.values()].sort((a, b) => a.name.localeCompare(b.name, 'ar'));
}

const withProvince = (areas, provMap) =>
  areas.map(a => {
    const p = provMap.get(normalizeAreaName(a.name));
    return {
      ...a,
      province: p?.province ?? null,
      subProvince: p?.subProvince ?? null,
      subProvinceOrder: p?.subProvinceOrder ?? null,
    };
  });

// ════════════════════════════════════════════════════════════════════════════
// تعديل المدير لمناطق مندوبه
// ────────────────────────────────────────────────────────────────────────────
// قبل هذا كانت هذه المسارات تمسح UserAreaAssignment وتكتب اختيار المدير كما هو:
// (أ) تحذف مناطق أعطاها السوبر أدمن للمندوب خارج نطاق هذا المدير؛ (ب) لا تُزامن
// ScientificRepArea فيبقى تقرير المندوب العلمي على المناطق القديمة؛ (ج) تعرض كل
// صفوف Area بلا قيد. الآن:
//   • الخيارات = مناطق المدير نفسه فقط (بالاسم المطبَّع — Area لكل حساب صفّه)،
//     ممثَّلة بالصف القانوني (أقدم id للاسم) — نفس الصف الذي يختاره السوبر أدمن.
//   • الحفظ يدمج: مناطق المندوب خارج نطاق المدير تبقى كما هي، وداخله تُستبدل.
//   • الكتابة عبر saveUserAreaAssignments — نفس مسار السوبر أدمن حرفياً، فيرى
//     الجميع (والسوبر أدمن) التعديل فوراً، ولا تُنشأ منطقة جديدة أبداً.
// ════════════════════════════════════════════════════════════════════════════

/** نطاق المدير: { all: bool, names: Set<norm>|null }
 *  أدوار المكتب (مدير/HR/موظف) تشرف على كل شركات المكتب بغداد والمحافظات ⇒ كل المناطق. */
export async function managerScope(manager) {
  if (isOfficeWide(manager.role)) return { all: true, names: null };
  const managerId = manager.id;
  if (await userHasAllAreas(managerId)) return { all: true, names: null };
  const areas = await resolveEffectiveAreas(managerId);
  return { all: false, names: new Set(areas.map(a => normalizeAreaName(a.name))) };
}

const inScope = (scope, name) => scope.all || scope.names.has(normalizeAreaName(name));

/** المنطقة القانونية لكل اسم داخل النطاق (أقدم id) — خيارات القائمة. */
async function scopeOptions(scope) {
  const rows = await prisma.area.findMany({ select: { id: true, name: true, parentId: true }, orderBy: { id: 'asc' } });
  return dedupeByName(rows.filter(a => inScope(scope, a.name)));
}

async function buildAreaState(manager, targetUserId) {
  const scope = await managerScope(manager);
  const [options, explicit, effectiveIds, provMap] = await Promise.all([
    scopeOptions(scope),
    prisma.userAreaAssignment.findMany({
      where:  { userId: targetUserId },
      select: { area: { select: { id: true, name: true } } },
    }),
    resolveEffectiveAreaIds(targetUserId, { includeRepAreas: false }),
    provinceByAreaName(),
  ]);
  const explicitAreas = explicit.map(e => e.area);
  const explicitIdSet = new Set(explicitAreas.map(a => a.id));
  const optionByNorm  = new Map(options.map(o => [normalizeAreaName(o.name), o.id]));

  const assigned = new Set();
  const locked = new Map(); // norm -> { name, reason }
  for (const a of explicitAreas) {
    const id = optionByNorm.get(normalizeAreaName(a.name));
    if (id) assigned.add(id);
    else locked.set(normalizeAreaName(a.name), { name: a.name, reason: 'outside' });
  }
  // مناطق داخلة عبر تعيين محافظة/قسم من السوبر أدمن: ما يقع منها داخل نطاق المدير
  // يظهر محدَّداً وقابلاً للتعديل (كان مقفلاً — فتيم ليدر معيَّن على محافظة كاملة
  // لا يمكن تعديل أي منطقة له)؛ ما يقع خارج نطاقه يبقى للعلم فقط.
  // إلغاء أي منها يُحوِّل تعيين المحافظة إلى مناطق صريحة عند الحفظ (applyManagerAreas).
  const provinceAreaIds = new Set();
  const derivedIds = effectiveIds.filter(id => !explicitIdSet.has(id));
  if (derivedIds.length) {
    const derived = await prisma.area.findMany({ where: { id: { in: derivedIds } }, select: { name: true } });
    for (const a of derived) {
      const k = normalizeAreaName(a.name);
      const id = optionByNorm.get(k);
      if (id) {
        if (!assigned.has(id)) provinceAreaIds.add(id);
        assigned.add(id);
        continue;
      }
      if (!locked.has(k)) locked.set(k, { name: a.name, reason: 'province' });
    }
  }

  return {
    allAreas: withProvince(options, provMap),
    assignedAreaIds: [...assigned],
    provinceAreaIds: [...provinceAreaIds],
    lockedAreas: [...locked.values()].sort((a, b) => a.name.localeCompare(b.name, 'ar')),
    scopeIsEmpty: !scope.all && scope.names.size === 0,
  };
}

function httpError(status, message) {
  const err = new Error(message);
  err.status = status;
  return err;
}

async function applyManagerAreas(manager, targetUserId, areaIds) {
  const scope = await managerScope(manager);
  const requested = [...new Set(areaIds.map(Number).filter(Number.isInteger))];
  const requestedRows = requested.length
    ? await prisma.area.findMany({ where: { id: { in: requested } }, select: { id: true, name: true } })
    : [];
  if (requestedRows.length !== requested.length) {
    throw httpError(400, 'بعض المناطق المحددة لم تعد موجودة — حدّث الصفحة وحاول مرة أخرى.');
  }
  const outside = requestedRows.filter(a => !inScope(scope, a.name));
  if (outside.length) {
    throw httpError(400, `مناطق خارج نطاقك: ${outside.map(a => a.name).join('، ')}`);
  }

  if (await userHasAllAreas(targetUserId)) {
    throw httpError(409, 'مناطق هذا الحساب مُدارة تلقائياً («كل المناطق») — تُعدَّل من السوبر أدمن فقط.');
  }

  const before = (await prisma.userAreaAssignment.findMany({
    where:  { userId: targetUserId },
    select: { area: { select: { id: true, name: true } } },
  })).map(b => b.area);
  // ما أعطاه السوبر أدمن (أو مدير آخر) خارج نطاق هذا المدير يبقى كما هو.
  const preserved = before.filter(a => !inScope(scope, a.name));

  // المناطق الآتية من تعيين محافظة/قسم (لا من صفوف صريحة).
  const explicitIdSet = new Set(before.map(a => a.id));
  const derivedIdList = (await resolveEffectiveAreaIds(targetUserId, { includeRepAreas: false }))
    .filter(id => !explicitIdSet.has(id));
  const derivedRows = derivedIdList.length
    ? await prisma.area.findMany({ where: { id: { in: derivedIdList } }, select: { id: true, name: true } })
    : [];
  const requestedNorms = new Set(requestedRows.map(a => normalizeAreaName(a.name)));
  const droppedDerived = derivedRows.filter(a => inScope(scope, a.name) && !requestedNorms.has(normalizeAreaName(a.name)));

  let provinceMaterialized = false;
  if (droppedDerived.length === 0) {
    // لم يُلغَ شيء من مناطق المحافظة ⇒ تعيين المحافظة يبقى كما هو (يصل المندوبَ
    // تلقائياً أي منطقة تُضاف لها لاحقاً)، ولا تُكرَّر مناطقه كصفوف صريحة.
    const derivedNorms = new Set(derivedRows.map(a => normalizeAreaName(a.name)));
    const extra = requestedRows.filter(a => !derivedNorms.has(normalizeAreaName(a.name))).map(a => a.id);
    await saveUserAreaAssignments(targetUserId, [...preserved.map(a => a.id), ...extra]);
  } else {
    // إلغاء منطقة من محافظة مُعيَّنة كاملةً لا يتم إلا بتحويل التعيين إلى مناطق
    // صريحة: كل ما كان عنده (بما فيه ما خارج نطاق هذا المدير) ناقص ما أُلغي.
    // يُحذف تعيين المحافظة/القسم أولاً كي تُزامِن saveUserAreaAssignments
    // ScientificRepArea على النطاق الجديد لا القديم؛ ويُعاد إن فشل الحفظ.
    const [provRows, subRows] = await Promise.all([
      prisma.userProvinceAssignment.findMany({ where: { userId: targetUserId } }),
      prisma.userSubProvinceAssignment.findMany({ where: { userId: targetUserId } }),
    ]);
    const derivedOutside = derivedRows.filter(a => !inScope(scope, a.name)).map(a => a.id);
    await prisma.$transaction([
      prisma.userProvinceAssignment.deleteMany({ where: { userId: targetUserId } }),
      prisma.userSubProvinceAssignment.deleteMany({ where: { userId: targetUserId } }),
    ]);
    try {
      await saveUserAreaAssignments(targetUserId, [...preserved.map(a => a.id), ...derivedOutside, ...requested]);
    } catch (e) {
      await prisma.$transaction([
        prisma.userProvinceAssignment.createMany({ data: provRows, skipDuplicates: true }),
        prisma.userSubProvinceAssignment.createMany({ data: subRows, skipDuplicates: true }),
      ]).catch(re => console.error('[company-members] province restore failed:', re.message));
      throw e;
    }
    provinceMaterialized = true;
  }

  // النتيجة = النطاق الفعلي (صريح + محافظة) كما تعرضه قائمة الأعضاء.
  const afterIds = await resolveEffectiveAreaIds(targetUserId, { includeRepAreas: false });
  const after = afterIds.length
    ? await prisma.area.findMany({ where: { id: { in: afterIds } }, select: { id: true, name: true } })
    : [];
  before.push(...derivedRows);
  const beforeNames = new Set(before.map(a => normalizeAreaName(a.name)));
  const afterNames  = new Set(after.map(a => normalizeAreaName(a.name)));
  const added   = dedupeByName(after.filter(a => !beforeNames.has(normalizeAreaName(a.name)))).map(a => a.name);
  const removed = dedupeByName(before.filter(a => !afterNames.has(normalizeAreaName(a.name)))).map(a => a.name);

  if (added.length || removed.length) {
    try {
      await prisma.activityLog.create({
        data: {
          userId: manager.id,
          action: 'rep_areas_update',
          module: 'company-members',
          details: JSON.stringify({ targetUserId, added, removed, provinceMaterialized }),
        },
      });
    } catch (e) { console.warn('[company-members] activity log failed (non-fatal):', e.message); }
  }

  return withProvince(dedupeByName(after), await provinceByAreaName());
}

/**
 * مناطق كل عضو الفعلية — نفس مصادر resolveEffectiveAreaIds (includeRepAreas:false)
 * لكن دفعةً واحدة لكل الأعضاء. كانت القائمة تقرأ UserAreaAssignment وحده، فالمندوب
 * المعيَّن من السوبر أدمن على قسم كامل («الرصافة») أو محافظة يظهر للمدير بمنطقتين
 * بدل 65 — بينما السوبر أدمن يراها كاملة.
 */
async function effectiveAreasByMember(members) {
  const ids = members.map(m => m.id);
  const out = new Map(members.map(m => [m.id, m.areaAssignments.map(a => a.area)]));
  if (!ids.length) return out;

  const [provAssign, subAssign, allFlags] = await Promise.all([
    prisma.userProvinceAssignment.findMany({ where: { userId: { in: ids } }, select: { userId: true, provinceId: true } }),
    prisma.userSubProvinceAssignment.findMany({ where: { userId: { in: ids } }, select: { userId: true, subProvinceId: true } }),
    Promise.all(ids.map(id => userHasAllAreas(id))),
  ]);
  const allAreaUsers = new Set(ids.filter((_, i) => allFlags[i]));
  const provIds = [...new Set(provAssign.map(r => r.provinceId))];
  const subIds  = [...new Set(subAssign.map(r => r.subProvinceId))];
  if (!allAreaUsers.size && !provIds.length && !subIds.length) return out;

  const areaRows = await prisma.area.findMany({
    where: allAreaUsers.size ? {} : {
      OR: [
        ...(provIds.length ? [{ provinceId: { in: provIds } }] : []),
        ...(subIds.length  ? [{ subProvinceId: { in: subIds } }] : []),
      ],
    },
    select: { id: true, name: true, provinceId: true, subProvinceId: true },
    orderBy: { id: 'asc' },
  });

  for (const m of members) {
    const byId = new Map(out.get(m.id).map(a => [a.id, a]));
    if (allAreaUsers.has(m.id)) {
      for (const a of areaRows) byId.set(a.id, { id: a.id, name: a.name });
    } else {
      const myProv = new Set(provAssign.filter(r => r.userId === m.id).map(r => r.provinceId));
      const mySub  = new Set(subAssign.filter(r => r.userId === m.id).map(r => r.subProvinceId));
      if (!myProv.size && !mySub.size) continue;
      for (const a of areaRows) {
        if ((a.provinceId != null && myProv.has(a.provinceId)) || (a.subProvinceId != null && mySub.has(a.subProvinceId))) {
          if (!byId.has(a.id)) byId.set(a.id, { id: a.id, name: a.name });
        }
      }
    }
    out.set(m.id, [...byId.values()]);
  }
  return out;
}

/**
 * شركة تيم المندوب العلمي في فرق المحافظات — نفس repTeamCompany في «فرق المحافظات»:
 * المشترك (يتبع مديرَي مقعدين أو أكثر) = «deva + osel». شركات الحساب الخام لا تصلح لهذا:
 * ايتمات مدير المقعد موزعة على عدة شركات فتظهر عنده شركات لا تمثّل تيمه.
 */
async function provinceTeamCompanies(members) {
  const reps = members.filter(m => m.role === 'scientific_rep' && m.linkedRep?.repKind !== PHARMACY_KIND);
  if (!reps.length) return new Map();
  const rows = await prisma.provinceRepAssignment.findMany({
    where: { repUserId: { in: reps.map(r => r.id) }, isActive: true, team: { isActive: true } },
    select: {
      repUserId: true, companyId: true, allItems: true,
      company: { select: { name: true } },
      items: { select: { itemId: true } },
      team: { select: { officeId: true } },
    },
  });
  if (!rows.length) return new Map();
  const seats = await loadSeatManagers([...new Set(rows.map(r => r.team.officeId))]);
  const out = new Map();
  for (const rep of reps) {
    const own = rows.filter(r => r.repUserId === rep.id);
    if (!own.length) continue;
    const primaryIds = new Set(rep.companyAssignments.filter(c => c.isPrimary).map(c => c.company.id));
    const officeId = own[0].team.officeId;
    const name = repTeamCompany(
      own.map(a => ({
        companyId: a.companyId, companyName: a.company.name, allItems: a.allItems,
        itemIds: a.items.map(i => i.itemId), isPrimary: primaryIds.has(a.companyId),
      })),
      rep.managersOfUser.map(x => x.managerId),
      seats.filter(s => s.officeId === officeId),
    );
    if (name) out.set(rep.id, name);
  }
  return out;
}

/** مدير الشركة نفسه: شركاته وعدد ايتماته (يعدّلها ويعمّمها من أعلى الصفحة). */
async function selfScope(userId) {
  const u = await prisma.user.findUnique({
    where: { id: userId },
    select: {
      id: true, username: true, displayName: true, officeId: true, autoBroadcastScope: true,
      companyAssignments: { select: { isPrimary: true, company: { select: { id: true, name: true } } } },
      _count: { select: { itemAssignments: true } },
    },
  });
  if (!u?.officeId) return null;
  return {
    id: u.id, username: u.username, displayName: u.displayName, itemCount: u._count.itemAssignments, autoBroadcast: u.autoBroadcastScope,
    companies: u.companyAssignments.map(a => ({ ...a.company, isPrimary: a.isPrimary })),
  };
}

/** GET /api/company-members — list all users in the manager's companies */
export async function listCompanyMembers(req, res, next) {
  try {
    const managerId = req.user.id;
    const officeWide = isOfficeWide(req.user.role);
    const isTeamLeader = req.user.role === 'team_leader';

    let where;
    let unassignedIds = new Set();
    // مدير مسوقي المحافظات يضيف مسوقيه ويعدّل شركاتهم وايتماتهم (company-members.create.js)
    const canManageMarketers = req.user.role === 'company_manager' && await managesProvinceMarketersPosition(managerId);
    if (req.user.role === 'company_manager') {
      // فقط من تحته في التسلسل الإداري
      // + المندوبون الجدد في شركته بلا تيم ليدر (يعيّن لهم تيم ليدر من هنا)
      const visible = await companyManagerMemberIds(req.user);
      unassignedIds = visible.unassigned;
      const subIds = [...visible.ids];
      if (subIds.length === 0) return res.json({ success: true, data: [], canManageMarketers, self: await selfScope(managerId) });
      where = { id: { in: subIds } };
    } else if (isTeamLeader) {
      const ids = await teamLeaderMemberIds(managerId);
      if (!ids.length) return res.json({ success: true, data: [], canEdit: false });
      where = { id: { in: ids } };
    } else {
      const companyIds = await getManagerCompanyIds(managerId, req.user.role);
      if (companyIds.length === 0) {
        return res.json({ success: true, data: [], ...(officeWide ? { reason: 'no_office' } : {}) });
      }
      // Users (excluding self) whose PRIMARY company is one of the manager's companies
      // (or any company, primary or secondary, for an office-wide role)
      where = {
        id: { not: managerId },
        companyAssignments: { some: officeWide ? { companyId: { in: companyIds } } : { companyId: { in: companyIds }, isPrimary: true } },
      };
    }

    const [members, provMap] = await Promise.all([prisma.user.findMany({
      where,
      select: {
        id: true,
        username: true,
        displayName: true,
        role: true,
        isActive: true,
        linkedRepId: true,
        autoBroadcastScope: true,
        dofiedRepId: true, dofiedName: true, mercatoName: true,
        linkedRep: { select: { id: true, name: true, repKind: true } },
        areaAssignments: {
          select: { area: { select: { id: true, name: true } } },
        },
        companyAssignments: {
          select: { isPrimary: true, company: { select: { id: true, name: true } } },
        },
        _count: { select: { itemAssignments: true } },
        // تفاصيل المندوب عند التيم ليدر: هاتفه وايتماته موزعة على شركاتها
        ...(req.user.role === 'company_manager' ? { phone: true } : {}),
        ...(isTeamLeader ? { phone: true, itemAssignments: { select: { item: { select: { name: true, scientificCompanyId: true } } } } } : {}),
        managersOfUser: { select: { managerId: true, manager: { select: { role: true, isActive: true, username: true, displayName: true } } } },
      },
      orderBy: { username: 'asc' },
    }), provinceByAreaName()]);

    const [effective, provinceMembers, provIdsByMember, provLeaders, provRows, teamCompanies] = await Promise.all([
      effectiveAreasByMember(members), provinceMemberUserIds(), provinceIdsByMember(), provinceLeaderIds(),
      prisma.province.findMany({ select: { id: true, name: true } }),
      // للعرض فقط: فشلها لا يُسقط القائمة
      provinceTeamCompanies(members).catch(e => { console.warn('[company-members] team companies:', e.message); return new Map(); }),
    ]);
    const provName = new Map(provRows.map(p => [p.id, p.name]));
    const data = members.map(m => ({
      id: m.id,
      username: m.username,
      displayName: m.displayName,
      role: m.role,
      isActive: m.isActive,
      linkedRepId: m.linkedRepId,
      linkedRep: m.linkedRep,
      dofiedRepId: m.dofiedRepId, dofiedName: m.dofiedName, mercatoName: m.mercatoName,
      areas: withProvince(dedupeByName(effective.get(m.id)), provMap),
      companies: m.companyAssignments.map(a => ({ ...a.company, isPrimary: a.isPrimary })),
      // 0 = بلا تحديد (كل ايتمات شركاته / ايتمات مديره)
      itemCount: m._count.itemAssignments,
      ...(m.role === 'company_manager' ? { autoBroadcast: m.autoBroadcastScope } : {}),
      ...(req.user.role === 'company_manager' ? { phone: m.phone } : {}),
      ...(isTeamLeader ? {
        phone: m.phone,
        items: m.itemAssignments.map(a => ({ name: a.item.name, companyId: a.item.scientificCompanyId }))
          .sort((a, b) => a.name.localeCompare(b.name, 'ar')),
      } : {}),
      managerIds: m.managersOfUser.map(a => a.managerId),
      isProvinceMember: provinceMembers.has(m.id),
      // تيم ليدر المحافظة لا يُحسب لشركة: يُصنَّف بمحافظته، ومندوبوه من شركات مختلفة تحته.
      isProvinceLeader: provLeaders.has(m.id),
      provinces: [...(provIdsByMember.get(m.id) ?? [])].map(id => provName.get(id)).filter(Boolean),
      teamCompany: teamCompanies.get(m.id) ?? null,
      unassigned: unassignedIds.has(m.id),
      // التيم ليدر الحالي للمندوب (تيم ليدر الشركة أو تيم ليدر المحافظة المعيَّن تلقائياً)
      teamLeader: (() => {
        const x = m.managersOfUser.find(a => TEAM_LEAD_ROLES.includes(a.manager.role) && a.manager.isActive)
          ?? m.managersOfUser.find(a => TEAM_LEAD_ROLES.includes(a.manager.role));
        return x ? { id: x.managerId, name: x.manager.displayName || x.manager.username } : null;
      })(),
    }));

    // مدير الشركة: التيم ليدرية الذين تحته — خيارات «تعيين تيم ليدر» للمندوب
    const teamLeaders = req.user.role === 'company_manager'
      ? data.filter(m => TEAM_LEAD_ROLES.includes(m.role) && m.isActive && !m.unassigned)
          .map(m => ({ id: m.id, name: m.displayName || m.username, role: m.role }))
      : [];

    res.json({ success: true, data, teamLeaders, canEdit: !isTeamLeader && !READ_ONLY_ROLES.has(req.user.role), canManageMarketers,
      ...(req.user.role === 'company_manager' ? { self: await selfScope(managerId) } : {}) });
  } catch (err) { next(err); }
}

/** GET /api/company-members/usage — التيم ليدر أو مدير الشركة: هل دخل كل من تحته التطبيق، وهل يعمل عنده الموقع */
export async function listMembersUsage(req, res, next) {
  try {
    const { id, role } = req.user;
    if (role !== 'team_leader' && role !== 'company_manager') return res.status(403).json({ error: 'هذه الحالة للتيم ليدر ومدير الشركة فقط.' });
    // نفس نطاق القائمة في listCompanyMembers
    const ids = role === 'team_leader' ? await teamLeaderMemberIds(id) : [...(await companyManagerMemberIds(req.user)).ids];
    res.json({ success: true, data: await membersUsage(ids) });
  } catch (err) { next(err); }
}

/** GET /api/company-members/:userId/areas — مناطق نطاق المدير + المحدَّد منها للعضو */
export async function getMemberAreas(req, res, next) {
  try {
    const targetUserId = +req.params.userId;
    if (!(await canManage(req.user, targetUserId))) {
      return res.status(403).json({ error: 'ليس لديك صلاحية الوصول لهذا المستخدم.' });
    }
    res.json({ success: true, ...(await buildAreaState(req.user, targetUserId)) });
  } catch (err) { next(err); }
}

/** PUT /api/company-members/:userId/areas — تعديل مناطق العضو ضمن نطاق المدير */
export async function setMemberAreas(req, res, next) {
  try {
    const targetUserId = +req.params.userId;
    const { areaIds = [] } = req.body;
    if (!Array.isArray(areaIds)) {
      return res.status(400).json({ error: 'areaIds يجب أن تكون مصفوفة.' });
    }
    if (!(await canManage(req.user, targetUserId))) {
      return res.status(403).json({ error: 'ليس لديك صلاحية لتعديل هذا المستخدم.' });
    }
    const areas = await applyManagerAreas(req.user, targetUserId, areaIds);
    res.json({ success: true, areas });
  } catch (err) {
    if (err.status) return res.status(err.status).json({ error: err.message });
    next(err);
  }
}

/** المستخدم المرتبط بسجل مندوب علمي (للمسارين by-rep). */
async function repUserId(repId) {
  const rep = await prisma.scientificRepresentative.findUnique({
    where:  { id: repId },
    select: { userId: true },
  });
  return rep?.userId ?? null;
}

/**
 * GET /api/company-members/by-rep/:repId/areas
 * Get areas for the user linked to a scientific rep (lookup by rep ID)
 */
export async function getRepAreas(req, res, next) {
  try {
    const userId = await repUserId(+req.params.repId);
    if (!userId) {
      return res.json({ success: true, allAreas: [], assignedAreaIds: [], lockedAreas: [], userId: null });
    }
    if (!(await canManage(req.user, userId))) {
      return res.status(403).json({ error: 'ليس لديك صلاحية الوصول لهذا المندوب.' });
    }
    res.json({ success: true, ...(await buildAreaState(req.user, userId)), userId });
  } catch (err) { next(err); }
}

/**
 * PUT /api/company-members/by-rep/:repId/areas
 * Set area restriction for the user linked to a scientific rep
 */
export async function setRepAreas(req, res, next) {
  try {
    const { areaIds = [] } = req.body;
    if (!Array.isArray(areaIds)) {
      return res.status(400).json({ error: 'areaIds يجب أن تكون مصفوفة.' });
    }
    const userId = await repUserId(+req.params.repId);
    if (!userId) {
      return res.status(404).json({ error: 'المندوب غير مرتبط بحساب مستخدم.' });
    }
    if (!(await canManage(req.user, userId))) {
      return res.status(403).json({ error: 'ليس لديك صلاحية لتعديل هذا المندوب.' });
    }
    const areas = await applyManagerAreas(req.user, userId, areaIds);
    res.json({ success: true, areas });
  } catch (err) {
    if (err.status) return res.status(err.status).json({ error: err.message });
    next(err);
  }
}

/**
 * PATCH /api/company-members/:userId — المدير يعدّل اسم مندوبه و/أو يفعّل/يعطّل حسابه.
 * نفس كتابة السوبر أدمن (updateUser): User.displayName + اسم سجلات المندوب العلمي
 * المرتبطة (التقارير والتصديرات تقرأ ScientificRepresentative.name مباشرةً)، فيظهر
 * التغيير عند السوبر أدمن وكل الحسابات. يُسجَّل في ActivityLog (rep_profile_update)
 * فيظهر في «تغييرات المناطق» لدى السوبر أدمن.
 */
export async function updateMember(req, res, next) {
  try {
    const targetUserId = +req.params.userId;
    if (!(await canManage(req.user, targetUserId))) {
      return res.status(403).json({ error: 'ليس لديك صلاحية لتعديل هذا المستخدم.' });
    }
    const { displayName, isActive } = req.body ?? {};
    const before = await prisma.user.findUnique({
      where:  { id: targetUserId },
      select: { id: true, username: true, displayName: true, isActive: true },
    });
    if (!before) return res.status(404).json({ error: 'المستخدم غير موجود.' });

    const data = {};
    if (displayName !== undefined) {
      const name = String(displayName ?? '').replace(/\s+/g, ' ').trim();
      if (!name) return res.status(400).json({ error: 'الاسم لا يمكن أن يكون فارغاً.' });
      if (name.length > 120) return res.status(400).json({ error: 'الاسم طويل جداً.' });
      if (name !== (before.displayName ?? '')) {
        data.displayName = name;
        if (name !== (before.displayName || before.username)) {
          const login = await loginNameForRename(targetUserId, name, before.username); // اسم الدخول يتبع الاسم
          if (login) data.username = login;
        }
      }
    }
    if (isActive !== undefined && Boolean(isActive) !== before.isActive) data.isActive = Boolean(isActive);
    // بداية احتساب المبيعات ('' تلقائي | 'all' | YYYY-MM-DD) — lib/repPeriods.js
    if (req.body?.salesFrom !== undefined) {
      try { await setUserSalesStart(targetUserId, req.body.salesFrom); }
      catch (e) { return res.status(e.status || 500).json({ error: e.message }); }
    }
    // طلب حذف نهائي من السوبر أدمن — مع التعطيل فقط (يظهر في «تغييرات المناطق» وجرسها)
    // رقم/اسما دوفايد وميركاتو — موظفو المكتب، ومدير الشركة/التيم ليدر لمندوبيهم (canLinkRepIdentity).
    let externalIdentity = {};
    try { externalIdentity = pickExternalIdentity(req.body); }
    catch (e) { return res.status(e.status || 400).json({ error: e.message }); }
    if (Object.keys(externalIdentity).length) {
      if (!(await canLinkRepIdentity(req.user, targetUserId))) {
        return res.status(403).json({ error: 'ربط دوفايد وميركاتو لموظفي المكتب ولمدير المندوب أو التيم ليدر الخاص به.' });
      }
      if (externalIdentity.dofiedRepId) {
        const msg = await dofiedIdConflict(externalIdentity.dofiedRepId, targetUserId);
        if (msg) return res.status(409).json({ error: msg });
      }
      // مع تغيير الاسم تُطبَّق بعد recordRepRename (أدناه): فصل روابط المندوب السابق كان سيشملها.
      if (data.displayName === undefined) {
        try { await applyExternalIdentity(targetUserId, externalIdentity, pickExternalShown(req.body)); }
        catch (e) { return res.status(e.status || 500).json({ error: e.message }); }
      }
      if (!Object.keys(data).length && req.body?.requestDelete !== true) return res.json({ success: true, data: before });
    }
    const deleteRequested = req.body?.requestDelete === true && (data.isActive === false || (data.isActive === undefined && !before.isActive));
    if (!Object.keys(data).length && !deleteRequested) return res.json({ success: true, data: before });

    let user = Object.keys(data).length
      ? await prisma.user.update({
          where: { id: targetUserId }, data,
          select: { id: true, username: true, displayName: true, isActive: true },
        })
      : before;
    if (data.isActive !== undefined) { forgetAccount(targetUserId); invalidateQuickLoginCache(); }
    let rename = null;
    if (data.displayName !== undefined) {
      await syncRepRecordName(targetUserId, data.displayName);
      // نفس المندوب ← الاسم القديم اسم بديل له؛ مندوب جديد ← الاسم القديم يبقى لأشهره السابقة.
      rename = await recordRepRename({
        userId: targetUserId, oldName: before.displayName || before.username, newName: data.displayName,
        mode: req.body?.renameMode, effectiveFrom: req.body?.renameFrom, actorId: req.user.id,
      });
      if (Object.keys(externalIdentity).length) {
        try { await applyExternalIdentity(targetUserId, externalIdentity, pickExternalShown(req.body)); }
        catch (e) { return res.status(e.status || 500).json({ error: e.message }); }
      }
      user = await prisma.user.findUnique({
        where: { id: targetUserId },
        select: { id: true, username: true, displayName: true, isActive: true, dofiedRepId: true, dofiedName: true, mercatoName: true },
      });
    }

    try {
      await prisma.activityLog.create({
        data: {
          userId: req.user.id,
          action: 'rep_profile_update',
          module: 'company-members',
          details: JSON.stringify({
            targetUserId,
            ...(data.displayName !== undefined ? { oldName: before.displayName || before.username, newName: data.displayName, renameMode: rename?.mode, renameFrom: rename?.effectiveFrom, ...(data.username ? { oldUsername: before.username, newUsername: data.username } : {}) } : {}),
            ...(data.isActive !== undefined ? { isActive: data.isActive } : {}),
            ...(deleteRequested ? { deleteRequested: true, targetName: before.displayName || before.username } : {}),
          }),
        },
      });
    } catch (e) { console.warn('[company-members] activity log failed (non-fatal):', e.message); }

    res.json({ success: true, data: user });
  } catch (err) { next(err); }
}

/**
 * PUT /api/company-members/:userId/team-leader — مدير الشركة يعيّن تيم ليدر لمندوب
 * (مندوب جديد في شركته أو مندوب تحته). يكتب UserManagerAssignment نفسها التي
 * يكتبها السوبر أدمن من تبويب «المدراء»، فيظهر التعيين عنده ويُعتمد في كل الصفحات.
 * يستبدل فقط روابط التيم ليدر الواقعة تحت هذا المدير (ومدير الشركة نفسه)،
 * ولا يمسّ مدراء آخرين (موظف المكتب، تيم ليدر شركة أخرى لمندوب مشترك).
 */
export async function setMemberTeamLeader(req, res, next) {
  try {
    if (req.user.role !== 'company_manager') {
      return res.status(403).json({ error: 'تعيين التيم ليدر متاح لمدير الشركة فقط.' });
    }
    const targetUserId = +req.params.userId;
    const teamLeaderId = Number(req.body?.teamLeaderId);
    if (!teamLeaderId) return res.status(400).json({ error: 'اختر التيم ليدر.' });
    if (!(await canManage(req.user, targetUserId))) {
      return res.status(403).json({ error: 'ليس لديك صلاحية لتعديل هذا المستخدم.' });
    }
    // المندوب الذي له تيم ليدر (مثل مندوب المحافظة ← تيم ليدر محافظته تلقائياً) لا يُغيَّر من هنا
    const hasLead = await prisma.userManagerAssignment.findFirst({
      where: { userId: targetUserId, manager: { role: { in: TEAM_LEAD_ROLES } } }, select: { managerId: true },
    });
    if (hasLead) return res.status(400).json({ error: 'لهذا المندوب تيم ليدر بالفعل — يغيّره السوبر أدمن.' });
    const [target, subs] = await Promise.all([
      prisma.user.findUnique({ where: { id: targetUserId }, select: { id: true, role: true, username: true, displayName: true } }),
      hierarchySubordinateIds(req.user.id),
    ]);
    if (!target || !['scientific_rep', 'commercial_rep'].includes(target.role)) {
      return res.status(400).json({ error: 'تعيين التيم ليدر للمندوبين فقط.' });
    }
    const tl = subs.has(teamLeaderId)
      ? await prisma.user.findUnique({ where: { id: teamLeaderId }, select: { id: true, role: true, isActive: true, username: true, displayName: true } })
      : null;
    if (!tl || !TEAM_LEAD_ROLES.includes(tl.role) || !tl.isActive) {
      return res.status(400).json({ error: 'التيم ليدر المختار ليس ضمن فريقك.' });
    }

    // روابط التيم ليدر الحالية للمندوب داخل فريق هذا المدير (تُستبدل)
    const leadsInTeam = await prisma.user.findMany({
      where: { id: { in: [...subs].filter(id => id !== targetUserId) }, role: { in: TEAM_LEAD_ROLES } },
      select: { id: true },
    });
    // رابط مدير الشركة نفسه يبقى (هو مدير الشركة الرئيسية للمندوب)
    const replaceIds = leadsInTeam.map(u => u.id).filter(id => id !== teamLeaderId);
    const before = await prisma.userManagerAssignment.findMany({ where: { userId: targetUserId }, select: { managerId: true } });
    await prisma.$transaction([
      prisma.userManagerAssignment.deleteMany({ where: { userId: targetUserId, managerId: { in: replaceIds } } }),
      prisma.userManagerAssignment.createMany({ data: [{ userId: targetUserId, managerId: teamLeaderId }], skipDuplicates: true }),
    ]);
    try { await syncTeamsWithManagers(targetUserId, replaceIds); }
    catch (e) { console.warn('[setMemberTeamLeader] team sync failed (non-fatal):', e.message); }

    try {
      await prisma.activityLog.create({
        data: {
          userId: req.user.id,
          action: 'rep_team_leader_set',
          module: 'company-members',
          details: JSON.stringify({
            targetUserId, repName: target.displayName || target.username,
            teamLeaderId, teamLeaderName: tl.displayName || tl.username,
            previousManagerIds: before.map(b => b.managerId),
          }),
        },
      });
    } catch (e) { console.warn('[company-members] activity log failed (non-fatal):', e.message); }

    const managerIds = (await prisma.userManagerAssignment.findMany({ where: { userId: targetUserId }, select: { managerId: true } }))
      .map(r => r.managerId);
    res.json({ success: true, managerIds });
  } catch (err) { next(err); }
}
