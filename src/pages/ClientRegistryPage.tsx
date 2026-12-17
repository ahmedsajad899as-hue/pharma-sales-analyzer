/** «قاعدة الزبائن» — القاعدة المشتركة لكل المكاتب، بمبيعات وزيارات من يفتحها. ميزة اشتراك client_registry. */
import ClientRegistryView from '../components/client-registry/ClientRegistryView';
import { getAuthToken } from '../lib/authStorage';

const API = import.meta.env.VITE_API_URL || '';
const headers = (): Record<string, string> => {
  const t = getAuthToken();
  return t ? { Authorization: `Bearer ${t}` } : {};
};

export default function ClientRegistryPage() {
  return (
    <div style={{ padding: '16px 14px 80px', maxWidth: 1300, margin: '0 auto' }}>
      <ClientRegistryView base={`${API}/api/client-registry`} headers={headers} />
    </div>
  );
}
