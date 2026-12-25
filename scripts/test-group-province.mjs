// محافظة الكروب (group-province.js): «المثنى» محافظة وحيّ في النجف — القراءة والمراجعة والحفظ.
// على قاعدة **فارغة مؤقتة** (تُمسح جداولها):
//   DATABASE_URL=postgresql://t@127.0.0.1:55432/t node scripts/test-group-province.mjs
if (!/127\.0\.0\.1:55432/.test(process.env.DATABASE_URL || '')) { console.error('قاعدة اختبار مؤقتة فقط (127.0.0.1:55432)'); process.exit(1); }
const { default: prisma } = await import('../server/lib/prisma.js');
const { getPendingOrder, refreshReviewRow, attachScientificRepGuess } = await import('../server/modules/orders/orders.service.js');
const { stampGroupProvinces, groupProvinceOf } = await import('../server/modules/orders/group-province.js');
const { resolveConditionAreas } = await import('../server/lib/conditionAreaGuard.js');
const { insertManualSales } = await import('../server/modules/sales/sales.service.js');

const tables = (await prisma.$queryRaw`SELECT tablename FROM pg_tables WHERE schemaname = 'public'`).map(t => `"${t.tablename}"`);
await prisma.$executeRawUnsafe(`TRUNCATE ${tables.join(', ')} RESTART IDENTITY CASCADE`);

let fail = 0;
const eq = (label, got, want) => {
  const ok = JSON.stringify(got) === JSON.stringify(want);
  if (!ok) fail++;
  console.log(`${ok ? '✓' : '✗'} ${label}${ok ? '' : `\n    got:  ${JSON.stringify(got)}\n    want: ${JSON.stringify(want)}`}`);
};

const prov = (name, sortOrder, aliases = []) => prisma.province.create({ data: { name, sortOrder, aliases: JSON.stringify(aliases) } });
const [baghdad, najaf, muthanna] = [await prov('بغداد', 1), await prov('النجف', 2, ['النجف الاشرف']), await prov('المثنى', 3, ['السماوة', 'سماوة'])];
const area = (name, provinceId) => prisma.area.create({ data: { name, provinceId } });
const najafMuthanna = await area('المثنى', najaf.id);
const kufa = await area('الكوفة', najaf.id);
const mansour = await area('المنصور', baghdad.id);
const office = await prisma.scientificOffice.create({ data: { name: 'النسق' } });
const deva = await prisma.scientificCompany.create({ data: { name: 'deva', officeId: office.id } });
const item = await prisma.item.create({ data: { name: 'Azitro 250 mg', scientificCompanyId: deva.id } });
const user = (username, role) => prisma.user.create({ data: { username, displayName: username, passwordHash: 'x', role, officeId: office.id } });
const owner = await user('ادارة تطبيق', 'office_employee');
await prisma.userCompanyAssignment.create({ data: { userId: owner.id, companyId: deva.id } });
const mkRep = async (name, areaIds, provinceId) => {
  const u = await user(name, 'scientific_rep');
  await prisma.userItemAssignment.create({ data: { userId: u.id, itemId: item.id } });
  await prisma.userCompanyAssignment.create({ data: { userId: u.id, companyId: deva.id, isPrimary: true } });
  for (const areaId of areaIds) await prisma.userAreaAssignment.create({ data: { userId: u.id, areaId } });
  if (provinceId) await prisma.userProvinceAssignment.create({ data: { userId: u.id, provinceId } });
  return u;
};
await mkRep('حسين ثابت', [najafMuthanna.id, kufa.id]);
await mkRep('كرار جواد', [], muthanna.id);
await mkRep('سيف منصور', [mansour.id]);

const link = (jid, name, provinceId = null) => prisma.waGroupLink.create({ data: { jid, name, provinceId, userId: owner.id } });
await link('1@g.us', 'مكتب النسق سماوة');
await link('2@g.us', 'مبيعات الفريق', muthanna.id);
await link('3@g.us', 'مكتب النسق نجف');
await link('4@g.us', 'مبيعات الفريق');
await link('5@g.us', 'مبيعات', baghdad.id);
const TEXT = 'ص ركن العاصمة\nعدد 100 > Azitro 250 mg\nالى د.احمد الصافي\nاختصاص ENT / كلاس A\n\nجهزت دايركت ..';
let n = 0;
const order = (jid, title, row = {}) => prisma.pendingBotOrder.create({ data: {
  userId: owner.id, source: 'wa_group', chatId: jid, chatTitle: title, senderName: 'ذو الفقار علي', kind: 'text', sourceText: TEXT, sourceHash: `h${++n}`, rowCount: 1,
  payload: { textParse: 0, rows: [{ item: 'Azitro 250 mg', quantity: 100, pharmacy: 'ركن العاصمة', area: 'المثنى', scientificRep: 'حسين ثابت', ...row }] },
} });
const names = (r) => (r._repOptions || []).map(o => o.name);

for (const [jid, title, label] of [['1@g.us', 'مكتب النسق سماوة', 'من اسم الكروب'], ['2@g.us', 'مبيعات الفريق', 'معيَّنة']]) {
  const o = await order(jid, title);
  const d = await getPendingOrder(owner.id, o.id);
  const r = d.rows[0];
  eq(`${label}: المنطقة/المندوب/القائمة`, [r.area, r.scientificRep, names(r), d.groupProvince?.name], ['المثنى', 'كرار جواد', ['كرار جواد'], 'المثنى']);
  const rr = async (areaText) => { const x = await refreshReviewRow(owner.id, { changed: 'area', row: { item: 'Azitro 250 mg', area: areaText, senderName: 'ذو الفقار علي', chatTitle: title, pendingOrderId: o.id } }); return x.scientificRep; };
  eq(`${label}: إعادة التخمين بنفس المنطقة`, await rr('المثنى'), 'كرار جواد');
  eq(`${label}: المراجِع نقلها إلى الكوفة`, await rr('الكوفة'), 'حسين ثابت');

  // الحفظ: على محافظة المثنى لا على حيّ النجف، ولو بقي مندوب النجف في الصف
  const rows = [{ pendingOrderId: o.id, area: 'المثنى', scientificRep: 'حسين ثابت', repName: 'x', item: 'Azitro 250 mg', quantity: 100, totalValue: 10, pharmacy: 'ركن العاصمة', invoiceNumber: `BOT-${o.id}` }];
  eq(`${label}: ختم المحافظة`, await stampGroupProvinces(rows, owner.id, [o.id]), 1);
  const [res] = await resolveConditionAreas(rows, owner.id);
  rows[0].area = res.area;
  const saved = await insertManualSales({ rows, target: { condition: true, sourceCurrency: 'IQD' }, userId: owner.id });
  const sale = await prisma.sale.findFirst({ where: { uploadedFileId: saved.uploadedFile.id }, orderBy: { id: 'desc' }, include: { area: { include: { province: true } } } });
  eq(`${label}: المبيع محفوظ في المثنى`, [sale.area.province?.name, sale.areaId !== najafMuthanna.id], ['المثنى', true]);
}

{
  const d = await getPendingOrder(owner.id, (await order('3@g.us', 'مكتب النسق نجف')).id);
  eq('كروب النجف يبقى للنجف', [d.rows[0].area, d.rows[0].scientificRep, names(d.rows[0])], ['النجف', 'حسين ثابت', ['حسين ثابت']]);
  const rows = [{ pendingOrderId: 999, area: 'المثنى' }, { area: 'الكوفة' }];
  eq('طلبية مجهولة أو بلا طلبية: لا ختم', await stampGroupProvinces(rows, owner.id, []), 0);
  const o1 = await prisma.pendingBotOrder.findFirst({ where: { chatId: '1@g.us' } });
  const moved = [{ pendingOrderId: o1.id, area: 'الكوفة' }, { pendingOrderId: o1.id, area: 'النجف' }, { pendingOrderId: o1.id, area: 'شارع 40' }];
  await stampGroupProvinces(moved, owner.id, [o1.id]);
  eq('منطقة اختارها المراجِع خارج المحافظة تُحترم', moved.map(r => r.province ?? null), [null, null, 'المثنى']);
}
eq('كروب بلا تعيين ولا اسم محافظة ⇒ القواعد العامة', await groupProvinceOf({ chatId: '4@g.us', chatTitle: 'مبيعات الفريق' }), null);
eq('محادثة ليست كروب واتساب ⇒ null', await groupProvinceOf({ chatId: '-100123', chatTitle: 'سماوة' }), null);
{
  const province = await groupProvinceOf({ chatId: '5@g.us', chatTitle: 'مبيعات' });
  const guess = async (a) => { const r = { item: item.name, _itemId: item.id, _scientificCompanyId: deva.id, area: a }; await attachScientificRepGuess([r], owner, { province }); return r.scientificRep; };
  eq('كروب بغداد: منطقة بغدادية / محافظة مكتوبة / بلا منطقة', [await guess('المنصور'), await guess('النجف'), await guess(null)], ['سيف منصور', 'حسين ثابت', 'سيف منصور']);
}
console.log(fail ? `\n✗ ${fail} فشل` : '\n✓ كلها نجحت');
await prisma.$disconnect();
process.exit(fail ? 1 : 0);
