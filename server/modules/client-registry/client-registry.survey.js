/**
 * نشر قرارات الإدارة في «سيرفي المندوب» (تعديل اسم، دمج سجلات) إلى «قاعدة الزبائن».
 * يعمل على جداول القاعدة وحدها ويعيد لقطة ما قبله (snapshot) ليتراجع عنه السوبر أدمن من «السجل».
 */
import { doctorKey } from '../../lib/doctorRegistryMatch.js';
import { loadAreaRefs } from '../../lib/clientRegistry.js';
import { areaRelation, clientNameKey, nameScore } from '../../lib/clientMatch.js';
import { officeFileNames } from './client-registry.activity.js';
import { clean, invalidateClientRegistry, prisma, saveNames, scopesOf } from './client-registry.core.js';

const VARIANT = 0.75; // أقل من هذا: اسم آخر لا تصحيح كتابة
const KIND = {
  pharmacy: { model: 'registeredClient', ref: 'registeredClientRef', fk: 'clientId', key: clientNameKey },
  doctor: { model: 'registeredDoctor', ref: 'registeredDoctorRef', fk: 'doctorId', key: doctorKey },
};

async function rootOf(model, id) {
  let r = await prisma[model].findUnique({ where: { id } });
  for (let i = 0; r?.mergedIntoId && i < 20; i++) r = await prisma[model].findUnique({ where: { id: r.mergedIntoId } });
  return r;
}

/** هل يرد الاسم بهذه المنطقة في ملفات المبيعات؟ */
async function inSales(refOf, key, ref) {
  for (const s of await scopesOf({ sa: true })) {
    const rows = await officeFileNames(s.key, s.userIds);
    if (rows.some(r => clientNameKey(r.name) === key && refOf(r.areaName).key === ref.key)) return true;
  }
  return false;
}

/**
 * @param keep   سجل السيرفي بعد التعديل
 * @param dropIds سجلات السيرفي التي دُمجت فيه (حُذفت صفوفها)
 * @returns لقطة الصفوف قبل التغيير، أو null إن لم يكن للسجل أثر في القاعدة بعد (يدخلها باسمه الجديد)
 */
export async function publishSurvey(userId, keep, dropIds = []) {
  const k = KIND[keep.kind];
  const where = { source: 'field', refId: { in: [keep.id, ...dropIds] } };
  const refs = await prisma[k.ref].findMany({ where });
  const snap = { kind: keep.kind, rows: [], refs: refs.map(({ source, refId, [k.fk]: target }) => ({ source, refId, target })), created: [], names: [] };
  const touch = (r) => { if (!snap.rows.some(x => x.id === r.id)) snap.rows.push({ id: r.id, name: r.name, areaName: r.areaName, mergedIntoId: r.mergedIntoId, ...(keep.kind === 'doctor' ? { specialty: r.specialty } : {}) }); };
  const roots = new Map();
  for (const r of refs) { const root = await rootOf(k.model, r[k.fk]); if (root && root.status !== 'removed') roots.set(r.refId, root); }
  let target = roots.get(keep.id) ?? [...roots.values()][0];
  if (!target) { invalidateClientRegistry(); return null; }

  const refOf = await loadAreaRefs();
  const name = clean(keep.name), areaName = clean(keep.areaName, 120);
  const newKey = k.key(name), newRef = refOf(areaName), oldKey = k.key(target.name), oldRef = refOf(target.areaName);
  const same = (key, ref) => key === newKey && areaRelation(ref, newRef) === 'same';
  const moveRef = async (id) => {
    await prisma[k.ref].deleteMany({ where: { source: 'field', refId: keep.id } });
    await prisma[k.ref].create({ data: { source: 'field', refId: keep.id, [k.fk]: id } });
  };

  // دمج صريح من المستخدم: السجلات المقابلة تُدمج بكل ما تحتها
  for (const r of new Set(roots.values())) {
    if (r.id === target.id) continue;
    touch(r);
    await prisma[k.model].update({ where: { id: r.id }, data: { mergedIntoId: target.id } });
  }

  if (newKey && !same(oldKey, oldRef)) {
    const live = await prisma[k.model].findMany({ where: { mergedIntoId: null, status: { not: 'removed' }, id: { not: target.id } }, select: { id: true, name: true, areaName: true } });
    const twin = live.find(c => same(k.key(c.name), refOf(c.areaName)));
    // الاسم القديم له دليل آخر (مبيعات أو مندوب آخر) والجديد اسم مختلف فعلاً ⇒ هما صيدليتان: ينفصل سجل
    // المندوب وحده، وتبقى المبيعات تحت اسمها
    const rel = areaRelation(oldRef, newRef);
    const variant = nameScore(oldKey, newKey) >= VARIANT && rel !== 'far' && rel !== 'other';
    if (!variant && !dropIds.length) {
      const others = await prisma[k.ref].findMany({ where: { source: 'field', [k.fk]: target.id, refId: { not: keep.id } }, select: { refId: true } });
      const alive = others.length ? await prisma.repFieldSurveyEntry.count({ where: { id: { in: others.map(o => o.refId) } } }) : 0;
      if (alive || (keep.kind === 'pharmacy' && await inSales(refOf, oldKey, oldRef))) {
        let id = twin?.id;
        if (!id) {
          id = (await prisma[k.model].create({ data: { name, areaName, source: 'field', createdById: userId, ...(keep.kind === 'doctor' ? { specialty: keep.specialty } : {}) } })).id;
          snap.created.push(id);
        }
        await moveRef(id);
        invalidateClientRegistry();
        return snap;
      }
    }
    touch(target);
    if (keep.kind === 'pharmacy' && oldKey && (variant || dropIds.length)) {
      // ما يُكتب في الملفات بالاسم القديم يبقى تحت السجل نفسه
      const slot = { officeId: 0, nameKey: oldKey, areaKey: oldRef.key };
      if (!await prisma.registeredClientName.findFirst({ where: slot })) {
        snap.names.push(...await saveNames({ refOf }, userId, [{ name: target.name, areaName: target.areaName, clientId: target.id }]));
      }
    }
    if (twin && keep.kind === 'pharmacy') {
      await prisma[k.model].update({ where: { id: target.id }, data: { mergedIntoId: twin.id } });
      target = await rootOf(k.model, twin.id);
      touch(target);
    }
  } else touch(target);
  await prisma[k.model].update({
    where: { id: target.id },
    data: { name, areaName, updatedById: userId, ...(keep.kind === 'doctor' && keep.specialty ? { specialty: keep.specialty } : {}) },
  });
  if (!refs.some(r => r.refId === keep.id)) await moveRef(target.id);
  invalidateClientRegistry();
  return snap;
}

/** يعيد جداول القاعدة كما كانت قبل النشر */
export async function restoreSnapshot(snap) {
  if (!snap) return;
  const k = KIND[snap.kind];
  if (snap.names.length) await prisma.registeredClientName.deleteMany({ where: { OR: snap.names } });
  for (const { id, ...data } of snap.rows) await prisma[k.model].updateMany({ where: { id }, data });
  for (const r of snap.refs) {
    if (!await prisma[k.model].count({ where: { id: r.target } })) continue;
    await prisma[k.ref].deleteMany({ where: { source: r.source, refId: r.refId } });
    await prisma[k.ref].create({ data: { source: r.source, refId: r.refId, [k.fk]: r.target } });
  }
  if (snap.created.length) await prisma[k.model].deleteMany({ where: { id: { in: snap.created }, refs: { none: {} } } });
}
