/** خريطة داخل التطبيق لمواقع الأسماء. البعد يُكتب لاسمين فقط: قائمة كل الأزواج أُلغيت بطلب المستخدم. */
import { useEffect, useRef, useState } from 'react';
import L from 'leaflet';
import 'leaflet/dist/leaflet.css';
import type { Entry } from '../pages/RepFieldSurveyPage';
import { fmtMeters, metersBetween } from '../lib/surveyFormat';

const COLORS = ['#2a78d6', '#eb6834', '#1baf7a', '#8b5cf6', '#c026d3', '#64748b'];
const colorOf = (i: number) => COLORS[Math.min(i, COLORS.length - 1)];

function textBox(title: string, sub = '') {
  const d = document.createElement('div');
  d.dir = 'rtl';
  const b = document.createElement('b');
  b.textContent = title;
  d.append(b);
  if (sub) { const s = document.createElement('div'); s.textContent = sub; d.append(s); }
  return d;
}

function PointsMap({ entries }: { entries: Entry[] }) {
  const div = useRef<HTMLDivElement>(null);
  const key = entries.map(e => `${e.id}:${e.latitude},${e.longitude}:${e.name}`).join('|');
  useEffect(() => {
    const map = L.map(div.current!);
    L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', { maxNativeZoom: 19, maxZoom: 21, attribution: '© OpenStreetMap' }).addTo(map);
    const at = (e: Entry): L.LatLngTuple => [e.latitude, e.longitude];
    const bounds = L.latLngBounds(entries.map(at));
    // الإطار قبل الأسماء: موضع التسمية يُحسب من موضع الخريطة
    const fit = () => map.fitBounds(bounds, { padding: [110, 60], maxZoom: 19, animate: false });
    fit();
    if (entries.length <= 4) entries.forEach((a, i) => entries.slice(i + 1).forEach(b => {
      const line = L.polyline([at(a), at(b)], { color: '#475569', weight: 2, dashArray: '5 5', interactive: false }).addTo(map);
      // نقطتان متقاربتان: الرقم يغطيهما، وهو مكتوب فوق الخريطة
      if (entries.length === 2 && map.latLngToContainerPoint(at(a)).distanceTo(map.latLngToContainerPoint(at(b))) > 110) line.bindTooltip(textBox(fmtMeters(metersBetween(a, b))), { permanent: true, direction: 'center', className: 'rfs-dist-m' });
    }));
    // التسمية إلى خارج النقاط: الأبعد شرقاً يمينها، والأبعد غرباً يسارها، وما بينهما فوق وتحت
    const east = entries.map((_, i) => i).sort((a, b) => entries[b].longitude - entries[a].longitude);
    entries.forEach((e, i) => {
      const r = east.indexOf(i), side = r === 0 ? 'right' : r === entries.length - 1 ? 'left' : r === 1 ? 'top' : 'bottom';
      const icon = L.divIcon({ className: '', iconSize: [26, 26], iconAnchor: [13, 13], html: `<div class="rfs-dist-pin" style="background:${colorOf(i)}">${i + 1}</div>` });
      const label = textBox(e.name, [e.areaName, e.repName].filter(Boolean).join(' · '));
      L.marker(at(e), { icon, keyboard: false }).addTo(map)
        .bindTooltip(label, { permanent: entries.length <= 4, direction: side, offset: { right: [14, 0], left: [-14, 0], top: [0, -14], bottom: [0, 14] }[side] as L.PointTuple });
    });
    const ro = new ResizeObserver(() => { map.invalidateSize({ animate: false }); fit(); });
    ro.observe(div.current!);
    return () => { ro.disconnect(); map.remove(); };
  }, [key]); // eslint-disable-line react-hooks/exhaustive-deps
  return <div ref={div} className="rfs-dist-map" role="region" aria-label="خريطة المواقع" />;
}

export default function SurveyDistances({ entries, label = 'البعد بين الاسمين', mapOnly = false }: { entries: Entry[]; label?: string; mapOnly?: boolean }) {
  const [open, setOpen] = useState(false);
  if (entries.length < 2) return null;
  return (
    <div className="rfs-dist">
      <div className="rfs-dist-head">
        {!mapOnly && entries.length === 2 && <b>{label}: {fmtMeters(metersBetween(entries[0], entries[1]))}</b>}
        <button type="button" className="btn btn--secondary btn--sm" aria-expanded={open} onClick={() => setOpen(o => !o)}>🗺️ {open ? 'إخفاء الخريطة' : 'عرض على الخريطة'}</button>
      </div>
      {open && <PointsMap entries={entries} />}
    </div>
  );
}
