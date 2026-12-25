import { useEffect, useState, type CSSProperties } from 'react';
import { Modal, ErrBox, btnStyle } from '../pages/super-admin/OfficesPage';
import NewUserAssignments from '../pages/super-admin/NewUserAssignments';
import { Note } from '../pages/super-admin/AssignUI';

// ════════════════════════════════════════════════════════════════════════════
// مدير مسوقي المحافظات: تعديل شركات وايتمات وهاتف مسوّقه.
// GET/PUT /api/company-members/:id/work — الخادم يقصر الخيارات على شركاته وايتماته ويُبقي
// ما أعطاه السوبر أدمن للمسوّق خارجها كما هو.
// ════════════════════════════════════════════════════════════════════════════

interface Company { id: number; name: string; officeId: number }
const ITEMS_URL = (ids: number[]) => `/api/company-members/new-user/company-items?companyIds=${ids.join(',')}`;
const NO_GEO = { areas: [], provinces: [], subProvinces: [] };

export default function MarketerWorkModal({ token, userId, name, onClose, onSaved }: {
  token: string | null; userId: number; name: string;
  onClose: () => void; onSaved: (companies: { id: number; name: string; isPrimary?: boolean }[], itemCount: number) => void;
}) {
  const H = { Authorization: `Bearer ${token}` };
  const [companies, setCompanies] = useState<Company[] | null>(null);
  const [form, setForm] = useState<any>(null);
  const [others, setOthers] = useState<string[]>([]);
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    const get = async (url: string) => {
      const r = await fetch(url, { headers: H });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(j.error || 'تعذّر تحميل البيانات');
      return j;
    };
    Promise.all([get('/api/company-members/new-user/options'), get(`/api/company-members/${userId}/work`)])
      .then(([o, w]) => {
        setCompanies(o.companies);
        setOthers(w.otherCompanies ?? []);
        setForm({ officeId: o.office?.id ?? null, phone: w.phone ?? '', companyIds: w.companyIds, itemIds: w.itemIds, primaryCompanyId: null });
      })
      .catch(e => setError(e.message || 'تعذّر تحميل البيانات'));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [userId]);

  const save = async () => {
    setSaving(true); setError('');
    try {
      const r = await fetch(`/api/company-members/${userId}/work`, {
        method: 'PUT', headers: { ...H, 'Content-Type': 'application/json' },
        body: JSON.stringify({ phone: form.phone, companyIds: form.companyIds, itemIds: form.itemIds }),
      });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) { setError(j.error || 'تعذّر الحفظ'); return; }
      onSaved(j.companies, j.itemCount);
    } catch { setError('تعذّر الاتصال بالخادم'); }
    finally { setSaving(false); }
  };

  const title = `شركات وايتمات ${name}`;
  if (!form || !companies) {
    return (
      <Modal onClose={onClose} title={title}>
        {error ? <ErrBox msg={error} /> : <div style={{ padding: 30, textAlign: 'center', color: '#94a3b8', fontSize: 13 }}>جاري التحميل...</div>}
      </Modal>
    );
  }

  const inp: CSSProperties = { width: '100%', maxWidth: 260, padding: '8px 11px', border: '1px solid #d8dee8', borderRadius: 8, fontSize: 13.5, boxSizing: 'border-box', fontFamily: 'inherit' };
  const footer = (
    <div style={{ paddingTop: 14, marginTop: 14, borderTop: '1px solid #e2e8f0' }}>
      {error && <ErrBox msg={error} />}
      <div style={{ display: 'flex', gap: 10, justifyContent: 'flex-end' }}>
        <button onClick={onClose} style={btnStyle('#6b7280', true)}>إلغاء</button>
        <button onClick={save} disabled={saving} style={btnStyle('#0f172a', true)}>{saving ? 'جاري الحفظ...' : 'حفظ'}</button>
      </div>
    </div>
  );
  return (
    <Modal onClose={onClose} title={title} maxWidth={760} footer={footer}>
      <div style={{ display: 'flex', flexDirection: 'column', height: 'min(calc(90vh - 190px), 560px)', minHeight: 320 }}>
        <label style={{ fontSize: 12, fontWeight: 600, color: '#475569', marginBottom: 12 }}>
          <span style={{ display: 'block', marginBottom: 4 }}>الهاتف</span>
          <input style={inp} value={form.phone} onChange={e => setForm((f: any) => ({ ...f, phone: e.target.value }))} placeholder="07xxxxxxxxx" />
        </label>
        {others.length > 0 && <Note>شركات أخرى له من السوبر أدمن لا تتأثر بحفظك: {others.join('، ')}</Note>}
        <NewUserAssignments form={form} setForm={setForm} role="scientific_rep" companies={companies} offices={[]} users={[]} roles={[]}
          token={token ?? undefined} isOfficeRole={false} isMarketer geo={NO_GEO} companyItemsUrl={ITEMS_URL} hideSubs onlyTabs={['companies', 'items']} />
      </div>
    </Modal>
  );
}
