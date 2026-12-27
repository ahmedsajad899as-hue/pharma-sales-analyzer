// ════════════════════════════════════════════════════════════════════════════
// اختبار استقبال كروبات واتساب الصامتة — تشغيل: npm run test:wa-groups
// ────────────────────────────────────────────────────────────────────────────
// الكروب صامت، فأي رسالة تضيع هنا لا يعلم بها أحد: لا ردّ ولا خطأ يظهر للمندوب.
// ════════════════════════════════════════════════════════════════════════════

import fs from 'fs';
import os from 'os';
import path from 'path';
import {
  shouldHandleUpsert, messageTimeMs, createSeenStore, forwardWithRetry, MAX_OFFLINE_AGE_MS, revokedIdOf,
} from '../server/wa-groups-sidecar/inbound-guard.js';
import { createSecretStore, decryptEdit, editKey } from '../server/wa-groups-sidecar/edit-crypto.js';
import crypto from 'crypto';
import { retryable, shouldDeferForFullQueue, QUEUE_FULL_CODE } from '../server/modules/wa-groups/listen-retry.js';

let failed = 0;
const check = (label, actual, expected) => {
  const ok = JSON.stringify(actual) === JSON.stringify(expected);
  if (!ok) { failed++; console.log(`✗ ${label}\n    نتيجة: ${JSON.stringify(actual)}\n    متوقَّع: ${JSON.stringify(expected)}`); }
  else console.log(`✓ ${label}`);
};

// ── 1) رسائل الانقطاع ───────────────────────────────────────────────────────
const NOW = 1_800_000_000_000;
const at = (msAgo) => ({ messageTimestamp: Math.floor((NOW - msAgo) / 1000) });

check('المباشرة تُعالَج دائماً', shouldHandleUpsert('notify', {}, NOW), true);
check('رسالة انقطاع حديثة تُعالَج (كانت تضيع)', shouldHandleUpsert('append', at(60_000), NOW), true);
check('رسالة انقطاع عند حدّ العمر تُعالَج', shouldHandleUpsert('append', at(MAX_OFFLINE_AGE_MS), NOW), true);
check('رسالة أقدم من الحدّ لا تُقرأ', shouldHandleUpsert('append', at(MAX_OFFLINE_AGE_MS + 5000), NOW), false);
check('رسالة انقطاع بلا طابع وقت لا تُقرأ', shouldHandleUpsert('append', {}, NOW), false);
check('نوع غير معروف لا يُقرأ', shouldHandleUpsert('other', at(1000), NOW), false);
check('الطابع بصيغة Long', messageTimeMs({ messageTimestamp: { toNumber: () => 1700 } }), 1_700_000);
check('الطابع بصيغة كائن low', messageTimeMs({ messageTimestamp: { low: 1700, high: 0 } }), 1_700_000);

// ── 1ب) «حذف للجميع» يُميَّز عن التعديل وباقي البروتوكولات ───────────────────
check('حذف للجميع', revokedIdOf({ protocolMessage: { key: { id: 'X1' }, type: 0 } }), 'X1');
check('حذف بلا نوع (الصفر محذوف من الترميز)', revokedIdOf({ protocolMessage: { key: { id: 'X1' } } }), 'X1');
check('التعديل ليس حذفاً', revokedIdOf({ protocolMessage: { key: { id: 'X1' }, type: 14, editedMessage: {} } }), null);
check('بروتوكول آخر ليس حذفاً', revokedIdOf({ protocolMessage: { key: { id: 'X1' }, type: 3 } }), null);
check('رسالة عادية', revokedIdOf({ conversation: 'طلبية' }), null);

// ── 2) سجلّ المعالَج: لا قراءة مرتين، ويبقى بعد إعادة التشغيل ──────────────
{
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wa-seen-'));
  const file = path.join(dir, 'nested', 'seen.json');
  let t = NOW;
  const now = () => t;
  const a = createSeenStore(file, { ttlMs: 1000, now });
  check('جديدة غير معروفة', a.has('m1'), false);
  a.add('m1');
  check('بعد الإضافة معروفة', a.has('m1'), true);
  check('تبقى بعد إعادة التشغيل', createSeenStore(file, { ttlMs: 1000, now }).has('m1'), true);
  a.add('m2');
  a.delete('m2');
  check('الحذف عند فشل التمرير يسمح بالإعادة', createSeenStore(file, { ttlMs: 1000, now }).has('m2'), false);
  t += 2000;
  check('تنتهي بعد المدة', a.has('m1'), false);
  a.add('m3');
  check('المنتهية تُحذف من الملف', Object.keys(JSON.parse(fs.readFileSync(file, 'utf8'))), ['m3']);
  check('معرّف مثل constructor ليس معروفاً', createSeenStore(file, { ttlMs: 1000, now }).has('constructor'), false);
  fs.rmSync(dir, { recursive: true, force: true });
}

// ── 2ب) تعديل الرسالة المشفّر (المندوب أضاف اسم الصيدلية بالتعديل) ────────────
{
  const secret = crypto.randomBytes(32), iv = crypto.randomBytes(12);
  const lid = '111@lid', pn = '9647700000000@s.whatsapp.net';
  // متجه ثابت من تعريف HKDF (RFC 5869) بنداءي HMAC مستقلّين
  const prk = crypto.createHmac('sha256', Buffer.alloc(32)).update(secret).digest();
  const okm = crypto.createHmac('sha256', prk).update(Buffer.from(`ORIG${lid}${lid}Message Edit`)).update(Buffer.from([1])).digest();
  check('مفتاح التعديل يطابق HKDF', editKey(secret, 'ORIG', lid, lid).equals(okm), true);
  const c = crypto.createCipheriv('aes-256-gcm', okm, iv);
  const encPayload = Buffer.concat([c.update('ص النور'), c.final(), c.getAuthTag()]);
  const open = (o) => decryptEdit({ encPayload, encIv: iv }, { secret, originalId: 'ORIG', authors: [pn, lid], editors: [pn, lid], ...o })?.toString() ?? null;
  check('يُفكّ ولو كانت صيغة المعرّف الثانية هي الصحيحة', open({}), 'ص النور');
  check('سرّ خاطئ ⇒ null', open({ secret: crypto.randomBytes(32) }), null);
  check('مرسل آخر ⇒ null', open({ authors: [pn], editors: [pn] }), null);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wa-sec-'));
  const file = path.join(dir, 's.json');
  createSecretStore(file).add('ORIG', secret, [lid, null]);
  const got = createSecretStore(file).get('ORIG');
  check('السرّ يبقى بعد إعادة التشغيل', [Buffer.from(got.s, 'base64').equals(secret), got.by], [true, [lid]]);
  fs.rmSync(dir, { recursive: true, force: true });
}

// ── 3) التمرير للتطبيق: إعادة تشغيل وقت النشر لا تُضيّع الرسالة ─────────────
const run = async (script, delays = [1, 2, 3]) => {
  const slept = [];
  let i = 0;
  const ok = await forwardWithRetry(async () => {
    const step = script[i++];
    if (step instanceof Error) throw step;
    return { ok: step < 400, status: step };
  }, { delays, sleep: async (ms) => { slept.push(ms); } });
  return { ok, calls: i, slept };
};
check('ينجح من أول مرة بلا انتظار', await run([200]), { ok: true, calls: 1, slept: [] });
check('التطبيق يعيد التشغيل ثم يعود', await run([new Error('ECONNREFUSED'), new Error('ECONNREFUSED'), 200]), { ok: true, calls: 3, slept: [1, 2] });
check('5xx يُعاد', await run([502, 200]), { ok: true, calls: 2, slept: [1] });
check('الرفض 403 لا يُعاد', await run([403]), { ok: false, calls: 1, slept: [] });
check('الفشل المستمر ينتهي بعد المحاولات', await run([500, 500, 500, 500]), { ok: false, calls: 4, slept: [1, 2, 3] });

// ── 4) امتلاء طابور المراجعة ────────────────────────────────────────────────
const op = (code, statusCode) => Object.assign(new Error('x'), { code, statusCode, isOperational: true });
check('الطابور الممتلئ يُعاد (كان يُرفض نهائياً)', retryable(op(QUEUE_FULL_CODE, 409)), true);
check('5xx يُعاد', retryable(op('AI', 502)), true);
check('خطأ غير متوقّع يُعاد', retryable(new Error('boom')), true);
check('مدخل مرفوض 422 لا يُعاد', retryable(op('NO_ORDER_ROWS', 422)), false);

const defer = (o) => shouldDeferForFullQueue({ mode: 'all', hasMedia: false, pending: 300, limit: 300, ...o });
const ORDER = 'صيدلية النور بانادول 5 علبة';
check('تحت الحدّ لا تأجيل', defer({ text: ORDER, pending: 299 }), false);
check('طلبية نص عند الامتلاء تُؤجَّل قبل القراءة', defer({ text: ORDER }), true);
check('صورة عند الامتلاء تُؤجَّل', defer({ text: '', hasMedia: true }), true);
check('دردشة عند الامتلاء لا تُؤجَّل', defer({ text: 'مرحبا شلونكم' }), false);
check('الكروب المطفأ لا يُؤجَّل', defer({ text: ORDER, mode: 'off' }), false);

// ── 5) الموديل حسب الميزة + فشل الذكاء في طلبيات النص (بلا شبكة ولا قاعدة بيانات) ──
// عنوان قاعدة وهمي قبل الاستيراد: تسجيل الاستهلاك يجب ألا يصل أي قاعدة حقيقية من اختبار.
process.env.DATABASE_URL = 'postgresql://invalid:invalid@127.0.0.1:1/none';
process.env.GEMINI_API_KEY = 'test-key';
console.error = () => {}; // الفشل هنا مقصود، وتسجيل الاستهلاك يصل بعد انتهاء الاختبار
const realFetch = globalThis.fetch;
let lastUrl = '';
let nextReply = () => ({ status: 200, body: { candidates: [{ content: { parts: [{ text: '[]' }] } }] } });
globalThis.fetch = async (url) => {
  lastUrl = String(url);
  const { status, body } = nextReply();
  return { ok: status < 400, status, json: async () => body };
};
const { callAI, modelForFeature } = await import('../server/lib/geminiAi.js');
const { extractOrderRowsFromText } = await import('../server/modules/orders/order-extract.js');

check('طلبيات النص على 3.5-flash-lite', modelForFeature('bot-order-text'), 'gemini-3.5-flash-lite');
check('الصور باقية على 3.8-flash', ['invoice-read', 'invoice-orient', 'invoice-customer-line'].map(modelForFeature), Array(3).fill('gemini-3.8-flash'));
check('ميزة غير مذكورة على الافتراضي', modelForFeature('assistant-command'), 'gemini-3.8-flash');
await callAI('x', { feature: 'bot-order-text' });
check('نداء النص يذهب لعنوان 3.5-flash-lite', lastUrl.includes('/models/gemini-3.5-flash-lite:generateContent'), true);
await callAI('x', { feature: 'invoice-read' });
check('نداء الصورة يذهب لعنوان 3.8-flash', lastUrl.includes('/models/gemini-3.8-flash:generateContent'), true);

const ORDER_TEXT = 'ص النور\nبانادول 5 علبة';
const throwsOn = async (opts) => extractOrderRowsFromText(ORDER_TEXT, opts).then(r => r.length, () => 'threw');
const aiDown = () => ({ status: 400, body: { error: { message: 'credits exhausted' } } });
const textReply = (text) => () => ({ status: 200, body: { candidates: [{ content: { parts: [{ text }] } }] } });

nextReply = aiDown;
check('تعطّل الذكاء، منصّة تعيد: يُرمى ليُعاد لاحقاً (كان يضيع)', await throwsOn({ throwOnAiFailure: true }), 'threw');
check('تعطّل الذكاء، تلكرام: السلوك كما كان', await throwsOn({}), 0);
nextReply = textReply('[{"item": "بانادول", "quantity"');
check('رد مقطوع، منصّة تعيد: يُرمى', await throwsOn({ throwOnAiFailure: true }), 'threw');
check('رد مقطوع، تلكرام: كما كان', await throwsOn({}), 0);
nextReply = textReply('[]');
check('«ليست طلبية» الصحيحة لا تُعاد', await throwsOn({ throwOnAiFailure: true }), 0);
nextReply = textReply('```json\n[]\n```');
check('«ليست طلبية» بأسوار تبقى ليست فشلاً', await throwsOn({ throwOnAiFailure: true }), 0);
nextReply = textReply('[{"item": "بانادول", "quantity": 5, "customerHeader": "ص النور"}]');
check('طلبية سليمة تُقرأ في المنصّة الصامتة', await throwsOn({ throwOnAiFailure: true }), 1);
check('طلبية سليمة تُقرأ في تلكرام', await throwsOn({}), 1);
nextReply = aiDown;
const aiErr = await extractOrderRowsFromText(ORDER_TEXT, { throwOnAiFailure: true }).catch(e => e);
check('خطأ الذكاء قابل للإعادة في السجلّ', retryable(aiErr), true);
globalThis.fetch = realFetch;

if (failed) { console.log(`\n✗ فشل ${failed}`); process.exit(1); }
console.log('\n✓ كل الاختبارات نجحت');
