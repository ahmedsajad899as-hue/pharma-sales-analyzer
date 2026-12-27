// ════════════════════════════════════════════════════════════════════════════
// province-check.js — «محافظة مختلفة»: طلبيات كروبات محفوظة في ملف اللكوديشن على محافظة أو
// مندوب من غير محافظة كروبها (طلب 2026-12-27: طلبية ميسان قُرئت «حي ميسان» فنُسبت لمندوبة النجف).
//
// طلبية البوت تُحذف بعد حفظها، فالكروب يُعرف من سجل القراءات (InvoiceReadLog.routedTo) عبر
// رقم الصف التركيبي BOT-<رقم الطلبية>. عرض فقط: لا شيء يتغيّر بلا ضغطة المراجِع.
// ════════════════════════════════════════════════════════════════════════════

import prisma from '../../lib/prisma.js';
import { groupProvince, loadPlaces } from './canonical-header.js';
import { BAGHDAD } from './group-province.js';
import { loadOfficeReps, fillRepFromSenderName, repNameKey } from './group-context.js';
import { attachScientificRepGuess } from './orders.service.js';
import { updateConditionRow } from '../sales/sales.service.js';
import { provinceCenter } from '../../lib/areaActions.js';

const bad = (message, status = 400) => Object.assign(new Error(message), { status });
const parse = (s) => { try { return JSON.parse(s || '{}') || {}; } catch { return {}; } };
const NO_AREA = 'غير محدد';
const titleKey = (s) => String(s ?? '').replace(/\s+/g, ' ').trim();

/** رقم طلبية البوت من رقم الفاتورة التركيبي (BOT-2127)، أو null (فاتورة حقيقية أو BOT-VB…). */
export const botOrderId = (invoice) => { const m = /^BOT-(\d+)$/i.exec(String(invoice ?? '').trim()); return m ? Number(m[1]) : null; };

/**
 * نقيّ: ما المختلف بين الصف المحفوظ ومحافظة كروبه؟ مجهول (بلا منطقة، مندوب غير معروف أو بلا
 * محافظات) ليس اختلافاً. @returns {{area:boolean, rep:boolean}|null}
 */
export function provinceMismatch({ groupProvinceId, areaProvinceId = null, repProvinces = null }) {
  const area = areaProvinceId != null && areaProvinceId !== groupProvinceId;
  const rep = Boolean(repProvinces?.size) && !repProvinces.has(groupProvinceId);
  return area || rep ? { area, rep } : null;
}

/** عنوان كروب ← محافظته: المعيَّنة في «رقم الكروبات»، وإلا من الاسم. كروبان بالاسم نفسه ومحافظتين ⇒ null. */
export function titleProvinceResolver(links, places) {
  const byTitle = new Map();
  for (const l of links) {
    const k = titleKey(l.name);
    if (!k) continue;
    if (!byTitle.has(k)) byTitle.set(k, new Set());
    byTitle.get(k).add(l.provinceId ?? groupProvince(k, places)?.id ?? null);
  }
  return (title) => {
    const k = titleKey(title);
    const set = byTitle.get(k);
    if (set) return set.size === 1 ? places.byId.get([...set][0]) ?? null : null;
    return k ? groupProvince(k, places) : null;
  };
}

const monthRange = (month) => {
  const m = /^(\d{4})-(\d{2})$/.exec(month || '');
  return m ? { saleDate: { gte: new Date(Date.UTC(+m[1], +m[2] - 1, 1)), lt: new Date(Date.UTC(+m[1], +m[2], 1)) } } : {};
};

async function fileOwner(fileId) {
  const f = await prisma.uploadedFile.findUnique({ where: { id: fileId }, select: { user: { select: { id: true, officeId: true } } } });
  if (!f?.user) throw bad('الملف غير موجود', 404);
  return f.user;
}

/** المنطقة التي تُحفظ عليها طلبيات المحافظة: باسمها داخلها، وإلا مركزها. */
async function provinceArea(provinceId) {
  const p = await prisma.province.findUnique({ where: { id: provinceId } });
  return await prisma.area.findFirst({ where: { provinceId, name: p.name }, orderBy: { id: 'asc' }, select: { id: true, name: true } }) ?? await provinceCenter(p);
}

/** صفوف طلبيات الكروبات في الملف مع محافظة كل كروب. */
async function loadGroupRows(fileId, where) {
  const sales = (await prisma.sale.findMany({
    where: { uploadedFileId: fileId, isHidden: false, recordType: 'sale', rawData: { contains: 'BOT-' }, ...where },
    select: {
      id: true, quantity: true, saleDate: true, rawData: true, itemId: true,
      item: { select: { name: true, scientificCompanyId: true } }, customer: { select: { name: true } },
      representative: { select: { name: true } }, area: { select: { name: true, provinceId: true } },
    },
  })).map(s => ({ s, raw: parse(s.rawData) })).map(x => ({ ...x, orderId: botOrderId(x.raw.invoiceNumber) })).filter(x => x.orderId);
  if (!sales.length) return { rows: [], unknown: 0 };
  const from = new Date(Math.min(...sales.map(x => +x.s.saleDate)) - 60 * 86400_000);
  const [logs, links, places] = await Promise.all([
    prisma.invoiceReadLog.findMany({
      where: { chatTitle: { not: null }, source: { not: 'telegram' }, createdAt: { gte: from } }, orderBy: { id: 'asc' },
      select: { chatTitle: true, senderName: true, sourceText: true, routedTo: true },
    }),
    prisma.waGroupLink.findMany({ select: { name: true, provinceId: true } }),
    loadPlaces(),
  ]);
  const byOrder = new Map();
  for (const l of logs) for (const r of Array.isArray(l.routedTo) ? l.routedTo : []) if (r?.orderId) byOrder.set(r.orderId, l);
  const provinceOf = titleProvinceResolver(links, places);
  const rows = [], unknown = new Set();
  for (const x of sales) {
    const log = byOrder.get(x.orderId);
    const province = log ? provinceOf(log.chatTitle) : null;
    if (!province) { unknown.add(x.orderId); continue; }
    rows.push({ ...x, log, province });
  }
  return { rows, places, unknown: unknown.size };
}

/** الطلبيات المختلفة في شهر، مجموعة بالطلبية، مع المندوب المقترح من محافظة الكروب. */
export async function listProvinceMismatches(fileId, month = 'all') {
  const { rows, places, unknown } = await loadGroupRows(fileId, monthRange(month));
  const checked = new Set(rows.map(r => r.orderId)).size;
  if (!rows.length) return { orders: [], checked, unknown };
  const owner = await fileOwner(fileId);
  const reps = new Map(); // اسم ← محافظات (اسم لأكثر من حساب ⇒ اتحادها، فلا اتهام خاطئ)
  for (const c of await loadOfficeReps(owner)) for (const n of new Set([c.name, ...(c.aliases || [])].map(repNameKey))) {
    if (!reps.has(n)) reps.set(n, new Set());
    c.provinces.forEach(p => reps.get(n).add(p));
  }
  const repOf = (x) => String(x.raw.scientificRep || x.s.representative?.name || '').trim();
  const wrong = [];
  for (const x of rows) {
    // كروب بغداد قد تُكتب فيه محافظة أخرى عمداً، والمؤكَّد «صحيحة» لا يعود.
    if (x.province.name === BAGHDAD || x.raw.provinceOk === x.province.id) continue;
    const diff = provinceMismatch({
      groupProvinceId: x.province.id, areaProvinceId: x.s.area?.name === NO_AREA ? null : x.s.area?.provinceId ?? null,
      repProvinces: reps.get(repNameKey(repOf(x))),
    });
    if (diff) wrong.push({ ...x, diff });
  }
  // المقترح: مندوبو محافظة الكروب بقواعد المراجعة نفسها (صاحب الايتم ثم اسم المرسل).
  const guess = new Map(wrong.map(x => [x, {
    item: x.s.item?.name ?? '', _itemId: x.s.itemId, _scientificCompanyId: x.s.item?.scientificCompanyId ?? null,
    area: x.province.name, scientificRep: null, invoiceNumber: `BOT-${x.orderId}`, pharmacy: x.raw.pharmacy ?? null,
  }]));
  for (const pid of new Set(wrong.map(x => x.province.id))) {
    const list = wrong.filter(x => x.province.id === pid);
    await attachScientificRepGuess(list.map(x => guess.get(x)), owner, { province: list[0].province });
    for (const id of new Set(list.map(x => x.orderId))) {
      const mine = list.filter(x => x.orderId === id);
      await fillRepFromSenderName(mine.map(x => guess.get(x)), { user: owner, senderName: mine[0].log.senderName, chatTitle: mine[0].log.chatTitle, province: mine[0].province });
    }
  }
  const orders = new Map();
  for (const x of wrong) {
    if (!orders.has(x.orderId)) orders.set(x.orderId, {
      orderId: x.orderId, group: x.log.chatTitle, sender: x.log.senderName || '', text: String(x.log.sourceText || '').slice(0, 600),
      province: x.province.name, date: new Date(x.s.saleDate).toISOString().slice(0, 10), pharmacy: String(x.raw.pharmacy || x.s.customer?.name || ''), lines: [],
    });
    const g = guess.get(x);
    const options = (Array.isArray(g._repOptions) ? g._repOptions : []).map(o => o.name);
    orders.get(x.orderId).lines.push({
      saleId: x.s.id, item: x.s.item?.name ?? '', quantity: x.s.quantity, area: x.s.area?.name ?? '',
      areaProvince: places.byId.get(x.s.area?.provinceId)?.name ?? '', rep: repOf(x), areaWrong: x.diff.area, repWrong: x.diff.rep,
      suggestedRep: g.scientificRep || '', repOptions: options,
    });
  }
  return { orders: [...orders.values()].sort((a, b) => b.date.localeCompare(a.date) || b.orderId - a.orderId), checked, unknown };
}

/**
 * action='fix': ينقل صفوف الطلبية لمحافظة كروبها وللمندوب المختار. action='ok': صحيحة كما هي فلا تعود.
 * محافظة الكروب تُحسب هنا من جديد ولا تُؤخذ من المتصفح.
 */
export async function resolveProvinceMismatch({ fileId, user, action, lines }) {
  if (!['fix', 'ok'].includes(action)) throw bad('إجراء غير معروف');
  if (!Array.isArray(lines) || !lines.length || lines.length > 200) throw bad('لا توجد أصناف محددة');
  const want = new Map(lines.map(l => [Number(l?.saleId), String(l?.rep ?? '').trim()]));
  if ([...want.keys()].some(id => !Number.isInteger(id))) throw bad('بيانات غير صالحة');
  if (action === 'fix' && [...want.values()].some(r => !r)) throw bad('اختر المندوب لكل ايتم');
  const { rows } = await loadGroupRows(fileId, { id: { in: [...want.keys()] } });
  if (rows.length < want.size) throw bad('إحدى الطلبيات لم تعد موجودة أو تغيّر كروبها. حدّث القائمة.', 409);
  const areas = new Map();
  for (const x of rows) {
    if (action === 'ok') {
      await prisma.sale.update({ where: { id: x.s.id }, data: { rawData: JSON.stringify({ ...x.raw, provinceOk: x.province.id }) } });
      continue;
    }
    if (!areas.has(x.province.id)) areas.set(x.province.id, await provinceArea(x.province.id));
    const area = areas.get(x.province.id);
    if (!area) throw bad(`لا توجد منطقة باسم محافظة ${x.province.name}. أضفها من صفحة المناطق أولاً.`, 409);
    // القيم السابقة في سجل الخادم للرجوع إليها.
    console.log(`[province-check] fix sale=${x.s.id} user=${user?.id} area="${x.s.area?.name}"→"${area.name}"#${area.id} rep="${x.raw.scientificRep || x.s.representative?.name || ''}"→"${want.get(x.s.id)}"`);
    await updateConditionRow({ fileId, saleId: x.s.id, user, fields: { rep: want.get(x.s.id) }, area });
  }
  return { done: rows.length };
}
