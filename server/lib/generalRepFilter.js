// ─── «المندوب العام» — إخفاء مبيعه وارجاعه عن مدراء الشركات في «التحليل الشامل» ───
// ملف المكتب يحمل في عمود «المندوب» قيمة «المندوب العام» لطلبيات لا يملكها مندوب بعينه.
// صاحب الملف (موظف المكتب) يقرّر من صفحة «المندوبين العلميين» إن كان هذا المبيع يُحسب
// لمدراء الشركات. الافتراضي: مخفي (User.showGeneralRepSales = false).
// يُطبَّق فقط حين يكون المُشاهِد مدير شركة — صاحب الملف نفسه يرى ملفه كاملاً.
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
 * معرّفات صفوف «المندوب العام» التي تُستبعد لهذا المُشاهِد، أو [] إن لا استبعاد.
 * المُشاهِد مدير شركة + أحد أصحاب الملفات (غيره) لم يُفعّل الإظهار.
 */
export async function generalRepIdsToExclude(fileIds, viewerId, viewerRole) {
  if (viewerRole !== 'company_manager' || !fileIds?.length) return [];
  const owners = await prisma.uploadedFile.findMany({
    where: { id: { in: fileIds }, NOT: { userId: viewerId } },
    select: { user: { select: { showGeneralRepSales: true } } },
  });
  if (!owners.some(f => f.user && !f.user.showGeneralRepSales)) return [];
  const candidates = await prisma.medicalRepresentative.findMany({
    where: { name: { contains: 'العام' } },
    select: { id: true, name: true },
  });
  return candidates.filter(r => isGeneralRepName(r.name)).map(r => r.id);
}
