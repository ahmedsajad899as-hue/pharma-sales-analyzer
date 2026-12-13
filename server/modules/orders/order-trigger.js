// ════════════════════════════════════════════════════════════════════════════
// order-trigger.js — هل هذه الرسالة طلبية أصلاً؟ (نقي: بلا DB وبلا Gemini)
//
// الكروبات المربوطة بالبوت كروبات مبيعات حقيقية فيها دردشة بشرية. تمرير كل رسالة
// على Gemini = تكلفة وضجيج وطلبيات وهمية، ولا يزال احتمالياً. فالقرار هنا حتمي
// وقابل للتدقيق من نص الرسالة وحده: كلمة مفتاحية في أول الرسالة، أو ردّ على رسالة
// البوت، أو كروب طلبيات مخصّص (orderTextMode = 'all').
//
// خط الدفاع الثاني ليس هنا بل في البرومبت («إن لم يكن النص طلبية فأعِد []») وفي
// أن شيئاً لا يُحفظ تلقائياً — أسوأ حالة لمفتاح خاطئ نداء Gemini واحد وصف معلَّق
// يحذفه المستخدم. هذا التفاوت هو ما يجعل الكلمة المفتاحية كافية بلا تصنيف ذكي.
// اختباره: node scripts/test-order-trigger.mjs
// ════════════════════════════════════════════════════════════════════════════

/** أوضاع قراءة النص لكل ربط كروب — عمود orderTextMode على TelegramChatLink/ViberChatLink. */
export const ORDER_TEXT_MODES = ['off', 'trigger', 'all'];

export const DEFAULT_ORDER_TEXT_MODE = 'trigger';

/** حدود الرسالة النصية — أقصر من هذا ليس طلبية، وأطول منه لا يُرسَل لـGemini. */
export const MIN_ORDER_TEXT_LEN = 15;
export const MAX_ORDER_TEXT_LEN = 4000;

// تطبيع عربي خفيف — نفس روح normalizeArabic في lib/itemResolver.js لكن محليّ هنا
// كي تبقى هذه الوحدة نقية بلا استيراد أي شيء يلمس قاعدة البيانات.
export function normalizeAr(s) {
  return String(s ?? '')
    .replace(/[أإآٱ]/g, 'ا') // أ إ آ ٱ → ا
    .replace(/ة/g, 'ه')                      // ة → ه
    .replace(/ى/g, 'ي')                      // ى → ي
    .replace(/[ً-ٰٟـ]/g, '')       // تشكيل + تطويل
    .replace(/[٠-٩]/g, d => String(d.charCodeAt(0) - 0x0660)) // ٠-٩ → 0-9
    .replace(/[^\p{L}\p{N}]+/gu, ' ')                  // أي فاصل → مسافة
    .trim()
    .toLowerCase();
}

// الكلمات المفتاحية بعد التطبيع. «طلبية» و«طلبيه» و«الطلبية» تتوحّد كلها بالتطبيع
// (ة→ه وإسقاط «ال» غير مطبَّق هنا) فنسرد الصيغتين صراحةً.
const TRIGGER_WORDS = new Set([
  'طلبيه', 'الطلبيه', 'طلبيات', 'الطلبيات', 'طلب', 'الطلب',
  'اوردر', 'order', 'orders',
].map(normalizeAr));

/**
 * يزيل لاحقة اسم البوت من أمر تلكرام: «/order@MySalesBot» → «/order».
 * تلكرام يُلحق @BotName تلقائياً بالأوامر في الكروبات.
 */
export function stripBotCommandSuffix(token) {
  return String(token ?? '').replace(/@[\w_]+$/, '');
}

/**
 * يُسقط الكلمة المفتاحية من بداية النص إن وُجدت.
 * لازم لأن سطر الزبون كثيراً ما يُكتب ملتصقاً بها («طلبية صيدلية النور - الكرخ»)
 * فتتسرّب «طلبية» إلى اسم الصيدلية. حتميّ هنا بدل الاعتماد على الموديل.
 */
export function stripTriggerPrefix(text) {
  const s = String(text ?? '').trim();
  if (!s) return s;
  const [first, ...rest] = s.split(/\s+/);
  return hasTriggerWord(first) ? rest.join(' ').trim() : s;
}

/** هل أول كلمة في النص كلمة مفتاحية؟ (الشرطة المائلة في /order تُسقَط بالتطبيع) */
export function hasTriggerWord(text) {
  const first = stripBotCommandSuffix(String(text ?? '').trim().split(/\s+/)[0] || '');
  const norm = normalizeAr(first);
  return norm.length > 0 && TRIGGER_WORDS.has(norm);
}

// كميات مكتوبة بالحروف — دليل كمية حين لا يوجد رقم. مطبَّعة (ة→ه) لأنها
// تُقارَن بنصّ مرّ على normalizeAr.
const QUANTITY_WORD_RE = /(علبه|علبتين|علب|حبه|حبتين|شريط|شريطين|درزن|قنينه|كرتون|نص دزن|قطعه|قطع)/;

// شكل طلبية في نصّ خام (قبل التطبيع، لأن التطبيع يُسقط الأسطر والنقاط):
// اسم دواء لاتيني (3 حروف فأكثر)، أو سطر يبدأ بعنوان طلبية «ص.»/«صيدلية»/«م.»/«مذخر».
const LATIN_WORD_RE = /[a-z]{3,}/i;
const ORDER_HEADER_LINE_RE = /(?:^|\n)\s*(?:ال)?(?:صيدلي[ةه]|مذخر|ص|م)(?:\s*[.:：\-/]|\s)/;

/**
 * مُرشِّح وضع «كل الرسائل» قبل أي قراءة (2026-11-17): دردشة الكروب التي فيها رقم
 * («اليوم 3 زيارات»، «تم التسليم 2») كانت تمرّ وتكلّف نداء ذكاء (~2,200 توكن) لتعود
 * «ليست طلبية». الطلبية الحقيقية تحمل دليل كمية **و** دليل صنف/ترويسة.
 */
export function looksLikeOrderText(raw) {
  const s = String(raw ?? '');
  const norm = normalizeAr(s);
  const qtyWord = QUANTITY_WORD_RE.test(norm);
  if (!/\d/.test(norm) && !qtyWord) return false;
  if (isFeedbackText(s)) return false; // [feedback]
  return qtyWord || LATIN_WORD_RE.test(s) || ORDER_HEADER_LINE_RE.test(s)
    // صنف عربي بكمية+بونص «دافلون 10+1» أو كمية بين قوسين «زنتاك (5)».
    || /\d\s*\+\s*\d/.test(toLatin(s)) || /\(\s*\d+\s*\)?/.test(toLatin(s));
}
const toLatin = (s) => String(s).replace(/[٠-٩]/g, d => String(d.charCodeAt(0) - 0x0660));

// [feedback] ملاحظة/فيدباك المندوب في الكروب ليست طلبية (ذي قار 2026-12-03):
// «موافقة الدكتورة … اخصائي … على أيتم Colastin-L 20 mg» — رقمها الوحيد جرعة الصنف.
// القاعدة: لا دليل كمية بعد حذف الجرعات (20 mg، 5ml، 1g، 50,000 IU…) **و** (كلمة فيدباك أو
// لا سطر «ص/صيدلية/م/مذخر» يجعلها طلبية). طلبية بلا كمية مع سطر صيدلية تبقى للمراجعة.
// [1208] «devit-3 50,000» — رقم بفاصل آلاف جرعة (IU) لا كمية؛ و«devit-3» رقم ضمن اسم العلامة.
const DOSE_NUM_RE = /\d+(?:[.,]\d+)*\s*(?:mg|mcg|µg|ug|gm|g|ml|iu|%|٪|ملغم?|ملغرام|مل|غم|غرام)(?![a-z])|\b\d{1,3}(?:[,']\d{3})+\b|(?<=[a-z]-)\d+\b/gi;
// [1208] وعد/موافقة على توفير لاحق (ذي قار 2026-12-08): «بعد كول علمي للدكتور … تم الموافقة على توفير
// أيتم devit-3 50,000 سيتم التواصل مع الصيدلية لتوفير المادة» — زيارة طبيب، لا طلبية بعد (لا صيدلية
// ولا كمية). يكفي وحده ما لم يُكتب سطر «ص/صيدلية» ولا فعل توفير ماضٍ («تم توفير/سحب/تجهيز»).
const FUTURE_SUPPLY_RE = /(?:سيتم|سوف\s+يتم|راح\s+يتم|رح\s+يتم|راح\s+نوفر|سنقوم\s+ب)\s*(?:ال)?(?:تواصل|توفير|تنزيل|سحب|تجهيز|متابعه)|(?:ال)?موافقه\s+(?:علي|على|ع|عل)\s+(?:ال)?(?:توفير|تنزيل)|(?:^|\s)(?:بعد\s+)?(?:ال)?كول\s+(?:علمي|للدكتور|مع\s+الدكتور)/;
const PAST_SUPPLY_RE = /(?:^|\s)تم\s+(?:ال)?(?:توفير|سحب|تجهيز|ارسال|بيع)(?:\s|$)/;
const PHARMACY_HEAD_LINE_RE = /(?:^|\n)\s*(?:ال)?(?:صيدلي[ةه]|ص)(?:\s*[.:：\-/]|\s)/;
const FEEDBACK_WORD_RE = new RegExp(String.raw`(?:^|\s)(?:${[
  'موافقه', 'وافق', 'وافقت', 'موافق', 'اخصائي', 'اخصائيه', 'اختصاص', 'استشاري', 'متابعه', 'المتابعه',
  'فيدباك', 'feedback', 'ملاحظه', 'زياره', 'زرت', 'يصف', 'وصف', 'وصفت', 'اعتماد', 'اعتمد', 'اعتمدت', 'تجربه',
].join('|')})(?:\s|$)`);
// [1214] ليست طلبية (كربلاء 2026-12-14): لا اسم صنف فيها أصلاً.
//  • «2027/4 ⏎ 247 قطعة» — تاريخ انتهاء وعدد، بلا حرف واحد غير كلمة العدّ.
//  • «سيد متوفر 11 قطعه بامزون» — إخبار بتوفّر مادة في مذخر، بلا لاتيني ولا سطر صيدلية/مذخر.
const COUNT_WORDS_RE = /(?:^|\s)(?:ال)?(?:عدد|قطع[ةه]?|قطعات|ق|باكيت|بكيت|باكت|علب[ةه]?|علب|حب[ةه]|حبات|شريط|امبول|p|pc|pcs|psc|box|pack)(?=\s|$)/gi;
const AVAILABILITY_RE = /(?:^|\s)(?:غير\s+)?(?:متوفر[ةه]?|متوفرات|موجود[ةه]?|ماكو|نفذ|نافذ[ةه]?|خلص(?:ت)?)(?:\s|$)/;
function hasNoItemName(s) {
  const words = normalizeAr(s.replace(/@\S+/g, ' ')).replace(/[\d\p{P}\p{S}]+/gu, ' ').replace(COUNT_WORDS_RE, ' ');
  return !/[a-z؀-ۿ]{2,}/i.test(words);
}
export function isFeedbackText(raw) {
  const s = toLatin(raw ?? '');
  const norm = normalizeAr(s);
  if (hasNoItemName(s)) return true; // [1214]
  if (AVAILABILITY_RE.test(norm) && !LATIN_WORD_RE.test(s) && !ORDER_HEADER_LINE_RE.test(s)) return true; // [1214]
  if (FUTURE_SUPPLY_RE.test(norm) && !PAST_SUPPLY_RE.test(norm) && !PHARMACY_HEAD_LINE_RE.test(s)) return true; // [1208]
  const noDose = normalizeAr(s.replace(DOSE_NUM_RE, ' '));
  if (/\d/.test(noDose) || QUANTITY_WORD_RE.test(noDose)) return false;
  return FEEDBACK_WORD_RE.test(normalizeAr(s)) || !ORDER_HEADER_LINE_RE.test(s);
}
// [/feedback]

/**
 * القرار النهائي: هل نعالج هذه الرسالة كطلبية؟
 *
 * @param {string}  text          نص الرسالة، أو كابشن الصورة (قد يكون فارغاً لصورة بلا كابشن)
 * @param {string}  mode          orderTextMode من صف الربط
 * @param {object} [opts]
 * @param {boolean} opts.isReplyToBot  الرسالة ردّ على رسالة أرسلها البوت نفسه
 * @param {boolean} opts.hasMedia      معها صورة (فتُقبل بلا حدّ طول نصّي)
 * @returns {boolean}
 */
/**
 * نيّة صريحة = المستخدم قصد الطلبية فعلاً (كلمة مفتاحية أو ردّ على البوت)،
 * مقابل رسالة التقطها وضع «كل الرسائل» وحده. الفرق يحكم هل يردّ البوت حين لا
 * يجد أصنافاً: الردّ على نيّة صريحة مفيد، والردّ على كل رسالة بالكروب إزعاج.
 */
export function isExplicitOrderIntent(text, { isReplyToBot = false } = {}) {
  return Boolean(isReplyToBot) || hasTriggerWord(text);
}

export function isOrderTrigger(text, mode, { isReplyToBot = false, hasMedia = false } = {}) {
  const m = ORDER_TEXT_MODES.includes(mode) ? mode : DEFAULT_ORDER_TEXT_MODE;
  if (m === 'off') return false;

  const raw = String(text ?? '').trim();
  if (raw.length > MAX_ORDER_TEXT_LEN) return false; // لا يُرسَل نصّ ضخم لـGemini

  // الردّ على رسالة البوت نيّة صريحة — يكفي وحده في trigger و all.
  if (isReplyToBot) return true;

  if (hasTriggerWord(raw)) return true;
  if (m === 'trigger') return false;

  // mode === 'all' — مُرشِّح رخيص بلا نداء ذكاء: صورة تُقبل دائماً، والنص يلزمه
  // طول معقول + دليل كمية: رقم، أو كلمة عدّ مكتوبة بالحروف. الاكتفاء بالرقم
  // وحده كان يُسقط طلبيات حقيقية مثل «صيدلية النور بانادول علبتين».
  if (hasMedia) return true;
  if (raw.length < MIN_ORDER_TEXT_LEN) return false;
  return looksLikeOrderText(raw);
}
