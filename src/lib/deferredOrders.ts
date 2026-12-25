/**
 * الطلبيات المؤجَّلة في مراجعة «10 فقط» (2026-12-25): ما فُتح في دفعة ولم يُحفظ
 * لا يعود في الدفعة التالية، بل ينتقل إلى آخر الدور بعد البقية.
 * الحفظ على هذا الجهاز لكل مستخدم: { رقم الطلبية: وقت آخر عرض }.
 */
export type DeferredMap = Record<string, number>;

const keyOf = (userId: number | string | undefined) => `deferred_bot_orders_${userId ?? 'me'}`;

export function readDeferred(userId: number | string | undefined): DeferredMap {
  try {
    const v = JSON.parse(localStorage.getItem(keyOf(userId)) || '{}');
    return v && typeof v === 'object' && !Array.isArray(v) ? v : {};
  } catch { return {}; }
}

/** يسجّل عرض هذه الدفعة، ويُسقط ما لم يعد معلَّقاً كي لا يكبر السجل. */
export function markDeferred(userId: number | string | undefined, ids: number[], pendingIds: number[], now = Date.now()): void {
  const old = readDeferred(userId);
  const next: DeferredMap = {};
  for (const id of pendingIds) if (old[id]) next[id] = old[id];
  for (const id of ids) next[id] = now;
  try { localStorage.setItem(keyOf(userId), JSON.stringify(next)); } catch { /* التخزين ممتلئ/محظور */ }
}

/** ما لم يُعرض بعد أولاً (الأقدم فالأحدث)، ثم المؤجَّل: الأقدم عرضاً أولاً. */
export function reviewQueue<T extends { id: number; createdAt: string }>(orders: T[], deferred: DeferredMap): T[] {
  return [...orders].sort((x, y) =>
    (deferred[x.id] || 0) - (deferred[y.id] || 0)
    || String(x.createdAt).localeCompare(String(y.createdAt)));
}
