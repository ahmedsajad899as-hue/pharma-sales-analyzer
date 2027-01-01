// ════════════════════════════════════════════════════════════════════════════
// DuplicateReviewModal — «الطلبيات المكررة»: كل طلبية مشتبه بتكرارها بجانب نظيرتها، بمصدر
// كل واحدة وتفاصيلها، وقرار واحد: مسح المكرر أو «ليست مكررة — إبقاء» (يُحفظ فلا تُعرض ثانية).
// الخادم: GET /api/files/:id/duplicates و POST /api/files/:id/duplicates/resolve
// (server/lib/duplicateReview.js). يُفتح من صفحة رفع الملفات ومن نافذة ملف اللكوديشن.
// ════════════════════════════════════════════════════════════════════════════

import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import { createPortal } from 'react-dom';
import { useIsMobile } from '../hooks/useIsMobile';
import ProvinceCheckPanel, { fetchProvinceCheck, type ProvinceCheck } from './ProvinceCheckPanel';

type Kind = 'transit' | 'mercato' | 'self';
export type DupPair = { saleId: number; kind: Kind; otherId: number; sig?: string; readOnly?: boolean };
type RepKind = 'sci' | 'marketer' | 'commercial' | 'leader' | 'marketer_leader' | 'none';
type Line = { id: number; item: string; company: string; quantity: number; bonus: number; unitPrice: number; total: number };
type Origin = { orderId: number; chat: string; sender: string; at: string; text: string; photo: boolean };
type Order = { orderId?: number | null; origin?: Origin; addedBy?: { name: string; at: string }; source: string; date: string; invoice: string; pharmacy: string; area: string; province: string; warehouse: string; rep: string; reps?: { name: string; kind: RepKind | null }[]; deletable: boolean; currency: string | null; noRepReason?: string };
type CaseLine = { a: Line; b: Line; level: string; reasons: string[]; keep: DupPair };
type DupCase = { key: string; kind: Kind; level: 'duplicate' | 'possible'; reasons: string[]; a: Order; b: Order; lines: CaseLine[]; aRest: Line[]; bRest: Line[]; originNote?: string; total: number; aPrior?: Deleted[]; bPrior?: Deleted[] };
type Kept = { saleId: number; kind: Kind; otherId: number; at: string; by: string; shared?: boolean; date: string; pharmacy: string; item: string; quantity: number; source: string };
type Brief = { pharmacy: string; item: string; rep: string; warehouse: string; invoice: string; date: string; quantity: number };
/** lost: مُسح لأن الترانزيت كان يحسبه، وترانزيت العلميين لم يعد يُحسب. صف مُسح — kind فارغ وother غائبة لما نُقل من سجل الخادم القديم. */
type Deleted = { id: number; saleId: number; kind: Kind | 'revoked' | ''; otherId: number; at: string; by: string; date: string; pharmacy: string; item: string; quantity: number; rep: string; other: Brief | null; lost?: boolean };
/** ترانزيت مسوّق موجود في مبيع اليزن: يُحسب مرة واحدة (اليزن) تلقائياً — للعرض فقط. */
type YazenSide = { id: number; date: string; pharmacy: string; area: string; item: string; quantity: number; rep?: string; warehouse?: string };
type Data = { cases: DupCase[]; kept: Kept[]; deleted?: Deleted[]; yazenTransit?: { transit: YazenSide; yazen: YazenSide }[]; month: string; months: { ym: string; label: string }[]; canEdit: boolean; stale?: boolean };

export type DupFile = { id: number; name: string; currency: string };

const KIND_LABEL: Record<Kind, string> = { transit: 'الترانزيت', self: 'اللكوديشن', mercato: 'ميركاتو' };
const fmt = (n: number) => Number(n || 0).toLocaleString('en-US', { maximumFractionDigits: 2 });

export async function fetchDuplicates(fileId: number, token: string | null, month = 'latest', fresh = false): Promise<Data> {
  const res = await fetch(`/api/files/${fileId}/duplicates?month=${encodeURIComponent(month)}${fresh ? '&fresh=1' : ''}`, { headers: { Authorization: `Bearer ${token}` } });
  const j = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(j.error || 'تعذّر جلب الطلبيات المكررة');
  return j.data;
}
/** keep = طلبيتان مختلفتان؛ shared = طلبية واحدة تُحسب لكلا المندوبين وتخرج من الستوك مرة واحدة. */
export type DupAction = 'delete' | 'keep' | 'shared' | 'undo' | 'restore';
export async function resolveDuplicates(fileId: number, token: string | null, action: DupAction, pairs: DupPair[], deletionId?: number) {
  const res = await fetch(`/api/files/${fileId}/duplicates/resolve`, {
    method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ action, pairs, deletionId }),
  });
  const j = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(j.error || 'تعذّر الحفظ');
  window.dispatchEvent(new CustomEvent('report-data-changed'));
  return j.data;
}

// ألوان النافذة: رمادي رسمي، والتظليل الخفيف للمعلومة المختلفة وحدها.
const INK = '#1e293b', LINE = '1px solid #e2e8f0', HEAD = '#f8fafc', DIFF = '#faf6ea';
const SMALL: CSSProperties = { borderRadius: 6, padding: '5px 10px', fontSize: 12, fontWeight: 600, cursor: 'pointer', border: '1px solid #cbd5e1', background: '#fff', color: INK, lineHeight: 1.35 };
/** يُعرض أول 6 فوراً ثم تُضاف البقية على دفعات كي لا تتجمد الشاشة. */
const FIRST_CARDS = 6, MORE_CARDS = 10;
const BTN: CSSProperties = { borderRadius: 8, padding: '7px 14px', fontSize: 12.5, fontWeight: 700, cursor: 'pointer', whiteSpace: 'nowrap' };
const chip = (on: boolean, mobile: boolean): CSSProperties => ({ ...SMALL, padding: mobile ? '4px 7px' : '5px 11px', fontSize: mobile ? 11 : 12, whiteSpace: 'nowrap', flex: mobile ? '1 0 auto' : undefined, ...(on ? { background: '#334155', borderColor: '#334155', color: '#fff' } : {}) });

const REP_BADGE: Record<RepKind, string> = { sci: 'علمي', commercial: 'تجاري', marketer: 'مسوق', leader: 'تيم ليدر علمي', marketer_leader: 'تيم ليدر مسوقين', none: '' };
const MUTED: CSSProperties = { color: '#94a3b8' };

function RepNames({ o }: { o: Order }) {
  if (o.noRepReason && o.reps?.every(r => r.kind === 'none')) {
    return <><b>بلا مندوب</b><span style={{ display: 'block', fontSize: 11.5, color: '#64748b', marginTop: 3, lineHeight: 1.6 }}>السبب: {o.noRepReason}</span></>;
  }
  const reps = o.reps ?? (o.rep ? [{ name: o.rep, kind: null }] : []);
  if (!reps.length) return <span style={MUTED}>غير مذكور</span>;
  return (
    <span style={{ display: 'inline-flex', flexWrap: 'wrap', gap: '4px 10px', justifyContent: 'center' }}>
      {reps.map(r => {
        const label = r.kind ? REP_BADGE[r.kind] : 'نوعه غير معروف';
        return <span key={r.name}><b>{r.name}</b>{' '}{label && <span style={{ color: '#475569', border: '1px solid #cbd5e1', borderRadius: 4, padding: '0 6px', fontSize: 11, fontWeight: 600, display: 'inline-block', whiteSpace: 'nowrap', background: '#fff' }}>{label}</span>}</span>;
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
  // الترانزيت قد يحمل عدة أسماء: أي اسم مشترك بين الطرفين يعني أن الطلبية ستُحسب له مرتين.
  const names = (v?: string) => (v || '').split('، ').map(norm).filter(n => n && n !== 'بلا مندوب');
  const a = names(repA), b = names(repB);
  return a.length > 0 && b.length > 0 && !a.some(n => b.includes(n));
};
/** ما يخسره المندوب بمسح طلبيته: الباقية ليست باسمه، أو مُسحت مقابلها طلبية أخرى سابقاً. */
function deleteWarnings(c: DupCase, side: 'a' | 'b'): string[] {
  const other = side === 'a' ? 'b' : 'a';
  const names = (v: string) => v.split('، ').map(x => x.trim()).filter(n => n && n !== 'بلا مندوب');
  const stay = new Set(names(c[other].rep).map(norm));
  const lost = names(c[side].rep).filter(n => !stay.has(norm(n)));
  const out: string[] = [];
  if (lost.length) out.push(stay.size ? `لن تُحسب بعد المسح لـ${lost.join('، ')}، بل لـ${c[other].rep} فقط.` : `الطلبية الباقية بلا مندوب، فلن تُحسب بعد المسح لـ${lost.join('، ')} ولا لأي مندوب.`);
  const prior = (other === 'a' ? c.aPrior : c.bPrior) ?? [];
  if (prior.length) out.push(`مُسحت سابقاً طلبية أخرى مقابل الطلبية الباقية نفسها (${prior.slice(0, 3).map(p => `${p.item} ${fmt(p.quantity)}${p.date ? ` بتاريخ ${p.date}` : ''}`).join('، ')}). قد تكون هذه طلبية جديدة.`);
  return out;
}
const near = (a: number, b: number) => Math.abs(a - b) <= Math.max(a, b) * 0.005;

// أصل الطلبيتين (server/lib/orderOrigin.js): رسالتان أم رسالة واحدة قُرئت مرتين؟
const ORIGIN_NOTE: Record<string, string> = {
  same_order: 'سطران من نفس الرسالة: الايتم مكتوب فيها مرتين أو قُرئ مرتين.',
  same_message: 'رسالة واحدة قُرئت مرتين. امسح إحدى الطلبيتين.',
  other_chat: 'وصلت من كروبين مختلفين.',
  two_messages: 'رسالتان منفصلتان في الكروب.',
  same_text: 'قراءتان لنفس النص في نفس الكروب. قارن وقت الوصول.',
  same_moment: 'نفس النص والمرسل ووصلتا بنفس اللحظة: الأرجح رسالة واحدة قُرئت مرتين. امسح إحداهما.',
  other_text: 'قراءتان بنصين مختلفين في نفس الكروب. قارن النصين.',
};
const originTime = (at: string) => new Date(at).toLocaleString('en-GB', { timeZone: 'Asia/Baghdad', day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' });
function OriginCell({ o }: { o: Order }) {
  const g = o.origin;
  const small: CSSProperties = { fontSize: 11.5, lineHeight: 1.55 };
  if (!g && o.addedBy) return (
    <span style={small}>
      {o.addedBy.name && <span style={{ display: 'block' }}>أضافها <b>{o.addedBy.name}</b></span>}
      <span style={{ display: 'block' }} dir="ltr">{originTime(o.addedBy.at)}</span>
    </span>
  );
  if (!g) return <span style={{ ...MUTED, fontSize: 11.5 }}>{o.orderId ? 'غير معروف' : o.source}</span>;
  return (
    <span style={small}>
      {g.chat && <b style={{ display: 'block' }}>{g.chat}</b>}
      <span style={{ display: 'block' }}>{g.sender && <>{g.sender} · </>}<bdi dir="ltr">{originTime(g.at)}</bdi></span>
      <span style={MUTED}>طلبية {g.orderId}{g.photo ? '، من صورة' : ''}</span>
      {g.text && <details><summary style={{ cursor: 'pointer', color: '#475569' }}>نص الرسالة</summary><span style={{ display: 'block', whiteSpace: 'pre-wrap', textAlign: 'start' }} dir="auto">{g.text}</span></details>}
    </span>
  );
}

/** المتشابه في سطر واحد فوق، والجدول للمختلف والايتمات فقط: البطاقة كاملة تظهر بلا تمرير. */
function CompareTable({ c, canEdit, busy, onDelete }: { c: DupCase; canEdit: boolean; busy: boolean; onDelete: (side: 'a' | 'b') => void }) {
  const line = LINE;
  const label: CSSProperties = { padding: '3px 8px', borderTop: line, color: '#64748b', fontSize: 11, textAlign: 'right', fontWeight: 600, overflowWrap: 'anywhere', verticalAlign: 'top' };
  const cell: CSSProperties = { padding: '3px 8px', borderTop: line, borderInlineStart: line, textAlign: 'center', overflowWrap: 'anywhere', verticalAlign: 'top' };
  const diff: CSSProperties = { ...cell, background: DIFF };
  const repsSame = !!c.a.rep && norm(c.a.rep) === norm(c.b.rep);
  const fields: [string, string, string][] = [
    ['التاريخ', c.a.date, c.b.date], ['الصيدلية', c.a.pharmacy, c.b.pharmacy], ['المنطقة', place(c.a), place(c.b)],
    ['المذخر', c.a.warehouse, c.b.warehouse], ['رقم الفاتورة', c.a.invoice, c.b.invoice],
  ];
  const isSame = ([, a, b]: [string, string, string]) => !!a && !!b && norm(a) === norm(b);
  // اسم الصيدلية المتشابه مكتوب في عنوان البطاقة.
  const same = fields.filter(f => isSame(f) && f[0] !== 'الصيدلية');
  const differ = fields.filter(f => (f[1] || f[2]) && !isSame(f));
  const lineCell = (l: Line, other?: Line) => (
    <span style={other && !near(l.quantity, other.quantity) ? { background: DIFF, padding: '0 6px' } : undefined}><b>{fmt(l.quantity)}</b>{l.bonus > 0 && <> + {fmt(l.bonus)} بونص</>}</span>
  );
  const n = c.lines.length;
  const restCell = (list: Line[]) => list.length
    ? list.map(l => <span key={l.id} style={{ display: 'block' }}>{l.item} <b>{fmt(l.quantity)}</b>{l.bonus > 0 && ` + ${fmt(l.bonus)}`}</span>)
    : <span style={MUTED}>—</span>;
  const del = (side: 'a' | 'b') => c[side].deletable
    ? <button disabled={busy} onClick={() => onDelete(side)} style={{ ...SMALL, fontSize: 11.5, padding: '3px 10px', color: '#b42318', borderColor: '#f0c4be', opacity: busy ? 0.6 : 1 }}>{(side === 'a' ? c.aRest : c.bRest).length ? `مسح المكرر فقط (${n})` : 'مسح هذه'}</button>
    : <span style={{ ...MUTED, fontSize: 11 }}>{c.kind === 'transit' ? 'من ملف المكتب، لا تُمسح من هنا' : c.kind === 'mercato' ? 'من ملف ميركاتو، لا تُمسح من هنا' : 'من ملف آخر، لا تُمسح من هنا'}</span>;
  return (
    <>
      {(repsSame || same.length > 0) && (
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: '2px 16px', padding: '4px 10px', borderTop: line, fontSize: 12, lineHeight: 1.7 }}>
          {repsSame && <span><span style={{ color: '#64748b', fontSize: 11 }}>المندوب: </span><RepNames o={c.a} /></span>}
          {same.map(([name, a, b]) => <span key={name}><span style={{ color: '#64748b', fontSize: 11 }}>{name}: </span><bdi dir={name === 'التاريخ' ? 'ltr' : undefined}>{a.length >= b.length ? a : b}</bdi></span>)}
        </div>
      )}
      <table style={{ width: '100%', borderCollapse: 'collapse', tableLayout: 'fixed', fontSize: 12, lineHeight: 1.55 }}>
        <colgroup><col style={{ width: '24%' }} /><col style={{ width: '38%' }} /><col style={{ width: '38%' }} /></colgroup>
        <thead>
          <tr style={{ background: HEAD }}>
            <td style={{ borderTop: line }} />
            {([['الأولى', c.a], ['الثانية', c.b]] as [string, Order][]).map(([t, o]) => (
              <th key={t} scope="col" style={{ ...cell, fontWeight: 800 }}>{t} <span style={{ fontWeight: 600, fontSize: 11, color: '#64748b' }}>({o.source})</span></th>
            ))}
          </tr>
        </thead>
        <tbody>
          {!repsSame && <tr>
            <th scope="row" style={label}>المندوب</th>
            {[c.a, c.b].map((o, i) => <td key={i} style={c.a.rep && c.b.rep ? diff : cell}><RepNames o={o} /></td>)}
          </tr>}
          {differ.map(([name, a, b]) => (
            <tr key={name}><th scope="row" style={label}>{name}</th>{[a, b].map((v, i) => <td key={i} style={a && b ? diff : cell}>{v || <span style={MUTED}>غير مذكور</span>}</td>)}</tr>
          ))}
          {(c.a.origin || c.b.origin || c.a.addedBy || c.b.addedBy) && <tr>
            <th scope="row" style={label}>وصلت من</th>
            {[c.a, c.b].map((o, i) => <td key={i} style={cell}><OriginCell o={o} /></td>)}
          </tr>}
          {c.originNote && ORIGIN_NOTE[c.originNote] && <tr><td colSpan={3} style={{ padding: '3px 8px', borderTop: line, fontSize: 11.5, color: '#92400e', textAlign: 'center' }}>{ORIGIN_NOTE[c.originNote]}</td></tr>}
          {c.lines.map((l, i) => (
            <tr key={`${l.a.id}-${l.b.id}-${i}`}>
              <th scope="row" style={{ ...label, color: '#1a2332', fontSize: 11.5 }}>{l.a.item}{norm(l.a.item) !== norm(l.b.item) && <span style={{ ...MUTED, display: 'block', fontSize: 10.5 }}>الثانية: {l.b.item}</span>}</th>
              <td style={cell}>{lineCell(l.a, l.b)}</td>
              <td style={cell}>{lineCell(l.b, l.a)}</td>
            </tr>
          ))}
          {(c.aRest.length > 0 || c.bRest.length > 0) && <tr style={{ color: '#64748b', fontSize: 11 }}>
            <th scope="row" style={label}>ايتمات أخرى (تبقى ولا تُمسح)</th>
            <td style={cell}>{restCell(c.aRest)}</td>
            <td style={cell}>{restCell(c.bRest)}</td>
          </tr>}
          {canEdit && <tr><td style={{ borderTop: line }} />{(['a', 'b'] as const).map(side => (
            <td key={side} style={{ ...cell, padding: '5px 8px' }}>{del(side)}
              {c[side].deletable && deleteWarnings(c, side).map(w => <span key={w} style={{ display: 'block', marginTop: 3, fontSize: 11, lineHeight: 1.5, color: '#92400e' }}>تنبيه: {w}</span>)}
            </td>))}</tr>}
        </tbody>
      </table>
    </>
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
  const [updating, setUpdating] = useState(false);
  const [limit, setLimit] = useState(FIRST_CARDS);
  const [floatClose, setFloatClose] = useState(false);
  const lastTop = useRef(0);
  const [busy, setBusy] = useState<string | null>(null);
  const [kind, setKind] = useState<Kind | 'all' | 'kept' | 'province' | 'yazen'>('all');
  const [prov, setProv] = useState<ProvinceCheck | null>(null);
  const [provErr, setProvErr] = useState('');
  const [doneMsg, setDoneMsg] = useState('');
  const mobile = useIsMobile();
  // كل قرار يزيد الرقم: جلب بدأ قبله يحمل القائمة القديمة فيُهمَل.
  const seq = useRef(0);
  const timer = useRef<ReturnType<typeof setTimeout>>();

  // المحفوظ على الخادم يُعرض فوراً (منقّى من كل ما حُسم)، ثم يُعاد الحساب الكامل بصمت إن كان قديماً.
  const load = useCallback(async (silent: boolean) => {
    const my = ++seq.current;
    if (!silent) { setLoading(true); setData(null); setLimit(FIRST_CARDS); }
    setError('');
    try {
      let d = await fetchDuplicates(file.id, token, month, silent);
      if (my !== seq.current) return;
      setData(d); setLoading(false);
      if (d.stale) {
        setUpdating(true);
        d = await fetchDuplicates(file.id, token, month, true).catch(() => d);
        if (my === seq.current) setData(d);
      }
    } catch (e: any) { if (my === seq.current && !silent) setError(e.message); }
    finally { if (my === seq.current) { setLoading(false); setUpdating(false); } }
  }, [file.id, token, month]);
  useEffect(() => { void load(false); return () => { seq.current++; clearTimeout(timer.current); }; }, [load]);

  // طلبيات كروب محفوظة على محافظة أخرى — بعد القائمة الرئيسية كي لا تؤخرها.
  const provMonth = data?.canEdit ? data.month : null;
  const provSeq = useRef(0);
  const loadProv = useCallback(async () => {
    const my = ++provSeq.current;
    if (!provMonth) return;
    setProvErr('');
    try { const d = await fetchProvinceCheck(file.id, token, provMonth); if (my === provSeq.current) setProv(d); } catch (e: any) { if (my === provSeq.current) setProvErr(e.message); }
  }, [file.id, token, provMonth]);
  useEffect(() => { setProv(null); void loadProv(); }, [loadProv]);

  // زر الرجوع في الهاتف يغلق هذه النافذة وحدها.
  const closeRef = useRef(onClose); closeRef.current = onClose;
  useEffect(() => {
    const onBack = (e: Event) => { e.preventDefault(); e.stopImmediatePropagation(); closeRef.current(); };
    window.addEventListener('before-navigate-back', onBack, true);
    return () => window.removeEventListener('before-navigate-back', onBack, true);
  }, []);

  const run = async (id: string, action: DupAction, pairs: DupPair[], msg: string, deletionId?: number) => {
    seq.current++; clearTimeout(timer.current); setUpdating(false);
    setBusy(id); setError(''); setDoneMsg('');
    try {
      const res = await resolveDuplicates(file.id, token, action, pairs, deletionId);
      const removed: Deleted[] = action === 'delete' ? res?.rows ?? [] : [];
      const same = (p: DupPair, q: DupPair) => p.kind === q.kind && p.saleId === q.saleId && p.otherId === q.otherId;
      const gone = new Set(removed.map(r => r.saleId));
      const saved = (d: Data): Kept[] => action !== 'keep' && action !== 'shared' ? [] : d.cases.flatMap(c => c.lines.filter(l => pairs.some(p => same(p, l.keep))).map(l => {
        const side = l.a.id === l.keep.saleId ? 'a' as const : 'b' as const;
        return { saleId: l.keep.saleId, kind: l.keep.kind, otherId: l.keep.otherId, at: new Date().toISOString(), by: '', shared: action === 'shared', date: c[side].date, pharmacy: c[side].pharmacy, item: l[side].item, quantity: l[side].quantity, source: c[side].source };
      }));
      setData(d => d && ({
        ...d,
        deleted: action === 'restore' ? d.deleted?.filter(x => x.id !== deletionId) : [...removed, ...(d.deleted ?? [])],
        cases: action === 'undo' || action === 'restore' ? d.cases : d.cases
          .map(c => ({ ...c, lines: c.lines.filter(l => !gone.has(l.a.id) && !gone.has(l.b.id) && !((action === 'keep' || action === 'shared') && pairs.some(p => same(p, l.keep)))) }))
          .filter(c => c.lines.length > 0),
        kept: action === 'undo' ? d.kept.filter(k => !pairs.some(p => same(p, k))) : [...saved(d), ...d.kept.filter(k => !gone.has(k.saleId))],
      }));
      setDoneMsg(action === 'delete' && removed.length < pairs.length ? `مُسح ${removed.length} من ${pairs.length}؛ الباقي ليس له مقابل كافٍ، راجعه من جديد` : msg);
      onChanged?.();
    } catch (e: any) { setError(e.message); }
    finally {
      setBusy(null);
      // القائمة عُدّلت هنا فوراً؛ إعادة الحساب الثقيلة تنتظر توقف القرارات (والتراجع يحتاجها ليعيد البطاقة).
      timer.current = setTimeout(() => { void load(true); }, action === 'undo' || action === 'restore' ? 1200 : 20000);
    }
  };

  const lost = (data?.deleted ?? []).filter(d => d.lost);
  const restoreLost = async () => {
    if (!window.confirm(`استرجاع ${lost.length} صف إلى ملف اللكوديشن لتُحسب لمندوبيها؟\n\n${lost.slice(0, 12).map(d => `• ${d.pharmacy} — ${d.item} (${fmt(d.quantity)})${d.rep ? ` — ${d.rep}` : ''}`).join('\n')}${lost.length > 12 ? `\nو${lost.length - 12} غيرها` : ''}`)) return;
    seq.current++; clearTimeout(timer.current); setUpdating(false);
    setBusy('lost'); setError(''); setDoneMsg('');
    try {
      const res = await fetch(`/api/files/${file.id}/duplicates/resolve`, {
        method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'restoreMany', deletionIds: lost.map(d => d.id) }),
      });
      const j = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(j.error || 'تعذّر الاسترجاع');
      const { done, failed } = j.data as { done: number[]; failed: { id: number; error: string }[] };
      window.dispatchEvent(new CustomEvent('report-data-changed'));
      setData(d => d && ({ ...d, deleted: d.deleted?.filter(x => !done.includes(x.id)) }));
      if (done.length) setDoneMsg(`✓ عاد ${done.length} صف إلى ملف اللكوديشن`);
      if (failed.length) setError(`${done.length ? `عاد ${done.length}، و` : ''}تعذّر استرجاع ${failed.length}: ${failed[0].error}`);
      onChanged?.();
    } catch (e: any) { setError(e.message); }
    finally { setBusy(null); timer.current = setTimeout(() => { void load(true); }, 1200); }
  };

  const removeSide = (c: DupCase, side: 'a' | 'b') => {
    const o = c[side];
    const items = c.lines.map(l => `• ${l[side].item} — ${fmt(l[side].quantity)}`).join('\n');
    const rest = side === 'a' ? c.aRest.length : c.bRest.length;
    const warn = deleteWarnings(c, side).map(w => `\n\n⚠️ ${w}`).join('');
    if (!window.confirm(`مسح من الطلبية ${side === 'a' ? 'الأولى' : 'الثانية'} (${o.source}${o.rep ? ` — ${o.rep}` : ''}):\n\n${items}\n\n${rest ? `تبقى فيها ${rest} من الايتمات الأخرى، وتبقى` : 'تبقى'} الطلبية ${side === 'a' ? 'الثانية' : 'الأولى'} كاملة. يمكن الاسترجاع من «المحسومة».${warn}`)) return;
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
  // المحسومة = كل قرار: إبقاء أو مسح، الأحدث أولاً.
  const decided = useMemo(() => [
    ...(data?.kept ?? []).map(k => ({ at: k.at, k, d: null as Deleted | null })),
    ...(data?.deleted ?? []).map(d => ({ at: d.at, k: null as Kept | null, d })),
  ].sort((x, y) => Number(!!y.d?.lost) - Number(!!x.d?.lost) || y.at.localeCompare(x.at)), [data]);
  useEffect(() => { setLimit(FIRST_CARDS); }, [kind]);
  useEffect(() => {
    if (limit >= shown.length) return;
    const t = setTimeout(() => setLimit(n => n + MORE_CARDS), 150);
    return () => clearTimeout(t);
  }, [limit, shown.length]);

  return createPortal(
    <div onClick={onClose} style={{ position: 'fixed', inset: 0, background: 'rgba(15,23,42,.5)', zIndex: 1100, display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 0 }}>
      <div onClick={e => e.stopPropagation()} dir="rtl" role="dialog" aria-label="الطلبيات المكررة"
        onScroll={mobile ? e => { const t = e.currentTarget.scrollTop; if (Math.abs(t - lastTop.current) > 6) { setFloatClose(t > 150 && t < lastTop.current); lastTop.current = t; } } : undefined}
        style={mobile
        // الهاتف: ملء الشاشة، والعنوان والأزرار تتحرك مع التمرير فتبقى الشاشة كلها للطلبيات.
        ? { background: '#fff', width: '100%', height: '100dvh', overflowY: 'auto', overscrollBehavior: 'contain', padding: 'calc(10px + env(safe-area-inset-top)) 8px calc(16px + env(safe-area-inset-bottom))' }
        : { background: '#fff', width: '100%', height: '100dvh', display: 'flex', flexDirection: 'column', padding: '10px 14px 12px' }}>
        {/* يظهر عند التمرير للأعلى فقط كي لا يغطي أزرار البطاقات. */}
        {mobile && floatClose && <button onClick={onClose} aria-label="إغلاق النافذة" style={{ position: 'fixed', zIndex: 1, insetInlineEnd: 10, top: 'calc(10px + env(safe-area-inset-top))', width: 34, height: 34, borderRadius: 999, border: 'none', background: 'rgba(30,41,59,.85)', color: '#fff', fontSize: 14, cursor: 'pointer' }}>✕</button>}
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: mobile && files.length < 2 ? 'nowrap' : 'wrap', marginBottom: 8 }}>
          <h3 style={{ margin: 0, fontSize: mobile ? 14 : 16, color: INK, flex: mobile ? '1 1 120px' : '1 1 200px' }}>{mobile ? 'الطلبيات المكررة' : 'الطلبيات المكررة والمشتبه بها'}{updating && <span style={{ fontSize: 11, fontWeight: 500, color: '#64748b' }}> · يجري التحديث…</span>}</h3>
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
          <button onClick={onClose} aria-label="إغلاق" style={{ border: 'none', background: 'transparent', fontSize: 18, padding: '2px 6px', cursor: 'pointer' }}>✕</button>
        </div>
        {data && (
          <div style={{ display: 'flex', gap: mobile ? 4 : 6, flexWrap: 'nowrap', flexShrink: 0, overflowX: 'auto', scrollbarWidth: 'none', marginBottom: mobile ? 8 : 10 }}>
            <button style={chip(kind === 'all', mobile)} onClick={() => setKind('all')}>الكل {counts.all}</button>
            {(['transit', 'self', 'mercato'] as Kind[]).map(k => (
              <button key={k} style={chip(kind === k, mobile)} onClick={() => setKind(k)}>{KIND_LABEL[k]} {counts[k]}</button>
            ))}
            <button style={chip(kind === 'kept', mobile)} onClick={() => setKind('kept')}>المحسومة {decided.length}</button>
            {canEdit && <button style={chip(kind === 'yazen', mobile)} onClick={() => setKind('yazen')}>ترانزيت باليزن {data.yazenTransit?.length ?? 0}</button>}
            {canEdit && <button style={chip(kind === 'province', mobile)} onClick={() => setKind('province')}>محافظة مختلفة {prov ? prov.orders.length : provErr ? '!' : '…'}</button>}
          </div>
        )}
        {error && <div style={{ color: 'var(--c-danger)', background: 'var(--c-danger-bg)', borderRadius: 8, padding: '7px 10px', fontSize: 12.5, marginBottom: 8 }}>{error}</div>}
        {doneMsg && !error && <div style={{ color: 'var(--c-success)', background: 'var(--c-success-bg)', borderRadius: 8, padding: '7px 10px', fontSize: 12.5, marginBottom: 8 }}>{doneMsg}</div>}

        {canEdit && lost.length > 0 && (
          <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap', background: '#fff7ed', border: '1px solid #fdba74', color: '#9a3412', borderRadius: 8, padding: mobile ? '8px 10px' : '4px 10px', fontSize: 12, marginBottom: 8, flexShrink: 0 }}>
            <span style={{ flex: '1 1 260px' }}><b>{lost.length} صف غير محسوب لأي مندوب:</b> مُسح لأن الترانزيت كان يحسبه، والترانزيت لم يعد يُحسب للعلميين.</span>
            {kind !== 'kept' && <button disabled={!!busy} onClick={() => setKind('kept')} style={SMALL}>عرضها</button>}
            <button disabled={!!busy} onClick={() => void restoreLost()} style={{ ...SMALL, borderColor: '#ea580c', color: '#9a3412', opacity: busy ? 0.6 : 1 }}>{busy === 'lost' ? 'جاري الاسترجاع…' : 'استرجاعها كلها'}</button>
          </div>
        )}
        <div style={{ ...(mobile ? { zoom: 0.86 } : { overflow: 'auto', flex: 1, minHeight: 0 }), background: kind === 'kept' ? undefined : '#f1f5f9', borderRadius: 8, padding: kind === 'kept' ? 0 : mobile ? 6 : 10 }}>
          {loading ? <div style={{ color: '#64748b', fontSize: 13, padding: 20, textAlign: 'center' }}>جاري فحص الطلبيات…</div>
            : !data ? null
            : kind === 'province' ? <ProvinceCheckPanel fileId={file.id} token={token} data={prov} error={provErr} onReload={loadProv}
                onDone={(id, msg, saleIds) => { setProv(p => p && ({ ...p, orders: p.orders.map(o => o.orderId === id ? { ...o, lines: o.lines.filter(l => !saleIds.includes(l.saleId)) } : o).filter(o => o.lines.length) })); setDoneMsg(msg); setError(''); onChanged?.(); clearTimeout(timer.current); timer.current = setTimeout(() => { void load(true); }, 20000); }} />
            : kind === 'yazen' ? (
              <div style={{ background: '#fff', borderRadius: 8, padding: '4px 10px' }}>
                <p style={{ margin: '6px 0', fontSize: 12, color: '#64748b' }}>ترانزيت مسوقين وُجدت نفس طلبيته في مبيع اليزن (نفس الصيدلية والايتم والكمية وتاريخ قريب). تُحسب مرة واحدة من اليزن، ولا تُحسب من الترانزيت.</p>
                {!data.yazenTransit?.length ? <div style={{ color: '#94a3b8', fontSize: 13, padding: 24, textAlign: 'center' }}>لا يوجد ترانزيت مكرر مع اليزن في هذا الشهر.</div>
                  : data.yazenTransit.map(({ transit: t, yazen: y }) => (
                    <div key={t.id} style={{ borderTop: '1px solid #eef2f7', padding: '8px 4px', fontSize: 12.5, lineHeight: 1.7 }}>
                      <b>{y.item || t.item}</b> · الكمية {fmt(t.quantity)}{y.rep ? ` · ${y.rep}` : ''}
                      <span style={{ display: 'block' }}><b style={{ color: '#15803d' }}>اليزن (محسوبة):</b> {[y.pharmacy, y.area, y.date].filter(Boolean).join(' · ')}</span>
                      <span style={{ display: 'block', color: '#64748b' }}><b>الترانزيت (غير محسوب):</b> {[t.pharmacy, t.area, t.date, t.warehouse && `عبر ${t.warehouse}`].filter(Boolean).join(' · ')}</span>
                    </div>
                  ))}
              </div>
            )
            : kind === 'kept' ? (
              decided.length === 0 ? <div style={{ color: '#94a3b8', fontSize: 13, padding: 24, textAlign: 'center' }}>لا توجد طلبيات محسومة في هذا الشهر.</div>
                : decided.map(({ k, d }) => {
                  if (d) {
                    const o = d.other;
                    return (
                      <div key={`d${d.id}`} style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap', borderBottom: '1px solid #eef2f7', padding: '8px 4px', fontSize: 12.5 }}>
                        <span style={{ flex: '1 1 260px' }}>
                          <b>{d.pharmacy || 'صيدلية غير مذكورة'}</b> · {d.item} · الكمية {fmt(d.quantity)} · {d.date || 'بلا تاريخ'}{d.rep ? ` · ${d.rep}` : ''}
                          <span style={{ display: 'block', color: '#94a3b8', fontSize: 11.5 }}><b style={{ color: '#b42318' }}>{d.kind === 'revoked' ? 'مُسحت تلقائياً: المندوب مسح رسالته في الكروب' : 'مُسحت'}</b>{d.kind && d.kind !== 'revoked' ? ` · ${KIND_LABEL[d.kind]}` : ''}{d.by && d.kind !== 'revoked' ? ` — مسحها ${d.by}` : ''}{d.at ? ` في ${d.at.slice(0, 10)}` : ''}</span>
                          {d.lost && <span style={{ display: 'block', color: '#9a3412', fontSize: 11.5, fontWeight: 700 }}>غير محسوبة لأي مندوب الآن: كان الترانزيت يحسبها</span>}
                          {o && <span style={{ display: 'block', color: '#64748b', fontSize: 11.5 }}>بقيت مقابلها: {[o.date, `الكمية ${fmt(o.quantity)}`, o.rep, o.invoice && `رقم ${o.invoice}`].filter(Boolean).join(' · ')}</span>}
                        </span>
                        {canEdit && <button disabled={!!busy} onClick={() => run(`d${d.id}`, 'restore', [], '✓ عادت الطلبية إلى الملف. إن كانت ما زالت مشتبهاً بها فستظهر في القائمة', d.id)} style={{ ...BTN, padding: '4px 10px', border: '1px solid #cbd5e1', background: '#fff', color: '#334155' }}>↩ استرجاع</button>}
                      </div>
                    );
                  }
                  if (!k) return null;
                  const id = `k${k.saleId}-${k.kind}-${k.otherId}`;
                  return (
                    <div key={id} style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap', borderBottom: '1px solid #eef2f7', padding: '8px 4px', fontSize: 12.5 }}>
                      <span style={{ flex: '1 1 260px' }}>
                        <b>{k.pharmacy}</b> · {k.item} · الكمية {fmt(k.quantity)} · {k.date || 'بلا تاريخ'} · {k.source}
                        <span style={{ display: 'block', color: '#94a3b8', fontSize: 11.5 }}><b style={{ color: '#475569' }}>{k.shared ? 'مكررة، محسوبة للمندوبين (الستوك مرة واحدة)' : 'ليست مكررة (طلبيتان)'}</b> · {KIND_LABEL[k.kind]}{k.by ? ` — أبقاها ${k.by}` : ''}{k.at ? ` في ${k.at.slice(0, 10)}` : ''}</span>
                      </span>
                      {canEdit && <button disabled={!!busy} onClick={() => run(id, 'undo', [{ saleId: k.saleId, kind: k.kind, otherId: k.otherId }], '✓ أُلغي القرار — تعود للقائمة إن بقي الاشتباه')} style={{ ...BTN, padding: '4px 10px', border: '1px solid #cbd5e1', background: '#fff', color: '#334155' }}>↩ تراجع</button>}
                    </div>
                  );
                })
            )
            : shown.length === 0 ? <div style={{ color: 'var(--c-success)', fontSize: 14, fontWeight: 700, padding: 30, textAlign: 'center' }}>✓ لا توجد طلبيات مكررة أو مشتبه بها{kind === 'all' ? '' : ' من هذا النوع'}.</div>
            : <div style={{ display: 'grid', gridTemplateColumns: mobile ? '1fr' : 'repeat(auto-fill, minmax(min(560px, 100%), 1fr))', gap: mobile ? 14 : 10 }}>{shown.slice(0, limit).map((c, i) => {
              const sure = c.level === 'duplicate';
              return (
                <section key={c.key} aria-label={`${i + 1} — ${c.a.pharmacy}`} style={{ background: '#fff', border: '1px solid #cbd5e1', borderRadius: 8, overflow: 'hidden', display: 'flex', flexDirection: 'column', minWidth: 0, opacity: busy === c.key ? 0.55 : 1 }}>
                  <header style={{ display: 'flex', gap: 10, alignItems: 'center', padding: '5px 10px', color: INK }}>
                    <span style={{ color: '#64748b', fontSize: 12, fontWeight: 700 }}>{i + 1}.</span>
                    <b style={{ fontSize: 13, flex: '1 1 0', minWidth: 0 }}>{c.a.pharmacy || c.b.pharmacy || 'صيدلية غير مذكورة'}</b>
                    <span style={{ color: '#64748b', fontSize: 11.5, whiteSpace: 'nowrap' }}>{KIND_LABEL[c.kind]} · <b style={{ color: sure ? '#b42318' : '#475569' }}>{sure ? 'مكررة غالباً' : 'مشتبه بها'}</b></span>
                  </header>
                  <CompareTable c={c} canEdit={canEdit} busy={!!busy} onDelete={side => removeSide(c, side)} />
                  {canEdit && (
                    <div style={{ borderTop: LINE, background: HEAD, padding: 6, marginTop: 'auto', display: 'flex', gap: 6, justifyContent: 'center' }}>
                      {canShare(c.a.rep, c.b.rep) && (
                        <button disabled={!!busy} onClick={() => run(c.key, 'shared', c.lines.map(l => l.keep), 'حُفظ القرار: طلبية واحدة محسوبة للمندوبين، والستوك مرة واحدة')} style={{ ...SMALL, fontSize: 11.5, padding: '3px 8px', flex: '1 1 0', maxWidth: 300, opacity: busy ? 0.6 : 1 }}>
                          مكررة — احسبها للمندوبين
                          <span style={{ display: 'block', fontWeight: 400, fontSize: 10.5, color: '#64748b' }}>الستوك مرة واحدة</span>
                        </button>
                      )}
                      <button disabled={!!busy} onClick={() => run(c.key, 'keep', c.lines.map(l => l.keep), 'حُفظ القرار: ليست مكررة، ولن تظهر هنا مرة أخرى')} style={{ ...SMALL, fontSize: 11.5, padding: '3px 8px', flex: '1 1 0', maxWidth: 300, opacity: busy ? 0.6 : 1 }}>
                        ليست مكررة — احسب الاثنتين
                        <span style={{ display: 'block', fontWeight: 400, fontSize: 10.5, color: '#64748b' }}>{c.kind === 'transit' ? 'كل طلبية وحدها' : c.a.warehouse && c.b.warehouse ? 'الستوك مرتين' : 'بلا مذخر لا تُخصم من الستوك'}</span>
                      </button>
                    </div>
                  )}
                </section>
              );
            })}</div>}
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
          const d = await fetchDuplicates(id, token);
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
