// OrderItemPicker — اختيار الايتمات بمربعات اختيار، عدة ايتمات دفعة واحدة ثم الكميات.
// مشترك بين «طلبيات المذاخر» و«مبيعات المندوبين». أصنافه ro- في RepOrdersPage.css.
// الايتمات الأساسية التي رتّبها مدير الشركة أولاً، والبقية خلف «المزيد» (server/lib/mainItems.js).

import { useEffect, useMemo, useState } from 'react';
import { ArrowDown, ArrowUp, ChevronDown, Plus, Star, X } from 'lucide-react';
import { useAuth } from '../context/AuthContext';

const API = import.meta.env.VITE_API_URL || '';

export interface CatalogItem { id: number; name: string; company?: { name: string } | null; scientificCompany?: { name: string } | null }
interface MainItems { items: { id: number; name: string }[]; canEdit: boolean; max: number }

export const itemCompany = (i: CatalogItem) => i.scientificCompany?.name ?? i.company?.name ?? null;
const itemLabel = (i: CatalogItem) => (itemCompany(i) ? `${i.name} — ${itemCompany(i)}` : i.name);

// البحث الذكي يطبّع الهمزات والتاء المربوطة والياء والتشكيل
export const normSearch = (v: unknown) => String(v ?? '').toLowerCase()
  .replace(/[أإآٱ]/g, 'ا').replace(/ة/g, 'ه').replace(/ى/g, 'ي').replace(/[ً-ْـ]/g, '');

const searchItems = (items: CatalogItem[], q: string) => {
  const terms = normSearch(q).split(/\s+/).filter(Boolean);
  return terms.length ? items.filter(i => terms.every(t => normSearch(itemLabel(i)).includes(t))) : items;
};

const NONE: MainItems = { items: [], canEdit: false, max: 5 };
const cache = new Map<number, MainItems>(); // آخر ما وصل لكل حساب: الفتح التالي فوري

async function mainItemsRequest(token: string | null, init: RequestInit = {}): Promise<MainItems> {
  const res = await fetch(`${API}/api/rep-orders/main-items`, {
    ...init, cache: 'no-store',
    headers: { Authorization: `Bearer ${token}`, ...(init.body ? { 'Content-Type': 'application/json' } : {}) },
  });
  const body = await res.json().catch(() => null);
  if (!res.ok || !body?.success) throw new Error(body?.message || body?.error || `فشل الطلب (${res.status})`);
  return body;
}

/** زر الرجوع يغلق أعلى طبقة وحدها لا نموذج الطلبية: مستمع capture يسبق مستمع الصفحة. */
function useBackCloses(onClose: () => void) {
  useEffect(() => {
    const onBack = (e: Event) => { e.preventDefault(); onClose(); };
    window.addEventListener('before-navigate-back', onBack, true);
    return () => window.removeEventListener('before-navigate-back', onBack, true);
  }, [onClose]);
}

export function ItemPicker({ items, have, onAdd, onClose }: {
  items: CatalogItem[]; have: Set<number>;
  onAdd: (picked: CatalogItem[], freeText: string | null) => void; onClose: () => void;
}) {
  const { token, user } = useAuth();
  const userId = user?.id ?? 0;
  const [q, setQ] = useState('');
  const [sel, setSel] = useState<Set<number>>(new Set());
  const [main, setMain] = useState<MainItems | null>(() => cache.get(userId) ?? null);
  const [more, setMore] = useState(false);
  const [editing, setEditing] = useState(false);

  useEffect(() => {
    let dead = false;
    mainItemsRequest(token)
      .then((m) => { cache.set(userId, m); if (!dead) setMain(m); })
      .catch(() => { if (!dead) setMain(m => m ?? NONE); }); // بلا ترتيب: القائمة كاملة كما كانت
    return () => { dead = true; };
  }, [token, userId]);

  const searching = !!normSearch(q).trim();
  const found = useMemo(() => searchItems(items, q), [items, q]);
  // الايتم نفسه قد يكون بمعرّف آخر في كتالوج المندوب، فالاسم بديل المعرّف
  const primary = useMemo(() => {
    const byId = new Map(items.map(i => [i.id, i]));
    const byName = new Map(items.map(i => [normSearch(i.name).trim(), i]));
    return [...new Set((main?.items ?? []).map(m => byId.get(m.id) ?? byName.get(normSearch(m.name).trim())).filter((i): i is CatalogItem => !!i))];
  }, [items, main]);
  const rest = useMemo(() => { const p = new Set(primary); return items.filter(i => !p.has(i)); }, [items, primary]);
  const folded = !searching && primary.length > 0;

  const typed = q.trim();
  const exists = typed && items.some(i => normSearch(i.name) === normSearch(typed));
  const toggle = (id: number) => setSel(s => { const n = new Set(s); n.has(id) ? n.delete(id) : n.add(id); return n; });
  const picked = () => items.filter(i => sel.has(i.id));
  useBackCloses(onClose);

  const row = (i: CatalogItem) => {
    const done = have.has(i.id);
    const on = sel.has(i.id);
    return (
      <label key={i.id} className={`ro-ipick__row ${on ? 'is-on' : ''} ${done ? 'is-done' : ''}`}>
        <input type="checkbox" checked={on || done} disabled={done} onChange={() => toggle(i.id)} />
        <span className="ro-strong">{i.name}</span>
        {itemCompany(i) && <span className="ro-muted ro-small">{itemCompany(i)}</span>}
      </label>
    );
  };

  if (editing && main) {
    return <MainItemsEditor items={items} main={main} token={token} onClose={() => setEditing(false)} onSaved={(m) => { cache.set(userId, m); setMain(m); setEditing(false); }} />;
  }
  return (
    <div className="ro-modal" onClick={onClose}>
      <div className="ro-dialog ro-dialog--narrow" onClick={e => e.stopPropagation()}>
        <div className="ro-dialog__head">
          <strong>اختيار الايتمات</strong>
          <button className="ro-icon-btn" aria-label="إغلاق" onClick={onClose}><X size={16} /></button>
        </div>
        <div className="ro-dialog__body">
          <input className="form-input" type="search" autoFocus value={q} onChange={e => setQ(e.target.value)} placeholder="بحث عن ايتم…" aria-label="بحث" />
          {main?.canEdit && (
            <button className="ro-link ro-self-start" onClick={() => setEditing(true)}><Star size={13} /> {main.items.length ? 'ترتيب الايتمات الأساسية' : 'تحديد الايتمات الأساسية لمندوبيك'}</button>
          )}
          <div className="ro-ipick">
            {!main ? <div className="ro-muted ro-ipick__empty">جارٍ التحميل…</div>
              : folded ? (
                <>
                  {primary.map(row)}
                  {rest.length > 0 && (
                    <button type="button" className="ro-ipick__more" aria-expanded={more} onClick={() => setMore(m => !m)}>
                      <ChevronDown size={15} className={more ? 'is-open' : ''} /> {more ? 'إخفاء البقية' : `المزيد (${rest.length})`}
                    </button>
                  )}
                  {more && rest.map(row)}
                </>
              ) : found.slice(0, 300).map(row)}
            {main && !folded && !found.length && <div className="ro-muted ro-ipick__empty">لا نتائج</div>}
          </div>
          {typed && !exists && (
            <button className="ro-link ro-self-start" onClick={() => onAdd(picked(), typed)}><Plus size={13} /> إضافة «{typed}» كايتم غير موجود بالقائمة</button>
          )}
        </div>
        <div className="ro-dialog__foot">
          <button className="btn btn--primary" disabled={!sel.size} onClick={() => onAdd(picked(), null)}>إضافة{sel.size ? ` ${sel.size}` : ''}</button>
          <button className="btn btn--secondary" onClick={onClose}>إلغاء</button>
        </div>
      </div>
    </div>
  );
}

// ─── مدير الشركة: اختيار الأساسية وترتيبها ────────────────────────────────────

function MainItemsEditor({ items, main, token, onClose, onSaved }: {
  items: CatalogItem[]; main: MainItems; token: string | null; onClose: () => void; onSaved: (m: MainItems) => void;
}) {
  const [chosen, setChosen] = useState<{ id: number; name: string }[]>(main.items);
  const [q, setQ] = useState('');
  const [saving, setSaving] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  useBackCloses(onClose);

  const full = chosen.length >= main.max;
  const list = useMemo(() => { const ids = new Set(chosen.map(c => c.id)); return searchItems(items, q).filter(i => !ids.has(i.id)).slice(0, 300); }, [items, q, chosen]);
  const move = (at: number, by: number) => setChosen((c) => { const n = [...c]; [n[at], n[at + by]] = [n[at + by], n[at]]; return n; });
  const save = async () => {
    setSaving(true); setErr(null);
    try { onSaved(await mainItemsRequest(token, { method: 'PUT', body: JSON.stringify({ itemIds: chosen.map(c => c.id) }) })); } catch (e: any) { setErr(e.message); setSaving(false); }
  };

  return (
    <div className="ro-modal" onClick={onClose}>
      <div className="ro-dialog ro-dialog--narrow" onClick={e => e.stopPropagation()}>
        <div className="ro-dialog__head">
          <strong>الايتمات الأساسية</strong>
          <button className="ro-icon-btn" aria-label="رجوع" onClick={onClose}><X size={16} /></button>
        </div>
        <div className="ro-dialog__body">
          <div className="ro-muted ro-small">تظهر أولاً وبهذا الترتيب عند كل مندوبيك، والبقية تحت «المزيد». حتى {main.max} ايتمات.</div>
          {chosen.length > 0 && (
            <ol className="ro-main">
              {chosen.map((c, i) => (
                <li key={c.id} className="ro-main__row">
                  <b>{i + 1}</b>
                  <span className="ro-strong">{c.name}</span>
                  <button className="ro-icon-btn" aria-label={`رفع ${c.name}`} disabled={i === 0} onClick={() => move(i, -1)}><ArrowUp size={14} /></button>
                  <button className="ro-icon-btn" aria-label={`إنزال ${c.name}`} disabled={i === chosen.length - 1} onClick={() => move(i, 1)}><ArrowDown size={14} /></button>
                  <button className="ro-icon-btn ro-icon-btn--danger" aria-label={`إزالة ${c.name}`} onClick={() => setChosen(cs => cs.filter(x => x.id !== c.id))}><X size={14} /></button>
                </li>
              ))}
            </ol>
          )}
          {full ? <div className="ro-muted ro-small">اكتمل العدد. أزل ايتماً لتضيف غيره.</div> : (
            <>
              <input className="form-input" type="search" value={q} onChange={e => setQ(e.target.value)} placeholder="ابحث لإضافة ايتم…" aria-label="بحث" />
              <div className="ro-ipick ro-ipick--short">
                {list.map(i => (
                  <button key={i.id} type="button" className="ro-ipick__row" onClick={() => setChosen(c => [...c, { id: i.id, name: i.name }])}>
                    <Plus size={14} /><span className="ro-strong">{i.name}</span>
                    {itemCompany(i) && <span className="ro-muted ro-small">{itemCompany(i)}</span>}
                  </button>
                ))}
                {!list.length && <div className="ro-muted ro-ipick__empty">لا نتائج</div>}
              </div>
            </>
          )}
          {err && <div className="ro-note ro-note--warn">⚠️ {err}</div>}
        </div>
        <div className="ro-dialog__foot">
          <button className="btn btn--primary" disabled={saving} onClick={save}>{saving ? 'جارٍ الحفظ…' : 'حفظ'}</button>
          <button className="btn btn--secondary" onClick={onClose}>رجوع</button>
        </div>
      </div>
    </div>
  );
}
