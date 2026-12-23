// اختبار مطابقة «قاعدة الزبائن» (server/lib/clientMatch.js) — بلا قاعدة بيانات.
// تشغيل: npm run test:client-registry
import assert from 'node:assert/strict';
import {
  buildClientIndex, findDuplicatePairs, looksLikeHospital, nameScore, planSeed, resolveClient, suggestClients,
} from '../server/lib/clientMatch.js';
import { buildDoctorIndex, findDoctorDuplicates, planDoctors } from '../server/lib/doctorRegistryMatch.js';
import { normalizeAreaName } from '../server/lib/itemResolver.js';

const AREAS = { 'الحارثية': 'بغداد', 'المنصور': 'بغداد', 'الدورة': 'بغداد', 'الطعمة': 'بغداد', 'الزبير': 'البصرة' };
const PARENT = { 'الطعمة': 'الدورة' };
const refOf = (name, province = null) => {
  const n = String(name ?? '').trim();
  if (!n) return { key: '', parentKey: '', province, vague: true };
  const key = normalizeAreaName(n);
  if (n === 'بغداد' || n === 'البصرة') return { key, parentKey: '', province: n, vague: true };
  const a = Object.keys(AREAS).find(x => normalizeAreaName(x) === key);
  return { key, parentKey: a && PARENT[a] ? normalizeAreaName(PARENT[a]) : '', province: a ? AREAS[a] : null, vague: false };
};
const client = (id, name, areaName, extra = {}) => ({ id, name, areaName, mergedIntoId: null, notSameIds: [], ...extra });
const idOf = (r) => (r.status === 'linked' ? r.client.id : r.status);

const clients = [
  client(1, 'صيدلية سر الدواء', 'الحارثية'),
  client(2, 'النور', 'الحارثية'), client(3, 'النور', 'المنصور'),
  client(4, 'قمر الجامعة', 'الدورة'),
  client(5, 'سر الدوا', 'الحارثية', { mergedIntoId: 1 }),
  client(6, 'الشفاء', 'الزبير'), client(7, 'ابن حيان', 'الدورة'), client(8, 'علي حسن', 'الدورة'),
];
const index = buildClientIndex(clients, [
  { rawName: 'سر الدواء الجديدة', areaName: 'الحارثية', clientId: 1 },
  { rawName: 'نقدي', areaName: 'بغداد', clientId: null },
], refOf);
const find = (n, a) => idOf(resolveClient(index, n, refOf(a)));

// 1) الصيغ المختلفة لنفس الاسم في نفس المنطقة = زبون واحد
for (const n of ['سر الدواء', 'ص. سر الدواء', 'صيدليه سر الدواء', 'ص/سر الدواء']) assert.equal(find(n, 'حارثيه'), 1, n);
// 2) نفس الاسم في منطقتين = زبونان، ومنطقة ثالثة لا تُخمَّن
assert.equal(find('صيدلية النور', 'الحارثية'), 2);
assert.equal(find('صيدلية النور', 'المنصور'), 3);
assert.equal(find('صيدلية النور', 'الدورة'), 'unknown');
assert.equal(find('صيدلية النور', 'بغداد'), 'unknown', '«بغداد» لا تحدد أي نور');
// 3) المنطقة الفرعية ورئيسيتها
assert.equal(find('قمر الجامعه', 'الطعمة'), 4);
assert.equal(idOf(resolveClient(buildClientIndex([client(1, 'النور', 'الدورة')], [], refOf), 'النور', refOf('الطعمة'))), 1, 'الاسم لا يتكرر في المحافظة (23-12)');
// 4) الاسم المدموج والاسم المحفوظ والمُستثنى
assert.equal(find('سر الدوا', 'الحارثية'), 1);
assert.equal(find('سر الدواء الجديدة', 'الحارثية'), 1);
assert.equal(find('نقدي', 'بغداد'), 'ignored');
// 5) اسم عام لا هوية له
assert.equal(find('الصيدلية', 'الحارثية'), 'unknown');

// 6) الاقتراحات: المسافات وحدها مؤكدة، وفرق حرف يحتاج قراراً؛ منطقة أخرى اقتراح فقط؛ محافظة أخرى لا تُقترح
const typo = suggestClients(index, 'قمر الجامعا', refOf('الدورة'));
assert.equal(typo[0].id, 4); assert.equal(typo[0].sure, false);
assert.deepEqual(suggestClients(index, 'ابنحيان', refOf('الدورة')).map(x => [x.id, x.sure]), [[7, true]]);
assert.equal(suggestClients(index, 'علي حسين', refOf('الدورة'))[0].sure, false, 'شخصان مختلفان');
const vague = suggestClients(index, 'قمر الجامعة', refOf('بغداد'));
assert.equal(vague[0].id, 4); assert.equal(vague[0].sure, false, 'مصدر بلا منطقة لا يُربط وحده');
const twoNoor = suggestClients(index, 'النور', refOf('بغداد'));
assert.equal(twoNoor.length, 2); assert.ok(twoNoor.every(s => !s.sure), 'اسم في منطقتين لا يُقبل جماعياً');
assert.ok(suggestClients(index, 'الشفاء', refOf('الحارثية')).every(s => s.id !== 6));
assert.equal(suggestClients(index, 'قمر الجامعة', refOf('المنصور'))[0]?.sure, false);
assert.equal(nameScore('نور 1', 'نور 2'), 0);

// 7) البذر: صف السيرفي وسجل المندوب لنفس الصيدلية سجل واحد، والموجود يُربط ولا يتكرر
const seedIndex = buildClientIndex(clients, [], refOf);
const plan = planSeed(seedIndex, [
  { source: 'survey', refId: 10, name: 'صيدلية الرحمة', areaName: 'المنصور' },
  { source: 'field', refId: 20, name: 'الرحمه', areaName: 'منصور' },
  { source: 'field', refId: 21, name: 'ص سر الدواء', areaName: 'الحارثية' },
  { source: 'survey', refId: 11, name: 'بلا منطقة', areaName: null },
  { source: 'survey', refId: 12, name: 'بلا منطقه', areaName: '' },
  { source: 'survey', refId: 13, name: 'صيدلية', areaName: 'المنصور' },
], refOf);
assert.deepEqual(plan.links, [{ source: 'field', refId: 21, clientId: 1 }]);
assert.deepEqual(plan.creates.map(c => c.refs.map(r => r.refId)), [[10, 20], [11, 12]]);

// 8) التكرار: متشابهان في نفس المنطقة، لا متباعدان، ولا من قيل إنهما مختلفان
const dup = [client(1, 'ابن سينا', 'المنصور'), client(2, 'ابن سيناء', 'المنصور'), client(3, 'ابن سينا', 'الحارثية'), client(4, 'بابل', 'المنصور')];
const pairs = async (list, distance) => (await findDuplicatePairs(buildClientIndex(list, [], refOf), list, refOf, { distance })).map(p => [p.a, p.b].sort().join('-'));
assert.deepEqual(await pairs(dup), ['1-2']);
const near = [client(1, 'زهرة بغداد', 'المنصور'), client(2, 'زهراء بغداد', 'المنصور')];
assert.deepEqual([await pairs(near), await pairs(near, () => 5000)], [['1-2'], []], 'اسمان متشابهان بموقعين متباعدين = صيدليتان');
assert.deepEqual((await pairs(dup, (a, b) => (a.id + b.id === 4 ? 40 : null))).sort(), ['1-2', '1-3'], 'نفس الاسم بموقعين متقاربين');
assert.deepEqual(await pairs([{ ...dup[0], notSameIds: [2] }, dup[1]]), []);

assert.ok(looksLikeHospital('مستشفى اليرموك') && !looksLikeHospital('صيدلية المركزية'));
// 9) قرار المكتب يخصه وحده، والقرار العام لكل المكاتب، والمحذوف مُتجاهَل لا مجهول
const scoped = buildClientIndex([...clients, client(9, 'المحذوفة', 'المنصور', { status: 'removed' })], [
  { rawName: 'النور', areaName: 'بغداد', clientId: 2, officeId: 1 },
  { rawName: 'النور', areaName: 'بغداد', clientId: 3, officeId: 2 },
  { rawName: 'صاحبنا', areaName: 'الدورة', clientId: 4, officeId: 0 },
  { rawName: 'صاحبنا', areaName: 'الدورة', clientId: null, officeId: 2 },
], refOf);
const at = (n, a, office) => idOf(resolveClient(scoped, n, refOf(a), office));
assert.deepEqual([at('النور', 'بغداد', 1), at('النور', 'بغداد', 2), at('النور', 'بغداد', 3)], [2, 3, 'unknown']);
assert.deepEqual([at('صاحبنا', 'الدورة', 1), at('صاحبنا', 'الدورة', 2)], [4, 'ignored']);
assert.equal(at('المحذوفة', 'المنصور'), 'ignored');

// 10) المؤكد في التكرار: هاتف أو موقع واحد؛ ومحافظتان مختلفتان لا تُقترحان
const pairOf = async (list, opt) => findDuplicatePairs(buildClientIndex(list, [], refOf), list, refOf, opt);
assert.equal((await pairOf(near))[0].sure, false);
assert.equal((await pairOf(near, { phonesOf: () => ['1'] }))[0].sure, true);
assert.equal((await pairOf(near, { distance: () => 20 }))[0].sure, false);
assert.equal((await pairOf([client(1, 'زهرة بغداد', 'المنصور'), client(2, 'زهراء بغداد', 'الحارثية')], { phonesOf: () => ['1'] })).length, 1, 'هاتف واحد ومنطقتان');
assert.equal((await pairOf([client(1, 'ابن سينا', 'المنصور'), client(2, 'ابن سينا', 'الزبير')], { phonesOf: () => ['1'] })).length, 0);

// 11) الأطباء: الاسم + المنطقة أو الصيدلية + اختصاص لا يتعارض
const doc = (refId, name, specialty, areaName, cl = []) => ({ source: 'survey', refId, name, specialty, areaName, ref: refOf(areaName), clients: cl });
const dp = planDoctors(buildDoctorIndex([]), [
  doc(1, 'د. احمد علي', 'باطنية', 'المنصور'), doc(2, 'أحمد علي', null, 'منصور'), doc(3, 'احمد علي', 'اسنان', 'المنصور'),
  doc(4, 'احمد علي', 'باطنية', 'الزبير'), doc(5, 'منى كريم', 'جلدية', 'الدورة', [7]), doc(6, 'د منى كريم', 'جلدية', 'المنصور', [7]), doc(7, 'د.', null, 'الدورة'),
]);
assert.deepEqual(dp.creates.map(c => c.refs.map(r => r.refId)), [[1, 2], [3], [4], [5, 6]]);
const view = (id, name, specialty, clientIds) => ({ id, name, specialty, ref: refOf('المنصور'), clientIds, notSameIds: [] });
const dd = findDoctorDuplicates([view(1, 'اياد داود سلمان', 'جلدية', [1]), view(2, 'اياد داوود سلمان', 'جلدية', [1]), view(3, 'احمد علي', 'اسنان', []), view(4, 'احمد علي', 'باطنية', [])]);
assert.deepEqual(dd.map(p => [p.a, p.b, p.sure, p.clash]), [[1, 2, true, false], [3, 4, false, true]]);

console.log('test-client-registry: OK');

// «بلوك» حالة قديمة لا جزء من الاسم (23-12-2026)
{
  const { stripStatusWords, clientNameKey } = await import('../server/lib/clientMatch.js');
  const cases = {
    'سالي رعد/بلوك': 'سالي رعد',
    'سما زمزم/بلوك': 'سما زمزم',
    'شاطئ الرمال / بلوك': 'شاطئ الرمال',
    'الحل الافضل /بلوك': 'الحل الافضل',
    'محمد عبدالله حميد/قمة الدوره سابقا/بلوك': 'محمد عبدالله حميد / قمة الدوره سابقا',
    'بلوك - النور': 'النور',
    'النور (بلوك)': 'النور',
    'النور بلوك': 'النور',
    'غصن البلوط': 'غصن البلوط',
    'بلو': 'بلو',
    'مبلوك': 'مبلوك',
  };
  for (const [from, to] of Object.entries(cases)) assert.equal(stripStatusWords(from), to, from);
  assert.equal(clientNameKey('سالي رعد/بلوك'), clientNameKey('صيدلية سالي رعد'));
  const idx = buildClientIndex([client(50, 'سالي رعد', 'الدورة')], [], refOf);
  assert.equal(idOf(resolveClient(idx, 'سالي رعد/بلوك', refOf('الدورة'))), 50);
}
console.log('status word ok');

// اسم الصيدلية لا يتكرر داخل المحافظة (23-12-2026)
{
  const { planProvinceMerges, clientNameKey } = await import('../server/lib/clientMatch.js');
  const one = buildClientIndex([client(60, 'اهل بغداد', 'الحارثية'), client(61, 'الشفاء', 'الزبير')], [], refOf);
  assert.equal(idOf(resolveClient(one, 'ص. اهل بغداد', refOf('المنصور'))), 60, 'منطقة أخرى في بغداد');
  assert.equal(idOf(resolveClient(one, 'اهل بغداد', refOf('بغداد'))), 60, 'المحافظة وحدها');
  assert.equal(idOf(resolveClient(one, 'الشفاء', refOf('الحارثية'))), 'unknown', 'محافظة أخرى لا تُربط');
  const it = (id, name, province, score = 0, extra = {}) => ({ id, key: clientNameKey(name), province, kind: 'pharmacy', score, ...extra });
  const pairs = planProvinceMerges([
    it(1, 'اهل بغداد', 'بغداد', 10), it(2, 'ص اهل بغداد', 'بغداد', 140), it(3, 'اهل بغداد', null, 0), // بلا محافظة: ينضم
    it(4, 'النور', 'بغداد'), it(5, 'النور', 'البصرة'), it(6, 'النور', null),                            // محافظتان: المجهول يبقى
    it(7, 'الرحمة', 'بغداد', 0, { notSameIds: [8] }), it(8, 'الرحمه', 'بغداد'),
  ]);
  assert.deepEqual(pairs.map(p => [p.keepId, p.mergeId]), [[2, 1], [2, 3]]);
}
console.log('province unique ok');
