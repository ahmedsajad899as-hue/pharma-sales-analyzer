// ════════════════════════════════════════════════════════════════════════════
// areaActions.js — تنفيذ قرارات «فحص المناطق» (طلب 2026-12-25): كل قرار يسري على
// التطبيق كله، يُحفظ في السجل (AreaMergeLog)، ويمكن التراجع عنه.
// ────────────────────────────────────────────────────────────────────────────
//   merge     نفس المنطقة ⇒ دمج (mergeAreas.js)، واسمها يُعرف في كل ملف قادم
//   different ليستا نفس المكان ⇒ لا يعود الاقتراح
//   keep      منطقة صحيحة كما هي ⇒ معتمدة، وتخرج من المراجعة
//   province  تحديد محافظتها      fold  طيّها تحت منطقة باسم محافظتها
//   general   إعادتها نصّاً إلى «المناطق العامة»      delete  مسح (مبيعاتها تنتقل لاسم المحافظة أو «غير محدد»)
//   link      اسم جديد في ملف مبيعات ربطه رافع الملف (saleAreaLink.js) — هنا التراجع عنه فقط
//   generalDelete مسح اسم من «المناطق العامة» وزياراته (generalAreas.js) — هنا التراجع عنه فقط
// نوع القرار داخل counts.kind — بلا kind = دمج، فلا يلزم عمود جديد.
// ════════════════════════════════════════════════════════════════════════════
import prisma from './prisma.js';
import { normalizeAreaName, normalizeArabic } from './itemResolver.js';
import { invalidateAreaSnapshot } from './areaResolver.js';
import { addSubAreas } from './areaHierarchy.js';
import { syncProvinceUsers } from './areaUnify.js';
import { findOrCreateProvinceCenter } from './provinceNameCollision.js';
import { BAGHDAD_PROVINCE } from './pharmacyRep.js';
import { bumpDataVersion } from './dataVersion.js';
import { undoLink } from './saleAreaLink.js';
import { undoGeneralDelete } from './generalAreas.js';
import { mergeAreaInto, undoAreaMerge, JOINS, JOIN_OWNERS, TX } from './mergeAreas.js';

const FIELDS = ['provinceId', 'subProvinceId', 'provinceConflict', 'parentId', 'needsReview'];
const fail = (message, status = 400) => Object.assign(new Error(message), { status });
const changed = (reason) => { invalidateAreaSnapshot(); try { bumpDataVersion(reason); } catch { /* best-effort */ } };

async function joinsOf(db, areaId) {
  const out = {};
  for (const [model, key] of JOINS) out[model] = (await db[model].findMany({ where: { areaId }, select: { [key]: true } })).map(r => r[key]);
  return out;
}

const writeLog = (db, area, to, kind, counts, snapshot, actor) => db.areaMergeLog.create({
  data: { fromId: area.id, fromName: area.name, toId: to?.id ?? 0, toName: to?.name ?? '', actor, counts: JSON.stringify({ kind, ...counts }), snapshot: JSON.stringify(snapshot) },
  select: { id: true },
});

/** منطقة باسم المحافظة تُطوى تحتها مناطقها — تُنشأ إن غابت. */
export async function provinceCenter(province) {
  const areas = await prisma.area.findMany({ select: { id: true, name: true, provinceId: true, needsReview: true }, orderBy: { id: 'asc' } });
  const key = normalizeAreaName(province.name);
  const same = areas.filter(a => normalizeAreaName(a.name) === key);
  let center = null;
  // اسم المحافظة حيّ في محافظة أخرى (القادسية) ⇒ مركزها البديل (الديوانية)
  if (same.some(a => a.provinceId != null && a.provinceId !== province.id)) center = await findOrCreateProvinceCenter(prisma, province, areas);
  else center = same.find(a => a.provinceId === province.id) ?? same[0] ?? null;
  if (!center) return prisma.area.create({ data: { name: province.name, provinceId: province.id, userId: null, addedManually: true } });
  return prisma.area.update({ where: { id: center.id }, data: { provinceId: province.id, needsReview: false } });
}

/** تغيير مكان المنطقة أو اعتمادها، مع حفظ ما تغيّر فقط للتراجع. */
async function place(area, kind, to, run, actor) {
  const before = await joinsOf(prisma, area.id);
  const centerAliases = to?.id ? (await prisma.areaAlias.findMany({ where: { areaId: to.id }, select: { id: true } })).map(a => a.id) : [];
  const finish = async () => {
    const now = await prisma.area.findUnique({ where: { id: area.id } });
    const after = await joinsOf(prisma, area.id);
    const joins = {};
    for (const [model] of JOINS) {
      joins[model] = { added: after[model].filter(k => !before[model].includes(k)), removed: before[model].filter(k => !after[model].includes(k)) };
    }
    const aliases = centerAliases.length
      ? (await prisma.areaAlias.findMany({ where: { id: { in: centerAliases }, areaId: area.id }, select: { id: true } })).map(a => a.id) : [];
    return {
      kind, joins, aliases, aliasFrom: to?.id ?? null,
      was: Object.fromEntries(FIELDS.map(f => [f, area[f]])), now: Object.fromEntries(FIELDS.map(f => [f, now[f]])),
    };
  };
  try { await run(); } catch (e) {
    await restorePlace(prisma, area.id, await finish()); // فشل في المنتصف: كما كانت
    changed('area-action-failed');
    throw e;
  }
  return writeLog(prisma, area, to, kind, {}, await finish(), actor);
}

async function restorePlace(db, id, snap) {
  const cur = await db.area.findUnique({ where: { id } });
  if (!cur) throw fail('المنطقة لم تعد موجودة — تراجع عن الإجراء الأحدث عليها أولاً', 409);
  // ما عدّله المستخدم بعدها يبقى
  const data = Object.fromEntries(FIELDS.filter(f => snap.was[f] !== snap.now[f] && cur[f] === snap.now[f]).map(f => [f, snap.was[f]]));
  if (data.parentId != null && !await db.area.findUnique({ where: { id: data.parentId }, select: { id: true } })) data.parentId = null;
  if (Object.keys(data).length) await db.area.update({ where: { id }, data });
  for (const [model, key] of JOINS) {
    const j = snap.joins[model];
    if (j.added.length) await db[model].deleteMany({ where: { areaId: id, [key]: { in: j.added } } });
    await restoreJoins(db, model, key, j.removed, id);
  }
  if (snap.aliases.length) await db.areaAlias.updateMany({ where: { id: { in: snap.aliases }, areaId: id }, data: { areaId: snap.aliasFrom } });
}

async function restoreJoins(db, model, key, keys, areaId) {
  if (!keys?.length) return;
  const alive = await db[JOIN_OWNERS[model]].findMany({ where: { id: { in: keys } }, select: { id: true } });
  if (alive.length) await db[model].createMany({ data: alive.map(r => ({ [key]: r.id, areaId })), skipDuplicates: true });
}

/** أين تذهب مبيعات منطقة تُمسح: منطقة باسم محافظتها، وإلا (بغداد/بلا محافظة) «غير محدد». */
async function salesFallback(area) {
  const province = area.provinceId ? await prisma.province.findUnique({ where: { id: area.provinceId } }) : null;
  const center = province && province.name !== BAGHDAD_PROVINCE ? await provinceCenter(province) : null;
  if (center && center.id !== area.id) return center;
  const none = (await prisma.area.findMany({ where: { name: { contains: 'محدد' } }, orderBy: { id: 'asc' } })).find(a => normalizeAreaName(a.name) === normalizeAreaName('غير محدد'));
  return none ?? prisma.area.create({ data: { name: 'غير محدد', userId: null } });
}

/** مسح المنطقة، أو إعادتها إلى نصّ في «المناطق العامة». أطباؤها وزياراتها يبقون ومعهم اسمها نصّاً. */
async function remove(area, kind, actor) {
  const id = area.id;
  const hasSales = await prisma.sale.count({ where: { areaId: id } });
  if (hasSales && kind === 'general') throw fail(`«${area.name}» عليها ${hasSales} صف مبيعات — ادمجها أو اطوها بدلاً من ذلك`, 409);
  if (hasSales) {
    const key = normalizeArabic(area.name);
    const [b1, b2] = await Promise.all([prisma.blockedArea.findMany({ select: { name: true } }), prisma.blockedRepArea.findMany({ select: { areaName: true } })]);
    if ([...b1.map(b => b.name), ...b2.map(b => b.areaName)].some(n => normalizeArabic(n) === key)) throw fail(`«${area.name}» محجوبة عند أحد الحسابات، ومسحها يُظهر مبيعاتها عنده — ادمجها بدلاً من ذلك`, 409);
  }
  const to = hasSales ? await salesFallback(area) : null;
  return prisma.$transaction(async (tx) => {
    const ids = async (model) => (await tx[model].findMany({ where: { areaId: id }, select: { id: true } })).map(r => r.id);
    const [kids, plans] = await Promise.all([tx.area.count({ where: { parentId: id } }), tx.planArea.count({ where: { areaId: id } })]);
    if (kids) throw fail(`«${area.name}» تحتها مناطق — انقل مناطقها أولاً`, 409);
    if (plans) throw fail(`«${area.name}» داخل خطط شهرية — ادمجها أو اطوها بدلاً من ذلك`, 409);
    const rows = { doctor: await ids('doctor'), pharmacyVisit: await ids('pharmacyVisit'), pharmacy: await ids('pharmacy'), dailyPlanEntry: await ids('dailyPlanEntry') };

    const snap = { kind, area, joins: await joinsOf(tx, id), aliases: await tx.areaAlias.findMany({ where: { areaId: id } }), rows, named: {}, surveyDoctors: [], sales: null };
    if (to) {
      const saleIds = await ids('sale');
      await tx.sale.updateMany({ where: { areaId: id }, data: { areaId: to.id } });
      const holds = (await tx.pendingSaleArea.findMany({ where: { holdAreaId: id }, select: { id: true } })).map(p => p.id);
      if (holds.length) await tx.pendingSaleArea.updateMany({ where: { id: { in: holds } }, data: { holdAreaId: to.id } });
      snap.sales = { to: to.id, ids: saleIds, holds };
    }
    {
      const docs = await tx.doctor.findMany({ where: { areaId: id }, select: { masterSurveyDoctorId: true } });
      const lost = docs.filter(d => d.masterSurveyDoctorId == null).length;
      if (lost && kind === 'general') throw fail(`«${area.name}» عليها ${lost} طبيب خارج السيرفي يضيع اسم منطقتهم — ادمجها أو اطوها تحت محافظة`, 409);
      // النص يُكتب حيث لا نصّ؛ والموجود (ما كتبه المندوب فعلاً) يبقى
      const empty = { OR: [{ areaName: null }, { areaName: '' }] };
      for (const model of ['pharmacyVisit', 'pharmacy']) {
        snap.named[model] = (await tx[model].findMany({ where: { areaId: id, ...empty }, select: { id: true } })).map(r => r.id);
        await tx[model].updateMany({ where: { id: { in: snap.named[model] } }, data: { areaName: area.name } });
      }
      const sd = docs.map(d => d.masterSurveyDoctorId).filter(x => x != null);
      snap.surveyDoctors = (await tx.masterSurveyDoctor.findMany({ where: { id: { in: sd }, ...empty }, select: { id: true } })).map(r => r.id);
      await tx.masterSurveyDoctor.updateMany({ where: { id: { in: snap.surveyDoctors } }, data: { areaName: area.name } });
    }
    for (const model of Object.keys(rows)) if (rows[model].length) await tx[model].updateMany({ where: { areaId: id }, data: { areaId: null } });
    for (const [model] of JOINS) await tx[model].deleteMany({ where: { areaId: id } });
    await tx.area.delete({ where: { id } }); // أسماؤها المدموجة تُحذف معها (محفوظة في snap)
    const log = await writeLog(tx, area, to, kind, { sale: snap.sales?.ids.length ?? 0, ...Object.fromEntries(Object.entries(rows).map(([k, v]) => [k, v.length])) }, snap, actor);
    return { ...log, sales: snap.sales?.ids.length ?? 0, salesTo: to?.name ?? null };
  }, TX);
}

async function undoRemove(tx, snap) {
  const a = snap.area;
  if (await tx.area.findUnique({ where: { id: a.id }, select: { id: true } })) throw fail('المنطقة موجودة أصلاً', 409);
  const exists = async (model, id) => (id != null && await tx[model].findUnique({ where: { id }, select: { id: true } }) ? id : null);
  await tx.area.create({ data: {
    ...a, userId: await exists('user', a.userId), officeId: await exists('scientificOffice', a.officeId), provinceId: await exists('province', a.provinceId),
    subProvinceId: await exists('subProvince', a.subProvinceId), parentId: await exists('area', a.parentId),
  } });
  if (snap.sales) { // ما نُقل بعد المسح إلى منطقة أخرى يبقى هناك
    for (let i = 0; i < snap.sales.ids.length; i += 10_000) await tx.sale.updateMany({ where: { id: { in: snap.sales.ids.slice(i, i + 10_000) }, areaId: snap.sales.to }, data: { areaId: a.id } });
    if (snap.sales.holds.length) await tx.pendingSaleArea.updateMany({ where: { id: { in: snap.sales.holds }, holdAreaId: snap.sales.to }, data: { holdAreaId: a.id } });
  }
  for (const [model, ids] of Object.entries(snap.rows)) if (ids.length) await tx[model].updateMany({ where: { id: { in: ids }, areaId: null }, data: { areaId: a.id } });
  for (const [model, ids] of Object.entries(snap.named)) if (ids.length) await tx[model].updateMany({ where: { id: { in: ids }, areaId: a.id, areaName: a.name }, data: { areaName: null } });
  if (snap.surveyDoctors.length) await tx.masterSurveyDoctor.updateMany({ where: { id: { in: snap.surveyDoctors }, areaName: a.name }, data: { areaName: null } });
  for (const [model, key] of JOINS) await restoreJoins(tx, model, key, snap.joins[model], a.id);
  if (snap.aliases.length) await tx.areaAlias.createMany({ data: snap.aliases.map(({ fromKey, fromName, confidence }) => ({ fromKey, fromName, confidence, areaId: a.id })), skipDuplicates: true });
}

/** @returns {Promise<{ logId: number }>} */
export async function applyAreaAction({ action, id, targetId = null, provinceId = null, carryBlocks = false }, actor = null) {
  const area = await prisma.area.findUnique({ where: { id }, include: { _count: { select: { children: true } } } });
  if (!area) throw fail('المنطقة لم تعد موجودة — حدّث الفحص', 404);
  const { _count, ...row } = area;
  if (normalizeAreaName(row.name) === normalizeAreaName('غير محدد')) throw fail('«غير محدد» تُستعمل للمبيعات التي بلا منطقة — لا تُغيَّر');
  const other = targetId ? await prisma.area.findUnique({ where: { id: targetId }, select: { id: true, name: true, provinceId: true } }) : null;
  if (['merge', 'different'].includes(action) && (!other || other.id === id)) throw fail('اختر المنطقة الأخرى');
  const province = provinceId ? await prisma.province.findUnique({ where: { id: provinceId } }) : null;
  if (['fold', 'province'].includes(action)) {
    if (!province) throw fail('اختر المحافظة');
    if (_count.children) throw fail(`«${row.name}» تحتها مناطق — غيّرها من نافذة المنطقة`, 409);
  }

  let log;
  if (action === 'merge') {
    if (row.provinceId != null && other.provinceId != null && row.provinceId !== other.provinceId) throw fail(`«${row.name}» و«${other.name}» في محافظتين مختلفتين — صحّح محافظة إحداهما أولاً`, 409);
    const { logId } = await mergeAreaInto(prisma, id, other.id, { actor, onBlock: carryBlocks ? 'carry' : 'stop' });
    // «هي نفسها» تأكيد للباقية أيضاً
    await prisma.area.update({ where: { id: other.id }, data: { needsReview: false } });
    log = { id: logId };
  } else if (action === 'different') {
    log = await writeLog(prisma, row, other, 'different', {}, { kind: 'different' }, actor);
  } else if (action === 'keep') {
    log = await place(row, 'keep', null, () => prisma.area.update({ where: { id }, data: { needsReview: false } }), actor);
  } else if (action === 'province') {
    log = await place(row, 'province', { name: province.name }, async () => {
      const parent = row.parentId ? await prisma.area.findUnique({ where: { id: row.parentId }, select: { provinceId: true } }) : null;
      await prisma.area.update({ where: { id }, data: {
        provinceId, provinceConflict: null, needsReview: false,
        ...(row.provinceId !== provinceId ? { subProvinceId: null } : {}), ...(parent && parent.provinceId !== provinceId ? { parentId: null } : {}),
      } });
      if (row.provinceId !== provinceId) await syncProvinceUsers([row.provinceId, provinceId], [row.subProvinceId]);
    }, actor);
  } else if (action === 'fold') {
    if (province.name === BAGHDAD_PROVINCE) throw fail('مناطق بغداد لا تُطوى: مندوبوها موزّعون حسب المناطق');
    const center = await provinceCenter(province);
    if (!center) throw fail(`لا يوجد اسم صالح لمركز محافظة ${province.name}`);
    if (center.id === id) throw fail(`«${row.name}» هي منطقة المحافظة نفسها`);
    if (center.parentId) throw fail(`«${center.name}» موضوعة داخل منطقة أخرى — فكّها أولاً`, 409);
    log = await place(row, 'fold', center, async () => {
      if (row.provinceId !== provinceId) {
        await prisma.area.update({ where: { id }, data: { provinceId, subProvinceId: null, parentId: null } });
        if (row.provinceId != null) await syncProvinceUsers([row.provinceId], [row.subProvinceId]);
      }
      await addSubAreas({ parentId: center.id, childIds: [id] });
    }, actor);
  } else if (action === 'general' || action === 'delete') {
    log = await remove(row, action, actor);
  } else throw fail('إجراء غير معروف');

  changed(`area-${action}`);
  console.log(`[area-action] ${actor ?? ''} ${action}: ${id}:«${row.name}»${other ? ` → ${other.id}:«${other.name}»` : ''}${province ? ` → ${province.name}` : ''} (سجل ${log.id})`);
  return { logId: log.id, sales: log.sales ?? 0, salesTo: log.salesTo ?? null };
}

export async function undoAreaAction(logId) {
  const log = await prisma.areaMergeLog.findUnique({ where: { id: logId } });
  if (!log) throw fail('الإجراء غير موجود في السجل', 404);
  const kind = JSON.parse(log.counts).kind;
  if (!kind) return undoAreaMerge(prisma, logId);
  const snap = JSON.parse(log.snapshot);
  await prisma.$transaction(async (tx) => {
    const claimed = await tx.areaMergeLog.updateMany({ where: { id: logId, undoneAt: null }, data: { undoneAt: new Date() } });
    if (!claimed.count) throw fail('سبق التراجع عن هذا الإجراء', 409);
    if (kind === 'delete' || kind === 'general') await undoRemove(tx, snap);
    else if (kind === 'link') await undoLink(tx, snap);
    else if (kind === 'generalDelete') await undoGeneralDelete(tx, snap);
    else if (kind !== 'different') await restorePlace(tx, log.fromId, snap);
  }, TX);
  changed('area-action-undo');
  return { areaId: log.fromId, name: log.fromName };
}

/** قرارات المستخدم السارية: ما اعتمده، وما قال إنه مختلف، وما أُخرج من القائمة. */
export async function areaDecisions() {
  const rows = await prisma.areaMergeLog.findMany({ where: { undoneAt: null }, select: { fromId: true, fromName: true, toId: true, counts: true } });
  const keep = new Set(), different = new Set(), removedNames = new Set();
  for (const r of rows) {
    const kind = JSON.parse(r.counts).kind;
    if (kind === 'keep') keep.add(r.fromId);
    if (kind === 'different') different.add(pairKey(r.fromId, r.toId));
    if (kind === 'general' || kind === 'delete') removedNames.add(normalizeAreaName(r.fromName));
  }
  return { keep, different, removedNames };
}
export const pairKey = (a, b) => `${Math.min(a, b)}|${Math.max(a, b)}`;
