// اختبار مخبأ التقارير الثقيلة: نسخة قديمة لصفحة المحافظات، حمايتها من الطرد، والعدّادات لا تُبطل.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import express from 'express';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'heavy-'));
process.env.HEAVY_CACHE_DIR = dir;
const server = await new Promise(r => { const s = express().listen(0, () => r(s)); });
const port = server.address().port;
process.env.PORT = String(port);
const DAY = 86400e3;
const P = '/api/scientific-reps/province-map?month=2026-12';
const O = '/api/reports/overall?month=2026-12';
const at = Date.now() - 2 * DAY;
fs.writeFileSync(path.join(dir, 'heavy-cache.json.gz'), zlib.gzipSync(JSON.stringify({
  v: 1, savedAt: at, recent: [], computeMs: [],
  entries: [[`tok|${P}`, at, 200, '{"n":"old"}'], [`tok|${O}`, at, 200, '{"n":"old"}']],
})));
const { heavyGetCache, loadHeavyCacheFromDisk } = await import('../server/middleware/heavyGetCache.js');
const { getDataVersion, prismaDataVersionMiddleware } = await import('../server/lib/dataVersion.js');
loadHeavyCacheFromDisk();
let computes = 0;
const app = express();
app.use(heavyGetCache);
app.get(/.*/, (req, res) => { computes++; setTimeout(() => res.json({ n: 'new' }), 40); });
server.removeAllListeners('request'); server.on('request', app);
const get = async (url, h = {}) => {
  const r = await fetch(`http://127.0.0.1:${port}${url}`, { headers: { authorization: 'Bearer tok', ...h } });
  return { tag: r.headers.get('x-heavy-cache'), at: Number(r.headers.get('x-heavy-at')), n: (await r.json()).n };
};

const old = await get(P, { 'x-heavy-long': '1' });
assert.deepEqual([old.tag, old.n, old.at], ['stale', 'old', at]);
const fresh = await get(P, { 'x-heavy-fresh': '1' });
assert.equal(fresh.n, 'new'); assert.ok(fresh.at > at); assert.equal(computes, 1);
assert.equal((await get(P, { 'x-heavy-long': '1' })).tag, 'hit');
assert.equal((await get(O)).n, 'new'); // بلا الرأس: لا نسخة أقدم من 6 ساعات

for (let i = 0; i < 450; i += 50) await Promise.all(Array.from({ length: 50 }, (_, j) => get(`/api/scientific-reps/${i + j}/report`)));
assert.equal((await get(P)).tag, 'hit'); // 450 تقريراً لا تطرد خريطة المحافظات

const w = (model, action, data) => prismaDataVersionMiddleware({ model, action, args: { data } }, async () => ({ count: 1 }));
const v = getDataVersion();
await w('DofiedSync', 'upsert', {});
await w('WaGroupLink', 'update', { messageCount: { increment: 1 }, lastMessageAt: new Date() });
assert.equal(getDataVersion(), v);
await w('WaGroupLink', 'update', { provinceId: 3, messageCount: 1 });
assert.equal(getDataVersion(), v + 1);
await w('Sale', 'update', { quantity: 2 });
assert.equal(getDataVersion(), v + 2);
fs.rmSync(dir, { recursive: true, force: true });
console.log('heavy-cache: OK');
process.exit(0);
