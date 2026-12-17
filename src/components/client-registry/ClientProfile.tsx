import { useCallback, useEffect, useState } from 'react';
import { LocationEditor, PointMap } from './ClientsMap';
import { DoctorForm } from './DoctorsTab';
import { Channel, CHANNEL_LABEL, Client, ClientPicker, day, KIND_LABEL, Modal, money, num, Stat, useRegistry } from './shared';

interface ProfileData {
  client: Client & { notes: string | null; merged: { id: number; name: string; areaName: string | null }[] };
  saved: { id: number; name: string; areaName: string | null }[];
  seenAs: { name: string; areaName: string | null }[];
  channels: Partial<Record<Channel, Stat>>;
  months: { month: string; qty: number; iqd: number }[];
  items: { item: string; qty: number; iqd: number; last: number }[];
  recent: { id: number; day: string; item: string; qty: number; iqd: number; ch: Channel; rep: string | null }[];
  visits: { id: number; date: string; notes: string | null; rep: string | null; items: string[] }[];
  orders: { id: string; type: 'order' | 'repSale'; date: string; warehouse: string | null; status: string; by: string | null; lines: { itemName: string; quantity: number }[] }[];
  field: { id: number; name: string; areaName: string; notes: string | null; closedReason: string | null; createdAt: string; confirmedAt: string | null; photoUrl: string | null; by: string | null }[];
  survey: { id: number; name: string; areaName: string | null; notes: string | null; isActive: boolean }[];
  files: { id: number; name: string | null; areaName: string | null; notes: string | null }[];
  doctors: { id: number; name: string; specialty: string | null; phone: string | null }[];
}
const ORDER_STATUS: Record<string, string> = { pending: 'معلّقة', prepared: 'مجهّزة', confirmed: 'مؤكدة', cancelled: 'ملغاة' };
const place = (x: { areaName: string | null; province?: string | null }) => [x.areaName, x.province !== x.areaName ? x.province : null].filter(Boolean).join(' — ') || 'بلا منطقة';

export default function ClientProfile({ id, onClose }: { id: number; onClose: () => void }) {
  const { call, period, changed, fail, manage } = useRegistry();
  const [addDoctor, setAddDoctor] = useState(false);
  const [p, setP] = useState<ProfileData | null>(null);
  const [err, setErr] = useState('');
  const [mode, setMode] = useState<'view' | 'edit' | 'merge'>('view');
  const load = useCallback(() => call<ProfileData>(`/${id}?${period}`).then(setP).catch(e => setErr(e.message)), [call, id, period]);
  useEffect(() => { setP(null); setErr(''); setMode('view'); load(); }, [load]);
  const act = async (fn: () => Promise<unknown>, msg: string) => {
    try { await fn(); changed(msg); await load(); } catch (e) { fail(e); setErr((e as Error).message); }
  };

  if (!p) return <Modal title="ملف الزبون" onClose={onClose} wide>{err ? <div className="cr-err">{err}</div> : <div className="cr-muted">جاري جمع كل ما يخص هذا الزبون…</div>}</Modal>;
  const c = p.client;
  const net = (['office', 'mercato', 'condition'] as const).reduce((s, k) => s + (p.channels[k]?.iqd ?? 0), 0) - (p.channels.returns?.iqd ?? 0);
  const max = Math.max(1, ...p.months.map(m => m.iqd));
  const notes = [
    ...(c.notes ? [{ k: 'n', t: c.notes, by: 'القاعدة' }] : []),
    ...p.survey.filter(s => s.notes).map(s => ({ k: `s${s.id}`, t: s.notes!, by: 'السيرفي' })),
    ...p.files.filter(f => f.notes).map(f => ({ k: `i${f.id}`, t: f.notes!, by: 'ملف مرفوع' })),
    ...p.field.filter(f => f.notes).map(f => ({ k: `f${f.id}`, t: f.notes!, by: f.by ?? 'مندوب' })),
  ];
  return (
    <Modal title={c.name} onClose={onClose} wide>
      {err && <div className="cr-err">{err}</div>}
      <div className="cr-card">
        <div className="cr-row">
          <span className="cr-tag">{KIND_LABEL[c.kind]}</span>
          <b>{place(c)}</b>
          {c.status === 'closed' && <span className="cr-tag warn">مغلق: {c.closedReason}</span>}
          {c.inSurvey && <span className="cr-tag">في السيرفي</span>}
          {c.inField && <span className="cr-tag">سجّلها المندوبون ميدانياً</span>}
          <span className="cr-grow" />
          <button className={`cr-btn${mode === 'edit' ? ' on' : ''}`} onClick={() => setMode(m => (m === 'edit' ? 'view' : 'edit'))}>تعديل</button>
          {manage && <button className={`cr-btn${mode === 'merge' ? ' on' : ''}`} onClick={() => setMode(m => (m === 'merge' ? 'view' : 'merge'))}>دمج زبون آخر فيه</button>}
          {manage && <button className="cr-btn danger" onClick={() => { if (confirm(`حذف «${c.name}» من القاعدة عند كل المكاتب؟ مبيعاته تبقى في المجموع، ويُتراجع عنه من السجل.`)) call(`/${c.id}`, 'PUT', { status: 'removed' }).then(() => { changed('حُذف'); onClose(); }).catch(e => setErr(e.message)); }}>حذف</button>}
        </div>
        <div className="cr-muted" style={{ marginTop: 6 }}>
          {[c.ownerName && `صاحبها: ${c.ownerName}`, c.phone && `هاتف: ${c.phone}`, c.address && `العنوان: ${c.address}`].filter(Boolean).join(' · ') || 'لا هاتف ولا عنوان مسجّل'}
        </div>
      </div>

      {mode === 'edit' && <EditForm c={c} onSaved={() => { setMode('view'); changed('حُفظ'); load(); }} />}
      {mode === 'merge' && (
        <div className="cr-card">
          <h4>اختر الزبون الذي يُدمج في «{c.name}»</h4>
          <ClientPicker exclude={c.id} onPick={o => { if (confirm(`دمج «${o.name}» (${place(o)}) في «${c.name}»؟ تنتقل مبيعاته وزياراته إلى هذا الملف، ويمكن فكّه لاحقاً.`)) { setMode('view'); act(() => call('/merge', 'POST', { keepId: c.id, mergeId: o.id }), 'تم الدمج'); } }} />
        </div>
      )}

      <div className="cr-tiles">
        <div className="cr-tile"><span>صافي المبيعات (د.ع)</span><b title={num(net)}>{money(net)}</b></div>
        {(Object.keys(CHANNEL_LABEL) as Channel[]).filter(k => p.channels[k]).map(k => (
          <div key={k} className="cr-tile"><span>{CHANNEL_LABEL[k]}</span><b title={num(p.channels[k]!.iqd)}>{money(p.channels[k]!.iqd)}</b><span>{num(p.channels[k]!.qty)} قطعة · {num(p.channels[k]!.n)} سطر</span></div>
        ))}
        <div className="cr-tile"><span>الزيارات</span><b>{num(p.visits.length)}{p.visits.length === 60 ? '+' : ''}</b><span>آخرها: {day(p.visits[0]?.date)}</span></div>
      </div>

      <div className="cr-cols">
        <div className="cr-card">
          <h4>الموقع</h4>
          {c.lat != null && c.lng != null ? <>
            <PointMap lat={c.lat} lng={c.lng} />
            <div className="cr-row" style={{ marginTop: 8 }}>
              <a className="cr-btn" style={{ textDecoration: 'none' }} href={`https://www.google.com/maps?q=${c.lat},${c.lng}`} target="_blank" rel="noreferrer">خرائط Google</a>
              <span className="cr-muted">{c.locSource === 'manual' ? 'حُدِّد يدوياً' : c.locSource === 'import' ? 'من ملف مرفوع' : 'من سيرفي المندوب'}</span>
            </div>
          </> : <div className="cr-muted">لا موقع بعد. يُحدَّد من «تعديل»، أو تلقائياً حين يسجّلها مندوب في السيرفي.</div>}
        </div>
        <div className="cr-card">
          <h4>الملاحظات</h4>
          {notes.map(n => <div key={n.k} style={{ marginBottom: 8, fontSize: 13, whiteSpace: 'pre-wrap' }}>{n.t}<div className="cr-sub">{n.by}</div></div>)}
          {!notes.length && <div className="cr-muted">لا ملاحظات.</div>}
        </div>
      </div>

      {p.months.length > 1 && (
        <div className="cr-card">
          <h4>صافي المبيعات شهرياً (د.ع)</h4>
          <div className="cr-bars">
            {p.months.map(m => (
              <button key={m.month} className="cr-bar" title={`${m.month}: ${num(m.iqd)} د.ع — ${num(m.qty)} قطعة`} aria-label={`${m.month}: ${num(m.iqd)}`}>
                <i style={{ height: `${Math.max(0, m.iqd) / max * 78}%` }} /><span>{m.month.slice(5)}/{m.month.slice(2, 4)}</span>
              </button>
            ))}
          </div>
        </div>
      )}

      <div className="cr-cols">
        <div className="cr-card">
          <h4>الايتمات ({p.items.length}{p.items.length === 60 ? '+' : ''})</h4>
          <div className="cr-scroll"><table className="cr-table"><thead><tr><th>الايتم</th><th>الكمية</th><th>القيمة</th><th>آخر مبيع</th></tr></thead>
            <tbody>{p.items.map(i => <tr key={i.item}><td>{i.item}</td><td className="n">{num(i.qty)}</td><td className="n" title={num(i.iqd)}>{money(i.iqd)}</td><td className="n">{day(i.last)}</td></tr>)}
              {!p.items.length && <tr><td colSpan={4} className="cr-muted">لا مبيعات في الفترة.</td></tr>}</tbody></table></div>
        </div>
        <div className="cr-card">
          <h4>آخر الحركات</h4>
          <div className="cr-scroll"><table className="cr-table"><thead><tr><th>التاريخ</th><th>الايتم</th><th>الكمية</th><th>المصدر</th></tr></thead>
            <tbody>{p.recent.map(r => <tr key={r.id}><td className="n">{day(r.day)}</td><td>{r.item}{r.rep && <div className="cr-sub">{r.rep}</div>}</td><td className="n">{num(r.qty)}</td><td><span className={`cr-tag${r.ch === 'returns' ? ' warn' : ''}`}>{CHANNEL_LABEL[r.ch]}</span></td></tr>)}
              {!p.recent.length && <tr><td colSpan={4} className="cr-muted">لا حركات.</td></tr>}</tbody></table></div>
        </div>
        <div className="cr-card">
          <h4>الزيارات</h4>
          <div className="cr-scroll"><table className="cr-table"><thead><tr><th>التاريخ</th><th>المندوب</th><th>الملاحظة</th></tr></thead>
            <tbody>{p.visits.map(v => <tr key={v.id}><td className="n">{day(v.date)}</td><td>{v.rep ?? '—'}</td><td>{v.notes}{v.items.length > 0 && <div className="cr-sub">{v.items.join('، ')}</div>}</td></tr>)}
              {!p.visits.length && <tr><td colSpan={3} className="cr-muted">لم تُزَر في الفترة.</td></tr>}</tbody></table></div>
        </div>
        <div className="cr-card">
          <h4>الطلبيات ومبيعات المندوبين</h4>
          <div className="cr-muted" style={{ marginBottom: 6 }}>للاطلاع فقط، لا تُجمع مع المبيعات. لكل الفترات.</div>
          <div className="cr-scroll"><table className="cr-table"><thead><tr><th>التاريخ</th><th>التفاصيل</th><th>الحالة</th></tr></thead>
            <tbody>{p.orders.map(o => <tr key={o.id}><td className="n">{day(o.date)}</td><td>{o.lines.map(l => `${l.itemName} (${l.quantity})`).join('، ')}<div className="cr-sub">{[o.type === 'order' ? 'طلبية' : 'مبيع مندوب', o.by, o.warehouse].filter(Boolean).join(' · ')}</div></td><td>{ORDER_STATUS[o.status] ?? o.status}</td></tr>)}
              {!p.orders.length && <tr><td colSpan={3} className="cr-muted">لا طلبيات.</td></tr>}</tbody></table></div>
        </div>
      </div>

      <div className="cr-cols">
        <div className="cr-card">
          <h4>الأسماء التي تُجمع تحت هذا الزبون</h4>
          <div className="cr-row">
            {p.seenAs.map(s => <span key={`${s.name}|${s.areaName}`} className="cr-tag">{s.name}{s.areaName ? ` · ${s.areaName}` : ''}</span>)}
            {!p.seenAs.length && <span className="cr-muted">لم يرد في ملف أو زيارة ضمن الفترة.</span>}
          </div>
          {p.saved.length > 0 && <><div className="cr-muted" style={{ margin: '10px 0 6px' }}>ربطها المستخدمون (✕ يفكّ الربط):</div>
            <div className="cr-row">{p.saved.map(s => <span key={s.id} className="cr-tag x">{s.name}{s.areaName ? ` · ${s.areaName}` : ''}<button aria-label={`فك ربط ${s.name}`} onClick={() => act(() => call(`/names/${s.id}`, 'DELETE'), 'فُكّ الربط')}>✕</button></span>)}</div></>}
          {c.merged.length > 0 && <><div className="cr-muted" style={{ margin: '10px 0 6px' }}>زبائن مدموجون فيه{manage ? ' (✕ يفكّ الدمج)' : ''}:</div>
            <div className="cr-row">{c.merged.map(m => <span key={m.id} className="cr-tag x">{m.name}{m.areaName ? ` · ${m.areaName}` : ''}{manage && <button aria-label={`فك دمج ${m.name}`} onClick={() => act(() => call(`/${m.id}/unmerge`, 'POST'), 'فُكّ الدمج')}>✕</button>}</span>)}</div></>}
        </div>
        <div className="cr-card">
          <div className="cr-row" style={{ marginBottom: 8 }}><h4 style={{ margin: 0 }}>الأطباء المرتبطون ({p.doctors.length})</h4><span className="cr-grow" /><button className="cr-btn" onClick={() => setAddDoctor(true)}>+ طبيب</button></div>
          <div className="cr-row" style={{ marginBottom: 10 }}>{p.doctors.map(d => <span key={d.id} className="cr-tag" title={d.phone ?? ''}>{d.name}{d.specialty ? ` · ${d.specialty}` : ''}</span>)}{!p.doctors.length && <span className="cr-muted">لا طبيب مرتبط بها.</span>}</div>
          <h4>السيرفي</h4>
          {p.field.map(f => (
            <div key={f.id} style={{ fontSize: 12.5, marginBottom: 6 }}>
              {f.by ?? 'مندوب'} سجّلها «{f.name}» في {f.areaName} بتاريخ {day(f.createdAt)}{f.confirmedAt ? ` · أُكّدت ${day(f.confirmedAt)}` : ''}{f.closedReason ? ` · ${f.closedReason}` : ''}
              {f.photoUrl && <> · <a href={f.photoUrl} target="_blank" rel="noreferrer">صورة الواجهة</a></>}
            </div>
          ))}
          {!p.field.length && <div className="cr-muted" style={{ marginBottom: 6 }}>لم يسجّلها مندوب ميدانياً بعد.</div>}
        </div>
      </div>
      {addDoctor && <DoctorForm doctor={null} client={c} onClose={() => setAddDoctor(false)} onSaved={m => { setAddDoctor(false); changed(m); load(); }} />}
    </Modal>
  );
}

const FIELDS = [['name', 'الاسم الثابت'], ['areaName', 'المنطقة'], ['phone', 'الهاتف'], ['ownerName', 'صاحب الصيدلية'], ['address', 'العنوان']] as const;
export function EditForm({ c, onSaved }: { c: (Partial<Client> & { notes?: string | null }) | null; onSaved: (id?: number) => void }) {
  const { call, provinces } = useRegistry();
  const initial = {
    name: c?.name ?? '', areaName: c?.areaName ?? '', phone: c?.phone ?? '', ownerName: c?.ownerName ?? '', address: c?.address ?? '',
    province: c?.province ?? '', kind: c?.kind ?? 'pharmacy', notes: c?.notes ?? '', closed: c?.status === 'closed', lat: c?.lat ?? null, lng: c?.lng ?? null,
  };
  const [d, setD] = useState(initial);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const save = async () => {
    setBusy(true); setErr('');
    // ما لم يتغيّر لا يُرسل: القيم المقروءة من السيرفي تبقى تتبعه ولا تتجمّد في السجل
    const body: Record<string, unknown> = {};
    for (const k of ['name', 'areaName', 'phone', 'ownerName', 'address', 'province', 'kind', 'notes'] as const) if (!c || d[k] !== initial[k]) body[k] = d[k];
    if (!c || d.closed !== initial.closed) body.status = d.closed ? 'closed' : 'active';
    if (d.lat !== initial.lat || d.lng !== initial.lng) { body.lat = d.lat; body.lng = d.lng; }
    try {
      const j = c?.id ? await call(`/${c.id}`, 'PUT', body) : await call('', 'POST', body);
      onSaved(j.id);
    } catch (e) { setErr((e as Error).message); setBusy(false); }
  };
  return (
    <div className="cr-card" style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
      <div className="cr-form">
        {FIELDS.map(([k, label]) => <label key={k}>{label}<input className="cr-input" value={d[k]} onChange={e => setD({ ...d, [k]: e.target.value })} /></label>)}
        <label>المحافظة<select className="cr-input" value={d.province} onChange={e => setD({ ...d, province: e.target.value })}><option value="">حسب المنطقة</option>{provinces.map(p => <option key={p}>{p}</option>)}</select></label>
        <label>النوع<select className="cr-input" value={d.kind} onChange={e => setD({ ...d, kind: e.target.value as Client['kind'] })}>{Object.entries(KIND_LABEL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></label>
      </div>
      <label style={{ fontSize: 12, fontWeight: 600 }}>ملاحظات<textarea className="cr-input" rows={3} style={{ width: '100%', marginTop: 4 }} value={d.notes} onChange={e => setD({ ...d, notes: e.target.value })} /></label>
      <LocationEditor lat={d.lat} lng={d.lng} onChange={(lat, lng) => setD(x => ({ ...x, lat, lng }))} />
      {c?.id && <label style={{ fontSize: 12.5 }}><input type="checkbox" checked={d.closed} onChange={e => setD({ ...d, closed: e.target.checked })} /> مغلقة نهائياً (تخرج من حساب التغطية وتبقى مبيعاتها)</label>}
      {err && <div className="cr-err">{err}</div>}
      <div className="cr-row"><button className="cr-btn primary" disabled={busy || !d.name.trim()} onClick={save}>{busy ? 'جاري الحفظ…' : 'حفظ'}</button></div>
    </div>
  );
}
