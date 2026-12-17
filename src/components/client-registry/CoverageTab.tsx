import { useMemo, useState } from 'react';
import { Client, inCoverage, isSold, isVisited, money, netIqd, num, Overview, pct } from './shared';

export type StateFilter = 'all' | 'sold' | 'unsold' | 'visited' | 'unvisited' | 'field' | 'noloc' | 'closed';
interface Row { key: string; total: number; sold: number; visited: number; field: number; located: number; net: number }
const NONE = 'غير محددة';

function group(clients: Client[], keyOf: (c: Client) => string): Row[] {
  const m = new Map<string, Row>();
  for (const c of clients) {
    const key = keyOf(c);
    let r = m.get(key);
    if (!r) { r = { key, total: 0, sold: 0, visited: 0, field: 0, located: 0, net: 0 }; m.set(key, r); }
    r.total++; r.net += netIqd(c);
    if (isSold(c)) r.sold++;
    if (isVisited(c)) r.visited++;
    if (c.inField) r.field++;
    if (c.lat != null) r.located++;
  }
  return [...m.values()].sort((a, b) => b.total - a.total);
}

const Meter = ({ part, whole, title }: { part: number; whole: number; title: string }) => (
  <div className="cr-meter" title={`${title}: ${num(part)} من ${num(whole)}`}>
    <i><i style={{ width: `${whole ? Math.min(100, part / whole * 100) : 0}%` }} /></i><span>{pct(part, whole)}</span>
  </div>
);

export default function CoverageTab({ data, province, setProvince, goTo }: {
  data: Overview; province: string; setProvince: (p: string) => void;
  goTo: (f: StateFilter, area?: string) => void;
}) {
  const [sort, setSort] = useState<keyof Row>('total');
  const base = useMemo(() => data.clients.filter(c => inCoverage(c) && (!province || (c.province ?? NONE) === province)), [data.clients, province]);
  const all = group(base, () => 'all')[0] ?? { key: '', total: 0, sold: 0, visited: 0, field: 0, located: 0, net: 0 };
  const rows = useMemo(
    () => group(base, c => (province ? c.areaLabel ?? c.areaName ?? NONE : c.province ?? NONE)).sort((a, b) => (b[sort] as number) - (a[sort] as number)),
    [base, province, sort],
  );
  const both = base.filter(c => isSold(c) && isVisited(c)).length;
  const reached = base.filter(c => isSold(c) || isVisited(c)).length;
  const t = data.totals;
  const parts: [string, { n: number; qty: number; iqd: number }, string][] = [
    ['زبائن مربوطون بالقاعدة', t.linked, ''],
    ['أسماء غير مربوطة بعد', t.unlinked, 'منها أسماء وردت في اللكوديشن أو الإرجاع وحدهما، والباقي في تبويب «غير مربوطة»'],
    ['مذاخر', t.warehouses, 'مبيع المكتب للمذاخر — تبويب «المذاخر»'],
    ['أسماء مُستثناة', t.ignored, 'علّمتها «ليس زبوناً»'],
    ['صفوف بلا اسم زبون', t.noName, 'الملف نفسه لا يحمل اسماً'],
  ];
  const sum = parts.reduce((s, p) => ({ n: s.n + p[1].n, qty: s.qty + p[1].qty, iqd: s.iqd + p[1].iqd }), { n: 0, qty: 0, iqd: 0 });
  const th = (k: keyof Row, label: string) => <th><button onClick={() => setSort(k)}>{label}{sort === k ? ' ↓' : ''}</button></th>;

  return (
    <>
      <div className="cr-tiles four">
        <button className="cr-tile" onClick={() => goTo('all')}><span>الصيدليات في {province || 'العراق'}</span><b>{num(all.total)}</b><span>المسجلة في القاعدة</span></button>
        <button className="cr-tile" onClick={() => goTo('sold')}><span>تم البيع لها</span><b>{num(all.sold)}</b><span>{pct(all.sold, all.total)} تغطية المبيعات</span></button>
        <button className="cr-tile" onClick={() => goTo('unsold')}><span>متبقٍّ بلا مبيع</span><b>{num(all.total - all.sold)}</b><span>{pct(all.total - all.sold, all.total)}</span></button>
        <button className="cr-tile" onClick={() => goTo('visited')}><span>تمت زيارتها</span><b>{num(all.visited)}</b><span>{pct(all.visited, all.total)} تغطية الزيارات</span></button>
        <button className="cr-tile" onClick={() => goTo('unvisited')}><span>متبقٍّ بلا زيارة</span><b>{num(all.total - all.visited)}</b><span>{pct(all.total - all.visited, all.total)}</span></button>
        <button className="cr-tile" onClick={() => goTo('field')}><span>وصلها المندوبون في السيرفي</span><b>{num(all.field)}</b><span>{pct(all.field, all.total)} سُجّلت ميدانياً</span></button>
        <button className="cr-tile" onClick={() => goTo('noloc')}><span>بلا موقع على الخريطة</span><b>{num(all.total - all.located)}</b><span>محددة الموقع: {pct(all.located, all.total)}</span></button>
        <div className="cr-tile"><span>زيارة ومبيع معاً</span><b>{num(both)}</b><span>لم نصلها إطلاقاً: {num(all.total - reached)}</span></div>
      </div>

      <div className="cr-card">
        <div className="cr-row" style={{ marginBottom: 8 }}>
          <strong>{province ? `مناطق ${province}` : 'حسب المحافظة'}</strong>
          {province && <button className="cr-btn" onClick={() => setProvince('')}>كل المحافظات</button>}
          <span className="cr-grow" /><span className="cr-muted">{province ? 'اضغط المنطقة لعرض صيدلياتها' : 'اضغط المحافظة لعرض مناطقها'}</span>
        </div>
        <div className="cr-table-wrap">
          <table className="cr-table">
            <thead><tr><th>{province ? 'المنطقة' : 'المحافظة'}</th>{th('total', 'الصيدليات')}{th('sold', 'تم البيع لها')}<th>التغطية</th><th>المتبقي</th>{th('visited', 'تمت زيارتها')}<th>نسبة الزيارة</th>{th('located', 'محددة الموقع')}{th('net', 'صافي المبيعات')}<th>الحصة</th></tr></thead>
            <tbody>
              {rows.map(r => (
                <tr key={r.key}>
                  <td><button className="cr-link" onClick={() => (province ? goTo('all', r.key) : setProvince(r.key))}>{r.key}</button></td>
                  <td className="n">{num(r.total)}</td>
                  <td className="n">{num(r.sold)}</td>
                  <td><Meter part={r.sold} whole={r.total} title="تم البيع لها" /></td>
                  <td className="n">{num(r.total - r.sold)}</td>
                  <td className="n">{num(r.visited)}</td>
                  <td><Meter part={r.visited} whole={r.total} title="تمت زيارتها" /></td>
                  <td className="n">{num(r.located)}</td>
                  <td className="n" title={`${num(r.net)} د.ع`}>{money(r.net)}</td>
                  <td className="n">{pct(r.net, all.net)}</td>
                </tr>
              ))}
              {!rows.length && <tr><td colSpan={10} className="cr-muted">لا صيدليات هنا.</td></tr>}
            </tbody>
          </table>
        </div>
      </div>

      <div className="cr-card">
        <strong>كل المبيعات في الفترة (العراق كله)</strong>
        <div className="cr-muted" style={{ margin: '4px 0 8px' }}>صافي بعد طرح الإرجاع وبلا تكرار بين ميركاتو واللكوديشن والمكتب. لا يُستبعد أي صف بسبب اسمه: ما لم يُربط يظهر هنا بمبلغه.</div>
        <div className="cr-table-wrap">
          <table className="cr-table">
            <thead><tr><th>القسم</th><th>صفوف</th><th>الكمية</th><th>القيمة (د.ع)</th><th>الحصة</th></tr></thead>
            <tbody>
              {parts.filter(p => p[1].n > 0).map(([label, s, hint]) => (
                <tr key={label}><td><b>{label}</b>{hint && <div className="cr-sub">{hint}</div>}</td><td className="n">{num(s.n)}</td><td className="n">{num(s.qty)}</td><td className="n" title={num(s.iqd)}>{money(s.iqd)}</td><td className="n">{pct(s.iqd, sum.iqd)}</td></tr>
              ))}
              <tr><td><b>المجموع</b></td><td className="n"><b>{num(sum.n)}</b></td><td className="n"><b>{num(sum.qty)}</b></td><td className="n" title={num(sum.iqd)}><b>{money(sum.iqd)}</b></td><td className="n">100%</td></tr>
            </tbody>
          </table>
        </div>
        {t.undatedRows > 0 && <div className="cr-muted" style={{ marginTop: 8 }}>{num(t.undatedRows)} صف بلا تاريخ في ملفه لا يدخل أي فترة ولا هذا المجموع.</div>}
        {data.visitsUnlinked > 0 && <div className="cr-muted" style={{ marginTop: 4 }}>{num(data.visitsUnlinked)} زيارة من {num(data.visitsLinked + data.visitsUnlinked)} لأسماء لم تُربط بعد.</div>}
      </div>
    </>
  );
}
