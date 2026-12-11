/**
 * قاعدة أسماء المذاخر — لكل مكتب: المذخر (OrderWarehouse = «دليل المذاخر») + محافظته
 * + أسماؤه البديلة + مندوبه التجاري. تُستعمل لتوحيد اسم المذخر أينما ورد: ملفات
 * الستوك، ميركاتو، مبيع المكتب، اللكوديشن، وطلبيات الكروبات.
 *
 * المطابقة: مفتاح الاسم المنظَّف (بلا «مذخر»، وبلا لاحقة «- بغداد») يساوي مفتاح اسم
 * المذخر أو أحد أسمائه البديلة. نفس الاسم في محافظتين ⟵ تحسمه محافظة الصف؛ بلا
 * حسم ⟵ لا مطابقة (لا تخمين). التشابه الضبابي هنا للاقتراح فقط، لا للمطابقة.
 */
import prisma from './prisma.js';
import { similarity } from './fuzzyMatch.js';
import { warehouseNameKey, stripRegionSuffix, provinceOfRegion, provinceOfWarehouseName } from './warehouseNames.js';

const TTL_MS = 60_000;
const cache = new Map(); // officeId → { at, promise }

/** مفاتيح اسم: الاسم كما هو + بلا لاحقة المحافظة */
export function nameKeys(name, region = '') {
  const out = new Set();
  const k = warehouseNameKey(name);
  if (k) out.add(k);
  const stripped = stripRegionSuffix(name, region);
  if (stripped) { const s = warehouseNameKey(stripped); if (s) out.add(s); }
  // الدليل يكتب «طريق السلام / الحارثية / بغداد» والملفات «طريق السلام - بغداد»: الاسم
  // الأساس قبل أول فاصل. المحافظة تحسم التضارب (resolveInRegistry)
  const base = String(name ?? '').split(/[-–—/\\|(]/)[0].trim();
  if (base && base !== String(name).trim()) { const b = warehouseNameKey(base); if (b && b.length >= 3) out.add(b); }
  return out;
}

/** محافظة مذخر الدليل: المحفوظة، وإلا من لاحقة اسمه («الاتحاد / الفلوجة») */
function entryProvince(w) {
  if (w.province) return provinceOfRegion(w.province) ?? w.province;
  return provinceOfWarehouseName(w.name);
}

/**
 * محافظة يشهد بها اسم المذخر أو أحد أسمائه البديلة («شبر - بغداد») — إن اتفقت كل
 * اللواحق على محافظة واحدة؛ وإلا null. تكشف مذخراً حُفظ بمحافظة خاطئة.
 */
export function suffixProvince(w) {
  const provs = new Set([w.name, ...(w.aliases ?? [])].map(provinceOfWarehouseName).filter(Boolean));
  return provs.size === 1 ? [...provs][0] : null;
}

/**
 * محافظة الصف: لاحقة اسم المذخر أولاً («اسبرين - بغداد»)، ثم منطقة الصف — إلا إن
 * كانت المنطقة مجرد قرينة (regionIsHint: مدينة الصيدلية في ميركاتو/اللكوديشن، فمذخر
 * بغداد يبيع لصيدليات ديالى). يُعيد { strong, hint }: strong تحصر، hint ترجّح فقط.
 */
export function rowProvince(rawName, region = '', regionIsHint = false) {
  const nameProv = provinceOfWarehouseName(rawName);
  const regProv = provinceOfRegion(region);
  const strong = nameProv ?? (regionIsHint ? null : regProv);
  return { strong, hint: strong ? null : regProv };
}

export function invalidateRegistry(officeId) {
  if (officeId == null) cache.clear(); else cache.delete(officeId);
}

/**
 * @returns {Promise<{ entries: Array<{id:number,name:string,province:string|null,aliases:string[],commercialRepId:number|null,keys:Set<string>}>, byKey: Map<string, any[]> }>}
 */
export function loadRegistry(officeId) {
  if (officeId == null) return Promise.resolve({ entries: [], byKey: new Map() });
  const hit = cache.get(officeId);
  if (hit && Date.now() - hit.at < TTL_MS) return hit.promise;
  const promise = (async () => {
    const rows = await prisma.orderWarehouse.findMany({
      where: { officeId },
      select: { id: true, name: true, province: true, aliases: true, commercialRepId: true },
    });
    const entries = rows.map(w => {
      const province = entryProvince(w);
      const keys = new Set();
      for (const n of [w.name, ...(w.aliases ?? [])]) for (const k of nameKeys(n, province ?? '')) keys.add(k);
      return { id: w.id, name: w.name, province, aliases: w.aliases ?? [], commercialRepId: w.commercialRepId, keys };
    });
    const byKey = new Map();
    for (const e of entries) for (const k of e.keys) {
      if (!byKey.has(k)) byKey.set(k, []);
      byKey.get(k).push(e);
    }
    return { entries, byKey };
  })();
  cache.set(officeId, { at: Date.now(), promise });
  promise.catch(() => cache.delete(officeId));
  return promise;
}

/** قاعدة مكتب مستخدم (دفتر/رافع ملف) */
export async function loadRegistryForUser(userId) {
  if (!userId) return loadRegistry(null);
  const u = await prisma.user.findUnique({ where: { id: userId }, select: { officeId: true } });
  return loadRegistry(u?.officeId ?? null);
}

/**
 * مذخر القاعدة لاسم خام، أو null. region = منطقة/محافظة الصف (قد تكون فارغة).
 */
export function resolveInRegistry(reg, rawName, region = '', { regionIsHint = false } = {}) {
  if (!reg?.entries?.length || !rawName) return null;
  const hits = new Set();
  for (const k of nameKeys(rawName, region)) for (const e of reg.byKey.get(k) ?? []) hits.add(e);
  if (!hits.size) return null;
  let list = [...hits];
  const { strong, hint } = rowProvince(rawName, region, regionIsHint);
  if (strong) {
    const same = list.filter(e => e.province === strong);
    list = same.length ? same : list.filter(e => !e.province);
  } else if (hint && list.length > 1) {
    // «الصيدلي» في النجف والحلة والعمارة: مدينة الصيدلية ترجّح، لا تحصر
    const h = list.filter(e => e.province === hint);
    if (h.length === 1) list = h;
  }
  return list.length === 1 ? list[0] : null;
}

/** أقرب مذخر في القاعدة لاسم غير معروف — للاقتراح فقط */
export function suggestFromRegistry(reg, rawName, region = '', { regionIsHint = false } = {}) {
  if (!reg?.entries?.length) return null;
  const keys = [...nameKeys(rawName, region)];
  if (!keys.length) return null;
  const rowProv = rowProvince(rawName, region, regionIsHint).strong;
  let best = null;
  for (const e of reg.entries) {
    if (rowProv && e.province && e.province !== rowProv) continue;
    for (const ek of e.keys) {
      for (const k of keys) {
        let score = similarity(k, ek);
        // «العناية» ⊂ «العناية الطبية»: كلمة كاملة مشتركة في البداية
        const [a, b] = k.length < ek.length ? [k, ek] : [ek, k];
        if (a.length >= 3 && (b.startsWith(a + ' ') || b.endsWith(' ' + a))) score = Math.max(score, 0.75);
        if (!best || score > best.score) best = { id: e.id, name: e.name, province: e.province, score };
      }
    }
  }
  return best && best.score >= 0.5 ? { ...best, score: Math.round(best.score * 100) / 100 } : null;
}
