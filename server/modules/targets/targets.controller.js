import prisma from '../../lib/prisma.js';
import { resolveMyRepId, resolveSciRepItemIds } from '../scientific-reps/scientific-reps.service.js';
import { resolveEffectiveItemIds } from '../../lib/itemScope.js';
import { monthToRange } from '../../lib/salesMonths.js';
import { loadSharedRepScopes, sharedRepItemsForViewer } from '../../lib/provinceSeats.js';
import { listTargetPeople, getTargetActuals, targetKeyOf, MANAGER_REP_TYPE } from './targets.service.js';

// من يدير تارگتات غيره — نفس MANAGER_ROLES في TargetsPage.tsx. البقية يرون أنفسهم فقط.
const TARGET_MANAGER_ROLES = new Set(['admin', 'manager', 'company_manager', 'team_leader', 'supervisor', 'office_manager', 'product_manager', 'commercial_supervisor', 'commercial_team_leader', 'office_employee', 'office_hr']);

// GET /api/targets?repType=scientific&repId=1&month=5&year=2026
export async function getTargets(req, res, next) {
  try {
    const { repType, repId, month, year } = req.query;
    if (!repType || !repId || !month || !year)
      return res.status(400).json({ error: 'repType, repId, month, year required' });

    const targets = await prisma.repItemTarget.findMany({
      where: {
        repType,
        repId: parseInt(repId),
        month: parseInt(month),
        year:  parseInt(year),
      },
      include: { item: { select: { id: true, name: true } } },
      orderBy: { item: { name: 'asc' } },
    });
    const own = await sharedTargetsForViewer(repType, parseInt(repId), targets, req.user?.id);
    // تيم ليدر بلا تارگت معيَّن له ⇒ تارگته = مجموع تارگتات مندوبيه لكل ايتم (طلب 2026-12-10).
    if (req.query.teamFallback === '1' && repType === 'scientific' && !own.some(t => t.target > 0)) {
      const team = await teamFallbackTargets(parseInt(repId), parseInt(month), parseInt(year), req.user?.id);
      if (team) return res.json({ success: true, data: team.targets, teamFallback: { members: team.members } });
    }
    res.json({ success: true, data: own });
  } catch (e) { next(e); }
}

/** مجموع تارگتات مندوبي التيم ليدر (UserManagerAssignment) لكل ايتم — null إن لم يكن تيم ليدر أو لا تارگت لفريقه. */
async function teamFallbackTargets(leaderRepId, month, year, viewerId) {
  const leader = await prisma.user.findFirst({ where: { linkedRepId: leaderRepId, role: 'team_leader' }, select: { id: true } });
  if (!leader) return null;
  const subs = await prisma.userManagerAssignment.findMany({ where: { managerId: leader.id }, select: { userId: true } });
  if (!subs.length) return null;
  const users = await prisma.user.findMany({
    where: { id: { in: subs.map(s => s.userId) }, isActive: true, role: 'scientific_rep', linkedRepId: { not: null } },
    select: { linkedRepId: true },
  });
  const memberIds = [...new Set(users.map(u => u.linkedRepId))].filter(id => id !== leaderRepId);
  if (!memberIds.length) return null;
  const rows = await prisma.repItemTarget.findMany({
    where: { repType: 'scientific', repId: { in: memberIds }, month, year, target: { gt: 0 } },
    include: { item: { select: { id: true, name: true } } },
  });
  const byItem = new Map();
  const counted = new Set();
  for (const id of memberIds) {
    const mine = await sharedTargetsForViewer('scientific', id, rows.filter(r => r.repId === id), viewerId);
    if (mine.length) counted.add(id);
    for (const t of mine) {
      const cur = byItem.get(t.itemId);
      if (cur) cur.target += t.target;
      else byItem.set(t.itemId, { itemId: t.itemId, item: t.item, target: t.target });
    }
  }
  if (!byItem.size) return null;
  const targets = [...byItem.values()].sort((a, b) => String(a.item?.name ?? '').localeCompare(String(b.item?.name ?? '')));
  return { targets, members: counted.size };
}

/** مدير مندوب مشترك يرى تارگت ايتماته هو من تارگتات المندوب. */
async function sharedTargetsForViewer(repType, repId, targets, viewerId) {
  if (repType !== 'scientific') return targets;
  const allowed = await sharedRepItemsForViewer(repId, viewerId);
  return allowed ? targets.filter(t => allowed.has(t.itemId)) : targets;
}

// GET /api/targets/all?repType=scientific&repId=1
// Returns all targets for a rep across all periods
export async function getAllTargetsForRep(req, res, next) {
  try {
    const { repType, repId } = req.query;
    if (!repType || !repId)
      return res.status(400).json({ error: 'repType, repId required' });

    const targets = await prisma.repItemTarget.findMany({
      where: { repType, repId: parseInt(repId) },
      include: { item: { select: { id: true, name: true } } },
      orderBy: [{ year: 'desc' }, { month: 'desc' }, { item: { name: 'asc' } }],
    });
    res.json({ success: true, data: await sharedTargetsForViewer(repType, parseInt(repId), targets, req.user?.id) });
  } catch (e) { next(e); }
}

// PUT /api/targets — batch upsert targets for a rep/period
// body: { repType, repId, month, year, targets: [{ itemId, target }] }
export async function upsertTargets(req, res, next) {
  try {
    const { repId, month, year, targets } = req.body;
    if (!req.body.repType || !repId || !month || !year || !Array.isArray(targets))
      return res.status(400).json({ error: 'repType, repId, month, year, targets[] required' });

    // معرّف سالب = عمود مدير شركة (راجع targetKeyOf)
    const { repType, repId: rid } = targetKeyOf(req.body.repType, parseInt(repId));
    const m   = parseInt(month);
    const y   = parseInt(year);

    if (repType === 'scientific') {
      const allowed = await sharedRepItemsForViewer(rid, req.user?.id);
      if (allowed && targets.some(t => !allowed.has(parseInt(t.itemId)))) {
        return res.status(403).json({ error: 'هذا الايتم يتبع مدير الشركة الأخرى لهذا المندوب المشترك' });
      }
    }

    const ops = targets.map(t =>
      prisma.repItemTarget.upsert({
        where: {
          repType_repId_itemId_month_year: {
            repType, repId: rid, itemId: parseInt(t.itemId), month: m, year: y,
          },
        },
        create: { repType, repId: rid, itemId: parseInt(t.itemId), month: m, year: y, target: parseFloat(t.target) || 0 },
        update: { target: parseFloat(t.target) || 0 },
      })
    );

    await prisma.$transaction(ops);
    res.json({ success: true });
  } catch (e) { next(e); }
}

// DELETE /api/targets/:id
export async function deleteTarget(req, res, next) {
  try {
    const id = parseInt(req.params.id);
    await prisma.repItemTarget.delete({ where: { id } });
    res.json({ success: true });
  } catch (e) { next(e); }
}

// GET /api/targets/mine?month=5&year=2026
// Returns targets for the currently logged-in scientific rep
export async function getMyTargets(req, res, next) {
  try {
    const userId = req.user?.id;
    if (!userId) return res.status(401).json({ error: 'غير مصرح' });

    // Resolve (and auto-create if missing) the scientific rep linked to this user —
    // without this, a rep's first login before any manager opened the reps list
    // would see an empty target list even though one may already be set for them.
    const repId = await resolveMyRepId(userId);
    if (!repId) return res.json({ success: true, data: [] });

    const now = new Date();
    const month = req.query.month ? parseInt(req.query.month) : now.getMonth() + 1;
    const year  = req.query.year  ? parseInt(req.query.year)  : now.getFullYear();

    const targets = await prisma.repItemTarget.findMany({
      where: { repType: 'scientific', repId, month, year },
      include: { item: { select: { id: true, name: true } } },
      orderBy: { item: { name: 'asc' } },
    });
    res.json({ success: true, data: targets, repId, month, year });
  } catch (e) { next(e); }
}

// GET /api/targets/matrix?repType=scientific&month=10&year=2026&repIds=1,2,3
// جدول المندوبين × الايتمات لشهر واحد بطلب واحد: كل التارگتات المحفوظة + نطاق
// ايتمات كل مندوب علمي (نفس resolveSciRepItemIds الذي تعرض به الصفحة جدول
// المندوب الواحد). scope=null ⇒ المندوب يحمل كل الايتمات.
export async function getTargetsMatrix(req, res, next) {
  try {
    const { repType } = req.query;
    const month = parseInt(req.query.month);
    const year  = parseInt(req.query.year);
    const repIds = String(req.query.repIds || '').split(',').map(Number).filter(Number.isInteger);
    if (!repType || !month || !year)
      return res.status(400).json({ error: 'repType, month, year required' });
    if (repIds.length === 0) return res.json({ success: true, data: { targets: [], scopes: {}, scopeItems: [] } });

    const rows = await prisma.repItemTarget.findMany({
      where: {
        month, year,
        OR: [
          { repType, repId: { in: repIds.filter(id => id > 0) } },
          { repType: MANAGER_REP_TYPE, repId: { in: repIds.filter(id => id < 0).map(id => -id) } },
        ],
      },
      select: { repType: true, repId: true, itemId: true, target: true, item: { select: { id: true, name: true } } },
    });
    // مدير مندوب مشترك: عمود ذلك المندوب بايتمات هذا المدير فقط.
    const shared = repType === 'scientific' && req.user?.role === 'company_manager'
      ? (await loadSharedRepScopes(req.user.id)).byRep
      : new Map();
    const targets = rows
      .filter(t => t.repType === MANAGER_REP_TYPE || !shared.has(t.repId) || shared.get(t.repId).has(t.itemId))
      .map(({ repType: type, ...t }) => (type === MANAGER_REP_TYPE ? { ...t, repId: -t.repId } : t));

    const scopes = {};
    const scopeItemIds = new Set();
    if (repType === 'scientific') {
      const resolved = await Promise.all(repIds.map(id => (id < 0
        ? resolveEffectiveItemIds(-id).catch(() => null)
        : resolveSciRepItemIds(id).then(r => r.itemIds).catch(() => null))));
      repIds.forEach((id, i) => {
        const allowed = shared.get(id);
        scopes[id] = allowed ? (resolved[i] ?? [...allowed]).filter(x => allowed.has(x)) : resolved[i];
        scopes[id]?.forEach(x => scopeItemIds.add(x));
      });
    } else {
      repIds.forEach(id => { scopes[id] = null; });
    }
    const scopeItems = scopeItemIds.size
      ? await prisma.item.findMany({
          where: { id: { in: [...scopeItemIds] }, isTemp: false },
          select: { id: true, name: true },
        })
      : [];

    res.json({ success: true, data: { targets, scopes, scopeItems } });
  } catch (e) { next(e); }
}

// GET /api/targets/people — كل من يُعيَّن له تارگت في نظر هذا المستخدم (يشمل مدراء الشركات)
export async function getTargetPeople(req, res, next) {
  try {
    res.json({ success: true, data: await listTargetPeople(req.user) });
  } catch (e) { next(e); }
}

// GET /api/targets/actuals?id=5&month=11&year=2026&fileIds=1,2 — التارگت مقابل المبيع النت لشخص
// معرّف سالب = مدير شركة. غير الإدارة يرى نفسه فقط مهما أرسل.
export async function getActuals(req, res, next) {
  try {
    const month = parseInt(req.query.month);
    const year  = parseInt(req.query.year);
    if (!(month >= 1 && month <= 12) || !year)
      return res.status(400).json({ error: 'month, year required' });

    const columnId = TARGET_MANAGER_ROLES.has(req.user?.role)
      ? parseInt(req.query.id)
      : await resolveMyRepId(req.user.id);
    if (!columnId) return res.status(400).json({ error: 'id required' });

    const fileIds = String(req.query.fileIds || '').split(',').map(Number).filter(n => n > 0);
    const data = await getTargetActuals(columnId, {
      month, year,
      fileIds: fileIds.length ? fileIds : null,
      range: monthToRange(`${year}-${String(month).padStart(2, '0')}`),
    }, req.user?.id ?? null);
    res.json({ success: true, data });
  } catch (e) { next(e); }
}
