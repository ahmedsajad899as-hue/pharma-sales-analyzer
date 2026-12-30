/**
 * ربط أرقام دوفايد بالمسوقين تلقائياً من ملف طلبياتهم (طلب 2026-12-31).
 *
 * ملف المسوقين هو تصدير دوفايد وفيه task-to (الاسم) و rep-id (الرقم الثابت). عند قراءته
 * — رفعاً أو سحباً — يُكتب الرقم في User.dofiedRepId للمسوّق صاحب الاسم، فيبحث زر «D» بالرقم.
 *
 * الرقم يحسم أيضاً نسبة الزيارات المستوردة، فلا يُكتب إلا بلا أي شك:
 *   • حساب مسوّق نشط بلا رقم، في مكتب الرافع. الرقم المكتوب يدوياً لا يُستبدل.
 *   • الاسم منسوب لمسوّق واحد (نفس نسبة المبيعات) واسم الشخص متقارب فعلاً — رابط قديم لاسم
 *     صاحب الحساب السابق، أو رابط خاطئ، لا ينقل رقم شخص إلى آخر.
 *   • رقم واحد للاسم، ورقم واحد للمسوّق، والرقم غير مستعمل في حساب آخر.
 */
import { normalizeRepName, repNameScore } from './repNameMatch.js';
import { personPart } from './externalRepNames.js';

const MIN_SCORE = 0.85;
const colKey = h => String(h ?? '').trim().toLowerCase().replace(/[\s_]+/g, '-');

/** صفوف الورقة الخام (header:1) ← [{name, id}] بلا تكرار. نقيّ. */
export function taskRepIds(raw) {
  const head = (raw?.[0] || []).map(colKey);
  const nameCol = head.indexOf('task-to'), idCol = head.indexOf('rep-id');
  if (nameCol === -1 || idCol === -1) return [];
  const seen = new Map();
  for (let i = 1; i < raw.length; i++) {
    const name = String(raw[i]?.[nameCol] ?? '').trim();
    const n = Number(String(raw[i]?.[idCol] ?? '').trim());
    if (!name || !Number.isInteger(n) || n <= 0) continue;
    seen.set(`${name}|${n}`, { name, id: String(n) });
  }
  return [...seen.values()];
}

/**
 * يقرّر من يُكتب له رقم. نقيّ.
 * @param {{name:string,id:string}[]} pairs
 * @param {Map<string,{id:number}[]>} holders مفتاح الاسم ← من تُنسب له مبيعاته
 * @param {{userId:number, repId:number, name:string, dofiedRepId:string|null}[]} marketers
 * @param {Set<string>} usedIds أرقام مسجّلة على أي حساب
 * @returns {{assign:{userId:number,name:string,id:string}[], review:{name:string,id:string,why:string}[]}}
 */
export function planMarketerDofiedIds(pairs, holders, marketers, usedIds) {
  const byRep = new Map();
  for (const m of marketers) byRep.set(m.repId, [...(byRep.get(m.repId) ?? []), m]);
  const idsOfName = new Map();
  for (const p of pairs) {
    const k = normalizeRepName(p.name);
    if (!idsOfName.has(k)) idsOfName.set(k, new Set());
    idsOfName.get(k).add(p.id);
  }
  const review = [];
  const found = new Map(); // userId ← { m, ids: Map(id → name) }
  for (const p of pairs) {
    if (usedIds.has(p.id)) continue; // مربوط أصلاً
    const k = normalizeRepName(p.name);
    const hs = holders.get(k) ?? [];
    const mine = hs.flatMap(h => byRep.get(h.id) ?? []);
    if (!mine.length) continue; // ليس اسم مسوّق عندنا
    if (hs.length > 1 || mine.length > 1) { review.push({ ...p, why: 'الاسم منسوب لأكثر من حساب' }); continue; }
    if (idsOfName.get(k).size > 1) { review.push({ ...p, why: 'للاسم أكثر من رقم' }); continue; }
    const m = mine[0];
    if (m.dofiedRepId) { review.push({ ...p, why: `«${m.name}» مسجّل برقم آخر (${m.dofiedRepId})` }); continue; }
    if (repNameScore(personPart(m.name), personPart(p.name)) < MIN_SCORE) { review.push({ ...p, why: `مربوط بـ«${m.name}» والاسمان مختلفان` }); continue; }
    const f = found.get(m.userId) ?? { m, ids: new Map() };
    f.ids.set(p.id, p.name);
    found.set(m.userId, f);
  }
  const usersOfId = new Map();
  for (const [u, f] of found) for (const id of f.ids.keys()) usersOfId.set(id, [...(usersOfId.get(id) ?? []), u]);
  const assign = [];
  for (const [userId, { m, ids }] of found) {
    const [[id]] = ids;
    if (ids.size > 1) { for (const [i, name] of ids) review.push({ name, id: i, why: `«${m.name}» له أكثر من رقم` }); continue; }
    if (usersOfId.get(id).length > 1) { review.push({ name: ids.get(id), id, why: 'الرقم يخصّ أكثر من مسوّق' }); continue; }
    assign.push({ userId, name: m.name, id });
  }
  return { assign, review };
}

/** يطبّق الخطة ويُرجع رسائل للنافذة. لا يرمي — فشله لا يُسقط قراءة الملف. */
export async function linkMarketerDofiedIds(pairs, uploaderId) {
  if (!pairs?.length || !uploaderId) return [];
  try {
    const { default: prisma } = await import('./prisma.js');
    const { fileNameHolders } = await import('../modules/scientific-reps/scientific-reps.service.js');
    const { PHARMACY_KIND } = await import('./pharmacyRep.js');
    const { invalidateExternalNames } = await import('./externalRepNames.js');
    const me = await prisma.user.findUnique({ where: { id: uploaderId }, select: { officeId: true } });
    if (!me?.officeId) return [];
    const [users, used, { out: holders }] = await Promise.all([
      prisma.user.findMany({
        where: { officeId: me.officeId, isActive: true, linkedRep: { repKind: PHARMACY_KIND, isActive: true } },
        select: { id: true, linkedRepId: true, dofiedRepId: true, linkedRep: { select: { name: true } } },
      }),
      prisma.user.findMany({ where: { dofiedRepId: { not: null } }, select: { dofiedRepId: true } }),
      fileNameHolders([...new Set(pairs.map(p => normalizeRepName(p.name)).filter(Boolean))]),
    ]);
    const { assign, review } = planMarketerDofiedIds(
      pairs, holders,
      users.map(u => ({ userId: u.id, repId: u.linkedRepId, name: u.linkedRep.name, dofiedRepId: u.dofiedRepId })),
      new Set(used.map(u => u.dofiedRepId)),
    );
    const done = [];
    for (const a of assign) {
      try {
        // الشرط داخل التحديث: لا يُستبدل رقم كُتب في هذه اللحظة
        const r = await prisma.user.updateMany({ where: { id: a.userId, dofiedRepId: null }, data: { dofiedRepId: a.id } });
        if (r.count) done.push(a);
      } catch (e) { console.error('[marketerDofiedIds] skip', a.userId, e?.code || e?.message); }
    }
    if (done.length) {
      invalidateExternalNames();
      console.log(`[marketerDofiedIds] user ${uploaderId}: ${done.map(a => `${a.userId}=${a.id}`).join(' ')}`);
    }
    const msgs = [];
    if (done.length) msgs.push(`رُبط ${done.length} مسوّق برقمه في دوفايد تلقائياً: ${done.map(a => `${a.name} (${a.id})`).join('، ')}`);
    if (review.length) msgs.push(`أرقام دوفايد لم تُربط وتحتاج مراجعتك: ${review.map(r => `${r.name} (${r.id}) — ${r.why}`).join('؛ ')}`);
    return msgs;
  } catch (e) {
    console.error('[marketerDofiedIds] failed:', e?.message);
    return [];
  }
}
