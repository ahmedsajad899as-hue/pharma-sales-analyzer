// ════════════════════════════════════════════════════════════════════════════
// provinceAreaMatch.js — منطقة طلبية ملف لكوديشن مسوقي المحافظات (قاعدة المستخدم 2026-12-20):
//   المحافظة أولاً، ثم عمود المنطقة: إن طابق (أو احتوى) اسمَ منطقة من مناطق تلك المحافظة ← تلك
//   المنطقة؛ وإلا ← اسم المحافظة نفسه. عمود المنطقة في ملف المسوقين نص حر («صيدليه مرتضى مسلم
//   جميل | حي العباس»، «سابقا…») فكان يُنشئ مناطق وهمية بأسماء صيدليات وعناوين.
// المطابقة: تام بعد التطبيع ← alias المنطقة ← احتواء كلمات كاملة (الأطول يفوز؛ تعادل بين منطقتين
// مختلفتين = لا تطابق). المناطق المعلَّمة للمراجعة (needsReview) لا تدخل — منها الوهمية القديمة.
// ════════════════════════════════════════════════════════════════════════════
import prisma from './prisma.js';
import { normalizeAreaName, normalizeArabic } from './itemResolver.js';
import { buildProvinceLookup, matchProvinceName } from './provinces.js';

const tokens = (s) => normalizeArabic(String(s ?? '').replace(/[|()[\]{}.:;+]/g, ' ')).toLowerCase().split(' ').filter(Boolean);

/**
 * دالة نقية. areas: [{ name, keys: string[] }] — مناطق المحافظة؛ keys = الاسم والـaliases بعد normalizeAreaName.
 * @returns {string|null} اسم المنطقة المطابقة، أو null
 */
export function matchProvinceArea(text, areas) {
  return pickProvinceArea(text, areas)?.name ?? null;
}

/** مثل matchProvinceArea لكن يُرجع عنصر areas نفسه (بحقوله الإضافية) أو null. */
export function pickProvinceArea(text, areas) {
  const raw = String(text ?? '').trim();
  if (!raw) return null;
  const whole = normalizeAreaName(raw);
  const segs = raw.split(/[|/\\،,\-–—]+/).map(s => normalizeAreaName(s)).filter(Boolean);
  for (const a of areas) if (a.keys.includes(whole)) return a;
  for (const a of areas) if (a.keys.some(k => segs.includes(k))) return a;
  // احتواء كلمات كاملة متتالية
  const t = tokens(raw);
  const joined = ` ${t.join(' ')} `;
  let best = null, bestLen = 0, tie = false;
  for (const a of areas) {
    for (const k of a.keys) {
      const kt = tokens(k);
      if (!kt.length || k.replace(/\s/g, '').length < 3) continue;
      if (kt.length === 1 && ['حي', 'مركز', 'شارع', 'قضاء', 'ناحيه', 'محله'].includes(kt[0])) continue;
      if (!joined.includes(` ${kt.join(' ')} `)) continue;
      const len = kt.join(' ').length;
      if (len > bestLen) { best = a; bestLen = len; tie = false; }
      else if (len === bestLen && best !== a) tie = true;
    }
  }
  return best && !tie ? best : null;
}

/** سياق المطابقة لكل المحافظات مرة واحدة: provinceName → areas. */
export async function loadProvinceAreaIndex() {
  const [provinces, areas, aliases] = await Promise.all([
    prisma.province.findMany({ select: { id: true, name: true, aliases: true } }),
    prisma.area.findMany({ where: { provinceId: { not: null }, needsReview: false }, select: { id: true, name: true, provinceId: true } }),
    prisma.areaAlias.findMany({ select: { fromKey: true, areaId: true } }),
  ]);
  const aliasOf = new Map();
  for (const al of aliases) { if (!aliasOf.has(al.areaId)) aliasOf.set(al.areaId, []); aliasOf.get(al.areaId).push(al.fromKey); }
  const byProv = new Map(provinces.map(p => [p.id, []]));
  for (const a of areas) {
    if (a.name.trim() === 'غير محدد') continue;
    byProv.get(a.provinceId)?.push({ name: a.name, keys: [normalizeAreaName(a.name), ...(aliasOf.get(a.id) ?? [])].filter(Boolean) });
  }
  const lookup = buildProvinceLookup(provinces);
  return { lookup, areasOf: (provName) => { const p = matchProvinceName(provName, lookup); return p ? { province: p.name, areas: byProv.get(p.id) ?? [] } : null; } };
}

/**
 * يطبّق القاعدة على صفوف تحمل محافظة (ملف المسوقين). rows: { province, area, areaLocked? }.
 * areaLocked = منطقة من «الأسماء المعتمدة» — تبقى كما هي. يُرجع صفوفاً جديدة.
 */
export function applyProvinceAreas(rows, index) {
  return rows.map(r => {
    if (!String(r.province ?? '').trim() || r.areaLocked) return r;
    const ctx = index.areasOf(r.province);
    if (!ctx) return r;
    const area = matchProvinceArea(r.area, ctx.areas) ?? ctx.province;
    return area === r.area ? r : { ...r, area, ...(r.area && !r.areaRaw ? { areaRaw: r.area } : {}) };
  });
}
