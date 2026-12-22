// اختبار: رقم المستخدم في دوفايد (عمود rep-id) يحسم المندوب قبل الاسم — lib/externalRepIdentity.js
import assert from 'node:assert/strict';
import { extractCrmRows, dofiedIdNameMap } from '../server/modules/doctors/doctor-visits-import.js';
import { dofiedIdKey, cleanDofiedRepId } from '../server/lib/externalRepIdentity.js';

const headers = ['id', 'task-to', 'client', 'client-category', 'created', 'rep-id', 'client-id'];
const row = (taskTo, client, repId, clientId = 999) => ({
  id: String(Math.random()), 'task-to': taskTo, client, 'client-category': 'صيدلية',
  created: '2026-12-07 17:30:00', 'rep-id': repId, 'client-id': clientId,
});
const ali = { id: 124, name: 'علي احمد' };
const other = { id: 121, name: 'مرتضى واثق' };
const repByDofiedId = new Map([['17678', ali], ['14166', other]]);

// 1) اسم أطول في دوفايد + رقم معروف → المندوب الصحيح بلا رابط اسم
const rows = [
  row('علي احمد كريم', 'صيدلية الحسن', 17678),
  row('علي احمد كريم', 'صيدلية الميقات', '17678'),
  row('مرتضى واثق', 'صيدلية الياقوت', 14166),
  row('اسم بلا رقم', 'صيدلية الروان', ''),
];
const { pharmacyRows } = extractCrmRows({ rows, headers, repByKey: new Map(), allAreas: [], repByDofiedId });
assert.deepEqual(pharmacyRows.map(r => r.repId), [124, 124, 121, null]);

// 2) الرقم يسبق رابط اسم يقول غير ذلك
const wrongLink = new Map([[ 'علي احمد كريم', other ]].map(([n, r]) => [n.replace(/\s+/g, ' '), r]));
const r2 = extractCrmRows({ rows: [rows[0]], headers, repByKey: wrongLink, allAreas: [], repByDofiedId });
assert.equal(r2.pharmacyRows[0].repId, 124);

// 3) خريطة الأسماء: اسم كل صفوفه لمندوب واحد يُحسم؛ اسم بلا رقم لا
const byName = dofiedIdNameMap(rows, headers, repByDofiedId);
assert.equal([...byName.values()].filter(r => r.id === 124).length, 1);
assert.equal(byName.size, 2);

// 4) اسم تتوزّع صفوفه على رقمين (شخصان بنفس الاسم) → لا يُحسم بالاسم
const twin = dofiedIdNameMap([row('احمد', 'ص1', 17678), row('احمد', 'ص2', 14166)], headers, repByDofiedId);
assert.equal(twin.size, 0);

// 5) client-id لا يُقرأ كرقم مندوب، وملف بلا rep-id يبقى كما كان
const noCol = extractCrmRows({ rows: [{ ...rows[0], 'rep-id': undefined }], headers: headers.filter(h => h !== 'rep-id'), repByKey: new Map(), allAreas: [], repByDofiedId });
assert.equal(noCol.pharmacyRows[0].repId, null);

// 6) تنظيف الإدخال
assert.equal(dofiedIdKey('17678.0'), '17678');
assert.equal(dofiedIdKey(''), '');
assert.equal(cleanDofiedRepId(' ١٧٦٧٨ '), '17678');
assert.equal(cleanDofiedRepId(''), null);
assert.throws(() => cleanDofiedRepId('abc'));

console.log('dofied rep-id: all tests passed');
process.exit(0);
