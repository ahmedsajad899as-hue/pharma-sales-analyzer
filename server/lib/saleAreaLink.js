// ════════════════════════════════════════════════════════════════════════════
// saleAreaLink.js — منطقة جديدة في ملف مبيعات (قاعدة المستخدم 2026-12-25):
// الملف لا يُنشئ منطقة. الاسم غير المعروف يُسأل عنه **من رفع الملف** ليربطه بمنطقة موجودة.
// ────────────────────────────────────────────────────────────────────────────
//   1) الرفع لا يتوقف: صفوف الاسم المجهول تُحفظ مؤقتاً على منطقة المحافظة (إن ذكرها الملف،
//      عدا بغداد) أو «غير محدد»، ومعها علامة `_areaPending` في rawData، وسطر PendingSaleArea.
//      البصمة (saleFingerprint.js) لا تقرأ المنطقة، فإعادة رفع الملف لا تكرّر شيئاً.
//   2) الربط: الصفوف تنتقل إلى المنطقة المختارة، والاسم يُحفظ (AreaAlias) فيُعرف في كل ملف قادم
//      عند الجميع. اسم ورد مع محافظته يُحفظ أيضاً بمفتاح «الاسم + المحافظة»: «حي الشفاء» في بابل
//      غيره في نينوى.
//   3) يُسجَّل في «سجل المناطق» (kind = link) ويمكن التراجع عنه.
// ════════════════════════════════════════════════════════════════════════════
import { createHash } from 'crypto';
import prisma from './prisma.js';
import { normalizeAreaName } from './itemResolver.js';
import { buildKnownAreaLookup, invalidateAreaSnapshot, provinceAliasKey, squashKey } from './areaResolver.js';
import { similarity } from './fuzzyMatch.js';
import { provinceNameKeys } from './provinceNameCollision.js';
import { BAGHDAD_PROVINCE } from './pharmacyRep.js';
import { bumpDataVersion } from './dataVersion.js';
import { provinceCenter } from './areaActions.js';
import { TX } from './mergeAreas.js';
import { findOrCreateArea } from '../modules/sales/sales.repository.js';

export const NO_AREA = 'غير محدد';
const NO_AREA_KEY = normalizeAreaName(NO_AREA);
const fail = (message, status = 400) => Object.assign(new Error(message), { status });
const tokenOf = (key, provinceId) => createHash('sha1').update(`${key}|${provinceId ?? 0}`).digest('hex').slice(0, 16);
const markOf = (token) => `"_areaPending":"${token}"`;
const changed = (reason) => { invalidateAreaSnapshot(); try { bumpDataVersion(reason); } catch { /* best-effort */ } };

/** هل النص اسم منطقة أو محافظة معروفة؟ لاسم الشيت حين تكون خانة المنطقة فارغة. */
export async function loadAreaNameCheck() {
  const [lookup, provinces] = await Promise.all([buildKnownAreaLookup(), prisma.province.findMany()]);
  const keys = provinces.map(provinceNameKeys);
  return (name) => {
    const key = normalizeAreaName(name || '');
    return !!key && (!!lookup(name) || keys.some(s => s.has(key)));
  };
}

/**
 * معرّف المنطقة لكل اسم في الملف، بلا إنشاء منطقة جديدة.
 * @param {string[]} names
 * @param {Record<string, number>} provinceMap اسم ← provinceId
 * @returns {Promise<{ areaMap: Record<string, number>, held: Map<string, {token,key,provinceId,holdAreaId}> }>}
 */
export async function resolveSaleAreas(names, userId, provinceMap = {}) {
  const areaMap = {}, held = new Map(), unknown = [];
  const queue = [...names];
  await Promise.all([1, 2, 3].map(async () => { // ثلاثة معاً: اللقطة تبقى حيّة بلا إغراق اتصالات القاعدة
    while (queue.length) {
      const name = queue.shift();
      const area = await findOrCreateArea(name, userId, provinceMap[name] ?? null, { create: normalizeAreaName(name) === NO_AREA_KEY });
      if (area) areaMap[name] = area.id; else unknown.push(name);
    }
  }));
  if (!unknown.length) return { areaMap, held };

  const provinces = await prisma.province.findMany();
  const byId = new Map(provinces.map(p => [p.id, p]));
  const centers = new Map();
  const centerOf = async (p) => {
    if (!centers.has(p.id)) centers.set(p.id, (await provinceCenter(p))?.id ?? null);
    return centers.get(p.id);
  };
  let noArea = null;
  for (const name of unknown) { // بالتتابع: مركز المحافظة يُنشأ مرة واحدة
    const key = normalizeAreaName(name);
    const provinceId = provinceMap[name] ?? null;
    // اسم محافظة في عمود المنطقة ليس منطقة جديدة
    const named = provinces.find(p => provinceNameKeys(p).has(key));
    const namedCenter = !named ? null
      : named.name !== BAGHDAD_PROVINCE ? await centerOf(named) : (noArea ??= await findOrCreateArea(NO_AREA, userId, null, { create: true })).id; // «بغداد» وحدها = بلا منطقة
    if (namedCenter) { areaMap[name] = namedCenter; continue; }

    const province = byId.get(provinceId);
    let holdAreaId = province && province.name !== BAGHDAD_PROVINCE ? await centerOf(province) : null;
    if (!holdAreaId) holdAreaId = (noArea ??= await findOrCreateArea(NO_AREA, userId, null, { create: true })).id;
    areaMap[name] = holdAreaId;
    held.set(name, { token: tokenOf(key, provinceId), key, provinceId, holdAreaId });
  }
  if (centers.size) invalidateAreaSnapshot();
  return { areaMap, held };
}

/** rawData مع علامة الاسم المعلَّق. */
export function markHeld(rawData, hold) {
  if (!hold) return rawData;
  let raw = {};
  try { raw = JSON.parse(rawData || '{}') || {}; } catch { return rawData; }
  return JSON.stringify({ ...raw, _areaPending: hold.token });
}

/** تسجيل الأسماء المعلَّقة بعد حفظ الصفوف. @returns {Promise<number>} عدد ما ينتظر من هذا الرفع */
export async function savePendingAreas({ held, fileId, userId, labels = new Map() }) {
  if (!held.size || !userId) return 0;
  let open = 0;
  for (const [name, h] of held) {
    const rows = await prisma.sale.count({ where: { uploadedFileId: fileId, areaId: h.holdAreaId, rawData: { contains: markOf(h.token) } } });
    if (!rows) continue;
    open++;
    const data = { name: String(labels.get(name) || name).slice(0, 200), nameKey: h.key, provinceId: h.provinceId, holdAreaId: h.holdAreaId, resolvedAt: null, areaId: null };
    await prisma.pendingSaleArea.upsert({
      where: { userId_fileId_token: { userId, fileId, token: h.token } },
      create: { userId, fileId, token: h.token, ...data }, update: data,
    });
  }
  if (open) console.log(`[area-link] ملف ${fileId}، مستخدم ${userId}: ${open} اسم منطقة جديد ينتظر الربط`);
  return open;
}

const salesWhere = (p) => ({ uploadedFileId: p.fileId, areaId: p.holdAreaId, rawData: { contains: markOf(p.token) } });

/** ما ينتظر هذا المستخدم (null = كل الحسابات، للسوبر أدمن)، مع اقتراحات وكل المناطق المعتمدة. */
export async function listPendingAreas(userId) {
  const rows = await prisma.pendingSaleArea.findMany({ where: { ...(userId == null ? {} : { userId }), resolvedAt: null }, orderBy: { id: 'desc' } });
  if (!rows.length) return { pending: [], areas: [] };
  const [areas, provinces, files, users] = await Promise.all([
    prisma.area.findMany({ where: { needsReview: false }, select: { id: true, name: true, provinceId: true }, orderBy: { name: 'asc' } }),
    prisma.province.findMany({ select: { id: true, name: true } }),
    prisma.uploadedFile.findMany({ where: { id: { in: [...new Set(rows.map(r => r.fileId))] } }, select: { id: true, originalName: true } }),
    userId == null ? prisma.user.findMany({ where: { id: { in: [...new Set(rows.map(r => r.userId))] } }, select: { id: true, displayName: true, username: true } }) : [],
  ]);
  const userName = new Map(users.map(u => [u.id, u.displayName || u.username]));
  const provName = new Map(provinces.map(p => [p.id, p.name]));
  const fileName = new Map(files.map(f => [f.id, f.originalName]));
  const usable = areas.filter(a => normalizeAreaName(a.name) !== NO_AREA_KEY)
    .map(a => ({ id: a.id, name: a.name, province: provName.get(a.provinceId) ?? null, provinceId: a.provinceId, sq: squashKey(normalizeAreaName(a.name)) }));
  const usableIds = new Set(usable.map(a => a.id));

  const groups = new Map(); // الاسم نفسه في ملفين = سؤال واحد
  for (const p of rows) {
    if (!groups.has(p.token)) groups.set(p.token, []);
    groups.get(p.token).push(p);
  }
  const pending = [];
  for (const list of groups.values()) {
    let count = 0;
    const customers = new Set(), reps = new Set();
    for (const p of list) {
      const [n, sample] = await Promise.all([
        prisma.sale.count({ where: salesWhere(p) }),
        prisma.sale.findMany({ where: salesWhere(p), take: 20, orderBy: { id: 'desc' }, select: { customer: { select: { name: true } }, representative: { select: { name: true } } } }),
      ]);
      count += n;
      for (const s of sample) { if (s.customer?.name) customers.add(s.customer.name); if (s.representative?.name) reps.add(s.representative.name); }
    }
    if (!count) continue; // الصفوف حُذفت أو عُدّلت يدوياً
    const p = list[0];
    const sq = squashKey(p.nameKey);
    const score = (a) => (a.sq.length >= 4 && sq.length >= 4 && (a.sq.includes(sq) || sq.includes(a.sq)) ? 0.2 : 0) + similarity(sq, a.sq);
    const suggestions = usable.filter(a => p.provinceId == null || a.provinceId === p.provinceId)
      .map(a => ({ id: a.id, name: a.name, province: a.province, s: score(a) })).filter(a => a.s >= 0.55)
      .sort((x, y) => y.s - x.s).slice(0, 4).map(({ s, ...a }) => a);
    const center = p.provinceId != null && usableIds.has(p.holdAreaId) ? usable.find(a => a.id === p.holdAreaId) : null;
    pending.push({
      id: p.id, name: p.name, provinceId: p.provinceId, province: provName.get(p.provinceId) ?? null, rows: count,
      files: [...new Set(list.map(x => fileName.get(x.fileId)).filter(Boolean))],
      ...(userId == null ? { uploaders: [...new Set(list.map(x => userName.get(x.userId)).filter(Boolean))] } : {}),
      customers: [...customers].slice(0, 3), reps: [...reps].slice(0, 3),
      suggestions, center: center ? { id: center.id, name: center.name } : null,
    });
  }
  return { pending, areas: usable.map(({ sq, ...a }) => a) };
}

/** ربط الاسم بمنطقة موجودة — يسري على كل الملفات التي تنتظر الاسم نفسه، وعلى القادم. */
export async function linkPendingArea({ id, areaId, user, asAdmin = false }) {
  const p = await prisma.pendingSaleArea.findUnique({ where: { id } });
  if (!p || (!asAdmin && p.userId !== user.id)) throw fail('هذا الاسم غير موجود في قائمتك', 404);
  if (p.resolvedAt) throw fail('هذا الاسم رُبط سابقاً', 409);
  const target = await prisma.area.findUnique({ where: { id: areaId }, select: { id: true, name: true, needsReview: true } });
  if (!target || target.needsReview || normalizeAreaName(target.name) === NO_AREA_KEY) throw fail('اختر منطقة من القائمة');
  const province = p.provinceId ? await prisma.province.findUnique({ where: { id: p.provinceId } }) : null;
  const sameName = (await prisma.area.findMany({ select: { name: true } })).some(a => normalizeAreaName(a.name) === p.nameKey);

  const { logId, moved, pairs } = await prisma.$transaction(async (tx) => {
    const claimed = await tx.pendingSaleArea.updateMany({ where: { id, resolvedAt: null }, data: { resolvedAt: new Date(), areaId } });
    if (!claimed.count) throw fail('هذا الاسم رُبط سابقاً', 409);
    const list = [p, ...await tx.pendingSaleArea.findMany({ where: { token: p.token, resolvedAt: null } })];
    await tx.pendingSaleArea.updateMany({ where: { id: { in: list.map(x => x.id) } }, data: { resolvedAt: new Date(), areaId } });

    const sales = [], pairs = new Map();
    for (const x of list) {
      const found = await tx.sale.findMany({ where: salesWhere(x), select: { id: true, representativeId: true } });
      if (!found.length) continue;
      const ids = found.map(s => s.id);
      for (let i = 0; i < ids.length; i += 5000) await tx.sale.updateMany({ where: { id: { in: ids.slice(i, i + 5000) } }, data: { areaId } });
      sales.push({ hold: x.holdAreaId, ids });
      for (const s of found) if (s.representativeId) pairs.set(s.representativeId, { representativeId: s.representativeId, areaId });
    }

    // حفظ الاسم: المجرّد إن لم يكن محجوزاً لمكان آخر، ومع محافظته دائماً
    const keys = [];
    if (!sameName && !await tx.areaAlias.findUnique({ where: { fromKey: p.nameKey } })) keys.push(p.nameKey);
    if (province) keys.push(provinceAliasKey(p.nameKey, province));
    const aliases = [];
    for (const fromKey of new Set(keys)) {
      const was = await tx.areaAlias.findUnique({ where: { fromKey } });
      const data = { fromName: p.name, areaId, confidence: 'confirmed', createdById: asAdmin ? null : user.id };
      await tx.areaAlias.upsert({ where: { fromKey }, update: data, create: { fromKey, ...data } });
      aliases.push({ fromKey, was: was ? { areaId: was.areaId, fromName: was.fromName, confidence: was.confidence } : null });
    }

    // نفس ما يفعله الرفع لمنطقة معروفة: ربطها بصاحب الملف وبمندوبي الصفوف
    const owners = [...new Set(list.map(x => x.userId))];
    const hadUser = new Set((await tx.userAreaAssignment.findMany({ where: { areaId, userId: { in: owners } }, select: { userId: true } })).map(r => r.userId));
    const newUsers = owners.filter(u => !hadUser.has(u));
    if (newUsers.length) await tx.userAreaAssignment.createMany({ data: newUsers.map(userId => ({ userId, areaId })), skipDuplicates: true });
    const repIds = [...pairs.keys()];
    const hadRep = new Set((await tx.representativeArea.findMany({ where: { areaId, representativeId: { in: repIds } }, select: { representativeId: true } })).map(r => r.representativeId));
    const newReps = repIds.filter(r => !hadRep.has(r));
    if (newReps.length) await tx.representativeArea.createMany({ data: newReps.map(representativeId => ({ representativeId, areaId })), skipDuplicates: true });

    const moved = sales.reduce((n, s) => n + s.ids.length, 0);
    const log = await tx.areaMergeLog.create({
      data: {
        fromId: 0, fromName: p.name, toId: areaId, toName: target.name, actor: user.username ?? null,
        counts: JSON.stringify({ kind: 'link', sale: moved }),
        snapshot: JSON.stringify({ kind: 'link', areaId, pending: list.map(x => x.id), sales, aliases, users: newUsers, reps: newReps }),
      }, select: { id: true },
    });
    return { logId: log.id, moved, pairs: [...pairs.values()] };
  }, TX);

  changed('area-link');
  const { syncCommercialsForNewSales } = await import('../modules/scientific-reps/scientific-reps.service.js');
  await syncCommercialsForNewSales(pairs).catch(() => {});
  console.log(`[area-link] ${user.username ?? user.id}: «${p.name}» → ${areaId}:«${target.name}» (${moved} صف، سجل ${logId})`);
  return { logId, moved, areaName: target.name };
}

/** تراجع عن ربط — يُستدعى من undoAreaAction داخل معاملته، ومن صاحب الربط مباشرة. */
export async function undoLink(tx, snap) {
  for (const s of snap.sales) {
    if (!await tx.area.findUnique({ where: { id: s.hold }, select: { id: true } })) throw fail('المنطقة المؤقتة لم تعد موجودة — تراجع عن الإجراء الأحدث أولاً', 409);
    // ما نُقل بعد الربط إلى مكان آخر يبقى
    for (let i = 0; i < s.ids.length; i += 5000) await tx.sale.updateMany({ where: { id: { in: s.ids.slice(i, i + 5000) }, areaId: snap.areaId }, data: { areaId: s.hold } });
  }
  for (const a of snap.aliases) {
    const was = a.was && await tx.area.findUnique({ where: { id: a.was.areaId }, select: { id: true } }) ? a.was : null;
    if (was) await tx.areaAlias.updateMany({ where: { fromKey: a.fromKey, areaId: snap.areaId }, data: was });
    else await tx.areaAlias.deleteMany({ where: { fromKey: a.fromKey, areaId: snap.areaId } });
  }
  if (snap.users.length) await tx.userAreaAssignment.deleteMany({ where: { areaId: snap.areaId, userId: { in: snap.users } } });
  if (snap.reps.length) await tx.representativeArea.deleteMany({ where: { areaId: snap.areaId, representativeId: { in: snap.reps } } });
  await tx.pendingSaleArea.updateMany({ where: { id: { in: snap.pending } }, data: { resolvedAt: null, areaId: null } });
}

/** رافع الملف يتراجع عن ربط قام به هو. */
export async function undoOwnLink(logId, user) {
  const log = await prisma.areaMergeLog.findUnique({ where: { id: logId } });
  if (!log || JSON.parse(log.counts).kind !== 'link' || log.actor !== user.username) throw fail('هذا الربط ليس لك', 404);
  const { undoAreaAction } = await import('./areaActions.js');
  return undoAreaAction(logId);
}
