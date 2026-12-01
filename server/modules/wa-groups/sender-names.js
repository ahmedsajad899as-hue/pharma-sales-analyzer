// ════════════════════════════════════════════════════════════════════════════
// sender-names.js — أسماء يدوية لمرسلي كروبات المندوبين (2026-12-01).
//
// الخدمة (sidecar) تعطي الاسم المحفوظ في جهات اتصال الرقم المربوط، وإلا pushName.
// المندوب الذي يستعمل معرّف واتساب (username) بلا رقم لا يمكن حفظه بجهات الاتصال،
// فيبقى اسمه كما كتبه لنفسه («Mohammed Loae»). هنا يسمّيه المراجِع من بطاقة المراجعة
// مرة واحدة، والاسم يتقدّم على كل ما سبق، لكل الكروبات، ويبقى بعد إعادة ربط الرقم.
// ════════════════════════════════════════════════════════════════════════════

import prisma from '../../lib/prisma.js';
import { AppError } from '../../middleware/errorHandler.js';

const TTL_MS = 60_000;
let cache = null; // { at, map: Map<key, name> }

async function loadMap() {
  if (cache && Date.now() - cache.at < TTL_MS) return cache.map;
  const rows = await prisma.waSenderName.findMany({ select: { key: true, name: true } }).catch(() => []);
  cache = { at: Date.now(), map: new Map(rows.map(r => [r.key, r.name])) };
  return cache.map;
}

/** الاسم اليدوي لمفتاح المرسل («9647…» / «lid:…») أو null. */
export async function senderAliasFor(key) {
  if (!key) return null;
  return (await loadMap()).get(key) || null;
}

const norm = (s) => String(s || '').trim().replace(/\s+/g, ' ').toLowerCase();

/** المفاتيح التي كتبت في الكروب بهذا الاسم (من knownSenders). */
function keysNamed(knownSenders, name) {
  const map = knownSenders && typeof knownSenders === 'object' && !Array.isArray(knownSenders) ? knownSenders : {};
  const n = norm(name);
  return Object.keys(map).filter(k => norm(map[k]?.name) === n);
}

/**
 * يحفظ (أو يمسح بـname فارغ) الاسم اليدوي لمفتاح مرسل، ويصحّح الاسم في قوائم «الأشخاص»
 * لكل كروب كتب فيه، وفي الطلبيات المعلّقة منه. كروب فيه شخص آخر بنفس الاسم القديم
 * لا تُمسّ طلبياته (لا نعرف أيّهما كتبها).
 * @returns {{ name:string|null, key:string, pendingIds:number[] }}
 */
export async function setSenderName({ key, name, userId = null, extraOldNames = [] }) {
  key = String(key || '').trim();
  if (!key) throw new AppError('معرّف المرسل مفقود.', 400, 'NO_KEY');
  const clean = String(name || '').trim().replace(/\s+/g, ' ').slice(0, 80);
  if (!clean) {
    await prisma.waSenderName.deleteMany({ where: { key } });
    cache = null;
    return { name: null, key, pendingIds: [] };
  }
  await prisma.waSenderName.upsert({
    where: { key },
    create: { key, name: clean, updatedById: userId },
    update: { name: clean, updatedById: userId },
  });
  cache = null;

  const links = await prisma.waGroupLink.findMany({ select: { jid: true, knownSenders: true } });
  const pendingIds = [];
  for (const l of links) {
    const ks = l.knownSenders;
    if (!ks || typeof ks !== 'object' || Array.isArray(ks) || !ks[key]) continue;
    const prevName = ks[key].name;
    if (prevName !== clean) {
      await prisma.waGroupLink.update({ where: { jid: l.jid }, data: { knownSenders: { ...ks, [key]: { ...ks[key], name: clean } } } }).catch(() => {});
    }
    const names = [...new Set([prevName, ...extraOldNames].filter(Boolean))].filter(n => keysNamed(ks, n).length === 1);
    if (!names.length) continue;
    const rows = await prisma.pendingBotOrder.findMany({
      where: { source: 'wa_group', chatId: l.jid, senderName: { in: names } }, select: { id: true },
    });
    if (!rows.length) continue;
    await prisma.pendingBotOrder.updateMany({ where: { id: { in: rows.map(r => r.id) } }, data: { senderName: clean } });
    pendingIds.push(...rows.map(r => r.id));
  }
  return { name: clean, key, pendingIds };
}

/**
 * يسمّي مرسل طلبية كروب من بطاقة المراجعة: يحدّد معرّفه من knownSenders لكروب الطلبية
 * بالاسم الظاهر ثم setSenderName.
 * @param {{ userId:number, order:{ id:number, chatId:string, senderName:string|null }, name:string }} p
 */
export async function renameGroupSender({ userId, order, name }) {
  if (!String(name || '').trim()) throw new AppError('اكتب الاسم.', 400, 'NAME_REQUIRED');
  const oldName = String(order.senderName || '').trim();
  if (!oldName) throw new AppError('الطلبية بلا اسم مرسل.', 400, 'NO_SENDER');
  const link = await prisma.waGroupLink.findUnique({ where: { jid: order.chatId }, select: { knownSenders: true } });
  const keys = keysNamed(link?.knownSenders, oldName);
  if (!keys.length) throw new AppError('لم أجد معرّف هذا المرسل في الكروب — سيُعرف بعد رسالته القادمة.', 409, 'SENDER_UNKNOWN');
  if (keys.length > 1) throw new AppError(`في الكروب أكثر من شخص باسم «${oldName}» — لا يمكن تمييزه.`, 409, 'SENDER_AMBIGUOUS');
  const r = await setSenderName({ key: keys[0], name, userId, extraOldNames: [oldName] });
  if (!r.pendingIds.includes(order.id)) {
    await prisma.pendingBotOrder.update({ where: { id: order.id }, data: { senderName: r.name } }).catch(() => {});
    r.pendingIds.push(order.id);
  }
  return r;
}

/** كل من كتب في كروبات المندوبين (من knownSenders) مع اسمه اليدوي — لصفحة الماستر. */
export async function listGroupSenders() {
  const [links, manual] = await Promise.all([
    prisma.waGroupLink.findMany({ select: { jid: true, name: true, knownSenders: true } }),
    prisma.waSenderName.findMany({ select: { key: true, name: true, updatedAt: true } }),
  ]);
  const manualBy = new Map(manual.map(m => [m.key, m]));
  const byKey = new Map();
  for (const l of links) {
    const ks = l.knownSenders;
    if (!ks || typeof ks !== 'object' || Array.isArray(ks)) continue;
    for (const [key, v] of Object.entries(ks)) {
      const e = byKey.get(key) || { key, shownName: null, lastAt: null, count: 0, groups: [] };
      e.count += Number(v?.count) || 0;
      if (!e.lastAt || String(v?.lastAt || '') > e.lastAt) { e.lastAt = v?.lastAt || e.lastAt; e.shownName = v?.name || e.shownName; }
      e.groups.push(l.name || l.jid);
      byKey.set(key, e);
    }
  }
  for (const m of manual) if (!byKey.has(m.key)) byKey.set(m.key, { key: m.key, shownName: m.name, lastAt: null, count: 0, groups: [] });
  return [...byKey.values()]
    .map(e => ({
      ...e,
      phone: e.key.startsWith('lid:') ? null : e.key,
      manualName: manualBy.get(e.key)?.name || null,
      manualAt: manualBy.get(e.key)?.updatedAt || null,
    }))
    .sort((a, b) => String(b.lastAt || '').localeCompare(String(a.lastAt || '')));
}
