// ════════════════════════════════════════════════════════════════════════════
// smart-ask.shortlist — يُرسَل للذكاء من كل قائمة أسماء (ايتمات/مذاخر/مندوبين) ما يشبه كلمات
// الطلب فقط، لا القائمة كاملة: القوائم الكاملة كانت معظم توكنز السؤال (~16 ألف بالحد الأقصى).
//
// المطابقة متسامحة عمداً: كلمة مطابقة، أو بداية كلمة، أو نفس هيكل الحروف الساكنة بين
// الأبجديتين («بوتافاست» = POTAFAST = potafest ← BTFST). ما يفوته هنا لا يضيع بصمت:
// الذكاء يكتب الاسم كما كتبه المستخدم، والسيرفر يطابقه على القائمة الكاملة أو يسأل عنه.
// ════════════════════════════════════════════════════════════════════════════

import { wordSkeleton } from '../orders/group-context.js';

const loose = (s) => String(s ?? '').toLowerCase()
  .replace(/[أإآٱ]/g, 'ا').replace(/ة/g, 'ه').replace(/ى/g, 'ي').replace(/[ً-ٟـ]/g, '')
  .replace(/[^\p{L}\p{N}]+/gu, ' ').trim();

/** كلمات تصلح للمطابقة: 3 أحرف فأكثر، ليست رقماً، بلا «ال» التعريف */
function keys(text) {
  const out = [];
  for (let w of loose(text).split(' ')) {
    if (w.length < 3 || /^\d+$/.test(w)) continue;
    w = w.replace(/^ال(?=...)/, '');
    const sk = wordSkeleton(w);
    out.push({ w, sk: sk.length >= 3 ? sk : null });
  }
  return out;
}

const hit = (q, n) =>
  q.w === n.w
  || (q.w.length >= 4 && n.w.length >= 4 && (q.w.startsWith(n.w) || n.w.startsWith(q.w)))
  || (q.sk != null && q.sk === n.sk);

/**
 * @param {string[]} list القائمة الكاملة
 * @param {string} text نص الطلب (والأسئلة السابقة في المحادثة)
 * @param {{cap?:number, whole?:number, keep?:Iterable<string>}} opts
 *   cap: أقصى عدد يُرسَل. whole: قائمة بهذا الحجم أو أصغر تُرسَل كاملة (رخيصة).
 *   keep: أسماء تُرسَل دائماً إن كانت في القائمة (أسماء الخطة السابقة في تكملة المحادثة).
 */
export function shortlist(list, text, { cap = 40, whole = 40, keep = [] } = {}) {
  if (list.length <= whole) return list;
  const q = keys(text);
  const score = new Map();
  for (const qk of q) {
    const got = list.filter(name => keys(name).some(nk => hit(qk, nk)));
    // كلمة تطابق عدداً كبيراً («مذخر»، «شركة») عامة لا تميّز اسماً — تُهمل
    if (!got.length || got.length > cap) continue;
    for (const name of got) score.set(name, (score.get(name) ?? 0) + 1);
  }
  const inList = new Set(list);
  const kept = [...new Set(keep)].filter(n => inList.has(n));
  const found = [...score.entries()].sort((a, b) => b[1] - a[1]).map(([n]) => n).filter(n => !kept.includes(n));
  return [...kept, ...found].slice(0, Math.max(cap, kept.length));
}

/** كل اسم ظهر في فلاتر الخطط السابقة — تكملة «نفسه بس بغداد» تحتاجها في القوائم */
export function planNames(history) {
  const out = [];
  for (const h of history ?? []) {
    for (const s of h?.plan?.sections ?? []) {
      for (const v of Object.values(s?.filters ?? {})) if (Array.isArray(v)) out.push(...v.filter(x => typeof x === 'string'));
    }
  }
  return out;
}
