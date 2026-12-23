// ════════════════════════════════════════════════════════════════════════════
// clientMatch.js — مطابقة اسم صيدلية خام بسجل «قاعدة الزبائن» (حساب صِرف بلا قاعدة بيانات)
// ────────────────────────────────────────────────────────────────────────────
// الهوية = الاسم (pharmacyKey) + المنطقة. «صيدلية النور» في الحارثية غير «النور» في
// المنصور، فلا يُربط اسم تلقائياً إلا إن تطابق الاسم تماماً بعد التطبيع وكانت المنطقة
// نفسها (أو رئيسيتها/فرعيتها) وكان المرشّح واحداً. كل ما عدا ذلك اقتراح يقرره المستخدم.
//
// مرجع المنطقة (ref): { key, parentKey, province, vague }
//   vague = المكتوب محافظة لا منطقة («بغداد»، «الموصل») أو فارغ — لا يحدد موقعاً.
// ════════════════════════════════════════════════════════════════════════════

import { pharmacyKey } from './pharmacyKey.js';
import { normalizeArabic } from './itemResolver.js';

export const EMPTY_REF = Object.freeze({ key: '', parentKey: '', province: null, vague: true });

// «بلوك» حالة مرّت بها الصيدلية في وقت ما («سالي رعد/بلوك»)، لا جزء من اسمها — تُزال من
// الاسم المعروض ومن مفتاح المطابقة فيُربط «X/بلوك» بـ«X» (طلب المستخدم 23-12-2026)
const STATUS_WORD = /(?<![\p{L}\p{N}])(?:بلو[كگ]+|block(?:ed)?)(?![\p{L}\p{N}])/giu;
/** يزيل كلمة الحالة «بلوك» وما يتركه خلفه من فواصل ( / - ( ) ) */
export function stripStatusWords(name) {
  const s = String(name ?? '');
  if (!s.match(STATUS_WORD)) return s;
  return s.replace(STATUS_WORD, ' ')
    .replace(/[(\[]\s*[)\]]/g, ' ')                 // «( )» فارغة
    .replace(/\s*([/\\|\-–—,،]\s*){2,}/g, ' / ')     // «سالي // رعد»
    .replace(/^[\s/\\|\-–—,،.]+|[\s/\\|\-–—,،.]+$/g, '') // فاصل في الطرفين
    .replace(/\s*\/\s*/g, ' / ')
    .replace(/\s+/g, ' ')
    .trim();
}

/** مفتاح الاسم؛ اسم كله كلمات عامة («صيدلية») لا هوية له ⇒ '' */
export const clientNameKey = (name) => pharmacyKey(stripStatusWords(name));

export const nameSlot = (nameKey, areaKey) => `${nameKey}|${areaKey}`;

// المقارنة تُستدعى ملايين المرات: أجزاء الاسم تُحسب مرة، والبعيد يُرفض قبل حساب المسافة
const partsMemo = new Map();
function partsOf(key) {
  let p = partsMemo.get(key);
  if (p) return p;
  const tokens = key.split(' '), flat = tokens.join('');
  let bits = 0;
  for (let i = 0; i < flat.length; i++) bits |= 1 << (flat.charCodeAt(i) & 31);
  p = { flat, tokens, sorted: [...tokens].sort().join(' '), digits: (key.match(/\d+/g) || []).join(','), bits };
  if (partsMemo.size > 60000) partsMemo.clear();
  partsMemo.set(key, p);
  return p;
}
const bitCount = (x) => { let n = 0; for (; x; x &= x - 1) n++; return n; };
let rowA = new Uint16Array(64), rowB = new Uint16Array(64);
/** مسافة التحرير إن لم تتجاوز max، وإلا max + 1 */
function editDistance(a, b, max) {
  const n = b.length;
  if (n + 1 > rowA.length) { rowA = new Uint16Array(n * 2); rowB = new Uint16Array(n * 2); }
  let prev = rowA, cur = rowB;
  for (let j = 0; j <= n; j++) prev[j] = j;
  for (let i = 1; i <= a.length; i++) {
    const ch = a.charCodeAt(i - 1);
    let best = cur[0] = i;
    for (let j = 1; j <= n; j++) {
      const v = ch === b.charCodeAt(j - 1) ? prev[j - 1] : 1 + Math.min(prev[j], cur[j - 1], prev[j - 1]);
      cur[j] = v;
      if (v < best) best = v;
    }
    if (best > max) return max + 1;
    [prev, cur] = [cur, prev];
  }
  return prev[n];
}

/** تشابه مفتاحي اسمين 0..1 — للاقتراح فقط. ما يقل عن min يعود 0 */
export function nameScore(a, b, min = 0) {
  if (!a || !b) return 0;
  if (a === b) return 1;
  const x = partsOf(a), y = partsOf(b);
  if (x.digits !== y.digits) return 0; // «النور 1» ≠ «النور 2»
  if (x.flat === y.flat) return 0.97;
  if (x.sorted === y.sorted) return 0.95;
  if (min > 0.94) return 0;
  let s = 0;
  // «سر الدواء» ⊂ «سر الدواء الجديدة»: كلمات كاملة محتواة
  const [short, long] = x.tokens.length <= y.tokens.length ? [x, y] : [y, x];
  if (short.flat.length >= 4 && short.tokens.every(t => long.tokens.includes(t))) s = 0.75;
  const len = Math.max(x.flat.length, y.flat.length);
  const max = Math.floor((1 - Math.max(min, s)) * len + 1e-9);
  const atLeast = Math.max(Math.abs(x.flat.length - y.flat.length), bitCount(x.bits & ~y.bits), bitCount(y.bits & ~x.bits));
  if (atLeast <= max) {
    const d = editDistance(x.flat, y.flat, max);
    if (d <= max) s = Math.max(s, 1 - d / len);
  }
  return s < min ? 0 : Math.min(s, 0.94);
}

/** علاقة منطقتين: same | related (رئيسية/فرعية) | vague (إحداهما لا تحدد مكاناً) | far | other (محافظة أخرى) */
export function areaRelation(a, b) {
  if (a.province && b.province && a.province !== b.province) return 'other'; // منطقتان بالاسم نفسه في محافظتين
  if (a.key === b.key && (a.key || a.province === b.province)) return 'same';
  if (a.key && b.key && (a.parentKey === b.key || b.parentKey === a.key)) return 'related';
  if (a.vague || b.vague) return 'vague';
  return 'far';
}

export const makeRootOf = (byId) => (id) => {
  let c = byId.get(id);
  for (let i = 0; c?.mergedIntoId && i < 20; i++) c = byId.get(c.mergedIntoId) ?? null;
  return c ?? null;
};
/** officeId = 0: القرار لكل المكاتب */
export const decisionSlot = (officeId, nameKey, areaKey) => `${officeId || 0}#${nameSlot(nameKey, areaKey)}`;

/** نسخة تُضاف إليها سجلات مؤقتة (معاينة الإدخال) دون مسّ الفهرس المخبّأ */
export function cloneIndex(index) {
  const lists = (m) => new Map([...m].map(([k, v]) => [k, [...v]]));
  const byId = new Map(index.byId);
  return { ...index, byId, rootOf: makeRootOf(byId), byKey: lists(index.byKey), byToken: lists(index.byToken), byArea: lists(index.byArea) };
}

/**
 * @param {Array<{id, name, mergedIntoId, areaName, province, status}>} clients
 * @param {Array<{id, rawName, areaName, clientId, decision}>} names قرارات محفوظة
 * @param {(areaName: string|null, province?: string|null) => object} refOf
 */
export function buildClientIndex(clients, names, refOf) {
  const byId = new Map(clients.map(c => [c.id, c]));
  const index = { byId, rootOf: makeRootOf(byId), byKey: new Map(), byToken: new Map(), byArea: new Map(), decisions: new Map() };
  for (const c of clients) addToIndex(index, c, refOf(c.areaName, c.province));
  for (const n of names) {
    const k = clientNameKey(n.rawName);
    if (!k) continue;
    index.decisions.set(decisionSlot(n.officeId, k, refOf(n.areaName).key), n);
  }
  return index;
}

const push = (map, key, v) => { const l = map.get(key); if (l) l.push(v); else map.set(key, [v]); };

/** يضيف سجلاً للفهرس (المدموج يبقى اسمه يقود إلى السجل الباقي عبر rootOf) */
export function addToIndex(index, client, ref) {
  index.byId.set(client.id, client);
  addName(index, client.id, client.name, ref);
}

/** اسم إضافي يقود إلى السجل نفسه (الاسم الحالي لصف السيرفي المرتبط به) */
export function addName(index, id, name, ref) {
  const key = clientNameKey(name);
  if (!key || (index.byKey.get(key) ?? []).some(e => e.id === id && e.ref.key === ref.key)) return;
  const e = { id, key, ref };
  push(index.byKey, key, e);
  for (const t of new Set(key.split(' '))) if (t.length >= 2) push(index.byToken, t, e);
  if (ref.key) push(index.byArea, ref.key, e);
}

const rootsOf = (index, entries) => {
  const out = new Map();
  for (const e of entries) { const r = index.rootOf(e.id); if (r) out.set(r.id, r); }
  return [...out.values()];
};

/**
 * @returns {{ status: 'linked', client, via: 'saved'|'exact' } | { status: 'ignored' } | { status: 'unknown', ambiguous: boolean }}
 */
export function resolveClient(index, rawName, ref, officeId = 0) {
  const key = clientNameKey(rawName);
  if (!key) return { status: 'unknown', ambiguous: false };
  const saved = (officeId ? index.decisions.get(decisionSlot(officeId, key, ref.key)) : null) ?? index.decisions.get(decisionSlot(0, key, ref.key));
  const found = (c, via) => (c.status === 'removed' ? { status: 'ignored' } : { status: 'linked', client: c, via });
  if (saved) {
    if (saved.clientId == null) return { status: 'ignored' };
    const c = index.rootOf(saved.clientId);
    if (c) return found(c, 'saved');
  }
  const cands = index.byKey.get(key) ?? [];
  // «النور» في «الدورة» و«النور» في فرعيتها «الطعمة» قد تكونان صيدليتين: الاسم المفرد لا يُربط إلا بمنطقته نفسها
  for (const rel of key.includes(' ') ? ['same', 'related'] : ['same']) {
    const roots = rootsOf(index, cands.filter(e => areaRelation(ref, e.ref) === rel));
    const live = roots.filter(c => c.status !== 'removed');
    if (live.length === 1 || (roots.length && !live.length)) return found(live[0] ?? roots[0], 'exact');
    if (live.length > 1) return { status: 'unknown', ambiguous: true };
  }
  // اسم الصيدلية لا يتكرر داخل المحافظة قانوناً (قرار المستخدم 23-12-2026): الاسم نفسه في منطقة
  // أخرى من المحافظة = الصيدلية نفسها. محافظة مجهولة من الطرفين لا تُخمَّن.
  const near = cands.filter(e => areaRelation(ref, e.ref) !== 'other');
  const provs = new Set([ref.province, ...near.map(e => e.ref.province)].filter(Boolean));
  if (near.length && provs.size === 1) {
    const roots = rootsOf(index, near);
    const live = roots.filter(c => c.status !== 'removed');
    if (live.length === 1 || (roots.length && !live.length)) return found(live[0] ?? roots[0], 'province');
    if (live.length > 1) return { status: 'unknown', ambiguous: true };
  }
  return { status: 'unknown', ambiguous: false };
}

/**
 * الاسم نفسه مكرراً في محافظة واحدة ⇒ سجل واحد. يبقى الأوثق (score أعلى، ثم الأقدم) ويُدمج فيه الباقي.
 * من لا محافظة له ينضم إن كان الاسم معروفاً في محافظة واحدة فقط. «ليسا نفس الصيدلية» يُحترم.
 * @param items [{ id, key, province, kind, score, notSameIds }]
 * @returns [{ keepId, mergeId, province }]
 */
export function planProvinceMerges(items) {
  const byKey = new Map();
  for (const it of items) if (it.key) push(byKey, `${it.kind ?? 'pharmacy'}#${it.key}`, it);
  const out = [];
  for (const list of byKey.values()) {
    if (list.length < 2) continue;
    const known = [...new Set(list.map(x => x.province).filter(Boolean))];
    const groups = new Map(known.map(p => [p, list.filter(x => x.province === p)]));
    if (known.length === 1) groups.get(known[0]).push(...list.filter(x => !x.province));
    for (const [province, g] of groups) {
      if (g.length < 2) continue;
      const [keep, ...rest] = [...g].sort((a, b) => b.score - a.score || a.id - b.id);
      for (const m of rest) {
        if ((keep.notSameIds ?? []).includes(m.id) || (m.notSameIds ?? []).includes(keep.id)) continue;
        out.push({ keepId: keep.id, mergeId: m.id, province });
      }
    }
  }
  return out;
}

const AREA_FACTOR = { same: 1, related: 0.99, vague: 0.92, far: 0.66 };
export const SUGGEST_FLOOR = 0.58;

/**
 * أقرب السجلات لاسم غير معروف. sure = آمن للقبول الجماعي: نفس المنطقة والاختلاف في المسافات فقط
 * (حرف واحد يفرّق «علي حسن» عن «علي حسين» فيبقى لقرار المستخدم).
 */
export function suggestClients(index, rawName, ref, limit = 4) {
  const key = clientNameKey(rawName);
  if (!key) return [];
  const pool = new Set();
  const take = (e) => pool.add(e);
  for (const t of new Set(key.split(' '))) for (const e of index.byToken.get(t) ?? []) take(e);
  for (const e of index.byArea.get(ref.key) ?? []) take(e);
  if (ref.parentKey) for (const e of index.byArea.get(ref.parentKey) ?? []) take(e);

  const best = new Map(); // root id → اقتراح
  for (const e of pool) {
    const rel = areaRelation(ref, e.ref);
    const f = AREA_FACTOR[rel];
    if (!f) continue;
    const ns = nameScore(key, e.key, SUGGEST_FLOOR / f);
    const score = ns * f;
    if (score < SUGGEST_FLOOR) continue;
    const root = index.rootOf(e.id);
    if (!root || root.status === 'removed') continue;
    const cur = best.get(root.id);
    if (!cur || score > cur.score) best.set(root.id, { id: root.id, score, nameScore: ns, relation: rel });
  }
  const list = [...best.values()].sort((a, b) => b.score - a.score || a.id - b.id);
  const top = list[0];
  if (top) {
    const alone = !list[1] || top.score - list[1].score >= 0.05;
    top.sure = alone && top.nameScore >= 0.97 && (top.relation === 'same' || (top.relation === 'related' && key.includes(' ')));
  }
  return list.slice(0, limit).map(s => ({ ...s, score: Math.round(s.score * 100) / 100, sure: !!s.sure }));
}

/**
 * خطة بذر القاعدة من السيرفيات: كل صف إما يُربط بسجل موجود أو يفتح سجلاً جديداً؛
 * صفّان بنفس الاسم والمنطقة (سيرفي الشركة + سجل المندوب) سجل واحد.
 * @param rows [{ source, refId, name, areaName, province }]
 * @returns {{ links: Array<{source, refId, clientId}>, creates: Array<{name, areaName, refs: Array<{source, refId}>}> }}
 */
export function planSeed(index, rows, refOf) {
  const links = [], creates = [];
  let tmp = -1;
  const byTmp = new Map();
  for (const r of rows) {
    const key = clientNameKey(r.name);
    if (!key) continue;
    const ref = refOf(r.areaName);
    const hit = resolveClient(index, r.name, ref);
    if (hit.status === 'ignored') continue;
    let target = hit.status === 'linked' ? hit.client : null;
    if (!target && hit.ambiguous) {
      const same = (index.byKey.get(key) ?? []).find(e => areaRelation(ref, e.ref) === 'same');
      target = same ? index.rootOf(same.id) : null;
    }
    if (!target) {
      const c = { id: tmp--, name: String(r.name).trim().replace(/\s+/g, ' '), areaName: r.areaName?.trim() || null, mergedIntoId: null };
      const create = { name: c.name, areaName: c.areaName, refs: [] };
      byTmp.set(c.id, create);
      creates.push(create);
      addToIndex(index, c, ref);
      target = c;
    }
    const ref2 = { source: r.source, refId: r.refId };
    if (target.id < 0) byTmp.get(target.id).refs.push(ref2);
    else links.push({ ...ref2, clientId: target.id });
  }
  return { links, creates };
}

/**
 * أزواج يُحتمل أنها صيدلية واحدة مسجّلة مرتين: اسم شديد الشبه في نفس المنطقة، أو متقارب مع موقع أو هاتف واحد.
 * @param phonesOf (client) => أرقامه الموحّدة
 */
export async function findDuplicatePairs(index, clients, refOf, { distance = () => null, phonesOf = () => [], limit = 500 } = {}) {
  const live = clients.filter(c => !c.mergedIntoId && c.status !== 'removed');
  const liveIds = new Map(live.map(c => [c.id, c]));
  const byPhone = new Map();
  for (const c of live) for (const p of phonesOf(c)) push(byPhone, p, c);
  const seen = new Set(), out = [];
  let i = 0;
  for (const a of live) {
    if (++i % 200 === 0) await new Promise(r => setImmediate(r)); // لا يُحجز الخادم عن غيره
    const key = clientNameKey(a.name);
    if (!key) continue;
    const ref = refOf(a.areaName, a.province);
    const pool = new Set();
    for (const t of new Set(key.split(' '))) for (const e of index.byToken.get(t) ?? []) pool.add(e);
    for (const e of index.byArea.get(ref.key) ?? []) pool.add(e);
    const mates = new Set();
    for (const p of phonesOf(a)) for (const c of byPhone.get(p)) {
      mates.add(c.id);
      pool.add({ id: c.id, key: clientNameKey(c.name), ref: refOf(c.areaName, c.province) });
    }
    for (const e of pool) {
      const b = liveIds.get(e.id);
      if (!b || b.id === a.id) continue;
      const rel = areaRelation(ref, e.ref);
      if (rel === 'other') continue;
      const phone = mates.has(b.id); // رقم واحد واسمان متقاربان = صيدلية واحدة غالباً
      let m;
      if (rel === 'far' && !phone) { m = distance(a, b); if (m == null || m > 150) continue; }
      const ns = nameScore(key, e.key, phone ? 0.6 : 0.75);
      if (!ns) continue;
      const pair = a.id < b.id ? `${a.id}|${b.id}` : `${b.id}|${a.id}`;
      if (seen.has(pair) || (a.notSameIds ?? []).includes(b.id) || (b.notSameIds ?? []).includes(a.id)) continue;
      if (m === undefined) m = distance(a, b);
      const close = m != null && m <= 150;
      if (m != null && m > 1500 && !(rel === 'same' && ns === 1)) continue; // موقعان متباعدان = صيدليتان
      const ok = phone || close || (rel === 'same' || rel === 'related' ? ns >= 0.8 : rel === 'vague' && ns >= 0.97);
      if (!ok) continue;
      seen.add(pair);
      // يُدمج جماعياً: فرق مسافات فقط، أو دليل ثانٍ غير الاسم (الهاتف أو الموقع نفسه)
      const sure = (rel === 'same' && ns >= 0.97) || (phone && ns >= 0.85) || (m != null && m <= 60 && ns >= 0.9);
      out.push({ phone, sure, a: a.id, b: b.id, score: Math.round(ns * 100) / 100, relation: rel, meters: m == null ? null : Math.round(m) });
    }
  }
  return out.sort((x, y) => y.sure - x.sure || y.score - x.score).slice(0, limit);
}

export const looksLikeHospital = (name) => /(^|\s)(ال)?(مستشفي|مشفي|مركز|مستوصف)(\s|$)/.test(normalizeArabic(name));
