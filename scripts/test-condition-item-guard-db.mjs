// مسار الحفظ/التعديل/الدمج/العرض كاملاً على Postgres مؤقتة.
//   DATABASE_URL=postgresql://postgres@127.0.0.1:55491/item_guard_test node scripts/test-condition-item-guard-db.mjs
import assert from 'node:assert/strict';
const url = process.env.DATABASE_URL || '';
if (!/@127\.0\.0\.1:\d+\/item_guard_test$/.test(url)) { console.error('قاعدة اختبار محلية باسم item_guard_test فقط'); process.exit(1); }
const { default: prisma } = await import('../server/lib/prisma.js');
const ctrl = await import('../server/modules/sales/sales.controller.js');
const { updateConditionRow } = await import('../server/modules/sales/sales.service.js');
const { getReport, getRawSalesForExport } = await import('../server/modules/scientific-reps/scientific-reps.service.js');
const { bumpDataVersion } = await import('../server/middleware/heavyGetCache.js').then(m => ({ bumpDataVersion: m.bumpDataVersion ?? (() => {}) }));

const office = await prisma.scientificOffice.create({ data: { name: 'مكتب' } });
const co = await prisma.scientificCompany.create({ data: { name: 'Marcyrl', officeId: office.id } });
const co2 = await prisma.scientificCompany.create({ data: { name: 'ALBALSAM', officeId: office.id } });
const boss = await prisma.user.create({ data: { username: 'boss', passwordHash: 'x', role: 'office_employee', officeId: office.id } });
const rep = await prisma.scientificRepresentative.create({ data: { name: 'محمد هادي' } });
const u = await prisma.user.create({ data: { username: 'محمد هادي', displayName: 'محمد هادي', passwordHash: 'x', role: 'scientific_rep', officeId: office.id, linkedRepId: rep.id, createdAt: new Date('2026-09-01') } });
const item = (name, c, extra = {}) => prisma.item.create({ data: { name, scientificCompanyId: c?.id ?? null, ...extra } });
const amp = await item('BIOGEST 100MG 5AMP', co), b4 = await item('Biogest 400mg', co), mox = await item('Moxibillin 250mg 5ml', co2);
for (const i of [amp, b4]) { await prisma.scientificRepItem.create({ data: { scientificRepId: rep.id, itemId: i.id } }); await prisma.userItemAssignment.create({ data: { userId: u.id, itemId: i.id } }); }
const bg = await prisma.province.create({ data: { name: 'بغداد' } });
await prisma.area.create({ data: { name: 'الدورة', provinceId: bg.id } });
const user = { id: boss.id, role: boss.role, username: 'boss' };
const call = (fn, body, query = {}) => new Promise((ok) => {
  const res = { code: 200, status(c) { this.code = c; return this; }, json(j) { ok({ code: this.code, ...j }); } };
  fn({ body, query, user }, res, (e) => ok({ code: e.statusCode || e.status || 500, error: e.message, errCode: e.code || e.errorCode }));
});
const row = (o) => ({ repName: 'محمد هادي', scientificRep: 'محمد هادي', source: 'viber-order', invoiceNumber: 'BOT-VBx', date: '2026-12-29', quantity: 20, unitPrice: 100, pharmacy: 'المثقال', area: 'الدورة', ...o });
const save = (rows, extra = {}) => call(ctrl.addManualSales, { rows, target: { condition: true, sourceCurrency: 'IQD' }, ...extra });
const items0 = await prisma.item.count();

// القائمة: ايتمات المندوب وحدها، وبلا مندوب كتالوج المكتب
const li = await call(ctrl.listRepItems, {}, { rep: 'محمد هادي' });
assert.deepEqual(li.data.items.map(i => i.id).sort(), [amp.id, b4.id].sort(), JSON.stringify(li));
assert.equal((await call(ctrl.listRepItems, {}, {})).data.items.length, 3);
// النص الحر وايتم مندوب آخر يُرفضان، ولا يُحفظ شيء
for (const o of [{ item: 'biogest 100 /' }, { item: 'x', itemId: mox.id }]) {
  const r = await save([row({ item: 'Biogest 400mg' }), row(o)]);
  assert.equal(r.code, 422, JSON.stringify(r));
}
assert.deepEqual([await prisma.sale.count(), await prisma.item.count()], [0, items0]);
const chk = await call(ctrl.checkManualItems, { rows: [row({ item: 'biogest 100 /' })] });
assert.equal(chk.data[0].options[0].id, amp.id);
// بعد الاختيار: يُحفظ باسم الايتم وشركته، والاسم المكتوب يصير قاعدة توحيد
let r = await save([row({ item: 'Biogest 100 pick', itemId: amp.id })], { rememberItems: [{ from: 'biogest 100 /', toItemId: amp.id }] });
assert.equal(r.code, 201, JSON.stringify(r));
let s = await prisma.sale.findFirst({ orderBy: { id: 'desc' } }); let raw = JSON.parse(s.rawData);
assert.deepEqual([s.itemId, raw['اسم المادة بالمكتب'], raw['الصنف'], raw._itemBefore], [amp.id, amp.name, 'Marcyrl', 'Biogest 100 pick']);
r = await save([row({ item: 'biogest 100 /', pharmacy: 'اخرى' })]);
assert.equal(r.code, 201, JSON.stringify(r));
s = await prisma.sale.findFirst({ orderBy: { id: 'desc' } }); assert.equal(s.itemId, amp.id);
// قالب الإكسل الجماعي على مساره القديم
r = await save([row({ item: 'Excel New', source: 'warehouse-gap-template', pharmacy: 'اكسل' })]); assert.equal(r.code, 201, JSON.stringify(r));
// تعديل صف: نص حر يُرفض، وايتم من القائمة يُقبل
const fileId = s.uploadedFileId;
await assert.rejects(updateConditionRow({ fileId, saleId: s.id, user, fields: { item: 'شيء جديد' } }), /غير معروف/);
await updateConditionRow({ fileId, saleId: s.id, user, fields: { item: 'Biogest 400mg' } });
assert.equal((await prisma.sale.findUnique({ where: { id: s.id } })).itemId, b4.id);
// صف قديم على ايتم مؤقت ثم دُمج: التقرير والتصدير يعرضان اسم الايتم الهدف وشركته
raw = { ...raw, 'اسم المادة بالمكتب': 'biogest 100 /', 'الصنف': '', company: null };
await prisma.sale.update({ where: { id: s.id }, data: { itemId: amp.id, rawData: JSON.stringify(raw) } });
bumpDataVersion();
const q = { fileIds: [fileId], startDate: '2026-12-01', endDate: '2026-12-31' };
const lines = (await getReport(rep.id, { ...q, sourceLines: 'condition' }, boss.id)).rows;
assert.equal(lines.length, 2, JSON.stringify(lines));
for (const l of lines) assert.deepEqual([l.raw['اسم المادة بالمكتب'], l.raw['الصنف']], [amp.name, 'Marcyrl']);
for (const x of await getRawSalesForExport(rep.id, q, boss.id)) assert.equal(JSON.parse(x.rawData)['اسم المادة بالمكتب'], amp.name);
console.log('condition-item-guard-db: ok');
process.exit(0);
