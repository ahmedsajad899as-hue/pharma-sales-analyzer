import { isProvinceUploadRow } from '../../lib/provinceConditionPurge.js';
import * as repo from './scientific-reps.repository.js';
import { findOrCreateArea, findOrCreateItem, aggregateSalesWithReps, getSalesForScientificRep, getReturnsForSciRepScope, normalizeArabic, saleValueUSD } from '../sales/sales.repository.js';
import { AppError } from '../../middleware/errorHandler.js';
import prisma from '../../lib/prisma.js';
import { areaIdsOfProvinces, ensureLinkedRepId } from '../../lib/areaScope.js';
import { resolveEffectiveItemIds, primeEffectiveItemIds } from '../../lib/itemScope.js';
import { provinceMemberUserIds, hasNonProvinceSubordinates, PROVINCE_MARKETER_WHERE, PROVINCE_MARKETERS_MANAGER_WHERE, PROVINCE_MARKETER_PROVINCES_SELECT, marketerProvinceIdsOf } from '../../lib/provinceScope.js';
import { buildRepNamePickerTree } from '../../lib/repNamePickerTree.js';
import { loadManagerSeat, repIdsInManagerTeam, managerItemsForProvinceRep, sharedRepItemsForViewer, loadSeatManagers } from '../../lib/provinceSeats.js';
import { repTeamCompany } from '../province-teams/province-teams.rules.js';
import { loadSplitPlansForReps } from '../../lib/provinceSplit.js';
import { attributeLine } from '../province-teams/province-teams.rules.js';
import { countDistinctOrders, groupOrdersByWarehouse, isWarehouseSaleRow } from '../../lib/orderKey.js';
import { CONDITION_VARIANT } from '../../lib/saleFingerprint.js';
import { dofiedSearchName, loadDofiedRawNames } from '../../lib/externalRepNames.js';
import { loadTransitSales, parseTransitRow, officeFileIdsOf } from '../../lib/transitOrders.js';
import { pickProvinceTransitOwner, loadPharmacyOwners, loadNoTransitRepIds } from '../../lib/provinceMarketerTransit.js';
import { PHARMACY_KIND, repSideOf, marketerHomeProvinces, pickMarketerLeaders, isPharmacyRep, parseCustomerInfoLabels, serializeCustomerInfoLabels, customerInfoLabelsWhere, normalizeOfficeSource, isOfficeWarehouseRow, OFFICE_SOURCE_WAREHOUSE, IGNORE_YAZEN_FOR_SCIENTIFIC, officeWarehouseMonths, monthRangesWhere, monthKeyUTC, looksLikePharmacyInfo, looksLikeCommercialInfo, customerInfoClassOf } from '../../lib/pharmacyRep.js';
import { applyItemTiersToRows, TIER_SECONDARY } from '../../lib/itemTiers.js';
import { normalizeAreaName } from '../../lib/itemResolver.js';
import { loadRepLocations, provinceByAreaName } from '../../lib/repLocation.js';
import { unknownAreaError } from '../../lib/areaResolver.js';
import { dedupCrossFile } from '../../lib/crossFileDedup.js';
import { linkedRowText, withLinkedRowText } from '../../lib/conditionRowText.js';
import { dateRangeWhere, dropConditionRowsFoundInMercato, assignProvince, isInDateRange, isLiquidationRow, isPureMercatoRow, widenDateRange } from '../../lib/repLiquidation.js';
import { loadMarketersManagerScope } from '../../lib/marketersManagerScope.js';
import { loadTransitInYazen } from '../../lib/yazenTransit.js';
import { ensureYazenMatches, matchedOfficeSaleIds } from '../../lib/yazenOfficeMatch.js';
import { loadRepPeriod, loadRepPeriods, clampQueryStart, countFrom, historyNameWindows, nameForRange, periodJson } from '../../lib/repPeriods.js';
import { versionMemo, primeMemo, idsKey } from '../../lib/versionMemo.js';
import { getDataVersion } from '../../lib/dataVersion.js';
import { refUsers, usersOfRep, refNameLinks, refRepNames } from '../../lib/repRefs.js';
import { loadMercatoRows } from '../../lib/mercatoRows.js';
import { compileWhere } from '../../lib/whereMatch.js';

// ── قراءات مرجعية مشتركة (lib/versionMemo.js) ────────────────────────────────
// خريطة المحافظات تبني تقريراً لكل مندوب (~95)، وكل تقرير كان يقرأ هذه الجداول كاملةً
// ويطبّعها من جديد. تُقرأ الآن مرة لكل نسخة بيانات. القيم مشتركة — لا تُعدَّل.
// key/core/norm مطبَّعة مسبقاً: التطبيع العربي لآلاف الأسماء كان يتكرر لكل مندوب.
const refMedReps = () => versionMemo('ref:medReps', async () => (await prisma.medicalRepresentative.findMany({ select: { id: true, name: true } }))
  .map(r => ({ ...r, key: normalizeRepName(r.name), core: repCoreKey(r.name), norm: normalizeArabic(r.name) })));
const refAreas = () => versionMemo('ref:areas', async () => (await prisma.area.findMany({ select: { id: true, name: true, provinceId: true } }))
  .map(a => ({ ...a, norm: normalizeArabic(a.name) })));
const refItems = () => versionMemo('ref:items', async () => (await prisma.item.findMany({ select: { id: true, name: true } }))
  .map(i => ({ ...i, norm: normalizeArabic(i.name) })));
const refAreaById = () => versionMemo('ref:areaById', async () => new Map((await refAreas()).map(a => [a.id, a])));
const refItemById = () => versionMemo('ref:itemById', async () => new Map((await refItems()).map(i => [i.id, i])));

// ── بيانات المندوب الواحد: تُقرأ له وحده، أو لدفعة كاملة مسبقاً (primeReps) بنفس المفاتيح ──
const loadRepHeads = async (ids) => new Map((await prisma.scientificRepresentative.findMany({
  where: { id: { in: ids } }, include: { companies: { select: { company: { select: { id: true, name: true } } } } },
})).map(r => [r.id, r]));
/** سجل المندوب بشركاته، بلا قوائم مناطقه وايتماته وتجارييه (assertExists تجلبها كلها). */
const repHead = (id) => versionMemo(`repHead|${id}`, async () => (await loadRepHeads([id])).get(id) ?? null);
async function requireRepHead(id) {
  const r = await repHead(id);
  if (!r) throw new AppError(`Scientific rep ${id} not found.`, 404, 'NOT_FOUND');
  return r;
}
const groupLinks = (ids, rows, toLink) => {
  const m = new Map(ids.map(id => [id, []]));
  for (const r of rows) m.get(r.scientificRepId).push(toLink(r));
  return m;
};
async function loadAreaLinks(ids) {
  const [rows, byId] = await Promise.all([
    prisma.scientificRepArea.findMany({ where: { scientificRepId: { in: ids } }, select: { scientificRepId: true, areaId: true }, orderBy: { areaId: 'asc' } }),
    refAreaById(),
  ]);
  return groupLinks(ids, rows.filter(r => byId.has(r.areaId)), r => ({ areaId: r.areaId, area: { id: r.areaId, name: byId.get(r.areaId).name } }));
}
async function loadItemLinks(ids) {
  const [rows, byId] = await Promise.all([
    prisma.scientificRepItem.findMany({ where: { scientificRepId: { in: ids } }, select: { scientificRepId: true, itemId: true }, orderBy: { itemId: 'asc' } }),
    refItemById(),
  ]);
  return groupLinks(ids, rows.filter(r => byId.has(r.itemId)), r => ({ itemId: r.itemId, item: { id: r.itemId, name: byId.get(r.itemId).name } }));
}
const repAreaLinks = (id) => versionMemo(`repAreaLinks|${id}`, async () => (await loadAreaLinks([id])).get(id));
const repItemLinks = (id) => versionMemo(`repItemLinks|${id}`, async () => (await loadItemLinks([id])).get(id));

/** يقرأ لكل هؤلاء المندوبين دفعة واحدة ما كان كل تقرير يقرؤه لنفسه. تسريع فقط: ما لم يُجهَّز يُقرأ منفرداً. */
async function primeReps(repIds) {
  const ids = [...new Set(repIds)];
  const ver = getDataVersion();
  const [heads, areas, items, periods, users] = await Promise.all([loadRepHeads(ids), loadAreaLinks(ids), loadItemLinks(ids), loadRepPeriods(ids), refUsers()]);
  const each = (prefix, map, empty) => primeMemo(ver, ids.map(id => [`${prefix}|${id}`, map.get(id) ?? empty]));
  each('repHead', heads, null);
  each('repAreaLinks', areas, []);
  each('repItemLinks', items, []);
  each('repPeriod', periods, { start: null, source: null, activeFrom: null, history: [] });
  await Promise.all([
    primeEffectiveItemIds(ids.flatMap(id => (users.byRep.get(id) ?? []).map(u => u.id))),
    repUserCompanyKeysMap(ids),
  ]);
}
/** معرّفات صفوف Customer بأسماء مطبَّعة محجوبة — جدول الصيدليات كبير، يُطبَّع مرة. */
const refBlockedCustomerIds = (norms) => versionMemo(`ref:blockedCustomers|${[...norms].sort().join('|')}`, async () => {
  const all = await prisma.customer.findMany({ select: { id: true, name: true } });
  return all.filter(c => norms.has(normalizeArabic(c.name))).map(c => c.id);
});
/** أشهر اليزن في ملفات ميركاتو (مسح rawData) — نفسها لكل مسوّق. */
const refYazenMonths = (fileIds) => versionMemo(`ref:yazenMonths|${idsKey(fileIds)}`, () => officeWarehouseMonths(prisma, fileIds));
/** نوع/مجموعة الملفات المفعّلة — نفسها لكل مندوب في الطلب. */
const refFileRows = (fileIds) => versionMemo(`ref:fileRows|${idsKey(fileIds)}`, () => prisma.uploadedFile.findMany({
  where: { id: { in: fileIds } }, select: { id: true, sourceSystem: true, mergeGroup: true },
}));
/** أصحاب الملفات المفعّلة (لقوائم الحجب). */
const refFileOwners = (fileIds) => versionMemo(`ref:fileOwners|${idsKey(fileIds)}`, () => prisma.uploadedFile.findMany({
  where: { id: { in: fileIds } }, select: { userId: true, user: { select: { role: true } } },
}));
/** كل المندوبين التجاريين الظاهرين في مجموعة ملفات — استعلام واحد بدل استعلامين لكل مندوب. */
const refRepsInFiles = (fileIds) => versionMemo(`ref:repsInFiles|${idsKey(fileIds)}`, async () => new Set((await prisma.sale.findMany({
  where: { uploadedFileId: { in: fileIds }, isHidden: false },
  select: { representativeId: true }, distinct: ['representativeId'],
})).map(r => r.representativeId)));
/** الملفات المُشارَكة مباشرة لكل حساب (FileUserShare) ضمن مجموعة ملفات: userId → [fileId]. */
const refFileSharesByUser = (fileIds) => versionMemo(`ref:fileShares|${idsKey(fileIds)}`, async () => {
  const rows = await prisma.uploadedFile.findMany({
    where: { id: { in: fileIds } }, select: { id: true, fileShares: { select: { userId: true } } },
  });
  const byUser = new Map();
  for (const f of rows) for (const sh of f.fileShares) {
    if (!byUser.has(sh.userId)) byUser.set(sh.userId, []);
    byUser.get(sh.userId).push(f.id);
  }
  return byUser;
});
/** مناطق مجموعة محافظات. */
const refAreaIdsOfProvinces = (provinceIds) => versionMemo(`ref:provAreas|${idsKey(provinceIds)}`, () => areaIdsOfProvinces(provinceIds));

/** قوائم الحجب لأصحاب الملفات — نفسها لكل المندوبين في الطلب. */
const refBlockLists = (ownerIds) => versionMemo(`ref:blocks|${idsKey(ownerIds)}`, () => {
  const blockWhere = { userId: { in: ownerIds }, user: { blockingEnabled: true }, enabled: true };
  return Promise.all([
    prisma.blockedCommercialRep.findMany({ where: blockWhere, select: { name: true } }),
    prisma.blockedArea.findMany({ where: blockWhere, select: { name: true } }),
    prisma.blockedItem.findMany({ where: blockWhere, select: { name: true } }),
    prisma.blockedPharmacy.findMany({ where: blockWhere, select: { name: true } }),
    prisma.blockedRepArea.findMany({ where: blockWhere, select: { commercialRepName: true, areaName: true } }),
    prisma.blockedCustomerInfoName.findMany({ where: blockWhere, select: { name: true } }),
    prisma.blockedCustomerInfoItem.findMany({ where: blockWhere, select: { customerInfoName: true, itemName: true } }),
  ]);
});

/** ScientificCompany.pharmacyExclusionSource: طريقة «بدون الفارمسي» بمطابقة اليزن. */
export const PHARMACY_EXCLUSION_YAZEN = 'yazen';

// ─── Helpers ─────────────────────────────────────────────────

async function assertExists(id) {
  const r = await repo.findById(id);
  if (!r) throw new AppError(`Scientific rep ${id} not found.`, 404, 'NOT_FOUND');
  return r;
}

// ─── CRUD ────────────────────────────────────────────────────

export async function create(dto, user = null) {
  // dto already has userId = user.id (set by controller).
  // For company-scoped roles we keep that userId so the rep is scoped to
  // this manager and appears in their list via the userId filter below.
  // We intentionally do NOT try to link via ScientificRepCompany because
  // that junction table references the old Company model, while
  // UserCompanyAssignment references the newer ScientificCompany model.
  const rep = await repo.createScientificRep(dto);
  return getById(rep.id);
}

// Roles that see only their assigned-company reps (not all reps)
const COMPANY_SCOPED_ROLES = new Set([
  'scientific_rep',
  'company_manager', 'supervisor', 'product_manager', 'team_leader',
  'office_manager', 'commercial_supervisor', 'commercial_team_leader',
  'office_employee', 'office_hr',
]);

export async function list(filters, user = null, options = {}) {
  let whereFilters = { ...filters };

  if (user && COMPANY_SCOPED_ROLES.has(user.role)) {
    // ── COMPANY-SCOPED MODE: return user-linked reps ──────────────────────
    // Get this manager's company assignments — التيم على أساس الشركة الرئيسية
    // (باستثناء مدير المكتب: لا فرق عنده بين رئيسية وثانوية — كل شركاته المُعيَّنة تابعة له بالتساوي)
    // مدير المنتج يرى مندوبي كل شركات مكتبه (مثل HR/موظف المكتب) لا شركاته المختارة فقط،
    // ويُعامَل كمدير المكتب هنا: شركات المكتب رئيسية أو ثانوية سواء.
    let officeCompanyIds = [];
    if (user.role === 'product_manager') {
      const pm = await prisma.user.findUnique({ where: { id: user.id }, select: { officeId: true } });
      if (pm?.officeId) {
        officeCompanyIds = (await prisma.scientificCompany.findMany({ where: { officeId: pm.officeId }, select: { id: true } })).map(c => c.id);
      }
    }
    const isOfficeManager = user.role === 'office_manager' || officeCompanyIds.length > 0;
    const assignments = await prisma.userCompanyAssignment.findMany({
      where: { userId: user.id },
      select: { companyId: true, isPrimary: true, company: { select: { id: true, name: true } } },
    });
    const primaryAssignments = assignments.filter(a => a.isPrimary);
    const companyIds = isOfficeManager
      ? [...new Set([...assignments.map(a => a.companyId), ...officeCompanyIds])]
      : (primaryAssignments.length ? primaryAssignments : assignments).map(a => a.companyId);

    if (companyIds.length === 0) return [];

    // Scope visible reps based on role:
    // - scientific_rep: only themselves
    // - company_manager / team_leader: their explicitly assigned subordinates
    // - other roles (supervisor, product_manager, etc.): all company reps
    let allowedUserIds = null; // null = no restriction
    // «مدير المسوقين» (company_manager بسجل repKind='pharmacy') يرى فريقه وحده: تابعيه
    // ومندوبي تيم ليدرياته. كل شركات المكتب «رئيسية» للمسوق، فالرجوع لـ«كل مندوبي الشركات»
    // كان يعرض لمدير مسوقين بلا تابعين كل علميي ومسوقي بغداد.
    let marketersManager = false;
    if (user.role === 'scientific_rep') {
      // A rep can only see their own record — never other reps from the same company.
      allowedUserIds = new Set([user.id]);
    } else if (['company_manager', 'team_leader'].includes(user.role)) {
      const subordinateRows = await prisma.userManagerAssignment.findMany({
        where: { managerId: user.id },
        select: { userId: true },
      });
      if (user.role === 'company_manager') {
        const me = await prisma.user.findUnique({ where: { id: user.id }, select: { linkedRep: { select: { repKind: true } } } });
        marketersManager = me?.linkedRep?.repKind === PHARMACY_KIND;
      }
      const plainCompanyManager = user.role === 'company_manager' && !marketersManager;
      if (plainCompanyManager ? await hasNonProvinceSubordinates(subordinateRows) : subordinateRows.length > 0) {
        // Only show reps that are explicitly assigned under this manager
        allowedUserIds = new Set(subordinateRows.map(r => r.userId));
        if (marketersManager) {
          const second = await prisma.userManagerAssignment.findMany({ where: { managerId: { in: [...allowedUserIds] } }, select: { userId: true } });
          for (const r of second) allowedUserIds.add(r.userId);
        }
      }
      // If no subordinates: team_leader / marketers manager see nobody, company_manager falls back to all company reps
      if (subordinateRows.length === 0 && (user.role === 'team_leader' || marketersManager)) {
        return [];
      }
    }

    // مندوبو المحافظات (فرق المحافظات) لا يُعيَّنون «رئيسيين» في شركات المدير ولا يتبعونه
    // بـUserManagerAssignment، فكانوا يغيبون عن التارگت وصفحة المندوبين. يظهرون لمدير
    // الشركة ومن بمستواه بتعيينهم الفعلي على أي من شركاته (رئيسية أو ثانوية).
    // مدير المسوقين مستثنى: فريقه هو تابعوه فقط.
    const provinceRepCompany = new Map(); // userId → { id, name }
    if (!marketersManager && ['company_manager', 'supervisor', 'product_manager'].includes(user.role)) {
      // تابع مدير الشركة في فريق محافظة يظهر له ولو كانت ايتماته من شركات غير مسندة له.
      const directReports = user.role === 'company_manager'
        ? (await prisma.userManagerAssignment.findMany({ where: { managerId: user.id }, select: { userId: true } })).map(r => r.userId)
        : [];
      const provRows = await prisma.provinceRepAssignment.findMany({
        where: { isActive: true, team: { isActive: true }, OR: [{ companyId: { in: assignments.map(a => a.companyId) } }, { repUserId: { in: directReports } }] },
        select: { repUserId: true, company: { select: { id: true, name: true } } },
      });
      for (const r of provRows) if (!provinceRepCompany.has(r.repUserId)) provinceRepCompany.set(r.repUserId, r.company);
    }
    const provinceRepIds = [...provinceRepCompany.keys()];

    // كل من ينتمي لفريق محافظة فعّال (تيم ليدر أو مندوب) — يُعلَّم ليُستثنى من «علمي بغداد»
    // في صفحة التقارير لكل الحسابات (يبقى ظاهراً في بقية الصفحات).
    const provinceMemberIds = await provinceMemberUserIds();

    // Return Users with scientific_rep / team_leader roles assigned to same companies
    const repUsers = await prisma.user.findMany({
      where: {
        role: { in: ['scientific_rep', 'team_leader', 'commercial_rep'] },
        isActive: true,
        OR: [
          {
            // مدير المكتب يرى مندوبي/مدراء هذه الشركات سواء كانت رئيسية أو ثانوية عندهم.
            // مدير المسوقين: تابعوه بلا شرط شركة (مسوق فريق محافظة شركاته كلها غير رئيسية).
            ...(marketersManager ? {} : {
              companyAssignments: { some: isOfficeManager ? { companyId: { in: companyIds } } : { companyId: { in: companyIds }, isPrimary: true } },
            }),
            // If allowedUserIds is set, restrict to those users only
            ...(allowedUserIds ? { id: { in: [...allowedUserIds] } } : {}),
          },
          ...(provinceRepIds.length ? [{ id: { in: provinceRepIds } }] : []),
        ],
      },
      include: {
        companyAssignments: { include: { company: { select: { id: true, name: true } } } },
        linkedRep:          true,
        // روابط المدير المباشر (UserManagerAssignment) — تُستخدم في الواجهة لعرض
        // القائمة مُجمَّعة: قائد الفريق ثم مندوبوه، لا قائمة مسطّحة بلا ترتيب.
        managersOfUser:     { select: { managerId: true } },
        subProvinceAssignments: { select: { subProvince: { select: { name: true } } } },
      },
    });

    // For each user, ensure they have a linked ScientificRepresentative record
    const repsWithIds = await Promise.all(repUsers.map(async u => {
      const repId = u.linkedRepId || await ensureLinkedRepId(u.id);
      // Load areas, items, companies, and commercial reps from the ScientificRepresentative's
      // OWN assignment tables — fully independent from the User's SA-managed assignments.
      const sciRepData = await prisma.scientificRepresentative.findUnique({
        where: { id: repId },
        select: {
          areas:          { select: { area:          { select: { id: true, name: true, subProvince: { select: { name: true } } } } } },
          items:          { select: { item:          { select: { id: true, name: true } } } },
          companies:      { select: { company:       { select: { id: true, name: true } } } },
          commercialReps: { select: { commercialRep: { select: { id: true, name: true } } } },
          repKind: true, customerInfoLabels: true, officeSource: true,
        },
      });

      return {
        id: repId,
        name: u.displayName || u.username,
        phone: u.phone || null,
        email: null,
        // الشركة الرئيسية المُعيَّنة لحساب المستخدم (وليس أول عنصر عشوائي بالمصفوفة)
        company: (u.companyAssignments.find(a => a.isPrimary) ?? u.companyAssignments[0])?.company?.name || provinceRepCompany.get(u.id)?.name || null,
        notes: null,
        isActive: u.isActive,
        areas:          sciRepData?.areas?.map(({ area: { subProvince, ...a } }) => a) ?? [],
        items:          sciRepData?.items?.map(i => i.item)          ?? [],
        companies:      sciRepData?.companies?.map(c => c.company)   ?? [],
        commercialReps: sciRepData?.commercialReps?.map(l => l.commercialRep) ?? [],
        repKind: sciRepData?.repKind ?? 'scientific',
        customerInfoLabels: parseCustomerInfoLabels(sciRepData?.customerInfoLabels),
        officeSource: sciRepData?.officeSource ?? null,
        // الكرخ/الرصافة — تجميع المسوقين (فارمسي لاين) في التقارير بدل الشركة.
        side: repSideOf(u.subProvinceAssignments.map(a => a.subProvince.name), sciRepData?.areas?.map(a => a.area.subProvince?.name)),
        _isUser: true,
        role: u.role,
        // معرّف حساب المستخدم (غير id أعلاه = معرّف سجل المندوب العلمي) ومعرّفات
        // مدرائه — الاثنان بمعرّفات users، فبهما تُبنى شجرة «قائد فريق ← مندوبوه».
        userId: u.id,
        managerIds: u.managersOfUser.map(m => m.managerId),
        companyId: (u.companyAssignments.find(a => a.isPrimary) ?? u.companyAssignments[0])?.company?.id ?? provinceRepCompany.get(u.id)?.id ?? null,
        isProvinceRep: provinceRepCompany.has(u.id),
        isProvinceMember: provinceMemberIds.has(u.id),
      };
    }));

    // المسوّق لا ينتمي لشركة (كل شركات المكتب «رئيسية» له للعمل فقط) — يُصنَّف «مسوقين بغداد»
    // أو «مسوقين المحافظات» (PROVINCE_MARKETER_WHERE)، والواجهة تجمعهم بذلك لا بالشركة.
    const marketerUserIds = repsWithIds.filter(r => r.repKind === PHARMACY_KIND).map(r => r.userId);
    if (marketerUserIds.length) {
      const pv = new Set((await prisma.user.findMany({
        where: { AND: [PROVINCE_MARKETER_WHERE, { id: { in: marketerUserIds } }] }, select: { id: true },
      })).map(u => u.id));
      for (const r of repsWithIds) {
        if (r.repKind === PHARMACY_KIND) r.marketerScope = pv.has(r.userId) ? 'province' : 'baghdad';
      }
    }

    // المندوب المشترك بين مديرَي مقعدين: «humanis + osel» كما في «فرق المحافظات» — حقل
    // عرض منفصل (company يبقى للتجميع). يظهر لمدير الشركة حتى لو لم يكن فريقه ضمن ما يراه.
    try {
      const sciIds = repsWithIds.filter(r => r.repKind !== PHARMACY_KIND).map(r => r.userId);
      const pas = sciIds.length ? await prisma.provinceRepAssignment.findMany({
        where: { isActive: true, team: { isActive: true }, repUserId: { in: sciIds } },
        select: { repUserId: true, teamId: true, companyId: true, allItems: true, company: { select: { name: true } }, items: { select: { itemId: true } }, team: { select: { officeId: true } } },
      }) : [];
      if (pas.length) {
        const seats = await loadSeatManagers([...new Set(pas.map(p => p.team.officeId).filter(Boolean))]);
        const userById = new Map(repUsers.map(u => [u.id, u]));
        const groups = new Map();
        for (const p of pas) {
          const k = `${p.repUserId}:${p.teamId}`;
          if (!groups.has(k)) groups.set(k, []);
          groups.get(k).push(p);
        }
        const shared = new Map();
        for (const list of groups.values()) {
          const u = userById.get(list[0].repUserId);
          if (!u || shared.has(u.id)) continue;
          const primaryIds = new Set(u.companyAssignments.filter(a => a.isPrimary).map(a => a.companyId));
          const name = repTeamCompany(
            list.map(a => ({ companyId: a.companyId, companyName: a.company?.name ?? null, allItems: a.allItems, itemIds: a.items.map(i => i.itemId), isPrimary: primaryIds.has(a.companyId) })),
            u.managersOfUser.map(m => m.managerId),
            seats.filter(s => s.officeId === list[0].team.officeId),
          );
          if (name && name.includes(' + ')) shared.set(u.id, name);
        }
        for (const r of repsWithIds) if (shared.has(r.userId)) r.sharedCompanies = shared.get(r.userId);
      }
    } catch (e) { console.error('[sci-reps] shared companies failed:', e?.message); }

    return repsWithIds;
  }

  const reps = await repo.listAll(whereFilters);
  return reps.map(r => ({
    ...r,
    customerInfoLabels: parseCustomerInfoLabels(r.customerInfoLabels),
    areas:           r.areas?.map(a => a.area) ?? [],
    items:           r.items?.map(i => i.item) ?? [],
    companies:       r.companies?.map(c => c.company) ?? [],
    commercialReps:  r.commercialReps?.map(c => c.commercialRep) ?? [],
    areasCount:      r._count?.areas ?? 0,
    itemsCount:      r._count?.items ?? 0,
    companiesCount:  r._count?.companies ?? 0,
    commercialCount: r._count?.commercialReps ?? 0,
    _count: undefined,
  }));
}

export async function getById(id) {
  const r = await assertExists(id);
  return {
    ...r,
    areas:          r.areas?.map(a => a.area) ?? [],
    items:          r.items?.map(i => i.item) ?? [],
    companies:      r.companies?.map(c => c.company) ?? [],
    commercialReps: r.commercialReps?.map(c => c.commercialRep) ?? [],
  };
}

export async function update(id, dto) {
  await assertExists(id);
  return repo.updateScientificRep(id, dto);
}

/** نوع المندوب (علمي/فارمسي لاين) وتسميات «معلومات الزبون» له — lib/pharmacyRep.js. */
export async function setPharmacySettings(id, { repKind, customerInfoLabels, officeSource } = {}) {
  await assertExists(id);
  const data = {};
  if (repKind !== undefined) data.repKind = repKind === PHARMACY_KIND ? PHARMACY_KIND : 'scientific';
  if (customerInfoLabels !== undefined) data.customerInfoLabels = serializeCustomerInfoLabels(customerInfoLabels);
  if (officeSource !== undefined) data.officeSource = normalizeOfficeSource(officeSource);
  const r = await repo.updateScientificRep(id, data);
  return { ...r, customerInfoLabels: parseCustomerInfoLabels(r.customerInfoLabels) };
}

/**
 * قيم «معلومات الزبون» في ملفات المكتب المعطاة مع عدد صفوفها — لاختيار تسميات
 * مندوب الفارمسي. الفارماسي أولاً (looksLikePharmacyInfo)، ثم البقية بالعدد.
 */
export async function listCustomerInfoValues(fileIds) {
  if (!Array.isArray(fileIds) || fileIds.length === 0) return [];
  const rows = await prisma.sale.groupBy({
    by: ['customerInfoNorm'],
    where: { uploadedFileId: { in: fileIds }, isHidden: false, customerInfoNorm: { not: null } },
    _count: { _all: true },
  });
  return rows
    .map(r => ({ value: r.customerInfoNorm, count: r._count._all, pharmacy: looksLikePharmacyInfo(r.customerInfoNorm) }))
    .sort((a, b) => (b.pharmacy - a.pharmacy) || (b.count - a.count))
    .slice(0, 300);
}

export async function remove(id) {
  await assertExists(id);
  return repo.deleteScientificRep(id);
}

// Resolve (and auto-create if missing) the ScientificRepresentative linked to a
// logged-in user account. The company-scoped branch of list() above does this
// find-or-create lazily whenever a manager browses the reps list — but a rep's
// very first login, before any manager has opened that page, would otherwise
// see empty targets/areas/items because no linked record exists yet.
export async function resolveMyRepId(userId) {
  return ensureLinkedRepId(userId);
}

// Returns areas for the currently logged-in scientific rep (by userId)
export async function getMyAreas(userId) {
  const repId = await resolveMyRepId(userId);
  if (!repId) return [];
  const rows = await prisma.scientificRepArea.findMany({
    where: { scientificRepId: repId },
    select: { area: { select: { id: true, name: true } } },
    orderBy: { area: { name: 'asc' } },
  });
  return rows.map(r => r.area);
}

export async function getMyCommercialReps(userId) {
  const repId = await resolveMyRepId(userId);
  if (!repId) return [];
  const rows = await prisma.scientificRepCommercial.findMany({
    where: { scientificRepId: repId },
    select: {
      commercialRep: {
        select: {
          id: true, name: true, phone: true, email: true, isActive: true,
          areas: { select: { area: { select: { id: true, name: true } } } },
          items: { select: { item: { select: { id: true, name: true } } } },
        },
      },
    },
    orderBy: { commercialRep: { name: 'asc' } },
  });
  return rows.map(r => r.commercialRep);
}

// Items found in sales rows of files shared with the currently logged-in
// scientific rep — either directly (UploadedFile.sharedWithRepId, the legacy
// per-rep share) or via the file-sharing UI used today (FileUserShare junction,
// keyed by the user's own account id) — what the rep should see in their
// read-only "الايتمات" tab, as opposed to the full company-wide item catalog.
// Full item projection so the rep's «الايتمات» cards can show catalog details
// (scientific name, dosage, price, message, image) and group by company — not
// just a bare id/name like the old shared-file-only listing did.
const REP_ITEM_SELECT = {
  id: true, name: true, scientificName: true, dosage: true, form: true,
  price: true, scientificMessage: true, imageUrl: true,
  companyId: true, company: { select: { id: true, name: true } },
  scientificCompanyId: true, scientificCompany: { select: { id: true, name: true } },
};

export async function getMySharedItems(userId) {
  const repId = await resolveMyRepId(userId);
  const [byRep, byUser, userCompanies, whitelistRows] = await Promise.all([
    repId ? prisma.uploadedFile.findMany({ where: { sharedWithRepId: repId }, select: { id: true } }) : [],
    prisma.fileUserShare.findMany({ where: { userId }, select: { fileId: true } }),
    // الشركة/الشركات العلمية المعيّنة للمندوب (UserCompanyAssignment) — نعرض كتالوجها
    userId ? prisma.userCompanyAssignment.findMany({ where: { userId }, select: { companyId: true } }) : [],
    // القائمة البيضاء التي حدّدها المشرف من تبويب «الايتمات» (UserItemAssignment):
    // إن وُجدت، يُقيَّد كتالوج الشركة بها؛ إن كانت فارغة يظهر كامل الكتالوج.
    userId ? prisma.userItemAssignment.findMany({ where: { userId }, select: { itemId: true } }) : [],
  ]);
  const fileIds       = [...new Set([...byRep.map(f => f.id), ...byUser.map(s => s.fileId)])];
  const sciCompanyIds = userCompanies.map(c => c.companyId);
  const itemWhitelist = new Set(whitelistRows.map(r => r.itemId));

  const [sharedRows, catalogItems] = await Promise.all([
    // (1) ايتمات ملفات المبيعات المشتركة معه
    fileIds.length ? prisma.sale.findMany({
      where: { uploadedFileId: { in: fileIds }, isHidden: false },
      select: { item: { select: REP_ITEM_SELECT } },
      distinct: ['itemId'],
    }) : [],
    // (2) كتالوج الشركة المعيّنة له (isTemp=false) — يظهر حتى لو لم تُشارَك ملفات
    sciCompanyIds.length ? prisma.item.findMany({
      where: { scientificCompanyId: { in: sciCompanyIds }, isTemp: false },
      select: REP_ITEM_SELECT,
    }) : [],
  ]);

  // قصْر كتالوج الشركة على القائمة البيضاء إن وُجدت (وإلا الكتالوج كامل)
  const scopedCatalog = itemWhitelist.size ? catalogItems.filter(i => itemWhitelist.has(i.id)) : catalogItems;

  // موحَّد مع /api/items: القائمة = كتالوج الشركة (مقيّداً بالقائمة البيضاء) ∪ ايتمات
  // ملفات المبيعات المشتركة معه (كل ما يعمل عليه فعلاً — حتى المؤقتة). الكتالوج فقط
  // يُقيَّد بالقائمة البيضاء، أما الملفات المشتركة فتُضاف كما هي.
  const seen = new Set();
  return [...scopedCatalog, ...sharedRows.map(r => r.item)]
    .filter(i => i && !seen.has(i.id) && (seen.add(i.id), true))
    .sort((a, b) => a.name.localeCompare(b.name));
}

// ─── Assignments ─────────────────────────────────────────────

/**
 * Assign areas by NAME (unknown names are rejected), then set.
 */
export async function assignAreasByName(id, areaNames, userId = null) {
  await assertExists(id);
  const areas = await Promise.all(areaNames.map(name => findOrCreateArea(name, userId)));
  const unknown = areaNames.filter((_, i) => !areas[i]);
  if (unknown.length) throw unknownAreaError(unknown);
  await repo.setAreas(id, areas.map(a => a.id));
  return getById(id);
}

/**
 * Re-derive each scientific rep's commercial reps from the data of the ACTIVE
 * file(s): a commercial rep is linked to a sci-rep iff they have at least one
 * sale OR return in any of the sci-rep's assigned areas within those files
 * (quantity-agnostic). Areas are matched by normalised name so spelling variants
 * collapse. Fully replaces the stored assignment with the area-derived set,
 * MINUS any commercial reps the company manager has manually excluded for that
 * sci-rep (see ScientificRepCommercialExclusion) — a manual removal stays in
 * effect across resyncs. Sci-reps with no assigned areas are left untouched.
 *
 * @param {number[]} fileIds - active uploaded file ids
 * @returns {{ updated: number }}
 */
// [1211] بطء الحفظ (2026-12-09): هذا النداء يأتي من App.tsx عند كل فتح للتطبيق ولكل مستخدم —
// 1542 نداءً بمتوسط 5.2 ثانية (أقصى 51) على المعالج الوحيد، فيبطئ ما يتزامن معه (حفظ اللكوديشن).
// الثقيل فيه استعلام أزواج (منطقة × مندوب) على مبيعات الملفات: يُخبَّأ ببصمة الملفات (عدد الصفوف +
// آخر رفعة) لمدة PAIRS_TTL_MS، والنداءات المتزامنة بنفس الملفات تنتظر نداءً واحداً.
const PAIRS_TTL_MS = 30 * 60_000;
const pairsCache = new Map(); // key → { at, fp, pairs }
const syncInflight = new Map(); // key → Promise
export function syncCommercialsByActiveFiles(fileIds) {
  if (!Array.isArray(fileIds) || fileIds.length === 0) return Promise.resolve({ updated: 0, reason: 'no-files' });
  const key = [...new Set(fileIds.map(Number))].sort((a, b) => a - b).join(',');
  if (syncInflight.has(key)) return syncInflight.get(key);
  const run = syncCommercialsByActiveFilesNow(fileIds, key).finally(() => syncInflight.delete(key));
  syncInflight.set(key, run);
  return run;
}

async function loadAreaRepPairs(derivableFiles, key) {
  const fp = derivableFiles.map(f => `${f.id}:${f.rowCount}:${f.mergeBatches?.[0]?.id ?? 0}`).join('|');
  const hit = pairsCache.get(key);
  if (hit && hit.fp === fp && Date.now() - hit.at < PAIRS_TTL_MS) return hit.pairs;
  const pairs = await prisma.sale.findMany({
    where: { uploadedFileId: { in: derivableFiles.map(f => f.id) }, isHidden: false }, // Sale.areaId is required → no null filter
    select: { areaId: true, representativeId: true },
    distinct: ['areaId', 'representativeId'],
  });
  if (pairsCache.size > 200) pairsCache.clear();
  pairsCache.set(key, { at: Date.now(), fp, pairs });
  return pairs;
}

async function syncCommercialsByActiveFilesNow(fileIds, key) {
  // ملفات ميركاتو مستثناة من الاشتقاق: «اسم المندوب» فيها مندوب علمي لا تجاري،
  // فاشتقاق روابط تجارية منها كان يربط المندوبين العلميين ببعضهم عبر تقاطع
  // المناطق — وهو تحديداً ما يجعل مبيعات مندوب تُحتسب لزميله في نفس المنطقة.
  const activeFiles = await prisma.uploadedFile.findMany({
    where:  { id: { in: fileIds } },
    select: { id: true, sourceSystem: true, rowCount: true, mergeBatches: { select: { id: true }, orderBy: { id: 'desc' }, take: 1 } },
    orderBy: { id: 'asc' },
  });
  const derivableFiles = activeFiles.filter(f => f.sourceSystem !== 'mercato');
  if (derivableFiles.length === 0) return { updated: 0, reason: 'mercato-only' };

  const reps = await prisma.scientificRepresentative.findMany({
    select: { id: true, areas: { select: { area: { select: { name: true } } } } },
  });

  // scientificRepId → Set(commercialRepId) manually excluded by a company manager
  const exclusionRows = await prisma.scientificRepCommercialExclusion.findMany({
    select: { scientificRepId: true, commercialRepId: true },
  });
  const exclusionsByRep = new Map();
  for (const e of exclusionRows) {
    if (!exclusionsByRep.has(e.scientificRepId)) exclusionsByRep.set(e.scientificRepId, new Set());
    exclusionsByRep.get(e.scientificRepId).add(e.commercialRepId);
  }

  // normalized area name → [areaId, …]
  const allAreas = await prisma.area.findMany({ select: { id: true, name: true } });
  const normToAreaIds = new Map();
  for (const a of allAreas) {
    const k = normalizeArabic(a.name);
    if (!k) continue;
    if (!normToAreaIds.has(k)) normToAreaIds.set(k, []);
    normToAreaIds.get(k).push(a.id);
  }

  // distinct (areaId, representativeId) appearing in the active files (sales + returns)
  const pairs = await loadAreaRepPairs(derivableFiles, key);
  const areaToReps = new Map(); // areaId → Set(repId)
  for (const p of pairs) {
    if (p.representativeId == null) continue;
    if (!areaToReps.has(p.areaId)) areaToReps.set(p.areaId, new Set());
    areaToReps.get(p.areaId).add(p.representativeId);
  }

  // الروابط الحالية — نكتب فقط ما تغيّر. كان كل فتح للتطبيق (من كل مستخدم) يحذف ويعيد
  // إنشاء روابط كل المندوبين واحداً واحداً (5–36 ثانية على المعالج الوحيد) حتى لو لم
  // يتغيّر شيء، وكل ذلك يُبطل مخابئ التقارير لكل المستخدمين.
  const currentRows = await prisma.scientificRepCommercial.findMany({
    select: { scientificRepId: true, commercialRepId: true },
  });
  const currentByRep = new Map();
  for (const c of currentRows) {
    if (!currentByRep.has(c.scientificRepId)) currentByRep.set(c.scientificRepId, new Set());
    currentByRep.get(c.scientificRepId).add(c.commercialRepId);
  }

  const toDelete = []; // { scientificRepId, commercialRepId }
  const toCreate = [];
  let updated = 0;
  for (const r of reps) {
    const assignedNorms = new Set(r.areas.map(a => normalizeArabic(a.area?.name)).filter(Boolean));
    if (assignedNorms.size === 0) continue; // can't derive without areas

    const repIds = new Set();
    for (const nrm of assignedNorms) {
      for (const aid of (normToAreaIds.get(nrm) || [])) {
        const set = areaToReps.get(aid);
        if (set) for (const rid of set) repIds.add(rid);
      }
    }

    const excluded = exclusionsByRep.get(r.id);
    if (excluded) for (const cid of excluded) repIds.delete(cid);

    const cur = currentByRep.get(r.id) ?? new Set();
    let changed = false;
    for (const cid of cur) if (!repIds.has(cid)) { toDelete.push({ scientificRepId: r.id, commercialRepId: cid }); changed = true; }
    for (const cid of repIds) if (!cur.has(cid)) { toCreate.push({ scientificRepId: r.id, commercialRepId: cid }); changed = true; }
    if (changed) updated++;
  }

  if (toDelete.length || toCreate.length) {
    await prisma.$transaction([
      ...(toDelete.length ? [prisma.scientificRepCommercial.deleteMany({ where: { OR: toDelete } })] : []),
      ...(toCreate.length ? [prisma.scientificRepCommercial.createMany({ data: toCreate, skipDuplicates: true })] : []),
    ]);
  }

  return { updated, added: toCreate.length, removed: toDelete.length };
}

/**
 * إضافة روابط مندوب-تجاري↔مندوب-علمي الناتجة عن صفوف مبيعات جديدة — بلا حذف
 * أي رابط قائم (خلافاً لـ syncCommercialsByActiveFiles الذي يعيد الحساب من
 * الصفر لقائمة ملفات بعينها).
 *
 * لماذا لا نستدعي syncCommercialsByActiveFiles مباشرة: «الملفات المفعّلة»
 * مفهوم في متصفح المستخدم فقط (localStorage)، لا يملك الخادم رؤية عليه. لو
 * أعدنا الحساب من صفر بملف واحد فقط لضاعت الروابط المشتقة من ملفات أخرى
 * مفعّلة حالياً في المتصفح. الإضافة فقط آمنة أياً كانت تلك المجموعة: كل
 * رابط نضيفه هنا صحيح بذاته (تقاطع منطقة فعلي)، فلا يمكن أن يُفسِد شيئاً.
 *
 * تُستدعى بعد إضافة مبيعات يدوية/فاتورة إلى ملف قد يكون مفعّلاً أصلاً — وهي
 * الحالة التي كانت تُفلِت من المزامنة تماماً لأن toggleFileActive (الذي
 * يُطلق المزامنة الكاملة في App.tsx) لا يتغيّر عند مجرّد إضافة صفوف لملف
 * نشط أصلاً.
 *
 * @param {{areaId:number, representativeId:number}[]} pairs
 * @returns {Promise<{added:number}>}
 */
export async function syncCommercialsForNewSales(pairs) {
  const clean = (pairs || []).filter(p => p?.areaId && p?.representativeId);
  if (clean.length === 0) return { added: 0 };

  const areaIds = [...new Set(clean.map(p => p.areaId))];
  const areas = await prisma.area.findMany({ where: { id: { in: areaIds } }, select: { id: true, name: true } });
  const areaNormById = new Map(areas.map(a => [a.id, normalizeArabic(a.name)]));

  const reps = await prisma.scientificRepresentative.findMany({
    select: { id: true, areas: { select: { area: { select: { name: true } } } } },
  });

  const exclusionRows = await prisma.scientificRepCommercialExclusion.findMany({
    select: { scientificRepId: true, commercialRepId: true },
  });
  const exclusionsByRep = new Map();
  for (const e of exclusionRows) {
    if (!exclusionsByRep.has(e.scientificRepId)) exclusionsByRep.set(e.scientificRepId, new Set());
    exclusionsByRep.get(e.scientificRepId).add(e.commercialRepId);
  }

  const toCreate = [];
  for (const sr of reps) {
    const assignedNorms = new Set(sr.areas.map(a => normalizeArabic(a.area?.name)).filter(Boolean));
    if (assignedNorms.size === 0) continue;
    const excluded = exclusionsByRep.get(sr.id);
    for (const pair of clean) {
      const norm = areaNormById.get(pair.areaId);
      if (!norm || !assignedNorms.has(norm)) continue;
      if (excluded?.has(pair.representativeId)) continue;
      toCreate.push({ scientificRepId: sr.id, commercialRepId: pair.representativeId });
    }
  }
  if (toCreate.length === 0) return { added: 0 };
  const result = await prisma.scientificRepCommercial.createMany({ data: toCreate, skipDuplicates: true });
  return { added: result.count };
}

/**
 * Assign items by NAME (creates if missing), then set.
 */
export async function assignItemsByName(id, itemNames, userId = null) {
  await assertExists(id);
  const items = await Promise.all(itemNames.map(name => findOrCreateItem(name, userId)));
  await repo.setItems(id, items.map(i => i.id));
  return getById(id);
}

/**
 * Assign companies by ID array.
 */
export async function assignCompanies(id, companyIds) {
  await assertExists(id);
  await repo.setCompanies(id, companyIds);
  return getById(id);
}

/**
 * Assign commercial reps by ID array.
 *
 * ربط المندوبين التجاريين تلقائي بالكامل: يُشتق من تقاطع مناطق المندوب العلمي
 * مع مبيعات الملف/الملفات المفعّلة (syncCommercialsByActiveFiles).
 *
 * لا نسجّل استثناءات دائمة عند إلغاء تأشير مندوب هنا. كان إلغاء التأشير يكتب
 * صفاً في ScientificRepCommercialExclusion يمنع إعادة ربطه إلى الأبد — بلا أي
 * واجهة لعرض تلك الاستثناءات أو إلغائها، فتختفي مبيعات مندوب تجاري من التقرير
 * بلا سبب ظاهر. لإخفاء مندوب نهائياً تُستعمل قائمة «الحجب» وهي ظاهرة وقابلة
 * للتراجع. أي إلغاء تأشير هنا يبقى سارياً حتى إعادة الاشتقاق التالية فقط.
 */
export async function assignCommercialReps(id, commercialRepIds) {
  await assertExists(id);
  const uniqueNew = [...new Set(commercialRepIds)];
  // نمسح أي استثناء قديم لهؤلاء كي لا تبقى بقايا تمنع الاشتقاق التلقائي
  await repo.setCommercialReps(id, uniqueNew, { newlyExcludedIds: [], reincludedIds: uniqueNew });
  return getById(id);
}

/**
 * Get the area IDs assigned to this scientific rep.
 * Returns null if none (= all areas).
 */
export async function getAssignedAreaIds(id) {
  const areas = await prisma.scientificRepArea.findMany({
    where: { scientificRepId: id },
    select: { areaId: true },
  });
  return areas.length ? areas.map(a => a.areaId) : null;
}

// ─── Globally-blocked commercial reps ────────────────────────
// A manager blocks commercial reps by name; their sales/returns are then hidden
// from every scientific-rep report (applied in resolveSciRepSales) while staying
// visible in the overall analysis. Scoped to the manager's own userId.

export async function listBlockedCommercials(userId) {
  return prisma.blockedCommercialRep.findMany({
    where: { userId },
    orderBy: { name: 'asc' },
    select: { id: true, name: true, enabled: true, createdAt: true },
  });
}

export async function addBlockedCommercial(userId, name) {
  // Idempotent: @@unique([userId, name]) — return the existing row if already blocked.
  // Re-adding a paused (enabled=false) name re-enables it, matching "أضِف هذا الاسم"
  // intent rather than silently no-op-ing on an invisible paused row.
  return prisma.blockedCommercialRep.upsert({
    where: { userId_name: { userId, name } },
    update: { enabled: true },
    create: { userId, name },
    select: { id: true, name: true, enabled: true, createdAt: true },
  });
}

export async function removeBlockedCommercial(userId, blockId) {
  // Scope the delete to the owner so one manager can't remove another's block.
  await prisma.blockedCommercialRep.deleteMany({ where: { id: blockId, userId } });
  return { ok: true };
}

// تعليق/استئناف حجب اسم مؤقتاً بلا حذفه من القائمة — يبقى محفوظاً ويمكن إعادة
// تفعيله لاحقاً بضغطة، بدل حذفه وكتابته من جديد إن احتاجه المستخدم لاحقاً في
// ملف آخر بينما يريد إظهاره الآن.
export async function setBlockedCommercialEnabled(userId, blockId, enabled) {
  await prisma.blockedCommercialRep.updateMany({ where: { id: blockId, userId }, data: { enabled: !!enabled } });
  return { ok: true };
}

// ─── Master on/off switch for a manager's whole block feature ─────────────────
// When disabled, the block lists are kept but not applied (every consumer filters
// blocked rows only for owners whose `blockingEnabled` is true).
export async function getBlockingEnabled(userId) {
  const u = await prisma.user.findUnique({ where: { id: userId }, select: { blockingEnabled: true } });
  return u?.blockingEnabled ?? true;
}

export async function setBlockingEnabled(userId, enabled) {
  await prisma.user.update({ where: { id: userId }, data: { blockingEnabled: !!enabled } });
  return { enabled: !!enabled };
}

// ─── Master on/off switch: exclude warehouse (مذخر) sales/returns from sci-rep reports ──
// Independent of the block-lists feature above — no names to manage, just a flag
// read directly off the viewer's own account (see resolveSciRepSales/isWarehouseSaleRow).
// الإعداد يُقرأ مرة لكل مندوب في التقرير (تقرير مجموعة = عشرات المندوبين) — مذكّرة قصيرة
// لكل حساب، تُمسح فور الحفظ.
const _exWhMemo = new Map(); // userId -> { at, cfg }
const EX_WH_MEMO_MS = 15 * 1000;
const companyKey = (name) => normalizeArabic(String(name ?? '')).toLowerCase().trim();
// خيار «المسوقين» في نطاق الاستبعاد — المسوّق لا ينتمي لأي شركة (تُسند له كل شركات المكتب
// للعمل فقط)، فلا يُطابَق باسم شركة بل بهذا الخيار وحده.
export const WH_SCOPE_MARKETERS = '__marketers__';

/** @returns {Promise<{ enabled: boolean, companies: string[] }>} companies فارغة = كل الشركات */
export async function getExcludeWarehouseConfig(userId) {
  const m = _exWhMemo.get(userId);
  if (m && Date.now() - m.at < EX_WH_MEMO_MS) return m.cfg;
  const u = await prisma.user.findUnique({ where: { id: userId }, select: { excludeWarehouseSales: true, excludeWarehouseCompanies: true } });
  const cfg = { enabled: u?.excludeWarehouseSales ?? true, companies: u?.excludeWarehouseCompanies ?? [] };
  _exWhMemo.set(userId, { at: Date.now(), cfg });
  return cfg;
}

/**
 * الشركات الرئيسية لمدراء الشركات (UserCompanyAssignment.isPrimary) — لقائمة نطاق
 * استبعاد المذاخر. شركات المندوبين (ScientificRepCompany) تضم شركات فرعية/قديمة لا
 * يملكها أي مدير (ALFURAT، savvy pharma…) فلا تُعرض. مقيّدة بمكتب المُشاهِد إن كان له مكتب.
 */
export async function listManagersPrimaryCompanies(userId) {
  const viewer = await prisma.user.findUnique({ where: { id: userId }, select: { officeId: true } });
  const rows = await prisma.userCompanyAssignment.findMany({
    where: {
      isPrimary: true,
      user: { role: 'company_manager', isActive: true, ...(viewer?.officeId ? { officeId: viewer.officeId } : {}) },
    },
    select: {
      userId: true,
      company: { select: { name: true } },
      user: { select: { username: true, linkedRep: { select: { repKind: true } } } },
    },
  });
  // مدير المسوقين/حسابات الفارمسي تُعلَّم كل شركاتها «رئيسية» (admin-users applyRepKind،
  // province-seats) — ليست شركة مدير. المدير الحقيقي له شركة رئيسية واحدة فقط.
  const perUser = new Map();
  for (const r of rows) {
    if (r.user?.linkedRep?.repKind === PHARMACY_KIND) continue;
    if (!perUser.has(r.userId)) perUser.set(r.userId, []);
    perUser.get(r.userId).push(r);
  }
  const seen = new Map(); // key -> { name, users[] }
  for (const list of perUser.values()) {
    if (list.length !== 1) continue;
    const n = list[0].company?.name?.trim();
    if (!n) continue;
    const k = companyKey(n);
    if (!seen.has(k)) seen.set(k, { name: n, users: [] });
    seen.get(k).users.push(list[0].user?.username);
  }
  return [...seen.values()].map(v => v.name);
}

export async function getExcludeWarehouseSales(userId) {
  return (await getExcludeWarehouseConfig(userId)).enabled;
}

/** أسماء شركات سجل المندوب العلمي نفسه (ScientificRepCompany → Company القديم، أو rep.company). */
function repCompanyKeys(rep) {
  const names = (rep?.companies ?? []).map(c => c.company?.name).filter(Boolean);
  if (!names.length && rep?.company) names.push(rep.company);
  return names.map(companyKey).filter(Boolean);
}

// شركات حساب المستخدم المربوط بالمندوب (UserCompanyAssignment الرئيسية → ScientificCompany)
// + شركة فريق المحافظة. هذه هي الأسماء التي تُجمِّع بها صفحة «المندوبون العلميون» وتعرضها
// قائمة نطاق الاستبعاد (شركات المدراء الرئيسية) — بدونها لا يطابق اختيار «humanis» مثلاً أي
// مندوب لأن جدول ScientificRepCompany يشير لموديل Company القديم بأسماء مختلفة.
const _repUserCoMemo = new Map(); // repId -> { at, keys }
const REP_USER_CO_MEMO_MS = 60 * 1000;
async function repUserCompanyKeysMap(repIds) {
  const out = new Map();
  const missing = [];
  for (const id of repIds) {
    const m = _repUserCoMemo.get(id);
    if (m && Date.now() - m.at < REP_USER_CO_MEMO_MS) out.set(id, m.keys); else missing.push(id);
  }
  if (missing.length) {
    const users = await prisma.user.findMany({
      where: { linkedRepId: { in: missing } },
      select: {
        linkedRepId: true,
        companyAssignments: { where: { isPrimary: true }, select: { company: { select: { name: true } } } },
        provinceRepAssignments: { where: { isActive: true }, select: { company: { select: { name: true } } } },
      },
    }).catch(() => []);
    const acc = new Map(missing.map(id => [id, new Set()]));
    for (const u of users) {
      const set = acc.get(u.linkedRepId);
      if (!set) continue;
      for (const a of u.companyAssignments ?? []) if (a.company?.name) set.add(companyKey(a.company.name));
      for (const a of u.provinceRepAssignments ?? []) if (a.company?.name) set.add(companyKey(a.company.name));
    }
    for (const [id, set] of acc) {
      const keys = [...set].filter(Boolean);
      _repUserCoMemo.set(id, { at: Date.now(), keys });
      out.set(id, keys);
    }
    if (_repUserCoMemo.size > 2000) _repUserCoMemo.clear();
  }
  return out;
}

/** هل يقع المندوب ضمن نطاق الشركات المختار؟ (شركات سجله ∪ شركات حسابه وفريق محافظته) */
async function repInWarehouseScope(rep, scope) {
  if (repCompanyKeys(rep).some(k => scope.has(k))) return true;
  if (!rep?.id) return false;
  const keys = (await repUserCompanyKeysMap([rep.id])).get(rep.id) ?? [];
  return keys.some(k => scope.has(k));
}

/** هل يُستبعد مبيع المذاخر من تقرير هذا المندوب لهذا المُشاهِد؟ */
async function excludeWarehouseForRep(viewerId, rep) {
  if (!viewerId) return true;
  const cfg = await getExcludeWarehouseConfig(viewerId);
  if (!cfg.enabled) return false;
  if (!cfg.companies.length) return true;
  const scope = new Set(cfg.companies.map(companyKey));
  if (isPharmacyRep(rep)) return scope.has(WH_SCOPE_MARKETERS);
  return repInWarehouseScope(rep, scope);
}

export async function setExcludeWarehouseSales(userId, enabled, companies) {
  const data = { excludeWarehouseSales: !!enabled };
  if (Array.isArray(companies)) {
    const seen = new Set();
    data.excludeWarehouseCompanies = companies
      .map(c => String(c ?? '').trim()).filter(Boolean)
      .filter(c => { const k = companyKey(c); if (seen.has(k)) return false; seen.add(k); return true; })
      .slice(0, 200);
  }
  const u = await prisma.user.update({ where: { id: userId }, data, select: { excludeWarehouseSales: true, excludeWarehouseCompanies: true } });
  _exWhMemo.delete(userId);
  return { enabled: u.excludeWarehouseSales, companies: u.excludeWarehouseCompanies };
}

// isWarehouseSaleRow انتقلت إلى lib/orderKey.js (مُعاد تصديرها هنا كي لا ينكسر
// أي مستورد قائم) — نفس الفحص الحرفي بلا تغيير، وأصبحت مصدراً مشتركاً بعد أن
// احتاجه أيضاً تبويب «مذاخر بغداد» في reports.routes.js.
export { isWarehouseSaleRow };

/**
 * توسّع مالكي الملفات إلى كل من يشاركهم تعيين شركة (UserCompanyAssignment).
 * مدير المكتب (office_manager) يشرف على عدة حسابات مدراء شركات، وكل حساب
 * يرفع ملفاته الخاصة به (UploadedFile.userId هو حساب مدير الشركة، لا حساب
 * مدير المكتب) — فحجبٌ يضيفه مدير المكتب يُخزَّن بحسابه هو، ولن يطابق أبداً
 * `userId` مالكِ الملف الفعلي بلا هذا التوسيع، فيبقى الحجب محفوظاً بلا أي أثر
 * على التقارير. التوسيع باتجاهين: كل من يشارك شركة مع أيٍّ من مالكي الملفات
 * (سواء كان هو المدير الأعلى أو زميلاً آخر بنفس الشركة) يدخل ضمن نطاق مطابقة
 * الحجب أدناه.
 * @param {number[]} ownerIds
 * @returns {Promise<number[]>}
 */
export async function expandOwnerIdsByCompany(ownerIds) {
  if (!Array.isArray(ownerIds) || ownerIds.length === 0) return ownerIds ?? [];
  const companyRows = await prisma.userCompanyAssignment.findMany({
    where: { userId: { in: ownerIds } },
    select: { companyId: true },
  });
  const companyIds = [...new Set(companyRows.map(r => r.companyId))];
  if (companyIds.length === 0) return ownerIds;
  const teammateRows = await prisma.userCompanyAssignment.findMany({
    where: { companyId: { in: companyIds } },
    select: { userId: true },
  });
  return [...new Set([...ownerIds, ...teammateRows.map(r => r.userId)])];
}

// ─── Globally-blocked areas / items ───────────────────────────
// Same idea as blocked commercial reps, but for whole areas or items: any sale/
// return in a blocked area (or of a blocked item) is hidden from every
// scientific-rep report, regardless of which commercial rep made it.
const BLOCK_MODELS = {
  area: prisma.blockedArea,
  item: prisma.blockedItem,
  pharmacy: prisma.blockedPharmacy,
  customerInfo: prisma.blockedCustomerInfoName,
};

function blockModel(kind) {
  const model = BLOCK_MODELS[kind];
  if (!model) throw new AppError(`Unknown block kind: ${kind}`, 400, 'BAD_REQUEST');
  return model;
}

export async function listBlockedEntities(kind, userId) {
  return blockModel(kind).findMany({
    where: { userId },
    orderBy: { name: 'asc' },
    select: { id: true, name: true, enabled: true, createdAt: true },
  });
}

export async function addBlockedEntity(kind, userId, name) {
  // إعادة إضافة اسم مُعلَّق (enabled=false) تُعيد تفعيله بدل تجاهل الطلب صامتاً.
  return blockModel(kind).upsert({
    where: { userId_name: { userId, name } },
    update: { enabled: true },
    create: { userId, name },
    select: { id: true, name: true, enabled: true, createdAt: true },
  });
}

export async function removeBlockedEntity(kind, userId, blockId) {
  await blockModel(kind).deleteMany({ where: { id: blockId, userId } });
  return { ok: true };
}

// تعليق/استئناف مؤقت بلا حذف — راجع setBlockedCommercialEnabled أعلاه لنفس المنطق.
export async function setBlockedEntityEnabled(kind, userId, blockId, enabled) {
  await blockModel(kind).updateMany({ where: { id: blockId, userId }, data: { enabled: !!enabled } });
  return { ok: true };
}

// ─── حجب جزئي: منطقة محددة لمندوب تجاري محدد ───────────────────────────────
// نموذج مختلف عن BLOCK_MODELS (مفتاحان لا واحد)، فدوال مستقلة بدل توسيع
// blockModel(). commercialRepName/areaName نص حر يُطابَق بالاسم المطبَّع وقت
// التطبيق (resolveSciRepSales)، تماماً كبقية أنواع الحجب.
export async function listBlockedRepAreas(userId) {
  return prisma.blockedRepArea.findMany({
    where: { userId },
    orderBy: [{ commercialRepName: 'asc' }, { areaName: 'asc' }],
    select: { id: true, commercialRepName: true, areaName: true, enabled: true, createdAt: true },
  });
}

export async function addBlockedRepArea(userId, commercialRepName, areaName) {
  return prisma.blockedRepArea.upsert({
    where: { userId_commercialRepName_areaName: { userId, commercialRepName, areaName } },
    update: { enabled: true },
    create: { userId, commercialRepName, areaName },
    select: { id: true, commercialRepName: true, areaName: true, enabled: true, createdAt: true },
  });
}

export async function removeBlockedRepArea(userId, blockId) {
  await prisma.blockedRepArea.deleteMany({ where: { id: blockId, userId } });
  return { ok: true };
}

export async function setBlockedRepAreaEnabled(userId, blockId, enabled) {
  await prisma.blockedRepArea.updateMany({ where: { id: blockId, userId }, data: { enabled: !!enabled } });
  return { ok: true };
}

// ─── حجب جزئي: آيتم محدد مرتبط باسم معيّن داخل «معلومات الزبون» ───────────────
// نفس فكرة حجب (مندوب × منطقة) أعلاه لكن (اسم معلومات الزبون × آيتم). نموذج
// مستقل عن BLOCK_MODELS لنفس السبب (مفتاحان لا واحد).
export async function listBlockedCustomerInfoItems(userId) {
  return prisma.blockedCustomerInfoItem.findMany({
    where: { userId },
    orderBy: [{ customerInfoName: 'asc' }, { itemName: 'asc' }],
    select: { id: true, customerInfoName: true, itemName: true, enabled: true, createdAt: true },
  });
}

export async function addBlockedCustomerInfoItem(userId, customerInfoName, itemName) {
  return prisma.blockedCustomerInfoItem.upsert({
    where: { userId_customerInfoName_itemName: { userId, customerInfoName, itemName } },
    update: { enabled: true },
    create: { userId, customerInfoName, itemName },
    select: { id: true, customerInfoName: true, itemName: true, enabled: true, createdAt: true },
  });
}

export async function removeBlockedCustomerInfoItem(userId, blockId) {
  await prisma.blockedCustomerInfoItem.deleteMany({ where: { id: blockId, userId } });
  return { ok: true };
}

export async function setBlockedCustomerInfoItemEnabled(userId, blockId, enabled) {
  await prisma.blockedCustomerInfoItem.updateMany({ where: { id: blockId, userId }, data: { enabled: !!enabled } });
  return { ok: true };
}

// ─── Report ──────────────────────────────────────────────────

/**
 * Resolve which raw Sale rows belong to a scientific rep: commercial-rep
 * expansion, area/item assignment, shared-file detection, and cross-file
 * dedup. `select` lets callers fetch only the Prisma fields they need.
 *
 * Shared by getReport() (aggregated summary) and getRawSalesForExport()
 * (full-row export) so the two can never drift out of sync — the export
 * endpoint used to re-implement a simplified version of this filter
 * (missing the commercial-rep name expansion, the name-match fallback, and
 * Arabic-normalized area matching), which made its totals come out lower
 * than the report's.
 */
/**
 * نطاق ايتمات مندوب علمي — مصدر واحد يخدم تقرير المبيعات وصفحة التارگت.
 *
 * كان التارگت يقرأ ScientificRepItem وحده، فإن كان فارغاً يعرض كل ايتمات
 * المكتب — بينما التقرير يحسب على ايتمات المستخدم المعيّنة. فتظهر أهداف
 * لايتمات لا تُحتسب مبيعاتها أصلاً ويبقى إنجازها صفراً أبداً.
 *
 * القاعدة: ScientificRepItem ∩ ايتمات المستخدم المرتبط. أيّهما فارغ يحكم
 * الآخر وحده، وإن كانا فارغين فلا تقييد (null = كل الايتمات).
 *
 * @returns {Promise<{ itemIds: number[]|null, itemLinks: Array }>} itemIds=null → بلا تقييد
 */
export async function resolveSciRepItemIds(id, repUsersArg = null) {
  const repUsers = repUsersArg ?? await usersOfRep(id);

  const itemLinks = await repItemLinks(id);
  let itemIds = null;
  if (itemLinks.length) {
    // Always keep the directly-linked item IDs; also expand by name.
    const directItemIds = itemLinks.map(l => l.itemId);
    const itemNames = itemLinks.map(l => l.item.name);
    // نفس مطابقة الاسم الحرفية (name IN …) من الكتالوج المحمَّل مرة (refItems) بدل استعلام لكل مندوب.
    const nameSet = new Set(itemNames);
    const allMatchingItems = (await refItems()).filter(i => nameSet.has(i.name));
    itemIds = [...new Set([...directItemIds, ...allMatchingItems.map(i => i.id)])];
  }

  if (repUsers.length) {
    const perUserIds = await Promise.all(repUsers.map(u => resolveEffectiveItemIds(u.id)));
    const union = perUserIds.some(x => x === null) ? null : [...new Set(perUserIds.flat())];
    if (union) {
      const allowed = new Set(union);
      itemIds = itemIds ? itemIds.filter(id => allowed.has(id)) : union;
    }
  }
  // مندوب بلا أي تحديد ايتمات = ايتمات مدير شركته (طلب صريح 2026-12-05). سابقاً كانت القائمة
  // الفارغة تعني «كل ايتمات النظام»، فظهرت في «humanis — كل من تحتها» ايتمات deva/AROMA التي
  // باعها تجاريّو مناطق المندوب أو سُجّلت باسمه في ميركاتو. المسوقون مستثنون (لا شركة لهم).
  if (itemIds === null && repUsers.length && !(await isPharmacyRepId(id))) {
    itemIds = await companyManagerItemIds(repUsers.map(u => u.id));
  }
  return { itemIds, itemLinks };
}

const isPharmacyRepId = async (repId) => (await repHead(repId))?.repKind === PHARMACY_KIND;

/**
 * ايتمات «مدير الشركة» لحسابات مندوب (null = لا مدير أو مديره بلا ايتمات → بلا قيد كما كان).
 * المدير: أقرب company_manager في سلسلة المدراء (مندوب ← تيم ليدر ← مدير الشركة)، وإلا مدير
 * الشركة الرئيسية للمندوب في مكتبه. مدير المسوقين ليس مدير شركة (كما في loadOfficeTeams).
 */
function companyManagerItemIds(userIds) {
  return versionMemo(`repMgrItems|${idsKey(userIds)}`, async () => {
    const { byId } = await refUsers();
    const isCompanyMgr = (u) => !!u && u.role === 'company_manager' && u.isActive && u.linkedRep?.repKind !== PHARMACY_KIND;
    let managerIds = [];
    const seen = new Set(userIds);
    let frontier = [...userIds];
    for (let depth = 0; depth < 5 && frontier.length && !managerIds.length; depth++) {
      const ups = [...new Set(frontier.flatMap(uid => byId.get(uid)?.managerIds ?? []))].filter(mid => !seen.has(mid));
      ups.forEach(mid => seen.add(mid));
      if (!ups.length) break;
      managerIds = ups.filter(mid => isCompanyMgr(byId.get(mid)));
      frontier = ups;
    }
    if (!managerIds.length) {
      const primaryOf = (u) => u.companyAssignments.filter(a => a.isPrimary).map(a => a.companyId);
      const users = userIds.map(uid => byId.get(uid)).filter(Boolean);
      const officeIds = new Set(users.map(u => u.officeId).filter(o => o != null));
      const companyIds = new Set(users.flatMap(primaryOf));
      managerIds = [...byId.values()].filter(u => isCompanyMgr(u) && officeIds.has(u.officeId) && primaryOf(u).some(c => companyIds.has(c))).map(u => u.id);
    }
    if (!managerIds.length) return null;
    const lists = (await Promise.all(managerIds.map(mid => resolveEffectiveItemIds(mid)))).filter(Boolean);
    const ids = [...new Set(lists.flat())];
    return ids.length ? ids : null;
  }).then(ids => (ids ? [...ids] : null));
}
/**
 * سجلات الايتمات ضمن نطاق المندوب — لصفحة التارگت الشهري.
 * الايتمات المؤقتة مستبعدة: ليست ايتمات كتالوج ولا يُوضع لها هدف.
 */
export async function getSciRepEffectiveItems(id, viewerId = null) {
  let { itemIds } = await resolveSciRepItemIds(id);
  // مدير مندوب مشترك يرى ويعيّن تارگت ايتماته هو.
  const sharedItems = await sharedRepItemsForViewer(id, viewerId);
  if (sharedItems) itemIds = (itemIds ?? [...sharedItems]).filter(itemId => sharedItems.has(itemId));
  const where = itemIds ? { id: { in: itemIds }, isTemp: false } : { isTemp: false };
  const items = await prisma.item.findMany({
    where, select: { id: true, name: true }, orderBy: { name: 'asc' },
  });
  return { items, restricted: itemIds !== null };
}
// المطابقة النصّية لأسماء المندوبين (تطبيع/نواة/درجة تشابه/فهرسة) تعيش في
// server/lib/repNameMatch.js — منطق نقيّ بلا قاعدة بيانات له اختبار مستقل
// (scripts/test-rep-name-match.mjs). يُعاد تصديرها هنا لأن مستهلكيها الحاليين
// يستوردونها من هذه الخدمة.
export { normalizeRepName, repNameScore, repCoreName } from '../../lib/repNameMatch.js';
import { normalizeRepName, buildRepIndex, matchRepName, repCoreKey, repTightKey, repCoreName, repNameScore } from '../../lib/repNameMatch.js';
import { auditRepNames, findFormerNames } from '../../lib/repNameAudit.js';
import { buildProvinceLookup, provinceFromText, matchProvinceName, extractRawColumnValue, PROVINCE_COLUMN_ALIASES } from '../../lib/provinces.js';

/** لا مسوّق نشط آخر بنفس نواة الاسم — شرط مطابقة النواة في ملف المسوقين. */
async function isUniquePharmacyName(rep) {
  const key = repCoreKey(rep.name);
  if (!key) return false;
  const reps = await versionMemo('ref:activeMarketers', () => prisma.scientificRepresentative.findMany({ where: { repKind: PHARMACY_KIND, isActive: true }, select: { id: true, name: true } }));
  return !reps.some(r => r.id !== rep.id && repCoreKey(r.name) === key);
}

/**
 * يصنّف قائمة أسماء حرة (من أي مصدر — ملف ميركاتو، ملف زيارات مستوردة…) مقابل
 * سجلات المندوبين العلميين لهذا المستخدم. قراءة فقط — لا يُنشئ ولا يربط شيئاً.
 * هذا هو المحرّك المشترك خلف كل ميزات "مطابقة اسم المندوب" في التطبيق؛ رابط
 * يؤكّده المستخدم مرة (SciRepNameLink) يُطبَّق تلقائياً في كل مكان لاحقاً —
 * ميركاتو أو استيراد الزيارات أو أي مصدر مستقبلي — لأنه نفس السؤال بالضبط:
 * "هل هذا النص الحر يقصد المندوب فلان؟".
 *
 * النطاق: مندوبو هذا المدير فقط (نفس ما تُرجعه list لهذا المستخدم). الأسماء التي
 * لا تشبه أياً منهم تُعدّ خارج نطاقه ولا يُسأل عنها إطلاقاً.
 *
 * التصنيف:
 *   linked → سبق أن أكّده المستخدم (أو استبعده) فلا يُسأل عنه
 *   exact  → تطابق تام بعد التطبيع → يُربط تلقائياً بلا سؤال
 *   ask    → مرشّحون متشابهون لكن بلا قطع → يُعرض للتأكيد (هذا وحده ما يُسأل عنه)
 *   none   → لا يشبه أياً من مندوبي المدير → خارج النطاق، للعلم فقط
 *
 * @param {string[]} names أسماء حرة (تُنظَّف وتُفرَّد داخلياً)
 * @param {object|null} user
 * @returns {Promise<{pending, resolved, unrelated, reps}>}
 */
export async function classifyRepNamesForUser(names, user = null) {
  const uniqueNames = [...new Set((names || []).map(n => String(n ?? '').trim()).filter(Boolean))];
  if (uniqueNames.length === 0) return { pending: [], resolved: [], unrelated: [], reps: [] };

  // سجلات المندوبين العلميين كما يراها هذا المستخدم (نفس نطاق صفحة المندوبين)
  const repList = await list({}, user ?? null, {});
  // الشركة جزء من هوية المرشَّح لا زينة: نفس الشخص قد يملك حساباً لكل شركة في
  // المكتب بنفس الاسم تماماً، فبدونها يختار المستخدم بين خيارين متطابقين نصّاً.
  const reps = repList
    .map(r => ({ id: r.id, name: r.name, company: r.company ?? null }))
    .filter(r => Number.isInteger(r.id) && r.name);

  const userId = user?.id ?? null;
  // نطاق القرارات المحفوظة = المستخدم وزملاؤه في نفس الشركات/المكتب، لا هو وحده.
  // السبب: نسبة المبيعات تقرأ SciRepNameLink بـ scientificRepId فقط بلا userId
  // (resolveSciRepSales أدناه)، أي أن قرار أي زميل مُطبَّق فعلاً على تقارير الجميع.
  // حصر «لا تسألني ثانيةً» بصاحب القرار وحده كان يجعل كل حساب في المكتب يُسأل من
  // جديد عن أسماء حسمها زميله — فيتكرّر السؤال عند كل رفع/فتح لملف ميركاتو رغم أن
  // المبيعات محسوبة أصلاً بذلك القرار.
  const scopeIds = userId ? await repLinkScopeIds(userId) : [];
  const linkRows = scopeIds.length > 0
    ? await prisma.sciRepNameLink.findMany({
        where:  { userId: { in: scopeIds } },
        select: {
          userId: true, fromKey: true, scientificRepId: true,
          scientificRep: { select: { id: true, name: true } },
          user:          { select: { displayName: true, username: true } },
        },
        orderBy: { id: 'desc' }, // الأحدث أولاً عند تساوي الأولوية
      })
    : [];
  // عند تعدّد قرارات الزملاء لنفس الاسم: قرار المستخدم نفسه أولاً، ثم ربطٌ فعلي
  // بمندوب، ثم «ليس أحد مندوبينا» — كي لا يُسقط تجاهلُ زميلٍ مندوباً حقيقياً.
  const linkRank = l => (l.userId === userId ? 2 : 0) + (l.scientificRepId != null ? 1 : 0);
  const linkByKey = new Map();
  for (const l of linkRows) {
    const cur = linkByKey.get(l.fromKey);
    if (!cur || linkRank(l) > linkRank(cur)) linkByKey.set(l.fromKey, l);
  }
  const index = buildRepIndex(reps);

  const entries = uniqueNames.map(raw => {
    const key = normalizeRepName(raw);
    const link = linkByKey.get(key);
    if (link) {
      return {
        raw, key, status: 'linked',
        rep: link.scientificRep ? { id: link.scientificRep.id, name: link.scientificRep.name } : null,
        // اسم من حسم هذا الاسم إن كان زميلاً — ليعرف المستخدم لماذا لم يُسأل عنه
        by: link.userId === userId ? null : (link.user?.displayName || link.user?.username || null),
        suggestions: [],
      };
    }
    const { status, rep, suggestions } = matchRepName(raw, index);
    return { raw, key, status, rep, suggestions };
  });

  const byName = (a, b) => a.raw.localeCompare(b.raw, 'ar');
  return {
    // ما يحتاج قرار المستخدم فعلاً — وهو وحده ما تعرضه النافذة للسؤال
    pending:   entries.filter(e => e.status === 'ask').sort(byName),
    // محسوم مسبقاً: تطابق تام أو قرار محفوظ
    resolved:  entries.filter(e => e.status === 'linked' || e.status === 'exact').sort(byName),
    // خارج نطاق مندوبي هذا المدير — تُعرض كعدد فقط، بلا سؤال
    unrelated: entries.filter(e => e.status === 'none').map(e => ({ raw: e.raw, key: e.key })).sort(byName),
    reps,
    // مندوبون لهم اسم ملف مربوط مسبقاً (قرار محفوظ في النطاق) — لتصفية قائمة الاختيار
    linkedRepIds: [...new Set(linkRows.map(l => l.scientificRepId).filter(Number.isInteger))],
    // نفس الروابط بمفاتيحها — ليصفّي كل مستهلك بمصدره (دوفايد ≠ ميركاتو)
    repLinks: linkRows.filter(l => Number.isInteger(l.scientificRepId)).map(l => ({ repId: l.scientificRepId, key: l.fromKey })),
  };
}

/**
 * يفحص أسماء المندوبين الواردة في ملفات ميركاتو المفعّلة — غلاف رقيق فوق
 * classifyRepNamesForUser يستخرج الأسماء من صفوف المبيعات أولاً.
 * @param {{ fileIds:number[]|null, user:object }} opts
 */
export async function checkMercatoRepNames({ fileIds = null, user = null, canResolve = true } = {}) {
  const EMPTY = { pending: [], resolved: [], unrelated: [], mercatoFileCount: 0, reps: [], readOnly: !canResolve };
  const ids = Array.isArray(fileIds) ? fileIds.filter(Number.isInteger) : [];
  if (ids.length === 0) return EMPTY;

  // نقتصر على ملفات ميركاتو: في ملفات المكتب «اسم المندوب» مندوب تجاري لا علمي.
  const files = await prisma.uploadedFile.findMany({
    where:  { id: { in: ids } },
    select: { id: true, sourceSystem: true },
  });
  const mercatoIds = files.filter(f => f.sourceSystem === 'mercato').map(f => f.id);
  if (mercatoIds.length === 0) return EMPTY;

  // أسماء المندوبين الفعلية داخل تلك الملفات
  const groups = await prisma.sale.groupBy({
    by: ['representativeId'],
    where: { uploadedFileId: { in: mercatoIds }, isHidden: false },
    _count: { _all: true },
  });
  const medReps = await prisma.medicalRepresentative.findMany({
    where: { id: { in: groups.map(g => g.representativeId).filter(Number.isInteger) } }, select: { id: true, name: true },
  });
  const countById = new Map(groups.map(g => [g.representativeId, g._count._all]));
  // اسم واحد لكل مفتاح مطبَّع («أحمد» و«احمد» ربطهما واحد) مع عدد صفوفه
  const nameByKey = new Map();
  for (const m of medReps) {
    const raw = String(m.name ?? '').trim();
    const key = normalizeRepName(raw);
    if (!key) continue;
    const cur = nameByKey.get(key);
    if (cur) cur.rows += countById.get(m.id) ?? 0;
    else nameByKey.set(key, { raw, key, rows: countById.get(m.id) ?? 0 });
  }
  const names = [...nameByKey.values()];
  const fileNames = names.map(n => n.raw);

  const classified = await classifyRepNamesForUser(fileNames, user);

  // غير موظف المكتب (lib/repNameResolver.js): عرض المحسوم فقط — لا أسئلة، لا
  // نسب يدوي، ولا حفظ تلقائي باسمه.
  if (!canResolve) {
    return { ...classified, pending: [], unrelated: [], reps: [], suspicious: [], unlinked: [], fileNames: [], mercatoFileCount: mercatoIds.length, readOnly: true };
  }

  // قائمة النسب اليدوي أوسع من مندوبي المستخدم: الحساب الجديد الذي لم يُعيَّن تحت
  // مديره بعد يغيب عن list() فيُصنَّف اسمه «لا يخصّ مندوبيك» بلا طريقة لنسبه.
  // الأسماء غير المطابَقة تحمل مرشّحيها من هذه القائمة الأوسع كاقتراح لا كحسم.
  const pickerReps = await repNameLinkOptions(user, classified.reps);
  const wideIndex = buildRepIndex(pickerReps);

  // «تطابق تام» بنواة الاسم (الحساب «عبدالله عمر/ كرخ ph» والملف «عبدالله عمر»)
  // يُحسم هنا، لكن نسبة مبيعات ميركاتو (resolveSciRepSales) تقارن بالاسم الكامل
  // المطبَّع لسجل المندوب + الروابط المحفوظة فقط — فكان يظهر «تطابق تام» بلا أي
  // مبيعة منسوبة. نحفظه رابطاً كما لو أكّده المستخدم.
  const coreExact = classified.resolved.filter(e => e.status === 'exact' && e.rep);
  if (user?.id && coreExact.length > 0) {
    const sciReps = await prisma.scientificRepresentative.findMany({
      where: { id: { in: [...new Set(coreExact.map(e => e.rep.id))] } }, select: { id: true, name: true },
    });
    const fullKeyById = new Map(sciReps.map(r => [r.id, normalizeRepName(r.name)]));
    const candidates = coreExact.filter(e => fullKeyById.get(e.rep.id) !== e.key);
    // شخص آخر في المكتب (خارج مندوبي المستخدم) بنفس الاسم ← سؤال لا ربط تلقائي: كان يُربط
    // بمن في فريق المستخدم وحده فتذهب مبيعات أحدهما للآخر.
    const toLink = [], ambiguous = new Set();
    for (const e of candidates) {
      const twins = [...new Map([...(wideIndex.byCore.get(repCoreKey(e.raw)) ?? []), ...(wideIndex.byTight.get(repTightKey(e.raw)) ?? [])].map(r => [r.id, r])).values()];
      if (twins.some(r => r.id !== e.rep.id)) {
        ambiguous.add(e.key);
        classified.pending.push({ ...e, status: 'ask', rep: null, suggestions: twins.slice(0, 5).map(r => ({ id: r.id, name: r.name, company: r.company ?? null, score: 1 })) });
      } else toLink.push(e);
    }
    if (ambiguous.size) classified.resolved = classified.resolved.filter(e => !ambiguous.has(e.key));
    if (toLink.length > 0) await saveRepNameLinks(user.id, toLink.map(e => ({ fromName: e.raw, scientificRepId: e.rep.id })));
  }

  const unrelated = classified.unrelated.map(u => {
    const m = matchRepName(u.raw, wideIndex);
    const suggestions = m.rep ? [{ id: m.rep.id, name: m.rep.name, company: m.rep.company ?? null, score: 1 }] : m.suggestions.slice(0, 3);
    return { ...u, suggestions };
  });

  const audit = await auditOfficeRepNames({ user, names, pickerReps });
  // مندوبون سابقون (حساب معطّل/محذوف أو استلمه غيره): لا يُسأل عنهم — يظهرون في «كل الأسماء» وحدها.
  // المتجاهَل المحفوظ يبقى كما هو؛ و«متجاهَل» المشكوك فيه يعني وجود حساب فعّال بالاسم فلا يدخل هنا.
  const former = audit.formers;
  const formerEntries = [
    ...classified.pending, ...audit.suspicious, ...unrelated.filter(u => !audit.holders.get(u.key)?.length),
  ].filter((e, i, all) => former.has(e.key) && all.findIndex(x => x.key === e.key) === i).map(e => {
    const h = audit.holders.get(e.key)?.[0];
    return { raw: e.raw, key: e.key, status: 'linked', rep: h ? { id: h.id, name: h.name } : null, by: null, suggestions: [], former: former.get(e.key) };
  });
  const formerKeys = new Set(formerEntries.map(e => e.key));
  classified.pending = classified.pending.filter(e => !formerKeys.has(e.key));
  classified.resolved = classified.resolved.filter(e => !formerKeys.has(e.key));
  audit.suspicious = audit.suspicious.filter(e => !formerKeys.has(e.key));
  const asked = new Set([...classified.pending.map(e => e.key), ...audit.suspicious.map(e => e.key), ...formerKeys]);
  const suspicious = audit.suspicious.filter(s => !classified.pending.some(e => e.key === s.key));
  const nameOfRep = new Map(pickerReps.map(r => [r.id, r.name]));
  const holderOf = key => audit.holders.get(key)?.[0] ?? null;
  // اسم «غير محسوم» عند المستخدم لكنه منسوب فعلاً لمندوب واحد في المكتب ← محسوم لا سؤال
  const heldOutside = unrelated.filter(u => !asked.has(u.key) && holderOf(u.key));
  const rowsOf = key => nameByKey.get(key)?.rows ?? 0;
  const withRows = e => ({ ...e, rows: rowsOf(e.key) });
  return {
    pending: classified.pending.map(withRows).sort((a, b) => b.rows - a.rows),
    suspicious: suspicious.map(withRows).sort((a, b) => b.rows - a.rows),
    unrelated: unrelated.filter(u => !asked.has(u.key) && !holderOf(u.key))
      .map(u => withRows(u.suggestions.length ? u : { ...u, suggestions: audit.suggest(u.raw) })).sort((a, b) => b.rows - a.rows),
    resolved: [
      ...formerEntries,
      ...classified.resolved.filter(e => !asked.has(e.key))
        // الاسم الحالي للحساب لا اسم سجلّه (قد يكون قديماً)
        .map(e => (e.rep ? { ...e, rep: { ...e.rep, name: nameOfRep.get(e.rep.id) ?? e.rep.name } } : e)),
      ...heldOutside.map(u => ({ raw: u.raw, key: u.key, status: holderOf(u.key).via === 'name' ? 'exact' : 'linked', rep: { id: holderOf(u.key).id, name: holderOf(u.key).name }, by: null, suggestions: [] })),
    ].map(withRows).sort((a, b) => a.raw.localeCompare(b.raw, 'ar')),
    unlinked: audit.unlinked,
    fileNames: names.map(n => ({ ...n, holder: (audit.holders.get(n.key) ?? []).map(h => h.name).join('، ') || null })).sort((a, b) => a.raw.localeCompare(b.raw, 'ar')),
    reps: pickerReps, mercatoFileCount: mercatoIds.length, readOnly: false,
  };
}

/** زملاء الشركة + زملاء المكتب: رابط تغيير الاسم مملوك لحساب المندوب نفسه وقد لا يشارك شركة. */
async function repLinkScopeIds(userId) {
  const [byCompany, me] = await Promise.all([
    expandOwnerIdsByCompany([userId]),
    prisma.user.findUnique({ where: { id: userId }, select: { officeId: true } }),
  ]);
  if (!me?.officeId) return byCompany;
  const office = await prisma.user.findMany({ where: { officeId: me.officeId }, select: { id: true } });
  return [...new Set([...byCompany, ...office.map(u => u.id)])];
}

/** تدقيق الربط الفعلي لأسماء الملف على حسابات المكتب — lib/repNameAudit.js. */
async function auditOfficeRepNames({ user, names, pickerReps }) {
  const empty = { holders: new Map(), suspicious: [], unlinked: [], suggest: () => [], formers: new Map() };
  if (!user?.id || !COMPANY_SCOPED_ROLES.has(user.role) || names.length === 0) return empty;
  const repIds = pickerReps.map(r => r.id).filter(id => id > 0);
  const scopeIds = await repLinkScopeIds(user.id);
  const [records, links, formers] = await Promise.all([
    prisma.scientificRepresentative.findMany({ where: { id: { in: repIds } }, select: { id: true, name: true } }),
    prisma.sciRepNameLink.findMany({
      where: { fromKey: { in: names.map(n => n.key) }, OR: [{ userId: { in: scopeIds } }, { scientificRepId: { in: repIds } }] },
      select: { fromKey: true, scientificRepId: true, confirmedAt: true, scientificRep: { select: { name: true, linkedUsers: { where: { isActive: true }, select: { id: true }, take: 1 } } } },
    }),
    loadFormerReps(scopeIds),
  ]);
  const recordName = new Map(records.map(r => [r.id, r.name]));
  // حسابات فعّالة فقط: سجل قديم بلا حساب ليس صاحباً صالحاً (section «حسابات أخرى» بلا userId)
  const input = {
    names,
    accounts: pickerReps.filter(r => r.id > 0 && r.role).map(r => ({
      id: r.id, name: r.name, recordName: recordName.get(r.id) ?? r.name, company: r.company, isRep: r.role === 'scientific_rep' || r.role === 'team_leader',
      section: r.section, group: r.group, roleLabel: r.roleLabel,
    })),
    links: links.map(l => ({ fromKey: l.fromKey, scientificRepId: l.scientificRepId, confirmed: !!l.confirmedAt, repName: l.scientificRep?.name ?? null, repActive: !!l.scientificRep?.linkedUsers?.length })),
  };
  return { ...auditRepNames(input), formers: findFormerNames({ ...input, formers }) };
}

/** المندوبون السابقون في نطاق المكتب: حسابات معطّلة، سجلات بلا حساب، وأسماء من سبق صاحب الحساب الحالي. */
async function loadFormerReps(scopeIds) {
  const [disabled, orphans, history] = await Promise.all([
    prisma.user.findMany({
      where: { id: { in: scopeIds }, isActive: false, OR: [{ linkedRepId: { not: null } }, { role: { in: [...REP_ACCOUNT_ROLES] } }] },
      select: { displayName: true, username: true, linkedRep: { select: { name: true, linkedUsers: { where: { isActive: true }, select: { id: true }, take: 1 } } } },
    }),
    prisma.scientificRepresentative.findMany({
      where: { linkedUsers: { none: {} }, OR: [{ userId: null }, { userId: { in: scopeIds } }] }, select: { name: true },
    }),
    prisma.sciRepNameHistory.findMany({
      where: { scientificRep: { linkedUsers: { some: { id: { in: scopeIds } } } } },
      select: { name: true, scientificRep: { select: { name: true } } },
    }),
  ]);
  return [
    ...history.map(h => ({ name: h.name, kind: 'renamed', heir: h.scientificRep.name })),
    ...disabled.flatMap(u => [...new Set([u.displayName || u.username, u.linkedRep?.linkedUsers.length ? null : u.linkedRep?.name].filter(Boolean))].map(name => ({ name, kind: 'disabled' }))),
    ...orphans.map(r => ({ name: r.name, kind: 'deleted' })),
  ];
}

/**
 * الحسابات التي يمكن نسب اسم ميركاتو إليها يدوياً: مندوبو المستخدم (list) +
 * كل حسابات شركاته ومكتبه الفعّالة — مندوبون، تيم ليدرية، مدراء، وموظفو المكتب
 * (طلب المستخدم 2026-11-18: اسم في ملف ميركاتو قد يكون لمدير أو موظف مكتب).
 * من ليس من فريق المستخدم يُعلَّم outOfTeam؛ غير المندوبين يُعلَّمون staff.
 *
 * حساب إداري بلا سجل مندوب علمي بعد لا نُنشئ له سجلاً هنا (الفحص GET يُستدعى
 * كثيراً، وإنشاء سجلات مندوب لكل مدير يُظهرهم في قوائم المندوبين) — نعطيه
 * معرّفاً سالباً (-userId) ويُنشأ سجلّه فقط عند الحفظ الفعلي (saveRepNameLinks).
 */
const REP_ACCOUNT_ROLES = new Set(['scientific_rep', 'team_leader', 'commercial_rep']);

async function linkableAccountsWhere(user) {
  const [me, assigns] = await Promise.all([
    prisma.user.findUnique({ where: { id: user.id }, select: { officeId: true } }),
    prisma.userCompanyAssignment.findMany({ where: { userId: user.id }, select: { companyId: true } }),
  ]);
  const companyIds = assigns.map(r => r.companyId);
  const or = [];
  if (companyIds.length) or.push({ companyAssignments: { some: { companyId: { in: companyIds } } } });
  if (me?.officeId) or.push({ officeId: me.officeId });
  if (or.length === 0) return null;
  return { isActive: true, role: { notIn: ['admin', 'super_admin', 'user'] }, OR: or };
}

async function repNameLinkOptions(user, baseReps) {
  const out = baseReps.map(r => ({ ...r, outOfTeam: false }));
  if (!user?.id || !COMPANY_SCOPED_ROLES.has(user.role)) return out;
  const where = await linkableAccountsWhere(user);
  if (!where) return out;
  const users = await prisma.user.findMany({
    where,
    select: {
      id: true, role: true, linkedRepId: true, displayName: true, username: true, officeId: true,
      linkedRep: { select: { repKind: true } },
      managersOfUser: { select: { managerId: true } },
      subProvinceAssignments: { select: { subProvince: { select: { name: true } } } },
      companyAssignments: { select: { isPrimary: true, company: { select: { name: true } } } },
    },
  });
  const userIds = users.map(u => u.id);
  const officeIds = [...new Set(users.map(u => u.officeId).filter(Boolean))];
  const [teams, pvMarketers, pvManagers, areaRows] = await Promise.all([
    prisma.provinceTeam.findMany({
      where: { isActive: true, ...(officeIds.length ? { officeId: { in: officeIds } } : {}) },
      select: { leaderUserId: true, province: { select: { name: true } }, assignments: { where: { isActive: true }, select: { repUserId: true } } },
    }),
    prisma.user.findMany({ where: { AND: [PROVINCE_MARKETER_WHERE, { id: { in: userIds } }] }, select: { id: true, ...PROVINCE_MARKETER_PROVINCES_SELECT } }),
    prisma.user.findMany({ where: { AND: [PROVINCE_MARKETERS_MANAGER_WHERE, { id: { in: userIds } }] }, select: { id: true } }),
    prisma.scientificRepArea.findMany({
      where: { scientificRepId: { in: users.map(u => u.linkedRepId).filter(Boolean) } },
      select: { scientificRepId: true, area: { select: { subProvince: { select: { name: true } } } } },
    }),
  ]);
  const pvIds = [...new Set(pvMarketers.flatMap(m => marketerProvinceIdsOf(m)))];
  const pvName = new Map((pvIds.length ? await prisma.province.findMany({ where: { id: { in: pvIds } }, select: { id: true, name: true } }) : []).map(p => [p.id, p.name]));

  const nameOf = (u) => u.displayName || u.username;
  const primaryCo = (u) => (u.companyAssignments.find(a => a.isPrimary) ?? u.companyAssignments[0])?.company?.name ?? null;
  const tree = buildRepNamePickerTree({
    users: users.map(u => ({
      id: u.id, role: u.role, name: nameOf(u), company: primaryCo(u),
      isMarketer: u.linkedRep?.repKind === PHARMACY_KIND,
      managerIds: u.managersOfUser.map(m => m.managerId),
      side: repSideOf(u.subProvinceAssignments.map(r => r.subProvince.name),
        areaRows.filter(r => r.scientificRepId === u.linkedRepId).map(r => r.area.subProvince?.name)),
    })),
    provinceTeams: teams.map(t => ({ provinceName: t.province.name, leaderUserId: t.leaderUserId, repUserIds: t.assignments.map(a => a.repUserId) })),
    provinceMarketers: new Map(pvMarketers.map(m => [m.id, marketerProvinceIdsOf(m).map(id => pvName.get(id)).filter(Boolean)])),
    provinceMarketerManagers: new Set(pvManagers.map(m => m.id)),
  });

  // ترتيب القائمة = ترتيب الهيكلية؛ «مندوبوك» (list) يُعلَّمون ولا يُفصلون في مجموعة مستقلة
  const mine = new Map(out.map(r => [r.id, r]));
  const userById = new Map(users.map(u => [u.id, u]));
  const result = [];
  const seen = new Set();
  for (const node of tree) {
    const u = userById.get(node.userId);
    const isRep = REP_ACCOUNT_ROLES.has(u.role);
    // المندوب يُنشأ سجلّه فوراً كما كان؛ الإداري بلا سجل → معرّف سالب مؤقت
    const repId = u.linkedRepId || (isRep ? await ensureLinkedRepId(u.id) : -u.id);
    if (!repId || seen.has(repId)) continue;
    seen.add(repId);
    result.push({
      id: repId, role: u.role, name: nameOf(u), company: primaryCo(u),
      roleLabel: node.roleLabel, section: node.section, group: node.group, depth: node.depth,
      outOfTeam: !mine.has(repId), staff: u.role !== 'scientific_rep',
    });
  }
  // مندوبو list() بلا حساب ضمن النطاق (سجلات مندوب قديمة) — في الأخير
  for (const r of out) if (!seen.has(r.id)) result.push({ ...r, section: 'حسابات أخرى', group: 'أخرى', depth: 0 });
  return result;
}

/** معرّف سالب (-userId) من قائمة النسب → سجل المندوب العلمي للحساب، بعد التحقق أنه ضمن نطاق المستخدم. */
async function resolvePickerRepId(user, id) {
  if (!Number.isInteger(id)) return null;
  if (id > 0) return id;
  const where = await linkableAccountsWhere(user);
  if (!where) return null;
  const target = await prisma.user.findFirst({ where: { AND: [where, { id: -id }] }, select: { id: true } });
  if (!target) throw new AppError('الحساب المختار خارج نطاق مكتبك', 400, 'BAD_ACCOUNT');
  return ensureLinkedRepId(target.id);
}

/**
 * يحفظ قرارات المستخدم في مطابقة الأسماء. scientificRepId = null يعني «ليس
 * أحد مندوبينا» ويُحفظ أيضاً كي لا يتكرّر السؤال عنه.
 * @param {number} userId
 * @param {{fromName:string, scientificRepId:number|null}[]} links
 */
export async function saveRepNameLinks(userId, links, { confirmed = false } = {}) {
  if (!userId) throw new AppError('غير مصرح', 401, 'UNAUTHORIZED');
  const actor = await prisma.user.findUnique({ where: { id: userId }, select: { id: true, role: true } });
  // القرار مشترك على نطاق الشركة (classifyRepNamesForUser)، والنسبة تقرأ كل الروابط
  // بـ scientificRepId بلا userId — فتعديل اسم حسمه زميل يجب أن يحذف ربطه، وإلا
  // بقي الاسم منسوباً للمندوبَين القديم والجديد معاً.
  const scopeIds = await repLinkScopeIds(userId);
  const accountsWhere = actor ? await linkableAccountsWhere(actor) : null;
  const officeAccounts = accountsWhere ? await prisma.user.findMany({
    where: { ...accountsWhere, linkedRepId: { not: null } },
    select: { displayName: true, username: true, linkedRepId: true, linkedRep: { select: { name: true } } },
  }) : [];
  const officeRepIds = officeAccounts.map(u => u.linkedRepId);
  const confirmedAt = confirmed ? new Date() : null;
  let saved = 0;
  for (const l of (Array.isArray(links) ? links : [])) {
    const fromName = String(l?.fromName ?? '').trim();
    const fromKey  = normalizeRepName(fromName);
    if (!fromKey) continue;
    const repId = await resolvePickerRepId(actor, l?.scientificRepId);
    await prisma.sciRepNameLink.deleteMany({
      where: { fromKey, userId: { not: userId }, OR: [{ userId: { in: scopeIds } }, { scientificRepId: { in: officeRepIds } }] },
    });
    await prisma.sciRepNameLink.upsert({
      where:  { userId_fromKey: { userId, fromKey } },
      update: { fromName, scientificRepId: repId, confirmedAt },
      create: { userId, fromKey, fromName, scientificRepId: repId, confirmedAt },
    });
    // حساب آخر سجلُّه ما زال بهذا الاسم القديم بينما اسم الحساب تغيّر: الاسم الكامل للسجل
    // يُنسب له أيضاً، فيبقى الاسم محسوباً لاثنين. نُحدّث اسم سجلّه إلى اسم حسابه الحالي.
    if (confirmed) {
      for (const a of officeAccounts) {
        const current = a.displayName || a.username;
        if (a.linkedRepId === repId || normalizeRepName(a.linkedRep?.name) !== fromKey || normalizeRepName(current) === fromKey) continue;
        await prisma.scientificRepresentative.update({ where: { id: a.linkedRepId }, data: { name: current } })
          .catch(e => console.error('[rep-names] record name sync failed:', a.linkedRepId, e?.code ?? e?.message));
      }
    }
    saved++;
  }
  return { saved };
}

/**
 * يحذف ربط اسم محفوظاً — يعود الاسم ليُسأل عنه من جديد.
 * يشمل نسخ الزملاء لنفس الاسم: القرار مشترك على نطاق الشركة/المكتب (انظر
 * classifyRepNamesForUser)، فحذف نسخة المستخدم وحدها كان يترك الاسم «محسوماً»
 * فور إعادة الفحص فيبدو الزر بلا أثر — كما أن الربط الخاطئ ينسب مبيعات لمندوب
 * خاطئ في تقارير الجميع، فيجب أن يستطيع أي زميل تصحيحه.
 */
export async function removeRepNameLink(userId, fromKey) {
  const key = String(fromKey ?? '');
  const scopeIds = userId ? await repLinkScopeIds(userId) : [];
  await prisma.sciRepNameLink.deleteMany({
    where: { fromKey: key, userId: { in: scopeIds.length > 0 ? scopeIds : [userId] } },
  });
  return { ok: true };
}

// ── ربط المسوّق بأسماء ملف المسوقين (طلب 2026-12-03) ───────────────────────────
// «مسوقو المحافظات» → الضغط على اسم المسوّق: أسماء المندوبين في ملفات اللكوديشن المفعّلة
// (ملف المسوقين يُرفع إليها) مع صفوفها وقيمتها ومن تُنسب له الآن، فيختار المستخدم اسمه
// ويؤكّد. الربط = SciRepNameLink نفسه الذي تقرؤه نسبة المبيعات (resolveSciRepSales).

/** من يُنسب له كل اسم الآن: الاسم الكامل لمسوّق، ثم رابط محفوظ، ثم نواة اسم فريدة. */
export async function fileNameHolders(keys) {
  const [links, marketers] = await Promise.all([
    prisma.sciRepNameLink.findMany({ where: { fromKey: { in: keys }, scientificRepId: { not: null } }, select: { fromKey: true, scientificRepId: true } }),
    prisma.scientificRepresentative.findMany({ where: { repKind: PHARMACY_KIND, isActive: true }, select: { id: true, name: true } }),
  ]);
  const fullKey = new Map(marketers.map(r => [normalizeRepName(r.name), r.id]));
  const coreCount = new Map();
  for (const r of marketers) { const k = repCoreKey(r.name); if (k) coreCount.set(k, (coreCount.get(k) || 0) + 1); }
  const coreKey = new Map(marketers.filter(r => coreCount.get(repCoreKey(r.name)) === 1).map(r => [repCoreKey(r.name), r.id]));
  const linkedTo = new Map();
  for (const l of links) { if (!linkedTo.has(l.fromKey)) linkedTo.set(l.fromKey, new Set()); linkedTo.get(l.fromKey).add(l.scientificRepId); }
  const out = new Map();
  for (const k of keys) {
    const ids = new Set(linkedTo.get(k) ?? []);
    if (fullKey.has(k)) ids.add(fullKey.get(k));
    // نواة الاسم تُنسب فقط حين لا رابط صريح يأخذ الاسم لمسوّق آخر (resolveSciRepSales)
    const core = coreKey.get(repCoreKey(k));
    const how = new Map([...ids].map(id => [id, fullKey.get(k) === id ? 'exact' : 'link']));
    if (core != null && !ids.size) { ids.add(core); how.set(core, 'core'); }
    out.set(k, [...ids].map(id => ({ id, how: how.get(id) })));
  }
  const repName = new Map(marketers.map(r => [r.id, r.name]));
  const missing = [...new Set([...out.values()].flat().map(x => x.id))].filter(id => !repName.has(id));
  if (missing.length) {
    for (const r of await prisma.scientificRepresentative.findMany({ where: { id: { in: missing } }, select: { id: true, name: true } })) repName.set(r.id, r.name);
  }
  return { out, repName };
}

/**
 * @param {number} id مسوّق (ScientificRepresentative)
 * @param {{fileIds?:number[], startDate?:string, endDate?:string}} query
 */
export async function getMarketerFileNames(id, query = {}) {
  const rep = await assertExists(id);
  const fileIds = query.fileIds ?? [];
  const condFiles = fileIds.length
    ? await prisma.uploadedFile.findMany({
        where: { id: { in: fileIds }, mergeGroup: { endsWith: `|${CONDITION_VARIANT}` } },
        select: { id: true, detectedCurrency: true, exchangeRate: true },
      })
    : [];
  const fileOf = new Map(condFiles.map(f => [f.id, f]));
  // صفوف ملف المسوقين فقط (2026-12-14): ملف اللكوديشن مشترك مع طلبيات البوت/فواتير العلميين،
  // فكانت أسماء العلميين («حسين ثابت»، «امير مضر») تظهر في نافذة ربط المسوّق.
  const { isProvinceUploadRow } = await import('../../lib/provinceConditionPurge.js');
  const base = { uploadedFileId: { in: condFiles.map(f => f.id) }, isHidden: false, recordType: 'sale', rawData: { contains: '"source":"warehouse-gap-template"' } };
  const range = dateRangeWhere({ startDate: query.startDate, endDate: query.endDate });
  const groupFor = async (where) => {
    if (!condFiles.length) return new Map();
    const out = new Map();
    let cursor = 0;
    for (;;) {
      const rows = await prisma.sale.findMany({
        where: { ...where, id: { gt: cursor } }, orderBy: { id: 'asc' }, take: 5000,
        select: { id: true, representativeId: true, uploadedFileId: true, totalValue: true, rawData: true, representative: { select: { name: true } } },
      });
      if (!rows.length) break;
      cursor = rows[rows.length - 1].id;
      for (const s of rows) {
        let raw = {};
        try { raw = JSON.parse(s.rawData || '{}') || {}; } catch { /* */ }
        if (s.representativeId == null || !isProvinceUploadRow(raw, s.representative?.name)) continue;
        const cur = out.get(s.representativeId) ?? { rows: 0, value: 0 };
        cur.rows += 1;
        cur.value += saleValueUSD({ totalValue: s.totalValue ?? 0, uploadedFile: fileOf.get(s.uploadedFileId) });
        out.set(s.representativeId, cur);
      }
    }
    return out;
  };
  // أسماء الفترة المختارة؛ إن خلت (ملف شهر آخر) فكل أسماء الملف
  let byRep = await groupFor({ ...base, ...range });
  const inPeriod = byRep.size > 0 || !Object.keys(range).length;
  if (!byRep.size && Object.keys(range).length) byRep = await groupFor(base);
  const medReps = byRep.size
    ? await prisma.medicalRepresentative.findMany({ where: { id: { in: [...byRep.keys()] } }, select: { id: true, name: true } })
    : [];
  // نفس الاسم المطبَّع قد يحمل أكثر من سجل مندوب — سطر واحد لكل اسم
  const byKey = new Map();
  for (const m of medReps) {
    const key = normalizeRepName(m.name);
    if (!key) continue;
    const agg = byRep.get(m.id);
    const cur = byKey.get(key) ?? { name: m.name, key, rows: 0, value: 0 };
    cur.rows += agg.rows; cur.value += agg.value;
    byKey.set(key, cur);
  }
  const { out: holders, repName } = await fileNameHolders([...byKey.keys()]);

  const lookup = buildProvinceLookup(await prisma.province.findMany({ select: { id: true, name: true, aliases: true } }));
  const users = await prisma.user.findMany({
    where: { linkedRepId: id },
    select: { provinceAssignments: { select: { province: { select: { name: true } } } } },
  });
  const myProvinces = [...new Set(users.flatMap(u => u.provinceAssignments.map(p => p.province.name)))];
  const myProv = new Set(myProvinces.map(normalizeArabic));
  const myCore = repCoreName(rep.name);

  const names = [...byKey.values()].map(n => {
    const province = provinceFromText(n.name, lookup)?.name ?? null;
    const h = holders.get(n.key) ?? [];
    return {
      name: n.name, key: n.key, rows: n.rows, value: +n.value.toFixed(2), province,
      sameProvince: !!province && myProv.has(normalizeArabic(province)),
      score: +repNameScore(myCore, repCoreName(n.name)).toFixed(2),
      linkedHere: h.some(x => x.id === id),
      how: h.find(x => x.id === id)?.how ?? null,
      linkedTo: h.filter(x => x.id !== id).map(x => ({ id: x.id, name: repName.get(x.id) ?? `#${x.id}`, how: x.how })),
    };
  }).sort((a, b) => (+b.linkedHere - +a.linkedHere) || (b.score - a.score) || (+b.sameProvince - +a.sameProvince) || (b.value - a.value));

  return {
    rep: { id: rep.id, name: rep.name, provinces: myProvinces },
    conditionFiles: condFiles.length,
    inPeriod,
    names,
  };
}

/**
 * تغطية أسماء ملف المسوقين (طلب 2026-12-14): لكوديشن الصفحة أقل من الملف المرفوع لأن صفوفاً
 * باسم مندوب لا يُطابق أي مسوّق في التطبيق لا تُنسب لأحد. يُرجع:
 *   unmatched — أسماء الملف (صفوف مسوقي المحافظات فقط) بلا مسوّق، بمحافظتها وقيمتها (دولار) في الفترة؛
 *   linkedRepIds — المسوقون الذين يُنسب لهم اسم واحد على الأقل من الملف (أي فترة).
 *   dofied — لكل مسوّق رقمه و/أو اسمه في دوفايد، لزر فتح طلبياته هناك (طلب 2026-12-31).
 * @param {{fileIds?:number[], startDate?:string, endDate?:string}} query
 */
export async function getMarketerFileCoverage(query = {}) {
  const fileIds = query.fileIds ?? [];
  const condFiles = fileIds.length
    ? await prisma.uploadedFile.findMany({
        where: { id: { in: fileIds }, mergeGroup: { endsWith: `|${CONDITION_VARIANT}` } },
        select: { id: true, detectedCurrency: true, exchangeRate: true },
      })
    : [];
  if (!condFiles.length) return { unmatched: [], linkedRepIds: [], dofied: await marketerDofiedRefs(), files: 0 };
  const fileOf = new Map(condFiles.map(f => [f.id, f]));
  const { isProvinceUploadRow } = await import('../../lib/provinceConditionPurge.js');
  const range = dateRangeWhere({ startDate: query.startDate, endDate: query.endDate });
  const rangeLo = range.saleDate?.gte ?? null, rangeHi = range.saleDate?.lte ?? range.saleDate?.lt ?? null;
  const byKey = new Map(); // key → { name, rows, value, provs: Map }
  let cursor = 0;
  for (;;) {
    const rows = await prisma.sale.findMany({
      where: { uploadedFileId: { in: condFiles.map(f => f.id) }, isHidden: false, recordType: 'sale', id: { gt: cursor }, rawData: { contains: '"source":"warehouse-gap-template"' } },
      orderBy: { id: 'asc' }, take: 5000,
      select: { id: true, totalValue: true, saleDate: true, rawData: true, uploadedFileId: true, representative: { select: { name: true } } },
    });
    if (!rows.length) break;
    cursor = rows[rows.length - 1].id;
    for (const s of rows) {
      const name = s.representative?.name ?? '';
      const key = normalizeRepName(name);
      if (!key) continue;
      let raw = {};
      try { raw = JSON.parse(s.rawData || '{}') || {}; } catch { /* */ }
      if (!isProvinceUploadRow(raw, name)) continue;
      const cur = byKey.get(key) ?? { name, key, rows: 0, value: 0, provs: new Map() };
      byKey.set(key, cur);
      const d = s.saleDate ? new Date(s.saleDate) : null;
      if ((rangeLo && (!d || d < rangeLo)) || (rangeHi && (!d || d > rangeHi))) continue; // اسم يُحسب للربط، لا للقيمة
      cur.rows += 1;
      cur.value += saleValueUSD({ totalValue: s.totalValue ?? 0, uploadedFile: fileOf.get(s.uploadedFileId) });
      const p = String(raw.province ?? '').trim();
      if (p) cur.provs.set(p, (cur.provs.get(p) || 0) + 1);
    }
  }
  const { out: holders } = await fileNameHolders([...byKey.keys()]);
  const linked = new Set();
  for (const h of holders.values()) for (const x of h) linked.add(x.id);
  const lookup = buildProvinceLookup(await prisma.province.findMany({ select: { id: true, name: true, aliases: true } }));
  const unmatched = [...byKey.values()]
    .filter(n => !(holders.get(n.key) ?? []).length && n.rows > 0)
    .map(n => {
      const top = [...n.provs].sort((a, b) => b[1] - a[1])[0]?.[0];
      const province = (top && matchProvinceName(top, lookup)?.name) || provinceFromText(n.name, lookup)?.name || null;
      return { name: n.name, key: n.key, rows: n.rows, value: +n.value.toFixed(2), province };
    })
    .sort((a, b) => b.value - a.value);
  // ملف المسوقين هو تصدير دوفايد نفسه، فاسم الملف = اسمه هناك؛ عند تعدد الأسماء: الأكثر صفوفاً في الفترة
  const fileName = new Map();
  for (const n of [...byKey.values()].sort((a, b) => b.rows - a.rows)) {
    for (const h of holders.get(n.key) ?? []) if (!fileName.has(h.id)) fileName.set(h.id, n.name);
  }
  const rawNames = await loadDofiedRawNames();
  for (const u of unmatched) u.dofiedName = dofiedSearchName(u.name, rawNames);
  return { unmatched, linkedRepIds: [...linked], dofied: await marketerDofiedRefs(fileName, rawNames), files: condFiles.length };
}

/** { [repId]: { id, name } } — رقم دوفايد من الحساب، والاسم من الملف ثم من الحساب. */
async function marketerDofiedRefs(fileName = new Map(), rawNames = null) {
  const raw = rawNames ?? await loadDofiedRawNames();
  const users = await prisma.user.findMany({
    where: { linkedRep: { repKind: PHARMACY_KIND }, OR: [{ dofiedRepId: { not: null } }, { dofiedName: { not: null } }] },
    select: { linkedRepId: true, dofiedRepId: true, dofiedName: true },
  });
  const out = {};
  for (const [id, name] of fileName) out[id] = { id: null, name: dofiedSearchName(name, raw) };
  for (const u of users) {
    out[u.linkedRepId] = { id: u.dofiedRepId || out[u.linkedRepId]?.id || null, name: out[u.linkedRepId]?.name || dofiedSearchName(u.dofiedName, raw) };
  }
  return out;
}

/**
 * يحفظ اختيار المستخدم: names تُربط بالمسوّق (وتُفكّ عن أي مسوّق آخر — اسم الملف لمسوّق
 * واحد)، وremove تُفكّ روابطه المحفوظة. الاسم الكامل نفسه لا يُفكّ.
 */
export async function saveMarketerFileNames(id, { names = [], remove = [] } = {}, userId) {
  await assertExists(id);
  const add = [...new Set((Array.isArray(names) ? names : []).map(n => String(n ?? '').trim()).filter(n => normalizeRepName(n)))];
  const drop = [...new Set((Array.isArray(remove) ? remove : []).map(k => String(k ?? '')).filter(Boolean))];
  if (add.length) {
    const keys = add.map(normalizeRepName);
    const marketerIds = (await prisma.scientificRepresentative.findMany({ where: { repKind: PHARMACY_KIND }, select: { id: true } })).map(r => r.id);
    await prisma.sciRepNameLink.deleteMany({ where: { fromKey: { in: keys }, scientificRepId: { in: marketerIds.filter(x => x !== id) } } });
    await saveRepNameLinks(userId, add.map(fromName => ({ fromName, scientificRepId: id })));
  }
  let removed = 0;
  if (drop.length) removed = (await prisma.sciRepNameLink.deleteMany({ where: { scientificRepId: id, fromKey: { in: drop } } })).count;
  // الفهرس وأصحاب الصيدليات (ترانزيت المسوقين) مبنيّان على الروابط
  provinceMarketersCache = null;
  return { saved: add.length, removed };
}

/**
 * مناطق مندوب (ScientificRepArea + محافظات حساباته) موسَّعة بالاسم المطبَّع —
 * نفس توسيع resolveSciRepSales، لأعضاء فريق الفارمسي. null = بلا مناطق.
 */
// تُطلب لكل مسوّق ولكل عضو في فريقه، ولمسوقي المحافظات كلهم — مرة لكل مندوب ونسخة بيانات.
// allAreas دائماً كل المناطق (refAreas أو قراءة كاملة)، فالنتيجة لا تتوقف عليها. نسخة لكل مستدعٍ.
async function resolveRepAreaIdsByName(repId, allAreas) {
  const ids = await versionMemo(`repAreaIds|${repId}`, () => resolveRepAreaIdsByNameRaw(repId, allAreas));
  return ids ? [...ids] : null;
}
async function resolveRepAreaIdsByNameRaw(repId, allAreas) {
  const [links, users] = await Promise.all([repAreaLinks(repId), usersOfRep(repId)]);
  const provinceIds = [...new Set(users.flatMap(u => u.provinceIds))];
  const provinceAreaIds = provinceIds.length ? await refAreaIdsOfProvinces(provinceIds) : [];
  const direct = new Set([...links.map(l => l.areaId), ...provinceAreaIds]);
  if (direct.size === 0) return null;
  const normOf = (a) => a.norm ?? normalizeArabic(a.name);
  const norms = new Set(allAreas.filter(a => direct.has(a.id)).map(normOf));
  return [...new Set([...direct, ...allAreas.filter(a => norms.has(normOf(a))).map(a => a.id)])];
}

/**
 * أعضاء نسب مبيع ملف المكتب لمندوب فارمسي (lib/pharmacyRep.js): هو نفسه، وإن كان تيم
 * ليدر فمندوبوه أيضاً (UserManagerAssignment). مناطق التيم ليدر نفسه تُحتسب أيضاً — صفوف
 * «فارمسي» في منطقة مُعيَّنة له بلا مندوب تبقى له (قرار المستخدم 2026-10-23). لكلٍّ
 * تسمياته ومناطقه وايتماته؛ عضو بلا مناطق لا يأخذ شيئاً من ملف المكتب.
 */
async function resolvePharmacyMembers(rep) {
  const repIds = [rep.id];
  const leader = (await usersOfRep(rep.id))[0];
  if (leader?.role === 'team_leader') {
    for (const u of (await refUsers()).subsOf.get(leader.id) ?? []) {
      if (u.linkedRepId && !repIds.includes(u.linkedRepId)) repIds.push(u.linkedRepId);
    }
  }
  // العضو يُطلب لنفسه ولتيم ليدره — مرة لكل نسخة بيانات. نسخة لكل مستدعٍ (يُوسَم أدناه).
  const rows = await Promise.all(repIds.sort((a, b) => a - b).map(id => versionMemo(`pharmacyMember|${id}`, () => loadPharmacyMember(id))));
  return rows.filter(Boolean).map(m => ({ ...m }));
}
async function loadPharmacyMember(id) {
  const [r, allAreas] = await Promise.all([repHead(id), refAreas()]);
  if (!r) return null;
  const areaIds = await resolveRepAreaIdsByName(id, allAreas);
  const mine = new Set(areaIds ?? []);
  return {
    repId:   id,
    name:    r.name,
    // 'warehouse' = Office من ميركاتو المرسَل لمذخر اليزن، لا من ملف المكتب (lib/pharmacyRep.js).
    officeSource: normalizeOfficeSource(r.officeSource),
    labels:  parseCustomerInfoLabels(r.customerInfoLabels),
    areaIds,
    // أسماء المناطق مطبَّعة — منطقة صيدلية الترانزيت تُطابَق بالاسم (transit.areaNorm).
    areaNorms: new Set(allAreas.filter(a => mine.has(a.id)).map(a => a.norm)),
    itemIds: (await resolveSciRepItemIds(id)).itemIds,
  };
}

/**
 * مسوقو المحافظات (PROVINCE_MARKETER_WHERE، حسابات نشطة) بمناطقهم وايتماتهم وتسمياتهم وأسمائهم —
 * لحسم صاحب الترانزيت بينهم (lib/provinceMarketerTransit.js). ثقيل نسبياً ويُطلب لكل مسوّق
 * في province-map، فيُخزَّن 5 دقائق.
 */
const PROVINCE_MARKETERS_TTL_MS = 5 * 60_000;
let provinceMarketersCache = null; // { at, promise }
async function loadProvinceMarketerIndex() {
  if (provinceMarketersCache && Date.now() - provinceMarketersCache.at < PROVINCE_MARKETERS_TTL_MS) return provinceMarketersCache.promise;
  const promise = (async () => {
    const users = await prisma.user.findMany({
      where: { ...PROVINCE_MARKETER_WHERE, isActive: true, linkedRepId: { not: null } },
      select: { id: true, role: true, linkedRepId: true },
    });
    const repIds = [...new Set(users.map(u => u.linkedRepId))];
    const [noTransit, reps, links, allAreas] = await Promise.all([
      loadNoTransitRepIds(),
      prisma.scientificRepresentative.findMany({ where: { id: { in: repIds } }, select: { id: true, name: true, customerInfoLabels: true } }),
      prisma.sciRepNameLink.findMany({ where: { scientificRepId: { in: repIds } }, select: { fromKey: true, scientificRepId: true } }),
      refAreas(),
    ]);
    const nameOf = new Map(allAreas.map(a => [a.id, a.name]));
    const list = await Promise.all(reps.map(async r => {
      const areaIds = await resolveRepAreaIdsByName(r.id, allAreas);
      return {
        repId: r.id,
        isLeader: users.some(u => u.linkedRepId === r.id && u.role === 'team_leader'),
        areaNorms: new Set((areaIds ?? []).map(id => nameOf.get(id)).filter(Boolean).map(n => normalizeArabic(n))),
        itemIds: (await resolveSciRepItemIds(r.id)).itemIds ?? null,
        labels: parseCustomerInfoLabels(r.customerInfoLabels),
      };
    }));
    const nameKeyToRep = new Map();
    for (const r of reps) nameKeyToRep.set(normalizeRepName(r.name), r.id);
    for (const l of links) if (!nameKeyToRep.has(l.fromKey)) nameKeyToRep.set(l.fromKey, l.scientificRepId);
    // نواة الاسم («سجاد احمد / مسوقين/ السماوة» ← «سجاد احمد») حين لا يشاركها مسوق آخر.
    const coreCount = new Map();
    for (const r of reps) coreCount.set(repCoreKey(r.name), (coreCount.get(repCoreKey(r.name)) || 0) + 1);
    for (const r of reps) { const k = repCoreKey(r.name); if (k && coreCount.get(k) === 1 && !nameKeyToRep.has(k)) nameKeyToRep.set(k, r.id); }
    // مرشّحو الترانزيت (list) بلا من أُوقف له؛ repIds يبقى كاملاً (لا مبيع مكتب مباشر لأيٍّ منهم).
    return { list: list.filter(m => !noTransit.has(m.repId)), repIds: new Set(repIds), nameKeyToRep, noTransit };
  })();
  provinceMarketersCache = { at: Date.now(), promise };
  promise.catch(() => { if (provinceMarketersCache?.promise === promise) provinceMarketersCache = null; });
  return promise;
}

/** أصحاب الصيدليات بين مسوقي المحافظات + الفهرس نفسه. */
// يُطلب لكل مسوّق في خريطة المحافظات، وفحص بصمة loadPharmacyOwners (عدّ صفوف ملفات اللكوديشن)
// وحده ثقيل — مرة لكل نسخة بيانات (أي كتابة تغيّر النسخة فيُعاد).
function loadProvinceTransitContext() {
  return versionMemo('provinceTransitCtx', loadProvinceTransitContextRaw);
}
async function loadProvinceTransitContextRaw() {
  const index = await loadProvinceMarketerIndex();
  const owners = await loadPharmacyOwners({ nameKeyToRep: index.nameKeyToRep, normalizeName: normalizeRepName, coreName: repCoreKey });
  return { index, owners };
}

/**
 * مالكو قوائم الحجب المطبَّقة على ما يراه المُشاهِد. حالتان تُجمعان بالنتيجة (Union):
 *  1) حجب المُشاهِد نفسه يُطبَّق دائماً على ما يراه هو (بمفتاحه الشخصي وحده، بلا توسيع
 *     بالشركة) — سواء كان الملف النشط ملكه هو، أو ملف موظف مكتب مُشارَك، أو حتى ملف مدير
 *     حقيقي آخر شارَكه معه (مثال: مدير المكتب يحجب مندوباً تجارياً من صفحة المندوبين
 *     العلميين، فيختفي من كل تقارير العلميين/التيم ليدر التي يراها، رغم أن الملفات الفعلية
 *     يرفعها مدراء الشركات لا هو). بلا هذا لا يتطابق أي userId أبداً لحسابه ويبقى حجبه
 *     محفوظاً بلا أثر — وهذا بالضبط الخلل المُبلَّغ عنه.
 *  2) ملف مدير حقيقي آخر شارَكه مع المُشاهِد → حجب ذلك المالك وزملائه بالشركة أيضاً
 *     (التصميم الأصلي: مدير يفرض حجبه على من يشارك الملف معه)، عدا موظف المكتب (مُعيَّن
 *     عمداً على كل شركات النظام، فتوسيعه يُرجع كل مدراء التطبيق تقريباً) الذي يُطبَّق حجبه
 *     هو فقط دون توسيع.
 * @param {Array<{userId:number, user:{role:string}|null}>} fileOwners
 */
async function blockOwnerIds(fileOwners, viewerId) {
  const otherManagerOwnerIds = [...new Set(
    fileOwners
      .filter(f => f.userId !== viewerId && f.user?.role !== 'office_employee')
      .map(f => f.userId)
      .filter(Boolean),
  )];
  const expandedOtherIds = await expandOwnerIdsByCompany(otherManagerOwnerIds);
  return [...new Set([
    ...expandedOtherIds,
    ...(viewerId ? [viewerId] : []),
  ])];
}

/**
 * بداية احتساب المندوب. مسوق المحافظة مستثنى من القصّ التلقائي بتاريخ إنشاء الحساب: ملف
 * المسوقين المرفوع هو سجلّه هو (12-03: «علي ماجد» حسابه 11-21 وكل صفوفه قبلها فظهر «–»).
 * التاريخ اليدوي (activeFrom) يبقى نافذاً.
 */
async function repCountStart(id, period, query = {}) {
  if (!period?.start || period.source !== 'account') return countFrom(period, query);
  const index = await loadProvinceMarketerIndex().catch(() => null);
  return index?.repIds?.has(Number(id)) ? null : period.start;
}

async function resolveSciRepSales(id, query = {}, select, viewerId = null) {
  // قياس المراحل (query._prof من خريطة المحافظات) — مؤقت لتحديد الأثقل.
  const sciProf = query._prof;
  let sciT = Date.now();
  const sciLap = (k) => { if (sciProf) { const n = Date.now(); sciProf[k] = (sciProf[k] || 0) + n - sciT; sciT = n; } };
  const rep = await requireRepHead(id);
  // بداية احتساب المندوب (حساب جديد) + أسماء أصحاب الحساب السابقين — lib/repPeriods.js.
  // ignoreRepStart: مسارات الاستبعاد (صفوف تُطرح من غيره) واللكوديشن الذي يقصّ المدى بنفسه.
  const repPeriod = await loadRepPeriod(id);
  if (!query.ignoreRepStart) query = clampQueryStart(query, await repCountStart(id, repPeriod, query));
  const pharmacyMode = isPharmacyRep(rep);
  const pharmacyMembers = pharmacyMode ? await resolvePharmacyMembers(rep) : [];
  // مسوق المحافظة (قاعدة 2026-12-03، lib/provinceMarketerTransit.js): لا مبيع مكتب مباشر له،
  // وترانزيت «فارمسي» لصاحب الصيدلية وحده. مسوقو بغداد على قواعدهم كما كانت.
  // officeForExclusion: «بدون الفارمسي» (resolvePharmacyOfficeSaleIds) يعزل كل صف مكتب فارمسي عن
  // العلميين كما كان — لم تتغيّر هوية الصف، تغيّر فقط من يُحسب له.
  // فشل هنا لا يُسقط تقرير المسوّق (كان يُخفي كل المسوقين من province-map): يُسجَّل ويُكمل بلا القاعدة.
  const provinceTransit = pharmacyMode && !query.officeForExclusion
    ? await loadProvinceTransitContext().catch(err => { console.error('[provinceTransit] context failed:', err?.message || err); return null; })
    : null;
  for (const m of pharmacyMembers) {
    m.provinceMarketer = !!provinceTransit?.index.repIds.has(m.repId);
    m.noTransit = !!provinceTransit?.index.noTransit.has(m.repId);
  }
  sciLap('sci:setup');

  // ── Arabic normalizer (unify alef variants, teh marbuta, remove diacritics) ──
  const _normalizeAr = normalizeRepName;

  // ── 2. Find MedicalRepresentative records whose name matches the sci rep ──
  // IMPORTANT: scope to only reps that actually have sales in the active files.
  // This prevents data leakage from old/unrelated uploads that share the same rep name.
  const normalizedSciRepName = _normalizeAr(rep.name);

  // Parse fileIds early — needed for the name-match scoping below.
  const fileIds = query.fileIds ?? null;

  // ── ملفات ميركاتو مقابل ملفات سستم المكتب ────────────────────────────────
  // في ملف ميركاتو «اسم المندوب» هو المندوب العلمي نفسه (هو من أرسل الطلبية إلى
  // المذخر)، فتُنسب صفوفه بمطابقة اسمه مباشرةً — بلا توسيع بالمندوبين التجاريين
  // وبلا تقييد بالمناطق. هذا ما يمنع احتساب مبيعات نفس المنطقة المسجّلة باسم
  // مندوب علمي آخر ضمن الملف. أما ملفات المكتب فتبقى على منطقها القائم.
  // التقسيم في JS لا في الاستعلام: شرط Prisma `NOT: {sourceSystem:'mercato'}`
  // يستبعد الصفوف ذات القيمة NULL أيضاً (SQL `<> ` لا يطابق NULL) — وهي الغالبية.
  let mercatoFileIds = [];
  let officeFileIds  = [];
  const conditionFileIdSet = new Set();
  if (fileIds && fileIds.length > 0) {
    const fileRows = await refFileRows(fileIds);
    for (const f of fileRows) {
      if (String(f.mergeGroup ?? '').endsWith(`|${CONDITION_VARIANT}`)) conditionFileIdSet.add(f.id);
      if (f.sourceSystem === 'mercato') mercatoFileIds.push(f.id);
      else officeFileIds.push(f.id);
    }
  }

  // أسماء بديلة أكّدها المستخدم لهذا المندوب («محمد باقر» ← «محمد باقر مرتضى»).
  // بدونها تُسقط المطابقةُ الحرفية مبيعاتِه كلها حين يُكتب اسمه مختصراً في الملف.
  const acceptedNameKeys = new Set([normalizedSciRepName, ...((await refNameLinks()).byRep.get(id) ?? [])]);

  // ── تيم ليدر: مبيعات ميركاتو المندوبين العلميين التابعين له تُضاف لمبيعاته هو
  // عند عرض تقريره (طلب صريح — مبيعاته + مبيعات مندوبيه، لملفات ميركاتو فقط؛
  // ملفات المكتب تبقى على منطقها القائم بالمناطق/المندوبين التجاريين المعيَّنين
  // وغير مُمسوسة هنا). التبعية عبر UserManagerAssignment (managerId = حساب قائد
  // التيم نفسه، لا rep.userId — ذاك مالك السجل/المدير، لا حساب دخول قائد التيم).
  const teamNameKeys = new Set();
  // أصحاب حسابات فريقه السابقون: تغيير اسم المندوب لا يُنقص مبيع التيم ليدر (12-30).
  const teamHistory = [];
  if (mercatoFileIds.length > 0) {
    const linkedUserRow = (await usersOfRep(id))[0];
    if (linkedUserRow?.role === 'team_leader') {
      const [{ subsOf }, repNames, nameLinks] = await Promise.all([refUsers(), refRepNames(), refNameLinks()]);
      for (const subRepId of new Set((subsOf.get(linkedUserRow.id) ?? []).map(u => u.linkedRepId).filter(Boolean))) {
        if (repNames.has(subRepId)) teamNameKeys.add(_normalizeAr(repNames.get(subRepId)));
        for (const key of nameLinks.byRep.get(subRepId) ?? []) teamNameKeys.add(key);
        teamHistory.push(...historyNameWindows((await loadRepPeriod(subRepId)).history));
      }
    }
  }
  const mercatoAcceptedNameKeys = teamNameKeys.size > 0 ? new Set([...acceptedNameKeys, ...teamNameKeys]) : acceptedNameKeys;

  const allMedReps = await refMedReps();
  // ملف مبيعات المسوقين يكتب «سجاد احمد / مسوقين/ السماوة»: نواة الاسم (قبل «/ -») تطابق المسوّق
  // حرفياً بلا رابط محفوظ — الرابط التلقائي يحفظه موظف المكتب وحده فيبقى ملف مدير المسوقين بلا نسب.
  // للمسوّق فقط، وبشرط ألّا يحمل مسوّق آخر نفس الاسم.
  const coreKeys = pharmacyMode && await isUniquePharmacyName(rep) ? new Set([repCoreKey(rep.name)]) : null;
  // اسم ربطه المستخدم صراحةً بمسوّق آخر (نافذة «ربط اسم الملف») لا يُنسب لهذا بالنواة.
  let linkedElsewhere = new Set();
  if (coreKeys) {
    const coreHits = allMedReps.filter(r => coreKeys.has(r.core)).map(r => r.key);
    if (coreHits.length) {
      const { byKey } = await refNameLinks();
      linkedElsewhere = new Set(coreHits.filter(k => (byKey.get(k) ?? []).some(repId => repId !== id)));
    }
  }
  const coreMatch = (r) => !!coreKeys && coreKeys.has(r.core) && !linkedElsewhere.has(r.key);
  const nameMatchCandidates = allMedReps
    .filter(r => acceptedNameKeys.has(r.key) || coreMatch(r))
    .map(r => r.id);
  const mercatoNameMatchCandidates = teamNameKeys.size > 0
    ? allMedReps.filter(r => mercatoAcceptedNameKeys.has(r.key) || coreMatch(r)).map(r => r.id)
    : nameMatchCandidates;

  // Only keep rep IDs that actually appear in the active files (name+file scoping
  // shared by both the sci rep's own matches and the team-expanded Mercato matches).
  const scopeRepIdsToFiles = async (candidateIds, fIds) => {
    if (candidateIds.length === 0 || !fIds || fIds.length === 0) return [];
    // مجموعة المندوبين الظاهرين في الملفات تُحسب مرة لكل مجموعة ملفات (refRepsInFiles).
    const present = await refRepsInFiles(fIds);
    return [...new Set(candidateIds)].filter(rid => present.has(rid));
  };

  let nameMatchIds = await scopeRepIdsToFiles(nameMatchCandidates, fileIds);
  let mercatoNameMatchIds = teamNameKeys.size > 0
    ? await scopeRepIdsToFiles(mercatoNameMatchCandidates, mercatoFileIds)
    : nameMatchIds;

  sciLap('sci:files+names');
  // أسماء أصحاب الحساب السابقين («مندوب جديد» استلم الحساب): صف ميركاتو باسم سابق يُنسب
  // للحساب داخل فترة ذلك الاسم وحدها.
  const historyMercatoConds = [];
  if (mercatoFileIds.length > 0) {
    for (const w of [...historyNameWindows(repPeriod.history), ...teamHistory]) {
      if (mercatoAcceptedNameKeys.has(w.nameKey)) continue;
      const ids = allMedReps.filter(r => r.key === w.nameKey).map(r => r.id);
      if (ids.length) historyMercatoConds.push({ representativeId: { in: ids }, saleDate: { ...(w.from ? { gte: w.from } : {}), lt: w.to } });
    }
  }

  const ownMercatoRepIds = new Set([...mercatoNameMatchIds, ...historyMercatoConds.flatMap(c => c.representativeId.in)]);
  // ملف لكوديشن غير مصنَّف ميركاتو يُعامل كملف مكتب ⇒ لا اختصار.
  const liqOnly = !!query._liqOnly && !pharmacyMode && !officeFileIds.some(fid => conditionFileIdSet.has(fid));
  let officeTwins = null; // null = بلا اختصار
  if (liqOnly) {
    const names = new Set(allMedReps.filter(r => ownMercatoRepIds.has(r.id)).map(r => r.norm));
    const present = officeFileIds.length ? await refRepsInFiles(officeFileIds) : new Set();
    officeTwins = new Set(allMedReps.filter(r => names.has(r.norm) && present.has(r.id)).map(r => r.id));
  }
  const needOffice = !officeTwins || officeTwins.size > 0;

  // ── 1. Load explicit commercial-rep assignments ───────────────────────────
  // liqOnly (خريطة المحافظات): التقرير يحسب صفوف ميركاتو واللكوديشن وحدها، فكانت كل مبيعات
  // المكتب تُجلب ثم تُرمى. يبقى من المكتب ما يحمل اسم المندوب نفسه (officeTwins): منع التكرار بين
  // الملفات أدناه قد يقابله بصف ميركاتو.
  let commercialLinks = [];
  let explicitCommRepIds = [];
  let expandedCommRepIds = [];
  if (needOffice) {
    commercialLinks = await prisma.scientificRepCommercial.findMany({
      where: { scientificRepId: id },
      select: { commercialRepId: true, commercialRep: { select: { id: true, name: true } } },
    });
    explicitCommRepIds = commercialLinks.map(l => l.commercialRepId);
    // Expand commercial rep IDs by name to catch the same rep appearing in multiple
    // uploaded files (each upload can create a separate MedicalRepresentative record
    // for the same real person, but with a different DB id).
    const commRepNames = new Set(commercialLinks.map(l => _normalizeAr(l.commercialRep.name)));
    expandedCommRepIds = [...new Set([...explicitCommRepIds, ...allMedReps.filter(r => commRepNames.has(r.key)).map(r => r.id)])];
  }

  sciLap('sci:commExpand');
  // ── Globally-blocked commercial reps / areas / items / customer-info names ──
  // A company manager can globally block commercial reps, areas, items, or
  // substrings of the free-text «معلومات الزبون» column (from ScientificRepsPage).
  // The matching sales/returns must be hidden from EVERY
  // scientific-rep report. NOT applied to the manager's own comprehensive-analysis
  // view of their own files — but IS applied to the comprehensive analysis when
  // viewed by a user a file was transferred to (see the mirrored block-resolution
  // logic in reports.routes.js's /overall handler, which reuses the same lists
  // for shared-file viewers). The block lists here are scoped to the OWNER(s) of
  // the active files, so they apply both to the manager's own sci-rep-report view
  // and to the scientific reps the files are shared with. Matched by normalized
  // Arabic name so spelling/id variants across uploads all collapse.
  let blockedAreaIds = [];
  let blockedItemIds = [];
  let blockedCustomerIds = [];
  // حجب أسماء داخل الحقل الحر «معلومات الزبون» — مطابقة «يحتوي على» بعد
  // التطبيع على Sale.customerInfoNorm، لا قائمة IDs ككل بقية أنواع الحجب أعلاه.
  let blockedCustomerInfoNorms = [];
  // حجب جزئي (اسم معلومات الزبون × آيتم): [{customerInfoNorm:{contains}, itemId:{in:[...]}}]
  let blockedCustomerInfoItemConds = [];
  // حجب جزئي: [{representativeId:{in:[...]}, areaId:{in:[...]}}, ...] — كل عنصر
  // يمثّل مندوباً تجارياً محجوباً في مجموعة مناطق محددة له فقط، لا كل المناطق.
  let blockedRepAreaConds = [];
  if (fileIds && fileIds.length > 0) {
    const ownerIds = await versionMemo(`blockOwners|${idsKey(fileIds)}|${viewerId ?? ''}`, async () => blockOwnerIds(await refFileOwners(fileIds), viewerId));
    if (ownerIds.length > 0) {
      // Only apply block lists of owners who have blocking ENABLED (master switch)
      // AND the block row itself isn't temporarily paused (enabled=false).
      const [blockedRepRows, blockedAreaRows, blockedItemRows, blockedPharmRows, blockedRepAreaRows, blockedCustomerInfoRows, blockedCustomerInfoItemRows] = await refBlockLists(ownerIds);

      const blockedNorms = new Set(blockedRepRows.map(b => _normalizeAr(b.name)).filter(Boolean));
      if (blockedNorms.size > 0) {
        const blockedIds = new Set(allMedReps.filter(r => blockedNorms.has(r.key)).map(r => r.id));
        const isBlocked = repId => blockedIds.has(repId);
        expandedCommRepIds  = expandedCommRepIds.filter(rid => !isBlocked(rid));
        nameMatchIds        = nameMatchIds.filter(rid => !isBlocked(rid));
        // ملاحظة: mercatoNameMatchIds لا تُفلتر هنا عمداً. «حجب مندوب تجاري»
        // يقصد مندوباً تجارياً في ملفات المكتب — أما في ميركاتو فـ«اسم المندوب»
        // هو المندوب العلمي نفسه (أو أحد مندوبي فريقه)، ونفس الاسم/المعرّف قد
        // يتكرر بين الجدولين (MedicalRepresentative واحد للاثنين). حجبُ مندوبٍ
        // تجاري يتصادف اسمه مع مندوب علمي كان يُسقط مبيعات ميركاتو الذاتية لذلك
        // المندوب العلمي بلا أي علاقة بنية الحاجب — وهو بالضبط ما أبلغ عنه حساب
        // وليد (مبيعات ميركاتو صفر رغم تفعيل الملف، إلى أن أُوقف الحجب فظهرت).
        // Also drop blocked reps from the displayed «assigned commercial reps» list.
        commercialLinks = commercialLinks.filter(l => !blockedNorms.has(_normalizeAr(l.commercialRep.name)));
      }

      const blockedAreaNorms = new Set(blockedAreaRows.map(b => normalizeArabic(b.name)).filter(Boolean));
      if (blockedAreaNorms.size > 0) {
        const allAreasForBlock = await refAreas();
        blockedAreaIds = allAreasForBlock.filter(a => blockedAreaNorms.has(a.norm)).map(a => a.id);
      }

      const blockedItemNorms = new Set(blockedItemRows.map(b => normalizeArabic(b.name)).filter(Boolean));
      if (blockedItemNorms.size > 0) {
        const allItemsForBlock = await refItems();
        blockedItemIds = allItemsForBlock.filter(i => blockedItemNorms.has(i.norm)).map(i => i.id);
      }

      // الصيدلية = Customer على صف المبيعة. نطابق بالاسم المطبَّع لأن نفس
      // الصيدلية تتكرر كصفوف Customer متعددة عبر الملفات والحسابات.
      const blockedPharmNorms = new Set(blockedPharmRows.map(b => normalizeArabic(b.name)).filter(Boolean));
      if (blockedPharmNorms.size > 0) {
        blockedCustomerIds = await refBlockedCustomerIds(blockedPharmNorms);
      }

      blockedCustomerInfoNorms = [...new Set(blockedCustomerInfoRows.map(b => normalizeArabic(b.name)).filter(Boolean))];

      // حجب جزئي (مندوب × منطقة): نجمع مناطق كل مندوب محجوب جزئياً معاً، فتصير
      // شرطاً واحداً لكل مندوب بدل شرط منفصل لكل زوج (مندوب، منطقة).
      if (blockedRepAreaRows.length > 0) {
        const allAreasForRepBlock = await refAreas();
        const areasByRepNorm = new Map(); // اسم المندوب المطبَّع → Set(اسم المنطقة المطبَّع)
        for (const row of blockedRepAreaRows) {
          const rk = _normalizeAr(row.commercialRepName);
          if (!areasByRepNorm.has(rk)) areasByRepNorm.set(rk, new Set());
          areasByRepNorm.get(rk).add(normalizeArabic(row.areaName));
        }
        for (const [repNorm, areaNormsSet] of areasByRepNorm) {
          const repIdsForBlock = allMedReps.filter(r => r.key === repNorm).map(r => r.id);
          const areaIdsForBlock = allAreasForRepBlock.filter(a => areaNormsSet.has(a.norm)).map(a => a.id);
          if (repIdsForBlock.length > 0 && areaIdsForBlock.length > 0) {
            blockedRepAreaConds.push({ representativeId: { in: repIdsForBlock }, areaId: { in: areaIdsForBlock } });
          }
        }
      }

      // حجب جزئي (اسم معلومات الزبون × آيتم): نجمع آيتمات كل اسم محجوب جزئياً
      // معاً، فتصير شرطاً واحداً لكل اسم بدل شرط منفصل لكل زوج (اسم، آيتم).
      if (blockedCustomerInfoItemRows.length > 0) {
        const allItemsForCustomerInfoBlock = await refItems();
        const itemsByCustomerInfoNorm = new Map(); // اسم معلومات الزبون المطبَّع → Set(اسم الآيتم المطبَّع)
        for (const row of blockedCustomerInfoItemRows) {
          const ck = normalizeArabic(row.customerInfoName);
          if (!itemsByCustomerInfoNorm.has(ck)) itemsByCustomerInfoNorm.set(ck, new Set());
          itemsByCustomerInfoNorm.get(ck).add(normalizeArabic(row.itemName));
        }
        for (const [customerInfoNorm, itemNormsSet] of itemsByCustomerInfoNorm) {
          const itemIdsForBlock = allItemsForCustomerInfoBlock.filter(i => itemNormsSet.has(i.norm)).map(i => i.id);
          if (customerInfoNorm && itemIdsForBlock.length > 0) {
            blockedCustomerInfoItemConds.push({ customerInfoNorm: { contains: customerInfoNorm, mode: 'insensitive' }, itemId: { in: itemIdsForBlock } });
          }
        }
      }
    }
  }

  sciLap('sci:blocks');
  // ── 3. Load area/item assignments ─────────────────────────────────────────
  const areaLinks = await repAreaLinks(id);
  // مناطق المحافظات المعيّنة لحسابات هذا المندوب — التوسيع الديناميكي.
  // ScientificRepArea لقطة تُبنى عند الحفظ، فلا تعرف المناطق التي دخلت المحافظة
  // لاحقاً. نضمّها هنا قبل التوسيع بالاسم كي تشملها مطابقة التهجئة أيضاً.
  // حسابات الدخول المرتبطة بهذا المندوب فقط (User.linkedRepId). ننتبه ألّا
  // نستعمل rep.userId — هو مالك السجل (المدير) بحكم @@unique([name, userId])،
  // وضمّه كان سيمنح المندوب نطاق محافظات مديره كاملاً.
  const repUsers = await usersOfRep(id);
  const provinceIds = [...new Set(repUsers.flatMap(u => u.provinceIds))];
  const provinceAreaIds = needOffice && provinceIds.length ? await refAreaIdsOfProvinces(provinceIds) : [];

  let areaIds = null;
  if (needOffice && (areaLinks.length || provinceAreaIds.length)) {
    // Always keep the directly-linked area IDs; also expand by NORMALISED name to
    // catch duplicate area records that spell the same place differently
    // (الشعب/شعب, الحسينية/حسينيه, شارع المغرب/شارع مغرب…). Without this, sales
    // stored under one spelling are missed when the rep is assigned another.
    const directAreaIds = [...areaLinks.map(l => l.areaId), ...provinceAreaIds];
    const allAreas = await refAreas();
    const directSet = new Set(directAreaIds);
    const assignedNorms = new Set(
      allAreas.filter(a => directSet.has(a.id)).map(a => a.norm),
    );
    const matchingIds = allAreas.filter(a => assignedNorms.has(a.norm)).map(a => a.id);
    areaIds = [...new Set([...directAreaIds, ...matchingIds])];
  }

  // مندوب فريق المحافظة بلا صفوف مكتب: ايتماته لا تقيّد شيئاً (ignoreRepItems).
  const { itemIds, itemLinks } = needOffice || !query.ignoreRepItems ? await resolveSciRepItemIds(id, repUsers) : { itemIds: null, itemLinks: [] };
  sciLap('sci:areas+items');

  const hasAreas = areaIds && areaIds.length > 0;
  const hasItems = itemIds && itemIds.length > 0;
  const hasCommReps = expandedCommRepIds.length > 0;

  // أشهر اليزن: فيها يُحسب مكتب المسوّق 'warehouse' من ميركاتو، وخارجها بالطريقة القديمة.
  // بلا أي صف يزن في ميركاتو النشط ← كل الأشهر على الطريقة القديمة.
  // officeByLabels: «بدون الفارمسي» بطريقة «معلومات الزبون» — كل الأشهر بالتسميات.
  const yazenMonths = pharmacyMode && !query.officeByLabels && pharmacyMembers.some(m => m.officeSource === OFFICE_SOURCE_WAREHOUSE)
    ? await refYazenMonths(mercatoFileIds.filter(fid => !conditionFileIdSet.has(fid)))
    : new Set();
  const yazenRanges = monthRangesWhere(yazenMonths);

  // ── Helper: build the sales-row WHERE filter ──────────────────────────────
  // RULE: always restrict to assigned commercial reps (or name-match) FIRST,
  // then intersect with area/item filters using AND.
  // Areas and items both narrow the scope — never expand it with OR.
  // This ensures a commercial rep's sales in areas NOT assigned to the
  // scientific rep are never included, even if the item matches.
  let usesOffice = false;
  const buildSalesWhere = () => {
    let officeRepIds = hasCommReps ? expandedCommRepIds : nameMatchIds;
    if (officeTwins) officeRepIds = officeRepIds.filter(rid => officeTwins.has(rid));
    const repFilter = officeRepIds.length > 0 ? { representativeId: { in: officeRepIds } } : null;

    // مصدر النسب: فرعان يُجمعان بـ OR حسب نوع الملف.
    const sourceConds = [];

    // (أ-فارمسي) ملفات المكتب لمندوب الفارمسي: «معلومات الزبون» = تسمياته ∩ مناطقه
    // ∩ ايتماته، لكل عضو (هو، ومندوبوه إن كان تيم ليدر) — بلا مندوبين تجاريين.
    if (pharmacyMode && officeFileIds.length > 0) {
      for (const m of pharmacyMembers) {
        if (!m.areaIds || m.areaIds.length === 0) continue;
        // مسوق المحافظة: مبيع المكتب المباشر لمحافظته ليس له (ترانزيته يُضاف أدناه).
        if (m.provinceMarketer) continue;
        const office = [
          { uploadedFileId: { in: officeFileIds } },
          // مسوّق اليزن: ملف المكتب فقط خارج أشهر اليزن (تلك تأتي من ميركاتو).
          ...(m.officeSource === OFFICE_SOURCE_WAREHOUSE && yazenRanges.length ? [{ NOT: { OR: yazenRanges } }] : []),
          { areaId: { in: m.areaIds } },
          customerInfoLabelsWhere(m.labels),
        ];
        if (m.itemIds && m.itemIds.length) office.push({ itemId: { in: m.itemIds } });
        sourceConds.push({ AND: office });
        usesOffice = true;
      }
    }

    // (أ) ملفات سستم المكتب — المنطق القائم: مندوبون تجاريون ∩ المناطق.
    if (!pharmacyMode && repFilter && (mercatoFileIds.length === 0 || officeFileIds.length > 0)) {
      const office = [repFilter];
      if (hasAreas) office.push({ areaId: { in: areaIds } });
      // لا نضيف قيد الملف إلا عند وجود ملف ميركاتو فعلاً، حفاظاً على السلوك
      // السابق حرفياً حين تكون كل الملفات من المكتب.
      if (mercatoFileIds.length > 0) office.push({ uploadedFileId: { in: officeFileIds } });
      // حجب جزئي (مندوب تجاري × منطقة) يُطبَّق هنا فقط — داخل فرع ملفات المكتب —
      // لا عالمياً على كل الفروع. نفس سبب استثناء mercatoNameMatchIds أعلاه من
      // blockedNorms: الهوية المحجوبة «مندوب تجاري × منطقة» مفهوم مكتبي بحت، وقد
      // يتصادف معرّف المندوب مع مندوب علمي في ميركاتو فيُسقط مبيعاته الذاتية ظلماً.
      if (blockedRepAreaConds.length) office.push({ NOT: { OR: blockedRepAreaConds } });
      // ignoreRepItems يخص ميركاتو: صفوف المكتب تبقى بايتماته.
      if (query.ignoreRepItems && hasItems) office.push({ itemId: { in: itemIds } });
      sourceConds.push(office.length === 1 ? office[0] : { AND: office });
      usesOffice = true;
    }

    // (ب) ملفات ميركاتو — مطابقة اسم المندوب العلمي وحده، أو + مندوبي فريقه إن
    // كان تيم ليدر (mercatoNameMatchIds — راجع teamNameKeys أعلاه).
    if (mercatoFileIds.length > 0 && (mercatoNameMatchIds.length > 0 || historyMercatoConds.length > 0)) {
      // بأسماء سابقة: AND صريح كي لا يطغى saleDate الفترة على مدى التقرير عند نشر الشرط.
      const mercato = historyMercatoConds.length
        ? { AND: [{ uploadedFileId: { in: mercatoFileIds } }, { OR: [...(mercatoNameMatchIds.length ? [{ representativeId: { in: mercatoNameMatchIds } }] : []), ...historyMercatoConds] }] }
        : { uploadedFileId: { in: mercatoFileIds }, representativeId: { in: mercatoNameMatchIds } };
      // الفارمسي: ايتمات كل عضو داخل فرعه (أعلاه)، فقيد ايتماته هو يخصّ فرع ميركاتو وحده.
      sourceConds.push(pharmacyMode && hasItems ? { AND: [mercato, { itemId: { in: itemIds } }] } : mercato);
    }

    if (sourceConds.length === 0) return null; // no rep info → return nothing

    const conditions = [sourceConds.length === 1 ? sourceConds[0] : { OR: sourceConds }];
    if (hasItems && !pharmacyMode && !query.ignoreRepItems) conditions.push({ itemId: { in: itemIds } });
    // Globally-blocked areas/items narrow the scope further — excluded regardless
    // of which commercial rep the sale/return belongs to.
    if (blockedAreaIds.length) conditions.push({ NOT: { areaId: { in: blockedAreaIds } } });
    if (blockedItemIds.length) conditions.push({ NOT: { itemId: { in: blockedItemIds } } });
    if (blockedCustomerIds.length) conditions.push({ NOT: { customerId: { in: blockedCustomerIds } } });
    // حجب أسماء داخل «معلومات الزبون»: أي اسم محجوب يظهر كجزء من نص الحقل
    // (لا مساواة تامة) يُخفي الصف، بصرف النظر عن باقي أعمدته.
    // فخّ NULL: صفوف بلا «معلومات الزبون» (كل صفوف ميركاتو) تحمل customerInfoNorm=NULL،
    // و`NOT (NULL ILIKE …)` في SQL = NULL لا TRUE — فكان الشرط يُسقطها كلها بصمت
    // (مبيعات ميركاتو صفر في تقرير العلمي لكل حساب لديه حجب أسماء). صف بلا
    // معلومات زبون لا يحوي اسماً محجوباً أصلاً، فيُبقى صراحةً.
    if (blockedCustomerInfoNorms.length) {
      conditions.push({ OR: [
        { customerInfoNorm: null },
        { NOT: { OR: blockedCustomerInfoNorms.map(n => ({ customerInfoNorm: { contains: n, mode: 'insensitive' } })) } },
      ] });
    }
    // ملاحظة: حجب (مندوب تجاري × منطقة) الجزئي انتقل ليُطبَّق داخل فرع ملفات
    // المكتب فقط أعلاه — لا هنا عالمياً — لنفس سبب استثناء mercatoNameMatchIds.
    // حجب جزئي: يستبعد فقط صفوف (اسم معلومات الزبون هذا AND أحد آيتماته المحجوبة)
    // معاً — بقية آيتمات نفس الاسم، وبقية القيم الأخرى لنفس الآيتم، يبقون ظاهرين.
    // نفس فخّ NULL أعلاه: صف بلا معلومات زبون + آيتم محجوب كان يُسقط خطأً.
    if (blockedCustomerInfoItemConds.length) conditions.push({ OR: [{ customerInfoNorm: null }, { NOT: { OR: blockedCustomerInfoItemConds } }] });
    return conditions.length === 1 ? conditions[0] : { AND: conditions };
  };

  const meta = {
    rep, commercialLinks: pharmacyMode ? [] : commercialLinks, areaLinks, itemLinks,
    explicitCommRepIds, expandedCommRepIds, nameMatchIds, mercatoNameMatchIds, areaIds, itemIds, fileIds,
  };

  if (!fileIds || fileIds.length === 0) {
    return { ...meta, rawSales: [], sharedFileIds: [], nonSharedFileIds: [], linkedUserId: null };
  }

  const startDate  = query.startDate ? new Date(query.startDate) : null;
  // آخر اليوم لا بدايته: «2026-09-30» بلا وقت تُقرأ كمنتصف ليل UTC، فتستبعد lte
  // كل مبيعات ذلك اليوم المخزَّنة بوقت لاحق (منتصف ليل محلي بتوقيت العراق UTC+3
  // ≈ 21:00 اليوم السابق UTC، وما بعدها). نفس الإصلاح المطبَّق في reports.routes.js
  // (endpoint «التحليل الشامل») — بدونه يبخس هذا التقرير آخر يوم من أي مدى تاريخ.
  const endDate = query.endDate
    ? (() => { const d = new Date(query.endDate); d.setUTCHours(23, 59, 59, 999); return d; })()
    : null;
  const recordType = query.recordType || null;

  // ── 4b. Detect files directly shared with this sci rep's linked user account ──
  sciLap('sci:yazenMonths');
  // When a manager explicitly shares a file with the rep's user account, every row
  // in that file belongs to the rep by definition — no name/area filtering needed.
  // This matches the logic used by /api/reports/overall for the rep's own view.
  let sharedFileIds = [];
  const linkedUser = repUsers[0] ?? null;
  if (linkedUser) {
    // خريطة المشاركات للملفات المفعّلة تُقرأ مرة لكل مجموعة ملفات (refFileSharesByUser).
    sharedFileIds = [...((await refFileSharesByUser(fileIds)).get(linkedUser.id) ?? [])];
  }
  // Files NOT shared directly with the rep → use normal name/area filter
  const nonSharedFileIds = fileIds.filter(fid => !sharedFileIds.includes(fid));

  let rawSales = [];
  const salesWhere = buildSalesWhere();
  // rawData يُجلب دائماً هنا (فلتر المذاخر + كشف صفوف اليزن)، ومعرّف الملف واسم المندوب
  // لوسم صفوف اليزن أدناه.
  const fetchSelect = {
    ...select, rawData: true, uploadedFileId: true, saleDate: true,
    representative: select.representative && typeof select.representative === 'object'
      ? { select: { ...(select.representative.select ?? {}), name: true } }
      : { select: { name: true } },
  };
  const dateFilter = (startDate || endDate)
    ? { saleDate: { ...(startDate ? { gte: startDate } : {}), ...(endDate ? { lte: endDate } : {}) } }
    : {};

  sciLap('sci:sharedCheck');
  if (salesWhere) {

    // الملفات المشارَكة مع المندوب مباشرة ثم بقيتها، بنفس الشرط. AND صريح: شرط ميركاتو يحمل
    // uploadedFileId أيضاً، ونشره بجانب شرط الملف كان يستبدله فتُجلب الصفوف نفسها مرتين.
    const fetchRows = async (ids) => {
      const where = { AND: [{ uploadedFileId: { in: ids } }, dateFilter, ...(recordType ? [{ recordType }] : []), salesWhere] };
      if (query._mercato && !usesOffice) {
        try {
          const match = compileWhere(where);
          const at = [...ownMercatoRepIds].flatMap(rid => query._mercato.byRep.get(rid) ?? []).sort((a, b) => a - b);
          return at.map(i => query._mercato.rows[i]).filter(match);
        } catch (e) { console.warn('[sci-sales] in-memory filter skipped:', e.message); }
      }
      return prisma.sale.findMany({ where: { AND: [{ isHidden: false }, where] }, select: fetchSelect, orderBy: { id: 'asc' } });
    };
    if (sharedFileIds.length > 0) rawSales = rawSales.concat(await fetchRows(sharedFileIds));
    if (nonSharedFileIds.length > 0) rawSales = rawSales.concat(await fetchRows(nonSharedFileIds));
  }

  sciLap('sci:saleQuery');
  // ── طلبيات الترانزيت (lib/transitOrders.js) ───────────────────────────────
  // صف ملف المكتب المرسَل لمذخر ليحوّله لصيدلية معيّنة، ومنطقته في الملف منطقة المذخر.
  // المندوب العلمي (وتيم ليدره): لا يُحسب له أي ترانزيت (قرار المستخدم 2026-12-27) — مبيعه
  // من لكوديشن الكروب والإدخال المباشر، والترانزيت نفسه يصل عبرهما. يبقى في مجموع المكتب والستوك.
  // المسوّق: يُسحب ترانزيت «فارمسي» من المسار العادي ليُعاد بمنطقة الصيدلية أدناه.
  rawSales = rawSales.filter(s => {
    const t = parseTransitRow(s.rawData, s.totalValue);
    return !t || (pharmacyMode && t.kind !== 'pharmacy');
  });
  // ترانزيت «فارمسي لاين» للمسوّق (وفريقه إن كان تيم ليدر): منطقة الصيدلية ∩ مناطق العضو،
  // والايتم ∩ ايتماته، و«معلومات الزبون» ∩ تسمياته. منطقة الصيدلية وحدها (لا محافظة فقط).
  if (pharmacyMode && officeFileIds.length > 0 && recordType !== 'return' && pharmacyMembers.some(m => m.areaNorms.size)) {
    const tw = [dateFilter];
    if (blockedItemIds.length) tw.push({ NOT: { itemId: { in: blockedItemIds } } });
    const transit = await loadTransitSales({ officeFileIds, lookupFileIds: fileIds, where: { AND: tw }, select: { ...select, rawData: true }, kind: 'pharmacy' });
    const blockedAreaSet = new Set(blockedAreaIds);
    // الطلبية نفسها في مبيع اليزن: محسوبة هناك. officeByLabels لا يحسب اليزن أصلاً.
    const inYazen = query.officeByLabels ? new Map() : await loadTransitInYazen(fileIds);
    for (const s of transit) {
      const t = s.transit;
      if (inYazen.has(s.id)) continue;
      if (!t.areaNorm || (t.areaId && blockedAreaSet.has(t.areaId))) continue;
      const info = normalizeArabic(t.customerInfo || '');
      // مسوق المحافظة: الصف لصاحب الصيدلية وحده بين مسوقي المحافظة (مرة واحدة لكل صف).
      let owner;
      const ownerOf = () => (owner ??= pickProvinceTransitOwner(provinceTransit.index.list, { areaNorm: t.areaNorm, itemId: s.itemId, info, pharmacy: t.pharmacy }, provinceTransit.owners));
      // مسوّق اليزن أيضاً: الترانزيت يبقى في سطر Liquidation (قرار 2026-11-17)، إلا ما وُجد في اليزن (inYazen أعلاه، 2026-12-27).
      const hit = pharmacyMembers.some(m => !m.noTransit && (m.provinceMarketer
        ? ownerOf().repId === m.repId
        : m.areaNorms.has(t.areaNorm)
          && (!m.itemIds || m.itemIds.includes(s.itemId))
          && (!m.labels.length || m.labels.includes(info))));
      if (!hit) continue;
      rawSales.push({
        ...s,
        areaId:   t.areaId ?? s.areaId,
        area:     s.area ? { ...s.area, id: t.areaId ?? s.area.id, name: t.areaName, ...('province' in s.area ? { province: t.provinceName ? { name: t.provinceName } : null } : {}) } : s.area,
        customer: s.customer ? { ...s.customer, name: t.pharmacy } : s.customer,
        customerId: null,
      });
    }
  }

  sciLap('sci:transit');
  // ── صفوف مذخر اليزن (= المكتب) للمسوّق ─────────────────────────────────────
  // صف ميركاتو باسم المسوّق مرسَل لمذخر اليزن هو مبيع مكتب لا مذخر:
  //  • مسوّق 'warehouse' (في شهر يزن): يُوسَم officeViaWarehouse فيُعدّ Office ويخرج من Mercato.
  //  • مسوّق «معلومات الزبون»: مكتبه محسوب من ملف المكتب، فصف اليزن يُسقط — كان يُعدّ
  //    Mercato فيتكرر مبيع المكتب مرتين (ملف ميركاتو 11/2026: 91 مليون يزن داخل Mercato
  //    فوق 54.7 مليون Office من ملف المكتب).
  // التيم ليدر: الحكم بإعداد صاحب الاسم في الصف. صفوف ملف الكوديشن لا تُمسّ.
  if (pharmacyMode && mercatoFileIds.length > 0) {
    const mercatoSet = new Set(mercatoFileIds);
    const isYazenRow = s => mercatoSet.has(s.uploadedFileId) && !conditionFileIdSet.has(s.uploadedFileId) && isOfficeWarehouseRow(s.rawData);
    if (rawSales.some(isYazenRow)) {
      const memberById = new Map(pharmacyMembers.map(m => [m.repId, m]));
      const nameLinks = (await refNameLinks()).byRep;
      const links = pharmacyMembers.flatMap(m => (nameLinks.get(m.repId) ?? []).map(fromKey => ({ fromKey, scientificRepId: m.repId })));
      const modeByName = new Map();
      for (const m of pharmacyMembers) modeByName.set(_normalizeAr(m.name ?? ''), m.officeSource);
      for (const l of links) if (!modeByName.has(l.fromKey)) modeByName.set(l.fromKey, memberById.get(l.scientificRepId)?.officeSource ?? null);
      const ownMode = memberById.get(rep.id)?.officeSource ?? null;
      const out = [];
      for (const s of rawSales) {
        if (!isYazenRow(s)) { out.push(s); continue; }
        const key = _normalizeAr(s.representative?.name ?? '');
        const mode = modeByName.has(key) ? modeByName.get(key) : ownMode;
        if (mode === OFFICE_SOURCE_WAREHOUSE && yazenMonths.has(monthKeyUTC(s.saleDate))) out.push({ ...s, officeViaWarehouse: true });
        // وإلا: مكتب هذا الشهر من ملف المكتب ← صف اليزن لا يُحسب (لا Office ولا Mercato).
      }
      rawSales = out;
    }
  }

  // ── صفوف مذخر اليزن للمندوب العلمي: لا تُحسب (قرار 2026-11-20) ────────────────
  // مكتبه من ملف المكتب، وصف اليزن الطلبية نفسها. تُعاد منفصلة (yazenIgnoredRows) كي
  // تُسقط مطابقة اللكوديشن ما يكرّرها دون أن تُحسب هي — راجع IGNORE_YAZEN_FOR_SCIENTIFIC.
  let yazenIgnoredRows = [];
  if (!pharmacyMode && IGNORE_YAZEN_FOR_SCIENTIFIC && mercatoFileIds.length > 0) {
    const mercatoSet = new Set(mercatoFileIds);
    const isYazenRow = s => mercatoSet.has(s.uploadedFileId) && !conditionFileIdSet.has(s.uploadedFileId) && isOfficeWarehouseRow(s.rawData);
    if (rawSales.some(isYazenRow)) {
      yazenIgnoredRows = rawSales.filter(isYazenRow);
      rawSales = rawSales.filter(s => !isYazenRow(s));
    }
  }

  // ── Deduplicate ONLY across overlapping files ──────────────────────────────
  // When two active files carry the same rows (e.g. a «كل العراق» file and a
  // per-region file), a logical sale must not be counted twice. BUT genuine
  // duplicate orders WITHIN a single file (two real orders to the same pharmacy,
  // same day/item/qty) MUST both count.
  // Approach: group rows by composite key (rep+area+item+customer+date+qty+type),
  // then for each key keep the rows from the single file that contains the MOST
  // occurrences. This collapses cross-file overlap while preserving every
  // genuine intra-file duplicate.
  //
  // IMPORTANT: rep/item/customer are matched by NORMALIZED NAME, not raw id.
  // Item/Customer/MedicalRepresentative rows are scoped per uploader (unique
  // name+userId — see sales.repository.js), so the same real item/pharmacy/rep
  // gets a DIFFERENT id in each uploader's file. Files from different owners
  // legitimately reach this same report (see `ownerIds` above), so keying on
  // raw ids would make identical rows from two owners look like distinct keys
  // and both would survive dedup — double-counting a shared/overlapping file.
  // Area is exempt: it's already a single global catalog (findOrCreateArea),
  // so areaId is already stable across uploaders.
  const keyToFileRows = new Map(); // key → Map(uploadedFileId → rows[])
  for (const s of rawSales) {
    const dayKey = s.saleDate ? new Date(s.saleDate).toISOString().slice(0, 10) : 'nodate';
    const repKey = normalizeArabic(s.representative?.name ?? '');
    const itemKey = normalizeArabic(s.item?.name ?? '');
    const customerKey = s.customer ? normalizeArabic(s.customer.name) : 'no-customer';
    const key = `${repKey}|${s.areaId}|${itemKey}|${customerKey}|${dayKey}|${s.quantity}|${s.recordType || 'sale'}`;
    let fileMap = keyToFileRows.get(key);
    if (!fileMap) { fileMap = new Map(); keyToFileRows.set(key, fileMap); }
    const fid = s.uploadedFileId ?? 0;
    const arr = fileMap.get(fid);
    if (arr) arr.push(s); else fileMap.set(fid, [s]);
  }
  const deduped = [];
  for (const fileMap of keyToFileRows.values()) {
    let best = null;
    for (const rows of fileMap.values()) {
      if (!best || rows.length > best.length) best = rows;
    }
    if (best) deduped.push(...best);
  }

  // استبعاد مبيعات/مرتجعات المذاخر — مفتاح المُشاهِد نفسه (لا الملف)، مُفعّل
  // افتراضياً. راجع isWarehouseSaleRow أعلاه وgetExcludeWarehouseSales.
  // نطاق الشركات: يُطبَّق فقط إن كانت إحدى شركات المندوب ضمن ما اختاره المُشاهِد (فارغ = الكل).
  sciLap('sci:yazen+dedup');
  const excludeWarehouse = await excludeWarehouseForRep(viewerId, rep);
  // الترانزيت مبيع لمذخر شكلاً فقط — يبقى.
  const filtered = excludeWarehouse ? deduped.filter(s => s.transit || !isWarehouseSaleRow(s.rawData)) : deduped;
  // rawData هنا مؤقت لأجل الفلتر أعلاه فقط حين لم يطلبه الـselect أصلاً
  // (REPORT_SALES_SELECT) — لا يُستبعد حين طلبه صراحة (EXPORT_SALES_SELECT
  // يعتمد عليه لاحقاً في بناء ملف التصدير).
  const finalSales = select.rawData ? filtered : filtered.map(({ rawData, ...rest }) => rest);

  // فئات الايتمات (رئيسية/ثانوية) للمسوّق — lib/itemTiers.js: وسم كل صف بـitemTier، وحذف
  // الثانوية (hide) أو تعليمها خارج المجموع (separate). skipItemTiers لحساب «بدون الفارمسي»:
  // ما يُنسب للمسوقين يبقى مستبعداً من تقارير العلميين وإن أخفاه وضع الثانوية.
  let tieredSales = finalSales;
  let itemTierMode = null;
  if (pharmacyMode && linkedUser && !query.skipItemTiers) {
    ({ rows: tieredSales, mode: itemTierMode } = await applyItemTiersToRows(linkedUser.id, finalSales));
  }

  sciLap('sci:tail');
  return { ...meta, rawSales: tieredSales, itemTierMode, sharedFileIds, nonSharedFileIds, linkedUserId: linkedUser?.id ?? null, yazenIgnoredRows };
}

/**
 * «مدير المسوقين» (company_manager + linkedRep.repKind='pharmacy'): صفوف Sale المنسوبة
 * لفريقه = اتحاد ما يُنسب لكل مسوّق تحته مباشرةً (UserManagerAssignment) — تيم ليدر
 * المسوقين يشمل مندوبيه أصلاً (resolvePharmacyMembers)، فيتطابق الرقم مع مجموع تقارير
 * قادته في «علمي بغداد». صف يُنسب لأكثر من عضو يُحسب مرة واحدة. كان للتحليل الشامل، ولا
 * يُستدعى منذ 2026-11-02 (التحليل الشامل لمدير المسوقين صار كموظف المكتب، reports.routes.js).
 * @returns {Promise<{ isMarketersManager: boolean, saleIds: number[], repCount: number }>}
 */
// حساب فريق المسوقين ثقيل (resolveSciRepSales لكل مسوّق، ~4 ثوانٍ لسبعة)، ويطلبه «التحليل
// الشامل» مرتين لكل فتح (مبيعات + مرتجعات) ومع كل دخول للتبويب. لا يعتمد على التاريخ ولا
// نوع السجل، فيُخزَّن لكل (مستخدم، ملفات) 3 دقائق مع مشاركة الطلب الجاري. بصمة الصفوف
// (العدد + أكبر id) تُبطله فور رفع/حذف صفوف في تلك الملفات.
const MARKETERS_TEAM_TTL_MS = 3 * 60_000;
const marketersTeamCache = new Map(); // key → { at, fp, promise }
// تغيير فئات ايتمات المسوقين (lib/itemTiers.js) يغيّر رقم الفريق دون أن تتغيّر بصمة الصفوف.
export function clearMarketersTeamCache() { marketersTeamCache.clear(); }

export async function resolveMarketersTeamSaleIds(userId, fileIds) {
  const key = `${userId}|${[...(fileIds || [])].sort((a, b) => a - b).join(',')}`;
  const agg = await prisma.sale.aggregate({ where: { uploadedFileId: { in: fileIds || [] } }, _count: { _all: true }, _max: { id: true } });
  const fp = `${agg._count._all}|${agg._max.id ?? 0}`;
  const hit = marketersTeamCache.get(key);
  if (hit && hit.fp === fp && Date.now() - hit.at < MARKETERS_TEAM_TTL_MS) return hit.promise;
  const promise = computeMarketersTeamSaleIds(userId, fileIds);
  marketersTeamCache.set(key, { at: Date.now(), fp, promise });
  promise.catch(() => marketersTeamCache.delete(key));
  if (marketersTeamCache.size > 50) marketersTeamCache.delete(marketersTeamCache.keys().next().value);
  return promise;
}

async function computeMarketersTeamSaleIds(userId, fileIds) {
  const me = await prisma.user.findUnique({
    where: { id: userId }, select: { role: true, linkedRep: { select: { repKind: true } } },
  });
  if (me?.role !== 'company_manager' || !isPharmacyRep(me.linkedRep)) {
    return { isMarketersManager: false, saleIds: [], repCount: 0 };
  }
  const subRows = await prisma.userManagerAssignment.findMany({ where: { managerId: userId }, select: { userId: true } });
  const subs = subRows.length
    ? await prisma.user.findMany({
        where: { id: { in: subRows.map(r => r.userId) }, isActive: true, linkedRepId: { not: null } },
        select: { linkedRepId: true, linkedRep: { select: { repKind: true } } },
      })
    : [];
  const repIds = [...new Set(subs.filter(u => isPharmacyRep(u.linkedRep)).map(u => u.linkedRepId))];
  const ids = new Set();
  for (const repId of repIds) {
    const { rawSales } = await resolveSciRepSales(repId, { fileIds, ignoreRepStart: true }, { ...REPORT_SALES_SELECT, id: true }, userId);
    // ايتم ثانوي «خارج المجموع» لا يدخل رقم الفريق؛ صف يحسبه مسوّق آخر يبقى عبره.
    for (const s of rawSales) if (s.id != null && !s.tierUncounted) ids.add(s.id);
  }
  return { isMarketersManager: true, saleIds: [...ids], repCount: repIds.length };
}

const REPORT_SALES_SELECT = {
  quantity: true, totalValue: true,
  areaId: true, itemId: true, customerId: true,
  saleDate: true, recordType: true, uploadedFileId: true,
  customerInfoNorm: true, // byCustomerClass: علمي/تجاري/فارمسي
  // rawData: لأجل عدد الطلبيات الفعلي (countDistinctOrders أدناه في getReport) —
  // لا يُعاد في استجابة الـ JSON، يُستهلَك محلياً فقط ثم يُطرح.
  rawData: true,
  area: { select: { id: true, name: true } },
  item: { select: { id: true, name: true } },
  representative: { select: { id: true, name: true } },
  customer: { select: { name: true } },
  // Per-file currency so aggregateSalesWithReps can normalize each row to USD
  // before summing (files may mix USD/IQD — raw sums across them are wrong).
  // sourceSystem أيضاً — يُستعمل لفصل مبيع ملف المكتب عن مبيع ميركاتو (bySource
  // أدناه في getReport) حين يُدمَج ملفا النوعين معاً في نفس التحليل.
  // mergeGroup: يميّز ملف الكوديشن (Liquidation) داخل مبيع ميركاتو — bySource.condition.
  uploadedFile: { select: { detectedCurrency: true, exchangeRate: true, sourceSystem: true, mergeGroup: true } },
};

/**
 * Generate a sales report for a scientific representative.
 * Aggregates across all assigned commercial reps,
 * filtered by assigned areas + items.
 */
export async function getReport(id, query = {}, viewerId = null) {
  const onlyItems = await managerItemsForProvinceRep(id, viewerId);
  const scoped = (rows) => (onlyItems ? rows.filter(s => onlyItems.has(s.itemId)) : rows);
  if (!query.excludePharmacy && !query.excludeCommercial) {
    const resolved = await resolveReportSales(id, query, REPORT_SALES_SELECT, viewerId);
    return buildReport({ ...resolved, rawSales: scoped(resolved.rawSales) }, query);
  }
  const resolved = await resolveReportSales(id, query, exclusionSelect(REPORT_SALES_SELECT), viewerId);
  return buildReport({ ...resolved, rawSales: scoped(await applySciExclusions(resolved.rawSales, resolved.fileIds, query, viewerId)) }, query);
}

// ── مبيعات المندوب العلمي (اللكوديشن) في «مندوبين المحافظات» — lib/repLiquidation.js ──

/** query.liquidation: تقرير تبويب المحافظات للعلمي. المسوق يبقى على قواعده الخاصة. */
async function resolveReportSales(id, query, select, viewerId) {
  if (query.liquidation && !isPharmacyRep(await requireRepHead(id))) return resolveLiquidationSales(id, query, select, viewerId);
  return resolveSciRepSales(id, query, select, viewerId);
}

/** حسابات المندوب + مندوبوه إن كان تيم ليدر، كما يضمّهم resolveSciRepSales في ميركاتو. */
async function liquidationUserIds(repId) {
  const own = await usersOfRep(repId);
  const leaders = own.filter(u => u.role === 'team_leader');
  if (!leaders.length) return own.map(u => u.id);
  const { subsOf } = await refUsers();
  return [...new Set([...own, ...leaders.flatMap(l => (subsOf.get(l.id) ?? []).filter(u => u.linkedRepId))].map(u => u.id))];
}

/** قوائم الحجب التي تخصّ هذا المصدر: المنطقة والايتم والصيدلية، بالاسم المطبَّع. */
// نفس القوائم لكل مندوب في خريطة المحافظات — مرة لكل نسخة بيانات.
function loadLiquidationBlocks(fileIds, viewerId) {
  return versionMemo(`liqBlocks|${idsKey(fileIds)}|${viewerId ?? ''}`, () => loadLiquidationBlocksRaw(fileIds, viewerId));
}
async function loadLiquidationBlocksRaw(fileIds, viewerId) {
  const fileOwners = fileIds?.length
    ? await prisma.uploadedFile.findMany({ where: { id: { in: fileIds } }, select: { userId: true, user: { select: { role: true } } } })
    : [];
  const ownerIds = await blockOwnerIds(fileOwners, viewerId);
  const where = { userId: { in: ownerIds }, user: { blockingEnabled: true }, enabled: true };
  const [areas, items, pharmacies] = ownerIds.length
    ? await Promise.all([
        prisma.blockedArea.findMany({ where, select: { name: true } }),
        prisma.blockedItem.findMany({ where, select: { name: true } }),
        prisma.blockedPharmacy.findMany({ where, select: { name: true } }),
      ])
    : [[], [], []];
  const names = (rows) => new Set(rows.map(b => normalizeArabic(b.name)).filter(Boolean));
  return { areas: names(areas), items: names(items), pharmacies: names(pharmacies) };
}

/**
 * يحسم محافظة كل صف (assignProvince).
 * @param {Array} rows صفوف ميركاتو واللكوديشن
 * @param {(row:object)=>number} ownerOf حساب صاحب صف ميركاتو
 * @param {{extraUserIds?:number[], locations?:Map}} [opts] locations: محمَّلة مسبقاً عند الحساب لعدة مندوبين
 */
export async function liquidationProvinces(rows, ownerOf, { extraUserIds = [], locations: known = null } = {}) {
  const userIds = [...new Set([...rows.map(ownerOf), ...extraUserIds].filter(Boolean))];
  const missing = userIds.filter(id => !known?.has(id));
  const [areaIndex, loaded] = await Promise.all([provinceByAreaName(), loadRepLocations(missing)]);
  const homes = (userId) => {
    const province = (known?.get(userId) ?? loaded.get(userId))?.province;
    return province ? province.split('،').map(p => p.trim()).filter(Boolean) : [];
  };
  const ofArea = (name) => (name ? areaIndex.get(normalizeAreaName(name))?.province ?? null : null);
  const areaOfRow = (row) => row.area?.province?.name ?? ofArea(row.area?.name);
  return {
    ofRow: (row, userId = ownerOf(row)) => assignProvince(areaOfRow(row), homes(userId)),
  };
}

/**
 * صفوف تقرير المندوب: ميركاتو واللكوديشن باسمه (نفس نسبة resolveSciRepSales)، والمكرر بينهما
 * مرة واحدة، وكل صف موسوم بمحافظته (liqProvince). query.province يحصرها بمحافظة واحدة.
 * الصفوف تُجلب بنافذة أوسع للمطابقة فقط، ولا يُعرض منها إلا المدى المطلوب.
 */
async function resolveLiquidationSales(id, query, select, viewerId) {
  // قياس مراحل اللكوديشن لخريطة المحافظات (query._prof يجمع المدد عبر كل المندوبين).
  const prof = query._prof;
  let tLap = Date.now();
  const lap = (k) => { if (prof) { const n = Date.now(); prof[k] = (prof[k] || 0) + n - tLap; tLap = n; } };
  // حساب جديد: المدى المعروض يبدأ من بداية احتسابه؛ نافذة المطابقة الأوسع تبقى بلا قيد.
  query = clampQueryStart(query, await repCountStart(id, await loadRepPeriod(id), query));
  const range = { startDate: query.startDate, endDate: query.endDate };
  const wantsSales = query.recordType !== 'return';
  const wide = wantsSales ? widenDateRange(range) : {};
  // مندوب فريق المحافظة: صف ميركاتو باسمه له أياً كان الايتم، فهو من أرسل الطلبية.
  const ignoreRepItems = (await provinceSenderRepIds([id])).has(id);
  lap('period+sender');
  const resolved = await resolveSciRepSales(id, { ...query, ...wide, ignoreRepItems, ignoreRepStart: true }, {
    ...select,
    area: { select: { id: true, name: true, province: { select: { name: true } } } },
    customer: select.customer ?? { select: { name: true } },
  }, viewerId);
  lap('fileRows');
  // صفوف اليزن لا تُحسب، لكنها تُسقط ما يطابقها من لكوديشن (الطلبية نفسها).
  const yazenAbsorbers = resolved.yazenIgnoredRows ?? [];
  const { rows: fileRows, dropped: droppedConditionRows } = dropConditionRowsFoundInMercato(resolved.rawSales.filter(isLiquidationRow), new Set(), yazenAbsorbers);
  const shownFileRows = fileRows.filter(s => isInDateRange(s.saleDate, range));

  const userIds = await liquidationUserIds(id);
  const province = await liquidationProvinces(shownFileRows, () => userIds[0], { locations: query.repLocations });
  lap('provinces');
  const inProvince = (name) => !query.province || normalizeArabic(name ?? '') === normalizeArabic(query.province);
  const rows = shownFileRows.map(s => ({ ...s, liqProvince: province.ofRow(s) })).filter(s => inProvince(s.liqProvince));
  const shownConditionDuplicates = droppedConditionRows.filter(s => isInDateRange(s.saleDate, range) && inProvince(province.ofRow(s))).length;
  const split = query.withoutSplit ? rows : await applySeatSplits(rows, userIds, query, select, viewerId);
  lap('seatSplits');
  return {
    ...resolved,
    rawSales: split,
    repSaleDuplicates: shownConditionDuplicates,
  };
}

/**
 * مقعد مقسَّم بالايتمات أو المناطق أو الزبائن: يخرج من صفوف المندوب ما يحمله غيره، ويدخلها ما
 * يحمله هو من صفوف زملائه. فرق بلا مقعد كهذا لا تكلّف غير استعلام loadSplitPlansForReps.
 */
async function applySeatSplits(rows, userIds, query, select, viewerId) {
  const plans = await loadSplitPlansForReps(userIds);
  if (!plans.size) return rows;
  const lineOf = (row, senderId) => ({ senderId, itemId: row.itemId ?? null, area: row.area?.name ?? null, customer: row.customer?.name ?? null });
  const mine = new Set(userIds);
  const out = rows.filter((row) => {
    const plan = plans.get(row.liqProvince);
    return !plan || mine.has(attributeLine(lineOf(row, userIds[0]), plan));
  });
  for (const plan of plans.values()) {
    for (const peerId of plan.repUserIds) {
      const peerRepId = plan.linkedRepOf.get(peerId);
      if (mine.has(peerId) || !peerRepId) continue;
      const load = () => resolveLiquidationSales(peerRepId, { ...query, withoutSplit: true, _prof: null }, select, viewerId).catch(() => null);
      // زملاء المقعد المقسَّم يحتاج كل منهم صفوف الآخرين — مرة لكل زميل في الخريطة لا مرة لكل زوج.
      const peerKey = `${peerRepId}|${query.startDate ?? ''}|${query.endDate ?? ''}`;
      if (query._peers && !query._peers.has(peerKey)) query._peers.set(peerKey, load());
      const peer = await (query._peers?.get(peerKey) ?? load());
      for (const row of peer?.rawSales ?? []) {
        if (row.liqProvince === plan.provinceName && mine.has(attributeLine(lineOf(row, peerId), plan))) out.push(row);
      }
    }
  }
  return out;
}

/**
 * من هؤلاء يُحسب له صف ميركاتو باسمه أياً كان الايتم: مندوب في فريق محافظة فعّال، واسمه لا يتكرر
 * لمندوب علمي آخر. حسابان بالاسم نفسه (حساب لكل شركة) تبقى ايتماتهما هي الفاصل بينهما.
 * @param {number[]} repIds معرّفات ScientificRepresentative
 * @returns {Promise<Set<number>>}
 */
async function provinceSenderRepIds(repIds) {
  if (!repIds.length) return new Set();
  const { byRep } = await refUsers();
  const inTeam = repIds.filter(id => byRep.get(id)?.some(u => u.inProvinceTeam));
  if (!inTeam.length) return new Set();
  const twins = await versionMemo('ref:senderTwins', async () => {
    // سجل مندوب بلا حساب نشط (حساب محذوف يبقى سجله) لا يرسل طلبيات، فلا يُعدّ شبيهاً بالاسم.
    const [reps, nameLinks] = await Promise.all([
      prisma.scientificRepresentative.findMany({
        where: { isActive: true, repKind: { not: PHARMACY_KIND }, linkedUsers: { some: { isActive: true } } },
        select: { id: true, name: true },
      }),
      refNameLinks(),
    ]);
    const holders = new Map();
    const hold = (key, id) => { if (key) { if (!holders.has(key)) holders.set(key, new Set()); holders.get(key).add(id); } };
    for (const r of reps) {
      hold(normalizeRepName(r.name), r.id);
      for (const key of nameLinks.byRep.get(r.id) ?? []) hold(key, r.id);
    }
    return new Set([...holders.values()].filter(ids => ids.size > 1).flatMap(ids => [...ids]));
  });
  return new Set(inTeam.filter(id => !twins.has(id)));
}

/**
 * مبيع المندوبين في مدى واحد بلا تكرار، للشاشات التي تجمعه لعدة مندوبين (عمود اللكوديشن، نافذة
 * الفرق): صفوف ملفات ميركاتو واللكوديشن بأسمائهم.
 * @param {{fileIds:number[], range:object, userWhere:object, viewerId:number}} p
 * @returns {Promise<{mercatoRows:Array, users:Array, ownerOfRow:(row:object)=>number}>}
 */
export async function loadLiquidationData({ fileIds, range, userWhere, viewerId }) {
  // نافذة أوسع للمطابقة فقط: الطلبية نفسها قد تقع في الملفين على طرفي الشهر
  const { rows, users } = await loadLiquidationMercatoRows({ fileIds, range: { ...range, ...widenDateRange(range) }, userWhere, viewerId });
  const userByRep = new Map(users.map(u => [u.linkedRepId, u.id]));
  return {
    mercatoRows: rows.filter(r => isInDateRange(r.saleDate, range)),
    users,
    ownerOfRow: (row) => userByRep.get(row.repIds[0]),
  };
}

/**
 * صفوف ميركاتو واللكوديشن لعمود اللكوديشن: كل صف باسم مندوب علمي ضمن userWhere، وبايتم من ايتماته —
 * نفس نسبة التقرير دون تحميله لكل مندوب، فالتحميل لكل مندوب يكلّف أكثر من نصف ثانية لكلٍّ منهم.
 * @param {{fileIds:number[], range:object, userWhere:object, viewerId:number}} p
 * @returns {Promise<{rows:Array, users:Array}>} rows[i].repIds = مندوبو الصف
 */
async function loadLiquidationMercatoRows({ fileIds, range, userWhere, viewerId }) {
  const blocks = await loadLiquidationBlocks(fileIds, viewerId);
  const [files, candidates] = await Promise.all([
    prisma.uploadedFile.findMany({ where: { id: { in: fileIds }, sourceSystem: 'mercato' }, select: { id: true } }),
    prisma.user.findMany({
      where: { AND: [userWhere, { linkedRepId: { not: null } }] },
      select: { id: true, linkedRepId: true, linkedRep: { select: { name: true, repKind: true } } },
    }),
  ]);
  const users = candidates.filter(u => u.linkedRep && u.linkedRep.repKind !== PHARMACY_KIND);
  if (!files.length || !users.length) return { rows: [], users };

  const repIds = [...new Set(users.map(u => u.linkedRepId))];
  const links = await prisma.sciRepNameLink.findMany({ where: { scientificRepId: { in: repIds } }, select: { fromKey: true, scientificRepId: true } });
  const repsByName = new Map();
  const addName = (key, repId) => { if (key) { if (!repsByName.has(key)) repsByName.set(key, new Set()); repsByName.get(key).add(repId); } };
  for (const u of users) addName(normalizeRepName(u.linkedRep.name), u.linkedRepId);
  for (const l of links) addName(l.fromKey, l.scientificRepId);

  const { rows: sales } = await loadMercatoRows(files.map(f => f.id), range);
  // استبعاد المذاخر لكل مندوب حسب نطاق الشركات المختار (فارغ = الكل).
  const whCfg = viewerId ? await getExcludeWarehouseConfig(viewerId) : { enabled: true, companies: [] };
  let whRepIds = null; // null = كل المندوبين
  if (whCfg.enabled && whCfg.companies.length) {
    const scope = new Set(whCfg.companies.map(companyKey));
    const reps = await prisma.scientificRepresentative.findMany({
      where: { id: { in: repIds } },
      select: { id: true, company: true, repKind: true, companies: { select: { company: { select: { name: true } } } } },
    });
    const userKeys = await repUserCompanyKeysMap(reps.map(r => r.id));
    whRepIds = new Set(reps.filter(r => isPharmacyRep(r)
      ? scope.has(WH_SCOPE_MARKETERS)
      : (repCompanyKeys(r).some(k => scope.has(k)) || (userKeys.get(r.id) ?? []).some(k => scope.has(k)))).map(r => r.id));
  }
  const dropWarehouse = (s) => {
    if (!whCfg.enabled || !isWarehouseSaleRow(s.rawData)) return false;
    if (!whRepIds) return true;
    const ids = repsByName.get(normalizeRepName(s.representative?.name ?? ''));
    return !!ids && [...ids].some(id => whRepIds.has(id));
  };
  const named = sales.filter(s => isLiquidationRow(s)
    && repsByName.has(normalizeRepName(s.representative?.name ?? ''))
    && !blocks.areas.has(normalizeArabic(s.area?.name ?? ''))
    && !blocks.items.has(normalizeArabic(s.item?.name ?? ''))
    && !blocks.pharmacies.has(normalizeArabic(s.customer?.name ?? ''))
    && !dropWarehouse(s));
  // نفس مفتاح التكرار بين الملفات المتداخلة في resolveSciRepSales.
  const unique = dedupCrossFile(named, s => [
    normalizeArabic(s.representative?.name ?? ''), s.areaId, normalizeArabic(s.item?.name ?? ''),
    s.customer ? normalizeArabic(s.customer.name) : 'no-customer',
    s.saleDate ? new Date(s.saleDate).toISOString().slice(0, 10) : 'nodate', s.quantity, s.recordType || 'sale',
  ].join('|'));

  // حسابان بالاسم نفسه (حساب لكل شركة) تفصلهما الايتمات، كما في التقرير.
  const repsInRows = new Set(unique.flatMap(s => [...repsByName.get(normalizeRepName(s.representative?.name ?? ''))]));
  const senders = await provinceSenderRepIds([...repsInRows]);
  const itemsByRep = new Map();
  await primeReps([...repsInRows]);
  for (const repId of repsInRows) {
    if (senders.has(repId)) { itemsByRep.set(repId, null); continue; }
    const repUsers = users.filter(u => u.linkedRepId === repId).map(u => ({ id: u.id }));
    const { itemIds } = await resolveSciRepItemIds(repId, repUsers);
    itemsByRep.set(repId, itemIds?.length ? new Set(itemIds) : null);
  }
  const rows = [];
  for (const s of unique) {
    const owners = [...repsByName.get(normalizeRepName(s.representative?.name ?? ''))]
      .filter(repId => !itemsByRep.get(repId) || itemsByRep.get(repId).has(s.itemId));
    if (owners.length) rows.push({ ...s, repIds: owners });
  }
  // صف اللكوديشن يُقارَن بصفوف ميركاتو مندوبه فقط، لا بصفوف غيره.
  // صفوف اليزن هنا صفوف ميركاتو عادية فتُسقط ما يطابقها، ثم تُعزل فلا تُحسب (IGNORE_YAZEN_FOR_SCIENTIFIC).
  const duplicates = new Set();
  const used = new Set();
  for (const repId of repsInRows) {
    const own = rows.filter(r => r.repIds.includes(repId) && !duplicates.has(r));
    for (const row of dropConditionRowsFoundInMercato(own, used).dropped) duplicates.add(row);
  }
  const isIgnoredYazen = r => IGNORE_YAZEN_FOR_SCIENTIFIC && isPureMercatoRow(r) && isOfficeWarehouseRow(r.rawData);
  const kept = rows.filter(r => !duplicates.has(r));
  return { rows: kept.filter(r => !isIgnoredYazen(r)), users };
}

// ── «بدون الفارمسي» / «بدون التجاري» ─────────────────────────────────────────
// يحتاجان id (للفارمسي) وcustomerInfoNorm (للتجاري) في الـselect، وشركة الايتم لطريقة العزل.
function exclusionSelect(select) {
  const item = select.item && typeof select.item === 'object' ? select.item.select : { id: true, name: true };
  return { ...select, id: true, customerInfoNorm: true, item: { select: { ...item, scientificCompanyId: true } } };
}

/** صف ملف مكتب حقيقي (لا ميركاتو ولا ترانزيت ولا سطر مبيع مندوب). */
const isOfficeFileRow = s => typeof s.id === 'number' && s.uploadedFile && s.uploadedFile.sourceSystem !== 'mercato' && !s.transit;

async function applySciExclusions(rawSales, fileIds, query, viewerId) {
  let out = rawSales;
  // «بدون التجاري»: صفوف مبيع المكتب المباشر التي «معلومات الزبون» فيها تجاري — سطر Office فقط.
  // طلبيات الترانزيت (s.transit) تحمل «معلومات الزبون» صفّها في ملف المكتب (علمي/تجاري) لكنها
  // تُعدّ لكوديشن لا Office، فلا تُعزل؛ وميركاتو وملف الكوديشن خارج العزل أصلاً (كـ«بدون الفارمسي»).
  if (query.excludeCommercial) out = out.filter(s => !(isOfficeFileRow(s) && looksLikeCommercialInfo(s.customerInfoNorm)));
  if (query.excludePharmacy) {
    // طريقة العزل لكل شركة (السوبر أدمن): 'yazen' = صفوف المكتب المطابقة ليزن المسوقين
    // (lib/yazenOfficeMatch.js، محسوبة مسبقاً)، وإلا «معلومات الزبون» كما كانت.
    const officeRows = out.filter(isOfficeFileRow);
    const companyIds = [...new Set(officeRows.map(s => s.item?.scientificCompanyId).filter(Boolean))];
    const yazenCompanies = new Set(companyIds.length
      ? (await prisma.scientificCompany.findMany({ where: { id: { in: companyIds }, pharmacyExclusionSource: PHARMACY_EXCLUSION_YAZEN }, select: { id: true } })).map(c => c.id)
      : []);
    // ايتم بلا شركة يتبع الشركة الغالبة في التقرير: صفوف على اليزن ← يزن.
    const unknownYazen = yazenCompanies.size > 0;
    const usesYazen = s => (s.item?.scientificCompanyId ? yazenCompanies.has(s.item.scientificCompanyId) : unknownYazen);
    const yazenRows = officeRows.filter(usesYazen);
    const labelRows = officeRows.filter(s => !usesYazen(s));
    const ex = new Set();
    if (yazenRows.length) {
      await ensureYazenMatches(fileIds);
      for (const id of await matchedOfficeSaleIds(yazenRows.map(s => s.id))) ex.add(id);
    }
    if (labelRows.length) {
      const byLabels = await resolvePharmacyOfficeSaleIds(fileIds, viewerId, { byLabels: true });
      for (const s of labelRows) if (byLabels.has(s.id)) ex.add(s.id);
    }
    out = out.filter(s => !ex.has(s.id));
  }
  return out;
}

// ── «بدون الفارمسي» في تقرير العلميين ────────────────────────────────────────
// صفوف ملف المكتب (مبيع + إرجاع) المحسوبة لأيّ مسوّق (فارمسي لاين) — بالضبط ما يُنسب لهم
// (resolveSciRepSales لكل مسوّق نشط) لا تخميناً بنص «معلومات الزبون». بلا تاريخ ولا نوع سجل،
// فيُخزَّن لكل (مُشاهد، ملفات) 3 دقائق مع بصمة الصفوف، كحساب فريق المسوقين.
// byLabels: كل الأشهر بالتسميات حتى لمسوّق اليزن — وإلا لا صف مكتب له في أشهر اليزن.
const pharmacyOfficeIdsCache = new Map(); // key → { at, fp, promise }
export function clearPharmacyOfficeIdsCache() { pharmacyOfficeIdsCache.clear(); }

export async function resolvePharmacyOfficeSaleIds(fileIds, viewerId = null, { byLabels = false } = {}) {
  if (!fileIds?.length) return new Set();
  const key = `${byLabels ? 'L' : ''}${viewerId ?? ''}|${[...fileIds].sort((a, b) => a - b).join(',')}`;
  const agg = await prisma.sale.aggregate({ where: { uploadedFileId: { in: fileIds } }, _count: { _all: true }, _max: { id: true } });
  const fp = `${agg._count._all}|${agg._max.id ?? 0}`;
  const hit = pharmacyOfficeIdsCache.get(key);
  if (hit && hit.fp === fp && Date.now() - hit.at < MARKETERS_TEAM_TTL_MS) return hit.promise;
  const promise = (async () => {
    const marketers = await prisma.user.findMany({
      where: { isActive: true, linkedRepId: { not: null }, role: { in: ['scientific_rep', 'team_leader'] }, linkedRep: { is: { repKind: PHARMACY_KIND } } },
      select: { linkedRepId: true },
    });
    const ids = new Set();
    for (const repId of [...new Set(marketers.map(u => u.linkedRepId))]) {
      const { rawSales } = await resolveSciRepSales(repId, { fileIds, skipItemTiers: true, officeByLabels: byLabels, ignoreRepStart: true, officeForExclusion: true }, { id: true, quantity: true, recordType: true, saleDate: true, areaId: true, uploadedFileId: true,
        item: { select: { name: true } }, customer: { select: { name: true } }, representative: { select: { name: true } }, uploadedFile: { select: { sourceSystem: true } } }, viewerId);
      for (const s of rawSales) if (s.id != null && s.uploadedFile?.sourceSystem !== 'mercato') ids.add(s.id);
    }
    return ids;
  })();
  pharmacyOfficeIdsCache.set(key, { at: Date.now(), fp, promise });
  promise.catch(() => pharmacyOfficeIdsCache.delete(key));
  if (pharmacyOfficeIdsCache.size > 30) pharmacyOfficeIdsCache.delete(pharmacyOfficeIdsCache.keys().next().value);
  return promise;
}

/**
 * صفوف عدة مندوبين معاً بلا تكرار (بمعرّف الصف) — تقرير «بغداد/الكرخ/الرصافة» للمسوقين.
 * كلٌّ بقواعده هو (resolveSciRepSales)؛ صف يخصّ تيم ليدر ومندوبه معاً يُعدّ مرة واحدة.
 * تسلسلياً لا بالتوازي: ذاكرة الخادم هي القيد (راجع project_pharma_server_capacity).
 */
async function resolveGroupSales(repIds, query, select, viewerId) {
  const byId = new Map();
  const areas = new Map(), items = new Map();
  const tierModes = new Set();
  let fileIds = query.fileIds ?? null;
  // صف يخصّ عضوين بفئتين مختلفتين: المحسوب يغلب، ثم الرئيسي.
  const tierRank = s => (s.tierUncounted ? 0 : 2) + (s.itemTier === TIER_SECONDARY ? 0 : 1);
  // ثلاثة مندوبين بالتوازي — أسرع لشركة كاملة دون ضغط ذاكرة يُذكر.
  for (let i = 0; i < repIds.length; i += 3) {
    const batch = await Promise.all(repIds.slice(i, i + 3).map(repId =>
      resolveSciRepSales(repId, { ...query, keepHandover: true }, exclusionSelect(select), viewerId).catch(() => null)));
    for (const r of batch) {
      if (!r) continue;
      fileIds = r.fileIds;
      if (r.itemTierMode) tierModes.add(r.itemTierMode);
      // مندوب مشترك داخل تقرير مجموعة: نصيب هذا المدير منه فقط.
      const sharedItems = r.rep?.id ? await sharedRepItemsForViewer(r.rep.id, viewerId) : null;
      for (const s of r.rawSales) {
        if (s.id == null) continue;
        if (sharedItems && !sharedItems.has(s.itemId)) continue;
        const prev = byId.get(s.id);
        // سطور مصدر (?sourceLines): لمن حُسب كل سطر داخل المجموعة — يكشف مندوباً من محافظة
        // أخرى دخل قائمة بغداد (مثلاً بلا ليدر مدير له).
        const via = query.sourceLines && r.rep?.name
          ? [...new Set([...(prev?._via ?? []), r.rep.name])] : undefined;
        if (!prev || tierRank(s) > tierRank(prev)) byId.set(s.id, via ? { ...s, _via: via } : s);
        else if (via) prev._via = via;
      }
      for (const l of r.areaLinks) areas.set(l.area.id, l);
      for (const l of r.itemLinks) items.set(l.item.id, l);
    }
  }
  const rawSales = await applySciExclusions([...byId.values()], fileIds, query, viewerId);
  return { rawSales, areaLinks: [...areas.values()], itemLinks: [...items.values()], fileIds, itemTierModes: [...tierModes] };
}

export async function getGroupReport(repIds, label, query = {}, viewerId = null) {
  const g = await resolveGroupSales(repIds, query, REPORT_SALES_SELECT, viewerId);
  return buildReport({
    rep: { id: 0, name: label || 'المجموعة', isActive: true, userId: null },
    commercialLinks: [], ...g,
  }, query);
}

// التصدير = أرقام الشاشة: ايتم ثانوي «خارج المجموع» (tierUncounted) لا يدخله.
export async function getGroupRawSalesForExport(repIds, query = {}, viewerId = null) {
  return (await resolveGroupSales(repIds, query, EXPORT_SALES_SELECT, viewerId)).rawSales.filter(s => !s.tierUncounted).map(withLinkedRowText);
}

/** صافي صفوف تقرير اللكوديشن لكل محافظة — الخريطة الجانبية تقرأه بدل توزيع byArea. */
// أول/آخر يوم مبيع في خلية محافظة — «المبيع لغاية» في «مندوبين المحافظات» من نفس صفوف الجدول
function spanDate(cell, s) {
  if (s.recordType === 'return' || !s.saleDate) return;
  const d = new Date(s.saleDate);
  if (!(d.getUTCFullYear() > 2000)) return;
  const k = d.toISOString().slice(0, 10);
  if (!cell.first || k < cell.first) cell.first = k;
  if (!cell.last || k > cell.last) cell.last = k;
}

function liquidationByProvince(rows) {
  const out = new Map();
  for (const s of rows) {
    if (!s.liqProvince) continue;
    const cell = out.get(s.liqProvince) ?? { province: s.liqProvince, totalQuantity: 0, totalValue: 0 };
    cell.totalQuantity += s.quantity;
    cell.totalValue += saleValueUSD(s);
    spanDate(cell, s);
    out.set(s.liqProvince, cell);
  }
  return [...out.values()];
}

/**
 * مبيع المسوّق لكل محافظة (province-map بلا liquidation): صفوف ملف المسوقين بلا منطقة
 * (منطقة «غير محدد») ومحافظتها في الصف نفسه (rawData.province من اسم المندوب «… / مسوقين /
 * كربلاء») — توزيع byArea كان يُسقطها فيبقى المسوّق «—» رغم ربط اسمه. المحافظة: محافظة
 * المنطقة، ثم منطقة بنفس الاسم لها محافظة، ثم عمود المحافظة في الصف (كـ loadConditionSheets).
 * condValue = صفوف ملفات اللكوديشن (ملف المسوقين) — عمود «اللكوديشن» للمسوّق.
 */
let rowProvinceCtx = null; // { at, promise }
async function loadRowProvinceCtx() {
  if (rowProvinceCtx && Date.now() - rowProvinceCtx.at < 5 * 60_000) return rowProvinceCtx.promise;
  const promise = (async () => {
    const [provinces, areas] = await Promise.all([
      prisma.province.findMany({ select: { id: true, name: true, aliases: true } }),
      prisma.area.findMany({ where: { provinceId: { not: null } }, select: { id: true, name: true, province: { select: { name: true } } } }),
    ]);
    const byId = new Map(areas.map(a => [a.id, a.province.name]));
    const byName = new Map();
    for (const a of areas) { const k = normalizeAreaName(a.name); if (k && !byName.has(k)) byName.set(k, a.province.name); }
    return { lookup: buildProvinceLookup(provinces), byId, byName };
  })();
  rowProvinceCtx = { at: Date.now(), promise };
  promise.catch(() => { if (rowProvinceCtx?.promise === promise) rowProvinceCtx = null; });
  return promise;
}
/** محافظة صف واحد كما يعدّها مبيع المسوّق في المحافظة (rowProvinceTotals) — '' إن لم تُعرف. */
function rowProvinceOf(s, { lookup, byId, byName }) {
  // صف ملف المسوقين يحمل محافظته صراحةً (rawData.province من client_city/اسم المسوق) — تُقدَّم على
  // محافظة المنطقة: أسماء المناطق تتكرر بين المحافظات («حي العامل»، «حي الحسين» في بغداد،
  // «شارع الاطباء» في واسط) فكان صف مسوق كربلاء يُنسب لبغداد ويسقط من محافظته (12-14: 52 صفاً).
  if (typeof s.rawData === 'string' && s.rawData.includes('"province":"')) {
    let raw = null;
    try { raw = JSON.parse(s.rawData); } catch { raw = null; }
    const own = raw?.province && (raw.channel === 'province' || raw.source === 'warehouse-gap-template') ? matchProvinceName(raw.province, lookup)?.name : '';
    if (own) return own;
  }
  const areaName = s.area?.name && s.area.name.trim() !== 'غير محدد' ? s.area.name : '';
  // منطقة «غير محدد» (صفوف ملف المسوقين بلا منطقة) مسنَدة لبغداد في الإنتاج — محافظتها لا تُعتمد،
  // وإلا ذهب لكوديشن كل مسوق لبغداد وسقط من محافظته (12-03). المحافظة من عمود الصف نفسه.
  let prov = areaName ? (byId.get(s.area?.id) || byName.get(normalizeAreaName(areaName)) || matchProvinceName(areaName, lookup)?.name || '') : '';
  if (!prov && typeof s.rawData === 'string') {
    let raw = null;
    try { raw = JSON.parse(s.rawData); } catch { raw = null; }
    const col = raw ? (raw.province || extractRawColumnValue(raw, PROVINCE_COLUMN_ALIASES)) : '';
    prov = (col && matchProvinceName(col, lookup)?.name) || '';
  }
  return prov;
}
async function rowProvinceTotals(rows) {
  const ctx = await loadRowProvinceCtx();
  const out = new Map();
  for (const s of rows) {
    const prov = rowProvinceOf(s, ctx);
    if (!prov) continue;
    const cell = out.get(prov) ?? { province: prov, totalQuantity: 0, totalValue: 0, condValue: 0 };
    const v = saleValueUSD(s);
    cell.totalQuantity += s.quantity;
    cell.totalValue += v;
    if (!s.transit && String(s.uploadedFile?.mergeGroup ?? '').endsWith(`|${CONDITION_VARIANT}`)) cell.condValue += v;
    spanDate(cell, s);
    out.set(prov, cell);
  }
  return [...out.values()];
}

// ── سطور مبيع المسوّق في محافظة («مسوقو المحافظات» ← الضغط على اسمه) ──────────
// نفس صفوف رقمه في جدول الأسماء (getReport بـ rowProvinces → byRowProvince) فمجموعها يطابقه:
// ملف المسوقين + لكوديشن التطبيق + ترانزيت صيدلياته. القيم بالدولار، والواجهة تجمعها بالايتم.
const ML_INVOICE_RE = /رقم\s*(ال)?(فاتور|طلب)|invoice|^id$/i;
const ML_WAREHOUSE_RE = /مذخر|warehouse|distributor|associated/i;
const ML_WAREHOUSE_NOT_RE = /رقم|حال|طلبي|number|status|no\b/i;
const ML_COMPANY_RE = /^(ال)?صنف$|^company$/i;
const ML_BONUS_RE = /بونص|bonus/i;
const ML_SOURCE_LABEL = {
  'telegram-order': 'بوت تلكرام', 'viber-order': 'إضافة يدوية من التطبيق', 'whatsapp-order': 'بوت واتساب',
  'warehouse-gap-template': 'ملف المسوقين', 'manual-invoice': 'فاتورة يدوية',
};
const mlCol = (raw, re, notRe = null) => {
  const k = Object.keys(raw).find(x => re.test(x.trim()) && !(notRe && notRe.test(x)) && String(raw[x] ?? '').trim() !== '');
  return k ? raw[k] : null;
};
export async function getMarketerLines(id, query = {}, viewerId = null) {
  const rep = await assertExists(id);
  // المحافظة تُحصر هنا بمحافظة الصف (كرقم الجدول)، لا بمسار اللكوديشن
  const { province: _p, ...rest } = query;
  const q = { ...rest, liquidation: false, rowProvinces: true };
  const resolved = await resolveReportSales(id, q, { ...REPORT_SALES_SELECT, id: true }, viewerId);
  const onlyItems = await managerItemsForProvinceRep(id, viewerId);
  const rows = resolved.rawSales.filter(s => !s.tierUncounted && (!onlyItems || onlyItems.has(s.itemId)));
  const ctx = await loadRowProvinceCtx();
  const want = query.province ? (matchProvinceName(query.province, ctx.lookup)?.name || String(query.province).trim()) : null;
  const lines = [];
  for (const s of rows) {
    const prov = rowProvinceOf(s, ctx);
    if (want && prov !== want) continue;
    let raw = {};
    if (typeof s.rawData === 'string') { try { raw = JSON.parse(s.rawData) || {}; } catch { raw = {}; } }
    else if (s.rawData && typeof s.rawData === 'object') raw = s.rawData;
    const sign = String(s.recordType ?? '').trim().toLowerCase() === 'return' ? -1 : 1;
    const condition = String(s.uploadedFile?.mergeGroup ?? '').endsWith(`|${CONDITION_VARIANT}`);
    const d = s.saleDate ? new Date(s.saleDate) : null;
    const source = sign < 0 ? 'إرجاع'
      : s.transit ? 'ترانزيت المكتب'
      : condition ? (ML_SOURCE_LABEL[raw.source] || 'ملف اللكوديشن')
      : s.uploadedFile?.sourceSystem === 'mercato' ? 'ميركاتو' : 'المكتب';
    lines.push({
      // سطر من ملف المسوقين المرفوع: تُعدَّل خاناته من النافذة (marketerLineEdit.js)
      saleId: s.id, editable: condition && !s.transit && sign > 0 && isProvinceUploadRow(raw, s.representative?.name),
      date: d && d.getUTCFullYear() > 1971 ? d.toISOString().slice(0, 10) : '',
      invoice: String(raw.invoiceNumber ?? mlCol(raw, ML_INVOICE_RE) ?? '').trim(),
      pharmacy: String(raw.pharmacy || s.customer?.name || '').trim(),
      area: s.area?.name && s.area.name.trim() !== 'غير محدد' ? s.area.name : '',
      province: prov,
      warehouse: String(raw.warehouse ?? mlCol(raw, ML_WAREHOUSE_RE, ML_WAREHOUSE_NOT_RE) ?? '').trim(),
      itemId: s.itemId ?? null, item: s.item?.name ?? (s.itemId ? `#${s.itemId}` : ''),
      company: String(raw.company ?? mlCol(raw, ML_COMPANY_RE) ?? '').trim(),
      quantity: sign * (s.quantity || 0), bonus: Number(raw.bonus ?? mlCol(raw, ML_BONUS_RE)) || 0,
      usd: +(sign * saleValueUSD(s)).toFixed(4), source,
    });
  }
  // شركة الايتم من الكتالوج لسطر بلا شركة
  const missing = [...new Set(lines.filter(l => !l.company && l.itemId).map(l => l.itemId))];
  if (missing.length) {
    const items = await prisma.item.findMany({ where: { id: { in: missing } }, select: { id: true, company: { select: { name: true } }, scientificCompany: { select: { name: true } } } });
    const co = new Map(items.map(i => [i.id, i.company?.name || i.scientificCompany?.name || '']));
    for (const l of lines) if (!l.company && l.itemId) l.company = co.get(l.itemId) || '';
  }
  lines.sort((a, b) => (b.date || '').localeCompare(a.date || '') || a.pharmacy.localeCompare(b.pharmacy, 'ar'));
  return { repId: rep.id, repName: rep.name, province: want, rows: lines };
}

async function buildReport(resolved, query) {
  const { rep, commercialLinks, areaLinks, itemLinks, fileIds } = resolved;
  // ايتمات المسوّق الثانوية «خارج المجموع» (tierUncounted) تُطرح من كل الأرقام هنا، وتبقى
  // في allRows لجدول المقارنة byItemTier أدناه. بلا فئات ← allRows كما هي.
  const tierModes = resolved.itemTierModes ?? (resolved.itemTierMode ? [resolved.itemTierMode] : []);
  const allRows = resolved.rawSales;
  const rawSales = tierModes.length ? allRows.filter(s => !s.tierUncounted) : allRows;

  // Reports/exports must show the rep's CURRENT name, not the static `name` column
  // (which is only set once at auto-creation and can drift — e.g. a Super Admin
  // renaming the linked User's displayName doesn't retroactively touch this row).
  // ScientificRepsPage already resolves the live name the same way for user-linked
  // reps; mirror that here so exports can never lag behind a rename.
  let displayName = rep.name;
  if (rep.userId) {
    const linkedUserRow = await prisma.user.findUnique({ where: { id: rep.userId }, select: { displayName: true, username: true } });
    if (linkedUserRow) displayName = linkedUserRow.displayName || linkedUserRow.username;
  }
  // حساب استلمه مندوب جديد: اسم صاحب الحساب في المدى المعروض (شهر قديم = الاسم القديم).
  const repPeriod = rep.id ? await loadRepPeriod(rep.id) : null;
  const named = repPeriod ? nameForRange(displayName, repPeriod.history, query.startDate, query.endDate) : null;
  if (named) displayName = named.name;
  const period = repPeriod && (repPeriod.start || repPeriod.history.length)
    ? { ...periodJson(repPeriod), formerNames: named?.formerNames ?? [] }
    : null;

  // تقرير اللكوديشن قد يحوي مبيعات مؤكدة بلا أي ملف مفعّل.
  if ((!fileIds || fileIds.length === 0) && rawSales.length === 0) {
    return {
      scientificRep: { id: rep.id, name: displayName, isActive: rep.isActive, period },
      assignedCommercialReps: commercialLinks.map(l => l.commercialRep),
      assignedAreas: areaLinks.map(l => l.area),
      assignedItems: itemLinks.map(l => l.item),
      dateRange: { startDate: query.startDate ?? null, endDate: query.endDate ?? null },
      summary: { totalQuantity: 0, totalValue: 0, orderCount: 0 },
      byArea: [], byItem: [], byRep: [], bySource: null, warehouses: [],
    };
  }

  // بلا recordType محدَّد: الناتج صافٍ (مبيع ناقص إرجاع) — نقلب إشارة صفوف
  // الإرجاع قبل التجميع. استدعاءات ReportsPage التي تطلب recordType='sale'|
  // 'return' صراحةً (لتطرح هي بنفسها لاحقاً) تبقى كما هي — القيم موجبة دائماً،
  // وإلا صار طرحها هناك يُضيف بدل أن يطرح (سالب سالب = زائد).
  const signRows = rows => (query.recordType
    ? rows
    : rows.map(s => (String(s.recordType ?? '').trim().toLowerCase() === 'return'
        ? { ...s, quantity: -s.quantity, totalValue: -s.totalValue }
        : s)));
  const salesForAggregation = signRows(rawSales);

  const aggregated = aggregateSalesWithReps(salesForAggregation);
  console.log('[SciRep.getReport] aggregated totals:', JSON.stringify(aggregated.totals), 'rows:', rawSales.length);
  const { totals, byArea, byItem, byRep } = aggregated;

  // استلم الحساب داخل المدى المعروض: كم من هذا المبيع من يوم مباشرته.
  const soldIn = (inside) => {
    const { totalQuantity, totalValue } = aggregateSalesWithReps(salesForAggregation.filter(inside)).totals;
    return { totalQuantity, totalValue, orderCount: countDistinctOrders(rawSales.filter(s => inside(s) && String(s.recordType ?? '').trim().toLowerCase() !== 'return')) };
  };
  if (period?.source === 'handover' && !(query.startDate && new Date(query.startDate) >= repPeriod.start)
    && !(query.endDate && new Date(query.endDate) < repPeriod.start)) {
    period.since = soldIn(s => s.saleDate && new Date(s.saleDate) >= repPeriod.start);
  }
  // ومبيع كل صاحب سابق للحساب في فترته داخل المعروض (names بترتيب endsAt كالتاريخ نفسه).
  if (period?.names?.length) {
    let from = null;
    repPeriod.history.filter(h => !h.isAlias).forEach((h, i) => {
      const lo = from, hi = new Date(h.endsAt);
      from = hi;
      if ((query.startDate && new Date(query.startDate) >= hi) || (lo && query.endDate && new Date(query.endDate) < lo)) return;
      period.names[i].sold = soldIn(s => s.saleDate && new Date(s.saleDate) < hi && (!lo || new Date(s.saleDate) >= lo));
    });
  }

  // عدد الطلبيات الفعلي (لا عدد أسطر المبيعات) — يستثني صفوف الإرجاع دائماً، فهي
  // ليست طلبيات جديدة. راجع lib/orderKey.js لتفصيل بناء المفتاح.
  const orderCount = countDistinctOrders(rawSales.filter(s => String(s.recordType ?? '').trim().toLowerCase() !== 'return'));
  // أول طلبية مؤرَّخة في المدى (لا إرجاع، لا صفوف «بلا تاريخ» 1970) — لشارة
  // «أول طلبية بالشهر» في صفحة التحفيز (rep-followup/race.js).
  let firstOrderAt = null;
  for (const s of rawSales) {
    if (String(s.recordType ?? '').trim().toLowerCase() === 'return' || !s.saleDate) continue;
    const d = new Date(s.saleDate);
    if (d.getUTCFullYear() < 2000) continue;
    if (!firstOrderAt || d < firstOrderAt) firstOrderAt = d;
  }

  // ── توزيع حسب مصدر الملف (مكتب/ميركاتو) ────────────────────────────────
  // يُستعمل في الواجهة لعرض صندوق صغير يوضّح مساهمة كل نوع ملف حين يُدمَجان
  // معاً في نفس التحليل، وفي التصدير لبناء شيت «مبيعات ميركاتو» منفصل.
  // hasOffice/hasMercato وحدهما يحكمان إظهار ذلك — لا الإجماليات نفسها (قد
  // تكون قيمة أحد الجانبين صفراً فعلياً وله صفوف حقيقية بالمقابل).
  // طلبيات الترانزيت (صفوف ملف المكتب، s.transit) تُعدّ كوديشن لا Office.
  // صف اليزن لمسوّق مصدر مكتبه المذخر (officeViaWarehouse) = Office لا Mercato — lib/pharmacyRep.js.
  const isOfficeSrc  = s => s.officeViaWarehouse || (s.uploadedFile?.sourceSystem !== 'mercato' && !s.transit);
  const isMercatoSrc = s => s.uploadedFile?.sourceSystem === 'mercato' && !s.officeViaWarehouse;
  const officeRows  = salesForAggregation.filter(isOfficeSrc);
  const mercatoRows = salesForAggregation.filter(isMercatoSrc);
  // عدد الطلبيات لكل مصدر على حدة — من rawSales (لا salesForAggregation) لأن
  // orderCount أعلاه يُحسب منها أيضاً، ونفس استثناء صفوف الإرجاع.
  const isOrderRow = s => String(s.recordType ?? '').trim().toLowerCase() !== 'return';
  const officeOrderRows  = rawSales.filter(s => isOfficeSrc(s) && isOrderRow(s));
  const mercatoOrderRows = rawSales.filter(s => isMercatoSrc(s) && isOrderRow(s));
  const isConditionFileRow = s => String(s.uploadedFile?.mergeGroup ?? '').endsWith(`|${CONDITION_VARIANT}`);
  const isConditionRow   = s => !!s.transit || isConditionFileRow(s);
  const conditionRows    = salesForAggregation.filter(isConditionRow);
  const conditionOrderRows = rawSales.filter(s => isConditionRow(s) && isOrderRow(s));

  // ?sourceLines=office|mercato|condition — سطور مصدر واحد كما وردت في الملف (rawData)،
  // لسهم صندوق Office/Mercato/Liquidation في التقرير. نفس فرز bySource أدناه بالضبط
  // (ميركاتو بدون ملف اللكوديشن، كسطر Mercato المعروض).
  if (query.sourceLines) {
    const pickSrc = query.sourceLines === 'office' ? isOfficeSrc
      : query.sourceLines === 'mercato' ? (s => isMercatoSrc(s) && !isConditionFileRow(s))
      : isConditionRow;
    const parsed = rawSales.filter(pickSrc).map(s => {
      let raw = s.rawData;
      if (typeof raw === 'string') { try { raw = JSON.parse(raw); } catch { raw = null; } }
      return { s, raw };
    });
    // الصف المُدخل من التطبيق يُعرض باسم ايتمه المرتبط الآن وشركته (conditionRowText.js).
    const shapedIds = [...new Set(parsed.filter(p => p.raw?._mercatoShaped && p.s.itemId).map(p => p.s.itemId))];
    const linkedItems = new Map(shapedIds.length
      ? (await prisma.item.findMany({ where: { id: { in: shapedIds } }, select: { id: true, name: true, scientificCompany: { select: { name: true } }, company: { select: { name: true } } } })).map(i => [i.id, i])
      : []);
    const lines = parsed.map(({ s, raw: fileRaw }) => {
      const raw = linkedRowText(fileRaw, linkedItems.get(s.itemId));
      return {
        date: s.saleDate ? new Date(s.saleDate).toISOString().slice(0, 10) : null,
        type: String(s.recordType ?? '').trim().toLowerCase() === 'return' ? 'return' : 'sale',
        item: s.item?.name ?? null, area: s.area?.name ?? null, pharmacy: s.customer?.name ?? null,
        rep: s.representative?.name ?? null, quantity: s.quantity, value: s.totalValue,
        via: s._via?.join('، ') ?? null,
        currency: s.uploadedFile?.detectedCurrency ?? null,
        raw: raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : null,
      };
    });
    lines.sort((a, b) => (a.date || '').localeCompare(b.date || ''));
    return { sourceLines: query.sourceLines, rows: lines };
  }
  const bySource = (officeRows.length > 0 || mercatoRows.length > 0 || conditionRows.length > 0) ? {
    office:     { totalQuantity: aggregateSalesWithReps(officeRows).totals.totalQuantity,  totalValue: aggregateSalesWithReps(officeRows).totals.totalValue,  orderCount: countDistinctOrders(officeOrderRows) },
    mercato:    { totalQuantity: aggregateSalesWithReps(mercatoRows).totals.totalQuantity, totalValue: aggregateSalesWithReps(mercatoRows).totals.totalValue, orderCount: countDistinctOrders(mercatoOrderRows) },
    // ملف الكوديشن (طلبيات البوت/الفواتير) جزءٌ من ميركاتو أعلاه — يُعرض كسطر
    // فرعي «Liquidation» للتجربة، ولا يُطرح من mercato. + طلبيات الترانزيت من
    // ملف المكتب (مطروحة من office أعلاه)، فـ office + mercatoOnly + condition = الكل.
    condition:  { totalQuantity: aggregateSalesWithReps(conditionRows).totals.totalQuantity, totalValue: aggregateSalesWithReps(conditionRows).totals.totalValue, orderCount: countDistinctOrders(conditionOrderRows) },
    hasOffice:  officeRows.length > 0,
    hasMercato: mercatoRows.length > 0,
    // ميركاتو بدون الكوديشن — الواجهة تعرضه بدل mercato حين يوجد كوديشن، كي
    // تُجمَع الأسطر الثلاثة (Office + Mercato + Liquidation) إلى الإجمالي.
    mercatoOnly: { totalQuantity: aggregateSalesWithReps(mercatoRows.filter(s => !isConditionFileRow(s))).totals.totalQuantity, totalValue: aggregateSalesWithReps(mercatoRows.filter(s => !isConditionFileRow(s))).totals.totalValue, orderCount: countDistinctOrders(mercatoOrderRows.filter(s => !isConditionFileRow(s))) },
    hasCondition: conditionRows.length > 0,
  } : null;

  // أسماء المذاخر (مكتب لا يملك مذاخر أصلاً) وعدد طلبياتها وصافي قيمتها، على
  // مستوى المندوب العلمي كاملاً (كل مناديبه التجاريين معاً) — يُستهلك من
  // القائمة الثانوية «كل المندوبين العلميين». عدد الطلبيات من mercatoOrderRows
  // (تستثني الإرجاع، كـ bySource.mercato.orderCount أعلاه)، والقيمة من
  // mercatoRows (مبيع + إرجاع بإشارة معكوسة، كـ bySource.mercato.totalValue
  // أعلاه) فتبقى صافية لا مبيع خام.
  const warehouses = groupOrdersByWarehouse(
    mercatoOrderRows,
    mercatoRows.map(s => ({ rawData: s.rawData, value: saleValueUSD(s) })),
  );

  // ── توزيع حسب تصنيف «معلومات الزبون» (علمي/تجاري/فارمسي، والباقي بلا تصنيف كميركاتو) ──
  const classRows = { scientific: [], commercial: [], pharmacy: [], other: [] };
  for (const s of salesForAggregation) classRows[customerInfoClassOf(s.customerInfoNorm)].push(s);
  const byCustomerClass = Object.fromEntries(Object.entries(classRows).map(([k, rows]) => {
    const a = aggregateSalesWithReps(rows);
    const slim = (list, nameKey) => list.map(r => ({ name: r[nameKey], totalQuantity: r.totalQuantity, totalValue: r.totalValue }));
    // byArea/byItem/byRep لكل تصنيف — الجدول السفلي حين يُفعَّل زر التصنيف.
    return [k, { totalQuantity: a.totals.totalQuantity, totalValue: a.totals.totalValue,
      byArea: slim(a.byArea, 'areaName'), byItem: slim(a.byItem, 'itemName'), byRep: slim(a.byRep, 'repName') }];
  }));

  // ── فئات ايتمات المسوّق: رئيسية / ثانوية (lib/itemTiers.js) ──
  // من كل الصفوف لا المحسوبة فقط: الثانوية «خارج المجموع» تظهر هنا للمقارنة. modes لكل
  // عضو بفئات (تقرير المجموعة قد يخلط أوضاعاً). null = لا فئات لهذا التقرير.
  let byItemTier = null;
  if (tierModes.length) {
    const parts = { main: [], secondary: [] };
    for (const s of allRows) parts[s.itemTier === TIER_SECONDARY ? 'secondary' : 'main'].push(s);
    const slim = (list, nameKey) => list.map(r => ({ name: r[nameKey], totalQuantity: r.totalQuantity, totalValue: r.totalValue }));
    byItemTier = { modes: tierModes };
    for (const [k, rows] of Object.entries(parts)) {
      const a = aggregateSalesWithReps(signRows(rows));
      byItemTier[k] = {
        totalQuantity: a.totals.totalQuantity, totalValue: a.totals.totalValue,
        orderCount: countDistinctOrders(rows.filter(isOrderRow)),
        byArea: slim(a.byArea, 'areaName'), byItem: slim(a.byItem, 'itemName'), byRep: slim(a.byRep, 'repName'),
      };
    }
  }

  return {
    scientificRep: { id: rep.id, name: displayName, isActive: rep.isActive, period },
    assignedCommercialReps: commercialLinks.map(l => l.commercialRep),
    assignedAreas: areaLinks.map(l => l.area),
    assignedItems: itemLinks.map(l => l.item),
    dateRange: { startDate: query.startDate ?? null, endDate: query.endDate ?? null },
    summary: { totalQuantity: totals.totalQuantity, totalValue: totals.totalValue, orderCount },
    firstOrderAt,
    byArea,
    byItem,
    byRep,
    bySource,
    byCustomerClass,
    byItemTier,
    warehouses,
    repSaleDuplicates: resolved.repSaleDuplicates ?? 0,
    byLiqProvince: query.liquidation ? liquidationByProvince(salesForAggregation) : null,
    byRowProvince: query.rowProvinces && !query.liquidation && isPharmacyRep(rep) ? await rowProvinceTotals(salesForAggregation) : null,
    _debug: {
      fileIds,
      sharedFileIds: resolved.sharedFileIds,
      nonSharedFileIds: resolved.nonSharedFileIds,
      linkedUserId: resolved.linkedUserId,
      nameMatchIds: resolved.nameMatchIds,
      mercatoNameMatchIds: resolved.mercatoNameMatchIds,
      explicitCommRepIds: resolved.explicitCommRepIds,
      expandedCommRepIds: resolved.expandedCommRepIds,
      areaIds: resolved.areaIds,
      itemIds: resolved.itemIds,
      rawRowCount: rawSales.length,
      totals,
    },
  };
}

/**
 * ملخص صافي المبيع + طلبيات المكتب/المذخر + أسماء المذاخر لكل مندوب علمي من
 * قائمة معرّفات، دفعة واحدة — يُستهلك من القائمة الثانوية «كل المندوبين
 * العلميين» بدل فتح كل مندوب على حدة. يُعيد استعمال getReport() (وبالتالي كل
 * فحوصات نطاق/مشاركة الملفات فيها) لكل مندوب — بلا recordType محدَّد فالقيمة
 * الناتجة صافية (مبيع ناقص إرجاع) مباشرة من استدعاء واحد لكل مندوب.
 */
export async function getWarehouseSummaryForReps(repIds, query = {}, viewerId = null) {
  const results = await Promise.all(repIds.map(async (id) => {
    try {
      const r = await getReport(id, query, viewerId);
      return {
        id: r.scientificRep.id,
        name: r.scientificRep.name,
        netValue: r.summary.totalValue,
        officeOrderCount: r.bySource?.office.orderCount ?? 0,
        officeValue: r.bySource?.office.totalValue ?? 0,
        warehouseOrderCount: r.bySource?.mercato.orderCount ?? 0,
        // صافي قيمة طلبيات المذخر (ميركاتو) — يُعرض بجانب عددها في القائمة
        warehouseValue: r.bySource?.mercato.totalValue ?? 0,
        warehouses: r.warehouses ?? [],
        // صافي كل تصنيف «معلومات الزبون» — أعمدة علمي/مذاخر/تجاري/فارمسي حين يُفعَّل زر التصنيف.
        byClass: Object.fromEntries(Object.entries(r.byCustomerClass ?? {}).map(([k, c]) => [k, c.totalValue])),
        // صافي كل ايتم (كمية + قيمة) — عرض «حسب الايتم»: تارگت / محقق / غير محقق / المبالغ.
        items: (r.byItem ?? []).map(i => ({ itemId: i.itemId, itemName: i.itemName, qty: i.totalQuantity, value: i.totalValue })),
        targets: [],
      };
    } catch {
      return { id, name: `#${id}`, netValue: 0, officeOrderCount: 0, officeValue: 0, warehouseOrderCount: 0, warehouseValue: 0, warehouses: [], byClass: {}, items: [], targets: [] };
    }
  }));
  await attachItemTargets(results, query.targetPeriod, viewerId);
  return results.sort((a, b) => b.netValue - a.netValue);
}

/**
 * تارگت كل مندوب لكل ايتم للشهر المعروض (RepItemTarget, repType='scientific').
 * المندوب المشترك: مدير الشركة يرى تارگت ايتماته فقط (نفس /api/targets).
 */
async function attachItemTargets(results, period, viewerId) {
  if (!period || results.length === 0) return;
  const rows = await prisma.repItemTarget.findMany({
    where: { repType: 'scientific', repId: { in: results.map(r => r.id) }, month: period.month, year: period.year, target: { gt: 0 } },
    select: { repId: true, itemId: true, target: true, item: { select: { name: true } } },
  });
  const byRep = new Map();
  for (const t of rows) {
    if (!byRep.has(t.repId)) byRep.set(t.repId, []);
    byRep.get(t.repId).push({ itemId: t.itemId, itemName: t.item?.name ?? `#${t.itemId}`, target: t.target });
  }
  for (const r of results) {
    const list = byRep.get(r.id);
    if (!list) continue;
    const allowed = await sharedRepItemsForViewer(r.id, viewerId);
    r.targets = allowed ? list.filter(t => allowed.has(t.itemId)) : list;
  }
}

/**
 * خريطة العراق: صافي مبيع كل مندوب علمي موزَّعاً على محافظات مناطقه — باستثناء
 * بغداد (المندوبون العلميون للمحافظات فقط). يعيد استعمال getReport() لكل مندوب
 * (نفس نطاق الملفات/المشاركة/الحظر، وبلا recordType فالقيمة صافية)، ثم يوزّع
 * byArea على Area.province. المندوب بمناطق في عدة محافظات يظهر في كلٍّ منها
 * بحصّته هناك؛ والمندوب المُسنَد إليه محافظة بلا مبيع يظهر بصفر ليُعرف أنه موجود.
 *
 * المسوق (فارمسي) يُعرض في محافظات انتمائه فقط (أكثرية مناطقه، marketerHomeProvinces):
 * مسوق بغداد بمنطقة من محافظة لا يصير من مسوقيها. ومبيع تلك المنطقة يبقى في مجموع
 * المحافظة لأن مجموعها يُحسب من /api/reports/overall لا من هذه القائمة.
 * كل صف يحمل `leader`: تيم ليدر مسوقي المحافظة (null إن لم يوجد).
 *
 * «مدير المسوقين»: مسوقون فقط وفي المحافظات المسنَدة له فقط (marketersManagerScope.js).
 */
/** ما تحتاجه خريطة المحافظات من تقرير المندوب — نفس صفوف getReport بلا بقية جداوله. */
async function getMapReport(id, query, viewerId) {
  const onlyItems = await managerItemsForProvinceRep(id, viewerId);
  const { rep, areaLinks, rawSales, fileIds } = await resolveReportSales(id, query, REPORT_SALES_SELECT, viewerId);
  const rows = rawSales
    .filter(s => (!onlyItems || onlyItems.has(s.itemId)) && !s.tierUncounted)
    .map(s => (String(s.recordType ?? '').trim().toLowerCase() === 'return' ? { ...s, quantity: -s.quantity, totalValue: -s.totalValue } : s));
  const account = rep.userId ? (await refUsers()).byId.get(rep.userId) : null;
  const name = account ? account.displayName || account.username : rep.name;
  const { history } = await loadRepPeriod(id);
  const hasFiles = fileIds?.length > 0;
  return {
    scientificRep: { id: rep.id, name: nameForRange(name, history, query.startDate, query.endDate).name },
    assignedAreas: areaLinks.map(l => l.area),
    byArea: aggregateSalesWithReps(rows).byArea,
    byLiqProvince: query.liquidation && hasFiles ? liquidationByProvince(rows) : null,
    byRowProvince: query.rowProvinces && hasFiles && isPharmacyRep(rep) ? await rowProvinceTotals(rows) : null,
  };
}

export async function getProvinceMapForReps(requestedRepIds, query = {}, viewerId = null) {
  const tStart = Date.now();
  // مدير الشركة يرى مندوبي فريقه فقط: قائمته تضم أيضاً مندوبي شركاته الثانوية في الفرق.
  const seat = await loadManagerSeat(viewerId);
  let repIds = seat ? await repIdsInManagerTeam(seat, requestedRepIds) : requestedRepIds;
  const marketersScope = await loadMarketersManagerScope(viewerId);
  if (marketersScope) {
    if (!marketersScope.provinces.length) return [];
    const rows = await prisma.scientificRepresentative.findMany({ where: { id: { in: repIds }, repKind: PHARMACY_KIND }, select: { id: true } });
    repIds = rows.map(r => r.id);
  }
  // مواقع كل الحسابات دفعة واحدة: قراءتها لكل مندوب تعيد مسح جدول المناطق عشرات المرات.
  // rowProvinces: مبيع المسوّق لكل محافظة يشمل صفوف ملف المسوقين بلا منطقة (rowProvinceTotals)
  const repQuery = { ...query, rowProvinces: !query.liquidation, _prof: {}, _liqOnly: !!query.liquidation, _peers: new Map() };
  await primeReps(repIds);
  // صفوف ميركاتو واللكوديشن للكل دفعة واحدة بنافذة المطابقة الموسَّعة؛ كل مندوب يأخذ صفوفه منها.
  const mercatoIds = query.fileIds?.length ? (await refFileRows(query.fileIds)).filter(f => f.sourceSystem === 'mercato').map(f => f.id) : [];
  if (mercatoIds.length) repQuery._mercato = await loadMercatoRows(mercatoIds, { ...query, ...widenDateRange(query) });
  if (query.liquidation) {
    const accounts = await prisma.user.findMany({ where: { linkedRepId: { in: repIds } }, select: { id: true } });
    repQuery.repLocations = await loadRepLocations(accounts.map(u => u.id));
  }
  const tShared = Date.now();
  // دفعات صغيرة: عشرات المندوبين بالتوازي كانت تُحمِّل ذاكرة السيرفر (951MB) دفعة واحدة.
  const reports = [];
  for (let i = 0; i < repIds.length; i += 4) {
    const batch = await Promise.all(repIds.slice(i, i + 4).map(async (id) => {
      try { return await getMapReport(id, repQuery, viewerId); } catch (err) { console.error(`[province-map] rep ${id} report failed:`, err?.message?.slice(0, 400)); return null; }
    }));
    reports.push(...batch);
    await new Promise(r => setImmediate(r)); // معظم الحساب صار في الذاكرة: نترك بقية الطلبات تمرّ
  }
  const ok = reports.filter(Boolean);
  const tReports = Date.now();

  const areaIds = new Set();
  for (const r of ok) {
    for (const a of r.assignedAreas ?? []) areaIds.add(a.id);
    // منطقة حرة كتبها المندوب في مبيعه لا صف Area لها.
    for (const a of r.byArea ?? []) if (Number.isInteger(a.areaId)) areaIds.add(a.areaId);
  }
  const areas = areaIds.size
    ? await prisma.area.findMany({ where: { id: { in: [...areaIds] } }, select: { id: true, name: true, province: { select: { name: true } } } })
    : [];
  const provinceOfArea = new Map(areas.map(a => [a.id, a.province?.name ?? null]));
  // منطقة بلا محافظة لكن لها نسخة بنفس الاسم المطبَّع (Area مُنطاقة لكل حساب) عليها محافظة.
  if (areas.some(a => !a.province)) {
    const withProv = await prisma.area.findMany({ where: { provinceId: { not: null } }, select: { name: true, province: { select: { name: true } } } });
    const provByName = new Map();
    for (const a of withProv) { const k = normalizeArabic(a.name); if (!provByName.has(k)) provByName.set(k, a.province.name); }
    for (const a of areas) if (!a.province) provinceOfArea.set(a.id, provByName.get(normalizeArabic(a.name)) ?? null);
  }
  // محافظات مُعيَّنة مباشرة لحسابات المندوب (UserProvinceAssignment) — كثيرون يُعيَّنون هكذا لا بمناطق.
  const assignedProvinces = new Map(); // repId -> محافظات
  const okIds = ok.map(r => r.scientificRep.id);
  const [linkedUsers, kindRows] = await Promise.all([
    prisma.user.findMany({
      where: { linkedRepId: { in: okIds } },
      select: {
        id: true, linkedRepId: true, role: true,
        provinceAssignments: { select: { province: { select: { name: true } } } },
        subProvinceAssignments: { select: { subProvince: { select: { province: { select: { name: true } }, _count: { select: { areas: true } } } } } },
        managersOfUser: { select: { managerId: true, manager: { select: { linkedRepId: true } } } },
      },
    }),
    prisma.scientificRepresentative.findMany({ where: { id: { in: okIds } }, select: { id: true, repKind: true } }),
  ]);
  // قاعدة المستخدم (2026-11-18): المندوب العلمي يظهر في محافظة فقط إن كان تيم ليدر تلك المحافظة
  // (ProvinceTeam.leaderUserId) مُعيَّناً مديراً لحسابه — منطقة له هناك وحدها لا تكفي.
  const leadersOfProvince = new Map(); // اسم المحافظة → Set(userId للقادة)
  for (const t of await prisma.provinceTeam.findMany({
    where: { isActive: true, leaderUserId: { not: null } },
    select: { leaderUserId: true, province: { select: { name: true } } },
  })) {
    if (!leadersOfProvince.has(t.province.name)) leadersOfProvince.set(t.province.name, new Set());
    leadersOfProvince.get(t.province.name).add(t.leaderUserId);
  }
  const managersOfRep = new Map(); // repId → Set(userId للمدراء)
  for (const u of linkedUsers) {
    if (!managersOfRep.has(u.linkedRepId)) managersOfRep.set(u.linkedRepId, new Set());
    for (const m of u.managersOfUser ?? []) managersOfRep.get(u.linkedRepId).add(m.managerId);
  }
  // محافظة مقعد قائدها شاغر: لا قائد يُشترط — يظهر أعضاء فريقها المُعيَّنون صراحةً (ProvinceRepAssignment).
  const vacantMembers = new Map(); // اسم المحافظة → Set(repId)
  {
    const repOfUser = new Map(linkedUsers.map(u => [u.id, u.linkedRepId]));
    for (const t of await prisma.provinceTeam.findMany({
      where: { isActive: true, leaderUserId: null },
      select: { province: { select: { name: true } }, assignments: { where: { isActive: true }, select: { repUserId: true } } },
    })) {
      const prov = t.province.name;
      if (leadersOfProvince.has(prov)) continue;
      if (!vacantMembers.has(prov)) vacantMembers.set(prov, new Set());
      for (const a of t.assignments) { const rid = repOfUser.get(a.repUserId); if (rid) vacantMembers.get(prov).add(rid); }
    }
  }
  const underLeader = (prov, repId) => {
    const leaders = leadersOfProvince.get(prov);
    if (!leaders) return vacantMembers.get(prov)?.has(repId) ?? false;
    const mgrs = managersOfRep.get(repId);
    return !!mgrs && [...leaders].some(id => mgrs.has(id));
  };
  for (const u of linkedUsers) {
    if (!assignedProvinces.has(u.linkedRepId)) assignedProvinces.set(u.linkedRepId, new Set());
    for (const pa of u.provinceAssignments ?? []) assignedProvinces.get(u.linkedRepId).add(pa.province.name);
  }
  const isBaghdad = (n) => String(n ?? '').trim() === 'بغداد';

  // ── المسوقون: محافظات الانتماء + قائد كل محافظة ─────────────────────────────
  const marketerIds = new Set(kindRows.filter(isPharmacyRep).map(r => r.id));
  const usersOfRep = new Map();
  for (const u of linkedUsers) usersOfRep.set(u.linkedRepId, [...(usersOfRep.get(u.linkedRepId) ?? []), u]);
  const countBy = (ids) => {
    const counts = new Map();
    for (const id of new Set(ids)) {
      const prov = provinceOfArea.get(id);
      if (prov) counts.set(prov, (counts.get(prov) || 0) + 1);
    }
    return counts;
  };
  const marketers = ok.filter(r => marketerIds.has(r.scientificRep.id)).map(r => {
    const id = r.scientificRep.id;
    const users = usersOfRep.get(id) ?? [];
    const direct = [...(assignedProvinces.get(id) ?? [])];
    const counts = countBy((r.assignedAreas ?? []).map(a => a.id));
    // قسم مُسنَد كاملاً (الكرخ/الرصافة) يساوي كل مناطقه
    for (const u of users) for (const s of u.subProvinceAssignments ?? []) {
      const prov = s.subProvince.province.name;
      counts.set(prov, (counts.get(prov) || 0) + s.subProvince._count.areas);
    }
    // بلا تعيين مناطق (مبيع ميركاتو بالاسم مثلاً): المناطق التي باع فيها فعلاً
    const homes = direct.length || counts.size
      ? marketerHomeProvinces(direct, counts)
      : marketerHomeProvinces([], countBy((r.byArea ?? []).map(a => a.areaId)));
    return {
      id, name: r.scientificRep.name, homes,
      isLeader: users.some(u => u.role === 'team_leader'),
      managerIds: users.flatMap(u => (u.managersOfUser ?? []).map(m => m.manager.linkedRepId)).filter(Boolean),
    };
  });
  const homesOf = new Map(marketers.map(m => [m.id, new Set(m.homes)]));
  const marketerLeaders = pickMarketerLeaders(marketers);
  // مسوق خارج محافظات انتمائه لا يُعرض فيها؛ العلمي فقط تحت تيم ليدر المحافظة إن كان مديره
  const belongs = (prov, rep) => {
    const id = rep.scientificRep.id;
    if (homesOf.has(id)) return homesOf.get(id).has(prov);
    return underLeader(prov, id);
  };

  // provinceName -> repId -> { id, name, netValue, orderShare }
  const byProvince = new Map();
  const touch = (prov, rep) => {
    if (!prov || isBaghdad(prov) || !belongs(prov, rep)) return null;
    if (marketersScope && !marketersScope.provinces.includes(prov)) return null;
    if (!byProvince.has(prov)) byProvince.set(prov, new Map());
    const m = byProvince.get(prov);
    if (!m.has(rep.scientificRep.id)) {
      m.set(rep.scientificRep.id, { id: rep.scientificRep.id, name: rep.scientificRep.name, netValue: 0, netQty: 0, ...(marketerIds.has(rep.scientificRep.id) ? { netCond: 0 } : {}) });
    }
    return m.get(rep.scientificRep.id);
  };
  const provSpan = new Map(); // محافظة → { first, last } من الصفوف المحسوبة فقط
  const spanProv = (prov, p) => {
    if (!p.last) return;
    const c = provSpan.get(prov) ?? {};
    if (!c.first || p.first < c.first) c.first = p.first;
    if (!c.last || p.last > c.last) c.last = p.last;
    provSpan.set(prov, c);
  };
  for (const r of ok) {
    for (const a of r.assignedAreas ?? []) touch(provinceOfArea.get(a.id), r);
    for (const pn of assignedProvinces.get(r.scientificRep.id) ?? []) touch(pn, r);
    if (r.byLiqProvince) {
      for (const p of r.byLiqProvince) {
        const row = touch(p.province, r);
        if (row) { row.netValue += p.totalValue; row.netQty += p.totalQuantity; spanProv(p.province, p); }
      }
      continue;
    }
    if (r.byRowProvince && marketerIds.has(r.scientificRep.id)) {
      for (const p of r.byRowProvince) {
        const row = touch(p.province, r);
        if (row) { row.netValue += p.totalValue; row.netQty += p.totalQuantity; row.netCond += p.condValue; spanProv(p.province, p); }
      }
      continue;
    }
    for (const a of r.byArea ?? []) {
      const row = touch(provinceOfArea.get(a.areaId), r);
      if (row) { row.netValue += a.totalValue; row.netQty += a.totalQuantity; }
    }
  }
  const unowned = marketerIds.size && !query.liquidation
    ? await unownedProvinceTransit(query, [...marketerIds], marketersScope?.provinces ?? null).catch(() => new Map())
    : new Map();
  for (const prov of unowned.keys()) if (!byProvince.has(prov)) byProvince.set(prov, new Map());
  // قياس: أين يذهب وقت الخريطة (تقارير المندوبين مقابل التجميع).
  const prof = Object.entries(repQuery._prof).map(([k, v]) => `${k}=${v}`).join(' ');
  console.log(`[province-map] ${repIds.length} reps${query.liquidation ? ' liq' : ''} ${Date.now() - tStart}ms (shared ${tShared - tStart}ms, reports ${tReports - tShared}ms, rest ${Date.now() - tReports}ms)${prof ? ` stages(sum over reps, 4 parallel): ${prof}` : ''}`);
  return [...byProvince.entries()].map(([provinceName, m]) => {
    const reps = [...m.values()]
      .map(x => ({ ...x, netValue: +x.netValue.toFixed(2), ...(x.netCond != null ? { netCond: +x.netCond.toFixed(2) } : {}) }))
      .sort((a, b) => b.netValue - a.netValue);
    const extra = unowned.get(provinceName) ?? null;
    const total = reps.reduce((s, x) => s + x.netValue, 0) + (extra?.value ?? 0);
    return {
      provinceName, totalValue: +total.toFixed(2), reps, leader: marketerLeaders.get(provinceName) ?? null,
      ...(provSpan.get(provinceName) ? { firstDate: provSpan.get(provinceName).first, lastDate: provSpan.get(provinceName).last } : {}),
      ...(extra ? { unownedTransit: { value: +extra.value.toFixed(2), count: extra.count } } : {}),
    };
  }).sort((a, b) => b.totalValue - a.totalValue);
}

/**
 * ترانزيت «فارمسي» في محافظة بأكثر من مسوق ولم يُعرف صاحب صيدليته: لا يُنسب لأحدهم
 * (lib/provinceMarketerTransit.js) فيدخل مجموع المحافظة وحده. يُحسب فقط إن كان أحد مرشّحيه
 * ضمن المسوقين المعروضين. بالدولار كبقية أرقام province-map.
 * @returns {Promise<Map<string, {value:number, count:number}>>} اسم المحافظة → المجموع
 */
async function unownedProvinceTransit(query, shownRepIds, onlyProvinces) {
  const out = new Map();
  const officeFileIds = await officeFileIdsOf(query.fileIds ?? []);
  if (!officeFileIds.length) return out;
  const { index, owners } = await loadProvinceTransitContext();
  const shown = new Set(shownRepIds);
  const startDate = query.startDate ? new Date(query.startDate) : null;
  const endDate = query.endDate ? (() => { const d = new Date(query.endDate); d.setUTCHours(23, 59, 59, 999); return d; })() : null;
  const where = (startDate || endDate) ? { saleDate: { ...(startDate ? { gte: startDate } : {}), ...(endDate ? { lte: endDate } : {}) } } : null;
  const rows = await loadTransitSales({
    officeFileIds, lookupFileIds: query.fileIds, where, kind: 'pharmacy',
    select: { itemId: true, uploadedFile: { select: { detectedCurrency: true, exchangeRate: true } } },
  });
  for (const s of rows) {
    const t = s.transit;
    if (!t.areaNorm || !t.provinceName || t.provinceName.trim() === 'بغداد') continue;
    if (onlyProvinces && !onlyProvinces.includes(t.provinceName)) continue;
    const pick = pickProvinceTransitOwner(index.list, { areaNorm: t.areaNorm, itemId: s.itemId, info: normalizeArabic(t.customerInfo || ''), pharmacy: t.pharmacy }, owners);
    if (pick.how !== 'unowned' || !pick.candidates.some(id => shown.has(id))) continue;
    const cur = out.get(t.provinceName) ?? { value: 0, count: 0 };
    cur.value += saleValueUSD(s);
    cur.count += 1;
    out.set(t.provinceName, cur);
  }
  return out;
}

const EXPORT_SALES_SELECT = {
  quantity: true, totalValue: true, recordType: true, saleDate: true, rawData: true,
  areaId: true, itemId: true, customerId: true, uploadedFileId: true,
  // province احتياط للتصدير: يملأ خلية «محافظة» الفارغة (ملف بلا العمود، أو
  // خانات فارغة فيه) من مطابقة اسم المنطقة نفسها — «الفلوجة» → «الأنبار» مثلاً
  // عبر aliases في provinces.js — بدل تركها فارغة كما وردت حرفياً في الملف.
  area: { select: { id: true, name: true, province: { select: { name: true } } } },
  // الشركة احتياطٌ لعمود «الصنف» في صفوف الكوديشن/الفواتير اليدوية بالتصدير.
  item: { select: { id: true, name: true, company: { select: { name: true } }, scientificCompany: { select: { name: true } } } },
  representative: { select: { id: true, name: true } },
  // sourceSystem: يستعمله الفرونت لفصل صفوف ميركاتو في شيت تصدير منفصل حين
  // يُدمَج ملف ميركاتو مع ملف مكتب في نفس التصدير — راجع bySource في getReport.
  // mergeGroup: يميّز ملف اللكوديشن (لاحقة «|condition») لشيت «مبيعات اللكوديشن» منفصل.
  uploadedFile: { select: { detectedCurrency: true, exchangeRate: true, sourceSystem: true, mergeGroup: true } },
};

/**
 * Raw (non-aggregated) Sale rows for a scientific rep's Excel export.
 * Uses the EXACT same filter as getReport() via resolveSciRepSales(), so
 * export totals always match the on-screen report's totals.
 */
export async function getRawSalesForExport(id, query = {}, viewerId = null) {
  const { rawSales, fileIds } = await resolveReportSales(id, query, exclusionSelect(EXPORT_SALES_SELECT), viewerId);
  const rows = await applySciExclusions(rawSales.filter(s => !s.tierUncounted), fileIds, query, viewerId);
  // نفس نطاق getReport: التصدير يطابق ما على الشاشة
  const onlyItems = await managerItemsForProvinceRep(id, viewerId);
  return (onlyItems ? rows.filter(s => onlyItems.has(s.itemId)) : rows).map(withLinkedRowText);
}

/**
 * معرّفات صفوف Sale المنسوبة لمندوب/مسوّق — نفس resolveSciRepSales الذي يبني تقريره في
 * «التقارير» (مكتب بالتصنيف أو اليزن، ميركاتو باسمه، اللكوديشن). يستعمله Pharmacy Net كي
 * تكون صيدليات المسوّق هي نفسها مبيعاته في التقرير. مخزَّن 3 دقائق ببصمة الملفات.
 * @returns {Promise<Set<number>>}
 */
/**
 * صفوف «Liquidation» في تقرير المندوب/المسوّق (طلبيات الترانزيت + صفوف ملفات اللكوديشن) — نفس
 * resolveSciRepSales وbySource.condition في getReport، كي يعرض ملف اللكوديشن ما يعرضه التقرير.
 * @returns {Promise<Array<{id:number, transit:boolean}>>}
 */
export async function resolveRepLiquidationRows(repId, fileIds, range = null, viewerId = null) {
  if (!fileIds?.length) return [];
  const { rawSales } = await resolveSciRepSales(repId, { fileIds, recordType: 'sale', ...(range || {}) }, { ...REPORT_SALES_SELECT, id: true }, viewerId);
  const out = [];
  for (const s of rawSales) {
    if (s.id == null || s.tierUncounted) continue;
    if (s.transit || String(s.uploadedFile?.mergeGroup ?? '').endsWith(`|${CONDITION_VARIANT}`)) out.push({ id: s.id, transit: !!s.transit });
  }
  return out;
}

const repSaleIdsCache = new Map(); // key → { at, fp, promise }
export async function resolveRepSaleIds(repId, fileIds, viewerId = null) {
  const ids = [...new Set((fileIds || []).map(Number).filter(Number.isInteger))].sort((a, b) => a - b);
  if (!ids.length) return new Set();
  const key = `${repId}|${viewerId ?? ''}|${ids.join(',')}`;
  const agg = await prisma.sale.aggregate({ where: { uploadedFileId: { in: ids } }, _count: { _all: true }, _max: { id: true } });
  const fp = `${agg._count._all}|${agg._max.id ?? 0}`;
  const hit = repSaleIdsCache.get(key);
  if (hit && hit.fp === fp && Date.now() - hit.at < MARKETERS_TEAM_TTL_MS) return hit.promise;
  const promise = (async () => {
    const { rawSales } = await resolveSciRepSales(repId, { fileIds: ids, ignoreRepStart: true }, { ...REPORT_SALES_SELECT, id: true }, viewerId);
    const out = new Set();
    for (const s of rawSales) if (s.id != null && !s.tierUncounted) out.add(s.id);
    return out;
  })();
  repSaleIdsCache.set(key, { at: Date.now(), fp, promise });
  promise.catch(() => repSaleIdsCache.delete(key));
  if (repSaleIdsCache.size > 200) repSaleIdsCache.delete(repSaleIdsCache.keys().next().value);
  return promise;
}
