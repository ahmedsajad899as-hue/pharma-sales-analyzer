// ════════════════════════════════════════════════════════════════════════════
// heavyGetCache — مخبأ ردود تقارير GET الثقيلة («مندوبين المحافظات» و«مندوبين بغداد»).
//
// province-map يأخذ 5–60 ثانية (تقرير كامل لكل مندوب)، وتقرير الشركة/المجموعة 2–10 ثوانٍ،
// على سيرفر بمعالج واحد. والبيانات شبه ثابتة لأيام — فالحساب مرة واحدة لكل تغيّر حقيقي.
//
//   • المفتاح = التوكن + الرابط الكامل: لا يرى أحد رد غيره ولا رد دور آخر.
//   • صلاحية الرد = رقم نسخة البيانات (lib/dataVersion.js) — يتغيّر فقط بكتابة فعلية
//     في قاعدة البيانات (رفع ملف، تأكيد لكوديشن، دمج…) سواء من HTTP أو من البوتات.
//     كان يُمسح مع كل POST/PUT مهما كان (حتى حفظ «الملفات المفعّلة» عند فتح التطبيق)
//     وعمره 4 دقائق فقط، فكان شبه فارغ دائماً.
//   • قديم-ثم-جديد: رد بنسخة أقدم يُرسَل فوراً (X-Heavy-Cache: stale) ويُحسب الجديد
//     بالخلفية؛ الواجهة تعيد الطلب بـ X-Heavy-Fresh: 1 فتنتظر نفس الحساب وتستبدل الأرقام.
//     الاستثناء: من كتب بنفسه للتو (رفع/تأكيد) يأخذ الجديد مباشرة لا القديم.
//   • تسخين: بعد أي تغيّر وهدوء 20 ثانية تُعاد حسابات آخر ما فُتح (20 دقيقة) واحداً
//     واحداً بالخلفية، فيجده المستخدم جاهزاً.
//   • طلبان متطابقان في الوقت نفسه → حساب واحد، والثاني ينتظر نتيجة الأول.
//   • الطلب يكمل ويُخبَّأ حتى لو أُغلق الاتصال — فلا يضيع وقت المعالج.
// ════════════════════════════════════════════════════════════════════════════

import { getDataVersion as currentVersion, onDataVersion } from '../lib/dataVersion.js';

const FRESH_MS = 30 * 60 * 1000;        // شبكة أمان فقط — الإبطال الحقيقي برقم النسخة
const STALE_MAX_MS = 6 * 60 * 60 * 1000; // أقدم رد يُعرض مؤقتاً ريثما يُحسب الجديد
const WRITER_FRESH_MS = 3 * 60 * 1000;   // من غيّر البيانات بنفسه لا يُعطى القديم
const MAX_ENTRIES = 400;
const MAX_BYTES = 64 * 1024 * 1024;      // ذاكرة السيرفر محدودة (~1GB)
const MAX_BODY = 4 * 1024 * 1024;
const WARM_QUIET_MS = 20 * 1000;
const WARM_MAX_WAIT_MS = 90 * 1000;
const WARM_RECENT_MS = 20 * 60 * 1000;
const WARM_MAX_KEYS = 12;
const PORT = process.env.PORT || 8080;

const HEAVY_PATHS = [
  /^\/api\/scientific-reps\/province-map$/,
  /^\/api\/scientific-reps\/group-report$/,
  /^\/api\/scientific-reps\/warehouse-summary$/,
  /^\/api\/scientific-reps\/rep-names\/check$/,
  /^\/api\/scientific-reps\/\d+\/report$/,
  /^\/api\/province-teams\/directory$/,
  /^\/api\/province-teams\/rep-lines$/,
  /^\/api\/province-teams\/all-lines$/,
  /^\/api\/rep-sales\/province-summary$/,
  /^\/api\/rep-sales\/daily-liquidation$/,
  /^\/api\/targets\/actuals$/,
  // condition-view: له مخبأ خاص بالمستخدم في index.js (يعرض القديم فوراً ويحدّث بالخلفية).
];

/** رقم نسخة البيانات — لمذكّرات داخلية تُبطَل معه (يُعاد تصديره للتوافق). */
export const getDataVersion = currentVersion;

const cache = new Map();    // key -> { at, ver, status, body }
let cacheBytes = 0;
const inflight = new Map(); // key -> Promise<{ status, body } | null>
const recent = new Map();   // key -> { auth, url, at } — آخر فتح حقيقي (للتسخين)
const writerAt = new Map(); // token -> آخر كتابة غيّرت البيانات
let userComputing = 0;      // حسابات يطلبها مستخدم الآن (التسخين ينتظرها)

/**
 * يسجّل من غيّر البيانات بطلبه (لا يُعطى رداً قديماً بعدها). لم يعد يمسح المخبأ —
 * الإبطال صار من Prisma نفسها عند كتابة فعلية فقط.
 */
export function bumpOnWrite(req, res, next) {
  if (req.method !== 'GET' && req.method !== 'HEAD' && req.method !== 'OPTIONS') {
    const auth = req.headers.authorization;
    if (auth && auth.startsWith('Bearer ')) {
      const v0 = currentVersion();
      res.on('finish', () => {
        if (res.statusCode < 400 && currentVersion() !== v0) {
          writerAt.set(auth.slice(7), Date.now());
          if (writerAt.size > 500) writerAt.delete(writerAt.keys().next().value);
        }
      });
    }
  }
  next();
}

function drop(key) {
  const e = cache.get(key);
  if (e) { cacheBytes -= e.body.length; cache.delete(key); }
}
function store(key, entry) {
  drop(key);
  cache.set(key, entry);
  cacheBytes += entry.body.length;
  while (cache.size > MAX_ENTRIES || cacheBytes > MAX_BYTES) drop(cache.keys().next().value);
}

const send = (res, status, body, tag) => {
  res.set('X-Heavy-Cache', tag);
  res.status(status).type('application/json').send(body);
};

/** طلب داخلي للسيرفر نفسه بنفس التوكن والرابط — يمر بهذا الوسيط فيحسب ويخبّئ. */
function selfFetch(auth, url) {
  return fetch(`http://127.0.0.1:${PORT}${url}`, { headers: { authorization: auth, 'x-heavy-warm': '1' } })
    .then(r => r.arrayBuffer()).catch(e => console.error('[heavy-cache] refresh:', e?.message));
}
function refreshInBackground(key, auth, url) {
  if (inflight.has(key)) return inflight.get(key);
  return selfFetch(auth, url);
}

// ── التسخين بعد تغيّر البيانات ─────────────────────────────────────────────
let warmTimer = null, warmFirstAt = 0, warming = false;
const wait = (ms) => new Promise(r => setTimeout(r, ms));
onDataVersion(() => {
  const now = Date.now();
  if (!warmTimer) warmFirstAt = now;
  clearTimeout(warmTimer);
  const delay = Math.max(0, Math.min(WARM_QUIET_MS, warmFirstAt + WARM_MAX_WAIT_MS - now));
  warmTimer = setTimeout(() => { warmTimer = null; runWarm(); }, delay);
});
async function runWarm() {
  if (warming) { warmTimer = warmTimer || setTimeout(() => { warmTimer = null; runWarm(); }, WARM_QUIET_MS); return; }
  warming = true;
  const t0 = Date.now();
  let done = 0;
  try {
    const now = Date.now();
    for (const [k, r] of recent) if (now - r.at > WARM_RECENT_MS) recent.delete(k);
    const list = [...recent.entries()].sort((a, b) => b[1].at - a[1].at).slice(0, WARM_MAX_KEYS);
    for (const [key, r] of list) {
      const e = cache.get(key);
      if (e && e.ver === currentVersion()) continue;
      // المستخدم أولاً: ننتظر حساباته (حتى دقيقة) قبل أن نشغل المعالج بالتسخين.
      for (let i = 0; i < 120 && userComputing > 0; i++) await wait(500);
      await refreshInBackground(key, r.auth, r.url);
      done++;
    }
  } finally {
    warming = false;
    if (done) console.log(`[heavy-cache] warmed ${done} in ${Date.now() - t0}ms (v${currentVersion()})`);
  }
}

export function heavyGetCache(req, res, next) {
  if (req.method !== 'GET') return next();
  const url = req.originalUrl;
  const path = url.split('?')[0];
  if (!HEAVY_PATHS.some(r => r.test(path))) return next();
  const auth = req.headers.authorization;
  if (!auth || !auth.startsWith('Bearer ')) return next();
  const token = auth.slice(7);

  const key = `${token}|${url}`;
  const isWarm = req.headers['x-heavy-warm'] === '1';
  const wantFresh = isWarm || req.headers['x-heavy-fresh'] === '1'
    || Date.now() - (writerAt.get(token) || 0) < WRITER_FRESH_MS;
  if (!isWarm) {
    recent.delete(key); recent.set(key, { auth, url, at: Date.now() });
    if (recent.size > 200) recent.delete(recent.keys().next().value);
  }

  const ver = currentVersion();
  const hit = cache.get(key);
  if (hit && hit.ver === ver && Date.now() - hit.at < FRESH_MS) {
    cache.delete(key); cache.set(key, hit); // LRU
    return send(res, hit.status, hit.body, 'hit');
  }
  if (hit && !wantFresh && Date.now() - hit.at < STALE_MAX_MS) {
    send(res, hit.status, hit.body, 'stale');
    refreshInBackground(key, auth, url);
    return;
  }

  const pending = inflight.get(key);
  if (pending) {
    pending.then(r => {
      if (res.headersSent) return;
      if (r) send(res, r.status, r.body, 'shared');
      else next(); // الأول فشل — احسب مستقلاً
    });
    return;
  }

  let done;
  const p = new Promise(resolve => { done = resolve; });
  inflight.set(key, p);
  if (!isWarm) userComputing++;
  let finished = false;
  const finish = (r) => {
    if (finished) return;
    finished = true;
    if (!isWarm) userComputing--;
    if (inflight.get(key) === p) inflight.delete(key);
    done(r);
  };

  const origJson = res.json.bind(res);
  res.json = (obj) => {
    let body;
    try { body = JSON.stringify(obj); } catch { finish(null); return origJson(obj); }
    const status = res.statusCode || 200;
    const ok = status < 400 && body.length <= MAX_BODY;
    // نسخة تغيّرت أثناء الحساب: الرد يُرسل لصاحبه ولا يُخبَّأ كأنه حديث — يُخزَّن بنسخته
    // القديمة فيُعرض «قديماً» لاحقاً ويُعاد حسابه.
    if (ok) store(key, { at: Date.now(), ver, status, body });
    finish(ok ? { status, body } : null);
    res.set('X-Heavy-Cache', 'miss');
    return res.type('application/json').send(body);
  };
  // رد بلا res.json (خطأ عبر send مثلاً) أو معالج عالق: المنتظرون يحسبون مستقلين بعد مهلة.
  res.on('finish', () => setTimeout(() => finish(null), 0));
  const guard = setTimeout(() => finish(null), 3 * 60 * 1000);
  p.then(() => clearTimeout(guard));
  next();
}
