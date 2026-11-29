// ════════════════════════════════════════════════════════════════════════════
// اختبار ربط دوفايد — تشغيل: npm run test:dofied (بلا شبكة ولا قاعدة بيانات)
// ════════════════════════════════════════════════════════════════════════════
import XLSX from 'xlsx';
import { mergeCookies, cookieHeader, loginOk, isTooMany, isXlsx, daysBetween, mergeWorkbooks } from '../server/modules/dofied/dofied.client.js';

process.env.DATABASE_URL = 'postgresql://invalid:invalid@127.0.0.1:1/none';
const { syncWindow, baghdadNow } = await import('../server/modules/dofied/dofied.sync.js');

let failed = 0;
const check = (label, actual, expected) => {
  const ok = JSON.stringify(actual) === JSON.stringify(expected);
  if (!ok) { failed++; console.log(`✗ ${label}\n    نتيجة: ${JSON.stringify(actual)}\n    متوقَّع: ${JSON.stringify(expected)}`); }
  else console.log(`✓ ${label}`);
};

// ── الكوكيز وتسجيل الدخول ──
const jar = mergeCookies({}, ['PHPSESSID=abc; path=/; HttpOnly', 'lang=ar; Max-Age=100']);
check('جرّة الكوكيز', jar, { PHPSESSID: 'abc', lang: 'ar' });
mergeCookies(jar, ['PHPSESSID=xyz; path=/', 'lang=deleted; expires=Thu, 01 Jan 1970']);
check('تحديث وحذف', cookieHeader(jar), 'PHPSESSID=xyz');
check('«true» = نجاح', loginOk(' true\n'), true);
check('غير ذلك = فشل', loginOk('false'), false);
check('صفحة كثرة السجلات (من التسجيل الحقيقي)', isTooMany('<h1>Heavey Request!</h1><h3>🤨 Too many records to export.</h3>'), true);
check('xlsx بتوقيع PK', isXlsx(Buffer.from('PK\x03\x04abc')), true);
check('HTML ليس xlsx', isXlsx(Buffer.from('<html>')), false);
check('أيام المدى شاملة', daysBetween('2026-10-30', '2026-11-02'), ['2026-10-30', '2026-10-31', '2026-11-01', '2026-11-02']);

// ── دمج ملفات التصدير بنفس الأوراق ──
const book = (tasks, notes) => {
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([['id', 'task-to', 'client'], ...tasks]), 'Tasks');
  XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([['task_id', 'timestamp', 'author', 'message'], ...notes]), 'Task Notes');
  return XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' });
};
const merged = mergeWorkbooks([book([[1, 'علي', 'ص1'], [2, 'علي', 'ص2']], [[1, 1, 'علي', 'ziver 50']]), book([[3, 'زيد', 'ص3']], [[3, 2, 'زيد', 'x']])]);
const wb = XLSX.read(merged.buffer);
check('الأوراق بنفس الترتيب', wb.SheetNames, ['Tasks', 'Task Notes']);
check('عدد الزيارات', merged.taskRows, 3);
check('الترويسة مرة واحدة', XLSX.utils.sheet_to_json(wb.Sheets.Tasks).map(r => r.id), [1, 2, 3]);
check('الملاحظات مدموجة', XLSX.utils.sheet_to_json(wb.Sheets['Task Notes']).map(r => r.task_id), [1, 3]);
check('ملف فارغ', mergeWorkbooks([]).taskRows, 0);

// ── مدى السحب ──
check('أول سحب = أمس', syncWindow(null, '2026-11-09'), { from: '2026-11-08', to: '2026-11-08' });
check('اليوم التالي لآخر سحب ← أمس', syncWindow('2026-11-05', '2026-11-09'), { from: '2026-11-06', to: '2026-11-08' });
check('لا يوم مكتمل جديد', syncWindow('2026-11-08', '2026-11-09'), null);
check('اليوم الجاري لا يُسحب', syncWindow('2026-11-09', '2026-11-09'), null);
check('انقطاع طويل: آخر 31 يوماً', syncWindow('2026-01-01', '2026-11-09'), { from: '2026-10-09', to: '2026-11-08' });
check('عبر نهاية الشهر', syncWindow('2026-10-30', '2026-11-02'), { from: '2026-10-31', to: '2026-11-01' });
check('ساعة بغداد = UTC+3', baghdadNow(new Date('2026-11-09T22:30:00Z')), { date: '2026-11-10', hour: 1 });

// ── علامات الاكتشاف والتنبيه ──
const { isBlocked, SUSPICIOUS_CODES } = await import('../server/modules/dofied/dofied.client.js');
const { alertText } = await import('../server/modules/dofied/dofied.sync.js');
check('403 = حجب', isBlocked(403, ''), true);
check('429 = حجب', isBlocked(429, ''), true);
check('صفحة تحدّي Cloudflare = حجب', isBlocked(200, '<title>Just a moment...</title>'), true);
check('رد عادي ليس حجباً', isBlocked(200, 'true'), false);
check('500 عطل لا حجب', isBlocked(500, 'error'), false);
check('رفض الدخول مشبوه', SUSPICIOUS_CODES.has('LOGIN_FAILED'), true);
check('انقطاع الشبكة ليس مشبوهاً', SUSPICIOUS_CODES.has('NETWORK'), false);
const t1 = alertText({ message: 'رفض دوفايد تسجيل الدخول', suspicious: true, paused: true });
check('تنبيه الاكتشاف يذكر الإيقاف', [t1.includes('🚨'), t1.includes('أوقفتُ')], [true, true]);
const t2 = alertText({ message: 'انتهت المهلة', suspicious: false, paused: false });
check('تنبيه العطل العادي بلا إيقاف', [t2.includes('⚠️'), t2.includes('أوقفتُ')], [true, false]);

// ── مدى طويل يتأخّر عندهم (2026-11-27): المهلة ⇒ تقسيم يوماً بيوم لا فشل السحب كله ──
{
  const { exportRange } = await import('../server/modules/dofied/dofied.client.js');
  const realFetch = globalThis.fetch;
  const calls = [];
  let dayTimeouts = 0;
  const timeout = () => Promise.reject(Object.assign(new Error('timeout'), { name: 'TimeoutError' }));
  globalThis.fetch = async (_url, { body }) => {
    const q = new URLSearchParams(body);
    const from = q.get('sdate'), to = q.get('edate');
    calls.push(`${from}..${to}`);
    if (from !== to) return timeout();                                   // المدى الكامل يتأخّر
    if (from === '2026-11-02' && dayTimeouts++ === 0) return timeout();  // تأخّر عابر ليوم واحد
    return new Response(book([[from, 'علي', `ص ${from}`]], []), { status: 200 });
  };
  try {
    const r = await exportRange({}, '2026-11-01', '2026-11-03');
    check('المهلة ⇒ تقسيم يومي + إعادة اليوم المتأخّر', [r.taskRows, calls], [3, ['2026-11-01..2026-11-03', '2026-11-01..2026-11-01', '2026-11-02..2026-11-02', '2026-11-02..2026-11-02', '2026-11-03..2026-11-03']]);
    // مدى طويل (2026-11-29): لا محاولة كاملة تضيّع 60 ثانية — يوماً بيوم من البداية، مع التقدّم
    calls.length = 0;
    const progress = [];
    const r5 = await exportRange({}, '2026-11-10', '2026-11-14', { onProgress: (d, t) => progress.push(`${d}/${t}`) });
    check('مدى 5 أيام ⇒ يوماً بيوم مباشرة', [r5.taskRows, calls.length, calls.some(c => !c.startsWith(c.slice(-10)))], [5, 5, false]);
    check('التقدّم يُبلَّغ لكل يوم', progress, ['0/5', '1/5', '2/5', '3/5', '4/5', '5/5']);
    calls.length = 0;
    globalThis.fetch = async () => timeout();
    const e = await exportRange({}, '2026-11-05', '2026-11-05').catch(x => x);
    check('يوم واحد يتأخّر مرتين ⇒ TIMEOUT واضح بعد محاولتين', e?.code, 'TIMEOUT');
  } finally {
    globalThis.fetch = realFetch;
  }
}

// ── مدى سحب صفحة الكولات (2026-11-29): من آخر يوم مسحوب فعلاً لا من أقدم مندوب متأخر ──
{
  const { pullWindow } = await import('../server/modules/dofied/dofied.pull.js');
  const days = (obj) => new Map(Object.entries(obj));
  // 40 مندوباً حتى 11-26؛ مندوب واحد لا يستخدم دوفايد لا يُحسب أصلاً
  check('المكتب سحب حتى 11-26 ⇒ يبدأ من 11-26',
    pullWindow(days({ '2026-11-24': 40, '2026-11-25': 38, '2026-11-26': 39 }), '2026-11-29'),
    { from: '2026-11-26', to: '2026-11-29', lastPulled: '2026-11-26', peak: 40 });
  // مدير سحب فريقه (6 من 40) حتى اليوم ⇒ لا يُعدّ اليوم مسحوباً للمكتب
  check('سحب فريق صغير لا يخدع المكتب',
    pullWindow(days({ '2026-11-25': 40, '2026-11-26': 6, '2026-11-27': 6, '2026-11-29': 6 }), '2026-11-29').from, '2026-11-25');
  check('يوم سُحب جزئياً صباحاً (12 من 40) ⇒ يُعاد',
    pullWindow(days({ '2026-11-27': 39, '2026-11-28': 12 }), '2026-11-29').from, '2026-11-27');
  check('لا كولات مستوردة ⇒ أول الشهر', pullWindow(new Map(), '2026-11-29').from, '2026-11-01');
  check('آخر سحب أقدم من الحد ⇒ الحد', pullWindow(days({ '2026-10-20': 30 }), '2026-11-29').from, '2026-11-01');
  check('أول أسبوع من الشهر ⇒ قبل 7 أيام', pullWindow(new Map(), '2026-12-03').from, '2026-11-27');
}

if (failed) { console.log(`\n✗ فشل ${failed}`); process.exit(1); }
console.log('\n✓ كل الاختبارات نجحت');
process.exit(0);
