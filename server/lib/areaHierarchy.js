// ════════════════════════════════════════════════════════════════════════════
// areaHierarchy.js — منطقة رئيسية وداخلها مناطق فرعية/شوارع (Area.parentId)
// ────────────────────────────────────────────────────────────────────────────
// «الدورة» تضم الطعمة والمهدية وشارع 60…، و«مدينة الصدر» تضم الداخل والأورفلي…
// السجل قد يُكتب بالاسم الرئيسي وحده أو بالاسم الفرعي، وكلاهما صحيح. مستوى واحد
// فقط: الفرعية لا تكون رئيسية لغيرها.
//
// قاعدة التعيين: من عُيّنت له الرئيسية فله كل فرعياتها، الحالية وما يُضاف لاحقاً.
// ومن يُراد له قسم منها تُعيَّن له الفرعيات وحدها بلا الرئيسية.
// التوسيع يحدث وقت الاستعلام (withChildAreas في areaScope.js) ويُكتب أيضاً كصفوف
// صريحة (materializeChildAreas) لأن مواضع كثيرة تقرأ جداول التعيين مباشرة.
// ════════════════════════════════════════════════════════════════════════════

import prisma from './prisma.js';
import { normalizeAreaName } from './itemResolver.js';
import { areaLevel } from './areaLevels.js';
import { similarity } from './fuzzyMatch.js';
import { buildKnownAreaLookup, invalidateAreaSnapshot, squashKey, compoundAreaKeys } from './areaResolver.js';
import { syncUserAreaDerivedLinks, userIdsAssignedToProvinces, userIdsAssignedToSubProvinces } from './areaScope.js';
import { AREA_HIERARCHY_SEEDS } from './data/areaHierarchySeeds.js';
import { provinceNameKeys } from './provinceNameCollision.js';

const HIER_SELECT = { id: true, name: true, parentId: true, provinceId: true, subProvinceId: true };

function fail(message, status = 400) {
  const err = new Error(message);
  err.status = status;
  return err;
}

/**
 * يكتب فرعيات هذه المناطق لكل من عُيّنت له الرئيسية (مستخدمون + مندوبون علميون).
 * إضافة فقط — لا يحذف تعييناً أبداً. @returns عدد المستخدمين المعيَّنة لهم الرئيسية.
 */
export async function materializeChildAreas(parentIds) {
  const ids = [...new Set(parentIds)].filter(Boolean);
  if (!ids.length) return 0;
  const kids = await prisma.area.findMany({ where: { parentId: { in: ids } }, select: { id: true, parentId: true } });
  const [users, reps] = await Promise.all([
    prisma.userAreaAssignment.findMany({ where: { areaId: { in: ids } }, select: { userId: true, areaId: true } }),
    prisma.scientificRepArea.findMany({ where: { areaId: { in: ids } }, select: { scientificRepId: true, areaId: true } }),
  ]);
  if (kids.length) {
    const kidsOf = pid => kids.filter(k => k.parentId === pid);
    const userRows = users.flatMap(u => kidsOf(u.areaId).map(k => ({ userId: u.userId, areaId: k.id })));
    const repRows = reps.flatMap(r => kidsOf(r.areaId).map(k => ({ scientificRepId: r.scientificRepId, areaId: k.id })));
    if (userRows.length) await prisma.userAreaAssignment.createMany({ data: userRows, skipDuplicates: true });
    if (repRows.length) await prisma.scientificRepArea.createMany({ data: repRows, skipDuplicates: true });
  }
  return new Set(users.map(u => u.userId)).size;
}

/**
 * يضع مناطق تحت منطقة رئيسية: صفوف موجودة (childIds) و/أو أسماء (names) تُنشأ إن
 * لم تكن في الكتالوج. الفرعية ترث محافظة الرئيسية وقسمها.
 */
export async function addSubAreas({ parentId, childIds = [], names = [] }) {
  const parent = await prisma.area.findUnique({ where: { id: parentId }, select: HIER_SELECT });
  if (!parent) throw fail('المنطقة الرئيسية غير موجودة', 404);
  if (parent.parentId) throw fail(`«${parent.name}» منطقة فرعية أصلاً — لا يمكن وضع مناطق تحتها`);

  const all = await prisma.area.findMany({ select: { ...HIER_SELECT, _count: { select: { children: true } } }, orderBy: { id: 'asc' } });
  const byId = new Map(all.map(a => [a.id, a]));
  const targets = new Map();
  const toCreate = new Map(); // المفتاح المطبَّع -> الاسم

  for (const id of childIds) {
    const a = byId.get(id);
    if (!a) throw fail('بعض المناطق المحددة لم تعد موجودة — حدّث الصفحة', 404);
    targets.set(a.id, a);
  }
  for (const raw of names) {
    const name = String(raw ?? '').trim().replace(/\s+/g, ' ').slice(0, 200);
    const key = normalizeAreaName(name);
    if (!key) continue;
    const same = all.filter(a => normalizeAreaName(a.name) === key);
    const hit = same.find(a => a.parentId === parent.id)
      ?? same.find(a => a.provinceId === parent.provinceId)
      ?? same.find(a => a.provinceId == null)
      ?? same[0];
    if (hit) targets.set(hit.id, hit); else toCreate.set(key, name);
  }

  // كل الفحوص قبل أي كتابة
  for (const a of targets.values()) {
    if (a.id === parent.id) throw fail(`«${a.name}» هي المنطقة الرئيسية نفسها`);
    if (a._count.children > 0) throw fail(`«${a.name}» منطقة رئيسية وتحتها مناطق — فكّ مناطقها أولاً`);
    if (a.provinceId != null && parent.provinceId != null && a.provinceId !== parent.provinceId) {
      throw fail(`«${a.name}» مسجَّلة في محافظة أخرى غير محافظة «${parent.name}» — انقلها أولاً، أو أضِفها باسم «${parent.name} ${a.name}»`);
    }
  }

  const inherited = {
    parentId: parent.id,
    needsReview: false,
    ...(parent.provinceId != null ? { provinceId: parent.provinceId, subProvinceId: parent.subProvinceId, provinceConflict: null } : {}),
  };
  await prisma.$transaction([
    ...(targets.size ? [prisma.area.updateMany({ where: { id: { in: [...targets.keys()] } }, data: inherited })] : []),
    ...[...toCreate.values()].map(name => prisma.area.create({ data: { name, userId: null, ...inherited } })),
    // اسم دُمج سابقاً في منطقة أخرى (الطعمة ← الدورة) صار منطقة قائمة بذاتها
    ...(toCreate.size ? [prisma.areaAlias.deleteMany({ where: { fromKey: { in: [...toCreate.keys()] } } })] : []),
  ]);
  // تهجئات أخرى للفرعية كانت مدموجة في الرئيسية («الدورة شارع ٦٠» ← «شارع 60») تتبعها
  const [kids, merged] = await Promise.all([
    prisma.area.findMany({ where: { parentId: parent.id }, select: { id: true, name: true } }),
    prisma.areaAlias.findMany({ where: { areaId: parent.id }, select: { id: true, fromKey: true } }),
  ]);
  const kidByKey = new Map(kids.flatMap(k => [squashKey(normalizeAreaName(k.name)), ...compoundAreaKeys(parent.name, k.name)].map(key => [key, k.id])));
  for (const al of merged) {
    const kidId = kidByKey.get(squashKey(al.fromKey));
    if (kidId) await prisma.areaAlias.update({ where: { id: al.id }, data: { areaId: kidId } });
  }
  invalidateAreaSnapshot();

  const affectedUsers = await materializeChildAreas([parent.id]);
  // من عُيّنت له المحافظة/القسم كاملاً: رابطه المشتق لقطة تحتاج الصفوف الجديدة
  if (parent.provinceId != null) {
    const uids = new Set([
      ...await userIdsAssignedToProvinces([parent.provinceId]),
      ...(parent.subProvinceId != null ? await userIdsAssignedToSubProvinces([parent.subProvinceId]) : []),
    ]);
    for (const uid of uids) {
      try { await syncUserAreaDerivedLinks(uid); } catch (e) { console.warn('[area-hierarchy] sync:', e.message); }
    }
  }
  return { linked: targets.size, created: toCreate.size, affectedUsers };
}

/** فكّ مناطق فرعية: تعود مستقلة، ومن كانت عنده تبقى عنده. */
export async function detachSubAreas(childIds) {
  const r = await prisma.area.updateMany({ where: { id: { in: childIds }, parentId: { not: null } }, data: { parentId: null } });
  invalidateAreaSnapshot();
  return r.count;
}

/** ids + فرعياتها — نقل الرئيسية إلى محافظة/قسم ينقل فرعياتها معها. */
export async function idsWithChildren(ids) {
  const kids = await prisma.area.findMany({ where: { parentId: { in: ids } }, select: { id: true } });
  return [...new Set([...ids, ...kids.map(k => k.id)])];
}

/** بعد نقل مناطق: فرعية صارت في محافظة/قسم غير رئيسيتها لم تعد تابعة لها. */
export async function detachMismatched(ids) {
  const rows = await prisma.area.findMany({
    where: { id: { in: ids }, parentId: { not: null } },
    select: { id: true, provinceId: true, subProvinceId: true, parent: { select: { provinceId: true, subProvinceId: true } } },
  });
  const off = rows.filter(r => r.provinceId !== r.parent.provinceId || r.subProvinceId !== r.parent.subProvinceId).map(r => r.id);
  return off.length ? detachSubAreas(off) : 0;
}

// كلمات عامة لا تصلح وحدها اسماً لمنطقة رئيسية
const GENERIC = new Set(['حي', 'شارع', 'سوق', 'مدينه', 'منطقه', 'قضاء', 'ناحيه', 'محله', 'مركز', 'ساحه', 'قطاع', 'مجمع', 'طريق', 'جسر', 'معسكر']);

/**
 * اقتراحات (حساب صِرف): منطقة يبدأ/ينتهي اسمها باسم منطقة أخرى في نفس المحافظة
 * («الدورة الطعمة»)، والقوائم المعروفة، وأسماء سبق دمجها داخل الرئيسية.
 * sure=true يظهر مؤشَّراً في الواجهة؛ الاسم المدموج غير المعروف يُترك لاختيار المراجع.
 */
// «الدوره - البو عيثه» ← «البو عيثه»: يزيل اسم الرئيسية من طرفي الاسم المدموج
function stripParent(rawName, parentKey) {
  const n = parentKey.split(' ').length;
  let words = String(rawName).split(/[\s\-–—،,/]+/).filter(Boolean);
  const keyOf = w => normalizeAreaName(w.join(' '));
  if (words.length > n && keyOf(words.slice(0, n)) === parentKey) words = words.slice(n);
  if (words.length > n && keyOf(words.slice(-n)) === parentKey) words = words.slice(0, -n);
  return words.join(' ');
}
const tooLong = name => name.length > 25 || /\d{4}|مقابل|سابقا|عياد[هة]/.test(name);

export function suggestHierarchy({ areas, aliases = [], provinceKeys = new Set(), seeds = AREA_HIERARCHY_SEEDS }) {
  const rows = areas.map(a => ({ ...a, key: normalizeAreaName(a.name) })).filter(a => a.key);
  const hasKids = new Set(rows.filter(a => a.parentId).map(a => a.parentId));
  const sameProvince = (a, b) => a.provinceId == null || b.provinceId == null || a.provinceId === b.provinceId;
  const out = new Map();
  const taken = new Set();
  const add = (parent, child) => {
    const k = `${normalizeAreaName(child.name)}`;
    if (child.id != null && taken.has(child.id)) return;
    if (!out.has(parent.id)) out.set(parent.id, { parentId: parent.id, parentName: parent.name, provinceId: parent.provinceId, children: [] });
    const list = out.get(parent.id).children;
    if (list.some(c => normalizeAreaName(c.name) === k || (child.id == null && squashKey(normalizeAreaName(c.name)) === squashKey(k)))) return;
    if (child.id != null) taken.add(child.id);
    list.push(child);
  };
  const free = a => !a.parentId && !hasKids.has(a.id);

  // القوائم المعروفة أولاً
  const seedOf = new Map(); // الرئيسية -> مفاتيح فرعياتها المعروفة
  for (const seed of seeds) {
    const parent = seed.parents.map(p => rows.find(a => !a.parentId && a.key === normalizeAreaName(p))).find(Boolean);
    if (!parent) continue;
    seedOf.set(parent.id, new Set(seed.children.map(n => squashKey(normalizeAreaName(n)))));
    for (const name of seed.children) {
      const hit = rows.find(a => a.key === normalizeAreaName(name) && sameProvince(a, parent));
      if (hit && free(hit) && hit.id !== parent.id) add(parent, { id: hit.id, name: hit.name, source: 'known', sure: true });
    }
  }
  // اسم مركّب: «الدورة الطعمة» / «شارع 60 الدورة» — الأطول أولاً
  const candidates = rows
    .filter(p => !p.parentId && p.key.length >= 4 && !GENERIC.has(p.key) && !provinceKeys.has(p.key))
    .sort((a, b) => b.key.length - a.key.length);
  for (const child of rows) {
    if (!free(child)) continue;
    const parent = candidates.find(p => p.id !== child.id && sameProvince(p, child)
      && (child.key.startsWith(`${p.key} `) || child.key.endsWith(` ${p.key}`)));
    if (parent) add(parent, { id: child.id, name: child.name, source: 'name', sure: true });
  }
  // اسم دُمج سابقاً في منطقة رئيسية وهو مكان مختلف لا تهجئة أخرى لها
  const known = new Set(rows.map(a => a.key));
  const knownSquashed = new Set(rows.map(a => squashKey(a.key)));
  const compound = al => al.key !== al.fromKey;
  const merged = aliases.map(al => {
    const parent = rows.find(a => a.id === al.areaId);
    if (!parent || parent.parentId || known.has(al.fromKey)) return null;
    // رئيسية معروفة دُمجت فرعياتها كلها (الدورة) لا صف فرعياً لها، ومع ذلك تُقترح
    if (!out.has(parent.id) && !hasKids.has(parent.id) && !seedOf.has(parent.id)) return null;
    const name = stripParent(al.fromName, parent.key);
    return { ...al, parent, name, key: normalizeAreaName(name) };
  }).filter(Boolean)
    // الاسم كما يرد وحده في الملفات قبل المستخرَج من اسم مركّب
    .sort((a, b) => Number(compound(a)) - Number(compound(b)));
  for (const al of merged) {
    const { parent, name, key } = al, squashed = squashKey(key);
    if (!/[\u0621-\u064A]/.test(name) || tooLong(name) || knownSquashed.has(squashed)) continue; // كتابة لاتينية للرئيسية، أو وصف لا اسم
    if (key.includes(parent.key) || similarity(key, parent.key) >= 0.6) continue;
    const sure = seedOf.get(parent.id)?.has(squashed) ?? false;
    if (!sure && [...seedOf].some(([id, keys]) => id !== parent.id && keys.has(squashed))) continue; // «الطعمة» تخص الدورة
    add(parent, { id: null, name, source: 'merged', sure });
  }
  // رئيسية مقترحة هي نفسها فرعية مقترحة لغيرها ⇒ مستوى واحد فقط
  return [...out.values()].filter(s => !taken.has(s.parentId)).sort((a, b) => b.children.length - a.children.length);
}

export async function loadHierarchySuggestions() {
  const [areas, aliases, provinces] = await Promise.all([
    prisma.area.findMany({ select: HIER_SELECT, orderBy: { id: 'asc' } }),
    prisma.areaAlias.findMany({ select: { fromKey: true, fromName: true, areaId: true } }),
    prisma.province.findMany(),
  ]);
  const provinceKeys = new Set(provinces.flatMap(p => [...provinceNameKeys(p)]));
  return suggestHierarchy({ areas, aliases, provinceKeys });
}

/**
 * مكان كل اسم مكتوب في السيرفي داخل كتالوج المناطق. اسم سبق دمجه في منطقة رئيسية
 * يُعدّ من فرعياتها. الاسم غير المعروف لا يرد في الناتج.
 * @returns {Promise<Record<string,{id:number,name:string,province:string|null,subProvince:string|null,parent:string|null,parentId:number|null}>>}
 */
export async function areaLinksFor(rawNames) {
  const names = [...new Set(rawNames)];
  const out = {};
  if (!names.length) return out;
  const [lookup, rows] = await Promise.all([
    buildKnownAreaLookup(),
    prisma.area.findMany({
      select: { id: true, name: true, parentId: true, adminLevel: true, province: { select: { name: true } }, subProvince: { select: { name: true } }, _count: { select: { children: true } } },
    }),
  ]);
  const byId = new Map(rows.map(a => [a.id, a]));
  for (const raw of names) {
    const area = byId.get(lookup(raw)?.id);
    if (!area) continue;
    const parent = byId.get(area.parentId)
      ?? (area._count.children > 0 && normalizeAreaName(raw) !== normalizeAreaName(area.name) ? area : null);
    out[raw] = { id: area.id, name: area.name, province: area.province?.name ?? null, subProvince: area.subProvince?.name ?? null, level: areaLevel(area.name, area.province?.name, area.adminLevel), parent: parent?.name ?? null, parentId: parent?.id ?? null };
  }
  return out;
}

/** اسم خام → اسم منطقته الرئيسية، لما له رئيسية فقط. @returns {Promise<Record<string,string>>} */
export async function parentNamesFor(rawNames) {
  return Object.fromEntries(Object.entries(await areaLinksFor(rawNames)).filter(([, l]) => l.parent).map(([raw, l]) => [raw, l.parent]));
}
