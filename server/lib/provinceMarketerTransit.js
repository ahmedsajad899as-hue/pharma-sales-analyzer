// ════════════════════════════════════════════════════════════════════════════
// provinceMarketerTransit.js — لمن يُحسب ترانزيت «فارمسي» بين مسوقي المحافظة.
//
// قاعدة المستخدم (2026-12-03): مبيع مسوق المحافظة = ملف مبيعات المسوقين (ملف اللكوديشن
// المرفوع) + ترانزيت المكتب لصيدلية بعينها («معلومات
// الزبون» فارمسي / فارمسي لاين). مبيع المكتب المباشر للمحافظة لا يُحسب له.
//
// الترانزيت يُعرف بمنطقة الصيدلية، ومسوقو المحافظة الواحدة يحملون غالباً مناطقها كلها،
// فكان يُنسب لكلٍّ منهم كاملاً (المثنى 11/2026: ثلاثة مسوقين × 1,157,066). الآن:
//   • مرشّح واحد (منطقة ∩ ايتم ∩ تسميات) ← له.
//   • أكثر من مرشّح ← صاحب الصيدلية: من باع لها في ملف المسوقين. سجلّ «مبيعات المندوبين» لا يُقرأ هنا (12-15).
//   • 2026-12-26: مكتب النسق مستثنى كلياً — لا ترانزيت لمسوقي محافظاته (loadNoTransitRepIds).
//   • صاحبها غير معروف (لا أحد أو أكثر من واحد) ← لا يُنسب لمسوق؛ يدخل مجموع المحافظة فقط.
// ════════════════════════════════════════════════════════════════════════════

import prisma from './prisma.js';
import { pharmacyKey } from './pharmacyKey.js';
import { CONDITION_VARIANT } from './saleFingerprint.js';
import { PROVINCE_MARKETER_WHERE, PROVINCE_MARKETERS_MANAGER_WHERE } from './provinceScope.js';

// ── مكاتب لا يُحسب فيها الترانزيت لمسوقي المحافظات (قرار المستخدم 2026-12-26) ──────────
// مكتب النسق: مبيع مسوق المحافظة = الملف المرفوع (دوفايد) وحده. طلبية الترانزيت يرفعها
// المسوق نفسه في دوفايد، فاحتساب صف ملف المكتب معها يكرّرها. مسوقو بغداد لا يتأثرون،
// والصف يبقى في مبيع المكتب وفي دفتر ستوك المذاخر كما هو.
const NO_TRANSIT_OFFICE = 'النسق';
const baghdadSide = (n) => /كرخ|رصاف/.test(n || '');
const nameOf = (u) => u?.displayName || u?.username || '';

/** نقيّ: من مسوقي المحافظات (ومديرهم) من لا يُحسب له ترانزيت. قائده/هو من الكرخ/الرصافة = مسوق بغداد. */
export function pickNoTransitRepIds(users) {
  return new Set(users
    .filter(u => u.linkedRepId != null && String(u.office?.name || '').includes(NO_TRANSIT_OFFICE)
      && !baghdadSide(nameOf(u)) && !(u.managersOfUser ?? []).some(m => baghdadSide(nameOf(m.manager))))
    .map(u => u.linkedRepId));
}

/** @returns {Promise<Set<number>>} linkedRepId لمن لا يُحسب له ترانزيت */
export async function loadNoTransitRepIds() {
  const users = await prisma.user.findMany({
    where: {
      linkedRepId: { not: null }, office: { is: { name: { contains: NO_TRANSIT_OFFICE } } },
      OR: [PROVINCE_MARKETER_WHERE, PROVINCE_MARKETERS_MANAGER_WHERE],
    },
    select: {
      linkedRepId: true, displayName: true, username: true, office: { select: { name: true } },
      managersOfUser: { select: { manager: { select: { displayName: true, username: true } } } },
    },
  });
  return pickNoTransitRepIds(users);
}

/**
 * نقيّ: هل يُحذف صف ترانزيت «فارمسي» من ملف اللكوديشن؟ matched = كل من تشمله منطقته وايتماته.
 *   • كلهم موقوفون ← نعم. • بينهم من يُحسب له (مسوق بغداد) ← لا، ويأخذه هو.
 *   • لا أحد ← نعم إن كانت الصيدلية في محافظة معروفة غير بغداد (لا يصير «بلا مندوب»).
 */
export function dropsProvinceTransit(matched, { provinceName = '' } = {}) {
  if (matched.length) return matched.every(r => r.noTransit);
  return !!provinceName && provinceName.trim() !== 'بغداد';
}

/**
 * @typedef {{repId:number, isLeader:boolean, areaNorms:Set<string>, itemIds:number[]|null, labels:string[]}} ProvinceMarketer
 */

/**
 * نقيّ. @param {ProvinceMarketer[]} marketers
 * @param {{areaNorm:string, itemId:number|null, info:string, pharmacy:string}} row info = «معلومات الزبون» مطبَّعة
 * @param {Map<string, Set<number>>} owners pharmacyKey → repIds من باع لها
 * @returns {{repId:number|null, how:'none'|'only'|'owner'|'unowned', candidates:number[]}}
 */
export function pickProvinceTransitOwner(marketers, row, owners) {
  const cands = row.areaNorm
    ? marketers.filter(m => m.areaNorms.has(row.areaNorm)
      && (!m.itemIds || m.itemIds.includes(row.itemId))
      && (!m.labels.length || m.labels.includes(row.info)))
    : [];
  const ids = cands.map(m => m.repId);
  if (!cands.length) return { repId: null, how: 'none', candidates: ids };
  const key = pharmacyKey(row.pharmacy);
  const ownerIds = key ? owners.get(key) : null;
  const owning = ownerIds ? cands.filter(m => ownerIds.has(m.repId)) : [];
  if (owning.length === 1) return { repId: owning[0].repId, how: 'owner', candidates: ids };
  // صاحبان أو أكثر: التيم ليدر يغطي مناطق مندوبيه، فالمسوق نفسه أولى إن تفرّد.
  if (owning.length > 1) {
    const reps = owning.filter(m => !m.isLeader);
    return reps.length === 1 ? { repId: reps[0].repId, how: 'owner', candidates: ids } : { repId: null, how: 'unowned', candidates: ids };
  }
  // لا صاحب معروف: مسوق واحد في المنطقة (التيم ليدر لا يزاحم مندوبه) يأخذه.
  const pool = cands.some(m => !m.isLeader) ? cands.filter(m => !m.isLeader) : cands;
  return pool.length === 1 ? { repId: pool[0].repId, how: 'only', candidates: ids } : { repId: null, how: 'unowned', candidates: ids };
}

// ── أصحاب الصيدليات ─────────────────────────────────────────────────────────
// من ملفات اللكوديشن كلها (ملف مبيعات المسوقين يُرفع إليها)، بلا قيد تاريخ: من خدم الصيدلية يوماً هو صاحبها. مخزَّن 5 دقائق ببصمة الصفوف.
const OWNERS_TTL_MS = 5 * 60_000;
let ownersCache = null; // { at, fp, key, promise }

/**
 * @param {{nameKeyToRep: Map<string, number>, normalizeName: (s:string)=>string}} p
 * @returns {Promise<Map<string, Set<number>>>}
 */
export async function loadPharmacyOwners({ nameKeyToRep, normalizeName, coreName = normalizeName }) {
  const condFiles = await prisma.uploadedFile.findMany({
    where: { mergeGroup: { endsWith: `|${CONDITION_VARIANT}` } }, select: { id: true },
  });
  const fileIds = condFiles.map(f => f.id);
  const agg = fileIds.length ? await prisma.sale.aggregate({ where: { uploadedFileId: { in: fileIds } }, _count: { _all: true }, _max: { id: true } }) : null;
  const key = [...nameKeyToRep].map(([k, v]) => `${k}:${v}`).sort().join('|');
  const fp = `${fileIds.join(',')}|${agg?._count._all ?? 0}|${agg?._max.id ?? 0}`;
  if (ownersCache && ownersCache.fp === fp && ownersCache.key === key && Date.now() - ownersCache.at < OWNERS_TTL_MS) return ownersCache.promise;

  const promise = (async () => {
    const owners = new Map();
    const own = (pharmacy, repId) => {
      const k = pharmacyKey(pharmacy);
      if (!k || repId == null) return;
      if (!owners.has(k)) owners.set(k, new Set());
      owners.get(k).add(repId);
    };
    if (fileIds.length) {
      const pairs = await prisma.sale.groupBy({
        by: ['representativeId', 'customerId'],
        // representativeId إلزامي في Sale: شرط { not: null } عليه يرفضه Prisma (أسقط province-map كله 12-03).
        where: { uploadedFileId: { in: fileIds }, isHidden: false, customerId: { not: null } },
      });
      const [reps, customers] = await Promise.all([
        prisma.medicalRepresentative.findMany({ where: { id: { in: [...new Set(pairs.map(p => p.representativeId))] } }, select: { id: true, name: true } }),
        prisma.customer.findMany({ where: { id: { in: [...new Set(pairs.map(p => p.customerId))] } }, select: { id: true, name: true } }),
      ]);
      // اسم الملف «سجاد احمد / مسوقين/ السماوة»: الكامل أولاً ثم نواته.
      const repOf = new Map(reps.map(r => [r.id, nameKeyToRep.get(normalizeName(r.name)) ?? nameKeyToRep.get(coreName(r.name))]));
      const custOf = new Map(customers.map(c => [c.id, c.name]));
      for (const p of pairs) own(custOf.get(p.customerId), repOf.get(p.representativeId));
    }
    return owners;
  })();
  ownersCache = { at: Date.now(), fp, key, promise };
  promise.catch(() => { if (ownersCache?.promise === promise) ownersCache = null; });
  return promise;
}
