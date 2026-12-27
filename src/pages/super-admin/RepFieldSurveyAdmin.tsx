// سيرفي المندوبين — كل ما سجّله المندوبون/التيم ليدر من «سيرفي المندوب» في جدول
// واحد على شكل إكسل: بحث وفلترة وفرز، تعديل الخلية مباشرة (يُحفظ في نفس الجدول
// الذي يقرأ منه الجميع، فيظهر عند الكل)، حذف، وتصدير إكسل.
// معزول: لا علاقة له بالكولات أو الزيارات أو السيرفي الرئيسي.
import { Fragment, useCallback, useEffect, useMemo, useState, type CSSProperties } from 'react';
import * as XLSX from 'xlsx';
import { useSuperAdmin } from '../../context/SuperAdminContext';
import { UI } from './OfficesPage';
import { Bar, Stat, statGrid, ghost, solid, inputSm, th, td, TAG, Empty } from './saKit';
import RepSurveyCompareModal from '../../components/RepSurveyCompareModal';
import RepSurveyConfirmations from '../../components/RepSurveyConfirmations';
import RepSurveyCampaignPanel from './RepSurveyCampaignPanel';

interface Entry {
  id: number;
  userId: number;
  repName: string;
  repRole: string | null;
  repActive: boolean;
  office: string | null;
  company: string | null;
  kind: 'doctor' | 'pharmacy';
  name: string;
  specialty: string | null;
  areaParent?: string | null;
  className: string | null;
  areaName: string;
  notes: string | null;
  phone?: string | null;
  photoUrl?: string | null;
  closedReason?: string | null;
  closedAt?: string | null;
  nearPharmacies: string[];
  linkedDoctors: number;
  latitude: number;
  longitude: number;
  accuracy: number | null;
  createdAt: string;
  editedAt: string | null;
  editedByName: string | null;
}

type Field = 'name' | 'specialty' | 'className' | 'areaName' | 'notes' | 'nearPharmacies' | 'latitude' | 'longitude' | 'phone';
type SortKey = 'id' | 'kind' | 'name' | 'specialty' | 'className' | 'areaName' | 'repName' | 'company' | 'office' | 'createdAt' | 'editedAt';

const ROLE: Record<string, string> = { scientific_rep: 'مندوب', team_leader: 'تيم ليدر' };
const PAGE = 300;
const splitList = (s: string) => s.split(/[,،\n]+/).map(x => x.trim()).filter(Boolean);
const fmtDate = (s: string | null) => (s ? new Date(s).toLocaleString('en-GB', { year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' }) : '');
const norm = (s: unknown) => String(s ?? '').toLowerCase().replace(/[أإآ]/g, 'ا').replace(/ة/g, 'ه').replace(/ى/g, 'ي').trim();

function cellText(e: Entry, f: Field): string {
  if (f === 'nearPharmacies') return e.nearPharmacies.join('، ');
  const v = e[f];
  return v == null ? '' : String(v);
}

export default function RepFieldSurveyAdmin({ onBack }: { onBack: () => void }) {
  const { token } = useSuperAdmin();
  const H = useMemo(() => ({ Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }), [token]);

  const [rows, setRows] = useState<Entry[]>([]);
  const [loading, setLoading] = useState(true);
  const [err, setErr] = useState<string | null>(null);
  const [q, setQ] = useState('');
  const [kind, setKind] = useState<'' | 'doctor' | 'pharmacy'>('');
  const [office, setOffice] = useState('');
  const [rep, setRep] = useState('');
  const [area, setArea] = useState('');
  const [sort, setSort] = useState<{ key: SortKey; dir: 1 | -1 }>({ key: 'createdAt', dir: -1 });
  const [limit, setLimit] = useState(PAGE);
  const [editing, setEditing] = useState<{ id: number; field: Field; value: string } | null>(null);
  const [saving, setSaving] = useState<number | null>(null);
  const [flash, setFlash] = useState<string | null>(null);
  const [view, setView] = useState<'grid' | 'campaign'>('grid');
  // مقارنة سيرفي مندوب (عادةً في الوضع المستقل) بالسيرفي السابق لمناطقه
  const [compareOpen, setCompareOpen] = useState(false);
  const [confOpen, setConfOpen] = useState(false);
  const compareReps = useMemo(() => {
    const m = new Map<number, { userId: number; name: string; company: string | null }>();
    for (const e of rows) if (!m.has(e.userId)) m.set(e.userId, { userId: e.userId, name: e.repName, company: e.company ?? null });
    return [...m.values()].sort((a, b) => a.name.localeCompare(b.name, 'ar'));
  }, [rows]);
  const compareHeaders = useCallback(() => H, [H]);

  const load = useCallback(async () => {
    setLoading(true); setErr(null);
    try {
      const r = await fetch('/api/super-admin/rep-field-survey/entries', { headers: H });
      const j = await r.json();
      if (!r.ok || !j.success) throw new Error(j.message || j.error || `HTTP ${r.status}`);
      setRows(j.data);
    } catch (e) { setErr((e as Error).message); }
    finally { setLoading(false); }
  }, [H]);
  useEffect(() => { load(); }, [load]);

  // إعداد عام: إخفاء أسماء المندوبين السابقين من سجلات المندوب (تبقى اقتراحات عند الكتابة)
  const [hidePeers, setHidePeers] = useState<boolean | null>(null);
  useEffect(() => {
    fetch('/api/super-admin/rep-field-survey/settings', { headers: H })
      .then(r => r.json()).then(j => { if (j.success) setHidePeers(!!j.data.hidePeerNames); }).catch(() => {});
  }, [H]);
  const toggleHidePeers = async () => {
    if (hidePeers == null) return;
    const next = !hidePeers;
    setHidePeers(next);
    try {
      const r = await fetch('/api/super-admin/rep-field-survey/settings', { method: 'PUT', headers: H, body: JSON.stringify({ hidePeerNames: next }) });
      const j = await r.json();
      if (!r.ok || !j.success) throw new Error(j.message || `HTTP ${r.status}`);
      setHidePeers(!!j.data.hidePeerNames);
    } catch (e) { setHidePeers(!next); alert((e as Error).message); }
  };
  useEffect(() => { setLimit(PAGE); }, [q, kind, office, rep, area, sort]);

  const offices = useMemo(() => [...new Set(rows.map(r => r.office).filter(Boolean) as string[])].sort((a, b) => a.localeCompare(b, 'ar')), [rows]);
  const reps = useMemo(() => {
    const m = new Map<number, string>();
    rows.forEach(r => { if (!office || r.office === office) m.set(r.userId, r.repName); });
    return [...m.entries()].sort((a, b) => a[1].localeCompare(b[1], 'ar'));
  }, [rows, office]);
  const areas = useMemo(() => [...new Set(rows.filter(r => (!office || r.office === office) && (!rep || String(r.userId) === rep)).map(r => r.areaName))].sort((a, b) => a.localeCompare(b, 'ar')), [rows, office, rep]);

  const filtered = useMemo(() => {
    const terms = norm(q).split(/\s+/).filter(Boolean);
    const out = rows.filter(r =>
      (!kind || r.kind === kind)
      && (!office || r.office === office)
      && (!rep || String(r.userId) === rep)
      && (!area || r.areaName === area)
      && (!terms.length || (() => {
        const hay = norm([r.name, r.specialty, r.className, r.areaName, r.notes, r.repName, r.company, r.office, r.nearPharmacies.join(' '), r.id].join(' '));
        return terms.every(t => hay.includes(t));
      })()));
    const { key, dir } = sort;
    return out.sort((a, b) => {
      const va = a[key] ?? '', vb = b[key] ?? '';
      if (typeof va === 'number' && typeof vb === 'number') return (va - vb) * dir;
      return String(va).localeCompare(String(vb), 'ar') * dir;
    });
  }, [rows, q, kind, office, rep, area, sort]);

  const stats = useMemo(() => ({
    doctors: filtered.filter(r => r.kind === 'doctor').length,
    pharmacies: filtered.filter(r => r.kind === 'pharmacy').length,
    reps: new Set(filtered.map(r => r.userId)).size,
    areas: new Set(filtered.map(r => r.areaName)).size,
  }), [filtered]);

  const show = (m: string) => { setFlash(m); setTimeout(() => setFlash(null), 3500); };

  const commit = async () => {
    if (!editing) return;
    const { id, field, value } = editing;
    const row = rows.find(r => r.id === id);
    setEditing(null);
    if (!row || value.trim() === cellText(row, field).trim()) return;
    let body: Record<string, unknown>;
    if (field === 'nearPharmacies') body = { nearPharmacies: splitList(value) };
    else if (field === 'latitude' || field === 'longitude') {
      const n = Number(value);
      if (!Number.isFinite(n)) { show('قيمة الإحداثي غير صحيحة'); return; }
      body = { [field]: n };
    } else body = { [field]: value };
    setSaving(id);
    try {
      const r = await fetch(`/api/super-admin/rep-field-survey/entries/${id}`, { method: 'PATCH', headers: H, body: JSON.stringify(body) });
      const j = await r.json().catch(() => ({}));
      if (!r.ok || !j.success) throw new Error(j.message || j.error || `HTTP ${r.status}`);
      // إعادة تحميل الكل: تغيير اسم صيدلية يتتالى إلى أطبائها
      await load();
      show('تم الحفظ');
    } catch (e) { show(`فشل الحفظ: ${(e as Error).message}`); }
    finally { setSaving(null); }
  };

  const remove = async (e: Entry) => {
    if (!confirm(`حذف «${e.name}» (${e.kind === 'doctor' ? 'طبيب' : 'صيدلية'}) من سيرفي ${e.repName}؟`)) return;
    setSaving(e.id);
    try {
      const r = await fetch(`/api/super-admin/rep-field-survey/entries/${e.id}`, { method: 'DELETE', headers: H });
      const j = await r.json().catch(() => ({}));
      if (!r.ok || !j.success) throw new Error(j.message || j.error || `HTTP ${r.status}`);
      setRows(rs => rs.filter(x => x.id !== e.id));
      show('تم الحذف');
    } catch (er) { show(`فشل الحذف: ${(er as Error).message}`); }
    finally { setSaving(null); }
  };

  const exportXlsx = () => {
    const data = filtered.map(r => ({
      'رقم': r.id,
      'النوع': r.kind === 'doctor' ? 'طبيب' : 'صيدلية',
      'الاسم': r.name,
      'الاختصاص': r.specialty ?? '',
      'الصنف': r.className ?? '',
      'المنطقة الرئيسية': r.areaParent ?? r.areaName,
      'المنطقة الثانوية': r.areaParent ? r.areaName : '',
      'الصيدليات القريبة': r.nearPharmacies.join('، '),
      'أطباء مرتبطون': r.kind === 'pharmacy' ? r.linkedDoctors : '',
      'ملاحظات': r.notes ?? '',
      'الهاتف': r.phone ?? '',
      'الحالة': r.closedReason ?? 'موجود',
      'الصورة': r.photoUrl ? `${window.location.origin}${r.photoUrl}` : '',
      'المندوب': r.repName,
      'الصفة': ROLE[r.repRole ?? ''] ?? r.repRole ?? '',
      'الشركة': r.company ?? '',
      'المكتب': r.office ?? '',
      'خط العرض': r.latitude,
      'خط الطول': r.longitude,
      'الدقة (م)': r.accuracy != null ? Math.round(r.accuracy) : '',
      'رابط الخريطة': `https://maps.google.com/?q=${r.latitude},${r.longitude}`,
      'تاريخ التسجيل': fmtDate(r.createdAt),
      'آخر تعديل': fmtDate(r.editedAt),
      'عدّله': r.editedByName ?? '',
    }));
    const ws = XLSX.utils.json_to_sheet(data);
    ws['!cols'] = Object.keys(data[0] ?? { a: 1 }).map(k => ({ wch: ['الاسم', 'الصيدليات القريبة', 'ملاحظات', 'رابط الخريطة'].includes(k) ? 30 : 14 }));
    ws['!views'] = [{ RTL: true }] as never;
    const wb = XLSX.utils.book_new();
    wb.Workbook = { Views: [{ RTL: true }] };
    XLSX.utils.book_append_sheet(wb, ws, 'سيرفي المندوبين');
    XLSX.writeFile(wb, `سيرفي_المندوبين_${new Date().toISOString().slice(0, 10)}.xlsx`);
  };

  const sortBy = (key: SortKey) => setSort(s => ({ key, dir: s.key === key ? (s.dir === 1 ? -1 : 1) : 1 }));
  const thCell = (label: string, k?: SortKey, w?: number) => (
    <Fragment key={label + (k ?? '')}>
    <th style={{ ...th, position: 'sticky', top: 0, zIndex: 2, cursor: k ? 'pointer' : 'default', minWidth: w }} onClick={k ? () => sortBy(k) : undefined}>
      {label}{k && sort.key === k ? (sort.dir === 1 ? ' ▲' : ' ▼') : ''}
    </th>
    </Fragment>
  );

  const cell = (e: Entry, f: Field, w?: number, disabled?: boolean) => {
    const isEd = editing?.id === e.id && editing.field === f;
    const base: CSSProperties = { ...td, minWidth: w, maxWidth: 320, cursor: disabled ? 'default' : 'cell', whiteSpace: 'pre-wrap', wordBreak: 'break-word' };
    if (disabled) return <td style={{ ...base, background: '#fafafa', color: UI.faint }}>—</td>;
    if (isEd) {
      const multi = f === 'notes' || f === 'nearPharmacies';
      const props = {
        autoFocus: true,
        value: editing.value,
        onChange: (ev: { target: { value: string } }) => setEditing({ ...editing, value: ev.target.value }),
        onBlur: commit,
        onKeyDown: (ev: React.KeyboardEvent) => {
          if (ev.key === 'Escape') setEditing(null);
          else if (ev.key === 'Enter' && !(multi && ev.shiftKey)) { ev.preventDefault(); (ev.target as HTMLElement).blur(); }
        },
        style: { ...inputSm, width: '100%', minWidth: w, border: `1.5px solid ${UI.accent}` } as CSSProperties,
      };
      return <td style={{ ...base, padding: 3, background: '#eef2ff' }}>{multi ? <textarea rows={2} {...props} /> : <input {...props} />}</td>;
    }
    return (
      <td style={base} title="اضغط مرتين للتعديل" onDoubleClick={() => setEditing({ id: e.id, field: f, value: cellText(e, f) })}>
        {cellText(e, f)}
      </td>
    );
  };

  const visible = filtered.slice(0, limit);

  if (view === 'campaign') return <RepSurveyCampaignPanel onBack={() => { setView('grid'); load(); }} />;

  return (
    <div style={{ direction: 'rtl' }}>
      <Bar end={<>
        <button style={ghost()} onClick={load} disabled={loading}>{loading ? '…' : '⟳ تحديث'}</button>
        <button style={solid('#4f46e5')} onClick={() => setView('campaign')}>📊 يوم السيرفي</button>
        <button style={ghost()} onClick={() => setCompareOpen(true)} disabled={!rows.length}>⚖ مقارنة بالسيرفي السابق</button>
        <button style={ghost()} onClick={() => setConfOpen(true)}>✔ التأكيدات والتعديلات</button>
        <label title="مفعّل: المندوب لا يرى في سجلاته وخريطته أسماء المندوبين السابقين بمناطقه حتى يؤكّدها — تبقى تُقترح عليه أثناء كتابة الاسم. يسري على كل المندوبين."
          style={{ ...ghost(hidePeers ? '#15803d' : UI.muted), display: 'inline-flex', alignItems: 'center', gap: 6, cursor: hidePeers == null ? 'default' : 'pointer' }}>
          <input type="checkbox" checked={!!hidePeers} disabled={hidePeers == null} onChange={toggleHidePeers} />
          إخفاء الأسماء السابقة عن المندوبين
        </label>
        <button style={solid('#15803d')} onClick={exportXlsx} disabled={!filtered.length}>⬇ تصدير إكسل ({filtered.length})</button>
      </>}>
        <button style={ghost()} onClick={onBack}>→ السيرفيات</button>
        <span style={{ fontWeight: 800, fontSize: 15, color: UI.ink }}>📍 سيرفي المندوبين</span>
        {flash && <span style={flash.startsWith('فشل') ? TAG.bad : TAG.ok}>{flash}</span>}
      </Bar>

      <div style={statGrid}>
        <Stat label="أطباء" value={stats.doctors.toLocaleString('en-US')} tone="#1d4ed8" />
        <Stat label="صيدليات" value={stats.pharmacies.toLocaleString('en-US')} tone="#c2410c" />
        <Stat label="مندوبون" value={stats.reps} />
        <Stat label="مناطق" value={stats.areas} />
      </div>

      <Bar>
        <input style={{ ...inputSm, flex: '1 1 220px' }} placeholder="بحث بالاسم، المنطقة، الصيدلية، المندوب…" value={q} onChange={e => setQ(e.target.value)} />
        <select style={inputSm} value={kind} onChange={e => setKind(e.target.value as typeof kind)}>
          <option value="">الكل</option><option value="doctor">أطباء</option><option value="pharmacy">صيدليات</option>
        </select>
        <select style={inputSm} value={office} onChange={e => { setOffice(e.target.value); setRep(''); setArea(''); }}>
          <option value="">كل المكاتب</option>{offices.map(o => <option key={o} value={o}>{o}</option>)}
        </select>
        <select style={{ ...inputSm, maxWidth: 200 }} value={rep} onChange={e => { setRep(e.target.value); setArea(''); }}>
          <option value="">كل المندوبين</option>{reps.map(([id, n]) => <option key={id} value={id}>{n}</option>)}
        </select>
        <select style={{ ...inputSm, maxWidth: 200 }} value={area} onChange={e => setArea(e.target.value)}>
          <option value="">كل المناطق</option>{areas.map(a => <option key={a} value={a}>{a}</option>)}
        </select>
        {(q || kind || office || rep || area) && <button style={ghost(UI.muted)} onClick={() => { setQ(''); setKind(''); setOffice(''); setRep(''); setArea(''); }}>مسح</button>}
      </Bar>

      {err && <div style={{ ...TAG.bad, display: 'block', padding: 10, marginBottom: 10 }}>{err}</div>}

      {loading && !rows.length ? <Empty text="جارِ التحميل…" /> : !filtered.length ? <Empty text="لا توجد سجلات" /> : (
        <div style={{ border: `1px solid ${UI.line}`, borderRadius: 10, overflow: 'auto', maxHeight: 'calc(100vh - 330px)' }}>
          <table style={{ borderCollapse: 'collapse', width: '100%', fontSize: 12.5 }}>
            <thead>
              <tr>
                {thCell("#", "id", undefined)}
                {thCell("النوع", "kind", undefined)}
                {thCell("الاسم", "name", 160)}
                {thCell("الاختصاص", "specialty", 110)}
                {thCell("الصنف", "className", 70)}
                {thCell("المنطقة", "areaName", 110)}
                {thCell("الصيدليات القريبة / الأطباء", undefined, 180)}
                {thCell("ملاحظات", undefined, 160)}
                {thCell("الهاتف", undefined, 110)}
                {thCell("الحالة / الصورة", undefined, 100)}
                {thCell("المندوب", "repName", 120)}
                {thCell("الشركة", "company", 110)}
                {thCell("المكتب", "office", 90)}
                {thCell("خط العرض", undefined, 95)}
                {thCell("خط الطول", undefined, 95)}
                {thCell("الدقة", undefined, undefined)}
                {thCell("التسجيل", "createdAt", 120)}
                {thCell("آخر تعديل", "editedAt", 140)}
                {thCell("", undefined, undefined)}
              </tr>
            </thead>
            <tbody>
              {visible.map(e => (
                <tr key={e.id} style={{ opacity: saving === e.id ? 0.5 : 1, background: e.kind === 'pharmacy' ? '#fffaf5' : undefined }}>
                  <td style={{ ...td, color: UI.faint }}>{e.id}</td>
                  <td style={td}><span style={e.kind === 'doctor' ? TAG.info : TAG.warn}>{e.kind === 'doctor' ? 'طبيب' : 'صيدلية'}</span></td>
                  {cell(e, "name", 160)}
                  {cell(e, "specialty", 110, e.kind !== 'doctor')}
                  {cell(e, "className", 70, e.kind !== 'doctor')}
                  {cell(e, "areaName", 110)}
                  {e.kind === 'doctor'
                    ? cell(e, "nearPharmacies", 180)
                    : <td style={{ ...td, color: UI.muted }}>{e.linkedDoctors ? `${e.linkedDoctors} طبيب` : '—'}</td>}
                  {cell(e, "notes", 160)}
                  {cell(e, "phone", 110)}
                  <td style={td}>
                    {e.closedReason ? <span style={TAG.bad}>{e.closedReason}</span> : <span style={TAG.ok}>موجود</span>}
                    {e.photoUrl && <a href={e.photoUrl} target="_blank" rel="noreferrer" style={{ marginInlineStart: 6 }}><img src={e.photoUrl} alt="" style={{ width: 34, height: 34, objectFit: 'cover', borderRadius: 6, verticalAlign: 'middle' }} /></a>}
                  </td>
                  <td style={td}>
                    {e.repName}
                    {e.repRole === 'team_leader' && <span style={{ ...TAG.violet, marginInlineStart: 4 }}>TL</span>}
                    {!e.repActive && <span style={{ ...TAG.mute, marginInlineStart: 4 }}>موقوف</span>}
                  </td>
                  <td style={{ ...td, color: UI.muted }}>{e.company ?? ''}</td>
                  <td style={{ ...td, color: UI.muted }}>{e.office ?? ''}</td>
                  {cell(e, "latitude", 95)}
                  {cell(e, "longitude", 95)}
                  <td style={td}>
                    <a href={`https://maps.google.com/?q=${e.latitude},${e.longitude}`} target="_blank" rel="noreferrer" title="فتح على الخريطة" style={{ color: '#1d4ed8', textDecoration: 'none' }}>
                      🗺 {e.accuracy != null ? `±${Math.round(e.accuracy)}` : ''}
                    </a>
                  </td>
                  <td style={{ ...td, color: UI.muted, whiteSpace: 'nowrap' }}>{fmtDate(e.createdAt)}</td>
                  <td style={{ ...td, color: UI.muted, whiteSpace: 'nowrap' }}>{e.editedAt ? <>{fmtDate(e.editedAt)}{e.editedByName && <div style={{ fontSize: 11 }}>{e.editedByName}</div>}</> : ''}</td>
                  <td style={td}><button style={ghost('#b91c1c')} onClick={() => remove(e)} disabled={saving === e.id}>حذف</button></td>
                </tr>
              ))}
            </tbody>
          </table>
          {filtered.length > limit && (
            <div style={{ textAlign: 'center', padding: 10 }}>
              <button style={ghost()} onClick={() => setLimit(l => l + PAGE)}>عرض المزيد ({(filtered.length - limit).toLocaleString('en-US')} متبقٍ)</button>
            </div>
          )}
        </div>
      )}
      {confOpen && (
        <div className="modal-overlay rfs-modal-overlay" onClick={() => setConfOpen(false)}>
          <div className="modal rfs-modal rfs-compare-modal" onClick={e => e.stopPropagation()}>
            <div className="modal-header">
              <h2>تأكيدات المندوبين ومراجعة تعديلاتهم</h2>
              <button className="modal-close" onClick={() => setConfOpen(false)}>✕</button>
            </div>
            <div className="modal-body">
              <RepSurveyConfirmations apiBase="/api/super-admin/rep-field-survey" headers={compareHeaders} onChanged={load} />
            </div>
          </div>
        </div>
      )}
      {compareOpen && (
        <RepSurveyCompareModal
          apiBase="/api/super-admin/rep-field-survey"
          headers={compareHeaders}
          reps={compareReps}
          initialRepId={rep ? Number(rep) : null}
          onClose={() => setCompareOpen(false)}
          onChanged={load}
        />
      )}
    </div>
  );
}
