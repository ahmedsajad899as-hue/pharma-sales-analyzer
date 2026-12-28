import { normalizeAreaName, normalizeArabic } from './itemResolver.js';
import { invalidateAreaSnapshot } from './areaResolver.js';
import { materializeChildAreas } from './areaHierarchy.js';
import { provinceNameKeys } from './provinceNameCollision.js';
import { surveyNamesOf, pointSurveyNamesTo, invalidateSurveyRenameCache } from './surveyAreaSync.js';
import { bumpDataVersion } from './dataVersion.js';

/**
 * Area-merge utilities.
 *
 * Merging two Area rows means: pick one as the "canonical" survivor, reroute
 * EVERY foreign-key reference (sales, doctors, pharmacies, assignments, plans,
 * per-file area overrides) from the duplicate onto the canonical, then delete
 * the duplicate. No sales/visit data is ever lost — it is re-pointed.
 *
 * Used by:
 *  - /api/sa/areas/reset-from-survey   (full survey-driven reset)
 *  - /api/sa/areas/merge-duplicates    (deterministic: same name after Arabic normalisation)
 *  - /api/sa/areas/merge               (manual pair confirmed from a fuzzy suggestion)
 *  - /api/sa/areas/review-queue/:id/link (queue: "بانتظار المراجعة" منطقة رُبطت بموجودة)
 *
 * كل مسار من هذه يُسجّل اسم المنطقة الممتصّة في AreaAlias قبل حذفها (راجع
 * أسفله) — بدون هذا، نفس الاسم المختلف قليلاً (يتكرر غالباً من نفس الملف/
 * المندوب) كان يُنشئ منطقة مكررة جديدة في كل استيراد لاحق فيحتاج دمجاً يدوياً
 * مراراً؛ الآن يُتذكَّر القرار للأبد ويُربط تلقائياً من أول مرة (areaResolver.js).
 */

// جداول تحمل areaId مباشرةً: تُنقل بالمعرّفات كي يُعرف ما يُعاد عند التراجع
const DIRECT = ['sale', 'doctor', 'pharmacyVisit', 'pharmacy', 'dailyPlanEntry', 'invoiceSheet'];
// جداول الربط (معرّف × منطقة)
export const JOINS = [
  ['userAreaAssignment', 'userId'],
  ['scientificRepArea', 'scientificRepId'],
  ['representativeArea', 'representativeId'],
  ['repSurveyExtraArea', 'userId'],
  ['planArea', 'planId'],
];
export const JOIN_OWNERS = { userAreaAssignment: 'user', scientificRepArea: 'scientificRepresentative', representativeArea: 'medicalRepresentative', repSurveyExtraArea: 'user', planArea: 'monthlyPlan' };
const CHUNK = 10_000; // حدّ معاملات الاستعلام في Postgres
export const TX = { maxWait: 20_000, timeout: 180_000 };

const chunks = (list) => Array.from({ length: Math.ceil(list.length / CHUNK) }, (_, i) => list.slice(i * CHUNK, (i + 1) * CHUNK));

function fail(message, status = 400, extra = {}) {
  return Object.assign(new Error(message), { status, ...extra });
}

/**
 * الحجب محفوظ باسم المنطقة، فالدمج يغيّره بصمت: منطقة محجوبة تُدمج في غير محجوبة فتعود
 * مبيعاتها للظهور، أو العكس فتختفي. تُرجع ما يجب نسخه كي تصير الاثنتان بنفس الحجب.
 */
async function blockDifferences(db, oldName, newName) {
  const a = normalizeArabic(oldName), b = normalizeArabic(newName);
  if (a === b) return { fromOld: [], fromNew: [] };
  const [areas, repAreas] = await Promise.all([
    db.blockedArea.findMany({ where: { enabled: true }, select: { userId: true, name: true } }),
    db.blockedRepArea.findMany({ where: { enabled: true }, select: { userId: true, areaName: true, commercialRepName: true } }),
  ]);
  const rows = [
    ...areas.map(r => ({ userId: r.userId, key: normalizeArabic(r.name), rep: null })),
    ...repAreas.map(r => ({ userId: r.userId, key: normalizeArabic(r.areaName), rep: r.commercialRepName })),
  ];
  const id = r => `${r.userId}|${r.rep == null ? '' : normalizeArabic(r.rep)}`;
  const onOld = new Map(rows.filter(r => r.key === a).map(r => [id(r), r]));
  const onNew = new Map(rows.filter(r => r.key === b).map(r => [id(r), r]));
  return {
    fromOld: [...onOld].filter(([k]) => !onNew.has(k)).map(([, r]) => r),
    fromNew: [...onNew].filter(([k]) => !onOld.has(k)).map(([, r]) => r),
  };
}

async function describeBlocks(db, rows) {
  const users = await db.user.findMany({ where: { id: { in: [...new Set(rows.map(r => r.userId))] } }, select: { username: true, displayName: true } });
  return users.map(u => u.displayName || u.username).join('، ');
}

/** أزواج تعيين الحسابات والمندوبين لهذه المناطق — تُقارن قبل الدمج وبعده. */
async function assignmentPairs(db, areaIds) {
  const out = {};
  for (const [model, key] of JOINS.slice(0, 2)) {
    const rows = await db[model].findMany({ where: { areaId: { in: areaIds } }, select: { [key]: true, areaId: true } });
    out[model] = rows.map(r => `${r[key]}:${r.areaId}`);
  }
  return out;
}

/**
 * Reroute all references from `oldId` to `canonicalId`, then delete the duplicate
 * area. كله داخل معاملة واحدة، ومعه سجل (AreaMergeLog) يتيح التراجع.
 *
 * @param {import('@prisma/client').PrismaClient} prisma
 * @param {number} oldId       – the duplicate area to absorb (will be deleted)
 * @param {number} canonicalId – the surviving area
 * @param {{ skipAlias?: boolean, actor?: string|null, onBlock?: 'stop'|'carry'|'ignore' }} opts
 *   onBlock: حجب على إحداهما فقط ⇒ stop خطأ 409 (blocked:true) قبل أي تغيير،
 *   carry يُحجب الباقي أيضاً عند من حجب الممتصّة، ignore كما كان.
 * @returns {Promise<{ logId: number }|undefined>}
 */
export async function mergeAreaInto(prisma, oldId, canonicalId, { skipAlias = false, actor = null, onBlock = 'stop' } = {}) {
  if (oldId === canonicalId) return;

  const surveyNames = skipAlias ? [] : await surveyNamesOf(oldId);
  const surveyBefore = surveyNames.length ? {
    entries: await prisma.repFieldSurveyEntry.findMany({ where: { areaName: { in: surveyNames } }, select: { id: true, areaName: true } }),
    rules: await prisma.repSurveyAreaRename.findMany({ select: { fromName: true, toName: true } }),
  } : null;

  const done = await prisma.$transaction(async (tx) => {
    // Area كتالوج مشترك الآن (مثل الايتمات/الشركات) — دمج صفين بنفس الاسم لحسابين
    // مختلفين آمن: كل حساب كان معتمداً على النسخة الممتصّة يُربط بالباقية.
    const [old, canonical] = await Promise.all([
      tx.area.findUnique({ where: { id: oldId } }),
      tx.area.findUnique({ where: { id: canonicalId }, include: { _count: { select: { children: true } } } }),
    ]);
    if (!old || !canonical) throw fail('منطقة غير موجودة', 404);

    const blocks = onBlock === 'ignore' ? { fromOld: [], fromNew: [] } : await blockDifferences(tx, old.name, canonical.name);
    if (onBlock === 'stop' && (blocks.fromOld.length || blocks.fromNew.length)) {
      const parts = [];
      if (blocks.fromOld.length) parts.push(`«${old.name}» محجوبة عند: ${await describeBlocks(tx, blocks.fromOld)} — بعد الدمج تصير «${canonical.name}» كلها محجوبة عندهم`);
      if (blocks.fromNew.length) parts.push(`«${canonical.name}» محجوبة عند: ${await describeBlocks(tx, blocks.fromNew)} — بعد الدمج تختفي مبيعات «${old.name}» عندهم أيضاً`);
      throw fail(parts.join('. '), 409, { blocked: true });
    }

    // أسماء ملفات مبيعات تنتظر الربط ومبيعاتها محفوظة مؤقتاً على الممتصّة (saleAreaLink.js)
    const holds = (await tx.pendingSaleArea.findMany({ where: { holdAreaId: oldId }, select: { id: true } })).map(p => p.id);
    if (holds.length) await tx.pendingSaleArea.updateMany({ where: { id: { in: holds } }, data: { holdAreaId: canonicalId } });
    const snap = { old, holds, moved: {}, joins: {}, shares: [], children: [], canonical: { parentId: canonical.parentId, provinceId: canonical.provinceId }, aliases: {}, blocks: [] };
    const counts = {};

    // المناطق الرئيسية/الفرعية: فرعيات الممتصّة تنتقل للباقية (أو لرئيسيتها — مستوى
    // واحد فقط)، والباقية المستقلة ترث رئيسية الممتصّة.
    const intoOwnChild = canonical.parentId === oldId;
    if (intoOwnChild) await tx.area.update({ where: { id: canonicalId }, data: { parentId: null } });
    const kidsTarget = intoOwnChild ? canonicalId : (canonical.parentId ?? canonicalId);
    snap.children = (await tx.area.findMany({ where: { parentId: oldId, id: { notIn: [kidsTarget, canonicalId] } }, select: { id: true } })).map(a => a.id);
    await tx.area.updateMany({ where: { parentId: oldId, id: { not: kidsTarget } }, data: { parentId: kidsTarget } });
    snap.kidsTarget = kidsTarget;
    // إلا رئيسيةً هي اسم المحافظة نفسها: وراثتها تفتح الباقية لكل من عُيّن له اسم المحافظة
    const oldParent = old.parentId ? await tx.area.findUnique({ where: { id: old.parentId }, select: { name: true, province: true } }) : null;
    const underProvinceName = !!oldParent?.province && provinceNameKeys(oldParent.province).has(normalizeAreaName(oldParent.name));
    if (old.parentId && !underProvinceName && old.parentId !== canonicalId && !canonical.parentId && canonical._count.children === 0) {
      await tx.area.update({ where: { id: canonicalId }, data: { parentId: old.parentId } });
    }
    // المناطق التي قد تتغيّر تعييناتها: الاثنتان وكل فرعيات الهدف
    snap.scopeIds = [canonicalId, ...(await tx.area.findMany({ where: { parentId: kidsTarget }, select: { id: true } })).map(a => a.id)];
    snap.pairsBefore = await assignmentPairs(tx, [...new Set(snap.scopeIds)]);

    for (const model of DIRECT) {
      const ids = (await tx[model].findMany({ where: { areaId: oldId }, select: { id: true } })).map(r => r.id);
      if (!ids.length) continue;
      await tx[model].updateMany({ where: { areaId: oldId }, data: { areaId: canonicalId } });
      snap.moved[model] = ids;
      counts[model] = ids.length;
    }

    // جداول الربط: الموجود أصلاً على الباقية لا يتكرر
    for (const [model, key] of JOINS) {
      const mine = (await tx[model].findMany({ where: { areaId: oldId }, select: { [key]: true } })).map(r => r[key]);
      if (!mine.length) continue;
      const have = new Set((await tx[model].findMany({ where: { areaId: canonicalId }, select: { [key]: true } })).map(r => r[key]));
      const added = mine.filter(k => !have.has(k));
      if (added.length) await tx[model].createMany({ data: added.map(k => ({ [key]: k, areaId: canonicalId })), skipDuplicates: true });
      await tx[model].deleteMany({ where: { areaId: oldId } });
      snap.joins[model] = { rows: mine, added };
      counts[model] = mine.length;
    }

    // FileUserShare.customAreaIds: JSON array of area ids — rewrite any reference to oldId
    const shares = await tx.fileUserShare.findMany({ where: { customAreaIds: { not: null } }, select: { fileId: true, userId: true, customAreaIds: true } });
    for (const share of shares) {
      let ids;
      try { ids = JSON.parse(share.customAreaIds); } catch { continue; }
      if (!Array.isArray(ids) || !ids.includes(oldId)) continue;
      const after = JSON.stringify([...new Set(ids.map(id => (id === oldId ? canonicalId : id)))]);
      await tx.fileUserShare.update({ where: { fileId_userId: { fileId: share.fileId, userId: share.userId } }, data: { customAreaIds: after } });
      snap.shares.push({ fileId: share.fileId, userId: share.userId, before: share.customAreaIds, after });
    }

    // المحافظة: المنطقة الباقية تحتفظ بمحافظتها. إن كانت بلا محافظة ترث محافظة
    // المُمتصّة — وإلا ضاعت المعلومة بحذف الصف.
    if (canonical.provinceId == null && old.provinceId != null) {
      await tx.area.update({ where: { id: canonicalId }, data: { provinceId: old.provinceId } });
    }

    if (onBlock === 'carry') {
      for (const r of blocks.fromOld) {
        const row = r.rep == null
          ? await tx.blockedArea.upsert({ where: { userId_name: { userId: r.userId, name: canonical.name } }, update: { enabled: true }, create: { userId: r.userId, name: canonical.name } })
          : await tx.blockedRepArea.upsert({
            where: { userId_commercialRepName_areaName: { userId: r.userId, commercialRepName: r.rep, areaName: canonical.name } },
            update: { enabled: true }, create: { userId: r.userId, commercialRepName: r.rep, areaName: canonical.name },
          });
        snap.blocks.push({ model: r.rep == null ? 'blockedArea' : 'blockedRepArea', id: row.id });
      }
    }

    // تسجيل الذاكرة: اسم المنطقة المُمتصّة يُربط تلقائياً بالباقية من الآن
    // فصاعداً — يمنع نفس الاسم من إعادة إنشاء منطقة مكررة في استيراد لاحق.
    // استثناء: إن بقي صفّ ثالث يحمل نفس الاسم المطبَّع (حيّ «القادسية» في بغداد بعد
    // دمج صفّ محافظة القادسية في الديوانية) فالـalias سيظلّله — كل ربط بالاسم
    // (buildAreaNameIndex) سيضم أطباء ذلك الحيّ لنطاق المنطقة الباقية.
    const fromKey = normalizeAreaName(old.name);
    const shadowsOther = !skipAlias && (await tx.area.findMany({
      where: { id: { notIn: [oldId, canonicalId] } }, select: { name: true },
    })).some(a => normalizeAreaName(a.name) === fromKey);
    // أي alias كان يشير سابقاً للمُمتصّة (دمج متسلسل) يُعاد توجيهه للباقية بدل أن يُحذف تعاقبياً
    snap.aliases.repointed = (await tx.areaAlias.findMany({ where: { areaId: oldId, NOT: { fromKey } }, select: { id: true } })).map(a => a.id);
    if (!skipAlias && !shadowsOther) {
      snap.aliases.key = fromKey;
      const prev = await tx.areaAlias.findUnique({ where: { fromKey } });
      snap.aliases.previous = prev ? { fromName: prev.fromName, areaId: prev.areaId, confidence: prev.confidence } : null;
      await tx.areaAlias.upsert({
        where:  { fromKey },
        update: { fromName: old.name, areaId: canonicalId, confidence: 'confirmed' },
        create: { fromKey, fromName: old.name, areaId: canonicalId, confidence: 'confirmed' },
      });
    }
    await tx.areaAlias.updateMany({ where: { areaId: oldId }, data: { areaId: canonicalId } });

    // Finally remove the absorbed duplicate
    await tx.area.delete({ where: { id: oldId } });
    const log = await tx.areaMergeLog.create({
      data: { fromId: oldId, fromName: old.name, toId: canonicalId, toName: canonical.name, actor, counts: JSON.stringify(counts), snapshot: JSON.stringify(snap) },
      select: { id: true },
    });
    return { logId: log.id, snap, counts, shadowsOther };
  }, TX);

  // الدمج يحذف صفّ منطقة — أبطل لقطة المناطق كي لا يُرجع محرّك المطابقة
  // معرّفاً لمنطقة لم تعد موجودة لو تزامن الدمج مع رفع ملف جارٍ.
  invalidateAreaSnapshot();
  const { snap, counts } = done;
  // من كان عنده الممتصّة صار عنده الباقية ⇒ وفرعياتها
  await materializeChildAreas([snap.kidsTarget]);
  const pairsAfter = await assignmentPairs(prisma, [...new Set(snap.scopeIds)]);
  snap.pairsAdded = {};
  for (const [model, after] of Object.entries(pairsAfter)) {
    const before = new Set(snap.pairsBefore[model]);
    snap.pairsAdded[model] = after.filter(p => !before.has(p));
  }
  delete snap.pairsBefore;
  // سيرفي المندوب يكتب الاسم نصّاً: سجلات الممتصّة تأخذ اسم الباقية
  if (surveyBefore && !done.shadowsOther) {
    try {
      await pointSurveyNamesTo(surveyNames, canonicalId);
      const now = new Map((await prisma.repFieldSurveyEntry.findMany({ where: { id: { in: surveyBefore.entries.map(e => e.id) } }, select: { id: true, areaName: true } })).map(e => [e.id, e.areaName]));
      const rulesNow = new Map((await prisma.repSurveyAreaRename.findMany({ select: { fromName: true, toName: true } })).map(r => [r.fromName, r.toName]));
      const rulesWere = new Map(surveyBefore.rules.map(r => [r.fromName, r.toName]));
      snap.survey = {
        entries: surveyBefore.entries.filter(e => now.has(e.id) && now.get(e.id) !== e.areaName).map(e => ({ ...e, to: now.get(e.id) })),
        rules: [...new Set([...rulesNow.keys(), ...rulesWere.keys()])]
          .filter(k => rulesNow.get(k) !== rulesWere.get(k))
          .map(k => ({ fromName: k, before: rulesWere.get(k) ?? null, after: rulesNow.get(k) ?? null })),
      };
      if (snap.survey.entries.length) counts.fieldSurvey = snap.survey.entries.length;
    } catch (e) { console.warn('[merge-areas] survey names:', e.message); }
  }
  await prisma.areaMergeLog.update({ where: { id: done.logId }, data: { counts: JSON.stringify(counts), snapshot: JSON.stringify(snap) } });
  try { bumpDataVersion('area-merge'); } catch { /* best-effort */ }
  return { logId: done.logId };
}

/** آخر عمليات الدمج، الأحدث أولاً. */
export async function listAreaMerges(prisma, take = 200) {
  const rows = await prisma.areaMergeLog.findMany({
    orderBy: { id: 'desc' }, take,
    select: { id: true, fromName: true, toName: true, actor: true, counts: true, createdAt: true, undoneAt: true },
  });
  return rows.map(r => ({ ...r, counts: JSON.parse(r.counts) }));
}

/**
 * التراجع عن دمج: تعود المنطقة الممتصّة بمعرّفها، ومعها ما انتقل منها وما زال على
 * الباقية. ما نقله المستخدم بعد الدمج لمنطقة ثالثة، وما دخل بعده، يبقى مكانه.
 */
export async function undoAreaMerge(prisma, logId) {
  const log = await prisma.areaMergeLog.findUnique({ where: { id: logId } });
  if (!log) throw fail('عملية الدمج غير موجودة', 404);
  const snap = JSON.parse(log.snapshot);
  const { fromId: oldId, toId: canonicalId } = log;

  await prisma.$transaction(async (tx) => {
    // الحجز أولاً: ضغطتان معاً لا تُنفّذان التراجع مرتين
    const claimed = await tx.areaMergeLog.updateMany({ where: { id: logId, undoneAt: null }, data: { undoneAt: new Date() } });
    if (!claimed.count) throw fail('سبق التراجع عن هذا الدمج', 409);
    const canonical = await tx.area.findUnique({ where: { id: canonicalId } });
    if (!canonical) throw fail(`«${log.toName}» لم تعد موجودة — دُمجت في غيرها أو حُذفت. تراجع عن الدمج الأحدث أولاً`, 409);
    const exists = async (model, id) => (id != null && await tx[model].findUnique({ where: { id }, select: { id: true } }) ? id : null);
    const o = snap.old;
    const parent = o.parentId != null ? await tx.area.findUnique({ where: { id: o.parentId }, select: { id: true, parentId: true } }) : null;
    // «دمج الرئيسية في فرعيتها»: الباقية تعود فرعية بعد إنشاء الرئيسية
    await tx.area.create({
      data: {
        id: oldId, name: o.name, createdAt: o.createdAt, provinceConflict: o.provinceConflict, needsReview: o.needsReview, addedManually: o.addedManually, adminLevel: o.adminLevel ?? null,
        userId: await exists('user', o.userId), officeId: await exists('scientificOffice', o.officeId),
        provinceId: await exists('province', o.provinceId), subProvinceId: await exists('subProvince', o.subProvinceId),
        parentId: parent && parent.parentId == null && parent.id !== canonicalId ? parent.id : null,
      },
    });

    for (const [model, ids] of Object.entries(snap.moved)) {
      for (const part of chunks(ids)) await tx[model].updateMany({ where: { id: { in: part }, areaId: canonicalId }, data: { areaId: oldId } });
    }

    for (const [model, key] of JOINS) {
      const j = snap.joins[model];
      const extra = (snap.pairsAdded?.[model] ?? []).map(p => p.split(':').map(Number));
      const drop = [...(j?.added ?? []).map(k => [k, canonicalId]), ...extra];
      for (const areaId of new Set(drop.map(d => d[1]))) {
        await tx[model].deleteMany({ where: { areaId, [key]: { in: drop.filter(d => d[1] === areaId).map(d => d[0]) } } });
      }
      if (!j) continue;
      const alive = await tx[JOIN_OWNERS[model]].findMany({ where: { id: { in: j.rows } }, select: { id: true } });
      if (alive.length) await tx[model].createMany({ data: alive.map(r => ({ [key]: r.id, areaId: oldId })), skipDuplicates: true });
    }

    for (const s of snap.shares) {
      await tx.fileUserShare.updateMany({ where: { fileId: s.fileId, userId: s.userId, customAreaIds: s.after }, data: { customAreaIds: s.before } });
    }

    // الشجرة والمحافظة كما كانتا
    if (snap.holds?.length) await tx.pendingSaleArea.updateMany({ where: { id: { in: snap.holds }, holdAreaId: canonicalId }, data: { holdAreaId: oldId } });
    const was = snap.canonical;
    await tx.area.update({
      where: { id: canonicalId },
      data: {
        ...(was.provinceId == null && canonical.provinceId === o.provinceId ? { provinceId: null } : {}),
        ...(was.parentId === oldId ? { parentId: oldId } : was.parentId == null && canonical.parentId === o.parentId ? { parentId: null } : {}),
      },
    });
    if (snap.children.length) await tx.area.updateMany({ where: { id: { in: snap.children }, parentId: snap.kidsTarget }, data: { parentId: oldId } });

    for (const b of snap.blocks) await tx[b.model].deleteMany({ where: { id: b.id } });

    if (snap.aliases.key) {
      await tx.areaAlias.deleteMany({ where: { fromKey: snap.aliases.key, areaId: canonicalId } });
      const p = snap.aliases.previous;
      if (p && await exists('area', p.areaId)) {
        await tx.areaAlias.createMany({ data: [{ fromKey: snap.aliases.key, ...p }], skipDuplicates: true });
      }
    }
    if (snap.aliases.repointed.length) await tx.areaAlias.updateMany({ where: { id: { in: snap.aliases.repointed }, areaId: canonicalId }, data: { areaId: oldId } });

    if (snap.survey) {
      const byName = new Map();
      for (const e of snap.survey.entries) {
        const k = JSON.stringify([e.areaName, e.to]);
        byName.set(k, [...(byName.get(k) ?? []), e.id]);
      }
      for (const [k, ids] of byName) {
        const [before, to] = JSON.parse(k);
        await tx.repFieldSurveyEntry.updateMany({ where: { id: { in: ids }, areaName: to }, data: { areaName: before } });
      }
      for (const r of snap.survey.rules) {
        if (r.after != null) await tx.repSurveyAreaRename.deleteMany({ where: { fromName: r.fromName, toName: r.after } });
        if (r.before != null) await tx.repSurveyAreaRename.createMany({ data: [{ fromName: r.fromName, toName: r.before }], skipDuplicates: true });
      }
    }
  }, TX);
  invalidateAreaSnapshot();
  invalidateSurveyRenameCache();
  try { bumpDataVersion('area-merge-undo'); } catch { /* best-effort */ }
  return { areaId: oldId, name: log.fromName };
}

/**
 * Group all areas by their Arabic-normalised name and merge every group that
 * has more than one row. The lowest id in each group is kept as canonical.
 *
 * @param {import('@prisma/client').PrismaClient} prisma
 * @param {(name: string) => string} normalize – Arabic normaliser (ة→ه, أإآ→ا, …)
 * @returns {Promise<{ mergedCount: number, groups: Array<{ canonicalId: number, name: string, absorbed: number }> }>}
 */
export async function mergeDuplicateAreasByName(prisma, normalize) {
  const allAreas = await prisma.area.findMany({
    select: { id: true, name: true, provinceId: true, userId: true }, orderBy: { id: 'asc' },
  });

  // التجميع بالاسم المطبَّع أولاً، ثم الفصل بالمحافظة داخل كل اسم: «المركز» في
  // بغداد و«المركز» في البصرة مكانان مختلفان ودمجهما يخلط مبيعاتهما بلا رجعة.
  // الحساب المالك لم يعد جزءاً من المفتاح — Area كتالوج مشترك الآن (مثل
  // الايتمات/الشركات)، فـ«ابو دشير» عند حساب أ و«ابو دشير» عند حساب ب نفس
  // المكان الحقيقي ويُدمَجان لصف واحد (راجع mergeAreaInto أعلاه).
  const byName = new Map(); // normalizedName → [{id,name,provinceId}, …] (id asc)
  for (const a of allAreas) {
    const key = normalize(a.name);
    if (!key) continue;
    if (!byName.has(key)) byName.set(key, []);
    byName.get(key).push(a);
  }

  let mergedCount = 0;
  const groups = [];

  // يمتص كل الصفوف عدا الأول (الأقدم = الأدنى id) داخل مجموعة واحدة.
  const absorbGroup = async rows => {
    if (rows.length <= 1) return;
    const [canonical, ...dupes] = rows;
    for (const dupe of dupes) {
      await mergeAreaInto(prisma, dupe.id, canonical.id);
      mergedCount++;
    }
    groups.push({ canonicalId: canonical.id, name: canonical.name, absorbed: dupes.length });
  };

  for (const rows of byName.values()) {
    if (rows.length <= 1) continue;

    // صفوف بلا محافظة ليست «مكاناً ثالثاً» — هي نفس المنطقة لكن لم تُسنَد بعد.
    // ضمّ المحافظة للمفتاح كان يعزلها في مجموعة مستقلة فلا تُدمج أبداً مع
    // نظيرتها المُسنَدة، وهو سبب بقاء المكررات ظاهرة تحت «غير محدد» رغم
    // الضغط على «دمج المكررات» مراراً.
    const unassigned  = rows.filter(a => a.provinceId == null);
    const byProvince  = new Map();
    for (const a of rows) {
      if (a.provinceId == null) continue;
      if (!byProvince.has(a.provinceId)) byProvince.set(a.provinceId, []);
      byProvince.get(a.provinceId).push(a);
    }

    if (byProvince.size === 1 && unassigned.length > 0) {
      // محافظة واحدة فقط تحمل هذا الاسم → غير المُسنَدة تتبعها بلا لبس.
      const [assigned] = [...byProvince.values()];
      await absorbGroup([...assigned, ...unassigned].sort((a, b) => a.id - b.id));
      continue;
    }

    // إما بلا محافظة إطلاقاً، أو الاسم موزّع على محافظتين فأكثر (التباس حقيقي:
    // لا نُخمّن لأيّهما تتبع غير المُسنَدة). في الحالتين نكتفي بدمج المتطابقات
    // داخل كل محافظة، وغير المُسنَدة فيما بينها.
    for (const g of byProvince.values()) await absorbGroup(g);
    await absorbGroup(unassigned);
  }

  return { mergedCount, groups };
}
