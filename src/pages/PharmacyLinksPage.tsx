// «صيدلياتي والبونص» — الصيدليات التي ربطت حسابها بالمندوب: فواتير ايتماته والبونص المطلوب منه.
// المدير يرى ما يخص فريقه للقراءة. ميزة اشتراك pharmacy_links.
import { useCallback, useEffect, useRef, useState } from 'react';
import { useAuth } from '../context/AuthContext';
import { daysSince, daysText, fmtDate, fmtNum, request, type BonusState } from '../pharmacy/api';
import { AuthImage, CodeInput, MyCode, Sheet } from '../pharmacy/shared';
import { usePageReshow } from '../hooks/usePageReshow';

interface RLine { id: number; itemName: string; quantity: number; bonusQty: number; state: BonusState; bonusDue: number | null; bonusNote: string | null; bonusDueAt: string | null; remindedAt: string | null; deliveredAt: string | null; receivedAt: string | null }
interface RInvoice { id: number; linkId: number; pharmacy: string; phone: string; place: string; rep: string; mine: boolean; date: string; warehouse: string | null; invoiceNumber: string | null; hasImage: boolean; lines: RLine[] }
interface RLink { id: number; status: 'active' | 'pending'; mine: boolean; rep: string; pharmacy: string; phone: string; place: string }
interface Data { isRep: boolean; code: string | null; hasItems: boolean; links: RLink[]; invoices: RInvoice[] }
type Tab = 'bonus' | 'invoices' | 'links';
const LABEL = { due: 'مطلوب', delivered: 'بانتظار تأكيد الصيدلية', received: 'استلمته الصيدلية' };
const BASE = '/api/pharmacy-links';

export default function PharmacyLinksPage() {
  const { token } = useAuth();
  const headers = useCallback((): Record<string, string> => ({ Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }), [token]);
  const scanned = () => { try { return sessionStorage.getItem('pharmacy-code') ?? ''; } catch { return ''; } };
  const [tab, setTab] = useState<Tab>(scanned() ? 'links' : 'bonus');
  const [days, setDays] = useState(90);
  const [data, setData] = useState<Data | null>(null);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [code, setCode] = useState(scanned);
  const [image, setImage] = useState<RInvoice | null>(null);
  const [sure, setSure] = useState<number | null>(null);
  const [q, setQ] = useState('');
  useEffect(() => { try { sessionStorage.removeItem('pharmacy-code'); } catch { /* لا شيء */ } }, []);

  const load = useCallback(() => request<Data>(`${BASE}?days=${days}`, { headers: headers() }).then(setData).catch(e => setMsg({ ok: false, text: e.message })), [days, headers]);
  useEffect(() => { load(); }, [load]);
  const root = useRef<HTMLDivElement>(null);
  usePageReshow(root, load);
  const act = async (path: string, method: string, body: unknown, done: string) => {
    setBusy(true); setMsg(null);
    try { await request(`${BASE}${path}`, { method, headers: headers(), body: JSON.stringify(body) }); await load(); if (done) setMsg({ ok: true, text: done }); return true; } catch (e: any) { setMsg({ ok: false, text: e.message }); return false; } finally { setBusy(false); }
  };

  const term = q.trim().toLowerCase();
  const hit = (i: RInvoice) => !term || [i.pharmacy, i.place, i.rep, i.warehouse, ...i.lines.map(l => l.itemName)].some(v => v?.toLowerCase().includes(term));
  const invoices = (data?.invoices ?? []).filter(hit);
  const bonuses = invoices.flatMap(i => i.lines.filter(l => l.state).map(l => ({ i, l })))
    .sort((a, b) => Number(a.l.state === 'received') - Number(b.l.state === 'received') || Number(!a.l.remindedAt) - Number(!b.l.remindedAt) || +new Date(a.l.bonusDueAt ?? 0) - +new Date(b.l.bonusDueAt ?? 0));
  const due = (data?.invoices ?? []).flatMap(i => i.lines).filter(l => l.state === 'due').length;
  const who = (i: RInvoice) => [i.place, i.mine ? '' : `المندوب ${i.rep}`].filter(Boolean).join('، ');

  return (
    <div className="ph is-page" ref={root}><div className="ph-main">
      <div className="ph-row" role="group" aria-label="العرض">
        {([['bonus', 'البونص'], ['invoices', 'الفواتير'], ['links', 'الصيدليات']] as [Tab, string][]).map(([t, l]) => (
          <button key={t} type="button" className={`ph-btn${tab === t ? ' is-main' : ''}`} aria-pressed={tab === t} onClick={() => { setTab(t); setMsg(null); }}>{l}{t === 'bonus' && due > 0 && <span className="ph-count">{due}</span>}</button>
        ))}
      </div>
      {msg && <p className={msg.ok ? 'ph-note' : 'ph-error'} role="status">{msg.text}</p>}
      {!data && !msg && <p className="ph-empty" data-splash-wait="">جاري التحميل...</p>}
      {data && tab !== 'links' && <div className="ph-two">
        <label className="ph-field">ابحث عن صيدلية أو ايتم<input type="search" value={q} onChange={e => setQ(e.target.value)} /></label>
        <label className="ph-field">الفترة<select value={days} onChange={e => setDays(Number(e.target.value))}><option value={30}>آخر 30 يوماً</option><option value={90}>آخر 90 يوماً</option><option value={365}>آخر سنة</option></select></label>
      </div>}

      {data && tab === 'bonus' && <>
        {!bonuses.length && <p className="ph-empty">لا يوجد بونص مطلوب من الصيدليات المرتبطة.</p>}
        {bonuses.map(({ i, l }) => (
          <article key={`${i.linkId}-${l.id}`} className="ph-card"><div className="ph-form">
            <div>
              <div className="ph-card-head"><h3><bdi>{l.itemName}</bdi></h3><span className={`ph-tag ${l.state}`}>{LABEL[l.state!]}: {fmtNum(l.bonusDue)}</span></div>
              <p>{i.pharmacy} <a href={`tel:${i.phone}`} dir="ltr">{i.phone}</a></p>
              <p className="ph-mut">{[who(i), `فاتورة ${fmtDate(i.date)}`, i.warehouse, `الكمية ${fmtNum(l.quantity)}`].filter(Boolean).join('، ')}</p>
              <p className="ph-mut">{l.state === 'received' ? `استُلم ${fmtDate(l.receivedAt)}` : `طُلب ${daysText(daysSince(l.bonusDueAt))}`}{l.state === 'due' && l.remindedAt && <b>، ذكّرتك الصيدلية {daysText(daysSince(l.remindedAt))}</b>}{l.bonusNote && <><br />{l.bonusNote}</>}</p>
            </div>
            <div className="ph-row">
              {i.mine && l.state === 'due' && <button type="button" className="ph-btn is-ok" disabled={busy} onClick={() => act(`/lines/${l.id}/delivered`, 'PUT', { delivered: true }, '')}>سلّمت البونص</button>}
              {i.mine && l.state === 'delivered' && <button type="button" className="ph-btn" disabled={busy} onClick={() => act(`/lines/${l.id}/delivered`, 'PUT', { delivered: false }, '')}>تراجع عن التسليم</button>}
              {i.hasImage && <button type="button" className="ph-btn" onClick={() => setImage(i)}>صورة الفاتورة</button>}
            </div>
          </div></article>
        ))}
      </>}

      {data && tab === 'invoices' && <>
        {!invoices.length && <p className="ph-empty">لا توجد فواتير في هذه الفترة.</p>}
        {invoices.map(i => (
          <article key={`${i.linkId}-${i.id}`} className="ph-card"><div className="ph-form">
            <div>
              <div className="ph-card-head"><h3>{i.pharmacy}</h3><time>{fmtDate(i.date)}</time></div>
              <p className="ph-mut">{[who(i), i.warehouse, i.invoiceNumber && `رقم ${i.invoiceNumber}`].filter(Boolean).join('، ')}</p>
              <ul className="ph-lines">{i.lines.map(l => <li key={l.id}><span><bdi>{l.itemName}</bdi></span><b>{fmtNum(l.quantity)}{l.bonusQty > 0 && ` + ${fmtNum(l.bonusQty)}`}</b></li>)}</ul>
            </div>
            {i.hasImage && <div><button type="button" className="ph-btn" onClick={() => setImage(i)}>صورة الفاتورة</button></div>}
          </div></article>
        ))}
      </>}

      {data && tab === 'links' && <>
        {data.isRep && data.code && <>
          <MyCode code={data.code} url={`${location.origin}/pharmacy?rep=${data.code}`}>رقمك للربط. يمسحه صاحب الصيدلية بكاميرا هاتفه، فينشئ حسابه ويرتبط بك.</MyCode>
          <CodeInput label="رقم الصيدلية" param="pharmacy" action="إرسال طلب" busy={busy} value={code} onChange={setCode}
            onSubmit={c => act('/request', 'POST', { code: c }, 'أُرسل الطلب. يظهر الربط بعد موافقة الصيدلية.').then(ok => { if (ok) setCode(''); })} />
          {!data.hasItems && <p className="ph-note">لم تُحدَّد ايتماتك في التطبيق، فلا تظهر لك الفواتير تلقائياً. اطلب من إدارتك تحديدها.</p>}
        </>}
        {data.links.map(l => (
          <article key={l.id} className="ph-card"><div className="ph-form">
            <div><div className="ph-card-head"><h3>{l.pharmacy}</h3>{l.status === 'pending' && <span className="ph-tag due">بانتظار الموافقة</span>}</div>
              <p className="ph-mut">{[l.place, l.mine ? '' : `المندوب ${l.rep}`].filter(Boolean).join('، ')}</p>{l.status === 'active' && <a href={`tel:${l.phone}`} dir="ltr">{l.phone}</a>}</div>
            {l.mine && <div><button type="button" className="ph-btn is-bad" disabled={busy} onClick={() => (sure === l.id ? act(`/links/${l.id}`, 'DELETE', {}, '').then(() => setSure(null)) : setSure(l.id))}>{sure === l.id ? 'تأكيد الإلغاء' : l.status === 'pending' ? 'إلغاء الطلب' : 'إلغاء الربط'}</button></div>}
          </div></article>
        ))}
        {!data.links.length && <p className="ph-empty">لا توجد صيدليات مرتبطة بعد.</p>}
      </>}
      {image && <Sheet wide title={`${image.pharmacy}، ${fmtDate(image.date)}`} onClose={() => setImage(null)}><AuthImage url={`${BASE}/invoices/${image.id}/image`} headers={headers} alt="صورة الفاتورة" /></Sheet>}
    </div></div>
  );
}
