// قواعد أرشيف الصيدليات بلا قاعدة بيانات — تُختبر في scripts/test-pharmacy-portal.mjs
import { normalizeItemKey, resolveItemNameSync } from '../../lib/itemResolver.js';

export const CODE_RE = /^\d{6}$/;
const latin = (v) => String(v ?? '').replace(/[٠-٩]/g, d => d.charCodeAt(0) - 0x660).replace(/[۰-۹]/g, d => d.charCodeAt(0) - 0x6f0);

/** رقم مكتوب باليد (عربي أو لاتيني، بفراغات) ← 6 أرقام أو null. */
export function parseCode(v) {
  const d = latin(v).replace(/[\s-]/g, '');
  return CODE_RE.test(d) ? d : null;
}

export const text = (v, max) => {
  const s = String(v ?? '').replace(/\s+/g, ' ').trim();
  return s ? s.slice(0, max) : null;
};
/** رقم غير سالب أو null. */
export const num = (v, max = 1e9) => {
  if (v == null || v === '') return null;
  const n = Number(latin(v).replace(/[,٬]/g, ''));
  return Number.isFinite(n) && n >= 0 && n <= max ? n : null;
};

/** تاريخ مطبوع في الفاتورة؛ null إن كان خارج المعقول (قراءة خاطئة للسنة مثلاً). */
export function invoiceDate(v, now = new Date()) {
  const m = /^(\d{4})-(\d{1,2})-(\d{1,2})/.exec(latin(v).trim());
  if (!m) return null;
  const d = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3], 12)); // ظهراً: لا ينزلق يوماً بفرق التوقيت
  if (d.getUTCMonth() !== +m[2] - 1 || d.getUTCDate() !== +m[3]) return null;
  return d.getTime() > now.getTime() + 2 * 86400_000 || d.getTime() < now.getTime() - 6 * 365 * 86400_000 ? null : d;
}

/** اسم حر ← ايتم الكتالوج وشركته، فقط حين يكون محسوماً. */
export function identifyItem(name, ctx) {
  const r = ctx?.catalog?.length ? resolveItemNameSync(name, ctx) : null;
  const item = r?.canonicalItem ? ctx.catalogById.get(r.canonicalItem.id) ?? null : null;
  return { itemId: item?.id ?? null, itemName: item?.name ?? name, company: item?.company ?? null, itemKey: normalizeItemKey(item?.name ?? name) };
}

/** صفوف extractInvoiceRows ← ترويسة وأسطر الأرشيف. */
export function rowsToInvoice(rows, ctx, now = new Date()) {
  const pick = (k) => rows.map(r => r?.[k]).find(v => v != null && String(v).trim());
  const lines = [];
  for (const r of rows) {
    const rawName = text(r?.item, 200);
    if (!rawName) continue;
    const found = identifyItem(rawName, ctx);
    lines.push({
      rawName, itemName: found.itemName, itemKey: found.itemKey, itemId: found.itemId,
      company: found.company ?? text(r.company, 120),
      quantity: num(r.quantity, 1e6) ?? 0, bonusQty: num(r.bonus, 1e6) ?? 0,
      unitPrice: num(r.unitPrice), total: num(r.totalValue ?? r.total),
    });
  }
  return { warehouse: text(pick('warehouse'), 120), invoiceNumber: text(pick('invoiceNumber'), 40), date: invoiceDate(pick('date'), now), lines };
}

/**
 * هل يرى صاحب هذا الربط هذا السطر؟ اختيار الصيدلاني اليدوي أولاً، وإلا ايتمات المندوب.
 * ايتم محسوم في الكتالوج وليس من ايتماته لا يُخمَّن بالشبه، ومندوب بلا قائمة ايتمات لا يرى شيئاً تلقائياً.
 * @param {{ids:Set<number>, keys:Set<string>, ctx:object}|null} scope
 */
export function lineVisibleTo(line, linkId, scope) {
  if (line.manualLinkId != null) return line.manualLinkId === linkId;
  if (!scope) return false;
  if (scope.keys.has(line.itemKey) || (line.itemId != null && scope.ids.has(line.itemId))) return true;
  if (line.itemId != null) return false;
  const r = resolveItemNameSync(line.itemName, scope.ctx);
  return !!r.canonicalItem || r.suggestions.length > 0;
}

/** حالة البونص المطلوب على سطر: null | due | delivered (أشّره المندوب) | received */
export const bonusState = (l) => (!l.bonusDue ? null : l.bonusReceivedAt ? 'received' : l.bonusDeliveredAt ? 'delivered' : 'due');

/** تجميع أسطر الأرشيف حسب الايتم. */
export function itemTotals(lines) {
  const by = new Map();
  for (const l of lines) {
    let g = by.get(l.itemKey);
    if (!g) by.set(l.itemKey, g = { itemKey: l.itemKey, itemName: l.itemName, company: l.company, quantity: 0, bonusQty: 0, bonusDue: 0, invoiceIds: new Set(), lastDate: null });
    g.company ??= l.company;
    g.quantity += l.quantity; g.bonusQty += l.bonusQty;
    const st = bonusState(l);
    if (st === 'due' || st === 'delivered') g.bonusDue += l.bonusDue;
    g.invoiceIds.add(l.invoiceId);
    if (!g.lastDate || l.date > g.lastDate) g.lastDate = l.date;
  }
  return [...by.values()].map(({ invoiceIds, ...g }) => ({ ...g, invoices: invoiceIds.size }))
    .sort((a, b) => b.quantity - a.quantity || a.itemName.localeCompare(b.itemName));
}

/** حدّ بسيط في الذاكرة: false إن تجاوز المفتاح max خلال المدة. */
export function makeLimiter() {
  const hits = new Map();
  return (key, max, windowMs, now = Date.now()) => {
    const list = (hits.get(key) ?? []).filter(t => now - t < windowMs);
    const ok = list.length < max;
    if (ok) list.push(now);
    hits.set(key, list);
    if (hits.size > 5000) hits.delete(hits.keys().next().value);
    return ok;
  };
}
