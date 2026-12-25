/**
 * اسم الدخول يتبع الاسم الظاهر (طلب 2026-12-25): عند تغيير اسم الحساب يصير username نفس الاسم.
 * التيم ليدر بلا لاحقة موقعه: «عمر ايمن / ليدر الكرخ ph» ← «عمر ايمن».
 * username فريد على مستوى النظام؛ الاسم المحجوز لحساب آخر (ولو معطّلاً) يُضاف له رقم «علي حيدر 2».
 */
import prisma from './prisma.js';

export const cleanLoginName = s => String(s ?? '').replace(/\s+/g, ' ').trim();

/** الاسم الذي يُبنى منه اسم الدخول. */
export const loginBaseName = (name, role) => {
  const n = cleanLoginName(name);
  return role === 'team_leader' ? n.split('/')[0].trim() || n : n;
};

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
  const u = await prisma.user.findUnique({ where: { id: userId }, select: { role: true } });
  const next = await firstFreeLoginName(loginBaseName(newName, u?.role), async (candidate) => !!(await prisma.user.findFirst({
    where: { username: { equals: candidate, mode: 'insensitive' }, id: { not: userId } }, select: { id: true },
  })));
  return next && next !== currentUsername ? next : null;
}
