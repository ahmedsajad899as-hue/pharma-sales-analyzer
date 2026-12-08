import { useCallback, useEffect, useMemo, useState } from 'react';

// ════════════════════════════════════════════════════════════════════════════
// مقارنة سيرفي مندوب بالسيرفي السابق لمناطقه
// — يُستعمل عادةً مع المندوب في «الوضع المستقل» (سجّل من الصفر بلا اقتراحات):
//   كل اسم سجّله يُقابَل بأقرب اسم سابق في نفس المنطقة: مطابق / مشابه / جديد،
//   والسابق الذي لم يسجّله = «لم يسجّله».
// — الدمج: يبقى السجل السابق ويُحذف سجل المندوب، مع اختيار الاسم الصحيح والموقع
//   الصحيح من أيٍّ منهما (التصحيح).
// apiBase: /api/rep-field-survey (المدير، فريقه فقط) أو /api/super-admin/rep-field-survey
// ════════════════════════════════════════════════════════════════════════════

interface CEntry {
  id: number; userId: number; repName: string; repActive: boolean;
  kind: 'doctor' | 'pharmacy'; name: string; specialty: string | null; className: string | null;
  areaName: string; notes: string | null; nearPharmacies: string[];
  latitude: number; longitude: number; accuracy: number | null; createdAt: string;
}
interface CRow { mine: CEntry; old: CEntry | null; score: number; status: 'same' | 'similar' | 'new'; distanceM: number | null }
interface CompareData {
  rep: { id: number; name: string; mode: 'shared' | 'independent' };
  summary: { mine: number; previous: number; same: number; similar: number; new: number; missing: number; locationDiff: number; coveragePct: number | null };
  locationDiffM: number;
  rows: CRow[];
  missing: CEntry[];
}
type Filter = 'all' | 'similar' | 'same' | 'new' | 'missing' | 'location';

export interface CompareRepOption { userId: number; name: string; company?: string | null }

const mapsUrl = (lat: number, lng: number) => `https://www.google.com/maps?q=${lat},${lng}`;
const fmtDate = (iso: string) => new Date(iso).toLocaleDateString('ar-IQ', { timeZone: 'Asia/Baghdad', year: 'numeric', month: 'short', day: 'numeric' });

function details(e: CEntry): string {
  if (e.kind === 'doctor') {
    return [e.specialty, e.className, e.nearPharmacies.length ? `قرب: ${e.nearPharmacies.join('، ')}` : ''].filter(Boolean).join(' · ');
  }
  return e.notes ?? '';
}

function EntryCell({ e }: { e: CEntry }) {
  const d = details(e);
  return (
    <div>
      <strong>{e.name}</strong> <span className="rfs-muted">({e.kind === 'doctor' ? 'طبيب' : 'صيدلية'})</span>
      <div className="rfs-muted">{e.areaName}{d ? ` · ${d}` : ''}</div>
      <div className="rfs-muted">
        {e.repName}{!e.repActive && ' (معطَّل)'} · {fmtDate(e.createdAt)} ·{' '}
        <a href={mapsUrl(e.latitude, e.longitude)} target="_blank" rel="noreferrer">الموقع</a>
      </div>
    </div>
  );
}

export default function RepSurveyCompareModal({ apiBase, headers, reps, initialRepId, onClose, onChanged }: {
  apiBase: string;
  headers: () => Record<string, string>;
  reps: CompareRepOption[];
  initialRepId?: number | null;
  onClose: () => void;
  onChanged?: () => void;
}) {
  const [repId, setRepId] = useState<number | ''>(initialRepId ?? '');
  const [data, setData] = useState<CompareData | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [filter, setFilter] = useState<Filter>('all');
  // اختيار الاسم/الموقع لكل زوج: mine = ما سجّله المندوب، old = السابق
  const [pick, setPick] = useState<Record<number, { name: 'mine' | 'old'; loc: 'mine' | 'old' }>>({});
  const [busyId, setBusyId] = useState<number | null>(null);

  const load = useCallback(async () => {
    if (!repId) { setData(null); return; }
    setLoading(true);
    setError('');
    try {
      const r = await fetch(`${apiBase}/compare?repUserId=${repId}`, { headers: headers() });
      const j = await r.json();
      if (!r.ok || !j.success) throw new Error(j.message || 'تعذّر تحميل المقارنة');
      setData(j.data);
      setPick({});
    } catch (e: any) {
      setError(e.message);
      setData(null);
    } finally {
      setLoading(false);
    }
  }, [apiBase, headers, repId]);

  useEffect(() => { load(); }, [load]);

  const pickOf = (row: CRow) => pick[row.mine.id] ?? {
    // الافتراضي: اسم السجل السابق (مرّ عليه أكثر من مندوب)، وموقع المندوب إن ابتعد
    // عن السابق أكثر من الحد (قراءته أحدث — الموقع القديم قد يكون تغيّر أو لم يكن دقيقاً)
    name: 'old',
    loc: row.distanceM != null && data && row.distanceM > data.locationDiffM ? 'mine' : 'old',
  };

  const merge = async (row: CRow) => {
    if (!row.old) return;
    const p = pickOf(row);
    setBusyId(row.mine.id);
    setError('');
    try {
      const r = await fetch(`${apiBase}/compare/merge`, {
        method: 'POST',
        headers: { ...headers(), 'Content-Type': 'application/json' },
        body: JSON.stringify({ keepId: row.old.id, dropId: row.mine.id, useName: p.name === 'mine' ? 'drop' : 'keep', useLocation: p.loc === 'mine' ? 'drop' : 'keep' }),
      });
      const j = await r.json();
      if (!r.ok || !j.success) throw new Error(j.message || 'تعذّر الدمج');
      await load();
      onChanged?.();
    } catch (e: any) {
      setError(e.message);
    } finally {
      setBusyId(null);
    }
  };

  const rows = useMemo(() => {
    if (!data) return [];
    const order = { similar: 0, same: 1, new: 2 } as const;
    const list = [...data.rows].sort((a, b) => order[a.status] - order[b.status]);
    if (filter === 'all') return list;
    if (filter === 'location') return list.filter(r => r.distanceM != null && r.distanceM > data.locationDiffM);
    if (filter === 'missing') return [];
    return list.filter(r => r.status === filter);
  }, [data, filter]);

  const s = data?.summary;
  const chip = (f: Filter, label: string, n: number | undefined) => (
    <button key={f} className={`tab ${filter === f ? 'tab--active' : ''}`} onClick={() => setFilter(f)}>{label}{n != null ? ` (${n})` : ''}</button>
  );

  return (
    <div className="modal-overlay rfs-modal-overlay" onClick={onClose}>
      <div className="modal rfs-modal rfs-compare-modal" onClick={e => e.stopPropagation()}>
        <div className="modal-header">
          <h2>مقارنة سيرفي مندوب بالسيرفي السابق</h2>
          <button className="modal-close" onClick={onClose}>✕</button>
        </div>
        <div className="modal-body">
          <div className="rfs-compare-top">
            <select className="form-input" value={repId} onChange={e => setRepId(e.target.value ? Number(e.target.value) : '')}>
              <option value="">اختر المندوب…</option>
              {reps.map(r => <option key={r.userId} value={r.userId}>{r.name}{r.company ? ` — ${r.company}` : ''}</option>)}
            </select>
            {data && (
              <span className={`badge ${data.rep.mode === 'independent' ? 'badge--amber' : 'badge--gray'}`}>
                {data.rep.mode === 'independent' ? 'وضع مستقل' : 'وضع مشترك (يرى الاقتراحات)'}
              </span>
            )}
          </div>
          <div className="rfs-muted" style={{ margin: '6px 0 10px' }}>
            يُقارَن كل اسم سجّله المندوب بأسماء زملاء مكتبه السابقة (ومنهم المعطَّلون) في نفس المنطقة.
            «دمج» يُبقي السجل السابق ويحذف سجل المندوب، مع الاسم والموقع اللذين تختارهما.
          </div>

          {error && <div className="alert alert--error">{error}</div>}
          {loading && <div className="empty-row">جارٍ المقارنة…</div>}
          {!loading && !data && !error && <div className="empty-row">اختر مندوباً لعرض المقارنة.</div>}

          {data && s && !loading && (
            <>
              <div className="rfs-compare-stats">
                <div><strong>{s.mine}</strong><span>سجّلها المندوب</span></div>
                <div><strong>{s.previous}</strong><span>سابقة في مناطقه</span></div>
                <div><strong>{s.same}</strong><span>مطابقة</span></div>
                <div><strong>{s.similar}</strong><span>مشابهة (تهجئة مختلفة)</span></div>
                <div><strong>{s.new}</strong><span>جديدة</span></div>
                <div><strong>{s.missing}</strong><span>لم يسجّلها</span></div>
                <div><strong>{s.locationDiff}</strong><span>موقع يبعد &gt;{data.locationDiffM}م</span></div>
                <div><strong>{s.coveragePct != null ? `${s.coveragePct}%` : '—'}</strong><span>تغطية السيرفي السابق</span></div>
              </div>

              <div className="tabs" style={{ flexWrap: 'wrap', margin: '10px 0' }}>
                {chip('all', 'الكل', s.mine)}
                {chip('similar', 'مشابه', s.similar)}
                {chip('same', 'مطابق', s.same)}
                {chip('new', 'جديد', s.new)}
                {chip('location', 'موقع مختلف', s.locationDiff)}
                {chip('missing', 'لم يسجّله', s.missing)}
              </div>

              {filter === 'missing' ? (
                data.missing.length === 0 ? <div className="empty-row">سجّل المندوب كل الأسماء السابقة في مناطقه.</div> : (
                  <div className="table-wrapper">
                    <table>
                      <thead><tr><th>الاسم السابق الذي لم يسجّله</th></tr></thead>
                      <tbody>{data.missing.map(e => <tr key={e.id}><td><EntryCell e={e} /></td></tr>)}</tbody>
                    </table>
                  </div>
                )
              ) : rows.length === 0 ? <div className="empty-row">لا توجد سجلات هنا.</div> : (
                <div className="table-wrapper">
                  <table>
                    <thead>
                      <tr><th>ما سجّله المندوب</th><th>السجل السابق</th><th>النتيجة</th><th>تصحيح ودمج</th></tr>
                    </thead>
                    <tbody>
                      {rows.map(row => {
                        const p = pickOf(row);
                        const far = row.distanceM != null && row.distanceM > data.locationDiffM;
                        return (
                          <tr key={row.mine.id}>
                            <td><EntryCell e={row.mine} /></td>
                            <td>{row.old ? <EntryCell e={row.old} /> : <span className="rfs-muted">لا يوجد مقابل — اسم جديد</span>}</td>
                            <td>
                              <span className={`badge ${row.status === 'same' ? 'badge--green' : row.status === 'similar' ? 'badge--amber' : 'badge--blue'}`}>
                                {row.status === 'same' ? 'مطابق' : row.status === 'similar' ? `مشابه ${Math.round(row.score * 100)}%` : 'جديد'}
                              </span>
                              {row.distanceM != null && (
                                <div className={far ? 'rfs-compare-far' : 'rfs-muted'}>المسافة بين الموقعين: {row.distanceM} م</div>
                              )}
                            </td>
                            <td>
                              {row.old && (
                                <div className="rfs-compare-merge">
                                  <label>الاسم:
                                    <select className="form-input" value={p.name} onChange={e => setPick(x => ({ ...x, [row.mine.id]: { ...p, name: e.target.value as 'mine' | 'old' } }))}>
                                      <option value="old">{row.old.name} (السابق)</option>
                                      <option value="mine">{row.mine.name} (المندوب)</option>
                                    </select>
                                  </label>
                                  <label>الموقع:
                                    <select className="form-input" value={p.loc} onChange={e => setPick(x => ({ ...x, [row.mine.id]: { ...p, loc: e.target.value as 'mine' | 'old' } }))}>
                                      <option value="old">السابق</option>
                                      <option value="mine">موقع المندوب (أحدث)</option>
                                    </select>
                                  </label>
                                  <button className="btn btn--primary btn--sm" disabled={busyId === row.mine.id} onClick={() => merge(row)}>
                                    {busyId === row.mine.id ? 'جارٍ الدمج…' : 'دمج في سجل واحد'}
                                  </button>
                                </div>
                              )}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              )}
            </>
          )}
        </div>
        <div className="modal-footer">
          <button className="btn btn--secondary" onClick={load} disabled={!repId || loading}>تحديث</button>
          <button className="btn btn--primary" onClick={onClose}>إغلاق</button>
        </div>
      </div>
    </div>
  );
}
