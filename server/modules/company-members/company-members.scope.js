// ════════════════════════════════════════════════════════════════════════════
// شركات وايتمات المستخدمين من صفحة «المستخدمين» (طلب 2026-12-25):
//   • مدير الشركة: لنفسه ولمن تحته. موظفو المكتب: لمدراء الشركات والمندوبين والتيم ليدرية.
//   • الخيارات = كل شركات المكتب وكتالوجاتها.
//   • «تعميم»: شركات وايتمات المدير على تيمه بضغطة واحدة (القواعد في scope.rules.js).
// الكتابة بمعالجات السوبر أدمن نفسها، فيظهر التعديل عنده وفي كل الصفحات.
// ════════════════════════════════════════════════════════════════════════════

import prisma from '../../lib/prisma.js';
import { PHARMACY_KIND } from '../../lib/pharmacyRep.js';
import { normalizeItemKey } from '../../lib/itemResolver.js';
import { companyNamesFromRows } from '../../lib/rawCompany.js';
import { provinceLeaderIds } from '../../lib/provinceScope.js';
import { setUserCompanies, setUserItems } from '../admin-users/admin-users.controller.js';
import { resolveSciRepItemIds } from '../scientific-reps/scientific-reps.service.js';
import { canManage, companyManagerMemberIds } from './company-members.controller.js';
import { runSaHandler, idList, httpError } from './company-members.create.js';
import { BROADCAST_ROLES, broadcastMode, broadcastScope, editedItems, sameSet } from './scope.rules.js';

const OFFICE_ROLES = new Set(['office_manager', 'office_hr', 'office_employee']);
/** حسابات المكتب تأخذ كل شركاته تلقائياً — لا تُعدَّل يدوياً. */
const AUTO_ROLES = new Set([...OFFICE_ROLES, 'admin', 'super_admin']);
const nameOf = (u) => u.displayName || u.username;
const isMarketer = (u) => u.linkedRep?.repKind === PHARMACY_KIND;

const SCOPE_SELECT = {
  id: true, username: true, displayName: true, role: true, isActive: true, officeId: true, linkedRepId: true,
  autoBroadcastScope: true,
  linkedRep: { select: { repKind: true } },
  companyAssignments: { select: { companyId: true, isPrimary: true, company: { select: { name: true } } } },
  itemAssignments: { select: { itemId: true } },
};
const scopeOf = (u) => ({
  companyIds: u.companyAssignments.map(c => c.companyId),
  itemIds: u.itemAssignments.map(i => i.itemId),
  primaryCompanyId: u.companyAssignments.find(c => c.isPrimary)?.companyId ?? null,
});

const wrap = (fn) => async (req, res, next) => {
  try { await fn(req, res); }
  catch (err) {
    if (err.status) return res.status(err.status).json({ error: err.message });
    next(err);
  }
};

/** المُعدِّل + صاحب الحساب بعد فحص الصلاحية والمكتب. */
async function loadTarget(req) {
  const userId = Number(req.params.userId);
  if (!Number.isInteger(userId)) throw httpError(400, 'معرّف مستخدم غير صالح.');
  const me = await prisma.user.findUnique({ where: { id: req.user.id }, select: { id: true, role: true, officeId: true, isActive: true } });
  if (!me?.isActive) throw httpError(403, 'حسابك غير نشط.');
  if (!me.officeId) throw httpError(400, 'حسابك غير مربوط بمكتب — يحدّده السوبر أدمن أولاً.');
  const self = userId === me.id;
  // الأدوار المكتبية ومدير الشركة فقط؛ حساب نفسه لمدير الشركة وحده
  if (!OFFICE_ROLES.has(me.role) && me.role !== 'company_manager') throw httpError(403, 'هذا التعديل لمدير الشركة وإدارة المكتب.');
  if (self ? me.role !== 'company_manager' : !(await canManage({ id: me.id, role: me.role }, userId))) {
    throw httpError(403, 'ليس لديك صلاحية لتعديل هذا المستخدم.');
  }
  const target = await prisma.user.findUnique({ where: { id: userId }, select: SCOPE_SELECT });
  if (!target) throw httpError(404, 'المستخدم غير موجود.');
  if (target.officeId != null && target.officeId !== me.officeId) throw httpError(403, 'هذا الحساب ليس من مكتبك.');
  if (AUTO_ROLES.has(target.role)) throw httpError(400, 'هذا الحساب يأخذ كل شركات المكتب تلقائياً.');
  return { me, target, self };
}

/** شركات المكتب وكتالوجاتها. */
async function officeCatalog(officeId) {
  const companies = await prisma.scientificCompany.findMany({ where: { officeId }, select: { id: true, name: true }, orderBy: { name: 'asc' } });
  const rows = await prisma.item.findMany({
    where: { scientificCompanyId: { in: companies.map(c => c.id) }, isTemp: false },
    select: { id: true, name: true, scientificCompanyId: true }, orderBy: { name: 'asc' },
  });
  return { companies, items: rows.map(i => ({ id: i.id, name: i.name, companyId: i.scientificCompanyId })) };
}

/**
 * ايتمات «طابور المراجعة» عند السوبر أدمن (isTemp): استُخرجت من ملفات مستخدمي المكتب ولم تُعيَّن
 * لشركة ولم تُدمج بعد. من يختارها تبقى معه بعد القرار: التعيين لشركة يُبقي الصف نفسه، والدمج
 * ينقل التعيين للايتم الهدف (mergeItemInto).
 * كل مستخدم رفع الاسم له صفّه: تُجمع بالاسم المطبَّع، وما له مثيل في كتالوج المكتب لا يُعرض.
 * @returns {Promise<Map<string, {id:number, name:string}[]>>} الاسم المطبَّع ← صفوفه
 */
async function pendingItems(officeId, catalog) {
  const rows = await prisma.item.findMany({
    where: { isTemp: true, user: { is: { OR: [{ officeId }, { companyAssignments: { some: { company: { officeId } } } }] } } },
    select: { id: true, name: true }, orderBy: { id: 'asc' },
  });
  const known = new Set(catalog.map(i => normalizeItemKey(i.name || '')));
  const byKey = new Map();
  for (const r of rows) {
    const key = normalizeItemKey(r.name || '');
    if (!key || known.has(key)) continue;
    if (!byKey.has(key)) byKey.set(key, []);
    byKey.get(key).push(r);
  }
  return byKey;
}

/** اسم الشركة كما ورد في ملف كل ايتم (عيّنة صفوف) — يساعد المدير على معرفة ايتماته. للعرض فقط. */
async function fileCompanies(ids) {
  if (!ids.length) return new Map();
  try {
    const rows = await prisma.$queryRaw`
      SELECT t.id AS "itemId", s."rawData" FROM unnest(${ids}::int[]) AS t(id)
      CROSS JOIN LATERAL (SELECT "rawData" FROM sales WHERE "itemId" = t.id AND "rawData" IS NOT NULL LIMIT 5) s`;
    const raw = new Map();
    for (const r of rows) raw.set(r.itemId, [...(raw.get(r.itemId) ?? []), r.rawData]);
    return new Map([...raw].map(([id, list]) => [id, companyNamesFromRows(list).join(' / ')]));
  } catch (e) { console.warn('[member-scope] file companies:', e.message); return new Map(); }
}

/** هل لهذا الحساب شركة رئيسية (تحدد تيمه)؟ المسوّق ومدير المنتج وقائد المحافظة: لا. */
async function usesPrimary(target) {
  return !isMarketer(target) && target.role !== 'product_manager' && !(await provinceLeaderIds()).has(target.id);
}

async function buildState({ me, target }) {
  const [{ companies, items }, primary] = await Promise.all([officeCatalog(me.officeId), usesPrimary(target)]);
  const cur = scopeOf(target);
  const waiting = await pendingItems(me.officeId, items);
  const officeIds = new Set(companies.map(c => c.id));
  let mode = 'list';
  let shown = cur.itemIds;
  if (!cur.itemIds.length) {
    mode = 'all';
    shown = items.filter(i => cur.companyIds.includes(i.companyId)).map(i => i.id);
    // مندوب علمي بلا تحديد = ايتمات مديره لا كل ايتمات شركاته
    if (target.role === 'scientific_rep' && target.linkedRepId && !isMarketer(target)) {
      const { itemIds } = await resolveSciRepItemIds(target.linkedRepId);
      if (itemIds) { mode = 'manager'; shown = itemIds; }
    }
  }
  // صف واحد لكل اسم منتظر: المعيَّن له إن وُجد، وإلا الأقدم
  const has = new Set(shown);
  const pending = [...waiting.values()].map(rows => rows.find(r => has.has(r.id)) ?? rows[0])
    .sort((a, b) => a.name.localeCompare(b.name, 'ar'));
  const listed = new Set([...items, ...pending].map(i => i.id));
  shown = shown.filter(id => listed.has(id));
  // كل صفوف الاسم المنتظر «مرئية»: إلغاء تأشيره يزيل نسخه أيضاً
  const visible = new Set([...items, ...[...waiting.values()].flat()].map(i => i.id));
  return {
    companies, items, pending, visible, officeIds, mode, shown, cur, usesPrimary: primary,
    companyIds: cur.companyIds.filter(id => officeIds.has(id)),
    otherCompanies: target.companyAssignments.filter(c => !officeIds.has(c.companyId)),
  };
}

/**
 * ايتمات المكتب المعيّنة لمدراء شركات آخرين: { itemId: ['اسم المدير', …] } — تنبيه عند تعديل
 * ايتمات مدير (ملكية الايتم للتيم = قائمة المدير الصريحة، نفس itemOwnerManager.js).
 * المطابقة بالاسم المطبَّع أيضاً: نفس الدواء قد يكون في كتالوج شركتين.
 * مدراء المسوقين خارجها: ايتماتهم مشتركة مع العلميين بطبيعتها.
 */
async function itemsOfOtherManagers(target, officeId, items) {
  if (target.role !== 'company_manager' || isMarketer(target)) return {};
  const managers = await prisma.user.findMany({
    where: { officeId, role: 'company_manager', isActive: true, id: { not: target.id } },
    select: { id: true, username: true, displayName: true, linkedRep: { select: { repKind: true } }, itemAssignments: { select: { itemId: true, item: { select: { name: true } } } } },
    orderBy: { id: 'asc' },
  });
  const own = managers.filter(m => !isMarketer(m)).map(m => ({
    name: nameOf(m), ids: new Set(m.itemAssignments.map(a => a.itemId)),
    keys: new Set(m.itemAssignments.map(a => normalizeItemKey(a.item.name || '')).filter(Boolean)),
  }));
  const out = {};
  for (const i of items) {
    const key = normalizeItemKey(i.name || '');
    const names = own.filter(m => m.ids.has(i.id) || (key && m.keys.has(key))).map(m => m.name);
    if (names.length) out[i.id] = names;
  }
  return out;
}

/** GET /api/company-members/:userId/scope */
export const getMemberScope = wrap(async (req, res) => {
  const t = await loadTarget(req);
  const s = await buildState(t);
  const [itemManagers, inFile] = await Promise.all([
    itemsOfOtherManagers(t.target, t.me.officeId, [...s.items, ...s.pending]), fileCompanies(s.pending.map(i => i.id)),
  ]);
  res.json({
    success: true, self: t.self,
    companies: s.companies, items: s.items,
    // بانتظار قرار السوبر أدمن (شركة أو دمج)
    pending: s.pending.map(i => ({ id: i.id, name: i.name, fileCompany: inFile.get(i.id) || null })),
    companyIds: s.companyIds, itemIds: s.shown, mode: s.mode,
    usesPrimary: s.usesPrimary, primaryCompanyId: s.usesPrimary ? s.cur.primaryCompanyId : null,
    // الشركة الرئيسية تحدد مدير المندوب وتيمه: يغيّرها المكتب لا مدير الشركة
    canSetPrimary: s.usesPrimary && t.me.role !== 'company_manager',
    otherCompanies: s.otherCompanies.map(c => c.company.name),
    itemManagers,
  });
});

/** يكتب الايتمات ثم الشركات (تسجيل فريق المحافظة عند حفظ الشركات يقرأ الايتمات). */
async function writeScope(target, next) {
  const before = scopeOf(target);
  const run = async (handler, body) => {
    try { return (await runSaHandler(handler, target.id, body)).ok; }
    catch (e) { console.error('[member-scope]', target.id, e.message); return false; }
  };
  if (next.itemIds && !(await run(setUserItems, { itemIds: next.itemIds }))) return false;
  if (next.companyIds && !(await run(setUserCompanies, { companyIds: next.companyIds, primaryCompanyId: next.primaryCompanyId }))) {
    if (next.itemIds) await run(setUserItems, { itemIds: before.itemIds });
    return false;
  }
  return true;
}

async function logChange(userId, details) {
  await prisma.activityLog.create({
    data: { userId, action: 'rep_profile_update', module: 'company-members', details: JSON.stringify(details) },
  }).catch(e => console.warn('[member-scope] activity log failed (non-fatal):', e.message));
}

/** ما تعرضه القائمة بعد الحفظ. */
async function savedView(userId) {
  const u = await prisma.user.findUnique({ where: { id: userId }, select: SCOPE_SELECT });
  return {
    companies: u.companyAssignments.map(c => ({ id: c.companyId, name: c.company.name, isPrimary: c.isPrimary })),
    itemCount: u.itemAssignments.length,
  };
}

/** PUT /api/company-members/:userId/scope { companyIds, itemIds, primaryCompanyId? } */
export const setMemberScope = wrap(async (req, res) => {
  const t = await loadTarget(req);
  const s = await buildState(t);
  const b = req.body ?? {};
  if (!Array.isArray(b.companyIds) || !Array.isArray(b.itemIds)) throw httpError(400, 'بيانات غير مكتملة — حدّث الصفحة وحاول مرة أخرى.');
  const picked = idList(b.companyIds);
  const wanted = idList(b.itemIds);
  if (!picked.length) throw httpError(400, 'اختر شركة واحدة على الأقل.');
  if (picked.some(id => !s.officeIds.has(id))) throw httpError(400, 'بعض الشركات المختارة ليست من شركات مكتبك.');
  if (wanted.some(id => !s.visible.has(id))) throw httpError(400, 'بعض الايتمات المختارة تغيّرت (دُمجت أو حُذفت) — أعد فتح النافذة.');

  const catalog = s.items.filter(i => picked.includes(i.companyId)).map(i => i.id);
  // قائمة فارغة تعني «كل الايتمات» لا «بلا ايتمات»، فلا تُحفظ من إلغاء التأشير
  if (!wanted.length && s.shown.length) throw httpError(400, 'اختر ايتماً واحداً على الأقل.');
  const itemIds = editedItems({ mode: s.mode, stored: s.cur.itemIds, shown: s.shown, wanted, visible: s.visible, catalog });

  const companyIds = [...s.otherCompanies.map(c => c.companyId), ...picked];
  let primaryCompanyId = s.cur.primaryCompanyId;
  if (s.usesPrimary) {
    if (t.me.role === 'company_manager') {
      if (primaryCompanyId != null && !companyIds.includes(primaryCompanyId)) {
        const name = t.target.companyAssignments.find(c => c.companyId === primaryCompanyId)?.company.name ?? '';
        throw httpError(400, `«${name}» هي الشركة الرئيسية لهذا الحساب ولا تُزال من هنا — يغيّرها موظف المكتب.`);
      }
    } else if (picked.includes(Number(b.primaryCompanyId))) primaryCompanyId = Number(b.primaryCompanyId);
    if (!companyIds.includes(primaryCompanyId)) primaryCompanyId = picked[0];
  }
  const companiesChanged = !sameSet(companyIds, s.cur.companyIds) || (s.usesPrimary && primaryCompanyId !== s.cur.primaryCompanyId);

  if (companiesChanged || itemIds) {
    const ok = await writeScope(t.target, { itemIds, ...(companiesChanged ? { companyIds, primaryCompanyId } : {}) });
    if (!ok) return res.status(500).json({ error: 'تعذّر الحفظ — لم يتغيّر شيء. حاول مرة أخرى.' });
    const names = new Map([...s.companies.map(c => [c.id, c.name]), ...s.otherCompanies.map(c => [c.companyId, c.company.name])]);
    await logChange(t.me.id, {
      targetUserId: t.target.id,
      added: companyIds.filter(id => !s.cur.companyIds.includes(id)).map(id => names.get(id)),
      removed: s.cur.companyIds.filter(id => !companyIds.includes(id)).map(id => names.get(id)),
      ...(itemIds ? { itemsFrom: s.cur.itemIds.length, itemsTo: itemIds.length } : {}),
      before: s.cur,
    });
  }
  // «التعميم التلقائي» مفعّل: التعديل ينتقل للتيم الآن. فشله لا يُلغي حفظ المدير
  const auto = companiesChanged || itemIds ? await autoBroadcast(t.me.id, t.target) : null;
  res.json({ success: true, ...(await savedView(t.target.id)), ...(auto ? { auto } : {}) });
});

// ── تعميم ───────────────────────────────────────────────────────────────────

async function buildBroadcast(req) {
  const { me, target: manager } = await loadTarget(req);
  if (manager.role !== 'company_manager') throw httpError(400, 'التعميم من حساب مدير شركة فقط.');
  const mine = scopeOf(manager);
  if (!mine.companyIds.length) throw httpError(400, 'لا توجد شركات لهذا المدير لتعميمها.');

  const marketersSide = isMarketer(manager);
  const { ids } = await companyManagerMemberIds({ id: manager.id, role: manager.role });
  const [rows, leaders, catalog] = await Promise.all([
    prisma.user.findMany({
      where: { id: { in: [...ids] }, isActive: true, role: { in: BROADCAST_ROLES }, OR: [{ officeId: me.officeId }, { officeId: null }] },
      select: { ...SCOPE_SELECT, managersOfUser: { select: { managerId: true, manager: { select: {
        role: true, isActive: true, linkedRep: { select: { repKind: true } },
        managersOfUser: { select: { managerId: true, manager: { select: { role: true, isActive: true, linkedRep: { select: { repKind: true } } } } } },
      } } } } },
    }),
    provinceLeaderIds(),
    prisma.item.findMany({ where: { scientificCompanyId: { in: mine.companyIds }, isTemp: false }, select: { id: true } }),
  ]);
  const catalogIds = catalog.map(i => i.id);
  const companyManagers = (links) => links
    .filter(x => x.manager.role === 'company_manager' && x.manager.isActive && isMarketer(x.manager) === marketersSide)
    .map(x => x.managerId);

  const targets = [];
  const others = [];
  for (const u of rows) {
    if (isMarketer(u) !== marketersSide) continue; // المسوقون والعلميون جهتان منفصلتان
    const cur = scopeOf(u);
    const mode = broadcastMode({
      managerId: manager.id,
      directManagerIds: companyManagers(u.managersOfUser),
      leadManagerIds: u.managersOfUser.flatMap(x => companyManagers(x.manager.managersOfUser)),
      isProvinceLeader: leaders.has(u.id),
      primaryCompanyId: cur.primaryCompanyId, managerPrimaryId: mine.primaryCompanyId,
    });
    if (mode === 'other') { others.push(nameOf(u)); continue; }
    targets.push({ user: u, mode, cur, next: broadcastScope(mine, cur, mode, catalogIds) });
  }
  const rank = (r) => (r === 'scientific_rep' ? 1 : 0);
  targets.sort((a, b) => rank(a.user.role) - rank(b.user.role) || nameOf(a.user).localeCompare(nameOf(b.user), 'ar'));
  return { me, manager, mine, targets, others };
}

/** GET /api/company-members/:userId/broadcast — من سيتغيّر وماذا يتغيّر عنده، بلا كتابة. */
export const previewBroadcast = wrap(async (req, res) => {
  const { manager, mine, targets, others } = await buildBroadcast(req);
  res.json({
    success: true,
    manager: { id: manager.id, name: nameOf(manager), companies: manager.companyAssignments.map(c => c.company.name), itemCount: mine.itemIds.length },
    targets: targets.map(({ user, mode, cur, next }) => ({
      id: user.id, name: nameOf(user), role: user.role, mode,
      changed: next.companiesChanged || next.itemsChanged,
      companiesFrom: cur.companyIds.length, companiesTo: next.companyIds.length,
      itemsFrom: cur.itemIds.length, itemsTo: next.itemIds.length,
    })),
    others,
  });
});

/** POST /api/company-members/:userId/broadcast { userIds } — userIds = من بقي مؤشَّراً في النافذة. */
export const runBroadcast = wrap(async (req, res) => {
  if (!Array.isArray(req.body?.userIds)) throw httpError(400, 'حدّد من يشملهم التعميم.');
  const wanted = new Set(idList(req.body.userIds));
  const r = await inTurn(Number(req.params.userId), () => applyBroadcast(req, wanted));
  if (!r.updated && !r.failed.length) throw httpError(400, 'لا يوجد من يحتاج تحديثاً ضمن المختارين.');
  if (!r.updated) return res.status(500).json({ error: 'تعذّر التعميم — لم يتغيّر شيء. حاول مرة أخرى.' });
  res.json({ success: true, ...r });
});

/** ينفّذ التعميم على المختارين (wanted = null ⇒ كل التيم). */
async function applyBroadcast(req, wanted = null, extra = {}) {
  const { me, manager, targets } = await buildBroadcast(req);
  const todo = targets.filter(t => (!wanted || wanted.has(t.user.id)) && (t.next.companiesChanged || t.next.itemsChanged));
  const failed = [];
  const done = [];
  for (const { user, next, cur } of todo) {
    const ok = await writeScope(user, {
      ...(next.itemsChanged ? { itemIds: next.itemIds } : {}),
      ...(next.companiesChanged ? { companyIds: next.companyIds, primaryCompanyId: next.primaryCompanyId } : {}),
    });
    if (ok) done.push({ id: user.id, name: nameOf(user), before: cur });
    else failed.push(nameOf(user));
  }
  if (done.length) {
    // before = ما كان عند كل واحد، لإرجاعه عند الحاجة
    await logChange(me.id, { targetUserId: manager.id, ...extra, broadcast: done.map(d => d.name), before: done.map(({ id, before }) => ({ id, ...before })) });
  }
  return { updated: done.length, failed };
}

// تعميمان متزامنان لنفس المدير: الأقدم كان قد يكتب قائمة قديمة فوق الأحدث — ينفَّذان بالدور،
// وكل واحد يقرأ نطاق المدير لحظة بدئه.
const turns = new Map();
function inTurn(managerId, fn) {
  const run = (turns.get(managerId) ?? Promise.resolve()).then(fn);
  const tail = run.catch(() => {});
  turns.set(managerId, tail);
  tail.then(() => { if (turns.get(managerId) === tail) turns.delete(managerId); });
  return run;
}

/**
 * بعد أي تعديل على شركات/ايتمات مدير: تعميم على كل تيمه إن كان «التعميم التلقائي» مفعّلاً.
 * لا يرمي أبداً. null = غير مفعّل.
 */
export async function autoBroadcast(editorId, manager) {
  if (manager.role !== 'company_manager' || !manager.autoBroadcastScope) return null;
  try {
    return await inTurn(manager.id, () => applyBroadcast({ user: { id: editorId }, params: { userId: manager.id } }, null, { auto: true }));
  } catch (e) {
    console.error('[auto-broadcast]', manager.id, e.message);
    return { updated: 0, failed: [], error: e.status ? e.message : 'تعذّر التعميم التلقائي على التيم.' };
  }
}

/** PUT /api/company-members/:userId/auto-broadcast { enabled } — التشغيل يعمّم الوضع الحالي فوراً. */
export const setAutoBroadcast = wrap(async (req, res) => {
  if (typeof req.body?.enabled !== 'boolean') throw httpError(400, 'بيانات غير مكتملة — حدّث الصفحة وحاول مرة أخرى.');
  const { me, target } = await loadTarget(req);
  if (target.role !== 'company_manager') throw httpError(400, 'التعميم من حساب مدير شركة فقط.');
  const { enabled } = req.body;
  await prisma.user.update({ where: { id: target.id }, data: { autoBroadcastScope: enabled } });
  const auto = enabled ? await autoBroadcast(me.id, { ...target, autoBroadcastScope: true }) : null;
  res.json({ success: true, enabled, ...(auto ? { auto } : {}) });
});
