import { useEffect, useMemo, useRef, useState } from 'react';
import L from 'leaflet';
import 'leaflet/dist/leaflet.css';
import { Client, inCoverage, isSold, isVisited, num, useRegistry } from './shared';

// الأزرق والبرتقالي مُتحقَّق من تمييزهما (validate_palette)؛ الرمادي = لم نصل إليها بعد
const STATES = [
  { id: 'sold', label: 'تم البيع لها', color: '#2a78d6' },
  { id: 'visited', label: 'زيارة بلا مبيع', color: '#eb6834' },
  { id: 'none', label: 'لا مبيع ولا زيارة', color: '#8a94a6' },
] as const;
type StateId = typeof STATES[number]['id'];
const stateOf = (c: Client): StateId => (isSold(c) ? 'sold' : isVisited(c) ? 'visited' : 'none');

const tiles = () => L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', { maxZoom: 19, attribution: '© OpenStreetMap' });
const BAGHDAD: [number, number] = [33.3152, 44.3661];

export default function ClientsMap({ rows }: { rows: Client[] }) {
  const { open } = useRegistry();
  const div = useRef<HTMLDivElement>(null);
  const map = useRef<L.Map | null>(null);
  const layer = useRef<L.LayerGroup | null>(null);
  const openRef = useRef(open);
  openRef.current = open;
  const [hidden, setHidden] = useState<StateId[]>([]);
  const base = useMemo(() => rows.filter(inCoverage), [rows]);
  const located = useMemo(() => base.filter(c => c.lat != null && c.lng != null), [base]);

  useEffect(() => {
    const m = L.map(div.current!, { preferCanvas: true }).setView(BAGHDAD, 11);
    tiles().addTo(m);
    layer.current = L.layerGroup().addTo(m);
    map.current = m;
    return () => { m.remove(); map.current = null; };
  }, []);

  useEffect(() => {
    const g = layer.current!;
    g.clearLayers();
    for (const c of located) {
      const st = STATES.find(s => s.id === stateOf(c))!;
      if (hidden.includes(st.id)) continue;
      const tip = document.createElement('div');
      tip.dir = 'rtl';
      tip.textContent = [c.name, c.areaName, st.label].filter(Boolean).join(' — ');
      L.circleMarker([c.lat!, c.lng!], { radius: 6, weight: 1.5, color: '#fff', fillColor: st.color, fillOpacity: 0.95 })
        .bindTooltip(tip).on('click', () => openRef.current(c.id)).addTo(g);
    }
  }, [located, hidden]);

  useEffect(() => {
    if (located.length) map.current?.fitBounds(L.latLngBounds(located.map(c => [c.lat!, c.lng!] as [number, number])), { padding: [30, 30], maxZoom: 15 });
  }, [located]);

  return (
    <div className="cr-card" style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
      <div className="cr-row">
        {STATES.map(s => (
          <button key={s.id} className="cr-btn" aria-pressed={!hidden.includes(s.id)} style={{ opacity: hidden.includes(s.id) ? 0.45 : 1 }}
            onClick={() => setHidden(h => (h.includes(s.id) ? h.filter(x => x !== s.id) : [...h, s.id]))}>
            <span className="cr-dot" style={{ background: s.color }} />{s.label} <small>{num(located.filter(c => stateOf(c) === s.id).length)}</small>
          </button>
        ))}
        <span className="cr-grow" />
        <span className="cr-muted">{num(located.length)} صيدلية محددة الموقع من {num(base.length)} — بلا موقع: {num(base.length - located.length)}</span>
      </div>
      <div className="cr-map" ref={div} />
      <div className="cr-muted">المواقع من سيرفي المندوبين والملفات المرفوعة وما حُدِّد يدوياً. اضغط أي نقطة لفتح ملف الصيدلية.</div>
    </div>
  );
}

/** موقع زبون واحد؛ مع onPick يُحدَّد بالضغط على الخريطة */
export function PointMap({ lat, lng, onPick }: { lat: number | null; lng: number | null; onPick?: (lat: number, lng: number) => void }) {
  const div = useRef<HTMLDivElement>(null);
  const map = useRef<L.Map | null>(null);
  const mark = useRef<L.CircleMarker | null>(null);
  const pick = useRef(onPick);
  pick.current = onPick;
  useEffect(() => {
    const m = L.map(div.current!).setView(lat != null && lng != null ? [lat, lng] : BAGHDAD, lat != null ? 16 : 11);
    tiles().addTo(m);
    m.on('click', e => pick.current?.(Number(e.latlng.lat.toFixed(6)), Number(e.latlng.lng.toFixed(6))));
    map.current = m;
    return () => { m.remove(); map.current = null; mark.current = null; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  useEffect(() => {
    mark.current?.remove();
    mark.current = null;
    if (lat == null || lng == null || !map.current) return;
    mark.current = L.circleMarker([lat, lng], { radius: 9, weight: 3, color: '#fff', fillColor: '#2a78d6', fillOpacity: 1 }).addTo(map.current);
    map.current.setView([lat, lng], Math.max(map.current.getZoom(), 15));
  }, [lat, lng]);
  return <div className="cr-map small" ref={div} />;
}

/** حقول الموقع: ضغط على الخريطة، أو إحداثيات ملصوقة من Google Maps، أو موقعي الآن */
export function LocationEditor({ lat, lng, onChange }: { lat: number | null; lng: number | null; onChange: (lat: number | null, lng: number | null) => void }) {
  const [text, setText] = useState('');
  const [err, setErr] = useState('');
  const paste = (v: string) => {
    setText(v); setErr('');
    const m = v.match(/(-?\d{1,2}\.\d+)\s*[,،\s]\s*(-?\d{1,3}\.\d+)/);
    if (m) onChange(Number(m[1]), Number(m[2]));
  };
  const here = () => {
    setErr('');
    if (!navigator.geolocation) { setErr('المتصفح لا يدعم تحديد الموقع'); return; }
    navigator.geolocation.getCurrentPosition(
      p => onChange(Number(p.coords.latitude.toFixed(6)), Number(p.coords.longitude.toFixed(6))),
      () => setErr('تعذّرت قراءة موقعك — تأكد من إذن الموقع'),
      { enableHighAccuracy: true, timeout: 20000 },
    );
  };
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
      <div className="cr-row">
        <input className="cr-input cr-grow" dir="ltr" placeholder="33.31520, 44.36610" aria-label="إحداثيات" value={text} onChange={e => paste(e.target.value)} />
        <button type="button" className="cr-btn" onClick={here}>موقعي الآن</button>
        {lat != null && <button type="button" className="cr-btn danger" onClick={() => { setText(''); onChange(null, null); }}>مسح الموقع</button>}
      </div>
      {err && <div className="cr-err">{err}</div>}
      <PointMap lat={lat} lng={lng} onPick={onChange} />
      <div className="cr-muted">{lat != null ? <span dir="ltr">{lat}, {lng}</span> : 'اضغط على الخريطة لتحديد الموقع، أو الصق الإحداثيات من خرائط Google.'}</div>
    </div>
  );
}
