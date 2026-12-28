// سجلات سيرفي كتبها مندوب محافظة باسم منطقة من محافظته، فحوّلتها قاعدة تسمية قديمة
// إلى منطقة بمحافظة ليست له («شارع الاطباء» القادسية ← «الحلة - شارع الاطباء» بابل).
// تُعاد إلى الاسم الأصلي. dryRun (الافتراضي): سجلّ بالعدد والأسماء بلا أي تغيير.
import prisma from './prisma.js';
import { normalizeAreaName } from './itemResolver.js';
import { buildKnownAreaLookup } from './areaResolver.js';
import { provinceIdsByMember } from './provinceScope.js';

/** @returns {Promise<number>} عدد السجلات (المصحَّحة، أو التي ستُصحَّح عند dryRun) */
export async function repairSurveyAreaProvince({ dryRun = true } = {}) {
  const [rules, lookup, members] = await Promise.all([
    prisma.repSurveyAreaRename.findMany({ select: { fromName: true, toName: true } }),
    buildKnownAreaLookup(),
    provinceIdsByMember(),
  ]);
  let total = 0;
  for (const { fromName, toName } of rules) {
    const own = lookup(fromName), target = lookup(toName);
    if (!own || !target || own.needsReview || normalizeAreaName(own.name) !== normalizeAreaName(fromName)) continue;
    if (own.provinceId == null || target.provinceId == null || own.provinceId === target.provinceId) continue;
    const userIds = [...members].filter(([, p]) => p.has(own.provinceId) && !p.has(target.provinceId)).map(([id]) => id);
    const rows = await prisma.repFieldSurveyEntry.findMany({ where: { areaName: toName, userId: { in: userIds } }, select: { id: true, userId: true } });
    console.log(`[survey-area-province]${dryRun ? ' (dry)' : ''} «${toName}» ← «${own.name}»: ${rows.length} سجل، مندوبون ${[...new Set(rows.map(r => r.userId))].join(',') || '-'}، أرقام ${rows.map(r => r.id).join(',')}`);
    if (!dryRun && rows.length) await prisma.repFieldSurveyEntry.updateMany({ where: { id: { in: rows.map(r => r.id) }, areaName: toName }, data: { areaName: own.name } });
    total += rows.length;
  }
  return total;
}
