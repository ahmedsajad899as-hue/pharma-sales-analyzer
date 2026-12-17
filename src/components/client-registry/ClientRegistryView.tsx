/**
 * قاعدة الزبائن — قاعدة واحدة لكل المكاتب. العرض مشترك بين صفحة المكاتب والشركات ولوحة السوبر أدمن.
 * لكل صيدلية سجل واحد باسم ثابت، تُجمع تحته المبيعات والإرجاع والزيارات والطلبيات
 * من كل الملفات وقت القراءة. لا يُعدَّل أي ملف ولا يُخفى أي مبيع.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import ClientProfile, { EditForm } from './ClientProfile';
import ClientsMap from './ClientsMap';
import CoverageTab, { StateFilter } from './CoverageTab';
import { DoctorsTab, type Doctor } from './DoctorsTab';
import { HistoryTab, SourcesTab } from './SourcesTab';
import { DuplicatesTab, UnlinkedTab, WarehousesTab } from './ReviewTabs';
import { Call, CHANNEL_LABEL, Channel, Client, day, fold, inCoverage, isSold, isVisited, KIND_LABEL, Modal, money, netIqd, num, Overview, RegistryCtx } from './shared';
import './client-registry.css';

interface Props {
  /** مثل `${API}/api/client-registry` */
  base: string;
  headers: () => Record<string, string>;
  /** officeId=… للسوبر أدمن */
  query?: string;
}
type Tab = 'list' | 'doctors' | 'sources' | 'history' | 'coverage' | 'map' | 'unlinked' | 'duplicates' | 'warehouses';
const STATES: [StateFilter, string][] = [
  ['all', 'الكل'], ['sold', 'تم البيع لها'], ['unsold', 'بلا مبيع'], ['visited', 'تمت زيارتها'], ['unvisited', 'بلا زيارة'],
  ['field', 'وصلها المندوبون'], ['noloc', 'بلا موقع'], ['closed', 'مغلقة'],
];
const PROVINCES = ['بغداد', 'البصرة', 'نينوى', 'أربيل', 'السليمانية', 'دهوك', 'كركوك', 'ديالى', 'الأنبار', 'بابل', 'كربلاء', 'النجف', 'واسط', 'صلاح الدين', 'القادسية', 'ميسان', 'ذي قار', 'المثنى'];
const NONE = 'غير محددة';
const PAGE = 150;

const matches: Record<StateFilter, (c: Client) => boolean> = {
  all: () => true,
  sold: isSold, unsold: c => inCoverage(c) && !isSold(c),
  visited: isVisited, unvisited: c => inCoverage(c) && !isVisited(c),
  field: c => c.inField, noloc: c => c.lat == null && c.status === 'active', closed: c => c.status === 'closed',
};
type SortKey = 'net' | 'name' | 'last' | 'visits';
const SORT: Record<SortKey, (a: Client, b: Client) => number> = {
  net: (a, b) => netIqd(b) - netIqd(a) || a.name.localeCompare(b.name, 'ar'),
  name: (a, b) => a.name.localeCompare(b.name, 'ar'),
  last: (a, b) => (b.last ?? 0) - (a.last ?? 0),
  visits: (a, b) => (b.visits ?? 0) - (a.visits ?? 0),
};

export default function ClientRegistryView({ base, headers, query = '' }: Props) {
  const [tab, setTab] = useState<Tab>('list');
  const [data, setData] = useState<Overview | null>(null);
  const [loading, setLoading] = useState(false);
  const [err, setErr] = useState('');
  const [msg, setMsg] = useState('');
  const [range, setRange] = useState({ from: '', to: '' });
  const [q, setQ] = useState('');
  const [province, setProvince] = useState('');
  const [area, setArea] = useState('');
  const [state, setState] = useState<StateFilter>('all');
  const [sort, setSort] = useState<SortKey>('net');
  const [limit, setLimit] = useState(PAGE);
  const [openId, setOpenId] = useState<number | null>(null);
  const [adding, setAdding] = useState(false);
  const seq = useRef(0);
  const msgTimer = useRef<number>();

  const call: Call = useCallback(async (path, method = 'GET', body) => {
    const clean = path.replace(/[?&]$/, '');
    const url = `${base}${clean}${query ? (clean.includes('?') ? '&' : '?') + query : ''}`;
    const r = await fetch(url, {
      method, headers: { ...headers(), ...(body ? { 'Content-Type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined,
    });
    const j = await r.json().catch(() => ({}));
    if (!r.ok || j.success === false) throw new Error(j.error || 'تعذّر الاتصال بالخادم، حاول ثانيةً');
    return j;
  }, [base, headers, query]);

  const period = [range.from && `from=${range.from}`, range.to && `to=${range.to}`].filter(Boolean).join('&');
  const load = useCallback(async (fresh = false) => {
    const my = ++seq.current;
    setLoading(true);
    try {
      const j = await call<Overview>(`/?${[period, fresh && 'fresh=1'].filter(Boolean).join('&')}`);
      if (my === seq.current) { setData(j); setErr(''); }
    } catch (e) { if (my === seq.current) setErr((e as Error).message); }
    finally { if (my === seq.current) setLoading(false); }
  }, [call, period]);
  useEffect(() => { load(); }, [load]);

  const fail = useCallback((e: unknown) => setErr((e as Error).message), []);
  const open = useCallback((id: number) => setOpenId(id), []);
  const changed = useCallback((m?: string) => {
    setErr('');
    if (m) { setMsg(m); window.clearTimeout(msgTimer.current); msgTimer.current = window.setTimeout(() => setMsg(''), 4000); }
    load();
  }, [load]);

  const clients = useMemo(() => data?.clients ?? [], [data]);
  const provinces = useMemo(() => {
    const n = new Map<string, number>();
    for (const c of clients) n.set(c.province ?? NONE, (n.get(c.province ?? NONE) ?? 0) + 1);
    return [...n].sort((a, b) => b[1] - a[1]);
  }, [clients]);
  const areaOf = (c: Client) => c.areaLabel ?? c.areaName ?? NONE;
  const inPlace = useMemo(() => clients.filter(c => !province || (c.province ?? NONE) === province), [clients, province]);
  const areas = useMemo(() => {
    const n = new Map<string, number>();
    for (const c of inPlace) n.set(areaOf(c), (n.get(areaOf(c)) ?? 0) + 1);
    return [...n].sort((a, b) => a[0].localeCompare(b[0], 'ar'));
  }, [inPlace]);
  const scoped = useMemo(() => {
    const words = fold(q).split(' ').filter(Boolean);
    return inPlace.filter(c => (!area || areaOf(c) === area)
      && (!words.length || words.every(w => fold(`${c.name} ${c.areaName ?? ''} ${c.phone ?? ''} ${c.ownerName ?? ''} ${c.aka.join(' ')}`).includes(w))));
  }, [inPlace, area, q]);
  const rows = useMemo(() => scoped.filter(matches[state]).sort(SORT[sort]), [scoped, state, sort]);

  const goTo = (f: StateFilter, a = '') => { setState(f); setArea(a); setQ(''); setLimit(PAGE); setTab('list'); };
  const exportXlsx = async () => {
    try {
      const XLSX = await import('xlsx');
      const iso = (t?: number) => (t ? new Date(t).toISOString().slice(0, 10) : '');
      const { doctors } = await call<{ doctors: Doctor[] }>('/doctors');
      const ws = XLSX.utils.json_to_sheet(rows.map(c => ({
        'الاسم': c.name, 'النوع': KIND_LABEL[c.kind], 'المحافظة': c.province ?? '', 'المنطقة': c.areaName ?? '', 'العنوان': c.address ?? '', 'الهاتف': c.phone ?? '', 'صاحبها': c.ownerName ?? '',
        ...Object.fromEntries((Object.keys(CHANNEL_LABEL) as Channel[]).map(k => [`${CHANNEL_LABEL[k]} (د.ع)`, Math.round(c.ch?.[k]?.iqd ?? 0)])),
        'الصافي (د.ع)': Math.round(netIqd(c)), 'آخر مبيع': iso(c.last), 'الزيارات': c.visits ?? 0, 'آخر زيارة': iso(c.lastVisit),
        'خط العرض': c.lat ?? '', 'خط الطول': c.lng ?? '', 'الحالة': c.status === 'closed' ? 'مغلقة' : 'مفتوحة', 'الأطباء': c.doctors, 'أسماء أخرى': c.aka.join('، '),
      })));
      const wb = XLSX.utils.book_new();
      wb.Workbook = { Views: [{ RTL: true }] };
      XLSX.utils.book_append_sheet(wb, ws, 'الزبائن');
      const shown = doctors.filter(d => !province || (d.province ?? NONE) === province);
      XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(shown.map(d => ({
        'الطبيب': d.name, 'الاختصاص': d.specialty ?? '', 'المحافظة': d.province ?? '', 'المنطقة': d.areaName ?? '', 'الهاتف': d.phone ?? '',
        'الصيدليات': [...d.clients.map(c => c.name), ...d.unknown].join('، '),
      }))), 'الأطباء');
      XLSX.writeFile(wb, 'قاعدة الزبائن.xlsx');
    } catch (e) { fail(e); }
  };

  const ctx = useMemo(() => ({ call, period, clients, provinces: PROVINCES, manage: !!data?.caps.manage, open, changed, fail }), [call, period, clients, data?.caps.manage, open, changed, fail]);
  const TABS: [Tab, string, number | null][] = [
    ['list', 'الصيدليات', clients.length], ['doctors', 'الأطباء', data?.doctorsTotal ?? null], ['coverage', 'التغطية', null], ['map', 'الخريطة', null],
    ...(data?.caps.manage ? [['sources', 'المصادر', null]] as [Tab, string, null][] : []),
    ['unlinked', 'غير مربوطة', data?.unlinkedNames ?? null],
    ...(data?.caps.manage ? [['duplicates', 'تكرار محتمل', null]] as [Tab, string, null][] : []),
    ...(data?.caps.warehouses ? [['warehouses', 'المذاخر', null]] as [Tab, string, null][] : []),
    ...(data?.caps.manage ? [['history', 'السجل', null]] as [Tab, string, null][] : []),
  ];
  const monthSelect = (k: 'from' | 'to', label: string) => (
    <select className="cr-input" aria-label={label} value={range[k]} onChange={e => setRange(r => ({ ...r, [k]: e.target.value }))}>
      <option value="">{label}</option>
      {(data?.months ?? []).map(m => <option key={m} value={m}>{m}</option>)}
    </select>
  );

  if (!data) {
    return <div className="cr"><div className="cr-card">{err
      ? <><div className="cr-err">{err}</div><button className="cr-btn" style={{ marginTop: 10 }} onClick={() => load()}>إعادة المحاولة</button></>
      : <span className="cr-muted">جاري تحميل القاعدة… أول مرة تُجمع الأسماء من كل ملفات المبيعات فتأخذ وقتاً أطول.</span>}</div></div>;
  }
  return (
    <RegistryCtx.Provider value={ctx}>
      <div className="cr">
        <div className="cr-tabs" role="tablist">
          {TABS.map(([id, label, n]) => <button key={id} role="tab" aria-selected={tab === id} className={`cr-btn${tab === id ? ' on' : ''}`} onClick={() => setTab(id)}>{label}{n != null && <> <small>{num(n)}</small></>}</button>)}
        </div>
        <div className="cr-row">
          {monthSelect('from', 'من أول شهر')}{monthSelect('to', 'إلى آخر شهر')}
          <select className="cr-input" aria-label="المحافظة" value={province} onChange={e => { setProvince(e.target.value); setArea(''); setLimit(PAGE); }}>
            <option value="">كل المحافظات</option>
            {provinces.map(([p, n]) => <option key={p} value={p}>{p} ({num(n)})</option>)}
          </select>
          <button className="cr-btn" disabled={loading} onClick={() => load(true)}>{loading ? 'جاري التحديث…' : 'تحديث'}</button>
          {msg && <span className="cr-toast" role="status">✓ {msg}</span>}
          <span className="cr-grow" />
          <span className="cr-muted">{data.accounts.length ? `المبيعات من الملفات المفعّلة في ${data.accounts[0].own ? 'حسابك' : `حساب ${data.accounts.map(a => a.name).join('، ')}`}` : 'لا ملفات مبيعات مفعّلة — تُفعَّل من صفحة الرفع'}</span>
        </div>
        {err && <div className="cr-err" role="alert">{err}</div>}

        {tab === 'list' && (
          <div className="cr-card">
            <div className="cr-row" style={{ marginBottom: 8 }}>
              <input className="cr-input" style={{ flex: '1 1 200px', maxWidth: 320 }} placeholder="بحث بالاسم أو المنطقة أو الهاتف…" value={q} onChange={e => { setQ(e.target.value); setLimit(PAGE); }} />
              <select className="cr-input" aria-label="المنطقة" value={area} onChange={e => { setArea(e.target.value); setLimit(PAGE); }}>
                <option value="">كل المناطق</option>
                {areas.map(([a, n]) => <option key={a} value={a}>{a} ({num(n)})</option>)}
              </select>
              <select className="cr-input" aria-label="الترتيب" value={sort} onChange={e => setSort(e.target.value as SortKey)}>
                <option value="net">الأعلى مبيعاً</option><option value="last">الأحدث مبيعاً</option><option value="visits">الأكثر زيارة</option><option value="name">الاسم</option>
              </select>
              <span className="cr-grow" />
              <button className="cr-btn" disabled={!rows.length} onClick={exportXlsx}>تصدير إكسل</button>
              <button className="cr-btn primary" onClick={() => setAdding(true)}>+ صيدلية</button>
            </div>
            <div className="cr-row" style={{ marginBottom: 10 }}>
              {STATES.map(([id, label]) => <button key={id} className={`cr-btn${state === id ? ' on' : ''}`} onClick={() => { setState(id); setLimit(PAGE); }}>{label} <small>{num(scoped.filter(matches[id]).length)}</small></button>)}
            </div>
            <div className="cr-table-wrap">
              <table className="cr-table">
                <thead><tr><th>الزبون</th><th>المنطقة</th><th>صافي المبيعات</th><th>آخر مبيع</th><th>الزيارات</th><th className="cr-hide-m">الأطباء</th><th className="cr-hide-m">الموقع</th></tr></thead>
                <tbody>
                  {rows.slice(0, limit).map(c => (
                    <tr key={c.id}>
                      <td><button className="cr-link" onClick={() => open(c.id)}>{c.name}</button>
                        {c.aka.length > 0 && <div className="cr-sub">ويُسمى: {c.aka.join('، ')}</div>}
                        {c.kind !== 'pharmacy' && <span className="cr-tag">{KIND_LABEL[c.kind]}</span>} {c.status === 'closed' && <span className="cr-tag warn">مغلقة</span>}</td>
                      <td>{c.areaName ?? '—'}{c.province && c.province !== c.areaName && <div className="cr-sub">{c.province}</div>}</td>
                      <td className="n">{isSold(c) || c.ch?.returns ? <span title={`${num(netIqd(c))} د.ع`}>{money(netIqd(c))}</span> : '—'}
                        {c.ch && <div className="cr-sub">{(Object.keys(CHANNEL_LABEL) as Channel[]).filter(k => c.ch?.[k]).map(k => CHANNEL_LABEL[k]).join(' · ')}</div>}</td>
                      <td className="n">{day(c.last)}</td>
                      <td className="n">{c.visits ? <>{num(c.visits)}<div className="cr-sub">{day(c.lastVisit)}</div></> : '—'}</td>
                      <td className="cr-hide-m n">{c.doctors || '—'}</td>
                      <td className="cr-hide-m">{c.lat != null ? 'محدد' : <span className="cr-muted">بلا موقع</span>}</td>
                    </tr>
                  ))}
                  {!rows.length && <tr><td colSpan={7} className="cr-muted">لا زبائن بهذا الاختيار.</td></tr>}
                </tbody>
              </table>
            </div>
            {rows.length > limit && <button className="cr-btn" style={{ marginTop: 10 }} onClick={() => setLimit(l => l + 300)}>عرض المزيد ({num(rows.length - limit)})</button>}
          </div>
        )}
        {tab === 'coverage' && <CoverageTab data={data} province={province} setProvince={setProvince} goTo={goTo} />}
        {tab === 'doctors' && <DoctorsTab province={province} />}
        {tab === 'sources' && <SourcesTab goToReview={() => setTab('unlinked')} />}
        {tab === 'history' && <HistoryTab />}
        {tab === 'map' && <ClientsMap rows={inPlace} />}
        {tab === 'unlinked' && <UnlinkedTab />}
        {tab === 'duplicates' && <DuplicatesTab />}
        {tab === 'warehouses' && <WarehousesTab />}

        {openId != null && <ClientProfile id={openId} onClose={() => setOpenId(null)} />}
        {adding && <Modal title="زبون جديد" onClose={() => setAdding(false)}><EditForm c={null} onSaved={id => { setAdding(false); changed('أُضيف'); if (id) open(id); }} /></Modal>}
      </div>
    </RegistryCtx.Provider>
  );
}
