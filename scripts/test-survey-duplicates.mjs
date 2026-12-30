// اختبار كشف الأسماء المتشابهة في «سيرفي المندوب» (src/lib/surveyDuplicates.ts) — بلا قاعدة بيانات.
// تشغيل: npm run test:survey-duplicates
import assert from 'node:assert/strict';
import { build } from 'esbuild';

const { outputFiles } = await build({ entryPoints: ['src/lib/surveyDuplicates.ts'], bundle: true, write: false, format: 'esm', platform: 'node' });
const { compareNames, findSurveyPairs, groupPairs } = await import(`data:text/javascript;base64,${Buffer.from(outputFiles[0].contents).toString('base64')}`);

// التحديث التلقائي: يوم بغداد يبدأ 21:00 UTC، والسجل الذي لم يتغيّر يبقى الكائن نفسه
{
  const fmt = await build({ entryPoints: ['src/lib/surveyFormat.ts'], bundle: true, write: false, format: 'esm', platform: 'node' });
  const { baghdadDay, reuseSame } = await import(`data:text/javascript;base64,${Buffer.from(fmt.outputFiles[0].contents).toString('base64')}`);
  assert.equal(baghdadDay('2026-12-27T21:00:00Z') - baghdadDay('2026-12-27T20:59:00Z'), 1);
  assert.equal(baghdadDay('2026-12-27T21:00:00Z'), baghdadDay('2026-12-28T20:59:00Z'));
  const prev = [{ id: 1, name: 'ا' }, { id: 2, name: 'ب' }];
  assert.equal(reuseSame(prev, structuredClone(prev)), prev);
  const next = reuseSame(prev, [{ id: 3, name: 'ج' }, { id: 1, name: 'ا' }, { id: 2, name: 'بب' }]);
  assert.equal(next[1], prev[0]);
  assert.equal(next[2].name, 'بب');
  assert.equal(reuseSame(prev, [{ id: 1, name: 'ا' }]).length, 1);
}

let seq = 0;
const LINKS = {
  'الدورة': { id: 1, name: 'الدورة', province: 'بغداد', parent: null }, 'الطعمة': { id: 2, name: 'الطعمة', province: 'بغداد', parent: 'الدورة' },
  'المنصور': { id: 3, name: 'المنصور', province: 'بغداد', parent: null }, 'العشار': { id: 4, name: 'العشار', province: 'البصرة', parent: null },
};
const entry = (kind, name, areaName = 'الدورة', x = {}) => ({ id: ++seq, kind, name, areaName, specialty: null, phone: null, latitude: 33.25, longitude: 44.4, nearPharmacies: [], pharmacyIds: [], ...x });
const D = (name, area, x) => entry('doctor', name, area, x), P = (name, area, x) => entry('pharmacy', name, area, x);
const pairs = async (...list) => (await findSurveyPairs(list, LINKS)).pairs;
const level = async (a, b) => (await pairs(a, b))[0]?.level ?? null;
const FAR = { latitude: 33.31, longitude: 44.35 }, KM = { latitude: 33.2635 };

// 1) يجب أن يظهر: فروق الكتابة الشائعة لنفس الاسم في المنطقة نفسها
const same = [
  ['doctor', 'د. احمد علي', 'أحمد علي'], ['doctor', 'الدكتورة الاء حبيب الصفار', 'آلاء حبيب الصفار'], ['doctor', 'عبد الله كريم', 'عبدالله كريم'],
  ['doctor', 'نور الدين محمد', 'نورالدين محمد'], ['doctor', 'ضياء حسن', 'ظياء حسن'], ['doctor', 'مصطفى كاظم', 'مصطفئ كاضم'], ['doctor', 'هبة الله سعد', 'هبه الله سعد'],
  ['doctor', 'لؤي قيس', 'لوي قيس'], ['doctor', 'عبد الرحمن ياسين', 'عبدالرحمان ياسين'], ['doctor', 'Ahmed Jassim', 'احمد جاسم'], ['doctor', 'Dr. Mustafa Hussein', 'مصطفى حسين'],
  ['doctor', 'احمد علي', 'احمد علي حسن الربيعي'], ['doctor', 'احمد علي الربيعي', 'احمد علي حسن'], ['doctor', 'علي حسن', 'علي حسين'], ['doctor', 'م. علي حسن', 'محمد علي حسن'],
  ['doctor', 'زينب عبد الامير', 'زينب عبدالأمير الموسوي'], ['doctor', 'رنا خالد', 'رنى خالد'], ['doctor', 'ذكرى فاضل', 'زكرى فاظل'], ['doctor', 'محمد', 'محمد جواد كاظم'],
  ['pharmacy', 'صيدلية النور', 'ص. نور'], ['pharmacy', 'سر الدواء', 'صيدلية سرالدواء'], ['pharmacy', 'صيدلية 60', 'ص ٦٠'], ['pharmacy', 'الشفاء الجديدة', 'صيدلية الشفاء'],
  ['pharmacy', 'Al Noor pharmacy', 'صيدلية النور'], ['pharmacy', 'شمس الحياة', 'شمس الحياه'], ['pharmacy', 'قمر الجامعة', 'الجامعة قمر'], ['pharmacy', 'ابن حيان', 'ابن حيّان'],
  ['pharmacy', 'الزهراء', 'الزهره'], ['pharmacy', 'بلسم', 'البلسم الشافي'], ['pharmacy', 'اسطنبول', 'اسطمبول'], ['pharmacy', 'دواء الحياة', 'الحياة'],
];
for (const [k, a, b] of same) assert.ok(await level(entry(k, a), entry(k, b)), `لم يظهر: ${a} / ${b} (${compareNames(k, a, b).toFixed(2)})`);

// 2) المتطابق فعلاً «شبه مؤكد»، وما يحتمل شخصين ليس كذلك
for (const [k, a, b] of [same[0], same[1], same[2], same[4], same[19], same[20], same[21]]) assert.equal(await level(entry(k, a), entry(k, b)), 'sure', `${a} / ${b}`);
for (const i of [11, 12, 13, 18]) assert.notEqual(await level(D(same[i][1]), D(same[i][2])), 'sure', same[i].join(' / '));
assert.notEqual(await level(D('احمد علي', 'الدورة', { specialty: 'اسنان' }), D('احمد علي', 'الدورة', { specialty: 'باطنية' })), 'sure');

assert.equal(await level(D('سعد كريم', 'الدورة', { specialty: 'اسنان' }), D('سعد كريم حسن', 'الدورة', { specialty: 'اسنان' })), 'likely', 'الاختصاص لا يجعل الاسم الناقص مؤكداً');

// 3) يجب ألا يظهر
for (const [k, a, b] of [
  ['doctor', 'احمد علي', 'احمد كاظم'], ['doctor', 'احمد علي حسن', 'حيدر سعد كريم'], ['doctor', 'زينب محمد', 'علي محمد'], ['doctor', 'سارة كريم', 'حيدر كريم'],
  ['pharmacy', 'النور 1', 'النور 2'], ['pharmacy', 'الشفاء', 'الرازي'], ['pharmacy', 'سر الدواء', 'سر الحياة'], ['pharmacy', 'الكوثر', 'المنار'],
]) assert.equal(await level(entry(k, a), entry(k, b)), null, `ظهر خطأً: ${a} / ${b} (${compareNames(k, a, b).toFixed(2)})`);
assert.equal((await pairs(D('النور'), P('النور'))).length, 0, 'طبيب وصيدلية لا يُقارنان');

// 4) المنطقة والموقع والقرائن
assert.equal(await level(P('النور'), P('النور', 'المنصور', FAR)), null, 'اسم مفرد شائع في منطقة بعيدة صيدلية أخرى');
assert.ok(await level(P('النور'), P('النور', 'المنصور', { latitude: 33.251 })), 'الموقع متقارب والمنطقة مكتوبة مختلفة');
assert.ok(await level(D('احمد علي حسن'), D('احمد علي حسن', 'المنصور', FAR)), 'الطبيب نفسه في منطقتين');
assert.ok(await level(D('احمد علي'), D('احمد علي', 'المنصور', FAR)));
assert.equal(await level(D('احمد علي'), D('احمد علي', 'العشار', FAR)), null);
assert.equal(await level(P('النور'), P('النور', 'الطعمة')), 'sure', 'المنطقة الرئيسية وفرعيتها');
assert.equal(await level(P('النور'), P('النور', 'الدورة', KM)), 'likely', 'بينهما أكثر من كيلومتر');
assert.ok(await level(P('الكوثر', 'الدورة', { phone: '07701234567' }), P('المنار', 'المنصور', { phone: '+964 770 123 4567', ...FAR })), 'الهاتف نفسه');
assert.equal((await pairs(P('النور'), P('النور', 'الدورة', { latitude: 33.2502 })))[0].meters, 22);
const clinic = { specialty: 'باطنية', nearPharmacies: ['صيدلية الشفاء'] };
assert.ok(await level(D('احمد علي', 'الدورة', clinic), D('احمد الربيعي', 'الدورة', { ...clinic, nearPharmacies: ['الشفاء'] })));

// 4ب) البعيد أو المختلف المنطقة اسمان مختلفان تلقائياً، إلا بدليل قوي
{
  const apart = async (a, b) => { const p = (await pairs(a, b))[0]; assert.ok(p, `${a.name} / ${b.name}`); return p.apart; };
  const M500 = { latitude: 33.2545 }, M50 = { latitude: 33.2504 };
  assert.equal(await apart(P('النور'), P('النور', 'الدورة', KM)), true, 'أكثر من كيلومتر');
  assert.equal(await apart(P('النور'), P('النور', 'الدورة', M500)), false, 'قريب في المنطقة نفسها');
  assert.equal(await apart(P('النور'), P('النور', 'المنصور', M500)), true, 'منطقتان مختلفتان');
  assert.equal(await apart(P('النور'), P('النور', 'الطعمة', M500)), false, 'المنطقة الرئيسية وفرعيتها');
  assert.equal(await apart(P('النور'), P('النور', 'المنصور', M50)), false, 'المكان نفسه');
  assert.equal(await apart(P('النور', 'الدورة', { phone: '07701234567' }), P('النور', 'المنصور', { phone: '07701234567', ...FAR })), false, 'الهاتف نفسه');
  assert.equal(await apart(D('احمد حبيب سيف'), D('احمد حبيب سيف', 'المنصور', FAR)), false, 'الاسم الثلاثي نفسه');
  assert.equal(await apart(D('احمد علي'), D('احمد علي', 'المنصور', FAR)), true);
}

// 5) البطاقات: لا يضيع زوج، ولا تُجمع أسماء لا تتشابه، والأضعف لا يكون في core
{
  const list = [D('احمد علي'), D('أحمد علي'), D('د احمد علي'), D('احمد علي حسن'), D('احمد علي كاظم'), D('سعد كريم'), D('سعد كرم'), D('رائد')];
  const ps = await pairs(...list), kind = new Map(list.map(e => [e.id, e.kind]));
  const groups = groupPairs(ps, id => kind.get(id));
  const inCards = new Set(groups.flatMap(g => g.pairs.map(p => `${p.a}|${p.b}`)));
  assert.equal(inCards.size, ps.length);
  assert.deepEqual([...groups[0].core].sort((a, b) => a - b), list.slice(0, 3).map(e => e.id));
  for (const g of groups) assert.equal(g.pairs.length, (g.ids.length * (g.ids.length - 1)) / 2);
  // التجاهل: حذف الأزواج يُخفي البطاقة ولا يُظهر غيرها
  assert.equal(groupPairs(ps.filter(p => !groups[0].pairs.includes(p)), id => kind.get(id)).some(g => g.key === groups[0].key), false);
}

// 6) التغطية والسرعة على سيرفي كبير: كل اسم مكرر بخطأ إملائي مزروع يجب أن يظهر
{
  const FIRST = 'احمد محمد علي حسين حسن كرار حيدر مصطفى زينب فاطمة نور سارة مريم عمر يوسف ابراهيم خالد وليد سعد ضياء رضا ظافر طارق قاسم جاسم كاظم هادي مهدي سجاد باقر'.split(' ');
  const LAST = 'الربيعي الجبوري الدليمي الموسوي الكعبي اللامي الساعدي العبيدي الزبيدي الخفاجي التميمي الشمري الطائي العزاوي القيسي الصفار النعيمي الحسني'.split(' ');
  let s = 7; const rnd = n => { s = (s + 0x6d2b79f5) | 0; let t = Math.imul(s ^ (s >>> 15), 1 | s); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) % n; }, pick = l => l[rnd(l.length)];
  const typo = w => { const k = rnd(5); return k === 0 ? w.replace('ض', 'ظ').replace('ة', 'ه').replace('ى', 'ا') : k === 1 ? w.replace(/^ال/, '') : k === 2 ? `د. ${w}` : k === 3 && w.length > 5 ? w.slice(0, 3) + w.slice(4) : w.replace('ا', 'أ'); };
  const list = [], planted = [];
  for (let i = 0; i < 6000; i++) {
    const area = `منطقة ${rnd(90)}`, at = { latitude: 33 + rnd(400) / 1000, longitude: 44 + rnd(400) / 1000 };
    const name = `${pick(FIRST)} ${pick(FIRST)} ${pick(LAST)}`;
    const e = D(name, area, at); list.push(e);
    if (i % 6 === 0) { const w = name.split(' '); const t = rnd(3); w[t] = typo(w[t]); const c = D(w.join(' '), area, at); list.push(c); planted.push(`${e.id}|${c.id}`); }
  }
  const t = Date.now(), none = {}, scan = await findSurveyPairs(list, none), ps = scan.pairs, t1 = Date.now(), gs = groupPairs(ps, () => 'doctor'), t2 = Date.now();
  const found = new Set(ps.map(p => `${p.a}|${p.b}`)), miss = planted.filter(k => !found.has(k));
  const byLevel = ps.reduce((o, p) => ({ ...o, [p.level]: (o[p.level] ?? 0) + 1 }), {});
  console.log(`  ${list.length} اسماً: ${ps.length} زوجاً ${JSON.stringify(byLevel)} في ${gs.length} بطاقة — مقارنة ${t1 - t}ms، تجميع ${t2 - t1}ms، مزروع ${planted.length} فُقد ${miss.length}`);
  const nm = new Map(list.map(e => [e.id, e.name]));
  if (process.env.SHOW) for (const l of ['sure', 'likely', 'weak']) { const x = ps.filter(p => p.level === l); for (let i = 0; i < 14; i++) { const p = x[Math.floor(i * x.length / 14)]; if (p) console.log(l, p.score.toFixed(2), nm.get(p.a), '/', nm.get(p.b), p.areaDiffers ? '(منطقة أخرى)' : ''); } }
  assert.equal(miss.length, 0, miss.slice(0, 5).map(k => k.split('|').map(i => nm.get(+i)).join(' / ')).join('، '));
  assert.ok(t2 - t < 15000);
  // بعد دمج أو تعديل: الحساب الجزئي يساوي الحساب الكامل
  const [x, y] = planted[0].split('|').map(Number);
  const next = list.filter(e => e.id !== y).map(e => (e.id === x ? { ...e, name: list[50].name, areaName: list[50].areaName } : e));
  const t3 = Date.now(), part = await findSurveyPairs(next, none, { prev: scan }), t4 = Date.now();
  const full = await findSurveyPairs(next.map(e => ({ ...e })), none);
  const ids = r => r.pairs.map(p => `${p.a}|${p.b}|${p.score.toFixed(6)}`).sort();
  assert.deepEqual(ids(part), ids(full));
  console.log(`  بعد تعديل اسم وحذف آخر: ${t4 - t3}ms`);
}
console.log('✓ survey-duplicates');
