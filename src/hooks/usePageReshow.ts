import { useEffect, useRef, type RefObject } from 'react';

/**
 * الصفحات تبقى محمَّلة مخفية عند التنقل (App.tsx)، فيُستدعى هذا حين تعود للظهور لتجديد بياناتها.
 * لا يُستدعى عند أول ظهور: الصفحة تحمّل بياناتها بنفسها.
 */
export function usePageReshow(ref: RefObject<HTMLElement | null>, onShow: () => void) {
  const cb = useRef(onShow);
  cb.current = onShow;
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    let wasHidden = false;
    const io = new IntersectionObserver(([entry]) => {
      // صفحة مخفية بـdisplay:none بلا أبعاد؛ الخروج بالتمرير لا يُحسب إخفاءً
      if (!entry.isIntersecting) { if (!el.offsetParent && !el.getClientRects().length) wasHidden = true; return; }
      if (wasHidden) { wasHidden = false; cb.current(); }
    });
    io.observe(el);
    return () => io.disconnect();
  }, [ref]);
}
