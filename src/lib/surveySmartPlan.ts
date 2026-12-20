/**
 * اقتراحات «إلغاء التكرار الذكي» (حساب صِرف): المؤكد من الأزواج الآمنة، ثم ما حسمه الذكاء من الباقي،
 * ثم كل ما بقي باسمه الصريح نفسه (name) بلا تحديد ولو نفاه الذكاء: القرار للمستخدم.
 * السجل الواحد لا يكون في اقتراحين، ولا يجتمع في اقتراح اسمان قال المستخدم إنهما مختلفان.
 */
import { groupPairs, pairId, type DupPair } from './surveyDuplicates';

type Kind = 'doctor' | 'pharmacy';
export interface SmartCard { key: string; kind: Kind; ids: number[] }
export interface Verdict { ids: number[]; failed?: boolean; sets?: number[][]; confidence?: number; name?: string | null; why?: string }
export interface Proposal { key: string; kind: Kind; ids: number[]; by: 'sure' | 'ai' | 'name'; confidence: number; name: string | null; why: string; on: boolean }

const CARD_MAX = 8;        // ما يُعرض على الذكاء في بطاقة واحدة
const PROPOSAL_MAX = 20;
export const AI_SURE = 90; // يُحدد للدمج تلقائياً
const AI_SHOW = 60;        // دونها لا يُعرض
export const idsKey = (ids: number[]) => [...ids].sort((a, b) => a - b).join('-');
const allPairs = (ids: number[]) => ids.flatMap((a, i) => ids.slice(i + 1).map(b => [a, b] as [number, number]));

/** pairs: بلا المتجاهَل */
export function smartCards(pairs: DupPair[], kindOf: (id: number) => Kind): { sure: SmartCard[]; ask: SmartCard[]; named: DupPair[] } {
  const home = new Map<number, string>(), sure: SmartCard[] = [];
  for (const g of groupPairs(pairs.filter(p => p.safe), kindOf)) {
    if (g.ids.some(id => home.has(id)) || g.ids.length > PROPOSAL_MAX) continue;
    const key = idsKey(g.ids);
    g.ids.forEach(id => home.set(id, key));
    sure.push({ key, kind: g.kind, ids: g.ids });
  }
  const ask = groupPairs(pairs, kindOf).flatMap(g => {
    const ids = g.ids.slice(0, CARD_MAX), first = home.get(ids[0]);
    if (first && ids.every(id => home.get(id) === first)) return [];
    return [{ key: idsKey(ids), kind: g.kind, ids }];
  });
  return { sure, named: pairs.filter(p => p.named), ask: [...new Map(ask.map(c => [c.key, c])).values()] };
}

/**
 * @param different pairId لما تجاهله المستخدم
 * @returns proposals، وما نفاه الذكاء بثقة (different) ليُتجاهل بضغطة واحدة
 */
export function combine(sure: SmartCard[], ask: SmartCard[], verdicts: Map<string, Verdict>, different: Set<string>, named: DupPair[] = [], kindOf: (id: number) => Kind = () => 'doctor'): { proposals: Proposal[]; denied: [number, number][] } {
  const list: Proposal[] = sure.map(c => ({ ...c, by: 'sure', confidence: 100, name: null, why: '', on: true }));
  const answered = ask.flatMap(c => { const v = verdicts.get(c.key); return v && !v.failed ? [{ c, v, confidence: v.confidence ?? 0 }] : []; });
  const sets = answered.flatMap(({ c, v, confidence }) => (v.sets ?? []).map(ids => ({ kind: c.kind, ids, confidence, v }))).filter(s => s.confidence >= AI_SHOW)
    .sort((x, y) => y.confidence - x.confidence || y.ids.length - x.ids.length);
  for (const s of sets) {
    const touch = list.filter(p => p.ids.some(id => s.ids.includes(id)));
    const ids = [...new Set([...touch.flatMap(p => p.ids), ...s.ids])];
    if (touch.length === 1 && touch[0].ids.length === ids.length) continue; // لا جديد فيه
    // يوسّع اقتراحاً قائماً فقط إن كان الذكاء واثقاً
    if (touch.length && s.confidence < AI_SURE) continue;
    if (ids.length > PROPOSAL_MAX || allPairs(ids).some(([a, b]) => different.has(pairId(a, b)))) continue;
    for (const p of touch) list.splice(list.indexOf(p), 1);
    list.push({ key: idsKey(ids), kind: s.kind, ids, by: 'ai', confidence: s.confidence, name: touch.length ? null : s.v.name ?? null, why: s.v.why ?? '', on: s.confidence >= AI_SURE });
  }
  // ما يشترك مع اقتراح آخر يظهر بعد دمجه: الاقتراحات تُحسب من جديد
  const used = new Set(list.flatMap(p => p.ids));
  for (const g of groupPairs(named.filter(p => !used.has(p.a) && !used.has(p.b)), kindOf)) {
    if (g.ids.some(id => used.has(id)) || g.ids.length > PROPOSAL_MAX) continue;
    g.ids.forEach(id => used.add(id));
    list.push({ key: idsKey(g.ids), kind: g.kind, ids: g.ids, by: 'name', confidence: 0, name: null, why: '', on: false });
  }
  const together = new Set(list.flatMap(p => allPairs(p.ids).map(([a, b]) => pairId(a, b))));
  const denied = new Map<string, [number, number]>();
  for (const { c, v, confidence } of answered) {
    if (confidence < AI_SURE) continue;
    const setOf = new Map((v.sets ?? []).flatMap((ids, i) => ids.map(id => [id, i] as const)));
    for (const [a, b] of allPairs(c.ids)) {
      if (setOf.has(a) && setOf.get(a) === setOf.get(b)) continue;
      if (!together.has(pairId(a, b))) denied.set(pairId(a, b), [a, b]);
    }
  }
  return { proposals: list, denied: [...denied.values()] };
}
