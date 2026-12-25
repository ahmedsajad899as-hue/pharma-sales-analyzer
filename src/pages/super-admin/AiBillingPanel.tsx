import { useEffect, useState } from 'react';
import AiCostReport, { type CostReport } from '../../components/AiCostReport';
import { Spinner, ErrBox, UI } from './OfficesPage';
import { Section, Seg, Toggle, Notice, Empty, inputSm, ghost, solid, twoCols, TAG } from './saKit';

// «التسعير والاشتراك» — إعدادات صفحة «مصاريف الذكاء» ومعاينتها. السيرفر: server/lib/aiBilling.js
interface Settings {
  showAiCost: boolean;
  fixed: { name: string; usd: number | string }[];
  prices: Record<string, number | string>;
  subscription: { amount: number | string; currency: 'USD' | 'IQD'; note: string };
}
interface Payload { settings: Settings; groups: { key: string; label: string }[]; viewers: { id: number; name: string }[]; preview: CostReport }

const row = { display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' } as const;
const hint = { fontSize: 11.5, color: UI.muted, lineHeight: 1.7 } as const;
const num = { ...inputSm, width: 100, direction: 'ltr' } as const;

export default function AiBillingPanel({ token }: { token: string | null }) {
  const [data, setData] = useState<Payload | null>(null);
  const [s, setS] = useState<Settings | null>(null);
  const [month, setMonth] = useState('');
  const [busy, setBusy] = useState(false);
  const [saved, setSaved] = useState(false);
  const [err, setErr] = useState('');

  const call = async (init?: RequestInit) => {
    const r = await fetch(`/api/sa/ai-usage/billing?month=${month}`, { ...init, headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' } });
    const j = await r.json();
    if (!j.success) throw new Error(j.error || 'خطأ');
    return j.data as Payload;
  };
  useEffect(() => {
    let dead = false;
    // تغيير شهر المعاينة لا يمسح تعديلاً لم يُحفظ
    call().then(d => { if (!dead) { setData(d); setS(cur => cur ?? d.settings); } }).catch(e => { if (!dead) setErr(e.message); });
    return () => { dead = true; };
  }, [month]);

  const edit = (p: Partial<Settings>) => { setSaved(false); setS(cur => cur && { ...cur, ...p }); };
  const save = async () => {
    setBusy(true); setErr('');
    try { const d = await call({ method: 'PUT', body: JSON.stringify(s) }); setData(d); setS(d.settings); setSaved(true); }
    catch (e) { setErr((e as Error).message); } finally { setBusy(false); }
  };

  if (!data || !s) return err ? <ErrBox msg={err} /> : <Spinner />;
  const setFixed = (i: number, p: Partial<Settings['fixed'][number]>) => edit({ fixed: s.fixed.map((f, j) => (j === i ? { ...f, ...p } : f)) });

  return (
    <>
      {err && <ErrBox msg={err} />}
      {saved && <Notice>حُفظت، وتظهر الآن لمن فُعّلت لهم الصفحة.</Notice>}
      <div style={{ ...twoCols, marginBottom: 12 }}>
        <Section title="الاشتراك الشهري">
          <div style={row}>
            <input style={num} type="number" min="0" step="any" aria-label="مبلغ الاشتراك" value={s.subscription.amount || ''} placeholder="المبلغ"
              onChange={e => edit({ subscription: { ...s.subscription, amount: e.target.value } })} />
            <Seg value={s.subscription.currency} options={[['USD', 'دولار'], ['IQD', 'دينار']] as const}
              onChange={currency => edit({ subscription: { ...s.subscription, currency } })} />
          </div>
          <textarea style={{ ...inputSm, width: '100%', minHeight: 64 }} maxLength={500} value={s.subscription.note} placeholder="رسالة تظهر للمستخدمين (اختياري)"
            onChange={e => edit({ subscription: { ...s.subscription, note: e.target.value } })} />
        </Section>

        <Section title="مصاريف التشغيل الشهرية ($)" end={<button style={ghost()} onClick={() => edit({ fixed: [...s.fixed, { name: '', usd: '' }] })}>+ مصروف</button>}>
          <span style={hint}>ما تدفعه فعلاً كل شهر: السيرفر، واتساب، الصيانة والتطوير…</span>
          {!s.fixed.length && <Empty text="لا مصاريف مضافة" />}
          {s.fixed.map((f, i) => (
            <div key={i} style={{ ...row, flexWrap: 'nowrap' }}>
              <input style={{ ...inputSm, flex: 1, minWidth: 0 }} value={f.name} maxLength={80} placeholder="الاسم" onChange={e => setFixed(i, { name: e.target.value })} />
              <input style={num} type="number" min="0" step="any" value={f.usd || ''} placeholder="$" aria-label="المبلغ بالدولار" onChange={e => setFixed(i, { usd: e.target.value })} />
              <button style={ghost('#b91c1c')} aria-label="حذف المصروف" onClick={() => edit({ fixed: s.fixed.filter((_, j) => j !== i) })}>×</button>
            </div>
          ))}
        </Section>

        <Section title="تسعيرة العملية ($)">
          <span style={hint}>اختيارية. تظهر باسم «تسعيرة الخدمة» منفصلة عن الكلفة. الفارغ لا يُسعَّر، والعملية الفاشلة لا تُحسب.</span>
          {data.groups.map(g => (
            <label key={g.key} style={{ ...row, fontSize: 12.5, color: UI.ink }}>
              <span style={{ flex: '1 1 160px' }}>{g.label}</span>
              <input style={num} type="number" min="0" step="any" value={s.prices[g.key] || ''} placeholder="—" onChange={e => edit({ prices: { ...s.prices, [g.key]: e.target.value } })} />
            </label>
          ))}
        </Section>

        <Section title="من يرى الصفحة" count={data.viewers.length}>
          <span style={hint}>تُفعَّل لكل حساب من «المستخدمين» ← «المميزات» ← «مصاريف الذكاء».</span>
          <div style={row}>{data.viewers.map(v => <span key={v.id} style={TAG.info}>{v.name}</span>)}</div>
          <Toggle on={s.showAiCost} label="إظهار كلفة الذكاء الفعلية للمستخدمين" onToggle={() => edit({ showAiCost: !s.showAiCost })} />
        </Section>
      </div>
      <button style={{ ...solid(), marginBottom: 16, opacity: busy ? 0.6 : 1 }} disabled={busy} onClick={save}>{busy ? 'جارٍ الحفظ…' : 'حفظ'}</button>

      <Section title="كما تظهر للمستخدم (بعد آخر حفظ)"><AiCostReport data={data.preview} onMonth={setMonth} /></Section>
    </>
  );
}
