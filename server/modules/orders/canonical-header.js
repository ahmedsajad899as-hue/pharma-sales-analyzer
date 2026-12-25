// ════════════════════════════════════════════════════════════════════════════
// canonical-header.js — الأسماء الموحّدة في ترويسة طلبية الكروب (2026-12-22).
//
// طلب صاحب المشروع: الطلبية المحلَّلة تُسجَّل
//  • منطقتها = اسم المحافظة حصراً كما في التطبيق (كروب «مكتب النسق _ ميسان» أعطى
//    «حي ميسان»)، و
//  • مذخرها = اسمه في «قاعدة المذاخر» (صيدلي ← الصيدلي) كي يطابق الملفات والستوك.
// المكتوب يُحفظ في _areaWritten / _warehouseWritten. بغداد تبقى بمناطقها (تخمين
// المندوب فيها يقوم على المنطقة).
// ════════════════════════════════════════════════════════════════════════════

import prisma from '../../lib/prisma.js';
import { normalizeArabic, normalizeAreaName } from '../../lib/itemResolver.js';
import { loadRegistry, resolveInRegistry } from '../../lib/warehouseRegistry.js';
import { areaFromTitle } from './group-context.js';

const BAGHDAD = 'بغداد';
const CACHE_MS = 10 * 60_000;
// مفتاح صارم: بلا إسقاط «حي/محلة» — «حي ميسان» ليس «ميسان».
const strictKey = (s) => normalizeArabic(String(s ?? '')).toLowerCase();

let cache = null;
export async function loadPlaces() {
  if (cache && Date.now() - cache.at < CACHE_MS) return cache;
  const [provinces, areas] = await Promise.all([
    prisma.province.findMany({ select: { id: true, name: true, aliases: true } }),
    prisma.area.findMany({ where: { provinceId: { not: null } }, select: { name: true, provinceId: true } }),
  ]);
  const byId = new Map(provinces.map(p => [p.id, p]));
  const strict = new Map();   // مفتاح صارم ← محافظة
  const loose = new Map();    // مفتاح normalizeAreaName ← محافظة (لاسم الكروب)
  for (const p of provinces) {
    let aliases = [];
    try { aliases = JSON.parse(p.aliases || '[]'); } catch { aliases = []; }
    for (const n of [p.name, ...(Array.isArray(aliases) ? aliases : [])]) {
      const k = strictKey(n);
      if (k && !strict.has(k)) strict.set(k, p);
      const l = normalizeAreaName(String(n ?? ''));
      if (l && !loose.has(l)) loose.set(l, { id: p.id, name: p.name });
    }
  }
  const areaProv = new Map(); // اسم منطقة (صارم) ← محافظات سميّاتها
  for (const a of areas) {
    const k = strictKey(a.name);
    if (!k) continue;
    if (!areaProv.has(k)) areaProv.set(k, new Set());
    areaProv.get(k).add(a.provinceId);
  }
  const areaIndex = new Map([...areaProv.keys()].map(k => [k, k]));
  cache = { at: Date.now(), byId, strict, loose, areaProv, areaIndex };
  return cache;
}

/** محافظة نصّ منطقة: اسم/بديل محافظة، أو منطقة مسجّلة في محافظة واحدة. نقي. */
export function provinceOfAreaText(raw, places) {
  const k = strictKey(raw);
  if (!k) return null;
  const p = places.strict.get(k);
  if (p) return p;
  const ids = places.areaProv.get(k);
  if (ids?.size === 1) return places.byId.get([...ids][0]) ?? null;
  return null;
}

/** المحافظة التي يسمّيها اسم الكروب (أو منطقة فيه)، أو null. */
export function groupProvince(chatTitle, places) {
  if (!String(chatTitle ?? '').trim()) return null;
  const hit = areaFromTitle(chatTitle, new Map(), places.loose);
  return hit?.provinceId != null ? places.byId.get(hit.provinceId) ?? null : null;
}

/**
 * يوحّد المنطقة (اسم المحافظة) والمذخر (اسم القاعدة) في صفوف طلبية. لا يرمي.
 * @param {object[]} rows
 * @param {{ chatTitle?: string|null, user?: { id:number, officeId?: number|null },
 *           province?: { id:number, name:string }|null }} ctx  province = محافظة الكروب المعيَّنة (تغلب اسمه)
 */
export async function canonicalizeOrderHeader(rows, { chatTitle = null, user = null, province = null } = {}) {
  const live = (rows || []).filter(Boolean);
  if (!live.length) return { area: 0, warehouse: 0 };
  let areaN = 0, whN = 0;
  try {
    const places = await loadPlaces();
    const gp = province ?? groupProvince(chatTitle, places);
    for (const r of live) {
      const raw = String(r.area ?? '').trim();
      // كروب محافظة (غير بغداد) ⇒ اسمها حتى لو فارغة المنطقة أو كُتب حيّ داخلها.
      let p = gp && gp.name !== BAGHDAD ? gp : (raw ? provinceOfAreaText(raw, places) : null);
      if (p && p.name === BAGHDAD && !(raw && strictKey(raw) === strictKey(BAGHDAD))) p = null; // أحياء بغداد تبقى
      if (p && p.name !== raw) {
        if (raw && r._areaWritten == null) r._areaWritten = raw;
        r.area = p.name;
        areaN++;
      }
    }
  } catch (e) {
    console.error('[orders] توحيد المنطقة:', e?.message);
  }
  try {
    if (live.some(r => String(r.warehouse ?? '').trim())) {
      let officeId = user?.officeId;
      if (officeId === undefined && user?.id) {
        const u = await prisma.user.findUnique({ where: { id: user.id }, select: { officeId: true } });
        officeId = u?.officeId ?? null;
      }
      const reg = await loadRegistry(officeId ?? null);
      if (reg.entries.length) {
        for (const r of live) {
          const raw = String(r.warehouse ?? '').trim();
          if (!raw) continue;
          const hit = resolveInRegistry(reg, raw, String(r.area ?? ''));
          if (hit && hit.name !== raw) {
            if (r._warehouseWritten == null) r._warehouseWritten = raw;
            r.warehouse = hit.name;
            whN++;
          }
        }
      }
    }
  } catch (e) {
    console.error('[orders] توحيد المذخر:', e?.message);
  }
  if (areaN || whN) console.log(`[orders] canonical header: area=${areaN} warehouse=${whN}`);
  return { area: areaN, warehouse: whN };
}
