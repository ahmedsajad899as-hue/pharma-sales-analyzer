// ════════════════════════════════════════════════════════════════════════════
// MarketerLineEditor — تعديل خانات «لكوديشن المسوق» داخل الجدول (طلب 2026-12-20).
// زر «تعديل» ← الضغط على الخانة ← كتابة القيمة ← Enter. الاسم (صيدلية/منطقة/مذخر/ايتم/شركة)
// يُسأل عن نطاقه: تعميمه على كل السطور التي تحمله واعتماده للرفعات القادمة، أو الطلبية، أو السطر.
// الأرقام تُحفظ للسطر مباشرة. الخادم: /api/sales/marketer-lines (lib/marketerLineEdit.js).
// ════════════════════════════════════════════════════════════════════════════
import type React from 'react';
import { useEffect, useMemo, useRef, useState } from 'react';
import type { LiquidationLine } from './RepLiquidationLines';

export type EditField = 'date' | 'invoice' | 'pharmacy' | 'area' | 'province' | 'warehouse' | 'item' | 'company' | 'quantity' | 'bonus' | 'price' | 'total';
type Scope = 'all' | 'pharmacy' | 'order' | 'row';
interface Rule { id: number; kind: string; province: string; fromName: string; toName: string }
interface Options {
  items: string[]; companies: string[]; warehouses: string[]; provinces: string[];
  pharmacies: { name: string; province: string }[]; areas: { name: string; province: string }[]; rules: Rule[];
}
interface Pending { saleId: number; field: EditField; from: string; to: string; counts: Partial<Record<Scope, number>> | null }

const NUMERIC = new Set<EditField>(['quantity', 'bonus', 'price', 'total']);
const NAMES = new Set<EditField>(['pharmacy', 'area', 'warehouse', 'item', 'company']);
const LABEL: Record<string, string> = {
  date: 'التاريخ', invoice: 'رقم الفاتورة', pharmacy: 'الصيدلية', area: 'المنطقة', province: 'المحافظة', warehouse: 'المذخر',
  item: 'الايتم', company: 'الشركة', quantity: 'الكمية', bonus: 'البونص', price: 'السعر', total: 'القيمة', pharmacy_area: 'منطقة صيدلية',
};
const nf = (n: number) => n.toLocaleString('en-US');
const btn: React.CSSProperties = { border: '1px solid #cbd5e1', background: '#fff', color: '#0f172a', borderRadius: 999, padding: '6px 12px', fontSize: 12.5, fontWeight: 800, cursor: 'pointer', whiteSpace: 'nowrap' };
const primary: React.CSSProperties = { ...btn, background: '#0f766e', borderColor: '#0f766e', color: '#fff', whiteSpace: 'normal' };

export function useMarketerLineEdit({ token, province, currencyLabel, fmtVal, onEdited }: {
  token: string | null; province: string; currencyLabel: string; fmtVal: (n: number) => string;
  onEdited: (ids: number[], patch: Partial<LiquidationLine>) => void;
}) {
  const [on, setOn] = useState(false);
  const [opts, setOpts] = useState<Options | null>(null);
  const [active, setActive] = useState<{ saleId: number; field: EditField; value: string; initial: string } | null>(null);
  const [pending, setPending] = useState<Pending | null>(null);
  const [saving, setSaving] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [rulesOpen, setRulesOpen] = useState(false);
  const done = useRef(false); // Enter ثم blur: تثبيت واحد

  const api = async (path: string, init?: RequestInit) => {
    const res = await fetch(`/api/sales/marketer-lines${path}`, { ...init, headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' } });
    const j = await res.json().catch(() => ({}));
    if (!res.ok || j.success === false) throw new Error(j.error || j.message || 'تعذّر الاتصال بالخادم');
    return j.data;
  };
  const fail = (e: any) => setMsg({ ok: false, text: e?.message || 'تعذّر الاتصال بالخادم' });
  const loadOpts = () => { api('/options').then(setOpts).catch(fail); };
  useEffect(() => {
    if (on && !opts) loadOpts();
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [on]);

  const activeField = active?.field;
  const list = useMemo<string[]>(() => {
    if (!opts || !activeField) return [];
    const local = (a: { name: string; province: string }[]) => [...new Set(a.filter(x => x.province === province).map(x => x.name))].sort((x, y) => x.localeCompare(y, 'ar'));
    switch (activeField) {
      case 'item': return opts.items;
      case 'company': return opts.companies;
      case 'warehouse': return opts.warehouses;
      case 'province': return opts.provinces;
      case 'pharmacy': return local(opts.pharmacies);
      case 'area': return local(opts.areas);
      default: return [];
    }
  }, [opts, activeField, province]);

  const save = async (saleId: number, field: EditField, value: string, scope: Scope) => {
    setSaving(true); setMsg(null);
    try {
      const d = await api(`/${saleId}`, { method: 'PATCH', body: JSON.stringify({ field, value, scope, currency: currencyLabel === '$' ? 'USD' : 'IQD' }) });
      onEdited(d.ids, d.patch);
      setPending(null);
      const shown = NUMERIC.has(field) ? value : (d.patch[field] ?? value);
      setMsg({ ok: true, text: `✅ حُفظ ${LABEL[field]} «${shown || 'فارغ'}» — ${nf(d.ids.length)} سطر${d.remembered ? '، واعتُمد للملفات القادمة' : ''}` });
      if (d.remembered) loadOpts();
    } catch (e) { fail(e); }
    finally { setSaving(false); }
  };

  const commit = () => {
    if (!active || done.current) return;
    done.current = true;
    const { saleId, field, initial } = active;
    const value = active.value.trim();
    setActive(null);
    if (value === initial.trim()) return;
    if (NUMERIC.has(field)) { void save(saleId, field, value || '0', 'row'); return; }
    setMsg(null);
    setPending({ saleId, field, from: initial, to: value, counts: null });
    api(`/${saleId}/scopes?field=${field}`)
      .then(counts => setPending(p => (p && p.saleId === saleId && p.field === field ? { ...p, counts } : p)))
      .catch(e => { setPending(null); fail(e); });
  };

  const initialOf = (r: LiquidationLine, f: EditField): string => {
    if (f === 'price') return r.quantity ? fmtVal(r.usd / r.quantity).replace(/,/g, '') : '';
    if (f === 'total') return fmtVal(r.usd).replace(/,/g, '');
    return String(r[f] || '');
  };

  const cell = (r: LiquidationLine, f: EditField, shown: React.ReactNode): React.ReactNode => {
    if (!on || !r.editable || r.saleId == null) return shown;
    if (active && active.saleId === r.saleId && active.field === f) {
      return (
        <input autoFocus value={active.value} type={f === 'date' ? 'date' : 'text'} inputMode={NUMERIC.has(f) ? 'decimal' : undefined}
          list={list.length ? 'marketer-line-options' : undefined} dir={NUMERIC.has(f) || f === 'item' || f === 'invoice' ? 'ltr' : 'rtl'}
          aria-label={LABEL[f]}
          onChange={e => setActive({ ...active, value: e.target.value })}
          onFocus={e => { if (f !== 'date') e.target.select(); }}
          onBlur={commit}
          onKeyDown={e => {
            if (e.key === 'Enter') { e.preventDefault(); commit(); }
            if (e.key === 'Escape') { e.stopPropagation(); done.current = true; setActive(null); }
          }}
          style={{ width: '100%', minWidth: NUMERIC.has(f) ? 70 : f === 'item' || f === 'pharmacy' ? 190 : 120, boxSizing: 'border-box', border: '2px solid #0f766e', borderRadius: 6, padding: '4px 6px', font: 'inherit', background: '#fff' }} />
      );
    }
    const waiting = pending?.saleId === r.saleId && pending.field === f;
    const open = () => {
      if (saving || pending) return;
      done.current = false;
      const v = initialOf(r, f);
      setActive({ saleId: r.saleId!, field: f, value: v, initial: v });
    };
    return (
      <span role="button" tabIndex={0} title={`تعديل ${LABEL[f]}`} onClick={open}
        onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); open(); } }}
        style={{ cursor: 'text', display: 'inline-block', minWidth: 24, borderBottom: '1px dashed #0f766e', background: waiting ? '#fef08a' : undefined }}>
        {waiting ? pending.to || '—' : shown}
      </span>
    );
  };

  const toggle = (
    <button type="button" aria-pressed={on} disabled={saving}
      onClick={() => { setOn(v => !v); setActive(null); setPending(null); setMsg(null); setRulesOpen(false); }}
      style={on ? primary : { ...btn, borderColor: '#0f766e', color: '#0f766e' }}>
      {on ? '✔ إنهاء التعديل' : '✏️ تعديل'}
    </button>
  );

  const c = pending?.counts;
  const scopeText: Record<Scope, string> = {
    all: `عمّم على كل «${pending?.from}» واعتمده (${nf(c?.all ?? 0)} سطر)`,
    pharmacy: `كل سطور هذه الصيدلية واعتمده (${nf(c?.pharmacy ?? 0)} سطر)`,
    order: `هذه الطلبية فقط (${nf(c?.order ?? 0)} سطر)`,
    row: 'هذا السطر فقط',
  };
  // اسم فارغ لا يُعمَّم
  const scopes = (['pharmacy', 'all', 'order', 'row'] as Scope[]).filter(s => c?.[s] && (pending?.to || s === 'order' || s === 'row'));

  const bar = on ? (
    <div style={{ padding: '8px 16px', background: pending ? '#fefce8' : '#f0fdfa', borderBottom: '1px solid #e2e8f0', fontSize: 12.5, color: '#334155' }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
        {pending && (
          <>
            <b>{LABEL[pending.field]}: «<bdi>{pending.from || 'فارغ'}</bdi>» ← «<bdi>{pending.to || 'فارغ'}</bdi>»</b>
            {!c && <span>جاري حساب السطور…</span>}
            {scopes.map((s, i) => (
              <button key={s} type="button" disabled={saving} onClick={() => save(pending.saleId, pending.field, pending.to, s)} style={i === 0 ? primary : btn}>{scopeText[s]}</button>
            ))}
            <button type="button" disabled={saving} onClick={() => { setPending(null); setMsg(null); }} style={{ ...btn, color: '#be123c' }}>إلغاء</button>
          </>
        )}
        {!pending && !msg && !saving && <span>اضغط أي خانة لتعديلها ثم Enter. سطور «ملف المسوقين» فقط قابلة للتعديل.</span>}
        {saving && <span>جاري الحفظ…</span>}
        {msg && <span role="status" style={{ fontWeight: 800, color: msg.ok ? '#15803d' : '#be123c' }}>{msg.text}</span>}
        <span style={{ flex: 1 }} />
        {!!opts?.rules.length && <button type="button" onClick={() => setRulesOpen(v => !v)} style={btn}>الأسماء المعتمدة ({nf(opts.rules.length)})</button>}
      </div>
      {pending && NAMES.has(pending.field) && (
        <div style={{ marginTop: 4, color: '#64748b' }}>
          التعميم يشمل كل المسوقين وكل الأشهر{pending.field === 'pharmacy' || pending.field === 'area' ? ` في ${province}` : ''}، ويُطبَّق على كل ملف مسوقين يُرفع لاحقاً.
        </div>
      )}
      {rulesOpen && opts && (
        <div style={{ marginTop: 8, maxHeight: 180, overflow: 'auto', background: '#fff', border: '1px solid #e2e8f0', borderRadius: 8 }}>
          {opts.rules.map(r => (
            <div key={r.id} style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '5px 10px', borderBottom: '1px solid #f1f5f9' }}>
              <span style={{ color: '#64748b', minWidth: 80 }}>{LABEL[r.kind] ?? r.kind}</span>
              <span style={{ flex: 1 }}><bdi>{r.fromName}</bdi> ← <b><bdi>{r.toName}</bdi></b>{r.province ? ` (${r.province})` : ''}</span>
              <button type="button" title="لا يُطبَّق على الملفات القادمة — السطور المحفوظة تبقى كما هي"
                onClick={() => { api(`/rules/${r.id}`, { method: 'DELETE' }).then(() => setOpts(o => (o ? { ...o, rules: o.rules.filter(x => x.id !== r.id) } : o))).catch(fail); }}
                style={{ ...btn, padding: '2px 10px', color: '#be123c' }}>إلغاء الاعتماد</button>
            </div>
          ))}
        </div>
      )}
      <datalist id="marketer-line-options">{list.map(n => <option key={n} value={n} />)}</datalist>
    </div>
  ) : null;

  return { toggle, bar, cell };
}
