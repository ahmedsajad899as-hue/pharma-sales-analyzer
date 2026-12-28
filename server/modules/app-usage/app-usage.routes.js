// ════════════════════════════════════════════════════════════════════════════
// «سجل الدخول والاستخدام» — من دخل، متى، ماذا استخدم، ومن صاحب الحساب.
//   /api/sa/app-usage : الماستر أدمن، كل الحسابات.
//   /api/app-usage    : موظف مكتب فُعّلت له ميزة app_usage (اشتراك)، حسابات مكتبه فقط.
// ════════════════════════════════════════════════════════════════════════════
import { Router } from 'express';
import prisma from '../../lib/prisma.js';
import { userFeatureOn } from '../../lib/userFeatures.js';
import { IRAQ_PROVINCES } from '../../lib/provinces.js';
import { requireMasterAdmin } from '../../middleware/superAdminMiddleware.js';
import { buildSessions, summarizeSessions, deviceLabel, parseRange, provincesOf, surveyByUser, geoStates, geoFixNotable, geoTried, mainCompanyOf, GEO_ACTIONS, DAY_MS } from './app-usage.logic.js';

export const FEATURE_KEY = 'app_usage';
const LOG = { userId: true, action: true, module: true, details: true, ipAddress: true, userAgent: true, deviceId: true, createdAt: true };
const OWNER = {
  id: true, username: true, displayName: true, role: true, phone: true, isActive: true, createdAt: true, permissions: true,
  linkedRep: { select: { repKind: true } },
  office: { select: { name: true } },
  provinceAssignments: { select: { province: { select: { name: true } } } },
  subProvinceAssignments: { select: { subProvince: { select: { province: { select: { name: true } } } } } },
  areaAssignments: { select: { area: { select: { province: { select: { name: true } } } } } },
  companyAssignments: { select: { isPrimary: true, company: { select: { name: true } } } },
};
const nameOf = (u) => u.displayName || u.username;
const ownerOf = (u) => ({
  id: u.id, name: nameOf(u), username: u.username, role: u.role, repKind: u.linkedRep?.repKind ?? null,
  phone: u.phone, isActive: u.isActive, createdAt: u.createdAt, office: u.office?.name ?? null, provinces: provincesOf(u),
  companies: [...u.companyAssignments].sort((a, b) => Number(b.isPrimary) - Number(a.isPrimary)).map(c => c.company.name),
  mainCompany: mainCompanyOf(u),
});

/** ما أدخله كل مستخدم في سيرفي المندوب (سجلاته هو، لا ما أكّده من سجلات زملائه). */
async function surveyStats(userIds, range) {
  const q = (extra) => prisma.repFieldSurveyEntry.groupBy({
    by: ['userId', 'kind'], where: { userId: { in: userIds }, kind: { in: ['doctor', 'pharmacy'] }, ...extra },
    _count: { _all: true }, _max: { createdAt: true },
  });
  return surveyByUser(...await Promise.all([q({}), q({ createdAt: { gte: range.start, lt: range.end } })]));
}

/** حالة الموقع لكل مستخدم: فشل قائم خلال 90 يوماً، أو إصلاح خلال 7 أيام. */
async function geoByUser(where) {
  const rows = await prisma.activityLog.findMany({
    where: { ...where, action: { in: GEO_ACTIONS }, createdAt: { gte: new Date(Date.now() - 90 * DAY_MS) } },
    select: { userId: true, action: true, details: true, createdAt: true },
  });
  const states = geoStates(rows);
  for (const [id, g] of states) if (!g.failing && Date.now() - g.fixedAt.getTime() > 7 * DAY_MS) states.delete(id);
  return states;
}

/** آخر نجاح معروف لتحديد الموقع لكل مستخدم: إشارة geo_ok أو تأكيد اسم مع موقعه. */
async function geoOkByUser(userIds) {
  const by = { by: ['userId'], _max: { createdAt: true } };
  const [pings, confirms] = await Promise.all([
    prisma.activityLog.groupBy({ ...by, where: { userId: { in: userIds }, action: 'geo_ok' } }),
    prisma.repFieldSurveyConfirmation.groupBy({ ...by, where: { userId: { in: userIds }, latitude: { not: null } } }),
  ]);
  const out = new Map();
  for (const { userId, _max } of [...pings, ...confirms]) if (!out.has(userId) || _max.createdAt > out.get(userId)) out.set(userId, _max.createdAt);
  return out;
}
const geoOf = (u, geo, okAt, survey) => ({
  geo: geo.get(u.id) ?? null, geoOkAt: okAt.get(u.id) ?? null,
  geoTried: geoTried({
    role: u.role, surveyOn: userFeatureOn(u, 'rep_field_survey'), geo: geo.get(u.id), okAt: okAt.get(u.id), hasEntry: survey.has(u.id),
  }),
});

/** من تصلّح عنده الموقع — للتبليغ (GeoFixedNotice). */
async function geoFixed(req, res) {
  const states = [...await geoByUser({ user: { is: req.usageScope } })].filter(([id, g]) => id && geoFixNotable(g));
  const users = states.length ? await prisma.user.findMany({
    where: { id: { in: states.map(([id]) => id) } }, select: { id: true, displayName: true, username: true },
  }) : [];
  const names = new Map(users.map(u => [u.id, nameOf(u)]));
  res.json({
    success: true,
    data: states.map(([id, g]) => ({ id, name: names.get(id), fixedAt: g.fixedAt, reason: g.reason })).sort((a, b) => b.fixedAt - a.fixedAt),
  });
}

async function overview(req, res) {
  const range = parseRange(req.query.from, req.query.to);
  const users = await prisma.user.findMany({ where: req.usageScope, select: OWNER });
  const [logs, last, survey, geo, okAt] = await Promise.all([
    prisma.activityLog.findMany({
      where: { user: { is: req.usageScope }, createdAt: { gte: range.start, lt: range.end } }, select: LOG,
    }),
    // آخر ظهور على الإطلاق، بلا قيد الفترة — لنعرف منذ متى لم يدخل الغائب
    prisma.activityLog.groupBy({
      by: ['userId'], _max: { createdAt: true },
      where: { user: { is: req.usageScope }, NOT: [{ action: { startsWith: 'SA ' } }, { action: 'quick_login_blocked' }] },
    }),
    surveyStats(users.map(u => u.id), range),
    geoByUser({ user: { is: req.usageScope } }),
    geoOkByUser(users.map(u => u.id)),
  ]);
  const byUser = new Map();
  for (const r of logs) { if (!byUser.has(r.userId)) byUser.set(r.userId, []); byUser.get(r.userId).push(r); }
  const lastBy = new Map(last.map(l => [l.userId, l._max.createdAt]));
  const rows = users.map(u => ({
    ...ownerOf(u), lastSeenAt: lastBy.get(u.id) ?? null, survey: survey.get(u.id) ?? null, ...geoOf(u, geo, okAt, survey), ...summarizeSessions(buildSessions(byUser.get(u.id) ?? [])),
  })).sort((a, b) => new Date(b.lastSeenAt ?? 0) - new Date(a.lastSeenAt ?? 0));
  res.json({ success: true, data: { from: range.from, to: range.to, users: rows, provinces: IRAQ_PROVINCES.map(p => ({ name: p.name, aliases: p.aliases })) } });
}

async function detail(req, res) {
  const id = parseInt(req.params.userId, 10);
  if (!Number.isInteger(id)) return res.status(400).json({ error: 'حساب غير صالح' });
  const user = await prisma.user.findFirst({
    where: { AND: [{ id }, req.usageScope] },
    select: { ...OWNER, managersOfUser: { select: { manager: { select: { displayName: true, username: true } } } } },
  });
  if (!user) return res.status(404).json({ error: 'الحساب غير موجود' });

  const range = parseRange(req.query.from, req.query.to);
  const [logs, devices, survey, confirmed, geo, okAt] = await Promise.all([
    prisma.activityLog.findMany({ where: { userId: id, createdAt: { gte: range.start, lt: range.end } }, select: LOG }),
    prisma.activityLog.groupBy({
      by: ['deviceId'], where: { userId: id, deviceId: { not: null }, action: { not: 'quick_login_blocked' } },
      _min: { createdAt: true }, _max: { createdAt: true }, orderBy: { _max: { createdAt: 'desc' } }, take: 20,
    }),
    surveyStats([id], range),
    prisma.repFieldSurveyConfirmation.count({ where: { userId: id, source: 'confirm' } }),
    geoByUser({ userId: id }),
    geoOkByUser([id]),
  ]);
  const ids = devices.map(d => d.deviceId);
  // نفس الجهاز بحسابات أخرى: يكشف من يستخدم أكثر من حساب
  const [shared, agents] = ids.length ? await Promise.all([
    prisma.activityLog.findMany({
      where: { deviceId: { in: ids }, userId: { not: id }, action: { not: 'quick_login_blocked' }, user: { is: req.usageScope } },
      distinct: ['deviceId', 'userId'], select: { deviceId: true, user: { select: { id: true, displayName: true, username: true } } },
    }),
    prisma.activityLog.findMany({
      where: { deviceId: { in: ids }, userId: id, userAgent: { not: null } },
      distinct: ['deviceId'], orderBy: { createdAt: 'desc' }, select: { deviceId: true, userAgent: true, ipAddress: true },
    }),
  ]) : [[], []];

  res.json({
    success: true,
    data: {
      from: range.from, to: range.to,
      owner: { ...ownerOf(user), managers: user.managersOfUser.map(m => nameOf(m.manager)) },
      survey: survey.get(id) ?? null, confirmed, ...geoOf(user, geo, okAt, survey),
      sessions: buildSessions(logs),
      blocked: logs.filter(r => r.action === 'quick_login_blocked')
        .map(r => ({ at: r.createdAt, device: deviceLabel(r.userAgent), ip: r.ipAddress })).sort((a, b) => b.at - a.at),
      devices: devices.map(d => {
        const a = agents.find(x => x.deviceId === d.deviceId);
        return {
          id: d.deviceId, label: deviceLabel(a?.userAgent) ?? 'جهاز غير معروف', ip: a?.ipAddress ?? null,
          firstAt: d._min.createdAt, lastAt: d._max.createdAt,
          alsoUsedBy: shared.filter(s => s.deviceId === d.deviceId).map(s => ({ id: s.user.id, name: nameOf(s.user) })),
        };
      }),
    },
  });
}

const safe = (fn) => async (req, res) => {
  try { await fn(req, res); } catch (e) {
    console.error('[app-usage]', e);
    res.status(500).json({ error: 'تعذّر جلب سجل الاستخدام' });
  }
};

function build(gate) {
  const r = Router();
  r.use(gate);
  r.get('/', safe(overview));
  r.get('/geo-fixed', safe(geoFixed)); // قبل /:userId
  r.get('/:userId', safe(detail));
  return r;
}

export const appUsageSaRoutes = build((req, res, next) => requireMasterAdmin(req, res, () => { req.usageScope = {}; next(); }));

export const appUsageRoutes = build(async (req, res, next) => {
  try {
    const u = req.user?.id ? await prisma.user.findUnique({
      where: { id: req.user.id }, select: { isActive: true, role: true, officeId: true, permissions: true },
    }) : null;
    if (!u?.isActive || u.role !== 'office_employee' || !u.officeId || !userFeatureOn(u, FEATURE_KEY, { optIn: true })) {
      return res.status(403).json({ error: 'صفحة «سجل الدخول» غير مفعّلة لحسابك.' });
    }
    req.usageScope = { officeId: u.officeId };
    next();
  } catch (e) {
    console.error('[app-usage]', e);
    res.status(500).json({ error: 'تعذّر جلب سجل الاستخدام' });
  }
});
