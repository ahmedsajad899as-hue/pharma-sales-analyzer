/**
 * مفتاح اسم الطبيب/الصيدلية لكشف «مسجَّل سابقاً»: بلا «د./صيدلية» ولا «ال» ولا فروق الإملاء والمسافات
 * («عبد الله» = «عبدالله»، «النور» = «نور»). للتنبيه فقط، لا يُدمج به شيء. يطابق src/lib/surveyKnown.ts.
 */
const PREFIX_RE = /^\s*(الدكتورة|الدكتور|دكتورة|دكتور|د\s*\.|د\s|صيدلية|صيدليه)\s*/;
export function surveyNameKey(name) {
  let v = String(name ?? '').trim();
  for (let i = 0; i < 3 && PREFIX_RE.test(v); i++) v = v.replace(PREFIX_RE, '');
  return v
    .replace(/[أإآٱ]/g, 'ا').replace(/ة/g, 'ه').replace(/ى/g, 'ي').replace(/ـ/g, '')
    .replace(/[\u064B-\u0670]/g, c => (c >= '\u0660' && c <= '\u0669' ? String(c.charCodeAt(0) - 0x660) : ''))
    .toLowerCase().trim().split(/\s+/).map(w => w.replace(/^ال(?=..)/, '')).join('')
    .replace(/ؤ/g, 'و').replace(/ئ/g, 'ي').replace(/[^\p{L}\d]+/gu, '').replace(/ء/g, '').replace(/ال/g, ''); // «نور الدين» = «نورالدين»
}
