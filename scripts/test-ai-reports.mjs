// بلاغات ردود الذكاء: الإرسال والصلاحيات والمراجعة والحذف بعد سنة — npm run test:ai-reports
// يحتاج قاعدة مؤقتة محلية حصراً: DATABASE_URL يجب أن يشير إلى 127.0.0.1.
import assert from 'node:assert/strict';
import express from 'express';
import jwt from 'jsonwebtoken';
if (!/^postgres(ql)?:\/\/[^@]*@127\.0\.0\.1[:/]/.test(process.env.DATABASE_URL ?? '')) {
  console.error('DATABASE_URL يجب أن يكون قاعدة مؤقتة على 127.0.0.1'); process.exit(1);
}
process.env.JWT_SECRET ??= 'test';
const { default: prisma } = await import('../server/lib/prisma.js');
const { aiReportRoutes, aiReportSaRoutes, pruneReports } = await import('../server/modules/ai-reports/ai-reports.routes.js');
const app = express().use(express.json()).use('/r', aiReportRoutes).use('/sa', aiReportSaRoutes);
const srv = app.listen(0, '127.0.0.1');
await new Promise(r => srv.once('listening', r));
const sign = p => jwt.sign(p, process.env.JWT_SECRET);
const call = async (method, path, body, token) => {
  const r = await fetch(`http://127.0.0.1:${srv.address().port}${path}`, { method, headers: { 'Content-Type': 'application/json', ...(token && { Authorization: `Bearer ${token}` }) }, body: body && JSON.stringify(body) });
  return { status: r.status, ...(await r.json()) };
};
const u = await prisma.user.create({ data: { username: `air${Date.now()}`, passwordHash: 'x', role: 'scientific_rep' } });
const user = sign({ id: u.id, username: u.username, role: u.role });
const master = sign({ type: 'super_admin', isMaster: true }), helper = sign({ type: 'super_admin', isMaster: false });
const ok = { feature: 'smart-ask', reason: 'wrong', content: `جواب ${u.username}`, question: 'س' };

assert.equal((await call('POST', '/r', ok, user)).status, 200);
assert.equal((await call('POST', '/r', ok)).status, 401, 'بلا دخول: مساعد التثبيت فقط');
assert.equal((await call('POST', '/r', { ...ok, feature: 'install-help' })).status, 200);
assert.equal((await call('POST', '/r', ok, 'bad')).status, 401, 'توكن تالف');
for (const bad of [{ reason: '' }, { feature: 'x' }, { content: '  ' }, { content: { a: 1 } }]) assert.equal((await call('POST', '/r', { ...ok, ...bad }, user)).status, 400);
assert.equal((await call('POST', '/r', { ...ok, content: 'ن'.repeat(20000), refId: 1e12 }, user)).status, 200);
for (const t of [undefined, user, helper]) assert.notEqual((await call('GET', '/sa', null, t)).status, 200, 'المراجعة للماستر وحده');

const mine = (await call('GET', '/sa', null, master)).data.rows.filter(r => r.userId === u.id);
assert.equal(mine.length, 2);
assert.equal(mine[0].content.length, 8000); assert.equal(mine[0].refId, null);
assert.equal(mine[1].userName, u.username);
assert.equal((await call('PUT', `/sa/${mine[1].id}`, { resolved: true }, master)).status, 200);
assert.ok((await call('GET', '/sa?done=1', null, master)).data.rows.some(r => r.id === mine[1].id));
assert.equal((await call('PUT', '/sa/2000000000', { resolved: true }, master)).status, 404);
let last; for (let i = 0; i < 25; i++) last = await call('POST', '/r', ok, user);
assert.equal(last.status, 429, 'حد البلاغات بالساعة');

const old = await prisma.aiContentReport.create({ data: { ...ok, createdAt: new Date(Date.now() - 366 * 86400_000) } });
await pruneReports();
assert.equal(await prisma.aiContentReport.findUnique({ where: { id: old.id } }), null);
assert.ok(await prisma.aiContentReport.findUnique({ where: { id: mine[0].id } }));
console.log('✓ بلاغات ردود الذكاء');
process.exit(0);
