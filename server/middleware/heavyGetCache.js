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
//   • يُحفظ على القرص (كل 3 دقائق إن تغيّر، وعند الإطفاء) ويُسترجع عند الإقلاع: النشر
//     وإعادة التشغيل لا تعيد المخبأ فارغاً. المسترجَع يُعامل «قديماً» (يُعرض فوراً ويُعاد
//     حسابه بالخلفية) لأن البيانات قد تتغيّر بين الحفظ والإقلاع.
// ════════════════════════════════════════════════════════════════════════════

import fs from 'fs';
import path from 'path';
import zlib from 'zlib';
import { getDataVersion as currentVersion, onDataVersion } from '../lib/dataVersion.js';

const FRESH_MS = 30 * 60 * 1000;        // شبكة أمان فقط — الإبطال الحقيقي برقم النسخة
const STALE_MAX_MS = 6 * 60 * 60 * 1000; // أقدم رد يُعرض مؤقتاً ريثما يُحسب الجديد
// صفحة تعرض آخر نسخة ثم تستبدلها بنفسها (X-Heavy-Long: 1 — «مندوبين المحافظات»): تأخذ آخر رد
// محفوظ مهما قدُم حتى أسبوع، بدل انتظار الحساب كاملاً أول فتحة في الصباح (طلب 2026-12-27).
const LONG_STALE_MS = 7 * 24 * 60 * 60 * 1000;
const WRITER_FRESH_MS = 3 * 60 * 1000;   // من غيّر البيانات بنفسه لا يُعطى القديم
const MAX_ENTRIES = 400;
const MAX_BYTES = 64 * 1024 * 1024;      // ذاكرة السيرفر محدودة (~1GB)
const MAX_BODY = 4 * 1024 * 1024;
const WARM_QUIET_MS = 20 * 1000;
const WARM_MAX_WAIT_MS = 90 * 1000;
const WARM_RECENT_MS = 20 * 60 * 1000;
const WARM_MAX_KEYS = 12;
// السيرفر بمعالج واحد: التسخين لا يعيد حساباً أخذ أكثر من 20 ثانية (خريطة المحافظات بوضع
// اللكوديشن ~90 ثانية — كان التسخين يشغل المعالج دقائق بعد كل تغيير)، ولا يتجاوز 60 ثانية
// في الدورة، ولا يبدأ دورة قبل 3 دقائق من سابقتها. ما يُستثنى يبقى «قديماً» يُعرض فوراً
// ويُعاد حسابه حين يُطلب فعلاً.
const WARM_MAX_COMPUTE_MS = 20 * 1000;
// خريطة المحافظات صارت ~13 ثانية وحدها و25–35 مع زحمة: كانت تتجاوز الحد فتُستثنى من التسخين دائماً.
const WARM_MAX_PROVINCE_MS = 45 * 1000;
const PROVINCE_MAP = /\/api\/scientific-reps\/province-map\?/;
const WARM_RUN_BUDGET_MS = 60 * 1000;
const WARM_MIN_GAP_MS = 3 * 60 * 1000;
const computeMs = new Map(); // key -> مدة آخر حساب
const PORT = process.env.PORT || 8080;

const HEAVY_PATHS = [
  /^\/api\/scientific-reps\/province-map$/,
  /^\/api\/scientific-reps\/group-report$/,
  /^\/api\/scientific-reps\/marketer-all-lines$/,
  /^\/api\/scientific-reps\/warehouse-summary$/,
  /^\/api\/scientific-reps\/rep-names\/check$/,
  /^\/api\/scientific-reps\/\d+\/report$/,
  /^\/api\/province-teams\/directory$/,
  /^\/api\/province-teams\/rep-lines$/,
  /^\/api\/province-teams\/company-lines$/,
  /^\/api\/province-teams\/all-lines$/,
  /^\/api\/rep-sales\/province-summary$/,
  /^\/api\/rep-sales\/daily-liquidation$/,
  /^\/api\/targets\/actuals$/,
  // «التحليل الشامل» (1–9 ثوانٍ) — وتستعمله خريطة المحافظات لمبيع المكتب واللكوديشن.
  /^\/api\/reports\/overall$/,
  /^\/api\/reports\/overall-teams$/,
  // condition-view: له مخبأ خاص بالمستخدم في index.js (يعرض القديم فوراً ويحدّث بالخلفية).
];

/** رقم نسخة البيانات — لمذكّرات داخلية تُبطَل معه (يُعاد تصديره للتوافق). */
export const getDataVersion = currentVersion;

const cache = new Map();    // key -> { at, ver, status, body }
let cacheBytes = 0;
// ردود صفحة المحافظات أغلى ما في المخبأ (حتى 35 ثانية) وأصغره حجماً — كان التحميل المسبق لتقارير
// المندوبين (80+ رداً) يطردها. تُطرد أخيراً، ما لم يتجاوز عددها KEEP_MAX.
const KEEP = /\/api\/(scientific-reps\/province-map|province-teams\/directory|rep-sales\/province-summary)\?/;
const KEEP_MAX = 150;
let dirty = false;          // تغيّر منذ آخر حفظ على القرص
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
  dirty = true;
  while (cache.size > MAX_ENTRIES || cacheBytes > MAX_BYTES) drop(evictKey());
}
/** الأقدم استعمالاً من غير ردود المحافظات؛ منها فقط إن زادت على KEEP_MAX أو لم يبقَ غيرها. */
function evictKey() {
  const first = cache.keys().next().value;
  let kept = 0, other;
  for (const k of cache.keys()) {
    if (KEEP.test(k)) kept++; else other ??= k;
  }
  if (other === undefined || kept <= KEEP_MAX) return other ?? first;
  for (const k of cache.keys()) if (KEEP.test(k)) return k;
  return first;
}

// X-Heavy-At = وقت حساب الرد: الواجهة لا تستبدل ما تعرضه بنسخة أقدم منه.
const send = (res, status, body, tag, at) => {
  res.set('X-Heavy-Cache', tag);
  if (at) res.set('X-Heavy-At', String(at));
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
let warmTimer = null, warmFirstAt = 0, warming = false, lastWarmAt = 0;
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
  const gap = lastWarmAt + WARM_MIN_GAP_MS - Date.now();
  if (gap > 0) { warmTimer = warmTimer || setTimeout(() => { warmTimer = null; runWarm(); }, gap); return; }
  warming = true;
  lastWarmAt = Date.now();
  const t0 = Date.now();
  let done = 0, skipped = 0;
  try {
    const now = Date.now();
    for (const [k, r] of recent) if (now - r.at > WARM_RECENT_MS) recent.delete(k);
    const list = [...recent.entries()].sort((a, b) => b[1].at - a[1].at).slice(0, WARM_MAX_KEYS);
    for (const [key, r] of list) {
      const e = cache.get(key);
      if (e && e.ver === currentVersion()) continue;
      if ((computeMs.get(key) ?? 0) > (PROVINCE_MAP.test(key) ? WARM_MAX_PROVINCE_MS : WARM_MAX_COMPUTE_MS) || Date.now() - t0 > WARM_RUN_BUDGET_MS) { skipped++; continue; }
      // المستخدم أولاً: ننتظر حساباته (حتى دقيقة) قبل أن نشغل المعالج بالتسخين.
      for (let i = 0; i < 120 && userComputing > 0; i++) await wait(500);
      await refreshInBackground(key, r.auth, r.url);
      done++;
    }
  } finally {
    warming = false;
    if (done || skipped) console.log(`[heavy-cache] warmed ${done} in ${Date.now() - t0}ms, skipped ${skipped} (v${currentVersion()})`);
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
  // تحميل مسبق لأشهر أخرى: لا يُسخَّن بعد كل تغيّر — لم يفتحه المستخدم فعلاً.
  if (!isWarm && req.headers['x-heavy-prefetch'] !== '1') {
    recent.delete(key); recent.set(key, { auth, url, at: Date.now() });
    if (recent.size > 200) recent.delete(recent.keys().next().value);
  }

  const ver = currentVersion();
  const hit = cache.get(key);
  if (hit && hit.ver === ver && Date.now() - hit.at < FRESH_MS) {
    cache.delete(key); cache.set(key, hit); // LRU
    return send(res, hit.status, hit.body, 'hit', hit.at);
  }
  const staleMax = req.headers['x-heavy-long'] === '1' ? LONG_STALE_MS : STALE_MAX_MS;
  if (hit && !wantFresh && Date.now() - hit.at < staleMax) {
    send(res, hit.status, hit.body, 'stale', hit.at);
    refreshInBackground(key, auth, url);
    return;
  }

  const pending = inflight.get(key);
  if (pending) {
    pending.then(r => {
      if (res.headersSent) return;
      if (r) send(res, r.status, r.body, 'shared', r.at);
      else next(); // الأول فشل — احسب مستقلاً
    });
    return;
  }

  let done;
  const p = new Promise(resolve => { done = resolve; });
  inflight.set(key, p);
  const tCompute = Date.now();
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
    const at = Date.now();
    if (ok) store(key, { at, ver, status, body });
    computeMs.set(key, Date.now() - tCompute);
    if (computeMs.size > 500) computeMs.delete(computeMs.keys().next().value);
    finish(ok ? { status, body, at } : null);
    res.set('X-Heavy-Cache', 'miss');
    res.set('X-Heavy-At', String(at));
    return res.type('application/json').send(body);
  };
  // رد بلا res.json (خطأ عبر send مثلاً) أو معالج عالق: المنتظرون يحسبون مستقلين بعد مهلة.
  res.on('finish', () => setTimeout(() => finish(null), 0));
  const guard = setTimeout(() => finish(null), 3 * 60 * 1000);
  p.then(() => clearTimeout(guard));
  next();
}

// ── الحفظ على القرص والاسترجاع عند الإقلاع ──────────────────────────────────
// خارج مجلد الكود في الإنتاج كي لا يمسّه النشر. الملف فيه توكنات المستخدمين (لإعادة
// الحساب بالخلفية بصلاحية صاحبه) — صلاحيات 600 داخل مجلد 700.
const CACHE_DIR = process.env.HEAVY_CACHE_DIR
  || (process.platform === 'linux' ? '/var/lib/pharma-cache' : path.join(process.cwd(), 'data'));
const CACHE_FILE = path.join(CACHE_DIR, 'heavy-cache.json.gz');
const SAVE_EVERY_MS = 3 * 60 * 1000;

function snapshot() {
  const now = Date.now();
  const entries = [];
  for (const [key, e] of cache) if (now - e.at < (KEEP.test(key) ? LONG_STALE_MS : STALE_MAX_MS)) entries.push([key, e.at, e.status, e.body]);
  const rec = [...recent.entries()].filter(([, r]) => now - r.at < WARM_RECENT_MS);
  return JSON.stringify({ v: 1, savedAt: now, entries, recent: rec, computeMs: [...computeMs.entries()] });
}
function writeAtomic(buf) {
  fs.mkdirSync(CACHE_DIR, { recursive: true, mode: 0o700 });
  const tmp = `${CACHE_FILE}.tmp`;
  fs.writeFileSync(tmp, buf, { mode: 0o600 });
  fs.renameSync(tmp, CACHE_FILE);
}
let saving = false;
async function saveToDisk() {
  if (!dirty || saving) return;
  saving = true;
  dirty = false;
  const t0 = Date.now();
  try {
    const json = snapshot();
    const buf = await new Promise((res, rej) => zlib.gzip(json, { level: 4 }, (e, b) => (e ? rej(e) : res(b))));
    writeAtomic(buf);
    if (Date.now() - t0 > 1000) console.log(`[heavy-cache] saved ${cache.size} (${Math.round(buf.length / 1024)}KB) in ${Date.now() - t0}ms`);
  } catch (e) { dirty = true; console.error('[heavy-cache] save:', e?.message); }
  finally { saving = false; }
}
// عند الإطفاء (pm2 restart يرسل SIGINT ويمهل ~1.6 ثانية): حفظ متزامن سريع.
function saveSyncOnExit() {
  if (!dirty) return;
  try {
    writeAtomic(zlib.gzipSync(snapshot(), { level: 1 }));
    dirty = false;
  } catch (e) { console.error('[heavy-cache] save on exit:', e?.message); }
}

export function loadHeavyCacheFromDisk() {
  const t0 = Date.now();
  let data;
  try { data = JSON.parse(zlib.gunzipSync(fs.readFileSync(CACHE_FILE)).toString('utf8')); }
  catch (e) { if (e?.code !== 'ENOENT') console.error('[heavy-cache] load:', e?.message); return; }
  if (data?.v !== 1) return;
  const now = Date.now();
  // الأقدم أولاً كي يبقى الأحدث في آخر LRU
  for (const [key, at, status, body] of (data.entries || []).sort((a, b) => a[1] - b[1])) {
    if (typeof body !== 'string' || now - at >= (KEEP.test(key) ? LONG_STALE_MS : STALE_MAX_MS)) continue;
    store(key, { at, ver: -1, status, body }); // ver -1 = قديم دائماً → يُعرض ويُعاد حسابه
  }
  for (const [key, r] of data.recent || []) if (r?.auth && r?.url && now - r.at < WARM_RECENT_MS) recent.set(key, r);
  for (const [key, ms] of data.computeMs || []) if (cache.has(key) || recent.has(key)) computeMs.set(key, ms);
  dirty = false;
  console.log(`[heavy-cache] loaded ${cache.size} entries (${Math.round(cacheBytes / 1024)}KB), ${recent.size} recent, in ${Date.now() - t0}ms`);
  // تسخين ما فُتح مؤخراً بعد أن يستقر الإقلاع.
  if (recent.size) setTimeout(() => runWarm(), 30 * 1000).unref();
}

export function startHeavyCachePersistence() {
  loadHeavyCacheFromDisk();
  setInterval(() => { saveToDisk(); }, SAVE_EVERY_MS).unref();
  for (const sig of ['SIGINT', 'SIGTERM']) {
    process.once(sig, () => { saveSyncOnExit(); process.exit(0); });
  }
}
