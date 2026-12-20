// ════════════════════════════════════════════════════════════════════════════
// marketerNameRules.js — «الأسماء المعتمدة» لملف لكوديشن مسوقي المحافظات (2026-12-20).
// تعديل اسم من نافذة «لكوديشن المسوق» مع «عمّم واعتمد» يُحفظ هنا (مكتب + نوع + محافظة + الاسم
// القديم ← الجديد) ويُطبَّق على كل ملف مسوقين يُرفع أو يُسحب من دوفايد لاحقاً، فلا يعود الاسم القديم.
//   pharmacy / area / pharmacy_area (صيدلية ← منطقتها): داخل المحافظة نفسها فقط، لأن الأسماء
//   تتكرر بين المحافظات. warehouse / company / item: لكل المكتب.
// ════════════════════════════════════════════════════════════════════════════
import prisma from './prisma.js';
import { pharmacyKey } from './pharmacyKey.js';

export const normName = (s) => String(s ?? '').trim().toLowerCase()
  .replace(/[أإآٱ]/g, 'ا').replace(/ة/g, 'ه').replace(/ى/g, 'ي')
  .replace(/[\u064B-\u065F\u0640]/g, '').replace(/\s+/g, ' ');

const PROVINCE_KINDS = new Set(['pharmacy', 'area', 'pharmacy_area']);
/** مفتاح مقارنة الاسم بحسب نوعه: الصيدلية بمفتاحها الموحّد («ص. الامل» = «الامل»). */
export const nameKey = (kind, name) => (kind === 'pharmacy' || kind === 'pharmacy_area' ? pharmacyKey(name) || normName(name) : normName(name));
export const ruleProvince = (kind, province) => (PROVINCE_KINDS.has(kind) ? normName(province) : '');
const idOf = (kind, province, key) => `${kind}|${province}|${key}`;

export async function loadMarketerRules(userId) {
  const me = userId ? await prisma.user.findUnique({ where: { id: userId }, select: { officeId: true } }) : null;
  if (me?.officeId == null) return [];
  return prisma.marketerNameRule.findMany({ where: { officeId: me.officeId }, orderBy: { updatedAt: 'desc' } });
}

/** دالة نقية: يطبّق الأسماء المعتمدة على صفوف ملف مقروء. صف بلا محافظة (ليس ملف مسوقين) لا يُمس. */
export function applyRulesToRows(rows, rules) {
  if (!rules.length) return { rows, changed: 0 };
  const map = new Map(rules.map(r => [idOf(r.kind, r.province, r.fromKey), r.toName]));
  let changed = 0;
  const out = rows.map(r => {
    if (!String(r.province ?? '').trim()) return r;
    const get = (kind, name) => (String(name ?? '').trim() ? map.get(idOf(kind, ruleProvince(kind, r.province), nameKey(kind, name))) : undefined);
    const n = { ...r };
    n.pharmacy = get('pharmacy', r.pharmacy) ?? r.pharmacy;
    const ruleArea = get('pharmacy_area', n.pharmacy) ?? get('area', r.area);
    n.area = ruleArea ?? r.area;
    if (ruleArea) n.areaLocked = true; // provinceAreaMatch لا يغيّرها
    n.warehouse = get('warehouse', r.warehouse) ?? r.warehouse;
    n.company = get('company', r.company) ?? r.company;
    if (['pharmacy', 'area', 'warehouse', 'company'].every(k => n[k] === r[k])) return r;
    changed++;
    return n;
  });
  return { rows: out, changed };
}

/** دالة نقية: الايتم المعتمد يسبق مطابقة الكتالوج — بالاسم الخام أو باسم الايتم الذي طابقته. */
export function applyItemRules(data, rules) {
  const map = new Map(rules.filter(r => r.kind === 'item' && r.toItemId).map(r => [r.fromKey, r.toItemId]));
  if (!map.size) return data;
  const byId = new Map(data.catalog.map(c => [c.id, c]));
  const items = data.items.map(e => {
    const to = byId.get(map.get(nameKey('item', e.raw)) ?? map.get(nameKey('item', e.match?.name)));
    return to ? { ...e, status: 'exact', match: to, suggestions: [] } : e;
  });
  return { ...data, items };
}

/** يعتمد «من ← إلى» ويحدّث القواعد التي كانت تنتهي إلى الاسم القديم كي لا تبقى سلسلة. */
export async function saveMarketerRule({ officeId, userId, kind, province, fromName, toName, toItemId = null }) {
  const prov = ruleProvince(kind, province);
  const fromKey = nameKey(kind, fromName);
  if (officeId == null || !fromKey || !String(toName).trim()) return false;
  const where = (k, key) => ({ officeId_kind_province_fromKey: { officeId, kind: k, province: prov, fromKey: key } });
  const same = kind === 'pharmacy_area' ? [] : await prisma.marketerNameRule.findMany({ where: { officeId, kind, province: prov } });
  const chained = same.filter(r => r.fromKey !== fromKey && nameKey(kind, r.toName) === fromKey).map(r => r.id);
  await prisma.$transaction([
    prisma.marketerNameRule.upsert({
      where: where(kind, fromKey),
      update: { fromName: String(fromName).trim(), toName, toItemId, createdById: userId },
      create: { officeId, kind, province: prov, fromKey, fromName: String(fromName).trim(), toName, toItemId, createdById: userId },
    }),
    ...(chained.length ? [prisma.marketerNameRule.updateMany({ where: { id: { in: chained } }, data: { toName, toItemId } })] : []),
  ]);
  // منطقة معتمدة لصيدلية أُعيدت تسميتها: تتبع اسمها الجديد.
  const toKey = nameKey(kind, toName);
  if (kind === 'pharmacy' && toKey && toKey !== fromKey) {
    const [oldR, newR] = await Promise.all([fromKey, toKey].map(k => prisma.marketerNameRule.findUnique({ where: where('pharmacy_area', k) })));
    if (oldR && !newR) await prisma.marketerNameRule.update({ where: { id: oldR.id }, data: { fromKey: toKey, fromName: toName } });
  }
  return true;
}
