// ════════════════════════════════════════════════════════════════════════════
// orders.service.js — طابور الطلبيات الواردة من البوتات (PendingBotOrder).
//
// الطلبية تُستخرَج بالذكاء ثم **تنتظر** هنا. لا شيء يصل جدول Sale إلا بعد أن يفتح
// المستخدم شبكة المراجعة في التطبيق ويؤكّد — فالحفظ النهائي يمرّ حصراً بمسار
// insertManualSales القائم (POST /api/sales/manual) ومن هناك يُحذَف الصف المعلَّق.
// نفس عقد PendingVisitsImport، إلا في شيء واحد: هنا عدة صفوف لكل مستخدم مسموحة.
// ════════════════════════════════════════════════════════════════════════════

import crypto from 'crypto';
import fs from 'fs/promises';
import path from 'path';
import { fileURLToPath } from 'url';
import prisma from '../../lib/prisma.js';
import { AppError } from '../../middleware/errorHandler.js';
import { buildRepIndex, matchRepName, repCoreName, repCoreKey } from '../../lib/repNameMatch.js';
import { getAssignedItemsCatalog } from '../../lib/itemScope.js';
import { loadResolutionContext, loadCompanyContext, resolveItemName, resolveItemNameSync, normalizeAreaName, normalizeItemKey, normalizeArabic } from '../../lib/itemResolver.js';
import { cleanPharmacyName } from '../../lib/surveyPharmacies.js';
import { matchInvoiceCustomers } from '../../lib/invoiceCustomerMatch.js';
import { REP_ROLES } from '../../lib/areaScope.js';
import { isPharmacyRep } from '../../lib/pharmacyRep.js';
import { isManagementRepRecord, candidateOwnsItem, candidateHoldsItem, provinceIdByNameKey, rowCoverage, candidateCoversRow, pickRepOrLeader, areaProvinceResolver, boundRowScope } from '../../lib/repGuessRules.js';
import { similarity, routesOf, hasDifferentRoutes, truncatedDose, differentAdrenaline } from '../../lib/fuzzyMatch.js';
import { arabicBrandWord, crossScriptFamily } from '../../lib/drugSkeleton.js';
import { longBrandMatch } from '../../lib/longBrandMatch.js';
import { applyTextParse, TEXT_PARSE_VERSION, parseOrderRowsWithoutAi } from './order-extract.js';
import { fillRepFromSenderName, fillAreaFromGroup, fillAreaFromRep } from './group-context.js';
import { canonicalizeOrderHeader } from './canonical-header.js';
import { groupProvinceOf, reviewProvince, BAGHDAD } from './group-province.js';
import { loadItemOwnerManagers } from '../../lib/itemOwnerManager.js';
import { visibilityConds, managersHiddenBy } from './manager-visibility.js';
import { loadSeatManagers } from '../../lib/provinceSeats.js';
import { repTeamCompany } from '../province-teams/province-teams.rules.js';
import { applyFieldLessons, applyRepLessons } from '../../lib/orderLearning.js';
import { createFromBotOrder } from '../warehouse-dispatch/dispatch.core.js';
import { linkInvoiceReadLogs } from '../../lib/invoiceReadLog.js';

const __dirname3 = path.dirname(fileURLToPath(import.meta.url));

// صور الطلبيات. **ليس** داخل server/uploads: ذاك المجلد يُخدَم ساكناً من
// server/index.js فوق بوابة JWT، فأي ملف فيه مقروء للعالم بمعرفة اسمه. هذا المجلد
// (جذر المشروع/uploads) خاص — نفس مكان ملفات الإكسل المحفوظة — ويُقرأ حصراً عبر
// نقطة مصادَقة تفحص ملكية الصف أولاً. وهو أيضاً خارج أرشيف النشر (deploy.ps1
// يحزم server/ وprisma/ فقط) فلا تُنشَر صور التطوير للإنتاج.
const BOT_ORDER_IMAGES_DIR = path.join(__dirname3, '..', '..', '..', 'uploads', 'bot-orders');

/** حدّ الطلبيات المعلَّقة لكل مستخدم — حارس تكلفة وقاعدة بيانات، لا قيد منطقي. */
export const MAX_PENDING_ORDERS_PER_USER = 30;

/**
 * حدّ أوسع لكروبات واتساب الصامتة: البوت هناك لا يستطيع إبلاغ المرسِل بالامتلاء، فحدّ 30
 * كان يُسقط طلبيات حقيقية بلا علم أحد. يبقى حدّ لأن صور الطابور تأكل القرص.
 */
export const MAX_PENDING_SILENT_PER_USER = 300;

/** تُقلَّم الصفوف الأقدم من هذا تلقائياً عند أول قراءة للقائمة. */
const PRUNE_AFTER_DAYS = 30;

// .pdf: فاتورة PDF من نظام المذخر أرسلها المندوب (تُعرض في المراجعة رابطاً لا صورة)
const ALLOWED_IMAGE_EXT = new Set(['.jpg', '.jpeg', '.png', '.webp', '.pdf']);

/**
 * بصمة الطلبية — الحارس الفعلي ضد التكرار، مستقلّ عن حارس update_id في تلكرام
 * (لا يصمد أمام الألبومات) وعن message_token في فايبر (ليس عدّاداً تصاعدياً).
 * النص يُطبَّع بإسقاط المسافات وحالة الأحرف فإعادة لصق نفس الطلبية تُكتشف.
 */
export function orderSourceHash({ userId, text, mediaKeys = [] }) {
  const normText = String(text ?? '').replace(/\s+/g, ' ').trim().toLowerCase();
  const keys = [...mediaKeys].map(String).sort().join(',');
  return crypto.createHash('sha256').update(`${userId}|${normText}|${keys}`).digest('hex');
}

// ─── مطابقة الايتمات وتعبئة الشركة والسعر ───────────────────────────────────

/**
 * نطاق مطابقة الايتمات: الايتمات المعيَّنة للمستخدم إن وُجدت (وهي ما يعنيه
 * المستخدم بـ«ايتمات المندوب»)، وإلا كتالوج شركاته العلمية — نفس اصطلاح
 * checkManualNames وresolveEffectiveItemIds: تعيين فارغ لا يعني صفر ايتمات.
 */
async function buildItemContext(userId) {
  if (!userId) return null;
  const assigned = await getAssignedItemsCatalog(userId);
  if (assigned && assigned.length > 0) {
    return {
      catalog: assigned,
      catalogById: new Map(assigned.map(c => [c.id, c])),
      aliasMap: new Map(),
      scope: 'assigned',
    };
  }
  const ua = await prisma.userCompanyAssignment.findMany({ where: { userId }, select: { companyId: true } });
  const ids = ua.map(c => c.companyId).filter(Boolean);
  const ctx = await loadResolutionContext({ scientificCompanyIds: ids, userId });
  return { ...ctx, scope: ids.length > 0 ? 'catalog' : 'user-items' };
}

// ─── بديل «العلامة + الجرعة المختصرة» ────────────────────────────────────────
// أرقام الجرعة في اسم صنف. فاصل الآلاف («50.000IU»، «50,000»، «50'000») يُدمج **قبل**
// normalizeItemKey (التطبيع يحوّل «,» مسافة فتصير رقمين). الرقم الأول غير صفري شرطٌ
// كي تبقى «0.125mg» عشرية. أعداد العبوة («8CAP»، «1AMP»، «15ML»، «30TAB») ليست جرعة.
const PACK_RE = /\b\d{1,3}(?!\d)\s*(?:x\s*\d+\s*)?(?:tabs?|tablets?|caps?|capsules?|amps?|ampoules?|vials?|sachets?|pcs?|strips?|ml|kapsul|film)\b/gi;
// [1211] «Amikaver amp 5» (2026-12-09): العدد **بعد** كلمة العبوة = عدد الامبولات لا جرعة
// (= «Amikaver 500mg 2ml 5 amp»). للامبول/الفيال/الساشيه فقط — «Concor tab 5» جرعة.
const REV_PACK_RE = /\b(?:amps?|ampoules?|ampul|vials?|sachets?)\s+(\d{1,2})\b(?![.,]\d|\s*(?:mg|mcg|g|gm|ml|iu|%))/gi;
// العشري رقم واحد («1.2g» = 1.2 لا [1, 2])، و«g» بعد الرقم = ×1000 ملغ («1g» = 1000،
// «1.2g» = 1200) — طلبية كربلاء 2026-11-21: «Amoklavin 1g» رُبط بـ«falkon 1.2g» لأن 1 = 1.
// الرقم بلا وحدة («Devit 50») يبقى كما هو ويقابله «×1000» في doseHit.
function doseNumbers(s) {
  const joined = String(s ?? '').replace(/\b([1-9]\d{0,2})[.,'](\d{3})(?!\d)/g, '$1$2')
    .replace(/(\d),(\d{1,2})(?!\d)/g, '$1.$2'); // [1210] «50/12,5 MG» فاصلة عشرية = 12.5 لا [12, 5]
  const key = normalizeItemKey(joined).replace(PACK_RE, ' ').replace(REV_PACK_RE, ' ');
  return [...key.matchAll(/(\d+(?:\.\d+)?)(\s*(?:g|gm|gr|gram|grams)(?![a-z]))?/g)]
    .map(m => (m[2] ? Math.round(Number(m[1]) * 1000 * 1000) / 1000 : Number(m[1])));
}
// عدد العبوة («5 amp»، «8CAP»، «30 tab») — يفصل أحجام نفس الصنف («Amikaver 500mg 2ml 5 amp»
// عن «… 1 amp»). ml ليس عدداً بل حجماً.
const PACK_COUNT_RE = /\b(\d{1,3})(?!\d)\s*(?:x\s*\d+\s*)?(?:amps?|ampoules?|ampul|vials?|sachets?|tabs?|tablets?|caps?|capsules?|supp|suppositor(?:y|ies))\b/gi;
function packCounts(s) {
  const k = normalizeItemKey(s);
  return [...k.matchAll(PACK_COUNT_RE), ...k.matchAll(REV_PACK_RE)].map(m => Number(m[1]));
}
const brandWord = (s) => (normalizeItemKey(s).match(/[a-z؀-ۿ]{3,}/) || [])[0] || '';
// [vowel-skel] هيكل الحروف الساكنة لعلامة لاتينية: يُسقط حروف العلة ويطوي المكرّر.
// «Senral» = «Sineral» = SNRL (ذي قار 2026-11-23) — المندوب ينقل الاسم من العربية بلا
// حركات، فيخطئ حروف العلة لا الساكنة. ليفنشتاين = 2 (0.71 < 0.75).
const latinSkeleton = (b) => /^[a-z]+$/.test(b) ? b.replace(/[aeiouy]/g, '').replace(/(.)\1+/g, '$1') : '';
// العائلة بالهيكل: فقط إن طابق علامةً **واحدة** في الكتالوج كله وهيكلها ≥4 حروف.
function vowelSkeletonFamily(brand, catalog) {
  const sk = latinSkeleton(brand);
  if (brand.length < 5 || sk.length < 4) return [];
  const hits = catalog.filter(c => latinSkeleton(brandWord(c.name)) === sk);
  return new Set(hits.map(c => brandWord(c.name))).size === 1 ? hits : [];
}
// [/vowel-skel]
// [1209] أسماء علمية/شائعة يكتبها المندوب بدل الاسم التجاري: [ما يُكتب، ما في الكتالوج].
const GENERIC_SYNONYMS = [
  [/\bvit(?:amin)?\.?\s*-?\s*k\s*1?\b/i, /phyt\w*men\w*d|vitamin\s*-?\s*k\b|\bvit\.?\s*k\b/i],
  // [1231] قرار صاحب المشروع 2027-01-01: «Liv-ellez»/«liv_ellez tab» = Ellezen 40000 IU.
  [/\bliv[\s_.\-]*ell?e[zs]e?\b/i, /\bellezen\b.*\b40[.,\s]?000/i],
  [/\btonix\b/i, /\btoinex\b/i], // [1216] بتصحيح المراجِع (الموصل)
];
// حرفان متجاوران مقلوبان فقط («osteron» = «osetron»، ذي قار 2026-11-23). ليفنشتاين يعدّها
// تعديلين (0.71 < 0.75) وهي خطأ كتابة واحد. ≥5 أحرف كي لا تتساوى علامات قصيرة.
function oneSwap(a, b) {
  if (a.length !== b.length || a.length < 5 || a === b) return false;
  const d = [];
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) d.push(i);
  return d.length === 2 && d[1] === d[0] + 1 && a[d[0]] === b[d[1]] && a[d[1]] === b[d[0]];
}

// جرعة مركّبة: فاتورة المذخر تكتب المكوّنين «Amoklavin-BID 400/57mg» والكتالوج
// مجموعهما «AMOKLAVIN BID 457MG SYRUP» (أموكسيسيلين 400 + كلافولانات 57) — أو
// العكس — فيرى حارس الجرعة 400 ≠ 457. ما بعد «/» حجماً («200mg/5ml») تركيز لا مكوّن.
const COMPOSITE_DOSE_RE = /(\d+(?:\.\d+)?)\s*(?:mg|mcg|g)?\s*\/\s*(\d+(?:\.\d+)?)(?![\d.])(?!\s*ml)/gi;
function compositeDoseSums(s) {
  const out = new Set();
  for (const m of String(s ?? '').matchAll(COMPOSITE_DOSE_RE)) {
    const sum = Number(m[1]) + Number(m[2]);
    out.add(Math.floor(sum)); out.add(Math.round(sum)); // 250/62.5 = 312
    out.add(Math.round(sum * 1000) / 1000); // «Amoklavin 642.9mg Es» = «600/42.9» (ذي قار 2026-12-01)
  }
  return [...out];
}

// كلمات شكل صيدلاني مترادفة: «قطرة/drops» في الطلبية = «DAMLA/ORAL» في الكتالوج.
const FORM_SYNONYMS = [
  ['drop', 'drops', 'damla', 'oral', 'قطره', 'قطرة', 'نقط'],
  ['amp', 'ampoule', 'inj', 'injection', 'امبول', 'ابره', 'إبرة'],
  ['cap', 'caps', 'capsule', 'kapsul', 'كبسول'],
  ['tab', 'tabs', 'tablet', 'حب', 'حبوب'],
  ['sus', 'susp', 'suspension', 'syr', 'syrup', 'شراب', 'معلق'],
  ['gel', 'jel', 'جل'],
  ['cream', 'crem', 'كريم'],
  ['supp', 'suppository', 'تحاميل', 'تحميله'],
];
const formOf = (s) => {
  const words = normalizeItemKey(s).split(/[^a-z؀-ۿ]+/);
  return FORM_SYNONYMS.findIndex(g => words.some(w => g.includes(w)));
};

/**
 * بديل حين لم يُطابَق الاسم بأي شكل (2026-10-19). المندوبون:
 *  • يختصرون الجرعة بالآلاف: «Devit 50» = «DEVIT 3 50.000IU»، و5 = 5000، و300 = 300.000.
 *  • يخطئون إملائياً قليلاً في العلامة: «Divit»، «Devet».
 * حارس الجرعة في areSimilar يرى 50 ≠ 50000 فلا يقترح شيئاً. هنا نحصر الكتالوج في
 * **عائلة العلامة** (أول كلمة متطابقة أو قريبة إملائياً)، ونُسقط الأرقام المشتركة بين
 * كل أفراد العائلة («3» في «DEVIT 3» جزء من الاسم لا جرعة)، ثم نربط **فقط** إن
 * انفرد صنف واحد بجرعة = الرقم المكتوب أو ألف ضعفه (أو بشكل صيدلاني إن لم تُكتب جرعة).
 * أكثر من صنف = اقتراحات بلا ربط — إسناد مبيع لجرعة خاطئة أسوأ من خانة فارغة.
 * نقي — exported للاختبار.
 */
export function brandDoseFallback(name, catalog) {
  if (!Array.isArray(catalog)) return null;
  catalog = catalog.filter(c => !differentAdrenaline(name, c.name)); // [1216]
  const brand = brandWord(name);
  // [1214] «Vitamin k1 / 10mg / Haver» (ذي قار) = Phytmenodine K1 10mg: المرادف العلمي أولاً — وإلا
  // عائلة «Vitamin» (Vitamin C…) تسبقه فلا تطابق الجرعة ولا يُربط.
  const syn0 = GENERIC_SYNONYMS.find(([inName]) => inName.test(name));
  const synFamily = syn0 ? catalog.filter(c => syn0[1].test(c.name)) : [];
  let family = synFamily.length ? synFamily : brand.length < 4 ? [] : catalog.filter(c => {
    const b = brandWord(c.name);
    return b === brand || (b.length >= 4 && similarity(b, brand) >= 0.75) || oneSwap(b, brand);
  });
  // [1228] «Gyno Ellez» = gynoelleze: العلامة كُتبت كلمتين. الكلمة الأولى القصيرة وحدها لا تغلبها («Gyno Pevaryl»).
  if (!family.length || (!synFamily.length && brand.length < 8)) {
    const lb = longBrandMatch(name, catalog.map(c => brandWord(c.name)));
    if (lb) family = catalog.filter(c => brandWord(c.name) === lb);
  }
  // [vowel-skel] Senral ← Sineral — فقط إن كُتبت جرعة: الجرعة تؤكّد الصنف أدناه.
  // [1208] «Glutathione» = «GLUTHION 600mg» (الديوانية 2026-12-08): هيكل ≥5 حروف (GLTHN) يكفي بلا جرعة —
  // ما زال يشترط علامة واحدة في الكتالوج كله، وأكثر من صنف لها = اقتراحات بلا ربط.
  // [1214] «Ostern» = Osetron (الحلة): هيكل 4 حروف (STRN) بلا جرعة يكفي إن كانت العلامة ≥6 أحرف.
  if (!family.length && (doseNumbers(name).length || latinSkeleton(brand).length >= 5 || brand.length >= 6)) family = vowelSkeletonFamily(brand, catalog);
  // [1209] الاسم العلمي بدل التجاري: «Vit k adult» = «Phytmenodine K1 2mg» (النجف 2026-12-09).
  if (!family.length) {
    const syn = GENERIC_SYNONYMS.find(([inName]) => inName.test(name));
    if (syn) family = catalog.filter(c => syn[1].test(c.name));
  }
  // اسم عربي والكتالوج لاتيني («ديتركس iv» ← DAYTRIX، كروب ميسان 2026-11-21): هيكل
  // الحروف الساكنة. يُربط فقط إن طابق علامةً لاتينية **واحدة** تماماً — علامتان بنفس
  // الهيكل، أو فرق حرف، = اقتراحات بلا ربط.
  if (!family.length) {
    const arBrand = arabicBrandWord(name);
    if (!arBrand) return null;
    let { exact, brands, near } = crossScriptFamily(arBrand, catalog, brandWord);
    // [1206] «فومي بريك» = Vomibreak (ميسان): العلامة اللاتينية كلمة واحدة كُتبت بالعربي كلمتين.
    if (!exact.length) {
      const ar = String(name).replace(/[^؀-ۿ\s]/g, ' ').trim().split(/\s+/).filter(w => w.length >= 2);
      if (ar.length >= 2) {
        const joined = crossScriptFamily(`${ar[0]}${ar[1]}`, catalog, brandWord);
        if (joined.exact.length) ({ exact, brands, near } = joined);
      }
    }
    // هيكل من 3 حروف («ازثروا شراب» ZTR = AZITRO، كروب ميسان 2026-11-23): يُقبل فقط إن
    // كُتب الشكل الصيدلاني، وطابق الهيكلُ علامةً لاتينية واحدة في الكتالوج كله، وبقي
    // منها صنف بنفس الشكل. العائلة = أصناف ذلك الشكل وحدها.
    // أو كُتبت جرعة («5 ديفيت 50,000» DFT = DEVIT، كروب ميسان 2026-11-23): العائلة = أصناف
    // العلامة كلها، والجرعة تحسم أدناه — لا ربط إلا إن انفرد بها صنف واحد.
    const f0 = formOf(name);
    const hasDose = doseNumbers(name).length > 0;
    if (!exact.length && !near.length && (f0 >= 0 || hasDose)) {
      const short = crossScriptFamily(arBrand, catalog, brandWord, { minLen: 3 });
      const pool = f0 >= 0 ? short.exact.filter(c => formOf(c.name) === f0) : short.exact;
      if (short.brands.size === 1 && pool.length) { exact = pool; brands = short.brands; }
    }
    const sug = (list, sim) => list.slice(0, 8).map(c => ({ id: c.id, name: c.name, sim }));
    if (!exact.length) {
      return near.length
        ? { canonicalItem: null, confidence: 'medium', suggestions: sug(near, 0.4), candidates: [], family: [], via: 'arabic-near' }
        : null;
    }
    if (brands.size > 1) {
      return { canonicalItem: null, confidence: 'medium', suggestions: sug(exact, 0.5), candidates: exact, family: exact, via: 'arabic' };
    }
    family = exact;
  }
  const suggestions = family.map(c => ({ id: c.id, name: c.name, sim: 0.5 }));

  // رقم يحمله **كل** أفراد العائلة جزءٌ من اسم العلامة («DEVIT 3»، «DEVIT-3») — لا جرعة.
  const famNums = family.map(c => new Set(doseNumbers(c.name)));
  const shared = family.length > 1
    ? new Set([...famNums[0]].filter(n => famNums.every(s => s.has(n))))
    : new Set();
  const dosesOf = (s) => doseNumbers(s).filter(n => !shared.has(n));

  const q = dosesOf(name)[0];
  const qSums = compositeDoseSums(name); // «400/57» ⇒ 457
  const doseHit = (c) => dosesOf(c.name).some(n => n === q || n === q * 1000 || truncatedDose(n, q) || qSums.includes(n))
    || compositeDoseSums(c.name).includes(q); // «457» ⇒ «400/57MG SUSP»
  let hits = q != null ? family.filter(doseHit) : family;
  // [1210] «Amoklavin 626» (البصرة): خطأ رقم واحد في جرعة ≥100 = 625 — فقط إن لم تطابق أيّ جرعة تماماً.
  if (q != null && !hits.length && q >= 100) hits = family.filter(c => dosesOf(c.name).some(n => Math.abs(n - q) === 1));
  // [1210] «Losapres 50/12.5»، «Losapres 50/1.5» (السماوة): جرعة مركّبة «N/M» = الصنف المركّب
  // («LOSAPRES PLUS 50/12,5 MG») لا المفرد «LOSAPRES 50MG» — والجرعة الثانية المكتوبة خطأً لا تمنعه.
  if (hits.length !== 1 && /\d\s*\/\s*\d/.test(name)) {
    // لا تطابق (الجرعة الثانية خطأ «1.5») ⇒ المركّب من العائلة كلها، ويُربط فقط إن انفرد.
    const combo = (hits.length ? hits : family).filter(c => /\d\s*\/\s*\d/.test(c.name));
    if (combo.length) {
      const all = dosesOf(name);
      const exact = combo.filter(c => all.every(d => dosesOf(c.name).some(n => n === d || truncatedDose(n, d))));
      hits = exact.length ? exact : combo;
    }
  }
  // الشكل الصيدلاني («Azitro sus» ← «AZITRO Susp 200mg/5ml» لا «Azitro 500mg Tab»)
  // يحسم ما بقي ملتبساً بعد الجرعة.
  const f = formOf(name);
  if (hits.length > 1 && f >= 0) hits = hits.filter(c => formOf(c.name) === f);
  // طريقة الإعطاء المكتوبة («Daytrix iv»/«ديتركس iv») تُسقط ما يحمل طريقة أخرى (IM).
  // ما لا يحمل طريقة إعطاء يبقى — قد يكون أياً منهما.
  const nameKey = normalizeItemKey(name);
  if (routesOf(nameKey).size) hits = hits.filter(c => !hasDifferentRoutes(nameKey, normalizeItemKey(c.name)));
  // عدد العبوة المكتوب («Amikavir 5 amp») يحسم بين أحجام نفس الجرعة — فقط إن طابق أحدها.
  const packs = packCounts(name);
  if (hits.length > 1 && packs.length) {
    const byPack = hits.filter(c => packCounts(c.name).some(n => packs.includes(n)));
    if (byPack.length) hits = byPack;
  }
  if (hits.length === 1) return { canonicalItem: hits[0], confidence: 'high', suggestions, via: 'brand-dose' };
  // ملتبس: candidates = ما طابق الجرعة (قد يكون أحجام نفس الصنف)، family = العلامة كلها —
  // لا ربط بأيّهما، لكن قد يتّفقان على شركة أو مالك (linkRowsFromOfficeCatalog).
  return { canonicalItem: null, confidence: 'medium', suggestions, candidates: hits, family };
}

/**
 * يطابق اسم كل صنف بكتالوج المستخدم، ويملأ الشركة وسعر الوحدة من بطاقة الايتم.
 *
 * يُطبَّق على **الصفوف غير المحفوظة** قبل دخولها الطابور، فكل ما يكتبه هنا يبقى
 * قابلاً لتعديل المراجِع في الشبكة — لا حفظ ولا إنشاء ايتم جديد في أي حال.
 *
 * الربط التلقائي يقتصر على ثقة alias/exact/high (نفس سلّم itemResolver): المتشابه
 * الملتبس (medium) يُترك كما كُتب وتُرفَق مرشّحاته في `_itemMatch` ليسأل عنه مسار
 * check-names عند الحفظ — لا نحسم اللبس صامتين فنُسند مبيعات لايتم خاطئ.
 *
 * السعر: «سعر المذخر» (Item.warehousePrice) أولاً ثم «سعر المكتب» (Item.price)
 * بديلاً. ولا يُكتب فوق سعر ذكره المرسِل في نصّ الطلبية.
 */
export async function enrichRowsFromCatalog(rows, userId, { linkOnly = false } = {}) {
  if (!Array.isArray(rows) || rows.length === 0 || !userId) return rows;

  let ctx = null;
  try {
    ctx = await buildItemContext(userId);
  } catch (e) {
    console.error('[orders] تعذّر تحميل كتالوج الايتمات:', e?.message);
    return rows; // المطابقة تحسين لا شرط — فشلها لا يُسقط الطلبية
  }
  if (!ctx || !ctx.catalog?.length) return rows;

  const names = [...new Set(rows.map(r => String(r.item ?? '').trim()).filter(Boolean))];
  const resolved = new Map();
  for (const name of names) {
    try {
      let r = await resolveItemName(name, ctx);
      // لا مطابقة → البديل كاملاً (حتى اقتراحاته). لبس (medium) → البديل يُقبل فقط إن حسم.
      if (r.confidence === 'none') r = brandDoseFallback(name, ctx.catalog) || r;
      else if (r.confidence === 'medium') {
        const fb = brandDoseFallback(name, ctx.catalog);
        if (fb?.confidence === 'high') r = fb;
      }
      resolved.set(name, r);
    } catch { /* يبقى كما كُتب */ }
  }

  const ids = [...new Set([...resolved.values()].map(r => r?.canonicalItem?.id).filter(Boolean))];
  const details = ids.length
    ? await prisma.item.findMany({
        where:  { id: { in: ids } },
        select: {
          id: true, name: true, price: true, warehousePrice: true,
          scientificCompanyId: true,
          company:           { select: { name: true } },
          scientificCompany: { select: { name: true } },
        },
      })
    : [];
  const byId = new Map(details.map(d => [d.id, d]));

  for (const row of rows) {
    const key = String(row.item ?? '').trim();
    const r = resolved.get(key);
    if (!r) continue;
    // ما قرأه المحلّل قبل توحيده مع الكتالوج — تصحيح المراجِع يُتعلَّم منه (orderLearning.js)
    if (row._readItem == null) row._readItem = key;

    row._itemMatch = { confidence: r.confidence, suggestions: (r.suggestions || []).slice(0, 5) };
    const autoLink = r.confidence === 'alias' || r.confidence === 'exact' || r.confidence === 'high';
    if (!autoLink || !r.canonicalItem) continue;

    row._itemId = r.canonicalItem.id;
    const d = byId.get(r.canonicalItem.id);
    // linkOnly (رفع صورة يدوياً): نربط المعرّف والشركة العلمية فقط لتخمين المندوب
    // ولا نمسّ ما قُرئ من الفاتورة — توحيد الاسم يتمّ بفحص الأسماء عند الحفظ،
    // وسعر الكتالوج قد يملأ سطراً بلا سعر في الفاتورة (سطر بونص) خطأً.
    if (linkOnly) {
      if (d) {
        row._scientificCompanyId = d.scientificCompanyId ?? null;
        if (!String(row.company ?? '').trim()) row.company = d.scientificCompany?.name || d.company?.name || null;
      }
      continue;
    }

    row.item    = r.canonicalItem.name; // توحيد الاسم مع الكتالوج
    if (!d) continue;
    // **الشركة العلمية أولاً** — وهي ما تعرضه صفحة «الايتمات» بالماستر أدمن
    // (تُجمَّع الايتمات تحت ScientificCompany)، وهي أيضاً ما تشير إليه
    // UserCompanyAssignment.companyId. حقل Company منفصل وقد يختلف للايتم نفسه
    // («Moreserc 16 mg»: Company = HEJHEZ بينما ScientificCompany = HELPA) —
    // فتفضيله كان يعرض اسماً لا يراه المستخدم في أي مكان آخر بالتطبيق.
    row.company = d.scientificCompany?.name || d.company?.name || row.company || null;
    row._scientificCompanyId = d.scientificCompanyId ?? null;

    // سعر المذخر أولاً (طلب صريح من صاحب المشروع) ثم سعر المكتب بديلاً — ملء
    // الخانة بسعر المكتب أفضل من تركها فارغة، وسعر المذخر مملوء في ايتم واحد
    // فقط من 153 حتى الآن. المراجِع يصحّح أي سعر قبل الحفظ على أي حال.
    const catalogPrice = d.warehousePrice ?? d.price ?? null;
    if (row.unitPrice == null && catalogPrice != null) row.unitPrice = catalogPrice;
    if (row.total == null && row.quantity != null && row.unitPrice != null) {
      row.total = Number(row.quantity) * Number(row.unitPrice);
    }
  }
  return rows;
}

// ─── تخمين المندوب العلمي صاحب الطلبية ──────────────────────────────────────

/** العلامة التجارية للصنف = أول كلمة حرفية من مفتاحه («amoklavin bid 1000mg» ← «amoklavin»). */
function itemBrand(itemKey) {
  const m = String(itemKey || '').match(/[a-z؀-ۿ]{4,}/);
  return m ? m[0] : '';
}

/** «حسين قحطان» ≡ «حسين قحطان العبيدي» — أسماء ميركاتو أطول أحياناً من أسماء الحسابات. */
function sameRepKey(a, b) {
  if (!a || !b) return false;
  return a === b || a.startsWith(b + ' ') || b.startsWith(a + ' ');
}

/**
 * يخمّن المندوب العلمي الذي تخصّه الطلبية من ثلاثة أدلة متقاطعة:
 * الشركة العلمية للصنف + منطقة الصيدلية + تعيين الصنف نفسه للمندوب.
 *
 * التخمين **لا يُحسم إلا حين يبقى مرشّح واحد**؛ وجود أكثر من مرشّح يترك الحقل
 * فارغاً مع قائمة المرشّحين في `_repCandidates` ليختار المراجِع — إسناد طلبية
 * لمندوب خاطئ أسوأ من خانة فارغة، وهو خطأ لا يظهر إلا بعد شهور في التقارير.
 *
 * النطاق: مندوبو **نفس المكتب العلمي** للحساب المربوط بالكروب فقط.
 * province = محافظة الكروب المعروفة (group-province.js): مندوبوها وحدهم (boundRowScope).
 */
export async function attachScientificRepGuess(rows, actingUser, { province = null } = {}) {
  if (!Array.isArray(rows) || rows.length === 0 || !actingUser) return rows;

  const areaNames = [...new Set(rows.map(r => r.area).filter(Boolean).map(normalizeAreaName).filter(Boolean))];
  const hasItemEvidence = rows.some(r => r._itemId || String(r.company ?? '').trim());
  if (!hasItemEvidence && areaNames.length === 0 && !province) return rows;
  const needPlaces = areaNames.length > 0 || Boolean(province);

  try {
    const officeWhere = actingUser.officeId ? { officeId: actingUser.officeId } : { id: actingUser.id };
    const [repUsers, areas, aliases, repRecords, provinceAssignments, sciCompanies, nonRepUsers, provinces, userProvinces] = await Promise.all([
      prisma.user.findMany({
        where: { role: 'scientific_rep', isActive: true, ...officeWhere },
        select: {
          id: true, username: true, displayName: true, linkedRepId: true,
          linkedRep:          { select: { repKind: true } },
          areaAssignments:    { select: { areaId: true } },
          companyAssignments: { select: { companyId: true, isPrimary: true } },
          managersOfUser:     { select: { managerId: true } },
          itemAssignments:    { select: { itemId: true } },
        },
      }),
      needPlaces ? prisma.area.findMany({ select: { id: true, name: true, provinceId: true } }) : Promise.resolve([]),
      // ذاكرة الدمج («دورة جمعه» ← «الدورة») — القراءة من الصورة كثيراً ما تكون
      // الاسم القديم أو المركَّب لا القانوني.
      areaNames.length ? prisma.areaAlias.findMany({ select: { fromKey: true, areaId: true } }) : Promise.resolve([]),
      // سجلّ المندوب العلمي الذي يملكه المدير يحمل التعيين الفعلي غالباً
      // (المناطق + الايتمات + الشركات) لا حساب المندوب نفسه. كان يُقرأ منه
      // المناطق فقط، فمندوبان يغطّيان «البياع» بشركتين مختلفتين يبقيان مرشّحَين
      // معاً وتبقى الخانة فارغة.
      prisma.scientificRepresentative.findMany({
        where: { isActive: true, user: officeWhere },
        select: {
          id: true, name: true, repKind: true,
          areas:       { select: { areaId: true } },
          items:       { select: { itemId: true } },
          companies:   { select: { company: { select: { name: true } } } },
          linkedUsers: { select: { id: true, role: true } },
        },
      }),
      // فرق المحافظات: مندوب × شركة × ايتمات بلا تقاطع داخل الفريق — أقوى دليل
      // على صاحب الصنف.
      actingUser.officeId
        ? prisma.provinceRepAssignment.findMany({
            where: { isActive: true, team: { officeId: actingUser.officeId, isActive: true } },
            select: { repUserId: true, companyId: true, allItems: true, items: { select: { itemId: true } }, team: { select: { provinceId: true } } },
          })
        : Promise.resolve([]),
      actingUser.officeId
        ? prisma.scientificCompany.findMany({ where: { officeId: actingUser.officeId }, select: { id: true, name: true, isActive: true } })
        : Promise.resolve([]),
      // مدراء ومكاتب: لا يُقترحون مندوبين ولو حملوا سجلّ مندوب بمناطق.
      prisma.user.findMany({
        where: { ...officeWhere, role: { notIn: [...REP_ROLES] } },
        select: { username: true, displayName: true },
      }),
      needPlaces ? prisma.province.findMany({ select: { id: true, name: true, aliases: true } }) : Promise.resolve([]),
      // تعيين محافظة = كل مناطقها (areaScope.js)؛ مندوبو المحافظات بلا صفوف مناطق غالباً.
      prisma.userProvinceAssignment.findMany({
        where: { user: { role: 'scientific_rep', isActive: true, ...officeWhere } },
        select: { userId: true, provinceId: true },
      }),
    ]);
    // المسوقون (فارمسي لاين / مسوقو المحافظات، repKind='pharmacy') حساباتهم scientific_rep
    // لكنهم ليسوا مندوبين علميين (قاعدة ثابتة: لا ربط بينهما). مسوق المحافظة يُنسَخ له كل
    // ايتمات مديره ويُسنَد للمحافظة، فكان «يحمل» كل صنف فيها: كربلاء 2026-11-24 «Msfungin
    // Vial» معيَّن لياسر سالم وحده بين العلميين، لكن المسوقَين محمد سامي وحسن هاشم حملاه
    // أيضاً فتعادل الثلاثة وذهبت الخانة للتيم ليدر حيدر علي.
    const reps = repUsers.filter(r => !isPharmacyRep(r.linkedRep));
    const sciRecords = repRecords.filter(rec => !isPharmacyRep(rec));
    if (!reps.length && !sciRecords.length) return rows;

    // مندوب يشارك مديراً نفس الاسم يبقى مندوباً.
    const repNameKeys = new Set(reps.map(r => repCoreKey(r.displayName?.trim() || r.username)));
    const nonRepNameKeys = new Set(
      nonRepUsers.flatMap(u => [u.displayName, u.username])
        .filter(Boolean).map(repCoreKey).filter(k => k && !repNameKeys.has(k)),
    );
    // مسوق خمّنه تخمين سابق (قبل الإصلاح) يُمسح من الطلبية المعلَّقة عند فتحها.
    const marketerNameKeys = new Set([
      ...repUsers.filter(r => isPharmacyRep(r.linkedRep)).map(r => r.displayName?.trim() || r.username),
      ...repRecords.filter(rec => isPharmacyRep(rec)).map(rec => rec.name),
    ].filter(Boolean).map(repCoreKey).filter(k => k && !repNameKeys.has(k)));

    // اسم المنطقة قد يتكرّر كصفوف Area متعدّدة (المنطقة لكل حساب لا عالمية —
    // راجع ذاكرة project_pharma_area_account_scoping)، فنجمع كل المعرّفات.
    const areaIdsByName = new Map();
    const addAreaKey = (k, id) => {
      if (!k) return;
      if (!areaIdsByName.has(k)) areaIdsByName.set(k, new Set());
      areaIdsByName.get(k).add(id);
    };
    const areaNameById = new Map(areas.map(a => [a.id, a.name]));
    for (const a of areas) addAreaKey(normalizeAreaName(a.name), a.id);
    // الـalias يشير لصفّ واحد؛ نضمّ معه كل صفوف نفس الاسم القانوني.
    for (const al of aliases) {
      const canon = areaNameById.get(al.areaId);
      const ids = (canon && areaIdsByName.get(normalizeAreaName(canon))) || new Set([al.areaId]);
      for (const id of ids) addAreaKey(al.fromKey, id);
    }

    // الشركة العلمية بالاسم — للصفوف التي لم يُربط صنفها بالكتالوج (فلا
    // _scientificCompanyId) لكن الشركة مقروءة («DEVA»)، ولتحويل شركات سجلّ
    // المندوب (نموذج Company) إلى ScientificCompany.
    const sciCompanyByKey = new Map(sciCompanies.map(c => [normalizeItemKey(c.name), c.id]));
    const sciCompanyIdOf = (name) => {
      const k = normalizeItemKey(name ?? '');
      return k ? (sciCompanyByKey.get(k) ?? null) : null;
    };

    const newCandidate = (id, name) => ({
      id, name,
      areas: new Set(), provinces: new Set(), companies: new Set(), items: new Set(),
      // ايتمات/شركات «مُسنَدة صراحةً» (فريق محافظة / سجلّ المندوب) — تختلف عن
      // UserItemAssignment العامة التي قد تكون فارغة بمعنى «الكل».
      ownedItems: new Set(), ownedCompanies: new Set(), allItemCompanies: new Set(),
    });
    const index = reps.map(r => {
      const c = newCandidate(r.id, r.displayName?.trim() || r.username);
      r.areaAssignments.forEach(a => c.areas.add(a.areaId));
      r.companyAssignments.forEach(x => c.companies.add(x.companyId));
      r.itemAssignments.forEach(i => c.items.add(i.itemId));
      return c;
    });

    // دمج سجلّات المندوبين: المرتبط بحساب يُضاف لذلك الحساب، وغير المرتبط يصير
    // مرشّحاً باسمه (الخانة نصّ حرّ تُطابَق بالاسم عند الحفظ). نفس الاسم عند أكثر
    // من مدير = مندوب واحد، فيُجمَع بالاسم الجوهري.
    const byUserId = new Map(index.map(c => [c.id, c]));
    const byLinkedRep = new Map(reps.filter(r => r.linkedRepId).map(r => [r.linkedRepId, byUserId.get(r.id)]));
    const byName = new Map(index.map(c => [repCoreKey(c.name), c]));
    for (const rec of sciRecords) {
      let target = byLinkedRep.get(rec.id)
        ?? rec.linkedUsers.map(u => byUserId.get(u.id)).find(Boolean);
      if (!target && isManagementRepRecord(rec.linkedUsers.map(u => u.role), repCoreKey(rec.name), nonRepNameKeys)) continue;
      target ??= byName.get(repCoreKey(rec.name));
      if (!target) {
        if (!rec.areas.length || !repCoreKey(rec.name)) continue;
        target = newCandidate(-rec.id, rec.name.trim());
        index.push(target);
        byName.set(repCoreKey(rec.name), target);
      }
      for (const a of rec.areas) target.areas.add(a.areaId);
      for (const i of rec.items) target.ownedItems.add(i.itemId);
      for (const c of rec.companies) {
        const sid = sciCompanyIdOf(c.company?.name);
        if (sid != null) target.ownedCompanies.add(sid);
      }
    }
    for (const pa of provinceAssignments) {
      const target = byUserId.get(pa.repUserId);
      if (!target) continue;
      target.ownedCompanies.add(pa.companyId);
      if (pa.allItems) target.allItemCompanies.add(pa.companyId);
      for (const i of pa.items) target.ownedItems.add(i.itemId);
      if (pa.team?.provinceId != null) target.provinces.add(pa.team.provinceId);
    }
    for (const up of userProvinces) byUserId.get(up.userId)?.provinces.add(up.provinceId);

    // المحافظة تشمل كل مناطقها: منطقة مطابقة داخلها يغطّيها مندوب المحافظة أيضاً.
    const provinceByKey = provinceIdByNameKey(provinces, normalizeAreaName);
    const areaIdsByProvince = new Map();
    // صفّ Area بلا محافظة (المناطق لكل حساب) يُنسب لها بالاسم: اسمه اسم/بديل محافظة
    // («ناصريه» ← ذي قار)، أو سمِيُّه المربوط بمحافظة واحدة. ذي قار 2026-11-23: منطقة
    // «زين العابدين» صفّ بلا محافظة، فلم يغطِّ طلبية «ذي قار» وبقيت الخانة فارغة.
    const provinceOfAreaRow = areaProvinceResolver(areas, provinceByKey, normalizeAreaName);
    const areaById = new Map(areas.map(a => [a.id, a])); // [1223]
    for (const a of areas) {
      const pid = provinceOfAreaRow(a);
      if (pid == null) continue;
      if (!areaIdsByProvince.has(pid)) areaIdsByProvince.set(pid, []);
      areaIdsByProvince.get(pid).push(a.id);
    }
    // [1211b] المناطق المعيَّنة صراحةً قبل توسيعها بالمحافظة — لحسم صاحبَين للصنف (أدناه).
    for (const c of index) c.ownAreas = new Set(c.areas);
    // محافظات المندوب المسجّلة فعلاً (تعيين/فريق/منطقة مربوطة بمحافظة) — بلا الاستنتاج من الأسماء.
    if (province) for (const c of index) {
      c.home = new Set([...c.provinces, ...[...c.ownAreas].map(id => areaById.get(id)?.provinceId).filter(id => id != null)]);
    }
    for (const c of index) {
      for (const pid of c.provinces) for (const id of areaIdsByProvince.get(pid) || []) c.areas.add(id);
    }

    // ── أسماء ايتمات المندوبين: مطابقة بالاسم والعلامة التجارية ──
    // الصنف كثيراً ما لا يُربط بمعرّف كتالوج (كتالوج المستخدم الرافع ضيّق، أو
    // الشكل الصيدلاني غير مسجّل: «AMOKLAVIN -BID 457MG SYRUP» والمسجّل أقراص)،
    // فيسقط دليل الصنف كلياً ويبقى مرشّحان يغطّيان المنطقة. اسم الصنف وعلامته
    // التجارية («amoklavin») يكفيان لمعرفة من يحمل هذا الدواء.
    const allItemIds = new Set();
    for (const c of index) { c.items.forEach(i => allItemIds.add(i)); c.ownedItems.forEach(i => allItemIds.add(i)); }
    // اسم الصنف القانوني لصفوف الطلبية: في مسار الرفع اليدوي يبقى الاسم كما قُرئ.
    for (const r of rows) if (r._itemId) allItemIds.add(r._itemId);
    const itemNames = allItemIds.size
      ? await prisma.item.findMany({ where: { id: { in: [...allItemIds] } }, select: { id: true, name: true } })
      : [];
    const itemKeyById = new Map(itemNames.map(i => [i.id, normalizeItemKey(i.name)]));
    for (const c of index) {
      c.explicitItems = c.ownedItems.size > 0 ? c.ownedItems : c.items;
      c.heldKeys = new Set();
      for (const id of [...c.items, ...c.ownedItems]) {
        const k = itemKeyById.get(id);
        if (k) c.heldKeys.add(k);
      }
      c.itemKeys = new Set(); c.brands = new Set();
      for (const id of c.explicitItems) {
        const k = itemKeyById.get(id);
        if (!k) continue;
        c.itemKeys.add(k);
        const b = itemBrand(k);
        if (b) c.brands.add(b);
      }
    }

    // ربط الصنف بكتالوج **المكتب كله** حين لم يُربط بكتالوج المستخدم الرافع.
    const officeItemIdByName = new Map();
    const unlinked = [...new Set(rows.filter(r => !r._itemId && String(r.item ?? '').trim()).map(r => String(r.item).trim()))];
    if (unlinked.length && sciCompanies.length) {
      try {
        const officeCtx = await loadCompanyContext(sciCompanies.map(c => c.id));
        if (officeCtx.catalog.length) {
          for (const name of unlinked) {
            const r = resolveItemNameSync(name, officeCtx);
            if (r?.canonicalItem && (r.confidence === 'alias' || r.confidence === 'exact' || r.confidence === 'high')) {
              officeItemIdByName.set(name, r.canonicalItem.id);
              if (!itemKeyById.has(r.canonicalItem.id)) itemKeyById.set(r.canonicalItem.id, normalizeItemKey(r.canonicalItem.name));
            }
          }
        }
      } catch (e) { console.error('[orders] office item link failed:', e?.message); }
    }

    // تضييق متتالٍ: كل دليل يُطبَّق فقط إن أبقى مرشّحاً واحداً على الأقل — دليل
    // غائب أو ناقص لا يُفرغ القائمة.
    const narrow = (list, pred) => { const out = list.filter(pred); return out.length ? out : list; };

    const ctxByRow = new Map();
    for (const row of rows) {
      const itemId = row._itemId ?? officeItemIdByName.get(String(row.item ?? '').trim()) ?? null;
      const sciId = row._scientificCompanyId ?? sciCompanyIdOf(row.company);
      const areaKey = row.area ? normalizeAreaName(row.area) : '';
      // [1223] «ميسان» (كروب ميسان) طابقت منطقة «حي ميسان» في النجف بعد حذف «حي» — فاقتُرح مندوبو النجف.
      // اسم المحافظة يغلب منطقةً في محافظة **أخرى**، إلا منطقة بالاسم نفسه حرفياً في طلبية ليست من الكروب
      // («القادسية» حيّ في الكرخ).
      let rowAreaIds = areaKey ? (areaIdsByName.get(areaKey) ?? new Set()) : new Set();
      const namedProv = areaKey ? provinceByKey.get(areaKey) : null;
      if (namedProv != null && rowAreaIds.size) {
        const rawKey = normalizeArabic(String(row.area ?? '')).replace(/\s+/g, ' ').trim();
        const keep = [...rowAreaIds].filter(id => {
          const a = areaById.get(id);
          if (!a) return false;
          if (provinceOfAreaRow(a) === namedProv) return true;
          return row._areaSource !== 'group' && normalizeArabic(a.name).replace(/\s+/g, ' ').trim() === rawKey;
        });
        if (keep.length < rowAreaIds.size) rowAreaIds = new Set(keep);
      }
      const bound = province ? boundRowScope({
        provinceId: province.id, soft: province.name === BAGHDAD,
        areaIds: areaKey ? (areaIdsByName.get(areaKey) ?? new Set()) : new Set(), namedProvinceId: namedProv ?? null,
        provinceOfArea: id => (areaById.has(id) ? provinceOfAreaRow(areaById.get(id)) : null),
        provinceAreaIds: areaIdsByProvince.get(province.id), candidates: index,
      }) : null;
      const coverage = bound ? bound.coverage : rowCoverage({
        areaIds: rowAreaIds,
        areaKey, provinceByKey, areaIdsByProvince,
      });
      const { areaIds } = coverage;
      const itemKey = normalizeItemKey(row.item ?? '');
      const brand = itemBrand(itemKey);

      let candidates = index;
      // المنطقة أقوى دليل — تُطبَّق أولاً حين نعرفها فعلاً، وبصرامة: مندوب لا
      // يغطّي المنطقة لا يُقترح لها ولو طابقت شركته.
      if (bound) {
        candidates = bound.pool;
      } else if (areaIds.size > 0 || coverage.provinceId != null) {
        candidates = candidates.filter(c => candidateCoversRow(c, coverage));
      }
      // مندوبو المنطقة قبل تضييق الصنف — لشرح سبب الرجوع للتيم ليدر (_repNote أدناه).
      const areaPool = candidates;
      const ownKey = (itemId && itemKeyById.get(itemId)) || itemKey;
      // من عُيِّن له الصنف هو صاحبه، والشركة لا تحسم بينهم. الأدلة التالية لمن لم يُعيَّن
      // الصنف لأحد في هذا النطاق فقط.
      const holders = candidates.filter(c => candidateHoldsItem(c, { itemId, itemKey: ownKey }));
      if (holders.length) {
        candidates = holders;
      } else {
        if (sciId != null) candidates = narrow(candidates, c => c.companies.has(sciId) || c.ownedCompanies.has(sciId));
        // من له قائمة ايتمات صريحة لا تضمّ هذا الصنف ليس صاحبه.
        if (itemId) {
          candidates = narrow(candidates, c => c.explicitItems.size === 0 || c.explicitItems.has(itemId));
        }
        // العلامة التجارية: من قائمته الصريحة لا تحمل «amoklavin» بأي شكل ليس صاحبه.
        if (brand) {
          candidates = narrow(candidates, c => c.explicitItems.size === 0 || c.brands.has(brand));
          candidates = narrow(candidates, c => c.brands.has(brand));
        }
      }
      // narrow أعلاه يُبقي القائمة حين لا يطابق أحد، فمن كان وحده في المنطقة كان يُحسم
      // ولو لم يُعيَّن له الصنف. هنا نفي صريح: خانة فارغة أهون من مندوب خاطئ.
      const ownership = { itemId, itemKey: ownKey, brand: itemBrand(ownKey), sciId };
      candidates = candidates.filter(c => candidateOwnsItem(c, ownership));

      // احتياط «التيم ليدر»/تخمين المنطقة المخزَّن ملءُ خانة لا اختيار — يُعاد التخمين كل مرة.
      // التيم ليدر ليس في index (مندوبون علميون فقط) ففحص الأهلية أدناه لا ينفيه أبداً، فبقي
      // القائد ولو رُبط الصنف بعدها بصاحبه (ذي قار 2026-11-23: Osteron ← زين العابدين).
      if (row.scientificRep && row._repSource !== 'sender' && (row._repPick === 'leader' || row._repPick === 'area')) {
        row.scientificRep = null; delete row._repPick; delete row._repNote;
      }
      // مندوب مخزَّن من قراءة سابقة (طلبية معلَّقة): يُعاد فحصه بالقواعد نفسها. مندوب
      // المرسِل (_repSource) اختيار لا تخمين، فلا تنفيه ملكية الصنف.
      if (row.scientificRep) {
        const storedKey = repCoreKey(row.scientificRep);
        const stored = index.find(c => repCoreKey(c.name) === storedKey);
        if (nonRepNameKeys.has(storedKey)
          // مندوب خُمِّن من محافظة أخرى قبل تعيين محافظة الكروب.
          || (bound && row._repSource !== 'sender' && stored && !bound.scope.includes(stored))
          || (row._repSource !== 'sender' && !stored && marketerNameKeys.has(storedKey))
          || (row._repSource !== 'sender' && stored && (!candidateOwnsItem(stored, ownership) || (holders.length && !holders.includes(stored))))) {
          row.scientificRep = null;
        }
      }

      ctxByRow.set(row, { candidates, areaIds, provinceId: coverage.provinceId, itemKey, brand, sciId, itemEvidence: Boolean(itemId || sciId != null), areaPool, scope: bound?.scope ?? null });
    }

    // ── سجلّ ميركاتو: من باع هذا الصنف في هذه المنطقة فعلاً ──
    // في ملفات ميركاتو «اسم المندوب» هو المندوب العلمي نفسه، فهي سجلّ حيّ لمن
    // يملك (منطقة × صنف) — ويتغذّى أيضاً من كل فاتورة تُحفَظ بمندوب مختار.
    const ambiguousAreaIds = new Set();
    for (const { candidates, areaIds } of ctxByRow.values()) {
      if (candidates.length > 1) areaIds.forEach(id => ambiguousAreaIds.add(id));
    }
    let history = [];
    if (ambiguousAreaIds.size) {
      try {
        const since = new Date(Date.now() - 365 * 86_400_000);
        const groups = await prisma.sale.groupBy({
          by: ['representativeId', 'itemId', 'areaId'],
          where: {
            isHidden: false, recordType: 'sale', areaId: { in: [...ambiguousAreaIds] }, saleDate: { gte: since },
            uploadedFile: { sourceSystem: 'mercato', user: officeWhere },
          },
          _count: { _all: true },
        });
        if (groups.length) {
          const [hReps, hItems] = await Promise.all([
            prisma.medicalRepresentative.findMany({ where: { id: { in: [...new Set(groups.map(g => g.representativeId))] } }, select: { id: true, name: true } }),
            prisma.item.findMany({ where: { id: { in: [...new Set(groups.map(g => g.itemId))] } }, select: { id: true, name: true } }),
          ]);
          const repNameById = new Map(hReps.map(r => [r.id, r.name]));
          const hItemKey = new Map(hItems.map(i => [i.id, normalizeItemKey(i.name)]));
          history = groups.map(g => {
            const k = hItemKey.get(g.itemId) || '';
            return { areaId: g.areaId, repKey: repCoreKey(repNameById.get(g.representativeId) || ''), itemKey: k, brand: itemBrand(k), n: g._count._all };
          }).filter(h => h.repKey);
        }
      } catch (e) { console.error('[orders] mercato history lookup failed:', e?.message); }
    }

    // ── سجلّ الصيدلية نفسها: من يخدم هذه الصيدلية فعلاً ──
    // مندوبان يتقاسمان منطقة («البياع» معيَّنة لحسين قحطان وعبداللة عمر بنفس الايتمات
    // والشركات — مقيس 2026-10-16) يتقاسمان صيدلياتها لا ايتماتها، فلا يحسم بينهما
    // إلا من باع لهذه الصيدلية من قبل.
    const pharmKey = (p) => normalizeArabic(cleanPharmacyName(p || '')).toLowerCase();
    const pharmHistory = new Map(); // pharmKey → [{ areaId, repKey, n }]
    const ambiguousPharms = [...new Set([...ctxByRow].filter(([, c]) => c.candidates.length > 1)
      .map(([r]) => cleanPharmacyName(r.pharmacy || '').trim()).filter(p => p.length >= 3))];
    if (ambiguousPharms.length) {
      try {
        const variants = new Set();
        for (const p of ambiguousPharms) { variants.add(p); variants.add(p.replace(/ة/g, 'ه')); variants.add(p.replace(/ه(\s|$)/g, 'ة$1')); }
        const customers = await prisma.customer.findMany({
          where: { OR: [...variants].map(v => ({ name: { contains: v } })) },
          select: { id: true, name: true }, take: 500,
        });
        const wanted = new Set(ambiguousPharms.map(pharmKey));
        const custKey = new Map(customers.map(c => [c.id, pharmKey(c.name)]).filter(([, k]) => wanted.has(k)));
        if (custKey.size) {
          const groups = await prisma.sale.groupBy({
            by: ['representativeId', 'customerId', 'areaId'],
            where: { isHidden: false, recordType: 'sale', customerId: { in: [...custKey.keys()] }, uploadedFile: { sourceSystem: 'mercato', user: officeWhere } },
            _count: { _all: true },
          });
          const hReps = await prisma.medicalRepresentative.findMany({ where: { id: { in: [...new Set(groups.map(g => g.representativeId))] } }, select: { id: true, name: true } });
          const repNameById = new Map(hReps.map(r => [r.id, r.name]));
          for (const g of groups) {
            const k = custKey.get(g.customerId);
            if (!pharmHistory.has(k)) pharmHistory.set(k, []);
            pharmHistory.get(k).push({ areaId: g.areaId, repKey: repCoreKey(repNameById.get(g.representativeId) || ''), n: g._count._all });
          }
        }
      } catch (e) { console.error('[orders] pharmacy history lookup failed:', e?.message); }
    }

    // الفائز يحتاج تفوّقاً واضحاً (ضعف الوصيف) وإلا يبقى القرار للمراجِع.
    const pickWinner = (score, minScore) => {
      const ranked = [...score.entries()].sort((a, b) => b[1] - a[1]);
      return ranked.length && ranked[0][1] >= minScore && ranked[0][1] >= 2 * (ranked[1]?.[1] || 0) ? ranked[0][0] : null;
    };

    for (const [row, ctx] of ctxByRow) {
      if (ctx.candidates.length <= 1) continue;
      const hist = pharmHistory.get(pharmKey(row.pharmacy)) || [];
      const score = new Map();
      for (const h of hist) {
        if (ctx.areaIds.size && !ctx.areaIds.has(h.areaId)) continue; // نفس الاسم بمنطقة أخرى صيدلية أخرى
        const c = ctx.candidates.find(x => sameRepKey(repCoreKey(x.name), h.repKey));
        if (c) score.set(c, (score.get(c) || 0) + h.n);
      }
      const w = pickWinner(score, 1);
      if (w) { ctx.decided = w; ctx.candidates = [w, ...ctx.candidates.filter(c => c !== w)]; }
    }

    for (const [row, ctx] of ctxByRow) {
      let { candidates } = ctx;
      if (!ctx.decided && candidates.length > 1 && history.length && ctx.areaIds.size) {
        const score = new Map();
        for (const h of history) {
          if (!ctx.areaIds.has(h.areaId)) continue;
          const w = h.itemKey && h.itemKey === ctx.itemKey ? 3 : (ctx.brand && h.brand === ctx.brand ? 1 : 0);
          if (!w) continue;
          const c = candidates.find(x => sameRepKey(repCoreKey(x.name), h.repKey));
          if (c) score.set(c, (score.get(c) || 0) + w * h.n);
        }
        const w = pickWinner(score, 2);
        if (w) {
          // الأرجح أولاً في القائمة، والبقية تبقى للمراجِع.
          candidates = [w, ...candidates.filter(c => c !== w)];
          ctx.decided = w;
        }
      }
      ctx.candidates = candidates;
    }

    // ── اتّساق الفاتورة: نفس الصيدلية + نفس الشركة = نفس المندوب غالباً ──
    // صنف حُسم مندوبه يُرجّح بقية أصناف نفس الفاتورة من نفس الشركة حين يكون
    // ذلك المندوب ضمن مرشّحيها (ولا يُفرَض على من لا يغطّي المنطقة).
    const invoiceKey = (r) => [normalizeAreaName(r.pharmacy || ''), normalizeAreaName(r.area || ''), String(r.invoiceNumber ?? '').trim()].join('|');
    const decidedByInvoice = new Map();
    for (const [row, ctx] of ctxByRow) {
      const name = row.scientificRep || ctx.decided?.name || (ctx.candidates.length === 1 ? ctx.candidates[0].name : null);
      if (!name) continue;
      const k = invoiceKey(row);
      if (!decidedByInvoice.has(k)) decidedByInvoice.set(k, []);
      decidedByInvoice.get(k).push({ key: repCoreKey(name), sciId: ctx.sciId });
    }
    for (const [row, ctx] of ctxByRow) {
      if (ctx.decided || ctx.candidates.length <= 1) continue;
      const decided = decidedByInvoice.get(invoiceKey(row)) || [];
      const sameCo = decided.filter(d => d.sciId == null || ctx.sciId == null || d.sciId === ctx.sciId);
      const hits = [...new Set(ctx.candidates.filter(c => sameCo.some(d => sameRepKey(repCoreKey(c.name), d.key))))];
      if (hits.length === 1) {
        ctx.decided = hits[0];
        ctx.candidates = [hits[0], ...ctx.candidates.filter(c => c !== hits[0])];
      }
    }

    // ── المندوب أولاً، وإلا التيم ليدر (طلب صاحب المشروع 2026-11-07) ──
    // بعد اكتمال المناطق والايتمات والشركات لا تُترك الخانة فارغة: مندوب واحد غير
    // تيم ليدر بين المرشّحين يُختار، وإن لم يبقَ مندوب أو لم تفرّق الأدلة بين أكثر من
    // مندوب يُختار التيم ليدر — قائد فريق المحافظة، أو قائد مندوبي المنطقة في بغداد.
    const undecided = [...ctxByRow].filter(([row, ctx]) => !row.scientificRep && !ctx.decided && ctx.candidates.length !== 1
      && (ctx.candidates.length > 1 || ctx.areaIds.size > 0 || ctx.provinceId != null));
    if (undecided.length) {
      try {
        const [teams, tlAll] = await Promise.all([
          actingUser.officeId
            ? prisma.provinceTeam.findMany({
                where: { officeId: actingUser.officeId, isActive: true, leaderUserId: { not: null }, leader: { isActive: true } },
                select: { provinceId: true, leader: { select: { id: true, username: true, displayName: true } } },
              })
            : Promise.resolve([]),
          prisma.user.findMany({
            where: { role: 'team_leader', isActive: true, ...officeWhere },
            select: {
              id: true, username: true, displayName: true,
              linkedRep: { select: { repKind: true } },
              areaAssignments: { select: { areaId: true } },
              subordinatesOfUser: { select: { userId: true } },
            },
          }),
        ]);
        // قائد فريق المسوقين (فارمسي) ليس قائد مندوبين علميين؛ مناطقه قسم كامل (الكرخ/الرصافة)
        // فكان قد يُختار «القائد الوحيد المعيَّنة له المنطقة».
        const tlUsers = tlAll.filter(u => !isPharmacyRep(u.linkedRep));
        const asCand = (u) => ({ id: u.id, name: u.displayName?.trim() || u.username });
        const leaderIds = new Set([...teams.map(t => t.leader.id), ...tlUsers.map(u => u.id)]);
        const leaderKeys = new Set([...teams.map(t => asCand(t.leader).name), ...tlUsers.map(u => asCand(u).name)].map(repCoreKey).filter(Boolean));
        const isLeader = (c) => (c.id > 0 && leaderIds.has(c.id)) || leaderKeys.has(repCoreKey(c.name));
        const leaderByProvince = new Map(teams.map(t => [t.provinceId, asCand(t.leader)]));
        const provinceOfArea = new Map(areas.map(a => [a.id, provinceOfAreaRow(a)]));
        const unique = (list) => (list.length === 1 ? list[0] : null);

        for (const [row, ctx] of undecided) {
          // قائد نطاق الصف: فريق المحافظة، وإلا (بغداد) قائد يدير كل المندوبين
          // المرشّحين، وإلا القائد الوحيد المعيَّنة له المنطقة نفسها.
          const provIds = new Set(ctx.provinceId != null ? [ctx.provinceId]
            : [...ctx.areaIds].map(id => provinceOfArea.get(id)).filter(id => id != null));
          let scopeLeader = provIds.size === 1 ? (leaderByProvince.get([...provIds][0]) ?? null) : null;
          if (!scopeLeader) {
            const repIds = ctx.candidates.filter(c => !isLeader(c) && c.id > 0).map(c => c.id);
            if (repIds.length) {
              const tl = unique(tlUsers.filter(u => repIds.every(id => u.subordinatesOfUser.some(s => s.userId === id))));
              if (tl) scopeLeader = asCand(tl);
            }
          }
          if (!scopeLeader && ctx.areaIds.size) {
            const tl = unique(tlUsers.filter(u => u.areaAssignments.some(a => ctx.areaIds.has(a.areaId))));
            if (tl) scopeLeader = asCand(tl);
          }
          // [1211b] صنف له أكثر من صاحب ولا مرسل يحسمه (بابل 2026-12-11: CT لـ«حسن خالد» و«زيد رعد»
          // شمال بابل ⇒ طلبيات الحلة كلها للتيم ليدر): من مناطقه المعيَّنة صراحةً تضمّ منطقة الطلبية
          // أولى، ومن عُيِّنت له مناطق أخرى فقط ليس صاحبها. حسمٌ احتياطي (_repPick='area'): المرسل
          // يبقى أولى منه (fillRepFromSenderName بعده).
          if (ctx.candidates.length > 1 && ctx.areaIds.size) {
            const reps = ctx.candidates.filter(c => !isLeader(c) && c.ownAreas);
            const hasArea = (c) => [...ctx.areaIds].some(id => c.ownAreas.has(id));
            const local = reps.filter(c => c.ownAreas.size && hasArea(c));
            const notElsewhere = reps.filter(c => !c.ownAreas.size || hasArea(c));
            const one = local.length === 1 ? local[0] : notElsewhere.length === 1 && notElsewhere.length < reps.length ? notElsewhere[0] : null;
            if (one) {
              console.log(`[orders] owners→area ${one.name} area="${row.area ?? ''}" item="${row.item ?? ''}" owners=${reps.map(c => `${c.name}(${c.ownAreas.size})`).join('|')}`);
              ctx.decided = one;
              ctx.candidates = [one, ...ctx.candidates.filter(c => c !== one)];
              row._repPick = 'area';
              continue;
            }
          }
          const res = pickRepOrLeader(ctx.candidates, isLeader, scopeLeader);
          if (!res) continue;
          if (res.kind === 'leader') {
            // لماذا التيم ليدر؟ (كربلاء 2026-11-23: «Azitro Susp» كُتب باسم حيدر علي والمراجِع لا
            // يعرف السبب). يُعرض في بطاقة المراجعة ويُسجَّل في PM2 لتتبّع تعيين الايتمات.
            const owners = ctx.candidates.filter(c => !isLeader(c)).map(c => c.name);
            const areaReps = (ctx.areaPool || []).filter(c => !isLeader(c)).map(c => c.name);
            const where = row.area || 'المنطقة';
            const item = row.item || 'الصنف';
            row._repNote = !areaReps.length ? `لا مندوب علمي في «${where}»`
              : !owners.length ? `«${item}» غير معيَّن لأي مندوب علمي في «${where}» (${areaReps.length}) — عيّنه لصاحبه`
              : `«${item}» معيَّن لأكثر من مندوب: ${owners.slice(0, 4).join('، ')}`;
            console.log(`[orders] rep→leader ${res.pick.name} area="${row.area ?? ''}" item="${row.item ?? ''}" itemId=${row._itemId ?? '-'} areaReps=${areaReps.join('|') || '-'} owners=${owners.join('|') || '-'}`);
          }
          const inList = ctx.candidates.find(c => repCoreKey(c.name) === repCoreKey(res.pick.name));
          const pick = inList || res.pick;
          ctx.decided = pick;
          ctx.candidates = [pick, ...ctx.candidates.filter(c => c !== pick)];
          row._repPick = res.kind;
        }
      } catch (e) { console.error('[orders] rep/leader fallback failed:', e?.message); }
    }

    // ── قائمة خانة المندوب في المراجعة: مندوبو محافظة الطلبية فقط (طلب صاحب المشروع
    // 2026-11-24) — المرشّحون (صاحب الصنف × المنطقة) أولاً، ثم مندوبو المنطقة، ثم بقية
    // المحافظة؛ ومع كل اسم شركته الرئيسية فقط (طلب صاحب المشروع 2026-11-24: «deva، Marcyrl»
    // و«CT، DLBEEN» أربكت المراجِع) — من قائمة شركات المكتب الفعّالة لا غيرها.
    const companyNameById = new Map(sciCompanies.filter(c => c.isActive !== false).map(c => [c.id, c.name]));
    const primaryCompanyByUser = new Map();
    for (const r of repUsers) {
      const p = r.companyAssignments.find(a => a.isPrimary && companyNameById.has(a.companyId));
      if (p) primaryCompanyByUser.set(r.id, p.companyId);
    }
    const provinceIdOfArea = new Map(areas.map(a => [a.id, provinceOfAreaRow(a)]));
    // مندوب فرق المحافظات: شركة تيمه كما في «فرق المحافظات» (repTeamCompany) — والمشترك
    // بين مديرَي مقعدين يُعرض بالشركتين «deva + osel» (طلب صاحب المشروع 2026-11-24).
    const teamCompanyByUser = new Map();
    if (provinceAssignments.length && actingUser.officeId) {
      try {
        const seats = await loadSeatManagers([actingUser.officeId]);
        const allCompanyNames = new Map(sciCompanies.map(c => [c.id, c.name]));
        const byRep = new Map();
        for (const pa of provinceAssignments) {
          if (!byRep.has(pa.repUserId)) byRep.set(pa.repUserId, []);
          byRep.get(pa.repUserId).push(pa);
        }
        for (const r of repUsers) {
          const own = byRep.get(r.id);
          if (!own) continue;
          const primaryIds = new Set(r.companyAssignments.filter(a => a.isPrimary).map(a => a.companyId));
          const name = repTeamCompany(
            own.map(a => ({
              companyId: a.companyId, companyName: allCompanyNames.get(a.companyId) ?? null, allItems: a.allItems,
              itemIds: a.items.map(i => i.itemId), isPrimary: primaryIds.has(a.companyId),
            })),
            r.managersOfUser.map(x => x.managerId),
            seats,
          );
          if (name) teamCompanyByUser.set(r.id, name);
        }
      } catch (e) { console.error('[orders] rep team company failed:', e?.message); }
    }
    // شركة تيم المحافظة، وإلا الرئيسية المعلَّمة على الحساب، وإلا شركته في فريق المحافظة/سجلّه،
    // وإلا أول شركة معيَّنة له.
    const repCompanies = (c) => {
      const team = teamCompanyByUser.get(c.id);
      if (team) return team;
      const id = primaryCompanyByUser.get(c.id)
        ?? [...c.ownedCompanies, ...c.companies].find(x => companyNameById.has(x));
      return id != null ? companyNameById.get(id) : null;
    };
    for (const [row, ctx] of ctxByRow) {
      delete row._repOptions; // قائمة مخزَّنة من قراءة سابقة تُعاد من التعيينات الحالية
      const provIds = new Set(ctx.provinceId != null ? [ctx.provinceId]
        : [...ctx.areaIds].map(id => provinceIdOfArea.get(id)).filter(id => id != null));
      const provAreaIds = new Set([...provIds].flatMap(pid => areaIdsByProvince.get(pid) || []));
      const inProvince = ctx.scope ? ctx.scope : provIds.size
        ? index.filter(c => [...provIds].some(pid => c.provinces.has(pid)) || [...c.areas].some(id => provAreaIds.has(id)))
        : (ctx.areaIds.size ? (ctx.areaPool || []) : []);
      if (!inProvince.length && !ctx.candidates.length) continue;
      const seen = new Set();
      const ordered = [];
      const push = (c, star) => {
        const k = repCoreKey(c.name);
        if (!k || seen.has(k)) return;
        seen.add(k);
        const full = index.find(x => x === c) || index.find(x => repCoreKey(x.name) === k);
        ordered.push({ id: c.id, name: c.name, company: full ? repCompanies(full) : null, star });
      };
      ctx.candidates.forEach(c => push(c, true));
      (ctx.areaPool || []).filter(c => inProvince.includes(c)).forEach(c => push(c, false));
      [...inProvince].sort((a, b) => a.name.localeCompare(b.name, 'ar')).forEach(c => push(c, false));
      row._repOptions = ordered.slice(0, 60);
    }

    for (const [row, ctx] of ctxByRow) {
      const { candidates } = ctx;
      row._repCandidates = candidates.slice(0, 8).map(c => ({ id: c.id, name: c.name }));
      // الصنف رُبط لاحقاً (فتح الطلبية بعد إصلاح المطابقة): المندوب المخزَّن اجتاز فحص
      // الملكية أعلاه فلم يعد تخمين منطقة.
      if (ctx.itemEvidence && row._repPick === 'area') delete row._repPick;
      if (row._repPick !== 'leader') delete row._repNote;
      if (!row.scientificRep) {
        row.scientificRep = ctx.decided?.name ?? (candidates.length === 1 ? candidates[0].name : null);
        // صنف غير مربوط وبلا شركة: المندوب خُمِّن من المنطقة وحدها — ملء خانة لا دليل،
        // فاسم المرسل المسجّل مندوباً في محافظة الكروب أولى منه (repSlotOpen، 2026-11-23).
        if (row.scientificRep && !ctx.itemEvidence && row._repPick !== 'leader') row._repPick = 'area';
      }
    }
  } catch (e) {
    console.error('[orders] تعذّر تخمين المندوب العلمي:', e?.message);
  }
  return rows;
}

// ─── تفاعل شبكة المراجعة: تغيير المادة أو المنطقة يُعيد التخمين فوراً ───────────
// (طلب صاحب المشروع 2026-10-19) المراجِع يغيّر «المنصور» إلى «الكاظمية» ⇒ يتغيّر
// المندوب العلمي تلقائياً لمندوب الكاظمية؛ ويغيّر المادة ⇒ تتحدّث الشركة والسعر
// والمندوب. نفس محرّكات استقبال الطلبية (enrichRowsFromCatalog + attachScientificRepGuess)
// على صفّ واحد في الذاكرة — لا يُحفَظ شيء.

/**
 * ربط الأصناف بكتالوج المكتب كله حين لم تُربط بكتالوج صاحب الطابور (ومعها الشركة
 * والسعر). صنف يملكه مدير آخر (deva عند مدير humanis مثلاً) ليس في كتالوج حساب
 * الكروب، فكان يُحوَّل لمديره بلا شركة ولا معرّف (2026-10-31).
 *
 * صنف ملتبس (نفس الجرعة بأحجام: «457MG SYRUP 70ML/35ML») لا يُربط، لكن إن اتّفق
 * مرشّحوه على شركة علمية واحدة تُكتب له — وإن لم يطابق أيّها الجرعةَ فشركة عائلة
 * علامته («AMOKLAVIN» كلها DEVA). الشركة خانة يراجعها المراجِع؛ الايتم لا يُخمَّن.
 * @returns {Promise<Map<object, number[]>>} صف بقي بلا ربط ← معرّفات مرشّحيه (لقرار المالك)
 */
async function linkRowsFromOfficeCatalog(rows, officeId) {
  const candidatesByRow = new Map();
  const todo = rows.filter(r => r && !r._itemId && String(r.item ?? '').trim());
  if (!todo.length || !officeId) return candidatesByRow;
  const sci = await prisma.scientificCompany.findMany({ where: { officeId }, select: { id: true, name: true } });
  if (!sci.length) return candidatesByRow;
  const ctx = await loadCompanyContext(sci.map(s => s.id));
  if (!ctx.catalog.length) return candidatesByRow;
  const sciName = new Map(sci.map(s => [s.id, s.name]));
  const sure = (x) => x?.canonicalItem && (x.confidence === 'alias' || x.confidence === 'exact' || x.confidence === 'high');
  const byName = new Map(); // الاسم ← { id } أو { candidates, family }
  for (const name of new Set(todo.map(r => String(r.item).trim()))) {
    let r = resolveItemNameSync(name, ctx);
    const fb = sure(r) ? null : brandDoseFallback(name, ctx.catalog);
    if (sure(fb)) r = fb;
    if (sure(r)) { byName.set(name, { id: r.canonicalItem.id }); continue; }
    const candidates = r.confidence === 'medium' && r.suggestions?.length ? r.suggestions : (fb?.candidates || []);
    byName.set(name, { candidates, family: fb?.family || [] });
  }
  const ids = [...new Set([...byName.values()].map(v => v.id).filter(Boolean))];
  const details = ids.length ? await prisma.item.findMany({
    where: { id: { in: ids } },
    select: { id: true, name: true, price: true, warehousePrice: true, scientificCompanyId: true,
      company: { select: { name: true } }, scientificCompany: { select: { name: true } } },
  }) : [];
  const byId = new Map(details.map(d => [d.id, d]));
  const onlyCompany = (list) => {
    const s = new Set(list.map(c => ctx.catalogById.get(c.id)?.scientificCompanyId ?? null));
    return s.size === 1 ? [...s][0] : null;
  };
  for (const row of todo) {
    const m = byName.get(String(row.item).trim());
    if (!m) continue;
    const d = m.id != null ? byId.get(m.id) : null;
    if (!d) {
      candidatesByRow.set(row, (m.candidates || []).map(c => c.id));
      const sid = onlyCompany(m.candidates?.length ? m.candidates : (m.family || []));
      if (sid != null) {
        if (!String(row.company ?? '').trim()) row.company = sciName.get(sid) ?? null;
        if (row._scientificCompanyId == null) row._scientificCompanyId = sid;
      }
      continue;
    }
    row._itemId = d.id;
    row._scientificCompanyId = d.scientificCompanyId ?? null;
    row.item = d.name;
    row.company = d.scientificCompany?.name || d.company?.name || row.company || null;
    if (row.unitPrice == null) row.unitPrice = d.warehousePrice ?? d.price ?? null;
    if (row.total == null && row.quantity != null && row.unitPrice != null) {
      row.total = Number(row.quantity) * Number(row.unitPrice);
    }
  }
  return candidatesByRow;
}

/**
 * @param {number} userId المراجِع
 * @param {{ row: object, changed: 'item'|'area' }} p
 * @returns {Promise<{item, company, unitPrice, scientificRep, repCandidates}>}
 */
export async function refreshReviewRow(userId, { row, changed }) {
  const user = await prisma.user.findUnique({ where: { id: userId }, select: { id: true, officeId: true } });
  const r = {
    item: String(row?.item ?? '').trim(), company: String(row?.company ?? '').trim() || null,
    quantity: row?.quantity ?? null, unitPrice: row?.unitPrice ?? null,
    pharmacy: row?.pharmacy ?? null, area: String(row?.area ?? '').trim() || null,
    invoiceNumber: row?.invoiceNumber ?? null, scientificRep: null,
  };
  if (changed === 'item') {
    // مادة جديدة ⇒ شركتها وسعرها من بطاقتها، لا من المادة السابقة.
    r.company = null; r.unitPrice = null;
    await enrichRowsFromCatalog([r], userId);
    if (!r._itemId) await linkRowsFromOfficeCatalog([r], user?.officeId).catch(e => console.error('[orders] refresh link:', e?.message));
  } else {
    // المنطقة تغيّرت: الصنف يُربط فقط (معرّفه وشركته العلمية) ليفيد التخمين.
    await enrichRowsFromCatalog([r], userId, { linkOnly: true });
    if (!r._itemId) {
      const keep = { item: r.item, company: r.company, unitPrice: r.unitPrice };
      await linkRowsFromOfficeCatalog([r], user?.officeId).catch(() => {});
      Object.assign(r, keep); // لا نغيّر ما كتبه المراجِع — المعرّف وحده يكفي
    }
  }
  // طلبية كروب: محافظته تبقى حاكمة ما لم ينقلها المراجِع لمحافظة/منطقة خارجها.
  const province = await reviewProvince(userId, row?.pendingOrderId, r.area)
    .catch(e => { console.error('[orders] refresh province:', e?.message); return null; });
  if (user) await attachScientificRepGuess([r], user, { province });
  // [sender-owner] تغيير المنطقة/الصنف في بطاقة طلبية كروب: المرسل يبقى أولى من احتياط التيم ليدر.
  if (user && String(row?.senderName ?? '').trim()) {
    await fillRepFromSenderName([r], { user, senderName: String(row.senderName), chatTitle: row?.chatTitle ?? null, province });
  }
  return {
    item: r.item || null,
    company: r.company || null,
    unitPrice: r.unitPrice ?? null,
    scientificRep: r.scientificRep || null,
    repCandidates: Array.isArray(r._repCandidates) ? r._repCandidates : [],
    repOptions: Array.isArray(r._repOptions) ? r._repOptions : null,
    repPick: r._repPick || null,
    repNote: r._repNote || null,
  };
}

/**
 * اقتراحات خانات المادة والشركة والمنطقة في شبكة المراجعة: كتالوج المكتب
 * (ايتمات شركاته العلمية + ايتمات المراجِع المُسنَدة) وأسماء المناطق المسجّلة.
 * الكتابة الحرّة تبقى مسموحة — هذه اقتراحات لا قيود.
 */
export async function catalogSuggestions(userId) {
  const user = await prisma.user.findUnique({ where: { id: userId }, select: { officeId: true } });
  const sci = user?.officeId != null
    ? await prisma.scientificCompany.findMany({ where: { officeId: user.officeId }, select: { id: true, name: true } })
    : [];
  const assigned = await prisma.userItemAssignment.findMany({ where: { userId }, select: { itemId: true } });
  const items = await prisma.item.findMany({
    where: { OR: [
      ...(sci.length ? [{ scientificCompanyId: { in: sci.map(s => s.id) } }] : []),
      ...(assigned.length ? [{ id: { in: assigned.map(a => a.itemId) } }] : []),
    ] },
    select: { name: true, price: true, warehousePrice: true, scientificCompany: { select: { name: true } }, company: { select: { name: true } } },
    take: 3000,
  }).catch(() => []);
  const areas = await prisma.area.findMany({ select: { name: true }, distinct: ['name'], take: 5000 }).catch(() => []);
  const seen = new Set();
  const itemList = [];
  for (const i of items) {
    const k = i.name.trim().toLowerCase();
    if (!k || seen.has(k)) continue;
    seen.add(k);
    itemList.push({ name: i.name.trim(), company: i.scientificCompany?.name || i.company?.name || null, price: i.warehousePrice ?? i.price ?? null });
  }
  itemList.sort((a, b) => a.name.localeCompare(b.name));
  const companies = [...new Set([...sci.map(s => s.name), ...itemList.map(i => i.company)].filter(Boolean).map(s => s.trim()))].sort();
  const areaNames = [...new Set(areas.map(a => String(a.name ?? '').trim()).filter(n => n && n !== 'غير محدد'))].sort((a, b) => a.localeCompare(b, 'ar'));
  return { items: itemList, companies, areas: areaNames };
}

/**
 * كل المندوبين العلميين النشطين في مكتب المستخدم — خيارات خانة «المندوب العلمي»
 * في شبكة المراجعة حين يمسح المراجِع الاسم المقترح. نفس نطاق
 * attachScientificRepGuess (نفس المكتب)، فلا يظهر مندوب لا يمكن أن يخصّ الطلبية.
 */
export async function listOfficeScientificReps(userId) {
  const me = await prisma.user.findUnique({ where: { id: userId }, select: { officeId: true } });
  const reps = await prisma.user.findMany({
    where: {
      role: 'scientific_rep',
      isActive: true,
      ...(me?.officeId ? { officeId: me.officeId } : {}),
    },
    select: { id: true, username: true, displayName: true },
  });
  return reps
    .map(r => ({ id: r.id, name: r.displayName?.trim() || r.username }))
    .sort((a, b) => a.name.localeCompare(b.name, 'ar'));
}

/** عدد صفوف الطلبية المعلَّقة **المملوكة** — حدّ الطابور في ردّ البوت (لا ما يراه موظف المكتب). */
export async function countPendingOrders(userId) {
  return prisma.pendingBotOrder.count({ where: { userId } });
}

// ─── من يرى الطلبية المعلَّقة ويراجعها (قرار صاحب المشروع 2026-11-17) ─────────
// الطلبية المحوَّلة لمدير الشركة صاحب الايتم تظهر أيضاً عند **موظف المكتب** في نفس
// المكتب. صفّ واحد مشترك لا نسختان: من يحفظ أولاً يستهلكه فيختفي عند الآخر،
// و claimPendingOrders يمنع حفظه مرتين حين يضغطان «حفظ» معاً.
const OFFICE_REVIEW_ROLES = new Set(['office_employee']);

/** ما يراه المستخدم بنفسه: طلبياته (عدا ما أخفاه مستلمها عنه) + (موظف المكتب) المحوَّلة لمدراء مكتبه. */
async function ownVisibleConds(userId) {
  const me = await prisma.user.findUnique({ where: { id: userId }, select: { role: true, officeId: true } });
  const own = await visibilityConds(userId);
  if (!me?.officeId || !OFFICE_REVIEW_ROLES.has(me.role)) return own;
  return [
    ...own,
    { user: { officeId: me.officeId }, payload: { path: ['originUserId'], gt: 0 } },
  ];
}

/**
 * شرط Prisma للطلبيات التي يراها المستخدم: ما يراه بنفسه + طابور كل من جعله «مساعداً»
 * (OrderReviewHelper، 2026-12-01) — المساعد يرى ما يراه صاحب الطابور تماماً، مستوى واحد
 * (مساعد المساعد لا يرث). كل مسارات العرض/الحفظ/الإلغاء/الحجز تمرّ من هنا.
 */
export async function pendingVisibleWhere(userId) {
  const owners = await prisma.orderReviewHelper.findMany({ where: { helperId: userId }, select: { ownerId: true } })
    .catch(() => []); // الجدول قبل db push — لا يُسقط الطابور
  const conds = await ownVisibleConds(userId);
  for (const { ownerId } of owners) {
    if (ownerId !== userId) conds.push(...await ownVisibleConds(ownerId));
  }
  return conds.length === 1 ? conds[0] : { OR: conds };
}

// ─── مساعدو المراجعة: صاحب الطابور يختار من مكتبه (2026-12-01) ────────────────
const HELPER_ROLES = ['office_employee', 'office_manager', 'office_hr', 'company_manager', 'product_manager', 'supervisor', 'manager', 'admin'];

/** المساعدون الحاليون + المرشّحون (حسابات فعّالة في نفس المكتب)، ومن أنا مساعد عندهم. */
export async function listReviewHelpers(userId) {
  const me = await prisma.user.findUnique({ where: { id: userId }, select: { officeId: true } });
  const [mine, helpingFor] = await Promise.all([
    prisma.orderReviewHelper.findMany({ where: { ownerId: userId }, select: { helperId: true } }),
    prisma.orderReviewHelper.findMany({ where: { helperId: userId }, select: { ownerId: true } }),
  ]);
  const candidates = me?.officeId ? await prisma.user.findMany({
    where: { officeId: me.officeId, isActive: true, role: { in: HELPER_ROLES }, id: { not: userId } },
    select: { id: true, username: true, displayName: true, role: true },
    orderBy: { id: 'asc' },
  }) : [];
  const ownerIds = helpingFor.map(h => h.ownerId);
  const owners = ownerIds.length ? await prisma.user.findMany({ where: { id: { in: ownerIds } }, select: { id: true, username: true, displayName: true } }) : [];
  return {
    helperIds: mine.map(h => h.helperId),
    candidates: candidates.map(u => ({ id: u.id, name: u.displayName || u.username, role: u.role })),
    helpingFor: owners.map(u => ({ id: u.id, name: u.displayName || u.username })),
  };
}

/** يستبدل قائمة مساعدي المستخدم — المرشّحون من مكتبه فقط. */
export async function setReviewHelpers(userId, ids) {
  const { candidates } = await listReviewHelpers(userId);
  const allowed = new Set(candidates.map(c => c.id));
  const want = [...new Set((Array.isArray(ids) ? ids : []).map(Number))].filter(id => allowed.has(id));
  await prisma.$transaction([
    prisma.orderReviewHelper.deleteMany({ where: { ownerId: userId, helperId: { notIn: want } } }),
    ...want.map(helperId => prisma.orderReviewHelper.upsert({
      where: { ownerId_helperId: { ownerId: userId, helperId } }, create: { ownerId: userId, helperId }, update: {},
    })),
  ]);
  return listReviewHelpers(userId);
}

async function findVisiblePending(userId, id, select) {
  const n = Number(id);
  if (!Number.isFinite(n)) return null;
  return prisma.pendingBotOrder.findFirst({ where: { AND: [await pendingVisibleWhere(userId), { id: n }] }, select });
}

/** العدّ الذي يستجوبه الشريط — ما يراه المستخدم لا ما يملكه. */
export async function countVisiblePendingOrders(userId) {
  return prisma.pendingBotOrder.count({ where: await pendingVisibleWhere(userId) });
}

// حجز مؤقّت أثناء الحفظ: يُكتب في payload.claim ذرّياً (UPDATE مشروط). حجز عالق بعد
// انهيار يسقط بعد CLAIM_TTL_MS.
const CLAIM_TTL_MS = 5 * 60_000;
const claimFresh = (c) => c && c.at && Date.now() - new Date(c.at).getTime() < CLAIM_TTL_MS;

/**
 * يحجز طلبيات قبل حفظها كمبيعات. يرمي 409 إن حُفظت/أُلغيت أو يحفظها شخص آخر الآن.
 * @returns {Promise<() => Promise<void>>} دالة تحرير الحجز (عند فشل الحفظ)
 */
export async function claimPendingOrders(userId, ids, name = '') {
  const list = [...new Set((ids || []).map(Number).filter(n => Number.isFinite(n) && n > 0))];
  const noop = async () => {};
  if (!userId || !list.length) return noop;
  const visible = await prisma.pendingBotOrder.findMany({
    where: { AND: [await pendingVisibleWhere(userId), { id: { in: list } }] }, select: { id: true },
  });
  if (visible.length < list.length) {
    throw new AppError('هذه الطلبية حُفظت أو أُلغيت من شخص آخر — حدّث الصفحة.', 409, 'ORDER_TAKEN');
  }
  const claim = JSON.stringify({ by: userId, name: String(name || '').slice(0, 80), at: new Date().toISOString() });
  const staleBefore = new Date(Date.now() - CLAIM_TTL_MS).toISOString();
  const got = await prisma.$queryRaw`
    UPDATE pending_bot_orders SET payload = jsonb_set(payload::jsonb, '{claim}', ${claim}::jsonb)
    WHERE id = ANY(${list}::int[])
      AND (payload->'claim' IS NULL
           OR (payload->'claim'->>'by')::int = ${userId}
           OR (payload->'claim'->>'at') < ${staleBefore})
    RETURNING id`;
  const release = async () => {
    try {
      await prisma.$executeRaw`
        UPDATE pending_bot_orders SET payload = payload::jsonb - 'claim'
        WHERE id = ANY(${list}::int[]) AND (payload->'claim'->>'by')::int = ${userId}`;
    } catch (e) { console.error('[orders] تحرير حجز الطلبية:', e?.message); }
  };
  if (got.length < list.length) {
    await release();
    const other = await prisma.pendingBotOrder.findMany({ where: { id: { in: list } }, select: { payload: true } });
    const holder = other.map(o => o.payload?.claim).find(c => claimFresh(c) && c.by !== userId);
    throw new AppError(`هذه الطلبية يحفظها الآن ${holder?.name || 'شخص آخر'} — انتظر قليلاً ثم حدّث الصفحة.`, 409, 'ORDER_CLAIMED');
  }
  return release;
}

/**
 * يحلّ مندوب الطلبية من حساب الكروب المربوط (قرار المستخدم: الاسم من الحساب لا
 * من نص الرسالة). repCoreName يُسقط لاحقة «/ المنطقة ph» التي تحملها أسماء
 * الحسابات الفعلية، ثم تُطابَق النتيجة بمندوبي ذلك الحساب. عند اللبس يبقى repId
 * فارغاً ويختار المراجِع من المنسدلة — لا نُنشئ مندوباً تلقائياً هنا أبداً.
 */
async function resolveRep(user) {
  const core = repCoreName(user.displayName?.trim() || user.username || '');
  if (!core) return { repName: null, repId: null };
  try {
    const reps = await prisma.medicalRepresentative.findMany({
      where: { userId: user.id }, select: { id: true, name: true },
    });
    if (reps.length) {
      const m = matchRepName(core, buildRepIndex(reps));
      if (m.status === 'exact' && m.rep) return { repName: m.rep.name, repId: m.rep.id };
    }
  } catch (e) {
    console.error('[orders] تعذّر مطابقة المندوب:', e?.message);
  }
  return { repName: core, repId: null };
}

async function saveImages(buffers) {
  if (!buffers?.length) return [];
  await fs.mkdir(BOT_ORDER_IMAGES_DIR, { recursive: true });
  const names = [];
  for (const buf of buffers) {
    if (!buf?.length) continue;
    const ext = buf.subarray(0, 1024).includes('%PDF-') ? 'pdf' : 'jpg';
    const name = `${Date.now()}_${crypto.randomBytes(8).toString('hex')}.${ext}`;
    await fs.writeFile(path.join(BOT_ORDER_IMAGES_DIR, name), buf);
    names.push(name);
  }
  return names;
}

/** حذف صور صفٍّ — best-effort، فشلها لا يُسقط حذف الصف نفسه. */
async function unlinkImages(imageFiles) {
  for (const name of toImageList(imageFiles)) {
    await fs.unlink(path.join(BOT_ORDER_IMAGES_DIR, name)).catch(() => {});
  }
}

/** يُعيد أسماء ملفات آمنة فقط — حارس ضد اجتياز المسار من قيمة Json مشوّهة. */
function toImageList(imageFiles) {
  if (!Array.isArray(imageFiles)) return [];
  return imageFiles.filter(n =>
    typeof n === 'string' && n === path.basename(n) && ALLOWED_IMAGE_EXT.has(path.extname(n).toLowerCase()),
  );
}

// ─── الطلبية برسالتها في الكروب (ردّ «اضافة» + تعديل الرسالة) ────────────────
// معرّف رسالة تلكرام رقم، وواتساب نصّ («3EB0…») — يُخزَّن كما هو في payload.sourceMessageId.
const storedMessageId = (id) => (id == null || id === '' ? null : /^\d+$/.test(String(id)) ? Number(id) : String(id));

/** الطلبيات المعلَّقة (كل أجزائها عند المدراء) التي أنشأتها رسالة بعينها في محادثة. */
export async function findPendingByMessage(chatId, messageId) {
  const mid = storedMessageId(messageId);
  if (mid == null || chatId == null) return [];
  return prisma.pendingBotOrder.findMany({
    where: { chatId: String(chatId), payload: { path: ['sourceMessageId'], equals: mid } },
    select: { id: true, userId: true, kind: true, sourceText: true, sourceHash: true, payload: true, imageFiles: true },
    orderBy: { id: 'asc' },
  });
}

/**
 * ترويسة طلبية معلَّقة أنشأتها الرسالة المقتبسة (صيدلية/منطقة/مذخر من صفوفها المقروءة).
 * تغطّي طلبيات الصور والتي قرأها الذكاء — نصّ الاقتباس وحده لا يكفي لها.
 */
export async function pendingHeaderForMessage(chatId, messageId) {
  const list = await findPendingByMessage(chatId, messageId).catch(() => []);
  for (const p of list) {
    const r = (Array.isArray(p.payload?.rows) ? p.payload.rows : []).find(x => x && String(x.pharmacy ?? '').trim());
    if (r) return { pharmacy: r.pharmacy, area: r.area || null, warehouse: r.warehouse || null };
  }
  return null;
}

/**
 * رسالة عُدِّلت بعد قراءتها: تُحذف قراءتها القديمة المعلَّقة (عدا ما أُعيد استعماله في
 * keepIds — نصّ لم يتغيّر). طلبية يحفظها شخص الآن لا تُمسّ. يُعيد عدد المحذوف.
 */
export async function dropSupersededPending(list, keepIds = []) {
  let n = 0;
  for (const p of list || []) {
    if (keepIds.includes(p.id) || claimFresh(p.payload?.claim)) continue;
    const del = await prisma.pendingBotOrder.deleteMany({ where: { id: p.id } }).catch(() => ({ count: 0 }));
    if (del.count) { n++; await unlinkImages(p.imageFiles); }
  }
  return n;
}

/**
 * تعديل كابشن طلبية صورة: الصورة لا تُرسَل مع التعديل، فتُطبَّق ترويسة النصّ الجديد
 * (صيدلية/منطقة/مذخر) على الصفوف المقروءة سابقاً ويُحفظ النصّ الجديد.
 */
export async function applyCaptionEdit(list, text) {
  let n = 0;
  for (const p of list || []) {
    if (claimFresh(p.payload?.claim)) continue;
    const rows = (Array.isArray(p.payload?.rows) ? p.payload.rows : []).filter(Boolean);
    if (rows.length) await applyTextParse(rows, text, { headerOnly: true });
    await prisma.pendingBotOrder.update({
      where: { id: p.id },
      data: { sourceText: String(text || '').trim() || null, payload: { ...(p.payload || {}), rows }, rowCount: rows.length },
    }).then(() => { n++; }).catch(e => console.error(`[orders] تعديل كابشن #${p.id}:`, e?.message));
  }
  return n;
}

// ─── تحويل الطلبية لمدير الشركة صاحب الايتم ─────────────────────────────────
// (2026-10-19، طلب صاحب المشروع) طلبية فيها «Pantactive» تخصّ مدير humanis: هو من
// يدقّقها ويوافق عليها، لا حساب الكروب. الصفوف تُقسَّم بحسب مالك كل ايتم
// (lib/itemOwnerManager.js — نفس قاعدة التحليل الشامل)، وكل مدير يستلم طلبية معلَّقة
// باسمه (userId = المدير) فتعمل القائمة والصور والحذف والاستهلاك بلا أي تفريع.
// الحساب الأصلي يُحفَظ في payload.originUserId: الحفظ يذهب لملف كوديشن **ذلك**
// الحساب (الملف المشترك أصلاً مع إدارة المكتب) لا لملف شخصي عند المدير.
// ايتم بلا مدير مالك يبقى عند حساب الكروب كما كان.

/** يُرفع عند تغيير قاعدة التقسيم كي تُعاد على الطابور القائم. */
// 2: إعادة قراءة الصفوف القديمة قبل التقسيم + الدمج. (بديل «مدير الشركة العلمية»
//    أُزيل: «الشركة» عند صاحب المشروع = ايتمات المدير المُسنَدة فقط.)
// 3: الجرعة المركّبة (400/57 = 457) + صنف ملتبس كل مرشّحيه لمدير واحد يُحوَّل له.
const ROUTE_VERSION = 3;

/**
 * يقسّم صفوف طلبية بين حساب الكروب ومدراء الشركات المالكين لأصنافها.
 * @returns {Promise<{ keep: any[], forwards: {managerId:number, managerName:string, companyName:string|null, rows:any[]}[] }>}
 */
export async function splitRowsByOwner(rows, user) {
  const none = { keep: rows, forwards: [] };
  if (!Array.isArray(rows) || !rows.length || !user?.officeId) return none;
  let owners;
  try {
    owners = await loadItemOwnerManagers(user.officeId);
  } catch (e) {
    console.error('[orders] تعذّر تحميل مالكي الايتمات:', e?.message);
    return none; // التحويل تحسين — فشله يُبقي الطلبية عند حساب الكروب
  }
  if (!owners.size) return none;

  // صنف لم يُربط بكتالوج حساب الكروب يُجرَّب على كتالوج المكتب كله — بنفس سلّم
  // enrichRowsFromCatalog (المحلِّل ثم بديل «العلامة + الجرعة»: «Devit 50»)، ويُكتب
  // في الصف نفسه (المعرّف + الشركة + الاسم + السعر) كي يصل للمدير مكتملاً.
  const candidatesByRow = await linkRowsFromOfficeCatalog(rows, user.officeId)
    .catch(e => { console.error('[orders] office item link (routing) failed:', e?.message); return new Map(); });

  const keep = [];
  const byManager = new Map();
  for (const row of rows) {
    if (!row) continue;
    const itemId = row._itemId ?? null;
    // «الشركة» = تيم المدير: الايتم المُسنَد له فقط (قاعدة التحليل الشامل) — لا
    // الشركة العلمية للايتم. ايتم غير مُسنَد لأي مدير يبقى عند حساب الكروب.
    let owner = itemId != null ? owners.get(itemId) : null;
    // صنف لم يُحسم أيّ مرشّحيه (أحجام نفس الجرعة) لكنها **كلها** ايتمات مدير واحد ⇒ له؛
    // والمراجِع يحسم الصنف عنده. مرشّح بلا مالك يُبقي الصف عند حساب الكروب.
    if (itemId == null) {
      const os = (candidatesByRow.get(row) || []).map(id => owners.get(id));
      if (os.length && os.every(o => o && o.managerId === os[0].managerId)) owner = os[0];
    }
    if (!owner || owner.managerId === user.id) { keep.push(row); continue; }
    if (!byManager.has(owner.managerId)) byManager.set(owner.managerId, { ...owner, rows: [] });
    byManager.get(owner.managerId).rows.push(row);
  }
  // [1206] بقايا ملاحظة عربية (لا رقم ولا لاتيني ولا كمية ولا ربط كتالوج) لا تصنع طلبية ثانية عند
  // حساب الكروب حين حُوِّلت الأصناف الحقيقية — «ابو طيبه ابو الصيدلية راح يسحبه» (ذي قار 2026-12-06).
  const isNoteLeftover = (r) => r._itemId == null && !(Number(r.quantity) > 0)
    && !/[a-z\d]/i.test(String(r.item ?? '')) && !(candidatesByRow.get(r) || []).length;
  const realKeep = byManager.size ? keep.filter(r => !isNoteLeftover(r)) : keep;
  // [1208] رسالة واحدة لمندوب واحد = طلبية واحدة (السماوة 2026-12-08، «ص الحرمين»: Azitro+Pandev عند مدير
  // وLosapres عند آخر فانقسمت لطلبيتين وكلتاهما للمندوب نفسه). تبقى كاملةً عند مدير المندوب بين المالكين،
  // وإلا عند صاحب أكثر الأصناف.
  // [1209] «Voranex 10p ⏎ Atropine 10p ⏎ Vit k adult 5p» (النجف 2026-12-09): الصنفان المربوطان حُوِّلا للمدير
  // وبقي «Vit k adult» غير المربوط وحده طلبيةً عند حساب الكروب — فبدا للمراجِع أن الصنفين لم يُقرآ.
  // الصنف غير المربوط لا مالك له، فيتبع طلبيته: يلتحق بالمحوَّلة الأكبر ليربطه مراجِعها.
  const forwards = [...byManager.values()];
  let keepRows = realKeep;
  if (forwards.length && keepRows.length && keepRows.every(r => r._itemId == null)) {
    const target = forwards.reduce((a, b) => (b.rows.length > a.rows.length ? b : a));
    const joined = new Set([...target.rows, ...keepRows]);
    target.rows = rows.filter(r => joined.has(r));
    keepRows = [];
  }
  const together = await keepOneRepTogether(rows, keepRows, forwards, user);
  if (together) return together;
  return { keep: keepRows, forwards };
}

const repNameKey = (s) => String(s ?? '').trim().replace(/[أإآ]/g, 'ا').replace(/ة/g, 'ه').replace(/ى/g, 'ي').replace(/\s+/g, ' ');
/**
 * [1223] رسالة مندوب واحد = طلبية واحدة (ذي قار 2026-12-23: «Devit-3 + Colastin-L» من «حسين علي» صارت
 * بطاقتين بمندوبَين). إن كان أحد مندوبي الصفوف صاحب **كل** أصنافها (من أصحاب كل صنف مربوط) تُكتب كلها
 * له. أكثر من مندوب كذلك ⇒ المرسل منهم إن وُجد، وإلا لا حسم. صنف لا يملكه يبقى لصاحبه (v31).
 */
export function unifyMessageRep(rows) {
  const key = (s) => normalizeArabic(String(s ?? '')).replace(/\s+/g, ' ').trim();
  const named = rows.filter(r => r?.scientificRep);
  const reps = [...new Map(named.map(r => [key(r.scientificRep), r.scientificRep])).entries()];
  if (reps.length < 2) return null;
  const owns = (r, k) => key(r.scientificRep) === k
    || (r._itemId != null && Array.isArray(r._repCandidates) && r._repCandidates.some(c => key(c?.name) === k))
    || (r._itemId == null && !r.scientificRep);
  let fit = reps.filter(([k]) => rows.every(r => !r || owns(r, k)));
  if (fit.length > 1) fit = fit.filter(([k]) => named.some(r => r._repSource === 'sender' && key(r.scientificRep) === k));
  if (fit.length !== 1) return null;
  const [k, name] = fit[0];
  const src = named.find(r => key(r.scientificRep) === k);
  for (const r of rows) {
    if (!r || key(r.scientificRep) === k) continue;
    r._repGuessed = r.scientificRep || null;
    r.scientificRep = name;
    if (src?._repSource) r._repSource = src._repSource; else delete r._repSource;
    if (src?._repPick) r._repPick = src._repPick; else delete r._repPick;
    delete r._repNote;
  }
  return name;
}

async function keepOneRepTogether(rows, keep, forwards, user) {
  if (forwards.length + (keep.length ? 1 : 0) < 2) return null;
  const reps = new Set(rows.filter(Boolean).map(r => repNameKey(r.scientificRep)).filter(Boolean));
  if (reps.size !== 1) return null;
  const rep = [...reps][0];
  let managerIds = new Set();
  try {
    const users = await prisma.user.findMany({
      where: { officeId: user.officeId, role: 'scientific_rep', isActive: true },
      select: { displayName: true, username: true, managersOfUser: { select: { managerId: true } } },
    });
    const u = users.find(x => repNameKey(x.displayName) === rep || repNameKey(x.username) === rep);
    managerIds = new Set((u?.managersOfUser || []).map(m => m.managerId));
  } catch (e) { console.error('[orders] مدراء المندوب (دمج الطلبية):', e?.message); }
  const inAny = new Set([...keep, ...forwards.flatMap(f => f.rows)]);
  const all = rows.filter(r => inAny.has(r)); // ترتيب الرسالة
  const ofRep = forwards.filter(f => managerIds.has(f.managerId));
  let dest = ofRep.length === 1 ? ofRep[0] : null;
  if (!dest) {
    const most = Math.max(keep.length, ...forwards.map(f => f.rows.length));
    // التعادل: صاحب أول صنف في الرسالة.
    const firstOwner = (g) => Math.min(...g.map(r => rows.indexOf(r)));
    const cands = [...(keep.length === most ? [{ keepGroup: true, rows: keep }] : []), ...forwards.filter(f => f.rows.length === most)];
    cands.sort((a, b) => firstOwner(a.rows) - firstOwner(b.rows));
    dest = cands[0];
  }
  console.log(`[orders] طلبية مندوب واحد (${rep}) لم تُقسَّم — ${all.length} صنف عند ${dest.keepGroup ? 'حساب الكروب' : dest.managerName}`);
  return dest.keepGroup ? { keep: all, forwards: [] } : { keep: [], forwards: [{ ...dest, rows: all }] };
}

const displayNameOf = (u) => u?.displayName?.trim() || u?.username || '';

/**
 * ينشئ صفّاً معلَّقاً، أو يستبدل قراءة صفّ بنفس البصمة عند نفس المالك.
 * إعادة إرسال طلبية ما زالت معلَّقة = طلب إعادة قراءة (بعد تحسين الاستخراج أو
 * لأن القراءة الأولى كانت خاطئة). الصف المعلَّق لم يُراجَع بعد — تعديلات المراجِع
 * لا تُحفَظ فيه — فاستبدال قراءته آمن ولا يُنشئ مبيعات مكرّرة.
 * @returns {Promise<{id:number, replaced:boolean}>}
 */
async function createOrReplacePending({ ownerId, data, payload, rows, imageFiles, merge = false }) {
  try {
    const created = await prisma.pendingBotOrder.create({
      data: {
        ...data,
        userId: ownerId,
        imageFiles: imageFiles.length ? imageFiles : null,
        payload,
        rowCount: rows.length,
      },
      select: { id: true },
    });
    return { id: created.id, replaced: false };
  } catch (err) {
    if (err?.code !== 'P2002') { await unlinkImages(imageFiles); throw err; }
    const existing = await prisma.pendingBotOrder.findFirst({
      where: { userId: ownerId, sourceHash: data.sourceHash }, select: { id: true, imageFiles: true },
    });
    if (!existing) {
      await unlinkImages(imageFiles);
      throw new AppError('هذه الطلبية مُسجَّلة مسبقاً بانتظار المراجعة.', 409, 'DUPLICATE_ORDER');
    }
    if (merge) {
      // تحويل جزء آخر من **نفس** الطلبية لمدير استلم جزءاً منها سابقاً (مثلاً
      // Devit بعد أن صار يُعرَف): تُضاف الصفوف لطلبيته ولا تستبدلها، وصوره تبقى.
      const cur = await prisma.pendingBotOrder.findUnique({ where: { id: existing.id }, select: { payload: true } });
      const curRows = Array.isArray(cur?.payload?.rows) ? cur.payload.rows : [];
      const merged = [...curRows, ...rows];
      await prisma.pendingBotOrder.update({
        where: { id: existing.id },
        data: { payload: { ...(cur?.payload || {}), rows: merged }, rowCount: merged.length },
      });
      await unlinkImages(imageFiles);
      return { id: existing.id, replaced: false, merged: true };
    }
    await prisma.pendingBotOrder.update({
      where: { id: existing.id },
      data: { payload, rowCount: rows.length, imageFiles: imageFiles.length ? imageFiles : null },
    });
    await unlinkImages(existing.imageFiles);
    return { id: existing.id, replaced: true };
  }
}

/**
 * يُسجّل طلبية مستخرَجة في الطابور ويُعيد نصّ ردّ البوت بالعربية.
 * يرمي AppError تشغيلياً (isOperational) فيصل نصّه للكروب كما هو.
 */
export async function ingestBotOrder({
  user, source, chatId, chatTitle = null, senderName = null,
  kind, sourceText = null, rows, imageBuffers = [], mediaKeys = [], sourceMessageId = null,
  maxPending = MAX_PENDING_ORDERS_PER_USER, readBy = null,
  // false = تسجيل مبيع فقط (نموذج واتساب «مبيع تمّ») — لا إرسال للمذخر
  dispatch = true,
  // مصفوفة اختيارية تُملأ بأرقام الطلبيات المنشأة/المستبدلة (تعديل الرسالة يحتاجها)
  idsOut = null,
}) {
  if (!rows?.length) throw new AppError('لم أتعرّف على أي صنف في هذه الطلبية.', 422, 'NO_ORDER_ROWS');

  const { keep, forwards } = await splitRowsByOwner(rows, user);

  // حدّ الطابور يخصّ ما يبقى عند حساب الكروب؛ المحوَّل يذهب لطوابير المدراء.
  if (keep.length) {
    const pending = await countPendingOrders(user.id);
    if (pending >= maxPending) {
      throw new AppError(
        `لديك ${pending} طلبية بانتظار المراجعة — راجِعها أو ألغِ بعضها من التطبيق أولاً.`,
        409, 'PENDING_ORDERS_FULL',
      );
    }
  }

  const { repName, repId } = await resolveRep(user);
  const sourceHash = orderSourceHash({ userId: user.id, text: sourceText, mediaKeys });
  const data = {
    source, chatId: String(chatId), chatTitle, senderName, repName, repId, kind,
    sourceText: sourceText || null, sourceHash,
  };
  const basePayload = () => ({
    extractedAt: new Date().toISOString(), textParse: TEXT_PARSE_VERSION, routed: ROUTE_VERSION,
    // من قرأها: 'parser' (بلا ذكاء) | 'ai' — يُعرض وسماً في طابور المراجعة لمراقبة المحلل.
    ...(readBy ? { readBy } : {}),
    // رسالة المرسِل في الكروب — كي يجد «كشف» (ردّاً عليها) هذه الطلبية.
    // تلكرام رقم، واتساب نصّ (كان Number() يجعله NaN ⇒ null فلا يُعرف ردّ ولا تعديل عليه).
    ...(storedMessageId(sourceMessageId) != null ? { sourceMessageId: storedMessageId(sourceMessageId) } : {}),
  });

  const lines = [];
  const pendingIds = [];
  // الصور تُكتب قبل الصف كي لا يُنشأ صف يشير لملفات غير موجودة؛ وكل صفّ نسخته
  // الخاصة منها — حذف طلبية عند مدير لا يمسّ صور نسختها عند حساب الكروب.
  if (keep.length) {
    const r = await createOrReplacePending({
      ownerId: user.id, data, rows: keep,
      payload: { ...basePayload(), rows: keep },
      imageFiles: await saveImages(imageBuffers),
    });
    pendingIds.push(r.id);
    // ردّ مختصر بطلب صاحب المشروع: الكروب كروب عمل، والتفاصيل مكانها التطبيق.
    lines.push(r.replaced ? `🔄 أُعيدت قراءة الطلبية #${r.id}` : `تم الاستلام والتحليل #${r.id}`);
  }
  const hiddenFrom = forwards.length ? new Set(await managersHiddenBy(user.id).catch(() => [])) : new Set();
  for (const f of forwards) {
    const r = await createOrReplacePending({
      ownerId: f.managerId, data, rows: f.rows,
      payload: { ...basePayload(), rows: f.rows, originUserId: user.id, originName: displayNameOf(user) },
      imageFiles: await saveImages(imageBuffers),
    });
    pendingIds.push(r.id);
    // مخفية عن المدير: تبقى عند المستلم، فلا يقول الردّ إنها حُوِّلت.
    if (hiddenFrom.has(f.managerId)) lines.push(r.replaced ? `🔄 أُعيدت قراءة الطلبية #${r.id}` : `تم الاستلام والتحليل #${r.id}`);
    else lines.push(`${r.replaced ? '🔄' : '↪️'} #${r.id} حُوِّلت لمدير ${f.companyName || 'الشركة'} (${f.managerName}) — ${f.rows.length} صنف`);
  }
  if (forwards.some(f => !hiddenFrom.has(f.managerId)) && !keep.length) lines.unshift('تم الاستلام والتحليل');
  if (Array.isArray(idsOut)) idsOut.push(...pendingIds);
  // سجلّ الصور المحلَّلة (لوحة الماستر): لمن ذهبت الطلبية ومن حُوِّلت له.
  linkInvoiceReadLogs([
    ...(keep.length ? [{ orderId: pendingIds[0], userId: user.id, name: displayNameOf(user), forwarded: false, rows: keep, messageId: storedMessageId(sourceMessageId) }] : []),
    ...forwards.map((f, i) => ({ orderId: pendingIds[(keep.length ? 1 : 0) + i], userId: f.managerId, name: f.managerName, forwarded: true, rows: f.rows, messageId: storedMessageId(sourceMessageId) })),
  ]);
  // الإرسال للمذخر يأخذ الطلبية كاملة (لا مقسّمة على مدراء الأصناف) ولا يؤخّر ردّ البوت.
  // فاتورة مذخر مطبوعة (صورة قُرئ منها رقم فاتورة أو مذخر الترويسة) = بيعٌ جهّزه
  // المذخر فعلاً، لا طلبية تُرسَل إليه — كانت تُنشئ إرسالاً «بانتظار تحديد المذخر»
  // لكل فاتورة مرفوعة (2026-11-02).
  const toDispatch = kind === 'photo' ? rows.filter(r => !r.invoiceNumber && !r.warehouse) : rows;
  // كروب مندوبين بقراءة صامتة (wa_group) = تسجيل مبيعات فقط، لا إرسال للمذاخر
  if (dispatch && toDispatch.length && source !== 'wa_group') {
    createFromBotOrder({ user, pendingId: pendingIds[0] ?? null, rows: toDispatch, source, chatId, repName: repName || senderName });
  }
  return lines.join('\n');
}

/**
 * تقسيم الطابور القائم (طلبيات وصلت قبل خاصية التحويل، أو قبل إسناد ايتم لمدير):
 * يُطبَّق كسولاً عند فتح الشريط مرة واحدة لكل طلبية (payload.routed). المحوَّل
 * يحتفظ بوقت وصوله الأصلي ونسخة من صوره.
 */
const routingInFlight = new Set();
async function routeQueuedOrders(userId) {
  if (routingInFlight.has(userId)) return; // استقصاءان متزامنان لا يحوّلان مرتين
  routingInFlight.add(userId);
  try {
    const user = await prisma.user.findUnique({
      where: { id: userId }, select: { id: true, officeId: true, displayName: true, username: true },
    });
    if (!user?.officeId) return;
    const queued = await prisma.pendingBotOrder.findMany({ where: { userId } });
    for (const q of queued) {
      const payload = q.payload || {};
      if (payload.routed === ROUTE_VERSION || payload.originUserId != null) continue;
      const rows = Array.isArray(payload.rows) ? payload.rows.filter(Boolean) : [];
      // الصفوف المخزّنة قد تكون من قراءة أقدم لم تربط الصنف بكتالوج («Devit 50»،
      // «pandev 20 (5)») فلا يُعرَف مالكه — تُعاد قراءتها وتُحفَظ قبل التقسيم، بنفس
      // ما يفعله getPendingOrder عند الفتح (هناك في الذاكرة فقط).
      await refreshStoredRows(q, rows, user);
      const { keep, forwards } = await splitRowsByOwner(rows, user);
      try {
        const routedLinks = [];
        for (const f of forwards) {
          const created = await createOrReplacePending({
            ownerId: f.managerId,
            data: {
              source: q.source, chatId: q.chatId, chatTitle: q.chatTitle, senderName: q.senderName,
              repName: q.repName, repId: q.repId, kind: q.kind, sourceText: q.sourceText,
              sourceHash: q.sourceHash, createdAt: q.createdAt,
            },
            rows: f.rows,
            payload: { ...payload, rows: f.rows, routed: ROUTE_VERSION, originUserId: user.id, originName: displayNameOf(user) },
            imageFiles: await copyImages(q.imageFiles),
            merge: true,
          });
          routedLinks.push({ orderId: created?.id, userId: f.managerId, name: f.managerName, forwarded: true, rows: f.rows });
        }
        if (keep.length) routedLinks.push({ orderId: q.id, userId: user.id, name: displayNameOf(user), forwarded: false, rows: keep });
        linkInvoiceReadLogs(routedLinks);
        if (forwards.length && !keep.length) {
          await prisma.pendingBotOrder.delete({ where: { id: q.id } });
          await unlinkImages(q.imageFiles);
        } else {
          await prisma.pendingBotOrder.update({
            where: { id: q.id },
            data: { payload: { ...payload, rows: keep, routed: ROUTE_VERSION, textParse: payload.textParse }, rowCount: keep.length },
          });
        }
        if (forwards.length) console.log(`[orders] #${q.id} حُوِّلت: ${forwards.map(f => `${f.managerName}×${f.rows.length}`).join('، ')}`);
      } catch (e) {
        console.error(`[orders] تعذّر تحويل الطلبية #${q.id}:`, e?.message);
      }
    }
  } catch (e) {
    console.error('[orders] تعذّر تحويل الطابور:', e?.message);
  } finally {
    routingInFlight.delete(userId);
  }
}

// [reparse] قراءة مخزَّنة ناقصة (للمراجعة، أو صنف بلا كمية) والمحلّل يحسم النصّ الآن كاملاً
// ⇒ صفوفه تحلّ محلّها. reconcileRowsWithText يُصلح الترويسة فقط ولا يعيد بناء الأصناف
// (كروب الديوانية 2026-11-23: علامة RLM أول «10 قطعة» جعلت الكميات أصنافاً «10 قطعة»).
async function reparseBrokenRows(live, sourceText, payload) {
  const broken = payload?.readBy === 'review' || live.some(r => !(Number(r?.quantity) > 0))
    || live.some(r => !String(r?.pharmacy ?? '').trim()); // [1229] صيدليتان في رسالة قُرئت بلا صيدلية
  if (!broken) return false;
  let parsed = null;
  try { parsed = await parseOrderRowsWithoutAi(sourceText, { todayISO: live.find(r => r?.date)?.date }); }
  catch (e) { console.error('[orders] إعادة القراءة:', e?.message); }
  if (!parsed?.length) return false;
  live.splice(0, live.length, ...parsed);
  return true;
}
// [/reparse]

async function refreshStoredRows(q, rows, user) {
  const payload = q.payload || {};
  try {
    if (rows.length && q.kind === 'text' && q.sourceText && payload.textParse !== TEXT_PARSE_VERSION) {
      if (await reparseBrokenRows(rows, q.sourceText, payload)) payload.readBy = 'parser'; // [reparse]
      const areaBefore = rows.map(r => r.area ?? null);
      await applyTextParse(rows, q.sourceText);
      await enrichRowsFromCatalog(rows, user.id);
      await matchInvoiceCustomers(rows);
      rows.forEach((r, i) => { if (r.area !== areaBefore[i]) r.scientificRep = null; });
      payload.textParse = TEXT_PARSE_VERSION;
    } else {
      const unlinked = rows.filter(r => !r._itemId);
      if (unlinked.length) await enrichRowsFromCatalog(unlinked, user.id);
    }
    if (rows.some(r => !r.scientificRep)) await attachScientificRepGuess(rows, user, { province: await groupProvinceOf(q) });
  } catch (e) {
    console.error(`[orders] تعذّر إعادة قراءة الطلبية #${q.id}:`, e?.message);
  }
}

async function copyImages(imageFiles) {
  const names = [];
  for (const src of toImageList(imageFiles)) {
    const name = `${Date.now()}_${crypto.randomBytes(8).toString('hex')}.jpg`;
    try {
      await fs.copyFile(path.join(BOT_ORDER_IMAGES_DIR, src), path.join(BOT_ORDER_IMAGES_DIR, name));
      names.push(name);
    } catch { /* صورة مفقودة لا تمنع التحويل */ }
  }
  return names;
}

/**
 * الحساب الذي يُحفَظ في ملف كوديشنه صفّ طلبية محوَّلة: يُرجع خريطة
 * pendingOrderId → originUserId للطلبيات المملوكة للمراجِع فقط (فحص الملكية هنا
 * هو ما يسمح للمدير بالكتابة في ملف حساب الكروب — لا غيره).
 */
export async function loadOrderOrigins(reviewerId, ids) {
  const list = [...new Set((ids || []).map(Number).filter(Number.isFinite))];
  if (!reviewerId || !list.length) return new Map();
  const rows = await prisma.pendingBotOrder.findMany({
    where: { AND: [await pendingVisibleWhere(reviewerId), { id: { in: list } }] }, select: { id: true, userId: true, payload: true },
  });
  // غير المحوَّلة تُحفَظ باسم صاحبها (المساعد يحفظ طلبية وليد ⇒ ملف وليد/مكتبه لا ملف المساعد).
  return new Map(rows.map(r => [r.id, Number(r.payload?.originUserId) || r.userId || reviewerId]));
}

/**
 * صفوف طلبية معلَّقة لأمر «كشف» في الكروب. البحث ضمن نفس المحادثة فقط:
 *  1) رقم صريح («كشف 88»)، 2) أرقام #… في ردّ البوت الذي رُدَّ عليه، 3) رسالة
 *  المرسِل التي رُدَّ عليها (payload.sourceMessageId)، 4) وإلا **كل** الطلبيات
 *  المعلَّقة في الكروب (طلب صاحب المشروع: «كشف» وحدها = كل ما لم يُؤكَّد بعد).
 * أجزاء نفس الطلبية المقسومة على عدة مدراء (نفس sourceHash) تُجمَع في جدول واحد.
 * الطلبية المحفوظة (المُستهلَكة) لم تعد في الطابور — يُعاد null.
 * الصفوف تحمل _orderId (لترويسة كل طلبية في الصورة).
 * @returns {Promise<{ ids:number[], rows:any[], all:boolean } | null>}
 */
export async function findPendingOrderForReveal({ chatId, orderId = null, replyToMessageId = null, replyText = '' }) {
  const all = await prisma.pendingBotOrder.findMany({
    where: { chatId: String(chatId) },
    orderBy: { createdAt: 'desc' },
    select: { id: true, sourceHash: true, payload: true, createdAt: true },
  });
  if (!all.length) return null;
  let seed = null;
  if (orderId) seed = all.find(o => o.id === Number(orderId));
  if (!seed && replyText) {
    const ids = [...String(replyText).matchAll(/#(\d+)/g)].map(m => Number(m[1]));
    seed = all.find(o => ids.includes(o.id));
  }
  if (!seed && replyToMessageId) seed = all.find(o => Number(o.payload?.sourceMessageId) === Number(replyToMessageId));
  // رقم غير موجود، أو ردّ على رسالة لا تخصّ طلبية معلَّقة ⇒ لا نخمّن طلبية أخرى.
  if (!seed && (orderId || replyToMessageId)) return null;
  const parts = (seed ? all.filter(o => o.sourceHash === seed.sourceHash) : all).sort((a, b) => a.id - b.id);
  return {
    all: !seed,
    ids: parts.map(o => o.id),
    rows: parts.flatMap(o => (Array.isArray(o.payload?.rows) ? o.payload.rows.filter(Boolean) : [])
      .map(r => ({ ...r, _orderId: o.id }))),
  };
}

/** قائمة خفيفة للشريط — بلا payload.rows (قد تكون عشرات الصفوف). */
export async function listPendingOrders(userId) {
  // تقليم كسول: لا setInterval (لا نفترض عدد نسخ PM2) وidempotent بطبعه.
  const cutoff = new Date(Date.now() - PRUNE_AFTER_DAYS * 86_400_000);
  const stale = await prisma.pendingBotOrder.findMany({
    where: { userId, createdAt: { lt: cutoff } }, select: { id: true, imageFiles: true },
  });
  if (stale.length) {
    await prisma.pendingBotOrder.deleteMany({ where: { id: { in: stale.map(s => s.id) } } });
    for (const s of stale) await unlinkImages(s.imageFiles);
  }

  // صفوف تخصّ ايتمات مدراء الشركات تُحوَّل لهم قبل العرض (مرة لكل طلبية).
  await routeQueuedOrders(userId);
  // المساعد يفتح الطابور قبل صاحبه: نفس التحويل لطابور صاحبه (وإلا رأى صفوفاً قبل توزيعها).
  const owners = await prisma.orderReviewHelper.findMany({ where: { helperId: userId }, select: { ownerId: true } }).catch(() => []);
  for (const { ownerId } of owners) await routeQueuedOrders(ownerId).catch(() => {});

  const rows = await prisma.pendingBotOrder.findMany({
    where: await pendingVisibleWhere(userId),
    orderBy: { createdAt: 'desc' },
    select: {
      id: true, source: true, chatTitle: true, senderName: true, repName: true,
      kind: true, sourceText: true, rowCount: true, imageFiles: true, createdAt: true, payload: true,
      userId: true, user: { select: { displayName: true, username: true } },
    },
  });

  const hiddenByOrigin = new Map();
  for (const o of new Set(rows.map(r => Number(r.payload?.originUserId)).filter(Boolean))) {
    hiddenByOrigin.set(o, new Set(await managersHiddenBy(o)));
  }

  return rows.map(r => ({
    ...r,
    payload: undefined,
    user: undefined,
    // طلبية مدير يراها موظف المكتب: عند من هي.
    ownerName: r.userId !== userId ? displayNameOf(r.user) : null,
    // المستلم لم يوافق على ظهورها عند المدير — يراجعها المستلم.
    hiddenFromOwner: !!hiddenByOrigin.get(Number(r.payload?.originUserId))?.has(r.userId),
    // يحفظها الآن شخص آخر (حجز حيّ).
    claimedBy: claimFresh(r.payload?.claim) && r.payload.claim.by !== userId ? (r.payload.claim.name || 'شخص آخر') : null,
    originName: r.payload?.originUserId ? (r.payload.originName || null) : null,
    readBy: r.payload?.readBy || null,
    imageFiles: undefined,
    imageCount: toImageList(r.imageFiles).length,
    // أول صيدلية للعرض في الشريط بلا تحميل كل الصفوف
    preview: (r.sourceText || '').replace(/\s+/g, ' ').slice(0, 120) || null,
  }));
}

/**
 * طلبية واحدة للمراجعة. يُسطّح payload ويحقن الحقول المساعدة كي يصبح الردّ
 * متوافق الشكل مع ما يبنيه المودال من استخراج طازج — نفس خدعة
 * getPendingVisitsImport في doctors.controller.js التي تجعل مساراً واحداً يخدم
 * طريقَي الدخول بلا تفريع.
 */
export async function getPendingOrder(userId, id) {
  const row = await findVisiblePending(userId, id);
  if (!row) throw new AppError('الطلبية غير موجودة — ربما حُفظت أو أُلغيت.', 404, 'ORDER_NOT_FOUND');
  // سياق الكتالوج والتخمين = صاحب الطلبية (مدير الشركة) لا من يفتحها (موظف المكتب).
  const ownerId = row.userId;
  const payload = row.payload || {};
  const rows = Array.isArray(payload.rows) ? payload.rows : [];
  // محافظة الكروب الحالية — تعيينها من «رقم الكروبات» يشفي الطلبيات المعلَّقة عند فتحها.
  const province = await groupProvinceOf(row);
  // طلبية نصّية قُرئت قبل القراءة الحتمية للنص (2026-10-19) تُعاد قراءتها عند الفتح:
  // ترويسة متعدّدة الأسطر وكمية بين قوسين ← ثم إعادة مطابقة الكتالوج والماستر
  // والمندوب. في الذاكرة فقط كالمطابقة أدناه.
  if (rows.length && row.kind === 'text' && row.sourceText && payload.textParse !== TEXT_PARSE_VERSION) {
    const live = rows.filter(Boolean);
    await reparseBrokenRows(live, row.sourceText, payload); // [reparse]
    const areaBefore = live.map(r => r.area ?? null);
    // النصّ كما هو: الأسطر هي ما يقرأه المحلّل، وparseOrderText يُسقط سطر «طلبية» بنفسه.
    await applyTextParse(live, row.sourceText);
    rows.splice(0, rows.length, ...live); // القراءة قد تحذف صفوفاً (سطر مذاخر قُرئ صنفاً)
    await enrichRowsFromCatalog(live, ownerId);
    await fillAreaFromGroup(live, row.chatTitle, province); // «Basra nasq» ← البصرة (تعرّف لاتيني جديد)
    await matchInvoiceCustomers(live);
    // مندوب خُمِّن من منطقة خاطئة يُمسح ليُعاد تخمينه من المنطقة المصحّحة أدناه.
    live.forEach((r, i) => { if (r.area !== areaBefore[i]) r.scientificRep = null; });
  } else if (rows.length) {
    // المطابقة تُعاد عند كل فتح كي تصل الطلبيةَ المعلَّقة أي عملية دمج مناطق جرت بعد
    // استلامها — في الذاكرة فقط، فالصف المخزَّن لا يتغيّر قبل تأكيد المراجِع.
    const live = rows.filter(Boolean);
    const areaBefore = live.map(r => r.area ?? null);
    // طلبية صورة بكابشن: ترويسة الكابشن تغلب قراءة الصورة (#228) — شفاء المعلَّقة قبل الإصلاح.
    if (row.kind !== 'text' && row.sourceText) {
      await applyTextParse(live, row.sourceText, { headerOnly: true });
      await fillAreaFromGroup(live, row.chatTitle, province); // منطقة مُسحت (بديل مذخر) ← منطقة الكروب
    }
    await matchInvoiceCustomers(live);
    live.forEach((r, i) => { if (r.area !== areaBefore[i] && r._repSource !== 'sender') r.scientificRep = null; });
  }
  const needLink = rows.some(r => r && !r._itemId && String(r.item ?? '').trim());
  const user = rows.length
    ? await prisma.user.findUnique({ where: { id: ownerId }, select: { id: true, officeId: true } })
    : null;
  // ذاكرة التصحيحات: المنطقة/الصيدلية/المذخر كما صحّحها المراجعون سابقاً — قبل تخمين
  // المندوب كي يُخمَّن من المنطقة المصحّحة (في الذاكرة فقط كبقية خطوات الفتح).
  const learnScope = user ? (user.officeId ? `o:${user.officeId}` : `u:${user.id}`) : null;
  if (learnScope) {
    await applyFieldLessons(rows, learnScope);
    // منطقة تغيّرت بالدرس ⇒ مندوب المنطقة القديمة يُعاد تخمينه أدناه
    rows.forEach(r => { if (r?._learned?.area != null && r._repSource !== 'sender') r.scientificRep = null; });
  }
  // صنف بلا ربط (طلبية حُوِّلت من حساب الكروب قبل 2026-10-31 بلا شركة) يُربط
  // بكتالوج المكتب عند الفتح فتظهر شركته وسعره — في الذاكرة فقط.
  if (needLink && user) {
    await linkRowsFromOfficeCatalog(rows, user.officeId)
      .catch(e => console.error('[orders] open link:', e?.message));
  }
  // التخمين يُعاد عند كل فتح — كي تستفيد الطلبيات المعلَّقة من أي تعيين مناطق جديد
  // (أو إصلاح في التخمين) بلا إعادة إرسالها، ويُنفى مندوب مخزَّن لم يعد مؤهَّلاً.
  // كل الصفوف تُمرَّر (لا الفارغة وحدها): المحسومة منها دليل «اتّساق الفاتورة»
  // لبقية أصنافها، والتخمين لا يكتب فوق مندوب مؤهَّل.
  if (user) await attachScientificRepGuess(rows.filter(Boolean), user, { province });
  // اسم المرسل في الكروب يغلب احتياط «التيم ليدر» عند الفتح أيضاً — فتُشفى الطلبيات
  // المعلَّقة التي كُتب فيها القائد قبل هذا الإصلاح (#220، 2026-11-17).
  if (user && row.senderName) {
    await fillRepFromSenderName(rows.filter(Boolean), { user, senderName: row.senderName, chatTitle: row.chatTitle, province });
  }
  // منطقة ما زالت فارغة ← محافظة المندوب (كروب البصرة، 2026-11-19).
  if (user) await fillAreaFromRep(rows.filter(Boolean), { user });
  // المنطقة = اسم المحافظة، والمذخر = اسم قاعدة المذاخر — يشفي المعلَّقة عند الفتح (2026-12-22).
  await canonicalizeOrderHeader(rows, { chatTitle: row.chatTitle, user: user ?? { id: ownerId }, province });
  // درس المندوب (منطقة|صنف) يغلب كل تخمين — المراجِع اختاره صراحةً لنفس الحالة.
  if (learnScope) await applyRepLessons(rows, learnScope);
  unifyMessageRep(rows.filter(Boolean));
  return {
    id: row.id,
    source: row.source,
    kind: row.kind,
    rows,
    extractedAt: payload.extractedAt ?? null,
    repName: row.repName,
    repId: row.repId,
    sourceText: row.sourceText,
    senderName: row.senderName,
    chatTitle: row.chatTitle,
    groupProvince: province ? { id: province.id, name: province.name } : null,
    imageCount: toImageList(row.imageFiles).length,
    createdAt: row.createdAt,
    // طلبية محوَّلة من حساب الكروب: الحفظ في ملف كوديشن ذلك الحساب.
    originUserId: payload.originUserId ?? null,
    originName: payload.originUserId ? (payload.originName || null) : null,
    ownerName: ownerId !== userId
      ? displayNameOf(await prisma.user.findUnique({ where: { id: ownerId }, select: { displayName: true, username: true } }))
      : null,
  };
}

/** مسار صورة على القرص بعد التحقق من ملكية الصف — للبثّ عبر نقطة مصادَقة. */
export async function getPendingOrderImagePath(userId, id, index) {
  const row = await findVisiblePending(userId, id, { imageFiles: true });
  if (!row) throw new AppError('الطلبية غير موجودة أو لا تخصّك.', 404, 'ORDER_NOT_FOUND');
  const names = toImageList(row.imageFiles);
  const name = names[Number(index)];
  if (!name) throw new AppError('الصورة غير موجودة.', 404, 'IMAGE_NOT_FOUND');
  return path.join(BOT_ORDER_IMAGES_DIR, name);
}

/** إلغاء طلبية معلَّقة بلا حفظ أي شيء منها. */
/** يسمّي مرسل طلبية كروب (مندوب بمعرّف بلا رقم) — راجع wa-groups/sender-names.js */
export async function renamePendingSender(userId, id, name) {
  const row = await findVisiblePending(userId, id, { id: true, source: true, chatId: true, senderName: true });
  if (!row) throw new AppError('الطلبية غير موجودة — ربما حُفظت أو أُلغيت.', 404, 'ORDER_NOT_FOUND');
  if (row.source !== 'wa_group') throw new AppError('تسمية المرسل متاحة لطلبيات كروبات واتساب فقط.', 400, 'NOT_WA_GROUP');
  const { renameGroupSender } = await import('../wa-groups/sender-names.js');
  return renameGroupSender({ userId, order: row, name });
}

export async function deletePendingOrder(userId, id) {
  const row = await findVisiblePending(userId, id, { id: true, imageFiles: true, payload: true });
  if (!row) throw new AppError('الطلبية غير موجودة — ربما حُفظت أو أُلغيت.', 404, 'ORDER_NOT_FOUND');
  const c = row.payload?.claim;
  if (claimFresh(c) && c.by !== userId) {
    throw new AppError(`لا يمكن الإلغاء — يحفظها الآن ${c.name || 'شخص آخر'}.`, 409, 'ORDER_CLAIMED');
  }
  await prisma.pendingBotOrder.delete({ where: { id: row.id } });
  await unlinkImages(row.imageFiles);
  return true;
}

/**
 * يُستهلَك الصف بعد حفظ ناجح في insertManualSales — يُستدعى من
 * sales.controller.js. best-effort بالكامل: فشله لا يُسقط نجاح الحفظ.
 */
export async function consumePendingOrder(userId, id) {
  if (!id) return;
  try {
    // الحاجز يستهلك ما حفظه ولو أُخفيت عنه الطلبية أثناء الحفظ — وإلا بقيت وحُفظت مرتين.
    const row = await findVisiblePending(userId, id, { id: true, imageFiles: true })
      ?? await prisma.pendingBotOrder.findFirst({
        where: { id: Number(id), payload: { path: ['claim', 'by'], equals: userId } }, select: { id: true, imageFiles: true },
      });
    if (!row) return;
    await prisma.pendingBotOrder.delete({ where: { id: row.id } });
    await unlinkImages(row.imageFiles);
  } catch (e) {
    console.error('[orders] تعذّر حذف الطلبية المعلَّقة بعد الحفظ:', e?.message);
  }
}
