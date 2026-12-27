import { useEffect, useState } from 'react';
import { useSuperAdmin } from '../../context/SuperAdminContext';
import AppUsage from '../../components/AppUsage';
import { Toggle } from './saKit';

export default function AppUsageSaPage() {
  const { token } = useSuperAdmin();
  const [ops, setOps] = useState<boolean | null>(null);
  const [busy, setBusy] = useState(false);
  const call = (init?: RequestInit) => fetch('/api/super-admin/activity-logging', {
    ...init, headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
  }).then(r => r.json()).then(d => { if (d.success) setOps(d.enabled); }).catch(() => {});
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => { call(); }, [token]);

  return (
    <AppUsage base="/api/sa/app-usage" token={token} extra={ops !== null && (
      <Toggle on={ops} disabled={busy} label="تسجيل العمليات" title="حفظ كل إضافة وتعديل وحذف ينفّذه المستخدمون. الدخول والصفحات تُسجَّل دائماً."
        onToggle={async () => { setBusy(true); await call({ method: 'POST', body: JSON.stringify({ enabled: !ops }) }); setBusy(false); }} />
    )} />
  );
}
