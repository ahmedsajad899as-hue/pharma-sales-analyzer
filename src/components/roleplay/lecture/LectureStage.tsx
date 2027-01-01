import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Hand, Pause, Play, RotateCcw, X } from 'lucide-react';
import { useBackHandler } from '../../../hooks/useBackHandler';
import { captionAt, mouthTrack, mulawDecode, spokenAt, stateAt, wavBlob, type Faq, type Lecture, type Pose, type Quiz, type View } from '../../../lib/lecture';
import type { Call } from '../shared';
import ReportAiButton from '../../ReportAiButton';
import DotField from './DotField';
import QuizPanel, { MicButton, type PitchResult } from './QuizPanel';
import Scene, { SCENE_IMAGES } from './Scenes';
import SlideView from './SlideView';
import Trainer from './Trainer';
import './lecture.css';

// ════════════════════════════════════════════════════════════════════════════
// المحاضرة الحيّة: مدرّب يتكلم، والكاميرا والمشاهد تتبع كلامه، والمندوب يقاطعه أو يُختبر.
//
// عنصرا صوت فقط: main للفصل، و voice لكل ما عداه (أسئلة، ردود، أجوبة). الاثنان يُفتحان من
// ضغطة «ابدأ» لأن الآيفون لا يسمح بتشغيل عنصر لم يلمسه المستخدم. الصوت يُنزَّل كاملاً قبل
// التشغيل حتى لا ينقطع الشرح مع ضعف النت.
//
// الشرح يستمر وحده: بعد جواب السؤال، وبعد الرد على مقاطعة، وبعد الرجوع للتطبيق، وحتى السؤال
// الذي لا يجيبه أحد يُتخطى بعد مهلة. الأزرار موجودة لمن يريد أن يسبق.
// ════════════════════════════════════════════════════════════════════════════

const IDLE = { choice: 25, spot: 25, gate: 25, pitch: 45 }; // ثواني انتظار الجواب قبل أن نكمل بدونه
const AFTER_ANSWER = 6; // ثواني بعد جواب المقاطعة قبل الرجوع للشرح

const API = import.meta.env.VITE_API_URL || '';
export interface LectureInfo {
  key: string; title: string; subtitle: string; trainer: string; minutes: number; source: string; dir: string; palette: Lecture['palette'];
  chapters: string[]; itemId: number; itemName: string; published: boolean; publishedBy: string | null; photos: string[]; best: number | null; times: number;
  resume: { runId: number; chapter: number; answers: Record<string, unknown> } | null;
}
interface RunResult { score: number | null; quizScore: number; pitch: PitchResult | null; weak: string[]; pitchWeight: number }
interface Answer { /** لجواب الذكاء، لا للأسئلة الجاهزة */ id?: number; heard: string; answer: string; known: boolean; view: View | null }
type Phase = { k: 'cover' } | { k: 'load'; i: number } | { k: 'chapter'; i: number } | { k: 'quiz'; i: number; pre: boolean } | { k: 'result' } | { k: 'fail'; i: number; msg: string };
type Ask = { s: 'ready' } | { s: 'wait' } | { s: 'answer'; a: Answer };

interface Props {
  info: LectureInfo; isManager: boolean; call: Call;
  onClose: () => void; onPractice: (itemId: number) => void;
}

export default function LectureStage({ info, isManager, call, onClose, onPractice }: Props) {
  const [lec, setLec] = useState<Lecture | null>(null);
  const [phase, setPhase] = useState<Phase>({ k: 'cover' });
  const [ask, setAsk] = useState<Ask | null>(null);
  const [playing, setPlaying] = useState(false);
  const [answers, setAnswers] = useState<Record<string, unknown>>({});
  const [reached, setReached] = useState(0);
  const [rate, setRate] = useState(1);
  const [frame, setFrame] = useState<{ view: View | null; pose: Pose; hint: boolean; cap: string; word: number }>({ view: null, pose: 'open', hint: false, cap: '', word: 0 });
  const [speech, setSpeech] = useState<{ pose: Pose } | null>(null);
  const [error, setError] = useState('');
  const [result, setResult] = useState<RunResult | null>(null);
  const [draft, setDraft] = useState('');
  const [auto, setAuto] = useState(false);            // جواب المقاطعة خلص، والعد التنازلي للرجوع شغّال
  const [touch, setTouch] = useState(0);              // كل لمسة على السؤال تعيد مهلته
  const [busy, setBusy] = useState(false);            // المندوب يسجّل أو يكتب: لا تتخطَّ السؤال

  const main = useRef<HTMLAudioElement>(null!), voice = useRef<HTMLAudioElement>(null!);
  if (!main.current) { main.current = new Audio(); voice.current = new Audio(); }
  const said = useRef<{ text: string; part: string; from: number; mouth: string; w?: number[] } | null>(null);
  const token = useRef(0), go = useRef(0), askTurn = useRef(0), runId = useRef(0), seconds = useRef(0), level = useRef(0), alive = useRef(true), away = useRef(false);
  const urls = useRef(new Map<string, Promise<string>>());
  const now = useRef({ phase, ask, answers, lec, reached });
  now.current = { phase, ask, answers, lec, reached };

  const media = useCallback((f: string) => `${API}/uploads/lectures/${info.dir}/${f}`, [info.dir]);
  const img = useCallback((n: string) => media(`${n}.webp`), [media]);
  const slide = useCallback((n: number) => media(`s${String(n).padStart(2, '0')}.webp`), [media]);

  // ── تنزيل الوسائط ──
  const load = useCallback((file: string) => {
    let p = urls.current.get(file);
    if (!p) {
      p = fetch(media(file)).then(r => { if (!r.ok) throw new Error(`HTTP ${r.status}`); return r.blob(); }).then(b => URL.createObjectURL(b));
      p.catch(() => urls.current.delete(file));
      urls.current.set(file, p);
    }
    return p;
  }, [media]);
  const warm = useCallback((l: Lecture, i: number) => {
    const c = l.chapters[i];
    if (!c) return;
    const quiet = (f?: string) => { if (f) void load(f).catch(() => {}); };
    quiet(c.audio);
    quiet(l.clips.skip?.file);
    for (const q of [c.pre, c.quiz]) for (const k of [q?.askClip, q?.okClip, q?.noClip]) quiet(k && l.clips[k]?.file);
    for (const q of c.cues) if (q.view?.kind === 'slide') new Image().src = slide(q.view.n);
  }, [load, slide]);

  useEffect(() => {
    alive.current = true;
    call<Lecture>(`/lectures/${info.key}`).then(l => { if (alive.current) { setLec(l); warm(l, info.resume?.chapter ?? 0); for (const n of SCENE_IMAGES) new Image().src = img(n); } }).catch(e => setError(e.message));
    const cache = urls.current, a = main.current, v = voice.current;
    return () => { alive.current = false; a.pause(); v.pause(); a.removeAttribute('src'); v.removeAttribute('src'); for (const p of cache.values()) void p.then(u => URL.revokeObjectURL(u)).catch(() => {}); cache.clear(); };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // ── الكلام القصير ──
  const hush = useCallback(() => { token.current++; said.current = null; voice.current.pause(); setSpeech(null); }, []);
  /** يشغّل مقطعاً بصوت المدرّب وينتهي بانتهائه (أو بمقاطعته). يرجع false إذا قُطع. part = ما يُلفظ منه إن كان جزءاً. */
  const say = useCallback(async (url: string, mouth: string, text: string, pose: Pose, from = 0, part = text, w?: number[]) => {
    hush();
    const t = token.current, v = voice.current;
    said.current = { text, part, from, mouth, w };
    setSpeech({ pose });
    v.src = url;
    const ended = new Promise<void>(res => { v.onended = () => res(); v.onerror = () => res(); });
    try { await v.play(); await ended; } catch { /* قُطع أو مُنع: النص يبقى ظاهراً */ }
    if (token.current !== t) return false;
    hush();
    return true;
  }, [hush]);
  const clip = useCallback(async (id: string | undefined, pose: Pose) => {
    const c = id && now.current.lec?.clips[id];
    if (!c) return true;
    const t = token.current;
    const url = await load(c.file).catch(() => '');
    if (token.current !== t || !alive.current) return false;
    return url ? say(url, c.mouth, c.text, pose, 0, c.text, c.w) : true;
  }, [load, say]);

  // ── سير المحاضرة ──
  const save = useCallback((extra: Record<string, unknown> = {}) => runId.current
    ? call<RunResult>(`/lecture-runs/${runId.current}`, { method: 'PUT', json: { answers: now.current.answers, chapter: now.current.reached, seconds: Math.round(seconds.current), ...extra } })
    : Promise.reject(new Error('')), [call]);

  const play = useCallback(async () => {
    main.current.playbackRate = rate;
    try { await main.current.play(); setPlaying(true); } catch { setPlaying(false); }
  }, [rate]);

  const chapter = useCallback(async (i: number, skipPre = false) => {
    const l = now.current.lec!, turn = ++go.current;
    hush(); main.current.pause(); setPlaying(false); setAsk(null); setError('');
    const c = l.chapters[i];
    if (c.pre && !skipPre && now.current.answers[c.pre.id] === undefined) { setPhase({ k: 'quiz', i, pre: true }); void clip(c.pre.askClip, 'finger'); warm(l, i); return; }
    setPhase({ k: 'load', i });
    try {
      const url = await load(c.audio);
      if (!alive.current || go.current !== turn) return; // خرج أو اختار فصلاً آخر أثناء التنزيل
      main.current.src = url;
      setReached(r => Math.max(r, i)); setPhase({ k: 'chapter', i });
      await play(); warm(l, i + 1);
    } catch { if (alive.current && go.current === turn) setPhase({ k: 'fail', i, msg: 'ما نزل صوت الفصل. تأكد من الإنترنت وجرّب مرة ثانية.' }); }
  }, [clip, hush, load, play, warm]);

  const finish = useCallback(async () => {
    hush(); setPhase({ k: 'result' }); setResult(null); setError('');
    try { const r = await save({ done: true, chapter: now.current.lec!.chapters.length }); setResult(r); void clip('bye', 'cheer'); }
    catch (e: any) { setError(e.message || 'ما انحفظت النتيجة.'); }
  }, [clip, hush, save]);

  const next = useCallback(() => {
    const p = now.current.phase, l = now.current.lec!;
    if (p.k === 'quiz' && p.pre) { void chapter(p.i, true); return; }
    const i = p.k === 'chapter' || p.k === 'quiz' ? p.i : 0;
    setReached(r => Math.max(r, Math.min(i + 1, l.chapters.length - 1)));
    if (i + 1 < l.chapters.length) void chapter(i + 1); else void finish();
  }, [chapter, finish]);

  useEffect(() => {
    const a = main.current;
    a.onended = () => {
      setPlaying(false);
      const p = now.current.phase;
      if (p.k !== 'chapter') return;
      const q = now.current.lec!.chapters[p.i].quiz;
      if (!q || (q.type !== 'pitch' && now.current.answers[q.id] !== undefined)) { next(); return; }
      setPhase({ k: 'quiz', i: p.i, pre: false });
      void clip(q.askClip, 'finger');
    };
    a.onpause = () => setPlaying(false);
    a.onplay = () => setPlaying(true);
  }, [clip, next]);

  const begin = async (from: number, resume: LectureInfo['resume'], redo?: string) => {
    // فتح عنصري الصوت من الضغطة نفسها
    const silent = URL.createObjectURL(wavBlob(new Int16Array(480), 24000));
    for (const el of [main.current, voice.current]) { el.src = silent; void el.play().catch(() => {}); }
    setError('');
    try {
      if (resume) { runId.current = resume.runId; setAnswers(resume.answers); now.current.answers = resume.answers; setReached(resume.chapter); }
      else {
        // redo: مراجعة فصل ضعيف بعد النتيجة — الجلسة الجديدة ترث أجوبة السابقة عدا سؤاله
        const { [redo ?? '']: _drop, ...kept } = redo ? now.current.answers : {};
        runId.current = (await call<{ id: number }>(`/lectures/${info.key}/runs`, { json: redo ? { from: runId.current } : {} })).id;
        setAnswers(kept); now.current.answers = kept; seconds.current = 0;
      }
      void chapter(from);
    } catch (e: any) { setError(e.message); }
  };

  const answer = (q: Quiz, value: number | boolean[], correct: boolean) => {
    if (now.current.phase.k !== 'quiz') return; // انتقل لفصل آخر قبل أن تكتمل حركة آخر جواب
    const all = { ...now.current.answers, [q.id]: value };
    now.current.answers = all; setAnswers(all);
    void save().catch(() => {});
    void clip(correct ? q.okClip : q.noClip, correct ? 'cheer' : 'open').then(async done => {
      // نترك لحظة يشوف بها الجواب الصحيح، ثم نكمل
      const p = now.current.phase;
      if (!done) return;
      await new Promise(r => setTimeout(r, q.free ? 0 : q.type === 'gate' ? 3500 : 1300));
      if (alive.current && now.current.phase === p && !now.current.ask && !document.hidden) next();
    });
  };

  // ── لا أحد أجاب: نكمل بدونه، ويبقى الفصل ضمن «راجع» بالنتيجة ──
  const quizOn = phase.k === 'quiz' && lec ? (phase.pre ? lec.chapters[phase.i].pre! : lec.chapters[phase.i].quiz!) : null;
  const waiting = !!quizOn && answers[quizOn.id] === undefined && !ask && !speech && !busy;
  useEffect(() => { setBusy(false); }, [quizOn?.id]);
  useEffect(() => {
    if (!waiting || !quizOn) return;
    const p = now.current.phase;
    const t = setTimeout(() => {
      if (document.hidden) { setTouch(n => n + 1); return; }
      void clip('skip', 'open').then(done => { if (done && now.current.phase === p && !now.current.ask && now.current.answers[quizOn.id] === undefined) next(); });
    }, IDLE[quizOn.type] * 1000);
    return () => clearTimeout(t);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [waiting, quizOn?.id, touch]);

  // ── المقاطعة ──
  const raise = () => {
    if (now.current.ask) return;
    askTurn.current++;
    main.current.pause(); setAsk({ s: 'ready' }); setError('');
    void clip('open', 'listen');
  };
  const lower = () => {
    askTurn.current++; hush(); setAsk(null); setAuto(false); setError(''); setDraft('');
    const p = now.current.phase;
    if (p.k === 'quiz') { // قاطع بعد أن جاوب: لا ننتظر منه ضغطة ثانية
      const c = now.current.lec!.chapters[p.i], q = p.pre ? c.pre! : c.quiz!;
      if (now.current.answers[q.id] !== undefined) next();
    }
    if (p.k !== 'chapter') return;
    // نرجع لبداية الجملة التي قُطعت حتى يلتقط المندوب السياق
    const c = now.current.lec!.chapters[p.i], t = main.current.currentTime;
    main.current.currentTime = Math.max(0, (c.beats.filter(b => b.t0 <= t + 0.05).at(-1)?.t0 ?? 0) - 0.15);
    void clip('resume', 'open').then(done => { if (done && !now.current.ask && now.current.phase.k === 'chapter') void play(); });
  };
  useEffect(() => {
    if (!auto) return;
    const t = setTimeout(() => { if (!document.hidden && !document.querySelector('dialog[open]')) lower(); else setAuto(false); }, AFTER_ANSWER * 1000);
    return () => clearTimeout(t);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [auto]);
  /** wanted: هل ما زال المندوب ينتظر هذا الصوت؟ يصل بعد ثوانٍ وقد يكون أكمل المحاضرة. */
  const speakBlob = async (path: string, text: string, pose: Pose, wanted: () => boolean) => {
    // الجملة الأولى تصل أسرع، والباقي يُنزَّل أثناء كلامها
    const get = (n: number) => call<{ rate: number; mulaw: string; text: string; from: number; parts: number }>(`${path}?part=${n}`);
    let r = await get(0);
    const rest = r.parts > 1 ? get(1) : null;
    rest?.catch(() => {});
    for (let n = 0; ; n++) {
      if (!alive.current || !wanted()) return;
      const pcm = mulawDecode(Uint8Array.from(atob(r.mulaw), c => c.charCodeAt(0)));
      const url = URL.createObjectURL(wavBlob(pcm, r.rate));
      const done = await say(url, mouthTrack(pcm, r.rate), text, pose, r.from, r.text);
      URL.revokeObjectURL(url);
      if (!done || n || !rest) return;
      r = await rest;
    }
  };
  const send = async (input: { blob?: Blob; text?: string }) => {
    const mine = ++askTurn.current, wanted = () => askTurn.current === mine;
    setAsk({ s: 'wait' }); setError('');
    void clip('thinking', 'think');
    const form = new FormData();
    if (input.blob) form.append('audio', input.blob, 'q'); else form.append('text', input.text!);
    const p = now.current.phase;
    form.append('chapter', String('i' in p ? p.i : 0));
    try {
      const r = await call<Answer & { id: number }>(`/lecture-runs/${runId.current}/ask`, { form });
      if (!wanted()) return;
      setDraft('');
      setAsk({ s: 'answer', a: r });
      let heard = true;
      await speakBlob(`/lecture-asks/${r.id}/voice`, r.answer, 'open', wanted).catch(() => { heard = false; if (wanted()) setError('الصوت ما وصل، هذا الجواب مكتوب.'); });
      if (heard && wanted()) setAuto(true); // بلا صوت: نتركه يقرأ على راحته
    } catch (e: any) { if (!wanted()) return; hush(); setAsk({ s: 'ready' }); setError(e.message); }
  };
  const quick = (f: Faq) => { const mine = ++askTurn.current; setError(''); setAsk({ s: 'answer', a: { heard: f.q, answer: f.a, known: true, view: f.view } }); void clip(f.clip, 'open').then(done => { if (done && askTurn.current === mine) setAuto(true); }); };

  const pitch = async (input: { blob?: Blob; text?: string; seconds?: number }) => {
    void clip('judging', 'think');
    const form = new FormData();
    if (input.blob) form.append('audio', input.blob, 'p'); else form.append('text', input.text!);
    form.append('seconds', String(Math.round(input.seconds ?? 0)));
    try {
      const r = await call<PitchResult>(`/lecture-runs/${runId.current}/pitch`, { form });
      void speakBlob(`/lecture-runs/${runId.current}/pitch-voice`, r.say, r.score >= 60 ? 'open' : 'finger', () => now.current.phase.k === 'quiz' && !now.current.ask).catch(() => {});
      return r;
    } catch (e) { hush(); throw e; }
  };

  // ── حلقة العرض ──
  const chapterNow = lec && 'i' in phase ? lec.chapters[phase.i] : null;
  useEffect(() => {
    let raf = 0, key = '', last = performance.now();
    const tick = (ts: number) => {
      raf = requestAnimationFrame(tick);
      const { phase: p, ask: q, lec: l } = now.current;
      if (!main.current.paused) seconds.current += Math.min(1, (ts - last) / 1000);
      last = ts;
      const s = said.current, v = voice.current;
      let view: View | null = null, pose: Pose = 'calm', hint = false, text = '', pos = 0;
      if (l && p.k === 'chapter') {
        const f = stateAt(l.chapters[p.i], main.current.currentTime);
        view = f.view; pose = f.pose; hint = f.ask; text = l.chapters[p.i].beats[f.beat]?.text ?? ''; pos = f.word;
      }
      if (q) { text = q.s === 'answer' ? q.a.answer : ''; pos = text.length; view = q.s === 'answer' ? q.a.view ?? view : view; hint = false; }
      if (s && v.duration) { text = s.text; pos = s.from + spokenAt(s.part, v.currentTime, 0, v.duration, s.w); }
      // جواب السؤال يُعرض كاملاً: يصل مكتوباً قبل صوته
      const c = q?.s === 'answer' ? { text, start: 0 } : captionAt(text, pos);
      const word = pos >= text.length ? 999 : c.text.slice(0, Math.max(0, pos - c.start)).split(' ').length - 1;
      const k = `${JSON.stringify(view)}|${pose}|${hint}|${c.text}|${word}`;
      if (k !== key) { key = k; setFrame({ view, pose, hint, cap: c.text, word }); }
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, []);

  // الشاشة لا تنطفئ، والصوت يقف إذا طلع المندوب من التطبيق
  const live = phase.k !== 'cover' && phase.k !== 'result';
  useEffect(() => {
    if (!live) return;
    let lock: { release: () => Promise<void> } | null = null, off = false;
    (navigator as any).wakeLock?.request('screen').then((x: any) => { if (off) void x.release(); else lock = x; }).catch(() => {});
    const hide = () => {
      if (document.hidden) { away.current = !main.current.paused; main.current.pause(); hush(); return; }
      // رجع: نكمل من حيث وقفنا بلا ضغطة
      const { phase: p, ask: q, answers: got, lec: l } = now.current;
      if (away.current) { away.current = false; if (p.k === 'chapter' && !q) void play(); }
      else if (p.k === 'quiz' && !q && l) { const c = l.chapters[p.i], z = p.pre ? c.pre! : c.quiz!; if (z.type !== 'pitch' && got[z.id] !== undefined) next(); }
    };
    document.addEventListener('visibilitychange', hide);
    return () => { off = true; void lock?.release().catch(() => {}); document.removeEventListener('visibilitychange', hide); };
  }, [live, hush, play, next]);

  const toggle = () => { hush(); if (playing) main.current.pause(); else void play(); };
  const back = () => {
    const c = chapterNow!, t = main.current.currentTime;
    const beat = c.beats.filter(b => b.t0 < t - 1.5).at(-1);
    main.current.currentTime = Math.max(0, (beat?.t0 ?? 0) - 0.1);
  };
  const leave = () => { if (live) void save().catch(() => {}); onClose(); };
  useBackHandler([[!!ask, lower], [true, leave]]);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.target as HTMLElement).closest?.('textarea,input,button')) return;
      if (e.key === 'Escape') { if (now.current.ask) lower(); else leave(); }
      if (now.current.phase.k !== 'chapter' || now.current.ask) return;
      if (e.key === ' ') { e.preventDefault(); toggle(); }
      if (e.key === 'ArrowRight') back();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  const n = info.chapters.length;
  const progress = useCallback(() => {
    const p = now.current.phase;
    if (p.k === 'cover') return 0;
    if (p.k === 'result') return 1;
    const inside = p.k === 'chapter' ? main.current.currentTime / (main.current.duration || 1) : p.k === 'quiz' && !p.pre ? 1 : 0;
    return (p.i + inside) / n;
  }, [n]);
  const speaker = useCallback(() => {
    if (said.current) return { el: voice.current, mouth: said.current.mouth };
    const p = now.current.phase;
    return p.k === 'chapter' && now.current.lec ? { el: main.current, mouth: now.current.lec.chapters[p.i].mouth } : null;
  }, []);

  const quizNow = quizOn;
  // وضعيتا الاستماع والتفكير وجههما ثابت: أثناء الكلام نستعمل وضعية فمها يتحرك
  const talk: Pose | null = speech && (speech.pose === 'listen' ? 'open' : speech.pose === 'think' ? 'calm' : speech.pose);
  const pose: Pose = talk ?? (ask?.s === 'wait' ? 'think' : ask?.s === 'ready' ? 'listen' : frame.pose);
  const faqs = useMemo(() => (lec && chapterNow ? [...lec.faqs].sort((a, b) => Number(b.at.includes(chapterNow.id)) - Number(a.at.includes(chapterNow.id))).slice(0, 4) : []), [lec, chapterNow]);

  const photos = useMemo(() => (lec?.photos ?? []).map(media), [lec, media]);

  // ── الشاشات ──
  const canvas = (v: View | null) => !v ? null : v.kind === 'slide' ? <SlideView view={v} src={slide} /> : <Scene id={v.id} step={v.step} a={img} photos={photos} />;
  const spot = (q: Quiz) => {
    const val = answers[q.id];
    return (
      <SlideView view={{ kind: 'slide', n: q.slide!, cam: q.cam! }} src={slide}>
        {q.spots!.map((r, i) => <button key={i} className={`lx-spot ${typeof val === 'number' ? (i === q.answer ? 'is-right' : i === val ? 'is-wrong' : 'is-dull') : ''}`} disabled={typeof val === 'number'} aria-label={`الصورة ${i + 1}`}
          style={{ left: `${r[0] * 100}%`, top: `${r[1] * 100}%`, width: `${r[2] * 100}%`, height: `${r[3] * 100}%` }} onClick={() => answer(q, i, i === q.answer)} />)}
      </SlideView>
    );
  };

  // يبقى مركّباً تحت لوحة المقاطعة حتى لا يضيع تقدّم «البوّاب» أو نتيجة التحدي
  const panel = quizNow && quizNow.type !== 'spot' && <div key={quizNow.id} style={{ display: ask ? 'none' : 'contents' }}>
    <QuizPanel quiz={quizNow} img={img} value={answers[quizNow.id]} onAnswer={(v, ok) => answer(quizNow, v, ok)} onNext={next} onPitch={pitch} onMicStart={() => { setBusy(true); hush(); }} onBusy={() => setBusy(true)} /></div>;
  let screen;
  if (ask && ask.s !== 'answer') screen = (
    <div className="lx-quiz lx-ask">
      {ask.s === 'wait' ? <div className="lx-wait"><span className="lx-dots3"><i /><i /><i /></span><b>يراجع سؤالك</b></div> : <>
        <h2>شنو سؤالك؟</h2>
        <MicButton seconds={25} label="ادوس واسأل" onStart={hush} onError={setError} onDone={r => void send({ blob: r.blob })} />
        <form className="lx-say" onSubmit={e => { e.preventDefault(); if (draft.trim()) { hush(); void send({ text: draft }); } }}>
          <input value={draft} onChange={e => setDraft(e.target.value)} placeholder="أو اكتب سؤالك" aria-label="سؤالك" maxLength={600} />
          <button className="lx-btn lx-btn--main" disabled={!draft.trim()}>اسأل</button>
        </form>
        <div className="lx-chips">{faqs.map(f => <button key={f.id} onClick={() => quick(f)}>{f.q}</button>)}</div>
      </>}
      {error && <p className="lx-err" role="alert">{error}</p>}
    </div>
  );
  else if (ask) screen = <>{canvas(ask.a.view ?? frame.view)}<div className="lx-heard">{ask.a.heard}</div></>;
  else if (quizNow) screen = quizNow.type === 'spot' && <>{spot(quizNow)}{typeof answers[quizNow.id] === 'number' && <button className="lx-btn lx-btn--main lx-over" onClick={next}>كمّل</button>}</>;
  else if (phase.k === 'chapter') screen = <>{canvas(frame.view)}<div key={phase.i} className="lx-title"><small>{phase.i + 1}</small><b>{chapterNow!.title}</b></div></>;
  else if (phase.k === 'fail') screen = <div className="lx-quiz"><h2>{phase.msg}</h2><button className="lx-btn lx-btn--main" onClick={() => void chapter(phase.i, true)}>جرّب مرة ثانية</button></div>;
  else screen = <div className="lx-quiz"><div className="lx-wait"><span className="lx-dots3"><i /><i /><i /></span><b>نجهّز الفصل</b></div></div>;

  const words = frame.cap.split(' ');
  const mode = phase.k === 'cover' ? 'cover' : phase.k === 'result' ? 'result' : ask && ask.s !== 'answer' ? 'panel' : quizNow && quizNow.type !== 'spot' ? 'panel' : 'show';

  return createPortal(
    <div className={`lx lx--${mode} notranslate`} translate="no" dir="rtl" role="dialog" aria-modal="true" aria-label={info.title}>
      <DotField progress={progress} level={() => level.current} from={info.palette.from} to={info.palette.to} />
      <header className="lx-head">
        <button className="lx-icon" onClick={leave} aria-label="خروج"><X /></button>
        <div className="lx-head__t"><b>{phase.k === 'cover' || phase.k === 'result' ? info.itemName : chapterNow?.title}</b>{live && <small>الفصل {'i' in phase ? phase.i + 1 : 1} من {n}</small>}</div>
        {live && <button className="lx-speed" onClick={() => { const r = rate === 1 ? 1.25 : rate === 1.25 ? 1.5 : rate === 1.5 ? 0.85 : 1; setRate(r); main.current.playbackRate = r; }} aria-label="سرعة الكلام">{rate}×</button>}
      </header>

      {phase.k === 'cover' ? (
        <main className="lx-cover">
          <div className="lx-cover__txt">
            <h1>{info.title.split(':')[0]}<span>{info.title.split(':')[1]}</span></h1>
            <p>{info.subtitle}</p>
            <div className="lx-row">
              {info.resume && <button className="lx-btn lx-btn--main" disabled={!lec} onClick={() => void begin(info.resume!.chapter, info.resume)}>كمّل من «{info.chapters[info.resume.chapter]}»</button>}
              <button className={`lx-btn ${info.resume ? '' : 'lx-btn--main'}`} disabled={!lec} onClick={() => void begin(0, null)}>{lec ? (info.resume ? 'من البداية' : 'ابدأ المحاضرة') : 'لحظة…'}</button>
            </div>
            <ul className="lx-cover__facts"><li>{info.minutes} دقائق + الأسئلة</li><li>ارفع الصوت أو استعمل السماعات</li><li>قاطع {info.trainer} بأي لحظة</li></ul>
            {error && <p className="lx-err" role="alert">{error}</p>}
            <small className="lx-src">{info.source}. المدرّب شخصية افتراضية بالذكاء الاصطناعي.</small>
          </div>
          <div className="lx-cover__man"><Trainer pose="open" img={img} voice={speaker} /></div>
        </main>
      ) : phase.k === 'result' ? (
        <main className="lx-cover lx-result">
          <div className="lx-cover__txt">
            {result ? <>
              <h1>{result.score}<span>من 100</span></h1>
              <p>الأسئلة {result.quizScore}٪ · تحدي العشرين ثانية {result.pitch ? `${result.pitch.score}٪` : 'ما جرّبته'}</p>
              {!!result.weak.length && lec && <div className="lx-weak"><b>راجع هاي الفصول</b><div className="lx-chips">{result.weak.map(w => { const i = lec.chapters.findIndex(c => c.id === w); return <button key={w} onClick={() => void begin(i, null, lec.chapters[i].quiz!.id)}>{lec.chapters[i].title}</button>; })}</div></div>}
              <div className="lx-row">
                <button className="lx-btn lx-btn--main" onClick={() => { hush(); onPractice(info.itemId); }}>جرّبها ويا دكتور</button>
                <button className="lx-btn" onClick={leave}>خلصت</button>
              </div>
            </> : error ? <><p className="lx-err" role="alert">{error}</p><button className="lx-btn lx-btn--main" onClick={() => void finish()}>احفظ النتيجة مرة ثانية</button></>
              : <div className="lx-wait"><span className="lx-dots3"><i /><i /><i /></span><b>نحسب درجتك</b></div>}
          </div>
          <div className="lx-cover__man"><Trainer pose={talk ?? 'cheer'} img={img} voice={speaker} onLevel={v => { level.current = v; }} /></div>
        </main>
      ) : <>
        <main className="lx-main">
          <section className="lx-screen" onPointerDown={() => setTouch(n => n + 1)}>{panel}{screen}{waiting && <span key={`${quizNow!.id}${touch}`} className="lx-idle" style={{ ['--auto' as string]: `${IDLE[quizNow!.type]}s` }} />}</section>
          <div className="lx-man"><Trainer pose={pose} img={img} voice={speaker} onLevel={v => { level.current = v; }} /></div>
          <p className={`lx-cap ${ask?.s === 'answer' && frame.cap.length > 90 ? 'lx-cap--long' : ''}`} aria-live="off">{frame.cap && words.map((w, i) => <span key={i} className={i === frame.word ? 'is-now' : i < frame.word ? 'is-past' : ''}>{w} </span>)}</p>
        </main>
        <footer className="lx-foot">
          {ask ? <>
            {error && ask.s === 'answer' && <span className="lx-err">{error}</span>}
            {ask.s === 'answer' && <button className="lx-btn" onClick={() => { askTurn.current++; hush(); setAuto(false); setError(''); setAsk({ s: 'ready' }); }}>سؤال ثاني</button>}
            {ask.s === 'answer' && ask.a.id && <ReportAiButton feature="lecture-ask" refId={ask.a.id} question={ask.a.heard} content={ask.a.answer} className="lx-btn" />}
            <button className={`lx-btn lx-btn--main ${auto ? 'lx-auto' : ''}`} style={{ ['--auto' as string]: `${AFTER_ANSWER}s` }} onClick={lower}>{phase.k === 'quiz' ? 'ارجع للسؤال' : 'كمّل المحاضرة'}</button>
          </> : <>
            <button className="lx-icon lx-icon--play" disabled={phase.k !== 'chapter'} onClick={toggle} aria-label={playing ? 'إيقاف' : 'تشغيل'}>{playing ? <Pause /> : <Play />}</button>
            <button className="lx-icon" disabled={phase.k !== 'chapter'} onClick={back} aria-label="عيد الجملة"><RotateCcw /></button>
            <nav className="lx-track" aria-label="الفصول">
              {info.chapters.map((t, i) => <button key={t} title={t} aria-label={`الفصل ${i + 1}: ${t}`} disabled={!isManager && i > reached}
                className={'i' in phase && i === phase.i ? 'is-now' : i < ('i' in phase ? phase.i : 0) ? 'is-past' : ''} onClick={() => void chapter(i)}><i /></button>)}
            </nav>
            <button className={`lx-hand ${frame.hint ? 'is-hint' : ''}`} onClick={raise}><Hand aria-hidden="true" /><span>عندي سؤال</span></button>
          </>}
        </footer>
      </>}
    </div>,
    document.body,
  );
}
