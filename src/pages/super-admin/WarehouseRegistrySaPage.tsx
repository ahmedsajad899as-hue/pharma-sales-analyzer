/** «قاعدة المذاخر» في لوحة السوبر أدمن — أي مكتب. */
import { useCallback, useEffect, useState } from 'react';
import { useSuperAdmin } from '../../context/SuperAdminContext';
import WarehouseRegistryView from '../../components/WarehouseRegistryView';

export default function WarehouseRegistrySaPage() {
  const { token } = useSuperAdmin();
  const headers = useCallback((): Record<string, string> => ({ Authorization: `Bearer ${token}` }), [token]);
  const [offices, setOffices] = useState<{ id: number; name: string }[]>([]);
  const [officeId, setOfficeId] = useState<number | ''>(() => Number(localStorage.getItem('sa_wh_registry_office')) || '');
  useEffect(() => {
    fetch('/api/sa/warehouse-registry/offices', { headers: headers() }).then(r => r.json())
      .then(j => setOffices(j.offices ?? [])).catch(() => setOffices([]));
  }, [headers]);
  return (
    <div style={{ padding: 16, direction: 'rtl' }}>
      <div style={{ display: 'flex', gap: 8, alignItems: 'center', marginBottom: 12 }}>
        <strong>قاعدة المذاخر</strong>
        <select value={officeId} onChange={e => { const v = e.target.value ? Number(e.target.value) : ''; setOfficeId(v); localStorage.setItem('sa_wh_registry_office', String(v)); }}
          style={{ padding: '6px 10px', borderRadius: 8, border: '1px solid #d1d5db' }}>
          <option value="">اختر المكتب…</option>
          {offices.map(o => <option key={o.id} value={o.id}>{o.name}</option>)}
        </select>
      </div>
      {officeId !== '' && (
        <WarehouseRegistryView key={officeId} base="/api/sa/warehouse-registry" headers={headers} query={`officeId=${officeId}`} />
      )}
    </div>
  );
}
