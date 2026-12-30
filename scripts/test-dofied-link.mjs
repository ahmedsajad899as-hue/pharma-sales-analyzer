// اختبار: نص البحث عن المسوّق في دوفايد (زر «D») — lib/externalRepNames.js
import assert from 'node:assert/strict';
import { dofiedSearchName, personPart } from '../server/lib/externalRepNames.js';
import { normalizeRepName } from '../server/lib/repNameMatch.js';

// كما يحفظها processUploadedFile
const stored = s => s.replace(/[أإآٱ]/g, 'ا').replace(/ة/g, 'ه').replace(/ـ/g, '').replace(/\s+/g, ' ').trim();
const raw = [
  'ساهر عبود هادي - مسوقين - الديوانية', 'رسول محمد  / فارمسي / الكوت', 'مرتضى ساجد  - فارمسي - ذي قار',
  'عمر اسماعيل شوكة / مسوقين / الانبار', 'سجاد احمد / مسوقين/ السماوة', 'حيدر جبار \\ مسوقين كرخ شمالي',
];
const reg = new Map(raw.map(n => [normalizeRepName(n), n]));
for (const n of raw) assert.equal(dofiedSearchName(stored(n), reg), n, n);
// غير مسجّل: اسم الشخص وحده، وهو جزء حرفي من اسمه في دوفايد
for (const n of [raw[0], raw[1], raw[2], raw[4], raw[5]]) {
  const q = dofiedSearchName(stored(n), new Map());
  assert.ok(q && n.includes(q) && !/[-/\\]/.test(q), `${n} ← ${q}`);
}
assert.equal(personPart('محمد احمد - سامراء'), 'محمد احمد');
assert.equal(dofiedSearchName(null, reg), null);
console.log('dofied link: ok');
