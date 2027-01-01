import { useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useBackHandler } from '../../hooks/useBackHandler';
import { LiveVisit, type Turn, type VisitResult } from '../../lib/liveVisit';
import ReportAiButton from '../ReportAiButton';
import { ErrorNote, fmtTime, type Difficulty, type Persona, type SessionFull, type Started, type Call } from './shared';

/** وجه الطبيب مع حلقتين تكبران مع صوته (وحلقة المندوب حين يتكلم). levels يُقرأ كل إطار. */
export function DoctorOrb({ gender, levels }: { gender: string; levels: () => { rep: number; doctor: number } }) {
  const ref = useRef<HTMLDivElement>(null);
  const read = useRef(levels);
  read.current = levels;
  useEffect(() => {
    let raf = 0, d = 0, r = 0;
    const tick = () => {
      const l = read.current();
      d += (l.doctor - d) * 0.25; r += (l.rep - r) * 0.25;
      ref.current?.style.setProperty('--doc', d.toFixed(3));
      ref.current?.style.setProperty('--rep', r.toFixed(3));
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, []);
  return (
    <div className="rp-orb" ref={ref} aria-hidden="true">
      <span className="rp-orb__ring rp-orb__ring--rep" />
      <span className="rp-orb__ring rp-orb__ring--doc" />
      <span className="rp-orb__face">{gender === 'female' ? '👩‍⚕️' : '👨‍⚕️'}</span>
    </div>
  );
}

interface Props {
  visit: Started; live: LiveVisit | null; persona?: Persona; difficulty?: Difficulty; call: Call;
  onDone: (s: SessionFull) => void; onClose: () => void;
}

/** شاشة الزيارة نفسها: صوتية (live) أو مكتوبة، تغطي الشاشة حتى تنتهي ويصل التقييم. */
export default function VisitStage({ visit, live, persona, difficulty, call, onDone, onClose }: Props) {
  const voice = visit.channel === 'voice';
  const [phase, setPhase] = useState<'connecting' | 'on' | 'saving' | 'error'>(voice ? 'connecting' : 'on');
  const [turns, setTurns] = useState<Turn[]>(visit.first ? [{ role: 'doctor', text: visit.first }] : []);
  const [sec, setSec] = useState(0);
  const [muted, setMuted] = useState(false);
  const [showText, setShowText] = useState(!voice);
  const [showHints, setShowHints] = useState(false);
  const [draft, setDraft] = useState('');
  const [thinking, setThinking] = useState(false);
  const [ended, setEnded] = useState(false);
  const [error, setError] = useState('');
  const logRef = useRef<HTMLDivElement>(null);
  const resultRef = useRef<VisitResult | null>(null);
  const uploaded = useRef(false);
  const handlers = useRef({ onDone });
  handlers.current = { onDone };

  /** يحفظ التسجيل ثم يطلب التقييم. الفشل يُبقي الزيارة في الذاكرة ليُعاد الإرسال. */
  const submit = useCallback(async (r: VisitResult | null) => {
    setPhase('saving'); setError('');
    try {
      if (r?.audio && !uploaded.current) {
        const form = new FormData();
        form.append('audio', r.audio, 'visit');
        try { await call(`/sessions/${visit.id}/audio`, { form }); uploaded.current = true; }
        catch (e) { console.warn('[roleplay] audio upload', e); } // التقييم يكمل من النص
      }
      const json = r ? { transcript: r.transcript, durationSec: r.durationSec, outcome: r.outcome, usage: r.usage } : {};
      handlers.current.onDone(await call<SessionFull>(`/sessions/${visit.id}/finish`, { json }));
    } catch (e: any) { setError(e.message); setPhase('error'); }
  }, [call, visit.id]);

  // المكالمة تبدأ مرة واحدة، وتُغلق مع إغلاق الشاشة
  useEffect(() => {
    if (!live || !visit.live) return;
    live.connect(visit.live, visit.maxMinutes, {
      onReady: () => setPhase('on'),
      onTurns: setTurns,
      onEnd: (r) => {
        resultRef.current = r;
        if (r.reason === 'lost' && !r.transcript.some(t => t.role === 'rep')) {
          void call(`/sessions/${visit.id}/finish`, { json: { transcript: [] } }).catch(() => {}); // لا تُحسب محاولة
          setError('انقطع الاتصال قبل أن تبدأ الزيارة، ولم تُحسب من محاولاتك. حاول مرة ثانية.');
          resultRef.current = null; setPhase('error');
          return;
        }
        void submit(r);
      },
    }).catch((e) => { console.error('[roleplay] connect', e); live.dispose(); setError('تعذّر تشغيل الصوت في هذا المتصفح. جرّب الزيارة كتابةً.'); setPhase('error'); });
    return () => live.dispose();
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (phase !== 'on') return;
    const t = setInterval(() => setSec(s => s + 1), 1000);
    return () => clearInterval(t);
  }, [phase]);
  useEffect(() => { logRef.current?.scrollTo({ top: logRef.current.scrollHeight }); }, [turns, thinking, showText]);

  const finish = () => { if (voice) live?.end(); else void submit(null); };
  const leave = () => {
    if (phase === 'saving') return;
    if (phase === 'on' && !window.confirm(visit.exam
      ? 'الخروج الآن يُلغي هذه المحاولة بلا تقييم، ويرى المدير أنها لم تكتمل. هل تريد الخروج؟'
      : 'الخروج الآن يُلغي الزيارة بلا تقييم. هل تريد الخروج؟')) return;
    live?.dispose(); onClose();
  };
  useBackHandler([[true, leave]]);

  const say = async () => {
    const text = draft.trim();
    if (!text || thinking || ended) return;
    setDraft(''); setError(''); setThinking(true);
    setTurns(t => [...t, { role: 'rep', text }]);
    try {
      const r = await call<{ text: string; ended: boolean }>(`/sessions/${visit.id}/say`, { json: { text } });
      setTurns(t => [...t, { role: 'doctor', text: r.text }]);
      if (r.ended) setEnded(true);
    } catch (e: any) {
      // لم يصل الرد: يرجع الكلام للخانة ليُرسل من جديد
      setTurns(t => t.slice(0, -1)); setDraft(text); setError(e.message);
    } finally { setThinking(false); }
  };

  return createPortal(
    <div className="rp-stage notranslate" translate="no" dir="rtl" role="dialog" aria-modal="true" aria-label="زيارة الطبيب">
      <header className="rp-stage__head">
        <div>
          <div className="rp-stage__name">د. {visit.doctorName}</div>
          <div className="rp-stage__meta">
            {[visit.specialty, persona?.label, difficulty && `مستوى ${difficulty.label}`, visit.itemName].filter(Boolean).join(' · ')}
          </div>
        </div>
        <span className="rp-stage__clock">{fmtTime(sec)}<small> / {visit.targetMinutes} د تقريباً</small></span>
      </header>

      {voice && (
        <div className={`rp-stage__orb ${showText ? 'is-small' : ''}`}>
          <DoctorOrb gender={visit.gender} levels={() => live?.levels() ?? { rep: 0, doctor: 0 }} />
          <p className="rp-stage__state" aria-live="polite">
            {phase === 'connecting' ? 'ندخل العيادة…' : phase === 'on' ? (muted ? 'المايك مكتوم' : 'تكلّم بشكل طبيعي، الطبيب يسمعك') : ''}
          </p>
        </div>
      )}

      {phase === 'saving' ? (
        <div className="rp-stage__wait" aria-live="polite">
          <span className="rp-spin" />
          <b>انتهت الزيارة</b>
          <p>المدرّب يراجع كلامك ويكتب تقييمك. يأخذ هذا أقل من دقيقة عادةً، فلا تغلق الصفحة.</p>
        </div>
      ) : (showText || !voice) && (
        <div className="rp-log" ref={logRef}>
          {turns.map((t, i) => <div key={i} className={`rp-msg rp-msg--${t.role}`}>{t.text}{t.role === 'doctor' && t.text && <ReportAiButton feature="roleplay-chat" refId={visit.id} question={turns[i - 1]?.text} content={t.text} />}</div>)}
          {thinking && <div className="rp-msg rp-msg--doctor rp-msg--typing">يكتب…</div>}
          {ended && <div className="rp-log__end">أنهى الطبيب الزيارة. اضغط «إنهاء وعرض التقييم».</div>}
        </div>
      )}

      {showHints && visit.hints && phase === 'on' && (
        <div className="rp-hints">
          <b>الرسائل المطلوب إيصالها</b>
          <ul>{visit.hints.map((h, i) => <li key={i}>{h}</li>)}</ul>
        </div>
      )}
      <ErrorNote text={error} />

      {phase === 'error' ? (
        <footer className="rp-stage__foot">
          {(resultRef.current || !voice) && <button className="btn btn--primary" onClick={() => void submit(resultRef.current)}>إرسال للتقييم مرة ثانية</button>}
          <button className="btn btn--secondary" onClick={leave}>إغلاق</button>
        </footer>
      ) : phase !== 'saving' && (
        <footer className="rp-stage__foot">
          {!voice && (
            <form className="rp-say" onSubmit={e => { e.preventDefault(); void say(); }}>
              <textarea className="form-input" rows={2} value={draft} disabled={ended} aria-label="كلامك للطبيب" placeholder="اكتب ما تقوله للطبيب"
                onChange={e => setDraft(e.target.value)}
                onKeyDown={e => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); void say(); } }} />
              <button className="btn btn--primary" disabled={!draft.trim() || thinking || ended}>إرسال</button>
            </form>
          )}
          <div className="rp-stage__btns">
            {voice && <button className="btn btn--secondary" aria-pressed={muted} onClick={() => { const m = !muted; if (live) live.muted = m; setMuted(m); }}>{muted ? 'تشغيل المايك' : 'كتم المايك'}</button>}
            {voice && <button className="btn btn--secondary" aria-pressed={showText} onClick={() => setShowText(v => !v)}>{showText ? 'إخفاء النص' : 'عرض النص'}</button>}
            {visit.hints && <button className="btn btn--secondary" aria-pressed={showHints} onClick={() => setShowHints(v => !v)}>تلميحات</button>}
            <button className="btn btn--danger" disabled={phase !== 'on' || thinking} onClick={finish}>إنهاء وعرض التقييم</button>
            <button className="btn btn--secondary" onClick={leave}>خروج بلا تقييم</button>
          </div>
        </footer>
      )}
    </div>,
    document.body,
  );
}
