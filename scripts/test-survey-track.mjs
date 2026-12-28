// «مسار المندوب» من تسجيلات السيرفي — npm run test:survey-track
import assert from 'node:assert/strict';
import { parseDay, originalPlaces, dayPoints, groupStops, legsOf } from '../server/modules/rep-field-survey/survey-track.logic.js';
import { routeLegs } from '../server/lib/streetRoute.js';

const at = (hm, d = '2026-12-28') => new Date(`${d}T${hm}:00+03:00`);
const E = (id, hm, latitude, longitude, o = {}) => ({ id, kind: 'doctor', name: `ط${id}`, areaName: 'المنصور', latitude, longitude, accuracy: 10, createdAt: at(hm), ...o });
const day = parseDay('2026-12-28');
assert.equal(day.start.toISOString(), '2026-12-27T21:00:00.000Z');
assert.equal(parseDay('2026-02-31', at('01:00')).date, '2026-12-28');
assert.equal(parseDay("x'", at('01:00')).date, '2026-12-28');
const run = (entries, confirmations = [], moves = []) => groupStops(dayPoints({ entries: originalPlaces(entries, moves), confirmations, ...day }));

// الترتيب بالوقت، والقريب المتتالي وقفة واحدة، والرجوع وقفة جديدة
let s = run([E(3, '11:00', 33.32, 44.36), E(1, '09:00', 33.31, 44.36), E(2, '09:05', 33.3101, 44.36, { accuracy: 4 }), E(4, '12:00', 33.31005, 44.36)]);
assert.deepEqual(s.map(x => x.items.map(i => i.name)), [['ط1', 'ط2'], ['ط3'], ['ط4']]);
assert.equal(s[0].latitude, 33.3101);
assert.deepEqual([s[0].from, s[0].to], [at('09:00'), at('09:05')]);

// صيدلية أُنشئت من الطبيب لاحقاً (نفس الإحداثيات) لا ترجع المندوب إلى مكانه
s = run([E(1, '09:00', 33.31, 44.36), E(2, '10:00', 33.32, 44.36), E(3, '13:00', 33.31, 44.36, { kind: 'pharmacy' })]);
assert.deepEqual(s.map(x => x.items.length), [2, 1]);
assert.equal(run([E(1, '09:00', 33.31, 44.36, { createdAt: at('09:00', '2026-12-20') }), E(2, '10:00', 33.31, 44.36)]).length, 0);
// أيام أخرى لا تدخل
assert.equal(run([E(1, '23:59', 33.31, 44.36, { createdAt: at('23:59', '2026-12-27') }), E(2, '00:00', 33.33, 44.36)]).length, 1);

// التأكيد يدخل بموقع المؤكِّد؛ وبلا موقع لا يدخل
const C = (hm, latitude, longitude) => ({ kind: 'pharmacy', entryName: 'ص', areaName: 'المنصور', latitude, longitude, accuracy: 5, source: 'confirm', createdAt: at(hm) });
assert.deepEqual(run([E(1, '09:00', 33.31, 44.36)], [C('08:00', 33.33, 44.36), C('10:00', null, null)]).map(x => x.items[0].source), ['confirm', 'new']);

// موقع صُحّح لاحقاً: المسار يبقى على الأصل (أقدم تغيير)، وما أُنشئ من الموقع المصحَّح لا يُعد وقوفاً
const moves = [{ entryId: 1, at: at('15:00'), from: { latitude: 33.4, longitude: 44.4 } }, { entryId: 1, at: at('14:00'), from: { latitude: 33.31, longitude: 44.36 } }];
s = run([E(1, '09:00', 33.5, 44.5), E(2, '16:00', 33.5, 44.5, { kind: 'pharmacy' })], [], moves);
assert.deepEqual(s.map(x => x.latitude), [33.31]);

// الطريق: مشي للقصير وسيارة للبعيد، والفاشل خط مستقيم معلَّم
const legs = legsOf(run([E(1, '09:00', 33.31, 44.36), E(2, '10:00', 33.312, 44.36), E(3, '11:00', 33.35, 44.36), E(4, '12:00', 33.39, 44.36)]));
assert.deepEqual(legs.map(l => l.mode), ['foot', 'car', 'car']);
const calls = [];
const fake = async (url) => {
  calls.push(url);
  if (url.includes('/foot/')) return { ok: false, status: 503 };
  const n = url.split('?')[0].split(';').length - 1;
  return { ok: true, status: 200, json: async () => ({ code: 'Ok', routes: [{ legs: Array.from({ length: n }, () => ({ distance: 5000, steps: [{ geometry: { coordinates: [[44.36, 33.31], [44.37, 33.33]] } }, { geometry: { coordinates: [[44.37, 33.33], [44.37, 33.33]] } }] })) }] }) };
};
let r = await routeLegs(legs, fake);
assert.deepEqual(r.map(l => l.onStreet), [false, true, true]);
assert.deepEqual(r[1].path, [[33.31, 44.36], [33.33, 44.37]]);
assert.equal(calls.length, 2);
await routeLegs(legs.slice(1), fake);
assert.equal(calls.length, 2, 'المحسوب يُقرأ من الذاكرة');
assert.deepEqual(await routeLegs([], fake), []);
console.log('✓ survey track');
