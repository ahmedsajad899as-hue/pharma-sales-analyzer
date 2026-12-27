import { useEffect, useRef, type RefObject } from 'react';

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

/** قائمة اقتراحات: رجوع الهاتف أو سحب الشاشة يغلقها فقط. anchor مخفي (صفحة أخرى مفتوحة) = لا تعترض. */
export function usePopupBack(open: boolean, close: () => void, anchor: RefObject<HTMLElement | null>) {
  const closeRef = useRef(close);
  closeRef.current = close;
  useEffect(() => {
    if (!open) return;
    const entry = { visible: () => !!anchor.current?.getClientRects().length, close: () => closeRef.current() };
    popups.push(entry);
    return () => { popups.splice(popups.indexOf(entry), 1); };
  }, [open, anchor]);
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
      if (ce.detail?.activePage !== pageId) return;
      for (const [cond, close] of layersRef.current) {
        if (cond) { ce.preventDefault(); close(); return; }
      }
    };
    window.addEventListener('before-navigate-back', handle);
    return () => window.removeEventListener('before-navigate-back', handle);
  }, [pageId]);
}
