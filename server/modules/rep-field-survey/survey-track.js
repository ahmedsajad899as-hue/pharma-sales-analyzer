// ════════════════════════════════════════════════════════════════════════════
// survey-track.js — «مسار المندوب»: حركته في يوم السيرفي على الشوارع، من موقع ووقت كل
// اسم سجّله أو أكّده. لموظف المكتب المفعّلة له ميزة rep_survey_track فقط (اشتراك).
// ════════════════════════════════════════════════════════════════════════════
import prisma from '../../lib/prisma.js';
import { AppError } from '../../middleware/errorHandler.js';
import { userFeatureOn } from '../../lib/userFeatures.js';
import { routeLegs } from '../../lib/streetRoute.js';
import { officeUsersAmong, ownerGroups } from './rep-field-survey.service.js';
import { baghdadDate, dayPoints, groupStops, legsOf, originalPlaces, parseDay } from './survey-track.logic.js';

const FEATURE_KEY = 'rep_survey_track';
const CREATOR_ROLES = ['scientific_rep', 'team_leader'];
const ENTRY = { id: true, userId: true, kind: true, name: true, areaName: true, latitude: true, longitude: true, accuracy: true, createdAt: true };

async function assertAllowed(user) {
  const u = await prisma.user.findUnique({ where: { id: user.id }, select: { isActive: true, role: true, permissions: true } });
  if (!u?.isActive || u.role !== 'office_employee' || !userFeatureOn(u, FEATURE_KEY, { optIn: true })) {
    throw new AppError('«مسار المندوب» غير مفعّل لحسابك', 403, 'FORBIDDEN');
  }
}

/** مندوبو وليدرية مكتبه من بين المعرّفات. */
async function visibleReps(user, ids) {
  const mine = await officeUsersAmong(user, [...new Set(ids)]);
  return mine.length ? prisma.user.findMany({
    where: { id: { in: mine }, role: { in: CREATOR_ROLES } }, select: { id: true, displayName: true, username: true },
  }) : [];
}

/** من سجّل أو أكّد في هذا اليوم + آخر يوم سابق فيه تسجيل. */
export async function trackReps(user, { date }) {
  await assertAllowed(user);
  const day = parseDay(date);
  const at = { gte: day.start, lt: day.end };
  const [entries, confirms, owners, confirmers] = await Promise.all([
    prisma.repFieldSurveyEntry.groupBy({ by: ['userId'], where: { createdAt: at }, _count: { _all: true }, _max: { createdAt: true } }),
    prisma.repFieldSurveyConfirmation.groupBy({ by: ['userId'], where: { createdAt: at, latitude: { not: null } }, _count: { _all: true }, _max: { createdAt: true } }),
    prisma.repFieldSurveyEntry.groupBy({ by: ['userId'], where: { createdAt: { lt: day.start } }, _max: { createdAt: true } }),
    prisma.repFieldSurveyConfirmation.groupBy({ by: ['userId'], where: { createdAt: { lt: day.start }, latitude: { not: null } }, _max: { createdAt: true } }),
  ]);
  const people = await visibleReps(user, [...entries, ...confirms, ...owners, ...confirmers].map(r => r.userId));
  const allowed = new Set(people.map(p => p.id));
  const found = new Map();
  for (const r of [...entries, ...confirms]) {
    if (!allowed.has(r.userId)) continue;
    const had = found.get(r.userId) ?? { records: 0, lastAt: r._max.createdAt };
    found.set(r.userId, { records: had.records + r._count._all, lastAt: new Date(Math.max(had.lastAt, r._max.createdAt)) });
  }
  const groups = await ownerGroups([...found.keys()]);
  const before = [...owners, ...confirmers].filter(r => allowed.has(r.userId)).map(r => r._max.createdAt.getTime());
  return {
    date: day.date,
    previousDate: before.length ? baghdadDate(Math.max(...before)) : null,
    reps: people.filter(p => found.has(p.id)).map(p => ({
      userId: p.id, name: p.displayName || p.username, ...found.get(p.id),
      company: groups.get(p.id)?.company ?? null, province: groups.get(p.id)?.province ?? null,
    })).sort((a, b) => b.lastAt - a.lastAt),
  };
}

/** محطات مندوب واحد في اليوم + الطريق على الشوارع بينها. */
export async function repTrack(user, { repUserId, date }) {
  await assertAllowed(user);
  const id = Number(repUserId);
  if (!Number.isInteger(id) || id <= 0) throw new AppError('اختر مندوباً', 400, 'VALIDATION_ERROR');
  const [rep] = await visibleReps(user, [id]);
  if (!rep) throw new AppError('هذا المندوب ليس ضمن مكتبك', 403, 'FORBIDDEN');

  const day = parseDay(date);
  const [current, confirmations, logs] = await Promise.all([
    prisma.repFieldSurveyEntry.findMany({ where: { userId: id, createdAt: { lt: day.end } }, select: ENTRY }),
    prisma.repFieldSurveyConfirmation.findMany({
      where: { userId: id, createdAt: { gte: day.start, lt: day.end }, latitude: { not: null } },
      select: { kind: true, entryName: true, areaName: true, latitude: true, longitude: true, accuracy: true, source: true, createdAt: true },
    }),
    // الدمج يحذف السجل المكرر من السيرفي؛ نسخته قبل الدمج محفوظة هنا
    prisma.registeredClientLog.findMany({
      where: { kind: 'survey', createdAt: { gte: day.start } }, select: { before: true, createdAt: true }, orderBy: { id: 'asc' },
    }),
  ]);
  const byId = new Map(current.map(e => [e.id, e]));
  const moves = [];
  for (const log of logs) {
    for (const e of log.before?.entries ?? []) {
      if (e.userId !== id || new Date(e.createdAt) >= day.end) continue;
      if (!byId.has(e.id)) byId.set(e.id, e);
      moves.push({ entryId: e.id, at: log.createdAt, from: e });
    }
  }
  const edits = await prisma.repFieldSurveyConfirmation.findMany({
    where: { entryId: { in: [...byId.keys()] }, createdAt: { gte: day.start } }, select: { entryId: true, changes: true, createdAt: true },
  });
  for (const c of edits) moves.push({ entryId: c.entryId, at: c.createdAt, from: c.changes?.location?.from });

  const points = dayPoints({ entries: originalPlaces([...byId.values()], moves), confirmations, start: day.start, end: day.end });
  const stops = groupStops(points);
  return { rep: { userId: rep.id, name: rep.displayName || rep.username }, date: day.date, stops, legs: await routeLegs(legsOf(stops)) };
}
