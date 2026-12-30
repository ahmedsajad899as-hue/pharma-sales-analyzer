/**
 * رابط صفحة المهام في دوفايد مفلترة على طلبيات مندوب واحد المكتملة في فترة التقرير (طلب 2026-12-31).
 * يُفتح في متصفح المستخدم وبحسابه هو — لا طلب من سيرفرنا. الفلاتر نفسها التي تبنيها صفحتهم:
 * s/type/val (بحث بالرقم أو الاسم)، d/sdate/edate/datetype، f/status=1 (مكتمل)، tt/tasktype=1 (Order).
 */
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

export function dofiedOrdersUrl(ref: DofiedRef, period: [string, string] | null): string | null {
  const [type, val] = ref.id ? ['repid', String(ref.id)] : ['repname', (ref.name ?? '').trim()];
  if (!val) return null;
  const q: [string, string][] = [['page', 'tasks'], ['s', 'yes'], ['type', type], ['val', val]];
  if (period) q.push(['d', 'yes'], ['sdate', period[0]], ['edate', period[1]], ['datetype', 'created']);
  q.push(['f', 'yes'], ['status', '1'], ['tt', 'yes'], ['tasktype', '1']);
  // encodeURIComponent (%20) كما في روابطهم، لا «+»
  return `https://dofied.com/dashboard/index.php?${q.map(([k, v]) => `${k}=${encodeURIComponent(v)}`).join('&')}`;
}
