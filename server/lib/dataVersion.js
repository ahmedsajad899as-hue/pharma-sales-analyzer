// ════════════════════════════════════════════════════════════════════════════
// dataVersion — رقم نسخة البيانات لمخابئ التقارير (heavyGetCache، condition-view…).
//
// كان الرقم يزيد مع **كل** طلب POST/PUT/DELETE ناجح أياً كان: حفظ «الملفات المفعّلة»
// ومزامنة روابط التجاريين يُرسلهما المتصفح عند كل فتح للتطبيق ولكل مستخدم، فكان
// المخبأ يُمسح لكل المستخدمين كل بضع دقائق بلا أي تغيير حقيقي، فيُحسب تقرير بغداد
// والمحافظات من الصفر مرة بعد مرة. وبالعكس كتابات البوتات (تأكيد لكوديشن من الكروب)
// لا تمر بـHTTP فلم تكن تُبطله إلا بانتهاء عمره.
//
// الآن يزيد من طبقة Prisma نفسها (lib/prisma.js) عند كتابة **فعلية** فقط:
//   • create/update/upsert/delete — وكذلك *Many حين count > 0 (حذف/تحديث لا يمسّ شيئاً لا يُبطل).
//   • $executeRaw — احتياطاً دائماً.
//   • جداول السجلات والإشعارات وحالة البوت (IGNORED) لا تمسّ أي رقم فلا تُبطل.
// وزيادة لاحقة بعد ثانيتين: كتابة داخل معاملة لم تُثبَّت بعد قد يقرأ تقريرٌ ما قبلها
// ويُخزَّن بالرقم الجديد — الزيادة اللاحقة تُسقط ذلك.
// ════════════════════════════════════════════════════════════════════════════

// جداول لا يقرأها أي تقرير أرقام (سجلات، إشعارات، حالة بوت/حملات، تعليقات وإعجابات).
// جدول غير مذكور هنا يُبطل — الافتراض الآمن.
const IGNORED = new Set([
  'ActivityLog', 'AiUsageLog', 'AppNotification', 'InvoiceReadLog',
  'WaMessageLog', 'WaMessageCounter', 'WaFlowSession', 'WaCampaign', 'WaCampaignRecipient', 'WaOptOut',
  'PendingBotOrder', 'TelegramChatMember',
  'PharmacyAlertLog', 'RepFollowupDigestLog', 'RepScorecardSnapshot',
  'VisitLike', 'VisitComment', 'PharmacyVisitLike', 'DailyPlanComment',
  // سيرفي المندوب وقاعدة الزبائن: لا يقرأهما أي تقرير مخبّأ — وكان كل تصحيح اسم يعيد حساب التقارير كلها
  'RepFieldSurveyEntry', 'RepFieldSurveyConfirmation', 'RepSurveyNotSame', 'RegisteredClient', 'RegisteredClientRef', 'RegisteredClientName',
  'RegisteredClientLog', 'RegisteredDoctor', 'RegisteredDoctorRef',
  'RoleplayCard', 'RoleplayExam', 'RoleplayExamRep', 'RoleplaySession',
  'RoleplayLecture', 'RoleplayLectureRun', 'RoleplayLectureQuestion',
  // حالة السحب اليومي من Dofied (آخر تشغيل/رسالة): كانت تُكتب كل 10 دقائق فتُبطل كل التقارير بلا أي تغيّر
  'DofiedSync',
  // أرشيف الصيدليات: لا يدخل أي تقرير مبيعات
  'PharmacyAccount', 'PharmacyInvoice', 'PharmacyInvoiceLine', 'PharmacyRepLink', 'PharmacyRepCode',
  'SurveyAIAnalysis', 'SurveyExport', 'FilterPreset', 'YazenMatchRun', 'AiModelSetting', 'AiBillingSetting',
]);
// جداول يقرأها التقرير لكن بعض حقولها عدّادات/حالة فقط: تحديث لا يمسّ غير هذه الحقول لا يُبطل.
// (كل رسالة في كروب واتساب تزيد عدّاد الكروب — كانت تعيد حساب تقارير المحافظات كلها.)
const QUIET_FIELDS = {
  WaGroupLink: new Set(['messageCount', 'orderCount', 'attachedCount', 'failedCount', 'skippedCount', 'knownSenders', 'lastMessageAt', 'lastOrderAt']),
  User: new Set(['quickLoginDeviceId', 'quickLoginLockedUntil']),
};
/** تحديث لا يمسّ إلا حقول العدّادات؟ */
export function isQuietUpdate({ model, action, args }) {
  const quiet = QUIET_FIELDS[model];
  if (!quiet || (action !== 'update' && action !== 'updateMany')) return false;
  const keys = Object.keys(args?.data ?? {});
  return keys.length > 0 && keys.every(k => quiet.has(k));
}
const WRITE_ACTIONS = new Set([
  'create', 'createMany', 'createManyAndReturn', 'update', 'updateMany', 'upsert', 'delete', 'deleteMany',
  'executeRaw', 'executeRawUnsafe',
]);

let version = 0;
const listeners = new Set();
let trailing = null;

// إحصاء ما يُبطل — سطر في سجل PM2 كل 10 دقائق لمعرفة أي كتابة تُبطل المخبأ كثيراً.
const stats = new Map();
let statsSince = Date.now();
setInterval(() => {
  if (!stats.size) return;
  const top = [...stats.entries()].sort((a, b) => b[1] - a[1]).slice(0, 12).map(([k, n]) => `${k}×${n}`).join(' ');
  console.log(`[data-ver] v${version} ${Math.round((Date.now() - statsSince) / 60000)}min: ${top}`);
  stats.clear(); statsSince = Date.now();
}, 10 * 60 * 1000).unref();

function emit() {
  version++;
  for (const fn of listeners) { try { fn(version); } catch (e) { console.error('[data-ver] listener:', e?.message); } }
}

/** يزيد رقم النسخة الآن ثم مرة لاحقة بعد ثانيتين (للمعاملات). */
export function bumpDataVersion(reason = 'manual') {
  stats.set(reason, (stats.get(reason) || 0) + 1);
  emit();
  if (!trailing) trailing = setTimeout(() => { trailing = null; emit(); }, 2000);
}

/** رقم نسخة البيانات الحالي — مخبأ محسوب بنسخة أقدم = قديم. */
export const getDataVersion = () => version;

/** يُستدعى عند كل زيادة. يعيد دالة الإلغاء. */
export function onDataVersion(fn) { listeners.add(fn); return () => listeners.delete(fn); }

/** وسيط Prisma ($use): يزيد النسخة بعد كل كتابة فعلية ناجحة. */
export async function prismaDataVersionMiddleware(params, next) {
  const result = await next(params);
  if (WRITE_ACTIONS.has(params.action) && !(params.model && IGNORED.has(params.model)) && !isQuietUpdate(params)) {
    const many = params.action === 'updateMany' || params.action === 'deleteMany' || params.action === 'createMany';
    const n = many ? result?.count : (params.action.startsWith('executeRaw') ? result : 1);
    if (!(many && n === 0)) bumpDataVersion(`${params.model || 'raw'}.${params.action}`);
  }
  return result;
}
