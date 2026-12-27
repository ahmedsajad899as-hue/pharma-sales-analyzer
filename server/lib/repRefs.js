// ════════════════════════════════════════════════════════════════════════════
// repRefs — جداول صغيرة يسأل عنها كل تقرير مندوب، تُقرأ كاملة مرة لكل نسخة بيانات (versionMemo).
//
// كان كل مندوب يعيد السؤال: ما حساباته؟ من مدراؤه؟ من تحته؟ ما أسماؤه البديلة؟ — نحو 70 استعلاماً
// للمندوب الواحد، و8000 لخريطة المحافظات. القيم مشتركة بين المستدعين: لا تُعدَّل.
// ════════════════════════════════════════════════════════════════════════════

import prisma from './prisma.js';
import { versionMemo } from './versionMemo.js';

const group = (rows, keyOf) => {
  const m = new Map();
  for (const r of rows) { const k = keyOf(r); if (k == null) continue; const l = m.get(k); if (l) l.push(r); else m.set(k, [r]); }
  return m;
};

/**
 * كل الحسابات بعلاقاتها: byId، وbyRep (linkedRepId ← حساباته بترتيب المعرّف)، وsubsOf (المدير ← من تحته).
 * managerIds: مدراء الحساب. provinceIds: محافظاته المُسنَدة كاملة. inProvinceTeam: عضو فريق محافظة فعّال.
 */
export const refUsers = () => versionMemo('ref:users', async () => {
  const rows = (await prisma.user.findMany({
    orderBy: { id: 'asc' },
    select: {
      id: true, role: true, isActive: true, displayName: true, username: true, officeId: true, linkedRepId: true,
      linkedRep: { select: { repKind: true } },
      managersOfUser: { select: { managerId: true } },
      provinceAssignments: { select: { provinceId: true } },
      companyAssignments: { select: { companyId: true, isPrimary: true } },
      provinceRepAssignments: { where: { isActive: true, team: { isActive: true } }, select: { id: true } },
    },
  })).map(({ managersOfUser, provinceAssignments, provinceRepAssignments, ...u }) => ({
    ...u,
    managerIds: managersOfUser.map(m => m.managerId),
    provinceIds: provinceAssignments.map(p => p.provinceId),
    inProvinceTeam: provinceRepAssignments.length > 0,
  }));
  const subsOf = new Map();
  for (const u of rows) for (const m of u.managerIds) { const l = subsOf.get(m); if (l) l.push(u); else subsOf.set(m, [u]); }
  return { byId: new Map(rows.map(u => [u.id, u])), byRep: group(rows, u => u.linkedRepId), subsOf };
});

/** حسابات الدخول المرتبطة بمندوب. */
export const usersOfRep = async (repId) => (await refUsers()).byRep.get(Number(repId)) ?? [];

/** أسماء بديلة مؤكَّدة: byRep (المندوب ← fromKey[]) وbyKey (fromKey ← معرّفات المندوبين). */
export const refNameLinks = () => versionMemo('ref:nameLinks', async () => {
  const rows = await prisma.sciRepNameLink.findMany({ where: { scientificRepId: { not: null } }, select: { fromKey: true, scientificRepId: true }, orderBy: { id: 'asc' } });
  const pick = (m, f) => new Map([...m].map(([k, l]) => [k, l.map(f)]));
  return { byRep: pick(group(rows, r => r.scientificRepId), r => r.fromKey), byKey: pick(group(rows, r => r.fromKey), r => r.scientificRepId) };
});

export const refRepNames = () => versionMemo('ref:repNames', async () =>
  new Map((await prisma.scientificRepresentative.findMany({ select: { id: true, name: true } })).map(r => [r.id, r.name])));
