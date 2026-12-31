// اختبار: الاسم المعبّأ تلقائياً من الملفات — lib/externalNamePick.js + فرق النموذج
import assert from 'node:assert/strict';
import { pickSourceName, autoIdentity, evidenceOfHolder } from '../server/lib/externalNamePick.js';
const L = (name, weight, via = 'link') => ({ name, weight, via });

assert.deepEqual(pickSourceName('مصطفى ثائر', [L('مصطفى ثائر', 8, 'exact'), L('مصطفى ثائر جواد', 65), L('ابراهيم محمد صبري', 26)]),
  { name: 'مصطفى ثائر جواد', also: ['مصطفى ثائر'], differs: ['ابراهيم محمد صبري'] });
// اسم مختلف وحيد لا يُملأ، ولو كان الأكثر صفوفاً
assert.deepEqual(pickSourceName('حسين قحطان', [L('حسين الشمري', 900)]), { name: null, also: [], differs: ['حسين الشمري'] });
assert.deepEqual(pickSourceName('حيدر صباح/ كرخ', [L('حيدر صباح', 3)]).name, 'حيدر صباح');
assert.equal(pickSourceName('جاسم حيدر', [L('جاسم حيدر \\ اوسيل بغداد + ديالى', 1)]).name, 'جاسم حيدر \\ اوسيل بغداد + ديالى');
assert.equal(pickSourceName('حيدر صباح', [L('حيدر صباح', 18, 'exact'), L('حيدر صباح.', 68)]).name, 'حيدر صباح.');
assert.equal(pickSourceName('حسن كريم', [L('حسن', 9)]).name, null);
assert.deepEqual(pickSourceName('علي', []), { name: null, also: [], differs: [] });
// دوفايد: الأحدث ظهوراً
const links = { dofied: { names: [{ name: 'علي احمد', key: 'a', via: 'exact' }, { name: 'علي احمد كريم', key: 'b', via: 'link' }] }, mercato: { names: [] } };
const a = autoIdentity('علي احمد', links, new Map([['a', { lastSeenAt: '2026-10-01' }], ['b', { lastSeenAt: '2026-12-30' }]]));
assert.equal(a.dofiedName, 'علي احمد كريم'); assert.equal(a.mercatoName, null);
assert.equal(autoIdentity('علي', undefined, new Map()).dofiedName, null);
// زيارات صاحب الحساب السابق ليست ربطاً للجديد
const ev = { visits: 540, lastVisit: new Date('2026-12-20') };
assert.equal(evidenceOfHolder(ev, new Date('2026-12-28T21:00:00Z')), null);
assert.equal(evidenceOfHolder(ev, new Date('2026-12-01')), ev);
assert.equal(evidenceOfHolder(ev, undefined), ev); assert.equal(evidenceOfHolder(undefined, null), null);
console.log('external-name-pick: ok');
