// ════════════════════════════════════════════════════════════════════════════
// DuplicateReviewModal — «الطلبيات المكررة»: كل طلبية مشتبه بتكرارها بجانب نظيرتها، بمصدر
// كل واحدة وتفاصيلها، وقرار واحد: مسح المكرر أو «ليست مكررة — إبقاء» (يُحفظ فلا تُعرض ثانية).
// الخادم: GET /api/files/:id/duplicates و POST /api/files/:id/duplicates/resolve
// (server/lib/duplicateReview.js). يُفتح من صفحة رفع الملفات ومن نافذة ملف اللكوديشن.
// ════════════════════════════════════════════════════════════════════════════

import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import { createPortal } from 'react-dom';
import { useIsMobile } from '../hooks/useIsMobile';

type Kind = 'transit' | 'mercato' | 'self';
export type DupPair = { saleId: number; kind: Kind; otherId: number; sig?: string; readOnly?: boolean };
type RepKind = 'sci' | 'marketer' | 'commercial' | 'leader' | 'marketer_leader' | 'none';
type Line = { id: number; item: string; company: string; quantity: number; bonus: number; unitPrice: number; total: number };
type Order = { source: string; date: string; invoice: string; pharmacy: string; area: string; province: string; warehouse: string; rep: string; reps?: { name: string; kind: RepKind | null }[]; deletable: boolean; currency: string | null; noRepReason?: string };
type CaseLine = { a: Line; b: Line; level: string; reasons: string[]; keep: DupPair };
type DupCase = { key: string; kind: Kind; level: 'duplicate' | 'possible'; reasons: string[]; a: Order; b: Order; lines: CaseLine[]; aRest: Line[]; bRest: Line[]; total: number };
type Kept = { saleId: number; kind: Kind; otherId: number; at: string; by: string; shared?: boolean; date: string; pharmacy: string; item: string; quantity: number; source: string };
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
/** keep = طلبيتان مختلفتان؛ shared = طلبية واحدة تُحسب لكلا المندوبين وتخرج من الستوك مرة واحدة. */
export type DupAction = 'delete' | 'keep' | 'shared' | 'undo';
export async function resolveDuplicates(fileId: number, token: string | null, action: DupAction, pairs: DupPair[]) {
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

const REP_BADGE: Record<RepKind, [string, string, string]> = {
  sci: ['علمي', '#dbeafe', '#1d4ed8'], commercial: ['تجاري', '#fef3c7', '#92400e'], marketer: ['مسوق', '#f3e8ff', '#7e22ce'],
  leader: ['تيم ليدر علمي', '#dbeafe', '#1d4ed8'], marketer_leader: ['تيم ليدر مسوقين', '#f3e8ff', '#7e22ce'], none: ['', '', ''],
};
const MUTED: CSSProperties = { color: '#94a3b8' };

function RepNames({ o }: { o: Order }) {
  if (o.noRepReason && o.reps?.every(r => r.kind === 'none')) {
    return <><b>بلا مندوب</b><span style={{ display: 'block', fontSize: 11.5, color: '#92400e', marginTop: 3, lineHeight: 1.6 }}>السبب: {o.noRepReason}</span></>;
  }
  const reps = o.reps ?? (o.rep ? [{ name: o.rep, kind: null }] : []);
  if (!reps.length) return <span style={MUTED}>غير مذكور</span>;
  return (
    <span style={{ display: 'inline-flex', flexWrap: 'wrap', gap: '4px 10px', justifyContent: 'center' }}>
      {reps.map(r => {
        const [label, bg, color] = r.kind ? REP_BADGE[r.kind] : ['نوعه غير معروف', '#f1f5f9', '#64748b'];
        return <span key={r.name}><b>{r.name}</b>{' '}{label && <span style={{ background: bg, color, borderRadius: 6, padding: '1px 7px', fontSize: 11, fontWeight: 700, display: 'inline-block', whiteSpace: 'nowrap' }}>{label}</span>}</span>;
      })}
    </span>
  );
}

/** للمقارنة فقط: «صيدلية ركن العاصمة» = «ركن العاصمة». */
const norm = (v: string) => v.replace(/[أإآ]/g, 'ا').replace(/ة/g, 'ه').replace(/ى/g, 'ي').replace(/^\s*(صيدليه|مذخر)\s+/, '').replace(/\s+/g, ' ').trim();
const place = (o: Order) => {
  const area = o.area.replace(/\s*\(المحافظة\)\s*$/, '');
  return o.province && norm(area) !== norm(o.province) ? [area, o.province].filter(Boolean).join(' — ') : area || o.province;
};
/** «احسبها للمندوبين» معناها مندوبان مختلفان معروفان — المندوب نفسه لا تُحسب له الطلبية مرتين. */
export const canShare = (repA?: string, repB?: string) => {
  const a = norm(repA || ''), b = norm(repB || '');
  return !!a && !!b && a !== b && a !== 'بلا مندوب' && b !== 'بلا مندوب';
};
const near = (a: number, b: number) => Math.abs(a - b) <= Math.max(a, b) * 0.005;

/** الطلبيتان في جدول واحد: المتشابه يُكتب مرة واحدة بالوسط، والمختلف يُظلَّل. */
function CompareTable({ c, currency, canEdit, busy, onDelete }: { c: DupCase; currency: string; canEdit: boolean; busy: boolean; onDelete: (side: 'a' | 'b') => void }) {
  const line = '1px solid #eef2f7';
  const label: CSSProperties = { padding: '9px 8px', borderTop: line, color: '#64748b', fontSize: 12, textAlign: 'right', fontWeight: 600, overflowWrap: 'anywhere' };
  const cell: CSSProperties = { padding: '9px 8px', borderTop: line, borderInlineStart: line, textAlign: 'center', overflowWrap: 'anywhere' };
  const diff: CSSProperties = { ...cell, background: '#fffbeb' };
  const row = (name: string, a: string, b: string) => {
    if (!a && !b) return null;
    if (a && b && norm(a) === norm(b)) {
      return <tr key={name}><th scope="row" style={label}>{name}</th><td colSpan={2} style={cell}>{a.length >= b.length ? a : b}</td></tr>;
    }
    const st = a && b ? diff : cell;
    return <tr key={name}><th scope="row" style={label}>{name}</th>{[a, b].map((v, i) => <td key={i} style={st}>{v || <span style={MUTED}>غير مذكور</span>}</td>)}</tr>;
  };
  const curOf = (o: Order) => o.currency || currency;
  const lineCell = (l: Line, o: Order, other?: Line, otherO?: Order) => {
    // السعر لا يُقارن بين عملتين، والصفر يعني أنه غير مقروء.
    const priceDiff = !!other && !!otherO && curOf(o) === curOf(otherO) && l.unitPrice > 0 && other.unitPrice > 0 && !near(l.unitPrice, other.unitPrice);
    const qtyDiff = !!other && !near(l.quantity, other.quantity);
    return (
      <>
        <b style={qtyDiff ? { background: '#fde68a', borderRadius: 4, padding: '0 5px' } : undefined}>{fmt(l.quantity)}</b>{l.bonus > 0 && <span> + {fmt(l.bonus)} بونص</span>}
        {l.unitPrice > 0 && (
          <span style={{ display: 'block', fontSize: 11.5, color: '#64748b', marginTop: 2 }}>
            السعر <span style={priceDiff ? { background: '#fde68a', borderRadius: 4, padding: '0 4px', color: '#1a2332' } : undefined}>{fmt(l.unitPrice)}</span>
            {l.total > 0 && <> · المجموع {fmt(l.total)} {curOf(o)}</>}
          </span>
        )}
      </>
    );
  };
  const section = (text: string, bg: string, color: string) => <tr><td colSpan={3} style={{ padding: '7px 8px', borderTop: line, background: bg, color, fontWeight: 700, fontSize: 12 }}>{text}</td></tr>;
  const repsSame = !!c.a.rep && norm(c.a.rep) === norm(c.b.rep);
  const rest = [...c.aRest.map(l => ({ l, side: 'a' as const })), ...c.bRest.map(l => ({ l, side: 'b' as const }))];
  const n = c.lines.length;
  const del = (side: 'a' | 'b') => c[side].deletable
    ? <button disabled={busy} onClick={() => onDelete(side)} style={{ ...BTN, whiteSpace: 'normal', width: '100%', maxWidth: 260, border: '1px solid var(--c-danger-border)', background: 'var(--c-danger-bg)', color: 'var(--c-danger)', opacity: busy ? 0.6 : 1 }}>🗑️ {(side === 'a' ? c.aRest : c.bRest).length ? `امسح المكرر فقط من هذه (${n} ${n === 1 ? 'ايتم' : 'ايتمات'})` : 'امسح هذه'}</button>
    : <span style={{ ...MUTED, fontSize: 11.5 }}>{c.kind === 'transit' ? 'من ملف المكتب، لا تُمسح من هنا' : c.kind === 'mercato' ? 'من ملف ميركاتو، لا تُمسح من هنا' : 'من ملف آخر، لا تُمسح من هنا'}</span>;
  return (
    <table style={{ width: '100%', borderCollapse: 'collapse', tableLayout: 'fixed', fontSize: 13 }}>
      <colgroup><col style={{ width: '22%' }} /><col style={{ width: '39%' }} /><col style={{ width: '39%' }} /></colgroup>
      <thead>
        <tr style={{ background: '#f8fafc' }}>
          <td style={{ borderTop: line }} />
          {([['الطلبية الأولى', c.a], ['الطلبية الثانية', c.b]] as [string, Order][]).map(([t, o]) => (
            <th key={t} scope="col" style={{ ...cell, fontWeight: 800 }}>{t}<span style={{ display: 'block', fontWeight: 600, fontSize: 11.5, color: '#0369a1', marginTop: 2 }}>المصدر: {o.source}</span></th>
          ))}
        </tr>
      </thead>
      <tbody>
        <tr>
          <th scope="row" style={label}>المندوب</th>
          {repsSame ? <td colSpan={2} style={cell}><RepNames o={c.a} /></td>
            : [c.a, c.b].map((o, i) => <td key={i} style={c.a.rep && c.b.rep ? diff : cell}><RepNames o={o} /></td>)}
        </tr>
        {row('التاريخ', c.a.date, c.b.date)}
        {row('الصيدلية', c.a.pharmacy, c.b.pharmacy)}
        {row('المنطقة', place(c.a), place(c.b))}
        {row('المذخر', c.a.warehouse, c.b.warehouse)}
        {row('رقم الفاتورة', c.a.invoice, c.b.invoice)}
        {section(n === 1 ? 'الايتم المكرر' : `الايتمات المكررة (${n})`, '#fef2f2', '#b91c1c')}
        {c.lines.map((l, i) => (
          <tr key={`${l.a.id}-${l.b.id}-${i}`}>
            <th scope="row" style={{ ...label, color: '#1a2332' }}>{l.a.item}{norm(l.a.item) !== norm(l.b.item) && <span style={{ ...MUTED, display: 'block', fontSize: 11 }}>الثانية: {l.b.item}</span>}</th>
            <td style={cell}>{lineCell(l.a, c.a, l.b, c.b)}</td>
            <td style={cell}>{lineCell(l.b, c.b, l.a, c.a)}</td>
          </tr>
        ))}
        {rest.length > 0 && section(`ايتمات أخرى في نفس الطلبية (${rest.length}) — تبقى ولا يمسحها هذا القرار`, '#f0fdf4', '#15803d')}
        {rest.map(({ l, side }) => (
          <tr key={`r${side}${l.id}`} style={{ color: '#64748b' }}>
            <th scope="row" style={label}>{l.item}</th>
            {(['a', 'b'] as const).map(k => <td key={k} style={cell}>{k === side ? lineCell(l, c[k]) : <span style={MUTED}>—</span>}</td>)}
          </tr>
        ))}
        {canEdit && <tr><td style={{ borderTop: line }} /><td style={cell}>{del('a')}</td><td style={cell}>{del('b')}</td></tr>}
      </tbody>
    </table>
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
  const mobile = useIsMobile();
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

  const run = async (id: string, action: DupAction, pairs: DupPair[], msg: string) => {
    seq.current++; clearTimeout(timer.current);
    setBusy(id); setError(''); setDoneMsg('');
    try {
      await resolveDuplicates(file.id, token, action, pairs);
      const same = (p: DupPair, q: DupPair) => p.kind === q.kind && p.saleId === q.saleId && p.otherId === q.otherId;
      const gone = new Set(action === 'delete' ? pairs.map(p => p.saleId) : []);
      setData(d => d && ({
        ...d,
        cases: action === 'undo' ? d.cases : d.cases
          .map(c => ({ ...c, lines: c.lines.filter(l => !gone.has(l.a.id) && !gone.has(l.b.id) && !((action === 'keep' || action === 'shared') && pairs.some(p => same(p, l.keep)))) }))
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
    const items = c.lines.map(l => `• ${l[side].item} — ${fmt(l[side].quantity)}`).join('\n');
    const rest = side === 'a' ? c.aRest.length : c.bRest.length;
    if (!window.confirm(`مسح نهائي من الطلبية ${side === 'a' ? 'الأولى' : 'الثانية'} (${o.source}${o.rep ? ` — ${o.rep}` : ''}):\n\n${items}\n\n${rest ? `تبقى فيها ${rest} من الايتمات الأخرى، وتبقى` : 'تبقى'} الطلبية ${side === 'a' ? 'الثانية' : 'الأولى'} كاملة.`)) return;
    const pairs = c.lines.map(l => ({ kind: c.kind, saleId: l[side].id, otherId: l[side === 'a' ? 'b' : 'a'].id }));
    void run(c.key, 'delete', pairs, '✓ مُسح المكرر فقط، وبقيت الطلبية المقابلة');
  };

  const counts = useMemo(() => {
    const m = { all: 0, transit: 0, self: 0, mercato: 0 };
    for (const c of data?.cases ?? []) { m.all++; m[c.kind]++; }
    return m;
  }, [data]);
  const shown = (data?.cases ?? []).filter(c => kind === 'all' || c.kind === kind);
  const canEdit = !!data?.canEdit;

  return createPortal(
    <div onClick={onClose} style={{ position: 'fixed', inset: 0, background: 'rgba(15,23,42,.5)', zIndex: 1100, display: 'flex', alignItems: 'center', justifyContent: 'center', padding: mobile ? 0 : 12 }}>
      <div onClick={e => e.stopPropagation()} dir="rtl" role="dialog" aria-label="الطلبيات المكررة" style={mobile
        // الهاتف: ملء الشاشة، والعنوان والأزرار تتحرك مع التمرير فتبقى الشاشة كلها للطلبيات.
        ? { background: '#fff', width: '100%', height: '100dvh', overflowY: 'auto', overscrollBehavior: 'contain', padding: 'calc(10px + env(safe-area-inset-top)) 8px calc(64px + env(safe-area-inset-bottom))' }
        : { background: '#fff', borderRadius: 14, width: 'min(1080px, 100%)', maxHeight: '92vh', display: 'flex', flexDirection: 'column', padding: 16, boxShadow: '0 20px 50px rgba(0,0,0,.25)' }}>
        {mobile && <button onClick={onClose} aria-label="إغلاق" style={{ position: 'fixed', zIndex: 1, insetInlineEnd: 12, bottom: 'calc(12px + env(safe-area-inset-bottom))', width: 42, height: 42, borderRadius: 999, border: 'none', background: 'rgba(15,23,42,.8)', color: '#fff', fontSize: 17, cursor: 'pointer', boxShadow: '0 3px 10px rgba(0,0,0,.3)' }}>✕</button>}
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
          {!mobile && <button onClick={onClose} aria-label="إغلاق" style={{ border: 'none', background: 'transparent', fontSize: 18, cursor: 'pointer' }}>✕</button>}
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
        {counts.all > 0 && kind !== 'kept' && (
          <p style={{ margin: '0 0 10px', fontSize: 12.5, color: '#475569', lineHeight: 1.7 }}>
            كل بطاقة تعرض طلبيتين متشابهتين. اختر القرار من أسفل البطاقة. <span style={{ background: '#fffbeb', border: '1px solid #fde68a', borderRadius: 4, padding: '0 6px' }}>الأصفر</span> = معلومة مختلفة بينهما.
          </p>
        )}
        {error && <div style={{ color: 'var(--c-danger)', background: 'var(--c-danger-bg)', borderRadius: 8, padding: '7px 10px', fontSize: 12.5, marginBottom: 8 }}>{error}</div>}
        {doneMsg && !error && <div style={{ color: 'var(--c-success)', background: 'var(--c-success-bg)', borderRadius: 8, padding: '7px 10px', fontSize: 12.5, marginBottom: 8 }}>{doneMsg}</div>}

        <div style={{ ...(mobile ? { zoom: 0.86 } : { overflow: 'auto', flex: 1, minHeight: 0 }), background: kind === 'kept' ? undefined : '#eef2f7', borderRadius: 10, padding: kind === 'kept' ? 0 : mobile ? 6 : 12 }}>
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
                        <span style={{ display: 'block', color: '#94a3b8', fontSize: 11.5 }}><b style={{ color: k.shared ? '#1d4ed8' : '#15803d' }}>{k.shared ? 'مكررة، محسوبة للمندوبين (الستوك مرة واحدة)' : 'ليست مكررة (طلبيتان)'}</b> · {KIND_LABEL[k.kind]}{k.by ? ` — أبقاها ${k.by}` : ''}{k.at ? ` في ${k.at.slice(0, 10)}` : ''}</span>
                      </span>
                      {canEdit && <button disabled={!!busy} onClick={() => run(id, 'undo', [{ saleId: k.saleId, kind: k.kind, otherId: k.otherId }], '✓ أُلغي القرار — تعود للقائمة إن بقي الاشتباه')} style={{ ...BTN, padding: '4px 10px', border: '1px solid #cbd5e1', background: '#fff', color: '#334155' }}>↩ تراجع</button>}
                    </div>
                  );
                })
            )
            : shown.length === 0 ? <div style={{ color: 'var(--c-success)', fontSize: 14, fontWeight: 700, padding: 30, textAlign: 'center' }}>✓ لا توجد طلبيات مكررة أو مشتبه بها{kind === 'all' ? '' : ' من هذا النوع'}.</div>
            : shown.map((c, i) => {
              const sure = c.level === 'duplicate';
              return (
                <section key={c.key} aria-label={`${i + 1} — ${c.a.pharmacy}`} style={{ background: '#fff', border: '1px solid #cbd5e1', borderRadius: 12, overflow: 'hidden', marginBottom: i === shown.length - 1 ? 0 : 26, boxShadow: '0 2px 6px rgba(15,23,42,.07)', opacity: busy === c.key ? 0.55 : 1 }}>
                  <header style={{ display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap', padding: '12px 14px' }}>
                    <span style={{ background: '#334155', color: '#fff', borderRadius: 999, minWidth: 26, padding: '2px 8px', textAlign: 'center', fontSize: 12.5, fontWeight: 800 }}>{i + 1}</span>
                    <b style={{ fontSize: 15, flex: '1 1 150px' }}>{c.a.pharmacy || c.b.pharmacy || 'صيدلية غير مذكورة'}</b>
                    <span style={{ color: '#64748b', fontSize: 12 }}>{KIND_LABEL[c.kind]}</span>
                    <span style={{ background: sure ? '#fee2e2' : '#ffedd5', color: sure ? '#b91c1c' : '#c2410c', borderRadius: 6, padding: '3px 10px', fontWeight: 700, fontSize: 12 }}>{sure ? 'مكررة غالباً' : 'مشتبه بها'}</span>
                  </header>
                  <CompareTable c={c} currency={file.currency} canEdit={canEdit} busy={!!busy} onDelete={side => removeSide(c, side)} />
                  {canEdit && (
                    <div style={{ borderTop: '1px solid #eef2f7', padding: '10px 14px', display: 'flex', flexWrap: 'wrap', gap: 10, justifyContent: 'center' }}>
                      {canShare(c.a.rep, c.b.rep) && (
                        <button disabled={!!busy} onClick={() => run(c.key, 'shared', c.lines.map(l => l.keep), '✓ حُفظ القرار: طلبية واحدة محسوبة للمندوبين، والستوك مرة واحدة')}
                          style={{ ...BTN, whiteSpace: 'normal', flex: '1 1 260px', maxWidth: 400, border: '1px solid #93c5fd', background: '#eff6ff', color: '#1d4ed8', opacity: busy ? 0.6 : 1 }}>
                          👥 مكررة — احسبها للمندوبين
                          <span style={{ display: 'block', fontWeight: 500, fontSize: 11.5, marginTop: 2 }}>طلبية واحدة: تُحسب لكل مندوب، ومن الستوك مرة واحدة</span>
                        </button>
                      )}
                      <button disabled={!!busy} onClick={() => run(c.key, 'keep', c.lines.map(l => l.keep), '✓ حُفظ القرار: ليست مكررة، ولن تظهر هنا مرة أخرى')}
                        style={{ ...BTN, whiteSpace: 'normal', flex: '1 1 260px', maxWidth: 400, border: '1px solid var(--c-success-border)', background: 'var(--c-success-bg)', color: 'var(--c-success)', opacity: busy ? 0.6 : 1 }}>
                        ✓ ليست مكررة — احسب الاثنتين
                        <span style={{ display: 'block', fontWeight: 500, fontSize: 11.5, marginTop: 2 }}>{c.kind === 'transit' ? 'طلبيتان مختلفتان، تُحسب كل واحدة وحدها'
                          : c.a.warehouse && c.b.warehouse ? 'طلبيتان مختلفتان: تُحسبان من الستوك مرتين'
                          : 'طلبيتان مختلفتان. التي بلا مذخر لا تُخصم من الستوك حتى يُكتب مذخرها'}</span>
                      </button>
                    </div>
                  )}
                </section>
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
