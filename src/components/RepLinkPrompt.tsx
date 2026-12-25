/**
 * طلب «اربط المندوب» (2026-12-23، صار زراً صغيراً 2026-12-25): عند الضغط على مندوب غير مربوط
 * بدوفايد (تحليل الكولات) أو بميركاتو (تحليل المبيعات). يظهر لمدير الشركة وموظف المكتب فقط.
 * الحفظ على حساب المندوب (server/lib/externalRepIdentity.js) ويُعتمد للمكتب كله.
 */
import { useEffect, useState, type CSSProperties } from 'react';
import { useAuth } from '../context/AuthContext';
import ExternalNameInput from './ExternalNameInput';

const API = import.meta.env.VITE_API_URL || '';
type Source = 'dofied' | 'mercato';
interface Suggestion { name: string; score: number; linkedTo: { id: number; name: string } | null }
interface State {
  userId: number; repId: number | null; name: string;
  dofiedRepId: string | null; dofiedName: string | null; mercatoName: string | null;
  linked: { dofied: boolean; mercato: boolean };
  suggestions: { dofied: Suggestion[]; mercato: Suggestion[] };
  canEdit: boolean;
}
const ASK_ROLES = new Set(['company_manager', 'office_employee']);
const LABEL: Record<Source, string> = { dofied: 'دوفايد', mercato: 'ميركاتو' };

export default function RepLinkPrompt({ source, repId, userId, onLinked }: {
  source: Source; repId?: number | null; userId?: number | null; onLinked?: () => void;
}) {
  const { token, user } = useAuth();
  const allowed = ASK_ROLES.has(user?.role ?? '');
  const [st, setSt] = useState<State | null>(null);
  const [open, setOpen] = useState(false);
  const [num, setNum] = useState('');
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const q = userId ? `userId=${userId}` : repId ? `repId=${repId}` : '';

  useEffect(() => {
    setSt(null); setOpen(false); setMsg(null);
    if (!q || !token || !allowed) return;
    let alive = true;
    fetch(`${API}/api/scientific-reps/external-identity?${q}`, { headers: { Authorization: `Bearer ${token}` } })
      .then(r => r.json())
      .then(j => {
        if (!alive || !j?.success) return;
        const d: State = j.data;
        setSt(d);
        setNum(d.dofiedRepId ?? '');
        setName((source === 'dofied' ? d.dofiedName : d.mercatoName) ?? '');
      })
      .catch(() => { /* تنبيه مساعد — فشله لا يُظهر شيئاً */ });
    return () => { alive = false; };
  }, [q, token, source, allowed]);

  if (!st || !st.canEdit || st.linked[source]) return msg?.ok ? <Done text={msg.text} /> : null;

  const save = async () => {
    const body: Record<string, unknown> = { userId: st.userId };
    if (source === 'dofied') { body.dofiedRepId = num.trim(); body.dofiedName = name.trim(); }
    else body.mercatoName = name.trim();
    if (!num.trim() && !name.trim()) { setMsg({ ok: false, text: source === 'dofied' ? 'اكتب رقم المستخدم أو الاسم في دوفايد' : 'اكتب اسم المندوب في ميركاتو' }); return; }
    setBusy(true); setMsg(null);
    try {
      const r = await fetch(`${API}/api/scientific-reps/external-identity`, {
        method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` }, body: JSON.stringify(body),
      });
      const j = await r.json().catch(() => ({}));
      if (!r.ok || !j?.success) { setMsg({ ok: false, text: j?.error || 'تعذّر الحفظ' }); return; }
      const d = j.data;
      const pending = d.notInSource?.[source] && !(source === 'dofied' && d.dofiedRepId);
      setMsg({
        ok: true,
        text: pending
          ? `حُفظ الربط واعتُمد للمكتب. الاسم «${name.trim()}» لم يرد بعد في ملفات ${LABEL[source]}، فيُطبَّق تلقائياً عند وروده.`
          : `تم ربط ${st.name} بـ${LABEL[source]} واعتُمد للمكتب كله — يُطبَّق على الرفعات القادمة.${source === 'mercato' ? ' أعد فتح التقرير ليظهر مبيعه.' : ''}`,
      });
      setSt({ ...st, linked: { ...st.linked, [source]: true } });
      setTimeout(() => onLinked?.(), 5000); // تبقى رسالة النجاح ظاهرة قبل تحديث العلامات (التي تُخفي التنبيه)
    } catch { setMsg({ ok: false, text: 'تعذّر الاتصال بالخادم' }); }
    finally { setBusy(false); }
  };

  const sugg = (st.suggestions[source] ?? []).slice(0, 3);
  const inp: CSSProperties = { padding: '4px 8px', border: '1px solid #cbd5e1', borderRadius: 7, fontSize: 12, fontFamily: 'inherit', background: '#fff', minWidth: 0 };

  if (!open) return (
    <button type="button" onClick={() => setOpen(true)} title={`${st.name} غير مربوط بـ${LABEL[source]}`}
      style={{ marginTop: 6, border: '1px dashed #f59e0b', borderRadius: 999, padding: '2px 10px', background: 'transparent', color: '#b45309', fontWeight: 600, fontSize: 11.5, fontFamily: 'inherit', cursor: 'pointer' }}>
      🔗 ربط بـ{LABEL[source]}
    </button>
  );

  return (
    <div style={{ marginTop: 6, maxWidth: 440, border: '1px solid #e2e8f0', borderRadius: 10, padding: 8, background: '#fff', fontSize: 12, color: '#475569', display: 'grid', gap: 6 }}>
      <div style={{ display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap' }}>
        {source === 'dofied' && (
          <input style={{ ...inp, width: 90, direction: 'ltr' }} inputMode="numeric" placeholder="rep-id" title="رقم المستخدم من عمود rep-id في ملف دوفايد"
            value={num} onChange={e => setNum(e.target.value.replace(/[^\d٠-٩]/g, ''))} />
        )}
        <div style={{ flex: '1 1 150px', display: 'flex' }}>
          <ExternalNameInput source={source} token={token} style={{ ...inp, flex: 1 }} placeholder={`اسم ${st.name} في ${LABEL[source]}…`}
            value={name} onChange={setName} onEnter={() => { if (!busy) save(); }} />
        </div>
        <button type="button" disabled={busy} onClick={save}
          style={{ border: 'none', borderRadius: 7, padding: '5px 12px', background: '#4f46e5', color: '#fff', fontWeight: 700, fontSize: 12, fontFamily: 'inherit', cursor: busy ? 'wait' : 'pointer' }}>
          {busy ? '…' : 'ربط'}
        </button>
        <button type="button" onClick={() => setOpen(false)} aria-label="إغلاق"
          style={{ border: 'none', background: 'none', color: '#94a3b8', fontSize: 14, cursor: 'pointer', padding: '0 4px' }}>✕</button>
      </div>
      {sugg.length > 0 && (
        <div style={{ display: 'flex', gap: 5, flexWrap: 'wrap' }}>
          {sugg.map(s => (
            <button key={s.name} type="button" onClick={() => setName(s.name)}
              title={s.linkedTo ? `مربوط حالياً بـ${s.linkedTo.name} — اختياره ينقله لهذا المندوب` : 'غير مربوط بأحد'}
              style={{
                border: `1px solid ${name === s.name ? '#4f46e5' : '#e2e8f0'}`, borderRadius: 999, padding: '1px 9px', fontFamily: 'inherit',
                background: name === s.name ? '#eef2ff' : '#f8fafc', color: s.linkedTo ? '#b91c1c' : '#334155', fontSize: 11.5, cursor: 'pointer',
              }}>
              {s.name}{s.linkedTo ? ` · مربوط بـ${s.linkedTo.name}` : ''}
            </button>
          ))}
        </div>
      )}
      {msg && !msg.ok && <div style={{ color: '#b91c1c' }}>{msg.text}</div>}
    </div>
  );
}

function Done({ text }: { text: string }) {
  return <div style={{ marginTop: 6, fontSize: 12, color: '#166534' }}>✅ {text}</div>;
}
