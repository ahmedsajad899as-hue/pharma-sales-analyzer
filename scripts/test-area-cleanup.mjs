// دمج المناطق بمعاملة واحدة + التراجع عنه، والحجب، ومطابقة الاسم حسب المحافظة، و«فحص المناطق».
// على قاعدة **فارغة مؤقتة**:
//   DATABASE_URL=postgresql://t@127.0.0.1:55432/t node scripts/test-area-cleanup.mjs
import assert from 'node:assert/strict';
if (!/127\.0\.0\.1:5543\d/.test(process.env.DATABASE_URL || '')) { console.error('قاعدة اختبار مؤقتة فقط (127.0.0.1:5543x)'); process.exit(1); }
const { default: prisma } = await import('../server/lib/prisma.js');
const { mergeAreaInto, undoAreaMerge, listAreaMerges } = await import('../server/lib/mergeAreas.js');
const { resolveAreaByName } = await import('../server/lib/areaResolver.js');
const { scanAreas, areaNameKeys } = await import('../server/lib/areaCleanup.js');

const tables = (await prisma.$queryRaw`SELECT tablename FROM pg_tables WHERE schemaname = 'public'`).map(t => `"${t.tablename}"`);
await prisma.$executeRawUnsafe(`TRUNCATE ${tables.join(', ')} RESTART IDENTITY CASCADE`);

const prov = (name, sortOrder, aliases = []) => prisma.province.create({ data: { name, sortOrder, aliases: JSON.stringify(aliases) } });
const area = (name, provinceId = null, data = {}) => prisma.area.create({ data: { name, provinceId, ...data } });
const user = (username, role) => prisma.user.create({ data: { username, passwordHash: 'x', role } });
const [bg, nin, babil] = [await prov('بغداد', 1), await prov('نينوى', 2, ['الموصل', 'تلعفر']), await prov('بابل', 3, ['الحلة'])];
const [rep, rep2, mgr] = [await user('rep', 'scientific_rep'), await user('rep2', 'scientific_rep'), await user('mgr', 'company_manager')];
const sr = await prisma.scientificRepresentative.create({ data: { name: 'rep', userId: rep.id } });
await prisma.user.update({ where: { id: rep.id }, data: { linkedRepId: sr.id } });
const item = await prisma.item.create({ data: { name: 'X' } });
const med = await prisma.medicalRepresentative.create({ data: { name: 'c' } });
const sale = (areaId, raw = null) => prisma.sale.create({ data: { areaId, itemId: item.id, representativeId: med.id, quantity: 1, totalValue: 10, saleDate: new Date(), rawData: raw && JSON.stringify(raw) } });
const doctor = (name, areaId) => prisma.doctor.create({ data: { name, areaId, userId: mgr.id } });
const entry = areaName => prisma.repFieldSurveyEntry.create({ data: { userId: rep.id, kind: 'doctor', name: `ن${Math.random()}`, areaName, latitude: 1, longitude: 1 } });

// لقطة كل ما يخص المناطق — التراجع يجب أن يعيدها حرفياً
const state = async () => {
  const pick = async (m, select, orderBy) => prisma[m].findMany({ select, orderBy });
  return JSON.parse(JSON.stringify({
    areas: await prisma.area.findMany({ orderBy: { id: 'asc' } }),
    sale: await pick('sale', { id: true, areaId: true }, { id: 'asc' }),
    doctor: await pick('doctor', { id: true, areaId: true }, { id: 'asc' }),
    ua: await pick('userAreaAssignment', { userId: true, areaId: true }, [{ userId: 'asc' }, { areaId: 'asc' }]),
    sra: await pick('scientificRepArea', { scientificRepId: true, areaId: true }, [{ scientificRepId: 'asc' }, { areaId: 'asc' }]),
    extra: await pick('repSurveyExtraArea', { userId: true, areaId: true }, [{ userId: 'asc' }, { areaId: 'asc' }]),
    alias: await pick('areaAlias', { fromKey: true, areaId: true }, { fromKey: 'asc' }),
    survey: await pick('repFieldSurveyEntry', { id: true, areaName: true }, { id: 'asc' }),
    rules: await pick('repSurveyAreaRename', { fromName: true, toName: true }, { fromName: 'asc' }),
    blocked: await pick('blockedArea', { userId: true, name: true, enabled: true }, { id: 'asc' }),
  }));
};

// ── 1) الدمج ثم التراجع ────────────────────────────────────────────────────
const zuhur = await area('الزهور', nin.id), zuhurX = await area('الزهور الجديدة', nin.id, { needsReview: true });
const kid = await area('شارع الزهور 5', nin.id, { parentId: zuhurX.id });
for (let i = 0; i < 3; i++) await sale(zuhurX.id);
await sale(zuhur.id); await doctor('د1', zuhurX.id);
await prisma.userAreaAssignment.createMany({ data: [{ userId: rep.id, areaId: zuhurX.id }, { userId: rep.id, areaId: zuhur.id }, { userId: rep2.id, areaId: zuhurX.id }, { userId: mgr.id, areaId: zuhur.id }] });
await prisma.scientificRepArea.create({ data: { scientificRepId: sr.id, areaId: zuhurX.id } });
await prisma.repSurveyExtraArea.create({ data: { userId: rep2.id, areaId: zuhurX.id } });
await prisma.areaAlias.create({ data: { fromKey: 'زهور 2', fromName: 'الزهور 2', areaId: zuhurX.id } });
await entry('الزهور الجديدة'); await entry('الزهور');
const before = await state();
const { logId } = await mergeAreaInto(prisma, zuhurX.id, zuhur.id, { actor: 'sa' });
assert.equal(await prisma.sale.count({ where: { areaId: zuhur.id } }), 4);
assert.deepEqual((await prisma.repSurveyExtraArea.findMany()).map(r => r.areaId), [zuhur.id]); // كانت تبقى على منطقة محذوفة
assert.equal((await prisma.area.findUnique({ where: { id: kid.id } })).parentId, zuhur.id);
assert.equal(await prisma.repFieldSurveyEntry.count({ where: { areaName: 'الزهور' } }), 2);
assert.equal((await resolveAreaByName('الزهور الجديدة')).area.id, zuhur.id);
const [log] = await listAreaMerges(prisma);
assert.deepEqual([log.fromName, log.toName, log.actor, log.counts.sale, log.counts.doctor], ['الزهور الجديدة', 'الزهور', 'sa', 3, 1]);
await undoAreaMerge(prisma, logId);
assert.deepEqual(await state(), before);
await assert.rejects(undoAreaMerge(prisma, logId), /سبق التراجع/);

// مطوية تحت اسم المحافظة تُدمج في مستقلة: الباقية تبقى مستقلة ولا تُفتح لمن عنده اسم المحافظة
{
  const center = await area('نينوى', nin.id), town = await area('سنجار', nin.id), folded = await area('سنجار القديمة', nin.id, { parentId: center.id });
  await prisma.userAreaAssignment.create({ data: { userId: rep2.id, areaId: center.id } });
  await doctor('د سنجار', folded.id);
  const s0 = await state();
  const m = await mergeAreaInto(prisma, folded.id, town.id);
  assert.equal((await prisma.area.findUnique({ where: { id: town.id } })).parentId, null);
  assert.equal(await prisma.doctor.count({ where: { areaId: town.id } }), 1);
  assert.equal(await prisma.userAreaAssignment.count({ where: { userId: rep2.id, areaId: town.id } }), 0);
  await undoAreaMerge(prisma, m.logId);
  assert.deepEqual(await state(), s0);
  await prisma.doctor.deleteMany({ where: { areaId: folded.id } });
  await prisma.userAreaAssignment.deleteMany({ where: { areaId: center.id } });
  await prisma.areaMergeLog.deleteMany({ where: { id: m.logId } });
  await prisma.area.deleteMany({ where: { id: { in: [folded.id, town.id] } } });
  await prisma.area.delete({ where: { id: center.id } });
}

// ما نُقل بعد الدمج لمنطقة ثالثة لا يعود، والدمج المتسلسل يُتراجع عنه من الأحدث
{
  const third = await area('حي النور', nin.id);
  const s0 = await state();
  const a = await mergeAreaInto(prisma, zuhurX.id, zuhur.id);
  const b = await mergeAreaInto(prisma, zuhur.id, third.id);
  await assert.rejects(undoAreaMerge(prisma, a.logId), /الأحدث أولاً/);
  assert.equal((await prisma.areaMergeLog.findUnique({ where: { id: a.logId } })).undoneAt, null); // الفشل لا يحجز السجل
  await undoAreaMerge(prisma, b.logId); await undoAreaMerge(prisma, a.logId);
  assert.deepEqual(await state(), s0);
  const c = await mergeAreaInto(prisma, zuhurX.id, zuhur.id);
  const moved = await prisma.sale.findFirst({ where: { areaId: zuhur.id }, orderBy: { id: 'asc' } });
  await prisma.sale.update({ where: { id: moved.id }, data: { areaId: third.id } });
  await undoAreaMerge(prisma, c.logId);
  assert.equal((await prisma.sale.findUnique({ where: { id: moved.id } })).areaId, third.id);
  await prisma.sale.update({ where: { id: moved.id }, data: { areaId: zuhurX.id } });
  // رئيسية في فرعيتها
  const s1 = await state();
  const d = await mergeAreaInto(prisma, zuhurX.id, kid.id);
  assert.equal((await prisma.area.findUnique({ where: { id: kid.id } })).parentId, null);
  await undoAreaMerge(prisma, d.logId);
  assert.deepEqual(await state(), s1);
  await prisma.area.delete({ where: { id: third.id } });
}

// ── 2) الحجب ────────────────────────────────────────────────────────────────
{
  const x = await area('المحلبية', nin.id), y = await area('المحلبية القديمة', nin.id);
  await prisma.blockedArea.create({ data: { userId: mgr.id, name: 'المحلبية القديمة' } });
  const s0 = await state();
  await assert.rejects(mergeAreaInto(prisma, y.id, x.id), e => e.blocked === true && e.status === 409 && /mgr/.test(e.message));
  await assert.rejects(mergeAreaInto(prisma, x.id, y.id), e => e.blocked === true); // والاتجاه الآخر يُخفي مبيعات
  assert.deepEqual(await state(), s0); // الرفض لا يغيّر شيئاً
  const r = await mergeAreaInto(prisma, y.id, x.id, { onBlock: 'carry' });
  assert.ok(await prisma.blockedArea.findFirst({ where: { userId: mgr.id, name: 'المحلبية', enabled: true } }));
  await undoAreaMerge(prisma, r.logId);
  assert.deepEqual(await state(), s0);
}

// ── 3) الاسم المدموج لا يعبر إلى محافظة أخرى ─────────────────────────────────
{
  const shifa = await area('الشفاء', nin.id), old = await area('حي الشفاء الاول', nin.id);
  await mergeAreaInto(prisma, old.id, shifa.id);
  assert.equal((await resolveAreaByName('حي الشفاء الاول', { provinceId: nin.id })).area.id, shifa.id);
  assert.equal((await resolveAreaByName('حي الشفاء الاول', { provinceId: babil.id, create: false })), null);
  assert.equal(await resolveAreaByName('حي الشفاء الاول', { provinceId: babil.id }), null); // الافتراضي: لا إنشاء (12-25)
  const other = (await resolveAreaByName('حي الشفاء الاول', { provinceId: babil.id, create: true })).area;
  assert.deepEqual([other.provinceId, other.needsReview], [babil.id, true]);
  assert.equal((await resolveAreaByName('حي الشفاء الاول', { provinceId: babil.id })).area.id, other.id); // الملف التالي لا يكرّرها
  assert.equal((await resolveAreaByName('حي الشفاء الاول')).area.id, shifa.id); // بلا محافظة: كما كان
}

// ── 4) الفحص ────────────────────────────────────────────────────────────────
assert.equal(areaNameKeys('حي العبورحي العبور').exact, areaNameKeys('حي العبور').exact);
assert.equal(areaNameKeys('الرسالة نينوى', new Set(['نينوي'])).exact, areaNameKeys('الرسالة').exact);
assert.notEqual(areaNameKeys('شارع 60').exact, areaNameKeys('شارع 62').exact);
await prisma.$executeRawUnsafe('TRUNCATE areas, sales, doctors, rep_field_survey_entries, blocked_areas, area_merge_logs RESTART IDENTITY CASCADE');
const A = {};
const mk = async (key, name, p, data) => { A[key] = await area(name, p, data); return A[key]; };
await mk('center', 'نينوى', nin.id);
await mk('ubur', 'حي العبور', nin.id); await mk('ubur2', 'حي العبورحي العبور', nin.id, { needsReview: true });
await mk('risala', 'الرسالة', nin.id); await mk('risala2', 'الرسالة نينوى', nin.id);
await mk('risalaBg', 'الرسالة', bg.id);
await mk('talafar', 'تلعفر', nin.id); await mk('empty', 'مشيرفه', nin.id, { needsReview: true });
await mk('aysar', 'الايسر', nin.id); await mk('aysar2', 'الجانب الايسر', nin.id);
await mk('st60', 'شارع 60', bg.id); await mk('st62', 'شارع 62', bg.id);
await mk('bgDoc', 'الحارثية', bg.id); await mk('bgNew', 'فلكة جديدة', bg.id, { needsReview: true }); await mk('bgEmpty', 'الغدير', bg.id);
await mk('noProvSale', 'سدة الهندية'); await mk('noProvDoc', 'سوق مجهول'); await mk('noProvRep', 'كراج قديم');
await mk('conflict', 'الدجيل', bg.id, { provinceConflict: 'بابل' }); await mk('placeholder', 'غير محدد'); await mk('assigned', 'زيونة', bg.id);
for (const k of ['ubur', 'aysar', 'st60', 'st62', 'conflict', 'placeholder']) await sale(A[k].id);
await sale(A.noProvSale.id, { 'المحافظة': 'بابل' });
for (const k of ['ubur2', 'risala', 'risala2', 'risalaBg', 'talafar', 'aysar2', 'bgDoc', 'bgNew', 'noProvDoc']) await doctor(`د ${k}`, A[k].id);
await prisma.userAreaAssignment.createMany({ data: [{ userId: rep.id, areaId: A.assigned.id }, { userId: mgr.id, areaId: A.empty.id }] });
const office = await prisma.scientificOffice.create({ data: { name: 'م' } });
const team = await prisma.provinceTeam.create({ data: { provinceId: nin.id, officeId: office.id, leaderUserId: rep.id } });
assert.ok(team.id);
await prisma.pharmacyVisit.create({ data: { areaId: A.noProvRep.id, scientificRepId: sr.id, pharmacyName: 'ص', visitDate: new Date(), userId: rep.id } });
const frozen = await state();
const scan = await scanAreas();
assert.deepEqual(await state(), frozen); // قراءة فقط
const got = Object.fromEntries(Object.entries(A).map(([k, a]) => [k, scan.areas.find(r => r.id === a.id)]));
assert.deepEqual(Object.fromEntries(Object.entries(got).map(([k, r]) => [k, r.group])), {
  center: 'keep', ubur: 'keep', ubur2: 'merge', risala: 'fold', risala2: 'merge', risalaBg: 'keep', talafar: 'fold', empty: 'delete',
  aysar: 'keep', aysar2: 'similar', st60: 'keep', st62: 'keep', bgDoc: 'keep', bgNew: 'decide', bgEmpty: 'delete',
  noProvSale: 'needProvince', noProvDoc: 'general', noProvRep: 'fold', conflict: 'conflict', placeholder: 'keep', assigned: 'decide',
});
assert.deepEqual([got.ubur2.targetId, got.risala2.targetId, got.talafar.targetId, got.aysar2.targetId, got.aysar2.otherwise], [A.ubur.id, A.risala.id, A.center.id, A.aysar.id, 'fold']);
assert.deepEqual([got.noProvSale.suggestedProvinceId, got.noProvSale.via], [babil.id, 'ملفات المبيعات']);
assert.deepEqual([got.noProvRep.suggestedProvinceId, got.noProvRep.via], [nin.id, 'المندوبين']);
assert.equal(scan.totalSales, 7);

// ── 5) الإجراءات: كل واحد يُطبَّق، ويخرج من الفحص، والتراجع يعيد الحالة ─────
{
  const { applyAreaAction: act, undoAreaAction: undo } = await import('../server/lib/areaActions.js');
  const { renameArea } = await import('../server/lib/areaUnify.js');
  const groupOf = async id => (await scanAreas()).areas.find(r => r.id === id)?.group;
  const full = async () => ({ ...await state(), visits: await prisma.pharmacyVisit.findMany({ select: { id: true, areaId: true, areaName: true }, orderBy: { id: 'asc' } }) });
  await prisma.userAreaAssignment.create({ data: { userId: rep2.id, areaId: A.center.id } }); // صاحب المركز يصل للمطوية
  const s0 = await full();
  const round = async (body, expected) => {
    const { logId } = await act(body, 'sa');
    assert.equal(await groupOf(body.id), expected, body.action);
    await undo(logId);
    assert.deepEqual(await full(), s0, body.action);
    await assert.rejects(undo(logId), /سبق التراجع/);
  };
  await round({ action: 'fold', id: A.talafar.id, provinceId: nin.id }, 'keep');
  await round({ action: 'fold', id: A.noProvRep.id, provinceId: nin.id }, 'keep');
  await round({ action: 'province', id: A.noProvSale.id, provinceId: babil.id }, 'keep');
  await round({ action: 'province', id: A.conflict.id, provinceId: babil.id }, 'keep');
  await round({ action: 'keep', id: A.bgNew.id }, 'keep');
  await round({ action: 'different', id: A.aysar2.id, targetId: A.aysar.id }, 'fold');
  await round({ action: 'different', id: A.ubur2.id, targetId: A.ubur.id }, 'fold');
  await round({ action: 'delete', id: A.empty.id }, undefined);
  await round({ action: 'delete', id: A.assigned.id }, undefined);
  await round({ action: 'general', id: A.noProvRep.id }, undefined);
  await round({ action: 'delete', id: A.talafar.id }, undefined); // عليها أطباء
  // مسح منطقة عليها مبيعات: الصفوف تنتقل ولا يضيع منها شيء
  await round({ action: 'delete', id: A.noProvSale.id }, undefined);
  await round({ action: 'delete', id: A.ubur.id }, undefined);
  {
    const n = await prisma.sale.count(), mine = await prisma.sale.count({ where: { areaId: A.ubur.id } });
    const d1 = await act({ action: 'delete', id: A.ubur.id }), d2 = await act({ action: 'delete', id: A.noProvSale.id });
    assert.ok(mine > 0); assert.deepEqual([d1.sales, d1.salesTo, d2.salesTo], [mine, A.center.name, 'غير محدد']);
    assert.equal(await prisma.sale.count(), n);
    await undo(d1.logId); await undo(d2.logId); assert.deepEqual(await full(), s0);
    const b = await prisma.blockedArea.create({ data: { userId: mgr.id, name: A.ubur.name } });
    await assert.rejects(act({ action: 'delete', id: A.ubur.id }), /محجوبة/);
    await prisma.blockedArea.delete({ where: { id: b.id } });
  }
  const f = await act({ action: 'fold', id: A.talafar.id, provinceId: nin.id });
  assert.ok(await prisma.userAreaAssignment.findFirst({ where: { userId: rep2.id, areaId: A.talafar.id } }));
  assert.equal((await resolveAreaByName('تلعفر')).area.id, A.talafar.id); // الاسم يبقى معروفاً
  await undo(f.logId);
  // الرفض لا يغيّر شيئاً
  for (const [body, re] of [
    [{ action: 'general', id: A.ubur.id }, /مبيعات/],
    [{ action: 'general', id: A.noProvDoc.id }, /خارج السيرفي/], [{ action: 'fold', id: A.bgDoc.id, provinceId: bg.id }, /بغداد/],
    [{ action: 'merge', id: A.risala.id, targetId: A.risalaBg.id }, /محافظتين/], [{ action: 'delete', id: A.placeholder.id }, /غير محدد/],
    [{ action: 'fold', id: A.center.id, provinceId: nin.id }, /نفسها/],
  ]) await assert.rejects(act(body), re);
  assert.deepEqual(await full(), s0);
  // محافظة بلا منطقة باسمها: تُنشأ
  await prisma.area.update({ where: { id: A.noProvDoc.id }, data: { provinceId: babil.id } });
  await act({ action: 'fold', id: A.noProvDoc.id, provinceId: babil.id });
  const kidRow = await prisma.area.findUnique({ where: { id: A.noProvDoc.id }, include: { parent: true } });
  assert.deepEqual([kidRow.parent.name, kidRow.parent.provinceId], ['بابل', babil.id]);
  // إعادة التسمية لا تُسقط الحجب
  await prisma.blockedArea.create({ data: { userId: mgr.id, name: 'الحارثية' } });
  await renameArea(A.bgDoc.id, 'حارثية بغداد');
  assert.ok(await prisma.blockedArea.findFirst({ where: { userId: mgr.id, name: 'حارثية بغداد' } }));
  assert.equal((await scanAreas()).totalSales, 7);
}

console.log('✅ area cleanup: all passed');
await prisma.$disconnect(); process.exit(0);
