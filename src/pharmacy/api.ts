// طلبات تطبيق الصيدلية (/pharmacy). التوكن مستقل عن توكن التطبيق.
const KEY = 'pharmacy_token';
export const getToken = () => localStorage.getItem(KEY);
export const setToken = (t: string | null) => { if (t) localStorage.setItem(KEY, t); else localStorage.removeItem(KEY); };

export class ApiError extends Error { constructor(msg: string, public status: number, public code?: string) { super(msg); } }

/** رد {data} أو خطأ برسالة مفهومة. nginx يرجع HTML أثناء إعادة التشغيل. */
export async function request<T = any>(url: string, init: RequestInit = {}): Promise<T> {
  let r: Response;
  try { r = await fetch(url, init); } catch { throw new ApiError('لا يوجد اتصال بالإنترنت.', 0); }
  const j = await r.json().catch(() => null);
  if (!r.ok || !j) throw new ApiError(j?.error || (r.status >= 502 ? 'التطبيق قيد التحديث. حاول بعد دقيقة.' : 'حدث خطأ، حاول مرة أخرى.'), r.status, j?.code);
  return j.data as T;
}

export const authHeaders = (): Record<string, string> => ({ Authorization: `Bearer ${getToken() ?? ''}` });
export function api<T = any>(path: string, method = 'GET', body?: unknown): Promise<T> {
  const form = body instanceof FormData;
  return request<T>(`/api/pharmacy-portal${path}`, {
    method, headers: { ...authHeaders(), ...(body !== undefined && !form ? { 'Content-Type': 'application/json' } : {}) },
    body: body === undefined ? undefined : form ? body : JSON.stringify(body),
  }).catch((e: ApiError) => {
    if (e.status === 401 && getToken() && path !== '/login') window.dispatchEvent(new Event('pharmacy-logout'));
    throw e;
  });
}

export interface Account { id: number; code: string; name: string; ownerName: string | null; phone: string; province: string | null; area: string | null }
export type BonusState = null | 'due' | 'delivered' | 'received';
export interface Line {
  id: number; rawName: string; itemName: string; itemKey: string; company: string | null; quantity: number; bonusQty: number;
  unitPrice: number | null; total: number | null; manualLinkId: number | null; reps: { id: number; name: string }[];
  state: BonusState; bonusDue: number | null; bonusNote: string | null; bonusDueAt: string | null;
  remindedAt: string | null; deliveredAt: string | null; receivedAt: string | null;
}
export interface Invoice {
  id: number; status: 'reading' | 'ready' | 'failed'; error: string | null; warehouse: string | null; invoiceNumber: string | null;
  date: string; dateKnown: boolean; note: string | null; createdAt: string; lines: Line[]; duplicate?: boolean;
}
export interface RepLink { id: number; status: 'active' | 'pending'; shareImage: boolean; name: string; company: string | null; phone: string | null; hasItems: boolean }
export interface ItemRow { itemKey: string; itemName: string; company: string | null; quantity: number; bonusQty: number; bonusDue: number; invoices: number; lastDate: string }
export interface BonusRow extends Line { invoice: { id: number; date: string; warehouse: string | null; invoiceNumber: string | null } }

export const fmtDate = (v: string | null) => (v ? new Date(v).toLocaleDateString('en-GB', { timeZone: 'Asia/Baghdad' }) : '');
export const fmtNum = (n: number | null | undefined) => (n ?? 0).toLocaleString('en-US', { maximumFractionDigits: 2 });
export const daysSince = (v: string | null) => (v ? Math.max(0, Math.floor((Date.now() - +new Date(v)) / 86400_000)) : 0);
export const daysText = (d: number) => (d === 0 ? 'اليوم' : d === 1 ? 'منذ يوم' : d === 2 ? 'منذ يومين' : d <= 10 ? `منذ ${d} أيام` : `منذ ${d} يوماً`);
