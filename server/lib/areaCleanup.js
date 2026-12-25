// ════════════════════════════════════════════════════════════════════════════
// areaCleanup.js — «فحص المناطق»: قراءة فقط (التنفيذ في areaActions.js)، يقترح قراراً لكل منطقة (طلب 2026-12-25).
// ────────────────────────────────────────────────────────────────────────────
// القواعد التي اعتمدها المستخدم:
//   • اسم مكرر أو مكتوب غلط داخل نفس المحافظة ⇒ دمج.
//   • عليها مبيعات ⇒ تبقى، ومحافظتها من عمود المحافظة في الملف.
//   • خارج بغداد، بلا مبيعات وعليها أطباء/زيارات ⇒ تُطوى (parentId) تحت اسم المحافظة.
//     الطي لا الدمج: تبقى «تلعفر» معروفة ويمكن إرجاعها.
//   • بلا مبيعات وبلا محافظة ⇒ محافظة مندوبيها، وإلا «المناطق العامة».
//   • فارغة تماماً ⇒ حذف. تعارض المحافظة ⇒ يقرره المستخدم.
//   • بغداد: مندوبوها موزّعون حسب المناطق — لا طي، المكرر والفارغ فقط.
// ════════════════════════════════════════════════════════════════════════════
import prisma from './prisma.js';
import { normalizeAreaName, normalizeArabic } from './itemResolver.js';
import { buildKnownAreaLookup } from './areaResolver.js';
import { similarity } from './fuzzyMatch.js';
import { provinceNameKeys } from './provinceNameCollision.js';
import { provinceIdsByMember } from './provinceScope.js';
import { suggestAreaProvinces } from './provinces.js';
import { BAGHDAD_PROVINCE } from './pharmacyRep.js';
import { areaDecisions, pairKey } from './areaActions.js';

const PLACEHOLDER = normalizeAreaName('غير محدد');
const REP_ROLES = ['scientific_rep', 'team_leader', 'commercial_rep'];
// كلمات لا تميّز مكاناً: اشتراكها مع اختلافها يجعل الاسمين «متشابهين» لا «متطابقين»
const GENERIC = new Set(['حي', 'منطقه', 'قرب', 'سوق', 'مدينه', 'قضاء', 'ناحيه', 'محله', 'جانب', 'شارع', 'مركز']);
const SIMILAR_MIN = 0.85;

const latinDigits = s => s.replace(/[٠-٩]/g, d => '٠١٢٣٤٥٦٧٨٩'.indexOf(d));
const digitsOf = s => (latinDigits(s).match(/\d+/g) ?? []).join(',');

/** الاسم بلا محافظته وبلا تكرار: «الرسالة نينوى» = «الرسالة»، «حي العبورحي العبور» = «العبور». */
export function areaNameKeys(name, provinceKeys = new Set()) {
  let norm = latinDigits(normalizeAreaName(name));
  let suffixed = false;
  for (const pk of provinceKeys) {
    if (norm !== pk && norm.endsWith(` ${pk}`)) { norm = norm.slice(0, -pk.length - 1).trim(); suffixed = true; break; }
  }
  const joined = norm.replace(/\s+/g, '');
  const twice = joined.match(/^(.{3,}?)(?:حي)?\1$/);
  const exact = twice ? twice[1] : joined;
  const words = norm.split(' ').filter(w => !GENERIC.has(w));
  return { exact, loose: twice ? exact : words.join('') || exact, suffixed, repeated: !!twice };
}

/** أي الصفين يبقى: السليم اسمه، ثم الأكثر مبيعات، فالمعتمد، فالأكثر سجلات، فالأقدم. */
function betterFirst(a, b) {
  return (a.keys.repeated - b.keys.repeated)
    || (b.stats.sales - a.stats.sales)
    || ((a.needsReview ? 1 : 0) - (b.needsReview ? 1 : 0))
    || (a.keys.suffixed - b.keys.suffixed)
    || (b.records - a.records)
    || (a.id - b.id);
}

/**
 * دالة نقية: تصنّف كل منطقة. areas: { id, name, provinceId, parentId, needsReview, addedManually,
 * provinceConflict, stats, childCount, aliasCount, reps, guess? } — guess: { provinceId, via }.
 * decisions: قرارات المستخدم السابقة (areaDecisions) — لا يُعاد اقتراح ما حسمه.
 */
export function classifyAreas({ areas, provinces, decisions = { keep: new Set(), different: new Set() } }) {
  const isDifferent = (a, b) => decisions.different.has(pairKey(a.id, b.id));
  const provById = new Map(provinces.map(p => [p.id, p]));
  const keysOf = new Map(provinces.map(p => [p.id, provinceNameKeys(p)]));
  const isBaghdad = id => provById.get(id)?.name === BAGHDAD_PROVINCE;
  const rows = areas.map(a => {
    const s = a.stats;
    return {
      ...a,
      keys: areaNameKeys(a.name, keysOf.get(a.provinceId)),
      norm: normalizeAreaName(a.name),
      records: s.doctors + s.visits + s.pharmacies + s.plans + s.survey + s.fieldSurvey,
    };
  });

  // مركز كل محافظة: الصف الذي يحمل اسمها. البديل (الديوانية) فقط حين يكون اسمها حيّاً في
  // محافظة أخرى (القادسية) — لا أي اسم بديل: «تلعفر» و«الفلوجة» قضاءان لا مركزان.
  const centers = new Map();
  for (const p of provinces) {
    const own = rows.filter(r => r.provinceId === p.id);
    const official = normalizeAreaName(p.name);
    const shared = rows.some(r => r.provinceId != null && r.provinceId !== p.id && r.norm === official);
    let center = shared ? null : own.find(r => r.norm === official);
    if (shared) for (const k of keysOf.get(p.id)) { center = k === official ? null : own.find(r => r.norm === k); if (center) break; }
    if (center) centers.set(p.id, center);
  }
  const centerIds = new Set([...centers.values()].map(c => c.id));

  // المكررات: مجموعة لكل (محافظة، اسم). صف بلا محافظة يتبع الاسم إن كان في محافظة واحدة فقط
  const free = r => !r.provinceConflict && r.norm !== PLACEHOLDER;
  const groups = new Map();
  const provincesOfKey = new Map();
  for (const r of rows.filter(r => free(r) && r.provinceId != null)) {
    groups.set(`${r.provinceId}|${r.keys.exact}`, [...(groups.get(`${r.provinceId}|${r.keys.exact}`) ?? []), r]);
    provincesOfKey.set(r.keys.exact, (provincesOfKey.get(r.keys.exact) ?? new Set()).add(r.provinceId));
  }
  for (const r of rows.filter(r => free(r) && r.provinceId == null)) {
    const ps = provincesOfKey.get(r.keys.exact);
    if (ps && ps.size > 1) continue;
    const k = `${ps ? [...ps][0] : ''}|${r.keys.exact}`;
    groups.set(k, [...(groups.get(k) ?? []), r]);
  }
  const mergeInto = new Map();
  for (const list of groups.values()) {
    if (list.length < 2) continue;
    const [keep, ...rest] = [...list].sort((a, b) => (centerIds.has(b.id) - centerIds.has(a.id)) || betterFirst(a, b));
    for (const r of rest) if (!decisions.keep.has(r.id) && !isDifferent(r, keep)) mergeInto.set(r.id, keep);
  }

  // المتشابهات: داخل المحافظة نفسها فقط، وتحتاج تأكيداً دائماً
  const similarTo = new Map();
  const left = rows.filter(r => free(r) && !mergeInto.has(r.id) && !centerIds.has(r.id));
  const byProv = new Map();
  for (const r of left) byProv.set(r.provinceId, [...(byProv.get(r.provinceId) ?? []), r]);
  for (const list of byProv.values()) {
    for (let i = 0; i < list.length; i++) for (let j = i + 1; j < list.length; j++) {
      const a = list[i], b = list[j];
      if (isDifferent(a, b) || a.parentId === b.id || b.parentId === a.id || digitsOf(a.name) !== digitsOf(b.name)) continue;
      const x = a.keys.loose, y = b.keys.loose;
      const score = x === y ? 1 : Math.min(x.length, y.length) >= 4 ? similarity(x, y) : 0;
      if (score < SIMILAR_MIN) continue;
      const [keep, drop] = [a, b].sort(betterFirst);
      if (decisions.keep.has(drop.id)) continue;
      const had = similarTo.get(drop.id);
      if (!had || score > had.score) similarTo.set(drop.id, { keep, score });
    }
  }
  // سلسلة أ ← ب ← ج: يُعرض كل زوج مرة، والهدف نفسه لا يكون ممتصّاً
  for (const [id, s] of [...similarTo]) if (similarTo.has(s.keep.id) && similarTo.get(s.keep.id).keep.id === id) similarTo.delete(id);

  const base = (r) => {
    const s = r.stats, hasData = r.records > 0;
    const parent = r.parentId ? rows.find(x => x.id === r.parentId) : null;
    if (s.sales > 0) {
      return r.provinceId == null
        ? { group: 'needProvince', reason: 'عليها مبيعات وبلا محافظة', provinceId: r.guess?.provinceId ?? null, via: r.guess?.via ?? null }
        : { group: 'keep', reason: 'عليها مبيعات' };
    }
    if (centerIds.has(r.id)) return { group: 'keep', reason: 'اسم المحافظة نفسها' };
    if (parent) return { group: 'keep', reason: `داخل «${parent.name}»` };
    if (r.childCount > 0) return { group: 'keep', reason: 'منطقة رئيسية تحتها مناطق' };
    const bare = !hasData && !r.reps && !r.aliasCount && !r.addedManually;
    if (bare) return { group: 'delete', reason: 'لا توجد عليها أي بيانات' };
    const provinceId = r.provinceId ?? r.guess?.provinceId ?? null;
    if (r.provinceId == null && provinceId != null && r.norm === normalizeAreaName(provById.get(provinceId).name)) {
      return { group: 'needProvince', reason: 'اسم المحافظة نفسها وبلا محافظة', provinceId, via: r.guess.via };
    }
    if (provinceId != null && !isBaghdad(provinceId)) {
      return {
        group: 'fold', provinceId, via: r.provinceId == null ? r.guess.via : null,
        targetId: centers.get(provinceId)?.id ?? null, targetName: centers.get(provinceId)?.name ?? provById.get(provinceId).name,
        reason: hasData ? 'بلا مبيعات وعليها أطباء أو زيارات' : 'بلا مبيعات، ومحددة لمندوب أو مضافة يدوياً',
      };
    }
    if (r.provinceId == null) {
      if (!hasData) return { group: 'decide', reason: 'فارغة وبلا محافظة، لكنها محددة لمندوب أو مضافة يدوياً' };
      return { group: 'general', provinceId, via: r.guess?.via ?? null, reason: provinceId != null ? 'بلا مبيعات، ومندوبوها من بغداد' : 'بلا مبيعات ولم تُعرف محافظتها' };
    }
    if (!hasData) return { group: 'decide', reason: 'فارغة، لكنها محددة لمندوب أو مضافة يدوياً' };
    if (r.needsReview) return { group: 'decide', reason: 'في بغداد، بلا مبيعات ولم تُعتمد بعد' };
    return { group: 'keep', reason: 'في بغداد وعليها أطباء أو زيارات' };
  };

  return rows.map(r => {
    let v;
    if (r.norm === PLACEHOLDER) v = { group: 'keep', reason: 'تُستعمل للمبيعات التي بلا منطقة' };
    else if (r.provinceConflict) v = { group: 'conflict', reason: `محفوظة في ${provById.get(r.provinceId)?.name ?? 'بلا محافظة'} ووردت في ملف بمحافظة ${r.provinceConflict}` };
    else if (decisions.keep.has(r.id)) v = { group: 'keep', reason: 'اعتمدتها بنفسك' };
    else if (mergeInto.has(r.id)) {
      const keep = mergeInto.get(r.id);
      v = { group: 'merge', targetId: keep.id, targetName: keep.name, reason: r.keys.repeated ? 'الاسم مكتوب مرتين' : r.keys.suffixed !== keep.keys.suffixed ? 'نفس الاسم مع اسم المحافظة' : 'نفس الاسم بكتابة أخرى' };
    } else if (similarTo.has(r.id)) {
      const s = similarTo.get(r.id);
      const otherwise = base(r);
      v = { group: 'similar', targetId: s.keep.id, targetName: s.keep.name, reason: `اسم قريب من «${s.keep.name}»`, otherwise: otherwise.group };
    } else v = base(r);
    return {
      id: r.id, name: r.name, provinceId: r.provinceId, needsReview: !!r.needsReview, stats: r.stats, reps: r.reps, childCount: r.childCount,
      conflictProvinceId: r.provinceConflict ? provinces.find(p => p.name === r.provinceConflict)?.id ?? null : null,
      blockedBy: r.blockedBy ?? [], targetId: null, targetName: null, suggestedProvinceId: v.provinceId ?? null, via: v.via ?? null, otherwise: null,
      ...Object.fromEntries(Object.entries(v).filter(([k]) => !['provinceId', 'via'].includes(k))),
    };
  });
}

/** محافظة منطقة بلا محافظة من مندوبي زياراتها: كلهم من محافظة واحدة، أو كلهم من بغداد. */
async function guessByReps(areaIds, baghdadId) {
  if (!areaIds.length) return new Map();
  const [links, members] = await Promise.all([
    prisma.$queryRaw`
      SELECT DISTINCT x."areaId" AS "areaId", COALESCE(u.id, sr."userId") AS "userId" FROM (
        SELECT v."areaId", v."scientificRepId" FROM pharmacy_visits v WHERE v."areaId" = ANY(${areaIds}::int[]) AND v."isActive"
        UNION SELECT d."areaId", v."scientificRepId" FROM doctor_visits v JOIN doctors d ON d.id = v."doctorId" WHERE d."areaId" = ANY(${areaIds}::int[]) AND v."isActive"
      ) x
      JOIN scientific_representatives sr ON sr.id = x."scientificRepId"
      LEFT JOIN users u ON u."linkedRepId" = sr.id`,
    provinceIdsByMember(),
  ]);
  const votes = new Map();
  for (const l of links) {
    if (l.userId == null) continue;
    const set = votes.get(l.areaId) ?? new Set();
    const own = members.get(l.userId);
    if (own?.size) own.forEach(id => set.add(id)); else set.add(baghdadId);
    votes.set(l.areaId, set);
  }
  return new Map([...votes].filter(([, s]) => s.size === 1).map(([id, s]) => [id, { provinceId: [...s][0], via: 'المندوبين' }]));
}

/** الفحص الكامل — لا يكتب شيئاً. */
export async function scanAreas() {
  const t0 = Date.now();
  const by = (model, where = {}) => prisma[model].groupBy({ by: ['areaId'], where: { areaId: { not: null }, ...where }, _count: { _all: true } })
    .then(r => new Map(r.map(x => [x.areaId, x._count._all])));
  const joinBy = (model) => prisma[model].groupBy({ by: ['areaId'], _count: { _all: true } }).then(r => new Map(r.map(x => [x.areaId, x._count._all])));
  const names = (model, where = {}) => prisma[model].groupBy({ by: ['areaName'], where, _count: { _all: true } });

  const [areas, provinces, lookup, decisions] = await Promise.all([
    prisma.area.findMany({ include: { _count: { select: { children: true, aliases: true } } }, orderBy: { id: 'asc' } }),
    prisma.province.findMany({ orderBy: { sortOrder: 'asc' } }),
    buildKnownAreaLookup(),
    areaDecisions(),
  ]);
  // على دفعات: الخادم بمعالج واحد، والمبيعات أكبر جدول
  const [sales, doctors, visits, pharmacies] = await Promise.all([joinBy('sale'), by('doctor'), by('pharmacyVisit', { isActive: true }), by('pharmacy')]);
  const [plans, daily, comReps, repUsers] = await Promise.all([
    joinBy('planArea'), by('dailyPlanEntry'), joinBy('representativeArea'),
    prisma.userAreaAssignment.groupBy({ by: ['areaId'], where: { user: { role: { in: REP_ROLES } } }, _count: { _all: true } }).then(r => new Map(r.map(x => [x.areaId, x._count._all]))),
  ]);
  const [svDocs, svPharm, field, blocks] = await Promise.all([
    names('masterSurveyDoctor', { isActive: true, areaName: { not: null } }), names('masterSurveyPharmacy', { isActive: true, areaName: { not: null } }), names('repFieldSurveyEntry'),
    prisma.blockedArea.findMany({ where: { enabled: true }, select: { name: true, user: { select: { username: true, displayName: true } } } }),
  ]);

  // السيرفيات تخزّن الاسم نصّاً: تُحسب للمنطقة التي يشير إليها النص
  const byText = rows => {
    const m = new Map();
    for (const r of rows) { const a = lookup(r.areaName); if (a) m.set(a.id, (m.get(a.id) ?? 0) + r._count._all); }
    return m;
  };
  const docText = byText(svDocs), phText = byText(svPharm), fieldText = byText(field);
  const blockedBy = new Map();
  for (const b of blocks) {
    const k = normalizeArabic(b.name);
    blockedBy.set(k, [...(blockedBy.get(k) ?? []), b.user.displayName || b.user.username]);
  }

  const n = (m, id) => m.get(id) ?? 0;
  const list = areas.map(a => ({
    id: a.id, name: a.name, provinceId: a.provinceId, parentId: a.parentId, needsReview: a.needsReview, addedManually: a.addedManually,
    provinceConflict: a.provinceConflict, childCount: a._count.children, aliasCount: a._count.aliases,
    reps: n(repUsers, a.id) + n(comReps, a.id), blockedBy: blockedBy.get(normalizeArabic(a.name)) ?? [],
    stats: {
      sales: n(sales, a.id), doctors: n(doctors, a.id), visits: n(visits, a.id), pharmacies: n(pharmacies, a.id),
      plans: n(plans, a.id) + n(daily, a.id), survey: n(docText, a.id) + n(phText, a.id), fieldSurvey: n(fieldText, a.id),
    },
  }));

  const loose = list.filter(a => a.provinceId == null && normalizeAreaName(a.name) !== PLACEHOLDER);
  const baghdadId = provinces.find(p => p.name === BAGHDAD_PROVINCE)?.id ?? null;
  const [fromFiles, fromReps] = await Promise.all([
    suggestAreaProvinces(prisma, loose, provinces),
    guessByReps(loose.map(a => a.id), baghdadId),
  ]);
  for (const a of loose) {
    const p = fromFiles.resolved.get(a.id);
    a.guess = p != null ? { provinceId: p, via: fromFiles.fromSales.has(a.id) ? 'ملفات المبيعات' : 'الاسم' } : fromReps.get(a.id) ?? null;
  }
  const result = classifyAreas({ areas: list, provinces, decisions });
  const tally = {};
  for (const r of result) tally[r.group] = (tally[r.group] ?? 0) + 1;
  console.log(`[area-scan] ${result.length} منطقة، ${Date.now() - t0}ms: ${JSON.stringify(tally)}`);
  return { areas: result, totalSales: [...sales.values()].reduce((x, y) => x + y, 0), scannedAt: new Date() };
}
