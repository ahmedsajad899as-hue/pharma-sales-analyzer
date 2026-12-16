// ════════════════════════════════════════════════════════════════════════════
// clientRegistry.js — تحميل «قاعدة الزبائن» لمكتب وبذرها من السيرفيات
// ────────────────────────────────────────────────────────────────────────────
// الأساس: صيدليات السيرفي الرئيسي + ما سجّله مندوبو المكتب في «سيرفي المندوب». كل صف
// جديد فيهما يدخل القاعدة تلقائياً عند أول قراءة (إضافة فقط — لا تعديل ولا حذف).
// الموقع/الهاتف/العنوان تُقرأ حيّةً من الصف المرتبط ما لم يكتبها المستخدم في السجل،
// فتصحيح المندوب لموقع صيدلية يظهر هنا بلا مزامنة.
// ════════════════════════════════════════════════════════════════════════════

import prisma from './prisma.js';
import { normalizeAreaName } from './itemResolver.js';
import { IRAQ_PROVINCES } from './provinces.js';
import { provinceOfRegion } from './warehouseNames.js';
import { buildKnownAreaLookup } from './areaResolver.js';
import { addName, buildClientIndex, clientNameKey, planSeed, EMPTY_REF } from './clientMatch.js';

const TTL_MS = 2 * 60_000;
const cache = new Map(); // officeId → { at, promise }

export function invalidateClientRegistry(officeId) {
  if (officeId == null) cache.clear(); else cache.delete(officeId);
}

export function loadClientRegistry(officeId) {
  const hit = cache.get(officeId);
  if (hit && Date.now() - hit.at < TTL_MS) return hit.promise;
  const entry = { at: Date.now(), promise: null };
  // بناءان متزامنان لنفس المكتب قد يبذران الصف نفسه مرتين — الثاني ينتظر الأول
  entry.promise = (building.get(officeId) ?? Promise.resolve()).catch(() => {}).then(() => build(officeId));
  building.set(officeId, entry.promise);
  cache.set(officeId, entry);
  entry.promise.catch(() => { if (cache.get(officeId) === entry) cache.delete(officeId); });
  return entry.promise;
}
const building = new Map();

/** حسابات المكتب: بمكتب الحساب نفسه أو بشركة من شركاته. */
export async function officeUserIds(officeId) {
  const rows = await prisma.user.findMany({
    where: { OR: [{ officeId }, { companyAssignments: { some: { company: { officeId } } } }] },
    select: { id: true },
  });
  return rows.map(r => r.id);
}

// ── مرجع المنطقة ─────────────────────────────────────────────────────────────
const PROVINCE_KEYS = new Map(IRAQ_PROVINCES.flatMap(p => [p.name, ...p.aliases].map(n => [normalizeAreaName(n), p.name])));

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
    const raw = String(areaName ?? '').trim();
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

// ── التحميل ──────────────────────────────────────────────────────────────────
async function loadSources(officeId) {
  const [surveys, userIds] = await Promise.all([
    prisma.masterSurvey.findMany({ where: { isActive: true, hiddenOffices: { none: { officeId } } }, select: { id: true } }),
    officeUserIds(officeId),
  ]);
  const [survey, field] = await Promise.all([
    prisma.masterSurveyPharmacy.findMany({
      where: { surveyId: { in: surveys.map(s => s.id) } },
      select: { id: true, name: true, ownerName: true, phone: true, address: true, areaName: true, notes: true, isActive: true },
      orderBy: { id: 'asc' },
    }),
    prisma.repFieldSurveyEntry.findMany({
      where: { kind: 'pharmacy', userId: { in: userIds } },
      select: {
        id: true, userId: true, name: true, areaName: true, phone: true, notes: true, latitude: true, longitude: true,
        accuracy: true, closedReason: true, createdAt: true, confirmedAt: true, photoUrl: true,
      },
      orderBy: { id: 'asc' },
    }),
  ]);
  return {
    surveyIds: surveys.map(s => s.id), userIds, survey, field,
    surveyById: new Map(survey.map(r => [r.id, r])), fieldById: new Map(field.map(r => [r.id, r])),
  };
}

const loadRows = async (officeId) => {
  const [clients, refs, names] = await Promise.all([
    prisma.registeredClient.findMany({ where: { officeId }, orderBy: { id: 'asc' } }),
    prisma.registeredClientRef.findMany({ where: { officeId }, select: { source: true, refId: true, clientId: true } }),
    prisma.registeredClientName.findMany({ where: { officeId } }),
  ]);
  return { clients, refs, names };
};

// الفهرس يعرف اسم السجل، والاسم الحالي لكل صف سيرفي مرتبط به (قد يُعاد تسميته هناك)
function indexOf({ clients, refs, names }, src, refOf) {
  const index = buildClientIndex(clients, names, refOf);
  for (const r of refs) {
    const row = (r.source === 'field' ? src.fieldById : src.surveyById).get(r.refId);
    if (row && index.byId.has(r.clientId)) addName(index, r.clientId, row.name, refOf(row.areaName));
  }
  return index;
}

async function build(officeId) {
  const t0 = Date.now();
  const [src, refOf] = await Promise.all([loadSources(officeId), loadAreaRefs()]);
  let rows = await loadRows(officeId);
  let index = indexOf(rows, src, refOf);

  const known = new Set(rows.refs.map(r => `${r.source}|${r.refId}`));
  const pending = [
    ...src.survey.filter(r => r.isActive).map(r => ({ source: 'survey', refId: r.id, name: r.name, areaName: r.areaName })),
    ...src.field.filter(r => !r.closedReason).map(r => ({ source: 'field', refId: r.id, name: r.name, areaName: r.areaName })),
  ].filter(r => !known.has(`${r.source}|${r.refId}`) && clientNameKey(r.name));
  if (pending.length) {
    const plan = planSeed(index, pending, refOf);
    if (plan.creates.length || plan.links.length) {
      await seed(officeId, plan);
      rows = await loadRows(officeId);
    }
    index = indexOf(rows, src, refOf);
  }

  const refsOf = new Map(); // معرّف الزبون الباقي → { survey: [], field: [], dead }
  for (const r of rows.refs) {
    const root = index.rootOf(r.clientId);
    if (!root) continue;
    if (!refsOf.has(root.id)) refsOf.set(root.id, { survey: [], field: [], dead: 0 });
    const g = refsOf.get(root.id);
    const row = (r.source === 'field' ? src.fieldById : src.surveyById).get(r.refId);
    if (row) g[r.source].push(row); else g.dead++;
  }
  const mergedInto = new Map();
  for (const c of rows.clients) {
    const root = c.mergedIntoId ? index.rootOf(c.id) : null;
    if (!root) continue;
    if (!mergedInto.has(root.id)) mergedInto.set(root.id, []);
    mergedInto.get(root.id).push({ id: c.id, name: c.name, areaName: c.areaName });
  }
  const views = new Map();
  for (const c of rows.clients) if (!c.mergedIntoId) views.set(c.id, viewOf(c, refsOf.get(c.id), refOf, mergedInto.get(c.id) ?? []));
  console.log(`[client-registry] office=${officeId} clients=${views.size} pending=${pending.length} ${Date.now() - t0}ms`);
  return { officeId, clients: rows.clients, names: rows.names, index, refOf, views, refsOf, userIds: src.userIds, surveyIds: src.surveyIds };
}

async function seed(officeId, { links, creates }) {
  const CHUNK = 500;
  const refRows = links.map(l => ({ officeId, ...l }));
  for (let i = 0; i < creates.length; i += CHUNK) {
    const part = creates.slice(i, i + CHUNK);
    // الزبون وروابطه معاً: انقطاع بينهما كان سيترك زبائن بلا روابط يُعاد بذرهم
    await prisma.$transaction(async (tx) => {
      const made = await tx.registeredClient.createManyAndReturn({
        data: part.map(c => ({ officeId, name: c.name, areaName: c.areaName, source: c.refs[0].source })),
        select: { id: true, name: true, areaName: true },
      });
      // الترتيب غير مضمون رسمياً — الربط بالاسم + المنطقة (فريدان داخل الخطة)
      const idOf = new Map(made.map(r => [`${r.name}|${r.areaName ?? ''}`, r.id]));
      await tx.registeredClientRef.createMany({
        data: part.flatMap(c => c.refs.map(r => ({ officeId, ...r, clientId: idOf.get(`${c.name}|${c.areaName ?? ''}`) }))),
        skipDuplicates: true,
      });
    }, { timeout: 60_000 });
  }
  for (let i = 0; i < refRows.length; i += 2000) {
    await prisma.registeredClientRef.createMany({ data: refRows.slice(i, i + 2000), skipDuplicates: true });
  }
}

const firstOf = (rows, f) => { for (const r of rows) { const v = r[f]; if (v != null && String(v).trim()) return v; } return null; };

function viewOf(c, refs, refOf, merged) {
  const survey = (refs?.survey ?? []).filter(r => r.isActive);
  const field = (refs?.field ?? []).filter(r => !r.closedReason);
  const ref = refOf(c.areaName, c.province);
  // أدق موقع سجّله مندوب؛ ما يُحدَّد يدوياً في السجل يغلبه
  const gps = [...field].sort((a, b) => (a.accuracy ?? 999) - (b.accuracy ?? 999))[0] ?? null;
  const manualLoc = c.latitude != null && c.longitude != null;
  let status = c.status, closedReason = c.status === 'closed' ? 'أُغلق يدوياً' : null;
  // كل صفوفه في السيرفيات مغلقة/معطّلة/محذوفة ⇒ مغلق (يبقى ظاهراً بمبيعاته)
  if (status === 'active' && refs && !survey.length && !field.length && (c.source === 'survey' || c.source === 'field')) {
    status = 'closed';
    closedReason = firstOf(refs.field, 'closedReason') || 'معطّلة أو محذوفة من السيرفي';
  }
  return {
    id: c.id, kind: c.kind, name: c.name,
    areaName: c.areaName ?? null, areaLabel: ref.vague ? null : ref.label,
    province: c.province || ref.province || null,
    address: c.address ?? firstOf(survey, 'address'),
    phone: c.phone ?? firstOf(survey, 'phone') ?? firstOf(field, 'phone'),
    ownerName: c.ownerName ?? firstOf(survey, 'ownerName'),
    notes: c.notes ?? null,
    lat: manualLoc ? c.latitude : gps?.latitude ?? null,
    lng: manualLoc ? c.longitude : gps?.longitude ?? null,
    locSource: manualLoc ? 'manual' : gps ? 'field' : null,
    inSurvey: survey.length > 0, inField: field.length > 0,
    status, closedReason, source: c.source, merged,
  };
}
