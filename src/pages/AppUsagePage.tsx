import { useAuth } from '../context/AuthContext';
import AppUsage from '../components/AppUsage';

const API = import.meta.env.VITE_API_URL || '';

export default function AppUsagePage() {
  const { token } = useAuth();
  return <div style={{ maxWidth: 1100, margin: '0 auto', padding: 14 }}><AppUsage base={`${API}/api/app-usage`} token={token} /></div>;
}
