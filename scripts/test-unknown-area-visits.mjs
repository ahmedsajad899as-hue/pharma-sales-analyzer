// المناطق من السوبر أدمن فقط + خانة «منطقة غير معلومة» في تحليل الزيارات (2026-12-25).
// على قاعدة **فارغة مؤقتة** خاصة بك (الاختبار يمسح الجداول):
//   DATABASE_URL=postgresql://t@127.0.0.1:55439/t1 npm run test:unknown-area
import assert from 'node:assert/strict';
if (!/127\.0\.0\.1:5543\d/.test(process.env.DATABASE_URL || '')) { console.error('قاعدة اختبار مؤقتة فقط (127.0.0.1:5543x)'); process.exit(1); }
const { default: prisma } = await import('../server/lib/prisma.js');
const D = await import('../server/modules/doctors/doctors.controller.js');
const { assignGeneralArea, settleGeneralArea, settleKnownGeneralAreas, listGeneralAreas } = await import('../server/lib/generalAreas.js');
const { mergeAreaInto } = await import('../server/lib/mergeAreas.js');
const SD = await import('../server/lib/surveyDoctors.js');
const SP = await import('../server/lib/surveyPharmacies.js');
const reps = await import('../server/modules/representatives/representatives.service.js');
const sci = await import('../server/modules/scientific-reps/scientific-reps.service.js');

const tables = (await prisma.$queryRaw`SELECT tablename FROM pg_tables WHERE schemaname = 'public'`).map(t => `"${t.tablename}"`);
await prisma.$executeRawUnsafe(`TRUNCATE ${tables.join(', ')} RESTART IDENTITY CASCADE`);
const log = console.log; console.log = () => {};

const bg = await prisma.province.create({ data: { name: 'بغداد', sortOrder: 1 } });
const area = (name, data = {}) => prisma.area.create({ data: { name, provinceId: bg.id, ...data } });
const mansour = await area('المنصور'), dora = await area('الدورة');
const survey = await prisma.masterSurvey.create({ data: { name: 'سيرفي', isActive: true } });
const mgr = await prisma.user.create({ data: { username: 'mgr', passwordHash: 'x', role: 'company_manager' } });
const mkRep = async (n) => {
  const rep = await prisma.scientificRepresentative.create({ data: { name: n, userId: mgr.id } });
  const user = await prisma.user.create({ data: { username: n, passwordHash: 'x', role: 'scientific_rep', linkedRepId: rep.id } });
  await prisma.userAreaAssignment.create({ data: { userId: user.id, areaId: mansour.id } });
  await prisma.userManagerAssignment.create({ data: { userId: user.id, managerId: mgr.id } });
  return { rep, user };
};
const A = await mkRep('مندوب أ'), B = await mkRep('مندوب ب');
const at = new Date(2026, 11, 5, 12);
const docVisit = async (r, name, areaName, { areaId = null, linked = true, n = 1 } = {}) => {
  const sd = linked ? await prisma.masterSurveyDoctor.create({ data: { surveyId: survey.id, name, areaName } }) : null;
  const d = await prisma.doctor.create({ data: { name, areaId, userId: mgr.id, masterSurveyDoctorId: sd?.id ?? null } });
  for (let i = 0; i < n; i++) await prisma.doctorVisit.create({ data: { doctorId: d.id, scientificRepId: r.rep.id, userId: mgr.id, visitDate: at, feedback: 'pending' } });
  return d;
};
const phVisit = (r, pharmacyName, areaName, areaId = null) => prisma.pharmacyVisit.create({ data: { pharmacyName, areaName, areaId, scientificRepId: r.rep.id, userId: mgr.id, visitDate: at } });
const call = async (fn, user, query = {}) => {
  let out; await fn({ user, query: { month: '12', year: '2026', ...query } }, { json: j => { out = j; }, status() { return this; } }, e => { throw e; });
  return out;
};
const brief = (areas, k) => Object.fromEntries(areas.filter(a => a[k]).map(a => [a.name, a[k]]));
const U = 'منطقة غير معلومة';

await docVisit(A, 'سامر كريم جواد', 'المنصور', { areaId: mansour.id });
const x1 = await docVisit(A, 'زيد حارث نوري', 'شارع الكويتي', { n: 2 });
await docVisit(A, 'ليث عماد فاضل', '', { linked: false });
await docVisit(B, 'مهند راضي سلمان', 'محلة ٩٩');
await docVisit(B, 'وسام ناظم شاكر', 'الدورة', { areaId: dora.id }); // موجودة وليست من مناطقه
await phVisit(A, 'صيدلية النور', 'شارع الكويتي'); await phVisit(A, 'صيدلية النور', 'محلة ٩٩'); await phVisit(A, 'صيدلية الشفاء', null, mansour.id);

// 1) لكل مندوب خانته، ولا زيارة تضيع
let a = await call(D.visitsByArea, A.user);
assert.deepEqual(brief(a.areas, 'totalVisits'), { [U]: 3, 'المنصور': 1 });
assert.equal(a.areas[0].name, U); assert.equal(a.areas[0].id, -1);
assert.deepEqual(a.areas[0].doctors.map(d => [d.name, d.rawArea, d.id > 0]).sort(), [['زيد حارث نوري', 'شارع الكويتي', true], ['ليث عماد فاضل', null, false]].sort());
assert.equal(a.hiddenVisits.length, 0);
let b = await call(D.visitsByArea, B.user);
assert.deepEqual(brief(b.areas, 'totalVisits'), { [U]: 1, 'الدورة': 1 });
assert.deepEqual(brief((await call(D.visitsByArea, mgr, { repUserId: String(B.user.id) })).areas, 'totalVisits'), { [U]: 1, 'الدورة': 1 });
const all = await call(D.visitsByArea, mgr);
assert.equal(all.areas.reduce((s, x) => s + x.totalVisits, 0), 6);
assert.ok(!('doctor' in (all.hiddenVisits[0] ?? {})));

// 2) الصيدليات: اسم واحد بنصّي منطقة = صيدليتان
let p = await call(D.pharmacyVisitsByArea, A.user);
assert.deepEqual(brief(p.areas, 'totalVisits'), { [U]: 2, 'المنصور': 1 });
assert.deepEqual(p.areas[0].pharmacies.map(x => x.rawArea).sort(), ['شارع الكويتي', 'محلة ٩٩'].sort());

// 3) جدول كل المندوبين: خانة واحدة لكل مندوب
const sum = async () => Object.fromEntries((await D.computeRepsVisitsSummary(mgr, { month: 12, year: 2026 })).reps.map(r => [r.name, Object.fromEntries(r.areas.filter(x => x.doctorVisitCount + x.pharmacyVisitCount).map(x => [x.areaName, x.doctorVisitCount + x.pharmacyVisitCount]))]));
assert.deepEqual(await sum(), { 'مندوب أ': { [U]: 5, 'المنصور': 2 }, 'مندوب ب': { [U]: 1, 'الدورة': 1 } });

// 4) الربط بمنطقة موجودة ينقلها، ولو لم تكن من مناطق المندوب
await assignGeneralArea({ key: 'شارع الكويتي', areaId: dora.id });
a = await call(D.visitsByArea, A.user);
assert.deepEqual(brief(a.areas, 'totalVisits'), { [U]: 1, 'المنصور': 1, 'الدورة': 2 });
p = await call(D.pharmacyVisitsByArea, A.user);
assert.deepEqual(brief(p.areas, 'totalVisits'), { [U]: 1, 'المنصور': 1, 'الدورة': 1 });

// 5) ربط الاسم من مكان آخر (alias فقط، كملفات المبيعات)، والتراجع يعيدها
const al = await prisma.areaAlias.create({ data: { fromKey: (await import('../server/lib/itemResolver.js')).normalizeAreaName('محلة ٩٩'), fromName: 'محلة ٩٩', areaId: mansour.id } });
assert.deepEqual(brief((await call(D.visitsByArea, B.user)).areas, 'visitedCount'), { 'المنصور': 1, 'الدورة': 1 });
await prisma.areaAlias.delete({ where: { id: al.id } });
assert.equal(brief((await call(D.visitsByArea, B.user)).areas, 'totalVisits')[U], 1);

// 6) السوبر أدمن يضيف المنطقة بالاسم: تنتقل، ثم تُدمج فتتبعها
const m99 = await area('محلة ٩٩'); await settleGeneralArea(m99.id);
assert.equal(brief((await call(D.visitsByArea, B.user)).areas, 'totalVisits')['محلة ٩٩'], 1);
assert.equal(await prisma.pharmacyVisit.count({ where: { areaId: m99.id } }), 1);
await mergeAreaInto(prisma, m99.id, mansour.id);
assert.deepEqual(brief((await call(D.visitsByArea, B.user)).areas, 'visitedCount'), { 'المنصور': 1, 'الدورة': 1 });
assert.deepEqual(brief((await call(D.pharmacyVisitsByArea, A.user)).areas, 'totalVisits'), { 'المنصور': 2, 'الدورة': 1 });

// 7) لا مسار ينشئ منطقة
const n = await prisma.area.count();
const no = /غير موجودة ضمن المناطق/;
await assert.rejects(SD.createSurveyDoctor(survey.id, { name: 'ط', areaName: 'حي خيالي' }, mgr.id), no);
await assert.rejects(SP.createSurveyPharmacy(survey.id, { name: 'ص', areaName: 'حي خيالي' }, mgr.id), no);
const bulk = await SD.createSurveyDoctor(survey.id, { name: 'ط٢', areaName: 'حي خيالي' }, null, await SD.loadAreaNameIndex());
assert.equal(bulk.areaName, 'حي خيالي');
assert.equal((await SD.updateSurveyDoctor(survey.id, bulk.id, { name: 'ط٣', areaName: 'حي خيالي' }, null)).updated.name, 'ط٣'); // نص قديم لا يمنع التعديل
await assert.rejects(SD.updateSurveyDoctor(survey.id, bulk.id, { areaName: 'حي خيالي ثان' }, null), no);
const comm = await prisma.medicalRepresentative.create({ data: { name: 'تجاري' } });
await assert.rejects(reps.assignAreasByName(comm.id, ['المنصور', 'حي خيالي'], mgr.id), no);
await assert.rejects(sci.assignAreasByName(A.rep.id, ['حي خيالي'], mgr.id), no);
await assert.rejects(call((q, r, nx) => D.create({ ...q, body: { name: 'ط', areaName: 'حي خيالي' } }, r, nx), mgr), no);
assert.equal(await prisma.area.count(), n);
// 8) مناطق العرض تتبع المحافظة: بغداد بلا كربلاء، ومندوب بابل بلا كربلاء المعيَّنة لحسابه
const babil = await prisma.province.create({ data: { name: 'بابل', sortOrder: 2 } }), karbala = await prisma.province.create({ data: { name: 'كربلاء', sortOrder: 3 } });
const hilla = await area('الحله', { provinceId: babil.id }), kar = await area('كربلاء', { provinceId: karbala.id });
const P = await mkRep('مندوب بابل');
await prisma.userProvinceAssignment.create({ data: { userId: P.user.id, provinceId: babil.id } });
await prisma.scientificRepresentative.update({ where: { id: P.rep.id }, data: { repKind: 'pharmacy' } });
await prisma.userAreaAssignment.createMany({ data: [{ userId: P.user.id, areaId: kar.id }, { userId: B.user.id, areaId: kar.id }] });
await docVisit(P, 'طبيب الحلة الاول', 'الحله', { areaId: hilla.id });
await docVisit(P, 'طبيب كربلاء الاول', 'كربلاء', { areaId: kar.id });
await docVisit(B, 'طبيب كربلاء الثاني', 'كربلاء', { areaId: kar.id, n: 2 });
await phVisit(B, 'صيدلية كربلاء', 'كربلاء', kar.id);
const namesOf = r => r.areas.map(x => x.name);
const rep = String(P.user.id), prov = String(babil.id);
assert.ok(namesOf(await call(D.visitsByArea, mgr, { repUserId: rep })).includes('كربلاء')); // السلوك القديم: بلا نوع عرض
for (const q of [{ repUserId: rep, provinceScope: 'province', provinceId: prov }, { repUserId: rep, provinceScope: 'province' }]) {
  const r = await call(D.visitsByArea, mgr, q);
  assert.ok(namesOf(r).includes('الحله') && !namesOf(r).includes('كربلاء'));
  assert.deepEqual(r.otherProvinceVisits, [{ areaName: 'كربلاء', count: 1 }]);
}
for (const q of [{ provinceScope: 'baghdad' }, { provinceScope: 'baghdad', repUserId: String(B.user.id) }]) {
  const r = await call(D.visitsByArea, mgr, q);
  assert.ok(namesOf(r).includes('المنصور') && !namesOf(r).includes('كربلاء') && !namesOf(r).includes('الحله'));
  assert.deepEqual(r.otherProvinceVisits, [{ areaName: 'كربلاء', count: 2 }]);
  const ph = await call(D.pharmacyVisitsByArea, mgr, q);
  assert.ok(!namesOf(ph).includes('كربلاء'));
  assert.deepEqual(ph.otherProvinceVisits, [{ areaName: 'كربلاء', count: 1 }]);
}
// ملخص كل المندوبين يتبع العرض نفسه؛ وبلا نوع عرض (المتابعة، البوت) كل جهد المندوب
const summary = async (opts = {}) => (await D.computeRepsVisitsSummary(mgr, { month: 12, year: 2026, ...opts })).reps;
const bagh = (await summary({ provinceScope: 'baghdad' })).find(r => r.userId === B.user.id);
const free = (await summary()).find(r => r.userId === B.user.id);
assert.ok(!bagh.areas.some(x => x.areaName === 'كربلاء') && free.areas.some(x => x.areaName === 'كربلاء'));
assert.deepEqual([bagh.otherProvinceDoctorVisits, bagh.otherProvincePharmacyVisits], [[{ areaName: 'كربلاء', count: 2 }], [{ areaName: 'كربلاء', count: 1 }]]);
assert.equal(free.doctorVisitCount - bagh.doctorVisitCount, 2);
assert.equal(bagh.days.reduce((n, d) => n + d.doctorVisitCount, 0), bagh.doctorVisitCount);
assert.deepEqual(free.otherProvinceDoctorVisits, []);
for (const provinceId of [babil.id, null]) {
  const [only, ...rest] = await summary({ provinceScope: 'province', provinceId });
  assert.equal(rest.length, 0); assert.equal(only.userId, P.user.id);
  assert.ok(only.areas.some(x => x.areaName === 'الحله') && !only.areas.some(x => x.areaName === 'كربلاء'));
  assert.equal(only.doctorVisitCount, 1);
  assert.deepEqual(only.otherProvinceDoctorVisits, [{ areaName: 'كربلاء', count: 1 }]);
}
// 9) نص بلا areaId لا يُنسب لمنطقة محافظة بالاسم نفسه، والاسم المعروف يُثبَّت تلقائياً ويختفي من «المناطق العامة»
await area('الجمعيه', { provinceId: karbala.id });
const vJ = await phVisit(B, 'صيدلية الجمعية', 'حي الجمعية'), vS = await phVisit(B, 'صيدلية السوق', 'سوق السراي');
const dS = await docVisit(B, 'طبيب السوق', 'سوق السراي'), dZ = await docVisit(B, 'طبيب بلا زيارة', 'سوق السراي', { n: 0 });
assert.ok(brief((await call(D.pharmacyVisitsByArea, B.user)).areas, 'totalVisits')[U] >= 2);
const generalNames = async () => (await listGeneralAreas()).map(g => g.name);
assert.ok((await generalNames()).includes('حي الجمعية') && (await generalNames()).includes('سوق السراي'));
await prisma.areaAlias.create({ data: { fromKey: (await import('../server/lib/itemResolver.js')).normalizeAreaName('سوق السراي'), fromName: 'سوق السراي', areaId: dora.id } });
await settleKnownGeneralAreas();
const vS2 = await prisma.pharmacyVisit.findUnique({ where: { id: vS.id } });
assert.deepEqual([vS2.areaId, vS2.areaName], [dora.id, 'سوق السراي']);
assert.equal((await prisma.pharmacyVisit.findUnique({ where: { id: vJ.id } })).areaId, null);
assert.equal((await prisma.doctor.findUnique({ where: { id: dS.id } })).areaId, dora.id);
assert.equal((await prisma.doctor.findUnique({ where: { id: dZ.id } })).areaId, null); // نسخة سيرفي بلا زيارة: لا تُمسّ
assert.ok((await generalNames()).includes('حي الجمعية') && !(await generalNames()).includes('سوق السراي'));
assert.deepEqual(await settleKnownGeneralAreas(), { pharmacyVisits: 0, doctors: 0 });
// 10) مسح اسم من «المناطق العامة» ثم التراجع: الزيارات بمعرّفاتها وتفاصيلها، والأطباء يبقون
const { deleteGeneralArea } = await import('../server/lib/generalAreas.js');
const { undoAreaAction } = await import('../server/lib/areaActions.js');
const dJ = await docVisit(B, 'طبيب الجمعية', 'حي الجمعية', { n: 2 });
await prisma.pharmacyVisitItem.create({ data: { pharmacyVisitId: vJ.id, itemName: 'صنف' } });
const dvJ = await prisma.doctorVisit.findFirst({ where: { doctorId: dJ.id } });
await prisma.visitComment.create({ data: { visitId: dvJ.id, userId: mgr.id, content: 'تعليق' } });
const state = async () => JSON.stringify([await prisma.pharmacyVisit.findMany({ orderBy: { id: 'asc' }, include: { items: true } }), await prisma.doctorVisit.findMany({ orderBy: { id: 'asc' }, include: { comments: true } }), await prisma.masterSurveyDoctor.findMany({ orderBy: { id: 'asc' }, select: { id: true, areaName: true } })]);
const before = await state(), docCount = await prisma.doctor.count();
const del = await deleteGeneralArea({ key: 'حي الجمعية' }, 'sa');
assert.deepEqual([del.pharmacyVisits, del.doctorVisits, del.doctors], [1, 2, 1]);
assert.ok(!(await generalNames()).includes('حي الجمعية')); assert.equal(await prisma.doctor.count(), docCount);
await assert.rejects(deleteGeneralArea({ key: 'حي الجمعية' }), /لم يعد موجوداً/);
await assert.rejects(deleteGeneralArea({ key: 'المنصور' }), /مربوطاً/);
await undoAreaAction(del.logId);
assert.equal(await state(), before);
await assert.rejects(undoAreaAction(del.logId), /سبق التراجع/);
console.log = log; console.log('✅ unknown area visits: all passed');
await prisma.$disconnect();
