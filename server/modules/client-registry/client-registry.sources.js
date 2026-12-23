/**
 * مصادر القاعدة: أسماء ملفات مبيعات المكتب وميركاتو تدخل وحدها (syncSales)، والصيدليات المكتوبة
 * عند أطباء سيرفي المندوب والملفات التي يرفعها السوبر أدمن تُقارن بها. الزيارات والطلبيات
 * واللكوديشن تُربط بالقاعدة عند العرض ولا تضيف إليها أسماء.
 */
import { distanceMeters } from '../../lib/geo.js';
import { phoneKeys } from '../../lib/clientRegistry.js';
import { loadRegistry, resolveInRegistry } from '../../lib/warehouseRegistry.js';
import {
  addToIndex, areaRelation, clientNameKey, cloneIndex, decisionSlot, looksLikeHospital, nameScore, resolveClient, stripStatusWords, suggestClients,
} from '../../lib/clientMatch.js';
import { officeFileNames } from './client-registry.activity.js';
import { clean, ClientError, invalidateClientRegistry, loadClientRegistry, logChange, makeResolver, prisma, saveNames, scopesOf } from './client-registry.core.js';

const breathe = () => new Promise(r => setImmediate(r));
// أسماء عامة ترد في عمود الزبون ولا تسمّي أحداً
const NOT_A_NAME = /^(نقدي|نقد|كاش|زبون|زباين|متفرق\S*|عام|هدايا|هديه|نماذج|تجربه|test|cash)$/i;

export const SALES_SOURCES = ['office', 'mercato'];
/** أسماء لا تعرفها القاعدة من: office | mercato | doctors | import. counts = زبائن القاعدة الواردون في كل ملف */
async function collect(ctx, reg) {
  const out = new Map(), warehouses = new Set();
  const seen = { office: new Set(), mercato: new Set() };
  const put = (k, r, ch, ref, extra) => {
    let u = out.get(k);
    if (!u) {
      u = { areaName: r.areaName ?? null, ref, spellings: new Map(), sources: {}, total: 0, last: 0, ambiguous: false, officeId: 0, rowIds: null, hint: null, ...extra };
      out.set(k, u);
    }
    const n = r.n ?? 1;
    u.spellings.set(r.name, (u.spellings.get(r.name) ?? 0) + n);
    u.sources[ch] = (u.sources[ch] ?? 0) + n;
    u.total += n; u.last = Math.max(u.last, r.last || 0);
    return u;
  };
  for (const scope of await scopesOf(ctx)) {
    const [files, whReg] = await Promise.all([
      officeFileNames(scope.key, scope.userIds), scope.officeId ? loadRegistry(scope.officeId) : null,
    ]);
    const resolve = makeResolver(reg, scope.officeId);
    const add = (r, ch) => {
      const res = resolve(r.name, r.areaName);
      if (res.status === 'linked') seen[ch].add(res.client.id);
      if (res.status !== 'unknown') return;
      if (r.warehouse || (whReg && resolveInRegistry(whReg, r.name, r.areaName ?? ''))) { warehouses.add(r.name); return; }
      const ref = reg.refOf(r.areaName);
      const officeId = ref.vague ? scope.officeId ?? 0 : 0; // راجع decisionOffice
      put(decisionSlot(officeId, clientNameKey(r.name) || r.name, ref.key), r, ch, ref, { officeId, ambiguous: !!res.ambiguous });
    };
    for (const r of files) if (SALES_SOURCES.includes(r.ch)) add(r, r.ch);
  }
  if (ctx.sa) {
    for (const p of reg.doctors.openPharmacies) {
      const ref = reg.refOf(p.areaName);
      put(decisionSlot(0, clientNameKey(p.name), ref.key), p, 'doctors', ref);
    }
    for (const r of reg.openImportRows) {
      const ref = reg.refOf(r.areaName, r.province);
      const key = clientNameKey(r.name);
      // صف بلا منطقة محددة يُحسم وحده: اسمه لا يصلح قراراً عاماً
      const slot = ref.vague ? `row#${key}|${ref.key}|${r.province ?? ''}|${phoneKeys(r.phone)[0] ?? ''}` : decisionSlot(0, key, ref.key);
      const u = put(slot, r, 'import', ref, { ambiguous: !!r.ambiguous });
      if (ref.vague) (u.rowIds ??= []).push(r.id);
      u.hint ??= { phone: r.phone, lat: r.latitude, lng: r.longitude, address: r.address, province: r.province };
    }
  }
  const rows = [...out.values()].sort((a, b) => b.total - a.total).map(({ spellings, ...u }) => {
    const [name, ...others] = [...spellings].sort((a, b) => b[1] - a[1]).map(x => x[0]);
    return { ...u, name, spellings: others.slice(0, 6), key: clientNameKey(name) };
  });
  return { rows, warehouses: warehouses.size, counts: { office: seen.office.size, mercato: seen.mercato.size } };
}

/** الاقتراحات بالاسم والمنطقة، ثم بالهاتف والموقع إن حملهما المصدر */
function suggestFor(reg, index, u) {
  const list = suggestClients(index, u.name, u.ref);
  const h = u.hint;
  if (!h) return list;
  for (const id of new Set(phoneKeys(h.phone).flatMap(p => reg.byPhone.get(p) ?? []))) {
    const c = index.rootOf(id);
    if (!c || c.status === 'removed') continue;
    const ns = nameScore(u.key, clientNameKey(c.name));
    const relation = areaRelation(u.ref, reg.refOf(c.areaName, c.province));
    if (ns < 0.6 || relation === 'other') continue;
    let s = list.find(x => x.id === c.id);
    if (!s) { s = { id: c.id, score: ns, nameScore: ns, relation, sure: false }; list.push(s); }
    s.phone = true;
    if (ns >= 0.85) s.sure = true;
  }
  if (h.lat != null && h.lng != null) for (const s of list) {
    const v = reg.views.get(s.id);
    const m = v?.lat != null ? distanceMeters(h.lat, h.lng, v.lat, v.lng) : null;
    if (m == null) continue;
    s.meters = Math.round(m);
    if (m <= 60 && s.nameScore >= 0.9) s.sure = true;
    else if (m > 1500 && !s.phone) s.sure = false;
  }
  return list.sort((a, b) => b.sure - a.sure || b.score - a.score);
}
const isName = (u) => u.key.length >= 3 && !/^[\d\s]+$/.test(u.key) && !NOT_A_NAME.test(u.key);
// جديد بلا لبس: منطقة محددة واسم ذو معنى ولا شبيه له ⇒ يُقبل جماعياً
const isFresh = (u, suggest) => !u.ref.vague && !u.ambiguous && !suggest.length && isName(u);

export const UNLINKED_MAX = 3000;
export async function unlinked(ctx) {
  const reg = await loadClientRegistry();
  const { rows: all, warehouses } = await collect(ctx, reg);
  const rows = [];
  for (const full of all.slice(0, UNLINKED_MAX)) {
    if (rows.length % 50 === 49) await breathe(); // المطابقة تحجز الخادم عن غيره إن تواصلت
    const { ref, key, hint, ...u } = full;
    const suggest = suggestFor(reg, reg.index, full).map(s => {
      const v = reg.views.get(s.id);
      return v && { ...s, name: v.name, areaName: v.areaName, province: v.province, closed: v.status === 'closed' };
    }).filter(Boolean);
    rows.push({
      ...u, province: ref.province, vague: ref.vague, address: hint?.address ?? null, suggest, nameless: !key,
      kind: looksLikeHospital(u.name) ? 'hospital' : 'pharmacy', fresh: isFresh(full, suggest),
    });
  }
  return { rows, total: all.length, warehouseNames: warehouses };
}

/**
 * إدخال أسماء دفعة واحدة: ما طابق سجلاً مؤكداً يُربط به، وما لا شبيه له يُضاف، والباقي
 * يبقى في «غير مربوطة». auto (ملفات المبيعات): كل صيدلية في الملف تدخل القاعدة ولو شابهت
 * غيرها أو لم تُكتب منطقتها، والشبيهان يظهران في «تكرار محتمل»؛ ولا يُسجَّل لأنه يتكرر وحده.
 */
async function run(ctx, { sources, auto = false, title, importId = null }) {
  const reg = await loadClientRegistry();
  const wanted = Array.isArray(sources) && sources.length ? new Set(sources) : null;
  const { rows } = await collect(ctx, reg);
  const index = cloneIndex(reg.index); // المضاف في هذه الدفعة يُقارن به ما بعده
  const links = [], creates = [], byTmp = new Map();
  let tmp = -1, names = 0, review = 0;
  for (const u of rows) {
    if (wanted && !Object.keys(u.sources).some(s => wanted.has(s))) continue;
    if (++names % 50 === 0) await breathe();
    // الاسم نفسه أضيف قبل قليل في هذه الدفعة (مكتب آخر بالاسم والمنطقة نفسيهما)
    if (auto && u.key && resolveClient(index, u.name, u.ref, u.officeId).status === 'linked') continue;
    const suggest = u.key ? suggestFor(reg, index, u) : [];
    if (suggest[0]?.sure && !u.ambiguous) { links.push({ u, id: suggest[0].id }); continue; }
    const enter = auto ? !u.ambiguous && isName(u) && !looksLikeHospital(u.name) : !!u.key && isFresh(u, suggest);
    if (!enter) { review++; continue; }
    const id = tmp--;
    addToIndex(index, { id, name: u.name, areaName: u.areaName, province: u.hint?.province ?? null, mergedIntoId: null }, u.ref);
    byTmp.set(id, creates.length);
    creates.push({
      name: clean(stripStatusWords(u.name)), areaName: u.ref.key ? clean(u.areaName, 120) : null, province: u.hint?.province ?? null, kind: looksLikeHospital(u.name) ? 'hospital' : 'pharmacy',
      source: u.sources.import ? 'import' : 'files', importId: u.sources.import ? importId : null, createdById: ctx.userId,
    });
  }
  const result = { names, linked: links.length, created: creates.length, review };
  if (!links.length && !creates.length) return result;

  const ids = [];
  const slot = (c) => `${c.name}|${c.areaName ?? ''}`; // فريد داخل الدفعة: التكرار يُربط ولا يُنشأ
  for (let k = 0; k < creates.length; k += 500) {
    const part = creates.slice(k, k + 500);
    const made = await prisma.registeredClient.createManyAndReturn({ data: part, select: { id: true, name: true, areaName: true } });
    const idOf = new Map(made.map(m => [slot(m), m.id]));
    part.forEach((c, j) => { ids[k + j] = idOf.get(slot(c)); });
  }
  const real = (id) => (id < 0 ? ids[byTmp.get(id)] : id);
  const rowIds = [], named = [];
  for (const { u, id } of links) {
    if (u.rowIds) {
      await prisma.registeredImportRow.updateMany({ where: { id: { in: u.rowIds } }, data: { clientId: real(id) } });
      rowIds.push(...u.rowIds);
    } else named.push({ name: u.name, areaName: u.areaName, clientId: real(id), officeId: u.officeId });
  }
  const slots = await saveNames(reg, ctx.userId, named);
  if (!auto) await logChange(ctx, { kind: 'client', action: 'ingest', title: `${title}: أُضيف ${ids.length} ورُبط ${links.length}`, after: { clientIds: ids, slots, rowIds } });
  invalidateClientRegistry();
  return result;
}

/** أسماء ملفات مبيعات المكاتب كلها إلى القاعدة: عند أول فتح، ثم كل 10 دقائق، وفور «تحديث» */
const SYNC_TTL = 10 * 60_000;
let synced = null; // { at, promise }
let running = Promise.resolve(); // إدخالان معاً قد يضيفان الاسم مرتين
export function resetSalesSync() { synced = null; }
export function syncSales() {
  if (synced && Date.now() - synced.at < SYNC_TTL) return synced.promise;
  const t0 = Date.now();
  const entry = {
    at: t0,
    promise: running.then(() => run({ sa: true, role: 'super_admin', userId: null, officeId: null }, { sources: SALES_SOURCES, auto: true })).then(
      (r) => { if (r.created || r.linked) console.log(`[client-registry] sales names: added=${r.created} linked=${r.linked} review=${r.review} ${Date.now() - t0}ms`); },
      (e) => { console.error('[client-registry] sales names sync', e); if (synced === entry) synced = null; }, // القاعدة تُعرض بما فيها
    ),
  };
  synced = entry;
  running = entry.promise;
  return entry.promise;
}

export async function sources(ctx) {
  const reg = await loadClientRegistry();
  const [{ rows, counts }, imports] = await Promise.all([collect(ctx, reg), prisma.registeredImport.findMany({ orderBy: { id: 'desc' } })]);
  const views = [...reg.views.values()], doctors = [...reg.doctors.views.values()];
  return {
    clients: views.length, doctors: doctors.length, open: rows.length, imports,
    from: { ...counts, field: views.filter(v => v.inField).length, import: views.filter(v => v.inImport).length, manual: views.filter(v => v.source === 'manual').length },
    doctorsFrom: { field: doctors.filter(d => d.sources.includes('field')).length },
  };
}

// ─── ملفات الأسماء (السوبر أدمن) ────────────────────────────────
const IMPORT_MAX = 20000;
function coordOf(v, max) {
  const n = Number(String(v ?? '').replace(/[٠-٩]/g, d => '٠١٢٣٤٥٦٧٨٩'.indexOf(d)).replace('٫', '.'));
  return Number.isFinite(n) && n !== 0 && Math.abs(n) <= max ? n : null;
}
export async function importFile(ctx, body) {
  const raw = Array.isArray(body?.rows) ? body.rows : [];
  if (!raw.length) throw new ClientError('لا صفوف في الملف');
  if (raw.length > IMPORT_MAX) throw new ClientError(`الملف أكبر من ${IMPORT_MAX} صف — قسّمه`);
  const reg = await loadClientRegistry();
  const doctorsBefore = reg.doctors.views.size;
  const seen = new Set(), data = [];
  for (const r of raw) {
    const row = {
      name: clean(r?.name), areaName: clean(r?.areaName, 120), province: clean(r?.province, 60), address: clean(r?.address, 300), phone: clean(r?.phone, 60),
      ownerName: clean(r?.ownerName, 120), notes: clean(r?.notes, 1000), latitude: coordOf(r?.latitude, 90), longitude: coordOf(r?.longitude, 180),
      doctorName: clean(r?.doctorName), specialty: clean(r?.specialty, 120), doctorPhone: clean(r?.doctorPhone, 60),
    };
    if (row.name && !clientNameKey(row.name)) row.name = null;
    if (!row.name && !row.doctorName) continue;
    if (row.latitude == null || row.longitude == null) row.latitude = row.longitude = null;
    if (row.province) row.province = reg.refOf(row.province.replace(/^محافظ[هة]\s+/, '')).province ?? null; // «محافظة بغداد» ← «بغداد»
    const k = JSON.stringify(row);
    if (seen.has(k)) continue;
    seen.add(k); data.push(row);
  }
  if (!data.length) throw new ClientError('لم يُعثر على اسم صيدلية أو طبيب في الأعمدة المختارة');
  const imp = await prisma.registeredImport.create({ data: { fileName: clean(body.fileName) ?? 'ملف', rowCount: data.length } });
  try {
    for (let i = 0; i < data.length; i += 1000) await prisma.registeredImportRow.createMany({ data: data.slice(i, i + 1000).map(d => ({ ...d, importId: imp.id })) });
  } catch (e) { await prisma.registeredImport.delete({ where: { id: imp.id } }); throw e; }
  invalidateClientRegistry();
  const matched = [...(await loadClientRegistry()).refsOf.values()].reduce((s, g) => s + g.import.filter(r => r.importId === imp.id).length, 0);
  const r = await run(ctx, { sources: ['import'], title: `ملف «${imp.fileName}»`, importId: imp.id });
  const after = await loadClientRegistry();
  return { id: imp.id, rows: data.length, dropped: raw.length - data.length, matched, ...r, doctorsAdded: after.doctors.views.size - doctorsBefore };
}

export async function deleteImport(id) {
  const imp = await prisma.registeredImport.findUnique({ where: { id: Number(id) || 0 }, include: { rows: { select: { id: true } } } });
  if (!imp) throw new ClientError('الملف غير موجود', 404);
  const refWhere = { source: 'import', refId: { in: imp.rows.map(r => r.id) } };
  // لا يُحذف ما صار له مصدر آخر، أو عدّله أحد، أو دُمج فيه غيره، أو رُبط به اسم
  const made = (await prisma.registeredClient.findMany({
    where: { importId: imp.id, updatedById: null, mergedIntoId: null, refs: { none: {} }, names: { none: {} } }, select: { id: true },
  })).map(m => m.id);
  const parents = new Set((await prisma.registeredClient.findMany({ where: { mergedIntoId: { in: made } }, select: { mergedIntoId: true } })).map(m => m.mergedIntoId));
  const gone = made.filter(x => !parents.has(x));
  const docs = (await prisma.registeredDoctorRef.findMany({ where: refWhere, select: { doctorId: true } })).map(d => d.doctorId);
  await prisma.$transaction([
    prisma.registeredDoctorRef.deleteMany({ where: refWhere }),
    prisma.registeredDoctor.deleteMany({ where: { id: { in: docs }, source: 'import', updatedById: null, mergedIntoId: null, refs: { none: {} } } }),
    prisma.registeredClient.deleteMany({ where: { id: { in: gone } } }),
    prisma.registeredImport.delete({ where: { id: imp.id } }),
  ]);
  invalidateClientRegistry();
  return { removedClients: gone.length };
}
