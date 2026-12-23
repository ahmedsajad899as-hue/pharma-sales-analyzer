/**
 * تنبيه «اربط المندوب» (طلب 2026-12-23): عند اختيار مندوب غير مربوط بدوفايد (تحليل
 * الكولات) أو بميركاتو (تحليل المبيعات). موظف المكتب يكتب رقم/اسم دوفايد أو اسم
 * ميركاتو (وكذلك مدير الشركة والتيم ليدر لمندوبيهم) — أو يختار من اقتراحات أسماء المصدر الأقرب — فيُحفظ على حساب المندوب
 * (server/lib/externalRepIdentity.js) ويُعتمد للمكتب كله: الرفعات القادمة وعلامات D/M.
 * غير موظف المكتب يرى التنبيه فقط.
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
const LABEL: Record<Source, string> = { dofied: 'دوفايد', mercato: 'ميركاتو' };

export default function RepLinkPrompt({ source, repId, userId, onLinked }: {
  source: Source; repId?: number | null; userId?: number | null; onLinked?: () => void;
}) {
  const { token } = useAuth();
  const [st, setSt] = useState<State | null>(null);
  const [open, setOpen] = useState(false);
  const [num, setNum] = useState('');
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const q = userId ? `userId=${userId}` : repId ? `repId=${repId}` : '';

  useEffect(() => {
    setSt(null); setOpen(false); setMsg(null);
    if (!q || !token) return;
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
  }, [q, token, source]);

  if (!st || st.linked[source]) return msg?.ok ? <Done text={msg.text} /> : null;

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

  const sugg = st.suggestions[source] ?? [];
  const inp: CSSProperties = { padding: '6px 10px', border: '1px solid #fcd34d', borderRadius: 8, fontSize: 13, fontFamily: 'inherit', background: '#fff', minWidth: 0 };

  return (
    <div style={{ margin: '10px 0', background: '#fffbeb', border: '1px solid #fcd34d', borderRadius: 12, padding: '10px 14px', fontSize: 13, color: '#92400e' }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
        <span style={{ fontWeight: 700 }}>⚠️ {st.name} غير مربوط بـ{LABEL[source]}</span>
        <span style={{ fontSize: 12, opacity: .85 }}>
          {source === 'dofied' ? 'زياراته في ملفات دوفايد قد لا تُنسب له.' : 'مبيعاته في ملفات ميركاتو قد لا تُنسب له.'}
        </span>
        {st.canEdit && !open && (
          <button type="button" onClick={() => setOpen(true)}
            style={{ marginInlineStart: 'auto', border: 'none', borderRadius: 8, padding: '5px 12px', background: '#d97706', color: '#fff', fontWeight: 700, fontSize: 12.5, cursor: 'pointer' }}>
            🔗 قم بربط المندوب
          </button>
        )}
        {!st.canEdit && <span style={{ fontSize: 12, marginInlineStart: 'auto' }}>اطلب من موظف المكتب أو مديره ربطه.</span>}
      </div>

      {st.canEdit && open && (
        <div style={{ marginTop: 10, display: 'grid', gap: 8 }}>
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
            {source === 'dofied' && (
              <input style={{ ...inp, width: 150, direction: 'ltr', fontFamily: 'monospace' }} inputMode="numeric" placeholder="رقم المستخدم (rep-id)"
                value={num} onChange={e => setNum(e.target.value.replace(/[^\d٠-٩]/g, ''))} />
            )}
            <div style={{ flex: '1 1 200px', display: 'flex' }}>
              <ExternalNameInput source={source} token={token} style={{ ...inp, flex: 1 }} placeholder={`اكتب اسمه كما في ${LABEL[source]}…`}
                value={name} onChange={setName} onEnter={() => { if (!busy) save(); }} />
            </div>
            <button type="button" disabled={busy} onClick={save}
              style={{ border: 'none', borderRadius: 8, padding: '7px 14px', background: '#16a34a', color: '#fff', fontWeight: 700, fontSize: 13, cursor: busy ? 'wait' : 'pointer' }}>
              {busy ? '…' : 'اربط واعتمد'}
            </button>
            <button type="button" onClick={() => setOpen(false)}
              style={{ border: '1px solid #fcd34d', borderRadius: 8, padding: '6px 10px', background: 'transparent', color: '#92400e', fontSize: 12.5, cursor: 'pointer' }}>إلغاء</button>
          </div>
          {sugg.length > 0 && (
            <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>
              <span style={{ fontSize: 11.5, opacity: .8 }}>أسماء قريبة في {LABEL[source]}:</span>
              {sugg.map(s => (
                <button key={s.name} type="button" onClick={() => setName(s.name)}
                  title={s.linkedTo ? `مربوط حالياً بـ${s.linkedTo.name} — اختياره ينقله لهذا المندوب` : 'غير مربوط بأحد'}
                  style={{
                    border: `1px solid ${name === s.name ? '#16a34a' : s.linkedTo ? '#fca5a5' : '#fcd34d'}`, borderRadius: 14, padding: '2px 10px',
                    background: name === s.name ? '#dcfce7' : '#fff', color: s.linkedTo ? '#b91c1c' : '#92400e', fontSize: 12, cursor: 'pointer',
                  }}>
                  {s.name}{s.linkedTo ? ` · مربوط بـ${s.linkedTo.name}` : ''}
                </button>
              ))}
            </div>
          )}
          {source === 'dofied' && <div style={{ fontSize: 11.5, opacity: .8 }}>الرقم من عمود rep-id في ملف دوفايد — يربط زياراته مباشرة ولو اختلف الاسم.</div>}
        </div>
      )}
      {msg && !msg.ok && <div style={{ marginTop: 8, color: '#b91c1c', fontSize: 12.5 }}>{msg.text}</div>}
    </div>
  );
}

function Done({ text }: { text: string }) {
  return <div style={{ margin: '10px 0', background: '#f0fdf4', border: '1px solid #86efac', borderRadius: 12, padding: '8px 14px', fontSize: 12.5, color: '#166534' }}>✅ {text}</div>;
}
