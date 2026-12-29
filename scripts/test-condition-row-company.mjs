import assert from 'node:assert/strict';
import { needsCompany, withCompany, setRowCompany } from '../server/lib/conditionRowCompany.js';
const row = (o) => ({ _mercatoShaped: true, 'اسم المادة بالمكتب': 'Biogest 100ampoule', ...o });
// حالة 2026-12-29
const r = row({ 'الصنف': '', company: 'Marcyrl' });
assert.equal(withCompany(r)['الصنف'], 'Marcyrl');
assert.equal(r['الصنف'], '');
// اسم الايتم مكان الشركة
assert.equal(withCompany(row({ 'الصنف': 'Biogest 100ampoule', company: null }), 'Marcyrl')['الصنف'], 'Marcyrl');
// شركة صحيحة تبقى، وبلا شركة معروفة يبقى الصف كما هو
assert.equal(withCompany(row({ 'الصنف': 'Deva', company: 'X' }), 'Y')['الصنف'], 'Deva');
assert.equal(withCompany(row({ 'الصنف': '' }))['الصنف'], '');
// إكسل ميركاتو الأصلي لا يُمسّ
assert.equal(needsCompany({ 'الصنف': '' }), false);
assert.equal(withCompany(null), null);
// الحفظ في المكانين
const s = row({ 'الصنف': '' }); setRowCompany(s, 'Marcyrl', 'الصنف');
assert.deepEqual([s.company, s['الصنف']], ['Marcyrl', 'Marcyrl']);
const n = {}; setRowCompany(n, '', null); assert.deepEqual(n, { company: null });
console.log('condition-row-company: ok');
