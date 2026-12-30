/**
 * كشف الأسماء المكررة أو القريبة في «سيرفي المندوب» (حساب صِرف بلا شبكة ولا واجهة).
 *
 * التغطية واسعة عمداً: كل زوج فيه احتمال يظهر مصنَّفاً بدرجته، والقرار للموظف. لا شيء يُدمج بلا موافقته.
 *   sure = شبه مؤكد · likely = محتمل · weak = ضعيف
 * الدرجة = تشابه الاسم، يرفعها الهاتف أو الصيدلية المشتركة أو قرب الموقع، ويخفضها اختلاف الاختصاص أو المنطقة.
 */
import { areaKey } from './areaTree';
import { metersBetween, normName } from './surveyFormat';

export type DupLevel = 'sure' | 'likely' | 'weak';
export interface DupEntry {
  id: number; kind: 'doctor' | 'pharmacy'; name: string; areaName: string; specialty: string | null; phone?: string | null;
  latitude: number; longitude: number; nearPharmacies: string[]; pharmacyIds: number[]; userId?: number; closedReason?: string | null;
}
export interface DupAreaLink { id: number; name: string; province: string | null; parent: string | null }
export interface DupPair {
  a: number; b: number; score: number; level: DupLevel; meters: number;
  exact: boolean; phone: boolean; pharmacy: boolean; specialtyClash: boolean; areaDiffers: boolean;
  /** يُقترح دمجه في «إلغاء التكرار الذكي» بلا سؤال الذكاء (isSafe) */
  safe: boolean;
  /** الاسم الصريح نفسه ومعه قرينة أضعف: يُعرض في «إلغاء التكرار الذكي» بلا تحديد */
  named: boolean;
  /** اسمان مختلفان بلا سؤال: بينهما أكثر من كيلومتر أو في منطقتين مختلفتين (isApart) */
  apart: boolean;
  /** أحدهما «مغلق» والآخر لا */
  closedDiffers: boolean;
}
/** ids: الأشبه أولاً. core: من تبلغ أزواجهم كلها درجة البطاقة، والباقون أضعف منها فلا يُحددون تلقائياً. */
export interface DupGroup { key: string; kind: 'doctor' | 'pharmacy'; level: DupLevel; score: number; ids: number[]; core: number[]; pairs: DupPair[] }

const SURE = 0.93, LIKELY = 0.78, WEAK = 0.6;
const GROUP_MAX = 30;
export const pairId = (a: number, b: number) => (a < b ? `${a}|${b}` : `${b}|${a}`);

// ─── الاسم ← كلمات ──────────────────────────────────────────────
const DIGITS: Record<string, string> = Object.fromEntries([...'٠١٢٣٤٥٦٧٨٩'].map((c, i) => [c, String(i)]).concat([...'۰۱۲۳۴۵۶۷۸۹'].map((c, i) => [c, String(i)])));
const fold = (s: string) => String(s ?? '').toLowerCase()
  .replace(/[٠-٩۰-۹]/g, c => DIGITS[c])
  .replace(/[ً-ٰٟـ​-‏]/g, '')
  .replace(/ﻻ|ﻼ/g, 'لا').replace(/[أإآٱ]/g, 'ا').replace(/ة/g, 'ه').replace(/[ىیئ]/g, 'ي').replace(/ؤ/g, 'و').replace(/ء/g, '')
  .replace(/ض/g, 'ظ').replace(/[گک]/g, 'ك').replace(/چ/g, 'ج').replace(/پ/g, 'ب').replace(/ڤ/g, 'ف')
  .replace(/(\d)(?=\p{L})|(\p{L})(?=\d)/gu, '$& ')
  .replace(/[^\p{L}\d]+/gu, ' ').trim();

const words = (s: string) => new Set(s.split(' '));
const TITLES = {
  doctor: words('د دكتور دكتوره الدكتور الدكتوره دكتورة طبيب طبيبه الطبيب الطبيبه عياده اختصاصي اخصايي استشاري بروفيسور dr doctor prof clinic'),
  pharmacy: words('ص صيدليه الصيدليه صيدلايه صيدلي pharmacy pharma ph phar al'),
};
// كلمات لا تميّز اسماً عن غيره: نقصها من أحدهما لا يعني اسماً آخر
const FILLER = {
  doctor: words('بن ابن حاج سيد شيخ al'),
  pharmacy: words('جديده جديد حديثه حديث اهليه مركزيه كبرى كبري عامه نموذجيه new'),
};

interface Token { t: string; loose: string; bones: string; cross: string; latin: boolean }
const LATIN: [RegExp, string][] = [[/sh/g, 'ش'], [/kh/g, 'خ'], [/gh/g, 'غ'], [/ch/g, 'ج'], [/th/g, 'س'], [/dh/g, 'ز'], [/ph/g, 'ف'], [/x/g, 'كس'],
  [/[bp]/g, 'ب'], [/t/g, 'ت'], [/[jg]/g, 'ج'], [/h/g, 'ه'], [/d/g, 'د'], [/r/g, 'ر'], [/z/g, 'ز'], [/s/g, 'س'], [/[ckq]/g, 'ك'], [/[fv]/g, 'ف'], [/l/g, 'ل'], [/m/g, 'م'], [/n/g, 'ن'], [/[a-z]/g, '']];
const undouble = (s: string) => s.replace(/(.)\1+/g, '$1');
const tokenMemo = new Map<string, Token>();
function token(t: string): Token {
  let v = tokenMemo.get(t);
  if (v) return v;
  const latin = /[a-z]/.test(t);
  // حروف تُخلط في الكتابة: ذ/ز/ظ، ث/س/ص، ط/ت، ق/ك، ونهاية «ى/ا/ه»
  const loose = undouble(t.replace(/[ذظ]/g, 'ز').replace(/[ثص]/g, 'س').replace(/ط/g, 'ت').replace(/ق/g, 'ك').replace(/(..)[هاي]$/, '$1'));
  const bones = undouble(loose.replace(/[اوي]/g, '')) || loose;
  const spelled = latin ? LATIN.reduce((s, [re, to]) => s.replace(re, to), t) : bones.replace(/ح/g, 'ه').replace(/ع/g, '');
  v = { t, loose, bones, cross: undouble(spelled).replace(/(.)ه$/, '$1'), latin };
  if (tokenMemo.size > 60000) tokenMemo.clear();
  tokenMemo.set(t, v);
  return v;
}

interface Name { tokens: Token[]; filler: number; flat: string; key: string; digits: string }
function parseName(kind: 'doctor' | 'pharmacy', raw: string): Name {
  const all = fold(raw).split(' ').filter(Boolean);
  let list = all.filter(w => !TITLES[kind].has(w));
  if (!list.length) list = all;
  // «عبد الله» = «عبدالله»، «نور الدين» = «نورالدين»، «ابو بكر» = «ابوبكر»
  const joined: string[] = [];
  for (let i = 0; i < list.length; i++) {
    const w = list[i], next = list[i + 1];
    if (next && (w === 'عبد' || w === 'ابو' || w === 'ام')) { joined.push(w + next); i++; }
    else if (next && w === 'ال') { joined.push(next); i++; }
    else if (w === 'الدين' && joined.length) joined[joined.length - 1] += w;
    else joined.push(w.replace(/^ال(?=..)/, '').replace(/^al(?=.{3})/, ''));
  }
  const core = joined.filter(w => !FILLER[kind].has(w));
  const use = core.length ? core : joined;
  return {
    tokens: use.map(token), filler: joined.length - use.length, flat: joined.join('').replace(/ال/g, ''), key: joined.join(' '),
    digits: joined.filter(w => /^\d+$/.test(w)).join(','),
  };
}

// ─── التشابه ────────────────────────────────────────────────────
let r0 = new Uint16Array(96), r1 = new Uint16Array(96), r2 = new Uint16Array(96);
/** مسافة التحرير مع احتساب تبديل حرفين متجاورين خطأً واحداً */
function edits(a: string, b: string): number {
  const n = b.length;
  if (n + 1 > r0.length) { r0 = new Uint16Array(n * 2); r1 = new Uint16Array(n * 2); r2 = new Uint16Array(n * 2); }
  let pp = r0, p = r1, c = r2;
  for (let j = 0; j <= n; j++) p[j] = j;
  for (let i = 1; i <= a.length; i++) {
    c[0] = i;
    for (let j = 1; j <= n; j++) {
      const same = a[i - 1] === b[j - 1];
      let v = same ? p[j - 1] : 1 + Math.min(p[j], c[j - 1], p[j - 1]);
      if (!same && i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) v = Math.min(v, pp[j - 2] + 1);
      c[j] = v;
    }
    [pp, p, c] = [p, c, pp];
  }
  return p[n];
}

const simMemo = new Map<string, number>();
function tokenSim(a: Token, b: Token): number {
  if (a.t === b.t) return 1;
  const k = a.t < b.t ? `${a.t} ${b.t}` : `${b.t} ${a.t}`;
  let v = simMemo.get(k);
  if (v === undefined) {
    v = rawTokenSim(a, b);
    if (simMemo.size > 400000) simMemo.clear();
    simMemo.set(k, v);
  }
  return v;
}
function rawTokenSim(a: Token, b: Token): number {
  if (/\d/.test(a.t + b.t)) return 0;
  if (a.latin !== b.latin) { // «Ahmed» و«احمد»
    if (a.cross === b.cross) return a.cross.length > 1 ? 0.88 : 0.6;
    return Math.min(a.cross.length, b.cross.length) > 3 && edits(a.cross, b.cross) === 1 ? 0.72 : 0;
  }
  if (a.loose === b.loose) return 0.96;
  const [s, l] = a.t.length <= b.t.length ? [a.t, b.t] : [b.t, a.t];
  if (s.length === 1) return l[0] === s ? 0.7 : 0; // «م» اختصار «محمد»
  let sim = 0;
  if (l.length - s.length < 4) {
    const d = edits(s, l);
    sim = d === 1 ? (l.length > 4 ? 0.9 : l.length > 3 ? 0.72 : 0.6) : d === 2 && l.length > 6 ? 0.8 : (1 - d / l.length) * 0.8;
  }
  if (a.bones === b.bones) sim = Math.max(sim, a.bones.length > 2 ? 0.84 : 0.62); // «حسن/حسين»، «عمر/عامر»
  if (s.length > 3 && l.startsWith(s)) sim = Math.max(sim, 0.82); // اسم مقطوع
  return sim;
}

/** 0..1 — يُحسب من الاسم وحده */
function nameSim(kind: 'doctor' | 'pharmacy', x: Name, y: Name): number {
  if (x.digits && y.digits && x.digits !== y.digits) return 0; // «النور 1» ≠ «النور 2»
  const doctor = kind === 'doctor';
  const alone = doctor && x.tokens.length === 1 && y.tokens.length === 1; // «احمد» وحدها لا تحدد طبيباً
  if (x.key === y.key) return alone ? 0.8 : 1;
  const [s, l] = x.tokens.length <= y.tokens.length ? [x.tokens, y.tokens] : [y.tokens, x.tokens];
  const m = s.length, extra = l.length - m;

  // كل كلمة من الاسم الأقصر تأخذ أقرب كلمة غير مأخوذة من الأطول
  const usedS = new Set<number>(), usedL = new Set<number>(), at = new Array<number>(m).fill(-1), sims = new Array<number>(m).fill(0);
  for (let round = 0; round < m; round++) {
    let best = 0, bi = -1, bj = -1;
    for (let i = 0; i < m; i++) if (!usedS.has(i)) for (let j = 0; j < l.length; j++) if (!usedL.has(j)) {
      const v = tokenSim(s[i], l[j]) - Math.abs(i - j) * 1e-4;
      if (v > best) { best = v; bi = i; bj = j; }
    }
    if (bi < 0) break;
    usedS.add(bi); usedL.add(bj); at[bi] = bj; sims[bi] = tokenSim(s[bi], l[bj]);
  }
  const avg = sims.reduce((a, b) => a + b, 0) / m, min = Math.min(...sims);
  let score = (avg + min) / 2;
  const first = tokenSim(s[0], l[0]);
  if (min > 0) {
    const crossed = at.some((j, i) => i > 0 && j < at[i - 1]);
    if (crossed) score -= doctor ? 0.25 : 0.05; // «علي احمد» غالباً غير «احمد علي»
    else if (doctor && first < 0.8) score -= 0.12;
  }
  if (extra) score = m === 1 ? score * (doctor ? 0.66 : 0.7) : Math.min(score, 0.9) - 0.02 * (extra - 1);
  if (x.filler !== y.filler) score -= 0.04;
  // «احمد علي الربيعي» و«احمد علي حسن»: لقب عند أحدهما واسم الجد عند الآخر
  if (doctor && m > 2 && first >= 0.9 && tokenSim(s[1], l[1]) >= 0.9) score = Math.max(score, 0.68);
  // المسافات والتقطيع المختلف: «سرالدواء» = «سر الدواء»
  if (x.flat === y.flat) score = Math.max(score, 0.97);
  else if (x.tokens.length !== y.tokens.length && Math.min(x.flat.length, y.flat.length) > 5) {
    const d = edits(x.flat, y.flat);
    if (d <= 2) score = Math.max(score, 0.95 - 0.07 * d);
  }
  if (x.digits !== y.digits) score = Math.min(score - 0.1, 0.8);
  return alone ? Math.min(score, 0.8) : Math.max(0, score);
}
/** للاختبار */
export const compareNames = (kind: 'doctor' | 'pharmacy', a: string, b: string) => nameSim(kind, parseName(kind, a), parseName(kind, b));

const ASK_FLOOR = 0.8, ASK_NEAR_M = 500;
/**
 * سؤال الحفظ «هل هو نفسه؟»: أسماء قريبة جداً من الاسم المكتوب في منطقته (أو فرعيتها) أو على بعد خطوات، الأشبه أولاً.
 * «احمد علي» = «احمد علي حسين» يُسأل عنه، و«احمد» وحدها لا.
 */
export function findNearNames<T extends Pick<DupEntry, 'kind' | 'name' | 'areaName' | 'latitude' | 'longitude'>>(entries: T[], q: {
  kind: T['kind']; name: string; areaName: string; coords?: { latitude: number; longitude: number } | null;
  links: Record<string, { name: string; parent?: string | null } | undefined>;
}, max = 3): T[] {
  const typed = parseName(q.kind, q.name);
  if (!typed.tokens.length) return [];
  const place = (a: string) => {
    const link = q.links[a] ?? q.links[a.trim()], area = areaKey(link?.name ?? a);
    return { area, root: link?.parent ? areaKey(link.parent) : area };
  };
  const here = place(q.areaName);
  return entries
    .filter(e => {
      if (e.kind !== q.kind) return false;
      const p = place(e.areaName);
      return p.area === here.area || (p.root === here.root && (p.area === p.root || here.area === here.root))
        || (!!q.coords && metersBetween(e, q.coords) <= ASK_NEAR_M);
    })
    .map(e => ({ e, sc: nameSim(q.kind, typed, parseName(e.kind, e.name)) }))
    .filter(x => x.sc >= ASK_FLOOR)
    .sort((a, b) => b.sc - a.sc)
    .slice(0, max)
    .map(x => x.e);
}

// ─── السجلات ────────────────────────────────────────────────────
interface Row { e: DupEntry; n: Name; norm: string; area: string; root: string; province: string | null; phone: string; spec: string; near: Set<string>; x: number; y: number }
const phoneKey = (p?: string | null) => { const d = fold(p ?? '').replace(/\D/g, ''); return d.length >= 8 ? d.slice(-10) : ''; };
const M_PER_DEG = 111195, RAD = Math.PI / 180;
const GRID_COS = Math.cos(33 * RAD); // شبكة المربعات: مقياس واحد لكل العراق، وإلا انزاح الشرق بتغيّر الشمال

const rowMemo = new WeakMap<DupEntry, { links: Record<string, DupAreaLink>; row: Row }>();
function toRow(e: DupEntry, links: Record<string, DupAreaLink>): Row {
  const hit = rowMemo.get(e);
  if (hit?.links === links) return hit.row;
  const row = makeRow(e, links);
  rowMemo.set(e, { links, row });
  return row;
}
function makeRow(e: DupEntry, links: Record<string, DupAreaLink>): Row {
  const link = links[e.areaName] ?? links[e.areaName?.trim()];
  const area = areaKey(link?.name ?? e.areaName);
  return {
    e, n: parseName(e.kind, e.name), norm: normName(e.name), area, root: link?.parent ? areaKey(link.parent) : area, province: link?.province ?? null,
    phone: phoneKey(e.phone), spec: normName(e.specialty ?? ''), near: new Set([...e.pharmacyIds.map(String), ...e.nearPharmacies.map(p => parseName('pharmacy', p).key)]),
    x: e.longitude * M_PER_DEG * GRID_COS, y: e.latitude * M_PER_DEG,
  };
}
const shares = (a: Set<string>, b: Set<string>) => { for (const v of a) if (b.has(v)) return true; return false; };

// اختصاصات يكتبها مندوبان لطبيب واحد: طبيب المسالك يعالج العقم، والباطنية تُكتب بدل فرعها
const RELATED = new Map<string, Set<string>>();
for (const [center, ...rest] of [
  ['جراحة المسالك البولية', 'عقم وأطفال أنابيب', 'أمراض الكلى'], ['نسائية وتوليد', 'عقم وأطفال أنابيب'],
  ['باطنية', 'قلبية', 'صدرية وتنفسية', 'جهاز هضمي وكبد', 'أمراض الكلى', 'غدد صماء وسكري', 'مفاصل وروماتيزم', 'أمراض الدم', 'أمراض معدية', 'حساسية ومناعة', 'طب عام', 'طب الأسرة'],
  ['جراحة عامة', 'جراحة الجهاز الهضمي', 'جراحة أورام', 'جراحة أوعية دموية', 'جراحة تجميل وحروق', 'جراحة أطفال', 'جراحة المسالك البولية', 'جراحة قلب وصدر'],
  ['أطفال', 'حديثي الولادة', 'أطفال - أعصاب', 'أطفال - قلبية', 'جراحة أطفال'], ['أعصاب', 'جراحة أعصاب وعمود فقري', 'نفسية', 'أطفال - أعصاب'], ['جراحة قلب وصدر', 'قلبية', 'صدرية وتنفسية'],
  ['كسور ومفاصل', 'مفاصل وروماتيزم', 'علاج طبيعي وتأهيل', 'جراحة أعصاب وعمود فقري'], ['مفاصل وروماتيزم', 'علاج طبيعي وتأهيل'], ['جهاز هضمي وكبد', 'جراحة الجهاز الهضمي'], ['أورام', 'جراحة أورام', 'أمراض الدم'],
  ['جلدية', 'جراحة تجميل وحروق'], ['أسنان', 'جراحة الوجه والفكين'], ['طب عام', 'طب الأسرة', 'طب طوارئ'], ['صدرية وتنفسية', 'حساسية ومناعة'],
]) for (const r of rest) for (const [x, y] of [[center, r], [r, center]]) { const k = normName(x); RELATED.set(k, (RELATED.get(k) ?? new Set()).add(normName(y))); }

/**
 * مؤكد بلا ذكاء: الاسم الصريح نفسه (لا يختلف إلا إملاءً أو مسافة) ومعه دليل ثانٍ، ولا شيء يناقضه.
 * «علي/علا» و«قاسم/كاسم» واسم ناقص كلمة ليست منه. والمندوب الذي سجّل الاسمين بنفسه نُبّه عند الحفظ واختار سجلاً جديداً.
 */
function isSafe(a: Row, b: Row, f: { same: boolean; phone: boolean; pharmacy: boolean; specFits: boolean; specialtyClash: boolean; sameArea: boolean; meters: number }): boolean {
  if (!f.same || f.specialtyClash || !a.e.closedReason !== !b.e.closedReason) return false;
  if (a.e.userId != null && a.e.userId === b.e.userId) return f.phone || f.meters <= 60;
  if (a.phone && b.phone && !f.phone && f.meters > 60) return false;
  const size = Math.min(a.n.tokens.length, b.n.tokens.length);
  if (a.e.kind === 'pharmacy') return f.phone || f.meters <= 150 || (f.sameArea && size > 1 && f.meters <= 500);
  return size > 1 && (f.phone || f.pharmacy || f.meters <= 150 || (f.sameArea && (f.specFits || size > 2)) || (size > 2 && f.specFits && f.meters <= 3000));
}

const APART_M = 1000, SAME_SPOT_M = 150;
/**
 * قرار المستخدم 2026-12-30: ما بينهما أكثر من كيلومتر أو في منطقتين مختلفتين اسمان مختلفان، لا يُعرضان للدمج.
 * يبقى للمراجعة ما معه دليل قوي: الهاتف نفسه، أو المكان نفسه (المنطقة كُتبت خطأً)، أو اسم الطبيب الثلاثي نفسه.
 * المنطقة الرئيسية وفرعيتها منطقة واحدة.
 */
const isApart = (f: { sameArea: boolean; meters: number; phone: boolean; fullName: boolean }) =>
  (f.meters > APART_M || !f.sameArea) && !f.phone && f.meters > SAME_SPOT_M && !f.fullName;

function compare(a: Row, b: Row): DupPair | null {
  const doctor = a.e.kind === 'doctor';
  const sameArea = a.area === b.area || (a.root === b.root && (a.area === a.root || b.area === b.root)); // «الدورة» وفرعيتها
  const phone = !!a.phone && a.phone === b.phone;
  let score = nameSim(a.e.kind, a.n, b.n);
  const pharmacy = doctor && shares(a.near, b.near);
  const sameSpec = doctor && !!a.spec && a.spec === b.spec;
  // «احمد الربيعي» و«احمد علي» باختصاص واحد عند صيدلية واحدة
  if (pharmacy && sameSpec && score < 0.56 && tokenSim(a.n.tokens[0], b.n.tokens[0]) >= 0.9) score = 0.56;
  // هاتف واحد باسمين مختلفين: يُعرض للمراجعة ولو لم يتشابها
  if (score < 0.45 && !phone) return null;
  const meters = metersBetween(a.e, b.e);
  const specFits = sameSpec || (doctor && !!RELATED.get(a.spec)?.has(b.spec));
  const specialtyClash = doctor && !!a.spec && !!b.spec && !specFits;
  const size = Math.min(a.n.tokens.length, b.n.tokens.length);
  const raw = score;
  const same = a.n.key.replace(/ /g, '') === b.n.key.replace(/ /g, '');

  if (!sameArea && !phone && !pharmacy) {
    if (a.province && b.province && a.province !== b.province) {
      if (!doctor || size < 3 || raw < 0.95) return null;
      score -= 0.25;
    } else if (doctor) {
      if (meters > 500 && (size < 2 || raw < 0.85)) return null;
      score -= meters <= 500 ? 0.04 : size > 2 ? 0.1 : 0.25;
    } else {
      if (meters > 2000 && (size < 2 || raw < 0.9)) return null;
      score -= meters <= 300 ? 0 : meters <= 2000 ? 0.1 : 0.25;
    }
  } else if (!doctor) score -= meters > 1000 ? 0.15 : meters > 300 ? 0.04 : 0;

  if (phone) score = Math.max(score + 0.15, 0.65);
  if (pharmacy) score += 0.08;
  if (!doctor && meters <= 60) score += 0.08; else if (!doctor && meters <= 150) score += 0.04;
  if (sameSpec) score += 0.04;
  if (specialtyClash) score -= 0.15;
  if (raw <= 0.9) score = Math.min(score, 0.92); // القرائن وحدها لا تجعل اسمين مختلفين «شبه مؤكد»
  score = Math.min(1, score);
  if (score < WEAK) return null;
  return {
    a: Math.min(a.e.id, b.e.id), b: Math.max(a.e.id, b.e.id), score, level: score >= SURE ? 'sure' : score >= LIKELY ? 'likely' : 'weak', meters,
    exact: a.norm === b.norm, phone, pharmacy, specialtyClash, areaDiffers: a.area !== b.area,
    safe: isSafe(a, b, { same, phone, pharmacy, specFits, specialtyClash, sameArea, meters }),
    named: same && (doctor ? size > 2 || (size > 1 && (specFits || meters <= 500)) : size > 1 || meters <= 500),
    apart: isApart({ sameArea, meters, phone, fullName: doctor && same && size > 2 }),
    closedDiffers: !a.e.closedReason !== !b.e.closedReason,
  };
}

export interface DupScan { pairs: DupPair[]; entries: Map<number, DupEntry>; links: Record<string, DupAreaLink> }
/**
 * كل الأزواج المتشابهة. يُقارَن كل اسم بكل أسماء منطقته وما حوله، وبأسماء المناطق الأخرى التي تشاركه
 * كلمتين أو الهاتف أو الصيدلية. يتوقف مؤقتاً (pause) كي لا تتجمد الشاشة.
 * prev: نتيجة سابقة — السجل الذي لم يتغيّر (الكائن نفسه) لا يُقارَن إلا بما تغيّر.
 */
export async function findSurveyPairs(entries: DupEntry[], links: Record<string, DupAreaLink>, { pause, alive = () => true, prev }: { pause?: () => Promise<void>; alive?: () => boolean; prev?: DupScan | null } = {}): Promise<DupScan | null> {
  const old = prev?.links === links ? prev : null;
  const result: DupScan = { pairs: [], entries: new Map(entries.map(e => [e.id, e])), links };
  const kept = (id: number) => { const e = result.entries.get(id); return !!e && old!.entries.get(id) === e; };
  if (old) result.pairs = old.pairs.filter(p => kept(p.a) && kept(p.b));
  const rows = entries.map(e => toRow(e, links)).filter(r => r.n.tokens.length);
  const fresh = rows.map(r => !old || old.entries.get(r.e.id) !== r.e);
  if (!fresh.includes(true)) return result;
  const blocks = new Map<string, number[]>();
  const put = (k: string, i: number) => { const l = blocks.get(k); if (!l) blocks.set(k, [i]); else if (l[l.length - 1] !== i) l.push(i); };
  const CELL = 500;
  rows.forEach((r, i) => {
    const k = r.e.kind;
    put(`${k}|a${r.root}`, i);
    for (let dx = 0; dx < 2; dx++) for (let dy = 0; dy < 2; dy++) put(`${k}|g${Math.floor(r.x / CELL) + dx},${Math.floor(r.y / CELL) + dy}`, i);
    if (r.phone) put(`${k}|p${r.phone}`, i);
    for (const n of r.near) put(`${k}|n${n}`, i);
    const c = r.n.tokens.map(t => t.cross || t.bones);
    if (c.length === 1) put(`${k}|w${c[0]}`, i);
    for (let x = 0; x < c.length; x++) for (let y = x + 1; y < c.length; y++) put(`${k}|w${[c[x], c[y]].sort().join('+')}`, i);
    put(`${k}|f${r.n.flat}`, i);
  });
  const seen = new Set<number>(), N = rows.length;
  let tick = Date.now();
  for (const list of blocks.values()) {
    for (let i = 0; i < list.length; i++) {
      if (!fresh[list[i]]) continue;
      for (let j = 0; j < list.length; j++) {
        if (j === i || (j < i && fresh[list[j]])) continue; // قورنا من الطرف الآخر
        const lo = Math.min(list[i], list[j]), hi = Math.max(list[i], list[j]), k = lo * N + hi;
        if (seen.has(k)) continue;
        seen.add(k);
        const p = compare(rows[lo], rows[hi]);
        if (p) result.pairs.push(p);
      }
      if (pause && Date.now() - tick > 25) {
        await pause();
        if (!alive()) return null;
        tick = Date.now();
      }
    }
  }
  return result;
}

/**
 * بطاقات المراجعة. البطاقة = أسماء كل زوج منها متشابه (لا سلسلة «أ يشبه ب وب يشبه ج» تجمع غرباء)،
 * وما لا تتسع له بطاقة يظهر في بطاقة أخرى، فلا يضيع زوج.
 */
export function groupPairs(pairs: DupPair[], kindOf: (id: number) => 'doctor' | 'pharmacy'): DupGroup[] {
  const known = new Map(pairs.map(p => [pairId(p.a, p.b), p]));
  const order = [...pairs].sort((x, y) => y.score - x.score || x.a - y.a || x.b - y.b);
  const out: DupGroup[] = [];
  let left = order;
  while (left.length) {
    const groupOf = new Map<number, number[]>();
    for (const p of left) {
      const ga = groupOf.get(p.a) ?? [p.a], gb = groupOf.get(p.b) ?? [p.b];
      if (ga === gb || ga.length + gb.length > GROUP_MAX) continue;
      if (!ga.every(x => gb.every(y => x !== y && known.has(pairId(x, y))))) continue;
      const g = [...ga, ...gb];
      for (const id of g) groupOf.set(id, g);
    }
    for (const ids of new Set(groupOf.values())) {
      const inner: DupPair[] = [];
      ids.forEach((x, i) => ids.slice(i + 1).forEach(y => inner.push(known.get(pairId(x, y))!)));
      inner.sort((x, y) => y.score - x.score);
      const level = inner[0].level, core = [inner[0].a, inner[0].b];
      for (const id of ids) if (!core.includes(id) && core.every(c => known.get(pairId(id, c))!.level === level)) core.push(id);
      out.push({ key: [...ids].sort((x, y) => x - y).join('-'), kind: kindOf(ids[0]), level, score: inner[0].score, ids: [...core, ...ids.filter(id => !core.includes(id))], core, pairs: inner });
    }
    left = left.filter(p => groupOf.get(p.a) !== groupOf.get(p.b) || !groupOf.has(p.a));
  }
  return out.sort((x, y) => y.score - x.score || y.ids.length - x.ids.length || x.ids[0] - y.ids[0]);
}
