import { useEffect, useState } from 'react';
import type { Pose } from '../../../lib/lecture';
import DotField from './DotField';
import Scene from './Scenes';
import Trainer from './Trainer';
import './lecture.css';

// عرض حيّ لحركات المحاضرة في «معرض الحركات» (سوبر أدمن) — المكوّنات الحقيقية نفسها بلا صوت.
// المجلد ثابت بين مرات البناء (scripts/lectures/build-lecture.mjs)، والصفحة هناك بلا نداء للمحاضرات.
const MEDIA = `${import.meta.env.VITE_API_URL || ''}/uploads/lectures/potafast-50-3cdea6d686b245b2`;
const img = (n: string) => `${MEDIA}/${n}.webp`;
const POSES: Pose[] = ['open', 'point', 'finger', 'listen', 'think', 'cheer', 'calm', 'hold'];
const STEPS = { factory: 7, race: 6, shield: 3, pack: 7, brand: 8, events: 5 };

export default function LectureDemo({ kind }: { kind: 'trainer' | 'dots' | keyof typeof STEPS }) {
  const [i, setI] = useState(0);
  useEffect(() => { const t = setInterval(() => setI(v => v + 1), 2600); return () => clearInterval(t); }, []);
  return (
    <div className="lx-demo">
      {kind === 'dots' ? <DotField progress={() => (performance.now() / 9000) % 1} level={() => 0} from="#f9a641" to="#6cbf5c" />
        : kind === 'trainer' ? <Trainer pose={POSES[i % POSES.length]} img={img} voice={() => null} />
          : <div className="lx-screen"><Scene id={kind} step={i % STEPS[kind]} a={img} /></div>}
    </div>
  );
}
