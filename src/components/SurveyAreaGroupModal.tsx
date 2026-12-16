import { useMemo, useState } from 'react';
import { areaKey, compareAreaNames } from '../lib/areaTree';

export interface SurveyAreaRow { key: string; area: string; doctors: number; pharmacies: number; parent: string | null }
interface Props {
  rows: SurveyAreaRow[];
  initialParent: string;
  seeds: { parents: string[]; children: string[] }[];
  onClose: () => void;
  onSave: (body: { parent: string; add: string[]; remove: string[] }) => Promise<void>;
}

/** تنظيم «الدورة» وما داخلها: تأشير المناطق الفرعية/الشوارع التابعة لمنطقة رئيسية. */
export default function SurveyAreaGroupModal({ rows, initialParent, seeds, onClose, onSave }: Props) {
  const [parent, setParent] = useState(initialParent);
  const [search, setSearch] = useState('');
  const [changes, setChanges] = useState<Map<string, boolean>>(new Map()); // key -> تابعة؟
  const [extra, setExtra] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const pKey = areaKey(parent);
  const parentRow = rows.find(r => r.key === pKey);
  const mains = useMemo(() => rows.filter(r => !r.parent).map(r => r.area).sort(compareAreaNames), [rows]);
  const hasKids = useMemo(() => new Set(rows.filter(r => r.parent).map(r => areaKey(r.parent!))), [rows]);

  const list = useMemo(() => {
    const known = new Set(seeds.filter(s => s.parents.some(p => areaKey(p) === pKey)).flatMap(s => s.children.map(areaKey)));
    const rank = (r: SurveyAreaRow) => (r.parent && areaKey(r.parent) === pKey ? 0
      : pKey && (known.has(r.key) || r.key.startsWith(`${pKey} `) || r.key.endsWith(` ${pKey}`)) ? 1 : 2);
    return rows
      .filter(r => r.key !== pKey && !hasKids.has(r.key) && (!r.parent || areaKey(r.parent) === pKey))
      .map(r => ({ ...r, rank: rank(r) }))
      .sort((a, b) => a.rank - b.rank || compareAreaNames(a.area, b.area));
  }, [rows, pKey, seeds, hasKids]);

  const q = areaKey(search);
  const visible = q ? list.filter(r => r.key.includes(q)) : list;
  const isOn = (r: { key: string; rank: number }) => changes.get(r.key) ?? r.rank === 0;
  const add = [...list.filter(r => r.rank !== 0 && isOn(r)).map(r => r.area), ...extra];
  const remove = list.filter(r => r.rank === 0 && !isOn(r)).map(r => r.area);
  const canAddNew = !!q && !rows.some(r => r.key === q) && !extra.some(x => areaKey(x) === q) && q !== pKey;

  const save = async () => {
    setBusy(true); setError('');
    try { await onSave({ parent: parent.trim(), add, remove }); }
    catch (e: any) { setError(e.message || 'تعذّر الحفظ'); setBusy(false); }
  };

  return (
    <div className="modal-overlay rfs-modal-overlay" onClick={() => !busy && onClose()}>
      <div className="modal rfs-modal" onClick={e => e.stopPropagation()}>
        <div className="modal-header">
          <h2>منطقة رئيسية وما داخلها</h2>
          <button className="modal-close" onClick={onClose} disabled={busy}>✕</button>
        </div>
        <div className="modal-body">
          <label className="rfs-muted" htmlFor="sag-parent">المنطقة الرئيسية (مثل: الدورة)</label>
          <input id="sag-parent" className="form-input" list="sag-mains" value={parent} disabled={busy}
            onChange={e => { setParent(e.target.value); setChanges(new Map()); }} placeholder="اختر أو اكتب اسم المنطقة الرئيسية" />
          <datalist id="sag-mains">{mains.map(n => <option key={n} value={n} />)}</datalist>

          {parentRow?.parent ? (
            <p style={{ color: 'var(--c-danger, #b91c1c)', marginTop: 10 }}>«{parentRow.area}» نفسها تابعة لـ«{parentRow.parent}»، فلا توضع مناطق تحتها.</p>
          ) : pKey && (
            <>
              <p className="rfs-muted" style={{ margin: '10px 0 6px' }}>
                أشّر المناطق والشوارع الواقعة داخل «{parent.trim()}». كل اسم يبقى كما هو، ومن عُيّنت له «{parent.trim()}» يرى كل ما داخلها.
              </p>
              <input className="form-input" value={search} disabled={busy} onChange={e => setSearch(e.target.value)} placeholder="ابحث، أو اكتب اسماً جديداً لإضافته" />
              {canAddNew && (
                <button type="button" className="rfs-add-more" onClick={() => { setExtra(x => [...x, search.trim()]); setSearch(''); }}>+ إضافة «{search.trim()}» داخل «{parent.trim()}»</button>
              )}
              {extra.length > 0 && (
                <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginTop: 8 }}>
                  {extra.map(x => <button key={x} type="button" className="btn btn--secondary btn--sm" title="إزالة" onClick={() => setExtra(l => l.filter(y => y !== x))}>{x} ✕</button>)}
                </div>
              )}
              <div className="rfs-area-pick">
                {visible.map(r => (
                  <label key={r.key} className={isOn(r) ? 'is-on' : ''}>
                    <input type="checkbox" checked={isOn(r)} disabled={busy}
                      onChange={e => { const on = e.target.checked; setChanges(m => new Map(m).set(r.key, on)); }} />
                    <span>{r.area}{r.rank === 1 && <small> · مقترحة</small>}</span>
                    <small>{r.doctors + r.pharmacies}</small>
                  </label>
                ))}
                {visible.length === 0 && <div className="rfs-muted">لا توجد منطقة بهذا الاسم.</div>}
              </div>
            </>
          )}
          {error && <p style={{ color: 'var(--c-danger, #b91c1c)' }}>{error}</p>}
        </div>
        <div className="modal-footer">
          <button type="button" className="btn btn--secondary" onClick={onClose} disabled={busy}>إلغاء</button>
          <button type="button" className="btn btn--primary" onClick={save} disabled={busy || !pKey || !!parentRow?.parent || (!add.length && !remove.length)}>
            {busy ? 'جارٍ الحفظ…' : `حفظ${add.length ? ` · إضافة ${add.length}` : ''}${remove.length ? ` · فك ${remove.length}` : ''}`}
          </button>
        </div>
      </div>
    </div>
  );
}
