import './AiCostReport.css';

// عرض «مصاريف الذكاء» — مشترك بين صفحة المستخدم ومعاينة الماستر. السيرفر: server/lib/aiBilling.js
interface Group { key: string; label: string; ops: number; tokens: number; cost?: number; unitPrice: number; price: number }
export interface CostReport {
  month: string; months: string[]; showAiCost: boolean; unpriced: number; hasPricing: boolean;
  totals: { ops: number; tokens: number; price: number; fixed: number; cost?: number };
  groups: Group[];
  trend: { month: string; ops: number; cost?: number }[];
  fixed: { name: string; usd: number }[];
  subscription: { amount: number; currency: 'USD' | 'IQD'; note: string };
}

const n = (v: number) => v.toLocaleString('en-US');
const usd = (v: number) => `$${v.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: v > 0 && v < 1 ? 4 : 2 })}`;
const monthLabel = (m: string) => `${Number(m.slice(5))} / ${m.slice(0, 4)}`;

export default function AiCostReport({ data, onMonth }: { data: CostReport; onMonth: (m: string) => void }) {
  const { totals: t, subscription: s } = data;
  const max = Math.max(1, ...data.trend.map(x => x.ops));
  const hasExpense = data.showAiCost || data.fixed.length > 0;
  return (
    <div className="aic" dir="rtl">
      <div className="aic-bar">
        <span className="aic-muted">الأرقام لكل حسابات البرنامج مجتمعة، لا لحسابك وحده.</span>
        <select aria-label="الشهر" value={data.month} onChange={e => onMonth(e.target.value)}>
          {data.months.map(m => <option key={m} value={m}>شهر {monthLabel(m)}</option>)}
        </select>
      </div>

      {(s.amount > 0 || s.note) && (
        <div className="aic-box aic-sub">
          {s.amount > 0 && <><span className="aic-muted">الاشتراك الشهري</span><div><b><bdi>{s.currency === 'IQD' ? `${n(s.amount)} د.ع` : usd(s.amount)}</bdi></b></div></>}
          {s.note && <p>{s.note}</p>}
        </div>
      )}

      <div className="aic-stats">
        <div className="aic-box"><span>عمليات الذكاء</span><b>{n(t.ops)}</b></div>
        <div className="aic-box"><span>البيانات المعالجة (توكن)</span><b>{n(t.tokens)}</b></div>
        {t.cost != null && <div className="aic-box"><span>كلفة الذكاء</span><b><bdi>{usd(t.cost)}</bdi></b></div>}
        {data.fixed.length > 0 && <div className="aic-box"><span>مصاريف التشغيل</span><b><bdi>{usd(t.fixed)}</bdi></b></div>}
        {t.cost != null && data.fixed.length > 0 && <div className="aic-box"><span>مجموع المصاريف</span><b><bdi>{usd(t.cost + t.fixed)}</bdi></b></div>}
        {data.hasPricing && <div className="aic-box"><span>تسعيرة الخدمة</span><b><bdi>{usd(t.price)}</bdi></b></div>}
      </div>

      <div className="aic-box">
        <h3>ماذا نفّذ الذكاء هذا الشهر</h3>
        {!data.groups.length ? <span className="aic-muted">لا عمليات في هذا الشهر.</span> : (
          <div className="aic-scroll"><table>
            <thead><tr><th>النشاط</th><th>العمليات</th><th>التوكنز</th>{data.showAiCost && <th>الكلفة</th>}{data.hasPricing && <><th>سعر العملية</th><th>التسعيرة</th></>}</tr></thead>
            <tbody>{data.groups.map(g => (
              <tr key={g.key}><td>{g.label}</td><td>{n(g.ops)}</td><td>{n(g.tokens)}</td>
                {g.cost != null && <td><bdi>{usd(g.cost)}</bdi></td>}
                {data.hasPricing && <><td><bdi>{g.unitPrice ? usd(g.unitPrice) : '—'}</bdi></td><td><bdi>{g.unitPrice ? usd(g.price) : '—'}</bdi></td></>}
              </tr>
            ))}</tbody>
          </table></div>
        )}
      </div>

      {data.fixed.length > 0 && (
        <div className="aic-box">
          <h3>مصاريف التشغيل الشهرية</h3>
          <table>
            <tbody>{data.fixed.map((f, i) => <tr key={i}><td>{f.name}</td><td><bdi>{usd(f.usd)}</bdi></td></tr>)}</tbody>
            <tfoot><tr><td>المجموع</td><td><bdi>{usd(t.fixed)}</bdi></td></tr></tfoot>
          </table>
        </div>
      )}

      <div className="aic-box">
        <h3>العمليات في آخر 6 أشهر</h3>
        <div className="aic-trend">{data.trend.map(x => (
          <div key={x.month}><span>{monthLabel(x.month)}</span><i style={{ width: `${(x.ops / max) * 100}%` }} />
            <span>{n(x.ops)}{x.cost != null && <> · <bdi>{usd(x.cost)}</bdi></>}</span></div>
        ))}</div>
      </div>

      {(hasExpense || data.hasPricing) && (
        <ul className="aic-notes aic-muted">
          {data.showAiCost && <li>كلفة الذكاء تقدير: التوكنز المسجّلة لكل عملية × السعر المعلن من الشركة المزوّدة (Google / Anthropic).</li>}
          {data.unpriced > 0 && <li>{n(data.unpriced)} من نداءات الذكاء هذا الشهر بلا كلفة محسوبة لأن المزوّد لم يُرجع عدد توكنزها.</li>}
          {data.hasPricing && <li>تسعيرة الخدمة هي سعر البرنامج لكل عملية ناجحة، وليست ما يُدفع للشركة المزوّدة.</li>}
        </ul>
      )}
    </div>
  );
}
