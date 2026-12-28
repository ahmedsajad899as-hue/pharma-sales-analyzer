/**
 * «مسجَّل سابقاً» في نموذج سيرفي المندوب: هل الاسم المكتوب كاملاً هو اسم موجود؟ (حساب صِرف)
 * سجل المندوب نفسه يُنبَّه إليه أينما كان. وسجل غيره في المنطقة نفسها أو قريباً منه فقط:
 * نفس الاسم في منطقة أخرى غالباً شخص آخر، ويبقى ضمن «هل تقصد؟».
 */
import { areaKey } from './areaTree';
import { metersBetween, normName } from './surveyFormat';

/** مفتاح الاسم بلا فروق الإملاء والمسافات — يطابق surveyNameKey في الخادم (survey-name-key.js) */
const memo = new Map<string, string>();
export function surveyNameKey(s: string): string {
  let k = memo.get(s);
  if (k === undefined) {
    if (memo.size > 20000) memo.clear();
    memo.set(s, k = makeKey(s));
  }
  return k;
}
const makeKey = (s: string) => normName(s)
  .replace(/[٠-٩]/g, c => String(c.charCodeAt(0) - 0x660))
  .replace(/ؤ/g, 'و').replace(/ئ/g, 'ي').replace(/[^\p{L}\d]+/gu, '').replace(/ء/g, '').replace(/ال/g, ''); // «نور الدين» = «نورالدين»

export interface KnownEntry {
  id: number; userId: number; kind: 'doctor' | 'pharmacy'; name: string; areaName: string; latitude: number; longitude: number; createdAt: string; confirmedByMe?: boolean;
}
const NEAR_M = 500;

export function findKnown<T extends KnownEntry>(entries: T[], q: {
  kind: T['kind']; name: string; areaName: string; userId?: number; coords?: { latitude: number; longitude: number } | null; links: Record<string, { name: string } | undefined>;
}): { e: T; mine: boolean }[] {
  const key = surveyNameKey(q.name);
  if (key.length < 2) return [];
  const area = (a: string) => areaKey(q.links[a]?.name ?? a);
  const here = q.areaName.trim() ? area(q.areaName.trim()) : null;
  return entries
    .filter(e => e.kind === q.kind && surveyNameKey(e.name) === key)
    .map(e => ({ e, mine: e.userId === q.userId || !!e.confirmedByMe }))
    .filter(({ e, mine }) => mine || !here || area(e.areaName) === here || (!!q.coords && metersBetween(e, q.coords) <= NEAR_M))
    .sort((a, b) => Number(b.mine) - Number(a.mine) || b.e.createdAt.localeCompare(a.e.createdAt));
}
