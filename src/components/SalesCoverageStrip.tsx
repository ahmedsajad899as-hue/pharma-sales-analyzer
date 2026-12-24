// ════════════════════════════════════════════════════════════════════════════
// SalesCoverageStrip — «المبيع مرفوع لغاية يوم كذا» أعلى صفحة التقارير.
//
// ورقة تقويم بآخر يوم + شريط أيام الشهر (المغطّى ملوّن وآخر يوم ينبض)، كي يعرف
// القارئ فوراً أن أرقام الشهر من يوم 1 إلى 21 مثلاً لا الشهر كله.
//
// العنوان = ملف مبيع المكتب، لا أحدث تاريخ في كل الملفات: ميركاتو واللكوديشن
// يصلان يومياً فيسبقان ملف المكتب، ودمجها كان سيوحي بأن مبيع المكتب أحدث مما هو.
// ════════════════════════════════════════════════════════════════════════════

import { useEffect, useState, type CSSProperties } from 'react';
import { MONTH_ALL, MONTH_CUSTOM, MONTH_UNDATED } from './MonthChips';

type Source = 'office' | 'mercato' | 'condition';
interface Span { first: string; last: string }
export type CoverageBySource = Partial<Record<Source, Span>>;

const ORDER: Source[] = ['office', 'mercato', 'condition'];
const HEAD: Record<Source, string> = { office: 'المبيع مرفوع لغاية', mercato: 'مبيع ميركاتو مرفوع لغاية', condition: 'اللكوديشن مرفوع لغاية' };
const NAME: Record<Source, string> = { office: 'المكتب', mercato: 'ميركاتو', condition: 'اللكوديشن' };
const MONTHS = ['كانون الثاني', 'شباط', 'آذار', 'نيسان', 'أيار', 'حزيران', 'تموز', 'آب', 'أيلول', 'تشرين الأول', 'تشرين الثاني', 'كانون الأول'];
const DAYS = ['الأحد', 'الاثنين', 'الثلاثاء', 'الأربعاء', 'الخميس', 'الجمعة', 'السبت'];

const parse = (s: string) => { const [y, m, d] = s.split('-').map(Number); return new Date(y, m - 1, d); };
const dm = (d: Date) => `${d.getDate()}/${d.getMonth() + 1}`;

function ageLabel(d: Date): string {
  const now = new Date();
  const n = Math.round((new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime() - d.getTime()) / 86400000);
  if (n <= 0) return 'اليوم';
  if (n === 1) return 'أمس';
  if (n === 2) return 'قبل يومين';
  return n <= 10 ? `قبل ${n} أيام` : `قبل ${n} يوماً`;
}

export function SalesCoverageView({ bySource }: { bySource: CoverageBySource }) {
  const main = ORDER.find(s => bySource[s]);
  if (!main) return null;
  const first = parse(bySource[main]!.first), last = parse(bySource[main]!.last);
  const sameMonth = first.getFullYear() === last.getFullYear() && first.getMonth() === last.getMonth();
  const startDay = sameMonth ? first.getDate() : 1;
  const lastDay = last.getDate();
  const total = new Date(last.getFullYear(), last.getMonth() + 1, 0).getDate();
  const others = ORDER.filter(s => s !== main && bySource[s]);
  const range = !sameMonth ? `من ${dm(first)} إلى ${dm(last)}`
    : startDay === lastDay ? `يوم ${lastDay} فقط` : `من يوم ${startDay} إلى يوم ${lastDay}`;

  return (
    <div className="scv">
      <style>{COVERAGE_CSS}</style>
      <div className="scv-cal" aria-hidden="true">
        <span>{MONTHS[last.getMonth()]}</span>
        <b>{lastDay}</b>
      </div>
      <div className="scv-text">
        <div className="scv-title">{HEAD[main]} <strong>{DAYS[last.getDay()]} {lastDay} {MONTHS[last.getMonth()]}</strong></div>
        <div className="scv-sub">
          <span>{range}</span>
          <span className="scv-age">{ageLabel(last)}</span>
          {others.map(s => (
            <span key={s} className={`scv-src scv-${s}`}>{NAME[s]} لغاية <bdi dir="ltr">{dm(parse(bySource[s]!.last))}</bdi></span>
          ))}
        </div>
      </div>
      <div className="scv-days" aria-hidden="true">
        {Array.from({ length: total }, (_, i) => i + 1).map(d => (
          <i key={d} className={d === lastDay ? 'on end' : d >= startDay && d < lastDay ? 'on' : ''} style={{ '--i': d } as CSSProperties}>
            <span>{d}</span>
          </i>
        ))}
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
  return <SalesCoverageView key={query} bySource={data.bySource} />;
}

const COVERAGE_CSS = `
.scv { display:flex; align-items:center; gap:10px 14px; flex-wrap:wrap; width:100%; box-sizing:border-box; margin-top:10px; padding:9px 14px;
  border:1px solid #bfdbfe; border-radius:14px; background:linear-gradient(to left,#eff6ff,#f0fdfa); animation:scv-in .4s ease-out both; }
.scv-cal { flex-shrink:0; width:62px; border-radius:10px; overflow:hidden; background:#fff; text-align:center; box-shadow:0 3px 10px rgba(30,64,175,.18);
  transform-origin:top center; animation:scv-flip .55s .1s cubic-bezier(.2,.9,.3,1.2) both; }
.scv-cal span { display:block; background:#1d4ed8; color:#fff; font-size:10px; font-weight:700; padding:3px 2px; white-space:nowrap; }
.scv-cal b { display:block; font-size:25px; line-height:34px; font-weight:800; color:#0f172a; font-variant-numeric:tabular-nums; }
.scv-text { flex:1 1 250px; min-width:0; }
.scv-title { font-size:14px; font-weight:600; color:#334155; line-height:1.6; }
.scv-title strong { font-weight:800; color:#1d4ed8; }
.scv-sub { display:flex; flex-wrap:wrap; align-items:center; gap:4px 8px; font-size:12px; font-weight:600; color:#475569; }
.scv-age, .scv-src { border-radius:999px; padding:1px 9px; font-size:11px; font-weight:700; white-space:nowrap; }
.scv-age { background:#dbeafe; color:#1e40af; }
.scv-src { background:#fff; border:1px solid #cbd5e1; color:#475569; }
.scv-condition { border-color:#99f6e4; color:#0f766e; }
.scv-days { flex:1 1 430px; max-width:640px; display:flex; gap:2px; }
.scv-days i { flex:1 1 0; min-width:0; height:22px; border-radius:5px; background:#e2e8f0; color:#64748b; font-style:normal; font-size:9.5px; font-weight:700;
  display:grid; place-items:center; font-variant-numeric:tabular-nums; }
.scv-days i.on { background:#3b82f6; color:#fff; animation:scv-day .3s calc(var(--i) * 22ms) ease-out backwards; }
.scv-days i.end { background:#0f766e; transform:scale(1.18); animation:scv-day .3s calc(var(--i) * 22ms) ease-out backwards, scv-pulse 2.4s 1s ease-out infinite; }
@keyframes scv-in { from { opacity:0; transform:translateY(-6px); } }
@keyframes scv-flip { from { transform:perspective(300px) rotateX(-80deg); opacity:0; } }
@keyframes scv-day { from { background:#e2e8f0; transform:scaleY(.4); } }
@keyframes scv-pulse { 0% { box-shadow:0 0 0 0 rgba(15,118,110,.5); } 70%,100% { box-shadow:0 0 0 8px rgba(15,118,110,0); } }
@media (max-width:767px) {
  .scv { padding:9px 10px; }
  .scv-text { flex-basis:0; min-width:180px; }
  .scv-days { flex-basis:100%; }
  .scv-days i { height:14px; border-radius:3px; }
  .scv-days i span { display:none; }
}
@media (prefers-reduced-motion:reduce) { .scv, .scv-cal, .scv-days i.on, .scv-days i.end { animation:none; } }
`;
