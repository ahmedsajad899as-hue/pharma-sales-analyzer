/**
 * رابط صفحة المهام في دوفايد مفلترة على مندوب واحد في فترة التقرير: طلبياته المكتملة أو تقاريره (طلب 2026-12-31).
 * يُفتح في متصفح المستخدم وبحسابه هو — لا طلب من سيرفرنا. الفلاتر نفسها التي تبنيها صفحتهم:
 * s/type/val (بحث بالرقم أو الاسم)، d/sdate/edate/datetype، f/status=1 (مكتمل — للطلبيات فقط)، tt/tasktype (1 = Order، 8 = Report).
 */
export type DofiedKind = 'orders' | 'reports';
export interface DofiedRef { id?: string | null; name?: string | null }

/** شهر التقرير ← [أول يوم، آخر يوم]. «YYYY-MM@D» = لغاية يوم D. «كل الأشهر» = بلا تاريخ. */
export function dofiedPeriod(monthKey: string, fromDate = '', toDate = ''): [string, string] | null {
  if (monthKey === 'custom') {
    const a = fromDate || toDate, b = toDate || fromDate;
    return a ? [a, b] : null;
  }
  const m = /^(\d{4})-(\d{2})(?:@(\d{1,2}))?$/.exec(monthKey);
  if (!m) return null;
  const last = new Date(Date.UTC(+m[1], +m[2], 0)).getUTCDate();
  const day = m[3] ? Math.min(+m[3], last) : last;
  return [`${m[1]}-${m[2]}-01`, `${m[1]}-${m[2]}-${String(day).padStart(2, '0')}`];
}

export function dofiedUrl(kind: DofiedKind, ref: DofiedRef, period: [string, string] | null): string | null {
  const [type, val] = ref.id ? ['repid', String(ref.id)] : ['repname', (ref.name ?? '').trim()];
  if (!val) return null;
  const q: [string, string][] = [['page', 'tasks'], ['s', 'yes'], ['type', type], ['val', val]];
  if (period) q.push(['d', 'yes'], ['sdate', period[0]], ['edate', period[1]], ['datetype', 'created']);
  if (kind === 'orders') q.push(['f', 'yes'], ['status', '1']);
  q.push(['tt', 'yes'], ['tasktype', kind === 'orders' ? '1' : '8']);
  // encodeURIComponent (%20) كما في روابطهم، لا «+»
  return `https://dofied.com/dashboard/index.php?${q.map(([k, v]) => `${k}=${encodeURIComponent(v)}`).join('&')}`;
}
