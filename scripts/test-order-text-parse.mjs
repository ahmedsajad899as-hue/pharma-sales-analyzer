// ════════════════════════════════════════════════════════════════════════════
// اختبار القراءة الحتمية لنصّ الطلبية (server/modules/orders/order-text-parse.js)
// تشغيل:  npm run test:order-text
//
// الحالات أدناه طلبيات حقيقية من كروب «مبيع الكوديشن» (2026-10-19) مع **ما أعاده
// Gemini فعلاً** لكلٍّ منها (كما ظهر في شبكة المراجعة). أي تعديل يُعيد أحد هذه
// الأخطاء يجب أن يُسقط الاختبار.
// ════════════════════════════════════════════════════════════════════════════

import { parseOrderText, parseItemLine, reconcileRowsWithText, isWarehouseStockList } from '../server/modules/orders/order-text-parse.js';

let failed = 0;
const check = (label, actual, expected) => {
  const ok = JSON.stringify(actual) === JSON.stringify(expected);
  if (!ok) { failed++; console.log(`✗ ${label}\n    نتيجة: ${JSON.stringify(actual)}\n    متوقَّع: ${JSON.stringify(expected)}`); }
  else console.log(`✓ ${label}`);
};
const pick = (r) => ({ item: r.item, quantity: r.quantity, bonus: r.bonus, pharmacy: r.pharmacy, area: r.area, warehouse: r.warehouse });
const run = (text, modelRows, opts) => reconcileRowsWithText(modelRows.map(r => ({ bonus: 0, unitPrice: null, total: null, ...r })), text, opts).map(pick);

console.log('\n── سطر الصنف ──');
check('pandev 20 (5) → التركيز في الاسم والكمية 5', parseItemLine('pandev 20 (5)'), { name: 'pandev 20', quantity: 5, bonus: null });
check('Devit50(5) → فصل الالتصاق', parseItemLine('Devit50(5)'), { name: 'Devit 50', quantity: 5, bonus: null });
check('Devit 50,000 (20) → بلا فاصل آلاف', parseItemLine('Devit 50,000 (20)'), { name: 'Devit 50000', quantity: 20, bonus: null });
check('pandev 40mg(10p)', parseItemLine('pandev 40mg(10p)'), { name: 'pandev 40mg', quantity: 10, bonus: null });
check('Azitro tap 500.   50+5p', parseItemLine('Azitro tap 500.   50+5p'), { name: 'Azitro tap 500', quantity: 50, bonus: 5 });
check('candexil 10 p', parseItemLine('candexil 10 p'), { name: 'candexil', quantity: 10, bonus: null });
check('Pandev 40(10)', parseItemLine('Pandev 40(10)'), { name: 'Pandev 40', quantity: 10, bonus: null });
// 2026-11-11: البونص داخل القوس، والقوس غير مغلق كما كتبه المندوب
check('Potafast (30+3 → قوس غير مغلق مع بونص', parseItemLine('Potafast (30+3'), { name: 'Potafast', quantity: 30, bonus: 3 });
check('Potafast (10+1) → بونص داخل القوس', parseItemLine('Potafast (10+1)'), { name: 'Potafast', quantity: 10, bonus: 1 });
check('Potafast 10+1) → قوس ختامي فقط', parseItemLine('Potafast 10+1)'), { name: 'Potafast', quantity: 10, bonus: 1 });
check('Pandev 40 بلا قوس ولا وحدة → لا حسم (تركيز)', parseItemLine('Pandev 40'), null);
check('بلا شكل كمية صريح ⇒ null (الموديل يقرّر)', parseItemLine('Pandev 40'), null);
check('تركيز عشري يبقى', parseItemLine('Digoxin 0.125mg (3)'), { name: 'Digoxin 0.125mg', quantity: 3, bonus: null });

console.log('\n── الصور السبع ──');
check('1) الشعلة / ص. الماسة الثمينة', run(
  'الشعلة\nص. الماسة الثمينة\n\nAzitro tap 500.   50+5p',
  [{ item: 'Azitro tap 500', quantity: 50, bonus: 5, pharmacy: 'الماسة الثمينة', area: null }],
), [{ item: 'Azitro tap 500', quantity: 50, bonus: 5, pharmacy: 'الماسة الثمينة', area: 'الشعلة', warehouse: undefined }]);

check('2) الحرية / ص. العترة / مذخر الناقوس', run(
  'الحرية\nص. العترة\n\ncandexil 10 p\n\nمذخر الناقوس',
  [{ item: 'candexil', quantity: 10, pharmacy: 'الحرية ص. العترة', area: null, warehouse: 'الناقوس' }],
), [{ item: 'candexil', quantity: 10, bonus: 0, pharmacy: 'العترة', area: 'الحرية', warehouse: 'الناقوس' }]);

check('3) المنصور / ص ابن النفيس / تم التجهيز من مذخر اسبرين', run(
  'المنصور\nص ابن النفيس\nPandev 40(10)\nتم التجهيز من مذخر اسبرين',
  [{ item: 'Pandev 40', quantity: 10, pharmacy: 'المنصور ص ابن النفيس', area: 'المنصور', warehouse: 'اسبرين' }],
), [{ item: 'Pandev 40', quantity: 10, bonus: 0, pharmacy: 'ابن النفيس', area: 'المنصور', warehouse: 'اسبرين' }]);

check('4) ابو غريب خان ضاري / ص دار الحكمة (+ Devit)', run(
  'ابو غريب خان ضاري\nص دار الحكمة\nDevit50(5)\nDevit5(5)\nGetamisin 10amp (10)\nAzitro tab 500 (10)\nPandev20(30)\nمذخر الكندي',
  [
    { item: 'Devit50(5)', quantity: 5, pharmacy: 'ابو غريب', area: 'خان ضاري', warehouse: 'الكندي' },
    { item: 'Devit5(5)', quantity: 5, pharmacy: 'ابو غريب', area: 'خان ضاري', warehouse: 'الكندي' },
    { item: 'Getamisin 10amp', quantity: 10, pharmacy: 'ابو غريب', area: 'خان ضاري', warehouse: 'الكندي' },
    { item: 'Azitro tab 500', quantity: 10, pharmacy: 'ابو غريب', area: 'خان ضاري', warehouse: 'الكندي' },
    { item: 'Pandev20', quantity: 30, pharmacy: 'ابو غريب', area: 'خان ضاري', warehouse: 'الكندي' },
  ],
).map(r => [r.item, r.quantity, r.pharmacy, r.area]), [
  ['Devit 50', 5, 'دار الحكمة', 'ابو غريب خان ضاري'],
  ['Devit 5', 5, 'دار الحكمة', 'ابو غريب خان ضاري'],
  ['Getamisin 10amp', 10, 'دار الحكمة', 'ابو غريب خان ضاري'],
  ['Azitro tab 500', 10, 'دار الحكمة', 'ابو غريب خان ضاري'],
  ['Pandev 20', 30, 'دار الحكمة', 'ابو غريب خان ضاري'],
]);

check('5) العامرية / ص قمر الثلج / مذخر اوزون / pandev 20 (5)', run(
  'العامرية\nص قمر الثلج\nمذخر اوزون\npandev 20 (5)',
  [{ item: 'pandev', quantity: 20, bonus: 5, pharmacy: 'قمر الثلج', area: 'العامريه', warehouse: 'اوزون' }],
), [{ item: 'pandev 20', quantity: 5, bonus: 0, pharmacy: 'قمر الثلج', area: 'العامرية', warehouse: 'اوزون' }]);

check('6) Devit 50,000 (20)', run(
  'العامرية\nص قمر الثلج\nDevit 50,000 (20)',
  [{ item: 'Devit 50,000', quantity: 20, pharmacy: 'قمر الثلج', area: 'العامريه' }],
).map(r => [r.item, r.quantity, r.area]), [['Devit 50000', 20, 'العامرية']]);

check('7) ص شمس الرواسي / دواء الكندي / منطقة الامين', run(
  'ص شمس الرواسي\nدواء الكندي\nمنطقة الامين\npandev 40mg(10p)',
  [{ item: 'Pandev 40mg', quantity: null, pharmacy: 'شمس الرواسي دواء الكندي', area: 'الامين' }],
), [{ item: 'pandev 40mg', quantity: 10, bonus: 0, pharmacy: 'شمس الرواسي', area: 'الامين', warehouse: 'الكندي' }]);

console.log('\n── حالات لا يجوز أن تتغيّر ──');
check('سطر واحد «سر الدواء/ الحارثية» بلا «ص» ⇒ لا حسم (الموديل)', parseOrderText('طلبيه\nسر الدواء/ الحارثية\nPantactive40.  50\nمذخر الناقوس').header,
  { pharmacy: null, area: null, warehouse: 'الناقوس', pharmacyLines: 0 });
check('«ص النور / الكرخ» في سطر واحد', parseOrderText('طلبية\nص النور / الكرخ\nبانادول 5 علبة').header,
  { pharmacy: 'النور', area: 'الكرخ', warehouse: null, pharmacyLines: 1 });
check('«طلبية صيدلية النور» ملتصقة', parseOrderText('طلبية صيدلية النور\nالكرخ\nبانادول علبتين').header,
  { pharmacy: 'النور', area: 'الكرخ', warehouse: null, pharmacyLines: 1 });
// 2026-11-18: آخر سطر عربي بعد الأصناف = المذخر (بتأكيد صاحب المشروع) — فلا يصير منطقة،
// وصنف عربي بلا كمية في الذيل يُقرأ مذخراً (ثمن مقبول يراه المراجِع).
check('سطر عربي في الذيل لا يصير منطقة (بل مذخراً)', parseOrderText('ص النور\nAmoxil 500 (5)\nبانادول').header,
  { pharmacy: 'النور', area: null, warehouse: 'بانادول', pharmacyLines: 1 });
check('سطر عربي بعد الأصناف ليس الأخير ⇒ لا مذخر', parseOrderText('ص النور\nAmoxil 500 (5)\nبانادول\nPandev (3)').header.warehouse, null);
check('صيدليتان في رسالة واحدة ⇒ لا حسم', parseOrderText('ص النور\nAmoxil (5)\nص الشفاء\nPandev (3)').header,
  { pharmacy: null, area: null, warehouse: null, pharmacyLines: 2 });
check('«صباح» ليست بادئة «ص»', parseOrderText('صباح الخير\nAmoxil (5)').header.pharmacy, null);
check('مذخر معروف بلا كلمة «مذخر»', parseOrderText('الحرية\nص العترة\nدواء الكندي\nPandev (3)').header,
  { pharmacy: 'العترة', area: 'الحرية', warehouse: 'الكندي', pharmacyLines: 1 });
check('مذخر من دفتر رصيد المذاخر', parseOrderText('الحرية\nص العترة\nالنهرين\nPandev (3)', { isKnownWarehouse: t => t === 'النهرين' }).header,
  { pharmacy: 'العترة', area: 'الحرية', warehouse: 'النهرين', pharmacyLines: 1 });

console.log('\n── العلامة + الجرعة المختصرة (Devit 50 = 50,000) ──');
const { brandDoseFallback } = await import('../server/modules/orders/orders.service.js');
// أسماء الكتالوج الفعلية كما في صفحة «الايتمات» بالسوبر أدمن (2026-10-19).
const cat = [
  { id: 1, name: 'DEVIT 3 50.000IU 8CAP' }, { id: 2, name: 'DEVIT 3 5000 I.U' },
  { id: 6, name: 'DEVIT 3 10.000IU 30CAP' }, { id: 7, name: 'DEVIT 3 300.000IU 1AMP' },
  { id: 8, name: 'DEVIT-3 ORAL DAMLA, 15ML' },
  { id: 3, name: 'Pandev 20mg' }, { id: 4, name: 'Pandev 40mg' }, { id: 5, name: 'Candexil plus' },
];
const fb = (n) => { const r = brandDoseFallback(n, cat); return r && [r.confidence, r.canonicalItem?.id ?? null]; };
check('Devit 50 ← 50.000IU', fb('Devit 50'), ['high', 1]);
check('Devit 5 ← 5000', fb('Devit 5'), ['high', 2]);
check('Devit 10 ← 10.000IU', fb('Devit 10'), ['high', 6]);
check('Devit 300 ← 300.000IU', fb('Devit 300'), ['high', 7]);
check('Devit 50000 ← 50.000IU', fb('Devit 50000'), ['high', 1]);
check('Devit 50,000 ← 50.000IU', fb('Devit 50,000'), ['high', 1]);
check('Devit 3 50 (رقم العلامة يُتجاهل)', fb('Devit 3 50'), ['high', 1]);
check('خطأ إملائي: Divit 10', fb('Divit 10'), ['high', 6]);
check('خطأ إملائي: Devet 300', fb('Devet 300'), ['high', 7]);
check('Devit drops ← DAMLA', fb('Devit drops'), ['high', 8]);
check('Devit بلا جرعة ⇒ اقتراحات بلا ربط', fb('Devit'), ['medium', null]);
check('Devit 20 جرعة غير موجودة ⇒ لا ربط', fb('Devit 20'), ['medium', null]);
check('Pandev 80 جرعة غير موجودة ⇒ لا ربط', fb('Pandev 80'), ['medium', null]);
check('علامة غير موجودة ⇒ null', fb('Zinnat 500'), null);
const cat2 = [{ id: 20, name: 'Azitro 500mg Tab' }, { id: 21, name: 'AZITRO Susp 200mg/5ml' }];
check('Azitro sus ← AZITRO Susp', brandDoseFallback('Azitro sus', cat2)?.canonicalItem?.id, 21);
check('Azitro tab 500 ← Tab', brandDoseFallback('Azitro tab 500', cat2)?.canonicalItem?.id, 20);
check('Azitro بلا جرعة ولا شكل ⇒ لا ربط', brandDoseFallback('Azitro', cat2)?.confidence, 'medium');
// [vowel-skel] ذي قار 2026-11-23: «Senral 500mg» والكتالوج «Sineral 500 mg» — حروف العلة
// وحدها تختلف (SNRL). علامتان بنفس الهيكل ⇒ لا ربط.
const catSkel = [{ id: 30, name: 'Sineral 500 mg' }, { id: 31, name: 'Senna 10mg' }, { id: 32, name: 'Sinert 5mg' }];
check('Senral 500mg ← Sineral 500 mg', brandDoseFallback('Senral 500mg', catSkel)?.canonicalItem?.id, 30);
check('Senral 250mg جرعة غير موجودة ⇒ لا ربط', brandDoseFallback('Senral 250mg', catSkel)?.canonicalItem?.id ?? null, null);
check('هيكل مشترك بين علامتين ⇒ لا ربط', brandDoseFallback('Senral 500mg', [...catSkel, { id: 33, name: 'Saneral 500mg' }])?.canonicalItem?.id ?? null, null);
check('Pondav 20 ← Pandev 20mg (هيكل PNDV + جرعة)', brandDoseFallback('Pondav 20', cat)?.canonicalItem?.id, 3);
// [1214] صاحب المشروع طلب ربط «Ostern» ← Osetron بلا جرعة: علامة ≥6 أحرف بهيكل فريد في الكتالوج تُربط.
check('Senral بلا جرعة ← Sineral (علامة ≥6، هيكل فريد) [1214]', brandDoseFallback('Senral', catSkel)?.canonicalItem?.id, 30);
check('Senal (5 أحرف) بلا جرعة ⇒ لا توسيع بالهيكل', brandDoseFallback('Senal', catSkel), null);
// [/vowel-skel]

console.log('\n── الجرعة المركّبة (400/57 = 457) ──');
// الطلبيتان #139/#141 (2026-10-31): الفاتورة «Amoklavin-BID 400/57mg deva»، والكتالوج
// بأسماء ملف الكوديشن (test-manual-duplicates).
const cat3 = [
  { id: 30, name: 'AMOKLAVIN BID 625 500 125MG 10CAP' },
  { id: 31, name: 'AMOKLAVIN BID 1000MG 10TAB' },
  { id: 32, name: 'AMOKLAVIN BID 457MG SYRUP' },
];
const fb3 = (n, c = cat3) => { const r = brandDoseFallback(n, c); return r && [r.confidence, r.canonicalItem?.id ?? null]; };
check('400/57mg deva ← 457MG SYRUP', fb3('Amoklavin-BID 400/57mg deva'), ['high', 32]);
check('875/125 ← 1000MG', fb3('Amoklavin 875/125mg'), ['high', 31]);
check('500/125 ← 625 500 125MG', fb3('Amoklavin 500/125'), ['high', 30]);
check('العكس: 457 ← 400/57MG SUSP', fb3('Amoklavin 457',
  [{ id: 33, name: 'AMOKLAVIN BID 400/57MG SUSP' }, { id: 31, name: 'AMOKLAVIN BID 1000MG 10TAB' }]), ['high', 33]);
check('200mg/5ml تركيز لا مكوّنان (ليس 205)', fb3('Zoxan 200mg/5ml',
  [{ id: 40, name: 'ZOXAN 205MG TAB' }, { id: 41, name: 'ZOXAN 100MG TAB' }]), ['medium', null]);
const sizes = brandDoseFallback('Amoklavin-BID 400/57mg', [
  { id: 34, name: 'AMOKLAVIN BID 457MG SYRUP 70ML' }, { id: 35, name: 'AMOKLAVIN BID 457MG SYRUP 35ML' },
  { id: 31, name: 'AMOKLAVIN BID 1000MG 10TAB' },
]);
check('حجمان لنفس الجرعة ⇒ لا ربط، والمرشّحان هما الحجمان',
  [sizes.confidence, sizes.candidates.map(c => c.id).join(',')], ['medium', '34,35']);

console.log('\n── المذاخر ──');
const { findKnownWarehouse, cleanWarehouseName } = await import('../server/modules/orders/order-text-parse.js');
check('ملاحظة بعد المذخر تُقصّ', cleanWarehouseName('الناقوس بسبب عدم الانضمام الى ميركاتو'), 'الناقوس');
check('مذخر مجهول + ملاحظة', cleanWarehouseName('النهرين بسبب عدم الانضمام'), 'النهرين');
check('العناية ← العناية الطبية', findKnownWarehouse('العنايه'), 'العناية الطبية');
check('الفصول ← الفصول الاربعة', findKnownWarehouse('الفصول'), 'الفصول الاربعة');
check('خطأ إملائي بسيط: الناقوص', findKnownWarehouse('الناقوص'), 'الناقوس');
check('مذخران: الأول يغلب', cleanWarehouseName('اوزون او الناقوس'), 'اوزون');
check('طلبية الناقوس كاملة', run(
  'الحارثية\nص محمود وضاح\nColastin 20(30)\nVazkor5(30)\nتجهز ترانزيت من مذخر الناقوس بسبب عدم الانضمام الى ميركاتو',
  [
    { item: 'Colastin 20', quantity: 30, pharmacy: 'محمود وضاح', area: 'الحارثية', warehouse: 'الناقوس بسبب عدم الانضمام الى ميركاتو' },
    { item: 'Vazkor 5', quantity: 30, pharmacy: 'محمود وضاح', area: 'الحارثية', warehouse: 'الناقوس بسبب عدم الانضمام الى ميركاتو' },
  ],
).map(r => [r.item, r.quantity, r.pharmacy, r.area, r.warehouse]), [
  ['Colastin 20', 30, 'محمود وضاح', 'الحارثية', 'الناقوس'],
  ['Vazkor 5', 30, 'محمود وضاح', 'الحارثية', 'الناقوس'],
]);
check('سطر مذاخر بعد الأصناف ليس صنفاً (الصورة 10)', run(
  'ابو غريب\nص جوهرة خان ضاري\nAzitro sus (10)\nتجهز ترانزيت من مذخر التفاح الاخضر\nسنايا اسبرين منارة',
  [
    { item: 'Azitro sus', quantity: 10, pharmacy: 'جوهرة خان ضاري', area: 'ابو غريب', warehouse: 'التفاح الاخضر' },
    { item: 'سنايا اسبرين', quantity: null, pharmacy: 'جوهرة خان ضاري', area: 'ابو غريب', warehouse: 'التفاح الاخضر' },
  ],
).map(r => [r.item, r.quantity, r.pharmacy, r.area, r.warehouse]), [
  ['Azitro sus', 10, 'جوهرة خان ضاري', 'ابو غريب', 'التفاح الاخضر'],
]);
check('«اسبرين 10 علبة» دواء حقيقي يبقى', run('ص النور\nاسبرين 10 علبة',
  [{ item: 'اسبرين', quantity: 10, pharmacy: 'النور' }]).map(r => r.item), ['اسبرين']);
check('مذخر الموديل بلا سطر واضح يُنظَّف', run('Colastin 20(30)',
  [{ item: 'Colastin 20', quantity: 30, warehouse: 'مذخر طريق السلام لعدم وجود' }]).map(r => r.warehouse), ['طريق السلام']);
check('سطر «اوزون» وحده = مذخر', parseOrderText('العامرية\nص قمر الثلج\nاوزون\npandev 20 (5)').header,
  { pharmacy: 'قمر الثلج', area: 'العامرية', warehouse: 'اوزون', pharmacyLines: 1 });

// ── قاعدة المناطق (2026-10-19): «مدينة الصدر / هيثم عكلة حنو» بلا «ص» (الطلبية #80) ──
const AREAS = new Map([['مدينه الصدر', 'مدينة الصدر'], ['الاورفلي', 'مدينة الصدر'], ['الداخل', 'مدينة الصدر'], ['الحريه', 'الحرية']]);
const areaOf = (t) => AREAS.get(String(t).trim().replace(/ة/g, 'ه')) ?? null;
check('منطقة مسجّلة بلا «ص» ⇒ السطر الآخر صيدلية (#80)',
  parseOrderText('مدينة الصدر\nهيثم عكلة حنو\nCandexil 16/12.5 (10)\nمذخر العهد الجديد', { areaOf }).header,
  { pharmacy: 'هيثم عكلة حنو', area: 'مدينة الصدر', warehouse: 'العهد الجديد', pharmacyLines: 1 });
check('اسم مدموج («الاورفلي») ⇒ مدينة الصدر',
  parseOrderText('الاورفلي\nص النور\nPandev (3)', { areaOf }).header.area, 'مدينة الصدر');
check('بلا «ص» وسطران غير منطقة ⇒ لا حسم (الموديل)',
  parseOrderText('مدينة الصدر\nهيثم عكلة\nالعهد الجديد\nCandexil (10)', { areaOf }).header.pharmacy, null);
check('#80 كاملة: الموديل قلب الصيدلية والمنطقة', run(
  'مدينة الصدر\nهيثم عكلة حنو\nCandexil 16/12.5 (10)\nمذخر العهد الجديد',
  [{ item: 'Candexil plus', quantity: 10, pharmacy: 'مدينة الصدر', area: null, warehouse: 'العهد الجديد' }],
  { areaOf },
).map(r => [r.pharmacy, r.area]), [['هيثم عكلة حنو', 'مدينة الصدر']]);

// ── كروب الديوانية (2026-11-17، الطلبية #219): «ق» = قطعة، «م.» = مذخر، سهم يفصل الحقلين ──
// ذهبت للذكاء لأن «20 ق» لم تُعرف كمية، وقُرئ «م. الضامن ⬅️» منطقةً.
check('Nasomista 20 ق → كمية 20', parseItemLine('Nasomista 20 ق'), { name: 'Nasomista', quantity: 20, bonus: null });
check('Nasomista 5 قطعة', parseItemLine('Nasomista 5 قطعة'), { name: 'Nasomista', quantity: 5, bonus: null });
check('#219: م. الضامن ⬅️ ص. علاء عبد الحسن + سطر الطبيب',
  parseOrderText('Nasomista 20 ق\nم. الضامن ⬅️ ص. علاء عبد الحسن\n( الدكتور محمد سعيد )'),
  { header: { pharmacy: 'علاء عبد الحسن', area: null, warehouse: 'الضامن', pharmacyLines: 1 }, itemLines: ['Nasomista 20 ق'] });
check('«م. الضامن ص. علاء» بلا سهم، والطبيب قبل الأصناف لا يصير مذخراً',
  parseOrderText('م. الضامن ص. علاء عبد الحسن\n( الدكتور محمد سعيد )\nNasomista 20 ق').header,
  { pharmacy: 'علاء عبد الحسن', area: null, warehouse: 'الضامن', pharmacyLines: 1 });
check('«د. علي» سطر طبيب لا منطقة', parseOrderText('ص النور\nد. علي حسين\nPandev (3)').header,
  { pharmacy: 'النور', area: null, warehouse: null, pharmacyLines: 1 });
check('«منصور» ليست بادئة «م»', parseOrderText('منصور\nص النور\nPandev (3)').header.area, 'منصور');

// ── كروب الديوانية #220 (2026-11-17): الكمية في سطر وحدها، و«5 amp» حجم العبوة لا الكمية ──
// ذهبت للذكاء فقرأ «5» كمية والصحيح 10؛ وسطر «@رقم» (إشارة واتساب) كان يُعدّ صنفاً.
const T220 = 'Amikavir. 5 amp\n10 قطعة\nصيدلية الولاية\nمذخر الضامن\n@244168991453375';
check('#220: سطر «10 قطعة» يلتصق بصنفه والإشارة تُتجاهل', parseOrderText(T220),
  { header: { pharmacy: 'الولاية', area: null, warehouse: 'الضامن', pharmacyLines: 1 }, itemLines: ['Amikavir. 5 amp (10)'] });
check('#220: الاسم يحتفظ بـ«5 amp» والكمية 10', parseItemLine('Amikavir. 5 amp (10)'), { name: 'Amikavir 5 amp', quantity: 10, bonus: null });
check('#220: قراءة الموديل (5) تُصحَّح إلى 10', run(T220,
  [{ item: 'Amikavir', quantity: 5, pharmacy: 'الولاية', area: null, warehouse: 'الضامن' }]).map(r => [r.item, r.quantity]),
  [['Amikavir 5 amp', 10]]);
check('سطر كمية بعد صنف كميته صريحة لا يلتصق', parseOrderText('ص النور\nPandev (3)\n10').itemLines, ['Pandev (3)', '10']);
check('«10+2 علبة» وحدها = كمية وبونص', parseOrderText('ص النور\nPandev 40\n10+2 علبة').itemLines, ['Pandev 40 (10+2)']);
const cat220 = [{ id: 1, name: 'Amikaver 500mg 2ml 5 amp' }, { id: 2, name: 'Amikaver 500mg 2ml 1 amp' }];
check('#220: «Amikavir 5 amp» ← حجم 5 amp (عدد العبوة يحسم)', brandDoseFallback('Amikavir 5 amp', cat220)?.canonicalItem?.id, 1);
check('«Amikavir 1 amp» ← حجم 1 amp', brandDoseFallback('Amikavir 1 amp', cat220)?.canonicalItem?.id, 2);
check('«Amikavir» بلا عدد ⇒ لا ربط', brandDoseFallback('Amikavir', cat220)?.confidence, 'medium');
check('عدد لا يطابق أي حجم ⇒ لا ربط', brandDoseFallback('Amikavir 10 amp', cat220)?.confidence, 'medium');

// ── كروب الديوانية #228 (2026-11-17): صورة + كابشن، «ع 10» الوحدة قبل الرقم، بدائل مذخر بـ«او» ──
// قُرئت الصيدلية «م . ضرغام» والمنطقة «الخليج» (بديل مذخر) والمذخر فارغاً.
const T228 = 'Amoklavin 625\nع 10\nAmoklavin 457\nع 10\nص احمد الشيباني\nم الضرغام او الخليج او الضامن\n@244168991453375';
check('#228: الترويسة والأصناف من النص', parseOrderText(T228),
  { header: { pharmacy: 'احمد الشيباني', area: null, warehouse: 'الضرغام', pharmacyLines: 1 }, itemLines: ['Amoklavin 625 (10)', 'Amoklavin 457 (10)'] });
check('«Amoklavin 625 ع 10» في سطر واحد', parseItemLine('Amoklavin 625 ع 10'), { name: 'Amoklavin 625', quantity: 10, bonus: null });
check('«مذخر اوزون او الناقوس» ← الأول', cleanWarehouseName('الضرغام او الخليج'), 'الضرغام');
const img228 = () => [
  { item: 'AMOKLAVIN BID 625 500 125MG 10CAP', quantity: 10, pharmacy: 'م . ضرغام', area: 'حي الخليج', _areaRaw: 'الخليج', warehouse: null },
  { item: 'AMOKLAVIN BID 457MG SYRUP', quantity: 10, pharmacy: 'م . ضرغام', area: 'الخليج', warehouse: null },
];
check('#228 صورة: الكابشن يحسم الصيدلية والمذخر ويمسح منطقة البديل، والأصناف تبقى',
  reconcileRowsWithText(img228(), T228, { headerOnly: true }).map(r => [r.item, r.quantity, r.pharmacy, r.area, r.warehouse]), [
    ['AMOKLAVIN BID 625 500 125MG 10CAP', 10, 'احمد الشيباني', null, 'الضرغام'],
    ['AMOKLAVIN BID 457MG SYRUP', 10, 'احمد الشيباني', null, 'الضرغام'],
  ]);
check('منطقة الموديل غير المذكورة في سطر المذخر تبقى', run('ص النور\nم الضامن\nPandev (3)',
  [{ item: 'Pandev', quantity: 3, pharmacy: 'النور', area: 'الحرية' }]).map(r => r.area), ['الحرية']);

// 2026-11-18: كابشن صورة يُقرأ وحده كنصّ حين «تحليل الصور» مطفأ (كروب ديوانية مكتب النسق)
{
  const cap = 'Amoklavin ES\n30 قطعة\nصيدلية البدوية\nترانزيت من مذخر الغدير\n@9647812345678\nالى الدكتور سعد عباس جوده';
  const { header, itemLines } = parseOrderText(cap);
  check('كابشن صورة: ترويسة', { pharmacy: header.pharmacy, warehouse: header.warehouse }, { pharmacy: 'البدوية', warehouse: 'الغدير' });
  check('كابشن صورة: الصنف والكمية', itemLines.map(parseItemLine), [{ name: 'Amoklavin ES', quantity: 30, bonus: null }]);
}

// 2026-11-18: كروب Basra nasq — «عدد 10» سطراً وحده تحت الصنف (المحلل وحده رفضه فضاعت الطلبية)
{
  const t = 'ص زهراء هاشم رشيد\nDaytrix im\nعدد 10\nWinfast\nعدد 5';
  const { header, itemLines } = parseOrderText(t);
  check('«عدد N»: الصيدلية', header.pharmacy, 'زهراء هاشم رشيد');
  check('«عدد N»: الأصناف والكميات', itemLines.map(parseItemLine),
    [{ name: 'Daytrix im', quantity: 10, bonus: null }, { name: 'Winfast', quantity: 5, bonus: null }]);
  check('«سيادة» في الذيل بلا «مذخر» = المذخر', parseOrderText(t + '\nسيادة').header.warehouse, 'سيادة');
  check('ذيل مجاملة «شكرا» ليس مذخراً', parseOrderText(t + '\nشكرا').header.warehouse, null);
  check('ذيل «تسليم باجر» ليس مذخراً', parseOrderText(t + '\nتسليم باجر').header.warehouse, null);
  check('«مذخر» صريح يغلب الذيل', parseOrderText('ص النور\nمذخر الضامن\nPandev (3)\nسيادة').header.warehouse, 'الضامن');
  check('«Pandev 40 10 عدد» في سطر واحد', parseItemLine('Pandev 40 10 عدد'), { name: 'Pandev 40', quantity: 10, bonus: null });
}

// 2026-11-19: كروب البصرة (المرسل Murtadha Khalid) — «عدد50قطعة» الرقم بين وحدتين ملتصقاً بهما.
// رُفعت «للمراجعة» بكمية فارغة والاسم يحمل «عدد50قطعة» فلم يُربط الصنف.
{
  const t = 'Amikaver 5 amp عدد50قطعة\nDikloron gel عدد30قطعة\nص الارض الطيبة\nم سيادة';
  const { header, itemLines } = parseOrderText(t);
  check('البصرة: الترويسة', { pharmacy: header.pharmacy, warehouse: header.warehouse }, { pharmacy: 'الارض الطيبة', warehouse: 'سيادة' });
  check('البصرة: الأصناف والكميات', itemLines.map(parseItemLine), [
    { name: 'Amikaver 5 amp', quantity: 50, bonus: null },
    { name: 'Dikloron gel', quantity: 30, bonus: null },
  ]);
  check('صفوف المراجعة القديمة تُشفى عند الفتح', run(t, [
    { item: 'Amikaver 5 amp عدد50قطعة', quantity: null, pharmacy: 'الارض الطيبة', warehouse: 'سيادة' },
    { item: 'Dikloron gel عدد30قطعة', quantity: null, pharmacy: 'الارض الطيبة', warehouse: 'سيادة' },
  ]).map(r => [r.item, r.quantity]), [['Amikaver 5 amp', 50], ['Dikloron gel', 30]]);
  check('«عدد 50 قطعة» بمسافات', parseItemLine('Pandev 40 عدد 50 قطعة'), { name: 'Pandev 40', quantity: 50, bonus: null });
  const catB = [{ id: 1, name: 'Amikaver 500mg 2ml 5 amp' }, { id: 2, name: 'Amikaver 500mg 2ml 1 amp' },
    { id: 3, name: 'Dikloron 50 g Gel' }, { id: 4, name: 'Dikloron 75mg 3ml 5 amp' }, { id: 5, name: 'Dikloron 50mg 20 tab' }];
  check('«Amikaver 5 amp» ← Amikaver 500mg 2ml 5 amp', brandDoseFallback('Amikaver 5 amp', catB)?.canonicalItem?.id, 1);
  check('«Dikloron gel» ← Dikloron 50 g Gel', brandDoseFallback('Dikloron gel', catB)?.canonicalItem?.id, 3);
}

// 2026-11-21: كروب «مكتب النسق _ ميسان» (المحلل وحده) — الكمية ووحدتها قبل اسم عربي.
// parseItemLine كان يُعيد null ⇒ المحلل يرفض، وقراءة المراجعة تشترط اسماً لاتينياً ⇒ ضاعت الأربع.
{
  const cases = [
    ['10 ق تينتيز\nص ابن سينا النموذجيه\nد نائل حسين\nم ابن سينا',
      { pharmacy: 'ابن سينا النموذجيه', warehouse: 'ابن سينا' }, [{ name: 'تينتيز', quantity: 10, bonus: null }]],
    ['10 ق جيرولين\nص ابن سينا النموذجيه\nم ابن سينا\nد نائل',
      { pharmacy: 'ابن سينا النموذجيه', warehouse: 'ابن سينا' }, [{ name: 'جيرولين', quantity: 10, bonus: null }]],
    ['50 ق ديتركس iv\nص القمر\nد عصام صدام\nمذخر الصيدلي\n@~حيدر عبدالله',
      { pharmacy: 'القمر', warehouse: 'الصيدلي' }, [{ name: 'ديتركس iv', quantity: 50, bonus: null }]],
    ['20 ق سيكوسيتام شراب\nص للحسنين\nمذخر المعتصم\n@~حيدر عبدالله',
      { pharmacy: 'للحسنين', warehouse: 'المعتصم' }, [{ name: 'سيكوسيتام شراب', quantity: 20, bonus: null }]],
  ];
  for (const [t, head, items] of cases) {
    const { header, itemLines } = parseOrderText(t);
    check(`ميسان: ترويسة «${items[0].name}»`, { pharmacy: header.pharmacy, warehouse: header.warehouse }, head);
    check(`ميسان: صنف «${items[0].name}»`, itemLines.map(parseItemLine), items);
  }
  check('«10+1 ق Pandev» بونص قبل الاسم', parseItemLine('10+1 ق Pandev'), { name: 'Pandev', quantity: 10, bonus: 1 });
  check('«10+1 Pandev» بونص بلا وحدة', parseItemLine('10+1 Pandev'), { name: 'Pandev', quantity: 10, bonus: 1 });
  check('«10 علبة بانادول»', parseItemLine('10 علبة بانادول'), { name: 'بانادول', quantity: 10, bonus: null });
  check('رقم وحده أول السطر بلا وحدة ⇒ لا حسم', parseItemLine('5 FU cream'), null);
  check('«10 pandev» لا تُقرأ «p» وحدة', parseItemLine('10 pandev'), null);
  check('«10 ق Amikavir 5 amp» حجم العبوة يبقى بالاسم', parseItemLine('10 ق Amikavir 5 amp'), { name: 'Amikavir 5 amp', quantity: 10, bonus: null });
}

// 2026-11-21: الاسم العربي ← ايتم الكتالوج اللاتيني بهيكل الحروف الساكنة (كروب ميسان).
{
  const { arabicSkeleton, latinSkeletons } = await import('../server/lib/drugSkeleton.js');
  check('هيكل «ديتركس» = DTRKS', arabicSkeleton('ديتركس'), 'DTRKS');
  check('«daytrix» يحوي DTRKS (x = كس)', latinSkeletons('daytrix').has('DTRKS'), true);
  check('«sycocetam» = SKSTM (c قبل e = س)', latinSkeletons('sycocetam').has('SKSTM'), true);
  check('«gerolin»: g قبل e = ج', latinSkeletons('gerolin').has(arabicSkeleton('جيرولين')), true);
  const cat = [
    { id: 1, name: 'DAYTRIX ( CEFTRIAXONE ) 1G IM' }, { id: 2, name: 'DAYTRIX ( CEFTRIAXONE ) 1G IV' },
    { id: 3, name: 'SYCOCETAM SYRUP' }, { id: 4, name: 'SYCOCETAM 500MG TAB' },
    // الاسمان الحقيقيان من كتالوج الإنتاج (لقطة صاحب المشروع): «تينتيز» = Tinnitus.
    { id: 5, name: 'Tinnitus Ellez 30 cap' }, { id: 6, name: 'Gerolin 500mg' },
    { id: 7, name: 'Zantac 150mg' }, { id: 8, name: 'Panadol extra' }, { id: 9, name: 'Rosuvastatin 10mg' },
  ];
  const link = (n, c = cat) => { const r = brandDoseFallback(n, c); return r?.confidence === 'high' ? r.canonicalItem.id : null; };
  check('«ديتركس iv» ← DAYTRIX IV', link('ديتركس iv'), 2);
  check('«ديتركس im» ← DAYTRIX IM', link('ديتركس im'), 1);
  check('«ديتركس» بلا طريقة إعطاء ⇒ لا ربط (IM أو IV)', link('ديتركس'), null);
  check('«ديتركس» بلا ربط لكن باقتراحين', brandDoseFallback('ديتركس', cat)?.suggestions?.map(s => s.id), [1, 2]);
  check('«سيكوسيتام شراب» ← SYCOCETAM SYRUP', link('سيكوسيتام شراب'), 3);
  check('«شراب سيكوسيتام» (الشكل أولاً)', link('شراب سيكوسيتام'), 3);
  check('«تينتيز» ← Tinnitus Ellez (s آخر الكلمة = ز)', link('تينتيز'), 5);
  check('«جيرولين» ← Gerolin 500mg', link('جيرولين'), 6);
  check('«زنتاك» ← Zantac', link('زنتاك'), 7);
  check('«بانادول» ← Panadol', link('بانادول'), 8);
  check('«روزوفاستاتين» (s بين صائتين = ز)', link('روزوفاستاتين'), 9);
  check('علامتان لاتينيتان بنفس الهيكل ⇒ لا ربط', link('ديتركس iv', [...cat, { id: 10, name: 'DETRAX 5MG' }]), null);
  check('فرق حرف ⇒ اقتراح بلا ربط', [link('سيكوسيتان'), brandDoseFallback('سيكوسيتان', cat)?.suggestions?.[0]?.id], [null, 3]);
  check('كلمة عربية قصيرة «النور» ⇒ لا شيء', brandDoseFallback('النور', cat), null);
  check('اللاتيني «Daytrix iv» يُحسم بطريقة الإعطاء أيضاً', link('Daytrix iv'), 2);
  check('«Daytrix iv» لا يُربط بـIM وحده', link('Daytrix iv', [cat[0]]), null);
}

// 2026-11-21: طلبية كربلاء (Ali Aziz Shihab) — الكمية بوحدتها بين العلامة والجرعة، و1g = 1000.
{
  const t = 'Amoklavin 20p 1g\nAmoklavin 20p 625\nصيدلية جود كربلاء\nتم التوفير من قبل الصيدلاني';
  const { header, itemLines } = parseOrderText(t);
  check('كربلاء: الصيدلية', header.pharmacy, 'جود كربلاء');
  check('كربلاء: الأصناف والكميات', itemLines.map(parseItemLine), [
    { name: 'Amoklavin 1g', quantity: 20, bonus: null },
    { name: 'Amoklavin 625', quantity: 20, bonus: null },
  ]);
  check('كربلاء: صفوف المراجعة المخزّنة تُشفى عند الفتح', run(t, [
    { item: 'Amoklavin 20p 1g', quantity: null, pharmacy: 'جود كربلاء' },
    { item: 'Amoklavin 20p 625', quantity: null, pharmacy: 'جود كربلاء' },
  ]).map(r => [r.item, r.quantity]), [['Amoklavin 1g', 20], ['Amoklavin 625', 20]]);
  check('«Amoklavin 1g» ← 1000MG', fb3('Amoklavin 1g'), ['high', 31]);
  check('«Amoklavin 625» ← 625 500 125MG', fb3('Amoklavin 625'), ['high', 30]);
  check('«Amoklavin (20) 1g» قوس في الوسط', parseItemLine('Amoklavin (20) 1g'), { name: 'Amoklavin 1g', quantity: 20, bonus: null });
  check('«Nasomista 20 ق بخاخ»', parseItemLine('Nasomista 20 ق بخاخ'), { name: 'Nasomista بخاخ', quantity: 20, bonus: null });
  check('«Amoklavin 1g 20p» (الترتيب القديم) يبقى', parseItemLine('Amoklavin 1g 20p'), { name: 'Amoklavin 1g', quantity: 20, bonus: null });
  check('رقم بلا وحدة في الوسط جرعة لا كمية', parseItemLine('Amoklavin 625 1g'), null);
  check('«Pantoprazole 40 Pfizer» لا تُقرأ «P» وحدة', parseItemLine('Pantoprazole 40 Pfizer'), null);
  // صاحب المشروع: «Amoklavin 1g» رُبط خطأً بـ«Amoklavin I.V falkon 1.2g» — 1g = 1000 و1.2g صنف IV آخر.
  const { resolveItemNameSync } = await import('../server/lib/itemResolver.js');
  const { areSimilar } = await import('../server/lib/fuzzyMatch.js');
  const catK = [...cat3, { id: 36, name: 'Amoklavin I.V falkon 1.2g' }, { id: 37, name: 'Amoklavin I.V falkon 600mg' }];
  const ctxK = { catalog: catK, catalogById: new Map(catK.map(c => [c.id, c])), aliasMap: new Map() };
  const resolve = (n) => { const r = resolveItemNameSync(n, ctxK); return [r.confidence, r.canonicalItem?.id ?? null]; };
  check('«Amoklavin 1g» ← BID 1000MG لا falkon 1.2g', resolve('Amoklavin 1g'), ['high', 31]);
  check('«Amoklavin 1.2g iv» ← falkon 1.2g', resolve('Amoklavin 1.2g iv'), ['high', 36]);
  check('«Amoklavin 625» ← 625 500 125MG', resolve('Amoklavin 625'), ['high', 30]);
  check('بديل الجرعة: «Amoklavin 1g» ← 1000MG وحده', fb3('Amoklavin 1g', catK), ['high', 31]);
  check('بديل الجرعة: «Amoklavin 1.2» ← falkon 1.2g', fb3('Amoklavin 1.2', catK), ['high', 36]);
  check('1g ≠ 1.2g', areSimilar('Amoklavin 1g', 'Amoklavin I.V falkon 1.2g'), false);
  check('1.5g ≠ 1g', areSimilar('Vitamin C 1.5g', 'Vitamin C 1g'), false);
  check('2g = 2000mg', areSimilar('Ceftriaxone 2g', 'Ceftriaxone 2000mg'), true);
  check('«gel 50» = «50 g Gel» (الرقم الخام واحد)', areSimilar('Dikloron gel 50', 'Dikloron 50 g Gel'), true);
  check('0.125 ≠ 0.25', areSimilar('Digoxin 0.125mg', 'Digoxin 0.25mg'), false);
  check('«50.000IU» = «50000»', areSimilar('Devit 50.000IU', 'Devit 50000'), true);
  // كربلاء (ياسر): «Moxiblav 312» والكتالوج «moxiblav 312.5mg 5ml» — المندوب يقصّ الكسر.
  const catM = [{ id: 50, name: 'MOXIBLAV 312.5MG/5ML' }, { id: 51, name: 'MOXIBILLIN 250MG/5ML' }, { id: 52, name: 'MOXIBILLIN 125MG/5ML' }];
  const ctxM = { catalog: catM, catalogById: new Map(catM.map(c => [c.id, c])), aliasMap: new Map() };
  check('«Moxiblav 312» ← 312.5MG', [resolveItemNameSync('Moxiblav 312', ctxM).canonicalItem?.id, brandDoseFallback('Moxiblav 312', catM)?.canonicalItem?.id], [50, 50]);
  check('312 = 312.5 (الكسر مقصوص)', areSimilar('Moxiblav 312', 'Moxiblav 312.5mg 5ml'), true);
  check('156 = 156.25', areSimilar('Moxiblav 156', 'MOXIBLAV 156.25MG/5ML'), true);
  check('2 ≠ 2.5 (الفرق > 1%)', areSimilar('Panadol 2', 'Panadol 2.5'), false);
  check('falkon يبقى مستبعداً: 1 ≠ 1.2', [areSimilar('Amoklavin 1', 'Amoklavin I.V falkon 1.2g'), fb3('Amoklavin 1', catK)], [false, ['high', 31]]);
  {
    const t = 'Moxiblav 312\n10 + 6\nالصيدلية العراقية\nم درة لبنان';
    const { header, itemLines } = parseOrderText(t);
    check('ياسر: الترويسة', { pharmacy: header.pharmacy, warehouse: header.warehouse }, { pharmacy: 'العراقية', warehouse: 'درة لبنان' });
    check('ياسر: «10 + 6» سطراً وحده', itemLines.map(parseItemLine), [{ name: 'Moxiblav 312', quantity: 10, bonus: 6 }]);
  }
  check('جملة فايبر «… 30 قطعة عن طريق مذخر …» ليست كمية وسطى',
    parseItemLine('تم سحب amoklavine 1g 30 قطعة عن طريق مذخر ادوية ارض البنفسج'), null);
  check('«Daytrix 10p 1g IV» ذيل كلمتين', parseItemLine('Daytrix 10p 1g IV'), { name: 'Daytrix 1g IV', quantity: 10, bonus: null });
}

// ─── 2026-11-23: طلبيات البصرة/ميسان التي قُرئت خطأً ─────────────────────────
{
  const h1 = parseOrderText('تم تجهيز صيدلية الفيحاء Amuklavin 625mg\nعدد 50');
  check('«تم تجهيز صيدلية الفيحاء Amuklavin 625mg ⏎ عدد 50»: الصيدلية من سطر الصنف',
    [h1.header.pharmacy, h1.itemLines.map(l => parseItemLine(l))], ['الفيحاء', [{ name: 'Amuklavin 625mg', quantity: 50, bonus: null }]]);
  const h2 = parseOrderText('عدد Bleedaceas amp 20\nص الكوثر النموذجية م ساوة');
  check('«ص الكوثر النموذجية م ساوة»: المذخر ينفصل عن الصيدلية',
    { pharmacy: h2.header.pharmacy, warehouse: h2.header.warehouse }, { pharmacy: 'الكوثر النموذجية', warehouse: 'ساوة' });
  const h3 = parseOrderText('عدد Bleedaceas amp 20\nص اشور م سيادة').header;
  check('«ص اشور م سيادة»', { pharmacy: h3.pharmacy, warehouse: h3.warehouse }, { pharmacy: 'اشور', warehouse: 'سيادة' });
  check('«عدد Bleedaceas amp 20»: العدد أولاً والرقم آخراً', parseItemLine('عدد Bleedaceas amp 20'), { name: 'Bleedaceas amp', quantity: 20, bonus: null });
  check('«عدد Pandev 40» بلا شكل ⇒ لا حسم (قد تكون جرعة)', parseItemLine('عدد Pandev 40'), null);
  check('«ص مستشفى النور» بلا «م» مستقلة لا يُقصّ', parseOrderText('ص مستشفى النور\nX (1)').header.pharmacy, 'مستشفى النور');
  const h4 = parseOrderText('30 ق ازثروا شراب\nص بلازما\nمذخر الجنوب\n@35532415484068');
  check('ميسان «30 ق ازثروا شراب»', [h4.header.pharmacy, h4.header.warehouse, h4.itemLines.map(l => parseItemLine(l))],
    ['بلازما', 'الجنوب', [{ name: 'ازثروا شراب', quantity: 30, bonus: null }]]);
  const catA = [{ id: 60, name: 'AZITRO Susp 200mg/5ml' }, { id: 61, name: 'Azitro 500mg Tab' }];
  check('«ازثروا شراب» (هيكل 3 حروف + شكل) ← AZITRO Susp', brandDoseFallback('ازثروا شراب', catA)?.canonicalItem?.id, 60);
  check('«ازثروا» بلا شكل ⇒ لا ربط', brandDoseFallback('ازثروا', catA)?.canonicalItem?.id ?? null, null);
  check('هيكل 3 حروف لعلامتين ⇒ لا ربط', brandDoseFallback('ازثروا شراب', [...catA, { id: 62, name: 'ZOTARO syrup' }])?.canonicalItem?.id ?? null, null);
}

// ─── 2026-11-23: كربلاء — ردّ «اضافة» على طلبية سابقة + «Vomibreak tab 5» ────────
{
  const { makeFormNumberQty } = await import('../server/lib/formNumberQty.js');
  const fnq = makeFormNumberQty(['VOMIBREAK 8MG TAB', 'VOMIBREAK 4MG 10TAB', 'Azitro 500mg Tab', 'CONCOR 5MG 30TAB', 'AMOKLAVIN 1G 14TAB']);
  check('«Vomibreak tab 5»: 5 ليست جرعة Vomibreak (4/8) ⇒ كمية', parseItemLine('Vomibreak tab 5', { formNumberQty: fnq }), { name: 'Vomibreak tab', quantity: 5, bonus: null });
  check('«Azitro tab 500»: جرعة ⇒ لا حسم', parseItemLine('Azitro tab 500', { formNumberQty: fnq }), null);
  check('«Concor tab 5»: جرعة ⇒ لا حسم', parseItemLine('Concor tab 5', { formNumberQty: fnq }), null);
  check('«Amoklavin tab 1»: 1 = 1G ⇒ لا حسم', parseItemLine('Amoklavin tab 1', { formNumberQty: fnq }), null);
  check('علامة خارج الكتالوج ⇒ لا حسم', parseItemLine('Unknownix tab 5', { formNumberQty: fnq }), null);
  check('بلا حَكَم ⇒ لا حسم (السلوك القديم)', parseItemLine('Vomibreak tab 5'), null);
  check('«Vomibreak tab 10 ⏎ 20p»: سطر الكمية يغلب', parseItemLine(parseOrderText('Vomibreak tab 10\n20p').itemLines[0], { formNumberQty: fnq }),
    { name: 'Vomibreak tab 10', quantity: 20, bonus: null });
  const add = parseOrderText('اضافة\nAzitro syr 20+20\nVomibreak tab 5');
  check('«اضافة» ليست ترويسة ولا صنفاً', [add.header.pharmacy, add.itemLines], [null, ['Azitro syr 20+20', 'Vomibreak tab 5']]);
  check('«إضافة على الطلبية» كذلك', parseOrderText('إضافة على الطلبية\nX (1)').itemLines, ['X (1)']);
  check('«اضافة 5 علب» سطر صنف لا كلمة إضافة', parseOrderText('اضافة 5 علب').itemLines, ['اضافة 5 علب']);
  const { hasAdditionLine } = await import('../server/modules/orders/order-text-parse.js');
  check('hasAdditionLine', [hasAdditionLine('اضافة\nX (1)'), hasAdditionLine('X (1)')], [true, false]);
}

// ─── 2026-11-23: ميسان «5 ديفيت 50,000» — كمية بلا وحدة قبل اسم عربي + جرعة ─────
{
  const h = parseOrderText('5 ديفيت 50,000\nص التعاونية\nمذخر سما دجلة\n@35532415484068');
  check('ميسان «5 ديفيت 50,000»', [h.header.pharmacy, h.header.warehouse, h.itemLines.map(l => parseItemLine(l))],
    ['التعاونية', 'سما دجلة', [{ name: 'ديفيت 50000', quantity: 5, bonus: null }]]);
  check('«5 FU cream» اللاتيني يبقى بلا حسم', parseItemLine('5 FU cream'), null);
  const catD = [
    { id: 1, name: 'DEVIT 3 50.000IU 8CAP' }, { id: 2, name: 'DEVIT 3 5000 I.U' }, { id: 3, name: 'DEVIT 3 10.000IU 30CAP' },
    { id: 4, name: 'DEVIT 3 300.000IU 1AMP' }, { id: 5, name: 'DEVIT-3 ORAL DAMLA, 15ML' }, { id: 6, name: 'Panadol extra' },
  ];
  const linkD = (n, c = catD) => { const r = brandDoseFallback(n, c); return r?.confidence === 'high' ? r.canonicalItem.id : null; };
  check('«ديفيت 50000» (هيكل 3 حروف + جرعة) ← DEVIT 50.000IU', linkD('ديفيت 50000'), 1);
  check('«ديفيت 50» ← 50.000IU', linkD('ديفيت 50'), 1);
  check('«ديفيت» بلا جرعة ولا شكل ⇒ لا ربط', linkD('ديفيت'), null);
  check('«ديفيت 50000» وعلامتان بنفس الهيكل ⇒ لا ربط', linkD('ديفيت 50000', [...catD, { id: 7, name: 'DAFIT 50000' }]), null);
}

// ─── 2026-11-23: ذي قار «Osteron 8mg / 4ml / 5 باكيت» — وحدة «باكيت» + حرفان مقلوبان ──
{
  const h = parseOrderText('Osteron 8mg / 4ml / 5 باكيت\nصيدلية سعدون رياض\nمذخر الفرات\nتم التجهيز');
  check('ذي قار «Osteron 8mg / 4ml / 5 باكيت»', [h.header.pharmacy, h.header.warehouse, h.itemLines.map(l => parseItemLine(l))],
    ['سعدون رياض', 'الفرات', [{ name: 'Osteron 8mg / 4ml', quantity: 5, bonus: null }]]);
  check('«Amoklavin 625 10 باكيتات»', parseItemLine('Amoklavin 625 10 باكيتات'), { name: 'Amoklavin 625', quantity: 10, bonus: null });
  const catO = [{ id: 1, name: 'Osetron 8mg 4ml 5 amp' }, { id: 2, name: 'Osetron 4mg 2ml 5 amp' }, { id: 3, name: 'Panadol extra' }];
  const linkO = (n, c = catO) => { const r = brandDoseFallback(n, c); return r?.confidence === 'high' ? r.canonicalItem.id : null; };
  check('«Osteron 8mg / 4ml» (حرفان مقلوبان) ← Osetron 8mg', linkO('Osteron 8mg / 4ml'), 1);
  check('«Osteron» بلا جرعة ⇒ لا ربط (حجمان)', linkO('Osteron'), null);
  check('قلب حرفين في علامة قصيرة (<5) لا يُقبل', linkO('Aimx 10', [{ id: 9, name: 'Amix 10mg' }]), null);
}

// [invisible] كروب الديوانية 2026-11-23 (Ibrahim Mohsen): علامة RLM غير مرئية أول سطر «10 قطعة»
// فلم يُقرأ سطرَ كمية، وظهرت الطلبية بثلاثة أصناف «10 قطعة» بكمية 0.
{
  const RLM = '‏', LRM = '‎';
  const lines = ['voranex vial', '5 قطعة', 'seladrenalin 4 mg /4ml', '10 قطعة', 'adrenaline  amp', '10 قطعة',
    'Atropine sulfate amp', '10 قطعة', 'amikavir  amp', '10 قطعة', 'صيدلية تعليم بغداد', 'مذخر الضامن', '@244168991453375'];
  const expectItems = ['voranex vial (5)', 'seladrenalin 4 mg /4ml (10)', 'adrenaline amp (10)', 'Atropine sulfate amp (10)', 'amikavir amp (10)'];
  for (const [label, mark] of [['RLM', RLM], ['LRM', LRM], ['بلا علامة', '']]) {
    const r = parseOrderText(lines.map(l => /قطعة/.test(l) ? mark + l : l).join('\n'));
    check(`Voranex + ${label}: الأصناف`, r.itemLines, expectItems);
    check(`Voranex + ${label}: الترويسة`, [r.header.pharmacy, r.header.warehouse], ['تعليم بغداد', 'الضامن']);
  }
  check('«RLM 10 قطعة» سطر كمية يلتصق بصنفه', parseItemLine(`adrenaline amp${RLM} (10)`), { name: 'adrenaline amp', quantity: 10, bonus: null });
}
// [/invisible]

// [arabic-item-qty] 2026-11-23 (المرسِل «محمد»): اسم صنف عربي وحده ثم كميته بأرقام هندية في السطر
// التالي. كان «ديدروفوم» يُقرأ منطقة و«30ق» صنفاً بكمية 0.
{
  const r = parseOrderText('ديدروفوم\n٣٠ق\nصيدليه زمزم\nمذخر دجله\nتم التجهيز');
  check('«ديدروفوم ⏎ ٣٠ق»: الصنف والكمية', r.itemLines.map(l => parseItemLine(l)), [{ name: 'ديدروفوم', quantity: 30, bonus: null }]);
  check('«ديدروفوم ⏎ ٣٠ق»: الترويسة بلا منطقة', [r.header.pharmacy, r.header.area, r.header.warehouse], ['زمزم', null, 'دجله']);
  const areaOf = (t) => (t === 'الحرية' ? 'الحرية' : null);
  const a = parseOrderText('الحرية\n(5)\nص العترة\nX 10 p', { areaOf });
  check('منطقة مسجّلة فوق سطر كمية تبقى منطقة', [a.header.area, a.itemLines], ['الحرية', ['(5)', 'X 10 p']]);
  const s = parseOrderText('Pandev 40 (10)\nص النور\nتم التجهيز');
  check('«تم التجهيز» في الذيل لا يصير مذخراً', s.header.warehouse, null);
  check('«تم التجهيز من مذخر اسبرين» يبقى مذخراً', parseOrderText('ص النور\nPandev 40 (10)\nتم التجهيز من مذخر اسبرين').header.warehouse, 'اسبرين');
  check('«بانادول اكسترا ⏎ 2 علبة»', parseOrderText('ص النور\nبانادول اكسترا\n2 علبة').itemLines.map(l => parseItemLine(l)),
    [{ name: 'بانادول اكسترا', quantity: 2, bonus: null }]);
}
// [/arabic-item-qty]

// [trailing-pharmacy] 2026-11-27 كروب الحلة (المرسِل «محمد رحيم حله»): الصنف ثم «ص الاريج» في سطر واحد.
{
  const { makeFormNumberQty } = await import('../server/lib/formNumberQty.js');
  const fnq = makeFormNumberQty(['VOMIBREAK 4MG 10TAB', 'VOMIBREAK 8MG TAB', 'PANDEV 40MG TAB']);
  const r = parseOrderText('vomibreak 100 ص الاريج');
  check('«vomibreak 100 ص الاريج»: الصيدلية', [r.header.pharmacy, r.header.pharmacyLines], ['الاريج', 1]);
  check('«vomibreak 100 ص الاريج»: الصنف', r.itemLines.map(l => parseItemLine(l, { formNumberQty: fnq })), [{ name: 'vomibreak', quantity: 100, bonus: null }]);
  check('«Pandev 40» بحَكَم الكتالوج تبقى جرعة', parseItemLine('Pandev 40', { formNumberQty: fnq }), null);
  check('علامة مجهولة «Foo 20» ⇒ لا حسم', parseItemLine('Foo 20', { formNumberQty: fnq }), null);
  const x = parseOrderText('Pandev 40 (10) صيدلية النور م سيادة');
  check('«Pandev 40 (10) صيدلية النور م سيادة»', [x.header.pharmacy, x.header.warehouse, x.itemLines], ['النور', 'سيادة', ['Pandev 40 (10)']]);
}
// [/trailing-pharmacy]

// [1201] «ذاكرة التصحيحات» 2026-12-01 — 22 رسالة صحّحها المراجعون (ذي قار، الأنبار، البصرة،
// كربلاء، الديوانية، الحلة، السماوة). كل حالة: النص الحقيقي ⇒ الترويسة والأصناف كما حفظها المراجِع.
{
  const { makeFormNumberQty } = await import('../server/lib/formNumberQty.js');
  const fnq = makeFormNumberQty(['VOMIBREAK 8MG TAB', 'Azitro 250 mg', 'Monodoks 100mg', 'DEGASTROL 30MG 14 CAPSULE', 'Potafast 50 mg', 'Sevpram 10 mg']);
  const show = (t) => {
    const r = parseOrderText(t);
    return [r.header.pharmacy, r.header.warehouse, r.itemLines.map(l => { const p = parseItemLine(l, { formNumberQty: fnq }); return p ? `${p.name}=${p.quantity}${p.bonus ? `+${p.bonus}` : ''}` : `✗ ${l}`; })];
  };
  const C = [
    ['#22 صيدلية بلا «ص» بعد الصنف + «باكيت»', 'Adrenaline 1mg /1ml /Osel / 5 باكيت \nمركز روما لزراعه الشعر \nمذخر الفرات \nتم التجهيز', ['مركز روما لزراعه الشعر', 'الفرات', ['Adrenaline 1mg /1ml /Osel=5']]],
    ['#21 «بايكت»', 'Deksamet 8mg / 2mp /Osel / 500 بايكت\nصيدلية مصطفى خليل \nقضاء الرفاعي \nمذخر الفرات \n@229880172130377', ['مصطفى خليل', 'الفرات', ['Deksamet 8mg / 2mp /Osel=500']]],
    ['#20 «العدد 10»', 'صيدلية وليد خالد \nColastin L 20 mg\nالعدد 10\nتجهز من مذخر التميز \n@276243874361445', ['وليد خالد', 'التميز', ['Colastin L 20 mg=10']]],
    ['#19 الكمية بعد سطر الصيدلية', 'Potafast \nص زهراء هاشم رشيد\n10 ق\nساوة', ['زهراء هاشم رشيد', 'ساوة', ['Potafast=10']]],
    ['#18 «5 قطع» بعد الصيدلية', 'Potafast \nص الثغر المركزية\n5 قطع\nساوة', ['الثغر المركزية', 'ساوة', ['Potafast=5']]],
    ['#17 «م. الضامن ⬅️ هديل»', 'Daytrix 100 ق\n\nTinnitus Ellez 5 ق\nم. الضامن ⬅️ هديل\n\n( الدكتور قاسم ريسان )', ['هديل', 'الضامن', ['Daytrix=100', 'Tinnitus Ellez=5']]],
    ['#16 «Azitro 250mg 20»', 'صيدلية الشفق \n\nAzitro 250mg 20\nتم السحب مذخر القمة', ['الشفق', 'القمة', ['Azitro 250mg=20']]],
    ['#14 «ابن حيان ⏎ مذخر الراية»', 'ابن حيان \nمذخر الراية \nMonodox\n 10\nAzitro sus\n5\nDegastrol \n3', ['ابن حيان', 'الراية', ['Monodox=10', 'Azitro sus=5', 'Degastrol=3']]],
    ['#13 «العدد 10» + «او الاتحاد»', 'صيدلية وليد خالد عبد \nGentamicin 80mg/2ml \nالعدد 10 \nتجهز من مذخر التميز او الاتحاد \n@276243874361445 \nضروري توصل بداية الأسبوع هذا', ['وليد خالد عبد', 'التميز', ['Gentamicin 80mg/2ml=10']]],
    ['#12 أربعة أصناف «العدد 10»', 'ص.يافا \nAmoklavin 1000mg \nالعدد 10\nAmoklavin 625mg \nالعدد 10\nAmoklavin 457mg syrup \nالعدد 10 \nPotafast sachet 50mg \nالعدد 10\nمذخر جوان او اتحاد او اسطورة \n( مع البونص )', ['يافا', 'جوان', ['Amoklavin 1000mg=10', 'Amoklavin 625mg=10', 'Amoklavin 457mg syrup=10', 'Potafast sachet 50mg=10']]],
    ['#11 «>>10p» + «تجهز من م الغدير»', 'ص المشرق \nSelovita >>10p\nSeladrenaline4mg>>5 p\nDikloron gel >>30p\nتجهز من م الغدير \n@138611630583964', ['المشرق', 'الغدير', ['Selovita=10', 'Seladrenaline 4mg=5', 'Dikloron gel=30']]],
    ['#10 «بونص 50%»', 'ص/ نور محمد العكيلي\n\nOsetron\nعدد 30\nبونص 50%\n\nتجهز من مذخر الرمادي', ['نور محمد العكيلي', 'الرمادي', ['Osetron=30+15']]],
    ['#8 «تم سحب صيدلية» + الكمية قبل الصنف', 'تم سحب صيدلية السراي \n20 قطعه \nAmuklavin 1g', ['السراي', null, ['Amuklavin 1g=20']]],
    ['#7 المذخر في ذيل سطر الصنف', 'صيدلية الثريا العلمية \nDydrofem tab 20pcs مذخر امازون', ['الثريا العلمية', 'امازون', ['Dydrofem tab=20']]],
    ['#6', 'صيدلية اريدو \nNazomista spray 10pcs مذخر الهندية', ['اريدو', 'الهندية', ['Nazomista spray=10']]],
    ['#5 «حصراً» تُقصّ', 'صيدلية انوار الوائلي \nBleedaceas 10 pcs مذخر الشفاء حصراً', ['انوار الوائلي', 'الشفاء', ['Bleedaceas=10']]],
    ['#4 «مذخر امازون او باندول (…)»', 'صيدلية السماء \nBiogest 200mg 10pcs \nBiogest 400mg 10 pcs \nVomibreak tab 50pcs مذخر امازون او باندول ( الطلبية يحتاجها ترانزيت )', ['السماء', 'امازون', ['Biogest 200mg=10', 'Biogest 400mg=10', 'Vomibreak tab=50']]],
    ['#1 «عدد 5» بعد الصيدلية', 'Sevpram 10mg\nصيدلية المعين \nعدد 5\nمذخر سما الفرات\n@229880172130377', ['المعين', 'سما الفرات', ['Sevpram 10mg=5']]],
  ];
  for (const [label, text, want] of C) check(`1201 ${label}`, show(text), want);
  check('1201 «سر الدواء/ الحارثية» بفاصل يبقى للموديل', parseOrderText('سر الدواء/ الحارثية\nPandev 40 (10)\nمذخر الناقوس').header.pharmacy, null);
  check('1201 سطر ملاحظة وحيد لا يصير صيدلية', parseOrderText('Pandev 40 (10)\nمذخر الناقوس\nمستعجل اليوم').header.pharmacy, null);
  check('1201 «بونص 5» عدد لا نسبة', show('ص النور\nPandev 40 (10)\nبونص 5')[2], ['Pandev 40=10+5']);
  const catA = [{ id: 4, name: 'Amoklavin ES 600/42.9 mg 100ml SUSP' }, { id: 5, name: 'AMOKLAVIN BID 1000MG 10TAB' }, { id: 7, name: 'AMOKLAVIN BID 457MG SYRUP' }];
  check('1201 «Amoklavin 642.9mg Es» = 600/42.9', brandDoseFallback('Amoklavin 642.9mg Es', catA)?.canonicalItem?.id, 4);
}
// [/1201]

// [1201b] «ذاكرة التصحيحات» الدفعة الثانية 2026-12-01 (الحلة، السماوة، ذي قار، النجف).
{
  const show = (t) => {
    const r = parseOrderText(t);
    return [r.header.pharmacy, r.header.warehouse, r.itemLines.map(l => { const p = parseItemLine(l); return p ? `${p.name}=${p.quantity}` : `✗ ${l}`; })];
  };
  const C = [
    ['#37 «م القمة 50 biogest 200mg»', 'م القمة 50 biogest 200mg', [null, 'القمة', ['biogest 200mg=50']]],
    ['#36 «جهزت م الشمس ..» + صيدلية بلا «ص»', 'نبض الحياة\nPandev 20 > عدد 10\nPandev 40 > عدد 10\nجهزت م الشمس ..', ['نبض الحياة', 'الشمس', ['Pandev 20=10', 'Pandev 40=10']]],
    ['#35 «Devit cap 50,000 50»', 'صيدلية غدير الامير \n\nDevit cap 50,000 50\nمذخر الرواد ، الصادق', ['غدير الامير', 'الرواد ، الصادق', ['Devit cap 50000=50']]],
    ['#34 «Getamisin 10amp 15»', 'صيدلية سورا \n\nGetamisin 10amp 15\nLosapres 50/12.5mg 5\nتم السحب مذخر النخبة', ['سورا', 'النخبة', ['Getamisin 10amp=15', 'Losapres 50/12.5mg=5']]],
    ['#33 «Getamisin 10amp 50»', 'صيدلية الابرار \n\nGetamisin 10amp 50\nمذخر الرواد', ['الابرار', 'الرواد', ['Getamisin 10amp=50']]],
    ['#31 «تم تجهيز صيدلية الضي 100 Amuklavin 625mg»', 'تم تجهيز صيدلية الضي 100 Amuklavin 625mg', ['الضي', null, ['Amuklavin 625mg=100']]],
    ['#30 «ستوك مذخر الصيدلي كامل» (الكمية غير مكتوبة)', 'Azitro 500mg tab \nصيدلية مريم محمد هادي \n ستوك مذخر الصيدلي كامل', ['مريم محمد هادي', 'الصيدلي', ['✗ Azitro 500mg tab']]],
    ['#29 «اتصال ⏎ +964…» ليسا صنفاً', 'Devit 50,000 cap 50p \nصيدلية المها \nمذخر اريدو \nاتصال \n+964 780 770 4843', ['المها', 'اريدو', ['Devit 50000 cap=50']]],
  ];
  for (const [label, text, want] of C) check(`1201b ${label}`, show(text), want);
  check('1201b «5 FU cream» بلا جرعة يبقى ملتبساً', parseItemLine('5 FU cream'), null);
  check('1201b «مذخر كامل» اسماً يبقى', parseOrderText('ص النور\nPandev 40 (10)\nمذخر كامل').header.warehouse, 'كامل');
  check('1201b «رقم 07801234567» ليس صنفاً', parseOrderText('ص النور\nPandev 40 (10)\nرقم 07801234567').itemLines, ['Pandev 40 (10)']);
}
// [/1201b]

// [sentence-order] ذي قار 2026-12-03: الطلبية جملة واحدة + ذيل متابعة فيه صنف لاتيني لم يُطلب.
{
  const r = parseOrderText('تم التوفير ١٢ قطعة colastin-L 20 mg صيدلية نور الزهراء / مركز الدكتور عدنان الطعان ويتم المتابعة لتوفير أيتم Vazkor بالايام القادمة');
  check('sentence «تم التوفير 12 قطعة colastin-L … صيدلية نور الزهراء / مركز الدكتور …»',
    { ph: r.header.pharmacy, area: r.header.area, items: r.itemLines.map(l => parseItemLine(l)) },
    { ph: 'نور الزهراء', area: null, items: [{ name: 'colastin-L 20 mg', quantity: 12, bonus: null }] });
  check('sentence «… صيدلية النور / الحبوبي» الذيل منطقة',
    parseOrderText('Pandev 40 (10) صيدلية النور / الحبوبي').header.area, 'الحبوبي');
  check('sentence سطر «ويتم المتابعة …» وحده يُهمل',
    parseOrderText('ص النور\nPandev 40 (10)\nويتم المتابعة لتوفير Vazkor').itemLines, ['Pandev 40 (10)']);
}
// [/sentence-order]

// [1205] «ذاكرة التصحيحات» الدفعة الثالثة 2026-12-05 (ديالى، ميسان، البصرة، ذي قار، الأنبار).
{
  const show = (s) => {
    const r = parseOrderText(s);
    return [r.header.pharmacy, r.header.warehouse, r.itemLines.map(l => { const p = parseItemLine(l); return p ? `${p.name}=${p.quantity}+${p.bonus ?? 0}` : `✗ ${l}`; })];
  };
  const C = [
    ['#38 «sevpram/10»', 'ص/البراء\nsevpram/10\nمذخر الامتياز', ['البراء', 'الامتياز', ['sevpram=10+0']]],
    ['#39 «Sevpram/30»', 'ص/ بيت الدواء\nSevpram/30\n@265867115913236', ['بيت الدواء', null, ['Sevpram=30+0']]],
    ['#40 «إلى صيدلية اليوم» ملاحظة', 'صيدلية الريم \n\nSelovit 300.000 \nالعدد 160  \n\nاكسابير شهر الواحد \n\nتم سحبهن من مذخر كلكامش \nوتحويلهن دايركت إلى صيدلية اليوم \nب تاريخ اليوم', ['الريم', 'كلكامش', ['Selovit 300.000=160+0']]],
    ['#41 «مثخر» + كمية بعد الترويسة', 'Potafast \nص تيماء نوفل\nمثخر ساوة\n5 قطع', ['تيماء نوفل', 'ساوة', ['Potafast=5+0']]],
    ['#42 «صيدليه ⏎ سما الامل»', 'صيدليه \nسما الامل\nBiogest 400\n10ق\nمذخر سما الفرات', ['سما الامل', 'سما الفرات', ['Biogest 400=10+0']]],
    ['#43 «Selovita d3/200+30%»', 'ص/حسام عدنان\nSelovita d3/200+30%\n@265867115913236', ['حسام عدنان', null, ['Selovita d3=200+60']]],
    ['#48 «Klindaver/100pcs»، «/10+3»', 'ص/المنارة\nGluthion/10+3\nKlindaver/100pcs\nDikloron gel/10+2\nتجهز من مذخر الامتياز', ['المنارة', 'الامتياز', ['Gluthion=10+3', 'Klindaver=100+0', 'Dikloron gel=10+2']]],
    ['#53 «Potafast 50mg. 10»', 'Potafast 50mg.       10\nص سجى علي\nمذخر الصيدلي\n@35532415484068', ['سجى علي', 'الصيدلي', ['Potafast 50mg=10+0']]],
    ['#54 «Amoklavin 625   10»', 'Amoklavin 625   10\n ص الحكمة\nمذخر بن سينا', ['الحكمة', 'بن سينا', ['Amoklavin 625=10+0']]],
  ];
  for (const [label, text, want] of C) check(`1205 ${label}`, show(text), want);
  check('1205 «Losapres 50/12.5mg 5» الكسر جرعة', parseItemLine('Losapres 50/12.5mg 5'), { name: 'Losapres 50/12.5mg', quantity: 5, bonus: null });
  check('1205 «Azitro 50+10%» بونص نسبة', parseItemLine('Azitro 500mg 50+10%'), { name: 'Azitro 500mg', quantity: 50, bonus: 5 });
}
// [/1205]

// [1206] ذي قار 2026-12-06: سطر ملاحظة «ابو … الصيدلية راح يسحبه» صار صنفاً («حبه» داخل «يسحبه») فانقسمت الطلبية.
{
  const r = parseOrderText('30 باكيت sciomir\nصيدلية ساره هادي\nمذخر الفرات\nدكتور محمد سعود كولي مستمر\nابو طيبه ابو الصيدلية راح يسحبه');
  check('1206 «راح يسحبه» ملاحظة لا صنف',
    [r.header.pharmacy, r.header.warehouse, r.itemLines.map(l => parseItemLine(l))],
    ['ساره هادي', 'الفرات', [{ name: 'sciomir', quantity: 30, bonus: null }]]);
  check('1206 «بانادول علبتين» يبقى صنفاً', parseOrderText('ص النور\nبانادول علبتين').itemLines, ['بانادول علبتين']);
}
// [/1206]

// [1206b] «ذاكرة التصحيحات» الدفعة الرابعة 2026-12-06 (كربلاء، الموصل، ذي قار، البصرة، ميسان، الأنبار).
{
  const show = (s) => {
    const r = parseOrderText(s);
    return [r.header.pharmacy, r.header.area, r.header.warehouse, r.itemLines.map(l => { const p = parseItemLine(l); return p ? `${p.name}=${p.quantity}+${p.bonus ?? 0}` : `✗ ${l}`; })];
  };
  const C = [
    ['#69 «10psc»', 'Pandev tab 20mg 10psc \nPandev 40mg 10psc \nص الصادق النموذجية \nمذخر درة لبنان', ['الصادق النموذجية', null, 'درة لبنان', ['Pandev tab 20mg=10+0', 'Pandev 40mg=10+0']]],
    ['#63 «50p+10»', 'Devit cap 50,000 IU  50p+10\nصيدلية الملوك \nترانزيت من مذخر بانادول', ['الملوك', null, 'بانادول', ['Devit cap 50000 IU=50+10']]],
    ['#61 «صيدلية X / مذخر Y»', 'صيدلية افاق اليقين / مذخر الدواء الشافي\nVORANEX 20+1', ['افاق اليقين', null, 'الدواء الشافي', ['VORANEX=20+1']]],
    ['#60 «تم السحب من قبل الصيدلية»', 'Amoklavin 1g 10p \nAmoklavin 625 10p \nجود كربلاء \nتم السحب من قبل الصيدلية', ['جود كربلاء', null, null, ['Amoklavin 1g=10+0', 'Amoklavin 625=10+0']]],
    ['#59 «تم توفير عدد 10»', 'تم توفير عدد 10 \ndevit-3 50,000\nصيدلية ديماس', ['ديماس', null, null, ['devit-3 50000=10+0']]],
    ['#58 «صيدلي القند»', 'صيدلي القند\nDaytrix im\nعدد 40', ['القند', null, null, ['Daytrix im=40+0']]],
    ['#57 «Amoklavin457. 10» + مستشفى ليس منطقة', 'Potafast 50mg.        10\nAmoklavin 1000mg.     10\nAmoklavin457.      10\nص وسام كاطع/مستشفى المجر الاهلي\nمذخر سما دجلة\n@35532415484068', ['وسام كاطع', null, 'سما دجلة', ['Potafast 50mg=10+0', 'Amoklavin 1000mg=10+0', 'Amoklavin 457=10+0']]],
    ['#56 ملاحظة بين قوسين على سطرين', 'صيدلية الزعفران \nPandev 20 mg\nالعدد 20 \nPandev 40 mg\nالعدد 20 \nDegestrol 30 mg (شرط كل القطع \nعليها ستيكر ) \nالعدد 20 \nAzitro syrup\nالعدد 20 \n\nتجهز من مذخر الرمادي الأهلي \n@276243874361445', ['الزعفران', null, 'الرمادي الأهلي', ['Pandev 20 mg=20+0', 'Pandev 40 mg=20+0', 'Degestrol 30 mg=20+0', 'Azitro syrup=20+0']]],
    ['#64 صنفان عربيان بالكمية أولاً', '20 ق فومي بريك \n10 ق ماركوفير \nص العطاء \nمذخر سما دجلة \n@35532415484068', ['العطاء', null, 'سما دجلة', ['فومي بريك=20+0', 'ماركوفير=10+0']]],
  ];
  for (const [label, text, want] of C) check(`1206b ${label}`, show(text), want);
  check('1206b «فومي بريك» = Vomibreak', brandDoseFallback('فومي بريك', [{ id: 1, name: 'Vomibreak tab' }, { id: 2, name: 'Markofer Syr' }])?.canonicalItem?.id, 1);
  check('1206b «ماركوفير» = Markofer', brandDoseFallback('ماركوفير', [{ id: 1, name: 'Vomibreak tab' }, { id: 2, name: 'Markofer Syr' }])?.canonicalItem?.id, 2);
  check('1206b «Potafast (30+3» قوس كمية يبقى', parseItemLine('Potafast (30+3'), { name: 'Potafast', quantity: 30, bonus: 3 });
  check('1206b «Pandev 40 (عاجل) (10)» ملاحظة داخل السطر', parseOrderText('ص النور\nPandev 40 (عاجل) (10)').itemLines, ['Pandev 40 (10)']);
}
// [/1206b]

// [1208] 11 حالة من صاحب المشروع 2026-12-08 (السماوة، ميسان، ذي قار، كربلاء، الحلة، الديوانية).
{
  const { makeFormNumberQty } = await import('../server/lib/formNumberQty.js');
  const { isFeedbackText } = await import('../server/modules/orders/order-trigger.js');
  const formNumberQty = makeFormNumberQty(['GLUTHION 600mg', 'Pandev 40mg', 'DEVIT 3 5000 I.U']);
  const show = (s) => {
    const r = parseOrderText(s);
    return [r.header.pharmacy, r.header.warehouse, r.itemLines.map(l => { const p = parseItemLine(l, { formNumberQty }); return p ? `${p.name}=${p.quantity}+${p.bonus ?? 0}` : `✗ ${l}`; })];
  };
  const C = [
    ['#1 «عدد Azitro susp > 30» صيدلية واحدة', 'ص الحرمين\nعدد Azitro susp > 30\nعدد Pandev 40 mg > 10\nعدد Losapres 50/12.5 > 10\n\nجهزت م الرافدين ..', ['الحرمين', 'الرافدين', ['Azitro susp=30+0', 'Pandev 40 mg=10+0', 'Losapres 50/12.5=10+0']]],
    ['#3 «8mg/4ml .10 ق» نقطة ملتصقة', 'Genthaver 1 Amp . 50 ق\nSelovita Amp . 30ق\nOsetron Amp 8mg/4ml .10 ق\nص الكندي\nمذخر الجنوب\n@35532415484068', ['الكندي', 'الجنوب', ['Genthaver 1 Amp=50+0', 'Selovita Amp=30+0', 'Osetron Amp 8mg/4ml=10+0']]],
    ['#3 «ق 10. Osetron …» الوحدة أولاً', 'ق 50 . Genthaver 1 Amp\nق.30 . Selovita Amp\nق 10. Osetron Amp 8mg/4ml\nص الكندي\nمذخر الجنوب', ['الكندي', 'الجنوب', ['Genthaver 1 Amp=50+0', 'Selovita Amp=30+0', 'Osetron Amp 8mg/4ml=10+0']]],
    ['#4 «Devit-3   5000 ⏎ 10 قطع» جرعة لا كمية', '- Candexil plus 16/12.5 mg\n20 قطعة\n\n- Devit-3  50,000\n10 قطع\n\n- Devit-3   5000\n10 قطع\n\n- Devit-3  10,000\n10 قطع\n\n- Degastrol 30 mg\n10 قطع\n\nصيدلية سلسبيل\nمذخر دجلة\n@229880172130377', ['سلسبيل', 'دجلة', ['Candexil plus 16/12.5 mg=20+0', 'Devit-3 50000=10+0', 'Devit-3 5000=10+0', 'Devit-3 10000=10+0', 'Degastrol 30 mg=10+0']]],
    ['#5 «صيدلية الفستق مذخر امازون»', '20 pcs dydrofem tab\n20 pcs vomibreak tab\nصيدلية الفستق مذخر امازون', ['الفستق', 'امازون', ['dydrofem tab=20+0', 'vomibreak tab=20+0']]],
    ['#6 «صيدلية جمانه مذخر الراية»', 'Biogest 200mg 50 pcs\nDydrofem tab 10mg 200pcs\nصيدلية جمانه مذخر الراية', ['جمانه', 'الراية', ['Biogest 200mg=50+0', 'Dydrofem tab 10mg=200+0']]],
    ['#7 «قطعة وحدة من مذخر الرواد» = 1', 'صيدلية الاختيار\n\nGerolin\nقطعة وحدة من مذخر الرواد', ['الاختيار', 'الرواد', ['Gerolin=1+0']]],
    ['#8 «ترانزيت م. الغدير» + «Glutathione 4»', 'Glutathione 4\nترانزيت م. الغدير ⬅️ ص. هالة معن', ['هالة معن', 'الغدير', ['Glutathione=4+0']]],
    ['#9 «العقيق» بلا «ص»', 'Ziver 10p\nالعقيق\nتم التوفير من قبل الصيدلية', ['العقيق', null, ['Ziver=10+0']]],
    ['#10 «صيدلية السراي 10 قطع»', 'تم سحب Amuklavin syrp 457mg\nصيدلية السراي 10 قطع', ['السراي', null, ['Amuklavin syrp 457mg=10+0']]],
  ];
  for (const [label, text, want] of C) check(`1208 ${label}`, show(text), want);
  check('1208 #9 سطر وحيد بلا مذخر = الصيدلية', parseOrderText('Pandev 40 (10)\nالنور').header.pharmacy, 'النور');
  check('1208 «قطعتين» = 2', parseItemLine('Gerolin قطعتين'), { name: 'Gerolin', quantity: 2, bonus: null });
  check('1208 «ثلاث علب» = 3', parseItemLine('Pandev 40 ثلاث علب'), { name: 'Pandev 40', quantity: 3, bonus: null });
  check('1208 «Devit-3 5000» وحده لا كمية 5000', parseItemLine('Devit-3 5000'), null);
  const fbText = 'بعد كول علمي للدكتور علي فاخر الزيدي / اخصائي الكسور والعظام كلاس A+\nتم الموافقة على توفير أيتم devit-3 50,000 سيتم التواصل مع الصيدلية لتوفير المادة';
  check('1208 #11 وعد توفير بعد زيارة طبيب ليس طلبية', isFeedbackText(fbText), true);
  check('1208 #11 «مع الصيدلية لتوفير المادة» ليست صيدلية', parseOrderText(fbText).header.pharmacy, null);
  check('1208 «تم توفير عدد 10 devit» طلبية', isFeedbackText('تم توفير عدد 10\ndevit-3 50,000\nصيدلية ديماس'), false);
  check('1208 «Glutathione» ← GLUTHION (هيكل بلا جرعة)', brandDoseFallback('Glutathione', [{ id: 1, name: 'GLUTHION 600mg' }, { id: 2, name: 'Pandev 40mg' }])?.canonicalItem?.id, 1);
}
// [/1208]

// [1209] 7 حالات من صاحب المشروع 2026-12-09 (ذي قار، كربلاء، الأنبار، الموصل، النجف).
{
  const { makeFormNumberQty } = await import('../server/lib/formNumberQty.js');
  const formNumberQty = makeFormNumberQty(['Cafoline 50mg 5ml IM IV', 'Potafast 50 mg']);
  const show = (s) => {
    const r = parseOrderText(s);
    return [r.header.pharmacy, r.header.warehouse, r.itemLines.map(l => { const p = parseItemLine(l, { formNumberQty }); return p ? `${p.name}=${p.quantity}+${p.bonus ?? 0}` : `✗ ${l}`; })];
  };
  const C = [
    ['#1 «صيدليه الجوهره» مكرّرة أولاً وآخراً', 'صيدليه الجوهره\nVomibreak\n20ق\nBiogest 200\n10ق\nصيدليه الجوهره\nمذخر سما الفرات\n@229880172130377', ['الجوهره', 'سما الفرات', ['Vomibreak=20+0', 'Biogest 200=10+0']]],
    ['#2 «5p + 1pبونص»', 'Liv-ellez cap\n5p + 1pبونص\nElle digest cap\n5p + 1p بونص\nص الغسق\nم امازون', ['الغسق', 'امازون', ['Liv-ellez cap=5+1', 'Elle digest cap=5+1']]],
    ['#2 «بونص 5p + 1p»', 'Liv-ellez cap\nبونص 5p + 1p\nص الغسق\nم امازون', ['الغسق', 'امازون', ['Liv-ellez cap=5+1']]],
    ['#3 «العدد 40 ( تجهز مع البونص )»', 'صيدلية مسك المركزية\nAzitro sus\nالعدد 40 ( تجهز مع البونص )\nتجهز من مذخر الاسطورة\nتم الرفع على تطبيق ميركاتو ✅', ['مسك المركزية', 'الاسطورة', ['Azitro sus=40+0']]],
    ['#4 جملة ملاحظة فيها «٣٠ قطعة» ليست صنفاً', 'Azitro 250 mg tab\n30 قطعة\nصيدلية شيماء\nمذخر دجلة\n@229880172130377\nابو طيبة الغالي ضروري تطلع الطلبية كاملة ٣٠ قطعة سوا', ['شيماء', 'دجلة', ['Azitro 250 mg tab=30+0']]],
    ['#5 «30 cafoline»', 'ص ارواد / مذخر الدواء الشافي\n30 cafoline', ['ارواد', 'الدواء الشافي', ['cafoline=30+0']]],
    ['#6 «ترانزيت الشامل» = مذخر الشامل', 'Potafast 100p\nص الاسرة\nترانزيت الشامل', ['الاسرة', 'الشامل', ['Potafast=100+0']]],
    ['#7 «ترانزيت م الشامل»', 'Voranex 10p\nAtropine 10p\nVit k adult 5p\nص زهرة الحياة\nترانزيت م الشامل', ['زهرة الحياة', 'الشامل', ['Voranex=10+0', 'Atropine=10+0', 'Vit k adult=5+0']]],
  ];
  for (const [label, text, want] of C) check(`1209 ${label}`, show(text), want);
  check('1209 «ترانزيت الى صيدلية النور» ليس مذخراً', parseOrderText('Pandev 40 (10)\nص الامل\nترانزيت الى صيدلية النور').header.warehouse, null);
  check('1209 «30 Pandev» جرعة معروفة ⇒ لا حسم', parseItemLine('40 Pandev', { formNumberQty: makeFormNumberQty(['Pandev 40mg']) }), null);
  const cat = [{ id: 1, name: 'Phytmenodine K1 2mg' }, { id: 2, name: 'Atropin Sulfat 1mg Amp' }, { id: 3, name: 'VORANEX Vial' }, { id: 4, name: 'Cafoline 50mg 5ml IM IV' }];
  check('1209 «Vit k adult» ← Phytmenodine K1', brandDoseFallback('Vit k adult', cat)?.canonicalItem?.id, 1);
  check('1209 «Atropine» ← Atropin Sulfat', brandDoseFallback('Atropine', cat)?.canonicalItem?.id, 2);
  check('1209 «cafoline» ← Cafoline 50mg', brandDoseFallback('cafoline', cat)?.canonicalItem?.id, 4);
}
// [/1209]

// [1210] 7 حالات من صاحب المشروع 2026-12-09 (الحلة، واسط، الأنبار، البصرة، السماوة).
{
  const { splitMultiPharmacyText } = await import('../server/modules/orders/order-text-parse.js');
  const { pickRepBySenderName } = await import('../server/modules/orders/group-context.js');
  const segs = (s) => (splitMultiPharmacyText(s) || []).map(x => { const r = parseOrderText(x); return [r.header.pharmacy, r.header.warehouse, r.itemLines.map(l => { const p = parseItemLine(l); return p ? `${p.name}=${p.quantity}+${p.bonus ?? 0}` : `✗ ${l}`; })]; });
  check('1210 #2 طلبيتان لصيدليتين في رسالة واحدة',
    segs('صيدلية / مريم\nSciomir 6amp 5+1\nمذخر الكوت\n\nص / الضفاف\nDaytrix 1g IV 10+1\nمذخر الكوت'),
    [['مريم', 'الكوت', ['Sciomir 6amp=5+1']], ['الضفاف', 'الكوت', ['Daytrix 1g IV=10+1']]]);
  check('1210 #2 الصيدلية بعد الأصناف (طلبيتان)',
    segs('Pandev 40 (10)\nص النور\nمذخر الكندي\nAzitro 500mg (5)\nص الامل\nمذخر سنايا'),
    [['النور', 'الكندي', ['Pandev 40=10+0']], ['الامل', 'سنايا', ['Azitro 500mg=5+0']]]);
  check('1210 الصيدلية نفسها مكرّرة ليست طلبيتين', splitMultiPharmacyText('ص النور\nPandev 40 (10)\nصيدليه النور'), null);
  check('1210 #3 «العدد. 10»', parseOrderText('صيدلية رسل\n\nSelovit 300.000\nالعدد 200\n\nPandev 40mg\nالعدد. 10\n\nمذخر الاسطوره\n✅ تم الرفع ع ميركاتو').itemLines.map(l => parseItemLine(l)),
    [{ name: 'Selovit 300.000', quantity: 200, bonus: null }, { name: 'Pandev 40mg', quantity: 10, bonus: null }]);
  const cat = [{ id: 1, name: 'AMOKLAVIN BID 625 500 125MG 10CAP' }, { id: 2, name: 'AMOKLAVIN BID 1000MG' }, { id: 3, name: 'AMOKLAVIN BID 457MG SYRUP' },
    { id: 4, name: 'LOSAPRES PLUS 50/12,5 MG 28 TAB' }, { id: 5, name: 'LOSAPRES 50MG' }];
  check('1210 #4 «Amoklavin 626» ← 625', brandDoseFallback('Amoklavin 626', cat)?.canonicalItem?.id, 1);
  check('1210 «Amoklavin 1000» يبقى 1000', brandDoseFallback('Amoklavin 1000', cat)?.canonicalItem?.id, 2);
  check('1210 #5 «Losapres 50/12.5» ← PLUS', brandDoseFallback('Losapres 50/12.5', cat)?.canonicalItem?.id, 4);
  check('1210 #7 «Losapres 50/1.5» ← PLUS', brandDoseFallback('Losapres 50/1.5', cat)?.canonicalItem?.id, 4);
  check('1210 «Losapres 50mg» بلا «/» لا يُربط بالمركّب', brandDoseFallback('Losapres 50mg', cat)?.canonicalItem?.id === 4, false);
  const reps = [{ id: 1, name: 'زيد رعد', provinces: new Set([7]) }, { id: 2, name: 'محمد لؤي', provinces: new Set([7]) }];
  check('1210 #6 المرسل «زيد رعد» = المندوب «زيد رعد»', pickRepBySenderName('زيد رعد', reps, null)?.id, 1);
}
// [/1210]

// [1211] 8 حالات من صاحب المشروع 2026-12-09 (النجف، السماوة، كربلاء، البصرة).
{
  const { pickRepBySenderName, pickSenderAmongOwners, senderIsLeader } = await import('../server/modules/orders/group-context.js');
  const show = (s) => { const r = parseOrderText(s); return [r.header.pharmacy, r.header.warehouse, r.itemLines.map(l => { const p = parseItemLine(l); return p ? `${p.name}=${p.quantity}+${p.bonus ?? 0}` : `✗ ${l}`; })]; };
  check('1211 #1 «=10» بعد الجرعة + الصنف الثاني', show('صيدلية النور\nDevit-3 50.000 =10\nDemeprazol 20mg=10\nمذخر الكندي'),
    ['النور', 'الكندي', ['Devit-3 50.000=10+0', 'Demeprazol 20mg=10+0']]);
  check('1211 #2 «= 20» بفراغات', show('ص الامل\nDevit-3 50,000 = 20\nAzitro 500 mg = 10\nم الشامل'),
    ['الامل', 'الشامل', ['Devit-3 50000=20+0', 'Azitro 500 mg=10+0']]);
  check('1211 «= 10+2» بونص', parseItemLine('Pandev 40mg = 10+2'), { name: 'Pandev 40mg', quantity: 10, bonus: 2 });
  check('1211 #3 المرسل «مصطفى علي تيم ليدر» قائد لا مندوب', senderIsLeader('مصطفى علي تيم ليدر'), true);
  check('1211 «علي ليدر» ليس اسماً عادياً… واسم عادي ليس قائداً', senderIsLeader('مصطفى صفاء'), false);
  check('1211 «Ali TL»', senderIsLeader('Ali TL'), true);
  check('1211 «Tlal» ليس TL', senderIsLeader('Tlal Ahmed'), false);
  const najaf = [{ id: 1, name: 'مصطفى صفاء', provinces: new Set([5]) }, { id: 2, name: 'حسين ثابت', provinces: new Set([5]) }];
  check('1211 #3 لا نسبة بالاسم الأول لمرسل قائد', pickRepBySenderName('مصطفى علي تيم ليدر', najaf, 5), null);
  check('1211 #3 الاسم الأول وحده يبقى للخانة الفارغة', pickRepBySenderName('مصطفى علي', najaf, 5)?.id, 1);
  check('1211 #3 لكن لا يُسقط تخميناً قائماً (strong)', pickRepBySenderName('مصطفى علي', najaf, 5, { strong: true }), null);
  check('1211 #3 قائد بين أصحاب الصنف = لا أحد', pickSenderAmongOwners('مصطفى علي تيم ليدر', najaf), null);
  check('1211 #3 «Devit 5,000 cap 100p» يُقرأ', show('Devit 5,000 cap 100p\nAzitro 500mg tab 50p\nصيدلية محمد جواد الغزالي\nترانزيت مذخر الشامل'),
    ['محمد جواد الغزالي', 'الشامل', ['Devit 5000 cap=100+0', 'Azitro 500mg tab=50+0']]);
  const stock = 'مذخر الرافدين\nباراسيتامول شراب عدد 20 باكيت\nاموكسيسيلين 500 عدد 10 باكيت\nفولتارين امبول عدد 5 باكيت\nسيتريزين شراب عدد 10 قطعه\nاوميبرازول 20 عدد 10 باكيت\nبروفين 400 عدد 20 باكيت\nديكلوفيناك جل عدد 10 قطعه\nفيتامين سي عدد 5 باكيت';
  check('1211 #4-6 قائمة مذخر بلا صيدلية = ليست طلبية مندوب', isWarehouseStockList(stock), true);
  check('1211 طلبية مندوب طويلة بصيدلية ليست قائمة مذخر', isWarehouseStockList(`ص النور\n${stock}`), false);
  check('1211 طلبية لاتينية قصيرة بلا صيدلية ليست قائمة مذخر', isWarehouseStockList('Pandev 40 (10)\nAzitro 500 (5)\nم الشامل'), false);
  check('1211 #7 سطران بعد الأصناف = صيدلية ثم مذخر', show('Ziver\n10p\nنور الصباح\nهورمان'), ['نور الصباح', 'هورمان', ['Ziver=10+0']]);
  check('1211 #8 «عدد 50 Amikaver amp 5»', parseItemLine('عدد 50 Amikaver amp 5'), { name: 'Amikaver amp 5', quantity: 50, bonus: null });
  const cat = [{ id: 1, name: 'Amikaver 500mg 2ml 1 amp' }, { id: 2, name: 'Amikaver 500mg 2ml 5 amp' }, { id: 3, name: 'Amikaver 100mg 2ml 1 amp' }];
  check('1211 #8 «Amikaver amp 5» ← 5 amp', brandDoseFallback('Amikaver amp 5', cat)?.canonicalItem?.id, 2);
  check('1211 «Amikaver 500mg amp 5» ← 5 amp', brandDoseFallback('Amikaver 500mg amp 5', cat)?.canonicalItem?.id, 2);
  check('1211 «Amikaver amp 500mg» جرعة لا عدد', brandDoseFallback('Amikaver amp 500mg', cat)?.canonicalItem?.id === 2, false);
}
// [/1211]

// [1212] حالتان من صاحب المشروع 2026-12-09 (الأنبار، النجف).
{
  const r = parseOrderText('ص/ نور محمد العكيلي\n\nOsetron\nعدد 50\nبونص. 50 %\n\nتجهز دايركت');
  check('1212 #1 «بونص. 50 %» بونص الصنف (25) لا صنف جديد', r.itemLines.map(l => parseItemLine(l)), [{ name: 'Osetron', quantity: 50, bonus: 25 }]);
  check('1212 «بونص - 10»', parseOrderText('ص النور\nPandev 40mg\n20p\nبونص - 10').itemLines.map(l => parseItemLine(l)), [{ name: 'Pandev 40mg', quantity: 20, bonus: 10 }]);
}
// [/1212]

// [1214] 8 حالات من صاحب المشروع 2026-12-14 (ذي قار، الحلة، كربلاء، ديالى، السماوة، الأنبار).
{
  const { isFeedbackText, looksLikeOrderText } = await import('../server/modules/orders/order-trigger.js');
  const show = (s) => { const r = parseOrderText(s); return [r.header.pharmacy, r.header.area, r.header.warehouse, r.itemLines.map(l => { const p = parseItemLine(l); return p ? `${p.name}=${p.quantity}+${p.bonus ?? 0}` : `✗ ${l}`; })]; };
  check('1214 #1 «١ق ⏎ بليداسيز» كمية ثم صنف عربي (لا منطقة)', show('صيدليه الغد\nمذخر دجله\n١ق\nبليداسيز\n@229880172130377'),
    ['الغد', null, 'دجله', ['بليداسيز=1+0']]);
  check('1214 #3 «Ostern … 20 p» بلا «…»', show('ص. دار السلام\n\nOstern … 20 p\nمذخر الصادق'), ['دار السلام', null, 'الصادق', ['Ostern=20+0']]);
  check('1214 #4 «سيد متوفر 11 قطعه بامزون» ليست طلبية', [isFeedbackText('سيد متوفر 11 قطعه بامزون'), looksLikeOrderText('سيد متوفر 11 قطعه بامزون')], [true, false]);
  check('1214 #5 «2027/4 ⏎ 247 قطعة» ليست طلبية', [isFeedbackText('2027/4\n247 قطعة'), looksLikeOrderText('2027/4\n247 قطعة')], [true, false]);
  check('1214 «ص النور ⏎ متوفر Pandev 10» تبقى طلبية', isFeedbackText('ص النور\nPandev 40 (10)\nمتوفر بالمذخر'), false);
  check('1214 #6 «mondokos/300+»', show('ص/ الرافدين\nmondokos/300+\n@265867115913236'), ['الرافدين', null, null, ['mondokos=300+0']]);
  check('1214 #7 «اختصاص اطفال / كلاس B» ملاحظة لا صنف',
    show('ص اوروك\nعدد 10 > Azitro susp\nعدد 10 > Azitro 250 mg\n\nالى د.ايهاب الشريفي\nاختصاص اطفال / كلاس B\nجهزت م الغدير ..'),
    ['اوروك', null, 'الغدير', ['Azitro susp=10+0', 'Azitro 250 mg=10+0']]);
  check('1214 #8 «Devit 10,000 cap ⏎ العدد 50 ⏎ بونص 20%»',
    show('صيدلية نبع النقاء\nDevit 10,000 cap\nالعدد 50\nبونص 20%\nتجهز ترانزيت عبر مذخر التميز او الاتحاد'), ['نبع النقاء', null, 'التميز', ['Devit 10000 cap=50+10']]);
  const cat = [{ id: 1, name: 'Bleedaceas amp' }, { id: 2, name: 'Phytmenodine K1 10mg' }, { id: 3, name: 'Phytmenodine K1 2mg' },
    { id: 4, name: 'Osetron 8mg 4ml 5 amp' }, { id: 6, name: 'Monodoks 100mg' }, { id: 7, name: 'DEVIT 3 10.000IU 30CAP' },
    { id: 8, name: 'DEVIT 3 50.000IU 4CAP' }, { id: 9, name: 'DEVIT 3 5.000IU 30CAP' }, { id: 10, name: 'Vitamin C 1000mg' }];
  const link = (n) => brandDoseFallback(n, cat)?.canonicalItem?.id ?? null;
  check('1214 #1 «بليداسيز» ← Bleedaceas amp', link('بليداسيز'), 1);
  check('1214 #2 «Vitamin k1 / 10mg / Haver» ← Phytmenodine K1 10mg (لا عائلة Vitamin C)', link('Vitamin k1 / 10mg / Haver'), 2);
  check('1214 #3 «Ostern» ← Osetron', link('Ostern'), 4);
  check('1214 #3 «Ostern» مع جرعتين للعلامة ⇒ لا ربط', brandDoseFallback('Ostern', [...cat, { id: 5, name: 'Osetron 4mg 2ml 5 amp' }])?.canonicalItem ?? null, null);
  check('1214 #6 «mondokos» ← Monodoks 100mg', link('mondokos'), 6);
  check('1214 #8 «Devit 10000 cap» ← DEVIT 3 10.000IU (10000 جرعة لا عدد كبسولات)', link('Devit 10000 cap'), 7);
  check('1214 «Devit 5000 30cap» ← 5.000IU', link('Devit 5000 30cap'), 9);
}
// [/1214]

// [1216] دفعة «رسائل صحّحها المراجعون» 2026-12-16 (الموصل، الحلة، كربلاء، ذي قار، البصرة، ميسان، النجف).
{
  const { areSimilar } = await import('../server/lib/fuzzyMatch.js');
  const o = { formNumberQty: () => true };
  const show = (s) => { const r = parseOrderText(s); return [r.header.pharmacy, r.header.area, r.header.warehouse, r.itemLines.map(l => { const p = parseItemLine(l, o); return p ? `${p.name}=${p.quantity}+${p.bonus ?? 0}` : `✗ ${l}`; })]; };
  check('1216 #129 مستشفى / مذخر', show('مستشفى اطياف الموصل / مذخر الدواء الشافي\nAdrenaline 10pack\nSugaver 1 pack'),
    ['مستشفى اطياف الموصل', null, 'الدواء الشافي', ['Adrenaline=10+0', 'Sugaver=1+0']]);
  check('1216 #71 «مشتشفى» و«باكيت Atropin 30»', show('مشتشفى مديكانا / مذخر الدواء الشافي\nAdrenaline 30 باكيت\n باكيت Atropin 30\nTonix 5 باكيت'),
    ['مستشفى مديكانا', null, 'الدواء الشافي', ['Adrenaline=30+0', 'Atropin=30+0', 'Tonix=5+0']]);
  check('1216 #124 «5 ب»', show('5 ب Sciomir \nص ناجي سوادي \nد گوران \nم الجنوب'), ['ناجي سوادي', null, 'الجنوب', ['Sciomir=5+0']]);
  check('1216 #121 «+43 bouns» و«لمستشفى X»', show('Adrenalin amp 145psc +43 bouns \nمكتب النافع ترنزيت لمستشفى الحسن المجتبى (التركي)'),
    ['مستشفى الحسن المجتبى', null, null, ['Adrenalin amp=145+43']]);
  check('1216 #120 «صيدلية X / منطقة brand»', show('تم تجهيز صيدلية اصيل غالب / سوق الشيوخ devit-3 50,000\nعدد ٣٠ قطعة \n\nGetamisin 80 mg \nعدد ٢٠ قطعة'),
    ['اصيل غالب', 'سوق الشيوخ', null, ['devit-3 50000=30+0', 'Getamisin 80 mg=20+0']]);
  check('1216 #117 «20pcs صيدلية X»', show('Biogest 200mg pessaris \n20pcs صيدلية السدرة \nمذخر الراية'), ['السدرة', null, 'الراية', ['Biogest 200mg pessaris=20+0']]);
  check('1216 #112 «ص X 200 brand» و«...م Y»', show('ص الفرقدين 200 dydrofem\n50 biogest 200mg ...م الصادق'), ['الفرقدين', null, 'الصادق', ['dydrofem=200+0', 'biogest 200mg=50+0']]);
  check('1216 #111 «10vomibreak»', show('ص اللمسة الشافية 10vomibreak\n10 biogest 200mg م الضامن'), ['اللمسة الشافية', null, 'الضامن', ['vomibreak=10+0', 'biogest 200mg=10+0']]);
  check('1216 «20pcs» ليست علامة', parseItemLine('20pcs', o), null);
  check('1216 #85 «الى صيدلية X» ثم المذخر', show('Ziver 3mg\n30 قطعة\nالى صيدلية دواء الكندي \nساوة'), ['دواء الكندي', null, 'ساوة', ['Ziver 3mg=30+0']]);
  check('1216 «الى صيدلية» لا تغلب «ص»', show('ص النور\nZiver 10p\nالى صيدلية اليوم\nم ساوة')[0], 'النور');
  check('1216 #84 «ستوك الصيدلي كاملاً»', show('pantactive 20 mg \nصيدلية امنة محسن حمزة\nم/ستوك الصيدلي كاملاً').slice(0, 3), ['امنة محسن حمزة', null, 'الصيدلي']);
  check('1216 #75 «amp10p»', show('ص الاسراء \nDikloron amp10p \nمذخر الصادق'), ['الاسراء', null, 'الصادق', ['Dikloron amp=10+0']]);
  check('1216 #73 «الصيدلية سحبت»', show('بعد موافقه دكتور صادق جار الله \nعلى ماده EllE-Digest \nالصيدلية سحبت \n20 قطعه \nمذخر الفرات \nصيدلية المرجان'),
    ['المرجان', null, 'الفرات', ['EllE-Digest=20+0']]);
  const cat = [{ id: 1, name: 'Adrenaline 1mg/1m' }, { id: 2, name: 'Toinex amp' }];
  const link = (n) => brandDoseFallback(n, cat)?.canonicalItem?.id ?? null;
  check('1216 «Noreadrenaline» ليس Adrenaline', ['Noreadrenaline', 'Noradrenaline 1mg', 'Nor-adrenalin', 'نورادرينالين'].map(n => [link(n), areSimilar(n, 'Adrenaline 1mg/1m')]), Array(4).fill([null, false]));
  check('1216 «Adrenalin amp» ← Adrenaline', link('Adrenalin amp'), 1);
  check('1216 «Tonix» ← Toinex', link('Tonix'), 2);
}
// [/1216]

// [1217] قرارا صاحب المشروع 2026-12-16 (حالتا 122 و123).
{
  const stock = 'طلبيات مادة amikaver\nمذخر الصيدلي 200\nمذخر الوافي 100 \nمذخر الشامل 100 \nمذخر المورد 100';
  check('1217 #123 كمية المادة في كل مذخر = ستوك', isWarehouseStockList(stock), true);
  check('1217 #123 بعد إضافة صيدلية = طلبية', isWarehouseStockList(`${stock}\nص النور`), false);
  check('1217 مذخر واحد ليس ستوك', isWarehouseStockList('Amikaver 10 p\nمذخر الصيدلي 200'), false);
  check('1217 «م X» بدائل بلا أرقام ليست ستوك', isWarehouseStockList('Amikaver 10 p\nم الصيدلي\nم الوافي'), false);
  const h = (s) => { const x = parseOrderText(s).header; return [x.pharmacy, x.warehouse]; };
  check('1217 #122 «م الامام الحجة» مستشفى', h('م الامام الحجة \nSelovita amp 50p'), ['مستشفى الامام الحجة', null]);
  check('1217 مع صيدلية تبقى «م» مذخراً', h('ص النور\nSelovita amp 50p\nم الامام الحجة'), ['النور', 'الامام الحجة']);
  check('1217 «م الضامن» بلا صيدلية يبقى مذخراً', h('م الضامن\nSelovita amp 50p'), [null, 'الضامن']);
}
// [/1217]

// [1221] دفعة «ذاكرة التصحيحات» 2026-12-21 (الحالات 135–151). ما غيّره المراجِع باختياره (139، 140 الكمية،
// 144/145/137 حذف صنف) لا يُختبر كخطأ قراءة.
{
  const { isFeedbackText } = await import('../server/modules/orders/order-trigger.js');
  const { brandDoseFallback } = await import('../server/modules/orders/orders.service.js');
  const o = { formNumberQty: () => true };
  const show = (s) => { const r = parseOrderText(s); return [r.header.pharmacy, r.header.warehouse, r.itemLines.map(l => { const p = parseItemLine(l, o); return p ? `${p.name}=${p.quantity}+${p.bonus ?? 0}` : `✗ ${l}`; })]; };
  const T={151:'صيدلية الياسمين وداي حجر / مذخر سبأ\n100  gentaver 1amp',
150:'ص.رعد شاكر محمود\nDydrofem 10mg\nالعدد 20\nBiogest 400mg supp.\nالعدد 10....بونص 30%\nتجهز ترانزيت عبر مذخر الاسطورة او جوان او الاتحاد \n@276243874361445 @145797060554797',
149:'صيدلية دار التقوى \nLosapress 50/12.5 mg \nالعد. 10 \nLosapress 100/25mg \nالعدد 10 \nColastin L20mg \nالعدد 20  ( بونص 50‎%‎)\nتجهز من مذخر الرمادي الاهلي  او التميز او الاتحاد او الاسطورة \n@276243874361445',
148:'صيدلية الفيحاء \nAmuklavin 625mg \nعدد 100\nمذخر دجله \n@229880172130377 \nيريدهن يوم 25 \nفخاف المذخر ما ساحب رتب الطلبيه على وكت حتى يوم 25 كبل ينزلن',
147:'Ziver\nص جمال القمر\n20 قً\nساوة',146:'Genthaver\n100 p',
145:'Melcam 15 mg\n50 قطعة\nPandev 40mg\n50 قطعة\nصيدلية ماهر عبد الامير شناوه\nمن مذخر الفرات',
143:'Getamisin 80 mg  / 10 amp \n20 قطعة \nصيدلية الواحة/ قضاء الشطرة \nمذخر الفرات \n@229880172130377 \nابو طيبة  الغالي يريدوها باجر بأسرع وقت وي طلبية ال devit',
142:'بعد موافقه دكتور ميثم البكاء \nعلى ماده daytrix وريدي \nتم سحب الماده من قبل صيدلية ديماس \n30 قطعه \nوكتابه الماده بالاسم \nمذخر الفرات',
141:'بعد موافقه دكتور مصطفى سامر \nودكتور علي كريم \nعلى المادة sciomir \nتم سحب الماده من قبل الصيدلية \nانوار ذي قار \nعدد 10 \nمذخر دجله',
140:'صيدلية احمد جاسم جودة \n\nCandexil 50\nتم السحب',139:'بليداسيز\n2ق\nصيدليه الغد\nمذخر دجله',
138:'Potafast 50 mg\nازهار كامل\n5 قطع\nساوة',137:'صيدلية تبارك \nتم سحب \nAmuklavin 625mg \nعدد 50 \nAmuklavin 1g \nعدد 50 \nمذخر اللافندر \n@96658440372252',
136:'د. محمد رحيم الركابي / صيدلية البحر \n\nبعد الكول العلمي والزيارة المزدوجة مع د. أمير \n\nتم توفير devit-3 50,000 عدد ٣ قطع  + Vazkor 5 mg عدد ٢ قطعة \nكتجربة للمواد سيتم المتابعة مع الصيدلية لتثبيت الآيتم .',
135:'ص جوهرة الشهداء \nمذخر ا مزون \nAmoklavin es sus deva600/42\n10p'};
  const E = {
    151: ['الياسمين وداي حجر', 'سبأ', ['gentaver 1amp=100+0']],
    150: ['رعد شاكر محمود', 'الاسطورة', ['Dydrofem 10mg=20+0', 'Biogest 400mg supp=10+3']],
    149: ['دار التقوى', 'الرمادي الاهلي', ['Losapress 50/12.5 mg=10+0', 'Losapress 100/25mg=10+0', 'Colastin L20mg=20+10']],
    148: ['الفيحاء', 'دجله', ['Amuklavin 625mg=100+0']],
    147: ['جمال القمر', 'ساوة', ['Ziver=20+0']],
    143: ['الواحة', 'الفرات', ['Getamisin 80 mg / 10 amp=20+0']],
    142: ['ديماس', 'الفرات', ['daytrix وريدي=30+0']],
    141: ['انوار ذي قار', 'دجله', ['sciomir=10+0']],
    140: ['احمد جاسم جودة', null, ['Candexil=50+0']],
    138: ['ازهار كامل', 'ساوة', ['Potafast 50 mg=5+0']],
    137: ['تبارك', 'اللافندر', ['Amuklavin 625mg=50+0', 'Amuklavin 1g=50+0']],
    136: ['البحر', null, ['devit-3 50000=3+0', 'Vazkor 5 mg=2+0']],
    135: ['جوهرة الشهداء', 'امزون', ['Amoklavin es sus deva 600/42=10+0']],
  };
  for (const [k, e] of Object.entries(E)) {
    check(`1221 #${k}`, show(T[k]), e);
    check(`1221 #${k} طلبية لا فيدباك`, isFeedbackText(T[k]), false);
  }
  check('1221 «تم سحب» وحدها ليست منطقة', parseOrderText(T[137]).header.area, null);
  check('1221 صنف عربي بكميته تحت صنف لاتيني مع «ص» يبقى صنفاً', show('ص النور\nPotafast 50 mg\nديدروفوم\n30 ق')[2], ['✗ Potafast 50 mg', 'ديدروفوم=30+0']);
  check('1221 «Amoklavin 10p + bonus 2p» لا يُقسم', show('ص النور\nAmoklavin 10p + bonus 2p')[2].length, 1);
  check('1221 مذخر اوزون بخطأ إملائي ما زال يُعرف', parseOrderText('ص النور\nZiver 10p\nمذخر اوزن').header.warehouse, 'اوزون');
  const link = (n, names) => brandDoseFallback(n, names.map((name, id) => ({ id, name })))?.canonicalItem?.name ?? null;
  check('1221 gentaver 1amp', link('gentaver 1amp', ['Genthaver 80mg 2ml 5 amp', 'Genthaver 80mg 2ml 1 amp']), 'Genthaver 80mg 2ml 1 amp');
  check('1221 Amoklavin 600/42', link('Amoklavin es sus deva 600/42', ['AMOKLAVIN BID 625 500 125MG 10CAP', 'AMOKLAVIN BID 457MG SYRUP', 'AMOKLAVIN BID 1000MG 10TAB', 'Amoklavin ES 600/42.9 mg 100ml SUSP']), 'Amoklavin ES 600/42.9 mg 100ml SUSP');
  check('1221 Colastin L20mg', link('Colastin L20mg', ['COLASTIN - L 20 MG 30FILM TAB', 'COLASTIN - L 10 MG 30FILM TAB']), 'COLASTIN - L 20 MG 30FILM TAB');
}
// [/1221]

// [1223] ذي قار/النجف 2026-12-23.
{
  const o = { formNumberQty: () => true };
  const show = (s) => { const r = parseOrderText(s); return [r.header.pharmacy, r.header.warehouse, r.itemLines.map(l => { const p = parseItemLine(l, o); return p ? `${p.name}=${p.quantity}` : `✗ ${l}`; })]; };
  check('1223 «تم التجهيز ص. X Brand» سطر واحد', show('تم التجهيز ص. نور قاسم كشيش losapres 50/12.5 mg\n\nعدد ٨ قطع'), ['نور قاسم كشيش', null, ['losapres 50/12.5 mg=8']]);
  check('1223 «عدد ٥ قطع Brand» بلا «قطع» في الاسم', show('صيدلية الاندلس\nعدد ٥ قطع  Devit-3. 50,000\n\nعدد ٤ Colastin-L 20 mg\nقطع')[2].slice(0, 2), ['Devit-3 50000=5', 'Colastin-L 20 mg=4']);
  const req = 'يرجى تجهيز المذاخر بالمواد التالية\n\nم اريدو\nDikloron gel 200p\nLeaitam vial 10p\nTigecyclin vial 10p\nSinral 20p\nGynoprogest 20p\n\nم الصيدلي\nAzito 250 tab 100p';
  check('1223 «يرجى تجهيز المذاخر» = ستوك', isWarehouseStockList(req), true);
  check('1223 مذخران لكلٍّ أصنافه بلا جملة الطلب = ستوك', isWarehouseStockList(req.split('\n').slice(2).join('\n')), true);
  check('1223 مع صيدلية تبقى طلبية', isWarehouseStockList(`ص النور\n${req}`), false);
  check('1223 مذخر واحد وأصنافه طلبية لا ستوك', isWarehouseStockList('م اريدو\nDikloron gel 200p\nSinral 20p'), false);
}

// [1226] دفعة «ذاكرة التصحيحات» 2026-12-26 (الحالات 152–162). بلا معلومة في النص أصلاً: 155 و160 و162 (الصيدلية)، 161 (الكمية).
// بونص 157 المحفوظ (30) غير 30% من 1000.
{
  const { makeFormNumberQty } = await import('../server/lib/formNumberQty.js');
  const fnq = makeFormNumberQty(['DYDROFEM 10MG 20TAB', 'Biogest 200mg', 'Biogest 400mg', 'PANDEV 20MG', 'PANDEV 40MG']);
  const show = (s) => { const r = parseOrderText(s); return [r.header.pharmacy, r.header.area, r.header.warehouse, r.itemLines.map(l => { const p = parseItemLine(l, { formNumberQty: fnq }); return p ? `${p.name}=${p.quantity}+${p.bonus ?? 0}` : `✗ ${l}`; })]; };
  check('1226 #159 «اكسباير شهر 4»', show('صيدلية الود \nAzitro syrup \nالعدد 50  (بونص 100‎%‎) \nاكسباير شهر 4\nتجهز ترانزيت عبر مذخر الرمادي الأهلي \n@276243874361445'), ['الود', null, 'الرمادي الأهلي', ['Azitro syrup=50+50']]);
  check('1226 #158 «10dydrofem»', show('ص العميد 10dydrofem م.النخبة'), ['العميد', null, 'النخبة', ['dydrofem=10+0']]);
  check('1226 #157 «1,000» وبونص 30% واكسباير', show('صيدلية محمد طارق \nDaytrix I V\nالعدد 1,000\nبونص 30%\nاكسباير 2029/5\nتجهز ترانزيت عبر مذخر التميز \nوتم اخذ موافقة ابو بشير \n@276243874361445'), ['محمد طارق', null, 'التميز', ['Daytrix I V=1000+300']]);
  check('1226 #156 الكمية بعد المذخر', show('ص اللمسة الشافية biogest 200mg م الصادق او  الضامن..10'), ['اللمسة الشافية', null, 'الصادق', ['biogest 200mg=10+0']]);
  check('1226 #153 «مكتب X عن طريق مذخر Y»', show('Cafolin vial 2000p \nمكتب البروج عن طريق مذخر امازون'), ['البروج', null, 'امازون', ['Cafolin vial=2000+0']]);
  check('1226 #152 صنفان', show('صيدلية المسك المركزية \nDaytrix I.V\nالعدد 1,000\nبونص 30%\nChemacin amp\nالعدد 500 باكيت \nبونص 20%\nملاحظة : اكسباير بعيد حيل\nتجهز ترانزيت عبر مذخر طريق السلام  او الفصول الاربعة او شبر او التفاح الاخضر\n@145797060554797 \n@55143252922544'), ['المسك المركزية', null, 'طريق السلام', ['Daytrix I.V=1000+300', 'Chemacin amp=500+100']]);
  check('1227 #154 «Dydrofem 10» كمية', show('صيدلية البيادر / مذخر سبأ\nDydrofem 10'), ['البيادر', null, 'سبأ', ['Dydrofem=10+0']]);
  check('1227 «Dydrofem tab 10» كمية', show('ص النور\nDydrofem tab 10')[3], ['Dydrofem tab=10+0']);
  check('1227 «Dydrofem 10mg» جرعة', show('ص النور\nDydrofem 10mg')[3], ['✗ Dydrofem 10mg']);
  check('1227 «Dydrofem 10 ⏎ 20 قطعة» سطر الكمية يغلب', show('ص النور\nDydrofem 10\n20 قطعة')[3], ['Dydrofem 10=20+0']);
  check('1227 «20 ق ⏎ Dydrofem 10» الكمية السابقة تغلب', show('ص النور\n20 ق\nDydrofem 10')[3], ['Dydrofem 10=20+0']);
  check('1227 «Biogest 200» تبقى جرعة', show('ص النور\nBiogest 200')[3], ['✗ Biogest 200']);
  check('1226 «40 pandev» جرعة من عدة جرعات ⇒ لا حسم', parseItemLine('40 pandev', { formNumberQty: fnq }), null);
  check('1226 «50,000» وحدها ليست كمية', show('ص النور\nDevit-3\n50,000\n10 p')[3].some(x => /=50000/.test(x)), false);
  check('1226 «Devit 50,000 ⏎ العدد 1,000»', show('ص النور\nDevit 50,000\nالعدد 1,000')[3], ['Devit 50000=1000+0']);
  check('1226 «مذخر X 200» بعد صنف بكميته لا يغيّرها', show('ص النور\nAzitro 10p مذخر الصيدلي 200')[3], ['Azitro=10+0']);
  check('1226 «مكتب» لا يغلب الصيدلية', show('ص النور\nZiver 10p\nمكتب البروج عن طريق مذخر امازون')[0], 'النور');
  const cat = [{ id: 1, name: 'Daytrix ( Ceftriaxone ) 1g IV' }, { id: 2, name: 'Daytrix ( Ceftriaxone ) 1g IM' }];
  check('1226 «Daytrix I V» ← IV', brandDoseFallback('Daytrix I V', cat)?.canonicalItem?.id ?? null, 1);
}
// [/1226]

// [1228] ديوانية مكتب النسق 2026-12-24: «GynoEllez 20» = gynoelleze inimate wash 200ml.
{
  const { makeFormNumberQty } = await import('../server/lib/formNumberQty.js');
  const names = ['gynoelleze inimate wash 200ml', 'Gynoprogest 200mg', 'Gynoprogest 400mg', 'Gyno Pevaryl 150mg'];
  const fnq = makeFormNumberQty(names);
  const link = (n, list = names) => brandDoseFallback(n, list.map((name, id) => ({ id, name })))?.canonicalItem?.name ?? null;
  const r = parseOrderText('GynoEllez 20\nدايركت ⬅️ ص. تسكين');
  check('1228 الترويسة', [r.header.pharmacy, r.header.area, r.header.warehouse], ['تسكين', null, 'دايركت']);
  for (const l of ['GynoEllez 20', 'Gyno Ellez 20', 'Gynoelleze 20']) {
    const p = parseItemLine(l, { formNumberQty: fnq });
    check(`1228 «${l}» كمية`, p?.quantity ?? null, 20);
    check(`1228 «${l}» يُربط`, link(p?.name ?? ''), names[0]);
  }
  check('1228 «Gynoprogest 200» تبقى جرعة', parseItemLine('Gynoprogest 200', { formNumberQty: fnq }), null);
  check('1228 «Gyno Pevaryl» يبقى لصنفه', link('Gyno Pevaryl'), names[3]);
  check('1228 «Gynoprogest» لا يُربط بغيره', link('Gynoprogest'), null);
  check('1228 «دايركت» لا تغلب مذخراً مكتوباً', parseOrderText('ص النور\nZiver 10p\nدايركت\nمذخر الناقوس').header.warehouse, 'الناقوس');
  check('1228 «دايركت» قبل الصنف ليست منطقة', parseOrderText('ص النور\nدايركت\nZiver 10p').header.area, null);
}
// [/1228]

// [1229] ذي قار 2026-12-30: صنف وصيدليته في كل سطر = طلبية لكل صيدلية.
{
  const { splitMultiPharmacyText } = await import('../server/modules/orders/order-text-parse.js');
  const segs = (s) => splitMultiPharmacyText(s)?.map(x => { const r = parseOrderText(x); return [r.header.pharmacy, r.itemLines.map(l => { const p = parseItemLine(l); return p ? `${p.name}=${p.quantity}` : `✗ ${l}`; })]; }) ?? null;
  check('1229 صيدليتان', segs('١٠ قطع Monodoks صيدلية شط العرب\n\n١٠ قطع Monodoks صيدلية المجتبى\n\nتم السحب'),
    [['شط العرب', ['Monodoks=10']], ['المجتبى', ['Monodoks=10']]]);
  check('1229 ثلاث صيدليات', segs('10 قطع Monodoks صيدلية شط العرب\n5 قطع Ziver صيدلية المجتبى\n3 قطع Ziver صيدلية النور')?.map(x => x[0]), ['شط العرب', 'المجتبى', 'النور']);
  check('1229 الصيدلية أول السطر وصنف ثانٍ تحتها', segs('صيدلية النور 10 قطع Monodoks\nZiver 5p\nصيدلية الامل 3 قطع Ziver'),
    [['النور', ['Monodoks=10', 'Ziver=5']], ['الامل', ['Ziver=3']]]);
  check('1229 صنف بلا صيدلية بين سطرين لا يُحسم', segs('10 قطع Monodoks صيدلية شط العرب\nZiver 5p\n3 قطع Ziver صيدلية النور'), null);
  check('1229 الصيدلية نفسها تبقى باسم واحد (بطاقة واحدة)', [...new Set(segs('10 قطع Monodoks صيدلية النور\n5 قطع Ziver صيدلية النور').map(x => x[0]))], ['النور']);
}
// [/1229]

// [1230] «ذاكرة التصحيحات» 163–175 (2027-01-01). اختيار المراجِع لا خطأ قراءة: 170 و172 و173 و174 (سطر محذوف). 171 = [1229].
{
  const { makeFormNumberQty } = await import('../server/lib/formNumberQty.js');
  const formNumberQty = makeFormNumberQty(['DYDROFEM 10MG 20TAB', 'Biogest 200mg', 'Vazkor 5 mg', 'Azitro 250 mg']);
  const show = (s) => { const r = parseOrderText(s); return [r.header.pharmacy, r.header.warehouse, r.itemLines.map(l => { const p = parseItemLine(l, { formNumberQty }); return p ? `${p.name}=${p.quantity}` : `✗ ${l}`; })]; };
  check('1230 #175 «صيدلية X brand ⏎ 5 قطع»', show('صيدلية القلب candexil plus \n5 قطع'), ['القلب', null, ['candexil plus=5']]);
  check('1230 «صيدلية X Brand ⏎ 20 قطعة تم التجهيز»', show('صيدلية النسور Monodoks\n20 قطعة تم التجهيز'), ['النسور', null, ['Monodoks=20']]);
  check('1230 صيدلية باسم لاتيني بلا كمية تحتها لا تُقسم', show('صيدلية النور care\nZiver 10p')[2], ['Ziver=10']);
  check('1230 #170 «تجهز من X او Y»', show('صيدلية جنة الخالدية \nAzitro 250 mg \nالعدد 30\nGentamicin 80mg /2ml \nالعدد 10 \n.Devit 300.000 amp\nالعدد 30 \n\nتجهز من الرمادي الاهلي او التميز او اتحاد او اسطوره او قيادة او تفاح الأخضر او طريق السلام \n@276243874361445'),
    ['جنة الخالدية', 'الرمادي الاهلي', ['Azitro 250 mg=30', 'Gentamicin 80mg /2ml=10', 'Devit 300.000 amp=30']]);
  check('1230 #169 «مذخر X صيدلية Y»', show('\u200f300 dydrofem tab pcs \n30pcs biogest pessaris 200mg \nمذخر الثريا صيدلية النرجس'), ['النرجس', 'الثريا', ['dydrofem tab pcs=300', 'biogest pessaris 200mg=30']]);
  check('1230 #168 «لمذخر X ترانزيت الى صيدلية Y»', show('Glutathione .. 10 p\n\nلمذخر الرواد ترانزيت الى صيدلية الشابندر'), ['الشابندر', 'الرواد', ['Glutathione=10']]);
  check('1230 #167 «وتم توفير 30 قطعه»', show('موافقه دكتور فراس لطيف العسكري \nعلى ايتم daytrix  I.M \nوتم توفير 30 قطعه \nمذخر الفرات \nصيدلية بلازما'), ['بلازما', 'الفرات', ['daytrix I.M=30']]);
  check('1230 #166 «5 قطع تم التجهيز»', show('صيدلية حسين عواد مزهر  \nVazkor 5mg \n5 قطع تم التجهيز'), ['حسين عواد مزهر', null, ['Vazkor 5mg=5']]);
  check('1230 #165 «مجهز صيدليه راح يطلعها» ملاحظة', show('صيدليه الحدباء\nDydrofem \n300ق\nمذخر سما الفرات\n@229880172130377 \nمجهز صيدليه راح يطلعها'), ['الحدباء', 'سما الفرات', ['Dydrofem=300']]);
  check('1230 #164 «وصيدلية X طلبتة من مذخر Y»', show('Deksamet/ Osel / 50 باكيت \nموافقة الدكتورة ريا رشيد اختصاص النسائية على الايتم \nوصيدلية تبارك نور طلبتة من مذخر دجلة ابو طيبة الغالي باجر توصللهم'), ['تبارك نور', 'دجلة', ['Deksamet/ Osel=50']]);
  check('1230 #163 «م/القمة الاهلي» مستشفى', show('م/القمة الاهلي\nSugaver 200mg/2mL/ 10pcs\n@255185632940050').slice(0, 2), ['مستشفى القمة الاهلي', null]);
  check('1230 «م القمة الاهلي» مع صيدلية تبقى مذخراً', show('ص النور\nZiver 10p\nم القمة الاهلي').slice(0, 2), ['النور', 'القمة الاهلي']);
  check('1230 «م الرمادي الاهلي» بلا صيدلية يبقى مذخراً', show('م الرمادي الاهلي\nZiver 10p').slice(0, 2), [null, 'الرمادي الاهلي']);
  check('1230 «مذخر X الى صيدلية Y» لا تغلب صيدلية مكتوبة', show('ص النور\nZiver 10p\nمذخر الرواد الى صيدلية الشابندر').slice(0, 2), ['النور', 'الرواد']);
}
// [/1230]

// [1231] «Liv-ellez» = Ellezen 40000 IU (صاحب المشروع 2027-01-01) + قائمة «اختر الايتم» لا تبقى فارغة.
{
  const cat = ['Ellezen 40000 IU', 'Elle digest cap', 'gynoelleze inimate wash 200ml', 'Ziver 40mg', 'Daytrix 1g IM'].map((name, id) => ({ id, name }));
  for (const n of ['liv_ellez tab', 'Liv -ellez', 'Liv-ellez cap', 'livellez']) check(`1231 «${n}»`, brandDoseFallback(n, cat)?.canonicalItem?.name ?? null, 'Ellezen 40000 IU');
  check('1231 «GynoEllez» لا يتأثر', brandDoseFallback('GynoEllez', cat)?.canonicalItem?.name ?? null, 'gynoelleze inimate wash 200ml');
  const { suggestSimilar } = await import('../src/utils/itemSuggest.ts');
  const top = (q) => suggestSimilar(cat, q)[0]?.name ?? null;
  check('1231 اقتراح «liv_ellez tab»', top('liv_ellez tab'), 'Ellezen 40000 IU');
  check('1231 اقتراح «Gyno Ellez 20»', top('Gyno Ellez 20'), 'gynoelleze inimate wash 200ml');
  check('1231 اقتراح «datrix»', top('datrix'), 'Daytrix 1g IM');
  check('1231 «tab» وحدها لا تقترح', suggestSimilar(cat, 'tab').length, 0);
}
// [/1231]

console.log(failed ? `\n✗ ${failed} فشل` : '\n✓ كلها ناجحة');
process.exit(failed ? 1 : 0);
