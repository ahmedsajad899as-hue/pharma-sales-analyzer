// ════════════════════════════════════════════════════════════════════════════
// SalesCoverageStrip — شريط أيام الشهر في صفحة التقارير: إلى أي يوم المبيع مرفوع.
//
// العلامة = آخر يوم مبيع في ملف المكتب وملف ميركاتو. نفس اليوم ← علامة خضراء
// واحدة؛ يومان مختلفان ← المكتب أخضر نابض وميركاتو برتقالي يقفز، وتحت كلٍّ اسمه.
// اللكوديشن خارج الشريط عمداً (12-24): تصل يومياً ولا تمثّل رفع ملف.
// ════════════════════════════════════════════════════════════════════════════

import { useEffect, useState, type CSSProperties } from 'react';
import { MONTH_ALL, MONTH_CUSTOM, MONTH_UNDATED } from './MonthChips';

interface Span { first: string; last: string }
export type CoverageBySource = Partial<Record<'office' | 'mercato' | 'condition', Span>>;

const dm = (ymd: string) => `${Number(ymd.slice(8, 10))}/${Number(ymd.slice(5, 7))}`;

export function SalesCoverageView({ bySource, showMonth }: { bySource: CoverageBySource; showMonth?: boolean }) {
  const { office, mercato } = bySource;
  const spans = [office, mercato].filter((x): x is Span => !!x);
  if (spans.length === 0) return null;

  // التواريخ نصوص YYYY-MM-DD فالمقارنة النصية = الزمنية
  const latest = spans.map(x => x.last).sort().at(-1)!;
  const ym = latest.slice(0, 7);
  const total = new Date(Number(ym.slice(0, 4)), Number(ym.slice(5, 7)), 0).getDate();
  const dayIn = (d?: string) => (d?.startsWith(ym) ? Number(d.slice(8, 10)) : null);
  const first = spans.map(x => x.first).sort()[0];
  const start = dayIn(first) ?? 1;
  const end = Number(latest.slice(8, 10));
  const officeDay = dayIn(office?.last), mercatoDay = dayIn(mercato?.last);
  const differ = !!office && !!mercato && office.last !== mercato.last;
  // ما بعد آخر يوم للملف المتأخر: مرفوع من ملف واحد فقط ← لون أخف
  const bothUntil = differ ? Math.min(officeDay ?? 0, mercatoDay ?? 0) : end;
  // الملف المتأخر واقف في شهر سابق لا يظهر في الشريط ← يُذكر نصاً
  const behind = !differ ? null : officeDay == null ? `المكتب ${dm(office!.last)}` : mercatoDay == null ? `ميركاتو ${dm(mercato!.last)}` : null;
  const label = [office && `المكتب لغاية ${dm(office.last)}`, mercato && `ميركاتو لغاية ${dm(mercato.last)}`].filter(Boolean).join(' — ');

  return (
    <div className={`scv${differ ? ' scv-two' : ''}`} role="img" aria-label={`المبيع المرفوع: ${label}`} title={`المبيع المرفوع: ${label}`}>
      <style>{COVERAGE_CSS}</style>
      {(showMonth || behind) && <span className="scv-note">{[showMonth && `شهر ${Number(ym.slice(5, 7))}`, behind].filter(Boolean).join(' · ')}</span>}
      <div className="scv-days">
        {Array.from({ length: total }, (_, i) => i + 1).map(d => {
          const isOffice = d === officeDay, isMercato = d === mercatoDay && !isOffice;
          const cls = isOffice ? 'on end' : isMercato ? (differ ? 'on end2' : 'on end') : d >= start && d <= bothUntil ? 'on' : d >= start && d < end ? 'part' : '';
          return (
            <i key={d} className={cls} style={{ '--i': d } as CSSProperties}>
              <span>{d}</span>
              {differ && (isOffice || isMercato) && <em>{isOffice ? 'المكتب' : 'ميركاتو'}</em>}
            </i>
          );
        })}
      </div>
    </div>
  );
}

interface Props {
  fileIds: number[];
  token: string | null;
  month: string;
  fromDate: string;
  toDate: string;
  /** ينتظر حسم الشهر الافتراضي كي لا يومض بمدى كل الأشهر أولاً. */
  ready: boolean;
}

export default function SalesCoverageStrip({ fileIds, token, month, fromDate, toDate, ready }: Props) {
  const [data, setData] = useState<{ query: string; bySource: CoverageBySource } | null>(null);
  const [rev, setRev] = useState(0);

  useEffect(() => {
    const bump = () => setRev(v => v + 1);
    window.addEventListener('report-data-changed', bump);
    return () => window.removeEventListener('report-data-changed', bump);
  }, []);

  let query = '';
  if (ready && token && fileIds.length > 0 && month !== MONTH_UNDATED) {
    const p = new URLSearchParams({ fileIds: fileIds.join(',') });
    if (month === MONTH_CUSTOM) {
      // المدى المفتوح من طرف واحد: الخادم يشترط الطرفين
      if (fromDate || toDate) { p.set('startDate', fromDate || '2000-01-01'); p.set('endDate', toDate || '2100-01-01'); }
    } else if (month && month !== MONTH_ALL) p.set('month', month);
    query = p.toString();
  }

  useEffect(() => {
    if (!query || !token) return;
    const ctl = new AbortController();
    fetch(`/api/sales/date-range?${query}`, { headers: { Authorization: `Bearer ${token}` }, signal: ctl.signal })
      .then(r => { if (!r.ok) throw new Error(String(r.status)); return r.json(); })
      .then(j => setData({ query, bySource: j?.data?.bySource ?? {} }))
      .catch(() => { /* شريط توضيحي: فشله لا يعطّل التقرير */ });
    return () => ctl.abort();
  }, [query, token, rev]);

  // لا يُعرض مدى فترة سابقة تحت شهر مختار جديد
  if (!query || data?.query !== query) return null;
  return <SalesCoverageView key={query} bySource={data.bySource} showMonth={month === MONTH_ALL || month === MONTH_CUSTOM} />;
}

const COVERAGE_CSS = `
.scv { display:flex; align-items:center; gap:10px; width:100%; max-width:760px; box-sizing:border-box; margin-top:10px; padding:7px 16px;
  border-radius:12px; background:linear-gradient(to left,#eff6ff,#f0fdfa); }
.scv-two { padding-bottom:20px; }
.scv-note { flex-shrink:0; font-size:11.5px; font-weight:700; color:#475569; white-space:nowrap; }
.scv-days { flex:1; min-width:0; display:flex; gap:2px; }
.scv-days i { position:relative; flex:1 1 0; min-width:0; height:22px; border-radius:5px; background:#e2e8f0; color:#64748b; font-style:normal; font-size:9.5px; font-weight:700;
  display:grid; place-items:center; font-variant-numeric:tabular-nums; }
.scv-days i.on { background:#3b82f6; color:#fff; animation:scv-day .3s calc(var(--i) * 22ms) ease-out backwards; }
.scv-days i.part { background:#bfdbfe; color:#1e40af; }
.scv-days i.end { background:#0f766e; scale:1.18; z-index:1; animation:scv-day .3s calc(var(--i) * 22ms) ease-out backwards, scv-pulse 2.4s 1s ease-out infinite; }
.scv-days i.end2 { background:#c2410c; scale:1.18; z-index:1; animation:scv-day .3s calc(var(--i) * 22ms) ease-out backwards, scv-hop 1.8s 1s ease-in-out infinite; }
.scv-days em { position:absolute; top:100%; margin-top:2px; font-style:normal; font-size:9.5px; line-height:12px; font-weight:800; white-space:nowrap; }
.scv-days i.end em { color:#0f766e; }
.scv-days i.end2 em { color:#c2410c; }
/* يومان متجاوران: كل اسم يمتد بعيداً عن الآخر كي لا يتراكبا */
.scv-days i.end:has(~ i.end2) em, .scv-days i.end2:has(~ i.end) em { inset-inline-end:4px; }
.scv-days i.end ~ i.end2 em, .scv-days i.end2 ~ i.end em { inset-inline-start:4px; }
@keyframes scv-day { from { background:#e2e8f0; transform:scaleY(.4); } }
@keyframes scv-pulse { 0% { box-shadow:0 0 0 0 rgba(15,118,110,.5); } 70%,100% { box-shadow:0 0 0 8px rgba(15,118,110,0); } }
@keyframes scv-hop { 0%,60%,100% { transform:translateY(0); } 30% { transform:translateY(-4px); } }
@media (max-width:767px) {
  .scv { flex-wrap:wrap; gap:6px; padding:7px 16px; }
  .scv-two { padding-bottom:20px; }
  .scv-days { flex-basis:100%; gap:1.5px; }
  .scv-days i { height:18px; border-radius:3px; }
  .scv-days i:not(.end):not(.end2) span { display:none; }
  .scv-days i.end, .scv-days i.end2 { flex-grow:1.8; }
}
@media (prefers-reduced-motion:reduce) { .scv-days i.on, .scv-days i.end, .scv-days i.end2 { animation:none; } }
`;
