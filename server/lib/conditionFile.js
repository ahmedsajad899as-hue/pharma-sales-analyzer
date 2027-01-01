// ════════════════════════════════════════════════════════════════════════════
// conditionFile.js — «ملف الكوديشن»: مبيعات المذاخر التي لا تأتي من إكسل
// ميركاتو نفسه — طلبيات بوت تلكرام/فايبر + إكسل الكوديشن (WarehouseGapImportModal).
//
// الملف حاوية تراكمية واحدة لكل (حساب × عملة) مصدرها 'mercato' — فكل مؤشرات
// ميركاتو (bySource.mercato، عدد الطلبيات، رصيد المذاخر…) تحتسبه بلا تعديل —
// لكنه UploadedFile مستقل فيُفعَّل/يُعطَّل وحده بجانب ملف ميركاتو. يُميَّز بلاحقة
// mergeGroup (راجع CONDITION_VARIANT في saleFingerprint.js).
//
// هنا: قراءة الملف «شيت لكل مندوب» (عرض داخل التطبيق + تصدير إكسل)، وترحيل
// طلبيات البوت/إكسل الكوديشن القديمة المحفوظة داخل ملفات ميركاتو إليه.
// ════════════════════════════════════════════════════════════════════════════

import XLSX from 'xlsx';
import prisma from './prisma.js';
import { CONDITION_VARIANT, fileVariant, fingerprintRows } from './saleFingerprint.js';
import { resolveCumulativeTarget, openMergeBatch, closeMergeBatch, refreshCumulativeFile, monthsLabelOf } from './cumulativeFile.js';
import { UNDATED_CUTOFF, buildMonthFilter, monthToRange } from './salesMonths.js';
import { repCoreName, repCoreKey, normalizeRepName, buildRepIndex, matchRepName } from './repNameMatch.js';
import { leaderSide } from './repNamePickerTree.js';
import { PROVINCE_MARKETER_WHERE, PROVINCE_MARKETER_PROVINCES_SELECT, marketerProvinceIdsOf } from './provinceScope.js';
import { getManagerRoster } from './managerRoster.js';
import { isOfficeWideRosterRole } from './officeScope.js';
import { loadItemOwnerManagers } from './itemOwnerManager.js';
import { loadManagerSeat, loadProvinceSeatReps } from './provinceSeats.js';
import { loadTransitSales, officeFileIdsOf, parseTransitRow } from './transitOrders.js';
import { loadTransitInYazen } from './yazenTransit.js';
import { loadNoTransitRepIds, dropsProvinceTransit } from './provinceMarketerTransit.js';
import { PHARMACY_KIND, parseCustomerInfoLabels, normalizeCustomerInfoLabel, repSideOf } from './pharmacyRep.js';
import { getDataVersion } from '../middleware/heavyGetCache.js';
import { normalizeArabic, normalizeAreaName } from './itemResolver.js';
import { buildProvinceLookup, matchProvinceName, extractRawColumnValue, PROVINCE_COLUMN_ALIASES } from './provinces.js';

export const isConditionFile = (file) => fileVariant(file) === CONDITION_VARIANT;

/** مصادر rawData.source التي تخصّ ملف الكوديشن. */
const CONDITION_SOURCES = ['telegram-order', 'viber-order', 'whatsapp-order', 'warehouse-gap-template'];
const SOURCE_LABEL = {
  'telegram-order':         'بوت تلكرام',
  'viber-order':            'إضافة يدوية من التطبيق',
  'whatsapp-order':         'بوت واتساب',
  'wa_group-order':         'كروب واتساب',
  'warehouse-gap-template': 'إكسل اللكوديشن',
  'manual-invoice':         'فاتورة يدوية',
};

const parseRaw = (s) => { try { return JSON.parse(s || '{}') || {}; } catch { return {}; } };
const NO_REP = 'بلا مندوب';

/**
 * صفوف الملف مجمّعة حسب المندوب. المندوب = المندوب العلمي المختار عند مراجعة
 * الطلبية (rawData.scientificRep) وإلا مندوب الصف (إكسل الكوديشن يحمل عموداً له).
 * الصفوف المخفية (رفعة موقوفة/فلتر أعمدة) مستثناة — كما تراها التقارير.
 *
 * transit: طلبيات الترانزيت من ملفات المكتب المفعّلة (راجع transitSourceFiles)
 * تُضاف لشيت كل مندوب تخصّه بعلامة «ترانزيت» — للقراءة فقط، صفوفها في ملف المكتب.
 */
/**
 * محافظة الصف — لزرّي «بغداد / المحافظات» في عرض الملف. من محافظة منطقته، وإلا
 * منطقة بنفس الاسم لها محافظة (المناطق لكل حساب)، وإلا عمود المحافظة في الصف.
 */
async function loadProvinceResolver() {
  const [provinces, areas] = await Promise.all([
    prisma.province.findMany({ select: { id: true, name: true, aliases: true } }),
    prisma.area.findMany({ where: { provinceId: { not: null } }, select: { name: true, province: { select: { name: true } } } }),
  ]);
  const lookup = buildProvinceLookup(provinces);
  const byArea = new Map();
  for (const a of areas) {
    const k = normalizeAreaName(a.name);
    if (k && !byArea.has(k)) byArea.set(k, a.province.name);
  }
  return ({ areaName = '', raw = null } = {}) => {
    if (areaName) {
      const p = byArea.get(normalizeAreaName(areaName)) || matchProvinceName(areaName, lookup)?.name;
      if (p) return p;
    }
    const col = raw ? (raw.province || extractRawColumnValue(raw, PROVINCE_COLUMN_ALIASES)) : '';
    return (col && matchProvinceName(col, lookup)?.name) || '';
  };
}

// ── اسم الصف ← حساب المندوب (طلب 2026-12-06: «حسين علي عبدالله» له لكوديشن في تقريره ولا
// يظهر اسمه في الملف). التقرير (resolveSciRepSales) ينسب الصف بالاسم كاملاً + روابط الأسماء
// (SciRepNameLink) + النواة؛ والملف كان يعرض الاسم الخام وحده، فصفٌّ باسم مختصر في الملف
// يظهر بشيت آخر (ويُسقطه فلتر الفريق عند حسابات المكتب). الآن الشيت = الحساب بنفس المفاتيح.

/**
 * دالة نقية: أسماء الملف ← حساب. الاسم كاملاً، ثم رابط الاسم، ثم النواة (بلا لاحقة «/ المنطقة»)
 * — كلٌّ بشرط أن يخصّ حساباً واحداً، وإلا لا حسم (يبقى الاسم الخام).
 * @param {{userId:number, name:string, repName?:string|null, repId?:number|null}[]} accounts
 * @param {{fromKey:string, repId:number}[]} links
 */
export function buildAccountNameResolver(accounts, links = []) {
  const full = new Map(), core = new Map(), linked = new Map(), byRep = new Map();
  const add = (m, k, a) => { if (!k) return; if (!m.has(k)) m.set(k, new Set()); m.get(k).add(a); };
  for (const a of accounts) {
    for (const n of new Set([a.name, a.repName].filter(Boolean))) { add(full, normalizeRepName(n), a); add(core, repCoreKey(n), a); }
    if (a.repId != null) { if (!byRep.has(a.repId)) byRep.set(a.repId, new Set()); byRep.get(a.repId).add(a); }
  }
  for (const l of links) for (const a of byRep.get(l.repId) ?? []) add(linked, l.fromKey, a);
  const one = (m, k) => { const set = m.get(k); return set && set.size === 1 ? [...set][0] : null; };
  return (name) => {
    const v = String(name ?? '').trim();
    if (!v) return null;
    return one(full, normalizeRepName(v)) || one(linked, normalizeRepName(v)) || one(core, repCoreKey(v));
  };
}

const ACCOUNT_ROLES = ['scientific_rep', 'team_leader', 'commercial_rep'];
const accountResolverMemo = new Map(); // officeId -> { ver, at, promise }
async function loadAccountResolver(officeId) {
  if (officeId == null) return () => null;
  const ver = getDataVersion();
  const hit = accountResolverMemo.get(officeId);
  if (hit && hit.ver === ver && Date.now() - hit.at < REP_SCOPES_TTL) return hit.promise;
  const promise = (async () => {
    const users = await prisma.user.findMany({
      where:  { officeId, isActive: true, role: { in: ACCOUNT_ROLES } },
      select: { id: true, displayName: true, username: true, linkedRepId: true, linkedRep: { select: { name: true } } },
    });
    const repIds = [...new Set(users.map(u => u.linkedRepId).filter(x => x != null))];
    const links = repIds.length
      ? await prisma.sciRepNameLink.findMany({ where: { scientificRepId: { in: repIds } }, select: { fromKey: true, scientificRepId: true } })
      : [];
    return buildAccountNameResolver(
      users.map(u => ({ userId: u.id, name: u.displayName || u.username, repName: u.linkedRep?.name ?? null, repId: u.linkedRepId })),
      links.map(l => ({ fromKey: l.fromKey, repId: l.scientificRepId })),
    );
  })();
  accountResolverMemo.set(officeId, { ver, at: Date.now(), promise });
  promise.catch(() => accountResolverMemo.delete(officeId));
  return promise;
}

async function fileOfficeId(fileId) {
  const f = await prisma.uploadedFile.findUnique({ where: { id: fileId }, select: { user: { select: { officeId: true } } } });
  return f?.user?.officeId ?? null;
}

function toConditionRow(s, provinceOf, rep) {
  const raw = parseRaw(s.rawData);
  const qty = Number(s.quantity) || 0;
  const total = Number(s.totalValue) || 0;
  return {
      id:        s.id,
      date:      s.saleDate && new Date(s.saleDate) >= UNDATED_CUTOFF ? new Date(s.saleDate).toISOString().slice(0, 10) : '',
      invoice:   String(raw.invoiceNumber ?? '').trim(),
      pharmacy:  String(raw.pharmacy || s.customer?.name || '').trim(),
      area:      s.area?.name && s.area.name !== 'غير محدد' ? s.area.name : '',
      // «غير محدد» منطقة حاوية محافظتها بغداد على الإنتاج — لا تُعطي محافظة (صفوف مسوقي المحافظات بلا منطقة).
      province:  (s.area?.name !== 'غير محدد' && s.area?.province?.name) || provinceOf({ areaName: s.area?.name !== 'غير محدد' ? s.area?.name : '', raw }),
      warehouse: String(raw.warehouse ?? '').trim(),
      item:      s.item?.name ?? '',
      company:   String(raw.company ?? '').trim() || (s.item?.scientificCompany?.name ?? ''),
      quantity:  qty,
      bonus:     Number(raw.bonus) || 0,
      unitPrice: Number(raw.unitPrice) || (qty ? Math.round((total / qty) * 100) / 100 : 0),
      total,
      source:    SOURCE_LABEL[raw.source] || '',
      rep,
      itemId:    s.itemId ?? null,
      sciCompanyId: s.item?.scientificCompanyId ?? null,
      // أزواج حسمها المراجِع «ليست مكررة» (lib/dupKeep.js)
      ...(Array.isArray(raw.dupKeep) && raw.dupKeep.length ? { dupKeep: raw.dupKeep } : {}),
    };
}

export async function loadConditionSheets(fileId, { month = null, transit = null, officeId = undefined } = {}) {
  const provinceOf = await loadProvinceResolver();
  const accountOf = await loadAccountResolver(officeId !== undefined ? officeId : await fileOfficeId(fileId));
  const sales = await prisma.sale.findMany({
    where:   { uploadedFileId: fileId, isHidden: false, recordType: 'sale', ...buildMonthFilter(month) },
    orderBy: [{ saleDate: 'asc' }, { id: 'asc' }],
    select: {
      id: true, quantity: true, totalValue: true, saleDate: true, rawData: true,
      itemId: true, item: { select: { name: true, scientificCompanyId: true, scientificCompany: { select: { name: true } } } }, area: { select: { name: true, province: { select: { name: true } } } },
      customer: { select: { name: true } }, representative: { select: { name: true } },
    },
  });

  const byRep = new Map();
  for (const s of sales) {
    const raw = parseRaw(s.rawData);
    const sciName = String(raw.scientificRep || '').trim();
    const fileName = String(s.representative?.name || '').trim();
    // الحساب (بمفاتيح التقرير) وإلا الاسم الخام كما كان.
    const account = accountOf(sciName) || accountOf(fileName);
    const rep = (account ? repCoreName(account.name) : repCoreName(sciName || fileName)) || NO_REP;
    const qty = Number(s.quantity) || 0;
    const total = Number(s.totalValue) || 0;
    const row = toConditionRow(s, provinceOf, rep);
    if (!byRep.has(rep)) byRep.set(rep, { rep, rows: [], quantity: 0, total: 0, orders: new Set() });
    const g = byRep.get(rep);
    if (account) g.userId ??= account.userId;
    g.rows.push(row);
    g.quantity += qty;
    g.total += total;
    g.orders.add(row.invoice || `${row.date}|${row.pharmacy}`);
  }

  if (transit?.officeFileIds?.length) {
    const transitRows = await loadTransitConditionRows(fileId, { month, ...transit, provinceOf });
    // نفس المندوب قد يُكتب في صفوف الكوديشن باسم أطول من اسم حسابه.
    const index = buildRepIndex([...byRep.keys()].filter(k => k !== NO_REP).map((k, i) => ({ id: i, name: k })));
    const keyOf = (name) => {
      if (byRep.has(name)) return name;
      const m = matchRepName(name, index);
      return m.status === 'exact' ? m.rep.name : name;
    };
    for (const { reps, row } of transitRows) {
      for (const name of reps.length ? reps : [NO_REP]) {
        const rep = keyOf(name);
        if (!byRep.has(rep)) byRep.set(rep, { rep, rows: [], quantity: 0, total: 0, orders: new Set() });
        const g = byRep.get(rep);
        if (name !== NO_REP) g.userId ??= accountOf(name)?.userId;
        g.rows.push({ ...row, rep });
        g.quantity += row.quantity;
        g.total += row.total;
        g.orders.add(row.invoice || `${row.date}|${row.pharmacy}`);
      }
    }
    for (const g of byRep.values()) g.rows.sort((a, b) => String(a.date).localeCompare(String(b.date)) || a.id - b.id);
  }

  return [...byRep.values()]
    .map(g => ({ rep: g.rep, ...(g.userId != null ? { userId: g.userId } : {}), rows: g.rows, quantity: g.quantity, total: g.total, orders: g.orders.size }))
    .sort((a, b) => (a.rep === NO_REP) - (b.rep === NO_REP) || b.total - a.total);
}

// ── مسوقو بغداد: صفوفهم = صفوف «Liquidation» في تقريرهم (طلب 2026-12-06) ──────────────
// تيم «نور الدين / ليدر الرصافة» له 14 طلبية Liquidation في «تحليل المبيعات» ولا شيء في الملف:
// الملف ينسب الترانزيت بقواعده (pickTransitReps) ويعرض ملفاً واحداً، والتقرير بقواعد المسوّق
// (resolveSciRepSales). الآن لكل مسوق بغداد تُؤخذ صفوفه من التقرير نفسه وتُضاف لشيته.

const COND_ROW_SELECT = {
  id: true, quantity: true, totalValue: true, saleDate: true, rawData: true, uploadedFileId: true,
  itemId: true, item: { select: { name: true, scientificCompanyId: true, scientificCompany: { select: { name: true } } } }, area: { select: { name: true, province: { select: { name: true } } } },
  customer: { select: { name: true } }, representative: { select: { name: true } },
};

/** مسوقو بغداد في المكتب: فارمسي، وليس مسوق محافظة — إلا من قائده/هو من الكرخ/الرصافة. */
async function loadBaghdadMarketers(officeId) {
  const users = await prisma.user.findMany({
    where: { officeId, isActive: true, role: { in: ACCOUNT_ROLES }, linkedRep: { is: { repKind: PHARMACY_KIND } } },
    select: { id: true, displayName: true, username: true, linkedRepId: true, managersOfUser: { select: { manager: { select: { displayName: true, username: true } } } } },
  });
  if (!users.length) return [];
  const pv = new Set((await prisma.user.findMany({ where: { AND: [PROVINCE_MARKETER_WHERE, { id: { in: users.map(u => u.id) } }] }, select: { id: true } })).map(u => u.id));
  const side = (n) => /كرخ|رصاف/.test(n || '');
  return users
    .filter(u => u.linkedRepId != null && (!pv.has(u.id) || side(u.displayName) || u.managersOfUser.some(m => side(m.manager?.displayName || m.manager?.username))))
    .map(u => ({ userId: u.id, repId: u.linkedRepId, name: u.displayName || u.username }));
}

export async function attachMarketerReportRows(sheets, { fileId, month = null, transit = null, viewerId = null, officeId = undefined } = {}) {
  const oid = officeId !== undefined ? officeId : await fileOfficeId(fileId);
  const fileIds = [...new Set([fileId, ...(transit?.lookupFileIds || [])])];
  if (oid == null || !viewerId) return sheets;
  const marketers = await loadBaghdadMarketers(oid);
  if (!marketers.length) return sheets;
  const { resolveRepLiquidationRows } = await import('../modules/scientific-reps/scientific-reps.service.js');
  const range = month && month !== 'all' ? monthToRange(month) : null;
  // ثلاثة معاً (الانتظار أغلبه على قاعدة البيانات) — كان واحداً بعد واحد فطال الحساب حتى مهلة الخادم.
  const perRep = [];
  const t0 = Date.now();
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(3, marketers.length) }, async () => {
    while (next < marketers.length) {
      const m = marketers[next++];
      try { perRep.push({ m, rows: await resolveRepLiquidationRows(m.repId, fileIds, range, viewerId) }); }
      catch (e) { console.error('[condition] صفوف المسوق', m.name, e?.message); }
    }
  }));
  if (Date.now() - t0 > 3000) console.log(`[condition] صفوف ${marketers.length} مسوق بغداد في ${Date.now() - t0}ms`);
  const known = new Map();
  for (const sh of sheets) for (const r of sh.rows) if (!known.has(r.id)) known.set(r.id, r);
  const missing = [...new Set(perRep.flatMap(p => p.rows.map(r => r.id)).filter(id => !known.has(id)))];
  if (missing.length) {
    const provinceOf = await loadProvinceResolver();
    const transitIds = new Set(perRep.flatMap(p => p.rows.filter(r => r.transit).map(r => r.id)));
    const rows = await prisma.sale.findMany({ where: { id: { in: missing } }, select: COND_ROW_SELECT });
    for (const s of rows) {
      const row = toConditionRow(s, provinceOf, '');
      if (transitIds.has(s.id)) {
        const t = parseTransitRow(s.rawData, s.totalValue);
        Object.assign(row, { transit: true, source: 'ترانزيت', note: t?.note || '', bonus: 0, warehouse: s.customer?.name ?? row.warehouse, pharmacy: t?.pharmacy || row.pharmacy, area: t?.areaHint || '',
          province: (t?.areaHint && provinceOf({ areaName: t.areaHint })) || '' });
      } else if (s.uploadedFileId !== fileId) {
        // صف من ملف لكوديشن آخر — يُعرض هنا ولا يُعدَّل من هذه النافذة.
        Object.assign(row, { foreign: true, note: 'من ملف لكوديشن آخر' });
      }
      known.set(s.id, row);
    }
  }
  const byKey = new Map(sheets.map(sh => [sh.rep, sh]));
  const moved = new Set();
  for (const { m, rows } of perRep) {
    if (!rows.length) continue;
    const key = repCoreName(m.name);
    let sh = byKey.get(key);
    if (!sh) { sh = { rep: key, userId: m.userId, rows: [], quantity: 0, total: 0, orders: 0 }; sheets.push(sh); byKey.set(key, sh); }
    sh.userId ??= m.userId;
    const have = new Set(sh.rows.map(r => r.id));
    for (const { id } of rows) {
      const r = known.get(id);
      if (!r || have.has(id)) continue;
      sh.rows.push({ ...r, rep: key });
      have.add(id); moved.add(id);
    }
  }
  // الصف الذي وجد صاحبه يخرج من «بلا مندوب».
  for (const sh of sheets) if (sh.rep === NO_REP) sh.rows = sh.rows.filter(r => !moved.has(r.id));
  for (const sh of sheets) {
    sh.rows.sort((a, b) => String(a.date).localeCompare(String(b.date)) || a.id - b.id);
    sh.quantity = sh.rows.reduce((a, r) => a + r.quantity, 0);
    sh.total = sh.rows.reduce((a, r) => a + r.total, 0);
    sh.orders = new Set(sh.rows.map(r => r.invoice || `${r.date}|${r.pharmacy}`)).size;
  }
  const out = sheets.filter(sh => sh.rows.length > 0 || sh.all);
  out.sort((a, b) => (a.rep === NO_REP) - (b.rep === NO_REP) || b.total - a.total);
  return out;
}

// ── طلبيات الترانزيت (lib/transitOrders.js) داخل ملف الكوديشن ─────────────────

/** ملفات المكتب المفعّلة للمُشاهِد — مصدر الترانزيت — وكل ملفاته المفعّلة لبحث منطقة الصيدلية. */
export async function transitSourceFiles(viewerId) {
  if (!viewerId) return { officeFileIds: [], lookupFileIds: [] };
  const { resolveActiveFileIds } = await import('./activeFiles.js');
  const { ids } = await resolveActiveFileIds(viewerId);
  return { officeFileIds: await officeFileIdsOf(ids), lookupFileIds: ids };
}

/**
 * نطاق كل مندوب علمي (ومنهم التيم ليدر) له حساب في المكتب: أسماء مناطقه مطبَّعة
 * (مناطقه + مناطق محافظاته) وايتماته (resolveSciRepItemIds — نفس نطاق تقريره).
 */
// مذكّرة لكل مكتب: تُبنى بمئات الاستعلامات (مناطق وايتمات كل مندوب) وكانت تُعاد مع كل
// فتح لملف اللكوديشن وكل تبديل شهر. تُبطَل مع أي كتابة HTTP (getDataVersion) أو بعد 10 دقائق.
const REP_SCOPES_TTL = 10 * 60 * 1000;
const repScopesMemo = new Map(); // officeId -> { at, ver, promise }
async function loadOfficeRepScopes(officeId) {
  const ver = getDataVersion();
  const hit = repScopesMemo.get(officeId);
  if (hit && hit.ver === ver && Date.now() - hit.at < REP_SCOPES_TTL) return hit.promise;
  const promise = buildOfficeRepScopes(officeId);
  repScopesMemo.set(officeId, { at: Date.now(), ver, promise });
  promise.catch(() => repScopesMemo.delete(officeId));
  return promise;
}
async function buildOfficeRepScopes(officeId) {
  const users = await prisma.user.findMany({
    // الدور شرط: موظف مكتب/مدير بقي له سجل مندوب قديم (أو أُنشئ له لإسناد مناطق) كان يُنسب له
    // ترانزيت محافظته كأنه مندوب («مصطفى سمير» — 2026-12-25).
    where:  { officeId, isActive: true, linkedRepId: { not: null }, role: { in: ACCOUNT_ROLES } },
    select: { id: true, displayName: true, username: true, linkedRepId: true, role: true, linkedRep: { select: { repKind: true, customerInfoLabels: true } } },
  });
  if (!users.length) return [];
  const repIds = [...new Set(users.map(u => u.linkedRepId))];
  const [noTransit, areaLinks, provRows, allAreas] = await Promise.all([
    loadNoTransitRepIds(),
    prisma.scientificRepArea.findMany({ where: { scientificRepId: { in: repIds } }, select: { scientificRepId: true, areaId: true } }),
    prisma.userProvinceAssignment.findMany({ where: { userId: { in: users.map(u => u.id) } }, select: { userId: true, provinceId: true } }),
    prisma.area.findMany({ select: { id: true, name: true, provinceId: true } }),
  ]);
  const areaName = new Map(allAreas.map(a => [a.id, a.name]));
  const areaProvince = new Map(allAreas.map(a => [a.id, a.provinceId]));
  // مناطق كل محافظة من allAreas المحمَّلة أصلاً — لا استعلام لكل مندوب.
  const areasOfProvince = new Map();
  for (const a of allAreas) {
    if (a.provinceId == null) continue;
    if (!areasOfProvince.has(a.provinceId)) areasOfProvince.set(a.provinceId, []);
    areasOfProvince.get(a.provinceId).push(a.id);
  }
  const { resolveSciRepItemIds } = await import('../modules/scientific-reps/scientific-reps.service.js');
  // المندوبون بالتوازي (كانوا واحداً بعد واحد) — الترتيب محفوظ بـ map.
  const built = await Promise.all(repIds.map(async (repId) => {
    const repUsers = users.filter(u => u.linkedRepId === repId);
    const userIds = new Set(repUsers.map(u => u.id));
    const provIds = [...new Set(provRows.filter(p => userIds.has(p.userId)).map(p => p.provinceId))];
    const directAreaIds = areaLinks.filter(l => l.scientificRepId === repId).map(l => l.areaId);
    const areaIds = [...directAreaIds, ...provIds.flatMap(pid => areasOfProvince.get(pid) || [])];
    const areaNorms = new Set(areaIds.map(id => areaName.get(id)).filter(Boolean).map(n => normalizeArabic(n)));
    const directAreaNorms = new Set(directAreaIds.map(id => areaName.get(id)).filter(Boolean).map(n => normalizeArabic(n)));
    if (!areaNorms.size) return null;
    const provinceIds = new Set([...provIds, ...areaIds.map(id => areaProvince.get(id)).filter(Boolean)]);
    const { itemIds } = await resolveSciRepItemIds(repId, repUsers.map(u => ({ id: u.id })));
    const rk = repUsers[0].linkedRep;
    return ({
      // marketer: مسوّق (فارمسي لاين) — يأخذ ترانزيت «فارمسي» بتسمياته؛ العلمي لا ترانزيت له.
      noTransit: noTransit.has(repId),
      marketer: rk?.repKind === PHARMACY_KIND, labels: parseCustomerInfoLabels(rk?.customerInfoLabels),
      name: repUsers[0].displayName || repUsers[0].username, areaNorms, directAreaNorms, provinceIds,
      leader: repUsers.some(u => u.role === 'team_leader'), wholeProvinceIds: new Set(provIds), itemIds: itemIds ? new Set(itemIds) : null });
  }));
  return built.filter(Boolean);
}

/**
 * من يُسجَّل باسمه طلب الترانزيت من بين كل مَن تشمل مناطقُه وايتماته الصيدلية:
 * مندوب المنطقة نفسها، ثم مندوب يغطيها بمحافظته، وإلا التيم ليدر — مناطق التيم
 * ليدر تشمل مناطق مندوبيه، فبلا هذا الترتيب يظهر الطلب باسمه بدل المندوب.
 */
export function pickTransitReps(matched, transit) {
  const tiers = [
    matched.filter(r => !r.leader && transit.areaNorm && r.directAreaNorms?.has(transit.areaNorm)),
    matched.filter(r => !r.leader),
    matched,
  ];
  return tiers.find(t => t.length) || [];
}

/**
 * لماذا بقي الترانزيت «بلا مندوب» — نص يُعرض للمراجِع في «الطلبيات المكررة».
 * @param {{name:string, fits:boolean, place:boolean, item:boolean}[]} reps نتيجة كل شرط لكل مندوب
 */
export function transitNoRepReason(reps, { kind, placeName }) {
  if (!placeName) return 'لم تُعرف منطقة الصيدلية ولا محافظتها';
  const who = kind === 'pharmacy' ? 'مسوق' : 'مندوب علمي';
  const type = kind === 'pharmacy' ? 'فارمسي' : 'علمي/تجاري';
  const here = reps.filter(r => r.fits && r.place);
  if (!here.length) return `الترانزيت مكتوب «${type}» في ملف المكتب، ولا يوجد ${who} تشمل مناطقه ${placeName}`;
  const names = [...new Set(here.map(r => r.name))];
  return `الايتم ليس ضمن ايتمات ${who} في ${placeName}: ${names.slice(0, 3).join('، ')}${names.length > 3 ? ` و${names.length - 3} غيرهم` : ''}`;
}

const HOW_LABEL = {
  note: 'من الملاحظة', survey: 'من السيرفي', sales: 'من سجل المبيعات',
  province: 'غير معروفة — احتُسبت للمحافظة', 'unknown-area': 'المكتوبة غير معروفة في السستم',
};
const PROVINCE_FROM_LABEL = { note: 'من الملاحظة', warehouse: 'من منطقة المذخر', row: 'من عمود المحافظة' };
const INVOICE_KEY_RE = /رقم\s*(ال)?(فاتور|طلب)|invoice/i;

/**
 * صفوف الترانزيت بشكل صفوف الكوديشن، كلٌّ مع أسماء المندوبين الذين تخصّهم:
 * منطقة الصيدلية ضمن مناطقه والايتم ضمن ايتماته. القيمة بعملة ملف الكوديشن.
 * @returns {Promise<Array<{reps:string[], row:object}>>}  reps فارغة = لم يُعرف لمن
 */
async function loadTransitConditionRows(fileId, { month, officeFileIds, lookupFileIds, provinceOf }) {
  const file = await prisma.uploadedFile.findUnique({
    where:  { id: fileId },
    select: { detectedCurrency: true, exchangeRate: true, user: { select: { officeId: true } } },
  });
  const officeId = file?.user?.officeId;
  if (!officeId) return [];
  const [allTransit, scopes, inYazen] = await Promise.all([
    loadTransitSales({
      // «علمي/تجاري» لا يُحسب للعلميين (قرار المستخدم 2026-12-27) فلا يدخل ملف اللكوديشن أصلاً.
      officeFileIds, lookupFileIds, where: buildMonthFilter(month), kind: 'pharmacy',
      select: {
        quantity: true, totalValue: true, saleDate: true, itemId: true,
        item: { select: { name: true, scientificCompanyId: true, scientificCompany: { select: { name: true } }, company: { select: { name: true } } } },
        customer: { select: { name: true } },
        uploadedFile: { select: { detectedCurrency: true, exchangeRate: true } },
      },
    }),
    loadOfficeRepScopes(officeId),
    loadTransitInYazen(lookupFileIds),
  ]);
  // المحسوب أصلاً في مبيع اليزن لا يدخل الملف مرة ثانية.
  const sales = allTransit.filter(s => !inYazen.has(s.id));
  if (!sales.length) return [];

  const { saleValueUSD } = await import('../modules/sales/sales.repository.js');
  const target = file.detectedCurrency || 'IQD';
  const inTarget = (s) => {
    if ((s.uploadedFile?.detectedCurrency || 'IQD') === target) return Number(s.totalValue) || 0;
    const usd = saleValueUSD(s);
    return target === 'IQD' ? usd * (file.exchangeRate || 1470) : usd;
  };

  // مكتب أُوقف فيه ترانزيت مسوقي المحافظات (النسق): الصف يخرج من ملف اللكوديشن كلياً.
  const noProvinceTransit = scopes.some(r => r.noTransit);
  let dropped = 0;
  const out = sales.map(s => {
    const t = s.transit;
    const raw = parseRaw(s.rawData);
    const invoiceKey = Object.keys(raw).find(k => INVOICE_KEY_RE.test(k));
    const qty = Number(s.quantity) || 0;
    const total = inTarget(s);
    const inPlace = (r) => (t.areaNorm
      ? r.areaNorms.has(t.areaNorm)
      : !!t.provinceId && (t.provinceStrict ? r.wholeProvinceIds : r.provinceIds).has(t.provinceId));
    // للمسوقين وحدهم، بتسمياتهم إن حُدّدت.
    const fitsKind = (r) => r.marketer && (!r.labels.length || r.labels.includes(normalizeCustomerInfoLabel(t.customerInfo)));
    const matched = (t.areaNorm || t.provinceId)
      ? scopes.filter(r => fitsKind(r) && inPlace(r) && (!r.itemIds || r.itemIds.has(s.itemId)))
      : [];
    if (noProvinceTransit && dropsProvinceTransit(matched, { provinceName: t.provinceName || (t.areaName ? provinceOf({ areaName: t.areaName }) : '') })) {
      dropped++;
      return null;
    }
    const reps = pickTransitReps(matched.filter(r => !r.noTransit), t).map(r => repCoreName(r.name));
    const noRepReason = reps.length ? '' : transitNoRepReason(
      scopes.map(r => ({ name: repCoreName(r.name), fits: fitsKind(r), place: inPlace(r) })),
      { kind: t.kind, placeName: t.areaName || t.provinceName || '' });
    return {
      reps: [...new Set(reps)],
      row: {
        ...(noRepReason ? { noRepReason } : {}),
        id:        s.id,
        date:      s.saleDate && new Date(s.saleDate) >= UNDATED_CUTOFF ? new Date(s.saleDate).toISOString().slice(0, 10) : '',
        invoice:   invoiceKey ? String(raw[invoiceKey] ?? '').trim() : '',
        pharmacy:  t.pharmacy,
        area:      t.areaName || (t.provinceName ? `${t.provinceName} (المحافظة)` : ''),
        province:  t.provinceName || (t.areaName ? provinceOf({ areaName: t.areaName }) : ''),
        warehouse: s.customer?.name ?? '',
        item:      s.item?.name ?? '',
        company:   s.item?.scientificCompany?.name || s.item?.company?.name || '',
        quantity:  qty,
        bonus:     0,
        unitPrice: qty ? Math.round((total / qty) * 100) / 100 : 0,
        total,
        source:    'ترانزيت',
        transit:   true,
        note:      [t.note,
          HOW_LABEL[t.how] && `المنطقة ${HOW_LABEL[t.how]}`,
          t.provinceName && `المحافظة ${t.provinceName} ${PROVINCE_FROM_LABEL[t.provinceFrom] || ''}`.trim(),
        ].filter(Boolean).join(' — '),
        itemId:    s.itemId ?? null,
        sciCompanyId: s.item?.scientificCompanyId ?? null,
      },
    };
  }).filter(Boolean);
  if (dropped) console.log(`[condition] ترانزيت مسوقي المحافظات غير محتسب: ${dropped} صف من ${sales.length}`);
  return out;
}

/** أدوار تُقيَّد رؤيتها بفريقها: لا ترى مبيعات مندوبي مدير آخر في الملف نفسه. */
const ROSTER_SCOPED_ROLES = new Set(['company_manager', 'team_leader', 'office_manager', 'office_employee', 'office_hr']);

/**
 * يُبقي شيتات مندوبي فريق المستخدم فقط. الملف قد يحمل مبيعات مندوبين تابعين
 * لمدير آخر في المكتب نفسه (طلبيات بوت/كوديشن مشتركة)، ولا يجوز أن تظهر عند
 * غيره. مطابقة الاسم كما في الباقي: تام/نواة، أو تشابه ≥0.7 بمرشّح واحد واضح.
 * «بلا مندوب» تُخفى عن هذه الأدوار أيضاً — لا تُنسب لفريقهم بدليل.
 *
 * مدير الشركة: فريقه يشمل أيضاً مندوبي مقعده في فرق المحافظات ولو بلا رابط تبعية مباشر
 * (كما يعرضهم تبويب «مندوبين المحافظات»). ثم يُقيَّد بايتماته (restrictSheetsToItems) —
 * مندوب فريقه قد يبيع ايتمات مدير آخر، ومبيع الشركة = ايتماتها لا مندوبوها. مدير المسوقين
 * مستثنى (seat=null): ليس مالك ايتمات، وشيتات مسوقيه كاملة بأزرار الكرخ/الرصافة.
 */
export async function scopeSheetsToRoster(sheets, user) {
  if (!user || !ROSTER_SCOPED_ROLES.has(user.role)) return sheets;
  const roster = await getManagerRoster(user, { includeTeamLead: true });
  const seat = user.role === 'company_manager' ? await loadManagerSeat(user.id) : null;
  const seatReps = seat ? await loadProvinceSeatReps(seat) : [];
  const index = buildRepIndex([...roster.reps.map(r => ({ id: r.userId, name: r.name })), ...seatReps]);
  const rosterIds = new Set([...roster.reps.map(r => r.userId), ...seatReps.map(r => r.id)]);
  // المسوق لا ينتمي لشركة (يعمل للمكتب كله): حسابات المكتب تراه وإن لم تُسنَد له شركاتها.
  if (isOfficeWideRosterRole(user.role)) {
    const ids = [...new Set(sheets.map(sh => sh.userId).filter(id => id != null && !rosterIds.has(id)))];
    if (ids.length) {
      const marketers = await prisma.user.findMany({ where: { id: { in: ids }, linkedRep: { repKind: PHARMACY_KIND } }, select: { id: true } });
      for (const m of marketers) rosterIds.add(m.id);
    }
  }
  const inRoster = sheets.filter(sh => {
    if (sh.rep === NO_REP) return false;
    // الشيت محسوم لحساب (loadConditionSheets) ← بالمعرّف، لا بالاسم.
    if (sh.userId != null) return rosterIds.has(sh.userId);
    const m = matchRepName(sh.rep, index);
    if (m.status === 'exact') return true;
    const top = m.suggestions[0], second = m.suggestions[1];
    return m.status === 'ask' && !!top && top.score >= 0.7 && (!second || top.score - second.score >= 0.15);
  });
  if (!seat) return inRoster;
  return restrictSheetsToItems(inRoster, await loadViewerItemIds(user), seat.companyName);
}

/**
 * يُبقي في كل شيت صفوف ايتمات المدير فقط ويُسقط الشيت الذي فرغ. كل ما بقي مبيع شركته،
 * فيأخذ الشيت اسمها حتى لو كانت الشركة الرئيسية للمندوب غيرها — وإلا ظهرت أزرار شركات
 * غريبة وتحوّل الملخص لعرض الشركات بلا أسماء مندوبين. مدير بلا أي ايتم: تبقى الشيتات كما هي.
 */
export function restrictSheetsToItems(sheets, itemIds, team) {
  if (!itemIds?.size) return sheets;
  return sheets.map(s => {
    const rows = s.rows.filter(r => itemIds.has(r.itemId));
    return {
      ...s, rows, team,
      quantity: rows.reduce((a, r) => a + r.quantity, 0),
      total: rows.reduce((a, r) => a + r.total, 0),
      orders: new Set(rows.map(r => r.invoice || `${r.date}|${r.pharmacy}`)).size,
    };
  }).filter(s => s.rows.length > 0);
}

/**
 * ايتمات المستخدم: مدير الشركة ← ايتماته المملوكة بقاعدة التحليل الشامل (ايتم لمديرين
 * يُحسب لواحد)؛ غيره، أو مدير لا يملك شيئاً ← ايتماته المُسنَدة له.
 */
async function loadViewerItemIds(user) {
  if (user.role === 'company_manager') {
    const me = await prisma.user.findUnique({ where: { id: user.id }, select: { officeId: true } });
    const owners = await loadItemOwnerManagers(me?.officeId ?? null);
    const owned = new Set([...owners].filter(([, o]) => o.managerId === user.id).map(([id]) => id));
    if (owned.size) return owned;
  }
  const items = await prisma.userItemAssignment.findMany({ where: { userId: user.id }, select: { itemId: true } });
  return new Set(items.map(i => i.itemId));
}

/**
 * زرّا «بغداد / المحافظات»: يُبقي صفوف النطاق فقط ويُعيد حساب مجاميع كل شيت،
 * ويُسقط الشيت الذي فرغ. صف بلا محافظة معروفة يُعدّ من «المحافظات» (لا يضيع).
 * نفس المنطق في ConditionFileModal.tsx (scopeSheet).
 * @param {'baghdad'|'provinces'|null} scope
 */
export function filterSheetsByProvince(sheets, scope) {
  if (scope !== 'baghdad' && scope !== 'provinces') return sheets;
  const keep = (r) => (r.province === 'بغداد') === (scope === 'baghdad');
  return sheets.map(s => {
    const rows = s.rows.filter(keep);
    return {
      ...s, rows,
      quantity: rows.reduce((a, r) => a + r.quantity, 0),
      total: rows.reduce((a, r) => a + r.total, 0),
      orders: new Set(rows.map(r => r.invoice || `${r.date}|${r.pharmacy}`)).size,
    };
  }).filter(s => s.rows.length > 0 || s.all);
}

/**
 * فريق كل شيت (طلب 2026-11-02): اسم الشركة أمام اسم المندوب، أو «مسوقين الكرخ/الرصافة»
 * للمسوق (فارمسي لاين) — نفس مصدر قائمة المندوبين في التقارير: الشركة الرئيسية لحسابه
 * (وإلا شركة تعيينه في فرق المحافظات)، وقسم المسوق بـrepSideOf. ويُعلَّم كل صف بفريق
 * ايتمه (مالك الايتم بقاعدة التحليل الشامل — «الشركة» = التيم) لفلترة شيت «كل مبيعات
 * الشركة» بنفس معنى الشركة. يعدّل sheets/rows في مكانها.
 * @returns {Promise<Record<string,string>>} نوع كل مندوب بالاسم (repKindOf) — لنافذة «الطلبيات المكررة».
 */
export async function attachConditionTeams(sheets, officeId) {
  if (officeId == null || !sheets.length) return {};
  const [users, provRows, owners, provinceMarketers] = await Promise.all([
    prisma.user.findMany({
      where: { officeId, isActive: true, role: { in: ['scientific_rep', 'team_leader', 'commercial_rep'] } },
      select: {
        id: true, displayName: true, username: true, role: true,
        managersOfUser: { select: { managerId: true, manager: { select: { displayName: true, username: true, linkedRep: { select: { repKind: true } } } } } },
        companyAssignments: { select: { isPrimary: true, company: { select: { name: true } } } },
        subProvinceAssignments: { select: { subProvince: { select: { name: true } } } },
        linkedRep: { select: { repKind: true, areas: { select: { area: { select: { subProvince: { select: { name: true } } } } } } } },
      },
    }),
    prisma.provinceRepAssignment.findMany({
      where: { isActive: true, team: { isActive: true } },
      select: { repUserId: true, company: { select: { name: true } } },
    }),
    loadItemOwnerManagers(officeId),
    prisma.user.findMany({ where: { AND: [PROVINCE_MARKETER_WHERE, { officeId }] }, select: { id: true, ...PROVINCE_MARKETER_PROVINCES_SELECT } }),
  ]);
  const provinceNames = new Map((await prisma.province.findMany({ select: { id: true, name: true } })).map(p => [p.id, p.name]));
  const pmProvinces = new Map(provinceMarketers.map(p => [p.id, marketerProvinceIdsOf(p).map(id => provinceNames.get(id)).filter(Boolean)]));
  const provCompany = new Map();
  for (const r of provRows) if (!provCompany.has(r.repUserId)) provCompany.set(r.repUserId, r.company?.name);
  const teamOf = marketerAwareTeams(users.map(u => ({
    id: u.id, name: u.displayName || u.username, role: u.role,
    managerIds: u.managersOfUser.map(m => m.managerId),
    // قائد المسوقين قد يكون بدور غير team_leader (فلا يُحمَّل أعلاه): قسمه من اسمه («… / ليدر الرصافة»).
    managerSides: u.managersOfUser.map(m => leaderSide({ name: m.manager?.displayName || m.manager?.username || '' })).filter(Boolean),
    marketer: u.linkedRep?.repKind === PHARMACY_KIND,
    provinceMarketer: provinceMarketers.some(p => p.id === u.id),
    side: repSideOf(u.subProvinceAssignments.map(a => a.subProvince?.name), (u.linkedRep?.areas || []).map(a => a.area?.subProvince?.name)),
    company: (u.companyAssignments.find(a => a.isPrimary) ?? u.companyAssignments[0])?.company?.name || provCompany.get(u.id) || null,
  })));
  const index = buildRepIndex(users.map(u => ({ id: u.id, name: u.displayName || u.username })));
  const kindById = new Map(users.map(u => [u.id, repKindOf(u.role, u.linkedRep?.repKind)]));
  const repKinds = repKindsByName(users.map(u => ({ name: repCoreName(u.displayName || u.username), kind: kindById.get(u.id) })));
  for (const sh of sheets) {
    if (sh.rep === NO_REP) { sh.team = null; continue; }
    let uid = sh.userId ?? null;
    if (uid == null) {
      const m = matchRepName(sh.rep, index);
      const top = m.suggestions?.[0], second = m.suggestions?.[1];
      uid = m.status === 'exact' ? m.rep.id
        : (m.status === 'ask' && top && top.score >= 0.7 && (!second || top.score - second.score >= 0.15)) ? top.id : null;
    }
    sh.team = uid != null ? (teamOf.get(uid) ?? null) : null;
    if (kindById.has(uid)) repKinds[sh.rep] = kindById.get(uid);
    for (const r of sh.rows) r.team = r.itemId != null ? (owners.get(r.itemId)?.companyName ?? null) : null;
    // محافظة الشيت (تُعرض أمام الاسم) من الحساب: مسوق بغداد ← بغداد، مسوق المحافظة ← محافظاته؛
    // وإلا الأكثر بين صفوفه (صفوف الترانزيت تحمل منطقة المذخر فلا تصلح للمسوق).
    if (sh.team === 'مسوقين المحافظات' && pmProvinces.get(uid)?.length) { sh.province = pmProvinces.get(uid).join('، '); continue; }
    if (isMarketerTeam(sh.team) && sh.team !== 'مسوقين المحافظات') { sh.province = 'بغداد'; continue; }
    const cnt = new Map();
    for (const r of sh.rows) if (r.province) cnt.set(r.province, (cnt.get(r.province) || 0) + 1);
    sh.province = [...cnt].sort((x, y) => y[1] - x[1])[0]?.[0] ?? null;
  }
  return repKinds;
}

/** نوع المندوب كما يُعرض: علمي / تجاري / مسوق / تيم ليدر (علمي أو مسوقين). */
export function repKindOf(role, repKind) {
  if (repKind === PHARMACY_KIND) return role === 'team_leader' ? 'marketer_leader' : 'marketer';
  return role === 'team_leader' ? 'leader' : role === 'commercial_rep' ? 'commercial' : 'sci';
}
/** اسم ← نوع. اسمان متطابقان بنوعين مختلفين ⇒ لا نوع (لا تخمين). */
export function repKindsByName(list) {
  const out = {};
  const clash = new Set();
  for (const { name, kind } of list) {
    if (!name) continue;
    if (out[name] && out[name] !== kind) clash.add(name);
    out[name] = kind;
  }
  for (const n of clash) delete out[n];
  return out;
}

/**
 * دالة نقية: فريق كل حساب في ملف اللكوديشن. العلمي ← شركته. المسوق (طلب 2026-12-06: تقسيم
 * مسوقي بغداد كما في «تحليل المبيعات» — «نور الدين / ليدر الرصافة» ومسوقوه):
 *   مسوق محافظة ← «مسوقين المحافظات»؛ تيم ليدر ← قسمه (من اسمه ثم مناطقه)؛ مسوق تحت
 *   تيم ليدر مسوقين ← قسم قائده؛ وإلا قسمه هو؛ وإلا «مسوقين بغداد».
 * كان القسم من مناطق المسوق وحده، فمن لا مناطق مقسّمة له وقع في «مسوقين» عامة مع مسوقي المحافظات.
 * @param {{id:number,name:string,role:string,managerIds:number[],marketer:boolean,provinceMarketer?:boolean,side?:string|null,company?:string|null}[]} users
 * @returns {Map<number, string|null>}
 */
const baghdadSide = (name) => (/كرخ/.test(name || '') ? 'الكرخ' : /رصاف/.test(name || '') ? 'الرصافة' : null);
export function marketerAwareTeams(users) {
  const byId = new Map(users.map(u => [u.id, u]));
  const sideOfLeader = (u) => leaderSide(u);
  const out = new Map();
  for (const u of users) {
    if (!u.marketer) { out.set(u.id, u.company ?? null); continue; }
    // قائده (أو هو) من الكرخ/الرصافة ← مسوق بغداد ولو صنّفه PROVINCE_MARKETER_WHERE مسوق محافظة
    // (2026-12-06: مسوقو «نور الدين / ليدر الرصافة» ظهروا تحت «مسوقين المحافظات»).
    const leaders = u.managerIds.map(id => byId.get(id)).filter(l => l && l.marketer && l.role === 'team_leader');
    let side = (u.role === 'team_leader' ? baghdadSide(u.name) : null)
      ?? leaders.map(l => baghdadSide(l.name)).find(Boolean)
      ?? (u.managerSides ?? []).map(baghdadSide).find(Boolean) ?? null;
    if (!side && u.provinceMarketer) { out.set(u.id, 'مسوقين المحافظات'); continue; }
    if (!side && u.role === 'team_leader') side = sideOfLeader(u);
    side ??= leaders.map(sideOfLeader).find(Boolean) ?? u.side ?? null;
    out.set(u.id, side ? `مسوقين ${side}` : 'مسوقين بغداد');
  }
  return out;
}

const isMarketerTeam = (team) => String(team || '').startsWith('مسوقين');

/**
 * زرّ شركة في أعلى ملف اللكوديشن. «الشركة» = التيم (ايتماتها المملوكة، row.team):
 * كل مندوب علمي له صفوف من ايتماتها يظهر **بتلك الصفوف فقط** — تيم ليدر المحافظات
 * («امير جميل») يبيع لعدة شركات، فشيته الكامل تحت humanis كان يعرض مبيع deva/osel.
 * صف ايتمه بلا مالك يُحسب لشركة مندوبه. المسوقون (ومنهم ليدر الكرخ/الرصافة) لا
 * يُدمجون مع العلميين أبداً — يظهرون تحت زر «مسوقين …» وحده بشيتاتهم كاملة.
 * نفس المنطق في ConditionFileModal.tsx (applyTeam / rowTeam).
 */
export function filterConditionByTeam(sheets, companySheet, team) {
  if (!team) return { sheets, companySheet };
  const withTotals = (s, rows) => ({
    ...s, rows,
    quantity: rows.reduce((a, r) => a + r.quantity, 0),
    total: rows.reduce((a, r) => a + r.total, 0),
    orders: new Set(rows.map(r => r.invoice || `${r.date}|${r.pharmacy}`)).size,
  });
  if (isMarketerTeam(team)) {
    const kept = sheets.filter(s => s.team === team);
    if (!companySheet) return { sheets: kept, companySheet };
    const rows = [...new Map(kept.flatMap(s => s.rows).map(r => [r.id, r])).values()]
      .sort((a, b) => String(a.date).localeCompare(String(b.date)) || a.id - b.id);
    return { sheets: kept, companySheet: withTotals(companySheet, rows) };
  }
  const repTeam = new Map(sheets.map(s => [s.rep, s.team]));
  const inTeam = (r, sheetTeam) => !isMarketerTeam(sheetTeam) && (r.team != null ? r.team === team : sheetTeam === team);
  const kept = sheets
    .map(s => withTotals(s, s.rows.filter(r => inTeam(r, s.team))))
    .filter(s => s.rows.length > 0);
  return {
    sheets: kept,
    companySheet: companySheet ? withTotals(companySheet, companySheet.rows.filter(r => inTeam(r, repTeam.get(r.rep)))) : companySheet,
  };
}

export const COMPANY_SHEET = 'كل مبيعات الشركة';

/**
 * شيت «كل مبيعات الشركة» (طلب صاحب المشروع 2026-10-19): كل صفوف الملف التي تخصّ
 * شركة المستخدم **مهما كان المندوب** — ومنها «بلا مندوب» التي تُخفيها شيتات
 * المندوبين عن مدير الشركة (طلبية حُفظت بلا مندوب علمي لا تضيع عنه).
 *
 * «الشركة» = **التيم**: الايتمات المُسنَدة لمدير الشركة في «الايتمات» بالسوبر أدمن
 * (UserItemAssignment) — لا كل ايتمات الشركة العلمية (تعريف صاحب المشروع الصريح:
 * ايتم deva غير مُسنَد لمدير deva ليس من «شركة deva»). مدير الشركة: ايتماته المملوكة
 * بقاعدة التحليل الشامل (ايتم لمديرين يُحسب لواحد). غيره: ايتماته المُسنَدة له.
 * الأدوار غير المقيّدة بفريق ترى كل الصفوف. بلا أي إسناد: صفوف شيتاته الظاهرة فقط.
 *
 * @param {object[]} allSheets   ناتج loadConditionSheets قبل التقييد
 * @param {object[]} scoped      بعد scopeSheetsToRoster
 */
export async function buildCompanySheet(allSheets, scoped, user) {
  let rows;
  if (!user || !ROSTER_SCOPED_ROLES.has(user.role) || ['office_manager', 'office_employee', 'office_hr'].includes(user.role)) {
    rows = allSheets.flatMap(s => s.rows);
  } else {
    const itemIds = await loadViewerItemIds(user);
    rows = itemIds.size
      ? allSheets.flatMap(s => s.rows).filter(r => itemIds.has(r.itemId))
      : scoped.flatMap(s => s.rows);
  }
  // صف ترانزيت يتكرّر في شيت كل مندوب يشترك في منطقته — يُعدّ هنا مرة واحدة.
  rows = [...new Map(rows.map(r => [r.id, r])).values()]
    .sort((a, b) => String(a.date).localeCompare(String(b.date)) || a.id - b.id);
  return {
    rep: COMPANY_SHEET, all: true, rows,
    quantity: rows.reduce((a, r) => a + r.quantity, 0),
    total: rows.reduce((a, r) => a + r.total, 0),
    orders: new Set(rows.map(r => r.invoice || `${r.date}|${r.pharmacy}`)).size,
  };
}

const COLUMNS = [
  ['date', 'التاريخ'], ['invoice', 'رقم الفاتورة'], ['pharmacy', 'الصيدلية'], ['area', 'المنطقة'], ['province', 'المحافظة'],
  ['warehouse', 'المذخر'], ['item', 'الايتم'], ['company', 'الشركة'], ['quantity', 'الكمية'],
  ['bonus', 'البونص'], ['unitPrice', 'السعر'], ['total', 'القيمة'], ['source', 'المصدر'],
];

/** اسم شيت صالح وفريد: ≤31 حرفاً وبلا []:*?/\ */
function sheetName(name, used) {
  const base = String(name).replace(/[[\]:*?/\\]/g, ' ').trim().slice(0, 28) || 'مندوب';
  let n = base, i = 2;
  while (used.has(n)) n = `${base.slice(0, 26)} ${i++}`;
  used.add(n);
  return n;
}

/** إكسل: شيت ملخّص + شيت لكل مندوب بمبيعاته. */
export function buildConditionWorkbook(sheets, { title = 'ملف اللكوديشن', companySheet = null } = {}) {
  const wb = XLSX.utils.book_new();
  wb.Workbook = { Views: [{ RTL: true }] };
  const used = new Set();

  const summary = [
    [title],
    [],
    ['المندوب', 'الشركة', 'عدد الطلبيات', 'عدد الصفوف', 'الكمية', 'القيمة'],
    ...sheets.map(s => [s.rep, s.team || '', s.orders, s.rows.length, s.quantity, s.total]),
    ['المجموع', '',
      sheets.reduce((a, s) => a + s.orders, 0), sheets.reduce((a, s) => a + s.rows.length, 0),
      sheets.reduce((a, s) => a + s.quantity, 0), sheets.reduce((a, s) => a + s.total, 0)],
  ];
  const ws0 = XLSX.utils.aoa_to_sheet(summary);
  ws0['!cols'] = [{ wch: 28 }, { wch: 16 }, { wch: 14 }, { wch: 12 }, { wch: 12 }, { wch: 16 }];
  ws0['!views'] = [{ RTL: true }];
  XLSX.utils.book_append_sheet(wb, ws0, sheetName('الملخص', used));

  for (const s of (companySheet ? [companySheet, ...sheets] : sheets)) {
    // شيت الشركة يحمل عمود المندوب (صفوفه من كل المندوبين).
    const cols = s.all ? [...COLUMNS.slice(0, 7), ['rep', 'المندوب'], ...COLUMNS.slice(7)] : COLUMNS;
    const aoa = [
      cols.map(c => c[1]),
      ...s.rows.map(r => cols.map(([k]) => r[k] ?? '')),
      cols.map(([k]) => (k === 'date' ? 'المجموع' : k === 'quantity' ? s.quantity : k === 'total' ? s.total : '')),
    ];
    const ws = XLSX.utils.aoa_to_sheet(aoa);
    ws['!cols'] = cols.map(([k]) => ({ wch: ['pharmacy', 'item', 'warehouse', 'rep'].includes(k) ? 26 : 13 }));
    ws['!views'] = [{ RTL: true }];
    XLSX.utils.book_append_sheet(wb, ws, sheetName(s.rep, used));
  }
  return XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' });
}

// ════════════════════════════════════════════════════════════════════════════
// ترحيل: قبل هذه الميزة كانت طلبيات البوت وإكسل الكوديشن تُحفَظ داخل ملفات
// ميركاتو. تُنقَل صفوفها الظاهرة إلى ملف الكوديشن (نفس الحساب ونفس العملة) —
// والمخفية تُترك مكانها (رفعة موقوفة/فلتر: نقلها كان سيُظهرها أو يُضيّع سببها).
// idempotent: بعد أول مرة لا تبقى صفوف بهذه المصادر خارج ملف الكوديشن.
// إجمالي ميركاتو لا يتغيّر: الصفوف نفسها، بمصدر 'mercato' نفسه، في ملف شقيق.
// ════════════════════════════════════════════════════════════════════════════

const SOURCE_FILTERS = CONDITION_SOURCES.map(v => ({ rawData: { contains: `"source":"${v}"` } }));

/**
 * «الكوديشن» ← «اللكوديشن» (تصحيح صاحب المشروع، 2026-10-31) في أسماء ملفات
 * اللكوديشن المحفوظة: الاسم يُكتب مرة عند الإنشاء (cumulativeFileName) فلا يتصحّح
 * وحده. يستبدل الكلمة وحدها فيُبقي أي إعادة تسمية من المستخدم. idempotent.
 */
export async function renameConditionFiles() {
  const files = await prisma.uploadedFile.findMany({
    where: { mergeGroup: { endsWith: `|${CONDITION_VARIANT}` }, originalName: { contains: 'الكوديشن' } },
    select: { id: true, originalName: true },
  });
  for (const f of files) {
    await prisma.uploadedFile.update({ where: { id: f.id }, data: { originalName: f.originalName.split('الكوديشن').join('اللكوديشن') } });
  }
  return files.length;
}

export async function migrateRowsToConditionFiles() {
  const hits = await prisma.sale.findMany({
    where:    { isHidden: false, OR: SOURCE_FILTERS, uploadedFile: { sourceSystem: 'mercato' } },
    select:   { uploadedFileId: true },
    distinct: ['uploadedFileId'],
  });
  const fileIds = hits.map(h => h.uploadedFileId).filter(Boolean);
  if (!fileIds.length) return 0;
  const files = (await prisma.uploadedFile.findMany({ where: { id: { in: fileIds } } }))
    .filter(f => f.userId && !isConditionFile(f));

  let moved = 0;
  for (const file of files) {
    try { moved += await moveFileConditionRows(file); }
    catch (e) { console.error(`[conditionFile] ترحيل الملف #${file.id} فشل:`, e.message); }
  }
  return moved;
}

async function moveFileConditionRows(file) {
  const rows = (await prisma.sale.findMany({
    where:   { uploadedFileId: file.id, isHidden: false, OR: SOURCE_FILTERS },
    orderBy: { id: 'asc' },
    select:  { id: true, rawData: true, itemId: true, customerId: true, recordType: true, quantity: true, totalValue: true, saleDate: true, mergeBatchId: true },
  })).filter(r => CONDITION_SOURCES.includes(parseRaw(r.rawData).source));
  if (!rows.length) return 0;

  const { file: target } = await resolveCumulativeTarget({
    userId: file.userId, sourceSystem: 'mercato', detectedCurrency: file.detectedCurrency || 'IQD', variant: CONDITION_VARIANT,
  });
  const batch = await openMergeBatch({ fileId: target.id, originalName: `منقول من «${file.originalName}»`, fileType: 'sales' });

  const keys = fingerprintRows(rows);
  const existing = new Set((await prisma.sale.findMany({
    where: { uploadedFileId: target.id, dedupKey: { in: keys } }, select: { dedupKey: true },
  })).map(r => r.dedupKey));

  const dupIds = [];
  const moves = [];
  rows.forEach((r, i) => (existing.has(keys[i]) ? dupIds.push(r.id) : moves.push({ id: r.id, key: keys[i] })));
  for (let i = 0; i < moves.length; i += 200) {
    await prisma.$transaction(moves.slice(i, i + 200).map(m => prisma.sale.update({
      where: { id: m.id },
      data:  { uploadedFileId: target.id, dedupKey: m.key, mergeBatchId: batch.id },
    })));
  }
  if (dupIds.length) await prisma.sale.deleteMany({ where: { id: { in: dupIds } } });

  await closeMergeBatch(batch.id, {
    rowsAdded: moves.length, rowsSkipped: dupIds.length, monthsLabel: monthsLabelOf(rows.map(r => r.saleDate)),
  });
  await refreshCumulativeFile(target.id);

  // المصدر: رفعات «إدخال يدوي» التي فرغت تُحذف، والعدّ يُصحَّح، والملف الذي لم
  // يبقَ فيه شيء (ملف إكسل كوديشن مستقل قديم) يُحذف.
  const batchIds = [...new Set(rows.map(r => r.mergeBatchId).filter(Boolean))];
  for (const bid of batchIds) {
    const left = await prisma.sale.count({ where: { uploadedFileId: file.id, mergeBatchId: bid } });
    if (left === 0) await prisma.fileMergeBatch.deleteMany({ where: { id: bid, fileId: file.id } });
  }
  const remaining = await prisma.sale.count({ where: { uploadedFileId: file.id } });
  if (remaining === 0 && !file.isCumulative) {
    await prisma.uploadedFile.delete({ where: { id: file.id } }).catch(() => {});
  } else if (file.isCumulative) {
    await refreshCumulativeFile(file.id);
  } else {
    await prisma.uploadedFile.update({ where: { id: file.id }, data: { rowCount: remaining } });
  }
  console.log(`[conditionFile] #${file.id} → كوديشن #${target.id}: نُقل ${moves.length}، مكرر ${dupIds.length}`);
  return moves.length;
}

/**
 * مبيعات الكوديشن منسوبةً لمندوبي المحافظات (حساب مستخدم) — تُعرض كـ«مبيع شخصي».
 * الكوديشن مصدره ميركاتو فلا تدخل تغطية المحافظة (تستثني ميركاتو) ولا تُعدّ مرتين.
 * المندوب في الصف = المندوب العلمي المختار (rawData.scientificRep) وإلا مندوب
 * الصف؛ يُطابَق باسم حساب المندوب: تام/نواة، أو تشابه ≥0.7 بمرشّح واضح.
 * الملفات المقروءة: ملفات الكوديشن لحسابات المكاتب المعنيّة فقط.
 *
 * @param {{id:number,name:string}[]} reps  حسابات مندوبي المحافظات
 * @param {{month?:string, officeIds?:number[]}} opts
 * @returns {Promise<Map<number, Array<{itemId:number|null,itemName:string,quantity:number,valueUSD:number,pharmacy:string}>>>}
 */
export async function loadConditionSalesForReps(reps, { month = 'all', officeIds = [] } = {}) {
  const out = new Map();
  if (!reps.length) return out;
  const owners = officeIds.length
    ? (await prisma.user.findMany({ where: { officeId: { in: officeIds } }, select: { id: true } })).map(u => u.id)
    : [];
  if (!owners.length) return out;
  const files = await prisma.uploadedFile.findMany({
    where: { userId: { in: owners }, mergeGroup: { endsWith: `|${CONDITION_VARIANT}` } },
    select: { id: true },
  });
  if (!files.length) return out;

  const { saleValueUSD } = await import('../modules/sales/sales.repository.js');
  const sales = await prisma.sale.findMany({
    where: { uploadedFileId: { in: files.map(f => f.id) }, isHidden: false, recordType: 'sale', ...buildMonthFilter(month) },
    select: {
      itemId: true, quantity: true, totalValue: true, rawData: true,
      item: { select: { name: true } }, customer: { select: { name: true } },
      representative: { select: { name: true } },
      uploadedFile: { select: { detectedCurrency: true, exchangeRate: true } },
    },
  });

  const index = buildRepIndex(reps);
  const cache = new Map();
  const resolve = (name) => {
    if (cache.has(name)) return cache.get(name);
    const m = matchRepName(name, index);
    let id = null;
    if (m.status === 'exact') id = m.rep.id;
    else if (m.status === 'ask' && m.suggestions[0]?.score >= 0.7
      && (!m.suggestions[1] || m.suggestions[0].score - m.suggestions[1].score >= 0.15)) id = m.suggestions[0].id;
    cache.set(name, id);
    return id;
  };
  for (const s of sales) {
    const raw = parseRaw(s.rawData);
    const name = String(raw.scientificRep || s.representative?.name || '').trim();
    if (!name) continue;
    const repId = resolve(name);
    if (!repId) continue;
    if (!out.has(repId)) out.set(repId, []);
    out.get(repId).push({
      itemId: s.itemId ?? null,
      itemName: s.item?.name ?? `#${s.itemId}`,
      quantity: Number(s.quantity) || 0,
      valueUSD: saleValueUSD(s),
      pharmacy: String(raw.pharmacy || s.customer?.name || '').trim(),
    });
  }
  return out;
}
