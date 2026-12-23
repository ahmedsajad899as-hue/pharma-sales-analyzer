// ════════════════════════════════════════════════════════════════════════════
// clientRegistry.js — تحميل «قاعدة الزبائن» العامة وبذرها من المصادر
// ────────────────────────────────────────────────────────────────────────────
// قاعدة واحدة للتطبيق كله، ومصادرها اثنان فقط (قرار المستخدم 17-12-2026):
//   • أسماء الصيدليات ومناطقها في ملفات مبيعات المكتب وميركاتو (sources.syncSales)
//   • صيدليات وأطباء «سيرفي المندوب»: كل صف جديد يدخل تلقائياً عند أول قراءة
// وما يرفعه السوبر أدمن في «المصادر» من ملفات أسماء. السيرفي الرئيسي والزيارات وقوائم
// الأطباء القديمة ليست مصدراً للأسماء.
// الموقع/الهاتف/العنوان تُقرأ حيّةً من المصادر ما لم تُكتب في السجل نفسه.
// ════════════════════════════════════════════════════════════════════════════

import prisma from './prisma.js';
import { normalizeAreaName } from './itemResolver.js';
import { IRAQ_PROVINCES } from './provinces.js';
import { provinceOfRegion } from './warehouseNames.js';
import { buildKnownAreaLookup } from './areaResolver.js';
import { addName, buildClientIndex, clientNameKey, planProvinceMerges, planSeed, resolveClient, stripStatusWords, EMPTY_REF } from './clientMatch.js';
import { addDoctorEntry, buildDoctorIndex, doctorEntry, planDoctors } from './doctorRegistryMatch.js';

const TTL_MS = 5 * 60_000;
let cached = null; // { at, promise }
let building = Promise.resolve();

export function invalidateClientRegistry() { cached = null; }

export function loadClientRegistry() {
  if (cached && Date.now() - cached.at < TTL_MS) return cached.promise;
  // بناءان متزامنان قد يبذران الصف نفسه مرتين — الثاني ينتظر الأول
  const entry = { at: Date.now(), promise: building.catch(() => {}).then(build) };
  building = entry.promise;
  cached = entry;
  entry.promise.catch(() => { if (cached === entry) cached = null; });
  return entry.promise;
}

/** حسابات المكتب: بمكتب الحساب نفسه أو بشركة من شركاته. */
export async function officeUserIds(officeId) {
  const rows = await prisma.user.findMany({
    where: { OR: [{ officeId }, { companyAssignments: { some: { company: { officeId } } } }] },
    select: { id: true },
  });
  return rows.map(r => r.id);
}

/** آخر 10 أرقام من كل رقم في النص — للمقارنة بين «0770…» و«+964770…» */
export function phoneKeys(...values) {
  const s = values.filter(Boolean).join(' / ').replace(/[٠-٩]/g, d => '٠١٢٣٤٥٦٧٨٩'.indexOf(d)).replace(/(\d)[\s-]+(?=\d)/g, '$1');
  return [...new Set((s.match(/\d{10,}/g) ?? []).map(x => x.slice(-10)))].filter(x => !/^(\d)\1+$/.test(x));
}

// ── مرجع المنطقة ─────────────────────────────────────────────────────────────
const PROVINCE_KEYS = new Map(IRAQ_PROVINCES.flatMap(p => [p.name, ...p.aliases].map(n => [normalizeAreaName(n), p.name])));

const NO_AREA = /^(غير\s+(محدد|معروف)[ةه]?|بلا منطقة|unknown|-+)$/i; // ما يكتبه الرفع حين يخلو الملف من المنطقة

async function loadAreaParents() {
  const rows = await prisma.area.findMany({ where: { parentId: { not: null } }, select: { id: true, parent: { select: { name: true } } } });
  return new Map(rows.filter(r => r.parent).map(r => [r.id, r.parent.name]));
}

/** @returns {Promise<(areaName: string|null, province?: string|null) => object>} راجع clientMatch.js */
export async function loadAreaRefs() {
  const [lookup, parents, provinces] = await Promise.all([
    buildKnownAreaLookup(), loadAreaParents(), prisma.province.findMany({ select: { id: true, name: true } }),
  ]);
  const provName = new Map(provinces.map(p => [p.id, p.name]));
  const memo = new Map();
  return (areaName, province = null) => {
    const raw = String(areaName ?? '').trim().replace(NO_AREA, '');
    const mk = `${raw}|${province ?? ''}`;
    let ref = memo.get(mk);
    if (ref) return ref;
    const norm = raw ? normalizeAreaName(raw) : '';
    if (!norm) ref = province ? { ...EMPTY_REF, province } : EMPTY_REF;
    else if (PROVINCE_KEYS.has(norm)) ref = { key: norm, parentKey: '', province: PROVINCE_KEYS.get(norm), vague: true, label: raw };
    else {
      const a = lookup(raw);
      const parent = a ? parents.get(a.id) : null;
      ref = {
        key: a ? normalizeAreaName(a.name) : norm,
        parentKey: parent ? normalizeAreaName(parent) : '',
        province: province || (a?.provinceId ? provName.get(a.provinceId) : null) || provinceOfRegion(raw),
        vague: false,
        label: a?.name ?? raw,
      };
    }
    memo.set(mk, ref);
    return ref;
  };
}

// ── المصادر المتروكة ─────────────────────────────────────────────────────────
/**
 * أول نسخة بذرت القاعدة من السيرفي الرئيسي وقوائم أطباء الحسابات. تُزال آثارها من جداول
 * القاعدة وحدها، ويبقى ما له صف في سيرفي المندوب أو عدّله أحد أو ربط به اسماً.
 */
async function dropRetiredSources() {
  const retired = { source: { in: ['survey', 'account'] } };
  const [c, d] = await Promise.all([prisma.registeredClientRef.count({ where: retired }), prisma.registeredDoctorRef.count({ where: retired })]);
  if (!c && !d) return;
  await prisma.$transaction(async (tx) => {
    await tx.registeredClientRef.deleteMany({ where: retired });
    await tx.registeredDoctorRef.deleteMany({ where: retired });
    const [edited, chosen, rowChosen] = await Promise.all([
      tx.registeredClientLog.findMany({ where: { action: 'update', undoneAt: null }, select: { kind: true, targetId: true } }),
      tx.registeredDoctor.findMany({ where: { clientId: { not: null } }, select: { clientId: true } }),
      tx.registeredImportRow.findMany({ where: { clientId: { not: null } }, select: { clientId: true } }),
    ]);
    const touched = (kind) => edited.filter(e => e.kind === kind && e.targetId != null).map(e => e.targetId);
    const keep = new Set([...touched('client'), ...chosen.map(x => x.clientId), ...rowChosen.map(x => x.clientId)]);
    const gone = (await tx.registeredClient.findMany({ where: { ...retired, updatedById: null, refs: { none: {} }, names: { none: {} } }, select: { id: true } }))
      .map(x => x.id).filter(id => !keep.has(id));
    const keepDoctors = new Set(touched('doctor'));
    const goneDoctors = (await tx.registeredDoctor.findMany({ where: { ...retired, updatedById: null, refs: { none: {} } }, select: { id: true } }))
      .map(x => x.id).filter(id => !keepDoctors.has(id));
    for (const [model, kind, ids] of [[tx.registeredClient, 'client', gone], [tx.registeredDoctor, 'doctor', goneDoctors]]) {
      for (let i = 0; i < ids.length; i += 5000) {
        const of = { in: ids.slice(i, i + 5000) };
        await model.updateMany({ where: { mergedIntoId: of }, data: { mergedIntoId: null } });
        await tx.registeredClientLog.deleteMany({ where: { kind, targetId: of } });
        await model.deleteMany({ where: { id: of } });
      }
      await model.updateMany({ where: { ...retired, refs: { some: {} } }, data: { source: 'field' } });
      await model.updateMany({ where: retired, data: { source: 'manual' } });
    }
    console.log(`[client-registry] dropped master-survey seed: clients=${gone.length} doctors=${goneDoctors.length}`);
  }, { timeout: 120_000 });
}

/** مرة واحدة: فكّ ما ربطته القاعدة الأولى تلقائياً بدليل ضعيف (اسم مفرد بين منطقة وفرعيتها، أو مصدر بلا منطقة) */
const STRICT_FLAG = 'client-registry:strict-links';
async function dropLooseLinks(src, refOf) {
  if (await prisma.migrationFlag.findUnique({ where: { key: STRICT_FLAG } })) return;
  const [refs, names] = await Promise.all([
    prisma.registeredClientRef.findMany({ include: { client: { select: { name: true, areaName: true } } } }),
    prisma.registeredClientName.findMany({ where: { createdById: null, clientId: { not: null } } }),
  ]);
  const loose = refs.filter(r => {
    const row = src.fieldById.get(r.refId);
    if (!row) return false;
    const key = clientNameKey(row.name);
    return !key.includes(' ') && key === clientNameKey(r.client.name) && refOf(row.areaName).key !== refOf(r.client.areaName).key;
  }).map(r => r.id);
  const vague = names.filter(n => refOf(n.areaName).vague).map(n => n.id);
  await prisma.$transaction([
    prisma.registeredClientRef.deleteMany({ where: { id: { in: loose } } }),
    prisma.registeredClientName.deleteMany({ where: { id: { in: vague } } }),
    prisma.migrationFlag.create({ data: { key: STRICT_FLAG } }),
  ]);
  console.log(`[client-registry] loose automatic links dropped: survey=${loose.length} names=${vague.length}`);
}

/**
 * مرة واحدة (23-12-2026): «بلوك» حالة قديمة للصيدلية لا جزء من اسمها. تُزال من أسماء السجلات،
 * وما صار بعدها اسماً لسجل آخر في المنطقة نفسها يُدمج فيه. كل تغيير في «السجل» ويُتراجع عنه.
 * قرارات الأسماء المحفوظة تُعاد مفاتيحها (الاسم الخام يبقى كما في الملف).
 */
const STATUS_FLAG = 'client-registry:strip-status-words';
const STATUS_HINT = ['بلوك', 'بلوگ', 'block'];
async function stripStatusFromNames(refOf) {
  if (await prisma.migrationFlag.findUnique({ where: { key: STATUS_FLAG } })) return;
  const hasHint = (field) => ({ OR: STATUS_HINT.map(w => ({ [field]: { contains: w, mode: 'insensitive' } })) });
  const [all, dirtyNames] = await Promise.all([
    prisma.registeredClient.findMany({ select: { id: true, name: true, areaName: true, province: true, mergedIntoId: true, status: true }, orderBy: { id: 'asc' } }),
    prisma.registeredClientName.findMany({ where: hasHint('rawName') }),
  ]);
  const slotOf = (c) => { const r = refOf(c.areaName, c.province); return `${clientNameKey(c.name)}|${r.key}|${r.province ?? ''}`; };
  const isDirty = (c) => stripStatusWords(c.name) !== c.name;
  const dirty = all.filter(isDirty);
  // صاحب الموضع: سجل أصلي ظاهر، والاسم النظيف قبل المتسخ
  const owner = new Map();
  for (const c of [...all.filter(c => !isDirty(c)), ...dirty]) {
    if (c.mergedIntoId || c.status === 'removed' || !clientNameKey(c.name)) continue;
    const s = slotOf(c);
    if (!owner.has(s)) owner.set(s, c.id);
  }
  let renamed = 0, merged = 0;
  for (const c of dirty) {
    const name = stripStatusWords(c.name).replace(/\s+/g, ' ').trim().slice(0, 160);
    if (!name || !clientNameKey(name)) continue;
    const into = !c.mergedIntoId && c.status !== 'removed' ? owner.get(slotOf(c)) : null;
    const mergeIt = into && into !== c.id;
    await prisma.registeredClient.update({ where: { id: c.id }, data: { name, ...(mergeIt ? { mergedIntoId: into } : {}) } });
    await prisma.registeredClientLog.create({ data: { kind: 'client', action: 'update', targetId: c.id, title: `حُذفت «بلوك» من «${c.name}»`.slice(0, 300), before: { name: c.name }, after: { name } } });
    renamed++;
    if (mergeIt) {
      const keep = all.find(x => x.id === into);
      await prisma.registeredClientLog.create({ data: { kind: 'client', action: 'merge', targetId: c.id, title: `دُمج «${name}»${c.areaName ? ` (${c.areaName})` : ''} في «${keep?.name ?? into}» بعد حذف «بلوك»`.slice(0, 300) } });
      merged++;
    }
  }
  let keys = 0;
  for (const n of dirtyNames) {
    const nameKey = clientNameKey(n.rawName);
    if (!nameKey || nameKey === n.nameKey) continue;
    const taken = await prisma.registeredClientName.findUnique({ where: { officeId_nameKey_areaKey: { officeId: n.officeId, nameKey, areaKey: n.areaKey } } });
    if (taken) await prisma.registeredClientName.delete({ where: { id: n.id } }); // القرار للاسم النظيف قائم
    else await prisma.registeredClientName.update({ where: { id: n.id }, data: { nameKey } });
    keys++;
  }
  await prisma.migrationFlag.create({ data: { key: STATUS_FLAG } });
  console.log(`[client-registry] status word «بلوك» stripped: renamed=${renamed} merged=${merged} nameKeys=${keys}`);
}

/**
 * مرة واحدة (23-12-2026): اسم الصيدلية لا يتكرر في المحافظة قانوناً، فالمكرر يُدمج في الأوثق:
 * ما زاره مندوب في السيرفي، ثم ما له موقع، ثم ما عدّله أحد، ثم ما منطقته معروفة. كل دمج في «السجل».
 * بعدها resolveClient يربط الاسم نفسه في أي منطقة من المحافظة بالسجل الواحد فلا يتكرر ثانيةً.
 */
const PROVINCE_FLAG = 'client-registry:province-unique-names';
async function mergeProvinceDuplicates(views, clients, refOf) {
  if (await prisma.migrationFlag.findUnique({ where: { key: PROVINCE_FLAG } })) return 0;
  const byId = new Map(clients.map(c => [c.id, c]));
  const items = [...views.values()].map(v => {
    const c = byId.get(v.id), ref = refOf(c.areaName, c.province);
    const score = (v.inField ? 100 : 0) + (v.lat != null ? 40 : 0) + (c.updatedById ? 30 : 0) + (!ref.vague && ref.province ? 20 : 0) + (c.source === 'field' ? 10 : 0);
    return { id: v.id, key: clientNameKey(c.name), province: v.province || null, kind: c.kind, score, notSameIds: c.notSameIds };
  });
  const pairs = planProvinceMerges(items);
  for (let i = 0; i < pairs.length; i += 200) {
    const part = pairs.slice(i, i + 200);
    await prisma.$transaction([
      ...part.map(p => prisma.registeredClient.update({ where: { id: p.mergeId }, data: { mergedIntoId: p.keepId } })),
      prisma.registeredClientLog.createMany({
        data: part.map(p => {
          const m = byId.get(p.mergeId), k = byId.get(p.keepId);
          const at = (c) => (c.areaName ? ` (${c.areaName})` : '');
          return { kind: 'client', action: 'merge', targetId: p.mergeId, title: `اسم مكرر في ${p.province}: دُمج «${m.name}»${at(m)} في «${k.name}»${at(k)}`.slice(0, 300) };
        }),
      }),
    ]);
  }
  await prisma.migrationFlag.create({ data: { key: PROVINCE_FLAG } });
  console.log(`[client-registry] same name in one province merged: ${pairs.length}`);
  return pairs.length;
}

// ── التحميل ──────────────────────────────────────────────────────────────────
async function loadSources() {
  const [field, importRows] = await Promise.all([
    prisma.repFieldSurveyEntry.findMany({
      select: {
        id: true, userId: true, kind: true, name: true, specialty: true, pharmacyName: true, nearPharmacies: true, parentId: true,
        areaName: true, phone: true, notes: true, latitude: true, longitude: true,
        accuracy: true, closedReason: true, createdAt: true, confirmedAt: true, photoUrl: true,
      },
      orderBy: { id: 'asc' },
    }),
    prisma.registeredImportRow.findMany({ orderBy: { id: 'asc' } }),
  ]);
  const pharm = field.filter(r => r.kind === 'pharmacy');
  return {
    field: pharm, importRows, fieldById: new Map(pharm.map(r => [r.id, r])),
    doctors: [
      ...field.filter(r => r.kind === 'doctor' && !r.closedReason)
        .map(d => ({ source: 'field', refId: d.id, name: d.name, specialty: d.specialty, areaName: d.areaName, phone: d.phone, parentId: d.parentId, pharmacies: [d.pharmacyName, ...d.nearPharmacies] })),
      ...importRows.filter(r => r.doctorName && !r.skipped)
        .map(r => ({ source: 'import', refId: r.id, name: r.doctorName, specialty: r.specialty, areaName: r.areaName, phone: r.doctorPhone, row: r, pharmacies: [] })),
    ].map(d => ({ ...d, pharmacies: [...new Set(d.pharmacies.map(p => p?.trim()).filter(Boolean))] })),
  };
}

const loadRows = async () => {
  const [clients, refs, names, doctors, doctorRefs] = await Promise.all([
    prisma.registeredClient.findMany({ orderBy: { id: 'asc' } }),
    prisma.registeredClientRef.findMany({ select: { source: true, refId: true, clientId: true } }),
    prisma.registeredClientName.findMany(),
    prisma.registeredDoctor.findMany({ orderBy: { id: 'asc' } }),
    prisma.registeredDoctorRef.findMany({ select: { source: true, refId: true, doctorId: true } }),
  ]);
  return { clients, refs, names, doctors, doctorRefs };
};

// الفهرس يعرف اسم السجل، والاسم الحالي لكل صف سيرفي مرتبط به (قد يُعاد تسميته هناك)
function indexOf({ clients, refs, names }, src, refOf) {
  const index = buildClientIndex(clients, names, refOf);
  for (const r of refs) {
    const row = src.fieldById.get(r.refId);
    if (row && index.byId.has(r.clientId)) addName(index, r.clientId, row.name, refOf(row.areaName));
  }
  return index;
}

async function build() {
  const t0 = Date.now();
  const [src, refOf] = await Promise.all([loadSources(), loadAreaRefs()]);
  await dropRetiredSources();
  await dropLooseLinks(src, refOf);
  await stripStatusFromNames(refOf);
  let rows = await loadRows();
  let index = indexOf(rows, src, refOf);

  const known = new Set(rows.refs.map(r => `${r.source}|${r.refId}`));
  const pending = src.field.filter(r => !r.closedReason).map(r => ({ source: 'field', refId: r.id, name: r.name, areaName: r.areaName }))
    .filter(r => !known.has(`${r.source}|${r.refId}`) && clientNameKey(r.name));
  if (pending.length) {
    const plan = planSeed(index, pending, refOf);
    if (plan.creates.length || plan.links.length) {
      await seedClients(plan);
      rows = await loadRows();
    }
    index = indexOf(rows, src, refOf);
  }

  // صف ملف مستورد ← زبونه: قرار الصف نفسه، وإلا الاسم + المنطقة
  const openImportRows = [];
  const clientOfImport = new Map();
  for (const r of src.importRows) {
    if (!r.name || r.skipped || !clientNameKey(r.name)) continue;
    const own = r.clientId ? index.rootOf(r.clientId) : null;
    const hit = own ? { status: 'linked', client: own } : resolveClient(index, r.name, refOf(r.areaName, r.province));
    if (hit.status === 'linked') clientOfImport.set(r.id, hit.client.id);
    else if (hit.status === 'unknown') openImportRows.push({ ...r, ambiguous: hit.ambiguous });
  }

  const refsOf = new Map(); // معرّف الزبون الباقي → { field: [], import: [], dead }
  const bag = (id) => { let g = refsOf.get(id); if (!g) { g = { field: [], import: [], dead: 0 }; refsOf.set(id, g); } return g; };
  const clientOfField = new Map();
  for (const r of rows.refs) {
    const root = index.rootOf(r.clientId);
    if (!root) continue;
    clientOfField.set(r.refId, root.id);
    const row = src.fieldById.get(r.refId);
    if (row) bag(root.id)[r.source].push(row); else bag(root.id).dead++;
  }
  for (const r of src.importRows) if (clientOfImport.has(r.id)) bag(clientOfImport.get(r.id)).import.push(r);

  const mergedInto = new Map();
  for (const c of rows.clients) {
    const root = c.mergedIntoId ? index.rootOf(c.id) : null;
    if (!root) continue;
    if (!mergedInto.has(root.id)) mergedInto.set(root.id, []);
    mergedInto.get(root.id).push({ id: c.id, name: c.name, areaName: c.areaName });
  }
  const views = new Map(), byPhone = new Map();
  for (const c of rows.clients) {
    if (c.mergedIntoId || c.status === 'removed') continue;
    const v = viewOf(c, refsOf.get(c.id), refOf, mergedInto.get(c.id) ?? []);
    views.set(c.id, v);
    for (const k of v.phones) { const l = byPhone.get(k); if (l) l.push(c.id); else byPhone.set(k, [c.id]); }
  }

  if (await mergeProvinceDuplicates(views, rows.clients, refOf)) return build(); // مرة واحدة، ثم بالسجلات المدموجة

  const doctors = await buildDoctors({ src, rows, index, refOf, views, clientOfField, clientOfImport });
  console.log(`[client-registry] clients=${views.size} doctors=${doctors.views.size} pending=${pending.length} openImport=${openImportRows.length} ${Date.now() - t0}ms`);
  return { clients: rows.clients, names: rows.names, index, refOf, views, refsOf, byPhone, openImportRows, doctors };
}

async function seedClients({ links, creates }) {
  const CHUNK = 500;
  for (let i = 0; i < creates.length; i += CHUNK) {
    const part = creates.slice(i, i + CHUNK);
    // الزبون وروابطه معاً: انقطاع بينهما كان سيترك زبائن بلا روابط يُعاد بذرهم
    await prisma.$transaction(async (tx) => {
      const made = await tx.registeredClient.createManyAndReturn({
        data: part.map(c => ({ name: c.name, areaName: c.areaName, source: c.refs[0].source })),
        select: { id: true, name: true, areaName: true },
      });
      // الترتيب غير مضمون رسمياً — الربط بالاسم + المنطقة (فريدان داخل الخطة)
      const idOf = new Map(made.map(r => [`${r.name}|${r.areaName ?? ''}`, r.id]));
      await tx.registeredClientRef.createMany({
        data: part.flatMap(c => c.refs.map(r => ({ ...r, clientId: idOf.get(`${c.name}|${c.areaName ?? ''}`) }))),
        skipDuplicates: true,
      });
    }, { timeout: 60_000 });
  }
  for (let i = 0; i < links.length; i += 2000) await prisma.registeredClientRef.createMany({ data: links.slice(i, i + 2000), skipDuplicates: true });
}

// ── الأطباء ──────────────────────────────────────────────────────────────────
async function buildDoctors({ src, rows, index, refOf, views, clientOfField, clientOfImport }) {
  // صيدليات كل صف طبيب: صف الصيدلية الأب في سيرفي المندوب، أو الاسم المكتوب بجانبه
  const open = new Map(); // أسماء صيدليات وردت عند الأطباء ولا تعرفها القاعدة
  for (const d of src.doctors) {
    d.ref = refOf(d.areaName, d.row?.province);
    const ids = new Set();
    if (d.parentId && clientOfField.has(d.parentId)) ids.add(clientOfField.get(d.parentId));
    if (d.row && clientOfImport.has(d.row.id)) ids.add(clientOfImport.get(d.row.id));
    d.unknown = [];
    for (const p of d.pharmacies) {
      const hit = resolveClient(index, p, d.ref);
      if (hit.status === 'linked') ids.add(hit.client.id);
      else if (hit.status === 'unknown' && clientNameKey(p)) {
        d.unknown.push(p);
        const k = `${p}|${d.areaName ?? ''}`;
        const o = open.get(k) ?? { name: p, areaName: d.areaName ?? null, n: 0 };
        o.n++; open.set(k, o);
      }
    }
    if (d.row?.name && !ids.size) d.unknown.push(d.row.name);
    d.clients = [...ids].filter(id => views.has(id));
  }
  const byRef = new Map(src.doctors.map(d => [`${d.source}|${d.refId}`, d]));

  const known = new Set(rows.doctorRefs.map(r => `${r.source}|${r.refId}`));
  const pending = src.doctors.filter(d => !known.has(`${d.source}|${d.refId}`));
  let { doctors, doctorRefs } = rows;
  if (pending.length) {
    const dIndex = buildDoctorIndex(doctors);
    for (const d of doctors) addDoctorEntry(dIndex, doctorEntry(d.id, d, refOf(d.areaName), d.clientId ? [d.clientId] : []));
    for (const r of doctorRefs) { const row = byRef.get(`${r.source}|${r.refId}`); if (row) addDoctorEntry(dIndex, doctorEntry(r.doctorId, row, row.ref, row.clients)); }
    const plan = planDoctors(dIndex, pending);
    if (plan.creates.length || plan.links.length) {
      await seedDoctors(plan);
      [doctors, doctorRefs] = await Promise.all([
        prisma.registeredDoctor.findMany({ orderBy: { id: 'asc' } }),
        prisma.registeredDoctorRef.findMany({ select: { source: true, refId: true, doctorId: true } }),
      ]);
    }
  }

  const { rootOf } = buildDoctorIndex(doctors);
  const refs = new Map();
  for (const r of doctorRefs) {
    const root = rootOf(r.doctorId), row = byRef.get(`${r.source}|${r.refId}`);
    if (!root || !row) continue;
    const l = refs.get(root.id); if (l) l.push(row); else refs.set(root.id, [row]);
  }
  const merged = new Map();
  for (const d of doctors) {
    const root = d.mergedIntoId ? rootOf(d.id) : null;
    if (root) merged.set(root.id, [...(merged.get(root.id) ?? []), { id: d.id, name: d.name, areaName: d.areaName }]);
  }
  const out = new Map(), ofClient = new Map();
  for (const d of doctors) {
    if (d.mergedIntoId || d.status === 'removed') continue;
    const list = refs.get(d.id) ?? [];
    if (!list.length && d.source !== 'manual' && d.updatedById == null) continue; // حُذف من كل مصادره
    const ids = new Set(list.flatMap(r => r.clients));
    const manual = d.clientId ? index.rootOf(d.clientId) : null;
    if (manual && views.has(manual.id)) ids.add(manual.id);
    const ref = refOf(d.areaName);
    const v = {
      id: d.id, name: d.name, specialty: d.specialty ?? firstOf(list, 'specialty'), areaName: d.areaName, ref,
      province: ref.province || null, phone: d.phone ?? firstOf(list, 'phone'), notes: d.notes,
      clientIds: [...ids], unknown: [...new Set(list.flatMap(r => r.unknown))],
      sources: [...new Set(list.map(r => r.source))], source: d.source, notSameIds: d.notSameIds, merged: merged.get(d.id) ?? [],
    };
    out.set(d.id, v);
    for (const id of ids) { const l = ofClient.get(id); if (l) l.push(v); else ofClient.set(id, [v]); }
  }
  return { views: out, ofClient, openPharmacies: [...open.values()] };
}

async function seedDoctors({ links, creates }) {
  const CHUNK = 500;
  for (let i = 0; i < creates.length; i += CHUNK) {
    const part = creates.slice(i, i + CHUNK);
    await prisma.$transaction(async (tx) => {
      // أسماء متطابقة ممكنة هنا (اختصاصان) فلا يصلح الاسم للربط — المعرّفات تُحجز أولاً
      const ids = await tx.$queryRaw`SELECT nextval(pg_get_serial_sequence('registered_doctors', 'id'))::int AS id FROM generate_series(1, ${part.length}::int)`;
      await tx.registeredDoctor.createMany({ data: part.map(({ refs, ...c }, k) => ({ id: ids[k].id, ...c })) });
      await tx.registeredDoctorRef.createMany({ data: part.flatMap((c, k) => c.refs.map(r => ({ ...r, doctorId: ids[k].id }))), skipDuplicates: true });
    }, { timeout: 60_000 });
  }
  for (let i = 0; i < links.length; i += 2000) await prisma.registeredDoctorRef.createMany({ data: links.slice(i, i + 2000), skipDuplicates: true });
}

const firstOf = (rows, f) => { for (const r of rows) { const v = r[f]; if (v != null && String(v).trim()) return v; } return null; };

function viewOf(c, refs, refOf, merged) {
  const field = (refs?.field ?? []).filter(r => !r.closedReason);
  const files = refs?.import ?? [];
  const ref = refOf(c.areaName, c.province);
  // أدق موقع سجّله مندوب، ثم إحداثيات الملفات؛ ما يُحدَّد يدوياً في السجل يغلبها
  const gps = [...field].sort((a, b) => (a.accuracy ?? 999) - (b.accuracy ?? 999))[0]
    ?? files.find(r => r.latitude != null && r.longitude != null) ?? null;
  const manualLoc = c.latitude != null && c.longitude != null;
  let status = c.status, closedReason = c.status === 'closed' ? 'أُغلق يدوياً' : null;
  // كل صفوفه في سيرفي المندوب مغلقة/محذوفة ⇒ مغلق (يبقى ظاهراً بمبيعاته)
  if (status === 'active' && refs && !field.length && !files.length && c.source === 'field') {
    status = 'closed';
    closedReason = firstOf(refs.field, 'closedReason') || 'محذوفة من سيرفي المندوب';
  }
  return {
    id: c.id, kind: c.kind, name: c.name,
    areaName: c.areaName ?? null, areaLabel: ref.vague ? null : ref.label,
    province: c.province || ref.province || firstOf(files, 'province'),
    address: c.address ?? firstOf(files, 'address'),
    phone: c.phone ?? firstOf(field, 'phone') ?? firstOf(files, 'phone'),
    ownerName: c.ownerName ?? firstOf(files, 'ownerName'),
    notes: c.notes ?? null,
    lat: manualLoc ? c.latitude : gps?.latitude ?? null,
    lng: manualLoc ? c.longitude : gps?.longitude ?? null,
    locSource: manualLoc ? 'manual' : gps ? (field.includes(gps) ? 'field' : 'import') : null,
    phones: phoneKeys(c.phone, ...field.map(r => r.phone), ...files.map(r => r.phone)),
    inField: field.length > 0, inImport: files.length > 0,
    status, closedReason, source: c.source, merged,
  };
}
