import { useEffect, useMemo, useRef, useState } from 'react';
import L from 'leaflet';
import 'leaflet/dist/leaflet.css';
import type { Entry } from '../pages/RepFieldSurveyPage';
import type { SurveyAreaRow } from './SurveyAreaGroupModal';
import { areaKey, compareAreaNames } from '../lib/areaTree';

// ════════════════════════════════════════════════════════════════════════════
// SurveyAreaPlacesModal — أسماء منطقة واحدة (أطباء/صيدليات) ومواقعها على الخريطة،
// مع منطقة ثانية للمقارنة: هل الاسمان لنفس المكان؟ قبل دمجهما.
// المركز = وسيط الإحداثيات لا متوسطها، فسجل واحد بموقع خاطئ لا يزيحه.
// ════════════════════════════════════════════════════════════════════════════

// نفس ألوان ClientsMap المُتحقَّق من تمييزها: المنطقة المفتوحة / المقارَنة / ما حولهما
const COLOR_MAIN = '#2a78d6';
const COLOR_OTHER = '#eb6834';
const COLOR_REST = '#8a94a6';

type Point = [number, number];
interface Props {
  title: string;
  /** مفاتيح المناطق المفتوحة: واحدة، أو الرئيسية وكل فرعياتها */
  keys: string[];
  entries: Entry[];
  areas: SurveyAreaRow[];
  canMerge: boolean;
  busy: boolean;
  /** نافذة فوق هذه مفتوحة: Escape لها لا لهذه */
  covered: boolean;
  onMerge: (from: string, to: string) => void;
  onDetails: (e: Entry) => void;
  /** مكانها في مناطق التطبيق + فتح نافذة الربط (لحسابات المكتب) */
  place: string;
  onLink?: () => void;
  onClose: () => void;
}

const keyOf = (e: Entry) => areaKey(e.areaName) || e.areaName.trim();
const median = (v: number[]) => { const s = [...v].sort((a, b) => a - b); return s[s.length >> 1]; };
const centerOf = (list: Entry[]): Point | null => (list.length ? [median(list.map(e => e.latitude)), median(list.map(e => e.longitude))] : null);
const metres = (a: Point, b: Point) => {
  const r = Math.PI / 180;
  return Math.hypot((a[0] - b[0]) * 111320, (a[1] - b[1]) * 111320 * Math.cos(a[0] * r));
};
const dist = (m: number) => (m < 1000 ? `${Math.round(m / 10) * 10} م` : `${(m / 1000).toFixed(1)} كم`);
const isFar = (e: Entry, c: Point | null, limit: number) => !!c && metres([e.latitude, e.longitude], c) > limit;
/** حد «بعيد عن بقية المنطقة»: أربعة أضعاف البعد المعتاد عن المركز، ولا يقل عن 3 كم */
const farLimit = (list: Entry[], c: Point | null) => (c ? Math.max(3000, 4 * median(list.map(e => metres([e.latitude, e.longitude], c)))) : Infinity);

function tip(lines: string[]) {
  const d = document.createElement('div');
  d.dir = 'rtl';
  lines.filter(Boolean).forEach((t, i) => { const p = document.createElement(i ? 'div' : 'b'); p.textContent = t; d.append(p); });
  return d;
}

export default function SurveyAreaPlacesModal({ title, keys, entries, areas, canMerge, busy, covered, onMerge, onDetails, place, onLink, onClose }: Props) {
  const div = useRef<HTMLDivElement>(null);
  const map = useRef<L.Map | null>(null);
  const layer = useRef<L.LayerGroup | null>(null);
  const marks = useRef(new Map<number, L.CircleMarker>());
  const [otherKey, setOtherKey] = useState('');
  const [otherText, setOtherText] = useState('');
  const [showRest, setShowRest] = useState(false);
  const [kind, setKind] = useState<'all' | Entry['kind']>('all');
  const [search, setSearch] = useState('');
  const [active, setActive] = useState<number | null>(null);

  const compare = (key: string) => {
    setOtherKey(key); setActive(null);
    setOtherText(areas.find(a => a.key === key)?.area ?? '');
  };

  const byArea = useMemo(() => {
    const m = new Map<string, Entry[]>();
    for (const e of entries) { const k = keyOf(e); const l = m.get(k); if (l) l.push(e); else m.set(k, [e]); }
    return m;
  }, [entries]);
  const main = useMemo(() => keys.flatMap(k => byArea.get(k) ?? []), [keys, byArea]);
  const other = useMemo(() => byArea.get(otherKey) ?? [], [byArea, otherKey]);
  const mainCenter = useMemo(() => centerOf(main), [main]);
  const otherCenter = useMemo(() => centerOf(other), [other]);
  const mainFar = useMemo(() => farLimit(main, mainCenter), [main, mainCenter]);
  const otherFar = useMemo(() => farLimit(other, otherCenter), [other, otherCenter]);
  const farCount = main.filter(e => isFar(e, mainCenter, mainFar)).length;
  const near = useMemo(() => {
    if (!mainCenter) return [];
    return areas.filter(a => !keys.includes(a.key) && byArea.has(a.key))
      .map(a => ({ ...a, center: centerOf(byArea.get(a.key)!)! }))
      .map(a => ({ ...a, m: metres(mainCenter, a.center) }))
      .sort((a, b) => a.m - b.m).slice(0, 6);
  }, [areas, byArea, keys, mainCenter]);
  const otherArea = areas.find(a => a.key === otherKey) ?? null;
  const choices = useMemo(() => areas.filter(a => !keys.includes(a.key)).map(a => a.area).sort(compareAreaNames), [areas, keys]);

  const q = areaKey(search);
  const groups = [{ name: title, color: COLOR_MAIN, list: main, center: mainCenter, far: mainFar },
    ...(otherArea ? [{ name: otherArea.area, color: COLOR_OTHER, list: other, center: otherCenter, far: otherFar }] : [])]
    .map(g => ({ ...g, rows: g.list.filter(e => (kind === 'all' || e.kind === kind) && (!q || areaKey(e.name).includes(q))).sort((a, b) => compareAreaNames(a.name, b.name)) }));
  const hasDoctors = main.some(e => e.kind === 'doctor') || other.some(e => e.kind === 'doctor');

  useEffect(() => {
    if (covered) return;
    const f = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', f);
    return () => window.removeEventListener('keydown', f);
  }, [covered, onClose]);

  useEffect(() => {
    const m = L.map(div.current!, { preferCanvas: true }).setView([33.3152, 44.3661], 11);
    L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', { maxZoom: 19, attribution: '© OpenStreetMap' }).addTo(m);
    layer.current = L.layerGroup().addTo(m);
    map.current = m;
    const ro = new ResizeObserver(() => m.invalidateSize());
    ro.observe(div.current!);
    return () => { ro.disconnect(); m.remove(); map.current = null; };
  }, []);

  useEffect(() => {
    const g = layer.current!;
    g.clearLayers(); marks.current.clear();
    const draw = (e: Entry, color: string, r: number) => L.circleMarker([e.latitude, e.longitude], {
      radius: r, weight: 1.5, color: '#fff', fillColor: color, fillOpacity: 0.95,
    }).bindTooltip(tip([e.name, `${e.kind === 'doctor' ? 'طبيب' : 'صيدلية'} — ${e.areaName}`])).addTo(g);
    if (showRest) for (const [k, list] of byArea) {
      if (k === otherKey || keys.includes(k)) continue;
      for (const e of list) if (kind === 'all' || e.kind === kind) draw(e, COLOR_REST, 4).on('click', () => compare(k));
    }
    for (const [list, color] of [[other, COLOR_OTHER], [main, COLOR_MAIN]] as const) for (const e of list) {
      if (kind !== 'all' && e.kind !== kind) continue;
      marks.current.set(e.id, draw(e, color, 7).on('click', () => setActive(e.id)));
    }
    for (const [c, name] of [[mainCenter, title], [otherCenter, otherArea?.area]] as const) {
      if (c && name) L.tooltip({ permanent: true, direction: 'top', className: 'rfs-place-label' }).setLatLng(c).setContent(tip([name])).addTo(g);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [main, other, showRest, kind, byArea]);

  // السجل البعيد لا يُدخل في الإطار، وإلا صغّرت نقطة خاطئة واحدة المنطقة كلها
  const fit = () => {
    const pts = [...main.filter(e => !isFar(e, mainCenter, mainFar)), ...other.filter(e => !isFar(e, otherCenter, otherFar))].map(e => [e.latitude, e.longitude] as Point);
    if (pts.length) map.current?.fitBounds(L.latLngBounds(pts), { padding: [36, 36], maxZoom: 16 });
  };
  useEffect(fit, [main, other]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (active == null) return;
    document.getElementById(`rfs-place-${active}`)?.scrollIntoView({ block: 'nearest' });
    const mk = marks.current.get(active);
    if (!mk) return;
    mk.setStyle({ color: '#0f1e35', weight: 3 }).bringToFront();
    mk.openTooltip();
    return () => { mk.setStyle({ color: '#fff', weight: 1.5 }); mk.closeTooltip(); };
  }, [active, main, other, showRest, kind, byArea]);

  const show = (e: Entry) => {
    setActive(e.id);
    map.current?.setView([e.latitude, e.longitude], Math.max(map.current.getZoom(), 16));
    if (window.innerWidth <= 768) div.current?.scrollIntoView({ block: 'nearest' });
  };
  const count = (l: Entry[]) => {
    const d = l.filter(e => e.kind === 'doctor').length;
    return [d && `${d} طبيب`, l.length - d && `${l.length - d} صيدلية`].filter(Boolean).join(' · ') || 'لا سجلات';
  };

  return (
    <div className="modal-overlay rfs-modal-overlay" onClick={() => !busy && onClose()}>
      <div className="modal rfs-modal rfs-places-modal" role="dialog" aria-label={`أسماء ومواقع ${title}`} onClick={e => e.stopPropagation()}>
        <div className="modal-header">
          <h2>📍 {title} <small className="rfs-muted">{count(main)}</small></h2>
          {onLink && <button type="button" className={`rfs-link-tag${place ? '' : ' is-off'}`} style={{ marginInline: 'auto 10px', flexShrink: 0 }} disabled={busy} onClick={onLink}>🔗 {place || 'غير مربوطة'}</button>}
          <button className="modal-close" onClick={onClose} disabled={busy} aria-label="إغلاق">✕</button>
        </div>
        <div className="modal-body">
          <div className="rfs-places-bar">
            <label htmlFor="rfs-cmp">قارن مع:</label>
            <input id="rfs-cmp" className="form-input" list="rfs-cmp-list" value={otherText} placeholder="اكتب اسم منطقة"
              onChange={e => {
                const v = e.target.value, k = areaKey(v);
                setOtherText(v); setActive(null);
                setOtherKey(k && !keys.includes(k) && byArea.has(k) ? k : '');
              }} />
            <datalist id="rfs-cmp-list">{choices.map(n => <option key={n} value={n} />)}</datalist>
            {otherArea && <button type="button" className="btn btn--secondary btn--sm" onClick={() => compare('')}>إلغاء المقارنة</button>}
            <label className="rfs-places-check"><input type="checkbox" checked={showRest} onChange={e => setShowRest(e.target.checked)} /> إظهار بقية المناطق</label>
          </div>
          {near.length > 0 && (
            <div className="rfs-places-near">
              <span className="rfs-muted">الأقرب إليها:</span>
              {near.map(a => (
                <button key={a.key} type="button" className={`btn btn--sm ${a.key === otherKey ? 'btn--primary' : 'btn--secondary'}`} aria-pressed={a.key === otherKey}
                  onClick={() => compare(a.key === otherKey ? '' : a.key)}>{a.area} · {dist(a.m)}</button>
              ))}
            </div>
          )}
          {otherArea && mainCenter && otherCenter && (
            <div className="rfs-places-compare">
              <span><i style={{ background: COLOR_MAIN }} />{title} ({main.length})</span>
              <span><i style={{ background: COLOR_OTHER }} />{otherArea.area} ({other.length})</span>
              <b>بين مركزيهما {dist(metres(mainCenter, otherCenter))}</b>
              {canMerge && keys.length === 1 && (
                <span className="rfs-places-merge">
                  <button type="button" className="btn btn--primary btn--sm" disabled={busy} onClick={() => onMerge(title, otherArea.area)}>دمج «{title}» في «{otherArea.area}»</button>
                  <button type="button" className="btn btn--secondary btn--sm" disabled={busy} onClick={() => onMerge(otherArea.area, title)}>دمج «{otherArea.area}» في «{title}»</button>
                </span>
              )}
            </div>
          )}
          <div className="rfs-places">
            <div className="rfs-places-map-wrap">
              <div className="rfs-places-map" ref={div} />
              <div className="rfs-places-foot rfs-muted">
                <button type="button" className="btn btn--secondary btn--sm" onClick={fit}>إظهار الكل</button>
                {farCount > 0 && <span>{farCount} سجل بعيد عن بقية «{title}» — قد يكون موقعه أو منطقته خطأ.</span>}
                {showRest && <span>اضغط أي نقطة رمادية لمقارنة منطقتها.</span>}
              </div>
            </div>
            <div className="rfs-places-list">
              <input className="form-input" value={search} onChange={e => setSearch(e.target.value)} placeholder="ابحث باسم الطبيب أو الصيدلية" aria-label="بحث في الأسماء" />
              {hasDoctors && (
                <div className="rfs-places-kinds">
                  {([['all', 'الكل'], ['doctor', 'أطباء'], ['pharmacy', 'صيدليات']] as const).map(([k, label]) => (
                    <button key={k} type="button" className={`btn btn--sm ${kind === k ? 'btn--primary' : 'btn--secondary'}`} aria-pressed={kind === k} onClick={() => { setKind(k); setActive(null); }}>{label}</button>
                  ))}
                </div>
              )}
              <div className="rfs-places-rows">
                {groups.map(g => (
                  <div key={g.color}>
                    {otherArea && <div className="rfs-places-group"><i style={{ background: g.color }} />{g.name} ({g.rows.length})</div>}
                    {g.rows.map(e => (
                      <div key={e.id} id={`rfs-place-${e.id}`} className={`rfs-place${active === e.id ? ' is-on' : ''}`}>
                        <button type="button" className="rfs-place-main" onClick={() => show(e)}>
                          <span>{e.kind === 'doctor' ? '🩺' : '💊'} {e.name}</span>
                          <small>
                            {[e.specialty, keys.length > 1 && g.color === COLOR_MAIN && e.areaName, e.repName, e.closedReason].filter(Boolean).join(' · ')}
                            {isFar(e, g.center, g.far) && <em> · بعيد {dist(metres([e.latitude, e.longitude], g.center!))}</em>}
                          </small>
                        </button>
                        <button type="button" className="rfs-place-more" onClick={() => onDetails(e)}>تفاصيل</button>
                      </div>
                    ))}
                    {g.rows.length === 0 && <div className="rfs-muted" style={{ padding: 10 }}>لا توجد أسماء مطابقة.</div>}
                  </div>
                ))}
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
