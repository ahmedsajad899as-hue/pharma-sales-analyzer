// ════════════════════════════════════════════════════════════════════════════
// marketersManagerScope.js — ما يراه «مدير المسوقين» في تقارير المندوبين (طلب 2026-11-04):
// مسوقوه فقط، وفي المحافظات المسنَدة له فقط. مدير مسوقي بغداد لا يرى تفاصيل المحافظات.
// ════════════════════════════════════════════════════════════════════════════

import prisma from './prisma.js';
import { normalizeAreaName } from './itemResolver.js';
import { userHasAllAreas } from './areaScope.js';
import { PHARMACY_KIND, marketersManagerCoverage } from './pharmacyRep.js';
import { resolveEffectiveItemIds, expandItemIdsByName } from './itemScope.js';

/**
 * ايتمات «مسوقين المحافظات» (طلب 2026-12-16): المعيَّنة لمدير مسوقي المحافظات في مكتب المُشاهِد،
 * سواء كان لها مدير شركة أم لا. بلا ايتمات محددة له = كل ايتمات شركاته (دلالة تبويب «الايتمات»).
 * @param {number|null} viewerId
 * @returns {Promise<number[]|null>} null = لا مدير مسوقي محافظات في المكتب
 */
export async function provinceMarketersItemIds(viewerId) {
  if (!viewerId) return null;
  const viewer = await prisma.user.findUnique({ where: { id: viewerId }, select: { officeId: true } });
  const managers = await prisma.user.findMany({
    where: {
      role: 'company_manager',
      linkedRep: { is: { repKind: PHARMACY_KIND } },
      isActive: true,
      OR: [{ id: viewerId }, ...(viewer?.officeId != null ? [{ officeId: viewer.officeId }] : [])],
    },
    select: { id: true, companyAssignments: { select: { companyId: true } } },
  });
  // مدير المسوقين نفسه يرى ايتماته هو، لا ايتمات زميل له في المكتب
  let chosen = managers.filter(m => m.id === viewerId);
  if (!chosen.length) {
    // من يدير محافظات (بالتعيين أو بمناطقه)؛ ومن يديرها مع بغداد احتياط فقط
    const scoped = [];
    for (const m of managers) scoped.push({ m, scope: await loadMarketersManagerScope(m.id) });
    const provincial = scoped.filter(x => x.scope?.provinces.length);
    const only = provincial.filter(x => !x.scope.baghdad);
    chosen = (only.length ? only : provincial).map(x => x.m);
  }
  if (!chosen.length) return null;
  const out = new Set();
  for (const m of chosen) {
    let ids = await resolveEffectiveItemIds(m.id);
    if (!ids) {
      const items = await prisma.item.findMany({
        where: { scientificCompanyId: { in: m.companyAssignments.map(c => c.companyId) } }, select: { id: true },
      });
      ids = await expandItemIdsByName(items.map(i => i.id));
    }
    for (const id of ids) out.add(id);
  }
  return [...out];
}

/**
 * @param {number|null} userId
 * @returns {Promise<{baghdad:boolean, provinces:string[]}|null>} null = ليس مدير مسوقين، فلا تقييد.
 */
export async function loadMarketersManagerScope(userId) {
  if (!userId) return null;
  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: {
      role: true, linkedRepId: true,
      linkedRep: { select: { repKind: true } },
      provinceAssignments: { select: { province: { select: { name: true } } } },
      subProvinceAssignments: { select: { subProvince: { select: { province: { select: { name: true } } } } } },
    },
  });
  if (user?.role !== 'company_manager' || user.linkedRep?.repKind !== PHARMACY_KIND) return null;

  // راية «كل المناطق» تتجاهل التعيينات المحفوظة، كبقية نطاقات المناطق (areaScope.js).
  if (await userHasAllAreas(userId)) {
    const all = await prisma.province.findMany({ select: { name: true } });
    return marketersManagerCoverage({ assignedProvinces: all.map(p => p.name) });
  }

  const assignedProvinces = user.provinceAssignments.map(a => a.province.name);
  const assignedSideProvinces = user.subProvinceAssignments.map(a => a.subProvince.province.name);
  if (assignedProvinces.length || assignedSideProvinces.length) {
    return marketersManagerCoverage({ assignedProvinces, assignedSideProvinces });
  }

  // صفوف Area لكل حساب كثيراً ما تكون بلا محافظة، فالمطابقة بالاسم المطبَّع (كما في repLocation).
  const areaSelect = { area: { select: { name: true } } };
  const [userAreas, repAreas] = await Promise.all([
    prisma.userAreaAssignment.findMany({ where: { userId }, select: areaSelect }),
    user.linkedRepId
      ? prisma.scientificRepArea.findMany({ where: { scientificRepId: user.linkedRepId }, select: areaSelect })
      : [],
  ]);
  const names = new Set([...userAreas, ...repAreas].map(r => normalizeAreaName(r.area.name)));
  const areaCounts = new Map();
  if (names.size) {
    // استيراد متأخر: repLocation ← surveyDoctors ← scientific-reps.service ← هذا الملف (حلقة).
    const { provinceByAreaName } = await import('./repLocation.js');
    const index = await provinceByAreaName();
    for (const n of names) {
      const province = index.get(n)?.province;
      if (province) areaCounts.set(province, (areaCounts.get(province) || 0) + 1);
    }
  }
  return marketersManagerCoverage({ areaCounts });
}

/**
 * منصب «مدير مسوقي المحافظات»: مدير مسوقين في نطاقه محافظة خارج بغداد (طلب 2026-12-24 —
 * يضيف مسوقيه ويعدّلهم من «المستخدمين» بلا تفعيل ميزة). مدير مسوقي بغداد وحدها ليس منه.
 */
export async function managesProvinceMarketersPosition(userId) {
  const scope = await loadMarketersManagerScope(userId);
  return !!scope && scope.provinces.length > 0;
}
