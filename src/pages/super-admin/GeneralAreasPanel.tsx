// «المناطق العامة» (طلب المستخدم 2026-12-21): أسماء مناطق وردت في زيارات المندوبين ولم تطابق
// أي منطقة معتمدة أو اسماً مدمجاً — لا تُنشأ لها منطقة. هنا يحدّد السوبر أدمن منطقتها الموجودة:
// للاسم كله (يُحفظ اسماً مدمجاً فيُطابَق تلقائياً بعدها عند الجميع) أو لصيدلية/طبيب بعينه.
// الخادم: server/lib/generalAreas.js — /api/sa/general-areas*
import { useCallback, useEffect, useMemo, useState } from 'react';
import { Modal, Spinner, UI } from './OfficesPage';

interface GArea {
  key: string; name: string; pharmacyVisits: number; doctorVisits: number;
  pharmacies: { name: string; visits: number }[];
  doctors: { id: number; name: string; visits: number }[];
  reps: string[]; lastVisit: string | null;
}
interface AreaOpt { id: number; name: string; provinceId: number | null; needsReview?: boolean }
interface Junk { id: number; name: string; pharmacyVisits: number; doctors: number; sciReps: number }

const norm = (s: string) => s.replace(/[أإآ]/g, 'ا').replace(/ة/g, 'ه').replace(/ى/g, 'ي').replace(/^ال/, '').trim();

/** قائمة اختيار منطقة موجودة (معتمدة) مع بحث. */
function AreaPicker({ areas, provinceName, onPick, busy }: { areas: AreaOpt[]; provinceName: (id: number | null) => string | null; onPick: (a: AreaOpt) => void; busy: boolean }) {
  const [q, setQ] = useState('');
  const hits = useMemo(() => {
    const k = norm(q);
    if (!k) return [];
    return areas.filter(a => norm(a.name).includes(k)).slice(0, 12);
  }, [q, areas]);
  return (
    <div style={{ position: 'relative', minWidth: 200 }}>
      <input value={q} onChange={e => setQ(e.target.value)} placeholder="ابحث عن المنطقة الصحيحة…"
        style={{ width: '100%', padding: '6px 10px', border: `1px solid ${UI.line}`, borderRadius: 8, fontSize: 13, boxSizing: 'border-box' }} />
      {hits.length > 0 && (
        <div style={{ position: 'absolute', zIndex: 5, top: '100%', insetInline: 0, background: '#fff', border: `1px solid ${UI.line}`, borderRadius: 8, boxShadow: '0 8px 20px rgba(15,23,42,.12)', maxHeight: 240, overflowY: 'auto' }}>
          {hits.map(a => (
            <button key={a.id} disabled={busy} onClick={() => { onPick(a); setQ(''); }}
              style={{ display: 'flex', justifyContent: 'space-between', width: '100%', padding: '7px 10px', border: 'none', background: 'none', cursor: 'pointer', fontSize: 13, textAlign: 'right' }}>
              <span>{a.name}</span><span style={{ color: UI.faint, fontSize: 12 }}>{provinceName(a.provinceId) ?? 'بلا محافظة'}</span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

export default function GeneralAreasPanel({ token, areas, provinceName, onClose, onChanged }: {
  token: string | null; areas: AreaOpt[]; provinceName: (id: number | null) => string | null;
  onClose: () => void; onChanged: () => void;
}) {
  const H = useCallback(() => ({ Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }), [token]);
  const [list, setList] = useState<GArea[] | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState('');
  const [q, setQ] = useState('');
  const [junk, setJunk] = useState<Junk[] | null>(null);
  const [junkSel, setJunkSel] = useState<Set<number>>(new Set());
  const approved = useMemo(() => areas.filter(a => !a.needsReview && a.name.trim() !== 'غير محدد'), [areas]);

  const load = useCallback(async () => {
    const r = await fetch('/api/sa/general-areas', { headers: H() });
    const j = await r.json().catch(() => null);
    setList(j?.data ?? []);
  }, [H]);
  useEffect(() => { load(); }, [load]);

  const assign = async (g: GArea, a: AreaOpt, extra: { pharmacyName?: string; doctorId?: number } = {}) => {
    const what = extra.pharmacyName ? `صيدلية «${extra.pharmacyName}»` : extra.doctorId ? `الطبيب` : `كل «${g.name}»`;
    if (!window.confirm(`اعتماد ${what} ضمن منطقة «${a.name}»؟${!extra.pharmacyName && !extra.doctorId ? '\n\nيُحفظ الاسم كاسم مدمج: كل زيارة قادمة بهذا الاسم تُحسب على «' + a.name + '» تلقائياً عند الجميع.' : ''}`)) return;
    setBusy(true); setMsg('');
    try {
      const r = await fetch('/api/sa/general-areas/assign', { method: 'POST', headers: H(), body: JSON.stringify({ key: g.key, areaId: a.id, ...extra }) });
      const j = await r.json();
      if (!r.ok || !j.success) throw new Error(j.error || 'تعذّر الاعتماد');
      setMsg(`✅ «${a.name}»: ${j.data.pharmacyVisits} زيارة صيدلية و${j.data.doctors} طبيب${j.data.alias ? ' — وحُفظ الاسم مدمجاً' : ''}.`);
      await load(); onChanged();
    } catch (e: any) { setMsg(`⚠️ ${e.message}`); } finally { setBusy(false); }
  };

  const remove = async (g: GArea) => {
    const parts = [g.pharmacyVisits && `${g.pharmacyVisits} زيارة صيدلية`, g.doctorVisits && `${g.doctorVisits} زيارة طبيب`].filter(Boolean).join(' و');
    if (!window.confirm(`مسح «${g.name}»؟\n${parts ? `\n• تُحذف ${parts}، وتنقص من عدد زيارات المندوبين.` : ''}${g.doctors.length ? '\n• الأطباء أنفسهم يبقون، ويُزال عنهم اسم هذه المنطقة.' : ''}\n• المبيعات لا تتأثر.\n\nيمكن التراجع من «سجل المناطق». وإذا ورد الاسم في ملف جديد يظهر هنا من جديد.`)) return;
    setBusy(true); setMsg('');
    try {
      const r = await fetch('/api/sa/general-areas/delete', { method: 'POST', headers: H(), body: JSON.stringify({ key: g.key }) });
      const j = await r.json();
      if (!r.ok || !j.success) throw new Error(j.error || 'تعذّر المسح');
      setMsg(`✅ مُسح «${j.data.name}»: ${j.data.pharmacyVisits} زيارة صيدلية و${j.data.doctorVisits} زيارة طبيب. التراجع من «سجل المناطق».`);
      await load(); onChanged();
    } catch (e: any) { setMsg(`⚠️ ${e.message}`); } finally { setBusy(false); }
  };

  const junkCheck = async (apply: boolean) => {
    if (apply && !junkSel.size) return;
    if (apply && !window.confirm(`نقل ${junkSel.size} منطقة غير معتمدة أنشأتها ملفات الزيارات إلى «المناطق العامة» وحذفها من قائمة المناطق؟\n(زياراتها وأطباؤها تبقى، وتظهر هنا بنفس الاسم لتحديد منطقتها)`)) return;
    setBusy(true); setMsg('');
    try {
      const r = await fetch('/api/sa/general-areas/junk', { method: 'POST', headers: H(), body: JSON.stringify({ apply, ids: [...junkSel] }) });
      const j = await r.json();
      if (!r.ok || !j.success) throw new Error(j.error || 'تعذّر');
      if (apply) { setMsg(`✅ نُقلت ${j.data.moved} منطقة${j.data.failed?.length ? ` (بقيت ${j.data.failed.length} لارتباطات أخرى)` : ''}.`); setJunk(null); await load(); onChanged(); }
      else { setJunk(j.data.areas); setJunkSel(new Set(j.data.areas.map((a: Junk) => a.id))); }
    } catch (e: any) { setMsg(`⚠️ ${e.message}`); } finally { setBusy(false); }
  };

  const shown = useMemo(() => {
    const k = norm(q);
    return (list ?? []).filter(g => !k || norm(g.name).includes(k) || g.pharmacies.some(p => norm(p.name).includes(k)) || g.doctors.some(d => norm(d.name).includes(k)));
  }, [list, q]);
  const fmtDate = (s: string | null) => (s ? new Date(s).toLocaleDateString('ar-IQ') : '');

  return (
    <Modal title="المناطق العامة — أسماء لم تطابق أي منطقة" onClose={onClose} maxWidth={860}>
      <div style={{ fontSize: 12.5, color: UI.muted, marginBottom: 10, lineHeight: 1.7 }}>
        زيارات الصيدليات والأطباء التي ورد فيها اسم منطقة غير موجود في التطبيق ولا في الأسماء المدمجة. لا تُنشأ لها منطقة جديدة —
        حدّد المنطقة الصحيحة للاسم كله أو لصيدلية/طبيب بعينه، فتنتقل الزيارات والتفاصيل إليها ويُعتمد ذلك عند الجميع.
        أو امسح الاسم مع زياراته، ويمكن التراجع من «سجل المناطق».
      </div>
      <div style={{ display: 'flex', gap: 8, alignItems: 'center', marginBottom: 10, flexWrap: 'wrap' }}>
        <input value={q} onChange={e => setQ(e.target.value)} placeholder="بحث باسم المنطقة أو الصيدلية أو الطبيب…"
          style={{ flex: 1, minWidth: 200, padding: '7px 10px', border: `1px solid ${UI.line}`, borderRadius: 8, fontSize: 13 }} />
        <button disabled={busy} onClick={() => junkCheck(false)} title="مناطق غير معتمدة بلا محافظة أنشأتها ملفات الزيارات سابقاً"
          style={{ padding: '7px 12px', border: `1px solid ${UI.line}`, borderRadius: 8, background: '#fff', cursor: 'pointer', fontSize: 12.5 }}>
          🧹 المناطق الوهمية القديمة
        </button>
      </div>
      {msg && <div style={{ fontSize: 13, marginBottom: 8 }}>{msg}</div>}
      {junk && (
        <div style={{ border: '1px solid #fde68a', background: '#fffbeb', borderRadius: 10, padding: 10, marginBottom: 10, fontSize: 12.5 }}>
          {junk.length === 0 ? 'لا توجد مناطق وهمية قديمة قابلة للنقل.' : <>
            <div style={{ marginBottom: 6 }}><b>{junk.length}</b> منطقة بلا محافظة أنشأتها ملفات الزيارات — لا مبيعات ولا صيدليات مسجّلة، فقط زيارات/أطباء. أزل العلامة عن أي منطقة حقيقية:</div>
            <div style={{ maxHeight: 220, overflowY: 'auto', color: UI.text, display: 'grid', gridTemplateColumns: 'repeat(auto-fill,minmax(230px,1fr))', gap: 4 }}>
              {junk.map(a => (
                <label key={a.id} style={{ display: 'flex', gap: 6, alignItems: 'center', cursor: 'pointer' }}>
                  <input type="checkbox" checked={junkSel.has(a.id)} onChange={() => setJunkSel(s => { const n = new Set(s); if (n.has(a.id)) n.delete(a.id); else n.add(a.id); return n; })} />
                  <span>{a.name} <span style={{ color: UI.faint }}>({a.pharmacyVisits} ص · {a.doctors} ط)</span></span>
                </label>
              ))}
            </div>
            <button disabled={busy || !junkSel.size} onClick={() => junkCheck(true)} style={{ marginTop: 8, padding: '6px 12px', borderRadius: 8, border: 'none', background: '#d97706', color: '#fff', cursor: 'pointer' }}>نقل {junkSel.size} إلى المناطق العامة</button>
          </>}
        </div>
      )}
      {list === null ? <div style={{ padding: 30, textAlign: 'center' }}><Spinner /></div>
        : shown.length === 0 ? <div style={{ padding: 30, textAlign: 'center', color: UI.faint }}>لا توجد أسماء غير مطابقة 🎉</div>
        : (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
            {shown.map(g => {
              const isOpen = open === g.key;
              return (
                <div key={g.key} style={{ border: `1px solid ${UI.line}`, borderRadius: 10, padding: '8px 10px' }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
                    <button onClick={() => setOpen(isOpen ? null : g.key)} style={{ border: 'none', background: 'none', cursor: 'pointer', fontSize: 13, color: UI.faint }}>{isOpen ? '▾' : '▸'}</button>
                    <div style={{ flex: 1, minWidth: 160 }}>
                      <div style={{ fontWeight: 700, color: UI.ink, fontSize: 13.5 }}>{g.name}</div>
                      <div style={{ fontSize: 11.5, color: UI.muted }}>
                        {g.pharmacyVisits > 0 && `${g.pharmacyVisits} زيارة صيدلية (${g.pharmacies.length} صيدلية)`}
                        {g.pharmacyVisits > 0 && g.doctors.length > 0 && ' · '}
                        {g.doctors.length > 0 && `${g.doctors.length} طبيب (${g.doctorVisits} زيارة)`}
                        {g.reps.length > 0 && ` · ${g.reps.slice(0, 3).join('، ')}${g.reps.length > 3 ? ` +${g.reps.length - 3}` : ''}`}
                        {g.lastVisit && ` · آخر زيارة ${fmtDate(g.lastVisit)}`}
                      </div>
                    </div>
                    <AreaPicker areas={approved} provinceName={provinceName} busy={busy} onPick={a => assign(g, a)} />
                    <button disabled={busy} onClick={() => remove(g)} aria-label={`مسح ${g.name}`}
                      style={{ padding: '6px 12px', border: '1px solid #fecaca', borderRadius: 8, background: '#fff', color: '#dc2626', cursor: 'pointer', fontSize: 12.5 }}>مسح</button>
                  </div>
                  {isOpen && (
                    <div style={{ marginTop: 8, paddingInlineStart: 26, display: 'flex', flexDirection: 'column', gap: 4 }}>
                      {g.pharmacies.map(p => (
                        <div key={`p-${p.name}`} style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 12.5 }}>
                          <span style={{ color: '#047857' }}>💊</span>
                          <span style={{ flex: 1 }}>{p.name} <span style={{ color: UI.faint }}>({p.visits} زيارة)</span></span>
                          <AreaPicker areas={approved} provinceName={provinceName} busy={busy} onPick={a => assign(g, a, { pharmacyName: p.name })} />
                        </div>
                      ))}
                      {g.doctors.map(d => (
                        <div key={`d-${d.id}`} style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 12.5 }}>
                          <span style={{ color: '#7c3aed' }}>🩺</span>
                          <span style={{ flex: 1 }}>{d.name} <span style={{ color: UI.faint }}>({d.visits} زيارة)</span></span>
                          <AreaPicker areas={approved} provinceName={provinceName} busy={busy} onPick={a => assign(g, a, { doctorId: d.id })} />
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
    </Modal>
  );
}
