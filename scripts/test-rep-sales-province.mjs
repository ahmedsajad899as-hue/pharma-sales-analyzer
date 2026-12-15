// توزيع مبيع المندوبين من الملفات على المحافظات — npm run test:rep-sales-province
import assert from 'node:assert/strict';
import { aggregateFileRowsByProvince as run } from '../server/lib/repSalesProvince.js';

const ctx = { provinceOf: (r) => r.province ?? null, usdOf: (r) => r.usd, teamOfItem: (i) => ({ 10: 'Deva', 11: 'Humanis' })[i] ?? null };
assert.deepEqual(
  run([{ itemId: 10, province: 'كربلاء', usd: 5 }, { itemId: 10, province: 'كربلاء', usd: 2, recordType: 'return' }], ctx),
  [{ province: 'كربلاء', company: 'Deva', kind: 'scientific', usd: 3 }],
  'الأسطر المتشابهة تُجمع والإرجاع يُطرح',
);
assert.deepEqual(run([{ itemId: 10, usd: 5 }], ctx), [], 'بلا محافظة لا يُنسب');
assert.equal(run([{ itemId: 99, province: 'كربلاء', usd: 5 }], ctx)[0].company, null, 'ايتم بلا مدير يبقى في المحافظة بلا شركة');
assert.deepEqual(run([{ itemId: 10, province: 'كربلاء', usd: 5 }], { ...ctx, allowItem: (i) => i === 11 }), [], 'مدير الشركة: ايتماته فقط');

console.log('✓ rep-sales-province');
