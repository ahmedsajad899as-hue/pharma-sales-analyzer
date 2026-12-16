// ════════════════════════════════════════════════════════════════════════════
// wa-groups.numbers.js — «أرقام الكروبات»: عدة شرائح في خدمة wa-groups (2026-12-16).
//
//  • WaGroupNumber.purpose = ما يُسمح للرقم بخدمته: reps | warehouses | both.
//  • كل كروب مربوط يحمل رقمه المسؤول صراحةً (WaGroupLink.numberId أو
//    OrderWarehouse.groupNumberId، null = الأساسي). لا توزيع تلقائي: إضافة رقم أو
//    تغيير غرضه لا ينقل كروباً من تلقاء نفسه، فلا ينقطع كروب يعمل.
//  • كروب واحد = رقم مسؤول واحد ⇒ لا تُقرأ الرسالة مرتين ولو كان الرقمان فيه.
// ════════════════════════════════════════════════════════════════════════════

import prisma from '../../lib/prisma.js';
import { AppError } from '../../middleware/errorHandler.js';
import { sidecar } from './wa-groups.client.js';

const badRequest = (msg) => new AppError(msg, 400, 'WA_NUMBER');

export const PRIMARY_NUMBER = 1;
export const PURPOSES = ['both', 'reps', 'warehouses'];
export const MAX_NUMBERS = 5; // ذاكرة السيرفر محدودة
export const KIND_LABEL = { reps: 'كروبات المندوبين', warehouses: 'كروبات المذاخر' };

/** هل يُسمح لرقم بهذا الغرض بخدمة كروب من هذا النوع؟ kind: reps | warehouses */
export const serves = (purpose, kind) => purpose === 'both' || purpose === kind;

export const refreshSidecarJids = () => sidecar('/refresh-known', { method: 'POST', timeoutMs: 5000 }).catch(() => {});

/** الأرقام المسجّلة، والأساسي موجود دائماً. */
export async function listNumbers() {
  const rows = await prisma.waGroupNumber.findMany({ orderBy: { id: 'asc' } });
  if (rows.some(r => r.id === PRIMARY_NUMBER)) return rows;
  const primary = await prisma.waGroupNumber.upsert({
    where: { id: PRIMARY_NUMBER }, create: { id: PRIMARY_NUMBER, label: 'الرقم الأساسي', purpose: 'both' }, update: {},
  });
  return [primary, ...rows];
}

/**
 * يجمع كروبات كل الأرقام في قائمة واحدة: الكروب مرة واحدة مع أرقامه الأعضاء فيه.
 * @param {{ number: number, groups: {jid,name,size}[] }[]} perNumber
 */
export function mergeGroups(perNumber) {
  const byJid = new Map();
  for (const { number, groups } of perNumber) {
    for (const g of groups || []) {
      const cur = byJid.get(g.jid);
      if (cur) cur.numbers.push(number);
      else byJid.set(g.jid, { ...g, numbers: [number] });
    }
  }
  return [...byJid.values()].sort((a, b) => String(a.name).localeCompare(String(b.name), 'ar'));
}

/** كروبات الأرقام من واتساب مباشرة. error فقط إن لم ينجح أي رقم. */
export async function liveGroups(kind = null) {
  const numbers = (await listNumbers()).filter(n => !kind || serves(n.purpose, kind));
  const res = await Promise.all(numbers.map(async n => ({ number: n.id, r: await sidecar('/groups', { number: n.id }) })));
  const ok = res.filter(x => !x.r.error);
  return {
    groups: mergeGroups(ok.map(x => ({ number: x.number, groups: x.r.data?.groups }))),
    online: ok.map(x => x.number),
    error: ok.length ? null : (res[0]?.r.error || 'لا رقم مخصّص لهذا النوع من الكروبات'),
  };
}

/**
 * اختيار الرقم المسؤول (نقي): الرقم الحالي إن صلح، وإلا العضو المؤكَّد قبل غير المتصل
 * (عضويته مجهولة)، ثم المخصّص للنوع قبل المشترك، ثم الأقدم.
 * @param {number[]} members أرقامنا الأعضاء في الكروب  @param {number[]} online الأرقام المتصلة
 * @returns {number|null}
 */
export function chooseNumber(numbers, kind, { members, online, preferred = null }) {
  const ok = numbers.filter(n => serves(n.purpose, kind) && (members.includes(n.id) || !online.includes(n.id)));
  if (preferred && ok.some(n => n.id === preferred)) return preferred;
  ok.sort((a, b) => members.includes(b.id) - members.includes(a.id) || (a.purpose === 'both') - (b.purpose === 'both') || a.id - b.id);
  return ok[0]?.id ?? null;
}

/**
 * الرقم المسؤول عن كروب عند ربطه. explicit = اختاره المستخدم بعينه ⇒ يُرفض إن لم يصلح
 * بدل أن يُبدَّل بصمت.
 */
export async function pickNumberFor(jid, kind, preferred = null, { explicit = false } = {}) {
  const numbers = await listNumbers();
  const want = preferred ? numbers.find(n => n.id === Number(preferred)) : null;
  if (explicit) {
    if (!want) throw badRequest('رقم الكروبات غير موجود');
    if (!serves(want.purpose, kind)) throw badRequest(`«${want.label}» غير مخصّص لـ${KIND_LABEL[kind]} — غيّر استعماله أولاً`);
  }
  const live = await liveGroups(kind);
  const g = live.groups.find(x => x.jid === jid);
  if (explicit) {
    if (!live.online.includes(want.id)) throw badRequest(`«${want.label}» غير متصل — اربطه أولاً`);
    if (!g?.numbers.includes(want.id)) throw badRequest(`«${want.label}» ليس عضواً في هذا الكروب — أضفه إليه أولاً`);
    return want.id;
  }
  const picked = chooseNumber(numbers, kind, { members: g?.numbers || [], online: live.online, preferred: want?.id });
  if (!picked) throw badRequest(`لا يوجد رقم مخصّص لـ${KIND_LABEL[kind]} في هذا الكروب`);
  return picked;
}

/** الكروبات المربوطة: jid → { number, kind }. كروب المذخر الواحد قد يحمله أكثر من صف. */
export async function linkedGroups() {
  const [wh, reps] = await Promise.all([
    prisma.orderWarehouse.findMany({
      where: { channel: 'group', groupJid: { not: null } }, orderBy: { id: 'asc' },
      select: { groupJid: true, groupName: true, name: true, groupNumberId: true, groupReadOn: true },
    }),
    prisma.waGroupLink.findMany({ select: { jid: true, name: true, numberId: true, isActive: true } }),
  ]);
  const out = new Map();
  for (const w of wh) {
    const cur = out.get(w.groupJid);
    if (cur) cur.read ||= w.groupReadOn;
    else out.set(w.groupJid, { number: w.groupNumberId || PRIMARY_NUMBER, kind: 'warehouses', name: w.groupName || w.name, read: w.groupReadOn });
  }
  for (const l of reps) out.set(l.jid, { number: l.numberId || PRIMARY_NUMBER, kind: 'reps', name: l.name || l.jid, read: l.isActive });
  return out;
}

/** يجعل الرقم مسؤولاً عن كروبات مربوطة من نوع واحد. */
export async function assignNumber(jids, kind, number) {
  if (!jids.length) return;
  if (kind === 'warehouses') await prisma.orderWarehouse.updateMany({ where: { groupJid: { in: jids } }, data: { groupNumberId: number } });
  else await prisma.waGroupLink.updateMany({ where: { jid: { in: jids } }, data: { numberId: number } });
}
