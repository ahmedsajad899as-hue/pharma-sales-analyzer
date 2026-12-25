import { useEffect, useState } from 'react';
import { useAuth } from '../context/AuthContext';
import AiCostReport, { type CostReport } from '../components/AiCostReport';

const API = import.meta.env.VITE_API_URL || '';

export default function AiCostsPage() {
  const { token } = useAuth();
  const [month, setMonth] = useState('');
  const [data, setData] = useState<CostReport | null>(null);
  const [error, setError] = useState('');

  useEffect(() => {
    let dead = false;
    setError('');
    fetch(`${API}/api/ai-costs?month=${month}`, { headers: { Authorization: `Bearer ${token}` } })
      .then(r => r.json())
      .then(j => { if (dead) return; if (j.data) setData(j.data); else setError(j.error || 'تعذّر جلب المصاريف'); })
      .catch(() => { if (!dead) setError('تعذّر الاتصال بالسيرفر. حاول مجدداً.'); });
    return () => { dead = true; };
  }, [month, token]);

  return (
    <div style={{ maxWidth: 1000, margin: '0 auto', padding: 14 }} dir="rtl">
      {error && <p role="alert" style={{ color: 'var(--c-danger)' }}>{error}</p>}
      {data ? <AiCostReport data={data} onMonth={setMonth} /> : !error && <p>جارٍ التحميل…</p>}
    </div>
  );
}
