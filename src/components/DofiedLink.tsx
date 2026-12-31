import { useState } from 'react';
import { ClipboardList, ShoppingCart } from 'lucide-react';
import { dofiedSessionLikely, dofiedUrl, markDofiedOpened, type DofiedKind, type DofiedRef } from '../utils/dofiedLink';
import DofiedLoginSheet from './DofiedLoginSheet';

/**
 * زر يفتح صفحة المندوب في دوفايد بتبويب جديد لنفس فترة التقرير (طلب 2026-12-31):
 *   السلة = طلبياته المكتملة (Order)، القائمة = تقارير زياراته المكتملة (Report).
 * أيقونة رمادية خفيفة بلا خلفية، تتلوّن عند المرور. حالة الربط لا تظهر هنا: نقطة حمراء
 * بجانب اسم غير المربوط فقط (ExternalLinkMark quiet). غير المربوط يُبحث عنه باسمه في التطبيق.
 */
const STYLE = {
  orders:  { Icon: ShoppingCart,  color: '#16a34a', what: 'مبيعات' },
  reports: { Icon: ClipboardList, color: '#2563eb', what: 'تقارير' },
} as const;

export default function DofiedLink({ kind, info, label, period, size = 14, text = false }: {
  kind: DofiedKind; info?: DofiedRef | null; label: string; period: [string, string] | null;
  size?: number;
  /** أيقونة مع نص («تقارير دوفايد») */
  text?: boolean;
}) {
  const [hover, setHover] = useState(false);
  const [askLogin, setAskLogin] = useState(false);
  const known = !!(info?.id || info?.name);
  const url = dofiedUrl(kind, known ? info! : { name: label.split(/\s*[-–/\\]\s*/)[0] }, period);
  if (!url) return null;
  const { Icon, color, what } = STYLE[kind];
  const title = `فتح ${what} ${label} في دوفايد لنفس الفترة${known ? '' : ' — غير مربوط، البحث باسمه في التطبيق'}`;
  return (<>
    <a href={url} target="_blank" rel="noopener noreferrer" title={title} aria-label={title} onClick={e => {
        e.stopPropagation();
        if (dofiedSessionLikely()) markDofiedOpened();
        else { e.preventDefault(); setAskLogin(true); }
      }}
      onMouseEnter={() => setHover(true)} onMouseLeave={() => setHover(false)}
      style={{
        display: 'inline-flex', alignItems: 'center', gap: 4, flexShrink: 0, verticalAlign: 'middle',
        padding: text ? '2px 4px' : 3, marginInlineStart: text ? 0 : 3, lineHeight: 1,
        fontSize: 12, fontWeight: 600, textDecoration: 'none', color: hover ? color : '#94a3b8', transition: 'color .15s',
      }}>
      <Icon size={size} strokeWidth={1.8} />{text && `${what} دوفايد`}
    </a>
    {askLogin && <DofiedLoginSheet url={url} what={what} label={label} onClose={() => setAskLogin(false)} />}
  </>);
}
