// اختبار conditionAreaGuard.resolveConditionRowArea بسياق وهمي (بلا قاعدة بيانات).
import assert from 'node:assert/strict';
import { resolveConditionRowArea } from '../server/lib/conditionAreaGuard.js';
import { normalizeAreaName } from '../server/lib/itemResolver.js';

const mk = (names) => names.map(n => ({ name: n, keys: [normalizeAreaName(n)] }));
const provs = { 'كربلاء': mk(['حي العباس', 'حي الحسين']), 'بغداد': mk(['المنصور', 'الكرادة']) };
const ctx = {
  index: { areasOf: (p) => { const k = Object.keys(provs).find(x => normalizeAreaName(x) === normalizeAreaName(p)); return k ? { province: k, areas: provs[k] } : null; } },
  baghdadAreas: provs['بغداد'],
  userOf: (n) => ({ 'علي كربلاء': 1, 'احمد بغداد': 2 })[n] ?? null,
  provincesOf: (id) => (id === 1 ? ['كربلاء'] : []),
  assignedAreas: async (id) => (id === 2 ? ['الكرادة', 'الجادرية'] : []),
};
const t = async (row, exp) => { const r = await resolveConditionRowArea(row, ctx); for (const k of Object.keys(exp)) assert.deepEqual(r[k], exp[k], JSON.stringify({ row, r })); };

await t({ area: 'صيدلية النور حي العباس', scientificRep: 'علي كربلاء' }, { status: 'ok', area: 'حي العباس' });
await t({ area: 'منطقة جديدة', scientificRep: 'علي كربلاء' }, { status: 'province', area: 'كربلاء' });
await t({ area: 'شارع ما', province: 'كربلاء' }, { status: 'province', area: 'كربلاء' });
await t({ area: 'كربلاء' }, { status: 'province', area: 'كربلاء' });
await t({ area: 'المنصور', scientificRep: 'احمد بغداد' }, { status: 'ok', area: 'المنصور' });
await t({ area: 'الجادرية', scientificRep: 'احمد بغداد' }, { status: 'ok', area: 'الجادرية' });
await t({ area: 'مكان غريب', scientificRep: 'احمد بغداد' }, { status: 'need_pick', options: ['الكرادة', 'الجادرية'] });
await t({ area: 'مكان غريب', repName: 'مجهول' }, { status: 'need_pick', options: ['الكرادة', 'المنصور'] });
console.log('✓ condition-area-guard');
