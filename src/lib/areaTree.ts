// المناطق الرئيسية والفرعية (Area.parentId): «الدورة» وداخلها الطعمة والمهدية…
// مشتركة بين كل شاشات تحديد المناطق كي يكون معنى التأشير واحداً:
//   • الرئيسية مؤشَّرة = كل فرعياتها، الحالية وما يُضاف لاحقاً.
//   • إلغاء فرعية واحدة = تُلغى الرئيسية وتبقى بقية فرعياتها مؤشَّرة.
export interface TreeArea { id: number; name: string; parentId?: number | null }

/** نفس normalizeAreaName في السيرفر (server/lib/itemResolver.js) — صيغ الاسم الواحد تتساوى. */
export const areaKey = (s: string): string =>
  String(s ?? '').trim()
    .replace(/[أإآٱ]/g, 'ا').replace(/ة/g, 'ه').replace(/ى/g, 'ي')
    .replace(/ـ/g, '').replace(/[ً-ٟ]/g, '')
    .replace(/[-–—,،/\\]+/g, ' ')
    .replace(/(^|\s)ال/g, '$1')
    .replace(/\s+/g, ' ').trim()
    .replace(/^(حي |محله |قضاء |ناحيه |ناحية )/, '')
    .toLowerCase();

const collator = new Intl.Collator('ar', { numeric: true });
/** أبجدياً بلا «ال»: الحارثية تحت الحاء. */
export const compareAreaNames = (a: string, b: string) => collator.compare(areaKey(a), areaKey(b)) || collator.compare(a, b);

/** «الاسكان - النجف» داخل النجف ← «الاسكان»؛ يعيد null إن لم ينتهِ الاسم باسم المحافظة. */
export function withoutProvince(name: string, province: string): string | null {
  const m = String(name).trim().match(/^(.+?)\s*(?:[-–—،,/]\s*([^-–—،,/()]+)|\(\s*([^()]+?)\s*\))$/);
  return m && areaKey(m[2] ?? m[3]) === areaKey(province) ? m[1].trim() : null;
}

export const childrenOf = <T extends TreeArea>(areas: T[], id: number): T[] => areas.filter(a => a.parentId === id);

/** التأشيرات الفعلية: كل رئيسية مؤشَّرة ومعها فرعياتها. */
export function expandAreaIds(ids: Iterable<number>, areas: TreeArea[]): Set<number> {
  const out = new Set(ids);
  for (const a of areas) if (a.parentId && out.has(a.parentId)) out.add(a.id);
  return out;
}

/** تأشير/إلغاء مجموعة مناطق مع مراعاة الرئيسية والفرعية. */
export function toggleAreaIds(ids: Iterable<number>, changed: number[], on: boolean, areas: TreeArea[]): number[] {
  const next = expandAreaIds(ids, areas);
  const byId = new Map(areas.map(a => [a.id, a]));
  for (const id of changed) {
    if (on) next.add(id); else next.delete(id);
    for (const kid of areas) if (kid.parentId === id) { if (on) next.add(kid.id); else next.delete(kid.id); }
  }
  // إلغاء فرعية: رئيسيتها لم تعد «كاملة»
  if (!on) for (const id of changed) { const p = byId.get(id)?.parentId; if (p) next.delete(p); }
  return [...next];
}

/** ترتيب القائمة بحيث تلي كلُّ رئيسية فرعياتُها مباشرة (فرعية رئيسيتها خارج القائمة تبقى بمكانها). */
export function orderAreaTree<T extends TreeArea>(list: T[]): T[] {
  const present = new Set(list.map(a => a.id));
  const kids = new Map<number, T[]>();
  for (const a of list) if (a.parentId && present.has(a.parentId)) kids.set(a.parentId, [...(kids.get(a.parentId) ?? []), a]);
  if (!kids.size) return list;
  return list.filter(a => !(a.parentId && present.has(a.parentId))).flatMap(a => [a, ...(kids.get(a.id) ?? [])]);
}

/** اسم الرئيسية وعدد الفرعيات المؤشَّرة — لوسم البطاقات. */
export function areaTreeInfo(areas: TreeArea[]) {
  const byId = new Map(areas.map(a => [a.id, a.name]));
  const kidIds = new Map<number, number[]>();
  for (const a of areas) if (a.parentId) kidIds.set(a.parentId, [...(kidIds.get(a.parentId) ?? []), a.id]);
  return {
    parentName: (a: TreeArea) => (a.parentId ? byId.get(a.parentId) ?? null : null),
    kidIds: (id: number) => kidIds.get(id) ?? [],
  };
}
