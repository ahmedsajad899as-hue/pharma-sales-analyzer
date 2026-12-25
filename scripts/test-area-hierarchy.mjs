// اختبار المناطق الرئيسية/الفرعية ودمج الأسماء على قاعدة **فارغة مؤقتة**.
//   DATABASE_URL=postgresql://t@127.0.0.1:55432/t node scripts/test-area-hierarchy.mjs
import assert from 'node:assert/strict';
if (!/127\.0\.0\.1:5543\d/.test(process.env.DATABASE_URL || '')) { console.error('قاعدة اختبار مؤقتة فقط (127.0.0.1:5543x)'); process.exit(1); }
const { default: prisma } = await import('../server/lib/prisma.js');
const H = await import('../server/lib/areaHierarchy.js');
const { resolveAreaByName, buildKnownAreaLookup } = await import('../server/lib/areaResolver.js');
const { resolveEffectiveAreaNames, saveUserAreaAssignments } = await import('../server/lib/areaScope.js');
const { buildAreaNameIndex } = await import('../server/lib/surveyDoctors.js');
const { mergeAreaInto } = await import('../server/lib/mergeAreas.js');
const { normalizeAreaName } = await import('../server/lib/itemResolver.js');
const S = await import('../server/modules/rep-field-survey/rep-field-survey.service.js');

const names = async uid => (await resolveEffectiveAreaNames(uid)).sort();
const area = (name, data = {}) => prisma.area.create({ data: { name, ...data } });
const user = (username, role) => prisma.user.create({ data: { username, passwordHash: 'x', role } });

await prisma.repFieldSurveyEntry.deleteMany(); await prisma.repSurveyAreaRename.deleteMany(); await prisma.areaAlias.deleteMany();
await prisma.userAreaAssignment.deleteMany(); await prisma.scientificRepArea.deleteMany(); await prisma.area.deleteMany();
await prisma.activityLog.deleteMany(); await prisma.user.deleteMany(); await prisma.scientificRepresentative.deleteMany(); await prisma.province.deleteMany();

const bg = await prisma.province.create({ data: { name: 'بغداد' } });
const anbar = await prisma.province.create({ data: { name: 'الأنبار' } });
const karkh = await prisma.subProvince.create({ data: { name: 'الكرخ', provinceId: bg.id } });
const dora = await area('الدورة', { provinceId: bg.id, subProvinceId: karkh.id });
const mahdiya = await area('المهدية', { provinceId: bg.id });
const loose = await area('الدورة - الصحة');
await area('المنصور', { provinceId: bg.id });
const ameriya = await area('عامرية الفلوجة', { provinceId: anbar.id });
await prisma.areaAlias.create({ data: { fromKey: 'طعمه', fromName: 'الطعمة', areaId: dora.id, confidence: 'confirmed' } });

const whole = await user('whole', 'scientific_rep'), part = await user('part', 'scientific_rep'), emp = await user('emp', 'office_employee');
await saveUserAreaAssignments(whole.id, [dora.id]);
await saveUserAreaAssignments(part.id, [mahdiya.id]);

// الاقتراحات
const sug = (await H.loadHierarchySuggestions()).find(s => s.parentId === dora.id);
assert.deepEqual(sug.children.map(c => c.name).sort(), ['الدورة - الصحة', 'الطعمة', 'المهدية'].sort());

// رئيسية دُمجت فرعياتها كلها: لا صف فرعياً لها، والاقتراح يُستخرج من الأسماء المدموجة
{
  const al = (fromName, areaId = 1) => ({ fromName, areaId, fromKey: normalizeAreaName(fromName) });
  const r = H.suggestHierarchy({
    areas: [{ id: 1, name: 'الدورة', parentId: null, provinceId: 1 }, { id: 2, name: 'مدينة الصدر', parentId: null, provinceId: 1 }],
    aliases: [al('دوره - طعمه'), al('الدورة شارع ٦٠'), al('شارع 60'), al('الدورة - شارع الفورتات'), al('Aldorah'), al('الدورة مقابل حديقة الميكانيك'), al('الطعمة', 2), al('فلكة 83', 2)],
  });
  const of = id => r.find(s => s.parentId === id).children.map(c => `${c.name}:${c.sure}`);
  assert.deepEqual(of(1), ['شارع 60:true', 'طعمه:true', 'شارع الفورتات:false']);
  assert.deepEqual(of(2), ['فلكة 83:false']);
}

// الربط: صف موجود + اسم سبق دمجه في الرئيسية
const st = await H.addSubAreas({ parentId: dora.id, childIds: [mahdiya.id, loose.id], names: ['الطعمة'] });
assert.deepEqual([st.linked, st.created, st.affectedUsers], [2, 1, 1]);
const tuma = await prisma.area.findFirst({ where: { name: 'الطعمة' } });
assert.deepEqual([tuma.parentId, tuma.provinceId, tuma.subProvinceId], [dora.id, bg.id, karkh.id]);
assert.deepEqual(await names(whole.id), ['الدورة', 'الدورة - الصحة', 'الطعمة', 'المهدية']);
assert.deepEqual(await names(part.id), ['المهدية']);
assert.equal(await prisma.userAreaAssignment.count({ where: { userId: whole.id } }), 4);
// فرعية تُضاف لاحقاً تصل لصاحب الرئيسية تلقائياً
await H.addSubAreas({ parentId: dora.id, names: ['شارع 60'] });
assert.ok((await names(whole.id)).includes('شارع 60'));
assert.ok(!(await names(part.id)).includes('شارع 60'));
// اسم مركّب كان مدموجاً في الرئيسية ينتقل إلى الفرعية
await prisma.areaAlias.create({ data: { fromKey: normalizeAreaName('الدورة شارع ٦٠'), fromName: 'الدورة شارع ٦٠', areaId: dora.id, confidence: 'confirmed' } });
await H.addSubAreas({ parentId: dora.id, names: ['شارع 60'] });
assert.equal((await prisma.areaAlias.findFirst({ where: { fromName: 'الدورة شارع ٦٠' } })).areaId, (await prisma.area.findFirst({ where: { name: 'شارع 60' } })).id);
assert.equal((await resolveAreaByName('الدورة - شارع ٦٠')).area.name, 'شارع 60');

// قراءة الملفات
for (const [raw, want] of [['دورة طعمه', 'الطعمة'], ['شارع60 الدوره', 'شارع 60'], ['الطعمه', 'الطعمة'], ['الدوره', 'الدورة']]) {
  assert.equal((await resolveAreaByName(raw)).area.name, want, raw);
  if (raw !== 'شارع60 الدوره') assert.equal((await buildKnownAreaLookup())(raw)?.name, want, raw);
}
const idx = await buildAreaNameIndex([{ id: tuma.id, name: tuma.name }]);
assert.equal(idx.get('دوره طعمه')?.id, tuma.id);

// الممنوعات
await assert.rejects(H.addSubAreas({ parentId: mahdiya.id, names: ['س'] }), /فرعية أصلاً/);
await assert.rejects(H.addSubAreas({ parentId: dora.id, childIds: [ameriya.id] }), /محافظة أخرى/);
await assert.rejects(H.addSubAreas({ parentId: dora.id, childIds: [dora.id] }), /نفسها/);

// السيرفي: صيغ إملائية + دمج + تنظيم
const e = (areaName, kind = 'doctor') => prisma.repFieldSurveyEntry.create({ data: { userId: part.id, kind, name: `ن${Math.random()}`, areaName, latitude: 1, longitude: 1 } });
for (const a of ['الحارثيه', 'الحارثية', 'حارثية ', 'حي الحارثيه', 'الكندي', 'المهدية', 'المهديه', 'ابو طيارة']) await e(a);
const r = await S.renameSurveyArea(emp, { from: 'الكندي', to: 'الحارثية' });
assert.equal(r.updated, 4);
assert.equal(await prisma.repFieldSurveyEntry.count({ where: { areaName: 'الحارثية' } }), 5);
assert.equal((await S.renameSurveyArea(emp, { from: 'المهدية', to: 'المهدية' })).updated, 1); // توحيد صيغ فقط
await assert.rejects(S.renameSurveyArea(emp, { from: 'المهدية', to: 'المهدية' }), /مطابق/);
await assert.rejects(S.setSurveySubAreas(emp, { parent: 'الدورة', add: ['ابو طيارة'] }), /السوبر أدمن/); // 12-25: لا إنشاء من السيرفي
await area('ابو طيارة');
await S.setSurveySubAreas(emp, { parent: 'الدورة', add: ['ابو طيارة'] });
const listed = await S.listEntries(emp, {});
const parents = listed.areaParents ?? {};
assert.deepEqual(parents, { 'المهدية': 'الدورة', 'ابو طيارة': 'الدورة' });
await S.renameSurveyArea(emp, { from: 'ابو طيارة', to: 'شارع ابو طيارة' });
assert.equal((await H.parentNamesFor(['شارع ابو طيارة']))['شارع ابو طيارة'], 'الدورة');
await S.setSurveySubAreas(emp, { parent: 'الدورة', remove: ['شارع ابو طيارة'] });
assert.deepEqual(await H.parentNamesFor(['شارع ابو طيارة']), {});
await assert.rejects(S.setSurveySubAreas(part, { parent: 'الدورة', add: ['س'] }), /المكتب فقط/);

// دمج رئيسية في أخرى: الفرعيات تنتقل ولا يفقد أحد نطاقه
const dora2 = await area('الدورة الكبرى', { provinceId: bg.id });
await mergeAreaInto(prisma, dora.id, dora2.id);
assert.equal(await prisma.area.count({ where: { parentId: dora2.id } }), 4); // الصحة، الطعمة، المهدية، شارع 60
assert.equal((await names(whole.id)).length, 6); // الكبرى + 4 فرعية + «شارع ابو طيارة» (كانت عنده قبل الفكّ)
// دمج الرئيسية في فرعيتها
await mergeAreaInto(prisma, dora2.id, tuma.id);
const after = await prisma.area.findUnique({ where: { id: tuma.id }, include: { children: true } });
assert.deepEqual([after.parentId, after.children.length], [null, 3]);
assert.equal(await H.detachSubAreas(after.children.map(c => c.id)), 3);

console.log('✅ area hierarchy: all passed');
await prisma.$disconnect(); process.exit(0);
