// طلبات شاشة الدخول: أثناء تحديث التطبيق يعيد السيرفر تشغيل نفسه ثواني، فيرجع nginx صفحة
// HTML (502) بدل JSON وكانت تظهر للمستخدم «Unexpected token '<'». ننتظر ونعيد المحاولة بصمت.
const WAITS = [1000, 2000, 3000, 4000, 5000, 5000]; // ~20 ثانية: أطول من إقلاع السيرفر

export async function authFetch(url: string, init?: RequestInit): Promise<{ ok: boolean; status: number; data: any }> {
  const en = localStorage.getItem('lang') === 'en';
  for (let i = 0; ; i++) {
    let r: Response;
    try { r = await fetch(url, init); }
    catch { throw new Error(en ? 'No internet connection. Check it and try again.' : 'لا يوجد اتصال بالإنترنت. تأكد منه وحاول مرة أخرى.'); }
    const restarting = r.status >= 502 && r.status <= 504;
    if (!restarting || i >= WAITS.length) {
      const data = await r.json().catch(() => null);
      if (data) return { ok: r.ok, status: r.status, data };
      throw new Error(en ? 'The app is being updated. Try again in a minute.' : 'التطبيق قيد التحديث الآن. حاول مرة أخرى بعد دقيقة.');
    }
    await new Promise(done => setTimeout(done, WAITS[i]));
  }
}
