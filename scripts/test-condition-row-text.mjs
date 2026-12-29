import assert from 'node:assert/strict';
import { linkedRowText, withLinkedRowText, setRowCompany } from '../server/lib/conditionRowText.js';
const I = 'اسم المادة بالمكتب', C = 'الصنف';
const row = (o) => ({ _mercatoShaped: true, [I]: 'Biogest 100ampoule', ...o });
const item = { name: 'BIOGEST 100MG 5AMP', scientificCompany: { name: 'Marcyrl' } };
// بعد الدمج: الاسم من الايتم المرتبط، والأصل لا يتغيّر
const r = row({ [C]: '', company: 'Marcyrl' });
assert.deepEqual([linkedRowText(r, item)[I], linkedRowText(r, item)[C]], ['BIOGEST 100MG 5AMP', 'Marcyrl']);
assert.deepEqual([r[I], r[C]], ['Biogest 100ampoule', '']);
// اسم الايتم مكان الشركة، وشركة صحيحة تبقى
assert.equal(linkedRowText(row({ [C]: 'Biogest 100ampoule' }), item)[C], 'Marcyrl');
assert.equal(linkedRowText(row({ [C]: 'Deva' }), item)[C], 'Deva');
// بلا ايتم يبقى المكتوب، وإكسل ميركاتو الأصلي لا يُمسّ
assert.equal(linkedRowText(row({}), null)[I], 'Biogest 100ampoule');
const excel = { [I]: 'x', [C]: '' };
assert.equal(linkedRowText(excel, item), excel);
assert.equal(linkedRowText(null, item), null);
// التصدير
assert.equal(JSON.parse(withLinkedRowText({ rawData: JSON.stringify(r), item }).rawData)[I], 'BIOGEST 100MG 5AMP');
const bad = { rawData: '_mercatoShaped{', item }; assert.equal(withLinkedRowText(bad), bad);
const s = row({}); setRowCompany(s, 'Marcyrl', C); assert.deepEqual([s.company, s[C]], ['Marcyrl', 'Marcyrl']);
const n = {}; setRowCompany(n, '', null); assert.deepEqual(n, { company: null });
console.log('condition-row-text: ok');
