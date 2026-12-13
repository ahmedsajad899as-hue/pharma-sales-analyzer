// «أعد الفحص» في «رسائل صحّحها المراجعون» — مقارنة قراءة المحلّل الحالي بما حفظه المراجِع (2026-12-14).
// تشغيل: npm run test:order-case-recheck
import { compareCaseToRows } from '../server/lib/orderCaseRecheck.js';
import { parseOrderText, parseItemLine } from '../server/modules/orders/order-text-parse.js';

let failed = 0;
const check = (label, actual, expected) => {
  const ok = JSON.stringify(actual) === JSON.stringify(expected);
  if (!ok) { failed++; console.log(`✗ ${label}\n    نتيجة: ${JSON.stringify(actual)}\n    متوقَّع: ${JSON.stringify(expected)}`); }
  else console.log(`✓ ${label}`);
};
// قراءة بلا قاعدة بيانات (نفس شكل صفوف parseOrderRowsForReview)
const read = (t) => { const r = parseOrderText(t); return r.itemLines.map(l => parseItemLine(l) || { name: l, quantity: null, bonus: null })
  .map(i => ({ item: i.name, quantity: i.quantity, bonus: i.bonus ?? 0, pharmacy: r.header.pharmacy, warehouse: r.header.warehouse })); };
const side = (pharmacy, lines) => ({ pharmacy, area: '', warehouse: '', lines: lines.map(([item, qty, bonus = 0]) => ({ item, qty, bonus })) });

const t1 = 'صيدليه الغد\nمذخر دجله\n١ق\nبليداسيز\n@229880172130377';
check('بليداسيز ← Bleedaceas amp = 1 ⇒ أُصلحت', compareCaseToRows({ sourceText: t1, reasons: 'كمية', saved: [side('الغد', [['Bleedaceas amp', 1]])] }, read(t1)).ok, true);
const t7 = 'ص اوروك\nعدد 10 > Azitro susp\nعدد 10 > Azitro 250 mg\n\nالى د.ايهاب الشريفي\nاختصاص اطفال / كلاس B\nجهزت م الغدير ..';
check('كلاس B حُذف ⇒ أُصلحت', compareCaseToRows({ sourceText: t7, reasons: 'سطر محذوف',
  saved: [side('اوروك', [['Azitro Susp 200mg/5ml', 10], ['Azitro 250 mg', 10]])] }, read(t7)).ok, true);
check('كمية مختلفة ⇒ مفتوحة', compareCaseToRows({ sourceText: t7, reasons: 'كمية',
  saved: [side('اوروك', [['Azitro Susp 200mg/5ml', 10], ['Azitro 250 mg', 20]])] }, read(t7)).why, 'كمية «Azitro 250 mg» 10 بدل 20');
check('سطر أضافه المراجِع ليس في النص ⇒ مفتوحة', compareCaseToRows({ sourceText: t1, reasons: 'سطر مضاف',
  saved: [side('الغد', [['Bleedaceas amp', 1], ['Pandev 40mg', 5]])] }, read(t1)).ok, false);
const t8 = 'ص النور\nSelovita (10)';
check('بونص عرض أضافه المراجِع (ليس في النص) لا يُحسب', compareCaseToRows({ sourceText: t8, reasons: 'بونص',
  saved: [side('النور', [['SELOVITA 30 TAB', 10, 3]])] }, read(t8)).ok, true);
check('صيدلية لم تُقرأ وما زالت ⇒ مفتوحة', compareCaseToRows({ sourceText: 'Pandev 40 (10)', reasons: 'صيدلية لم تُقرأ',
  saved: [side('النور', [['Pandev 40mg', 10]])] }, read('Pandev 40 (10)')).why, 'الصيدلية لم تُقرأ');
check('المراجِع حذف كل الأسطر والمحلّل لا يقرأ شيئاً ⇒ أُصلحت', compareCaseToRows({ sourceText: 'x', reasons: 'سطر محذوف', saved: [side('', [])] }, []).ok, true);

console.log(failed ? `\n✗ ${failed} فشل` : '\n✓ كلها ناجحة');
process.exit(failed ? 1 : 0);
