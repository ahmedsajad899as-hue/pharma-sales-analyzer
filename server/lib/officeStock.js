// ════════════════════════════════════════════════════════════════════════════
// officeStock.js — «ستوك المكتب»: قراءة ملف جرد مخزن المكتب + حساب الرصيد الحالي.
//
// الملف (تصدير سستم المكتب): صف لكل وجبة —
//   رقم المادة (= كود الشركة «ALBALSAMIRAQIN/A») | المادة | Price1 ID | Price2 ID |
//   BatchNo | الكمية | تاريخ الانتهاء (رقم تسلسلي إكسل)
// الفخّ: «رقم المادة» يحوي كلمة «المادة» لكنه كود الشركة لا اسم الدواء.
//
// الرصيد الحالي = كمية الجرد − (مبيع + بونص/فري + تعويض) + إرجاع، من صفوف ملفات
// مبيع المكتب منذ movementFrom. كل كمية خرجت من المخزن تُطرح أياً كان نوعها.
// دوالّ نقية هنا (بلا Prisma) — الاختبار: npm run test:office-stock
// ════════════════════════════════════════════════════════════════════════════

import XLSX from 'xlsx';
import { normalizeItemKey } from './itemResolver.js';
import { extractCompanyFromCode } from './companyResolver.js';

const norm = (s) => String(s ?? '')
  .toLowerCase()
  .replace(/[إأآٱ]/g, 'ا').replace(/ة/g, 'ه').replace(/ى/g, 'ي')
  .replace(/[ً-ْـ]/g, '')
  .replace(/[_\-.:/\\]+/g, ' ')
  .replace(/\s+/g, ' ').trim();

// ── أعمدة الملف ────────────────────────────────────────────────────────────
const COL_TESTS = {
  company: (h) => /رقم الماده|كود الماده|شركه|company|item code|^code$|manufacturer|المصنع/.test(h),
  item:    (h) => !/رقم|كود|code|تاريخ/.test(h) && /(^|\s)(اسم )?الماده$|^ماده$|اسم الدواء|^الدواء$|^item$|item name|product|الصنف|اسم الايتم|الايتم|description/.test(h),
  price1:  (h) => /price ?1|^السعر$|سعر المكتب|^price$|سعر البيع/.test(h),
  price2:  (h) => /price ?2|سعر 2|السعر 2/.test(h),
  batch:   (h) => /batch|الوجبه|رقم الوجبه|وجبه|lot|الدفعه|تشغيله/.test(h),
  qty:     (h) => !/بونص|bonus|سعر|price/.test(h) && /الكميه|^كميه$|qty|quantity|^العدد$|الرصيد|stock|balance|المتوفر/.test(h),
  expiry:  (h) => /انتهاء|الانتهاء|صلاحيه|expir|^exp|exp date/.test(h),
};

/** يختار صف الرؤوس (أول 15 صفاً) ويطابق الأعمدة. */
export function detectColumns(rows) {
  let best = null;
  for (let r = 0; r < Math.min(rows.length, 15); r++) {
    const heads = (rows[r] || []).map(norm);
    const map = {};
    for (const [field, test] of Object.entries(COL_TESTS)) {
      const idx = heads.findIndex((h, i) => h && test(h) && !Object.values(map).includes(i));
      if (idx >= 0) map[field] = idx;
    }
    const score = Object.keys(map).length;
    if (map.item != null && map.qty != null && (!best || score > best.score)) best = { row: r, map, score };
  }
  return best;
}

/** تاريخ من خلية إكسل: رقم تسلسلي / Date / نص d-m-yyyy أو yyyy-m-d. */
export function parseCellDate(v) {
  if (v == null || v === '') return null;
  if (v instanceof Date) return isNaN(v) ? null : new Date(Date.UTC(v.getFullYear(), v.getMonth(), v.getDate()));
  if (typeof v === 'number') {
    if (v < 20000 || v > 80000) return null;
    return new Date(Date.UTC(1899, 11, 30) + Math.round(v) * 86400000);
  }
  const s = String(v).trim();
  let m = s.match(/^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})/);
  if (m) return new Date(Date.UTC(+m[1], +m[2] - 1, +m[3]));
  m = s.match(/^(\d{1,2})[-/.](\d{1,2})[-/.](\d{2,4})/);
  if (m) { const y = +m[3] < 100 ? 2000 + +m[3] : +m[3]; return new Date(Date.UTC(y, +m[2] - 1, +m[1])); }
  m = s.match(/^(\d{1,2})[-/.](\d{4})$/); // 09/2027 = آخر الشهر
  if (m) return new Date(Date.UTC(+m[2], +m[1], 0));
  return null;
}

/** تاريخ الجرد من اسم الملف: «STOCK 2-12-2026 …» → 2026-12-02 (يوم-شهر-سنة). */
export function dateFromFileName(name) {
  const m = String(name || '').match(/(\d{1,2})[-_. ](\d{1,2})[-_. ](\d{4})/);
  if (!m) return null;
  const d = +m[1], mo = +m[2], y = +m[3];
  if (mo < 1 || mo > 12 || d < 1 || d > 31) return null;
  return new Date(Date.UTC(y, mo - 1, d));
}

const num = (v) => {
  if (typeof v === 'number') return v;
  const n = parseFloat(String(v ?? '').replace(/[,،\s]/g, ''));
  return Number.isFinite(n) ? n : null;
};

/** اسم عرض للشركة من كودها («ALBALSAMIRAQIN/A» → «ALBALSAM»). */
export function companyLabel(code) {
  // «OselTurkeySA» بجانب «OselTurkeyN/A» في الملف نفسه — لاحقة SA بدل N/A
  const c = String(code || '').trim().replace(/(turkey|iraq|italy|jordan|eygpt|egypt|india|spanish|spain|greece|cyprus|canadian|canada)\s*SA$/i, '$1N/A');
  return extractCompanyFromCode(c) || c || 'بلا شركة';
}

/**
 * يقرأ ملف ستوك المكتب (كل الشيتات) إلى أسطر وجبات.
 * @returns {{ lines: object[], skipped: number, columns: Record<string,string>, sheetCount: number }}
 */
export function parseOfficeStockBuffer(buffer) {
  const wb = XLSX.read(buffer, { type: 'buffer', cellDates: false });
  const lines = [];
  let skipped = 0;
  let columns = null;
  for (const sn of wb.SheetNames) {
    const rows = XLSX.utils.sheet_to_json(wb.Sheets[sn], { header: 1, defval: '', raw: true });
    const det = detectColumns(rows);
    if (!det) continue;
    const { map } = det;
    if (!columns) columns = Object.fromEntries(Object.entries(map).map(([k, i]) => [k, String(rows[det.row][i])]));
    let lastCompany = '';
    for (let r = det.row + 1; r < rows.length; r++) {
      const row = rows[r] || [];
      const itemName = String(row[map.item] ?? '').replace(/\s+/g, ' ').trim();
      const qty = num(row[map.qty]);
      if (!itemName) { if (row.some((c) => String(c).trim())) skipped++; continue; }
      // سطر مجموع («المجموع»/«Total») بلا وجبة ولا انتهاء
      if (/^(المجموع|الاجمالي|الإجمالي|total|grand total)/i.test(itemName)) { skipped++; continue; }
      if (qty == null) { skipped++; continue; }
      let companyCode = map.company != null ? String(row[map.company] ?? '').trim() : '';
      if (!companyCode) companyCode = lastCompany; else lastCompany = companyCode;
      const batchRaw = map.batch != null ? row[map.batch] : '';
      lines.push({
        companyCode,
        itemName,
        itemKey: normalizeItemKey(itemName),
        price1: map.price1 != null ? num(row[map.price1]) : null,
        price2: map.price2 != null ? num(row[map.price2]) : null,
        batchNo: batchRaw === '' || batchRaw == null ? null : String(batchRaw).trim(),
        quantity: Math.round(qty),
        expiryDate: map.expiry != null ? parseCellDate(row[map.expiry]) : null,
      });
    }
  }
  return { lines, skipped, columns: columns || {}, sheetCount: wb.SheetNames.length };
}

// ── أعمدة كمية إضافية داخل rawData (بونص/مجاني/تعويض) ─────────────────────
// Sale.quantity = عمود الكمية وحده. ملف مكتب يحمل البونص في عمود مستقل
// («كمية البونص»، «مجاني»…) يُضاف ذلك العمود فوقها: كل قطعة خرجت تُطرح.
const EXTRA_QTY_RX = /بونص|مجاني|هديه|فري|free|bonus|تعويض|compens/;
const NOT_QTY_RX = /سعر|قيمه|مبلغ|value|price|amount|نسبه|%|نوع|type|تاريخ|date|ملاحظ|note|رقم|no\b/;

export function detectExtraQtyKeys(sampleRaws) {
  const keys = new Set();
  for (const raw of sampleRaws) {
    if (!raw || typeof raw !== 'object') continue;
    for (const k of Object.keys(raw)) {
      const h = norm(k);
      if (EXTRA_QTY_RX.test(h) && !NOT_QTY_RX.test(h)) keys.add(k);
    }
  }
  return [...keys];
}

export function extraQtyOf(raw, keys) {
  if (!raw || !keys?.length) return 0;
  let s = 0;
  for (const k of keys) { const n = num(raw[k]); if (n && n > 0) s += n; }
  return Math.round(s);
}

const DAY = 86400000;
const dayStart = (d) => { const x = new Date(d); return Date.UTC(x.getUTCFullYear(), x.getUTCMonth(), x.getUTCDate()); };

/**
 * يحسب رصيد كل ايتم.
 * @param {object} p
 * @param {object[]} p.lines  أسطر اللقطة (companyCode,itemName,itemKey,itemId,price1,price2,batchNo,quantity,expiryDate)
 * @param {object[]} p.moves  { itemId, itemName, recordType, quantity, extraQty, totalValue, saleDate }
 * @param {Date} p.movementFrom
 * @param {Date} [p.now]
 */
export function computeOfficeStock({ lines, moves, movementFrom, now = new Date() }) {
  // تجميع الوجبات لكل ايتم (مفتاح الاسم القانوني)
  const groups = new Map();
  const byItemId = new Map();
  for (const l of lines) {
    const key = l.itemKey || normalizeItemKey(l.itemName);
    let g = groups.get(key);
    if (!g) {
      g = {
        key, itemName: l.itemName, itemId: l.itemId ?? null, companyCode: l.companyCode || '',
        company: companyLabel(l.companyCode), price1: l.price1 ?? null, price2: l.price2 ?? null,
        batches: [], stockQty: 0, sold: 0, free: 0, returned: 0, saleRows: 0, returnRows: 0,
        soldValue: 0, lastMoveAt: null, firstMoveAt: null,
      };
      groups.set(key, g);
    }
    if (g.itemId == null && l.itemId != null) g.itemId = l.itemId;
    if (g.price1 == null && l.price1 != null) g.price1 = l.price1;
    if (g.price2 == null && l.price2 != null) g.price2 = l.price2;
    g.batches.push({ batchNo: l.batchNo ?? null, qty: l.quantity, expiryDate: l.expiryDate ? new Date(l.expiryDate) : null });
    g.stockQty += l.quantity;
    if (l.itemId != null && !byItemId.has(l.itemId)) byItemId.set(l.itemId, key);
  }

  const unmatched = new Map();
  for (const m of moves) {
    const key = (m.itemId != null && byItemId.get(m.itemId)) || normalizeItemKey(m.itemName || '');
    const g = groups.get(key);
    const qty = Math.abs(Math.round(m.quantity || 0));
    const extra = Math.abs(Math.round(m.extraQty || 0));
    const target = g || (() => {
      const uk = m.itemId != null ? `id:${m.itemId}` : `k:${key}`;
      let u = unmatched.get(uk);
      if (!u) { u = { itemId: m.itemId ?? null, itemName: m.itemName || '—', sold: 0, free: 0, returned: 0, rows: 0 }; unmatched.set(uk, u); }
      return u;
    })();
    if (m.recordType === 'return') {
      target.returned += qty + extra;
      if (g) g.returnRows++; else target.rows++;
    } else {
      // صف بلا قيمة = بونص/فري/تعويض؛ عمود بونص مستقل يُضاف للمجاني أيضاً
      if ((m.totalValue || 0) > 0) { target.sold += qty; if (g) g.soldValue += m.totalValue || 0; }
      else target.free += qty;
      target.free += extra;
      if (g) g.saleRows++; else target.rows++;
    }
    if (g && m.saleDate) {
      const t = new Date(m.saleDate).getTime();
      if (!g.lastMoveAt || t > g.lastMoveAt) g.lastMoveAt = t;
      if (!g.firstMoveAt || t < g.firstMoveAt) g.firstMoveAt = t;
    }
  }

  const fromT = dayStart(movementFrom);
  const nowT = dayStart(now);
  const elapsedDays = Math.max(1, Math.round((nowT - fromT) / DAY) + 1);

  const items = [];
  for (const g of groups.values()) {
    const out = g.sold + g.free;
    const net = out - g.returned;
    const current = g.stockQty - net;
    // FEFO تقديري: ما خرج يُسحب من الوجبة الأقرب انتهاءً أولاً
    const sorted = [...g.batches].sort((a, b) => (a.expiryDate?.getTime() ?? Infinity) - (b.expiryDate?.getTime() ?? Infinity));
    let toTake = Math.max(0, net);
    const batches = sorted.map((b) => {
      const take = Math.min(Math.max(0, b.qty), toTake);
      toTake -= take;
      return { ...b, remaining: b.qty - take, expiryDate: b.expiryDate ? b.expiryDate.toISOString().slice(0, 10) : null };
    });
    if (net < 0 && batches.length) batches[batches.length - 1].remaining += -net; // إرجاع يفوق الخارج
    const avgDaily = out > 0 ? out / elapsedDays : 0;
    const coverDays = avgDaily > 0 ? Math.max(0, Math.floor(current / avgDaily)) : null;
    const live = batches.filter((b) => b.remaining > 0 && b.expiryDate);
    const nearestExpiry = live.length ? live[0].expiryDate : (batches.find((b) => b.expiryDate)?.expiryDate ?? null);
    const daysToExpiry = nearestExpiry ? Math.round((Date.parse(nearestExpiry) - nowT) / DAY) : null;
    const expiringQty = batches
      .filter((b) => b.expiryDate && (Date.parse(b.expiryDate) - nowT) / DAY <= 90)
      .reduce((s, b) => s + Math.max(0, b.remaining), 0);

    let status = 'ok';
    if (current <= 0) status = 'out';
    else if ((coverDays != null && coverDays <= 14) || current < g.stockQty * 0.1) status = 'low';

    items.push({
      key: g.key, itemId: g.itemId, itemName: g.itemName, company: g.company, companyCode: g.companyCode,
      price1: g.price1, price2: g.price2,
      stockQty: g.stockQty, sold: g.sold, free: g.free, returned: g.returned, out, current,
      value: g.price1 != null ? Math.max(0, current) * g.price1 : null,
      consumedPct: g.stockQty > 0 ? Math.round((net / g.stockQty) * 1000) / 10 : null,
      saleRows: g.saleRows, returnRows: g.returnRows,
      lastMoveAt: g.lastMoveAt ? new Date(g.lastMoveAt).toISOString().slice(0, 10) : null,
      avgDaily: Math.round(avgDaily * 10) / 10, coverDays,
      nearestExpiry, daysToExpiry, expiringQty,
      batchCount: batches.length, batches, status,
    });
  }
  items.sort((a, b) => a.company.localeCompare(b.company) || a.itemName.localeCompare(b.itemName));

  const totals = items.reduce((t, i) => {
    t.stockQty += i.stockQty; t.sold += i.sold; t.free += i.free; t.returned += i.returned; t.current += Math.max(0, i.current);
    t.value += i.value || 0; t.stockValue += (i.price1 || 0) * i.stockQty;
    if (i.status === 'out') t.out++; else if (i.status === 'low') t.low++;
    if (i.out > 0 || i.returned > 0) t.moved++;
    if (i.expiringQty > 0) t.expiring++;
    return t;
  }, { stockQty: 0, sold: 0, free: 0, returned: 0, current: 0, value: 0, stockValue: 0, out: 0, low: 0, moved: 0, expiring: 0 });

  return {
    items,
    unmatched: [...unmatched.values()].sort((a, b) => (b.sold + b.free) - (a.sold + a.free)),
    totals,
    elapsedDays,
  };
}
