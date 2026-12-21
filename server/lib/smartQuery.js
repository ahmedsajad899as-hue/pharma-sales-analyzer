// ════════════════════════════════════════════════════════════════════════════
// smartQuery.js — محرّك «اسأل بياناتك»: خطة استعلام (JSON) + صفوف ← جدول.
//
// الذكاء الاصطناعي لا يرى أي رقم ولا يكتب SQL: يحوّل طلب المستخدم إلى خطة من الأبعاد
// والمقاييس أدناه فقط، وهذا الملف يتحقق منها ويجمع. لذلك كل رقم في الجواب محسوب من
// البيانات، وأي بُعد خارج القائمة يُرفض. نقيّ بلا قاعدة بيانات — test:smart-query.
// ════════════════════════════════════════════════════════════════════════════

/** أبعاد التجميع: المفتاح ← العنوان في الجدول */
export const DIMS = {
  province: 'المحافظة', area: 'المنطقة', warehouse: 'المذخر', pharmacy: 'الصيدلية', customer: 'الزبون',
  item: 'الايتم', company: 'الشركة', rep: 'المندوب', sciRep: 'المندوب العلمي',
  month: 'الشهر', date: 'التاريخ', orderNo: 'رقم الفاتورة', channel: 'المصدر', recordType: 'النوع',
  doctor: 'الطبيب', specialty: 'الاختصاص', feedback: 'الفيدباك',
};

/** المقاييس: sum يُجمع، distinct يعدّ القيم المختلفة لحقل، min/max للتواريخ */
export const MEASURES = {
  qty:            { label: 'الكمية',            agg: 'sum' },
  bonus:          { label: 'البونص',            agg: 'sum' },
  returnQty:      { label: 'الإرجاع',           agg: 'sum' },
  netQty:         { label: 'صافي الكمية',       agg: 'sum' },
  valueUSD:       { label: 'القيمة ($)',        agg: 'sum' },
  valueIQD:       { label: 'القيمة (د.ع)',      agg: 'sum' },
  returnValueUSD: { label: 'قيمة الإرجاع ($)',  agg: 'sum' },
  netValueUSD:    { label: 'صافي القيمة ($)',   agg: 'sum' },
  orders:         { label: 'عدد الفواتير',      agg: 'distinct', field: '_order' },
  customers:      { label: 'عدد الزبائن',       agg: 'distinct', field: '_customer' },
  items:          { label: 'عدد الايتمات',      agg: 'distinct', field: 'item' },
  firstDate:      { label: 'أول تاريخ',         agg: 'min', field: 'date' },
  lastDate:       { label: 'آخر تاريخ',         agg: 'max', field: 'date' },
  opening:        { label: 'الافتتاحي',         agg: 'sum' },
  inQty:          { label: 'التعزيز',           agg: 'sum' },
  outQty:         { label: 'المبيع',            agg: 'sum' },
  remaining:      { label: 'المتبقي',           agg: 'sum' },
  stockQty:       { label: 'كمية الجرد',        agg: 'sum' },
  current:        { label: 'الرصيد الحالي',     agg: 'sum' },
  visits:         { label: 'عدد الزيارات',      agg: 'sum' },
  doctors:        { label: 'عدد الأطباء',       agg: 'distinct', field: '_doctor' },
  pharmacies:     { label: 'عدد الصيدليات',     agg: 'distinct', field: '_customer' },
};

/** ما يسمح به كل مصدر، وأي مقياس يعني «نشط» (سحب/زار) */
export const DATASETS = {
  sales: {
    label: 'المبيعات',
    dims: ['province', 'area', 'warehouse', 'pharmacy', 'customer', 'item', 'company', 'rep', 'sciRep', 'month', 'date', 'orderNo', 'channel', 'recordType'],
    measures: ['qty', 'bonus', 'returnQty', 'netQty', 'valueUSD', 'valueIQD', 'returnValueUSD', 'netValueUSD', 'orders', 'customers', 'items', 'firstDate', 'lastDate'],
    primary: 'qty', activeBy: ['qty', 'bonus'],
  },
  warehouse_stock: {
    label: 'رصيد المذاخر', dims: ['province', 'warehouse', 'item', 'company'],
    measures: ['opening', 'inQty', 'outQty', 'remaining'], primary: 'remaining', activeBy: ['remaining'],
  },
  office_stock: {
    label: 'ستوك المكتب', dims: ['item', 'company'],
    measures: ['stockQty', 'outQty', 'returnQty', 'current'], primary: 'current', activeBy: ['current'],
  },
  doctor_visits: {
    label: 'زيارات الأطباء', dims: ['doctor', 'specialty', 'province', 'area', 'rep', 'item', 'feedback', 'month', 'date'],
    measures: ['visits', 'doctors', 'firstDate', 'lastDate'], primary: 'visits', activeBy: ['visits'],
  },
  pharmacy_visits: {
    label: 'زيارات الصيدليات', dims: ['pharmacy', 'province', 'area', 'rep', 'month', 'date'],
    measures: ['visits', 'pharmacies', 'firstDate', 'lastDate'], primary: 'visits', activeBy: ['visits'],
  },
};

const LIST_FILTERS = ['items', 'companies', 'provinces', 'excludeProvinces', 'areas', 'warehouses', 'customers', 'reps', 'sciReps', 'doctors', 'specialties', 'feedbacks'];
const CHANNELS = ['office', 'mercato', 'condition'];
export const MAX_ROWS = 20000;
const MAX_PIVOT = 40;

const isDay = (s) => /^\d{4}-\d{2}-\d{2}$/.test(String(s ?? '')) && !Number.isNaN(Date.parse(s)) && new Date(s).toISOString().slice(0, 10) === s;
const strList = (v, max = 60) => (Array.isArray(v) ? v : v ? [v] : [])
  .filter(x => typeof x === 'string' || typeof x === 'number').map(x => String(x).trim().slice(0, 150)).filter(Boolean).slice(0, max);

/** ينظّف قسماً من الخطة: ما لا يعرفه المصدر يُحذف ويُذكر في notes (لا يُتجاهل بصمت). */
export function normalizeSection(raw, notes = []) {
  const dataset = DATASETS[raw?.dataset] ? raw.dataset : null;
  if (!dataset) return null;
  const ds = DATASETS[dataset];
  const f = raw.filters && typeof raw.filters === 'object' ? raw.filters : {};
  const filters = {};
  for (const k of LIST_FILTERS) { const l = strList(f[k]); if (l.length) filters[k] = l; }
  if (isDay(f.from)) filters.from = f.from;
  if (isDay(f.to)) filters.to = f.to;
  if (filters.from && filters.to && filters.from > filters.to) [filters.from, filters.to] = [filters.to, filters.from];
  if (dataset === 'sales') {
    const ch = strList(f.channels).filter(c => CHANNELS.includes(c));
    filters.channels = ch.length ? [...new Set(ch)] : ['office'];
    if (f.buyerType === 'warehouse' || f.buyerType === 'pharmacy') filters.buyerType = f.buyerType;
  }

  let groupBy = [...new Set(strList(raw.groupBy))].filter(d => {
    if (ds.dims.includes(d)) return true;
    notes.push(`«${DIMS[d] || d}» غير متوفر في ${ds.label}`);
    return false;
  }).slice(0, 7);
  let pivot = ds.dims.includes(raw.pivot) ? raw.pivot : null;
  if (pivot) groupBy = groupBy.filter(d => d !== pivot);
  let measures = [...new Set(strList(raw.measures))].filter(m => ds.measures.includes(m));
  if (!measures.length) measures = [ds.primary];
  if (pivot && !measures.some(m => MEASURES[m].agg === 'sum')) pivot = null;

  // «المذخر» في ملف المكتب هو الزبون نفسه: بلا هذا الحصر تختلط به صيدليات البيع المباشر
  if (dataset === 'sales' && !filters.buyerType && (groupBy.includes('warehouse') || filters.warehouses)
    && filters.channels.length === 1 && filters.channels[0] === 'office') filters.buyerType = 'warehouse';
  // الزبون المذخر موجود في ملف المكتب وحده؛ ميركاتو واللكوديشن مبيع مذاخر لصيدليات
  if (filters.buyerType === 'warehouse') filters.channels = ['office'];

  let only = ['all', 'zero', 'nonzero'].includes(raw.only) ? raw.only : 'all';
  let includeZero = raw.includeZero === true || only === 'zero';
  const perRow = groupBy.some(d => ['month', 'date', 'orderNo', 'channel', 'recordType', 'feedback'].includes(d));
  if (includeZero && (perRow || !groupBy.length || dataset.endsWith('_stock'))) {
    includeZero = false;
    if (only === 'zero' && !dataset.endsWith('_stock')) only = 'all';
  }

  const dir = raw.sort?.dir === 'asc' ? 'asc' : 'desc';
  const by = [...groupBy, ...measures].includes(raw.sort?.by) ? raw.sort.by : null;
  const limit = Number.isInteger(raw.limit) && raw.limit > 0 ? Math.min(raw.limit, MAX_ROWS) : null;
  return { title: String(raw.title || ds.label).slice(0, 120), dataset, groupBy, pivot, measures, filters, includeZero, only, sort: by ? { by, dir } : null, limit };
}

/** أشهر المدى كلها ('2026-11','2026-12') كي يظهر شهر بلا حركة كعمود صفر لا يختفي */
export function monthsBetween(from, to) {
  if (!from || !to) return [];
  const out = [];
  let [y, m] = from.split('-').map(Number);
  const end = to.slice(0, 7);
  for (let i = 0; i < 60; i++) {
    const ym = `${y}-${String(m).padStart(2, '0')}`;
    if (ym > end) break;
    out.push(ym);
    if (++m > 12) { m = 1; y++; }
  }
  return out;
}

const EMPTY = '—';
const cell = (row, d) => (row[d] == null || row[d] === '' ? EMPTY : row[d]);
// الكيان الذي يُسأل عنه «سحب أو لا» — الأخصّ أولاً
const ENTITY_ORDER = ['doctor', 'warehouse', 'pharmacy', 'customer', 'item', 'sciRep', 'rep', 'area', 'province', 'company', 'specialty'];
export const mainEntity = (groupBy) => ENTITY_ORDER.find(d => groupBy.includes(d)) ?? null;

const newAcc = (measures) => {
  const a = {};
  for (const m of measures) a[m] = MEASURES[m].agg === 'distinct' ? new Set() : MEASURES[m].agg === 'sum' ? 0 : null;
  return a;
};
function addTo(acc, row, measures) {
  for (const m of measures) {
    const def = MEASURES[m];
    if (def.agg === 'sum') acc[m] += Number(row[m]) || 0;
    else {
      const v = row[def.field];
      if (v == null || v === '') continue;
      if (def.agg === 'distinct') acc[m].add(v);
      else if (acc[m] == null || (def.agg === 'min' ? v < acc[m] : v > acc[m])) acc[m] = v;
    }
  }
}
const round = (n) => Math.round(n * 100) / 100;
const finish = (acc, m) => (MEASURES[m].agg === 'distinct' ? acc[m].size : MEASURES[m].agg === 'sum' ? round(acc[m]) : acc[m]);

/**
 * @param {object[]} rows       صفوف مسطّحة: أبعاد + مقاييس + date (بعد كل الفلاتر)
 * @param {object} section      ناتج normalizeSection
 * @param {{population?: object[], lastEver?: (row)=>string|null}} opts
 *   population: كل الكيانات الممكنة (أبعادها)، مرتّبة من الأحدث — لمن لم يتحرّك.
 */
export function aggregate(rows, section, { population = null, lastEver = null } = {}) {
  const ds = DATASETS[section.dataset];
  const { groupBy, pivot, measures } = section;
  const calc = [...new Set([...measures, ...ds.activeBy])];
  const pivotMeasures = pivot ? measures.filter(m => MEASURES[m].agg === 'sum').slice(0, 2) : [];
  const groups = new Map();
  const total = newAcc(calc);
  const pivotTotals = new Map();
  const pivotVals = new Set(pivot === 'month' ? monthsBetween(section.filters.from, section.filters.to) : []);

  const groupOf = (row) => {
    const dims = groupBy.map(d => cell(row, d));
    const key = dims.join('\u0001');
    let g = groups.get(key);
    if (!g) { g = { dims, acc: newAcc(calc), pv: new Map(), src: row }; groups.set(key, g); }
    return g;
  };
  const bump = (map, pv, row) => {
    let p = map.get(pv);
    if (!p) { p = pivotMeasures.map(() => 0); map.set(pv, p); }
    pivotMeasures.forEach((m, i) => { p[i] += Number(row[m]) || 0; });
  };
  for (const r of rows) {
    const g = groupOf(r);
    addTo(g.acc, r, calc);
    addTo(total, r, calc);
    if (pivot) { const pv = String(cell(r, pivot)); pivotVals.add(pv); bump(g.pv, pv, r); bump(pivotTotals, pv, r); }
  }

  const isActive = (g) => ds.activeBy.some(m => Number(finish(g.acc, m)) > 0);

  // من لم يتحرّك: يُضاف الكيان مرة واحدة فقط إن لم يكن له أي صف — وإلا فمذخر غيّر مندوبه
  // كان سيظهر «لم يسحب» باسم مندوبه القديم رغم أنه سحب عبر الجديد.
  const entity = mainEntity(groupBy);
  if (section.includeZero && population && entity) {
    const idDims = [entity, ...(['pharmacy', 'customer', 'doctor'].includes(entity) && groupBy.includes('area') ? ['area'] : []),
      ...(entity !== 'item' && groupBy.includes('item') ? ['item'] : [])];
    const idOf = (r) => idDims.map(d => cell(r, d)).join('\u0001');
    const seen = new Set(rows.map(idOf));
    for (const p of population) {
      if (cell(p, entity) === EMPTY) continue;
      const id = idOf(p);
      if (seen.has(id)) continue;
      seen.add(id);
      groupOf(p);
    }
  }

  let list = [...groups.values()];
  const activeCount = list.filter(isActive).length;
  const zeroCount = list.length - activeCount;
  if (section.only === 'zero') list = list.filter(g => !isActive(g));
  else if (section.only === 'nonzero') list = list.filter(isActive);

  const showStatus = section.includeZero && section.only === 'all';
  const columns = groupBy.map(d => ({ key: d, label: DIMS[d], type: 'text' }));
  let pivotOver = 0;
  let pvs = [...pivotVals];
  if (pivot) {
    pvs = pivot === 'month' || pivot === 'date' ? pvs.sort()
      : pvs.sort((a, b) => (pivotTotals.get(b)?.[0] ?? 0) - (pivotTotals.get(a)?.[0] ?? 0));
    if (pvs.length > MAX_PIVOT) { pivotOver = pvs.length - MAX_PIVOT; pvs = pvs.slice(0, MAX_PIVOT); }
    for (const pv of pvs) pivotMeasures.forEach((m, i) => columns.push({
      key: `p:${pv}:${m}`, type: 'number', pv, mi: i,
      label: pivotMeasures.length > 1 ? `${pivotLabel(pivot, pv)} — ${MEASURES[m].label}` : pivotLabel(pivot, pv),
    }));
  }
  const zeroOnly = section.only === 'zero';
  if (!zeroOnly) for (const m of measures) {
    const def = MEASURES[m];
    columns.push({ key: m, label: pivotMeasures.includes(m) ? `مجموع ${def.label}` : def.label, type: def.agg === 'min' || def.agg === 'max' ? 'date' : 'number' });
  }
  if (zeroOnly) for (let i = columns.length - 1; i >= 0; i--) if (columns[i].key.startsWith('p:')) columns.splice(i, 1);
  if (showStatus) columns.push({ key: '_status', label: statusHeader(section, entity), type: 'status' });
  if (section.includeZero && lastEver) columns.push({ key: '_lastEver', label: lastHeader(section), type: 'date' });

  const valueOf = (g, c) => {
    const di = groupBy.indexOf(c.key);
    if (di >= 0) return c.key === 'month' ? monthText(g.dims[di]) : g.dims[di];
    if (c.pv !== undefined) return round(g.pv.get(c.pv)?.[c.mi] ?? 0);
    if (c.key === '_status') return isActive(g) ? 'نعم' : 'لا';
    if (c.key === '_lastEver') return lastEver(g.src) ?? 'أبداً';
    return finish(g.acc, c.key);
  };

  const cmp = (a, b) => (typeof a === 'number' && typeof b === 'number' ? a - b : String(a ?? '').localeCompare(String(b ?? ''), 'ar', { numeric: true }));
  const primary = measures.find(m => MEASURES[m].agg !== 'min' && MEASURES[m].agg !== 'max') ?? ds.primary;
  if (section.sort) {
    const { by, dir } = section.sort;
    const di = groupBy.indexOf(by);
    const val = (g) => (di >= 0 ? g.dims[di] : finish(g.acc, by));
    list.sort((a, b) => (dir === 'asc' ? 1 : -1) * cmp(val(a), val(b)));
  } else {
    // المحافظة/التاريخ أولاً ثم الأكبر، كي تبقى مجموعات المحافظة الواحدة متجاورة
    const lead = groupBy.length > 1 && ['province', 'company', 'month', 'date', 'sciRep'].includes(groupBy[0]);
    const timeOnly = groupBy.length === 1 && ['month', 'date'].includes(groupBy[0]);
    list.sort((a, b) => ((lead || timeOnly) && a.dims[0] !== b.dims[0] ? provinceCmp(groupBy[0], a.dims[0], b.dims[0], cmp) : 0)
      || cmp(finish(b.acc, primary) ?? 0, finish(a.acc, primary) ?? 0) || cmp(a.dims.join(' '), b.dims.join(' ')));
  }

  const totalRows = list.length;
  const cap = section.limit ?? MAX_ROWS;
  const cut = list.length > cap;
  if (cut) list = list.slice(0, cap);

  const out = list.map(g => columns.map(c => valueOf(g, c)));
  const totals = !groupBy.length || cut || zeroOnly ? null : columns.map((c, i) => {
    if (i === 0) return 'المجموع';
    if (c.pv !== undefined) return round(pivotTotals.get(c.pv)?.[c.mi] ?? 0);
    if (groupBy.includes(c.key) || c.key.startsWith('_') || c.type === 'date') return null;
    return finish(total, c.key);
  });
  return {
    title: section.title, columns: columns.map(({ key, label, type }) => ({ key, label, type })), rows: out, totals,
    totalRows, cut, pivotOver, activeCount, zeroCount, entity, includeZero: section.includeZero, only: section.only, dataset: section.dataset,
    primary: { label: MEASURES[primary].label, value: finish(total, calc.includes(primary) ? primary : ds.primary) },
  };
}

function provinceCmp(dim, a, b, cmp) {
  if (dim !== 'province') return cmp(a, b);
  const rank = (x) => (x === 'بغداد' ? 0 : x === EMPTY ? 2 : 1); // بغداد أولاً ثم المحافظات
  return rank(a) - rank(b) || cmp(a, b);
}
export function monthText(ym) {
  const m = /^(\d{4})-(\d{2})$/.exec(String(ym));
  return m ? `${Number(m[2])}/${m[1]}` : String(ym);
}
const pivotLabel = (pivot, pv) => (pivot === 'month' ? `شهر ${monthText(pv)}` : String(pv));
const statusHeader = (s, entity) => (s.dataset.endsWith('_visits') ? 'تمت زيارته؟'
  : entity === 'warehouse' ? 'سحب؟' : entity === 'item' || entity === 'rep' || entity === 'sciRep' ? 'له مبيع؟' : 'اشترى؟');
const lastHeader = (s) => (s.dataset.endsWith('_visits') ? 'آخر زيارة' : s.filters.buyerType === 'warehouse' ? 'آخر سحب' : 'آخر حركة');

const fmt = (v) => (typeof v === 'number' ? v.toLocaleString('en-US', { maximumFractionDigits: 2 }) : v == null ? '' : String(v));
const ENTITY_PLURAL = { warehouse: 'مذخر', pharmacy: 'صيدلية', customer: 'زبون', doctor: 'طبيب', item: 'ايتم', rep: 'مندوب', sciRep: 'مندوب', area: 'منطقة', province: 'محافظة' };

/** نص الجواب من الجدول نفسه — لا يكتبه الذكاء، فلا رقم إلا وهو في الجدول. */
export function describe(r, maxLines = 25) {
  const lines = [];
  // مذخر × ايتم: المعدود أزواج لا مذاخر
  const crossed = r.entity !== 'item' && r.columns.some(c => c.key === 'item');
  const noun = crossed ? `(${ENTITY_PLURAL[r.entity] || 'صف'} × ايتم)` : ENTITY_PLURAL[r.entity] || 'صف';
  const visits = r.dataset.endsWith('_visits');
  if (!r.rows.length) return 'لا توجد بيانات مطابقة لهذا الطلب.';
  if (r.includeZero && r.only === 'all') {
    lines.push(`${fmt(r.activeCount)} ${noun} ${visits ? 'تمت زيارته' : r.entity === 'warehouse' ? 'سحب' : 'له حركة'}، و${fmt(r.zeroCount)} ${visits ? 'لم تتم زيارته' : r.entity === 'warehouse' ? 'لم يسحب' : 'بلا حركة'}.`);
    lines.push(`مجموع ${r.primary.label}: ${fmt(r.primary.value)}`);
  } else if (r.only === 'zero') lines.push(`${fmt(r.totalRows)} ${noun} ${r.dataset.endsWith('_stock') ? 'رصيده صفر' : visits ? 'لم تتم زيارته' : r.entity === 'warehouse' ? 'لم يسحب' : 'بلا حركة'}:`);
  else if (r.totals) lines.push(`مجموع ${r.primary.label}: ${fmt(r.primary.value)}`);
  if (r.rows.length === 1 && !r.totals && r.only !== 'zero') {
    return r.columns.map((c, i) => `${c.label}: ${fmt(r.rows[0][i]) || '—'}`).join('\n');
  }
  const textCols = r.columns.map((c, i) => [c, i]).filter(([c]) => c.type === 'text');
  const rest = r.columns.map((c, i) => [c, i]).filter(([c]) => c.type !== 'text');
  r.rows.slice(0, maxLines).forEach((row, n) => {
    const name = textCols.map(([, i]) => row[i]).filter(v => v && v !== EMPTY).join(' · ') || EMPTY;
    const vals = rest.map(([c, i]) => (row[i] === null || row[i] === '' ? '' : `${c.label} ${fmt(row[i])}`)).filter(Boolean).join('، ');
    lines.push(`${n + 1}. ${name}${vals ? ` — ${vals}` : ''}`);
  });
  if (r.totalRows > maxLines) lines.push(`… و${fmt(r.totalRows - maxLines)} غيرها (الكل في الجدول والإكسل)`);
  return lines.join('\n');
}

// ── مطابقة الأسماء التي كتبها المستخدم/الذكاء مع أسماء البيانات ──────────────────
const loose = (s) => String(s ?? '').toLowerCase()
  .replace(/[أإآٱ]/g, 'ا').replace(/ة/g, 'ه').replace(/ى/g, 'ي').replace(/[ً-ٟـ]/g, '')
  .replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
const noAl = (s) => s.split(' ').map(w => (w.length > 4 && w.startsWith('ال') ? w.slice(2) : w)).join(' ');
const bigrams = (s) => { const o = new Map(); for (let i = 0; i < s.length - 1; i++) { const b = s.slice(i, i + 2); o.set(b, (o.get(b) || 0) + 1); } return o; };
function dice(a, b) {
  if (a.length < 2 || b.length < 2) return 0;
  const A = bigrams(a), B = bigrams(b); let hit = 0;
  for (const [k, n] of A) hit += Math.min(n, B.get(k) || 0);
  return (2 * hit) / (a.length + b.length - 2);
}

/**
 * اسم مكتوب ← أسماء البيانات المطابقة: تام، ثم كل الكلمات موجودة («potafast» ← كل جرعاته).
 * لا مطابقة ⇒ اقتراحات فقط، ولا يُنفَّذ الطلب بفلتر ناقص.
 * @returns {{ names: string[], suggestions: string[] }}
 */
export function matchNames(term, names) {
  const t = noAl(loose(term));
  if (!t) return { names: [], suggestions: [] };
  const list = names.map(n => ({ n, k: noAl(loose(n)) }));
  const exact = list.filter(x => x.k === t);
  if (exact.length) return { names: exact.map(x => x.n), suggestions: [] };
  const words = t.split(' ');
  const has = list.filter(x => { const ws = x.k.split(' '); return words.every(w => ws.some(v => v === w || (w.length >= 3 && !/^\d+$/.test(w) && v.startsWith(w)))); });
  if (has.length) return { names: has.map(x => x.n), suggestions: [] };
  const tight = t.replace(/ /g, '');
  if (tight.length >= 4) {
    // «50mg» و«50 mg»، لا «50» داخل «500»
    const sub = list.filter(x => { const c = x.k.replace(/ /g, ''); const i = c.indexOf(tight); return i >= 0 && !(/\d$/.test(tight) && /\d/.test(c[i + tight.length] ?? '')) && !(/^\d/.test(tight) && /\d/.test(c[i - 1] ?? '')); });
    if (sub.length) return { names: sub.map(x => x.n), suggestions: [] };
  }
  const near = list.map(x => ({ n: x.n, s: Math.max(dice(tight, x.k.replace(/ /g, '')), ...x.k.split(' ').map(w => dice(tight, w))) }))
    .filter(x => x.s >= 0.45).sort((a, b) => b.s - a.s).slice(0, 6);
  return { names: [], suggestions: [...new Set(near.map(x => x.n))] };
}

/** JSON من رد النموذج (قد يلفّه بـ``` أو يسبقه بجملة) */
export function parsePlanJson(text) {
  const s = String(text ?? '');
  const a = s.indexOf('{'), b = s.lastIndexOf('}');
  if (a < 0 || b <= a) return null;
  try { return JSON.parse(s.slice(a, b + 1)); } catch { return null; }
}
