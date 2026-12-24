// اختبار منطق محاكاة الزيارة بلا قاعدة بيانات ولا شبكة: npm run test:roleplay
import assert from 'node:assert/strict';
import * as P from '../server/modules/roleplay/roleplay.prompts.js';

const card = P.cleanCard({
  composition: 'Vitamin D3', posology: 'كبسولة أسبوعياً', keyMessages: ['جرعة أسبوعية', ' ', 'يصحح النقص'],
  objections: [{ q: 'السعر غالي', a: 'جرعة واحدة بالأسبوع' }, { q: '', a: 'x' }], competitors: 'خطأ', extra: 1,
});
assert.deepEqual(card.keyMessages, ['جرعة أسبوعية', 'يصحح النقص']);
assert.equal(card.objections.length, 1);
assert.deepEqual(card.competitors, []);
assert.equal('extra' in card, false);
// المصنّعة في البطاقة تغلب شركة الكتالوج
assert.ok(P.cardText({ name: 'X', company: 'CAT' }, { manufacturer: 'Mipharm' }).includes('Mipharm') && !P.cardText({ name: 'X', company: 'CAT' }, { manufacturer: 'Mipharm' }).includes('CAT'));
assert.ok(P.cardText({ name: 'X', company: 'CAT' }, card).includes('CAT'));
assert.equal(P.cardReady(card), true);
assert.equal(P.cardReady(P.cleanCard({ keyMessages: ['x'] })), false);
assert.equal(P.cardReady(P.cleanCard(null)), false);

// المعدل موزون، والمحور غير المختبَر يخرج منه
const all = Object.fromEntries(Object.keys(P.AXES).map(k => [k, 8]));
assert.equal(P.normalizeEvaluation({ scores: all }, card).score, 80);
assert.equal(P.normalizeEvaluation({ scores: { ...all, objections: null } }, card).score, 80);
assert.equal(P.normalizeEvaluation({ scores: { ...all, accuracy: 0 } }, card).score, 60);
assert.equal(P.normalizeEvaluation({ scores: { ...all, style: 99 } }, card).evaluation.scores.style, 10);
assert.throws(() => P.normalizeEvaluation({ scores: {} }, card));
const ev = P.normalizeEvaluation({ scores: all, messages: [{ index: 2, said: true }] }, card).evaluation;
assert.deepEqual(ev.messages, [{ text: 'جرعة أسبوعية', said: false }, { text: 'يصحح النقص', said: true }]);

assert.deepEqual(P.parseJsonReply('```json\n{"a":1}\n```'), { a: 1 });
assert.throws(() => P.parseJsonReply('لا شيء'));
assert.deepEqual(P.cleanTurns([{ role: 'rep', text: ' هلا ' }, { role: 'rep', text: 'دكتور' }, { role: 'x', text: 'y' }, { role: 'doctor', text: 'تفضل' }]),
  [{ role: 'rep', text: 'هلا دكتور' }, { role: 'doctor', text: 'تفضل' }]);
assert.equal(Object.values(P.AXES).reduce((s, a) => s + a.weight, 0), 100);

// كل تركيبة شخصية × صعوبة × جنس تبني توجيهاً كاملاً بلا undefined، والمرجع داخله
for (const persona of Object.keys(P.PERSONAS)) for (const difficulty of Object.keys(P.DIFFICULTIES)) for (const gender of ['male', 'female']) for (const channel of ['voice', 'text']) {
  const s = P.doctorPrompt({ item: { name: 'DEVIT-3' }, card, persona, difficulty, specialty: 'باطنية', gender, doctorName: 'علي', channel });
  assert.ok(!/undefined|null|\[object/.test(s), `${persona}/${difficulty}`);
  assert.ok(s.includes('جرعة أسبوعية') && s.includes(channel === 'voice' ? 'end_visit' : '[END:trial]'));
}
console.log('test-roleplay: OK');
