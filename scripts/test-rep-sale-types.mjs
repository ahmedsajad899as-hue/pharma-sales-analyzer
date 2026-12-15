// أنواع طلبيات «مبيعات المندوبين» وتأكيدها التلقائي — npm run test:rep-sale-types
import assert from 'node:assert/strict';
import { mercatoRowState, mercatoStatusFields, withStatusFields } from '../server/lib/mercatoStatus.js';
import { dropLinesFoundInMercato, matchLinesToMercato } from '../server/lib/repLiquidation.js';
import { EMPTY_CTX, matchYazenToOffice, prepareOfficeRow } from '../server/lib/yazenOfficeMatch.js';
import { decideFromFile, lineAsYazenRow, mercatoLineQty, officeLineState, planWarehouseSale, uniqueMercatoRows } from '../server/lib/repSaleReconcile.js';

let id = 1;
const line = (itemId, itemName, quantity, bonusQty = 0) => ({ id: id++, itemId, itemName, quantity, bonusQty });
const sale = (lines, extra = {}) => ({ id: id++, createdById: 7, saleDate: new Date('2026-12-10T12:00:00Z'), createdAt: new Date('2026-12-10T12:00:00Z'), pharmacyName: 'صيدلية الشفاء', areaName: 'حي الحسين', status: 'pending', lines, ...extra });
const ready = { 'حالة طلبية المذخر': 'جاهزة للتسليم' };
const row = (itemId, name, quantity, raw = ready, extra = {}) => ({
  id: id++, uploadedFileId: 1, quantity, itemId, recordType: 'sale', saleDate: new Date('2026-12-10T09:00:00Z'),
  item: { name }, customer: { name: 'صيدلية الشفاء' }, area: { name: 'حي الحسين' }, representative: { name: 'حسن كريم' }, rawData: JSON.stringify(raw), ...extra,
});

// ── حالة ميركاتو ──
assert.equal(mercatoRowState(JSON.stringify(ready)).state, 'ready');
assert.equal(mercatoRowState(JSON.stringify({ 'حالة طلبية المذخر': 'قيد المراجعة' })).state, 'waiting');
assert.equal(mercatoRowState(JSON.stringify({ ...ready, 'حالة المادة بطلبية المذخر': 'نعتذر عن التجهيز' })).state, 'refused', 'المادة المعتذر عنها داخل طلبية جاهزة');
assert.equal(mercatoRowState('{}').state, 'ready', 'ملف بلا عمود حالة');
assert.deepEqual(mercatoStatusFields(JSON.stringify({ ...ready, 'الكمية': 5 })), ready, 'أعمدة الحالة وحدها');
const refreshed = JSON.parse(withStatusFields(JSON.stringify({ 'حالة طلبية المذخر': 'قيد المراجعة', 'الكمية': 5 }), ready));
assert.deepEqual(refreshed, { 'حالة طلبية المذخر': 'جاهزة للتسليم', 'الكمية': 5 }, 'الحالة تتحدث والباقي كما هو');
assert.equal(withStatusFields(JSON.stringify(ready), ready), null, 'لا كتابة بلا تغيير');

// ── ميركاتو: من المطابقة إلى القرار ──
const run = (s, rows) => {
  const m = matchLinesToMercato([s], rows);
  const found = new Map([...m].map(([l, r]) => [l, { ...mercatoRowState(r.rawData), ...mercatoLineQty(l, r) }]));
  return decideFromFile(s, found, 'ملف ميركاتو');
};
assert.equal(run(sale([line(5, 'Amoklavin 1G', 10)]), [row(5, 'Amoklavin 1G', 10)]).confirm, true, 'مجهّزة في الملف');
assert.equal(run(sale([line(5, 'Amoklavin 1G', 10)]), []).confirm, false, 'غير موجودة');
assert.equal(run(sale([line(5, 'Amoklavin 1G', 10)]), []).note, null, 'غيابها لا يُكتب ملاحظة');
const waiting = run(sale([line(5, 'Amoklavin 1G', 10)]), [row(5, 'Amoklavin 1G', 10, { 'حالة طلبية المذخر': 'قيد المراجعة' })]);
assert.equal(waiting.confirm, false); assert.match(waiting.note, /قيد المراجعة/);
const partial = run(sale([line(5, 'Amoklavin 1G', 10), line(6, 'Vitamin C', 4)]), [row(5, 'Amoklavin 1G', 10)]);
assert.equal(partial.confirm, false); assert.match(partial.note, /تجهّز 1 من 2/);
assert.deepEqual(partial.lines.map(l => l.fileQty), [10, null]);
const refused = run(sale([line(5, 'Amoklavin 1G', 10), line(6, 'Vitamin C', 4)]), [row(5, 'Amoklavin 1G', 10), row(6, 'Vitamin C', 4, { ...ready, 'حالة المادة بطلبية المذخر': 'المادة غير متوفرة' })]);
assert.equal(refused.confirm, true, 'كل سطر حُسم'); assert.deepEqual(refused.lines.map(l => l.fileQty), [10, 0]);
assert.equal(run(sale([line(6, 'Vitamin C', 4)]), [row(6, 'Vitamin C', 4, { 'حالة المادة بطلبية المذخر': 'نعتذر عن التجهيز' })]).confirm, false, 'لم يُجهَّز شيء');

// الكمية: المجهّز فعلاً، والبونص ضمن كمية الملف لا يغيّر أرقام المندوب
assert.deepEqual(mercatoLineQty(line(5, 'A', 10, 2), row(5, 'A', 12)), { qty: 10, bonus: 2 });
assert.deepEqual(mercatoLineQty(line(5, 'A', 10, 2), row(5, 'A', 6, { ...ready, 'كمية البونص': 1 })), { qty: 6, bonus: 1 });

// ما أكّده الملف يُسقطه تقرير اللكوديشن، فلا يُحسب مرتين
{
  const s = sale([line(5, 'Amoklavin 1G', 10)]);
  const rows = [row(5, 'Amoklavin 1G', 6)];
  const d = run(s, rows);
  assert.equal(d.confirm, true, 'تجهيز جزئي في اليوم نفسه');
  const after = { ...s, status: 'confirmed', lines: [{ ...s.lines[0], quantity: d.lines[0].fileQty }] };
  assert.equal(dropLinesFoundInMercato([after], rows).sales.length, 0);
}

// نسختان من الملف بحسابين: صف واحد، والنسخة الأحدث حالةً تغلب
{
  const raw = { 'رقم طلبية المذخر': '900' };
  const copies = [row(5, 'A', 10, { ...raw, 'حالة طلبية المذخر': 'قيد المراجعة' }), row(5, 'A', 10, { ...raw, ...ready }, { uploadedFileId: 2 })];
  const u = uniqueMercatoRows(copies);
  assert.equal(u.length, 1); assert.equal(mercatoRowState(u[0].rawData).state, 'ready');
  assert.equal(uniqueMercatoRows([row(5, 'A', 10), row(5, 'A', 10)]).length, 2, 'طلبيتان متطابقتان في ملف واحد');
}

// ── المكتب ──
{
  const s = sale([line(5, 'Amoklavin 1G', 10, 2)]);
  // ملف المكتب بمنتصف ليل بغداد: 11/12 = 10/12 الساعة 21:00 UTC
  const office = (qty, date = '2026-12-10T21:00:00Z', pharmacy = 'صيدلية الشفاء') => prepareOfficeRow(row(5, 'Amoklavin 1G', qty, {}, { saleDate: new Date(date), customer: { name: pharmacy } }), EMPTY_CTX);
  const hit = (o) => matchYazenToOffice(s.lines.map(l => lineAsYazenRow(s, l, EMPTY_CTX)), [o]).length;
  assert.equal(hit(office(10)), 1, 'جهّزها المكتب في اليوم التالي');
  assert.equal(hit(office(10, '2026-12-20T21:00:00Z')), 0, 'تاريخ بعيد');
  assert.equal(hit(office(10, undefined, 'صيدلية النور')), 0, 'صيدلية أخرى');
  assert.equal(officeLineState(s.lines[0], { quantity: 12 }).state, 'ready', 'الكمية مع البونص');
  assert.equal(officeLineState(s.lines[0], { quantity: 5 }).state, 'differs');
  assert.equal(decideFromFile(s, new Map([[s.lines[0], officeLineState(s.lines[0], { quantity: 5 })]]), 'ملف المكتب').confirm, false, 'كمية مختلفة لا تؤكِّد بلا اسم المندوب');
}

// ── المذخر ──
const order = (extra = {}) => ({ status: 'pending', preparedImage: null, lines: [{ itemId: 5, itemName: 'A', quantity: 10, bonusQty: 1, preparedQty: null, preparedBonus: null }], ...extra });
const now = new Date('2026-12-10T15:00:00Z').getTime();
const done = [{ itemId: 5, itemName: 'A', quantity: 10, bonusQty: 1, preparedQty: 6, preparedBonus: 0 }];
assert.equal(planWarehouseSale(sale([]), order(), { now }).status, 'pending');
assert.equal(planWarehouseSale(sale([]), order({ status: 'cancelled' }), { now }).status, 'cancelled');
const byManager = planWarehouseSale(sale([]), order({ status: 'prepared', lines: done }), { now });
assert.equal(byManager.status, 'confirmed'); assert.equal(byManager.lines[0].quantity, 6, 'بالكمية المجهّزة');
assert.equal(planWarehouseSale(sale([]), order({ status: 'prepared' }), { now, preparedByField: true }).status, 'pending', 'تعليم المندوب لا يتجاوز مهلة 12 ساعة');
assert.equal(planWarehouseSale(sale([]), order({ status: 'prepared' }), { now: now + 12 * 3600000, preparedByField: true }).status, 'confirmed', 'بعد 12 ساعة');
assert.equal(planWarehouseSale(sale([]), order({ status: 'prepared', preparedImage: '/x.jpg' }), { now, preparedByField: true }).status, 'confirmed', 'بالفاتورة');
assert.equal(planWarehouseSale(sale([]), order({ status: 'prepared' }), { now, preparedByField: true, warehouseReplied: true }).status, 'confirmed', 'رد المذخر نفسه');
assert.equal(planWarehouseSale(sale([], { status: 'confirmed', autoConfirmed: false }), order(), { now }), null, 'تأكيد إنسان لا يتغيّر');
assert.equal(planWarehouseSale(sale([], { status: 'confirmed', autoConfirmed: true }), order(), { now }).status, 'pending', 'تراجع التجهيز يرجعها');

console.log('✓ rep-sale-types');
process.exit(0);
