import * as svc from './scientific-reps.service.js';
import { getMarketersWarehouseShare } from './marketers-warehouse.js';

import { monthToRange } from '../../lib/salesMonths.js';
import { loadMarketersManagerScope } from '../../lib/marketersManagerScope.js';
import { canResolveRepNames } from '../../lib/repNameResolver.js';
import prisma from '../../lib/prisma.js';
import { externalLinksForReps, loadExternalContext, sourceSummary } from '../../lib/externalRepNames.js';
import { autoIdentity } from '../../lib/externalNamePick.js';
import { canLinkRepIdentity } from '../company-members/company-members.controller.js';
import { resolveIdentityTarget, identitySuggestions, pickExternalIdentity, applyExternalIdentity } from '../../lib/externalRepIdentity.js';
import { repNameScore, repCoreName, normalizeRepName } from '../../lib/repNameMatch.js';
import { looseNameScore } from '../../lib/repNameAudit.js';
import { loadRepPeriods, periodJson, userSalesStart } from '../../lib/repPeriods.js';
import { getShowGeneralRepSales, setShowGeneralRepSales } from '../../lib/generalRepFilter.js';

// ── شريحة الشهر ──────────────────────────────────────────────────────────────
// الواجهة ترسل `month` (2026-09 | none | all)، ونترجمه هنا إلى نفس مدى
// startDate/endDate الذي يفهمه التقرير أصلاً — فلا يتغيّر توقيع الخدمة ولا
// منطق الاستعلام. تمرير مدى صريح مع month يفوز فيه month: الواجهة ترسل أحدهما.
function applyMonth(query, month) {
  const range = monthToRange(month);
  if (!range) return query;
  return { ...query, startDate: range.startDate, endDate: range.endDate };
}

/** شهر التارگت: شريحة الشهر (2026-09) ← وإلا بداية المدى ← وإلا الشهر الحالي. */
function targetPeriodOf(q) {
  const m = /^(\d{4})-(\d{1,2})(?:@\d+)?$/.exec(String(q.month || ''));
  if (m) return { year: +m[1], month: +m[2] };
  const d = q.startDate ? new Date(q.startDate) : new Date();
  const ok = !Number.isNaN(d.getTime()) ? d : new Date();
  return { year: ok.getFullYear(), month: ok.getMonth() + 1 };
}

/** Parse fileIds from query string: '1,2,3' → [1,2,3], '5' → [5], null → null */
const parseFileIds = (raw) => {
  if (!raw) return null;
  const ids = String(raw).split(',').map(Number).filter(n => n > 0);
  return ids.length > 0 ? ids : null;
};

export async function createRep(req, res, next) {
  try {
    const rep = await svc.create({ ...req.body }, req.user);
    res.status(201).json({ success: true, data: rep });
  } catch (err) { next(err); }
}

// Re-derive every sci-rep's commercial reps from the active file(s) — body { fileIds: [..] }
export async function syncCommercialsByFile(req, res, next) {
  try {
    const fileIds = Array.isArray(req.body?.fileIds)
      ? req.body.fileIds.map(Number).filter(n => n > 0)
      : [];
    const result = await svc.syncCommercialsByActiveFiles(fileIds);
    res.json({ success: true, ...result });
  } catch (err) { next(err); }
}

export async function listReps(req, res, next) {
  try {
    // ?standalone=1 is sent by ScientificRepsPage (تحليل ملفات المندوبين).
    // In standalone mode, return ONLY manually-created records scoped to this
    // user (userId = user.id) — never mix in SA-managed system users.
    // ?excludeStandalone=1 is sent by TargetsPage: return only system users
    // (created by master/SA, linked to this manager's companies) without
    // appending the manually-created standalone reps.
    const standalone        = req.query.standalone        === '1';
    const excludeStandalone = req.query.excludeStandalone === '1';
    const reps = await svc.list({}, req.user ?? null, { standalone, excludeStandalone });
    res.json({ success: true, data: reps, total: reps.length });
  } catch (err) { next(err); }
}

export async function getRep(req, res, next) {
  try {
    const rep = await svc.getById(+req.params.id);
    res.json({ success: true, data: rep });
  } catch (err) { next(err); }
}

// GET /api/scientific-reps/my-areas
// Returns the areas assigned to the currently logged-in scientific rep
export async function getMyAreas(req, res, next) {
  try {
    const areas = await svc.getMyAreas(req.user?.id ?? null);
    res.json({ success: true, data: areas });
  } catch (err) { next(err); }
}

// GET /api/scientific-reps/my-marketers-scope — نطاق «مدير المسوقين» في التقارير؛ null لغيره.
export async function getMyMarketersScope(req, res, next) {
  try {
    res.json({ success: true, data: await loadMarketersManagerScope(req.user?.id ?? null) });
  } catch (err) { next(err); }
}

export async function getMyCommercialReps(req, res, next) {
  try {
    const reps = await svc.getMyCommercialReps(req.user?.id ?? null);
    res.json({ success: true, data: reps });
  } catch (err) { next(err); }
}

// GET /api/scientific-reps/my-shared-items
// Returns items found in files shared with the currently logged-in scientific rep
export async function getMySharedItems(req, res, next) {
  try {
    const items = await svc.getMySharedItems(req.user?.id ?? null);
    res.json({ success: true, data: items });
  } catch (err) { next(err); }
}

export async function updateRep(req, res, next) {
  try {
    const rep = await svc.update(+req.params.id, req.body);
    res.json({ success: true, data: rep });
  } catch (err) { next(err); }
}

// GET /group-report?repIds=1,2,3&label=بغداد&fileIds=…&month=… — تقرير مجموعة مندوبين (المسوقون:
// بغداد/الكرخ/الرصافة) بنفس شكل /:id/report، صفوفهم معاً بلا تكرار.
export async function getGroupReport(req, res, next) {
  try {
    const repIds = String(req.query.repIds || '').split(',').map(Number).filter(n => n > 0);
    const query = {
      fileIds:    parseFileIds(req.query.fileIds),
      startDate:  req.query.startDate,
      endDate:    req.query.endDate,
      recordType: req.query.recordType || null,
      excludePharmacy: req.query.excludePharmacy === '1',
      excludeCommercial: req.query.excludeCommercial === '1',
      sourceLines: ['office', 'mercato', 'condition'].includes(req.query.sourceLines) ? req.query.sourceLines : undefined,
    };
    const report = await svc.getGroupReport(repIds, String(req.query.label || ''), applyMonth(query, req.query.month), req.user?.id ?? null);
    res.json({ success: true, data: report });
  } catch (err) { next(err); }
}

// GET /marketers-warehouse?company=…&fileIds=…&month=… — صافي مبيع المسوقين من المذاخر (ميركاتو/لكوديشن)
// لايتمات مدير الشركة فقط. للمقارنة في جدول «علمي / تجاري / فارمسي» فقط.
export async function getMarketersWarehouse(req, res, next) {
  try {
    if (['scientific_rep', 'commercial_rep', 'user'].includes(req.user?.role)) {
      return res.status(403).json({ success: false, error: 'غير مسموح' });
    }
    const query = applyMonth({ fileIds: parseFileIds(req.query.fileIds), startDate: req.query.startDate, endDate: req.query.endDate }, req.query.month);
    const data = await getMarketersWarehouseShare(String(req.query.company || ''), query, req.user?.id ?? null);
    res.json({ success: true, data });
  } catch (err) { next(err); }
}

// PATCH /:id/pharmacy — { repKind?: 'scientific'|'pharmacy', customerInfoLabels?: string[] }
export async function setPharmacySettings(req, res, next) {
  try {
    // المندوب لا يغيّر نوعه أو تسمياته بنفسه.
    if (['scientific_rep', 'commercial_rep', 'user'].includes(req.user?.role)) {
      return res.status(403).json({ success: false, error: 'غير مسموح' });
    }
    // «مبيع المكتب» (officeSource) يُضبط من السوبر أدمن وحده — PUT /api/sa/users/marketers/office-source.
    const { officeSource: _ignored, ...body } = req.body || {};
    const rep = await svc.setPharmacySettings(+req.params.id, body);
    res.json({ success: true, data: rep });
  } catch (err) { next(err); }
}

// GET /customer-info-values?fileIds=1,2 — قيم «معلومات الزبون» لاختيار تسميات الفارمسي
export async function listCustomerInfoValues(req, res, next) {
  try {
    const data = await svc.listCustomerInfoValues(parseFileIds(req.query.fileIds) || []);
    res.json({ success: true, data });
  } catch (err) { next(err); }
}

export async function deleteRep(req, res, next) {
  try {
    await svc.remove(+req.params.id);
    res.json({ success: true });
  } catch (err) {
    console.error('[deleteRep] error:', err.message, err.code);
    next(err);
  }
}

export async function assignAreas(req, res, next) {
  try {
    const names = (req.body.areaNames || []).map(String).filter(Boolean);
    const rep = await svc.assignAreasByName(+req.params.id, names, req.user?.id ?? null);
    res.json({ success: true, data: rep });
  } catch (err) { next(err); }
}

export async function assignItems(req, res, next) {
  try {
    const names = (req.body.itemNames || []).map(String).filter(Boolean);
    const rep = await svc.assignItemsByName(+req.params.id, names, req.user?.id ?? null);
    res.json({ success: true, data: rep });
  } catch (err) { next(err); }
}

export async function assignCompanies(req, res, next) {
  try {
    const ids = (req.body.companyIds || []).map(Number).filter(Boolean);
    const rep = await svc.assignCompanies(+req.params.id, ids);
    res.json({ success: true, data: rep });
  } catch (err) { next(err); }
}

export async function assignCommercialReps(req, res, next) {
  try {
    const ids = (req.body.commercialRepIds || []).map(Number).filter(Boolean);
    const rep = await svc.assignCommercialReps(+req.params.id, ids);
    res.json({ success: true, data: rep });
  } catch (err) { next(err); }
}

// ── Master on/off switch for the block feature ──────────────────────────────
export async function getBlockingEnabled(req, res, next) {
  try {
    const enabled = await svc.getBlockingEnabled(req.user.id);
    res.json({ success: true, data: { enabled } });
  } catch (err) { next(err); }
}

export async function setBlockingEnabled(req, res, next) {
  try {
    const result = await svc.setBlockingEnabled(req.user.id, !!req.body?.enabled);
    res.json({ success: true, data: result });
  } catch (err) { next(err); }
}

// ── Master on/off switch: exclude warehouse (مذخر) sales/returns ────────────
export async function getExcludeWarehouseSales(req, res, next) {
  try {
    const [cfg, primaryCompanies] = await Promise.all([
      svc.getExcludeWarehouseConfig(req.user.id),
      svc.listManagersPrimaryCompanies(req.user.id).catch(() => null),
    ]);
    res.json({ success: true, data: { ...cfg, primaryCompanies } });
  } catch (err) { next(err); }
}

export async function setExcludeWarehouseSales(req, res, next) {
  try {
    // companies اختياري: غيابه يُبقي النطاق المحفوظ كما هو (ضغط المفتاح وحده).
    const companies = Array.isArray(req.body?.companies) ? req.body.companies : undefined;
    const result = await svc.setExcludeWarehouseSales(req.user.id, !!req.body?.enabled, companies);
    res.json({ success: true, data: result });
  } catch (err) { next(err); }
}

// ── «المندوب العام»: إظهار مبيعه لمدراء الشركات في التحليل الشامل (مطفأ افتراضياً) ──
export async function getShowGeneralRep(req, res, next) {
  try { res.json({ success: true, data: { enabled: await getShowGeneralRepSales(req.user.id) } }); }
  catch (err) { next(err); }
}

export async function setShowGeneralRep(req, res, next) {
  try { res.json({ success: true, data: { enabled: await setShowGeneralRepSales(req.user.id, !!req.body?.enabled) } }); }
  catch (err) { next(err); }
}

// ── Globally-blocked commercial reps ────────────────────────────────────────
export async function listBlockedCommercials(req, res, next) {
  try {
    const rows = await svc.listBlockedCommercials(req.user.id);
    res.json({ success: true, data: rows });
  } catch (err) { next(err); }
}

export async function addBlockedCommercial(req, res, next) {
  try {
    const name = String(req.body?.name || '').trim();
    if (!name) return res.status(400).json({ error: 'الاسم مطلوب' });
    const row = await svc.addBlockedCommercial(req.user.id, name);
    res.status(201).json({ success: true, data: row });
  } catch (err) { next(err); }
}

export async function removeBlockedCommercial(req, res, next) {
  try {
    await svc.removeBlockedCommercial(req.user.id, +req.params.blockId);
    res.json({ success: true });
  } catch (err) { next(err); }
}

export async function setBlockedCommercialEnabled(req, res, next) {
  try {
    await svc.setBlockedCommercialEnabled(req.user.id, +req.params.blockId, !!req.body?.enabled);
    res.json({ success: true });
  } catch (err) { next(err); }
}

// ── Globally-blocked areas / items ──────────────────────────────────────────
const BLOCK_KINDS = new Set(['area', 'item', 'pharmacy', 'customerInfo']);

export async function listBlockedEntities(req, res, next) {
  try {
    const kind = req.params.kind;
    if (!BLOCK_KINDS.has(kind)) return res.status(400).json({ error: 'نوع غير معروف' });
    const rows = await svc.listBlockedEntities(kind, req.user.id);
    res.json({ success: true, data: rows });
  } catch (err) { next(err); }
}

export async function addBlockedEntity(req, res, next) {
  try {
    const kind = req.params.kind;
    if (!BLOCK_KINDS.has(kind)) return res.status(400).json({ error: 'نوع غير معروف' });
    const name = String(req.body?.name || '').trim();
    if (!name) return res.status(400).json({ error: 'الاسم مطلوب' });
    const row = await svc.addBlockedEntity(kind, req.user.id, name);
    res.status(201).json({ success: true, data: row });
  } catch (err) { next(err); }
}

export async function removeBlockedEntity(req, res, next) {
  try {
    const kind = req.params.kind;
    if (!BLOCK_KINDS.has(kind)) return res.status(400).json({ error: 'نوع غير معروف' });
    await svc.removeBlockedEntity(kind, req.user.id, +req.params.blockId);
    res.json({ success: true });
  } catch (err) { next(err); }
}

export async function setBlockedEntityEnabled(req, res, next) {
  try {
    const kind = req.params.kind;
    if (!BLOCK_KINDS.has(kind)) return res.status(400).json({ error: 'نوع غير معروف' });
    await svc.setBlockedEntityEnabled(kind, req.user.id, +req.params.blockId, !!req.body?.enabled);
    res.json({ success: true });
  } catch (err) { next(err); }
}

// ── مطابقة أسماء المندوبين في ملفات ميركاتو ─────────────────────────────────
// مطابقة أسماء ميركاتو يحسمها موظف المكتب وحده — lib/repNameResolver.js.
const REP_NAMES_FORBIDDEN = 'مطابقة أسماء المندوبين يحسمها موظف المكتب فقط.';

export async function checkRepNames(req, res, next) {
  try {
    const fileIds = parseFileIds(req.query.fileIds);
    const canResolve = await canResolveRepNames(req.user ?? null);
    const data = await svc.checkMercatoRepNames({ fileIds, user: req.user ?? null, canResolve });
    res.json({ success: true, data });
  } catch (err) { next(err); }
}

export async function saveRepNames(req, res, next) {
  try {
    if (!(await canResolveRepNames(req.user ?? null))) return res.status(403).json({ error: REP_NAMES_FORBIDDEN });
    const result = await svc.saveRepNameLinks(req.user?.id ?? null, req.body?.links, { confirmed: true });
    res.json({ success: true, data: result });
  } catch (err) { next(err); }
}

export async function deleteRepNameLink(req, res, next) {
  try {
    if (!(await canResolveRepNames(req.user ?? null))) return res.status(403).json({ error: REP_NAMES_FORBIDDEN });
    await svc.removeRepNameLink(req.user?.id ?? null, req.params.fromKey);
    res.json({ success: true });
  } catch (err) { next(err); }
}

// ── حجب جزئي: مناطق محددة لمندوب تجاري محدد ─────────────────────────────────
export async function listBlockedRepAreas(req, res, next) {
  try {
    const rows = await svc.listBlockedRepAreas(req.user.id);
    res.json({ success: true, data: rows });
  } catch (err) { next(err); }
}

export async function addBlockedRepArea(req, res, next) {
  try {
    const repName  = String(req.body?.repName || '').trim();
    const areaName = String(req.body?.areaName || '').trim();
    if (!repName || !areaName) return res.status(400).json({ error: 'اسم المندوب والمنطقة مطلوبان' });
    const row = await svc.addBlockedRepArea(req.user.id, repName, areaName);
    res.status(201).json({ success: true, data: row });
  } catch (err) { next(err); }
}

export async function removeBlockedRepArea(req, res, next) {
  try {
    await svc.removeBlockedRepArea(req.user.id, +req.params.blockId);
    res.json({ success: true });
  } catch (err) { next(err); }
}

export async function setBlockedRepAreaEnabled(req, res, next) {
  try {
    await svc.setBlockedRepAreaEnabled(req.user.id, +req.params.blockId, !!req.body?.enabled);
    res.json({ success: true });
  } catch (err) { next(err); }
}

// ── حجب جزئي: آيتم محدد مرتبط باسم معيّن داخل «معلومات الزبون» ──────────────
export async function listBlockedCustomerInfoItems(req, res, next) {
  try {
    const rows = await svc.listBlockedCustomerInfoItems(req.user.id);
    res.json({ success: true, data: rows });
  } catch (err) { next(err); }
}

export async function addBlockedCustomerInfoItem(req, res, next) {
  try {
    const customerInfoName = String(req.body?.customerInfoName || '').trim();
    const itemName          = String(req.body?.itemName || '').trim();
    if (!customerInfoName || !itemName) return res.status(400).json({ error: 'الاسم والآيتم مطلوبان' });
    const row = await svc.addBlockedCustomerInfoItem(req.user.id, customerInfoName, itemName);
    res.status(201).json({ success: true, data: row });
  } catch (err) { next(err); }
}

export async function removeBlockedCustomerInfoItem(req, res, next) {
  try {
    await svc.removeBlockedCustomerInfoItem(req.user.id, +req.params.blockId);
    res.json({ success: true });
  } catch (err) { next(err); }
}

export async function setBlockedCustomerInfoItemEnabled(req, res, next) {
  try {
    await svc.setBlockedCustomerInfoItemEnabled(req.user.id, +req.params.blockId, !!req.body?.enabled);
    res.json({ success: true });
  } catch (err) { next(err); }
}

// ── ايتمات المندوب الفعلية (تُستعمل في التارگت الشهري) ─────────────────────
export async function getEffectiveItems(req, res, next) {
  try {
    const id = parseInt(req.params.id);
    if (!Number.isInteger(id)) return res.status(400).json({ error: 'معرّف غير صالح' });
    const { items, restricted } = await svc.getSciRepEffectiveItems(id, req.user?.id ?? null);
    res.json({ success: true, data: items, restricted });
  } catch (err) { next(err); }
}
export async function getRepReport(req, res, next) {
  try {
    const id = +req.params.id;
    const query = {
      startDate:  req.query.startDate  || undefined,
      endDate:    req.query.endDate    || undefined,
      // Support fileIds=1,2,3 (multi) or fileId=1 (legacy)
      fileIds:    parseFileIds(req.query.fileIds || req.query.fileId),
      recordType: req.query.recordType || null,
      excludePharmacy: req.query.excludePharmacy === '1', // «بدون الفارمسي»
      excludeCommercial: req.query.excludeCommercial === '1', // «بدون التجاري»
      liquidation: req.query.liquidation === '1', // تقرير «مندوبين المحافظات»: مبيعات مؤكدة + ميركاتو واللكوديشن باسمه
      province: req.query.province || undefined,
      sourceLines: ['office', 'mercato', 'condition'].includes(req.query.sourceLines) ? req.query.sourceLines : undefined,
    };
    const report = await svc.getReport(id, applyMonth(query, req.query.month), req.user?.id ?? null);
    res.json({ success: true, data: report });
  } catch (err) {
    console.error('[getRepReport] ERROR id=%s query=%j err=%s', req.params.id, req.query, err?.message, err?.stack);
    next(err);
  }
}

// ── GET /api/scientific-reps/:id/marketer-lines?province=&fileIds=&month= ──
// سطور مبيع المسوّق في محافظة: نافذة «مسوقو المحافظات» (ايتماته ثم لكوديشنه).
export async function getMarketerLines(req, res, next) {
  try {
    const id = +req.params.id;
    const query = {
      startDate: req.query.startDate || undefined,
      endDate:   req.query.endDate   || undefined,
      fileIds:   parseFileIds(req.query.fileIds || req.query.fileId),
      province:  req.query.province || undefined,
    };
    const data = await svc.getMarketerLines(id, applyMonth(query, req.query.month), req.user?.id ?? null);
    res.json({ success: true, data });
  } catch (err) { next(err); }
}

// ── GET /api/scientific-reps/marketer-all-lines?repIds=&fileIds=&month=&day=YYYY-MM-DD ──
// «لكوديشن كل المحافظات» في عرض المسوقين: سطور marketer-lines لكل مسوّق (بلا حصر محافظة)،
// كل سطر بمحافظته (rowProvinceOf) وبلا بغداد — فمجموع المسوّق في محافظة = رقمه في الجدول.
export async function getMarketerAllLines(req, res, next) {
  try {
    const repIds = [...new Set(String(req.query.repIds || '').split(',').map(Number).filter(n => Number.isInteger(n) && n > 0))].slice(0, 500);
    const day = /^\d{4}-\d{2}-\d{2}$/.test(String(req.query.day ?? '')) ? String(req.query.day) : null;
    const base = { fileIds: parseFileIds(req.query.fileIds || req.query.fileId) };
    const query = day ? applyMonth(base, day.slice(0, 7)) : applyMonth({ ...base, startDate: req.query.startDate || undefined, endDate: req.query.endDate || undefined }, req.query.month);
    const reps = repIds.length ? await prisma.scientificRepresentative.findMany({
      where: { id: { in: repIds } }, select: { id: true, name: true, user: { select: { displayName: true, username: true } } },
    }) : [];
    const nameOf = new Map(reps.map(r => [r.id, r.user?.displayName || r.user?.username || r.name]));
    const norm = (x) => String(x ?? '').trim().replace(/[أإآ]/g, 'ا').replace(/ة/g, 'ه');
    const rows = [];
    const seen = new Map(); // `${province}|${repId}` → rep
    const failed = [];
    let next_ = 0;
    const worker = async () => {
      while (next_ < reps.length) {
        const rep = reps[next_++];
        try {
          const d = await svc.getMarketerLines(rep.id, query, req.user?.id ?? null);
          for (const l of d.rows) {
            if (!l.province || norm(l.province) === norm('بغداد')) continue;
            if (day && l.date !== day) continue;
            const repName = nameOf.get(rep.id) || d.repName;
            rows.push({ ...l, repUserId: rep.id, repName, leaderName: '' });
            seen.set(`${l.province}|${rep.id}`, { province: l.province, repUserId: rep.id, repName, leaderName: '' });
          }
        } catch (e) { failed.push(`${rep.id}:${e?.message}`); }
      }
    };
    await Promise.all(Array.from({ length: Math.min(4, reps.length) }, worker));
    if (failed.length) console.log(`[marketer-all-lines] failed ${failed.join(' | ')}`);
    rows.sort((a, b) => (b.date || '').localeCompare(a.date || '') || a.pharmacy.localeCompare(b.pharmacy, 'ar'));
    res.json({ success: true, day, rows, reps: [...seen.values()] });
  } catch (err) { next(err); }
}

// ── ملخص صافي المبيع + طلبيات المكتب/المذخر لكل المندوبين العلميين دفعة
// واحدة — القائمة الثانوية «كل المندوبين العلميين» في تحليل التقارير ──────
export async function getWarehouseSummaryAll(req, res, next) {
  try {
    const repIds = String(req.query.repIds || '').split(',').map(Number).filter(Number.isInteger);
    if (repIds.length === 0) return res.json({ success: true, data: [] });
    const query = {
      startDate: req.query.startDate || undefined,
      endDate:   req.query.endDate   || undefined,
      fileIds:   parseFileIds(req.query.fileIds || req.query.fileId),
      // نفس حجب التحليل المعروض («بدون الفارمسي» / «بدون التجاري») — كي لا تختلف القائمة عن الشاشة.
      excludePharmacy: req.query.excludePharmacy === '1',
      excludeCommercial: req.query.excludeCommercial === '1',
      targetPeriod: targetPeriodOf(req.query),
    };
    const data = await svc.getWarehouseSummaryForReps(repIds, applyMonth(query, req.query.month), req.user?.id ?? null);
    res.json({ success: true, data });
  } catch (err) { next(err); }
}

// ── خريطة العراق: المندوبون العلميون بالمحافظات (بلا بغداد) + صافي مبيعهم ──
export async function getProvinceMap(req, res, next) {
  try {
    const repIds = String(req.query.repIds || '').split(',').map(Number).filter(Number.isInteger);
    if (repIds.length === 0) return res.json({ success: true, data: [] });
    const query = {
      startDate: req.query.startDate || undefined,
      endDate:   req.query.endDate   || undefined,
      fileIds:   parseFileIds(req.query.fileIds || req.query.fileId),
      liquidation: req.query.liquidation === '1', // عرض العلميين: مبيع كل مندوب بمحافظته بقاعدة اللكوديشن
    };
    const data = await svc.getProvinceMapForReps(repIds, applyMonth(query, req.query.month), req.user?.id ?? null);
    res.json({ success: true, data });
  } catch (err) { next(err); }
}

// ── علامة «مربوط بدوفايد / ميركاتو» بجانب أسماء المندوبين (lib/externalRepNames.js) ──
// ── «اربط المندوب» من تحليل الكولات/المبيعات (lib/externalRepIdentity.js) ─────────
// GET  /external-identity?repId=|userId=  → الحالة + اقتراحات أسماء دوفايد/ميركاتو + هل يحق التعديل
// POST /external-identity { repId|userId, dofiedRepId?, dofiedName?, mercatoName? }
// الحسم: موظف المكتب، أو مدير الشركة / التيم ليدر لمندوبيهم (canLinkRepIdentity) — داخل المكتب.
async function identityTargetOf(req, src) {
  const target = await resolveIdentityTarget({ userId: Number(src.userId) || null, repId: Number(src.repId) || null });
  if (!target) return { error: [404, 'لا يوجد حساب لهذا المندوب'] };
  const admin = ['admin', 'super_admin'].includes(req.user?.role);
  if (!admin) {
    const me = await prisma.user.findUnique({ where: { id: req.user.id }, select: { officeId: true } });
    if (!me?.officeId || me.officeId !== target.officeId) return { error: [403, 'المندوب خارج مكتبك'] };
  }
  return { target };
}
export async function getExternalIdentity(req, res, next) {
  try {
    const { target, error } = await identityTargetOf(req, req.query);
    if (error) return res.status(error[0]).json({ success: false, error: error[1] });
    const repName = target.displayName || target.username;
    const ctx = await loadExternalContext();
    const [links, suggestions, canEdit] = await Promise.all([
      target.linkedRepId ? externalLinksForReps([target.linkedRepId], ctx) : new Map(),
      identitySuggestions(ctx, repName, { repNameScore, repCoreName }),
      canLinkRepIdentity(req.user, target.id),
    ]);
    const v = links.get(target.linkedRepId);
    res.json({ success: true, data: {
      userId: target.id, repId: target.linkedRepId, name: repName,
      dofiedRepId: target.dofiedRepId, dofiedName: target.dofiedName, mercatoName: target.mercatoName,
      linked: { dofied: !!v?.dofied.linked, mercato: !!v?.mercato.linked },
      names: { dofied: v?.dofied.names.map(n => n.name) ?? [], mercato: v?.mercato.names.map(n => n.name) ?? [] },
      auto: autoIdentity(repName, v, ctx.dofied), // تعبئة خانات نافذة الحساب
      suggestions, canEdit,
    } });
  } catch (err) { next(err); }
}
export async function setExternalIdentity(req, res, next) {
  try {
    const { target, error } = await identityTargetOf(req, req.body ?? {});
    if (error) return res.status(error[0]).json({ success: false, error: error[1] });
    if (!(await canLinkRepIdentity(req.user, target.id))) return res.status(403).json({ success: false, error: 'ربط المندوب بدوفايد وميركاتو لموظف المكتب أو لمديره / التيم ليدر الخاص به.' });
    let fields;
    try { fields = pickExternalIdentity(req.body); }
    catch (e) { return res.status(400).json({ success: false, error: e.message }); }
    try { await applyExternalIdentity(target.id, fields); }
    catch (e) { return res.status(e.status || 500).json({ success: false, error: e.message }); }
    // الاسم المكتوب لا يُعدّ ربطاً فعلياً ما لم يرد في ملفات المصدر — نُعيد الحالة كما ستظهر
    const fresh = await resolveIdentityTarget({ userId: target.id });
    const ctx = await loadExternalContext({ fresh: true });
    const v = fresh.linkedRepId ? (await externalLinksForReps([fresh.linkedRepId], ctx)).get(fresh.linkedRepId) : null;
    const inSource = (map, name) => !name || map.has(svc.normalizeRepName(name));
    res.json({ success: true, data: {
      userId: fresh.id, repId: fresh.linkedRepId,
      dofiedRepId: fresh.dofiedRepId, dofiedName: fresh.dofiedName, mercatoName: fresh.mercatoName,
      linked: { dofied: !!v?.dofied.linked, mercato: !!v?.mercato.linked },
      notInSource: { dofied: !inSource(ctx.dofied, fresh.dofiedName), mercato: !inSource(ctx.mercato, fresh.mercatoName) },
    } });
  } catch (err) { next(err); }
}

// GET /external-names?source=dofied|mercato&q=… — إكمال تلقائي لخانة «اسمه في دوفايد/ميركاتو»:
// أسماء وردت فعلاً في الملفات المرفوعة، غير المربوطة أولاً، ومع كل اسم من يُنسب له الآن.
// الاسم الذي لم يرد بعد يُكتب كما هو ويُحفظ رابطاً، فيُطبَّق تلقائياً حين يُرفع ملف يحتويه.
const NAME_SEARCH_ROLES = new Set(['office_manager', 'office_hr', 'office_employee', 'company_manager', 'team_leader', 'admin', 'super_admin']);
export async function searchExternalNames(req, res, next) {
  try {
    if (!NAME_SEARCH_ROLES.has(req.user?.role)) return res.status(403).json({ success: false, error: 'غير مسموح' });
    const source = req.query.source === 'dofied' ? 'dofied' : 'mercato';
    const q = String(req.query.q ?? '').trim().slice(0, 80);
    const qKey = normalizeRepName(q);
    if (qKey.length < 2) return res.json({ success: true, data: [] });
    const ctx = await loadExternalContext();
    const pool = [...(source === 'dofied' ? ctx.dofied : ctx.mercato).values()];
    const tight = qKey.replace(/\s+/g, '');
    const scored = pool
      .map(e => {
        const contains = e.key.includes(qKey) || e.key.replace(/\s+/g, '').includes(tight);
        const score = Math.max(contains ? (e.key.startsWith(qKey) ? 1 : 0.85) : 0, qKey.includes(' ') ? looseNameScore(q, e.name) : 0);
        return { e, score };
      })
      .filter(x => x.score >= 0.4)
      .sort((a, b) => b.score - a.score)
      .slice(0, 40);
    const keys = scored.map(x => x.e.key);
    const [links, reps] = keys.length ? await Promise.all([
      prisma.sciRepNameLink.findMany({ where: { fromKey: { in: keys }, scientificRepId: { not: null } }, select: { fromKey: true, scientificRep: { select: { name: true } } } }),
      prisma.scientificRepresentative.findMany({ where: { isActive: true, linkedUsers: { some: { isActive: true } } }, select: { name: true } }),
    ]) : [[], []];
    const holders = new Map();
    const add = (k, n) => { if (!n) return; const s = holders.get(k) ?? new Set(); s.add(n); holders.set(k, s); };
    for (const l of links) add(l.fromKey, l.scientificRep?.name);
    const keySet = new Set(keys);
    for (const r of reps) { const k = normalizeRepName(r.name); if (keySet.has(k)) add(k, r.name); }
    const data = scored.map(({ e, score }) => ({
      name: e.name, score: +score.toFixed(2), linkedTo: holders.has(e.key) ? [...holders.get(e.key)].join('، ') : null,
      ...(source === 'mercato' ? { rows: e.rows } : { lastSeenAt: e.lastSeenAt }),
    }))
      // غير المربوط أولاً — هو ما يبحث عنه المستخدم غالباً
      .sort((a, b) => (a.linkedTo ? 1 : 0) - (b.linkedTo ? 1 : 0) || b.score - a.score)
      .slice(0, 15);
    res.json({ success: true, data });
  } catch (err) { next(err); }
}

// GET /api/scientific-reps/external-links?repIds=1,2&userIds=5,6 — قراءة فقط، أسماء لا أرقام.
const idList = v => String(v ?? '').split(',').map(Number).filter(n => Number.isInteger(n) && n > 0).slice(0, 2000);
export async function getExternalLinks(req, res, next) {
  try {
    const repIds = idList(req.query.repIds);
    const userIds = idList(req.query.userIds);
    const users = userIds.length
      ? await prisma.user.findMany({ where: { id: { in: userIds } }, select: { id: true, linkedRepId: true } })
      : [];
    const ctx = await loadExternalContext();
    const map = await externalLinksForReps([...repIds, ...users.map(u => u.linkedRepId).filter(Boolean)], ctx);
    const slim = (v) => v && ({
      dofied: { linked: v.dofied.linked, names: v.dofied.names.map(n => n.name), visits: v.dofied.visits, ref: v.dofied.ref },
      mercato: { linked: v.mercato.linked, names: v.mercato.names.map(n => n.name) },
    });
    const reps = {};
    for (const [id, v] of map) reps[id] = slim(v);
    const byUser = {};
    for (const u of users) byUser[u.id] = u.linkedRepId ? (reps[u.linkedRepId] ?? null) : null;
    res.json({ success: true, data: { reps, users: byUser, sources: sourceSummary(ctx) } });
  } catch (err) { next(err); }
}

// GET /api/scientific-reps/periods — بداية احتساب كل مندوب (حساب جديد) وأسماء أصحاب الحساب السابقين.
// قائمة صغيرة (من لهم قيد أو تاريخ أسماء فقط) — الواجهة تعرض بها اسم المندوب حسب الشهر.
// GET /api/scientific-reps/user-period/:userId — بداية الاحتساب لحساب (نموذج تعديل الحساب).
export async function getUserPeriod(req, res, next) {
  try {
    const userId = Number(req.params.userId);
    if (!Number.isInteger(userId) || userId <= 0) return res.status(400).json({ error: 'معرّف غير صالح' });
    res.json({ success: true, data: await userSalesStart(userId) });
  } catch (err) { next(err); }
}

export async function getRepPeriods(req, res, next) {
  try {
    const [map, me] = await Promise.all([loadRepPeriods(null), prisma.user.findUnique({ where: { id: req.user.id }, select: { officeId: true } })]);
    // أسماء مندوبي مكتب آخر لا تخرج لهذا المكتب
    const foreign = me?.officeId == null ? new Set() : new Set((await prisma.scientificRepresentative.findMany({
      where: { linkedUsers: { some: { AND: [{ officeId: { not: null } }, { officeId: { not: me.officeId } }] }, none: { officeId: me.officeId } } },
      select: { id: true },
    })).map(r => r.id));
    const reps = {};
    for (const [id, p] of map) if (foreign.has(id)) continue; else if (p.start || p.history.length) reps[id] = periodJson(p);
    res.json({ success: true, data: { reps } });
  } catch (err) { next(err); }
}

// ── ربط المسوّق بأسماء ملف المسوقين («مسوقو المحافظات» → الضغط على الاسم) ──────────
export async function getMarketerFileNames(req, res, next) {
  try {
    const id = +req.params.id;
    const query = applyMonth({ fileIds: parseFileIds(req.query.fileIds), startDate: req.query.startDate || undefined, endDate: req.query.endDate || undefined }, req.query.month);
    const [data, canEdit] = await Promise.all([svc.getMarketerFileNames(id, query), canResolveRepNames(req.user ?? null)]);
    res.json({ success: true, data: { ...data, canEdit } });
  } catch (err) { next(err); }
}

/** GET /api/scientific-reps/marketer-file-coverage?fileIds=&month= — أسماء الملف بلا مسوّق + المسوقون المربوطون */
export async function getMarketerFileCoverage(req, res, next) {
  try {
    const query = applyMonth({ fileIds: parseFileIds(req.query.fileIds), startDate: req.query.startDate || undefined, endDate: req.query.endDate || undefined }, req.query.month);
    res.json({ success: true, data: await svc.getMarketerFileCoverage(query) });
  } catch (err) { next(err); }
}

export async function saveMarketerFileNames(req, res, next) {
  try {
    if (!(await canResolveRepNames(req.user ?? null))) return res.status(403).json({ error: REP_NAMES_FORBIDDEN });
    const result = await svc.saveMarketerFileNames(+req.params.id, { names: req.body?.names, remove: req.body?.remove }, req.user?.id ?? null);
    res.json({ success: true, data: result });
  } catch (err) { next(err); }
}
