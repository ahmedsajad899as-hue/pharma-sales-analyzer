// ════════════════════════════════════════════════════════════════════════════
// manager-visibility.js — موافقة مستلم الطلبيات على ظهورها عند مدراء الشركات (2027-01-01)
//
// الطلبية المحلَّلة تُحوَّل لمدير الشركة صاحب الايتم (splitRowsByOwner). الحساب الذي
// تصله الطلبيات (origin = صاحب الكروب) يقرّر لكل مدير: تظهر عنده أم لا. الصف يبقى
// باسم المدير (userId) في الحالتين — المنع رؤية فقط (pendingVisibleWhere) — فالتبديل
// فوري على الطابور القائم والقادم، والطلبية المخفية عن المدير يراها المستلم ويحفظها.
// الصف في الجدول = مدير مخفية عنه؛ لا صف = تظهر له (السلوك السابق).
// ════════════════════════════════════════════════════════════════════════════

import prisma from '../../lib/prisma.js';
import { loadItemOwnerManagers } from '../../lib/itemOwnerManager.js';

// الجدول قبل db push لا يُسقط الطابور؛ أي خطأ آخر يُرمى كي لا تظهر طلبية مخفية بسببه.
const noTable = (e) => { if (e?.code === 'P2021') return []; throw e; };

/** مستلمون أخفوا طلبياتهم عن هذا المدير. */
export async function originsHidingFrom(managerId) {
  const r = await prisma.orderManagerHidden.findMany({ where: { managerId }, select: { originId: true } }).catch(noTable);
  return r.map(x => x.originId);
}

/** مدراء أخفى هذا المستلم طلبياته عنهم. */
export async function managersHiddenBy(originId) {
  const r = await prisma.orderManagerHidden.findMany({ where: { originId }, select: { managerId: true } }).catch(noTable);
  return r.map(x => x.managerId);
}

const fromOrigin = (originId) => ({ payload: { path: ['originUserId'], equals: originId } });

/**
 * شروط ما يراه المستخدم من صفوفه وصفوف من أخفى عنهم:
 *  • صفوفه عدا المحوَّلة إليه من مستلم أخفاها عنه. تُستثنى بالمعرّفات لا بـNOT على
 *    payload: الطلبية غير المحوَّلة بلا originUserId فيصير الشرط NULL وتختفي هي أيضاً.
 *  • صفوف حوّلها هو لمدراء أخفاها عنهم (وإلا لا يراها أحد).
 */
export async function visibilityConds(userId) {
  const [origins, hidden] = await Promise.all([originsHidingFrom(userId), managersHiddenBy(userId)]);
  let own = { userId };
  if (origins.length) {
    const rows = await prisma.pendingBotOrder.findMany({ where: { userId, OR: origins.map(fromOrigin) }, select: { id: true } });
    if (rows.length) own = { userId, id: { notIn: rows.map(r => r.id) } };
  }
  return hidden.length ? [own, { userId: { in: hidden }, ...fromOrigin(userId) }] : [own];
}

/** هل تصل هذا الحساب طلبيات (كروب/محادثة مربوطة به، أو له طلبيات محوَّلة معلَّقة)؟ */
async function receivesOrders(userId) {
  const where = { userId };
  const counts = await Promise.all([
    prisma.waGroupLink.count({ where }), prisma.telegramChatLink.count({ where }),
    prisma.whatsAppChatLink.count({ where }), prisma.viberChatLink.count({ where }),
    prisma.pendingBotOrder.count({ where: fromOrigin(userId) }),
  ]);
  return counts.some(Boolean);
}

/** مدراء المكتب أصحاب الايتمات وحالة كل واحد وعدد طلبياته المعلَّقة من هذا المستلم. */
export async function listManagerVisibility(userId) {
  if (!await receivesOrders(userId)) return { receiver: false, managers: [] };
  const me = await prisma.user.findUnique({ where: { id: userId }, select: { officeId: true } });
  const [owners, hidden, pending, helpers] = await Promise.all([
    loadItemOwnerManagers(me?.officeId ?? null),
    managersHiddenBy(userId),
    prisma.pendingBotOrder.groupBy({ by: ['userId'], where: fromOrigin(userId), _count: { _all: true } }),
    prisma.orderReviewHelper.findMany({ where: { ownerId: userId }, select: { helperId: true } }),
  ]);
  const company = new Map();
  for (const o of owners.values()) company.set(o.managerId, o.companyName);
  const count = new Map(pending.map(p => [p.userId, p._count._all]));
  const ids = [...new Set([...company.keys(), ...hidden, ...count.keys()])].filter(id => id !== userId);
  const users = ids.length ? await prisma.user.findMany({
    where: { id: { in: ids } }, select: { id: true, displayName: true, username: true },
  }) : [];
  const hiddenSet = new Set(hidden);
  const helperSet = new Set(helpers.map(h => h.helperId));
  return {
    receiver: true,
    managers: users.map(u => ({
      id: u.id, name: u.displayName?.trim() || u.username, company: company.get(u.id) ?? null,
      visible: !hiddenSet.has(u.id), pending: count.get(u.id) ?? 0,
      // المساعد يرى طابور المستلم كله — الإخفاء لا يمنعه.
      isHelper: helperSet.has(u.id),
    })).sort((a, b) => a.name.localeCompare(b.name, 'ar')),
  };
}

/** يستبدل قائمة المدراء المخفية عنهم طلبيات هذا المستلم. */
export async function setManagerVisibility(userId, hiddenIds) {
  const { managers } = await listManagerVisibility(userId);
  const allowed = new Set(managers.map(m => m.id));
  const want = [...new Set(hiddenIds.map(Number))].filter(id => allowed.has(id));
  await prisma.$transaction([
    prisma.orderManagerHidden.deleteMany({ where: { originId: userId, managerId: { notIn: want } } }),
    prisma.orderManagerHidden.createMany({ data: want.map(managerId => ({ originId: userId, managerId })), skipDuplicates: true }),
  ]);
  console.log(`[orders] ظهور الطلبيات عند المدراء (مستلم ${userId}): مخفية عن [${want.join(', ')}]`);
  return listManagerVisibility(userId);
}
