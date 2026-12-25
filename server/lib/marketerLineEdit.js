// ════════════════════════════════════════════════════════════════════════════
// marketerLineEdit.js — تعديل خانات «لكوديشن المسوق» (مسوقو المحافظات) من نافذته (2026-12-20).
// التعديل على صفوف ملف المسوقين نفسها (Sale + rawData معاً كـ updateConditionRow)، وبنطاق:
//   row = السطر · order = كل سطور الطلبية · pharmacy = كل سطور الصيدلية (للمنطقة) ·
//   all = كل سطر يحمل الاسم القديم في ملف المسوقين (كل الأشهر وكل المسوقين) + اعتماده للرفعات القادمة.
// الترانزيت وطلبيات البوت لا تُعدَّل هنا. dedupKey لا يُمس (راجع updateConditionRow).
// ════════════════════════════════════════════════════════════════════════════
import prisma from './prisma.js';
import { loadProvinceRows } from './provinceConditionPurge.js';
import { nameKey, normName, loadMarketerRules, saveMarketerRule } from './marketerNameRules.js';
import { matchConditionNames } from './conditionNameMatch.js';
import { buildProvinceLookup, matchProvinceName } from './provinces.js';
import { UNDATED_SENTINEL } from './salesMonths.js';
import { resolveMercatoHeaders, cleanPharmacyName } from '../modules/sales/sales.service.js';
import { findOrCreateArea, findOrCreateCustomer } from '../modules/sales/sales.repository.js';

const NO_AREA = 'غير محدد';
/** نطاقات كل خانة. */
export const FIELD_SCOPES = {
  pharmacy: ['all', 'order', 'row'], area: ['pharmacy', 'all', 'order', 'row'], warehouse: ['all', 'order', 'row'],
  company: ['all', 'row'], item: ['all', 'row'],
  date: ['order', 'row'], invoice: ['order', 'row'], province: ['order', 'row'],
  quantity: ['row'], bonus: ['row'], price: ['row'], total: ['row'],
};
const bad = (msg, status = 422) => Object.assign(new Error(msg), { status });
const round2 = (n) => Math.round(n * 100) / 100;
// نفس تطبيع insertManualSales لاسم الزبون
const normCustomer = (s) => cleanPharmacyName(s).replace(/[أإآٱ]/g, 'ا').replace(/ة/g, 'ه')
  .replace(/[\u064B-\u065F\u0640]/g, '').replace(/\s+/g, ' ').trim();
const loadProvinces = () => prisma.province.findMany({ select: { id: true, name: true, aliases: true } });

/** اسم الخانة كما يعرضه السطر (getMarketerLines). */
export function shownName(field, s) {
  if (field === 'pharmacy') return String(s.raw.pharmacy || s.customer?.name || '').trim();
  if (field === 'area') return s.area?.name && s.area.name.trim() !== NO_AREA ? s.area.name.trim() : '';
  if (field === 'item') return s.item?.name ?? '';
  return String(s.raw[field] ?? '').trim();
}

/** دالة نقية: صفوف كل نطاق لتعديل خانة في السطر target. */
export function scopeRows(field, target, rows) {
  const out = {};
  const invOf = (s) => String(s.raw.invoiceNumber ?? '').trim();
  const prov = normName(target.raw.province);
  const sameProv = (s) => normName(s.raw.province) === prov;
  for (const scope of FIELD_SCOPES[field] ?? []) {
    if (scope === 'row') out.row = [target];
    else if (scope === 'order') {
      if (invOf(target)) out.order = rows.filter(s => s.uploadedFileId === target.uploadedFileId && s.representativeId === target.representativeId && invOf(s) === invOf(target));
    } else if (scope === 'pharmacy') {
      const k = nameKey('pharmacy', shownName('pharmacy', target));
      if (k) out.pharmacy = rows.filter(s => sameProv(s) && nameKey('pharmacy', shownName('pharmacy', s)) === k);
    } else if (field === 'item') out.all = rows.filter(s => s.itemId === target.itemId);
    else {
      const k = nameKey(field, shownName(field, target));
      const local = field === 'pharmacy' || field === 'area';
      if (k) out.all = rows.filter(s => (!local || sameProv(s)) && nameKey(field, shownName(field, s)) === k);
    }
  }
  return out;
}

async function findTarget(userId, saleId) {
  const rows = await loadProvinceRows(userId);
  const target = rows.find(r => r.id === saleId);
  if (!target) throw bad('هذا السطر ليس من ملف المسوقين المرفوع لمكتبك — لا يُعدَّل من هنا.', 404);
  return { rows, target };
}

/** عدد السطور التي سيشملها كل نطاق — يُعرض قبل الحفظ. */
export async function marketerLineScopes(userId, saleId, field) {
  if (!FIELD_SCOPES[field]) throw bad('خانة غير معروفة');
  const { rows, target } = await findTarget(userId, saleId);
  return Object.fromEntries(Object.entries(scopeRows(field, target, rows)).map(([k, v]) => [k, v.length]));
}

export async function editMarketerLine(user, saleId, { field, value, scope = 'row', currency = null } = {}) {
  if (!FIELD_SCOPES[field]?.includes(scope)) throw bad('نطاق التعديل غير صالح لهذه الخانة');
  const { rows, target } = await findTarget(user.id, saleId);
  const pick = scopeRows(field, target, rows)[scope];
  if (!pick?.length) throw bad('لا يوجد ما يُعمَّم عليه — عدّل هذا السطر فقط');
  const text = String(value ?? '').trim().replace(/\s+/g, ' ');
  const wide = scope === 'all' || scope === 'pharmacy';
  if (wide && !text) throw bad('لا يُعمَّم اسم فارغ');

  const files = new Map((await prisma.uploadedFile.findMany({
    where: { id: { in: [...new Set(pick.map(s => s.uploadedFileId))] } },
    select: { id: true, userId: true, detectedCurrency: true, exchangeRate: true },
  })).map(f => [f.id, f]));
  const headers = new Map();
  for (const f of files.values()) headers.set(f.id, await resolveMercatoHeaders({ fileId: f.id }, f.userId));

  const patch = {};    // ما يعرضه السطر بعد الحفظ
  let build;           // (s, raw, h) → أعمدة Sale، ويعدّل raw
  let toItemId = null;
  let saved = text;    // الاسم المعتمد

  if (['quantity', 'price', 'total', 'bonus'].includes(field)) {
    const n = Number(text.replace(/,/g, ''));
    if (!text || !Number.isFinite(n) || n < 0) throw bad('رقم غير صالح');
    const file = files.get(target.uploadedFileId);
    const rate = file.exchangeRate || 1470;
    const fileCur = file.detectedCurrency === 'IQD' ? 'IQD' : 'USD';
    // المبلغ المكتوب بعملة الشاشة ← عملة الملف
    const toFile = (v) => (!currency || currency === fileCur ? v : fileCur === 'IQD' ? v * rate : v / rate);
    if (field === 'bonus') {
      if (!Number.isInteger(n)) throw bad('البونص عدد صحيح');
      patch.bonus = n;
      build = (_s, raw, h) => { raw.bonus = n; if (h) raw[h.bonusQty] = n; return {}; };
    } else {
      let qty = target.quantity, total = target.totalValue;
      if (field === 'quantity') {
        if (!Number.isInteger(n) || n <= 0) throw bad('الكمية عدد صحيح أكبر من صفر');
        total = round2((qty ? total / qty : Number(target.raw.unitPrice) || 0) * n); // السعر ثابت
        qty = n;
      } else if (field === 'price') total = round2(toFile(n) * qty);
      else total = round2(toFile(n));
      const price = qty ? round2(total / qty) : 0;
      patch.quantity = qty;
      patch.usd = +(fileCur === 'IQD' ? total / rate : total).toFixed(4);
      build = (_s, raw, h) => {
        raw.unitPrice = price || null;
        if (h) { raw[h.quantity] = qty; raw[h.totalValue] = total; raw[h.unitPrice] = price || ''; }
        return { quantity: qty, totalValue: total };
      };
    }
  } else if (field === 'date') {
    const d = text ? new Date(`${text}T00:00:00Z`) : null;
    if (text && (!/^\d{4}-\d{2}-\d{2}$/.test(text) || Number.isNaN(d.getTime()))) throw bad('التاريخ غير صالح');
    patch.date = text;
    build = (_s, raw, h) => { if (h) raw[h.date] = text; return { saleDate: d ?? UNDATED_SENTINEL }; };
  } else if (field === 'invoice') {
    patch.invoice = text;
    build = (_s, raw, h) => { raw.invoiceNumber = text || null; if (h) raw[h.orderNumber] = text; return {}; };
  } else if (field === 'warehouse' || field === 'company') {
    patch[field] = text;
    build = (_s, raw, h) => { raw[field] = text || null; if (h) raw[h[field]] = text; return {}; };
  } else if (field === 'province') {
    const p = text ? matchProvinceName(text, buildProvinceLookup(await loadProvinces())) : null;
    if (!p) throw bad('اختر المحافظة من القائمة');
    patch.province = p.name;
    saved = p.name;
    build = (_s, raw) => { raw.province = p.name; return {}; };
  } else if (field === 'item') {
    const { catalog } = await matchConditionNames(user, []);
    const it = catalog.find(c => c.name === text) ?? catalog.find(c => normName(c.name) === normName(text));
    if (!it) throw bad('اختر الايتم من القائمة — لا يوجد ايتم بهذا الاسم في كتالوج المكتب');
    toItemId = it.id; saved = it.name;
    Object.assign(patch, { item: it.name, itemId: it.id, ...(it.company ? { company: it.company } : {}) });
    build = (_s, raw, h) => {
      if (it.company) raw.company = it.company;
      if (h) { raw[h.item] = it.name; if (it.company) raw[h.company] = it.company; }
      return { itemId: it.id };
    };
  } else if (field === 'pharmacy') {
    const name = normCustomer(text);
    const ids = new Map();
    if (name) for (const f of files.values()) ids.set(f.id, (await findOrCreateCustomer(name, f.userId)).id);
    patch.pharmacy = text;
    build = (s, raw, h) => {
      raw.pharmacy = text || null;
      if (h) raw[h.customer] = cleanPharmacyName(text);
      return { customerId: ids.get(s.uploadedFileId) ?? null };
    };
  } else { // area
    const provId = text && target.raw.province ? matchProvinceName(target.raw.province, buildProvinceLookup(await loadProvinces()))?.id ?? null : null;
    const ids = new Map();
    for (const f of files.values()) {
      const a = await findOrCreateArea(text || NO_AREA, f.userId, provId, { create: !text });
      if (!a) throw bad(`المنطقة «${text}» غير موجودة — اختر منطقة موجودة`);
      ids.set(f.id, a.id);
      if (text) saved = a.name; // الاسم المعتمد في التطبيق قد يختلف إملاءً عن المكتوب
    }
    patch.area = saved;
    // اختيار يدوي: لا يعيده provinceAreaFix إلى نص الملف القديم
    build = (s, raw, h) => { if (h) raw[h.area] = saved; delete raw._areaBefore; return { areaId: ids.get(s.uploadedFileId) }; };
  }

  // معاملة واحدة: إما يُعمَّم الاسم على كل السطور أو لا شيء
  await prisma.$transaction(pick.map(s => {
    const raw = { ...s.raw };
    const data = build(s, raw, headers.get(s.uploadedFileId));
    return prisma.sale.update({ where: { id: s.id }, data: { ...data, rawData: JSON.stringify(raw) }, select: { id: true } });
  }));

  let remembered = false;
  if (wide) {
    const me = await prisma.user.findUnique({ where: { id: user.id }, select: { officeId: true } });
    remembered = await saveMarketerRule({
      officeId: me?.officeId, userId: user.id, province: target.raw.province, toName: saved, toItemId,
      kind: scope === 'pharmacy' ? 'pharmacy_area' : field,
      fromName: shownName(scope === 'pharmacy' ? 'pharmacy' : field, target),
    });
  }
  console.log(`[marketer-edit] user ${user.id} sale ${saleId} ${field}/${scope}: «${shownName(field, target)}» → «${saved}» rows=${pick.length} ids=${pick.slice(0, 50).map(s => s.id).join(',')}`);
  return { ids: pick.map(s => s.id), patch, remembered };
}

/** قوائم الاقتراح للخانات + الأسماء المعتمدة. */
export async function marketerEditOptions(user) {
  const [rows, names, provinces, areas, rules] = await Promise.all([
    loadProvinceRows(user.id),
    matchConditionNames(user, []),
    prisma.province.findMany({ select: { name: true }, orderBy: { name: 'asc' } }),
    prisma.area.findMany({ where: { provinceId: { not: null } }, select: { name: true, province: { select: { name: true } } } }),
    loadMarketerRules(user.id),
  ]);
  const ph = new Map(), wh = new Set(), co = new Set(names.companyList);
  for (const s of rows) {
    const p = shownName('pharmacy', s), w = shownName('warehouse', s), c = shownName('company', s);
    if (p) ph.set(`${s.raw.province}|${p}`, { name: p, province: s.raw.province || '' });
    if (w) wh.add(w);
    if (c) co.add(c);
  }
  const sort = (a) => [...a].sort((x, y) => x.localeCompare(y, 'ar'));
  return {
    items: [...new Set(names.catalog.map(c => c.name))], companies: sort(co), warehouses: sort(wh),
    provinces: provinces.map(p => p.name), pharmacies: [...ph.values()],
    areas: areas.map(a => ({ name: a.name, province: a.province.name })),
    rules: rules.map(r => ({ id: r.id, kind: r.kind, province: r.province, fromName: r.fromName, toName: r.toName })),
  };
}

export async function deleteMarketerRule(user, id) {
  const me = await prisma.user.findUnique({ where: { id: user.id }, select: { officeId: true } });
  if (me?.officeId == null) return { deleted: 0 };
  const { count } = await prisma.marketerNameRule.deleteMany({ where: { id, officeId: me.officeId } });
  return { deleted: count };
}
