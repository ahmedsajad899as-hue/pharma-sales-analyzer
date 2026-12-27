// whereMatch يجب أن يعطي نتيجة القاعدة نفسها، وأخطر ما فيه القيم الفارغة (NULL).
import assert from 'node:assert/strict';
import { compileWhere } from '../server/lib/whereMatch.js';

const d = (s) => new Date(s);
const rows = [
  { id: 1, itemId: 5, name: 'Pharma One', at: d('2026-12-01') },
  { id: 2, itemId: null, name: null, at: d('2026-11-01') },
  { id: 3, itemId: 7, name: 'مذخر النور', at: null },
];
const ids = (where) => rows.filter(compileWhere(where)).map(r => r.id);
const check = (title, where, want) => { assert.deepEqual(ids(where), want, title); console.log(`✓ ${title}`); };

check('شرط فارغ يمرّر الكل', {}, [1, 2, 3]);
check('مساواة', { itemId: 5 }, [1]);
check('null صريح', { itemId: null }, [2]);
check('in يستبعد الفارغ', { itemId: { in: [5, 7] } }, [1, 3]);
check('NOT in يستبعد الفارغ أيضاً كالقاعدة', { NOT: { itemId: { in: [5] } } }, [3]);
check('in فارغة لا تمرّر شيئاً', { itemId: { in: [] } }, []);
check('NOT in فارغة تمرّر الكل', { NOT: { itemId: { in: [] } } }, [1, 2, 3]);
check('NOT بلا شرط null يُسقط الاسم الفارغ', { NOT: { name: { contains: 'pharma', mode: 'insensitive' } } }, [3]);
check('OR مع null يُبقيه', { OR: [{ name: null }, { NOT: { name: { contains: 'pharma', mode: 'insensitive' } } }] }, [2, 3]);
check('نطاق تاريخ', { at: { gte: d('2026-12-01'), lte: d('2026-12-31') } }, [1]);
check('AND وundefined', { AND: [{ id: { in: [1, 2] } }, { itemId: undefined }], itemId: 5 }, [1]);
check('NOT لحقلين معاً', { NOT: { id: 1, itemId: 5 } }, [2, 3]);
check('OR فارغة = لا شيء', { OR: [] }, []);
assert.throws(() => compileWhere({ name: { startsWith: 'a' } }), /غير مدعوم/);
console.log('all where-match tests passed');
