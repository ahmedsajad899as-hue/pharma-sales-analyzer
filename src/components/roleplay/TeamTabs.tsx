import { useCallback, useEffect, useState } from 'react';
import { useBackHandler } from '../../hooks/useBackHandler';
import { SessionList } from './VisitReport';
import { VisitFields, type VisitForm } from './VisitFields';
import { ErrorNote, ScoreBadge, fmtDate, scoreTone, useRoleplayApi, type Boot, type SessionRow } from './shared';

interface TeamRep {
  id: number; name: string; company: string | null; enabled: boolean; sessions: number; avg: number | null; best: number | null; last: number | null;
  lastAt: string | null; trend: number[]; axes: Record<string, number | null>; weakest: string | null;
}
interface Exam {
  id: number; itemName: string; specialty: string; persona: string; difficulty: string; passScore: number; dueAt: string | null; note: string | null; createdAt: string; by: string; mine: boolean;
  reps: { id: number; name: string; sessionId: number | null; score: number | null; attempts: number }[];
}

function useTeam() {
  const { call } = useRoleplayApi();
  const [team, setTeam] = useState<TeamRep[] | null>(null);
  const [error, setError] = useState('');
  useEffect(() => {
    let on = true;
    call<TeamRep[]>('/team').then(d => { if (on) setTeam(d); }).catch(e => { if (on) setError(e.message); });
    return () => { on = false; };
  }, [call]);
  return { team, error };
}

/** نتائج مندوبي المدير (آخر 90 يوماً) ← زيارات المندوب ← تقرير الزيارة. */
export function TeamTab({ boot, onOpen, repId, setRepId }: { boot: Boot; onOpen: (id: number) => void; repId: number | null; setRepId: (id: number | null) => void }) {
  const { call } = useRoleplayApi();
  const { team, error } = useTeam();
  const [rows, setRows] = useState<SessionRow[] | null>(null);
  const [err, setErr] = useState('');
  useEffect(() => {
    if (!repId) return;
    let on = true;
    setRows(null); setErr('');
    call<SessionRow[]>(`/sessions?userId=${repId}`).then(d => { if (on) setRows(d); }).catch(e => { if (on) setErr(e.message); });
    return () => { on = false; };
  }, [repId, call]);
  useBackHandler([[repId, () => setRepId(null)]]);

  if (error) return <ErrorNote text={error} />;
  if (!team) return <div className="rp-loading"><span className="rp-spin" /></div>;
  const rep = team.find(r => r.id === repId);
  if (rep) return (
    <div className="rp-stack">
      <button className="btn btn--secondary rp-back" onClick={() => setRepId(null)}>رجوع للفريق</button>
      <section className="rp-panel">
        <h2>{rep.name}</h2>
        <p className="rp-muted">{rep.sessions ? `معدل ${rep.avg} من ${rep.sessions} زيارة خلال 90 يوماً` : 'لا زيارات مقيّمة خلال 90 يوماً'}</p>
        {rep.sessions > 0 && <div className="rp-axes">
          {boot.axes.map(a => { const v = rep.axes[a.id]; return (
            <div key={a.id} className="rp-axis">
              <div className="rp-axis__top"><span>{a.label}</span><b>{v ?? '—'}</b></div>
              <div className="rp-bar"><span className={`rp-bar__fill rp-bar__fill--${scoreTone(v === null ? null : v * 10)}`} style={{ width: `${(v ?? 0) * 10}%` }} /></div>
            </div>); })}
        </div>}
      </section>
      <ErrorNote text={err} />
      {rows ? <SessionList rows={rows} boot={boot} onOpen={onOpen} empty="لم يعمل زيارات بعد." /> : !err && <div className="rp-loading"><span className="rp-spin" /></div>}
    </div>
  );
  if (!team.length) return <div className="rp-empty">لا يوجد مندوبون علميون ضمن فريقك.</div>;
  const sorted = [...team].sort((a, b) => (b.avg ?? -1) - (a.avg ?? -1));
  return (
    <div className="rp-stack">
      <p className="rp-muted">آخر 90 يوماً. اضغط على المندوب لترى زياراته وتسمع تسجيلاتها.</p>
      <div className="rp-rows">
        {sorted.map(r => (
          <button key={r.id} className="rp-row" onClick={() => setRepId(r.id)}>
            <ScoreBadge value={r.avg} />
            <span className="rp-row__main">
              <b>{r.name}</b>
              <small>{r.sessions
                ? [`${r.sessions} زيارة`, `الأفضل ${r.best}`, r.weakest && `يحتاج تدريباً على: ${boot.axes.find(a => a.id === r.weakest)?.label}`].filter(Boolean).join(' · ')
                : r.enabled ? 'لم يبدأ بعد' : 'الصفحة غير مفعّلة عنده'}</small>
            </span>
            {r.trend.length > 1 && <span className="rp-trend" aria-label={`آخر الدرجات: ${r.trend.join('، ')}`}>{r.trend.map((v, i) => <i key={i} style={{ height: `${Math.max(8, v)}%` }} />)}</span>}
            <small className="rp-row__side">{r.lastAt && fmtDate(r.lastAt)}</small>
          </button>
        ))}
      </div>
    </div>
  );
}

const tomorrow = () => new Date(Date.now() + 27 * 3600_000).toISOString().slice(0, 10);

export function ExamsTab({ boot, onOpen }: { boot: Boot; onOpen: (id: number) => void }) {
  const { call } = useRoleplayApi();
  const { team } = useTeam();
  const [exams, setExams] = useState<Exam[] | null>(null);
  const [error, setError] = useState('');
  const [adding, setAdding] = useState(false);
  const [busy, setBusy] = useState(false);
  const [form, setForm] = useState<VisitForm>({ itemId: null, specialty: boot.specialties[0], persona: 'random', gender: 'random', difficulty: 'medium' });
  const [reps, setReps] = useState<number[]>([]);
  const [due, setDue] = useState(tomorrow);
  const [pass, setPass] = useState('60');
  const [note, setNote] = useState('');

  const load = useCallback(() => call<Exam[]>('/exams').then(setExams).catch(e => setError(e.message)), [call]);
  useEffect(() => { void load(); }, [load]);
  useBackHandler([[adding, () => setAdding(false)]]);

  const usable = (team ?? []).filter(r => r.enabled);
  const create = async () => {
    setBusy(true); setError('');
    try {
      await call('/exams', { json: { ...form, repIds: reps, dueDate: due, passScore: pass, note } });
      setAdding(false); setReps([]); setNote(''); await load();
    } catch (e: any) { setError(e.message); } finally { setBusy(false); }
  };
  const cancel = async (e: Exam) => {
    if (!window.confirm(`إلغاء اختبار «${e.itemName}»؟ يختفي من عند المندوبين، وتبقى الزيارات المنجزة في سجلاتهم.`)) return;
    try { await call(`/exams/${e.id}`, { method: 'DELETE' }); await load(); } catch (x: any) { setError(x.message); }
  };

  if (adding) return (
    <div className="rp-stack">
      <section className="rp-panel rp-stack">
        <h2>اختبار جديد</h2>
        <VisitFields boot={boot} value={form} onChange={setForm} />
        <div className="rp-field">
          <b>المندوبون</b>
          {!team ? <span className="rp-spin" /> : !usable.length ? <p className="rp-muted">الصفحة غير مفعّلة عند أي مندوب من فريقك. تُفعَّل من السوبر أدمن.</p> : (
            <div className="rp-chips">
              <button className={`rp-chip ${reps.length === usable.length ? 'is-on' : ''}`} onClick={() => setReps(reps.length === usable.length ? [] : usable.map(r => r.id))}>الكل</button>
              {usable.map(r => <button key={r.id} aria-pressed={reps.includes(r.id)} className={`rp-chip ${reps.includes(r.id) ? 'is-on' : ''}`} onClick={() => setReps(v => (v.includes(r.id) ? v.filter(x => x !== r.id) : [...v, r.id]))}>{r.name}</button>)}
            </div>
          )}
        </div>
        <div className="rp-grid">
          <label className="rp-field"><b>آخر موعد</b><input className="form-input" type="date" value={due} onChange={e => setDue(e.target.value)} /></label>
          <label className="rp-field"><b>درجة النجاح</b><input className="form-input" type="number" min={1} max={100} value={pass} onChange={e => setPass(e.target.value)} /></label>
        </div>
        <label className="rp-field"><b>ملاحظة للمندوبين (اختياري)</b><input className="form-input" value={note} maxLength={500} onChange={e => setNote(e.target.value)} /></label>
        <p className="rp-muted">لكل مندوب محاولة واحدة مقيّمة، بلا تلميحات، ولا يعرف شخصية الطبيب قبلها.</p>
        <ErrorNote text={error} />
        <div className="rp-actions">
          <button className="btn btn--primary" disabled={busy || !form.itemId || !reps.length} onClick={() => void create()}>{busy ? 'جاري الإرسال…' : `إرسال الاختبار${reps.length ? ` (${reps.length})` : ''}`}</button>
          <button className="btn btn--secondary" onClick={() => { setAdding(false); setError(''); }}>إلغاء</button>
        </div>
      </section>
    </div>
  );
  return (
    <div className="rp-stack">
      <div className="rp-actions"><button className="btn btn--primary" onClick={() => { setError(''); setAdding(true); }}>اختبار جديد</button></div>
      <ErrorNote text={error} />
      {!exams ? !error && <div className="rp-loading"><span className="rp-spin" /></div> : !exams.length ? <div className="rp-empty">لا اختبارات بعد. أرسل أول اختبار لمندوبيك.</div> : exams.map(e => {
        const done = e.reps.filter(r => r.sessionId).length;
        return (
          <section key={e.id} className="rp-panel">
            <div className="rp-exam__head">
              <div>
                <h3>{e.itemName}</h3>
                <p className="rp-muted">{[e.specialty, boot.personas.find(p => p.id === e.persona)?.label, boot.difficulties.find(d => d.id === e.difficulty)?.label, `النجاح من ${e.passScore}`, e.dueAt && `آخر موعد ${fmtDate(e.dueAt)}`, !e.mine && `أرسله ${e.by}`].filter(Boolean).join(' · ')}</p>
              </div>
              <span className="rp-tag">أدّاه {done} من {e.reps.length}</span>
            </div>
            <div className="rp-chips">
              {e.reps.map(r => r.sessionId
                ? <button key={r.id} className={`rp-chip rp-chip--${r.score === null ? '' : r.score >= e.passScore ? 'pass' : 'fail'}`} onClick={() => onOpen(r.sessionId!)}>{r.name}<b>{r.score ?? 'لم يُقيَّم'}</b></button>
                : <span key={r.id} className="rp-chip rp-chip--wait">{r.name}{r.attempts > 0 && ' (بدأ ولم يكمل)'}</span>)}
            </div>
            {e.mine && <button className="rp-add rp-add--danger" onClick={() => void cancel(e)}>إلغاء الاختبار</button>}
          </section>
        );
      })}
    </div>
  );
}
