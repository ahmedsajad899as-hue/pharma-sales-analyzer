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
 * يسمّي مرسل طلبية كروب: يحدّد معرّفه من knownSenders لكروب الطلبية بالاسم الظاهر،
 * يحفظ الاسم، ثم يصحّح الاسم في قوائم الكروبات وفي الطلبيات المعلّقة له.
 * @param {{ userId:number, order:{ id:number, chatId:string, senderName:string|null } , name:string }} p
 * @returns {{ name:string, key:string, pendingIds:number[] }}
 */
export async function renameGroupSender({ userId, order, name }) {
  const clean = String(name || '').trim().replace(/\s+/g, ' ').slice(0, 80);
  if (!clean) throw new AppError('اكتب الاسم.', 400, 'NAME_REQUIRED');
  const oldName = String(order.senderName || '').trim();
  if (!oldName) throw new AppError('الطلبية بلا اسم مرسل.', 400, 'NO_SENDER');

  const link = await prisma.waGroupLink.findUnique({ where: { jid: order.chatId }, select: { knownSenders: true } });
  const keys = keysNamed(link?.knownSenders, oldName);
  if (!keys.length) throw new AppError('لم أجد معرّف هذا المرسل في الكروب — سيُعرف بعد رسالته القادمة.', 409, 'SENDER_UNKNOWN');
  if (keys.length > 1) throw new AppError(`في الكروب أكثر من شخص باسم «${oldName}» — لا يمكن تمييزه.`, 409, 'SENDER_AMBIGUOUS');
  const key = keys[0];

  await prisma.waSenderName.upsert({
    where: { key },
    create: { key, name: clean, updatedById: userId },
    update: { name: clean, updatedById: userId },
  });
  cache = null;

  // الاسم في قوائم «الأشخاص» لكل كروب كتب فيه، والطلبيات المعلّقة منه في تلك الكروبات.
  // كروب فيه شخص آخر بنفس الاسم القديم لا تُمسّ طلبياته (لا نعرف أيّهما كتبها).
  const links = await prisma.waGroupLink.findMany({ select: { jid: true, knownSenders: true } });
  const safeJids = [];
  for (const l of links) {
    const ks = l.knownSenders;
    if (!ks || typeof ks !== 'object' || !ks[key]) continue;
    const prevName = ks[key].name;
    if (keysNamed(ks, prevName).length === 1) safeJids.push({ jid: l.jid, prevName });
    if (prevName !== clean) {
      await prisma.waGroupLink.update({ where: { jid: l.jid }, data: { knownSenders: { ...ks, [key]: { ...ks[key], name: clean } } } }).catch(() => {});
    }
  }
  const pendingIds = [];
  for (const { jid, prevName } of safeJids) {
    const names = [...new Set([prevName, oldName].filter(Boolean))];
    const rows = await prisma.pendingBotOrder.findMany({
      where: { source: 'wa_group', chatId: jid, senderName: { in: names } }, select: { id: true },
    });
    if (!rows.length) continue;
    await prisma.pendingBotOrder.updateMany({ where: { id: { in: rows.map(r => r.id) } }, data: { senderName: clean } });
    pendingIds.push(...rows.map(r => r.id));
  }
  if (!pendingIds.includes(order.id)) {
    await prisma.pendingBotOrder.update({ where: { id: order.id }, data: { senderName: clean } }).catch(() => {});
    pendingIds.push(order.id);
  }
  return { name: clean, key, pendingIds };
}
