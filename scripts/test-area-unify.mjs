// توحيد مناطق التطبيق وسيرفي المندوب بالاتجاهين — على قاعدة **فارغة مؤقتة**.
//   DATABASE_URL=postgresql://t@127.0.0.1:55432/t node scripts/test-area-unify.mjs
import assert from 'node:assert/strict';
if (!/127\.0\.0\.1:5543\d/.test(process.env.DATABASE_URL || '')) { console.error('قاعدة اختبار مؤقتة فقط (127.0.0.1:5543x)'); process.exit(1); }
const { default: prisma } = await import('../server/lib/prisma.js');
const { renameArea, linkArea } = await import('../server/lib/areaUnify.js');
const { mergeAreaInto } = await import('../server/lib/mergeAreas.js');
const { resolveAreaByName } = await import('../server/lib/areaResolver.js');
const { getAreaOrigins } = await import('../server/lib/areaOrigins.js');
const S = await import('../server/modules/rep-field-survey/rep-field-survey.service.js');

await prisma.repFieldSurveyEntry.deleteMany(); await prisma.repSurveyAreaRename.deleteMany(); await prisma.areaAlias.deleteMany();
await prisma.userAreaAssignment.deleteMany(); await prisma.scientificRepArea.deleteMany(); await prisma.area.deleteMany();
await prisma.activityLog.deleteMany(); await prisma.user.deleteMany(); await prisma.scientificRepresentative.deleteMany(); await prisma.province.deleteMany();

const prov = name => prisma.province.create({ data: { name } });
const area = (name, data = {}) => prisma.area.create({ data: { name, ...data } });
const user = (username, role) => prisma.user.create({ data: { username, passwordHash: 'x', role } });
const bg = await prov('بغداد'), babil = await prov('بابل');
const rep = await user('rep', 'scientific_rep'), emp = await user('emp', 'office_employee'), mgr = await user('mgr', 'company_manager');
const entry = areaName => prisma.repFieldSurveyEntry.create({ data: { userId: rep.id, kind: 'doctor', name: `ن${Math.random()}`, areaName, latitude: 1, longitude: 1 } });
const count = areaName => prisma.repFieldSurveyEntry.count({ where: { areaName } });
const byName = name => prisma.area.findFirst({ where: { name } });

const hilla = await area('الحله', { provinceId: babil.id }), musayyab = await area('المسيب', { provinceId: babil.id });
const dora = await area('الدورة', { provinceId: bg.id });
await area('شارع 60', { provinceId: bg.id, parentId: dora.id });

// 1) المثال المطلوب: «الحلة - شارع 60» داخل الحلة / بابل
for (const a of ['الحلة - شارع 60', 'الحلة - شارع 60', 'الحلة - شارع الاطباء', 'المسيب القديم', 'سده']) await entry(a);
// المناطق تُنشأ من السوبر أدمن فقط (2026-12-25): الاسم الجديد يُرفض من السيرفي، ثم يضيفه هو
await assert.rejects(S.linkSurveyArea(emp, { name: 'الحلة - شارع 60', parentId: hilla.id }), /السوبر أدمن/);
await assert.rejects(S.setSurveySubAreas(emp, { parent: 'الحلة', add: ['شارع مجهول'] }), /السوبر أدمن/);
assert.equal(await byName('الحلة - شارع 60'), null);
await linkArea({ name: 'الحلة - شارع 60', parentId: hilla.id });
const h60 = await byName('الحلة - شارع 60');
assert.deepEqual([h60.parentId, h60.provinceId, h60.needsReview], [hilla.id, babil.id, false]);
let list = await S.listEntries(emp, {});
// مكتب بلا مناديب مرتبطين: نفحص الربط نفسه
const { areaLinksFor } = await import('../server/lib/areaHierarchy.js');
let links = await areaLinksFor(['الحلة - شارع 60', 'سده']);
assert.deepEqual([links['الحلة - شارع 60'].province, links['الحلة - شارع 60'].parent, links['سده']], ['بابل', 'الحله', undefined]);
assert.equal((await byName('شارع 60')).parentId, dora.id); // شارع الدورة لم يُمسّ
// صف موجود بمحافظة خطأ ينتقل مع رئيسيته
await area('الحلة - شارع الاطباء', { provinceId: bg.id, needsReview: true });
await S.linkSurveyArea(emp, { name: 'الحلة - شارع الاطباء', parentId: hilla.id });
assert.equal((await byName('الحلة - شارع الاطباء')).provinceId, babil.id);

// 2) منطقة مستقلة داخل محافظة
await assert.rejects(S.linkSurveyArea(emp, { name: 'سده', provinceId: babil.id }), /السوبر أدمن/);
await linkArea({ name: 'سده', provinceId: babil.id });
assert.equal((await byName('سده')).provinceId, babil.id);

// 3) «هي نفسها»: دمج، والسجلات تأخذ اسم التطبيق، والملفات القادمة كذلك
const same = await S.linkSurveyArea(emp, { name: 'المسيب القديم', sameAsId: musayyab.id });
assert.equal(same.updated, 1);
assert.equal(await count('المسيب'), 1);
assert.equal((await resolveAreaByName('المسيب القديم')).area.id, musayyab.id);
await assert.rejects(S.linkSurveyArea(emp, { name: 'المسيب', sameAsId: dora.id }), /محافظتين مختلفتين/);

// 4) التطبيق ← السيرفي: تسمية ثم دمج
assert.equal(await renameArea(h60.id, 'شارع الستين'), 2);
assert.equal(await count('شارع الستين'), 2);
assert.equal((await resolveAreaByName('الحلة شارع 60')).area.id, h60.id);
const sadda = await byName('سده'), big = await area('سدة الهندية', { provinceId: babil.id });
await mergeAreaInto(prisma, sadda.id, big.id);
assert.equal(await count('سدة الهندية'), 1);
// تسمية الرئيسية لا تضيّع الاسم المركّب لفرعياتها
await prisma.area.update({ where: { id: (await byName('الحلة - شارع الاطباء')).id }, data: { name: 'شارع الاطباء' } });
await renameArea(hilla.id, 'مركز الحلة');
assert.equal((await resolveAreaByName('الحلة - شارع الاطباء')).area.name, 'شارع الاطباء');
assert.equal((await resolveAreaByName('الحلة')).area.id, hilla.id);

// 5) السيرفي ← التطبيق: تسمية، ودمج اسمين معروفين
await S.renameSurveyArea(emp, { from: 'شارع الستين', to: 'شارع 60 الحلة' });
assert.equal((await prisma.area.findUnique({ where: { id: h60.id } })).name, 'شارع 60 الحلة');
assert.equal((await prisma.area.findUnique({ where: { id: h60.id } })).parentId, hilla.id);
const m = await S.renameSurveyArea(emp, { from: 'سدة الهندية', to: 'المسيب' });
assert.equal(m.merged, true);
assert.equal(await prisma.area.count({ where: { id: big.id } }), 0);
assert.equal(await count('المسيب'), 2);

// 6) مدير الشركة: ينقل السجلات إلى اسم من التطبيق، ولا يغيّر الكتالوج ولا يخترع اسماً
await assert.rejects(S.renameSurveyArea(mgr, { from: 'المسيب', to: 'اسم جديد تماما' }), /ليست من مناطق التطبيق/);
await S.renameSurveyArea(mgr, { from: 'شارع 60 الحلة', to: 'المسيب' });
assert.ok(await prisma.area.findUnique({ where: { id: h60.id } }));
assert.equal(await count('المسيب'), 4);
await assert.rejects(S.linkSurveyArea(mgr, { name: 'المسيب', provinceId: bg.id }), /المكتب فقط/);
assert.ok((await S.listAreaCatalog(mgr)).areas.length > 3);

// 7) الإضافة من السيرفي: صيغة اسم موجود تأخذ كتابته، والمندوب لا يُدخل منطقة خارج مناطقه (قاعدة 12-21)
await prisma.userAreaAssignment.create({ data: { userId: rep.id, areaId: musayyab.id } });
const coords = { latitude: 33, longitude: 44, accuracy: 5 };
await S.createPharmacyEntry(rep, { name: 'صيدلية أ', areaName: 'مسيب', ...coords });
assert.equal(await count('المسيب'), 5);
await assert.rejects(S.createPharmacyEntry(rep, { name: 'صيدلية ب', areaName: 'المدحتية', ...coords }), /ليست من مناطقك/);
assert.equal(await byName('المدحتية'), null);
await assert.rejects(S.createPharmacyEntry(emp, { name: 'صيدلية ج', areaName: 'المدحتية', ...coords }));
assert.equal(await byName('المدحتية'), null);

// 8) الاسم المكرر بمحافظتين: لا تُنقل سجلات إلى نص يشير لمنطقة أخرى
const dup1 = await area('المركز', { provinceId: bg.id }), dup2 = await area('المركز', { provinceId: babil.id }), x = await area('وسط المدينة', { provinceId: babil.id });
await entry('وسط المدينة');
await mergeAreaInto(prisma, x.id, dup2.id);
assert.equal(await count('المركز'), 0);
assert.equal((await resolveAreaByName('وسط المدينة')).area.id, dup2.id);

// 9) قاعدة تسمية قديمة لا تخطف منطقة جديدة بالاسم نفسه في محافظة أخرى (القادسية، 12-28)
{
  const { repairSurveyAreaProvince } = await import('../server/lib/repairSurveyAreaProvince.js');
  const { invalidateSurveyRenameCache } = await import('../server/lib/surveyAreaSync.js');
  const qad = await prov('القادسية');
  await area('الحلة - شارع العيادات', { provinceId: babil.id });
  const rule = { fromName: 'شارع العيادات', toName: 'الحلة - شارع العيادات' };
  await prisma.repSurveyAreaRename.create({ data: rule });
  invalidateSurveyRenameCache();
  const add = n => S.createPharmacyEntry(emp2, { name: n, areaName: 'شارع العيادات', ...coords });
  const emp2 = await user('qrep', 'scientific_rep');
  const { areaId } = await linkArea({ name: 'شارع العيادات', provinceId: qad.id });
  assert.equal(await prisma.repSurveyAreaRename.count({ where: { fromName: rule.fromName } }), 0); // الإنشاء يُسقط القاعدة
  await prisma.repSurveyAreaRename.create({ data: rule }); // حالة الإنتاج: القاعدة بقيت بعد الإنشاء
  invalidateSurveyRenameCache();
  await prisma.userAreaAssignment.create({ data: { userId: emp2.id, areaId } });
  await add('صيدلية القادسية');
  assert.equal(await count('شارع العيادات'), 1);
  // التصحيح: سجل مندوب القادسية فقط، وسجل غيره يبقى
  const office = await prisma.scientificOffice.create({ data: { name: `مكتب ${Date.now()}` } });
  await prisma.provinceTeam.create({ data: { officeId: office.id, provinceId: qad.id, leaderUserId: emp2.id } });
  const wrong = await prisma.repFieldSurveyEntry.create({ data: { userId: emp2.id, kind: 'doctor', name: 'د', areaName: rule.toName, latitude: 1, longitude: 1 } });
  await entry(rule.toName);
  assert.equal(await repairSurveyAreaProvince({ dryRun: true }), 1);
  assert.equal(await count(rule.toName), 2);
  assert.equal(await repairSurveyAreaProvince({ dryRun: false }), 1);
  assert.equal((await prisma.repFieldSurveyEntry.findUnique({ where: { id: wrong.id } })).areaName, 'شارع العيادات');
  assert.equal(await count(rule.toName), 1);
}

// مصدر المنطقة يذكر سيرفي المندوب
const o = (await getAreaOrigins([musayyab.id])).get(musayyab.id);
assert.deepEqual([o[0].kind, o[0].count, o[0].reps[0].name], ['field_survey', 5, 'rep']);

console.log('✅ area unify: all passed');
await prisma.$disconnect(); process.exit(0);
