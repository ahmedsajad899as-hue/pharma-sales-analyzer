// اختبار تدقيق ربط أسماء ميركاتو (server/lib/repNameAudit.js) — node scripts/test-rep-name-audit.mjs
import { auditRepNames, findFormerNames, looseNameScore } from '../server/lib/repNameAudit.js';
import { normalizeRepName as k } from '../server/lib/repNameMatch.js';

let failed = 0;
const check = (label, a, e) => {
  const ok = JSON.stringify(a) === JSON.stringify(e);
  if (!ok) failed++;
  console.log(ok ? `✓ ${label}` : `✗ ${label}\n    نتيجة: ${JSON.stringify(a)}\n    متوقَّع: ${JSON.stringify(e)}`);
};
const acc = (id, name, recordName = name) => ({ id, name, recordName, isRep: true });
const link = (from, id, o = {}) => ({ fromKey: k(from), scientificRepId: id, ...o });
const run = (names, accounts, links = []) => auditRepNames({ names: names.map(raw => ({ raw, key: k(raw) })), accounts, links });
const sus = r => r.suspicious.map(s => `${s.raw}:${s.reason}`);

check('اسم مختلف تماماً ← مشكوك', sus(run(['احمد سجاد'], [acc(1, 'محمد باقر')], [link('احمد سجاد', 1)])), ['احمد سجاد:different']);
check('الاسم لحساب آخر ← مشكوك ويُقترح صاحبه', (() => { const s = run(['احمد سجاد'], [acc(1, 'محمد باقر'), acc(2, 'احمد سجاد / كرخ ph')], [link('احمد سجاد', 1)]).suspicious[0]; return [s.reason, s.suggestions[0].id]; })(), ['other', 2]);
check('اسم سجل قديم يخطف اسم غيره', (() => { const s = run(['محمد باقر'], [acc(1, 'احمد سجاد', 'محمد باقر'), acc(2, 'محمد باقر / ليدر الرصافة')]).suspicious[0]; return [s.reason, s.suggestions[0].id]; })(), ['other', 2]);
check('المؤكَّد لا يُسأل عنه ثانية', sus(run(['احمد سجاد'], [acc(1, 'محمد باقر')], [link('احمد سجاد', 1, { confirmed: true })])), []);
check('الربط السليم لا يُزعج', sus(run(['احمد سعيد محمود', 'احمد محمد / ديالى', 'ادم عمار'], [acc(1, 'أحمد سعيد'), acc(2, 'احمد محمد'), acc(3, 'ادم عمار ياسر')], [link('احمد سعيد محمود', 1), link('احمد محمد / ديالى', 2), link('ادم عمار', 3)])), []);
check('ربط بسجل بلا حساب ← مشكوك ولو مؤكَّد + التوأم مقترح', (() => { const s = run(['عمرو'], [acc(1, 'عمرو عامر')], [link('عمرو', 9, { confirmed: true, repName: 'عمرو عامر' })]).suspicious[0]; return [s.reason, s.suggestions[0].id]; })(), ['orphan', 1]);
check('اسم منسوب لاثنين', sus(run(['علي حيدر'], [acc(1, 'علي حيدر'), acc(2, 'علي حيدر حسن')], [link('علي حيدر', 2)])), ['علي حيدر:multi']);
check('متجاهَل وله حساب', sus(run(['عمرو عامر حسين'], [acc(1, 'عمرو عامر')], [link('عمرو عامر حسين', null)])), ['عمرو عامر حسين:ignored']);
const u = run(['ياسر عمار حسن', 'علي كريم', 'سعد جاسم'], [acc(1, 'ياسر عمار حسون'), acc(2, 'يونس محمد'), acc(3, 'سعد جاسم')]).unlinked;
check('بلا ربط: المندوبان، لا المطابَق', u.map(x => x.id), [1, 2]);
check('خطأ إملائي يُقترح', u[0].candidates.map(c => c.raw), ['ياسر عمار حسن']);
check('من لا اسم يشبهه: بلا مرشّح', u[1].candidates, []);
check('محمد حسن ≠ محمد علي', looseNameScore('محمد حسن', 'محمد علي'), 0);
check('علي/عمر لا تُعدّ خطأ إملائياً', looseNameScore('علي حسن', 'عمر حسين'), 0);
check('عمر عامر يُقترح لعمرو عامر', looseNameScore('عمرو عامر', 'عمر عامر') >= 0.4, true);
check('احمد حسن ≠ احمد حسين', looseNameScore('احمد حسن', 'احمد حسين'), 0);
check('محمد علي ≠ احمد علي', looseNameScore('محمد علي', 'احمد علي'), 0);
const fm = (names, accounts, links, formers) => [...findFormerNames({ names: names.map(raw => ({ raw, key: k(raw) })), accounts, links, formers })].map(([key, f]) => `${key}:${f.kind}`);
check('حساب معطّل مربوط ← سابق', fm(['جعفر نزار هاشم'], [acc(1, 'علي كريم')], [link('جعفر نزار هاشم', 9, { repName: 'جعفر نزار' })], []), ['جعفر نزار هاشم:disabled']);
check('معطّل بلا رابط، بالاسم أو ببدايته', fm(['هشام سيد صدام', 'علي مهند محروس'], [], [], [{ name: 'هشام سيد صدام', kind: 'disabled' }, { name: 'علي مهند', kind: 'disabled' }]).length, 2);
check('استلم حسابه غيره', fm(['زيد فراس ناجي'], [acc(1, 'علي حيدر')], [], [{ name: 'زيد فراس', kind: 'renamed', heir: 'علي حيدر' }]), ['زيد فراس ناجي:renamed']);
check('عاد بحساب فعّال ← يُسأل', fm(['جعفر نزار هاشم'], [acc(1, 'جعفر نزار')], [link('جعفر نزار هاشم', 9, { repName: 'جعفر نزار' })], [{ name: 'جعفر نزار', kind: 'disabled' }]), []);
check('مربوط بحساب فعّال في مكتب آخر ← يُسأل', fm(['جعفر نزار'], [], [link('جعفر نزار', 9, { repActive: true })], [{ name: 'جعفر نزار', kind: 'disabled' }]), []);
check('اسم جديد غير معروف ← يُسأل', fm(['مصطفى علاء'], [acc(1, 'مصطفى')], [], [{ name: 'مصطفى', kind: 'disabled' }]), []);
check('اسم الأب ≠ بداية الاسم', fm(['حسن فليح كريم'], [], [], [{ name: 'حسن كريم', kind: 'disabled' }]), []);
check('مجهول + حساب فعّال باسم أول فقط لا يمنع السابق', fm(['محمد حامد عباس'], [acc(1, 'محمد')], [], [{ name: 'محمد حامد', kind: 'disabled' }]).length, 1);
console.log(failed ? `\n❌ ${failed} فشلت` : '\n✅ كل الحالات نجحت');
process.exit(failed ? 1 : 0);
