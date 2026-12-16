// ════════════════════════════════════════════════════════════════════════════
// wa-groups-sidecar — «رقم الكروبات»: واتساب ويب غير رسمي (Baileys) على شريحة
// مخصّصة، لإرسال الطلبيات لكروبات المذاخر واستقبال ردودهم.
//
// لماذا عملية مستقلة: الـCloud API الرسمي لا يدخل كروبات واتساب العادية، وBaileys
// يمسك اتصال websocket دائماً وحالة تشفير على القرص — فصله يحمي التطبيق الرئيسي
// من أعطاله ويسمح بإيقافه بلا أثر. ⚠️ غير رسمي: احتمال حظر الرقم قائم — لا تستعمل
// رقم البوت الرسمي ولا رقماً مهماً.
//
// يسمع على 127.0.0.1 فقط، وكل طلب يحمل x-wa-groups-secret. رسائل الكروبات المعنيّة
// (known-jids من التطبيق: كروبات مذاخر + كروبات مندوبين بقراءة صامتة) تُمرَّر للتطبيق
// على /api/wa-groups/internal/inbound. الإرسال لا يحدث إلا بطلب صريح من التطبيق (/send).
//
// التصويت (poll) بديل الأزرار: واتساب لا يعرض أزرار تفاعلية في الكروبات لغير الـAPI
// الرسمي. أصوات التصويت مشفّرة بسرّ الرسالة (messageSecret) و Baileys rc14 لا يفكّها
// تلقائياً، فنحفظ السرّ بأنفسنا في polls.json ونفكّ كل صوت هنا، ثم نمرّر للتطبيق
// { pollVote: { pollId, option } } — option = رقم الخيار أو null (سحب الصوت).
//
// عدة أرقام (2026-12-16): جلسة مستقلة لكل رقم (session.js) داخل هذه العملية. الرقم الأساسي 1
// في WA_GROUPS_AUTH_DIR والبقية في «<المجلد>-n<رقم>». قائمة الأرقام ومسؤولية كل كروب من
// التطبيق (known-jids)، وكل طلب HTTP يحمل ?number= (الافتراضي 1).
//
// متغيّرات البيئة: WA_GROUPS_SECRET (إلزامي)، WA_GROUPS_PORT (8091)،
// WA_GROUPS_MAIN_URL (http://127.0.0.1:8080)، WA_GROUPS_AUTH_DIR (./auth).
// ════════════════════════════════════════════════════════════════════════════

import http from 'http';
import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { forwardWithRetry } from './inbound-guard.js';
import { createSession } from './session.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SECRET = process.env.WA_GROUPS_SECRET || '';
const PORT = Number(process.env.WA_GROUPS_PORT || 8091);
const MAIN_URL = process.env.WA_GROUPS_MAIN_URL || 'http://127.0.0.1:8080';
const AUTH_DIR = path.resolve(process.env.WA_GROUPS_AUTH_DIR || path.join(__dirname, 'auth'));
const PRIMARY = 1;

if (!SECRET) {
  console.error('[wa-groups] WA_GROUPS_SECRET غير مضبوط — الخدمة لن تعمل');
  process.exit(1);
}

// ─── الجلسات ─────────────────────────────────────────────────────────────────

const sessions = new Map(); // number → session
// مجلد مجاور لا داخل AUTH_DIR: ذاك يُمسح كاملاً عند فصل الرقم الأساسي
const authDirOf = (n) => (n === PRIMARY ? AUTH_DIR : `${AUTH_DIR}-n${n}`);

function ensureSession(n) {
  let s = sessions.get(n);
  if (s) return s;
  s = createSession({
    number: n, authDir: authDirOf(n), forward, ensureKnown: ensureKnownJids, refreshKnown: refreshKnownJids,
    isKnown: (jid) => knownByNumber.get(n)?.has(jid) || false,
    siblings: () => [...sessions.values()].filter(x => x !== s),
  });
  sessions.set(n, s);
  s.start();
  return s;
}

// ─── الكروبات المعنيّة لكل رقم ───────────────────────────────────────────────

let knownByNumber = new Map();
let knownLoaded = false;
async function refreshKnownJids() {
  try {
    const res = await fetch(`${MAIN_URL}/api/wa-groups/internal/known-jids`, { headers: { 'x-wa-groups-secret': SECRET }, signal: AbortSignal.timeout(10_000) });
    if (!res.ok) return;
    const d = await res.json();
    // تطبيق أقدم من تعدد الأرقام يعيد jids فقط ⇒ كلها للأساسي
    const by = d.byNumber || { [PRIMARY]: d.jids || [] };
    knownByNumber = new Map(Object.entries(by).map(([n, jids]) => [Number(n), new Set(jids)]));
    knownLoaded = true;
    for (const n of d.numbers || []) if (Number.isInteger(n) && n > 0) ensureSession(n);
  } catch (e) {
    console.error('[wa-groups] known-jids:', e.message);
  }
}
setInterval(refreshKnownJids, 2 * 60_000).unref();

// رسائل الانقطاع تصل فور الاتصال، وقد تسبق أول تحميل للقائمة (أو يكون التطبيق يُعاد
// تشغيله) — قائمة فارغة كانت ستُسقطها كأنها من كروبات غير معنيّة.
async function ensureKnownJids() {
  for (let i = 0; i < 12 && !knownLoaded; i++) {
    await refreshKnownJids();
    if (!knownLoaded) await new Promise(r => setTimeout(r, 5_000));
  }
  if (!knownLoaded) console.error('[wa-groups] تعذّر تحميل قائمة الكروبات من التطبيق');
}

/** @returns {Promise<boolean>} true إن أقرّ التطبيق بالاستلام (بعده السجلّ عنده يحمي الرسالة) */
function forward(body) {
  const payload = JSON.stringify(body);
  return forwardWithRetry(() => fetch(`${MAIN_URL}/api/wa-groups/internal/inbound`, {
    method: 'POST',
    headers: { 'x-wa-groups-secret': SECRET, 'Content-Type': 'application/json' },
    body: payload,
    signal: AbortSignal.timeout(30_000),
  }), {
    onError: (why, retryInMs) => console.error(
      `[wa-groups] تمرير للتطبيق: ${why} — ${retryInMs ? `إعادة بعد ${retryInMs / 1000}ث` : 'لن يُعاد'} (${body.msgId || ''})`,
    ),
  });
}

// ─── HTTP ────────────────────────────────────────────────────────────────────

function readJson(req) {
  return new Promise((resolve) => {
    let body = '';
    req.on('data', c => { body += c; if (body.length > 1e6) req.destroy(); });
    req.on('end', () => { try { resolve(body ? JSON.parse(body) : {}); } catch { resolve({}); } });
  });
}

function send(res, code, obj) {
  res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(obj));
}

const authorized = (req) => {
  const got = String(req.headers['x-wa-groups-secret'] || '');
  return got.length === SECRET.length && crypto.timingSafeEqual(Buffer.from(got), Buffer.from(SECRET));
};

// مسارات الخدمة كلها؛ وما عداها مسارات الجلسة (session.routes) حسب ?number=
const routes = {
  'GET /numbers': async () => [200, { numbers: [...sessions.values()].map(s => s.status()) }],

  // تغيّرت الأرقام أو الكروبات المعنيّة في التطبيق — بلا انتظار الدورة
  'POST /refresh-known': async () => {
    await refreshKnownJids();
    return [200, { count: [...knownByNumber.values()].reduce((n, s) => n + s.size, 0) }];
  },

  'POST /remove': async (_body, n) => {
    if (n === PRIMARY) return [400, { error: 'الرقم الأساسي لا يُحذف — يمكن فصله فقط' }];
    const s = sessions.get(n);
    if (s) { await s.remove(); sessions.delete(n); }
    return [200, { ok: true }];
  },
};

http.createServer(async (req, res) => {
  if (!authorized(req)) return send(res, 403, { error: 'forbidden' });
  const url = new URL(req.url, 'http://x');
  const key = `${req.method} ${url.pathname}`;
  const n = Number(url.searchParams.get('number') || PRIMARY);
  const route = routes[key] || sessions.get(n)?.routes[key];
  if (!route) return send(res, 404, { error: sessions.has(n) ? 'not found' : `رقم الكروبات ${n} غير موجود في الخدمة` });
  try {
    const [code, obj] = await route(req.method === 'POST' ? await readJson(req) : {}, n);
    send(res, code, obj);
  } catch (e) {
    console.error('[wa-groups]', req.url, e);
    send(res, 500, { error: e.message || 'خطأ' });
  }
}).listen(PORT, '127.0.0.1', () => console.log(`[wa-groups] يسمع على 127.0.0.1:${PORT}`));

// الأرقام المربوطة تبدأ من القرص فوراً، فلا ينتظر الاتصال أن يكون التطبيق شغّالاً
ensureSession(PRIMARY);
try {
  const prefix = `${path.basename(AUTH_DIR)}-n`;
  for (const name of fs.readdirSync(path.dirname(AUTH_DIR))) {
    const n = name.startsWith(prefix) ? Number(name.slice(prefix.length)) : 0;
    if (Number.isInteger(n) && n > PRIMARY) ensureSession(n);
  }
} catch (e) { console.error('[wa-groups] قراءة مجلدات الأرقام:', e.message); }
refreshKnownJids();
