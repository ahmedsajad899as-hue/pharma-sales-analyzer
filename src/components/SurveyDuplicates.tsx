/**
 * «الأسماء المتشابهة» في سيرفي المندوب: بطاقة لكل مجموعة أسماء قد تكون لطبيب أو صيدلية واحدة،
 * تبدأ بما سُجّل اليوم (الأحدث أولاً) وتتحدث وحدها ليُوجَّه المندوب وهو في الميدان.
 * يدمجها الموظف أو يعدّل أسماءها أو يتجاهلها، أو يدمج المكرر دفعة واحدة (SurveySmartMerge). لا شيء يُدمج بلا موافقته.
 */
import { useEffect, useMemo, useRef, useState, type MutableRefObject } from 'react';
import type { Entry } from '../pages/RepFieldSurveyPage';
import { areaKey, compareAreaNames } from '../lib/areaTree';
import { baghdadDay, fmtMeters, fmtShortDate, fmtShortTime, mapsUrl, normName } from '../lib/surveyFormat';
import { findSurveyPairs, groupPairs, pairId, type DupAreaLink, type DupGroup, type DupLevel, type DupPair, type DupScan } from '../lib/surveyDuplicates';
import SurveyDistances from './SurveyDistances';
import SurveySmartMerge from './SurveySmartMerge';
import { SurveyDetail, SurveyName } from './SurveyListRow';

interface Ignored { a: number; b: number; by: string | null; at: string }
export interface DupToast { text: string; bad?: boolean; undo?: () => void }
interface Props {
  entries: Entry[]; links: Record<string, DupAreaLink>; loading: boolean; saving: boolean; headers: () => Record<string, string>; scan: MutableRefObject<DupScan | null>;
  doctorsOf: (pharmacyId: number) => Entry[]; onSaved: () => void; onRefresh: () => Promise<unknown>; onlyRep: string | null; onAllReps: () => void;
  /** card: كل أسماء البطاقة، فما لا يُدمج منها يُحفظ مع الدمج اسماً آخر. apart: أزواجه قبل أن تُقرأ من الخادم */
  onMerge: (ids: number[], card?: number[]) => void; apart: string[]; onApartSaved: () => void; onRename: (e: Entry, name: string) => void; onView: (e: Entry) => void; onEdit: (e: Entry) => void; notify: (t: DupToast | null) => void;
}

const LEVELS: [DupLevel, string, string][] = [['sure', 'شبه مؤكد', 'badge--green'], ['likely', 'محتمل', 'badge--blue'], ['weak', 'ضعيف', 'badge--gray']];
const levelOf = (l: DupLevel) => LEVELS.find(x => x[0] === l)!;
type Period = 'today' | 'yesterday' | 'week' | 'all';
const PERIODS: [Period, string][] = [['today', 'اليوم'], ['yesterday', 'أمس'], ['week', 'آخر 7 أيام'], ['all', 'كل الأيام']];
const REFRESH_MS = 2 * 60 * 1000;
const STEP = 40;
const pause = () => new Promise<void>(r => window.setTimeout(r, 0));

/** لماذا ظهرت البطاقة، وما يدعو للحذر */
function reasons(g: Pick<DupGroup, 'pairs' | 'core'>): { text: string; warn?: boolean }[] {
  const ps = g.pairs.filter(p => g.core.includes(p.a) && g.core.includes(p.b));
  if (!ps.length) return [];
  const some = (f: (p: DupPair) => boolean) => ps.some(f);
  const far = Math.max(...ps.map(p => p.meters));
  return [
    { text: ps.every(p => p.exact) ? 'الاسم نفسه' : 'الاسم متقارب' },
    ...(some(p => p.phone) ? [{ text: 'الهاتف نفسه' }] : []),
    ...(some(p => p.pharmacy) ? [{ text: 'صيدلية مشتركة' }] : []),
    { text: far === 0 ? 'الموقع نفسه' : `بينهما ${fmtMeters(far)}`, warn: far > 1000 },
    ...(some(p => p.areaDiffers) ? [{ text: 'منطقتان مختلفتان', warn: true }] : []),
    ...(some(p => p.specialtyClash) ? [{ text: 'اختصاص مختلف', warn: true }] : []),
    ...(some(p => p.closedDiffers) ? [{ text: 'أحدهما مغلق', warn: true }] : []),
  ];
}

export default function SurveyDuplicates({ entries, links, loading, saving, headers, scan, doctorsOf, onSaved, onRefresh, onlyRep, onAllReps, onMerge, apart, onApartSaved, onRename, onView, onEdit, notify }: Props) {
  const [pairs, setPairs] = useState<DupPair[] | null>(scan.current?.pairs ?? null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (loading) return;
    let alive = true;
    setBusy(true);
    (async () => {
      await pause(); // تظهر «جارٍ المقارنة» قبل بدء الحساب
      if (!alive) return;
      const next = await findSurveyPairs(entries, links, { pause, alive: () => alive, prev: scan.current });
      if (!next || !alive) return;
      scan.current = next;
      setPairs(next.pairs);
      setBusy(false);
    })();
    return () => { alive = false; };
  }, [entries, links, loading, scan]);

  // ── المتجاهَل (محفوظ على الخادم ومشترك بين من يرى السجلين) ──
  const [ignored, setIgnored] = useState<Ignored[] | null>(null);
  const [ignoredError, setIgnoredError] = useState('');
  const [attempt, setAttempt] = useState(0);
  const head = useRef(headers);
  head.current = headers;
  // الطلبات بالتتابع: «تراجع» لا يسبق التجاهل الذي يلغيه
  const chain = useRef<Promise<unknown>>(Promise.resolve());
  const edits = useRef(0);
  // يُقرأ من جديد بعد كل دمج: تجاهل السجل المدموج ينتقل على الخادم إلى السجل الباقي
  useEffect(() => {
    if (saving) return;
    let alive = true;
    setIgnoredError('');
    chain.current.then(async () => {
      const before = edits.current;
      const r = await fetch('/api/rep-field-survey/not-same', { headers: head.current() });
      const j = await r.json().catch(() => ({}));
      if (!r.ok || !j.success) throw new Error(j.message || 'لم يصل رد من الخادم');
      if (!alive) return;
      if (before === edits.current) { setIgnored(j.data.pairs); onApartSaved(); } else setAttempt(n => n + 1); // تجاهل المستخدم غيرها أثناء القراءة
    }).catch(e => { if (alive) setIgnoredError(e.message); });
    return () => { alive = false; };
  }, [attempt, saving, onApartSaved]);
  const send = async (path: string, list: [number, number][]) => {
    const r = await fetch(`/api/rep-field-survey/not-same${path}`, { method: 'POST', headers: head.current(), body: JSON.stringify({ pairs: list }) });
    const j = await r.json().catch(() => ({}));
    if (!r.ok || !j.success) throw new Error(j.message || 'لم يصل رد من الخادم');
  };
  const drop = (list: [number, number][]) => { edits.current++; const k = new Set(list.map(p => pairId(...p))); setIgnored(l => (l ?? []).filter(p => !k.has(pairId(p.a, p.b)))); };
  const add = (list: [number, number][]) => { edits.current++; const at = new Date().toISOString(); setIgnored(l => [...list.map(([a, b]) => ({ a, b, by: 'أنا', at })), ...(l ?? [])]); };
  const restore = (list: [number, number][]) => {
    drop(list);
    notify(null);
    chain.current = chain.current.then(() => send('/restore', list)).catch(e => { add(list); notify({ bad: true, text: `لم يُلغَ التجاهل: ${e.message}` }); });
  };
  const ignore = (list: [number, number][], text: string) => {
    add(list);
    notify({ text, undo: () => restore(list) });
    chain.current = chain.current.then(() => send('', list)).catch(e => { drop(list); notify({ bad: true, text: `لم يُحفظ التجاهل: ${e.message}` }); });
  };

  // ── البطاقات ──
  const byId = useMemo(() => new Map(entries.map(e => [e.id, e])), [entries]);
  const decided = useMemo(() => new Set([...(ignored ?? []).map(p => pairId(p.a, p.b)), ...apart]), [ignored, apart]);
  // البعيد أو المختلف المنطقة يُعدّ اسماً آخر تلقائياً. يُحسب ولا يُحفظ: يعود للمراجعة إن صُحح الموقع أو المنطقة
  const auto = useMemo(() => (pairs ?? []).filter(p => p.apart && byId.has(p.a) && byId.has(p.b) && !decided.has(pairId(p.a, p.b))).sort((x, y) => y.score - x.score), [pairs, byId, decided]);
  const off = useMemo(() => new Set([...decided, ...auto.map(p => pairId(p.a, p.b))]), [decided, auto]);
  const live = useMemo(() => {
    if (!pairs || (!ignored && !ignoredError)) return null;
    // ما دُمج أو حُذف يختفي فوراً قبل انتهاء الحساب الجديد
    return pairs.filter(p => byId.has(p.a) && byId.has(p.b) && !off.has(pairId(p.a, p.b)));
  }, [pairs, ignored, ignoredError, byId, off]);
  const groups = useMemo(() => live && groupPairs(live, id => byId.get(id)!.kind), [live, byId]);
  const pairOf = useMemo(() => new Map((live ?? []).map(p => [pairId(p.a, p.b), p])), [live]);
  const whyOf = (ids: number[]) => reasons({ core: ids, pairs: ids.flatMap((a, i) => ids.slice(i + 1).flatMap(b => pairOf.get(pairId(a, b)) ?? [])) });
  const [smart, setSmart] = useState(false);

  // ── التحديث التلقائي: ما دامت الشاشة ظاهرة، وليس أثناء «إلغاء التكرار الذكي» كي لا تتبدل قائمته ──
  const [checked, setChecked] = useState(() => Date.now());
  const [stale, setStale] = useState(false);
  useEffect(() => {
    if (smart || loading || saving) return;
    let last = Date.now(), running = false, alive = true;
    const check = async () => {
      if (running || document.hidden || Date.now() - last < REFRESH_MS) return;
      running = true;
      try {
        await onRefresh();
        if (alive) { setStale(false); setChecked(Date.now()); setAttempt(n => n + 1); }
      } catch { if (alive) setStale(true); }
      last = Date.now();
      running = false;
    };
    const t = window.setInterval(check, 10000);
    document.addEventListener('visibilitychange', check);
    return () => { alive = false; window.clearInterval(t); document.removeEventListener('visibilitychange', check); };
  }, [smart, loading, saving, onRefresh]);

  // ── متى سُجّل: البطاقة تتبع اليوم الذي سُجّل فيه أحد أسمائها ──
  const [period, setPeriod] = useState<Period>('today');
  const today = baghdadDay(Date.now());
  const inPeriod = (at: string, p: Period) => {
    const ago = today - baghdadDay(at);
    return p === 'all' || (p === 'today' ? ago <= 0 : p === 'yesterday' ? ago === 1 : ago < 7);
  };
  const newest = (g: DupGroup) => Math.max(...g.ids.map(id => Date.parse(byId.get(id)!.createdAt)));

  const [level, setLevel] = useState<DupLevel | 'all' | 'ignored' | 'auto'>('all');
  const listed = level === 'ignored' || level === 'auto'; // قائمة أزواج لا بطاقات، ولا تتبع اليوم
  const [kind, setKind] = useState<'all' | Entry['kind']>('all');
  const [area, setArea] = useState('');
  const [search, setSearch] = useState('');
  const [limit, setLimit] = useState(STEP);
  useEffect(() => { setLimit(STEP); }, [level, kind, area, search, period]);
  const [choice, setChoice] = useState<Record<string, number[]>>({});

  const q = normName(search);
  const fits = (ids: number[]) => {
    const list = ids.flatMap(id => byId.get(id) ?? []);
    return list.length === ids.length && (kind === 'all' || list[0].kind === kind) && (!area || list.some(e => areaKey(e.areaName) === area))
      && (!q || list.some(e => [e.name, e.areaName, e.repName, e.specialty].some(v => v && normName(v).includes(q))));
  };
  const fitting = (groups ?? []).filter(g => fits(g.ids));
  const ofPeriod = (p: Period) => fitting.filter(g => g.ids.some(id => inPeriod(byId.get(id)!.createdAt, p)));
  const inFilter = period === 'all' ? fitting : ofPeriod(period).map(g => ({ g, at: newest(g) })).sort((x, y) => y.at - x.at).map(x => x.g);
  const shown = inFilter.filter(g => level === 'all' || g.level === level);
  const ignoredShown = (ignored ?? []).filter(p => byId.has(p.a) && byId.has(p.b) && fits([p.a, p.b]));
  const autoShown = auto.filter(p => fits([p.a, p.b]));
  const areas = useMemo(() => {
    const m = new Map<string, { name: string; n: number }>();
    for (const g of groups ?? []) if (smart || g.ids.some(id => inPeriod(byId.get(id)!.createdAt, period))) for (const k of new Map(g.ids.map(id => [areaKey(byId.get(id)!.areaName), byId.get(id)!.areaName]))) {
      const x = m.get(k[0]);
      if (x) x.n++; else m.set(k[0], { name: k[1], n: 1 });
    }
    return [...m.entries()].sort((a, b) => compareAreaNames(a[1].name, b[1].name));
  }, [groups, byId, period, today, smart]); // eslint-disable-line react-hooks/exhaustive-deps

  const place = (e: Entry) => [e.areaName, links[e.areaName]?.province].filter(Boolean).join('، ');
  const toggle = (g: DupGroup, id: number) => setChoice(c => {
    const now = c[g.key] ?? g.core;
    return { ...c, [g.key]: now.includes(id) ? now.filter(x => x !== id) : [...now, id] };
  });
  const card = (g: DupGroup) => {
    const picked = (choice[g.key] ?? g.core).filter(id => g.ids.includes(id));
    const [, label, color] = levelOf(g.level);
    // الأكمل اسماً أولاً: هو المقترح في نافذة الدمج
    const merge = () => onMerge([...picked].sort((a, b) => normName(byId.get(b)!.name).length - normName(byId.get(a)!.name).length), g.ids);
    return (
      <div key={g.key} className="rfs-dupe">
        <div className="rfs-dupe-head">
          <span className={`badge ${color}`}>{label}</span>
          <span className="badge badge--gray">{g.kind === 'doctor' ? 'طبيب' : 'صيدلية'}</span>
          {reasons(g).map(r => <span key={r.text} className={`rfs-dupe-why${r.warn ? ' is-warn' : ''}`}>{r.warn ? '⚠ ' : ''}{r.text}</span>)}
        </div>
        {g.ids.map(id => {
          const e = byId.get(id)!;
          const weaker = g.core.includes(id) ? null : levelOf(g.pairs.filter(p => p.a === id || p.b === id)[0].level)[1];
          return (
            <div key={id} className={`rfs-merge-row${picked.includes(id) ? ' is-on' : ''}`}>
              <input type="checkbox" className="rfs-pick" aria-label={`تحديد ${e.name}`} checked={picked.includes(id)} onChange={() => toggle(g, id)} />
              <div className="rfs-dupe-name">
                <b>{e.canEdit ? <SurveyName e={e} onSave={n => onRename(e, n)} /> : e.name}</b>
                {baghdadDay(e.createdAt) >= today && <span className="badge badge--amber rfs-dupe-new">سجّله {e.repName ?? 'مندوب'} اليوم <span dir="ltr">{fmtShortTime(e.createdAt)}</span></span>}
                {weaker && <span className="rfs-dupe-why">تشابهه {weaker}</span>}
                <small>{place(e)} · {e.kind === 'doctor' ? <SurveyDetail e={e} /> : `${doctorsOf(id).length} طبيب قريب`} · {e.repName ?? '—'} · <span dir="ltr">{fmtShortDate(e.createdAt)}</span>{e.phone && <> · <span dir="ltr">{e.phone}</span></>}{e.closedReason && ` · ${e.closedReason}`}</small>
              </div>
              <a href={mapsUrl(e.latitude, e.longitude)} target="_blank" rel="noreferrer">الموقع</a>
              <button type="button" className="btn btn--secondary btn--sm" onClick={() => onView(e)}>تفاصيل</button>
              {e.canEdit && <button type="button" className="btn btn--secondary btn--sm" onClick={() => onEdit(e)}>تعديل</button>}
              {g.ids.length > 2 && <button type="button" className="btn btn--secondary btn--sm" title="اسم آخر: يخرج من هذه البطاقة ولا يُعرض معها مجدداً"
                onClick={() => ignore(g.ids.filter(x => x !== id).map(x => [id, x]), `«${e.name}» لن يظهر مع هذه الأسماء`)}>ليس منهم</button>}
            </div>
          );
        })}
        <SurveyDistances entries={g.ids.map(id => byId.get(id)!)} mapOnly />
        <div className="rfs-dupe-foot">
          <button type="button" className="btn btn--primary btn--sm" disabled={picked.length < 2} onClick={merge}>دمج المحدد ({picked.length})…</button>
          {picked.length > 1 && picked.length < g.ids.length && <span className="rfs-muted">غير المحدد يُعدّ اسماً آخر</span>}
          <button type="button" className="btn btn--secondary btn--sm" onClick={() => ignore(g.pairs.map(p => [p.a, p.b]), `تُجوهلت «${g.ids.slice(0, 3).map(id => byId.get(id)!.name).join('»، «')}»`)}>
            {g.ids.length > 2 ? 'تجاهل: كلها أسماء مختلفة' : 'تجاهل: اسمان مختلفان'}</button>
        </div>
      </div>
    );
  };

  const total = level === 'ignored' ? ignoredShown.length : level === 'auto' ? autoShown.length : shown.length;
  return (
    <section className="card rfs-card">
      <div className="section-title">الأسماء المتشابهة</div>
      <div className="rfs-muted rfs-list-hint">
        كل مجموعة قد تكون لطبيب أو صيدلية واحدة: ادمجها، أو اضغط الاسم لتعديله، أو تجاهلها إن كانت أسماء مختلفة فلا تظهر مجدداً.
        ما بينهما أكثر من 1 كم أو في منطقتين مختلفتين يُعدّ اسمين مختلفين تلقائياً، إلا إذا كان الهاتف نفسه أو المكان نفسه (حتى 150 م) أو اسم الطبيب الثلاثي نفسه.
      </div>
      {onlyRep && <div className="rfs-merge-warn rfs-dupe-note">المقارنة الآن بين أسماء {onlyRep} فقط. <button type="button" className="btn btn--secondary btn--sm" onClick={onAllReps}>قارن كل المندوبين</button></div>}
      {ignoredError && <div className="alert alert--error rfs-dupe-note">تعذّر تحميل المتجاهَل، فقد تظهر أسماء سبق تجاهلها: {ignoredError} <button type="button" className="btn btn--secondary btn--sm" onClick={() => setAttempt(n => n + 1)}>إعادة المحاولة</button></div>}
      <div className="tabs rfs-smart-switch" role="group" aria-label="طريقة المراجعة">
        <button type="button" className={`tab ${smart ? '' : 'tab--active'}`} aria-pressed={!smart} onClick={() => setSmart(false)}>مراجعة يدوية</button>
        <button type="button" className={`tab ${smart ? 'tab--active' : ''}`} aria-pressed={smart} disabled={!!ignoredError} title={ignoredError ? 'يحتاج قائمة المتجاهَل أولاً' : undefined} onClick={() => setSmart(true)}>✨ إلغاء التكرار الذكي</button>
      </div>
      {!smart && <div className="rfs-dupe-when">
        <div className="tabs" role="group" aria-label="وقت التسجيل">
          {PERIODS.map(([k, l]) => (
            <button key={k} type="button" className={`tab ${period === k && !listed ? 'tab--active' : ''}`} aria-pressed={period === k && !listed}
              onClick={() => { setPeriod(k); if (listed) setLevel('all'); }}>{l}{groups ? ` (${ofPeriod(k).length})` : ''}</button>
          ))}
        </div>
        <span className="rfs-muted" role="status">{stale ? '⚠ تعذّر التحديث التلقائي، ستُعاد المحاولة' : <>يتحدث تلقائياً كل دقيقتين · آخر تحديث <span dir="ltr">{fmtShortTime(new Date(checked).toISOString())}</span></>}</span>
      </div>}
      <div className="rfs-filters rfs-dupe-filters">
        {!smart && <div className="tabs" role="group" aria-label="درجة التشابه">
          {([['all', 'الكل', inFilter.length], ...LEVELS.map(([k, l]) => [k, l, inFilter.filter(g => g.level === k).length]), ['ignored', 'المتجاهَلة', ignoredShown.length], ['auto', 'مختلفة تلقائياً', autoShown.length]] as [typeof level, string, number][]).map(([k, l, n]) => (
            <button key={k} type="button" className={`tab ${level === k ? 'tab--active' : ''}`} aria-pressed={level === k} onClick={() => setLevel(k)}>{l} ({n})</button>
          ))}
        </div>}
        <div className="tabs" role="group" aria-label="النوع">
          {([['all', 'الكل'], ['doctor', 'أطباء'], ['pharmacy', 'صيدليات']] as const).map(([k, l]) => (
            <button key={k} type="button" className={`tab ${kind === k ? 'tab--active' : ''}`} aria-pressed={kind === k} onClick={() => setKind(k)}>{l}</button>
          ))}
        </div>
        <select className="form-input" aria-label="المنطقة" value={area} onChange={e => setArea(e.target.value)}>
          <option value="">كل المناطق</option>
          {area && !areas.some(([k]) => k === area) && <option value={area}>{area} (0)</option>}
          {areas.map(([k, a]) => <option key={k} value={k}>{a.name} ({a.n})</option>)}
        </select>
        <input className="form-input" placeholder="بحث بالاسم أو المنطقة أو المندوب…" value={search} onChange={e => setSearch(e.target.value)} />
      </div>

      {!groups ? <div className="empty-row" role="status">جارٍ مقارنة الأسماء…</div> : <>
        {busy && <div className="rfs-muted" role="status">جارٍ تحديث المقارنة…</div>}
        {smart && !ignoredError ? <SurveySmartMerge pairs={live!} byId={byId} different={off} fits={fits} saving={saving || busy} headers={headers} doctorsOf={doctorsOf} why={whyOf}
          onSaved={onSaved} onMerge={onMerge} onIgnore={ignore} notify={notify} /> : <>
        {level === 'ignored'
          ? ignoredShown.slice(0, limit).map(p => (
            <div key={pairId(p.a, p.b)} className="rfs-merge-row rfs-dupe-ignored">
              <div className="rfs-dupe-name">
                <b>{byId.get(p.a)!.name}</b> <span className="rfs-muted">({place(byId.get(p.a)!)})</span> ≠ <b>{byId.get(p.b)!.name}</b> <span className="rfs-muted">({place(byId.get(p.b)!)})</span>
                <small>{[p.by && `تجاهله ${p.by}`, fmtShortDate(p.at)].filter(Boolean).join(' · ')}</small>
              </div>
              <button type="button" className="btn btn--secondary btn--sm" onClick={() => restore([[p.a, p.b]])}>إلغاء التجاهل</button>
            </div>
          ))
          : level === 'auto' ? autoShown.slice(0, limit).map(p => (
            <div key={pairId(p.a, p.b)} className="rfs-merge-row rfs-dupe-ignored">
              <div className="rfs-dupe-name">
                <b>{byId.get(p.a)!.name}</b> <span className="rfs-muted">({place(byId.get(p.a)!)})</span> ≠ <b>{byId.get(p.b)!.name}</b> <span className="rfs-muted">({place(byId.get(p.b)!)})</span>
                <small>{reasons({ core: [p.a, p.b], pairs: [p] }).map(r => r.text).join(' · ')}</small>
              </div>
              <button type="button" className="btn btn--secondary btn--sm" onClick={() => onMerge([p.a, p.b])}>هما واحد: دمج…</button>
            </div>
          ))
          : shown.slice(0, limit).map(card)}
        {total === 0 && !busy && <div className="empty-row">{level === 'ignored' ? 'لا توجد أسماء متجاهَلة.' : level === 'auto' ? 'لا توجد أسماء مختلفة تلقائياً.' : period === 'today' && !fitting.some(g => g.ids.some(id => inPeriod(byId.get(id)!.createdAt, 'today'))) ? 'لا توجد أسماء متشابهة سُجّلت اليوم. ما يُسجَّل الآن يظهر هنا وحده.' : groups.length ? 'لا توجد نتائج بهذا الفلتر.' : 'لا توجد أسماء متشابهة.'}</div>}
        {total > limit && <button type="button" className="btn btn--secondary rfs-dupe-more" onClick={() => setLimit(n => n + STEP)}>عرض المزيد (بقي {total - limit})</button>}
        </>}
      </>}
    </section>
  );
}
