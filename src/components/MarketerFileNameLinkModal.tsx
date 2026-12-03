import { useEffect, useMemo, useState, type CSSProperties } from 'react';

/**
 * ربط المسوّق باسمه في ملف المسوقين (طلب 2026-12-03).
 *
 * «مندوبين المحافظات» ← «المسوقين» ← الضغط على اسم مسوّق: تعرض النافذة أسماء المندوبين
 * الموجودة في ملفات اللكوديشن المفعّلة (ملف المسوقين يُرفع إليها) مع عدد صفوفها وقيمتها
 * ولمن تُنسب الآن. يختار المستخدم اسم المسوّق في الملف ويؤكّد ← رابط اسم (SciRepNameLink)
 * يُحسب به مبيعه ولكوديشنه. الحفظ لموظف المكتب وحده (canResolveRepNames).
 * الخادم: GET/POST /api/scientific-reps/:id/file-names.
 */

interface Holder { id: number; name: string; how: 'exact' | 'link' | 'core' }
interface FileName {
  name: string; key: string; rows: number; value: number; province: string | null;
  sameProvince: boolean; score: number; linkedHere: boolean; how: Holder['how'] | null; linkedTo: Holder[];
}
interface Payload { rep: { id: number; name: string; provinces: string[] }; conditionFiles: number; inPeriod: boolean; names: FileName[]; canEdit: boolean }

interface Props {
  token: string;
  repId: number;
  repName: string;
  province: string;
  /** fileIds + month/startDate/endDate كما في بقية طلبات الخريطة */
  params: URLSearchParams;
  fmtVal: (v: number) => string;
  currencyLabel: string;
  onClose: () => void;
  /** بعد حفظ ربط: تحديث أرقام الجدول */
  onSaved: () => void;
  onOpenReport?: () => void;
}

const HOW_LABEL: Record<Holder['how'], string> = { exact: 'تطابق تام', link: 'ربط محفوظ', core: 'تطابق بالاسم' };

export default function MarketerFileNameLinkModal({ token, repId, repName, province, params, fmtVal, currencyLabel, onClose, onSaved, onOpenReport }: Props) {
  const [data, setData] = useState<Payload | null>(null);
  const [err, setErr] = useState('');
  const [q, setQ] = useState('');
  const [onlyProvince, setOnlyProvince] = useState(true);
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [unlink, setUnlink] = useState<Set<string>>(new Set());
  const [saving, setSaving] = useState(false);
  const [msg, setMsg] = useState('');
  const [rev, setRev] = useState(0);

  useEffect(() => {
    let dead = false;
    setErr('');
    const p = new URLSearchParams(params);
    p.delete('teamManagerId');
    fetch(`/api/scientific-reps/${repId}/file-names?${p}`, { headers: { Authorization: `Bearer ${token}` } })
      .then(async r => { const j = await r.json().catch(() => ({})); if (!r.ok) throw new Error(j.error || j.message || 'تعذّر تحميل أسماء الملف'); return j.data as Payload; })
      .then(d => { if (dead) return; setData(d); setPicked(new Set()); setUnlink(new Set()); })
      .catch(e => { if (!dead) setErr(e.message); });
    return () => { dead = true; };
  }, [repId, token, params, rev]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const hasProvinceNames = !!data?.names.some(n => n.sameProvince);
  const shown = useMemo(() => {
    if (!data) return [];
    const nq = q.trim();
    return data.names.filter(n =>
      n.linkedHere || picked.has(n.name) ||
      ((!onlyProvince || !hasProvinceNames || n.sameProvince || n.score >= 0.5) && (!nq || n.name.includes(nq))));
  }, [data, q, onlyProvince, hasProvinceNames, picked]);

  const linkedHere = data?.names.filter(n => n.linkedHere) ?? [];
  const canEdit = !!data?.canEdit;
  const dirty = picked.size > 0 || unlink.size > 0;

  const toggle = (n: FileName) => {
    if (!canEdit) return;
    if (n.linkedHere) {
      if (n.how === 'exact' || n.how === 'core') return; // يُنسب بالاسم نفسه — لا فكّ
      setUnlink(s => { const x = new Set(s); x.has(n.key) ? x.delete(n.key) : x.add(n.key); return x; });
      return;
    }
    setPicked(s => { const x = new Set(s); x.has(n.name) ? x.delete(n.name) : x.add(n.name); return x; });
  };

  const save = async () => {
    if (!dirty) return;
    setSaving(true); setErr(''); setMsg('');
    try {
      const r = await fetch(`/api/scientific-reps/${repId}/file-names`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ names: [...picked], remove: [...unlink] }),
      });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(j.error || j.message || 'تعذّر حفظ الربط');
      const parts = [];
      if (j.data?.saved) parts.push(`رُبط ${j.data.saved} اسم`);
      if (j.data?.removed) parts.push(`فُكّ ${j.data.removed} ربط`);
      setMsg(`✅ ${parts.join(' و') || 'لا تغيير'} — تُحدَّث أرقام الجدول الآن.`);
      setRev(v => v + 1);
      onSaved();
    } catch (e: any) { setErr(e.message); }
    finally { setSaving(false); }
  };

  const chip = (bg: string, color: string): CSSProperties => ({ fontSize: 11, fontWeight: 700, padding: '1px 7px', borderRadius: 999, background: bg, color, whiteSpace: 'nowrap' });

  return (
    <div onClick={onClose} style={{ position: 'fixed', inset: 0, background: 'rgba(15,23,42,.45)', zIndex: 1000, display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 12 }}>
      <div dir="rtl" onClick={e => e.stopPropagation()}
        style={{ background: '#fff', borderRadius: 14, width: 'min(720px, 100%)', maxHeight: '88vh', display: 'flex', flexDirection: 'column', boxShadow: '0 20px 60px rgba(15,23,42,.3)' }}>
        <div style={{ padding: '14px 16px 10px', borderBottom: '1px solid #e2e8f0' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <span style={{ fontSize: 16, fontWeight: 900, color: '#0f172a', flex: 1 }}>🔗 ربط {repName} باسمه في ملف المسوقين</span>
            <button type="button" onClick={onClose} style={{ background: 'none', border: 'none', fontSize: 20, cursor: 'pointer', color: '#64748b', lineHeight: 1 }}>×</button>
          </div>
          <div style={{ fontSize: 12.5, color: '#475569', marginTop: 4, lineHeight: 1.6 }}>
            {province}{data?.rep.provinces.length ? ` · محافظاته: ${data.rep.provinces.join('، ')}` : ''}.
            اختر اسم هذا المسوّق كما كُتب في الملف ثم اضغط «تأكيد الربط» — تُحسب له صفوفه في المبيع واللكوديشن.
          </div>
          {linkedHere.length > 0 && (
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginTop: 8, alignItems: 'center' }}>
              <span style={{ fontSize: 12, fontWeight: 700, color: '#065f46' }}>مربوط الآن:</span>
              {linkedHere.map(n => <span key={n.key} style={chip(unlink.has(n.key) ? '#fee2e2' : '#d1fae5', unlink.has(n.key) ? '#991b1b' : '#065f46')}>{n.name}{unlink.has(n.key) ? ' (سيُفكّ)' : ''}</span>)}
            </div>
          )}
          {data && !canEdit && (
            <div style={{ marginTop: 8, fontSize: 12, color: '#92400e', background: '#fffbeb', border: '1px solid #fde68a', borderRadius: 8, padding: '5px 9px' }}>
              🔒 ربط الأسماء يحفظه موظف المكتب فقط — هذه النافذة للعرض.
            </div>
          )}
          <div style={{ display: 'flex', gap: 8, marginTop: 10, alignItems: 'center', flexWrap: 'wrap' }}>
            <input value={q} onChange={e => setQ(e.target.value)} placeholder="بحث باسم في الملف…"
              style={{ flex: 1, minWidth: 160, border: '1px solid #cbd5e1', borderRadius: 8, padding: '6px 10px', fontSize: 13 }} />
            {hasProvinceNames && (
              <label style={{ display: 'inline-flex', alignItems: 'center', gap: 5, fontSize: 12.5, color: '#334155', cursor: 'pointer' }}>
                <input type="checkbox" checked={onlyProvince} onChange={e => setOnlyProvince(e.target.checked)} />
                أسماء محافظاته والمشابهة فقط
              </label>
            )}
          </div>
        </div>

        <div style={{ overflowY: 'auto', padding: '6px 10px', flex: 1 }}>
          {err && <div style={{ color: '#b91c1c', fontSize: 13, padding: 8 }}>{err}</div>}
          {!data && !err && <div style={{ color: '#64748b', fontSize: 13, padding: 12 }}>جاري تحميل أسماء الملف…</div>}
          {data && data.conditionFiles === 0 && (
            <div style={{ color: '#92400e', fontSize: 13, padding: 12, lineHeight: 1.7 }}>
              لا يوجد ملف لكوديشن مفعّل ضمن الملفات المختارة. فعّل ملف اللكوديشن (حيث يُرفع ملف المسوقين) أو ارفع الملف بزر «لكوديشن» ثم أعد فتح النافذة.
            </div>
          )}
          {data && data.conditionFiles > 0 && data.names.length === 0 && (
            <div style={{ color: '#64748b', fontSize: 13, padding: 12 }}>لا توجد أسماء مندوبين في ملف اللكوديشن.</div>
          )}
          {data && !data.inPeriod && data.names.length > 0 && (
            <div style={{ fontSize: 12, color: '#92400e', padding: '4px 6px' }}>لا صفوف في الفترة المختارة — تُعرض أسماء الملف لكل الفترات.</div>
          )}
          {shown.map(n => {
            const on = n.linkedHere ? !unlink.has(n.key) : picked.has(n.name);
            const locked = n.linkedHere && (n.how === 'exact' || n.how === 'core');
            return (
              <div key={n.key} onClick={() => toggle(n)}
                style={{
                  display: 'flex', alignItems: 'center', gap: 8, padding: '7px 8px', borderRadius: 8, marginBottom: 3,
                  cursor: canEdit && !locked ? 'pointer' : 'default',
                  background: on ? '#ecfdf5' : '#fff', border: `1px solid ${on ? '#6ee7b7' : '#eef2f7'}`,
                }}>
                <input type="checkbox" readOnly checked={on} disabled={!canEdit || locked} style={{ pointerEvents: 'none' }} />
                <div style={{ flex: 1, minWidth: 0 }}>
                  <div style={{ fontSize: 13.5, fontWeight: 700, color: '#0f172a', wordBreak: 'break-word' }}>{n.name}</div>
                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: 5, marginTop: 3 }}>
                    {n.province && <span style={chip(n.sameProvince ? '#dbeafe' : '#f1f5f9', n.sameProvince ? '#1e40af' : '#64748b')}>{n.province}</span>}
                    {n.score >= 0.5 && !n.linkedHere && <span style={chip('#fef3c7', '#92400e')}>اسم مشابه</span>}
                    {n.linkedHere && n.how && <span style={chip('#d1fae5', '#065f46')}>{HOW_LABEL[n.how]}</span>}
                    {n.linkedTo.map(h => <span key={h.id} style={chip('#fee2e2', '#991b1b')} title={HOW_LABEL[h.how]}>يُنسب الآن لـ {h.name}</span>)}
                    {!n.linkedHere && !n.linkedTo.length && <span style={chip('#f1f5f9', '#64748b')}>غير مربوط</span>}
                  </div>
                </div>
                <div style={{ textAlign: 'left', direction: 'ltr', fontVariantNumeric: 'tabular-nums', flexShrink: 0 }}>
                  <div style={{ fontSize: 13, fontWeight: 800, color: '#1f4fb4' }}>{fmtVal(n.value)} <span style={{ fontSize: 11, color: '#64748b' }}>{currencyLabel}</span></div>
                  <div style={{ fontSize: 11, color: '#64748b' }}>{n.rows} صف</div>
                </div>
              </div>
            );
          })}
        </div>

        <div style={{ padding: '10px 16px', borderTop: '1px solid #e2e8f0', display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
          {msg && <span style={{ fontSize: 12.5, color: '#065f46', flex: '1 1 100%' }}>{msg}</span>}
          {picked.size > 0 && [...picked].some(nm => data?.names.find(n => n.name === nm)?.linkedTo.length) && (
            <span style={{ fontSize: 12, color: '#991b1b', flex: '1 1 100%' }}>⚠️ اسم مختار يُنسب الآن لمسوّق آخر — التأكيد ينقله لـ {repName} وحده.</span>
          )}
          {canEdit && (
            <button type="button" disabled={!dirty || saving} onClick={save}
              style={{ background: dirty ? '#0f766e' : '#94a3b8', color: '#fff', border: 'none', borderRadius: 999, padding: '7px 18px', fontWeight: 800, fontSize: 13, cursor: dirty && !saving ? 'pointer' : 'default' }}>
              {saving ? 'جاري الحفظ…' : `تأكيد الربط${picked.size + unlink.size ? ` (${picked.size + unlink.size})` : ''}`}
            </button>
          )}
          {onOpenReport && (
            <button type="button" onClick={onOpenReport}
              style={{ background: '#fff', color: '#1f4fb4', border: '1px solid #bfdbfe', borderRadius: 999, padding: '6px 14px', fontWeight: 700, fontSize: 12.5, cursor: 'pointer' }}>
              فتح تقرير {repName}
            </button>
          )}
          <span style={{ flex: 1 }} />
          <button type="button" onClick={onClose}
            style={{ background: '#fff', color: '#475569', border: '1px solid #cbd5e1', borderRadius: 999, padding: '6px 14px', fontWeight: 700, fontSize: 12.5, cursor: 'pointer' }}>إغلاق</button>
        </div>
      </div>
    </div>
  );
}
