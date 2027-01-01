import { useEffect, useMemo, useState } from 'react';
import { TriCheck, ChipGrid, Chip, Empty, Note } from '../pages/super-admin/AssignUI';

// ════════════════════════════════════════════════════════════════════════════
// شركات وايتمات مستخدم من صفحة «المستخدمين»: كل شركات المكتب في قائمة واحدة، وتحت كل
// شركة ايتماتها. تأشير الشركة يضيفها بكل ايتماتها، وإلغاؤها يزيلها مع ايتماتها.
// GET/PUT /api/company-members/:id/scope
// ════════════════════════════════════════════════════════════════════════════

export interface ScopeCompany { id: number; name: string; isPrimary?: boolean }
/** نتيجة التعميم التلقائي بعد الحفظ */
export interface AutoResult { updated: number; failed: string[]; error?: string }
interface Item { id: number; name: string; companyId: number }
/** ايتم مستخرج من ملف ولم يقرر السوبر أدمن شركته أو دمجه بعد */
interface PendingItem { id: number; name: string; fileCompany?: string | null }
const PENDING = -1; // مفتاح قسم «بانتظار السوبر أدمن» في قائمة المفتوح
interface Data {
  self: boolean; companies: { id: number; name: string }[]; items: Item[]; pending?: PendingItem[];
  companyIds: number[]; itemIds: number[]; mode: 'list' | 'manager' | 'all';
  usesPrimary: boolean; canSetPrimary: boolean; primaryCompanyId: number | null; otherCompanies: string[];
  /** عند تعديل مدير شركة: ايتمات معيّنة لمدراء آخرين ← أسماؤهم */
  itemManagers?: Record<number, string[]>;
}

const norm = (s: string) => s.trim().toLowerCase().replace(/[أإآ]/g, 'ا').replace(/ة/g, 'ه').replace(/ى/g, 'ي').replace(/\s+/g, ' ');
const same = (a: Set<number>, b: number[]) => a.size === b.length && b.every(x => a.has(x));

export default function MemberScopeModal({ token, userId, name, autoBroadcast, onClose, onSaved }: {
  token: string | null; userId: number; name: string; onClose: () => void;
  /** مدير مفعّل عنده «التعميم التلقائي»: الحفظ ينتقل لتيمه أيضاً */
  autoBroadcast?: boolean;
  onSaved: (v: { companies: ScopeCompany[]; itemCount: number }, auto?: AutoResult) => void;
}) {
  const [data, setData] = useState<Data | null>(null);
  const [companyIds, setCompanyIds] = useState<Set<number>>(new Set());
  const [itemIds, setItemIds] = useState<Set<number>>(new Set());
  const [primary, setPrimary] = useState<number | null>(null);
  const [open, setOpen] = useState<Set<number>>(new Set());
  const [onlyPicked, setOnlyPicked] = useState(false);
  const [q, setQ] = useState('');
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    let stale = false;
    (async () => {
      try {
        const r = await fetch(`/api/company-members/${userId}/scope`, { headers: { Authorization: `Bearer ${token}` } });
        const j = await r.json().catch(() => ({}));
        if (stale) return;
        if (!r.ok) { setError(j.error || 'تعذّر تحميل الشركات والايتمات'); return; }
        setData(j); setCompanyIds(new Set(j.companyIds)); setItemIds(new Set(j.itemIds)); setPrimary(j.primaryCompanyId);
      } catch { if (!stale) setError('تعذّر الاتصال بالخادم'); }
    })();
    return () => { stale = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [userId]);

  // شركاته الحالية أولاً (بترتيب ثابت لا يقفز مع التأشير)
  const groups = useMemo(() => {
    if (!data) return [];
    const byCompany = new Map<number, Item[]>();
    for (const i of data.items) { if (!byCompany.has(i.companyId)) byCompany.set(i.companyId, []); byCompany.get(i.companyId)!.push(i); }
    const had = new Set(data.companyIds);
    return data.companies.map(c => ({ ...c, items: byCompany.get(c.id) ?? [] }))
      .sort((a, b) => (a.id === data.primaryCompanyId ? 0 : had.has(a.id) ? 1 : 2) - (b.id === data.primaryCompanyId ? 0 : had.has(b.id) ? 1 : 2));
  }, [data]);

  const dirty = !!data && (!same(companyIds, data.companyIds) || !same(itemIds, data.itemIds) || primary !== data.primaryCompanyId);
  const close = () => { if (!dirty || confirm('لم تُحفظ التغييرات. إغلاق النافذة؟')) onClose(); };

  const patchSet = (s: Set<number>, ids: number[], on: boolean) => { const n = new Set(s); ids.forEach(id => (on ? n.add(id) : n.delete(id))); return n; };
  const locked = (id: number) => !!data?.usesPrimary && !data.canSetPrimary && id === data.primaryCompanyId;
  const toggleCompany = (g: { id: number; items: Item[] }, on: boolean) => {
    // الشركة الرئيسية لا تُزال من مدير الشركة: مربعها يعيد كل ايتماتها فقط
    if (!on && locked(g.id)) return;
    const next = patchSet(companyIds, [g.id], on);
    setCompanyIds(next);
    setItemIds(s => patchSet(s, g.items.map(i => i.id), on));
    if (data?.canSetPrimary) setPrimary(p => (p != null && next.has(p) ? p : [...next][0] ?? null));
  };
  const toggleItem = (i: Item, on: boolean) => {
    setItemIds(s => patchSet(s, [i.id], on));
    if (on && !companyIds.has(i.companyId)) {
      setCompanyIds(s => patchSet(s, [i.companyId], true));
      if (data?.canSetPrimary && primary == null) setPrimary(i.companyId);
    }
  };

  // ايتمات أُضيفت الآن وهي معيّنة لمدير آخر — تنبيه لا منع (المشترك مسموح)
  const taken = useMemo(() => {
    const had = new Set(data?.itemIds ?? []);
    return [...(data?.items ?? []), ...(data?.pending ?? [])].filter(i => itemIds.has(i.id) && !had.has(i.id) && data?.itemManagers?.[i.id])
      .map(i => ({ ...i, managers: data!.itemManagers![i.id].join('، ') }));
  }, [data, itemIds]);

  const save = async () => {
    setSaving(true); setError('');
    try {
      const r = await fetch(`/api/company-members/${userId}/scope`, {
        method: 'PUT', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ companyIds: [...companyIds], itemIds: [...itemIds], primaryCompanyId: primary }),
      });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) { setError(j.error || 'تعذّر الحفظ'); return; }
      window.dispatchEvent(new CustomEvent('report-data-changed'));
      onSaved({ companies: j.companies, itemCount: j.itemCount }, j.auto);
    } catch { setError('تعذّر الاتصال بالخادم'); }
    finally { setSaving(false); }
  };

  const t = norm(q);
  const shown = groups
    .filter(g => !onlyPicked || companyIds.has(g.id) || g.items.some(i => itemIds.has(i.id)))
    .map(g => ({ g, items: !t || norm(g.name).includes(t) ? g.items : g.items.filter(i => norm(i.name).includes(t)), byName: !!t && norm(g.name).includes(t) }))
    .filter(x => !t || x.byName || x.items.length > 0);
  const pending = data?.pending ?? [];
  const pendingSel = pending.filter(i => itemIds.has(i.id)).length;
  const pendingShown = onlyPicked && !pendingSel ? [] : t ? pending.filter(i => norm(i.name).includes(t) || norm(i.fileCompany ?? '').includes(t)) : pending;
  const pendingOpen = open.has(PENDING) || !!t;

  return (
    <div className="modal-overlay rfs-modal-overlay" onClick={close}>
      <div className="modal rfs-modal mscope" dir="rtl" role="dialog" aria-modal="true" aria-label={`شركات وايتمات ${name}`} onClick={e => e.stopPropagation()}>
        <div className="modal-header">
          <h2>{data?.self ? 'شركاتي وايتماتي' : `شركات وايتمات ${name}`}</h2>
          <button className="modal-close" onClick={close} aria-label="إغلاق">✕</button>
        </div>
        {data && (
          <div className="mscope-bar">
            <input value={q} onChange={e => setQ(e.target.value)} placeholder="بحث عن شركة أو ايتم..." aria-label="بحث عن شركة أو ايتم" />
            <div role="group" aria-label="عرض الشركات">
              <button type="button" aria-pressed={!onlyPicked} onClick={() => setOnlyPicked(false)}>كل شركات المكتب</button>
              <button type="button" aria-pressed={onlyPicked} onClick={() => setOnlyPicked(true)}>المختارة ({companyIds.size})</button>
            </div>
          </div>
        )}
        <div className="modal-body mscope-body">
          {!data ? (error ? null : <Empty>جاري التحميل...</Empty>) : (
            <>
              {data.mode === 'manager' && <Note style={{ marginBottom: 0 }}>لا تحديد خاص له الآن: يعمل على ايتمات مديره المؤشَّرة أدناه. أي تعديل على الايتمات يجعل له قائمة خاصة.</Note>}
              {data.mode === 'all' && <Note style={{ marginBottom: 0 }}>يعمل الآن على كل ايتمات شركاته. إلغاء أي ايتم يجعل له قائمة خاصة.</Note>}
              {data.otherCompanies.length > 0 && <Note style={{ marginBottom: 0 }}>شركات من خارج المكتب لا تتأثر بحفظك: {data.otherCompanies.join('، ')}</Note>}
              {shown.length === 0 && pendingShown.length === 0 && <Empty>{t ? 'لا توجد نتائج مطابقة' : 'لا توجد شركات مختارة'}</Empty>}
              {shown.map(({ g, items, byName }) => {
                const sel = g.items.filter(i => itemIds.has(i.id)).length;
                const inCo = companyIds.has(g.id);
                const isOpen = open.has(g.id) || (!!t && !byName);
                const isPrimary = data.usesPrimary && primary === g.id;
                return (
                  <section key={g.id} className={`mscope-co${inCo || sel ? ' is-on' : ''}`}>
                    <div className="mscope-co-head">
                      {g.items.length
                        ? <TriCheck sel={inCo ? Math.max(sel, 0.5) : sel ? 0.5 : 0} total={g.items.length} onChange={on => toggleCompany(g, on)}
                            title={locked(g.id) ? 'الشركة الرئيسية: يغيّرها موظف المكتب' : 'إضافة / إزالة الشركة بكل ايتماتها'} />
                        : <input type="checkbox" checked={inCo} disabled={locked(g.id)} onChange={e => toggleCompany(g, e.target.checked)} aria-label={g.name} />}
                      <button type="button" className="mscope-co-name" aria-expanded={isOpen}
                        onClick={() => setOpen(s => patchSet(s, [g.id], !s.has(g.id)))}>
                        <span>{g.name}</span>
                        {isPrimary && <em>الرئيسية</em>}
                        <small className={inCo && g.items.length > 0 && sel === 0 ? 'is-warn' : undefined}>
                          {!g.items.length ? 'بلا ايتمات' : inCo && sel === 0 ? 'لم يُختر ايتم' : `${sel}/${g.items.length}`} {g.items.length > 0 && (isOpen ? '▴' : '▾')}
                        </small>
                      </button>
                      {data.canSetPrimary && inCo && !isPrimary && (
                        <button type="button" className="mscope-star" onClick={() => setPrimary(g.id)} title="تعيينها الشركة الرئيسية — تحدد مدير المندوب وتيمه">☆</button>
                      )}
                      {inCo && !locked(g.id) && (
                        <button type="button" className="mscope-remove" onClick={() => toggleCompany(g, false)}>إزالة</button>
                      )}
                    </div>
                    {isOpen && items.length > 0 && (
                      <ChipGrid min={150}>
                        {items.map(i => <Chip key={i.id} wrap checked={itemIds.has(i.id)} label={i.name}
                          sub={data.itemManagers?.[i.id] ? `معيّن لـ ${data.itemManagers[i.id].join('، ')}` : undefined}
                          title={data.itemManagers?.[i.id] ? `معيّن للمدير: ${data.itemManagers[i.id].join('، ')}` : undefined}
                          onChange={on => toggleItem(i, on)} />)}
                      </ChipGrid>
                    )}
                  </section>
                );
              })}
              {pendingShown.length > 0 && (
                <section className="mscope-co is-pending">
                  <div className="mscope-co-head">
                    <button type="button" className="mscope-co-name" aria-expanded={pendingOpen}
                      onClick={() => setOpen(s => patchSet(s, [PENDING], !s.has(PENDING)))}>
                      <span>ايتمات جديدة بلا شركة</span>
                      <em>بانتظار السوبر أدمن</em>
                      <small>{pendingSel}/{pending.length} {pendingOpen ? '▴' : '▾'}</small>
                    </button>
                  </div>
                  {pendingOpen && (
                    <>
                      <p className="mscope-pending-hint">اختر ما هو لك. يبقى معك بعد أن يعيّن السوبر أدمن شركته أو يدمجه مع ايتم آخر.</p>
                      <ChipGrid min={150}>
                        {pendingShown.map(i => {
                          const managers = data.itemManagers?.[i.id]?.join('، ');
                          const sub = [i.fileCompany ? `في الملف: ${i.fileCompany}` : '', managers ? `معيّن لـ ${managers}` : ''].filter(Boolean).join(' · ');
                          return <Chip key={i.id} wrap checked={itemIds.has(i.id)} label={i.name} sub={sub || undefined} title={sub || undefined}
                            onChange={on => setItemIds(s => patchSet(s, [i.id], on))} />;
                        })}
                      </ChipGrid>
                    </>
                  )}
                </section>
              )}
            </>
          )}
        </div>
        <div className="modal-footer mscope-foot">
          {taken.length > 0 && (
            <div className="mscope-taken" role="alert">
              <b>{taken.length === 1 ? 'تنبيه: هذا الايتم معيّن لمدير آخر' : `تنبيه: ${taken.length} ايتمات معيّنة لمدراء آخرين`}</b>
              {taken.map(i => <div key={i.id}><bdi>{i.name}</bdi> معيّن للمدير <strong>{i.managers}</strong></div>)}
            </div>
          )}
          {error && <div className="mscope-err" role="alert">{error}</div>}
          {data && <span className="mscope-sum">الشركات: {companyIds.size} · الايتمات: {itemIds.size}</span>}
          <button className="btn btn--secondary" onClick={close}>إلغاء</button>
          <button className="btn btn--primary" onClick={save} disabled={!data || !dirty || saving}>{saving ? (autoBroadcast ? 'جاري الحفظ والتعميم...' : 'جاري الحفظ...') : `${taken.length ? 'حفظ مع ذلك' : 'حفظ'}${autoBroadcast ? ' وتعميم' : ''}`}</button>
        </div>
      </div>
    </div>
  );
}
