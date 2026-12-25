/**
 * اسم الدخول يتبع الاسم الظاهر (طلب 2026-12-25): عند تغيير اسم الحساب يصير username نفس الاسم.
 * username فريد على مستوى النظام؛ الاسم المحجوز لحساب آخر (ولو معطّلاً) يُضاف له رقم «علي حيدر 2».
 */
import prisma from './prisma.js';

export const cleanLoginName = s => String(s ?? '').replace(/\s+/g, ' ').trim();

/** أول اسم غير محجوز: الاسم نفسه ثم «الاسم 2»… (دالة صرفة — isTaken تُمرَّر). */
export async function firstFreeLoginName(name, isTaken) {
  const base = cleanLoginName(name);
  if (!base) return null;
  for (let i = 1; i <= 50; i++) {
    const candidate = i === 1 ? base : `${base} ${i}`;
    if (!(await isTaken(candidate))) return candidate;
  }
  return null;
}

/** اسم الدخول الجديد لحساب تغيّر اسمه الظاهر، أو null إن لم يلزم تغيير. */
export async function loginNameForRename(userId, newName, currentUsername) {
  const next = await firstFreeLoginName(newName, async (candidate) => !!(await prisma.user.findFirst({
    where: { username: { equals: candidate, mode: 'insensitive' }, id: { not: userId } }, select: { id: true },
  })));
  return next && next !== currentUsername ? next : null;
}
