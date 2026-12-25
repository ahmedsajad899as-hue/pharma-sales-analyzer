/**
 * المحافظات (Provinces) — المستوى الجغرافي فوق Area.
 *
 * لماذا مستوى منفصل: ملفات الإكسل تحمل عمودين للموقع — «محافظة» (بغداد/الموصل)
 * و«الموقع»/«المنطقة» (الحارثية / شارع الكندي). قبل هذا الملف كان الاثنان
 * aliases لنفس الحقل area في COLUMN_ALIASES، فيفوز عمود واحد ويُهمل الآخر.
 *
 * Province عالمي (بلا userId) بعكس Area: محافظات العراق ثابتة ومشتركة بين كل
 * الحسابات، بينما Area مُنطاقة لكل مستخدم عبر @@unique([name, userId]).
 */

import { normalizeAreaName } from './itemResolver.js';

/**
 * محافظات العراق الـ18 + الأسماء البديلة الشائعة في ملفات المبيعات.
 * الاسم البديل غالباً هو مركز المحافظة (الموصل ← نينوى) لأن الملفات تكتب
 * اسم المدينة لا اسم المحافظة الرسمي.
 */
export const IRAQ_PROVINCES = [
  { name: 'بغداد',      sortOrder: 1,  aliases: [] },
  { name: 'البصرة',     sortOrder: 2,  aliases: ['بصرة'] },
  // أقضية ونواحٍ تُكتب في أسماء مسوقي المحافظات («ليث حسين / فارمسي / هيت»). لا كلمات عامة
  // («بلد»، «الحي») ولا أسماء تتكرر في بغداد («العامرية»): تُطابَق في نصوص حرة.
  { name: 'نينوى',      sortOrder: 3,  aliases: ['الموصل', 'موصل', 'تلعفر', 'سنجار'] },
  { name: 'أربيل',      sortOrder: 4,  aliases: ['اربيل', 'هولير', 'erbil'] },
  { name: 'السليمانية', sortOrder: 5,  aliases: ['سليمانية'] },
  { name: 'دهوك',       sortOrder: 6,  aliases: ['duhok'] },
  { name: 'كركوك',      sortOrder: 7,  aliases: [] },
  { name: 'ديالى',      sortOrder: 8,  aliases: ['بعقوبة', 'ديالي'] },
  { name: 'الأنبار',    sortOrder: 9,  aliases: ['الانبار', 'الرمادي', 'الفلوجة', 'هيت', 'حديثة', 'القائم', 'عانة', 'راوة', 'الرطبة'] },
  { name: 'بابل',       sortOrder: 10, aliases: ['الحلة'] },
  { name: 'كربلاء',     sortOrder: 11, aliases: [] },
  { name: 'النجف',      sortOrder: 12, aliases: ['نجف'] },
  { name: 'واسط',       sortOrder: 13, aliases: ['الكوت', 'كوت'] },
  { name: 'صلاح الدين', sortOrder: 14, aliases: ['تكريت', 'سامراء'] },
  { name: 'القادسية',   sortOrder: 15, aliases: ['الديوانية', 'ديوانية'] },
  { name: 'ميسان',      sortOrder: 16, aliases: ['العمارة', 'عمارة'] },
  { name: 'ذي قار',     sortOrder: 17, aliases: ['الناصرية', 'ناصرية', 'ذيقار'] },
  { name: 'المثنى',     sortOrder: 18, aliases: ['السماوة', 'سماوة'] },
];

/**
 * ترويسات عمود المحافظة في ملفات الإكسل. مُصدَّرة هنا لأن مستهلكَين يحتاجانها:
 * COLUMN_ALIASES.province في sales.service.js، و autoMatchProvinces أدناه الذي
 * يقرأ Sale.rawData (الصف الأصلي المحفوظ كـ JSON).
 */
export const PROVINCE_COLUMN_ALIASES = [
  'governorate', 'province', 'state', 'muhafaza',
  'المحافظة', 'محافظة', 'المحافظه', 'محافظه',
];

/** يبني خريطة: الاسم المطبَّع (للاسم الرسمي وكل alias) ← صف المحافظة. */
export function buildProvinceLookup(provinceRows) {
  const map = new Map();
  for (const p of provinceRows) {
    map.set(normalizeAreaName(p.name), p);
    let aliases = [];
    try { aliases = JSON.parse(p.aliases || '[]'); } catch { aliases = []; }
    for (const a of aliases) {
      const k = normalizeAreaName(a);
      if (k && !map.has(k)) map.set(k, p);
    }
  }
  return map;
}

/** يحلّ اسم محافظة خام (من ملف) إلى صف Province، أو null. */
export function matchProvinceName(rawName, lookup) {
  const key = normalizeAreaName(rawName || '');
  return key ? (lookup.get(key) || null) : null;
}

// كلمات تسبق المحافظة في تسمية مندوبي المحافظات: «رسول محمد فارمسي الكوت».
const PROVINCE_MARKER_RE = /(?:^|\s)(?:فارمسي|فارمسى|فارماسي|pharmacy|pharma|ph|مسوقين|مسوقه|مسوقة|مسوق)\s+(.+)$/i;

/**
 * المحافظة المذكورة داخل نص حر — اسم مندوب المحافظة («ساهر عبود هادي - مسوقين -
 * الديوانية»، «رسول محمد فارمسي الكوت») أو اسم مذخر («مذخر الضامن - الديوانية»).
 * الاسم البديل يُحَل لاسمه الرسمي عبر lookup (الكوت ← واسط، الديوانية ← القادسية).
 *
 * المحافظة تأتي بعد الاسم دائماً، فلا تُفحص الكلمة الأولى إطلاقاً: اسم شخص قد
 * يطابق اسماً بديلاً لمحافظة. الترتيب: ما بعد فاصل («-» «/» «|») ثم ما بعد كلمة
 * دالّة (فارمسي/مسوقين) ثم آخر كلمات الاسم المجرّد.
 * @returns {object|null} صف Province
 */
export function provinceFromText(text, lookup) {
  const s = String(text ?? '').trim();
  if (!s || !lookup?.size) return null;
  // أطول تسلسل كلمات أولاً («ذي قار»، «صلاح الدين») ومن آخر النص.
  const scan = (t) => {
    const words = normalizeAreaName(t).split(' ').filter(Boolean);
    for (let n = Math.min(3, words.length); n >= 1; n--) {
      for (let i = words.length - n; i >= 0; i--) {
        const hit = lookup.get(words.slice(i, i + n).join(' '));
        if (hit) return hit;
      }
    }
    return null;
  };
  const segs = s.split(/\s*[-–—/|،,()]\s*/).filter(Boolean);
  for (let i = segs.length - 1; i >= 1; i--) {
    const hit = scan(segs[i]);
    if (hit) return hit;
  }
  const m = segs[0]?.match(PROVINCE_MARKER_RE);
  if (m) {
    const hit = scan(m[1]);
    if (hit) return hit;
  }
  const words = (segs[0] || '').split(/\s+/).filter(Boolean);
  return words.length >= 2 ? scan(words.slice(1).join(' ')) : null;
}

/**
 * يبحث في صفّ خام (بعد JSON.parse لـ Sale.rawData) عن أول عمود ترويسته ضمن
 * aliasList، ويُعيد قيمته النصية أو null. نفس منطق البحث المستخدم داخل
 * autoMatchProvinces أعلاه، مُستخرَج هنا ليُعاد استخدامه (مثلاً لفصل مبيعات
 * منطقة مندمجة خطأً بمحافظتين — راجع /api/sa/areas/:id/split-conflict).
 *
 * طبقتان كـ`resolveColumns.resolveField` في sales.service.js (نفس مصدر rc.province
 * الذي يحسم عمود المحافظة فعلياً وقت الرفع): تطابق تام أولاً، ثم احتواء جزئي
 * (ترويسة تتضمّن الاسم البديل أو العكس) — وإلا فمحافظة بترويسة مثل «اسم المحافظة»
 * أو «محافظة العميل» (لا تساوي أي بديل حرفياً) كانت تفشل هنا صامتة فتسقط كل
 * صفوفها إلى اسم المنطقة، رغم أن resolveColumns حسمها بنجاح وقت الرفع.
 */
export function extractRawColumnValue(raw, aliasList) {
  const aliasesLower = aliasList.map(a => String(a).toLowerCase().trim());
  const aliasSet = new Set(aliasesLower);
  const entries = Object.entries(raw).map(([k, v]) => [k, String(k).toLowerCase().trim(), v]);
  for (const [, kLower, v] of entries) {
    if (aliasSet.has(kLower) && v != null && String(v).trim()) return String(v).trim();
  }
  for (const [, kLower, v] of entries) {
    if (v == null || !String(v).trim()) continue;
    if (aliasesLower.some(a => kLower.includes(a) || a.includes(kLower))) return String(v).trim();
  }
  return null;
}

/**
 * بذر المحافظات الـ18 — idempotent، يُستدعى مرة عند إقلاع السيرفر.
 * التحديث يقتصر على aliases/sortOrder حتى لا يُلغى أي تعديل اسم من المدير.
 */
export async function seedProvinces(prisma) {
  for (const p of IRAQ_PROVINCES) {
    await prisma.province.upsert({
      where:  { name: p.name },
      update: { aliases: JSON.stringify(p.aliases), sortOrder: p.sortOrder },
      create: { name: p.name, aliases: JSON.stringify(p.aliases), sortOrder: p.sortOrder },
    });
  }
  return prisma.province.count();
}

/**
 * إسناد محافظة لكل منطقة بلا محافظة — مرحلتان، الأقوى أولاً:
 *
 *  1) من Sale.rawData: الصف الأصلي محفوظ كـ JSON عند كل رفع، فيه عمود المحافظة
 *     حتى لو أهمله المحلّل وقتها. نصوّت بالأغلبية لكل منطقة لأن نفس المنطقة قد
 *     ترد بمحافظات مختلفة عبر ملفات متعددة.
 *  2) مطابقة اسم المنطقة نفسه بالاسم الرسمي أو alias — تطابق تام بعد التطبيع، أو
 *     «يبدأ بـ alias + مسافة». لا مطابقة جزئية أوسع: التطبيع يحذف «ال» البادئة،
 *     والمطابقة الفضفاضة سبّبت أخطاء موثّقة سابقاً (راجع admin-users.controller.js).
 *
 * ما لا يُطابَق يبقى provinceId = null («غير محدد») ليصنّفه المدير يدوياً.
 */
export async function autoMatchProvinces(prisma, opts = {}) {
  const { onlyUnassigned = true } = opts;
  const EMPTY = { matchedFromSales: 0, matchedFromName: 0, unresolved: 0, scanned: 0 };

  const provinces = await prisma.province.findMany();
  if (provinces.length === 0) return EMPTY;

  const areas = await prisma.area.findMany({
    where:  onlyUnassigned ? { provinceId: null } : {},
    select: { id: true, name: true },
  });
  if (areas.length === 0) return EMPTY;

  const { resolved, fromSales } = await suggestAreaProvinces(prisma, areas, provinces);
  const matchedFromSales = fromSales.size;
  const matchedFromName = resolved.size - matchedFromSales;

  const byProvince = new Map(); // provinceId -> areaId[]
  for (const [areaId, pid] of resolved) {
    if (!byProvince.has(pid)) byProvince.set(pid, []);
    byProvince.get(pid).push(areaId);
  }
  for (const [pid, ids] of byProvince) {
    await prisma.area.updateMany({ where: { id: { in: ids } }, data: { provinceId: pid } });
  }

  return {
    matchedFromSales,
    matchedFromName,
    unresolved: areas.length - resolved.size,
    scanned:    areas.length,
  };
}

/**
 * الخطوتان 1 و2 أعلاه بلا كتابة — يستعملها autoMatchProvinces و«فحص المناطق» (areaCleanup.js).
 * @returns {Promise<{ resolved: Map<number, number>, fromSales: Set<number> }>}
 */
export async function suggestAreaProvinces(prisma, areas, provinces) {
  const lookup = buildProvinceLookup(provinces);
  const areaIds = areas.map(a => a.id);
  const resolved = new Map(); // areaId -> provinceId

  // 1) تصويت بالأغلبية من Sale.rawData
  // نقرأ على دفعات: rawData نص JSON كامل لكل صف، وجلبه دفعة واحدة لكل المبيعات
  // قد يكون ثقيلاً على حساب فيه مئات آلاف الصفوف.
  const normAliasSet = new Set(PROVINCE_COLUMN_ALIASES.map(a => a.toLowerCase().trim()));
  const votes = new Map(); // areaId -> Map(provinceId -> count)
  const CHUNK = 25;

  for (let i = 0; i < areaIds.length; i += CHUNK) {
    const chunk = areaIds.slice(i, i + CHUNK);
    const sales = await prisma.sale.findMany({
      where:  { areaId: { in: chunk }, rawData: { not: null } },
      select: { areaId: true, rawData: true },
      take:   20000,
    });
    for (const s of sales) {
      let raw;
      try { raw = JSON.parse(s.rawData); } catch { continue; }
      if (!raw || typeof raw !== 'object') continue;

      // ابحث عن أي مفتاح ترويسته ضمن aliases عمود المحافظة
      let provinceRaw = null;
      for (const [k, v] of Object.entries(raw)) {
        if (normAliasSet.has(String(k).toLowerCase().trim()) && v != null && String(v).trim()) {
          provinceRaw = String(v);
          break;
        }
      }
      if (!provinceRaw) continue;

      const p = matchProvinceName(provinceRaw, lookup);
      if (!p) continue;
      if (!votes.has(s.areaId)) votes.set(s.areaId, new Map());
      const m = votes.get(s.areaId);
      m.set(p.id, (m.get(p.id) || 0) + 1);
    }
  }

  for (const [areaId, m] of votes) {
    let bestId = null, bestCount = -1;
    for (const [pid, count] of m) if (count > bestCount) { bestId = pid; bestCount = count; }
    if (bestId != null) resolved.set(areaId, bestId);
  }
  const fromSales = new Set(resolved.keys());

  // 2) مطابقة اسم المنطقة نفسه — عدا أحياء بغداد المعروفة: حيّ «القادسية» في
  // الكرخ يطابق اسم محافظة القادسية حرفياً فكان يُسنَد لها خطأً.
  const baghdadKeys = new Set(BAGHDAD_SUBPROVINCES.flatMap(sp => sp.areas).map(normalizeAreaName));
  for (const a of areas) {
    if (resolved.has(a.id)) continue;
    const norm = normalizeAreaName(a.name);
    if (!norm || baghdadKeys.has(norm)) continue;

    let hit = lookup.get(norm) || null;
    if (!hit) {
      // «الموصل الجديدة» يبدأ بـ «موصل » بعد التطبيع
      for (const [key, p] of lookup) {
        if (key && norm.startsWith(key + ' ')) { hit = p; break; }
      }
    }
    if (hit) resolved.set(a.id, hit.id);
  }
  return { resolved, fromSales };
}

// ════════════════════════════════════════════════════════════════════════════
// الأقسام داخل المحافظة (SubProvince) — بغداد: الكرخ/الرصافة
// ────────────────────────────────────────────────────────────────────────────
// مستوى ثالث اختياري. بغداد وحدها مقسّمة إدارياً إلى جانبَي دجلة، وبقية
// المحافظات تبقى بلا أقسام فتظهر مناطقها مباشرة تحتها كما كانت.
// ════════════════════════════════════════════════════════════════════════════

/**
 * أسماء مناطق بغداد المعروف جانبها. المفاتيح تُطبَّع بـ normalizeAreaName الذي
 * يحذف «ال» التعريف وبادئات «حي/محلة/...»، فـ«حي الجهاد» و«الجهاد» يلتقيان على
 * نفس المفتاح — لذا نكتب الاسم الأساسي فقط دون تكرار الصيغ.
 *
 * ما ليس في القائمتين يبقى بلا قسم ليحدده المدير يدوياً — لا نُخمّن، لأن إسناد
 * منطقة للجانب الخطأ يُفسد تقارير مَن يُعيَّن على ذلك الجانب.
 */
export const BAGHDAD_SUBPROVINCES = [
  {
    name: 'الكرخ',
    sortOrder: 1,
    areas: [
      'منصور', 'يرموك', 'غزالية', 'خضراء', 'عامرية', 'جهاد', 'بياع', 'سيدية',
      'دورة', 'دوره', 'ابو دشير', 'علاوي', 'شعلة', 'كاظمية', 'عامل', 'وشاش',
      'حارثية', 'شارع حيفا', 'صالحية', 'عطيفية', 'عطيفه', 'طوبجي', 'ابو غريب',
      'تاجي', 'محمودية', 'لطيفية', 'يوسفية', 'جميلة', 'اسكان', 'جامعة',
      'داوودي', 'دولعي', 'طارمية', 'مشاهده', 'سبع بور', 'شرطه رابعه', 'قادسية',
      'معالف', 'ناحيه الرشيد', 'نفق الشرطة', 'بنوك', 'جكوك', 'عدل',
      'ساحه الاندلس', 'شالجيه', 'سلمان فائق', 'بساتين', 'رحمانيه', 'رساله',
    ],
  },
  {
    name: 'الرصافة',
    sortOrder: 2,
    areas: [
      'اعظمية', 'كريعات', 'اعظيمه كريعات', 'شعب', 'صليخ', 'وزيرية', 'باب المعظم',
      'مدينه الصدر', 'شهداء', 'حبيبية', 'حبيبه', 'زعفرانية', 'جسر ديالى', 'غدير',
      'زيونه', 'كراده', 'جادرية', 'سعدون', 'شارع فلسطين', 'بغداد الجديده', 'امين',
      'مشتل', 'بلديات', 'اور', 'نهروان', 'مدائن', 'حسينيه المعامل', 'حسينية',
      'طالبية', 'عبيدي', 'كمالية', 'تونس', 'قاهره', 'فضل', 'فضيلية', 'مستنصرية',
      'ساحه بيروت', 'ساحه الواثق', 'شارع المغرب', 'شارع كفاح', 'شارع مسبح',
      'بسمايه', 'سبع ابكار',
    ],
  },
];

/** بذر أقسام بغداد — idempotent، لا يلمس أي تسمية عدّلها المدير. */
export async function seedSubProvinces(prisma) {
  const baghdad = await prisma.province.findFirst({ where: { name: 'بغداد' }, select: { id: true } });
  if (!baghdad) return 0;

  for (const sp of BAGHDAD_SUBPROVINCES) {
    await prisma.subProvince.upsert({
      where:  { name_provinceId: { name: sp.name, provinceId: baghdad.id } },
      update: { sortOrder: sp.sortOrder },
      create: { name: sp.name, provinceId: baghdad.id, sortOrder: sp.sortOrder },
    });
  }
  return prisma.subProvince.count();
}

/**
 * إسناد قسم (كرخ/رصافة) لمناطق بغداد التي بلا قسم.
 *
 * مطابقة تامة بعد التطبيع، ثم «يبدأ بـ الاسم + مسافة» — الأخيرة تلتقط الصيغ
 * المركّبة مثل «دوره - مهديه» و«كراده داخل» التي تشترك في الجذر نفسه.
 * ما لا يُطابَق يبقى بلا قسم ليحسمه المدير.
 */
export async function autoMatchSubProvinces(prisma, opts = {}) {
  const { onlyUnassigned = true } = opts;
  const EMPTY = { matched: 0, unresolved: 0, scanned: 0 };

  const baghdad = await prisma.province.findFirst({ where: { name: 'بغداد' }, select: { id: true } });
  if (!baghdad) return EMPTY;

  const subs = await prisma.subProvince.findMany({ where: { provinceId: baghdad.id } });
  if (subs.length === 0) return EMPTY;
  const subByName = new Map(subs.map(s => [s.name, s.id]));

  // الاسم المطبَّع -> معرّف القسم
  const lookup = new Map();
  for (const sp of BAGHDAD_SUBPROVINCES) {
    const subId = subByName.get(sp.name);
    if (!subId) continue;
    for (const a of sp.areas) {
      const k = normalizeAreaName(a);
      if (k && !lookup.has(k)) lookup.set(k, subId);
    }
  }

  const areas = await prisma.area.findMany({
    where:  onlyUnassigned
      ? { provinceId: baghdad.id, subProvinceId: null }
      : { provinceId: baghdad.id },
    select: { id: true, name: true },
  });
  if (areas.length === 0) return EMPTY;

  const resolved = new Map();
  for (const a of areas) {
    const norm = normalizeAreaName(a.name);
    if (!norm) continue;
    let hit = lookup.get(norm) ?? null;
    if (hit == null) {
      for (const [key, subId] of lookup) {
        if (key && norm.startsWith(key + ' ')) { hit = subId; break; }
      }
    }
    if (hit != null) resolved.set(a.id, hit);
  }

  const bySub = new Map();
  for (const [areaId, subId] of resolved) {
    if (!bySub.has(subId)) bySub.set(subId, []);
    bySub.get(subId).push(areaId);
  }
  for (const [subId, ids] of bySub) {
    await prisma.area.updateMany({ where: { id: { in: ids } }, data: { subProvinceId: subId } });
  }

  return { matched: resolved.size, unresolved: areas.length - resolved.size, scanned: areas.length };
}
