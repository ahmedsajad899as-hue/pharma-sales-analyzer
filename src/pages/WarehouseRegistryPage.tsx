/** «قاعدة المذاخر» — موظف المكتب (مكتبه). ميزة اشتراك warehouse_registry. */
import WarehouseRegistryView from '../components/WarehouseRegistryView';
import { getAuthToken } from '../lib/authStorage';

const API = import.meta.env.VITE_API_URL || '';
const headers = (): Record<string, string> => {
  const t = getAuthToken();
  return t ? { Authorization: `Bearer ${t}` } : {};
};

export default function WarehouseRegistryPage() {
  return (
    <div style={{ padding: '16px 14px 80px', maxWidth: 1300, margin: '0 auto' }}>
      <WarehouseRegistryView base={`${API}/api/warehouse-registry`} headers={headers} />
    </div>
  );
}
