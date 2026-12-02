// ════════════════════════════════════════════════════════════════════════════
// provinceMarketerTransit.js — لمن يُحسب ترانزيت «فارمسي» بين مسوقي المحافظة.
//
// قاعدة المستخدم (2026-12-03): مبيع مسوق المحافظة = ملف مبيعات المسوقين (ملف اللكوديشن
// المرفوع) + اللكوديشن المُدخل في التطبيق + ترانزيت المكتب لصيدلية بعينها («معلومات
// الزبون» فارمسي / فارمسي لاين). مبيع المكتب المباشر للمحافظة لا يُحسب له.
//
// الترانزيت يُعرف بمنطقة الصيدلية، ومسوقو المحافظة الواحدة يحملون غالباً مناطقها كلها،
// فكان يُنسب لكلٍّ منهم كاملاً (المثنى 11/2026: ثلاثة مسوقين × 1,157,066). الآن:
//   • مرشّح واحد (منطقة ∩ ايتم ∩ تسميات) ← له.
//   • أكثر من مرشّح ← صاحب الصيدلية: من باع لها في ملف المسوقين أو في لكوديشن التطبيق.
//   • صاحبها غير معروف (لا أحد أو أكثر من واحد) ← لا يُنسب لمسوق؛ يدخل مجموع المحافظة فقط.
// ════════════════════════════════════════════════════════════════════════════

import prisma from './prisma.js';
import { pharmacyKey } from './pharmacyKey.js';
import { CONDITION_VARIANT } from './saleFingerprint.js';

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
// من ملفات اللكوديشن كلها (ملف مبيعات المسوقين يُرفع إليها) واللكوديشن المؤكد في
// التطبيق، بلا قيد تاريخ: من خدم الصيدلية يوماً هو صاحبها. مخزَّن 5 دقائق ببصمة الصفوف.
const OWNERS_TTL_MS = 5 * 60_000;
let ownersCache = null; // { at, fp, key, promise }

/**
 * @param {{nameKeyToRep: Map<string, number>, userToRep: Map<number, number>, normalizeName: (s:string)=>string}} p
 * @returns {Promise<Map<string, Set<number>>>}
 */
export async function loadPharmacyOwners({ nameKeyToRep, userToRep, normalizeName, coreName = normalizeName }) {
  const condFiles = await prisma.uploadedFile.findMany({
    where: { mergeGroup: { endsWith: `|${CONDITION_VARIANT}` } }, select: { id: true },
  });
  const fileIds = condFiles.map(f => f.id);
  const userIds = [...userToRep.keys()];
  const [agg, repAgg] = await Promise.all([
    fileIds.length ? prisma.sale.aggregate({ where: { uploadedFileId: { in: fileIds } }, _count: { _all: true }, _max: { id: true } }) : null,
    userIds.length ? prisma.repSale.aggregate({ where: { createdById: { in: userIds }, status: 'confirmed' }, _count: { _all: true }, _max: { id: true } }) : null,
  ]);
  const key = [...nameKeyToRep].map(([k, v]) => `${k}:${v}`).sort().join('|');
  const fp = `${fileIds.join(',')}|${agg?._count._all ?? 0}|${agg?._max.id ?? 0}|${repAgg?._count._all ?? 0}|${repAgg?._max.id ?? 0}`;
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
    if (userIds.length) {
      const sales = await prisma.repSale.groupBy({
        by: ['createdById', 'pharmacyName'],
        where: { createdById: { in: userIds }, status: 'confirmed' },
      });
      for (const s of sales) own(s.pharmacyName, userToRep.get(s.createdById));
    }
    return owners;
  })();
  ownersCache = { at: Date.now(), fp, key, promise };
  promise.catch(() => { if (ownersCache?.promise === promise) ownersCache = null; });
  return promise;
}
