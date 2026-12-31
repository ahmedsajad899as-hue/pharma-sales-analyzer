// من يغطي كل منطقة (server/lib/areaCoverageRules.js) — بلا قاعدة بيانات
import assert from 'node:assert/strict';
import { areaHolders } from '../server/lib/areaCoverageRules.js';
const areas = [
  { id: 1, name: 'الوزيرية', provinceId: 1, subProvinceId: 2 },
  { id: 2, name: 'الوزيريه' }, // صف آخر لنفس الاسم
  { id: 3, name: 'الدورة', provinceId: 1, subProvinceId: 1 },
  { id: 4, name: 'الطعمة', parentId: 3 },
  { id: 5, name: 'بهرز', provinceId: 9 },
];
const rep = (name, x) => ({ name, areaIds: [], provinceIds: [], subProvinceIds: [], ...x });
assert.deepEqual(areaHolders(areas, []), {});
assert.deepEqual(areaHolders(areas, [rep('أ', { areaIds: [2] })]), { 1: ['أ'], 2: ['أ'] });
assert.deepEqual(areaHolders(areas, [rep('أ', { areaIds: [3] })]), { 3: ['أ'], 4: ['أ'] });
assert.deepEqual(areaHolders(areas, [rep('أ', { areaIds: [4] })]), { 4: ['أ'] });
assert.deepEqual(areaHolders(areas, [rep('ب', { provinceIds: [9] }), rep('أ', { areaIds: [5] })]), { 5: ['أ', 'ب'] });
assert.deepEqual(areaHolders(areas, [rep('أ', { subProvinceIds: [2] })]), { 1: ['أ'], 2: ['أ'] });
console.log('✓ area coverage');
