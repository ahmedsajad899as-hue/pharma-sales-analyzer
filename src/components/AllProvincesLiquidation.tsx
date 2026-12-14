// ════════════════════════════════════════════════════════════════════════════
// AllProvincesLiquidation — «لكوديشن كل المحافظات» سطراً سطراً، من زر بجانب العملة في
// «مندوبين المحافظات». محافظة ← مندوب ← سطوره (كنافذة لكوديشن المندوب الواحد).
// GET /api/province-teams/all-lines: نفس سطور rep-lines لكل مندوب في جدول الأسماء، فمجموع
// المندوب = رقم «اللكوديشن» أمامه. الفترة: شهر الصفحة أو يوم واحد (اليوم افتراضاً بزرّه).
// الفلاتر (محافظة / مندوب / ايتم / بحث) في المتصفح. القيم بالدولار و fmtVal تحوّلها.
// ════════════════════════════════════════════════════════════════════════════

import type React from 'react';
import { useEffect, useMemo, useRef, useState } from 'react';
import FitToWidth from './FitToWidth';
import { useIsMobile } from '../hooks/useIsMobile';

interface Line {
  date: string; invoice: string; pharmacy: string; area: string; province: string; warehouse: string;
  itemId: number | null; item: string; company: string; quantity: number; bonus: number; usd: number; source: string;
  repUserId: number; repName: string; leaderName: string;
}

interface Props {
  token: string | null;
  fileIds: number[];
  applyMonth: (p: URLSearchParams) => void;
  fmtVal: (n: number) => string;
  currencyLabel: string;
  /** وصف فترة الصفحة (الشهر المختار) لاسم الملف وعنوان الصورة. */
  periodLabel?: string;
  /** عرض المسوقين: معرّفات ScientificRepresentative للمسوقين → /api/scientific-reps/marketer-all-lines */
  marketerRepIds?: number[];
  /** مدير المسوقين: محافظاته فقط */
  scopedProvinces?: string[];
  onClose: () => void;
}

const nf = (n: number) => Math.round(n).toLocaleString('en-US');
const todayBaghdad = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Baghdad' }).format(new Date());
// تصميم رسمي: رمادي محايد، اللون فقط للسالب (إرجاع)
const INK = '#111827', MUTED = '#6b7280', LINE = '#e5e7eb', HEAD_BG = '#f3f4f6', GROUP_BG = '#f9fafb';
const SOURCE_SHORT: Record<string, string> = { 'ملف اللكوديشن': 'لكوديشن', 'مبيعات المندوب': 'مبيعات' };
const COLS = 12;
// عرض عمود الإكسل على قدر أطول نص فيه (الأرقام بفواصلها) + هامش صغير
const fitCols = (rows: any[][], n: number) => Array.from({ length: n }, (_, c) => {
  let w = 3;
  for (const row of rows) {
    const v = row[c];
    if (v == null || v === '') continue;
    const s = typeof v === 'number' ? Math.round(v).toLocaleString('en-US') : String(v);
    w = Math.max(w, s.length);
  }
  return { wch: Math.min(w + 1, 45) };
});

type Sum = { qty: number; bonus: number; usd: number; orders: Set<string> };
const newSum = (): Sum => ({ qty: 0, bonus: 0, usd: 0, orders: new Set() });
const addTo = (s: Sum, r: Line) => { s.qty += r.quantity; s.bonus += r.bonus || 0; s.usd += r.usd; s.orders.add(r.invoice || `${r.date}|${r.pharmacy}`); };

const normP = (s: string) => String(s || '').trim().replace(/[أإآ]/g, 'ا').replace(/ى/g, 'ي').replace(/ة/g, 'ه').replace(/\s+/g, ' ');

export default function AllProvincesLiquidation({ token, fileIds, applyMonth, fmtVal, currencyLabel, periodLabel, marketerRepIds, scopedProvinces, onClose }: Props) {
  const marketers = !!marketerRepIds;
  const title = marketers ? 'لكوديشن مسوقي المحافظات' : 'لكوديشن كل المحافظات';
  // '' = فترة الصفحة (الشهر المختار)، وإلا يوم واحد YYYY-MM-DD
  const [day, setDay] = useState<string>('');
  const [rows, setRows] = useState<Line[]>([]);
  // كل المندوبين الظاهرين (حتى بلا مبيع) — أعمدة «صورة الكميات»
  const [allReps, setAllReps] = useState<{ province: string; repUserId: number; repName: string }[]>([]);
  const [loading, setLoading] = useState(true);
  const [err, setErr] = useState('');
  const [province, setProvince] = useState('');
  const [repId, setRepId] = useState<number | ''>('');
  const [item, setItem] = useState('');
  const [q, setQ] = useState('');
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set());
  const today = todayBaghdad();
  const tableRef = useRef<HTMLDivElement | null>(null);
  const isMobile = useIsMobile();
  const [busy, setBusy] = useState<'' | 'xlsx' | 'png' | 'matrix'>('');

  useEffect(() => {
    const ac = new AbortController();
    setLoading(true); setErr('');
    (async () => {
      try {
        const p = new URLSearchParams();
        if (day) p.set('day', day); else applyMonth(p);
        if (fileIds.length) p.set('fileIds', fileIds.join(','));
        if (marketers) p.set('repIds', (marketerRepIds ?? []).join(','));
        const url = marketers ? `/api/scientific-reps/marketer-all-lines?${p}` : `/api/province-teams/all-lines?${p}`;
        const r = await fetch(url, { headers: { Authorization: `Bearer ${token}` }, signal: ac.signal });
        const j = await r.json();
        if (!r.ok || j.success === false) throw new Error(j.message || 'تعذّر تحميل اللكوديشن');
        const scope = scopedProvinces ? new Set(scopedProvinces.map(normP)) : null;
        const inScope = (prov: string) => !scope || scope.has(normP(prov));
        setRows(((j.rows ?? []) as Line[]).filter(r => inScope(r.province)));
        setAllReps(((j.reps ?? []) as { province: string }[]).filter(r => inScope(r.province)) as any);
      } catch (e: any) { if (e.name !== 'AbortError') setErr(e.message || 'تعذّر تحميل اللكوديشن'); }
      finally { if (!ac.signal.aborted) setLoading(false); }
    })();
    return () => ac.abort();
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [day]);

  // خيارات الفلاتر من السطور المحمّلة (المندوب والايتم يتقيّدان بما فوقهما)
  const provinces = useMemo(() => [...new Set(rows.map(r => r.province))].sort((a, b) => a.localeCompare(b, 'ar')), [rows]);
  const reps = useMemo(() => {
    const m = new Map<number, string>();
    for (const r of rows) if (!province || r.province === province) m.set(r.repUserId, r.repName);
    return [...m].sort((a, b) => a[1].localeCompare(b[1], 'ar'));
  }, [rows, province]);
  const items = useMemo(() => {
    const s = new Set<string>();
    for (const r of rows) if ((!province || r.province === province) && (repId === '' || r.repUserId === repId)) s.add(r.item);
    return [...s].filter(Boolean).sort((a, b) => a.localeCompare(b));
  }, [rows, province, repId]);

  const shown = useMemo(() => {
    const s = q.trim();
    return rows.filter(r =>
      (!province || r.province === province) &&
      (repId === '' || r.repUserId === repId) &&
      (!item || r.item === item) &&
      (!s || [r.pharmacy, r.item, r.area, r.warehouse, r.invoice, r.company, r.source, r.date].some(x => (x || '').includes(s))));
  }, [rows, province, repId, item, q]);

  // محافظة ← مندوب، الأكبر قيمةً أولاً
  const groups = useMemo(() => {
    const byProv = new Map<string, { province: string; leader: string; sum: Sum; reps: Map<number, { repUserId: number; repName: string; sum: Sum; lines: Line[] }> }>();
    for (const r of shown) {
      let g = byProv.get(r.province);
      if (!g) { g = { province: r.province, leader: r.leaderName, sum: newSum(), reps: new Map() }; byProv.set(r.province, g); }
      addTo(g.sum, r);
      let rp = g.reps.get(r.repUserId);
      if (!rp) { rp = { repUserId: r.repUserId, repName: r.repName, sum: newSum(), lines: [] }; g.reps.set(r.repUserId, rp); }
      addTo(rp.sum, r); rp.lines.push(r);
    }
    return [...byProv.values()].sort((a, b) => b.sum.usd - a.sum.usd)
      .map(g => ({ ...g, reps: [...g.reps.values()].sort((a, b) => b.sum.usd - a.sum.usd) }));
  }, [shown]);
  const total = useMemo(() => { const s = newSum(); for (const r of shown) addTo(s, r); return s; }, [shown]);
  // أول وآخر يوم في السطور المعروضة: «من 1-12 إلى 10-12»
  const shownRange = useMemo(() => {
    let lo = '', hi = '';
    for (const r of shown) if (r.date) { if (!lo || r.date < lo) lo = r.date; if (!hi || r.date > hi) hi = r.date; }
    const dm = (d: string) => { const [, m, dd] = d.split('-'); return `${+dd}-${+m}`; };
    return !hi ? '' : lo === hi ? dm(hi) : `من ${dm(lo)} إلى ${dm(hi)}`;
  }, [shown]);

  const toggle = (k: string) => setCollapsed(prev => { const n = new Set(prev); if (n.has(k)) n.delete(k); else n.add(k); return n; });
  const allKeys = groups.flatMap(g => [`p:${g.province}`]);
  const anyOpen = allKeys.some(k => !collapsed.has(k));

  // وصف ما يُعرض: الفترة + الفلاتر — لاسم الملف وعنوان الصورة
  const period = day ? (day === today ? `اليوم ${day}` : day) : (periodLabel || 'الشهر المختار');
  const filterDesc = [province, repId !== '' ? reps.find(([id]) => id === repId)?.[1] : '', item, q.trim() ? `بحث «${q.trim()}»` : '']
    .filter(Boolean).join(' · ');
  const fileBase = `${title} - ${period}${filterDesc ? ` - ${filterDesc}` : ''}`.replace(/[\\/:*?"<>|]/g, '-').slice(0, 150);

  // ── إكسل: كل السطور المعروضة بعد الفلاتر (حتى المطوية)، مجمّعة كالشاشة + ورقة ملخص ──
  const exportExcel = async () => {
    if (busy || !shown.length) return;
    setBusy('xlsx');
    try {
      const XLSX = await import('xlsx-js-style');
      // fmtVal يحوّل لعملة العرض ويقرّب — نأخذ الرقم منه كي يطابق الملف الشاشة
      const toNum = (n: number) => Number(fmtVal(n).replace(/[^\d.-]/g, '')) || 0;
      const cur = currencyLabel;
      const border = { style: 'thin', color: { rgb: 'D5DCE6' } };
      const borders = { top: border, bottom: border, left: border, right: border };
      const head = ['المحافظة', 'التيم ليدر', 'المندوب', 'التاريخ', 'رقم الفاتورة', 'الصيدلية', 'المنطقة', 'المذخر', 'الايتم', 'الشركة', 'الكمية', 'البونص', `السعر (${cur})`, `القيمة (${cur})`, 'المصدر'];
      const NUM_COLS = [10, 11, 12, 13];
      // سطور فقط — بلا صفوف عناوين للمحافظة/المندوب (المحافظة والمندوب في أعمدتهما بكل سطر)
      type Kind = 'title' | 'head' | 'line' | 'total';
      const aoa: any[][] = [[`${title} — ${period}${filterDesc ? ` — ${filterDesc}` : ''}`], head];
      const kinds: Kind[] = ['title', 'head'];
      for (const g of groups) {
        for (const rp of g.reps) {
          for (const r of rp.lines) {
            aoa.push([g.province, g.leader, rp.repName, r.date, r.invoice, r.pharmacy, r.area, r.warehouse, r.item, r.company,
              r.quantity, r.bonus || null, r.quantity ? toNum(r.usd / r.quantity) : null, toNum(r.usd), r.source]);
            kinds.push('line');
          }
        }
      }
      aoa.push(['المجموع', '', `${groups.length} محافظة`, '', '', `${total.orders.size} طلبية`, '', '', '', '', total.qty, total.bonus || null, null, toNum(total.usd), '']);
      kinds.push('total');

      const ws = XLSX.utils.aoa_to_sheet(aoa);
      ws['!cols'] = fitCols(aoa.slice(1), head.length);
      ws['!merges'] = [{ s: { r: 0, c: 0 }, e: { r: 0, c: head.length - 1 } }];
      const FILL: Partial<Record<Kind, string>> = { head: 'E5E7EB', total: 'E5E7EB' };
      aoa.forEach((row, ri) => {
        const kind = kinds[ri];
        for (let c = 0; c < head.length; c++) {
          const ref = XLSX.utils.encode_cell({ r: ri, c });
          if (!ws[ref]) { if (kind === 'title') continue; ws[ref] = { t: 's', v: '' }; }
          ws[ref].s = {
            font: { bold: kind !== 'line', sz: 11 },
            ...(FILL[kind] ? { fill: { patternType: 'solid', fgColor: { rgb: FILL[kind] } } } : {}),
            alignment: { horizontal: NUM_COLS.includes(c) ? 'left' : 'right', vertical: 'center', readingOrder: 2 },
            ...(kind === 'title' ? {} : { border: borders }),
          };
          if (NUM_COLS.includes(c) && typeof row[c] === 'number') ws[ref].z = '#,##0';
        }
      });

      // ملخص: محافظة ← مندوب بمجموعه
      const s2: any[][] = [['المحافظة', 'التيم ليدر', 'المندوب', 'الطلبيات', 'السطور', 'الكمية', `القيمة (${cur})`]];
      const strongRows = new Set<number>([0]);
      for (const g of groups) {
        for (const rp of g.reps) s2.push([g.province, g.leader, rp.repName, rp.sum.orders.size, rp.lines.length, rp.sum.qty, toNum(rp.sum.usd)]);
      }
      strongRows.add(s2.length);
      s2.push(['المجموع الكلي', '', `${groups.length} محافظة`, total.orders.size, shown.length, total.qty, toNum(total.usd)]);
      const ws2 = XLSX.utils.aoa_to_sheet(s2);
      ws2['!cols'] = fitCols(s2, 7);
      s2.forEach((row, ri) => {
        const strong = strongRows.has(ri);
        for (let c = 0; c < 7; c++) {
          const ref = XLSX.utils.encode_cell({ r: ri, c });
          if (!ws2[ref]) ws2[ref] = { t: 's', v: '' };
          ws2[ref].s = {
            font: { bold: strong, sz: 11 },
            ...(strong ? { fill: { patternType: 'solid', fgColor: { rgb: 'E5E7EB' } } } : {}),
            alignment: { horizontal: c >= 3 ? 'left' : 'right', readingOrder: 2 }, border: borders,
          };
          if (c >= 3 && typeof row[c] === 'number') ws2[ref].z = '#,##0';
        }
      });

      const wb = XLSX.utils.book_new();
      (wb as any).Workbook = { Views: [{ RTL: true }] };
      XLSX.utils.book_append_sheet(wb, ws, 'السطور');
      XLSX.utils.book_append_sheet(wb, ws2, 'الملخص');
      XLSX.writeFile(wb, `${fileBase}.xlsx`);
    } catch (e: any) { alert(e?.message || 'تعذّر تصدير الإكسل'); }
    finally { setBusy(''); }
  };

  // ── صورة: الجدول كما يظهر (المطوي يبقى مطوياً) مع عنوان الفترة والفلاتر ──
  const exportImage = async () => {
    const src = tableRef.current?.querySelector('table');
    if (busy || !src) return;
    setBusy('png');
    const wrap = document.createElement('div');
    wrap.setAttribute('dir', 'rtl');
    wrap.style.cssText = `position:fixed;top:0;left:-99999px;background:#fff;padding:16px;font-family:Arial,Tahoma,sans-serif;width:${src.scrollWidth + 32}px;box-sizing:border-box;`;
    const title = document.createElement('div');
    title.style.cssText = 'display:flex;justify-content:space-between;align-items:flex-end;gap:16px;margin-bottom:10px;color:#0f172a;';
    const left = document.createElement('div');
    const t1 = document.createElement('div');
    t1.style.cssText = 'font-size:18px;font-weight:900;';
    t1.textContent = `${title} — ${period}`;
    const t2 = document.createElement('div');
    t2.style.cssText = 'font-size:12.5px;color:#64748b;margin-top:2px;';
    t2.textContent = filterDesc || 'كل المحافظات والمندوبين والايتمات';
    left.append(t1, t2);
    title.append(left);
    wrap.appendChild(title);
    const clone = src.cloneNode(true) as HTMLElement;
    clone.querySelectorAll('th').forEach(el => { (el as HTMLElement).style.position = 'static'; });
    // الصورة بلا: رقم الفاتورة، المصدر، التيم ليدر/عدد المندوبين، عدد الطلبيات — تبقى في الشاشة والإكسل
    clone.querySelectorAll('[data-noimg]').forEach(el => el.remove());
    clone.querySelectorAll<HTMLTableCellElement>('td[data-img-span]').forEach(el => { el.colSpan = Number(el.dataset.imgSpan); });
    wrap.appendChild(clone);
    document.body.appendChild(wrap);
    try {
      // حدّ ارتفاع الكانفس في المتصفحات ~32 ألف بكسل: نصغّر الدقة للجداول الطويلة
      const scale = Math.min(2, 30000 / wrap.offsetHeight);
      if (scale < 0.6) throw new Error('النتائج أطول من أن تُحفظ صورةً واحدة — اطوِ بعض المحافظات/المندوبين أو اختر فلتراً ثم أعد المحاولة (أو صدّر إكسل).');
      const html2canvas = (await import('html2canvas')).default;
      const canvas = await html2canvas(wrap, { backgroundColor: '#ffffff', scale, useCORS: true, logging: false, width: wrap.offsetWidth, windowWidth: wrap.offsetWidth });
      const blob: Blob | null = await new Promise(res => canvas.toBlob(b => res(b), 'image/png'));
      if (!blob) throw new Error('تعذّر إنشاء الصورة');
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = `${fileBase}.png`;
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 5000);
    } catch (e: any) { alert(e?.message || 'تعذّر حفظ الصورة'); }
    finally { wrap.remove(); setBusy(''); }
  };

  // ── صورة مصفوفة: المندوبون (مجمّعون تحت محافظاتهم) أفقياً × الايتمات عمودياً، الخلية = الكمية ──
  // من السطور المعروضة بعد الفلاتر (حتى المطوية). البونص لا يدخل في الكمية.
  const exportMatrixImage = async () => {
    if (busy || !shown.length) return;
    setBusy('matrix');
    const esc = (s: string) => String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]!));
    // الأعمدة: كل المندوبين (حتى بلا مبيع) حسب فلتر المحافظة/المندوب — محافظة ← مندوب،
    // بنفس ترتيب الشاشة (الأكبر قيمةً أولاً) ثم من لا مبيع له
    const provOrder = new Map(groups.map((g, i) => [g.province, i]));
    const repOrder = new Map(groups.flatMap(g => g.reps.map((rp, i) => [`${g.province}|${rp.repUserId}`, i] as [string, number])));
    const seen = new Set<string>();
    const cols: { province: string; repUserId: number; repName: string }[] = [];
    for (const c of [...groups.flatMap(g => g.reps.map(rp => ({ province: g.province, repUserId: rp.repUserId, repName: rp.repName }))), ...allReps]) {
      const k = `${c.province}|${c.repUserId}`;
      if (seen.has(k) || (province && c.province !== province) || (repId !== '' && c.repUserId !== repId)) continue;
      seen.add(k); cols.push(c);
    }
    const BIG = 1e9;
    cols.sort((a, b) => (provOrder.get(a.province) ?? BIG) - (provOrder.get(b.province) ?? BIG) || a.province.localeCompare(b.province, 'ar')
      || (repOrder.get(`${a.province}|${a.repUserId}`) ?? BIG) - (repOrder.get(`${b.province}|${b.repUserId}`) ?? BIG) || a.repName.localeCompare(b.repName, 'ar'));
    const colIdxKey = new Map(cols.map((c, i) => [`${c.province}|${c.repUserId}`, i]));
    const byItem = new Map<string, { cells: number[]; total: number }>();
    for (const r of shown) {
      const name = r.item || '—';
      let it = byItem.get(name);
      if (!it) { it = { cells: new Array(cols.length).fill(0), total: 0 }; byItem.set(name, it); }
      const ci = colIdxKey.get(`${r.province}|${r.repUserId}`);
      if (ci == null) continue;
      it.cells[ci] += r.quantity; it.total += r.quantity;
    }
    const itemRows = [...byItem].sort((a, b) => b[1].total - a[1].total || a[0].localeCompare(b[0]));
    const provSpans: { province: string; n: number }[] = [];
    for (const c of cols) {
      const last = provSpans[provSpans.length - 1];
      if (last && last.province === c.province) last.n++; else provSpans.push({ province: c.province, n: 1 });
    }
    // حدّ فاصل أثقل بين المحافظات
    const provStart = new Set<number>(); { let i = 0; for (const p of provSpans) { provStart.add(i); i += p.n; } }
    const bd = 'border:1px solid #d1d5db;';
    const sep = (i: number) => provStart.has(i) && i > 0 ? 'border-right:2px solid #6b7280;' : '';
    const cell = 'padding:5px 8px;text-align:center;font-variant-numeric:tabular-nums;white-space:nowrap;';
    const q = (n: number) => n ? nf(n) : '<span style="color:#d1d5db">—</span>';
    let html = `<table style="border-collapse:collapse;font-size:12.5px;color:${INK};">`;
    html += `<thead><tr><th rowspan="2" style="${bd}background:${HEAD_BG};padding:6px 10px;text-align:right;min-width:160px;">الايتم</th>`;
    let ci0 = 0;
    for (const p of provSpans) { html += `<th colspan="${p.n}" style="${bd}${sep(ci0)}background:#e5e7eb;padding:6px 8px;font-weight:900;">${esc(p.province)}</th>`; ci0 += p.n; }
    html += `<th rowspan="2" style="${bd}border-right:2px solid #6b7280;background:#e5e7eb;padding:6px 10px;">المجموع</th></tr><tr>`;
    cols.forEach((c, i) => { html += `<th style="${bd}${sep(i)}background:${HEAD_BG};padding:6px 8px;font-weight:700;white-space:nowrap;">${esc(c.repName)}</th>`; });
    html += '</tr></thead><tbody>';
    itemRows.forEach(([name, it], ri) => {
      const bg = ri % 2 ? GROUP_BG : '#fff';
      html += `<tr style="background:${bg}"><td dir="ltr" style="${bd}padding:5px 10px;text-align:left;font-weight:700;white-space:nowrap;">${esc(name)}</td>`;
      it.cells.forEach((v, i) => { html += `<td style="${bd}${sep(i)}${cell}">${q(v)}</td>`; });
      html += `<td style="${bd}border-right:2px solid #6b7280;${cell}font-weight:800;background:#f3f4f6;">${nf(it.total)}</td></tr>`;
    });
    html += '</tbody></table>';

    const wrap = document.createElement('div');
    wrap.setAttribute('dir', 'rtl');
    wrap.style.cssText = 'position:fixed;top:0;left:-99999px;background:#fff;padding:16px;font-family:Arial,Tahoma,sans-serif;display:inline-block;';
    // الفترة الفعلية: من أول يوم إلى آخر يوم فيه سطور (يوم واحد إن اختير يوم)
    const dates = shown.map(r => r.date).filter(Boolean).sort();
    const range = day ? day : dates.length ? (dates[0] === dates[dates.length - 1] ? dates[0] : `من ${dates[0]} إلى ${dates[dates.length - 1]}`) : period;
    wrap.innerHTML = `<div style="margin-bottom:10px;color:#0f172a;"><div style="font-size:18px;font-weight:900;">كميات المندوبين حسب الايتم</div>`
      + `<div dir="rtl" style="font-size:13.5px;color:#374151;font-weight:700;margin-top:3px;">${esc(range)}</div></div>${html}`;
    document.body.appendChild(wrap);
    try {
      const w = wrap.scrollWidth, h = wrap.scrollHeight;
      // حدّ الكانفس في المتصفحات ~32 ألف بكسل بكل اتجاه
      const scale = Math.min(2, 30000 / w, 30000 / h);
      if (scale < 0.6) throw new Error('الجدول أكبر من أن يُحفظ صورةً واحدة — اختر محافظة أو فلتراً ثم أعد المحاولة.');
      const html2canvas = (await import('html2canvas')).default;
      const canvas = await html2canvas(wrap, { backgroundColor: '#ffffff', scale, useCORS: true, logging: false, width: w, height: h, windowWidth: w });
      const blob: Blob | null = await new Promise(res => canvas.toBlob(b => res(b), 'image/png'));
      if (!blob) throw new Error('تعذّر إنشاء الصورة');
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = `كميات المندوبين - ${fileBase.replace(/^لكوديشن (كل|مسوقي) المحافظات - /, '')}.png`;
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 5000);
    } catch (e: any) { alert(e?.message || 'تعذّر حفظ الصورة'); }
    finally { wrap.remove(); setBusy(''); }
  };

  const th: React.CSSProperties = { padding: '6px 8px', fontSize: 11.5, fontWeight: 700, color: '#374151', background: HEAD_BG, borderBottom: '1px solid #d1d5db', textAlign: 'right', whiteSpace: isMobile ? 'normal' : 'nowrap', position: 'sticky', top: 0, zIndex: 2 };
  // الهاتف: النص يلتف والحشو أصغر كي يبقى الخط أكبر حين يُصغَّر الجدول ليلائم الشاشة
  const td: React.CSSProperties = { padding: isMobile ? '4px 4px' : '4px 8px', fontSize: 12, color: INK, borderBottom: `1px solid ${LINE}`, whiteSpace: isMobile ? 'normal' : 'nowrap', ...(isMobile ? { fontWeight: 600 } : {}) };
  const num: React.CSSProperties = { ...td, textAlign: 'left', direction: 'ltr', fontVariantNumeric: 'tabular-nums', whiteSpace: 'nowrap' };
  const dash = <span style={{ color: '#d1d5db' }}>—</span>;
  const sel: React.CSSProperties = { border: '1px solid #d1d5db', borderRadius: 6, padding: '5px 8px', fontSize: 12, background: '#fff', color: INK, maxWidth: 200 };
  const chip = (on: boolean): React.CSSProperties => ({ border: 'none', borderRadius: 4, padding: '3px 10px', fontSize: 12, cursor: 'pointer', background: on ? '#fff' : 'transparent', color: on ? INK : MUTED, fontWeight: on ? 700 : 500, boxShadow: on ? '0 1px 2px rgba(0,0,0,.08)' : 'none' });
  const btn = (active = true): React.CSSProperties => ({ border: '1px solid #d1d5db', background: '#fff', color: '#374151', borderRadius: 6, padding: '5px 10px', fontSize: 12, fontWeight: 600, cursor: active ? 'pointer' : 'default', whiteSpace: 'nowrap' });
  const sumLine = (s: Sum) => (
    <span style={{ display: 'inline-flex', gap: 12, alignItems: 'baseline', fontSize: 11.5, color: MUTED, fontWeight: 600 }}>
      <span data-noimg="">{nf(s.orders.size)} طلبية</span>
      <span>كمية {nf(s.qty)}</span>
      <bdi dir="ltr" style={{ fontWeight: 700, color: s.usd < 0 ? '#b91c1c' : INK, fontSize: 12 }}>{fmtVal(s.usd)} {currencyLabel}</bdi>
    </span>
  );

  return (
    <div dir="rtl" onClick={onClose} style={{ position: 'fixed', inset: 0, zIndex: 1100, background: 'rgba(15,23,42,.55)', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 12 }}>
      <div onClick={e => e.stopPropagation()} style={{ background: '#fff', borderRadius: 10, width: 'min(1500px, 100%)', height: '92vh', display: 'flex', flexDirection: 'column', boxShadow: '0 20px 50px rgba(0,0,0,.25)' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '10px 16px 8px', flexWrap: 'wrap' }}>
          <div style={{ fontSize: 16, fontWeight: 800, color: INK }}
            title={marketers ? 'كل مسوّق: ملف المسوقين + لكوديشن التطبيق + ترانزيت صيدلياته — نفس رقمه في الجدول' : 'كل مندوب: مبيعاته المؤكدة + ميركاتو وملف اللكوديشن باسمه، بلا تكرار'}>{title}</div>
          <span style={{ flex: 1 }} />
          {!loading && !err && (
            <span style={{ fontSize: 12, color: MUTED, fontWeight: 600 }}>
              {shownRange && <>المبيع <bdi style={{ color: INK, fontWeight: 700 }}>{shownRange}</bdi> · </>}
              {nf(groups.length)} محافظة · {nf(total.orders.size)} طلبية · <bdi dir="ltr" style={{ color: INK, fontWeight: 700 }}>{fmtVal(total.usd)} {currencyLabel}</bdi>
            </span>
          )}
          <button type="button" onClick={onClose} style={{ border: '1px solid #e5e7eb', background: '#fff', borderRadius: 6, width: 30, height: 30, cursor: 'pointer', fontSize: 14, color: MUTED }} aria-label="إغلاق">✕</button>
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: 6, padding: '0 16px 8px', borderBottom: `1px solid ${LINE}`, flexWrap: 'wrap' }}>
          <div style={{ display: 'inline-flex', gap: 2, background: HEAD_BG, borderRadius: 6, padding: 2 }}>
            <button type="button" style={chip(day === '')} onClick={() => setDay('')} title="كل أيام الشهر المختار في الصفحة">كل الأيام</button>
            <button type="button" style={chip(day === today)} onClick={() => setDay(today)}>اليوم</button>
          </div>
          <input type="date" value={day} max={today} onChange={e => setDay(e.target.value)} title="يوم معيّن"
            style={{ ...sel, padding: '5px 10px', direction: 'ltr' }} />
          <select value={province} onChange={e => { setProvince(e.target.value); setRepId(''); setItem(''); }} style={sel}>
            <option value="">كل المحافظات</option>
            {provinces.map(p => <option key={p} value={p}>{p}</option>)}
          </select>
          <select value={repId === '' ? '' : String(repId)} onChange={e => { setRepId(e.target.value ? Number(e.target.value) : ''); setItem(''); }} style={sel}>
            <option value="">كل المندوبين</option>
            {reps.map(([id, name]) => <option key={id} value={id}>{name}</option>)}
          </select>
          <select value={item} onChange={e => setItem(e.target.value)} style={{ ...sel, direction: item ? 'ltr' : 'rtl' }}>
            <option value="">كل الايتمات</option>
            {items.map(i => <option key={i} value={i}>{i}</option>)}
          </select>
          <input value={q} onChange={e => setQ(e.target.value)} placeholder="بحث: صيدلية / منطقة / مذخر / فاتورة"
            style={{ ...sel, flex: 1, minWidth: 180, maxWidth: 'none', padding: '5px 10px' }} />
          {(province || repId !== '' || item || q) && (
            <button type="button" onClick={() => { setProvince(''); setRepId(''); setItem(''); setQ(''); }} style={btn()}>مسح الفلاتر</button>
          )}
          {groups.length > 1 && (
            <button type="button" onClick={() => setCollapsed(anyOpen ? new Set(allKeys) : new Set())} style={btn()}>{anyOpen ? 'طيّ الكل' : 'فتح الكل'}</button>
          )}
          <button type="button" onClick={exportExcel} disabled={!!busy || loading || !shown.length} title="كل السطور المعروضة بعد الفلاتر (مع المطوية) + ورقة ملخص لكل مندوب"
            style={{ ...btn(!busy && !!shown.length), opacity: busy && busy !== 'xlsx' ? 0.5 : 1 }}>
            {busy === 'xlsx' ? 'جاري التصدير…' : 'إكسل'}
          </button>
          <button type="button" onClick={exportImage} disabled={!!busy || loading || !shown.length} title="صورة PNG للجدول كما يظهر الآن (المطوي يبقى مطوياً)"
            style={{ ...btn(!busy && !!shown.length), opacity: busy && busy !== 'png' ? 0.5 : 1 }}>
            {busy === 'png' ? 'جاري الحفظ…' : 'صورة'}
          </button>
          <button type="button" onClick={exportMatrixImage} disabled={!!busy || loading || !shown.length} title="صورة PNG: المندوبون ومحافظاتهم أفقياً × الايتمات عمودياً، والرقم = كمية كل مندوب من كل ايتم (حسب الفلاتر)"
            style={{ ...btn(!busy && !!shown.length), opacity: busy && busy !== 'matrix' ? 0.5 : 1 }}>
            {busy === 'matrix' ? 'جاري الحفظ…' : 'صورة الكميات'}
          </button>
        </div>

        <div ref={tableRef} style={{ flex: 1, overflow: 'auto', padding: '0 12px 12px' }}>
          {loading && <div style={{ color: '#64748b', padding: 24, textAlign: 'center' }}>جاري التحميل…</div>}
          {err && <div style={{ color: '#be123c', padding: 12 }}>{err}</div>}
          {!loading && !err && shown.length === 0 && (
            <div style={{ color: '#94a3b8', padding: 24, textAlign: 'center' }}>
              {rows.length ? 'لا نتائج لهذه الفلاتر.' : day ? `لا يوجد لكوديشن يوم ${day}.` : 'لا يوجد لكوديشن للفترة المختارة.'}
            </div>
          )}
          {!loading && !err && shown.length > 0 && (
            <FitToWidth>
            <table style={{ borderCollapse: 'collapse', width: '100%' }}>
              <thead>
                <tr>
                  <th style={th}>التاريخ</th>
                  <th style={th} data-noimg="">رقم الفاتورة</th>
                  <th style={th}>الصيدلية</th>
                  <th style={th}>المنطقة</th>
                  <th style={th}>المذخر</th>
                  <th style={th}>الايتم</th>
                  <th style={th}>الشركة</th>
                  <th style={{ ...th, textAlign: 'left' }}>الكمية</th>
                  <th style={{ ...th, textAlign: 'left' }}>البونص</th>
                  <th style={{ ...th, textAlign: 'left' }}>السعر</th>
                  <th style={{ ...th, textAlign: 'left' }}>القيمة ({currencyLabel})</th>
                  <th style={th} data-noimg="">المصدر</th>
                </tr>
              </thead>
              {groups.map(g => {
                const pk = `p:${g.province}`;
                const pOpen = !collapsed.has(pk);
                return (
                  <tbody key={pk}>
                    <tr onClick={() => toggle(pk)} style={{ cursor: 'pointer' }}>
                      <td colSpan={COLS} data-img-span={COLS - 2} style={{ padding: '6px 10px', background: HEAD_BG, borderTop: '2px solid #9ca3af', borderBottom: '1px solid #d1d5db' }}>
                        <span style={{ display: 'flex', alignItems: 'baseline', gap: 10, flexWrap: 'wrap' }}>
                          <span style={{ fontSize: 13.5, fontWeight: 800, color: INK }}><span style={{ color: '#9ca3af', fontSize: 11 }}>{pOpen ? '▾' : '◂'}</span> {g.province}</span>
                          {g.leader && <span data-noimg="" style={{ fontSize: 11.5, color: MUTED }}>التيم ليدر: <span style={{ color: '#374151', fontWeight: 600 }}>{g.leader}</span></span>}
                          <span data-noimg="" style={{ fontSize: 11.5, color: MUTED }}>· {nf(g.reps.length)} مندوب</span>
                        </span>
                      </td>
                    </tr>
                    {pOpen && g.reps.map(rp => {
                      const rk = `r:${g.province}|${rp.repUserId}`;
                      const rOpen = !collapsed.has(rk);
                      return [
                        <tr key={rk} onClick={() => toggle(rk)} style={{ cursor: 'pointer' }}>
                          <td colSpan={COLS} data-img-span={COLS - 2} style={{ padding: '5px 10px', paddingRight: 20, background: GROUP_BG, borderBottom: `1px solid ${LINE}` }}>
                            <span style={{ display: 'flex', alignItems: 'baseline', gap: 10, flexWrap: 'wrap' }}>
                              <span style={{ fontSize: 12.5, fontWeight: 700, color: INK }}><span style={{ color: '#9ca3af', fontSize: 10.5 }}>{rOpen ? '▾' : '◂'}</span> {rp.repName}</span>
                              <span style={{ flex: 1 }} />
                              {sumLine(rp.sum)}
                            </span>
                          </td>
                        </tr>,
                        ...(rOpen ? rp.lines.map((r, i) => (
                          <tr key={`${rk}#${i}`} style={{ background: '#fff' }}>
                            <td style={{ ...num, textAlign: 'right' }}>{r.date || dash}</td>
                            <td data-noimg="" style={{ ...td, direction: 'ltr', textAlign: 'right' }}>{r.invoice || dash}</td>
                            <td style={{ ...td, whiteSpace: 'normal', minWidth: 140 }}>{r.pharmacy || dash}</td>
                            <td style={td}>{r.area || dash}</td>
                            <td style={{ ...td, whiteSpace: 'normal' }}>{r.warehouse || dash}</td>
                            <td style={{ ...td, direction: 'ltr', textAlign: 'right', fontWeight: 600 }}>{r.item || dash}</td>
                            <td style={{ ...td, color: MUTED }}>{r.company || dash}</td>
                            <td style={{ ...num, color: r.quantity < 0 ? '#b91c1c' : undefined }}>{nf(r.quantity)}</td>
                            <td style={num}>{r.bonus ? nf(r.bonus) : dash}</td>
                            <td style={{ ...num, color: MUTED }}>{r.quantity ? fmtVal(r.usd / r.quantity) : dash}</td>
                            <td style={{ ...num, fontWeight: 600, color: r.usd < 0 ? '#b91c1c' : undefined }}>{fmtVal(r.usd)}</td>
                            <td data-noimg="" style={{ ...td, fontSize: 11, color: MUTED }} title={r.source}>{SOURCE_SHORT[r.source] ?? r.source}</td>
                          </tr>
                        )) : []),
                      ];
                    })}
                  </tbody>
                );
              })}
              <tfoot>
                <tr style={{ fontWeight: 700 }}>
                  <td colSpan={7} data-img-span={6} style={{ ...td, background: HEAD_BG, borderTop: '2px solid #9ca3af', textAlign: 'center' }}>المجموع<span data-noimg=""> — {nf(total.orders.size)} طلبية</span></td>
                  <td style={{ ...num, background: HEAD_BG, borderTop: '2px solid #9ca3af' }}>{nf(total.qty)}</td>
                  <td style={{ ...num, background: HEAD_BG, borderTop: '2px solid #9ca3af' }}>{total.bonus ? nf(total.bonus) : ''}</td>
                  <td style={{ ...num, background: HEAD_BG, borderTop: '2px solid #9ca3af' }} />
                  <td style={{ ...num, background: HEAD_BG, borderTop: '2px solid #9ca3af' }}>{fmtVal(total.usd)}</td>
                  <td data-noimg="" style={{ ...td, background: HEAD_BG, borderTop: '2px solid #9ca3af' }} />
                </tr>
              </tfoot>
            </table>
            </FitToWidth>
          )}
        </div>
      </div>
    </div>
  );
}
