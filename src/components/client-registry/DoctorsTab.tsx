/** الأطباء المرتبطون بالصيدليات: سجل واحد لكل طبيب من السيرفي وسيرفي المندوب وقوائم الحسابات والملفات. */
import { useCallback, useEffect, useMemo, useState } from 'react';
import { ClientPicker, fold, Modal, num, useRegistry } from './shared';

export interface Doctor {
  id: number; name: string; specialty: string | null; areaName: string | null; province: string | null; phone: string | null; notes: string | null;
  clients: { id: number; name: string; areaName: string | null }[]; unknown: string[]; merged: { id: number; name: string; areaName: string | null }[];
}
type Filter = 'all' | 'linked' | 'open';

export function DoctorsTab({ province }: { province: string }) {
  const { call, changed, fail, open } = useRegistry();
  const [rows, setRows] = useState<Doctor[] | null>(null);
  const [q, setQ] = useState('');
  const [spec, setSpec] = useState('');
  const [filter, setFilter] = useState<Filter>('all');
  const [limit, setLimit] = useState(150);
  const [edit, setEdit] = useState<Doctor | 'new' | null>(null);
  const load = useCallback(() => call('/doctors').then(j => setRows(j.doctors)).catch(fail), [call, fail]);
  useEffect(() => { load(); }, [load]);
  const scoped = useMemo(() => (rows ?? []).filter(d => !province || (d.province ?? 'غير محددة') === province), [rows, province]);
  const specs = useMemo(() => {
    const n = new Map<string, number>();
    for (const d of scoped) if (d.specialty) n.set(d.specialty, (n.get(d.specialty) ?? 0) + 1);
    return [...n].sort((a, b) => b[1] - a[1]);
  }, [scoped]);
  const found = useMemo(() => {
    const words = fold(q).split(' ').filter(Boolean);
    return scoped.filter(d => (!spec || d.specialty === spec)
      && words.every(w => fold(`${d.name} ${d.specialty ?? ''} ${d.areaName ?? ''} ${d.clients.map(c => c.name).join(' ')} ${d.unknown.join(' ')}`).includes(w)));
  }, [scoped, spec, q]);
  if (!rows) return <div className="cr-card cr-muted">جاري تحميل الأطباء…</div>;
  const is: Record<Filter, (d: Doctor) => boolean> = { all: () => true, linked: d => d.clients.length > 0, open: d => !d.clients.length };
  const list = found.filter(is[filter]);
  return (
    <div className="cr-card">
      <div className="cr-row" style={{ marginBottom: 10 }}>
        <input className="cr-input" style={{ flex: '1 1 200px', maxWidth: 320 }} placeholder="بحث بالطبيب أو الصيدلية أو المنطقة…" value={q} onChange={e => { setQ(e.target.value); setLimit(150); }} />
        <select className="cr-input" aria-label="الاختصاص" value={spec} onChange={e => setSpec(e.target.value)}><option value="">كل الاختصاصات</option>{specs.map(([s, n]) => <option key={s} value={s}>{s} ({num(n)})</option>)}</select>
        {([['all', 'الكل'], ['linked', 'مرتبط بصيدلية'], ['open', 'صيدليته غير معروفة']] as [Filter, string][]).map(([id, l]) =>
          <button key={id} className={`cr-btn${filter === id ? ' on' : ''}`} onClick={() => setFilter(id)}>{l} <small>{num(found.filter(is[id]).length)}</small></button>)}
        <span className="cr-grow" />
        <button className="cr-btn primary" onClick={() => setEdit('new')}>+ طبيب</button>
      </div>
      <div className="cr-table-wrap"><table className="cr-table">
        <thead><tr><th>الطبيب</th><th>الاختصاص</th><th>المنطقة</th><th>الصيدليات</th><th></th></tr></thead>
        <tbody>
          {list.slice(0, limit).map(d => (
            <tr key={d.id}>
              <td><b>{d.name}</b>{d.phone && <div className="cr-sub">{d.phone}</div>}</td>
              <td>{d.specialty ?? '—'}</td>
              <td>{d.areaName ?? '—'}{d.province && d.province !== d.areaName && <div className="cr-sub">{d.province}</div>}</td>
              <td>{d.clients.map(c => <div key={c.id}><button className="cr-link" onClick={() => open(c.id)}>{c.name}</button></div>)}
                {d.unknown.map(u => <div key={u} className="cr-muted">{u} — غير معروفة</div>)}{!d.clients.length && !d.unknown.length && '—'}</td>
              <td><button className="cr-btn" onClick={() => setEdit(d)}>تعديل</button></td>
            </tr>
          ))}
          {!list.length && <tr><td colSpan={5} className="cr-muted">لا أطباء بهذا الاختيار.</td></tr>}
        </tbody>
      </table></div>
      {list.length > limit && <button className="cr-btn" style={{ marginTop: 10 }} onClick={() => setLimit(l => l + 300)}>عرض المزيد ({num(list.length - limit)})</button>}
      {edit && <DoctorForm doctor={edit === 'new' ? null : edit} onClose={() => setEdit(null)} onSaved={m => { setEdit(null); changed(m); load(); }} />}
    </div>
  );
}

export function DoctorForm({ doctor, client, onClose, onSaved }: { doctor: Doctor | null; client?: { id: number; name: string; areaName: string | null }; onClose: () => void; onSaved: (msg: string) => void }) {
  const { call, manage } = useRegistry();
  const initial = { name: doctor?.name ?? '', specialty: doctor?.specialty ?? '', areaName: doctor?.areaName ?? client?.areaName ?? '', phone: doctor?.phone ?? '', notes: doctor?.notes ?? '' };
  const [d, setD] = useState(initial);
  const [link, setLink] = useState<{ id: number; name: string } | null>(client ?? null);
  const [picking, setPicking] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const run = async (fn: () => Promise<unknown>, msg: string) => { setBusy(true); setErr(''); try { await fn(); onSaved(msg); } catch (e) { setErr((e as Error).message); setBusy(false); } };
  const save = () => {
    const body: Record<string, unknown> = {};
    for (const k of Object.keys(initial) as (keyof typeof initial)[]) if (!doctor || d[k] !== initial[k]) body[k] = d[k];
    if (link) body.clientId = link.id;
    return run(() => (doctor ? call(`/doctors/${doctor.id}`, 'PUT', body) : call('/doctors', 'POST', body)), 'حُفظ الطبيب');
  };
  return (
    <Modal title={doctor ? doctor.name : 'طبيب جديد'} onClose={onClose}>
      <div className="cr-form">
        {([['name', 'الاسم'], ['specialty', 'الاختصاص'], ['areaName', 'المنطقة'], ['phone', 'الهاتف']] as const).map(([k, l]) =>
          <label key={k}>{l}<input className="cr-input" value={d[k]} onChange={e => setD({ ...d, [k]: e.target.value })} /></label>)}
      </div>
      <label style={{ fontSize: 12, fontWeight: 600 }}>ملاحظات<textarea className="cr-input" rows={2} style={{ width: '100%', marginTop: 4 }} value={d.notes} onChange={e => setD({ ...d, notes: e.target.value })} /></label>
      <div className="cr-row">
        <span className="cr-muted">الصيدليات:</span>
        {doctor?.clients.map(c => <span key={c.id} className="cr-tag">{c.name}</span>)}
        {link && !doctor?.clients.some(c => c.id === link.id) && <span className="cr-tag">{link.name}</span>}
        <button className="cr-btn" onClick={() => setPicking(p => !p)}>ربط بصيدلية</button>
      </div>
      {picking && <ClientPicker initial={doctor?.unknown[0] ?? ''} onPick={c => { setLink(c); setPicking(false); }} />}
      {doctor && manage && doctor.merged.length > 0 && <div className="cr-row"><span className="cr-muted">مدموج فيه:</span>
        {doctor.merged.map(m => <span key={m.id} className="cr-tag x">{m.name}<button aria-label={`فك دمج ${m.name}`} onClick={() => run(() => call(`/doctors/${m.id}/unmerge`, 'POST'), 'فُكّ الدمج')}>✕</button></span>)}</div>}
      {err && <div className="cr-err">{err}</div>}
      <div className="cr-row">
        <button className="cr-btn primary" disabled={busy || !d.name.trim()} onClick={save}>{busy ? 'جاري الحفظ…' : 'حفظ'}</button>
        <span className="cr-grow" />
        {doctor && manage && <button className="cr-btn danger" disabled={busy} onClick={() => { if (confirm(`حذف الطبيب «${doctor.name}» من القاعدة؟ يُتراجع عنه من السجل.`)) run(() => call(`/doctors/${doctor.id}`, 'PUT', { status: 'removed' }), 'حُذف الطبيب'); }}>حذف من القاعدة</button>}
      </div>
    </Modal>
  );
}
