// اختبار resolveRowItem ومطابقة اسم المندوب بلا قاعدة بيانات.
import assert from 'node:assert/strict';
import { resolveRowItem, rankItems, itemPickMessage } from '../server/lib/conditionItemGuard.js';
import { makeUserFinder } from '../server/lib/userByName.js';
const it = (id, name) => ({ id, name });
const amp = it(3460, 'BIOGEST 100MG 5AMP'), b4 = it(2955, 'Biogest 400mg'), vom = it(2936, 'Vomibreak tab'), other = it(9, 'Moxibillin 250mg 5ml');
const scope = { items: [vom, b4, amp], catalog: [vom, b4, amp, other], resolve: n => (n === 'بايوجست امبول' ? amp : null) };
const go = (row) => resolveRowItem(row, scope);
assert.equal(go({ item: 'أي نص', itemId: 2955 }).item, b4);
assert.equal(go({ item: 'biogest 400MG' }).item, b4);
assert.equal(go({ item: 'بايوجست امبول' }).item, amp); // قاعدة توحيد
// حالات 2026-12-29: لا تُحفظ كما كُتبت، والأقرب أولاً
for (const item of ['biogest 100 /', 'Biogest 100ampoule']) {
  const r = go({ item });
  assert.deepEqual([r.status, r.reason, r.options.length], ['need_pick', 'unknown', 3]);
  assert.equal(r.options[0], amp, item);
}
// ايتم كتالوج لا يخصّ المندوب: بالمعرّف أو بالاسم
for (const row of [{ item: 'x', itemId: 9 }, { item: 'Moxibillin 250mg 5ml' }]) assert.equal(go(row).reason, 'not_rep');
assert.match(itemPickMessage('X', { reason: 'not_rep', rep: 'محمد هادي' }), /ليس من ايتمات محمد هادي/);
// معرّف نسخة أخرى بنفس الاسم ⇒ نسخة المندوب؛ ومعرّف قديم مجهول ⇒ بالاسم
assert.equal(resolveRowItem({ itemId: 77 }, { ...scope, catalog: [...scope.catalog, it(77, 'biogest 400mg')] }).item, b4);
assert.equal(go({ item: 'Vomibreak tab', itemId: 555 }).item, vom);
assert.equal(go({}).status, 'need_pick');
assert.deepEqual(rankItems('', [b4, amp]).length, 2);
const f = makeUserFinder([{ id: 1, displayName: 'محمد هادي', username: 'محمد هادي' }, { id: 2, displayName: 'علي احمد' }, { id: 3, displayName: 'علي أحمد' }]);
assert.deepEqual([f('محمد هادي عيسى'), f('محمد هادي'), f('علي احمد'), f(''), f('مجهول')], [1, 1, null, null, null]);
console.log('condition-item-guard: ok');
