// تسعير الذكاء وتقرير «مصاريف الذكاء» — npm run test:ai-billing
import assert from 'node:assert/strict';
import { costOf, priceOf } from '../server/lib/aiPricing.js';
import { cleanBilling, summarize, recentMonths, groupOf, isStep } from '../server/lib/aiBilling.js';

const near = (a, b) => assert.ok(Math.abs(a - b) < 1e-9, `${a} ≠ ${b}`);
near(costOf('gemini-3.8-flash', 1e6, 1e6, '2026-12-31T12:00:00Z'), 4.5);
near(costOf('gemini-3.8-flash', 1e6, 1e6, '2027-01-01T12:00:00Z'), 9);
near(costOf('gemini-3.8-flash-lite-tts', 0, 1e6, '2026-12-01'), 6);
near(costOf('gemini-2.5-flash-lite', 1e6, 0), 0.1);
assert.equal(priceOf('qwen3-vl-plus'), null);

assert.deepEqual(recentMonths(new Date('2026-12-31T22:00:00Z')).slice(0, 2), ['2027-01', '2026-12']);
assert.equal(groupOf('invoice-read-card'), 'invoices');
assert.equal(groupOf('showcase-studio'), 'other');
for (const f of ['invoice-orient', 'invoice-read-retry', 'invoice-read-card-retry', 'invoice-card-gen', 'deploy-check']) assert.ok(isStep(f), f);
for (const f of ['invoice-read', 'invoice-read-card', 'invoice-pdf', 'bot-order-text']) assert.ok(!isStep(f), f);

const s = cleanBilling({ fixed: [{ name: 'سيرفر', usd: '20' }, { name: '', usd: 5 }, { name: 'x', usd: -3 }], prices: { invoices: '0.5', bad: 9 }, subscription: { amount: 'abc' } });
assert.deepEqual(s.fixed, [{ name: 'سيرفر', usd: 20 }]);
assert.equal(s.subscription.amount, 0);
const rows = [
  { day: '2026-12-05', feature: 'invoice-read', model: 'gemini-3.8-flash', ok: true, calls: 2, notoken: 0, p: 1e6, o: 0 },
  { day: '2026-12-05', feature: 'invoice-orient', model: 'gemini-3.8-flash', ok: true, calls: 6, notoken: 0, p: 1e6, o: 0 },
  { day: '2026-12-06', feature: 'invoice-read', model: 'gemini-3.8-flash', ok: false, calls: 3, notoken: 3, p: 0, o: 0 },
  { day: '2026-11-06', feature: 'bot-order-text', model: 'qwen3-vl-plus', ok: true, calls: 4, notoken: 4, p: 0, o: 0 },
];
const months = ['2026-12', '2026-11'];
const r = summarize(rows, s, months, 'junk');
assert.equal(r.month, '2026-12');
assert.equal(r.totals.ops, 2);            // الخطوات والفاشل لا تُعدّ
near(r.totals.cost, 1.5);                 // لكن كلفة الخطوات محسوبة
near(r.totals.price, 1);
assert.equal(r.totals.fixed, 20);
assert.equal(r.unpriced, 0);
assert.equal(summarize(rows, s, months, '2026-11').unpriced, 4);
// إخفاء الكلفة: لا تخرج من السيرفر أصلاً
assert.ok(!JSON.stringify(summarize(rows, { ...s, showAiCost: false }, months)).includes('"cost"'));
console.log('✔ ai-billing');
process.exit(0);
