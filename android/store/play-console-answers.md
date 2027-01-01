# أجوبة نماذج Play Console

مبنية على ما يفعله التطبيق فعلاً في 2027-01-02. أي ميزة جديدة تجمع بيانات تستلزم تحديث هذا الملف والنموذج وسياسة الخصوصية معاً.

## 1. أمان البيانات (Data safety)

| السؤال | الجواب |
|---|---|
| هل يجمع التطبيق أو يشارك بيانات مستخدمين؟ | Yes |
| هل كل البيانات مشفّرة أثناء النقل؟ | Yes (الموقع يحوّل HTTP إلى HTTPS) |
| طريقة إنشاء الحساب | Username and password |
| رابط حذف الحساب | https://ordinesales.xyz/delete-account |
| هل يمكن طلب حذف بعض البيانات دون الحساب؟ | Yes — https://ordinesales.xyz/delete-account |

### أنواع البيانات المعلَنة

لكل نوع: Collected = Yes، وProcessed ephemerally = No.

| الفئة ← النوع | Shared | إلزامي؟ | الغرض |
|---|---|---|---|
| Location ← Approximate location | No | Optional | App functionality |
| Location ← Precise location | **Yes** | Optional | App functionality |
| Personal info ← Name | No | Required | App functionality, Account management |
| Personal info ← User IDs | No | Required | App functionality, Account management |
| Personal info ← Phone number | No | Required | Account management, App functionality |
| Photos and videos ← Photos | No | Optional | App functionality |
| Audio files ← Voice or sound recordings | No | Optional | App functionality |
| Files and docs ← Files and docs | No | Optional | App functionality |
| App activity ← App interactions | No | Required | Analytics, Fraud prevention/security |
| App activity ← Other user-generated content | No | Required | App functionality |
| App info and performance ← Diagnostics | No | Optional | App functionality |
| Device or other IDs ← Device or other IDs | No | Required | Fraud prevention/security, Account management |

**لا تُعلَن:** المعلومات المالية، الصحة واللياقة، جهات اتصال الهاتف، التقويم، سجل التصفح، الرسائل.

### لماذا هذه الأجوبة
- **Precise location = Shared:** إحداثيات الزيارات تُرسل إلى خدمات طرق عامة (OSRM) لرسم المسار، وهي ليست مزوّد خدمة يعمل لحسابنا بعقد.
- **Photos / Audio / Files = Not shared:** تُرسل إلى Gemini بصفته مزوّد خدمة. **هذا صحيح فقط إذا كان مفتاح Gemini على خطة مدفوعة.** على الخطة المجانية قد تستعمل Google المحتوى لتحسين نماذجها، فيصير الجواب Shared = Yes.
- **Other user-generated content:** الزيارات والطلبيات والملاحظات وأسماء الأطباء وهواتفهم.

## 2. الوصول إلى التطبيق (App access)

اختر: All or some functionality is restricted. التطبيق لا يعمل بلا حساب، فيجب إعطاء المراجع حساباً.

> Username: [حساب المراجعة] — Password: [كلمة المرور]
> Open the app, stay on the first login tab («بكلمة المرور»), enter the username and password, then tap the blue button. The account contains fictional demo data only. Location sharing consent appears on the daily visits page («الكولات اليومية»); both choices work.

حساب المراجعة **لم يُنشأ بعد** على الموقع. شروطه: مكتب وهمي معزول، رقم هاتف محفوظ سلفاً (وإلا توقف المراجع عند طلب الهاتف)، ولا يُعطَّل بعد القبول.

## 3. بقية النماذج

| النموذج | الجواب |
|---|---|
| Ads | No, my app does not contain ads |
| Target audience | 18 and over فقط |
| Content rating ← الفئة | All other app types |
| Content rating ← عنف، جنس، لغة، مقامرة، مخدرات | No |
| Content rating ← مشاركة الموقع مع مستخدمين آخرين | Yes (المندوب مع مدرائه، بموافقته) |
| Content rating ← تواصل أو تبادل محتوى بين المستخدمين | Yes (تعليقات وإعجابات على الزيارات) |
| News app | No |
| Government app | No |
| Financial features | My app doesn't provide any financial features |
| Health apps | لا ميزات صحية: التطبيق لإدارة المبيعات، ولا يتعامل مع مرضى ولا يقدم نصائح طبية |
| Advertising ID | No |

## 4. ما ينقص قبل الإرسال للمراجعة
- [ ] حساب المراجعة ببيانات وهمية.
- [ ] زر إبلاغ داخل التطبيق عن ردود الذكاء الاصطناعي: سياسة Google تشترطه على تطبيقات المحادثة الذكية، وعندنا «اسأل بياناتك» والمساعد ومحاكاة الزيارة.
- [ ] تأكيد أن مفتاح Gemini على خطة مدفوعة.
- [ ] بعد أول رفع: إضافة بصمة App signing key إلى `ANDROID_CERT_SHA256` في `server/index.js`.
