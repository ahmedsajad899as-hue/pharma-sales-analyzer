// قواعد أرشيف الصيدليات — npm run test:pharmacy-portal
import assert from 'node:assert/strict';
import { bonusState, invoiceDate, itemTotals, lineVisibleTo, makeLimiter, parseCode, rowsToInvoice } from '../server/modules/pharmacy-portal/pharmacy-portal.logic.js';
import { normalizeItemKey } from '../server/lib/itemResolver.js';

const ctxOf = (items) => ({ catalog: items, catalogById: new Map(items.map(i => [i.id, i])), aliasMap: new Map() });
const scopeOf = (items) => ({ ids: new Set(items.map(i => i.id)), keys: new Set(items.map(i => normalizeItemKey(i.name))), ctx: ctxOf(items) });
const A = { id: 1, name: 'AIRTIDE 100', scientificCompanyId: 7, company: 'Deva' };
const B = { id: 2, name: 'CLAVIDAR 1000', scientificCompanyId: 8, company: 'Humanis' };
const now = new Date('2027-01-01T10:00:00Z');

assert.equal(parseCode('١٢٣ ٤٥٦'), '123456');
assert.equal(parseCode('12345'), null);
assert.equal(invoiceDate('2026-12-30', now).toISOString(), '2026-12-30T12:00:00.000Z');
for (const bad of ['2026-02-31', '2031-01-01', '1999-01-01', null, 'x']) assert.equal(invoiceDate(bad, now), null);

const inv = rowsToInvoice([
  { item: 'Airtide  100', quantity: '10', bonus: 2, total: '99,000', warehouse: null },
  { item: 'دواء مجهول', quantity: null, company: 'X', warehouse: 'مزايا', date: '2026-12-30', invoiceNumber: 55 },
  { item: ' ' },
], ctxOf([A, B]), now);
assert.equal(inv.lines.length, 2);
assert.deepEqual([inv.lines[0].itemId, inv.lines[0].itemName, inv.lines[0].company, inv.lines[0].quantity, inv.lines[0].bonusQty, inv.lines[0].total], [1, 'AIRTIDE 100', 'Deva', 10, 2, 99000]);
assert.deepEqual([inv.lines[1].itemId, inv.lines[1].company, inv.lines[1].quantity], [null, 'X', 0]);
assert.deepEqual([inv.warehouse, inv.invoiceNumber], ['مزايا', '55']);

const line = { itemId: 1, itemName: A.name, itemKey: normalizeItemKey(A.name), manualLinkId: null };
assert.equal(lineVisibleTo(line, 5, scopeOf([A])), true);
assert.equal(lineVisibleTo(line, 5, scopeOf([B])), false);
assert.equal(lineVisibleTo(line, 5, null), false, 'مندوب بلا ايتمات لا يرى شيئاً');
assert.equal(lineVisibleTo({ ...line, manualLinkId: 0 }, 5, scopeOf([A])), false, 'لا يظهر لأحد');
assert.equal(lineVisibleTo({ ...line, manualLinkId: 5 }, 5, null), true);
assert.equal(lineVisibleTo({ ...line, manualLinkId: 6 }, 5, scopeOf([A])), false);
assert.equal(lineVisibleTo({ ...line, itemId: 99, itemName: 'AIRTIDE 500', itemKey: normalizeItemKey('AIRTIDE 500') }, 5, scopeOf([A])), false, 'جرعة أخرى');

assert.equal(bonusState({ bonusDue: null }), null);
assert.equal(bonusState({ bonusDue: 2 }), 'due');
assert.equal(bonusState({ bonusDue: 2, bonusDeliveredAt: now }), 'delivered');
assert.equal(bonusState({ bonusDue: 2, bonusDeliveredAt: now, bonusReceivedAt: now }), 'received');

const t = itemTotals([
  { itemKey: 'a', itemName: 'A', company: null, quantity: 5, bonusQty: 1, bonusDue: 2, invoiceId: 1, date: now },
  { itemKey: 'a', itemName: 'A', company: 'C', quantity: 5, bonusQty: 0, bonusDue: 3, bonusReceivedAt: now, invoiceId: 1, date: now },
  { itemKey: 'b', itemName: 'B', company: null, quantity: 20, bonusQty: 0, invoiceId: 2, date: now },
]);
assert.deepEqual(t.map(x => x.itemKey), ['b', 'a']);
assert.deepEqual([t[1].quantity, t[1].bonusQty, t[1].bonusDue, t[1].invoices, t[1].company], [10, 1, 2, 1, 'C']);

const lim = makeLimiter();
assert.deepEqual([lim('k', 2, 1000, 0), lim('k', 2, 1000, 1), lim('k', 2, 1000, 2), lim('k', 2, 1000, 1500)], [true, true, false, true]);
console.log('test-pharmacy-portal: OK');
