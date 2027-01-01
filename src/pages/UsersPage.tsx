import { useState, useEffect, useCallback, useMemo, useRef, lazy, Suspense } from 'react';
import { useBackHandler } from '../hooks/useBackHandler';
import { useIsMobile } from '../hooks/useIsMobile';
import { areaTreeInfo, expandAreaIds, toggleAreaIds } from '../lib/areaTree';
import { FoldArrow, SUB_AREA_BG, foldedMark, useAreaFold } from '../components/AreaFold';
import { AlsoHeld, AreaCoverageBar, uncoveredAreaIds, uncoveredStyle, useAreaCoverage } from '../components/AreaCoverage';
import { useAuth } from '../context/AuthContext';
import { useLanguage } from '../context/LanguageContext';
import { ProvinceScopeSwitch, useProvinceRepScope } from '../components/ProvinceRepsToggle';
import { RenameModeDialog, SalesStartField, type RenameChoice } from '../components/RepPeriods';
import { ExternalLinkFilter, ExternalLinkPills, useExternalRepLinks, type ExtSource } from '../components/ExternalLinkMark';
import { GeoDetail, UsageFilterBar, UsageLine, matchUsage, useTeamUsage, type UsageFilter } from '../components/TeamUsage';
import './UsersPage.css';
import ExternalIdentityFields, { externalIdentityDiff, fillFromAuto, type AutoIdentity, type ExternalIdentity } from '../components/ExternalIdentityFields';

// «إضافة مستخدم» لإدارة المكتب — تُحمَّل عند الفتح فقط (تسحب مكوّنات نموذج السوبر أدمن)
const OfficeNewUserModal = lazy(() => import('../components/OfficeNewUserModal'));
const MarketerWorkModal = lazy(() => import('../components/MarketerWorkModal'));
import type { AutoResult } from '../components/MemberScopeModal';
const MemberScopeModal = lazy(() => import('../components/MemberScopeModal'));
const ScopeBroadcastModal = lazy(() => import('../components/ScopeBroadcastModal'));

interface ScientificRep { id: number; name: string; repKind?: string | null; }

/** المسوّق (repKind='pharmacy') لا ينتمي لأي شركة — يعمل على شركات المكتب المعيّنة له فقط. */
const isMarketerMember = (m: { linkedRep?: ScientificRep | null }) => m.linkedRep?.repKind === 'pharmacy';
type KindFilter = 'all' | 'scientific' | 'marketer';
const KIND_FILTER_KEY = 'users:kindFilter';

/** «الكل | العلميين | المسوقين» — نفس شكل زر بغداد/محافظات. */
function KindFilterSwitch({ value, onChange, counts }: { value: KindFilter; onChange: (v: KindFilter) => void; counts: Record<KindFilter, number> }) {
  const opts: { v: KindFilter; label: string }[] = [
    { v: 'all', label: 'الكل' }, { v: 'scientific', label: '🩺 العلميين' }, { v: 'marketer', label: '🏪 المسوقين' },
  ];
  return (
    <div role="group" aria-label="نوع المندوبين" style={{ display: 'inline-flex', gap: 2, padding: 1.5, borderRadius: 999, border: '1px solid var(--c-border)', background: 'var(--c-bg)' }}>
      {opts.map(o => {
        const on = value === o.v;
        return (
          <button key={o.v} type="button" aria-pressed={on} onClick={() => onChange(o.v)} style={{
            display: 'inline-flex', alignItems: 'center', gap: 4, whiteSpace: 'nowrap', padding: '2px 9px', borderRadius: 999,
            cursor: 'pointer', border: 'none', fontSize: 11.5, fontWeight: 700, fontFamily: 'inherit',
            background: on ? 'var(--c-accent)' : 'transparent', color: on ? '#fff' : 'var(--c-text-secondary)',
          }}>
            {o.label}
            <span style={{ fontSize: 9.5, fontWeight: 800, borderRadius: 999, padding: '0 5px', background: on ? 'rgba(255,255,255,.25)' : 'var(--c-border)', color: on ? '#fff' : 'var(--c-text-secondary)' }}>{counts[o.v]}</span>
          </button>
        );
      })}
    </div>
  );
}

const MARKETER_ROLE_LABELS: Record<string, string> = {
  scientific_rep: '🏪 مسوّق', team_leader: '🎯 قائد فريق المسوقين', company_manager: '🏪 مدير المسوقين',
};

interface User {
  id: number;
  username: string;
  role: string;
  isActive: boolean;
  createdAt: string;
  linkedRepId: number | null;
  linkedRep: ScientificRep | null;
}

interface CompanyMember {
  id: number;
  username: string;
  dofiedRepId?: string | null;
  dofiedName?: string | null;
  mercatoName?: string | null;
  role: string;
  isActive: boolean;
  linkedRepId: number | null;
  linkedRep: ScientificRep | null;
  displayName?: string | null;
  areas: AreaItem[];
  companies: { id: number; name: string; isPrimary?: boolean }[];
  /** 0 = بلا تحديد: كل ايتمات شركاته (وللمندوب العلمي ايتمات مديره) */
  itemCount?: number;
  /** مدير الشركة: التعميم التلقائي على تيمه مفعّل */
  autoBroadcast?: boolean;
  managerIds?: number[];
  isProvinceMember?: boolean;
  isProvinceLeader?: boolean;
  provinces?: string[];
  /** تيم المندوب في فرق المحافظات: «deva» أو للمشترك «deva + osel» */
  teamCompany?: string | null;
  /** مدير الشركة: مندوب جديد في شركته بلا تيم ليدر بعد */
  unassigned?: boolean;
  /** الهاتف للتيم ليدر ومدير الشركة، والايتمات للتيم ليدر فقط */
  phone?: string | null;
  items?: { name: string; companyId: number | null }[];
  /** التيم ليدر الحالي (تيم ليدر الشركة أو المحافظة) */
  teamLeader?: { id: number; name: string } | null;
}

/** الشركة الرئيسية للمندوب، والمشترك بين تيمين: شركتا تيميه. المسوّق لا شركة له. */
const primaryCompanies = (m: CompanyMember) => {
  if (isMarketerMember(m)) return [];
  const team = m.companies.filter(c => m.teamCompany?.split(' + ').includes(c.name));
  return team.length ? team : m.companies.filter(c => c.isPrimary);
};

/** تفاصيل المندوب عند التيم ليدر: الشركة الرئيسية ثم الباقي، والايتمات تظهر بالضغط على الشركة. */
function MemberCompanies({ member }: { member: CompanyMember }) {
  const [openId, setOpenId] = useState<number | null>(null);
  const primary = primaryCompanies(member);
  const others = member.companies.filter(c => !primary.includes(c)).sort((a, b) => a.name.localeCompare(b.name, 'ar'));
  const items = member.items ?? [];
  const open = member.companies.find(c => c.id === openId);
  const shown = items.filter(i => i.companyId === openId);
  const row = (label: string, list: CompanyMember['companies'], main: boolean) => list.length > 0 && (
    <div className="is-wide">
      <small>{label}</small>
      <div className="tl-cos">
        {list.map(c => (
          <button key={c.id} type="button" className={main ? 'is-main' : undefined} aria-expanded={openId === c.id}
            onClick={() => setOpenId(v => (v === c.id ? null : c.id))}>
            <span dir="auto">{c.name}</span>
            <svg width="9" height="9" viewBox="0 0 10 10" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" style={{ transform: openId === c.id ? 'rotate(180deg)' : undefined }}><path d="M2 3.5 5 6.5 8 3.5" /></svg>
          </button>
        ))}
      </div>
      {open && list.includes(open) && (
        <div className="tl-items">
          <small>ايتمات {open.name}{shown.length > 0 && ` (${shown.length})`}</small>
          {shown.length > 0 ? <ul dir="auto">{shown.map((i, n) => <li key={n} dir="auto">{i.name}</li>)}</ul>
            : <p>{items.length ? 'لا ايتمات محددة له من هذه الشركة' : isMarketerMember(member) ? 'كل ايتمات الشركة' : 'لم تُحدَّد له ايتمات، يعمل على ايتمات مديره'}</p>}
        </div>
      )}
    </div>
  );
  if (!member.companies.length) return <span className="is-wide"><small>الشركات</small><i>بلا شركات</i></span>;
  return <>
    {row(primary.length > 1 ? 'الشركات الرئيسية' : 'الشركة الرئيسية', primary, true)}
    {row(primary.length ? 'شركات أخرى' : isMarketerMember(member) ? 'شركات يعمل عليها' : 'الشركات', others, false)}
  </>;
}

/** مدير شركة في صف «شركات وايتمات المدراء» أعلى الصفحة. */
interface ManagerRow { id: number; username: string; displayName?: string | null; companies: CompanyMember['companies']; itemCount?: number; autoBroadcast?: boolean }

const itemsLabel = (m: { role?: string; itemCount?: number; linkedRep?: ScientificRep | null }) => m.itemCount ? `${m.itemCount} ايتم`
  : m.role === 'scientific_rep' && !isMarketerMember(m) ? 'ايتمات مديره' : 'كل ايتمات شركاته';

interface AreaItem {
  id: number; name: string; parentId?: number | null;
  province?: string | null;
  subProvince?: string | null;       // الكرخ / الرصافة
  subProvinceOrder?: number | null;
}

const NO_PROVINCE = 'بلا محافظة';

/** «منطقة عمل» = القسم إن وُجد (بغداد — الكرخ) وإلا المحافظة. */
interface Region<T> { key: string; province: string; sub: string | null; subOrder: number | null; areas: T[]; }
const regionLabel = (r: { province: string; sub: string | null }) => r.sub ? `${r.province} — ${r.sub}` : r.province;
const subSort = (a: { sub: string | null; subOrder: number | null }, b: { sub: string | null; subOrder: number | null }) =>
  (a.sub ? 0 : 1) - (b.sub ? 0 : 1) || (a.subOrder ?? 999) - (b.subOrder ?? 999) || (a.sub || '').localeCompare(b.sub || '', 'ar');

/** تجميع المناطق حسب (المحافظة × القسم): المحافظة الأكبر أولاً، وداخلها الكرخ ثم الرصافة ثم بلا قسم. */
function groupByRegion<T extends AreaItem>(areas: T[]): Region<T>[] {
  const map = new Map<string, Region<T>>();
  const provCount = new Map<string, number>();
  for (const a of areas) {
    const province = a.province || NO_PROVINCE;
    const sub = a.province ? (a.subProvince || null) : null;
    const key = `${province}|${sub ?? ''}`;
    if (!map.has(key)) map.set(key, { key, province, sub, subOrder: a.subProvinceOrder ?? null, areas: [] });
    map.get(key)!.areas.push(a);
    provCount.set(province, (provCount.get(province) || 0) + 1);
  }
  return [...map.values()]
    .map(r => ({ ...r, areas: r.areas.sort((x, y) => x.name.localeCompare(y.name, 'ar')) }))
    .sort((a, b) =>
      (a.province === NO_PROVINCE ? 1 : 0) - (b.province === NO_PROVINCE ? 1 : 0)
      || (provCount.get(b.province)! - provCount.get(a.province)!)
      || a.province.localeCompare(b.province, 'ar')
      || subSort(a, b));
}
/** تجميع المناطق حسب المحافظة — الأكبر أولاً، «بلا محافظة» آخراً. */
function groupByProvince<T extends AreaItem>(areas: T[]): { province: string; areas: T[] }[] {
  const map = new Map<string, T[]>();
  for (const a of areas) {
    const k = a.province || NO_PROVINCE;
    if (!map.has(k)) map.set(k, []);
    map.get(k)!.push(a);
  }
  return [...map.entries()]
    .map(([province, list]) => ({ province, areas: list.sort((x, y) => x.name.localeCompare(y.name, 'ar')) }))
    .sort((a, b) => (a.province === NO_PROVINCE ? 1 : 0) - (b.province === NO_PROVINCE ? 1 : 0) || b.areas.length - a.areas.length);
}
interface LockedArea { name: string; reason: 'outside' | 'province'; }

const NO_AREAS_SECTION = 'بلا مناطق';
/** منطقة العمل الغالبة: أكثر قسم/محافظة فيه مناطق، و«بلا محافظة» فقط إن لم يُعرف غيرها. */
function mainRegion(areas: AreaItem[]) {
  const regions = groupByRegion(areas);
  const known = regions.filter(r => r.province !== NO_PROVINCE);
  return (known.length ? known : regions)
    .reduce<Region<AreaItem> | null>((best, r) => (!best || r.areas.length > best.areas.length ? r : best), null);
}
/** «الكرخ» / «الرصافة» / اسم المحافظة — بجانب الحساب الموقوف، فخانته بلا أقسام مناطق. */
function workPlace(m: CompanyMember) {
  const r = mainRegion(m.areas);
  if (r && r.province !== NO_PROVINCE) return r.sub || r.province;
  return m.provinces?.join('، ') || 'المنطقة غير محددة';
}
const ROLE_RANK: Record<string, number> = { supervisor: 0, team_leader: 1 };

/**
 * تصفيط الموظفين في أقسام حسب منطقة عملهم الغالبة (أكثر قسم/محافظة فيه
 * مناطق له): بغداد — الكرخ، بغداد — الرصافة، ثم بقية المحافظات، و«بلا مناطق» آخراً.
 * داخل القسم: المشرف/التيم ليدر أولاً ثم بالاسم.
 */
function memberSections<M extends { areas: AreaItem[]; role: string; username: string; displayName?: string | null }>(members: M[]) {
  type Sec = { key: string; province: string; sub: string | null; subOrder: number | null; members: M[] };
  const map = new Map<string, Sec>();
  for (const m of members) {
    // «بلا محافظة» ليست منطقة عمل بل مناطق لم يُسند لها السوبر أدمن محافظة بعد —
    // لا تُرجَّح على قسم حقيقي: مندوب بمنطقتين في الكرخ وأربع بلا محافظة مكانه تيم
    // الكرخ. يقع في «بلا محافظة» فقط إن لم تكن له أي منطقة بمحافظة معروفة.
    const main = mainRegion(m.areas);
    const key = main ? main.key : NO_AREAS_SECTION;
    if (!map.has(key)) {
      map.set(key, main
        ? { key, province: main.province, sub: main.sub, subOrder: main.subOrder, members: [] }
        : { key, province: NO_AREAS_SECTION, sub: null, subOrder: null, members: [] });
    }
    map.get(key)!.members.push(m);
  }
  const provCount = new Map<string, number>();
  for (const s of map.values()) provCount.set(s.province, (provCount.get(s.province) || 0) + s.members.length);
  const last = (p: string) => (p === NO_AREAS_SECTION ? 2 : p === NO_PROVINCE ? 1 : 0);
  return [...map.values()]
    .map(s => ({
      ...s,
      members: s.members.sort((a, b) =>
        (ROLE_RANK[a.role] ?? 9) - (ROLE_RANK[b.role] ?? 9)
        || (a.displayName || a.username).localeCompare(b.displayName || b.username, 'ar')),
    }))
    .sort((a, b) =>
      last(a.province) - last(b.province)
      || provCount.get(b.province)! - provCount.get(a.province)!
      || a.province.localeCompare(b.province, 'ar')
      || subSort(a, b));
}

const NO_COMPANY_SECTION = 'بلا شركة';
/** عرض المكتب يُظهر الميدان فقط: التيم ليدر والمندوب العلمي — لا إدارة المكتب/الشركات. */
const OFFICE_VIEW_ROLES = new Set(['team_leader', 'scientific_rep']);
/** عضو محافظة = معلَّم من فرق المحافظات، أو كل مناطقه خارج بغداد. */
const isProvinceSide = (m: { isProvinceMember?: boolean; areas: AreaItem[] }) =>
  !!m.isProvinceMember || (m.areas.length > 0 && !m.areas.some(a => a.province === 'بغداد'));
const HIER_RANK: Record<string, number> = {
  company_manager: 0, product_manager: 1, supervisor: 2, commercial_supervisor: 2,
  team_leader: 3, commercial_team_leader: 3,
};
interface MemberNode<M> { member: M; children: MemberNode<M>[]; }

/**
 * عرض المكتب: أقسام حسب الشركة (الرئيسية للموظف، وإلا أول شركة)، وداخل كل شركة
 * شجرة الهيكلية من UserManagerAssignment: مدير الشركة ← التيم ليدر ← المندوبين.
 * من لا مدير له داخل نفس الشركة يظهر في أعلى الشجرة. موظف المكتب لا يُحتسب مديراً
 * (يُعيَّن «مديراً» فقط لرؤية الزيارات — نفس منطق getCompanyOrg).
 */
function companySections<M extends { id: number; role: string; username: string; displayName?: string | null;
  companies: { id: number; name: string; isPrimary?: boolean }[]; managerIds?: number[] }>(members: M[]) {
  const homeOf = (m: M) => m.companies.find(c => c.isPrimary) ?? m.companies[0] ?? null;
  const byCompany = new Map<string, { key: string; name: string; members: M[] }>();
  for (const m of members) {
    const c = homeOf(m);
    const key = c ? String(c.id) : NO_COMPANY_SECTION;
    if (!byCompany.has(key)) byCompany.set(key, { key, name: c ? c.name : NO_COMPANY_SECTION, members: [] });
    byCompany.get(key)!.members.push(m);
  }
  const cmp = (a: M, b: M) =>
    (HIER_RANK[a.role] ?? 9) - (HIER_RANK[b.role] ?? 9)
    || (a.displayName || a.username).localeCompare(b.displayName || b.username, 'ar');

  return [...byCompany.values()]
    .map(sec => {
      const inSec = new Map(sec.members.map(m => [m.id, m]));
      const nodes = new Map(sec.members.map(m => [m.id, { member: m, children: [] } as MemberNode<M>]));
      const roots: MemberNode<M>[] = [];
      for (const m of sec.members) {
        // أعلى مدير رتبةً داخل نفس الشركة (غير موظف مكتب)
        const parent = (m.managerIds ?? [])
          .map(id => inSec.get(id))
          .filter((p): p is M => !!p && p.id !== m.id && p.role !== 'office_employee')
          .sort((a, b) => (HIER_RANK[b.role] ?? 9) - (HIER_RANK[a.role] ?? 9))[0];
        if (parent) nodes.get(parent.id)!.children.push(nodes.get(m.id)!);
        else roots.push(nodes.get(m.id)!);
      }
      // حلقة في الهيكلية (أ مدير ب وب مدير أ): من لم يُصَل إليه من الجذور يصبح جذراً
      const reached = new Set<number>();
      const walk = (n: MemberNode<M>) => { if (reached.has(n.member.id)) return; reached.add(n.member.id); n.children.forEach(walk); };
      roots.forEach(walk);
      for (const n of nodes.values()) if (!reached.has(n.member.id)) { roots.push(n); walk(n); }
      const sortTree = (list: MemberNode<M>[]) => { list.sort((a, b) => cmp(a.member, b.member)); list.forEach(n => sortTree(n.children)); };
      sortTree(roots);
      return { ...sec, roots };
    })
    .sort((a, b) =>
      (a.key === NO_COMPANY_SECTION ? 1 : 0) - (b.key === NO_COMPANY_SECTION ? 1 : 0)
      || b.members.length - a.members.length
      || a.name.localeCompare(b.name, 'ar'));
}

const ALL_ROLES: { value: string; label: string }[] = [
  { value: 'user',                   label: '👤 مستخدم' },
  { value: 'scientific_rep',         label: '🔬 مندوب علمي' },
  { value: 'team_leader',            label: '🎯 قائد فريق' },
  { value: 'supervisor',             label: '🔷 مشرف' },
  { value: 'product_manager',        label: '📦 مدير منتج' },
  { value: 'company_manager',        label: '🏭 مدير شركة' },
  { value: 'office_manager',         label: '🏢 مدير مكتب' },
  { value: 'commercial_rep',         label: '💼 مندوب تجاري' },
  { value: 'commercial_team_leader', label: '💼 قائد فريق تجاري' },
  { value: 'commercial_supervisor',  label: '💼 مشرف تجاري' },
  { value: 'manager',                label: '🛡️ مدير الفريق' },
  { value: 'admin',                  label: '👑 مدير النظام' },
];

type ModalType = 'add' | 'edit' | 'password' | null;

export default function UsersPage() {
  const { user: currentUser, token, hasFeature } = useAuth();
  const { t } = useLanguage();
  const authH = () => ({ Authorization: `Bearer ${token}` });
  // مدير الشركة و HR المكتب: عرض أعضاء الفريق + تعديل مناطقهم ضمن نطاقهم (company-members)
  // مدير المكتب / موظف المكتب / HR: نفس القائمة لكن مصفوفة حسب الشركة ← التيم ليدر ← المندوبين
  const isMobile = useIsMobile();
  const isOfficeView = currentUser?.role === 'office_manager' || currentUser?.role === 'office_employee' || currentUser?.role === 'office_hr';
  // التيم ليدر: مندوبوه فقط بتفاصيلهم، بلا تعديل
  const isTeamLeadView = currentUser?.role === 'team_leader';
  // حالة الدخول والموقع لكل عضو
  // (أُخفيت عن مدير الشركة 2026-12-31 بطلب المستخدم، ومكانها زرّا دوفايد/ميركاتو)
  const showUsage = isTeamLeadView;
  const showLinks = currentUser?.role === 'company_manager';
  const denseRows = showUsage || showLinks;
  const isLinkable = (m: CompanyMember) => m.isActive && (m.role === 'scientific_rep' || m.role === 'team_leader');
  const { usage: teamUsage, failed: teamUsageFailed } = useTeamUsage(token, showUsage);
  const [unlinkedOnly, setUnlinkedOnly] = useState<ExtSource | null>(null);
  const [usageFilter, setUsageFilter] = useState<UsageFilter | null>(null);
  const isCompanyManager = currentUser?.role === 'company_manager' || isOfficeView || isTeamLeadView;
  // رقم/اسما دوفايد وميركاتو: موظفو المكتب، ومدير الشركة لمندوبيه (الخادم يفرض النطاق — canLinkRepIdentity)
  const canEditExternal = isOfficeView || currentUser?.role === 'company_manager' || currentUser?.role === 'team_leader';
  // إنشاء مندوب/مسوّق من إدارة المكتب — ميزة اشتراك يفعّلها السوبر أدمن (users_create)
  // ومدير مسوقي المحافظات: صلاحية منصبه (يقررها الخادم)، لمسوقيه فقط
  const [canManageMarketers, setCanManageMarketers] = useState(false);
  const [workMember, setWorkMember] = useState<CompanyMember | null>(null);
  // شركات وايتمات أي حساب + تعميم شركات وايتمات المدير على تيمه
  const [scopeUser, setScopeUser] = useState<{ id: number; name: string; auto?: boolean } | null>(null);
  const [broadcastId, setBroadcastId] = useState<number | null>(null);
  const [selfManager, setSelfManager] = useState<ManagerRow | null>(null);
  const [managersOpen, setManagersOpen] = useState(false);
  // «تعميم تلقائي»: كل تعديل على شركات/ايتمات المدير ينتقل لتيمه حتى يُطفأ
  const [autoBusyId, setAutoBusyId] = useState<number | null>(null);
  const [autoNote, setAutoNote] = useState<{ id: number; text: string; bad?: boolean } | null>(null);
  const canCreateUsers = (isOfficeView && hasFeature('users_create')) || canManageMarketers;
  const [createOpen, setCreateOpen] = useState(false);

  const [users, setUsers]     = useState<User[]>([]);
  const [sciReps, setSciReps] = useState<ScientificRep[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError]     = useState('');
  const [modal, setModal]     = useState<ModalType>(null);
  const [selected, setSelected] = useState<User | null>(null);
  const [saving, setSaving]   = useState(false);

  // Company manager: company members view
  const [companyMembers, setCompanyMembers]       = useState<CompanyMember[]>([]);
  const linkableIds = useMemo(() => (showLinks ? companyMembers.filter(isLinkable).map(m => m.id) : []), [companyMembers, showLinks]); // eslint-disable-line react-hooks/exhaustive-deps
  const extLinks = useExternalRepLinks('userIds', linkableIds, showLinks);
  const [membersLoading, setMembersLoading]       = useState(true);
  const [membersError, setMembersError]           = useState('');
  const [canEditMembers, setCanEditMembers]       = useState(true);
  // مدير الشركة: التيم ليدرية تحته — يعيّن منهم تيم ليدر للمندوب (يُحفظ كمدير للمندوب عند السوبر أدمن)
  const [teamLeaders, setTeamLeaders]             = useState<{ id: number; name: string }[]>([]);
  const [tlSavingId, setTlSavingId]               = useState<number | null>(null);
  const [onlyProvince, setOnlyProvince]           = useProvinceRepScope('users');
  // عرض المكتب: العلميين / المسوقين / الكل — تفضيل عرض يُحفظ في المتصفح
  const [kindFilter, setKindFilterState]          = useState<KindFilter>(() => {
    try { const v = localStorage.getItem(KIND_FILTER_KEY); return v === 'scientific' || v === 'marketer' ? v : 'all'; }
    catch { return 'all'; }
  });
  const setKindFilter = (v: KindFilter) => {
    setKindFilterState(v);
    try { localStorage.setItem(KIND_FILTER_KEY, v); } catch { /* تفضيل اختياري */ }
  };
  const [areasModalMember, setAreasModalMember]   = useState<CompanyMember | null>(null);
  // تعديل اسم الموظف + تفعيل/تعطيل حسابه (PATCH /api/company-members/:id)
  const [accountMember, setAccountMember]         = useState<CompanyMember | null>(null);
  const [accName, setAccName]                     = useState('');
  const [accExt, setAccExt]                       = useState<ExternalIdentity>({});
  const [accAuto, setAccAuto]                     = useState<AutoIdentity | null>(null); // أسماؤه في الملفات
  const [accActive, setAccActive]                 = useState(true);
  const [accSaving, setAccSaving]                 = useState(false);
  // مع التعطيل: إعلام السوبر أدمن بطلب حذف الحساب نهائياً
  const [accDeleteReq, setAccDeleteReq]           = useState(false);
  // بداية احتساب المبيعات (null = ليس حساب مندوب / لم يُحمَّل) + سؤال «نفس المندوب أم جديد؟» عند تغيير الاسم
  const [accSalesFrom, setAccSalesFrom]           = useState<string | null>(null);
  const [accSalesFromOrig, setAccSalesFromOrig]   = useState<string | null>(null);
  const [renameAsk, setRenameAsk]                 = useState<{ oldName: string; newName: string } | null>(null);

  // Back button: close open modals in priority order
  useBackHandler([
    [createOpen,                () => setCreateOpen(false)],
    [scopeUser !== null,        () => setScopeUser(null)],
    [broadcastId !== null,      () => setBroadcastId(null)],
    [accountMember !== null,    () => setAccountMember(null)],
    [areasModalMember !== null, () => setAreasModalMember(null)],
    [modal !== null,            () => setModal(null)],
  ]);
  const [allAreas, setAllAreas]                   = useState<AreaItem[]>([]);
  const [selectedAreaIds, setSelectedAreaIds]     = useState<Set<number>>(new Set());
  const [areasLoading, setAreasLoading]           = useState(false);
  const [areasSaving, setAreasSaving]             = useState(false);
  const [lockedAreas, setLockedAreas]             = useState<LockedArea[]>([]);
  // مناطق داخلة عبر تعيين محافظة/قسم — محدَّدة وقابلة للتعديل، تُعلَّم بـ🗺️
  const [provinceAreaIds, setProvinceAreaIds]     = useState<Set<number>>(new Set());
  const areaTree = useMemo(() => areaTreeInfo(allAreas), [allAreas]);
  const areaFold = useAreaFold(areasModalMember?.id);
  // المؤشَّر عند الفتح — تنبيه «عند مندوب آخر» لما يُضاف بعده فقط
  const [initialAreaIds, setInitialAreaIds]       = useState<Set<number>>(new Set());
  const areaCov = useAreaCoverage(areasModalMember ? `/api/company-members/${areasModalMember.id}/area-coverage` : null, authH);
  const uncoveredAreas = useMemo(() => uncoveredAreaIds(areaCov, allAreas, selectedAreaIds), [areaCov, allAreas, selectedAreaIds]);
  const [scopeIsEmpty, setScopeIsEmpty]           = useState(false);
  const [areaSearch, setAreaSearch]               = useState('');
  const areaSearchRef = useRef<HTMLInputElement>(null);
  const [openProvinces, setOpenProvinces]         = useState<Set<string>>(new Set());
  const [expandedMembers, setExpandedMembers]     = useState<Set<number>>(new Set());
  const [memberSearch, setMemberSearch]           = useState('');
  const [stoppedOpen, setStoppedOpen]             = useState(false);

  // Form fields
  const [fUsername,     setFUsername]     = useState('');
  const [fPassword,     setFPassword]     = useState('');
  const [fRole,         setFRole]         = useState<string>('user');
  const [fIsActive,     setFIsActive]     = useState(true);
  const [membersNoOffice, setMembersNoOffice] = useState(false);
  const [fLinkedRepId,  setFLinkedRepId]  = useState<number | ''>('');
  const [fNewPass,      setFNewPass]      = useState('');
  const [fConfirm,      setFConfirm]      = useState('');

  const load = useCallback(async () => {
    if (isCompanyManager) {
      setMembersLoading(true);
      setMembersError('');
      try {
        const r = await fetch('/api/company-members', { headers: authH() });
        const j = await r.json();
        if (!r.ok) throw new Error(j.error || 'فشل تحميل أعضاء الشركة');
        setCompanyMembers(j.data ?? []);
        setTeamLeaders(Array.isArray(j.teamLeaders) ? j.teamLeaders : []);
        setCanEditMembers(j.canEdit !== false);
        setCanManageMarketers(j.canManageMarketers === true);
        setSelfManager(j.self ?? null);
        setMembersNoOffice(j.reason === 'no_office');
      } catch (err: any) { setMembersError(err.message || 'فشل تحميل أعضاء الشركة'); }
      finally { setMembersLoading(false); }
      return;
    }
    setLoading(true);
    setError('');
    try {
      const [ur, rr] = await Promise.all([
        fetch('/api/admin/users', { headers: authH() }),
        fetch('/api/scientific-reps', { headers: authH() }),
      ]);
      const uj = await ur.json();
      const rj = await rr.json();
      if (!ur.ok) throw new Error(uj.error || 'فشل تحميل المستخدمين');
      setUsers(Array.isArray(uj.data) ? uj.data : []);
      const repsArr = Array.isArray(rj) ? rj : Array.isArray(rj?.data) ? rj.data : [];
      setSciReps(repsArr.map((r: any) => ({ id: r.id, name: r.name })));
    } catch (err: any) { setError(err.message || 'فشل تحميل المستخدمين'); }
    finally   { setLoading(false); }
  }, [isCompanyManager]);

  useEffect(() => { load(); }, [load]);

  // AI assistant page-action listener
  useEffect(() => {
    const handler = (e: Event) => {
      const { action } = (e as CustomEvent).detail || {};
      if (action === 'open-add-user') {
        setFUsername(''); setFPassword(''); setFRole('scientific_rep'); setFIsActive(true); setFLinkedRepId('');
        setSelected(null);
        setModal('add');
      }
    };
    window.addEventListener('ai-page-action', handler);
    const pending = (window as any).__aiPendingAction;
    if (pending) { (window as any).__aiPendingAction = null; handler(new CustomEvent('ai-page-action', { detail: pending })); }
    return () => window.removeEventListener('ai-page-action', handler);
  }, []);

  const openAdd = () => {
    setFUsername(''); setFPassword(''); setFRole('scientific_rep'); setFIsActive(true); setFLinkedRepId('');
    setSelected(null);
    setModal('add');
  };

  const openEdit = (u: User) => {
    setSelected(u);
    setFUsername(u.username);
    setFRole(u.role);
    setFIsActive(u.isActive);
    setFLinkedRepId(u.linkedRepId ?? '');
    setFPassword('');
    setModal('edit');
  };

  const openChangePassword = (u: User) => {
    setSelected(u);
    setFNewPass(''); setFConfirm('');
    setModal('password');
  };

  const saveUser = async () => {
    if (!fUsername.trim()) return setError('اسم المستخدم مطلوب.');
    if (modal === 'add' && (!fPassword || fPassword.length < 6)) return setError('كلمة المرور يجب أن تكون 6 أحرف على الأقل.');
    setSaving(true);
    try {
      const body: any = {
        username: fUsername.trim(),
        role: fRole,
        isActive: fIsActive,
        linkedRepId: (fRole === 'user' || fRole === 'scientific_rep') && fLinkedRepId !== '' ? fLinkedRepId : null,
      };
      if (modal === 'add') body.password = fPassword;

      const url    = modal === 'add' ? '/api/admin/users' : `/api/admin/users/${selected!.id}`;
      const method = modal === 'add' ? 'POST' : 'PATCH';
      const r      = await fetch(url, { method, headers: { 'Content-Type': 'application/json', ...authH() }, body: JSON.stringify(body) });
      const j      = await r.json();
      if (!r.ok) throw new Error(j.error || 'فشل الحفظ');
      setModal(null);
      load();
    } catch (err: any) { setError(err.message); }
    finally { setSaving(false); }
  };

  const savePassword = async () => {
    if (!fNewPass || fNewPass.length < 6) return setError('كلمة المرور يجب أن تكون 6 أحرف على الأقل.');
    if (fNewPass !== fConfirm) return setError('كلمات المرور غير متطابقة.');
    setSaving(true);
    try {
      const r = await fetch(`/api/admin/users/${selected!.id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json', ...authH() },
        body: JSON.stringify({ password: fNewPass }),
      });
      const j = await r.json();
      if (!r.ok) throw new Error(j.error || 'فشل تغيير كلمة المرور');
      setModal(null);
    } catch (err: any) { setError(err.message); }
    finally { setSaving(false); }
  };

  const deleteUser = async (id: number) => {
    if (!confirm('هل أنت متأكد من حذف هذا المستخدم وجميع بياناته؟')) return;
    let r = await fetch(`/api/admin/users/${id}`, { method: 'DELETE', headers: authH() });
    // If the user has activity data that blocks a normal delete, offer a force delete.
    if (r.status === 409) {
      const j = await r.json().catch(() => ({}));
      if (j.code === 'HAS_DEPENDENCIES') {
        const ok = confirm(
          'لهذا المستخدم بيانات مرتبطة (بلان يومي، فواتير تجارية، كشوفات استحصال، إعجابات/تعليقات على الزيارات).\n\n' +
          '⚠️ الحذف النهائي سيحذف هذه البيانات نهائياً ولا يمكن التراجع.\n' +
          '(المبيعات والملفات والكيانات المشتركة — الأطباء/الصيدليات/الايتمات/المناطق — تبقى في النظام دون نسبتها له.)\n\n' +
          'هل تريد الحذف النهائي مع كل بياناته؟'
        );
        if (!ok) return;
        r = await fetch(`/api/admin/users/${id}?force=1`, { method: 'DELETE', headers: authH() });
      }
    }
    if (!r.ok) {
      const j = await r.json().catch(() => ({}));
      setError(j.error || 'فشل الحذف');
      return;
    }
    load();
  };

  const formatDate = (d: string) => new Date(d).toLocaleDateString('ar-SA');

  const ROLE_LABELS: Record<string, string> = {
    scientific_rep: '🔬 مندوب علمي', team_leader: '🎯 قائد فريق', supervisor: '🔷 مشرف',
    product_manager: '📦 مدير منتج', company_manager: '🏭 مدير شركة',
    office_manager: '🏢 مدير مكتب', commercial_rep: '💼 مندوب تجاري',
    commercial_team_leader: '💼 قائد تجاري', commercial_supervisor: '💼 مشرف تجاري',
    manager: '🛡️ مدير', admin: '👑 أدمن', user: '👤 مستخدم',
  };

  const openAreasModal = async (member: CompanyMember) => {
    setAreasModalMember(member);
    setSelectedAreaIds(new Set());
    setAllAreas([]);
    setLockedAreas([]);
    setProvinceAreaIds(new Set());
    setScopeIsEmpty(false);
    setAreaSearch('');
    setAreasLoading(true);
    try {
      const r = await fetch(`/api/company-members/${member.id}/areas`, { headers: authH() });
      const j = await r.json();
      if (r.ok) {
        const opts: AreaItem[] = j.allAreas ?? [];
        const sel = expandAreaIds(j.assignedAreaIds ?? [], opts);
        setAllAreas(opts);
        setSelectedAreaIds(sel);
        setInitialAreaIds(sel);
        // افتح فقط المحافظات التي فيها مناطق محددة؛ إن كانت محافظة واحدة افتحها
        const groups = groupByProvince(opts);
        const open = new Set(groups.filter(g => g.areas.some(a => sel.has(a.id))).map(g => g.province));
        if (groups.length === 1) open.add(groups[0].province);
        setOpenProvinces(open);
        setLockedAreas(j.lockedAreas ?? []);
        setProvinceAreaIds(new Set<number>(j.provinceAreaIds ?? []));
        setScopeIsEmpty(!!j.scopeIsEmpty);
      } else {
        alert(j.error || 'فشل تحميل المناطق');
        setAreasModalMember(null);
      }
    } catch { /* keep existing */ }
    finally { setAreasLoading(false); }
  };

  const saveAreas = async () => {
    if (!areasModalMember) return;
    setAreasSaving(true);
    try {
      const r = await fetch(`/api/company-members/${areasModalMember.id}/areas`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json', ...authH() },
        body: JSON.stringify({ areaIds: [...selectedAreaIds] }),
      });
      const j = await r.json();
      if (!r.ok) throw new Error(j.error || 'فشل حفظ المناطق');
      // Update member's areas locally
      setCompanyMembers(prev => prev.map(m =>
        m.id === areasModalMember.id ? { ...m, areas: j.areas ?? [] } : m
      ));
      setAreasModalMember(null);
      window.dispatchEvent(new Event('areas-changed'));
    } catch (err: any) { alert(err.message || 'فشل حفظ المناطق'); }
    finally { setAreasSaving(false); }
  };

  const openAccountModal = (member: CompanyMember) => {
    setAccAuto(null);
    setAccountMember(member);
    setAccName(member.displayName || member.username);
    setAccExt({ dofiedRepId: member.dofiedRepId ?? '', dofiedName: member.dofiedName ?? '', mercatoName: member.mercatoName ?? '' });
    setAccActive(member.isActive);
    setAccDeleteReq(false);
    setAccSalesFrom(null); setAccSalesFromOrig(null); setRenameAsk(null);
  };

  const saveAccount = async (choice?: RenameChoice) => {
    if (!accountMember) return;
    const name = accName.replace(/\s+/g, ' ').trim();
    if (!name) return alert('الاسم لا يمكن أن يكون فارغاً.');
    const oldName = accountMember.displayName || accountMember.username;
    // حساب مندوب تغيّر اسمه: نسأل أولاً — نفس المندوب أم مندوب جديد استلم الحساب؟
    if (!choice && name !== oldName && accSalesFromOrig !== null) { setRenameAsk({ oldName, newName: name }); return; }
    setRenameAsk(null);
    if (!accActive && accountMember.isActive &&
        !confirm(`تعطيل حساب «${name}»؟\nلن يستطيع تسجيل الدخول، ويُسجَّل خروجه خلال دقيقة إن كان متصلاً.`)) return;
    setAccSaving(true);
    const { externalShown, ...extChanged } = canEditExternal ? externalIdentityDiff(accExt, accountMember, accAuto) : {};
    try {
      const r = await fetch(`/api/company-members/${accountMember.id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json', ...authH() },
        body: JSON.stringify({
          displayName: name, isActive: accActive,
          ...(!accActive && accDeleteReq ? { requestDelete: true } : {}),
          ...(choice ? { renameMode: choice.mode, renameFrom: choice.from } : {}),
          ...(accSalesFrom !== null && accSalesFrom !== accSalesFromOrig ? { salesFrom: accSalesFrom } : {}),
          ...extChanged, ...(externalShown ? { externalShown } : {}),
        }),
      });
      const j = await r.json();
      if (!r.ok) throw new Error(j.error || 'فشل حفظ الحساب');
      setCompanyMembers(prev => prev.map(m =>
        m.id === accountMember.id
          ? { ...m, displayName: j.data?.displayName ?? name, isActive: j.data?.isActive ?? accActive, username: j.data?.username ?? m.username, ...(j.data?.dofiedName !== undefined ? { dofiedRepId: j.data.dofiedRepId, dofiedName: j.data.dofiedName, mercatoName: j.data.mercatoName } : Object.fromEntries(Object.entries(extChanged).map(([k, v]) => [k, v || null]))) }
          : m
      ));
      if (j.data?.username && j.data.username !== accountMember.username) alert(`تم الحفظ. اسم الدخول صار «${j.data.username}» وكلمة المرور لم تتغيّر.`);
      if (showLinks) extLinks.reload();
      setAccountMember(null);
    } catch (err: any) { alert(err.message || 'فشل حفظ الحساب'); }
    finally { setAccSaving(false); }
  };

  const assignTeamLeader = async (member: CompanyMember, teamLeaderId: number) => {
    const tl = teamLeaders.find(t => t.id === teamLeaderId);
    if (!tl || !confirm(`تعيين «${tl.name}» تيم ليدر لـ«${member.displayName || member.username}»؟\nيُحفظ عند السوبر أدمن ويُعتمد في كل الصفحات.`)) return;
    setTlSavingId(member.id);
    try {
      const r = await fetch(`/api/company-members/${member.id}/team-leader`, {
        method: 'PUT', headers: { 'Content-Type': 'application/json', ...authH() },
        body: JSON.stringify({ teamLeaderId }),
      });
      const j = await r.json();
      if (!r.ok) throw new Error(j.error || 'فشل تعيين التيم ليدر');
      setCompanyMembers(prev => prev.map(m => m.id === member.id
        ? { ...m, managerIds: j.managerIds ?? [teamLeaderId], unassigned: false, teamLeader: { id: tl.id, name: tl.name } } : m));
    } catch (err: any) { alert(err.message || 'فشل تعيين التيم ليدر'); }
    finally { setTlSavingId(null); }
  };
  // زر «تعيين تيم ليدر» لمندوبي بغداد فقط: مندوب المحافظة يأخذ تيم ليدر محافظته من السوبر أدمن.
  // مندوب جديد بلا مناطق بعد يبقى له الزر ما لم يكن في فريق محافظة.
  const needsTL = (m: CompanyMember) => canAssignTL(m) && !m.teamLeader
    && (m.areas.length ? m.areas.some(a => a.province === 'بغداد') : !m.isProvinceMember);
  const canAssignTL = (m: CompanyMember) => currentUser?.role === 'company_manager' && canEditMembers
    && (m.role === 'scientific_rep' || m.role === 'commercial_rep') && !isMarketerMember(m);

  // عرض المكتب: التيم ليدر + المندوبون العلميون فقط، بغداد افتراضياً و«مندوبي المحافظات» بالزر
  const officeFieldMembers = companyMembers
    .filter(m => OFFICE_VIEW_ROLES.has(m.role))
    .map(m => ({ ...m, isProvinceMember: isProvinceSide(m) }));
  const scopeMembers = officeFieldMembers.filter(m => m.isProvinceMember === onlyProvince);
  const activeScope = scopeMembers.filter(m => m.isActive); // الموقوفون في خانتهم أسفل القائمة، خارج العدّ
  const kindCounts = {
    all: activeScope.length,
    scientific: activeScope.filter(m => !isMarketerMember(m)).length,
    marketer: activeScope.filter(isMarketerMember).length,
  };
  const visibleMembers = isOfficeView
    ? scopeMembers.filter(m => kindFilter === 'all' || (kindFilter === 'marketer') === isMarketerMember(m))
    : companyMembers;

  // ── Company Manager View ─────────────────────────────────────
  if (isCompanyManager) {
    const headerButtons = (
      <>
        {canCreateUsers && (
          <button onClick={() => setCreateOpen(true)} style={{ fontSize: 11.5, fontWeight: 700, padding: '4px 10px', background: '#0f172a', color: '#fff', border: 'none', borderRadius: 7, cursor: 'pointer', whiteSpace: 'nowrap' }}>{isMobile ? '＋ إضافة' : canManageMarketers ? '＋ إضافة مسوّق' : '＋ إضافة مستخدم'}</button>
        )}
        <button onClick={load} title="تحديث" aria-label="تحديث" style={{ fontSize: isMobile ? 11.5 : 11, padding: isMobile ? '4px 10px' : '2px 8px', background: '#f1f5f9', border: '1px solid #e2e8f0', borderRadius: 7, cursor: 'pointer' }}>{isMobile ? '🔄' : '🔄 تحديث'}</button>
      </>
    );
    const patchManager = (id: number, v: Partial<ManagerRow>) => {
      setCompanyMembers(prev => prev.map(m => m.id === id ? { ...m, ...v } : m));
      setSelfManager(prev => prev && prev.id === id ? { ...prev, ...v } : prev);
    };
    const showAuto = (id: number, a: AutoResult) => setAutoNote(
      a.error ? { id, bad: true, text: `لم يكتمل التعميم على التيم: ${a.error}` }
        : a.failed.length ? { id, bad: true, text: `تعمّم على ${a.updated}، ولم يُحفظ لهؤلاء: ${a.failed.join('، ')}. اضغط «تعميم على التيم» لإعادة المحاولة.` }
        : { id, text: a.updated ? `تعمّم على ${a.updated} من التيم.` : 'كل التيم مطابق لشركات وايتمات المدير.' });
    const toggleAuto = async (m: ManagerRow) => {
      const enabled = !m.autoBroadcast;
      setAutoBusyId(m.id); setAutoNote(null);
      try {
        if (enabled) {
          // التشغيل يكتب فوق شركات وايتمات التيم: نعرض كم واحداً سيتغيّر قبل التنفيذ
          const p = await fetch(`/api/company-members/${m.id}/broadcast`, { headers: authH() });
          const pj = await p.json().catch(() => ({}));
          if (!p.ok) throw new Error(pj.error || 'تعذّر تحميل التيم');
          const n = (pj.targets ?? []).filter((t: { changed: boolean }) => t.changed).length;
          if (!confirm(`تشغيل التعميم التلقائي؟\n\n${n ? `سيأخذ ${n} من التيم شركات وايتمات المدير الآن بدل ما عندهم.` : 'كل التيم مطابق الآن.'}\nوبعدها ينتقل كل تعديل للتيم كله تلقائياً حتى تطفئه.`)) return;
        }
        const r = await fetch(`/api/company-members/${m.id}/auto-broadcast`, {
          method: 'PUT', headers: { ...authH(), 'Content-Type': 'application/json' }, body: JSON.stringify({ enabled }),
        });
        const j = await r.json().catch(() => ({}));
        if (!r.ok) throw new Error(j.error || 'تعذّر الحفظ');
        patchManager(m.id, { autoBroadcast: j.enabled });
        if (j.auto) {
          showAuto(m.id, j.auto);
          if (j.auto.updated) { window.dispatchEvent(new CustomEvent('report-data-changed')); load(); }
        }
      } catch (e: any) { setAutoNote({ id: m.id, bad: true, text: e.message || 'تعذّر الاتصال بالخادم' }); }
      finally { setAutoBusyId(null); }
    };
    // مدير الشركة: صفّه هو. المكتب: كل مدراء الشركات (قائمتهم مطوية، لا يظهرون بين المندوبين)
    const managerRows: ManagerRow[] = isOfficeView
      ? companyMembers.filter(m => m.role === 'company_manager' && m.isActive)
          .sort((a, b) => (a.displayName || a.username).localeCompare(b.displayName || b.username, 'ar'))
      : selfManager ? [selfManager] : [];
    const showManagers = !isOfficeView || managersOpen;
    const managersCard = managerRows.length > 0 && canEditMembers && !membersLoading && (
      <div className="umgr">
        {isOfficeView && (
          <button type="button" className="umgr-toggle" aria-expanded={managersOpen} onClick={() => setManagersOpen(o => !o)}>
            <span>شركات وايتمات المدراء</span><small>{managerRows.length} مدير {managersOpen ? '▴' : '▾'}</small>
          </button>
        )}
        {showManagers && managerRows.map(m => {
          const name = m.displayName || m.username;
          return (
            <div key={m.id} className="umgr-row">
              <div className="umgr-txt">
                <b>{isOfficeView ? name : 'شركاتي وايتماتي'}</b>
                <span>{m.companies.length ? m.companies.map(c => c.name).join('، ') : 'بلا شركات'}</span>
                <span>{itemsLabel(m)}</span>
              </div>
              <div className="umgr-acts">
                <button type="button" onClick={() => setScopeUser({ id: m.id, name, auto: m.autoBroadcast })}>تعديل</button>
                <div className={`umgr-cast${m.autoBroadcast ? ' is-on' : ''}`}>
                  <button type="button" className="is-main" onClick={() => setBroadcastId(m.id)}>تعميم على التيم</button>
                  <button type="button" className="umgr-switch" role="switch" aria-checked={!!m.autoBroadcast} aria-label="تعميم تلقائي مع كل تعديل"
                    title={m.autoBroadcast ? 'التعميم التلقائي يعمل: كل تعديل ينتقل للتيم. اضغط لإطفائه' : 'تشغيل التعميم التلقائي مع كل تعديل'}
                    disabled={autoBusyId !== null} onClick={() => toggleAuto(m)}>
                    <span>{autoBusyId === m.id ? '...' : m.autoBroadcast ? 'تلقائي' : 'مطفأ'}</span><i aria-hidden="true" />
                  </button>
                </div>
              </div>
              {autoNote?.id === m.id && <div className={`umgr-note${autoNote.bad ? ' is-bad' : ''}`} role="status">{autoNote.text}</div>}
            </div>
          );
        })}
      </div>
    );
    return (
      <div className="page" style={isMobile ? undefined : { paddingTop: 8 }}>
        {!isMobile && <div className="page-header" style={{ justifyContent: 'flex-end', gap: 6, marginBottom: 6 }}>{headerButtons}</div>}

        {createOpen && (
          <Suspense fallback={null}>
            <OfficeNewUserModal token={token} onClose={() => setCreateOpen(false)} onCreated={load} />
          </Suspense>
        )}

        {workMember && (
          <Suspense fallback={null}>
            <MarketerWorkModal token={token} userId={workMember.id} name={workMember.displayName || workMember.username}
              onClose={() => setWorkMember(null)}
              onSaved={(companies, itemCount) => { setCompanyMembers(prev => prev.map(m => m.id === workMember.id ? { ...m, companies, itemCount } : m)); setWorkMember(null); }} />
          </Suspense>
        )}

        {scopeUser && (
          <Suspense fallback={null}>
            <MemberScopeModal token={token} userId={scopeUser.id} name={scopeUser.name} autoBroadcast={scopeUser.auto} onClose={() => setScopeUser(null)}
              onSaved={(v, auto) => {
                setCompanyMembers(prev => prev.map(m => m.id === scopeUser.id ? { ...m, ...v } : m));
                setSelfManager(prev => prev && prev.id === scopeUser.id ? { ...prev, ...v } : prev);
                setAutoNote(null);
                if (auto) { showAuto(scopeUser.id, auto); if (auto.updated) load(); }
                setScopeUser(null);
              }} />
          </Suspense>
        )}
        {broadcastId !== null && (
          <Suspense fallback={null}>
            <ScopeBroadcastModal token={token} managerId={broadcastId} onClose={() => setBroadcastId(null)} onDone={load} />
          </Suspense>
        )}

        {membersError && <div className="alert alert--error">{membersError}</div>}
        {managersCard}

        {membersLoading ? (
          <div className="loading-spinner">جاري التحميل...</div>
        ) : companyMembers.length === 0 ? (
          <div style={{ textAlign: 'center', padding: '40px 20px', color: '#94a3b8' }}>
            {isMobile && <div style={{ display: 'flex', justifyContent: 'center', gap: 6, marginBottom: 20 }}>{headerButtons}</div>}
            <div style={{ fontSize: 40, marginBottom: 12 }}>👥</div>
            {membersNoOffice ? (<>
              <p>حسابك غير مربوط بمكتب، لذلك لا تظهر الشركات والمندوبون</p>
              <p style={{ fontSize: 12, marginTop: 4 }}>يحدّد السوبر أدمن «المكتب» في بيانات حسابك فتظهر كل شركات المكتب تلقائياً</p>
            </>) : (<>
              <p>لا يوجد موظفون تابعون لك حتى الآن</p>
              <p style={{ fontSize: 12, marginTop: 4 }}>يربط السوبر أدمن الموظفين بك من تبويب «المدراء» في حساباتهم</p>
            </>)}
          </div>
        ) : (
          <>
            <div style={{ display: 'flex', alignItems: 'center', gap: isMobile ? 6 : 10, marginBottom: isMobile ? 10 : 12, flexWrap: 'wrap' }}>
              <input
                value={memberSearch}
                onChange={e => setMemberSearch(e.target.value)}
                placeholder={isOfficeView ? "🔍 بحث باسم الموظف أو الشركة أو المنطقة..." : "🔍 بحث باسم الموظف أو المنطقة..."}
                style={{ flex: isMobile ? '1 1 150px' : '1 1 220px', minWidth: 0, padding: '5px 10px', border: '1px solid #e2e8f0', borderRadius: 8, fontSize: 12 }}
              />
              {isMobile && headerButtons}
              {isOfficeView && <KindFilterSwitch value={kindFilter} onChange={setKindFilter} counts={kindCounts} />}
              {isOfficeView && <ProvinceScopeSwitch compact reps={officeFieldMembers.filter(m => m.isActive)} value={onlyProvince} onChange={setOnlyProvince} />}
              {!(isMobile && isOfficeView) && <span style={{ fontSize: 12, color: '#64748b' }}>{visibleMembers.filter(m => m.isActive).length} موظف</span>}
            </div>
            {showUsage && teamUsage && <UsageFilterBar usage={teamUsage} ids={companyMembers.filter(m => m.isActive).map(m => m.id)} value={usageFilter} onChange={setUsageFilter} />}
            {showLinks && <ExternalLinkFilter links={extLinks} ids={linkableIds} value={unlinkedOnly} onChange={setUnlinkedOnly} />}
            {teamUsageFailed && <p className="tu-note">تعذّر جلب حالة الدخول والموقع، تُعاد المحاولة تلقائياً.</p>}
            {(() => {
              const q = memberSearch.trim();
              const matched = visibleMembers.filter(m =>
                !q || (m.displayName || '').includes(q) || m.username.includes(q) || m.areas.some(a => a.name.includes(q))
                || m.companies.some(c => c.name.includes(q)));
              const filtered = matched.filter(m => m.isActive);
              const stopped = matched.filter(m => !m.isActive)
                .sort((a, b) => (a.displayName || a.username).localeCompare(b.displayName || b.username, 'ar'));

              // صف موظف واحد — depth = مستوى التداخل في شجرة الشركة (عرض المكتب)
              const renderMember = (member: CompanyMember, idx: number, depth = 0, childCount = 0) => {
                const name = member.displayName || member.username;
                const groups = groupByRegion(member.areas);
                const expanded = expandedMembers.has(member.id);
                const toggle = () => setExpandedMembers(prev => {
                  const next = new Set(prev);
                  if (next.has(member.id)) next.delete(member.id); else next.add(member.id);
                  return next;
                });
                const isLead = childCount > 0;
                const roleLabel = (isMarketerMember(member) && MARKETER_ROLE_LABELS[member.role])
                            || (member.isProvinceLeader && member.role === 'team_leader' && `🎯 قائد فريق محافظة${member.provinces?.length ? ' ' + member.provinces.join('، ') : ''}`)
                            || ROLE_LABELS[member.role] || member.role;
                // «مندوب علمي» هو الأصل عند التيم ليدر ومدير الشركة: لا نكرره في كل سطر
                const place = member.isActive ? null : <span className="um-place">{workPlace(member)}</span>;
                const plainRep = denseRows && member.role === 'scientific_rep' && !isMarketerMember(member) && !isLead;
                const noLeader = needsTL(member) && !teamLeaders.some(t => member.managerIds?.includes(t.id));
                // ملخّص: عدد المناطق + توزيعها على المحافظات
                const summary = (
                      <div style={{ flex: 1, minWidth: 0, display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                        {!isMobile && isMarketerMember(member) && member.companies.length > 0 && (
                          <span title={'شركات يعمل عليها (لا ينتمي لها):\n' + member.companies.map(c => c.name).join('\n')}
                            style={{ fontSize: 11, fontWeight: 700, color: '#92400e', background: '#fef3c7', padding: '3px 8px', borderRadius: 12, cursor: 'help' }}>
                            🏢 يعمل على {member.companies.length} شركة
                          </span>
                        )}
                        {/* عرض المحافظات: الأقسام بالمحافظة، فشركة المندوب العلمي تظهر بجانبه (قائد المحافظة لا شركة له) */}
                        {isOfficeView && onlyProvince && !isMarketerMember(member) && !member.isProvinceLeader && member.companies.length > 0 && (() => {
                          // تيمه من فرق المحافظات (المشترك: «deva + osel»)، وإلا شركاته الرئيسية
                          const primary = member.companies.filter(c => c.isPrimary);
                          const shown = primary.length ? primary : member.companies;
                          const label = member.teamCompany || shown.map(c => c.name).join(' + ');
                          const shared = label.includes(' + ');
                          return (
                            <span title={(shared ? 'مندوب مشترك\n' : '') + 'شركات الحساب:\n' + member.companies.map(c => c.name + (c.isPrimary ? ' (رئيسية)' : '')).join('\n')}
                              style={{ fontSize: 11, fontWeight: 700, color: shared ? '#9a3412' : '#5b21b6', background: shared ? '#ffedd5' : '#f5f3ff', padding: '3px 8px', borderRadius: 12, whiteSpace: 'nowrap' }}>
                              {shared ? '🔗' : '🏢'} {label}
                            </span>
                          );
                        })()}
                        {!isMobile && (
                          <span title={'الشركات:\n' + (member.companies.map(c => c.name + (c.isPrimary && !isMarketerMember(member) ? ' (رئيسية)' : '')).join('\n') || 'بلا شركات')}
                            style={{ fontSize: 11, fontWeight: 700, color: '#047857', background: '#ecfdf5', padding: '3px 8px', borderRadius: 12, whiteSpace: 'nowrap', cursor: 'help' }}>
                            {!isMarketerMember(member) && `الشركات: ${member.companies.length} · `}{itemsLabel(member)}
                          </span>
                        )}
                        {member.areas.length === 0 ? (
                          <span style={{ fontSize: 12, color: '#94a3b8' }}>لا مناطق محددة</span>
                        ) : (
                          <>
                            <span style={{ fontSize: 12, fontWeight: 800, color: '#0369a1', background: '#e0f2fe', padding: '3px 10px', borderRadius: 12 }}>
                              📍 {member.areas.length} منطقة
                            </span>
                            {groups.slice(0, 4).map(g => (
                              <span key={g.key} title={regionLabel(g)} style={{ fontSize: 11, color: '#475569', background: '#f1f5f9', padding: '3px 8px', borderRadius: 12 }}>
                                {g.sub || g.province} <b>{g.areas.length}</b>
                              </span>
                            ))}
                            {groups.length > 4 && <span style={{ fontSize: 11, color: '#94a3b8' }}>+{groups.length - 4}</span>}
                          </>
                        )}
                      </div>
                );
                const actions = (
                      <div className="um-acts">
                        {needsTL(member) && (() => {
                          const current = teamLeaders.find(t => member.managerIds?.includes(t.id));
                          return (
                            <select value={current?.id ?? ''} disabled={tlSavingId === member.id || teamLeaders.length === 0}
                              onChange={e => { const v = Number(e.target.value); if (v) assignTeamLeader(member, v); }}
                              title={teamLeaders.length === 0 ? 'لا يوجد تيم ليدر تحتك' : 'التيم ليدر — يُحفظ عند السوبر أدمن'}
                              style={{
                                padding: '3px 6px', fontSize: 11, fontWeight: 700, borderRadius: 6, cursor: 'pointer', maxWidth: 170,
                                border: `1px solid ${current ? '#c7d2fe' : '#fca5a5'}`,
                                background: current ? '#f8fafc' : '#fef2f2', color: current ? '#334155' : '#b91c1c',
                              }}>
                              {!current && <option value="">🎯 تعيين تيم ليدر…</option>}
                              {teamLeaders.map(t => <option key={t.id} value={t.id}>🎯 {t.name}</option>)}
                            </select>
                          );
                        })()}
                        {canEditMembers && !(currentUser?.role === 'office_employee'
                          && ['office_manager', 'office_hr', 'office_employee', 'admin', 'super_admin'].includes(member.role)) && (
                          <div className="um-btns">
                            <button type="button" title="تعديل الحساب" onClick={() => openAccountModal(member)}>الحساب</button>
                            <button type="button" title="تعديل المناطق" onClick={() => openAreasModal(member)}>المناطق</button>
                            {!['office_manager', 'office_hr', 'office_employee', 'admin', 'super_admin'].includes(member.role) && (
                              <button type="button" title="تعديل الشركات والايتمات" onClick={() => canManageMarketers && isMarketerMember(member)
                                ? setWorkMember(member) : setScopeUser({ id: member.id, name: member.displayName || member.username })}>الشركات</button>
                            )}
                          </div>
                        )}
                      </div>
                );
                const regions = (
                      <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                        {groups.map(g => (
                          <div key={g.key} style={{ display: 'flex', flexDirection: isMobile ? 'column' : undefined, gap: isMobile ? 0 : 10, alignItems: isMobile ? 'stretch' : 'baseline', background: '#fff', borderRadius: 8, padding: '4px 10px' }}>
                            <span style={{ fontSize: 12, fontWeight: 800, color: '#334155', minWidth: 120, flexShrink: 0 }}>
                              🗺️ {regionLabel(g)} <span style={{ color: '#94a3b8', fontWeight: 600 }}>({g.areas.length})</span>
                            </span>
                            <span style={{ fontSize: 12, color: '#475569', lineHeight: 1.8 }}>
                              {g.areas.map(a => a.name).join(' · ')}
                            </span>
                          </div>
                        ))}
                      </div>
                );

                const phoneInfo = <span><small>الهاتف</small>{member.phone ? <a href={`tel:${member.phone}`} dir="ltr">{member.phone}</a> : <i>غير مسجّل</i>}</span>;
                // مدير الشركة: الهاتف وحالة الموقع (التيم ليدر يراهما ضمن details)
                const contactInfo = denseRows && <div className="tl-info">{phoneInfo}{canAssignTL(member) && member.teamLeader && <span><small>التيم ليدر</small><b>{member.teamLeader.name}</b></span>}<GeoDetail u={teamUsage?.get(member.id)} /></div>;
                const details = isTeamLeadView && (
                  <div className="tl-info">
                    {phoneInfo}
                    <span><small>اسم الدخول</small><b dir="auto">{member.username}</b></span>
                    {!!member.provinces?.length && <span><small>المحافظة</small><b>{member.provinces.join('، ')}</b></span>}
                    <GeoDetail u={teamUsage?.get(member.id)} />
                    <MemberCompanies member={member} />
                  </div>
                );

                // الهاتف: سطر واحد لكل موظف، والضغط عليه يفتح المناطق وأزرار التعديل
                if (isMobile) return (
                  <div key={member.id} style={{ borderTop: idx ? '1px solid #f1f5f9' : 'none', background: expanded ? '#f8fafc' : isLead ? '#f5f6ff' : undefined }}>
                    <button type="button" className={`m-user-row${denseRows ? ' is-dense' : ''}`} aria-expanded={expanded} onClick={toggle} style={{ paddingInlineStart: 10 + depth * 14 }}>
                      <span className="m-user-ava" style={{ background: isLead ? '#4f46e5' : '#eef2ff', color: isLead ? '#fff' : '#4f46e5' }}>{name[0]?.toUpperCase()}</span>
                      <span className="m-user-txt">
                        <span className="m-user-name" style={{ fontWeight: isLead ? 800 : 600, color: member.isActive ? '#1e293b' : '#64748b' }}>{name}{place}</span>
                        {(!plainRep || noLeader) && <span className="m-user-sub">
                          {String(roleLabel).replace(/^[^\p{L}]+/u, '')}{isLead && ` · ${childCount} تحته`}
                          {isTeamLeadView && primaryCompanies(member).length > 0 && <> · <bdi>{primaryCompanies(member).map(c => c.name).join(' + ')}</bdi></>}
                          {noLeader && <b style={{ color: '#b91c1c' }}> · بلا تيم ليدر</b>}
                        </span>}
                        {showUsage && <UsageLine u={teamUsage?.get(member.id)} />}
                        {showLinks && isLinkable(member) && <ExternalLinkPills links={extLinks} id={member.id} />}
                      </span>
                      <span className="m-user-n">{member.areas.length ? `${member.areas.length} منطقة` : 'بلا مناطق'}</span>
                      <svg width="10" height="10" viewBox="0 0 10 10" fill="none" stroke="#94a3b8" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" style={{ flexShrink: 0, transform: expanded ? 'rotate(180deg)' : undefined }}><path d="M2 3.5 5 6.5 8 3.5" /></svg>
                    </button>
                    {expanded && (
                      <div className="m-user-more">
                        {!isTeamLeadView && actions}
                        {details || <div className="m-user-cos" aria-label="الشركات والايتمات">
                          {member.companies.map(c => <span key={c.id} className={c.isPrimary && !isMarketerMember(member) ? 'is-primary' : undefined}>{c.name}</span>)}
                          <b>{itemsLabel(member)}</b>
                        </div>}
                        {!details && contactInfo}
                        {summary}
                        {member.areas.length > 0 && regions}
                      </div>
                    )}
                  </div>
                );
                return (
                  <div key={member.id} style={{ borderTop: idx ? '1px solid #f1f5f9' : 'none', background: isLead ? '#fafaff' : undefined }}>
                    <div className="um-row" style={{ paddingInlineStart: 10 + depth * 22 }}>
                      <span className={`um-ava${isLead ? ' is-lead' : ''}`} aria-hidden="true">{name[0]?.toUpperCase()}</span>
                      <div className="um-who">
                        {/* تفاصيل الموظف مخفية حتى الضغط على اسمه */}
                        <button type="button" className="um-name" onClick={toggle} aria-expanded={expanded} title={expanded ? 'إخفاء التفاصيل' : 'عرض التفاصيل'}>
                          {name}
                          <svg width="9" height="9" viewBox="0 0 10 10" fill="none" stroke="#94a3b8" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" style={{ flexShrink: 0, transform: expanded ? 'rotate(180deg)' : undefined }}><path d="M2 3.5 5 6.5 8 3.5" /></svg>
                        </button>
                        {place}
                        {(!plainRep || isTeamLeadView) && (
                          <span className="um-role">
                            {!plainRep && String(roleLabel).replace(/^[^\p{L}]+/u, '')}{isLead && ` · ${childCount} تحته`}
                            {isTeamLeadView && primaryCompanies(member).length > 0 && <bdi>{primaryCompanies(member).map(c => c.name).join(' + ')}</bdi>}
                          </span>
                        )}
                      </div>
                      {showUsage && <UsageLine u={teamUsage?.get(member.id)} />}
                      {showLinks && isLinkable(member) && <ExternalLinkPills links={extLinks} id={member.id} onOpen={() => openAccountModal(member)} />}
                      {actions}
                    </div>
                    {expanded && (
                      <div className="um-more" style={{ paddingInlineStart: 40 + depth * 22 }}>
                        {details || contactInfo}
                        {summary}
                        {member.areas.length > 0 && regions}
                      </div>
                    )}
                  </div>
                );
              };

              const sectionHeader = (icon: string, label: string, count: number) => (
                <div style={{ display: 'flex', alignItems: 'center', gap: 8, margin: '0 4px 5px' }}>
                  <span style={{ fontSize: 13, fontWeight: 800, color: '#1e293b' }}>{icon} {label}</span>
                  <span style={{ fontSize: 11, fontWeight: 700, color: '#4f46e5', background: '#eef2ff', padding: '2px 8px', borderRadius: 10 }}>
                    {count}
                  </span>
                  <span style={{ flex: 1, height: 1, background: '#e2e8f0' }} />
                </div>
              );

              const activeList = (() => {
              if (!filtered.length && stopped.length) return null;
              // ── عرض المكتب: الشركة ← التيم ليدر ← المندوبين ──
              if (isOfficeView) {
                // المسوقون قسم مستقل للمكتب كله، لا تحت أي شركة: شركات المكتب كلها «رئيسية»
                // عندهم للعمل فقط، فكانوا يقعون تحت أول شركة (ALFURAT) كمندوبين علميين.
                // وفي عرض المحافظات: التيم ليدر مدير محافظة لا شركة — القسم = المحافظة،
                // وتحته مندوبوه العلميون من أي شركة (أو المشترك بين عدة شركات).
                const restore = new Map(filtered.map(m => [m.id, m]));
                const fixNode = (n: MemberNode<CompanyMember>): MemberNode<CompanyMember> =>
                  ({ member: restore.get(n.member.id) ?? n.member, children: n.children.map(fixNode) });
                const sectionsBy = (list: CompanyMember[], groupOf: (m: CompanyMember) => string, prefix: string, icon: string) => {
                  const ids = new Map<string, number>();
                  const faked = list.map(m => {
                    const g = groupOf(m);
                    if (!ids.has(g)) ids.set(g, -(ids.size + 2));
                    return { ...m, companies: [{ id: ids.get(g)!, name: g, isPrimary: true }] };
                  });
                  return companySections(faked).map(sec => ({ ...sec, key: prefix + sec.key, icon, roots: sec.roots.map(fixNode) }));
                };
                const provinceOf = (m: CompanyMember) => m.provinces?.[0]
                  || groupByRegion(m.areas).find(r => r.province !== NO_PROVINCE && r.province !== 'بغداد')?.province
                  || 'بلا محافظة';
                const scientific = filtered.filter(m => !isMarketerMember(m));
                const marketers = filtered.filter(isMarketerMember);
                const sections = onlyProvince
                  ? [
                      ...sectionsBy(scientific, m => `📍 ${provinceOf(m)}`, 'prov:', ''),
                      ...sectionsBy(marketers, m => `🏪 مسوقو المحافظات — ${provinceOf(m)}`, 'mk:', ''),
                    ]
                  : [
                      ...companySections(scientific).map(sec => ({ ...sec, icon: sec.key === NO_COMPANY_SECTION ? '⚪' : '🏢' })),
                      ...sectionsBy(marketers, () => '🏪 المسوقين — للمكتب كله', 'mk:', ''),
                    ];
                if (sections.length === 0) {
                  return (
                    <div style={{ textAlign: 'center', padding: '30px 20px', color: '#94a3b8', fontSize: 13 }}>
                      {q ? 'لا توجد نتائج مطابقة للبحث'
                        : kindFilter === 'marketer' ? 'لا يوجد مسوقون هنا'
                        : kindFilter === 'scientific' ? 'لا يوجد مندوبون علميون هنا'
                        : 'لا يوجد موظفون هنا'}
                    </div>
                  );
                }
                return sections.map(section => {
                  const rows: JSX.Element[] = [];
                  const countAll = (n: MemberNode<CompanyMember>): number => n.children.reduce((s, c) => s + 1 + countAll(c), 0);
                  const walk = (n: MemberNode<CompanyMember>, depth: number) => {
                    rows.push(renderMember(n.member, rows.length, depth, countAll(n)));
                    n.children.forEach(c => walk(c, depth + 1));
                  };
                  section.roots.forEach(r => walk(r, 0));
                  return (
                    <div key={section.key} style={{ marginBottom: 12 }}>
                      {sectionHeader(section.icon, section.name, section.members.length)}
                      <div className="um-box">
                        {rows}
                      </div>
                    </div>
                  );
                });
              }

              const byUsage = filtered.filter(m => matchUsage(teamUsage?.get(m.id), usageFilter)
                && (!unlinkedOnly || (isLinkable(m) && extLinks.byId[m.id] !== undefined && !extLinks.byId[m.id]?.[unlinkedOnly].linked)));
              // ── عرض التيم ليدر: قائمة واحدة بمندوبيه ──
              if (isTeamLeadView) {
                if (!byUsage.length) return <div style={{ textAlign: 'center', padding: '30px 20px', color: '#64748b', fontSize: 13 }}>{usageFilter && filtered.length ? 'لا أحد بهذه الحالة' : 'لا توجد نتائج مطابقة للبحث'}</div>;
                const byName = (a: CompanyMember, b: CompanyMember) => (a.displayName || a.username).localeCompare(b.displayName || b.username, 'ar');
                return (
                  <div style={{ marginBottom: 12 }}>
                    {sectionHeader('', 'مندوبي فريقي', byUsage.length)}
                    <div className="um-box">{[...byUsage].sort(byName).map((member, idx) => renderMember(member, idx))}</div>
                  </div>
                );
              }

              // ── عرض مدير الشركة: حسب منطقة العمل (المندوب بلا تيم ليدر في مكانه مع قائمة «تعيين تيم ليدر») ──
              if ((usageFilter || unlinkedOnly) && !byUsage.length) return <div style={{ textAlign: 'center', padding: '30px 20px', color: '#64748b', fontSize: 13 }}>لا أحد بهذه الحالة</div>;
              return memberSections(byUsage).map(section => (
                <div key={section.key} style={{ marginBottom: 12 }}>
                  {sectionHeader(section.province === NO_AREAS_SECTION ? '⚪' : '🗺️', regionLabel(section), section.members.length)}
                  <div className="um-box">
                    {section.members.map((member, idx) => renderMember(member, idx))}
                  </div>
                </div>
              ));
              })();
              // الحسابات الموقوفة: خانة مطوية أسفل القائمة، وتنفتح وحدها إن طابقها البحث
              const showStopped = stoppedOpen || !!q;
              return <>
                {activeList}
                {stopped.length > 0 && (
                  <div className="um-stopped">
                    <button type="button" aria-expanded={showStopped} onClick={() => setStoppedOpen(o => !o)}>
                      الحسابات الموقوفة ({stopped.length})
                      <svg width="9" height="9" viewBox="0 0 10 10" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" style={{ transform: showStopped ? 'rotate(180deg)' : undefined }}><path d="M2 3.5 5 6.5 8 3.5" /></svg>
                    </button>
                    {showStopped && <div className="um-box">{stopped.map((member, idx) => renderMember(member, idx))}</div>}
                  </div>
                )}
              </>;
            })()}
          </>
        )}

        {renameAsk && (
          <RenameModeDialog oldName={renameAsk.oldName} newName={renameAsk.newName}
            onCancel={() => setRenameAsk(null)} onConfirm={c => saveAccount(c)} />
        )}
        {/* ── Account Modal: الاسم + الربط + بداية الاحتساب + التفعيل ── رأس وتذييل ثابتان، والتمرير للوسط فقط */}
        {accountMember && (
          <div className="modal-overlay ua-overlay" onClick={() => setAccountMember(null)}>
            <div className="modal ua-modal" onClick={e => e.stopPropagation()}>
              <div className="modal-header">
                <h2>حساب {accountMember.displayName || accountMember.username}</h2>
                <button className="modal-close" aria-label="إغلاق" onClick={() => setAccountMember(null)}>✕</button>
              </div>
              <div className="modal-body">
                <div>
                  <div className="ua-line">
                    <label className="ua-label" htmlFor="ua-name">الاسم</label>
                    <input id="ua-name" className="ua-input" value={accName} onChange={e => setAccName(e.target.value)} maxLength={120} />
                  </div>
                  <small className="ua-hint">اسم الدخول الحالي: {accountMember.username}</small>
                </div>
                {canEditExternal && (
                  <ExternalIdentityFields brief token={token} value={accExt} onChange={p => setAccExt(v => ({ ...v, ...p }))}
                    autoUrl={`/api/scientific-reps/external-identity?userId=${accountMember.id}`}
                    onAuto={a => { setAccAuto(a); setAccExt(v => fillFromAuto(v, a)); }} />
                )}
                <SalesStartField briefLabel="احتساب المبيعات" userId={accountMember.id} value={accSalesFrom} onChange={setAccSalesFrom}
                  onLoaded={v => { setAccSalesFrom(v); setAccSalesFromOrig(v); }} />
                <div>
                  <div className="ua-line">
                    <span className="ua-label">حالة الحساب</span>
                    {[true, false].map(v => (
                      <button key={String(v)} type="button" aria-pressed={accActive === v} onClick={() => setAccActive(v)}
                        className={`ua-state${accActive === v ? (v ? ' is-on' : ' is-off') : ''}`}>{v ? 'مفعّل' : 'معطّل'}</button>
                    ))}
                  </div>
                  {!accActive && (<>
                    <small className="ua-hint">لا يستطيع الدخول، وبياناته ومناطقه تبقى.</small>
                    <label className="ua-delete">
                      <input type="checkbox" checked={accDeleteReq} onChange={e => setAccDeleteReq(e.target.checked)} />
                      اطلب من السوبر أدمن حذف الحساب نهائياً
                    </label>
                  </>)}
                </div>
              </div>
              <div className="modal-footer">
                <button className="btn btn--secondary" onClick={() => setAccountMember(null)}>إلغاء</button>
                <button className="btn btn--primary" onClick={() => saveAccount()} disabled={accSaving}>
                  {accSaving ? 'جاري الحفظ...' : 'حفظ'}
                </button>
              </div>
            </div>
          </div>
        )}

        {/* ── Areas Modal ── */}
        {areasModalMember && (
          <div className="modal-overlay" onClick={() => setAreasModalMember(null)}>
            <div className="modal ua-modal" style={{ maxWidth: 600, width: '95vw' }} onClick={e => e.stopPropagation()}>
              <div className="modal-header">
                <h2>📍 مناطق عمل {areasModalMember.displayName || areasModalMember.username}</h2>
                <button className="modal-close" onClick={() => setAreasModalMember(null)}>✕</button>
              </div>
              <div className="modal-body">
                <p style={{ fontSize: 13, color: '#64748b', marginBottom: 10 }}>
                  القائمة تعرض مناطقك أنت فقط. التعديل يُحفظ مباشرةً في نفس مناطق المندوب لدى السوبر أدمن ويظهر لكل الحسابات فوراً.
                </p>
                {lockedAreas.length > 0 && (
                  <div style={{ marginBottom: 10, padding: '8px 10px', background: '#f8fafc', border: '1px dashed #cbd5e1', borderRadius: 8 }}>
                    <div style={{ fontSize: 12, color: '#64748b', marginBottom: 6 }}>🔒 مناطق أخرى للمندوب (من السوبر أدمن — لا تتأثر بحفظك):</div>
                    <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4 }}>
                      {lockedAreas.map(a => (
                        <span key={a.name} title={a.reason === 'province' ? 'عبر تعيين محافظة' : 'خارج نطاق مناطقك'} style={{
                          fontSize: 11, padding: '2px 8px', borderRadius: 12, background: '#e2e8f0', color: '#475569',
                        }}>{a.reason === 'province' ? '🗺️' : '🔒'} {a.name}</span>
                      ))}
                    </div>
                  </div>
                )}
                {!areasLoading && allAreas.length > 0 && (
                  <div style={{ display: 'grid', gridTemplateColumns: 'auto minmax(0, 1fr) auto', alignItems: 'center', gap: 10, fontSize: 12, color: '#4f46e5', fontWeight: 700, marginBottom: 6 }}>
                    <span>المحدد: {selectedAreaIds.size} من {allAreas.length}</span>
                    {/* عنوان النافذة يختفي عند التمرير، فيبقى اسم المندوب قرب القائمة */}
                    <span style={{ justifySelf: 'center', maxWidth: '100%', boxSizing: 'border-box', padding: '4px 16px', borderRadius: 16, background: '#eef2ff', color: '#312e81', fontSize: 15, textAlign: 'center', overflowWrap: 'anywhere' }}>
                      {areasModalMember.displayName || areasModalMember.username}
                    </span>
                  </div>
                )}
                {!areasLoading && provinceAreaIds.size > 0 && (
                  <div style={{ fontSize: 11.5, color: '#0f766e', background: '#f0fdfa', border: '1px solid #99f6e4', borderRadius: 8, padding: '6px 10px', marginBottom: 8 }}>
                    🗺️ {provinceAreaIds.size} منطقة آتية من تعيين محافظة كاملة. إبقاؤها كلها يُبقي التعيين كما هو (تصله المناطق الجديدة تلقائياً)؛
                    إلغاء أي منها يحوّل التعيين إلى مناطق مفردة.
                  </div>
                )}
                {!areasLoading && allAreas.length > 8 && (
                  <input
                    ref={areaSearchRef}
                    value={areaSearch}
                    onChange={e => setAreaSearch(e.target.value)}
                    placeholder="🔍 بحث عن منطقة..."
                    className="ua-area-search"
                    style={{ width: '100%', padding: '7px 10px', marginBottom: 8, border: '1px solid #e2e8f0', borderRadius: 8, fontSize: 13, boxSizing: 'border-box' }}
                  />
                )}
                {!areasLoading && <AreaCoverageBar cov={areaCov} areas={allAreas} picked={selectedAreaIds} initial={initialAreaIds} uncovered={uncoveredAreas.size} />}
                {areasLoading ? (
                  <div style={{ textAlign: 'center', padding: 20, color: '#94a3b8' }}>⏳ جاري التحميل...</div>
                ) : scopeIsEmpty ? (
                  <div style={{ textAlign: 'center', padding: 20, color: '#b45309' }}>لم تُحدَّد لحسابك مناطق بعد — اطلب من السوبر أدمن تحديد مناطقك أولاً.</div>
                ) : (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                    {groupByProvince(allAreas.filter(a => !areaSearch.trim() || a.name.includes(areaSearch.trim()))).map(g => {
                      const ids = g.areas.map(a => a.id);
                      const selCount = ids.filter(id => selectedAreaIds.has(id)).length;
                      const isOpen = !!areaSearch.trim() || openProvinces.has(g.province);
                      const setAll = (on: boolean) => setSelectedAreaIds(prev => new Set(toggleAreaIds(prev, ids, on, allAreas)));
                      return (
                        <div key={g.province} style={{ border: '1px solid #e2e8f0', borderRadius: 10, overflow: 'hidden', flexShrink: 0 }}>
                          <div style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '8px 10px', background: selCount ? '#eef2ff' : '#f8fafc' }}>
                            <input
                              type="checkbox"
                              checked={selCount === ids.length}
                              ref={el => { if (el) el.indeterminate = selCount > 0 && selCount < ids.length; }}
                              onChange={e => setAll(e.target.checked)}
                              style={{ width: 16, height: 16, accentColor: '#6366f1' }}
                              title="تحديد / إلغاء كل مناطق المحافظة"
                            />
                            <button
                              onClick={() => setOpenProvinces(prev => {
                                const next = new Set(prev);
                                if (next.has(g.province)) next.delete(g.province); else next.add(g.province);
                                return next;
                              })}
                              style={{ flex: 1, display: 'flex', justifyContent: 'space-between', background: 'none', border: 'none', cursor: 'pointer', padding: 0, fontSize: 13, fontWeight: 800, color: '#1e293b' }}
                            >
                              <span>🗺️ {g.province}</span>
                              <span style={{ fontSize: 12, color: selCount ? '#4f46e5' : '#94a3b8', fontWeight: 700 }}>
                                {selCount}/{ids.length} {isOpen ? '▴' : '▾'}
                              </span>
                            </button>
                          </div>
                          {isOpen && (() => {
                            const grid = (list: AreaItem[]) => (
                              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(140px, 1fr))', gap: 4, padding: 8 }}>
                                {areaFold.rows(list, !!areaSearch.trim()).map(row => {
                                  const area = row.area;
                                  const kids = areaTree.kidIds(area.id);
                                  const parentName = areaTree.parentName(area);
                                  const on = selectedAreaIds.has(area.id);
                                  return (
                                    <label key={area.id} style={{
                                      display: 'flex', alignItems: 'center', gap: 6, padding: '5px 8px', borderRadius: 6, cursor: 'pointer',
                                      background: on ? '#eef2ff' : parentName ? SUB_AREA_BG : 'transparent', fontSize: 13, color: '#1e293b', ...uncoveredStyle(foldedMark(row, uncoveredAreas)),
                                    }}>
                                      <input
                                        type="checkbox"
                                        checked={on}
                                        onChange={e => {
                                          const checked = e.target.checked;
                                          setSelectedAreaIds(prev => new Set(toggleAreaIds(prev, [area.id], checked, allAreas)));
                                          // اختيار نتيجة بحث: تُمسح خانة البحث وتُركَّز للبحث عن المنطقة التالية.
                                          if (checked && areaSearch.trim()) { setAreaSearch(''); areaSearchRef.current?.focus(); }
                                        }}
                                        style={{ width: 14, height: 14, accentColor: '#6366f1' }}
                                      />
                                      {provinceAreaIds.has(area.id) && <span title="عبر تعيين محافظة" style={{ fontSize: 11 }}>🗺️</span>}
                                      <span style={{ minWidth: 0 }}>{area.name}
                                        {kids.length > 0 && <small style={{ marginInlineStart: 5, color: '#15803d', whiteSpace: 'nowrap' }}>{on ? `كاملة (${kids.length})` : `${kids.filter(id => selectedAreaIds.has(id)).length}/${kids.length} فرعية`}</small>}
                                        {parentName && <small style={{ display: 'block', color: '#64748b' }}>↳ {parentName}</small>}
                                        <AlsoHeld cov={areaCov} id={area.id} on={on} />
                                      </span>
                                      <FoldArrow row={row} onToggle={areaFold.toggle} />
                                    </label>
                                  );
                                })}
                              </div>
                            );
                            const subs = groupByRegion(g.areas);
                            // محافظة بلا أقسام: شبكة واحدة كما هي
                            if (subs.length === 1 && !subs[0].sub) return grid(g.areas);
                            // محافظة مقسَّمة (بغداد): الكرخ أولاً ثم الرصافة ثم ما لا قسم له
                            return subs.map(sg => {
                              const sIds = sg.areas.map(a => a.id);
                              const sSel = sIds.filter(id => selectedAreaIds.has(id)).length;
                              return (
                                <div key={sg.key} style={{ borderTop: '1px solid #f1f5f9' }}>
                                  <label style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '7px 12px 2px', cursor: 'pointer' }}>
                                    <input
                                      type="checkbox"
                                      checked={sSel === sIds.length}
                                      ref={el => { if (el) el.indeterminate = sSel > 0 && sSel < sIds.length; }}
                                      onChange={e => { const on = e.target.checked; setSelectedAreaIds(prev => new Set(toggleAreaIds(prev, sIds, on, allAreas))); }}
                                      style={{ width: 14, height: 14, accentColor: '#0ea5e9' }}
                                    />
                                    <span style={{ fontSize: 12, fontWeight: 800, color: '#0369a1' }}>
                                      🏙️ {sg.sub || 'بلا قسم'}
                                    </span>
                                    <span style={{ fontSize: 11, fontWeight: 700, color: sSel ? '#0369a1' : '#94a3b8' }}>
                                      {sSel}/{sIds.length}
                                    </span>
                                    <span style={{ flex: 1, height: 1, background: '#e0f2fe' }} />
                                  </label>
                                  {grid(sg.areas)}
                                </div>
                              );
                            });
                          })()}
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
              <div className="modal-footer">
                <button className="btn btn--secondary" onClick={() => setAreasModalMember(null)}>إلغاء</button>
                <button className="btn btn--primary" onClick={saveAreas} disabled={areasSaving}>
                  {areasSaving ? '⏳ جاري الحفظ...' : '💾 حفظ المناطق'}
                </button>
              </div>
            </div>
          </div>
        )}
      </div>
    );
  }

  return (
    <div className="page">
      <div className="page-header" style={{ justifyContent: 'flex-end' }}>
        <button className="btn btn--primary" onClick={openAdd}>{t.users.addBtn}</button>
      </div>

      {error && <div className="alert alert--error" onClick={() => setError('')}>{error} ✕</div>}

      {loading ? (
        <div className="loading-spinner">{t.common.loading}</div>
      ) : (
        <div className="table-wrapper">
          <table className="data-table">
            <thead>
              <tr>
                <th>#</th>
                <th>{t.users.colUsername}</th>
                <th>{t.users.colRole}</th>
                <th>المندوب المرتبط</th>
                <th>{t.reps.colStatus}</th>
                <th>{t.dashboard.colDate}</th>
                <th>{t.users.colActions}</th>
              </tr>
            </thead>
            <tbody>
              {users.length === 0 ? (
                <tr><td colSpan={7} className="empty-row">{t.users.noUsers}</td></tr>
              ) : users.map(u => (
                <tr key={u.id}>
                  <td>{u.id}</td>
                  <td>
                    <strong>{u.username}</strong>
                    {u.id === currentUser?.id && <span className="tag tag--blue" style={{ marginRight: 8 }}>أنت</span>}
                  </td>
                  <td>
                    <span className={`badge ${
                      u.role === 'admin' ? 'badge--purple'
                      : u.role === 'manager' ? 'badge--orange'
                      : u.role === 'company_manager' || u.role === 'office_manager' ? 'badge--orange'
                      : u.role === 'scientific_rep' || u.role === 'team_leader' || u.role === 'supervisor' ? 'badge--green'
                      : 'badge--blue'
                    }`}>
                      {ALL_ROLES.find(r => r.value === u.role)?.label ?? `👤 ${u.role}`}
                    </span>
                  </td>
                  <td style={{ fontSize: 13, color: '#475569' }}>
                    {u.linkedRep ? (
                      <span className="tag tag--blue">🔬 {u.linkedRep.name}</span>
                    ) : (
                      <span style={{ color: '#94a3b8' }}>—</span>
                    )}
                  </td>
                  <td>
                    <span className={`badge ${u.isActive ? 'badge--green' : 'badge--red'}`}>
                      {u.isActive ? t.reps.active : t.reps.inactive}
                    </span>
                  </td>
                  <td>{formatDate(u.createdAt)}</td>
                  <td>
                    <div className="action-btns">
                      <button className="btn-icon btn-icon--blue"   onClick={() => openEdit(u)}           title="تعديل">✏️</button>
                      <button className="btn-icon btn-icon--orange" onClick={() => openChangePassword(u)} title="تغيير كلمة المرور">🔑</button>
                      {u.id !== currentUser?.id && (
                        <button className="btn-icon btn-icon--red" onClick={() => deleteUser(u.id)} title="حذف">🗑️</button>
                      )}
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {/* ── Add / Edit Modal ── */}
      {(modal === 'add' || modal === 'edit') && (
        <div className="modal-overlay" onClick={() => setModal(null)}>
          <div className="modal" onClick={e => e.stopPropagation()}>
            <div className="modal-header">
              <h2>{modal === 'add' ? `➕ ${t.users.addTitle}` : `✏️ ${t.users.editTitle}`}</h2>
              <button className="modal-close" onClick={() => setModal(null)}>✕</button>
            </div>
            <div className="modal-body">
              <div className="form-group">
                <label className="form-label">{t.users.colUsername} *</label>
                <input className="form-input" value={fUsername} onChange={e => setFUsername(e.target.value)} placeholder={t.users.usernamePlaceholder} />
              </div>
              {modal === 'add' && (
                <div className="form-group">
                  <label className="form-label">{t.users.passwordPlaceholder} * (6+)</label>
                  <input className="form-input" type="password" value={fPassword} onChange={e => setFPassword(e.target.value)} placeholder="••••••••" />
                </div>
              )}
              <div className="form-group">
                <label className="form-label">{t.users.colRole}</label>
                <select className="form-input" value={fRole} onChange={e => setFRole(e.target.value)}>
                  {ALL_ROLES.map(r => (
                    <option key={r.value} value={r.value}>{r.label}</option>
                  ))}
                </select>
              </div>
              {(fRole === 'user' || fRole === 'scientific_rep') && (
                <div className="form-group">
                  <label className="form-label">🔬 ربط بمندوب علمي (اختياري)</label>
                  <select
                    className="form-input"
                    value={fLinkedRepId}
                    onChange={e => setFLinkedRepId(e.target.value === '' ? '' : parseInt(e.target.value))}
                  >
                    <option value="">— بدون ربط</option>
                    {sciReps.map(r => (
                      <option key={r.id} value={r.id}>{r.name}</option>
                    ))}
                  </select>
                  <small style={{ color: '#64748b', fontSize: 12 }}>ربط هذا الحساب بمندوب علمي محدد حتى يستلم بلاناته.</small>
                </div>
              )}
              <div className="form-group">
                <label className="form-label">{t.reps.colStatus}</label>
                <select className="form-input" value={fIsActive ? 'true' : 'false'} onChange={e => setFIsActive(e.target.value === 'true')}>
                  <option value="true">✅ {t.reps.active}</option>
                  <option value="false">🚫 {t.reps.inactive}</option>
                </select>
              </div>
            </div>
            <div className="modal-footer">
              <button className="btn btn--secondary" onClick={() => setModal(null)}>{t.users.cancel}</button>
              <button className="btn btn--primary" onClick={saveUser} disabled={saving}>
                {saving ? t.common.loading : `💾 ${t.users.save}`}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ── Change Password Modal ── */}
      {modal === 'password' && (
        <div className="modal-overlay" onClick={() => setModal(null)}>
          <div className="modal" onClick={e => e.stopPropagation()}>
            <div className="modal-header">
              <h2>🔑 تغيير كلمة مرور: {selected?.username}</h2>
              <button className="modal-close" onClick={() => setModal(null)}>✕</button>
            </div>
            <div className="modal-body">
              <div className="form-group">
                <label className="form-label">كلمة المرور الجديدة *</label>
                <input className="form-input" type="password" value={fNewPass} onChange={e => setFNewPass(e.target.value)} placeholder="••••••••" />
              </div>
              <div className="form-group">
                <label className="form-label">تأكيد كلمة المرور *</label>
                <input className="form-input" type="password" value={fConfirm} onChange={e => setFConfirm(e.target.value)} placeholder="••••••••" />
              </div>
            </div>
            <div className="modal-footer">
              <button className="btn btn--secondary" onClick={() => setModal(null)}>إلغاء</button>
              <button className="btn btn--primary" onClick={savePassword} disabled={saving}>
                {saving ? '⏳...' : '🔑 تغيير'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
