/**
 * قاعدة المذاخر — صفحة «قاعدة المذاخر» (موظف المكتب) و/api/sa/warehouse-registry (السوبر أدمن).
 * فوق دليل المذاخر نفسه (OrderWarehouse): الاسم + المحافظة + الأسماء البديلة + المندوب التجاري.
 * الاقتراحات: أسماء مذاخر وردت في ملفات المكتب (ميركاتو، اللكوديشن، مبيع المكتب للمذاخر،
 * ملفات الستوك) ولا تعرفها القاعدة — مع أقرب مذخر لربطها به بضغطة.
 */
import prisma from '../../lib/prisma.js';
import {
  loadRegistry, invalidateRegistry, resolveInRegistry, suggestFromRegistry, suffixProvince,
} from '../../lib/warehouseRegistry.js';
import { provinceOfRegion, provinceOfWarehouseName, warehouseNameKey } from '../../lib/warehouseNames.js';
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
  // hint: «المدينة» في ميركاتو/اللكوديشن مدينة الصيدلية المشترية لا محافظة المذخر
  // (مذخر بغدادي يبيع لصيدليات ديالى والأنبار) — قرينة ترجيح فقط، لا تُحفظ محافظةً له.
  // المحافظة الصريحة: لاحقة اسم المذخر («اسبرين - بغداد»)، أو منطقة ملف الستوك/مبيع المكتب.
  const add = (name, region, n, src, hint = false) => {
    const nm = clean(name);
    if (!nm) return;
    const rg = clean(region, 60);
    const province = provinceOfWarehouseName(nm) ?? (hint ? null : provinceOfRegion(rg));
    const key = warehouseNameKey(nm) + '|' + (province ?? '');
    const cur = out.get(key) ?? { name: nm, region: null, province, count: 0, sources: new Set(), cities: new Map() };
    if (!hint && rg && !cur.region) cur.region = rg;
    if (hint && rg) cur.cities.set(rg, (cur.cities.get(rg) ?? 0) + (n || 1));
    cur.count += n;
    cur.sources.add(src);
    out.set(key, cur);
  };
  for (const r of mercato) add(r.name, r.region, r.n, r.cond ? 'لكوديشن' : 'ميركاتو', true);
  for (const r of office) add(r.name, r.region, r.n, 'مبيع المكتب');
  for (const r of stock) add(r.name, r.region, 0, 'ستوك');
  return [...out.values()].map(({ cities, ...v }) => ({
    ...v,
    city: [...cities].sort((a, b) => b[1] - a[1])[0]?.[0] ?? null, // مدينة الصيدليات الأكثر شراءً
  }));
}

export async function suggestions(officeId) {
  const [reg, seen] = await Promise.all([loadRegistry(officeId), seenNames(officeId)]);
  const unknown = [];
  const matched = new Map(); // entryId → أسماء خام طوبقت (غير اسمه)
  for (const s of seen) {
    const region = s.region ?? s.city ?? '';
    const opts = { regionIsHint: !s.region && !!s.city };
    const e = resolveInRegistry(reg, s.name, region, opts);
    if (e) {
      if (warehouseNameKey(s.name) !== warehouseNameKey(e.name)) {
        if (!matched.has(e.id)) matched.set(e.id, new Set());
        matched.get(e.id).add(s.name);
      }
      continue;
    }
    unknown.push({
      name: s.name, region: s.region, province: s.province, city: s.city,
      count: s.count, sources: [...s.sources],
      suggest: suggestFromRegistry(reg, s.name, region, opts),
    });
  }
  unknown.sort((a, b) => (b.suggest ? 1 : 0) - (a.suggest ? 1 : 0) || b.count - a.count);
  return {
    unknown: unknown.slice(0, 400),
    totalUnknown: unknown.length,
    seenAs: Object.fromEntries([...matched].map(([id, set]) => [id, [...set].slice(0, 20)])),
  };
}

// ─── التوحيد بالذكاء الاصطناعي ────────────────────────────────

const AI_CHUNK = 120;

function buildAiPrompt(entries, names) {
  const reg = entries.map(e => `${e.id} | ${e.name}${e.province ? ` | ${e.province}` : ''}${e.aliases.length ? ` | يُكتب أيضاً: ${e.aliases.join('، ')}` : ''}`).join('\n');
  const list = names.map((n, i) => `${i} | ${n.name} | ${n.province ?? (n.city ? `غير معروفة (صيدليات ${n.city})` : 'غير معروفة')} | ${n.sources.join('، ')}`).join('\n');
  return `أنت خبير بأسماء مذاخر الأدوية في العراق. لديك «قاعدة المذاخر» لمكتب علمي (رقم | الاسم | المحافظة | أسماء بديلة):
${reg || '(فارغة)'}

وهذه أسماء مذاخر وردت في ملفات المبيعات (ميركاتو، اللكوديشن، مبيع المكتب، الستوك) ولم تُطابَق (رقم | الاسم كما ورد | المحافظة | المصدر):
${list}

لكل اسم: هل هو نفس مذخر موجود في القاعدة؟ القواعد:
- نفس المذخر يُكتب بصيغ مختلفة: بادئة «مذخر/شركة/مكتب»، لاحقة المحافظة («- بغداد»، «/ الحلة»)، «ال» التعريف، أخطاء إملائية، اختصار («العناية» = «العناية الطبية»).
- لا تطابق عبر محافظتين مختلفتين إن كانت محافظة الاسم معروفة: «الناقوس» في تكريت ليس «الناقوس الفضي» في بغداد.
- «صيدليات X» = مدينة الصيدليات التي اشترت من المذخر، لا محافظة المذخر: مذاخر بغداد تبيع لصيدليات ديالى والأنبار وغيرها. لا تعتبرها محافظة المذخر.
- اسمان مختلفان فعلاً (كلمة مميّزة مختلفة: «الرواد» ≠ «الرافدين») ليسا نفس المذخر حتى لو تشابها.
- إن لم تكن متأكداً فأعِد id = null. لا تخمّن.
- إن لم يكن في القاعدة فاقترح newName: الاسم النظيف للمذخر (بلا «مذخر» وبلا المحافظة)، واذكر sameAs: أرقام الأسماء الأخرى في القائمة التي هي نفس هذا المذخر الجديد.

أعد JSON فقط بلا أي نص آخر، مصفوفة بنفس ترتيب القائمة:
[{"i":0,"id":12,"confidence":"high"},{"i":1,"id":null,"confidence":"high","newName":"الرواد","sameAs":[5]}]
confidence: high = متأكد تماماً، medium = مرجّح، low = ضعيف.`;
}

function parseAiJson(text) {
  const m = String(text ?? '').match(/\[[\s\S]*\]/);
  if (!m) return [];
  try { const a = JSON.parse(m[0]); return Array.isArray(a) ? a : []; } catch { return []; }
}

/**
 * اقتراحات الذكاء لكل الأسماء غير المعروفة — لا يُحفظ شيء: المستخدم يراجع ويقبل.
 * @returns {{ proposals: Array<{name, region, warehouseId:number|null, warehouseName:string|null, confidence:string, newName:string|null, sameAs:string[]}> }}
 */
export async function aiSuggestions(officeId) {
  const { callAI } = await import('../../lib/geminiAi.js');
  const [reg, sugg] = await Promise.all([loadRegistry(officeId), suggestions(officeId)]);
  const names = sugg.unknown;
  if (!names.length) return { proposals: [] };
  const byId = new Map(reg.entries.map(e => [e.id, e]));
  const proposals = [];
  const chunks = [];
  for (let off = 0; off < names.length; off += AI_CHUNK) chunks.push(names.slice(off, off + AI_CHUNK));
  // الدفعات بالتوازي — تبقى ضمن مهلة Nginx
  const texts = await Promise.all(chunks.map(chunk =>
    callAI([{ text: buildAiPrompt(reg.entries, chunk) }], { feature: 'warehouse-registry', timeoutMs: 150_000 })));
  for (let ci = 0; ci < chunks.length; ci++) {
    const chunk = chunks[ci];
    for (const r of parseAiJson(texts[ci])) {
      const n = chunk[Number(r?.i)];
      if (!n) continue;
      const e = r.id != null ? byId.get(Number(r.id)) : null;
      // حارس: لا مطابقة عبر محافظتين مهما قال الموديل
      const okProv = !e || !n.province || !e.province || e.province === n.province;
      proposals.push({
        name: n.name, region: n.region, province: n.province,
        warehouseId: e && okProv ? e.id : null,
        warehouseName: e && okProv ? e.name : null,
        confidence: ['high', 'medium', 'low'].includes(r.confidence) ? r.confidence : 'low',
        newName: !e && r.newName ? clean(r.newName) : null,
        sameAs: (Array.isArray(r.sameAs) ? r.sameAs : []).map(j => chunk[Number(j)]?.name).filter(Boolean),
      });
    }
  }
  return { proposals };
}

/**
 * قبول اقتراحات دفعة واحدة: links = [{warehouseId, alias}] تُضاف أسماء بديلة؛
 * creates = [{name, province, aliases}] مذاخر جديدة. يُعيد ما نجح وما فشل.
 */
export async function applyBulk(officeId, userId, { links = [], creates = [] } = {}) {
  const done = { linked: 0, created: 0, errors: [] };
  const byWh = new Map();
  for (const l of links) {
    const id = Number(l?.warehouseId); const a = clean(l?.alias);
    if (!id || !a) continue;
    if (!byWh.has(id)) byWh.set(id, []);
    byWh.get(id).push(a);
  }
  for (const [id, aliases] of byWh) {
    try {
      const w = await getEntry(officeId, id);
      await update(officeId, id, { aliases: [...(w.aliases ?? []), ...aliases] });
      done.linked += aliases.length;
    } catch (e) { done.errors.push(`${aliases.join('، ')}: ${e.message}`); }
  }
  for (const c of creates) {
    try { await create(officeId, userId, c); done.created++; }
    catch (e) { done.errors.push(`${c?.name}: ${e.message}`); }
  }
  return done;
}

// ─── الأساس من ملف ستوك ───────────────────────────────────────
// ملف الستوك (مصفوفة: صف المناطق ثم صف المذاخر) هو مرجع أسماء المذاخر لكل محافظة
// (قرار 2026-12-12): اسم العمود = الاسم الأساس، والمنطقة تحدد المحافظة (زونات بغداد
// «الرصافة/الحارثية م/الحارثية ح» = بغداد). نفس الاسم في محافظتين = مذخران.

export async function stockFiles(officeId) {
  const files = await prisma.salesDataFile.findMany({
    where: { user: { officeId } },
    select: { id: true, name: true, uploadedAt: true, user: { select: { displayName: true, username: true } } },
    orderBy: { uploadedAt: 'desc' }, take: 60,
  });
  return files.map(f => ({ id: f.id, name: f.name, uploadedAt: f.uploadedAt, owner: f.user?.displayName?.trim() || f.user?.username || '' }));
}

// ─── المحافظة الفعلية، الدمج ───────────────────────────────────

/** مذخر دليل فعلي (رقم/كروب) — لا يُحذف بالدمج أبداً */
const isDirectory = (w) => !!(String(w?.phone ?? '').trim() || w?.groupLink || w?.groupJid);

/** مذاخر مُشار إليها (طلبيات، إرسال، توزيع، بدائل) — لا تُحذف بالدمج */
async function referencedIds(ids) {
  const out = new Set();
  if (!ids.length) return out;
  const [orders, sends, dispatches, wb, ob] = await Promise.all([
    prisma.repOrder.groupBy({ by: ['warehouseId'], where: { warehouseId: { in: ids } } }),
    prisma.repOrderSend.groupBy({ by: ['warehouseId'], where: { warehouseId: { in: ids } } }),
    prisma.warehouseDispatch.groupBy({ by: ['warehouseId'], where: { warehouseId: { in: ids } } }),
    prisma.orderWarehouse.findMany({ where: { backupWarehouseIds: { hasSome: ids } }, select: { backupWarehouseIds: true } }),
    prisma.repOrder.findMany({ where: { backupWarehouseIds: { hasSome: ids } }, select: { backupWarehouseIds: true } }),
  ]);
  for (const r of [...orders, ...sends, ...dispatches]) if (r.warehouseId != null) out.add(r.warehouseId);
  const idSet = new Set(ids);
  for (const r of [...wb, ...ob]) for (const id of r.backupWarehouseIds ?? []) if (idSet.has(id)) out.add(id);
  return out;
}

const normProv = (p) => (p ? (provinceOfRegion(p) ?? p) : null);

/** حالة المكتب: صفوف الدليل + القاعدة + المحافظة الفعلية لكل مذخر + المُشار إليه */
async function officeState(officeId) {
  const [rows, reg] = await Promise.all([
    prisma.orderWarehouse.findMany({
      where: { officeId },
      select: { id: true, name: true, province: true, aliases: true, phone: true, groupLink: true, groupJid: true, commercialRepId: true },
    }),
    loadRegistry(officeId),
  ]);
  const byId = new Map(rows.map(w => [w.id, w]));
  // لاحقة الاسم/البديل («شبر - بغداد») تغلب المحفوظة: محفوظات قديمة أخذت مدينة الصيدلية
  const eff = new Map(reg.entries.map(e => [e.id, (byId.get(e.id) && suffixProvince(byId.get(e.id))) || e.province || null]));
  const refd = await referencedIds(rows.map(w => w.id));
  const removable = (id) => { const w = byId.get(id); return !!w && !isDirectory(w) && !refd.has(id); };
  // الحارس: مذخر الدليل، ثم المُشار إليه، ثم المحفوظ أصلاً بالمحافظة، ثم الأقدم
  const rank = (id, province) => {
    const w = byId.get(id);
    return [isDirectory(w) ? 0 : 1, refd.has(id) ? 0 : 1, normProv(w?.province) === province ? 0 : 1, id];
  };
  const sortKeeperFirst = (ids, province) => [...ids].sort((a, b) => {
    const ra = rank(a, province), rb = rank(b, province);
    for (let i = 0; i < ra.length; i++) if (ra[i] !== rb[i]) return ra[i] - rb[i];
    return 0;
  });
  return { rows, byId, reg, eff, refd, removable, sortKeeperFirst };
}

/**
 * مجموعة واحدة: الحارس يأخذ الاسم والمحافظة، والمكررات تُدمج فيه (أسماؤها تصير
 * أسماء بديلة له) ثم تُحذف — كلها في معاملة واحدة.
 */
async function applyGroup(officeId, keeperId, { name, province }, mergeIds = []) {
  const r = await prisma.$transaction(async (tx) => {
    const rows = await tx.orderWarehouse.findMany({ where: { officeId, id: { in: [keeperId, ...mergeIds] } } });
    const keeper = rows.find(w => w.id === keeperId);
    if (!keeper) throw new RegistryError('المذخر غير موجود', 404);
    const others = rows.filter(w => w.id !== keeperId);
    const finalName = clean(name) ?? keeper.name;
    const aliases = cleanAliases([
      ...(keeper.aliases ?? []),
      ...(finalName !== keeper.name ? [keeper.name] : []),
      ...others.flatMap(o => [o.name, ...(o.aliases ?? [])]),
    ], finalName);
    await tx.orderWarehouse.update({
      where: { id: keeper.id },
      data: {
        name: finalName, province: province ?? keeper.province, aliases,
        commercialRepId: keeper.commercialRepId ?? others.find(o => o.commercialRepId)?.commercialRepId ?? null,
      },
    });
    if (finalName !== keeper.name) await tx.repOrder.updateMany({ where: { warehouseId: keeper.id }, data: { warehouseName: finalName } });
    if (others.length) await tx.orderWarehouse.deleteMany({ where: { officeId, id: { in: others.map(o => o.id) } } });
    return { merged: others.length };
  });
  invalidateRegistry(officeId);
  return r;
}

// ─── تصحيح المحافظات من أسماء المذاخر ──────────────────────────
// اقتراحات قديمة (قبل 2026-12-12 مساءً) أخذت «المدينة» في ميركاتو/اللكوديشن — مدينة
// الصيدلية — محافظةً للمذخر: «شبر - بغداد» حُفظ في ديالى. لاحقة الاسم تشهد بالصحيح.

async function planProvinceFixes(officeId) {
  const st = await officeState(officeId);
  const moves = [];
  for (const w of st.rows) {
    const stored = normProv(w.province);
    const sp = suffixProvince(w);
    if (stored && sp && sp !== stored) moves.push({ id: w.id, name: w.name, from: w.province, to: sp });
  }
  const moved = new Set(moves.map(m => m.id));
  // ما صار مكرراً في محافظته الصحيحة (نفس الاسم/البديل) ⟵ دمج
  const parent = new Map(st.reg.entries.map(e => [e.id, e.id]));
  const find = (x) => { while (parent.get(x) !== x) { parent.set(x, parent.get(parent.get(x))); x = parent.get(x); } return x; };
  const firstByKey = new Map();
  for (const e of st.reg.entries) {
    const p = st.eff.get(e.id);
    if (!p) continue;
    for (const k of e.keys) {
      const kk = `${k}|${p}`;
      if (firstByKey.has(kk)) parent.set(find(e.id), find(firstByKey.get(kk)));
      else firstByKey.set(kk, e.id);
    }
  }
  const groups = new Map();
  for (const e of st.reg.entries) {
    if (!st.eff.get(e.id)) continue;
    const r = find(e.id);
    if (!groups.has(r)) groups.set(r, []);
    groups.get(r).push(e.id);
  }
  const merges = [];
  for (const ids of groups.values()) {
    if (ids.length < 2 || !ids.some(id => moved.has(id))) continue;
    const province = st.eff.get(ids[0]);
    const [keeperId, ...rest] = st.sortKeeperFirst(ids, province);
    merges.push({
      keeperId, keeperName: st.byId.get(keeperId)?.name, province,
      mergeIds: rest.filter(st.removable),
      mergeNames: rest.filter(st.removable).map(id => st.byId.get(id)?.name),
      kept: rest.filter(id => !st.removable(id)).map(id => st.byId.get(id)?.name),
    });
  }
  return { moves, merges };
}

export async function provinceFixesPreview(officeId) {
  return planProvinceFixes(officeId);
}

export async function applyProvinceFixes(officeId) {
  const { moves, merges } = await planProvinceFixes(officeId);
  const done = { moved: 0, merged: 0, errors: [] };
  const mergedAway = new Set(merges.flatMap(g => g.mergeIds));
  for (const m of moves) {
    if (mergedAway.has(m.id)) continue; // يُدمج في حارسه أدناه
    try {
      await prisma.orderWarehouse.updateMany({ where: { id: m.id, officeId }, data: { province: m.to } });
      done.moved++;
    } catch (e) { done.errors.push(`${m.name}: ${e.message}`); }
  }
  invalidateRegistry(officeId);
  for (const g of merges) {
    if (!g.mergeIds.length) continue;
    try { done.merged += (await applyGroup(officeId, g.keeperId, { province: g.province }, g.mergeIds)).merged; }
    catch (e) { done.errors.push(`${g.keeperName}: ${e.message}`); }
  }
  return done;
}

// ─── الأساس من ملف ستوك (تتمة) ─────────────────────────────────

/** «سنايا» ⊂ «سنايا الدواء»: أحدهما بداية الآخر بكلمة كاملة */
const wordPrefix = (a, b) => {
  const [s, l] = a.length <= b.length ? [a, b] : [b, a];
  return s.length >= 3 && s !== l && l.startsWith(s + ' ');
};

/** noLoose: «اسم|محافظة» لأعمدة رفض المستخدم توحيدها بالتشابه — تُضاف مذاخر جديدة */
async function planFromStockFile(officeId, fileId, { noLoose = [] } = {}) {
  const { asArray } = await import('../../lib/stockMatrix.js');
  const file = await prisma.salesDataFile.findFirst({ where: { id: Number(fileId) || 0, user: { officeId } } });
  if (!file) throw new RegistryError('ملف الستوك غير موجود', 404);
  const cols = asArray(file.areaCols)
    .map(c => ({ name: clean(c?.label), zone: clean(c?.region, 60) }))
    .filter(c => c.name);
  if (!cols.length) throw new RegistryError('لا أعمدة مذاخر في هذا الملف');

  const st = await officeState(officeId);
  // محافظات الملف، ولكل اسم: المحافظات التي يذكره فيها الملف
  const fileProvs = new Set();
  const keyProvs = new Map();
  for (const c of cols) {
    const p = provinceOfRegion(c.zone);
    if (!p) continue;
    fileProvs.add(p);
    const k = warehouseNameKey(c.name);
    if (!keyProvs.has(k)) keyProvs.set(k, new Set());
    keyProvs.get(k).add(p);
  }

  const taken = new Set(); // مذاخر القاعدة التي طوبقت (لا تُطابَق مرتين)
  const seen = new Set();  // اسم|محافظة مكرر داخل الملف
  const plan = [];
  for (const c of cols) {
    const province = provinceOfRegion(c.zone);
    const key = warehouseNameKey(c.name);
    const dupKey = `${key}|${province ?? c.zone ?? ''}`;
    if (seen.has(dupKey)) continue;
    seen.add(dupKey);
    const cands = (st.reg.byKey.get(key) ?? []).filter(e => !taken.has(e.id));
    // مذخر القاعدة بنفس الاسم في نفس المحافظة (الفعلية: لاحقة الاسم تغلب المحفوظة)
    const inProv = province ? cands.filter(e => st.eff.get(e.id) === province) : [];
    const noProv = cands.filter(e => !st.eff.get(e.id));
    // مذخر بلا رقم حُفظ بمحافظة من محافظات الملف لا يذكر الملف فيها هذا الاسم، والملف
    // يذكره في محافظة واحدة فقط ⟵ هو نفسه حُفظ خطأً (أثر مدينة الصيدلية)
    const kp = keyProvs.get(key);
    const stray = province && kp?.size === 1 ? cands.filter(e => {
      const ep = st.eff.get(e.id); const w = st.byId.get(e.id);
      return ep && ep !== province && fileProvs.has(ep) && !kp.has(ep) && w && !suffixProvince(w) && !isDirectory(w);
    }) : [];
    const group = [...(inProv.length ? inProv : (noProv.length === 1 ? noProv : [])), ...stray].map(e => e.id);
    if (!group.length) {
      plan.push({ action: 'create', name: c.name, zone: c.zone, province, key, ambiguous: noProv.length > 1 ? noProv.map(e => e.name) : null });
      continue;
    }
    for (const id of group) taken.add(id);
    plan.push(groupRow(st, c, province, group));
  }

  // الجولة الثانية — بعد كل المطابقات التامة: «سنايا» في الملف = «سنايا الدواء» في القاعدة
  // (نفس المحافظة، بداية بكلمة كاملة، وحيد من الطرفين). المستخدم يرفضه من المعاينة.
  const skip = new Set(noLoose.map(String));
  const creates = plan.filter(p => p.action === 'create' && p.province && !skip.has(`${p.name}|${p.province}`));
  const looseOf = new Map(); // planRow → [entryId]
  const claims = new Map();  // entryId → عدد الأعمدة التي تشبهه
  for (const p of creates) {
    const hits = st.reg.entries.filter(e => !taken.has(e.id) && st.eff.get(e.id) === p.province
      && [...e.keys].some(k => wordPrefix(k, p.key)));
    looseOf.set(p, hits.map(e => e.id));
    for (const e of hits) claims.set(e.id, (claims.get(e.id) ?? 0) + 1);
  }
  for (const p of creates) {
    const ids = looseOf.get(p);
    if (ids.length !== 1 || claims.get(ids[0]) !== 1) continue;
    taken.add(ids[0]);
    Object.assign(p, groupRow(st, p, p.province, ids), { loose: true });
  }
  for (const p of plan) delete p.key;

  // مذاخر بلا رقم في محافظات الملف لا يذكرها الملف — للمراجعة (قد تكون محافظتها خطأ)
  const orphans = st.reg.entries
    .filter(e => !taken.has(e.id) && fileProvs.has(st.eff.get(e.id)) && !isDirectory(st.byId.get(e.id)))
    .map(e => ({ id: e.id, name: e.name, province: st.eff.get(e.id) }))
    .sort((a, b) => a.province.localeCompare(b.province, 'ar') || a.name.localeCompare(b.name, 'ar'));
  return { file: { id: file.id, name: file.name }, plan, orphans };
}

/** صف خطة لمجموعة مذاخر القاعدة التي هي عمود الملف c: الحارس + ما يُدمج فيه */
function groupRow(st, c, province, group) {
  const [keeperId, ...rest] = st.sortKeeperFirst(group, province);
  const keeper = st.byId.get(keeperId);
  const action = keeper.name.trim() !== c.name ? 'rename' : (normProv(keeper.province) === province ? 'same' : 'province');
  return {
    action, name: c.name, zone: c.zone, province,
    existingId: keeperId, existingName: keeper.name, existingProvince: keeper.province,
    merge: rest.filter(st.removable).map(id => ({ id, name: st.byId.get(id)?.name, province: st.byId.get(id)?.province ?? null })),
    kept: rest.filter(id => !st.removable(id)).map(id => st.byId.get(id)?.name),
  };
}

export async function stockFilePreview(officeId, fileId, opts) {
  return planFromStockFile(officeId, fileId, opts);
}

/** تطبيق: الاسم الأساس من الملف، الاسم القديم يُحفظ اسماً بديلاً، والمحافظة صريحة، والمكرر يُدمج */
export async function stockFileApply(officeId, userId, fileId, opts) {
  const { plan } = await planFromStockFile(officeId, fileId, opts);
  const done = { renamed: 0, created: 0, province: 0, same: 0, merged: 0, errors: [] };
  for (const p of plan) {
    try {
      if (p.action === 'create') {
        await create(officeId, userId, { name: p.name, province: p.province });
        done.created++;
        continue;
      }
      if (p.action !== 'same' || p.merge.length) {
        done.merged += (await applyGroup(officeId, p.existingId, { name: p.name, province: p.province }, p.merge.map(m => m.id))).merged;
      }
      done[p.action === 'rename' ? 'renamed' : p.action === 'province' ? 'province' : 'same']++;
    } catch (e) { done.errors.push(`${p.name} (${p.province ?? p.zone}): ${e.message}`); }
  }
  invalidateRegistry(officeId);
  return done;
}
