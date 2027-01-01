// تطبيق صاحب الصيدلية (/pharmacy): أرشيف صور الفواتير، مجاميع الايتمات، البونص المطلوب، والمندوبون المرتبطون.
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { compressImage } from '../lib/localImage';
import { useBackGuard } from '../hooks/useBackHandler';
import PharmacyAuth from './PharmacyAuth';
import InvoiceSheet, { BonusActions } from './InvoiceSheet';
import { CodeInput, MyCode, Sheet } from './shared';
import { PROVINCES } from './provinces';
import { api, fmtDate, fmtNum, getToken, setToken, type Account, type BonusRow, type Invoice, type ItemRow, type RepLink } from './api';

type Tab = 'invoices' | 'items' | 'bonus' | 'reps';
interface Me { account: Account; invoices: number; due: number; links: RepLink[] }
const TABS: [Tab, string][] = [['invoices', 'الفواتير'], ['items', 'الايتمات'], ['bonus', 'البونص'], ['reps', 'المندوبون']];

// /pharmacy?rep=123456 — باركود المندوب مفتوح بكاميرا الهاتف؛ يبقى حتى بعد إنشاء الحساب
const INVITE = 'ph_rep_code';
try {
  const c = new URLSearchParams(location.search).get('rep');
  if (c && /^\d{6}$/.test(c)) { sessionStorage.setItem(INVITE, c); history.replaceState({}, '', '/pharmacy'); }
} catch { /* بلا تخزين: يكتب الرقم بيده */ }
const invite = () => { try { return sessionStorage.getItem(INVITE) ?? ''; } catch { return ''; } };

export default function PharmacyApp() {
  useBackGuard();
  const [me, setMe] = useState<Me | null>(null);
  const [signedIn, setSignedIn] = useState(!!getToken());
  const [error, setError] = useState('');
  const load = useCallback(() => api<Me>('/me').then(d => { setMe(d); setError(''); }).catch(e => setError(e.message)), []);
  useEffect(() => {
    const out = () => { setToken(null); setMe(null); setSignedIn(false); };
    window.addEventListener('pharmacy-logout', out);
    return () => window.removeEventListener('pharmacy-logout', out);
  }, []);
  useEffect(() => { if (signedIn) load(); }, [signedIn, load]);

  if (!signedIn) return <PharmacyAuth invited={!!invite()} onIn={() => setSignedIn(true)} />;
  if (!me) return <div className="ph"><div className="ph-main">{error
    ? <><p className="ph-error">{error}</p><button type="button" className="ph-btn" onClick={load}>إعادة المحاولة</button></>
    : <p className="ph-empty" data-splash-wait="">جاري التحميل...</p>}</div></div>;
  return <Shell me={me} reload={load} />;
}

function Shell({ me, reload }: { me: Me; reload: () => Promise<void> }) {
  const [tab, setTab] = useState<Tab>(invite() ? 'reps' : 'invoices');
  const [item, setItem] = useState<{ key: string; name: string } | null>(null);
  const [open, setOpen] = useState<number | null>(null);
  const [adding, setAdding] = useState(false);
  const [settings, setSettings] = useState(false);
  const [version, setVersion] = useState(0); // يزيد بعد كل تعديل فتُعاد القوائم
  const changed = useCallback(() => { setVersion(v => v + 1); reload(); }, [reload]);
  const pending = me.links.filter(l => l.status === 'pending').length;
  const go = (t: Tab) => { setTab(t); setItem(null); window.scrollTo(0, 0); };
  const count = (t: Tab) => (t === 'bonus' ? me.due : t === 'reps' ? pending : 0);
  return (
    <div className="ph">
      <header className="ph-top"><h1>{me.account.name}</h1><button type="button" onClick={() => setSettings(true)}>حسابي</button></header>
      <main className="ph-main">
        {tab === 'invoices' && <Invoices key={item?.key ?? ''} item={item} clearItem={() => setItem(null)} version={version} onOpen={setOpen} />}
        {tab === 'items' && <Items version={version} onPick={i => { setItem({ key: i.itemKey, name: i.itemName }); setTab('invoices'); window.scrollTo(0, 0); }} />}
        {tab === 'bonus' && <Bonuses version={version} onOpen={setOpen} changed={changed} />}
        {tab === 'reps' && <Reps me={me} changed={changed} />}
      </main>
      {tab === 'invoices' && <div className="ph-add"><button type="button" onClick={() => setAdding(true)}>إضافة فاتورة</button></div>}
      <nav className="ph-tabs" aria-label="الأقسام">
        {TABS.map(([t, label]) => <button key={t} type="button" aria-current={tab === t ? 'page' : undefined} onClick={() => go(t)}>{label}{count(t) > 0 && <span className="ph-count">{count(t)}</span>}</button>)}
      </nav>
      {adding && <AddSheet onClose={() => setAdding(false)} changed={changed} />}
      {open != null && <InvoiceSheet key={open} id={open} links={me.links} onClose={() => setOpen(null)} onChanged={changed} />}
      {settings && <Settings account={me.account} onClose={() => setSettings(false)} changed={changed} />}
    </div>
  );
}

// ── إضافة صور ────────────────────────────────────────────────
function AddSheet({ onClose, changed }: { onClose: () => void; changed: () => void }) {
  const camera = useRef<HTMLInputElement>(null);
  const gallery = useRef<HTMLInputElement>(null);
  const [step, setStep] = useState<{ done: number; total: number } | null>(null);
  const [errors, setErrors] = useState<string[]>([]);
  const upload = async (list: FileList | null) => {
    const files = [...(list ?? [])];
    if (!files.length) return;
    const bad: string[] = [];
    setErrors([]);
    for (let i = 0; i < files.length; i++) {
      setStep({ done: i, total: files.length });
      try {
        const form = new FormData();
        form.append('image', await compressImage(files[i], 2000, 0.82), 'invoice.jpg');
        await api('/invoices', 'POST', form);
      } catch (e: any) { bad.push(files.length > 1 ? `الصورة ${i + 1}: ${e.message}` : e.message); if (e.status === 429) break; }
    }
    setStep(null); changed();
    if (bad.length) setErrors(bad); else onClose();
  };
  const input = (ref: typeof camera, cam: boolean) => (
    <input ref={ref} type="file" accept="image/*" hidden {...(cam ? { capture: 'environment' as const } : { multiple: true })}
      onChange={e => { const fl = e.target.files; upload(fl).finally(() => { if (ref.current) ref.current.value = ''; }); }} />
  );
  return (
    <Sheet title="إضافة فاتورة" onClose={() => { if (!step) onClose(); }}>
      {errors.map(e => <p key={e} className="ph-error" role="alert">{e}</p>)}
      {step ? <div><p>جاري رفع الصورة {step.done + 1} من {step.total}</p><div className="ph-wait" /></div> : <>
        <p className="ph-mut">صوّر الفاتورة كاملة وبإضاءة واضحة. كل صورة تُحفظ فاتورة مستقلة، وتُقرأ الايتمات والكميات منها تلقائياً.</p>
        <button type="button" className="ph-btn is-main" onClick={() => camera.current?.click()}>تصوير بالكاميرا</button>
        <button type="button" className="ph-btn" onClick={() => gallery.current?.click()}>اختيار من الصور</button>
      </>}
      {input(camera, true)}{input(gallery, false)}
    </Sheet>
  );
}

// ── الفترة والبحث ────────────────────────────────────────────
type Range = { from: string; to: string };
const iso = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const PERIODS: [string, string, () => Range][] = [
  ['all', 'كل الفترات', () => ({ from: '', to: '' })],
  ['month', 'هذا الشهر', () => { const n = new Date(); return { from: iso(new Date(n.getFullYear(), n.getMonth(), 1)), to: '' }; }],
  ['last', 'الشهر السابق', () => { const n = new Date(); return { from: iso(new Date(n.getFullYear(), n.getMonth() - 1, 1)), to: iso(new Date(n.getFullYear(), n.getMonth(), 0)) }; }],
  ['year', 'هذه السنة', () => ({ from: `${new Date().getFullYear()}-01-01`, to: '' })],
];
function Filters({ label, q, setQ, range, setRange }: { label: string; q: string; setQ: (v: string) => void; range: Range; setRange: (r: Range) => void }) {
  const [period, setPeriod] = useState('all');
  return <>
    <div className="ph-two">
      <label className="ph-field">{label}<input type="search" value={q} onChange={e => setQ(e.target.value)} /></label>
      <label className="ph-field">الفترة<select value={period} onChange={e => { setPeriod(e.target.value); const p = PERIODS.find(x => x[0] === e.target.value); if (p) setRange(p[2]()); }}>
        {PERIODS.map(([k, l]) => <option key={k} value={k}>{l}</option>)}<option value="custom">من تاريخ إلى تاريخ</option>
      </select></label>
    </div>
    {period === 'custom' && <div className="ph-two">
      <label className="ph-field">من<input type="date" value={range.from} onChange={e => setRange({ ...range, from: e.target.value })} /></label>
      <label className="ph-field">إلى<input type="date" value={range.to} onChange={e => setRange({ ...range, to: e.target.value })} /></label>
    </div>}
  </>;
}
function useQuery(extra = '') {
  const [q, setQ] = useState('');
  const [range, setRange] = useState<Range>({ from: '', to: '' });
  const [term, setTerm] = useState('');
  useEffect(() => { const t = setTimeout(() => setTerm(q.trim()), 350); return () => clearTimeout(t); }, [q]);
  const qs = new URLSearchParams({ ...(term && { q: term }), ...(range.from && { from: range.from }), ...(range.to && { to: range.to }) }).toString() + extra;
  return { q, setQ, range, setRange, qs };
}

// ── الفواتير ─────────────────────────────────────────────────
function Invoices({ item, clearItem, version, onOpen }: { item: { key: string; name: string } | null; clearItem: () => void; version: number; onOpen: (id: number) => void }) {
  const { qs, ...f } = useQuery(item ? `&itemKey=${encodeURIComponent(item.key)}` : '');
  const [data, setData] = useState<{ total: number; pageSize: number; invoices: Invoice[] } | null>(null);
  const [pages, setPages] = useState(1);
  const [error, setError] = useState('');
  const seq = useRef(0);
  const load = useCallback(async () => {
    const mine = ++seq.current;
    try {
      let all: Invoice[] = [], last = { total: 0, pageSize: 30 };
      for (let p = 0; p < pages; p++) {
        const d = await api<{ total: number; pageSize: number; invoices: Invoice[] }>(`/invoices?${qs}&skip=${all.length}`);
        all = all.concat(d.invoices); last = d;
        if (all.length >= d.total) break;
      }
      if (mine === seq.current) { setData({ ...last, invoices: all }); setError(''); }
    } catch (e: any) { if (mine === seq.current) setError(e.message); }
  }, [qs, pages]);
  useEffect(() => { load(); }, [load, version]);
  useEffect(() => { setPages(1); }, [qs]);
  const reading = !!data?.invoices.some(i => i.status === 'reading');
  useEffect(() => { if (!reading) return; const t = setInterval(load, 4000); return () => clearInterval(t); }, [reading, load]);

  return <>
    {item && <div className="ph-note ph-row"><span className="ph-grow">فواتير <b><bdi>{item.name}</bdi></b></span><button type="button" className="ph-btn" onClick={clearItem}>كل الفواتير</button></div>}
    <Filters label="ابحث عن ايتم أو مذخر" {...f} />
    {error && <p className="ph-error" role="alert">{error}</p>}
    {data && !data.invoices.length && <p className="ph-empty">{qs ? 'لا توجد فواتير بهذا البحث.' : 'أرشيفك فارغ. اضغط «إضافة فاتورة» وصوّر أول فاتورة.'}</p>}
    {data?.invoices.map(i => {
      const shown = item ? i.lines.filter(l => l.itemKey === item.key) : i.lines;
      const due = i.lines.filter(l => l.state === 'due' || l.state === 'delivered').length;
      const got = i.lines.filter(l => l.state === 'received').length;
      return (
        <button key={i.id} type="button" className="ph-card" onClick={() => onOpen(i.id)}>
          <span className="ph-card-head"><h3>{i.warehouse || (i.status === 'reading' ? 'فاتورة جديدة' : 'فاتورة بلا اسم مذخر')}</h3><time>{fmtDate(i.date)}</time></span>
          {i.status === 'reading' && <><span className="ph-mut">جاري قراءة الايتمات</span><span className="ph-wait" style={{ display: 'block' }} /></>}
          {i.status === 'failed' && <span className="ph-tag bad">لم تُقرأ الصورة</span>}
          <ul className="ph-lines">{shown.slice(0, 4).map(l => <li key={l.id}><span><bdi>{l.itemName}</bdi></span><b>{fmtNum(l.quantity)}{l.bonusQty > 0 && ` + ${fmtNum(l.bonusQty)}`}</b></li>)}</ul>
          {shown.length > 4 && <span className="ph-mut">و{shown.length - 4} ايتمات أخرى</span>}
          <span className="ph-row">
            {due > 0 && <span className="ph-tag due">بونص مطلوب ({due})</span>}
            {got > 0 && <span className="ph-tag received">استُلم البونص ({got})</span>}
            {i.duplicate && <span className="ph-tag bad">رقم الفاتورة مكرر</span>}
          </span>
        </button>
      );
    })}
    {data && data.invoices.length < data.total && <button type="button" className="ph-btn" onClick={() => setPages(p => p + 1)}>عرض المزيد ({data.total - data.invoices.length})</button>}
  </>;
}

// ── الايتمات ─────────────────────────────────────────────────
function Items({ version, onPick }: { version: number; onPick: (i: ItemRow) => void }) {
  const { qs, ...f } = useQuery();
  const [rows, setRows] = useState<ItemRow[] | null>(null);
  const [error, setError] = useState('');
  useEffect(() => { let on = true; api<ItemRow[]>(`/items?${qs}`).then(d => { if (on) { setRows(d); setError(''); } }).catch(e => on && setError(e.message)); return () => { on = false; }; }, [qs, version]);
  return <>
    <Filters label="ابحث عن ايتم أو شركة" {...f} />
    {error && <p className="ph-error" role="alert">{error}</p>}
    {rows && !rows.length && <p className="ph-empty">{qs ? 'لا توجد ايتمات بهذا البحث.' : 'تظهر هنا الايتمات وكمياتها بعد إضافة الفواتير.'}</p>}
    {rows?.map(r => (
      <button key={r.itemKey} type="button" className="ph-card" onClick={() => onPick(r)}>
        <span className="ph-card-head"><h3><bdi>{r.itemName}</bdi></h3><time>{fmtDate(r.lastDate)}</time></span>
        {r.company && <span className="ph-mut">{r.company}</span>}
        <span className="ph-nums"><span>الكمية <b>{fmtNum(r.quantity)}</b></span><span>البونص <b>{fmtNum(r.bonusQty)}</b></span><span>الفواتير <b>{r.invoices}</b></span></span>
        {r.bonusDue > 0 && <span className="ph-tag due">بونص مطلوب: {fmtNum(r.bonusDue)}</span>}
      </button>
    ))}
  </>;
}

// ── البونص ───────────────────────────────────────────────────
function Bonuses({ version, onOpen, changed }: { version: number; onOpen: (id: number) => void; changed: () => void }) {
  const [rows, setRows] = useState<BonusRow[] | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(false);
  useEffect(() => { let on = true; api<BonusRow[]>('/bonuses').then(d => on && setRows(d)).catch(e => on && setError(e.message)); return () => { on = false; }; }, [version]);
  const run = async (fn: () => Promise<unknown>) => { setBusy(true); setError(''); try { await fn(); changed(); } catch (e: any) { setError(e.message); } finally { setBusy(false); } };
  const shown = rows?.filter(r => (r.state === 'received') === done);
  return <>
    <div className="ph-row" role="group" aria-label="حالة البونص">
      <button type="button" className={`ph-btn${done ? '' : ' is-main'}`} aria-pressed={!done} onClick={() => setDone(false)}>مطلوب</button>
      <button type="button" className={`ph-btn${done ? ' is-main' : ''}`} aria-pressed={done} onClick={() => setDone(true)}>مستلم</button>
    </div>
    {error && <p className="ph-error" role="alert">{error}</p>}
    {shown && !shown.length && <p className="ph-empty">{done ? 'لم تؤشر استلام أي بونص بعد.' : 'لا يوجد بونص مطلوب. افتح أي فاتورة واضغط «أطلب عليه بونص» أمام الايتم.'}</p>}
    {shown?.map(r => (
      <article key={r.id} className="ph-card">
        <div className="ph-form">
          <div>
            <h3><bdi>{r.itemName}</bdi></h3>
            <p className="ph-mut">{[r.company, r.invoice.warehouse, `فاتورة ${fmtDate(r.invoice.date)}`, `الكمية ${fmtNum(r.quantity)}`].filter(Boolean).join('، ')}</p>
            <p className="ph-mut">{r.reps.length ? `المندوب: ${r.reps.map(x => x.name).join('، ')}` : 'لا يوجد مندوب مرتبط بهذا الايتم'}</p>
          </div>
          <BonusActions key={`${r.bonusDue}|${r.bonusNote}`} line={r} run={run} busy={busy}>
            <button type="button" className="ph-btn" onClick={() => onOpen(r.invoice.id)}>فتح الفاتورة</button>
          </BonusActions>
        </div>
      </article>
    ))}
  </>;
}

// ── المندوبون ────────────────────────────────────────────────
function Reps({ me, changed }: { me: Me; changed: () => void }) {
  const [code, setCode] = useState(invite());
  const [found, setFound] = useState<{ code: string; name: string; company: string | null } | null>(null);
  const [image, setImage] = useState(true);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [sure, setSure] = useState<number | null>(null);
  const act = async (fn: () => Promise<unknown>) => { setBusy(true); setError(''); try { await fn(); return true; } catch (e: any) { setError(e.message); return false; } finally { setBusy(false); } };
  const look = useCallback((c: string) => { setFound(null); act(async () => setFound({ code: c, ...await api<{ name: string; company: string | null }>('/links/preview', 'POST', { code: c }) })); }, []);
  useEffect(() => { const c = invite(); if (c) { sessionStorage.removeItem(INVITE); look(c); } }, [look]);
  const pending = me.links.filter(l => l.status === 'pending'), active = me.links.filter(l => l.status === 'active');
  const title = (l: { name: string; company: string | null }) => <h3>{l.name}{l.company && <span className="ph-mut"> / {l.company}</span>}</h3>;
  const remove = (l: RepLink, label: string) => (
    <button type="button" className="ph-btn is-bad" disabled={busy} onClick={() => (sure === l.id ? act(() => api(`/links/${l.id}`, 'DELETE')).then(ok => { if (ok) { setSure(null); changed(); } }) : setSure(l.id))}>{sure === l.id ? 'تأكيد' : label}</button>
  );
  return <>
    {error && <p className="ph-error" role="alert">{error}</p>}
    {pending.map(l => (
      <article key={l.id} className="ph-card"><div className="ph-form">
        <div>{title(l)}<p className="ph-mut">يطلب الربط بصيدليتك ليرى فواتير ايتماته والبونص المطلوب منه.</p></div>
        <div className="ph-row"><button type="button" className="ph-btn is-main" disabled={busy} onClick={() => act(() => api(`/links/${l.id}`, 'PATCH', { accept: true })).then(ok => { if (ok) changed(); })}>موافقة</button>{remove(l, 'رفض')}</div>
      </div></article>
    ))}
    {found ? (
      <article className="ph-card"><div className="ph-form">
        <div>{title(found)}<p className="ph-mut">سيرى هو وإدارة شركته اسم صيدليتك ورقم هاتفك، والفواتير التي فيها ايتماته. لا يرى بقية فواتيرك.</p></div>
        <label className="ph-check"><input type="checkbox" checked={image} onChange={e => setImage(e.target.checked)} />يرى صورة الفاتورة كاملة، بما فيها الايتمات الأخرى والأسعار</label>
        <div className="ph-row">
          <button type="button" className="ph-btn is-main" disabled={busy} onClick={() => act(() => api('/links', 'POST', { code: found.code, shareImage: image })).then(ok => { if (ok) { setFound(null); setCode(''); changed(); } })}>ربط المندوب</button>
          <button type="button" className="ph-btn" onClick={() => setFound(null)}>إلغاء</button>
        </div>
      </div></article>
    ) : <CodeInput label="رقم المندوب" param="rep" action="بحث" busy={busy} value={code} onChange={setCode} onSubmit={look} />}
    <MyCode code={me.account.code} url={`${location.origin}/?pharmacy=${me.account.code}`}>رقم صيدليتك. أعطه للمندوب أو دعه يمسح الباركود ليرسل لك طلب ربط.</MyCode>
    {active.map(l => (
      <article key={l.id} className="ph-card"><div className="ph-form">
        <div>{title(l)}{l.phone && <p className="ph-mut">هاتفه <a href={`tel:${l.phone}`} dir="ltr">{l.phone}</a></p>}
          {!l.hasItems && <p className="ph-mut">لم تُحدَّد ايتماته في التطبيق بعد. اختره بنفسك من «تعديل الايتم» داخل الفاتورة.</p>}</div>
        <label className="ph-check"><input type="checkbox" checked={l.shareImage} disabled={busy} onChange={e => act(() => api(`/links/${l.id}`, 'PATCH', { shareImage: e.target.checked })).then(() => changed())} />يرى صورة الفاتورة كاملة</label>
        <div className="ph-row">{remove(l, 'إلغاء الربط')}</div>
      </div></article>
    ))}
    {!active.length && !pending.length && !found && <p className="ph-empty">لا يوجد مندوب مرتبط. اطلب من المندوب رقمه من صفحة «صيدلياتي والبونص».</p>}
  </>;
}

// ── حسابي ────────────────────────────────────────────────────
function Settings({ account, onClose, changed }: { account: Account; onClose: () => void; changed: () => void }) {
  const [f, setF] = useState({ name: account.name, ownerName: account.ownerName ?? '', province: account.province ?? '', area: account.area ?? '' });
  const [pw, setPw] = useState({ current: '', password: '' });
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const act = async (fn: () => Promise<unknown>, done: string) => { setBusy(true); setMsg(null); try { await fn(); setMsg({ ok: true, text: done }); } catch (e: any) { setMsg({ ok: false, text: e.message }); } finally { setBusy(false); } };
  const row = (label: string, node: ReactNode) => <label className="ph-field">{label}{node}</label>;
  return (
    <Sheet title="حسابي" onClose={onClose}>
      {msg && <p className={msg.ok ? 'ph-note' : 'ph-error'} role="status">{msg.text}</p>}
      <form className="ph-form" onSubmit={e => { e.preventDefault(); act(async () => { await api('/me', 'PUT', f); changed(); }, 'حُفظت البيانات.'); }}>
        {row('اسم الصيدلية', <input required maxLength={80} value={f.name} onChange={e => setF({ ...f, name: e.target.value })} />)}
        {row('اسم الصيدلاني', <input maxLength={80} value={f.ownerName} onChange={e => setF({ ...f, ownerName: e.target.value })} />)}
        <div className="ph-two">
          {row('المحافظة', <select required value={f.province} onChange={e => setF({ ...f, province: e.target.value })}>{PROVINCES.map(p => <option key={p}>{p}</option>)}</select>)}
          {row('المنطقة', <input maxLength={80} value={f.area} onChange={e => setF({ ...f, area: e.target.value })} />)}
        </div>
        <p className="ph-mut">رقم الدخول: <bdi dir="ltr">{account.phone}</bdi></p>
        <button type="submit" className="ph-btn is-main" disabled={busy}>حفظ البيانات</button>
      </form>
      <form className="ph-form" onSubmit={e => { e.preventDefault(); act(async () => { const d = await api<{ token: string }>('/password', 'POST', pw); setToken(d.token); setPw({ current: '', password: '' }); }, 'تغيّرت كلمة المرور.'); }}>
        <div className="ph-two">
          {row('كلمة المرور الحالية', <input required autoComplete="current-password" value={pw.current} onChange={e => setPw({ ...pw, current: e.target.value })} />)}
          {row('كلمة المرور الجديدة', <input required minLength={6} maxLength={72} autoComplete="new-password" value={pw.password} onChange={e => setPw({ ...pw, password: e.target.value })} />)}
        </div>
        <button type="submit" className="ph-btn" disabled={busy}>تغيير كلمة المرور</button>
      </form>
      <button type="button" className="ph-btn is-bad" onClick={() => window.dispatchEvent(new Event('pharmacy-logout'))}>تسجيل الخروج</button>
      <p className="ph-mut"><a href="/privacy">سياسة الخصوصية</a> · <a href="/delete-account">حذف الحساب</a></p>
    </Sheet>
  );
}
