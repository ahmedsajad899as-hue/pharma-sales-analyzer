// ─── «المندوب العام» — لا يُنسَب لأي مدير شركة في «التحليل الشامل» ───
// ملف المكتب يحمل في عمود «المندوب» قيمة «المندوب العام» لطلبيات لا يملكها مندوب بعينه.
// صاحب الملف (موظف المكتب) يقرّر من صفحة «المندوبين العلميين» إن كان هذا المبيع يُحسب
// لمدراء الشركات. الافتراضي: لا يُحسب (User.showGeneralRepSales = false) — يُعامَل كايتم غير
// مُسنَد: خارج شريحة كل شركة، داخل «الكل»، وفي «باقي الايتمات» بتبويب المحافظات. لكل المُشاهِدين.
import prisma from './prisma.js';
import { normalizeArabic } from '../modules/sales/sales.repository.js';

const GENERAL_REP_KEY = normalizeArabic('المندوب العام').replace(/\s+/g, '');
export const isGeneralRepName = (name) =>
  normalizeArabic(String(name ?? '')).replace(/\s+/g, '') === GENERAL_REP_KEY;

export async function getShowGeneralRepSales(userId) {
  const u = await prisma.user.findUnique({ where: { id: userId }, select: { showGeneralRepSales: true } });
  return u?.showGeneralRepSales ?? false;
}

export async function setShowGeneralRepSales(userId, show) {
  const u = await prisma.user.update({ where: { id: userId }, data: { showGeneralRepSales: !!show }, select: { showGeneralRepSales: true } });
  return u.showGeneralRepSales;
}

/**
 * معرّفات «المندوب العام» التي لا تُنسَب لأي شركة، أو [] إن فعّل أصحاب الملفات الإظهار.
 */
export async function generalRepIdsToExclude(fileIds) {
  if (!fileIds?.length) return [];
  const owners = await prisma.uploadedFile.findMany({
    where: { id: { in: fileIds } },
    select: { user: { select: { showGeneralRepSales: true } } },
  });
  if (!owners.some(f => f.user && !f.user.showGeneralRepSales)) return [];
  const candidates = await prisma.medicalRepresentative.findMany({
    where: { name: { contains: 'العام' } },
    select: { id: true, name: true },
  });
  return candidates.filter(r => isGeneralRepName(r.name)).map(r => r.id);
}
