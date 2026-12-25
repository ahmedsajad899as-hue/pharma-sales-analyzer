/**
 * Fuzzy-name matching utilities.
 *
 * Used to detect near-duplicate entity names (drugs, reps, companies, areas)
 * during Excel file uploads, so the same entity is never stored twice with
 * slightly different spellings.
 *
 * Key rules:
 *  1. Names that differ ONLY in numeric suffixes are NOT merged
 *     (e.g. "amoxil 250" ≠ "amoxil 500" — different doses).
 *  2. If one name is a prefix of another AND covers ≥ 55 % of the longer → merge.
 *  3. Levenshtein similarity ≥ 0.85 → merge (covers typos & minor spelling diffs).
 */

// ─── Core edit-distance ───────────────────────────────────────────────────────

/**
 * Compute the Levenshtein edit distance between two strings.
 * Uses a space-optimised two-row DP.
 */
function levenshtein(a, b) {
  const m = a.length, n = b.length;
  if (m === 0) return n;
  if (n === 0) return m;

  let prev = Array.from({ length: n + 1 }, (_, i) => i);
  let curr = new Array(n + 1);

  for (let i = 1; i <= m; i++) {
    curr[0] = i;
    for (let j = 1; j <= n; j++) {
      if (a[i - 1] === b[j - 1]) {
        curr[j] = prev[j - 1];
      } else {
        curr[j] = 1 + Math.min(prev[j], curr[j - 1], prev[j - 1]);
      }
    }
    [prev, curr] = [curr, prev];
  }
  return prev[n];
}

/** Similarity ratio in [0, 1].  1 = identical strings. */
export function similarity(a, b) {
  const maxLen = Math.max(a.length, b.length);
  if (maxLen === 0) return 1;
  return 1 - levenshtein(a, b) / maxLen;
}

// ─── Normalisation helpers ────────────────────────────────────────────────────

/** Lowercase + trim + collapse whitespace. */
export function normalizeStr(s) {
  return String(s).toLowerCase().trim().replace(/\s+/g, ' ');
}

/**
 * Normalise common spelling variants found in Arabic-market drug names.
 * (e.g. "jel" → "gel" — transliteration differences from Arabic packaging)
 */
function normalizeSpelling(s) {
  return s
    .replace(/\bjel\b/g, 'gel')     // jel ↔ gel
    .replace(/\bjelatin\b/g, 'gelatin')
    .replace(/\binj\.?\b/g, 'inj')
    .replace(/\bsupp\.?\b/g, 'supp')
    .replace(/\bsoln?\.?\b/g, 'solution')
    .replace(/\bconc\.?\b/g, 'conc');
}

/**
 * Returns true when the two names have conflicting CORE numbers (i.e. different doses).
 *
 * Logic:
 *  - If either name has NO numbers at all → don't block (e.g. "Conviban tab" vs "CONVIBAN 25MG")
 *  - Extract all digit sequences from each name.
 *  - The shorter number-list is considered the "core" numbers (dose).
 *    If the shorter list is a sequential prefix of the longer → same core, extra
 *    numbers are just pack size (e.g. 500/50 + 60CAP) → don't block.
 *  - Otherwise the core numbers differ → block (e.g. amoxil 250 vs amoxil 500).
 *
 * Examples:
 *   ["500","50"] vs ["500","50","60"] → shorter is prefix of longer → false (don't block)
 *   ["250","50"] vs ["500","50","60"] → 250≠500 → true  (block — different dose)
 *   []           vs ["25","30"]       → one empty  → false (don't block)
 */
function hasDifferentCoreNumbers(a, b) {
  // Strip percentage-concentration patterns ("1%", "%1", "0.1%") before extracting
  // dose numbers — concentrations like "1%/0.1%" are NOT dose-distinguishing quantities.
  const stripConc = s => s.replace(/\d+(?:\.\d+)?%|%\d+(?:\.\d+)?/g, '');
  // Strip pack-/count tokens ("48TAB", "60CAP", "30 tablets", "2x10") — these are how
  // many units are in the box, NOT the dose, so they must not be compared as doses.
  // Without this, "GASTRACTIVE 48TAB" (count 48) wrongly conflicts with the same drug's
  // "680+80mg" dose. Real dose differences (250 vs 500 mg) are still caught.
  const stripPack = s => s.replace(/\b\d+\s*(?:x\s*\d+\s*)?(?:tabs?|tablets?|caps?|capsules?|sachets?|amps?|ampoules?|vials?|pcs?|pieces?|strips?)\b/gi, ' ');
  const clean = s => stripPack(stripConc(s));
  const numsA = doseTokens(clean(a));
  const numsB = doseTokens(clean(b));
  if (numsA.length === 0 || numsB.length === 0) return false;
  const shorter = numsA.length <= numsB.length ? numsA : numsB;
  const longer  = numsA.length <= numsB.length ? numsB : numsA;
  // shorter must be a prefix of longer (same order) to be considered "same core"
  return !shorter.every((n, i) => sameDose(longer[i], n));
}

/**
 * أرقام الجرعة كرموز { raw, mg } (2026-11-21، طلبية كربلاء «Amoklavin 1g»):
 *  • العشري رقم واحد: «1.2g» = 1.2 لا [1, 2] — كان «1g» يُعدّ بادئة «1.2g» فيُربط
 *    بـ«Amoklavin I.V falkon 1.2g» بدل «AMOKLAVIN BID 1000MG».
 *  • فاصل الآلاف يُدمج («50.000IU»، «50,000» = 50000) — الرقم الأول غير صفري شرط
 *    كي تبقى «0.125» عشرية.
 *  • «g» بعد الرقم = ×1000 ملغ («1g» = «1000MG»). «mg» لا تُمسّ.
 */
function doseTokens(s) {
  const joined = String(s).replace(/\b([1-9]\d{0,2})[.,'](\d{3})(?!\d)/g, '$1$2');
  return [...joined.matchAll(/(\d+(?:\.\d+)?)(\s*(?:g|gm|gr|gram|grams)(?![a-z]))?/g)].map(m => {
    const raw = Number(m[1]);
    return { raw, mg: m[2] ? Math.round(raw * 1000 * 1000) / 1000 : null };
  });
}
// نفس الرقم كما كُتب، أو نفس القيمة بالملغ حين يحمل أحدهما «g» («1g» = «1000»؛
// «Dikloron gel 50» = «50 g» لأن الرقم الخام واحد)، أو عدد صحيح هو العشري مقصوصاً.
const sameDose = (x, y) => x.raw === y.raw || truncatedDose(x.raw, y.raw)
  || (x.mg != null && x.mg === (y.mg ?? y.raw))
  || (y.mg != null && y.mg === (x.mg ?? x.raw));

/**
 * المندوب يقصّ الكسر: «Moxiblav 312» = «MOXIBLAV 312.5MG/5ML» (كربلاء 2026-11-21، كسرها
 * قراءة العشري رقماً واحداً). عدد صحيح = عشري مقصوص أو مقرَّب، **والفرق ≤ 1%** — فـ«1»
 * لا تساوي «1.2» (falkon 1.2g ليس Amoklavin 1g) ولا «2» تساوي «2.5».
 */
export function truncatedDose(a, b) {
  if (!Number.isFinite(a) || !Number.isFinite(b) || a === b) return false;
  const [int, dec] = Number.isInteger(a) ? [a, b] : [b, a];
  if (!Number.isInteger(int) || Number.isInteger(dec)) return false;
  if (Math.trunc(dec) !== int && Math.round(dec) !== int) return false;
  return Math.abs(dec - int) / Math.max(dec, int) <= 0.01;
}

/**
 * طريقة الإعطاء (IM/IV/SC) تفصل ايتمين مختلفين بنفس الاسم والجرعة: «Daytrix 1g IM»
 * و«Daytrix 1g IV» يختلفان بحرف واحد فقط فيتجاوزان عتبة ليفنشتاين (0.96) ويُدمجان —
 * فتُجمع مبيعات IV تحت IM. نحجب الدمج فقط حين يحمل الاسمان طريقة إعطاء وتختلفان؛
 * اسم بلا طريقة إعطاء لا يُحجب (قد يكون أياً منهما).
 */
// [1226] «Daytrix I V» بمسافة بين الحرفين.
const ROUTE_RE = /(?:^|[^a-z])(i[.\s]?m|i[.\s]?v|s\.?c)\.?(?![a-z])/g;
export function routesOf(s) {
  const out = new Set();
  for (const m of s.matchAll(ROUTE_RE)) out.add(m[1].replace(/[.\s]/g, ''));
  return out;
}
export function hasDifferentRoutes(a, b) {
  const ra = routesOf(a), rb = routesOf(b);
  if (ra.size === 0 || rb.size === 0) return false;
  if (ra.size !== rb.size) return true;
  for (const r of ra) if (!rb.has(r)) return true;
  return false;
}

/**
 * Word-overlap ratio between two names, ignoring pure numeric tokens and
 * composite dose tokens (e.g. "25mg", "30tab", "60cap", "50mcg").
 *
 * Splits on whitespace and "/" and "-".
 * Keeps only tokens that are longer than 2 chars AND not dose/pack patterns.
 *
 * "conviban tab"      → ["conviban","tab"]
 * "conviban 25mg 30tab" → ["conviban"]          (25mg, 30tab stripped)
 * "airtide 500/50mcg 60cap" → ["airtide"]
 *
 * Returns proportion of shorter-list tokens found in longer list (via substring).
 */
function wordOverlapRatio(a, b) {
  const DOSE_RE = /^\d+(\w{0,4})?$/; // "500", "25mg", "30tab", "60cap", "50mcg" …
  // Also filter percentage-concentration tokens like "1%", "%1", "0.1%"
  const CONC_RE = /^%?\d+(?:\.\d+)?%?$/;
  // Pharmaceutical unit / dosage-form words are NOT brand-distinguishing, so they must
  // not dilute the overlap (otherwise "AIRTIDE … mcg … mcg" vs "AIRTIDE … 60CAP INHALER"
  // share only "airtide" but score low because of "inhaler"/"mcg"). Strip them too.
  const FORM_WORDS = new Set([
    'mcg', 'mgs', 'gms', 'tab', 'tabs', 'tablet', 'tablets', 'cap', 'caps', 'capsule', 'capsules',
    'inhaler', 'spray', 'syrup', 'susp', 'suspension', 'drops', 'drop', 'gel', 'jel', 'cream',
    'ointment', 'pomade', 'pomad', 'amp', 'amps', 'ampoule', 'vial', 'vials', 'sachet', 'sachets',
    'supp', 'suppository', 'injection', 'inj', 'solution', 'soln', 'lotion', 'powder', 'patch',
    'patches', 'effervescent', 'oral', 'sachettes',
    'syr', 'syp', 'crm', 'oint', 'sach', 'sol',
  ]);
  const sig = s =>
    s.split(/[\s\/\-]+/)
     .filter(w => w.length > 2 && !DOSE_RE.test(w) && !CONC_RE.test(w) && !FORM_WORDS.has(w));
  const wa = sig(a), wb = sig(b);
  if (wa.length === 0 || wb.length === 0) return 0;

  // spacing variant: «air tide» و«AIRTIDE» نفس الاسم مكتوباً بمسافة. نقارن
  // الكلمات الدالة ملتصقةً — مساواة تامة لا تخمين، فلا تلتقط «Win fast»
  // مع «Potafast» (winfast ≠ potafast).
  if (wa.join('') === wb.join('')) return 1;
  const shorter = wa.length <= wb.length ? wa : wb;
  const longer  = wa.length <= wb.length ? wb : wa;
  // الاحتواء المجرّد كان يعتبر «fast» و«potafast» كلمة واحدة، فيُدمج
  // «Win fast» مع «Potafast 50 mg» — وهما دواءان مختلفان. نشترط أن يشكّل
  // المقطع الأقصر معظم الأطول كي يدل الاحتواء على نفس الاسم
  const CONTAIN_MIN = 0.7;
  // «ال» التعريف تُضخّم الطول فتُسقِط نسبة الاحتواء دون العتبة، فيضيع تطابق
  // «حي البنوك» مع «بنوك». تُحذف عند قياس النسبة فقط — لا في مسافة ليفنشتاين،
  // وإلا تقاربت أسماء غير متطابقة مثل «الغدير» و«غير».
  const stripAl = w => (w.length > 4 && w.startsWith('ال')) ? w.slice(2) : w;
  const wordSim = (w1, w2) => {
    if (w1 === w2) return true;
    const shortW = w1.length <= w2.length ? w1 : w2;
    const longW  = w1.length <= w2.length ? w2 : w1;
    if (longW.includes(shortW)) {
      const s = stripAl(shortW), l = stripAl(longW);
      return l.length > 0 && s.length / l.length >= CONTAIN_MIN;
    }
    const maxL = longW.length;
    if (maxL === 0) return true;
    return (1 - levenshtein(w1, w2) / maxL) >= 0.75;
  };
  const matched = shorter.filter(w => longer.some(lw => wordSim(w, lw)));
  return matched.length / shorter.length;
}

// ─── Similarity decision ─────────────────────────────────────────────────────

/**
 * [1216] أدرينالين ونورأدرينالين دواءان مختلفان رغم تشابه الاسم — رُبط «Noreadrenaline» بـ
 * «Adrenaline 1mg/1m» في طلبية مستشفى (الموصل 2026-12-16). true = أحدهما «نور» والآخر لا.
 */
const ADRENALINE_RE = /adrenal|epinephr|ادرينال|أدرينال/i;
const NOR_RE = /\bnor\s*-?\s*e?\s*-?\s*(?:adrenal|epinephr)|نور\s*-?\s*[اأ]?درينال/i;
export function differentAdrenaline(a, b) {
  const x = String(a ?? ''), y = String(b ?? '');
  return ADRENALINE_RE.test(x) && ADRENALINE_RE.test(y) && NOR_RE.test(x) !== NOR_RE.test(y);
}

/**
 * Decides whether two names should be merged.
 *
 * @param {string} nameA
 * @param {string} nameB
 * @param {{ lev?: number, prefixRatio?: number, wordOverlap?: number }} opts
 * @returns {boolean}
 */
export function areSimilar(nameA, nameB, { lev = 0.85, prefixRatio = 0.55, wordOverlap = 0.8 } = {}) {
  const a = normalizeSpelling(normalizeStr(nameA));
  const b = normalizeSpelling(normalizeStr(nameB));

  if (a === b) return false; // identical → already same DB record, nothing to flag

  if (differentAdrenaline(nameA, nameB)) return false;
  // Block if core dose-numbers conflict (e.g. amoxil 250 vs amoxil 500)
  if (hasDifferentCoreNumbers(a, b)) return false;
  // Block if administration routes conflict (e.g. 1g IM vs 1g IV)
  if (hasDifferentRoutes(a, b)) return false;

  // ── Prefix rule ──────────────────────────────────────────────────────────
  const shorter = a.length <= b.length ? a : b;
  const longer  = a.length <= b.length ? b : a;
  if (longer.startsWith(shorter) && shorter.length / longer.length >= prefixRatio) {
    return true;
  }

  // ── Levenshtein rule ────────────────────────────────────────────────────
  if (similarity(a, b) >= lev) return true;

  // ── Word-overlap rule ───────────────────────────────────────────────────
  // Catches: "Conviban tab" ↔ "CONVIBAN 25MG 30TAB"
  //          "AIRTIDE 500 mcg/50 mcg" ↔ "AIRTIDE 500/50MCG 60CAP"
  if (wordOverlapRatio(a, b) >= wordOverlap) return true;

  return false;
}

// ─── Canonical lookup ─────────────────────────────────────────────────────────

/**
 * Given a new name and an ordered list of canonical names, return the first
 * canonical name that is considered similar, or null if no match found.
 *
 * @param {string}   newName
 * @param {string[]} canonicalNames – already-accepted names (DB or current file)
 * @returns {string|null}
 */
export function findCanonical(newName, canonicalNames) {
  for (const canonical of canonicalNames) {
    if (areSimilar(newName, canonical)) return canonical;
  }
  return null;
}

// ─── Batch normalisation ─────────────────────────────────────────────────────

/**
 * Build a normalisation map for a list of entity names.
 *
 * For each name that fuzzy-matches an *existing* DB name or an already-accepted
 * name from the SAME batch, the map entry `{ from, to, source }` is added.
 *
 * Names that pass as "new canonical" are added to `accepted` so subsequent
 * names in the same batch are also deduplicated against them.
 *
 * @param {string[]} incomingNames  – unique names from the newly uploaded file
 * @param {string[]} existingNames  – names already in the DB for this user
 * @param {string}   entityType     – 'item' | 'rep' | 'company' | 'area'  (for labelling)
 * @returns {{ map: Record<string,string>, log: Array<{from,to,source,entityType}> }}
 */
export function buildNormalizationMap(incomingNames, existingNames, entityType = 'item') {
  const map = {};   // { incomingName → canonicalName }
  const log = [];   // human-readable log entries

  // "accepted" starts with all existing names; new canonical names are appended
  const accepted = [...existingNames];

  for (const name of incomingNames) {
    if (!name || name === 'غير محدد') {
      accepted.push(name); // keep as-is
      continue;
    }

    const canonical = findCanonical(name, accepted);
    if (canonical && canonical !== name) {
      // Found a near-duplicate → normalise to canonical
      map[name] = canonical;
      const source = existingNames.includes(canonical) ? 'db' : 'file';
      log.push({ from: name, to: canonical, source, entityType });
    } else {
      // No match → this name becomes the new canonical for subsequent names
      accepted.push(name);
    }
  }

  return { map, log };
}
