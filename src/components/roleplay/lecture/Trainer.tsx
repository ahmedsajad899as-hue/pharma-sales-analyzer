import { useEffect, useRef } from 'react';
import { MOUTH_FPS, type Pose } from '../../../lib/lecture';

const POSES: Pose[] = ['open', 'point', 'finger', 'calm', 'listen', 'think', 'cheer', 'hold'];
// رأس هذه الوضعيات بنفس الموضع بالبكسل، فيُركَّب عليها فم متحرك ورمش. وجه الباقي مرسوم كما هو،
// فلا يتكلم بها المدرّب (LectureStage يبدّلها أثناء الكلام).
const FACE = new Set<Pose>(['open', 'point', 'finger', 'calm', 'cheer', 'hold']);
const FILE: Partial<Record<Pose, string>> = { cheer: 'yay' };
const SHAPES = [0, 1, 2, 3, 4, 5, 6]; // أشكال الفم: lib/lecture.ts

/** ما يتكلم به المدرّب الآن: عنصر الصوت وحركة الفم المحسوبة له. */
export interface Voice { el: HTMLAudioElement; mouth: string }

/**
 * المدرّب: وضعية جسم + فم يتبع الصوت + رمش وتنفّس. الفم يُحدَّث مباشرة على العنصر كل إطار
 * (لا عبر React) حتى يبقى متزامناً على الهواتف الضعيفة.
 */
export default function Trainer({ pose, img, voice, onLevel }: { pose: Pose; img: (n: string) => string; voice: () => Voice | null; onLevel?: (v: number) => void }) {
  const ref = useRef<HTMLDivElement>(null);
  const read = useRef(voice), level = useRef(onLevel);
  read.current = voice; level.current = onLevel;
  useEffect(() => {
    let raf = 0, shape = '', blinkAt = performance.now() + 2500, bob = 0;
    const tick = (now: number) => {
      const el = ref.current;
      if (el) {
        const v = read.current();
        const talking = !!v && !v.el.paused && !v.el.ended;
        const m = talking ? v.mouth[Math.floor((v.el.currentTime + 0.04) * MOUTH_FPS)] ?? '0' : '-';
        if (m !== shape) { shape = m; el.dataset.mouth = m; }
        bob += ((talking && m !== '0' ? 1 : 0) - bob) * 0.12;
        el.style.setProperty('--bob', bob.toFixed(3));
        level.current?.(bob);
        const blink = now > blinkAt;
        if (blink && now > blinkAt + 130) blinkAt = now + 2200 + Math.random() * 3000;
        el.classList.toggle('is-blink', blink);
      }
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, []);
  return (
    <div className={`lx-trainer ${FACE.has(pose) ? 'has-face' : ''}`} ref={ref} data-mouth="-" aria-hidden="true">
      <div className="lx-trainer__body">
        {POSES.map(p => <img key={p} src={img(`t-${FILE[p] ?? p}`)} alt="" className={`lx-pose ${p === pose ? 'is-on' : ''}`} draggable={false} />)}
        <div className="lx-face">
          {SHAPES.map(i => <img key={i} src={img(`t-v${i}`)} alt="" className={`lx-mouth lx-mouth--${i}`} draggable={false} />)}
          <img src={img('t-blink')} alt="" className="lx-blink" draggable={false} />
        </div>
      </div>
    </div>
  );
}
