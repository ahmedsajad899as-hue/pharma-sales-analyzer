// ════════════════════════════════════════════════════════════════════════════
// dupConfirmOnSave.js — «احفظ رغم ذلك» على طلبية مكررة مع مسوق = قرار محسوم (طلب 2027-01-01).
//
// شاشة المراجعة تقول «محفوظة سابقاً باسم المسوق كرار حيدر»، والمراجِع يؤكد الحفظ لتُحسب للمندوبين.
// كانت الطلبية تعود بعدها إلى «الطلبيات المكررة» لتُحسم مرة ثانية. هنا يُكتب القرار نفسه الذي يكتبه
// زر «مكررة — احسبها للمندوبين» (dupKeep, mode:'shared'): المبيع للاثنين والستوك مرة واحدة.
//
// فقط حين يكون أحد الطرفين مسوقاً والآخر ليس مسوقاً. المندوب نفسه، أو نوع غير معروف، أو كمية مختلفة
// ⇒ يبقى الاشتباه في القائمة كما كان.
// ════════════════════════════════════════════════════════════════════════════

import prisma from './prisma.js';
import { normalizeItemKey } from './itemResolver.js';
import { areSimilar } from './fuzzyMatch.js';
import { buildRepIndex, matchRepName } from './repNameMatch.js';
import { PHARMACY_KIND } from './pharmacyRep.js';
import { matchHelpers } from './manualDuplicateCheck.js';
import { addKeep } from './dupKeep.js';

const parseRaw = (s) => { try { return JSON.parse(s || '{}') || {}; } catch { return {}; } };

/**
 * نقية: أزواج (صف جديد، صف محفوظ) التي يحسمها التأكيد.
 * @param {{id:number,itemId:number|null,item:string,pharmacy:string,qty:number,rep:string}[]} added
 * @param {{id:number,itemId:number|null,item:string,pharmacy:string,qty:number,rep:string}[]} existing
 * @param {(rep:string) => boolean|null} isMarketer null = غير معروف
 */
export function confirmedPairs(added, existing, isMarketer) {
  const out = [];
  for (const a of added) for (const b of existing) {
    if (a.id === b.id || Math.abs(Math.abs(a.qty) - Math.abs(b.qty)) >= 0.001) continue;
    const ka = normalizeItemKey(a.item ?? ''), kb = normalizeItemKey(b.item ?? '');
    if (!((a.itemId && a.itemId === b.itemId) || (ka && kb && (ka === kb || areSimilar(ka, kb))))) continue;
    if (matchHelpers.namesMatch(matchHelpers.pharmKey(a.pharmacy), matchHelpers.pharmKey(b.pharmacy)) !== true) continue;
    const ma = isMarketer(a.rep), mb = isMarketer(b.rep);
    if (ma == null || mb == null || ma === mb) continue;
    out.push({ saleId: a.id, otherId: b.id });
  }
  return out;
}

/** اسم المندوب في الملف ← مسوق؟ بنفس حدود المطابقة في attachConditionTeams. */
export function marketerLookup(users) {
  const index = buildRepIndex(users.map(u => ({ id: u.id, name: u.name })));
  const kind = new Map(users.map(u => [u.id, u.marketer]));
  return (rep) => {
    if (!String(rep ?? '').trim()) return null;
    const m = matchRepName(rep, index);
    if (m.status === 'exact') return kind.get(m.rep.id) ?? null;
    const [top, second] = m.suggestions ?? [];
    return m.status === 'ask' && top && top.score >= 0.7 && (!second || top.score - second.score >= 0.15) ? kind.get(top.id) ?? null : null;
  };
}

/**
 * @param {{fileId:number, batchId:number, confirmedIds:number[], ownerId:number, user:object}} p
 * @returns {Promise<number>} عدد الأزواج المحسومة
 */
export async function settleConfirmedDuplicates({ fileId, batchId, confirmedIds, ownerId, user }) {
  const ids = [...new Set((Array.isArray(confirmedIds) ? confirmedIds : []).map(Number).filter(n => Number.isInteger(n) && n > 0))].slice(0, 1000);
  if (!fileId || !batchId || !ids.length) return 0;
  const select = { id: true, itemId: true, quantity: true, rawData: true, item: { select: { name: true } }, customer: { select: { name: true } }, representative: { select: { name: true } } };
  const [added, existing, owner] = await Promise.all([
    prisma.sale.findMany({ where: { uploadedFileId: fileId, mergeBatchId: batchId, isHidden: false }, select }),
    prisma.sale.findMany({ where: { id: { in: ids }, uploadedFileId: fileId, isHidden: false, NOT: { mergeBatchId: batchId } }, select }),
    prisma.user.findUnique({ where: { id: ownerId }, select: { officeId: true } }),
  ]);
  const officeId = owner?.officeId ?? user?.officeId ?? null;
  if (!added.length || !existing.length || officeId == null) return 0;
  const users = await prisma.user.findMany({
    where: { officeId, isActive: true, role: { in: ['scientific_rep', 'team_leader', 'commercial_rep'] } },
    select: { id: true, displayName: true, username: true, linkedRep: { select: { repKind: true } } },
  });
  const view = (s) => {
    const raw = parseRaw(s.rawData);
    return { id: s.id, itemId: s.itemId, item: s.item?.name || '', qty: Number(s.quantity) || 0, raw,
      pharmacy: raw.pharmacy || s.customer?.name || '', rep: String(raw['اسم المندوب'] || raw.scientificRep || s.representative?.name || '') };
  };
  const mine = added.map(view);
  const pairs = confirmedPairs(mine, existing.map(view), marketerLookup(users.map(u => ({
    id: u.id, name: u.displayName || u.username, marketer: u.linkedRep?.repKind === PHARMACY_KIND,
  }))));
  if (!pairs.length) return 0;
  const at = new Date().toISOString(), by = user?.displayName || user?.username || '';
  await prisma.$transaction([...new Set(pairs.map(p => p.saleId))].map(id => {
    const raw = mine.find(s => s.id === id).raw;
    for (const p of pairs) if (p.saleId === id) raw.dupKeep = addKeep(raw.dupKeep, { kind: 'self', id: p.otherId, sig: '', at, by, mode: 'shared' });
    return prisma.sale.update({ where: { id }, data: { rawData: JSON.stringify(raw) } });
  }));
  return pairs.length;
}
