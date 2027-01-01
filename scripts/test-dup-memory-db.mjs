// مسح ملف مسوقي المحافظات ثم إعادة رفعه: تعود قرارات التكرار. على Postgres مؤقتة.
//   DATABASE_URL=postgresql://postgres@127.0.0.1:55493/dupmem_test node scripts/test-dup-memory-db.mjs
import assert from 'node:assert/strict';
if (!/@127\.0\.0\.1:\d+\/dupmem_test$/.test(process.env.DATABASE_URL || '')) { console.error('قاعدة اختبار محلية باسم dupmem_test فقط'); process.exit(1); }
const { default: prisma } = await import('../server/lib/prisma.js');
const ctrl = await import('../server/modules/sales/sales.controller.js');
const { purgeProvinceUploads } = await import('../server/lib/provinceConditionPurge.js');
const { setDuplicateKeep, deleteDuplicateRows } = await import('../server/lib/duplicateReview.js');
const { listDeletions } = await import('../server/lib/duplicateDeletions.js');
const { sameLine } = await import('../server/lib/dupDecisionMemory.js');

// رقم قصير مكتوب يدوياً لا يكفي وحده حين تختلف الصيدلية
const L = { orderNo: '12', itemId: 1, itemKey: 'a', qty: 5, pharmacy: 'النور', day: '2026-12-01' };
assert.equal(sameLine(L, { ...L }), true);
assert.equal(sameLine(L, { ...L, pharmacy: 'الزهراء' }), false);
assert.equal(sameLine({ ...L, orderNo: '5374698' }, { ...L, orderNo: '5374698', pharmacy: 'الزهراء' }), true);
assert.equal(sameLine(L, { ...L, qty: 6 }), false);

const office = await prisma.scientificOffice.create({ data: { name: 'مكتب' } });
const co = await prisma.scientificCompany.create({ data: { name: 'Marcyrl', officeId: office.id } });
const boss = await prisma.user.create({ data: { username: 'boss', displayName: 'المراجع', passwordHash: 'x', role: 'office_employee', officeId: office.id } });
const rep = await prisma.scientificRepresentative.create({ data: { name: 'محمد هادي' } });
const u = await prisma.user.create({ data: { username: 'محمد هادي', displayName: 'محمد هادي', passwordHash: 'x', role: 'scientific_rep', officeId: office.id, linkedRepId: rep.id } });
const item = await prisma.item.create({ data: { name: 'Dodex 5 Amp', scientificCompanyId: co.id } });
await prisma.scientificRepItem.create({ data: { scientificRepId: rep.id, itemId: item.id } });
await prisma.userItemAssignment.create({ data: { userId: u.id, itemId: item.id } });
const kb = await prisma.province.create({ data: { name: 'كربلاء' } });
await prisma.area.create({ data: { name: 'كربلاء', provinceId: kb.id } });
const user = { id: boss.id, role: boss.role, username: 'boss', displayName: 'المراجع' };

const post = async (rows) => {
  const r = await new Promise(ok => { const res = { c: 200, status(c) { this.c = c; return this; }, json(j) { ok({ code: this.c, ...j }); } };
    ctrl.addManualSales({ body: { rows, target: { condition: true, sourceCurrency: 'IQD' } }, query: {}, user }, res, e => ok({ code: 500, error: e.message })); });
  assert.equal(r.code, 201, JSON.stringify(r));
  return r.data;
};
const base = { date: '2026-12-20', unitPrice: 100, area: 'كربلاء', province: 'كربلاء', item: item.name, itemId: item.id };
const sci = (inv, pharmacy, quantity) => ({ ...base, repName: 'محمد هادي', scientificRep: 'محمد هادي', source: 'wa_group-order', invoiceNumber: inv, pharmacy, quantity });
const mk = (inv, pharmacy, quantity) => ({ ...base, repName: 'حسن هاشم - مسوقين - كربلاء', source: 'warehouse-gap-template', channel: 'province', invoiceNumber: inv, pharmacy, quantity });
const find = async (inv) => (await prisma.sale.findMany({ orderBy: { id: 'desc' } })).find(s => JSON.parse(s.rawData).invoiceNumber === inv);
const keeps = (s) => JSON.parse(s.rawData).dupKeep ?? [];

await post([sci('S1', 'النور', 10), sci('S2', 'الأمل', 20), sci('S3', 'الياسر', 30), sci('S4', 'البهجة', 40), sci('S5', 'الرافدين', 50)]);
const file = [mk('5000001', 'النور', 10), mk('5000002', 'الأمل', 20), mk('5000003', 'الياسر', 30), mk('5000004', 'البهجة', 40), mk('5000005', 'الرافدين', 50), mk('5000006', 'دجلة', 60), mk('5000007', 'الفرات', 70), mk('5000008', 'الفرات', 70)];
await post(file);
const S = {}, M = {};
for (const n of [1, 2, 3, 4, 5]) S[n] = await find(`S${n}`);
for (const n of [1, 2, 3, 4, 5, 6, 7, 8]) M[n] = await find(`500000${n}`);
const fileId = M[1].uploadedFileId;
const self = (a, b) => ({ saleId: a.id, otherId: b.id, kind: 'self', sig: '' });
await setDuplicateKeep({ fileId, pairs: [self(M[1], S[1])], user, shared: true });  // القرار على صف المسوق
await setDuplicateKeep({ fileId, pairs: [self(S[2], M[2])], user });                 // القرار على صف العلمي
await deleteDuplicateRows({ fileId, pairs: [self(M[3], S[3])], user });              // مُسح صف المسوق
await deleteDuplicateRows({ fileId, pairs: [self(S[4], M[4])], user });              // مُسح صف العلمي
await setDuplicateKeep({ fileId, pairs: [self(M[5], S[5])], user });                 // ستتغيّر كميته
await setDuplicateKeep({ fileId, pairs: [self(M[7], M[8])], user });                 // الطرفان من الملف نفسه
// مُسح مقابل ترانزيت: لا يُعاد مسحه
await deleteDuplicateRows({ fileId, pairs: [{ saleId: M[6].id, otherId: S[5].id, kind: 'transit', sig: '' }], user });

const verify = async (label) => {
  const [n1, n2, n4, n7, n8, s2] = await Promise.all([find('5000001'), find('5000002'), find('5000004'), find('5000007'), find('5000008'), find('S2')]);
  assert.deepEqual(keeps(n1).map(k => [k.kind, k.id, k.mode, k.by]), [['self', S[1].id, 'shared', 'المراجع']], label);
  assert.deepEqual(keeps(s2).map(k => k.id), [n2.id], label);
  assert.deepEqual(keeps(n7).map(k => k.id), [n8.id], label);
  assert.equal(await find('5000003'), undefined, label);
  assert.ok(await find('5000006'), label);
  const del = await listDeletions(fileId, 'all');
  assert.equal(del.filter(d => d.kind === 'self' && d.otherId === S[3].id).length, 1, label);
  assert.equal(del.find(d => d.saleId === S[4].id).otherId, n4.id, label);
  return n1;
};

const p = await purgeProvinceUploads(boss.id, { all: true });
assert.equal(p.deleted, 6);
assert.equal(await prisma.sale.count(), 4);
const again = file.map(r => (r.invoiceNumber === '5000005' ? { ...r, quantity: 55 } : r));
const r1 = await post(again);
assert.deepEqual([r1.dupRestored, r1.dupRedeleted], [2, 1]);
const n1 = await verify('رفعة واحدة');
assert.notEqual(n1.id, M[1].id);
assert.equal(keeps(await find('5000005')).length, 0); // كمية تغيّرت ⇒ تعود للمراجعة

// مسح ثانٍ ثم رفع على دفعتين (طرفا القرار 7/8 في رفعتين مختلفتين)
await purgeProvinceUploads(boss.id, { all: true });
await post(again.slice(0, 7));
await post(again.slice(7));
await verify('رفعتان');
// إعادة رفع بلا مسح: لا شيء يتكرر
const before = await prisma.sale.count();
await post(again);
assert.equal(await prisma.sale.count(), before);
await verify('بلا مسح');
console.log('dup-memory-db: ok'); process.exit(0);
