// ════════════════════════════════════════════════════════════════════════════
// aiPricing.js — سعر المزوّد المعلن لكل نموذج: $ لكل مليون token [إدخال، إخراج].
// التفكير يُحاسَب إخراجاً. المصدر: صفحتا أسعار Google وAnthropic (رُوجعتا 2026-12-26).
// ════════════════════════════════════════════════════════════════════════════

// Google تضاعف أسعار 3.8 من هذا التاريخ (معلن في صفحتها) ⇒ السعر حسب تاريخ النداء.
const Y2027 = Date.parse('2027-01-01T00:00:00Z');
const PRICES = {
  'gemini-3.8-flash':          { now: [0.75, 3.75], y2027: [1.50, 7.50] },
  'gemini-3.8-flash-tts':      { now: [0.50, 9.00], y2027: [1.00, 18.00] },
  'gemini-3.8-flash-lite-tts': { now: [0.50, 6.00], y2027: [1.00, 12.00] },
  'gemini-3.5-flash-lite':     { now: [0.30, 2.50] },
  'gemini-live-1':             { now: [3.00, 12.00] }, // سعر الصوت؛ حصة النص أرخص ⇒ تقدير أعلى قليلاً
  'gemini-2.5-flash-lite':     { now: [0.10, 0.40] },
  'gemini-2.5-flash':          { now: [0.30, 2.50] },  // أُزيل من صفحة الأسعار؛ آخر سعر معروف
  'claude-sonnet-5-5':         { now: [2.00, 10.00] },
};
// الأطول أولاً: «gemini-3.8-flash-tts» يبدأ أيضاً بـ«gemini-3.8-flash»
const KEYS = Object.keys(PRICES).sort((a, b) => b.length - a.length);

/** [إدخال، إخراج] أو null لنموذج بلا سعر معروف */
export function priceOf(model, at = new Date()) {
  const p = PRICES[KEYS.find(k => String(model || '').startsWith(k))];
  if (!p) return null;
  return p.y2027 && new Date(at).getTime() >= Y2027 ? p.y2027 : p.now;
}

/** الكلفة بالدولار؛ نموذج مجهول يُحسب بسعر الافتراضي gemini-3.8-flash */
export function costOf(model, promptTokens, outputTokens, at = new Date()) {
  const [pi, po] = priceOf(model, at) || priceOf('gemini-3.8-flash', at);
  return (promptTokens * pi + outputTokens * po) / 1e6;
}
