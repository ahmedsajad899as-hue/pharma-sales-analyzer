// يوم السيرفي الشامل — السوبر أدمن يحدد الفترة (بداية/نهاية) ويتابع مباشرة:
// كم مندوباً بدأ، من بلا نشاط منذ ساعة، وتغطية كل محافظة ومنطقة (كم من الأسماء
// المعروفة أُكّد أو عُلّم مغلقاً)، وكم اسماً جديداً أُضيف. يتحدث كل دقيقة.
import { useCallback, useEffect, useMemo, useState } from 'react';
import * as XLSX from 'xlsx';
import { useSuperAdmin } from '../../context/SuperAdminContext';
import { UI } from './OfficesPage';
import { Bar, Stat, statGrid, ghost, solid, inputSm, th, td, TAG, Empty, Seg } from './saKit';

interface Campaign { id: number; name: string; startsAt: string; endsAt: string; isActive: boolean }
interface RepRow {
  userId: number; name: string; role: string; province: string; company: string | null;
  confirms: number; closes: number; edits: number; newDoctors: number; newPharmacies: number;
  withPhoto: number; withPhone: number; areas: string[]; lastAt: string | null; total: number; idle: boolean;
}
interface AreaRow {
  key: string; name: string; province: string | null; known: number; knownDoctors: number; knownPharmacies: number;
  covered: number; closed: number; newDoctors: number; newPharmacies: number; reps: number; coverage: number | null;
}
interface ProvRow {
  province: string; reps: number; activeReps: number; known: number; covered: number; closed: number;
  newDoctors: number; newPharmacies: number; areas: number; coverage: number | null;
}
interface Dash {
  campaign: Campaign; now: string; started: boolean; ended: boolean;
  totals: { reps: number; activeReps: number; idleReps: number; confirms: number; closes: number; newDoctors: number; newPharmacies: number; withPhoto: number; known: number; covered: number; coverage: number | null };
  provinces: ProvRow[]; reps: RepRow[]; areas: AreaRow[];
  hourly: { hour: string; date: string; count: number }[];
}

const BASE = '/api/super-admin/rep-field-survey';
// datetime-local ↔ ISO بتوقيت بغداد (UTC+3) مهما كان توقيت جهاز السوبر أدمن
const toLocalInput = (iso: string) => new Date(new Date(iso).getTime() + 3 * 3600 * 1000).toISOString().slice(0, 16);
const fromLocalInput = (v: string) => new Date(`${v}:00+03:00`).toISOString();
const fmtTime = (iso: string | null) => (iso ? new Date(iso).toLocaleString('en-GB', { timeZone: 'Asia/Baghdad', hour: '2-digit', minute: '2-digit', day: '2-digit', month: '2-digit' }) : '—');
const covTag = (c: number | null) => (c == null ? TAG.mute : c >= 80 ? TAG.ok : c >= 40 ? TAG.warn : TAG.bad);

export default function RepSurveyCampaignPanel({ onBack }: { onBack: () => void }) {
  const { token } = useSuperAdmin();
  const H = useMemo(() => ({ Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }), [token]);

  const [campaigns, setCampaigns] = useState<Campaign[]>([]);
  const [selId, setSelId] = useState<number | null>(null);
  const [form, setForm] = useState<{ id?: number; name: string; startsAt: string; endsAt: string; isActive: boolean } | null>(null);
  const [dash, setDash] = useState<Dash | null>(null);
  const [loading, setLoading] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [tab, setTab] = useState<'provinces' | 'reps' | 'areas'>('provinces');
  const [province, setProvince] = useState('');
  const [onlyIdle, setOnlyIdle] = useState(false);
  const [lowFirst, setLowFirst] = useState(true);

  const api = useCallback(async (path: string, init?: RequestInit) => {
    const r = await fetch(`${BASE}${path}`, { headers: H, ...init });
    const j = await r.json().catch(() => ({}));
    if (!r.ok || !j.success) throw new Error(j.message || j.error || `HTTP ${r.status}`);
    return j.data;
  }, [H]);

  const loadCampaigns = useCallback(async () => {
    try {
      const list: Campaign[] = await api('/campaigns');
      setCampaigns(list);
      setSelId(id => id ?? list[0]?.id ?? null);
      if (!list.length) setForm({ name: 'سيرفي 15-12', startsAt: '2026-12-15T08:00', endsAt: '2026-12-15T20:00', isActive: true });
    } catch (e) { setErr((e as Error).message); }
  }, [api]);
  useEffect(() => { loadCampaigns(); }, [loadCampaigns]);

  const loadDash = useCallback(async () => {
    if (!selId) { setDash(null); return; }
    setLoading(true); setErr(null);
    try { setDash(await api(`/campaigns/${selId}/dashboard`)); }
    catch (e) { setErr((e as Error).message); }
    finally { setLoading(false); }
  }, [api, selId]);
  useEffect(() => { loadDash(); }, [loadDash]);
  // تحديث تلقائي كل دقيقة أثناء الحملة
  useEffect(() => {
    if (!dash || dash.ended) return;
    const t = window.setInterval(loadDash, 60000);
    return () => window.clearInterval(t);
  }, [dash?.ended, loadDash]); // eslint-disable-line react-hooks/exhaustive-deps

  const save = async () => {
    if (!form) return;
    try {
      const saved: Campaign = await api('/campaigns', {
        method: 'POST',
        body: JSON.stringify({ ...form, startsAt: fromLocalInput(form.startsAt), endsAt: fromLocalInput(form.endsAt) }),
      });
      setForm(null);
      setSelId(saved.id);
      await loadCampaigns();
      loadDash();
    } catch (e) { setErr((e as Error).message); }
  };
  const remove = async (c: Campaign) => {
    if (!confirm(`حذف «${c.name}»؟ السجلات نفسها لا تتأثر.`)) return;
    try { await api(`/campaigns/${c.id}`, { method: 'DELETE' }); setSelId(null); loadCampaigns(); }
    catch (e) { setErr((e as Error).message); }
  };

  const provinces = useMemo(() => (dash ? dash.provinces.map(p => p.province) : []), [dash]);
  const reps = useMemo(() => (dash?.reps ?? []).filter(r => (!province || r.province === province) && (!onlyIdle || r.idle || r.total === 0)), [dash, province, onlyIdle]);
  const areas = useMemo(() => {
    const list = (dash?.areas ?? []).filter(a => !province || a.province === province);
    return lowFirst ? [...list].sort((a, b) => (a.coverage ?? 101) - (b.coverage ?? 101) || b.known - a.known) : list;
  }, [dash, province, lowFirst]);

  const exportXlsx = () => {
    if (!dash) return;
    const wb = XLSX.utils.book_new();
    const add = (rows: object[], name: string) => {
      const ws = XLSX.utils.json_to_sheet(rows);
      ws['!views'] = [{ RTL: true }] as never;
      XLSX.utils.book_append_sheet(wb, ws, name);
    };
    add(dash.provinces.map(p => ({ 'المحافظة': p.province, 'المندوبون': p.reps, 'بدأوا': p.activeReps, 'المناطق': p.areas, 'أسماء معروفة': p.known, 'أُنجز منها': p.covered, 'التغطية %': p.coverage ?? '', 'مغلق': p.closed, 'أطباء جدد': p.newDoctors, 'صيدليات جديدة': p.newPharmacies })), 'المحافظات');
    add(dash.reps.map(r => ({ 'المندوب': r.name, 'المحافظة': r.province, 'الشركة': r.company ?? '', 'تأكيد': r.confirms, 'مغلق': r.closes, 'أطباء جدد': r.newDoctors, 'صيدليات جديدة': r.newPharmacies, 'بصورة': r.withPhoto, 'بهاتف': r.withPhone, 'المجموع': r.total, 'المناطق': r.areas.join('، '), 'آخر نشاط': fmtTime(r.lastAt) })), 'المندوبون');
    add(dash.areas.map(a => ({ 'المنطقة': a.name, 'المحافظة': a.province ?? '', 'أسماء معروفة': a.known, 'أطباء': a.knownDoctors, 'صيدليات': a.knownPharmacies, 'أُنجز': a.covered, 'التغطية %': a.coverage ?? '', 'مغلق': a.closed, 'أطباء جدد': a.newDoctors, 'صيدليات جديدة': a.newPharmacies, 'مندوبون عملوا فيها': a.reps })), 'المناطق');
    XLSX.writeFile(wb, `${dash.campaign.name.replace(/[\\/:*?"<>|]/g, '-')}_متابعة.xlsx`);
  };

  const t = dash?.totals;
  const status = !dash ? null : !dash.started ? <span style={TAG.info}>لم يبدأ — يبدأ {fmtTime(dash.campaign.startsAt)}</span>
    : dash.ended ? <span style={TAG.mute}>انتهى</span> : <span style={TAG.ok}>● جارٍ الآن · يتحدث كل دقيقة</span>;

  return (
    <div style={{ direction: 'rtl' }}>
      <Bar end={<>
        <button style={ghost()} onClick={loadDash} disabled={loading || !selId}>{loading ? '…' : '⟳ تحديث'}</button>
        <button style={solid('#15803d')} onClick={exportXlsx} disabled={!dash}>⬇ تصدير المتابعة</button>
      </>}>
        <button style={ghost()} onClick={onBack}>→ الجدول</button>
        <span style={{ fontWeight: 800, fontSize: 15, color: UI.ink }}>📊 يوم السيرفي</span>
        {campaigns.length > 0 && (
          <select style={inputSm} value={selId ?? ''} onChange={e => setSelId(Number(e.target.value) || null)}>
            {campaigns.map(c => <option key={c.id} value={c.id}>{c.name}{c.isActive ? '' : ' (موقوف)'}</option>)}
          </select>
        )}
        {status}
        {dash && <button style={ghost()} onClick={() => setForm({ id: dash.campaign.id, name: dash.campaign.name, startsAt: toLocalInput(dash.campaign.startsAt), endsAt: toLocalInput(dash.campaign.endsAt), isActive: dash.campaign.isActive })}>✎ الفترة</button>}
        <button style={ghost()} onClick={() => setForm({ name: '', startsAt: '', endsAt: '', isActive: true })}>+ سيرفي جديد</button>
      </Bar>

      {form && (
        <Bar end={<>
          {form.id && <button style={ghost('#b91c1c')} onClick={() => { const c = campaigns.find(x => x.id === form.id); if (c) remove(c); setForm(null); }}>حذف</button>}
          <button style={ghost()} onClick={() => setForm(null)}>إلغاء</button>
          <button style={solid()} onClick={save}>حفظ</button>
        </>}>
          <input style={{ ...inputSm, flex: '1 1 160px' }} placeholder="اسم السيرفي" value={form.name} onChange={e => setForm({ ...form, name: e.target.value })} />
          <label style={{ fontSize: 12, color: UI.muted }}>من (بتوقيت بغداد)</label>
          <input type="datetime-local" style={inputSm} value={form.startsAt} onChange={e => setForm({ ...form, startsAt: e.target.value })} />
          <label style={{ fontSize: 12, color: UI.muted }}>إلى</label>
          <input type="datetime-local" style={inputSm} value={form.endsAt} onChange={e => setForm({ ...form, endsAt: e.target.value })} />
          <label style={{ fontSize: 12, display: 'inline-flex', gap: 4, alignItems: 'center' }}>
            <input type="checkbox" checked={form.isActive} onChange={e => setForm({ ...form, isActive: e.target.checked })} /> مفعّل
          </label>
        </Bar>
      )}

      {err && <div style={{ ...TAG.bad, display: 'block', padding: 10, marginBottom: 10, whiteSpace: 'normal' }}>{err}</div>}

      {!selId && !form && <Empty text="لا يوجد سيرفي بعد — أنشئ واحداً بفترته" />}

      {dash && t && (
        <>
          <div style={statGrid}>
            <Stat label="مندوبون بدأوا" value={`${t.activeReps} / ${t.reps}`} sub={t.idleReps ? `${t.idleReps} بلا نشاط منذ ساعة` : undefined} tone={t.idleReps ? '#b45309' : undefined} />
            <Stat label="تغطية الأسماء المعروفة" value={t.coverage == null ? '—' : `${t.coverage}%`} sub={`${t.covered.toLocaleString('en-US')} من ${t.known.toLocaleString('en-US')}`} />
            <Stat label="تأكيد" value={t.confirms.toLocaleString('en-US')} tone="#15803d" />
            <Stat label="مغلق / غير موجود" value={t.closes.toLocaleString('en-US')} tone="#b91c1c" />
            <Stat label="أطباء جدد" value={t.newDoctors.toLocaleString('en-US')} tone="#1d4ed8" />
            <Stat label="صيدليات جديدة" value={t.newPharmacies.toLocaleString('en-US')} tone="#c2410c" sub={t.withPhoto ? `${t.withPhoto} بصورة` : undefined} />
          </div>

          <Bar>
            <Seg value={tab} onChange={v => setTab(v)} options={[
              ['provinces', `المحافظات (${dash.provinces.length})`],
              ['reps', `المندوبون (${dash.reps.length})`],
              ['areas', `المناطق (${dash.areas.length})`],
            ] as const} />
            {tab !== 'provinces' && (
              <select style={inputSm} value={province} onChange={e => setProvince(e.target.value)}>
                <option value="">كل المحافظات</option>
                {provinces.map(p => <option key={p} value={p}>{p}</option>)}
              </select>
            )}
            {tab === 'reps' && <label style={{ fontSize: 12, display: 'inline-flex', gap: 4, alignItems: 'center' }}><input type="checkbox" checked={onlyIdle} onChange={e => setOnlyIdle(e.target.checked)} /> لم يبدأ / بلا نشاط فقط</label>}
            {tab === 'areas' && <label style={{ fontSize: 12, display: 'inline-flex', gap: 4, alignItems: 'center' }}><input type="checkbox" checked={lowFirst} onChange={e => setLowFirst(e.target.checked)} /> الأقل تغطية أولاً</label>}
          </Bar>

          <div style={{ border: `1px solid ${UI.line}`, borderRadius: 10, overflow: 'auto', maxHeight: 'calc(100vh - 360px)' }}>
            <table style={{ borderCollapse: 'collapse', width: '100%' }}>
              {tab === 'provinces' && <>
                <thead><tr>{['المحافظة', 'مندوبون بدأوا', 'المناطق', 'أسماء معروفة', 'أُنجز', 'التغطية', 'مغلق', 'أطباء جدد', 'صيدليات جديدة'].map(h => <th key={h} style={{ ...th, position: 'sticky', top: 0 }}>{h}</th>)}</tr></thead>
                <tbody>{dash.provinces.map(p => (
                  <tr key={p.province} style={{ cursor: 'pointer' }} onClick={() => { setProvince(p.province); setTab('areas'); }} title="عرض مناطقها">
                    <td style={{ ...td, fontWeight: 700 }}>{p.province}</td>
                    <td style={td}><span style={p.activeReps === p.reps ? TAG.ok : p.activeReps ? TAG.warn : TAG.bad}>{p.activeReps} / {p.reps}</span></td>
                    <td style={td}>{p.areas}</td>
                    <td style={td}>{p.known}</td>
                    <td style={td}>{p.covered}</td>
                    <td style={td}><span style={covTag(p.coverage)}>{p.coverage == null ? '—' : `${p.coverage}%`}</span></td>
                    <td style={td}>{p.closed || ''}</td>
                    <td style={td}>{p.newDoctors || ''}</td>
                    <td style={td}>{p.newPharmacies || ''}</td>
                  </tr>
                ))}</tbody>
              </>}
              {tab === 'reps' && <>
                <thead><tr>{['المندوب', 'المحافظة', 'الشركة', 'تأكيد', 'مغلق', 'أطباء جدد', 'صيدليات جديدة', 'بصورة', 'المجموع', 'المناطق', 'آخر نشاط'].map(h => <th key={h} style={{ ...th, position: 'sticky', top: 0 }}>{h}</th>)}</tr></thead>
                <tbody>{reps.map(r => (
                  <tr key={r.userId}>
                    <td style={{ ...td, fontWeight: 600 }}>
                      {r.name}{r.role === 'team_leader' && <span style={{ ...TAG.violet, marginInlineStart: 4 }}>TL</span>}
                      {r.total === 0 && dash.started ? <span style={{ ...TAG.bad, marginInlineStart: 4 }}>لم يبدأ</span>
                        : r.idle ? <span style={{ ...TAG.warn, marginInlineStart: 4 }}>بلا نشاط منذ ساعة</span> : null}
                    </td>
                    <td style={td}>{r.province}</td>
                    <td style={{ ...td, color: UI.muted }}>{r.company ?? ''}</td>
                    <td style={td}>{r.confirms || ''}</td>
                    <td style={td}>{r.closes || ''}</td>
                    <td style={td}>{r.newDoctors || ''}</td>
                    <td style={td}>{r.newPharmacies || ''}</td>
                    <td style={td}>{r.withPhoto || ''}</td>
                    <td style={{ ...td, fontWeight: 700 }}>{r.total}</td>
                    <td style={{ ...td, color: UI.muted, maxWidth: 240, whiteSpace: 'normal' }}>{r.areas.join('، ')}</td>
                    <td style={{ ...td, whiteSpace: 'nowrap' }}>{fmtTime(r.lastAt)}</td>
                  </tr>
                ))}</tbody>
              </>}
              {tab === 'areas' && <>
                <thead><tr>{['المنطقة', 'المحافظة', 'أسماء معروفة', 'أُنجز', 'التغطية', 'مغلق', 'أطباء جدد', 'صيدليات جديدة', 'مندوبون'].map(h => <th key={h} style={{ ...th, position: 'sticky', top: 0 }}>{h}</th>)}</tr></thead>
                <tbody>{areas.map(a => (
                  <tr key={a.key}>
                    <td style={{ ...td, fontWeight: 600 }}>{a.name}</td>
                    <td style={td}>{a.province ?? '—'}</td>
                    <td style={td} title={`${a.knownDoctors} طبيب · ${a.knownPharmacies} صيدلية`}>{a.known}</td>
                    <td style={td}>{a.covered}</td>
                    <td style={td}><span style={covTag(a.coverage)}>{a.coverage == null ? 'جديدة' : `${a.coverage}%`}</span></td>
                    <td style={td}>{a.closed || ''}</td>
                    <td style={td}>{a.newDoctors || ''}</td>
                    <td style={td}>{a.newPharmacies || ''}</td>
                    <td style={td}>{a.reps ? a.reps : <span style={TAG.bad}>لا أحد</span>}</td>
                  </tr>
                ))}</tbody>
              </>}
            </table>
            {tab === 'reps' && !reps.length && <Empty text="لا يوجد" />}
            {tab === 'areas' && !areas.length && <Empty text="لا يوجد" />}
          </div>

          {dash.hourly.length > 0 && (
            <div style={{ marginTop: 10, fontSize: 12, color: UI.muted, display: 'flex', gap: 10, flexWrap: 'wrap' }}>
              <strong style={{ color: UI.ink }}>النشاط بالساعة:</strong>
              {dash.hourly.map(h => <span key={`${h.date}${h.hour}`}>{h.hour}:00 → <strong style={{ color: UI.ink }}>{h.count}</strong></span>)}
            </div>
          )}
        </>
      )}
    </div>
  );
}
