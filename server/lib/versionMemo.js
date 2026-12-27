// ════════════════════════════════════════════════════════════════════════════
// versionMemo — مذكّرة قصيرة لقراءات مرجعية لا تخص مندوباً بعينه (كل المناطق، كل
// المندوبين التجاريين، قوائم الحجب، صفوف الترانزيت…).
//
// خريطة المحافظات تبني تقريراً لكل مندوب (~95)، وكل تقرير كان يعيد قراءة الجداول نفسها
// كاملةً ويطبّعها من جديد. هنا تُقرأ مرة واحدة وتُشارك:
//   • صالحة حتى تتغيّر البيانات (lib/dataVersion.js) وبحد أقصى ttl (60 ثانية افتراضياً).
//   • طلبان متزامنان بنفس المفتاح → قراءة واحدة.
//   • القيمة مشتركة بين المستدعين: لا تُعدَّل (filter/map فقط).
// ════════════════════════════════════════════════════════════════════════════

import { getDataVersion } from './dataVersion.js';

const memo = new Map(); // key -> { ver, at, ttl, promise }
// كان 300: خريطة المحافظات وحدها تكتب عدة مفاتيح لكل مندوب، فكانت القوائم المشتركة تُطرد وتُقرأ
// من جديد في منتصف الحساب. المنتهي يُكنس دورياً كي لا يبقى في الذاكرة.
const MAX = 4000;
const SWEEP_MS = 60 * 1000;
setInterval(() => {
  const ver = getDataVersion(), now = Date.now();
  for (const [k, e] of memo) if (e.ver !== ver || now - e.at > e.ttl) memo.delete(k);
}, SWEEP_MS).unref();

/**
 * @template T
 * @param {string} key
 * @param {() => Promise<T>} loader
 * @param {number} [ttlMs]
 * @returns {Promise<T>}
 */
export function versionMemo(key, loader, ttlMs = 60 * 1000) {
  const ver = getDataVersion();
  const hit = memo.get(key);
  if (hit && hit.ver === ver && Date.now() - hit.at < ttlMs) return hit.promise;
  const promise = Promise.resolve().then(loader);
  const entry = { ver, at: Date.now(), ttl: ttlMs, promise };
  memo.delete(key);
  memo.set(key, entry);
  while (memo.size > MAX) memo.delete(memo.keys().next().value);
  // فشل لا يُذكَّر
  promise.catch(() => { if (memo.get(key) === entry) memo.delete(key); });
  return promise;
}

/**
 * يملأ عدة مفاتيح من قراءة واحدة (دفعة مندوبين) — القراءة التالية بـversionMemo تجدها جاهزة.
 * @param {number} ver نسخة البيانات **قبل** القراءة: ما قُرئ قبل كتابة لا يُخزَّن كأنه بعدها.
 * @param {Iterable<[string, any]>} entries
 */
export function primeMemo(ver, entries, ttlMs = 60 * 1000) {
  if (ver !== getDataVersion()) return;
  const at = Date.now();
  for (const [key, value] of entries) memo.set(key, { ver, at, ttl: ttlMs, promise: Promise.resolve(value) });
}

/** مفتاح ثابت لقائمة أرقام بصرف النظر عن ترتيبها. */
export const idsKey = (ids) => [...new Set((ids ?? []).map(Number))].sort((a, b) => a - b).join(',');
