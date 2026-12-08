// اختبار توحيد اختصاصات الأطباء — node scripts/test-doctor-specialties.mjs
import { canonicalSpecialty, SPECIALTIES } from '../server/lib/doctorSpecialties.js';

const cases = {
  'كسور': 'كسور ومفاصل', 'جراحة عظام وكسور': 'كسور ومفاصل', 'جراحه عظام و كسور': 'كسور ومفاصل',
  'طبيب كسور ومفاصل': 'كسور ومفاصل', 'مفاصل روماتيز كسور': 'كسور ومفاصل', 'كسور و فاصل': 'كسور ومفاصل',
  'مفاصل وفقرات وكسور': 'كسور ومفاصل', 'جراح كسور': 'كسور ومفاصل',
  'مفائصل': 'مفاصل وروماتيزم', 'جراح قلب': 'جراحة قلب وصدر', 'شبكية': 'عيون',
  'اطفال عصبيه': 'أطفال - أعصاب', 'اطفال - باطنية': 'أطفال', 'غدة ومجاري بولية': 'جراحة المسالك البولية',
  'جهز هضمي': 'جهاز هضمي وكبد', 'نسائية': 'نسائية وتوليد', 'تنفسيه': 'صدرية وتنفسية', 'نفسيه': 'نفسية',
  'ENT': 'أنف وأذن وحنجرة', 'استشارة أعصاب': 'أعصاب', 'جراحة اعصاب': 'جراحة أعصاب وعمود فقري',
  'كلى': 'أمراض الكلى', 'جراحه': 'جراحة عامة', 'تغذيه': 'تغذية علاجية', 'جملة عشوائية': null,
};
let fail = 0;
for (const [input, want] of Object.entries(cases)) {
  const got = canonicalSpecialty(input);
  if (got !== want) { fail++; console.log(`FAIL «${input}» → ${got} (want ${want})`); }
}
for (const s of SPECIALTIES) if (canonicalSpecialty(s) !== s) { fail++; console.log(`FAIL self «${s}» → ${canonicalSpecialty(s)}`); }
console.log(fail ? `${fail} failed` : 'all passed');
process.exit(fail ? 1 : 0);
