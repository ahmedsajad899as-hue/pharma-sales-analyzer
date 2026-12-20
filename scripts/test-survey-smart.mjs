// اختبار «إلغاء التكرار الذكي»: الأحدث يُعتمد، الاقتراحات، قراءة رد الذكاء — بلا قاعدة بيانات ولا شبكة.
// تشغيل: npm run test:survey-smart
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { borrowedPlaces, datesFromLogs, noteParts, phonesOf, resolveLatest, withOtherPhones } from '../server/modules/rep-field-survey/survey-latest.js';
import { buildJudgePrompt, readNotes, readVerdicts } from '../server/modules/rep-field-survey/survey-smart-ai.js';

const bundle = async (stdin) => {
  const { outputFiles } = await build({ stdin: { contents: stdin, resolveDir: 'src/lib', loader: 'ts' }, bundle: true, write: false, format: 'esm', platform: 'node' });
  return import(`data:text/javascript;base64,${Buffer.from(outputFiles[0].contents).toString('base64')}`);
};
const { findSurveyPairs, pairId, smartCards, combine } = await bundle("export * from './surveyDuplicates'; export * from './surveySmartPlan';");

let seq = 0;
const row = (name, day, x = {}) => ({ id: ++seq, kind: 'pharmacy', userId: seq, name, areaName: 'الدورة', specialty: null, className: null, phone: null, photoUrl: null, notes: null, closedReason: null, latitude: 33.25, longitude: 44.4, accuracy: 10,
  nearPharmacies: [], pharmacyIds: [], createdAt: new Date(Date.UTC(2026, 11, day)), fieldDates: null, ...x });

// 1) الأحدث: موقع وهاتف، والملاحظات كلها، ولا يضيع رقم
{
  const a = row('فاطمه ياسين', 1, { notes: 'الصيدلاني من 4 الى 9', phone: '07701111111', latitude: 33.1 });
  const b = row('فاطمة ياسين عبد', 10, { notes: 'مغلق الجمعة', phone: '0780 222 2222', latitude: 33.2, areaName: 'ابو غريب السوق' });
  const l = resolveLatest([a, b]);
  assert.equal(l.name, 'فاطمة ياسين عبد'); assert.equal(l.place.id, b.id); assert.equal(l.areaName, 'ابو غريب السوق'); assert.equal(l.phone, b.phone);
  assert.equal(l.notes, 'مغلق الجمعة · الصيدلاني من 4 الى 9 · هاتف آخر: 07701111111');
  // القديم صُحّح موقعه بعد إنشاء الجديد: يُعتمد، والهاتف يبقى الأحدث
  const c = { ...a, fieldDates: { location: '2026-12-15T00:00:00.000Z' } };
  assert.equal(resolveLatest([c, b]).place.id, a.id); assert.equal(resolveLatest([c, b]).phone, b.phone);
  assert.equal(resolveLatest([c, b]).fieldDates.location, '2026-12-15T00:00:00.000Z');
  // الأحدث بلا هاتف لا يمحو الموجود
  assert.equal(resolveLatest([a, { ...b, phone: null, notes: null }]).phone, a.phone);
  assert.equal(resolveLatest([a, { ...b, phone: null, notes: null }]).notes, 'الصيدلاني من 4 الى 9');
  // المنطقة الأدق
  const links = { 'الدورة': { name: 'الدورة', parent: null }, 'الطعمة': { name: 'الطعمة', parent: 'الدورة' } };
  assert.equal(resolveLatest([row('النور', 1, { areaName: 'الطعمة' }), row('النور', 5)], { links }).areaName, 'الطعمة');
}
assert.deepEqual(noteParts([row('x', 1, { notes: 'دوام مسائي' }), row('x', 2, { notes: 'دوام مسائى · قرب الجامع' })]).map(p => p.text), ['دوام مسائى', 'قرب الجامع']);
assert.equal(phonesOf([row('x', 1, { phone: '07701234567' }), row('x', 2, { phone: '+9647701234567' })]).length, 1);
assert.equal(withOtherPhones('اتصل 0770 123 4567', ['0780', '07701234567']), 'اتصل 0770 123 4567', 'الرقم المكتوب في الملاحظات لا يتكرر');
assert.ok(withOtherPhones('م'.repeat(1000), ['07801111111', '07701234567']).endsWith('07701234567')); assert.ok(withOtherPhones('م'.repeat(1000), ['07801111111', '07701234567']).length <= 1000);

// 2) صيدلية كُتبت مع طبيب أخذت موقعه: لا تغلب موقعاً سُجّل عندها
{
  const real = row('النور', 1, { latitude: 33.1 }), doctor = row('علي', 5, { kind: 'doctor', userId: 99, latitude: 33.3 }), auto = row('النور', 5, { userId: 99, latitude: 33.3 });
  const borrowed = borrowedPlaces([real, auto], [doctor]);
  assert.deepEqual([...borrowed], [auto.id]);
  assert.equal(resolveLatest([real, auto], { borrowed }).place.id, real.id);
  assert.equal(resolveLatest([auto], { borrowed }).place.id, auto.id);
}

// 3) تواريخ السجل القديم
{
  const at = (d) => new Date(Date.UTC(2026, 11, d));
  const m = datesFromLogs([
    { entryId: 1, source: 'edit', changes: { location: {}, phone: {} }, reviewStatus: 'approved', createdAt: at(3) }, { entryId: 1, source: 'edit', changes: { location: {} }, reviewStatus: 'reverted', createdAt: at(9) },
    { entryId: 2, source: 'confirm', distanceM: 40, reviewStatus: 'none', createdAt: at(4) }, { entryId: 3, source: 'confirm', distanceM: 900, reviewStatus: 'none', createdAt: at(4) },
  ]);
  assert.equal(m.get(1).location, at(3).toISOString()); assert.ok(m.get(1).phone); assert.ok(m.get(2).location); assert.equal(m.has(3), false);
}

// 4) ما يُقترح بلا ذكاء
const iso = (r) => ({ ...r, createdAt: r.createdAt.toISOString() });
const safe = async (a, b) => (await findSurveyPairs([iso(a), iso(b)], {})).pairs[0]?.safe ?? false;
const P = (n, x) => row(n, 1, x), D = (n, x) => row(n, 1, { kind: 'doctor', ...x });
const M = (m) => ({ latitude: 33.25 + m / 111195 });
assert.equal(await safe(P('فاطمة ياسين عبد', { areaName: 'ابو غريب السوق' }), P('فاطمه ياسين عبد', { areaName: 'ابو غريب شارع الزيتون', ...M(9) })), true, 'مثال الصورة');
for (const [why, a, b] of [
  ['اسم مفرد بعيد', P('النور'), P('النور', M(400))], ['اسم ناقص', P('فاطمة ياسين عبد'), P('فاطمه ياسين', M(5))], ['علي/علا', D('علي حسن', { specialty: 'باطنية' }), D('علا حسن', { specialty: 'باطنية' })],
  ['حسن/حسين', D('علي حسن'), D('علي حسين')], ['اختصاصان', D('احمد علي حسن', { specialty: 'اسنان' }), D('احمد علي حسن', { specialty: 'باطنية' })], ['ثنائي بلا دليل', D('احمد علي'), D('احمد علي', M(700))],
  ['مغلق ومفتوح', P('النور', { closedReason: 'مغلق' }), P('النور')], ['المندوب نفسه بمكانين', P('شمس الحياة', { userId: 5 }), P('شمس الحياة', { userId: 5, ...M(300) })], ['فرعان برقمين', P('النور 1'), P('النور 2')],
  ['طبيب باسم واحد', D('احمد', { specialty: 'اسنان' }), D('احمد', { specialty: 'اسنان' })],
]) assert.equal(await safe(a, b), false, why);
for (const [why, a, b] of [
  ['مسافات وهمزات', D('عبد الله أحمد كريم'), D('عبدالله احمد كريم', M(900))], ['الاختصاص والمنطقة', D('د. سعد كريم', { specialty: 'اسنان' }), D('سعد كريم', { specialty: 'اسنان', ...M(800) })],
  ['صيدلية مشتركة', D('سعد كريم', { nearPharmacies: ['النور'] }), D('سعد كريم', { nearPharmacies: ['صيدلية النور'], ...M(800) })], ['قريبة', P('ص. النور'), P('صيدلية نور', M(120))],
]) assert.equal(await safe(a, b), true, why);

// طلب المستخدم 2026-12-20: الاسم الرباعي نفسه، واختصاصان متقاربان، ومنطقتان متجاورتان
{
  const N = 'احمد حبيب سيف الله', U = 'جراحة المسالك البولية', I = 'عقم وأطفال أنابيب';
  assert.equal(await safe(D(N, { specialty: I, areaName: 'ساحه الواثق' }), D(N, { specialty: U, areaName: 'كرادة داخل', ...M(900) })), true);
  const one = async (a, b) => { const l = [a, b].map(iso), { pairs } = await findSurveyPairs(l, {}), c = smartCards(pairs, () => l[0].kind); return combine(c.sure, c.ask, new Map(), new Set(), c.named, () => l[0].kind).proposals.map(p => [p.by, p.on]); };
  assert.deepEqual(await one(D(N, { specialty: I, areaName: 'أ' }), D(N, { specialty: 'عيون', areaName: 'ب', ...M(9000) })), [['name', false]], 'الاسم الكامل نفسه يظهر دائماً بلا تحديد');
  assert.deepEqual(await one(P('شمس الحياة', { closedReason: 'مغلق' }), P('شمس الحياة')), [['name', false]]);
  assert.deepEqual(await one(D('علي حسن', { specialty: 'عيون' }), D('علا حسن', { specialty: 'عيون' })), []);
  assert.equal(await safe(D('احمد علي', { specialty: U }), D('احمد علي', { specialty: I, areaName: 'ب', ...M(900) })), false, 'الثنائي الشائع في منطقتين ليس مؤكداً');
}

// 5) جمع المؤكد مع حكم الذكاء
{
  const [a, b, c, d, e] = [P('شمس الحياة'), P('شمس الحياه', M(20)), P('شمس الحياة الجديدة', M(30)), D('رنا خالد'), D('رنى خالد كريم')].map(iso);
  const all = [a, b, c, d, e], kinds = new Map(all.map(x => [x.id, x.kind])), { pairs } = await findSurveyPairs(all, {});
  const { sure, ask } = smartCards(pairs, id => kinds.get(id));
  assert.deepEqual(sure.map(s => [...s.ids].sort()), [[a.id, b.id]]);
  const big = ask.find(x => x.ids.includes(c.id)), doc = ask.find(x => x.kind === 'doctor');
  assert.ok(big && doc);
  const say = (confidence, off = new Set()) => combine(sure, ask, new Map([[big.key, { ids: big.ids, sets: [[a.id, c.id]], confidence }], [doc.key, { ids: doc.ids, sets: [], confidence: 97 }]]), off);
  assert.deepEqual(say(95).proposals.map(p => [p.by, p.on, p.ids.length]), [['ai', true, 3]], 'الذكاء الواثق يوسّع المؤكد');
  assert.deepEqual(say(70).proposals.map(p => [p.by, p.ids.length]), [['sure', 2]], 'وغير الواثق لا يمسه');
  assert.deepEqual(say(95, new Set([pairId(b.id, c.id)])).proposals.map(p => p.ids.length), [2], 'ولا يجمع ما فرّقه المستخدم');
  assert.ok(say(95).denied.some(([x, y]) => pairId(x, y) === pairId(d.id, e.id)), 'ما نفاه الذكاء');
  assert.ok(!say(95).denied.some(([x, y]) => pairId(x, y) === pairId(b.id, c.id)), 'ما اجتمع في اقتراح لا يُنفى');
  assert.deepEqual(combine([], ask, new Map([[doc.key, { ids: doc.ids, sets: [[d.id, e.id]], confidence: 75 }]]), new Set()).proposals.map(p => p.on), [false], 'غير الواثق يُعرض بلا تحديد');
}

// 6) رد الذكاء
{
  const cards = [{ rows: [P('أ'), P('ب'), P('ج')], links: {}, doctorsOf: new Map() }, { rows: [P('د'), P('ه')], links: {}, doctorsOf: new Map() }];
  assert.match(buildJudgePrompt(cards), /"card":2/);
  const ids = cards[0].rows.map(r => r.id);
  const v = readVerdicts('```json\n[{"card":1,"same":[[1,3]],"confidence":92,"name":"ج","why":"x"},{"card":2,"same":[1,2],"confidence":80,"name":"مخترع"}]\n```', cards);
  assert.deepEqual(v[0].sets, [[ids[0], ids[2]]]); assert.equal(v[0].name, 'ج'); assert.equal(v[1].sets.length, 1); assert.equal(v[1].name, null);
  for (const bad of ['كلام', '[{"card":1,"same":[[1,9]],"confidence":90}]', '[{"card":1,"same":[[1,2],[2,3]],"confidence":90}]', '[{"card":1,"same":[[1,2]]}]']) assert.equal(readVerdicts(bad, cards)[0], null, bad);
  const parts = [[{ text: 'الصيدلاني من ٤ الى ٩', at: 0 }, { text: 'هاتف 07701234567', at: 0 }]];
  assert.ok(readNotes('[{"card":1,"notes":"الصيدلاني من 4 الى 9 · 07701234567"}]', parts)[0]);
  assert.equal(readNotes('[{"card":1,"notes":"الصيدلاني من 4 الى 10 · 07701234567"}]', parts)[0], null, 'رقم مخترع');
  assert.equal(readNotes('[{"card":1,"notes":"الصيدلاني من 4 الى 9"}]', parts)[0], null, 'هاتف ساقط');
}
console.log('✓ survey-smart');
