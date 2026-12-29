// اختبار «مسجَّل سابقاً» في سيرفي المندوب — بلا قاعدة بيانات. تشغيل: npm run test:survey-known
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { surveyNameKey as serverKey } from '../server/modules/rep-field-survey/survey-name-key.js';

const { outputFiles } = await build({ entryPoints: ['src/lib/surveyKnown.ts'], bundle: true, write: false, format: 'esm', platform: 'node' });
const { findKnown, surveyNameKey } = await import(`data:text/javascript;base64,${Buffer.from(outputFiles[0].contents).toString('base64')}`);

// الخادم والواجهة بمفتاح واحد
for (const n of ['د. أحمد علي', 'دكتور احمد  على', 'صيدلية النور', 'نور', 'عبد الله كريم', 'عبدالله كريم', 'لؤي قيس', 'هبة الله', 'صيدلية ٦٠', 'صيدلية 60', 'Al Noor', 'ضياء', 'مُحَمَّد', 'ص. الحياة', ''])
  assert.equal(surveyNameKey(n), serverKey(n), n);
for (const [a, b] of [['د. أحمد علي', 'احمد على'], ['صيدلية النور', 'نور'], ['عبد الله كريم', 'عبدالله كريم'], ['صيدلية ٦٠', '60'], ['نور الدين محمد', 'نورالدين محمد'], ['لؤي قيس', 'لوي قيس']]) assert.equal(serverKey(a), serverKey(b), `${a} = ${b}`);
for (const [a, b] of [['علي حسن', 'علي حسين'], ['احمد علي', 'احمد علي حسن'], ['النور 1', 'النور 2']]) assert.notEqual(serverKey(a), serverKey(b), `${a} ≠ ${b}`);

const e = (id, userId, name, areaName, x = {}) => ({ id, userId, kind: 'doctor', name, areaName, latitude: 33.3, longitude: 44.4, createdAt: '2026-12-28T08:00:00Z', ...x });
const links = { 'الشعب': { name: 'الشعب' }, 'شعب': { name: 'الشعب' }, 'المنصور': { name: 'المنصور' } };
const list = [e(1, 7, 'احمد علي', 'المنصور'), e(2, 8, 'أحمد علي', 'شعب'), e(3, 8, 'احمد علي', 'المنصور', { kind: 'pharmacy' }), e(4, 9, 'سعد كريم', 'المنصور'), e(5, 9, 'رنا خالد', 'المنصور', { confirmedByMe: true })];
const ids = (name, areaName, x = {}) => findKnown(list, { kind: 'doctor', name, areaName, userId: 7, links, ...x }).map(k => `${k.e.id}${k.mine ? 'م' : ''}`);
assert.deepEqual(ids('د. احمد علي', 'الشعب'), ['1م', '2']);        // سجله أولاً ولو في منطقة أخرى، ثم زميل المنطقة نفسها
assert.deepEqual(ids('احمد علي', 'المنصور'), ['1م']);              // زميل في منطقة أخرى ليس «مسجَّلاً سابقاً»
assert.deepEqual(ids('سعد كريم', 'الشعب'), []);
assert.deepEqual(ids('سعد كريم', ''), ['4']);
assert.deepEqual(ids('سعد كريم', 'الشعب', { coords: { latitude: 33.301, longitude: 44.4 } }), ['4']); // قريب منه
assert.deepEqual(ids('رنا خالد', 'الشعب'), ['5م']);                // أكّده سابقاً = له
assert.deepEqual(ids('احمد', 'المنصور'), []);                      // اسم لم يكتمل

// اقتراح الأطباء داخل نموذج الصيدلية: جزء من الاسم وبأي إملاء، ومنطقة الصيدلية أولاً، وبلا المغلق
const sb = await build({ entryPoints: ['src/lib/surveySuggest.ts'], bundle: true, write: false, format: 'esm', platform: 'node' });
const { findDoctors } = await import(`data:text/javascript;base64,${Buffer.from(sb.outputFiles[0].contents).toString('base64')}`);
const sug = (q, area) => findDoctors([...list, e(6, 9, 'احمد غالب', 'المنصور', { closedReason: 'مغلق' })], q, area).map(d => d.id);
assert.deepEqual(sug('د. أحم', 'الشعب'), [2, 1]);
assert.deepEqual(sug('أحمد', 'المنصور'), [1, 2]);
assert.deepEqual(sug('كريم', 'الشعب'), [4]);
assert.deepEqual(sug('ا', 'الشعب'), []);

// سؤال الحفظ «هل هو نفسه؟»: اسم قريب جداً في نفس المنطقة
const nb = await build({ entryPoints: ['src/lib/surveyDuplicates.ts'], bundle: true, write: false, format: 'esm', platform: 'node' });
const { findNearNames } = await import(`data:text/javascript;base64,${Buffer.from(nb.outputFiles[0].contents).toString('base64')}`);
const pool = [e(1, 8, 'احمد علي حسين', 'شعب'), e(2, 8, 'سعد كريم', 'المنصور'), e(3, 8, 'النور الجديدة', 'الشعب', { kind: 'pharmacy' }), e(4, 8, 'الحياة 1', 'الشعب', { kind: 'pharmacy' })];
const near = (name, areaName, kind = 'doctor', x = {}) => findNearNames(pool, { kind, name, areaName, links, ...x }).map(r => r.id);
assert.deepEqual(near('احمد علي', 'الشعب'), [1]);
assert.deepEqual(near('د. أحمد على حسن', 'الشعب'), [1]);
assert.deepEqual(near('احمد', 'الشعب'), []);                       // كلمة واحدة لا تكفي
assert.deepEqual(near('احمد علي', 'المنصور'), []);                 // منطقة أخرى
assert.deepEqual(near('احمد علي', 'المنصور', 'doctor', { coords: { latitude: 33.301, longitude: 44.4 } }), [1]); // لكنه قريب
assert.deepEqual(near('كرار محمد', 'المنصور'), []);
assert.deepEqual(near('صيدلية النور', 'الشعب', 'pharmacy'), [3]);
assert.deepEqual(near('الحياة 2', 'الشعب', 'pharmacy'), []);
console.log('✓ survey-known');
