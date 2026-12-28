// ════════════════════════════════════════════════════════════════════════════
// surveyAreaSync.js — أسماء مناطق «سيرفي المندوب» تتبع كتالوج المناطق (Area)
// ────────────────────────────────────────────────────────────────────────────
// السيرفي يخزّن اسم المنطقة نصّاً. فتسمية/دمج منطقة في صفحة المناطق كان يترك
// السجلات بالاسم القديم. هنا تُعاد كتابتها بالاسم الجديد مع قاعدة تصحيح
// (RepSurveyAreaRename) لما يُكتب لاحقاً بالاسم القديم — من هاتف لم يُحدَّث مثلاً.
// الاتجاه الآخر (من السيرفي إلى الكتالوج) في areaUnify.js.
// ════════════════════════════════════════════════════════════════════════════

import prisma from './prisma.js';
import { normalizeAreaName } from './itemResolver.js';
import { buildKnownAreaLookup, compoundAreaKeys, squashKey } from './areaResolver.js';

export const normAreaText = s => String(s ?? '').trim().replace(/\s+/g, ' ');

// Map<fromName, toName> — مؤقتة دقيقة واحدة (قد يعمل الخادم بأكثر من نسخة)
let renameCache = null;
let renameAt = 0;
export async function surveyAreaRenameMap() {
  if (!renameCache || Date.now() - renameAt > 60_000) {
    renameAt = Date.now();
    const rows = await prisma.repSurveyAreaRename.findMany({ select: { fromName: true, toName: true } });
    renameCache = new Map(rows.map(r => [r.fromName, r.toName]));
  }
  return renameCache;
}

export function invalidateSurveyRenameCache() { renameCache = null; }

/** الاسم بعد قاعدة التصحيح، أو null إن لم تنطبق قاعدة. */
export async function renamedSurveyArea(name) {
  const to = (await surveyAreaRenameMap()).get(name);
  if (!to) return null;
  // القاعدة لاسم لم يعد موجوداً. إن أُنشئت لاحقاً منطقة بهذا الاسم («شارع الاطباء»
  // القادسية، والقاعدة القديمة تشير إلى «الحلة - شارع الاطباء») فالاسم لها هي.
  const lookup = await buildKnownAreaLookup();
  const own = lookup(name), target = lookup(to);
  if (own && target && own.id !== target.id && !own.needsReview && normalizeAreaName(own.name) === normalizeAreaName(name)) {
    if (own.provinceId != null && target.provinceId != null && own.provinceId !== target.provinceId) return null;
    const [area, rule] = await Promise.all([
      prisma.area.findUnique({ where: { id: own.id }, select: { createdAt: true } }),
      prisma.repSurveyAreaRename.findUnique({ where: { fromName: name }, select: { createdAt: true } }),
    ]);
    if (area && rule && area.createdAt > rule.createdAt) return null;
  }
  return to;
}

/** منطقة جديدة بهذا الاسم: قواعد التصحيح القديمة عنه لم تعد تخصّه. */
export async function dropSurveyRulesFor(name) {
  const key = normalizeAreaName(name);
  const rules = await prisma.repSurveyAreaRename.findMany({ select: { id: true, fromName: true } });
  const ids = rules.filter(r => normalizeAreaName(r.fromName) === key).map(r => r.id);
  if (ids.length) await prisma.repSurveyAreaRename.deleteMany({ where: { id: { in: ids } } });
  renameCache = null;
}

export async function surveyAreaNames() {
  const rows = await prisma.repFieldSurveyEntry.findMany({ distinct: ['areaName'], select: { areaName: true } });
  return rows.map(r => r.areaName);
}

/** هل النص هو اسم هذه المنطقة نفسها (صريحاً أو «الرئيسية + الفرعية»)، لا اسماً دُمج فيها؟ */
export function isOwnAreaName(area, parentName, raw) {
  const key = normalizeAreaName(raw);
  return key === normalizeAreaName(area.name)
    || (!!parentName && compoundAreaKeys(parentName, area.name).includes(squashKey(key)));
}

async function areaWithParent(areaId) {
  return prisma.area.findUnique({ where: { id: areaId }, select: { id: true, name: true, parent: { select: { name: true } } } });
}

/** نصوص السيرفي المكتوبة باسم هذه المنطقة. تُقرأ قبل تغيير الاسم/الدمج. */
export async function surveyNamesOf(areaId) {
  const area = await areaWithParent(areaId);
  if (!area) return [];
  const own = (await surveyAreaNames()).filter(n => isOwnAreaName(area, area.parent?.name, n));
  if (!own.length) return [];
  const lookup = await buildKnownAreaLookup();
  return own.filter(n => lookup(n)?.id === areaId);
}

/**
 * النص الذي يُكتب في السيرفي لهذه المنطقة: اسمها، وإن كان الاسم وحده يشير لمنطقة
 * أخرى بنفس الاسم («شارع 60» في الدورة وفي الحلة) فمع اسم الرئيسية. null = لا نص يميّزها.
 */
export async function surveyLabelOf(areaId) {
  const area = await areaWithParent(areaId);
  if (!area) return null;
  const lookup = await buildKnownAreaLookup();
  return [area.name, area.parent && `${area.parent.name} - ${area.name}`]
    .find(label => label && lookup(label)?.id === areaId) ?? null;
}

/** يكتب `to` مكان كل هذه النصوص في كل السجلات، ويحفظ قاعدة لكل صيغة. @returns عدد السجلات */
export async function rewriteSurveyNames(rawNames, to, userId = null) {
  const raw = [...new Set(rawNames)].filter(n => n !== to);
  const forms = [...new Set(raw.map(normAreaText))].filter(f => f && f !== to);
  if (!raw.length) return 0;
  const [updated] = await prisma.$transaction([
    prisma.repFieldSurveyEntry.updateMany({ where: { areaName: { in: raw } }, data: { areaName: to } }),
    // سلسلة: قواعد كانت تشير إلى الصيغ القديمة تشير الآن للجديد
    prisma.repSurveyAreaRename.updateMany({ where: { toName: { in: forms } }, data: { toName: to } }),
    // منع الحلقة: لو كان الاسم الجديد نفسه مصحَّحاً سابقاً إلى غيره
    prisma.repSurveyAreaRename.deleteMany({ where: { fromName: to } }),
    ...forms.map(f => prisma.repSurveyAreaRename.upsert({
      where: { fromName: f },
      create: { fromName: f, toName: to, createdById: userId },
      update: { toName: to, createdById: userId },
    })),
  ]);
  renameCache = null;
  return updated.count;
}

/** بعد تسمية/دمج منطقة: نصوصها السابقة في السيرفي تصير اسم المنطقة الحالي. */
export async function pointSurveyNamesTo(rawNames, areaId, userId = null) {
  if (!rawNames.length) return 0;
  const label = await surveyLabelOf(areaId);
  return label ? rewriteSurveyNames(rawNames, label, userId) : 0;
}
