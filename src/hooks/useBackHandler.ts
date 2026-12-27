import { useEffect, useRef, type RefObject } from 'react';
import { flushSync } from 'react-dom';

/**
 * Registers a 'before-navigate-back' handler that closes the topmost open layer.
 * Pass an ordered array of [condition, closeFn] pairs (highest priority first).
 * The first truthy condition triggers its closeFn and prevents page navigation.
 *
 * Pass `pageId` + `activePage` (from event detail) to restrict tab-back logic
 * to the currently visible page only.
 */
export function useBackHandler(
  layers: Array<[boolean | unknown, () => void]>,
) {
  const layersRef = useRef(layers);
  layersRef.current = layers;

  useEffect(() => {
    const handle = (e: Event) => {
      const ce = e as CustomEvent;
      if (ce.defaultPrevented) return; // رجوع واحد = طبقة واحدة
      for (const [cond, close] of layersRef.current) {
        if (cond) { ce.preventDefault(); close(); return; }
      }
    };
    window.addEventListener('before-navigate-back', handle);
    return () => window.removeEventListener('before-navigate-back', handle);
  }, []); // register once; layersRef keeps values fresh
}

/** قوائم الاقتراحات المفتوحة الآن — الأخيرة هي العليا. */
const popups: Array<{ visible: () => boolean; close: () => void }> = [];

/** يناديها App قبل نوافذ الصفحات: تغلق القائمة العليا وحدها، فتبقى النافذة التي تحتها. */
export function closeTopPopup(): boolean {
  const top = popups.filter(p => p.visible()).pop();
  top?.close();
  return !!top;
}

/**
 * قائمة اقتراحات: رجوع الهاتف أو سحب الشاشة يغلقها فقط. anchor مخفي (صفحة أخرى مفتوحة) = لا تعترض.
 * والحقل المفتوح داخلها يفقد التركيز، كي تفتح القائمة مجدداً عند ضغطه.
 */
export function usePopupBack(open: boolean, close: () => void, anchor?: RefObject<HTMLElement | null>) {
  const closeRef = useRef(close);
  closeRef.current = close;
  useEffect(() => {
    if (!open) return;
    const entry = {
      visible: () => !anchor || !!anchor.current?.getClientRects().length,
      close: () => {
        closeRef.current();
        const f = document.activeElement;
        if (f instanceof HTMLInputElement && (!anchor || anchor.current?.contains(f))) f.blur();
      },
    };
    popups.push(entry);
    return () => { popups.splice(popups.indexOf(entry), 1); };
  }, [open, anchor]);
}

const shown = (el: Element) => { const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0; };

/** النافذة العليا: أقرب عنصر ثابت يغطي الشاشة كلها عند إحدى زواياها. */
export function topOverlay(): HTMLElement | null {
  const w = window.innerWidth, h = window.innerHeight;
  for (const [x, y] of [[2, 2], [w - 3, 2], [2, h - 3], [w - 3, h - 3], [w / 2, h / 2]]) {
    for (let el = document.elementFromPoint(x, y) as HTMLElement | null; el && el !== document.body; el = el.parentElement) {
      if (getComputedStyle(el).position !== 'fixed') continue;
      const r = el.getBoundingClientRect();
      if (r.width >= w * 0.98 && r.height >= h * 0.95) return el;
    }
  }
  return null;
}

/**
 * نافذة لم تربطها صفحتها بالرجوع: نغلقها كما يغلقها المستخدم — زر الإغلاق، ثم الضغط خارجها، ثم «إلغاء».
 * نافذة لا تُغلق (حفظ جارٍ أو سؤال إجباري) تبقى، والمستخدم يبقى في صفحته.
 */
export function closeTopOverlay(): boolean {
  const box = topOverlay();
  if (!box) return false;
  const press = (el: HTMLElement) => flushSync(() => el.click());
  const named = [...box.querySelectorAll<HTMLButtonElement>(
    '[data-back-close], .modal-close, button[aria-label^="إغلاق"], button[title="إغلاق"], button[aria-label="رجوع"]')].filter(shown)[0];
  if (named) { if (!named.disabled) press(named); return true; }
  press(box);
  if (!box.isConnected || topOverlay() !== box) return true;
  const word = [...box.querySelectorAll('button')].filter(shown)
    .find(b => /^(✕|×|✖)?\s*(إلغاء|إغلاق|رجوع|لاحقاً)$/.test(b.innerText.trim()));
  // «✕» بلا اسم: زر إغلاق فقط إن كان في رأس النافذة، فقد يكون زر حذف صف في داخلها
  const card = (box.firstElementChild ?? box).getBoundingClientRect();
  const x = [...box.querySelectorAll('button')].filter(shown)
    .find(b => /^(✕|×|✖)$/.test(b.innerText.trim()) && !/حذف|إزالة|مسح/.test(b.title + (b.getAttribute('aria-label') ?? ''))
      && b.getBoundingClientRect().top < card.top + 70);
  const btn = x ?? word;
  if (btn && !btn.disabled) press(btn);
  return true;
}

/** صفحات خارج App (السوبر أدمن): الرجوع يغلق المفتوح أولاً، وإن لم يكن شيء مفتوحاً يرجع كالمعتاد. */
export function useBackGuard() {
  useEffect(() => {
    history.scrollRestoration = 'manual';
    if (!history.state?.guard) history.pushState({ guard: true }, '');
    const onPop = () => {
      if (history.state?.guard) return;
      if (closeTopPopup() || closeTopOverlay()) history.pushState({ guard: true }, '');
      else history.back();
    };
    window.addEventListener('popstate', onPop);
    return () => window.removeEventListener('popstate', onPop);
  }, []);
}

/**
 * Same as useBackHandler but only fires when the given pageId matches
 * the activePage carried in the event detail.
 * Use this for tab/sub-page back-navigation so hidden pages don't intercept.
 */
export function usePageBackHandler(
  pageId: string,
  layers: Array<[boolean | unknown, () => void]>,
) {
  const layersRef = useRef(layers);
  layersRef.current = layers;

  useEffect(() => {
    const handle = (e: Event) => {
      const ce = e as CustomEvent;
      if (ce.defaultPrevented || ce.detail?.activePage !== pageId) return;
      for (const [cond, close] of layersRef.current) {
        if (cond) { ce.preventDefault(); close(); return; }
      }
    };
    window.addEventListener('before-navigate-back', handle);
    return () => window.removeEventListener('before-navigate-back', handle);
  }, [pageId]);
}
