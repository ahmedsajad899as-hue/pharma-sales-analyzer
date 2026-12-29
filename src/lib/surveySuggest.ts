/** مطابقة الاسم أثناء كتابته في سيرفي المندوب بالأسماء المسجَّلة (حساب صِرف) */
import { areaKey } from './areaTree';
import { normName } from './surveyFormat';

function lev(a: string, b: string): number {
  if (a === b) return 0;
  let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    for (let j = 1; j <= b.length; j++) {
      cur[j] = a[i - 1] === b[j - 1] ? prev[j - 1] : 1 + Math.min(prev[j], cur[j - 1], prev[j - 1]);
    }
    prev = cur;
  }
  return prev[b.length];
}
const wordSim = (a: string, b: string) => 1 - lev(a, b) / Math.max(a.length, b.length, 1);
/** درجة 0..100 لمدى قرب الاسم المكتوب (q) من اسم مسجَّل (n) — كلاهما مطبَّع. */
export function suggestScore(q: string, n: string): number {
  if (!q || !n) return 0;
  if (q === n) return 100;
  if (q.replace(/ /g, '') === n.replace(/ /g, '')) return 95;
  if (n.startsWith(q)) return 85;
  const qt = q.split(' '), nt = n.split(' ');
  // كل كلمة مكتوبة بداية كلمة في الاسم (أو قريبة منها إملائياً)
  const used = new Set<number>();
  let hit = 0;
  for (const t of qt) {
    let best = -1, bestS = 0;
    nt.forEach((w, i) => {
      if (used.has(i)) return;
      const s = w.startsWith(t) ? 1 : (t.length >= 3 ? wordSim(t, w.slice(0, Math.max(t.length, w.length))) : 0);
      if (s > bestS) { bestS = s; best = i; }
    });
    if (best >= 0 && bestS >= 0.75) { hit++; used.add(best); }
  }
  if (hit === qt.length) return 60 + Math.round(20 * (hit / nt.length));
  if (n.includes(q) && q.length >= 3) return 55;
  if (q.length >= 4 && wordSim(q, n) >= 0.75) return 50;
  return 0;
}
export interface SuggestDoctor { id: number; userId: number; kind: string; name: string; areaName: string; specialty: string | null; className: string | null; nearPharmacies: string[]; closedReason?: string | null }

/** الأطباء الأقرب للاسم المكتوب: منطقة الصيدلية أولاً، وبلا المغلق */
export function findDoctors<T extends SuggestDoctor>(list: T[], typed: string, area: string, max = 8): T[] {
  const q = normName(typed);
  if (q.length < 2) return [];
  const here = areaKey(area);
  return list
    .filter(d => d.kind === 'doctor' && !d.closedReason)
    .map(d => { const base = suggestScore(q, normName(d.name)); return { d, sc: base && base + (here && areaKey(d.areaName) === here ? 10 : 0) }; })
    .filter(x => x.sc > 0)
    .sort((a, b) => b.sc - a.sc)
    .slice(0, max)
    .map(x => x.d);
}
