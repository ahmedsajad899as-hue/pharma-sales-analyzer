// منطقة جديدة في ملف مبيعات: لا تُنشأ، يُسأل عنها رافع الملف، والربط يسري ويُتراجع عنه.
// على قاعدة **فارغة مؤقتة** خاصة بك (الاختبار يمسح الجداول):
//   DATABASE_URL=postgresql://t@127.0.0.1:55437/t4 node scripts/test-sale-area-link.mjs
import assert from 'node:assert/strict';
import { readdirSync, rmSync, existsSync } from 'node:fs';
import * as XLSXns from 'xlsx';
if (!/127\.0\.0\.1:5543\d/.test(process.env.DATABASE_URL || '')) { console.error('قاعدة اختبار مؤقتة فقط (127.0.0.1:5543x)'); process.exit(1); }
const XLSX = XLSXns.default ?? XLSXns;
const { default: prisma } = await import('../server/lib/prisma.js');
const { processUploadedFile, insertManualSales } = await import('../server/modules/sales/sales.service.js');
const { listPendingAreas, linkPendingArea, undoOwnLink } = await import('../server/lib/saleAreaLink.js');
const { undoAreaAction } = await import('../server/lib/areaActions.js');
const { mergeAreaInto, undoAreaMerge } = await import('../server/lib/mergeAreas.js');
const { resolveAreaByName } = await import('../server/lib/areaResolver.js');
const { normalizeAreaName } = await import('../server/lib/itemResolver.js');

const tables = (await prisma.$queryRaw`SELECT tablename FROM pg_tables WHERE schemaname = 'public'`).map(t => `"${t.tablename}"`);
await prisma.$executeRawUnsafe(`TRUNCATE ${tables.join(', ')} RESTART IDENTITY CASCADE`);
const DIR = 'uploads/excel-files', TAG = 'area-link-test';
const clean = () => { if (existsSync(DIR)) for (const f of readdirSync(DIR)) if (f.includes(TAG)) rmSync(`${DIR}/${f}`); };

const prov = (name, sortOrder, aliases = []) => prisma.province.create({ data: { name, sortOrder, aliases: JSON.stringify(aliases) } });
const area = (name, provinceId = null, data = {}) => prisma.area.create({ data: { name, provinceId, ...data } });
const [bg, nin, babil] = [await prov('بغداد', 1), await prov('نينوى', 2, ['الموصل']), await prov('بابل', 3, ['الحلة'])];
const noArea = await area('غير محدد', bg.id);
const mansour = await area('المنصور', bg.id), zuhur = await area('الزهور', nin.id), shifaNin = await area('الشفاء', nin.id), karama = await area('الكرامة', babil.id);
await prisma.areaAlias.create({ data: { fromKey: normalizeAreaName('حي الشفا'), fromName: 'حي الشفا', areaId: shifaNin.id } });
const me = await prisma.user.create({ data: { username: 'emp', passwordHash: 'x', role: 'office_employee' } });
const other = await prisma.user.create({ data: { username: 'other', passwordHash: 'x', role: 'company_manager' } });
// مندوب علمي منطقته «المنصور»: بعد الربط يُربط به المندوب التجاري صاحب الصفوف
const sci = await prisma.scientificRepresentative.create({ data: { name: 'علمي', areas: { create: { areaId: mansour.id } } } });

let no = 100;
const row = (areaName, province, extra = {}) => ({ 'رقم الفاتورة': ++no, 'التاريخ': '2026-12-01', 'اسم المندوب': 'علي حسن', 'الصيدلية': `صيدلية ${no}`, 'المحافظة': province, 'المنطقة': areaName, 'اسم المادة': 'بنادول', 'الكمية': 2, 'السعر الكلي': 20, ...extra });
const upload = (rows, user = me, { sheet = 'المبيعات', ...opts } = {}) => {
  const wb = XLSX.utils.book_new(); XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(rows), sheet);
  return processUploadedFile({ originalname: `${TAG}.xlsx`, buffer: XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' }) }, { userId: user.id, uploadedBy: user.username, sourceCurrency: 'USD', rawOriginalName: true, ...opts });
};
const names = async () => (await prisma.area.findMany({ orderBy: { id: 'asc' } })).map(a => a.name);
const at = (areaId) => prisma.sale.count({ where: { areaId } });
const total = async () => { const r = await prisma.sale.aggregate({ _count: true, _sum: { totalValue: true } }); return [r._count, Number(r._sum.totalValue)]; };

try {
  // ── 1) الرفع لا يُنشئ منطقة، ولا يفقد صفاً ──
  const rows = [row('المنصور', 'بغداد'), row('منصور الجديده', 'بغداد'), row('منصور الجديده', 'بغداد'), row('حي الزهور القديم', 'نينوى'), row('حي الشفا', 'بابل'), row('نينوى', 'نينوى'), row('', 'بغداد')];
  const r1 = await upload(rows);
  assert.equal(r1.salesCount, 7 - (r1.skipped?.length ?? 0));
  // «نينوى» و«بابل» مركزا محافظتين (اسم محافظة، لا منطقة جديدة)
  assert.deepEqual((await names()).filter(n => !['غير محدد', 'المنصور', 'الزهور', 'الشفاء', 'الكرامة'].includes(n)).sort(), ['بابل', 'نينوى']);
  assert.equal(r1.newAreaCount, 3);
  const ninC = await prisma.area.findFirst({ where: { name: 'نينوى' } }), babC = await prisma.area.findFirst({ where: { name: 'بابل' } });
  assert.deepEqual([await at(mansour.id), await at(ninC.id), await at(babC.id)], [1, 2, 1]);
  const t1 = await total();
  // المنطقة المؤقتة لا تُربط بأحد
  assert.equal(await prisma.representativeArea.count({ where: { areaId: babC.id } }), 0);

  // ── 2) القائمة لرافع الملف وحده ──
  const L = await listPendingAreas(me.id);
  assert.deepEqual(L.pending.map(p => [p.name, p.province, p.rows]).sort(), [['حي الزهور القديم', 'نينوى', 1], ['حي الشفا', 'بابل', 1], ['منصور الجديده', 'بغداد', 2]].sort());
  assert.equal((await listPendingAreas(other.id)).pending.length, 0);
  const P = n => L.pending.find(p => p.name === n);
  assert.equal(P('منصور الجديده').suggestions[0]?.id, mansour.id);
  assert.equal(P('حي الزهور القديم').suggestions[0]?.id, zuhur.id);
  assert.equal(P('حي الزهور القديم').center.id, ninC.id);
  assert.equal(P('منصور الجديده').center, null);
  assert.ok(P('منصور الجديده').customers.length && P('منصور الجديده').reps[0] === 'علي حسن');
  assert.ok(!L.areas.some(a => a.name === 'غير محدد'));

  // ── 3) إعادة رفع الملف نفسه: لا صف مكرر ولا سؤال مكرر ──
  await upload(rows);
  assert.deepEqual(await total(), t1);
  assert.equal((await listPendingAreas(me.id)).pending.length, 3);

  // ── 4) الربط ينقل الصفوف ويُعمَّم ──
  await upload([row('منصور الجديده', 'بغداد')], other); // الاسم نفسه عند حساب آخر
  await assert.rejects(linkPendingArea({ id: P('منصور الجديده').id, areaId: mansour.id, user: other }), /قائمتك/);
  await assert.rejects(linkPendingArea({ id: P('منصور الجديده').id, areaId: noArea.id, user: me }), /اختر منطقة/);
  await assert.rejects(linkPendingArea({ id: P('منصور الجديده').id, areaId: 0, user: me }), /اختر منطقة/);
  const t2 = await total();
  const l1 = await linkPendingArea({ id: P('منصور الجديده').id, areaId: mansour.id, user: me });
  assert.equal(l1.moved, 3);
  assert.equal(await at(mansour.id), 4);
  assert.deepEqual(await total(), t2);
  assert.equal((await listPendingAreas(other.id)).pending.length, 0);
  assert.equal(await prisma.scientificRepCommercial.count({ where: { scientificRepId: sci.id } }) > 0, true);
  await assert.rejects(linkPendingArea({ id: P('منصور الجديده').id, areaId: mansour.id, user: me }), /سابقاً/);
  // الملف القادم يعرف الاسم وحده
  const r3 = await upload([row('منصور الجديده', 'بغداد')]);
  assert.equal(r3.newAreaCount, 0); assert.equal(await at(mansour.id), 5);
  // وإعادة رفع الملف الأول لا تكرّر الصفوف المنقولة
  const t3 = await total(); await upload(rows); assert.deepEqual(await total(), t3);

  // ── 5) الاسم نفسه في محافظتين مكانان ──
  await linkPendingArea({ id: P('حي الشفا').id, areaId: karama.id, user: me });
  assert.equal((await resolveAreaByName('حي الشفا', { provinceId: babil.id, create: false })).area.id, karama.id);
  assert.equal((await resolveAreaByName('حي الشفا', { provinceId: nin.id, create: false })).area.id, shifaNin.id);
  assert.equal((await resolveAreaByName('حي الشفا', { create: false })).area.id, shifaNin.id);

  // ── 6) التراجع يعيد كل شيء، ثم يمكن الربط من جديد ──
  await assert.rejects(undoOwnLink(l1.logId, other), /ليس لك/);
  await undoOwnLink(l1.logId, me);
  assert.equal(await at(mansour.id), 2); // صف المنصور الأصلي + الصف الذي رُفع بعد الربط
  assert.equal(await prisma.areaAlias.count({ where: { areaId: mansour.id } }), 0);
  assert.ok((await listPendingAreas(me.id)).pending.some(p => p.name === 'منصور الجديده' && p.rows === 2));
  assert.equal((await listPendingAreas(other.id)).pending.length, 1);
  await assert.rejects(undoAreaAction(l1.logId), /سبق التراجع/);
  assert.deepEqual(await total(), t3);

  // ── 7) دمج المنطقة المؤقتة لا يُضيّع السؤال، والتراجع عنه كذلك ──
  const { logId } = await mergeAreaInto(prisma, ninC.id, zuhur.id);
  assert.ok((await listPendingAreas(me.id)).pending.some(p => p.name === 'حي الزهور القديم' && p.rows === 1));
  await undoAreaMerge(prisma, logId);
  assert.ok((await listPendingAreas(me.id)).pending.some(p => p.name === 'حي الزهور القديم' && p.rows === 1));
  // ربط باسم المحافظة نفسها (المنطقة المؤقتة) مقبول
  await linkPendingArea({ id: P('حي الزهور القديم').id, areaId: ninC.id, user: me });
  assert.equal((await upload([row('حي الزهور القديم', 'نينوى')])).newAreaCount, 0);

  // ── 8) الإدخال اليدوي: يُسأل من أدخل، لا مالك الملف ──
  const before = (await names()).length;
  const m = await insertManualSales({ rows: [{ repName: 'علي حسن', item: 'بنادول', quantity: 1, totalValue: 5, pharmacy: 'س', area: 'حي مجهول تماما', date: '2026-12-02' }], target: { newFileName: 'يدوي', sourceCurrency: 'USD' }, userId: other.id, actorId: me.id });
  assert.equal(m.newAreaCount, 1); assert.equal((await names()).length, before);
  assert.ok((await listPendingAreas(me.id)).pending.some(p => p.name === 'حي مجهول تماما'));

  // ── 9) ملف مستقل + حذف صفوفه يُسقط السؤال ──
  const s = await upload([row('شارع لا يعرفه احد', 'بغداد')], other, { mergeIntoCumulative: false });
  assert.equal(s.newAreaCount, 1);
  await prisma.sale.deleteMany({ where: { uploadedFileId: s.uploadedFile.id } });
  assert.ok(!(await listPendingAreas(other.id)).pending.some(p => p.name === 'شارع لا يعرفه احد'));
  assert.equal((await names()).length, before);

  // ── 10) خانة منطقة فارغة: اسم الشيت لا يصير منطقة إلا إن كان معروفاً ──
  const u0 = await at(noArea.id), m0 = await at(mansour.id);
  const e1 = await upload([row('', '')], me, { sheet: 'مذاخر' });
  assert.equal(e1.newAreaCount, 0); assert.equal(await at(noArea.id), u0 + 1);
  assert.ok(!(await listPendingAreas(me.id)).pending.some(p => p.name === 'مذاخر'));
  await upload([row('', '')], me, { sheet: 'المنصور' });
  assert.equal(await at(mansour.id), m0 + 1);

  // ── 11) السوبر أدمن يرى أسماء كل الحسابات ويربطها ──
  await upload([row('محلة لا تعرف', 'بغداد')], other);
  const all = (await listPendingAreas(null)).pending, x = all.find(p => p.name === 'محلة لا تعرف');
  assert.deepEqual(x.uploaders, ['other']); assert.ok(all.some(p => p.name === 'حي مجهول تماما'));
  const sa = await linkPendingArea({ id: x.id, areaId: mansour.id, user: { username: 'sa' }, asAdmin: true });
  assert.equal(sa.moved, 1); assert.equal(await at(mansour.id), m0 + 2);
  await undoAreaAction(sa.logId);
  assert.ok((await listPendingAreas(other.id)).pending.some(p => p.name === 'محلة لا تعرف'));
  console.log('✅ sale area link: all passed');
} finally { clean(); await prisma.$disconnect(); }
