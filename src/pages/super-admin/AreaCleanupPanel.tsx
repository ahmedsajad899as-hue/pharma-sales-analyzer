// «فحص المناطق» و«سجل المناطق» (طلب المستخدم 2026-12-25).
//   • الفحص: قرار مقترح لكل منطقة مع سببه وأرقامها، وأدوات تنفيذه أو تنفيذ غيره.
//   • السجل: كل إجراء سابق مع زر التراجع عنه.
// الخادم: server/lib/areaCleanup.js (الفحص) و areaActions.js و mergeAreas.js (التنفيذ)
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ErrBox, Modal, Spinner, UI } from './OfficesPage';

type Group = 'merge' | 'similar' | 'needProvince' | 'fold' | 'general' | 'delete' | 'conflict' | 'decide' | 'keep';
interface Stats { sales: number; doctors: number; visits: number; pharmacies: number; plans: number; survey: number; fieldSurvey: number }
interface ScanRow {
  id: number; name: string; provinceId: number | null; needsReview: boolean; stats: Stats; reps: number; blockedBy: string[];
  group: Group; reason: string; targetId: number | null; targetName: string | null; suggestedProvinceId: number | null; conflictProvinceId: number | null; via: string | null; otherwise: Group | null;
}
interface MergeRow { id: number; fromName: string; toName: string; actor: string | null; counts: { kind?: string } & Record<string, any>; createdAt: string; undoneAt: string | null }

const GROUPS: { key: Group; label: string; hint: string }[] = [
  { key: 'merge', label: 'دمج المكرر', hint: 'نفس الاسم داخل نفس المحافظة، بكتابة أخرى أو مكتوب مرتين. تُدمج في الاسم الصحيح.' },
  { key: 'similar', label: 'أسماء متشابهة', hint: 'قد تكون نفس المكان وقد لا تكون. كل اسم منها يحتاج تأكيدك.' },
  { key: 'fold', label: 'طي تحت المحافظة', hint: 'بلا مبيعات وعليها أطباء أو زيارات. تختفي من القائمة تحت اسم محافظتها، وتبقى معروفة ويمكن إرجاعها.' },
  { key: 'needProvince', label: 'تحديد محافظة', hint: 'عليها مبيعات وبلا محافظة. تبقى، وتأخذ المحافظة المقترحة.' },
  { key: 'general', label: 'إلى المناطق العامة', hint: 'بلا مبيعات ولم يُعرف مكانها. زياراتها وأطباؤها تبقى بالاسم المكتوب حتى تُحدَّد منطقتها.' },
  { key: 'delete', label: 'حذف الفارغ', hint: 'لا مبيعات ولا أطباء ولا زيارات ولا مندوب.' },
  { key: 'conflict', label: 'تعارض محافظة', hint: 'وردت في ملف بمحافظة غير المحفوظة. اختر محافظتها الصحيحة. وإن كان الاسم موجوداً في الاثنتين، افتح نافذة المنطقة لتقسيمها.' },
  { key: 'decide', label: 'تحتاج قرارك', hint: 'لا تنطبق عليها قاعدة واضحة.' },
  { key: 'keep', label: 'تبقى كما هي', hint: 'لا تغيير عليها.' },
];
const LABEL = Object.fromEntries(GROUPS.map(g => [g.key, g.label])) as Record<Group, string>;
const STATS: [keyof Stats, string][] = [['sales', 'مبيعات'], ['doctors', 'أطباء'], ['visits', 'زيارات صيدليات'], ['pharmacies', 'صيدليات'], ['plans', 'خطط'], ['survey', 'سيرفي'], ['fieldSurvey', 'سيرفي المندوب']];
const MOVED: Record<string, string> = {
  doctorVisit: 'زيارات أطباء', surveyDoctor: 'أطباء بقوا بلا منطقة',
  sale: 'مبيعات', doctor: 'أطباء', pharmacyVisit: 'زيارات صيدليات', pharmacy: 'صيدليات', dailyPlanEntry: 'خطط يومية', planArea: 'خطط شهرية',
  userAreaAssignment: 'مستخدمون', scientificRepArea: 'مناديب علميون', representativeArea: 'مناديب تجاريون', fieldSurvey: 'سيرفي المندوب',
};
const KIND: Record<string, (to: string) => string> = {
  merge: to => `دُمجت في «${to}»`, different: to => `مكان مختلف عن «${to}»`, keep: () => 'اعتُمدت كما هي', province: to => `محافظتها ${to}`,
  fold: to => `طُويت تحت «${to}»`, general: () => 'نُقلت إلى المناطق العامة', delete: to => to ? `مُسحت، ومبيعاتها انتقلت إلى «${to}»` : 'مُسحت',
  generalDelete: () => 'مُسح من المناطق العامة مع زياراته',
  link: to => `اسم من ملف مبيعات رُبط بـ«${to}»`,
};
const describe = (m: MergeRow) => `«${m.fromName}» ${KIND[m.counts.kind ?? 'merge']?.(m.toName)}`;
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
.acl-item + .acl-item { border-top: 1px solid #f1f5f9; }
.acl-item.is-open { background: #f8fafc; }
.acl-row.is-acts { grid-template-columns: minmax(150px, .9fr) minmax(170px, 1fr) minmax(230px, 1.1fr); }
.acl-acts { display: flex; flex-wrap: wrap; gap: 6px; justify-content: flex-end; }
.acl-btn { min-height: 32px; max-width: 100%; padding: 4px 11px; border: 1px solid #cbd5e1; border-radius: 7px; background: #fff; color: ${UI.text}; font-size: 12px; font-weight: 600; line-height: 1.5; cursor: pointer; }
.acl-btn:hover:not(:disabled) { border-color: #818cf8; background: #eef2ff; color: #3730a3; }
.acl-btn:disabled { opacity: .5; cursor: default; }
.acl-btn.is-main { background: ${UI.accent}; border-color: ${UI.accent}; color: #fff; }
.acl-btn.is-main:hover:not(:disabled) { background: #4338ca; color: #fff; }
.acl-btn.is-danger { border-color: #fecaca; color: #b91c1c; }
.acl-btn.is-danger:hover:not(:disabled) { background: #fef2f2; border-color: #f87171; color: #b91c1c; }
.acl-head { display: flex; align-items: center; justify-content: space-between; gap: 12px; flex-wrap: wrap; margin-bottom: 8px; font-size: 12.5px; color: ${UI.text}; line-height: 1.7; }
.acl-head span { flex: 1; min-width: 200px; }
.acl-status { position: sticky; top: 0; z-index: 2; }
.acl-note { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; margin-bottom: 10px; padding: 8px 12px; border: 1px solid #c7d2fe; border-radius: 8px; background: #eef2ff; color: ${UI.ink}; font-size: 13px; line-height: 1.7; }
.acl-note > span { flex: 1; min-width: 180px; }
.acl-note ul { flex-basis: 100%; margin: 0; padding-inline-start: 18px; max-height: 130px; overflow-y: auto; font-size: 12.5px; }
.acl-tools { display: grid; gap: 8px; padding: 4px 12px 12px; }
.acl-tool { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; font-size: 12px; color: ${UI.muted}; }
.acl-tool label { width: 62px; flex-shrink: 0; font-weight: 600; }
.acl-tool input, .acl-tool select { height: 32px; width: 210px; max-width: 100%; box-sizing: border-box; padding: 0 9px; border: 1px solid #cbd5e1; border-radius: 7px; background: #fff; color: ${UI.ink}; font-size: 12.5px; }
@media (max-width: 640px) { .acl-row, .acl-row.is-acts { grid-template-columns: minmax(0, 1fr); gap: 7px; } .acl-undo { justify-self: start; } .acl-acts { justify-content: flex-start; } .acl-btn { min-height: 38px; } .acl-tool label { width: 100%; } }
`;

type Action = 'merge' | 'different' | 'keep' | 'province' | 'fold' | 'general' | 'delete';
interface Job { action: Action; row: ScanRow; targetId?: number; provinceId?: number; label: string; done: string }
interface Notice { text: string; logId?: number; failed?: { name: string; error: string }[] }

export function AreaScanPanel({ token, provinces, onClose, onOpenArea, onChanged }: {
  token: string | null; provinces: { id: number; name: string }[]; onClose: () => void; onOpenArea: (id: number) => void; onChanged: () => void;
}) {
  const [rows, setRows] = useState<ScanRow[] | null>(null);
  const [totalSales, setTotalSales] = useState(0);
  const [err, setErr] = useState('');
  const [group, setGroup] = useState<Group>('merge');
  const [province, setProvince] = useState('all');
  const [q, setQ] = useState('');
  const [openId, setOpenId] = useState<number | null>(null);
  const [notice, setNotice] = useState<Notice | null>(null);
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState<{ at: number; of: number } | null>(null);
  const stop = useRef(false);
  const dirty = useRef(false);

  const H = useMemo(() => ({ Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }), [token]);
  const scan = useCallback(async (): Promise<{ areas: ScanRow[]; totalSales: number } | null> => {
    try {
      const j = await fetch('/api/sa/areas/cleanup-scan', { headers: H }).then(r => r.json());
      if (!j.success) { setErr(j.error || 'تعذّر الفحص'); return null; }
      setErr(''); setRows(j.areas); setTotalSales(j.totalSales);
      return j;
    } catch { setErr('تعذّر الاتصال بالخادم'); return null; }
  }, [H]);
  useEffect(() => {
    scan().then(j => { const first = j && GROUPS.find(g => j.areas.some(a => a.group === g.key)); if (first) setGroup(first.key); });
    return () => { stop.current = true; };
  }, [scan]);
  const close = () => { stop.current = true; if (dirty.current) onChanged(); onClose(); };
  const openArea = (id: number) => { stop.current = true; if (dirty.current) onChanged(); onOpenArea(id); };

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

  // ── التنفيذ ──────────────────────────────────────────────────────────────
  const send = async (job: Job, carryBlocks = false): Promise<{ success: boolean; logId?: number; sales?: number; salesTo?: string | null; error?: string; blocked?: boolean }> => {
    try {
      const r = await fetch('/api/sa/areas/cleanup-action', { method: 'POST', headers: H,
        body: JSON.stringify({ action: job.action, id: job.row.id, targetId: job.targetId, provinceId: job.provinceId, carryBlocks }) });
      return await r.json();
    } catch { return { success: false, error: 'تعذّر الاتصال بالخادم' }; }
  };

  const run = async (job: Job) => {
    setBusy(true); setNotice(null);
    let j = await send(job);
    if (j.blocked && window.confirm(`${j.error}.\n\nهل تريد المتابعة بالدمج؟`)) j = await send(job, true);
    if (j.success) { dirty.current = true; setOpenId(null); setNotice({ text: j.salesTo ? `${job.done} مبيعاتها (${num(j.sales ?? 0)} صف) انتقلت إلى «${j.salesTo}».` : job.done, logId: j.logId }); await scan(); }
    else setNotice({ text: 'لم يُنفَّذ الإجراء.', failed: [{ name: job.row.name, error: j.error || 'خطأ غير معروف' }] });
    setBusy(false);
  };

  const rename = async (r: ScanRow, name: string) => {
    setBusy(true); setNotice(null);
    try {
      const j = await fetch(`/api/sa/areas/${r.id}`, { method: 'PUT', headers: H, body: JSON.stringify({ name }) }).then(x => x.json());
      if (j.success) { dirty.current = true; setOpenId(null); setNotice({ text: `صار اسم «${r.name}»: «${name}».` }); await scan(); }
      else setNotice({ text: 'لم يتغيّر الاسم.', failed: [{ name: r.name, error: j.existing ? `توجد منطقة باسم «${j.existing.name}» — استعمل «دمج مع»` : j.error }] });
    } catch { setNotice({ text: 'تعذّر الاتصال بالخادم.' }); }
    setBusy(false);
  };

  const undo = async (logId: number) => {
    setBusy(true);
    try {
      const j = await fetch(`/api/sa/areas/merges/${logId}/undo`, { method: 'POST', headers: H }).then(r => r.json());
      setNotice({ text: j.success ? `تم التراجع، وعادت «${j.undone.name}» كما كانت.` : j.error });
      if (j.success) { dirty.current = true; await scan(); }
    } catch { setNotice({ text: 'تعذّر الاتصال بالخادم.' }); }
    setBusy(false);
  };

  const mergeJob = (from: ScanRow, to: { id: number; name: string }, label?: string): Job =>
    ({ action: 'merge', row: from, targetId: to.id, label: label ?? `دمج في «${to.name}»`, done: `دُمجت «${from.name}» في «${to.name}»، وكل ملف قادم بالاسم القديم يُحسب عليها.` });
  const foldJob = (r: ScanRow, pid: number): Job => ({ action: 'fold', row: r, provinceId: pid, label: `طي تحت ${provName(pid)}`, done: `طُويت «${r.name}» تحت ${provName(pid)}.` });
  const provJob = (r: ScanRow, pid: number, label = `اعتماد ${provName(pid)}`): Job => ({ action: 'province', row: r, provinceId: pid, label, done: `«${r.name}» صارت في ${provName(pid)}.` });
  const keepJob = (r: ScanRow): Job => ({ action: 'keep', row: r, label: 'تأكيد كما هي', done: `اعتُمدت «${r.name}» كما هي.` });
  const generalJob = (r: ScanRow): Job => ({ action: 'general', row: r, label: 'إلى المناطق العامة', done: `نُقلت «${r.name}» إلى المناطق العامة.` });
  const deleteJob = (r: ScanRow): Job => ({ action: 'delete', row: r, label: 'مسح', done: `مُسحت «${r.name}».` });

  /** الإجراء المقترح للصف — نفسه الذي ينفّذه زر المجموعة. */
  const proposed = (r: ScanRow): Job | null => {
    if (r.group === 'merge' && r.targetId) return mergeJob(r, { id: r.targetId, name: r.targetName! });
    if (r.group === 'fold' && r.suggestedProvinceId) return foldJob(r, r.suggestedProvinceId);
    if (r.group === 'needProvince' && r.suggestedProvinceId) return provJob(r, r.suggestedProvinceId);
    if (r.group === 'general') return generalJob(r);
    if (r.group === 'delete') return deleteJob(r);
    return null;
  };
  const quick = (r: ScanRow): Job[] => {
    const p = proposed(r);
    const different: Job[] = r.targetId && (r.group === 'merge' || r.group === 'similar')
      ? [{ action: 'different', row: r, targetId: r.targetId, label: 'ليستا نفس المكان', done: `حُفظ أن «${r.name}» و«${r.targetName}» مكانان مختلفان.` }] : [];
    if (r.group === 'similar' && r.targetId) {
      const other = rows?.find(x => x.id === r.targetId);
      return [mergeJob(r, { id: r.targetId, name: r.targetName! }, `نفسها، الاسم «${r.targetName}»`), ...(other ? [mergeJob(other, r, `نفسها، الاسم «${r.name}»`)] : []), ...different];
    }
    if (r.group === 'conflict') {
      return [...(r.provinceId ? [provJob(r, r.provinceId, `تبقى في ${provName(r.provinceId)}`)] : []), ...(r.conflictProvinceId ? [provJob(r, r.conflictProvinceId, `نقل إلى ${provName(r.conflictProvinceId)}`)] : [])];
    }
    if (r.group === 'decide') return [keepJob(r)];
    return p ? [p, ...different] : [];
  };

  const bulk = shown.map(proposed).filter((j): j is Job => !!j);
  const runBulk = async () => {
    if (group !== 'delete' && !window.confirm(`${current.label}: تنفيذ الإجراء المقترح على ${bulk.length} منطقة${province === 'all' ? '' : ` (${province === 'none' ? 'بلا محافظة' : provName(Number(province))})`}؟\nكل إجراء يُحفظ في سجل المناطق ويمكن التراجع عنه.`)) return;
    const before = totalSales;
    const failed: { name: string; error: string }[] = [];
    let ok = 0;
    stop.current = false; setBusy(true); setNotice(null); setOpenId(null);
    for (let i = 0; i < bulk.length && !stop.current; i++) {
      setProgress({ at: i + 1, of: bulk.length });
      const j = await send(bulk[i]);
      if (j.success) { ok++; dirty.current = true; } else failed.push({ name: bulk[i].row.name, error: j.error || 'خطأ غير معروف' });
      if (failed.length >= 5 && ok === 0) break; // خلل عام لا مشكلة صف
    }
    const after = await scan();
    setNotice({
      text: `نُفّذ الإجراء على ${ok} من ${bulk.length} منطقة.${after ? (after.totalSales === before ? ` صفوف المبيعات لم تتغيّر: ${num(before)}.` : ` صفوف المبيعات كانت ${num(before)} وصارت ${num(after.totalSales)}.`) : ''}`,
      failed,
    });
    setProgress(null); setBusy(false);
  };

  const proposal = (r: ScanRow): string => {
    if (r.group === 'merge') return `نفس «${r.targetName}»`;
    if (r.group === 'similar') return `هل هي «${r.targetName}»؟`;
    if (r.group === 'fold') return `تحت «${r.targetName}»`;
    if (r.group === 'needProvince') return r.suggestedProvinceId ? provName(r.suggestedProvinceId) : 'لم تُعرف محافظتها';
    if (r.group === 'general' && r.suggestedProvinceId) return `المناطق العامة (${provName(r.suggestedProvinceId)})`;
    return LABEL[r.group];
  };

  return (
    <Modal title="فحص المناطق" onClose={close} maxWidth={1060}>
      <style>{CSS}</style>
      <div style={{ fontSize: 12.5, color: UI.muted, marginBottom: 12, lineHeight: 1.7 }}>
        كل إجراء يُحفظ ويسري على التطبيق كله وعلى الملفات القادمة، ويمكن التراجع عنه من «سجل المناطق».
        {rows && <> {num(rows.length)} منطقة عليها {num(totalSales)} صف مبيعات.</>}
      </div>
      {err && <ErrBox msg={err} />}
      {!rows ? (!err && <Spinner />) : (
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
                disabled={busy || (!counts.get(g.key) && group !== g.key)} onClick={() => { setGroup(g.key); setOpenId(null); }}>
                {g.label}<b>{counts.get(g.key) ?? 0}</b>
              </button>
            ))}
          </div>
          <div className="acl-status" aria-live="polite">
            {progress ? (
              <div className="acl-note"><span>جاري التنفيذ: {progress.at} من {progress.of}</span><button className="acl-btn" onClick={() => { stop.current = true; }}>إيقاف</button></div>
            ) : notice && (
              <div className="acl-note">
                <span>{notice.text}</span>
                {notice.logId && <button className="acl-btn" disabled={busy} onClick={() => undo(notice.logId!)}>تراجع</button>}
                {!!notice.failed?.length && <ul>{notice.failed.map((f, i) => <li key={i}><b>{f.name}:</b> {f.error}</li>)}</ul>}
              </div>
            )}
          </div>
          <div className="acl-head">
            <span>{current.hint}</span>
            {bulk.length > 1 && <button className="acl-btn is-main" disabled={busy} onClick={runBulk}>تنفيذ على الكل ({bulk.length})</button>}
          </div>
          {shown.length === 0 ? <div style={{ padding: 26, textAlign: 'center', color: UI.faint, fontSize: 13 }}>لا توجد مناطق في هذه المجموعة.</div> : (
            <div className="acl-list">
              {shown.map(r => {
                const nums = STATS.filter(([k]) => r.stats[k] > 0).map(([k, l]) => `${l} ${num(r.stats[k])}`);
                if (r.reps) nums.push(`مناديب ${num(r.reps)}`);
                const open = openId === r.id;
                return (
                  <div key={r.id} className={`acl-item${open ? ' is-open' : ''}`}>
                    <div className="acl-row is-acts">
                      <div>
                        <b>{r.name}</b>
                        <small>{provName(r.provinceId)}{r.needsReview ? ' · غير مؤكدة' : ''}</small>
                        <small>{nums.length ? nums.join(' · ') : 'فارغة'}</small>
                      </div>
                      <div>
                        {proposal(r)}
                        <small>
                          {r.reason}{r.via ? ` · عُرفت من ${r.via}` : ''}
                          {r.otherwise ? ` · وإن لم تكن نفسها: ${LABEL[r.otherwise]}` : ''}
                        </small>
                        {r.blockedBy.length > 0 && <small className="is-warn">محجوبة عند: {r.blockedBy.join('، ')}</small>}
                      </div>
                      <div className="acl-acts">
                        {quick(r).map((j, i) => <button key={j.label} className={`acl-btn${i === 0 ? ' is-main' : ''}`} disabled={busy} title={j.label} onClick={() => run(j)}>{j.label}</button>)}
                        {r.name.trim() !== 'غير محدد' && r.group !== 'delete' && <button className="acl-btn is-danger" disabled={busy} title={`مسح «${r.name}»${r.stats.sales ? '، ومبيعاتها تنتقل إلى اسم محافظتها أو «غير محدد»' : ''}`} onClick={() => run(deleteJob(r))}>مسح</button>}
                        <button className="acl-btn" disabled={busy} aria-expanded={open} onClick={() => setOpenId(open ? null : r.id)}>إجراء آخر {open ? '▴' : '▾'}</button>
                      </div>
                    </div>
                    {open && (
                      <RowTools key={r.id} row={r} rows={rows} provinces={provinces} busy={busy} provName={provName}
                        onMerge={to => run(mergeJob(r, to))} onFold={pid => run(foldJob(r, pid))} onProvince={pid => run(provJob(r, pid))}
                        onRename={name => rename(r, name)} onOpen={() => openArea(r.id)}
                        simple={[...(r.group !== 'decide' ? [keepJob(r)] : []), ...(r.group !== 'general' && !r.stats.sales ? [generalJob(r)] : [])]}
                        onRun={run} />
                    )}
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

/** كل الإجراءات الأخرى لصف واحد: دمج مع أي منطقة، محافظة، طي، اسم، تأكيد، نقل. */
function RowTools({ row, rows, provinces, busy, provName, onMerge, onFold, onProvince, onRename, onOpen, simple, onRun }: {
  row: ScanRow; rows: ScanRow[]; provinces: { id: number; name: string }[]; busy: boolean; provName: (id: number | null) => string;
  onMerge: (to: ScanRow) => void; onFold: (pid: number) => void; onProvince: (pid: number) => void; onRename: (name: string) => void; onOpen: () => void;
  simple: Job[]; onRun: (j: Job) => void;
}) {
  const [find, setFind] = useState('');
  const [pid, setPid] = useState(row.provinceId ?? row.suggestedProvinceId ?? 0);
  const [name, setName] = useState(row.name);
  const hits = useMemo(() => {
    const k = normAr(find);
    if (!k) return [];
    // الدمج عبر محافظتين مرفوض في الخادم، فلا يُعرض
    return rows.filter(x => x.id !== row.id && (row.provinceId == null || x.provinceId == null || x.provinceId === row.provinceId) && normAr(x.name).includes(k))
      .sort((a, b) => normAr(a.name).length - normAr(b.name).length).slice(0, 8);
  }, [find, rows, row]);
  const baghdad = provName(pid) === 'بغداد';
  return (
    <div className="acl-tools">
      <div className="acl-tool">
        <label htmlFor={`acl-m-${row.id}`}>دمج مع</label>
        <input id={`acl-m-${row.id}`} value={find} onChange={e => setFind(e.target.value)} placeholder="اكتب اسم المنطقة الصحيحة" />
        {hits.map(h => <button key={h.id} className="acl-btn" disabled={busy} title={`دمج «${row.name}» في «${h.name}»`} onClick={() => onMerge(h)}>{h.name} · {provName(h.provinceId)}</button>)}
        {find.trim() && !hits.length && <small>لا توجد منطقة بهذا الاسم{row.provinceId != null ? ` في ${provName(row.provinceId)}` : ''}.</small>}
      </div>
      <div className="acl-tool">
        <label htmlFor={`acl-p-${row.id}`}>المحافظة</label>
        <select id={`acl-p-${row.id}`} value={pid} onChange={e => setPid(Number(e.target.value))}>
          <option value={0}>اختر المحافظة</option>
          {provinces.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
        </select>
        <button className="acl-btn" disabled={busy || !pid} onClick={() => onProvince(pid)}>اعتماد المحافظة</button>
        <button className="acl-btn" disabled={busy || !pid || baghdad} title={baghdad ? 'مناطق بغداد لا تُطوى' : undefined} onClick={() => onFold(pid)}>طي تحتها</button>
      </div>
      <div className="acl-tool">
        <label htmlFor={`acl-n-${row.id}`}>الاسم</label>
        <input id={`acl-n-${row.id}`} value={name} onChange={e => setName(e.target.value)} />
        <button className="acl-btn" disabled={busy || !name.trim() || name.trim() === row.name} onClick={() => onRename(name.trim())}>حفظ الاسم</button>
      </div>
      <div className="acl-tool">
        <label>أو</label>
        {simple.map(j => <button key={j.action} className="acl-btn" disabled={busy} onClick={() => onRun(j)}>{j.label}</button>)}
        <button className="acl-btn" disabled={busy} onClick={onOpen}>فتح نافذة المنطقة</button>
      </div>
    </div>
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
    if (!window.confirm(`التراجع عن: ${describe(m)}؟${m.counts.kind ? '' : `\nيعود إلى «${m.fromName}» كل ما انتقل منها. البيانات التي دخلت بعد الدمج تبقى على «${m.toName}».`}`)) return;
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
    <Modal title="سجل المناطق" onClose={onClose} maxWidth={760}>
      <style>{CSS}</style>
      {err && <ErrBox msg={err} />}
      {!rows ? (!err && <Spinner />) : rows.length === 0 ? (
        <div style={{ padding: 26, textAlign: 'center', color: UI.faint, fontSize: 13, lineHeight: 1.8 }}>لا توجد إجراءات مسجّلة بعد. الدمج الذي حصل قبل 25/12/2026 لا يظهر هنا ولا يمكن التراجع عنه.</div>
      ) : (
        <div className="acl-list">
          {rows.map(m => (
            <div key={m.id} className="acl-row">
              <div><b>{m.fromName}</b><small>{KIND[m.counts.kind ?? 'merge']?.(m.toName)}</small></div>
              <div className="acl-nums">
                {Object.entries(m.counts).filter(([k, n]) => n > 0 && MOVED[k]).map(([k, n]) => `${MOVED[k]} ${num(n)}`).join(' · ') || (m.counts.kind ? '' : 'بلا بيانات')}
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
