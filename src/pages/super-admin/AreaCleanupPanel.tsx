// «فحص المناطق» و«سجل الدمج» (طلب المستخدم 2026-12-25).
//   • الفحص: قرار مقترح لكل منطقة مع سببه وأرقامها — قراءة فقط، لا ينفّذ شيئاً.
//   • السجل: كل دمج سابق مع زر التراجع عنه.
// الخادم: server/lib/areaCleanup.js و server/lib/mergeAreas.js
import { useCallback, useEffect, useMemo, useState } from 'react';
import { ErrBox, Modal, Spinner, UI } from './OfficesPage';

type Group = 'merge' | 'similar' | 'needProvince' | 'fold' | 'general' | 'delete' | 'conflict' | 'decide' | 'keep';
interface Stats { sales: number; doctors: number; visits: number; pharmacies: number; plans: number; survey: number; fieldSurvey: number }
interface ScanRow {
  id: number; name: string; provinceId: number | null; needsReview: boolean; stats: Stats; reps: number; blockedBy: string[];
  group: Group; reason: string; targetId: number | null; targetName: string | null; suggestedProvinceId: number | null; via: string | null; otherwise: Group | null;
}
interface MergeRow { id: number; fromName: string; toName: string; actor: string | null; counts: Record<string, number>; createdAt: string; undoneAt: string | null }

const GROUPS: { key: Group; label: string; hint: string }[] = [
  { key: 'merge', label: 'دمج المكرر', hint: 'نفس الاسم داخل نفس المحافظة، بكتابة أخرى أو مكتوب مرتين. تُدمج في الاسم الصحيح.' },
  { key: 'similar', label: 'أسماء متشابهة', hint: 'قد تكون نفس المكان وقد لا تكون. كل اسم منها يحتاج تأكيدك.' },
  { key: 'fold', label: 'طي تحت المحافظة', hint: 'بلا مبيعات وعليها أطباء أو زيارات. تختفي من القائمة تحت اسم محافظتها، وتبقى معروفة ويمكن إرجاعها.' },
  { key: 'needProvince', label: 'تحديد محافظة', hint: 'عليها مبيعات وبلا محافظة. تبقى، وتأخذ المحافظة المقترحة.' },
  { key: 'general', label: 'إلى المناطق العامة', hint: 'بلا مبيعات ولم يُعرف مكانها. زياراتها وأطباؤها تبقى بالاسم المكتوب حتى تُحدَّد منطقتها.' },
  { key: 'delete', label: 'حذف الفارغ', hint: 'لا مبيعات ولا أطباء ولا زيارات ولا مندوب.' },
  { key: 'conflict', label: 'تعارض محافظة', hint: 'وردت في ملف بمحافظة غير المحفوظة. تُحسم من نافذة المنطقة نفسها.' },
  { key: 'decide', label: 'تحتاج قرارك', hint: 'لا تنطبق عليها قاعدة واضحة.' },
  { key: 'keep', label: 'تبقى كما هي', hint: 'لا تغيير عليها.' },
];
const LABEL = Object.fromEntries(GROUPS.map(g => [g.key, g.label])) as Record<Group, string>;
const STATS: [keyof Stats, string][] = [['sales', 'مبيعات'], ['doctors', 'أطباء'], ['visits', 'زيارات صيدليات'], ['pharmacies', 'صيدليات'], ['plans', 'خطط'], ['survey', 'سيرفي'], ['fieldSurvey', 'سيرفي المندوب']];
const MOVED: Record<string, string> = {
  sale: 'مبيعات', doctor: 'أطباء', pharmacyVisit: 'زيارات صيدليات', pharmacy: 'صيدليات', dailyPlanEntry: 'خطط يومية', planArea: 'خطط شهرية',
  userAreaAssignment: 'مستخدمون', scientificRepArea: 'مناديب علميون', representativeArea: 'مناديب تجاريون', fieldSurvey: 'سيرفي المندوب',
};
const num = (n: number) => n.toLocaleString('en-US');
const normAr = (s: string) => s.replace(/[أإآ]/g, 'ا').replace(/ة/g, 'ه').replace(/ى/g, 'ي').replace(/(^|\s)ال/g, '$1').trim();

const CSS = `
.acl-tabs { display: flex; gap: 6px; flex-wrap: wrap; margin-bottom: 12px; }
.acl-tab { display: inline-flex; align-items: center; gap: 7px; height: 34px; padding: 0 12px; border: 1px solid ${UI.line}; border-radius: 8px; background: #fff; color: ${UI.text}; font-size: 12.5px; font-weight: 600; cursor: pointer; }
.acl-tab:hover { border-color: #a5b4fc; }
.acl-tab.is-on { background: #eef2ff; border-color: ${UI.accent}; color: #3730a3; }
.acl-tab:disabled { opacity: .45; cursor: default; }
.acl-tab b { font-size: 13px; }
.acl-bar { display: flex; gap: 8px; flex-wrap: wrap; margin-bottom: 10px; }
.acl-bar input, .acl-bar select { height: 36px; padding: 0 10px; border: 1px solid ${UI.line}; border-radius: 8px; font-size: 13px; background: #fff; color: ${UI.ink}; }
.acl-bar input { flex: 1; min-width: 180px; }
.acl-list { border: 1px solid ${UI.line}; border-radius: 10px; overflow: hidden; }
.acl-row { display: grid; grid-template-columns: minmax(150px, 1fr) minmax(170px, 1.1fr) minmax(150px, 1fr); gap: 12px; align-items: center; padding: 9px 12px; font-size: 13px; }
.acl-row + .acl-row { border-top: 1px solid #f1f5f9; }
.acl-row b { color: ${UI.ink}; font-weight: 700; overflow-wrap: anywhere; }
.acl-row small { display: block; margin-top: 2px; font-size: 11.5px; color: ${UI.muted}; line-height: 1.6; }
.acl-row .is-warn { color: #b45309; }
.acl-nums { font-size: 12px; color: ${UI.text}; line-height: 1.7; }
.acl-undo { height: 30px; padding: 0 12px; border: 1px solid #cbd5e1; border-radius: 7px; background: #fff; color: ${UI.text}; font-size: 12px; font-weight: 600; cursor: pointer; justify-self: end; }
.acl-undo:hover:not(:disabled) { border-color: #818cf8; background: #eef2ff; color: #3730a3; }
.acl-undo:disabled { opacity: .5; cursor: default; }
@media (max-width: 640px) { .acl-row { grid-template-columns: minmax(0, 1fr); gap: 5px; } .acl-undo { justify-self: start; } }
`;

export function AreaScanPanel({ token, provinces, onClose, onOpenArea }: {
  token: string | null; provinces: { id: number; name: string }[]; onClose: () => void; onOpenArea: (id: number) => void;
}) {
  const [rows, setRows] = useState<ScanRow[] | null>(null);
  const [totalSales, setTotalSales] = useState(0);
  const [err, setErr] = useState('');
  const [group, setGroup] = useState<Group>('merge');
  const [province, setProvince] = useState('all');
  const [q, setQ] = useState('');

  useEffect(() => {
    let live = true;
    fetch('/api/sa/areas/cleanup-scan', { headers: { Authorization: `Bearer ${token}` } })
      .then(r => r.json())
      .then(j => {
        if (!live) return;
        if (!j.success) { setErr(j.error || 'تعذّر الفحص'); return; }
        setRows(j.areas); setTotalSales(j.totalSales);
        const first = GROUPS.find(g => (j.areas as ScanRow[]).some(a => a.group === g.key));
        if (first) setGroup(first.key);
      })
      .catch(() => { if (live) setErr('تعذّر الاتصال بالخادم'); });
    return () => { live = false; };
  }, [token]);

  const provName = useCallback((id: number | null) => provinces.find(p => p.id === id)?.name ?? 'بلا محافظة', [provinces]);
  const scoped = useMemo(() => {
    const k = normAr(q);
    return (rows ?? []).filter(r => (province === 'all' || String(r.provinceId ?? 'none') === province) && (!k || normAr(r.name).includes(k)));
  }, [rows, province, q]);
  const counts = useMemo(() => {
    const m = new Map<Group, number>();
    for (const r of scoped) m.set(r.group, (m.get(r.group) ?? 0) + 1);
    return m;
  }, [scoped]);
  const shown = useMemo(() => scoped.filter(r => r.group === group)
    .sort((a, b) => b.stats.sales - a.stats.sales || a.name.localeCompare(b.name, 'ar')), [scoped, group]);
  const current = GROUPS.find(g => g.key === group)!;

  const proposal = (r: ScanRow): string => {
    if (r.group === 'merge') return `دمج في «${r.targetName}»`;
    if (r.group === 'similar') return `هل هي «${r.targetName}»؟`;
    if (r.group === 'fold') return r.targetId ? `تحت «${r.targetName}»` : `تحت «${r.targetName}» (تُنشأ)`;
    if (r.group === 'needProvince') return r.suggestedProvinceId ? provName(r.suggestedProvinceId) : 'لم تُعرف محافظتها';
    if (r.group === 'general' && r.suggestedProvinceId) return `المناطق العامة (${provName(r.suggestedProvinceId)})`;
    return LABEL[r.group];
  };

  return (
    <Modal title="فحص المناطق" onClose={onClose} maxWidth={940}>
      <style>{CSS}</style>
      <div style={{ fontSize: 12.5, color: UI.muted, marginBottom: 12, lineHeight: 1.7 }}>
        قرار مقترح لكل منطقة. هذا فحص فقط، ولم يتغيّر أي شيء.
        {rows && <> فُحصت {num(rows.length)} منطقة عليها {num(totalSales)} صف مبيعات.</>}
      </div>
      {err ? <ErrBox msg={err} /> : !rows ? <Spinner /> : (
        <>
          <div className="acl-bar">
            <input value={q} onChange={e => setQ(e.target.value)} placeholder="ابحث باسم المنطقة..." aria-label="بحث باسم المنطقة" />
            <select value={province} onChange={e => setProvince(e.target.value)} aria-label="المحافظة">
              <option value="all">كل المحافظات</option>
              {provinces.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
              <option value="none">بلا محافظة</option>
            </select>
          </div>
          <div className="acl-tabs">
            {GROUPS.map(g => (
              <button key={g.key} className={`acl-tab${group === g.key ? ' is-on' : ''}`} aria-pressed={group === g.key}
                disabled={!counts.get(g.key) && group !== g.key} onClick={() => setGroup(g.key)}>
                {g.label}<b>{counts.get(g.key) ?? 0}</b>
              </button>
            ))}
          </div>
          <div style={{ fontSize: 12.5, color: UI.text, marginBottom: 8 }}>{current.hint}</div>
          {shown.length === 0 ? <div style={{ padding: 26, textAlign: 'center', color: UI.faint, fontSize: 13 }}>لا توجد مناطق في هذه المجموعة.</div> : (
            <div className="acl-list">
              {shown.map(r => {
                const nums = STATS.filter(([k]) => r.stats[k] > 0).map(([k, l]) => `${l} ${num(r.stats[k])}`);
                if (r.reps) nums.push(`مناديب ${num(r.reps)}`);
                return (
                  <div key={r.id} className="acl-row">
                    <div>
                      <button onClick={() => onOpenArea(r.id)} title="فتح نافذة المنطقة" style={{ padding: 0, border: 'none', background: 'none', cursor: 'pointer', font: 'inherit', textAlign: 'start' }}><b>{r.name}</b></button>
                      <small>{provName(r.provinceId)}{r.needsReview ? ' · غير مؤكدة' : ''}</small>
                    </div>
                    <div>
                      {proposal(r)}
                      <small>
                        {r.reason}{r.via ? ` · عُرفت من ${r.via}` : ''}
                        {r.otherwise ? ` · وإن لم تكن نفسها: ${LABEL[r.otherwise]}` : ''}
                      </small>
                      {r.blockedBy.length > 0 && <small className="is-warn">محجوبة عند: {r.blockedBy.join('، ')}</small>}
                    </div>
                    <div className="acl-nums">{nums.length ? nums.join(' · ') : 'فارغة'}</div>
                  </div>
                );
              })}
            </div>
          )}
        </>
      )}
    </Modal>
  );
}

export function AreaMergeLogPanel({ token, onClose, onUndone }: { token: string | null; onClose: () => void; onUndone: (areas: unknown, name: string) => void }) {
  const [rows, setRows] = useState<MergeRow[] | null>(null);
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      const j = await fetch('/api/sa/areas/merges', { headers: { Authorization: `Bearer ${token}` } }).then(r => r.json());
      if (j.success) setRows(j.data); else setErr(j.error || 'تعذّر التحميل');
    } catch { setErr('تعذّر الاتصال بالخادم'); }
  }, [token]);
  useEffect(() => { load(); }, [load]);

  const undo = async (m: MergeRow) => {
    if (!window.confirm(`إرجاع «${m.fromName}» منطقة مستقلة؟\nيعود إليها كل ما انتقل منها إلى «${m.toName}». البيانات التي دخلت بعد الدمج تبقى على «${m.toName}».`)) return;
    setBusy(true); setErr('');
    try {
      const j = await fetch(`/api/sa/areas/merges/${m.id}/undo`, { method: 'POST', headers: { Authorization: `Bearer ${token}` } }).then(r => r.json());
      if (!j.success) { setErr(j.error || 'تعذّر التراجع'); return; }
      onUndone(j.data, m.fromName);
      await load();
    } catch { setErr('تعذّر الاتصال بالخادم'); }
    finally { setBusy(false); }
  };

  return (
    <Modal title="سجل الدمج" onClose={onClose} maxWidth={760}>
      <style>{CSS}</style>
      {err && <ErrBox msg={err} />}
      {!rows ? (!err && <Spinner />) : rows.length === 0 ? (
        <div style={{ padding: 26, textAlign: 'center', color: UI.faint, fontSize: 13, lineHeight: 1.8 }}>لا توجد عمليات دمج مسجّلة بعد. الدمج الذي حصل قبل 25/12/2026 لا يظهر هنا ولا يمكن التراجع عنه.</div>
      ) : (
        <div className="acl-list">
          {rows.map(m => (
            <div key={m.id} className="acl-row">
              <div><b>{m.fromName}</b><small>في «{m.toName}»</small></div>
              <div className="acl-nums">
                {Object.entries(m.counts).filter(([k, n]) => n > 0 && MOVED[k]).map(([k, n]) => `${MOVED[k]} ${num(n)}`).join(' · ') || 'بلا بيانات'}
                <small>{new Date(m.createdAt).toLocaleString('ar-IQ', { dateStyle: 'medium', timeStyle: 'short' })}{m.actor ? ` · ${m.actor}` : ''}</small>
              </div>
              {m.undoneAt ? <small style={{ justifySelf: 'end' }}>تم التراجع</small>
                : <button className="acl-undo" disabled={busy} onClick={() => undo(m)}>تراجع</button>}
            </div>
          ))}
        </div>
      )}
    </Modal>
  );
}
