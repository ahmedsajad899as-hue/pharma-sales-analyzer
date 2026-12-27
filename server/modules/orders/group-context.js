// ════════════════════════════════════════════════════════════════════════════
// group-context.js — ما يُعرف من **الكروب نفسه** حين لا تذكره الطلبية (2026-11-17).
//
// كروبات المحافظات («ديوانية مكتب النسق») لا يكتب فيها المندوب المنطقة — الكروب هو
// المنطقة. ولا يُربط رقمه بحساب غالباً، لكن اسمه في واتساب («Ameer Madher») هو اسم
// مندوب مسجّل في تلك المحافظة بالعربي («امير مضر»). فـ:
//  • areaFromTitle      — منطقة/محافظة مسجّلة يحملها اسم الكروب ← منطقة الصفوف الفارغة.
//  • sameNameAcrossScripts — «Ameer Madher» ≡ «امير مضر» بهيكل الحروف الساكنة.
//  • fillFromGroupContext  — يطبّقهما على صفوف لم تُحسم، ولا يطغى على ما حُسم.
// الدوال الأولى نقية (اختبارها: npm run test:group-context).
// ════════════════════════════════════════════════════════════════════════════

import prisma from '../../lib/prisma.js';
import { normalizeAreaName } from '../../lib/itemResolver.js';
import { provinceIdByNameKey, areaProvinceResolver } from '../../lib/repGuessRules.js';
import { loadKnownAreaIndex } from './order-extract.js';
import { isPharmacyRep } from '../../lib/pharmacyRep.js';

// ─── اسم الكروب ← منطقة/محافظة ───────────────────────────────────────────────

/**
 * أطول تتابع كلمات من اسم الكروب يطابق منطقة مسجّلة أولاً ثم محافظة.
 * @param {string} title
 * @param {Map<string,string>} areaIndex  مفتاح normalizeAreaName ← الاسم القانوني
 * @param {Map<string,{id:number,name:string}>} provinceIndex مفتاح ← المحافظة
 * @returns {{ area: string, provinceId: number|null, kind: 'area'|'province' } | null}
 */
export function areaFromTitle(title, areaIndex, provinceIndex) {
  const words = normalizeAreaName(String(title ?? '')).split(/\s+/).filter(Boolean);
  if (!words.length) return null;
  const grams = [];
  for (let n = Math.min(3, words.length); n >= 1; n--) {
    for (let i = 0; i + n <= words.length; i++) grams.push(words.slice(i, i + n).join(' '));
  }
  // [prov-first] المحافظة أولاً (2026-12-22): كروب «مكتب النسق _ ميسان» أعطى «حي ميسان» لأن
  // normalizeAreaName يُسقط «حي » فصار مفتاح الحيّ «ميسان». طلبيات الكروبات تُسجَّل باسم
  // المحافظة حصراً (طلب صاحب المشروع). المنطقة المسجّلة تبقى لكروب لا يسمّي محافظة.
  for (const k of grams) {
    const p = provinceIndex.get(k);
    if (p) return { area: p.name, provinceId: p.id, kind: 'province' };
  }
  for (const k of grams) {
    if (k.length < 3) continue;
    const a = areaIndex.get(k);
    if (a) return { area: a, provinceId: null, kind: 'area' };
  }
  return provinceFromLatinTitle(title, provinceIndex);
}

// هيكل اسم مكان: «ة/ه» الختامية تُسقط («البصرة» BSR = «Basra» BSR = «Basrah»).
const placeSkeleton = (w) => wordSkeleton(w).replace(/H$/, '');

/**
 * اسم كروب لاتيني («Basra nasq»، 2026-11-19): هيكل الحروف الساكنة يطابق محافظة بالعربي.
 * المحافظات فقط (قائمة قصيرة) — هيكل ثلاثة حروف يصطدم بمئات المناطق. هيكل أقصر من 3
 * حروف لا يُعتمد، وأكثر من محافظة بنفس الهيكل = لا حسم.
 */
export function provinceFromLatinTitle(title, provinceIndex) {
  const words = String(title ?? '').toLowerCase().match(/[a-z]+/g) || [];
  if (!words.length) return null;
  const provs = [...provinceIndex].map(([k, p]) => ({ sk: String(k).split(/\s+/).map(placeSkeleton).join(''), p }));
  for (let n = Math.min(2, words.length); n >= 1; n--) {
    for (let i = 0; i + n <= words.length; i++) {
      const sk = words.slice(i, i + n).filter(w => w !== 'al' && w !== 'el').map(placeSkeleton).join('');
      if (sk.length < 3) continue;
      const ids = new Map(provs.filter(x => x.sk === sk).map(x => [x.p.id, x.p]));
      if (ids.size === 1) {
        const p = [...ids.values()][0];
        return { area: p.name, provinceId: p.id, kind: 'province' };
      }
    }
  }
  return null;
}

// ─── الاسم بين الأبجديتين ────────────────────────────────────────────────────
// هيكل الحروف الساكنة بفئات متسامحة (د/ض/ذ/ظ/ز فئة، ك/ق/خ/غ/گ فئة…)؛ الحروف
// الصائتة وأشباهها (ا و ي ع ء ة / a e i o u y w) تُسقط، والمكرّر يُطوى.
const AR_CLASS = {
  'ب': 'B', 'پ': 'B', 'ت': 'T', 'ط': 'T', 'ث': 'T',
  'د': 'D', 'ض': 'D', 'ذ': 'D', 'ظ': 'D', 'ز': 'D',
  'س': 'S', 'ص': 'S', 'ش': 'S', 'ك': 'K', 'ق': 'K', 'خ': 'K', 'غ': 'K', 'گ': 'K',
  'ج': 'J', 'چ': 'S', 'ح': 'H', 'ه': 'H', 'ف': 'F', 'ڤ': 'F',
  'ل': 'L', 'م': 'M', 'ن': 'N', 'ر': 'R',
};
const LAT_DIGRAPH = [['sh', 'S'], ['ch', 'S'], ['kh', 'K'], ['gh', 'K'], ['th', 'T'], ['dh', 'D'], ['ph', 'F']];
const LAT_CLASS = {
  b: 'B', p: 'B', t: 'T', d: 'D', z: 'D', s: 'S', c: 'K', k: 'K', q: 'K', g: 'K', x: 'K',
  j: 'J', h: 'H', f: 'F', v: 'F', l: 'L', m: 'M', n: 'N', r: 'R',
};

const collapse = (s) => s.replace(/(.)\1+/g, '$1');

/** هيكل كلمة واحدة (عربية أو لاتينية). */
export function wordSkeleton(word) {
  let w = String(word ?? '').toLowerCase().replace(/[ً-ٟـ]/g, '');
  if (/[a-z]/.test(w)) {
    // «Al-» / «El-» أداة تعريف لا جزء من الاسم.
    w = w.replace(/^(?:al|el)-/, '');
    for (const [dg, c] of LAT_DIGRAPH) w = w.split(dg).join(c);
    return collapse([...w].map(ch => LAT_CLASS[ch] ?? (/[A-Z]/.test(ch) ? ch : '')).join(''));
  }
  // «ال» التعريف + «عبدال…» تُترك كما هي (تُقرأ «Abdul…»/«Abdal…» بنفس الهيكل).
  w = w.replace(/^ال(?=..)/, '');
  return collapse([...w].map(ch => AR_CLASS[ch] ?? '').join(''));
}

// ألقاب قبل الاسم في واتساب («Dr. Abbas Lateef»، 2026-11-23) — ليست جزءاً من الاسم المسجّل.
const HONORIFIC_RE = /^(?:dr|doctor|pharm|pharmacist|eng|mr|mrs|ms|د|دكتور|الدكتور|دكتوره|الدكتوره|صيدلاني|الصيدلاني)$/i;

/** «Ameer Madher» ← ['MR','MDR']. الكلمات بلا ساكن («Ali» الصائتة؟) تُسقط. */
export function nameSkeleton(name) {
  const words = String(name ?? '')
    .replace(/[^\p{L}\s-]/gu, ' ')
    .split(/[\s]+/).filter(Boolean);
  while (words.length > 1 && HONORIFIC_RE.test(words[0])) words.shift();
  return words.map(wordSkeleton).filter(Boolean);
}

/**
 * هل الاسمان لشخص واحد ولو بأبجديتين؟ تطابق هيكل أول كلمتين على الأقل (بالترتيب)
 * — كلمة واحدة («Ali») تطابق مئات الأسماء فلا تكفي.
 * minLen: أقصر طول لهيكل الكلمات المتطابقة معاً (4 افتراضاً؛ 3 للمطابقة الضعيفة
 * داخل محافظة الكروب فقط — «Moamal Ali» = ML+L).
 */
export function sameNameAcrossScripts(a, b, { minLen = 4 } = {}) {
  const x = nameSkeleton(a), y = nameSkeleton(b);
  const n = Math.min(x.length, y.length);
  if (n < 2) return false;
  for (let i = 0; i < n; i++) if (x[i] !== y[i]) return false;
  // هيكل قصير جداً (حرفان للاسمين معاً) لبس أكثر منه دليل.
  return x.slice(0, n).join('').length >= minLen;
}

/**
 * من المرشّحين: من اسمه يطابق اسم المرسل. يُعيد المرشّح الوحيد أو null.
 * provinceId: إن عُرفت المحافظة من الكروب ضُيِّق عليها أولاً.
 * @param {{ id:number, name:string, provinces:Set<number> }[]} candidates
 */
// [1211] لقب وظيفي في اسم واتساب («مصطفى علي تيم ليدر»، النجف 2026-12-09): المرسل قائد فريق/مشرف
// لا مندوب — نسبته لمندوب باسمه الأول («مصطفى صفاء» المسوّق) خطأ؛ الطلبية لصاحب الصنف.
export const SENDER_ROLE_RE = /(?:^|[\s\-_|(])(?:تيم\s*ليدر|تيمليدر|ليدر|مشرف|مدير|سوبر\s*فايزر|سوبرفايزر|t\.?\s*l\.?|team\s*lead(?:er)?|leader|supervisor|manager)(?=$|[\s\-_|)])/i;
export function senderIsLeader(senderName) {
  return SENDER_ROLE_RE.test(String(senderName ?? '').trim());
}

/** [1223] كل أسماء المندوب: المعروض ثم أسماؤه الأخرى (اسم الدخول، ميركاتو، دوفايد). */
const repNames = (c) => [c?.name, ...(Array.isArray(c?.aliases) ? c.aliases : [])].filter(n => String(n ?? '').trim());

/** opts.strong: بلا طبقة «الاسم الأول وحده» — للمطابقة التي تُسقط تخميناً قائماً. */
export function pickRepBySenderName(senderName, candidates, provinceId = null, opts = {}) {
  if (!String(senderName ?? '').trim()) return null;
  if (senderIsLeader(senderName)) return null; // [1211]
  // [1210] الاسم نفسه حرفياً («زيد رعد» = «زيد رعد»): هيكله قصير (D+RD) فلا تكفيه المطابقة بالهيكل.
  // [1223] أو اسمه الآخر: اسم الدخول/ميركاتو/دوفايد — ذي قار: الحساب #110 «حسين فاضل» واسم دخوله
  // وواتساب «حسين علي»؛ لم يُطابَق فانقسمت طلبيته على مندوبَين.
  const same = candidates.filter(c => repNames(c).some(n => repNameKey(n) === repNameKey(senderName)));
  if (same.length === 1) return same[0];
  let hits = candidates.filter(c => repNames(c).some(n => sameNameAcrossScripts(senderName, n)));
  if (provinceId != null && hits.length) {
    const inProv = hits.filter(c => c.provinces.has(provinceId));
    if (inProv.length) hits = inProv;
  }
  if (hits.length === 0 && provinceId != null) {
    // هيكل من 3 حروف («Moamal Ali» ← «مؤمل علي»، كروب ميسان 2026-11-23) لبس على مستوى
    // المكتب، لكنه يكفي إن انفرد به مندوب واحد في محافظة الكروب.
    hits = candidates.filter(c => c.provinces.has(provinceId) && repNames(c).some(n => sameNameAcrossScripts(senderName, n, { minLen: 3 })));
  }
  if (hits.length === 0 && provinceId != null && !opts.strong) {
    // الاسم الأول وحده (ذي قار 2026-11-23): «Zain Fadhel» = «زين العابدين» — المسجَّل اسمٌ
    // مركّب بلا اسم الأب، وواتساب يحمل الأول المختصر + الأب. يكفي إن انفرد به مندوب واحد
    // في محافظة الكروب («Hassan …» يطابق حسن وحسين معاً ⇒ لا حسم).
    const first = nameSkeleton(senderName)[0] || '';
    if (first.length >= 2) {
      hits = candidates.filter(c => c.provinces.has(provinceId) && nameSkeleton(c.name)[0] === first);
    }
  }
  return hits.length === 1 ? hits[0] : null;
}

/**
 * [sender-owner] الصنف معيَّن لأكثر من مندوب (ديالى 2026-12-05: Dikloron لمهدي فتاح ومصطفى جليل،
 * والمرسل «Mustafa Jalil») ⇒ المرسل إن كان أحدهم. المطابقة داخل أصحاب الصنف وحدهم (2–8 أسماء)
 * فتكفي مطابقة أضعف من مطابقة المكتب كلّه: هيكل 3 حروف، ثم الاسم الأول وحده إن انفرد به واحد.
 * @param {{ name:string }[]} owners
 */
export function pickSenderAmongOwners(senderName, owners) {
  if (!String(senderName ?? '').trim() || !owners?.length) return null;
  if (senderIsLeader(senderName)) return null; // [1211]
  const same = owners.filter(c => repNames(c).some(n => repNameKey(n) === repNameKey(senderName))); // [1223]
  if (same.length === 1) return same[0];
  for (const minLen of [4, 3]) {
    const hits = owners.filter(c => repNames(c).some(n => sameNameAcrossScripts(senderName, n, { minLen })));
    if (hits.length === 1) return hits[0];
    if (hits.length > 1) return null;
  }
  const first = nameSkeleton(senderName)[0] || '';
  if (first.length < 2) return null;
  const hits = owners.filter(c => nameSkeleton(c.name)[0] === first);
  return hits.length === 1 ? hits[0] : null;
}
// [/sender-owner]

// ─── التطبيق على صفوف الطلبية ────────────────────────────────────────────────

const BAGHDAD = 'بغداد';
const CACHE_MS = 10 * 60_000;
let provinceCache = null; // { at, byKey: Map<key,{id,name}> }
async function loadProvinceIndex() {
  if (provinceCache && Date.now() - provinceCache.at < CACHE_MS) return provinceCache.byKey;
  const provinces = await prisma.province.findMany({ select: { id: true, name: true, aliases: true } });
  const idByKey = provinceIdByNameKey(provinces, normalizeAreaName);
  const byId = new Map(provinces.map(p => [p.id, p]));
  const byKey = new Map([...idByKey].map(([k, id]) => [k, { id, name: byId.get(id).name }]));
  provinceCache = { at: Date.now(), byKey };
  return byKey;
}

/** مندوبو مكتب الحساب مع محافظاتهم (تعيين محافظة + فريق محافظة + مناطق داخل محافظة). */
export async function loadOfficeReps(user) {
  const officeWhere = user.officeId ? { officeId: user.officeId } : { id: user.id };
  const [reps, teamAssigns, linkedAreas, provinceIndex] = await Promise.all([
    prisma.user.findMany({
      where: { role: 'scientific_rep', isActive: true, ...officeWhere },
      select: {
        id: true, username: true, displayName: true, mercatoName: true, dofiedName: true, // [1223]
        provinceAssignments: { select: { provinceId: true } },
        areaAssignments: { select: { area: { select: { id: true, name: true, provinceId: true } } } },
        itemAssignments: { select: { itemId: true } }, // [1210]
        companyAssignments: { select: { companyId: true } },
        linkedRep: { select: { repKind: true } }, // [1211] المسوّقون خارج كروب المندوبين العلميين
      },
    }),
    user.officeId
      ? prisma.provinceRepAssignment.findMany({
          where: { isActive: true, team: { officeId: user.officeId, isActive: true }, rep: { isActive: true } },
          select: {
            repUserId: true, team: { select: { provinceId: true } },
            rep: { select: { id: true, username: true, displayName: true, mercatoName: true, dofiedName: true, linkedRep: { select: { repKind: true } } } },
            companyId: true, items: { select: { itemId: true } }, // [1210]
          },
        })
      : Promise.resolve([]),
    // مناطق بلا محافظة تُنسب لها بالاسم (areaProvinceResolver — «ناصريه» ← ذي قار).
    prisma.area.findMany({ where: { provinceId: { not: null } }, select: { id: true, name: true, provinceId: true } }),
    loadProvinceIndex(),
  ]);
  const provinceIdByKey = new Map([...provinceIndex].map(([k, p]) => [k, p.id]));
  const provinceOfArea = areaProvinceResolver(linkedAreas, provinceIdByKey, normalizeAreaName);
  const byId = new Map();
  const add = (u) => {
    if (!byId.has(u.id)) {
      const name = u.displayName?.trim() || u.username;
      // [1223] اسم الدخول (إن كان اسماً لا رمزاً) وأسماء الملفات الخارجية — يطابقها اسم المرسل.
      const aliases = [...new Set([u.username, u.mercatoName, u.dofiedName].map(x => String(x ?? '').trim())
        .filter(x => x && /\p{L}{2,}/u.test(x) && repNameKey(x) !== repNameKey(name)))];
      byId.set(u.id, { id: u.id, name, aliases, provinces: new Set(), items: new Set(), companies: new Set() });
    }
    return byId.get(u.id);
  };
  // [1211] المسوّق (مندوب فارمسي لاين) ليس مرشّحاً لاسم المرسل: «مصطفى علي تيم ليدر» نُسبت لـ«مصطفى صفاء».
  for (const r of reps) {
    if (isPharmacyRep(r.linkedRep)) continue;
    const c = add(r);
    r.provinceAssignments.forEach(p => c.provinces.add(p.provinceId));
    r.areaAssignments.forEach(a => { const pid = a.area ? provinceOfArea(a.area) : null; if (pid != null) c.provinces.add(pid); });
    (r.itemAssignments || []).forEach(i => c.items.add(i.itemId));
    (r.companyAssignments || []).forEach(x => { if (x.companyId != null) c.companies.add(x.companyId); });
  }
  for (const t of teamAssigns) {
    if (isPharmacyRep(t.rep?.linkedRep)) continue;
    const c = add(t.rep);
    c.provinces.add(t.team.provinceId);
    if (t.companyId != null) c.companies.add(t.companyId);
    (t.items || []).forEach(i => c.items.add(i.itemId));
  }
  return [...byId.values()];
}

/**
 * يملأ من سياق الكروب ما لم تحسمه الطلبية. لا يرمي ولا يطغى:
 *  • row.area الفارغة ← منطقة/محافظة من اسم الكروب (_areaSource = 'group').
 *  • row.scientificRep الفارغة ← المندوب الذي يطابق اسمُه اسمَ المرسل (_repSource = 'sender').
 * يُستدعى مرتين: للمنطقة قبل تخمين المندوب، وللمندوب بعده.
 * province = المحافظة المعيَّنة للكروب (group-province.js) — تغلب ما يُفهم من اسمه.
 */
export async function fillAreaFromGroup(rows, chatTitle, province = null) {
  if (!rows?.length || (!province && !String(chatTitle ?? '').trim())) return null;
  try {
    const [areaIndex, provinceIndex] = await Promise.all([loadKnownAreaIndex(), loadProvinceIndex()]);
    const hit = province && province.name !== BAGHDAD
      ? { area: province.name, provinceId: province.id, kind: 'province' }
      : areaFromTitle(chatTitle, areaIndex, provinceIndex);
    if (!hit) return null;
    // كروب بغداد: مناطقها من نص الطلبية، والاسم لا يُسند الطلبية لمحافظة أخرى.
    if (province && hit.provinceId != null && hit.provinceId !== province.id) return null;
    for (const r of rows) if (!r.area) { r.area = hit.area; r._areaSource = 'group'; }
    await preferGroupArea(rows, hit, areaIndex, provinceIndex);
    return hit;
  } catch (e) {
    console.error('[orders] منطقة من اسم الكروب:', e?.message);
    return null;
  }
}

/**
 * [1210] منطقة الكروب أولى من نصّ لا يُعرف منطقةً (الحلة 2026-12-09: «صيدلية سلامتك / شارع 40»
 * وضعت «شارع 40» منطقةً فخُمِّن التيم ليدر). صاحب المشروع: المنطقة = ما عُيِّن للمندوب — لمندوبي
 * المحافظات اسم المحافظة كما في اسم الكروب — وإلا المكتوب. فالمكتوب يُستبدل بمنطقة الكروب إن:
 *  • لم يكن منطقة مسجّلة ولا محافظة («شارع 40»)؛ أو
 *  • كان منطقة مسجّلة في **محافظة أخرى** («الخضراء» في كروب البصرة) — وهو حينها غالباً اسم المذخر
 *    في آخر الرسالة، فيُنقل للمذخر إن كان فارغاً.
 * المنطقة المسجّلة في محافظة الكروب نفسها (أو غير معروفة المحافظة) تبقى كما كُتبت.
 */
async function preferGroupArea(rows, hit, areaIndex, provinceIndex) {
  let groupProvinceId = hit.provinceId ?? null;
  if (groupProvinceId == null && hit.kind === 'area') {
    const a = await prisma.area.findFirst({ where: { name: hit.area, provinceId: { not: null } }, select: { provinceId: true } });
    groupProvinceId = a?.provinceId ?? null;
  }
  const groupKey = normalizeAreaName(hit.area);
  for (const r of rows) {
    if (!r?.area || r._areaSource === 'group') continue;
    const k = normalizeAreaName(String(r.area));
    if (!k || k === groupKey) continue;
    const prov = provinceIndex.get(k);
    if (prov) continue; // اسم محافظة مكتوب — يُترك (تخمين المندوب يفهمه)
    const canon = areaIndex.get(k);
    if (!canon) {
      r._areaWritten = r.area; r.area = hit.area; r._areaSource = 'group';
      continue;
    }
    if (groupProvinceId == null) continue;
    const rowsOfArea = await prisma.area.findMany({ where: { name: canon }, select: { provinceId: true } });
    const pids = new Set(rowsOfArea.map(a => a.provinceId).filter(id => id != null));
    if (pids.size && !pids.has(groupProvinceId)) {
      if (!String(r.warehouse ?? '').trim()) r.warehouse = String(r.area).trim();
      r._areaWritten = r.area; r.area = hit.area; r._areaSource = 'group';
    }
  }
}

/**
 * صفّ ينتظر مندوباً: فارغ، أو حُسم بـ«التيم ليدر» احتياطاً (_repPick='leader') — ذاك ليس
 * دليلاً بل ملء خانة، ومرسل الطلبية المسجّل مندوباً في المحافظة أولى منه (#220: المرسل
 * «Ibrahim Mohsen» = «ابراهيم محسن نعمة» والتخمين كتب قائد الفريق لأن الصنف لم يُربط).
 * مندوب حسمه تعيين الصنف لا يُمسّ — الايتمات تحدّد المندوب.
 */
// 'area' = مندوب خُمِّن من المنطقة وحدها والصنف غير مربوط (#ميسان 2026-11-23) — ملء خانة أيضاً.
export const repSlotOpen = (r) => !r?.scientificRep || r._repPick === 'leader' || r._repPick === 'area';

// [1210] المرسل مندوب على **نفس الشركة أو الصنف** ⇒ هو صاحب الطلبية ولو حسم التخمين مندوباً آخر
// (الحلة 2026-12-09: أرسلها «زيد رعد» فنُسبت لـ«محمد لؤي» وكلاهما على الشركة والأصناف نفسها).
// [1212] الصنف غير المعيَّن للمرسل يبقى لصاحبه (النجف 2026-12-09: «Tigecycline» لسمية باسم والمرسل
// «احمد حسين» على نفس الشركة — كانت الشركة وحدها تكفي فأُخذ منها). الشركة تكفي فقط لمندوب
// بلا ايتمات معيّنة (يرث ايتمات مديره).
const senderCovers = (rep, r) => Boolean(rep && r && (rep.items?.size
  ? (r._itemId != null && rep.items.has(r._itemId))
  : (r._scientificCompanyId != null && rep.companies?.has(r._scientificCompanyId))));
export const repNameKey = (s) => normalizeAreaName(String(s ?? '')).replace(/\s+/g, ' ').trim();
const senderMayOverride =(r) => r && r._repSource !== 'sender' && r._repPick !== 'memory';

/** province = محافظة الكروب المعروفة: المرسل يُطابَق بمندوبيها (أو بمندوب بلا محافظة مسجّلة بعد). */
export async function fillRepFromSenderName(rows, { user, senderName, chatTitle, province = null }) {
  if (!rows?.length || !user || !String(senderName ?? '').trim()) return null;
  try {
    const [officeReps, provinceIndex, areaIndex] = await Promise.all([loadOfficeReps(user), loadProvinceIndex(), loadKnownAreaIndex()]);
    const candidates = province && province.name !== BAGHDAD
      ? officeReps.filter(c => c.provinces.has(province.id) || c.provinces.size === 0)
      : officeReps;
    const hit = province ? null : areaFromTitle(chatTitle, areaIndex, provinceIndex);
    let provinceId = province?.id ?? hit?.provinceId ?? null;
    if (hit?.kind === 'area') {
      const a = await prisma.area.findFirst({ where: { name: hit.area, provinceId: { not: null } }, select: { provinceId: true } });
      provinceId = a?.provinceId ?? null;
    }
    // الكروب لا يحمل اسم محافظة: المحافظة المكتوبة في الطلبية نفسها («ذي قار»، 2026-11-23).
    if (provinceId == null) {
      const ids = new Set(rows.map(r => r?.area ? provinceIndex.get(normalizeAreaName(r.area))?.id : null).filter(id => id != null));
      if (ids.size === 1) provinceId = [...ids][0];
    }
    if (senderIsLeader(senderName)) {
      // [1211d] طلبية أرسلها التيم ليدر: تُحسب لمندوب الصنف، وإن كان للصنف أكثر من مندوب يختار
      // المراجِع (لا احتياط «التيم ليدر») — طلب صاحب المشروع 2026-12-11.
      let cleared = 0;
      for (const r of rows) {
        if (!r || r._repPick !== 'leader') continue;
        const tl = repNameKey(r.scientificRep);
        const owners = (Array.isArray(r._repCandidates) ? r._repCandidates : []).filter(c => c?.name && repNameKey(c.name) !== tl);
        if (owners.length < 2) continue;
        r.scientificRep = null; delete r._repPick;
        r._repNote = `أرسلها التيم ليدر و«${r.item || 'الصنف'}» لأكثر من مندوب (${owners.slice(0, 4).map(c => c.name).join('، ')}) — اختر المندوب`;
        cleared++;
      }
      console.log(`[orders] sender=leader "${senderName}" — يُترك لصاحب الصنف${cleared ? ` (${cleared} صف للمراجِع يختار)` : ''}`);
      return null;
    } // [1211]
    const candById = new Map(candidates.map(c => [c.id, c])); // [1223]
    const rep = pickRepBySenderName(senderName, candidates, provinceId);
    // [1211] إسقاط تخمين قائم يحتاج مطابقة قوية (لا الاسم الأول وحده).
    const strongRep = rep && pickRepBySenderName(senderName, candidates, provinceId, { strong: true });
    let any = null;
    for (const r of rows) {
      if (!repSlotOpen(r)) {
        if (strongRep && senderMayOverride(r) && repNameKey(r.scientificRep) !== repNameKey(rep.name) && senderCovers(rep, r)) {
          r._repGuessed = r.scientificRep;
          r.scientificRep = rep.name; r._repSource = 'sender'; delete r._repPick; delete r._repNote;
          any ??= rep;
        }
        continue;
      }
      // [sender-owner] أصحاب الصنف أولاً (الصف يحملهم في _repCandidates)، ثم مندوبو المكتب.
      const owners = Array.isArray(r._repCandidates)
        ? r._repCandidates.filter(c => c?.name).map(o => ({ ...o, aliases: candById.get(o.id)?.aliases })) // [1223]
        : [];
      // [1212] المرسل لا يأخذ صنفاً مربوطاً غير معيَّن له (أصحابه معروفون أو ايتماته تنفيه).
      const senderBarred = rep && r._itemId != null
        && ((owners.length > 0 && !owners.some(o => o.id === rep.id || repNameKey(o.name) === repNameKey(rep.name)))
          || (rep.items?.size > 0 && !rep.items.has(r._itemId)));
      const pick = (owners.length > 1 ? pickSenderAmongOwners(senderName, owners) : null) || (senderBarred ? null : rep);
      if (!pick) continue;
      r.scientificRep = pick.name; r._repSource = 'sender'; delete r._repPick; delete r._repNote;
      any ??= pick;
    }
    if (!any && rows.some(repSlotOpen)) console.log(`[orders] sender→none "${senderName}" province=${provinceId ?? '-'}`);
    return any;
  } catch (e) {
    console.error('[orders] مندوب من اسم المرسل:', e?.message);
    return null;
  }
}

/**
 * المنطقة من **المندوب** حين لم تأتِ من النص ولا من اسم الكروب (كروب البصرة، 2026-11-19:
 * المرسل «Murtadha Khalid» = «مرتضى خالد نعيم» مندوب البصرة، والمنطقة بقيت فارغة).
 * مندوب في محافظة واحدة ← اسم المحافظة. أكثر من محافظة = لا حسم. للصفوف الفارغة فقط.
 * نقي: pickAreaFromRep للاختبار.
 */
export function pickAreaFromRep(repName, candidates, provinceNameById) {
  const key = normalizeAreaName(String(repName ?? '')).trim();
  if (!key) return null;
  const hits = candidates.filter(c => normalizeAreaName(c.name).trim() === key);
  if (hits.length !== 1 || hits[0].provinces.size !== 1) return null;
  return provinceNameById.get([...hits[0].provinces][0]) ?? null;
}

export async function fillAreaFromRep(rows, { user }) {
  if (!rows?.length || !user || !rows.some(r => r && !r.area && r.scientificRep)) return null;
  try {
    const [candidates, provinceIndex] = await Promise.all([loadOfficeReps(user), loadProvinceIndex()]);
    const nameById = new Map([...provinceIndex.values()].map(p => [p.id, p.name]));
    let filled = 0;
    for (const r of rows) {
      if (!r || r.area || !r.scientificRep) continue;
      const area = pickAreaFromRep(r.scientificRep, candidates, nameById);
      if (area) { r.area = area; r._areaSource = 'rep'; filled++; }
    }
    return filled;
  } catch (e) {
    console.error('[orders] منطقة من المندوب:', e?.message);
    return null;
  }
}
