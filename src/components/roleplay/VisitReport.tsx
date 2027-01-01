import { useEffect, useState } from 'react';
import ReportAiButton from '../ReportAiButton';
import { ErrorNote, OUTCOME_LABEL, ScoreBadge, fmtDate, fmtTime, scoreTone, useRoleplayApi, type Boot, type SessionFull } from './shared';

/** تقرير زيارة واحدة: الدرجة، المحاور، الأخطاء مع الصحيح، والمحادثة والتسجيل. */
export default function VisitReport({ id, initial, boot, onBack }: { id: number; initial?: SessionFull | null; boot: Boot; onBack: () => void }) {
  const { call, blob } = useRoleplayApi();
  const [s, setS] = useState<SessionFull | null>(initial ?? null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [audio, setAudio] = useState('');

  useEffect(() => {
    if (initial?.id === id) { setS(initial); return; }
    let on = true;
    setS(null); setError('');
    call<SessionFull>(`/sessions/${id}`).then(d => { if (on) setS(d); }).catch(e => { if (on) setError(e.message); });
    return () => { on = false; };
  }, [id, initial, call]);
  useEffect(() => () => { if (audio) URL.revokeObjectURL(audio); }, [audio]);

  const run = async (fn: () => Promise<void>) => { setBusy(true); setError(''); try { await fn(); } catch (e: any) { setError(e.message); } finally { setBusy(false); } };
  const back = <button className="btn btn--secondary rp-back" onClick={onBack}>رجوع</button>;
  if (!s) return <div className="rp-stack">{back}<ErrorNote text={error} />{!error && <div className="rp-loading"><span className="rp-spin" /></div>}</div>;

  const e = s.evaluation;
  const persona = boot.personas.find(p => p.id === s.persona);
  const level = boot.difficulties.find(d => d.id === s.difficulty);
  return (
    <div className="rp-stack">
      {back}
      <section className="rp-panel rp-result">
        {s.score !== null && <div className={`rp-big rp-big--${scoreTone(s.score)}`}><b>{s.score}</b><span>من 100</span></div>}
        <div className="rp-result__text">
          <h2>{s.itemName}{!s.mine && ` · ${s.userName}`}</h2>
          <p className="rp-muted">
            {[`د. ${s.doctorName}، ${s.specialty}`, persona?.label, level && `مستوى ${level.label}`, fmtTime(s.durationSec), fmtDate(s.createdAt), s.examId && 'اختبار', s.channel === 'text' && 'كتابةً'].filter(Boolean).join(' · ')}
          </p>
          {s.outcome && <p><b>قرار الطبيب:</b> {OUTCOME_LABEL[s.outcome]}</p>}
          {e?.summary && <p>{e.summary}</p>}
          {s.status === 'failed' && <p>كانت الزيارة قصيرة جداً فلم تُقيَّم، ولم تُحسب من محاولاتك.</p>}
          {s.status === 'evaluating' && <p>التقييم جارٍ. ارجع لهذه الزيارة بعد دقيقة.</p>}
          {s.status === 'eval_failed' && <>
            <p>الزيارة محفوظة، لكن التقييم لم يكتمل.</p>
            <button className="btn btn--primary" disabled={busy} onClick={() => run(async () => setS(await call<SessionFull>(`/sessions/${s.id}/evaluate`, { json: {} })))}>{busy ? 'جاري التقييم…' : 'تقييم مرة ثانية'}</button>
          </>}
        </div>
      </section>
      <ErrorNote text={error} />

      {e && <>
        <section className="rp-panel">
          <h3>الدرجات</h3>
          <div className="rp-axes">
            {boot.axes.map(a => {
              const v = e.scores[a.id] ?? null;
              return (
                <div key={a.id} className="rp-axis">
                  <div className="rp-axis__top"><span>{a.label}</span><b>{v === null ? 'لم يُختبر' : `${v} / 10`}</b></div>
                  <div className="rp-bar"><span className={`rp-bar__fill rp-bar__fill--${scoreTone(v === null ? null : v * 10)}`} style={{ width: `${(v ?? 0) * 10}%` }} /></div>
                  {e.comments[a.id] && <p>{e.comments[a.id]}</p>}
                </div>
              );
            })}
          </div>
        </section>

        {e.mistakes.length > 0 && <section className="rp-panel rp-panel--danger">
          <h3>معلومات خاطئة</h3>
          {e.mistakes.map((m, i) => <div key={i} className="rp-pair"><p>قلت: «{m.quote}»</p><p><b>الصحيح:</b> {m.correct}</p></div>)}
        </section>}
        {e.missed.length > 0 && <section className="rp-panel">
          <h3>أسئلة كان جوابها أضعف من المطلوب</h3>
          {e.missed.map((m, i) => <div key={i} className="rp-pair"><p>الطبيب: «{m.question}»</p><p><b>جواب أفضل:</b> {m.better}</p></div>)}
        </section>}

        <div className="rp-cols">
          {e.improvements.length > 0 && <section className="rp-panel"><h3>تدرّب على</h3><ul className="rp-list">{e.improvements.map((x, i) => <li key={i}>{x}</li>)}</ul></section>}
          {e.strengths.length > 0 && <section className="rp-panel"><h3>أحسنت في</h3><ul className="rp-list">{e.strengths.map((x, i) => <li key={i}>{x}</li>)}</ul></section>}
          {e.messages.length > 0 && <section className="rp-panel">
            <h3>الرسائل الأساسية ({e.messages.filter(m => m.said).length} من {e.messages.length})</h3>
            <ul className="rp-checks">{e.messages.map((m, i) => <li key={i} className={m.said ? 'is-on' : ''}><span aria-label={m.said ? 'وصلت' : 'لم تصل'}>{m.said ? '✓' : '✕'}</span>{m.text}</li>)}</ul>
          </section>}
          {e.unverified.length > 0 && <section className="rp-panel">
            <h3>معلومات غير موجودة بالبطاقة</h3>
            <p className="rp-muted">لم تُحسب خطأً. تأكد منها قبل أن تقولها لطبيب.</p>
            <ul className="rp-list">{e.unverified.map((x, i) => <li key={i}>{x}</li>)}</ul>
          </section>}
        </div>
      </>}

      {(e || !!s.transcript?.length) && <ReportAiButton feature="roleplay-eval" refId={s.id} question={`${s.itemName} · ${s.specialty}`}
        content={[e && JSON.stringify(e), ...(s.transcript ?? []).map(t => `${t.role}: ${t.text}`)].filter(Boolean).join('\n')} />}

      {!!s.transcript?.length && <details className="rp-panel" open={!e}>
        <summary>المحادثة كاملة{s.hasAudio && ' مع التسجيل'}</summary>
        {s.hasAudio && (audio
          ? <audio className="rp-audio" controls autoPlay src={audio} />
          : <button className="btn btn--secondary" disabled={busy} onClick={() => run(async () => setAudio(URL.createObjectURL(await blob(`/sessions/${s.id}/audio`))))}>{busy ? 'جاري التحميل…' : 'سماع التسجيل'}</button>)}
        <div className="rp-log rp-log--static">{s.transcript.map((t, i) => <div key={i} className={`rp-msg rp-msg--${t.role}`}>{t.text}</div>)}</div>
      </details>}
    </div>
  );
}

export function SessionList({ rows, boot, onOpen, empty }: { rows: import('./shared').SessionRow[]; boot: Boot; onOpen: (id: number) => void; empty: string }) {
  if (!rows.length) return <div className="rp-empty">{empty}</div>;
  return (
    <div className="rp-rows">
      {rows.map(r => (
        <button key={r.id} className="rp-row" onClick={() => onOpen(r.id)}>
          <ScoreBadge value={r.score} />
          <span className="rp-row__main">
            <b>{r.itemName}</b>
            <small>{[r.specialty, boot.personas.find(p => p.id === r.persona)?.label, boot.difficulties.find(d => d.id === r.difficulty)?.label, r.examId && 'اختبار', r.status === 'eval_failed' && 'لم يُقيَّم بعد'].filter(Boolean).join(' · ')}</small>
          </span>
          <small className="rp-row__side">{fmtDate(r.createdAt)}<br />{fmtTime(r.durationSec)}</small>
        </button>
      ))}
    </div>
  );
}
