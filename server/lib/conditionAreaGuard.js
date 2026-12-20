// ════════════════════════════════════════════════════════════════════════════
// conditionAreaGuard.js — منطقة صف لكوديشن يُدخَل يدوياً أو بالتحليل الذكي (قاعدة المستخدم
// 2026-12-21): لا تُنشأ منطقة جديدة من هذا المسار أبداً.
//   • مندوب محافظة (أو صف يحمل محافظة غير بغداد): منطقة معتمدة من مناطق المحافظة إن طابقها
//     النص (pickProvinceArea)، وإلا اسم المحافظة نفسه (المندوب ينتمي لها).
//   • مندوب بغداد: تطابق مع مناطق بغداد المعتمدة أو الأسماء المدمجة معها (AreaAlias)؛ وإلا
//     يجب أن يختار المستخدم المنطقة من مناطق المندوب المعيّنة له (need_pick).
// يُستدعى من POST /api/sales/manual (يرفض قبل أي حفظ) ومن POST /api/sales/manual/area-check
// (الواجهة تعرض النتيجة وتطلب الاختيار).
// ════════════════════════════════════════════════════════════════════════════
import prisma from './prisma.js';
import { normalizeArabic, normalizeAreaName } from './itemResolver.js';
import { loadProvinceAreaIndex, pickProvinceArea } from './provinceAreaMatch.js';
import { provinceIdsByMember } from './provinceScope.js';
import { BAGHDAD_PROVINCE } from './pharmacyRep.js';

const nameKey = (s) => normalizeArabic(String(s ?? '')).toLowerCase().replace(/\s+/g, ' ').trim();

/** سياق واحد لكل طلب: فهرس المناطق + مندوبو مكتب المستخدم (محافظاتهم ومناطقهم المعيّنة). */
export async function loadConditionAreaContext(actorId) {
  const me = actorId ? await prisma.user.findUnique({ where: { id: actorId }, select: { officeId: true } }) : null;
  const [index, members, provinces, users] = await Promise.all([
    loadProvinceAreaIndex(),
    provinceIdsByMember(),
    prisma.province.findMany({ select: { id: true, name: true } }),
    prisma.user.findMany({
      where: { isActive: true, ...(me?.officeId ? { officeId: me.officeId } : {}) },
      select: { id: true, username: true, displayName: true },
    }),
  ]);
  const provName = new Map(provinces.map(p => [p.id, p.name]));
  const byName = new Map();
  for (const u of users) {
    for (const n of [u.displayName, u.username]) {
      const k = nameKey(n);
      if (!k) continue;
      if (!byName.has(k)) byName.set(k, []);
      if (!byName.get(k).includes(u.id)) byName.get(k).push(u.id);
    }
  }
  const areaCache = new Map();
  const assignedAreas = async (userId) => {
    if (!areaCache.has(userId)) {
      const rows = await prisma.userAreaAssignment.findMany({ where: { userId }, select: { area: { select: { name: true } } } });
      areaCache.set(userId, [...new Set(rows.map(r => r.area?.name?.trim()).filter(n => n && n !== 'غير محدد'))]
        .sort((a, b) => a.localeCompare(b, 'ar')));
    }
    return areaCache.get(userId);
  };
  const baghdad = index.areasOf(BAGHDAD_PROVINCE);
  return {
    index,
    baghdadAreas: baghdad?.areas ?? [],
    /** مستخدم واحد بهذا الاسم (تام، وإلا بادئة كلمات فريدة) أو null. */
    userOf(name) {
      const k = nameKey(name);
      if (!k) return null;
      const exact = byName.get(k);
      if (exact?.length === 1) return exact[0];
      if (exact?.length) return null;
      const hits = new Set();
      for (const [n, ids] of byName) if (n.startsWith(k + ' ') || k.startsWith(n + ' ')) ids.forEach(i => hits.add(i));
      return hits.size === 1 ? [...hits][0] : null;
    },
    provincesOf(userId) {
      return [...(members.get(userId) ?? [])].map(id => provName.get(id)).filter(Boolean);
    },
    assignedAreas,
  };
}

/**
 * منطقة صف واحد. row: { area, province?, scientificRep?, repName? }.
 * @returns {Promise<{ status: 'ok'|'province'|'need_pick', area: string|null, province: string|null, options?: string[] }>}
 */
export async function resolveConditionRowArea(row, ctx) {
  const text = String(row.area ?? '').trim();
  const userId = ctx.userOf(row.scientificRep) ?? ctx.userOf(row.repName);

  // المحافظة: محافظة الصف، وإلا محافظة المندوب (عضو فرق المحافظات/مسوق)، وإلا نص المنطقة نفسه
  // إن كان اسم محافظة غير بغداد.
  let prov = null;
  const rowProv = String(row.province ?? '').trim();
  if (rowProv) prov = ctx.index.areasOf(rowProv);
  if (!prov && userId) {
    const ps = ctx.provincesOf(userId);
    // مندوب في أكثر من محافظة: المحافظة التي تطابق نصُّ المنطقة إحدى مناطقها، وإلا الأولى.
    const ctxs = ps.map(p => ctx.index.areasOf(p)).filter(Boolean);
    prov = ctxs.find(c => pickProvinceArea(text, c.areas)) ?? ctxs[0] ?? null;
  }
  if (!prov && text) {
    const asProv = ctx.index.areasOf(text);
    if (asProv && asProv.province !== BAGHDAD_PROVINCE) prov = asProv;
  }
  if (prov && prov.province !== BAGHDAD_PROVINCE) {
    const hit = pickProvinceArea(text, prov.areas);
    return hit
      ? { status: 'ok', area: hit.name, province: prov.province }
      : { status: 'province', area: prov.province, province: prov.province };
  }

  // بغداد: مناطقها المعتمدة + الأسماء المدمجة، ثم المناطق المعيّنة للمندوب.
  const assigned = userId ? await ctx.assignedAreas(userId) : [];
  const hit = pickProvinceArea(text, ctx.baghdadAreas)
    ?? pickProvinceArea(text, assigned.map(n => ({ name: n, keys: [normalizeAreaName(n)].filter(Boolean) })));
  if (hit) return { status: 'ok', area: hit.name, province: BAGHDAD_PROVINCE };
  const options = assigned.length ? assigned : ctx.baghdadAreas.map(a => a.name).sort((a, b) => a.localeCompare(b, 'ar'));
  return { status: 'need_pick', area: null, province: BAGHDAD_PROVINCE, options };
}

/** كل الصفوف. صف القناة 'province' (ملف المسوقين) طُبّقت عليه القاعدة سابقاً، واستيراد
 *  قالب الإكسل الجماعي ليس إدخالاً يدوياً — كلاهما يُترك. */
export async function resolveConditionAreas(rows, actorId) {
  const ctx = await loadConditionAreaContext(actorId);
  const out = [];
  for (const r of rows) {
    if (r?.channel === 'province' || r?.source === 'warehouse-gap-template') { out.push({ status: 'ok', area: r.area ?? null, province: r.province ?? null, skipped: true }); continue; }
    out.push(await resolveConditionRowArea(r || {}, ctx));
  }
  return out;
}
