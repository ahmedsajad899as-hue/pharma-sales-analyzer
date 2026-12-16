// اختبار توزيع الكروبات على أرقام الكروبات (نقي، بلا قاعدة بيانات): npm run test:wa-groups
import assert from 'node:assert/strict';
process.env.DATABASE_URL ||= 'postgresql://x:x@localhost:5432/x'; // لا اتصال — الاستيراد فقط
const { serves, mergeGroups, chooseNumber } = await import('../server/modules/wa-groups/wa-groups.numbers.js');

const both = { id: 1, purpose: 'both' }, reps = { id: 2, purpose: 'reps' }, wh = { id: 3, purpose: 'warehouses' };
const all = [both, reps, wh];

assert.equal(serves('both', 'reps'), true);
assert.equal(serves('reps', 'warehouses'), false);

assert.deepEqual(
  mergeGroups([{ number: 1, groups: [{ jid: 'a', name: 'أ', size: 2 }] }, { number: 3, groups: [{ jid: 'a', name: 'أ', size: 2 }, { jid: 'b', name: 'ب', size: 1 }] }]).map(g => [g.jid, g.numbers]),
  [['a', [1, 3]], ['b', [3]]],
);

const online = [1, 2, 3];
// المخصّص للنوع يتقدّم على المشترك
assert.equal(chooseNumber(all, 'warehouses', { members: [1, 2, 3], online }), 3);
assert.equal(chooseNumber(all, 'reps', { members: [1, 2, 3], online }), 2);
// الرقم الحالي لا يُبدَّل ما دام صالحاً
assert.equal(chooseNumber(all, 'warehouses', { members: [1, 3], online, preferred: 1 }), 1);
// حالي لم يعد يخدم النوع أو خرج من الكروب ⇒ غيره
assert.equal(chooseNumber(all, 'warehouses', { members: [1, 2], online, preferred: 2 }), 1);
assert.equal(chooseNumber(all, 'warehouses', { members: [1], online, preferred: 3 }), 1);
// رقم منقطع عضويته مجهولة: يبقى إن كان الحالي، ولا يتقدّم على عضو مؤكَّد
assert.equal(chooseNumber(all, 'warehouses', { members: [1], online: [1, 2], preferred: 3 }), 3);
assert.equal(chooseNumber(all, 'warehouses', { members: [1], online: [1, 2] }), 1);
assert.equal(chooseNumber([reps], 'warehouses', { members: [2], online }), null);
console.log('✅ أرقام الكروبات: كل الاختبارات نجحت');
process.exit(0);
