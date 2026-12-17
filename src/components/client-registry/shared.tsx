import { createContext, useContext, useState } from 'react';

export type Channel = 'office' | 'mercato' | 'condition' | 'returns';
export interface Stat { n: number; qty: number; iqd: number }
export interface Client {
  id: number; kind: 'pharmacy' | 'hospital' | 'other'; name: string;
  areaName: string | null; areaLabel: string | null; province: string | null;
  address: string | null; phone: string | null; ownerName: string | null;
  lat: number | null; lng: number | null; locSource: 'manual' | 'field' | 'import' | null;
  inSurvey: boolean; inField: boolean; inImport: boolean; doctors: number; status: 'active' | 'closed'; closedReason: string | null;
  source: string; hasNotes: boolean; aka: string[];
  ch?: Partial<Record<Channel, Stat>>; last?: number; visits?: number; lastVisit?: number; orders?: number;
}
export interface Overview {
  caps: { manage: boolean; warehouses: boolean };
  accounts: { id: number; name: string; own: boolean }[];
  doctorsTotal: number;
  months: string[]; clients: Client[];
  totals: Record<'linked' | 'unlinked' | 'warehouses' | 'ignored' | 'noName', Stat> & { undatedRows: number };
  unlinkedNames: number; visitsLinked: number; visitsUnlinked: number;
}

export type Call = <T = any>(path: string, method?: string, body?: unknown) => Promise<T>;
interface Ctx {
  call: Call;
  /** استعلام الفترة الحالية: from=YYYY-MM&to=YYYY-MM أو '' */
  period: string;
  clients: Client[];
  provinces: string[];
  /** السوبر أدمن: دمج وحذف ومصادر وسجل */
  manage: boolean;
  open: (id: number) => void;
  /** بعد أي حفظ: يعيد تحميل القائمة في الخلفية */
  changed: (msg?: string) => void;
  fail: (e: unknown) => void;
}
export const RegistryCtx = createContext<Ctx>(null as unknown as Ctx);
export const useRegistry = () => useContext(RegistryCtx);

export const CHANNEL_LABEL: Record<Channel, string> = { office: 'المكتب', mercato: 'ميركاتو', condition: 'اللكوديشن', returns: 'إرجاع' };
export const SOURCE_LABEL: Record<string, string> = { ...CHANNEL_LABEL, visits: 'زيارات', orders: 'طلبيات', doctors: 'صيدليات الأطباء', import: 'ملفات مرفوعة' };
export const KIND_LABEL: Record<Client['kind'], string> = { pharmacy: 'صيدلية', hospital: 'مستشفى / مركز', other: 'أخرى' };

export const soldRows = (c: Client) => (c.ch?.office?.n ?? 0) + (c.ch?.mercato?.n ?? 0) + (c.ch?.condition?.n ?? 0);
export const isSold = (c: Client) => soldRows(c) > 0;
export const isVisited = (c: Client) => (c.visits ?? 0) > 0;
export const netIqd = (c: Client) =>
  (c.ch?.office?.iqd ?? 0) + (c.ch?.mercato?.iqd ?? 0) + (c.ch?.condition?.iqd ?? 0) - (c.ch?.returns?.iqd ?? 0);
/** ما يدخل حساب التغطية: الصيدليات المفتوحة، والمغلقة التي لها مبيع أو زيارة في الفترة */
export const inCoverage = (c: Client) => c.kind === 'pharmacy' && (c.status === 'active' || isSold(c) || isVisited(c));

export const num = (n: number) => Math.round(n).toLocaleString('en');
export const pct = (a: number, b: number) => (b ? `${(a / b * 100).toFixed(a && a / b < 0.1 ? 1 : 0)}%` : '—');
export const money = (n: number) => {
  const a = Math.abs(n);
  if (a >= 1e9) return `${(n / 1e9).toFixed(2)} مليار`;
  if (a >= 1e6) return `${(n / 1e6).toFixed(1)} مليون`;
  return num(n);
};
export const day = (t?: number | string | null) => (t ? new Date(t).toLocaleDateString('en-GB') : '—');

/** نفس تطبيع الخادم تقريباً — للبحث داخل القائمة فقط */
export const fold = (s: string | null | undefined) => String(s ?? '')
  .replace(/[أإآٱ]/g, 'ا').replace(/ة/g, 'ه').replace(/ى/g, 'ي').replace(/[ًٌٍَُِّْـ]/g, '')
  .toLowerCase().replace(/\s+/g, ' ').trim();

export function Modal({ title, onClose, children, wide }: { title: string; onClose: () => void; children: React.ReactNode; wide?: boolean }) {
  return (
    <div className="cr-overlay" onMouseDown={e => { if (e.target === e.currentTarget) onClose(); }}>
      <div className={`cr-modal${wide ? ' cr-modal-wide' : ''}`} role="dialog" aria-modal="true" aria-label={title}>
        <div className="cr-modal-head">
          <strong>{title}</strong>
          <button className="cr-btn" onClick={onClose} aria-label="إغلاق">✕</button>
        </div>
        <div className="cr-modal-body">{children}</div>
      </div>
    </div>
  );
}

/** اختيار زبون من القاعدة بالبحث */
export function ClientPicker({ onPick, exclude, initial = '' }: { onPick: (c: Client) => void; exclude?: number; initial?: string }) {
  const { clients } = useRegistry();
  const [q, setQ] = useState(initial);
  const words = fold(q).split(' ').filter(Boolean);
  const hits = words.length
    ? clients.filter(c => c.id !== exclude && words.every(w => fold(`${c.name} ${c.areaName ?? ''} ${c.province ?? ''} ${c.aka.join(' ')}`).includes(w))).slice(0, 30)
    : [];
  return (
    <div>
      <input className="cr-input" style={{ width: '100%' }} autoFocus placeholder="ابحث بالاسم أو المنطقة…" value={q} onChange={e => setQ(e.target.value)} />
      <div className="cr-pick-list">
        {hits.map(c => (
          <button key={c.id} className="cr-pick" onClick={() => onPick(c)}>
            <b>{c.name}</b><span>{[c.areaName, c.province].filter(Boolean).join(' — ') || 'بلا منطقة'}</span>
          </button>
        ))}
        {words.length > 0 && !hits.length && <div className="cr-muted" style={{ padding: 10 }}>لا نتيجة</div>}
      </div>
    </div>
  );
}
