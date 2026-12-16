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
import { similarity } from './fuzzyMatch.js';

export const EMPTY_REF = Object.freeze({ key: '', parentKey: '', province: null, vague: true });

/** مفتاح الاسم؛ اسم كله كلمات عامة («صيدلية») لا هوية له ⇒ '' */
export const clientNameKey = (name) => pharmacyKey(name);

export const nameSlot = (nameKey, areaKey) => `${nameKey}|${areaKey}`;

const squash = (s) => s.replace(/\s+/g, '');
const digitsOf = (s) => (s.match(/\d+/g) || []).join(',');

/** تشابه مفتاحي اسمين 0..1 — للاقتراح فقط */
export function nameScore(a, b) {
  if (!a || !b) return 0;
  if (a === b) return 1;
  if (digitsOf(a) !== digitsOf(b)) return 0; // «النور 1» ≠ «النور 2»
  const sa = squash(a), sb = squash(b);
  if (sa === sb) return 0.97;
  const ta = a.split(' '), tb = b.split(' ');
  if (ta.length === tb.length && [...ta].sort().join(' ') === [...tb].sort().join(' ')) return 0.95;
  let s = similarity(sa, sb);
  // «سر الدواء» ⊂ «سر الدواء الجديدة»: كلمات كاملة محتواة
  const [short, long] = ta.length <= tb.length ? [ta, tb] : [tb, ta];
  if (short.join('').length >= 4 && short.every(t => long.includes(t))) s = Math.max(s, 0.75);
  return Math.min(s, 0.94);
}

/** علاقة منطقتين: same | related (رئيسية/فرعية) | vague (إحداهما لا تحدد مكاناً) | far | other (محافظة أخرى) */
export function areaRelation(a, b) {
  if (a.key === b.key && (a.key || a.province === b.province)) return 'same';
  if (a.province && b.province && a.province !== b.province) return 'other';
  if (a.key && b.key && (a.parentKey === b.key || b.parentKey === a.key)) return 'related';
  if (a.vague || b.vague) return 'vague';
  return 'far';
}

/**
 * @param {Array<{id, name, mergedIntoId, areaName, province, status}>} clients
 * @param {Array<{id, rawName, areaName, clientId, decision}>} names قرارات محفوظة
 * @param {(areaName: string|null, province?: string|null) => object} refOf
 */
export function buildClientIndex(clients, names, refOf) {
  const byId = new Map(clients.map(c => [c.id, c]));
  const rootOf = (id) => {
    let c = byId.get(id);
    for (let i = 0; c?.mergedIntoId && i < 20; i++) c = byId.get(c.mergedIntoId) ?? null;
    return c ?? null;
  };
  const index = { byId, rootOf, byKey: new Map(), byToken: new Map(), byArea: new Map(), decisions: new Map() };
  for (const c of clients) addToIndex(index, c, refOf(c.areaName, c.province));
  for (const n of names) {
    const k = clientNameKey(n.rawName);
    if (!k) continue;
    index.decisions.set(nameSlot(k, refOf(n.areaName).key), n);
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
export function resolveClient(index, rawName, ref) {
  const key = clientNameKey(rawName);
  if (!key) return { status: 'unknown', ambiguous: false };
  const saved = index.decisions.get(nameSlot(key, ref.key));
  if (saved) {
    if (saved.clientId == null) return { status: 'ignored' };
    const c = index.rootOf(saved.clientId);
    if (c) return { status: 'linked', client: c, via: 'saved' };
  }
  const cands = index.byKey.get(key) ?? [];
  for (const rel of ['same', 'related']) {
    const roots = rootsOf(index, cands.filter(e => areaRelation(ref, e.ref) === rel));
    if (roots.length === 1) return { status: 'linked', client: roots[0], via: 'exact' };
    if (roots.length > 1) return { status: 'unknown', ambiguous: true };
  }
  return { status: 'unknown', ambiguous: false };
}

const AREA_FACTOR = { same: 1, related: 0.99, vague: 0.92, far: 0.66 };
export const SUGGEST_FLOOR = 0.58;

/**
 * أقرب السجلات لاسم غير معروف. sure = آمن للقبول الجماعي: نفس المنطقة والاختلاف في المسافات فقط
 * (حرف واحد يفرّق «علي حسن» عن «علي حسين» فيبقى لقرار المستخدم)،
 * أو الاسم نفسه (كلمتان فأكثر) والمصدر لم يكتب منطقة محددة ولا يوجد غيره في المحافظة.
 */
export function suggestClients(index, rawName, ref, limit = 4) {
  const key = clientNameKey(rawName);
  if (!key) return [];
  const pool = new Map();
  const take = (e) => pool.set(`${e.id}|${e.key}|${e.ref.key}`, e);
  for (const t of new Set(key.split(' '))) for (const e of index.byToken.get(t) ?? []) take(e);
  for (const e of index.byArea.get(ref.key) ?? []) take(e);
  if (ref.parentKey) for (const e of index.byArea.get(ref.parentKey) ?? []) take(e);

  const best = new Map(); // root id → اقتراح
  for (const e of pool.values()) {
    const rel = areaRelation(ref, e.ref);
    const f = AREA_FACTOR[rel];
    if (!f) continue;
    const ns = nameScore(key, e.key);
    const score = ns * f;
    if (score < SUGGEST_FLOOR) continue;
    const root = index.rootOf(e.id);
    if (!root) continue;
    const cur = best.get(root.id);
    if (!cur || score > cur.score) best.set(root.id, { id: root.id, score, nameScore: ns, relation: rel });
  }
  const list = [...best.values()].sort((a, b) => b.score - a.score || a.id - b.id);
  const top = list[0];
  if (top) {
    const alone = !list[1] || top.score - list[1].score >= 0.05;
    const near = (top.relation === 'same' || top.relation === 'related') && top.nameScore >= 0.97;
    const only = top.relation === 'vague' && top.nameScore >= 0.97 && key.includes(' ');
    top.sure = alone && (near || only);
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

/** أزواج يُحتمل أنها صيدلية واحدة مسجّلة مرتين: اسم شديد الشبه في نفس المنطقة، أو نفس الاسم بموقعين متقاربين. */
export function findDuplicatePairs(index, clients, refOf, { distance = () => null, limit = 300 } = {}) {
  const live = clients.filter(c => !c.mergedIntoId);
  const liveIds = new Map(live.map(c => [c.id, c]));
  const seen = new Set();
  const out = [];
  for (const a of live) {
    const key = clientNameKey(a.name);
    if (!key) continue;
    const ref = refOf(a.areaName, a.province);
    const pool = new Map();
    for (const t of new Set(key.split(' '))) for (const e of index.byToken.get(t) ?? []) pool.set(e.id, e);
    for (const e of index.byArea.get(ref.key) ?? []) pool.set(e.id, e);
    for (const e of pool.values()) {
      const b = liveIds.get(e.id);
      if (!b || b.id === a.id) continue;
      const pair = a.id < b.id ? `${a.id}|${b.id}` : `${b.id}|${a.id}`;
      if (seen.has(pair)) continue;
      seen.add(pair);
      if ((a.notSameIds ?? []).includes(b.id) || (b.notSameIds ?? []).includes(a.id)) continue;
      const rel = areaRelation(ref, e.ref);
      if (rel === 'other') continue;
      const ns = nameScore(key, e.key);
      if (ns < 0.75) continue;
      const m = distance(a, b);
      const close = m != null && m <= 150;
      if (m != null && m > 1500 && !(rel === 'same' && ns === 1)) continue; // موقعان متباعدان = صيدليتان
      const ok = (rel === 'same' || rel === 'related') ? ns >= 0.8 || close : close || (rel === 'vague' && ns >= 0.97);
      if (!ok) continue;
      out.push({ a: a.id, b: b.id, score: Math.round(ns * 100) / 100, relation: rel, meters: m == null ? null : Math.round(m) });
    }
  }
  return out.sort((x, y) => (y.meters != null && y.meters <= 150 ? 1 : 0) - (x.meters != null && x.meters <= 150 ? 1 : 0) || y.score - x.score).slice(0, limit);
}

export const looksLikeHospital = (name) => /(^|\s)(ال)?(مستشفي|مشفي|مركز|مستوصف)(\s|$)/.test(normalizeArabic(name));
