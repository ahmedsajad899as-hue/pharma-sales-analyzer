/**
 * أسماء المذاخر — أدوات مشتركة بين دفتر رصيد المذاخر (stock-ledger)، وقاعدة
 * المذاخر (warehouseRegistry.js)، ومحلل الطلبيات. نقيّة بلا قاعدة بيانات.
 */
import { normalizeArabic, normalizeAreaName } from './itemResolver.js';
import { IRAQ_PROVINCES, BAGHDAD_SUBPROVINCES } from './provinces.js';

export const regionKey = (s) => normalizeAreaName(String(s ?? '')) || '';
const regKey = regionKey;

// بادئات كلمة «مذخر» العامة الشائعة في عمود اسم المذخر نفسه (لا في ترويسة
// العمود — تلك WAREHOUSE_ALIASES أعلاه). بدونها "مذخر اوزون" لا يُطابق "اوزون"
// إطلاقاً رغم أنهما نفس المذخر بالضبط — لا في المطابقة التامة ولا الضبابية
// (كلمة كاملة إضافية تُنقص نسبة تداخل الكلمات دون العتبة). على غرار
// DOCTOR_PREFIX_RE في doctor-visits-import.js.
const WAREHOUSE_PREFIX_RE = /^(مذخر|مخزن|مستودع|مجهز)\s+/;
export function cleanWarehouseName(name) {
  let s = normalizeArabic(String(name ?? ''));
  for (let i = 0; i < 2 && WAREHOUSE_PREFIX_RE.test(s); i++) s = s.replace(WAREHOUSE_PREFIX_RE, '').trim();
  return s;
}
/** مفتاح مطابقة اسم مذخر: منظَّف بلا بادئة «مذخر»، بحروف صغيرة */
export const warehouseNameKey = (s) => cleanWarehouseName(s).toLowerCase();
const whKey = warehouseNameKey;
/** مفتاح تصنيف/حفظ موحّد لاسم مذخر — نفس القيمة تُستعمل في WarehouseNameLink.fromKey.
 *  مُصدَّر أيضاً لسكربت scripts/stock-ledger-name-cleanup.mjs. */
export const warehouseLinkKey = (name, region) => whKey(name) + '|' + regKey(region);

// أسماء المحافظات ومراكزها مطبَّعة — لاحقة «- بغداد» في اسم مذخر ميركاتو
const PROVINCE_KEYS = new Set(IRAQ_PROVINCES.flatMap(p => [p.name, ...p.aliases]).map(n => normalizeAreaName(n)).filter(Boolean));

// منطقة ← محافظتها: اسم المحافظة/مركزها/قضاء معروف، أو قسم/منطقة من بغداد
const PROVINCE_BY_KEY = new Map();
for (const p of IRAQ_PROVINCES) for (const n of [p.name, ...p.aliases]) { const k = normalizeAreaName(n); if (k) PROVINCE_BY_KEY.set(k, p.name); }
const BAGHDAD_TOKENS = BAGHDAD_SUBPROVINCES.flatMap(sp => [sp.name, ...sp.areas]).map(n => normalizeAreaName(n)).filter(t => t && t.length >= 3);
const provCache = new Map();
/** محافظة منطقة نصية، أو null إن لم تُعرف (لا تخمين) */
export function provinceOfRegion(region) {
  const k = normalizeAreaName(String(region ?? ''));
  if (!k) return null;
  if (provCache.has(k)) return provCache.get(k);
  let out = PROVINCE_BY_KEY.get(k) ?? null;
  if (!out) {
    for (const [pk, name] of PROVINCE_BY_KEY) { if (k.startsWith(pk + ' ') || k.endsWith(' ' + pk)) { out = name; break; } }
  }
  if (!out && BAGHDAD_TOKENS.some(t => k.includes(t))) out = 'بغداد';
  provCache.set(k, out);
  return out;
}

/**
 * محافظة المذخر من لاحقة اسمه نفسه: «اسبرين - بغداد»، «الاسطورة / الفلوجة»،
 * «طريق السلام / الحارثية / بغداد». هي الدليل الأقوى على محافظة المذخر — أقوى من عمود
 * «المدينة» في ميركاتو/اللكوديشن، الذي هو مدينة الصيدلية المشترية لا المذخر (مذخر
 * بغدادي يبيع لصيدلية في ديالى). null إن لا لاحقة محافظة.
 */
export function provinceOfWarehouseName(name) {
  const m = String(name ?? '').trim().match(/[-–—/\\|]\s*([^-–—/\\|]+)$/);
  return m ? provinceOfRegion(m[1].trim()) : null;
}

/**
 * ميركاتو يكتب المذخر «العناية المتميزة - بغداد» وملف الستوك «العناية المتميزة»
 * (ومنطقته زون مثل «الحارثية ح» لا «بغداد») — فلا تطابق تام ويتعلّق كل شيء
 * بالتشابه، الذي يصير «ask» (فيسقط المبيع بصمت) متى وُجد مرشّحان. تُحذف اللاحقة
 * حين تكون منطقة الصف نفسها أو اسم محافظة/مركزها. يُعيد null إن لا لاحقة.
 */
export function stripRegionSuffix(name, region) {
  const m = String(name ?? '').trim().match(/^(.*\S)\s*[-–—/\\|]\s*([^-–—/\\|]+)$/);
  if (!m) return null;
  const tail = normalizeAreaName(m[2].trim());
  if (!tail) return null;
  if (tail === regKey(region) || PROVINCE_KEYS.has(tail)) return m[1].trim();
  return null;
}

