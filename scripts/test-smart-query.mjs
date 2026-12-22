// اختبار محرّك «اسأل بياناتك» (server/lib/smartQuery.js) — نقيّ بلا قاعدة بيانات
import assert from 'node:assert/strict';
import { normalizeSection, aggregate, describe, matchNames, parsePlanJson, monthsBetween } from '../server/lib/smartQuery.js';
import { shortlist, planNames } from '../server/modules/smart-ask/smart-ask.shortlist.js';

let n = 0; const t = (name, fn) => { fn(); n++; console.log('✓', name); };
const sale = (warehouse, province, month, qty, extra = {}) => ({ warehouse, province, month, date: `${month}-05`, qty, bonus: 0, rep: 'علي', item: 'POTAFAST 50', ...extra });
const base = { dataset: 'sales', title: 'مذاخر', groupBy: ['province', 'warehouse'], pivot: 'month', measures: ['qty'], includeZero: true, filters: { from: '2026-11-01', to: '2026-12-31', items: ['potafast'] } };
const rows = [sale('الناقوس', 'بغداد', '2026-11', 10), sale('الناقوس', 'بغداد', '2026-11', 5), sale('الشفاء', 'كركوك', '2026-11', 7)];
const pop = [{ warehouse: 'الناقوس', province: 'بغداد', rep: 'قديم' }, { warehouse: 'الرازي', province: 'نينوى' }, { warehouse: 'الرازي', province: 'نينوى' }, { warehouse: 'سنايا', province: 'بغداد' }];
const col = (r, k) => r.columns.findIndex(c => c.key === k);

t('المذخر في ملف المكتب ⇒ زبائن مذاخر فقط', () => assert.equal(normalizeSection(base).filters.buyerType, 'warehouse'));
t('الجدول: من سحب ومن لم يسحب، وشهر بلا حركة عمود صفر', () => {
  const r = aggregate(rows, normalizeSection(base), { population: pop, lastEver: p => (p.warehouse === 'سنايا' ? '2026-08-01' : null) });
  assert.equal(r.rows.length, 4); assert.equal(r.activeCount, 2); assert.equal(r.zeroCount, 2);
  assert.ok(col(r, 'p:2026-12:qty') > 0);
  const nq = r.rows.find(x => x[1] === 'الناقوس');
  assert.equal(nq[col(r, 'p:2026-11:qty')], 15); assert.equal(nq[col(r, 'p:2026-12:qty')], 0); assert.equal(nq[col(r, '_status')], 'نعم');
  assert.equal(r.rows.find(x => x[1] === 'سنايا')[col(r, '_lastEver')], '2026-08-01');
  assert.equal(r.rows.find(x => x[1] === 'الرازي')[col(r, '_lastEver')], 'أبداً');
  assert.equal(r.totals[col(r, 'qty')], 22); assert.equal(r.rows[0][0], 'بغداد');
});
t('only=zero: الأسماء فقط', () => {
  const r = aggregate(rows, normalizeSection({ ...base, only: 'zero' }), { population: pop, lastEver: () => null });
  assert.deepEqual(r.rows.map(x => x[1]).sort(), ['الرازي', 'سنايا']); assert.equal(col(r, 'qty'), -1); assert.equal(r.totals, null);
  assert.match(describe(r), /2 مذخر لم يسحب/);
});
t('مذخر سحب عبر مندوب جديد لا يظهر «لم يسحب» باسم القديم', () => {
  const r = aggregate(rows, normalizeSection({ ...base, groupBy: ['warehouse', 'rep'] }), { population: pop });
  assert.equal(r.rows.filter(x => x[0] === 'الناقوس').length, 1);
});
t('لكل ايتم: المذخر صفر في الايتم الذي لم يسحبه', () => {
  const p = ['POTAFAST 50', 'POTAFAST 100'].map(item => ({ warehouse: 'الناقوس', province: 'بغداد', item }));
  const r = aggregate(rows, normalizeSection({ ...base, groupBy: ['warehouse', 'item'] }), { population: p });
  assert.equal(r.rows.find(x => x[0] === 'الناقوس' && x[1] === 'POTAFAST 100')[col(r, '_status')], 'لا');
});
t('إرجاع بلا مبيع ليس سحباً', () => {
  const r = aggregate([sale('الناقوس', 'بغداد', '2026-11', 0, { returnQty: 3 })], normalizeSection({ ...base, measures: ['qty', 'returnQty'] }), { population: [] });
  assert.equal(r.zeroCount, 1);
});
t('عدّ الفواتير المختلفة لا الأسطر، ورقم واحد بلا تجميع', () => {
  const s = normalizeSection({ dataset: 'sales', groupBy: [], measures: ['qty', 'orders'], filters: {} });
  const r = aggregate([{ qty: 1, _order: 'a' }, { qty: 2, _order: 'a' }, { qty: 3, _order: 'b' }], s);
  assert.deepEqual(r.rows, [[6, 2]]); assert.match(describe(r), /عدد الفواتير: 2/);
});
t('الخطة: ما هو خارج القائمة يُرفض', () => {
  const notes = []; const s = normalizeSection({ dataset: 'sales', groupBy: ['warehouse', 'passwordHash'], measures: ['drop'], filters: { from: '2026-13-01', channels: ['x'] } }, notes);
  assert.deepEqual(s.groupBy, ['warehouse']); assert.deepEqual(s.measures, ['qty']); assert.equal(s.filters.from, undefined); assert.deepEqual(s.filters.channels, ['office']); assert.equal(notes.length, 1);
  assert.equal(normalizeSection({ dataset: 'users' }), null);
});
t('مطابقة الأسماء', () => {
  const items = ['POTAFAST 50 MG', 'POTAFAST 500MG', 'DEVIT-3 50000', 'DEVIT-3 5000'];
  assert.deepEqual(matchNames('potafast', items).names, items.slice(0, 2));
  assert.deepEqual(matchNames('Potafast 50mg', items).names, ['POTAFAST 50 MG']);
  assert.deepEqual(matchNames('devit-3 5000', items).names, ['DEVIT-3 5000']);
  const miss = matchNames('potafest', items); assert.equal(miss.names.length, 0); assert.ok(miss.suggestions[0].startsWith('POTAFAST'));
  assert.deepEqual(matchNames('الناقوس', ['ناقوس', 'السلام']).names, ['ناقوس']);
});
t('JSON داخل ``` والأشهر عبر السنة', () => {
  assert.deepEqual(parsePlanJson('```json\n{"a":1}\n```'), { a: 1 }); assert.equal(parsePlanJson('لا شيء'), null);
  assert.deepEqual(monthsBetween('2026-11-01', '2027-01-31'), ['2026-11', '2026-12', '2027-01']);
});
const fill = (n, f) => Array.from({ length: n }, (_, i) => f(i));
const ITEMS = [...fill(300, i => `ITEM${i} TAB ${i}MG`), 'POTAFAST 50 MG', 'POTAFAST 100 MG', 'DEVIT-3 50000', 'زنكوفيت شراب'];
const WH = [...fill(120, i => `مذخر رقم${i}`), 'مذخر الناقوس', 'الشفاء', 'دجلة الخير'];
t('القائمة المختصرة: عربي ↔ إنجليزي، وخطأ إملائي', () => {
  assert.deepEqual(shortlist(ITEMS, 'مبيعات بوتافاست لشهر 11').sort(), ['POTAFAST 100 MG', 'POTAFAST 50 MG']);
  assert.deepEqual(shortlist(ITEMS, 'potafest 50').sort(), ['POTAFAST 100 MG', 'POTAFAST 50 MG']);
  assert.deepEqual(shortlist(ITEMS, 'شكد بعنا ديفيت'), ['DEVIT-3 50000']);
  assert.deepEqual(shortlist(ITEMS, 'زنكوفيت'), ['زنكوفيت شراب']);
});
t('القائمة المختصرة: كلمة عامة («مذخر») لا تجرّ القائمة كلها', () => {
  assert.deepEqual(shortlist(WH, 'شكد سحب مذخر الناقوس'), ['مذخر الناقوس']);
  assert.deepEqual(shortlist(WH, 'المذاخر الي ما سحبت بالمحافظات'), []);
  assert.ok(shortlist(WH, 'دجله').includes('دجلة الخير'));
});
t('القائمة المختصرة: قائمة صغيرة كاملة، وأسماء الخطة السابقة تبقى', () => {
  assert.equal(shortlist(['أ', 'ب'], 'لا شيء').length, 2);
  const keep = planNames([{ q: 'x', plan: { sections: [{ filters: { warehouses: ['الشفاء'], from: '2026-11-01' } }] } }]);
  assert.deepEqual(keep, ['الشفاء']);
  assert.deepEqual(shortlist(WH, 'نفسه بس بغداد', { keep }), ['الشفاء']);
  assert.equal(shortlist(ITEMS, 'ITEM1', { cap: 10 }).length, 0); // ITEM1 يطابق أكثر من 10 ⇒ عامة
});
console.log(`\n${n} اختبار نجح`);
