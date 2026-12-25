// ════════════════════════════════════════════════════════════════════════════
// DuplicateReviewModal — «الطلبيات المكررة»: كل طلبية مشتبه بتكرارها بجانب نظيرتها، بمصدر
// كل واحدة وتفاصيلها، وقرار واحد: مسح المكرر أو «ليست مكررة — إبقاء» (يُحفظ فلا تُعرض ثانية).
// الخادم: GET /api/files/:id/duplicates و POST /api/files/:id/duplicates/resolve
// (server/lib/duplicateReview.js). يُفتح من صفحة رفع الملفات ومن نافذة ملف اللكوديشن.
// ════════════════════════════════════════════════════════════════════════════

import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import { createPortal } from 'react-dom';

type Kind = 'transit' | 'mercato' | 'self';
export type DupPair = { saleId: number; kind: Kind; otherId: number; sig?: string; readOnly?: boolean };
type Line = { id: number; item: string; company: string; quantity: number; bonus: number; unitPrice: number; total: number };
type Order = { source: string; date: string; invoice: string; pharmacy: string; area: string; province: string; warehouse: string; rep: string; deletable: boolean; currency: string | null };
type CaseLine = { a: Line; b: Line; level: string; reasons: string[]; keep: DupPair };
type DupCase = { key: string; kind: Kind; level: 'duplicate' | 'possible'; reasons: string[]; a: Order; b: Order; lines: CaseLine[]; aRest: Line[]; bRest: Line[]; total: number };
type Kept = { saleId: number; kind: Kind; otherId: number; at: string; by: string; date: string; pharmacy: string; item: string; quantity: number; source: string };
type Data = { cases: DupCase[]; kept: Kept[]; month: string; months: { ym: string; label: string }[]; canEdit: boolean };

export type DupFile = { id: number; name: string; currency: string };

const KIND_LABEL: Record<Kind, string> = { transit: '🔁 مع الترانزيت', self: '📋 داخل ملف اللكوديشن', mercato: '🏬 مع ميركاتو' };
const fmt = (n: number) => Number(n || 0).toLocaleString('en-US', { maximumFractionDigits: 2 });

export async function fetchDuplicates(fileId: number, token: string | null, month = 'latest', fresh = false): Promise<Data> {
  const res = await fetch(`/api/files/${fileId}/duplicates?month=${encodeURIComponent(month)}${fresh ? '&fresh=1' : ''}`, { headers: { Authorization: `Bearer ${token}` } });
  const j = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(j.error || 'تعذّر جلب الطلبيات المكررة');
  return j.data;
}
export async function resolveDuplicates(fileId: number, token: string | null, action: 'delete' | 'keep' | 'undo', pairs: DupPair[]) {
  const res = await fetch(`/api/files/${fileId}/duplicates/resolve`, {
    method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ action, pairs }),
  });
  const j = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(j.error || 'تعذّر الحفظ');
  window.dispatchEvent(new CustomEvent('report-data-changed'));
  return j.data;
}

const BTN: CSSProperties = { borderRadius: 8, padding: '7px 14px', fontSize: 12.5, fontWeight: 700, cursor: 'pointer', whiteSpace: 'nowrap' };
const chip = (on: boolean): CSSProperties => ({ ...BTN, padding: '5px 11px', fontSize: 12, border: `1px solid ${on ? 'var(--c-accent)' : '#e2e8f0'}`, background: on ? 'var(--c-accent-light)' : '#fff', color: on ? 'var(--c-accent)' : '#334155' });

function OrderSide({ title, o, lines, rest, other, currency }: { title: string; o: Order; lines: Line[]; rest: Line[]; other: Line[]; currency: string }) {
  const field = (label: string, v: string) => (v ? <span><span style={{ color: '#94a3b8' }}>{label}: </span>{v}</span> : null);
  const cur = o.currency || currency;
  const cell: CSSProperties = { padding: '4px 5px', textAlign: 'center', borderTop: '1px solid #eef2f7' };
  // السعر لا يُقارن بين عملتين، والصفر يعني أنه غير مقروء.
  const mark = (a: number, b: number | undefined, on = true): CSSProperties =>
    (on && b != null && a > 0 && b > 0 && Math.abs(a - b) > Math.max(a, b) * 0.005 ? { background: '#fef08a', fontWeight: 800 } : {});
  return (
    <div style={{ flex: '1 1 340px', minWidth: 0, border: '1px solid #e2e8f0', borderRadius: 10, overflow: 'hidden' }}>
      <div style={{ background: '#f8fafc', padding: '7px 10px', display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
        <b style={{ fontSize: 12.5 }}>{title}</b>
        <span style={{ background: '#e0f2fe', color: '#0369a1', borderRadius: 6, padding: '1px 8px', fontSize: 11.5, fontWeight: 700 }}>{o.source}</span>
      </div>
      <div style={{ padding: '7px 10px', fontSize: 12, display: 'flex', flexWrap: 'wrap', gap: '3px 14px' }}>
        {field('التاريخ', o.date || 'غير معروف')}{field('الصيدلية', o.pharmacy)}{field('المنطقة', [o.area, o.province].filter(Boolean).join(' — '))}
        {field('المذخر', o.warehouse)}{field('المندوب', o.rep)}{field('الفاتورة', o.invoice)}
      </div>
      <div style={{ overflowX: 'auto' }}>
        <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 11.5 }}>
          <thead><tr style={{ background: '#f1f5f9' }}>{['الايتم', 'الكمية', 'بونص', 'السعر', `القيمة (${cur})`].map(h => <th key={h} style={{ padding: '4px 5px' }}>{h}</th>)}</tr></thead>
          <tbody>
            {lines.map((l, i) => (
              <tr key={`${l.id}-${i}`}>
                <td style={cell}>{l.item}</td>
                <td style={{ ...cell, ...mark(l.quantity, other[i]?.quantity) }}>{fmt(l.quantity)}</td>
                <td style={cell}>{l.bonus ? fmt(l.bonus) : '—'}</td>
                <td style={{ ...cell, ...mark(l.unitPrice, other[i]?.unitPrice, cur === currency) }}>{l.unitPrice ? fmt(l.unitPrice) : '—'}</td>
                <td style={{ ...cell, ...mark(l.total, other[i]?.total, cur === currency) }}>{l.total ? fmt(l.total) : '—'}</td>
              </tr>
            ))}
            {rest.map(l => (
              <tr key={`r${l.id}`} style={{ color: '#94a3b8' }} title="صنف غير مكرر في هذه الطلبية — لا يُمسح">
                <td style={cell}>{l.item} <span style={{ fontSize: 10.5 }}>(غير مكرر)</span></td>
                <td style={cell}>{fmt(l.quantity)}</td><td style={cell}>{l.bonus ? fmt(l.bonus) : '—'}</td>
                <td style={cell}>{l.unitPrice ? fmt(l.unitPrice) : '—'}</td><td style={cell}>{l.total ? fmt(l.total) : '—'}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

export default function DuplicateReviewModal({ files, token, initialFileId, initialMonth = 'latest', onClose, onChanged }: {
  files: DupFile[]; token: string | null; initialFileId?: number; initialMonth?: string;
  onClose: () => void;
  /** بعد كل قرار — لتحديث العدد أو النافذة الأم. */
  onChanged?: () => void;
}) {
  const [fileId, setFileId] = useState(initialFileId ?? files[0]?.id);
  const file = files.find(f => f.id === fileId) ?? files[0];
  const [month, setMonth] = useState(initialMonth);
  const [data, setData] = useState<Data | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState<string | null>(null);
  const [kind, setKind] = useState<Kind | 'all' | 'kept'>('all');
  const [doneMsg, setDoneMsg] = useState('');
  // كل قرار يزيد الرقم: جلب بدأ قبله يحمل القائمة القديمة فيُهمَل.
  const seq = useRef(0);
  const timer = useRef<ReturnType<typeof setTimeout>>();

  const load = useCallback(async (fresh: boolean, silent: boolean) => {
    const my = ++seq.current;
    if (!silent) { setLoading(true); setData(null); }
    setError('');
    try {
      const d = await fetchDuplicates(file.id, token, month, fresh);
      if (my === seq.current) setData(d);
    } catch (e: any) { if (my === seq.current) setError(e.message); }
    finally { if (my === seq.current) setLoading(false); }
  }, [file.id, token, month]);
  useEffect(() => { void load(true, false); return () => { seq.current++; clearTimeout(timer.current); }; }, [load]);

  const run = async (id: string, action: 'delete' | 'keep' | 'undo', pairs: DupPair[], msg: string) => {
    seq.current++; clearTimeout(timer.current);
    setBusy(id); setError(''); setDoneMsg('');
    try {
      await resolveDuplicates(file.id, token, action, pairs);
      const same = (p: DupPair, q: DupPair) => p.kind === q.kind && p.saleId === q.saleId && p.otherId === q.otherId;
      const gone = new Set(action === 'delete' ? pairs.map(p => p.saleId) : []);
      setData(d => d && ({
        ...d,
        cases: action === 'undo' ? d.cases : d.cases
          .map(c => ({ ...c, lines: c.lines.filter(l => !gone.has(l.a.id) && !gone.has(l.b.id) && !(action === 'keep' && pairs.some(p => same(p, l.keep)))) }))
          .filter(c => c.lines.length > 0),
        kept: action === 'undo' ? d.kept.filter(k => !pairs.some(p => same(p, k))) : d.kept.filter(k => !gone.has(k.saleId)),
      }));
      setDoneMsg(msg);
      onChanged?.();
    } catch (e: any) { setError(e.message); }
    finally {
      setBusy(null);
      timer.current = setTimeout(() => { void load(true, true); }, 1200);
    }
  };

  const removeSide = (c: DupCase, side: 'a' | 'b') => {
    const o = c[side];
    const other = side === 'a' ? c.b : c.a;
    const n = c.lines.length;
    if (!window.confirm(`مسح الطلبية المكررة نهائياً؟\n\nتُمسح: ${o.source} · ${o.pharmacy} · ${o.date || 'بلا تاريخ'} (${n} ${n === 1 ? 'صنف' : 'أصناف'})\nتبقى: ${other.source} · ${other.pharmacy} · ${other.date || 'بلا تاريخ'}`)) return;
    const pairs = c.lines.map(l => ({ kind: c.kind, saleId: l[side].id, otherId: l[side === 'a' ? 'b' : 'a'].id }));
    void run(c.key, 'delete', pairs, '✓ مُسحت الطلبية المكررة');
  };

  const counts = useMemo(() => {
    const m = { all: 0, transit: 0, self: 0, mercato: 0 };
    for (const c of data?.cases ?? []) { m.all++; m[c.kind]++; }
    return m;
  }, [data]);
  const shown = (data?.cases ?? []).filter(c => kind === 'all' || c.kind === kind);
  const canEdit = !!data?.canEdit;

  return createPortal(
    <div onClick={onClose} style={{ position: 'fixed', inset: 0, background: 'rgba(15,23,42,.5)', zIndex: 1100, display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 12 }}>
      <div onClick={e => e.stopPropagation()} dir="rtl" role="dialog" aria-label="الطلبيات المكررة" style={{ background: '#fff', borderRadius: 14, width: 'min(1080px, 100%)', maxHeight: '92vh', display: 'flex', flexDirection: 'column', padding: 16, boxShadow: '0 20px 50px rgba(0,0,0,.25)' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap', marginBottom: 10 }}>
          <h3 style={{ margin: 0, fontSize: 16, flex: '1 1 200px' }}>⚠️ الطلبيات المكررة والمشتبه بها {data && <span style={{ color: '#c2410c' }}>({counts.all})</span>}</h3>
          {files.length > 1 && (
            <select value={file.id} disabled={!!busy} onChange={e => { setFileId(Number(e.target.value)); setMonth('latest'); }} style={{ border: '1px solid #cbd5e1', borderRadius: 8, padding: '5px 8px', fontSize: 12, maxWidth: 240 }}>
              {files.map(f => <option key={f.id} value={f.id}>{f.name}</option>)}
            </select>
          )}
          <select value={month === 'latest' ? (data?.month ?? 'latest') : month} disabled={!!busy} onChange={e => setMonth(e.target.value)} style={{ border: '1px solid #cbd5e1', borderRadius: 8, padding: '5px 8px', fontSize: 12 }}>
            {!data && <option value={month}>…</option>}
            <option value="all">كل الأشهر</option>
            {(data?.months ?? []).map(m => <option key={m.ym} value={m.ym}>{m.label}</option>)}
          </select>
          <button onClick={onClose} aria-label="إغلاق" style={{ border: 'none', background: 'transparent', fontSize: 18, cursor: 'pointer' }}>✕</button>
        </div>
        {data && (
          <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginBottom: 10 }}>
            <button style={chip(kind === 'all')} onClick={() => setKind('all')}>الكل ({counts.all})</button>
            {(['transit', 'self', 'mercato'] as Kind[]).map(k => (
              <button key={k} style={chip(kind === k)} onClick={() => setKind(k)}>{KIND_LABEL[k]} ({counts[k]})</button>
            ))}
            <button style={chip(kind === 'kept')} onClick={() => setKind('kept')}>✓ تم إبقاؤها ({data.kept.length})</button>
          </div>
        )}
        {error && <div style={{ color: 'var(--c-danger)', background: 'var(--c-danger-bg)', borderRadius: 8, padding: '7px 10px', fontSize: 12.5, marginBottom: 8 }}>{error}</div>}
        {doneMsg && !error && <div style={{ color: 'var(--c-success)', background: 'var(--c-success-bg)', borderRadius: 8, padding: '7px 10px', fontSize: 12.5, marginBottom: 8 }}>{doneMsg}</div>}

        <div style={{ overflow: 'auto', flex: 1, minHeight: 0 }}>
          {loading ? <div style={{ color: '#64748b', fontSize: 13, padding: 20, textAlign: 'center' }}>جاري فحص الطلبيات…</div>
            : !data ? null
            : kind === 'kept' ? (
              data.kept.length === 0 ? <div style={{ color: '#94a3b8', fontSize: 13, padding: 24, textAlign: 'center' }}>لا توجد طلبيات أُكّد أنها غير مكررة في هذا الشهر.</div>
                : data.kept.map(k => {
                  const id = `k${k.saleId}-${k.kind}-${k.otherId}`;
                  return (
                    <div key={id} style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap', borderBottom: '1px solid #eef2f7', padding: '8px 4px', fontSize: 12.5 }}>
                      <span style={{ flex: '1 1 260px' }}>
                        <b>{k.pharmacy}</b> · {k.item} · الكمية {fmt(k.quantity)} · {k.date || 'بلا تاريخ'} · {k.source}
                        <span style={{ display: 'block', color: '#94a3b8', fontSize: 11.5 }}>{KIND_LABEL[k.kind]}{k.by ? ` — أبقاها ${k.by}` : ''}{k.at ? ` في ${k.at.slice(0, 10)}` : ''}</span>
                      </span>
                      {canEdit && <button disabled={!!busy} onClick={() => run(id, 'undo', [{ saleId: k.saleId, kind: k.kind, otherId: k.otherId }], '✓ أُلغي القرار — تعود للقائمة إن بقي الاشتباه')} style={{ ...BTN, padding: '4px 10px', border: '1px solid #cbd5e1', background: '#fff', color: '#334155' }}>↩ تراجع</button>}
                    </div>
                  );
                })
            )
            : shown.length === 0 ? <div style={{ color: 'var(--c-success)', fontSize: 14, fontWeight: 700, padding: 30, textAlign: 'center' }}>✓ لا توجد طلبيات مكررة أو مشتبه بها{kind === 'all' ? '' : ' من هذا النوع'}.</div>
            : shown.map(c => {
              const sure = c.level === 'duplicate';
              const working = busy === c.key;
              const red: CSSProperties = { ...BTN, border: '1px solid var(--c-danger-border)', background: 'var(--c-danger-bg)', color: 'var(--c-danger)', opacity: busy ? 0.6 : 1 };
              return (
                <div key={c.key} style={{ border: `1px solid ${sure ? '#fca5a5' : '#fdba74'}`, borderRadius: 12, padding: 10, marginBottom: 12, opacity: working ? 0.55 : 1 }}>
                  <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap', marginBottom: 8, fontSize: 12.5 }}>
                    <span style={{ background: sure ? '#fee2e2' : '#ffedd5', color: sure ? '#b91c1c' : '#c2410c', borderRadius: 6, padding: '2px 9px', fontWeight: 800 }}>{sure ? '⚠️ مكررة غالباً' : 'مشتبه بها'}</span>
                    <b>{KIND_LABEL[c.kind]}</b>
                    <span style={{ color: '#64748b' }}>{c.lines.length} {c.lines.length === 1 ? 'صنف مطابق' : 'أصناف مطابقة'} — {c.reasons.join('، ')}</span>
                  </div>
                  <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
                    <OrderSide title="الطلبية الأولى" o={c.a} lines={c.lines.map(l => l.a)} other={c.lines.map(l => l.b)} rest={c.aRest} currency={file.currency} />
                    <OrderSide title="الطلبية الثانية" o={c.b} lines={c.lines.map(l => l.b)} other={c.lines.map(l => l.a)} rest={c.bRest} currency={file.currency} />
                  </div>
                  {canEdit && (
                    <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginTop: 10 }}>
                      {c.a.deletable && <button disabled={!!busy} onClick={() => removeSide(c, 'a')} style={red}>🗑️ مسح {c.b.deletable ? 'الأولى' : 'المكررة'} ({c.a.source})</button>}
                      {c.b.deletable && <button disabled={!!busy} onClick={() => removeSide(c, 'b')} style={red}>🗑️ مسح الثانية ({c.b.source})</button>}
                      <button disabled={!!busy} onClick={() => run(c.key, 'keep', c.lines.map(l => l.keep), '✓ حُفظ القرار: ليست مكررة، ولن تظهر هنا مرة أخرى')}
                        style={{ ...BTN, border: '1px solid var(--c-success-border)', background: 'var(--c-success-bg)', color: 'var(--c-success)', opacity: busy ? 0.6 : 1 }}>✓ ليست مكررة — إبقاء الاثنتين</button>
                      {!c.b.deletable && <span style={{ color: '#94a3b8', fontSize: 11.5, alignSelf: 'center' }}>{c.kind === 'transit' ? 'صف الترانزيت جزء من ملف المكتب فلا يُمسح من هنا' : c.kind === 'mercato' ? 'صف ميركاتو جزء من ملفه فلا يُمسح من هنا' : ''}</span>}
                    </div>
                  )}
                </div>
              );
            })}
        </div>
      </div>
    </div>,
    document.body,
  );
}

/** سطر صغير في صفحة رفع الملفات: عدد الطلبيات المشتبه بها في آخر شهر + فتح النافذة. */
export function DuplicateReviewCard({ files, token, style }: { files: DupFile[]; token: string | null; style?: CSSProperties }) {
  const [info, setInfo] = useState<Record<number, { n: number; canEdit: boolean }>>({});
  const [open, setOpen] = useState(false);
  const [tick, setTick] = useState(0);
  const ids = files.map(f => f.id).join(',');
  useEffect(() => {
    let alive = true;
    (async () => {
      // واحداً بعد واحد: السيرفر بمعالج واحد، والرد يأتي من مخبأ ملف اللكوديشن.
      for (const id of ids.split(',').filter(Boolean).map(Number)) {
        try {
          const d = await fetchDuplicates(id, token, 'latest', tick > 0);
          if (!alive) return;
          setInfo(m => ({ ...m, [id]: { n: d.cases.length, canEdit: d.canEdit } }));
        } catch { /* لا عدد — يظهر عند الفتح التالي */ }
      }
    })();
    return () => { alive = false; };
  }, [ids, token, tick]);
  const editable = files.filter(f => info[f.id]?.canEdit);
  if (!editable.length) return null;
  const total = editable.reduce((s, f) => s + info[f.id].n, 0);
  const first = editable.find(f => info[f.id].n > 0) ?? editable[0];
  return (
    <>
      <div style={{ ...style, padding: '10px 16px', display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12, flexWrap: 'wrap', ...(total ? { background: '#fff7ed', borderColor: '#fdba74' } : {}) }}>
        <span style={{ fontSize: 12.5, fontWeight: 600, color: total ? '#9a3412' : '#64748b' }}>
          {total ? `⚠️ ${total} ${total === 1 ? 'طلبية مكررة أو مشتبه بها' : 'طلبيات مكررة أو مشتبه بها'} في آخر شهر — راجعها وقرّر المسح أو الإبقاء.` : '✓ لا توجد طلبيات مكررة أو مشتبه بها في آخر شهر.'}
        </span>
        <button onClick={() => setOpen(true)} style={{ ...BTN, border: 'none', background: total ? '#ea580c' : '#e2e8f0', color: total ? '#fff' : '#334155' }}>
          الطلبيات المكررة{total ? ` (${total})` : ''}
        </button>
      </div>
      {open && <DuplicateReviewModal files={editable} token={token} initialFileId={first.id} onClose={() => { setOpen(false); setTick(n => n + 1); }} />}
    </>
  );
}
