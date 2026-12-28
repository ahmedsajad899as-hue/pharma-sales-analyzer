// حالة الفريق في «المستخدمين» عند التيم ليدر ومدير الشركة: هل دخل التطبيق، وهل يعمل عنده الموقع.
// السيرفر: GET /api/company-members/usage (server/modules/app-usage/app-usage.service.js)
import { useEffect, useState } from 'react';
import { usePageActive } from '../context/PageActiveContext';
import { GEO_REASONS, ago, baghdadDay } from '../lib/usageFormat';
import './TeamUsage.css';

export interface MemberUsage {
  id: number; lastSeenAt: string | null;
  /** null = لا يُطلب منه تحديد موقع */
  geo: 'ok' | 'failing' | 'never' | null;
  geoAt: string | null; geoReason: string | null;
}
export type UsageMap = Map<number, MemberUsage>;
export type UsageFilter = 'today' | 'absent' | 'geoBad' | 'geoNever';

const REFRESH_MS = 60_000;

/** تُجلب مستقلة عن القائمة وتتجدد وحدها ما دامت الصفحة ظاهرة. */
export function useTeamUsage(token: string | null, enabled: boolean) {
  const [usage, setUsage] = useState<UsageMap | null>(null);
  const [failed, setFailed] = useState(false);
  const active = usePageActive();
  useEffect(() => {
    if (!enabled || !active) return;
    const ctl = new AbortController();
    const load = () => {
      if (document.visibilityState !== 'visible') return;
      fetch('/api/company-members/usage', { headers: { Authorization: `Bearer ${token}` }, signal: ctl.signal })
        .then(r => (r.ok ? r.json() : Promise.reject(new Error(String(r.status)))))
        .then(j => { setUsage(new Map((j.data as MemberUsage[]).map(u => [u.id, u]))); setFailed(false); })
        .catch(e => { if (e.name !== 'AbortError') setFailed(true); });
    };
    load();
    const timer = window.setInterval(load, REFRESH_MS);
    document.addEventListener('visibilitychange', load);
    return () => { ctl.abort(); window.clearInterval(timer); document.removeEventListener('visibilitychange', load); };
  }, [token, enabled, active]);
  return { usage, failed: failed && !usage };
}

const seenToday = (u?: MemberUsage) => !!u?.lastSeenAt && baghdadDay(new Date(u.lastSeenAt).getTime()) === baghdadDay(Date.now());
const TESTS: Record<UsageFilter, (u?: MemberUsage) => boolean> = {
  today: seenToday, absent: u => !seenToday(u), geoBad: u => u?.geo === 'failing', geoNever: u => u?.geo === 'never',
};
export const matchUsage = (u: MemberUsage | undefined, f: UsageFilter | null) => !f || TESTS[f](u);

const FILTERS: [UsageFilter, string][] = [
  ['today', 'دخل اليوم'], ['absent', 'لم يدخل اليوم'], ['geoBad', 'الموقع لا يعمل'], ['geoNever', 'لم يجرّب الموقع'],
];

/** ملخص الفريق؛ الضغط على رقم يعرض أصحابه فقط، والضغط ثانية يعيد الكل. */
export function UsageFilterBar({ usage, ids, value, onChange }: { usage: UsageMap; ids: number[]; value: UsageFilter | null; onChange: (f: UsageFilter | null) => void }) {
  return (
    <div className="tu-bar" role="group" aria-label="حالة المندوبين">
      {FILTERS.map(([f, label]) => (
        <button key={f} type="button" className={`is-${f}`} aria-pressed={value === f} onClick={() => onChange(value === f ? null : f)}>
          <b>{ids.filter(id => TESTS[f](usage.get(id))).length}</b><span>{label}</span>
        </button>
      ))}
    </div>
  );
}

/** تحت اسم المندوب: الدخول ثم الموقع. */
export function UsageLine({ u }: { u?: MemberUsage }) {
  if (!u) return null;
  const online = !!u.lastSeenAt && Date.now() - new Date(u.lastSeenAt).getTime() < 5 * 60_000;
  return (
    <span className="tu-line">
      {!u.lastSeenAt ? <span className="tu-bad">لم يدخل أبداً</span>
        : <span className={seenToday(u) ? 'tu-ok' : 'tu-wait'}>{online ? 'متصل الآن' : `آخر دخول ${ago(u.lastSeenAt)}`}</span>}
      {u.geo === 'ok' && <span className="tu-ok">الموقع يعمل</span>}
      {u.geo === 'failing' && <span className="tu-bad">الموقع لا يعمل</span>}
      {u.geo === 'never' && <span className="tu-wait">لم يجرّب الموقع</span>}
    </span>
  );
}

/** في تفاصيل المندوب: سبب تعطل الموقع أو آخر نجاح. */
export function GeoDetail({ u }: { u?: MemberUsage }) {
  if (!u?.geo) return null;
  return (
    <span><small>الموقع</small><b>{u.geo === 'never' ? 'لم يجرّب بعد'
      : u.geo === 'ok' ? `يعمل${u.geoAt ? `، آخر نجاح ${ago(u.geoAt)}` : ''}`
        : `${GEO_REASONS[u.geoReason ?? ''] ?? 'لا يعمل'}${u.geoAt ? `، آخر محاولة ${ago(u.geoAt)}` : ''}`}</b></span>
  );
}
