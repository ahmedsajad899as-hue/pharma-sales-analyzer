import type { PageId } from '../App';
import type { IconName } from './icons';
import { NAV_ICON_BY_ID } from './icons';

export interface PageHeader {
  title: string;
  subtitle?: string;
}

/**
 * عنوان/وصف كل صفحة يظهر في الشريط العلوي الثابت (App-level topbar).
 * مصدر واحد مركزي — عدّل هنا فقط لتغيير ما يظهر لأي صفحة، بلا حاجة للمس الصفحة نفسها.
 * يعتمد أولاً على النص الفعلي الظاهر حالياً داخل كل صفحة (وليس بالضرورة تسمية القائمة
 * الجانبية، لأنهما يختلفان أحياناً — مثال: 'doctors' اسمه بالقائمة "تحليل الكولات"
 * لكن عنوانه الداخلي الفعلي "قائمة السيرفي").
 */
export const PAGE_HEADERS: Partial<Record<PageId, PageHeader>> = {
  'home':               { title: 'الرئيسية', subtitle: 'آخر تطورات مبيع الايتمات شهراً بشهر' },
  'dashboard':          { title: 'الكولات اليومية', subtitle: 'نظرة عامة على أداء المندوبين اليوم' },
  'rep-analysis':       { title: 'تحليل المبيعات', subtitle: 'رفع وإدارة ملفات المبيعات' },
  'upload':             { title: 'رفع الملفات', subtitle: 'رفع وإدارة ملفات المبيعات' },
  'doctors':            { title: 'قائمة السيرفي' },
  'monthly-plans':      { title: 'البلانات الشهرية' },
  'daily-plan':         { title: 'البلان اليومي', subtitle: 'زيارات اليوم ونسبة التحقيق' },
  'master-survey':      { title: 'السيرفيات', subtitle: 'قوائم الأطباء والصيدليات المشتركة من الإدارة' },
  'rep-field-survey':  { title: 'سيرفي المندوب العلمي', subtitle: 'أطباء وصيدليات منطقتك مع موقع كل اسم' },
  'fms':                { title: 'FMS — عينات شهرية' },
  'sales-data':         { title: 'ستوك المذاخر', subtitle: 'تحليل ملفات Excel مع البحث المتعدد' },
  'stock-ledger':       { title: 'رصيد المذاخر', subtitle: 'المتبقّي فعلاً في كل مذخر ومتى يحتاج طلبية جديدة' },
  'warehouse-registry': { title: 'قاعدة المذاخر', subtitle: 'اسم المذخر ومحافظته وأسماؤه البديلة ومندوبه التجاري — توحيد الاسم في كل الملفات' },
  'pharmacy-links':    { title: 'صيدلياتي والبونص', subtitle: 'الصيدليات المرتبطة بك: فواتير ايتماتك والبونص المطلوب' },
  'client-registry':   { title: 'قاعدة الزبائن', subtitle: 'قاعدة موحدة لكل المكاتب — الصيدليات وأطباؤها ومواقعها، مع مبيعاتك وزياراتك' },
  'app-usage':          { title: 'سجل الدخول', subtitle: 'من دخل للتطبيق، متى، وماذا استخدم' },
  'ai-costs':           { title: 'مصاريف الذكاء', subtitle: 'ما ينفّذه الذكاء الاصطناعي في البرنامج وما يكلّفه تشغيله' },
  'smart-ask':          { title: 'اسأل بياناتك', subtitle: 'اكتب ما تريد — نص أو إكسل أو صورة من بيانات التطبيق' },
  'office-stock':       { title: 'ستوك المكتب', subtitle: 'جرد مخزن المكتب − ما خرج في ملفات المبيع (مبيع + بونص + تعويض) + الإرجاع = الرصيد الحالي' },
  'stock-flow':         { title: 'تحريك المذاخر', subtitle: 'الافتتاحي + التعزيز − الثانوي = الكمية المتحركة، موزّعة بين تجاري / علمي / مباشر' },
  'distributor-sales':  { title: 'تحليل مبيعات الموزعين', subtitle: 'رفع وتحليل ملفات Excel بتنسيق امازون / فريق' },
  'file-filter':        { title: 'تنقية الملفات' },
  'pharmacy-analysis':  { title: 'تحليل الصيدليات والمبيعات' },
  'item-analysis':      { title: 'تحليل الإيتم' },
  'showcase-3d':        { title: 'العرض ثلاثي الأبعاد', subtitle: 'أضف أي صورة لتُعرض كمجسّم ثلاثي الأبعاد' },
  'quiz-assist':        { title: 'مساعد الأسئلة (تجريبي)', subtitle: 'اقتراح الجواب من لقطة شاشة أو نص' },
  'account-builder':    { title: 'الحساب', subtitle: 'إنشاء حسابات ومعادلات خاصة بالإيتمات' },
  'bonus-sales':        { title: 'مبيعات البونص والتعويضات', subtitle: 'رفع ومقارنة ملفات المبيعات والتعويضات — متابعة تسليم البونص' },
  'reports':            { title: 'التقارير' },
  'users':              { title: 'المستخدمين' },
  'commercial':         { title: 'القسم التجاري' },
  'org-structure':      { title: 'الهيكلية' },
  'aqdar-export':       { title: 'أقدر' },
  'province-teams':     { title: 'فرق المحافظات', subtitle: 'تيم ليدر المحافظة ومندوبو الشركات — تغطية المحافظة ومبيع المندوب' },
  'rep-orders':         { title: 'طلبيات المذاخر', subtitle: 'كتابة طلبيات اليوم وإرسالها لواتساب المذخر — مقسّمة حسب التاريخ والمذخر وحالة التجهيز' },
  'rep-sales':          { title: 'مبيعات المندوبين' },
  'warehouse-dispatch': { title: 'إرسال للمذاخر', subtitle: 'إرسال الطلبيات لواتساب المذاخر واستقبال ردّ التجهيز والفاتورة' },
  'wa-campaigns':       { title: 'حملات واتساب', subtitle: 'عروض الايتمات لقائمة أرقام من الإكسل عبر رقم البوت الرسمي' },
  'wa-chats':           { title: 'محادثات واتساب', subtitle: 'ما يدور بين رقم البوت الرسمي والمذاخر والزبائن — والرد من رقم البوت' },
  'items-catalog':      { title: 'الايتمات والأسعار', subtitle: 'ايتمات شركاتك وأسعارها — أي تعديل هنا يُعتمد عند الجميع فوراً' },
  'roleplay':           { title: 'محاكاة الزيارة', subtitle: 'تدرّب على زيارة الطبيب بالصوت وخذ تقييمك' },
  'team-engagement':    { title: 'نشاط الفريق', subtitle: 'مدى استخدام مدير الشركة ومدير المنتج والموارد البشرية والموظفين للتطبيق' },
  'representatives':    { title: 'المندوبين' },
  'scientific-reps':    { title: 'المندوبون العلميون' },
};

const FALLBACK_ICON: IconName = 'navDashboard';

/** المسوّق يزور الصيدليات فقط — عناوين بلا ذكر الأطباء. */
const MARKETER_PAGE_HEADERS: Partial<Record<PageId, PageHeader>> = {
  'master-survey':    { title: 'السيرفيات', subtitle: 'قوائم الصيدليات المشتركة من الإدارة' },
  'rep-field-survey': { title: 'سيرفي الصيدليات', subtitle: 'صيدليات منطقتك مع موقع كل اسم' },
};

export function getPageHeader(pageId: PageId, fallbackTitle: string, isMarketer = false): PageHeader {
  return (isMarketer ? MARKETER_PAGE_HEADERS[pageId] : undefined) ?? PAGE_HEADERS[pageId] ?? { title: fallbackTitle };
}

export function getPageHeaderIcon(pageId: PageId): IconName {
  return (NAV_ICON_BY_ID[pageId] as IconName) ?? FALLBACK_ICON;
}
