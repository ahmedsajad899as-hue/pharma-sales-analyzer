// npm run test:province-area-match — منطقة طلبية ملف المسوقين: منطقة من مناطق المحافظة وإلا اسم المحافظة
import assert from 'node:assert/strict';
import { matchProvinceArea, applyProvinceAreas } from '../server/lib/provinceAreaMatch.js';
import { normalizeAreaName } from '../server/lib/itemResolver.js';

const A = (name, ...aliases) => ({ name, keys: [normalizeAreaName(name), ...aliases.map(normalizeAreaName)] });
const karbala = [A('حي العباس'), A('العباس الثانية'), A('المركز'), A('حي الحسين'), A('سيف سعد', 'سيف سعد الجديد')];
const eq = (t, want) => assert.equal(matchProvinceArea(t, karbala), want, t);
eq('صيدليه مرتضى مسلم جميل | حي العباس', 'حي العباس');
eq('العباس', 'حي العباس');
eq('المركز', 'المركز');
eq('قرب حي الحسين شارع 20', 'حي الحسين');
eq('سيف سعد الجديد', 'سيف سعد');
eq('العباس الثانيه', 'العباس الثانية');
eq('صيدليه ام البنين النموذجيه سابقا', null);
eq('', null);
eq('حي', null);
const idx = { areasOf: (p) => (p === 'كربلاء' ? { province: 'كربلاء', areas: karbala } : null) };
const out = applyProvinceAreas([
  { province: 'كربلاء', area: 'شي غريب' }, { province: 'كربلاء', area: 'حي العباس' },
  { province: 'كربلاء', area: 'x', areaLocked: true }, { area: 'y' }, { province: 'كربلاء', area: '' },
], idx);
assert.deepEqual(out.map(r => r.area), ['كربلاء', 'حي العباس', 'x', 'y', 'كربلاء']);
console.log('✓ province area match');
process.exit(0);
