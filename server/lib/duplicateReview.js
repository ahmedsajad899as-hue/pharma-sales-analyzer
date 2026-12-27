// ════════════════════════════════════════════════════════════════════════════
// duplicateReview.js — «الطلبيات المكررة»: يجمع أزواج الصفوف المشتبه بها في ملف اللكوديشن
// (transitMatch / selfDup / mercatoMatch من manualDuplicateCheck) إلى طلبية مقابل طلبية،
// وينفّذ قرار المراجِع: مسح المكرر أو إبقاؤه نهائياً (dupKeep.js).
// ════════════════════════════════════════════════════════════════════════════

import prisma from './prisma.js';
import { matchHelpers } from './manualDuplicateCheck.js';
import { refreshCumulativeFile } from './cumulativeFile.js';
import { repCoreName } from './repNameMatch.js';
import { DUP_KINDS, addKeep, removeKeep, isKept } from './dupKeep.js';
import { deleteAndRecord } from './duplicateDeletions.js';
import { botOrderIdOf } from './orderOrigin.js';

const NO_REP = 'بلا مندوب';
const bad = (message, status = 400) => Object.assign(new Error(message), { status });
const parseRaw = (s) => { try { return JSON.parse(s || '{}') || {}; } catch { return {}; } };

/** هوية الطلبية التي ينتمي إليها الصف: رقمها الحقيقي، وإلا الصيدلية + اليوم + المذخر + المصدر. */
function orderKey(r) {
  const inv = matchHelpers.realInvoice(r.invoice);
  const base = `${r.source || ''}|${matchHelpers.pharmKey(r.pharmacy)}`;
  return inv ? `${base}|i:${inv}` : `${base}|${r.date || ''}|${matchHelpers.whKey(r.warehouse)}|${r.invoice || ''}`;
}
const lineView = (r) => ({ id: r.id, item: r.item, company: r.company, quantity: r.quantity, bonus: r.bonus || 0, unitPrice: r.unitPrice || 0, total: r.total || 0 });
/** أسماء المندوبين (الترانزيت قد يُنسب لعدة) مع نوع كل واحد: علمي/مسوق… وnull حين لا حساب معروف. */
const repViews = (rep, kinds) => [...new Set(String(rep || '').split('، ').map(x => x.trim()).filter(Boolean))]
  .map(name => ({ name, kind: name === NO_REP ? 'none' : (kinds?.[name] ?? kinds?.[repCoreName(name)] ?? null) }));
const orderView = (r, deletable, kinds) => ({
  source: r.transit ? 'ترانزيت (ملف المكتب)' : (r.source || 'اللكوديشن'),
  date: r.date || '', invoice: /^BOT-/i.test(r.invoice || '') ? '' : (r.invoice || ''),
  pharmacy: r.pharmacy || '', area: r.area || '', province: r.province || '', warehouse: r.warehouse || '',
  rep: r.rep || '', reps: repViews(r.rep, kinds), deletable, currency: r.currency || null, orderId: botOrderIdOf(r.invoice),
  ...(r.noRepReason ? { noRepReason: r.noRepReason } : {}),
});

/**
 * @param {{sheets: object[], companySheet: object|null}} view  ناتج condition-view (مقيَّد بنطاق المُشاهِد)
 * @returns {{cases: object[], kept: object[]}}
 */
export function buildDuplicateReview({ sheets, companySheet, repKinds }) {
  // الصف قد يتكرّر في عدة شيتات وتحمل إحدى نسخه فقط العلامة.
  const rows = new Map();
  for (const s of [...sheets, ...(companySheet ? [companySheet] : [])]) for (const r of s.rows) {
    const cur = rows.get(r.id);
    if (!cur) { rows.set(r.id, { ...r }); continue; }
    for (const k of ['transitMatch', 'selfDup', 'mercatoMatch']) if (!cur[k] && r[k]) cur[k] = r[k];
  }
  const byOrder = new Map();
  for (const r of rows.values()) {
    const k = orderKey(r);
    if (!byOrder.has(k)) byOrder.set(k, []);
    byOrder.get(k).push(r);
  }

  const pairs = [];
  const seen = new Set();
  for (const r of rows.values()) {
    if (r.transit || r.foreign) continue;
    const t = r.transitMatch;
    if (t?.other) pairs.push({ kind: 'transit', a: r, b: t.other, level: t.level, reasons: t.reasons, keep: t.keep });
    const m = r.mercatoMatch;
    if (m?.line) pairs.push({ kind: 'mercato', a: r, b: m.line, level: m.level, reasons: m.reasons, keep: m.keep });
    const d = r.selfDup;
    if (d?.other) {
      const [a, b] = r.id < d.otherId ? [r, rows.get(d.otherId) ?? d.other] : [rows.get(d.otherId) ?? d.other, r];
      const k = `${a.id}|${b.id}`;
      if (!seen.has(k)) { seen.add(k); pairs.push({ kind: 'self', a, b, level: d.level, reasons: d.reasons, keep: d.keep }); }
    }
  }

  const cases = new Map();
  for (const p of pairs) {
    let { a, b } = p;
    let ka = orderKey(a), kb = orderKey(b);
    // صنفان من الطلبيتين نفسيهما بترتيب معكوس ⇒ بطاقة واحدة.
    if (p.kind === 'self' && ka !== kb && cases.has(`self::${kb}::${ka}`)) { [a, b] = [b, a]; [ka, kb] = [kb, ka]; }
    const key = `${p.kind}::${ka}::${kb}`;
    if (!cases.has(key)) {
      cases.set(key, {
        key, kind: p.kind, level: 'possible', reasons: p.reasons, ka, kb,
        a: orderView(a, !a.foreign && !a.transit, repKinds), b: orderView(b, p.kind === 'self' && !b.foreign, repKinds), lines: [],
      });
    }
    const c = cases.get(key);
    if (p.level === 'duplicate') c.level = 'duplicate';
    c.lines.push({ a: lineView(a), b: lineView(b), level: p.level, reasons: p.reasons, keep: p.keep });
  }

  const out = [...cases.values()].map(({ ka, kb, ...c }) => {
    const matched = new Set(c.lines.flatMap(l => [l.a.id, l.b.id]));
    const rest = (k) => (byOrder.get(k) || []).filter(r => !matched.has(r.id)).slice(0, 40).map(lineView);
    // صفوف ميركاتو ليست في الشيتات أصلاً — المعروض منها الأصناف المطابقة فقط.
    return { ...c, aRest: rest(ka), bRest: c.kind === 'mercato' || ka === kb ? [] : rest(kb), total: c.lines.reduce((s, l) => s + l.a.total, 0) };
  }).sort((x, y) => (y.level === 'duplicate') - (x.level === 'duplicate') || String(y.a.date).localeCompare(String(x.a.date)));

  const kept = [];
  for (const r of rows.values()) {
    if (r.foreign || r.transit) continue;
    for (const e of r.dupKeep || []) {
      kept.push({ saleId: r.id, kind: e.kind, otherId: e.id, at: e.at || '', by: e.by || '', shared: e.mode === 'shared', date: r.date, pharmacy: r.pharmacy, item: r.item, quantity: r.quantity, source: r.source });
    }
  }
  kept.sort((a, b) => String(b.at).localeCompare(String(a.at)));
  return { cases: out, kept };
}

/**
 * نسخة العرض المحفوظة قد تسبق آخر قرار: يُسقط منها ما مُسح أو حُسم منذ حسابها، بقراءة صفوفها
 * وحدها (بضع مئات بالمعرّف) بدل إعادة حساب ملف اللكوديشن كاملاً. نقيّة — alive: معرّف ← dupKeep.
 */
export function pruneReview(review, alive) {
  const settled = (l) => isKept(alive.get(l.keep?.saleId), l.keep?.kind, l.keep?.otherId, l.keep?.sig)
    || (l.keep?.kind === 'self' && isKept(alive.get(l.keep.otherId), 'self', l.keep.saleId));
  // ما حُسم بالإبقاء بعد حساب النسخة يدخل «المحسومة» فوراً.
  const known = new Set(review.kept.map(k => `${k.saleId}|${k.kind}|${k.otherId}`));
  const added = [];
  for (const c of review.cases) for (const l of c.lines) for (const [side, other] of [['a', 'b'], ['b', 'a']]) {
    const row = l[side];
    for (const e of alive.get(row.id) || []) {
      if (e?.kind !== c.kind || !isKept([e], c.kind, l[other].id, l.keep?.sig)) continue;
      const k = `${row.id}|${e.kind}|${e.id}`;
      if (known.has(k)) continue;
      known.add(k);
      added.push({ saleId: row.id, kind: e.kind, otherId: e.id, at: e.at || '', by: e.by || '', shared: e.mode === 'shared', date: c[side].date, pharmacy: c[side].pharmacy, item: row.item, quantity: row.quantity, source: c[side].source });
    }
  }
  return {
    ...review,
    cases: review.cases
      .map(c => ({ ...c, lines: c.lines.filter(l => alive.has(l.a.id) && alive.has(l.b.id) && !settled(l)),
        aRest: c.aRest.filter(l => alive.has(l.id)), bRest: c.bRest.filter(l => alive.has(l.id)) }))
      .filter(c => c.lines.length),
    kept: [...added, ...review.kept.filter(k => (alive.get(k.saleId) || []).some(e => e?.kind === k.kind && e.id === k.otherId))]
      .sort((a, b) => String(b.at).localeCompare(String(a.at))),
  };
}
export async function refreshReview(review) {
  const ids = [...new Set([
    ...review.cases.flatMap(c => [...c.lines.flatMap(l => [l.a.id, l.b.id]), ...c.aRest.map(l => l.id), ...c.bRest.map(l => l.id)]),
    ...review.kept.map(k => k.saleId),
  ])];
  if (!ids.length) return review;
  const rows = await prisma.sale.findMany({ where: { id: { in: ids }, isHidden: false }, select: { id: true, rawData: true } });
  return pruneReview(review, new Map(rows.map(r => [r.id, r.rawData?.includes('"dupKeep"') ? parseRaw(r.rawData).dupKeep : null])));
}

/** يتحقق من صيغة الأزواج ومن أن كل صفوف اللكوديشن تخصّ هذا الملف. */
async function loadPairs(fileId, pairs) {
  if (!Array.isArray(pairs) || !pairs.length || pairs.length > 500) throw bad('لا توجد طلبيات محددة');
  const clean = pairs.map(p => ({ saleId: Number(p?.saleId), otherId: Number(p?.otherId), kind: String(p?.kind || ''), sig: String(p?.sig || '').slice(0, 300) }));
  if (clean.some(p => !Number.isInteger(p.saleId) || !Number.isInteger(p.otherId) || !DUP_KINDS.includes(p.kind))) throw bad('بيانات غير صالحة');
  const ids = [...new Set(clean.map(p => p.saleId))];
  const sales = await prisma.sale.findMany({ where: { id: { in: ids }, uploadedFileId: fileId } });
  return { clean, ids, sales: new Map(sales.map(s => [s.id, s])) };
}

/**
 * مسح صفوف مكررة. كل صف يُمسح مقابل نظيره (otherId): إن كان النظير قد مُسح أصلاً (مراجِع آخر)
 * أو سيُمسح الآن أيضاً يُرفض الطلب — كي لا تضيع الطلبيتان معاً.
 */
export async function deleteDuplicateRows({ fileId, pairs, user }) {
  const { clean, ids, sales } = await loadPairs(fileId, pairs);
  const del = new Set(ids);
  if (clean.some(p => del.has(p.otherId))) throw bad('لا يمكن مسح الطلبيتين معاً — اختر واحدة');
  const others = [...new Set(clean.map(p => p.otherId))];
  // المخفي (رفعة موقوفة) غير محسوب، فلا يصلح بديلاً عن الممسوح.
  const alive = await prisma.sale.count({ where: { id: { in: others }, isHidden: false } });
  if (alive < others.length) throw bad('الطلبية المقابلة مُسحت مسبقاً، فلم يُمسح شيء. حدّث القائمة وراجعها من جديد.', 409);
  // كل طلبية باقية تبرّر مسح صف واحد: صفان مقابل النظير نفسه ⇒ يُمسح أحدهما وتعود البقية للمراجعة.
  const used = new Set();
  const one = clean.filter(p => sales.has(p.saleId) && !used.has(p.otherId) && used.add(p.otherId));
  const found = [...new Set(one.map(p => p.saleId))].map(id => sales.get(id));
  let rows = [];
  if (found.length) {
    // نسخة في سجل الخادم للاسترجاع عند الخطأ.
    console.log(`[dup-review] delete file=${fileId} user=${user?.id}:`, JSON.stringify(found));
    rows = await deleteAndRecord({ fileId, pairs: one, user });
    await refreshCumulativeFile(fileId);
  }
  return { deleted: rows.length, rows };
}

/** keep=true يحفظ «ليست مكررة» (أو shared: «مكررة — احسبها للمندوبين»)، وfalse يتراجع عنه. */
export async function setDuplicateKeep({ fileId, pairs, user, keep = true, shared = false }) {
  const { clean, ids, sales } = await loadPairs(fileId, pairs);
  if (sales.size < ids.length) throw bad('إحدى الطلبيات لم تعد موجودة. حدّث القائمة.', 409);
  const by = user?.displayName || user?.username || '';
  const at = new Date().toISOString();
  await prisma.$transaction(ids.map(id => {
    const sale = sales.get(id);
    const raw = parseRaw(sale.rawData);
    for (const p of clean) {
      if (p.saleId !== id) continue;
      raw.dupKeep = keep ? addKeep(raw.dupKeep, { kind: p.kind, id: p.otherId, sig: p.sig, at, by, ...(shared ? { mode: 'shared' } : {}) }) : removeKeep(raw.dupKeep, p.kind, p.otherId);
    }
    if (!raw.dupKeep?.length) delete raw.dupKeep;
    return prisma.sale.update({ where: { id }, data: { rawData: JSON.stringify(raw) } });
  }));
  return { saved: clean.length };
}
