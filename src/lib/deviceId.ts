// معرّف ثابت لهذا المتصفح: قفل الدخول بالاسم (QuickRepLogin) وسجل الدخول والاستخدام.
const DEVICE_KEY = 'quick_login_device';
export function deviceId(): string {
  let id = localStorage.getItem(DEVICE_KEY);
  if (!id) {
    id = (crypto as any).randomUUID?.() || `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}-${Math.random().toString(36).slice(2)}`;
    localStorage.setItem(DEVICE_KEY, id!);
  }
  return id!;
}
