// ════════════════════════════════════════════════════════════════════════════
// longBrandMatch.js — [1228] «GynoEllez» / «Gyno Ellez» ← «gynoelleze inimate wash 200ml»
// (ديوانية مكتب النسق 2026-12-24): علامة طويلة ينقصها حرف، أو كُتبت كلمتين.
// الطول (≥8) والشبه (≥0.85) والانفراد بعلامة واحدة في الكتالوج تمنع الربط الخاطئ.
// ════════════════════════════════════════════════════════════════════════════

import { similarity } from './fuzzyMatch.js';

const MIN_LEN = 8;
const MIN_SIM = 0.85;

/**
 * @param {string} name اسم الصنف كما كُتب
 * @param {Iterable<string>} brands علامات الكتالوج (أول كلمة، أحرف صغيرة)
 * @returns {string|null} العلامة الوحيدة المطابقة
 */
export function longBrandMatch(name, brands) {
  const m = String(name ?? '').trim().toLowerCase().match(/^([a-z]{3,})(?:[\s.-]+([a-z]{4,}))?/);
  if (!m) return null;
  const list = [...new Set(brands)].filter(b => b.length >= MIN_LEN);
  for (const w of [m[2] ? m[1] + m[2] : '', m[1]]) {
    if (w.length < MIN_LEN) continue;
    if (list.includes(w)) return w;
    const hits = list.filter(b => b[0] === w[0] && similarity(b, w) >= MIN_SIM);
    if (hits.length === 1) return hits[0];
  }
  return null;
}
