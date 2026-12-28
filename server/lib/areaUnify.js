// ════════════════════════════════════════════════════════════════════════════
// areaUnify.js — تعديل واحد على المنطقة يسري في التطبيق وسيرفي المندوب معاً
// ────────────────────────────────────────────────────────────────────────────
// تستعمله صفحة المناطق (السوبر أدمن) وسيرفي المندوب (حسابات المكتب):
//   renameArea — تغيير الاسم؛ الاسم القديم يبقى معروفاً للملفات القادمة (AreaAlias).
//   linkArea   — مكان اسمٍ وارد من السيرفي: داخل محافظة، أو داخل منطقة رئيسية،
//                أو هو نفسه منطقة موجودة (دمج).
// ════════════════════════════════════════════════════════════════════════════

import prisma from './prisma.js';
import { normalizeAreaName, normalizeArabic } from './itemResolver.js';
import { buildKnownAreaLookup, invalidateAreaSnapshot } from './areaResolver.js';
import { addSubAreas, idsWithChildren } from './areaHierarchy.js';
import { mergeAreaInto } from './mergeAreas.js';
import { syncUserAreaDerivedLinks, userIdsAssignedToProvinces, userIdsAssignedToSubProvinces } from './areaScope.js';
import { surveyNamesOf, surveyAreaNames, pointSurveyNamesTo, isOwnAreaName, normAreaText, dropSurveyRulesFor } from './surveyAreaSync.js';

function fail(message, status = 400) {
  const err = new Error(message);
  err.status = status;
  return err;
}

const ROW = { id: true, name: true, provinceId: true, subProvinceId: true, parentId: true, parent: { select: { name: true } }, _count: { select: { children: true } } };

/** صف المنطقة التي يحمل النصُّ اسمها هي (لا اسماً مدموجاً فيها)، أو null. */
export async function ownAreaRow(name, lookup) {
  const hit = (lookup ?? await buildKnownAreaLookup())(name);
  if (!hit) return null;
  const row = await prisma.area.findUnique({ where: { id: hit.id }, select: ROW });
  return row && isOwnAreaName(row, row.parent?.name, name) ? row : null;
}

/** أسماء ترد في الملفات تبقى تشير لهذه المنطقة — ما لم يكن الاسم لمنطقة قائمة. */
async function rememberNames(names, areaId) {
  const taken = new Set((await prisma.area.findMany({ select: { name: true } })).map(a => normalizeAreaName(a.name)));
  for (const fromName of names) {
    const fromKey = normalizeAreaName(fromName);
    if (!fromKey || taken.has(fromKey)) continue;
    await prisma.areaAlias.upsert({
      where: { fromKey },
      update: { fromName, areaId, confidence: 'confirmed' },
      create: { fromKey, fromName, areaId, confidence: 'confirmed' },
    });
  }
}

/** الحجب محفوظ بالاسم: من حجب المنطقة يبقى حاجباً لها باسمها الجديد. */
async function carryBlocksOnRename(oldName, name) {
  const key = normalizeArabic(oldName);
  if (key === normalizeArabic(name)) return;
  const [areas, repAreas] = await Promise.all([
    prisma.blockedArea.findMany({ select: { userId: true, name: true, enabled: true } }),
    prisma.blockedRepArea.findMany({ select: { userId: true, commercialRepName: true, areaName: true, enabled: true } }),
  ]);
  const a = areas.filter(b => normalizeArabic(b.name) === key).map(b => ({ ...b, name }));
  const r = repAreas.filter(b => normalizeArabic(b.areaName) === key).map(b => ({ ...b, areaName: name }));
  if (a.length) await prisma.blockedArea.createMany({ data: a, skipDuplicates: true });
  if (r.length) await prisma.blockedRepArea.createMany({ data: r, skipDuplicates: true });
}

/** @returns {Promise<number>} عدد سجلات السيرفي التي تغيّر اسم منطقتها */
export async function renameArea(areaId, newName, userId = null) {
  const name = normAreaText(newName);
  const area = await prisma.area.findUnique({ where: { id: areaId }, select: { ...ROW, children: { select: { id: true, name: true } } } });
  if (!area) throw fail('منطقة غير موجودة', 404);
  if (!name) throw fail('اسم المنطقة مطلوب');
  const surveyNames = await surveyNamesOf(areaId);
  await prisma.area.update({ where: { id: areaId }, data: { name } });
  await carryBlocksOnRename(area.name, name);
  if (normalizeAreaName(area.name) !== normalizeAreaName(name)) {
    await prisma.areaAlias.deleteMany({ where: { fromKey: normalizeAreaName(name) } });
    const withParent = (p, c) => [`${p} ${c}`, `${c} ${p}`];
    await rememberNames([area.name, ...(area.parent ? withParent(area.parent.name, area.name) : [])], areaId);
    for (const kid of area.children) await rememberNames(withParent(area.name, kid.name), kid.id);
  }
  invalidateAreaSnapshot();
  return pointSurveyNamesTo(surveyNames, areaId, userId);
}

export async function syncProvinceUsers(provinceIds, subProvinceIds) {
  const uids = new Set([
    ...await userIdsAssignedToProvinces(provinceIds.filter(Boolean)),
    ...await userIdsAssignedToSubProvinces(subProvinceIds.filter(Boolean)),
  ]);
  for (const uid of uids) {
    try { await syncUserAreaDerivedLinks(uid); } catch (e) { console.warn('[area-unify] sync:', e.message); }
  }
}

/**
 * يربط اسماً من السيرفي بمكانه في الكتالوج — واحد من ثلاثة:
 *   sameAsId: هو نفسه هذه المنطقة ⇒ دمج، والسجلات تأخذ اسمها.
 *   parentId: منطقة/شارع داخل هذه المنطقة الرئيسية (يرث محافظتها وقسمها).
 *   provinceId (+ subProvinceId): منطقة مستقلة داخل المحافظة.
 */
export async function linkArea({ name: rawName, sameAsId = null, parentId = null, provinceId = null, subProvinceId = null }, userId = null, { create = true } = {}) {
  const name = normAreaText(rawName);
  const key = normalizeAreaName(name);
  if (!key) throw fail('اسم المنطقة مطلوب');
  const own = await ownAreaRow(name);

  if (sameAsId) {
    const target = await prisma.area.findUnique({ where: { id: sameAsId }, select: ROW });
    if (!target) throw fail('المنطقة المختارة لم تعد موجودة — حدّث الصفحة', 404);
    if (own?.id === target.id) throw fail(`«${name}» مربوطة بـ«${target.name}» أصلاً`);
    if (own?.provinceId != null && target.provinceId != null && own.provinceId !== target.provinceId) {
      throw fail(`«${own.name}» و«${target.name}» في محافظتين مختلفتين — لا تُدمجان. صحّح محافظة إحداهما أولاً`);
    }
    const texts = (await surveyAreaNames()).filter(n => normalizeAreaName(n) === key);
    const written = await prisma.repFieldSurveyEntry.count({ where: { areaName: { in: texts } } });
    if (own) await mergeAreaInto(prisma, own.id, target.id);
    else { await rememberNames([name], target.id); invalidateAreaSnapshot(); }
    // الدمج أعاد كتابة أغلبها؛ هذا للاسم الذي لم يكن له صف، والعدد للعرض
    await pointSurveyNamesTo(texts, target.id, userId);
    const updated = written;
    return { areaId: target.id, name: target.name, merged: !!own, updated };
  }

  // create:false (سيرفي المندوب): المناطق تُنشأ من السوبر أدمن فقط (2026-12-25)
  if (!own && !create) throw fail(`«${name}» غير موجودة ضمن المناطق. اختر «نفس منطقة موجودة»، أو اطلب إضافتها من السوبر أدمن.`);

  if (parentId) {
    const parent = await prisma.area.findUnique({ where: { id: parentId }, select: ROW });
    if (!parent) throw fail('المنطقة الرئيسية غير موجودة', 404);
    if (parent.parentId) throw fail(`«${parent.name}» نفسها داخل «${parent.parent.name}» — اختر «${parent.parent.name}»`);
    if (own?.id === parent.id) throw fail('لا توضع المنطقة داخل نفسها');
    if (own?._count.children) throw fail(`«${own.name}» منطقة رئيسية وتحتها مناطق — فكّ مناطقها أولاً`);
    if (own && parent.provinceId != null && own.provinceId !== parent.provinceId) {
      // اختيار صريح من المستخدم: تنتقل إلى محافظة الرئيسية بدل الرفض
      await prisma.area.update({ where: { id: own.id }, data: { parentId: null, provinceId: parent.provinceId, subProvinceId: parent.subProvinceId, provinceConflict: null } });
      await syncProvinceUsers([own.provinceId], [own.subProvinceId]);
    }
    if (!own) await dropSurveyRulesFor(name);
    const stats = await addSubAreas(own ? { parentId, childIds: [own.id] } : { parentId, names: [name] });
    return { areaId: own?.id ?? (await ownAreaRow(name))?.id ?? null, name: own?.name ?? name, parent: parent.name, updated: 0, ...stats };
  }

  if (!provinceId) throw fail('اختر المحافظة');
  const province = await prisma.province.findUnique({ where: { id: provinceId }, select: { id: true, name: true } });
  if (!province) throw fail('المحافظة غير موجودة', 404);
  if (subProvinceId) {
    const sub = await prisma.subProvince.findUnique({ where: { id: subProvinceId }, select: { provinceId: true } });
    if (sub?.provinceId !== provinceId) throw fail('القسم لا يتبع هذه المحافظة');
  }
  const place = { provinceId, subProvinceId: subProvinceId || null, provinceConflict: null, needsReview: false };
  let areaId = own?.id;
  if (own) {
    // الرئيسية تنتقل ومعها فرعياتها
    await prisma.area.updateMany({ where: { id: { in: await idsWithChildren([own.id]) } }, data: place });
    if (own.parentId) await prisma.area.update({ where: { id: own.id }, data: { parentId: null } });
  } else {
    await prisma.areaAlias.deleteMany({ where: { fromKey: key } });
    await dropSurveyRulesFor(name);
    areaId = (await prisma.area.create({ data: { name, userId: null, ...place } })).id;
  }
  invalidateAreaSnapshot();
  await syncProvinceUsers([own?.provinceId, provinceId], [own?.subProvinceId, subProvinceId]);
  return { areaId, name: own?.name ?? name, province: province.name, updated: 0 };
}
