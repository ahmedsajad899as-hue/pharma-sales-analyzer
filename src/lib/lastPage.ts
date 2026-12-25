// آخر صفحة شاهدها المستخدم في «مندوبين بغداد» — تُعرض فوراً عند الفتح ثم تُحدَّث في مكانها (طلب 2026-12-26).
// كل مفتاح يبدأ بمعرّف المستخدم: لا تظهر أرقام حساب لحساب آخر على نفس الجهاز. المقروء من هنا يُعامل
// دائماً كقديم، فيُطلب الجديد مهما كان عمر المحفوظ.
const PREFIX = 'lastpage:v1:';
const REPORT = `${PREFIX}rep|`;
const MAX_REPORTS = 12;
const MAX_CHARS = 400_000; // تقرير أكبر من هذا لا يُحفظ — مساحة المتصفح مشتركة مع بقية الصفحات

export function lastGet<T>(key: string): T | null {
  try { const s = localStorage.getItem(PREFIX + key); return s ? JSON.parse(s).v as T : null; } catch { return null; }
}

function reportKeysOldestFirst(): string[] {
  const out: { k: string; t: number }[] = [];
  for (let i = 0; i < localStorage.length; i++) {
    const k = localStorage.key(i);
    // الوقت أول حقل في النص: يُقرأ بلا تحليل التقرير كله.
    if (k?.startsWith(REPORT)) out.push({ k, t: Number(/^\{"t":(\d+)/.exec(localStorage.getItem(k) || '')?.[1] ?? 0) });
  }
  return out.sort((a, b) => a.t - b.t).map(x => x.k);
}

export function lastSet(key: string, v: unknown): void {
  try {
    const s = JSON.stringify({ t: Date.now(), v });
    if (s.length > MAX_CHARS) { localStorage.removeItem(PREFIX + key); return; }
    try { localStorage.setItem(PREFIX + key, s); }
    catch {
      // امتلاء: نُخلي نصف تقاريرنا الأقدم فقط ونحاول مرة واحدة.
      const mine = reportKeysOldestFirst();
      mine.slice(0, Math.ceil(mine.length / 2)).forEach(k => localStorage.removeItem(k));
      localStorage.setItem(PREFIX + key, s);
    }
    const keys = reportKeysOldestFirst();
    keys.slice(0, Math.max(0, keys.length - MAX_REPORTS)).forEach(k => localStorage.removeItem(k));
  } catch { /* تخزين غير متاح — الصفحة تعمل كالمعتاد */ }
}

/** الحقول البسيطة فقط من كل صف (بلا قوائم المناطق/الايتمات الثقيلة). */
export function slimRows<T extends object>(rows: T[]): T[] {
  const simple = (v: unknown) => v === null || typeof v !== 'object' || (Array.isArray(v) && v.every(x => x === null || typeof x !== 'object'));
  return rows.map(r => Object.fromEntries(Object.entries(r).filter(([, v]) => simple(v))) as T);
}
