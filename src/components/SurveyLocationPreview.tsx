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
}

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

export default function SurveyLocationPreview({ latitude, longitude, label, kind, me }: Props) {
  const divRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!divRef.current) return;
    const map = L.map(divRef.current, { fadeAnimation: false, attributionControl: true });
    if (map.attributionControl) map.attributionControl.setPrefix(false);
    L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
      attribution: '© OpenStreetMap',
      maxZoom: 19,
    }).addTo(map);
    const recPin = L.marker([latitude, longitude], { icon: pin(kind === 'doctor' ? '#2a78d6' : '#eb6834', kind === 'doctor' ? '🩺' : '💊') })
      .addTo(map)
      .bindPopup(`الموقع المسجَّل: ${label.replace(/[<>&]/g, '')}`);
    if (me) {
      L.marker([me.latitude, me.longitude], { icon: meIcon, zIndexOffset: 1000 }).addTo(map).bindPopup('موقعي الحالي');
      L.polyline([[latitude, longitude], [me.latitude, me.longitude]], { color: '#9bb0c9', weight: 3, dashArray: '6 6' }).addTo(map);
      map.fitBounds(L.latLngBounds([[latitude, longitude], [me.latitude, me.longitude]]), { padding: [36, 36], maxZoom: 17 });
    } else {
      map.setView([latitude, longitude], 17);
    }
    recPin.openPopup();
    // الحاوية قد تُعرض بعد لحظة من الإنشاء — نعيد حساب الحجم حتى لا تظهر بلاطات ناقصة
    const t = window.setTimeout(() => map.invalidateSize(), 150);
    return () => { window.clearTimeout(t); map.remove(); };
  }, [latitude, longitude, label, kind, me?.latitude, me?.longitude]); // eslint-disable-line react-hooks/exhaustive-deps

  return <div ref={divRef} className="rfs-loc-preview" style={{ height: 240, borderRadius: 10, overflow: 'hidden', margin: '8px 0', border: '1px solid #dbe3ef' }} />;
}
