// ════════════════════════════════════════════════════════════════════════════
// order-text-parse.js — قراءة حتمية لنصّ الطلبية تُصحّح اجتهاد Gemini (نقي: بلا
// DB وبلا ذكاء). اختباره: npm run test:order-text
//
// لماذا؟ طلبيات الكروبات (2026-10-19، كروب «مبيع الكوديشن») تُكتب بترويسة من
// **عدة أسطر** لا بسطر واحد «صيدلية / منطقة» كما افترض البرومبت:
//     الحرية                ← سطر المنطقة (بلا عنوان)
//     ص. العترة             ← سطر الصيدلية (بادئة «ص»)
//     candexil 10 p          ← أسطر الأصناف
//     مذخر الناقوس           ← المذخر (وأحياناً بلا كلمة «مذخر»: «دواء الكندي»)
// فكان الموديل يُسقط المنطقة، أو يدمج سطرين في خانة الصيدلية («الحرية ص. العترة»)،
// أو يُلصق المذخر بالصيدلية («شمس الرواسي دواء الكندي»). والكمية تُكتب بين قوسين
// «pandev 20 (5)» فقرأها الموديل «pandev» بكمية 20 — أي خلط التركيز بالكمية.
//
// القاعدة هنا: ما يقرّره شكل النص بلا لبس (بادئة «ص»، كلمة «مذخر»، «منطقة»،
// كمية بين قوسين) يُقرَّر بالكود ويَغلِب الموديل. ما فيه لبس يُترك للموديل كما كان.
//
// وقاعدة المناطق (السوبر أدمن + أسماؤها المدموجة AreaAlias) دليل حاسم أيضاً: في
// «مدينة الصدر / هيثم عكلة حنو» بلا «ص» السطر الذي هو منطقة مسجّلة هو المنطقة
// والآخر الصيدلية — وتُكتب المنطقة باسمها القانوني («الاورفلي» ← «مدينة الصدر»).
// ════════════════════════════════════════════════════════════════════════════

import { stripTriggerPrefix, hasTriggerWord } from './order-trigger.js';
import { similarity } from '../../lib/fuzzyMatch.js';

// ─── المذاخر المعروفة في بغداد (قائمة صاحب المشروع، 2026-10-19) ─────────────
// الاسم الأول في كل مجموعة هو الاسم القانوني المعروض؛ البقية صيغ مختصرة له.
// تُكمِّلها أسماء دفتر «رصيد المذاخر» من قاعدة البيانات (isKnownWarehouse).
export const KNOWN_WAREHOUSES = [
  ['الناقوس'],
  ['العناية الطبية', 'العناية'],
  ['الفصول الاربعة', 'الفصول'],
  ['طريق السلام'],
  ['طريق اليسر'],
  ['التفاح الاخضر'],
  ['مزايا'],
  ['سنايا'],
  ['اوزون'],
  ['بلاتين'],
  ['مصدر الدواء'],
  ['اسبرين'],
  ['شغف'],
  ['الدواء المتكامل'],
  ['عدن'],
  ['صلالة'],
  ['العربي'],
  ['ارض البنفسج'],
  ['الكندي', 'دواء الكندي'],
];
// تُبنى عند أول استعمال (normKey يعتمد ثوابت مُعرَّفة أسفل الملف).
let warehouseVariants = null;
const getWarehouseVariants = () => (warehouseVariants ??= KNOWN_WAREHOUSES
  .flatMap(([canon, ...alts]) => [canon, ...alts].map(v => ({ canon, words: normKey(v).split(' ') })))
  .sort((a, b) => b.words.length - a.words.length)); // الأطول أولاً: «العناية الطبية» قبل «العناية»

/** هل كلمتان متطابقتان مع سماح بخطأ إملائي بسيط («الناقوص»، «اوزن»)؟ */
// [1221] «امزون» (امازون) مذخر آخر غير «اوزون» — فرقهما حرف واحد (كربلاء 2026-12-21).
const AMAZON_RE = /^امازون$|^امزون$/;
const wordEq = (a, b) => a === b || (AMAZON_RE.test(a) === AMAZON_RE.test(b) && a.length >= 4 && b.length >= 4 && similarity(a, b) >= 0.8);

/**
 * أول مذخر معروف يرد في النص (الأسبق موضعاً يغلب — «إن ذُكر أكثر من مذخر يُختار
 * أول اسم مكتوب»). يُعيد الاسم القانوني أو null.
 * @param {{ whole?: boolean }} [o] whole: النص كلّه يجب أن يكون اسم المذخر (سطر بلا عنوان)
 */
export function findKnownWarehouse(text, { whole = false } = {}) {
  const words = normKey(text).split(' ').filter(Boolean);
  if (!words.length) return null;
  for (let i = 0; i < words.length; i++) {
    for (const w of getWarehouseVariants()) {
      const n = w.words.length;
      if (whole && (i !== 0 || n !== words.length)) continue;
      if (i + n > words.length) continue;
      if (w.words.every((x, j) => wordEq(words[i + j], x))) return w.canon;
    }
  }
  return null;
}

// كلمات تبدأ بها الملاحظة بعد اسم المذخر: «مذخر الناقوس بسبب عدم الانضمام الى ميركاتو».
// «م الضرغام او الخليج او الضامن» (#228): «او» تبدأ بدائل التجهيز — المذخر هو الأول.
const WAREHOUSE_NOTE_RE = /\s+(?:او|أو|والا|وإلا|اذا|إذا|بسبب|لسبب|لعدم|عدم|لان|لأن|لانه|لأنه|كون|حتى|علمود|الى|إلى|ترانزيت|بدل|بدون|حسب|مع|عن طريق|حصرا?ً?|فقط|كامل(?:[ةه]|اً?|ًا)?)(?:\s|$).*$/; // [1201b] «ستوك مذخر الصيدلي كامل»

/**
 * اسم المذخر من ذيل «مذخر …»: المعروف أولاً، وإلا ما قبل أول كلمة ملاحظة وبحدّ ثلاث كلمات.
 */
export function cleanWarehouseName(tail) {
  const t = tidy(tidy(tail).replace(ADDRESSED_PERSON_RE, '')).replace(/^ا\s+(?=[؀-ۿ]{3,})/, 'ا'); // [1221] «ا مزون» ← «امزون»
  if (!t) return null;
  const known = findKnownWarehouse(t);
  if (known) return known;
  // [1216] «م/ستوك الصيدلي كاملاً» ← «الصيدلي»، «مذخر الصيدلي 200» ← «الصيدلي» (الرقم كمية لا اسم).
  const cut = tidy(t.replace(/^ستوك\s+/, '').replace(WAREHOUSE_NOTE_RE, '').replace(/\s+\d+$/, ''));
  return cut ? cut.split(/\s+/).slice(0, 3).join(' ') : null;
}

// [invisible] علامات الاتجاه والتنسيق غير المرئية (RLM/LRM/ZWJ/BOM…) — واتساب يضعها أول بعض
// الأسطر، فلا يطابق «10 قطعة» سطرَ كمية ويصير صنفاً (كروب الديوانية 2026-11-23، Voranex).
const INVISIBLE_RE = /[­؜​-‏‪-‮⁠-⁩﻿]/g;
// [/invisible]
const toLatinDigits = (s) => String(s ?? '').replace(INVISIBLE_RE, '').replace(/[٠-٩]/g, d => String(d.charCodeAt(0) - 0x0660));

/** تطبيع خفيف للمقارنة (لا للعرض). */
export function normKey(s) {
  return toLatinDigits(s)
    .replace(/[أإآٱ]/g, 'ا').replace(/ة/g, 'ه').replace(/ى/g, 'ي')
    .replace(/[ً-ٟـ]/g, '')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .replace(/(^|\s)ال/g, '$1')
    .trim().toLowerCase();
}

const tidy = (s) => String(s ?? '')
  .replace(INVISIBLE_RE, '') // [invisible]
  .replace(/ـ/g, '')
  .replace(/\s+/g, ' ')
  .trim()
  .replace(/^[.,،;:\-–/|]+/, '')
  .replace(/[.,،;:\-–/|]+$/, '')
  .trim();

// [1216] «مستشفى اطياف الموصل / مذخر الدواء الشافي» (الموصل 2026-12-16): الزبون مستشفى/مركز بلا «ص».
const HOSPITAL_RE = /^(?:ال)?(?:مستشفى|مستشفي|مشتشفى|مشتشفي|مستوصف|مركز|مجمع|عياد[ةه])\s+[؀-ۿ]/;
const fixHospital = (t) => t.replace(/^(ال)?مشتشف[ىي]/, '$1مستشفى');
// «مكتب النافع ترنزيت لمستشفى الحسن المجتبى (التركي)» (كربلاء): الوجهة مستشفى.
const TO_HOSPITAL_RE = /(?:^|\s)(?:ل|الى\s+|إلى\s+)(م[سش]تشف[ىي](?:\s+[؀-ۿ]+){1,4})/;
// [1217] «م الامام الحجة» (كربلاء، صاحب المشروع 2026-12-16): بلا أي صيدلية في الرسالة «م» هنا مستشفى —
// فقط لأسماء المستشفيات الظاهرة («الامام …»، «… التعليمي/العام/الجراحي»)، وإلا تبقى «م» مذخراً.
// [1230] «م/القمة الاهلي» (ديالى 2026-12، بتصحيح المراجِع) = مستشفى القمة الاهلي — بهذا الاسم وحده («الرمادي الاهلي» مذخر).
const M_HOSPITAL_RE = /^م(?:\s*[.:：\-/]\s*|\s+)((?:ال)?قم[ةه]\s+(?:ال)?[اأ]هلي[ةه]?|(?:ال)?[اأإ]مام\s+[؀-ۿ\s]+|[؀-ۿ\s]+\s(?:التعليمي|العام|الجراحي|التخصصي|الخيري|للولادة|للاطفال))$/;
// [1217] «مذخر الصيدلي 200» — رقم بعد اسم المذخر (كمية المادة فيه).
const WAREHOUSE_WITH_QTY_RE = new RegExp(String.raw`^(?:ال)?(?:مذخر|مثخر|مدخر|م)(?:\s*[.:：\-/]\s*|\s+)[؀-ۿ][؀-ۿ\s]*?\s*[:=\-–(]*\s*\d+\s*(?:قطع[ةه]?|علب[ةه]?|باكيت|ق|p|pcs|pc|pack)?\s*\)?$`, 'i');
// «الى صيدلية دواء الكندي» (البصرة) أول السطر: الصيدلية — إن لم تُذكر صيدلية غيرها.
const TO_PHARMACY_RE = /^(?:الى|إلى|الي)\s+(?:ال)?صيدلي[ةه]\s+((?:[؀-ۿ]+\s*){1,4})$/;
// «ص السنديان 10 vomibreak»، «ص الفرقدين 200 dydrofem» (الحلة): أول صنف ملتصق بسطر الصيدلية.
const PHARMACY_THEN_ITEM_RE = /^((?:[؀-ۿ]+\s+){1,4})(?=(?:\d+\s*)?[a-z]{3,})(.*\d.*)$/i;
// «على ماده EllE-Digest»، «مادة amikaver»: كلمة تمهيد قبل الاسم اللاتيني.
const ITEM_LEAD_WORD_RE = /^(?:(?:على|علي|ع|عن)\s+)?(?:ال)?(?:ماد[ةه]|[اأ]يتم)\s+(?=[a-z])/i;
// «ص» تُعدّ بادئة فقط متبوعةً بفاصل أو مسافة — وإلا قصّت أول «صباح» أو «صيدلية».
const PH_WORD = String.raw`(?:الصيدلي[ةه]|صيدلي[ةه]|ص)`;
const PH_TAIL = String.raw`(?:\s*[.:：\-/]\s*|\s+)`;
const PHARMACY_LINE_RE = new RegExp(String.raw`^${PH_WORD}${PH_TAIL}(\S.*)$`);
const PHARMACY_THEN_BARE_ITEM_RE = new RegExp(String.raw`^(${PH_WORD}${PH_TAIL}(?:[؀-ۿ]+\s+){1,4})([a-z]{3}[a-z\s.\-]*)$`, 'i'); // [1230]
// [1206] «صيدلي القند» (البصرة): «صيدلي» بلا تاء في أول السطر واسم عربي بعدها.
const PHARMACIST_TYPO_RE = /^صيدلي\s+([؀-ۿ][؀-ۿ\s]*)$/;
// [1206] «صيدلية افاق اليقين / مذخر الدواء الشافي» (الموصل): الصيدلية والمذخر في سطر واحد بفاصل.
const PHARMACY_THEN_WAREHOUSE_RE = new RegExp(String.raw`^${PH_WORD}${PH_TAIL}([؀-ۿ][؀-ۿ\s]*?)\s*[-/–،,|]\s*(?:من\s+)?(?:ال)?(?:مذخر|مثخر|مدخر|م)(?:\s*[.:：\-/]\s*|\s+)(\S.*)$`);
// [1206] «تم السحب من قبل الصيدلية» (كربلاء): الصيدلية سحبت بنفسها — حالة لا ترويسة، ويكفي دليلاً
// على أن السطر العربي الوحيد الآخر («جود كربلاء») هو الصيدلية.
// [1208] «تم التوفير من قبل الصيدلية» (كربلاء) كذلك.
// [1216] «الصيدلية سحبت» (ذي قار): الفعل بعدها.
const PULLED_BY_PHARMACY_RE = /^(?:ال)?صيدلي[ةه]\s+(?:سحبت|استلمت|اخذت|أخذت)(?:ها|ه)?\s*[.!]*$|^(?:تم\s+)?(?:ال)?(?:سحب|تجهيز|استلام|توفير)(?:ها|ه)?\s+(?:(?:ال)?(?:ماد[ةه]|مواد)\s+)?(?:من\s+)?(?:قبل\s+)?(?:ال)?صيدلي[ةه]\s*[.!]*$/;
// [1221] «تم سحب الماده من قبل صيدلية ديماس» (الناصرية 2026-12-21): الصيدلية الساحبة باسمها.
const PULLED_BY_NAMED_RE = /^(?:تم\s+)?(?:ال)?(?:سحب|تجهيز|استلام|توفير)(?:ها|ه)?\s+(?:(?:ال)?(?:ماد[ةه]|مواد)\s+)?(?:من\s+)?قبل\s+(?:ال)?صيدلي[ةه]\s+((?:[؀-ۿ]+\s*){1,4})$/;
// [1221] «د. محمد رحيم الركابي / صيدلية البحر»: الطبيب ثم الصيدلية في سطر واحد.
const DOCTOR_THEN_PHARMACY_RE = /^(?:ال)?(?:دكتور[ةه]?|د)(?:\s*[.:：]\s*|\s+)[؀-ۿ\s.]+?\s*[-/–]\s*(?:ال)?صيدلي[ةه]\s+([؀-ۿ][؀-ۿ\s]*)$/;
// [1221] ملاحظات عربية قصيرة ليست صيدلية ولا منطقة ولا مذخراً: «بعد موافقه دكتور …»، «ودكتور علي كريم»،
// «وكتابه الماده بالاسم»، «كتجربة للمواد».
const LOOSE_NOTE_RE = /^و?(?:(?:بعد|حسب)\s+(?:ال)?موافق[ةه]|(?:ال)?موافق[ةه]\s+(?:ال)?دكتور|كتاب[ةه]\s+(?:ال)?(?:ماد[ةه]|مواد|اسم)|كتجرب[ةه])(?:\s|$)|^ودكتور[ةه]?\s/;
// [1226] «وتم اخذ موافقة ابو بشير» (الأنبار 2026-12-26): ملاحظة موافقة.
const APPROVAL_NOTE_RE = /^و?(?:تم\s+)?[اأ]خذ\s+(?:ال)?موافق[ةه](?:\s|$)/;
// [1226] «اكسباير شهر 4»، «اكسباير 2029/5»، «ملاحظة : اكسباير بعيد حيل»، «exp 4/2027»: تاريخ النفاذ ملاحظة لا صنف.
// سطر فيه كلمة كمية («اكسباير 4 العدد 50») أو اسم لاتيني يبقى للقراءة العادية.
const EXPIRY_NOTE_RE = /^(?:(?:ال)?ملاحظ[ةه]\s*[:：.\-]*\s*)?(?:(?:ال)?(?:[اإأ]كسباير|[اإأ]كسبايير|[اإأ]كسبير|صلاحي[ةه]|نفاذ)(?:ها|ه)?(?=\s|[:：.\-/\d]|$)[^a-z]*|exp(?:iry|ire|ired)?(?:\s+date)?\s*[:：.\-]*\s*\d[\d\s/.\-]*)$/i;
const HAS_COUNT_WORD_RE = /(?:^|\s)(?:ال)?(?:عدد|قطع|علب|باكيت|بايكت|بكيت)/;
// [1226] «مكتب البروج عن طريق مذخر امازون» (كربلاء): الزبون مكتب — إن لم تُذكر صيدلية في الرسالة.
const OFFICE_VIA_WAREHOUSE_RE = /^(?:ال)?مكتب\s+((?:[؀-ۿ]+\s*){1,3})$/;
const VIA_TAIL_RE = /(?:\s+(?:عن\s+طريق|عبر|بواسط[ةه]|ترانزيت|ترنزيت|تجهز|يجهز))+$/;
// [1226] «… م الصادق او  الضامن..10» (الحلة): كمية الصنف في آخر السطر بعد أسماء المذاخر.
const WAREHOUSE_THEN_QTY_RE = /^(.*[؀-ۿ])[\s.…:،,=\-–]*?(\d{1,4}\s*(?:\+\s*\d+\s*)?[a-z؀-ۿ]*)$/i;
// [1221] «… الغالي يريدوها باجر بأسرع وقت وي طلبية ال devit»: جملة استعجال تذكر صنفاً لاتينياً بلا رقم.
const URGENT_NOTE_RE = /(?:^|\s)(?:يريد\S*|باجر|ب[أا]سرع|ضروري|مستعجل[ةه]?)(?:\s|$)/;
// [1221] «العدد 10....بونص 30%»، «العدد 20 ( بونص 50%)» (الأنبار): الكمية وبونصها في سطر واحد.
const QTY_THEN_BONUS_RE = /^([^+]*?\d[^+\d]*?)[\s.(،,\-–/]*((?:ال)?بونص\s*[:：.\-–=]*\s*\d+\s*[%٪]?)\s*\)?$/;
// [1221] «devit-3 50,000 عدد 3 قطع + Vazkor 5 mg عدد 2 قطعة»: صنفان بكميتيهما يفصلهما «+».
const PLUS_BRAND_SPLIT_RE = /\s*\+\s*(?=[a-z]{3,})(?!(?:bonus|bouns|bonos|bonas|free|pcs|psc|pack|box|pkt)(?![a-z]))/i;
// «الحرية ص. العترة»: منطقة ثم «ص» في منتصف السطر.
const EMBEDDED_PHARMACY_RE = new RegExp(String.raw`^(\S.*?)\s+${PH_WORD}${PH_TAIL}(\S.*)$`);
// «مذخر الناقوس»، «من مذخر النور»، «تم التجهيز من مذخر اسبرين»، «المذخر: اوزون».
// [1205] «مثخر ساوة»، «مدخر …» — أخطاء كتابة شائعة لـ«مذخر» (البصرة 2026-12-05).
const WAREHOUSE_LINE_RE = /(?:^|\s)(?:ال)?(?:مذخر|مثخر|مدخر|مزخر|مذاخر|مخزن|مستودع)(?:\s*[:：\-/]\s*|\s+)(\S.*)$/;
const AREA_LINE_RE = /^(?:ال)?منطق[ةه](?:\s*[:：\-/]\s*|\s+)(\S.*)$/;
// «م. الضامن» — «م» وحدها بادئة المذخر في كروبات المحافظات (الديوانية، 2026-11-17).
// تُعدّ بادئة فقط متبوعةً بفاصل أو مسافة، فلا تقصّ أول «منصور» أو «مستشفى».
// «تجهز من م الغدير» (السماوة 2026-12-01): فعل التجهيز و«من» قبل «م» اختياريان.
// [1208] «ترانزيت م. الغدير ⬅️ ص. هالة معن» (الديوانية 2026-12-08): «ترانزيت» قبل «م» — المذخر الغدير.
// [1209] «ترانزيت الشامل» بلا «م/مذخر»: ما بعد «ترانزيت» اسم المذخر — ما لم يكن «ترانزيت الى ص/صيدلية …».
const TRANSIT_WAREHOUSE_RE = /^(?:تم\s+)?(?:ال)?ترانزيت\s+(?!(?:الى|إلى|الي|لل|ل)\s|(?:ل|لل)?(?:ال)?صيدلي|ص(?:\s|[.:/\-]))(?:من\s+)?((?:[؀-ۿ]+\s*){1,4})$/;
const WAREHOUSE_PREFIX_RE = /^(?:(?:ال)?ترانزيت\s+)?(?:(?:تم\s+)?(?:ال)?(?:تجهز|تجهزت|يجهز|تجهيز|جهزت|جهز|سحب)\s+)?(?:(?:ال)?ترانزيت\s+)?(?:من\s+)?م(?:\s*[.:：\-/]\s*|\s+)(\S.*)$/;
// [1201] «Dydrofem tab 20pcs مذخر امازون» (كربلاء 2026-12-01): المذخر في ذيل سطر الصنف اللاتيني.
const ITEM_TAIL_WAREHOUSE_RE = /^(.*[a-z].*?)(?:\s+|\s*\.{2,}\s*)(?:من\s+)?(?:ال)?(?:مذخر|م)(?:\s*[.:：\-/]\s*|\s+)([؀-ۿ].*)$/i;
// [1223] «تم التجهيز ص. نور قاسم كشيش losapres 50/12.5 mg» (ذي قار): الفعل قبل «ص.» المختصرة في سطر
// الصنف — بعد حذفه يقرأ سطر «ص» الصيدلية ثم الصنف (PHARMACY_THEN_ITEM_RE).
const VERB_BEFORE_PH_ABBR_RE = /^(?:تم\s+)?(?:ال)?(?:سحب|تجهيز|توفير|ارسال|إرسال)\s+(?=ص(?:\s*[.:：\-/]\s*|\s+)[؀-ۿ])/;
// [1223] «يرجى تجهيز المذاخر بالمواد التالية ⏎ م اريدو ⏎ … ⏎ م الصيدلي ⏎ …» (النجف): طلب تعزيز ستوك
// المذاخر لا مبيع لصيدلية — يُهمل.
const STOCK_REQUEST_RE = /(?:^|\s)(?:تجهيز|تعزيز|تزويد|تموين|تجهز|عزز|عززو|جهزو)\s+(?:ال)?مذاخر(?:\s|$)|(?:^|\s)(?:يرجى|يرجي|الرجاء|نرجو|ارجو|أرجو)\s+(?:تجهيز|تعزيز|تزويد)\s+(?:ال)?(?:مذخر|م)(?:\s|[.:]|$)|(?:^|\s)تعزيز\s+(?:ال)?(?:ستوك|مخزون)(?:\s|$)/;
// «تم سحب صيدلية السراي» (الناصرية): فعل قبل «صيدلية» ليس منطقة.
const PHARMACY_VERB_RE = /^(?:تم\s+)?(?:ال)?(?:سحب|تجهيز|توفير|ارسال|إرسال)\s+(?=(?:ال)?صيدلي[ةه]\s)/;
// «بونص 50%» أو «بونص 5» سطراً وحده تحت الصنف (الأنبار): النسبة من كمية الصنف.
// [1205] «صيدليه ⏎ سما الامل» (ذي قار): كلمة الصيدلية وحدها والاسم في السطر التالي.
const PHARMACY_LABEL_ONLY_RE = /^(?:ال)?صيدلي[ةه]$/;
// [1205] «وتحويلهن دايركت إلى صيدلية اليوم» (الأنبار): «إلى/من صيدلية …» في جملة ملاحظة لا صيدلية ثانية.
// [1206] «ابو طيبه ابو الصيدلية راح يسحبه» (ذي قار): «ابو/صاحب الصيدلية» = صاحبها، لا صيدلية ثانية.
// [1208] «سيتم التواصل مع الصيدلية لتوفير المادة» (ذي قار): «مع الصيدلية» ملاحظة.
const NOTE_BEFORE_PHARMACY_RE = /(?:^|\s)(?:الى|إلى|لل|من|عن|ب|مع|ابو|أبو|ام|أم|صاحب|مالك|مدير|موظف|دكتور|دكتورة)$/;
// [1212] «بونص. 50 %» (الأنبار 2026-12-09): نقطة/شرطة بعد الكلمة — كان السطر يُقرأ صنفاً جديداً.
const BONUS_LINE_RE = /^(?:ال)?بونص\s*[:：.\-–=]*\s*(\d+)\s*([%٪])?\s*\.?$/;
// [/1201]
// [1201b] «م القمة 50 biogest 200mg» (الحلة 2026-12-01): «م/مذخر» واسم عربي (1–3 كلمات) في **أول**
// سطر الصنف، ثم الكمية أو الاسم اللاتيني.
const ITEM_HEAD_WAREHOUSE_RE = /^(?:من\s+)?(?:ال)?(?:مذخر|م)(?:\s*[.:：\-/]\s*|\s+)((?:[؀-ۿ]+\s+){0,2}[؀-ۿ]+)\s+(?=\d|[a-z])(.*[a-z].*)$/i;
// «اتصال ⏎ +964 780 770 4843» (النجف): رقم هاتف أو كلمة تواصل وحدها — ليست صنفاً ولا ترويسة.
const CONTACT_WORD_RE = /^(?:ال)?(?:اتصال|للاتصال|اتصل|تواصل|للتواصل|رقم|هاتف|موبايل|تلفون)(?:\s*[:：.\-]*\s*\+?[\d\s\-()]*)?$/;
const isPhoneLine = (l) => /^\+?[\d\s\-()]+$/.test(l) && l.replace(/\D/g, '').length >= 9;
// [/1201b]
// «( الدكتور محمد سعيد )»، «د. علي» — الطبيب صاحب الوصفة، ليس صيدلية ولا منطقة ولا مذخراً.
const DOCTOR_LINE_RE = /^\(?\s*(?:ال)?(?:دكتور[ةه]?|طبيب[ةه]?|د)(?:\s*[.:：\-/]\s*|\s+)\S/;
// [1214] «اختصاص اطفال / كلاس B» (السماوة): وصف الطبيب المرسَل إليه — ملاحظة لا صنف (الحرف B لاتيني).
const SPECIALTY_NOTE_RE = /^(?:ال)?(?:اختصاص|تخصص|اخصائي[ةه]?|أخصائي[ةه]?)(?:\s|[.:/]|$)|(?:^|\s)(?:كلاس|class|فئ[ةه])\s*[a-d](?:\s|$)/i;
// سطر عربي محاط بقوسين بلا رقم = ملاحظة («( عاجل )»)، لا ترويسة.
const NOTE_LINE_RE = /^\(\s*[^()\da-z]*\)$/i;
// «@244168991453375» أو «@Ahmed» — إشارة لعضو في الكروب (كلمة واحدة بعد @).
// [1221] إشارتان أو أكثر في السطر نفسه.
const MENTION_LINE_RE = /^(?:@[\p{L}\p{N}_.+-]+\s*)+$/u;
// «ص الكوثر النموذجية م ساوة» (كروب البصرة، 2026-11-23): المذخر ملصق بذيل سطر الصيدلية
// بـ«م»/«مذخر» كلمةً مستقلة. ما قبلها الصيدلية وما بعدها المذخر.
const PHARMACY_TAIL_WAREHOUSE_RE = /^(\S.*?)\s+(?:ال)?(?:م|مذخر)(?:\s*[.:：\-/]\s*|\s+)(\S.*)$/;
// «تم تجهيز صيدلية الفيحاء Amuklavin 625mg» (2026-11-23): الصيدلية في أول سطر الصنف
// قبل أول كلمة لاتينية، وقبلها فعل قصير اختياري («تم تجهيز»). الكلمة الكاملة «صيدلية»
// فقط (لا «ص» وحدها) — وسط جملة عربية «ص» تحتمل غيرها.
// [1216] «… صيدلية اصيل غالب / سوق الشيوخ devit-3 50,000» (ذي قار): منطقة بعد «/» قبل الصنف.
const INLINE_PHARMACY_RE = /^((?:[؀-ۿ]+\s+){0,3}?)(?:ال)?صيدلي[ةه]\s+((?:[؀-ۿ]+\s+){0,3}[؀-ۿ]+)(?:\s*\/\s*((?:[؀-ۿ]+\s+){0,2}[؀-ۿ]+))?\s+(?=[a-z]|\d+\s+[a-z])(.+)$/i; // [1201b] «… الضي 100 Amuklavin»
// [trailing-pharmacy] «vomibreak 100 ص الاريج» (كروب الحلة، 2026-11-27): الصنف أولاً ثم «ص/صيدلية»
// واسم الصيدلية العربي (1–4 كلمات) في **آخر** السطر نفسه. الاسم بعد «ص» عربي خالص بلا أرقام.
// [sentence-order] «… صيدلية نور الزهراء / مركز الدكتور عدنان الطعان»: ذيل بعد «/» (منطقة، أو عيادة تُهمل).
const TRAILING_PHARMACY_RE = /^(.*[a-z].*?)\s+(?:ال)?(?:صيدلي[ةه]|ص)(?:\s*[.:：\-/]\s*|\s+)((?:[؀-ۿ]+\s+){0,3}[؀-ۿ]+)(?:\s*[-/–]\s*((?:[؀-ۿ]+\s+){0,4}[؀-ۿ]+))?$/i;
// [/trailing-pharmacy]
// [sentence-order] رسالة جملة واحدة (ذي قار 2026-12-03): «تم التوفير ١٢ قطعة colastin-L 20 mg صيدلية نور الزهراء /
// مركز الدكتور عدنان الطعان ويتم المتابعة لتوفير أيتم Vazkor بالايام القادمة». فعل التوفير في أولها يُحذف،
// وذيل «ويتم المتابعة …» ملاحظة (الصنف اللاتيني فيه لم يُطلب بعد) فيُقصّ، و«مركز/عيادة الدكتور» بعد «/» ليس منطقة.
const FOLLOWUP_RE = String.raw`و?(?:(?:يتم|سيتم|ستتم|تتم|راح\s+تتم|راح\s+تكون)\s+)?(?:ال)?متابع[ةه](?:\s|$)`;
const FOLLOWUP_TAIL_RE = new RegExp(String.raw`\s+${FOLLOWUP_RE}.*$`);
const FOLLOWUP_LINE_RE = new RegExp(String.raw`^${FOLLOWUP_RE}`);
// [1206] «تم توفير عدد 10 ⏎ devit-3 50,000» (ذي قار): الفعل قبل «عدد N» أيضاً.
const SUPPLY_VERB_RE = /^(?:تم\s+)?(?:ال)?(?:توفير|تجهيز|سحب|ارسال|إرسال|بيع)\s+(?=\d|[a-z]|(?:ال)?عدد\s*\d)/i;
const CLINIC_REF_RE = /^(?:ال)?(?:مركز|عياد[ةه]|مجمع|مستشفى|مستوصف|دكتور[ةه]?|د)(?:\s|[.:]|$)/;
// [/sentence-order]
// [1230] دفعة 163–175 (2027-01-01).
// «5 قطع تم التجهيز»، «وتم توفير 30 قطعه» (ذي قار): الكمية وحالة الطلبية في سطر واحد — تبقى الكمية.
const QTY_STATUS_TAIL_RE = /^(.*\d.*?)\s+و?تم\s+(?:ال)?(?:تجهيز|سحب|توفير|ارسال|إرسال|استلام|توصيل|تسليم)(?:ها|ه)?\s*[.!]*$/;
const QTY_STATUS_HEAD_RE = /^و?(?:تم\s+)?(?:ال)?(?:تجهيز|سحب|توفير|ارسال|إرسال|استلام|توصيل|تسليم)\s+(.*\d.*)$/;
// «مذخر الثريا صيدلية النرجس»، «لمذخر الرواد ترانزيت الى صيدلية الشابندر»: المذخر ثم الصيدلية في سطر واحد.
const WAREHOUSE_THEN_PHARMACY_RE = /^(?:ل|من\s+)?(?:ال)?(?:مذخر|مثخر|مدخر)(?:\s*[:：\-/]\s*|\s+)((?:[؀-ۿ]+\s+){0,2}?[؀-ۿ]+)\s*[-/–,]?\s*(?:\s(?:ترانزيت|ترنزيت)\s+)?(?:(?<=\s)(الى|إلى|الي)\s+)?(?<=[\s\-/–,])صيدلي[ةه]\s+((?:[؀-ۿ]+\s*){1,4})$/;
// «وصيدلية تبارك نور طلبتة من مذخر دجلة …»: الصيدلية ثم فعل الطلب ثم المذخر.
const PHARMACY_ORDERED_RE = /^و?(?:ال)?صيدلي[ةه]\s+((?:[؀-ۿ]+\s+){1,4}?)(?:طلبت|سحبت|اخذت|أخذت|استلمت)[؀-ۿ]*(?:\s+(.*))?$/;
// «مجهز صيدليه راح يطلعها»: من سيُخرج الطلبية — ملاحظة لا صيدلية ثانية.
const PHARMACY_WILL_NOTE_RE = /(?:^|\s)(?:ال)?صيدلي[ةه]\s+(?:راح|رح|سوف|سيتم|هسه|باجر)(?:\s|$)/;
// «… مذخر دجلة ابو طيبة الغالي»: مخاطبة شخص بعد اسم المذخر.
const ADDRESSED_PERSON_RE = /\s+(?:ابو|أبو|ام|أم)\s+[؀-ۿ]+\s+(?:ال)?(?:غالي|عزيز|ورد[ةه]?)(?:\s.*)?$/;
// «تجهز من الرمادي الاهلي او التميز او …» (الأنبار): بدائل تجهيز بلا كلمة «مذخر» — الأول. «او» شرط.
const SUPPLY_FROM_LIST_RE = /^(?:تجهز|يجهز|تجهيز)\s+(?:ترانزيت\s+)?من\s+(?!(?:ال)?(?:مذخر|مثخر|مدخر|م|صيدلي[ةه]|ص)[\s.:/])((?:[؀-ۿ]+\s+){1,3}?)(?:او|أو)\s+[؀-ۿ\s]+$/;
// سهم يفصل حقلين في سطر واحد: «م. الضامن ⬅️ ص. علاء عبد الحسن».
// [1228] «دايركت ⬅️ ص. تسكين» (ديوانية مكتب النسق 2026-12-24): بيع مباشر — تُكتب في خانة المذخر كما هي، لا منطقة.
const DIRECT_LINE_RE = /^داي?ر[يا]?كت$/;
const ARROW_SPLIT_RE = /\s*(?:[←-⇿➡➔➘-➯⬅-⬇⭠-⭯]️?|<-+|-+>|=>)\s*/u;
// «اضافة» وحدها في سطر: المندوب يردّ على طلبية سابقة ويضيف أصنافاً (كربلاء 2026-11-23).
// الصيدلية والمذخر تؤخذ من الرسالة المقتبسة (bot-order-flow) — السطر نفسه ليس ترويسة.
const ADDITION_LINE_RE = /^(?:ال)?(?:[اإأ]ضاف[ةه]|[اإأ]ضافات|زياد[ةه]|تكمل[ةه]|ملحق)(?:\s+(?:على|ع|عل|ل|الى|إلى)(?:\s+\S+){0,2})?\s*[:：.!\-]*$/;
// [arabic-item-qty] «تم التجهيز»، «تم الارسال»، «جاهزة» وحدها في سطر — حالة الطلبية، لا مذخر ولا منطقة.
const STATUS_LINE_RE = /^(?:تم\s+)?(?:ال)?(?:تجهيز|ارسال|إرسال|استلام|توصيل|تسليم|سحب)(?:ها|ه|ة)?\s*[.!]*$|^(?:تم|جاهز[ةه]?)\s*[.!]*$/;
// [/arabic-item-qty]
/** هل في النص سطر «اضافة» (ردّ يضيف أصنافاً لطلبية سابقة)؟ */
export const hasAdditionLine = (text) => toLatinDigits(text).split(/\r?\n/).some(l => ADDITION_LINE_RE.test(tidy(l)));

const HAS_LATIN = /[a-z]/i;
const HAS_DIGIT = /\d/;
// صنف عربي بكمية بالحروف («بانادول علبتين») سطر صنف لا ترويسة.
// [1206] الوحدة في **أول كلمة** فقط: «ابو الصيدلية راح يسحبه» (ذي قار) — «حبه» داخل «يسحبه» جعل الملاحظة صنفاً.
const UNIT_WORD_RE = /(?:^|\s)[وب]?(?:ال)?(?:علب|حبه|حبة|حبتين|حبات|شريط|درزن|دزن|قنين|امبول|أمبول|كرتون|قطع)/;

// كلمات تجعل سطر الذيل ملاحظة/مجاملة لا اسم مذخر («شكراً»، «مستعجل»، «تسليم باجر»).
const TAIL_NOT_WAREHOUSE_RE = /\s(?:شكرا|شكراً|مشكور|مشكورين|رجاء|رجاءا|ارجو|يرجى|مستعجل|عاجل|ضروري|اليوم|غدا|باجر|بكرة|بكره|تحياتي|سلام|السلام|الله|نقد|كاش|دين|آجل|اجل|تسليم|توصيل|مع|بس|فقط|هسة|هسه)\s/;

/** أطول عدد كلمات لسطر ترويسة بلا عنوان — أطول من هذا جملة/تعليق لا اسم مكان. */
const MAX_HEADER_WORDS = 5;

// [1206] ملاحظة عربية بين قوسين داخل سطر صنف أو ممتدّة لأسطر: «Degestrol 30 mg (شرط كل القطع ⏎ عليها ستيكر )»
// (الأنبار). تُحذف — وإلا صار ذيلها صنفاً أخذ كمية الصنف الحقيقي. ما فيه رقم أو لاتيني ليس ملاحظة
// («Potafast (30+3» قوس كمية غير مغلق).
const AR_NOTE_BODY = String.raw`[^()\da-z]*[؀-ۿ][^()\da-z]*`;
const INLINE_PAREN_NOTE_RE = new RegExp(String.raw`\s*\(${AR_NOTE_BODY}\)`, 'gi');
const OPEN_PAREN_NOTE_RE = new RegExp(String.raw`\s*\(${AR_NOTE_BODY}$`, 'i');
const CLOSE_PAREN_NOTE_RE = new RegExp(String.raw`^${AR_NOTE_BODY}\)\s*$`, 'i');
function stripParenNotes(lines) {
  const out = [];
  for (let i = 0; i < lines.length; i++) {
    let l = lines[i];
    if (HAS_LATIN.test(l)) l = tidy(l.replace(INLINE_PAREN_NOTE_RE, ''));
    const open = l.match(OPEN_PAREN_NOTE_RE);
    if (open && HAS_LATIN.test(l.slice(0, open.index))) {
      // يُقصّ الذيل فقط إن أُغلق القوس في أحد السطرين التاليين بسطر ملاحظة.
      const j = [i + 1, i + 2].find(k => k < lines.length && CLOSE_PAREN_NOTE_RE.test(lines[k]));
      if (j != null && lines.slice(i + 1, j).every(x => !HAS_LATIN.test(x) && !HAS_DIGIT.test(x))) {
        out.push(tidy(l.slice(0, open.index)));
        i = j;
        continue;
      }
    }
    if (l) out.push(l);
  }
  return out;
}

/**
 * يصنّف أسطر الطلبية. يُعيد { header, itemLines } حيث header يحمل pharmacy/area/warehouse
 * بثقة حتمية، أو null للحقل الذي لا يقرّره الشكل.
 *
 * @param {string} text
 * @param {{ isKnownWarehouse?: (name:string)=>boolean }} [opts]
 */
export function parseOrderText(text, { isKnownWarehouse: isKnownInDb = () => false, areaOf = () => null } = {}) {
  // سطر بلا عنوان هو مذخر إن كان كلّه اسم مذخر معروف (القائمة الثابتة أو دفتر المذاخر).
  const warehouseOf = (t) => findKnownWarehouse(t, { whole: true }) || (isKnownInDb(t) ? t : null);
  const isKnownWarehouse = (t) => warehouseOf(t) != null;
  const lines = stripParenNotes(toLatinDigits(text).split(/\r?\n/)
    .flatMap(l => l.split(ARROW_SPLIT_RE))
    .map(l => tidy(l)).filter(Boolean)).map(l => { // [1230]
    const q = l.match(QTY_STATUS_TAIL_RE) || l.match(QTY_STATUS_HEAD_RE);
    return q && matchQtyOnly(tidy(q[1])) ? tidy(q[1]) : l;
  });
  // «طلبية» وحدها في سطر، أو ملتصقة بأول سطر الزبون.
  if (lines.length && hasTriggerWord(lines[0])) {
    const rest = tidy(stripTriggerPrefix(lines[0]));
    if (rest) lines[0] = rest; else lines.shift();
  }

  const header = { pharmacy: null, area: null, warehouse: null, pharmacyLines: 0 };
  const itemLines = [];
  const loose = []; // { text, idx } أسطر عربية قصيرة بلا عنوان — منطقة أو مذخر
  let pharmacyIdx = -1;
  let firstItemIdx = -1;

  let lastItemIdx = -1;
  let lastContentIdx = -1; // آخر سطر ذي محتوى (عدا إشارات @)
  // [1201] الصنف الذي ينتظر كميته: يبقى منتظراً عبر أسطر الترويسة («Potafast ⏎ ص X ⏎ 10 ق»)،
  // ويسقط عند أول سطر عربي حرّ. وكمية سبقت صنفها («20 قطعه ⏎ Amuklavin 1g») تنتظره.
  let qtyTarget = -1;
  let pendingQty = null; // { text, idx }
  let pharmacyLabel = false; // [1205]
  let pulledByPharmacy = false; // [1206]
  let mHospital = null; // [1217] { name, idx }
  let toPharmacy = null; // [1216] { name, idx }
  // [/1201]
  let held = null; // [1221] { target, idx }
  let heldNameIdx = -1;
  let direct = false; // [1228]
  const hasPharmacyLine = lines.some(l => PHARMACY_LINE_RE.test(l) || PHARMACY_LABEL_ONLY_RE.test(l));
  const handle = (line, idx) => {
    let m;
    // «@244168991453375» — إشارة واتساب لعضو، ليست صنفاً ولا ترويسة.
    if (MENTION_LINE_RE.test(line)) return;
    if (DIRECT_LINE_RE.test(line)) { direct = true; return; } // [1228]
    if (ADDITION_LINE_RE.test(line)) return;
    if (isPhoneLine(line) || CONTACT_WORD_RE.test(line)) return; // [1201b]
    if ((EXPIRY_NOTE_RE.test(line) && !HAS_COUNT_WORD_RE.test(line)) || APPROVAL_NOTE_RE.test(line)) return; // [1226]
    // [sentence-order]
    if (FOLLOWUP_LINE_RE.test(line)) return;
    line = tidy(line.replace(FOLLOWUP_TAIL_RE, '').replace(SUPPLY_VERB_RE, '')) || line;
    // [/sentence-order]
    // [1221]
    if (HAS_LATIN.test(line)) {
      const parts = line.split(PLUS_BRAND_SPLIT_RE).map(tidy);
      if (parts.length > 1 && parts.every(x => HAS_LATIN.test(x) && parseItemLine(x, { strict: true }))) { parts.forEach(x => handle(x, idx)); return; }
      if (!HAS_DIGIT.test(line) && URGENT_NOTE_RE.test(line) && (line.match(/[؀-ۿ]+/g) || []).length >= 6) return;
    } else {
      if ((m = line.match(PULLED_BY_NAMED_RE)) || (m = line.match(DOCTOR_THEN_PHARMACY_RE))) { handle(`ص ${tidy(m[1])}`, idx); return; }
      if (LOOSE_NOTE_RE.test(line) && !HAS_DIGIT.test(line) && !/صيدلي|مذخر/.test(line)) return;
      if (qtyTarget >= 0 && (m = line.match(QTY_THEN_BONUS_RE)) && matchQtyOnly(m[1])) { handle(tidy(m[1]), idx); handle(tidy(m[2]), idx); return; }
    }
    // [/1221]
    // [1230]
    if (!HAS_LATIN.test(line) && !HAS_DIGIT.test(line)) {
      if ((m = line.match(SUPPLY_FROM_LIST_RE))) { header.warehouse ??= cleanWarehouseName(m[1]); return; }
      if ((m = line.match(PHARMACY_ORDERED_RE))) { handle(`ص ${tidy(m[1])}`, idx); if (m[2]) handle(tidy(m[2]), idx); return; }
      if (PHARMACY_WILL_NOTE_RE.test(line) && !/مذخر/.test(line)) return;
      if ((m = line.match(WAREHOUSE_THEN_PHARMACY_RE)) && !NOTE_BEFORE_PHARMACY_RE.test(tidy(m[1])) && !TAIL_NOT_WAREHOUSE_RE.test(` ${m[3]} `)) {
        header.warehouse ??= cleanWarehouseName(m[1]);
        if (m[2]) toPharmacy ??= { name: tidy(m[3]), idx }; else handle(`ص ${tidy(m[3])}`, idx);
        return;
      }
    } else if (!HAS_DIGIT.test(line) && lines[idx + 1] && matchQtyOnly(lines[idx + 1]) && (m = line.match(PHARMACY_THEN_BARE_ITEM_RE))) {
      // «صيدلية القلب candexil plus ⏎ 5 قطع»: الصنف بلا جرعة في سطر الصيدلية — سطر الكمية تحته يؤكّده.
      handle(tidy(m[1]), idx); handle(tidy(m[2]), idx); return;
    }
    // [/1230]
    if (PULLED_BY_PHARMACY_RE.test(line)) { pulledByPharmacy = true; return; } // [1206]
    if (!HAS_LATIN.test(line) && (m = line.match(PHARMACY_THEN_WAREHOUSE_RE))) { // [1206]
      header.pharmacyLines++;
      if (header.pharmacy == null) { header.pharmacy = tidy(m[1]); pharmacyIdx = idx; }
      header.warehouse ??= cleanWarehouseName(m[2]);
      return;
    }
    if ((m = line.match(PHARMACIST_TYPO_RE)) && !line.match(WAREHOUSE_LINE_RE)) line = `ص ${tidy(m[1])}`; // [1206]
    // [1216] «20pcs صيدلية السدرة» (كربلاء): كمية الصنف أعلاه ثم الترويسة في سطر واحد.
    if ((m = line.match(QTY_THEN_HEADER_RE)) && matchQtyOnly(m[1])) { handle(tidy(m[1]), idx); handle(tidy(m[2]), idx); return; }
    if ((m = line.match(PHARMACY_QTY_BRAND_RE))) { handle(tidy(m[1]), idx); handle(tidy(m[2]), idx); return; } // [1229]
    if ((m = line.match(TO_PHARMACY_RE))) { toPharmacy ??= { name: tidy(m[1]), idx }; return; } // [1216]
    line = line.replace(ITEM_LEAD_WORD_RE, ''); // [1216]
    lastContentIdx = idx;
    // «10 قطعة» وحدها في سطر بعد «Amikavir 5 amp» (كروب الديوانية #220، 2026-11-17):
    // هي كمية الصنف الذي فوقها، و«5 amp» حجم العبوة في اسمه. تُلصق بسطره بين قوسين.
    // [1208] «Devit-3   5000 ⏎ 10 قطع» (ذي قار): الرقم المجرّد في سطر الصنف جرعة حين يليه سطر كمية —
    // قُرئ «5000» كمية فانزاحت كميات ما بعده وضاع الصنف. strict = بلا قواعد الرقم المجرّد.
    if ((m = matchQtyOnly(line)) && qtyTarget >= 0 && qtyTarget === itemLines.length - 1
        && !parseItemLine(itemLines[qtyTarget], { strict: true })) {
      itemLines[qtyTarget] += ` (${m[1]}${m[2] != null ? `+${m[2]}` : ''})`;
      qtyTarget = -1;
      lastItemIdx = idx;
      return;
    }
    // [1201] «Osetron ⏎ عدد 30 ⏎ بونص 50%»: البونص للصنف الأخير (النسبة من كميته).
    if ((m = line.match(BONUS_LINE_RE))) {
      const last = itemLines.length ? parseItemLine(itemLines[itemLines.length - 1]) : null;
      if (last && last.bonus == null) {
        const b = m[2] ? Math.round(last.quantity * Number(m[1]) / 100) : Number(m[1]);
        itemLines[itemLines.length - 1] = `${last.name} (${last.quantity}+${b})`;
      }
      return;
    }
    // [/1201]
    // [1221] «Potafast 50 mg ⏎ ازهار كامل ⏎ 5 قطع» (البصرة): الصنف اللاتيني أعلاه بلا كمية ولا سطر «ص» في
    // الرسالة ⇒ السطر العربي بينهما هو الصيدلية والكمية للصنف.
    if ((m = matchQtyOnly(line)) && held && held.idx === idx - 1 && held.target === itemLines.length - 1) {
      itemLines[held.target] += ` (${m[1]}${m[2] != null ? `+${m[2]}` : ''})`;
      heldNameIdx = held.idx;
      held = null;
      lastItemIdx = idx;
      return;
    }
    // [arabic-item-qty] «ديدروفوم» ⏎ «٣٠ق» (2026-11-23): اسم صنف عربي بلا رقم في سطر وكميته في
    // السطر التالي. كان الاسم يُعدّ ترويسة (منطقة) و«30ق» صنفاً بكمية 0. سطر الكمية الوحيد يجعل
    // السطر العربي فوقه صنفاً — ما لم يكن منطقة مسجّلة أو مذخراً معروفاً أو جملة.
    if ((m = matchQtyOnly(line)) && loose.length && loose[loose.length - 1].idx === idx - 1) {
      const prev = loose[loose.length - 1];
      if (prev.text.split(/\s+/).length <= 3 && !areaOf(prev.text) && !isKnownWarehouse(prev.text)
          && !TAIL_NOT_WAREHOUSE_RE.test(` ${prev.text} `)) {
        loose.pop();
        itemLines.push(`${prev.text} (${m[1]}${m[2] != null ? `+${m[2]}` : ''})`);
        if (firstItemIdx < 0) firstItemIdx = prev.idx;
        lastItemIdx = idx;
        return;
      }
    }
    // [/arabic-item-qty]
    // [1201] كمية وحدها قبل أن يُكتب صنفها — تنتظر سطر الصنف التالي.
    if ((m = matchQtyOnly(line)) && pendingQty == null) {
      pendingQty = { text: `${m[1]}${m[2] != null ? `+${m[2]}` : ''}`, raw: wordQty(line), idx };
      return;
    }
    if (!HAS_LATIN.test(line)) line = line.replace(PHARMACY_VERB_RE, ''); // اللاتيني لـINLINE_PHARMACY_RE
    else line = line.replace(VERB_BEFORE_PH_ABBR_RE, ''); // [1223]
    if (HAS_LATIN.test(line) && (m = line.match(ITEM_HEAD_WAREHOUSE_RE))) { // [1201b]
      header.warehouse ??= cleanWarehouseName(m[1]);
      line = tidy(m[2]);
    }
    if (HAS_LATIN.test(line) && (m = line.match(ITEM_TAIL_WAREHOUSE_RE)) && !HAS_LATIN.test(m[2])) {
      let wh = m[2];
      line = tidy(m[1]);
      const q = wh.match(WAREHOUSE_THEN_QTY_RE); // [1226]
      const qty = q && matchQtyOnly(q[2]);
      if (qty) {
        wh = q[1];
        if (!parseItemLine(line)) line += ` (${qty[1]}${qty[2] != null ? `+${qty[2]}` : ''})`;
      }
      header.warehouse ??= cleanWarehouseName(wh);
    }
    // [/1201]
    if ((m = line.match(WAREHOUSE_LINE_RE)) && !HAS_LATIN.test(line)) {
      // «تجهز ترانزيت من مذخر الناقوس بسبب عدم الانضمام…» ← «الناقوس» فقط.
      header.warehouse ??= cleanWarehouseName(m[1]);
      // [1208] ما قبل «مذخر» في السطر نفسه: «صيدلية الفستق مذخر امازون» (كربلاء) — الصيدلية؛
      // «قطعة وحدة من مذخر الرواد» (الحلة) — كمية الصنف أعلاه. غيرهما («تجهز ترانزيت من») يُهمل.
      const pre = tidy(line.slice(0, m.index).replace(/\s+(?:من|و)$/, ''));
      // [1216] «مستشفى اطياف / مذخر الدواء الشافي»: الزبون المستشفى.
      if (HOSPITAL_RE.test(pre) && header.pharmacy == null) {
        header.pharmacyLines++; header.pharmacy = fixHospital(pre); pharmacyIdx = idx;
        return;
      }
      const office = pre.replace(VIA_TAIL_RE, '').match(OFFICE_VIA_WAREHOUSE_RE); // [1226]
      if (office) { toPharmacy ??= { name: tidy(office[1]), idx }; return; }
      if (pre && (matchQtyOnly(pre) || PHARMACY_LINE_RE.test(pre))) handle(pre, idx);
      return;
    }
    // «م. الضامن ص. علاء» في سطر واحد بلا سهم يكمل لفرع «ص» المضمَّنة أدناه.
    if (!HAS_LATIN.test(line) && !HAS_DIGIT.test(line) && (m = line.match(WAREHOUSE_PREFIX_RE))
        && !EMBEDDED_PHARMACY_RE.test(line)) {
      const h = line.match(M_HOSPITAL_RE); // [1217]
      if (h && header.warehouse == null && !isKnownWarehouse(tidy(h[1]))) mHospital ??= { name: `مستشفى ${tidy(h[1])}`, idx };
      header.warehouse ??= cleanWarehouseName(m[1]);
      return;
    }
    // [1209] «ترانزيت الشامل» (النجف): خرجت الطلبية من مذخر الشامل — المذخر «الشامل» وحده.
    if (!HAS_LATIN.test(line) && !HAS_DIGIT.test(line) && (m = line.match(TRANSIT_WAREHOUSE_RE))) {
      header.warehouse ??= cleanWarehouseName(m[1]);
      return;
    }
    if (!HAS_LATIN.test(line) && (DOCTOR_LINE_RE.test(line) || NOTE_LINE_RE.test(line))) return;
    if (SPECIALTY_NOTE_RE.test(line)) return; // [1214]
    if (STATUS_LINE_RE.test(line)) return; // [arabic-item-qty]
    // [1205] «صيدليه» وحدها: السطر العربي التالي (بلا رقم ولا لاتيني) هو اسمها.
    if (PHARMACY_LABEL_ONLY_RE.test(line)) { pharmacyLabel = true; return; }
    if (pharmacyLabel) {
      pharmacyLabel = false;
      if (!HAS_LATIN.test(line) && !HAS_DIGIT.test(line)) line = `ص ${line}`;
    }
    // [/1205]
    if ((m = line.match(PHARMACY_LINE_RE))) {
      const pi = m[1].match(PHARMACY_THEN_ITEM_RE); // [1216]
      if (pi) { handle(`ص ${tidy(pi[1])}`, idx); handle(tidy(pi[2]), idx); return; }
      // [1208] «صيدلية السراي 10 قطع» (ذي قار): كمية الصنف أعلاه في ذيل سطر الصيدلية — ليست من اسمها.
      const qt = HAS_LATIN.test(m[1]) ? null : wordQty(tidy(m[1])).match(PHARMACY_QTY_TAIL_RE);
      let ph = qt ? tidy(qt[1]) : tidy(m[1]);
      const wh = HAS_LATIN.test(ph) || HAS_DIGIT.test(ph) ? null : ph.match(PHARMACY_TAIL_WAREHOUSE_RE);
      if (wh) { ph = tidy(wh[1]); header.warehouse ??= cleanWarehouseName(wh[2]); }
      // [1209] «صيدليه الجوهره» مكرّرة أول الرسالة وآخرها (ذي قار): الاسم نفسه ليس صيدلية ثانية.
      if (header.pharmacy == null) { header.pharmacyLines++; header.pharmacy = ph; pharmacyIdx = idx; }
      else if (normKey(ph) !== normKey(header.pharmacy)) header.pharmacyLines++;
      if (qt) handle(qt[2], idx);
      return;
    }
    // «تم تجهيز صيدلية الفيحاء Amuklavin 625mg» ⏎ «عدد 50»: الصيدلية ترويسة والباقي صنف.
    if ((m = line.match(INLINE_PHARMACY_RE)) && !HAS_DIGIT.test(m[1] + m[2])) {
      header.pharmacyLines++;
      if (header.pharmacy == null) { header.pharmacy = tidy(m[2]); pharmacyIdx = idx; }
      if (m[3] && !CLINIC_REF_RE.test(m[3])) header.area ??= tidy(m[3]); // [1216]
      line = tidy(m[4]);
    }
    // [trailing-pharmacy]
    if ((m = line.match(TRAILING_PHARMACY_RE)) && !NOTE_BEFORE_PHARMACY_RE.test(m[1])) { // [1208] «… مع الصيدلية لتوفير المادة»
      header.pharmacyLines++;
      if (header.pharmacy == null) {
        let ph = tidy(m[2]);
        const wh = ph.match(PHARMACY_TAIL_WAREHOUSE_RE);
        if (wh) { ph = tidy(wh[1]); header.warehouse ??= cleanWarehouseName(wh[2]); }
        header.pharmacy = ph; pharmacyIdx = idx;
        if (m[3] && !CLINIC_REF_RE.test(m[3])) header.area ??= tidy(m[3]); // [sentence-order]
      }
      line = tidy(m[1]);
    }
    // [/trailing-pharmacy]
    if ((m = line.match(AREA_LINE_RE))) {
      header.area ??= tidy(m[1]);
      return;
    }
    // [1216] «… ترنزيت لمستشفى الحسن المجتبى (التركي)»
    if (!HAS_LATIN.test(line) && !HAS_DIGIT.test(line) && (m = line.match(TO_HOSPITAL_RE))) {
      toPharmacy ??= { name: fixHospital(tidy(m[1])), idx };
      return;
    }
    // [1209] «ابو طيبة الغالي ضروري تطلع الطلبية كاملة ٣٠ قطعة سوا» (ذي قار): جملة عربية طويلة أو بكلمة
    // ملاحظة — ليست صنفاً ولو فيها رقم ووحدة (صارت صنفاً بكمية 30 وانفصل عنها Azitro).
    if (!HAS_LATIN.test(line) && (HAS_DIGIT.test(line) || UNIT_WORD_RE.test(line))
        && (line.split(/\s+/).length >= 6 || ARABIC_NOTE_WORD_RE.test(line))) { qtyTarget = -1; return; }
    if (HAS_LATIN.test(line) || HAS_DIGIT.test(line) || UNIT_WORD_RE.test(line)) {
      if (firstItemIdx < 0) firstItemIdx = idx;
      // [1201] كمية سبقته في سطر وحدها
      if (pendingQty) {
        if (!parseItemLine(line)) line = `${line} (${pendingQty.text})`;
        else itemLines.push(pendingQty.raw); // الصنف له كميته — السطر يبقى في مكانه
        pendingQty = null;
      }
      itemLines.push(line);
      qtyTarget = itemLines.length - 1;
      lastItemIdx = idx;
      return;
    }
    if ((m = line.match(EMBEDDED_PHARMACY_RE)) && NOTE_BEFORE_PHARMACY_RE.test(m[1])) return; // [1205]
    if ((m = line.match(EMBEDDED_PHARMACY_RE)) && m[1].split(/\s+/).length <= 4) {
      header.pharmacyLines++;
      if (header.pharmacy == null) {
        header.pharmacy = tidy(m[2]);
        // «م. الضامن ص. علاء» بلا سهم: ما قبل «ص» مذخر لا منطقة.
        const wh = tidy(m[1]).match(WAREHOUSE_PREFIX_RE);
        if (wh) header.warehouse ??= cleanWarehouseName(wh[1]);
        else header.area ??= tidy(m[1]);
        pharmacyIdx = idx;
      }
      return;
    }
    // [1214] «١ق ⏎ بليداسيز» (ذي قار): كمية وحدها ثم اسم صنف عربي في السطر التالي — كان الاسم يُعدّ منطقة.
    if (pendingQty && pendingQty.idx === idx - 1 && !HAS_DIGIT.test(line) && line.split(/\s+/).length <= 3
        && !areaOf(line) && !isKnownWarehouse(line) && !TAIL_NOT_WAREHOUSE_RE.test(` ${line} `)) {
      if (firstItemIdx < 0) firstItemIdx = idx;
      itemLines.push(`${line} (${pendingQty.text})`);
      pendingQty = null;
      lastItemIdx = idx;
      return;
    }
    // [/1214]
    // [1221]
    held = qtyTarget >= 0 && qtyTarget === itemLines.length - 1 && header.pharmacy == null && !hasPharmacyLine
      && HAS_LATIN.test(itemLines[qtyTarget]) && !parseItemLine(itemLines[qtyTarget], { strict: true })
      && line.split(/\s+/).length <= 4 && !LOOSE_NOT_PHARMACY_RE.test(line) && !areaOf(line) && !isKnownWarehouse(line)
      ? { target: qtyTarget, idx } : null;
    qtyTarget = -1; // [1201] سطر عربي حرّ يقطع انتظار الكمية
    if (line.split(/\s+/).length <= MAX_HEADER_WORDS) loose.push({ text: line, idx });
  };
  lines.forEach(handle);
  // [1201] كمية لم يأتِ بعدها صنف: تبقى سطراً كما كانت (يراها المراجِع).
  if (pendingQty) itemLines.push(pendingQty.raw);

  if (toPharmacy && header.pharmacy == null && header.pharmacyLines === 0) { // [1216]
    header.pharmacy = toPharmacy.name; header.pharmacyLines = 1; pharmacyIdx = toPharmacy.idx;
  }

  // [1201] بلا «ص» والمذخر مُعلَّم: سطر عربي حرّ **وحيد** (ليس منطقة ولا ملاحظة ولا المذخر نفسه)
  // هو الصيدلية — «مركز روما لزراعه الشعر»، «م. الضامن ⬅️ هديل»، «ابن حيان ⏎ مذخر الراية».
  // [1208] «Ziver 10p ⏎ العقيق» (كربلاء، صاحب المشروع: «بعض الأحيان لا تُذكر ص أو صيدلية قبل الاسم»):
  // بلا مذخر أيضاً — السطر العربي القصير الوحيد (ليس منطقة ولا مذخراً معروفاً ولا جملة) هو الصيدلية.
  const looseOnly = !header.warehouse && !pulledByPharmacy;
  if (header.pharmacy == null && header.pharmacyLines === 0 && itemLines.length) {
    const sameWh = (t) => { const w = warehouseOf(t); return w != null && (looseOnly || normKey(w) === normKey(header.warehouse)); };
    const cands = loose.filter(l => !areaOf(l.text) && !sameWh(l.text) && !TAIL_NOT_WAREHOUSE_RE.test(` ${l.text} `)
      && (!looseOnly || (l.text.split(/\s+/).length <= 4 && !LOOSE_NOT_PHARMACY_RE.test(l.text))));
    // «سر الدواء/ الحارثية» بفاصل: صيدلية ومنطقة أم العكس؟ يبقى للموديل كما كان.
    if (cands.length === 1 && !/[-/–]/.test(cands[0].text)) {
      header.pharmacy = cands[0].text;
      header.pharmacyLines = 1;
      pharmacyIdx = cands[0].idx;
      loose.splice(loose.indexOf(cands[0]), 1);
    } else if (looseOnly && cands.length === 2 && lastItemIdx >= 0
        && cands.every(l => (l.idx > lastItemIdx || l.idx === heldNameIdx) && !/[-/–]/.test(l.text))
        && (cands[1].idx === cands[0].idx + 1 || cands[0].idx === heldNameIdx) && cands[1].idx === lastContentIdx) {
      // [1211] «Ziver ⏎ 10p ⏎ نور الصباح ⏎ هورمان» (2026-12-09): سطران عربيان بلا عنوان بعد الأصناف
      // في ذيل الرسالة = الصيدلية ثم المذخر (الترتيب الغالب: ص ثم م).
      header.pharmacy = cands[0].text;
      header.pharmacyLines = 1;
      pharmacyIdx = cands[0].idx;
      header.warehouse = cleanWarehouseName(cands[1].text) || cands[1].text;
      loose.splice(loose.indexOf(cands[1]), 1);
      loose.splice(loose.indexOf(cands[0]), 1);
    }
  }
  // [/1201]

  // «ص النور / الكرخ» في سطر واحد: الذيل بعد الفاصل منطقة.
  if (header.pharmacy) {
    const sep = header.pharmacy.match(/^(.*\S)\s*[-/–]\s*(\S.*)$/);
    if (sep && sep[2].split(/\s+/).length <= 4) {
      header.pharmacy = tidy(sep[1]);
      // [1206] «ص وسام كاطع/مستشفى المجر الاهلي»: مستشفى/عيادة بعد الفاصل ليست منطقة.
      if (!CLINIC_REF_RE.test(tidy(sep[2]))) header.area ??= tidy(sep[2]);
    }
  }

  // الأسطر بلا عنوان قبل أول صنف (عدا المذاخر المعروفة).
  const inHeader = (l) => firstItemIdx < 0 || l.idx < firstItemIdx;
  const headerLoose = loose.filter(l => !isKnownWarehouse(l.text) && inHeader(l));

  // بلا سطر «ص»: سطر هو منطقة مسجّلة + سطر واحد غيره ⇒ ذاك الآخر هو الصيدلية.
  // أكثر من سطر غير منطقة = لبس (صيدلية؟ مذخر؟) فيبقى القرار للموديل.
  if (header.pharmacy == null && header.pharmacyLines === 0) {
    const areaLines = headerLoose.filter(l => areaOf(l.text));
    const others = headerLoose.filter(l => !areaOf(l.text));
    if (areaLines.length >= 1 && others.length === 1) {
      header.area ??= areaOf(areaLines[0].text);
      header.pharmacy = others[0].text;
      header.pharmacyLines = 1;
      pharmacyIdx = others[0].idx;
      // السطر صار صيدلية — لا يُعاد عدّه منطقة/مذخراً أدناه.
      loose.splice(loose.indexOf(others[0]), 1);
    }
  }

  // الأسطر بلا عنوان لا تُحسَم إلا بوجود سطر صيدلية مُعلَّم — بدونه لا نعرف أيّها
  // الصيدلية وأيّها المنطقة، فنترك القرار للموديل كما كان.
  if (header.pharmacy && header.pharmacyLines === 1) {
    for (const { text: t } of loose.filter(l => isKnownWarehouse(l.text))) header.warehouse ??= warehouseOf(t);
    // الأسطر بعد أول صنف لا تُعدّ ترويسة (قد تكون صنفاً عربياً بلا كمية أو تعليقاً)
    // — المذخر هناك يُعرف بكلمة «مذخر» أو بقائمة المذاخر المعروفة فقط.
    const rest = loose.filter(l => !isKnownWarehouse(l.text) && inHeader(l) && !(header.area && areaOf(l.text) === header.area));
    // المنطقة: سطر هو منطقة مسجّلة أولاً، ثم سطر قبل سطر الصيدلية (الشكل الغالب)،
    // ثم سطر بعده.
    const known = rest.filter(l => areaOf(l.text));
    const before = rest.filter(l => l.idx < pharmacyIdx && !known.includes(l));
    const after = rest.filter(l => l.idx > pharmacyIdx && !known.includes(l));
    const leftovers = [];
    for (const l of [...known, ...before, ...after]) {
      if (header.area == null) header.area = areaOf(l.text) || l.text;
      else leftovers.push(l);
    }
    // المنطقة والصيدلية محسومتان بعناوين ⇒ السطر الباقي الوحيد هو المذخر
    // («ص شمس الرواسي / دواء الكندي / منطقة الامين»).
    if (header.warehouse == null && leftovers.length === 1) header.warehouse = leftovers[0].text;
    // **آخر سطر** في الرسالة، عربي قصير بعد الأصناف وبلا «مذخر/م» = اسم المذخر («سيادة»
    // في ذيل طلبية كروب Basra nasq، 2026-11-18، بتأكيد صاحب المشروع). ليس منطقة مسجّلة
    // ولا عبارة مجاملة/ملاحظة. ثمنه: صنف عربي بلا كمية في آخر سطر يُقرأ مذخراً — يراه المراجِع.
    if (header.warehouse == null && lastItemIdx >= 0) {
      const tail = loose.find(l => l.idx === lastContentIdx && l.idx > lastItemIdx && !isKnownWarehouse(l.text)
        && l.text.split(/\s+/).length <= 3 && !areaOf(l.text) && !TAIL_NOT_WAREHOUSE_RE.test(` ${l.text} `));
      if (tail) header.warehouse = cleanWarehouseName(tail.text) || tail.text;
    }
  }

  // [1217] لا صيدلية في الرسالة ⇒ «م الامام الحجة» هي الزبون (مستشفى) لا المذخر.
  if (mHospital && header.pharmacy == null && header.pharmacyLines === 0) {
    header.pharmacy = mHospital.name; header.pharmacyLines = 1; header.warehouse = null;
  }

  // [1228] مذخر مكتوب صراحةً يغلب «دايركت».
  if (direct) header.warehouse ??= 'دايركت';

  // المنطقة باسمها القانوني في السوبر أدمن (والمدموجة باسم ما دُمجت تحته).
  if (header.area) header.area = areaOf(header.area) || header.area;

  if (header.pharmacyLines > 1) {
    // أكثر من صيدلية في رسالة واحدة: لا نعرف أي صنف لأيّها — الموديل يقرّر.
    header.pharmacy = null; header.area = null;
  }
  return { header, itemLines };
}

// [1210] رسالة واحدة بطلبيتين لصيدليتين (واسط 2026-12-09):
//   «صيدلية / مريم ⏎ Sciomir 6amp 5+1 ⏎ مذخر الكوت ⏎⏎ ص / الضفاف ⏎ Daytrix 1g IV 10+1 ⏎ مذخر الكوت»
// كانت تُقرأ «صيدليتان ⇒ لا حسم» فتضيع الصيدلية. تُقطع الرسالة عند بداية كل طلبية: سطر صيدلية
// جديد بعد أن اكتملت طلبية (صيدلية + صنف) قبله، أو — إن كانت الصيدلية تُكتب بعد الأصناف — سطر صنف
// بعد أن اكتملت. يُعيد مقاطع النصّ، أو null إن لم تكن الرسالة كذلك أو لم يحسم كل مقطع صيدلية وأصنافاً.
/**
 * [1211] طلبية **مذخر** لا مندوب (السماوة 2026-12-09، «علاء غازي سماوه»: «مذخر الرافدين» في الرأس ثم
 * قائمة أصناف عربية طويلة «… عدد 10 باكيت» بلا صيدلية). صاحب المشروع: «مثل هكذا طلبية تهمل».
 * بلا سطر صيدلية، و: 10 أصناف فأكثر، أو 6 فأكثر أغلبها بأسماء عربية (المندوب يكتب العلامات لاتينية).
 */
export function isWarehouseStockList(text, opts = {}) {
  const { header, itemLines } = parseOrderText(text, opts);
  if (header.pharmacy || header.pharmacyLines > 0) return false;
  // [1223] طلب تعزيز صريح، أو مذخران فأكثر لكلٍّ أصنافه تحته («م اريدو ⏎ أصناف ⏎ م الصيدلي ⏎ أصناف»).
  const flat = toLatinDigits(text).split(/\r?\n/).map(tidy).filter(Boolean);
  if (itemLines.length && flat.some(l => STOCK_REQUEST_RE.test(l))) return true;
  let groups = 0, open = false;
  for (const l of flat) {
    const isWh = !HAS_LATIN.test(l) && !HAS_DIGIT.test(l) && (WAREHOUSE_PREFIX_RE.test(l) || /^(?:ال)?(?:مذخر|مثخر|مدخر)(?:\s|[.:])/.test(l));
    if (isWh) { open = true; continue; }
    if (open && HAS_LATIN.test(l) && HAS_DIGIT.test(l)) { groups++; open = false; }
  }
  if (groups >= 2) return true;
  // [1217] «amikaver ⏎ مذخر الصيدلي 200 ⏎ مذخر الوافي 100 …» (النجف، صاحب المشروع 2026-12-16): كمية المادة
  // في كل مذخر = ستوك لا طلبية. إن عُدّلت الرسالة وأُضيفت صيدلية تُقرأ طلبية (الفحص أعلاه).
  const stockLines = toLatinDigits(text).split(/\r?\n/).filter(l => WAREHOUSE_WITH_QTY_RE.test(tidy(l)));
  if (stockLines.length >= 2) return true;
  if (itemLines.length >= 10) return true;
  if (itemLines.length < 6) return false;
  const arabic = itemLines.filter(l => !HAS_LATIN.test(l)).length;
  return arabic / itemLines.length >= 0.6;
}

export function splitMultiPharmacyText(text, opts = {}) {
  const whole = parseOrderText(text, opts);
  if (whole.header.pharmacyLines < 2) return null;
  const kindOf = (l) => {
    const t = tidy(toLatinDigits(l));
    if (!t || MENTION_LINE_RE.test(t) || matchQtyOnly(t)) return 'other';
    const p = parseOrderText(t, opts);
    // [1229] «١٠ قطع Monodoks صيدلية شط العرب» (ذي قار 2026-12-30): الصنف وصيدليته في سطر واحد.
    if (p.header.pharmacy && p.itemLines.length && HAS_LATIN.test(t)) return PHARMACY_LINE_RE.test(t) ? 'phItem' : 'itemPh';
    if (p.header.pharmacyLines > 0 || PHARMACY_LABEL_ONLY_RE.test(t)) return 'ph';
    return p.itemLines.length && HAS_LATIN.test(t) ? 'item' : 'other';
  };
  const segs = [];
  let cur = [], hasPh = false, hasItem = false, phAfterItem = false;
  let afterItemPh = false, unsure = false; // [1229]
  const cut = () => { if (cur.some(l => tidy(l))) segs.push(cur.join('\n')); cur = []; hasPh = hasItem = phAfterItem = false; };
  for (const line of String(text).split(/\r?\n/)) {
    const k = kindOf(line);
    if (k === 'phItem' || k === 'itemPh') { // [1229]
      if (unsure) return null; // صنف وحده بين سطرين كهذين: لأي صيدلية؟ لا نحسم
      if (hasPh && hasItem) cut();
      hasPh = hasItem = true;
      afterItemPh = k === 'itemPh';
      cur.push(line);
      continue;
    }
    if (k === 'item' && afterItemPh) unsure = true;
    if (k === 'ph') { afterItemPh = unsure = false; }
    if (k === 'ph') {
      if (hasPh && hasItem && !phAfterItem) cut();
      if (hasItem) phAfterItem = true;
      hasPh = true;
    } else if (k === 'item') {
      if (hasPh && hasItem && phAfterItem) cut();
      hasItem = true;
    }
    cur.push(line);
  }
  cut();
  if (segs.length < 2) return null;
  const ok = segs.every(s => { const p = parseOrderText(s, opts); return p.header.pharmacy && p.header.pharmacyLines === 1 && p.itemLines.length; });
  return ok ? segs : null;
}
// [/1210]

// ─── أسطر الأصناف ───────────────────────────────────────────────────────────
// «ق» = قطعة («Nasomista 20 ق»، كروب الديوانية 2026-11-17).
// «عدد 10» سطراً وحده تحت الصنف (كروب Basra nasq، 2026-11-18).
// «باكيت» = علبة («Osteron 8mg / 4ml / 5 باكيت»، ذي قار 2026-11-23).
const COUNT_UNIT = String.raw`(?:p|pc|pcs|psc|pk|pkt|pack|packs|box|boxes|(?:ال)?عدد|العد|ع|علب[ةه]?|علب|حب[ةه]|حبات|شريط|قطع[ةه]?|باكيت(?:ات)?|بايكت|بكيت|باكت|بكت|امبول(?:[ةه]|ات)?|قنين[ةه]|ق)`;
// سطر كمية وحده: «10 قطعة»، «(10)»، «10+2 علبة»، «10».
// والوحدة قبل الرقم «ع 10» (#228).
// [1209] «5p + 1p» — وحدة بعد الكمية وبعد البونص كليهما (كربلاء).
const QTY_ONLY_RE = new RegExp(String.raw`^\(?\s*(?:${COUNT_UNIT}\s*)?(\d+)\s*(?:${COUNT_UNIT}\s*)?(?:\+\s*(\d+)\s*)?${COUNT_UNIT}?\s*\)?$`, 'i');
// [1209] «5p + 1pبونص»، «بونص 5p + 1p» (كربلاء 2026-12-09): كلمة «بونص» بجوار «ك + ب» توضيح لا اسم — تُحذف.
// [1216] «145psc +43 bouns» — الكلمة لاتينية وبأخطاء كتابتها.
const stripBonusWord = (s) => (/\d\s*[a-z؀-ۿ]*\s*\+\s*\d/i.test(s) ? tidy(s.replace(/(?:ال)?بونص/g, ' ').replace(/(?<![a-z])(?:bonus|bouns|bonos|bonas)(?![a-z])/gi, ' ')) : s);
// [1208] الكمية بالحروف بجوار وحدتها: «قطعة وحدة» = 1 (الحلة 2026-12-08)، «قطعتين» = 2، «ثلاث علب» = 3.
// تُحوَّل أرقاماً للقراءة فقط (سطر الصنف يبقى كما كُتب). بلا وحدة لا تحويل («خمسة» وحدها اسم محتمل).
const AR_UNIT_SG = String.raw`(?:قطع[ةه]|علب[ةه]|حب[ةه]|شريط|باكيت|امبول[ةه]?|قنين[ةه])`;
const AR_UNIT_DUAL = { قطعتين: 'قطعة', علبتين: 'علبة', حبتين: 'حبة', شريطين: 'شريط', باكيتين: 'باكيت', امبولتين: 'امبولة', قنينتين: 'قنينة' };
const AR_NUM_WORDS = [
  ['واحد[ةه]?|وحد[ةه]', 1], ['اثنين|اثنان|ثنين|تنين', 2], ['ثلاث[ةه]?|تلات[ةه]?', 3], ['اربع[ةه]?|أربع[ةه]?', 4],
  ['خمس[ةه]?', 5], ['ست[ةه]?', 6], ['سبع[ةه]?', 7], ['ثمان[يى][ةه]?|ثمن[ةه]?', 8], ['تسع[ةه]?', 9], ['عشر[ةه]?', 10],
  ['عشرين', 20], ['ثلاثين|تلاثين', 30], ['اربعين|أربعين', 40], ['خمسين', 50], ['مي[ةه]|مئ[ةه]', 100],
];
const AR_PLURAL_UNIT = String.raw`(?:قطع|علب|حبات|اشرطة|شرايط|باكيتات|امبولات|قناني)`;
export function wordQty(s) {
  let t = String(s ?? '').replace(/(\d)\s*ب(?=\s|$)/g, '$1 باكيت'); // [1216] «5 ب Sciomir» (ميسان): ب = باكيت
  if (!/[؀-ۿ]/.test(t)) return t;
  t = t.replace(new RegExp(String.raw`(^|\s)(${Object.keys(AR_UNIT_DUAL).join('|')})(?=\s|$)`, 'g'), (_, a, w) => `${a}2 ${AR_UNIT_DUAL[w]}`);
  for (const [w, n] of AR_NUM_WORDS) {
    // «قطعة وحدة»/«علبة واحدة» (الوحدة أولاً) و«ثلاث قطع»/«قطعة واحدة» (العدد أولاً).
    t = t.replace(new RegExp(String.raw`(^|\s)(${AR_UNIT_SG})\s+(?:${w})(?=\s|$)`, 'g'), `$1${n} $2`)
      .replace(new RegExp(String.raw`(^|\s)(?:${w})\s+(${AR_UNIT_SG}|${AR_PLURAL_UNIT})(?=\s|$)`, 'g'), `$1${n} $2`);
  }
  return t;
}
// [1209] «العدد 40 ( تجهز مع البونص )» (الأنبار): ملاحظة بين قوسين بعد الكمية تُحذف.
// [1210] «العدد. 10» (الأنبار): نقطة/نقطتان بعد كلمة الوحدة قبل الرقم.
const TASHKEEL_RE = /[\u064B-\u065F]/g; // [1221] «20 قً» (البصرة)
// [1226] «العدد 1,000» (الأنبار 2026-12-26): فاصل آلاف في الكمية — بجوار كلمة وحدة فقط («50,000» وحدها جرعة Devit).
const QTY_THOUSANDS_RE = new RegExp(String.raw`^(\(?\s*(?:${COUNT_UNIT}\s*[.:،]*\s*)?)(\d{1,3})[,،'](\d{3})(?!\d)`, 'i');
const joinQtyThousands = (s) => (new RegExp(String.raw`(?:^|[^a-z؀-ۿ])${COUNT_UNIT}(?![a-z؀-ۿ])`, 'i').test(s) ? s.replace(QTY_THOUSANDS_RE, '$1$2$3') : s);
const matchQtyOnly = (l) => stripBonusWord(tidy(joinQtyThousands(tidy(wordQty(l))).replace(TASHKEEL_RE, '').replace(INLINE_PAREN_NOTE_RE, ' ').replace(/(?<=[؀-ۿa-z])\s*[.:،]+\s*(?=\d)/gi, ' '))).match(QTY_ONLY_RE);
// [1229] «صيدلية النور 10 قطع Monodoks»: الصيدلية ثم الكمية بوحدتها ثم الصنف، في سطر واحد.
const PHARMACY_QTY_BRAND_RE = new RegExp(String.raw`^(${PH_WORD}${PH_TAIL}[؀-ۿ][؀-ۿ\s]*?)\s+(\d+\s*${COUNT_UNIT}\s+[a-z]{3}.*)$`, 'i');
const QTY_THEN_HEADER_RE = /^(.*?\d.*?)\s+((?:ال)?(?:صيدلي[ةه]|ص|مذخر|م)(?:\s*[.:：\-/]\s*|\s+)[؀-ۿ].*)$/; // [1216]
// «السراي 10 قطع» — كمية بوحدتها (إلزامية) في ذيل اسم الصيدلية.
const PHARMACY_QTY_TAIL_RE = new RegExp(String.raw`^(.*?[؀-ۿ].*?)\s+(\(?\s*\d+\s*(?:\+\s*\d+\s*)?${COUNT_UNIT}\s*\)?)$`, 'i');
const ARABIC_NOTE_WORD_RE = /(?:^|\s)(?:ضروري|ضرورى|تطلع|يطلع|تنزل|ينزل|(?:ال)?طلبي[ةه]|سوا|سوه|سويه|سوية|يرجى|ارجو|أرجو|الرجاء|مستعجل|عاجل[ةه]?|يريد\S*|يوم\s+\d+)(?:\s|$)/; // [1221] «يريدهن يوم 25»
// سطر عربي حرّ لا يُعدّ اسم صيدلية: جملة حالة/وعد/مجاملة.
const LOOSE_NOT_PHARMACY_RE = /^(?:تم|سيتم|سوف|راح|رح|يتم|ويتم|يرجى|ارجو|أرجو|الرجاء|رجاء|شكرا|مشكور|بعد|قبل|مع|حسب|عند|اليوم|باجر|غدا|هسه|هسة|ان|إن|اذا|إذا|لان|لأن|كول|زيار[ةه]|موافق[ةه]?|الموافق[ةه]|ملاحظ[ةه]|صباح|مساء|السلام|سلام|هلا|مرحبا|اهلا|أهلا|تحياتي|الحمد|يا|استاذ|أستاذ|دكتور|د)(?:\s|$)/;
// [/1208]
// «(5)»، «(10p)»، «( 10 علبة )» في آخر السطر.
// والبونص داخل القوس «(30+3)»، والقوس الختامي اختياري («Potafast (10+1» كما كتبها مندوب،
// 2026-11-11). القوس الافتتاحي إلزامي هنا — بدونه يبقى «Pandev 40» تركيزاً لا كمية.
const PAREN_QTY_END = new RegExp(String.raw`\(\s*(\d+)\s*(?:\+\s*(\d+)\s*)?${COUNT_UNIT}?\s*\)?\s*$`, 'i');
// قوس ختامي بلا افتتاحي: «Potafast 10+1)» أو «Potafast 10)».
const CLOSE_QTY_END = new RegExp(String.raw`(?:^|\s)(\d+)\s*(?:\+\s*(\d+)\s*)?${COUNT_UNIT}?\s*\)\s*$`, 'i');
const PAREN_QTY_START = new RegExp(String.raw`^\(\s*(\d+)\s*${COUNT_UNIT}?\s*\)\s*`, 'i');
// «50+5p»، «10 + 2» في آخر السطر.
const PLUS_QTY_END = new RegExp(String.raw`(?:^|\s)(\d+)\s*(?:${COUNT_UNIT}\s*)?\+\s*(\d+)\s*([%٪])?\s*${COUNT_UNIT}?\s*$`, 'i'); // [1205] «+30%»
// [1205] «Sevpram/30»، «Klindaver/100pcs»، «Gluthion/10+3»، «Selovita d3/200+30%» (ديالى 2026-12-05): الكمية بعد «/»
// ملتصقة بكلمة فيها حرف لاتيني. «Losapres 50/12.5mg» يبقى جرعة (ما قبل «/» رقم خالص).
const SLASH_QTY_END = new RegExp(String.raw`^(.*?\S*[a-z]\S*?)\s*/\s*(\d+)\s*(?:\+\s*(\d+)\s*([%٪])?\s*)?${COUNT_UNIT}?\s*$`, 'i');
// [1205] «Amoklavin 625 10» (ميسان): علامة لاتينية ثم رقمان — الأول جرعة بلا وحدة والأخير كمية.
// [1206] «Amoklavin457.      10» (ميسان): الجرعة ملتصقة بالعلامة وبعدها نقطة.
const BRAND_DOSE_NUM_END = /^([a-z][a-z.\-]{2,}(?:\s+[a-z][a-z.\-]*)?\s*\d+(?:\.\d+)?)\.?\s+(\d{1,4})$/i;
// «10 p»، «10p»، «5 علبة» في آخر السطر — الوحدة إلزامية هنا وإلا كان الرقم تركيزاً.
const UNIT_QTY_END = new RegExp(String.raw`(?:^|\s)(\d+)\s*${COUNT_UNIT}\s*$`, 'i');
// «Amoklavin 625 ع 10» — الوحدة قبل الرقم في آخر السطر (بمسافة قبلها كي لا تُقصّ من كلمة).
const UNIT_FIRST_QTY_END = new RegExp(String.raw`\s${COUNT_UNIT}\s*(\d+)\s*$`, 'i');
// «Amikaver 5 amp عدد50قطعة» — الرقم بين وحدتين ملتصقاً بهما (كروب البصرة، 2026-11-19).
const UNIT_WRAP_QTY_END = new RegExp(String.raw`\s${COUNT_UNIT}\s*(\d+)\s*${COUNT_UNIT}\s*$`, 'i');
// «10 ق تينتيز»، «50 ق ديتركس iv» — الكمية ووحدتها **قبل** الاسم (كروب ميسان، 2026-11-21).
// الوحدة (أو البونص «10+1») إلزامية: رقم وحده في أول السطر قد يكون جزءاً من الاسم.
const UNIT_QTY_START = new RegExp(String.raw`^(\d+)\s*(?:\+\s*(\d+)\s*)?${COUNT_UNIT}\s+(?=\S)`, 'i');
const PLUS_QTY_START = /^(\d+)\s*\+\s*(\d+)\s+(?=\S)/;
// [1208] «ق 50 Genthaver 1 Amp» (ميسان): الوحدة ثم الرقم ثم الاسم.
const UNIT_BEFORE_QTY_START = new RegExp(String.raw`^${COUNT_UNIT}\s*[.:]?\s*(\d+)\s*(?:\+\s*(\d+)\s*)?\s+(?=[a-z؀-ۿ])`, 'i');
// «5 ديفيت 50,000» — رقم بلا وحدة قبل اسم **عربي** (كروب ميسان، 2026-11-23). الاسم العربي
// لا يبدأ برقم، فالرقم كمية؛ وما بعد الاسم جرعة. اللاتيني يبقى ملتبساً («5 FU cream»).
const ARABIC_QTY_START = /^(\d+)\s+(?=[ء-ي]{3,})/;
// «عدد Bleedaceas amp 20» — كلمة العدد أول السطر والرقم آخره (كروب البصرة، 2026-11-23).
// الاسم بينهما يجب أن يحمل شكلاً صيدلانياً أو رقماً («Amoklavin 625 20»)، وإلا فالرقم
// الوحيد قد يكون الجرعة («عدد Pandev 40») — يُترك للموديل.
const COUNT_WORD_START_QTY_END = /^(?:عدد|ع)\s+(.*[a-z].*?)\s+(\d+)(?:\s*\+\s*(\d+))?$/i;
const NAME_FORM_OR_DOSE_RE = /\d|\b(?:tabs?|tablets?|caps?|capsules?|amps?|ampoules?|vials?|syr|syrup|susp?|suspension|sachets?|supp|drops?|gel|cream|spray|inj|ointment|oint)\b/i;
// «Amoklavin 20p 1g»، «Amoklavin 20p 625» — الكمية بوحدتها **بين** العلامة والجرعة
// (طلبية كربلاء، 2026-11-21). الوحدة إلزامية: رقم بلا وحدة في وسط السطر جرعة.
// والقوس كذلك «Amoklavin (20) 1g».
const UNIT_QTY_MID = new RegExp(String.raw`\s(\d+)\s*${COUNT_UNIT}\s+(?=\S)`, 'i');
const PAREN_QTY_MID = new RegExp(String.raw`\s*\(\s*(\d+)\s*(?:\+\s*(\d+)\s*)?${COUNT_UNIT}?\s*\)\s+(?=\S)`, 'i');
// ما بعد الكمية الوسطى جرعة/شكل قصير («1g»، «625»، «بخاخ»)، لا بقية جملة — رسائل فايبر
// «تم سحب amoklavine 1g 30 قطعة عن طريق مذخر …» لها قارئ جُمَل خاص بها.
const MID_TAIL_STOP_RE = /(?:^|\s)(?:مذخر|مذاخر|صيدلي[ةه]|ص|من|عن|ل|لـ|الى|إلى|طريق|تم)(?:\s|$)/;
const shortMidTail = (t) => t.trim().split(/\s+/).length <= 3 && !MID_TAIL_STOP_RE.test(t);
// «Vomibreak tab 5» — رقم بلا وحدة بعد كلمة الشكل الصيدلاني (كربلاء 2026-11-23). ملتبس
// بذاته: «Azitro tab 500» و«Concor tab 5» جرعة. يُقرأ كمية فقط إن أكّد المستدعي
// (opts.formNumberQty) أن لا صنف من العلامة يحمل هذه الجرعة في الكتالوج.
// [brand-num] «vomibreak 100» — علامة لاتينية (1–2 كلمة بلا أرقام) ثم رقم وحده (2026-11-27).
const NUM_BRAND_START = /^(\d{1,3})\s*(?!(?:pcs|psc|pkt|packs?|box(?:es)?|tabs?|caps?|amps?|vials?|syr|supp?)\b)([a-z][a-z.\-]{2,}(?:\s+[a-z][a-z.\-]*){0,2})$/i; // [1209] «30 cafoline»
// [1216] «باكيت Atropin 30» (الموصل): كلمة العبوة أولاً والرقم آخراً — بتأكيد الكتالوج أنه ليس جرعة.
const UNIT_BRAND_NUM = /^(?:باكيت|بكيت|باكت|بكت|علب[ةه]|قطع[ةه])\s+([a-z].*?)\s+(\d{1,3})$/i;
// «Dikloron amp10p» (الحلة): الكمية ملتصقة بكلمة الشكل.
const FORM_GLUED_QTY_RE = new RegExp(String.raw`\b(tabs?|caps?|amps?|vials?|syr|syrup|susp?|supp|drops?|gel|cream|inj)(?=\d+\s*${COUNT_UNIT}\s*$)`, 'i');
const BRAND_NUM_END = /^([a-z][a-z.\-]{2,}(?:\s+[a-z][a-z.\-]*)?)\s+(\d{1,3})$/i;
// [1201] «Azitro 250mg 20» (الحلة 2026-12-01): رقم وحده بعد جرعة **بوحدتها** = كمية — الجرعة
// حُسمت بوحدتها فلا يلتبس الرقم بها.
// [1201b] وكذلك بعد حجم عبوة ملتصق «Getamisin 10amp 15» أو جرعة بفاصل آلاف «Devit cap 50,000 50».
const DOSE_NUM_END = /^(.*[a-z].*?(?:\d(?:\.\d+)?\s*(?:mg|mcg|g|gm|ml|iu|amps?|tabs?|caps?|vials?|sachets?)|\d{1,3}[,']\d{3}))\.?\s+(\d{1,4})$/i; // [1205] «Potafast 50mg. 10»
// [1201b] «50 biogest 200mg»، «100 Amuklavin 625mg»: رقم بلا وحدة قبل اسم لاتيني **يحمل جرعة بوحدتها**
// = كمية (الجرعة محسومة فلا يلتبس الرقم بها). بلا جرعة يبقى ملتبساً («5 FU cream»).
const LATIN_QTY_START = /^(\d{1,4})\s+(?=[a-z].*\d(?:\.\d+)?\s*(?:mg|mcg|g|gm|ml|iu)\b)/i;
// [1221] «100 gentaver 1amp» (الموصل): رقم ثم علامة تحمل عدد عبوتها.
const LATIN_QTY_PACK_START = /^(\d{1,4})\s+(?=(?!(?:amps?|vials?|tabs?|caps?|pcs|psc|pack|box)\b)[a-z]{4,}.*\s\d{1,2}\s*(?:amps?|vials?)\s*$)/i;
// [1211] «Devit-3 50.000 =10»، «Azitro 500 mg = 10»، «Demeprazol 20mg=10» (2026-12-09): «=» فاصل صريح
// بين الاسم (بجرعته) والكمية — ما بعده كمية بلا لبس مهما كان قبله رقماً.
const EQ_QTY_END = new RegExp(String.raw`^(.*?[a-z؀-ۿ].*?)\s*[=＝]+\s*(\d+)\s*(?:\+\s*(\d+)\s*)?${COUNT_UNIT}?\s*$`, 'i');
// [1227] «Dydrofem 10» (الموصل، قرار صاحب المشروع 2026-12-26): الرقم بعد Dydrofem **وحده** كمية ولو ساوى جرعته
// الوحيدة (10mg). بقية العلامات («Pandev 40»، «Potafast 50») تبقى بحَكَم الكتالوج. «Dydrofem 10mg» جرعة كما كانت.
const NUM_IS_QTY_BRAND_RE = /^d[yi]drof[eo]m(?:\s+(?:tabs?|tablets?))?$/i;
const FORM_NUM_END = /^(.*?[a-z].*?\s(?:tabs?|tablets?|caps?|capsules?|amps?|ampoules?|vials?|syr|syrup|susp?|suspension|sachets?|supp|drops?|gel|cream|spray|inj))\.?\s*(\d{1,3})$/i;

/**
 * يقرأ الكمية من سطر صنف حين يحدّدها **الشكل** بلا لبس: بين قوسين، أو «ك+ب»،
 * أو رقم متبوع بوحدة عدّ. يُعيد null حين لا شكل صريحاً (الموديل يقرّر).
 * @param {{ formNumberQty?: (name:string, n:number) => boolean }} [opts]
 * @returns {{ name: string, quantity: number, bonus: number|null } | null}
 */
export function parseItemLine(line, opts = {}) {
  // [1201] «Selovita >>10p» (السماوة): «>>» فاصل بين الاسم والكمية.
  // [1208] «Osetron Amp 8mg/4ml .10 ق»، «ق 10. Osetron …» (ميسان): نقطة فاصلة ملتصقة بالكمية — تُحذف
  // (لا تمسّ العشري «0.5mg»: النقطة هنا أول كلمة أو بعد رقم يليه فراغ). والكمية بالحروف «قطعتين».
  const s = stripBonusWord(tidy(wordQty(toLatinDigits(line).replace(/>+/g, ' ').replace(/ق[\u064B-\u065F]+/g, 'ق'))
    .replace(/(^|\s)\.+(?=\s|\d)/g, '$1').replace(/(\d)\.(?=\s)/g, '$1')
    .replace(/(\d)\s*\+\s*$/, '$1').replace(FORM_GLUED_QTY_RE, '$1 '))); // [1214] [1216] «mondokos/300+» (ديالى): «+» بلا بونص بعدها
  const strict = opts.strict === true; // [1208] بلا قواعد الرقم المجرّد (جرعة أم كمية؟)
  let m, name, quantity, bonus = null;
  if ((m = s.match(EQ_QTY_END))) { // [1211] «Devit-3 50.000 =10»، «Demeprazol 20mg=10»
    quantity = Number(m[2]); name = m[1];
    if (m[3] != null) bonus = Number(m[3]);
  } else if ((m = s.match(PAREN_QTY_END)) || (m = s.match(CLOSE_QTY_END))) {
    quantity = Number(m[1]); name = s.slice(0, m.index);
    if (m[2] != null) bonus = Number(m[2]);
  } else if ((m = s.match(PAREN_QTY_START))) {
    quantity = Number(m[1]); name = s.slice(m[0].length);
  } else if ((m = s.match(SLASH_QTY_END)) && !(strict && /\d{3}$/.test(m[1]))) { // [1205] [1221] «deva600/42 ⏎ 10p» جرعة مركّبة
    quantity = Number(m[2]); name = m[1];
    if (m[3] != null) bonus = m[4] ? Math.round(quantity * Number(m[3]) / 100) : Number(m[3]);
  } else if ((m = s.match(PLUS_QTY_END))) {
    quantity = Number(m[1]); name = s.slice(0, m.index);
    bonus = m[3] ? Math.round(quantity * Number(m[2]) / 100) : Number(m[2]); // [1205] «+30%»
  } else if ((m = s.match(UNIT_WRAP_QTY_END)) || (m = s.match(UNIT_QTY_END)) || (m = s.match(UNIT_FIRST_QTY_END))) {
    quantity = Number(m[1]); name = s.slice(0, m.index);
  } else if ((m = s.match(UNIT_QTY_START)) || (m = s.match(UNIT_BEFORE_QTY_START)) || (m = s.match(PLUS_QTY_START))
      || (m = s.match(ARABIC_QTY_START)) || (m = s.match(LATIN_QTY_START)) || (m = s.match(LATIN_QTY_PACK_START))) { // [1201b] [1208]
    quantity = Number(m[1]); name = s.slice(m[0].length);
    if (m[2] != null) bonus = Number(m[2]);
  } else if ((m = s.match(COUNT_WORD_START_QTY_END)) && NAME_FORM_OR_DOSE_RE.test(m[1])) {
    quantity = Number(m[2]); name = m[1];
    if (m[3] != null) bonus = Number(m[3]);
  } else if (((m = s.match(PAREN_QTY_MID)) || (m = s.match(UNIT_QTY_MID))) && m.index > 0
      && shortMidTail(s.slice(m.index + m[0].length))) {
    // ما قبل الكمية + ما بعدها = الاسم بجرعته («Amoklavin 1g»).
    quantity = Number(m[1]); name = `${s.slice(0, m.index)} ${s.slice(m.index + m[0].length)}`;
    if (m[2] != null) bonus = Number(m[2]);
  } else if (strict) {
    return null;
  } else if ((m = s.match(DOSE_NUM_END))) {
    quantity = Number(m[2]); name = m[1]; // [1201]
  } else if ((m = s.match(BRAND_DOSE_NUM_END)) && Number(m[2]) < 1000) {
    // [1208] «Devit-3 5000» وحده: 5000 جرعة لا كمية (رقم ألفي بلا وحدة لا يُقرأ كمية).
    quantity = Number(m[2]); name = m[1]; // [1205]
  } else if ((m = s.match(FORM_NUM_END)) && typeof opts.formNumberQty === 'function'
      && (NUM_IS_QTY_BRAND_RE.test(tidy(m[1])) || opts.formNumberQty(tidy(m[1]), Number(m[2])))) {
    quantity = Number(m[2]); name = m[1];
  } else if ((m = s.match(BRAND_NUM_END)) && typeof opts.formNumberQty === 'function'
      && (NUM_IS_QTY_BRAND_RE.test(tidy(m[1])) || opts.formNumberQty(tidy(m[1]), Number(m[2])))) {
    // [brand-num] «vomibreak 100»: رقم بلا وحدة بعد العلامة مباشرة — كمية فقط إن لم يحمل
    // أي صنف من العلامة هذا الرقم جرعةً في الكتالوج («Pandev 40» يبقى جرعة).
    quantity = Number(m[2]); name = m[1];
  } else if ((m = s.match(UNIT_BRAND_NUM)) && typeof opts.formNumberQty === 'function'
      && opts.formNumberQty(tidy(m[1]), Number(m[2]))) {
    quantity = Number(m[2]); name = m[1]; // [1216]
  } else if ((m = s.match(NUM_BRAND_START)) && typeof opts.formNumberQty === 'function'
      && (opts.formNumberQty(tidy(m[2]), Number(m[1])) || (/^\d+[a-z]/i.test(s) && opts.formNumberQty.soleDose?.(tidy(m[2]), Number(m[1]))))) {
    // [1226] «10dydrofem» (الحلة): 10 جرعته الوحيدة في الكتالوج والرقم ملتصق **قبل** الاسم ⇒ كمية («40 Pandev» بمسافة يبقى بلا حسم).
    // [1209] «30 cafoline» (الموصل): رقم بلا وحدة قبل علامة لاتينية — كمية إن لم يكن جرعةً لها في الكتالوج.
    quantity = Number(m[1]); name = m[2];
  } else {
    return null;
  }
  name = tidy(name.replace(/\s*(?:…|\.{2,})\s*/g, ' ')) // [1214] «Ostern … 20 p» (الحلة)
    // «Amikavir. 5 amp» ← «Amikavir 5 amp»: نقطة بعد كلمة لاتينية (لا داخل «0.5mg»).
    .replace(/([a-z])\.(?=\s|$)/gi, '$1')
    // «Devit50» ← «Devit 50»: الالتصاق يُفشل مطابقة الكتالوج («Devit 50,000 IU»).
    .replace(/([a-z]{3,})(\d)/gi, '$1 $2')
    // «50,000» ← «50000»: فاصل الآلاف داخل التركيز يقسمه رقمين عند حارس الجرعة.
    // (النقطة مستثناة: «0.125mg» تركيز عشري لا فاصل آلاف.)
    .replace(/(\d{1,3})[,'](\d{3})(?!\d)/g, '$1$2')
    // [1223] «عدد ٥ قطع Devit-3» (ذي قار): كلمة الوحدة بقيت أول الاسم.
    .replace(/^(?:ال)?(?:قطع[ةه]?|علب[ةه]?|باكيت|حب[ةه]|حبات|امبول[ةه]?)\s+(?=[a-z])/i, '');
  if (!name || !Number.isFinite(quantity) || quantity <= 0) return null;
  return { name, quantity, bonus };
}

/** أول كلمة لاتينية/عربية ذات معنى في اسم الصنف — مفتاح ربط الصف بسطره. */
function brandOf(s) {
  const m = normKey(s).match(/[a-z؀-ۿ]{3,}/);
  return m ? m[0] : '';
}

/**
 * يُطبّق القراءة الحتمية على صفوف الموديل في مكانها:
 *  • الترويسة (صيدلية/منطقة/مذخر) حين حسمها الشكل.
 *  • الاسم والكمية والبونص لكل صف وُجد سطره وكانت كميته صريحة الشكل.
 * @returns {object[]} الصفوف نفسها
 */
export function reconcileRowsWithText(rows, text, opts = {}) {
  if (!Array.isArray(rows) || rows.length === 0) return rows;
  const { header, itemLines } = parseOrderText(text, opts);
  // أسطر المذخر في النص («م الضرغام او الخليج او الضامن») — منطقة قرأها الموديل منها
  // («الخليج»، #228) بديل تجهيز لا منطقة.
  const whKeys = toLatinDigits(text).split(/\r?\n/).flatMap(l => l.split(ARROW_SPLIT_RE)).map(tidy)
    .filter(l => !HAS_LATIN.test(l) && (WAREHOUSE_LINE_RE.test(l) || WAREHOUSE_PREFIX_RE.test(l)))
    .map(l => ` ${normKey(l)} `);
  const inWarehouseLine = (a) => { const k = normKey(a); return Boolean(k) && whKeys.some(l => l.includes(` ${k} `)); };

  // سطر أسماء مذاخر بعد الأصناف («سنايا اسبرين منارة» — بدائل التجهيز) قرأه الموديل
  // صنفاً. صفّ **بلا كمية** اسمه عربي ويحوي مذخراً معروفاً = مذخر لا صنف، فيُحذف.
  // الكمية شرط: «اسبرين 10 علبة» دواء حقيقي ويبقى. (حذف في المكان — المستدعون
  // يعتمدون على نفس المصفوفة.)
  for (let i = rows.length - 1; i >= 0; i--) {
    const r = rows[i];
    const name = String(r?.item ?? '');
    if (r && r.quantity == null && !HAS_LATIN.test(name) && !HAS_DIGIT.test(toLatinDigits(name))
        && findKnownWarehouse(name)) {
      rows.splice(i, 1);
    }
  }

  for (const row of rows) {
    if (header.pharmacy) {
      if (row.pharmacy && normKey(row.pharmacy) !== normKey(header.pharmacy)) row._pharmacyModel = row.pharmacy;
      row.pharmacy = header.pharmacy;
      // منطقة الشكل تغلب؛ وإن لم يحدّدها الشكل فمنطقة الموديل قد تكون سطر المذخر
      // أو اسم الصيدلية نفسه — تُمسح إن طابقت أحدهما.
      if (header.area) row.area = header.area;
      else if (row.area && [header.pharmacy, header.warehouse].some(v => v && normKey(v) === normKey(row.area))) row.area = null;
      // قراءة أقدم جعلت سطر «م. الضامن ⬅️» منطقة — وهو المذخر نفسه ببادئته.
      else if (row.area && header.warehouse && normKey(row.area) === `م ${normKey(header.warehouse)}`) row.area = null;
    }
    // _areaRaw: ما قُرئ قبل توحيده بالماستر («الخليج» ← «حي الخليج») في الطلبيات المخزّنة.
    if (!header.area && row.area && (inWarehouseLine(row.area) || (row._areaRaw && inWarehouseLine(row._areaRaw)))) {
      row.area = null; delete row._areaRaw;
    }
    if (header.warehouse) row.warehouse = header.warehouse;
    // مذخر الموديل حين لم يحسمه الشكل: يُنظَّف من الملاحظات الملتصقة بنفس القاعدة.
    else if (row.warehouse) row.warehouse = cleanWarehouseName(String(row.warehouse).replace(/^(?:من\s+)?(?:ال)?مذخر\s+/, ''));
  }

  // كابشن صورة (headerOnly): الترويسة فقط — أصناف الصورة وكمياتها من الفاتورة نفسها.
  if (opts.headerOnly) return rows;
  // ربط كل صف بسطره: بالعلامة التجارية، بالترتيب، وكل سطر يُستهلك مرة واحدة.
  const used = new Set();
  for (const row of rows) {
    const brand = brandOf(row.item);
    if (!brand) continue;
    const idx = itemLines.findIndex((l, i) => !used.has(i) && normKey(l).includes(brand));
    if (idx < 0) continue;
    used.add(idx);
    const parsed = parseItemLine(itemLines[idx], opts);
    if (!parsed) continue;
    if (row._itemId != null && normKey(parsed.name) !== normKey(row.item)) {
      // صفّ طوبِق سابقاً (طلبية قديمة تُعاد قراءتها): ربطه وشركته وسعره من الكتالوج
      // تخصّ الاسم القديم — تُمسح لتُعاد مطابقتها على الاسم المصحّح.
      row._itemId = null; row._scientificCompanyId = null; row._itemMatch = null;
      row.company = null; row.unitPrice = null;
    }
    row.item = parsed.name;
    row.quantity = parsed.quantity;
    // السطر قُرئ كاملاً: لا «+» فيه ⇒ لا بونص. الموديل كان يجعل «(5)» بونصاً.
    row.bonus = parsed.bonus ?? 0;
    // الإجمالي الذي حسبه الموديل على كمية خاطئة لا يصحّ بعد تصحيحها.
    if (row.unitPrice != null) row.total = Number(row.unitPrice) * parsed.quantity;
    else row.total = null;
  }
  return rows;
}
