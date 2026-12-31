import { useEffect, useState } from 'react';
import { useAuth } from '../context/AuthContext';

/**
 * فترات المندوب (server/lib/repPeriods.js):
 * - بداية احتساب المبيعات: حساب جديد لا يُحسب له ما بيع قبل إنشائه.
 * - أسماء أصحاب الحساب السابقين: «مندوب جديد» استلم الحساب ← الأشهر القديمة تعرض الاسم القديم.
 */

const API = import.meta.env.VITE_API_URL || '';

type PeriodSold = { totalQuantity: number; totalValue: number; orderCount: number };

export interface RepPeriod {
  start: string | null;               // YYYY-MM-DD
  source: 'manual' | 'account' | 'handover' | 'all' | null;
  /** sold: مبيع صاحب الحساب السابق داخل المدى المعروض. */
  names: { name: string; until: string; endsAt: string; sold?: PeriodSold }[];
  /** استلم الحساب داخل المدى المعروض: مبيعه من يوم مباشرته (المعروض = الشهر كاملاً). */
  since?: PeriodSold;
}

export type RenameChoice = { mode: 'same' | 'new'; from: string };

const todayYmd = () => {
  const d = new Date(Date.now() + 3 * 3600000); // بغداد
  return d.toISOString().slice(0, 10);
};

const fmtDay = (ymd: string | null | undefined) => {
  if (!ymd) return '';
  const [y, m, d] = ymd.split('-');
  return `${Number(d)}/${Number(m)}/${y}`;
};

/** كل المندوبين ذوي القيد أو تاريخ الأسماء — قائمة صغيرة تُجلب مرة. */
export function useRepPeriods(enabled = true) {
  const { token } = useAuth();
  const [byId, setById] = useState<Record<number, RepPeriod>>({});
  useEffect(() => {
    if (!enabled || !token) return;
    let alive = true;
    fetch(`${API}/api/scientific-reps/periods`, { headers: { Authorization: `Bearer ${token}` } })
      .then(r => r.json())
      .then(j => { if (alive && j?.success) setById(j.data.reps ?? {}); })
      .catch(() => { /* تجميلي — بدونه يظهر الاسم الحالي */ });
    return () => { alive = false; };
  }, [token, enabled]);
  return byId;
}

/** اسم صاحب الحساب عند نهاية المدى [from, to] (نفس nameForRange في الخادم). */
export function periodName(currentName: string, p: RepPeriod | undefined, to?: string | null): string {
  if (!p?.names?.length) return currentName;
  const end = to || todayYmd();
  const holder = [...p.names].sort((a, b) => a.endsAt.localeCompare(b.endsAt)).find(h => end < h.endsAt);
  return holder?.name ?? currentName;
}

/** «جديد من 30/11/2026» — المندوب لم يكن موجوداً قبل نهاية المدى المعروض؟ */
export function startsAfter(p: RepPeriod | undefined, to?: string | null): boolean {
  return !!(p?.start && to && to < p.start);
}

/**
 * مرّ أسبوع على بداية الاحتساب التلقائية (إنشاء الحساب / تغيير الاسم) ← لا داعي لتذكير المستخدمين
 * بها (طلب 2026-12-25). الاحتساب نفسه لا يتغيّر. التاريخ اليدوي يبقى ظاهراً.
 */
const NOTE_DAYS = 7;
const noteExpired = (p: RepPeriod) => p.source !== 'manual' && !!p.start
  && Date.parse(todayYmd()) - Date.parse(p.start) >= NOTE_DAYS * 86400000;

/** سطر توضيحي تحت تقرير المندوب. */
export function RepPeriodNote({ period, name, returns, fmtValue }: {
  period: (RepPeriod & { formerNames?: string[] }) | null | undefined; name: string;
  /** نفس الفترات من تقرير الإرجاع — تُطرح قيمها (المبيع والإرجاع تقريران). */
  returns?: RepPeriod | null; fmtValue?: (n: number) => string;
}) {
  if (!period) return null;
  const parts: string[] = [];
  const net = (sold: PeriodSold, ret?: PeriodSold) => {
    const v = sold.totalValue - (ret?.totalValue ?? 0);
    return `${fmtValue ? fmtValue(v) : Math.round(v).toLocaleString('en-US')} (${sold.orderCount} طلبية)`;
  };
  if (period.start && period.since) {
    parts.push(`${name} باشر يوم ${fmtDay(period.start)}. الأرقام المعروضة تشمل ما قبل مباشرته، وصافي المبيع من هذا التاريخ: ${net(period.since, returns?.since)}.`);
  } else if (period.start && !noteExpired(period) && (period.source === 'account' || period.source === 'manual' || period.source === 'handover')) {
    parts.push(`مبيعات ${name} تُحتسب من ${fmtDay(period.start)}${period.source === 'account' ? ' (تاريخ إنشاء الحساب)' : period.source === 'handover' ? ' (تاريخ المباشرة)' : ''}${period.source === 'handover' ? '.' : ' — ما قبله لا يُحسب له.'}`);
  }
  for (const [i, h] of (period.names ?? []).entries()) {
    if (h.name === name) continue;
    parts.push(`الحساب كان باسم «${h.name}» حتى ${fmtDay(h.until)}${h.sold ? `، وصافي مبيعه في الفترة المعروضة: ${net(h.sold, returns?.names?.[i]?.sold)}` : ''}.`);
  }
  if (!parts.length) return null;
  return (
    <div style={{ margin: '6px 0', padding: '6px 12px', background: '#fffbeb', border: '1px solid #fde68a', borderRadius: 8, fontSize: 12, color: '#92400e', lineHeight: 1.7 }}>
      {parts.map((t, i) => <div key={i}>ℹ️ {t}</div>)}
    </div>
  );
}

/**
 * سؤال عند تغيير اسم حساب مندوب: نفس المندوب (تصحيح الاسم) أم مندوب جديد استلم الحساب؟
 */
export function RenameModeDialog({ oldName, newName, onCancel, onConfirm }: {
  oldName: string; newName: string; onCancel: () => void; onConfirm: (c: RenameChoice) => void;
}) {
  const [mode, setMode] = useState<'same' | 'new' | null>(null);
  const [from, setFrom] = useState(todayYmd());
  const opt = (k: 'same' | 'new', title: string, hint: string) => (
    <button type="button" onClick={() => setMode(k)} style={{
      textAlign: 'right', padding: '10px 12px', borderRadius: 10, cursor: 'pointer', width: '100%',
      border: `2px solid ${mode === k ? '#2563eb' : '#e2e8f0'}`, background: mode === k ? '#eff6ff' : '#fff',
    }}>
      <div style={{ fontSize: 14, fontWeight: 800, color: '#0f172a' }}>{title}</div>
      <div style={{ fontSize: 12, color: '#64748b', marginTop: 3, lineHeight: 1.6 }}>{hint}</div>
    </button>
  );
  return (
    <div className="modal-overlay" style={{ zIndex: 3000 }} onClick={onCancel}>
      <div className="modal" style={{ maxWidth: 460, width: '95vw' }} onClick={e => e.stopPropagation()} dir="rtl">
        <div className="modal-header">
          <h2 style={{ fontSize: 16 }}>تغيير الاسم: هل هو نفس المندوب؟</h2>
          <button className="modal-close" onClick={onCancel}>✕</button>
        </div>
        <div className="modal-body" style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
          <div style={{ fontSize: 13, color: '#334155' }}>
            من <b>«{oldName}»</b> إلى <b>«{newName}»</b>
          </div>
          {opt('same', '✏️ نفس المندوب — تصحيح أو تعديل الاسم', 'كل المبيعات السابقة والحالية تظهر بالاسم الجديد، والاسم القديم يبقى مربوطاً به في الملفات.')}
          {opt('new', '🆕 مندوب جديد استلم هذا الحساب', 'شهر الاستلام يظهر كاملاً مع بيان المبيع من تاريخ المباشرة، ومبيع المندوب القديم يبقى محسوباً للتيم ليدر والشركة. يُفصل ربط دوفايد وميركاتو القديم ويُبحث عن ربط يناسب الاسم الجديد.')}
          <div style={{ fontSize: 12, color: '#b45309' }}>🔑 اسم الدخول يتغيّر أيضاً إلى الاسم الجديد — أبلغ صاحب الحساب.</div>
          {mode === 'new' && (
            <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 13, color: '#334155' }}>
              يستلم الحساب من
              <input type="date" value={from} onChange={e => setFrom(e.target.value)}
                style={{ padding: '6px 8px', border: '1px solid #cbd5e1', borderRadius: 8, fontSize: 13 }} />
            </label>
          )}
        </div>
        <div className="modal-footer">
          <button className="btn btn--secondary" onClick={onCancel}>إلغاء</button>
          <button className="btn btn--primary" disabled={!mode || (mode === 'new' && !from)}
            onClick={() => mode && onConfirm({ mode, from })}>متابعة الحفظ</button>
        </div>
      </div>
    </div>
  );
}

/**
 * بداية احتساب المبيعات في نموذج تعديل الحساب. value: '' تلقائي | 'all' | 'YYYY-MM-DD'.
 * onLoaded يمرّر القيمة الأصلية كي يرسل الأب salesFrom فقط إن تغيّرت.
 */
export function SalesStartField({ userId, value, onChange, onLoaded, url, token: tokenProp, briefLabel }: {
  userId: number; value: string | null; onChange: (v: string) => void; onLoaded: (v: string | null) => void;
  /** السوبر أدمن: رمزه ومساره الخاصان (/api/sa/users/:id/sales-start). */
  url?: string; token?: string | null;
  /** نافذة الحساب المختصرة: العنوان بجانب الأزرار، وتحته ما يخص هذا الحساب فقط. يختفي العنوان إن لم يكن حساب مندوب. */
  briefLabel?: string;
}) {
  const auth = useAuth();
  const token = tokenProp ?? auth.token;
  const [info, setInfo] = useState<{ value: string; auto: string | null; autoSource?: string | null } | null | undefined>(undefined);
  useEffect(() => {
    let alive = true;
    fetch(`${API}${url ?? `/api/scientific-reps/user-period/${userId}`}`, { headers: { Authorization: `Bearer ${token}` } })
      .then(r => r.json())
      .then(j => {
        if (!alive) return;
        const d = j?.success ? j.data : null;
        setInfo(d ? { value: d.value ?? '', auto: d.auto ?? null, autoSource: d.autoSource ?? null } : null);
        onLoaded(d ? (d.value ?? '') : null);
      })
      .catch(() => { if (alive) { setInfo(null); onLoaded(null); } });
    return () => { alive = false; };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [userId, token]);
  if (info === null) return null;          // ليس حساب مندوب
  if (info === undefined || value === null) return <div style={{ fontSize: 12, color: '#94a3b8' }}>…</div>;
  const kind = value === '' ? 'auto' : value === 'all' ? 'all' : 'date';
  const btn = (k: string, label: string, next: string) => (
    <button type="button" onClick={() => onChange(next)} style={{
      flex: 1, padding: '7px 8px', borderRadius: 8, cursor: 'pointer', fontSize: 12, fontWeight: 700,
      border: `1.5px solid ${kind === k ? '#2563eb' : '#e2e8f0'}`, background: kind === k ? '#eff6ff' : '#fff',
      color: kind === k ? '#1d4ed8' : '#64748b',
    }}>{label}</button>
  );
  return (
    <div>
      <div className={briefLabel ? 'ua-line' : undefined} style={briefLabel ? undefined : { display: 'flex', gap: 6 }}>
        {briefLabel && <span className="ua-label">{briefLabel}</span>}
        {btn('auto', 'تلقائي', '')}
        {btn('date', 'من تاريخ', kind === 'date' ? value : (info.auto || todayYmd()))}
        {btn('all', 'كل المبيعات', 'all')}
      </div>
      {kind === 'date' && (
        <input type="date" value={value} onChange={e => onChange(e.target.value)}
          style={{ marginTop: 6, padding: '6px 8px', border: '1px solid #cbd5e1', borderRadius: 8, fontSize: 13 }} />
      )}
      <small style={{ display: 'block', color: '#64748b', fontSize: 11.5, marginTop: 4, lineHeight: 1.6 }}>
        {kind === 'auto' && briefLabel && (info.auto
          ? (info.autoSource === 'handover' ? `من يوم مباشرته ${fmtDay(info.auto)}، وشهر الاستلام يظهر كاملاً.` : `من تاريخ إنشاء الحساب ${fmtDay(info.auto)}.`)
          : 'حساب قديم: كل مبيعاته تُحسب.')}
        {kind === 'auto' && !briefLabel && (<>
          <b>تلقائي</b> = يُحسب المبيع من تاريخ إنشاء الحساب، وإن استلم الحساب مندوب جديد يُعرض شهر الاستلام كاملاً مع بيان المبيع من تاريخ المباشرة.
          <br />
          {info.auto
            ? (info.autoSource === 'handover' ? `هذا الحساب: باشر المندوب يوم ${fmtDay(info.auto)}.` : `هذا الحساب: يُحسب مبيعه من ${fmtDay(info.auto)} (تاريخ إنشاء الحساب).`)
            : 'هذا الحساب: قديم (قبل 2026-11-01) ولم يُغيَّر اسمه لمندوب جديد — كل مبيعاته تُحسب.'}
        </>)}
        {kind === 'date' && 'المبيع قبل هذا التاريخ لا يُحسب لهذا المندوب.'}
        {kind === 'all' && 'كل المبيعات تُحسب بلا قيد تاريخ.'}
      </small>
    </div>
  );
}
