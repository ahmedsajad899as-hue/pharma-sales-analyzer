// ════════════════════════════════════════════════════════════════════════════
// SalesCoverageStrip — شريط أيام الشهر في صفحة التقارير: إلى أي يوم المبيع مرفوع.
//
// العلامة = آخر يوم مبيع في ملف المكتب وملف ميركاتو. نفس اليوم ← علامة خضراء
// واحدة؛ يومان مختلفان ← المكتب أخضر نابض وميركاتو برتقالي يقفز، وتحت كلٍّ اسمه.
// الضغط على يوم = المبيع من أول الشهر لغاية ذلك اليوم (12-28)؛ الضغط عليه ثانية = كل الشهر.
// اللكوديشن خارج الشريط عمداً (12-24): تصل يومياً ولا تمثّل رفع ملف.
// ════════════════════════════════════════════════════════════════════════════

import { useEffect, useState, type CSSProperties } from 'react';
import { MONTH_ALL, MONTH_CUSTOM, MONTH_UNDATED, baseMonth, monthUpTo, upToDay } from './MonthChips';

interface Span { first: string; last: string }
export type CoverageBySource = Partial<Record<'office' | 'mercato' | 'condition', Span>>;

const dm = (ymd: string) => `${Number(ymd.slice(8, 10))}/${Number(ymd.slice(5, 7))}`;

export function SalesCoverageView({ bySource, showMonth, picked = null, onPick }: {
  bySource: CoverageBySource; showMonth?: boolean;
  /** اليوم المختار: المبيع معروض لغايته. */
  picked?: number | null;
  /** يستقبل '2026-12@15' أو '2026-12' (كل الشهر). */
  onPick?: (month: string) => void;
}) {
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

  const Day = onPick ? 'button' : 'i';

  return (
    <div className={`scv${differ ? ' scv-two' : ''}${onPick ? ' scv-pick' : ''}`} role={onPick ? 'group' : 'img'} aria-label={`المبيع المرفوع: ${label}`} title={onPick ? undefined : `المبيع المرفوع: ${label}`}>
      <style>{COVERAGE_CSS}</style>
      {(showMonth || behind) && <span className="scv-note">{[showMonth && `شهر ${Number(ym.slice(5, 7))}`, behind].filter(Boolean).join(' · ')}</span>}
      <div className="scv-days">
        {Array.from({ length: total }, (_, i) => i + 1).map(d => {
          const isOffice = d === officeDay, isMercato = d === mercatoDay && !isOffice;
          const cls = isOffice ? 'on end' : isMercato ? (differ ? 'on end2' : 'on end') : d >= start && d <= bothUntil ? 'on' : d >= start && d < end ? 'part' : '';
          return (
            <Day key={d} className={`scv-d ${cls}${picked && d > picked ? ' off' : ''}${d === picked ? ' sel' : ''}`} style={{ '--i': d } as CSSProperties}
              {...(onPick ? {
                type: 'button' as const, 'aria-pressed': d === picked,
                title: d === picked ? 'إلغاء الاختيار وعرض كل الشهر' : `عرض المبيع من يوم 1 لغاية يوم ${d}`,
                onClick: () => onPick(d === picked ? ym : monthUpTo(ym, d)),
              } : {})}>
              <span>{d}</span>
              {differ && (isOffice || isMercato) && <em>{isOffice ? 'المكتب' : 'ميركاتو'}</em>}
            </Day>
          );
        })}
      </div>
      {onPick && picked && (
        <button type="button" className="scv-clear" onClick={() => onPick(ym)} title="عرض كل الشهر">من 1 لغاية {picked} ✕</button>
      )}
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
  onPick?: (month: string) => void;
}

export default function SalesCoverageStrip({ fileIds, token, month, fromDate, toDate, ready, onPick }: Props) {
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
    } else if (month && month !== MONTH_ALL) p.set('month', baseMonth(month)); // الشريط يبقى للشهر كله ولو اختير يوم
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
  return <SalesCoverageView key={query} bySource={data.bySource} showMonth={month === MONTH_ALL || month === MONTH_CUSTOM} picked={upToDay(month)} onPick={onPick} />;
}

const COVERAGE_CSS = `
.scv { display:flex; align-items:center; gap:10px; width:100%; max-width:760px; box-sizing:border-box; margin-top:10px; padding:7px 16px;
  border-radius:12px; background:linear-gradient(to left,#eff6ff,#f0fdfa); }
.scv-two { padding-bottom:20px; }
.scv-note { flex-shrink:0; font-size:11.5px; font-weight:700; color:#475569; white-space:nowrap; }
.scv-days { flex:1; min-width:0; display:flex; gap:2px; }
.scv-days .scv-d { position:relative; flex:1 1 0; min-width:0; height:22px; border-radius:5px; background:#e2e8f0; color:#64748b; font-style:normal; font-size:9.5px; font-weight:700;
  display:grid; place-items:center; font-variant-numeric:tabular-nums; }
.scv-days .scv-d.on { background:#3b82f6; color:#fff; animation:scv-day .3s calc(var(--i) * 22ms) ease-out backwards; }
.scv-days .scv-d.part { background:#bfdbfe; color:#1e40af; }
.scv-days .scv-d.end { background:#0f766e; scale:1.18; z-index:1; animation:scv-day .3s calc(var(--i) * 22ms) ease-out backwards, scv-pulse 2.4s 1s ease-out infinite; }
.scv-days .scv-d.end2 { background:#c2410c; scale:1.18; z-index:1; animation:scv-day .3s calc(var(--i) * 22ms) ease-out backwards, scv-hop 1.8s 1s ease-in-out infinite; }
.scv-days em { position:absolute; top:100%; margin-top:2px; font-style:normal; font-size:9.5px; line-height:12px; font-weight:800; white-space:nowrap; }
.scv-days .scv-d.end em { color:#0f766e; }
.scv-days .scv-d.end2 em { color:#c2410c; }
/* يومان متجاوران: كل اسم يمتد بعيداً عن الآخر كي لا يتراكبا */
.scv-days .scv-d.end:has(~ .scv-d.end2) em, .scv-days .scv-d.end2:has(~ .scv-d.end) em { inset-inline-end:4px; }
.scv-days .scv-d.end ~ .scv-d.end2 em, .scv-days .scv-d.end2 ~ .scv-d.end em { inset-inline-start:4px; }
.scv-days button { border:0; padding:0; font-family:inherit; cursor:pointer; }
.scv-days button:hover { filter:brightness(.92); }
.scv-days button:focus-visible { outline:2px solid #0f172a; outline-offset:1px; z-index:2; }
.scv-days .off { opacity:.35; }
.scv-days .sel { box-shadow:0 0 0 2px #fff, 0 0 0 4px #0f172a; z-index:2; }
.scv-days .sel.end, .scv-days .sel.end2 { animation:none; }
.scv-clear { flex-shrink:0; border:1px solid #0f172a; background:#fff; color:#0f172a; border-radius:999px; padding:2px 10px; font-family:inherit; font-size:11.5px; font-weight:700; white-space:nowrap; cursor:pointer; }
@keyframes scv-day { from { background:#e2e8f0; transform:scaleY(.4); } }
@keyframes scv-pulse { 0% { box-shadow:0 0 0 0 rgba(15,118,110,.5); } 70%,100% { box-shadow:0 0 0 8px rgba(15,118,110,0); } }
@keyframes scv-hop { 0%,60%,100% { transform:translateY(0); } 30% { transform:translateY(-4px); } }
@media (max-width:767px) {
  .scv { flex-wrap:wrap; gap:6px; padding:7px 16px; }
  .scv-two { padding-bottom:20px; }
  .scv-days { flex-basis:100%; gap:1.5px; }
  .scv-days .scv-d { height:18px; border-radius:3px; }
  .scv:not(.scv-pick) .scv-d:not(.end):not(.end2) span { display:none; }
  .scv-days .scv-d.end, .scv-days .scv-d.end2 { flex-grow:1.8; }
  /* قابل للضغط: ثلاثة صفوف بأرقام ومربعات أكبر للإصبع */
  .scv-pick .scv-days { display:grid; grid-template-columns:repeat(11,1fr); gap:5px; }
  .scv-pick.scv-two .scv-days { row-gap:16px; margin-bottom:14px; }
  .scv-pick.scv-two { padding-bottom:7px; }
  .scv-pick .scv-days .scv-d { height:28px; border-radius:6px; font-size:11.5px; }
}
@media (prefers-reduced-motion:reduce) { .scv-days .scv-d.on, .scv-days .scv-d.end, .scv-days .scv-d.end2 { animation:none; } }
`;
