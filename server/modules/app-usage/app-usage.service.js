// قراءات «سجل الدخول» المشتركة: صفحة السجل، وحالة مندوبي التيم ليدر في «المستخدمين».
import prisma from '../../lib/prisma.js';
import { userFeatureOn } from '../../lib/userFeatures.js';
import { geoStates, geoTried, memberGeo, GEO_ACTIONS, DAY_MS } from './app-usage.logic.js';

/** آخر ظهور لكل مستخدم على الإطلاق (لا يُحسب دخول السوبر أدمن بحسابه ولا المحاولة المرفوضة). */
export async function lastSeenByUser(where) {
  const rows = await prisma.activityLog.groupBy({
    by: ['userId'], _max: { createdAt: true },
    where: { ...where, NOT: [{ action: { startsWith: 'SA ' } }, { action: 'quick_login_blocked' }] },
  });
  return new Map(rows.map(r => [r.userId, r._max.createdAt]));
}

/** حالة الموقع لكل مستخدم: فشل قائم خلال 90 يوماً، أو إصلاح خلال 7 أيام. */
export async function geoByUser(where) {
  const rows = await prisma.activityLog.findMany({
    where: { ...where, action: { in: GEO_ACTIONS }, createdAt: { gte: new Date(Date.now() - 90 * DAY_MS) } },
    select: { userId: true, action: true, details: true, createdAt: true },
  });
  const states = geoStates(rows);
  for (const [id, g] of states) if (!g.failing && Date.now() - g.fixedAt.getTime() > 7 * DAY_MS) states.delete(id);
  return states;
}

/** آخر نجاح معروف لتحديد الموقع لكل مستخدم: إشارة geo_ok أو تأكيد اسم مع موقعه. */
export async function geoOkByUser(userIds) {
  const by = { by: ['userId'], _max: { createdAt: true } };
  const [pings, confirms] = await Promise.all([
    prisma.activityLog.groupBy({ ...by, where: { userId: { in: userIds }, action: 'geo_ok' } }),
    prisma.repFieldSurveyConfirmation.groupBy({ ...by, where: { userId: { in: userIds }, latitude: { not: null } } }),
  ]);
  const out = new Map();
  for (const { userId, _max } of [...pings, ...confirms]) if (!out.has(userId) || _max.createdAt > out.get(userId)) out.set(userId, _max.createdAt);
  return out;
}

/** لكل عضو: آخر دخول، وهل يعمل عنده تحديد الموقع. */
export async function membersUsage(ids) {
  if (!ids.length) return [];
  const [users, seen, geo, okAt, entries] = await Promise.all([
    prisma.user.findMany({ where: { id: { in: ids } }, select: { id: true, role: true, permissions: true } }),
    lastSeenByUser({ userId: { in: ids } }),
    geoByUser({ userId: { in: ids } }),
    geoOkByUser(ids),
    prisma.repFieldSurveyEntry.groupBy({ by: ['userId'], where: { userId: { in: ids } } }),
  ]);
  const hasEntry = new Set(entries.map(e => e.userId));
  return users.map(u => {
    const g = geo.get(u.id), ok = okAt.get(u.id);
    const tried = geoTried({ role: u.role, surveyOn: userFeatureOn(u, 'rep_field_survey'), geo: g, okAt: ok, hasEntry: hasEntry.has(u.id) });
    return { id: u.id, lastSeenAt: seen.get(u.id) ?? null, ...memberGeo(g, tried, ok) };
  });
}
