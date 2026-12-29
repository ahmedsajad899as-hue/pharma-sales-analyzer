import { normalizeArabic } from './itemResolver.js';

const nameKey = (s) => normalizeArabic(String(s ?? '')).toLowerCase().replace(/\s+/g, ' ').trim();

/**
 * الاسم ← معرّف المستخدم الوحيد الذي يحمله (اسم العرض أو الدخول): تطابق تام، وإلا بادئة كلمات
 * فريدة، وإلا null.
 * @param {{id:number, username?:string, displayName?:string}[]} users
 */
export function makeUserFinder(users) {
  const byName = new Map();
  for (const u of users) {
    for (const n of [u.displayName, u.username]) {
      const k = nameKey(n);
      if (!k) continue;
      if (!byName.has(k)) byName.set(k, []);
      if (!byName.get(k).includes(u.id)) byName.get(k).push(u.id);
    }
  }
  return (name) => {
    const k = nameKey(name);
    if (!k) return null;
    const exact = byName.get(k);
    if (exact?.length === 1) return exact[0];
    if (exact?.length) return null;
    const hits = new Set();
    for (const [n, ids] of byName) if (n.startsWith(k + ' ') || k.startsWith(n + ' ')) ids.forEach(i => hits.add(i));
    return hits.size === 1 ? [...hits][0] : null;
  };
}
