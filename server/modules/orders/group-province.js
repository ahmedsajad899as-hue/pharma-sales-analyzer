// ════════════════════════════════════════════════════════════════════════════
// group-province.js — محافظة كروب المندوبين (2026-12-25).
//
// كروب «مكتب النسق سماوة»: «المثنى» محافظة وحيّ في النجف معاً، فاقتُرح مندوبو النجف وكاد المبيع
// يُحفظ على حيّ النجف. صاحب المشروع: كل كروب يُعيَّن لمحافظة من «رقم الكروبات» (السوبر أدمن)،
// وطلبياته تُسجَّل لها ومندوبوها فقط يظهرون. المحافظة تُمرَّر **بالمعرّف** في كل المسار:
//   قراءة الرسالة (bot-order-flow) ← فتح المراجعة وتعديلها (orders.service) ← الحفظ (sales.controller).
// كروب لم يُعيَّن بعد: المحافظة التي يسمّيها اسمه، وإلا null (القواعد العامة).
// ════════════════════════════════════════════════════════════════════════════

import prisma from '../../lib/prisma.js';
import { normalizeArabic } from '../../lib/itemResolver.js';
import { loadPlaces, groupProvince } from './canonical-header.js';
import { pendingVisibleWhere } from './orders.service.js';

export const BAGHDAD = 'بغداد';
const strictKey = (s) => normalizeArabic(String(s ?? '')).toLowerCase();

/**
 * محافظة كروب مندوبين. link اختياري (يُقرأ بالـjid إن غاب)؛ محادثة ليست كروب واتساب ⇒ null.
 * @returns {Promise<{ id:number, name:string, explicit:boolean }|null>}
 */
export async function groupProvinceOf({ chatId, chatTitle = null, link = undefined }) {
  if (!/@g\.us$/.test(String(chatId ?? ''))) return null;
  try {
    const l = link !== undefined ? link
      : await prisma.waGroupLink.findUnique({ where: { jid: String(chatId) }, select: { provinceId: true, name: true } });
    const places = await loadPlaces();
    const set = l?.provinceId != null ? places.byId.get(l.provinceId) : null;
    if (set) return { id: set.id, name: set.name, explicit: true };
    const byTitle = groupProvince(chatTitle || l?.name, places);
    return byTitle ? { id: byTitle.id, name: byTitle.name, explicit: false } : null;
  } catch (e) {
    console.error('[orders] محافظة الكروب:', e?.message);
    return null;
  }
}

/** المحافظة التي يسمّيها اسم الكروب — لعرضها في صفحة الكروبات قبل التعيين. */
export async function provinceFromTitle(title) {
  const p = groupProvince(title, await loadPlaces());
  return p ? { id: p.id, name: p.name } : null;
}

/**
 * منطقة في المراجعة أو الحفظ: هل تبقى الطلبية لمحافظة الكروب؟ القراءة الآلية تكتب اسم محافظة
 * الكروب دائماً، فمنطقة/محافظة معروفة خارجها = تغيير متعمَّد من المراجِع ويُحترم. نقي.
 */
export function staysInGroupProvince(areaText, province, places) {
  if (!province) return false;
  const k = strictKey(areaText);
  if (!k) return province.name !== BAGHDAD;
  const named = places.strict.get(k);
  const inAreas = places.areaProv.get(k);
  if (named?.id === province.id || inAreas?.has(province.id)) return true;
  if (named || inAreas?.size) return false;
  return province.name !== BAGHDAD; // نص غير معروف: كروب محافظة ⇒ محافظته؛ بغداد تطلب منطقة
}

/** محافظة صفّ عدّله المراجِع (بطاقة طلبية كروب)، أو null إن نقلها خارج محافظة الكروب. */
export async function reviewProvince(userId, pendingOrderId, areaText) {
  const id = Number(pendingOrderId);
  if (!Number.isInteger(id) || id <= 0) return null;
  const order = await prisma.pendingBotOrder.findFirst({
    where: { AND: [await pendingVisibleWhere(userId), { id }] }, select: { chatId: true, chatTitle: true },
  });
  const province = order ? await groupProvinceOf(order) : null;
  return province && staysInGroupProvince(areaText, province, await loadPlaces()) ? province : null;
}

/**
 * قبل حفظ اللكوديشن: صفوف طلبيات الكروب تحمل محافظة كروبها، فتُحفظ «المثنى» على محافظة المثنى
 * لا على حيّ النجف. لا يكتب فوق محافظة موجودة ولا فوق منطقة اختارها المراجِع خارجها. لا يرمي.
 */
export async function stampGroupProvinces(rows, reviewerId, orderIds = []) {
  try {
    const idOf = (r) => Number(r?.pendingOrderId) || (orderIds.length === 1 ? Number(orderIds[0]) : 0);
    const ids = [...new Set((rows || []).map(idOf).filter(n => Number.isInteger(n) && n > 0))];
    if (!ids.length || !reviewerId) return 0;
    const orders = await prisma.pendingBotOrder.findMany({
      where: { AND: [await pendingVisibleWhere(reviewerId), { id: { in: ids } }] }, select: { id: true, chatId: true, chatTitle: true },
    });
    const byOrder = new Map();
    for (const o of orders) byOrder.set(o.id, await groupProvinceOf(o));
    const places = await loadPlaces();
    let n = 0;
    for (const r of rows) {
      const p = byOrder.get(idOf(r));
      if (!p || String(r.province ?? '').trim() || !staysInGroupProvince(r.area, p, places)) continue;
      r.province = p.name; n++;
    }
    return n;
  } catch (e) {
    console.error('[orders] محافظة الكروب عند الحفظ:', e?.message);
    return 0;
  }
}
