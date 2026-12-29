import { Fragment, useCallback, useEffect, useMemo, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { useBackHandler } from '../hooks/useBackHandler';
import { usePageActive } from '../context/PageActiveContext';
import { NAV_ITEMS } from '../config/featureConfig';
import { searchUsers, type ProvinceNames } from '../lib/appUsageSearch';
import { GEO_REASONS, ago } from '../lib/usageFormat';
import './AppUsage.css';

// «سجل الدخول» — مشترك بين السوبر أدمن (/api/sa/app-usage) وموظف المكتب (/api/app-usage).
// السيرفر: server/modules/app-usage
interface PageUse { page: string; minutes: number; views: number }
interface Owner {
  id: number; name: string; username: string; role: string; repKind: string | null; phone: string | null;
  isActive: boolean; createdAt: string; office: string | null; provinces: string[]; companies: string[]; mainCompany: string | null;
}
/** سيرفي المندوب: المجموع، والمُدخَل في الفترة المختارة، وآخر إدخال */
interface Survey { doctors: number; pharmacies: number; newDoctors: number; newPharmacies: number; lastAt: string | null }
/** تحديد الموقع: failing = متعطل الآن، وإلا فقد تصلّح في fixedAt */
interface Geo { failing: boolean; reason: string; since: string; lastAt: string; tries: number; fixedAt: string | null }
/** ok = نجح، tried = جرّب ولم ينجح، never = لم يجرّب، null = لا يُدخل في السيرفي */
interface GeoUse { geo: Geo | null; geoOkAt: string | null; geoTried: 'ok' | 'tried' | 'never' | null }
interface UserRow extends Owner, GeoUse {
  survey: Survey | null;
  lastSeenAt: string | null; sessions: number; minutes: number; ops: number; devices: number; device: string | null; pages: PageUse[];
}
interface Session {
  start: string; end: string; minutes: number; pages: PageUse[]; opsCount: number;
  ops: { at: string; action: string; module: string | null; details: string | null }[];
  login: 'quick' | 'password' | null; loggedOut: boolean; device: string | null; ip: string | null;
}
interface Detail extends GeoUse {
  owner: Owner & { managers: string[]; strayAreas: { name: string; province: string }[] };
  survey: Survey | null; confirmed: number;
  sessions: Session[];
  blocked: { at: string; device: string | null; ip: string | null }[];
  devices: { id: string; label: string; ip: string | null; firstAt: string; lastAt: string; alsoUsedBy: { id: number; name: string }[] }[];
}

const ROLES: Record<string, string> = {
  admin: 'مدير النظام', manager: 'مدير الفريق', company_manager: 'مدير شركة', supervisor: 'مشرف', product_manager: 'مدير منتج',
  team_leader: 'قائد فريق', office_manager: 'مدير مكتب', office_hr: 'HR مكتب', office_employee: 'موظف مكتب',
  commercial_supervisor: 'مشرف تجاري', commercial_team_leader: 'قائد فريق تجاري', commercial_rep: 'مندوب تجاري',
  scientific_rep: 'مندوب علمي', user: 'مستخدم',
};
const MARKETER_ROLES: Record<string, string> = { company_manager: 'مدير المسوقين', team_leader: 'قائد فريق المسوقين', scientific_rep: 'مسوّق' };
const roleOf = (u: Owner) => (u.repKind === 'pharmacy' && MARKETER_ROLES[u.role]) || ROLES[u.role] || u.role;

// تقسيم الأشخاص: المسوّق ومدراؤه بنوع السجل، والعلميون بالدور. موظفو المكتب والتجاريون في «الكل» فقط.
type Kind = 'sci' | 'mkt' | 'all';
const KINDS = [['sci', 'علميين'], ['mkt', 'مسوقين'], ['all', 'الكل']] as const;
const SCI_ROLES = new Set(['scientific_rep', 'team_leader', 'company_manager', 'manager', 'supervisor', 'product_manager']);
const inKind = (u: Owner, k: Kind) => k === 'all' || (k === 'mkt' ? u.repKind === 'pharmacy' : u.repKind !== 'pharmacy' && SCI_ROLES.has(u.role));

const PAGES: Record<string, string> = Object.fromEntries(NAV_ITEMS.map(n => [n.id, n.labelAr]));
const MODULES: Record<string, string> = {
  ...PAGES,
  auth: 'الحساب', files: 'ملفات المبيعات', sales: 'المبيعات', items: 'الايتمات', areas: 'المناطق', doctors: 'الأطباء والكولات',
  'company-members': 'المستخدمين', 'scientific-reps': 'المندوبين', 'monthly-plans': 'البلان الشهري', orders: 'الطلبيات',
  'filter-presets': 'الفلاتر المحفوظة', notifications: 'الإشعارات', visits: 'الزيارات',
};
const VERBS: Record<string, string> = {
  POST: 'إضافة أو تنفيذ', PUT: 'تعديل', PATCH: 'تعديل', DELETE: 'حذف', search: 'بحث', calculate: 'تشغيل تحليل',
  rep_profile_update: 'تعديل بيانات مستخدم', member_create: 'إنشاء مستخدم', rep_areas_update: 'تعديل مناطق مندوب',
  rep_team_leader_set: 'تعيين قائد فريق', area_unify: 'توحيد أسماء مناطق', username_sync: 'تحديث اسم الدخول',
};
const pageName = (p: string) => PAGES[p] ?? p;

const TZ = 'Asia/Baghdad';
const LOC = 'ar-IQ-u-nu-latn';
const day = (offset = 0) => new Date(Date.now() + 3 * 3600_000 - offset * 86_400_000).toISOString().slice(0, 10);
const time = (iso: string) => new Date(iso).toLocaleTimeString(LOC, { timeZone: TZ, hour: 'numeric', minute: '2-digit' });
const date = (iso: string) => new Date(iso).toLocaleDateString(LOC, { timeZone: TZ, weekday: 'long', day: 'numeric', month: 'numeric', year: 'numeric' });
const dateTime = (iso: string) => new Date(iso).toLocaleString(LOC, { timeZone: TZ, day: 'numeric', month: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit' });
// في القائمة: السنة تظهر فقط إن لم تكن الحالية
const shortTime = (iso: string) => (iso.slice(0, 4) !== day().slice(0, 4) ? dateTime(iso) : new Date(iso).toLocaleString(LOC, { timeZone: TZ, day: 'numeric', month: 'numeric', hour: 'numeric', minute: '2-digit' }));
const dur = (m: number) => (m < 1 ? '< 1 د' : m < 60 ? `${m} د` : `${Math.floor(m / 60)} س${m % 60 ? ` ${m % 60} د` : ''}`);
const ALL_PROVINCES = 18;
const provinceText = (p: string[]) => (!p.length ? '—' : p.length >= ALL_PROVINCES ? 'كل المحافظات' : p.length > 3 ? `${p.length} محافظات` : p.join('، '));
const newText = (s: Survey) => [s.newDoctors && `${s.newDoctors} طبيب`, s.newPharmacies && `${s.newPharmacies} صيدلية`].filter(Boolean).join('، ');
const isNow = (iso: string | null) => !!iso && Date.now() - new Date(iso).getTime() < 5 * 60_000;

const notTried = (u: UserRow) => u.isActive && u.geoTried === 'never';
/** حالة الموقع تحت الاسم: متعطل، تصلّح، يعمل، أو لم يجرّب */
function GeoLine({ u }: { u: UserRow }) {
  const g = u.geo;
  if (g?.failing) {
    const back = u.lastSeenAt && new Date(u.lastSeenAt).getTime() - new Date(g.lastAt).getTime() > 5 * 60_000;
    return <><small className="apu-warn">فشل الموقع {ago(g.lastAt)}</small>{back && <small className="apu-wait">ولم يجرّب مجدداً</small>}</>;
  }
  if (g) return <small className="apu-on">تصلّح الموقع {ago(g.fixedAt!)}</small>;
  if (u.geoTried === 'ok') return <small className="apu-on">الموقع يعمل{u.geoOkAt && ` · ${ago(u.geoOkAt)}`}</small>;
  return u.geoTried === 'never' ? <small className="apu-wait">لم يجرّب الموقع</small> : null;
}

function Seg<T extends string>({ value, options, onChange, label }: { value: T; options: readonly (readonly [T, string])[]; onChange: (v: T) => void; label: string }) {
  return (
    <div className="apu-seg" role="group" aria-label={label}>
      {options.map(([v, l]) => <button key={v} type="button" aria-pressed={v === value} onClick={() => onChange(v)}>{l}</button>)}
    </div>
  );
}

const LIVE_MS = 30_000;      // اليوم
const LIVE_LONG_MS = 120_000; // فترة أطول = استعلام أثقل
type Show = 'in' | 'out' | 'all' | 'geo' | 'untried';
const PRESETS = [['0', 'اليوم'], ['1', 'أمس'], ['7', '7 أيام'], ['30', '30 يوم']] as const;
type Preset = typeof PRESETS[number][0] | 'custom';
const presetRange = (p: string) => (p === '1' ? { from: day(1), to: day(1) } : { from: day(Math.max(0, Number(p) - 1)), to: day() });

export default function AppUsage({ base, token, extra }: { base: string; token: string | null; extra?: ReactNode }) {
  const [preset, setPreset] = useState<Preset>('0');
  const [range, setRange] = useState(() => presetRange('0'));
  const [picked, setPicked] = useState<{ show: Show; scope: string | null }>({ show: 'in', scope: null });
  const [kind, setKind] = useState<Kind>('sci');
  const [q, setQ] = useState('');
  const [provinces, setProvinces] = useState<ProvinceNames[]>([]);
  const [rows, setRows] = useState<UserRow[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [openId, setOpenId] = useState<number | null>(null);
  const [tick, setTick] = useState(0);
  const [loadedAt, setLoadedAt] = useState('');
  const active = usePageActive();
  const close = useCallback(() => setOpenId(null), []);
  useBackHandler([[active && openId !== null, close]]);

  useEffect(() => {
    if (!active) return;
    const ctl = new AbortController();
    let loading = false;
    // silent = التحديث التلقائي: لا يغيّر الزر، وفشله العابر لا يُظهر خطأً فوق قائمة سليمة
    const load = (silent: boolean) => {
      if (loading) return;
      loading = true;
      if (!silent) { setBusy(true); setError(''); }
      fetch(`${base}?from=${range.from}&to=${range.to}`, { headers: { Authorization: `Bearer ${token}` }, signal: ctl.signal })
        .then(r => r.json())
        .then(j => {
          if (j.data) { setRows(j.data.users); setProvinces(j.data.provinces ?? []); setLoadedAt(new Date().toISOString()); setError(''); }
          else if (!silent) setError(j.error || 'تعذّر جلب السجل');
        })
        .catch(e => { if (e.name !== 'AbortError' && !silent) setError('تعذّر الاتصال بالسيرفر. حاول مجدداً.'); })
        .finally(() => { loading = false; if (!ctl.signal.aborted) setBusy(false); });
    };
    load(false);
    const live = () => {
      if (document.visibilityState !== 'visible') return;
      const now = preset === 'custom' ? range : presetRange(preset); // «اليوم» يتبدّل بعد منتصف الليل
      if (now.from !== range.from || now.to !== range.to) setRange(now); else load(true);
    };
    const timer = window.setInterval(live, range.from === range.to ? LIVE_MS : LIVE_LONG_MS);
    document.addEventListener('visibilitychange', live);
    return () => { ctl.abort(); window.clearInterval(timer); document.removeEventListener('visibilitychange', live); };
  }, [base, token, range, preset, tick, active]);

  const { users: matched, scope } = useMemo(() => searchUsers(rows ?? [], q, provinces, roleOf), [rows, q, provinces]);
  const found = useMemo(() => matched.filter(u => inKind(u, kind)), [matched, kind]);
  // البحث يعرض من دخل ومن لم يدخل معاً، حتى يختار المستخدم تبويباً آخر أثناءه
  const searchKey = scope ?? (q.trim() ? 'text' : null);
  const show: Show = picked.scope === searchKey ? picked.show
    : searchKey === 'text' && !picked.scope && picked.show !== 'in' ? picked.show
      : searchKey ? 'all' : 'in';
  const n = (f: (u: UserRow) => boolean) => (rows ? found.filter(f).length : '');
  const list = useMemo(() => {
    return found.filter(u => {
      // الحساب المعطّل الذي لم يدخل لا يُعدّ غائباً
      if (show === 'geo' ? !u.geo?.failing : show === 'untried' ? !notTried(u) : show === 'in' ? !u.sessions : show === 'out' && (u.sessions > 0 || !u.isActive)) return false;
      return true;
    });
  }, [found, show]);
  // «الكل»: من دخل أولاً، ثم من لم يدخل، ثم المعطّل
  const groups = show !== 'all' ? [{ key: 'all', label: '', rows: list }] : [
    { key: 'in', label: 'دخلوا', rows: list.filter(u => u.sessions > 0) },
    { key: 'out', label: 'لم يدخلوا', rows: list.filter(u => !u.sessions && u.isActive) },
    { key: 'off', label: 'حسابات معطّلة', rows: list.filter(u => !u.sessions && !u.isActive) },
  ].filter(g => g.rows.length);
  const when = preset === '0' ? 'اليوم' : preset === '1' ? 'أمس' : 'في هذه الفترة';

  const custom = (k: 'from' | 'to', v: string) => { if (v) { setPreset('custom'); setRange(r => ({ ...r, [k]: v })); } };

  return (
    <div className="apu" dir="rtl">
      <div className="apu-bar">
        <Seg label="الفترة" value={preset} options={PRESETS as readonly (readonly [Preset, string])[]} onChange={p => { setPreset(p); setRange(presetRange(p)); }} />
        <input type="date" aria-label="من تاريخ" value={range.from} max={day()} onChange={e => custom('from', e.target.value)} />
        <input type="date" aria-label="إلى تاريخ" value={range.to} max={day()} onChange={e => custom('to', e.target.value)} />
        <button type="button" className="apu-btn" disabled={busy} onClick={() => setTick(t => t + 1)}>{busy ? 'جارٍ التحديث…' : 'تحديث'}</button>
        {loadedAt && <span className="apu-muted">تتحدث تلقائياً · آخر تحديث {time(loadedAt)}</span>}
        {extra}
        <div className="apu-kind"><Seg label="نوع الأشخاص" value={kind} options={KINDS} onChange={setKind} /></div>
      </div>
      <div className="apu-bar">
        <Seg label="العرض" value={show} onChange={v => setPicked({ show: v, scope: searchKey })}
          options={[['in', `دخلوا ${n(u => u.sessions > 0)}`], ['out', `لم يدخلوا ${n(u => !u.sessions && u.isActive)}`], ['all', `الكل ${n(() => true)}`], ['geo', `مشكلة موقع ${n(u => !!u.geo?.failing)}`], ['untried', `لم يجرّب الموقع ${n(notTried)}`]] as const} />
        <input type="search" aria-label="بحث" placeholder="الاسم أو المحافظة أو الهاتف أو الشركة" value={q} onChange={e => setQ(e.target.value)} />
        {scope && <span className="apu-muted">{scope}</span>}
      </div>

      {error && <p role="alert" className="apu-err">{error}</p>}
      {!rows ? !error && <p>جارٍ التحميل…</p> : (
        <div className="apu-list apu-dense">
          <div className="apu-row apu-head" aria-hidden="true">
            <span>صاحب الحساب</span><span>المحافظة</span><span>آخر ظهور</span><span>الجلسات</span><span>المدة</span><span>سيرفي المندوب</span><span>أكثر ما استخدم</span><span>الجهاز</span>
          </div>
          {groups.map(g => <Fragment key={g.key}>
          {g.label && <div className={`apu-group is-${g.key}`}>{g.label}{g.key !== 'off' && ` ${when}`} <b>{g.rows.length}</b></div>}
          {g.rows.map(u => (
            <button type="button" className="apu-row" key={u.id} onClick={() => setOpenId(u.id)}>
              <span><b>{u.name}</b><small>{roleOf(u)}{u.companies[0] ? ` · ${u.companies[0]}` : ''}{u.isActive ? '' : ' · معطّل'}</small>
                <GeoLine u={u} /></span>
              <span title={u.provinces.join('، ')}>{provinceText(u.provinces)}</span>
              <span>{isNow(u.lastSeenAt) ? <span className="apu-on">متصل الآن</span> : u.lastSeenAt ? <span title={dateTime(u.lastSeenAt)}>{shortTime(u.lastSeenAt)}</span> : 'لم يدخل أبداً'}</span>
              <span><span className="apu-k">الجلسات: </span>{u.sessions}</span>
              <span><span className="apu-k">المدة: </span>{u.sessions ? dur(u.minutes) : '—'}</span>
              <span className={u.survey ? 'apu-wide' : 'apu-wide apu-none'}>{!u.survey ? <><span className="apu-k">سيرفي المندوب: </span>—</> : <>
                {u.survey.doctors} طبيب · {u.survey.pharmacies} صيدلية
                {newText(u.survey) && <small className="apu-on">في الفترة: {newText(u.survey)}</small>}
                {u.survey.lastAt && <small title={dateTime(u.survey.lastAt)}>آخر إدخال {ago(u.survey.lastAt)}</small>}
              </>}</span>
              <span className="apu-wide apu-none">{u.pages.slice(0, 3).map(p => pageName(p.page)).join('، ') || '—'}{u.pages.length > 3 && <small> +{u.pages.length - 3}</small>}</span>
              <span className="apu-wide apu-none">{u.device ?? '—'}{u.devices > 1 && <small> · {u.devices} أجهزة</small>}</span>
            </button>
          ))}
          </Fragment>)}
          {!found.length && matched.length > 0 && q.trim() ? (
            <div className="apu-row" style={{ display: 'block' }}>لا نتائج ضمن {kind === 'sci' ? 'العلميين' : 'المسوقين'}. <button type="button" className="apu-btn" onClick={() => setKind('all')}>عرض {matched.length} من الكل</button></div>
          ) : !list.length && <div className="apu-row" style={{ display: 'block' }}>{q ? 'لا نتائج لهذا البحث.' : show === 'geo' ? 'لا أحد عنده مشكلة موقع الآن.' : show === 'untried' ? 'كل من عنده سيرفي المندوب جرّب تحديد موقعه.' : show === 'in' ? 'لم يدخل أحد في هذه الفترة.' : 'لا توجد حسابات.'}</div>}
        </div>
      )}
      {active && openId !== null && <UserDetail key={openId} url={`${base}/${openId}?from=${range.from}&to=${range.to}`} token={token} onClose={close} onOpen={setOpenId} />}
    </div>
  );
}

function UserDetail({ url, token, onClose, onOpen }: { url: string; token: string | null; onClose: () => void; onOpen: (id: number) => void }) {
  const [d, setD] = useState<Detail | null>(null);
  const [error, setError] = useState('');
  useEffect(() => {
    const ctl = new AbortController();
    fetch(url, { headers: { Authorization: `Bearer ${token}` }, signal: ctl.signal })
      .then(r => r.json())
      .then(j => { if (j.data) setD(j.data); else setError(j.error || 'تعذّر جلب التفاصيل'); })
      .catch(e => { if (e.name !== 'AbortError') setError('تعذّر الاتصال بالسيرفر. حاول مجدداً.'); });
    return () => ctl.abort();
  }, [url, token]);
  useEffect(() => {
    const esc = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', esc);
    return () => window.removeEventListener('keydown', esc);
  }, [onClose]);

  const o = d?.owner;
  return createPortal(
    <div className="apu-ov" dir="rtl" onClick={e => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="apu apu-dlg" role="dialog" aria-modal="true" aria-label="تفاصيل الحساب">
        <header>
          <div><h2>{o?.name ?? 'تفاصيل الحساب'}</h2>{o && <span className="apu-muted">{roleOf(o)}{o.isActive ? '' : ' · حساب معطّل'}</span>}</div>
          <button type="button" className="apu-btn" onClick={onClose}>إغلاق</button>
        </header>
        {error && <p role="alert" className="apu-err">{error}</p>}
        {!d || !o ? !error && <p>جارٍ التحميل…</p> : (
          <>
            <dl className="apu-dt">
              <div><dt>اسم الدخول</dt><dd><bdi>{o.username}</bdi></dd></div>
              <div><dt>الهاتف</dt><dd>{o.phone ? <a href={`tel:${o.phone}`}><bdi>{o.phone}</bdi></a> : 'غير مسجّل'}</dd></div>
              <div><dt>المحافظة</dt><dd>{o.provinces.length >= ALL_PROVINCES ? 'كل المحافظات' : o.provinces.join('، ') || '—'}</dd></div>
              {o.strayAreas?.length > 0 && <div><dt>مناطق معيّنة له خارج محافظته ({o.strayAreas.length})</dt><dd>{o.strayAreas.slice(0, 10).map(a => `${a.name} (${a.province})`).join('، ')}{o.strayAreas.length > 10 && ` +${o.strayAreas.length - 10}`}</dd></div>}
              <div><dt>المكتب</dt><dd>{o.office ?? '—'}</dd></div>
              <div><dt>الشركات</dt><dd>{o.companies.join('، ') || '—'}</dd></div>
              <div><dt>المدير</dt><dd>{o.managers.join('، ') || '—'}</dd></div>
              <div><dt>تاريخ إنشاء الحساب</dt><dd>{dateTime(o.createdAt)}</dd></div>
            </dl>

            {d.geo && <>
              <h3>تحديد الموقع</h3>
              <div className="apu-item">
                {d.geo.failing ? <b className="apu-warn">متعطل: {GEO_REASONS[d.geo.reason] ?? d.geo.reason}</b> : <b className="apu-on">تصلّح {ago(d.geo.fixedAt!)} ({dateTime(d.geo.fixedAt!)})</b>}
                <div className="apu-muted">{!d.geo.failing && <>كانت المشكلة: {GEO_REASONS[d.geo.reason] ?? d.geo.reason} · </>}بدأت {dateTime(d.geo.since)} · المحاولات الفاشلة: {d.geo.tries} · آخرها {dateTime(d.geo.lastAt)}</div>
              </div>
            </>}

            {!d.geo && d.geoTried && <>
              <h3>تحديد الموقع</h3>
              <div className="apu-item">{d.geoTried === 'never'
                ? <b className="apu-wait">لم يجرّب تحديد الموقع بعد</b>
                : <b className="apu-on">حدّد موقعه بنجاح{d.geoOkAt && ` · آخر نجاح مسجّل ${dateTime(d.geoOkAt)}`}</b>}</div>
            </>}

            <h3>سيرفي المندوب</h3>
            {!d.survey && !d.confirmed ? <span className="apu-muted">لم يُدخل أي طبيب أو صيدلية.</span> : (
              <dl className="apu-dt">
                <div><dt>الأطباء</dt><dd>{d.survey?.doctors ?? 0}</dd></div>
                <div><dt>الصيدليات</dt><dd>{d.survey?.pharmacies ?? 0}</dd></div>
                <div><dt>أدخل في الفترة المختارة</dt><dd>{(d.survey && newText(d.survey)) || 'لا شيء'}</dd></div>
                <div><dt>آخر إدخال</dt><dd>{d.survey?.lastAt ? <>{ago(d.survey.lastAt)} <small>({dateTime(d.survey.lastAt)})</small></> : '—'}</dd></div>
                {d.confirmed > 0 && <div><dt>أسماء مسجّلة سابقاً أكّدها</dt><dd>{d.confirmed}</dd></div>}
              </dl>
            )}

            <h3>الأجهزة</h3>
            {!d.devices.length && <span className="apu-muted">لم يُسجَّل جهاز بعد. يظهر عند أول استخدام بعد 27/12/2026.</span>}
            {d.devices.map(v => (
              <div className="apu-item" key={v.id}>
                <b>{v.label}</b>{v.ip && <span className="apu-muted"> · IP <bdi>{v.ip}</bdi></span>}
                <div className="apu-muted">أول استخدام {dateTime(v.firstAt)} · آخر استخدام {dateTime(v.lastAt)}</div>
                {v.alsoUsedBy.length > 0 && (
                  <div className="apu-warn">نفس الجهاز استُخدم لحساب: {v.alsoUsedBy.map((u, i) => (
                    <span key={u.id}>{i > 0 && '، '}<button type="button" onClick={() => onOpen(u.id)} style={{ border: 0, background: 'none', padding: 0, color: 'inherit', textDecoration: 'underline' }}>{u.name}</button></span>
                  ))}</div>
                )}
              </div>
            ))}

            {d.blocked.length > 0 && <>
              <h3>محاولات دخول مرفوضة</h3>
              {d.blocked.map((b, i) => <div className="apu-item" key={i}>{dateTime(b.at)} · {b.device ?? 'جهاز غير معروف'}{b.ip && <> · IP <bdi>{b.ip}</bdi></>}</div>)}
            </>}

            <h3>الجلسات في الفترة المختارة ({d.sessions.length})</h3>
            {!d.sessions.length && <span className="apu-muted">لم يدخل في هذه الفترة.</span>}
            {d.sessions.map((s, i) => (
              <div className="apu-item" key={i}>
                <b>{date(s.start)}</b> · من {time(s.start)} إلى {time(s.end)} · استخدام فعلي {dur(s.minutes)}
                <div className="apu-muted">
                  {[s.device, s.ip && `IP ${s.ip}`, s.login === 'quick' ? 'دخل باختيار الاسم' : s.login === 'password' ? 'دخل بكلمة المرور' : null, s.loggedOut && 'سجّل خروج'].filter(Boolean).join(' · ')}
                </div>
                {s.pages.length > 0 && <div>الصفحات: {s.pages.map(p => `${pageName(p.page)}${p.minutes ? ` (${dur(p.minutes)})` : ''}`).join('، ')}</div>}
                {s.opsCount > 0 && (
                  <details><summary>العمليات ({s.opsCount})</summary>
                    <ul>{s.ops.map((x, k) => <li key={k}>{time(x.at)} · {VERBS[x.action] ?? x.action}{x.module && ` · ${MODULES[x.module] ?? x.module}`}{x.details && ` · ${x.details}`}</li>)}</ul>
                    {s.opsCount > s.ops.length && <span className="apu-muted">تظهر أول {s.ops.length} عملية.</span>}
                  </details>
                )}
              </div>
            ))}
          </>
        )}
      </div>
    </div>,
    document.body,
  );
}
