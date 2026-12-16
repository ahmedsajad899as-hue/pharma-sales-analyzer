import { useState } from 'react';
import { ErrBox, Field, Modal, btnStyle, UI } from './OfficesPage';
import { ghost, solid, inputSm, Section, Empty, Card, Seg, Notice } from './saKit';

// «أرقام الكروبات»: إضافة رقم وربطه بكود، وتحديد استعماله، ونقل الكروبات إليه.
export type Purpose = 'both' | 'reps' | 'warehouses';
export type Kind = 'reps' | 'warehouses';
export interface WaNumber {
  id: number; label: string; purpose: Purpose; primary: boolean;
  status: string | null; connected: boolean; me: string | null; error: string | null;
  groups: { reps: number; warehouses: number };
}
export const serves = (p: Purpose, kind: Kind) => p === 'both' || p === kind;

const PURPOSE_OPTS = [
  ['reps', 'المندوبين فقط', 'قراءة صامتة لكروبات المندوبين'],
  ['warehouses', 'المذاخر فقط', 'إرسال الطلبيات لكروبات المذاخر وقراءة ردودها وفواتيرها'],
  ['both', 'الاثنين', 'نفس الرقم للنوعين'],
] as const;
const KIND_LABEL: Record<Kind, string> = { reps: 'كروبات المندوبين', warehouses: 'كروبات المذاخر' };

const STATUS_LABEL: Record<string, { text: string; color: string; bg: string }> = {
  connected:     { text: 'متصل ✅',       color: '#16a34a', bg: '#f0fdf4' },
  awaiting_link: { text: 'بانتظار الربط', color: '#b45309', bg: '#fffbeb' },
  reconnecting:  { text: 'يعيد الاتصال…', color: '#b45309', bg: '#fffbeb' },
  starting:      { text: 'يبدأ…',         color: UI.muted,  bg: UI.bg },
  logged_out:    { text: 'غير مربوط',      color: '#b91c1c', bg: '#fef2f2' },
};

type Headers = () => Record<string, string>;
async function call(H: Headers, path: string, method: string, body?: unknown) {
  const res = await fetch(`/api/sa/wa-groups/numbers${path}`, { method, headers: H(), body: body ? JSON.stringify(body) : undefined });
  const d = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(d.error || 'تعذّر تنفيذ الطلب');
  return d;
}

export default function WaNumbersPanel({ numbers, max, H, onChanged }: { numbers: WaNumber[] | null; max: number; H: Headers; onChanged: () => void }) {
  const [adding, setAdding] = useState(false);
  const [label, setLabel] = useState('');
  const [purpose, setPurpose] = useState<Purpose>('warehouses');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const add = async () => {
    setBusy(true); setError('');
    try { await call(H, '', 'POST', { label, purpose }); setAdding(false); setLabel(''); onChanged(); }
    catch (e: any) { setError(e.message); } finally { setBusy(false); }
  };

  return (
    <div style={{ marginBottom: 12 }}>
      <Section title="أرقام الواتساب" count={numbers?.length} accent="#0f172a" end={<>
        <button onClick={onChanged} style={ghost()}>تحديث</button>
        {numbers && numbers.length < max && <button onClick={() => { setError(''); setAdding(true); }} style={solid()}>إضافة رقم</button>}
      </>}>
        {!numbers && <Empty text="جاري التحميل…" />}
        {numbers?.map(n => <NumberCard key={n.id} n={n} many={numbers.length > 1} H={H} onChanged={onChanged} />)}
      </Section>

      {adding && (
        <Modal onClose={() => setAdding(false)} title="إضافة رقم للكروبات">
          <Field label="اسم الرقم" value={label} onChange={setLabel} placeholder="رقم كروبات المذاخر" />
          <div style={{ fontSize: 12.5, fontWeight: 600, color: UI.text, marginBottom: 5 }}>يُستعمل لكروبات</div>
          <Seg value={purpose} options={PURPOSE_OPTS} onChange={setPurpose} />
          <div style={{ fontSize: 12, color: UI.muted, margin: '10px 0' }}>بعد الإضافة اربط الشريحة بكود من بطاقة الرقم. الكروبات الحالية تبقى على أرقامها حتى تنقلها.</div>
          {error && <ErrBox msg={error} />}
          <div style={{ display: 'flex', gap: 10, justifyContent: 'flex-end', marginTop: 8 }}>
            <button onClick={() => setAdding(false)} style={btnStyle('#6b7280', true)}>إلغاء</button>
            <button onClick={add} disabled={busy || !label.trim()} style={{ ...btnStyle('#0f172a', true), opacity: busy || !label.trim() ? 0.5 : 1 }}>{busy ? '…' : 'إضافة'}</button>
          </div>
        </Modal>
      )}
    </div>
  );
}

function NumberCard({ n, many, H, onChanged }: { n: WaNumber; many: boolean; H: Headers; onChanged: () => void }) {
  const [phone, setPhone] = useState('');
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [note, setNote] = useState('');
  const [noteWarn, setNoteWarn] = useState(false);

  const run = async (fn: () => Promise<void>) => {
    setBusy(true); setError(''); setNote('');
    try { await fn(); } catch (e: any) { setError(e.message); } finally { setBusy(false); }
  };
  const pair = () => run(async () => { setCode(''); setCode((await call(H, `/${n.id}/pair`, 'POST', { phone })).pairingCode || ''); });
  const logout = () => {
    if (!window.confirm(`فصل «${n.label}»؟ ستتوقف رسائل كروباته حتى يُربط من جديد.`)) return;
    run(async () => { await call(H, `/${n.id}/logout`, 'POST'); onChanged(); });
  };
  const remove = () => {
    if (!window.confirm(`حذف «${n.label}» نهائياً وفصله من واتساب؟`)) return;
    run(async () => { await call(H, `/${n.id}`, 'DELETE'); onChanged(); });
  };
  const rename = () => {
    const v = window.prompt('اسم الرقم', n.label)?.trim();
    if (v && v !== n.label) run(async () => { await call(H, `/${n.id}`, 'PATCH', { label: v }); onChanged(); });
  };
  const setPurpose = (purpose: Purpose) => run(async () => { await call(H, `/${n.id}`, 'PATCH', { purpose }); onChanged(); });
  const take = (kind: Kind) => {
    if (!window.confirm(`نقل كل ${KIND_LABEL[kind]} إلى «${n.label}»؟ يُنقل فقط ما أُضيف إليه هذا الرقم.`)) return;
    run(async () => {
      const d = await call(H, `/${n.id}/take`, 'POST', { kind });
      setNoteWarn(d.missing.length > 0);
      setNote(`نُقل ${d.moved} كروب.${d.missing.length ? ` لم يُنقل ${d.missing.length} لأن الرقم ليس عضواً فيها: ${d.missing.join('، ')}` : ''}`);
      onChanged();
    });
  };

  const st = STATUS_LABEL[n.status || ''] || { text: n.status || 'الخدمة غير مشغّلة', color: '#b91c1c', bg: '#fef2f2' };
  const me = n.me ? String(n.me).split(':')[0].split('@')[0] : '';
  const showCode = !n.connected && code;

  return (
    <Card title={n.label} meta={me && <span dir="ltr">+{me}</span>} actions={<>
      <button onClick={rename} disabled={busy} style={ghost()}>تسمية</button>
      {n.connected && <button onClick={logout} disabled={busy} style={ghost('#dc2626')}>فصل</button>}
      {!n.primary && <button onClick={remove} disabled={busy} style={ghost('#dc2626')}>حذف</button>}
    </>}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap', fontSize: 12, color: UI.muted }}>
        <span style={{ background: st.bg, color: st.color, borderRadius: 20, padding: '2px 10px', fontSize: 11.5, fontWeight: 700 }}>{st.text}</span>
        <span>{n.groups.warehouses} كروب مذاخر · {n.groups.reps} كروب مندوبين</span>
      </div>
      <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
        <span style={{ fontSize: 11.5, color: UI.muted, minWidth: 64 }}>يُستعمل لـ</span>
        <Seg value={n.purpose} options={PURPOSE_OPTS} onChange={setPurpose} disabled={busy} />
      </div>
      {many && n.connected && (
        <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
          {(['warehouses', 'reps'] as const).filter(k => serves(n.purpose, k)).map(k => (
            <button key={k} onClick={() => take(k)} disabled={busy} style={ghost('#2563eb')}>نقل كل {KIND_LABEL[k]} إليه</button>
          ))}
        </div>
      )}
      {!n.connected && n.status && (
        <>
          {n.error && <div style={{ fontSize: 12, color: UI.faint }}>{n.error}</div>}
          <div style={{ fontSize: 12, color: UI.muted }}>واتساب ← الأجهزة المرتبطة ← ربط جهاز ← الربط برقم الهاتف</div>
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
            <input dir="ltr" value={phone} onChange={e => setPhone(e.target.value)} placeholder="07XXXXXXXXX" style={{ ...inputSm, width: 170 }} />
            <button onClick={pair} disabled={busy || !phone.trim()} style={{ ...solid(), opacity: busy || !phone.trim() ? 0.5 : 1 }}>{busy ? '…' : 'كود الربط'}</button>
          </div>
        </>
      )}
      {showCode && <div dir="ltr" style={{ fontSize: 28, fontWeight: 800, letterSpacing: 5, color: UI.ink, textAlign: 'center', background: UI.bg, borderRadius: 10, padding: 12 }}>{code.length === 8 ? `${code.slice(0, 4)}-${code.slice(4)}` : code}</div>}
      {note && <Notice tone={noteWarn ? 'warn' : 'ok'}>{note}</Notice>}
      {error && <ErrBox msg={error} />}
    </Card>
  );
}
