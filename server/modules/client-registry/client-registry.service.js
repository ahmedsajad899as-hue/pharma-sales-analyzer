/**
 * قاعدة الزبائن — قاعدة واحدة لكل المكاتب (/api/client-registry وللسوبر أدمن /api/sa/client-registry).
 * المجاميع دائماً كاملة: مربوط + غير مربوط + مذاخر + مُستثنى + صفوف بلا اسم = كل المبيعات.
 * النطاق والحفظ في client-registry.core.js، والمصادر والملفات في client-registry.sources.js.
 */
import { distanceMeters } from '../../lib/geo.js';
import { findDoctorDuplicates } from '../../lib/doctorRegistryMatch.js';
import { invalidateRegistry, loadRegistry, resolveInRegistry } from '../../lib/warehouseRegistry.js';
import { clientNameKey, findDuplicatePairs, nameSlot, resolveClient } from '../../lib/clientMatch.js';
import {
  aggregateOrders, aggregateSales, aggregateVisits, channelOf, clearFileNames, dateWhere, inPeriod, pairKey, parsePeriod, pickSalesAccount,
} from './client-registry.activity.js';
import {
  accountsOf, addNet, clean, ClientError, decisionOffice, emptyStat, getClient, intIds, invalidateClientRegistry, KINDS,
  loadClientRegistry, logChange, makeResolver, prisma, readSales, saveNames, scopesOf,
} from './client-registry.core.js';
import { resetSalesSync, SALES_SOURCES, UNLINKED_MAX } from './client-registry.sources.js';

export { ClientError };
export { deleteImport, importFile, sources, syncSales, unlinked } from './client-registry.sources.js';

// ─── القائمة + التغطية ─────────────────────────────────────────
export async function overview(ctx, query) {
  const period = parsePeriod(query);
  const [reg, scopes] = await Promise.all([loadClientRegistry(), scopesOf(ctx)]);
  const stats = new Map();
  const statOf = (id) => {
    let s = stats.get(id);
    if (!s) { s = { ch: {}, last: 0, visits: 0, lastVisit: 0, orders: 0 }; stats.set(id, s); }
    return s;
  };
  const totals = { linked: emptyStat(), unlinked: emptyStat(), warehouses: emptyStat(), ignored: emptyStat(), noName: emptyStat(), undatedRows: 0 };
  const unlinkedNames = new Set(), months = new Set();
  let visitsLinked = 0, visitsUnlinked = 0;
  for (const scope of scopes) {
    const [raw, visits, orders] = await Promise.all([
      readSales(scope.account), aggregateVisits(scope.userIds, period), aggregateOrders(scope.orderWhere, period),
    ]);
    const sales = aggregateSales(raw.rows, period);
    const resolve = makeResolver(reg, scope.officeId);
    sales.months.forEach(m => months.add(m));
    totals.undatedRows += raw.undatedDropped;
    for (const f of ['n', 'qty', 'iqd']) totals.noName[f] += sales.noName[f];
    for (const g of sales.groups) {
      const r = resolve(g.name, g.areaName);
      if (r.status === 'linked') {
        const s = statOf(r.client.id);
        for (const [ch, c] of Object.entries(g.ch)) {
          const t = s.ch[ch] ?? (s.ch[ch] = emptyStat());
          t.n += c.n; t.qty += c.qty; t.iqd += c.iqd;
          if (ch !== 'returns' && c.last > s.last) s.last = c.last;
        }
        addNet(totals.linked, g);
      } else if (r.status === 'ignored') addNet(totals.ignored, g);
      else if (g.warehouse) addNet(totals.warehouses, g);
      else {
        addNet(totals.unlinked, g);
        if (SALES_SOURCES.some(ch => g.ch[ch])) unlinkedNames.add(nameSlot(clientNameKey(g.name) || g.name, reg.refOf(g.areaName).key));
      }
    }
    for (const v of visits) {
      const r = resolve(v.name, v.areaName);
      if (r.status !== 'linked') { visitsUnlinked += v.n; continue; }
      visitsLinked += v.n;
      const s = statOf(r.client.id);
      s.visits += v.n; s.lastVisit = Math.max(s.lastVisit, v.last);
    }
    for (const o of orders) {
      const r = resolve(o.name, o.areaName);
      if (r.status === 'linked') statOf(r.client.id).orders += o.n;
    }
  }
  return {
    caps: { manage: !!ctx.sa, warehouses: !!ctx.officeId && ctx.role !== 'company_manager' },
    accounts: accountsOf(scopes), months: [...months].sort().reverse(),
    clients: [...reg.views.values()].map(({ merged, notes, phones, ...v }) => ({
      ...v, hasNotes: !!notes, aka: merged.map(m => m.name), doctors: reg.doctors.ofClient.get(v.id)?.length ?? 0, ...(stats.get(v.id) ?? {}),
    })),
    doctorsTotal: reg.doctors.views.size,
    totals, unlinkedNames: unlinkedNames.size, visitsLinked, visitsUnlinked,
  };
}

// ─── الربط والإنشاء ────────────────────────────────────────────
/** clientId فارغ = «ليس زبوناً يُسجَّل»: لا يُسأل عنه ثانيةً ويبقى مبيعه في المجموع */
export async function linkName(ctx, body) {
  const reg = await loadClientRegistry();
  const target = body?.clientId == null ? null : await getClient(body.clientId);
  const clientId = target?.id ?? null;
  const rowIds = ctx.sa ? intIds(body?.rowIds) : [];
  if (rowIds.length) await prisma.registeredImportRow.updateMany({ where: { id: { in: rowIds } }, data: target ? { clientId } : { skipped: true } });
  const slots = rowIds.length ? []
    : await saveNames(reg, ctx.userId, [{ name: body?.name, areaName: body?.areaName, clientId, officeId: decisionOffice(ctx, reg, { ...body, clientId }) }]);
  await logChange(ctx, {
    kind: 'client', action: 'link', targetId: clientId, after: { slots, rowIds },
    title: target ? `«${clean(body.name)}» = ${target.name}` : `«${clean(body?.name)}» ليس زبوناً`,
  });
  invalidateClientRegistry();
}

export async function unlinkName(ctx, nameId) {
  const row = await prisma.registeredClientName.findUnique({ where: { id: Number(nameId) || 0 } });
  if (!row) throw new ClientError('الربط غير موجود', 404);
  if (!ctx.sa && row.officeId && row.officeId !== ctx.officeId) throw new ClientError('هذا الربط لمكتب آخر', 403);
  await prisma.registeredClientName.delete({ where: { id: row.id } });
  const { id, createdAt, createdById, ...name } = row;
  await logChange(ctx, { kind: 'client', action: 'unlink', targetId: row.clientId, title: `فُكّ ربط «${row.rawName}»`, before: { name } });
  invalidateClientRegistry();
}

function coord(v, max) {
  if (v == null || v === '') return null;
  const n = Number(v);
  if (!Number.isFinite(n) || Math.abs(n) > max) throw new ClientError('إحداثيات الموقع غير صالحة');
  return n;
}
const TEXT_FIELDS = [['areaName', 120], ['province', 60], ['address', 300], ['phone', 60], ['ownerName', 120]];
function fieldsFrom(body = {}) {
  const d = {};
  if (body.name !== undefined) {
    d.name = clean(body.name);
    if (!d.name || !clientNameKey(d.name)) throw new ClientError('اكتب اسماً يميّز الزبون');
  }
  for (const [f, max] of TEXT_FIELDS) if (body[f] !== undefined) d[f] = clean(body[f], max);
  if (body.notes !== undefined) d.notes = String(body.notes ?? '').trim().slice(0, 2000) || null;
  if (body.kind !== undefined) {
    if (!KINDS.has(body.kind)) throw new ClientError('نوع غير معروف');
    d.kind = body.kind;
  }
  if (body.status !== undefined) d.status = body.status === 'closed' ? 'closed' : 'active';
  if (body.lat !== undefined || body.lng !== undefined) {
    d.latitude = coord(body.lat, 90); d.longitude = coord(body.lng, 180);
    if ((d.latitude == null) !== (d.longitude == null)) throw new ClientError('الموقع يحتاج خط العرض والطول معاً');
  }
  return d;
}

/** body.from = { name, areaName, officeId?, rowIds? }: الاسم كما ورد في المصدر، يُحفظ مربوطاً بالزبون الجديد */
export async function create(ctx, body) {
  const reg = await loadClientRegistry();
  const d = fieldsFrom({ ...body, name: body?.name ?? '' });
  const hit = resolveClient(reg.index, d.name, reg.refOf(d.areaName, d.province));
  if (hit.status === 'linked') {
    throw new ClientError(`«${hit.client.name}» مسجّل أصلاً${hit.client.areaName ? ` في ${hit.client.areaName}` : ''}`, 409);
  }
  const c = await prisma.registeredClient.create({ data: { ...d, source: body?.from ? 'files' : 'manual', createdById: ctx.userId } });
  const rowIds = ctx.sa ? intIds(body?.from?.rowIds) : [];
  let slots = [];
  if (rowIds.length) await prisma.registeredImportRow.updateMany({ where: { id: { in: rowIds } }, data: { clientId: c.id } });
  else if (body?.from?.name) {
    slots = await saveNames(reg, ctx.userId, [{ name: body.from.name, areaName: body.from.areaName, clientId: c.id, officeId: decisionOffice(ctx, reg, { ...body.from, clientId: c.id }) }]);
  }
  await logChange(ctx, { kind: 'client', action: 'create', targetId: c.id, title: `أُضيفت ${c.name}${c.areaName ? ` — ${c.areaName}` : ''}`, after: { clientIds: [c.id], slots, rowIds } });
  invalidateClientRegistry();
  return { id: c.id };
}

/** قبول جماعي من تبويب «غير مربوطة»: links = [{name, areaName, clientId, officeId, rowIds}]، creates = [{name, areaName, kind}] */
export async function bulk(ctx, body) {
  const links = body?.links ?? [], creates = body?.creates ?? [];
  if (!Array.isArray(links) || !Array.isArray(creates)) throw new ClientError('طلب غير صالح');
  if (links.length + creates.length > UNLINKED_MAX) throw new ClientError('القائمة كبيرة — قسّمها');
  const reg = await loadClientRegistry();
  const ok = links.filter(l => reg.views.has(Number(l?.clientId)) && clientNameKey(l?.name))
    .map(l => ({ ...l, clientId: Number(l.clientId), rowIds: ctx.sa ? intIds(l.rowIds) : [] }));
  for (const l of ok) if (l.rowIds.length) await prisma.registeredImportRow.updateMany({ where: { id: { in: l.rowIds } }, data: { clientId: l.clientId } });
  const slots = await saveNames(reg, ctx.userId, ok.filter(l => !l.rowIds.length)
    .map(l => ({ name: l.name, areaName: l.areaName, clientId: l.clientId, officeId: decisionOffice(ctx, reg, l) })));
  const seen = new Set(), rows = [];
  for (const c of creates) {
    const name = clean(c?.name), areaName = clean(c?.areaName, 120);
    const key = name && clientNameKey(name);
    if (!key) continue;
    const ref = reg.refOf(areaName);
    const slot = nameSlot(key, ref.key);
    if (seen.has(slot) || resolveClient(reg.index, name, ref).status !== 'unknown') continue;
    seen.add(slot);
    rows.push({ name, areaName, kind: KINDS.has(c.kind) ? c.kind : 'pharmacy', source: 'files', createdById: ctx.userId });
  }
  const made = rows.length ? await prisma.registeredClient.createManyAndReturn({ data: rows, select: { id: true } }) : [];
  if (made.length || ok.length) {
    await logChange(ctx, { kind: 'client', action: 'ingest', title: `دفعة: أُضيف ${made.length} ورُبط ${ok.length}`, after: { clientIds: made.map(m => m.id), slots, rowIds: ok.flatMap(l => l.rowIds) } });
  }
  invalidateClientRegistry();
  return { linked: ok.length, created: rows.length, skipped: links.length + creates.length - ok.length - rows.length };
}

const pick = (row, keys) => Object.fromEntries(keys.map(k => [k, row[k]]));
/** «ليس زبوناً»: يختفي من القاعدة ويبقى مبيعه في المجموع. قرار على الجميع، فهو للسوبر أدمن */
function removal(ctx, body) {
  if (body?.status !== 'removed') return false;
  if (!ctx.sa) throw new ClientError('الحذف من القاعدة المشتركة للسوبر أدمن', 403);
  return true;
}
export async function update(ctx, id, body) {
  const c = await getClient(id);
  const d = fieldsFrom(body);
  if (removal(ctx, body)) d.status = 'removed';
  if (!Object.keys(d).length) return;
  const reg = await loadClientRegistry();
  const name = d.name ?? c.name, area = d.areaName !== undefined ? d.areaName : c.areaName;
  const oldSlot = nameSlot(clientNameKey(c.name), reg.refOf(c.areaName).key);
  if (nameSlot(clientNameKey(name), reg.refOf(area).key) !== oldSlot) {
    const hit = resolveClient(reg.index, name, reg.refOf(area, d.province ?? c.province));
    if (hit.status === 'linked' && hit.client.id !== c.id) {
      throw new ClientError(`«${hit.client.name}» مسجّل بهذا الاسم في المحافظة نفسها — ${ctx.sa ? 'ادمجهما بدل تغيير الاسم' : 'اطلب من السوبر أدمن دمجهما'}`, 409);
    }
    // ما كان يُربط بالاسم والمنطقة القديمين يبقى مربوطاً باسم محفوظ
    if (!reg.index.decisions.has(`0#${oldSlot}`)) await saveNames(reg, ctx.userId, [{ name: c.name, areaName: c.areaName, clientId: c.id }]);
  }
  await prisma.registeredClient.update({ where: { id: c.id }, data: { ...d, updatedById: ctx.userId } });
  await logChange(ctx, { kind: 'client', action: 'update', targetId: c.id, title: d.status === 'removed' ? `حُذفت ${c.name}` : `عُدّلت ${c.name}`, before: pick(c, Object.keys(d)), after: d });
  invalidateClientRegistry();
}

// ─── التكرار والدمج ────────────────────────────────────────────
export async function duplicates() {
  const reg = await loadClientRegistry();
  const view = (id) => reg.views.get(id);
  const pairs = await findDuplicatePairs(reg.index, reg.clients, reg.refOf, {
    distance: (a, b) => {
      const x = view(a.id), y = view(b.id);
      return x?.lat != null && y?.lat != null ? distanceMeters(x.lat, x.lng, y.lat, y.lng) : null;
    },
    phonesOf: (c) => view(c.id)?.phones ?? [],
  });
  const brief = (id) => {
    const { name, areaName, province, phone, lat, lng, inField, inImport, status } = view(id);
    return { id, name, areaName, province, phone, lat, lng, inField, inImport, status };
  };
  return { pairs: pairs.map(p => ({ ...p, a: brief(p.a), b: brief(p.b) })) };
}

const MODELS = { client: prisma.registeredClient, doctor: prisma.registeredDoctor };
/** دمج أزواج بالتتابع: إن دُمج أحد الطرفين قبلها يُتبع إلى السجل الباقي */
async function mergePairs(ctx, kind, body) {
  const pairs = Array.isArray(body?.pairs) ? body.pairs : [body ?? {}];
  if (pairs.length > 500) throw new ClientError('القائمة كبيرة — قسّمها');
  const model = MODELS[kind];
  const rootOf = async (id) => {
    let r = await model.findUnique({ where: { id: Number(id) || 0 } });
    for (let i = 0; r?.mergedIntoId && i < 20; i++) r = await model.findUnique({ where: { id: r.mergedIntoId } });
    return r && r.status !== 'removed' ? r : null;
  };
  let merged = 0;
  for (const { keepId, mergeId } of pairs) {
    const keep = await rootOf(keepId), other = await rootOf(mergeId);
    if (!keep || !other || keep.id === other.id) {
      if (pairs.length === 1) throw new ClientError(keep && other ? 'هما سجل واحد أصلاً — حدّث الصفحة' : 'السجل غير موجود', keep && other ? 409 : 404);
      continue;
    }
    await model.update({ where: { id: other.id }, data: { mergedIntoId: keep.id, updatedById: ctx.userId } });
    await logChange(ctx, { kind, action: 'merge', targetId: other.id, title: `دُمج «${other.name}»${other.areaName ? ` (${other.areaName})` : ''} في «${keep.name}»` });
    merged++;
  }
  invalidateClientRegistry();
  return { merged };
}
async function splitOff(ctx, kind, id) {
  const r = await MODELS[kind].findUnique({ where: { id: Number(id) || 0 } });
  if (!r) throw new ClientError('السجل غير موجود', 404);
  await MODELS[kind].update({ where: { id: r.id }, data: { mergedIntoId: null } });
  await logChange(ctx, { kind, action: 'unmerge', targetId: r.id, title: `فُكّ دمج «${r.name}»` });
  invalidateClientRegistry();
}
async function markNotSame(kind, body) {
  const a = Number(body?.a) || 0, b = Number(body?.b) || 0;
  const x = await MODELS[kind].findUnique({ where: { id: a } });
  if (!x || !b) throw new ClientError('السجل غير موجود', 404);
  if (!x.notSameIds.includes(b)) await MODELS[kind].update({ where: { id: a }, data: { notSameIds: { push: b } } });
  invalidateClientRegistry();
}
export const merge = (ctx, body) => mergePairs(ctx, 'client', body);
export const mergeDoctors = (ctx, body) => mergePairs(ctx, 'doctor', body);
export const unmerge = (ctx, id) => splitOff(ctx, 'client', id);
export const unmergeDoctor = (ctx, id) => splitOff(ctx, 'doctor', id);
export const notSame = (body) => markNotSame('client', body);
export const notSameDoctors = (body) => markNotSame('doctor', body);

// ─── الأطباء المرتبطون بالصيدليات ───────────────────────────────
export async function doctors() {
  const reg = await loadClientRegistry();
  return {
    doctors: [...reg.doctors.views.values()].map(({ ref, notSameIds, clientIds, ...d }) => ({
      ...d, clients: clientIds.map(id => { const c = reg.views.get(id); return { id, name: c.name, areaName: c.areaName }; }),
    })),
  };
}
export async function saveDoctor(ctx, id, body = {}) {
  const d = {};
  if (!id || body.name !== undefined) { d.name = clean(body.name); if (!d.name || d.name.length < 3) throw new ClientError('اكتب اسم الطبيب'); }
  for (const [f, max] of [['specialty', 120], ['areaName', 120], ['phone', 60]]) if (body[f] !== undefined) d[f] = clean(body[f], max);
  if (body.notes !== undefined) d.notes = String(body.notes ?? '').trim().slice(0, 2000) || null;
  const client = body.clientId != null ? await getClient(body.clientId) : null;
  if (body.clientId !== undefined) d.clientId = client?.id ?? null;
  if (!id) {
    const r = await prisma.registeredDoctor.create({ data: { ...d, areaName: d.areaName ?? client?.areaName ?? null, createdById: ctx.userId } });
    await logChange(ctx, { kind: 'doctor', action: 'create', targetId: r.id, title: `أُضيف الطبيب ${r.name}` });
    invalidateClientRegistry();
    return { id: r.id };
  }
  const old = await prisma.registeredDoctor.findUnique({ where: { id: Number(id) || 0 } });
  if (!old) throw new ClientError('الطبيب غير موجود', 404);
  if (removal(ctx, body)) d.status = 'removed';
  if (!Object.keys(d).length) return;
  await prisma.registeredDoctor.update({ where: { id: old.id }, data: { ...d, updatedById: ctx.userId } });
  await logChange(ctx, { kind: 'doctor', action: 'update', targetId: old.id, title: d.status === 'removed' ? `حُذف الطبيب ${old.name}` : `عُدّل الطبيب ${old.name}`, before: pick(old, Object.keys(d)), after: d });
  invalidateClientRegistry();
}
export async function doctorDuplicates() {
  const reg = await loadClientRegistry();
  const { views } = reg.doctors;
  const brief = (id) => {
    const d = views.get(id);
    return { id, name: d.name, specialty: d.specialty, areaName: d.areaName, clients: d.clientIds.map(c => reg.views.get(c).name), sources: d.sources };
  };
  return { pairs: findDoctorDuplicates([...views.values()]).map(p => ({ ...p, a: brief(p.a), b: brief(p.b) })) };
}

// ─── سجل التغييرات (السوبر أدمن) ───────────────────────────────
export async function history(query) {
  const before = Number(query?.before) || 0;
  const rows = await prisma.registeredClientLog.findMany({ where: before ? { id: { lt: before } } : {}, orderBy: { id: 'desc' }, take: 100 });
  const users = await prisma.user.findMany({
    where: { id: { in: [...new Set(rows.map(r => r.userId).filter(Boolean))] } },
    select: { id: true, username: true, displayName: true, office: { select: { name: true } } },
  });
  const by = new Map(users.map(u => [u.id, { name: u.displayName?.trim() || u.username, office: u.office?.name ?? null }]));
  return {
    rows: rows.map(({ before: was, after, userId, ...r }) => ({
      ...r, by: userId ? by.get(userId)?.name ?? 'حساب محذوف' : 'السوبر أدمن', office: by.get(userId)?.office ?? null,
      changes: r.action === 'update' ? Object.keys(after ?? {}).map(field => ({ field, from: was?.[field] ?? null, to: after[field] ?? null })) : [],
    })),
    more: rows.length === 100,
  };
}
export async function undo(id) {
  const e = await prisma.registeredClientLog.findUnique({ where: { id: Number(id) || 0 } });
  if (!e || e.undoneAt) throw new ClientError('لا شيء للتراجع عنه', 404);
  const model = MODELS[e.kind];
  if (e.kind === 'survey') {
    const { undoSurveyChange } = await import('../rep-field-survey/rep-field-survey.service.js'); // ذاك يستورد النشر من هنا
    try { await undoSurveyChange(e); } catch (err) { throw err.statusCode || err.status ? new ClientError(err.message, 409) : err; }
  } else if (e.action === 'update') await model.update({ where: { id: e.targetId }, data: e.before ?? {} });
  else if (e.action === 'merge') await model.update({ where: { id: e.targetId }, data: { mergedIntoId: null } });
  else if (e.action === 'create' && e.kind === 'doctor') await model.update({ where: { id: e.targetId }, data: { status: 'removed' } });
  else if (e.action === 'unlink') await prisma.registeredClientName.createMany({ data: [e.before.name], skipDuplicates: true });
  else if (['create', 'link', 'ingest'].includes(e.action)) {
    const { clientIds = [], slots = [], rowIds = [] } = e.after ?? {};
    for (let i = 0; i < slots.length; i += 500) await prisma.registeredClientName.deleteMany({ where: { OR: slots.slice(i, i + 500) } });
    if (rowIds.length) await prisma.registeredImportRow.updateMany({ where: { id: { in: rowIds } }, data: { clientId: null, skipped: false } });
    if (clientIds.length) {
      const of = { in: clientIds };
      await prisma.$transaction([
        prisma.registeredClient.updateMany({ where: { mergedIntoId: of }, data: { mergedIntoId: null } }),
        prisma.registeredImportRow.updateMany({ where: { clientId: of }, data: { clientId: null } }),
        prisma.registeredDoctor.updateMany({ where: { clientId: of }, data: { clientId: null } }),
        prisma.registeredClient.deleteMany({ where: { id: of } }),
      ]);
    }
  } else throw new ClientError('هذا التغيير لا يُتراجع عنه من هنا');
  await prisma.registeredClientLog.update({ where: { id: e.id }, data: { undoneAt: new Date() } });
  invalidateClientRegistry();
}

// ─── ملف الزبون الكامل ─────────────────────────────────────────
export async function profile(ctx, id, query) {
  const [reg, scopes] = await Promise.all([loadClientRegistry(), scopesOf(ctx)]);
  const view = reg.views.get(reg.index.rootOf(Number(id))?.id);
  if (!view) throw new ClientError('الزبون غير موجود', 404);
  const period = parsePeriod(query);
  const visitDate = dateWhere(period);
  const userIds = [...new Set(scopes.flatMap(s => s.userIds))];
  // لكل مكتب مُطابِقه: قراراته الخاصة تسبق العامة
  const found = await Promise.all(scopes.map(async (scope) => {
    const resolve = makeResolver(reg, scope.officeId);
    const mine = (name, area) => { const r = resolve(name, area); return r.status === 'linked' && r.client.id === view.id; };
    const [sales, visitGroups, orderNames, repSaleNames] = await Promise.all([
      readSales(scope.account),
      aggregateVisits(scope.userIds, period),
      prisma.repOrder.groupBy({ by: ['pharmacyName', 'areaName'], where: scope.orderWhere }),
      prisma.repSale.groupBy({ by: ['pharmacyName', 'areaName'], where: { ...scope.orderWhere, repOrderId: null } }),
    ]);
    const pairs = (list) => list.filter(g => mine(g.pharmacyName, g.areaName)).map(g => ({ ...scope.orderWhere, pharmacyName: g.pharmacyName, areaName: g.areaName }));
    return {
      rows: sales.rows.filter(s => s._rawPharma && inPeriod(s._ts, period) && mine(s._rawPharma, s._areaName)),
      visits: visitGroups.filter(v => mine(v.name, v.areaName)).map(v => ({ ...v, userIds: scope.userIds })),
      orderPairs: pairs(orderNames), repSalePairs: pairs(repSaleNames),
    };
  }));
  const rows = found.flatMap(f => f.rows).sort((a, b) => b._ts - a._ts);
  const myVisits = found.flatMap(f => f.visits);
  const orderPairs = found.flatMap(f => f.orderPairs), repSalePairs = found.flatMap(f => f.repSalePairs);
  const refs = reg.refsOf.get(view.id) ?? { field: [], import: [] };
  const channels = {}, months = new Map(), items = new Map(), seenAs = new Map();
  for (const s of rows) {
    const ch = channelOf(s), qty = Math.abs(s.quantity), iqd = Math.abs(s._iqd), sign = ch === 'returns' ? -1 : 1;
    const c = channels[ch] ?? (channels[ch] = emptyStat());
    c.n++; c.qty += qty; c.iqd += iqd;
    const mk = s._day.slice(0, 7);
    const m = months.get(mk) ?? { month: mk, qty: 0, iqd: 0 };
    m.qty += sign * qty; m.iqd += sign * iqd; months.set(mk, m);
    const it = items.get(s._itemName) ?? { item: s._itemName || 'غير محدد', qty: 0, iqd: 0, last: 0 };
    it.qty += sign * qty; it.iqd += sign * iqd;
    if (sign > 0) it.last = Math.max(it.last, s._ts);
    items.set(s._itemName, it);
    seenAs.set(pairKey(s._rawPharma, s._areaName), { name: s._rawPharma, areaName: s._areaName || null });
  }

  for (const v of myVisits) seenAs.set(pairKey(v.name, v.areaName), { name: v.name, areaName: v.areaName });
  const listSelect = { id: true, warehouseName: true, status: true, createdById: true, lines: { select: { itemName: true, quantity: true } } };

  const [visits, orders, repSales, users] = await Promise.all([
    myVisits.length ? prisma.pharmacyVisit.findMany({
      where: {
        isActive: true, ...(visitDate ? { visitDate } : {}),
        OR: myVisits.map(v => ({ userId: { in: v.userIds }, pharmacyName: v.name, areaId: v.areaId, areaName: v.rawAreaName })),
      },
      select: { id: true, visitDate: true, notes: true, scientificRep: { select: { name: true } }, items: { include: { item: { select: { name: true } } } } },
      orderBy: { visitDate: 'desc' }, take: 60,
    }) : [],
    orderPairs.length ? prisma.repOrder.findMany({ where: { OR: orderPairs }, select: { ...listSelect, orderDate: true }, orderBy: { orderDate: 'desc' }, take: 40 }) : [],
    repSalePairs.length ? prisma.repSale.findMany({ where: { repOrderId: null, OR: repSalePairs }, select: { ...listSelect, saleDate: true }, orderBy: { saleDate: 'desc' }, take: 40 }) : [],
    prisma.user.findMany({ where: { id: { in: userIds } }, select: { id: true, username: true, displayName: true } }),
  ]);
  const userName = new Map(users.map(u => [u.id, u.displayName?.trim() || u.username]));
  const orderView = (o, type, date) => ({ id: `${type}-${o.id}`, type, date, warehouse: o.warehouseName, status: o.status, by: userName.get(o.createdById) ?? null, lines: o.lines });
  return {
    client: { ...view, phones: undefined }, accounts: accountsOf(scopes),
    saved: reg.names.filter(n => (ctx.sa || !n.officeId || n.officeId === ctx.officeId) && n.clientId != null && reg.index.rootOf(n.clientId)?.id === view.id)
      .map(n => ({ id: n.id, name: n.rawName, areaName: n.areaName })),
    seenAs: [...seenAs.values()].slice(0, 40),
    channels,
    months: [...months.values()].sort((a, b) => a.month.localeCompare(b.month)),
    items: [...items.values()].sort((a, b) => b.iqd - a.iqd).slice(0, 60),
    recent: rows.slice(0, 60).map(s => ({ id: s.id, day: s._day, item: s._itemName, qty: Math.abs(s.quantity), iqd: Math.abs(s._iqd), ch: channelOf(s), rep: s._repName || null })),
    visits: visits.map(v => ({ id: v.id, date: v.visitDate, notes: v.notes, rep: v.scientificRep?.name ?? null, items: v.items.map(i => i.item?.name ?? i.itemName).filter(Boolean) })),
    orders: [
      ...orders.map(o => orderView(o, 'order', o.orderDate)),
      ...repSales.map(o => orderView(o, 'repSale', o.saleDate)),
    ].sort((a, b) => b.date - a.date),
    // المندوب وملاحظته وصورته لمكتبه فقط؛ وجود الصيدلية وموقعها للجميع
    field: refs.field.map(f => {
      const own = ctx.sa || userIds.includes(f.userId);
      return {
        id: f.id, name: f.name, areaName: f.areaName, closedReason: f.closedReason, createdAt: f.createdAt, confirmedAt: f.confirmedAt,
        notes: own ? f.notes : null, photoUrl: own ? f.photoUrl : null, by: own ? userName.get(f.userId) ?? null : 'مندوب من مكتب آخر',
      };
    }),
    files: refs.import.map(r => ({ id: r.id, name: r.name, areaName: r.areaName, notes: r.notes })),
    doctors: (reg.doctors.ofClient.get(view.id) ?? []).map(({ id, name, specialty, phone }) => ({ id, name, specialty, phone })),
  };
}

// ─── المذاخر: سجلها «قاعدة المذاخر» نفسها + الموقع ──────────────
function needOffice(ctx) {
  if (!ctx.officeId || ctx.role === 'company_manager') throw new ClientError('المذاخر لكل مكتب على حدة — اختر المكتب');
  return ctx.officeId;
}
export async function warehouses(ctx, query) {
  const officeId = needOffice(ctx);
  const account = await pickSalesAccount(officeId, ctx.userId);
  const [rows, wreg, sales, orderCounts, users] = await Promise.all([
    prisma.orderWarehouse.findMany({
      where: { officeId }, orderBy: { name: 'asc' },
      select: { id: true, name: true, province: true, aliases: true, phone: true, notes: true, areaName: true, address: true, latitude: true, longitude: true, commercialRepId: true },
    }),
    loadRegistry(officeId),
    readSales(account),
    prisma.repOrder.groupBy({ by: ['warehouseId'], where: { officeId, warehouseId: { not: null }, status: { not: 'cancelled' } }, _count: { _all: true } }),
    prisma.user.findMany({ where: { officeId }, select: { id: true, username: true, displayName: true } }),
  ]);
  const stats = new Map(), unknown = new Map();
  for (const g of aggregateSales(sales.rows, parsePeriod(query)).groups) {
    if (!g.warehouse) continue;
    const e = resolveInRegistry(wreg, g.name, g.areaName ?? '');
    const map = e ? stats : unknown, k = e ? e.id : g.name;
    const t = map.get(k) ?? emptyStat();
    addNet(t, g);
    map.set(k, t);
  }
  const orders = new Map(orderCounts.map(o => [o.warehouseId, o._count._all]));
  const repName = new Map(users.map(u => [u.id, u.displayName?.trim() || u.username]));
  const prov = new Map(wreg.entries.map(e => [e.id, e.province]));
  return {
    account,
    warehouses: rows.map(({ latitude, longitude, commercialRepId, ...w }) => ({
      ...w, province: prov.get(w.id) ?? w.province, lat: latitude, lng: longitude,
      rep: repName.get(commercialRepId) ?? null, sales: stats.get(w.id) ?? null, orders: orders.get(w.id) ?? 0,
    })),
    unknown: [...unknown].map(([name, s]) => ({ name, ...s })).sort((a, b) => b.iqd - a.iqd).slice(0, 200),
  };
}

/** الموقع والعنوان والملاحظات فقط — الاسم والمحافظة والبدائل من «قاعدة المذاخر» (فحص التضارب هناك) */
export async function updateWarehouse(ctx, id, body = {}) {
  const officeId = needOffice(ctx);
  const w = await prisma.orderWarehouse.findFirst({ where: { id: Number(id) || 0, officeId }, select: { id: true } });
  if (!w) throw new ClientError('المذخر غير موجود', 404);
  const { lat, lng, address, areaName, notes } = body;
  await prisma.orderWarehouse.update({ where: { id: w.id }, data: fieldsFrom({ lat, lng, address, areaName, notes }) });
  invalidateRegistry(officeId);
}

export function refresh() { invalidateClientRegistry(); clearFileNames(); resetSalesSync(); }
