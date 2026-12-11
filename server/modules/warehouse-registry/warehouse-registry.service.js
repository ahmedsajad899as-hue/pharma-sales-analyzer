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

// ─── التوحيد بالذكاء الاصطناعي ────────────────────────────────

const AI_CHUNK = 120;

function buildAiPrompt(entries, names) {
  const reg = entries.map(e => `${e.id} | ${e.name}${e.province ? ` | ${e.province}` : ''}${e.aliases.length ? ` | يُكتب أيضاً: ${e.aliases.join('، ')}` : ''}`).join('\n');
  const list = names.map((n, i) => `${i} | ${n.name} | ${n.province ?? n.region ?? '—'} | ${n.sources.join('، ')}`).join('\n');
  return `أنت خبير بأسماء مذاخر الأدوية في العراق. لديك «قاعدة المذاخر» لمكتب علمي (رقم | الاسم | المحافظة | أسماء بديلة):
${reg || '(فارغة)'}

وهذه أسماء مذاخر وردت في ملفات المبيعات (ميركاتو، اللكوديشن، مبيع المكتب، الستوك) ولم تُطابَق (رقم | الاسم كما ورد | المحافظة | المصدر):
${list}

لكل اسم: هل هو نفس مذخر موجود في القاعدة؟ القواعد:
- نفس المذخر يُكتب بصيغ مختلفة: بادئة «مذخر/شركة/مكتب»، لاحقة المحافظة («- بغداد»، «/ الحلة»)، «ال» التعريف، أخطاء إملائية، اختصار («العناية» = «العناية الطبية»).
- لا تطابق عبر محافظتين مختلفتين إن كانت محافظة الاسم معروفة: «الناقوس» في تكريت ليس «الناقوس الفضي» في بغداد.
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

async function planFromStockFile(officeId, fileId) {
  const { asArray } = await import('../../lib/stockMatrix.js');
  const file = await prisma.salesDataFile.findFirst({ where: { id: Number(fileId) || 0, user: { officeId } } });
  if (!file) throw new RegistryError('ملف الستوك غير موجود', 404);
  const cols = asArray(file.areaCols)
    .map(c => ({ name: clean(c?.label), zone: clean(c?.region, 60) }))
    .filter(c => c.name);
  if (!cols.length) throw new RegistryError('لا أعمدة مذاخر في هذا الملف');

  const reg = await loadRegistry(officeId);
  const taken = new Set(); // مذاخر القاعدة التي طوبقت (لا تُطابَق مرتين)
  const seen = new Set();  // اسم|محافظة مكرر داخل الملف
  const plan = [];
  for (const c of cols) {
    const province = provinceOfRegion(c.zone);
    const key = warehouseNameKey(c.name);
    const dupKey = `${key}|${province ?? c.zone ?? ''}`;
    if (seen.has(dupKey)) continue;
    seen.add(dupKey);
    // مذخر القاعدة بنفس المحافظة ونفس الاسم (أو اسمه الأساس قبل «/»)؛ وإلا بلا محافظة
    const cands = (reg.byKey.get(key) ?? []).filter(e => !taken.has(e.id));
    const same = cands.filter(e => province && e.province === province);
    const noProv = cands.filter(e => !e.province);
    const hit = same.length === 1 ? same[0] : (!same.length && noProv.length === 1 ? noProv[0] : null);
    if (hit) {
      taken.add(hit.id);
      const rename = warehouseNameKey(hit.name) !== key || hit.name.trim() !== c.name;
      plan.push({ action: rename ? 'rename' : (hit.province === province ? 'same' : 'province'), name: c.name, zone: c.zone, province, existingId: hit.id, existingName: hit.name, existingProvince: hit.province });
    } else {
      plan.push({ action: 'create', name: c.name, zone: c.zone, province, ambiguous: same.length > 1 ? same.map(e => e.name) : null });
    }
  }
  return { file: { id: file.id, name: file.name }, plan };
}

export async function stockFilePreview(officeId, fileId) {
  return planFromStockFile(officeId, fileId);
}

/** تطبيق: الاسم الأساس من الملف، الاسم القديم يُحفظ اسماً بديلاً، والمحافظة صريحة */
export async function stockFileApply(officeId, userId, fileId) {
  const { plan } = await planFromStockFile(officeId, fileId);
  const done = { renamed: 0, created: 0, province: 0, same: 0, errors: [] };
  for (const p of plan) {
    try {
      if (p.action === 'create') {
        await create(officeId, userId, { name: p.name, province: p.province });
        done.created++;
      } else if (p.action === 'rename') {
        const w = await getEntry(officeId, p.existingId);
        const aliases = [...(w.aliases ?? []), w.name].filter(a => warehouseNameKey(a) !== warehouseNameKey(p.name));
        await update(officeId, w.id, { name: p.name, province: p.province, aliases });
        done.renamed++;
      } else if (p.action === 'province') {
        await update(officeId, p.existingId, { province: p.province });
        done.province++;
      } else done.same++;
    } catch (e) { done.errors.push(`${p.name} (${p.province ?? p.zone}): ${e.message}`); }
  }
  return done;
}
