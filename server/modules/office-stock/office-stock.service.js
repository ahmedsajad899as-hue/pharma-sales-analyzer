// ════════════════════════════════════════════════════════════════════════════
// office-stock.service — «ستوك المكتب»
//
// اللقطة (OfficeStockSnapshot) للمكتب كله: كل حسابات المكتب ترى نفس الجرد، وأي
// رفع جديد يصير اللقطة الأحدث. بلا مكتب ⇒ لقطات رافعها وحده.
// الحركة تُقرأ لحظياً من ملفات مبيع المكتب (sourceSystem = null) التي يملكها
// المستخدم أو عُمِّمت عليه — ميركاتو واللكوديشن مبيع مذاخر لا يخرج من مخزن المكتب.
// ════════════════════════════════════════════════════════════════════════════

import prisma from '../../lib/prisma.js';
import { loadResolutionContext, resolveItemNameSync, normalizeItemKey } from '../../lib/itemResolver.js';
import { resolveActiveFileIds } from '../../lib/activeFiles.js';
import { dedupCrossFile } from '../../lib/crossFileDedup.js';
import { UNDATED_CUTOFF } from '../../lib/salesMonths.js';
import { computeOfficeStock, detectExtraQtyKeys, extraQtyOf, companyLabel } from '../../lib/officeStock.js';

const DAY = 86400000;

export async function loadViewer(userId) {
  return prisma.user.findUnique({
    where: { id: userId },
    select: { id: true, role: true, officeId: true, permissions: true, isActive: true, displayName: true, username: true },
  });
}

const scopeWhere = (u) => (u.officeId ? { officeId: u.officeId } : { officeId: null, ownerId: u.id });

export async function listSnapshots(u) {
  return prisma.officeStockSnapshot.findMany({
    where: scopeWhere(u),
    orderBy: [{ stockDate: 'desc' }, { id: 'desc' }],
    select: { id: true, fileName: true, stockDate: true, movementFrom: true, note: true, lineCount: true, totalQty: true, createdAt: true, uploadedByName: true },
  });
}

async function officeCompanyIds(u) {
  const ids = new Set();
  if (u.officeId) {
    const cs = await prisma.scientificCompany.findMany({ where: { officeId: u.officeId }, select: { id: true } });
    cs.forEach((c) => ids.add(c.id));
  }
  const mine = await prisma.userCompanyAssignment.findMany({ where: { userId: u.id }, select: { companyId: true } });
  mine.forEach((c) => ids.add(c.companyId));
  return [...ids];
}

/**
 * ايتمات مدير الشركة: المُسنَدة له عبر «الايتمات» (UserItemAssignment) — «شركة» =
 * ايتمات التيم. بلا إسناد ⇒ ايتمات شركاته المُسنَدة. غير مدير شركة ⇒ null (لا زر).
 * @returns {Promise<{ ids: Set<number>, keys: Set<string>, companies: string[] } | null>}
 */
async function managerScope(u) {
  if (u.role !== 'company_manager') return null;
  const [assigned, comps] = await Promise.all([
    prisma.userItemAssignment.findMany({ where: { userId: u.id }, select: { item: { select: { id: true, name: true } } } }),
    prisma.userCompanyAssignment.findMany({ where: { userId: u.id }, select: { companyId: true, company: { select: { name: true } } } }),
  ]);
  let items = assigned.map((a) => a.item);
  if (!items.length && comps.length) {
    items = await prisma.item.findMany({ where: { scientificCompanyId: { in: comps.map((c) => c.companyId) } }, select: { id: true, name: true } });
  }
  return {
    ids: new Set(items.map((i) => i.id)),
    keys: new Set(items.map((i) => normalizeItemKey(i.name || '')).filter(Boolean)),
    companies: comps.map((c) => c.company?.name).filter(Boolean),
  };
}

/** يحفظ لقطة جديدة بعد ربط كل اسم بايتم الكتالوج (تام/قاعدة/ضبابي وحيد). */
export async function createSnapshot(u, { fileName, stockDate, movementFrom, note, lines }) {
  const ctx = await loadResolutionContext({ scientificCompanyIds: await officeCompanyIds(u), userId: u.id });
  const resolved = new Map();
  for (const l of lines) {
    if (resolved.has(l.itemKey)) continue;
    const r = resolveItemNameSync(l.itemName, ctx);
    resolved.set(l.itemKey, ['exact', 'alias', 'high'].includes(r.confidence) ? r.canonicalItem?.id ?? null : null);
  }
  const data = lines.map((l) => ({
    companyCode: String(l.companyCode || '').slice(0, 200),
    itemName: String(l.itemName).slice(0, 300),
    itemKey: l.itemKey || normalizeItemKey(l.itemName),
    itemId: resolved.get(l.itemKey) ?? null,
    price1: Number.isFinite(l.price1) ? l.price1 : null,
    price2: Number.isFinite(l.price2) ? l.price2 : null,
    batchNo: l.batchNo ? String(l.batchNo).slice(0, 100) : null,
    quantity: Math.round(Number(l.quantity) || 0),
    expiryDate: l.expiryDate ? new Date(l.expiryDate) : null,
  }));
  const snap = await prisma.officeStockSnapshot.create({
    data: {
      officeId: u.officeId ?? null, ownerId: u.id, uploadedByName: u.displayName || u.username,
      fileName: String(fileName || 'ستوك المكتب').slice(0, 300),
      stockDate, movementFrom, note: note ? String(note).slice(0, 500) : null,
      lineCount: data.length, totalQty: data.reduce((s, l) => s + l.quantity, 0),
    },
  });
  for (let i = 0; i < data.length; i += 1000) {
    await prisma.officeStockLine.createMany({ data: data.slice(i, i + 1000).map((l) => ({ ...l, snapshotId: snap.id })) });
  }
  return { id: snap.id, matched: data.filter((l) => l.itemId).length, total: data.length };
}

export async function getSnapshotInScope(u, id) {
  return prisma.officeStockSnapshot.findFirst({ where: { id, ...scopeWhere(u) } });
}

export async function updateSnapshot(u, id, { movementFrom, stockDate, note }) {
  const s = await getSnapshotInScope(u, id);
  if (!s) return null;
  return prisma.officeStockSnapshot.update({
    where: { id },
    data: {
      ...(movementFrom ? { movementFrom } : {}),
      ...(stockDate ? { stockDate } : {}),
      ...(note !== undefined ? { note: note ? String(note).slice(0, 500) : null } : {}),
    },
  });
}

export async function deleteSnapshot(u, id) {
  const s = await getSnapshotInScope(u, id);
  if (!s) return false;
  await prisma.officeStockSnapshot.delete({ where: { id } });
  return true;
}

/** ملفات مبيع/إرجاع المكتب التي يصلها المستخدم. */
async function officeFiles(userId) {
  return prisma.uploadedFile.findMany({
    where: {
      sourceSystem: null,
      NOT: { fileType: { in: ['filter_page', 'pharmacy_net'] } },
      OR: [{ userId }, { fileShares: { some: { userId } } }],
    },
    orderBy: { uploadedAt: 'desc' },
    select: { id: true, originalName: true, fileType: true, isCumulative: true, uploadedAt: true, _count: { select: { sales: true } } },
  });
}

/**
 * الرصيد الحالي لكل ايتم في اللقطة.
 * @param {number|null} snapshotId  null ⇒ أحدث لقطة
 * @param {number[]|null} fileIds   null ⇒ ملفات المكتب المفعّلة (وإلا كلها)
 */
export async function buildOverview(u, { snapshotId = null, fileIds = null } = {}) {
  const snapshots = await listSnapshots(u);
  const files = await officeFiles(u.id);
  const snap = snapshotId ? snapshots.find((s) => s.id === snapshotId) : snapshots[0];

  const fileIdSet = new Set(files.map((f) => f.id));
  let selected;
  if (Array.isArray(fileIds)) selected = fileIds.filter((id) => fileIdSet.has(id));
  else {
    const active = await resolveActiveFileIds(u.id).catch(() => null);
    selected = active?.synced ? active.ids.filter((id) => fileIdSet.has(id)) : [];
    if (!selected.length) selected = [...fileIdSet];
  }
  const selSet = new Set(selected);
  const filesOut = files.map((f) => ({
    id: f.id, name: f.originalName, fileType: f.fileType, isCumulative: f.isCumulative,
    uploadedAt: f.uploadedAt, rows: f._count.sales, selected: selSet.has(f.id),
  }));

  if (!snap) return { snapshot: null, snapshots, files: filesOut, items: [], unmatched: [], totals: null };

  const lines = await prisma.officeStockLine.findMany({ where: { snapshotId: snap.id } });
  const from = new Date(snap.movementFrom);
  const fromSafe = from < UNDATED_CUTOFF ? UNDATED_CUTOFF : from;

  let moves = [];
  let extraKeys = [];
  let lastSaleDate = null;
  if (selected.length) {
    const rows = await prisma.sale.findMany({
      where: { uploadedFileId: { in: selected }, isHidden: false, saleDate: { gte: fromSafe } },
      select: {
        id: true, itemId: true, quantity: true, totalValue: true, recordType: true, saleDate: true,
        uploadedFileId: true, customerId: true, representativeId: true, areaId: true,
        item: { select: { name: true } },
      },
    });

    // عمود بونص/مجاني مستقل؟ عيّنة rawData لكل ملف — ثم نجلب rawData للملف المعني فقط
    const extraByFile = new Map();
    for (const fid of new Set(rows.map((r) => r.uploadedFileId))) {
      const sample = await prisma.sale.findMany({ where: { uploadedFileId: fid }, select: { rawData: true }, take: 50, orderBy: { id: 'desc' } });
      const keys = detectExtraQtyKeys(sample.map((s) => { try { return JSON.parse(s.rawData || '{}'); } catch { return null; } }));
      if (keys.length) extraByFile.set(fid, keys);
    }
    extraKeys = [...new Set([...extraByFile.values()].flat())];
    const extraBySale = new Map();
    for (const [fid, keys] of extraByFile) {
      const ids = rows.filter((r) => r.uploadedFileId === fid).map((r) => r.id);
      for (let i = 0; i < ids.length; i += 5000) {
        const raws = await prisma.sale.findMany({ where: { id: { in: ids.slice(i, i + 5000) } }, select: { id: true, rawData: true } });
        for (const r of raws) {
          let raw = null; try { raw = JSON.parse(r.rawData || '{}'); } catch { /* تالف */ }
          const n = extraQtyOf(raw, keys);
          if (n) extraBySale.set(r.id, n);
        }
      }
    }

    // ملفان متداخلان (تراكمي + رفعة قديمة لنفس الأيام): الصف يُعدّ من ملف واحد
    const deduped = selected.length > 1
      ? dedupCrossFile(rows, (r) => [r.itemId, r.recordType, r.quantity, Math.round(r.totalValue), dayKey(r.saleDate), r.customerId ?? '', r.representativeId, r.areaId].join('|'))
      : rows;

    moves = deduped.map((r) => ({
      itemId: r.itemId, itemName: r.item?.name || '', recordType: r.recordType,
      quantity: r.quantity, extraQty: extraBySale.get(r.id) || 0, totalValue: r.totalValue, saleDate: r.saleDate,
    }));
    for (const r of deduped) if (!lastSaleDate || r.saleDate > lastSaleDate) lastSaleDate = r.saleDate;
  }

  const result = computeOfficeStock({ lines, moves, movementFrom: from });
  const scope = await managerScope(u);
  if (scope) for (const it of result.items) it.mine = (it.itemId != null && scope.ids.has(it.itemId)) || scope.keys.has(it.key);
  return {
    manager: scope ? { companies: scope.companies, items: scope.ids.size } : null,
    snapshot: snap,
    snapshots,
    files: filesOut,
    window: {
      from: from.toISOString().slice(0, 10),
      lastSaleDate: lastSaleDate ? new Date(lastSaleDate).toISOString().slice(0, 10) : null,
      days: result.elapsedDays,
    },
    extraQtyColumns: extraKeys,
    moveRows: moves.length,
    ...result,
  };
}

const dayKey = (d) => new Date(d).toISOString().slice(0, 10);

/** حركة ايتم واحد يوماً بيوم (للتفاصيل). */
export async function itemMovements(u, { snapshotId, itemKey, fileIds }) {
  const ov = await buildOverview(u, { snapshotId, fileIds });
  const it = ov.items.find((i) => i.key === itemKey);
  if (!it || !ov.snapshot) return null;
  const sel = ov.files.filter((f) => f.selected).map((f) => f.id);
  if (!sel.length) return { item: it, days: [] };
  const from = new Date(ov.snapshot.movementFrom);
  const all = await prisma.sale.findMany({
    where: { uploadedFileId: { in: sel }, isHidden: false, saleDate: { gte: from < UNDATED_CUTOFF ? UNDATED_CUTOFF : from } },
    select: { itemId: true, item: { select: { name: true } }, saleDate: true, quantity: true, totalValue: true, recordType: true, customer: { select: { name: true } }, ...(ov.extraQtyColumns?.length ? { rawData: true } : {}) },
    orderBy: { saleDate: 'desc' },
  });
  // نفس قاعدة المطابقة في computeOfficeStock: معرّف الايتم ثم الاسم القانوني
  const rows = all.filter((r) => (it.itemId != null && r.itemId === it.itemId) || normalizeItemKey(r.item?.name || '') === it.key);
  const days = new Map();
  for (const r of rows) {
    const k = dayKey(r.saleDate);
    let d = days.get(k);
    if (!d) { d = { date: k, sold: 0, free: 0, returned: 0, customers: new Set() }; days.set(k, d); }
    let extra = 0;
    if (r.rawData) { try { extra = extraQtyOf(JSON.parse(r.rawData), ov.extraQtyColumns); } catch { /* تالف */ } }
    if (r.recordType === 'return') d.returned += r.quantity + extra;
    else { if (r.totalValue > 0) d.sold += r.quantity; else d.free += r.quantity; d.free += extra; }
    if (r.customer?.name) d.customers.add(r.customer.name);
  }
  return {
    item: it,
    days: [...days.values()].map((d) => ({ ...d, customers: [...d.customers].slice(0, 6), customerCount: d.customers.size })),
  };
}

export { companyLabel, DAY };
