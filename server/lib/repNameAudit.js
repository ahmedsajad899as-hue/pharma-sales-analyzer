// ════════════════════════════════════════════════════════════════════════════
// repNameAudit.js — تدقيق ربط أسماء ملف ميركاتو (طلب 2026-12-21). منطق نقيّ بلا قاعدة
// بيانات — الاختبار: npm run test:rep-name-audit
//
// نافذة المطابقة كانت تسأل عن الاسم «غير المحسوم» فقط، فبقيت حالتان بلا أي مكان يُظهرهما:
//   1. ربط محفوظ خاطئ («احمد سجاد» ← «محمد باقر»): محسوم، فلا يُسأل عنه أبداً.
//   2. مندوب بلا أي اسم في الملف: القائمة تُبنى من أسماء الملف لا من المندوبين.
// «صاحب الاسم» هنا = من تُنسب له مبيعاته فعلاً (resolveSciRepSales): اسم سجل المندوب
// الكامل مطبَّعاً + مفاتيح SciRepNameLink — لا ما تقوله النافذة.
// ════════════════════════════════════════════════════════════════════════════
import { normalizeRepName, repCoreKey, repTightKey, repNameScore, nameTokens, isNamePrefixOf } from './repNameMatch.js';

const loose = t => t.replace(/[ىئ]/g, 'ي').replace(/ؤ/g, 'و').replace(/ء/g, '').replace(/^ال(?=..)/, '');

function editDistance(a, b) {
  let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    for (let j = 1; j <= b.length; j++) {
      cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    }
    prev = cur;
  }
  return prev[b.length];
}

// أسماء شائعة يفصل بينها حرف واحد وهي أسماء مختلفة لا أخطاء إملائية
const DISTINCT = new Set(['محمد', 'محمود', 'احمد', 'حمد', 'حامد', 'حسن', 'حسين', 'علي', 'عمر', 'عمار', 'عامر', 'سعد', 'سعيد', 'كريم', 'كرم', 'سالم', 'سلام', 'مصطفي']);

/** كلمتان متساويتان مع سماحية خطأ إملائي واحد — أطولهما 4 أحرف فأكثر (عمر/عمرو نعم، حسن/حسين لا). */
function sameWord(a, b) {
  if (a === b) return true;
  if (DISTINCT.has(a) && DISTINCT.has(b)) return false;
  return Math.min(a.length, b.length) >= 3 && Math.max(a.length, b.length) >= 4 && Math.abs(a.length - b.length) <= 1 && editDistance(a, b) <= 1;
}

/**
 * تشابه متساهل للاقتراح وحده (لا يحسم شيئاً): يقبل خطأ إملائياً واحداً في الكلمة، والاسم
 * المكتوب بكلمة واحدة في أحد الطرفين. 0 = لا يُقترح.
 */
export function looseNameScore(a, b) {
  const strict = Math.max(repNameScore(a, b), repNameScore(repCoreKey(a), repCoreKey(b)));
  const ta = nameTokens(repCoreKey(a)).map(loose), tb = nameTokens(repCoreKey(b)).map(loose);
  if (!ta.length || !tb.length) return strict;
  const rest = [...tb];
  let shared = 0;
  for (const t of ta) {
    const i = rest.findIndex(x => sameWord(t, x));
    if (i >= 0) { shared++; rest.splice(i, 1); }
  }
  const firstSame = sameWord(ta[0], tb[0]);
  let s = 0;
  if (shared >= 2) s = (shared / Math.min(ta.length, tb.length)) * 0.65 + (shared / Math.max(ta.length, tb.length)) * 0.25 + (firstSame ? 0.05 : -0.1);
  else if (firstSame && (ta.length === 1 || tb.length === 1)) s = ta.length === tb.length ? 0.9 : 0.4;
  return Math.max(strict, s);
}

/** هل الاسمان لنفس الشخص على الأرجح؟ (بداية أحدهما = الآخر، أو كلمتان مشتركتان). */
const plausible = (raw, name) => !!name && (looseNameScore(raw, name) > 0 || isNamePrefixOf(raw, name) || isNamePrefixOf(name, raw));

const sameName = (raw, acc) => [acc.name, acc.recordName].some(n => n && (normalizeRepName(n) === normalizeRepName(raw) || repCoreKey(n) === repCoreKey(raw) || repTightKey(n) === repTightKey(raw)));
const sameAccountName = (raw, acc) => repCoreKey(acc.name) === repCoreKey(raw) || repTightKey(acc.name) === repTightKey(raw);

/**
 * أسماء مندوبين سابقين (طلب 2026-12-25): حسابه معطَّل أو محذوف، أو استلم حسابه مندوب آخر — لا يُسأل
 * عن ربطها. الروابط القديمة لا تُحذف: تقارير أشهره السابقة وفريقه تُحسب منها.
 * يُستثنى الاسم الذي يشبه حساباً فعّالاً (عاد بحساب جديد أو شخص آخر بنفس الاسم) ← يبقى السؤال.
 * @param {object} p
 * @param {{raw:string,key:string}[]} p.names
 * @param {{name:string,isRep?:boolean}[]} p.accounts الحسابات الفعّالة
 * @param {{fromKey:string,scientificRepId:number|null,repName?:string|null,repActive?:boolean}[]} p.links
 *        repActive = للسجل حساب فعّال في أي مكان
 * @param {{name:string,kind:'disabled'|'deleted'|'renamed',heir?:string|null}[]} p.formers
 * @returns {Map<string,{name:string,kind:string,heir:string|null}>}
 */
export function findFormerNames({ names, accounts, links, formers }) {
  const reps = accounts.filter(a => a.isRep);
  const words = s => nameTokens(repCoreKey(s)).length;
  const current = raw => reps.some(a => sameAccountName(raw, a) || isNamePrefixOf(raw, a.name) || (words(a.name) > 1 && isNamePrefixOf(a.name, raw)));
  const out = new Map();
  for (const n of names) {
    if (current(n.raw)) continue;
    const L = links.filter(l => l.fromKey === n.key && l.scientificRepId != null);
    if (L.some(l => l.repActive)) continue; // منسوب لحساب فعّال
    let f = formers.find(x => sameAccountName(n.raw, x))
      ?? formers.find(x => x.kind !== 'deleted' && words(x.name) > 1 && isNamePrefixOf(x.name, n.raw));
    if (!f && L.length) f = { name: L[0].repName ?? n.raw, kind: 'disabled' };
    if (!f || current(f.name)) continue;
    out.set(n.key, { name: f.name, kind: f.kind, heir: f.heir ?? null });
  }
  return out;
}

/**
 * @param {object} p
 * @param {{raw:string,key:string}[]} p.names أسماء الملف
 * @param {{id:number,name:string,recordName?:string|null,company?:string|null,isRep?:boolean}[]} p.accounts
 *        حسابات المكتب الفعّالة. id = سجل المندوب، name = اسم الحساب الحالي، recordName = اسم السجل
 * @param {{fromKey:string,scientificRepId:number|null,confirmed?:boolean,repName?:string|null}[]} p.links
 * @returns {{holders: Map<string,{id:number,name:string,orphan?:boolean,via:string}[]>, suspicious:object[], unlinked:object[]}}
 */
export function auditRepNames({ names, accounts, links }) {
  const byId = new Map(accounts.map(a => [a.id, a]));
  const linksByKey = new Map();
  for (const l of links) { if (!linksByKey.has(l.fromKey)) linksByKey.set(l.fromKey, []); linksByKey.get(l.fromKey).push(l); }
  const byRecordKey = new Map();
  for (const a of accounts) {
    const k = normalizeRepName(a.recordName || a.name);
    if (!byRecordKey.has(k)) byRecordKey.set(k, []);
    byRecordKey.get(k).push(a);
  }

  const holders = new Map();
  for (const n of names) {
    const m = new Map();
    for (const a of byRecordKey.get(n.key) ?? []) m.set(a.id, { id: a.id, name: a.name, company: a.company ?? null, via: 'name' });
    for (const l of linksByKey.get(n.key) ?? []) {
      if (l.scientificRepId == null || m.has(l.scientificRepId)) continue;
      const a = byId.get(l.scientificRepId);
      m.set(l.scientificRepId, { id: l.scientificRepId, name: a?.name ?? l.repName ?? '؟', company: a?.company ?? null, via: 'link', ...(a ? {} : { orphan: true }) });
    }
    holders.set(n.key, [...m.values()]);
  }

  const repAccounts = accounts.filter(a => a.isRep);
  const suggest = (raw, exclude = new Set()) => repAccounts
    .filter(a => !exclude.has(a.id))
    .map(a => ({ id: a.id, name: a.name, company: a.company ?? null, score: sameAccountName(raw, a) ? 1 : looseNameScore(raw, a.name) }))
    .filter(s => s.score >= 0.4).sort((x, y) => y.score - x.score).slice(0, 4);

  const suspicious = [];
  for (const n of names) {
    const H = holders.get(n.key);
    const L = linksByKey.get(n.key) ?? [];
    const orphans = H.filter(h => h.orphan);
    const confirmed = L.some(l => l.confirmed);
    const add = (reason, extra = {}) => suspicious.push({ raw: n.raw, key: n.key, reason, holders: H, suggestions: suggest(n.raw, new Set(H.length === 1 ? [H[0].id] : [])), ...extra });

    // الربط بسجل بلا حساب فعّال: المبيعات لا تظهر لأحد — يُعرض ولو كان مؤكَّداً
    if (H.length && orphans.length === H.length) { 
      const s = suggest(n.raw);
      const twins = repAccounts.filter(a => orphans.some(o => sameName(o.name, a)) && !s.some(x => x.id === a.id)).map(a => ({ id: a.id, name: a.name, company: a.company ?? null, score: 1 }));
      add('orphan', { suggestions: [...twins, ...s].slice(0, 4) });
      continue;
    }
    if (confirmed) continue;
    const live = H.filter(h => !h.orphan);
    if (live.length > 1) { add('multi', { suggestions: live.map(h => ({ id: h.id, name: h.name, company: h.company, score: 1 })) }); continue; }
    if (live.length === 1) {
      const acc = byId.get(live[0].id);
      const others = repAccounts.filter(a => a.id !== acc.id && sameAccountName(n.raw, a));
      if (others.length && !sameAccountName(n.raw, acc)) add('other');
      else if (!plausible(n.raw, acc.name)) add('different');
      continue;
    }
    // «ليس أحد مندوبينا» محفوظ، مع أن حساباً يحمل الاسم نفسه أو بدايته
    if (L.length && repAccounts.some(a => sameAccountName(n.raw, a) || (nameTokens(repCoreKey(a.name)).length > 1 && isNamePrefixOf(a.name, n.raw)))) add('ignored');
  }

  // مندوب لا يملك أي اسم في الملف: مبيعات ميركاتو عنده صفر
  const held = new Set([...holders.values()].flat().map(h => h.id));
  const unlinked = repAccounts.filter(a => !held.has(a.id)).map(a => ({
    id: a.id, name: a.name, company: a.company ?? null, section: a.section ?? null, group: a.group ?? null, roleLabel: a.roleLabel ?? null,
    candidates: names
      .map(n => ({ raw: n.raw, key: n.key, score: sameAccountName(n.raw, a) ? 1 : looseNameScore(a.name, n.raw) }))
      .filter(c => c.score >= 0.4).sort((x, y) => y.score - x.score).slice(0, 4)
      .map(c => ({ ...c, holder: holders.get(c.key).map(h => h.name).join('، ') || null })),
  })).sort((x, y) => (y.candidates[0]?.score ?? 0) - (x.candidates[0]?.score ?? 0));

  return { holders, suspicious, unlinked, suggest };
}
