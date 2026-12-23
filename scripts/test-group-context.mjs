// ════════════════════════════════════════════════════════════════════════════
// اختبار سياق الكروب (server/modules/orders/group-context.js)
// تشغيل:  npm run test:group-context
// الحالة الأصلية: كروب «ديوانية مكتب النسق»، المرسل «Ameer Madher» = المندوب «امير مضر».
// ════════════════════════════════════════════════════════════════════════════

import { areaFromTitle, sameNameAcrossScripts, pickRepBySenderName, nameSkeleton, repSlotOpen, pickAreaFromRep, pickSenderAmongOwners } from '../server/modules/orders/group-context.js';
import { reconcileRowsWithText } from '../server/modules/orders/order-text-parse.js';

let failed = 0;
const check = (label, actual, expected) => {
  const ok = JSON.stringify(actual) === JSON.stringify(expected);
  if (!ok) { failed++; console.log(`✗ ${label}\n    نتيجة: ${JSON.stringify(actual)}\n    متوقَّع: ${JSON.stringify(expected)}`); }
  else console.log(`✓ ${label}`);
};

console.log('\n── الاسم بين الأبجديتين ──');
check('هيكل Ameer Madher', nameSkeleton('Ameer Madher'), ['MR', 'MDR']);
check('هيكل امير مضر', nameSkeleton('امير مضر'), ['MR', 'MDR']);
check('Ameer Madher ≡ امير مضر', sameNameAcrossScripts('Ameer Madher', 'امير مضر'), true);
check('Ameer Madher ≡ أمير مضر جاسم (اسم أطول)', sameNameAcrossScripts('Ameer Madher', 'أمير مضر جاسم'), true);
check('Hussein Ali ≡ حسين علي', sameNameAcrossScripts('Hussein Ali', 'حسين علي'), true);
check('Mohammed Abdullah ≡ محمد عبدالله', sameNameAcrossScripts('Mohammed Abdullah', 'محمد عبدالله'), true);
check('Mustafa Kadhim ≡ مصطفى كاظم', sameNameAcrossScripts('Mustafa Kadhim', 'مصطفى كاظم'), true);
check('Ahmed Saad ≡ احمد سعد', sameNameAcrossScripts('Ahmed Saad', 'احمد سعد'), true);
check('Ameer Madher ≠ امير حسن', sameNameAcrossScripts('Ameer Madher', 'امير حسن'), false);
check('كلمة واحدة لا تكفي (Ameer ≠ امير)', sameNameAcrossScripts('Ameer', 'امير'), false);
check('ameer madher ≡ Ameer Madher', sameNameAcrossScripts('ameer madher', 'Ameer Madher'), true);

console.log('\n── اختيار المندوب ──');
const reps = [
  { id: 1, name: 'امير مضر', provinces: new Set([7]) },
  { id: 2, name: 'حسين علي', provinces: new Set([7]) },
  { id: 3, name: 'امير مضر', provinces: new Set([1]) }, // سميّ في بغداد
];
check('سميّان ← المحافظة تحسم', pickRepBySenderName('Ameer Madher', reps, 7)?.id, 1);
check('سميّان بلا محافظة ← لا حسم', pickRepBySenderName('Ameer Madher', reps, null), null);
check('بلا مطابقة ← null', pickRepBySenderName('Zaid Karim', reps, 7), null);
check('اسم فارغ ← null', pickRepBySenderName('', reps, 7), null);

console.log('\n── المنطقة من اسم الكروب ──');
const areaIndex = new Map([['ديوانيه', 'الديوانية'], ['قادسيه', 'القادسية'], ['كرخ', 'الكرخ']]);
const provinceIndex = new Map([['قادسيه', { id: 7, name: 'القادسية' }], ['نجف', { id: 9, name: 'النجف' }]]);
check('«ديوانية مكتب النسق» ← الديوانية', areaFromTitle('ديوانية مكتب النسق', areaIndex, provinceIndex), { area: 'الديوانية', provinceId: null, kind: 'area' });
{
  // [prov-first] 2026-12-22: «حي ميسان» مفتاحه «ميسان» — المحافظة تغلب.
  const ai = new Map([['ميسان', 'حي ميسان']]);
  const pi = new Map([['ميسان', { id: 16, name: 'ميسان' }], ['قادسيه', { id: 7, name: 'القادسية' }], ['ديوانيه', { id: 7, name: 'القادسية' }]]);
  check('«مكتب النسق _ ميسان» ← محافظة ميسان لا «حي ميسان»', areaFromTitle('مكتب النسق _ ميسان', ai, pi), { area: 'ميسان', provinceId: 16, kind: 'province' });
  check('«ديوانية مكتب النسق» (بديل المحافظة) ← القادسية', areaFromTitle('ديوانية مكتب النسق', areaIndex, pi), { area: 'القادسية', provinceId: 7, kind: 'province' });
}
check('«نجف مبيعات» ← محافظة النجف', areaFromTitle('نجف مبيعات', areaIndex, provinceIndex), { area: 'النجف', provinceId: 9, kind: 'province' });
check('«مبيع الكوديشن» ← لا شيء', areaFromTitle('مبيع الكوديشن', areaIndex, provinceIndex), null);
check('عنوان فارغ ← null', areaFromTitle('', areaIndex, provinceIndex), null);

console.log('\n── شفاء الطلبية #219 المعلَّقة عند فتحها ──');
check('منطقة «م. الضامن ⬅️» القديمة تُمسح والمذخر يُضبط',
  reconcileRowsWithText([{ item: 'Nasomista spray', quantity: 20, bonus: 0, pharmacy: 'علاء عبد الحسن', area: 'م. الضامن ⬅️', warehouse: null }],
    'Nasomista 20 ق\nم. الضامن ⬅️ ص. علاء عبد الحسن\n( الدكتور محمد سعيد )')
    .map(r => [r.item, r.quantity, r.pharmacy, r.area, r.warehouse]),
  [['Nasomista', 20, 'علاء عبد الحسن', null, 'الضامن']]);

// #220 (2026-11-17): «Ibrahim Mohsen» = «ابراهيم محسن نعمة»، واسم المرسل يغلب احتياط التيم ليدر فقط.
check('Ibrahim Mohsen ≡ ابراهيم محسن نعمة', sameNameAcrossScripts('Ibrahim Mohsen', 'ابراهيم محسن نعمة'), true);
check('خانة فارغة مفتوحة', repSlotOpen({ scientificRep: null }), true);
check('التيم ليدر احتياطاً مفتوحة للمرسل', repSlotOpen({ scientificRep: 'امير جميل مالك', _repPick: 'leader' }), true);
check('مندوب حسمه الصنف لا يُمسّ', repSlotOpen({ scientificRep: 'امير جميل مالك' }), false);
check('مندوب واحد غير قائد (rep) لا يُمسّ', repSlotOpen({ scientificRep: 'س', _repPick: 'rep' }), false);

// 2026-11-19: كروب البصرة — اسم لاتيني، والمنطقة من محافظة المندوب.
console.log('\n── كروب البصرة ──');
const provB = new Map([['بصره', { id: 3, name: 'البصرة' }], ['بغداد', { id: 1, name: 'بغداد' }],
  ['نجف', { id: 9, name: 'النجف' }], ['ميسان', { id: 12, name: 'ميسان' }], ['ذي قار', { id: 11, name: 'ذي قار' }]]);
check('«Basra nasq» ← البصرة', areaFromTitle('Basra nasq', new Map(), provB), { area: 'البصرة', provinceId: 3, kind: 'province' });
check('«Basrah office» ← البصرة', areaFromTitle('Basrah office', new Map(), provB)?.area, 'البصرة');
check('«Al Basra» ← البصرة', areaFromTitle('Al Basra', new Map(), provB)?.area, 'البصرة');
check('«Najaf reps» ← النجف', areaFromTitle('Najaf reps', new Map(), provB)?.area, 'النجف');
check('«Dhi Qar» ← ذي قار', areaFromTitle('Dhi Qar team', new Map(), provB)?.area, 'ذي قار');
check('«Sales team» ← لا شيء', areaFromTitle('Sales team', new Map(), provB), null);
check('«مندوبين البصره» ← البصرة', areaFromTitle('مندوبين البصره', new Map(), provB)?.area, 'البصرة');
check('Murtadha Khalid ≡ مرتضى خالد نعيم', sameNameAcrossScripts('Murtadha Khalid', 'مرتضى خالد نعيم'), true);
const repsB = [
  { id: 1, name: 'مرتضى خالد نعيم', provinces: new Set([3]) },
  { id: 2, name: 'علي حسن', provinces: new Set([3, 1]) },
];
const provNames = new Map([[3, 'البصرة'], [1, 'بغداد']]);
check('مندوب محافظة واحدة ← محافظته', pickAreaFromRep('مرتضى خالد نعيم', repsB, provNames), 'البصرة');
check('مندوب بمحافظتين ← لا حسم', pickAreaFromRep('علي حسن', repsB, provNames), null);
check('مندوب غير معروف ← null', pickAreaFromRep('زيد', repsB, provNames), null);

// ─── 2026-11-23: «Dr. Abbas Lateef» (البصرة) و«Moamal Ali» (ميسان) ──────────
{
  const reps = [
    { id: 1, name: 'عباس لطيف جاسم', provinces: new Set([2]) },
    { id: 2, name: 'مؤمل علي حسين', provinces: new Set([5]) },
    { id: 3, name: 'مصطفى قاسم', provinces: new Set([5]) },
    { id: 4, name: 'معمل علي', provinces: new Set([7]) },
  ];
  check('لقب «Dr.» يُسقط', pickRepBySenderName('Dr. Abbas Lateef', reps, 2)?.id, 1);
  check('«Moamal Ali» هيكل 3 حروف ← داخل محافظة الكروب', pickRepBySenderName('Moamal Ali', reps, 5)?.id, 2);
  check('«Moamal Ali» بلا محافظة ⇒ لا حسم', pickRepBySenderName('Moamal Ali', reps, null), null);
  check('تخمين المنطقة وحدها (_repPick=area) خانة مفتوحة', repSlotOpen({ scientificRep: 'مصطفى قاسم', _repPick: 'area' }), true);
  check('مندوب حسمه الصنف لا يُمسّ', repSlotOpen({ scientificRep: 'مصطفى قاسم' }), false);
}

// ─── ذي قار 2026-11-23: «Zain Fadhel» = «زين العابدين» (المسجَّل بلا اسم الأب) ─────
{
  // مندوبو الناصرية كما في سجلّ الإنتاج.
  const nas = ['امير محمد', 'حسن', 'حسين علي', 'زين العابدين', 'محمد مطشر', 'مصطفى حيدر', 'كرار حيدر']
    .map((name, i) => ({ id: 10 + i, name, provinces: new Set([9]) }));
  const all = [...nas, { id: 30, name: 'زينب محمد', provinces: new Set([1]) }];
  check('«Zain Fadhel» الاسم الأول وحده ← زين العابدين', pickRepBySenderName('Zain Fadhel', all, 9)?.id, 13);
  check('«Zain Fadhel» بلا محافظة ⇒ لا حسم', pickRepBySenderName('Zain Fadhel', all, null), null);
  check('«Hassan Kareem» يطابق حسن وحسين ⇒ لا حسم', pickRepBySenderName('Hassan Kareem', all, 9), null);
  check('«Ameer Jameel» يطابق امير محمد وحده في المحافظة', pickRepBySenderName('Ameer Jameel', all, 9)?.id, 10);
}

// [sender-owner] ديالى 2026-12-05: Dikloron لمهدي فتاح ومصطفى جليل، والمرسل «Mustafa Jalil».
{
  const owners = [{ id: 1, name: 'جاسم حيدر' }, { id: 2, name: 'مهدي فتاح' }, { id: 3, name: 'مصطفى جليل' }];
  check('sender-owner «Mustafa Jalil» ← مصطفى جليل', pickSenderAmongOwners('Mustafa Jalil', owners)?.id, 3);
  check('sender-owner «Mahdi Fattah» ← مهدي فتاح', pickSenderAmongOwners('Mahdi Fattah', owners)?.id, 2);
  check('sender-owner الاسم الأول وحده «Mustafa» يكفي بين الأصحاب', pickSenderAmongOwners('Mustafa', owners)?.id, 3);
  check('sender-owner مرسل ليس منهم ⇒ لا حسم', pickSenderAmongOwners('Ali Hassan', owners), null);
  check('sender-owner اسمان أولان متشابهان ⇒ لا حسم', pickSenderAmongOwners('Mustafa', [...owners, { id: 4, name: 'مصطفى كريم' }]), null);
}
// [/sender-owner]

// [1223] ذي قار 2026-12-23: الحساب #110 معروض «حسين فاضل» واسم دخوله/واتساب «حسين علي» — طلبية
// «Devit-3 + Colastin-L» انقسمت بطاقتين بمندوبَين.
{
  const nas = [{ id: 110, name: 'حسين فاضل', aliases: ['حسين علي'], provinces: new Set([17]) },
    { id: 111, name: 'حسن كريم', provinces: new Set([17]) }, { id: 112, name: 'كرار حيدر', provinces: new Set([17]) }];
  check('1223 المرسل باسم الدخول ← الحساب', pickRepBySenderName('حسين علي', nas, 17)?.id, 110);
  check('1223 مطابقة قوية باسم الدخول', pickRepBySenderName('حسين علي', nas, 17, { strong: true })?.id, 110);
  check('1223 بين أصحاب الصنف باسم الدخول', pickSenderAmongOwners('حسين علي', [nas[0], nas[1], nas[2]])?.id, 110);
  const { unifyMessageRep } = await import('../server/modules/orders/orders.service.js');
  const own6 = ['كرار حيدر', 'زين العابدين', 'حسين فاضل', 'حسن كريم'].map((name, id) => ({ id, name }));
  const rows = [
    { item: 'DEVIT 3', _itemId: 1, scientificRep: 'كرار حيدر', _repPick: 'memory', _repCandidates: own6 },
    { item: 'COLASTIN', _itemId: 2, scientificRep: 'حسين فاضل', _repCandidates: [{ id: 2, name: 'حسين فاضل' }] },
  ];
  check('1223 صاحب كل الأصناف يأخذ الرسالة كلها', [unifyMessageRep(rows), rows.map(r => r.scientificRep)], ['حسين فاضل', ['حسين فاضل', 'حسين فاضل']]);
  const split = [
    { _itemId: 1, scientificRep: 'سمية باسم', _repCandidates: [{ name: 'سمية باسم' }] },
    { _itemId: 2, scientificRep: 'احمد حسين', _repCandidates: [{ name: 'احمد حسين' }] },
  ];
  check('1223 صنفان لمالكَين مختلفين يبقيان منفصلين', unifyMessageRep(split), null);
}

console.log(failed ? `\n✗ ${failed} فشل` : '\n✓ كلها ناجحة');
process.exit(failed ? 1 : 0);
