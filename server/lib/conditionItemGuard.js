// ════════════════════════════════════════════════════════════════════════════
// conditionItemGuard.js — ايتم صف مبيعات يُدخَل يدوياً/بالبوت/بلصق المحادثة (قاعدة المستخدم
// 2026-12-29): لا يُحفظ الاسم كما كُتب ولا يُنشأ ايتم جديد. الايتم يُختار من ايتمات المندوب
// المعيّنة له — نفس القائمة التي يحسب عليها تقريره (resolveSciRepItemIds) — فلا يُحفظ صف لا
// يظهر في التقرير («Biogest 100ampoule» 2026-12-29).
//   • اسم مطابق لأحد ايتماته، أو مرتبط به بقاعدة توحيد ⇒ يُربط تلقائياً.
//   • غير ذلك ⇒ need_pick: الواجهة تعرض ايتماته للاختيار، والخادم يرفض الحفظ.
//   • بلا مندوب معروف (أو مندوب بلا تحديد ايتمات) ⇒ كتالوج شركات المكتب.
// المطابقة الضبابية لا تُربط تلقائياً هنا عمداً: تُقترح أولاً في القائمة ويؤكدها المستخدم.
// ════════════════════════════════════════════════════════════════════════════
import prisma from './prisma.js';
import { loadResolutionContext, normalizeItemKey, resolveItemNameSync } from './itemResolver.js';
import { resolveEffectiveItemIds } from './itemScope.js';
import { makeUserFinder } from './userByName.js';

const REP_ROLES = new Set(['scientific_rep', 'team_leader', 'commercial_rep']);
const tokens = (s) => String(s ?? '').toLowerCase().match(/\p{L}+|\d+/gu) ?? [];

/** الأقرب للنص المكتوب أولاً، ثم أبجدياً. */
export function rankItems(text, items) {
  const want = [...new Set(tokens(text))];
  const score = (name) => { const have = new Set(tokens(name)); return want.reduce((n, t) => n + (have.has(t) ? (/\d/.test(t) ? 1 : 2) : 0), 0); };
  return items.map(i => ({ i, s: score(i.name) })).sort((a, b) => b.s - a.s || a.i.name.localeCompare(b.i.name)).map(x => x.i);
}

/**
 * دالة نقية لصف واحد.
 * @param {{item?:string, itemId?:number|null}} row
 * @param {{items:{id:number,name:string}[], catalog:{id:number,name:string}[], resolve:(name:string)=>({id:number,name:string}|null)}} scope
 * @returns {{status:'ok', item:object} | {status:'need_pick', reason:'unknown'|'not_rep', options:object[]}}
 */
export function resolveRowItem(row, { items, catalog, resolve }) {
  const text = String(row.item ?? '').trim();
  const id = Number(row.itemId) || null;
  const find = (x) => (x ? items.find(i => i.id === x.id) ?? items.find(i => normalizeItemKey(i.name) === normalizeItemKey(x.name)) : null);
  const known = (id && catalog.find(i => i.id === id)) || null;
  const hit = (id && items.find(i => i.id === id)) || find(known)
    || (!known && text ? items.find(i => normalizeItemKey(i.name) === normalizeItemKey(text)) || find(resolve(text)) : null);
  if (hit) return { status: 'ok', item: hit };
  const inCatalog = known || (text && (catalog.find(i => normalizeItemKey(i.name) === normalizeItemKey(text)) || resolve(text)));
  return { status: 'need_pick', reason: inCatalog ? 'not_rep' : 'unknown', options: rankItems(text, items) };
}

/** سياق طلب واحد: كتالوج مكتب المستخدم + قواعد التوحيد + ايتمات كل مندوب عند الحاجة. */
export async function loadConditionItemContext(actorId) {
  const me = actorId ? await prisma.user.findUnique({ where: { id: actorId }, select: { officeId: true, companyAssignments: { select: { companyId: true } } } }) : null;
  const own = (me?.companyAssignments ?? []).map(c => c.companyId);
  const companies = await prisma.scientificCompany.findMany({
    where: { OR: [{ id: { in: own } }, ...(me?.officeId != null ? [{ officeId: me.officeId }] : [])] }, select: { id: true },
  });
  const companyIds = companies.map(c => c.id);
  const [catalog, ctx, users] = await Promise.all([
    prisma.item.findMany({
      where: { scientificCompanyId: { in: companyIds }, isTemp: false },
      select: { id: true, name: true, price: true, warehousePrice: true, scientificCompany: { select: { name: true } } },
      orderBy: { name: 'asc' },
    }),
    loadResolutionContext({ scientificCompanyIds: companyIds }),
    prisma.user.findMany({
      where: { isActive: true, ...(me?.officeId != null ? { officeId: me.officeId } : {}) },
      select: { id: true, username: true, displayName: true, role: true, linkedRepId: true },
    }),
  ]);
  const byId = new Map(users.map(u => [u.id, u]));
  const userOf = makeUserFinder(users);
  const cache = new Map();
  const loadItems = async (user) => {
    let ids;
    if (user.linkedRepId) {
      // استيراد متأخر: scientific-reps.service ↔ sales.service يستوردان بعضهما.
      const { resolveSciRepItemIds } = await import('../modules/scientific-reps/scientific-reps.service.js');
      ({ itemIds: ids } = await resolveSciRepItemIds(user.linkedRepId));
    } else ids = await resolveEffectiveItemIds(user.id);
    if (!ids?.length) return null;
    const set = new Set(ids);
    const list = catalog.filter(i => set.has(i.id));
    return list.length ? list : null;
  };
  return {
    /** بلا كتالوج شركات (حساب خارج المكاتب) لا قائمة للاختيار منها ⇒ المسار القديم. */
    enabled: catalog.length > 0,
    async scopeOf(repName) {
      const user = byId.get(userOf(repName));
      if (!user || !REP_ROLES.has(user.role)) return { rep: null, items: catalog };
      if (!cache.has(user.id)) cache.set(user.id, loadItems(user));
      const items = await cache.get(user.id);
      return items ? { rep: user.displayName || user.username, items } : { rep: null, items: catalog };
    },
    catalog,
    resolve(name) {
      const r = resolveItemNameSync(name, ctx);
      return r.confidence === 'alias' || r.confidence === 'exact' ? r.canonicalItem : null;
    },
  };
}

/** استيراد قالب الإكسل الجماعي وملف مسوقي المحافظات لهما مطابقتهما الخاصة — كحارس المنطقة. */
const isBulkImport = (r) => r?.channel === 'province' || r?.source === 'warehouse-gap-template';

/** كل الصفوف. @returns {Promise<{status:'ok'|'need_pick'|'skipped', item?:object, rep?:string|null, reason?:string, options?:object[]}[]>} */
export async function resolveConditionItems(rows, actorId) {
  if (rows.every(isBulkImport)) return rows.map(() => ({ status: 'skipped' }));
  const ctx = await loadConditionItemContext(actorId);
  const out = [];
  for (const r of rows) {
    if (!ctx.enabled || isBulkImport(r)) { out.push({ status: 'skipped' }); continue; }
    const scope = await ctx.scopeOf(r?.scientificRep);
    out.push({ ...resolveRowItem(r || {}, { items: scope.items, catalog: ctx.catalog, resolve: ctx.resolve }), rep: scope.rep });
  }
  return out;
}

/** نص الرفض لصف واحد. */
export function itemPickMessage(name, x) {
  return x.reason === 'not_rep'
    ? `«${name}» ليس من ايتمات ${x.rep || 'المكتب'} — اختر من ايتماته أو غيّر المندوب`
    : `«${name}» غير معروف — اختر الايتم من ${x.rep ? `ايتمات ${x.rep}` : 'القائمة'}`;
}
