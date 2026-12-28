import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import L from 'leaflet';
import 'leaflet/dist/leaflet.css';
import './RepSurveyTrack.css';

// ════════════════════════════════════════════════════════════════════════════
// «مسار المندوب» — حركته في يوم السيرفي على الشوارع، من موقع ووقت كل اسم سجّله أو أكّده.
// السيرفر: server/modules/rep-field-survey/survey-track.js
// ════════════════════════════════════════════════════════════════════════════

interface Rep { userId: number; name: string; records: number; lastAt: string; company: string | null; province: string | null }
interface Item { kind: 'doctor' | 'pharmacy'; name: string; areaName: string; source: string }
interface Stop { latitude: number; longitude: number; accuracy: number | null; from: string; to: string; items: Item[] }
interface Leg { path: [number, number][]; distanceM: number; mode: 'car' | 'foot'; onStreet: boolean }
interface Track { rep: { userId: number; name: string }; date: string; stops: Stop[]; legs: Leg[] }

const REFRESH_MS = 60_000;
const COLOR = '#1a73e8';
const today = () => new Date(Date.now() + 3 * 3600_000).toISOString().slice(0, 10);
const shiftDay = (d: string, n: number) => new Date(Date.parse(`${d}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
const clock = (iso: string) => new Date(iso).toLocaleTimeString('ar-IQ-u-nu-latn', { timeZone: 'Asia/Baghdad', hour: 'numeric', minute: '2-digit' });
const span = (s: Stop) => (clock(s.from) === clock(s.to) ? clock(s.from) : `${clock(s.from)} – ${clock(s.to)}`);
const km = (m: number) => (m < 1000 ? `${Math.round(m)} م` : `${(m / 1000).toFixed(1)} كم`);
const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const icon = (i: Item) => (i.kind === 'doctor' ? '🩺' : '💊');

function popupHtml(s: Stop, n: number) {
  const rows = s.items.map(i => `<li>${icon(i)} ${esc(i.name)}${i.source === 'new' ? '' : ' <small>(تأكيد أو تعديل)</small>'}</li>`).join('');
  return `<div dir="rtl" class="rst-pop"><b>الوقفة ${n}</b> · ${span(s)}<div>${esc(s.items[0]?.areaName ?? '')}</div><ul>${rows}</ul></div>`;
}

/** سهم في منتصف المقطع يبيّن الاتجاه. */
function arrowOf(leg: Leg): L.Marker | null {
  if (leg.distanceM < 80 || leg.path.length < 2) return null;
  const lens = leg.path.slice(1).map((p, i) => L.latLng(leg.path[i]).distanceTo(p));
  let left = lens.reduce((a, b) => a + b, 0) / 2, i = 0;
  while (i < lens.length - 1 && left > lens[i]) left -= lens[i++];
  const [a, b] = [leg.path[i], leg.path[i + 1]], t = lens[i] ? left / lens[i] : 0;
  const deg = Math.atan2((b[1] - a[1]) * Math.cos((a[0] * Math.PI) / 180), b[0] - a[0]) * 180 / Math.PI;
  return L.marker([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t], {
    interactive: false, keyboard: false,
    icon: L.divIcon({ className: '', iconSize: [16, 16], iconAnchor: [8, 8], html: `<svg viewBox="0 0 16 16" width="16" height="16" style="transform:rotate(${deg}deg)"><path d="M8 1 L14 14 L8 11 L2 14 Z" fill="${COLOR}" stroke="#fff" stroke-width="1.5"/></svg>` }),
  });
}

export default function RepSurveyTrack({ token, initialRep }: { token: string | null; initialRep: number | null }) {
  const [date, setDate] = useState(today);
  const [repId, setRepId] = useState<number | null>(initialRep);
  const [reps, setReps] = useState<Rep[] | null>(null);
  const [previous, setPrevious] = useState<string | null>(null);
  const [track, setTrack] = useState<Track | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [tick, setTick] = useState(0);
  const [full, setFull] = useState(false);

  const get = useCallback(async (path: string, signal: AbortSignal) => {
    const r = await fetch(`/api/rep-field-survey/track${path}`, { headers: { Authorization: `Bearer ${token}` }, signal });
    const j = await r.json().catch(() => null);
    if (!r.ok || !j?.success) throw new Error(j?.message || 'تعذّر التحميل. حاول مرة أخرى.');
    return j.data;
  }, [token]);

  useEffect(() => { setReps(null); }, [date]);
  useEffect(() => {
    const c = new AbortController();
    get(`/reps?date=${date}`, c.signal).then(d => { setReps(d.reps); setPrevious(d.previousDate); setError(''); })
      .catch(e => { if (!c.signal.aborted) setError(e.message); });
    return () => c.abort();
  }, [get, date, tick]);

  // المندوب المختار يبقى عند تغيير اليوم؛ إن لم يسجّل فيه يُعرض أول من سجّل
  const active = reps?.some(r => r.userId === repId) ? repId : reps?.[0]?.userId ?? null;
  useEffect(() => { setTrack(null); }, [active, date]);
  useEffect(() => {
    if (!active) return;
    const c = new AbortController();
    setBusy(true);
    get(`?repUserId=${active}&date=${date}`, c.signal).then(d => { setTrack(d); setError(''); })
      .catch(e => { if (!c.signal.aborted) setError(e.message); })
      .finally(() => { if (!c.signal.aborted) setBusy(false); });
    return () => c.abort();
  }, [get, active, date, tick]);

  // اليوم الجاري يتحدّث وحده
  useEffect(() => {
    if (date !== today()) return;
    const t = setInterval(() => { if (!document.hidden) setTick(n => n + 1); }, REFRESH_MS);
    return () => clearInterval(t);
  }, [date]);

  // ── الخريطة ──
  const divRef = useRef<HTMLDivElement>(null);
  const mapRef = useRef<L.Map | null>(null);
  const layerRef = useRef<L.LayerGroup | null>(null);
  const markers = useRef<L.Marker[]>([]);
  const fitted = useRef('');
  useEffect(() => {
    if (!divRef.current) return;
    const map = L.map(divRef.current, { fadeAnimation: false }).setView([33.3152, 44.3661], 11);
    map.attributionControl.setPrefix(false);
    L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
      maxZoom: 19, attribution: '© <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> · الطرق: OSRM / FOSSGIS',
    }).addTo(map);
    layerRef.current = L.layerGroup().addTo(map);
    mapRef.current = map;
    const ro = new ResizeObserver(() => map.invalidateSize());
    ro.observe(divRef.current);
    return () => { ro.disconnect(); map.remove(); mapRef.current = null; };
  }, []);

  useEffect(() => {
    const map = mapRef.current, layer = layerRef.current;
    if (!map || !layer) return;
    const open = markers.current.findIndex(m => m.isPopupOpen());
    layer.clearLayers();
    markers.current = [];
    if (!track) { fitted.current = ''; return; }
    for (const leg of track.legs) if (leg.onStreet) L.polyline(leg.path, { color: '#fff', weight: 9, opacity: 0.9, interactive: false }).addTo(layer);
    for (const leg of track.legs) {
      L.polyline(leg.path, leg.onStreet
        ? { color: COLOR, weight: 5, opacity: 0.9, interactive: false }
        : { color: '#64748b', weight: 3, dashArray: '6 7', interactive: false }).addTo(layer);
      arrowOf(leg)?.addTo(layer);
    }
    track.stops.forEach((s, i) => {
      const edge = i === 0 ? ' rst-pin--start' : i === track.stops.length - 1 ? ' rst-pin--end' : '';
      markers.current.push(L.marker([s.latitude, s.longitude], {
        zIndexOffset: 500 + i, title: `الوقفة ${i + 1}`,
        icon: L.divIcon({ className: '', html: `<div class="rst-pin${edge}">${i + 1}</div>`, iconSize: [28, 28], iconAnchor: [14, 14], popupAnchor: [0, -12] }),
      }).bindPopup(popupHtml(s, i + 1), { maxHeight: 220 }).addTo(layer));
    });
    if (open >= 0) markers.current[open]?.openPopup();
    // التحديث التلقائي لا يحرّك الخريطة من مكان المستخدم
    const key = `${track.rep.userId}|${track.date}`;
    if (track.stops.length && fitted.current !== key) {
      fitted.current = key;
      map.fitBounds(L.latLngBounds([...track.stops.map(s => [s.latitude, s.longitude] as [number, number]), ...track.legs.flatMap(l => l.path)]), { padding: [36, 36], maxZoom: 17 });
    }
  }, [track]);

  const show = (i: number) => {
    const m = markers.current[i], map = mapRef.current;
    if (!m || !map) return;
    map.setView(m.getLatLng(), Math.max(map.getZoom(), 16));
    m.openPopup();
  };

  // رجوع الهاتف أو Escape يصغّر الخريطة أولاً
  useEffect(() => {
    if (!full) return;
    const back = (e: Event) => { if (!e.defaultPrevented) { e.preventDefault(); setFull(false); } };
    const esc = (e: KeyboardEvent) => { if (e.key === 'Escape') setFull(false); };
    window.addEventListener('before-navigate-back', back);
    window.addEventListener('keydown', esc);
    document.body.classList.add('rfs-map-fullscreen-lock');
    return () => {
      window.removeEventListener('before-navigate-back', back);
      window.removeEventListener('keydown', esc);
      document.body.classList.remove('rfs-map-fullscreen-lock');
    };
  }, [full]);

  const sum = useMemo(() => track && track.stops.length ? {
    names: track.stops.reduce((n, s) => n + s.items.length, 0),
    distance: track.legs.reduce((n, l) => n + l.distanceM, 0),
    gaps: track.legs.filter(l => !l.onStreet).length,
    from: track.stops[0].from, to: track.stops[track.stops.length - 1].to,
  } : null, [track]);

  return (
    <div className="rst">
      <div className="rst-bar">
        <button type="button" className="btn btn--secondary btn--sm" onClick={() => setDate(d => shiftDay(d, -1))}>اليوم السابق</button>
        <input type="date" className="form-input" aria-label="اليوم" value={date} max={today()} onChange={e => e.target.value && setDate(e.target.value)} />
        <button type="button" className="btn btn--secondary btn--sm" disabled={date >= today()} onClick={() => setDate(d => shiftDay(d, 1))}>اليوم التالي</button>
        {!!reps?.length && (
          <select className="form-input" aria-label="المندوب" value={active ?? ''} onChange={e => setRepId(Number(e.target.value))}>
            {reps.map(r => <option key={r.userId} value={r.userId}>{[r.name, r.company, r.province].filter(Boolean).join(' — ')} ({r.records})</option>)}
          </select>
        )}
      </div>

      {error && <div className="rst-msg rst-msg--bad" role="alert">{error} <button type="button" className="btn btn--secondary btn--sm" onClick={() => setTick(n => n + 1)}>إعادة المحاولة</button></div>}
      {!error && !reps && <div className="rst-msg">جارٍ التحميل…</div>}
      {!error && reps?.length === 0 && (
        <div className="rst-msg">لم يسجّل أي مندوب في هذا اليوم.{' '}
          {previous && <button type="button" className="btn btn--secondary btn--sm" onClick={() => setDate(previous)}>آخر يوم فيه تسجيل ({previous})</button>}
        </div>
      )}
      {!error && busy && !track && <div className="rst-msg">جارٍ حساب المسار…</div>}
      {sum && (
        <div className="rst-sum">
          <span>من <b>{clock(sum.from)}</b> إلى <b>{clock(sum.to)}</b></span>
          <span><b>{track!.stops.length}</b> وقفة</span>
          <span><b>{sum.names}</b> اسم</span>
          <span>حوالي <b>{km(sum.distance)}</b></span>
        </div>
      )}

      <div className={`rst-body ${full ? 'rst-body--full' : ''}`}>
        <div className="rst-map"><div ref={divRef} />
          <button type="button" className="rfs-map-tool-btn rst-full" title={full ? 'تصغير الخريطة' : 'تكبير الخريطة'} aria-label={full ? 'تصغير الخريطة' : 'تكبير الخريطة'} onClick={() => setFull(v => !v)}>{full ? '✕' : '⛶'}</button>
        </div>
        {!full && !!track?.stops.length && (
          <ol className="rst-stops">
            {track.stops.map((s, i) => (
              <li key={`${s.from}-${i}`}>
                <button type="button" onClick={() => show(i)}>
                  <i className={`rst-pin${i === 0 ? ' rst-pin--start' : i === track.stops.length - 1 ? ' rst-pin--end' : ''}`}>{i + 1}</i>
                  <span><b>{span(s)}</b> · {s.items[0]?.areaName}
                    <small>{s.items.map(x => `${icon(x)} ${x.name}`).join('، ')}</small>
                  </span>
                </button>
              </li>
            ))}
          </ol>
        )}
      </div>
      {sum && track!.stops.length > 1 && (
        <p className="rst-note">
          النقاط والأوقات حقيقية من التسجيل. الخط بينها هو أقرب طريق على الشوارع، وقد يكون المندوب سلك شارعاً آخر.
          {sum.gaps > 0 && ' الخط المتقطع: تعذّر حساب الشارع لهذا المقطع.'}
        </p>
      )}
    </div>
  );
}
