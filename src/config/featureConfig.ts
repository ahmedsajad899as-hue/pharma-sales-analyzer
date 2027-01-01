// ╔══════════════════════════════════════════════════════════════════════════╗
// ║  المصدر الوحيد للحقيقة لصفحات الشريط الجانبي (Sidebar) وشجرة صلاحيات      ║
// ║  المستخدمين (Super Admin → المميزات).                                    ║
// ║                                                                          ║
// ║  Sidebar.tsx يستورد NAV_ITEMS و FEATURE_PAGE_MAP من هنا مباشرة —         ║
// ║  فأي صفحة تُضاف هنا تظهر تلقائياً في القائمة الجانبية الحقيقية وفي شاشة  ║
// ║  «المميزات» عند الأدمن، بنفس الاسم والأيقونة وترتيب الظهور، دون الحاجة   ║
// ║  لتكرار كتابتها في مكانين.                                               ║
// ║                                                                          ║
// ║  ما لا يزال يدوياً: الميزات الفرعية (تبويبات/أزرار داخل صفحة) — أضفها    ║
// ║  إلى PAGE_CHILDREN[pageId] عند إنشائها، ثم أغلقها في مكانها بـ           ║
// ║  hasFeature('key'). لو نسيت، ستحصل على تحذير في console (وضع dev فقط)   ║
// ║  لأن ALL_FEATURE_KEYS المُصدَّرة من هنا تُستخدم للتحقق من كل مفتاح يُمرَّر ║
// ║  إلى hasFeature() في AuthContext.                                       ║
// ║                                                                          ║
// ║  ⚠️ صفحة جديدة = مخفية عن الجميع حتى يفعّلها السوبر أدمن (قاعدة ثابتة): ║
// ║  أضف مفتاحها في FEATURE_PAGE_MAP **وفي OPT_IN_FEATURES** أدناه.          ║
// ╚══════════════════════════════════════════════════════════════════════════╝

export interface NavItemDef {
  id: string;
  labelAr: string;
  i18nKey?: 'dashboard' | 'doctors' | 'monthlyPlans' | 'dailyPlan' | 'reports' | 'users';
  icon: string;
  /** [] = مرئية لكل الأدوار */
  roles: string[];
}

// نفس القائمة التي تُبنى منها القائمة الجانبية الحقيقية للمستخدم (Sidebar.tsx)
export const NAV_ITEMS: NavItemDef[] = [
  { id: 'home',              labelAr: 'الرئيسية',                  icon: '🏠', roles: ['admin','manager','company_manager','product_manager','office_manager','commercial_supervisor','commercial_team_leader','user','supervisor','team_leader','office_employee','office_hr'] },
  { id: 'dashboard',         labelAr: 'الكولات اليومية',           i18nKey: 'dashboard',    icon: '📞', roles: [] },
  { id: 'rep-analysis',      labelAr: 'تحليل المبيعات',             icon: '📂', roles: ['scientific_rep','team_leader','supervisor','company_manager','admin','manager','product_manager','office_manager','commercial_supervisor','commercial_team_leader','user','office_employee','office_hr'] },
  { id: 'doctors',           labelAr: 'تحليل الكولات',              i18nKey: 'doctors',      icon: '🏥', roles: [] },
  { id: 'monthly-plans',     labelAr: 'البلان الشهري',              i18nKey: 'monthlyPlans', icon: '📅', roles: [] },
  { id: 'daily-plan',        labelAr: 'البلان اليومي',              i18nKey: 'dailyPlan',    icon: '📆', roles: ['scientific_rep','team_leader','supervisor','company_manager','admin','manager','user','office_employee','office_hr','product_manager'] },
  { id: 'rep-field-survey', labelAr: 'سيرفي المندوب',            icon: '📍', roles: ['scientific_rep','company_manager','office_manager','office_hr','office_employee','team_leader','supervisor','manager','admin'] },
  { id: 'master-survey',     labelAr: 'سيرفي اوردين',               icon: '🗂️', roles: [] },
  { id: 'fms',               labelAr: 'FMS — عينات شهرية',         icon: '🧪', roles: ['company_manager','admin','manager','office_employee','office_hr','product_manager'] },
  { id: 'sales-data',        labelAr: 'ستوك المذاخر',              icon: '📊', roles: [] },
  { id: 'stock-ledger',      labelAr: 'رصيد المذاخر',             icon: '📉', roles: [] },
  { id: 'stock-flow',        labelAr: 'تحريك المذاخر',            icon: '🔀', roles: [] },
  { id: 'warehouse-registry', labelAr: 'قاعدة المذاخر',           icon: '🏪', roles: ['office_employee'] },
  { id: 'client-registry',    labelAr: 'قاعدة الزبائن',           icon: '📇', roles: ['office_employee', 'office_manager', 'office_hr', 'company_manager'] },
  { id: 'smart-ask',         labelAr: 'اسأل بياناتك',             icon: '💬', roles: ['admin','manager','company_manager','product_manager','office_manager','office_hr','office_employee','user'] },
  { id: 'office-stock',      labelAr: 'ستوك المكتب',              icon: '🏢', roles: ['admin','manager','company_manager','product_manager','office_manager','office_hr','office_employee','user'] },
  { id: 'distributor-sales', labelAr: 'تحليل الموزعين',             icon: '📦', roles: [] },
  { id: 'file-filter',       labelAr: 'تنقية الملفات',              icon: '🗂️', roles: ['admin','manager','company_manager','product_manager','office_manager','commercial_supervisor','commercial_team_leader','user','office_employee','office_hr'] },
  { id: 'pharmacy-analysis', labelAr: 'Pharmacy Net',                icon: '🔬', roles: ['admin','manager','company_manager','product_manager','office_manager','commercial_supervisor','commercial_team_leader','user','scientific_rep','supervisor','team_leader','office_employee','office_hr'] },
  { id: 'item-analysis',     labelAr: 'تحليل الإيتم',                icon: '🔍', roles: ['admin','manager','company_manager','product_manager','office_manager','commercial_supervisor','commercial_team_leader','user','scientific_rep','supervisor','team_leader','office_employee','office_hr'] },
  { id: 'showcase-3d',       labelAr: 'العرض ثلاثي الأبعاد',         icon: '🧊', roles: ['admin','manager','company_manager','product_manager','office_manager','commercial_supervisor','commercial_team_leader','user','scientific_rep','supervisor','team_leader','office_employee','office_hr'] },
  { id: 'quiz-assist',       labelAr: 'مساعد الأسئلة (تجريبي)',     icon: '🧠', roles: ['admin','manager'] },
  { id: 'account-builder',   labelAr: 'الحساب',                     icon: '🧮', roles: ['admin','manager','company_manager','product_manager','office_manager','commercial_supervisor','commercial_team_leader','user','scientific_rep','supervisor','team_leader','office_employee','office_hr'] },
  { id: 'bonus-sales',       labelAr: 'Bonus',                      icon: '🎁', roles: ['admin','manager','company_manager','team_leader','commercial_team_leader','commercial_supervisor','office_manager','scientific_rep','commercial_rep','office_employee','office_hr','product_manager'] },
  { id: 'reports',           labelAr: 'التقارير',                   i18nKey: 'reports',      icon: '📋', roles: ['admin','manager','product_manager','office_manager','commercial_supervisor','commercial_team_leader','user','office_employee','office_hr'] },
  { id: 'users',             labelAr: 'المستخدمين',                 i18nKey: 'users',        icon: '👥', roles: ['admin','manager','company_manager','product_manager','office_manager','commercial_supervisor','commercial_team_leader','user','scientific_rep','team_leader','supervisor','office_employee','office_hr'] },
  { id: 'commercial',        labelAr: 'التجاري',                    icon: '💰', roles: ['commercial_rep','commercial_team_leader','commercial_supervisor','office_manager','admin','manager','office_employee','office_hr','product_manager'] },
  { id: 'org-structure',     labelAr: 'الهيكلية',                   icon: '🏗️', roles: ['company_manager','admin','manager','office_manager','supervisor','product_manager','team_leader','commercial_supervisor','commercial_team_leader','office_employee','office_hr'] },
  { id: 'aqdar-export',      labelAr: 'أقدر',                       icon: '📤', roles: ['admin','manager','company_manager','product_manager','office_manager','commercial_supervisor','commercial_team_leader','user','office_employee','office_hr'] },
  { id: 'team-engagement',   labelAr: 'نشاط الفريق',                icon: '📈', roles: ['office_manager'] },
  { id: 'province-teams',    labelAr: 'فرق المحافظات',              icon: '🗺️', roles: ['admin','manager','office_manager','office_hr','office_employee','user','company_manager','supervisor','product_manager','team_leader','scientific_rep'] },
  { id: 'rep-orders',        labelAr: 'طلبيات المذاخر',             icon: '🧾', roles: ['admin','manager','office_manager','office_hr','office_employee','user','company_manager','supervisor','product_manager','team_leader','scientific_rep','commercial_supervisor','commercial_team_leader','commercial_rep'] },
  { id: 'rep-sales',         labelAr: 'مبيعات المندوبين',           icon: '💵', roles: ['admin','manager','office_manager','office_hr','office_employee','user','company_manager','supervisor','product_manager','team_leader','scientific_rep','commercial_supervisor','commercial_team_leader','commercial_rep'] },
  { id: 'warehouse-dispatch', labelAr: 'إرسال للمذاخر',             icon: '🚚', roles: ['admin','manager','office_manager','office_hr','office_employee','user','company_manager','supervisor','product_manager','team_leader','commercial_supervisor','commercial_team_leader'] },
  { id: 'wa-chats',          labelAr: 'محادثات واتساب',             icon: '💬', roles: ['admin','manager','office_manager','office_hr','office_employee','user','company_manager','supervisor','product_manager','team_leader','commercial_supervisor','commercial_team_leader'] },
  { id: 'rep-followup',      labelAr: 'متابعة المندوبين',           icon: '🎯', roles: ['admin','manager','company_manager','team_leader','supervisor','office_manager','product_manager','commercial_supervisor','commercial_team_leader','office_employee','office_hr','scientific_rep'] },
  { id: 'wa-campaigns',      labelAr: 'حملات واتساب',               icon: '📣', roles: ['office_employee','office_manager','office_hr','admin'] },
  { id: 'items-catalog',     labelAr: 'الايتمات والأسعار',         icon: '💊', roles: ['company_manager','office_manager','office_hr','office_employee','product_manager','admin','manager'] },
  { id: 'roleplay',          labelAr: 'محاكاة الزيارة',            icon: '🎭', roles: ['scientific_rep','team_leader','supervisor','company_manager','product_manager','office_manager','office_hr','office_employee','admin','manager'] },
  { id: 'pharmacy-links',    labelAr: 'صيدلياتي والبونص',          icon: '🎁', roles: ['scientific_rep','commercial_rep','team_leader','supervisor','company_manager','product_manager','commercial_team_leader','commercial_supervisor','office_manager','office_hr','office_employee'] },
  { id: 'app-usage',         labelAr: 'سجل الدخول',                icon: '🕓', roles: ['office_employee'] },
  { id: 'ai-costs',          labelAr: 'مصاريف الذكاء',             icon: '🧾', roles: [] },
  { id: 'motivation',       labelAr: 'التحفيز',                    icon: '🏆', roles: ['admin','manager','company_manager','team_leader','supervisor','office_manager','product_manager','commercial_supervisor','commercial_team_leader','office_employee','office_hr','scientific_rep'] },
];

// مفتاح ميزة ← يخفي هذا المفتاح صفحة كاملة عند تعطيله (يمكن لعدة مفاتيح أن تشير لنفس الصفحة)
export const FEATURE_PAGE_MAP: Record<string, string> = {
  home_page:          'home',
  dashboard_page:     'dashboard',
  monthly_plans:      'monthly-plans',
  daily_plans:        'daily-plan',
  reports:            'reports',
  rep_analysis:       'rep-analysis',
  rep_files:          'rep-analysis',
  users_list:         'users',
  master_survey:      'master-survey',
  rep_field_survey:   'rep-field-survey',
  free_samples:       'fms',
  distributor_sales:  'distributor-sales',
  sales_data:         'sales-data',
  stock_ledger:       'stock-ledger',
  stock_flow:         'stock-flow',
  office_stock:       'office-stock',
  smart_ask:          'smart-ask',
  warehouse_registry: 'warehouse-registry',
  client_registry:    'client-registry',
  pharmacy_links:     'pharmacy-links',
  file_filter:        'file-filter',
  bonus_sales:        'bonus-sales',
  doctors_page:       'doctors',
  pharmacy_analysis:  'pharmacy-analysis',
  item_deep_analysis: 'item-analysis',
  showcase_3d:        'showcase-3d',
  account_builder:    'account-builder',
  commercial_page:    'commercial',
  org_structure:      'org-structure',
  aqdar_export:       'aqdar-export',
  team_engagement:    'team-engagement',
  rep_followup:       'rep-followup',
  motivation_page:    'motivation',
  province_teams:     'province-teams',
  rep_orders:         'rep-orders',
  rep_sales:          'rep-sales',
  warehouse_dispatch: 'warehouse-dispatch',
  wa_chats:           'wa-chats',
  wa_campaigns:       'wa-campaigns',
  items_catalog:      'items-catalog',
  roleplay:           'roleplay',
  ai_costs:           'ai-costs',
  app_usage:          'app-usage',
};

// وصف كل صفحة يظهر للأدمن في شاشة المميزات
export const PAGE_DESCRIPTIONS: Record<string, string> = {
  'home':              'الرئيسية — آخر تطورات مبيع الايتمات المتابَعة شهراً بشهر: الكمية والقيمة لكل ايتم وتوزيعها على المحافظات',
  'dashboard':         'الكولات اليومية — تسجيل ومتابعة زيارات اليوم',
  'rep-analysis':      'صفحة رفع وتحليل ملفات بيانات المندوبين',
  'doctors':           'صفحة إدارة الأطباء والزيارات (قائمة السيرفي) — متاحة لجميع الأدوار',
  'monthly-plans':     'صفحة إنشاء وإدارة البلانات الشهرية',
  'daily-plan':        'صفحة البلان اليومي — جدولة ومتابعة الزيارات اليومية',
  'master-survey':     'صفحة سيرفي اوردين — الاطلاع على قوائم الأطباء والصيدليات المركزية',
  'rep-field-survey': 'سيرفي المندوب العلمي — تسجيل الأطباء والصيدليات الميدانية مع موقع كل اسم، وإحصاء حسب المنطقة، وعرض مندوبي الشركة للاطلاع والتصدير (أرشيف توثيقي)',
  'fms':               'صفحة إدارة العينات المجانية الشهرية الموزعة على الأطباء',
  'sales-data':        'صفحة تحليل ستوكات المخازن — رفع ملفات Excel وعرض الجداول والتحليل',
  'stock-ledger':      'صفحة رصيد المذاخر — متابعة ما تبقّى فعلاً في كل مذخر: الستوك الافتتاحي + التعزيزات − المبيع، مع تنبيه إعادة الطلبية',
  'warehouse-registry': 'قاعدة المذاخر — كل مذخر بمحافظته وأسمائه البديلة (العناية = العناية الطبية = العناية المتميزة) ومندوبه التجاري؛ تُستعمل لتوحيد اسم المذخر في ملفات ميركاتو واللكوديشن ومبيع المكتب والستوك وطلبيات الكروبات، مع اقتراح الأسماء غير المعروفة لربطها بضغطة',
  'pharmacy-links':    'صيدلياتي والبونص — الصيدليات التي ربطت حسابها بالمندوب: فواتير ايتماته والبونص المطلوب منه وتأشير تسليمه. المدير يرى ما يخص فريقه.',
  'client-registry':   'قاعدة الزبائن — قاعدة واحدة لكل المكاتب: سجل باسم ثابت لكل صيدلية وأطبائها (المنطقة والمحافظة والموقع والملاحظات)، يضيف عليها المكتب أو مدير الشركة، وتُجمع تحته مبيعات وإرجاع المكتب وميركاتو واللكوديشن والزيارات والطلبيات، مع نسب التغطية حسب المحافظة والمنطقة، وخريطة، وربط الأسماء غير المعروفة',
  'smart-ask':         'اسأل بياناتك — يكتب المستخدم المعلومة أو الإكسل الذي يريده بكلامه، فتُجمع من ملفات المبيعات ورصيد المذاخر والزيارات وتُعرض نصاً أو جدول إكسل أو صورة، ضمن صلاحيات الحساب نفسها',
  'office-stock':      'صفحة ستوك المكتب — رفع جرد مخزن المكتب (كل ايتم ووجباته وكمياته وتواريخ انتهائها) وحساب الرصيد الحالي تلقائياً: يُطرح كل ما خرج في ملفات مبيع المكتب (مبيع + بونص/فري + تعويض) ويُضاف الإرجاع، مع تنبيه النافد والمنخفض وقريب الانتهاء وبحث حسب الايتم أو الشركة أو الوجبة',
  'stock-flow':        'صفحة تحريك المذاخر — دورة شهرية لكل مذخر: الستوك الافتتاحي + التعزيز − الثانوي = الكمية المتحركة، موزّعة بين مبيع التجاري والعلمي والمذخر نفسه',
  'distributor-sales': 'رفع وتحليل ملفات Excel بتنسيق امازون / فريق — شهر3 / شهر4 / اعادة الفوترة',
  'file-filter':       'صفحة تنقية وتنظيف ملفات Excel وحذف الصفوف المكررة أو غير الصالحة',
  'pharmacy-analysis': 'صفحة Pharmacy Net — تحليل شامل لشبكة الصيدليات والإيتمات مقارنة بمبيعات المندوبين',
  'showcase-3d':       'العرض ثلاثي الأبعاد — معرض حرّ لأي صور (منتجات، أشخاص، أماكن) تُعرض كمجسّمات ثلاثية الأبعاد في دوّار متحرك مثل لوحة الرئيسية',
  'quiz-assist':       'نسخة تجريبية: اقتراح الجواب الصحيح لأسئلة الاختيار من متعدد من لقطة شاشة أو نص عبر الذكاء الاصطناعي',
  'item-analysis':     'صفحة تحليل الإيتم — تحليل ذكي شامل لأي إيتم: المبيع، الإرجاعات، المناطق، المندوبين، زيارات الأطباء والصيدليات، الفيدباك + توصيات الذكاء الاصطناعي',
  'account-builder':   'صفحة الحساب — إنشاء حسابات ومعادلات خاصة بالإيتمات وتطبيقها بإدخال الأرقام والتفاصيل',
  'bonus-sales':       'رفع ملفات مبيعات البونص ومقارنتها بملفات التعويضات — مع تتبع تسليم البونص للصيدليات',
  'reports':           'صفحة عرض التقارير والإحصائيات',
  'users':             'صفحة عرض وإدارة قائمة المستخدمين',
  'commercial':        'صفحة التجاري — متابعة مبيعات وزيارات المندوبين التجاريين',
  'org-structure':     'صفحة الهيكلية — عرض الهيكل التنظيمي للمكتب/الشركة',
  'aqdar-export':      'صفحة أقدر — تحويل ملف البلان الشهري (طبيب/تخصص/كلاس/صيدلية/منطقة/ايتم) إلى ملف Excel بصيغة أقدر (task-type, rep-name, rep-id, client-id, schedule, note)',
  'motivation':        'صفحة التحفيز — سباق المندوبين نحو التارگت، أوسمة وإنجازات (أول طلبية، أطباء جدد، محقق التارگت 3 أشهر…) ومنصّة تتويج أبطال الشهر. الأرقام من لقطات متابعة المندوبين',
  'rep-followup':      'صفحة متابعة المندوبين — مؤشّر أداء لكل مندوب علمي من خمس عائلات (التارجت، الزيارات، التغطية، التطوّر، الانضباط) بمعايير يضبطها المدير، مع ملخّص يومي يُرسل للمندوب على التطبيق/تلكرام',
  'rep-orders':        'صفحة طلبيات المذاخر — المندوب يكتب طلبياته اليومية (الصيدلية، المنطقة، المذخر، الأصناف والكميات وصورة الفاتورة) ويرسلها لرقم واتساب المذخر بضغطة، والمدير يرى طلبيات فريقه مقسّمة حسب التاريخ والمذخر وحالة التجهيز',
  'rep-sales':         'صفحة مبيعات المندوبين — أرشيف كل طلبيات المندوب: مكتب، مذخر (هي نفسها في «طلبيات المذاخر»)، لكوديشن (بفاتورتها)، ميركاتو. تُؤكَّد من الملفات المرفوعة أو تجهيز المذخر أو يدوياً، والمدير يرى ما سجّله فريقه ومجموع كل مندوب وكل ايتم. سجلّ مستقل لا يدخل التقارير',
  'warehouse-dispatch': 'صفحة إرسال للمذاخر — الطلبيات تُرسل تلقائياً (أو بعد موافقة المدير) لواتساب المذخر عبر البوت أو لكروب المذخر، والمذخر يرد بأزرار (تم التجهيز/جزئي/رفض) أو بصورة الفاتورة فتتحدّث الحالة ويُشعَر المندوب، مع تحويل تلقائي للمذخر البديل عند الرفض أو عدم الرد',
  'wa-chats':          'صفحة محادثات واتساب — كل ما يدور بين رقم البوت الرسمي والمذاخر والمندوبين/الزبائن (الرسائل الواردة حتى ما لا يفهمه البوت، وردود البوت، والطلبيات المرسلة)، مع ردّ يدوي من رقم البوت خلال 24 ساعة من آخر رسالة للطرف الآخر. المدير يرى مذاخره وأرقام فريقه فقط',
  'province-teams':    'صفحة فرق المحافظات — هيكلية المكاتب ذات التيم ليدر المشترك لكل محافظة: مندوب علمي لكل شركة (أو مندوب لشركتين بتقسيم الايتمات)، وحسبتان لكل مندوب: تغطية المحافظة من ملفات المكتب، ومبيع المندوب (ميركاتو واللكوديشن باسمه)',
  'wa-campaigns':      'صفحة حملات واتساب — موظف المكتب يرفع ملف إكسل (أسماء وأرقام) ويرسل عرضاً على ايتم بقالب تسويقي معتمد من Meta عبر رقم البوت الرسمي، ويتابع من وصلته وقرأها ومن ضغط «اطلب الآن» أو «إيقاف العروض». كل رسالة مدفوعة من Meta',
  'items-catalog':     'صفحة الايتمات والأسعار — مدير الشركة أو إدارة المكتب يعدّل ايتمات شركاته (الاسم، الاسم العلمي، الجرعة، الشكل، سعر المكتب، سعر المذخر، المسج العلمي) ويضيف ايتمات جديدة وينقل الايتم بين شركاته. التعديل يُكتب على كتالوج السوبر أدمن نفسه فيُعتمد عند الجميع فوراً، ويظهر في «تغييرات المناطق» عند السوبر أدمن',
  'roleplay':          'محاكاة الزيارة — المندوب العلمي يزور طبيباً افتراضياً يتكلم معه بالصوت عن ايتم معيّن، ثم يأخذ تقييماً لكلامه ومعلوماته. المدير يكتب البطاقات العلمية ويرسل اختبارات ويرى نتائج فريقه. فعّلها للمندوبين ولمدرائهم معاً',
  'app-usage':         'سجل الدخول — من دخل للتطبيق ومتى وماذا استخدم ومن أي جهاز، مع بيانات صاحب الحساب. يعرض حسابات مكتبه فقط',
  'ai-costs':          'مصاريف الذكاء — كم عملية نفّذها الذكاء الاصطناعي لكل البرنامج شهرياً وكلفتها، مع مصاريف التشغيل والاشتراك. التسعيرة تُضبط من «استهلاك الذكاء» ← «التسعير والاشتراك»',
  'team-engagement':   'صفحة نشاط الفريق — متابعة مدى استخدام مدير الشركة ومدير المنتج والموارد البشرية وموظفي المكتب للتطبيق (مدير المكتب فقط)',
};

// ── مجموعات أدوار يُعاد استخدامها في تقييد ميزات فرعية معيّنة ──────────────
export const COMMERCIAL_ROLES = ['commercial_rep','commercial_team_leader','commercial_supervisor','admin','manager','office_manager','company_manager'];
export const REP_ROLES        = ['scientific_rep','team_leader','supervisor','admin','manager','company_manager','product_manager','office_manager'];

export interface FeatureNode {
  key?:       string;
  label:      string;
  icon:       string;
  desc?:      string;
  onlyRoles?: string[];
  children?:  FeatureNode[];
}

// ╔══════════════════════════════════════════════════════════════════════════╗
// ║  MANDATORY RULE — الميزات الفرعية (تبويب/زر/حقل داخل صفحة موجودة)        ║
// ║  أضفها هنا في PAGE_CHILDREN[pageId] فوراً بـ key عربي ووصف وأيقونة،      ║
// ║  ثم أغلقها في المكوّن المناسب عبر: hasFeature('key')                    ║
// ║  (الصفحات نفسها — الخانة الأم — لا تحتاج أي إضافة يدوية: تُشتق تلقائياً  ║
// ║  من NAV_ITEMS أعلاه بمجرد إضافتها إلى الشريط الجانبي الحقيقي)            ║
// ╚══════════════════════════════════════════════════════════════════════════╝
export const PAGE_CHILDREN: Record<string, FeatureNode[]> = {
  'rep-field-survey': [
    { key: 'rep_field_survey_shared', label: 'إظهار سيرفي الزملاء واقتراح الأسماء', icon: '🤝', onlyRoles: ['scientific_rep'],
      desc: 'مفعّل (الافتراضي): يرى المندوب أسماء زملاء مكتبه في مناطقه، وعند كتابة اسم يُقترح عليه الطبيب/الصيدلية الموجودة فيؤكّدها ويصحّح موقعها بدل إدخالها مكررة. مطفأ: سيرفي مستقل — لا يرى إلا ما يسجّله هو، ثم يُقارَن بالسيرفي السابق لمناطقه من زر «مقارنة بالسيرفي السابق»' },
    { key: 'rep_field_survey_checklist', label: 'قائمة منطقتي', icon: '📋',
      desc: 'تبويب «قائمة منطقتي»: أسماء المنطقة المعروفة يمرّ عليها المندوب واحداً واحداً (✅ موجود / ❌ مغلق) مع عدّاد الإنجاز — ليوم السيرفي الشامل. مخفي افتراضياً حتى يفعّله السوبر أدمن' },
    { key: 'rep_survey_track', label: 'مسار المندوب', icon: '🛣️', onlyRoles: ['office_employee'],
      desc: 'تبويب «مسار المندوب»: حركة المندوب في يوم السيرفي على الشوارع، محسوبة من موقع ووقت كل اسم سجّله أو أكّده. مخفي افتراضياً حتى يفعّله السوبر أدمن' },
  ],
  'dashboard': [
    { key: 'call_log',   label: 'سجل إضافة الزيارات',    icon: '📝', desc: 'نموذج تسجيل الزيارة اليومية وإدخال البيانات' },
    { key: 'daily_map',   label: 'خريطة الزيارات اليومية',  icon: '🗺️', desc: 'عرض مواقع الزيارات على الخريطة التفاعلية'   },
  ],
  'doctors': [
    { key: 'visit_analysis_tab', label: 'تحليل الزيارات',           icon: '📍', desc: 'تبويب تحليل أداء الزيارات اليومية'               },
    { key: 'doctors_list_tab',   label: 'قائمة الأطباء',             icon: '📋', desc: 'تبويب عرض وإدارة قائمة الأطباء'                 },
    { key: 'archive_tab',        label: 'أرشيف السيرفي',             icon: '📚', desc: 'تبويب أرشيف يدوي مستقل لتتبع أطباء السيرفي'    },
    { key: 'my_visits_tab',      label: 'زياراتي',                  icon: '📝', desc: 'تبويب زيارات المندوب التجاري', onlyRoles: COMMERCIAL_ROLES },
    { key: 'pharmacies_tab',     label: 'قائمة الصيدليات',           icon: '🏪', desc: 'تبويب قائمة الصيدليات',        onlyRoles: COMMERCIAL_ROLES },
    { key: 'doctor_fields',      label: 'الحقول التفصيلية للطبيب',  icon: '🩺', desc: 'التخصص والمنطقة والصيدلية والملاحظات'          },
    { key: 'visits_import',      label: 'استيراد الزيارات من إكسل', icon: '📥', desc: 'استيراد زيارات الأطباء بالجملة من ملف إكسل خارجي بدل تسجيلها واحدة تلو الأخرى' },
    { key: 'visits_dofied_pull', label: 'استيراد الكولات من دوفايد', icon: '☁️', desc: 'زر يسحب كولات المندوبين من دوفايد من آخر يوم مرفوع حتى الآن ويعرضها للتدقيق — بلا تكرار' },
  ],
  'monthly-plans': [
    { key: 'wish_list', label: 'قائمة الطلبات', icon: '📋', desc: 'قائمة الأطباء المطلوب زيارتهم بالأولوية ضمن البلان الشهري' },
  ],
  'rep-analysis': [
    { key: 'rep_files',        label: 'رفع وعرض الملفات',          icon: '📤', desc: 'رفع ملفات Excel وعرض نتائج التحليل', onlyRoles: REP_ROLES },
    { key: 'currency_convert', label: 'تحويل العملة في التحليل',    icon: '💱', desc: 'تحويل أسعار الملفات من الدينار إلى الدولار عند التحليل — يُضبط لكل ملف على حدة', onlyRoles: REP_ROLES },
    { key: 'targets_tab',      label: 'التارگت الشهري',             icon: '🎯', desc: 'تبويب إدارة التارگت الشهري للمندوبين ومقارنته بالمبيعات' },
    { key: 'manual_sales_entry', label: 'إضافة مبيعات يدوياً',      icon: '🧾', desc: 'إضافة مبيعات فواتير المذاخر غير الموجودة في الملفات، من صورة الفاتورة أو يدوياً', onlyRoles: REP_ROLES },
    { key: 'bot_invoice_condition', label: 'البوت ← ملف اللكوديشن', icon: '📥', desc: 'طلبيات وفواتير هذا الحساب في البوت (تلكرام/فايبر/واتساب) تُقرأ وتدخل ملف اللكوديشن كمبيعات بعد المراجعة. مطفأة = البوت يتجاهلها (إلا فواتير طلبيات المذاخر إن كانت مفعّلة)' },
    { key: 'bot_orders_review', label: 'مراجعة طلبيات البوت',       icon: '🤖', desc: 'طلبيات الصيدليات التي تصل عبر بوت تلكرام/فايبر (كلاماً أو صورة) — تُستخرَج بالذكاء الاصطناعي وتنتظر مراجعتك وتأكيدها قبل أن تُحفَظ كمبيعات' },
    { key: 'sci_exclude_pharmacy',   label: 'زر «بدون الفارمسي» 🏪',         icon: '🏪', desc: 'في تقرير العلميين: عزل مبيعات وارجاعات المكتب المحسوبة للفارمسي لاين' },
    { key: 'sci_exclude_commercial', label: 'زر «بدون التجاري» 💼',          icon: '💼', desc: 'في تقرير العلميين: عزل مبيعات وارجاعات المكتب المصنّفة «تجاري» في معلومات الزبون' },
    { key: 'sci_class_table',        label: 'جدول علمي / تجاري / فارمسي',   icon: '📊', desc: 'في خانة الصافي: جدول الكمية والقيمة حسب «معلومات الزبون»، ويقسّم جدول المنطقة/الايتم/المندوب بنفس التصنيف' },
    { key: 'sci_merge_warehouses',   label: 'دمج المذاخر مع العلمي',        icon: '🔗', desc: 'زر يدمج عمود «مذاخر» (ميركاتو/لكوديشن) مع «علمي» في جدول التصنيف' },
    { key: 'sci_pharmacy_warehouses', label: 'فارمسي: مكتب + مذاخر',        icon: '🏪', desc: 'زر في تقرير الشركة يضيف لعمود «فارمسي» مبيع المسوقين من المذاخر (ميركاتو/لكوديشن) لايتمات الشركة — للمقارنة فقط، لا يدخل صافي التقرير' },
    { key: 'warehouse_gap_import', label: 'مبيعات مذاخر ناقصة من ميركاتو', icon: '📑', desc: 'تنزيل نموذج إكسل خاص بالشركات والايتمات والمندوبين، لتوثيق مبيعات مذاخر لم تظهر في ملف ميركاتو، ثم رفعها لتُحتسب ضمنه', onlyRoles: ['company_manager', 'team_leader', 'supervisor', 'product_manager', 'office_manager', 'commercial_supervisor', 'commercial_team_leader'] },
    { key: 'province_condition_import', label: 'إدخال لكوديشن المحافظات (إكسل)', icon: '📥', desc: 'في «مندوبين المحافظات»: زر رفع إكسل اللكوديشن (بعمود المحافظة) إلى ملف اللكوديشن، ومقارنته بمبيع كل محافظة الكلي' },
    { key: 'sales_folder_link', label: 'ربط مجلد المبيعات', icon: '📁', desc: 'في صفحة رفع الملفات (الحاسبة، Chrome/Edge): ربط مجلد على الحاسبة تُحفظ فيه إكسلات المكتب وميركاتو اليومية، والتطبيق يرفع الجديد منها وحده كل 3 دقائق ما دام مفتوحاً. مطفأة = لا زر ولا مراقبة للمجلد', onlyRoles: REP_ROLES },
  ],
  'rep-orders': [
    { key: 'wa_order_form', label: 'نموذج الطلبية في واتساب', icon: '📝', desc: 'المندوب يكتب اسم الصيدلية لرقم البوت الرسمي فيرد البوت بنموذج داخل واتساب: ايتماته بقائمة منسدلة مع العدد والبونص، والمذخر، و«مبيع تمّ» (يدخل مبيعات المندوبين + طابور ملف اللكوديشن، ويُحسب مرة واحدة) أو «طلبية للمذخر» (تدخل طلبيات المذاخر وتُرسل حسب وضع حسابه). بلا ذكاء اصطناعي' },
    { key: 'bot_invoice_rep_orders', label: 'فواتير البوت ← طلبيات المذاخر', icon: '🧾', desc: 'صورة فاتورة يرسلها هذا الحساب للبوت تُطابق أولاً بطلبياته المفتوحة في «طلبيات المذاخر» (الصيدلية والأصناف والمذخر والتاريخ)؛ إن طابقت تُثبَّت عليها كتجهيز، وإلا تكمل لملف اللكوديشن. «#16» مع الصورة يحدد الطلبية، و«مبيعات» يرسلها للكوديشن مباشرة' },
    { key: 'rep_orders_image_send', label: 'إرسال الطلبية كصورة', icon: '🖼️', desc: 'الإرسال اليدوي للمذخر يرسل الطلبية صورةً (جدول الأصناف والكميات) مع نص قصير برقمها والصيدلية، بدل النص الكامل. بالموبايل تُشارك الصورة لواتساب/الكروب، وبالكمبيوتر تُنسخ ويُفتح الكروب للصق. بدونها تبقى الطلبية نصاً' },
    { key: 'rep_orders_viber_import', label: 'استيراد طلبيات الفايبر', icon: '📥', desc: 'زر «استيراد من الفايبر»: لصق رسائل كروب الفايبر أو سكرين شوت لها ← تُقرأ الصيدلية والأصناف والمذاخر والمندوب في جدول مراجعة، ثم تُنشأ الطلبيات وتُرسل لكروبات المذاخر بضغطة. وزرّا «نسخ الرد» و«نسخ الفاتورة» لإرجاع نتيجة التجهيز للفايبر' },
    { key: 'rep_orders_viber_images', label: 'قراءة صور الطلبيات (سكرين شوت)', icon: '🖼️', desc: 'داخل «فايبر / واتساب»: زر «صور» ولصق أو سحب أو مشاركة سكرين شوت ← الذكاء الاصطناعي يستخرج الطلبيات من الصورة. مطفأة = لصق النص فقط (بلا ذكاء اصطناعي). تعمل مع «استيراد طلبيات الفايبر»' },
    { key: 'rep_orders_viber_liq', label: '«فايبر / واتساب»: خانة لكوديشن', icon: '🧾', desc: 'داخل «فايبر / واتساب»: وجهة «لكوديشن» — الطلبية الملصوقة أو المكتوبة تُحفظ مبيعاً في ملف اللكوديشن باسم المندوب العلمي. مطفأة وحدها = كل الطلبيات «مذاخر». الخانتان مطفأتان = يختفي زر «فايبر / واتساب»' },
    { key: 'rep_orders_viber_wh', label: '«فايبر / واتساب»: خانة مذاخر', icon: '🏬', desc: 'داخل «فايبر / واتساب»: وجهة «مذاخر» — الطلبية تُنشأ في «طلبيات المذاخر» للإرسال للمذخر. مطفأة وحدها = كل الطلبيات «لكوديشن»' },
    { key: 'rep_orders_ai_read', label: 'قراءة الفاتورة بالذكاء', icon: '🤖', desc: 'عند مشاركة فاتورة المذخر للتطبيق: قراءتها بالذكاء الاصطناعي ومطابقتها بالطلبية وتعبئة الكميات المجهّزة، مع زر يطفئها المستخدم متى شاء. بدونها تُربط الصورة يدوياً بلا قراءة' },
  ],
  'reports': [
    { key: 'export_report', label: 'تصدير التقارير', icon: '⬇️', desc: 'إمكانية تصدير وطباعة التقارير' },
  ],
  'bonus-sales': [
    { key: 'bonus_sales_upload',   label: 'رفع ملف المبيعات',       icon: '📤', desc: 'رفع ملف Excel للمبيعات الأساسي' },
    { key: 'bonus_comp_upload',    label: 'رفع ملف التعويضات',      icon: '📎', desc: 'رفع ملف التعويضات ومطابقته مع المبيعات' },
    { key: 'bonus_delivery_mark',  label: 'تأشير تسليم البونص',     icon: '✓',  desc: 'تأشير تسليم البونص للصيدلية من قبل المندوب' },
    { key: 'bonus_assign_auto',    label: 'توزيع بونص تلقائي',      icon: '🤖', desc: 'توزيع صفوف البونص تلقائياً على المندوبين بحسب المناطق' },
    { key: 'bonus_assign_manual',  label: 'توزيع بونص يدوي',        icon: '🗂', desc: 'تعيين صفوف أو مناطق بونص يدوياً لمندوب محدد' },
    { key: 'bonus_my_rows',        label: 'بونصاتي (مندوب)',        icon: '🎁', desc: 'عرض قائمة البونصات المعيَّنة للمندوب الحالي' },
  ],
  'stock-ledger': [
    { key: 'stock_ledger_baseline',        label: 'تحديث الستوك الافتتاحي',  icon: '📥', desc: 'استيراد ستوك المذاخر من ملف Stock موجود أو ملف Excel — يصفّر القديم للأزواج الواردة فيه' },
    { key: 'stock_ledger_movement_upload', label: 'رفع المبيع والتعزيزات', icon: '🔄', desc: 'رفع ملف Excel للمبيع الخارج من المذاخر أو للتعزيزات الداخلة إليها' },
    { key: 'stock_ledger_manual',          label: 'إدخال حركة يدوية',      icon: '✍️', desc: 'إضافة حركة مبيع أو تعزيز لمذخر واحد بدون ملف' },
    { key: 'stock_ledger_alerts',          label: 'تنبيهات الطلبيات',      icon: '🚨', desc: 'قائمة المذاخر التي شارفت ايتماتها على النفاد مع الكمية المقترحة' },
    { key: 'stock_ledger_export',          label: 'تصدير Excel',            icon: '⬇️', desc: 'تصدير الأرصدة وقائمة الطلبيات المطلوبة' },
    { key: 'stock_ledger_delete',          label: 'حذف دفعة',                 icon: '🗑️', desc: 'حذف دفعة مرفوعة وإعادة حساب الأرصدة' },
  ],
  'stock-flow': [
    { key: 'stock_flow_counts',       label: 'إدخال نقاط الستوك',        icon: '📥', desc: 'إدخال الستوك الافتتاحي/الثانوي لكل مذخر عند بداية كل دورة' },
    { key: 'stock_flow_team_upload',  label: 'رفع مبيعات الفرق',         icon: '📤', desc: 'رفع ملف Excel لمبيع فريق التجاري أو العلمي لكل مذخر عن الدورة' },
    { key: 'stock_flow_delete',       label: 'حذف نقطة/مبيع',            icon: '🗑️', desc: 'حذف نقطة عدّ ستوك أو صف مبيعات فريق' },
    { key: 'stock_flow_export',       label: 'تصدير Excel',              icon: '⬇️', desc: 'تصدير جدول الدورات إلى Excel' },
  ],
  'team-engagement': [
    { key: 'team_engagement_member_detail',  label: 'تفاصيل العضو عند الضغط على الاسم', icon: '🔍', desc: 'فتح نافذة التفاصيل عند الضغط على اسم/صف عضو الفريق' },
    { key: 'team_engagement_time',           label: 'إحصائيات الوقت',                  icon: '⏱️', desc: 'وقت الاستخدام اليوم وآخر 7 أيام ومتوسط اليوم النشط داخل تفاصيل العضو' },
    { key: 'team_engagement_days',           label: 'إحصائيات الأيام',                 icon: '🗓️', desc: 'أيام النشاط خلال 7/30 يوماً وتفصيل آخر 14 يوماً داخل تفاصيل العضو' },
    { key: 'team_engagement_top_pages',      label: 'أكثر الصفحات استخداماً',          icon: '📊', desc: 'قائمة أكثر الصفحات استخداماً وعدد الصفحات المختلفة والإجراءات الفعلية داخل تفاصيل العضو' },
    { key: 'team_engagement_list_last_seen', label: 'آخر ظهور في بطاقة العضو',          icon: '🕓', desc: 'شارة "قبل كذا يوم/ساعة/دقيقة" داخل بطاقة العضو بالقائمة الرئيسية' },
    { key: 'team_engagement_list_opens',     label: 'عدد مرات الدخول في بطاقة العضو',   icon: '🔓', desc: 'شارة عدد مرات فتح التطبيق اليوم داخل بطاقة العضو بالقائمة الرئيسية' },
    { key: 'team_engagement_list_minutes',   label: 'وقت الاستخدام في بطاقة العضو',     icon: '⏱️', desc: 'شارة دقائق الاستخدام اليوم داخل بطاقة العضو بالقائمة الرئيسية' },
    { key: 'team_engagement_list_heatmap',   label: 'المخطط الحراري المصغر',            icon: '🟦', desc: 'صف المربعات الملوّنة (آخر 14 يوماً) داخل بطاقة العضو بالقائمة الرئيسية' },
  ],
  'province-teams': [
    { key: 'province_teams_personal',  label: 'تبويب الجهد الشخصي', icon: '🧾', desc: 'التبويب مخفي الآن لكل الحسابات: مبيع المندوب يُسجَّل من «مبيعات المندوبين». هذا المفتاح لا يُظهره. كلمة «مبيعي» في البوت تسجّل في «مبيعات المندوبين»' },
    { key: 'province_teams_structure', label: 'تبويب الهيكلية',     icon: '🏗️', desc: 'إنشاء فرق المحافظات وتعيين التيم ليدر والمندوبين بشركاتهم وايتماتهم (لإدارة المكتب فقط أصلاً)' },
  ],
  'rep-followup': [
    { key: 'rep_followup_standards', label: 'تبويب المعايير',        icon: '⚙️', desc: 'ضبط الأرقام التي يُحاسَب عليها المندوب (زيارات/يوم، نسب التغطية، أدنى تحقّق تارجت، الأوزان) والاستثناءات الخاصة بمندوب معيّن. إغلاقه يُبقي القياس شغّالاً بالأرقام المحفوظة لكن يمنع تعديلها' },
    { key: 'rep_followup_digest',    label: 'الملخّص اليومي والتجربة', icon: '📨', desc: 'إعدادات الرسالة اليومية للمندوب والمدير (الساعات والقنوات)، ومعاينة الرسالة وإرسال تجربة، وحالة ربط تلكرام. إغلاقه يُخفي الإعدادات ولا يُلغي إرسالاً مجدولاً سبق تفعيله' },
    { key: 'rep_followup_recompute', label: 'زر «احسب الآن»',         icon: '🔄', desc: 'إعادة حساب اللقطات فوراً. إغلاقه يترك الحساب للمُجدوِل الليلي (03:00) وحده — مفيد لتخفيف الحمل على الخادم' },
  ],
  'sales-data': [
    { key: 'sales_data_upload',    label: 'رفع ملف / استيراد',           icon: '📥', desc: 'زر استيراد ملف Excel جديد وإضافته للقائمة'            },
    { key: 'sales_data_delete',    label: 'حذف الملف',                    icon: '🗑️', desc: 'حذف الملف من القائمة والخادم'                          },
    { key: 'sales_data_merge',     label: 'دمج الملفات',                  icon: '🔗', desc: 'دمج ملفين أو أكثر في ملف موحد'                         },
    { key: 'sales_data_export',    label: 'تصدير (Excel / Word / صورة)', icon: '⬇️', desc: 'قائمة تصدير الجدول بصيغ Excel وWord والصورة'          },
    { key: 'sales_data_shortage',  label: 'رادار النقص',                  icon: '🔴', desc: 'عرض الأصناف الناقصة أو المنعدمة في المخازن'            },
    { key: 'sales_data_classify',  label: 'تصنيف المذاخر (A/B/C)',       icon: '🏷️', desc: 'رفع ملف تصنيف المذاخر وتفعيل ألوان A/B/C على الجدول'  },
    { key: 'sales_data_value',     label: 'عرض القيمة المالية',           icon: '💰', desc: 'زر تبديل عرض الكميات ↔ القيم المالية'                 },
    { key: 'sales_data_analysis',  label: 'تبويب التحليل',               icon: '📈', desc: 'تبويب التحليل البياني حسب المنطقة والمخزن'             },
  ],
  'users': [
    { key: 'users_create', label: 'إضافة مستخدمين', icon: '➕', desc: 'زر «إضافة مستخدم» لإدارة المكتب: إنشاء حساب مندوب علمي أو مسوّق بشركاته وايتماته ومناطقه ومديره — يُحفظ بنفس مسار السوبر أدمن فيظهر عنده وعند الجميع فوراً', onlyRoles: ['office_manager', 'office_hr', 'office_employee'] },
  ],
};

// المساعد الذكي الصوتي (الزر العائم + زر إخفائه/إظهاره في القائمة) مطفأ عند الكل حالياً
// بطلب المستخدم 2026-12-27. true يعيده كما كان، حسب ميزة ai_assistant لكل حساب.
export const AI_ASSISTANT_ON: boolean = false;
// جرس الإشعارات أعلى التطبيق مخفي عند الكل حالياً (طلب المستخدم 2026-12-27)؛ الإشعارات ما زالت تُحفظ.
export const NOTIFICATION_BELL_ON: boolean = false;

// ميزات عامة غير مرتبطة بصفحة واحدة محددة (زر عائم، زر في تذييل الشريط الجانبي...)
export const STANDALONE_FEATURES: FeatureNode[] = [
  { key: 'ai_assistant',    label: 'مساعد الذكاء الاصطناعي',        icon: '🤖', desc: 'الزر العائم للأوامر الصوتية والنصية الذكية — متاح في كل الصفحات' },
  { key: 'switch_account',  label: 'تبديل الحساب (Switch Account)', icon: '⇄',  desc: 'زر في الشريط الجانبي لتبديل الحسابات المحفوظة بدون تسجيل خروج' },
];

// ── يُبنى تلقائياً: خانة أم لكل صفحة حقيقية في NAV_ITEMS + ميزاتها الفرعية اليدوية ──
function buildFeatureTree(): FeatureNode[] {
  const keyByPageId: Record<string, string> = {};
  for (const [featKey, pageId] of Object.entries(FEATURE_PAGE_MAP)) {
    // إن وُجد أكثر من مفتاح لنفس الصفحة، يُستخدم أول مفتاح (عادة الأساسي) كخانة أم
    if (!keyByPageId[pageId]) keyByPageId[pageId] = featKey;
  }

  const pageNodes: FeatureNode[] = NAV_ITEMS.map(item => ({
    key:       keyByPageId[item.id],
    label:     item.labelAr,
    icon:      item.icon,
    desc:      PAGE_DESCRIPTIONS[item.id],
    onlyRoles: item.roles.length ? item.roles : undefined,
    children:  PAGE_CHILDREN[item.id],
  }));

  return [...pageNodes, ...STANDALONE_FEATURES];
}

export const FEATURE_TREE: FeatureNode[] = buildFeatureTree();

// عند هذا الدور، يُعاد ترتيب صفحاته: التجاري أولاً، ثم الرئيسية، ثم تحليل الكولات
// (نفس منطق إعادة الترتيب المستخدم فعلياً في Sidebar.tsx لهذا الدور)
export const COMM_REP_ORDER = ['commercial', 'dashboard', 'doctors'];

/**
 * صفحات NAV_ITEMS مرئية لهذا الدور، بنفس ترتيب ظهورها الحقيقي في الشريط الجانبي —
 * تُستخدم في شاشة «المميزات» عند الأدمن لعرض صفحات المستخدم كما تظهر فعلياً في حسابه.
 */
export function getVisiblePageNodes(role: string): { node: FeatureNode; pageId: string }[] {
  const withId = NAV_ITEMS.map((item, i) => ({ node: FEATURE_TREE[i], pageId: item.id, roles: item.roles }));
  const filtered = withId.filter(x => x.roles.length === 0 || x.roles.includes(role));
  if (role !== 'commercial_rep') return filtered;
  return [...filtered].sort((a, b) => {
    const ai = COMM_REP_ORDER.indexOf(a.pageId);
    const bi = COMM_REP_ORDER.indexOf(b.pageId);
    return (ai === -1 ? 999 : ai) - (bi === -1 ? 999 : bi);
  });
}

// كل مفاتيح الميزات المعروفة (لصفحة أم أو فرعية) — تُستخدم للتحقق وقت التطوير من أن
// كل استدعاء hasFeature('key') له مقابل مُسجَّل في شاشة المميزات عند الأدمن.
function collectKeys(nodes: FeatureNode[], out: Set<string>) {
  for (const n of nodes) {
    if (n.key) out.add(n.key);
    if (n.children) collectKeys(n.children, out);
  }
}
// ── ميزات «اشتراك» (opt-in): مطفأة لكل حساب حتى يفعّلها السوبر أدمن صراحةً من «المميزات» ──
// بعكس باقي المفاتيح (مفعّلة ما لم تُضَف إلى permissions.disabledFeatures)، هذه لا تُعدّ
// مفعّلة إلا إن وُجدت في permissions.enabledFeatures — كي لا تظهر صفحة جديدة لكل
// المستخدمين لحظة نشرها. كل صفحة جديدة تُضاف هنا.
export const OPT_IN_FEATURES: ReadonlySet<string> = new Set([
  'rep_field_survey_checklist',
  // مسار المندوب من السيرفي (2026-12-28)
  'rep_survey_track',
  'showcase_3d',
  'rep_orders',
  'rep_sales',
  'warehouse_dispatch',
  'wa_chats',
  'wa_campaigns',
  'items_catalog',
  'office_stock',
  // اسأل بياناتك (2026-12-21)
  'smart_ask',
  // محاكاة الزيارة (2026-12-21)
  'roleplay',
  // مصاريف الذكاء (2026-12-26)
  'ai_costs',
  // سجل الدخول والاستخدام (2026-12-27)
  'app_usage',
  // قاعدة المذاخر (2026-12-12)
  'warehouse_registry',
  // فواتير الصيدليات المرتبطة والبونص (2027-01-01)
  'pharmacy_links',
  // قاعدة الزبائن (2026-12-17)
  'client_registry',
  'wa_order_form',
  'rep_orders_ai_read',
  'bot_invoice_rep_orders',
  'rep_orders_image_send',
  'rep_orders_viber_import',
  // أزرار تقرير العلميين (2026-10-25)
  'sci_exclude_pharmacy',
  'sci_exclude_commercial',
  'sci_class_table',
  'sci_merge_warehouses',
  'sci_pharmacy_warehouses',
  // زر سحب الكولات من دوفايد في تحليل الكولات (2026-11-13)
  'visits_dofied_pull',
  // ربط مجلد المبيعات في صفحة الرفع (2026-11-20)
  'sales_folder_link',
  // إضافة مستخدمين من إدارة المكتب (2026-11-21)
  'users_create',
]);

interface FeaturePerms { disabledFeatures?: string[]; enabledFeatures?: string[] }
/** المصدر الوحيد لقرار «هل الميزة مفعّلة» — يستعمله AuthContext وشاشات السوبر أدمن */
export function isFeatureEnabled(perms: FeaturePerms | null | undefined, key: string): boolean {
  if ((perms?.disabledFeatures ?? []).includes(key)) return false;
  return !OPT_IN_FEATURES.has(key) || (perms?.enabledFeatures ?? []).includes(key);
}
/** قائمة «المعطّل» الفعلية كما تعرضها شاشة المميزات: disabledFeatures + ميزات الاشتراك غير المفعّلة */
export function effectiveDisabledFeatures(perms: FeaturePerms | null | undefined): string[] {
  const out = new Set(perms?.disabledFeatures ?? []);
  for (const k of OPT_IN_FEATURES) if (!isFeatureEnabled(perms, k)) out.add(k);
  return Array.from(out);
}
/** عكسها عند الحفظ: ميزات الاشتراك غير الموجودة في قائمة المعطّل = مفعّلة صراحةً */
export const enabledOptInFeatures = (disabled: string[]): string[] =>
  Array.from(OPT_IN_FEATURES).filter(k => !disabled.includes(k));

export const ALL_FEATURE_KEYS: Set<string> = (() => {
  const s = new Set<string>();
  collectKeys(FEATURE_TREE, s);
  return s;
})();
