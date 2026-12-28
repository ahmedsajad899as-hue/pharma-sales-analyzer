// معرّف ثابت لهذا المتصفح: قفل الدخول بالاسم (QuickRepLogin) وسجل الدخول والاستخدام.
// نسخة احتياطية في كوكي: مسح localStorage وحده (زر «مسح البيانات») لا يجعل الهاتف نفسه جهازاً جديداً.
const DEVICE_KEY = 'quick_login_device';
let cookieSaved = false;
const fromCookie = () => document.cookie.match(/(?:^|; )quick_login_device=([\w-]{8,80})/)?.[1] ?? null;
export function deviceId(): string {
  let id = localStorage.getItem(DEVICE_KEY);
  if (!id && (id = fromCookie())) localStorage.setItem(DEVICE_KEY, id);
  if (!id) {
    id = (crypto as any).randomUUID?.() || `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}-${Math.random().toString(36).slice(2)}`;
    localStorage.setItem(DEVICE_KEY, id!);
  }
  if (!cookieSaved) {
    document.cookie = `${DEVICE_KEY}=${id}; path=/; max-age=34560000; SameSite=Lax`;
    cookieSaved = true;
  }
  return id!;
}
