import { useEffect, useRef } from 'react';
import L from 'leaflet';
import 'leaflet/dist/leaflet.css';

// ════════════════════════════════════════════════════════════════════════════
// SurveyLocationPreview — خريطة صغيرة تعرض الموقع المسجَّل لطبيب/صيدلية قبل
// تأكيده أو تصحيحه، ومعه موقعي الحالي (إن حُدِّد) وخط بينهما للمقارنة.
// ════════════════════════════════════════════════════════════════════════════

interface Props {
  latitude: number;
  longitude: number;
  label: string;
  kind: 'doctor' | 'pharmacy';
  me?: { latitude: number; longitude: number } | null;
  /** وضع «تصحيح الموقع»: موقعي الحالي = الموقع الجديد الذي سيحلّ محل القديم */
  correcting?: boolean;
}

// نفس الشكل «الرسمي» لخريطة السيرفي: Esri Light Gray + الطرق السريعة من
// public/data/iq-highways.json (تُجلب مرة واحدة وتُخزَّن للجلسة)
let highwaysCache: Promise<[number, number][][]> | null = null;
const loadHighways = () => (highwaysCache ??= fetch('/data/iq-highways.json')
  .then(r => (r.ok ? r.json() : Promise.reject(new Error(String(r.status)))))
  .then((d: { h: [number, number][][] }) => d.h)
  .catch(() => { highwaysCache = null; return []; }));

const pin = (color: string, glyph: string) => L.divIcon({
  className: '',
  html: `<div style="position:relative;width:34px;height:34px;">
    <div style="position:absolute;inset:0;background:${color};width:25px;height:25px;border-radius:50% 50% 50% 0;
      transform:rotate(-45deg);margin:0 auto;box-shadow:0 3px 8px rgba(15,30,53,.35);border:2px solid #fff;"></div>
    <div style="position:absolute;inset:0;display:flex;align-items:center;justify-content:center;font-size:14px;transform:translateY(-15%);">${glyph}</div>
  </div>`,
  iconSize: [34, 34],
  iconAnchor: [17, 31],
  popupAnchor: [0, -27],
});

const meIcon = L.divIcon({
  className: '',
  html: '<div style="width:18px;height:18px;border-radius:50%;background:#1baf7a;border:3px solid #fff;box-shadow:0 2px 6px rgba(0,0,0,.4);"></div>',
  iconSize: [18, 18],
  iconAnchor: [9, 9],
});
const NEW_COLOR = '#1baf7a';
const OLD_COLOR_DOCTOR = '#2a78d6';
const OLD_COLOR_PHARMACY = '#eb6834';

export default function SurveyLocationPreview({ latitude, longitude, label, kind, me, correcting = false }: Props) {
  const divRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!divRef.current) return;
    const map = L.map(divRef.current, { fadeAnimation: false, attributionControl: true });
    if (map.attributionControl) map.attributionControl.setPrefix(false);
    L.tileLayer('https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/World_Light_Gray_Base/MapServer/tile/{z}/{y}/{x}', {
      attribution: 'Tiles &copy; Esri',
      className: 'rfs-tiles-formal',
      maxNativeZoom: 16,
      maxZoom: 19,
    }).addTo(map);
    const roadsPane = map.createPane('rfs-prev-roads');
    roadsPane.style.zIndex = '350';
    roadsPane.style.pointerEvents = 'none';
    let alive = true;
    loadHighways().then(lines => {
      if (!alive || !lines.length) return;
      const renderer = L.canvas({ pane: 'rfs-prev-roads', padding: 0.5 });
      const opts = { renderer, interactive: false, smoothFactor: 1.5, lineCap: 'round' as const, lineJoin: 'round' as const };
      lines.forEach(line => L.polyline(line, { ...opts, color: '#c4c8ce', weight: 6 }).addTo(map));
      lines.forEach(line => L.polyline(line, { ...opts, color: '#ffffff', weight: 4 }).addTo(map));
    });
    const safe = label.replace(/[<>&]/g, '');
    const recPin = L.marker([latitude, longitude], { icon: pin(kind === 'doctor' ? OLD_COLOR_DOCTOR : OLD_COLOR_PHARMACY, kind === 'doctor' ? '🩺' : '💊') })
      .addTo(map)
      .bindPopup(correcting ? `الموقع القديم: ${safe}` : `الموقع المسجَّل: ${safe}`);
    if (me) {
      L.marker([me.latitude, me.longitude], { icon: correcting ? pin(NEW_COLOR, '📍') : meIcon, zIndexOffset: 1000 })
        .addTo(map)
        .bindPopup(correcting ? 'الموقع الجديد (موقعك الحالي)' : 'موقعي الحالي');
      L.polyline([[latitude, longitude], [me.latitude, me.longitude]], { color: '#9bb0c9', weight: 3, dashArray: '6 6' }).addTo(map);
      map.fitBounds(L.latLngBounds([[latitude, longitude], [me.latitude, me.longitude]]), { padding: [36, 36], maxZoom: 17 });
    } else {
      map.setView([latitude, longitude], 17);
    }
    recPin.openPopup();
    // الحاوية قد تُعرض بعد لحظة من الإنشاء — نعيد حساب الحجم حتى لا تظهر بلاطات ناقصة
    const t = window.setTimeout(() => map.invalidateSize(), 150);
    return () => { alive = false; window.clearTimeout(t); map.remove(); };
  }, [latitude, longitude, label, kind, me?.latitude, me?.longitude, correcting]); // eslint-disable-line react-hooks/exhaustive-deps

  const dot = (c: string) => <span style={{ display: 'inline-block', width: 10, height: 10, borderRadius: '50%', background: c, marginInlineEnd: 4 }} />;
  return (
    <div style={{ margin: '8px 0' }}>
      <div ref={divRef} className="rfs-loc-preview" style={{ height: 260, borderRadius: 10, overflow: 'hidden', border: '1px solid #dbe3ef' }} />
      <div className="rfs-muted" style={{ display: 'flex', gap: 14, flexWrap: 'wrap', marginTop: 4, fontSize: 12.5 }}>
        <span>{dot(kind === 'doctor' ? OLD_COLOR_DOCTOR : OLD_COLOR_PHARMACY)}{correcting ? 'الموقع القديم' : 'الموقع المسجَّل'}</span>
        {me && <span>{dot(NEW_COLOR)}{correcting ? 'الموقع الجديد (موقعك الحالي)' : 'موقعك الحالي'}</span>}
      </div>
    </div>
  );
}
