// ظهور الطلبيات عند المدراء بموافقة المستلم. على Postgres مؤقتة:
//   DATABASE_URL=postgresql://postgres@127.0.0.1:55494/ordervis_test node scripts/test-order-manager-visibility-db.mjs
import assert from 'node:assert/strict';
if (!/@127\.0\.0\.1:\d+\/ordervis_test$/.test(process.env.DATABASE_URL || '')) { console.error('قاعدة اختبار محلية باسم ordervis_test فقط'); process.exit(1); }
const { default: prisma } = await import('../server/lib/prisma.js');
const S = await import('../server/modules/orders/orders.service.js');
const V = await import('../server/modules/orders/manager-visibility.js');

const office = await prisma.scientificOffice.create({ data: { name: 'مكتب' } });
const mk = (username, role) => prisma.user.create({ data: { username, displayName: username, passwordHash: 'x', role, officeId: office.id } });
const recv = await mk('recv', 'office_manager');
const emp = await mk('emp', 'office_employee');
const m1 = await mk('m1', 'company_manager');
const m2 = await mk('m2', 'company_manager');
const help = await mk('help', 'office_hr');
const other = await mk('other', 'office_manager');
for (const [m, co, it] of [[m1, 'CoA', 'Alphadrug 10mg'], [m2, 'CoB', 'Betadrug 20mg']]) {
  const c = await prisma.scientificCompany.create({ data: { name: co, officeId: office.id } });
  const i = await prisma.item.create({ data: { name: it, scientificCompanyId: c.id } });
  await prisma.userItemAssignment.create({ data: { userId: m.id, itemId: i.id } });
  await prisma.userCompanyAssignment.create({ data: { userId: m.id, companyId: c.id, isPrimary: true } });
  m.itemId = i.id; m.item = it;
}
await prisma.telegramChatLink.create({ data: { chatId: 'c1', userId: recv.id } });
let n = 0;
const ingest = async (user, m) => {
  const ids = [];
  const msg = await S.ingestBotOrder({ user, source: 'telegram', chatId: 'c1', kind: 'text', sourceText: `طلب ${++n}`, dispatch: false, idsOut: ids,
    rows: [{ item: m?.item ?? 'zzz', _itemId: m?.itemId ?? null, quantity: 5, pharmacy: 'النور' }] });
  return { id: ids[0], msg };
};
const ids = async (u) => (await S.listPendingOrders(u.id)).map(o => o.id).sort((a, b) => a - b);

const a = (await ingest(recv, m1)).id, b = (await ingest(recv, m2)).id, own = (await ingest(m1, null)).id, fromOther = (await ingest(other, m1)).id;
// السلوك السابق بلا أي إعداد
assert.deepEqual(await ids(m1), [a, own, fromOther]);
assert.deepEqual(await ids(m2), [b]);
assert.deepEqual(await ids(recv), []);
assert.deepEqual(await ids(emp), [a, b, fromOther]);

const info = await V.listManagerVisibility(recv.id);
assert.equal(info.receiver, true);
assert.deepEqual(info.managers.map(m => [m.name, m.company, m.visible, m.pending]), [['m1', 'CoA', true, 1], ['m2', 'CoB', true, 1]]);
assert.equal((await V.listManagerVisibility(emp.id)).receiver, false);

// إخفاء عن m1: يخفي طلبيات recv فقط، وغير المحوَّلة ومستلم آخر تبقى
await V.setManagerVisibility(recv.id, [m1.id, emp.id, 99999]);
assert.equal(await prisma.orderManagerHidden.count(), 1, 'غير المدراء مرفوضون');
assert.deepEqual(await ids(m1), [own, fromOther]);
assert.equal(await S.countVisiblePendingOrders(m1.id), 2);
assert.deepEqual(await ids(m2), [b]);
assert.deepEqual(await ids(recv), [a]);
assert.deepEqual(await ids(emp), [a, b, fromOther]);
const row = (await S.listPendingOrders(recv.id))[0];
assert.equal(row.hiddenFromOwner, true); assert.equal(row.ownerName, 'm1');
await assert.rejects(S.getPendingOrder(m1.id, a));
await assert.rejects(S.deletePendingOrder(m1.id, a));
await assert.rejects(S.claimPendingOrders(m1.id, [a]));
assert.equal((await S.getPendingOrder(recv.id, a)).id, a);
assert.equal((await S.loadOrderOrigins(recv.id, [a])).get(a), recv.id);
// مساعد المستلم يرى المخفية أيضاً
await prisma.orderReviewHelper.create({ data: { ownerId: recv.id, helperId: help.id } });
assert.deepEqual(await ids(help), [a]);

// القادمة كذلك، وردّ البوت لا يقول «حُوِّلت»
const c = await ingest(recv, m1); assert.doesNotMatch(c.msg, /حُوِّلت/);
const d = await ingest(recv, m2); assert.match(d.msg, /حُوِّلت/);
assert.deepEqual(await ids(recv), [a, c.id]);

// الموافقة ترجعها للمدير فوراً
await V.setManagerVisibility(recv.id, []);
assert.deepEqual(await ids(m1), [a, own, fromOther, c.id]);
assert.deepEqual(await ids(recv), []);

// أُخفيت أثناء حفظ المدير: تُستهلَك ولا تبقى لتُحفظ مرتين
await S.claimPendingOrders(m1.id, [a], 'm1');
await V.setManagerVisibility(recv.id, [m1.id]);
await S.consumePendingOrder(m1.id, a);
assert.equal(await prisma.pendingBotOrder.count({ where: { id: a } }), 0);
// بلا حجز لا يستهلك المدير المخفية، والمستلم يستهلكها
await S.consumePendingOrder(m1.id, c.id);
assert.equal(await prisma.pendingBotOrder.count({ where: { id: c.id } }), 1);
await S.claimPendingOrders(recv.id, [c.id], 'recv');
await S.consumePendingOrder(recv.id, c.id);
assert.equal(await prisma.pendingBotOrder.count({ where: { id: c.id } }), 0);
console.log('✓ ظهور الطلبيات عند المدراء');
await prisma.$disconnect(); process.exit(0);
