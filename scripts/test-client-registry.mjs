// اختبار مطابقة «قاعدة الزبائن» (server/lib/clientMatch.js) — بلا قاعدة بيانات.
// تشغيل: npm run test:client-registry
import assert from 'node:assert/strict';
import {
  buildClientIndex, findDuplicatePairs, looksLikeHospital, nameScore, planSeed, resolveClient, suggestClients,
} from '../server/lib/clientMatch.js';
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
assert.equal(vague[0].id, 4); assert.equal(vague[0].sure, true);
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
const pairs = (list, distance) => findDuplicatePairs(buildClientIndex(list, [], refOf), list, refOf, { distance }).map(p => [p.a, p.b].sort().join('-'));
assert.deepEqual(pairs(dup), ['1-2']);
const near = [client(1, 'زهرة بغداد', 'المنصور'), client(2, 'زهراء بغداد', 'المنصور')];
assert.deepEqual([pairs(near), pairs(near, () => 5000)], [['1-2'], []], 'اسمان متشابهان بموقعين متباعدين = صيدليتان');
assert.deepEqual(pairs(dup, (a, b) => (a.id + b.id === 4 ? 40 : null)).sort(), ['1-2', '1-3'], 'نفس الاسم بموقعين متقاربين');
assert.deepEqual(pairs([{ ...dup[0], notSameIds: [2] }, dup[1]]), []);

assert.ok(looksLikeHospital('مستشفى اليرموك') && !looksLikeHospital('صيدلية المركزية'));
console.log('test-client-registry: OK');
