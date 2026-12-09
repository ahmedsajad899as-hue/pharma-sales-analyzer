// ════════════════════════════════════════════════════════════════════════════
// صندوق الإرسال المؤجَّل لسيرفي المندوب — الحفظ بدون إنترنت
// ────────────────────────────────────────────────────────────────────────────
// في المحافظات الإنترنت ضعيف أو ينقطع: الحفظ (تسجيل جديد / تأكيد / مغلق) الذي
// يفشل بسبب الشبكة لا يضيع، بل يُخزَّن في IndexedDB على الهاتف مع صورته، ويُرسل
// تلقائياً عند رجوع الإنترنت (حدث online + محاولة كل 30 ثانية + عند فتح الصفحة).
// الـGPS لا يحتاج إنترنت، فالموقع يُلتقط والإدخال يُكمَّل طبيعياً.
//
// حالات العنصر: pending = ينتظر الشبكة؛ dup = الخادم وجد اسماً مكرراً (يقرّر
// المندوب: «احفظه كجديد» أو حذف)؛ failed = رفضه الخادم لسبب آخر (رسالة الخطأ تظهر).
// ════════════════════════════════════════════════════════════════════════════

export type OutboxKind = 'create' | 'confirm' | 'close';
export interface OutboxItem {
  id: string;
  createdAt: number;
  userId: number;              // لا يُرسَل عنصر حساب آخر إن تبدّل الحساب على نفس الهاتف
  kind: OutboxKind;
  label: string;               // «طبيب: علي حسن — الكرادة»
  endpoint: string;
  body: Record<string, unknown>;
  photo?: Blob | null;         // تُرفع أولاً ثم يوضع رابطها في الطلب
  photoTarget?: 'body' | 'edits';
  status: 'pending' | 'dup' | 'failed';
  error?: string;
  matches?: unknown[];
}

const DB_NAME = 'rep-survey-outbox';
const STORE = 'items';

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => { req.result.createObjectStore(STORE, { keyPath: 'id' }); };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function tx<T>(mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const db = await openDb();
  return new Promise<T>((resolve, reject) => {
    const t = db.transaction(STORE, mode);
    const r = fn(t.objectStore(STORE));
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error);
    t.oncomplete = () => db.close();
  });
}

export async function outboxList(userId: number): Promise<OutboxItem[]> {
  try {
    const all = await tx<OutboxItem[]>('readonly', s => s.getAll() as IDBRequest<OutboxItem[]>);
    return all.filter(i => i.userId === userId).sort((a, b) => a.createdAt - b.createdAt);
  } catch { return []; }
}

export async function outboxPut(item: OutboxItem): Promise<void> {
  await tx('readwrite', s => s.put(item));
}

export async function outboxRemove(id: string): Promise<void> {
  try { await tx('readwrite', s => s.delete(id)); } catch { /* ignore */ }
}

/** فشل شبكة (لا رد) أو السيرفر غير متاح مؤقتاً (502/503/504 أثناء إعادة التشغيل). */
export const isTransientStatus = (status: number) => status === 0 || status === 502 || status === 503 || status === 504 || status === 408;

/** ضغط صورة الكاميرا: أطول ضلع 1280px، JPEG ~0.7 (~100–200KB) — القرص على السيرفر ضيّق. */
export async function compressPhoto(file: Blob, maxSide = 1280, quality = 0.7): Promise<Blob> {
  const url = URL.createObjectURL(file);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error('تعذّر قراءة الصورة'));
      el.src = url;
    });
    const scale = Math.min(1, maxSide / Math.max(img.naturalWidth, img.naturalHeight));
    const canvas = document.createElement('canvas');
    canvas.width = Math.round(img.naturalWidth * scale);
    canvas.height = Math.round(img.naturalHeight * scale);
    canvas.getContext('2d')!.drawImage(img, 0, 0, canvas.width, canvas.height);
    return await new Promise<Blob>((resolve, reject) =>
      canvas.toBlob(b => (b ? resolve(b) : reject(new Error('تعذّر ضغط الصورة'))), 'image/jpeg', quality));
  } finally {
    URL.revokeObjectURL(url);
  }
}

type Headers = () => Record<string, string>;

/** رفع الصورة → رابطها. يرمي خطأً بـ status=0 عند فشل الشبكة. */
export async function uploadPhoto(photo: Blob, H: Headers): Promise<string> {
  const fd = new FormData();
  fd.append('photo', photo, 'photo.jpg');
  const h = { ...H() };
  delete h['Content-Type'];
  let r: Response;
  try {
    r = await fetch('/api/rep-field-survey/photo', { method: 'POST', headers: h, body: fd });
  } catch {
    throw Object.assign(new Error('network'), { status: 0 });
  }
  const j = await r.json().catch(() => ({}));
  if (!r.ok || !j.success) throw Object.assign(new Error(j.message || 'تعذّر رفع الصورة'), { status: r.status });
  return j.data.url as string;
}

export interface SendResult {
  queued: boolean;            // حُفظ على الهاتف — سيُرسل لاحقاً
  status: number;             // 0 عند الانتظار
  json: any;
}

/**
 * يحاول الإرسال الآن؛ إن فشل بسبب الشبكة يحفظه في الصندوق ويرجع queued=true.
 * الرد العادي (نجاح، 409 مكرر، 400…) يعود كما هو ليتعامل معه النموذج مباشرة.
 */
export async function sendOrQueue(
  opts: Omit<OutboxItem, 'id' | 'createdAt' | 'status'>,
  H: Headers,
): Promise<SendResult> {
  const queue = async (): Promise<SendResult> => {
    await outboxPut({ ...opts, id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`, createdAt: Date.now(), status: 'pending' });
    return { queued: true, status: 0, json: null };
  };
  const body = structuredClone(opts.body);
  if (opts.photo) {
    try {
      const url = await uploadPhoto(opts.photo, H);
      if (opts.photoTarget === 'edits') body.edits = { ...((body.edits as object) ?? {}), photoUrl: url };
      else body.photoUrl = url;
    } catch (e: any) {
      if (isTransientStatus(e.status ?? 0)) return queue();
      throw e;
    }
  }
  let r: Response;
  try {
    r = await fetch(opts.endpoint, { method: 'POST', headers: H(), body: JSON.stringify(body) });
  } catch {
    return queue();
  }
  if (isTransientStatus(r.status)) return queue();
  const json = await r.json().catch(() => ({}));
  return { queued: false, status: r.status, json };
}

let flushing = false;

/**
 * يرسل كل ما ينتظر (بالترتيب). يتوقف عند أول فشل شبكة — لا فائدة من المحاولة
 * على البقية الآن. يرجع عدد ما أُرسل.
 */
export async function outboxFlush(userId: number, H: Headers): Promise<number> {
  if (flushing || !navigator.onLine) return 0;
  flushing = true;
  let sent = 0;
  try {
    for (const item of await outboxList(userId)) {
      if (item.status !== 'pending') continue;
      const body = structuredClone(item.body);
      if (item.photo) {
        try {
          const url = await uploadPhoto(item.photo, H);
          if (item.photoTarget === 'edits') body.edits = { ...((body.edits as object) ?? {}), photoUrl: url };
          else body.photoUrl = url;
          // الصورة رُفعت — لا تُرفع مرة ثانية إن فشل الطلب التالي
          item.body = body;
          item.photo = null;
          await outboxPut(item);
        } catch (e: any) {
          if (isTransientStatus(e.status ?? 0)) break;
          await outboxPut({ ...item, status: 'failed', error: e.message });
          continue;
        }
      }
      let r: Response;
      try {
        r = await fetch(item.endpoint, { method: 'POST', headers: H(), body: JSON.stringify(body) });
      } catch { break; }
      if (isTransientStatus(r.status)) break;
      const j = await r.json().catch(() => ({}));
      if (r.ok && j.success !== false) {
        await outboxRemove(item.id);
        sent++;
      } else if (r.status === 409 && j.code === 'DUPLICATE_NAME') {
        await outboxPut({ ...item, body, status: 'dup', matches: j.matches ?? [], error: j.message });
      } else if (r.status === 401) {
        break; // انتهت الجلسة — يبقى كل شيء حتى يسجّل الدخول
      } else {
        await outboxPut({ ...item, body, status: 'failed', error: j.message || `خطأ ${r.status}` });
      }
    }
  } finally {
    flushing = false;
  }
  return sent;
}

/** «احفظه كسجل جديد» لعنصر رجع مكرراً، أو إعادة محاولة عنصر فاشل. */
export async function outboxRetry(item: OutboxItem, extraBody: Record<string, unknown> = {}): Promise<void> {
  await outboxPut({ ...item, body: { ...item.body, ...extraBody }, status: 'pending', error: undefined, matches: undefined });
}
