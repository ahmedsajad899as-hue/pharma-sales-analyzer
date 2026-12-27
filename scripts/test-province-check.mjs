// «محافظة مختلفة» (orders/province-check.js) على قاعدة **فارغة مؤقتة** (تُمسح جداولها):
//   DATABASE_URL=postgresql://postgres@127.0.0.1:55432/t node scripts/test-province-check.mjs
if (!/127\.0\.0\.1:55432/.test(process.env.DATABASE_URL || '')) { console.error('قاعدة اختبار مؤقتة فقط (127.0.0.1:55432)'); process.exit(1); }
const { default: prisma } = await import('../server/lib/prisma.js');
const { listProvinceMismatches, resolveProvinceMismatch, provinceMismatch, botOrderId } = await import('../server/modules/orders/province-check.js');
const tables = (await prisma.$queryRaw`SELECT tablename FROM pg_tables WHERE schemaname = 'public'`).map(t => `"${t.tablename}"`);
await prisma.$executeRawUnsafe(`TRUNCATE ${tables.join(', ')} RESTART IDENTITY CASCADE`);
let fail = 0;
const eq = (label, got, want) => { const ok = JSON.stringify(got) === JSON.stringify(want); if (!ok) fail++; console.log(`${ok ? '✓' : '✗'} ${label}${ok ? '' : `\n    got:  ${JSON.stringify(got)}\n    want: ${JSON.stringify(want)}`}`); };
const rejects = async (label, p) => eq(label, await p.then(() => 'ok', e => e.status || 'err'), 409);

eq('رقم الطلبية', [botOrderId('BOT-12'), botOrderId('BOT-VB12'), botOrderId('5490610')], [12, null, null]);
eq('المجهول ليس اختلافاً', provinceMismatch({ groupProvinceId: 1, areaProvinceId: null, repProvinces: new Set() }), null);

const prov = (name, sortOrder, aliases = []) => prisma.province.create({ data: { name, sortOrder, aliases: JSON.stringify(aliases) } });
const baghdad = await prov('بغداد', 1), najaf = await prov('النجف', 2, ['النجف الاشرف']), maysan = await prov('ميسان', 3, ['العمارة']), muthanna = await prov('المثنى', 4, ['السماوة']);
const area = (name, provinceId) => prisma.area.create({ data: { name, provinceId } });
const najafA = await area('النجف الاشرف', najaf.id), maysanA = await area('ميسان', maysan.id), mansour = await area('المنصور', baghdad.id), none = await area('غير محدد', baghdad.id);
await area('المثنى', najaf.id); // الحيّ المشابه لاسم المحافظة
const office = await prisma.scientificOffice.create({ data: { name: 'مكتب' } });
const co = await prisma.scientificCompany.create({ data: { name: 'deva', officeId: office.id } });
const item = await prisma.item.create({ data: { name: 'AMOKLAVIN BID 457MG SYRUP', scientificCompanyId: co.id } });
const user = (n, role) => prisma.user.create({ data: { username: n, displayName: n, passwordHash: 'x', role, officeId: office.id } });
const owner = await user('موظف', 'office_employee');
await prisma.userCompanyAssignment.create({ data: { userId: owner.id, companyId: co.id } });
for (const [n, p] of [['سمية باسم', najaf], ['ياسر هاني', maysan], ['كرار جواد', muthanna]]) {
  const u = await user(n, 'scientific_rep');
  await prisma.userItemAssignment.create({ data: { userId: u.id, itemId: item.id } });
  await prisma.userCompanyAssignment.create({ data: { userId: u.id, companyId: co.id, isPrimary: true } });
  await prisma.userProvinceAssignment.create({ data: { userId: u.id, provinceId: p.id } });
}
const file = await prisma.uploadedFile.create({ data: { filename: 'x', originalName: 'x', rowCount: 0, userId: owner.id, mergeGroup: 'g|condition' } });
const cust = await prisma.customer.create({ data: { name: 'مناف عبدالمطلب' } });
await prisma.waGroupLink.createMany({ data: [
  { jid: '1@g.us', name: 'مكتب النسق _ ميسان', userId: owner.id }, { jid: '2@g.us', name: 'مبيعات الفريق', provinceId: muthanna.id, userId: owner.id },
  { jid: '3@g.us', name: 'مكتب النسق بغداد', provinceId: baghdad.id, userId: owner.id } ] });
const sale = async (orderId, title, areaId, rep, invoice = `BOT-${orderId}`) => {
  const r = await prisma.medicalRepresentative.upsert({ where: { id: -1 }, create: { name: rep }, update: {} });
  if (title) await prisma.invoiceReadLog.create({ data: { source: 'wa_group', kind: 'text', chatTitle: title, sourceText: 'نص', routedTo: [{ orderId, userId: owner.id }] } });
  return prisma.sale.create({ data: { representativeId: r.id, areaId, itemId: item.id, customerId: cust.id, quantity: 100, totalValue: 10, saleDate: new Date('2026-12-22'), uploadedFileId: file.id, rawData: JSON.stringify({ invoiceNumber: invoice, scientificRep: rep, pharmacy: 'مناف' }) } });
};
const s1 = await sale(1, 'مكتب النسق _ ميسان', najafA.id, 'سمية باسم');
await sale(2, 'مكتب النسق _ ميسان', maysanA.id, 'ياسر هاني');     // سليمة
const s3 = await sale(3, 'مبيعات الفريق', najafA.id, 'سمية باسم');  // كروب المثنى بالتعيين
await sale(4, 'مكتب النسق بغداد', najafA.id, 'سمية باسم');          // كروب بغداد: يُحترم المكتوب
await sale(5, null, najafA.id, 'سمية باسم');                         // بلا سجل
await sale(6, 'مكتب النسق _ ميسان', none.id, 'مجهول');               // بلا منطقة ومندوب مجهول
const s7 = await sale(7, 'مكتب النسق _ ميسان', maysanA.id, 'سمية باسم'); // المنطقة صحيحة والمندوب لا

let r = await listProvinceMismatches(file.id, '2026-12');
const get = (id) => r.orders.find(o => o.orderId === id);
eq('المختلفة فقط', [r.orders.map(o => o.orderId).sort(), r.unknown, r.checked], [[1, 3, 7], 1, 6]);
eq('ميسان: المقترح ياسر', [get(1).province, get(1).lines[0].suggestedRep, get(1).lines[0].areaWrong, get(1).lines[0].repWrong, get(1).lines[0].repOptions], ['ميسان', 'ياسر هاني', true, true, ['ياسر هاني']]);
eq('المثنى: المقترح كرار', [get(3).province, get(3).lines[0].suggestedRep], ['المثنى', 'كرار جواد']);
eq('المندوب وحده مختلف', [get(7).lines[0].areaWrong, get(7).lines[0].repWrong], [false, true]);
eq('شهر آخر فارغ', (await listProvinceMismatches(file.id, '2026-11')).orders.length, 0);
const read = async (id) => { const s = await prisma.sale.findUnique({ where: { id }, include: { area: true, representative: true } }); return [s.area.provinceId, JSON.parse(s.rawData).scientificRep, s.representative.name, s.quantity]; };
await resolveProvinceMismatch({ fileId: file.id, user: owner, action: 'fix', lines: [{ saleId: s1.id, rep: 'ياسر هاني' }] });
eq('بعد التصحيح: ميسان وياسر', await read(s1.id), [maysan.id, 'ياسر هاني', 'ياسر هاني', 100]);
await resolveProvinceMismatch({ fileId: file.id, user: owner, action: 'fix', lines: [{ saleId: s3.id, rep: 'كرار جواد' }] });
eq('المثنى المحافظة لا حيّ النجف', (await read(s3.id)).slice(0, 2), [muthanna.id, 'كرار جواد']);
await resolveProvinceMismatch({ fileId: file.id, user: owner, action: 'ok', lines: [{ saleId: s7.id }] });
eq('«صحيحة» لا تغيّر شيئاً', (await read(s7.id)).slice(0, 2), [maysan.id, 'سمية باسم']);
r = await listProvinceMismatches(file.id, 'all');
eq('لا يعود شيء بعد الحسم', r.orders.length, 0);
await rejects('صف غير موجود يُرفض', resolveProvinceMismatch({ fileId: file.id, user: owner, action: 'ok', lines: [{ saleId: 9999 }] }));
console.log(fail ? `\n✗ ${fail} فشل` : '\n✓ كلها نجحت');
await prisma.$disconnect();
process.exit(fail ? 1 : 0);
