// موافقة إرسال الموقع + الحذف بعد 90 يوماً — npm run test:location-consent
// يحتاج قاعدة مؤقتة محلية حصراً: DATABASE_URL يجب أن يشير إلى 127.0.0.1.
import assert from 'node:assert/strict';
if (!/^postgres(ql)?:\/\/[^@]*@127\.0\.0\.1[:/]/.test(process.env.DATABASE_URL ?? '')) {
  console.error('DATABASE_URL يجب أن يكون قاعدة مؤقتة على 127.0.0.1'); process.exit(1);
}
const { default: prisma } = await import('../server/lib/prisma.js');
const c = await import('../server/modules/tracking/tracking.controller.js');
const { pruneLocationPoints } = await import('../server/modules/tracking/retention.js');

const call = async (fn, id, body = {}) => {
  let status = 200, out;
  const res = { status(s) { status = s; return this; }, json(j) { out = j; } };
  await fn({ user: { id, role: 'scientific_rep' }, body, query: {} }, res);
  return { status, out };
};
const pos = { latitude: 33.3, longitude: 44.4, accuracy: 5 };
const tag = `t${Date.now()}`;
const rep = await prisma.user.create({ data: { username: `${tag}a`, passwordHash: 'x', role: 'scientific_rep' } });
const other = await prisma.user.create({ data: { username: `${tag}b`, passwordHash: 'x', role: 'scientific_rep' } });
const sr = await prisma.scientificRepresentative.create({ data: { name: tag, userId: rep.id } });
const points = () => prisma.repLocationPoint.count({ where: { scientificRepId: sr.id } });

assert.deepEqual((await call(c.getConsent, rep.id)).out, { success: true, required: true, consent: null }, 'لم يُسأل بعد');
assert.equal((await call(c.getConsent, other.id)).out.required, false, 'بلا سجل مندوب لا يُسأل');
assert.equal((await call(c.saveLocation, rep.id, pos)).status, 403, 'لا حفظ قبل القرار');
assert.equal((await call(c.setConsent, rep.id, { granted: 'yes' })).status, 400, 'قرار غير صريح مرفوض');
await call(c.setConsent, rep.id, { granted: false });
assert.equal((await call(c.saveLocation, rep.id, pos)).status, 403, 'الرفض يمنع الحفظ');
assert.equal(await points(), 0);
await call(c.setConsent, rep.id, { granted: true });
assert.ok((await prisma.user.findUnique({ where: { id: rep.id } })).locationConsentAt, 'تاريخ الموافقة محفوظ');
assert.equal((await call(c.saveLocation, rep.id, pos)).status, 200, 'الموافقة تسمح بالحفظ');
await prisma.repLocationPoint.create({ data: { ...pos, scientificRepId: sr.id, workDate: '2020-01-01', trackedAt: new Date(Date.now() - 91 * 86400_000) } });
await prisma.repLocationPoint.create({ data: { ...pos, scientificRepId: sr.id, workDate: '2020-01-01', trackedAt: new Date(Date.now() - 89 * 86400_000) } });
await pruneLocationPoints();
assert.equal(await points(), 2, 'تُحذف نقطة 91 يوماً وتبقى 89 واليوم');
await call(c.setConsent, rep.id, { granted: false });
assert.equal((await call(c.saveLocation, rep.id, pos)).status, 403, 'الإيقاف لاحقاً يمنع الحفظ فوراً');
console.log('✓ موافقة الموقع والحذف التلقائي');
process.exit(0);
