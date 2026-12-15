// يجدول repSaleReconcile بلا استيراد ثابت: المحرّك يستورد المطابقة، وهي تصل لخدمة المبيعات
// ومنها لخدمات تستدعي هذا الملف، فالاستيراد الثابت دورة.

let timer = null;
let dueAt = 0;

const run = () => {
  timer = null;
  import('./repSaleReconcile.js').then(m => m.reconcileRepSales()).catch(e => console.error('[rep-sale-reconcile]', e.message));
};

/** طلبات متتالية = تشغيل واحد، والأقرب موعداً يغلب. */
export function scheduleRepSaleReconcile(delayMs = 1500) {
  const at = Date.now() + delayMs;
  if (timer && dueAt <= at) return;
  clearTimeout(timer);
  dueAt = at;
  timer = setTimeout(run, delayMs);
  timer.unref?.();
}

/** دوري: ينهي مهلة الـ24 ساعة، ويلتقط الملفات التي تغيّرت بغير مسار الرفع (دمج، تفعيل رفعة). */
export function startRepSaleReconcile() {
  scheduleRepSaleReconcile(90_000);
  setInterval(() => scheduleRepSaleReconcile(0), 30 * 60_000).unref?.();
}
