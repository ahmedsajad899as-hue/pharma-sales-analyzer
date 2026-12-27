// ════════════════════════════════════════════════════════════════════════════
// duplicateDeletions.js — سجل ما مُسح من «الطلبيات المكررة» واسترجاعه (طلب 2026-12-27:
// «المحسومة» كانت تعرض الإبقاء وحده، والممسوح لا يُعرف ولا يعود).
// ════════════════════════════════════════════════════════════════════════════

import fs from 'fs';
import os from 'os';
import path from 'path';
import readline from 'readline';
import prisma from './prisma.js';
import { refreshCumulativeFile } from './cumulativeFile.js';
import { UNDATED_CUTOFF } from './salesMonths.js';

const bad = (message, status = 400) => Object.assign(new Error(message), { status });
const parse = (s) => { try { return JSON.parse(s || '{}') || {}; } catch { return {}; } };
const NAMES = { item: { select: { name: true } }, customer: { select: { name: true } }, representative: { select: { name: true } } };
const dayText = (d) => (d && new Date(d) >= UNDATED_CUTOFF ? new Date(d).toISOString().slice(0, 10) : '');

/** تفاصيل العرض لصف بيع (مع أسماء علاقاته). */
const describe = (s) => {
  const raw = parse(s.rawData);
  const invoice = String(raw.invoiceNumber ?? '').trim();
  return {
    pharmacy: String(raw.pharmacy || s.customer?.name || '').trim(), item: s.item?.name ?? '',
    rep: String(raw.scientificRep || s.representative?.name || '').trim(), warehouse: String(raw.warehouse ?? '').trim(),
    invoice: /^BOT-/i.test(invoice) ? '' : invoice, date: dayText(s.saleDate), quantity: Number(s.quantity) || 0,
  };
};

export function deletionView(d) {
  const info = parse(d.info);
  return {
    id: d.id, saleId: d.saleId, kind: d.kind, otherId: d.otherId, at: d.deletedAt ? new Date(d.deletedAt).toISOString() : '', by: d.deletedBy,
    date: info.date || '', pharmacy: info.pharmacy || '', item: info.item || '', quantity: info.quantity || 0, rep: info.rep || '',
    other: info.other ?? null,
  };
}

/** يمسح الصفوف ويحفظ نسخها في معاملة واحدة. pairs: [{saleId, otherId, kind}] صف واحد لكل زوج. */
export async function deleteAndRecord({ fileId, pairs, user }) {
  const rows = await prisma.sale.findMany({ where: { id: { in: [...new Set(pairs.flatMap(p => [p.saleId, p.otherId]))] } }, include: NAMES });
  const byId = new Map(rows.map(r => [r.id, r]));
  const at = new Date();
  const ops = [], ids = [];
  for (const p of pairs) {
    const full = byId.get(p.saleId);
    if (!full || full.uploadedFileId !== fileId || ids.includes(p.saleId)) continue;
    const { item, customer, representative, ...sale } = full;
    const other = byId.get(p.otherId);
    const data = {
      fileId, kind: p.kind, otherId: p.otherId, saleDate: sale.saleDate, snapshot: JSON.stringify(sale),
      info: JSON.stringify({ ...describe(full), other: other ? describe(other) : null }),
      deletedBy: user?.displayName || user?.username || '', deletedAt: at, restoredAt: null,
    };
    ids.push(p.saleId);
    ops.push(prisma.duplicateDeletion.upsert({ where: { saleId: p.saleId }, create: { saleId: p.saleId, ...data }, update: data }));
  }
  if (!ids.length) return [];
  await prisma.$transaction([...ops, prisma.sale.deleteMany({ where: { id: { in: ids }, uploadedFileId: fileId } })]);
  const saved = await prisma.duplicateDeletion.findMany({ where: { saleId: { in: ids } } });
  return saved.map(deletionView);
}

/** الممسوح (غير المسترجع) من ملف في شهر YYYY-MM أو all. */
export async function listDeletions(fileId, month = 'all') {
  const m = /^(\d{4})-(\d{2})$/.exec(month || '');
  const range = m ? { saleDate: { gte: new Date(Date.UTC(+m[1], +m[2] - 1, 1)), lt: new Date(Date.UTC(+m[1], +m[2], 1)) } } : {};
  const rows = await prisma.duplicateDeletion.findMany({ where: { fileId, restoredAt: null, ...range }, orderBy: { id: 'desc' }, take: 2000 });
  return rows.map(deletionView);
}

/** يُلحق بكل بطاقة ما مُسح سابقاً مقابل طلبيتها الباقية: مقابل واحد لا يبرّر مسح طلبيتين مختلفتين. */
export async function attachPriorDeletions(cases) {
  const ids = [...new Set(cases.flatMap(c => c.lines.flatMap(l => [l.a.id, l.b.id])))];
  if (!ids.length) return cases;
  const prior = await prisma.duplicateDeletion.findMany({ where: { otherId: { in: ids }, restoredAt: null } });
  if (!prior.length) return cases;
  const by = new Map();
  for (const p of prior) { if (!by.has(p.otherId)) by.set(p.otherId, []); by.get(p.otherId).push(deletionView(p)); }
  const of = (c, side) => c.lines.flatMap(l => by.get(l[side].id) || []);
  return cases.map(c => ({ ...c, aPrior: of(c, 'a'), bPrior: of(c, 'b') }));
}

/** يعيد الصف كما كان بمعرّفه وبياناته. */
export async function restoreDeletion({ fileId, id }) {
  const d = await prisma.duplicateDeletion.findFirst({ where: { id: Number(id) || 0, fileId, restoredAt: null } });
  if (!d) throw bad('هذه الطلبية استُرجعت مسبقاً أو غير موجودة. حدّث القائمة.', 409);
  const sale = parse(d.snapshot);
  // الزبون قد يُدمج بعد المسح — اسمه محفوظ في rawData.
  if (sale.customerId != null && !(await prisma.customer.count({ where: { id: sale.customerId } }))) sale.customerId = null;
  try {
    await prisma.$transaction([
      prisma.sale.create({ data: sale }),
      prisma.duplicateDeletion.update({ where: { id: d.id }, data: { restoredAt: new Date() } }),
    ]);
  } catch (e) {
    if (e?.code === 'P2002') throw bad('الطلبية موجودة أصلاً في الملف (أُعيد رفعها بعد المسح).', 409);
    if (e?.code === 'P2003') throw bad('تعذّر الاسترجاع: المندوب أو المنطقة أو الايتم حُذف أو دُمج بعد المسح.', 409);
    throw e;
  }
  await refreshCumulativeFile(fileId);
  return { restored: d.saleId };
}

/** سطر «[dup-review] delete» من سجل الخادم ← صفوفه. */
export function parseDeleteLogLine(line) {
  const m = /\[dup-review\] delete file=(\d+) user=(\d+): (\[.*\])\s*$/.exec(line);
  if (!m) return null;
  try { return { fileId: +m[1], userId: +m[2], sales: JSON.parse(m[3]) }; } catch { return null; }
}

/** مرة واحدة: ما مُسح قبل وجود هذا الجدول محفوظ في سجل PM2 فقط، فيُنقل منه. لا يعيد أي صف للمبيعات. */
export async function importDeletionsFromLog(file = path.join(os.homedir(), '.pm2', 'logs', 'pharma-sales-out.log')) {
  if (!fs.existsSync(file) || await prisma.duplicateDeletion.count({ where: { kind: '' } })) return 0;
  const found = new Map();
  for await (const line of readline.createInterface({ input: fs.createReadStream(file, 'utf8'), crlfDelay: Infinity })) {
    if (!line.includes('[dup-review] delete')) continue;
    const p = parseDeleteLogLine(line);
    for (const s of p?.sales ?? []) found.set(s.id, { ...p, sale: s });
  }
  if (!found.size) return 0;
  const ids = [...found.keys()];
  const alive = new Set((await prisma.sale.findMany({ where: { id: { in: ids } }, select: { id: true } })).map(s => s.id));
  const list = [...found.values()].filter(x => !alive.has(x.sale.id));
  const pick = (k) => [...new Set(list.map(x => x.sale[k]).filter(v => v != null))];
  const names = async (model, k) => new Map((await prisma[model].findMany({ where: { id: { in: pick(k) } }, select: { id: true, name: true } })).map(r => [r.id, r]));
  const [items, customers, reps, users] = await Promise.all([
    names('item', 'itemId'), names('customer', 'customerId'), names('medicalRepresentative', 'representativeId'),
    prisma.user.findMany({ where: { id: { in: [...new Set(list.map(x => x.userId))] } }, select: { id: true, displayName: true, username: true } }),
  ]);
  const userName = new Map(users.map(u => [u.id, u.displayName || u.username]));
  const { count } = await prisma.duplicateDeletion.createMany({
    skipDuplicates: true,
    data: list.map(({ sale, fileId, userId }) => ({
      saleId: sale.id, fileId, saleDate: new Date(sale.saleDate), snapshot: JSON.stringify(sale), deletedBy: userName.get(userId) || '',
      info: JSON.stringify(describe({ ...sale, item: items.get(sale.itemId), customer: customers.get(sale.customerId), representative: reps.get(sale.representativeId) })),
    })),
  });
  return count;
}
