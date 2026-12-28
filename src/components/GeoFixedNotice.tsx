import { useCallback, useEffect, useState } from 'react';
import { GEO_REASONS, ago } from '../lib/usageFormat';
import './AppUsage.css';

// «تصلّح تحديد الموقع عند فلان» — يظهر فوق أي صفحة لمن يملك «سجل الدخول»، حتى يضغط «تم».
interface Fixed { id: number; name: string; fixedAt: string; reason: string }
const EVERY_MS = 2 * 60_000;
const SEEN_KEY = 'geo_fixed_seen';
const keyOf = (f: Fixed) => `${f.id}:${f.fixedAt}`;
const readSeen = (): string[] => { try { return JSON.parse(localStorage.getItem(SEEN_KEY) || '[]'); } catch { return []; } };

export default function GeoFixedNotice({ base, token, onOpen }: { base: string; token: string; onOpen: () => void }) {
  const [items, setItems] = useState<Fixed[]>([]);

  useEffect(() => {
    let dead = false;
    const check = () => {
      if (document.visibilityState !== 'visible') return;
      fetch(`${base}/geo-fixed`, { headers: { Authorization: `Bearer ${token}` } })
        .then(r => r.json())
        .then(j => { if (!dead && Array.isArray(j.data)) { const seen = readSeen(); setItems(j.data.filter((f: Fixed) => !seen.includes(keyOf(f)))); } })
        .catch(() => {});
    };
    check();
    const t = window.setInterval(check, EVERY_MS);
    document.addEventListener('visibilitychange', check);
    return () => { dead = true; window.clearInterval(t); document.removeEventListener('visibilitychange', check); };
  }, [base, token]);

  const done = useCallback(() => {
    try { localStorage.setItem(SEEN_KEY, JSON.stringify([...readSeen(), ...items.map(keyOf)].slice(-200))); } catch { /* بلا تخزين */ }
    setItems([]);
  }, [items]);

  if (!items.length) return null;
  return (
    <div className="apu-fixed" role="status" dir="rtl">
      <b>تصلّح تحديد الموقع</b>
      {items.slice(0, 4).map(f => <div key={keyOf(f)}>{f.name} <small>{ago(f.fixedAt)} · كانت المشكلة: {GEO_REASONS[f.reason] ?? f.reason}</small></div>)}
      {items.length > 4 && <small>و{items.length - 4} غيرهم</small>}
      <div className="apu-bar">
        <button type="button" className="apu-btn" onClick={done}>تم</button>
        <button type="button" className="apu-btn" onClick={() => { done(); onOpen(); }}>فتح سجل الدخول</button>
      </div>
    </div>
  );
}
