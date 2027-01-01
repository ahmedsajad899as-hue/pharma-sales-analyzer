// ════════════════════════════════════════════════════════════════════════════
// orderOrigin.js — من أين جاءت طلبية الكروب المحفوظة؟ (الكروب، المرسل، وقت الوصول، نصّ الرسالة)
// لبطاقات «الطلبيات المكررة»: طلبيتان متطابقتان (زمزم، كربلاء 2026-12-16) لا يُعرف أهما رسالتان
// أم رسالة قُرئت مرتين إلا بهذا. الطلبية المعلَّقة تُحذف بعد حفظها، فالمصدر سجل القراءات
// (InvoiceReadLog.routedTo) عبر رقم الصف التركيبي BOT-<رقم الطلبية>.
// ════════════════════════════════════════════════════════════════════════════

import prisma from './prisma.js';

const DAY = 86400_000;

/** رقم طلبية البوت من BOT-2127، أو null (فاتورة حقيقية أو BOT-VB… من لصق المحادثة). */
export const botOrderIdOf = (invoice) => { const m = /^BOT-(\d+)$/i.exec(String(invoice ?? '').trim()); return m ? Number(m[1]) : null; };

const textKey = (s) => String(s ?? '').replace(/\s+/g, ' ').trim().toLowerCase();

/** نقيّ: ماذا يقول أصل الطلبيتين؟ null حين لا يُعرف أصل إحداهما. */
export function compareOrigins(a, b) {
  if (!a || !b) return null;
  if (a.orderId === b.orderId) return 'same_order';
  if (a.messageId != null && b.messageId != null && String(a.messageId) === String(b.messageId)) return 'same_message';
  if (a.chat && b.chat && textKey(a.chat) !== textKey(b.chat)) return 'other_chat';
  if (a.messageId != null && b.messageId != null) return 'two_messages';
  if (!textKey(a.text) || textKey(a.text) !== textKey(b.text)) return 'other_text';
  // نفس النص والمرسل في نفس اللحظة: لا أحد يكتب طلبيتين خلال 3 ثوان ⇒ الأرجح رسالة واحدة (الياسر 06-12)
  const gap = Math.abs(new Date(a.at).getTime() - new Date(b.at).getTime());
  return textKey(a.sender) === textKey(b.sender) && gap <= 3000 ? 'same_moment' : 'same_text';
}

/** نقيّ: سجلات القراءة ← أصل كل طلبية. القراءة الأحدث لنفس الطلبية تفوز. */
export function originsFromLogs(logs, wanted) {
  const out = new Map();
  for (const l of logs) for (const r of Array.isArray(l.routedTo) ? l.routedTo : []) {
    if (!wanted.has(r?.orderId)) continue;
    out.set(r.orderId, {
      orderId: r.orderId, chat: l.chatTitle || '', sender: l.senderName || '',
      at: l.createdAt, text: String(l.sourceText || '').slice(0, 1500), photo: l.kind === 'photo',
      ...(r.messageId != null ? { messageId: r.messageId } : {}),
    });
  }
  return out;
}

/** يضيف a.origin / b.origin / originNote لبطاقات «داخل اللكوديشن» و«الترانزيت» و«ميركاتو». */
export async function attachOrigins(cases) {
  const wanted = new Set();
  const days = [];
  for (const c of cases) for (const o of [c.a, c.b]) {
    if (!o.orderId) continue;
    wanted.add(o.orderId);
    const t = Date.parse(o.date);
    if (Number.isFinite(t)) days.push(t);
  }
  if (!wanted.size) return cases;
  // تاريخ الطلبية = يوم وصولها غالباً؛ فاتورة بتاريخ أقدم أو أحدث تبقى ضمن الهامش.
  const logs = await prisma.invoiceReadLog.findMany({
    where: { ...(days.length ? { createdAt: { gte: new Date(Math.min(...days) - 5 * DAY) } } : {}) },
    orderBy: { id: 'asc' },
    select: { createdAt: true, kind: true, chatTitle: true, senderName: true, sourceText: true, routedTo: true },
  });
  const by = originsFromLogs(logs, wanted);
  return cases.map(c => {
    const a = by.get(c.a.orderId), b = by.get(c.b.orderId);
    if (!a && !b) return c;
    const note = compareOrigins(a, b);
    return { ...c, a: a ? { ...c.a, origin: a } : c.a, b: b ? { ...c.b, origin: b } : c.b, ...(note ? { originNote: note } : {}) };
  });
}

/** نقيّ: الصفوف التي يُعرض لها «من أضافها»: جانب من ملف اللكوديشن لا أصل له في الكروب. */
export const addedByTargets = (cases) => cases.flatMap(c => [
  [c, 'a'], ...(c.kind === 'self' ? [[c, 'b']] : []), // نظير الترانزيت/ميركاتو صف من ملف مرفوع
]).filter(([c, side]) => c[side].deletable && !c[side].origin && c.lines[0]?.[side]?.id);

/**
 * يضيف addedBy {name, at} لطلبية أُدخلت من التطبيق (لصق أو كتابة يدوية): صاحب الحفظة ووقتها من
 * FileMergeBatch. طلبية الكروب لها «وصلت من» أصلاً. (طلب 2027-01-01: الخضر المركزي)
 */
export async function attachAddedBy(cases) {
  const targets = addedByTargets(cases);
  if (!targets.length) return cases;
  const sales = await prisma.sale.findMany({
    where: { id: { in: [...new Set(targets.map(([c, s]) => c.lines[0][s].id))] }, mergeBatchId: { not: null } },
    select: { id: true, mergeBatchId: true },
  });
  const batches = await prisma.fileMergeBatch.findMany({
    where: { id: { in: [...new Set(sales.map(s => s.mergeBatchId))] } }, select: { id: true, uploadedBy: true, uploadedAt: true },
  });
  const users = await prisma.user.findMany({
    where: { username: { in: [...new Set(batches.map(b => b.uploadedBy).filter(Boolean))] } }, select: { username: true, displayName: true },
  });
  const nameOf = new Map(users.map(u => [u.username, u.displayName?.trim() || u.username]));
  const batchOf = new Map(batches.map(b => [b.id, { name: nameOf.get(b.uploadedBy) || b.uploadedBy || '', at: b.uploadedAt }]));
  const bySale = new Map(sales.map(s => [s.id, batchOf.get(s.mergeBatchId)]));
  const withBy = (c, side) => {
    const by = targets.some(([t, s]) => t === c && s === side) ? bySale.get(c.lines[0][side].id) : null;
    return by ? { ...c[side], addedBy: by } : c[side];
  };
  return cases.map(c => ({ ...c, a: withBy(c, 'a'), b: withBy(c, 'b') }));
}
