// ════════════════════════════════════════════════════════════════════════════
// dupDecisionMemory.js — قرارات «الطلبيات المكررة» تبقى بعد مسح ملف مسوقي المحافظات وإعادة
// رفعه (طلب صاحب المشروع 2027-01-01).
//
// القرار محفوظ داخل الصف (rawData.dupKeep) ويشير للطرف الآخر بمعرّفه، فكان المسح يُضيعه وتعود
// الصفوف بمعرّفات جديدة. هنا:
//   • قبل المسح  (rememberBeforePurge): كل صف له علاقة بقرار يُحفظ في duplicate_memories.
//   • بعد الحفظ (restoreAfterSave): الصف الجديد المطابق (رقم الطلبية + الايتم + الكمية + الصيدلية)
//     يستعيد قراره، وكل إشارة لمعرّفه القديم تتحوّل للجديد، وما سبق مسحه كمكرر يُمسح ثانيةً
//     ما دامت الطلبية المقابلة موجودة (ويبقى قابلاً للاسترجاع من «المحسومة»).
// صف تغيّرت كميته أو ايتمه لا يطابق ⇒ يعود للمراجعة.
// ════════════════════════════════════════════════════════════════════════════

import prisma from './prisma.js';
import { normalizeItemKey } from './itemResolver.js';
import { matchHelpers } from './manualDuplicateCheck.js';
import { refreshCumulativeFile } from './cumulativeFile.js';
import { deleteAndRecord } from './duplicateDeletions.js';
import { isProvinceUploadRow } from './provinceConditionPurge.js';

const parse = (s) => { try { return JSON.parse(s || '{}') || {}; } catch { return {}; } };
const keepsOf = (raw) => (Array.isArray(raw?.dupKeep) ? raw.dupKeep : []);
const dayText = (d) => (matchHelpers.dayOf(d) == null ? '' : new Date(d).toISOString().slice(0, 10));
const CHUNK = 1000;
// الممسوح مقابل ترانزيت لا يُمسح تلقائياً: ترانزيت المكتب لا يُحسب لمسوقي المحافظات، فمسحه يُضيع الطلبية.
const REDELETE_KINDS = ['self', 'mercato'];

/** هوية الصف الثابتة بين رفعتين، أو null حين لا رقم طلبية حقيقي له. */
export function identityOf({ id, itemId, itemName, quantity, saleDate, raw, customerName }) {
  const orderNo = matchHelpers.realInvoice(raw?.invoiceNumber);
  if (!orderNo) return null;
  return {
    id, orderNo, itemId: itemId ?? null, itemKey: normalizeItemKey(itemName ?? ''), qty: Math.abs(Number(quantity) || 0),
    pharmacy: matchHelpers.pharmKey(raw.pharmacy || customerName), day: dayText(saleDate),
  };
}

/** نقيّ: هل الصفان السطر نفسه من الطلبية نفسها؟ */
export function sameLine(a, b) {
  if (a.orderNo !== b.orderNo || Math.abs(a.qty - b.qty) >= 0.001) return false;
  if (!((a.itemId && a.itemId === b.itemId) || (a.itemKey && a.itemKey === b.itemKey))) return false;
  if (matchHelpers.namesMatch(a.pharmacy, b.pharmacy) === true) return true;
  // اسم الصيدلية ربما عُدّل في التطبيق قبل المسح: رقم مهمة طويل بنفس اليوم يكفي، أما رقم قصير («12») فلا.
  return a.orderNo.length >= 5 && Boolean(a.day) && a.day === b.day;
}

/** نقيّ: يقابل كل محفوظ بصف جديد واحد. @returns {Map<object, object>} محفوظ ← صف */
export function pairUp(saved, rows) {
  const byOrder = new Map();
  for (const r of rows) { if (!byOrder.has(r.orderNo)) byOrder.set(r.orderNo, []); byOrder.get(r.orderNo).push(r); }
  const used = new Set(), out = new Map();
  for (const s of saved) {
    const r = (byOrder.get(s.orderNo) || []).find(x => !used.has(x) && sameLine(s, x));
    if (r) { used.add(r); out.set(s, r); }
  }
  return out;
}

/** نقيّ: يحوّل معرّفات الطرف الآخر القديمة إلى الجديدة. null = لا تغيير. */
export function remapKeeps(list, oldToNew) {
  let changed = false;
  const next = (list || []).map(e => {
    if (e?.kind !== 'self' || !oldToNew.has(e.id)) return e;
    changed = true;
    return { ...e, id: oldToNew.get(e.id) };
  });
  return changed ? next : null;
}

const selfIds = (list) => list.filter(e => e?.kind === 'self' && e.id != null).map(e => e.id);
const rowsWithKeeps = (fileIds) => prisma.sale.findMany({
  where: { uploadedFileId: { in: fileIds }, rawData: { contains: '"dupKeep"' } }, select: { id: true, rawData: true },
});

/** قبل مسح الصفوف ids: يحفظ ما يلزم لإعادة قراراتها. @returns {Promise<number>} عدد الصفوف المحفوظة */
export async function rememberBeforePurge(ids, fileIds) {
  const purge = new Set(ids);
  const wanted = new Set();
  for (const s of await rowsWithKeeps(fileIds)) {
    const list = keepsOf(parse(s.rawData));
    if (!list.length) continue;
    if (purge.has(s.id)) wanted.add(s.id);
    for (const id of selfIds(list)) if (purge.has(id)) wanted.add(id);
  }
  // صف مُسحت طلبية أخرى مقابله، أو يشير إليه صف مُسح قبله ولم يُرفع بعد.
  const [deletions, memories] = await Promise.all([
    prisma.duplicateDeletion.findMany({ where: { fileId: { in: fileIds }, restoredAt: null }, select: { otherId: true } }),
    prisma.duplicateMemory.findMany({ where: { fileId: { in: fileIds } }, select: { dupKeep: true } }),
  ]);
  for (const d of deletions) if (purge.has(d.otherId)) wanted.add(d.otherId);
  for (const m of memories) for (const id of selfIds(keepsOf({ dupKeep: parse(m.dupKeep) }))) if (purge.has(id)) wanted.add(id);

  const list = [...wanted];
  let saved = 0;
  for (let i = 0; i < list.length; i += CHUNK) {
    const part = list.slice(i, i + CHUNK);
    const sales = await prisma.sale.findMany({
      where: { id: { in: part } },
      select: { id: true, uploadedFileId: true, itemId: true, quantity: true, saleDate: true, rawData: true, item: { select: { name: true } }, customer: { select: { name: true } } },
    });
    const data = sales.flatMap(s => {
      const raw = parse(s.rawData);
      const key = identityOf({ ...s, raw, itemName: s.item?.name, customerName: s.customer?.name });
      if (!key) return [];
      const { id, ...rest } = key;
      return [{ ...rest, saleId: id, fileId: s.uploadedFileId, dupKeep: JSON.stringify(keepsOf(raw)) }];
    });
    await prisma.$transaction([
      prisma.duplicateMemory.deleteMany({ where: { saleId: { in: part } } }),
      prisma.duplicateMemory.createMany({ data }),
    ]);
    saved += data.length;
  }
  return saved;
}

/**
 * بعد حفظ رفعة مسوقي محافظات: يعيد القرارات إلى صفوفها الجديدة.
 * @returns {Promise<{restored:number, redeleted:number}>} restored = صفوف استعادت «إبقاء/احسبها للمندوبين»
 */
export async function restoreAfterSave({ fileId, batchId, user }) {
  const out = { restored: 0, redeleted: 0 };
  const [memories, deletions] = await Promise.all([
    prisma.duplicateMemory.findMany({ where: { fileId }, orderBy: { saleId: 'asc' } }),
    prisma.duplicateDeletion.findMany({ where: { fileId, restoredAt: null, kind: { in: REDELETE_KINDS } }, orderBy: { saleId: 'asc' } }),
  ]);
  if (!memories.length && !deletions.length) return out;
  const sales = await prisma.sale.findMany({
    where: { uploadedFileId: fileId, mergeBatchId: batchId, isHidden: false }, orderBy: { id: 'asc' },
    select: { id: true, itemId: true, quantity: true, saleDate: true, rawData: true, item: { select: { name: true } }, customer: { select: { name: true } } },
  });
  const rows = sales.flatMap(s => {
    const raw = parse(s.rawData);
    if (!isProvinceUploadRow(raw)) return [];
    const key = identityOf({ ...s, raw, itemName: s.item?.name, customerName: s.customer?.name });
    return key ? [{ ...key, raw }] : [];
  });
  if (!rows.length) return out;

  // ── 1) القرارات المحفوظة ──
  const matched = pairUp(memories, rows);
  const oldToNew = new Map([...matched].map(([m, r]) => [m.saleId, r.id]));
  if (matched.size) {
    const ops = [];
    for (const [m, r] of matched) {
      const list = keepsOf({ dupKeep: parse(m.dupKeep) });
      if (!list.length) continue;
      const raw = { ...r.raw, dupKeep: remapKeeps(list, oldToNew) ?? list };
      ops.push(prisma.sale.update({ where: { id: r.id }, data: { rawData: JSON.stringify(raw) } }));
      out.restored++;
    }
    // الباقون (صفوف العلميين، أو ممسوحون لم يُرفعوا بعد) الذين يشيرون للمعرّف القديم.
    for (const s of await rowsWithKeeps([fileId])) {
      const raw = parse(s.rawData), next = remapKeeps(keepsOf(raw), oldToNew);
      if (next) ops.push(prisma.sale.update({ where: { id: s.id }, data: { rawData: JSON.stringify({ ...raw, dupKeep: next }) } }));
    }
    for (const m of memories) {
      if (matched.has(m)) continue;
      const next = remapKeeps(keepsOf({ dupKeep: parse(m.dupKeep) }), oldToNew);
      if (next) ops.push(prisma.duplicateMemory.update({ where: { id: m.id }, data: { dupKeep: JSON.stringify(next) } }));
    }
    const moved = await prisma.duplicateDeletion.findMany({ where: { otherId: { in: [...oldToNew.keys()] }, restoredAt: null }, select: { id: true, otherId: true } });
    for (const d of moved) ops.push(prisma.duplicateDeletion.update({ where: { id: d.id }, data: { otherId: oldToNew.get(d.otherId) } }));
    ops.push(prisma.duplicateMemory.deleteMany({ where: { id: { in: [...matched.keys()].map(m => m.id) } } }));
    await prisma.$transaction(ops);
  }

  // ── 2) ما سبق مسحه كمكرر وعاد مع الملف ──
  const taken = new Set(oldToNew.values());
  const gone = deletions.flatMap(d => {
    const snap = parse(d.snapshot), raw = parse(snap.rawData), info = parse(d.info);
    if (!isProvinceUploadRow(raw)) return [];
    const key = identityOf({ ...snap, raw, itemName: info.item, customerName: info.pharmacy });
    return key ? [{ ...key, d, otherId: oldToNew.get(d.otherId) ?? d.otherId }] : [];
  });
  const back = [...pairUp(gone, rows.filter(r => !taken.has(r.id)))].map(([g, r]) => ({ d: g.d, saleId: r.id, otherId: g.otherId }));
  if (!back.length) return out;
  const going = new Set(back.map(b => b.saleId));
  const alive = new Set((await prisma.sale.findMany({ where: { id: { in: back.map(b => b.otherId) }, isHidden: false }, select: { id: true } })).map(s => s.id));
  const redo = back.filter(b => alive.has(b.otherId) && !going.has(b.otherId));
  if (!redo.length) return out;
  await deleteAndRecord({ fileId, pairs: redo.map(b => ({ saleId: b.saleId, otherId: b.otherId, kind: b.d.kind })), user });
  // السجل الجديد يحلّ محلّ القديم باسم صاحب القرار ووقته، كي لا تُسترجع الطلبية مرتين.
  await prisma.$transaction(redo.flatMap(b => [
    prisma.duplicateDeletion.updateMany({ where: { saleId: b.saleId }, data: { deletedBy: b.d.deletedBy, deletedAt: b.d.deletedAt } }),
    prisma.duplicateDeletion.deleteMany({ where: { id: b.d.id } }),
  ]));
  out.redeleted = redo.length;
  await refreshCumulativeFile(fileId);
  return out;
}
