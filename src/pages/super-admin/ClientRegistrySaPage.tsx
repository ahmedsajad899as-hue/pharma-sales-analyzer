/** «قاعدة الزبائن» في لوحة السوبر أدمن — القاعدة واحدة، واختيار المكتب يحدد مبيعات وزيارات من تُعرض. */
import { useCallback, useEffect, useState } from 'react';
import { useSuperAdmin } from '../../context/SuperAdminContext';
import ClientRegistryView from '../../components/client-registry/ClientRegistryView';

const KEY = 'sa_client_registry_scope';

export default function ClientRegistrySaPage() {
  const { token } = useSuperAdmin();
  const headers = useCallback((): Record<string, string> => ({ Authorization: `Bearer ${token}` }), [token]);
  const [offices, setOffices] = useState<{ id: number; name: string }[]>([]);
  const [officeId, setOfficeId] = useState<number | ''>(() => Number(localStorage.getItem(KEY)) || '');
  useEffect(() => {
    fetch('/api/sa/client-registry/offices', { headers: headers() }).then(r => r.json())
      .then(j => {
        const list: { id: number; name: string }[] = j.offices ?? [];
        setOffices(list);
        setOfficeId(o => (list.some(x => x.id === o) ? o : ''));
      }).catch(() => setOffices([]));
  }, [headers]);
  return (
    <div style={{ padding: 16, direction: 'rtl' }}>
      <div style={{ display: 'flex', gap: 8, alignItems: 'center', marginBottom: 12 }}>
        <strong>قاعدة الزبائن</strong>
        <select value={officeId} onChange={e => { const v = e.target.value ? Number(e.target.value) : ''; setOfficeId(v); localStorage.setItem(KEY, String(v)); }}
          style={{ padding: '6px 10px', borderRadius: 8, border: '1px solid #d1d5db' }}>
          <option value="">مبيعات كل المكاتب</option>
          {offices.map(o => <option key={o.id} value={o.id}>{o.name}</option>)}
        </select>
      </div>
      <ClientRegistryView key={officeId} base="/api/sa/client-registry" headers={headers} query={officeId === '' ? '' : `officeId=${officeId}`} />
    </div>
  );
}
