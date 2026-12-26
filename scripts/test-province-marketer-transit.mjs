// اختبار: لمن يُحسب ترانزيت «فارمسي» بين مسوقي المحافظة (lib/provinceMarketerTransit.js)
// + محافظة «هيت» في اسم المسوق (lib/provinces.js). بلا قاعدة بيانات.
import assert from 'node:assert/strict';
import { pickProvinceTransitOwner } from '../server/lib/provinceMarketerTransit.js';
import { pharmacyKey } from '../server/lib/pharmacyKey.js';
import { IRAQ_PROVINCES, buildProvinceLookup, provinceFromText } from '../server/lib/provinces.js';

const AREA = 'السماوه';
const mk = (repId, extra = {}) => ({ repId, isLeader: false, areaNorms: new Set([AREA]), itemIds: null, labels: [], ...extra });
const row = (pharmacy, extra = {}) => ({ areaNorm: AREA, itemId: 7, info: 'فارمسي', pharmacy, ...extra });
const owners = (pairs) => {
  const m = new Map();
  for (const [ph, id] of pairs) { const k = pharmacyKey(ph); if (!m.has(k)) m.set(k, new Set()); m.get(k).add(id); }
  return m;
};
let n = 0;
const t = (name, fn) => { fn(); n++; console.log('✓', name); };

// المثنى 11/2026: ثلاثة مسوقين بنفس المناطق كان كلٌّ منهم يأخذ الترانزيت كاملاً.
const three = [mk(1), mk(2), mk(3)];

t('صاحب الصيدلية وحده يأخذها', () => {
  const r = pickProvinceTransitOwner(three, row('صيدلية الياقوت'), owners([['صيدلية الياقوت ', 2]]));
  assert.equal(r.repId, 2); assert.equal(r.how, 'owner');
});
t('بلا صاحب معروف ← لا أحد (مجموع المحافظة)', () => {
  const r = pickProvinceTransitOwner(three, row('صيدلية جديدة'), owners([['صيدلية الياقوت', 2]]));
  assert.equal(r.repId, null); assert.equal(r.how, 'unowned'); assert.deepEqual(r.candidates, [1, 2, 3]);
});
t('صاحبان ← لا أحد', () => {
  const r = pickProvinceTransitOwner(three, row('الياقوت'), owners([['الياقوت', 1], ['الياقوت', 3]]));
  assert.equal(r.how, 'unowned');
});
t('مسوق واحد بالمنطقة ← له حتى بلا بيع سابق', () => {
  const r = pickProvinceTransitOwner([mk(1), mk(2, { areaNorms: new Set(['الرميثه']) })], row('أي صيدلية'), new Map());
  assert.equal(r.repId, 1); assert.equal(r.how, 'only');
});
t('التيم ليدر لا يزاحم مندوبه الوحيد', () => {
  const r = pickProvinceTransitOwner([mk(9, { isLeader: true }), mk(4)], row('أي صيدلية'), new Map());
  assert.equal(r.repId, 4);
});
t('القائد والمندوب صاحبان ← المندوب', () => {
  const r = pickProvinceTransitOwner([mk(9, { isLeader: true }), mk(4), mk(5)], row('النور'), owners([['النور', 9], ['النور', 4]]));
  assert.equal(r.repId, 4);
});
t('صاحب خارج المرشّحين (ايتم ليس عنده) لا يُحسب', () => {
  const ms = [mk(1, { itemIds: [7] }), mk(2, { itemIds: [8] }), mk(3, { itemIds: [7] })];
  const r = pickProvinceTransitOwner(ms, row('الياقوت'), owners([['الياقوت', 2]]));
  assert.equal(r.how, 'unowned'); assert.deepEqual(r.candidates, [1, 3]);
});
t('تسميات معلومات الزبون تحصر المرشّحين', () => {
  const ms = [mk(1, { labels: ['فارمسي لاين'] }), mk(2, { labels: ['فارمسي'] })];
  assert.equal(pickProvinceTransitOwner(ms, row('س'), new Map()).repId, 2);
});
t('بلا منطقة صيدلية ← ليس لأحد', () => {
  assert.equal(pickProvinceTransitOwner(three, row('س', { areaNorm: '' }), new Map()).how, 'none');
});

const lookup = buildProvinceLookup(IRAQ_PROVINCES.map((p, i) => ({ id: i + 1, name: p.name, aliases: JSON.stringify(p.aliases) })));
t('«ليث حسين / فارمسي / هيت» ← الأنبار', () => assert.equal(provinceFromText('ليث حسين / فارمسي / هيت', lookup)?.name, 'الأنبار'));
t('«سجاد احمد / مسوقين/ السماوة» ← المثنى', () => assert.equal(provinceFromText('سجاد احمد / مسوقين/ السماوة', lookup)?.name, 'المثنى'));
t('«علي ماجد» بلا محافظة', () => assert.equal(provinceFromText('علي ماجد', lookup), null));

// ملف طلبيات المسوقين (tasks_export): order-details والمدينة الإنكليزية.
const { parseOrderDetails, provinceFromCity } = await import('../server/lib/warehouseGapTemplate.js');
t('order-details: ايتمان بكمية وبونص', () => assert.deepEqual(
  parseOrderDetails('Dikloron   Deva   50 g   Gel\n(Quantity: 10)\n\nDEVIT-3amp  Deva\n(Quantity: 20 / Bonus: 6)'),
  [{ item: 'Dikloron Deva 50 g Gel', quantity: 10, bonus: 0 }, { item: 'DEVIT-3amp Deva', quantity: 20, bonus: 6 }]));
t('order-details: سطر Note يُتجاوز، واسم على سطرين يُجمع', () => assert.deepEqual(
  parseOrderDetails('Note: تم التوفير\nAmikaver 5 ampoule\n( osel )\n(Quantity: 5)'),
  [{ item: 'Amikaver 5 ampoule ( osel )', quantity: 5, bonus: 0 }]));
t('المدن: aldiwaniyah ← القادسية، dhiqar ← ذي قار، almuthanna ← المثنى', () => {
  assert.equal(provinceFromCity('aldiwaniyah'), 'القادسية');
  assert.equal(provinceFromCity('dhiqar'), 'ذي قار');
  assert.equal(provinceFromCity('almuthanna'), 'المثنى');
  assert.equal(provinceFromCity('mars'), '');
});

// 2026-12-26: مكتب النسق — لا ترانزيت لمسوقي المحافظات، ومسوقو بغداد كما هم.
const { pickNoTransitRepIds, dropsProvinceTransit } = await import('../server/lib/provinceMarketerTransit.js');
t('النسق: مسوق المحافظة موقوف، ومن قائده الكرخ أو من مكتب آخر لا', () => {
  const u = (linkedRepId, office, leader = 'وليد') => ({ linkedRepId, displayName: 'م', office: { name: office }, managersOfUser: [{ manager: { displayName: leader } }] });
  assert.deepEqual([...pickNoTransitRepIds([u(1, 'مكتب النسق العلمي'), u(2, 'مكتب النسق العلمي', 'ليدر الكرخ'), u(3, 'مكتب آخر'), u(null, 'مكتب النسق العلمي')])], [1]);
});
t('صف الترانزيت: يُحذف لمسوقي المحافظة، ويبقى لبغداد وللمكان المجهول', () => {
  assert.equal(dropsProvinceTransit([{ noTransit: true }, { noTransit: true }], { provinceName: 'القادسية' }), true);
  assert.equal(dropsProvinceTransit([{ noTransit: true }, { noTransit: false }], { provinceName: 'بغداد' }), false);
  assert.equal(dropsProvinceTransit([], { provinceName: 'القادسية' }), true);
  assert.equal(dropsProvinceTransit([], { provinceName: 'بغداد' }), false);
  assert.equal(dropsProvinceTransit([], {}), false);
});

console.log(`\n${n} اختبار ناجح`);
