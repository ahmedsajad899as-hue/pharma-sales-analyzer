import { useCallback, useEffect, useState } from 'react';
import { ErrorNote, ScoreBadge, fmtDate, type Call } from '../shared';
import LectureStage, { type LectureInfo } from './LectureStage';

const API = import.meta.env.VITE_API_URL || '';
interface TeamRow { id: number; name: string; enabled: boolean; started: boolean; chapter: number; of: number; score: number | null; doneAt: string | null; pitch: number | null; weak: string[] }
interface TeamData { reps: TeamRow[]; questions: { id: number; name: string; question: string; answer: string; known: boolean; at: string }[] }

/** تبويب «المحاضرات»: يفتح المحاضرة، وللمدير النشر ونتائج فريقه وأسئلتهم. */
export default function LecturesTab({ isManager, call, onPractice }: { isManager: boolean; call: Call; onPractice: (itemId: number) => void }) {
  const [rows, setRows] = useState<LectureInfo[] | null>(null);
  const [openKey, setOpenKey] = useState<string | null>(null);
  const [team, setTeam] = useState<{ key: string; data: TeamData | null } | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const load = useCallback(() => call<LectureInfo[]>('/lectures').then(r => { setRows(r); setError(''); }).catch(e => setError(e.message)), [call]);
  useEffect(() => { void load(); }, [load]);

  const publish = async (l: LectureInfo) => {
    if (busy) return;
    setBusy(true);
    try { await call(`/lectures/${l.key}/publish`, { method: 'PUT', json: { on: !l.published } }); await load(); }
    catch (e: any) { setError(e.message); } finally { setBusy(false); }
  };
  const showTeam = async (key: string) => {
    if (team?.key === key) { setTeam(null); return; }
    setTeam({ key, data: null });
    try { const data = await call<TeamData>(`/lectures/${key}/team`); setTeam({ key, data }); } catch (e: any) { setTeam(null); setError(e.message); }
  };

  const current = rows?.find(l => l.key === openKey);
  return (
    <div className="rp-stack">
      <ErrorNote text={error} />
      {!rows ? !error && <div className="rp-loading"><span className="rp-spin" /></div>
        : !rows.length ? <div className="rp-empty">لا توجد محاضرات لايتماتك بعد.</div>
        : rows.map(l => (
          <section key={l.key} className="rp-panel rp-lecture">
            <button className="rp-lecture__art" onClick={() => setOpenKey(l.key)} aria-label={`افتح محاضرة ${l.itemName}`} style={{ backgroundImage: `url("${API}/uploads/lectures/${l.dir}/s06.webp")` }}>
              <img src={`${API}/uploads/lectures/${l.dir}/t-open.webp`} alt="" />
            </button>
            <div className="rp-stack">
              <div>
                <h3>{l.title}</h3>
                <p className="rp-muted">{l.trainer} يشرح لك الايتم بالصوت والصورة، {l.minutes} دقائق و{l.chapters.length} فصول. قاطعه بسؤالك بأي لحظة.</p>
              </div>
              {l.best !== null && <div className="rp-actions" style={{ alignItems: 'center' }}><ScoreBadge value={l.best} /><span className="rp-muted">أفضل درجة لك{l.times > 1 ? ` من ${l.times} مرات` : ''}</span></div>}
              <div className="rp-actions">
                <button className="btn btn--primary" onClick={() => setOpenKey(l.key)}>{l.resume ? 'كمّل المحاضرة' : l.best !== null ? 'أعد المحاضرة' : 'ابدأ المحاضرة'}</button>
                {isManager && <button className="btn btn--secondary" disabled={busy} onClick={() => void publish(l)}>{l.published ? 'إخفاء عن المندوبين' : 'نشر للمندوبين'}</button>}
                {isManager && <button className="btn btn--secondary" aria-expanded={team?.key === l.key} onClick={() => void showTeam(l.key)}>نتائج الفريق والأسئلة</button>}
              </div>
              {isManager && <p className="rp-muted">{l.published ? `منشورة للمندوبين${l.publishedBy ? ` بواسطة ${l.publishedBy}` : ''}.` : 'يراها المدراء فقط. راجع المعلومات العلمية ثم انشرها.'}</p>}
              {team?.key === l.key && (team.data ? <Team data={team.data} /> : <div className="rp-loading"><span className="rp-spin" /></div>)}
            </div>
          </section>
        ))}
      {current && <LectureStage info={current} isManager={isManager} call={call}
        onClose={() => { setOpenKey(null); void load(); }} onPractice={(id) => { setOpenKey(null); onPractice(id); }} />}
    </div>
  );
}

function Team({ data }: { data: TeamData }) {
  return (
    <div className="rp-stack">
      {!data.reps.length ? <p className="rp-muted">لا يوجد مندوبون ضمن فريقك.</p> : (
        <div className="rp-rows">
          {[...data.reps].sort((a, b) => Number(b.started) - Number(a.started)).map(r => (
            <div key={r.id} className="rp-row" style={{ cursor: 'default' }}>
              <span className="rp-row__main"><b>{r.name}</b>
                <small>{r.score !== null ? [r.doneAt && fmtDate(r.doneAt), r.pitch !== null && `التحدي ${r.pitch}٪`, r.weak.length ? `يراجع: ${r.weak.join('، ')}` : 'كل الأسئلة صح'].filter(Boolean).join(' · ')
                  : r.started ? `وصل الفصل ${Math.min(r.chapter + 1, r.of)} من ${r.of}` : r.enabled ? 'لم يفتحها بعد' : 'الصفحة غير مفعّلة له'}</small></span>
              <ScoreBadge value={r.score} />
            </div>
          ))}
        </div>
      )}
      {!!data.questions.length && <>
        <h3 style={{ margin: 0 }}>أسئلة المندوبين</h3>
        <div className="rp-rows">
          {data.questions.map(q => (
            <div key={q.id} className="rp-row" style={{ cursor: 'default' }}>
              <span className="rp-row__main"><b>{q.question}</b><small>{q.name} · {q.answer}</small></span>
              {!q.known && <span className="rp-tag">ما عرف جوابه</span>}
            </div>
          ))}
        </div>
      </>}
    </div>
  );
}
