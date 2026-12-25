import { useEffect, useState } from 'react';
import { Empty, Note } from '../pages/super-admin/AssignUI';

// ════════════════════════════════════════════════════════════════════════════
// «تعميم على التيم»: شركات وايتمات المدير على تيم ليدريته ومندوبيه دفعةً واحدة.
// الكل مؤشَّر عند الفتح، فالتنفيذ ضغطة واحدة. القواعد في الخادم (scope.rules.js).
// GET/POST /api/company-members/:managerId/broadcast
// ════════════════════════════════════════════════════════════════════════════

interface Target {
  id: number; name: string; role: string; mode: 'replace' | 'merge'; changed: boolean;
  companiesFrom: number; companiesTo: number; itemsFrom: number; itemsTo: number;
}
interface Preview { manager: { name: string; companies: string[]; itemCount: number }; targets: Target[]; others: string[] }

const items = (n: number) => (n ? `${n} ايتم` : 'كل الايتمات');
const delta = (t: Target) => [
  t.companiesFrom !== t.companiesTo ? `الشركات: ${t.companiesFrom} ← ${t.companiesTo}` : '',
  t.itemsFrom !== t.itemsTo ? `الايتمات: ${items(t.itemsFrom)} ← ${items(t.itemsTo)}` : '',
].filter(Boolean);

export default function ScopeBroadcastModal({ token, managerId, onClose, onDone }: {
  token: string | null; managerId: number; onClose: () => void; onDone: () => void;
}) {
  const [data, setData] = useState<Preview | null>(null);
  const [picked, setPicked] = useState<Set<number>>(new Set());
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<{ updated: number; failed: string[] } | null>(null);
  const url = `/api/company-members/${managerId}/broadcast`;

  useEffect(() => {
    let stale = false;
    (async () => {
      try {
        const r = await fetch(url, { headers: { Authorization: `Bearer ${token}` } });
        const j = await r.json().catch(() => ({}));
        if (stale) return;
        if (!r.ok) { setError(j.error || 'تعذّر تحميل التيم'); return; }
        setData(j); setPicked(new Set(j.targets.filter((t: Target) => t.changed).map((t: Target) => t.id)));
      } catch { if (!stale) setError('تعذّر الاتصال بالخادم'); }
    })();
    return () => { stale = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [managerId]);

  const run = async () => {
    setBusy(true); setError('');
    try {
      const r = await fetch(url, {
        method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ userIds: [...picked] }),
      });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) { setError(j.error || 'تعذّر التعميم'); return; }
      setResult({ updated: j.updated, failed: j.failed ?? [] });
      window.dispatchEvent(new CustomEvent('report-data-changed'));
      onDone();
    } catch { setError('انقطع الاتصال قبل وصول النتيجة. أعد فتح النافذة لترى من تحدّث.'); }
    finally { setBusy(false); }
  };

  const changing = data?.targets.filter(t => t.changed) ?? [];
  const same = data?.targets.filter(t => !t.changed) ?? [];
  const close = () => { if (!busy) onClose(); };
  const section = (title: string, list: Target[]) => list.length > 0 && (
    <section className="mscope-co">
      <div className="mscope-list-title">{title} ({list.length})</div>
      {list.map(t => (
        <label key={t.id} className="mscope-person">
          <input type="checkbox" checked={picked.has(t.id)} disabled={busy}
            onChange={e => setPicked(s => { const n = new Set(s); if (e.target.checked) n.add(t.id); else n.delete(t.id); return n; })} />
          <span>
            <b>{t.name}</b>{t.mode === 'merge' && <em>مشترك: إضافة فقط</em>}
            {(delta(t).length ? delta(t) : ['نفس العدد بشركات أو ايتمات مختلفة']).map(d => <small key={d}>{d}</small>)}
          </span>
        </label>
      ))}
    </section>
  );

  return (
    <div className="modal-overlay rfs-modal-overlay" onClick={close}>
      <div className="modal rfs-modal mscope" dir="rtl" role="dialog" aria-modal="true" aria-label="تعميم الشركات والايتمات على التيم" onClick={e => e.stopPropagation()}>
        <div className="modal-header">
          <h2>تعميم على تيم {data?.manager.name ?? ''}</h2>
          <button className="modal-close" onClick={close} aria-label="إغلاق">✕</button>
        </div>
        <div className="modal-body mscope-body">
          {result ? (
            <>
              <Note tone="ok" style={{ marginBottom: 0 }}>تم تحديث {result.updated} حساب بشركات وايتمات المدير.</Note>
              {result.failed.length > 0 && <Note tone="warn" style={{ marginBottom: 0 }}>لم يُحفظ لهؤلاء، أعد التعميم لهم: {result.failed.join('، ')}</Note>}
            </>
          ) : !data ? (error ? null : <Empty>جاري التحميل...</Empty>) : (
            <>
              <Note style={{ marginBottom: 0 }}>
                يأخذ كل شخص مؤشَّر نفس شركات المدير ({data.manager.companies.join('، ')}) وايتماته ({items(data.manager.itemCount)}) بدل ما عنده الآن.
                {data.targets.some(t => t.mode === 'merge') && ' المشترك مع مدير آخر وقائد المحافظة تُضاف لهما فقط ولا يُحذف منهما شيء.'}
              </Note>
              {!data.targets.length && <Empty>لا يوجد تيم ليدر أو مندوب نشط تحت هذا المدير.</Empty>}
              {data.targets.length > 0 && !changing.length && <Empty>كل التيم على نفس شركات وايتمات المدير. لا حاجة للتعميم.</Empty>}
              {section('التيم ليدرية', changing.filter(t => t.role !== 'scientific_rep'))}
              {section('المندوبون', changing.filter(t => t.role === 'scientific_rep'))}
              {same.length > 0 && changing.length > 0 && <div className="mscope-muted">مطابقون أصلاً ({same.length}): {same.map(t => t.name).join('، ')}</div>}
              {data.others.length > 0 && <div className="mscope-muted">لا يشملهم لأنهم مندوبو مدراء آخرين ({data.others.length}): {data.others.join('، ')}</div>}
            </>
          )}
        </div>
        <div className="modal-footer mscope-foot">
          {error && <div className="mscope-err" role="alert">{error}</div>}
          {result ? <button className="btn btn--primary" onClick={onClose}>إغلاق</button> : (
            <>
              <button className="btn btn--secondary" onClick={close} disabled={busy}>إلغاء</button>
              <button className="btn btn--primary" onClick={run} disabled={busy || !picked.size}>{busy ? 'جاري التعميم...' : `تعميم على ${picked.size}`}</button>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
