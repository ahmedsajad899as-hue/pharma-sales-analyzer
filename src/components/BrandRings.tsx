// شعار Ordine حيّاً في شاشة الدخول: ثلاثة أقواس تمتلئ مع تعبئة الحقول (level لكل قوس 0..1)،
// وتدور أثناء التحقق، ويضيء «+» حين يكتمل كل شيء. الأقواس نفسها في OrdineLogo.
import './BrandRings.css';

const ARCS = ['M 26 14 A 12 12 0 1 1 14 2', 'M 22.5 14 A 8.5 8.5 0 1 1 14 5.5', 'M 19 14 A 5 5 0 1 1 14 9'];

export type RingLevels = [number, number, number];

export default function BrandRings({ levels, busy = false, failed = false, className = '' }: {
  levels: RingLevels; busy?: boolean; failed?: boolean; className?: string;
}) {
  const full = levels.every(l => l >= 1);
  return (
    <svg className={`br${busy ? ' is-busy' : ''}${failed ? ' is-failed' : ''}${full ? ' is-full' : ''} ${className}`} viewBox="0 0 28 28" fill="none" aria-hidden="true">
      {ARCS.map((d, i) => (
        <g key={d} className="br-ring" style={{ ['--i' as string]: i }}>
          <path className="br-track" d={d} pathLength={1} />
          <path className="br-fill" d={d} pathLength={1} style={{ strokeDashoffset: 1 - Math.max(0, Math.min(1, levels[i])), opacity: levels[i] > 0 ? 1 : 0 }} />
        </g>
      ))}
      <path className="br-plus" d="M16.5 7.5h9M21 3v9" />
    </svg>
  );
}
