/**
 * قاعدة الزبائن — صفحة «قاعدة الزبائن» (موظف المكتب) و/api/sa/client-registry (السوبر أدمن).
 * المجاميع دائماً كاملة: مربوط + غير مربوط + مذاخر + مُستثنى + صفوف بلا اسم = كل المبيعات.
 */
import prisma from '../../lib/prisma.js';
import { distanceMeters } from '../../lib/geo.js';
import { loadClientRegistry, invalidateClientRegistry } from '../../lib/clientRegistry.js';
import { invalidateRegistry, loadRegistry, resolveInRegistry } from '../../lib/warehouseRegistry.js';
import {
  clientNameKey, findDuplicatePairs, looksLikeHospital, nameSlot, resolveClient, suggestClients,
} from '../../lib/clientMatch.js';
import {
  accountSales, aggregateOrders, aggregateSales, aggregateVisits, channelOf, clearFileNames, dateWhere,
  inPeriod, officeFileNames, pairKey, parsePeriod, pickSalesAccount,
} from './client-registry.activity.js';

export class ClientError extends Error {
  constructor(message, status = 400) { super(message); this.status = status; }
}
const KINDS = new Set(['pharmacy', 'hospital', 'other']);
const CHANNELS = ['office', 'mercato', 'condition', 'returns'];
const clean = (v, max = 160) => { const s = String(v ?? '').replace(/\s+/g, ' ').trim(); return s ? s.slice(0, max) : null; };

/** مُطابِق بذاكرة لكل (اسم، منطقة): المصادر كلها تسأل عن الأسماء نفسها */
function makeResolver(reg) {
  const memo = new Map();
  return (name, areaName) => {
    const k = pairKey(name, areaName);
    let v = memo.get(k);
    if (!v) { v = resolveClient(reg.index, name, reg.refOf(areaName)); memo.set(k, v); }
    return v;
  };
}

const emptyStat = () => ({ n: 0, qty: 0, iqd: 0 });
/** يجمع قنوات مجموعة مبيعات في مجموع صافٍ (الإرجاع يُطرح) */
function addNet(t, g) {
  for (const ch of CHANNELS) {
    const c = g.ch[ch];
    if (!c) continue;
    const sign = ch === 'returns' ? -1 : 1;
    t.n += c.n; t.qty += sign * c.qty; t.iqd += sign * c.iqd;
  }
}
const readSales = async (account) => (account ? accountSales(account.id) : { rows: [], undatedDropped: 0 });

// ─── القائمة + التغطية ─────────────────────────────────────────
export async function overview(officeId, userId, query) {
  const period = parsePeriod(query);
  const [reg, account] = await Promise.all([loadClientRegistry(officeId), pickSalesAccount(officeId, userId)]);
  const [raw, visits, orders] = await Promise.all([
    readSales(account), aggregateVisits(reg.userIds, period), aggregateOrders(officeId, period),
  ]);
  const sales = aggregateSales(raw.rows, period);
  const resolve = makeResolver(reg);
  const stats = new Map();
  const statOf = (id) => {
    let s = stats.get(id);
    if (!s) { s = { ch: {}, last: 0, visits: 0, lastVisit: 0, orders: 0 }; stats.set(id, s); }
    return s;
  };

  const totals = { linked: emptyStat(), unlinked: emptyStat(), warehouses: emptyStat(), ignored: emptyStat(), noName: sales.noName, undatedRows: raw.undatedDropped };
  const unlinkedNames = new Set();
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
      unlinkedNames.add(nameSlot(clientNameKey(g.name) || g.name, reg.refOf(g.areaName).key));
    }
  }
  let visitsLinked = 0, visitsUnlinked = 0;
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
  return {
    account, months: sales.months,
    clients: [...reg.views.values()].map(({ merged, notes, ...v }) => ({
      ...v, hasNotes: !!notes, aka: merged.map(m => m.name), ...(stats.get(v.id) ?? {}),
    })),
    totals, unlinkedNames: unlinkedNames.size, visitsLinked, visitsUnlinked,
  };
}

// ─── الأسماء غير المربوطة ──────────────────────────────────────
const UNLINKED_MAX = 3000;
export async function unlinked(officeId) {
  const reg = await loadClientRegistry(officeId);
  const all = parsePeriod();
  const [files, visits, orders, whReg] = await Promise.all([
    officeFileNames(officeId, reg.userIds), aggregateVisits(reg.userIds, all), aggregateOrders(officeId, all), loadRegistry(officeId),
  ]);
  const resolve = makeResolver(reg);
  const out = new Map();
  const warehouses = new Set();
  const add = (r, ch) => {
    const res = resolve(r.name, r.areaName);
    if (res.status !== 'unknown') return;
    if (r.warehouse || resolveInRegistry(whReg, r.name, r.areaName ?? '')) { warehouses.add(r.name); return; }
    const ref = reg.refOf(r.areaName);
    const k = nameSlot(clientNameKey(r.name) || r.name, ref.key);
    let u = out.get(k);
    if (!u) {
      u = { areaName: r.areaName ?? null, ref, spellings: new Map(), sources: {}, total: 0, last: 0, ambiguous: !!res.ambiguous };
      out.set(k, u);
    }
    u.spellings.set(r.name, (u.spellings.get(r.name) ?? 0) + r.n);
    u.sources[ch] = (u.sources[ch] ?? 0) + r.n;
    u.total += r.n; u.last = Math.max(u.last, r.last || 0);
  };
  for (const r of files) add(r, r.ch);
  for (const v of visits) add(v, 'visits');
  for (const o of orders) add(o, 'orders');

  const rows = [...out.values()].sort((a, b) => b.total - a.total).slice(0, UNLINKED_MAX).map(({ ref, spellings, ...u }) => {
    const [name, ...others] = [...spellings].sort((a, b) => b[1] - a[1]).map(x => x[0]);
    const suggest = suggestClients(reg.index, name, ref).map(s => {
      const v = reg.views.get(s.id);
      return v && { ...s, name: v.name, areaName: v.areaName, province: v.province, closed: v.status === 'closed' };
    }).filter(Boolean);
    return {
      ...u, name, spellings: others.slice(0, 6), province: ref.province, vague: ref.vague, suggest,
      nameless: !clientNameKey(name),
      kind: looksLikeHospital(name) ? 'hospital' : 'pharmacy',
      // جديد بلا لبس: منطقة محددة واسم ذو معنى ولا شبيه له ⇒ يُقبل جماعياً
      fresh: !ref.vague && !u.ambiguous && !suggest.length && clientNameKey(name).length >= 3,
    };
  });
  return { rows, total: out.size, warehouseNames: warehouses.size };
}

// ─── الربط والإنشاء ────────────────────────────────────────────
async function getClient(officeId, id) {
  const c = await prisma.registeredClient.findFirst({ where: { id: Number(id) || 0, officeId } });
  if (!c) throw new ClientError('الزبون غير موجود', 404);
  return c;
}

/** يحفظ قرار «هذا الاسم بهذه المنطقة = هذا الزبون» ويستبدل قراراً سابقاً لنفس الاسم */
async function saveNames(reg, userId, rows) {
  const data = new Map();
  for (const { name, areaName, clientId } of rows) {
    const rawName = clean(name), area = clean(areaName, 120);
    const nameKey = rawName && clientNameKey(rawName);
    if (!nameKey) throw new ClientError('هذا الاسم عام ولا يحدد زبوناً بعينه');
    const areaKey = reg.refOf(area).key;
    data.set(nameSlot(nameKey, areaKey), { officeId: reg.officeId, nameKey, areaKey, rawName, areaName: area, clientId, createdById: userId });
  }
  const list = [...data.values()];
  for (let i = 0; i < list.length; i += 500) {
    const part = list.slice(i, i + 500);
    await prisma.$transaction([
      prisma.registeredClientName.deleteMany({ where: { officeId: reg.officeId, OR: part.map(d => ({ nameKey: d.nameKey, areaKey: d.areaKey })) } }),
      prisma.registeredClientName.createMany({ data: part, skipDuplicates: true }),
    ]);
  }
}

/** clientId فارغ = «ليس زبوناً يُسجَّل»: لا يُسأل عنه ثانيةً ويبقى مبيعه في المجموع */
export async function linkName(officeId, userId, body) {
  const reg = await loadClientRegistry(officeId);
  const clientId = body?.clientId == null ? null : (await getClient(officeId, body.clientId)).id;
  await saveNames(reg, userId, [{ name: body?.name, areaName: body?.areaName, clientId }]);
  invalidateClientRegistry(officeId);
}

export async function unlinkName(officeId, nameId) {
  const { count } = await prisma.registeredClientName.deleteMany({ where: { id: Number(nameId) || 0, officeId } });
  if (!count) throw new ClientError('الربط غير موجود', 404);
  invalidateClientRegistry(officeId);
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

/** body.from = { name, areaName }: الاسم كما ورد في الملفات، يُحفظ مربوطاً بالزبون الجديد */
export async function create(officeId, userId, body) {
  const reg = await loadClientRegistry(officeId);
  const d = fieldsFrom({ ...body, name: body?.name ?? '' });
  const hit = resolveClient(reg.index, d.name, reg.refOf(d.areaName, d.province));
  if (hit.status === 'linked') {
    throw new ClientError(`«${hit.client.name}» مسجّل أصلاً${hit.client.areaName ? ` في ${hit.client.areaName}` : ''}`, 409);
  }
  const c = await prisma.registeredClient.create({
    data: { ...d, officeId, source: body?.from ? 'files' : 'manual', createdById: userId, updatedById: userId },
  });
  if (body?.from?.name) await saveNames(reg, userId, [{ name: body.from.name, areaName: body.from.areaName, clientId: c.id }]);
  invalidateClientRegistry(officeId);
  return { id: c.id };
}

/** قبول جماعي من تبويب «غير مربوطة»: links = [{name, areaName, clientId}]، creates = [{name, areaName, kind}] */
export async function bulk(officeId, userId, body) {
  const links = body?.links ?? [], creates = body?.creates ?? [];
  if (!Array.isArray(links) || !Array.isArray(creates)) throw new ClientError('طلب غير صالح');
  if (links.length + creates.length > UNLINKED_MAX) throw new ClientError('القائمة كبيرة — قسّمها');
  const reg = await loadClientRegistry(officeId);
  const okLinks = links.filter(l => reg.views.has(Number(l?.clientId)) && clientNameKey(l?.name))
    .map(l => ({ name: l.name, areaName: l.areaName, clientId: Number(l.clientId) }));
  if (okLinks.length) await saveNames(reg, userId, okLinks);
  const seen = new Set(), rows = [];
  for (const c of creates) {
    const name = clean(c?.name), areaName = clean(c?.areaName, 120);
    const key = name && clientNameKey(name);
    if (!key) continue;
    const ref = reg.refOf(areaName);
    const slot = nameSlot(key, ref.key);
    if (seen.has(slot) || resolveClient(reg.index, name, ref).status !== 'unknown') continue;
    seen.add(slot);
    rows.push({ officeId, name, areaName, kind: KINDS.has(c.kind) ? c.kind : 'pharmacy', source: 'files', createdById: userId, updatedById: userId });
  }
  if (rows.length) await prisma.registeredClient.createMany({ data: rows });
  invalidateClientRegistry(officeId);
  return { linked: okLinks.length, created: rows.length, skipped: links.length + creates.length - okLinks.length - rows.length };
}

export async function update(officeId, userId, id, body) {
  const c = await getClient(officeId, id);
  const d = fieldsFrom(body);
  const reg = await loadClientRegistry(officeId);
  const oldSlot = nameSlot(clientNameKey(c.name), reg.refOf(c.areaName).key);
  const newSlot = nameSlot(clientNameKey(d.name ?? c.name), reg.refOf(d.areaName !== undefined ? d.areaName : c.areaName).key);
  if (newSlot !== oldSlot) {
    const hit = resolveClient(reg.index, d.name ?? c.name, reg.refOf(d.areaName !== undefined ? d.areaName : c.areaName));
    if (hit.status === 'linked' && hit.client.id !== c.id) {
      throw new ClientError(`«${hit.client.name}» مسجّل بهذا الاسم في المنطقة نفسها — ادمجهما بدل تغيير الاسم`, 409);
    }
    // ما كان يُربط بالاسم والمنطقة القديمين يبقى مربوطاً باسم محفوظ
    if (!reg.index.decisions.has(oldSlot)) await saveNames(reg, userId, [{ name: c.name, areaName: c.areaName, clientId: c.id }]);
  }
  await prisma.registeredClient.update({ where: { id: c.id }, data: { ...d, updatedById: userId } });
  invalidateClientRegistry(officeId);
}

// ─── التكرار والدمج ────────────────────────────────────────────
export async function duplicates(officeId) {
  const reg = await loadClientRegistry(officeId);
  const view = (id) => reg.views.get(id);
  const pairs = findDuplicatePairs(reg.index, reg.clients, reg.refOf, {
    distance: (a, b) => {
      const x = view(a.id), y = view(b.id);
      return x?.lat != null && y?.lat != null ? distanceMeters(x.lat, x.lng, y.lat, y.lng) : null;
    },
  });
  const brief = ({ id, name, areaName, province, phone, lat, lng, inSurvey, inField, status }) => ({ id, name, areaName, province, phone, lat, lng, inSurvey, inField, status });
  return { pairs: pairs.map(p => ({ ...p, a: brief(view(p.a)), b: brief(view(p.b)) })) };
}

export async function merge(officeId, userId, { keepId, mergeId }) {
  const [keep, other] = await Promise.all([getClient(officeId, keepId), getClient(officeId, mergeId)]);
  if (keep.id === other.id) throw new ClientError('اختر زبونين مختلفين');
  if (keep.mergedIntoId || other.mergedIntoId) throw new ClientError('أحدهما مدموج أصلاً — حدّث الصفحة', 409);
  await prisma.registeredClient.update({ where: { id: other.id }, data: { mergedIntoId: keep.id, updatedById: userId } });
  invalidateClientRegistry(officeId);
}
export async function unmerge(officeId, userId, id) {
  const c = await getClient(officeId, id);
  await prisma.registeredClient.update({ where: { id: c.id }, data: { mergedIntoId: null, updatedById: userId } });
  invalidateClientRegistry(officeId);
}
export async function notSame(officeId, { a, b }) {
  const [x, y] = await Promise.all([getClient(officeId, a), getClient(officeId, b)]);
  if (!x.notSameIds.includes(y.id)) await prisma.registeredClient.update({ where: { id: x.id }, data: { notSameIds: { push: y.id } } });
  invalidateClientRegistry(officeId);
}

// ─── ملف الزبون الكامل ─────────────────────────────────────────
export async function profile(officeId, userId, id, query) {
  const [reg, account] = await Promise.all([loadClientRegistry(officeId), pickSalesAccount(officeId, userId)]);
  const view = reg.views.get(reg.index.rootOf(Number(id))?.id);
  if (!view) throw new ClientError('الزبون غير موجود', 404);
  const resolve = makeResolver(reg);
  const mine = (name, area) => { const r = resolve(name, area); return r.status === 'linked' && r.client.id === view.id; };

  const period = parsePeriod(query);
  const visitDate = dateWhere(period);
  const [sales, visitGroups, orderNames, repSaleNames] = await Promise.all([
    readSales(account),
    aggregateVisits(reg.userIds, period),
    prisma.repOrder.groupBy({ by: ['pharmacyName', 'areaName'], where: { officeId } }),
    prisma.repSale.groupBy({ by: ['pharmacyName', 'areaName'], where: { officeId, repOrderId: null } }),
  ]);

  const rows = sales.rows.filter(s => s._rawPharma && inPeriod(s._ts, period) && mine(s._rawPharma, s._areaName));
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

  const myVisits = visitGroups.filter(v => mine(v.name, v.areaName));
  for (const v of myVisits) seenAs.set(pairKey(v.name, v.areaName), { name: v.name, areaName: v.areaName });
  const pairsOf = (list) => list.filter(g => mine(g.pharmacyName, g.areaName)).map(g => ({ pharmacyName: g.pharmacyName, areaName: g.areaName }));
  const orderPairs = pairsOf(orderNames), repSalePairs = pairsOf(repSaleNames);
  const refs = reg.refsOf.get(view.id) ?? { survey: [], field: [] };
  // الأطباء مربوطون بالصيدلية بالاسم: تصفية أولية بأطول مقطع لا تختلف كتابته (بلا ال والألف
  // والهمزة والهاء والياء وبلا الكلمات العامة) ثم المطابقة نفسها
  const token = view.name.split(/\s+/).filter(t => clientNameKey(t)).flatMap(t => t.replace(/^ال/, '').split(/[^\u0628\u062A-\u0646\u0648a-z0-9]+/i))
    .sort((a, b) => b.length - a.length)[0] ?? '';
  const listSelect = { id: true, warehouseName: true, status: true, createdById: true, lines: { select: { itemName: true, quantity: true } } };

  const [visits, orders, repSales, doctors, users] = await Promise.all([
    myVisits.length ? prisma.pharmacyVisit.findMany({
      where: {
        userId: { in: reg.userIds }, isActive: true, ...(visitDate ? { visitDate } : {}),
        OR: myVisits.map(v => ({ pharmacyName: v.name, areaId: v.areaId, areaName: v.rawAreaName })),
      },
      select: { id: true, visitDate: true, notes: true, scientificRep: { select: { name: true } }, items: { include: { item: { select: { name: true } } } } },
      orderBy: { visitDate: 'desc' }, take: 60,
    }) : [],
    orderPairs.length ? prisma.repOrder.findMany({ where: { officeId, OR: orderPairs }, select: { ...listSelect, orderDate: true }, orderBy: { orderDate: 'desc' }, take: 40 }) : [],
    repSalePairs.length ? prisma.repSale.findMany({ where: { officeId, repOrderId: null, OR: repSalePairs }, select: { ...listSelect, saleDate: true }, orderBy: { saleDate: 'desc' }, take: 40 }) : [],
    token.length >= 2 && reg.surveyIds.length ? prisma.masterSurveyDoctor.findMany({
      where: { surveyId: { in: reg.surveyIds }, isActive: true, pharmacyName: { contains: token, mode: 'insensitive' } },
      select: { name: true, specialty: true, areaName: true, pharmacyName: true },
    }) : [],
    prisma.user.findMany({ where: { id: { in: reg.userIds } }, select: { id: true, username: true, displayName: true } }),
  ]);
  const userName = new Map(users.map(u => [u.id, u.displayName?.trim() || u.username]));
  const orderView = (o, type, date) => ({ id: `${type}-${o.id}`, type, date, warehouse: o.warehouseName, status: o.status, by: userName.get(o.createdById) ?? null, lines: o.lines });
  return {
    client: view, account,
    saved: reg.names.filter(n => n.clientId != null && reg.index.rootOf(n.clientId)?.id === view.id)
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
    field: refs.field.map(f => ({
      id: f.id, name: f.name, areaName: f.areaName, lat: f.latitude, lng: f.longitude, accuracy: f.accuracy, notes: f.notes,
      closedReason: f.closedReason, createdAt: f.createdAt, confirmedAt: f.confirmedAt, photoUrl: f.photoUrl, by: userName.get(f.userId) ?? null,
    })),
    survey: refs.survey.map(s => ({ id: s.id, name: s.name, areaName: s.areaName, notes: s.notes, isActive: s.isActive })),
    doctors: doctors.filter(d => mine(d.pharmacyName, d.areaName)).slice(0, 60).map(d => ({ name: d.name, specialty: d.specialty })),
  };
}

// ─── المذاخر: سجلها «قاعدة المذاخر» نفسها + الموقع ──────────────
export async function warehouses(officeId, userId, query) {
  const account = await pickSalesAccount(officeId, userId);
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
export async function updateWarehouse(officeId, id, body = {}) {
  const w = await prisma.orderWarehouse.findFirst({ where: { id: Number(id) || 0, officeId }, select: { id: true } });
  if (!w) throw new ClientError('المذخر غير موجود', 404);
  const { lat, lng, address, areaName, notes } = body;
  await prisma.orderWarehouse.update({ where: { id: w.id }, data: fieldsFrom({ lat, lng, address, areaName, notes }) });
  invalidateRegistry(officeId);
}

export function refresh(officeId) { invalidateClientRegistry(officeId); clearFileNames(officeId); }
