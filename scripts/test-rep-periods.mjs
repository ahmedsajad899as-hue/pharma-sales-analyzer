// اختبار قواعد فترات المندوب الصرفة (server/lib/repPeriods.js) — بلا قاعدة بيانات.
import assert from 'node:assert/strict';
import {
  effectiveStart, nameForRange, historyNameWindows, clampQueryStart, countFrom,
  baghdadDayStart, parseBaghdadDate, baghdadYmd, ALL_SALES, renameModeFor,
} from '../server/lib/repPeriods.js';
import { firstFreeLoginName, loginBaseName } from '../server/lib/loginName.js';

let n = 0;
const t = (name, fn) => { fn(); n++; console.log('✓', name); };

t('يوم بغداد: 23:30 بتوقيت بغداد يبقى في يومه', () => {
  // 2026-11-30 23:30 ببغداد = 20:30Z
  const d = baghdadDayStart(new Date('2026-11-30T20:30:00Z'));
  assert.equal(d.toISOString(), '2026-11-29T21:00:00.000Z');
  assert.equal(baghdadYmd(d), '2026-11-30');
  // 00:30 ببغداد = 21:30Z من اليوم السابق
  assert.equal(baghdadYmd(baghdadDayStart(new Date('2026-11-29T21:30:00Z'))), '2026-11-30');
  assert.equal(parseBaghdadDate('2026-11-01').toISOString(), '2026-10-31T21:00:00.000Z');
  assert.equal(parseBaghdadDate('x'), null);
});

t('حساب جديد (بعد 2026-11-01): الاحتساب من يوم إنشائه', () => {
  const r = effectiveStart(null, [new Date('2026-11-30T09:00:00Z')]);
  assert.equal(r.source, 'account');
  assert.equal(baghdadYmd(r.start), '2026-11-30');
});

t('حساب قديم: بلا قيد', () => {
  assert.deepEqual(effectiveStart(null, [new Date('2026-08-01T09:00:00Z')]), { start: null, source: null });
  assert.deepEqual(effectiveStart(null, []), { start: null, source: null });
});

t('أقدم حساب مرتبط هو المعتبر', () => {
  const r = effectiveStart(null, [new Date('2026-11-30T09:00:00Z'), new Date('2026-09-01T09:00:00Z')]);
  assert.equal(r.start, null);
});

t('تاريخ يدوي يغلب، و«كل المبيعات» يلغي القيد', () => {
  const manual = parseBaghdadDate('2026-10-15');
  assert.equal(effectiveStart(manual, [new Date('2026-11-30T09:00:00Z')]).start.getTime(), manual.getTime());
  assert.deepEqual(effectiveStart(ALL_SALES, [new Date('2026-11-30T09:00:00Z')]), { start: null, source: 'all' });
});

t('رفع بداية المدى فقط حين تكون أقدم من بداية الاحتساب', () => {
  const start = parseBaghdadDate('2026-11-30');
  assert.equal(clampQueryStart({ startDate: '2026-11-01', endDate: '2026-11-30' }, start).startDate, start.toISOString());
  assert.equal(clampQueryStart({}, start).startDate, start.toISOString());
  const later = { startDate: '2026-12-05' };
  assert.equal(clampQueryStart(later, start), later);
  const q = { startDate: '2026-11-01' };
  assert.equal(clampQueryStart(q, null), q);
});

t('استلام الحساب: شهر الاستلام كاملاً للمندوب، وبلا قصّ في مجموع الشركة', () => {
  const p = { start: parseBaghdadDate('2026-12-29'), source: 'handover' };
  assert.equal(countFrom(p).toISOString(), '2026-12-01T00:00:00.000Z');
  assert.equal(countFrom(p, { keepHandover: true }), null);
  // أول يوم بالشهر ببغداد يقع في الشهر السابق بـ UTC
  assert.equal(countFrom({ start: parseBaghdadDate('2026-12-01'), source: 'handover' }).toISOString(), '2026-12-01T00:00:00.000Z');
  // حساب جديد أو تاريخ يدوي: القصّ كما هو
  const acc = { start: parseBaghdadDate('2026-12-10'), source: 'account' };
  assert.equal(countFrom(acc, { keepHandover: true }), acc.start);
  assert.equal(countFrom(null), null);
});

// أحمد سجاد حتى نهاية أكتوبر، ثم علي أحمد من 2026-11-01.
const history = [{ name: 'أحمد سجاد', nameKey: 'احمد سجاد', endsAt: parseBaghdadDate('2026-11-01') }];

t('شهر 10 يعرض الاسم القديم', () => {
  assert.deepEqual(nameForRange('علي أحمد', history, '2026-10-01', '2026-10-31'), { name: 'أحمد سجاد', formerNames: [] });
});

t('شهر 11 يعرض الاسم الجديد', () => {
  assert.deepEqual(nameForRange('علي أحمد', history, '2026-11-01', '2026-11-30'), { name: 'علي أحمد', formerNames: [] });
});

t('مدى يغطي الفترتين: الاسم الحالي + السابق', () => {
  assert.deepEqual(nameForRange('علي أحمد', history, '2026-10-01', '2026-11-30'), { name: 'علي أحمد', formerNames: ['أحمد سجاد'] });
  assert.deepEqual(nameForRange('علي أحمد', history, null, null), { name: 'علي أحمد', formerNames: ['أحمد سجاد'] });
});

t('تسليم وسط الشهر: اليوم السابق للقديم واليوم نفسه للجديد', () => {
  const h = [{ name: 'أ', nameKey: 'ا', endsAt: parseBaghdadDate('2026-11-15') }];
  assert.equal(nameForRange('ب', h, '2026-11-01', '2026-11-14').name, 'أ');
  assert.equal(nameForRange('ب', h, '2026-11-15', '2026-11-15').name, 'ب');
});

t('ثلاثة أصحاب متتالين، والأسماء البديلة لا تُعرض', () => {
  const h = [
    { name: 'الأول', nameKey: 'الاول', endsAt: parseBaghdadDate('2026-09-01') },
    { name: 'لقب الأول', nameKey: 'لقب الاول', isAlias: true, endsAt: parseBaghdadDate('2026-09-01') },
    { name: 'الثاني', nameKey: 'الثاني', endsAt: parseBaghdadDate('2026-11-01') },
  ];
  assert.equal(nameForRange('الثالث', h, '2026-08-01', '2026-08-31').name, 'الأول');
  assert.equal(nameForRange('الثالث', h, '2026-10-01', '2026-10-31').name, 'الثاني');
  assert.deepEqual(nameForRange('الثالث', h, '2026-08-01', '2026-11-30'), { name: 'الثالث', formerNames: ['الأول', 'الثاني'] });
});

t('نوافذ مطابقة الأسماء السابقة', () => {
  const h = [
    { name: 'الأول', nameKey: 'الاول', endsAt: parseBaghdadDate('2026-09-01') },
    { name: 'لقب', nameKey: 'لقب', isAlias: true, endsAt: parseBaghdadDate('2026-09-01') },
    { name: 'الثاني', nameKey: 'الثاني', endsAt: parseBaghdadDate('2026-11-01') },
  ];
  const w = historyNameWindows(h);
  assert.equal(w[0].from, null);
  assert.equal(w[0].to.getTime(), parseBaghdadDate('2026-09-01').getTime());
  assert.equal(w[1].from, null);
  assert.equal(w[2].from.getTime(), parseBaghdadDate('2026-09-01').getTime());
  assert.equal(w[2].to.getTime(), parseBaghdadDate('2026-11-01').getTime());
});

t('نوع تغيير الاسم: الصريح يغلب، وغير المحدد يُستنتج من التشابه', () => {
  assert.equal(renameModeFor('same', 'زيد فراس', 'علي حيدر'), 'same');
  assert.equal(renameModeFor(undefined, 'زيد فراس', 'علي حيدر'), 'new');
  assert.equal(renameModeFor(undefined, 'حسن عباس', 'وسام شعلان'), 'new');
  assert.equal(renameModeFor(undefined, 'زيد فراس', 'زيد فراس ناجي'), 'same');
  assert.equal(renameModeFor(undefined, 'محمد', 'محمد كاظم'), 'same');
});

const taken = new Set(['علي حيدر', 'علي حيدر 2']);
assert.equal(await firstFreeLoginName('  علي   حيدر ', async x => taken.has(x)), 'علي حيدر 3');
assert.equal(await firstFreeLoginName('مريم', async x => taken.has(x)), 'مريم');
assert.equal(await firstFreeLoginName('  ', async () => false), null);
assert.equal(loginBaseName('محمد كاظم /ليدر ماركيل', 'team_leader'), 'محمد كاظم');
assert.equal(loginBaseName('كرار / الكوت', 'scientific_rep'), 'كرار / الكوت');
n++; console.log('✓ اسم الدخول: نفس الاسم، ورقم إن كان محجوزاً');

console.log(`\n${n} اختبار ناجح`);
process.exit(0);
