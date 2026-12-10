// ════════════════════════════════════════════════════════════════════════════
// rep-orders.import.js — «📥 استيراد من الفايبر» في صفحة طلبيات المذاخر.
//
// الفايبر لا يسمح لأي بوت بقراءة كروب عادي، وقاعدة بيانات Viber Desktop مشفّرة
// (فُحصت 2026-11-13) — فالطلبيات تدخل بطريقتين: لصق نص الرسائل، أو سكرين شوت
// يُنسخ نصّه بالذكاء. الطريقتان تنتهيان بنفس المحلّل (viber-order-parse.js) ثم:
//   • مطابقة الأصناف بالكتالوج (enrichRowsFromCatalog)
//   • مطابقة المذاخر بدليل المذاخر (matchWarehouse) — الأول أساسي والباقي احتياط
//   • المندوب: اسم المرسل (من السكرين شوت) ← ما اختاره المستخدم لنفس المرسل سابقاً
//     ← المندوب العلمي صاحب منطقة الطلبية (loadRepScope)
//   • كشف التكرار: داخل الدفعة + طلبيات آخر 3 أيام في نطاق المُشاهِد
//
// **لا يُنشئ شيئاً** — يُعيد مسوّدات تراجعها الواجهة، ثم تُحفظ بـ POST /api/rep-orders
// العادي (مع حقول المصدر) وتُرسل بمسار «إرسال عبر البوت» الموجود.
// ════════════════════════════════════════════════════════════════════════════

import fs from 'fs';
import prisma from '../../lib/prisma.js';
import { AppError } from '../../middleware/errorHandler.js';
import { callAI } from '../../lib/geminiAi.js';
import { userFeatureOn } from '../../lib/userFeatures.js';
import { getManagerRoster } from '../../lib/managerRoster.js';
import { buildRepIndex, matchRepName, repCoreKey, normalizeRepName } from '../../lib/repNameMatch.js';
import { normalizeAreaName } from '../../lib/itemResolver.js';
import { isPharmacyRep } from '../../lib/pharmacyRep.js';
import { resolveEffectiveAreaIds, userHasAllAreas } from '../../lib/areaScope.js';
import { normKey } from '../orders/order-text-parse.js';
import { loadKnownWarehouseKeys, loadKnownAreaIndex } from '../orders/order-extract.js';
import { enrichRowsFromCatalog } from '../orders/orders.service.js';
import { matchWarehouse, warehouseReady } from '../warehouse-dispatch/dispatch.core.js';
import { loadViewer, teamUserIds, orderScopeWhere, warehouseScopeWhere, cleanText } from './rep-orders.service.js';
import { parseViberOrder, orderFingerprint, splitPasteIntoOrders, splitWhatsAppMessages } from './viber-order-parse.js';

const MAX_BLOCKS = 40;
const MAX_BLOCK_LEN = 2500;
const MAX_SHOTS = 8;
/** مفتاح «قراءة صور الطلبيات» في featureConfig.ts (ميزة عادية: مفعّلة ما لم تُطفأ) */
const IMAGES_FEATURE = 'rep_orders_viber_images';
const DUP_DAYS = 3;

// ─── المندوبون المتاحون للمُشاهِد ─────────────────────────────────────────────

/**
 * المندوبون الذين تُحسب لهم طلبيات الفايبر: **العلميون** في فريق صاحب الحساب الذي يستورد
 * (مدير الشركة) — لا المسوقون (سجل مندوب repKind='pharmacy') ولا المدراء. طلبية يرسلها
 * مسوق في الكروب تُنسب للعلمي صاحب المنطقة والايتم (طلب صاحب المشروع 2026-11-13).
 */
async function loadTeam(viewer) {
  const ids = await teamUserIds(viewer);
  const users = await prisma.user.findMany({
    where: { id: { in: ids, not: viewer.id }, isActive: true, role: { in: ['scientific_rep', 'team_leader'] } },
    select: { id: true, displayName: true, username: true, role: true, linkedRep: { select: { repKind: true } } },
  });
  const list = users
    .filter(u => !isPharmacyRep(u.linkedRep))
    .map(u => ({ id: u.id, name: u.displayName?.trim() || u.username, role: u.role }))
    .sort((a, b) => a.name.localeCompare(b.name, 'ar'));
  return { ids: new Set(list.map(u => u.id)), list, index: buildRepIndex(list) };
}

/**
 * مسوقو فريق المُشاهِد (repKind='pharmacy') — لزر «مسوقين» في خانة المندوب بلوحة الفايبر:
 * اختيار يدوي فقط، لا يدخلون الاختيار التلقائي بالمنطقة (ذاك للعلميين).
 */
async function loadMarketers(viewer) {
  const ids = await teamUserIds(viewer);
  const users = await prisma.user.findMany({
    where: { id: { in: ids, not: viewer.id }, isActive: true, role: 'scientific_rep' },
    select: { id: true, displayName: true, username: true, linkedRep: { select: { repKind: true } } },
  });
  return users
    .filter(u => isPharmacyRep(u.linkedRep))
    .map(u => ({ id: u.id, name: u.displayName?.trim() || u.username }))
    .sort((a, b) => a.name.localeCompare(b.name, 'ar'));
}

/**
 * مفتاح منطقة مرن للمطابقة بين ما كُتب في الطلبية واسم المنطقة المعيّنة للمندوب:
 * بلا «شارع/حي/منطقة» وبلا «ال» وبلا مسافات — «شارع فلسطين» = «فلسطين»، «يوسفية» = «اليوسفيه».
 */
/** «شارع ٢٠» = «شارع 20»: المحلّل يحوّل أرقام الرسالة للاتينية، والمنطقة/الاسم المدموج قد يُحفظ بالعربية. */
const latinDigits = (s) => String(s ?? '').replace(/[٠-٩]/g, d => String(d.charCodeAt(0) - 0x0660)).replace(/[۰-۹]/g, d => String(d.charCodeAt(0) - 0x06F0));
const looseArea = (s) => normalizeAreaName(latinDigits(s))
  .replace(/(^|\s)(?:شارع|حي|منطقه|منطقة|محله|محلة|قرب|مقابل)(?=\s)/g, ' ')
  .replace(/(^|\s)ال/g, '$1')
  .replace(/\s+/g, '');
/**
 * مفتاح اسم محافظة: بلا «محافظة» وبلا الألقاب — «النجف الاشرف» = «محافظة النجف» = «نجف»،
 * «كربلاء المقدسة» = «كربلاء» (2026-12-10: اللقب أسقط مطابقة المحافظة فلم يُقترح مندوبها).
 */
const provinceKey = (s) => looseArea(String(s ?? '')
  .replace(/(^|\s)محافظ[ةه](?=\s|$)/g, ' ')
  .replace(/(^|\s)(?:ال)?(?:اشرف|أشرف|مقدس[ةه])(?=\s|$)/g, ' '));
const areaMatches = (repKeys, orderKey) => {
  if (!orderKey) return false;
  if (repKeys.has(orderKey)) return true;
  for (const k of repKeys) if (k.length >= 4 && orderKey.length >= 4 && (k.includes(orderKey) || orderKey.includes(k))) return true;
  return false;
};

/**
 * لكل مندوب علمي في الفريق: مفاتيح أسماء مناطقه الفعلية (resolveEffectiveAreaIds = التعيين
 * اليدوي + سجل المندوب + المحافظات)، وهل عنده راية «كل المناطق»، وايتماته (حسابه + سجله).
 * بالاسم المطبَّع لا بالمعرّف: نفس اسم المنطقة صفوف مستقلة لكل حساب.
 */
/**
 * شبكة المناطق: كل منطقة بأسمائها كلها — اسمها + الأسماء المدموجة تحتها (AreaAlias)، وكل
 * صفوف Area التي تحمل نفس الاسم عند حسابات أخرى (المنطقة لكل حساب). «الواثق» المدموجة
 * تحت «ساحة الواثق» = منطقة واحدة (طلب صاحب المشروع 2026-11-14).
 */
async function loadAreaGraph() {
  const [areas, aliases] = await Promise.all([
    prisma.area.findMany({ select: { id: true, name: true } }),
    prisma.areaAlias.findMany({ select: { fromKey: true, areaId: true } }),
  ]);
  const keysById = new Map();
  const idsByKey = new Map();
  const add = (id, key) => {
    if (!key) return;
    if (!keysById.has(id)) keysById.set(id, new Set());
    keysById.get(id).add(key);
    if (!idsByKey.has(key)) idsByKey.set(key, new Set());
    idsByKey.get(key).add(id);
  };
  for (const a of areas) add(a.id, looseArea(a.name));
  for (const al of aliases) add(al.areaId, looseArea(al.fromKey));
  /** كل أسماء مجموعة المنطقة انطلاقاً من اسم أو معرّفات (خطوتان: الاسم ← صفوفه ← أسماؤها ← صفوفها). */
  const expand = (startKeys, startIds = []) => {
    const keys = new Set(startKeys.filter(Boolean));
    const ids = new Set(startIds);
    for (let step = 0; step < 2; step++) {
      for (const k of [...keys]) for (const id of (idsByKey.get(k) ?? [])) ids.add(id);
      for (const id of [...ids]) for (const k of (keysById.get(id) ?? [])) keys.add(k);
    }
    return keys;
  };
  /** أسماء صفوف بعينها فقط (اسمها + ما دُمج تحتها مباشرة) — بلا قفز لحسابات أخرى. */
  const keysOf = (ids) => new Set(ids.flatMap(id => [...(keysById.get(id) ?? [])]));
  return { expand, keysOf };
}

async function loadRepScope(team, graph) {
  const ids = team.list.map(u => u.id);
  if (!ids.length) return new Map();
  const [perRep, users] = await Promise.all([
    Promise.all(ids.map(async id => ({ id, all: await userHasAllAreas(id), areaIds: await resolveEffectiveAreaIds(id) }))),
    prisma.user.findMany({
      where: { id: { in: ids } },
      select: { id: true, itemAssignments: { select: { itemId: true } }, linkedRep: { select: { items: { select: { itemId: true } } } } },
    }),
  ]);
  const allIds = [...new Set(perRep.filter(r => !r.all).flatMap(r => r.areaIds))];
  const areas = allIds.length ? await prisma.area.findMany({ where: { id: { in: allIds } }, select: { id: true, name: true } }) : [];
  const keyById = new Map(areas.map(a => [a.id, normalizeAreaName(a.name)]));
  const itemsById = new Map(users.map(u => [u.id, new Set([
    ...u.itemAssignments.map(x => x.itemId), ...(u.linkedRep?.items ?? []).map(x => x.itemId),
  ])]));
  // محافظات المندوب: المعيّنة له مباشرة + محافظات مناطقه. مندوب المحافظات (محافظة واحدة
  // غير بغداد) تُكتب محافظته في خانة المنطقة حين لا تذكر الطلبية منطقة («سمية» ← النجف).
  const [provinces, upa, areaProv, teamProv, leadProv] = await Promise.all([
    prisma.province.findMany({ select: { id: true, name: true, aliases: true } }),
    prisma.userProvinceAssignment.findMany({ where: { userId: { in: ids } }, select: { userId: true, provinceId: true } }),
    allIds.length ? prisma.area.findMany({ where: { id: { in: allIds }, provinceId: { not: null } }, select: { id: true, provinceId: true } }) : [],
    // فريق المحافظة (ProvinceRepAssignment) والتيم ليدر صاحبها = محافظته أيضاً (2026-12-10:
    // «النجف الاشرف» لم تقترح أحمد حسين — عضو فريق النجف بلا UserProvinceAssignment ولا مناطق)
    prisma.provinceRepAssignment.findMany({ where: { repUserId: { in: ids }, isActive: true, team: { isActive: true } }, select: { repUserId: true, team: { select: { provinceId: true } } } }),
    prisma.provinceTeam.findMany({ where: { leaderUserId: { in: ids }, isActive: true }, select: { leaderUserId: true, provinceId: true } }),
  ]);
  const directProv = [
    ...upa,
    ...teamProv.map(x => ({ userId: x.repUserId, provinceId: x.team.provinceId })),
    ...leadProv.map(x => ({ userId: x.leaderUserId, provinceId: x.provinceId })),
  ];
  const provById = new Map(provinces.map(p => [p.id, p]));
  const provOfArea = new Map(areaProv.map(a => [a.id, a.provinceId]));
  const isBaghdad = (p) => /بغداد/.test(p?.name ?? '');
  const provKeys = (p) => {
    let al = [];
    try { al = JSON.parse(p.aliases || '[]'); } catch { al = []; }
    return [p.name, ...al].map(provinceKey).filter(Boolean);
  };
  return new Map(perRep.map(r => {
    const direct = directProv.filter(x => x.userId === r.id).map(x => x.provinceId);
    const provIds = new Set(direct.length ? direct : r.areaIds.map(id => provOfArea.get(id)).filter(id => id != null));
    const provs = [...provIds].map(id => provById.get(id)).filter(Boolean);
    const outside = provs.filter(p => !isBaghdad(p));
    return [r.id, {
      all: r.all,
      // direct = مناطقه بأسمائها (وما دُمج تحتها مباشرة)؛ areas = موسّعة بالشبكة — احتياط فقط
      direct: r.all ? new Set() : new Set([...r.areaIds.map(id => keyById.get(id)).filter(Boolean).map(looseArea), ...graph.keysOf(r.areaIds)]),
      areas: r.all ? new Set() : graph.expand(r.areaIds.map(id => keyById.get(id)).filter(Boolean).map(looseArea), r.areaIds),
      items: itemsById.get(r.id) ?? new Set(),
      provinceKeys: new Set(provs.flatMap(provKeys)),
      provinceName: provs.length === 1 && outside.length === 1 ? outside[0].name : null,
    }];
  }));
}

/**
 * المرسل ← مندوب من الفريق: المطابقة الكاملة أولاً، ثم الاسم الأول وحده («سمية» ← «سمية باسم»)
 * حين لا يحمله إلا عضو واحد في الفريق — الأسماء القصيرة يرفضها repNameScore عمداً لعموم المكتب،
 * لكن داخل فريق صغير الاسم الأول الفريد دليل كافٍ.
 */
function matchSender(sender, team) {
  if (!sender) return null;
  const m = matchRepName(sender, team.index);
  if (m.status === 'exact') return m.rep;
  const toks = normalizeRepName(sender).split(/\s+/).filter(t => t.length >= 3);
  if (!toks.length) return null;
  const hits = team.list.filter(u => {
    const ut = normalizeRepName(u.name).split(/\s+/);
    return toks.every((t, i) => ut[i] === t);
  });
  return hits.length === 1 ? hits[0] : null;
}

/** ما اختاره المستخدم لنفس اسم المرسل في استيراد سابق ← نفس المندوب. */
async function learnedSenders(viewer, senders) {
  const keys = [...new Set(senders.filter(Boolean))];
  if (!keys.length) return new Map();
  const rows = await prisma.repOrder.findMany({
    where: { AND: [{ sourceSender: { in: keys } }, await orderScopeWhere(viewer)] },
    select: { sourceSender: true, createdById: true },
    orderBy: { id: 'desc' },
    take: 500,
  });
  const map = new Map();
  for (const r of rows) if (!map.has(r.sourceSender)) map.set(r.sourceSender, r.createdById);
  return map;
}

// ─── التكرار ─────────────────────────────────────────────────────────────────

async function recentFingerprints(viewer) {
  const since = new Date(Date.now() - DUP_DAYS * 86_400_000);
  const orders = await prisma.repOrder.findMany({
    where: { AND: [{ createdAt: { gte: since } }, await orderScopeWhere(viewer)] },
    select: { id: true, pharmacyName: true, sourceHash: true, createdAt: true, status: true, lines: { select: { itemName: true, quantity: true, bonusQty: true } } },
    orderBy: { id: 'desc' },
    take: 1500,
  });
  const byFp = new Map();
  for (const o of orders) {
    const info = { id: o.id, pharmacyName: o.pharmacyName, createdAt: o.createdAt, status: o.status };
    const fp = orderFingerprint({ pharmacy: o.pharmacyName, items: o.lines });
    if (fp && !byFp.has(fp)) byFp.set(fp, info);
    if (o.sourceHash && !byFp.has(o.sourceHash)) byFp.set(o.sourceHash, info);
  }
  return byFp;
}

// ─── ما لم يحسمه الشكل: الكتالوج بدل الذكاء ──────────────────────────────────
// (طلب صاحب المشروع 2026-11-13: لصق الفايبر بلا استهلاك ذكاء — المحلّل + بيانات المكتب)

/**
 * سطر صنف برقم مجرّد في آخره («Potafast 10»، «Devit 50»): الشكل وحده لا يفرّق بين
 * الكمية والتركيز، فيحسمه الكتالوج — الاسم كاملاً بالرقم صنفٌ معروف ⇒ الرقم تركيز (يبقى
 * للمستخدم)؛ الاسم بلا الرقم صنفٌ معروف ⇒ الرقم كمية.
 * سطر لم يُحسم يصير صنفاً بكمية فارغة يكمله المستخدم بالبحث الذكي — لا نداء ذكاء.
 */
async function resolveWithCatalog(parsed, userId) {
  const items = [...parsed.items];
  const still = [];
  for (const line of parsed.unparsed) {
    const m = String(line).trim().match(/^(.*?[a-z].*?)\s*[*×x]?\s*(\d+)\s*(?:p|pc|pcs|ع|علبة|علب)?\s*$/i);
    if (m) {
      const whole = [{ item: line.trim() }];
      const bare = [{ item: m[1].trim() }];
      try { await enrichRowsFromCatalog(whole, userId, { linkOnly: true }); await enrichRowsFromCatalog(bare, userId, { linkOnly: true }); }
      catch { /* بلا كتالوج يبقى السطر للمستخدم */ }
      if (!whole[0]._itemId && bare[0]._itemId) { items.push({ name: m[1].trim(), quantity: Number(m[2]), bonus: 0 }); continue; }
    }
    still.push(line);
  }
  // سطر لاتيني بلا رقم لا يشبه أي صنف في الكتالوج («Reorder»، «Test order»، «urgent pls»)
  // = ملاحظة لا صنف (2026-11-18). ما يشبه صنفاً يبقى صنفاً بكمية فارغة يكمله المستخدم.
  const notes = [...parsed.notes];
  const left = [];
  for (const line of still) {
    if (/\d/.test(line)) { left.push(line); continue; }
    const probe = [{ item: String(line).trim() }];
    try { await enrichRowsFromCatalog(probe, userId, { linkOnly: true }); } catch { /* بلا كتالوج يبقى صنفاً */ left.push(line); continue; }
    if (probe[0]._itemId || probe[0]._itemMatch?.suggestions?.length) left.push(line);
    else notes.push(String(line).trim());
  }
  // ما بقي: صنف بلا كمية — يظهر بخانة بحث وكمية فارغة
  for (const line of left) items.push({ name: String(line).trim(), quantity: 0, bonus: 0, unsure: true });
  return { ...parsed, items, notes, unparsed: left, readBy: 'parser' };
}

// ─── المنطقة ← المندوب (مشترك بين القراءة وتعديل المنطقة في الواجهة) ─────────

/**
 * الاسم المكتوب ← اسم المنطقة (والاسم المدموج ← المنطقة التي دُمج تحتها، «شارع 20» ← «البياع»).
 * احتياط بمفتاح بلا مسافات وبأرقام لاتينية: «شارع٢٠» / «شارع 20» / «شارع ٢٠» واحد.
 */
function makeAreaOf(areas) {
  const tightArea = (t) => normalizeAreaName(latinDigits(t)).replace(/\s+/g, '');
  const areaTight = new Map();
  for (const [k, canon] of areas) {
    const tk = tightArea(k);
    // الاسم المدموج (يشير لمنطقة باسم آخر) يغلب صفّاً بنفس الاسم عند حساب آخر
    if (tk && (!areaTight.has(tk) || tightArea(canon) !== tk)) areaTight.set(tk, canon);
  }
  return (t) => areas.get(normalizeAreaName(t)) ?? areaTight.get(tightArea(t)) ?? null;
}

/** الفريق + مناطق كل مندوب + شبكة المناطق — ما يلزم لاختيار المندوب من المنطقة. */
async function loadRepContext(viewer) {
  const [team, areas, areaGraph] = await Promise.all([loadTeam(viewer), loadKnownAreaIndex(), loadAreaGraph()]);
  const repScope = await loadRepScope(team, areaGraph);
  return { team, areaOf: makeAreaOf(areas), areaGraph, repScope };
}

/**
 * المندوب العلمي = صاحب **منطقة** الطلبية في فريق المستورد (طلب صاحب المشروع 2026-11-13):
 *   • مندوب واحد معيّنة له المنطقة ⇒ يُختار مباشرة
 *   • أكثر من واحد ⇒ تحسمه الايتمات (من تُعيَّن له أصناف الطلبية)، وإلا يبقى الاختيار بينهم
 *   • المرشّحون (★) أصحاب المنطقة فقط — لا يُقترح مندوب بلا المنطقة
 * اسم المرسل/ما اختير له سابقاً يُقبل فقط إن كان من أصحاب المنطقة (أو المنطقة غير معروفة).
 * الأولوية: المندوب العلمي صاحب المنطقة، وإن لم يوجد فالتيم ليدر صاحبها (طلب صاحب المشروع 2026-11-14)
 */
export function chooseRep({ team, areaGraph, repScope }, { viewerId, area, itemIds = [], sender = null, learned = new Map() }) {
  const areaKey = looseArea(area || '');
  // اسم منطقة الطلبية بكل أسمائه المدموجة؛ المطابقة = اشتراك أي اسم، أو احتواء («شارع فلسطين» ⊃ «فلسطين»)
  const orderKeys = areaKey ? [...areaGraph.expand([areaKey])] : [];
  // الدليل الأقوى أولاً (2026-11-20): الشبكة تقفز عبر الأسماء المدموجة بين الحسابات — «الميكانيك»
  // مدموجة تحت «الدورة» عند حساب وتحت «مدينة الصدر» عند آخر — فصار «مدينة الصدر» يقترح
  // حسين قحطان (الدورة) بجانب مصطفى ثائر. لذا: مندوب معيّنة له المنطقة باسمها يُغني عن الشبكة،
  // والشبكة تُستعمل فقط إن لم يغطِّها أحد مباشرة.
  //   1 اسم مطابق · 2 احتواء («شارع فلسطين» ⊃ «فلسطين») · 3 الشبكة مطابقة · 4 الشبكة احتواء
  // منطقة الطلبية قد تكون اسم محافظة («النجف») ⇒ أصحابها مندوبو تلك المحافظة (مستوى 1)
  const provKey = provinceKey(area || '');
  const level = (u) => {
    const sc = repScope.get(u.id);
    if (!sc || !areaKey) return 0;
    if (sc.direct.has(areaKey) || sc.provinceKeys.has(areaKey) || (provKey && sc.provinceKeys.has(provKey))) return 1;
    if (areaMatches(sc.direct, areaKey)) return 2;
    if (orderKeys.some(k => sc.areas.has(k) || sc.provinceKeys.has(k))) return 3;
    if (orderKeys.some(k => areaMatches(sc.areas, k))) return 4;
    return 0;
  };
  const sci = team.list.filter(u => u.role === 'scientific_rep');
  const leaders = team.list.filter(u => u.role === 'team_leader');
  let pool = [];
  let leaderPick = false;
  let tier = 0;
  if (areaKey) {
    const lv = new Map(team.list.map(u => [u.id, level(u)]));
    // الترتيب: علمي 1 ← علمي 2 ← ليدر 1-2 ← علمي 3 ← علمي 4 ← ليدر 3-4
    // (العلمي قبل الليدر داخل الدليل المباشر، ثم كذلك داخل الشبكة)
    for (const lo of [1, 2, 3, 4]) {
      pool = sci.filter(u => lv.get(u.id) === lo);
      if (pool.length) { tier = lo; break; }
      if (lo === 2 || lo === 4) {
        pool = leaders.filter(u => { const l = lv.get(u.id); return l === lo || l === lo - 1; });
        if (pool.length) { leaderPick = true; tier = lo; break; }
      }
    }
  }
  if (areaKey && !pool.length) pool = sci.filter(u => repScope.get(u.id)?.all);
  const ids = new Set(itemIds.filter(Boolean));
  if (pool.length > 1 && ids.size) {
    const byItems = pool.filter(u => [...ids].some(id => repScope.get(u.id)?.items.has(id)));
    if (byItems.length) pool = byItems;
  }
  // سجلّ تشخيص (PM2) — يُقرأ عبر SSH حين لا يُختار المندوب المتوقَّع
  if (!pool.length || pool.length > 1) {
    console.log(`[viber-import] rep viewer=${viewerId} area="${area}" key=${areaKey} tier=${tier} pool=${pool.map(u => u.name).join('|') || '-'} team=${team.list.map(u => `${u.name}:${u.role}:${[...(repScope.get(u.id)?.direct ?? [])].slice(0, 20).join(',')}`).join(' ; ')}`);
  }
  const repCandidates = pool.map(u => ({ id: u.id, name: u.name }));
  const inPool = (id) => !areaKey || pool.some(u => u.id === id);

  let rep = null;
  let repWhy = null;
  if (sender && learned.has(sender) && team.ids.has(learned.get(sender)) && inPool(learned.get(sender))) {
    rep = team.list.find(u => u.id === learned.get(sender)) ?? null;
    repWhy = 'learned';
  }
  if (!rep && sender) {
    const hit = matchSender(sender, team);
    if (hit && inPool(hit.id)) { rep = hit; repWhy = 'sender'; }
  }
  if (!rep && pool.length === 1) { rep = pool[0]; repWhy = leaderPick ? 'leader' : 'area'; }
  const repNote = rep || pool.length > 1 ? null
    : !area ? 'لم تُعرف المنطقة'
    : `«${area}» غير معيّنة لمندوب علمي أو تيم ليدر في فريقك`;
  return { rep, repWhy, repCandidates, repNote };
}

// ─── المسوّدة ────────────────────────────────────────────────────────────────

/**
 * @param {{ text:string, sender?:string|null, partial?:boolean }[]} messages
 * @param {'viber-paste'|'viber-shot'} source
 */
async function buildDrafts(reqUser, messages, source) {
  const viewer = await loadViewer(reqUser);
  const [knownWh, ctx, recent, directory, pastPharmacies] = await Promise.all([
    loadKnownWarehouseKeys(), loadRepContext(viewer), recentFingerprints(viewer),
    // «تعليم» المحلّل من بيانات المكتب: دليل مذاخر الحساب، وأسماء صيدليات طلبياته السابقة
    warehouseScopeWhere(viewer).then(where => prisma.orderWarehouse.findMany({ where, select: { name: true } })),
    orderScopeWhere(viewer).then(where => prisma.repOrder.findMany({ where, select: { pharmacyName: true }, distinct: ['pharmacyName'], orderBy: { id: 'desc' }, take: 4000 })),
  ]);
  const { team, areaOf, repScope } = ctx;
  const dirKeys = new Set(directory.map(w => normKey(String(w.name).replace(/مذخر|مذاخر/g, ''))).filter(Boolean));
  const isKnownWarehouse = (t) => knownWh.has(normKey(t)) || dirKeys.has(normKey(t));
  const phKeys = new Set(pastPharmacies.map(o => normKey(o.pharmacyName)).filter(k => k && k.length >= 3));
  const isKnownPharmacy = (t) => phKeys.has(normKey(t));

  const parsedAll = await Promise.all(messages.map(async (m) => {
    const p = parseViberOrder(m.text, { areaOf, isKnownWarehouse, isKnownPharmacy });
    // رسالة بلا أي صنف ولا سطر ملتبس = دردشة/منشن وحده ← ليست طلبية
    if (!p.items.length && !p.unparsed.length) return null;
    const r = await resolveWithCatalog(p, viewer.id);
    // كل أسطرها اللاتينية صارت ملاحظات ⇒ ليست طلبية
    return r.items.length ? { msg: m, parsed: r } : null;
  }));
  const found = parsedAll.filter(Boolean);
  const learned = await learnedSenders(viewer, found.map(f => f.msg.sender));

  const seenInBatch = new Map();
  const drafts = [];
  for (const [i, { msg, parsed }] of found.entries()) {
    const rows = parsed.items.map(it => ({ item: it.name, quantity: it.quantity, bonus: it.bonus, area: parsed.area, unitPrice: null, total: null }));
    await enrichRowsFromCatalog(rows, viewer.id);

    const lines = rows.map((r, j) => ({
      itemId: r._itemId ?? null,
      itemName: r.item,
      writtenAs: parsed.items[j]?.name ?? r.item,
      quantity: Number(r.quantity) || 0,
      bonusQty: Number(r.bonus) || 0,
      matched: Boolean(r._itemId),
      companyName: r.company ?? null,
      unitPrice: r.unitPrice ?? null,
      suggestions: r._itemId ? [] : (r._itemMatch?.suggestions || []).slice(0, 4)
        .map(s => ({ id: s.id, name: s.name })).filter(s => s.id && s.name),
    }));

    // المذاخر: كل ما ذُكر في الرسالة بترتيبه (الواجهة تعرضها ليختار المستخدم من تذهب له
    // الطلبية) — الأول المطابَق أساسي، والباقي احتياط. غير الموجود في الدليل يُعرض اسماً فقط.
    const mentioned = [];
    for (const name of parsed.warehouses) {
      const w = await matchWarehouse(name, viewer);
      if (w ? mentioned.some(x => x.id === w.id) : mentioned.some(x => !x.id && x.name === name)) continue;
      mentioned.push(w ? { id: w.id, name: w.name, ready: warehouseReady(w) } : { id: null, name, ready: false });
    }
    const whMatched = mentioned.filter(m => m.id);
    const whUnmatched = mentioned.filter(m => !m.id).map(m => m.name);
    const primary = whMatched[0] ?? null;

    const sender = cleanText(msg.sender, 80);
    const { rep, repWhy, repCandidates, repNote } = chooseRep(ctx, {
      viewerId: viewer.id, area: parsed.area, itemIds: rows.map(r => r._itemId), sender, learned,
    });

    // التكرار
    const sourceHash = orderFingerprint({ pharmacy: parsed.pharmacy, items: parsed.items });
    const canonFp = orderFingerprint({ pharmacy: parsed.pharmacy, items: lines.map(l => ({ name: l.itemName, quantity: l.quantity, bonus: l.bonusQty })) });
    const duplicateOf = (sourceHash && recent.get(sourceHash)) || (canonFp && recent.get(canonFp)) || null;
    const batchKey = sourceHash || canonFp;
    const dupInBatch = batchKey && seenInBatch.has(batchKey) ? seenInBatch.get(batchKey) : null;
    if (batchKey && !seenInBatch.has(batchKey)) seenInBatch.set(batchKey, i);

    const warnings = [];
    if (msg.partial) warnings.push('مقطوعة في الصورة — راجع الأصناف');
    if (parsed.unparsed.length) warnings.push(`أكمل الكمية: ${parsed.unparsed.join(' · ')}`);
    if (!parsed.pharmacy) warnings.push('لم تُعرف الصيدلية — اكتبها');
    if (!parsed.headerSure) warnings.push('راجع اسم الصيدلية والمنطقة');

    drafts.push({
      key: `${Date.now().toString(36)}-${i}`,
      source,
      sourceText: msg.text,
      sender,
      mentions: parsed.mentions,
      readBy: parsed.readBy,
      pharmacyName: parsed.pharmacy ?? '',
      // بلا منطقة في الطلبية ومندوبها مندوب محافظة ⇒ اسم محافظته
      areaName: parsed.area || (rep && repScope.get(rep.id)?.provinceName) || '',
      warehouseId: primary?.id ?? null,
      warehouseName: primary?.name ?? whUnmatched[0] ?? '',
      backupWarehouseIds: whMatched.slice(1).map(w => w.id),
      mentionedWarehouses: mentioned,
      // كما كُتبت في الرسالة — وضع «لكوديشن» يحفظ الاسم المكتوب لا اسم الدليل
      writtenWarehouses: parsed.warehousesWritten ?? [],
      notes: parsed.notes.join(' — '),
      lines,
      repUserId: rep?.id ?? null,
      repName: rep?.name ?? null,
      repWhy,
      repCandidates,
      repNote,
      sourceHash,
      duplicateOf: duplicateOf ? { id: duplicateOf.id, pharmacyName: duplicateOf.pharmacyName, createdAt: duplicateOf.createdAt, status: duplicateOf.status } : null,
      dupInBatch: dupInBatch != null,
      warnings,
    });
  }
  return { drafts, team: team.list.map(u => ({ id: u.id, name: u.name })) };
}

// ─── النص ────────────────────────────────────────────────────────────────────

/** body.blocks: لصقات منفصلة (كل Ctrl+V كتلة). لصقة فيها عدة طلبيات تُقسَّم. */
export async function importFromText(reqUser, body) {
  const raw = Array.isArray(body?.blocks) ? body.blocks : [body?.text];
  // لصقة من واتساب (عدة رسائل بترويسة «[التاريخ] المرسل:») تُقسَّم على الرسائل ومرسليها أولاً،
  // ثم كل رسالة (أو لصقة فايبر) تُقسَّم إن حملت أكثر من طلبية.
  const messages = raw
    .map(b => String(b ?? '').slice(0, MAX_BLOCK_LEN * 10))
    .flatMap(b => splitWhatsAppMessages(b) ?? [{ sender: null, text: b }])
    .flatMap(m => splitPasteIntoOrders(m.text).map(text => ({ sender: m.sender, text })))
    .filter(m => m.text.trim())
    .slice(0, MAX_BLOCKS)
    .map(m => ({ text: m.text.slice(0, MAX_BLOCK_LEN), sender: m.sender }));
  if (!messages.length) throw new AppError('الصق نص طلبية واحدة على الأقل', 400);
  return buildDrafts(reqUser, messages, 'viber-paste');
}

// ─── السكرين شوت ─────────────────────────────────────────────────────────────

const SHOT_PROMPT = `هذه لقطة شاشة لمحادثة كروب (فايبر/واتساب) فيها طلبيات أدوية يرسلها مندوبون.
انسخ نص **كل فقاعة رسالة** كما هو حرفياً — بلا تصحيح ولا ترجمة ولا اختصار — مع الحفاظ على تقسيم الأسطر داخل الفقاعة.

القواعد:
- أسماء الأدوية الإنجليزية والأرقام والأقواس وعلامات + و * تُنسخ كما هي تماماً («Potafast 10(+1)»، «Amoklavin 625mg *20(+2)»).
- اسم المرسل يظهر أعلى الفقاعة بلون مختلف. إن لم يظهر فوق الفقاعة ضع sender: null.
- الرسالة المرسلة من صاحب الشاشة (عليها علامة صحّ ✓ للتسليم) ضع لها outgoing: true.
- المنشنات (@اسم) انسخها في أسطرها كما هي.
- تجاهل: الوقت، «Yesterday/Today»، أزرار التفاعل والقلوب، فقاعات الصور بلا نص، رسائل النظام، شريط الكتابة، أزرار مثل «Remix image» و«Suggest replies».
- فقاعة فيها صورة (فاتورة مثلاً) وتحتها تعليق مكتوب: انسخ **التعليق المكتوب فقط** كفقاعة، ولا تنسخ النص الموجود داخل الصورة.
- السطر الطويل الذي يلتفّ على سطرين داخل الفقاعة انسخه سطراً واحداً كما كُتب («تم سحب amoklavine 1g 30 قطعة عن طريق مذخر …»).
- فقاعة مقطوعة عند أعلى أو أسفل الصورة: انسخ الظاهر منها وضع partial: true.

أعِد **مصفوفة JSON فقط** بلا أي نص قبلها أو بعدها وبلا أسوار \`\`\`، بترتيب الفقاعات من الأعلى للأسفل:
[{"sender": "اسم المرسل أو null", "outgoing": false, "partial": false, "text": "نص الفقاعة\\nبأسطرها"}]`;

function parseJsonArray(reply) {
  const s = String(reply ?? '');
  const a = s.indexOf('['), b = s.lastIndexOf(']');
  if (a < 0 || b <= a) return [];
  try { const v = JSON.parse(s.slice(a, b + 1)); return Array.isArray(v) ? v : []; }
  catch { return []; }
}

/** files: صور multer (memoryStorage). كل صورة نداء ذكاء واحد ينسخ الفقاعات، ثم نفس مسار النص. */
export async function importFromScreenshots(reqUser, files) {
  // «قراءة صور الطلبيات» تُطفأ لكل حساب من «المميزات» — نفس قرار الواجهة
  const u = await prisma.user.findUnique({ where: { id: reqUser.id }, select: { permissions: true } });
  if (!userFeatureOn(u, IMAGES_FEATURE)) throw new AppError('قراءة صور الطلبيات مطفأة لحسابك — انسخ نص الرسالة والصقه', 403);
  const list = (Array.isArray(files) ? files : []).slice(0, MAX_SHOTS);
  if (!list.length) throw new AppError('أرفق سكرين شوت واحداً على الأقل', 400);
  const perShot = await Promise.all(list.map(async (f) => {
    const data = f.buffer ? f.buffer.toString('base64') : fs.readFileSync(f.path).toString('base64');
    try {
      const reply = await callAI(
        [SHOT_PROMPT, { inlineData: { mimeType: f.mimetype || 'image/jpeg', data } }],
        { timeoutMs: 90_000, feature: 'viber-screenshot' },
      );
      return parseJsonArray(reply);
    } catch (e) {
      console.error('[viber-import] قراءة السكرين شوت:', String(e?.message || '').slice(0, 200));
      return null;
    } finally {
      if (f.path) fs.promises.unlink(f.path).catch(() => {});
    }
  }));
  if (perShot.every(x => x == null)) throw new AppError('تعذّرت قراءة الصور — أعد المحاولة', 502);

  // الفقاعة بلا اسم بعد فقاعة لنفس الجهة = نفس المرسل (الفايبر يكتب الاسم على أول رسالة فقط)
  const messages = [];
  for (const bubbles of perShot) {
    let last = null;
    for (const b of (bubbles || [])) {
      const text = String(b?.text ?? '').trim();
      if (!text) continue;
      const own = b?.outgoing === true;
      const named = String(b?.sender ?? '').trim();
      const sender = own ? null : (named && named.toLowerCase() !== 'null' ? named : last);
      if (!own && sender) last = sender;
      if (own) last = null;
      messages.push({ text: text.slice(0, MAX_BLOCK_LEN), sender, partial: b?.partial === true });
    }
  }
  if (!messages.length) return { drafts: [], team: [] };
  return buildDrafts(reqUser, messages.slice(0, MAX_BLOCKS), 'viber-shot');
}

// ─── تعديل المنطقة في الواجهة ────────────────────────────────────────────────

/**
 * أسماء المناطق لاقتراحات خانة المنطقة: أسماء المناطق + الأسماء المدموجة (alias ← المنطقة
 * التي دُمج تحتها). covered = منطقة يغطّيها مندوب علمي/ليدر في فريق المُشاهِد — تُعرض أولاً
 * لأن اختيارها يحدّد المندوب تلقائياً.
 */
export async function areaSuggestions(reqUser) {
  const viewer = await loadViewer(reqUser);
  const [ctx, areas, aliases, marketers] = await Promise.all([
    loadRepContext(viewer),
    prisma.area.findMany({ select: { name: true } }),
    prisma.areaAlias.findMany({ select: { fromName: true, area: { select: { name: true } } } }),
    loadMarketers(viewer),
  ]);
  const teamKeys = new Set();
  for (const sc of ctx.repScope.values()) for (const k of sc.areas) teamKeys.add(k);
  const isCovered = (name) => [...ctx.areaGraph.expand([looseArea(name)])].some(k => teamKeys.has(k));
  const out = new Map(); // مفتاح الاسم ← { name, canon }
  for (const a of areas) {
    const name = String(a.name ?? '').trim();
    const k = looseArea(name);
    if (k && !out.has(k)) out.set(k, { name, canon: null });
  }
  for (const al of aliases) {
    const name = String(al.fromName ?? '').trim();
    const canon = String(al.area?.name ?? '').trim();
    const k = looseArea(name);
    if (k && canon && looseArea(canon) !== k) out.set(k, { name, canon });
  }
  const list = [...out.values()].map(x => ({ ...x, covered: isCovered(x.canon || x.name) }));
  list.sort((a, b) => Number(b.covered) - Number(a.covered) || a.name.localeCompare(b.name, 'ar'));
  return { areas: list, team: ctx.team.list.map(u => ({ id: u.id, name: u.name })), marketers };
}

/**
 * المنطقة عُدّلت في الواجهة ⇒ نفس قاعدة اختيار المندوب عند القراءة.
 * body: { area, itemIds?, sender? } → { area (اسم المنطقة المعروف أو كما كُتب), rep, repWhy, repCandidates, repNote }
 */
export async function repForArea(reqUser, body) {
  const viewer = await loadViewer(reqUser);
  const ctx = await loadRepContext(viewer);
  const typed = cleanText(body?.area, 120) || '';
  const area = typed ? (ctx.areaOf(typed) || typed) : '';
  const sender = cleanText(body?.sender, 80) || null;
  const learned = sender ? await learnedSenders(viewer, [sender]) : new Map();
  const itemIds = (Array.isArray(body?.itemIds) ? body.itemIds : []).map(Number).filter(n => Number.isInteger(n) && n > 0);
  // زر «مسوقين» في اللوحة: نفس القاعدة (صاحب المنطقة، وتحسمه الايتمات إن تعدّد) على مسوقي الفريق ومناطقهم
  let pickCtx = ctx;
  const mkt = body?.kind === 'mkt';
  if (mkt) {
    const list = (await loadMarketers(viewer)).map(u => ({ ...u, role: 'scientific_rep' }));
    const team = { ids: new Set(list.map(u => u.id)), list, index: buildRepIndex(list) };
    pickCtx = { ...ctx, team, repScope: await loadRepScope(team, ctx.areaGraph) };
  }
  const r = chooseRep(pickCtx, { viewerId: viewer.id, area, itemIds, sender, learned });
  if (mkt && !r.rep && r.repCandidates.length === 0) r.repNote = area ? `«${area}» غير معيّنة لمسوق في فريقك` : 'لم تُعرف المنطقة';
  return {
    area,
    rep: r.rep ? { id: r.rep.id, name: r.rep.name } : null,
    repWhy: r.repWhy, repCandidates: r.repCandidates, repNote: r.repNote,
  };
}

// ─── الرد للفايبر ────────────────────────────────────────────────────────────

/** يسجّل أن رد الطلبية نُسخ للفايبر (فلتر «بانتظار الرد»). */
export async function markFeedbackCopied(reqUser, id) {
  const viewer = await loadViewer(reqUser);
  const order = await prisma.repOrder.findFirst({ where: { AND: [{ id: Number(id) }, await orderScopeWhere(viewer)] }, select: { id: true } });
  if (!order) throw new AppError('الطلبية غير موجودة', 404, 'NOT_FOUND');
  const at = new Date();
  await prisma.repOrder.update({ where: { id: order.id }, data: { feedbackCopiedAt: at } });
  return { feedbackCopiedAt: at };
}
