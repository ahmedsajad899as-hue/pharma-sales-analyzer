// ════════════════════════════════════════════════════════════════════════════
// app-usage.logic.js — حساب «سجل الدخول والاستخدام» من صفوف activity_logs (دوال نقية).
//
// الجلسة = نشاط متصل على جهاز واحد؛ انقطاع أكثر من 30 دقيقة يبدأ جلسة جديدة. لا نعتمد
// على صف login وحده: التوكن لا ينتهي، فأغلب المستخدمين يفتحون التطبيق دون تسجيل دخول.
// ════════════════════════════════════════════════════════════════════════════
import { isAllAreasRole, readAutoAllAreas } from '../../lib/areaScope.js';
import { IRAQ_PROVINCES } from '../../lib/provinces.js';
import { BAGHDAD_PROVINCE, marketerHomeProvinces } from '../../lib/pharmacyRep.js';
const FIELD_ROLES = new Set(['scientific_rep', 'team_leader', 'commercial_rep', 'commercial_team_leader']);
export const SESSION_GAP_MS = 30 * 60 * 1000;
export const DAY_MS = 24 * 60 * 60 * 1000;
export const MAX_DAYS = 92;
const MAX_OPS = 100;

const WRITE = /^(POST|PUT|PATCH|DELETE)\s/;
// «SA …» = كتابة نفّذها السوبر أدمن داخل «الدخول كحساب»: ليست استخداماً من صاحب الحساب.
export const isSaAction = (action) => action.startsWith('SA ');
/** هل الصف نشاط فعلي لصاحب الحساب؟ المحاولة المرفوضة من جهاز آخر ليست دخولاً. */
export const isUse = (r) => !isSaAction(r.action) && r.action !== 'quick_login_blocked' && r.module !== '__system__';

const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
export const baghdadDay = (d = new Date()) => new Date(new Date(d).getTime() + 3 * 3600_000).toISOString().slice(0, 10);
const dayStart = (day) => new Date(`${day}T00:00:00+03:00`);

/** من/إلى (أيام بغداد، شاملة) → حدود زمنية. غير الصالح = اليوم، والمدة لا تتجاوز 92 يوماً. */
export function parseRange(from, to, now = new Date()) {
  const ok = (v) => DAY_RE.test(v || '') && !Number.isNaN(dayStart(v).getTime());
  const today = baghdadDay(now);
  let b = ok(to) ? to : today;
  let a = ok(from) ? from : b;
  if (a > b) [a, b] = [b, a];
  const end = new Date(dayStart(b).getTime() + DAY_MS);
  const start = new Date(Math.max(dayStart(a).getTime(), end.getTime() - MAX_DAYS * DAY_MS));
  return { start, end, from: baghdadDay(start), to: b };
}

/** وصف مختصر للجهاز من User-Agent: «آيفون · سفاري». */
export function deviceLabel(ua) {
  if (!ua) return null;
  const android = /Android/.test(ua);
  const model = android ? ua.match(/Android [^;)]*;\s*([^;)]+?)(?:\s+Build\/[^;)]*)?[;)]/)?.[1]?.trim() : null;
  const os = /iPhone/.test(ua) ? 'آيفون' : /iPad/.test(ua) ? 'آيباد'
    : android ? (model && !['K', 'wv'].includes(model) ? `أندرويد ${model}` : 'أندرويد')
      : /Windows/.test(ua) ? 'كمبيوتر ويندوز' : /Macintosh/.test(ua) ? 'ماك أو آيباد' : /Linux/.test(ua) ? 'كمبيوتر لينكس' : 'جهاز غير معروف';
  const br = /Edg/.test(ua) ? 'إيدج' : /SamsungBrowser/.test(ua) ? 'متصفح سامسونج' : /OPR\//.test(ua) ? 'أوبرا'
    : /Firefox|FxiOS/.test(ua) ? 'فايرفوكس' : /Chrome|CriOS/.test(ua) ? 'كروم' : /Safari|AppleWebKit/.test(ua) ? 'سفاري' : '';
  return br ? `${os} · ${br}` : os;
}

/**
 * محافظات الحساب. راية «كل المناطق والمحافظات تلقائياً» = كلها، وتعييناته اليدوية القديمة لا تُعتمد معها.
 * حساب الإدارة: ما عُيّن له مع محافظات مناطقه. المندوب وقائد الفريق: محافظات فريقه، ثم المعيَّن صراحةً
 * (محافظة أو قسم منها)، وإلا أو عند اجتماع بغداد مع غيرها فأكثرية مناطقه — منطقة شاردة لا تضيف محافظة.
 */
export function provincesOf(u) {
  if (readAutoAllAreas(u.permissions)) return IRAQ_PROVINCES.map(p => p.name);
  const names = (list) => [...new Set(list.filter(Boolean))];
  const set = names([
    ...(u.provinceAssignments ?? []).map(p => p.province.name),
    ...(u.subProvinceAssignments ?? []).map(s => s.subProvince.province.name),
  ]);
  const areaProvinces = (u.areaAssignments ?? []).map(a => a.area.province?.name).filter(Boolean);
  if (!FIELD_ROLES.has(u.role)) return isAllAreasRole(u.role) || !set.length ? names([...set, ...areaProvinces]) : set;
  const teams = names([...(u.provinceTeamsLed ?? []), ...(u.provinceRepAssignments ?? []).map(a => a.team)].map(t => t.province.name));
  if (teams.length) return teams;
  if (set.length === 1 || (set.length && !set.includes(BAGHDAD_PROVINCE))) return set;
  const counts = new Map();
  const add = (p, n) => counts.set(p, (counts.get(p) ?? 0) + n);
  for (const p of areaProvinces) add(p, 1);
  // قسم مُسنَد كاملاً يساوي كل مناطقه
  for (const { subProvince: s } of u.subProvinceAssignments ?? []) add(s.province.name, Math.max(1, s._count?.areas ?? 1));
  return marketerHomeProvinces((u.provinceAssignments ?? []).map(p => p.province.name), counts);
}

/** مناطق المندوب أو قائد الفريق المربوطة بمحافظة غير محافظاته: تعيين زائد أو منطقة محافظتها خطأ. */
export function strayAreasOf(u) {
  if (!FIELD_ROLES.has(u.role)) return [];
  const own = new Set(provincesOf(u));
  return (u.areaAssignments ?? []).filter(a => a.area.province && !own.has(a.area.province.name))
    .map(a => ({ name: a.area.name, province: a.area.province.name }));
}

/** الشركة الرئيسية: المعلَّمة رئيسية، أو الوحيدة. */
export function mainCompanyOf(u) {
  const list = u.companyAssignments ?? [];
  return (list.find(c => c.isPrimary) ?? (list.length === 1 ? list[0] : null))?.company.name ?? null;
}

/** صفوف groupBy(userId, kind) لسيرفي المندوب → لكل مستخدم: المجموع، وما أدخله في الفترة، وآخر إدخال. */
export function surveyByUser(totals, inRange) {
  const out = new Map();
  const get = (id) => { if (!out.has(id)) out.set(id, { doctors: 0, pharmacies: 0, newDoctors: 0, newPharmacies: 0, lastAt: null }); return out.get(id); };
  for (const r of totals) {
    const s = get(r.userId);
    s[r.kind === 'doctor' ? 'doctors' : 'pharmacies'] += r._count._all;
    if (!s.lastAt || r._max.createdAt > s.lastAt) s.lastAt = r._max.createdAt;
  }
  for (const r of inRange) get(r.userId)[r.kind === 'doctor' ? 'newDoctors' : 'newPharmacies'] += r._count._all;
  return out;
}

// ── تحديد الموقع ──────────────────────────────────────────────────────────────
// الواجهة ترسل geo_fail مع كل فشل، وgeo_ok مع كل نجاح (يُحفظ منه ما يلزم: geoOkWorthSaving).
export const GEO_ACTIONS = ['geo_fail', 'geo_ok'];
export const GEO_REASONS = ['denied', 'accuracy', 'timeout', 'unsupported'];
const GEO_NOTABLE_MS = 10 * 60 * 1000;

/** صفوف الموقع → لكل مستخدم حالته الأخيرة. tries وsince منذ أول فشل بعد آخر نجاح. */
export function geoStates(rows) {
  const out = new Map();
  for (const r of [...rows].sort((a, b) => at(a) - at(b))) {
    const cur = out.get(r.userId);
    if (r.action === 'geo_fail') {
      const open = cur?.failing ? cur : { failing: true, since: r.createdAt, tries: 0, fixedAt: null };
      out.set(r.userId, { ...open, tries: open.tries + 1, lastAt: r.createdAt, reason: r.details });
    } else if (cur?.failing) out.set(r.userId, { ...cur, failing: false, fixedAt: r.createdAt });
  }
  return out;
}
/** نحفظ النجاح إن كان الأول، أو بعد فشل، أو أول نجاح في يومه — لا مع كل التقاط. */
export const geoOkWorthSaving = (last, now = new Date()) =>
  !last || last.action === 'geo_fail' || baghdadDay(last.createdAt) !== baghdadDay(now);

// من يُدخل في سيرفي المندوب بنفسه (FIELD_CREATOR_ROLES هناك)، فيُنتظر منه تحديد موقعه
const GEO_ROLES = new Set(['scientific_rep', 'team_leader']);
/**
 * هل جرّب تحديد موقعه؟ 'ok' نجح، 'tried' جرّب ولم ينجح، 'never' لم يجرّب، null لا يعنيه الأمر.
 * hasEntry: سجل السيرفي لا يُحفظ بلا موقع، فوجوده دليل نجاح سبق تسجيل geo_ok.
 */
export function geoTried({ role, surveyOn, geo, okAt, hasEntry }) {
  if (okAt || hasEntry) return 'ok';
  if (geo) return 'tried';
  return surveyOn && GEO_ROLES.has(role) ? 'never' : null;
}
/** حالة الموقع المختصرة عند التيم ليدر: يعمل / لا يعمل / لم يجرّب، ووقتها وسببها. */
export function memberGeo(g, tried, okAt) {
  if (g?.failing) return { geo: 'failing', geoAt: g.lastAt, geoReason: g.reason };
  if (g) return { geo: 'ok', geoAt: okAt && okAt > g.fixedAt ? okAt : g.fixedAt, geoReason: null };
  return { geo: tried, geoAt: okAt ?? null, geoReason: null };
}
/** إصلاح يستحق التبليغ: إذن مرفوض عاد، أو تعطّل دام 10 دقائق — لا إشارة GPS ضعفت لحظة. */
export const geoFixNotable = (g) => !g.failing && (g.reason === 'denied' || new Date(g.fixedAt) - new Date(g.since) >= GEO_NOTABLE_MS);

const at = (r) => new Date(r.createdAt).getTime();

/** الصفوف التي لا تحمل معرّف جهاز (عمليات الحفظ، الدخول القديم) تأخذ جهاز أقرب إشارة خلال 30 دقيقة. */
function withDevice(rows) {
  const out = rows.map(r => ({ ...r, dev: r.deviceId || null }));
  const near = new Array(out.length).fill(null);
  let last = null;
  const pick = (i) => {
    if (out[i].dev) { last = out[i]; return; }
    if (!last) return;
    const gap = Math.abs(at(last) - at(out[i]));
    if (gap <= SESSION_GAP_MS && (!near[i] || gap < near[i].gap)) near[i] = { gap, dev: last.dev };
  };
  for (let i = 0; i < out.length; i++) pick(i);
  last = null;
  for (let i = out.length - 1; i >= 0; i--) pick(i);
  return out.map((r, i) => ({ ...r, dev: r.dev ?? near[i]?.dev ?? null }));
}

function repName(details) {
  if (!details?.startsWith('{')) return details || null;
  try { const d = JSON.parse(details); return d.repName || d.name || d.targetName || null; } catch { return null; }
}

/** صفوف مستخدم واحد → جلساته، الأحدث أولاً. */
export function buildSessions(rows) {
  const sorted = withDevice(rows.filter(isUse).sort((a, b) => at(a) - at(b)));
  const open = new Map(); // الجهاز → جلسته المفتوحة
  const all = [];
  for (const r of sorted) {
    const t = at(r);
    let s = open.get(r.dev);
    if (!s || t - s.last > SESSION_GAP_MS) {
      s = { first: t, last: t, seconds: 0, pages: new Map(), ops: [], opsCount: 0, login: null, loggedOut: false, deviceId: r.dev, ua: null, ip: null };
      open.set(r.dev, s);
      all.push(s);
    }
    s.last = t;
    s.ua = r.userAgent || s.ua;
    s.ip = r.ipAddress || s.ip;
    const page = r.module && r.module !== 'app' ? r.module : null;
    const touch = () => { const p = s.pages.get(page) ?? { page, seconds: 0, views: 0 }; s.pages.set(page, p); return p; };
    if (r.action === 'heartbeat') {
      const sec = parseInt(r.details, 10) || 0;
      s.seconds += sec;
      if (page) touch().seconds += sec;
    } else if (r.action === 'page_view') { if (page) touch().views++; }
    else if (r.action === 'login') s.login = /دخول سريع/.test(r.details || '') ? 'quick' : 'password';
    else if (r.action === 'logout') s.loggedOut = true;
    else if (r.action !== 'app_open' && !GEO_ACTIONS.includes(r.action)) {
      s.opsCount++;
      if (s.ops.length < MAX_OPS) s.ops.push({ at: new Date(t).toISOString(), action: WRITE.test(r.action) ? r.action.split(' ')[0] : r.action, module: r.module, details: repName(r.details) });
    }
  }
  return all.sort((a, b) => b.last - a.last).map(s => ({
    start: new Date(s.first).toISOString(), end: new Date(s.last).toISOString(),
    minutes: Math.round(s.seconds / 60),
    pages: pageList(s.pages), ops: s.ops, opsCount: s.opsCount,
    login: s.login, loggedOut: s.loggedOut, deviceId: s.deviceId, device: deviceLabel(s.ua), ip: s.ip,
  }));
}

const pageList = (map) => [...map.values()]
  .map(p => ({ page: p.page, minutes: Math.round(p.seconds / 60), views: p.views }))
  .sort((a, b) => b.minutes - a.minutes || b.views - a.views);

/** جمع جلسات مستخدم في سطر واحد للقائمة. */
export function summarizeSessions(sessions) {
  const pages = new Map();
  for (const s of sessions) for (const p of s.pages) {
    const cur = pages.get(p.page) ?? { page: p.page, minutes: 0, views: 0 };
    cur.minutes += p.minutes; cur.views += p.views;
    pages.set(p.page, cur);
  }
  return {
    sessions: sessions.length,
    minutes: sessions.reduce((n, s) => n + s.minutes, 0),
    ops: sessions.reduce((n, s) => n + s.opsCount, 0),
    devices: new Set(sessions.map(s => s.deviceId).filter(Boolean)).size,
    device: sessions.find(s => s.device)?.device ?? null,
    pages: [...pages.values()].sort((a, b) => b.minutes - a.minutes || b.views - a.views),
  };
}

