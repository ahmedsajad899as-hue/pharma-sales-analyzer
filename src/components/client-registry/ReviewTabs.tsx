import { useCallback, useEffect, useMemo, useState } from 'react';
import { LocationEditor } from './ClientsMap';
import { ClientPicker, day, fold, Modal, money, num, SOURCE_LABEL, Stat, useRegistry } from './shared';

// ─── أسماء وردت في الملفات ولا تعرفها القاعدة ───────────────────
interface Suggest { id: number; name: string; areaName: string | null; province: string | null; score: number; sure: boolean; closed: boolean; phone?: boolean; meters?: number }
interface Unlinked {
  name: string; areaName: string | null; province: string | null; vague: boolean; ambiguous: boolean; nameless: boolean; fresh: boolean;
  officeId: number; rowIds: number[] | null; address: string | null;
  kind: string; spellings: string[]; sources: Record<string, number>; total: number; last: number; suggest: Suggest[];
}
type UFilter = 'all' | 'sure' | 'maybe' | 'fresh' | 'other';
const bucket = (u: Unlinked): UFilter => (u.suggest[0]?.sure ? 'sure' : u.suggest.length ? 'maybe' : u.fresh ? 'fresh' : 'other');
const keyOf = (u: Unlinked) => `${u.name}|${u.areaName ?? ''}|${u.officeId}|${u.rowIds?.[0] ?? ''}`;
/** ما يحتاجه الخادم ليعرف لمن يسري القرار */
const ident = (u: Unlinked) => ({ name: u.name, areaName: u.areaName, officeId: u.officeId, rowIds: u.rowIds });

export function UnlinkedTab() {
  const { call, changed, fail, open } = useRegistry();
  const [data, setData] = useState<{ rows: Unlinked[]; total: number; warehouseNames: number } | null>(null);
  const [filter, setFilter] = useState<UFilter>('all');
  const [q, setQ] = useState('');
  const [limit, setLimit] = useState(100);
  const [busy, setBusy] = useState(false);
  const [picking, setPicking] = useState<Unlinked | null>(null);

  const load = useCallback(() => call('/unlinked').then(setData).catch(fail), [call, fail]);
  useEffect(() => { load(); }, [load]);

  const rows = useMemo(() => {
    const words = fold(q).split(' ').filter(Boolean);
    return (data?.rows ?? []).filter(u => (filter === 'all' || bucket(u) === filter)
      && words.every(w => fold(`${u.name} ${u.areaName ?? ''} ${u.province ?? ''} ${u.spellings.join(' ')}`).includes(w)));
  }, [data, filter, q]);
  const counts = useMemo(() => {
    const c: Record<UFilter, number> = { all: data?.rows.length ?? 0, sure: 0, maybe: 0, fresh: 0, other: 0 };
    for (const u of data?.rows ?? []) c[bucket(u)]++;
    return c;
  }, [data]);

  const drop = (us: Unlinked[]) => {
    const gone = new Set(us.map(keyOf));
    setData(d => d && { ...d, rows: d.rows.filter(x => !gone.has(keyOf(x))), total: d.total - gone.size });
  };
  const run = async (fn: () => Promise<string>, us: Unlinked[]) => {
    setBusy(true);
    try { const msg = await fn(); drop(us); changed(msg); } catch (e) { fail(e); } finally { setBusy(false); }
  };
  const link = (u: Unlinked, c: { id: number; name: string }) => run(async () => {
    await call('/link', 'POST', { ...ident(u), clientId: c.id });
    return `«${u.name}» صار اسماً لـ${c.name}`;
  }, [u]);
  const addNew = (u: Unlinked) => run(async () => {
    await call('', 'POST', { name: u.name, areaName: u.areaName, kind: u.kind, from: ident(u) });
    return `أُضيف ${u.name}`;
  }, [u]);
  const ignore = (u: Unlinked) => run(async () => {
    await call('/link', 'POST', { ...ident(u), clientId: null });
    return `استُثني ${u.name}`;
  }, [u]);
  const bulk = (kind: 'sure' | 'fresh') => {
    const us = rows.filter(u => bucket(u) === kind);
    return run(async () => {
      const j = await call('/bulk', 'POST', kind === 'sure'
        ? { links: us.map(u => ({ ...ident(u), clientId: u.suggest[0].id })) }
        : { creates: us.map(u => ({ name: u.name, areaName: u.areaName, kind: u.kind })) });
      return kind === 'sure' ? `رُبط ${j.linked} اسم` : `أُضيف ${j.created} زبون${j.skipped ? ` · ${j.skipped} موجود أصلاً` : ''}`;
    }, us);
  };

  if (!data) return <div className="cr-card cr-muted">جاري جمع الأسماء من كل الملفات والزيارات…</div>;
  const shownSure = rows.filter(u => bucket(u) === 'sure').length;
  const shownFresh = rows.filter(u => bucket(u) === 'fresh').length;
  const CHIPS: [UFilter, string][] = [['all', 'الكل'], ['sure', 'تطابق مؤكد'], ['maybe', 'يحتاج قرارك'], ['fresh', 'زبون جديد'], ['other', 'بلا منطقة واضحة']];
  return (
    <div className="cr-card">
      <div className="cr-muted" style={{ marginBottom: 10 }}>
        أسماء وردت في المبيعات أو الزيارات أو الطلبيات ولا تعرفها القاعدة. الربط يُحفظ: أي ملف لاحق بالاسم نفسه والمنطقة نفسها يُربط وحده.
        {data.warehouseNames > 0 && ` (${num(data.warehouseNames)} اسم مذخر لا يظهر هنا)`}
      </div>
      <div className="cr-row" style={{ marginBottom: 10 }}>
        {CHIPS.map(([id, label]) => <button key={id} className={`cr-btn${filter === id ? ' on' : ''}`} onClick={() => { setFilter(id); setLimit(100); }}>{label} <small>{num(counts[id])}</small></button>)}
        <input className="cr-input" placeholder="بحث…" value={q} onChange={e => setQ(e.target.value)} />
        <span className="cr-grow" />
        {shownSure > 0 && <button className="cr-btn primary" disabled={busy} onClick={() => bulk('sure')}>ربط المؤكد ({num(shownSure)})</button>}
        {shownFresh > 0 && filter === 'fresh' && <button className="cr-btn primary" disabled={busy} onClick={() => bulk('fresh')}>إضافة المعروض زبائن جدداً ({num(shownFresh)})</button>}
      </div>
      <div className="cr-table-wrap">
        <table className="cr-table">
          <thead><tr><th>الاسم في الملفات</th><th>المنطقة</th><th>المصدر</th><th>آخر ظهور</th><th>الأقرب في القاعدة</th><th></th></tr></thead>
          <tbody>
            {rows.slice(0, limit).map(u => (
              <tr key={keyOf(u)}>
                <td><b>{u.name}</b>{u.spellings.length > 0 && <div className="cr-sub">ويُكتب: {u.spellings.join('، ')}</div>}{u.address && <div className="cr-sub">{u.address}</div>}
                  {u.ambiguous && <div><span className="cr-tag warn">أكثر من زبون بهذا الاسم هنا</span></div>}</td>
                <td>{u.areaName ?? '—'}{u.province && u.province !== u.areaName && <div className="cr-sub">{u.province}</div>}</td>
                <td>{Object.entries(u.sources).map(([k, n]) => <div key={k} className="n">{SOURCE_LABEL[k] ?? k}: {num(n)}</div>)}</td>
                <td className="n">{day(u.last)}</td>
                <td>{u.suggest.map(s => (
                  <div key={s.id} className="cr-row" style={{ marginBottom: 4 }}>
                    <button className={`cr-btn${s.sure ? ' primary' : ''}`} disabled={busy || u.nameless} onClick={() => link(u, s)}>ربط</button>
                    <button className="cr-link" onClick={() => open(s.id)}>{s.name}</button>
                    <span className="cr-muted">{[s.areaName, s.province !== u.province ? s.province : null].filter(Boolean).join(' — ') || 'بلا منطقة'} · {Math.round(s.score * 100)}%{s.phone ? ' · الهاتف نفسه' : ''}{s.meters != null ? ` · ${num(s.meters)} م` : ''}{s.closed ? ' · مغلق' : ''}</span>
                  </div>
                ))}{!u.suggest.length && <span className="cr-muted">لا شبيه له</span>}</td>
                <td><div className="cr-row">
                  <button className="cr-btn" disabled={busy || u.nameless} onClick={() => setPicking(u)}>اختيار غيره</button>
                  <button className="cr-btn" disabled={busy || u.nameless} onClick={() => addNew(u)}>زبون جديد</button>
                  <button className="cr-btn danger" disabled={busy || u.nameless} title="لا يُسأل عنه ثانيةً، ومبيعه يبقى في المجموع" onClick={() => ignore(u)}>ليس زبوناً</button>
                </div>{u.nameless && <div className="cr-sub">الاسم عام ولا يحدد زبوناً</div>}</td>
              </tr>
            ))}
            {!rows.length && <tr><td colSpan={6} className="cr-muted">لا أسماء هنا.</td></tr>}
          </tbody>
        </table>
      </div>
      {rows.length > limit && <button className="cr-btn" style={{ marginTop: 10 }} onClick={() => setLimit(l => l + 200)}>عرض المزيد ({num(rows.length - limit)})</button>}
      {data.total > data.rows.length && <div className="cr-muted" style={{ marginTop: 8 }}>يظهر أكثر {num(data.rows.length)} اسماً وروداً من {num(data.total)}؛ الباقي يظهر بعد حسم هذه.</div>}
      {picking && (
        <Modal title={`ربط «${picking.name}»`} onClose={() => setPicking(null)}>
          <ClientPicker initial={picking.name} onPick={c => { const u = picking; setPicking(null); link(u, c); }} />
        </Modal>
      )}
    </div>
  );
}

// ─── تكرار محتمل داخل القاعدة (السوبر أدمن) ─────────────────────
interface DupSide { id: number; name: string; areaName: string | null; phone?: string | null; specialty?: string | null; clients?: string[]; inSurvey?: boolean; inField?: boolean; inImport?: boolean }
interface Pair { a: DupSide; b: DupSide; score: number; sure: boolean; meters?: number | null; phone?: boolean; clash?: boolean; sameClient?: boolean }
export function DuplicatesTab() {
  const [kind, setKind] = useState<'' | '/doctors'>('');
  return (
    <div className="cr-card">
      <div className="cr-row" style={{ marginBottom: 10 }}>
        <button className={`cr-btn${kind === '' ? ' on' : ''}`} onClick={() => setKind('')}>الصيدليات</button>
        <button className={`cr-btn${kind ? ' on' : ''}`} onClick={() => setKind('/doctors')}>الأطباء</button>
      </div>
      <PairList key={kind} kind={kind} />
    </div>
  );
}
/** الأغنى معلومات يبقى: من السيرفي، ثم من له هاتف أو صيدلية، ثم الأقدم */
const weight = (s: DupSide) => (s.inSurvey ? 4 : 0) + (s.inField ? 2 : 0) + (s.phone || s.clients?.length ? 1 : 0);
const keepOf = (p: Pair) => (weight(p.b) > weight(p.a) || (weight(p.b) === weight(p.a) && p.b.id < p.a.id) ? [p.b, p.a] : [p.a, p.b]);

function PairList({ kind }: { kind: '' | '/doctors' }) {
  const { call, changed, fail, open } = useRegistry();
  const [pairs, setPairs] = useState<Pair[] | null>(null);
  const [busy, setBusy] = useState(false);
  const load = useCallback(() => call(`${kind}/duplicates`).then(j => setPairs(j.pairs)).catch(fail), [call, fail, kind]);
  useEffect(() => { load(); }, [load]);
  const act = async (fn: () => Promise<unknown>, gone: (p: Pair) => boolean, msg: string) => {
    setBusy(true);
    try { await fn(); setPairs(ps => (ps ?? []).filter(p => !gone(p))); changed(msg); } catch (e) { fail(e); } finally { setBusy(false); }
  };
  const merge = (keep: DupSide, other: DupSide) => act(
    () => call(`${kind}/merge`, 'POST', { keepId: keep.id, mergeId: other.id }),
    p => p.a.id === other.id || p.b.id === other.id, `دُمج «${other.name}» في «${keep.name}»`);
  if (!pairs) return <span className="cr-muted">جاري المقارنة…</span>;
  const sure = pairs.filter(p => p.sure);
  const mergeSure = async () => {
    if (!confirm(`دمج ${sure.length} زوجاً مؤكداً؟ يبقى الاسم الأغنى معلومات، ويُتراجع عن كل دمج من السجل.`)) return;
    setBusy(true);
    try {
      const j = await call(`${kind}/merge`, 'POST', { pairs: sure.map(p => { const [k, m] = keepOf(p); return { keepId: k.id, mergeId: m.id }; }) });
      changed(`دُمج ${j.merged}`); await load();
    } catch (e) { fail(e); } finally { setBusy(false); }
  };
  const side = (s: DupSide, other: DupSide) => (
    <td>
      {kind ? <b>{s.name}</b> : <button className="cr-link" onClick={() => open(s.id)}>{s.name}</button>}
      <div className="cr-sub">{[s.specialty, s.areaName, s.phone, s.clients?.join('، '), s.inSurvey && 'السيرفي', s.inField && 'سيرفي المندوب', s.inImport && 'ملف مرفوع'].filter(Boolean).join(' · ')}</div>
      <button className="cr-btn" style={{ marginTop: 4 }} disabled={busy} onClick={() => merge(s, other)}>أبقِ هذا الاسم</button>
    </td>
  );
  return (
    <>
      <div className="cr-row" style={{ marginBottom: 10 }}>
        <span className="cr-muted" style={{ flex: '1 1 300px' }}>{kind
          ? 'أطباء متشابهو الاسم في الصيدلية نفسها أو المنطقة نفسها.'
          : 'أسماء متشابهة في المنطقة نفسها، أو لها الهاتف نفسه أو موقع متقارب. الدمج يجمع المبيعات والزيارات والأطباء تحت الاسم الذي تُبقيه.'} الدمج يظهر عند كل المكاتب.</span>
        {sure.length > 0 && <button className="cr-btn primary" disabled={busy} onClick={mergeSure}>دمج المؤكد ({num(sure.length)})</button>}
      </div>
      <div className="cr-table-wrap">
        <table className="cr-table">
          <thead><tr><th>الأول</th><th>الثاني</th><th>التشابه</th><th></th></tr></thead>
          <tbody>
            {pairs.map(p => (
              <tr key={`${p.a.id}|${p.b.id}`}>
                {side(p.a, p.b)}{side(p.b, p.a)}
                <td className="n">{Math.round(p.score * 100)}%
                  {p.phone && <div className="cr-sub">الهاتف نفسه</div>}{p.meters != null && <div className="cr-sub">{num(p.meters)} م بينهما</div>}
                  {p.sameClient && <div className="cr-sub">الصيدلية نفسها</div>}{p.clash && <div><span className="cr-tag warn">اختصاصان مختلفان</span></div>}</td>
                <td><button className="cr-btn" disabled={busy} onClick={() => act(() => call(`${kind}/not-same`, 'POST', { a: p.a.id, b: p.b.id }), x => x === p, 'حُفظ: مختلفان')}>مختلفان</button></td>
              </tr>
            ))}
            {!pairs.length && <tr><td colSpan={4} className="cr-muted">لا تكرار محتمل.</td></tr>}
          </tbody>
        </table>
      </div>
    </>
  );
}

// ─── المذاخر ────────────────────────────────────────────────────
interface Wh {
  id: number; name: string; province: string | null; aliases: string[]; phone: string; notes: string | null; areaName: string | null;
  address: string | null; lat: number | null; lng: number | null; rep: string | null; sales: Stat | null; orders: number;
}
export function WarehousesTab() {
  const { call, period, changed, fail } = useRegistry();
  const [data, setData] = useState<{ warehouses: Wh[]; unknown: (Stat & { name: string })[] } | null>(null);
  const [q, setQ] = useState('');
  const [edit, setEdit] = useState<Wh | null>(null);
  const load = useCallback(() => call(`/warehouses?${period}`).then(setData).catch(fail), [call, period, fail]);
  useEffect(() => { load(); }, [load]);
  if (!data) return <div className="cr-card cr-muted">جاري التحميل…</div>;
  const words = fold(q).split(' ').filter(Boolean);
  const rows = data.warehouses.filter(w => words.every(x => fold([w.name, w.province, w.areaName, ...w.aliases].join(' ')).includes(x)));
  return (
    <>
      <div className="cr-card">
        <div className="cr-row" style={{ marginBottom: 8 }}>
          <input className="cr-input" placeholder="بحث بالاسم أو المحافظة…" value={q} onChange={e => setQ(e.target.value)} />
          <span className="cr-muted">{num(rows.length)} مذخر · الاسم والمحافظة والأسماء البديلة تُعدَّل من «قاعدة المذاخر»، والموقع والملاحظات من هنا.</span>
        </div>
        <div className="cr-table-wrap">
          <table className="cr-table">
            <thead><tr><th>المذخر</th><th>المحافظة / المنطقة</th><th>المندوب التجاري</th><th>مبيع المكتب له</th><th>طلبيات المندوبين</th><th>الموقع والملاحظات</th><th></th></tr></thead>
            <tbody>{rows.map(w => (
              <tr key={w.id}>
                <td><b>{w.name}</b>{w.aliases.length > 0 && <div className="cr-sub">{w.aliases.slice(0, 5).join('، ')}</div>}</td>
                <td>{w.province ?? '—'}{w.areaName && <div className="cr-sub">{w.areaName}</div>}</td>
                <td>{w.rep ?? '—'}</td>
                <td className="n">{w.sales ? <span title={`${num(w.sales.iqd)} د.ع`}>{money(w.sales.iqd)}</span> : '—'}</td>
                <td className="n">{w.orders ? num(w.orders) : '—'}</td>
                <td>{w.lat != null ? <a href={`https://www.google.com/maps?q=${w.lat},${w.lng}`} target="_blank" rel="noreferrer">على الخريطة</a> : <span className="cr-muted">بلا موقع</span>}
                  {(w.address || w.notes) && <div className="cr-sub">{[w.address, w.notes].filter(Boolean).join(' · ')}</div>}</td>
                <td><button className="cr-btn" onClick={() => setEdit(w)}>تعديل</button></td>
              </tr>
            ))}</tbody>
          </table>
        </div>
      </div>
      {data.unknown.length > 0 && (
        <div className="cr-card">
          <strong>مذاخر في ملفات المبيع لا تعرفها «قاعدة المذاخر»</strong>
          <div className="cr-row" style={{ marginTop: 8 }}>{data.unknown.map(u => <span key={u.name} className="cr-tag" title={`${num(u.iqd)} د.ع`}>{u.name} · {money(u.iqd)}</span>)}</div>
        </div>
      )}
      {edit && <WarehouseEdit w={edit} onClose={() => setEdit(null)} onSaved={() => { setEdit(null); load(); changed('حُفظ'); }} />}
    </>
  );
}

function WarehouseEdit({ w, onClose, onSaved }: { w: Wh; onClose: () => void; onSaved: () => void }) {
  const { call, fail } = useRegistry();
  const [d, setD] = useState({ areaName: w.areaName ?? '', address: w.address ?? '', notes: w.notes ?? '', lat: w.lat, lng: w.lng });
  const [busy, setBusy] = useState(false);
  const save = async () => {
    setBusy(true);
    try { await call(`/warehouses/${w.id}`, 'PUT', d); onSaved(); } catch (e) { fail(e); setBusy(false); }
  };
  return (
    <Modal title={w.name} onClose={onClose}>
      <div className="cr-form">
        <label>المنطقة<input className="cr-input" value={d.areaName} onChange={e => setD({ ...d, areaName: e.target.value })} /></label>
        <label>العنوان<input className="cr-input" value={d.address} onChange={e => setD({ ...d, address: e.target.value })} /></label>
      </div>
      <label style={{ fontSize: 12, fontWeight: 600 }}>ملاحظات<textarea className="cr-input" style={{ width: '100%', marginTop: 4 }} rows={3} value={d.notes} onChange={e => setD({ ...d, notes: e.target.value })} /></label>
      <LocationEditor lat={d.lat} lng={d.lng} onChange={(lat, lng) => setD(x => ({ ...x, lat, lng }))} />
      <div className="cr-row"><button className="cr-btn primary" disabled={busy} onClick={save}>{busy ? 'جاري الحفظ…' : 'حفظ'}</button></div>
    </Modal>
  );
}
