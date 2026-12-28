// صياغة مشتركة بين «سجل الدخول» وحالة المندوبين عند التيم ليدر
export const GEO_REASONS: Record<string, string> = {
  denied: 'إذن الموقع مرفوض', accuracy: 'دقة الموقع ضعيفة', timeout: 'لم تصل إشارة الموقع', unsupported: 'المتصفح لا يدعم الموقع',
};
export const count = (n: number, one: string, two: string, few: string, many: string) => (n === 1 ? one : n === 2 ? two : n <= 10 ? `${n} ${few}` : `${n} ${many}`);
export function ago(iso: string) {
  const m = Math.floor((Date.now() - new Date(iso).getTime()) / 60_000);
  if (m < 1) return 'الآن';
  if (m < 60) return `قبل ${count(m, 'دقيقة', 'دقيقتين', 'دقائق', 'دقيقة')}`;
  const h = Math.floor(m / 60);
  if (h < 24) return `قبل ${count(h, 'ساعة', 'ساعتين', 'ساعات', 'ساعة')}`;
  return `قبل ${count(Math.floor(h / 24), 'يوم', 'يومين', 'أيام', 'يوماً')}`;
}
/** يوم بغداد YYYY-MM-DD */
export const baghdadDay = (t: number) => new Date(t + 3 * 3600_000).toISOString().slice(0, 10);
