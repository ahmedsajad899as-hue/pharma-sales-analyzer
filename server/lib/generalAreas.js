// ════════════════════════════════════════════════════════════════════════════
// generalAreas.js — «المناطق العامة» (طلب المستخدم 2026-12-21).
// زيارات بغداد (ملفات الزيارات/دوفايد) لا تُنشئ مناطق جديدة: نص منطقة لا يطابق منطقة معتمدة
// ولا اسماً مدمجاً (AreaAlias) يُحفظ كما هو بلا areaId:
//   • PharmacyVisit.areaId = null + areaName = النص الخام
//   • Doctor.areaId = null، ونص منطقته في MasterSurveyDoctor.areaName
// هنا تُعرض هذه الأسماء مجمَّعة، ويحدّد السوبر أدمن منطقتها الموجودة: الاسم كله (يُحفظ
// AreaAlias فيُطابَق تلقائياً في كل رفع قادم وعند الجميع) أو صيدلية/طبيب بعينه فقط.
// ════════════════════════════════════════════════════════════════════════════
import prisma from './prisma.js';
import { normalizeAreaName } from './itemResolver.js';
import { buildKnownAreaLookup, invalidateAreaSnapshot } from './areaResolver.js';
import { BAGHDAD_AREAS } from './unknownAreaVisits.js';
import { bumpDataVersion } from './dataVersion.js';
import { BAGHDAD_PROVINCE } from './pharmacyRep.js';

const keyOf = (s) => normalizeAreaName(String(s ?? '').trim());

async function generalPharmacyVisits() {
  const rows = await prisma.pharmacyVisit.findMany({
    where: { areaId: null, isActive: true, areaName: { not: null } },
    select: { id: true, areaName: true, pharmacyName: true, visitDate: true, userId: true, scientificRep: { select: { name: true } } },
  });
  return rows.filter(r => keyOf(r.areaName));
}

async function generalDoctors() {
  const rows = await prisma.doctor.findMany({
    where: { areaId: null, isActive: true, masterSurveyDoctorId: { not: null } },
    select: { id: true, name: true, userId: true, masterSurveyDoctor: { select: { id: true, areaName: true } }, _count: { select: { visits: true } } },
  });
  return rows.filter(d => keyOf(d.masterSurveyDoctor?.areaName));
}

// منطقة بغداد معتمدة تطابق الاسم (نصاً أو اسماً مدمجاً) — معروف فلا يحتاج قراراً
const approvedLookup = () => buildKnownAreaLookup({ where: { needsReview: false, NOT: { name: 'غير محدد' }, ...BAGHDAD_AREAS } });

/**
 * الأسماء التي صارت معروفة بعد رفع زياراتها (أُضيفت منطقتها أو رُبط اسمها من أي مكان): يُثبَّت
 * areaId على زياراتها وأطبائها المُزارين. تعمل تلقائياً قبل عرض القائمة. نص الملف يبقى في
 * areaName ونص السيرفي لا يتغير، فيمكن تتبّع الأصل. (طلب المستخدم 2026-12-25)
 */
export async function settleKnownGeneralAreas() {
  const [visits, doctors, lookup] = await Promise.all([generalPharmacyVisits(), generalDoctors(), approvedLookup()]);
  const byArea = new Map();
  const put = (area, kind, id) => {
    if (!area) return;
    if (!byArea.has(area.id)) byArea.set(area.id, { visits: [], doctors: [] });
    byArea.get(area.id)[kind].push(id);
  };
  for (const v of visits) put(lookup(v.areaName), 'visits', v.id);
  for (const d of doctors) if (d._count.visits) put(lookup(d.masterSurveyDoctor.areaName), 'doctors', d.id);
  const out = { pharmacyVisits: 0, doctors: 0 };
  for (const [areaId, x] of byArea) {
    // areaId: null في الشرط — طلبان متزامنان لا يكتبان فوق ربط يدوي
    if (x.visits.length) out.pharmacyVisits += (await prisma.pharmacyVisit.updateMany({ where: { id: { in: x.visits }, areaId: null }, data: { areaId } })).count;
    if (x.doctors.length) out.doctors += (await prisma.doctor.updateMany({ where: { id: { in: x.doctors }, areaId: null }, data: { areaId } })).count;
  }
  if (out.pharmacyVisits || out.doctors) {
    try { bumpDataVersion('general-area-settle'); } catch { /* best-effort */ }
    console.log(`[general-areas] تثبيت تلقائي: زيارات صيدليات ${out.pharmacyVisits}، أطباء ${out.doctors}`);
  }
  return out;
}

/** قائمة «المناطق العامة»: كل نص منطقة غير معروف مع صيدلياته وأطبائه وزياراتهم. */
export async function listGeneralAreas() {
  const lookup = await approvedLookup();
  const [visits, doctors] = (await Promise.all([generalPharmacyVisits(), generalDoctors()]))
    .map((rows, i) => rows.filter(r => !lookup(i ? r.masterSurveyDoctor.areaName : r.areaName)));
  const groups = new Map();
  const g = (raw) => {
    const key = keyOf(raw);
    if (!groups.has(key)) groups.set(key, { key, forms: new Map(), pharmacyVisits: 0, doctorVisits: 0, pharmacies: new Map(), doctors: [], reps: new Set(), lastVisit: null });
    const x = groups.get(key);
    const f = String(raw).trim();
    x.forms.set(f, (x.forms.get(f) ?? 0) + 1);
    return x;
  };
  for (const v of visits) {
    const x = g(v.areaName);
    x.pharmacyVisits++;
    const p = String(v.pharmacyName ?? '').trim() || '(بلا اسم)';
    x.pharmacies.set(p, (x.pharmacies.get(p) ?? 0) + 1);
    if (v.scientificRep?.name) x.reps.add(v.scientificRep.name);
    if (v.visitDate && (!x.lastVisit || v.visitDate > x.lastVisit)) x.lastVisit = v.visitDate;
  }
  for (const d of doctors) {
    const x = g(d.masterSurveyDoctor.areaName);
    x.doctorVisits += d._count.visits;
    x.doctors.push({ id: d.id, name: d.name, visits: d._count.visits });
  }
  return [...groups.values()]
    .map(x => ({
      key: x.key,
      name: [...x.forms].sort((a, b) => b[1] - a[1])[0][0],
      pharmacyVisits: x.pharmacyVisits,
      doctorVisits: x.doctorVisits,
      pharmacies: [...x.pharmacies].map(([name, visits]) => ({ name, visits })).sort((a, b) => b.visits - a.visits),
      doctors: x.doctors.sort((a, b) => b.visits - a.visits),
      reps: [...x.reps].sort((a, b) => a.localeCompare(b, 'ar')),
      lastVisit: x.lastVisit,
    }))
    .sort((a, b) => (b.pharmacyVisits + b.doctorVisits) - (a.pharmacyVisits + a.doctorVisits));
}

/**
 * يحدّد منطقة موجودة لاسم عام. body: { key, areaId, pharmacyName?, doctorId? }
 *   • بلا pharmacyName/doctorId: الاسم كله ← AreaAlias + كل زياراته وأطبائه.
 *   • pharmacyName: زيارات تلك الصيدلية بهذا النص فقط (لا alias).
 *   • doctorId: ذلك الطبيب فقط (لا alias).
 */
export async function assignGeneralArea({ key, areaId, pharmacyName = null, doctorId = null, alias = true }, actorLabel = 'SA') {
  const k = keyOf(key);
  const area = await prisma.area.findUnique({ where: { id: Number(areaId) }, select: { id: true, name: true, needsReview: true } });
  if (!k && !doctorId) throw Object.assign(new Error('اسم المنطقة مطلوب'), { status: 400 });
  if (!area) throw Object.assign(new Error('اختر منطقة موجودة'), { status: 400 });
  const whole = !pharmacyName && !doctorId;

  const visits = doctorId ? [] : (await generalPharmacyVisits())
    .filter(v => keyOf(v.areaName) === k && (!pharmacyName || String(v.pharmacyName ?? '').trim() === String(pharmacyName).trim()));
  const doctors = pharmacyName ? [] : (await generalDoctors())
    .filter(d => (doctorId ? d.id === Number(doctorId) : keyOf(d.masterSurveyDoctor.areaName) === k));

  const sample = visits[0]?.areaName ?? doctors[0]?.masterSurveyDoctor?.areaName ?? key;
  const ownerIds = [...new Set([...visits.map(v => v.userId), ...doctors.map(d => d.userId)].filter(Boolean))];

  await prisma.$transaction(async (tx) => {
    if (whole && alias) {
      await tx.areaAlias.upsert({
        where: { fromKey: k },
        update: { areaId: area.id, fromName: String(sample).trim(), confidence: 'confirmed' },
        create: { fromKey: k, fromName: String(sample).trim(), areaId: area.id, confidence: 'confirmed' },
      });
    }
    if (visits.length) {
      await tx.pharmacyVisit.updateMany({ where: { id: { in: visits.map(v => v.id) } }, data: { areaId: area.id, areaName: null } });
    }
    if (doctors.length) {
      await tx.doctor.updateMany({ where: { id: { in: doctors.map(d => d.id) } }, data: { areaId: area.id } });
      // سجل السيرفي يحمل الاسم الخام — يأخذ اسم المنطقة المعتمد فيظهر الطبيب في منطقته عند الجميع.
      const sdIds = [...new Set(doctors.map(d => d.masterSurveyDoctor?.id).filter(Boolean))];
      if (sdIds.length) await tx.masterSurveyDoctor.updateMany({ where: { id: { in: sdIds } }, data: { areaName: area.name } });
    }
    if (ownerIds.length) {
      await tx.userAreaAssignment.createMany({ data: ownerIds.map(userId => ({ userId, areaId: area.id })), skipDuplicates: true });
    }
  });
  invalidateAreaSnapshot();
  try { bumpDataVersion('general-area-assign'); } catch { /* best-effort */ }
  console.log(`[general-areas] ${actorLabel}: «${sample}»${pharmacyName ? ` / صيدلية «${pharmacyName}»` : ''}${doctorId ? ` / طبيب ${doctorId}` : ''} → «${area.name}» (id ${area.id})${whole ? ' + alias' : ''} — زيارات صيدليات ${visits.length}، أطباء ${doctors.length}`);
  return { area: { id: area.id, name: area.name }, pharmacyVisits: visits.length, doctors: doctors.length, alias: whole };
}

/**
 * مسح اسم من «المناطق العامة» (طلب المستخدم 2026-12-25): زياراته تُحذف، وأطباؤه يبقون في
 * السيرفي بلا منطقة. كل شيء محفوظ في سجل المناطق (kind: generalDelete) ويمكن التراجع.
 */
export async function deleteGeneralArea({ key }, actor = null) {
  const k = keyOf(key);
  if (!k) throw Object.assign(new Error('اسم المنطقة مطلوب'), { status: 400 });
  // اسم صار معروفاً (رُبط من مكان آخر) لا يُمسح: زياراته تتبع منطقته
  if ((await approvedLookup())(key)) throw Object.assign(new Error('هذا الاسم صار مربوطاً بمنطقة — حدّث الصفحة'), { status: 409 });
  const visitIds = (await generalPharmacyVisits()).filter(v => keyOf(v.areaName) === k).map(v => v.id);
  const docs = (await generalDoctors()).filter(d => keyOf(d.masterSurveyDoctor.areaName) === k);
  if (!visitIds.length && !docs.length) throw Object.assign(new Error('الاسم لم يعد موجوداً — حدّث الصفحة'), { status: 404 });
  const res = await prisma.$transaction(async (tx) => {
    const pharmacyVisits = await tx.pharmacyVisit.findMany({ where: { id: { in: visitIds }, areaId: null }, include: { items: true, likes: true } });
    const doctorVisits = await tx.doctorVisit.findMany({ where: { doctorId: { in: docs.map(d => d.id) } }, include: { likes: true, comments: true } });
    const surveyDoctors = await tx.masterSurveyDoctor.findMany({ where: { id: { in: [...new Set(docs.map(d => d.masterSurveyDoctor.id))] } }, select: { id: true, areaName: true } });
    await tx.pharmacyVisit.deleteMany({ where: { id: { in: pharmacyVisits.map(v => v.id) } } });
    await tx.doctorVisit.deleteMany({ where: { id: { in: doctorVisits.map(v => v.id) } } });
    await tx.masterSurveyDoctor.updateMany({ where: { id: { in: surveyDoctors.map(d => d.id) } }, data: { areaName: null } });
    const counts = { kind: 'generalDelete', pharmacyVisit: pharmacyVisits.length, doctorVisit: doctorVisits.length, surveyDoctor: surveyDoctors.length };
    const name = String(pharmacyVisits[0]?.areaName ?? surveyDoctors[0]?.areaName ?? key).trim();
    const log = await tx.areaMergeLog.create({
      data: { fromId: 0, fromName: name, toId: 0, toName: '', actor, counts: JSON.stringify(counts), snapshot: JSON.stringify({ pharmacyVisits, doctorVisits, surveyDoctors }) },
      select: { id: true },
    });
    return { logId: log.id, name, pharmacyVisits: counts.pharmacyVisit, doctorVisits: counts.doctorVisit, doctors: counts.surveyDoctor };
  }, { timeout: 60_000 });
  try { bumpDataVersion('general-area-delete'); } catch { /* best-effort */ }
  console.log(`[general-areas] ${actor ?? ''} مسح «${res.name}»: زيارات صيدليات ${res.pharmacyVisits}، زيارات أطباء ${res.doctorVisits}، أطباء ${res.doctors} (سجل ${res.logId})`);
  return res;
}

/** يُستدعى من undoAreaAction داخل معاملته. */
export async function undoGeneralDelete(tx, snap) {
  const split = (rows, children) => rows.map(r => Object.fromEntries(Object.entries(r).filter(([k]) => !children.includes(k))));
  const pick = (rows, child) => rows.flatMap(r => r[child]);
  // ما حُذف بعد المسح (ملف استيراد، مندوب…) لا يمنع إرجاع الباقي: الرابط الاختياري يُفرَّغ
  const alive = async (model, rows, field, required = false) => {
    const ids = [...new Set(rows.map(r => r[field]).filter(x => x != null))];
    const have = new Set((await tx[model].findMany({ where: { id: { in: ids } }, select: { id: true } })).map(r => r.id));
    return required ? rows.filter(r => have.has(r[field])) : rows.map(r => (r[field] != null && !have.has(r[field]) ? { ...r, [field]: null } : r));
  };
  const links = async (rows) => {
    for (const [model, field] of [['user', 'userId'], ['scientificRepresentative', 'scientificRepId'], ['visitImportFile', 'visitImportFileId'], ['visitImportBatch', 'visitImportBatchId']]) rows = await alive(model, rows, field);
    return rows;
  };
  const pv = await links(split(snap.pharmacyVisits, ['items', 'likes']));
  let dv = await alive('doctor', split(snap.doctorVisits, ['likes', 'comments']), 'doctorId', true);
  dv = await links(await alive('item', await alive('planEntry', dv, 'planEntryId'), 'itemId'));
  const kept = new Set(dv.map(v => v.id));
  const add = async (model, data) => { if (data.length) await tx[model].createMany({ data, skipDuplicates: true }); };
  await add('pharmacyVisit', pv);
  await add('pharmacyVisitItem', await alive('item', pick(snap.pharmacyVisits, 'items'), 'itemId'));
  await add('pharmacyVisitLike', await alive('user', pick(snap.pharmacyVisits, 'likes'), 'userId', true));
  await add('doctorVisit', dv);
  for (const [model, child] of [['visitLike', 'likes'], ['visitComment', 'comments']]) {
    await add(model, (await alive('user', pick(snap.doctorVisits, child), 'userId', true)).filter(x => kept.has(x.visitId)));
  }
  // طبيب أخذ منطقة بعد المسح يبقى عليها
  for (const d of snap.surveyDoctors) await tx.masterSurveyDoctor.updateMany({ where: { id: d.id, areaName: null }, data: { areaName: d.areaName } });
}

/** منطقة أضافها السوبر أدمن للتو: الزيارات المحفوظة باسمها نصاً تنتقل إليها. زيارات
 *  «المناطق العامة» من بغداد، فاسم أُضيف لمحافظة أخرى لا يأخذها. */
export async function settleGeneralArea(areaId) {
  const area = await prisma.area.findUnique({ where: { id: areaId }, select: { id: true, name: true, needsReview: true, province: { select: { name: true } } } });
  if (!area || area.needsReview || (area.province && area.province.name !== BAGHDAD_PROVINCE)) return null;
  const key = keyOf(area.name);
  // القائمة تُخفي الأسماء المعروفة، وهذه صارت معروفة للتو
  const [visits, doctors] = await Promise.all([generalPharmacyVisits(), generalDoctors()]);
  if (!visits.some(v => keyOf(v.areaName) === key) && !doctors.some(d => keyOf(d.masterSurveyDoctor.areaName) === key)) return null;
  return assignGeneralArea({ key, areaId, alias: false }, 'إضافة منطقة');
}

// ─── المناطق الوهمية القديمة ← المناطق العامة ─────────────────────────────────
// مناطق أنشأتها ملفات الزيارات سابقاً (needsReview، بلا محافظة) ولا يرتبط بها إلا زيارات
// صيدليات وأطباء وتعيينات حسابات تلقائية. تُعاد زياراتها وأطباؤها نصاً إلى «المناطق العامة»
// وتُحذف المنطقة. أي ارتباط آخر (مبيعات، بلان، صيدلية مسجّلة، مندوب، alias، سيرفي ميداني) يُبقيها.

async function junkVisitAreas() {
  const areas = await prisma.area.findMany({
    // معتمدة أو لا: كثير منها اعتُمد قديماً بلا محافظة (صورة المستخدم 12-21: «شارع الكويتي»).
    where: { provinceId: null, NOT: { name: 'غير محدد' } },
    select: { id: true, name: true, addedManually: true },
  });
  const cand = areas.filter(a => !a.addedManually);
  if (!cand.length) return [];
  const ids = cand.map(a => a.id);
  const countBy = async (model, extra = {}) => {
    const rows = await prisma[model].groupBy({ by: ['areaId'], where: { areaId: { in: ids }, ...extra }, _count: { _all: true } });
    return new Map(rows.map(r => [r.areaId, r._count._all]));
  };
  const [sales, plans, pharmacies, sciReps, reps, aliases, children, pVisits, docs] = await Promise.all([
    countBy('sale'), countBy('planArea'), countBy('pharmacy'), countBy('scientificRepArea'), countBy('representativeArea'),
    countBy('areaAlias'),
    prisma.area.groupBy({ by: ['parentId'], where: { parentId: { in: ids } }, _count: { _all: true } }).then(r => new Map(r.map(x => [x.parentId, x._count._all]))),
    countBy('pharmacyVisit'), countBy('doctor'),
  ]);
  const surveyNames = new Set((await prisma.repFieldSurveyEntry.findMany({ select: { areaName: true }, distinct: ['areaName'] })).map(r => keyOf(r.areaName)));
  return cand
    // ربط المندوب العلمي (ScientificRepArea) يُنشئه الاستيراد تلقائياً — لا يمنع النقل ويُحذف معها.
    .filter(a => !sales.get(a.id) && !plans.get(a.id) && !pharmacies.get(a.id) && !reps.get(a.id)
      && !aliases.get(a.id) && !children.get(a.id) && !surveyNames.has(keyOf(a.name))
      && ((pVisits.get(a.id) ?? 0) + (docs.get(a.id) ?? 0)) > 0)
    .map(a => ({ id: a.id, name: a.name, pharmacyVisits: pVisits.get(a.id) ?? 0, doctors: docs.get(a.id) ?? 0, sciReps: sciReps.get(a.id) ?? 0 }));
}

/** dryRun: القائمة فقط. وإلا: زياراتها وأطباؤها ← نص عام، والمنطقة تُحذف. */
export async function moveJunkAreasToGeneral({ dryRun = true, ids = null } = {}) {
  const all = await junkVisitAreas();
  // ids: ما أشّر عليه السوبر أدمن من القائمة (يُقاطَع مع المؤهَّل فعلاً الآن).
  const want = Array.isArray(ids) ? new Set(ids.map(Number)) : null;
  const list = dryRun || !want ? all : all.filter(a => want.has(a.id));
  if (dryRun || !list.length) return { areas: list, moved: 0 };
  let moved = 0;
  const failed = [];
  for (const a of list) {
    try { await prisma.$transaction(async (tx) => {
      await tx.pharmacyVisit.updateMany({ where: { areaId: a.id, areaName: null }, data: { areaId: null, areaName: a.name } });
      await tx.pharmacyVisit.updateMany({ where: { areaId: a.id }, data: { areaId: null } });
      // نص الطبيب في السيرفي هو اسم المنطقة الوهمية أصلاً (منه أُنشئت)؛ يُكتب صراحةً إن غاب.
      const docs = await tx.doctor.findMany({ where: { areaId: a.id }, select: { id: true, masterSurveyDoctorId: true } });
      const sdIds = docs.map(d => d.masterSurveyDoctorId).filter(Boolean);
      if (sdIds.length) await tx.masterSurveyDoctor.updateMany({ where: { id: { in: sdIds }, OR: [{ areaName: null }, { areaName: '' }] }, data: { areaName: a.name } });
      await tx.doctor.updateMany({ where: { areaId: a.id }, data: { areaId: null } });
      await tx.userAreaAssignment.deleteMany({ where: { areaId: a.id } });
      await tx.scientificRepArea.deleteMany({ where: { areaId: a.id } });
      await tx.area.delete({ where: { id: a.id } });
    }); moved++; } catch (e) {
      // ارتباط آخر لم يُحسب (مفتاح أجنبي) — تبقى المنطقة كما هي.
      failed.push({ id: a.id, name: a.name, error: e.code || e.message });
    }
  }
  invalidateAreaSnapshot();
  try { bumpDataVersion('general-area-junk'); } catch { /* best-effort */ }
  console.log(`[general-areas] نقل ${moved} منطقة وهمية من ملفات الزيارات إلى المناطق العامة: ${list.map(a => `${a.id}:${a.name}`).join('، ')}`);
  if (failed.length) console.warn('[general-areas] لم تُنقل:', JSON.stringify(failed));
  return { areas: list, moved, failed };
}
