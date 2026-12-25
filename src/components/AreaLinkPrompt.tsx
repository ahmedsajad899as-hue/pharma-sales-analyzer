// ════════════════════════════════════════════════════════════════════════════
// AreaLinkPrompt — «مناطق جديدة في ملفك»: ملف المبيعات لا يُنشئ منطقة، فالاسم غير
// المعروف يُسأل عنه من رفع الملف ليربطه بمنطقة موجودة (server/lib/saleAreaLink.js).
//   • AreaLinkPrompt: على مستوى App — يفتح وحده عند وجود اسم لم يُعرض في هذه الجلسة
//     (بعد الرفع اليدوي، أو مجلد المبيعات، أو رفعة وصلت من تليجرام).
//   • AreaLinkBanner: شريط في صفحة الرفع يبقى حتى تُربط كل الأسماء.
// ════════════════════════════════════════════════════════════════════════════
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

const API = import.meta.env.VITE_API_URL || '';
const CHECK = 'area-link-check', OPEN = 'area-link-open', COUNT = 'area-link-count';
/** بعد أي حفظ مبيعات: أعد الفحص. */
export const checkNewAreas = () => window.dispatchEvent(new Event(CHECK));

export interface AreaOpt { id: number; name: string; province: string | null; provinceId?: number | null }
export interface Pending {
  id: number; name: string; provinceId: number | null; province: string | null; rows: number;
  uploaders?: string[]; files: string[]; customers: string[]; reps: string[]; suggestions: AreaOpt[]; center: { id: number; name: string } | null;
}
export interface Done { logId: number; areaName: string; moved: number }

const norm = (s: string) => s.replace(/[أإآ]/g, 'ا').replace(/ة/g, 'ه').replace(/ى/g, 'ي').replace(/(^|\s)ال/g, '$1').replace(/\s+/g, ' ').trim();
const num = (n: number) => n.toLocaleString('en-US');
const SEEN = 'area-link-seen';
const readSeen = (): number[] => { try { return JSON.parse(sessionStorage.getItem(SEEN) || '[]'); } catch { return []; } };
let lastCount = 0;

export const AREA_LINK_CSS = `
.alp-back { position: fixed; inset: 0; z-index: 10200; background: rgba(15,30,53,.5); display: flex; align-items: center; justify-content: center; padding: 16px; }
.alp { width: min(680px, 100%); max-height: min(86dvh, 760px); display: flex; flex-direction: column; background: #fff; border-radius: 14px; box-shadow: 0 20px 50px rgba(15,30,53,.28); color: var(--c-text-primary); }
.alp-head { padding: 18px 20px 12px; border-bottom: 1px solid var(--c-border-light); }
.alp-head h3 { margin: 0 0 4px; font-size: 17px; font-weight: 700; }
.alp-head p { margin: 0; font-size: 13px; line-height: 1.7; color: var(--c-text-secondary); }
.alp-body { overflow-y: auto; padding: 0 20px; flex: 1; min-height: 0; }
.alp-row { padding: 14px 0; border-bottom: 1px solid var(--c-border-light); }
.alp-row:last-child { border-bottom: 0; }
.alp-title { display: flex; align-items: baseline; gap: 8px; flex-wrap: wrap; }
.alp-title b { font-size: 15px; }
.alp-title span, .alp-hint { font-size: 12.5px; color: var(--c-text-secondary); }
.alp-hint { margin-top: 2px; line-height: 1.6; }
.alp-opts { display: flex; flex-wrap: wrap; gap: 6px; margin-top: 10px; }
.alp button { font: inherit; }
.alp-opt { min-height: 34px; padding: 5px 12px; border: 1px solid var(--c-border); border-radius: 8px; background: #fff; font-size: 13px !important; font-weight: 600 !important; color: var(--c-text-primary); cursor: pointer; }
.alp-opt small { font-weight: 400; color: var(--c-text-secondary); margin-inline-start: 5px; }
.alp-opt:hover { border-color: var(--c-accent); background: var(--c-accent-light); }
.alp-opt:disabled { opacity: .5; cursor: default; }
.alp-search { width: 100%; box-sizing: border-box; height: 38px; margin-top: 8px; padding: 0 12px; border: 1px solid var(--c-border); border-radius: 8px; font: inherit; font-size: 14px; background: #fff; color: inherit; }
.alp-opt:focus-visible, .alp-search:focus-visible, .alp-link:focus-visible, .alp-later:focus-visible { outline: 2px solid var(--c-accent); outline-offset: 1px; }
.alp-done { display: flex; align-items: center; justify-content: space-between; gap: 10px; font-size: 13.5px; color: var(--c-success); }
.alp-link { border: 0; background: none; color: var(--c-accent); font-size: 13px !important; font-weight: 600 !important; cursor: pointer; padding: 6px; }
.alp-err { margin-top: 8px; font-size: 13px; color: var(--c-danger); }
.alp-foot { display: flex; align-items: center; justify-content: space-between; gap: 12px; padding: 12px 20px; border-top: 1px solid var(--c-border-light); font-size: 12.5px; color: var(--c-text-secondary); }
.alp-later { height: 38px; padding: 0 18px; border: 0; border-radius: 8px; background: var(--c-accent); color: #fff; font-size: 13.5px !important; font-weight: 700 !important; cursor: pointer; white-space: nowrap; }
.alp-banner { display: flex; align-items: center; justify-content: space-between; gap: 10px; flex-wrap: wrap; margin-bottom: 10px; padding: 10px 14px; border: 1px solid #fde68a; border-radius: 10px; background: #fffbeb; color: #78350f; font-size: 13px; font-weight: 600; }
.alp-banner button { height: 34px; padding: 0 14px; border: 0; border-radius: 8px; background: #92400e; color: #fff; font: inherit; font-weight: 700; cursor: pointer; }
`;

export function AreaLinkRow({ p, areas, done, busy, error, onPick, onUndo }: {
  p: Pending; areas: AreaOpt[]; done?: Done; busy: boolean; error?: string; onPick: (areaId: number) => void; onUndo: () => void;
}) {
  const [q, setQ] = useState('');
  const found = useMemo(() => {
    const t = norm(q);
    if (!t) return [];
    const rank = (a: AreaOpt) => (p.provinceId != null && a.provinceId !== p.provinceId ? 10 : 0) + (norm(a.name) === t ? 0 : norm(a.name).startsWith(t) ? 1 : 2);
    return areas.filter(a => norm(a.name).includes(t)).sort((a, b) => rank(a) - rank(b)).slice(0, 8);
  }, [q, areas, p.provinceId]);
  if (done) {
    return (
      <div className="alp-row"><div className="alp-done">
        <span>«{p.name}» صارت «{done.areaName}» ({num(done.moved)} صف)</span>
        <button className="alp-link" disabled={busy} onClick={onUndo}>تراجع</button>
      </div>{error && <div className="alp-err" role="alert">{error}</div>}</div>
    );
  }
  const list = q.trim() ? found : p.suggestions;
  return (
    <div className="alp-row">
      <div className="alp-title"><b>{p.name}</b><span>{[p.province, `${num(p.rows)} صف`].filter(Boolean).join(' · ')}</span></div>
      <div className="alp-hint">
        {p.customers.length > 0 && <div>صيدليات: {p.customers.join('، ')}</div>}
        {!!p.uploaders?.length && <div>رفعه: {p.uploaders.join('، ')}{p.files.length > 0 && ` · ${p.files.join('، ')}`}</div>}
        {p.reps.length > 0 && <div>المندوب: {p.reps.join('، ')}</div>}
      </div>
      <input className="alp-search" value={q} onChange={e => setQ(e.target.value)} aria-label={`ابحث عن المنطقة الصحيحة لـ ${p.name}`}
        placeholder={p.suggestions.length ? 'اختر من المقترح، أو ابحث عن منطقة أخرى' : 'ابحث عن المنطقة الصحيحة'} />
      <div className="alp-opts">
        {list.map(a => (
          <button key={a.id} className="alp-opt" disabled={busy} onClick={() => onPick(a.id)}>{a.name}{a.province && a.province !== a.name && <small>{a.province}</small>}</button>
        ))}
        {!q.trim() && p.center && !list.some(a => a.id === p.center!.id) && (
          <button className="alp-opt" disabled={busy} onClick={() => onPick(p.center!.id)}>{p.center.name}<small>اسم المحافظة</small></button>
        )}
        {q.trim() && !found.length && <span className="alp-hint">لا توجد منطقة بهذا الاسم. جرّب جزءاً منه، أو اتركه لاحقاً واطلب إضافتها من السوبر أدمن.</span>}
      </div>
      {error && <div className="alp-err" role="alert">{error}</div>}
    </div>
  );
}

export default function AreaLinkPrompt({ token }: { token: string }) {
  const [data, setData] = useState<{ pending: Pending[]; areas: AreaOpt[] } | null>(null);
  const [open, setOpen] = useState(false);
  const [done, setDone] = useState<Record<number, Done>>({});
  const [errors, setErrors] = useState<Record<number, string>>({});
  const [busy, setBusy] = useState(false);
  const openRef = useRef(false); openRef.current = open;
  const headers = useMemo(() => ({ Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }), [token]);

  const load = useCallback(async (force = false) => {
    if (openRef.current && !force) return; // لا تُبدَّل القائمة تحت يد المستخدم
    try {
      const res = await fetch(`${API}/api/sales/pending-areas`, { headers });
      if (!res.ok) return;
      const j = await res.json();
      const pending: Pending[] = j.data?.pending ?? [];
      setData({ pending, areas: j.data?.areas ?? [] }); setDone({}); setErrors({});
      lastCount = pending.length;
      window.dispatchEvent(new Event(COUNT));
      const seen = readSeen();
      if (pending.length && (force || pending.some(p => !seen.includes(p.id)))) setOpen(true);
    } catch { /* يُعاد مع الفحص التالي */ }
  }, [headers]);

  useEffect(() => {
    let t = window.setTimeout(() => void load(), 1200);
    const onCheck = () => { window.clearTimeout(t); t = window.setTimeout(() => void load(), 400); };
    const onOpen = () => void load(true);
    window.addEventListener(CHECK, onCheck); window.addEventListener(OPEN, onOpen);
    return () => { window.clearTimeout(t); window.removeEventListener(CHECK, onCheck); window.removeEventListener(OPEN, onOpen); };
  }, [load]);

  const close = useCallback(() => {
    if (data) try { sessionStorage.setItem(SEEN, JSON.stringify([...new Set([...readSeen(), ...data.pending.map(p => p.id)])])); } catch { /* خاص */ }
    setOpen(false);
    if (Object.keys(done).length) window.dispatchEvent(new CustomEvent('report-data-changed'));
  }, [data, done]);
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') close(); };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [open, close]);

  const call = async (id: number, url: string, body: unknown, ok: (d: any) => void) => {
    setBusy(true); setErrors(e => ({ ...e, [id]: '' }));
    try {
      const res = await fetch(`${API}${url}`, { method: 'POST', headers, body: JSON.stringify(body) });
      const j = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(j.error || 'تعذّر الحفظ. أعد المحاولة.');
      ok(j.data);
      window.dispatchEvent(new Event(COUNT));
    } catch (e: any) {
      setErrors(x => ({ ...x, [id]: e instanceof TypeError ? 'لا يوجد اتصال بالخادم. أعد المحاولة.' : e.message }));
    } finally { setBusy(false); }
  };

  if (!open || !data?.pending.length) return null;
  const left = data.pending.length - Object.keys(done).length;
  return (
    <div className="alp-back" dir="rtl">
      <style>{AREA_LINK_CSS}</style>
      <div className="alp" role="dialog" aria-modal="true" aria-labelledby="alp-title">
        <div className="alp-head">
          <h3 id="alp-title">مناطق جديدة في ملفك</h3>
          <p>هذه الأسماء غير موجودة عندنا. اختر المنطقة الصحيحة لكل اسم، وسيُعرف وحده في الملفات القادمة.</p>
        </div>
        <div className="alp-body">
          {data.pending.map(p => (
            <AreaLinkRow key={p.id} p={p} areas={data.areas} done={done[p.id]} busy={busy} error={errors[p.id]}
              onPick={areaId => void call(p.id, `/api/sales/pending-areas/${p.id}/link`, { areaId }, d => { setDone(x => ({ ...x, [p.id]: d })); lastCount = Math.max(0, lastCount - 1); })}
              onUndo={() => void call(p.id, `/api/sales/pending-areas/undo/${done[p.id].logId}`, {}, () => { setDone(({ [p.id]: _, ...x }) => x); lastCount++; })} />
          ))}
        </div>
        <div className="alp-foot">
          <span>{left ? 'مبيعاتها محفوظة، لكنها لا تظهر تحت منطقتها قبل الربط.' : 'رُبطت كل الأسماء.'}</span>
          <button className="alp-later" onClick={close}>{left ? 'لاحقاً' : 'تم'}</button>
        </div>
      </div>
    </div>
  );
}

export function AreaLinkBanner() {
  const [n, setN] = useState(lastCount);
  useEffect(() => {
    const on = () => setN(lastCount);
    on(); window.addEventListener(COUNT, on);
    return () => window.removeEventListener(COUNT, on);
  }, []);
  if (!n) return null;
  return (
    <div className="alp-banner" dir="rtl">
      <style>{AREA_LINK_CSS}</style>
      <span>{n === 1 ? 'منطقة جديدة واحدة' : n === 2 ? 'منطقتان جديدتان' : n <= 10 ? `${n} مناطق جديدة` : `${n} منطقة جديدة`} في ملفاتك تنتظر الربط</span>
      <button onClick={() => window.dispatchEvent(new Event(OPEN))}>ربط الآن</button>
    </div>
  );
}
