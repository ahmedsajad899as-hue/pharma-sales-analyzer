import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { useBackHandler } from '../hooks/useBackHandler';
import { usePageActive } from '../context/PageActiveContext';
import { NAV_ITEMS } from '../config/featureConfig';
import './AppUsage.css';

// «سجل الدخول» — مشترك بين السوبر أدمن (/api/sa/app-usage) وموظف المكتب (/api/app-usage).
// السيرفر: server/modules/app-usage
interface PageUse { page: string; minutes: number; views: number }
interface Owner {
  id: number; name: string; username: string; role: string; repKind: string | null; phone: string | null;
  isActive: boolean; createdAt: string; office: string | null; companies: string[];
}
interface UserRow extends Owner {
  lastSeenAt: string | null; sessions: number; minutes: number; ops: number; devices: number; device: string | null; pages: PageUse[];
}
interface Session {
  start: string; end: string; minutes: number; pages: PageUse[]; opsCount: number;
  ops: { at: string; action: string; module: string | null; details: string | null }[];
  login: 'quick' | 'password' | null; loggedOut: boolean; device: string | null; ip: string | null;
}
interface Detail {
  owner: Owner & { managers: string[] };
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
const dur = (m: number) => (m < 1 ? '< 1 د' : m < 60 ? `${m} د` : `${Math.floor(m / 60)} س${m % 60 ? ` ${m % 60} د` : ''}`);
const isNow = (iso: string | null) => !!iso && Date.now() - new Date(iso).getTime() < 5 * 60_000;

function Seg<T extends string>({ value, options, onChange, label }: { value: T; options: readonly (readonly [T, string])[]; onChange: (v: T) => void; label: string }) {
  return (
    <div className="apu-seg" role="group" aria-label={label}>
      {options.map(([v, l]) => <button key={v} type="button" aria-pressed={v === value} onClick={() => onChange(v)}>{l}</button>)}
    </div>
  );
}

const PRESETS = [['0', 'اليوم'], ['1', 'أمس'], ['7', '7 أيام'], ['30', '30 يوم']] as const;
type Preset = typeof PRESETS[number][0] | 'custom';
const presetRange = (p: string) => (p === '1' ? { from: day(1), to: day(1) } : { from: day(Math.max(0, Number(p) - 1)), to: day() });

export default function AppUsage({ base, token, extra }: { base: string; token: string | null; extra?: ReactNode }) {
  const [preset, setPreset] = useState<Preset>('0');
  const [range, setRange] = useState(() => presetRange('0'));
  const [show, setShow] = useState<'in' | 'out' | 'all'>('in');
  const [q, setQ] = useState('');
  const [rows, setRows] = useState<UserRow[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [openId, setOpenId] = useState<number | null>(null);
  const [tick, setTick] = useState(0);
  const active = usePageActive();
  const close = useCallback(() => setOpenId(null), []);
  useBackHandler([[active && openId !== null, close]]);

  useEffect(() => {
    if (!active) return;
    const ctl = new AbortController();
    setBusy(true); setError('');
    fetch(`${base}?from=${range.from}&to=${range.to}`, { headers: { Authorization: `Bearer ${token}` }, signal: ctl.signal })
      .then(r => r.json())
      .then(j => { if (j.data) setRows(j.data.users); else setError(j.error || 'تعذّر جلب السجل'); setBusy(false); })
      .catch(e => { if (e.name === 'AbortError') return; setError('تعذّر الاتصال بالسيرفر. حاول مجدداً.'); setBusy(false); });
    return () => ctl.abort();
  }, [base, token, range, tick, active]);

  const entered = rows?.filter(u => u.sessions > 0).length ?? 0;
  const list = useMemo(() => {
    const words = q.trim().toLowerCase().split(/\s+/).filter(Boolean);
    return (rows ?? []).filter(u => {
      // الحساب المعطّل الذي لم يدخل لا يُعدّ غائباً
      if (show === 'in' ? !u.sessions : show === 'out' && (u.sessions > 0 || !u.isActive)) return false;
      const hay = [u.name, u.username, u.phone, roleOf(u), ...u.companies].join(' ').toLowerCase();
      return words.every(w => hay.includes(w));
    });
  }, [rows, show, q]);

  const custom = (k: 'from' | 'to', v: string) => { if (v) { setPreset('custom'); setRange(r => ({ ...r, [k]: v })); } };

  return (
    <div className="apu" dir="rtl">
      <div className="apu-bar">
        <Seg label="الفترة" value={preset} options={PRESETS as readonly (readonly [Preset, string])[]} onChange={p => { setPreset(p); setRange(presetRange(p)); }} />
        <input type="date" aria-label="من تاريخ" value={range.from} max={day()} onChange={e => custom('from', e.target.value)} />
        <input type="date" aria-label="إلى تاريخ" value={range.to} max={day()} onChange={e => custom('to', e.target.value)} />
        <button type="button" className="apu-btn" disabled={busy} onClick={() => setTick(t => t + 1)}>{busy ? 'جارٍ التحديث…' : 'تحديث'}</button>
        {extra}
      </div>
      <div className="apu-bar">
        <Seg label="العرض" value={show} onChange={setShow}
          options={[['in', `دخلوا ${rows ? entered : ''}`], ['out', `لم يدخلوا ${rows ? rows.filter(u => !u.sessions && u.isActive).length : ''}`], ['all', 'الكل']] as const} />
        <input type="search" aria-label="بحث" placeholder="الاسم أو الهاتف أو الشركة" value={q} onChange={e => setQ(e.target.value)} />
      </div>

      {error && <p role="alert" className="apu-err">{error}</p>}
      {!rows ? !error && <p>جارٍ التحميل…</p> : (
        <div className="apu-list">
          <div className="apu-row apu-head" aria-hidden="true">
            <span>صاحب الحساب</span><span>آخر ظهور</span><span>الجلسات</span><span>المدة</span><span>أكثر ما استخدم</span><span>الجهاز</span>
          </div>
          {list.map(u => (
            <button type="button" className="apu-row" key={u.id} onClick={() => setOpenId(u.id)}>
              <span><b>{u.name}</b><small>{roleOf(u)}{u.companies[0] ? ` · ${u.companies[0]}` : ''}{u.isActive ? '' : ' · معطّل'}</small></span>
              <span>{isNow(u.lastSeenAt) ? <span className="apu-on">متصل الآن</span> : u.lastSeenAt ? dateTime(u.lastSeenAt) : 'لم يدخل أبداً'}</span>
              <span><span className="apu-k">الجلسات: </span>{u.sessions}</span>
              <span><span className="apu-k">المدة: </span>{u.sessions ? dur(u.minutes) : '—'}</span>
              <span>{u.pages.slice(0, 3).map(p => pageName(p.page)).join('، ') || '—'}{u.pages.length > 3 && <small> +{u.pages.length - 3}</small>}</span>
              <span>{u.device ?? '—'}{u.devices > 1 && <small> · {u.devices} أجهزة</small>}</span>
            </button>
          ))}
          {!list.length && <div className="apu-row" style={{ display: 'block' }}>{q ? 'لا نتائج لهذا البحث.' : show === 'in' ? 'لم يدخل أحد في هذه الفترة.' : 'لا توجد حسابات.'}</div>}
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
              <div><dt>المكتب</dt><dd>{o.office ?? '—'}</dd></div>
              <div><dt>الشركات</dt><dd>{o.companies.join('، ') || '—'}</dd></div>
              <div><dt>المدير</dt><dd>{o.managers.join('، ') || '—'}</dd></div>
              <div><dt>تاريخ إنشاء الحساب</dt><dd>{dateTime(o.createdAt)}</dd></div>
            </dl>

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
