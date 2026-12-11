/**
 * قاعدة المذاخر — صفحة «قاعدة المذاخر» (موظف المكتب) و/api/sa/warehouse-registry (السوبر أدمن).
 * فوق دليل المذاخر نفسه (OrderWarehouse): الاسم + المحافظة + الأسماء البديلة + المندوب التجاري.
 * الاقتراحات: أسماء مذاخر وردت في ملفات المكتب (ميركاتو، اللكوديشن، مبيع المكتب للمذاخر،
 * ملفات الستوك) ولا تعرفها القاعدة — مع أقرب مذخر لربطها به بضغطة.
 */
import prisma from '../../lib/prisma.js';
import {
  loadRegistry, invalidateRegistry, resolveInRegistry, suggestFromRegistry,
} from '../../lib/warehouseRegistry.js';
import { provinceOfRegion, warehouseNameKey } from '../../lib/warehouseNames.js';
import { CONDITION_VARIANT } from '../../lib/saleFingerprint.js';

export class RegistryError extends Error {
  constructor(message, status = 400) { super(message); this.status = status; }
}

const COMMERCIAL_ROLES = ['commercial_rep', 'commercial_team_leader', 'commercial_supervisor'];
const clean = (v, max = 120) => { const s = String(v ?? '').replace(/\s+/g, ' ').trim(); return s ? s.slice(0, max) : null; };

function cleanAliases(list, name) {
  const out = [];
  const seen = new Set([warehouseNameKey(name)]);
  for (const a of Array.isArray(list) ? list : []) {
    const s = clean(a);
    const k = s && warehouseNameKey(s);
    if (!k || seen.has(k)) continue;
    seen.add(k);
    out.push(s);
  }
  return out.slice(0, 40);
}

async function getEntry(officeId, id) {
  const w = await prisma.orderWarehouse.findFirst({ where: { id: Number(id) || 0, officeId } });
  if (!w) throw new RegistryError('المذخر غير موجود', 404);
  return w;
}

/** الاسم البديل لا يجوز أن يكون اسم/بديل مذخر آخر في نفس المحافظة (تضارب مطابقة) */
async function assertNoClash(officeId, selfId, province, names) {
  const reg = await loadRegistry(officeId);
  const prov = province ? (provinceOfRegion(province) ?? province) : null;
  for (const n of names) {
    const k = warehouseNameKey(n);
    for (const e of reg.byKey.get(k) ?? []) {
      if (e.id === selfId) continue;
      if (!prov || !e.province || e.province === prov) {
        throw new RegistryError(`«${n}» مستعمل لمذخر آخر: ${e.name}${e.province ? ` (${e.province})` : ''}`, 409);
      }
    }
  }
}

export async function list(officeId) {
  const [rows, provinces, reps] = await Promise.all([
    prisma.orderWarehouse.findMany({
      where: { officeId },
      select: { id: true, name: true, province: true, aliases: true, commercialRepId: true, phone: true, groupLink: true, updatedAt: true },
      orderBy: { name: 'asc' },
    }),
    prisma.province.findMany({ select: { name: true }, orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }] }),
    prisma.user.findMany({
      where: { officeId, isActive: true, role: { in: COMMERCIAL_ROLES } },
      select: { id: true, username: true, displayName: true },
      orderBy: { displayName: 'asc' },
    }),
  ]);
  const reg = await loadRegistry(officeId);
  const provOf = new Map(reg.entries.map(e => [e.id, e.province]));
  return {
    provinces: provinces.map(p => p.name),
    commercialReps: reps.map(u => ({ id: u.id, name: u.displayName?.trim() || u.username })),
    warehouses: rows.map(w => ({ ...w, provinceResolved: provOf.get(w.id) ?? null })),
  };
}

/** أول حساب نشط في المكتب — منشئ المذخر حين يضيفه السوبر أدمن (createdById إلزامي) */
async function officeOwnerId(officeId) {
  const u = await prisma.user.findFirst({
    where: { officeId, isActive: true },
    orderBy: [{ role: 'asc' }, { id: 'asc' }],
    select: { id: true },
  });
  if (!u) throw new RegistryError('لا يوجد حساب نشط في هذا المكتب', 400);
  return u.id;
}

export async function create(officeId, userId, body) {
  const name = clean(body?.name);
  if (!name) throw new RegistryError('اسم المذخر مطلوب');
  const province = clean(body?.province, 60);
  const aliases = cleanAliases(body?.aliases, name);
  await assertNoClash(officeId, null, province, [name, ...aliases]);
  const w = await prisma.orderWarehouse.create({
    data: {
      officeId, createdById: userId ?? await officeOwnerId(officeId),
      name, province, aliases, phone: '',
      channel: 'manual', // بلا رقم ولا كروب — لا إرسال آلي حتى يُضاف رقمه من دليل الطلبيات
      commercialRepId: await checkRep(officeId, body?.commercialRepId),
    },
  });
  invalidateRegistry(officeId);
  return w;
}

async function checkRep(officeId, raw) {
  if (raw == null || raw === '') return null;
  const id = Number(raw);
  const u = await prisma.user.findFirst({ where: { id, officeId }, select: { id: true } });
  if (!u) throw new RegistryError('المندوب التجاري ليس من هذا المكتب');
  return u.id;
}

export async function update(officeId, id, body) {
  const w = await getEntry(officeId, id);
  const data = {};
  if (body?.name !== undefined) {
    const name = clean(body.name);
    if (!name) throw new RegistryError('اسم المذخر مطلوب');
    data.name = name;
  }
  if (body?.province !== undefined) data.province = clean(body.province, 60);
  if (body?.aliases !== undefined) data.aliases = cleanAliases(body.aliases, data.name ?? w.name);
  if (body?.commercialRepId !== undefined) data.commercialRepId = await checkRep(officeId, body.commercialRepId);
  const names = [...(data.name && data.name !== w.name ? [data.name] : []), ...(data.aliases ?? [])];
  if (names.length) await assertNoClash(officeId, w.id, data.province !== undefined ? data.province : w.province, names);
  const updated = await prisma.$transaction(async (tx) => {
    const u = await tx.orderWarehouse.update({ where: { id: w.id }, data });
    if (data.name && data.name !== w.name) await tx.repOrder.updateMany({ where: { warehouseId: w.id }, data: { warehouseName: data.name } });
    return u;
  });
  invalidateRegistry(officeId);
  return updated;
}

export async function addAlias(officeId, id, alias) {
  const w = await getEntry(officeId, id);
  return update(officeId, w.id, { aliases: [...(w.aliases ?? []), alias] });
}

// ─── الاقتراحات ───────────────────────────────────────────────

/**
 * أسماء المذاخر التي وردت في ملفات المكتب: { name, region, count, sources:Set }.
 * المصادر: ميركاتو واللكوديشن (عمود «اسم المذخر» + «المدينة»)، مبيع المكتب للمذاخر
 * (زبون صف فيه «مذخر»)، ومذاخر ملفات الستوك (StockWarehouse).
 */
async function seenNames(officeId) {
  const [mercato, office, stock] = await Promise.all([
    prisma.$queryRawUnsafe(`
      SELECT substring(s."rawData" from '"(?:اسم المذخر|المذخر|warehouse)"[[:space:]]*:[[:space:]]*"([^"]+)"') AS name,
             substring(s."rawData" from '"(?:المدينة|المدينه|المحافظة|المحافظه)"[[:space:]]*:[[:space:]]*"([^"]+)"') AS region,
             (f."mergeGroup" LIKE '%|' || $2::text) AS cond,
             count(*)::int AS n
        FROM sales s JOIN uploaded_files f ON f.id = s."uploadedFileId" JOIN users u ON u.id = f."userId"
       WHERE u."officeId" = $1 AND s."isHidden" = false
         AND (f."sourceSystem" = 'mercato' OR f."mergeGroup" LIKE '%|' || $2::text)
       GROUP BY 1, 2, 3`, officeId, CONDITION_VARIANT).catch((e) => { console.error('[wh-registry] mercato', e.message); return []; }),
    prisma.$queryRawUnsafe(`
      SELECT c.name AS name,
             substring(s."rawData" from '"(?:المحافظة|المحافظه|المدينة|المدينه)"[[:space:]]*:[[:space:]]*"([^"]+)"') AS region,
             count(*)::int AS n
        FROM sales s JOIN uploaded_files f ON f.id = s."uploadedFileId" JOIN users u ON u.id = f."userId"
        JOIN customers c ON c.id = s."customerId"
       WHERE u."officeId" = $1 AND s."isHidden" = false
         AND coalesce(f."sourceSystem", '') <> 'mercato' AND coalesce(f."mergeGroup", '') NOT LIKE '%|' || $2::text
         AND s."rawData" LIKE '%مذخر%'
       GROUP BY 1, 2`, officeId, CONDITION_VARIANT).catch((e) => { console.error('[wh-registry] office', e.message); return []; }),
    prisma.stockWarehouse.findMany({ where: { user: { officeId } }, select: { name: true, region: true } }).catch(() => []),
  ]);
  const out = new Map();
  const add = (name, region, n, src) => {
    const nm = clean(name);
    if (!nm) return;
    const key = warehouseNameKey(nm) + '|' + (provinceOfRegion(region) ?? '');
    const cur = out.get(key) ?? { name: nm, region: clean(region, 60), count: 0, sources: new Set() };
    cur.count += n;
    cur.sources.add(src);
    out.set(key, cur);
  };
  for (const r of mercato) add(r.name, r.region, r.n, r.cond ? 'لكوديشن' : 'ميركاتو');
  for (const r of office) add(r.name, r.region, r.n, 'مبيع المكتب');
  for (const r of stock) add(r.name, r.region, 0, 'ستوك');
  return [...out.values()];
}

export async function suggestions(officeId) {
  const [reg, seen] = await Promise.all([loadRegistry(officeId), seenNames(officeId)]);
  const unknown = [];
  const matched = new Map(); // entryId → أسماء خام طوبقت (غير اسمه)
  for (const s of seen) {
    const e = resolveInRegistry(reg, s.name, s.region ?? '');
    if (e) {
      if (warehouseNameKey(s.name) !== warehouseNameKey(e.name)) {
        if (!matched.has(e.id)) matched.set(e.id, new Set());
        matched.get(e.id).add(s.name);
      }
      continue;
    }
    unknown.push({
      name: s.name, region: s.region, province: provinceOfRegion(s.region),
      count: s.count, sources: [...s.sources],
      suggest: suggestFromRegistry(reg, s.name, s.region ?? ''),
    });
  }
  unknown.sort((a, b) => (b.suggest ? 1 : 0) - (a.suggest ? 1 : 0) || b.count - a.count);
  return {
    unknown: unknown.slice(0, 400),
    totalUnknown: unknown.length,
    seenAs: Object.fromEntries([...matched].map(([id, set]) => [id, [...set].slice(0, 20)])),
  };
}
