// ════════════════════════════════════════════════════════════════════════════
// wa-groups.routes.js — جسر خدمة «رقم الكروبات» (server/wa-groups-sidecar).
//
//  • /api/wa-groups/internal/*  — من الخدمة نفسها (127.0.0.1) بسرّ مشترك، بلا JWT
//    (مستثنى في بوابة server/index.js): رسائل الكروبات الواردة + الكروبات المعنيّة.
//  • /api/wa-groups/admin/*     — صفحة الإدارة (JWT + أدمن): الحالة، الربط بكود، فصل.
// ════════════════════════════════════════════════════════════════════════════

import { Router } from 'express';
import crypto from 'crypto';
import prisma from '../../lib/prisma.js';
import { Prisma } from '@prisma/client';
import { normalizeWaId } from '../../lib/waId.js';
import { groupsSecret, groupsConfigured, sidecar } from './wa-groups.client.js';
import { whatsappEnabled } from '../whatsapp/whatsapp.service.js';
import { warehouseBotVia } from '../../lib/warehouseBotVia.js';
import { AppError } from '../../middleware/errorHandler.js';
import { requireMasterAdmin } from '../../middleware/superAdminMiddleware.js';
import { handleGroupInbound } from '../warehouse-dispatch/dispatch.inbound.js';
import { ORDER_TEXT_MODES } from '../orders/order-trigger.js';
import { pickAiMode, pickImageMode } from '../orders/order-extract.js';
import {
  PRIMARY_NUMBER, PURPOSES, MAX_NUMBERS, KIND_LABEL, serves, listNumbers, liveGroups, pickNumberFor, linkedGroups, assignNumber, refreshSidecarJids,
} from './wa-groups.numbers.js';
import { listenLinkFor, handleListenGroupMessage, invalidateListenCache, LISTEN_SOURCE, listRetryingByJid } from './wa-groups.listen.js';
import { BOT_TO_CONDITION } from '../orders/bot-order-flow.js';
import { provinceFromTitle } from '../orders/group-province.js';
import { resolveSharedConditionOwner } from '../sales/sales.service.js';
import { loadItemOwnerManagers } from '../../lib/itemOwnerManager.js';
import { CONDITION_VARIANT } from '../../lib/saleFingerprint.js';
import { userFeatureOn } from '../../lib/userFeatures.js';

export const internalRouter = Router();
export const adminRouter = Router();

function checkSecret(req, res, next) {
  const want = groupsSecret();
  const got = String(req.headers['x-wa-groups-secret'] || '');
  if (!want || got.length !== want.length || !crypto.timingSafeEqual(Buffer.from(got), Buffer.from(want))) return res.sendStatus(403);
  next();
}

// الكروبات المعنيّة لكل رقم — الخدمة لا تمرّر غيرها (ولا تنزّل صورها). قراءة كروب مطفأة ⇒ لا يظهر.
// numbers: كل الأرقام المسجّلة (الخدمة تفتح جلسة لكل منها).
internalRouter.get('/known-jids', checkSecret, async (_req, res) => {
  const [numbers, linked] = await Promise.all([listNumbers(), linkedGroups()]);
  const byNumber = Object.fromEntries(numbers.map(n => [n.id, []]));
  for (const [jid, g] of linked) if (g.read) (byNumber[g.number] ||= []).push(jid);
  res.json({ numbers: numbers.map(n => n.id), byNumber, jids: Object.values(byNumber).flat() });
});

internalRouter.post('/inbound', checkSecret, async (req, res) => {
  res.json({ ok: true }); // إقرار فوري — قراءة الفاتورة بالذكاء قد تطول
  try {
    const m = req.body || {};
    // كروب مندوبين صامت أولاً — لا يُعامل أبداً كردّ مذخر
    const link = m.pollVote ? null : await listenLinkFor(m.jid);
    if (link) await handleListenGroupMessage(m, link);
    // تعديل رسالة في كروب مذخر لا يُقرأ ردّاً ثانياً («تم 12» معدّلة لا تُسجَّل مرتين)
    else if (!m.editOf && !m.revokeOf) await handleGroupInbound(m);
  } catch (e) {
    console.error('[wa-groups] فشل معالجة رسالة الكروب:', e);
  }
});

const ADMIN_ROLES = new Set(['admin', 'super_admin']);
function requireAdmin(req, res, next) {
  if (!ADMIN_ROLES.has(req.user?.role)) return res.status(403).json({ error: 'للأدمن فقط' });
  next();
}

// أخطاء Prisma/المنطق داخل مسار async لا تُعلّق الطلب
const wrap = (fn) => (req, res) => fn(req, res).catch((e) => {
  if (!e.statusCode) console.error('[wa-groups]', req.path, e);
  res.status(e.statusCode || 500).json({ error: e.statusCode ? e.message : 'خطأ في السيرفر' });
});

const reqNumber = async (req) => {
  const id = Number(req.params.id ?? req.query.number ?? PRIMARY_NUMBER);
  const n = (await listNumbers()).find(x => x.id === id);
  if (!n) throw new AppError('رقم الكروبات غير موجود', 404);
  return n;
};

/** الأرقام مع حالة اتصالها وعدد الكروبات المسؤول عنها كل رقم. */
async function numbersWithStatus() {
  const [numbers, linked, r] = await Promise.all([listNumbers(), linkedGroups(), sidecar('/numbers', { timeoutMs: 5000 })]);
  const st = new Map((r.data?.numbers || []).map(s => [s.number, s]));
  const counts = {};
  for (const g of linked.values()) (counts[g.number] ||= { reps: 0, warehouses: 0 })[g.kind]++;
  return {
    numbers: numbers.map(n => {
      const s = st.get(n.id);
      return {
        id: n.id, label: n.label, purpose: n.purpose, primary: n.id === PRIMARY_NUMBER,
        status: s?.status || null, connected: Boolean(s?.connected), me: s?.me || null, error: s?.error || null,
        groups: counts[n.id] || { reps: 0, warehouses: 0 },
      };
    }),
    error: r.error || null,
  };
}

// الحالة/الربط/الفصل — مشتركة بين صفحة التطبيق (أدمن) ولوحة السوبر أدمن (ماستر)
const numbersHandler = wrap(async (_req, res) => res.json({ success: true, max: MAX_NUMBERS, ...(await numbersWithStatus()) }));
const pairHandler = wrap(async (req, res) => {
  const n = await reqNumber(req);
  await refreshSidecarJids(); // رقم أُضيف والخدمة متوقفة: تُفتح جلسته الآن
  const r = await sidecar('/pair', { method: 'POST', body: { phone: req.body?.phone }, timeoutMs: 30_000, number: n.id });
  if (r.error) return res.status(400).json({ error: r.error });
  res.json({ success: true, pairingCode: r.data?.pairingCode });
});
const logoutHandler = wrap(async (req, res) => {
  const n = await reqNumber(req);
  const r = await sidecar('/logout', { method: 'POST', number: n.id });
  if (r.error) return res.status(400).json({ error: r.error });
  res.json({ success: true });
});

adminRouter.get('/numbers', requireAdmin, numbersHandler);
adminRouter.post('/numbers/:id/pair', requireAdmin, pairHandler);
adminRouter.post('/numbers/:id/logout', requireAdmin, logoutHandler);

// لوحة السوبر أدمن: الأرقام لكل النظام ⇒ الماستر أدمن فقط (كروابط واتساب)
export const saRouter = Router();
saRouter.use(requireMasterAdmin);
saRouter.get('/numbers', numbersHandler);
saRouter.post('/numbers/:id/pair', pairHandler);
saRouter.post('/numbers/:id/logout', logoutHandler);
saRouter.get('/groups', wrap(async (_req, res) => {
  const r = await liveGroups();
  res.json({ success: true, groups: r.groups, online: r.online, error: r.error });
}));

const cleanLabel = (v) => String(v || '').trim().slice(0, 60);

saRouter.post('/numbers', wrap(async (req, res) => {
  const label = cleanLabel(req.body?.label);
  const purpose = req.body?.purpose;
  if (!label) return res.status(400).json({ error: 'اكتب اسماً للرقم' });
  if (!PURPOSES.includes(purpose)) return res.status(400).json({ error: 'حدّد استعمال الرقم' });
  const numbers = await listNumbers();
  if (numbers.length >= MAX_NUMBERS) return res.status(400).json({ error: `الحد الأعلى ${MAX_NUMBERS} أرقام` });
  const n = await prisma.waGroupNumber.create({ data: { id: Math.max(...numbers.map(x => x.id)) + 1, label, purpose } });
  await refreshSidecarJids();
  res.json({ success: true, number: n });
}));

saRouter.patch('/numbers/:id', wrap(async (req, res) => {
  const n = await reqNumber(req);
  const data = {};
  if (req.body?.label !== undefined) {
    data.label = cleanLabel(req.body.label);
    if (!data.label) return res.status(400).json({ error: 'اكتب اسماً للرقم' });
  }
  if (req.body?.purpose !== undefined) {
    if (!PURPOSES.includes(req.body.purpose)) return res.status(400).json({ error: 'استعمال غير معروف' });
    data.purpose = req.body.purpose;
    // كروب مربوط بالرقم لا يُترك على رقم لم يعد يخدم نوعه
    const stuck = [...(await linkedGroups()).values()].filter(g => g.number === n.id && !serves(data.purpose, g.kind));
    if (stuck.length) return res.status(400).json({ error: `«${n.label}» مسؤول عن ${stuck.length} من ${KIND_LABEL[stuck[0].kind]} — انقلها إلى رقم آخر أولاً` });
  }
  res.json({ success: true, number: await prisma.waGroupNumber.update({ where: { id: n.id }, data }) });
}));

saRouter.delete('/numbers/:id', wrap(async (req, res) => {
  const n = await reqNumber(req);
  if (n.id === PRIMARY_NUMBER) return res.status(400).json({ error: 'الرقم الأساسي لا يُحذف — يمكن فصله فقط' });
  const held = [...(await linkedGroups()).values()].filter(g => g.number === n.id).length;
  if (held) return res.status(400).json({ error: `«${n.label}» مسؤول عن ${held} كروب — انقلها إلى رقم آخر أولاً` });
  const r = await sidecar('/remove', { method: 'POST', number: n.id });
  if (r.error) return res.status(400).json({ error: r.error });
  // صف مذخر ترك قناة الكروب قد يبقى يشير للرقم المحذوف
  await prisma.orderWarehouse.updateMany({ where: { groupNumberId: n.id }, data: { groupNumberId: null } });
  await prisma.waGroupNumber.delete({ where: { id: n.id } });
  res.json({ success: true });
}));

// نقل كل كروبات نوع واحد إلى هذا الرقم: ما هو عضو فيه فقط، والباقي يبقى على رقمه ويُذكر
saRouter.post('/numbers/:id/take', wrap(async (req, res) => {
  const n = await reqNumber(req);
  const kind = req.body?.kind;
  if (!KIND_LABEL[kind]) return res.status(400).json({ error: 'نوع الكروبات غير معروف' });
  if (!serves(n.purpose, kind)) return res.status(400).json({ error: `«${n.label}» غير مخصّص لـ${KIND_LABEL[kind]}` });
  const [live, linked] = await Promise.all([liveGroups(kind), linkedGroups()]);
  if (!live.online.includes(n.id)) return res.status(400).json({ error: `«${n.label}» غير متصل — اربطه أولاً` });
  const member = new Set(live.groups.filter(g => g.numbers.includes(n.id)).map(g => g.jid));
  const others = [...linked].filter(([, g]) => g.kind === kind && g.number !== n.id);
  const move = others.filter(([jid]) => member.has(jid)).map(([jid]) => jid);
  await assignNumber(move, kind, n.id);
  invalidateListenCache();
  await refreshSidecarJids();
  res.json({ success: true, moved: move.length, missing: others.filter(([jid]) => !member.has(jid)).map(([, g]) => g.name) });
}));

// الرقم المسؤول عن كروب مربوط واحد
saRouter.put('/group-number/:jid', wrap(async (req, res) => {
  const jid = String(req.params.jid);
  const g = (await linkedGroups()).get(jid);
  if (!g) return res.status(404).json({ error: 'الكروب غير مربوط' });
  const number = await pickNumberFor(jid, g.kind, Number(req.body?.numberId), { explicit: true });
  await assignNumber([jid], g.kind, number);
  invalidateListenCache();
  await refreshSidecarJids();
  res.json({ success: true, number });
}));

// ─── نوع كل كروب: مذخر (من التطبيق) أو مندوبين بقراءة صامتة (هنا) ────────────

saRouter.get('/links', async (_req, res) => {
  const [links, wh, pending] = await Promise.all([
    prisma.waGroupLink.findMany({ include: { user: { select: { id: true, username: true, displayName: true, role: true } } }, orderBy: { id: 'asc' } }),
    prisma.orderWarehouse.findMany({ where: { channel: 'group', groupJid: { not: null } }, select: { groupJid: true, name: true, groupSendOn: true, groupReadOn: true } }),
    // طلبيات الكروب التي لم تُراجَع بعد — بعد التحويل قد تكون عند أكثر من مدير
    prisma.pendingBotOrder.groupBy({ by: ['chatId', 'userId'], where: { source: LISTEN_SOURCE }, _count: { _all: true } }),
  ]);
  const numberByJid = Object.fromEntries([...await linkedGroups()].map(([jid, g]) => [jid, g.number]));
  const warehouses = {};
  const warehouseSwitches = {}; // jid → { send, read } (كروب = مذخر واحد عادةً؛ أي مذخر شغّال ⇒ شغّال)
  for (const w of wh) {
    (warehouses[w.groupJid] ||= []).push(w.name);
    const sw = (warehouseSwitches[w.groupJid] ||= { send: false, read: false });
    sw.send ||= w.groupSendOn !== false;
    sw.read ||= w.groupReadOn !== false;
  }
  const names = new Map((await prisma.user.findMany({
    where: { id: { in: [...new Set(pending.map(p => p.userId))] } }, select: { id: true, username: true, displayName: true },
  })).map(u => [u.id, u.displayName?.trim() || u.username]));
  const pendingByJid = {};
  for (const p of pending) (pendingByJid[p.chatId] ||= []).push({ userId: p.userId, name: names.get(p.userId) || `#${p.userId}`, count: p._count._all });
  // المحافظات للاختيار + ما يُفهم من اسم كل كروب (يُستعمل ما دامت محافظته غير معيَّنة)
  const provinces = await prisma.province.findMany({ select: { id: true, name: true }, orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }] });
  const titleProvince = {};
  for (const l of links) titleProvince[l.jid] = l.name ? await provinceFromTitle(l.name).catch(() => null) : null;
  res.json({ success: true, links, provinces, titleProvince, numberByJid, warehouses, warehouseSwitches, pending: pendingByJid, retrying: listRetryingByJid() });
});

// ─── كروب مذخر من نفس الصفحة: نوع كل كروب يُحدَّد عند إضافة الرقم له ─────────
// (طلب صاحب المشروع 2026-11-10) — كان الربط فقط من «إرسال للمذاخر» ← المذاخر.

/** كل مذاخر الدليل (ماستر أدمن) لاختيار مذخر الكروب. */
saRouter.get('/warehouses', async (_req, res) => {
  const rows = await prisma.orderWarehouse.findMany({
    select: { id: true, name: true, province: true, phone: true, waId: true, groupLink: true, handle: true, channel: true, groupJid: true, groupName: true, groupSendOn: true, groupReadOn: true, waLastInboundAt: true, createdById: true },
    orderBy: { name: 'asc' }, take: 3000,
  });
  const owners = new Map((await prisma.user.findMany({
    where: { id: { in: [...new Set(rows.map(r => r.createdById))] } }, select: { id: true, username: true, displayName: true },
  })).map(u => [u.id, u.displayName?.trim() || u.username]));
  res.json({
    success: true,
    channels: { cloud: whatsappEnabled(), groups: groupsConfigured() },
    warehouses: rows.map(r => ({ ...r, hasPhone: Boolean(normalizeWaId(r.waId || r.phone)), botVia: warehouseBotVia(r), owner: owners.get(r.createdById) || null })),
  });
});

// لوحة الماستر «المذاخر والبوت»: قناة كل مذخر + مفتاح الإرسال الآلي (groupSendOn لأي قناة)
saRouter.patch('/warehouses/:id', wrap(async (req, res) => {
  const w = await prisma.orderWarehouse.findUnique({ where: { id: Number(req.params.id) || 0 } });
  if (!w) return res.status(404).json({ error: 'المذخر غير موجود' });
  const { channel, sendOn } = req.body || {};
  const data = {};
  if (channel !== undefined) {
    if (!['cloud', 'group', 'manual'].includes(channel)) return res.status(400).json({ error: 'قناة غير معروفة' });
    if (channel === 'group' && !w.groupJid) return res.status(400).json({ error: 'هذا المذخر بلا كروب — اربطه بكروبه من «رقم الكروبات» أولاً' });
    if (channel === 'cloud' && !normalizeWaId(w.waId || w.phone)) return res.status(400).json({ error: 'هذا المذخر بلا رقم واتساب — أضف رقمه من «طلبيات المذاخر» ← المذاخر' });
    data.channel = channel;
    // ربما تغيّر استعمال رقمه وهو على قناة أخرى
    if (channel === 'group') data.groupNumberId = await pickNumberFor(w.groupJid, 'warehouses', w.groupNumberId || PRIMARY_NUMBER);
  }
  if (typeof sendOn === 'boolean') data.groupSendOn = sendOn;
  if (!Object.keys(data).length) return res.status(400).json({ error: 'لا تغيير' });
  const u = await prisma.orderWarehouse.update({ where: { id: w.id }, data });
  // قراءة الكروب تتبع القناة (الكروب يُقرأ فقط لمذخر قناته group)
  if (data.channel !== undefined && w.groupJid) refreshSidecarJids();
  res.json({ success: true, channel: u.channel, groupSendOn: u.groupSendOn, botVia: warehouseBotVia(u) });
}));

/** المذخر الذي فقد كروبه يعود لرقم البوت الرسمي إن كان له رقم، وإلا يدوي. */
const unlinkWarehouseGroup = (where) => prisma.$transaction(async (tx) => {
  const ws = await tx.orderWarehouse.findMany({ where, select: { id: true, phone: true } });
  for (const w of ws) {
    await tx.orderWarehouse.update({ where: { id: w.id }, data: { groupJid: null, groupName: null, groupNumberId: null, groupReadOn: true, channel: String(w.phone || '').trim() ? 'cloud' : 'manual' } });
  }
  return ws.length;
});

saRouter.put('/warehouse-link', wrap(async (req, res) => {
  const { jid, groupName, warehouseId, numberId } = req.body || {};
  if (!/@g\.us$/.test(String(jid || ''))) return res.status(400).json({ error: 'معرّف كروب غير صالح' });
  const w = await prisma.orderWarehouse.findUnique({ where: { id: Number(warehouseId) || 0 }, select: { id: true, name: true, groupJid: true } });
  if (!w) return res.status(400).json({ error: 'اختر المذخر' });
  // كروب المندوبين لا يصير كروب مذخر بصمت (هناك يقرأ فقط وهنا يرسل)
  const listen = await prisma.waGroupLink.findUnique({ where: { jid: String(jid) }, select: { id: true } });
  if (listen) return res.status(400).json({ error: 'هذا الكروب مربوط ككروب مندوبين (قراءة صامتة) — ألغِ ذلك أولاً' });
  // بلا اختيار: يبقى رقم الكروب الحالي، وإلا رقم مخصّص للمذاخر وعضو في الكروب
  const current = (await linkedGroups()).get(String(jid))?.number;
  const groupNumberId = await pickNumberFor(String(jid), 'warehouses', Number(numberId) || current || null, { explicit: Boolean(numberId) });
  // كروب واحد = مذخر واحد: من كان مربوطاً بهذا الكروب يُفصل
  await unlinkWarehouseGroup({ groupJid: String(jid), id: { not: w.id } });
  await prisma.orderWarehouse.update({
    where: { id: w.id },
    // ربط جديد يبدأ والمفتاحان شغّالان
    data: { channel: 'group', groupJid: String(jid), groupName: String(groupName || '').trim().slice(0, 120) || null, groupNumberId, groupSendOn: true, groupReadOn: true },
  });
  refreshSidecarJids();
  res.json({ success: true, previousGroup: w.groupJid && w.groupJid !== String(jid) ? w.groupJid : null });
}));

// مفتاحا كروب المذخر بلا فصل: send = إرسال الطلبيات عبر البوت، read = قراءة الفواتير/الردود وربطها
saRouter.patch('/warehouse-link/:jid', async (req, res) => {
  const { send, read } = req.body || {};
  const data = {
    ...(typeof send === 'boolean' ? { groupSendOn: send } : {}),
    ...(typeof read === 'boolean' ? { groupReadOn: read } : {}),
  };
  if (!Object.keys(data).length) return res.status(400).json({ error: 'لا تغيير' });
  const r = await prisma.orderWarehouse.updateMany({ where: { groupJid: String(req.params.jid), channel: 'group' }, data });
  if (!r.count) return res.status(404).json({ error: 'الكروب غير مربوط بمذخر' });
  if (data.groupReadOn !== undefined) refreshSidecarJids();
  res.json({ success: true });
});

saRouter.delete('/warehouse-link/:jid', async (req, res) => {
  const n = await unlinkWarehouseGroup({ groupJid: String(req.params.jid) });
  refreshSidecarJids();
  res.json({ success: true, unlinked: n });
});

// «وين راح تروح البيانات؟» للحساب المختار قبل الحفظ — نفس القواعد الفعلية:
// مفتاح «فواتير البوت ← اللكوديشن»، تحويل الأسطر لمدراء الايتمات، والملف المشترك.
saRouter.get('/destination', async (req, res) => {
  const user = await prisma.user.findUnique({
    where: { id: Number(req.query.userId) || 0 },
    select: { id: true, username: true, displayName: true, role: true, officeId: true, isActive: true, permissions: true },
  });
  if (!user) return res.status(404).json({ error: 'الحساب غير موجود' });
  const nameOf = (u) => u?.displayName?.trim() || u?.username || '';
  const [office, owners, condOwnerId] = await Promise.all([
    user.officeId != null ? prisma.scientificOffice.findUnique({ where: { id: user.officeId }, select: { name: true } }) : null,
    loadItemOwnerManagers(user.officeId).catch(() => new Map()),
    resolveSharedConditionOwner(user),
  ]);
  const managers = new Map();
  for (const o of owners.values()) {
    if (o.managerId === user.id) continue;
    const m = managers.get(o.managerId) || { id: o.managerId, name: o.managerName, company: o.companyName, items: 0 };
    m.items++;
    managers.set(o.managerId, m);
  }
  const [condOwner, condFile] = await Promise.all([
    prisma.user.findUnique({ where: { id: condOwnerId }, select: { username: true, displayName: true } }),
    prisma.uploadedFile.findFirst({
      where: { userId: condOwnerId, isCumulative: true, mergeGroup: { endsWith: `|${CONDITION_VARIANT}` } },
      select: { id: true, originalName: true, _count: { select: { sales: true } } }, orderBy: { id: 'asc' },
    }),
  ]);
  res.json({
    success: true,
    reviewer: { id: user.id, name: nameOf(user), role: user.role, isActive: user.isActive },
    office: office?.name || null,
    conditionOn: userFeatureOn(user, BOT_TO_CONDITION),
    ownItems: [...owners.values()].filter(o => o.managerId === user.id).length,
    managers: [...managers.values()].sort((a, b) => b.items - a.items),
    conditionFile: {
      ownerName: nameOf(condOwner),
      id: condFile?.id ?? null,
      name: condFile?.originalName ?? null,
      rows: condFile?._count.sales ?? 0,
    },
  });
});

saRouter.put('/links', wrap(async (req, res) => {
  const { jid, name, userId, numberId: wantNumber, orderTextMode, isActive, allowedSenders, aiMode, imageMode, provinceId } = req.body || {};
  if (aiMode !== undefined && !pickAiMode(aiMode)) return res.status(400).json({ error: 'وضع التحليل غير صالح' });
  if (imageMode !== undefined && !pickImageMode(imageMode)) return res.status(400).json({ error: 'وضع تحليل الصور غير صالح' });
  let senders;
  if (allowedSenders !== undefined) {
    if (allowedSenders !== null && !Array.isArray(allowedSenders)) return res.status(400).json({ error: 'قائمة الأشخاص غير صالحة' });
    // رقم مكتوب يدوياً (0770…) يُوحَّد؛ «lid:…» من قائمة من كتب في الكروب يبقى كما هو
    senders = [...new Set((allowedSenders || []).map(v => {
      const s = String(v || '').trim();
      return s.startsWith('lid:') ? (/^lid:\d+$/.test(s) ? s : null) : (normalizeWaId(s) || null);
    }).filter(Boolean))].slice(0, 100);
  }
  if (!/@g\.us$/.test(String(jid || ''))) return res.status(400).json({ error: 'معرّف كروب غير صالح' });
  // null = بلا تعيين (تُفهم من اسم الكروب)
  if (provinceId != null && !(await prisma.province.findUnique({ where: { id: Number(provinceId) || 0 }, select: { id: true } }))) {
    return res.status(400).json({ error: 'المحافظة غير موجودة' });
  }
  const mode = orderTextMode === undefined ? undefined : String(orderTextMode);
  if (mode !== undefined && !ORDER_TEXT_MODES.includes(mode)) return res.status(400).json({ error: 'وضع القراءة غير صالح' });
  const used = await prisma.orderWarehouse.findFirst({ where: { channel: 'group', groupJid: String(jid) }, select: { name: true } });
  if (used) return res.status(400).json({ error: `هذا الكروب مربوط بمذخر «${used.name}» — افصله أولاً («فصل المذخر»)` });
  const existing = await prisma.waGroupLink.findUnique({ where: { jid: String(jid) } });
  const uid = userId === undefined ? existing?.userId : Number(userId);
  if (!uid) return res.status(400).json({ error: 'اختر الحساب الذي تُسجَّل عليه المبيعات' });
  const user = await prisma.user.findUnique({ where: { id: uid }, select: { id: true } });
  if (!user) return res.status(400).json({ error: 'الحساب غير موجود' });
  // رقم القراءة: عند الربط الأول أو باختيار صريح فقط — تعديل بقية الإعدادات لا ينقله
  const numberId = wantNumber || !existing
    ? await pickNumberFor(String(jid), 'reps', Number(wantNumber) || null, { explicit: Boolean(wantNumber) })
    : undefined;
  const data = {
    userId: uid,
    ...(numberId ? { numberId } : {}),
    ...(provinceId !== undefined ? { provinceId: provinceId == null ? null : Number(provinceId) } : {}),
    ...(name !== undefined ? { name: String(name || '').slice(0, 200) || null } : {}),
    ...(mode !== undefined ? { orderTextMode: mode } : {}),
    ...(aiMode !== undefined ? { aiMode: pickAiMode(aiMode) } : {}),
    ...(imageMode !== undefined ? { imageMode: pickImageMode(imageMode) } : {}),
    ...(isActive !== undefined ? { isActive: Boolean(isActive) } : {}),
    ...(senders !== undefined ? { allowedSenders: senders.length ? senders : Prisma.DbNull } : {}),
  };
  const link = await prisma.waGroupLink.upsert({ where: { jid: String(jid) }, create: { jid: String(jid), ...data }, update: data });
  invalidateListenCache();
  refreshSidecarJids();
  res.json({ success: true, link });
}));

saRouter.delete('/links/:jid', async (req, res) => {
  await prisma.waGroupLink.deleteMany({ where: { jid: String(req.params.jid) } });
  invalidateListenCache();
  refreshSidecarJids();
  res.json({ success: true });
});
