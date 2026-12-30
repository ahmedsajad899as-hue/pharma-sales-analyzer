import { dofiedUrl, type DofiedKind, type DofiedRef } from '../utils/dofiedLink';

/**
 * زر يفتح صفحة المندوب في دوفايد بتبويب جديد لنفس فترة التقرير (طلب 2026-12-31):
 *   D أخضر = طلبياته المكتملة (Order)، R أزرق = تقارير زياراته المكتملة (Report).
 * مفرّغ = لا رقم ولا اسم دوفايد معروف له، فالبحث باسمه في التطبيق بلا لاحقة المنطقة.
 */
const STYLE: Record<DofiedKind, { letter: string; color: string; what: string }> = {
  orders:  { letter: 'D', color: '#16a34a', what: 'مبيعات' },
  reports: { letter: 'R', color: '#2563eb', what: 'تقارير' },
};

export default function DofiedLink({ kind, info, label, period, size = 19, text = false }: {
  kind: DofiedKind; info?: DofiedRef | null; label: string; period: [string, string] | null;
  size?: number;
  /** زر بنص («تقارير دوفايد») بدل الحرف وحده */
  text?: boolean;
}) {
  const known = !!(info?.id || info?.name);
  const url = dofiedUrl(kind, known ? info! : { name: label.split(/\s*[-–/\\]\s*/)[0] }, period);
  if (!url) return null;
  const { letter, color, what } = STYLE[kind];
  const title = `فتح ${what} ${label} في دوفايد لنفس الفترة${known ? '' : ' — غير مربوط، البحث باسمه في التطبيق'}`;
  return (
    <a href={url} target="_blank" rel="noopener noreferrer" title={title} aria-label={title} onClick={e => e.stopPropagation()}
      style={{
        display: 'inline-flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0, verticalAlign: 'middle',
        ...(text ? { padding: '3px 10px', fontSize: 12 } : { width: size, height: size, fontSize: 11 }),
        marginInlineStart: text ? 0 : 6, borderRadius: 5, fontWeight: 800, lineHeight: 1.2, textDecoration: 'none',
        background: known ? color : '#fff', border: `1px solid ${known ? color : '#94a3b8'}`, color: known ? '#fff' : '#64748b',
      }}>{text ? `${what} دوفايد` : letter}</a>
  );
}
