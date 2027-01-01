import ExternalIdentityFields, { externalIdentityDiff, fillFromAuto } from '../../components/ExternalIdentityFields';
import { useState, useEffect, useRef } from 'react';
import { useSuperAdmin } from '../../context/SuperAdminContext';
import { areaTreeInfo, expandAreaIds, toggleAreaIds } from '../../lib/areaTree';
import { FoldArrow, SUB_AREA_BG, foldedMark, useAreaFold } from '../../components/AreaFold';
import { AlsoHeld, AreaCoverageBar, uncoveredAreaIds, uncoveredStyle, useAreaCoverage } from '../../components/AreaCoverage';
import { Spinner, ErrBox, Modal, Field, btnStyle } from './OfficesPage';
import { getVisiblePageNodes, STANDALONE_FEATURES, FEATURE_PAGE_MAP, effectiveDisabledFeatures, enabledOptInFeatures } from '../../config/featureConfig';
import type { FeatureNode } from '../../config/featureConfig';
import UsersBulkImportModal from './UsersBulkImportModal';
import BulkFeatureToggleModal from './BulkFeatureToggleModal';
import NewUserAssignments from './NewUserAssignments';
import UserItemTiersTab from './UserItemTiersTab';
import UsersDirectory from './UsersDirectory';
import { RenameModeDialog, SalesStartField, type RenameChoice } from '../../components/RepPeriods';
import type { ProvSeat } from './ProvinceSeatsPanel';
import type { ProvMarketer, ProvMarketerManager } from './ProvinceMarketersPanel';
import { ROLES, PHARMACY_FORM_ROLES, PHARMACY_ROLE_OF, OFFICE_SCOPED_ROLES, isMarketer, formRoleOf, roleLabelOf } from './usersCommon';
import type { ProvTeam, UserRow } from './usersCommon';
import { TabPill, SectionHead, Note, PickerBar, GroupCard, ChipGrid, Chip, ScrollList, Empty, SaveBar, setMany, softBtn, iconBtn, ACCENT } from './AssignUI';

// ملاحظة: شجرة الميزات (FEATURE_TREE) أصبحت مبنية تلقائياً من src/config/featureConfig.ts —
// نفس الملف الذي يبني منه القائمة الجانبية الحقيقية (Sidebar.tsx)، فأي صفحة جديدة تُضاف
// إلى NAV_ITEMS هناك تظهر هنا تلقائياً بنفس الاسم والأيقونة دون أي تعديل في هذا الملف.
// الميزات الفرعية (تبويب/زر داخل صفحة) لا تزال تُضاف يدوياً في PAGE_CHILDREN هناك.

interface Office   { id: number; name: string; }
interface Company  { id: number; name: string; officeId: number; }
interface Line     { id: number; name?: string; companyId: number; }
interface Item     { id: number; name: string; companyId?: number | null; companyName?: string; }
interface Area     { id: number; name: string; parentId?: number | null; provinceId?: number | null; provinceConflict?: string | null; subProvinceId?: number | null; }
interface Province { id: number; name: string; sortOrder?: number; areaCount?: number; }
interface SubProvince { id: number; name: string; provinceId: number; sortOrder?: number; areaCount?: number; }
interface UserDetail extends UserRow {
  linkedRepId?: number | null;
  linkedRep?:   { id: number; name: string; repKind?: string } | null;
  companyAssignments: { companyId: number; isPrimary?: boolean; company: { id: number; name: string } }[];
  lineAssignments:    { lineId: number;    line:    { name?: string; companyId: number } }[];
  itemAssignments:    { itemId: number;    item:    { name: string } }[];
  // نطاق ستوك مستقل — راجع server/lib/stockScope.js. فارغ = بلا تقييد.
  stockCompanyAssignments: { companyId: number; company: { id: number; name: string } }[];
  stockItemAssignments:    { itemId: number;    item:    { name: string } }[];
  areaAssignments:    { areaId: number;    area:    { name: string } }[];
  provinceAssignments?: { provinceId: number; province: { id: number; name: string } }[];
  subProvinceAssignments?: { subProvinceId: number; subProvince: { id: number; name: string; provinceId: number } }[];
  managersOfUser:     { managerId: number; manager: { id: number; username: string; displayName?: string } }[];
  subordinatesOfUser: { userId: number; user: { id: number; username: string; displayName?: string } }[];
  // راية «كل المناطق والمحافظات تلقائياً» + العدد الكلي لصفوف المناطق (يأتيان من
  // /api/sa/users/:id مباشرةً؛ راجع server/lib/areaScope.js)
  autoAllAreas?: boolean;
  autoAllAreasEligible?: boolean;
  totalAreaCount?: number;
}

// الأدوار التي يجوز تفعيل «كل المناطق تلقائياً» لها — مطابقة لـ ALL_AREAS_ROLES
// في server/lib/areaScope.js. حسابات إدارية تعمل على كل بيانات المكتب.
const ALL_AREAS_ROLES = new Set(['office_manager', 'office_hr', 'office_employee', 'company_manager']);

export default function UsersPage({ jumpUserId, onJumpClear }: { jumpUserId?: number | null; onJumpClear?: () => void } = {}) {
  const { token, logout } = useSuperAdmin();
  const H = () => ({ Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' });

  // Preserve scroll position when entering/leaving detail view
  const savedScrollRef = useRef<number>(0);
  const getMainEl = () => document.querySelector<HTMLElement>('main[style]');

  const viewAsUser = async (u: UserRow) => {
    if (!u.isActive) { alert('المستخدم غير نشط'); return; }
    const res = await fetch(`/api/super-admin/impersonate/${u.id}`, { method: 'POST', headers: H() });
    const d = await res.json();
    if (!res.ok) { alert(d.error || 'فشل'); return; }
    localStorage.setItem('_imp', JSON.stringify({ token: d.token, user: d.user }));
    window.open('/?imp=1', '_blank');
  };

  const [users,     setUsers]     = useState<UserRow[]>([]);
  const [offices,   setOffices]   = useState<Office[]>([]);
  const [companies, setCompanies] = useState<Company[]>([]);
  const [lines,     setLines]     = useState<Line[]>([]);
  const [items,     setItems]     = useState<Item[]>([]);
  const [areas,     setAreas]     = useState<Area[]>([]);
  const [provinces, setProvinces] = useState<Province[]>([]);
  const [subProvinces, setSubProvinces] = useState<SubProvince[]>([]);
  // هيكلية المحافظات (تيم ليدر + مندوبون) — معزولة عن الشركات ومدراء الشركات.
  const [provTeams, setProvTeams] = useState<ProvTeam[]>([]);
  const [provList, setProvList] = useState<{ id: number; name: string }[]>([]);
  const [provSeats, setProvSeats] = useState<ProvSeat[]>([]);
  const [provSaving, setProvSaving] = useState(false);
  // مسوقو المحافظات ومدراؤهم — قسم مستقل عن فرق العلميين أعلاه.
  const [provMarketers, setProvMarketers] = useState<ProvMarketer[]>([]);
  const [provMarketerManagers, setProvMarketerManagers] = useState<ProvMarketerManager[]>([]);
  const provLeaderIds =new Set(provTeams.map(t => t.leaderUserId).filter((x): x is number => x != null));
  const [refsLoading, setRefsLoading] = useState(false);
  const [loading,   setLoading]   = useState(true);
  const [detail,    setDetail]    = useState<UserDetail | null>(null);

  const [form,      setForm]      = useState<any | null>(null);
  const [showBulkImport, setShowBulkImport] = useState(false);
  const [showBulkFeature, setShowBulkFeature] = useState(false);
  const [saving,    setSaving]    = useState(false);
  const [error,     setError]     = useState('');
  // الحساب الذي يحجز اسم المستخدم عند خطأ 409 — يُعرض مع زر ينقل إليه في القائمة،
  // لأنه غالباً في مكتب آخر أو معطّل فلا يظهر أمام الأدمن الذي يظن أنه حذفه.
  const [conflict,  setConflict]  = useState<any>(null);
  const [renameAsk, setRenameAsk] = useState<{ oldName: string; newName: string } | null>(null);
  const renameDialog = renameAsk && (
    <RenameModeDialog oldName={renameAsk.oldName} newName={renameAsk.newName}
      onCancel={() => setRenameAsk(null)} onConfirm={c => saveUser(c)} />
  );
  const [tab,       setTab]       = useState<'info'|'companies'|'lines'|'items'|'tiers'|'stockScope'|'areas'|'managers'|'employees'|'features'>(() => {
    const saved = localStorage.getItem('sa_user_tab');
    return (saved as any) || 'info';
  });
  const [search,    setSearch]    = useState('');
  // ── Draft assignment states (must be at top level — Rules of Hooks) ──────
  const [draftCompanyIds,    setDraftCompanyIds]    = useState<number[]>([]);
  const [draftPrimaryCompanyId, setDraftPrimaryCompanyId] = useState<number | null>(null);
  const [draftLineIds,       setDraftLineIds]       = useState<number[]>([]);
  const [draftItemIds,       setDraftItemIds]       = useState<number[]>([]);
  // نطاق ستوك مستقل (UserStockCompanyAssignment/UserStockItemAssignment) — راجع
  // server/lib/stockScope.js. stockCatalogItems منفصل عن items (كتالوج تبويب
  // «الايتمات» العادي) لأنه يتبع اختيار شركات مختلفاً (draftStockCompanyIds لا draftCompanyIds).
  const [draftStockCompanyIds, setDraftStockCompanyIds] = useState<number[]>([]);
  const [draftStockItemIds,    setDraftStockItemIds]    = useState<number[]>([]);
  const [stockCatalogItems,    setStockCatalogItems]    = useState<Item[]>([]);
  const [stockItemSearch,      setStockItemSearch]      = useState('');
  const [draftAreaIds,       setDraftAreaIds]       = useState<number[]>([]);
  // تعيين المحافظة ديناميكي: يُحفظ كمحافظة لا كقائمة مناطق، فتدخل نطاقَ
  // المستخدم تلقائياً أي منطقة تُضاف لها لاحقاً.
  const [draftProvinceIds,   setDraftProvinceIds]   = useState<number[]>([]);
  const [draftSubProvinceIds, setDraftSubProvinceIds] = useState<number[]>([]);
  const [collapsedProvinces, setCollapsedProvinces] = useState<Set<string>>(new Set());
  const [bulkTargetProvince, setBulkTargetProvince] = useState<number | ''>('');
  const [bulkTargetSub,      setBulkTargetSub]      = useState<number | ''>('');
  // أي صف منطقة مفتوح له منتقي المحافظة السريع الآن (بدل عرض قائمة منسدلة
  // بكل صف دائماً — كانت تُثقّل القائمة بصرياً مع مئات المناطق)
  const [openProvincePicker,  setOpenProvincePicker]  = useState<number | null>(null);
  const [draftMgrIds,        setDraftMgrIds]        = useState<number[]>([]);
  // «الموظفون»: تعيين عكسي — من حساب المدير نفسه، بدل الدخول لكل حساب على حدة
  const [draftSubIds,        setDraftSubIds]        = useState<number[]>([]);
  const [itemSearch,         setItemSearch]         = useState('');
  // بحث مشترك لتبويبات التعيين (الشركات/اللاينات/المدراء/الموظفون) — يُصفَّر عند تبديل التبويب
  const [assignSearch,       setAssignSearch]       = useState('');
  const [areaSearch,         setAreaSearch]         = useState('');
  const areaSearchRef = useRef<HTMLInputElement>(null);
  const [mergeSugs,          setMergeSugs]          = useState<{ a: { id: number; name: string; sales: number }; b: { id: number; name: string; sales: number } }[] | null>(null);
  const [mergeBusy,          setMergeBusy]          = useState(false);
  // ── Area CRUD (manual add / rename / delete) ──────────────────────────────
  const [newAreaName,        setNewAreaName]        = useState('');
  const [editingAreaId,      setEditingAreaId]      = useState<number | null>(null);
  const [editingAreaName,    setEditingAreaName]    = useState('');
  const [areaCrudBusy,       setAreaCrudBusy]       = useState(false);
  const [deleteAreaInfo,     setDeleteAreaInfo]     = useState<{ id: number; name: string; usage: Record<string, number>; total: number; blocking: boolean } | null>(null);
  const [deleteTransferTo,   setDeleteTransferTo]   = useState<number | ''>('');
  const [draftDisabledFeats, setDraftDisabledFeats] = useState<string[]>([]);
  const [featSection,        setFeatSection]        = useState<string>(() => localStorage.getItem('sa_user_feat_section') || 'gps');
  const [draftRequireGps,    setDraftRequireGps]    = useState(true);
  const [draftDoctorFilter,  setDraftDoctorFilter]  = useState<{ byArea: boolean; planMode: string; surveyOnly: boolean }>({ byArea: true, planMode: 'plan_and_all', surveyOnly: false });
  const [draftDisableActLog, setDraftDisableActLog] = useState(false);
  // إخفاء بصري من شجرة «الهيكلية» فقط — راجع perms.hiddenFromOrgChart في server/index.js
  const [draftHiddenOrgChart, setDraftHiddenOrgChart] = useState(false);
  // الخانة (مبيعات/ارجاعات/صافي) التي تُفتح تلقائياً عند دخول صفحة التقارير والتحليل
  const [draftDefaultReportView, setDraftDefaultReportView] = useState<'sales' | 'returns' | 'net'>('net');
  // ثيم الوقت (خلفية تتبع ساعة المستخدم) — معطّل افتراضياً، راجع src/lib/timeTheme.ts
  const [draftTimeTheme,     setDraftTimeTheme]     = useState(false);
  const [repInfoData,        setRepInfoData]        = useState<any | null>(null);
  const [allAreasBusy,       setAllAreasBusy]       = useState(false);
  // مزامنة الشركات/الايتمات مع كل التابعين (زر تبويب «الموظفون»)
  const [syncingScope,       setSyncingScope]       = useState(false);

  // حفظ الشركات: تطبيق فوري (حفظ تلقائي) + تحقق من النتيجة المحفوظة فعلاً
  const [companySaveState, setCompanySaveState] = useState<'idle' | 'saving' | 'saved' | 'error'>('idle');
  // draftsUserId = المستخدم الذي تمّت تهيئة الـdrafts من بياناته (يمنع حفظ/جلب بقيم المستخدم السابق)
  const [draftsUserId,     setDraftsUserId]     = useState<number | null>(null);
  const companySaveTimer  = useRef<ReturnType<typeof setTimeout> | null>(null);
  const companySaveSeq    = useRef(0);
  const pendingCompanyRef = useRef<{ ids: number[]; primary: number | null } | null>(null);
  const itemsReqSeq       = useRef(0);
  const stockItemsReqSeq  = useRef(0);

  const load = (restoreScroll = false) => {
    const scrollPos = restoreScroll ? (getMainEl()?.scrollTop ?? 0) : 0;
    setLoading(true);
    Promise.all([
      fetch('/api/sa/users',     { headers: H() }).then(r => r.json()),
      fetch('/api/sa/offices',   { headers: H() }).then(r => r.json()),
      fetch('/api/sa/companies', { headers: H() }).then(r => r.json()),
      fetch('/api/sa/users/province-structure', { headers: H() }).then(r => r.json()).catch(() => ({ success: false })),
    ]).then(([u, o, c, pt]) => {
      if (pt?.success) { setProvTeams(pt.data); setProvList(pt.provinces ?? []); setProvSeats(pt.seats ?? []); setProvMarketers(pt.provinceMarketers ?? []); setProvMarketerManagers(pt.marketerManagers ?? []); }
      if (u.success) setUsers(u.data);
      if (o.success) setOffices(o.data);
      if (c.success) setCompanies(c.data);
    }).finally(() => {
      setLoading(false);
      if (restoreScroll) {
        requestAnimationFrame(() => requestAnimationFrame(() => {
          const m = getMainEl();
          if (m) m.scrollTop = scrollPos;
        }));
      }
    });
  };

  // بلا setLoading: مؤشر التحميل يفكّ لوحة المقاعد فتضيع الأسماء التي فشل إنشاؤها.
  const reloadProvinceStructure = () => {
    Promise.all([
      fetch('/api/sa/users', { headers: H() }).then(r => r.json()),
      fetch('/api/sa/users/province-structure', { headers: H() }).then(r => r.json()),
    ]).then(([u, pt]) => {
      if (u.success) setUsers(u.data);
      if (pt.success) { setProvTeams(pt.data); setProvSeats(pt.seats ?? []); setProvMarketers(pt.provinceMarketers ?? []); setProvMarketerManagers(pt.marketerManagers ?? []); }
    }).catch(() => {});
  };

  const setProvinceLeader = async (officeId: number, provinceId: number, leaderUserId: number | null) => {
    setProvSaving(true);
    try {
      const r = await fetch('/api/sa/users/province-structure/leader', {
        method: 'PUT', headers: H(), body: JSON.stringify({ officeId, provinceId, leaderUserId }),
      });
      const j = await r.json();
      if (!r.ok || j.success === false) { alert(j.error || j.message || 'تعذّر الحفظ'); return; }
      reloadProvinceStructure();
    } catch { alert('تعذّر الاتصال بالخادم'); } finally { setProvSaving(false); }
  };

  const loadRefs = async () => {
    setRefsLoading(true);
    try {
      // ملاحظة: قائمة الايتمات لم تعد تُحمَّل هنا عمومياً — صارت مقيّدة بشركات المستخدم
      // وتُحمَّل لكل مستخدم على حدة عبر /api/sa/users/:id/company-items (تأثير detail?.id).
      const [li, ar, pr, sp] = await Promise.all([
        fetch('/api/sa/companies/all-lines', { headers: H() }).then(r => r.json()),
        fetch('/api/sa/areas',  { headers: H() }).then(r => r.json()),
        fetch('/api/sa/provinces', { headers: H() }).then(r => r.json()),
        fetch('/api/sa/sub-provinces', { headers: H() }).then(r => r.json()),
      ]);
      if (li.success) setLines(li.data);
      if (ar.success) setAreas(ar.data);
      if (pr.success) setProvinces(pr.data);
      if (sp.success) setSubProvinces(sp.data);
    } finally {
      setRefsLoading(false);
    }
  };

  useEffect(load, []);

  // المعرّف المحفوظ يُقرأ أثناء الرندر — أي قبل تشغيل أي useEffect. تأثير
  // الحفظ أدناه يعمل عند أول تركيب و detail = null فيمسح المفتاح، وكان ذلك
  // يسبق تأثير الاستعادة فيقرأ قيمة ممسوحة — فيعود المستخدم لقائمة المستخدمين
  // بعد كل تحديث للصفحة بدل البقاء في صفحة تعييناته.
  const initialDetailIdRef = useRef<string | null>(
    typeof window !== 'undefined' ? localStorage.getItem('sa_user_detail_id') : null,
  );

  // Persist detail user + tab to localStorage
  const persistedOnce = useRef(false);
  useEffect(() => {
    // لا تمسح المفتاح في أول تشغيل — الاستعادة لم تحدث بعد
    if (!persistedOnce.current) { persistedOnce.current = true; if (!detail) return; }
    if (detail) localStorage.setItem('sa_user_detail_id', String(detail.id));
    else localStorage.removeItem('sa_user_detail_id');
  }, [detail?.id]);
  useEffect(() => { localStorage.setItem('sa_user_tab', tab); }, [tab]);
  useEffect(() => { localStorage.setItem('sa_user_feat_section', featSection); }, [featSection]);

  // Restore detail view on mount (page refresh)
  useEffect(() => {
    const savedId = initialDetailIdRef.current;
    if (savedId && !jumpUserId) {
      const id = parseInt(savedId);
      if (id > 0) {
        fetch(`/api/sa/users/${id}`, { headers: H() }).then(r => r.json()).then(d => {
          if (d.success) setDetail(d.data);
        });
        loadRefs();
      }
    }
  }, []);

  // Auto-open a user when navigated from another page
  useEffect(() => {
    if (!jumpUserId) return;
    loadDetail(jumpUserId);
    onJumpClear?.();
  }, [jumpUserId]);

  // ايتمات كتالوج الشركات المعيّنة للمستخدم (تُغذّي تبويب «الايتمات»).
  // تمرير companyIds يعرض ايتمات الاختيار الحالي فوراً حتى قبل اكتمال حفظ الشركات.
  const loadCompanyItems = (userId: number, companyIds?: number[]) => {
    const seq = ++itemsReqSeq.current;
    if (companyIds && companyIds.length === 0) { setItems([]); return; }
    const qs = companyIds && companyIds.length ? `?companyIds=${companyIds.join(',')}` : '';
    fetch(`/api/sa/users/${userId}/company-items${qs}`, { headers: H() })
      .then(r => r.json())
      .then(d => { if (seq === itemsReqSeq.current && d.success) setItems(d.data); })
      .catch(() => {});
  };

  // ايتمات كتالوج الشركات المُختارة في تبويب «نطاق الستوك» — نفس endpoint كتالوج
  // «الايتمات» العادي (لا يهتم بالغرض، فقط يعيد ايتمات الشركات المُمرَّرة)، لكن
  // بحالة منفصلة كي لا يتضارب مع تبويب «الايتمات» العادي (شركات مختلفة).
  const loadStockCompanyItems = (userId: number, companyIds?: number[]) => {
    const seq = ++stockItemsReqSeq.current;
    if (companyIds && companyIds.length === 0) { setStockCatalogItems([]); return; }
    const qs = companyIds && companyIds.length ? `?companyIds=${companyIds.join(',')}` : '';
    fetch(`/api/sa/users/${userId}/company-items${qs}`, { headers: H() })
      .then(r => r.json())
      .then(d => { if (seq === stockItemsReqSeq.current && d.success) setStockCatalogItems(d.data); })
      .catch(() => {});
  };

  // Reset drafts whenever detail changes
  useEffect(() => {
    if (!detail) { setItems([]); setDraftsUserId(null); return; }
    // لا نجلب الايتمات هنا — أصبحت تتبع اختيار الشركات الحالي (effect مستقل أدناه)
    pendingCompanyRef.current = null;
    if (companySaveTimer.current) { clearTimeout(companySaveTimer.current); companySaveTimer.current = null; }
    setCompanySaveState('idle');
    setDraftCompanyIds(detail.companyAssignments.map(a => a.companyId));
    setDraftPrimaryCompanyId(detail.companyAssignments.find(a => a.isPrimary)?.companyId ?? detail.companyAssignments[0]?.companyId ?? null);
    setDraftLineIds(detail.lineAssignments.map(a => a.lineId));
    setDraftItemIds(detail.itemAssignments.map(a => a.itemId));
    setDraftStockCompanyIds((detail.stockCompanyAssignments ?? []).map(a => a.companyId));
    setDraftStockItemIds((detail.stockItemAssignments ?? []).map(a => a.itemId));
    setDraftAreaIds(detail.areaAssignments.map(a => a.areaId));
    setDraftProvinceIds((detail.provinceAssignments ?? []).map(p => p.provinceId));
    setDraftSubProvinceIds((detail.subProvinceAssignments ?? []).map(s => s.subProvinceId));
    setDraftMgrIds(detail.managersOfUser.map(a => a.managerId));
    setDraftSubIds((detail.subordinatesOfUser ?? []).map(a => a.userId));
    setDraftsUserId(detail.id);
    try {
      const p = JSON.parse(detail.permissions || '{}');
      setDraftDisabledFeats(effectiveDisabledFeatures(p));
      setDraftRequireGps(p.requireGps !== false);
      setDraftDisableActLog(p.disableActivityLog === true);
      setDraftHiddenOrgChart(p.hiddenFromOrgChart === true);
      setDraftDoctorFilter({
        byArea: p.doctorFilterByArea !== false,
        planMode: p.doctorFilterPlanMode || 'plan_and_all',
        surveyOnly: p.doctorFilterSurveyOnly === true,
      });
      setDraftDefaultReportView(['sales', 'returns', 'net'].includes(p.defaultReportView) ? p.defaultReportView : 'net');
      setDraftTimeTheme(p.timeTheme === true);
    } catch { setDraftDisabledFeats(effectiveDisabledFeatures(null)); setDraftRequireGps(true); setDraftDisableActLog(false); setDraftHiddenOrgChart(false); setDraftDoctorFilter({ byArea: true, planMode: 'plan_and_all', surveyOnly: false }); setDraftDefaultReportView('net'); setDraftTimeTheme(false); }
  }, [detail?.id]);

  // طيّ افتراضي عند فتح مستخدم: نطوي كل مجموعة (محافظة أو «غير محدد») لا صلة لها
  // بهذا المستخدم، ونُبقي مفتوحاً فقط ما يخصّه فعلاً — بدل عرض ~19 مجموعة/مئات
  // الصفوف دفعة واحدة (كان هذا سبب الازدحام والتشوّش في العرض). لا يعيد الطيّ
  // عند كل تحديث بيانات (مثل الحفظ) — فقط عند تبديل المستخدم نفسه.
  useEffect(() => {
    if (!detail || areas.length === 0) return;
    const committedAreaIds = new Set(detail.areaAssignments.map(a => a.areaId));
    const committedProvinceIds = new Set((detail.provinceAssignments ?? []).map(p => p.provinceId));
    const relevantKeys = new Set<string>();
    for (const a of areas) {
      if (!committedAreaIds.has(a.id)) continue;
      relevantKeys.add(a.provinceId != null ? String(a.provinceId) : 'none');
    }
    for (const pid of committedProvinceIds) relevantKeys.add(String(pid));

    const toCollapse = new Set<string>();
    for (const p of provinces) if (!relevantKeys.has(String(p.id))) toCollapse.add(String(p.id));
    if (!relevantKeys.has('none')) toCollapse.add('none');

    // مستوى الأقسام: اطوِ أي قسم لا منطقة مُعيَّنة فيه ولا هو معيَّن بذاته،
    // كي لا تنفتح كرخ ورصافة معاً بمئات الصفوف حين يخصّ المستخدمَ جانبٌ واحد.
    const committedSubIds = new Set((detail.subProvinceAssignments ?? []).map(s => s.subProvinceId));
    const relevantSubKeys = new Set<string>();
    for (const a of areas) {
      if (!committedAreaIds.has(a.id)) continue;
      const pKey = a.provinceId != null ? String(a.provinceId) : 'none';
      relevantSubKeys.add(pKey + ':' + (a.subProvinceId != null ? String(a.subProvinceId) : 'direct'));
    }
    for (const s of subProvinces) {
      const key = String(s.provinceId) + ':' + String(s.id);
      const wholeProvince = committedProvinceIds.has(s.provinceId);
      if (!wholeProvince && !committedSubIds.has(s.id) && !relevantSubKeys.has(key)) toCollapse.add(key);
    }
    setCollapsedProvinces(toCollapse);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [detail?.id, areas.length, provinces.length, subProvinces.length]);

  // توقيع الشركات المحفوظة فعلاً على الخادم (مرجع المقارنة للحفظ التلقائي ولمؤشر «غير محفوظ»)
  const savedCompanyIds  = detail ? detail.companyAssignments.map(a => a.companyId) : [];
  // نفس منطق fallback في تهيئة الـdraft أدناه (أول شركة إن لم توجد isPrimary صريحة) —
  // بدونه، مستخدم قديم بلا isPrimary=true محفوظة يظهر «غير محفوظ» دائماً ويُطلق حفظاً تلقائياً كاذباً.
  const savedPrimaryId   = detail ? (detail.companyAssignments.find(a => a.isPrimary)?.companyId ?? detail.companyAssignments[0]?.companyId ?? null) : null;
  const savedCompanySig  = [...savedCompanyIds].sort((a, b) => a - b).join(',') + '|' + String(savedPrimaryId);
  const draftCompanySig  = [...draftCompanyIds].sort((a, b) => a - b).join(',') + '|'
    + String(draftCompanyIds.includes(draftPrimaryCompanyId as number) ? draftPrimaryCompanyId : (draftCompanyIds[0] ?? null));
  const companiesDirty   = Boolean(detail) && draftsUserId === detail?.id && savedCompanySig !== draftCompanySig;

  // الحفظ الفعلي للشركات — مع مهلة زمنية وتحقق من أن ما عاد من الخادم = ما طُلب حفظه.
  // لا نكتفي بـ success: نقرأ القائمة المحفوظة ونعيد مزامنة الواجهة عليها.
  const persistCompanies = async (idsIn: number[], primaryIn: number | null): Promise<boolean> => {
    if (!detail) return false;
    const userId = detail.id;
    const ids = [...new Set(idsIn.map(n => Number(n)).filter(n => Number.isInteger(n)))];
    const primary = ids.includes(primaryIn as number) ? primaryIn : (ids[0] ?? null);
    const seq = ++companySaveSeq.current;
    if (companySaveTimer.current) { clearTimeout(companySaveTimer.current); companySaveTimer.current = null; }
    setCompanySaveState('saving');
    const ctrl = new AbortController();
    const killer = setTimeout(() => ctrl.abort(), 25000); // طلب معلّق لا يجوز أن يترك الزر عالقاً على «...»
    try {
      const res = await fetch(`/api/sa/users/${userId}/companies`, {
        method: 'PUT', headers: H(), signal: ctrl.signal,
        body: JSON.stringify({ companyIds: ids, primaryCompanyId: primary }),
      });
      if (!res.ok) {
        if (res.status === 401) { showToast('انتهت صلاحية الجلسة — يرجى إعادة تسجيل الدخول', '#dc2626'); logout(); return false; }
        let errMsg = 'فشل حفظ الشركات';
        try { const j = await res.json(); if (j?.error) errMsg = j.error; } catch {}
        setCompanySaveState('error');
        showToast('❌ ' + errMsg, '#dc2626');
        return false;
      }
      const j = await res.json().catch(() => null);
      if (seq !== companySaveSeq.current) return true; // ردّ قديم تجاوزته محاولة أحدث
      const savedIds: number[] = Array.isArray(j?.data) ? j.data.map((a: any) => a.companyId) : ids;
      const savedPrimary: number | null = j?.primaryCompanyId ?? primary;
      const matches = [...savedIds].sort((a, b) => a - b).join(',') === [...ids].sort((a, b) => a - b).join(',');
      pendingCompanyRef.current = null;
      // الواجهة تعكس المحفوظ فعلاً لا ما جرى اختياره فقط
      setDraftCompanyIds(savedIds);
      setDraftPrimaryCompanyId(savedPrimary);
      loadDetail(userId, { keepTab: true });
      loadCompanyItems(userId, savedIds);
      if (!matches) {
        setCompanySaveState('error');
        const missing = ids.filter(id => !savedIds.includes(id)).length;
        showToast(`⚠️ حُفظت ${savedIds.length} من ${ids.length} شركة (${missing} غير موجودة)`, '#d97706');
        return false;
      }
      setCompanySaveState('saved');
      return true;
    } catch (e: any) {
      if (seq === companySaveSeq.current) {
        setCompanySaveState('error');
        showToast(e?.name === 'AbortError' ? '❌ انتهت مهلة الحفظ — لم يُحفظ التغيير' : '❌ تعذّر الاتصال بالخادم', '#dc2626');
      }
      return false;
    } finally {
      clearTimeout(killer);
    }
  };

  // تفريغ أي حفظ شركات مؤجّل قبل أي عملية تعتمد عليه (مثلاً حفظ الايتمات)
  const flushCompanySave = async (): Promise<boolean> => {
    const pending = pendingCompanyRef.current;
    if (!pending) return true;
    return persistCompanies(pending.ids, pending.primary);
  };

  const loadDetail = (id: number, opts: { keepTab?: boolean } = {}) => {
    // Save current scroll position before entering detail — لكن ليس عند إعادة
    // التحميل بعد حفظ (keepTab=true)، وإلا نستبدل موضع تمرير قائمة المستخدمين
    // المحفوظ بموضع تمرير صفحة التفاصيل نفسها، فيعود «رجوع» لأعلى القائمة خطأً.
    if (!opts.keepTab) {
      const main = getMainEl();
      if (main) savedScrollRef.current = main.scrollTop;
    }
    setRepInfoData(null);
    fetch(`/api/sa/users/${id}`, { headers: H() }).then(r => r.json()).then(d => {
      if (d.success) {
        setDetail(d.data);
        if (!opts.keepTab) {
          setTab('info');
          localStorage.setItem('sa_user_tab', 'info');
          // Scroll to top of detail view
          requestAnimationFrame(() => { const m = getMainEl(); if (m) m.scrollTop = 0; });
        }
      }
    });
    loadRefs();
  };

  // حفظ تلقائي للشركات: أي اختيار/إلغاء يُطبّق فعلاً خلال لحظة واحدة — لا يبقى اختيار معلّق
  // يظنّه المستخدم محفوظاً. زر «حفظ الآن» يبقى للحفظ الفوري/إعادة المحاولة.
  useEffect(() => {
    if (!detail || draftsUserId !== detail.id) return;
    if (!companiesDirty) { pendingCompanyRef.current = null; return; }
    const ids = [...draftCompanyIds];
    const primary = ids.includes(draftPrimaryCompanyId as number) ? draftPrimaryCompanyId : (ids[0] ?? null);
    pendingCompanyRef.current = { ids, primary };
    if (companySaveTimer.current) clearTimeout(companySaveTimer.current);
    companySaveTimer.current = setTimeout(() => { void persistCompanies(ids, primary); }, 700);
    return () => { if (companySaveTimer.current) { clearTimeout(companySaveTimer.current); companySaveTimer.current = null; } };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [detail?.id, draftsUserId, draftCompanySig, savedCompanySig, companiesDirty]);

  // قائمة الايتمات تتبع الشركات المختارة فوراً (قبل اكتمال الحفظ) — فتظهر الشركة
  // وايتماتها في تبويب «الايتمات» لحظة تأشيرها في تبويب «الشركات».
  useEffect(() => {
    if (!detail || draftsUserId !== detail.id) return;
    const ids = [...draftCompanyIds];
    const t = setTimeout(() => loadCompanyItems(detail.id, ids), 120);
    return () => clearTimeout(t);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [detail?.id, draftsUserId, draftCompanyIds.join(',')]);

  // نفس الفكرة لتبويب «نطاق الستوك» — كتالوج ايتماته يتبع شركاته الخاصة
  // (draftStockCompanyIds)، وإن لم تُختر أي شركة بعد (بلا تقييد شركات) يُعرض
  // كتالوج كل شركات مكتب المستخدم كي يبقى تقييد الايتمات وحده ممكناً.
  useEffect(() => {
    if (!detail || draftsUserId !== detail.id) return;
    const ids = draftStockCompanyIds.length
      ? [...draftStockCompanyIds]
      : companies.filter(c => c.officeId === detail.officeId).map(c => c.id);
    const t = setTimeout(() => loadStockCompanyItems(detail.id, ids), 120);
    return () => clearTimeout(t);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [detail?.id, draftsUserId, draftStockCompanyIds.join(','), companies.length]);

  const goBack = () => {
    setDetail(null);
    localStorage.removeItem('sa_user_detail_id');
    // Restore scroll position after list re-renders
    requestAnimationFrame(() => {
      const m = getMainEl();
      if (m) m.scrollTop = savedScrollRef.current;
    });
  };

  const saveUser = async (choice?: RenameChoice) => {
    if (!form?.username?.trim()) { setError('اسم المستخدم مطلوب'); return; }
    if (!form.id && !form.password?.trim()) { setError('كلمة المرور مطلوبة'); return; }
    // حساب مندوب تغيّر اسمه: نفس المندوب أم مندوب جديد استلم الحساب؟ (_salesFromOrig ≠ null = له سجل مندوب)
    const newShown = String(form.displayName || form.username || '').replace(/\s+/g, ' ').trim();
    if (form.id && !choice && form._salesFromOrig != null && form._origName && newShown !== form._origName) {
      setRenameAsk({ oldName: form._origName, newName: newShown }); return;
    }
    setRenameAsk(null);
    setSaving(true); setError(''); setConflict(null);
    const isEdit = Boolean(form.id);
    const realRole = PHARMACY_FORM_ROLES[form.role] || form.role;
    const payload: any = { username: form.username, displayName: form.displayName, role: realRole, phone: form.phone, officeId: form.officeId || null };
    if (realRole in PHARMACY_ROLE_OF) payload.repKind = PHARMACY_FORM_ROLES[form.role] ? 'pharmacy' : 'scientific';
    if (form.password) payload.password = form.password;
    // رقم/اسما دوفايد وميركاتو: الإنشاء يرسل المملوء، التعديل يرسل المتغيّر فقط
    Object.assign(payload, externalIdentityDiff(form, isEdit ? form._extOrig : null, isEdit ? form._extAuto : null));
    if (choice) { payload.renameMode = choice.mode; payload.renameFrom = choice.from; }
    if (isEdit && form.salesFrom != null && form.salesFrom !== form._salesFromOrig) payload.salesFrom = form.salesFrom;
    const res = await fetch(isEdit ? `/api/sa/users/${form.id}` : '/api/sa/users', {
      method: isEdit ? 'PUT' : 'POST', headers: H(), body: JSON.stringify(payload),
    });
    const d = await res.json();
    if (!res.ok) {
      if (res.status === 401) {
        setError('انتهت صلاحية جلسة السوبر أدمن — يرجى تسجيل الخروج وإعادة الدخول');
        logout();
      } else {
        setError(d.error || 'خطأ');
        if (d.code === 'USERNAME_TAKEN' && d.existing) setConflict(d.existing);
      }
      setSaving(false); return;
    }
    // تعيينات نموذج الإنشاء (NewUserAssignments): الشركات ← الايتمات ← المناطق/الأقسام ← المدير/التابعون.
    if (!isEdit && d.data?.id) {
      const uid = d.data.id;
      const put = (path: string, body: any) => fetch(`/api/sa/users/${uid}/${path}`, { method: 'PUT', headers: H(), body: JSON.stringify(body) })
        .then(r => r.ok).catch(() => false);
      const failed: string[] = [];
      const cIds: number[] = form.companyIds ?? [];
      if (cIds.length && !OFFICE_SCOPED_ROLES.has(realRole)) {
        if (!await put('companies', { companyIds: cIds, primaryCompanyId: form.primaryCompanyId ?? cIds[0] })) failed.push('الشركات');
        if ((form.itemIds ?? []).length && !await put('items', { itemIds: form.itemIds })) failed.push('الايتمات');
      }
      if ((form.subProvinceIds ?? []).length && !await put('sub-provinces', { subProvinceIds: form.subProvinceIds })) failed.push('الأقسام');
      if ((form.areaIds ?? []).length && !await put('areas', { areaIds: form.areaIds })) failed.push('المناطق');
      if ((form.managerIds ?? []).length && !await put('managers', { managerIds: form.managerIds, keepCompanyManager: true })) failed.push('المدراء');
      if ((form.subordinateIds ?? []).length && !await put('subordinates', { userIds: form.subordinateIds })) failed.push('التابعون');
      if (failed.length) alert(`تم إنشاء المستخدم، لكن تعذّر حفظ: ${failed.join('، ')} — أكملها من صفحة المستخدم.`);
    }
    // المحافظة المختارة: مناطقها للمستخدم مباشرة، وإن كان تيم ليدر يصير قائد المحافظة.
    if (!isEdit && form.provinceId && d.data?.id) {
      let warn = '';
      const pr = await fetch(`/api/sa/users/${d.data.id}/provinces`, {
        method: 'PUT', headers: H(), body: JSON.stringify({ provinceIds: [form.provinceId] }),
      });
      if (!pr.ok) warn = 'تعذّر ربط المحافظة بالمستخدم';
      // قائد فريق المسوقين لا يصير قائد فريق العلميين في المحافظة.
      if (realRole === 'team_leader' && !PHARMACY_FORM_ROLES[form.role]) {
        if (!form.officeId) warn = 'اختر مكتباً لتعيينه قائد المحافظة';
        else {
          const lr = await fetch('/api/sa/users/province-structure/leader', {
            method: 'PUT', headers: H(), body: JSON.stringify({ officeId: form.officeId, provinceId: form.provinceId, leaderUserId: d.data.id }),
          });
          if (!lr.ok) warn = (await lr.json().catch(() => ({}))).error || 'تعذّر تعيينه قائداً للمحافظة';
        }
      }
      if (warn) alert(`تم إنشاء المستخدم، لكن: ${warn}`);
    }
    if (isEdit && d.data?.username && d.data.username !== form.username) alert(`تم الحفظ. اسم الدخول صار «${d.data.username}» وكلمة المرور لم تتغيّر.`);
    setSaving(false); setForm(null); load(true);
    if (isEdit && detail?.id === form.id) loadDetail(form.id, { keepTab: true });
  };

  // Lightweight toast for save feedback
  const showToast = (msg: string, color: string = '#16a34a') => {
    const el = document.createElement('div');
    el.textContent = msg;
    Object.assign(el.style, {
      position: 'fixed', top: '24px', left: '50%', transform: 'translateX(-50%)',
      background: color, color: '#fff', padding: '10px 22px', borderRadius: '10px',
      fontSize: '14px', fontWeight: '700', zIndex: '99999', direction: 'rtl',
      boxShadow: '0 4px 20px rgba(0,0,0,0.25)', opacity: '0', transition: 'opacity .15s',
    } as CSSStyleDeclaration);
    document.body.appendChild(el);
    requestAnimationFrame(() => { el.style.opacity = '1'; });
    setTimeout(() => { el.style.opacity = '0'; setTimeout(() => el.remove(), 200); }, 1800);
  };

  // حفظ المحافظات — مستقل عن المناطق: المحافظة لا تُسطَّح إلى مناطق، بل تبقى
  // تعييناً يُوسَّع وقت الاستعلام (راجع server/lib/areaScope.js).
  const saveProvinces = async (ids: number[]) => {
    if (!detail) return false;
    const res = await fetch(`/api/sa/users/${detail.id}/provinces`, {
      method: 'PUT', headers: H(), body: JSON.stringify({ provinceIds: ids }),
    });
    if (!res.ok) {
      if (res.status === 401) { showToast('انتهت صلاحية الجلسة — يرجى إعادة تسجيل الدخول', '#dc2626'); logout(); return false; }
      let errMsg = 'فشل حفظ المحافظات';
      try { const j = await res.json(); if (j?.error) errMsg = j.error; } catch {}
      showToast('❌ ' + errMsg, '#dc2626');
      return false;
    }
    // الفريق يتبع التيم ليدر لا المحافظة: نقل المندوب يحتاج تغيير مديره
    const kept: { provinceName: string; leaderName: string }[] = (await res.json().catch(() => null))?.keptTeams ?? [];
    if (kept.length) {
      alert(`تم حفظ المحافظات. المندوب باقٍ في فريق ${kept.map(k => `${k.leaderName} (${k.provinceName})`).join('، ')} لأنه تيم ليدره.\nلنقله إلى فريق آخر غيّر التيم ليدر من تبويب «المدراء».`);
    }
    return true;
  };

  // زر «حفظ التغييرات» في تبويب المناطق يحفظ الاثنين معاً بترتيب ثابت:
  // المحافظات أولاً، فإن فشلت لا نحفظ المناطق ونترك الحالة كما هي.
  const saveSubProvinces = async (ids: number[]) => {
    if (!detail) return false;
    const res = await fetch(`/api/sa/users/${detail.id}/sub-provinces`, {
      method: 'PUT', headers: H(), body: JSON.stringify({ subProvinceIds: ids }),
    });
    if (!res.ok) {
      if (res.status === 401) { showToast('انتهت صلاحية الجلسة — يرجى إعادة تسجيل الدخول', '#dc2626'); logout(); return false; }
      let errMsg = 'فشل حفظ الأقسام';
      try { const j = await res.json(); if (j?.error) errMsg = j.error; } catch {}
      showToast('❌ ' + errMsg, '#dc2626');
      return false;
    }
    return true;
  };

  const saveAreasAndProvinces = async () => {
    if (!detail) return;
    setSaving(true);
    try {
      const ok = await saveProvinces(draftProvinceIds);
      if (!ok) return;
      const okSub = await saveSubProvinces(draftSubProvinceIds);
      if (!okSub) return;
    } catch {
      showToast('❌ تعذّر الاتصال بالخادم', '#dc2626');
      return;
    } finally {
      setSaving(false);
    }
    await saveAssignment('areas', draftAreaIds);
  };

  // نطاق الستوك: يحفظ الشركات ثم الايتمات معاً بضغطة واحدة (مستقل تماماً عن
  // تبويب «الشركات»/«الايتمات» العادي — راجع server/lib/stockScope.js).
  const saveStockScope = async () => {
    await saveAssignment('stock-companies', draftStockCompanyIds);
    await saveAssignment('stock-items', draftStockItemIds);
  };

  // تبديل «كل المناطق والمحافظات تلقائياً». راية واحدة على الخادم توسّع النطاق
  // وقت الاستعلام إلى كل صفوف Area، فلا حاجة لإعادة التعيين عند إضافة/حذف منطقة.
  const toggleAllAreas = async (enabled: boolean) => {
    if (!detail) return;
    if (!enabled && !confirm('سيعود هذا الحساب إلى المناطق المُحدَّدة يدوياً (المحفوظة سابقاً). متابعة؟')) return;
    setAllAreasBusy(true);
    try {
      const r = await fetch(`/api/sa/users/${detail.id}/all-areas`, {
        method: 'PUT', headers: H(), body: JSON.stringify({ enabled }),
      });
      const j = await r.json().catch(() => null);
      if (!r.ok || !j?.success) { showToast('❌ ' + (j?.error || 'فشل التبديل'), '#dc2626'); return; }
      showToast(enabled ? `✅ مُفعّل — كل المناطق (${j.effectiveAreaCount})` : '✅ عاد للتحديد اليدوي');
      loadDetail(detail.id, { keepTab: true });
      window.dispatchEvent(new Event('areas-changed'));
    } catch {
      showToast('❌ تعذّر الاتصال بالخادم', '#dc2626');
    } finally { setAllAreasBusy(false); }
  };

  const saveAssignment = async (type: string, ids: number[]) => {
    if (!detail) return;
    setSaving(true);
    const keyMap: Record<string, string> = {
      companies: 'companyIds', lines: 'lineIds', items: 'itemIds', areas: 'areaIds', managers: 'managerIds',
      subordinates: 'userIds', 'stock-companies': 'companyIds', 'stock-items': 'itemIds',
    };
    try {
      const body: Record<string, any> = { [keyMap[type]]: ids };
      if (type === 'companies') {
        // ضمان أن الرئيسية ضمن المختارة؛ وإلا أول شركة
        body.primaryCompanyId = ids.includes(draftPrimaryCompanyId as number) ? draftPrimaryCompanyId : (ids[0] ?? null);
      }
      const res = await fetch(`/api/sa/users/${detail.id}/${type}`, {
        method: 'PUT', headers: H(), body: JSON.stringify(body),
      });
      if (!res.ok) {
        if (res.status === 401) {
          showToast('انتهت صلاحية الجلسة — يرجى إعادة تسجيل الدخول', '#dc2626');
          logout();
          return;
        }
        let errMsg = 'فشل الحفظ';
        try { const j = await res.json(); if (j?.error) errMsg = j.error; } catch {}
        showToast('❌ ' + errMsg, '#dc2626');
        return;
      }
      // تحقق من المحفوظ فعلاً: الخادم يرجع قائمة الـids بعد الحفظ للايتمات/اللاينات
      const j = await res.json().catch(() => null);
      const savedIds: number[] | null = Array.isArray(j?.data)
        && (type === 'items' || type === 'lines' || type === 'stock-companies' || type === 'stock-items')
        ? j.data.map((n: any) => Number(n)) : null;
      if (savedIds) {
        if (type === 'items') setDraftItemIds(savedIds);
        if (type === 'lines') setDraftLineIds(savedIds);
        if (type === 'stock-companies') setDraftStockCompanyIds(savedIds);
        if (type === 'stock-items') setDraftStockItemIds(savedIds);
      }
      // Reload detail but keep the user on the same tab (don't snap back to 'info')
      loadDetail(detail.id, { keepTab: true });
      if (type === 'areas') window.dispatchEvent(new Event('areas-changed'));
      if (savedIds && savedIds.length !== ids.length) {
        const missing = ids.length - savedIds.length;
        showToast(`⚠️ حُفظ ${savedIds.length} من ${ids.length} (${missing} غير موجود)`, '#d97706');
        return;
      }
      showToast(savedIds ? `✅ تم الحفظ (${savedIds.length})` : '✅ تم الحفظ');
    } catch (e) {
      console.error('saveAssignment error:', e);
      showToast('❌ تعذّر الاتصال بالخادم', '#dc2626');
    } finally {
      setSaving(false);
    }
  };

  // مزامنة شركات/ايتمات هذا الحساب على كل من تحته بالتسلسل الإداري (مباشر
  // وغير مباشر) — تُستبدل قوائمهم، والمندوب المشترك مع مدير آخر يُضاف له فقط.
  const syncManagerScope = async () => {
    if (!detail) return;
    if (!confirm(
      `سيتم استبدال شركات وايتمات كل المستخدمين التابعين لـ ${detail.displayName || detail.username} (مباشرين وغير مباشرين) بنفس شركاته (${draftCompanyIds.length}) وايتماته (${draftItemIds.length}).\n\nالمندوب المشترك مع مدير شركة آخر: تُضاف له فقط، وتبقى شركاته وايتماته الأخرى.\n\nهل تريد المتابعة؟`
    )) return;
    setSyncingScope(true);
    try {
      const res = await fetch(`/api/sa/users/${detail.id}/sync-to-subordinates`, { method: 'POST', headers: H() });
      if (!res.ok) {
        if (res.status === 401) { showToast('انتهت صلاحية الجلسة — يرجى إعادة تسجيل الدخول', '#dc2626'); logout(); return; }
        let errMsg = 'فشلت المزامنة';
        try { const j = await res.json(); if (j?.error) errMsg = j.error; } catch {}
        showToast('❌ ' + errMsg, '#dc2626');
        return;
      }
      const j = await res.json().catch(() => null);
      const count = j?.affectedCount ?? 0;
      const sharedNote = j?.shared?.length ? ` — المشتركون (إضافة فقط): ${j.shared.join('، ')}` : '';
      showToast(count > 0 ? `✅ تمت مزامنة ${count} مستخدم/مستخدمين${sharedNote}` : 'ℹ️ لا يوجد مستخدمون تابعون للمزامنة');
    } catch (e) {
      console.error('syncManagerScope error:', e);
      showToast('❌ تعذّر الاتصال بالخادم', '#dc2626');
    } finally {
      setSyncingScope(false);
    }
  };

  // تطبيق شركات وايتمات هذا التيم ليدر المحفوظة على بقية تيم ليدرية المحافظات
  const syncProvLeaders = async () => {
    if (!detail) return;
    const others = provLeaderIds.size - 1;
    if (!confirm(
      `سيتم استبدال شركات وايتمات بقية تيم ليدرية المحافظات (${others}) بنفس شركات وايتمات ${detail.displayName || detail.username} المحفوظة حالياً.\n(يمكن تعديل كل واحد منهم بعدها.)\n\nهل تريد المتابعة؟`
    )) return;
    setSyncingScope(true);
    try {
      const res = await fetch(`/api/sa/users/${detail.id}/sync-to-province-leaders`, { method: 'POST', headers: H() });
      if (!res.ok) {
        if (res.status === 401) { showToast('انتهت صلاحية الجلسة — يرجى إعادة تسجيل الدخول', '#dc2626'); logout(); return; }
        let errMsg = 'فشل التطبيق';
        try { const j = await res.json(); if (j?.error) errMsg = j.error; } catch {}
        showToast('❌ ' + errMsg, '#dc2626');
        return;
      }
      const j = await res.json().catch(() => null);
      const count = j?.affectedCount ?? 0;
      showToast(count > 0 ? `✅ طُبّقت الشركات والايتمات على ${count} تيم ليدر` : 'ℹ️ لا يوجد تيم ليدرية آخرون');
    } catch (e) {
      console.error('syncProvLeaders error:', e);
      showToast('❌ تعذّر الاتصال بالخادم', '#dc2626');
    } finally {
      setSyncingScope(false);
    }
  };

  const provLeaderScopeBox = detail ? (
    <div style={{ fontSize: 12.5, color: '#0e7490', background: '#ecfeff', border: '1px solid #a5f3fc', borderRadius: 8, padding: '10px 14px', marginBottom: 12, display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
      <span style={{ flex: 1, minWidth: 240, lineHeight: 1.9 }}>
        🗺️ <b>تيم ليدر محافظة</b> — بلا شركة رئيسية، وشركاته وايتماته حسب التعيين. يمكنك تطبيق شركاته ({savedCompanyIds.length}) وايتماته المحفوظة على <b>بقية تيم ليدرية المحافظات</b> ثم تعديل كل واحد منهم على حدة. احفظ التغييرات أولاً قبل الضغط.
      </span>
      <button onClick={syncProvLeaders} disabled={syncingScope || provLeaderIds.size < 2} style={btnStyle('#0891b2', true)}>
        {syncingScope ? '⏳ جارٍ التطبيق...' : '🗺️ تطبيق على بقية التيم ليدرية'}
      </button>
    </div>
  ) : null;

  // ── Area CRUD handlers ────────────────────────────────────────────────────
  const createArea = async () => {
    const name = newAreaName.trim();
    if (!name) return;
    setAreaCrudBusy(true);
    try {
      const r = await fetch('/api/sa/areas', { method: 'POST', headers: H(), body: JSON.stringify({ name }) });
      const j = await r.json();
      if (j.success) { setAreas(j.data); setNewAreaName(''); showToast('✅ تمت إضافة المنطقة'); }
      else showToast('❌ ' + j.error, '#dc2626');
    } catch { showToast('❌ تعذّر الاتصال بالخادم', '#dc2626'); }
    finally { setAreaCrudBusy(false); }
  };

  const renameArea = async (id: number) => {
    const name = editingAreaName.trim();
    if (!name) return;
    setAreaCrudBusy(true);
    try {
      const r = await fetch(`/api/sa/areas/${id}`, { method: 'PUT', headers: H(), body: JSON.stringify({ name }) });
      const j = await r.json();
      if (j.success) { setAreas(j.data); setEditingAreaId(null); setEditingAreaName(''); showToast('✅ تم تعديل الاسم'); }
      else showToast('❌ ' + j.error, '#dc2626');
    } catch { showToast('❌ تعذّر الاتصال بالخادم', '#dc2626'); }
    finally { setAreaCrudBusy(false); }
  };

  // نقل منطقة (أو عدة مناطق) إلى محافظة. يمسح شارة التعارض لأن قرار المدير
  // يحسمها. السيرفر يعيد قائمة المناطق كاملة فنستبدل الحالة بها.
  const assignAreaProvince = async (areaIds: number[], provinceId: number | null) => {
    setAreaCrudBusy(true);
    try {
      const r = await fetch('/api/sa/areas/province-bulk', {
        method: 'PUT', headers: H(), body: JSON.stringify({ areaIds, provinceId }),
      });
      const j = await r.json();
      if (j.success) {
        setAreas(j.data);
        await loadProvinceCounts();
        showToast(`✅ تم نقل ${j.updated} منطقة`);
      } else showToast('❌ ' + (j.error || 'فشل النقل'), '#dc2626');
    } catch { showToast('❌ تعذّر الاتصال بالخادم', '#dc2626'); }
    finally { setAreaCrudBusy(false); }
  };

  // نقل مناطق إلى قسم (كرخ/رصافة). السيرفر يضبط provinceId ليطابق محافظة
  // القسم، فلا يمكن أن تنتهي منطقة تحت قسم لا يتبع محافظتها.
  const assignAreaSubProvince = async (areaIds: number[], subProvinceId: number | null) => {
    if (areaIds.length === 0) return;
    setAreaCrudBusy(true);
    try {
      const r = await fetch('/api/sa/areas/sub-province-bulk', {
        method: 'PUT', headers: H(), body: JSON.stringify({ areaIds, subProvinceId }),
      });
      const j = await r.json();
      if (j.success) {
        setAreas(j.data);
        await loadProvinceCounts();
        showToast(`✅ تم نقل ${j.updated} منطقة`);
      } else showToast('❌ ' + (j.error || 'فشل النقل'), '#dc2626');
    } catch { showToast('❌ تعذّر الاتصال بالخادم', '#dc2626'); }
    finally { setAreaCrudBusy(false); }
  };

  // أعداد المناطق لكل محافظة تتغيّر بعد أي نقل — أعد جلبها
  const loadProvinceCounts = async () => {
    try {
      const [r, rs] = await Promise.all([
        fetch('/api/sa/provinces', { headers: H() }),
        fetch('/api/sa/sub-provinces', { headers: H() }),
      ]);
      const j = await r.json();
      if (j.success) setProvinces(j.data);
      const js = await rs.json();
      if (js.success) setSubProvinces(js.data);
    } catch { /* غير حابس */ }
  };

  const openDeleteArea = async (id: number, name: string) => {
    setAreaCrudBusy(true);
    try {
      const r = await fetch(`/api/sa/areas/${id}/usage`, { headers: H() });
      const j = await r.json();
      if (!j.success) { showToast('❌ ' + j.error, '#dc2626'); return; }
      setDeleteTransferTo('');
      setDeleteAreaInfo({ id, name, usage: j.usage, total: j.total, blocking: j.blocking });
    } catch { showToast('❌ تعذّر الاتصال بالخادم', '#dc2626'); }
    finally { setAreaCrudBusy(false); }
  };

  const confirmDeleteArea = async (mode: 'detach' | 'transfer') => {
    if (!deleteAreaInfo) return;
    const body = mode === 'transfer' ? { transferTo: deleteTransferTo } : {};
    if (mode === 'transfer' && !deleteTransferTo) { showToast('اختر منطقة لنقل البيانات إليها', '#dc2626'); return; }
    setAreaCrudBusy(true);
    try {
      const r = await fetch(`/api/sa/areas/${deleteAreaInfo.id}`, { method: 'DELETE', headers: H(), body: JSON.stringify(body) });
      const j = await r.json();
      if (j.success) {
        setAreas(j.data);
        setDraftAreaIds(prev => prev.filter(x => x !== deleteAreaInfo.id));
        setDeleteAreaInfo(null);
        showToast(mode === 'transfer' ? '✅ تم نقل البيانات وحذف المنطقة' : '✅ تم حذف المنطقة');
      } else showToast('❌ ' + j.error, '#dc2626');
    } catch { showToast('❌ تعذّر الاتصال بالخادم', '#dc2626'); }
    finally { setAreaCrudBusy(false); }
  };

  const saveFeatures = async () => {
    if (!detail) return;
    setSaving(true);
    try {
      const res = await fetch(`/api/sa/users/${detail.id}/features`, {
        method: 'PUT', headers: H(), body: JSON.stringify({
          disabledFeatures: draftDisabledFeats,
          enabledFeatures: enabledOptInFeatures(draftDisabledFeats),
          requireGps: draftRequireGps,
          disableActivityLog: draftDisableActLog,
          hiddenFromOrgChart: draftHiddenOrgChart,
          doctorFilterByArea: draftDoctorFilter.byArea,
          doctorFilterPlanMode: draftDoctorFilter.planMode,
          doctorFilterSurveyOnly: draftDoctorFilter.surveyOnly,
          defaultReportView: draftDefaultReportView,
          timeTheme: draftTimeTheme,
        }),
      });
      if (!res.ok) {
        if (res.status === 401) {
          showToast('انتهت صلاحية الجلسة — يرجى إعادة تسجيل الدخول', '#dc2626');
          logout();
          return;
        }
        let errMsg = 'فشل الحفظ';
        try { const j = await res.json(); if (j?.error) errMsg = j.error; } catch {}
        showToast('❌ ' + errMsg, '#dc2626');
        return;
      }
      loadDetail(detail.id, { keepTab: true });
      showToast('✅ تم الحفظ');
    } catch (e) {
      console.error('saveFeatures error:', e);
      showToast('❌ تعذّر الاتصال بالخادم', '#dc2626');
    } finally {
      setSaving(false);
    }
  };

  const toggleUser = async (u: UserRow) => {
    await fetch(`/api/sa/users/${u.id}`, { method: 'PUT', headers: H(), body: JSON.stringify({ isActive: !u.isActive }) });
    reloadProvinceStructure();
  };

  const delUser = async (u: UserRow) => {
    if (!confirm(
      `حذف مستخدم "${u.username}"؟\n\n` +
      `سيُحذف حساب الدخول فقط. المبيعات والملفات المرفوعة وسجل الزيارات والمناديب المرتبطة بهذا الحساب لا تُحذف — تبقى محفوظة بدون ربط بحساب. إن أردت إيقاف الحساب مؤقتاً مع الاحتفاظ بكل شيء كما هو، استخدم "تعطيل" بدلاً من الحذف.\n\n` +
      `لن يمكن التراجع عن هذا الإجراء.`
    )) return;
    try {
      let res = await fetch(`/api/sa/users/${u.id}`, { method: 'DELETE', headers: H() });
      // If activity data blocks the delete, offer a force delete that removes it too.
      if (res.status === 409) {
        const j = await res.json().catch(() => ({}));
        if (j.code === 'HAS_DEPENDENCIES') {
          if (!confirm(
            'لهذا المستخدم بيانات مرتبطة (بلان يومي، فواتير تجارية، كشوفات استحصال، إعجابات/تعليقات على الزيارات).\n\n' +
            '⚠️ الحذف النهائي سيحذف هذه البيانات نهائياً ولا يمكن التراجع.\n' +
            '(المبيعات والملفات والكيانات المشتركة — الأطباء/الصيدليات/الايتمات/المناطق — تبقى دون نسبتها له.)\n\n' +
            'هل تريد الحذف النهائي مع كل بياناته؟'
          )) return;
          res = await fetch(`/api/sa/users/${u.id}?force=1`, { method: 'DELETE', headers: H() });
        }
      }
      const json = await res.json().catch(() => ({}));
      if (!res.ok) {
        showToast(`❌ ${json.error || 'تعذّر حذف المستخدم'}`, '#dc2626');
        return;
      }
      reloadProvinceStructure(); if (detail?.id === u.id) setDetail(null);
      showToast('✅ تم حذف المستخدم');
    } catch (e) {
      console.error('delUser error:', e);
      showToast('❌ تعذّر الاتصال بالخادم', '#dc2626');
    }
  };

  const areaFold = useAreaFold(detail?.id);
  // من يغطي كل منطقة من تيم هذا الحساب (تبويب «المناطق»)
  const areaCov = useAreaCoverage(detail && tab === 'areas' ? `/api/sa/users/${detail.id}/area-coverage` : null, H);

  // ── DETAIL VIEW ────────────────────────────────────────────
  if (detail) {
    const selCompanyIds = draftCompanyIds;
    const selLineIds    = draftLineIds;
    const selItemIds    = draftItemIds;
    const selStockCompanyIds = draftStockCompanyIds;
    const selStockItemIds    = draftStockItemIds;
    const selAreaIds    = draftAreaIds;
    const selProvinceIds = draftProvinceIds;
    const selMgrIds     = draftMgrIds;
    const selSubIds     = draftSubIds;

    // «الموظفون»: مرشّحو التعيين مرتّبون — حسابات إدارة المكتب أولاً، ثم البقية
    // حسب اسم الشركة الأساسية، وداخل كل شركة المدراء قبل المندوبين.
    const MANAGER_ROLES = new Set(['company_manager', 'supervisor', 'product_manager', 'team_leader', 'commercial_supervisor', 'commercial_team_leader', 'admin', 'manager']);
    const REP_ROLES     = new Set(['scientific_rep', 'commercial_rep']);
    const roleGroupRank = (role: string) => MANAGER_ROLES.has(role) ? 0 : REP_ROLES.has(role) ? 1 : 2;
    const primaryCompanyNameOf = (u: UserRow) => {
      // المسوّق ليس لشركة بعينها (كل شركاته متساوية) — يُعرض ويُجمَّع باسم «المسوقين» وقسمه
      if (isMarketer(u)) return `🏪 المسوقين${u.side ? ` — ${u.side}` : ''}`;
      const cas = u.companyAssignments ?? [];
      return (cas.find(a => a.isPrimary) ?? cas[0])?.company?.name ?? '';
    };
    // مدير المسوقين: موظفوه مسوقون فقط — لا يُعرض عليه علمي (المحفوظ خطأً يبقى ظاهراً ليُلغى)
    const savedSubIds = new Set((detail.subordinatesOfUser ?? []).map(a => a.userId));
    const marketersOnly = detail.role === 'company_manager' && isMarketer(detail);
    const employeeCandidates = users
      .filter(u => u.id !== detail.id && (!marketersOnly || isMarketer(u) || savedSubIds.has(u.id)))
      .slice()
      .sort((a, b) => {
        const officeA = OFFICE_SCOPED_ROLES.has(a.role) ? 0 : 1;
        const officeB = OFFICE_SCOPED_ROLES.has(b.role) ? 0 : 1;
        if (officeA !== officeB) return officeA - officeB;
        if (officeA === 0) return (a.displayName || a.username).localeCompare(b.displayName || b.username, 'ar');
        const cmpCompany = primaryCompanyNameOf(a).localeCompare(primaryCompanyNameOf(b), 'ar');
        if (cmpCompany !== 0) return cmpCompany;
        const cmpRole = roleGroupRank(a.role) - roleGroupRank(b.role);
        if (cmpRole !== 0) return cmpRole;
        return (a.displayName || a.username).localeCompare(b.displayName || b.username, 'ar');
      });

    // The areas list comes from the active survey (deduped). A user may still be
    // assigned to areas NOT in that survey list (legacy / non-survey areas). Those
    // count toward the assignment total but would otherwise be invisible — surface
    // them as extra rows so the tab count matches what's shown and the admin can
    // see/uncheck them.
    const assignedExtraAreas = (detail.areaAssignments ?? [])
      .filter(aa => !areas.some(a => a.id === aa.areaId))
      .map(aa => ({
        id: aa.areaId, name: aa.area?.name ?? `#${aa.areaId}`,
        provinceId: null as number | null, provinceConflict: null as string | null,
        subProvinceId: null as number | null,
        _extra: true as const,
      }));
    const displayAreas = [...areas, ...assignedExtraAreas];
    const tree = areaTreeInfo(displayAreas);
    // رئيسية مؤشَّرة ⇒ فرعياتها مؤشَّرة (lib/areaTree.ts)
    const draftEffective = expandAreaIds(draftAreaIds, displayAreas);
    const toggleDraft = (ids: number[], on: boolean) => setDraftAreaIds(toggleAreaIds(draftAreaIds, ids, on, displayAreas));

    // ── تجميع المناطق حسب المحافظة ─────────────────────────────────────────
    // المناطق «خارج السيرفي» وأي منطقة بلا محافظة تقع في مجموعة «غير محدد».
    const provinceById = new Map(provinces.map(p => [p.id, p]));
    const filteredAreas = displayAreas.filter(
      a => !areaSearch || a.name.toLowerCase().includes(areaSearch.toLowerCase()),
    );
    // ── بناء الشجرة: محافظة ← قسم (كرخ/رصافة) ← مناطق ────────────────────
    // القسم مستوى اختياري: مناطق المحافظة التي لا قسم لها تظهر مباشرة تحتها
    // في مجموعة فرعية ضمنية (subKey='direct')، فلا تختفي.
    type SubGroup = { subKey: string; sub: SubProvince | null; areas: typeof filteredAreas };
    type Group = { key: string; province: Province | null; areas: typeof filteredAreas; subs: SubGroup[] };

    const subById = new Map(subProvinces.map(s => [s.id, s]));
    const groupsMap = new Map<string, Group>();
    const ensureGroup = (key: string, province: Province | null): Group => {
      if (!groupsMap.has(key)) groupsMap.set(key, { key, province, areas: [], subs: [] });
      return groupsMap.get(key)!;
    };
    const ensureSub = (g: Group, sub: SubProvince | null): SubGroup => {
      const subKey = sub ? String(sub.id) : 'direct';
      let sg = g.subs.find(s => s.subKey === subKey);
      if (!sg) { sg = { subKey, sub, areas: [] }; g.subs.push(sg); }
      return sg;
    };

    for (const a of filteredAreas) {
      const p = a.provinceId != null ? provinceById.get(a.provinceId) ?? null : null;
      const g = ensureGroup(p ? String(p.id) : 'none', p);
      g.areas.push(a);
      // القسم يُحتسب فقط داخل محافظته — منطقة بقسم لا يتبع محافظتها تُعامَل كبلا قسم
      const s = a.subProvinceId != null ? subById.get(a.subProvinceId) ?? null : null;
      ensureSub(g, s && p && s.provinceId === p.id ? s : null).areas.push(a);
    }

    // محافظات/أقسام معيّنة للمستخدم لكن بلا مناطق بعد — تظهر كي لا يصير التعيين خفياً
    if (!areaSearch) {
      for (const pid of draftProvinceIds) {
        if (provinceById.has(pid)) ensureGroup(String(pid), provinceById.get(pid)!);
      }
      for (const sid of draftSubProvinceIds) {
        const s = subById.get(sid);
        if (!s) continue;
        const p = provinceById.get(s.provinceId) ?? null;
        ensureSub(ensureGroup(p ? String(p.id) : 'none', p), s);
      }
      // أقسام موجودة أصلاً داخل محافظة معروضة — تظهر فارغة بدل أن تختفي
      for (const s of subProvinces) {
        const key = String(s.provinceId);
        if (groupsMap.has(key)) ensureSub(groupsMap.get(key)!, s);
      }
    }

    const areaGroups = [...groupsMap.values()].sort((x, y) => {
      if (!x.province) return 1;   // «غير محدد» دائماً في الأسفل
      if (!y.province) return -1;
      return (x.province.sortOrder ?? 0) - (y.province.sortOrder ?? 0)
          || x.province.name.localeCompare(y.province.name, 'ar');
    });
    // «بلا قسم» أسفل الأقسام المسمّاة داخل كل محافظة
    for (const g of areaGroups) {
      g.subs.sort((x, y) => {
        if (!x.sub) return 1;
        if (!y.sub) return -1;
        return (x.sub.sortOrder ?? 0) - (y.sub.sortOrder ?? 0)
            || x.sub.name.localeCompare(y.sub.name, 'ar');
      });
    }

    // مشمولة ضمنياً = عبر المحافظة كاملة، أو عبر قسم معيَّن منها
    const impliedAreaIds = new Set(
      displayAreas.filter(a =>
        (a.provinceId != null && draftProvinceIds.includes(a.provinceId))
        || (a.subProvinceId != null && draftSubProvinceIds.includes(a.subProvinceId)),
      ).map(a => a.id),
    );
    // راية «كل المناطق تلقائياً»: النطاق الفعلي = كل صفوف Area على الخادم، لا
    // التأشيرات المحفوظة — فنعرض العدد الكلي كي يتطابق ما يراه المشرف مع ما
    // يراه المستخدم فعلاً (وكي يتساوى حسابان مُفعَّلان بدل 163 مقابل 142).
    const autoAllAreas   = detail.autoAllAreas === true;
    const autoAllEligible = detail.autoAllAreasEligible ?? ALL_AREAS_ROLES.has(detail.role);
    const effectiveAreaCount = autoAllAreas
      ? (detail.totalAreaCount ?? displayAreas.length)
      : new Set([...draftEffective, ...impliedAreaIds]).size;
    const conflictCount = displayAreas.filter(a => a.provinceConflict).length;
    // تنبيه «عند مندوب آخر» لما أُضيف منذ آخر حفظ فقط، و«بلا مندوب» لكل ما لا يغطيه أحد
    const pickedAreaIds = new Set([...draftEffective, ...impliedAreaIds]);
    const savedProvIds = new Set((detail.provinceAssignments ?? []).map(p => p.provinceId));
    const savedSubProvIds = new Set((detail.subProvinceAssignments ?? []).map(s => s.subProvinceId));
    const savedAreaIds = expandAreaIds([
      ...detail.areaAssignments.map(a => a.areaId),
      ...displayAreas.filter(a => (a.provinceId != null && savedProvIds.has(a.provinceId)) || (a.subProvinceId != null && savedSubProvIds.has(a.subProvinceId))).map(a => a.id),
    ], displayAreas);
    const uncoveredAreas = uncoveredAreaIds(areaCov, displayAreas, pickedAreaIds);


    // ايتمات كتالوج شركات المستخدم، مفلترة بالبحث ومجمّعة حسب الشركة (لتبويب «الايتمات»).
    const filteredItems = items.filter(i => !itemSearch || i.name.toLowerCase().includes(itemSearch.toLowerCase()));
    const itemGroups = Object.entries(
      filteredItems.reduce<Record<string, Item[]>>((acc, i) => {
        const key = i.companyName || '—';
        (acc[key] ||= []).push(i);
        return acc;
      }, {})
    );

    // نفس التجميع لكتالوج تبويب «نطاق الستوك» (شركات/كتالوج مختلفَين عن الأعلى)
    const filteredStockItems = stockCatalogItems.filter(i => !stockItemSearch || i.name.toLowerCase().includes(stockItemSearch.toLowerCase()));
    const stockItemGroups = Object.entries(
      filteredStockItems.reduce<Record<string, Item[]>>((acc, i) => {
        const key = i.companyName || '—';
        (acc[key] ||= []).push(i);
        return acc;
      }, {})
    );
    const officeCompaniesForStock = companies.filter(c => c.officeId === detail.officeId);

    const TabBtn = ({ id, icon, label, count, dirty }: { id: typeof tab; icon: string; label: string; count?: number; dirty?: boolean }) => (
      <TabPill active={tab === id} icon={icon} label={label} count={count} dirty={dirty} onClick={() => { setTab(id); setAssignSearch(''); }} />
    );

    return (
      <div>
        <button onClick={goBack} style={{ ...btnStyle('#64748b', true), marginBottom: 20 }}>← رجوع</button>
        <div className="sa-detail-head" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 16, gap: 8 }}>
          <div>
            <h2 style={{ margin: 0, fontSize: 20, fontWeight: 700 }}>👤 {detail.displayName || detail.username}</h2>
            <span style={{ fontSize: 12, color: '#64748b' }}>{detail.username} · {roleLabelOf(detail)} · {detail.office?.name || '—'}</span>
          </div>
          <button onClick={() => setForm({ ...detail, role: formRoleOf(detail), password: '', _origName: detail.displayName || detail.username, _extOrig: { dofiedRepId: (detail as any).dofiedRepId, dofiedName: (detail as any).dofiedName, mercatoName: (detail as any).mercatoName } })} style={btnStyle('#3b82f6', true)}>تعديل البيانات</button>
        </div>

        <div className="sa-tabs-scroll" style={{ display: 'flex', gap: 8, marginBottom: 16, flexWrap: 'wrap', padding: 8, background: '#f8fafc', border: '1px solid #e2e8f0', borderRadius: 14 }}>
          <TabBtn id="info"       icon="ℹ️" label="معلومات" />
          <TabBtn id="companies"  icon="🏭" label="الشركات"     count={selCompanyIds.length} dirty={companiesDirty} />
          <TabBtn id="lines"      icon="🧬" label="اللاينات"    count={selLineIds.length} />
          <TabBtn id="items"      icon="💊" label="الايتمات"    count={selItemIds.length} />
          {isMarketer(detail) && <TabBtn id="tiers" icon="⭐" label="رئيسي / ثانوي" />}
          <TabBtn id="stockScope" icon="📦" label="نطاق الستوك" count={selStockCompanyIds.length + selStockItemIds.length} />
          <TabBtn id="areas"      icon="📍" label="المناطق"     count={effectiveAreaCount} />
          <TabBtn id="managers"   icon="👔" label="المدراء"     count={selMgrIds.length} />
          <TabBtn id="employees"  icon="👥" label="الموظفون"    count={selSubIds.length} />
          <TabBtn id="features"   icon="🎛️" label="المميزات" />
        </div>

        <div className="sa-detail-panel" style={{ background: '#fff', border: '1px solid #e2e8f0', borderRadius: 16, padding: 22, boxShadow: '0 1px 3px rgba(15,23,42,.05)' }}>
          {tab === 'info' && (
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 16 }}>
              {[
                ['اسم المستخدم', detail.username],
                ['الاسم الظاهر', detail.displayName || '—'],
                ['الدور', roleLabelOf(detail)],
                ['الهاتف', detail.phone || '—'],
                ['المكتب', detail.office?.name || '—'],
                ['الحالة', detail.isActive ? '🟢 نشط' : '🔴 معطل'],
                ['رقم دوفايد', (detail as any).dofiedRepId || '—'],
                ['اسمه في دوفايد', (detail as any).dofiedName || '—'],
                ['اسمه في ميركاتو', (detail as any).mercatoName || '—'],
              ].map(([k, v]) => (
                <div key={k}><div style={{ fontSize: 11, color: '#94a3b8', textTransform: 'uppercase', marginBottom: 3 }}>{k}</div><div style={{ fontWeight: 600 }}>{v}</div></div>
              ))}
              <ListNoteField key={detail.id} userId={detail.id} initial={(detail as any).listNote ?? ''} headers={H} onSaved={() => loadDetail(detail.id)} />
              {(detail as any).quickLogin && (
                <QuickLoginField key={`ql${detail.id}`} userId={detail.id} byPassword={!['scientific_rep', 'commercial_rep', 'team_leader'].includes(detail.role)} ql={(detail as any).quickLogin} headers={H} onSaved={() => loadDetail(detail.id)} />
              )}
              {/* Linked Rep row */}
              <div style={{ gridColumn: '1 / -1' }}>
                <div style={{ fontSize: 11, color: '#94a3b8', textTransform: 'uppercase', marginBottom: 6 }}>المندوب المرتبط (linkedRepId)</div>
                <div style={{ display: 'flex', alignItems: 'center', gap: 10, background: detail.linkedRepId ? '#f0fdf4' : '#fff7ed', border: `1px solid ${detail.linkedRepId ? '#86efac' : '#fed7aa'}`, borderRadius: 8, padding: '10px 14px', flexWrap: 'wrap' }}>
                  {detail.linkedRepId ? (
                    <>
                      <span style={{ fontWeight: 700 }}>🔗 #{detail.linkedRepId} — {detail.linkedRep?.name || '؟'}</span>
                      <button
                        onClick={async () => {
                          if (!confirm(`فك ارتباط المندوب عن ${detail.displayName || detail.username}؟`)) return;
                          const r = await fetch(`/api/sa/users/${detail.id}`, { method: 'PUT', headers: H(), body: JSON.stringify({ linkedRepId: null }) });
                          if (r.ok) { setRepInfoData(null); loadDetail(detail.id); }
                        }}
                        style={{ ...btnStyle('#ef4444', true), marginRight: 'auto', fontSize: 12, padding: '5px 12px' }}
                      >🔓 فك الارتباط</button>
                    </>
                  ) : (
                    <span style={{ color: '#92400e', fontWeight: 600 }}>⚠️ لا يوجد مندوب مرتبط — سيُنشأ تلقائياً عند أول تحميل للتقارير</span>
                  )}
                  <button
                    onClick={async () => {
                      const r = await fetch(`/api/sa/users/${detail.id}/rep-info`, { headers: H() });
                      const d = await r.json();
                      setRepInfoData(d.success ? d.data : null);
                    }}
                    style={{ ...btnStyle('#6366f1', true), fontSize: 12, padding: '5px 12px' }}
                  >🔍 تشخيص المندوبين</button>
                </div>
                {repInfoData && (
                  <div style={{ marginTop: 10, background: '#f8fafc', border: '1px solid #e2e8f0', borderRadius: 8, padding: 14, fontSize: 13 }}>
                    <div style={{ fontWeight: 700, marginBottom: 8, color: '#0f172a' }}>📊 سجلات ScientificRepresentative المرتبطة بهذا المستخدم:</div>
                    {repInfoData.repsByUserId.length === 0 ? (
                      <div style={{ color: '#64748b' }}>لا توجد سجلات بـ userId = {detail.id}</div>
                    ) : (
                      repInfoData.repsByUserId.map((r: any) => (
                        <div key={r.id} style={{ display: 'flex', gap: 8, alignItems: 'center', padding: '6px 0', borderBottom: '1px solid #f1f5f9' }}>
                          <span style={{ background: repInfoData.user.linkedRepId === r.id ? '#dcfce7' : '#f1f5f9', color: repInfoData.user.linkedRepId === r.id ? '#16a34a' : '#475569', borderRadius: 6, padding: '2px 8px', fontWeight: 700 }}>
                            #{r.id} {repInfoData.user.linkedRepId === r.id ? '✓ مرتبط حالياً' : ''}
                          </span>
                          <span>{r.name}</span>
                          <span style={{ color: '#94a3b8' }}>· زيارات أطباء: {r._count.doctorVisits} · زيارات صيادليات: {r._count.pharmacyVisits}</span>
                          {repInfoData.user.linkedRepId !== r.id && (
                            <button
                              onClick={async () => {
                                if (!confirm(`ربط المستخدم بالمندوب #${r.id}؟`)) return;
                                const res = await fetch(`/api/sa/users/${detail.id}`, { method: 'PUT', headers: H(), body: JSON.stringify({ linkedRepId: r.id }) });
                                if (res.ok) { setRepInfoData(null); loadDetail(detail.id); }
                              }}
                              style={{ ...btnStyle('#0ea5e9', true), fontSize: 11, padding: '3px 8px' }}
                            >ربط</button>
                          )}
                        </div>
                      ))
                    )}
                    {repInfoData.linkedRep && repInfoData.linkedRep.userId !== detail.id && (
                      <div style={{ marginTop: 8, background: '#fef2f2', border: '1px solid #fca5a5', borderRadius: 6, padding: 8, color: '#991b1b', fontWeight: 600 }}>
                        ⚠️ المندوب المرتبط حالياً #{repInfoData.linkedRep.id} — userId في قاعدة البيانات = {repInfoData.linkedRep.userId ?? 'null'} (ليس {detail.id})
                        · زيارات: {repInfoData.linkedRep._count.doctorVisits + repInfoData.linkedRep._count.pharmacyVisits}
                      </div>
                    )}
                  </div>
                )}
              </div>
            </div>
          )}
          {tab === 'companies' && OFFICE_SCOPED_ROLES.has(detail.role) && (() => {
            const officeCompaniesForDetail = companies.filter(c => c.officeId === detail.officeId);
            return (
            <div>
              <SectionHead icon="🏭" title="الشركات" hint="هذا الدور يعمل على مستوى المكتب كله." />
              <Note>
                ℹ️ كل شركات مكتبه ({officeCompaniesForDetail.length}) معيَّنة له تلقائياً ولا يمكن اختيارها يدوياً. أي شركة تُضاف لاحقاً لهذا المكتب تُعيَّن له فوراً كذلك.
              </Note>
              <div style={{ border: '1px solid #e2e8f0', borderRadius: 12 }}>
                <ChipGrid>
                  {officeCompaniesForDetail.map(c => (
                    <Chip key={c.id} checked disabled onChange={() => {}} label={c.name} />
                  ))}
                </ChipGrid>
              </div>
            </div>
            );
          })()}
          {tab === 'companies' && !OFFICE_SCOPED_ROLES.has(detail.role) && (() => {
            const isPharmacyRep = detail.linkedRep?.repKind === 'pharmacy';
            const noPrimaryRole = detail.role === 'office_manager' || detail.role === 'product_manager' || provLeaderIds.has(detail.id) || isPharmacyRep;
            const q = assignSearch.trim().toLowerCase();
            const shown = companies.filter(c => !q || c.name.toLowerCase().includes(q));
            return (
            <div>
              {provLeaderIds.has(detail.id) && provLeaderScopeBox}
              <SectionHead
                icon="🏭"
                title="الشركات المعيَّنة"
                hint={isPharmacyRep
                  ? 'مسوق (فارمسي لاين): بلا شركة رئيسية — كل الشركات المختارة متساوية، ويظهر لمدير كل شركة منها.'
                  : noPrimaryRole
                  ? (detail.role === 'product_manager' || provLeaderIds.has(detail.id)
                      ? (provLeaderIds.has(detail.id)
                          ? 'تيم ليدر محافظة: بلا شركة رئيسية — اختر الشركات المعيَّنة له (ليس شرطاً كلها).'
                          : 'مدير المنتج: بلا شركة رئيسية — اختر الشركات التي يديرها (ليس شرطاً كلها)، وكلها تابعة له بالتساوي.')
                      : 'مدير المكتب: لا فرق بين شركة رئيسية وثانوية — كل الشركات المختارة تابعة له بالتساوي، وكل مدرائها ومندوبيها يُعتبرون تحت إدارته.')
                  : '⭐ الشركة الرئيسية تُحدَّد على أساسها التيمات والهيكل الإداري وربط المدير. الشركات الثانوية: عمل كامل وتظهر ايتماتها، لكن خارج تكوين الفريق.'}
              />
              <PickerBar
                selected={draftCompanyIds.length}
                total={companies.length}
                onAll={() => { setDraftCompanyIds(companies.map(c => c.id)); setDraftPrimaryCompanyId(prev => prev ?? companies[0]?.id ?? null); }}
                onNone={() => { setDraftCompanyIds([]); setDraftPrimaryCompanyId(null); }}
                search={assignSearch}
                onSearch={companies.length > 8 ? setAssignSearch : undefined}
                placeholder="بحث عن شركة..."
              />
              <div style={{ border: '1px solid #e2e8f0', borderRadius: 12, maxHeight: 420, overflowY: 'auto' }}>
                {shown.length === 0 ? <div style={{ padding: 16, color: '#94a3b8', fontSize: 13, textAlign: 'center' }}>لا توجد شركات مطابقة</div> : (
                <ChipGrid min={200}>
                  {shown.map(c => {
                    const checked = draftCompanyIds.includes(c.id);
                    const isPrimary = !noPrimaryRole && draftPrimaryCompanyId === c.id;
                    return (
                      <Chip
                        key={c.id}
                        checked={checked}
                        label={c.name}
                        highlight={isPrimary ? '#fef9c3' : undefined}
                        // تحديث دالي (prev =>) لا من نسخة الـrender: النقر السريع على عدة مربعات
                        // كان يضيّع اختيارات (قراءة حالة قديمة قبل اكتمال إعادة الرسم — والصفحة ثقيلة).
                        onChange={on => {
                          setDraftCompanyIds(prev => {
                            const next = on ? (prev.includes(c.id) ? prev : [...prev, c.id]) : prev.filter(x => x !== c.id);
                            setDraftPrimaryCompanyId(p => (on ? (p == null ? c.id : p) : (p === c.id ? (next[0] ?? null) : p)));
                            return next;
                          });
                          // إلغاء شركة يُسقط ايتماتها من القائمة البيضاء كي لا تبقى مختارة بلا شركة
                          if (!on) {
                            const gone = new Set(items.filter(i => i.companyId === c.id).map(i => i.id));
                            if (gone.size) setDraftItemIds(prev => prev.filter(x => !gone.has(x)));
                          }
                        }}
                        trailing={checked && !noPrimaryRole ? (
                          <button type="button" onClick={() => setDraftPrimaryCompanyId(c.id)} title={isPrimary ? 'الشركة الرئيسية' : 'تعيين كرئيسية'}
                            style={{ background: isPrimary ? '#fde68a' : 'none', border: 'none', borderRadius: 6, cursor: 'pointer', fontSize: isPrimary ? 11 : 15, fontWeight: 700, color: '#854d0e', padding: '2px 6px', opacity: isPrimary ? 1 : 0.4 }}>
                            {isPrimary ? '⭐ رئيسية' : '☆'}
                          </button>
                        ) : undefined}
                      />
                    );
                  })}
                </ChipGrid>
                )}
              </div>
              <SaveBar
                tone={companySaveState === 'error' ? 'error' : companiesDirty ? 'warn' : 'ok'}
                status={companySaveState === 'saving' ? '⏳ جارٍ الحفظ...'
                  : companySaveState === 'error' ? '❌ لم يُحفظ — اضغط «حفظ الآن»'
                  : companiesDirty ? '● تغييرات غير محفوظة (تُحفظ تلقائياً)'
                  : `✅ محفوظ (${savedCompanyIds.length}) — الاختيار يُحفظ تلقائياً وتظهر ايتماته فوراً في «الايتمات»`}
                onSave={() => persistCompanies(draftCompanyIds, draftPrimaryCompanyId)}
                saving={companySaveState === 'saving'}
                label={companySaveState === 'error' ? '↻ إعادة المحاولة' : '💾 حفظ الآن'}
              />
            </div>
            );
          })()}
          {tab === 'lines' && (() => {
            const q = assignSearch.trim().toLowerCase();
            const shown = lines.filter(l => !q || (l.name || '').toLowerCase().includes(q));
            return (
            <div>
              <SectionHead icon="🧬" title="اللاينات" hint="اختر اللاينات التي يعمل عليها هذا المستخدم." />
              <PickerBar
                selected={draftLineIds.length}
                total={lines.length}
                onAll={() => setDraftLineIds(lines.map(l => l.id))}
                onNone={() => setDraftLineIds([])}
                search={assignSearch}
                onSearch={lines.length > 8 ? setAssignSearch : undefined}
                placeholder="بحث عن لاين..."
              />
              {lines.length === 0 ? <Empty>لا توجد لاينات</Empty> : (
                <div style={{ border: '1px solid #e2e8f0', borderRadius: 12, maxHeight: 420, overflowY: 'auto' }}>
                  <ChipGrid>
                    {shown.map(l => (
                      <Chip key={l.id} checked={draftLineIds.includes(l.id)} label={l.name || `لاين #${l.id}`}
                        onChange={on => setDraftLineIds(prev => on ? (prev.includes(l.id) ? prev : [...prev, l.id]) : prev.filter(x => x !== l.id))} />
                    ))}
                  </ChipGrid>
                </div>
              )}
              <SaveBar onSave={() => saveAssignment('lines', draftLineIds)} saving={saving} />
            </div>
            );
          })()}
          {tab === 'items' && (
            <div>
              {provLeaderIds.has(detail.id) && provLeaderScopeBox}
              <SectionHead
                icon="💊"
                title="الايتمات"
                hint={<>هذه ايتمات الشركات المعيّنة لهذا المستخدم. اختر عدداً منها ليعمل عليها فقط — وإذا لم تختر أي ايتم يعمل على <b>كل</b> ايتمات شركاته، وأي ايتم يُضاف للشركة لاحقاً يظهر له تلقائياً.</>}
              />
              <div style={{ fontSize: 12, color: '#334155', marginBottom: 12, display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>
                <span style={{ fontWeight: 700 }}>شركات هذا المستخدم:</span>
                {draftCompanyIds.length === 0 && <span style={{ color: '#94a3b8' }}>— لا توجد</span>}
                {draftCompanyIds.map(cid => {
                  const c = companies.find(x => x.id === cid);
                  const unsaved = !savedCompanyIds.includes(cid);
                  return (
                    <span key={cid} title={unsaved ? 'غير محفوظة بعد — تُحفظ تلقائياً' : 'محفوظة'}
                      style={{ background: unsaved ? '#fef3c7' : '#eef2ff', color: unsaved ? '#92400e' : '#3730a3',
                        border: `1px solid ${unsaved ? '#fcd34d' : '#c7d2fe'}`, borderRadius: 20, padding: '2px 10px', fontWeight: 600 }}>
                      🏭 {c?.name ?? `#${cid}`}{unsaved ? ' ●' : ''}
                    </span>
                  );
                })}
              </div>
              <PickerBar
                selected={draftItemIds.length}
                total={items.length}
                onAll={() => setDraftItemIds(items.map(i => i.id))}
                onNone={() => setDraftItemIds([])}
                noneLabel="إلغاء الكل (= كل الايتمات)"
                search={itemSearch}
                onSearch={setItemSearch}
                placeholder="بحث عن ايتم..."
              />
              {items.length === 0 ? (
                <Empty>
                  {draftCompanyIds.length === 0
                    ? 'لا توجد ايتمات — عيّن شركة لهذا المستخدم من تبويب «الشركات»، وستظهر ايتمات كتالوجها هنا فوراً.'
                    : 'لا يوجد أي ايتم في كتالوج الشركات المختارة.'}
                </Empty>
              ) : (
                <ScrollList>
                  {itemGroups.length === 0 && <Empty>لا توجد ايتمات مطابقة</Empty>}
                  {itemGroups.map(([companyName, groupItems]) => {
                    const groupIds = groupItems.map(i => i.id);
                    return (
                      <GroupCard
                        key={companyName}
                        icon="🏭"
                        title={companyName}
                        sel={groupIds.filter(id => draftItemIds.includes(id)).length}
                        total={groupIds.length}
                        onToggleAll={on => setDraftItemIds(prev => setMany(prev, groupIds, on))}
                        forceOpen={!!itemSearch.trim()}
                        defaultOpen={itemGroups.length <= 3}
                      >
                        <ChipGrid>
                          {groupItems.map(i => (
                            <Chip key={i.id} checked={draftItemIds.includes(i.id)} label={i.name} title={i.name}
                              onChange={on => setDraftItemIds(prev => on ? (prev.includes(i.id) ? prev : [...prev, i.id]) : prev.filter(x => x !== i.id))} />
                          ))}
                        </ChipGrid>
                      </GroupCard>
                    );
                  })}
                </ScrollList>
              )}
              <SaveBar
                tone={draftItemIds.length === 0 ? 'ok' : 'muted'}
                status={draftItemIds.length === 0
                  ? '✓ لم تُختر ايتمات → المستخدم يعمل على كل ايتمات شركاته'
                  : `مُختار ${draftItemIds.length} ايتم — المستخدم يعمل عليها فقط`}
                onSave={async () => {
                  // القائمة البيضاء لا معنى لها قبل ثبوت شركات المستخدم — نفرّغ أي حفظ شركات مؤجّل أولاً
                  const ok = await flushCompanySave();
                  if (!ok) { showToast('❌ لم تُحفظ الشركات — لم يُحفظ اختيار الايتمات', '#dc2626'); return; }
                  await saveAssignment('items', draftItemIds);
                }}
                saving={saving}
                disabled={companySaveState === 'saving'}
              />
            </div>
          )}
          {tab === 'tiers' && (isMarketer(detail)
            ? <UserItemTiersTab userId={detail.id} items={items} whitelistIds={draftItemIds} headers={H} onToast={showToast} />
            : <Empty>فئات الايتمات (رئيسي / ثانوي) للمسوقين فقط.</Empty>)}
          {tab === 'stockScope' && (
            <div>
              <SectionHead
                icon="📦"
                title="نطاق الستوك"
                hint="نطاق خاص بصفحتي «Stock» و«رصيد المذاخر» فقط، منفصل عن «الشركات»/«الايتمات» (نطاق المبيعات). يقيّد ما يراه هذا المستخدم من ملف الستوك المُعمَّم عليه من موظف المكتب."
              />
              <Note>
                ℹ️ لم تختر شركات هنا؟ يرى المستخدم <b>كل</b> الشركات كما هو الآن.
                <br />
                ℹ️ لم تختر ايتمات هنا تحديداً؟ يرث تلقائياً ايتمات تبويب «الايتمات» إن كانت مقيَّدة، وإلا يرى <b>كل</b> الايتمات.
              </Note>

              <div style={{ fontWeight: 800, fontSize: 13.5, marginBottom: 8, color: '#1e293b' }}>🏭 الشركات</div>
              <PickerBar
                selected={draftStockCompanyIds.length}
                total={officeCompaniesForStock.length}
                onAll={() => setDraftStockCompanyIds(officeCompaniesForStock.map(c => c.id))}
                onNone={() => setDraftStockCompanyIds([])}
                noneLabel="إلغاء الكل (= كل الشركات)"
              />
              {officeCompaniesForStock.length === 0 ? <Empty>لا توجد شركات في هذا المكتب</Empty> : (
                <div style={{ border: '1px solid #e2e8f0', borderRadius: 12, maxHeight: 260, overflowY: 'auto' }}>
                  <ChipGrid min={200}>
                    {officeCompaniesForStock.map(c => (
                      <Chip key={c.id} checked={draftStockCompanyIds.includes(c.id)} label={c.name}
                        onChange={on => setDraftStockCompanyIds(prev => setMany(prev, [c.id], on))} />
                    ))}
                  </ChipGrid>
                </div>
              )}

              <div style={{ fontWeight: 800, fontSize: 13.5, margin: '20px 0 8px', color: '#1e293b' }}>💊 الايتمات</div>
              <PickerBar
                selected={draftStockItemIds.length}
                total={stockCatalogItems.length}
                onAll={() => setDraftStockItemIds(stockCatalogItems.map(i => i.id))}
                onNone={() => setDraftStockItemIds([])}
                noneLabel="إلغاء الكل (= كل الايتمات)"
                search={stockItemSearch}
                onSearch={setStockItemSearch}
                placeholder="بحث عن ايتم..."
              />
              {stockCatalogItems.length === 0 ? (
                <Empty>لا توجد ايتمات في كتالوج شركات هذا المكتب.</Empty>
              ) : (
                <ScrollList maxHeight={380}>
                  {stockItemGroups.length === 0 && <Empty>لا توجد ايتمات مطابقة</Empty>}
                  {stockItemGroups.map(([companyName, groupItems]) => {
                    const groupIds = groupItems.map(i => i.id);
                    return (
                      <GroupCard
                        key={companyName}
                        icon="🏭"
                        title={companyName}
                        sel={groupIds.filter(id => draftStockItemIds.includes(id)).length}
                        total={groupIds.length}
                        onToggleAll={on => setDraftStockItemIds(prev => setMany(prev, groupIds, on))}
                        forceOpen={!!stockItemSearch.trim()}
                        defaultOpen={false}
                      >
                        <ChipGrid>
                          {groupItems.map(i => (
                            <Chip key={i.id} checked={draftStockItemIds.includes(i.id)} label={i.name} title={i.name}
                              onChange={on => setDraftStockItemIds(prev => on ? (prev.includes(i.id) ? prev : [...prev, i.id]) : prev.filter(x => x !== i.id))} />
                          ))}
                        </ChipGrid>
                      </GroupCard>
                    );
                  })}
                </ScrollList>
              )}

              <SaveBar
                tone={(draftStockCompanyIds.length === 0 && draftStockItemIds.length === 0) ? 'ok' : 'muted'}
                status={(draftStockCompanyIds.length === 0 && draftStockItemIds.length === 0)
                  ? '✓ بلا تقييد → المستخدم يرى كل الستوك كما هو الآن'
                  : `مُقيَّد: ${draftStockCompanyIds.length} شركة، ${draftStockItemIds.length} ايتم`}
                onSave={saveStockScope}
                saving={saving}
              />
            </div>
          )}
          {tab === 'areas' && (
            <div>
              {/* 🌍 كل المناطق والمحافظات تلقائياً — بديل التعيين اليدوي لحسابات
                  الإدارة. مُفعَّلة ⇒ النطاق يُحسب وقت الاستعلام من كل صفوف Area،
                  فأي منطقة تُضاف (سوبر أدمن/رفع ملف/سيرفي خارجي) أو تُحذف أو
                  يُعاد تسميتها تنعكس فوراً بلا إعادة تعيين، ويتساوى كل الحسابات
                  المُفعَّلة في العدد بدل أن يختلف حساب عن آخر. */}
              {autoAllEligible && (
                <div style={{
                  marginBottom: 12, borderRadius: 14, padding: '12px 14px',
                  border: `2px solid ${autoAllAreas ? '#86efac' : '#e2e8f0'}`,
                  background: autoAllAreas ? '#f0fdf4' : '#fff',
                  display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap',
                }}>
                  <div style={{ width: 44, height: 44, borderRadius: 12, flexShrink: 0, background: autoAllAreas ? '#bbf7d0' : '#f1f5f9', display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: 24 }}>🌍</div>
                  <div style={{ flex: 1, minWidth: 220 }}>
                    <div style={{ fontWeight: 800, fontSize: 14, color: '#0f172a' }}>كل المناطق والمحافظات تلقائياً</div>
                    <div style={{ fontSize: 12, color: autoAllAreas ? '#166534' : '#64748b', marginTop: 3, lineHeight: 1.6 }}>
                      {autoAllAreas
                        ? `🟢 مفعّل — الحساب يشمل كل المناطق (${detail.totalAreaCount ?? '—'}) وكل المحافظات والأقسام. أي منطقة تُضاف أو تُحذف أو يُعدَّل اسمها (من السوبر أدمن أو السيرفي الخارجي أو رفع ملف) تنعكس فوراً بلا إعادة تعيين.`
                        : '⚪ معطّل — يعتمد الحساب على التحديد اليدوي أدناه، ولن تصله أي منطقة جديدة تلقائياً.'}
                    </div>
                  </div>
                  <label style={{ position: 'relative', width: 56, height: 30, flexShrink: 0, cursor: allAreasBusy ? 'wait' : 'pointer', opacity: allAreasBusy ? 0.5 : 1 }}>
                    <input
                      type="checkbox"
                      checked={autoAllAreas}
                      disabled={allAreasBusy}
                      onChange={e => toggleAllAreas(e.target.checked)}
                      style={{ opacity: 0, width: 0, height: 0 }}
                    />
                    <span style={{ position: 'absolute', inset: 0, background: autoAllAreas ? '#16a34a' : '#e2e8f0', borderRadius: 30, transition: 'background 0.2s' }} />
                    <span style={{ position: 'absolute', top: 5, left: autoAllAreas ? 31 : 5, width: 20, height: 20, background: '#fff', borderRadius: '50%', transition: 'left 0.2s', boxShadow: '0 1px 4px rgba(0,0,0,0.2)' }} />
                  </label>
                </div>
              )}
              <SectionHead icon="📍" title="مناطق العمل" hint="أشّر المحافظة أو القسم كاملاً لتعيين ديناميكي (تدخل المناطق الجديدة تلقائياً)، أو أشّر مناطق مفردة لتعيين ثابت." />
              <div style={{ display: 'flex', gap: 8, marginBottom: 12, flexWrap: 'wrap', padding: 10, background: '#f8fafc', border: '1px solid #e2e8f0', borderRadius: 12 }}>
                <span style={{ fontSize: 11.5, color: '#94a3b8', fontWeight: 700, alignSelf: 'center', marginInlineEnd: 4 }}>🛠️ أدوات المناطق:</span>
                <button
                  disabled={saving || mergeBusy}
                  title="دمج المناطق المتطابقة بعد التطبيع (الحارثية = الحارثيه) دون فقدان أي بيانات"
                  onClick={async () => {
                    if (!confirm('سيتم دمج المناطق المكررة المتطابقة بالاسم (مثل الحارثية/الحارثيه) في منطقة واحدة، مع نقل كل مبيعاتها. لا تُحذف أي بيانات. متابعة؟')) return;
                    setMergeBusy(true);
                    try {
                      const r = await fetch('/api/sa/areas/merge-duplicates', { method: 'POST', headers: H() });
                      const j = await r.json();
                      if (j.success) {
                        setAreas(j.data);
                        setDraftAreaIds(prev => prev.filter(id => j.data.some((a: any) => a.id === id)));
                        alert(j.mergedCount > 0 ? `✅ تم دمج ${j.mergedCount} منطقة مكررة` : '✅ لا توجد مناطق مكررة متطابقة');
                      } else { alert('❌ ' + j.error); }
                    } finally { setMergeBusy(false); }
                  }}
                  style={softBtn('#0d9488')}
                >
                  {mergeBusy ? '...' : '🧹 دمج المكررات'}
                </button>
                <button
                  disabled={saving || mergeBusy}
                  title="عرض المناطق المتشابهة (وليست متطابقة) لمراجعتها ودمجها يدوياً"
                  onClick={async () => {
                    setMergeBusy(true);
                    try {
                      const r = await fetch('/api/sa/areas/merge-suggestions', { headers: H() });
                      const j = await r.json();
                      if (j.success) setMergeSugs(j.data);
                      else alert('❌ ' + j.error);
                    } finally { setMergeBusy(false); }
                  }}
                  style={softBtn('#d97706')}
                >
                  {mergeBusy ? '...' : '🔍 اقتراحات الدمج'}
                </button>
                <button
                  disabled={saving}
                  onClick={async () => {
                    if (!confirm('سيتم مسح المناطق الموجودة وإعادة تحميلها من السيرفي الرئيسي. هل أنت متأكد؟')) return;
                    setSaving(true);
                    try {
                      const r = await fetch('/api/sa/areas/reset-from-survey', { method: 'POST', headers: H() });
                      const j = await r.json();
                      if (j.success) {
                        setAreas(j.data);
                        setDraftAreaIds(prev => prev.filter(id => j.data.some((a: any) => a.id === id)));
                        alert(`✅ تم التحديث — ${j.count} منطقة من السيرفي`);
                      } else {
                        alert('❌ ' + j.error);
                      }
                    } finally { setSaving(false); }
                  }}
                  style={softBtn('#7c3aed')}
                >
                  {saving ? '...' : '🔄 تحديث من السيرفي'}
                </button>
                <button
                  disabled={saving}
                  title="يُسند محافظة لكل منطقة بلا محافظة: أولاً من عمود المحافظة داخل بيانات المبيعات المحفوظة، ثم بمطابقة اسم المنطقة نفسه"
                  onClick={async () => {
                    setSaving(true);
                    try {
                      const r = await fetch('/api/sa/provinces/auto-match', {
                        method: 'POST', headers: H(), body: JSON.stringify({}),
                      });
                      const j = await r.json();
                      if (j.success) {
                        setAreas(j.data);
                        await loadProvinceCounts();
                        const s = j.stats || {};
                        alert(`✅ المطابقة التلقائية للمحافظات\n\n• من بيانات المبيعات: ${s.matchedFromSales ?? 0}\n• من اسم المنطقة: ${s.matchedFromName ?? 0}\n• بقيت بلا محافظة: ${s.unresolved ?? 0}\n\n(فُحصت ${s.scanned ?? 0} منطقة)`);
                      } else alert('❌ ' + j.error);
                    } finally { setSaving(false); }
                  }}
                  style={softBtn('#0d9488')}
                >
                  {saving ? '...' : '🗺️ مطابقة المحافظات تلقائياً'}
                </button>
                <button
                  disabled={saving}
                  title="ينشئ الكرخ والرصافة تحت بغداد ويوزّع مناطقها المعروفة عليهما. ما هو غير واضح يبقى «بلا قسم» لتحدده يدوياً."
                  onClick={async () => {
                    setSaving(true);
                    try {
                      const r = await fetch('/api/sa/sub-provinces/auto-match', {
                        method: 'POST', headers: H(), body: JSON.stringify({}),
                      });
                      const j = await r.json();
                      if (j.success) {
                        setAreas(j.data);
                        await loadProvinceCounts();
                        const s = j.stats || {};
                        alert(`✅ توزيع مناطق بغداد على الكرخ/الرصافة\n\n• تم توزيع: ${s.matched ?? 0}\n• بقيت بلا قسم: ${s.unresolved ?? 0}\n\n(فُحصت ${s.scanned ?? 0} منطقة)`);
                      } else alert('❌ ' + j.error);
                    } finally { setSaving(false); }
                  }}
                  style={softBtn('#4f46e5')}
                >
                  {saving ? '...' : '🏙️ توزيع كرخ/رصافة'}
                </button>
              </div>
              {conflictCount > 0 && (
                <div style={{ marginBottom: 10, border: '1px solid #fca5a5', background: '#fef2f2', borderRadius: 10, padding: '8px 12px', fontSize: 12, color: '#991b1b' }}>
                  ⚠️ <strong>{conflictCount}</strong> منطقة ورد اسمها في ملف بمحافظة تختلف عن المحفوظة. اختر المحافظة الصحيحة من القائمة بجانب المنطقة لحسم التعارض.
                </div>
              )}
              {mergeSugs !== null && (
                <div style={{ marginBottom: 12, border: '1px solid #fcd34d', background: '#fffbeb', borderRadius: 10, padding: 12 }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8 }}>
                    <strong style={{ fontSize: 13, color: '#92400e' }}>🔍 اقتراحات دمج المناطق المتشابهة ({mergeSugs.length})</strong>
                    <button onClick={() => setMergeSugs(null)} style={{ ...btnStyle('#64748b', true), fontSize: 11, padding: '3px 10px' }}>✕ إغلاق</button>
                  </div>
                  {mergeSugs.length === 0 ? (
                    <div style={{ fontSize: 13, color: '#78716c', padding: '6px 2px' }}>لا توجد مناطق متشابهة تحتاج مراجعة.</div>
                  ) : (
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 8, maxHeight: 260, overflowY: 'auto' }}>
                      {mergeSugs.map((s, i) => {
                        // Default: keep the row with more sales as canonical (survivor)
                        const keep = s.b.sales > s.a.sales ? s.b : s.a;
                        const drop = keep === s.a ? s.b : s.a;
                        const doMerge = async (toId: number, fromId: number) => {
                          if (!confirm(`دمج "${mergeSugs[i][fromId === s.a.id ? 'a' : 'b'].name}" داخل "${mergeSugs[i][toId === s.a.id ? 'a' : 'b'].name}"؟ ستُنقل كل المبيعات.`)) return;
                          setMergeBusy(true);
                          try {
                            const r = await fetch('/api/sa/areas/merge', { method: 'POST', headers: H(), body: JSON.stringify({ fromId, toId }) });
                            const j = await r.json();
                            if (j.success) {
                              setAreas(j.data);
                              setDraftAreaIds(prev => prev.filter(id => j.data.some((a: any) => a.id === id)));
                              setMergeSugs(prev => prev ? prev.filter((_, idx) => idx !== i) : prev);
                            } else { alert('❌ ' + j.error); }
                          } finally { setMergeBusy(false); }
                        };
                        return (
                          <div key={i} style={{ display: 'flex', alignItems: 'center', gap: 8, background: '#fff', border: '1px solid #fde68a', borderRadius: 8, padding: '6px 10px', fontSize: 13, flexWrap: 'wrap' }}>
                            <span style={{ flex: 1, minWidth: 140 }}>
                              <b>{s.a.name}</b> <span style={{ color: '#94a3b8', fontSize: 11 }}>({s.a.sales} مبيعة)</span>
                              <span style={{ color: '#d97706', margin: '0 6px' }}>↔</span>
                              <b>{s.b.name}</b> <span style={{ color: '#94a3b8', fontSize: 11 }}>({s.b.sales} مبيعة)</span>
                            </span>
                            <button disabled={mergeBusy} onClick={() => doMerge(keep.id, drop.id)} style={{ ...btnStyle('#0d9488', true), fontSize: 11, padding: '3px 10px' }}>
                              دمج في «{keep.name}»
                            </button>
                            <button disabled={mergeBusy} onClick={() => setMergeSugs(prev => prev ? prev.filter((_, idx) => idx !== i) : prev)} style={{ ...btnStyle('#94a3b8', true), fontSize: 11, padding: '3px 10px' }}>
                              تجاهل
                            </button>
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>
              )}
              <input
                ref={areaSearchRef}
                type="text"
                placeholder="🔍 بحث عن منطقة..."
                value={areaSearch}
                onChange={e => setAreaSearch(e.target.value)}
                style={{ width: '100%', boxSizing: 'border-box', padding: '9px 12px', marginBottom: 10, borderRadius: 10, border: '1px solid #e2e8f0', fontSize: 13.5, direction: 'rtl', outline: 'none' }}
              />
              {refsLoading ? (
                <div style={{ textAlign: 'center', padding: '24px', color: '#94a3b8', fontSize: 14 }}>⏳ جاري تحميل قائمة المناطق...</div>
              ) : (
              <>
              {!autoAllAreas && (
              <div style={{ display: 'flex', gap: 8, marginBottom: 10, alignItems: 'center' }}>
                <span style={{ fontSize: 12.5, color: ACCENT, fontWeight: 800 }}>المحدد: {effectiveAreaCount} من {displayAreas.length}</span>
                <span style={{ flex: 1 }} />
                <button
                  onClick={() => { if (displayAreas.length > 0) setDraftAreaIds(displayAreas.map(a => a.id)); }}
                  title="يؤشّر كل المناطق فردياً (ثابت). لتعيين ديناميكي أشّر المحافظة نفسها."
                  disabled={displayAreas.length === 0}
                  style={{ background: 'none', border: 'none', cursor: 'pointer', fontSize: 12.5, fontWeight: 700, color: ACCENT, opacity: displayAreas.length === 0 ? 0.4 : 1 }}
                >✓ تحديد الكل</button>
                <span style={{ color: '#cbd5e1' }}>|</span>
                <button
                  onClick={() => {
                    if ((draftAreaIds.length > 0 || draftProvinceIds.length > 0 || draftSubProvinceIds.length > 0)
                        && !confirm('سيتم إلغاء تحديد جميع المناطق والمحافظات والأقسام. هل أنت متأكد؟')) return;
                    setDraftAreaIds([]);
                    setDraftProvinceIds([]);
                    setDraftSubProvinceIds([]);
                  }}
                  style={{ background: 'none', border: 'none', cursor: 'pointer', fontSize: 12.5, fontWeight: 700, color: '#64748b' }}
                >✕ إلغاء الكل</button>
              </div>
              )}
              {/* ➕ إضافة منطقة جديدة يدوياً */}
              <div style={{ display: 'flex', gap: 8, marginBottom: 10 }}>
                <input
                  type="text"
                  placeholder="➕ اسم منطقة جديدة..."
                  value={newAreaName}
                  onChange={e => setNewAreaName(e.target.value)}
                  onKeyDown={e => { if (e.key === 'Enter') createArea(); }}
                  disabled={areaCrudBusy}
                  style={{ flex: 1, padding: '9px 12px', borderRadius: 10, border: '1px dashed #cbd5e1', fontSize: 13.5, direction: 'rtl', outline: 'none' }}
                />
                <button
                  onClick={createArea}
                  disabled={areaCrudBusy || !newAreaName.trim()}
                  style={{ ...softBtn('#16a34a'), fontSize: 13, opacity: (areaCrudBusy || !newAreaName.trim()) ? 0.5 : 1 }}
                >{areaCrudBusy ? '...' : '➕ إضافة'}</button>
              </div>
              {/* شريط ملخّص + طيّ/فتح الكل — يعوّض غياب سياق واضح مع ~19 مجموعة محتملة */}
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 8, fontSize: 12, color: '#64748b' }}>
                <span>{areaGroups.length} مجموعة (محافظة أو «غير محدد»)</span>
                <div style={{ display: 'flex', gap: 6 }}>
                  <button
                    onClick={() => setCollapsedProvinces(new Set())}
                    style={{ background: 'none', border: 'none', color: '#2563eb', cursor: 'pointer', fontSize: 12, padding: '2px 4px' }}
                  >▼ فتح الكل</button>
                  <button
                    onClick={() => setCollapsedProvinces(new Set(areaGroups.map(g => g.key)))}
                    style={{ background: 'none', border: 'none', color: '#2563eb', cursor: 'pointer', fontSize: 12, padding: '2px 4px' }}
                  >◀ طيّ الكل</button>
                </div>
              </div>
              <AreaCoverageBar cov={areaCov} areas={displayAreas} picked={pickedAreaIds} initial={savedAreaIds} uncovered={uncoveredAreas.size} />
              <div style={{ display: 'flex', flexDirection: 'column', gap: 8, maxHeight: 460, overflowY: 'auto', paddingInlineEnd: 2 }}>
                {areaGroups.length === 0 && (
                  <div style={{ textAlign: 'center', padding: 20, color: '#94a3b8', fontSize: 13 }}>لا توجد مناطق مطابقة</div>
                )}
                {areaGroups.map(group => {
                  const pid = group.province?.id ?? null;
                  // راية «كل المناطق تلقائياً» تجعل كل مجموعة مشمولة بالكامل —
                  // للعرض فقط (لا تأشير محفوظ)؛ فتتعطّل أزرار التحديد وتتسلسل
                  // الشمولية إلى الأقسام والمناطق عبر subImplied/implied أدناه.
                  const provinceChecked = autoAllAreas || (pid != null && draftProvinceIds.includes(pid));
                  const groupAreaIds = group.areas.map(a => a.id);
                  const directChecked = groupAreaIds.filter(id => draftEffective.has(id)).length;
                  const allChecked  = groupAreaIds.length > 0 && directChecked === groupAreaIds.length;
                  const someChecked = directChecked > 0 && !allChecked;
                  // أثناء البحث: افتح كل مجموعة فيها نتائج، بصرف النظر عن حالة الطيّ المحفوظة
                  const isCollapsed = areaSearch.trim() ? false : collapsedProvinces.has(group.key);
                  const toggleCollapse = () => setCollapsedProvinces(prev => {
                    const next = new Set(prev);
                    if (next.has(group.key)) next.delete(group.key); else next.add(group.key);
                    return next;
                  });

                  return (
                    <div key={group.key} style={{ border: `1px solid ${provinceChecked ? '#86efac' : directChecked ? '#c7d2fe' : '#e2e8f0'}`, borderRadius: 12, background: '#fff', flexShrink: 0 }}>
                      <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '6px 8px', padding: '8px 12px', background: provinceChecked ? '#dcfce7' : directChecked ? '#eef2ff' : '#f8fafc', borderBottom: isCollapsed ? 'none' : '1px solid #e2e8f0', borderRadius: isCollapsed ? 11 : '11px 11px 0 0' }}>
                        <button
                          onClick={toggleCollapse}
                          title={isCollapsed ? 'عرض المناطق' : 'إخفاء المناطق'}
                          style={{ background: 'none', border: 'none', cursor: 'pointer', fontSize: 13, color: '#475569', padding: 0, width: 18, flexShrink: 0 }}
                        >{isCollapsed ? '◀' : '▼'}</button>

                        {pid != null ? (
                          <label style={{ display: 'flex', alignItems: 'center', gap: 8, cursor: 'pointer', fontWeight: 700, fontSize: 14, color: '#0f172a' }}>
                            <input
                              type="checkbox"
                              checked={provinceChecked}
                              disabled={autoAllAreas}
                              title={autoAllAreas ? 'مشمولة تلقائياً — «كل المناطق والمحافظات» مفعّل لهذا الحساب' : undefined}
                              onChange={e => setDraftProvinceIds(
                                e.target.checked
                                  ? [...draftProvinceIds, pid]
                                  : draftProvinceIds.filter(x => x !== pid),
                              )}
                            />
                            🗺️ {group.province!.name}
                            <span style={{ fontWeight: 500, fontSize: 12, color: '#64748b' }}>({group.areas.length})</span>
                          </label>
                        ) : (
                          <span style={{ fontWeight: 700, fontSize: 14, color: '#92400e' }}>
                            ⚠️ غير محدد <span style={{ fontWeight: 500, fontSize: 12, color: '#a16207' }}>({group.areas.length})</span>
                          </span>
                        )}

                        {provinceChecked && (
                          <span title={autoAllAreas ? '«كل المناطق والمحافظات تلقائياً» مفعّل لهذا الحساب' : 'تعيين ديناميكي: أي منطقة تُضاف لهذه المحافظة لاحقاً تدخل نطاق المستخدم تلقائياً'} style={{ fontSize: 10, fontWeight: 700, color: '#166534', background: '#bbf7d0', border: '1px solid #86efac', borderRadius: 6, padding: '1px 6px' }}>{autoAllAreas ? '🌍 تلقائي' : 'المحافظة كاملة'}</span>
                        )}

                        {/* يدفع باقي عناصر الرأس (الأزرار) لطرف السطر؛ ويلتف تلقائياً تحته
                            بفضل flexWrap إن ضاقت المساحة، بدل أن تُقصّ خارج الرؤية */}
                        <div style={{ flex: 1 }} />
                        {!provinceChecked && groupAreaIds.length > 0 && (
                          <button
                            onClick={() => toggleDraft(groupAreaIds, !allChecked)}
                            title={allChecked ? 'إلغاء تحديد مناطق هذه المجموعة' : 'تحديد مناطق هذه المجموعة فقط (ثابت، غير ديناميكي)'}
                            style={{ ...softBtn(someChecked ? '#d97706' : ACCENT), fontSize: 11, padding: '3px 10px', flexShrink: 0 }}
                          >{allChecked ? '✗ إلغاء الكل' : someChecked ? `◐ ${directChecked}/${groupAreaIds.length}` : '✓ تحديد الكل'}</button>
                        )}

                        {/* نقل المناطق المُحدَّدة (المؤشَّرة لهذا المستخدم) في مجموعة «غير
                            محدد» دفعة واحدة إلى محافظة — أسرع من تعديل كل منطقة على حدة.
                            في سطر مستقل (basis:100%) كي لا يزدحم مع بقية أزرار الرأس. */}
                        {pid === null && directChecked > 0 && (
                          <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexBasis: '100%' }}>
                            <select
                              value={bulkTargetProvince}
                              onChange={e => setBulkTargetProvince(e.target.value === '' ? '' : Number(e.target.value))}
                              disabled={areaCrudBusy}
                              style={{ fontSize: 11, padding: '3px 6px', borderRadius: 6, border: '1px solid #cbd5e1', direction: 'rtl', maxWidth: 160 }}
                            >
                              <option value="">نقل المحدد ({directChecked}) إلى...</option>
                              {provinces.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
                            </select>
                            <button
                              disabled={areaCrudBusy || bulkTargetProvince === ''}
                              onClick={() => {
                                if (bulkTargetProvince === '') return;
                                const checkedIds = groupAreaIds.filter(id => draftAreaIds.includes(id));
                                assignAreaProvince(checkedIds, Number(bulkTargetProvince));
                                setBulkTargetProvince('');
                              }}
                              title="ينقل فقط المناطق المؤشَّرة (المُعيَّنة لهذا المستخدم) ضمن هذه المجموعة إلى المحافظة المختارة"
                              style={{ ...btnStyle('#0d9488', true), fontSize: 11, padding: '3px 10px' }}
                            >📍 نقل</button>
                          </div>
                        )}
                      </div>

                      {!isCollapsed && (
                        <div style={{ display: 'flex', flexDirection: 'column', gap: 4, padding: 8 }}>
                          {group.areas.length === 0 && (
                            <div style={{ fontSize: 12, color: '#94a3b8', padding: '4px 8px' }}>لا توجد مناطق في هذه المحافظة بعد — ستدخل تلقائياً عند رفع ملف يحتوي عليها.</div>
                          )}
                          {group.subs.map(sg => {
                            const subId = sg.sub?.id ?? null;
                            const subChecked = subId != null && draftSubProvinceIds.includes(subId);
                            const subAreaIds = sg.areas.map(a => a.id);
                            const subDirect = subAreaIds.filter(id => draftEffective.has(id)).length;
                            const subAll = subAreaIds.length > 0 && subDirect === subAreaIds.length;
                            const subSome = subDirect > 0 && !subAll;
                            const subKeyFull = group.key + ':' + sg.subKey;
                            const subCollapsed = areaSearch.trim() ? false : collapsedProvinces.has(subKeyFull);
                            const toggleSub = () => setCollapsedProvinces(prev => {
                              const next = new Set(prev);
                              if (next.has(subKeyFull)) next.delete(subKeyFull); else next.add(subKeyFull);
                              return next;
                            });
                            // محافظة كاملة معيّنة ⇒ القسم مشمول ضمناً، فلا معنى لتأشيره منفرداً
                            const subImplied = provinceChecked;

                            return (
                              <div key={sg.subKey} style={{ border: `1px solid ${subChecked ? '#86efac' : '#eef2f7'}`, borderRadius: 10, background: '#fff' }}>
                                <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '4px 8px', padding: '6px 10px', background: subChecked ? '#dcfce7' : '#f8fafc', borderBottom: subCollapsed ? 'none' : '1px solid #e8edf3', borderRadius: subCollapsed ? 9 : '9px 9px 0 0' }}>
                                  <button
                                    onClick={toggleSub}
                                    title={subCollapsed ? 'عرض المناطق' : 'إخفاء المناطق'}
                                    style={{ background: 'none', border: 'none', cursor: 'pointer', fontSize: 12, color: '#64748b', padding: 0, width: 16, flexShrink: 0 }}
                                  >{subCollapsed ? '◀' : '▼'}</button>

                                  {sg.sub ? (
                                    <label style={{ display: 'flex', alignItems: 'center', gap: 8, cursor: subImplied ? 'default' : 'pointer', fontWeight: 800, fontSize: 12.5, color: '#0369a1', opacity: subImplied ? 0.7 : 1 }}>
                                      <input
                                        type="checkbox"
                                        checked={subChecked || subImplied}
                                        disabled={subImplied}
                                        title={subImplied ? (autoAllAreas ? 'مشمول تلقائياً — «كل المناطق والمحافظات» مفعّل' : 'مشمول تلقائياً لأن المحافظة كاملة معيّنة') : 'تعيين ديناميكي: أي منطقة تُضاف لهذا القسم لاحقاً تدخل نطاق المستخدم تلقائياً'}
                                        onChange={e => setDraftSubProvinceIds(
                                          e.target.checked
                                            ? [...draftSubProvinceIds, sg.sub!.id]
                                            : draftSubProvinceIds.filter(x => x !== sg.sub!.id),
                                        )}
                                      />
                                      🏙️ {sg.sub.name}
                                      <span style={{ fontWeight: 500, fontSize: 11, color: '#64748b' }}>({sg.areas.length})</span>
                                      {subChecked && !subImplied && (
                                        <span style={{ fontSize: 10, fontWeight: 700, color: '#166534', background: '#bbf7d0', border: '1px solid #86efac', borderRadius: 6, padding: '1px 6px' }}>القسم كامل</span>
                                      )}
                                    </label>
                                  ) : (
                                    <span style={{ fontWeight: 600, fontSize: 13, color: '#64748b' }}>
                                      ▪️ بلا قسم <span style={{ fontWeight: 500, fontSize: 11 }}>({sg.areas.length})</span>
                                    </span>
                                  )}

                                  <div style={{ flex: 1 }} />
                                  {!provinceChecked && !subChecked && subAreaIds.length > 0 && (
                                    <button
                                      onClick={() => toggleDraft(subAreaIds, !subAll)}
                                      title={subAll ? 'إلغاء تحديد مناطق هذا القسم' : 'تحديد مناطق هذا القسم فقط (ثابت، غير ديناميكي)'}
                                      style={{ ...softBtn(subSome ? '#d97706' : '#0369a1'), fontSize: 10.5, padding: '2px 8px', flexShrink: 0 }}
                                    >{subAll ? '✗ إلغاء' : subSome ? `◐ ${subDirect}/${subAreaIds.length}` : '✓ تحديد'}</button>
                                  )}

                                  {/* نقل مناطق مؤشَّرة بين الكرخ/الرصافة — يظهر داخل «بلا قسم»
                                      وأي قسم آخر، بشرط وجود أقسام في هذه المحافظة أصلاً. */}
                                  {subDirect > 0 && group.province && subProvinces.some(s => s.provinceId === group.province!.id) && (
                                    <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexBasis: '100%', paddingTop: 4 }}>
                                      <select
                                        value={bulkTargetSub}
                                        onChange={e => setBulkTargetSub(e.target.value === '' ? '' : Number(e.target.value))}
                                        disabled={areaCrudBusy}
                                        style={{ fontSize: 11, padding: '3px 6px', borderRadius: 6, border: '1px solid #cbd5e1', direction: 'rtl', maxWidth: 170 }}
                                      >
                                        <option value="">نقل المحدد ({subDirect}) إلى قسم...</option>
                                        {subProvinces.filter(s => s.provinceId === group.province!.id).map(s => (
                                          <option key={s.id} value={s.id}>{s.name}</option>
                                        ))}
                                      </select>
                                      <button
                                        disabled={areaCrudBusy || bulkTargetSub === ''}
                                        onClick={() => {
                                          if (bulkTargetSub === '') return;
                                          assignAreaSubProvince(subAreaIds.filter(id => draftAreaIds.includes(id)), Number(bulkTargetSub));
                                          setBulkTargetSub('');
                                        }}
                                        title="ينقل المناطق المؤشَّرة ضمن هذا القسم إلى القسم المختار"
                                        style={{ ...btnStyle('#0d9488', true), fontSize: 11, padding: '3px 10px' }}
                                      >🏙️ نقل</button>
                                    </div>
                                  )}
                                </div>

                                {!subCollapsed && (
                                  <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(230px, 1fr))', gap: 4, padding: 8 }}>
                                    {sg.areas.length === 0 && (
                                      <div style={{ fontSize: 11, color: '#94a3b8', padding: '3px 6px' }}>لا توجد مناطق في هذا القسم بعد.</div>
                                    )}
                                    {areaFold.rows(sg.areas, !!areaSearch.trim()).map(row => {
                            const a = row.area;
                            const implied = autoAllAreas || impliedAreaIds.has(a.id);
                            const checked = implied || draftEffective.has(a.id);
                            const kids = tree.kidIds(a.id);
                            const kidsOn = kids.filter(id => draftEffective.has(id) || impliedAreaIds.has(id)).length;
                            const parentName = tree.parentName(a);
                            const pickerOpen = openProvincePicker === a.id;
                            return (
                              <div key={a.id} className="sa-area-chip" style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '2px 4px', padding: '4px 6px 4px 4px', background: implied ? '#f0fdf4' : checked ? '#eef2ff' : parentName ? SUB_AREA_BG : 'transparent', border: `1px solid ${implied ? '#bbf7d0' : checked ? '#c7d2fe' : 'transparent'}`, borderRadius: 8, fontSize: 13.5, ...uncoveredStyle(foldedMark(row, uncoveredAreas)) }}>
                                {editingAreaId === a.id ? (
                                  <>
                                    <input
                                      type="text"
                                      value={editingAreaName}
                                      onChange={e => setEditingAreaName(e.target.value)}
                                      onKeyDown={e => { if (e.key === 'Enter') renameArea(a.id); if (e.key === 'Escape') setEditingAreaId(null); }}
                                      autoFocus
                                      disabled={areaCrudBusy}
                                      style={{ flex: 1, minWidth: 120, padding: '5px 10px', borderRadius: 6, border: '1px solid #93c5fd', fontSize: 14, direction: 'rtl' }}
                                    />
                                    <button onClick={() => renameArea(a.id)} disabled={areaCrudBusy || !editingAreaName.trim()} title="حفظ الاسم" style={{ ...btnStyle('#16a34a', true), fontSize: 12, padding: '4px 10px' }}>💾</button>
                                    <button onClick={() => { setEditingAreaId(null); setEditingAreaName(''); }} disabled={areaCrudBusy} title="إلغاء" style={{ ...btnStyle('#94a3b8', true), fontSize: 12, padding: '4px 10px' }}>✕</button>
                                  </>
                                ) : (
                                  <>
                                    <label style={{ flex: 1, minWidth: 0, display: 'flex', alignItems: 'center', gap: 7, padding: '2px 4px', cursor: implied ? 'default' : 'pointer', opacity: implied ? 0.8 : 1, color: '#1e293b', fontWeight: checked ? 600 : 500 }}>
                                      <input
                                        type="checkbox"
                                        checked={checked}
                                        disabled={implied}
                                        title={implied ? (autoAllAreas ? 'مشمولة تلقائياً — «كل المناطق والمحافظات» مفعّل' : 'مشمولة تلقائياً عبر تعيين المحافظة') : undefined}
                                        onChange={e => {
                                          const on = e.target.checked;
                                          toggleDraft([a.id], on);
                                          // اختيار نتيجة بحث: تُمسح خانة البحث وتُركَّز للبحث عن المنطقة التالية.
                                          if (on && areaSearch.trim()) { setAreaSearch(''); areaSearchRef.current?.focus(); }
                                        }}
                                        style={{ width: 15, height: 15, accentColor: implied ? '#16a34a' : ACCENT, flexShrink: 0 }}
                                      />
                                      <span style={{ minWidth: 0 }}>{a.name}
                                        {kids.length > 0 && <small title={checked ? 'كل المناطق الفرعية مشمولة، وما يُضاف لاحقاً' : 'أشّرها لتشمل كل مناطقها الفرعية، أو أشّر بعض الفرعيات فقط'} style={{ marginInlineStart: 6, fontSize: 11, color: '#15803d', fontWeight: 600, whiteSpace: 'nowrap' }}>{checked ? `كاملة (${kids.length})` : `${kidsOn}/${kids.length} فرعية`}</small>}
                                        {parentName && <small style={{ display: 'block', fontSize: 11, color: '#64748b', fontWeight: 500 }}>↳ {parentName}</small>}
                                        <AlsoHeld cov={areaCov} id={a.id} on={checked} />
                                      </span>
                                      {implied && <span title={autoAllAreas ? 'تلقائي' : 'عبر المحافظة/القسم'} style={{ fontSize: 10 }}>{autoAllAreas ? '🌍' : '🗺️'}</span>}
                                      {a.provinceConflict && (
                                        <span title={`ورد اسم هذه المنطقة في ملف بمحافظة «${a.provinceConflict}» تختلف عن المحفوظة — راجعها واحسم التعارض`} style={{ fontSize: 10, fontWeight: 700, color: '#b91c1c', background: '#fee2e2', border: '1px solid #fca5a5', borderRadius: 6, padding: '1px 6px' }}>⚠️ {a.provinceConflict}</span>
                                      )}
                                      {(a as any)._extra && <span title="منطقة معيّنة للمستخدم لكنها غير موجودة في السيرفي الحالي" style={{ fontSize: 10, fontWeight: 700, color: '#b45309', background: '#fef3c7', border: '1px solid #fcd34d', borderRadius: 6, padding: '1px 6px' }}>خارج السيرفي</span>}
                                    </label>
                                    <FoldArrow row={row} onToggle={areaFold.toggle} />
                                    {pickerOpen ? (
                                      <>
                                        <select
                                          autoFocus
                                          defaultValue={a.provinceId ?? ''}
                                          onChange={e => {
                                            assignAreaProvince([a.id], e.target.value === '' ? null : Number(e.target.value));
                                            setOpenProvincePicker(null);
                                          }}
                                          onBlur={() => setOpenProvincePicker(null)}
                                          disabled={areaCrudBusy}
                                          style={{ fontSize: 11, padding: '3px 6px', borderRadius: 6, border: '1px solid #93c5fd', direction: 'rtl', maxWidth: 140 }}
                                        >
                                          <option value="">— بلا محافظة</option>
                                          {provinces.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
                                        </select>
                                        <button onClick={() => setOpenProvincePicker(null)} disabled={areaCrudBusy} title="إلغاء" style={{ ...btnStyle('#94a3b8', true), fontSize: 12, padding: '4px 8px' }}>✕</button>
                                      </>
                                    ) : (
                                      <button
                                        onClick={() => setOpenProvincePicker(a.id)}
                                        disabled={areaCrudBusy}
                                        title={`المحافظة الحالية: ${a.provinceId != null ? (provinces.find(p => p.id === a.provinceId)?.name ?? '—') : 'بلا محافظة'} — اضغط للتغيير`}
                                        style={iconBtn('#64748b')}
                                      >🗺️</button>
                                    )}
                                    <button onClick={() => { setEditingAreaId(a.id); setEditingAreaName(a.name); }} disabled={areaCrudBusy} title="تعديل الاسم" style={iconBtn('#2563eb')}>✏️</button>
                                    <button onClick={() => openDeleteArea(a.id, a.name)} disabled={areaCrudBusy} title="حذف المنطقة" style={iconBtn('#dc2626')}>🗑️</button>
                                  </>
                                )}
                              </div>
                            );
                                    })}
                                  </div>
                                )}
                              </div>
                            );
                          })}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
              </>
              )}
              <div style={{ marginTop: 16, paddingTop: 14, borderTop: '1px solid #e2e8f0', display: 'flex', justifyContent: 'flex-end' }}>
                {autoAllAreas ? (
                  <div style={{ fontSize: 12, color: '#166534', background: '#f0fdf4', border: '1px solid #bbf7d0', borderRadius: 8, padding: '8px 12px' }}>
                    🌍 النطاق مُدار تلقائياً — لا حاجة للحفظ. أطفئ المفتاح أعلاه للعودة إلى التحديد اليدوي.
                  </div>
                ) : (
                <button
                  onClick={() => {
                    if (draftAreaIds.length === 0 && draftProvinceIds.length === 0 && draftSubProvinceIds.length === 0
                        && (detail.areaAssignments.length > 0 || (detail.provinceAssignments ?? []).length > 0
                            || (detail.subProvinceAssignments ?? []).length > 0)) {
                      if (!confirm(`سيتم حذف جميع المناطق والمحافظات المُعيَّنة لهذا المستخدم. هل أنت متأكد؟`)) return;
                    }
                    saveAreasAndProvinces();
                  }}
                  disabled={saving || refsLoading}
                  style={{ border: 'none', borderRadius: 10, padding: '9px 22px', fontSize: 13.5, fontWeight: 700, cursor: 'pointer', background: ACCENT, color: '#fff', opacity: saving || refsLoading ? 0.6 : 1, boxShadow: '0 4px 12px rgba(79,70,229,.25)' }}
                >{saving ? '⏳ جاري الحفظ...' : '💾 حفظ التغييرات'}</button>
                )}
              </div>
              {/* 🗑️ نافذة حذف منطقة — تنبيه بالبيانات + نقل أو تصفير */}
              {deleteAreaInfo && (() => {
                const labels: Record<string, string> = {
                  sales: 'مبيعات', plans: 'خطط شهرية', doctors: 'أطباء', pharmacies: 'صيدليات',
                  pharmacyVisits: 'زيارات صيدليات', sciReps: 'مناديب علميون', reps: 'مناديب',
                  assignments: 'مستخدمون معيّنون', surveyDoctors: 'سجلات سيرفي',
                };
                const rows = Object.entries(deleteAreaInfo.usage).filter(([, v]) => v > 0);
                const isEmpty = deleteAreaInfo.total === 0;
                return (
                  <div onClick={() => !areaCrudBusy && setDeleteAreaInfo(null)} style={{ position: 'fixed', inset: 0, background: 'rgba(15,23,42,0.55)', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 1000 }}>
                    <div onClick={e => e.stopPropagation()} style={{ background: '#fff', borderRadius: 14, padding: 22, width: 'min(460px, 92vw)', maxHeight: '85vh', overflowY: 'auto', direction: 'rtl', boxShadow: '0 20px 50px rgba(0,0,0,0.3)' }}>
                      <h3 style={{ margin: '0 0 12px', fontSize: 17, color: '#0f172a' }}>🗑️ حذف منطقة «{deleteAreaInfo.name}»</h3>
                      {isEmpty ? (
                        <p style={{ fontSize: 14, color: '#475569', margin: '0 0 16px' }}>لا توجد أي بيانات مرتبطة بهذه المنطقة. يمكن حذفها مباشرة.</p>
                      ) : (
                        <>
                          <div style={{ background: '#fffbeb', border: '1px solid #fcd34d', borderRadius: 10, padding: 12, marginBottom: 14 }}>
                            <strong style={{ fontSize: 13, color: '#92400e' }}>⚠️ هذه المنطقة مرتبطة ببيانات:</strong>
                            <ul style={{ margin: '8px 0 0', paddingInlineStart: 20, fontSize: 13, color: '#78350f' }}>
                              {rows.map(([k, v]) => <li key={k}>{labels[k] || k}: <b>{v}</b></li>)}
                            </ul>
                          </div>
                          {deleteAreaInfo.blocking && (
                            <p style={{ fontSize: 12.5, color: '#b91c1c', margin: '0 0 12px' }}>
                              ⛔ لوجود مبيعات مرتبطة لا يمكن «تصفير» المنطقة — يجب <b>نقل</b> بياناتها إلى منطقة أخرى قبل الحذف.
                            </p>
                          )}
                          {/* خيار النقل */}
                          <div style={{ marginBottom: 14 }}>
                            <div style={{ fontSize: 13, fontWeight: 600, color: '#1e293b', marginBottom: 6 }}>① نقل البيانات إلى منطقة أخرى ثم الحذف:</div>
                            <div style={{ display: 'flex', gap: 8 }}>
                              <select
                                value={deleteTransferTo}
                                onChange={e => setDeleteTransferTo(e.target.value ? Number(e.target.value) : '')}
                                disabled={areaCrudBusy}
                                style={{ flex: 1, padding: '8px 10px', borderRadius: 8, border: '1px solid #cbd5e1', fontSize: 14, direction: 'rtl' }}
                              >
                                <option value="">— اختر منطقة الوجهة —</option>
                                {areas.filter(a => a.id !== deleteAreaInfo.id).map(a => (
                                  <option key={a.id} value={a.id}>{a.name}</option>
                                ))}
                              </select>
                              <button onClick={() => confirmDeleteArea('transfer')} disabled={areaCrudBusy || !deleteTransferTo} style={{ ...btnStyle('#0d9488', true), fontSize: 13, padding: '4px 14px', opacity: (areaCrudBusy || !deleteTransferTo) ? 0.5 : 1 }}>نقل وحذف</button>
                            </div>
                          </div>
                        </>
                      )}
                      {/* خيار التصفير / الحذف المباشر */}
                      {!deleteAreaInfo.blocking && (
                        <div style={{ marginBottom: 14 }}>
                          {!isEmpty && <div style={{ fontSize: 13, fontWeight: 600, color: '#1e293b', marginBottom: 6 }}>② تصفير (فصل) البيانات ثم الحذف:</div>}
                          <button onClick={() => confirmDeleteArea('detach')} disabled={areaCrudBusy} style={{ ...btnStyle('#dc2626', true), fontSize: 13, padding: '6px 16px', width: '100%' }}>
                            {areaCrudBusy ? '...' : (isEmpty ? '🗑️ حذف المنطقة' : '🗑️ تصفير البيانات وحذف المنطقة')}
                          </button>
                        </div>
                      )}
                      <div style={{ display: 'flex', justifyContent: 'flex-start' }}>
                        <button onClick={() => setDeleteAreaInfo(null)} disabled={areaCrudBusy} style={{ ...btnStyle('#64748b', true), fontSize: 13, padding: '5px 16px' }}>إلغاء</button>
                      </div>
                    </div>
                  </div>
                );
              })()}
            </div>
          )}
          {tab === 'managers' && (() => {
            const q = assignSearch.trim().toLowerCase();
            // المندوب لا يصلح مديراً؛ والمحفوظ منهم يبقى ظاهراً كي يمكن إلغاؤه.
            const savedMgrIds = new Set(detail.managersOfUser.map(a => a.managerId));
            const candidates = users.filter(u => u.id !== detail.id && (!['scientific_rep', 'commercial_rep'].includes(u.role) || savedMgrIds.has(u.id)));
            const shown = candidates.filter(u => !q || (u.displayName || u.username).toLowerCase().includes(q));
            // تجميع حسب الدور بترتيب ROLES — المدراء الأعلى أولاً
            const roleOrder = (r: string) => { const i = ROLES.findIndex(x => x.value === r); return i < 0 ? 999 : i; };
            const groups = Object.entries(shown.reduce<Record<string, UserRow[]>>((acc, u) => { (acc[formRoleOf(u)] ||= []).push(u); return acc; }, {}))
              .sort(([a], [b]) => roleOrder(a) - roleOrder(b));
            return (
            <div>
              <SectionHead icon="👔" title="المدراء" hint={`اختر المستخدمين الذين يُعتبرون مدراء لـ ${detail.displayName || detail.username}.`} />
              <PickerBar
                selected={draftMgrIds.length}
                total={candidates.length}
                onAll={() => setDraftMgrIds(candidates.map(u => u.id))}
                onNone={() => setDraftMgrIds([])}
                search={assignSearch}
                onSearch={setAssignSearch}
                placeholder="بحث عن مستخدم..."
              />
              <ScrollList>
                {groups.length === 0 && <Empty>لا يوجد مستخدمون مطابقون</Empty>}
                {groups.map(([role, list]) => {
                  const ids = list.map(u => u.id);
                  return (
                    <GroupCard
                      key={role}
                      icon="👤"
                      title={ROLES.find(r => r.value === role)?.label || role}
                      sel={ids.filter(id => draftMgrIds.includes(id)).length}
                      total={ids.length}
                      onToggleAll={on => setDraftMgrIds(prev => setMany(prev, ids, on))}
                      forceOpen={!!q}
                      defaultOpen={ids.some(id => draftMgrIds.includes(id)) || groups.length <= 3}
                    >
                      <ChipGrid min={190}>
                        {list.map(u => (
                          <Chip key={u.id} checked={draftMgrIds.includes(u.id)} label={u.displayName || u.username}
                            sub={primaryCompanyNameOf(u) || undefined}
                            onChange={on => setDraftMgrIds(prev => on ? (prev.includes(u.id) ? prev : [...prev, u.id]) : prev.filter(x => x !== u.id))} />
                        ))}
                      </ChipGrid>
                    </GroupCard>
                  );
                })}
              </ScrollList>
              <SaveBar onSave={() => saveAssignment('managers', draftMgrIds)} saving={saving} />
            </div>
            );
          })()}
          {tab === 'employees' && (() => {
            const q = assignSearch.trim().toLowerCase();
            const shown = employeeCandidates.filter(u => !q || (u.displayName || u.username).toLowerCase().includes(q));
            // employeeCandidates مرتّبة مسبقاً (إدارة المكتب ← الشركة ← المدراء قبل المندوبين)،
            // فالتجميع بالترتيب نفسه يحفظها.
            const groupKey = (u: UserRow) => OFFICE_SCOPED_ROLES.has(u.role) ? '🏢 إدارة المكتب' : (primaryCompanyNameOf(u) || 'بلا شركة');
            const groups: [string, UserRow[]][] = [];
            for (const u of shown) {
              const k = groupKey(u);
              const g = groups.find(x => x[0] === k);
              if (g) g[1].push(u); else groups.push([k, [u]]);
            }
            return (
            <div>
              <SectionHead
                icon="👥"
                title="الموظفون التابعون"
                hint={`تعيين عكسي: اختر كل المستخدمين الذين ${detail.displayName || detail.username} مديرهم — بدل الدخول لحساب كل واحد منهم لإضافته من تبويب «المدراء».`}
              />
              {!OFFICE_SCOPED_ROLES.has(detail.role) && (detail.subordinatesOfUser ?? []).length > 0 && (
                <Note tone="warn" style={{ display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
                  <span style={{ flex: 1, minWidth: 240 }}>
                    🔄 مزامنة شركات وايتمات {detail.displayName || detail.username} ({draftCompanyIds.length} شركة، {draftItemIds.length} ايتم) مع <b>كل</b> من تحته بالتسلسل الإداري — مباشرين وغير مباشرين (تشمل قادة الفرق ومدراء المنتج والمندوبين). تستبدل قوائمهم الحالية، إلا المندوب المشترك مع مدير آخر: يُضاف له فقط وتبقى شركاته وايتماته الأخرى.
                  </span>
                  <button onClick={syncManagerScope} disabled={syncingScope} style={btnStyle('#c2410c', true)}>
                    {syncingScope ? '⏳ جارٍ المزامنة...' : '🔄 مزامنة مع كل التابعين'}
                  </button>
                </Note>
              )}
              <PickerBar
                selected={draftSubIds.length}
                total={employeeCandidates.length}
                onAll={() => setDraftSubIds(employeeCandidates.map(u => u.id))}
                onNone={() => setDraftSubIds([])}
                search={assignSearch}
                onSearch={setAssignSearch}
                placeholder="بحث عن مستخدم..."
              />
              <ScrollList maxHeight={480}>
                {employeeCandidates.length === 0 && <Empty>لا يوجد مستخدمون آخرون</Empty>}
                {employeeCandidates.length > 0 && groups.length === 0 && <Empty>لا يوجد مستخدمون مطابقون</Empty>}
                {groups.map(([key, list]) => {
                  const ids = list.map(u => u.id);
                  return (
                    <GroupCard
                      key={key}
                      icon={key.startsWith('🏢') ? undefined : '🏭'}
                      title={key}
                      sel={ids.filter(id => draftSubIds.includes(id)).length}
                      total={ids.length}
                      onToggleAll={on => setDraftSubIds(prev => setMany(prev, ids, on))}
                      forceOpen={!!q}
                      defaultOpen={ids.some(id => draftSubIds.includes(id)) || groups.length <= 3}
                    >
                      <ChipGrid min={190}>
                        {list.map(u => (
                          <Chip key={u.id} checked={draftSubIds.includes(u.id)} label={u.displayName || u.username}
                            sub={roleLabelOf(u)}
                            onChange={on => setDraftSubIds(prev => on ? (prev.includes(u.id) ? prev : [...prev, u.id]) : prev.filter(x => x !== u.id))} />
                        ))}
                      </ChipGrid>
                    </GroupCard>
                  );
                })}
              </ScrollList>
              <SaveBar onSave={() => saveAssignment('subordinates', draftSubIds)} saving={saving} />
            </div>
            );
          })()}
          {tab === 'features' && (() => {
            // ── helpers ──────────────────────────────────────────────────────
            const getNodeStatus = (node: FeatureNode): 'always' | 'on' | 'partial' | 'off' => {
              const allKeys: string[] = [];
              if (node.key) allKeys.push(node.key);
              for (const c of node.children ?? []) { if (c.key) allKeys.push(c.key); }
              if (allKeys.length === 0) return 'always';
              const disabled = allKeys.filter(k => draftDisabledFeats.includes(k)).length;
              if (disabled === 0) return 'on';
              if (disabled === allKeys.length) return 'off';
              return 'partial';
            };

            // كل مفاتيح ميزة (الأم + الفرعية المرئية لدور هذا المستخدم) — تُستخدم لزر
            // «التشغيل/الإيقاف الكلي» حتى يعطّل/يفعّل الميزة وكل ميزاتها الفرعية دفعة
            // واحدة بدل ترك حالة "جزئي" غامضة (نقطة برتقالية) بعد تعطيل الأم فقط.
            const pageGateKeys = (node: FeatureNode): string[] => {
              const pageId = node.key ? FEATURE_PAGE_MAP[node.key] : undefined;
              return pageId ? Object.keys(FEATURE_PAGE_MAP).filter(k => FEATURE_PAGE_MAP[k] === pageId) : [];
            };

            const nodeAllKeys = (node: FeatureNode): string[] => {
              const keys: string[] = [];
              if (node.key) keys.push(node.key);
              for (const c of node.children ?? []) {
                if (c.key) keys.push(c.key);
              }
              return keys;
            };

            // fKeys بدل مفتاح واحد: يسمح لنفس المكوّن بأن يكون تبديلاً لمفتاح فرعي واحد
            // أو زر تشغيل/إيقاف كلي يضبط عدة مفاتيح معاً (الأم + كل الفرعية) بضغطة واحدة.
            // ⚠️ هذه دوال تُستدعى مباشرة (لا تُستخدم كـ <Component />): تعريف مكوّن داخل
            // الـ render يُنشئ نوعاً جديداً في كل ضغطة فيفكّ React الشجرة ويعيد بناءها
            // فيقفز التمرير لأعلى الصفحة.
            // gateKeys: مفاتيح FEATURE_PAGE_MAP التي تخفي الصفحة فعلاً في Sidebar. عند
            // تمريرها، حالة الزر = «هل الصفحة ظاهرة؟» لا «هل كل الفرعية مفعّلة؟» — وإلا
            // ظهر الزر مطفأً (نقطة برتقالية) بينما الصفحة لا تزال ظاهرة عند المستخدم.
            const renderMiniToggle = (fKeys: string[], size: 'sm' | 'md' | 'lg' = 'md', gateKeys: string[] = []) => {
              const allOn = gateKeys.length > 0
                ? gateKeys.every(k => !draftDisabledFeats.includes(k))
                : fKeys.length > 0 && fKeys.every(k => !draftDisabledFeats.includes(k));
              const dims = size === 'lg' ? { w: 56, h: 30, ball: 22 } : size === 'sm' ? { w: 38, h: 22, ball: 16 } : { w: 46, h: 26, ball: 20 };
              return (
                <label
                  onClick={e => e.stopPropagation()}
                  title={fKeys.length > 1 ? (allOn ? 'إيقاف الميزة وكل ميزاتها الفرعية بالكامل' : 'تفعيل الميزة وكل ميزاتها الفرعية بالكامل') : undefined}
                  style={{ position: 'relative', display: 'inline-block', width: dims.w, height: dims.h, cursor: 'pointer', flexShrink: 0 }}>
                  <input type="checkbox" checked={allOn}
                    onChange={e => {
                      if (e.target.checked) setDraftDisabledFeats(p => p.filter(k => !fKeys.includes(k)));
                      else setDraftDisabledFeats(p => Array.from(new Set([...p, ...fKeys])));
                    }}
                    style={{ opacity: 0, width: 0, height: 0 }} />
                  <span style={{ position: 'absolute', inset: 0, background: allOn ? '#22c55e' : '#e2e8f0', borderRadius: dims.h, transition: 'background 0.2s' }} />
                  <span style={{ position: 'absolute', top: (dims.h - dims.ball) / 2, left: allOn ? dims.w - dims.ball - (dims.h - dims.ball) / 2 : (dims.h - dims.ball) / 2, width: dims.ball, height: dims.ball, background: '#fff', borderRadius: '50%', transition: 'left 0.2s', boxShadow: '0 1px 3px rgba(0,0,0,0.15)' }} />
                </label>
              );
            };

            // صفحات حساب هذا المستخدم — بنفس تسميتها وأيقوناتها وترتيب ظهورها الحقيقي
            // في القائمة الجانبية الفعلية لدوره (مصدرها src/config/featureConfig.ts، وهو
            // نفس الملف الذي تُبنى منه Sidebar.tsx الحقيقية).
            const visiblePages      = getVisiblePageNodes(detail.role);
            const visibleStandalone = STANDALONE_FEATURES;
            const activeNode = [...visiblePages.map(p => p.node), ...visibleStandalone]
              .find(n => (n.key || n.label) === featSection) ?? null;

            const DOT_COLOR: Record<string, string> = { on: '#22c55e', partial: '#f59e0b', off: '#ef4444' };

            // node (اختياري): عند تمريره، يظهر بجانب الاسم زر تشغيل/إيقاف كلي للميزة
            // (وكل ميزاتها الفرعية) دون الحاجة لفتحها أولاً. عنصر <div role="button">
            // بدل <button> لأن التبديل هو input متداخل داخل الصف، والمتصفح لا يسمح
            // بعنصر تفاعلي (input) داخل <button> فعلياً.
            const renderSidebarBtn = ({ id, icon, label, dot, node }: { id: string; icon: string; label: string; dot?: { color: string } | null; node?: FeatureNode }) => {
              const keys = node ? nodeAllKeys(node) : [];
              return (
                <div
                  key={id}
                  role="button"
                  tabIndex={0}
                  onClick={() => setFeatSection(id)}
                  onKeyDown={e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); setFeatSection(id); } }}
                  className={`sidebar-nav-item${featSection === id ? ' sidebar-nav-item--active' : ''}`}
                  style={{ marginBottom: 2 }}
                >
                  <span className="sidebar-nav-icon">{icon}</span>
                  <span className="sidebar-nav-label">{label}</span>
                  {dot
                    ? <span style={{ width: 7, height: 7, borderRadius: '50%', background: dot.color, flexShrink: 0 }} />
                    : (!node && <span style={{ fontSize: 9, background: 'rgba(255,255,255,0.08)', color: '#64748b', borderRadius: 4, padding: '1px 5px', flexShrink: 0, whiteSpace: 'nowrap' }}>دائماً</span>)
                  }
                  {keys.length > 0 && renderMiniToggle(node ? [...new Set([...keys, ...pageGateKeys(node)])] : keys, 'sm', node ? pageGateKeys(node) : [])}
                </div>
              );
            };

            const renderSectionLabel = (text: string) => (
              <div key={text} style={{ fontSize: 9, fontWeight: 800, color: '#4b5d7c', padding: '4px 8px 6px', letterSpacing: 1.2, textTransform: 'uppercase' }}>{text}</div>
            );

            return (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                <div style={{ fontSize: 11.5, color: '#64748b', display: 'flex', alignItems: 'center', gap: 6 }}>
                  🪟 معاينة حيّة للقائمة الجانبية كما تظهر فعلياً داخل حساب <b>{detail.displayName || detail.username}</b> — بدّل أي خانة مباشرة من هنا
                </div>
                <div className="sa-feat-wrap" style={{ display: 'flex', borderRadius: 12, overflow: 'hidden', border: '1.5px solid #e2e8f0', minHeight: 560 }}>

                  {/* ════ LEFT: نسخة طبق الأصل من الشريط الجانبي الحقيقي ════ */}
                  <div style={{ width: 240, background: 'linear-gradient(180deg, #0f1e35 0%, #0a1628 100%)', display: 'flex', flexDirection: 'column', flexShrink: 0 }}>
                    {/* Brand header — matches the real sidebar-brand */}
                    <div className="sidebar-brand" style={{ borderBottom: '1px solid rgba(255,255,255,0.07)' }}>
                      <span className="sidebar-brand-icon">🔷</span>
                      <span className="sidebar-brand-text">Ordine</span>
                    </div>

                    {/* Whose account this is */}
                    <div style={{ padding: '10px 14px', borderBottom: '1px solid rgba(255,255,255,0.07)', display: 'flex', alignItems: 'center', gap: 10 }}>
                      <div style={{ width: 34, height: 34, borderRadius: '50%', background: '#1a56db', color: '#fff', display: 'flex', alignItems: 'center', justifyContent: 'center', fontWeight: 800, fontSize: 15, flexShrink: 0 }}>
                        {(detail.displayName || detail.username || '?')[0].toUpperCase()}
                      </div>
                      <div style={{ minWidth: 0 }}>
                        <div style={{ fontSize: 13, fontWeight: 700, color: '#e0e8f4', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{detail.displayName || detail.username}</div>
                        <div style={{ fontSize: 10.5, color: '#8fa0be' }}>{roleLabelOf(detail)}</div>
                      </div>
                    </div>

                    {/* Settings section */}
                    <div style={{ padding: '8px 8px 0' }}>{renderSectionLabel('الإعدادات')}</div>
                    <div className="sidebar-nav" style={{ flex: 'none', padding: '0 8px' }}>
                      {renderSidebarBtn({ id: 'gps',           icon: '📍', label: 'GPS / الموقع',  dot: { color: draftRequireGps ? '#f97316' : '#22c55e' } })}
                      {renderSidebarBtn({ id: 'activity_log',  icon: '🕵️', label: 'سجل الحركات',  dot: { color: draftDisableActLog ? '#94a3b8' : '#22c55e' } })}
                      {renderSidebarBtn({ id: 'doctor_filter', icon: '🔍', label: 'فلتر الأطباء',  dot: { color: '#6366f1' } })}
                      {renderSidebarBtn({ id: 'report_view',   icon: '📊', label: 'عرض التقارير',  dot: { color: '#0d9f6e' } })}
                      {renderSidebarBtn({ id: 'org_chart',     icon: '🏗️', label: 'الهيكلية',      dot: { color: draftHiddenOrgChart ? '#94a3b8' : '#22c55e' } })}
                      {renderSidebarBtn({ id: 'time_theme',    icon: '🌅', label: 'ثيم الوقت',     dot: { color: draftTimeTheme ? '#f59e0b' : '#94a3b8' } })}
                    </div>

                    <div style={{ height: 1, background: 'rgba(255,255,255,0.06)', margin: '8px 12px' }} />

                    {/* Real nav pages — same order/labels/icons the user actually sees */}
                    <div style={{ padding: '0 8px' }}>{renderSectionLabel('صفحات الحساب')}</div>
                    <nav className="sidebar-nav" style={{ flex: 1, minHeight: 0, padding: '0 8px' }}>
                      {visiblePages.map(({ node }) => {
                        const st = getNodeStatus(node);
                        return renderSidebarBtn({
                          id: node.key || node.label,
                          icon: node.icon,
                          label: node.label,
                          dot: st === 'always' ? null : { color: DOT_COLOR[st] },
                          node,
                        });
                      })}
                      {visiblePages.length === 0 && (
                        <div style={{ color: '#4b5d7c', fontSize: 11.5, padding: '8px' }}>لا توجد صفحات مرئية لهذا الدور</div>
                      )}
                    </nav>

                    {/* Standalone / global features */}
                    {visibleStandalone.length > 0 && (
                      <>
                        <div style={{ height: 1, background: 'rgba(255,255,255,0.06)', margin: '4px 12px' }} />
                        <div style={{ padding: '4px 8px 0' }}>{renderSectionLabel('ميزات عامة')}</div>
                        <div style={{ padding: '0 8px 6px' }}>
                          {visibleStandalone.map(node => {
                            const st = getNodeStatus(node);
                            return renderSidebarBtn({
                              id: node.key || node.label,
                              icon: node.icon,
                              label: node.label,
                              dot: st === 'always' ? null : { color: DOT_COLOR[st] },
                              node,
                            });
                          })}
                        </div>
                      </>
                    )}

                    {/* Save button */}
                    <div style={{ padding: '12px', borderTop: '1px solid rgba(255,255,255,0.07)' }}>
                      <button onClick={saveFeatures} disabled={saving}
                        style={{ width: '100%', padding: '9px', borderRadius: 8, border: 'none', cursor: saving ? 'wait' : 'pointer', background: '#1a56db', color: '#fff', fontWeight: 700, fontSize: 12 }}>
                        {saving ? '...' : '💾 حفظ التغييرات'}
                      </button>
                    </div>
                  </div>

                  {/* ════ RIGHT CONTENT ════ */}
                <div style={{ flex: 1, overflowY: 'auto', background: '#f8fafc', padding: '22px 24px' }}>

                  {/* ── GPS ── */}
                  {featSection === 'gps' && (
                    <div>
                      <div style={{ marginBottom: 20 }}>
                        <div style={{ fontSize: 17, fontWeight: 800, color: '#0f172a', marginBottom: 4 }}>📍 إلزام الموقع الجغرافي</div>
                        <div style={{ fontSize: 12, color: '#64748b' }}>تحديد ما إذا كان المستخدم ملزماً بتفعيل GPS عند إرسال التقارير</div>
                      </div>
                      <div style={{
                        borderRadius: 14, border: `2px solid ${draftRequireGps ? '#f97316' : '#e2e8f0'}`,
                        background: draftRequireGps ? '#fff7ed' : '#fff',
                        padding: '18px 20px',
                        display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 16,
                      }}>
                        <div style={{ display: 'flex', alignItems: 'center', gap: 14 }}>
                          <div style={{ width: 52, height: 52, borderRadius: 14, background: draftRequireGps ? '#fed7aa' : '#f1f5f9', display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: 28 }}>📍</div>
                          <div>
                            <div style={{ fontWeight: 700, fontSize: 15, color: '#0f172a' }}>إلزام تفعيل الموقع الجغرافي</div>
                            <div style={{ fontSize: 12, color: '#64748b', marginTop: 4 }}>
                              {draftRequireGps ? '🔴 مفعّل — لا يستطيع الإرسال بدون GPS' : '🟢 معطّل — يُظهر تحذير لكن يسمح بالإرسال'}
                            </div>
                          </div>
                        </div>
                        <label style={{ position: 'relative', display: 'inline-block', width: 56, height: 30, cursor: 'pointer', flexShrink: 0 }}>
                          <input type="checkbox" checked={draftRequireGps} onChange={e => setDraftRequireGps(e.target.checked)} style={{ opacity: 0, width: 0, height: 0 }} />
                          <span style={{ position: 'absolute', inset: 0, background: draftRequireGps ? '#f97316' : '#e2e8f0', borderRadius: 30, transition: 'background 0.2s' }} />
                          <span style={{ position: 'absolute', top: 5, left: draftRequireGps ? 31 : 5, width: 20, height: 20, background: '#fff', borderRadius: '50%', transition: 'left 0.2s', boxShadow: '0 1px 4px rgba(0,0,0,0.2)' }} />
                        </label>
                      </div>
                    </div>
                  )}

                  {/* ── Time theme ── */}
                  {featSection === 'time_theme' && (
                    <div>
                      <div style={{ marginBottom: 20 }}>
                        <div style={{ fontSize: 17, fontWeight: 800, color: '#0f172a', marginBottom: 4 }}>🌅 ثيم الوقت</div>
                        <div style={{ fontSize: 12, color: '#64748b' }}>ألوان خلفية التطبيق تتغيّر حسب ساعة المستخدم: فجر (5–8) · نهار (8–4) · غروب (4–7) · ليل — مع شمس/قمر في الرئيسية</div>
                      </div>
                      <div style={{
                        borderRadius: 14, border: `2px solid ${draftTimeTheme ? '#f59e0b' : '#e2e8f0'}`,
                        background: draftTimeTheme ? '#fffbeb' : '#fff',
                        padding: '18px 20px',
                        display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 16,
                      }}>
                        <div style={{ display: 'flex', alignItems: 'center', gap: 14 }}>
                          <div style={{ width: 52, height: 52, borderRadius: 14, background: draftTimeTheme ? '#fde68a' : '#f1f5f9', display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: 28 }}>🌅</div>
                          <div>
                            <div style={{ fontWeight: 700, fontSize: 15, color: '#0f172a' }}>تفعيل ثيم الوقت لهذا الحساب</div>
                            <div style={{ fontSize: 12, color: '#64748b', marginTop: 4 }}>
                              {draftTimeTheme ? '🟡 مفعّل — الخلفية تتبع وقت اليوم في كل الصفحات' : '⚪ معطّل (الافتراضي) — الخلفية الثابتة المعتادة'}
                            </div>
                          </div>
                        </div>
                        <label style={{ position: 'relative', display: 'inline-block', width: 56, height: 30, cursor: 'pointer', flexShrink: 0 }}>
                          <input type="checkbox" checked={draftTimeTheme} onChange={e => setDraftTimeTheme(e.target.checked)} style={{ opacity: 0, width: 0, height: 0 }} />
                          <span style={{ position: 'absolute', inset: 0, background: draftTimeTheme ? '#f59e0b' : '#e2e8f0', borderRadius: 30, transition: 'background 0.2s' }} />
                          <span style={{ position: 'absolute', top: 5, left: draftTimeTheme ? 31 : 5, width: 20, height: 20, background: '#fff', borderRadius: '50%', transition: 'left 0.2s', boxShadow: '0 1px 4px rgba(0,0,0,0.2)' }} />
                        </label>
                      </div>
                      <div style={{ fontSize: 11.5, color: '#64748b', marginTop: 10 }}>يظهر التغيير عند المستخدم بعد تحديث الصفحة أو إعادة تسجيل الدخول.</div>
                    </div>
                  )}

                  {/* ── Activity Log ── */}
                  {featSection === 'activity_log' && (
                    <div>
                      <div style={{ marginBottom: 20 }}>
                        <div style={{ fontSize: 17, fontWeight: 800, color: '#0f172a', marginBottom: 4 }}>🕵️ سجل الحركات</div>
                        <div style={{ fontSize: 12, color: '#64748b' }}>تحديد ما إذا كانت تصرفات هذا المستخدم تُحفظ في سجل الحركات</div>
                      </div>
                      <div style={{
                        borderRadius: 14, border: `2px solid ${draftDisableActLog ? '#94a3b8' : '#22c55e'}`,
                        background: draftDisableActLog ? '#f8fafc' : '#f0fdf4',
                        padding: '18px 20px',
                        display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 16,
                      }}>
                        <div style={{ display: 'flex', alignItems: 'center', gap: 14 }}>
                          <div style={{ width: 52, height: 52, borderRadius: 14, background: draftDisableActLog ? '#e2e8f0' : '#bbf7d0', display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: 28 }}>🕵️</div>
                          <div>
                            <div style={{ fontWeight: 700, fontSize: 15, color: '#0f172a' }}>تسجيل حركات المستخدم</div>
                            <div style={{ fontSize: 12, color: '#64748b', marginTop: 4 }}>
                              {draftDisableActLog ? '⚫ معطّل — لن تُسجَّل تصرفات هذا المستخدم' : '🟢 مفعّل — جميع تصرفاته محفوظة في السجل'}
                            </div>
                          </div>
                        </div>
                        <label style={{ position: 'relative', display: 'inline-block', width: 56, height: 30, cursor: 'pointer', flexShrink: 0 }}>
                          <input type="checkbox" checked={!draftDisableActLog} onChange={e => setDraftDisableActLog(!e.target.checked)} style={{ opacity: 0, width: 0, height: 0 }} />
                          <span style={{ position: 'absolute', inset: 0, background: !draftDisableActLog ? '#22c55e' : '#e2e8f0', borderRadius: 30, transition: 'background 0.2s' }} />
                          <span style={{ position: 'absolute', top: 5, left: !draftDisableActLog ? 31 : 5, width: 20, height: 20, background: '#fff', borderRadius: '50%', transition: 'left 0.2s', boxShadow: '0 1px 4px rgba(0,0,0,0.2)' }} />
                        </label>
                      </div>
                    </div>
                  )}

                  {/* ── Org Chart visibility ── */}
                  {featSection === 'org_chart' && (
                    <div>
                      <div style={{ marginBottom: 20 }}>
                        <div style={{ fontSize: 17, fontWeight: 800, color: '#0f172a', marginBottom: 4 }}>🏗️ الظهور في شجرة الهيكلية</div>
                        <div style={{ fontSize: 12, color: '#64748b' }}>إخفاء بصري بحت من صفحة «الهيكلية» — لا يغيّر صلاحيات الحساب ولا بياناته ولا نتائجه في أي مكان آخر. مرؤوسو الحساب المخفي (إن وُجدوا) يظهرون مباشرة تحت مديره كأن هذا الحساب غير موجود في الشجرة.</div>
                      </div>
                      <div style={{
                        borderRadius: 14, border: `2px solid ${draftHiddenOrgChart ? '#94a3b8' : '#22c55e'}`,
                        background: draftHiddenOrgChart ? '#f8fafc' : '#f0fdf4',
                        padding: '18px 20px',
                        display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 16,
                      }}>
                        <div style={{ display: 'flex', alignItems: 'center', gap: 14 }}>
                          <div style={{ width: 52, height: 52, borderRadius: 14, background: draftHiddenOrgChart ? '#e2e8f0' : '#bbf7d0', display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: 28 }}>🏗️</div>
                          <div>
                            <div style={{ fontWeight: 700, fontSize: 15, color: '#0f172a' }}>ظهور الحساب في شجرة الهيكلية</div>
                            <div style={{ fontSize: 12, color: '#64748b', marginTop: 4 }}>
                              {draftHiddenOrgChart ? '⚫ مخفي — لا يظهر كعقدة في شجرة الهيكلية' : '🟢 يظهر بشكل طبيعي في شجرة الهيكلية'}
                            </div>
                          </div>
                        </div>
                        <label style={{ position: 'relative', display: 'inline-block', width: 56, height: 30, cursor: 'pointer', flexShrink: 0 }}>
                          <input type="checkbox" checked={!draftHiddenOrgChart} onChange={e => setDraftHiddenOrgChart(!e.target.checked)} style={{ opacity: 0, width: 0, height: 0 }} />
                          <span style={{ position: 'absolute', inset: 0, background: !draftHiddenOrgChart ? '#22c55e' : '#e2e8f0', borderRadius: 30, transition: 'background 0.2s' }} />
                          <span style={{ position: 'absolute', top: 5, left: !draftHiddenOrgChart ? 31 : 5, width: 20, height: 20, background: '#fff', borderRadius: '50%', transition: 'left 0.2s', boxShadow: '0 1px 4px rgba(0,0,0,0.2)' }} />
                        </label>
                      </div>
                    </div>
                  )}

                  {/* ── Doctor Filter ── */}
                  {featSection === 'doctor_filter' && (
                    <div>
                      <div style={{ marginBottom: 20 }}>
                        <div style={{ fontSize: 17, fontWeight: 800, color: '#0f172a', marginBottom: 4 }}>🔍 فلتر بحث الأطباء</div>
                        <div style={{ fontSize: 12, color: '#64748b' }}>تحديد أي أطباء تظهر في البحث لهذا المستخدم عند تسجيل الزيارة</div>
                      </div>

                      <div style={{ borderRadius: 14, border: '2px solid #6366f1', background: '#eef2ff', padding: '18px 20px', display: 'flex', flexDirection: 'column', gap: 10 }}>
                        {/* Filter by Area */}
                        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '12px 14px', background: '#fff', borderRadius: 10, border: '1px solid #e2e8f0' }}>
                          <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                            <span style={{ fontSize: 20 }}>📍</span>
                            <div>
                              <div style={{ fontWeight: 600, fontSize: 13, color: '#1e293b' }}>فلتر حسب المناطق</div>
                              <div style={{ fontSize: 11, color: '#94a3b8' }}>عرض فقط أطباء المناطق المعيّنة للمستخدم</div>
                            </div>
                          </div>
                          <label style={{ position: 'relative', display: 'inline-block', width: 44, height: 24, cursor: 'pointer', flexShrink: 0 }}>
                            <input type="checkbox" checked={draftDoctorFilter.byArea} onChange={e => setDraftDoctorFilter(p => ({ ...p, byArea: e.target.checked }))} style={{ opacity: 0, width: 0, height: 0 }} />
                            <span style={{ position: 'absolute', inset: 0, background: draftDoctorFilter.byArea ? '#6366f1' : '#e2e8f0', borderRadius: 24, transition: 'background 0.2s' }} />
                            <span style={{ position: 'absolute', top: 3, left: draftDoctorFilter.byArea ? 23 : 3, width: 18, height: 18, background: '#fff', borderRadius: '50%', transition: 'left 0.2s', boxShadow: '0 1px 3px rgba(0,0,0,0.15)' }} />
                          </label>
                        </div>

                        {/* Plan Mode */}
                        <div style={{ padding: '12px 14px', background: '#fff', borderRadius: 10, border: '1px solid #e2e8f0' }}>
                          <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 10 }}>
                            <span style={{ fontSize: 20 }}>📅</span>
                            <div>
                              <div style={{ fontWeight: 600, fontSize: 13, color: '#1e293b' }}>فلتر البلان الشهري</div>
                              <div style={{ fontSize: 11, color: '#94a3b8' }}>تحديد علاقة نتائج البحث بالبلان الشهري</div>
                            </div>
                          </div>
                          <div style={{ display: 'flex', flexDirection: 'column', gap: 6, paddingRight: 28 }}>
                            {[
                              { value: 'plan_only',    label: 'فقط أطباء البلان',        desc: 'يظهر فقط الأطباء الموجودين في البلان الشهري الحالي' },
                              { value: 'plan_and_all', label: 'أطباء البلان + الباقي',   desc: 'أطباء البلان أولاً ثم جميع الأطباء (الافتراضي)' },
                              { value: 'all',          label: 'جميع الأطباء',            desc: 'عرض كل الأطباء بدون تمييز بلان' },
                            ].map(opt => (
                              <label key={opt.value} style={{ display: 'flex', alignItems: 'flex-start', gap: 8, cursor: 'pointer', padding: '6px 8px', borderRadius: 8, background: draftDoctorFilter.planMode === opt.value ? '#eef2ff' : 'transparent', border: draftDoctorFilter.planMode === opt.value ? '1px solid #c7d2fe' : '1px solid transparent' }}>
                                <input type="radio" name="planMode" value={opt.value} checked={draftDoctorFilter.planMode === opt.value} onChange={() => setDraftDoctorFilter(p => ({ ...p, planMode: opt.value }))} style={{ marginTop: 2, accentColor: '#6366f1' }} />
                                <div>
                                  <div style={{ fontWeight: 600, fontSize: 12, color: '#1e293b' }}>{opt.label}</div>
                                  <div style={{ fontSize: 11, color: '#94a3b8' }}>{opt.desc}</div>
                                </div>
                              </label>
                            ))}
                          </div>
                        </div>

                        {/* Survey Filter */}
                        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '12px 14px', background: '#fff', borderRadius: 10, border: '1px solid #e2e8f0' }}>
                          <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                            <span style={{ fontSize: 20 }}>🏥</span>
                            <div>
                              <div style={{ fontWeight: 600, fontSize: 13, color: '#1e293b' }}>فقط أطباء السيرفي</div>
                              <div style={{ fontSize: 11, color: '#94a3b8' }}>عرض فقط الأطباء المسجلين في الماستر سيرفي</div>
                            </div>
                          </div>
                          <label style={{ position: 'relative', display: 'inline-block', width: 44, height: 24, cursor: 'pointer', flexShrink: 0 }}>
                            <input type="checkbox" checked={draftDoctorFilter.surveyOnly} onChange={e => setDraftDoctorFilter(p => ({ ...p, surveyOnly: e.target.checked }))} style={{ opacity: 0, width: 0, height: 0 }} />
                            <span style={{ position: 'absolute', inset: 0, background: draftDoctorFilter.surveyOnly ? '#6366f1' : '#e2e8f0', borderRadius: 24, transition: 'background 0.2s' }} />
                            <span style={{ position: 'absolute', top: 3, left: draftDoctorFilter.surveyOnly ? 23 : 3, width: 18, height: 18, background: '#fff', borderRadius: '50%', transition: 'left 0.2s', boxShadow: '0 1px 3px rgba(0,0,0,0.15)' }} />
                          </label>
                        </div>
                      </div>
                    </div>
                  )}

                  {/* ── Default Report View ── */}
                  {featSection === 'report_view' && (
                    <div>
                      <div style={{ marginBottom: 20 }}>
                        <div style={{ fontSize: 17, fontWeight: 800, color: '#0f172a', marginBottom: 4 }}>📊 عرض التقارير الافتراضي</div>
                        <div style={{ fontSize: 12, color: '#64748b' }}>الخانة التي تظهر تلقائياً عند دخول صفحة «التقارير والتحليل» (تجاري أو علمي) واختيار مندوب</div>
                      </div>

                      <div style={{ borderRadius: 14, border: '2px solid #0d9f6e', background: '#ecfdf5', padding: '18px 20px' }}>
                        <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                          {[
                            { value: 'sales'   as const, icon: '💰', label: 'مبيعات',      desc: 'يفتح على إجمالي المبيعات فقط' },
                            { value: 'returns' as const, icon: '↩️', label: 'ارجاعات',      desc: 'يفتح على إجمالي المرتجعات فقط' },
                            { value: 'net'     as const, icon: '⚖️', label: 'صافي (نت)',    desc: 'يفتح على صافي المبيعات بعد خصم الارجاعات (الافتراضي)' },
                          ].map(opt => (
                            <label key={opt.value} style={{ display: 'flex', alignItems: 'flex-start', gap: 10, cursor: 'pointer', padding: '10px 12px', borderRadius: 10, background: draftDefaultReportView === opt.value ? '#fff' : 'transparent', border: draftDefaultReportView === opt.value ? '1px solid #6ee7b7' : '1px solid transparent' }}>
                              <input type="radio" name="defaultReportView" value={opt.value} checked={draftDefaultReportView === opt.value} onChange={() => setDraftDefaultReportView(opt.value)} style={{ marginTop: 3, accentColor: '#0d9f6e' }} />
                              <div>
                                <div style={{ fontWeight: 700, fontSize: 13, color: '#1e293b' }}>{opt.icon} {opt.label}</div>
                                <div style={{ fontSize: 11, color: '#64748b' }}>{opt.desc}</div>
                              </div>
                            </label>
                          ))}
                        </div>
                      </div>
                    </div>
                  )}

                  {/* ── Feature Node ── */}
                  {activeNode && (() => {
                    const kids = (activeNode.children ?? []);
                    const parentOff = activeNode.key ? draftDisabledFeats.includes(activeNode.key) : false;
                    return (
                      <div>
                        {/* Node header */}
                        <div style={{ display: 'flex', alignItems: 'center', gap: 16, marginBottom: 22 }}>
                          <div style={{ width: 58, height: 58, borderRadius: 16, background: parentOff ? '#fee2e2' : '#f0fdf4', border: `2px solid ${parentOff ? '#fca5a5' : '#bbf7d0'}`, display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: 30, flexShrink: 0 }}>
                            {activeNode.icon}
                          </div>
                          <div style={{ flex: 1 }}>
                            <div style={{ fontSize: 17, fontWeight: 800, color: '#0f172a', marginBottom: 4 }}>{activeNode.label}</div>
                            {activeNode.desc && <div style={{ fontSize: 12, color: '#64748b' }}>{activeNode.desc}</div>}
                            {parentOff && <div style={{ fontSize: 11, color: '#ef4444', marginTop: 4, fontWeight: 600 }}>⛔ هذه الصفحة / الميزة معطّلة بالكامل</div>}
                          </div>
                          {nodeAllKeys(activeNode).length > 0
                            ? renderMiniToggle([...new Set([...nodeAllKeys(activeNode), ...pageGateKeys(activeNode)])], 'lg', pageGateKeys(activeNode))
                            : <span style={{ background: '#e2e8f0', color: '#475569', borderRadius: 20, padding: '5px 14px', fontSize: 12, fontWeight: 700 }}>دائماً متاح</span>
                          }
                        </div>

                        {/* Children */}
                        {kids.length > 0 && (
                          <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                            <div style={{ fontSize: 11, fontWeight: 700, color: '#64748b', marginBottom: 4, paddingRight: 4 }}>الميزات الفرعية</div>
                            {kids.map(child => {
                              const childOff = child.key ? draftDisabledFeats.includes(child.key) : false;
                              return (
                                <div key={child.key || child.label} style={{
                                  display: 'flex', alignItems: 'center', gap: 14,
                                  padding: '12px 16px',
                                  background: childOff ? '#fff5f5' : '#fff',
                                  border: `1.5px solid ${childOff ? '#fca5a5' : '#e2e8f0'}`,
                                  borderRadius: 12,
                                  opacity: parentOff ? 0.45 : 1,
                                  transition: 'all 0.15s',
                                }}>
                                  <div style={{ width: 40, height: 40, borderRadius: 11, background: childOff ? '#fee2e2' : '#f0fdf4', display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: 20, flexShrink: 0 }}>
                                    {child.icon}
                                  </div>
                                  <div style={{ flex: 1 }}>
                                    <div style={{ fontWeight: 600, fontSize: 13, color: '#1e293b' }}>{child.label}</div>
                                    {child.desc && <div style={{ fontSize: 11, color: '#94a3b8', marginTop: 2 }}>{child.desc}</div>}
                                  </div>
                                  {child.key && renderMiniToggle([child.key], 'sm')}
                                </div>
                              );
                            })}
                          </div>
                        )}

                        {kids.length === 0 && (
                          <div style={{ textAlign: 'center', color: '#94a3b8', fontSize: 13, padding: '48px 0', background: '#fff', borderRadius: 12, border: '1.5px solid #e2e8f0' }}>
                            لا توجد ميزات فرعية — يمكن تفعيل / تعطيل هذه الميزة من الزر أعلاه
                          </div>
                        )}
                      </div>
                    );
                  })()}

                </div>
              </div>
            </div>
            );
          })()}
        </div>

        {form && (
          <Modal onClose={() => { setForm(null); setError(''); setConflict(null); }} title="تعديل المستخدم">
            <UserFormFields form={form} setForm={setForm} offices={offices} companies={companies} isEdit token={token} />
            {renameDialog}
            {error && <ErrBox msg={error} />}
          {conflict && <ConflictBox existing={conflict} onGo={() => { setForm(null); setError(''); setConflict(null); setSearch(conflict.username); }} />}
            {conflict && <ConflictBox existing={conflict} onGo={() => { setForm(null); setError(''); setConflict(null); setDetail(null); setSearch(conflict.username); }} />}
            <div style={{ display: 'flex', gap: 10, justifyContent: 'flex-end' }}>
              <button onClick={() => { setForm(null); setError(''); setConflict(null); }} style={btnStyle('#6b7280', true)}>إلغاء</button>
              <button onClick={() => saveUser()} disabled={saving} style={btnStyle('#0f172a', true)}>{saving ? '...' : 'حفظ'}</button>
            </div>
          </Modal>
        )}
      </div>
    );
  }

  // ── LIST VIEW ────────────────────────────────────────────────
  return (
    <div>
      {showBulkImport && (
        <UsersBulkImportModal
          offices={offices}
          token={token}
          onClose={() => setShowBulkImport(false)}
          onImported={() => load(true)}
        />
      )}
      {showBulkFeature && (
        <BulkFeatureToggleModal
          users={users}
          token={token}
          onClose={() => setShowBulkFeature(false)}
          onApplied={() => load(true)}
        />
      )}
      <UsersDirectory
        users={users} offices={offices} loading={loading}
        search={search} setSearch={setSearch}
        provTeams={provTeams} provList={provList} provSeats={provSeats}
        provMarketers={provMarketers} provMarketerManagers={provMarketerManagers}
        provSaving={provSaving} token={token}
        modalOpen={!!form || showBulkImport || showBulkFeature}
        onOpenProfile={id => loadDetail(id)}
        onImpersonate={viewAsUser}
        onEdit={u => setForm({ ...u, role: formRoleOf(u), password: '', _origName: u.displayName || u.username, _extOrig: { dofiedRepId: (u as any).dofiedRepId, dofiedName: (u as any).dofiedName, mercatoName: (u as any).mercatoName } })}
        onToggle={toggleUser}
        onDelete={delUser}
        onAdd={() => setForm({ username: '', password: DEFAULT_NEW_PASSWORD, displayName: '', role: 'scientific_rep', officeId: '', phone: '' })}
        onBulkFeature={() => setShowBulkFeature(true)}
        onBulkImport={() => setShowBulkImport(true)}
        onSetLeader={setProvinceLeader}
        onReloadStructure={reloadProvinceStructure}
        onReloadUsers={() => load(true)}
      />

      {form && !detail && (() => {
        const close = () => { setForm(null); setError(''); setConflict(null); };
        const fields = <UserFormFields form={form} setForm={setForm} offices={offices} companies={companies} provinces={provList} users={users} isEdit={Boolean(form.id)} token={token} />;
        const actions = (
          <>
            {error && <ErrBox msg={error} />}
            {renameDialog}
            {conflict && <ConflictBox existing={conflict} onGo={() => { setForm(null); setError(''); setConflict(null); setSearch(conflict.username); }} />}
            <div style={{ display: 'flex', gap: 10, justifyContent: 'flex-end' }}>
              <button onClick={close} style={btnStyle('#6b7280', true)}>إلغاء</button>
              <button onClick={() => saveUser()} disabled={saving} style={btnStyle('#0f172a', true)}>{saving ? '...' : 'حفظ'}</button>
            </div>
          </>
        );
        return form.id
          ? <Modal onClose={close} title="تعديل المستخدم">{fields}{actions}</Modal>
          : <Modal onClose={close} title="إضافة مستخدم" maxWidth={1040} footer={<div style={{ paddingTop: 14, marginTop: 14, borderTop: '1px solid #e2e8f0' }}>{actions}</div>}>{fields}</Modal>;
      })()}
    </div>
  );
}

// كلمة المرور الافتراضية للحساب الجديد (نفس نموذج إدارة المكتب) — قابلة للتغيير.
const DEFAULT_NEW_PASSWORD = '123456789';

function UserFormFields({ form, setForm, offices, companies, provinces = [], users = [], isEdit, token }: { form: any; setForm: any; offices: Office[]; companies: Company[]; provinces?: { id: number; name: string }[]; users?: UserRow[]; isEdit: boolean; token?: string }) {
  const officeCompanies = form.officeId ? companies.filter(c => c.officeId === Number(form.officeId)) : [];
  const realRole = PHARMACY_FORM_ROLES[form.role] || form.role;
  // مكتب واحد فقط في النظام → يُختار تلقائياً عند الإنشاء.
  useEffect(() => {
    if (!isEdit && !form.officeId && offices.length === 1) setForm((f: any) => ({ ...f, officeId: offices[0].id }));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isEdit, offices.length]);
  const [revealedPw, setRevealedPw] = useState<string | null>(null);
  const [revealErr,  setRevealErr]  = useState('');
  const [revealBusy, setRevealBusy] = useState(false);

  const revealPassword = async () => {
    if (revealedPw !== null) { setRevealedPw(null); return; } // toggle off
    setRevealBusy(true); setRevealErr('');
    try {
      const res = await fetch(`/api/sa/users/${form.id}/password`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      const d = await res.json();
      if (!res.ok) { setRevealErr(d.error || 'تعذّر عرض كلمة المرور'); return; }
      setRevealedPw(d.password);
    } catch {
      setRevealErr('تعذّر عرض كلمة المرور');
    } finally {
      setRevealBusy(false);
    }
  };

  if (!isEdit) {
    // نموذج الإنشاء: الحقول فارغة دائماً — autoComplete يمنع المتصفح من حشو اسم/كلمة مرور محفوظة.
    const inp: React.CSSProperties = { width: '100%', padding: '8px 11px', border: '1px solid #d8dee8', borderRadius: 8, fontSize: 13.5, boxSizing: 'border-box', fontFamily: 'inherit' };
    const lbl: React.CSSProperties = { display: 'block', fontSize: 12, fontWeight: 600, color: '#475569', marginBottom: 4 };
    const sec: React.CSSProperties = { fontSize: 11.5, fontWeight: 800, color: '#94a3b8', margin: '4px 0 8px', letterSpacing: 0.3 };
    const grid: React.CSSProperties = { display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(125px, 1fr))', gap: 10, marginBottom: 14 };
    const stack: React.CSSProperties = { display: 'grid', gap: 10, marginBottom: 14 };
    const up = (k: string) => (e: any) => setForm((f: any) => ({ ...f, [k]: e.target.value }));
    // الاسم الظاهر ⇄ اسم المستخدم: ما يُكتب في أحدهما يُنسخ للآخر حتى يُعدَّل الآخر يدوياً.
    const upName = (k: 'displayName' | 'username') => (e: any) => {
      const v = e.target.value;
      setForm((f: any) => {
        const other = k === 'displayName' ? 'username' : 'displayName';
        const otherTouched = k === 'displayName' ? f._userTouched : f._nameTouched;
        return {
          ...f, [k]: v,
          ...(k === 'displayName' ? { _nameTouched: true } : { _userTouched: true }),
          ...(otherTouched ? {} : { [other]: v.replace(/\s+/g, ' ').trimStart() }),
        };
      });
    };
    const loadManagerTemplate = async (id: number) => {
      const d = await fetch(`/api/sa/users/${id}`, { headers: { Authorization: `Bearer ${token}` } }).then(r => r.json());
      if (!d?.success) return null;
      const u = d.data as UserDetail;
      return {
        companyIds: (u.companyAssignments ?? []).map(a => a.companyId),
        itemIds: (u.itemAssignments ?? []).map(a => a.itemId),
        primaryCompanyId: (u.companyAssignments ?? []).find(a => a.isPrimary)?.companyId ?? null,
      };
    };
    // عمودان: الحساب ثابت، والتعيين يأخذ الباقي ويتمرّر داخل عموده. على الهاتف يتتاليان (m-nu-*).
    return (
      <div className="m-nu-layout" style={{ display: 'grid', gridTemplateColumns: '300px minmax(0, 1fr)', gap: 22, height: 'min(calc(90vh - 150px), 620px)', minHeight: 360 }}>
      <form className="m-nu-col" autoComplete="off" onSubmit={e => e.preventDefault()} style={{ minHeight: 0, overflowY: 'auto', paddingInlineEnd: 4 }}>
        <div style={sec}>الحساب</div>
        <div style={grid}>
          <div><label style={lbl}>الاسم الظاهر</label>
            <input style={inp} value={form.displayName || ''} onChange={upName('displayName')} autoComplete="off" name="new-display-name" placeholder="اسم الشخص" /></div>
          <div><label style={lbl}>الهاتف</label>
            <input style={inp} value={form.phone || ''} onChange={up('phone')} autoComplete="off" name="new-phone" placeholder="07xxxxxxxxx" /></div>
          <div><label style={lbl}>اسم المستخدم *</label>
            <input style={inp} value={form.username || ''} onChange={upName('username')} autoComplete="off" name="new-username" /></div>
          <div><label style={lbl}>كلمة المرور *</label>
            <input style={{ ...inp, fontFamily: 'monospace' }} value={form.password || ''} onChange={up('password')} autoComplete="new-password" name="new-password" /></div>
        </div>

        <div style={sec}>الدور والمكتب</div>
        <div style={stack}>
          <div><label style={lbl}>الدور</label>
            <select style={inp} value={form.role || ''} onChange={up('role')}>
              {ROLES.map(r => <option key={r.value} value={r.value}>{r.label}</option>)}
            </select></div>
          <div><label style={lbl}>المكتب العلمي</label>
            <select style={inp} value={form.officeId || ''} onChange={e => setForm((f: any) => ({ ...f, officeId: e.target.value ? Number(e.target.value) : null, companyIds: [], primaryCompanyId: null, itemIds: [], managerIds: [], subordinateIds: [] }))}>
              <option value="">— بدون مكتب —</option>
              {offices.map(o => <option key={o.id} value={o.id}>{o.name}</option>)}
            </select></div>
          {!OFFICE_SCOPED_ROLES.has(realRole) && provinces.length > 0 && (
            <div><label style={lbl}>المحافظة (اختياري)</label>
              <select style={inp} value={form.provinceId || ''} onChange={e => setForm((f: any) => ({ ...f, provinceId: e.target.value ? Number(e.target.value) : null }))}>
                <option value="">— بدون —</option>
                {provinces.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
              </select></div>
          )}
        </div>
        {form.provinceId ? (
          <div style={{ marginTop: -6, marginBottom: 14, fontSize: 11.5, color: '#0e7490' }}>
            {realRole === 'team_leader'
              ? 'سيُعيَّن تيم ليدر لهذه المحافظة (كل مناطقها، وكل شركات المكتب بلا رئيسية).'
              : 'تُضاف كل مناطق هذه المحافظة للمستخدم.'}
          </div>
        ) : null}

        <div style={sec}>الربط مع دوفايد وميركاتو (اختياري)</div>
        <div style={{ marginBottom: 14 }}>
          <ExternalIdentityFields compact value={form} inputStyle={inp} labelStyle={lbl} onChange={p => setForm((f: any) => ({ ...f, ...p }))} />
        </div>

      </form>
      <div className="m-nu-col" style={{ minHeight: 0, display: 'flex', flexDirection: 'column' }}>
        <div style={sec}>التعيين (اختياري — يمكن إكماله لاحقاً)</div>
        <NewUserAssignments form={form} setForm={setForm} role={realRole} companies={companies} offices={offices} users={users} roles={ROLES} token={token}
          isOfficeRole={OFFICE_SCOPED_ROLES.has(realRole)} isMarketer={!!PHARMACY_FORM_ROLES[form.role]}
          loadManagerTemplate={loadManagerTemplate} coverageUrl="/api/sa/users/new/area-coverage" />
      </div>
      </div>
    );
  }

  return (
    <>
      <Field label="اسم المستخدم *" value={form.username || ''} onChange={v => setForm((f: any) => ({ ...f, username: v }))} />
      {isEdit && (
        <div style={{ marginBottom: 10, marginTop: -6 }}>
          <button type="button" onClick={revealPassword} disabled={revealBusy}
            style={{
              fontSize: 12.5, padding: '5px 10px', borderRadius: 7, cursor: 'pointer',
              border: '1px solid #c7d2fe', background: '#eef2ff', color: '#4338ca',
            }}>
            {revealBusy ? '...' : revealedPw !== null ? '🙈 إخفاء كلمة المرور الحالية' : '👁 عرض كلمة المرور الحالية'}
          </button>
          {revealedPw !== null && (
            <div style={{ marginTop: 6, fontSize: 13.5, fontFamily: 'monospace', background: '#f1f5f9', border: '1px solid #e2e8f0', borderRadius: 7, padding: '6px 10px', userSelect: 'all' }}>
              {revealedPw}
            </div>
          )}
          {revealErr && <div style={{ marginTop: 6, fontSize: 12, color: '#b91c1c' }}>{revealErr}</div>}
        </div>
      )}
      <Field label={isEdit ? 'كلمة مرور جديدة (اتركها فارغة للإبقاء)' : 'كلمة المرور *'} value={form.password || ''} onChange={v => setForm((f: any) => ({ ...f, password: v }))} type="password" />
      <Field label="الاسم الظاهر" value={form.displayName || ''} onChange={v => setForm((f: any) => ({ ...f, displayName: v }))} />
      {isEdit && form.id && (
        <div style={{ marginBottom: 14, display: form._salesFromOrig === null ? 'none' : undefined }}>
          <label style={{ display: 'block', fontSize: 13, fontWeight: 600, color: '#374151', marginBottom: 5 }}>بداية احتساب المبيعات</label>
          <SalesStartField userId={form.id} url={`/api/sa/users/${form.id}/sales-start`} token={token}
            value={form.salesFrom ?? null} onChange={v => setForm((f: any) => ({ ...f, salesFrom: v }))}
            onLoaded={v => setForm((f: any) => ({ ...f, salesFrom: v, _salesFromOrig: v }))} />
        </div>
      )}
      <Field label="الهاتف" value={form.phone || ''} onChange={v => setForm((f: any) => ({ ...f, phone: v }))} />
      <div style={{ marginBottom: 14, background: '#f8fafc', border: '1px solid #e2e8f0', borderRadius: 10, padding: '10px 12px' }}>
        <div style={{ fontSize: 13, fontWeight: 700, color: '#374151', marginBottom: 8 }}>🔗 الربط مع دوفايد وميركاتو</div>
        <ExternalIdentityFields compact value={form} onChange={p => setForm((f: any) => ({ ...f, ...p }))}
          autoUrl={form.id ? `/api/sa/rep-external-links/auto/${form.id}` : undefined} autoToken={token}
          onAuto={a => setForm((f: any) => f && ({ ...fillFromAuto(f, a), _extAuto: a }))} />
      </div>
      <div style={{ marginBottom: 14 }}>
        <label style={{ display: 'block', fontSize: 13, fontWeight: 600, color: '#374151', marginBottom: 5 }}>الدور</label>
        <select value={form.role || ''} onChange={e => setForm((f: any) => ({ ...f, role: e.target.value }))}
          style={{ width: '100%', padding: '9px 12px', border: '1px solid #d1d5db', borderRadius: 8, fontSize: 14, boxSizing: 'border-box' }}>
          {ROLES.map(r => <option key={r.value} value={r.value}>{r.label}</option>)}
        </select>
      </div>
      <div style={{ marginBottom: 14 }}>
        <label style={{ display: 'block', fontSize: 13, fontWeight: 600, color: '#374151', marginBottom: 5 }}>المكتب العلمي</label>
        <select value={form.officeId || ''} onChange={e => setForm((f: any) => ({ ...f, officeId: e.target.value ? Number(e.target.value) : null, companyId: null }))}
          style={{ width: '100%', padding: '9px 12px', border: '1px solid #d1d5db', borderRadius: 8, fontSize: 14, boxSizing: 'border-box' }}>
          <option value="">-- بدون مكتب --</option>
          {offices.map(o => <option key={o.id} value={o.id}>{o.name}</option>)}
        </select>
      </div>
      {!isEdit && !OFFICE_SCOPED_ROLES.has(form.role) && provinces.length > 0 && (
        <div style={{ marginBottom: 14 }}>
          <label style={{ display: 'block', fontSize: 13, fontWeight: 600, color: '#374151', marginBottom: 5 }}>🗺️ المحافظة (اختياري)</label>
          <select value={form.provinceId || ''} onChange={e => setForm((f: any) => ({ ...f, provinceId: e.target.value ? Number(e.target.value) : null }))}
            style={{ width: '100%', padding: '9px 12px', border: '1px solid #d1d5db', borderRadius: 8, fontSize: 14, boxSizing: 'border-box' }}>
            <option value="">-- بدون محافظة --</option>
            {provinces.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
          </select>
          {form.provinceId ? (
            <div style={{ marginTop: 6, fontSize: 12, color: '#0e7490', background: '#ecfeff', border: '1px solid #a5f3fc', borderRadius: 8, padding: '7px 10px', lineHeight: 1.8 }}>
              {(PHARMACY_FORM_ROLES[form.role] || form.role) === 'team_leader'
                ? 'سيُعيَّن تيم ليدر لهذه المحافظة: كل مناطقها تُضاف له، ويعمل على كل شركات المكتب بلا شركة رئيسية (يتطلب اختيار المكتب).'
                : 'تُضاف كل مناطق هذه المحافظة للمستخدم مباشرة (الحاليّة والمستقبلية). تعيينه مندوباً بشركة وايتمات من «فرق المحافظات ← الهيكلية».'}
            </div>
          ) : null}
        </div>
      )}
      {OFFICE_SCOPED_ROLES.has(form.role) ? (
        <div style={{ marginBottom: 14, fontSize: 12.5, color: '#0369a1', background: '#f0f9ff', border: '1px solid #bae6fd', borderRadius: 8, padding: '8px 12px' }}>
          ℹ️ هذا الدور يعمل على مستوى المكتب كله — سيحصل تلقائياً على كل شركات المكتب المختار أعلاه، بلا حاجة لاختيار شركة بعينها.
        </div>
      ) : officeCompanies.length > 0 && (
        <div style={{ marginBottom: 14 }}>
          <label style={{ display: 'block', fontSize: 13, fontWeight: 600, color: '#374151', marginBottom: 5 }}>الشركة</label>
          <select value={form.companyId || ''} onChange={e => setForm((f: any) => ({ ...f, companyId: e.target.value ? Number(e.target.value) : null }))}
            style={{ width: '100%', padding: '9px 12px', border: '1px solid #d1d5db', borderRadius: 8, fontSize: 14, boxSizing: 'border-box' }}>
            <option value="">-- بدون شركة --</option>
            {officeCompanies.map(c => <option key={c.id} value={c.id}>{c.name}</option>)}
          </select>
        </div>
      )}
    </>
  );
}

// صندوق يوضّح الحساب الذي يحجز اسم المستخدم مع زر يبحث عنه في القائمة مباشرة.
function ConflictBox({ existing, onGo }: { existing: any; onGo: () => void }) {
  const roleLabel = ROLES.find(r => r.value === existing.role)?.label || existing.role;
  return (
    <div style={{ marginBottom: 14, background: '#fffbeb', border: '1px solid #fde68a', borderRadius: 8, padding: '10px 12px', fontSize: 12.5, color: '#92400e' }}>
      <div style={{ fontWeight: 700, marginBottom: 4 }}>الحساب الذي يحجز هذا الاسم:</div>
      <div>
        #{existing.id} · {existing.displayName || existing.username} · {roleLabel} · {existing.officeName || 'بدون مكتب'} ·{' '}
        <span style={{ color: existing.isActive ? '#15803d' : '#b91c1c', fontWeight: 700 }}>{existing.isActive ? 'نشط' : 'معطّل'}</span>
      </div>
      <button onClick={onGo} style={{ marginTop: 8, background: '#b45309', color: '#fff', border: 'none', borderRadius: 6, padding: '5px 12px', fontSize: 12, fontWeight: 700, cursor: 'pointer' }}>
        🔎 اعرضه في القائمة
      </button>
    </div>
  );
}

/** الدخول السريع باختيار الاسم (auth/quickLogin.js): حالة الحجز + فك القفل / مسح الرمز / تعطيل. */
function QuickLoginField({ userId, byPassword, ql, headers, onSaved }: { userId: number; byPassword: boolean; ql: { lockedUntil: string | null; disabled: boolean; hasDevice: boolean; hasPin: boolean; pin: string | null }; headers: () => Record<string, string>; onSaved: () => void }) {
  const [busy, setBusy] = useState(false);
  const [shownPw, setShownPw] = useState<string | null>(null);
  const act = async (body: Record<string, unknown>) => {
    setBusy(true);
    try {
      const r = await fetch(`/api/sa/users/${userId}/quick-login`, { method: 'PUT', headers: headers(), body: JSON.stringify(body) });
      if (!r.ok) { alert((await r.json().catch(() => ({}))).error || 'تعذّر الحفظ'); return; }
      onSaved();
    } catch { alert('تعذّر الحفظ'); }
    finally { setBusy(false); }
  };
  const showPw = async () => {
    try {
      const r = await fetch(`/api/sa/users/${userId}/password`, { headers: headers() });
      const d = await r.json();
      if (!r.ok) throw new Error(d.error);
      setShownPw(d.password);
    } catch (e: any) { alert(e.message || 'تعذّر عرض كلمة المرور'); }
  };
  const setPin = () => {
    const p = prompt('الرمز الجديد للمندوب (من 6 إلى 10 أرقام):', '');
    if (p == null) return;
    if (!/^\d{6,10}$/.test(p.trim())) { alert('الرمز من 6 إلى 10 أرقام.'); return; }
    act({ setPin: p.trim() });
  };
  const locked = !!ql.lockedUntil && new Date(ql.lockedUntil).getTime() > Date.now();
  const small = { ...btnStyle('#475569', true), fontSize: 12, padding: '4px 10px' };
  const codeBox = { fontFamily: 'monospace', fontSize: 16, fontWeight: 800, letterSpacing: 4, background: '#fef9c3', border: '1px solid #fde047', borderRadius: 6, padding: '2px 10px' } as const;
  return (
    <div style={{ gridColumn: '1 / -1' }}>
      <div style={{ fontSize: 11, color: '#94a3b8', marginBottom: 4 }}>الدخول السريع باختيار الاسم</div>
      <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap', fontSize: 13 }}>
        <span style={{ fontWeight: 700 }}>
          {ql.disabled ? '⛔ معطّل لهذا الحساب' : byPassword ? 'يختار اسمه ثم يكتب كلمة المرور' : locked ? `🔒 محجوز لجهاز حتى ${new Date(ql.lockedUntil!).toLocaleString('ar-IQ')}` : ql.hasDevice ? '🔓 الحجز منتهٍ' : '— لم يُستخدم بعد'}
          </span>
        {!byPassword && (ql.pin
          ? <span>🔐 رمز الدخول: <b dir="ltr" style={codeBox}>{ql.pin}</b></span>
          : <span style={{ color: '#94a3b8' }}>{ql.hasPin ? '🔐 له رمز قديم — يظهر هنا بعد دخوله القادم به' : 'بلا رمز'}</span>)}
        {byPassword && <button type="button" style={small} onClick={() => (shownPw === null ? showPw() : setShownPw(null))}>{shownPw === null ? '👁 عرض كلمة المرور' : '🙈 إخفاء'}</button>}
        {byPassword && shownPw !== null && <b dir="ltr" style={{ ...codeBox, letterSpacing: 1 }}>{shownPw}</b>}
        {!byPassword && <>
        {ql.hasDevice && <button type="button" disabled={busy} style={small} onClick={() => act({ unlock: true })}>فك القفل</button>}
        <button type="button" disabled={busy} style={small} onClick={setPin}>{ql.hasPin ? 'تغيير الرمز' : 'تعيين رمز'}</button>
        {ql.hasPin && <button type="button" disabled={busy} style={small} onClick={() => { if (confirm('مسح رمز المندوب السري؟')) act({ clearPin: true }); }}>مسح الرمز</button>}
        </>}
        <button type="button" disabled={busy} style={small} onClick={() => act({ disabled: !ql.disabled })}>{ql.disabled ? 'تفعيل' : 'تعطيل'}</button>
      </div>
    </div>
  );
}

/** ملاحظة قصيرة تظهر أمام المندوب في جدول اللكوديشن (مثل «شمال بابل») — للجميع. */
function ListNoteField({ userId, initial, headers, onSaved }: { userId: number; initial: string; headers: () => Record<string, string>; onSaved: () => void }) {
  const [val, setVal] = useState(initial);
  const [saving, setSaving] = useState(false);
  const dirty = val.trim() !== initial.trim();
  const save = async () => {
    setSaving(true);
    try {
      const r = await fetch(`/api/sa/users/${userId}`, { method: 'PUT', headers: headers(), body: JSON.stringify({ listNote: val }) });
      if (!r.ok) throw new Error();
      onSaved();
    } catch { alert('تعذّر حفظ الملاحظة'); }
    finally { setSaving(false); }
  };
  return (
    <div style={{ gridColumn: '1 / -1' }}>
      <div style={{ fontSize: 11, color: '#94a3b8', marginBottom: 3 }}>ملاحظة في جدول اللكوديشن (تظهر للجميع بجانب اسمه)</div>
      <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
        <input value={val} maxLength={60} placeholder="مثلاً: شمال بابل" onChange={e => setVal(e.target.value)}
          onKeyDown={e => { if (e.key === 'Enter' && dirty && !saving) save(); }}
          style={{ flex: 1, maxWidth: 320, fontSize: 13, padding: '6px 10px', border: '1px solid #cbd5e1', borderRadius: 8 }} />
        {dirty && <button type="button" disabled={saving} onClick={save} style={{ ...btnStyle('#1f4fb4', true), fontSize: 12, padding: '5px 12px' }}>{saving ? '…' : 'حفظ'}</button>}
      </div>
    </div>
  );
}
