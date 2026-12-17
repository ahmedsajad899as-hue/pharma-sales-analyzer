/**
 * المشترك بين خدمات «قاعدة الزبائن».
 * القاعدة واحدة لكل المكاتب: الأسماء والمواقع والأطباء مشتركة، أما المبيعات والزيارات
 * وملاحظات المندوبين فتبقى لنطاق من يفتحها.
 *
 * ctx = { sa, role, userId, officeId } — sa بلا officeId = كل المكاتب.
 */
import prisma from '../../lib/prisma.js';
import { loadClientRegistry, invalidateClientRegistry, officeUserIds } from '../../lib/clientRegistry.js';
import { clientNameKey, decisionSlot, resolveClient } from '../../lib/clientMatch.js';
import { accountSales, pairKey, pickSalesAccount } from './client-registry.activity.js';

export class ClientError extends Error {
  constructor(message, status = 400) { super(message); this.status = status; }
}
export const KINDS = new Set(['pharmacy', 'hospital', 'other']);
export const clean = (v, max = 160) => { const s = String(v ?? '').replace(/\s+/g, ' ').trim(); return s ? s.slice(0, max) : null; };
export const intIds = (v) => (Array.isArray(v) ? v.map(Number).filter(Number.isInteger) : []);

/** مُطابِق بذاكرة لكل (اسم، منطقة): المصادر كلها تسأل عن الأسماء نفسها */
export function makeResolver(reg, officeId) {
  const memo = new Map();
  return (name, areaName) => {
    const k = pairKey(name, areaName);
    let v = memo.get(k);
    if (!v) { v = resolveClient(reg.index, name, reg.refOf(areaName), officeId ?? 0); memo.set(k, v); }
    return v;
  };
}

const CHANNELS = ['office', 'mercato', 'condition', 'returns'];
export const emptyStat = () => ({ n: 0, qty: 0, iqd: 0 });
/** يجمع قنوات مجموعة مبيعات في مجموع صافٍ (الإرجاع يُطرح) */
export function addNet(t, g) {
  for (const ch of CHANNELS) {
    const c = g.ch[ch];
    if (!c) continue;
    const sign = ch === 'returns' ? -1 : 1;
    t.n += c.n; t.qty += sign * c.qty; t.iqd += sign * c.iqd;
  }
}
export const readSales = async (account) => (account ? accountSales(account.id) : { rows: [], undatedDropped: 0 });

// ─── النطاق: مبيعات وزيارات مَن؟ ────────────────────────────────
/** مدير الشركة: هو وفريقه (التيم ليدر ومندوبوه) */
async function teamUserIds(userId) {
  const ids = new Set([userId]);
  let level = [userId];
  for (let i = 0; i < 2 && level.length; i++) {
    const rows = await prisma.userManagerAssignment.findMany({ where: { managerId: { in: level } }, select: { userId: true } });
    level = rows.map(r => r.userId).filter(id => !ids.has(id));
    level.forEach(id => ids.add(id));
  }
  return [...ids];
}
async function officeScope(officeId, userId = null) {
  const [userIds, account] = await Promise.all([officeUserIds(officeId), pickSalesAccount(officeId, userId)]);
  return { key: `o${officeId}`, officeId, userIds, account, orderWhere: { officeId } };
}
/** @returns {Promise<Array<{key, officeId, userIds, account, orderWhere}>>} */
export async function scopesOf(ctx) {
  if (ctx.role === 'company_manager') {
    const [userIds, account] = await Promise.all([teamUserIds(ctx.userId), pickSalesAccount(ctx.officeId, ctx.userId, true)]);
    return [{ key: `m${ctx.userId}`, officeId: ctx.officeId, userIds, account, orderWhere: { createdById: { in: userIds } } }];
  }
  if (ctx.officeId) return [await officeScope(ctx.officeId, ctx.userId)];
  const offices = await prisma.scientificOffice.findMany({ select: { id: true }, orderBy: { id: 'asc' } });
  return Promise.all(offices.map(o => officeScope(o.id)));
}
export const accountsOf = (scopes) => scopes.map(s => s.account).filter(Boolean);

// ─── الحفظ ──────────────────────────────────────────────────────
export async function getClient(id) {
  const c = await prisma.registeredClient.findFirst({ where: { id: Number(id) || 0, status: { not: 'removed' } } });
  if (!c) throw new ClientError('الزبون غير موجود', 404);
  return c;
}
/** كل تغيير على القاعدة المشتركة يُسجَّل باسم صاحبه ليتراجع عنه السوبر أدمن */
export const logChange = (ctx, data) =>
  prisma.registeredClientLog.create({ data: { userId: ctx.userId, ...data, title: String(data.title).slice(0, 300) } });

/** يحفظ قرار «هذا الاسم بهذه المنطقة = هذا الزبون» ويستبدل قراراً سابقاً لنفس الاسم. @returns مواضع القرارات */
export async function saveNames(reg, userId, rows) {
  const data = new Map();
  for (const { name, areaName, clientId, officeId = 0 } of rows) {
    const rawName = clean(name), area = clean(areaName, 120);
    const nameKey = rawName && clientNameKey(rawName);
    if (!nameKey) throw new ClientError('هذا الاسم عام ولا يحدد زبوناً بعينه');
    const areaKey = reg.refOf(area).key;
    data.set(decisionSlot(officeId, nameKey, areaKey), { officeId: officeId || 0, nameKey, areaKey, rawName, areaName: area, clientId, createdById: userId });
  }
  const list = [...data.values()];
  for (let i = 0; i < list.length; i += 500) {
    const part = list.slice(i, i + 500);
    await prisma.$transaction([
      prisma.registeredClientName.deleteMany({ where: { OR: part.map(d => ({ officeId: d.officeId, nameKey: d.nameKey, areaKey: d.areaKey })) } }),
      prisma.registeredClientName.createMany({ data: part, skipDuplicates: true }),
    ]);
  }
  return list.map(({ officeId, nameKey, areaKey }) => ({ officeId, nameKey, areaKey }));
}

/**
 * لمن يسري القرار؟ للجميع (0) حين تحدد المنطقة مكاناً؛ وللمكتب وحده حين لا تحدده
 * («النور — بغداد» قد تكون صيدلية أخرى في كل مكتب) أو حين يستثني مكتبٌ اسماً.
 */
export function decisionOffice(ctx, reg, { areaName, clientId, officeId }) {
  const vague = reg.refOf(clean(areaName, 120)).vague;
  if (ctx.sa) return Number(officeId) || (vague ? ctx.officeId ?? 0 : 0);
  return clientId == null || vague ? ctx.officeId ?? 0 : 0;
}

export { prisma, loadClientRegistry, invalidateClientRegistry };
