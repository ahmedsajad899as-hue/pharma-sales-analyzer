// ════════════════════════════════════════════════════════════════════════════
// itemSuggest.ts — اقتراح ايتمات تشبه المكتوب حين لا يطابقه البحث المباشر (طلب 2027-01-01).
// «liv_ellez tab»: البحث المباشر يشترط أن يبدأ اسم الايتم بأول كلمة «liv» فلم يُظهر شيئاً، مع أن
// «Ellezen» يشبه كلمته الثانية. هنا تُقارَن **كل** كلمة مكتوبة بكل كلمة في اسم الايتم.
// ════════════════════════════════════════════════════════════════════════════

// كلمات الشكل والوحدة لا تدلّ على ايتم: «tab» تطابق نصف الكتالوج.
const FORM = new Set(['tab', 'tabs', 'tablet', 'tablets', 'cap', 'caps', 'capsule', 'amp', 'amps', 'ampoule', 'vial', 'vials', 'syr', 'syrup',
  'sus', 'susp', 'gel', 'cream', 'drop', 'drops', 'inj', 'supp', 'sachet', 'sachets', 'film', 'mg', 'mcg', 'ml', 'iu', 'pcs', 'box', 'pack']);

const words = (s: string) => (s.toLowerCase().match(/[a-z]+|[؀-ۿ]+/g) ?? []).filter(w => w.length >= 3 && !FORM.has(w));

function lev(a: string, b: string): number {
  let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    for (let j = 1; j <= b.length; j++) cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    prev = cur;
  }
  return prev[b.length];
}

/** 0..1 — بداية مشتركة («ellez» / «ellezen») أقوى من مجرد تشابه الحروف. */
function wordSim(a: string, b: string): number {
  if (a === b) return 1;
  // a = المكتوب: اسم يبدأ به («ellez» ← ellezen) قبل اسم أقصر منه («elle»).
  if (a.length >= 4 && b.startsWith(a)) return 0.95;
  const [s, l] = a.length <= b.length ? [a, b] : [b, a];
  if (s.length >= 4 && l.startsWith(s)) return 0.9;
  if (s.length >= 5 && l.includes(s)) return 0.8;
  return 1 - lev(a, b) / l.length;
}

/** الأشبه أولاً؛ [] إن لم يشبهه شيء. */
export function suggestSimilar<T extends { name: string }>(items: T[], q: string, limit = 8): T[] {
  const typed = words(q);
  if (!typed.length) return [];
  // العلامة قد تُكتب كلمتين («Gyno Ellez» = gynoelleze)
  if (typed.length >= 2) typed.push(typed[0] + typed[1]);
  const nums: string[] = q.match(/\d+/g) ?? [];
  const out: [number, T][] = [];
  for (const it of items) {
    const have = words(it.name);
    let best = 0;
    for (const t of typed) for (const h of have) best = Math.max(best, wordSim(t, h));
    if (best < 0.55) continue;
    out.push([best + (nums.some(n => it.name.includes(n)) ? 0.05 : 0), it]);
  }
  return out.sort((a, b) => b[0] - a[0] || a[1].name.localeCompare(b[1].name)).slice(0, limit).map(x => x[1]);
}
