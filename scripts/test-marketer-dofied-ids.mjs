// اختبار: ربط أرقام دوفايد بالمسوقين من ملف الطلبيات — lib/marketerDofiedIds.js
import assert from 'node:assert/strict';
import { taskRepIds, planMarketerDofiedIds, visitHolders, sideOfTaskName } from '../server/lib/marketerDofiedIds.js';
import { normalizeRepName as k } from '../server/lib/repNameMatch.js';

const pairs = taskRepIds([
  ['id', 'task-to', 'client-id', 'rep-id'],
  [1, 'ساهر عبود هادي - مسوقين - الديوانية', 7, 10813], [2, 'ساهر عبود هادي - مسوقين - الديوانية', 8, '10813'],
  [3, 'عمر اسماعيل شوكة / مسوقين / الانبار', 7, 8858], [4, 'حسن قديم / مسوقين / بابل', 7, 500],
  [5, 'كرار حيدر / فارمسي / الناصرية', 7, 15645], [6, 'بلا رقم', 7, ''], [7, 'علي سالم / علمي', 7, 600],
  [8, 'زيد محمد - فارمسي', 7, 700], [9, 'زيد محمد - فارمسي', 7, 701], [10, 'محمد سامي - فارمسي', 7, 800],
]);
assert.equal(pairs.length, 8); // المكرر والفارغ يسقطان
assert.deepEqual(taskRepIds([['id', 'task-to']]), []);
const M = (userId, name, dofiedRepId = null) => ({ userId, repId: userId + 100, name, dofiedRepId });
const marketers = [M(1, 'ساهر عبود هادي'), M(2, 'عمر اسماعيل شوكة'), M(3, 'كرم جديد'), M(4, 'كرار حيدر', '999'), M(5, 'زيد محمد'), M(6, 'محمد سامي')];
const h = new Map([[0, 101], [1, 102], [2, 103], [3, 104], [5, 105], [7, 106]].map(([i, rep]) => [k(pairs[i].name), [{ id: rep }]]));
h.set(k('محمد سامي - فارمسي'), [{ id: 106 }]);
h.set(k('علي سالم / علمي'), [{ id: 777 }]); // علمي — ليس مسوّقاً
h.set(k('زيد محمد - فارمسي'), [{ id: 105 }]);
const r = planMarketerDofiedIds(pairs, h, marketers, new Set(['999', '800']));
assert.deepEqual(r.assign.map(a => [a.userId, a.id]), [[1, '10813'], [2, '8858']]);
// اسم صاحب الحساب السابق، رقم يدوي مختلف، اسم برقمين ← للمراجعة لا كتابة
assert.deepEqual(r.review.map(x => x.id).sort(), ['15645', '500', '700', '701']);
// اسم منسوب لاثنين
const two = planMarketerDofiedIds([pairs[0]], new Map([[k(pairs[0].name), [{ id: 101 }, { id: 102 }]]]), marketers, new Set());
assert.equal(two.assign.length, 0); assert.equal(two.review.length, 1);

// ── ملف الكولات: علميون ومسوقون باسم الشخص وحده ──
assert.equal(sideOfTaskName('زيد - فارمسي - بابل'), 'pharmacy');
assert.equal(sideOfTaskName('زيد - علمي'), 'scientific');
assert.equal(sideOfTaskName('يحيى علي كاظم - علمي -فارمسي كركوك'), null);
const U = (userId, name, repKind, dofiedRepId = null) => ({ ...M(userId, name, dofiedRepId), repKind });
const users = [U(1, 'سارة كريم/ كرخ', 'scientific'), U(2, 'حسين علي', 'pharmacy'), U(3, 'علي حسين', 'scientific'), U(4, 'علي حسين / الكوت', 'pharmacy'), U(5, 'منى فاضل', 'scientific')];
const vp = [
  { name: 'سارة كريم', id: '11' }, { name: 'حسين علي / مسوقين / الرصافة', id: '12' },
  { name: 'علي حسين - مسوقين الكوت', id: '13' },  // اسم لحسابين
  { name: 'منى فاضل / فارمسي / الكرخ', id: '14' }, // مسوّقة في دوفايد وعلمية عندنا
  { name: 'غريب تماما', id: '15' },
];
const keys = new Map([['سارة كريم', 101], ['حسين علي', 102], ['علي حسين', 103], ['منى فاضل', 105]].map(([n, id]) => [k(n), id]));
const v = visitHolders(vp, keys, users);
const vr = planMarketerDofiedIds(v.pairs, v.holders, users, new Set());
assert.deepEqual(vr.assign.map(a => [a.userId, a.id]), [[1, '11'], [2, '12']]);
assert.deepEqual(v.blocked.map(p => p.id), ['13', '14']);
console.log('marketer dofied ids: ok');
