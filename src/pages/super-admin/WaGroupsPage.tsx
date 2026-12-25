import { useCallback, useEffect, useState, type ReactNode } from 'react';
import { useSuperAdmin } from '../../context/SuperAdminContext';
import { ErrBox, Modal, btnStyle, UI } from './OfficesPage';
import { OrderTextModeField, ORDER_MODE_SHORT, type OrderTextMode } from './OrderTextModeField';
import { type AiMode } from './AiModeButtons';
import { ghost, tag, Toggle, AiSeg, ImageSeg, IMAGE_MODES, type ImageMode, Section, Empty, Card, Notice } from './saKit';
import WaNumbersPanel, { serves, type Kind, type WaNumber } from './WaNumbersPanel';

// numbers = أرقامنا الأعضاء في الكروب (معرّفات)
interface Group { jid: string; name: string; size: number; numbers: number[] }
interface UserOption { id: number; username: string; displayName?: string | null; role: string }
interface ListenLink {
  jid: string; name: string | null; userId: number; isActive: boolean; orderTextMode: OrderTextMode; aiMode?: AiMode; imageMode?: ImageMode | null; provinceId?: number | null; user?: UserOption;
  messageCount: number; orderCount: number; attachedCount: number; failedCount: number; lastMessageAt: string | null; lastOrderAt: string | null;
  skippedCount?: number; allowedSenders?: string[] | null; knownSenders?: Record<string, KnownSender> | null;
}
interface KnownSender { name: string | null; count: number; lastAt: string }
interface LinkForm { jid: string; name: string; userId?: number; orderTextMode: OrderTextMode; isNew: boolean; senders: string[]; known: Record<string, KnownSender>; numberId?: number; provinceId: number | null }
interface ProvinceOpt { id: number; name: string }
interface WarehouseOption { id: number; name: string; province: string | null; phone: string; channel: string; groupJid: string | null; owner: string | null }
interface WhSwitches { send: boolean; read: boolean }
interface WhForm { jid: string; name: string; warehouseId?: number; q: string; numberId?: number }
interface PendingAt { userId: number; name: string; count: number }
interface Retrying { count: number; nextAt: number | null; lastError: string | null; queueFull?: boolean }
interface Destination {
  reviewer: { id: number; name: string; role: string; isActive: boolean };
  office: string | null;
  conditionOn: boolean;
  ownItems: number;
  managers: { id: number; name: string; company: string | null; items: number }[];
  conditionFile: { ownerName: string; id: number | null; name: string | null; rows: number };
}

/** «+9647…» أو «رقم مخفي» لمعرّف LID — واتساب لا يكشف الرقم في بعض الكروبات. */
const senderLabel = (key: string) => key.startsWith('lid:') ? `رقم مخفي …${key.slice(-4)}` : `+${key}`;

/** من تُحلَّل رسائله: الكل، أو أشخاص مختارون ممن كتبوا في الكروب / رقم يُكتب يدوياً. */
function SendersField({ value, known, onChange }: { value: string[]; known: Record<string, KnownSender>; onChange: (v: string[]) => void }) {
  const [restrict, setRestrict] = useState(value.length > 0);
  const [manual, setManual] = useState('');
  const rows: [string, KnownSender][] = Object.entries(known).sort((a, b) => b[1].count - a[1].count);
  for (const k of value) if (!known[k]) rows.push([k, { name: null, count: 0, lastAt: '' }]);
  const toggle = (k: string) => onChange(value.includes(k) ? value.filter(x => x !== k) : [...value, k]);
  const addManual = () => {
    let d = manual.replace(/[٠-٩]/g, c => String(c.charCodeAt(0) - 0x0660)).replace(/\D/g, '');
    if (d.startsWith('00')) d = d.slice(2);
    if (/^07\d{9}$/.test(d)) d = '964' + d.slice(1);
    if (d.length < 8) return;
    if (!value.includes(d)) onChange([...value, d]);
    setManual('');
  };
  const radio = (on: boolean, label: string, click: () => void) => (
    <label style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 13, color: UI.text, cursor: 'pointer' }}>
      <input type="radio" checked={on} onChange={click} /> {label}
    </label>
  );
  return (
    <div style={{ marginBottom: 14 }}>
      <label style={{ display: 'block', fontSize: 12.5, fontWeight: 600, color: UI.text, marginBottom: 6 }}>الأشخاص الذين تُحلَّل طلبياتهم</label>
      <div style={{ display: 'flex', gap: 16, flexWrap: 'wrap', marginBottom: 8 }}>
        {radio(!restrict, 'كل أعضاء الكروب', () => { setRestrict(false); onChange([]); })}
        {radio(restrict, 'أشخاص محدّدون فقط', () => setRestrict(true))}
      </div>
      {restrict && (
        <div style={{ background: '#f8fafc', border: '1px solid #e2e8f0', borderRadius: 10, padding: '10px 12px' }}>
          {rows.length === 0 && <div style={{ fontSize: 12, color: UI.muted, marginBottom: 8 }}>لا أحد بعد — أضف رقماً يدوياً.</div>}
          <div style={{ maxHeight: 220, overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: 4 }}>
            {rows.map(([k, v]) => (
              <label key={k} style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 12.5, color: UI.text, cursor: 'pointer', padding: '3px 0' }}>
                <input type="checkbox" checked={value.includes(k)} onChange={() => toggle(k)} />
                <span style={{ fontWeight: 600, color: UI.ink }}>{v.name || '—'}</span>
                <span dir="ltr" style={{ color: UI.muted, fontSize: 11.5 }}>{senderLabel(k)}</span>
                {v.count > 0 && <span style={{ color: UI.faint, fontSize: 11, marginInlineStart: 'auto' }}>{v.count} رسالة · {ago(v.lastAt)}</span>}
              </label>
            ))}
          </div>
          <div style={{ display: 'flex', gap: 6, marginTop: 8 }}>
            <input dir="ltr" value={manual} onChange={e => setManual(e.target.value)} onKeyDown={e => { if (e.key === 'Enter') addManual(); }} placeholder="07XXXXXXXXX"
              style={{ padding: '6px 10px', border: '1px solid #d8dee8', borderRadius: 8, fontSize: 13, width: 160, fontFamily: 'inherit' }} />
            <button type="button" onClick={addManual} style={btnStyle('#3b82f6', true)}>إضافة رقم</button>
          </div>
          {value.length === 0 && <div style={{ fontSize: 11.5, color: '#b45309', marginTop: 6 }}>لم تختر أحداً — سيُحفظ كـ«كل الأعضاء».</div>}
        </div>
      )}
    </div>
  );
}

const userLabel = (u?: UserOption) => u ? (u.displayName || u.username) : '—';

/** نفس effectiveImageMode على السيرفر: بلا اختيار صريح تتبع الصور تحليل النصوص (إطفاء/المحلل ⇒ مطفأ). */
const imageModeOf = (l: ListenLink): ImageMode =>
  (IMAGE_MODES as readonly string[]).includes(l.imageMode || '') ? (l.imageMode as ImageMode)
    : (l.aiMode === 'off' || l.aiMode === 'parser') ? 'off' : 'default';

// «قبل 5 د» / «قبل 3 س» / «قبل 2 ي» — تشخيص سريع: هل الكروب يُقرأ فعلاً؟
function ago(iso: string | null): string {
  if (!iso) return '—';
  const min = Math.max(0, Math.round((Date.now() - new Date(iso).getTime()) / 60000));
  if (min < 1) return 'الآن';
  if (min < 60) return `قبل ${min} د`;
  if (min < 24 * 60) return `قبل ${Math.round(min / 60)} س`;
  return `قبل ${Math.round(min / 1440)} ي`;
}

// «بعد 12 د» — موعد إعادة القراءة القادمة
function untilLabel(ms: number): string {
  const min = Math.round((ms - Date.now()) / 60000);
  if (min <= 1) return 'خلال دقائق';
  if (min < 60) return `بعد ${min} د`;
  return `بعد ${Math.round(min / 60)} س`;
}

/** مسار البيانات للحساب المختار — يُجلب من نفس قواعد السيرفر الفعلية. */
function DestinationBox({ d }: { d: Destination }) {
  const step = (n: number, body: ReactNode) => (
    <div style={{ display: 'flex', gap: 8, alignItems: 'flex-start' }}>
      <span style={{ flex: '0 0 20px', height: 20, borderRadius: 10, background: '#0f172a', color: '#fff', fontSize: 11, fontWeight: 700, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>{n}</span>
      <div style={{ flex: 1 }}>{body}</div>
    </div>
  );
  return (
    <div style={{ background: '#f8fafc', border: '1px solid #e2e8f0', borderRadius: 10, padding: '12px 14px', marginBottom: 14, fontSize: 12.5, color: UI.text, lineHeight: 1.7, display: 'flex', flexDirection: 'column', gap: 8 }}>
      <div style={{ fontWeight: 700, color: UI.ink }}>وين راح تروح البيانات؟</div>
      {!d.reviewer.isActive && <div style={{ color: '#b91c1c', fontWeight: 600 }}>⛔ هذا الحساب معطّل — رسائل الكروب لن تُسجَّل.</div>}
      {!d.conditionOn && <div style={{ color: '#b91c1c', fontWeight: 600 }}>⛔ ميزة «فواتير البوت ← اللكوديشن» معطّلة لهذا الحساب — لن يدخل شيء الطابور. فعّلها من «المميزات».</div>}
      {step(1, <>طابور المراجعة عند <b>{d.reviewer.name}</b> ({d.reviewer.role}){d.office ? <> — مكتب {d.office}</> : null}، بصفحة الرفع ← طلبيات البوت.</>)}
      {step(2, d.managers.length ? (
        <>
          كل سطر يتحوّل تلقائياً لمدير الشركة اللي يملك الايتم:
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginTop: 4 }}>
            {d.managers.map(m => (
              <span key={m.id} style={{ background: '#eef2ff', color: '#3730a3', borderRadius: 14, padding: '2px 9px', fontSize: 11.5 }}>
                {m.name}{m.company ? ` · ${m.company}` : ''} <span style={{ opacity: 0.7 }}>({m.items} ايتم)</span>
              </span>
            ))}
          </div>
          <div style={{ fontSize: 11.5, color: UI.faint, marginTop: 4 }}>
            {d.ownItems ? `ايتمات ${d.reviewer.name} (${d.ownItems}) والايتمات بلا مدير تبقى عنده.` : `الايتمات بلا مدير تبقى عند ${d.reviewer.name}.`}
          </div>
        </>
      ) : (
        <>كل الأسطر تبقى عند {d.reviewer.name} — لا مدراء شركات بايتمات مُسنَدة في مكتبه.</>
      ))}
      {step(3, <>
        بعد الاعتماد تُحفظ في ملف اللكوديشن المشترك
        {d.conditionFile.id
          ? <> <b>#{d.conditionFile.id}</b> «{d.conditionFile.name}» ({d.conditionFile.rows} سطر)</>
          : <> (سيُنشأ أول مرة)</>}
        {' '}— صاحبه {d.conditionFile.ownerName}. كل مدير يشوف بيه أسطر ايتمات فريقه.
      </>)}
    </div>
  );
}

// «أرقام الكروبات» — شرائح مخصّصة تعمل كواتساب ويب (خدمة wa-groups على السيرفر)، لكل رقم
// استعماله (مندوبين / مذاخر / الاثنين) ولكل كروب رقمه المسؤول. لكل النظام ⇒ ماستر أدمن فقط.
// نوع كل كروب يُحدَّد هنا: كروب مذخر (يرسل ويستقبل) أو كروب مندوبين (قراءة صامتة فقط).
export default function WaGroupsPage() {
  const { token } = useSuperAdmin();
  const H = useCallback(() => ({ Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }), [token]);

  const [numbers, setNumbers] = useState<WaNumber[] | null>(null);
  const [maxNumbers, setMaxNumbers] = useState(5);
  const [serviceErr, setServiceErr] = useState('');
  const [numberByJid, setNumberByJid] = useState<Record<string, number>>({});
  const [error, setError]   = useState('');
  const [groups, setGroups] = useState<Group[] | null>(null);
  const [links, setLinks]   = useState<Record<string, ListenLink>>({});
  const [provinces, setProvinces] = useState<ProvinceOpt[]>([]);
  const [titleProvince, setTitleProvince] = useState<Record<string, ProvinceOpt | null>>({}); // ما يُفهم من اسم الكروب
  const [whByJid, setWhByJid] = useState<Record<string, string[]>>({});
  const [whSw, setWhSw] = useState<Record<string, WhSwitches>>({});
  const [users, setUsers]   = useState<UserOption[]>([]);
  const [form, setForm]     = useState<LinkForm | null>(null);
  const [saving, setSaving] = useState(false);
  const [formError, setFormError] = useState('');
  const [pendingByJid, setPendingByJid] = useState<Record<string, PendingAt[]>>({});
  const [retryByJid, setRetryByJid] = useState<Record<string, Retrying>>({});
  const [dest, setDest] = useState<Destination | null>(null);
  const [destErr, setDestErr] = useState('');
  const [whList, setWhList] = useState<WarehouseOption[] | null>(null);
  const [whForm, setWhForm] = useState<WhForm | null>(null);

  const load = useCallback(() => {
    fetch('/api/sa/wa-groups/numbers', { headers: H() }).then(r => r.json()).then(d => {
      if (!d.success) { setServiceErr(d.error || 'تعذّر التحميل'); return; }
      setNumbers(d.numbers); setMaxNumbers(d.max); setServiceErr(d.error || '');
    }).catch(() => setServiceErr('تعذّر الاتصال بالسيرفر'));
  }, [H]);
  useEffect(() => { load(); const t = setInterval(load, 4000); return () => clearInterval(t); }, [load]);

  // اتصال رقم أو انقطاعه يغيّر الكروبات المتاحة
  const onlineKey = (numbers || []).filter(n => n.connected).map(n => n.id).join(',');
  const loadGroups = useCallback(() => {
    fetch('/api/sa/wa-groups/groups', { headers: H() }).then(r => r.json()).then(d => setGroups(d.groups || [])).catch(() => {});
  }, [H]);
  useEffect(() => { if (onlineKey) loadGroups(); else setGroups(null); }, [onlineKey, loadGroups]);

  const loadLinks = useCallback(() => {
    fetch('/api/sa/wa-groups/links', { headers: H() }).then(r => r.json()).then(d => {
      if (!d.success) return;
      setLinks(Object.fromEntries((d.links as ListenLink[]).map(l => [l.jid, l])));
      setProvinces(d.provinces || []);
      setTitleProvince(d.titleProvince || {});
      setWhByJid(d.warehouses || {});
      setNumberByJid(d.numberByJid || {});
      setWhSw(d.warehouseSwitches || {});
      setPendingByJid(d.pending || {});
      setRetryByJid(d.retrying || {});
    }).catch(() => {});
  }, [H]);

  // مسار البيانات يتبع الحساب المختار في النافذة
  const formUserId = form?.userId;
  useEffect(() => {
    setDest(null); setDestErr('');
    if (!formUserId) return;
    let alive = true;
    fetch(`/api/sa/wa-groups/destination?userId=${formUserId}`, { headers: H() })
      .then(r => r.json())
      .then(d => { if (alive) d.success ? setDest(d) : setDestErr(d.error || 'تعذّر جلب المسار'); })
      .catch(() => { if (alive) setDestErr('تعذّر جلب المسار'); });
    return () => { alive = false; };
  }, [formUserId, H]);
  useEffect(() => { loadLinks(); }, [loadLinks]);
  useEffect(() => {
    fetch('/api/sa/users', { headers: H() }).then(r => r.json()).then(d => { if (d.success) setUsers(d.data); }).catch(() => {});
  }, [H]);

  const putLink = async (body: Record<string, unknown>) => {
    const res = await fetch('/api/sa/wa-groups/links', { method: 'PUT', headers: H(), body: JSON.stringify(body) });
    const d = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(d.error || 'تعذّر الحفظ');
  };
  const saveForm = async () => {
    if (!form) return;
    if (!form.userId) { setFormError('اختر الحساب الذي تُسجَّل عليه المبيعات'); return; }
    setSaving(true); setFormError('');
    try {
      await putLink({ jid: form.jid, name: form.name, userId: form.userId, orderTextMode: form.orderTextMode, allowedSenders: form.senders, provinceId: form.provinceId, ...(form.numberId && form.numberId !== numberByJid[form.jid] ? { numberId: form.numberId } : {}), ...(form.isNew ? { isActive: true } : {}) });
      setForm(null); loadLinks();
    } catch (e: any) { setFormError(e.message); } finally { setSaving(false); }
  };
  const toggleLink = async (l: ListenLink) => {
    try { await putLink({ jid: l.jid, isActive: !l.isActive }); loadLinks(); } catch (e: any) { setError(e.message); }
  };
  const setAiMode = async (l: ListenLink, aiMode: AiMode) => {
    // أول تغيير للنص يثبّت وضع الصور الحالي كي لا يتبدّل معه ضمنياً
    const keep = l.imageMode ? {} : { imageMode: imageModeOf(l) };
    try { await putLink({ jid: l.jid, aiMode, ...keep }); await loadLinks(); } catch (e: any) { setError(e.message); }
  };
  const setImageMode = async (l: ListenLink, imageMode: ImageMode) => {
    try { await putLink({ jid: l.jid, imageMode }); await loadLinks(); } catch (e: any) { setError(e.message); }
  };
  const setProvince = async (l: ListenLink, provinceId: number | null) => {
    setError('');
    setLinks(m => ({ ...m, [l.jid]: { ...l, provinceId } }));
    try { await putLink({ jid: l.jid, provinceId }); } catch (e: any) { setError(e.message); }
    loadLinks();
  };
  const removeLink = async (l: ListenLink) => {
    if (!window.confirm(`إلغاء القراءة الصامتة لكروب «${l.name || l.jid}»؟ لن تُسجَّل رسائله بعد الآن.`)) return;
    await fetch(`/api/sa/wa-groups/links/${encodeURIComponent(l.jid)}`, { method: 'DELETE', headers: H() });
    loadLinks();
  };

  const openWhForm = (g: Group) => {
    setFormError('');
    setWhForm({ jid: g.jid, name: g.name, q: '', numberId: numberByJid[g.jid] ?? defaultNumber(g, 'warehouses') });
    if (!whList) fetch('/api/sa/wa-groups/warehouses', { headers: H() }).then(r => r.json()).then(d => { if (d.success) setWhList(d.warehouses); }).catch(() => setWhList([]));
  };
  const saveWhForm = async () => {
    if (!whForm?.warehouseId) { setFormError('اختر المذخر'); return; }
    setSaving(true); setFormError('');
    try {
      const res = await fetch('/api/sa/wa-groups/warehouse-link', { method: 'PUT', headers: H(), body: JSON.stringify({ jid: whForm.jid, groupName: whForm.name, warehouseId: whForm.warehouseId, ...(whForm.numberId && whForm.numberId !== numberByJid[whForm.jid] ? { numberId: whForm.numberId } : {}) }) });
      const d = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(d.error || 'تعذّر الحفظ');
      setWhForm(null); setWhList(null); loadLinks();
    } catch (e: any) { setFormError(e.message); } finally { setSaving(false); }
  };
  const setWhSwitch = async (g: Group, key: keyof WhSwitches, on: boolean) => {
    const prev = whSw[g.jid];
    setWhSw(m => ({ ...m, [g.jid]: { ...(m[g.jid] || { send: true, read: true }), [key]: on } }));
    const res = await fetch(`/api/sa/wa-groups/warehouse-link/${encodeURIComponent(g.jid)}`, { method: 'PATCH', headers: H(), body: JSON.stringify({ [key]: on }) });
    if (!res.ok) {
      setError((await res.json().catch(() => ({}))).error || 'تعذّر الحفظ');
      setWhSw(m => ({ ...m, [g.jid]: prev }));
    }
  };
  const unlinkWarehouse = async (g: Group, names: string[]) => {
    if (!window.confirm(`فصل كروب «${g.name}» عن المذخر «${names.join('، ')}»؟ لن تُرسل له الطلبيات في هذا الكروب بعد الآن.`)) return;
    const res = await fetch(`/api/sa/wa-groups/warehouse-link/${encodeURIComponent(g.jid)}`, { method: 'DELETE', headers: H() });
    if (!res.ok) setError((await res.json().catch(() => ({}))).error || 'تعذّر الفصل');
    setWhList(null); loadLinks();
  };

  const numberName = (id: number) => numbers?.find(n => n.id === id)?.label || `رقم ${id}`;
  /** الأرقام الصالحة لكروب: استعمالها يشمل نوعه، وعضوة فيه فعلاً. */
  const candidates = (jid: string, kind: Kind) => {
    const members = groups?.find(g => g.jid === jid)?.numbers || [];
    return (numbers || []).filter(n => serves(n.purpose, kind) && members.includes(n.id));
  };
  const defaultNumber = (g: Group, kind: Kind) =>
    [...candidates(g.jid, kind)].sort((a, b) => Number(a.purpose === 'both') - Number(b.purpose === 'both') || a.id - b.id)[0]?.id;
  const setGroupNumber = async (jid: string, numberId: number) => {
    setError('');
    const res = await fetch(`/api/sa/wa-groups/group-number/${encodeURIComponent(jid)}`, { method: 'PUT', headers: H(), body: JSON.stringify({ numberId }) });
    if (!res.ok) setError((await res.json().catch(() => ({}))).error || 'تعذّر تغيير الرقم');
    loadLinks(); load();
  };

  /** الرقم المسؤول عن الكروب: قائمة إن كان أمامه أكثر من رقم صالح، وإلا اسمه فقط. */
  const numberPicker = (g: Group, kind: Kind) => {
    const cur = numberByJid[g.jid];
    const opts = candidates(g.jid, kind);
    const curRow = numbers?.find(n => n.id === cur);
    if (!cur || (numbers || []).length < 2) return null;
    const warn = curRow && !curRow.connected ? 'الرقم غير متصل' : groups && !g.numbers.includes(cur) ? 'الرقم ليس عضواً في الكروب' : '';
    const others = opts.filter(n => n.id !== cur);
    return (
      <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap', fontSize: 12, color: UI.muted }}>
        <span>رقم الكروب:</span>
        {others.length > 0
          ? <select value={cur} onChange={e => setGroupNumber(g.jid, Number(e.target.value))}
              style={{ padding: '3px 8px', border: `1px solid ${UI.line}`, borderRadius: 7, fontSize: 12, fontFamily: 'inherit', color: UI.ink, background: '#fff' }}>
              <option value={cur}>{numberName(cur)}</option>
              {others.map(n => <option key={n.id} value={n.id}>{n.label}</option>)}
            </select>
          : <b style={{ color: UI.text }}>{numberName(cur)}</b>}
        {warn && <span style={tag('#b91c1c', '#fef2f2')}>{warn}</span>}
      </div>
    );
  };

  /** محافظة الكروب: طلبياته تُسجَّل لها ومندوبوها فقط يظهرون في المراجعة. */
  const provinceOptions = (jid: string) => {
    const auto = titleProvince[jid];
    return <>
      <option value="">{auto ? `من اسم الكروب (${auto.name})` : '-- اختر المحافظة --'}</option>
      {provinces.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
    </>;
  };
  const provincePicker = (l: ListenLink) => (
    <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
      <span style={{ fontSize: 11.5, color: UI.muted, minWidth: 64 }}>المحافظة</span>
      <select value={l.provinceId ?? ''} onChange={e => setProvince(l, e.target.value ? Number(e.target.value) : null)}
        title="طلبيات الكروب تُسجَّل لهذه المحافظة ويظهر مندوبوها فقط"
        style={{ padding: '4px 8px', border: `1px solid ${UI.line}`, borderRadius: 7, fontSize: 12, fontFamily: 'inherit', color: UI.ink, background: '#fff' }}>
        {provinceOptions(l.jid)}
      </select>
      {l.provinceId == null && !titleProvince[l.jid] && <span style={tag('#b45309', '#fffbeb')}>غير محددة</span>}
    </div>
  );

  /** اختيار الرقم داخل نافذة الربط. */
  const numberField = (jid: string, kind: Kind, value: number | undefined, onChange: (v: number) => void) => {
    const opts = candidates(jid, kind);
    if ((numbers || []).length < 2) return null;
    return (
      <div style={{ marginBottom: 14 }}>
        <label style={{ display: 'block', fontSize: 12.5, fontWeight: 600, color: UI.text, marginBottom: 5 }}>رقم الواتساب المسؤول عن الكروب</label>
        {opts.length === 0
          ? <div style={{ fontSize: 12, color: '#b91c1c' }}>لا يوجد رقم متصل مخصّص لهذا النوع وعضو في الكروب.</div>
          : <select value={value ?? ''} onChange={e => onChange(Number(e.target.value))}
              style={{ width: '100%', padding: '8px 12px', border: '1px solid #d8dee8', borderRadius: 8, fontSize: 13.5, boxSizing: 'border-box', color: UI.ink, fontFamily: 'inherit' }}>
              {value != null && !opts.some(n => n.id === value) && <option value={value}>{numberName(value)}</option>}
              {opts.map(n => <option key={n.id} value={n.id}>{n.label}</option>)}
            </select>}
      </div>
    );
  };

  // كروب مربوط رقمه مفصول أو خرج منه: يبقى ظاهراً كي يمكن نقله إلى رقم آخر
  const live = groups || [];
  const liveJids = new Set(live.map(g => g.jid));
  const missing: Group[] = groups || !onlineKey
    ? Object.keys(numberByJid).filter(j => !liveJids.has(j)).map(jid => ({ jid, name: links[jid]?.name || whByJid[jid]?.join('، ') || jid, size: 0, numbers: [] }))
    : [];
  const all = [...live, ...missing];
  const whGroups = all.filter(g => whByJid[g.jid]);
  const repGroups = all.filter(g => !whByJid[g.jid] && links[g.jid]);
  const untyped = all.filter(g => !whByJid[g.jid] && !links[g.jid]);
  const openRepForm = (g: Group, l?: ListenLink) => {
    setFormError('');
    setForm(l
      ? { jid: g.jid, name: g.name, userId: l.userId, orderTextMode: l.orderTextMode, isNew: false, senders: l.allowedSenders || [], known: l.knownSenders || {}, numberId: numberByJid[g.jid], provinceId: l.provinceId ?? null }
      : { jid: g.jid, name: g.name, orderTextMode: 'all', isNew: true, senders: [], known: {}, numberId: defaultNumber(g, 'reps'), provinceId: null });
  };

  const metaOf = (g: Group) => g.size ? `${g.size} عضو` : undefined;

  return (
    <div style={{ direction: 'rtl', maxWidth: 1100 }}>
      {serviceErr && <Notice tone="bad">{serviceErr}</Notice>}
      {error && <ErrBox msg={error} />}
      <WaNumbersPanel numbers={numbers} max={maxNumbers} H={H}
        onChanged={() => { load(); loadLinks(); if (onlineKey) loadGroups(); }} />

      {(onlineKey || Object.keys(numberByJid).length > 0) && (
        <>
          {groups && groups.length === 0 && <Empty text="الأرقام المتصلة ليست أعضاء في أي كروب" />}
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 380px), 1fr))', gap: 12, alignItems: 'start' }}>
            <Section title="كروبات المذاخر" count={whGroups.length} accent="#2563eb">
              {!groups && !!onlineKey && <Empty text="جاري التحميل…" />}
              {groups && !whGroups.length && <Empty text="لا يوجد" />}
              {whGroups.map(g => {
                const wh = whByJid[g.jid];
                const sw = whSw[g.jid] || { send: true, read: true };
                const stopped = !sw.send && !sw.read;
                return (
                  <Card key={g.jid} title={g.name} meta={metaOf(g)} dim={stopped} actions={<>
                    <button onClick={() => openWhForm(g)} style={ghost()}>تغيير</button>
                    <button onClick={() => unlinkWarehouse(g, wh)} style={ghost('#dc2626')}>فصل</button>
                  </>}>
                    <div style={{ fontSize: 12, color: UI.muted }}>
                      المذخر: <b style={{ color: UI.text }}>{wh.join('، ')}</b>
                      {stopped && <span style={{ ...tag('#b91c1c', '#fef2f2'), marginInlineStart: 6 }}>متوقف</span>}
                    </div>
                    {numberPicker(g, 'warehouses')}
                    <div style={{ display: 'flex', gap: 16, flexWrap: 'wrap' }}>
                      <Toggle on={sw.send} label="إرسال الطلبيات" title="مطفأ = لا تُرسل أي طلبية لهذا الكروب عبر البوت" onToggle={() => setWhSwitch(g, 'send', !sw.send)} />
                      <Toggle on={sw.read} label="تحليل الفواتير" title="مطفأ = لا يُقرأ أي شيء ينزل في الكروب" onToggle={() => setWhSwitch(g, 'read', !sw.read)} />
                    </div>
                  </Card>
                );
              })}
            </Section>

            <Section title="كروبات المندوبين" count={repGroups.length} accent="#16a34a">
              {!groups && !!onlineKey && <Empty text="جاري التحميل…" />}
              {groups && !repGroups.length && <Empty text="لا يوجد" />}
              {repGroups.map(g => {
                const l = links[g.jid];
                const retry = retryByJid[g.jid];
                const pending = pendingByJid[g.jid] || [];
                const limited = (l.allowedSenders?.length ?? 0) > 0;
                return (
                  <Card key={g.jid} title={g.name} meta={metaOf(g)} dim={!l.isActive} actions={<>
                    <button onClick={() => openRepForm(g, l)} style={ghost()}>تعديل</button>
                    <button onClick={() => toggleLink(l)} style={ghost(l.isActive ? '#b45309' : '#16a34a')}>{l.isActive ? 'إيقاف' : 'تفعيل'}</button>
                    <button onClick={() => removeLink(l)} style={ghost('#dc2626')}>إلغاء</button>
                  </>}>
                    <div style={{ fontSize: 12, color: UI.muted, display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>
                      <span>الحساب: <b style={{ color: UI.text }}>{userLabel(l.user)}</b></span>
                      {!l.isActive && <span style={tag('#b91c1c', '#fef2f2')}>موقوف</span>}
                      <span style={tag('#6d28d9', '#f5f3ff')}>{(ORDER_MODE_SHORT[l.orderTextMode] || '').replace('طلبيات: ', '')}</span>
                      {limited && <span style={tag(UI.text, UI.bg)}>{l.allowedSenders!.length} أشخاص فقط</span>}
                    </div>
                    {numberPicker(g, 'reps')}
                    {provincePicker(l)}
                    <div style={{ fontSize: 11.5, color: UI.muted }}>
                      {l.messageCount} رسالة · {l.orderCount} طلبية{l.attachedCount > 0 ? ` · ${l.attachedCount} مثبّتة` : ''}
                      {limited && l.skippedCount ? ` · ${l.skippedCount} متجاهلة` : ''} · آخر رسالة {ago(l.lastMessageAt)}
                    </div>
                    {(l.failedCount > 0 || retry || pending.length > 0) && (
                      <div style={{ display: 'flex', gap: 5, flexWrap: 'wrap' }}>
                        {pending.length > 0 && <span style={tag('#b45309', '#fffbeb')} title={pending.map(p => `${p.name} (${p.count})`).join('، ')}>بانتظار المراجعة {pending.reduce((n, p) => n + p.count, 0)}</span>}
                        {retry && <span style={tag('#b91c1c', '#fef2f2')} title={retry.lastError || ''}>{retry.queueFull ? 'الطابور ممتلئ' : 'تُعاد'} {retry.count}{retry.nextAt ? ` · ${untilLabel(retry.nextAt)}` : ''}</span>}
                        {l.failedCount > 0 && <span style={tag('#b91c1c', '#fef2f2')}>فشلت {l.failedCount}</span>}
                      </div>
                    )}
                    <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                      <span style={{ fontSize: 11.5, color: UI.muted, minWidth: 64 }}>تحليل النصوص</span>
                      <AiSeg value={l.aiMode} onChange={v => setAiMode(l, v)} />
                    </div>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                      <span style={{ fontSize: 11.5, color: UI.muted, minWidth: 64 }}>تحليل الصور</span>
                      <ImageSeg value={imageModeOf(l)} onChange={v => setImageMode(l, v)} />
                    </div>
                  </Card>
                );
              })}
            </Section>
          </div>

          {untyped.length > 0 && (
            <div style={{ marginTop: 12 }}>
              <Section title="كروبات غير مصنّفة" count={untyped.length} accent="#94a3b8">
                {untyped.map(g => (
                  <Card key={g.jid} title={g.name} meta={metaOf(g)} actions={<>
                    <button onClick={() => openWhForm(g)} style={ghost('#2563eb')}>كروب مذخر</button>
                    <button onClick={() => openRepForm(g)} style={ghost('#16a34a')}>كروب مندوبين</button>
                  </>} />
                ))}
              </Section>
            </div>
          )}
        </>
      )}

      {form && (
        <Modal onClose={() => setForm(null)} title={`كروب مندوبين · ${form.name}`}>
          <div style={{ marginBottom: 14 }}>
            <label style={{ display: 'block', fontSize: 12.5, fontWeight: 600, color: UI.text, marginBottom: 5 }}>الحساب الذي تُسجَّل عليه المبيعات *</label>
            <select value={form.userId ?? ''} onChange={e => setForm(f => f && ({ ...f, userId: e.target.value ? Number(e.target.value) : undefined }))}
              style={{ width: '100%', padding: '8px 12px', border: '1px solid #d8dee8', borderRadius: 8, fontSize: 13.5, boxSizing: 'border-box', outline: 'none', color: UI.ink }}>
              <option value="">-- اختر حساباً --</option>
              {users.map(u => <option key={u.id} value={u.id}>{userLabel(u)} ({u.role})</option>)}
            </select>
          </div>
          <div style={{ marginBottom: 14 }}>
            <label style={{ display: 'block', fontSize: 12.5, fontWeight: 600, color: UI.text, marginBottom: 5 }}>محافظة الكروب</label>
            <select value={form.provinceId ?? ''} onChange={e => setForm(f => f && ({ ...f, provinceId: e.target.value ? Number(e.target.value) : null }))}
              style={{ width: '100%', padding: '8px 12px', border: '1px solid #d8dee8', borderRadius: 8, fontSize: 13.5, boxSizing: 'border-box', color: UI.ink, fontFamily: 'inherit' }}>
              {provinceOptions(form.jid)}
            </select>
          </div>
          {numberField(form.jid, 'reps', form.numberId, v => setForm(f => f && ({ ...f, numberId: v })))}
          {dest && <DestinationBox d={dest} />}
          {destErr && <div style={{ fontSize: 12, color: '#b91c1c', marginBottom: 10 }}>{destErr}</div>}
          <OrderTextModeField value={form.orderTextMode} onChange={v => setForm(f => f && ({ ...f, orderTextMode: v }))} />
          <SendersField value={form.senders} known={form.known} onChange={v => setForm(f => f && ({ ...f, senders: v }))} />
          {formError && <ErrBox msg={formError} />}
          <div style={{ display: 'flex', gap: 10, justifyContent: 'flex-end', marginTop: 8 }}>
            <button onClick={() => setForm(null)} style={btnStyle('#6b7280', true)}>إلغاء</button>
            <button onClick={saveForm} disabled={saving} style={btnStyle('#0f172a', true)}>{saving ? '...' : 'حفظ'}</button>
          </div>
        </Modal>
      )}

      {whForm && (() => {
        const q = whForm.q.trim().toLowerCase();
        const list = (whList || []).filter(w => !q || `${w.name} ${w.province || ''} ${w.owner || ''}`.toLowerCase().includes(q));
        return (
          <Modal onClose={() => setWhForm(null)} title={`كروب مذخر · ${whForm.name}`}>
            {numberField(whForm.jid, 'warehouses', whForm.numberId, v => setWhForm(f => f && ({ ...f, numberId: v })))}
            <input value={whForm.q} onChange={e => setWhForm(f => f && ({ ...f, q: e.target.value }))} placeholder="بحث باسم المذخر أو المحافظة…" autoFocus
              style={{ width: '100%', padding: '8px 12px', border: '1px solid #d8dee8', borderRadius: 8, fontSize: 13.5, boxSizing: 'border-box', marginBottom: 8, fontFamily: 'inherit' }} />
            <div style={{ maxHeight: 320, overflowY: 'auto', border: `1px solid ${UI.line}`, borderRadius: 10 }}>
              {!whList && <div style={{ padding: 12, fontSize: 12.5, color: UI.faint }}>جاري التحميل…</div>}
              {whList && !list.length && <div style={{ padding: 12, fontSize: 12.5, color: UI.faint }}>لا يوجد مذخر بهذا الاسم</div>}
              {list.map(w => {
                const other = w.groupJid && w.groupJid !== whForm.jid;
                return (
                  <label key={w.id} style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '7px 12px', borderBottom: `1px solid ${UI.line}`, cursor: 'pointer', fontSize: 13, background: whForm.warehouseId === w.id ? '#eff6ff' : undefined }}>
                    <input type="radio" checked={whForm.warehouseId === w.id} onChange={() => setWhForm(f => f && ({ ...f, warehouseId: w.id }))} />
                    <span style={{ fontWeight: 600, color: UI.ink }}>{w.name}</span>
                    {w.province && <span style={{ fontSize: 11.5, color: UI.muted }}>{w.province}</span>}
                    <span style={{ fontSize: 11, color: UI.faint, marginInlineStart: 'auto' }}>
                      {other ? 'مربوط بكروب آخر' : w.groupJid === whForm.jid ? 'الحالي' : ''}{w.owner ? ` · ${w.owner}` : ''}
                    </span>
                  </label>
                );
              })}
            </div>
            {formError && <ErrBox msg={formError} />}
            <div style={{ display: 'flex', gap: 10, justifyContent: 'flex-end', marginTop: 12 }}>
              <button onClick={() => setWhForm(null)} style={btnStyle('#6b7280', true)}>إلغاء</button>
              <button onClick={saveWhForm} disabled={saving} style={btnStyle('#1d4ed8', true)}>{saving ? '...' : 'حفظ'}</button>
            </div>
          </Modal>
        );
      })()}
    </div>
  );
}
