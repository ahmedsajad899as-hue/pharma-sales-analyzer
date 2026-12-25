// «مناطق مبيعات تنتظر الربط» (طلب المستخدم 2026-12-25): أسماء المناطق غير المعروفة في ملفات
// مبيعات كل الحسابات. رافع الملف يُسأل عنها في AreaLinkPrompt، وهنا يربطها السوبر أدمن نيابة عنه.
// الخادم: server/lib/saleAreaLink.js — /api/sa/pending-sale-areas*
import { useCallback, useEffect, useState } from 'react';
import { ErrBox, Modal, Spinner, UI } from './OfficesPage';
import { AREA_LINK_CSS, AreaLinkRow, type AreaOpt, type Done, type Pending } from '../../components/AreaLinkPrompt';

export default function PendingSaleAreasPanel({ token, onClose, onChanged }: { token: string | null; onClose: () => void; onChanged: () => void }) {
  const [data, setData] = useState<{ pending: Pending[]; areas: AreaOpt[] } | null>(null);
  const [loadErr, setLoadErr] = useState('');
  const [done, setDone] = useState<Record<number, Done>>({});
  const [errors, setErrors] = useState<Record<number, string>>({});
  const [busy, setBusy] = useState(false);

  const request = useCallback(async (url: string, body?: unknown) => {
    const r = await fetch(url, { method: body ? 'POST' : 'GET', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, ...(body ? { body: JSON.stringify(body) } : {}) });
    const j = await r.json().catch(() => null);
    if (!r.ok || !j?.success) throw new Error(j?.error || 'تعذّر الاتصال بالخادم. أعد المحاولة.');
    return j.data;
  }, [token]);
  useEffect(() => { request('/api/sa/pending-sale-areas').then(setData).catch(e => setLoadErr(e.message)); }, [request]);

  const act = async (id: number, run: () => Promise<void>) => {
    setBusy(true); setErrors(e => ({ ...e, [id]: '' }));
    try { await run(); onChanged(); } catch (e: any) { setErrors(x => ({ ...x, [id]: e.message })); } finally { setBusy(false); }
  };

  return (
    <Modal title="مناطق مبيعات تنتظر الربط" onClose={onClose} maxWidth={680}>
      <style>{AREA_LINK_CSS}</style>
      <div style={{ fontSize: 12.5, color: UI.muted, lineHeight: 1.7 }}>
        أسماء وردت في ملفات المبيعات ولا تطابق أي منطقة. اختر المنطقة الصحيحة لكل اسم، فتنتقل مبيعاته إليها ويُعرف وحده في الملفات القادمة.
        مبيعاتها محفوظة، ويمكن التراجع من «سجل المناطق».
      </div>
      {loadErr ? <ErrBox msg={loadErr} /> : !data ? <div style={{ padding: 30, textAlign: 'center' }}><Spinner /></div>
        : !data.pending.length ? <div style={{ padding: 30, textAlign: 'center', color: UI.faint }}>لا توجد أسماء تنتظر الربط</div>
        : data.pending.map(p => (
          <AreaLinkRow key={p.id} p={p} areas={data.areas} done={done[p.id]} busy={busy} error={errors[p.id]}
            onPick={areaId => void act(p.id, async () => { const d = await request(`/api/sa/pending-sale-areas/${p.id}/link`, { areaId }); setDone(x => ({ ...x, [p.id]: d })); })}
            onUndo={() => void act(p.id, async () => { await request(`/api/sa/areas/merges/${done[p.id].logId}/undo`, {}); setDone(({ [p.id]: _, ...x }) => x); })} />
        ))}
    </Modal>
  );
}
