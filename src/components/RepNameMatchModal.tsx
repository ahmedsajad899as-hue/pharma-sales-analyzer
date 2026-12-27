import { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import { usePopupBack } from '../hooks/useBackHandler';

/**
 * مطابقة أسماء المندوبين في ملفات ميركاتو مع حسابات المندوبين — ثلاث قوائم:
 *   • بحاجة قرار: ربط مشكوك بصحته + أسماء لم تُحسم + أسماء بلا صاحب.
 *   • مندوبون بلا ربط: حساب لا يملك أي اسم في الملف (مبيعات ميركاتو عنده صفر).
 *   • كل الأسماء: بحث وتعديل.
 * كل اختيار يُحفظ فوراً مع «تراجع» — بلا زر حفظ في النهاية (2026-12-21).
 */

const API = import.meta.env.VITE_API_URL || '';

interface Suggestion { id: number; name: string; score: number; company?: string | null }
interface Holder { id: number; name: string; company?: string | null }
type Reason = 'orphan' | 'multi' | 'other' | 'different' | 'ignored';
interface Entry {
  raw: string;
  key: string;
  rows?: number;
  status?: 'linked' | 'exact' | 'ask';
  rep?: { id: number; name: string } | null;
  /** اسم الزميل الذي حسم هذا الاسم — null إن كان القرار قرارك أنت */
  by?: string | null;
  /** ربط قائم يبدو خاطئاً (server/lib/repNameAudit.js) ومن تُنسب له مبيعات الاسم الآن */
  reason?: Reason;
  holders?: Holder[];
  suggestions?: Suggestion[];
  /** مندوب سابق — لا يُسأل عنه: حسابه معطّل/محذوف أو استلمه مندوب آخر */
  former?: { name: string; kind: 'disabled' | 'deleted' | 'renamed'; heir: string | null };
}
interface UnlinkedRep { id: number; name: string; company?: string | null; group?: string | null; section?: string | null; roleLabel?: string | null; candidates: { raw: string; key: string; score: number; holder: string | null }[] }
interface FileName { raw: string; key: string; rows: number; holder: string | null }
/** outOfTeam = حساب في شركتك لكنه غير معيَّن تحتك (مثل حساب جديد لم يُعيَّن بعد) */
/** staff = تيم ليدر/مدير/موظف مكتب (ليس مندوباً علمياً) — id سالب إن لم يكن له سجل مندوب بعد */
/** section/group/depth: موضعه في هيكلية المكتب (server/lib/repNamePickerTree.js) — الترتيب يأتي من الخادم */
interface RepOpt { id: number; name: string; company?: string | null; roleLabel?: string | null; outOfTeam?: boolean; staff?: boolean; section?: string; group?: string; depth?: number }

const repLabel = (r: { name: string; company?: string | null }) => r.company ? `${r.name} — ${r.company}` : r.name;

/** تطبيع للبحث: الهمزات والتاء المربوطة والألف المقصورة والتشكيل */
const norm = (t: string) => t.toLowerCase()
  .replace(/[\u064B-\u0652\u0640]/g, '')
  .replace(/[أإآ]/g, 'ا').replace(/ة/g, 'ه').replace(/ى/g, 'ي')
  .replace(/\s+/g, ' ').trim();

const SECTION_ICON: Record<string, string> = {
  'الشركات': '🏢', 'المحافظات': '🗺️', 'مسوقو بغداد': '💊', 'مسوقو المحافظات': '🧭', 'إدارة المكتب': '🏛️',
};

/**
 * قائمة اختيار حساب قابلة للبحث بهيكلية المكتب: الشركات (المدير ← تيم ليدر الكرخ ومندوبوه ←
 * تيم ليدر الرصافة ومندوبوه)، المحافظات (القائد ← مندوبوه)، مسوقو بغداد، مسوقو المحافظات،
 * إدارة المكتب. الترتيب من الخادم كما هو. الحساب المربوط مسبقاً باسم آخر يظهر باهتاً مع الاسم المربوط
 * (يبقى قابلاً للاختيار: قد يُكتب المندوب نفسه بأكثر من صيغة في الملف).
 */
function RepSelect({ reps, value, onChange, withNone, placeholder, linkedBy }: {
  reps: RepOpt[]; value: string; onChange: (v: string) => void; withNone?: boolean; placeholder: string;
  linkedBy?: Map<number, string[]>;
}) {
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState('');
  const [pos, setPos] = useState<{ top: number; left: number; width: number; up: boolean }>({ top: 0, left: 0, width: 0, up: false });
  const btnRef = useRef<HTMLInputElement>(null);
  const boxRef = useRef<HTMLDivElement>(null);

  const selected = value && value !== 'none' ? reps.find(r => String(r.id) === value) : null;
  const shown = value === 'none' ? '🚫 ليس أحد المندوبين — تجاهله' : selected ? repLabel(selected) : placeholder;

  usePopupBack(open, () => { setOpen(false); btnRef.current?.blur(); }, btnRef);
  useEffect(() => {
    if (!open) return;
    const onDown = (ev: MouseEvent) => {
      const t = ev.target as Node;
      if (!boxRef.current?.contains(t) && !btnRef.current?.contains(t)) setOpen(false);
    };
    // القائمة بموضع ثابت — تمرير الحاوية يُبعدها عن الزر فنغلقها
    const onScroll = (ev: Event) => { if (!boxRef.current?.contains(ev.target as Node)) setOpen(false); };
    const onKey = (ev: KeyboardEvent) => { if (ev.key === 'Escape') setOpen(false); };
    document.addEventListener('mousedown', onDown);
    window.addEventListener('scroll', onScroll, true);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDown);
      window.removeEventListener('scroll', onScroll, true);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);

  const openList = () => {
    if (open) return;
    const r = btnRef.current?.getBoundingClientRect();
    if (r) {
      const below = window.innerHeight - r.bottom;
      const up = below < 420 && r.top > below;
      const width = Math.min(Math.max(r.width, 560), window.innerWidth - 16);
      setPos({ top: up ? r.top - 4 : r.bottom + 4, left: Math.max(8, Math.min(r.left, window.innerWidth - width - 8)), width, up });
    }
    setQ('');
    setOpen(true);
  };
  const pick = (v: string) => { onChange(v); setOpen(false); btnRef.current?.blur(); };

  /** أقسام ← مجموعات ← حسابات، بترتيب الخادم. البحث يُبقي رأس القسم/المجموعة لما تبقّى. */
  const groups = useMemo(() => {
    const terms = norm(q).split(' ').filter(Boolean);
    const hit = (r: RepOpt) => {
      if (!terms.length) return true;
      const hay = norm(`${r.name} ${r.company ?? ''} ${r.roleLabel ?? ''} ${r.group ?? ''} ${r.section ?? ''}`);
      return terms.every(t => hay.includes(t));
    };
    const sections: { section: string; groups: { group: string; list: RepOpt[] }[] }[] = [];
    for (const r of reps) {
      if (!hit(r)) continue;
      const sec = r.section || 'حسابات أخرى';
      const grp = r.group || r.company || 'أخرى';
      let S = sections[sections.length - 1];
      if (!S || S.section !== sec) { S = sections.find(x => x.section === sec) ?? (sections.push({ section: sec, groups: [] }), sections[sections.length - 1]); }
      let G = S.groups.find(x => x.group === grp);
      if (!G) { G = { group: grp, list: [] }; S.groups.push(G); }
      G.list.push(r);
    }
    return sections;
  }, [reps, q]);
  const total = groups.reduce((n, S) => n + S.groups.reduce((m, G) => m + G.list.length, 0), 0);

  return (
    <>
      {/* الحقل نفسه للكتابة: اكتب جزءاً من الاسم فتظهر القائمة مفلترة؛ Enter يختار أول نتيجة */}
      <div style={{ flex: 1, minWidth: 160, position: 'relative', display: 'flex' }}>
        <input ref={btnRef} type="text"
          value={open ? q : (selected || value === 'none' ? shown : '')}
          placeholder={open ? '🔍 اكتب الاسم أو الشركة…' : placeholder}
          onFocus={openList}
          onClick={openList}
          onChange={ev => { if (!open) openList(); setQ(ev.target.value); }}
          onKeyDown={ev => {
            if (ev.key === 'Enter') {
              ev.preventDefault();
              const first = groups[0]?.groups[0]?.list[0];
              if (first && q.trim()) pick(String(first.id));
            } else if (ev.key === 'Escape') { setOpen(false); btnRef.current?.blur(); }
          }}
          style={{ flex: 1, width: '100%', padding: '5px 8px', paddingInlineEnd: 22, borderRadius: 6, border: `1px solid ${open ? '#6366f1' : '#cbd5e1'}`, fontSize: 12.5, fontFamily: 'inherit', background: '#fff', outline: 'none', cursor: 'text', boxSizing: 'border-box', color: '#0f172a', textOverflow: 'ellipsis' }} />
        <span style={{ position: 'absolute', insetInlineEnd: 8, top: '50%', transform: 'translateY(-50%)', fontSize: 10, color: '#94a3b8', pointerEvents: 'none' }}>▾</span>
      </div>
      {open && (
        <div ref={boxRef} dir="rtl"
          style={{ position: 'fixed', zIndex: 10100, left: pos.left, width: pos.width, ...(pos.up ? { bottom: window.innerHeight - pos.top } : { top: pos.top }),
            background: '#fff', border: '1px solid #c7d2fe', borderRadius: 10, boxShadow: '0 12px 32px rgba(15,23,42,0.25)', display: 'flex', flexDirection: 'column', maxHeight: 'min(72vh, 620px)' }}>
          <div style={{ overflowY: 'auto', paddingBottom: 4 }}>
            {withNone && <div style={{ ...rowSt, color: '#b45309' }} onClick={() => pick('none')}>🚫 ليس أحد المندوبين — تجاهله</div>}
            {total === 0 && <div style={{ padding: '10px 12px', fontSize: 12, color: '#94a3b8' }}>لا نتائج</div>}
            {groups.map(S => (
              <div key={S.section}>
                <div style={{ position: 'sticky', top: 0, zIndex: 2, background: '#312e81', color: '#fff', padding: '6px 12px', fontSize: 12.5, fontWeight: 800 }}>
                  {SECTION_ICON[S.section] ?? '👥'} {S.section}
                </div>
                {S.groups.map(G => (
                  <div key={G.group}>
                    <div style={{ background: '#eef2ff', padding: '4px 14px', fontSize: 11.5, fontWeight: 800, color: '#3730a3', borderBottom: '1px solid #e0e7ff' }}>
                      {G.group} <span style={{ fontWeight: 600, color: '#818cf8' }}>({G.list.length})</span>
                    </div>
                    {G.list.map(r => {
                      const linked = linkedBy?.get(r.id);
                      const isSel = String(r.id) === value;
                      const head = (r.depth ?? 0) === 0 && !!r.staff;
                      return (
                        <div key={r.id} onClick={() => pick(String(r.id))}
                          title={linked ? `مربوط مسبقاً بـ: ${linked.join('، ')}` : undefined}
                          style={{ ...rowSt, paddingInlineStart: 14 + (r.depth ?? 0) * 22, background: isSel ? '#e0e7ff' : undefined, opacity: linked && !isSel ? 0.45 : 1 }}>
                          {(r.depth ?? 0) > 0 && <span style={{ color: '#cbd5e1' }}>└</span>}
                          <span style={{ fontWeight: isSel || head ? 800 : 600, color: '#0f172a' }}>{r.name}</span>
                          {r.roleLabel && r.roleLabel !== 'مندوب' && <span style={tagSt(head ? '#fef3c7' : '#f1f5f9', head ? '#92400e' : '#475569')}>{r.roleLabel}</span>}
                          {r.outOfTeam === false && <span style={tagSt('#dcfce7', '#166534')}>مندوبك</span>}
                          {linked && <span style={{ marginInlineStart: 'auto', fontSize: 11, color: '#64748b', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', maxWidth: 220 }}>🔗 {linked.join('، ')}</span>}
                        </div>
                      );
                    })}
                  </div>
                ))}
              </div>
            ))}
          </div>
        </div>
      )}
    </>
  );
}

const rowSt: React.CSSProperties = { display: 'flex', alignItems: 'center', gap: 6, padding: '6px 12px', fontSize: 12.5, cursor: 'pointer', color: '#334155' };
const tagSt = (bg: string, fg: string): React.CSSProperties => ({ background: bg, color: fg, borderRadius: 8, padding: '0 6px', fontSize: 10.5, fontWeight: 700, whiteSpace: 'nowrap' });

const REASON: Record<Reason, (e: Entry) => string> = {
  orphan:    e => `مربوط بـ«${e.holders?.[0]?.name}» وهو سجل قديم بلا حساب فعّال — مبيعاته لا تظهر عند أحد`,
  multi:     e => `مبيعاته محسوبة لأكثر من مندوب: ${e.holders?.map(h => h.name).join('، ')}`,
  other:     e => `منسوب الآن لـ«${e.holders?.[0]?.name}» بينما يوجد حساب بهذا الاسم نفسه`,
  different: e => `منسوب الآن لـ«${e.holders?.[0]?.name}» والاسمان مختلفان تماماً`,
  ignored:   () => 'مُتجاهَل سابقاً، بينما يوجد حساب بهذا الاسم',
};
const FORMER: Record<NonNullable<Entry['former']>['kind'], (heir: string | null) => string> = {
  disabled: () => 'مندوب سابق — حسابه معطّل',
  deleted:  () => 'مندوب سابق — بلا حساب',
  renamed:  heir => `مندوب سابق — استلم حسابه ${heir ?? 'مندوب آخر'}`,
};
type Tab = 'todo' | 'reps' | 'all';
interface Toast { text: string; undo?: () => void; bad?: boolean }

export default function RepNameMatchModal({ token, fileIds, onClose, onSaved }: {
  token: string;
  fileIds: number[];
  onClose: () => void;
  onSaved?: (msg: string) => void;
}) {
  const [loading, setLoading] = useState(true);
  const [error, setError]     = useState('');
  const [pending, setPending]       = useState<Entry[]>([]);
  const [suspicious, setSuspicious] = useState<Entry[]>([]);
  const [resolved, setResolved]     = useState<Entry[]>([]);
  const [unrelated, setUnrelated]   = useState<Entry[]>([]);
  const [unlinked, setUnlinked]     = useState<UnlinkedRep[]>([]);
  const [fileNames, setFileNames]   = useState<FileName[]>([]);
  const [reps, setReps]             = useState<RepOpt[]>([]);
  const [tab, setTab]     = useState<Tab>('todo');
  const [q, setQ]         = useState('');
  const [busy, setBusy]   = useState<string | null>(null);
  const [toast, setToast] = useState<Toast | null>(null);
  const [editing, setEditing] = useState<string | null>(null);
  // المطابقة يحسمها موظف المكتب وحده (server/lib/repNameResolver.js) — غيره يرى المحسوم فقط.
  const [readOnly, setReadOnly] = useState(false);
  const savedCount = useRef(0);
  const loadSeq = useRef(0);

  const idsKey = fileIds.join(',');
  const load = useCallback(async () => {
    const seq = ++loadSeq.current;
    setError('');
    try {
      // X-Heavy-Fresh: الرد مخبّأ على الخادم — بدونه تظهر قائمة قديمة لا تحوي آخر الأسماء
      const r = await fetch(`${API}/api/scientific-reps/rep-names/check?fileIds=${idsKey}`, { headers: { Authorization: `Bearer ${token}`, 'X-Heavy-Fresh': '1' } });
      const j = await r.json();
      if (!r.ok || !j.success) throw new Error(j.error || 'تعذّر فحص الأسماء');
      if (seq !== loadSeq.current) return;
      const d = j.data ?? {};
      setPending(d.pending ?? []); setSuspicious(d.suspicious ?? []); setResolved(d.resolved ?? []);
      setUnrelated(d.unrelated ?? []); setUnlinked(d.unlinked ?? []); setFileNames(d.fileNames ?? []);
      setReps(d.reps ?? []); setReadOnly(!!d.readOnly);
      if (d.readOnly) setTab('all');
    } catch (e) {
      if (seq === loadSeq.current) setError(e instanceof Error ? e.message : 'خطأ');
    } finally {
      if (seq === loadSeq.current) setLoading(false);
    }
  }, [token, idsKey]);
  useEffect(() => { setLoading(true); load(); }, [load]);

  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(() => setToast(null), 9000);
    return () => clearTimeout(t);
  }, [toast]);

  const todo = useMemo(() => [...suspicious, ...pending, ...unrelated], [suspicious, pending, unrelated]);
  const all  = useMemo(() => [...todo, ...resolved].sort((a, b) => a.raw.localeCompare(b.raw, 'ar')), [todo, resolved]);
  const nameOf = (id: number) => reps.find(r => r.id === id)?.name ?? unlinked.find(r => r.id === id)?.name ?? '';

  /** الحساب ← أسماء الملف المنسوبة له، لتظهر بجانبه في قائمة الاختيار */
  const linkedBy = useMemo(() => {
    const m = new Map<number, string[]>();
    const add = (id: number, raw: string) => { const l = m.get(id); if (l) l.push(raw); else m.set(id, [raw]); };
    for (const e of resolved) if (e.rep && !e.former) add(e.rep.id, e.raw);
    for (const e of suspicious) for (const h of e.holders ?? []) add(h.id, e.raw);
    return m;
  }, [resolved, suspicious]);

  /** القرار الحالي للاسم (للتراجع): معرّف مندوب، null = متجاهَل، undefined = بلا قرار محفوظ */
  const currentOf = (key: string): number | null | undefined => {
    const s = suspicious.find(e => e.key === key);
    if (s) return s.reason === 'ignored' ? null : s.holders?.length === 1 ? s.holders[0].id : undefined;
    const r = resolved.find(e => e.key === key);
    if (r?.former && !r.rep) return undefined;
    return r?.status === 'linked' ? (r.rep?.id ?? null) : undefined;
  };

  const request = async (path: string, init: RequestInit) => {
    const r = await fetch(`${API}/api/scientific-reps/rep-names${path}`, { ...init, headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` } });
    const j = await r.json().catch(() => ({}));
    if (!r.ok || !j.success) throw new Error(j.error || 'فشل الحفظ');
  };
  const put = (raw: string, repId: number | null) => request('', { method: 'POST', body: JSON.stringify({ links: [{ fromName: raw, scientificRepId: repId }] }) });
  const del = (key: string) => request(`/${encodeURIComponent(key)}`, { method: 'DELETE' });

  const run = async (key: string, action: () => Promise<void>, done: Toast) => {
    if (busy) return;
    setBusy(key); setToast(null);
    try {
      await action();
      savedCount.current++;
      setEditing(null);
      await load();
      setToast(done);
    } catch (e) {
      setToast({ text: `⚠️ ${e instanceof Error ? e.message : 'فشل الحفظ'}`, bad: true });
    } finally { setBusy(null); }
  };
  const runRef = useRef(run);
  runRef.current = run;

  const assign = (raw: string, key: string, repId: number | null) => {
    const before = currentOf(key);
    run(key, () => put(raw, repId), {
      text: repId === null ? `تم تجاهل «${raw}»` : `✓ «${raw}» ← ${nameOf(repId)}`,
      undo: () => runRef.current(key, () => (before === undefined ? del(key) : put(raw, before)), { text: `↩ أُعيد «${raw}» كما كان` }),
    });
  };

  const close = () => {
    if (savedCount.current > 0) {
      window.dispatchEvent(new CustomEvent('report-data-changed'));
      onSaved?.(`تم حفظ ${savedCount.current} تعديل في مطابقة الأسماء.`);
    }
    onClose();
  };

  const terms = norm(q).split(' ').filter(Boolean);
  const hit = (...t: (string | null | undefined)[]) => { const hay = norm(t.filter(Boolean).join(' ')); return terms.every(x => hay.includes(x)); };

  const nameRow = (e: Entry) => {
    const inTodo = !!e.reason || e.status !== 'linked' && e.status !== 'exact';
    const open = inTodo || editing === e.key;
    const holder = e.holders?.length === 1 && e.reason !== 'orphan' ? e.holders[0] : null;
    return (
      <div key={e.key} style={{ ...card, ...(e.reason ? cardWarn : null), opacity: busy === e.key ? 0.5 : 1 }}>
        <div style={line}>
          <b style={{ fontSize: 14, color: '#0f172a' }}>{e.raw}</b>
          {!!e.rows && <span style={{ fontSize: 11, color: '#94a3b8' }}>{e.rows} سطر</span>}
          {!inTodo && (
            <>
              <span style={{ color: '#cbd5e1' }}>←</span>
              <span style={{ fontSize: 13, color: e.rep && !e.former ? '#166534' : '#94a3b8' }}>{e.former ? FORMER[e.former.kind](e.former.heir) : e.rep ? e.rep.name : 'مُتجاهَل'}</span>
              <span style={{ marginInlineStart: 'auto', fontSize: 11, color: '#94a3b8' }}>
                {e.status === 'exact' ? 'تطابق تام' : e.by ? `أكّده ${e.by}` : ''}
              </span>
              {/* الاسم المطابق حرفياً يُنسب لصاحبه دائماً فلا يُعدَّل */}
              {e.status === 'linked' && !readOnly && (
                <button style={smallBtn} onClick={() => setEditing(open ? null : e.key)}>{open ? 'إلغاء' : '✎ تغيير'}</button>
              )}
            </>
          )}
        </div>
        {e.reason && <div style={{ fontSize: 12, color: '#b45309', marginTop: 4 }}>⚠️ {REASON[e.reason](e)}</div>}
        {open && !readOnly && (
          <div style={{ ...line, marginTop: 8 }}>
            {holder && <button disabled={!!busy} style={okChip} onClick={() => assign(e.raw, e.key, holder.id)}>✓ الربط صحيح ({holder.name})</button>}
            {(e.suggestions ?? []).map(s => (
              <button key={s.id} disabled={!!busy} style={chipBtn} onClick={() => assign(e.raw, e.key, s.id)}>{repLabel(s)}</button>
            ))}
            <button disabled={!!busy} style={smallBtn} title="لا تنسب مبيعاته لأحد ولا تسأل عنه ثانيةً" onClick={() => assign(e.raw, e.key, null)}>
              {e.reason === 'ignored' ? '✓ التجاهل صحيح' : '🚫 ليس مندوباً'}
            </button>
            <RepSelect reps={reps} linkedBy={linkedBy} value="" placeholder="🔍 اختر مندوباً آخر…"
              onChange={v => { if (v) assign(e.raw, e.key, Number(v)); }} />
          </div>
        )}
      </div>
    );
  };

  /** أسماء الملف كخيارات لقائمة البحث: بلا صاحب أولاً */
  const nameOpts = useMemo<RepOpt[]>(() => fileNames
    .map((n, i) => ({ id: i + 1, name: n.raw, section: 'أسماء الملف', group: n.holder ? 'منسوبة لغيره' : 'بلا صاحب' }))
    .sort((a, b) => (a.group === 'بلا صاحب' ? 0 : 1) - (b.group === 'بلا صاحب' ? 0 : 1)), [fileNames]);
  const nameHolders = useMemo(() => new Map(fileNames.flatMap((n, i) => (n.holder ? [[i + 1, [n.holder]] as [number, string[]]] : []))), [fileNames]);

  const repRow = (r: UnlinkedRep) => (
    <div key={r.id} style={{ ...card, opacity: busy && r.candidates.some(c => c.key === busy) ? 0.5 : 1 }}>
      <div style={line}>
        <b style={{ fontSize: 14, color: '#0f172a' }}>{r.name}</b>
        <span style={{ fontSize: 11, color: '#94a3b8' }}>{[r.roleLabel !== 'مندوب' && r.roleLabel, r.group || r.company].filter(Boolean).join(' · ')}</span>
      </div>
      <div style={{ ...line, marginTop: 8 }}>
        {r.candidates.map(c => (
          <button key={c.key} disabled={!!busy} style={chipBtn} title={c.holder ? `منسوب الآن لـ${c.holder} — اختياره ينقله` : undefined}
            onClick={() => assign(c.raw, c.key, r.id)}>
            {c.raw}{c.holder && <span style={{ color: '#b45309', fontWeight: 500 }}> (الآن لـ{c.holder})</span>}
          </button>
        ))}
        <RepSelect reps={nameOpts} linkedBy={nameHolders} value="" placeholder="🔍 اختر اسمه في الملف…"
          onChange={v => { const n = fileNames[Number(v) - 1]; if (n) assign(n.raw, n.key, r.id); }} />
      </div>
    </div>
  );

  const reps1 = unlinked.filter(r => r.candidates.length > 0 && hit(r.name, r.company, r.group, r.section));
  const reps2 = unlinked.filter(r => r.candidates.length === 0 && hit(r.name, r.company, r.group, r.section));
  const todoShown = todo.filter(e => hit(e.raw, ...(e.holders ?? []).map(h => h.name)));
  const allShown = all.filter(e => hit(e.raw, e.rep?.name, ...(e.holders ?? []).map(h => h.name)));
  const tabs: [Tab, string, number][] = readOnly ? [] : [['todo', 'بحاجة قرار', todo.length], ['reps', 'مندوبون بلا ربط', unlinked.length], ['all', 'كل الأسماء', all.length]];

  return (
    <div style={overlay}>
      <div style={panel} dir="rtl">
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 10 }}>
          <h3 style={{ margin: 0, fontSize: 17, fontWeight: 800, color: '#1e293b' }}>🔗 مطابقة أسماء المندوبين (ميركاتو)</h3>
          <button onClick={close} style={xBtn} aria-label="إغلاق">✕</button>
        </div>
        {readOnly && <div style={note}>🔒 مطابقة الأسماء يحسمها موظف المكتب (من يرفع الملفات) — هنا للعرض فقط.</div>}

        {loading ? (
          <div style={{ padding: 40, textAlign: 'center', color: '#94a3b8', fontSize: 13 }}>⏳ جاري فحص الأسماء…</div>
        ) : (
          <>
            <div style={{ ...line, marginBottom: 8 }}>
              {tabs.map(([id, label, n]) => (
                <button key={id} onClick={() => setTab(id)} style={{ ...tabBtn, ...(tab === id ? tabOn : null) }}>
                  {label} <span style={{ opacity: 0.75 }}>({n})</span>
                </button>
              ))}
              <input value={q} onChange={ev => setQ(ev.target.value)} placeholder="🔍 بحث بالاسم…"
                style={{ flex: 1, minWidth: 140, padding: '7px 10px', borderRadius: 8, border: '1px solid #cbd5e1', fontSize: 13, fontFamily: 'inherit', background: '#fff', color: '#0f172a' }} />
            </div>
            {!readOnly && (
              <p style={{ margin: '0 0 10px', fontSize: 12, color: '#64748b' }}>
                {tab === 'reps' ? 'هؤلاء بلا أي اسم في الملف، فمبيعات ميركاتو عندهم صفر. اضغط اسم المندوب كما هو مكتوب في الملف.'
                  : 'اضغط المندوب الصحيح — يُحفظ فوراً لكل المكتب، ويمكنك التراجع.'}
              </p>
            )}
            <div style={{ flex: 1, minHeight: 0, overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: 8 }}>
              {tab === 'todo' && (todoShown.length ? todoShown.map(nameRow)
                : <div style={empty}>{q ? 'لا نتائج' : `✅ كل أسماء الملف محسومة.${unlinked.length ? ' راجع «مندوبون بلا ربط».' : ''}`}</div>)}
              {tab === 'reps' && (
                <>
                  {reps1.map(repRow)}
                  {reps2.length > 0 && (
                    <details open={reps1.length === 0 || !!q}>
                      <summary style={{ cursor: 'pointer', fontSize: 12.5, fontWeight: 700, color: '#64748b', padding: '6px 0' }}>
                        {reps2.length} مندوب لا يوجد في الملف اسم يشبه اسمه
                      </summary>
                      <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>{reps2.map(repRow)}</div>
                    </details>
                  )}
                  {reps1.length + reps2.length === 0 && <div style={empty}>{q ? 'لا نتائج' : '✅ كل المندوبين لهم اسم في الملف.'}</div>}
                </>
              )}
              {tab === 'all' && (allShown.length ? allShown.map(nameRow) : <div style={empty}>لا نتائج</div>)}
            </div>
          </>
        )}

        {error && <div style={errBox}>⚠️ {error}</div>}
        <div style={{ ...line, marginTop: 12, minHeight: 38 }}>
          {busy && <span style={{ fontSize: 12.5, color: '#64748b' }}>⏳ جاري الحفظ…</span>}
          {toast && !busy && (
            <span style={{ fontSize: 13, fontWeight: 700, color: toast.bad ? '#b91c1c' : '#166534' }}>
              {toast.text} {toast.undo && <button style={smallBtn} onClick={toast.undo}>↩ تراجع</button>}
            </span>
          )}
          <button onClick={close} style={{ ...cancelBtn, marginInlineStart: 'auto' }}>إغلاق</button>
        </div>
      </div>
    </div>
  );
}

// ── styles ──
const overlay: React.CSSProperties = { position: 'fixed', inset: 0, background: 'rgba(15,23,42,0.6)', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 10050, padding: 12 };
const panel: React.CSSProperties = { background: '#fff', borderRadius: 16, padding: 18, width: '100%', maxWidth: 820, height: 'min(92vh, 820px)', display: 'flex', flexDirection: 'column', boxShadow: '0 20px 60px rgba(0,0,0,0.35)', boxSizing: 'border-box' };
const line: React.CSSProperties = { display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 8 };
const xBtn: React.CSSProperties = { background: 'none', border: 'none', fontSize: 19, color: '#94a3b8', cursor: 'pointer', lineHeight: 1 };
const card: React.CSSProperties = { border: '1px solid #e2e8f0', borderRadius: 10, padding: '9px 12px', background: '#f8fafc', flexShrink: 0 };
const cardWarn: React.CSSProperties = { borderColor: '#fcd34d', background: '#fffbeb' };
const note: React.CSSProperties = { margin: '0 0 12px', padding: '10px 14px', background: '#eff6ff', border: '1px solid #bfdbfe', borderRadius: 10, color: '#1e40af', fontSize: 12.5, fontWeight: 700 };
const empty: React.CSSProperties = { padding: '28px 14px', textAlign: 'center', color: '#64748b', fontSize: 13, fontWeight: 600 };
const tabBtn: React.CSSProperties = { border: '1px solid #cbd5e1', background: '#fff', borderRadius: 8, padding: '7px 12px', fontSize: 12.5, fontWeight: 700, color: '#475569', cursor: 'pointer', fontFamily: 'inherit' };
const tabOn: React.CSSProperties = { background: '#4f46e5', borderColor: '#4f46e5', color: '#fff' };
const chipBtn: React.CSSProperties = { border: '1px solid #a5b4fc', background: '#eef2ff', color: '#3730a3', borderRadius: 8, padding: '5px 10px', fontSize: 12.5, fontWeight: 700, cursor: 'pointer', fontFamily: 'inherit' };
const okChip: React.CSSProperties = { ...chipBtn, borderColor: '#86efac', background: '#f0fdf4', color: '#166534' };
const smallBtn: React.CSSProperties = { border: '1px solid #cbd5e1', background: '#fff', borderRadius: 7, padding: '3px 9px', fontSize: 12, fontWeight: 700, color: '#4f46e5', cursor: 'pointer', fontFamily: 'inherit' };
const errBox: React.CSSProperties = { marginTop: 10, padding: '8px 12px', background: '#fef2f2', border: '1px solid #fecaca', borderRadius: 8, color: '#b91c1c', fontSize: 12.5 };
const cancelBtn: React.CSSProperties = { border: '1px solid #cbd5e1', background: '#fff', borderRadius: 10, padding: '9px 16px', fontSize: 13, fontWeight: 700, color: '#475569', cursor: 'pointer', fontFamily: 'inherit' };
