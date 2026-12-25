import assert from 'node:assert/strict';
import { broadcastMode, broadcastScope, editedItems, syncMode } from '../server/modules/company-members/scope.rules.js';

const m = (o) => broadcastMode({ managerId: 1, directManagerIds: [], leadManagerIds: [], isProvinceLeader: false, primaryCompanyId: 10, managerPrimaryId: 10, ...o });
assert.equal(m({ directManagerIds: [1] }), 'replace');
assert.equal(m({ directManagerIds: [1, 2] }), 'merge', 'مندوب مشترك');
assert.equal(m({ directManagerIds: [2], leadManagerIds: [1, 2] }), 'other', 'مندوب مدير آخر تحت قائد محافظة مشترك');
assert.equal(m({ directManagerIds: [1], isProvinceLeader: true }), 'merge');
assert.equal(m({ isProvinceLeader: true }), 'merge');
assert.equal(m({ leadManagerIds: [1] }), 'replace');
assert.equal(m({}), 'replace', 'بلا تيم ليدر وشركته شركة المدير');
assert.equal(m({ leadManagerIds: [1, 2] }), 'replace', 'الشركة الرئيسية تحسم');
assert.equal(m({ leadManagerIds: [1, 2], primaryCompanyId: 20 }), 'other');

const sm = (o) => syncMode({ sourceIsCompanyManager: true, sourceManagerIds: [], seatCount: 0, managerId: 1, directManagerIds: [], leadManagerIds: [], isProvinceLeader: false, primaryCompanyId: 10, managerPrimaryId: 10, ...o });
assert.equal(sm({ directManagerIds: [1] }), 'replace');
assert.equal(sm({ directManagerIds: [1, 2] }), 'merge', 'المزامنة لا تمسح شركة المندوب المشترك الثانية');
assert.equal(sm({ leadManagerIds: [1, 2], seatCount: 2 }), 'merge', 'مشترك بالمقاعد بلا رابط مباشر');
assert.equal(sm({ directManagerIds: [2], leadManagerIds: [1, 2], seatCount: 1 }), 'other');
const tl = { sourceIsCompanyManager: false, managerId: 5, sourceManagerIds: [1] };
assert.equal(sm({ ...tl, directManagerIds: [1] }), 'replace', 'تيم ليدر ومندوبه تحت نفس المدير');
assert.equal(sm({ ...tl, directManagerIds: [1, 2] }), 'merge');
assert.equal(sm({ ...tl, directManagerIds: [2] }), 'merge');
assert.equal(sm(tl), 'replace');

const mgr = { companyIds: [10, 11], itemIds: [1, 2, 3], primaryCompanyId: 10 };
let r = broadcastScope(mgr, { companyIds: [11, 12], itemIds: [9], primaryCompanyId: 11 }, 'replace', []);
assert.deepEqual([r.companyIds, r.itemIds, r.primaryCompanyId], [[10, 11], [1, 2, 3], 11]);
r = broadcastScope(mgr, { companyIds: [12], itemIds: [9], primaryCompanyId: 12 }, 'merge', []);
assert.deepEqual([r.companyIds, r.itemIds, r.primaryCompanyId], [[12, 10, 11], [9, 1, 2, 3], 12], 'لا يفقد ايتمات مديره الآخر');
r = broadcastScope(mgr, { companyIds: [12], itemIds: [], primaryCompanyId: 12 }, 'merge', []);
assert.deepEqual(r.itemIds, []);
r = broadcastScope({ ...mgr, itemIds: [] }, { companyIds: [10], itemIds: [9], primaryCompanyId: 10 }, 'merge', [1, 2]);
assert.deepEqual(r.itemIds, [9, 1, 2]);
r = broadcastScope(mgr, { companyIds: [11, 10], itemIds: [3, 2, 1], primaryCompanyId: 10 }, 'replace', []);
assert.ok(!r.companiesChanged && !r.itemsChanged);

const visible = new Set([1, 2, 3, 4, 5]);
const e = (o) => editedItems({ mode: 'list', stored: [1, 2, 99], shown: [1, 2], wanted: [1, 2], visible, catalog: [1, 2, 3], ...o });
assert.equal(e({}), null);
assert.deepEqual(e({ wanted: [1, 3] }), [99, 1, 3], 'ايتم خارج الكتالوج يبقى');
assert.equal(e({ mode: 'all', stored: [], shown: [1, 2], wanted: [1, 2, 3] }), null, 'إضافة شركة كاملة تُبقي «الكل»');
assert.deepEqual(e({ mode: 'all', stored: [], shown: [1, 2, 3], wanted: [1, 2] }), [1, 2]);
assert.deepEqual(e({ mode: 'manager', stored: [], shown: [1], wanted: [1, 2, 3] }), [1, 2, 3]);
console.log('scope broadcast rules: OK');
