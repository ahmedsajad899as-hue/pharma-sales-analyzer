// اختبار منطق «هل الفاتورة محفوظة سابقاً؟» (server/lib/manualDuplicateCheck.js) بلا قاعدة بيانات.
// npm run test:manual-duplicates
import { __test, flagConditionTransitDups, flagConditionSelfDups } from '../server/lib/manualDuplicateCheck.js';
import { addedByTargets, botOrderIdOf, compareOrigins, originsFromLogs } from '../server/lib/orderOrigin.js';
import { buildDuplicateReview, pruneReview } from '../server/lib/duplicateReview.js';
import { parseDeleteLogLine, pickLostToTransit } from '../server/lib/duplicateDeletions.js';
import { repKindOf, repKindsByName, transitNoRepReason } from '../server/lib/conditionFile.js';
import { addKeep, removeKeep, pickSharedSkips } from '../server/lib/dupKeep.js';

const { compareOrder, buildIncomingOrder, pharmKey, areaKey, dayOf, realInvoice } = __test;
let fail = 0;
const check = (name, got, want) => {
  const ok = got === want;
  if (!ok) fail++;
  console.log(`${ok ? '✓' : '✗'} ${name} → ${got}${ok ? '' : ` (المتوقع ${want})`}`);
};

const NOW = new Date('2026-10-16T09:00:00Z');
const exItem = (name, qty, company = 'deva') => ({ itemId: null, name, keys: new Set([name.toLowerCase()]), qty, company });
// فاتورة 67644 كما في ملف الكوديشن (الرشاقة / الدورة)
const saved = {
  invoice: realInvoice('67644'), rawInvoice: '67644',
  pharmacy: pharmKey('الرشاقه'), pharmacyName: 'الرشاقه', area: areaKey('الدورة'), areaName: 'الدورة',
  day: dayOf(new Date('2026-10-14T00:00:00Z')), savedDay: dayOf(new Date('2026-10-15T10:00:00Z')),
  items: [
    exItem('AMOKLAVIN BID 625 500 125MG 10CAP', 50),
    exItem('AMOKLAVIN BID 1000MG 10TAB', 50),
    exItem('AMOKLAVIN BID 457MG SYRUP', 50),
  ],
};
const inc = (rows, receivedAt = NOW) =>
  buildIncomingOrder('g', rows.map((r, i) => ({ _index: i, ...r })), null, dayOf(receivedAt));
const level = (rows, ex = saved, at) => compareOrder(inc(rows, at), ex)?.level ?? 'new';

// 1) نفس الصورة أُعيد رفعها: نفس الرقم، قراءة سعر مختلفة لا تهم
check('إعادة رفع نفس الفاتورة', level([
  { invoiceNumber: '67644', date: '2026-10-14', pharmacy: 'ص الرشاقة', area: 'الدورة', item: 'AMOKLAVIN BID 625 500 125MG 10CAP', quantity: 50 },
  { invoiceNumber: '67644', date: '2026-10-14', pharmacy: 'ص الرشاقة', area: 'الدورة', item: 'AMOKLAVIN BID 1000MG 10TAB', quantity: 50 },
  { invoiceNumber: '67644', date: '2026-10-14', pharmacy: 'ص الرشاقة', area: 'الدورة', item: 'AMOKLAVIN BID 457MG SYRUP', quantity: 50 },
]), 'duplicate');

// 2) طلبية نصية ناقصة (بلا رقم ولا تاريخ) بعد حفظ الصورة
check('طلبية نصية بعد الصورة', level([
  { pharmacy: 'الرشاقة', area: 'الدورة', item: 'AMOKLAVIN BID 1000MG 10TAB', quantity: 50 },
  { pharmacy: 'الرشاقة', area: 'الدورة', item: 'AMOKLAVIN BID 457MG SYRUP', quantity: 50 },
]), 'duplicate');

// 3) العكس: نُصّ صنفان محفوظان أولاً، ثم وصلت الصورة بثلاثة ⇒ جزئية (الثالث جديد)
const textSaved = { ...saved, invoice: '', rawInvoice: '', day: null, items: saved.items.slice(1) };
check('صورة بعد طلبية نصية ناقصة', level([
  { invoiceNumber: '67644', date: '2026-10-14', pharmacy: 'الرشاقة', area: 'الدورة', item: 'AMOKLAVIN BID 625 500 125MG 10CAP', quantity: 50 },
  { invoiceNumber: '67644', date: '2026-10-14', pharmacy: 'الرشاقة', area: 'الدورة', item: 'AMOKLAVIN BID 1000MG 10TAB', quantity: 50 },
  { invoiceNumber: '67644', date: '2026-10-14', pharmacy: 'الرشاقة', area: 'الدورة', item: 'AMOKLAVIN BID 457MG SYRUP', quantity: 50 },
], textSaved), 'partial');

// 4) صيدلية أخرى بنفس الأصناف والكميات ⇒ ليست مكررة
check('صيدلية مختلفة', level([
  { pharmacy: 'ياسر عمار حسين', area: 'البياع', item: 'AMOKLAVIN BID 1000MG 10TAB', quantity: 50 },
]), 'new');

// 5) نفس الصيدلية لكن بعد شهر ⇒ طلبية جديدة
check('نفس الصيدلية بعد شهر', level([
  { date: '2026-11-20', pharmacy: 'الرشاقة', area: 'الدورة', item: 'AMOKLAVIN BID 1000MG 10TAB', quantity: 50 },
]), 'new');

// 6) رقمان حقيقيان مختلفان لنفس الصيدلية ⇒ فاتورتان
check('رقم فاتورة مختلف', level([
  { invoiceNumber: '67990', date: '2026-10-14', pharmacy: 'الرشاقة', area: 'الدورة', item: 'AMOKLAVIN BID 1000MG 10TAB', quantity: 20 },
]), 'new');

// 7) جرعة مختلفة لا تُعدّ نفس الصنف (حارس الجرعة)
check('جرعة مختلفة', level([
  { pharmacy: 'الرشاقة', area: 'الدورة', item: 'AMOKLAVIN BID 400/57MG SUSP', quantity: 50 },
]), 'new');

// 8) نفس الأصناف لكن الكمية مختلفة ⇒ محتملة فقط
check('كمية مختلفة', level([
  { pharmacy: 'الرشاقة', area: 'الدورة', item: 'AMOKLAVIN BID 1000MG 10TAB', quantity: 20 },
  { pharmacy: 'الرشاقة', area: 'الدورة', item: 'AMOKLAVIN BID 457MG SYRUP', quantity: 10 },
]), 'possible');

// 9) BOT-<id> رقم تركيبي لا يُعدّ رقم فاتورة
check('رقم BOT تركيبي', realInvoice('BOT-55'), '');

// 10) صورة فاتورة المذخر لطلبية جهّزها ميركاتو: رقم الفاتورة غير رقم طلبية ميركاتو،
//     والفاتورة بعد التجهيز بيومين ⇒ مكررة (رقمان مختلفان لا ينفيان التطابق هنا)
const mercatoSaved = { ...saved, mercato: true, invoice: realInvoice('M-88123'), rawInvoice: 'M-88123', area: areaKey('الدوره') };
check('صورة فاتورة طلبية ميركاتو', level([
  { invoiceNumber: '5521', date: '2026-10-16', pharmacy: 'صيدلية الرشاقة', area: 'الدورة', item: 'AMOKLAVIN BID 1000MG 10TAB', quantity: 50 },
  { invoiceNumber: '5521', date: '2026-10-16', pharmacy: 'صيدلية الرشاقة', area: 'الدورة', item: 'AMOKLAVIN BID 457MG SYRUP', quantity: 50 },
], mercatoSaved), 'duplicate');
check('نفس رقم الفاتورة مع ملف كوديشن ⇒ ما زالت فاتورتين', level([
  { invoiceNumber: '5521', date: '2026-10-16', pharmacy: 'صيدلية الرشاقة', area: 'الدورة', item: 'AMOKLAVIN BID 1000MG 10TAB', quantity: 50 },
], { ...mercatoSaved, mercato: false }), 'new');
check('ميركاتو: صيدلية أخرى ⇒ جديدة', level([
  { invoiceNumber: '5521', date: '2026-10-16', pharmacy: 'النور', area: 'الدورة', item: 'AMOKLAVIN BID 1000MG 10TAB', quantity: 50 },
], mercatoSaved), 'new');

// 11) حالتا 2026-10-21: نفس الصيدلية والصنف والكمية، لكن ميركاتو جهّزها مذخر آخر ⇒ طلبية جديدة
const mercatoOrder = (pharmacy, warehouse, item, qty) => ({
  invoice: '', rawInvoice: '', mercato: true, pharmacy: pharmKey(pharmacy), pharmacyName: pharmacy, area: '', areaName: '',
  warehouse, warehouseKey: __test.whKey(warehouse),
  day: dayOf(new Date('2026-10-12T00:00:00Z')), savedDay: dayOf(NOW), items: [exItem(item, qty)],
});
check('هيثم عكلة: المنارة (ميركاتو) ≠ العهد الجديد (البوت)', level([
  { date: '2026-10-12', pharmacy: 'هيثم عكلة حنون', area: 'مدينة الصدر', warehouse: 'العهد الجديد', item: 'CANDEXIL PLUS 16/12.5MG 28TAB', quantity: 10 },
], mercatoOrder('هيثم عكله حنون', 'المنارة - بغداد', 'CANDEXIL PLUS 16/12.5MG 28TAB', 10)), 'new');
check('شناشيل: طريق السلام (ميركاتو) ≠ سما المحيط (البوت)', level([
  { date: '2026-10-12', pharmacy: 'شناشيل', area: 'بغداد الجديدة', warehouse: 'سما المحيط', item: 'PANDEV 40MG 14TAB', quantity: 10 },
], mercatoOrder('الشناشيل', 'طريق السلام - بغداد', 'PANDEV 40MG 14TAB', 10)), 'new');
check('نفس المذخر بصيغتين («مذخر المنارة» = «المنارة - بغداد») ⇒ مكررة', level([
  { date: '2026-10-12', pharmacy: 'هيثم عكلة حنون', warehouse: 'مذخر المنارة', item: 'CANDEXIL PLUS 16/12.5MG 28TAB', quantity: 10 },
], mercatoOrder('هيثم عكله حنون', 'المنارة - بغداد', 'CANDEXIL PLUS 16/12.5MG 28TAB', 10)), 'duplicate');
check('البوت بلا مذخر ⇒ يبقى التنبيه', level([
  { date: '2026-10-12', pharmacy: 'هيثم عكلة حنون', item: 'CANDEXIL PLUS 16/12.5MG 28TAB', quantity: 10 },
], mercatoOrder('هيثم عكله حنون', 'المنارة - بغداد', 'CANDEXIL PLUS 16/12.5MG 28TAB', 10)), 'duplicate');

// 12) زر «قارن» في ملف اللكوديشن: سطر ميركاتو بأعمدة الجدول، والطرف الآخر من الترانزيت
const line = __test.mercatoLineView({
  id: 9, quantity: 20, totalValue: 121120, saleDate: new Date('2026-10-12T00:00:00Z'),
  item: { name: 'AMOKLAVIN BID 1000MG 10TAB' }, area: { name: 'الدورة', province: { name: 'بغداد' } }, customer: { name: 'الرشاقة' },
  rawData: JSON.stringify({ 'رقم طلبية المذخر': '5521', 'اسم المذخر': 'بلاتين - بغداد', 'الصنف': 'Deva', 'اسم المندوب': 'محمود بلال', 'كمية البونص': '5', 'السعر': '6056' }),
}, 'USD');
check('سطر ميركاتو: الرقم', line.invoice, '5521');
check('سطر ميركاتو: المذخر', line.warehouse, 'بلاتين - بغداد');
check('سطر ميركاتو: الشركة', line.company, 'Deva');
check('سطر ميركاتو: البونص', line.bonus, 5);
check('سطر ميركاتو: السعر', line.unitPrice, 6056);
check('سطر ميركاتو: المحافظة', line.province, 'بغداد');
check('سطر ميركاتو: العملة', line.currency, 'USD');
check('سطر ميركاتو: تاريخ', line.date, '2026-10-12');
const noPrice = __test.mercatoLineView({ id: 10, quantity: 4, totalValue: 100, saleDate: new Date(0), rawData: '{}' }, null);
check('بلا سعر ⇒ القيمة ÷ الكمية', noPrice.unitPrice, 25);
check('بلا بونص ⇒ 0', noPrice.bonus, 0);
check('بلا تاريخ (علامة 1970) ⇒ فارغ', noPrice.date, '');
check('بلا عملة ⇒ IQD', noPrice.currency, 'IQD');

const baseRow = { pharmacy: 'النور', warehouse: 'بلاتين', item: 'PANDEV 40MG 14TAB', company: 'Deva', quantity: 10, bonus: 0, unitPrice: 100, total: 1000, area: '', province: 'بغداد', invoice: '' };
const condRow = { ...baseRow, id: 1, date: '2026-10-12', rep: 'محمود بلال', source: 'بوت تلكرام', bonus: 2 };
const transitCopies = [
  { ...baseRow, id: 2, date: '2026-10-10', rep: 'علي', source: 'ترانزيت', transit: true },
  { ...baseRow, id: 2, date: '2026-10-10', rep: 'سارة', source: 'ترانزيت', transit: true },
];
flagConditionTransitDups([{ rows: [condRow] }, { rows: [transitCopies[0]] }, { rows: [transitCopies[1]] }]);
check('ترانزيت: صف اللكوديشن يرى كل مندوبي الترانزيت', condRow.transitMatch?.other?.rep, 'علي، سارة');
check('ترانزيت: صف اللكوديشن يرى الايتم', condRow.transitMatch?.other?.item, 'PANDEV 40MG 14TAB');
check('ترانزيت: علامة الترانزيت في الطرف الآخر', condRow.transitMatch?.other?.transit, true);
check('ترانزيت: كل نسخة ترى صف اللكوديشن', transitCopies.every(c => c.transitMatch?.other?.id === 1), true);
check('ترانزيت: بونص الطرف الآخر', transitCopies[1].transitMatch?.other?.bonus, 2);

// ── قرار «ليست مكررة — إبقاء» وقائمة «الطلبيات المكررة» ──
const mk = (o) => ({ ...baseRow, date: '2026-10-12', rep: 'علي', source: 'إضافة يدوية من التطبيق', ...o });
const run = (rows) => { for (const r of rows) { delete r.transitMatch; delete r.selfDup; } flagConditionTransitDups([{ rows }]); flagConditionSelfDups([{ rows }]); return buildDuplicateReview({ sheets: [{ rows }], companySheet: { rows: rows.map(r => ({ ...r, transitMatch: undefined })) } }); };
const c1 = mk({ id: 11 }), c2 = mk({ id: 12, item: 'Osetron 8mg 4ml 5 amp', quantity: 50 }), c3 = mk({ id: 13, item: 'Toinex amp', quantity: 20 });
const t1 = mk({ id: 21, date: '2026-10-11', source: 'ترانزيت', transit: true, invoice: 'SAL1' }), t2 = mk({ id: 22, date: '2026-10-11', source: 'ترانزيت', transit: true, invoice: 'SAL1', item: 'Osetron 8mg 4ml 5 amp', quantity: 50 });
let rv = run([c1, c2, c3, t1, t2]);
check('المراجعة: صنفان لنفس الطلبيتين = بطاقة واحدة', rv.cases.length, 1);
check('المراجعة: صنفان مطابقان', rv.cases[0].lines.length, 2);
check('المراجعة: الصنف غير المكرر يُعرض ولا يُمسح', rv.cases[0].aRest.map(x => x.id).join(), '13');
check('المراجعة: صف اللكوديشن يُمسح والترانزيت لا', `${rv.cases[0].a.deletable}/${rv.cases[0].b.deletable}`, 'true/false');
for (const l of rv.cases[0].lines) { const row = [c1, c2].find(r => r.id === l.a.id); row.dupKeep = addKeep(row.dupKeep, { kind: l.keep.kind, id: l.keep.otherId, sig: l.keep.sig }); }
rv = run([c1, c2, c3, t1, t2]);
check('بعد الإبقاء: لا اشتباه', rv.cases.length, 0);
check('بعد الإبقاء: تظهر في «تم إبقاؤها»', rv.kept.length, 2);
t1.id = 921;
check('إعادة رفع ملف المكتب بمعرّف جديد: يبقى القرار', run([c1, c2, c3, t1, t2]).cases.length, 0);
c1.dupKeep = removeKeep(c1.dupKeep, 'transit', 21);
check('التراجع يعيد الاشتباه', run([c1, c2, c3, t1, t2]).cases.length, 1);
const s1 = mk({ id: 31 }), s2 = mk({ id: 32 });
rv = run([s1, s2]);
check('داخل الملف: زوج واحد لا اثنان', rv.cases.length === 1 && rv.cases[0].lines.length === 1, true);
check('داخل الملف: يمكن مسح أي منهما', rv.cases[0].a.deletable && rv.cases[0].b.deletable, true);
s1.dupKeep = [{ kind: 'self', id: 32, sig: '' }];
check('داخل الملف: الإبقاء يُنهي الاشتباه على الطرفين', run([s1, s2]).cases.length, 0);
check('داخل الملف: نسخة ثالثة جديدة تبقى مشتبهة', run([s1, s2, mk({ id: 33 })]).cases.length > 0, true);

// نوع المندوب في كل طلبية (علمي/مسوق) — طلب 2026-12-25
const kinds = repKindsByName([{ name: 'سجاد احمد', kind: repKindOf('scientific_rep', null) }, { name: 'ذو الفقار علي', kind: repKindOf('scientific_rep', 'pharmacy') }, { name: 'علي حسن', kind: 'sci' }, { name: 'علي حسن', kind: 'marketer' }]);
const k1 = mk({ id: 41, rep: 'سجاد احمد' }), k2 = mk({ id: 42, rep: 'ذو الفقار علي' });
flagConditionSelfDups([{ rows: [k1, k2] }]);
rv = buildDuplicateReview({ sheets: [{ rows: [k1, k2] }], companySheet: null, repKinds: kinds });
check('نوع المندوب: علمي مقابل مسوق', `${rv.cases[0].a.reps[0].kind}/${rv.cases[0].b.reps[0].kind}`, 'sci/marketer');
check('نوع المندوب: اسم بنوعين ⇒ بلا تخمين', kinds['علي حسن'], undefined);
check('نوع المندوب: تيم ليدر مسوقين', repKindOf('team_leader', 'pharmacy'), 'marketer_leader');

// «مكررة — احسبها للمندوبين»: الستوك مرة واحدة — طلب 2026-12-25
const sh = (id) => [{ kind: 'self', id, sig: '', mode: 'shared' }];
const skips = (rows) => [...pickSharedSkips(rows)].sort().join();
check('مشتركة: يُحسب من عُرف مذخره', skips([{ id: 1, dupKeep: sh(2), matched: false, qty: 100 }, { id: 2, matched: true, qty: 100 }]), '1');
check('مشتركة: كلاهما بمذخر ⇒ الأكبر مع البونص', skips([{ id: 1, dupKeep: sh(2), matched: true, qty: 100 }, { id: 2, matched: true, qty: 130 }]), '1');
check('مشتركة: ثلاث نسخ مترابطة ⇒ واحدة', skips([{ id: 1, dupKeep: sh(2), matched: true, qty: 5 }, { id: 2, dupKeep: sh(3), matched: true, qty: 5 }, { id: 3, matched: true, qty: 5 }]), '2,3');
check('مشتركة: النظير مُسح ⇒ تُحسب الباقية', skips([{ id: 1, dupKeep: sh(2), matched: true, qty: 5 }]), '');
check('«ليست مكررة» ⇒ تُحسب الاثنتان', skips([{ id: 1, dupKeep: [{ kind: 'self', id: 2, sig: '' }], matched: true, qty: 5 }, { id: 2, matched: true, qty: 5 }]), '');
k1.dupKeep = sh(42); delete k1.selfDup; delete k2.selfDup; flagConditionSelfDups([{ rows: [k1, k2] }]);
rv = buildDuplicateReview({ sheets: [{ rows: [k1, k2] }], companySheet: null, repKinds: kinds });
check('مشتركة: تخرج من القائمة وتظهر بنوع قرارها', `${rv.cases.length}/${rv.kept[0]?.shared}`, '0/true');
const why = (reps, o) => transitNoRepReason(reps, { kind: 'scientific', placeName: 'كركوك', ...o });
check('بلا مندوب: الايتم خارج ايتماته', why([{ name: 'ابراهيم', fits: true, place: true }]), 'الايتم ليس ضمن ايتمات مندوب علمي في كركوك: ابراهيم');
check('بلا مندوب: ترانزيت فارمسي بلا مسوق', why([{ name: 'ابراهيم', fits: false, place: true }], { kind: 'pharmacy' }).includes('ولا يوجد مسوق'), true);
check('بلا مندوب: المكان مجهول', why([], { placeName: '' }), 'لم تُعرف منطقة الصيدلية ولا محافظتها');

// العرض الفوري من النسخة المحفوظة: ما حُسم أو مُسح بعد حسابها لا يظهر
const p1 = mk({ id: 51, rep: 'أ' }), p2 = mk({ id: 52, rep: 'ب' });
flagConditionSelfDups([{ rows: [p1, p2] }]);
const cached = buildDuplicateReview({ sheets: [{ rows: [p1, p2] }], companySheet: null });
const left = (m) => pruneReview(cached, new Map(m)).cases.length;
const pk = pruneReview(cached, new Map([[51, [{ kind: 'self', id: 52, at: '2026-12-27', by: 'س' }]], [52, null]]));
check('النسخة المحفوظة: الإبقاء الجديد يدخل المحسومة فوراً ومرة واحدة', `${pk.cases.length}/${pk.kept.length}/${pk.kept[0]?.saleId}`, '0/1/51');
const logLine = parseDeleteLogLine('[dup-review] delete file=280 user=43: [{"id":7,"quantity":20}]');
check('سجل الخادم القديم يُقرأ', `${logLine?.fileId}/${logLine?.userId}/${logLine?.sales[0].id}`, '280/43/7');
check('النسخة المحفوظة: بلا تغيير تبقى', left([[51, null], [52, null]]), 1);
check('النسخة المحفوظة: صف مُسح يُسقط البطاقة', left([[51, null]]), 0);
check('النسخة المحفوظة: قرار محفوظ على أي طرف يُسقطها', `${left([[51, sh(52)], [52, null]])}/${left([[51, null], [52, sh(51)]])}`, '0/0');

// إلغاء ترانزيت العلميين (2026-12-27): ما مُسح مقابله لم يعد محسوباً لأحد
const lr = (o) => ({ id: 1, date: '2026-12-20', pharmacy: 'البهجة', warehouse: 'الريان', item: 'Atropin', itemId: 9, quantity: 20, ...o });
const lostOf = (d, t = [], alive = []) => [...pickLostToTransit(d, t, alive)].join();
const tw = lr({ id: 100, date: '2026-12-18' });
check('ممسوح مقابل ترانزيت علمي ⇒ غير محسوب', lostOf([{ kind: 'transit', sciTwin: true, row: lr() }]), '1');
check('ممسوح مقابل ترانزيت فارمسي ⇒ محسوب للمسوق', lostOf([{ kind: 'transit', sciTwin: false, row: lr() }], [tw]), '');
check('ممسوح قديم يطابق ترانزيتاً ⇒ غير محسوب، حتى لو صفّان', lostOf([{ kind: '', row: lr() }, { kind: '', row: lr({ id: 2 }) }], [tw]), '1,2');
check('ممسوح قديم بلا ترانزيت مطابق ⇒ لا يُعلَّم', lostOf([{ kind: '', row: lr({ quantity: 5 }) }], [tw]), '');
check('له نظيرة باقية في اللكوديشن ⇒ محسوب بها', lostOf([{ kind: 'transit', sciTwin: true, row: lr() }], [], [lr({ id: 3, date: '2026-12-21' })]), '');

// ── أصل الطلبيتين: رسالة قُرئت مرتين أم رسالتان؟ (زمزم، كربلاء 2026-12-16) ──
{
  const og = (o) => ({ orderId: 1, chat: 'كربلاء شركات النسق', text: 'زمزم 2', ...o });
  check('رقم الطلبية من BOT-', String([botOrderIdOf('BOT-1799'), botOrderIdOf('BOT-VB12'), botOrderIdOf('5521'), botOrderIdOf(null)]), '1799,,,');
  check('أصل مجهول ⇒ لا حكم', compareOrigins(og(), undefined), null);
  check('نفس معرّف الرسالة ⇒ قُرئت مرتين', compareOrigins(og({ messageId: 'A' }), og({ orderId: 2, messageId: 'A' })), 'same_message');
  check('معرّفان ⇒ رسالتان', compareOrigins(og({ messageId: 'A' }), og({ orderId: 2, messageId: 'B' })), 'two_messages');
  check('كروبان', compareOrigins(og(), og({ orderId: 2, chat: 'امزون' })), 'other_chat');
  check('قديمة بلا معرّف ونفس النص ⇒ بلا جزم', compareOrigins(og(), og({ orderId: 2, text: 'زمزم  2' })), 'same_text');
  check('نص مختلف', compareOrigins(og(), og({ orderId: 2, text: 'زمزم 3' })), 'other_text');
  const m = originsFromLogs([{ chatTitle: 'x', routedTo: [{ orderId: 7 }] }, { chatTitle: 'y', sourceText: 't', routedTo: [{ orderId: 7, messageId: 'Z' }, { orderId: 9 }] }, { routedTo: null }], new Set([7]));
  check('السجل ← الأصل، والأحدث يفوز', String([m.size, m.get(7).chat, m.get(7).messageId]), '1,y,Z');
}

// ── رقم القائمة المختلف في إكسل المسوقين = طلبيتان (صيدلية المنزل 2026-12-27) ──
{
  const flagged = (a, b) => flagConditionSelfDups([{ rows: [mk({ id: 901, source: 'إكسل اللكوديشن', ...a }), mk({ id: 902, source: 'إكسل اللكوديشن', ...b })] }]);
  check('إكسل برقمين مختلفين ⇒ ليست مكررة', flagged({ invoice: '5341818' }, { invoice: '5300560' }), 0);
  check('إكسل بنفس الرقم ⇒ مكررة', flagged({ invoice: '5341818' }, { invoice: '5341818' }), 1);
  check('إكسل وأحدهما بلا رقم ⇒ مشتبه بها', flagged({ invoice: '5341818' }, { invoice: '' }), 1);
  check('إكسل مقابل فاتورة مصوّرة برقم مختلف ⇒ مشتبه بها', flagged({ invoice: '5341818' }, { invoice: '99', source: 'فاتورة يدوية' }), 1);
}

// ── «احفظ رغم ذلك» مع مسوق = محسومة (2027-01-01، صيدلية النسور / ذي قار) ──
{
  const { confirmedPairs, marketerLookup } = await import('../server/lib/dupConfirmOnSave.js');
  const isM = marketerLookup([
    { id: 1, name: 'حسين فاضل', marketer: false }, { id: 2, name: 'كرار حيدر / فارمسي / الناصرية', marketer: true }, { id: 3, name: 'علي صباح', marketer: false },
  ]);
  const row = (id, rep, over = {}) => ({ id, itemId: 7, item: 'Monodoks 100mg', pharmacy: 'النسور', qty: 20, rep, ...over });
  const old = [row(10, 'كرار حيدر / فارمسي / الناصرية', { pharmacy: 'صيدلية النسور' }), row(11, 'كرار حيدر / فارمسي / الناصرية', { itemId: 8, item: 'DEVIT 3 300.000IU 1AMP', qty: 300 })];
  const n = (a, b) => JSON.stringify(confirmedPairs(a, b, isM).map(p => [p.saleId, p.otherId]));
  check('تأكيد مع مسوق: الصنف المكرر وحده يُحسم', n([row(20, 'حسين فاضل')], old), '[[20,10]]');
  check('مع مندوب علمي آخر: يبقى للمراجعة', n([row(20, 'حسين فاضل')], [row(12, 'علي صباح')]), '[]');
  check('المندوب نفسه: يبقى للمراجعة', n([row(20, 'حسين فاضل')], [row(13, 'حسين فاضل')]), '[]');
  check('مندوب غير معروف: يبقى للمراجعة', n([row(20, 'حسين فاضل')], [row(14, 'سيف نزار')]), '[]');
  check('كمية مختلفة: لا حسم', n([row(20, 'حسين فاضل')], [row(15, 'كرار حيدر / فارمسي / الناصرية', { qty: 30 })]), '[]');
  // القرار المحفوظ يُخفي الزوج من الكاشف نفسه
  const sheet = (keep) => [{ rows: [
    { id: 10, itemId: 7, item: 'Monodoks 100mg', quantity: 20, pharmacy: 'صيدلية النسور', warehouse: 'سما الفرات', date: '2026-12-29', rep: 'كرار حيدر' },
    { id: 20, itemId: 7, item: 'Monodoks 100mg', quantity: 20, pharmacy: 'النسور', warehouse: '', date: '2026-12-28', rep: 'حسين فاضل', ...(keep ? { dupKeep: addKeep(null, { kind: 'self', id: 10, sig: '', mode: 'shared' }) } : {}) },
  ] }];
  check('قبل القرار: يظهر في المكررة', flagConditionSelfDups(sheet(false)), 1);
  check('بعد القرار: لا يعود', flagConditionSelfDups(sheet(true)), 0);
}

// «من أضافها» للإضافة اليدوية وحدها: لا لطلبية الكروب، ولا لنظير من ملف ميركاتو
{
  const side = (id, o = {}) => ({ deletable: true, ...o, id });
  const cs = (kind, a, b) => ({ kind, a, b, lines: [{ a: { id: a.id }, b: { id: b.id } }] });
  const t = (c) => addedByTargets([c]).map(([, s]) => s).join('');
  check('إضافتان يدويتان: الاثنتان', t(cs('self', side(1), side(2))), 'ab');
  check('كروب مقابل يدوية: اليدوية فقط', t(cs('self', side(1, { origin: {} }), side(2))), 'b');
  check('مقابل ميركاتو: طرف اللكوديشن فقط', t(cs('mercato', side(1), side(2, { deletable: false }))), 'a');
}

// المندوب حذف رسالته بعد الحفظ
{
  const { orderIdsOfMessage, pickRevokedRows } = await import('../server/lib/revokedSavedOrders.js');
  const ids = orderIdsOfMessage([{ routedTo: [{ orderId: 12, messageId: 'M1' }, { orderId: 13, messageId: 'M2' }] }, { routedTo: [{ orderId: 14, messageId: 'M1' }] }, { routedTo: null }], 'M1');
  check('طلبيات الرسالة وحدها', [...ids].join(), '12,14');
  const sales = [{ id: 1, raw: { _botOrderId: 12, invoiceNumber: '5531' } }, { id: 2, raw: { invoiceNumber: 'BOT-14' } }, { id: 3, raw: { invoiceNumber: 'BOT-123' } }, { id: 4, raw: { invoiceNumber: 'BOT-VB12' } }];
  const go = (priors) => { const r = pickRevokedRows(sales, priors, ids); return [r.remove.map(x => x.id).join(), r.kept.map(x => x.id).join()].join('|'); };
  check('صفوف الطلبية فقط (لا BOT-123 ولا لصق)', go([]), '1,2|');
  check('طلبية أخرى مُسحت مقابله: يبقى', go([{ otherId: 1, raw: { invoiceNumber: 'BOT-99' } }]), '2|1');
  check('الممسوح مقابله من نفس الرسالة: يُمسح', go([{ otherId: 1, raw: { invoiceNumber: 'BOT-14' } }]), '1,2|');
  const o = (orderId, at, sender = 'محمد') => ({ orderId, at, sender, chat: 'ديوانية', text: 'ص. الياسر' });
  check('نفس اللحظة: رسالة قُرئت مرتين', compareOrigins(o(1143, '2026-12-06T17:49:36.100Z'), o(1144, '2026-12-06T17:49:36.900Z')), 'same_moment');
  check('بعد دقيقة: نفس النص فقط', compareOrigins(o(1, '2026-12-06T17:49:36Z'), o(2, '2026-12-06T17:50:36Z')), 'same_text');
}

if (fail) { console.error(`\n${fail} اختبار فشل`); process.exit(1); }
console.log('\nكل الاختبارات نجحت');
