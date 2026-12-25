// node scripts/test-deferred-orders.mjs
import assert from 'node:assert';
import { build } from 'esbuild';
const mem = {};
globalThis.localStorage = { getItem: k => mem[k] ?? null, setItem: (k, v) => { mem[k] = v; } };
const out = await build({ entryPoints: ['src/lib/deferredOrders.ts'], bundle: true, format: 'esm', write: false });
const { readDeferred, markDeferred, reviewQueue } = await import('data:text/javascript;base64,' + Buffer.from(out.outputFiles[0].text).toString('base64'));

let pending = Array.from({ length: 25 }, (_, i) => ({ id: i + 1, createdAt: `2026-12-${String(i + 1).padStart(2, '0')}` })).reverse();
let t = 1000;
const next = () => { const ids = reviewQueue(pending, readDeferred(7)).slice(0, 10).map(o => o.id); markDeferred(7, ids, pending.map(o => o.id), ++t); return ids; };
const save = ids => { pending = pending.filter(o => !ids.includes(o.id)); };
const range = (a, b) => Array.from({ length: b - a + 1 }, (_, i) => a + i);

assert.deepEqual(next(), range(1, 10)); save(range(1, 7));          // 8، 9، 10 مؤجَّلة
assert.deepEqual(next(), range(11, 20)); save(range(12, 20));       // 11 مؤجَّلة
pending.push({ id: 26, createdAt: '2026-12-26' });                  // طلبية جديدة تسبق المؤجَّل
assert.deepEqual(next(), [21, 22, 23, 24, 25, 26, 8, 9, 10, 11]);
save([21, 22, 23, 24, 25, 26]);
assert.deepEqual(next(), [8, 9, 10, 11]);
assert.deepEqual(Object.keys(readDeferred(7)), ['8', '9', '10', '11']); // المحفوظ سقط من السجل
assert.deepEqual(readDeferred(8), {});                              // لكل مستخدم سجله
mem.deferred_bot_orders_7 = 'x{'; assert.deepEqual(readDeferred(7), {});
console.log('✓ deferred orders');
