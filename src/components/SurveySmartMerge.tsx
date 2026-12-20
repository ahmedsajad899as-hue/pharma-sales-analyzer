/**
 * «إلغاء التكرار الذكي» داخل «الأسماء المتشابهة»: يقترح المكرر جاهزاً بنتيجته النهائية (الموقع والهاتف الأحدث،
 * والملاحظات مجموعة)، ويعرض غير المؤكد على الذكاء، ثم يدمج ما حدده المستخدم دفعة واحدة مع التراجع عنها كلها.
 */
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import type { Entry } from '../pages/RepFieldSurveyPage';
import { fmtMeters, fmtShortDate, fmtShortTime, mapsUrl } from '../lib/surveyFormat';
import type { DupPair } from '../lib/surveyDuplicates';
import { combine, smartCards, type Proposal, type Verdict } from '../lib/surveySmartPlan';
import type { DupToast } from './SurveyDuplicates';

interface Final {
  ids: number[]; gone?: boolean; name: string; areaName: string; specialty: string | null; phone: string | null; phones: string[]; notes: string | null; noteParts: number;
  location: { id: number; latitude: number; longitude: number; at: string; spread: number };
}
interface Run { run: string; groups: number; removed: number; at: string }
interface Props {
  pairs: DupPair[]; byId: Map<number, Entry>; different: Set<string>; fits: (ids: number[]) => boolean; saving: boolean; headers: () => Record<string, string>;
  doctorsOf: (pharmacyId: number) => Entry[]; why: (ids: number[]) => { text: string; warn?: boolean }[];
  onSaved: () => void; onMerge: (ids: number[]) => void; onIgnore: (list: [number, number][], text: string) => void; notify: (t: DupToast | null) => void;
}
const AI_CHUNK = 15, AI_LANES = 3, PLAN_CHUNK = 200, SAVE_CHUNK = 8, STEP = 40;
const chunks = <T,>(l: T[], n: number) => Array.from({ length: Math.ceil(l.length / n) }, (_, i) => l.slice(i * n, i * n + n));
const runId = () => `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;

function Progress({ label, done, total, onStop }: { label: string; done: number; total: number; onStop: () => void }) {
  return (
    <div className="rfs-smart-progress" role="status">
      <span>{label} {done} من {total}</span>
      <progress value={done} max={total} />
      <button type="button" className="btn btn--secondary btn--sm" onClick={onStop}>إيقاف</button>
    </div>
  );
}

export default function SurveySmartMerge({ pairs, byId, different, fits, saving, headers, doctorsOf, why, onSaved, onMerge, onIgnore, notify }: Props) {
  const head = useRef(headers);
  head.current = headers;
  const post = async (path: string, body?: unknown) => {
    const r = await fetch(`/api/rep-field-survey/smart/${path}`, body === undefined ? { headers: head.current() } : { method: 'POST', headers: head.current(), body: JSON.stringify(body) });
    const j = await r.json().catch(() => ({}));
    if (!r.ok || !j.success) throw new Error(j.message || 'لم يصل رد من الخادم');
    return j.data;
  };

  const cards = useMemo(() => smartCards(pairs, id => byId.get(id)!.kind), [pairs, byId]);
  const [verdicts, setVerdicts] = useState<Map<string, Verdict>>(new Map());
  const { proposals, denied } = useMemo(() => combine(cards.sure, cards.ask, verdicts, different, cards.named, id => byId.get(id)!.kind), [cards, verdicts, different, byId]);
  const visible = proposals.filter(p => fits(p.ids));
  const toAsk = cards.ask.filter(c => fits(c.ids) && !verdicts.has(c.key));
  const deniedShown = denied.filter(p => fits(p));

  // ── النتيجة النهائية لكل اقتراح (من الخادم) ──
  const [finals, setFinals] = useState<Map<string, Final>>(new Map());
  const [finalsError, setFinalsError] = useState('');
  const [attempt, setAttempt] = useState(0);
  const base = useRef(byId);
  if (base.current !== byId) { base.current = byId; if (finals.size) setFinals(new Map()); } // تغيّرت السجلات
  const missing = proposals.filter(p => !finals.has(p.key)).map(p => p.key).join(',');
  useEffect(() => {
    if (!missing || saving) return;
    let alive = true;
    setFinalsError('');
    (async () => {
      for (const part of chunks(proposals.filter(p => !finals.has(p.key)), PLAN_CHUNK)) {
        const d = await post('plan', { groups: part.map(p => ({ ids: p.ids })) });
        if (!alive) return;
        setFinals(m => new Map([...m, ...part.map((p, i) => [p.key, d.groups[i]] as const)]));
      }
    })().catch(e => { if (alive) setFinalsError(e.message); });
    return () => { alive = false; };
  }, [missing, saving, attempt]); // eslint-disable-line react-hooks/exhaustive-deps

  // ── الذكاء: الحكم في غير المؤكد، ثم ترتيب الملاحظات ──
  const [work, setWork] = useState<{ label: string; done: number; total: number } | null>(null);
  const stop = useRef(false);
  const mounted = useRef(true);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  const [aiError, setAiError] = useState('');
  const [tidy, setTidy] = useState<Record<string, string>>({});   // ما رتبه الذكاء
  const [typed, setTyped] = useState<Record<string, string>>({}); // ما كتبه المستخدم
  /** دفعات متوازية. فشل دفعة يوقف الباقي ويبقى ما اكتمل. */
  const inLanes = async <T,>(label: string, list: T[], one: (part: T[]) => Promise<void>) => {
    const queue = chunks(list, AI_CHUNK);
    let done = 0, failed: Error | null = null;
    setWork({ label, done, total: list.length });
    await Promise.all(Array.from({ length: AI_LANES }, async () => {
      while (queue.length && !failed && !stop.current && mounted.current) {
        const part = queue.shift()!;
        try { await one(part); } catch (e: any) { failed = e; }
        done += part.length;
        setWork({ label, done, total: list.length });
      }
    }));
    setWork(null);
    if (failed) throw failed;
  };
  const askAi = async () => {
    stop.current = false;
    setAiError('');
    try {
      await inLanes('يراجع الذكاء المجموعات:', toAsk, async part => {
        const d = await post('judge', { groups: part.map(c => ({ ids: c.ids })) });
        setVerdicts(m => new Map([...m, ...part.map((c, i) => [c.key, d.verdicts[i]] as const)]));
      });
    } catch (e: any) { setAiError(e.message); }
  };
  const untidy = visible.filter(p => (finals.get(p.key)?.noteParts ?? 0) > 1 && tidy[p.key] === undefined);
  const tidyNotes = async () => {
    stop.current = false;
    setAiError('');
    try {
      await inLanes('يرتب الذكاء الملاحظات:', untidy, async part => {
        const d = await post('notes', { groups: part.map(p => ({ ids: p.ids })) });
        setTidy(t => ({ ...t, ...Object.fromEntries(part.map((p, i) => [p.key, d.notes[i].notes ?? ''])) }));
      });
    } catch (e: any) { setAiError(e.message); }
  };
  const notesOf = (p: Proposal) => typed[p.key] ?? (tidy[p.key] || undefined);

  // ── الاختيار والحفظ ──
  const [choice, setChoice] = useState<Record<string, boolean>>({});
  const isOn = (p: Proposal) => (choice[p.key] ?? p.on) && !finals.get(p.key)?.gone;
  const chosen = visible.filter(isOn);
  const [errors, setErrors] = useState<string[]>([]);
  const [runs, setRuns] = useState<Run[]>([]);
  const loadRuns = () => post('runs').then(d => setRuns(d.runs), () => {});
  useEffect(() => { loadRuns(); }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const undoRun = async (run: string, groups: number) => {
    stop.current = false;
    notify(null);
    const failed: { id: number; title: string; error: string }[] = [];
    let undone = 0;
    setWork({ label: 'يُتراجع عن الدمج:', done: 0, total: groups });
    try {
      for (;;) {
        const d = await post('undo', { run, skip: failed.map(f => f.id) });
        undone += d.undone;
        failed.push(...d.failed);
        setWork({ label: 'يُتراجع عن الدمج:', done: undone + failed.length, total: groups });
        if (!d.left || stop.current || (!d.undone && !d.failed.length)) break;
      }
      notify(failed.length ? { bad: true, text: `عاد ${undone} دمجاً، وبقي ${failed.length} لأنه تغيّر بعد الدمج` } : { text: `تم التراجع: عاد ${undone} دمجاً كما كان` });
      setErrors(failed.map(f => `${f.title}: ${f.error}`));
    } catch (e: any) { notify({ bad: true, text: `لم يكتمل التراجع (عاد ${undone}): ${e.message}` }); }
    setWork(null);
    loadRuns();
    onSaved();
  };
  const save = async () => {
    const records = chosen.reduce((n, p) => n + p.ids.length, 0);
    if (!window.confirm(`دمج ${records} سجلاً في ${chosen.length} اسماً؟ يمكنك التراجع عن العملية كلها بعد الحفظ.`)) return;
    stop.current = false;
    setErrors([]);
    notify(null);
    const run = runId(), label = 'يُدمج:';
    // الصيدليات أولاً: أطباؤها ينتقلون إلى اسمها النهائي قبل دمجهم
    const list = [...chosen].sort((a, b) => Number(a.kind === 'doctor') - Number(b.kind === 'doctor'));
    let done = 0, ok = 0, removed = 0, unpublished = 0, broke = '';
    const bad: string[] = [];
    setWork({ label, done, total: list.length });
    for (const part of chunks(list, SAVE_CHUNK)) {
      if (stop.current) break;
      try {
        const d = await post('apply', { run, groups: part.map(p => ({ ids: p.ids, name: p.name ?? undefined, notes: notesOf(p) })) });
        d.results.forEach((r: { error?: string; merged?: number; published?: boolean }, i: number) => {
          if (r.error) bad.push(`${byId.get(part[i].ids[0])?.name ?? ''}: ${r.error}`);
          else { ok++; removed += r.merged ?? 0; if (!r.published) unpublished++; }
        });
      } catch (e: any) { broke = e.message; break; }
      done += part.length;
      setWork({ label, done, total: list.length });
    }
    setWork(null);
    setErrors(bad);
    const was = byId.size;
    const text = `دُمج ${ok} من ${list.length}، وأُلغي ${removed} سجلاً مكرراً: كان العدد ${was} وصار ${was - removed}${unpublished ? `، وتعذّر نشر ${unpublished} في قاعدة الزبائن` : ''}${bad.length ? `، ولم يُدمج ${bad.length}` : ''}`;
    notify({ text: broke ? `${text}. توقف الحفظ: ${broke}` : text, bad: !!broke || bad.length > 0 || unpublished > 0, undo: ok ? () => undoRun(run, ok) : undefined });
    loadRuns();
    onSaved();
  };

  const [limit, setLimit] = useState(STEP);
  const busy = !!work || saving;
  const sureCount = visible.filter(p => p.by === 'sure').length, aiCount = visible.filter(p => p.by === 'ai').length, namedCount = visible.length - sureCount - aiCount;

  const card = (p: Proposal): ReactNode => {
    const f = finals.get(p.key), rows = p.ids.flatMap(id => byId.get(id) ?? []), on = isOn(p);
    const place = f && !f.gone ? byId.get(f.location.id) : undefined;
    const doctors = p.kind === 'pharmacy' ? [...new Set(rows.flatMap(r => doctorsOf(r.id).map(d => d.name)))] : [];
    const near = p.kind === 'doctor' ? [...new Set(rows.flatMap(r => r.nearPharmacies))] : [];
    const notes = notesOf(p) ?? f?.notes ?? '';
    return (
      <div key={p.key} className={`rfs-dupe rfs-smart${on ? ' is-on' : ''}`}>
        <label className="rfs-dupe-head rfs-smart-head">
          <input type="checkbox" className="rfs-pick" checked={on} disabled={busy || f?.gone} onChange={() => setChoice(c => ({ ...c, [p.key]: !on }))} />
          <b className="rfs-smart-name">{p.name ?? f?.name ?? rows[0]?.name}</b>
          <span className={`badge ${p.by === 'sure' ? 'badge--green' : p.on ? 'badge--blue' : 'badge--gray'}`}>{p.by === 'sure' ? 'مؤكد' : p.by === 'ai' ? `الذكاء ${p.confidence}%` : 'الاسم نفسه، راجعه'}</span>
          <span className="badge badge--gray">{p.kind === 'doctor' ? 'طبيب' : 'صيدلية'}</span>
          {why(p.ids).map(r => <span key={r.text} className={`rfs-dupe-why${r.warn ? ' is-warn' : ''}`}>{r.warn ? '⚠ ' : ''}{r.text}</span>)}
        </label>
        {p.why && <div className="rfs-muted">{p.why}</div>}
        <ul className="rfs-smart-from">
          {rows.map(r => (
            <li key={r.id}><b>{r.name}</b> <span className="rfs-muted">{[r.areaName, r.specialty, r.repName].filter(Boolean).join(' · ')} · <span dir="ltr">{fmtShortDate(r.createdAt)}</span></span> <a href={mapsUrl(r.latitude, r.longitude)} target="_blank" rel="noreferrer">الموقع</a></li>
          ))}
        </ul>
        {f?.gone ? <div className="rfs-merge-warn">تغيّر أحد هذه السجلات. حدّث الصفحة.</div> : !f ? <div className="rfs-muted">{finalsError ? '—' : 'جارٍ تجهيز النتيجة…'}</div> : (
          <div className="rfs-merge-sum rfs-smart-result">
            <div><b>المنطقة:</b> {f.areaName}{f.specialty && <> · <b>الاختصاص:</b> {f.specialty}</>}</div>
            <div><b>الموقع الأحدث:</b> {place?.repName ?? '—'}، <span dir="ltr">{fmtShortDate(f.location.at)}</span>{f.location.spread > 0 && <span className="rfs-muted"> (يبعد عن غيره حتى {fmtMeters(f.location.spread)})</span>} <a href={mapsUrl(f.location.latitude, f.location.longitude)} target="_blank" rel="noreferrer">عرض</a></div>
            {f.phone && <div><b>الهاتف:</b> <span dir="ltr">{f.phone}</span>{f.phones.length > 1 && <span className="rfs-muted"> (والباقي في الملاحظات)</span>}</div>}
            {doctors.length > 0 && <div><b>الأطباء ({doctors.length}):</b> {doctors.join('، ')}</div>}
            {near.length > 0 && <div><b>الصيدليات ({near.length}):</b> {near.join('، ')}</div>}
            {f.notes && <label><b>الملاحظات</b>{tidy[p.key] && typed[p.key] === undefined ? ' (رتبها الذكاء)' : ''}
              <textarea className="form-input" rows={2} maxLength={1000} value={notes} disabled={busy} onChange={e => setTyped(t => ({ ...t, [p.key]: e.target.value }))} /></label>}
          </div>
        )}
        <div className="rfs-dupe-foot">
          <button type="button" className="btn btn--secondary btn--sm" disabled={busy} onClick={() => onMerge(p.ids)}>دمج يدوي…</button>
          <button type="button" className="btn btn--secondary btn--sm" disabled={busy}
            onClick={() => onIgnore(p.ids.flatMap((a, i) => p.ids.slice(i + 1).map(b => [a, b] as [number, number])), `لن تُقترح «${rows[0]?.name ?? ''}» مع هذه الأسماء مجدداً`)}>أسماء مختلفة</button>
        </div>
      </div>
    );
  };

  return (
    <div>
      <div className="rfs-smart-bar">
        <div><b>{visible.length} اقتراح دمج</b> <span className="rfs-muted">({sureCount} مؤكد{aiCount ? `، ${aiCount} من الذكاء` : ''}{namedCount ? `، ${namedCount} بالاسم نفسه تحتاج قرارك` : ''})</span></div>
        <div className="rfs-muted">المؤكد: الاسم الصريح نفسه ومعه الموقع أو الهاتف أو الصيدلية أو الاختصاص والمنطقة. «الاسم نفسه، راجعه»: الاسم متطابق لكن الاختصاص أو المكان مختلف، فحدده بنفسك إن كان واحداً. عند الدمج يُعتمد الموقع والهاتف الأحدث، وتُجمع الملاحظات والأطباء.</div>
        <div className="rfs-dupe-foot">
          <button type="button" className="btn btn--primary btn--sm" disabled={busy || !chosen.length} onClick={save}>دمج المحدد ({chosen.length})</button>
          {toAsk.length > 0 && <button type="button" className="btn btn--secondary btn--sm" disabled={busy} onClick={askAi}>✨ راجع الباقي بالذكاء ({toAsk.length} مجموعة)</button>}
          {untidy.length > 0 && <button type="button" className="btn btn--secondary btn--sm" disabled={busy} onClick={tidyNotes}>✨ رتّب الملاحظات ({untidy.length})</button>}
          {deniedShown.length > 0 && <button type="button" className="btn btn--secondary btn--sm" disabled={busy} title="لا تظهر بعدها في «الأسماء المتشابهة»، ويمكن إلغاء التجاهل"
            onClick={() => onIgnore(deniedShown.slice(0, 500), `تُجوهل ${Math.min(500, deniedShown.length)} تشابهاً نفاه الذكاء`)}>تجاهل ما نفاه الذكاء ({deniedShown.length})</button>}
          {visible.length > 0 && <button type="button" className="btn btn--secondary btn--sm" disabled={busy} onClick={() => setChoice(c => ({ ...c, ...Object.fromEntries(visible.map(p => [p.key, !chosen.length])) }))}>{chosen.length ? 'إلغاء التحديد' : 'تحديد الكل'}</button>}
        </div>
        {work && <Progress {...work} onStop={() => { stop.current = true; }} />}
        {aiError && <div className="alert alert--error" role="alert">توقفت مراجعة الذكاء، وبقي ما اكتمل منها: {aiError}</div>}
        {finalsError && <div className="alert alert--error" role="alert">تعذّر تجهيز النتائج: {finalsError} <button type="button" className="btn btn--secondary btn--sm" onClick={() => setAttempt(n => n + 1)}>إعادة المحاولة</button></div>}
        {errors.length > 0 && <details className="rfs-merge-warn" open><summary>لم يكتمل ({errors.length})</summary>{errors.map((e, i) => <div key={i}>{e}</div>)}</details>}
        {runs.length > 0 && (
          <details className="rfs-smart-runs" open><summary>آخر العمليات ({runs.length})</summary>
            {runs.map(r => (
              <div key={r.run} className="rfs-dupe-foot"><span><span dir="ltr">{fmtShortDate(r.at)} {fmtShortTime(r.at)}</span> · {r.groups} دمج، أُلغي بها <b>{r.removed}</b> سجلاً مكرراً</span>
                <button type="button" className="btn btn--secondary btn--sm" disabled={busy} onClick={() => { if (window.confirm(`التراجع عن ${r.groups} دمج وإعادة السجلات كما كانت؟`)) undoRun(r.run, r.groups); }}>تراجع</button></div>
            ))}
          </details>
        )}
      </div>
      {visible.slice(0, limit).map(card)}
      {!visible.length && <div className="empty-row">{toAsk.length ? 'لا يوجد تكرار مؤكد هنا. اعرض الباقي على الذكاء ليحسمه.' : 'لا يوجد تكرار بهذا الفلتر.'}</div>}
      {visible.length > limit && <button type="button" className="btn btn--secondary rfs-dupe-more" onClick={() => setLimit(n => n + STEP)}>عرض المزيد (بقي {visible.length - limit})</button>}
    </div>
  );
}
