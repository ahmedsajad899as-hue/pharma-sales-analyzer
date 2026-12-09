import { useCallback, useEffect, useMemo, useState } from 'react';

// ════════════════════════════════════════════════════════════════════════════
// «التأكيدات» — كل تأكيد اسم موجود (طبيب/صيدلية) من المندوبين: مَن أكّد، متى،
// وموقعه لحظة التأكيد وبعده عن موقع السجل. التأكيدات المتعددة تُحفظ كلها.
// التأكيد الذي غيّر معلومات الاسم (أو تعديل مندوب على سجل ليس له) يظهر «بانتظار
// المراجعة»: موظف المكتب / مدير الشركة / السوبر أدمن يعتمده أو يلغيه فتعود
// القيم القديمة.
// apiBase: /api/rep-field-survey أو /api/super-admin/rep-field-survey
// ════════════════════════════════════════════════════════════════════════════

type Status = 'none' | 'pending' | 'approved' | 'reverted';
interface Change { from: unknown; to: unknown; distanceM?: number | null }
interface Item {
  id: number; entryId: number; entryExists: boolean;
  kind: 'doctor' | 'pharmacy'; name: string; nameAtConfirm: string; areaName: string;
  entryLatitude: number | null; entryLongitude: number | null;
  userId: number; userName: string; ownerId: number; ownerName: string;
  latitude: number | null; longitude: number | null; accuracy: number | null; distanceM: number | null;
  source: 'confirm' | 'edit' | 'close';
  changes: Record<string, Change> | null;
  reviewStatus: Status; reviewedByName: string | null; reviewedAt: string | null; reviewNote: string | null;
  createdAt: string; confirmersCount: number; canReview: boolean;
}
interface Data { items: Item[]; pendingCount: number; canReview: boolean }
type Filter = 'all' | 'confirm' | 'pending' | 'changes' | 'approved' | 'reverted';

const FIELD_LABELS: Record<string, string> = {
  name: 'الاسم', areaName: 'المنطقة', notes: 'الملاحظات', specialty: 'الاختصاص', className: 'الكلاس',
  nearPharmacies: 'الصيدليات القريبة', location: 'الموقع', addedDoctors: 'أطباء أُضيفوا',
  phone: 'الهاتف', photoUrl: 'الصورة', closedReason: 'الحالة',
};
const mapsUrl = (lat: number, lng: number) => `https://www.google.com/maps?q=${lat},${lng}`;
const fmtDateTime = (iso: string) => new Date(iso).toLocaleString('ar-IQ', {
  timeZone: 'Asia/Baghdad', year: 'numeric', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit',
});

function showVal(k: string, v: unknown) {
  if (k === 'location' && v && typeof v === 'object') {
    const p = v as { latitude: number; longitude: number };
    return <a href={mapsUrl(p.latitude, p.longitude)} target="_blank" rel="noreferrer">على الخريطة</a>;
  }
  if (k === 'photoUrl' && typeof v === 'string' && v) return <a href={v} target="_blank" rel="noreferrer">صورة</a>;
  if (k === 'closedReason' && !v) return 'موجود';
  if (Array.isArray(v)) return v.length ? v.join('، ') : '—';
  return v == null || v === '' ? '—' : String(v);
}

function ChangesList({ changes }: { changes: Record<string, Change> }) {
  return (
    <div className="rfs-conf-changes">
      {Object.entries(changes).map(([k, c]) => (
        <div key={k}>
          <strong>{FIELD_LABELS[k] ?? k}:</strong>{' '}
          {k === 'addedDoctors'
            ? <span className="rfs-conf-new">{showVal(k, c.to)}</span>
            : <>
                <span className="rfs-conf-old">{showVal(k, c.from)}</span> ← <span className="rfs-conf-new">{showVal(k, c.to)}</span>
                {k === 'location' && c.distanceM != null && <span className="rfs-muted"> ({c.distanceM} م)</span>}
              </>}
        </div>
      ))}
    </div>
  );
}

const STATUS_BADGE: Record<Status, [string, string]> = {
  none: ['badge--green', 'تأكيد'],
  pending: ['badge--amber', 'تعديل بانتظار المراجعة'],
  approved: ['badge--blue', 'تعديل معتمد'],
  reverted: ['badge--gray', 'أُلغي التعديل'],
};

export default function RepSurveyConfirmations({ apiBase, headers, onChanged }: {
  apiBase: string;
  headers: () => Record<string, string>;
  onChanged?: () => void;
}) {
  const [data, setData] = useState<Data | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [filter, setFilter] = useState<Filter>('all');
  const [who, setWho] = useState<number | ''>('');
  const [search, setSearch] = useState('');
  const [busyId, setBusyId] = useState<number | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const r = await fetch(`${apiBase}/confirmations`, { headers: headers() });
      const j = await r.json();
      if (!r.ok || !j.success) throw new Error(j.message || 'تعذّر تحميل التأكيدات');
      setData(j.data);
    } catch (e: any) {
      setError(e.message);
    } finally {
      setLoading(false);
    }
  }, [apiBase, headers]);
  useEffect(() => { load(); }, [load]);

  const review = async (it: Item, action: 'approve' | 'revert') => {
    if (action === 'revert' && !window.confirm(`إلغاء تعديل ${it.userName} على «${it.name}» وإرجاع القيم القديمة؟`)) return;
    setBusyId(it.id);
    setError('');
    try {
      const r = await fetch(`${apiBase}/confirmations/${it.id}/review`, {
        method: 'POST', headers: { ...headers(), 'Content-Type': 'application/json' }, body: JSON.stringify({ action }),
      });
      const j = await r.json();
      if (!r.ok || !j.success) throw new Error(j.message || 'تعذّرت المراجعة');
      const skipped: string[] = j.data?.skipped ?? [];
      if (action === 'revert' && skipped.length) {
        window.alert(`أُرجعت القيم القديمة. لم تُرجَع: ${skipped.map(k => FIELD_LABELS[k] ?? k).join('، ')} — تغيّرت بعد هذا التعديل أو هي إضافة أطباء (تُحذف من السجلات يدوياً).`);
      }
      await load();
      if (action === 'revert') onChanged?.();
    } catch (e: any) {
      setError(e.message);
    } finally {
      setBusyId(null);
    }
  };

  const items = data?.items ?? [];
  const people = useMemo(() => {
    const m = new Map<number, string>();
    for (const it of items) m.set(it.userId, it.userName);
    return [...m.entries()].sort((a, b) => a[1].localeCompare(b[1], 'ar'));
  }, [items]);

  const visible = useMemo(() => {
    const q = search.trim().toLowerCase();
    return items.filter(it => {
      if (who && it.userId !== who) return false;
      if (filter === 'confirm' && it.source !== 'confirm') return false;
      if (filter === 'pending' && it.reviewStatus !== 'pending') return false;
      if (filter === 'changes' && it.reviewStatus === 'none') return false;
      if (filter === 'approved' && it.reviewStatus !== 'approved') return false;
      if (filter === 'reverted' && it.reviewStatus !== 'reverted') return false;
      if (!q) return true;
      return [it.name, it.nameAtConfirm, it.areaName, it.userName, it.ownerName].some(v => (v ?? '').toLowerCase().includes(q));
    });
  }, [items, who, filter, search]);

  const confirms = items.filter(i => i.source === 'confirm');
  const stats = {
    confirms: confirms.length,
    names: new Set(confirms.map(i => i.entryId)).size,
    reps: new Set(confirms.map(i => i.userId)).size,
    pending: data?.pendingCount ?? 0,
  };
  const count = (f: Filter) => f === 'all' ? items.length
    : f === 'confirm' ? stats.confirms
    : f === 'pending' ? stats.pending
    : f === 'changes' ? items.filter(i => i.reviewStatus !== 'none').length
    : items.filter(i => i.reviewStatus === f).length;
  const chip = (f: Filter, label: string) => (
    <button key={f} className={`tab ${filter === f ? 'tab--active' : ''}`} onClick={() => setFilter(f)}>{label} ({count(f)})</button>
  );

  return (
    <div className="rfs-conf">
      <div className="rfs-compare-stats">
        <div><strong>{stats.confirms}</strong><span>تأكيد</span></div>
        <div><strong>{stats.names}</strong><span>اسم مؤكَّد</span></div>
        <div><strong>{stats.reps}</strong><span>مندوب أكّد</span></div>
        <div><strong>{stats.pending}</strong><span>تعديل بانتظار المراجعة</span></div>
      </div>

      <div className="rfs-filters" style={{ margin: '10px 0' }}>
        <div className="tabs" style={{ flexWrap: 'wrap' }}>
          {chip('all', 'الكل')}
          {chip('confirm', 'التأكيدات')}
          {chip('pending', 'بانتظار المراجعة')}
          {chip('changes', 'كل التعديلات')}
          {chip('approved', 'معتمدة')}
          {chip('reverted', 'ملغاة')}
        </div>
        {people.length > 1 && (
          <select className="form-input" value={who} onChange={e => setWho(e.target.value ? Number(e.target.value) : '')}>
            <option value="">كل المؤكِّدين</option>
            {people.map(([id, n]) => <option key={id} value={id}>{n}</option>)}
          </select>
        )}
        <input className="form-input" placeholder="بحث بالاسم أو المنطقة أو المندوب…" value={search} onChange={e => setSearch(e.target.value)} />
        <button className="btn btn--secondary btn--sm" onClick={load} disabled={loading}>تحديث</button>
      </div>

      {error && <div className="alert alert--error">{error}</div>}
      {loading && !data ? <div className="empty-row">جارٍ التحميل…</div>
        : visible.length === 0 ? <div className="empty-row">{items.length ? 'لا توجد نتائج مطابقة.' : 'لا توجد تأكيدات بعد — عند كتابة اسم موجود في نموذج التسجيل اختر «نعم، هذا هو» لتأكيده.'}</div>
        : (
          <div className="table-wrapper rfs-conf-table">
            <table>
              <thead>
                <tr><th>الاسم</th><th>أكّده / عدّله</th><th>موقعه أثناء التأكيد</th><th>التغييرات</th><th>الحالة</th></tr>
              </thead>
              <tbody>
                {visible.map(it => (
                  <tr key={it.id} className={it.reviewStatus === 'pending' ? 'rfs-conf-pending' : ''}>
                    <td>
                      <span className={`badge ${it.kind === 'doctor' ? 'badge--blue' : 'badge--gray'}`}>{it.kind === 'doctor' ? 'طبيب' : 'صيدلية'}</span>{' '}
                      <strong>{it.name}</strong>
                      {!it.entryExists && <span className="rfs-muted"> (حُذف السجل)</span>}
                      <div className="rfs-muted">{it.areaName} · سجّله {it.ownerName}</div>
                      {it.confirmersCount > 1 && <div className="rfs-muted">✔ أكّده {it.confirmersCount} مندوبين</div>}
                    </td>
                    <td>
                      <strong>{it.userName}</strong>
                      <div className="rfs-muted">{it.source === 'confirm' ? 'تأكيد' : it.source === 'close' ? 'تغيير الحالة (مغلق/غير موجود)' : 'تعديل من نافذة التعديل'} · {fmtDateTime(it.createdAt)}</div>
                    </td>
                    <td>
                      {it.latitude != null && it.longitude != null ? (
                        <>
                          <a href={mapsUrl(it.latitude, it.longitude)} target="_blank" rel="noreferrer">موقعه</a>
                          {it.accuracy != null && <span className="rfs-muted"> ±{Math.round(it.accuracy)} م</span>}
                          {it.distanceM != null && (
                            <div className={it.distanceM > 100 ? 'rfs-compare-far' : 'rfs-muted'}>يبعد {it.distanceM} م عن موقع السجل</div>
                          )}
                        </>
                      ) : <span className="rfs-muted">—</span>}
                    </td>
                    <td>{it.changes && Object.keys(it.changes).length ? <ChangesList changes={it.changes} /> : <span className="rfs-muted">بدون تغيير</span>}</td>
                    <td>
                      <span className={`badge ${STATUS_BADGE[it.reviewStatus][0]}`}>{STATUS_BADGE[it.reviewStatus][1]}</span>
                      {it.reviewedByName && <div className="rfs-muted">{it.reviewedByName}{it.reviewedAt ? ` · ${fmtDateTime(it.reviewedAt)}` : ''}</div>}
                      {it.canReview && (
                        <div className="rfs-conf-actions">
                          <button className="btn btn--primary btn--sm" disabled={busyId === it.id} onClick={() => review(it, 'approve')}>اعتماد</button>
                          <button className="btn btn--danger btn--sm" disabled={busyId === it.id} onClick={() => review(it, 'revert')}>إلغاء التعديل</button>
                        </div>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
    </div>
  );
}
