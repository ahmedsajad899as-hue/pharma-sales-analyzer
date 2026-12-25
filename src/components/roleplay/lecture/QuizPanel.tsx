import { useCallback, useEffect, useRef, useState } from 'react';
import { Mic, Send } from 'lucide-react';
import type { Quiz } from '../../../lib/lecture';
import { MicRecorder, micMessage } from '../../../lib/micRecorder';

/** زر المايك: ضغطة تبدأ وضغطة ترسل. يرسل وحده عند انتهاء الوقت. */
export function MicButton({ seconds, label, busy, onStart, onDone, onError }: {
  seconds: number; label: string; busy?: boolean; onStart?: () => void; onDone: (r: { blob: Blob; seconds: number }) => void; onError: (m: string) => void;
}) {
  const [on, setOn] = useState(false);
  const [left, setLeft] = useState(seconds);
  const rec = useRef<MicRecorder | null>(null), ring = useRef<HTMLButtonElement>(null);
  const cb = useRef({ onDone, onError });
  cb.current = { onDone, onError };

  const finish = useCallback(async () => {
    const r = rec.current;
    if (!r) return;
    rec.current = null; setOn(false);
    const out = await r.stop();
    if (out) cb.current.onDone(out); else cb.current.onError('ما وصلني صوت. قرّب المايك وجرّب مرة ثانية.');
  }, []);
  const toggle = async () => {
    if (busy) return;
    if (on) { void finish(); return; }
    const r = new MicRecorder();
    onStart?.();
    try { await r.start(); } catch (e) { r.cancel(); onError(micMessage(e)); return; }
    rec.current = r; setLeft(seconds); setOn(true);
  };
  useEffect(() => {
    if (!on) return;
    const end = Date.now() + seconds * 1000;
    let raf = 0;
    const tick = () => {
      ring.current?.style.setProperty('--lv', (rec.current?.level() ?? 0).toFixed(3));
      const l = Math.max(0, Math.ceil((end - Date.now()) / 1000));
      setLeft(l);
      if (l <= 0) void finish(); else raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [on, seconds, finish]);
  useEffect(() => () => rec.current?.cancel(), []);

  return (
    <div className="lx-mic">
      <button ref={ring} className={`lx-mic__btn ${on ? 'is-on' : ''}`} disabled={busy} onClick={() => void toggle()} aria-pressed={on} aria-label={on ? 'أرسل' : label}>
        {on ? <Send aria-hidden="true" /> : <Mic aria-hidden="true" />}
      </button>
      <b aria-live="polite">{on ? `أسمعك… ادوس حتى ترسل (${left})` : label}</b>
    </div>
  );
}

export interface PitchResult { score: number; good: string[]; fix: string[]; wrong: { said: string; correct: string }[]; better: string; heard: string; say: string }

interface Props {
  quiz: Quiz; img: (n: string) => string; value: unknown;
  onAnswer: (value: number | boolean[], correct: boolean) => void; onNext: () => void;
  onPitch: (input: { blob?: Blob; text?: string; seconds?: number }) => Promise<PitchResult>; onMicStart: () => void; onBusy: () => void;
}

/** سؤال الفصل: اختيار، أو لعبة «البوّاب»، أو تحدي العشرين ثانية. («spot» يُرسم على السلايد نفسه.) */
export default function QuizPanel(p: Props) {
  if (p.quiz.type === 'gate') return <Gate {...p} />;
  if (p.quiz.type === 'pitch') return <Pitch {...p} />;
  return <Choice {...p} />;
}

function Choice({ quiz, value, onAnswer, onNext }: Props) {
  const done = typeof value === 'number';
  return (
    <div className="lx-quiz">
      <h2>{quiz.ask}</h2>
      <div className="lx-opts">
        {quiz.options!.map((o, i) => {
          const tone = !done ? '' : quiz.free ? (i === value ? 'is-picked' : 'is-dull') : i === quiz.answer ? 'is-right' : i === value ? 'is-wrong' : 'is-dull';
          return <button key={i} className={`lx-opt ${tone}`} disabled={done} onClick={() => onAnswer(i, i === quiz.answer)}>
            <i aria-hidden="true">{done && !quiz.free && i === quiz.answer ? '✓' : done && !quiz.free && i === value ? '✕' : ['أ', 'ب', 'ج', 'د'][i]}</i><span>{o}</span>
          </button>;
        })}
      </div>
      {done && <button className="lx-btn lx-btn--main" onClick={onNext}>كمّل</button>}
    </div>
  );
}

function Gate({ quiz, img, value, onAnswer, onNext }: Props) {
  const cases = quiz.cases!;
  const finished = Array.isArray(value) ? value as boolean[] : null;
  const [picks, setPicks] = useState<boolean[]>([]);
  const [flash, setFlash] = useState<boolean | null>(null);
  const i = picks.length;
  const pick = (v: boolean) => {
    if (flash !== null || finished) return;
    const ok = v === cases[i].pass;
    setFlash(ok);
    setTimeout(() => {
      const next = [...picks, v];
      setFlash(null); setPicks(next);
      if (next.length === cases.length) onAnswer(next, next.every((x, k) => x === cases[k].pass));
    }, 850);
  };
  if (finished) return (
    <div className="lx-quiz">
      <h2>{finished.filter((v, k) => v === cases[k].pass).length} من {cases.length} صح</h2>
      <ul className="lx-guests">
        {cases.map((c, k) => <li key={c.img} className={finished[k] === c.pass ? 'is-right' : 'is-wrong'}>
          <img src={img(`p-${c.img}`)} alt="" /><b>{c.pass ? 'يعبر' : 'ممنوع'}</b><small>{c.what}</small>
        </li>)}
      </ul>
      <button className="lx-btn lx-btn--main" onClick={onNext}>كمّل</button>
    </div>
  );
  const c = cases[Math.min(i, cases.length - 1)];
  return (
    <div className="lx-quiz lx-gate">
      <h2>{quiz.ask} <small>{Math.min(i + 1, cases.length)} من {cases.length}</small></h2>
      <div key={i} className={`lx-guest ${flash === null ? '' : flash ? 'is-right' : 'is-wrong'}`}>
        <img src={img(`p-${c.img}`)} alt="" />
        <div><b>{c.who}</b><p>{c.what}</p></div>
        {flash !== null && <em>{flash ? '✓' : c.pass ? 'هذا يعبر' : 'هذا ممنوع'}</em>}
      </div>
      <div className="lx-gate__btns">
        <button className="lx-btn lx-btn--go" onClick={() => pick(true)}>يعبر</button>
        <button className="lx-btn lx-btn--stop" onClick={() => pick(false)}>ممنوع</button>
      </div>
    </div>
  );
}

function Pitch({ quiz, onPitch, onNext, onMicStart, onBusy }: Props) {
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const [res, setRes] = useState<PitchResult | null>(null);
  const [writing, setWriting] = useState(false);
  const [text, setText] = useState('');
  const send = async (input: { blob?: Blob; text?: string; seconds?: number }) => {
    setBusy(true); setErr('');
    try { setRes(await onPitch(input)); } catch (e: any) { setErr(e.message); } finally { setBusy(false); }
  };
  if (res) return (
    <div className="lx-quiz lx-verdict">
      <h2><span className={`lx-mark ${res.score >= 75 ? 'is-good' : res.score >= 50 ? 'is-mid' : 'is-low'}`}>{res.score}</span> من 100</h2>
      <div className="lx-verdict__body">
        {res.good.map((g, i) => <p key={`g${i}`} className="is-good">{g}</p>)}
        {res.wrong.map((w, i) => <p key={`w${i}`} className="is-low">«{w.said}» ← الصح: {w.correct}</p>)}
        {res.fix.map((f, i) => <p key={`f${i}`} className="is-mid">{f}</p>)}
        {res.better && <details open><summary>نسخة تگدر تحفظها</summary><p>{res.better}</p></details>}
      </div>
      <div className="lx-row">
        <button className="lx-btn" onClick={() => setRes(null)}>أعيدها</button>
        <button className="lx-btn lx-btn--main" onClick={onNext}>عرض النتيجة</button>
      </div>
    </div>
  );
  return (
    <div className="lx-quiz lx-pitch">
      <h2>{quiz.ask}</h2>
      <ul className="lx-tips">{quiz.tips?.map(t => <li key={t}>{t}</li>)}</ul>
      {busy ? <div className="lx-wait"><span className="lx-dots3"><i /><i /><i /></span><b>أسمع كلامك وأقيّمه</b></div>
        : writing ? (
          <form className="lx-say" onSubmit={e => { e.preventDefault(); if (text.trim()) void send({ text }); }}>
            <textarea rows={3} value={text} onChange={e => setText(e.target.value)} placeholder="اكتب ما تگوله للدكتور" aria-label="كلامك للدكتور" />
            <button className="lx-btn lx-btn--main" disabled={!text.trim()}>أرسل</button>
          </form>
        ) : <MicButton seconds={quiz.seconds ?? 30} label="ادوس واحچي" onStart={onMicStart} onError={setErr} onDone={r => void send(r)} />}
      {err && <p className="lx-err" role="alert">{err}</p>}
      {!busy && <div className="lx-row">
        <button className="lx-link" onClick={() => { onBusy(); setWriting(w => !w); setErr(''); }}>{writing ? 'أحچي بالمايك' : 'أكتب بدل ما أحچي'}</button>
        <button className="lx-link" onClick={onNext}>أتخطاه (ينقص 30 درجة)</button>
      </div>}
    </div>
  );
}
