import { useCallback, useEffect, useState, type ReactNode } from 'react';
import { api, authHeaders, daysSince, daysText, fmtDate, fmtNum, type BonusState, type Invoice, type Line, type RepLink } from './api';
import { AuthImage, Sheet } from './shared';

export const STATE: Record<Exclude<BonusState, null>, string> = { due: 'بونص مطلوب', delivered: 'المندوب أشّر التسليم', received: 'استُلم البونص' };

/** أزرار البونص لسطر واحد — في الفاتورة وفي تبويب البونص. */
export function BonusActions({ line, run, busy, children }: { line: Line; run: (fn: () => Promise<unknown>) => void; busy: boolean; children?: ReactNode }) {
  const [edit, setEdit] = useState(false);
  const [qty, setQty] = useState(String(line.bonusDue ?? ''));
  const [note, setNote] = useState(line.bonusNote ?? '');
  const open = line.state === 'due' || line.state === 'delivered';
  const save = (q: number) => { setEdit(false); run(() => api(`/lines/${line.id}/bonus`, 'PUT', { qty: q, note })); };
  return (
    <div className="ph-form">
      {line.state && (
        <p className="ph-mut">
          <span className={`ph-tag ${line.state}`}>{STATE[line.state]}: {fmtNum(line.bonusDue)}</span>{' '}
          {line.state === 'received' ? `بتاريخ ${fmtDate(line.receivedAt)}` : `طُلب ${daysText(daysSince(line.bonusDueAt))}`}
          {open && line.remindedAt && `، آخر تذكير ${daysText(daysSince(line.remindedAt))}`}
          {line.bonusNote && <><br />{line.bonusNote}</>}
        </p>
      )}
      {edit ? (
        <form className="ph-form" onSubmit={e => { e.preventDefault(); if (Number(qty) > 0) save(Number(qty)); }}>
          <div className="ph-two">
            <label className="ph-field">كمية البونص المطلوب<input type="number" lang="en" inputMode="decimal" min="0.01" step="any" required autoFocus value={qty} onChange={e => setQty(e.target.value)} /></label>
            <label className="ph-field">ملاحظة (اختياري)<input value={note} maxLength={300} onChange={e => setNote(e.target.value)} /></label>
          </div>
          <div className="ph-row">
            <button type="submit" className="ph-btn is-main" disabled={busy}>حفظ البونص</button>
            {line.state && <button type="button" className="ph-btn is-bad" disabled={busy} onClick={() => save(0)}>حذف الطلب</button>}
            <button type="button" className="ph-btn" onClick={() => setEdit(false)}>إلغاء</button>
          </div>
        </form>
      ) : (
        <div className="ph-row">
          {open && <button type="button" className="ph-btn is-ok" disabled={busy} onClick={() => run(() => api(`/lines/${line.id}/received`, 'PUT', { received: true }))}>استلمت البونص</button>}
          {open && line.reps.length > 0 && <button type="button" className="ph-btn" disabled={busy} onClick={() => run(() => api(`/lines/${line.id}/remind`, 'POST'))}>{line.state === 'delivered' ? 'لم يصل، ذكّر المندوب' : 'ذكّر المندوب'}</button>}
          {line.state === 'received'
            ? <button type="button" className="ph-btn" disabled={busy} onClick={() => run(() => api(`/lines/${line.id}/received`, 'PUT', { received: false }))}>تراجع عن الاستلام</button>
            : <button type="button" className="ph-btn" disabled={busy} onClick={() => setEdit(true)}>{open ? 'تعديل البونص' : 'أطلب عليه بونص'}</button>}
          {children}
        </div>
      )}
    </div>
  );
}

function LineForm({ line, links, busy, onSave, onDelete, onCancel }: {
  line?: Line; links: RepLink[]; busy: boolean; onSave: (b: Record<string, unknown>) => void; onDelete?: () => void; onCancel: () => void;
}) {
  const [f, setF] = useState({ itemName: line?.itemName ?? '', company: line?.company ?? '', quantity: String(line?.quantity ?? ''), bonusQty: String(line?.bonusQty ?? '0'), rep: line?.manualLinkId == null ? 'auto' : String(line.manualLinkId) });
  const [sure, setSure] = useState(false);
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) => setF(p => ({ ...p, [k]: e.target.value }));
  return (
    <form className="ph-form" onSubmit={e => {
      e.preventDefault();
      const body: Record<string, unknown> = { itemName: f.itemName, quantity: f.quantity || 0, bonusQty: f.bonusQty || 0, manualLinkId: f.rep === 'auto' ? null : Number(f.rep) };
      if (f.company !== (line?.company ?? '')) body.company = f.company; // وإلا تُؤخذ شركة الايتم من الكتالوج
      onSave(body);
    }}>
      {line && line.rawName !== line.itemName && <p className="ph-mut">كما في الصورة: <bdi>{line.rawName}</bdi></p>}
      <label className="ph-field">اسم الايتم<input required maxLength={200} value={f.itemName} onChange={set('itemName')} /></label>
      <label className="ph-field">الشركة<input maxLength={120} value={f.company} onChange={set('company')} /></label>
      <div className="ph-two">
        <label className="ph-field">الكمية<input type="number" lang="en" inputMode="decimal" min="0" step="any" required value={f.quantity} onChange={set('quantity')} /></label>
        <label className="ph-field">بونص في الفاتورة<input type="number" lang="en" inputMode="decimal" min="0" step="any" value={f.bonusQty} onChange={set('bonusQty')} /></label>
      </div>
      <label className="ph-field">يظهر عند المندوب
        <select value={f.rep} onChange={set('rep')}>
          <option value="auto">تلقائي حسب ايتمات المندوب</option>
          {links.filter(l => l.status === 'active').map(l => <option key={l.id} value={l.id}>{l.name}{l.company ? ` / ${l.company}` : ''}</option>)}
          <option value="0">لا يظهر لأحد</option>
        </select>
      </label>
      <div className="ph-row">
        <button type="submit" className="ph-btn is-main" disabled={busy}>حفظ الايتم</button>
        <button type="button" className="ph-btn" onClick={onCancel}>إلغاء</button>
        {onDelete && <button type="button" className="ph-btn is-bad" disabled={busy} onClick={() => (sure ? onDelete() : setSure(true))}>{sure ? 'تأكيد حذف الايتم' : 'حذف الايتم'}</button>}
      </div>
    </form>
  );
}

export default function InvoiceSheet({ id, links, onClose, onChanged }: { id: number; links: RepLink[]; onClose: () => void; onChanged: () => void }) {
  const [inv, setInv] = useState<Invoice | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [edit, setEdit] = useState<number | 'new' | 'head' | null>(null);
  const [sure, setSure] = useState(false);
  const load = useCallback(() => api<Invoice>(`/invoices/${id}`).then(setInv).catch(e => setError(e.message)), [id]);
  useEffect(() => { load(); }, [load]);
  const reading = inv?.status === 'reading';
  useEffect(() => { if (!reading) return; const t = setInterval(load, 3000); return () => clearInterval(t); }, [reading, load]);
  const run = async (fn: () => Promise<unknown>) => {
    setBusy(true); setError('');
    try { await fn(); setEdit(null); await load(); onChanged(); } catch (e: any) { setError(e.message); } finally { setBusy(false); }
  };
  const remove = async () => {
    if (!sure) { setSure(true); return; }
    setBusy(true);
    try { await api(`/invoices/${id}`, 'DELETE'); onChanged(); onClose(); } catch (e: any) { setError(e.message); setBusy(false); }
  };

  return (
    <Sheet wide title={inv?.warehouse || 'فاتورة'} onClose={onClose}>
      {error && <p className="ph-error" role="alert">{error}</p>}
      <AuthImage url={`/api/pharmacy-portal/invoices/${id}/image`} headers={authHeaders} alt="صورة الفاتورة" />
      {inv && <>
        {edit === 'head' ? <HeadForm inv={inv} busy={busy} onCancel={() => setEdit(null)} onSave={b => run(() => api(`/invoices/${id}`, 'PATCH', b))} /> : (
          <div className="ph-row">
            <p className="ph-grow ph-mut">{fmtDate(inv.date)}{!inv.dateKnown && ' (تاريخ الرفع)'}{inv.invoiceNumber && <>، رقم <bdi>{inv.invoiceNumber}</bdi></>}{inv.note && <><br />{inv.note}</>}</p>
            <button type="button" className="ph-btn" onClick={() => setEdit('head')}>تعديل البيانات</button>
          </div>
        )}
        {reading && <div><p className="ph-mut">جاري قراءة الايتمات من الصورة. يمكنك إغلاقها والمتابعة.</p><div className="ph-wait" /></div>}
        {inv.status === 'failed' && <div className="ph-form"><p className="ph-error">{inv.error}</p>
          <button type="button" className="ph-btn is-main" disabled={busy} onClick={() => run(() => api(`/invoices/${id}/retry`, 'POST'))}>إعادة القراءة</button></div>}
        {inv.lines.map(l => (
          <article key={l.id} className="ph-card">
            {edit === l.id ? <LineForm line={l} links={links} busy={busy} onCancel={() => setEdit(null)}
              onSave={b => run(() => api(`/lines/${l.id}`, 'PATCH', b))} onDelete={() => run(() => api(`/lines/${l.id}`, 'DELETE'))} /> : <div className="ph-form">
              <div>
                <h3><bdi>{l.itemName}</bdi></h3>
                {l.company && <p className="ph-mut">{l.company}</p>}
                <div className="ph-nums">
                  <span>الكمية <b>{fmtNum(l.quantity)}</b></span>
                  {l.bonusQty > 0 && <span>بونص في الفاتورة <b>{fmtNum(l.bonusQty)}</b></span>}
                  {l.total != null && <span>المبلغ <b>{fmtNum(l.total)}</b></span>}
                </div>
                <p className="ph-mut">{l.reps.length ? `يظهر عند: ${l.reps.map(r => r.name).join('، ')}` : 'لا يوجد مندوب مرتبط بهذا الايتم'}</p>
              </div>
              <BonusActions key={`${l.bonusDue}|${l.bonusNote}`} line={l} run={run} busy={busy}>
                <button type="button" className="ph-btn" onClick={() => setEdit(l.id)}>تعديل الايتم</button>
              </BonusActions>
            </div>}
          </article>
        ))}
        {!reading && (edit === 'new'
          ? <div className="ph-card"><LineForm links={links} busy={busy} onCancel={() => setEdit(null)} onSave={b => run(() => api(`/invoices/${id}/lines`, 'POST', b))} /></div>
          : <button type="button" className="ph-btn" onClick={() => setEdit('new')}>إضافة ايتم</button>)}
        <button type="button" className="ph-btn is-bad" disabled={busy} onClick={remove}>{sure ? 'تأكيد: احذف الفاتورة وصورتها نهائياً' : 'حذف الفاتورة'}</button>
      </>}
    </Sheet>
  );
}

function HeadForm({ inv, busy, onSave, onCancel }: { inv: Invoice; busy: boolean; onSave: (b: Record<string, unknown>) => void; onCancel: () => void }) {
  const day = inv.date.slice(0, 10);
  const [f, setF] = useState({ warehouse: inv.warehouse ?? '', invoiceNumber: inv.invoiceNumber ?? '', date: day, note: inv.note ?? '' });
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) => setF(p => ({ ...p, [k]: e.target.value }));
  return (
    <form className="ph-form" onSubmit={e => { e.preventDefault(); const { date, ...rest } = f; onSave(date !== day || inv.dateKnown ? f : rest); }}>
      <label className="ph-field">المذخر<input maxLength={120} value={f.warehouse} onChange={set('warehouse')} /></label>
      <div className="ph-two">
        <label className="ph-field">رقم الفاتورة<input maxLength={40} value={f.invoiceNumber} onChange={set('invoiceNumber')} /></label>
        <label className="ph-field">تاريخ الفاتورة<input type="date" required value={f.date} onChange={set('date')} /></label>
      </div>
      <label className="ph-field">ملاحظة<textarea maxLength={500} value={f.note} onChange={set('note')} /></label>
      <div className="ph-row"><button type="submit" className="ph-btn is-main" disabled={busy}>حفظ البيانات</button><button type="button" className="ph-btn" onClick={onCancel}>إلغاء</button></div>
    </form>
  );
}
