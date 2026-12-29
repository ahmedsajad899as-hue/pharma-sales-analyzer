import { useCallback, useRef, useState } from 'react';

/** ايتم من قائمة المندوب — بنفس شكل /api/items. */
export interface RepItem { id: number; name: string; price: number | null; warehousePrice: number | null; scientificCompany: { name: string } | null }
/** enabled=false: حساب بلا كتالوج شركات — لا قيد على الايتم. rep=null: القائمة كتالوج المكتب. */
export interface RepItemList { enabled: boolean; rep: string | null; items: RepItem[] }

/**
 * ايتمات كل مندوب (GET /api/sales/rep-items) — القائمة الوحيدة التي يقبلها الخادم عند حفظ
 * المبيعات (server/lib/conditionItemGuard.js). تُجلب مرة لكل اسم؛ undefined حتى تصل.
 */
export function useRepItems(token: string | null | undefined) {
  const [lists, setLists] = useState<Record<string, RepItemList>>({});
  const asked = useRef(new Set<string>());
  return useCallback((rep: string): RepItemList | undefined => {
    const key = rep.trim();
    if (token && !asked.current.has(key)) {
      asked.current.add(key);
      fetch(`/api/sales/rep-items?rep=${encodeURIComponent(key)}`, { headers: { Authorization: `Bearer ${token}` } })
        .then(r => (r.ok ? r.json() : Promise.reject(new Error(String(r.status)))))
        .then(j => setLists(m => ({ ...m, [key]: j.data })))
        .catch(() => { setTimeout(() => asked.current.delete(key), 5000); }); // تُعاد المحاولة لاحقاً
    }
    return lists[key];
  }, [token, lists]);
}
