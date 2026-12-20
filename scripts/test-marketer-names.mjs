// npm run test:marketer-names — الأسماء المعتمدة لملف المسوقين ونطاقات التعديل (منطق نقيّ بلا قاعدة بيانات)
import assert from 'node:assert/strict';
import { applyRulesToRows, applyItemRules, nameKey, ruleProvince } from '../server/lib/marketerNameRules.js';
import { scopeRows } from '../server/lib/marketerLineEdit.js';

const rule = (kind, province, from, toName, toItemId = null) => ({ kind, province: ruleProvince(kind, province), fromKey: nameKey(kind, from), toName, toItemId });
const rules = [
  rule('pharmacy', 'ميسان', 'صيدلية سهى عباس', 'صيدلية سهى عباس كشكول'),
  rule('pharmacy_area', 'ميسان', 'سهى عباس كشكول', 'حي الحسين'),
  rule('area', 'ميسان', 'العسكري', 'حي العسكري'),
  rule('warehouse', 'ميسان', 'مذخر الجنوب', 'الجنوب'),
  rule('item', '', 'Dodex', 'Dodex 5 Amp', 7),
];
const { rows, changed } = applyRulesToRows([
  { province: 'ميسان', pharmacy: 'ص. سهى عباس', area: 'x', warehouse: 'مذخر الجنوب', company: 'c' },
  { province: 'البصرة', pharmacy: 'سهى عباس', area: 'العسكري', warehouse: 'y' },
  { province: 'ميسان', pharmacy: 'اخرى', area: 'العسكرى' },
  { pharmacy: 'سهى عباس', area: 'العسكري', warehouse: 'مذخر الجنوب' },
], rules);
assert.deepEqual(rows[0], { province: 'ميسان', pharmacy: 'صيدلية سهى عباس كشكول', area: 'حي الحسين', warehouse: 'الجنوب', company: 'c', areaLocked: true });
assert.equal(rows[1].pharmacy, 'سهى عباس');
assert.equal(rows[1].area, 'العسكري');
assert.equal(rows[2].area, 'حي العسكري');
assert.equal(rows[3].warehouse, 'مذخر الجنوب'); // بلا محافظة = ليس ملف مسوقين
assert.equal(changed, 2);

const cat = [{ id: 7, name: 'Dodex 5 Amp' }, { id: 8, name: 'Dodex' }];
const m = applyItemRules({ catalog: cat, items: [{ raw: 'DODEX', match: null }, { raw: 'ddx', match: cat[1] }, { raw: 'z', match: null }] }, rules);
assert.deepEqual(m.items.map(i => i.match?.id ?? null), [7, 7, null]);

const S = (id, inv, ph, prov, area, itemId, rep = 1) => ({ id, uploadedFileId: 1, representativeId: rep, itemId, area: { name: area }, raw: { invoiceNumber: inv, pharmacy: ph, province: prov } });
const all = [
  S(1, '10', 'صيدلية النور', 'ميسان', 'غير محدد', 5), S(2, '10', 'صيدلية النور', 'ميسان', 'ا', 6),
  S(3, '11', 'النور', 'ميسان', 'ا', 5, 2), S(4, '12', 'النور', 'البصرة', 'ا', 5),
];
const ids = (f, t) => Object.fromEntries(Object.entries(scopeRows(f, t, all)).map(([k, v]) => [k, v.map(x => x.id)]));
assert.deepEqual(ids('pharmacy', all[0]), { all: [1, 2, 3], order: [1, 2], row: [1] });
assert.deepEqual(ids('area', all[0]), { pharmacy: [1, 2, 3], order: [1, 2], row: [1] }); // منطقة فارغة لا تُعمَّم
assert.deepEqual(ids('area', all[1]).all, [2, 3]);
assert.deepEqual(ids('item', all[0]), { all: [1, 3, 4], row: [1] });
assert.deepEqual(ids('quantity', all[0]), { row: [1] });
console.log('✓ marketer names');
process.exit(0);
