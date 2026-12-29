// مندوب المحافظة يرى أسماء غيره في مناطق محافظته أثناء الكتابة — قاعدة **فارغة مؤقتة** فقط.
//   DATABASE_URL=postgresql://t@127.0.0.1:55437/t node scripts/test-survey-scope.mjs
import assert from 'node:assert/strict';
if (!/127\.0\.0\.1:5543\d/.test(process.env.DATABASE_URL || '')) { console.error('قاعدة اختبار مؤقتة فقط (127.0.0.1:5543x)'); process.exit(1); }
const { default: prisma } = await import('../server/lib/prisma.js');
const S = await import('../server/modules/rep-field-survey/rep-field-survey.service.js');
if (await prisma.user.count()) { console.error('القاعدة ليست فارغة'); process.exit(1); }

const user = (username, x = {}) => prisma.user.create({ data: { username, passwordHash: 'x', role: 'scientific_rep', ...x } });
const [bg, diyala, basra] = await Promise.all(['بغداد', 'ديالى', 'البصرة'].map(name => prisma.province.create({ data: { name } })));
const mansour = await prisma.area.create({ data: { name: 'المنصور', provinceId: bg.id } });
await prisma.area.create({ data: { name: 'بعقوبة', provinceId: diyala.id } });
await prisma.area.create({ data: { name: 'الزبير', provinceId: basra.id } });
const office = await prisma.scientificOffice.create({ data: { name: 'مكتب' } });
const company = await prisma.scientificCompany.create({ data: { name: 'شركة', officeId: office.id } });
const team = await prisma.provinceTeam.create({ data: { officeId: office.id, provinceId: diyala.id } });
const old = await user('old'), prov = await user('prov'), city = await user('city'), none = await user('none');
const alone = await user('alone', { permissions: JSON.stringify({ disabledFeatures: ['rep_field_survey_shared'] }) });
for (const u of [prov, alone]) await prisma.provinceRepAssignment.create({ data: { teamId: team.id, repUserId: u.id, companyId: company.id } });
await prisma.userAreaAssignment.create({ data: { userId: city.id, areaId: mansour.id } });
const entry = (name, areaName, kind = 'doctor') => prisma.repFieldSurveyEntry.create({ data: { userId: old.id, kind, name, areaName, latitude: 33, longitude: 44 } });
await entry('احمد علي', 'بعقوبه'); await entry('الشفاء', 'بعقوبة', 'pharmacy'); await entry('سعد كريم', 'المنصور'); await entry('رنا خالد', 'الزبير');

const sees = async u => (await S.listEntries(u)).entries.map(e => e.name).sort();
assert.deepEqual(await sees(prov), ['احمد علي', 'الشفاء'].sort());  // محافظته فقط، لا بغداد ولا البصرة
assert.ok((await S.listEntries(prov)).entries.every(e => e.hidden)); // للاقتراحات فقط، لا في قائمته
assert.equal((await S.checkName(prov, { kind: 'doctor', name: 'أحمد على', areaName: 'بعقوبة' })).matches.length, 1);
assert.equal((await S.checkName(prov, { kind: 'pharmacy', name: 'صيدلية الشفاء' })).matches.length, 1);
assert.deepEqual(await sees(city), ['سعد كريم']);
assert.deepEqual(await sees(none), []);
assert.deepEqual(await sees(alone), []);                            // الوضع المستقل كما هو

// طبيب اختير من الاقتراحات مع صيدلية: يُربط السجل نفسه ولو في منطقة أخرى من مناطقه، ولا يُنشأ ثانٍ
await prisma.area.create({ data: { name: 'الخالص', provinceId: diyala.id } });
const byName = name => prisma.repFieldSurveyEntry.findMany({ where: { kind: 'doctor', name } });
const [ahmed] = await byName('احمد علي'), [rana] = await byName('رنا خالد');
const res = await S.createPharmacyEntry(prov, { name: 'النور', areaName: 'الخالص', latitude: 33, longitude: 44, accuracy: 5,
  doctors: [{ name: 'احمد علي', entryId: ahmed.id, specialty: 'اختصاص قديم' }, { name: 'رنا خالد', entryId: rana.id }, { name: 'طبيب جديد' }] });
assert.deepEqual(res.nearby, { created: 2, linkedOwn: 0, linkedPeer: 1, failed: 0 }); // رنا خارج نطاقه: لا يُمسّ سجلها
const [linked, ...more] = await byName('احمد علي');
assert.equal(more.length, 0);
assert.deepEqual([linked.nearPharmacies, linked.confirmedByIds, linked.areaName], [['النور'], [prov.id], 'بعقوبه']);
assert.deepEqual((await prisma.repFieldSurveyEntry.findUnique({ where: { id: rana.id } })).nearPharmacies, []);

// دمج اثنين من بطاقة فيها ثالث غير محدد: يُحفظ أنه اسم آخر، مرة واحدة، ولا يُقبل نوع آخر
const m = []; for (const n of ['مثنى محسن', 'مثنى محسن', 'المياسين']) m.push((await entry(n, 'المنصور')).id);
const shop = (await entry('المياسين', 'المنصور', 'pharmacy')).id;
await S.mergeEntries({ id: 0, role: 'admin' }, { ids: [m[0], m[1]], keepId: m[1], differentIds: [m[2], m[2], m[0], shop, 999999] });
assert.deepEqual((await prisma.repSurveyNotSame.findMany()).map(p => [p.a, p.b]), [[m[1], m[2]]]);
// «حي الجامعة» و«حي جامعه» منطقة واحدة: اسم واحد في العرض، والسجل المحفوظ كما هو
const uni = await prisma.area.create({ data: { name: 'حي جامعه', provinceId: bg.id } });
await prisma.area.create({ data: { name: 'الجامعة', provinceId: basra.id } }); // اسم مشترك مع محافظة أخرى
const wahab = await user('wahab');
await prisma.userAreaAssignment.create({ data: { userId: wahab.id, areaId: uni.id } });
await entry('دار المعروف', 'حي الجامعة', 'pharmacy'); await entry('بلال ناطق', 'حي جامعه'); await entry('سرى احمد', '\u200fالجامعه');
const rowsOf = async u => (await S.listEntries(u)).entries;
assert.deepEqual((await rowsOf(wahab)).map(e => e.areaName), ['حي جامعه', 'حي جامعه', 'حي جامعه']);
assert.deepEqual((await S.mySurveyAreas(wahab)).assigned, ['حي جامعه']);
assert.equal((await S.checkName(wahab, { kind: 'pharmacy', name: 'دار المعروف', areaName: 'حي جامعه' })).matches.length, 1);
assert.ok((await rowsOf({ id: 0, role: 'admin' })).filter(e => /جامع/.test(e.areaName)).every(e => e.areaName === 'حي جامعه'));
assert.equal(await prisma.repFieldSurveyEntry.count({ where: { areaName: 'حي الجامعة' } }), 1);

// تأكيد صيدلية زميل مع أطباء جدد: الجدد باسم من كتبهم وبوقت كتابتهم، مرتبطون بالصيدلية نفسها
const at = new Date(Date.now() - 3 * 3600e3).toISOString(), gps = { latitude: 33, longitude: 44, accuracy: 5 };
const zikra = await entry('ذكره شفاء', 'المنصور', 'pharmacy');
await entry('منى سالم', 'المنصور');
const ok = await S.confirmEntry(city, zikra.id, { confirmer: gps, capturedAt: at, doctors: [{ name: 'غسان التميمي' }, { name: 'منى سالم' }] });
assert.deepEqual(ok.nearby, { created: 1, linkedOwn: 0, linkedPeer: 1, failed: 0 });
assert.deepEqual([ok.entry.userId, ok.entry.confirmedByIds], [old.id, [city.id]]);
const [ghassan, ...dup1] = await byName('غسان التميمي');
assert.deepEqual([ghassan.userId, ghassan.createdAt.toISOString(), dup1.length], [city.id, at, 0]);
assert.equal((await byName('منى سالم')).length, 1);
const linkOf = async (u, id) => (await rowsOf(u)).find(e => e.id === id).pharmacyIds;
assert.deepEqual(await linkOf(city, ghassan.id), [zikra.id]);
// إعادة التأكيد لا تكرّر، وتغيير اسم الصيدلية من صاحبها يصل إلى طبيب الزميل
await S.confirmEntry(city, zikra.id, { confirmer: gps, doctors: [{ name: 'غسان التميمي' }] });
assert.equal((await byName('غسان التميمي')).length, 1);
await S.updateEntry(old, zikra.id, { name: 'ذكرى الشفاء' });
assert.deepEqual((await byName('غسان التميمي'))[0].nearPharmacies, ['ذكرى الشفاء']);
// والعكس: صيدلية جديدة كُتبت مع طبيب زميل
const saad = (await byName('سعد كريم'))[0];
await S.confirmEntry(city, saad.id, { confirmer: gps, nearPharmacies: ['الربيع'] });
const rabee = await prisma.repFieldSurveyEntry.findMany({ where: { name: 'الربيع' } });
assert.deepEqual(rabee.map(p => p.userId), [city.id]);
assert.deepEqual(await linkOf(city, saad.id), [rabee[0].id]);
// تعديل بلا تأكيد من زميل مثله، أما الإدارة فتحت المالك
await S.updateEntry(city, zikra.id, { addDoctors: [{ name: 'نجم الخالدي' }] });
assert.equal((await byName('نجم الخالدي'))[0].userId, city.id);
await S.updateEntry({ id: 0, role: 'admin' }, zikra.id, { addDoctors: [{ name: 'لطيف عيسى' }] });
assert.equal((await byName('لطيف عيسى'))[0].userId, old.id);
console.log('✓ survey-scope');
await prisma.$disconnect();
