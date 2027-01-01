// المندوب حذف رسالته بعد حفظ طلبيتها: حفظ حقيقي ← حذف ← استرجاع، على Postgres مؤقتة.
//   DATABASE_URL=postgresql://postgres@127.0.0.1:55493/revoked_test node scripts/test-revoked-saved-db.mjs
import assert from 'node:assert/strict';
if (!/@127\.0\.0\.1:\d+\/revoked_test$/.test(process.env.DATABASE_URL || '')) { console.error('قاعدة اختبار محلية باسم revoked_test فقط'); process.exit(1); }
const { default: prisma } = await import('../server/lib/prisma.js');
const ctrl = await import('../server/modules/sales/sales.controller.js');
const { deleteSavedOrdersOfMessage } = await import('../server/lib/revokedSavedOrders.js');
const { deleteAndRecord, listDeletions, restoreDeletion } = await import('../server/lib/duplicateDeletions.js');

const office = await prisma.scientificOffice.create({ data: { name: 'مكتب' } });
const co = await prisma.scientificCompany.create({ data: { name: 'Marcyrl', officeId: office.id } });
const boss = await prisma.user.create({ data: { username: 'boss', passwordHash: 'x', role: 'office_employee', officeId: office.id } });
const rep = await prisma.scientificRepresentative.create({ data: { name: 'محمد هادي' } });
const u = await prisma.user.create({ data: { username: 'محمد هادي', displayName: 'محمد هادي', passwordHash: 'x', role: 'scientific_rep', officeId: office.id, linkedRepId: rep.id } });
const item = await prisma.item.create({ data: { name: 'Dodex 5 Amp', scientificCompanyId: co.id } });
await prisma.scientificRepItem.create({ data: { scientificRepId: rep.id, itemId: item.id } });
await prisma.userItemAssignment.create({ data: { userId: u.id, itemId: item.id } });
const bg = await prisma.province.create({ data: { name: 'بغداد' } });
await prisma.area.create({ data: { name: 'الدورة', provinceId: bg.id } });
const user = { id: boss.id, role: boss.role, username: 'boss', displayName: 'boss' };
const day = new Date().toISOString().slice(0, 10);
/** طلبية كروب معلَّقة ثم تأكيد حفظها. */
const save = async (messageId, pharmacy, invoice) => {
  const p = await prisma.pendingBotOrder.create({ data: { userId: boss.id, source: 'wa_group', chatId: 'g@g.us', kind: 'text', sourceHash: `h${messageId}${pharmacy}`, rowCount: 1, payload: { rows: [], sourceMessageId: messageId } } });
  await prisma.invoiceReadLog.create({ data: { source: 'wa_group', routedTo: [{ orderId: p.id, userId: boss.id, messageId }] } });
  const rows = [{ repName: 'محمد هادي', scientificRep: 'محمد هادي', source: 'wa_group-order', invoiceNumber: invoice ?? `BOT-${p.id}`, date: day, quantity: 50, unitPrice: 100, pharmacy, area: 'الدورة', item: item.name, itemId: item.id, pendingOrderId: p.id }];
  const r = await new Promise(ok => { const res = { c: 200, status(c) { this.c = c; return this; }, json(j) { ok({ code: this.c, ...j }); } };
    ctrl.addManualSales({ body: { rows, pendingOrderIds: [p.id], target: { condition: true, sourceCurrency: 'IQD' } }, query: {}, user }, res, e => ok({ code: 500, error: e.message })); });
  assert.equal(r.code, 201, JSON.stringify(r));
  const s = await prisma.sale.findFirst({ orderBy: { id: 'desc' } });
  assert.equal(JSON.parse(s.rawData)._botOrderId, p.id);
  return s;
};
const alive = async (s) => !!(await prisma.sale.findUnique({ where: { id: s.id } }));

const a = await save('MSG-A', 'الياسر'), b = await save('MSG-B', 'النور', '77120'), other = await save('MSG-C', 'الأمل');
// رسالة غير معروفة لا تمسح شيئاً
assert.equal((await deleteSavedOrdersOfMessage('NOPE')).removed, 0);
assert.equal((await deleteSavedOrdersOfMessage('MSG-A')).removed, 1);
// رقم فاتورة حقيقي بدل BOT- يُعرف من _botOrderId
assert.equal((await deleteSavedOrdersOfMessage('MSG-B')).removed, 1);
assert.deepEqual([await alive(a), await alive(b), await alive(other)], [false, false, true]);
// «المحسومة» تعرضها وتسترجعها كما كانت
const list = await listDeletions(a.uploadedFileId, 'all');
assert.deepEqual(list.map(d => d.kind), ['revoked', 'revoked']);
await restoreDeletion({ fileId: a.uploadedFileId, id: list.find(d => d.saleId === a.id).id });
assert.equal((await prisma.sale.findUnique({ where: { id: a.id } })).rawData, a.rawData);
// إعادة تشغيل الحذف لنفس الرسالة بعد الاسترجاع تحدث فقط إن وصل الحذف ثانية؛ والمكرر الممسوح مقابلها يحميها
const twin = await save('MSG-D', 'الياسر 2');
await deleteAndRecord({ fileId: a.uploadedFileId, pairs: [{ saleId: twin.id, otherId: a.id, kind: 'self' }], user });
const k = await deleteSavedOrdersOfMessage('MSG-A');
assert.deepEqual([k.removed, k.kept, await alive(a)], [0, 1, true]);
console.log('revoked-saved-db: ok'); process.exit(0);
