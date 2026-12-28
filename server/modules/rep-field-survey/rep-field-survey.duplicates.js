/**
 * «الأسماء المتشابهة»: الكشف يجري في الواجهة (src/lib/surveyDuplicates.ts)، وهنا يُحفظ ما قرر
 * الموظف تجاهله («ليس هو») ليختفي عند كل من يرى السجلين.
 */
import prisma from '../../lib/prisma.js';
import { AppError } from '../../middleware/errorHandler.js';
import { canMergeEntries, viewerOwnerIds } from './rep-field-survey.service.js';

const PAIRS_MAX = 500;

function assertAllowed(user) {
  if (!canMergeEntries(user)) throw new AppError('الأسماء المتشابهة لموظف المكتب والمدراء والتيم ليدر', 403, 'FORBIDDEN');
}
/** من السجلات المطلوبة: ما هو موجود وضمن نطاق المستخدم. @returns {Map<id, kind>} */
async function visibleEntries(user, ids) {
  const scope = user.role === 'admin' ? null : (await viewerOwnerIds(user)).ids.add(user.id);
  const rows = await prisma.repFieldSurveyEntry.findMany({ where: { id: { in: ids } }, select: { id: true, kind: true, userId: true } });
  return new Map(rows.filter(r => !scope || scope.has(r.userId)).map(r => [r.id, r.kind]));
}
async function readPairs(user, body) {
  const list = Array.isArray(body.pairs) ? body.pairs : [];
  const pairs = list.map(p => (Array.isArray(p) ? p.map(Number) : [])).filter(([a, b]) => Number.isInteger(a) && Number.isInteger(b) && a > 0 && b > 0 && a !== b)
    .map(([a, b]) => ({ a: Math.min(a, b), b: Math.max(a, b) }));
  if (!pairs.length || pairs.length !== list.length || pairs.length > PAIRS_MAX) throw new AppError('اختر اسمين أو أكثر', 400, 'VALIDATION_ERROR');
  const kinds = await visibleEntries(user, [...new Set(pairs.flatMap(p => [p.a, p.b]))]);
  if (pairs.some(p => !kinds.has(p.a) || !kinds.has(p.b))) throw new AppError('أحد السجلات غير موجود أو ليس ضمن فريقك — حدّث الصفحة', 404, 'NOT_FOUND');
  if (pairs.some(p => kinds.get(p.a) !== kinds.get(p.b))) throw new AppError('طبيب وصيدلية لا يُقارنان', 400, 'VALIDATION_ERROR');
  return pairs;
}

export async function listNotSame(user) {
  assertAllowed(user);
  const rows = await prisma.repSurveyNotSame.findMany({ orderBy: { createdAt: 'desc' }, select: { a: true, b: true, userId: true, createdAt: true } });
  const visible = await visibleEntries(user, [...new Set(rows.flatMap(r => [r.a, r.b]))]);
  const mine = rows.filter(r => visible.has(r.a) && visible.has(r.b));
  const people = await prisma.user.findMany({ where: { id: { in: [...new Set(mine.map(r => r.userId).filter(Boolean))] } }, select: { id: true, displayName: true, username: true } });
  const nameOf = new Map(people.map(p => [p.id, p.displayName || p.username]));
  return { pairs: mine.map(r => ({ a: r.a, b: r.b, by: nameOf.get(r.userId) ?? null, at: r.createdAt })) };
}

export async function addNotSame(user, body) {
  assertAllowed(user);
  const pairs = await readPairs(user, body);
  const { count } = await prisma.repSurveyNotSame.createMany({ data: pairs.map(p => ({ ...p, userId: user.id })), skipDuplicates: true });
  return { added: count };
}

export async function removeNotSame(user, body) {
  assertAllowed(user);
  const pairs = await readPairs(user, body);
  const { count } = await prisma.repSurveyNotSame.deleteMany({ where: { OR: pairs } });
  return { removed: count };
}
