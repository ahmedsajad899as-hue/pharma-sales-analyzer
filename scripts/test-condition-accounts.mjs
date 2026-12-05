// اختبار ملف اللكوديشن: اسم الصف ← الحساب، وتقسيم المسوقين بقسم قائدهم — منطق نقيّ بلا قاعدة بيانات.
// npm run test:condition-accounts
import { buildAccountNameResolver, marketerAwareTeams } from '../server/lib/conditionFile.js';

let fail = 0;
const eq = (name, got, want) => {
  const ok = JSON.stringify(got) === JSON.stringify(want);
  if (!ok) fail++;
  console.log(`${ok ? '✓' : '✗'} ${name}${ok ? '' : `\n   got:  ${JSON.stringify(got)}\n   want: ${JSON.stringify(want)}`}`);
};

const accounts = [
  { userId: 1, name: 'حسين علي عبدالله', repName: 'حسين علي عبدالله', repId: 11 },
  { userId: 2, name: 'عبدالله عمر/ كرخ غربي ph', repName: 'عبدالله عمر/ كرخ غربي ph', repId: 12 },
  { userId: 3, name: 'حسين اكرم', repName: 'حسين اكرم', repId: 13 },
  { userId: 4, name: 'زيد قيس', repId: 14 },
  { userId: 5, name: 'زيد قيس', repId: 15 },
];
const links = [{ fromKey: 'حسين علي', repId: 11 }];
const of = buildAccountNameResolver(accounts, links);
const id = (n) => of(n)?.userId ?? null;
eq('الاسم كاملاً', id('حسين علي عبدالله'), 1);
eq('تطبيع الهمزة والتاء والمسافات', id('  حسين  علي عبداللة '), 1);
eq('رابط الاسم (الاسم المختصر في الملف)', id('حسين علي'), 1);
eq('نواة اسم الحساب بلا لاحقة المنطقة', id('عبدالله عمر'), 2);
eq('نواة اسم الملف «الاسم / مسوقين / بغداد»', id('حسين علي عبدالله / مسوقين / بغداد'), 1);
eq('اسم يحمله حسابان: لا حسم', id('زيد قيس'), null);
eq('اسم غريب: لا حسم', id('علي ماجد'), null);
eq('فارغ', id(''), null);

const u = (id, name, role, extra = {}) => ({ id, name, role, managerIds: [], marketer: true, side: null, ...extra });
const teams = marketerAwareTeams([
  u(10, 'نور الدين / ليدر الرصافة', 'team_leader'),
  u(20, 'عبدالله محمد / ليدر الكرخ', 'team_leader'),
  u(1, 'حسين علي عبدالله', 'scientific_rep', { managerIds: [10] }),
  u(2, 'حسين احمد راضي', 'scientific_rep', { managerIds: [20], side: 'الرصافة' }),
  u(3, 'زون 1', 'scientific_rep', { side: 'الكرخ' }),
  u(4, 'بلا قائد ولا قسم', 'scientific_rep'),
  u(5, 'سجاد احمد', 'scientific_rep', { provinceMarketer: true }),
  u(6, 'مندوب علمي', 'scientific_rep', { marketer: false, company: 'deva' }),
  u(7, 'ليدر بلا قسم في اسمه', 'team_leader', { side: 'الرصافة' }),
  u(9, 'صنّفه النظام مسوق محافظة', 'scientific_rep', { managerIds: [10], provinceMarketer: true }),
  u(8, 'قائده ليس team_leader', 'scientific_rep', { managerIds: [999], managerSides: ['الرصافة'] }),
]);
eq('مسوق تحت ليدر الرصافة', teams.get(1), 'مسوقين الرصافة');
eq('قسم القائد يغلب مناطق المسوق', teams.get(2), 'مسوقين الكرخ');
eq('التيم ليدر نفسه من اسمه', [teams.get(10), teams.get(20)], ['مسوقين الرصافة', 'مسوقين الكرخ']);
eq('بلا قائد ← قسم مناطقه', teams.get(3), 'مسوقين الكرخ');
eq('بلا قائد ولا قسم ← مسوقين بغداد', teams.get(4), 'مسوقين بغداد');
eq('مسوق المحافظة منفصل', teams.get(5), 'مسوقين المحافظات');
eq('العلمي ← شركته', teams.get(6), 'deva');
eq('ليدر بلا قسم في اسمه ← مناطقه', teams.get(7), 'مسوقين الرصافة');

eq('قائد بدور آخر ← قسمه من اسمه', teams.get(8), 'مسوقين الرصافة');

eq('قائده ليدر الرصافة يغلب تصنيف المحافظة', teams.get(9), 'مسوقين الرصافة');

if (fail) { console.error(`\n${fail} فشل`); process.exit(1); }
console.log('\nكل الاختبارات نجحت');
