// ════════════════════════════════════════════════════════════════════════════
// survey-track.logic.js — محطات المندوب في يوم واحد من تسجيلات السيرفي (دوال نقية).
// ════════════════════════════════════════════════════════════════════════════
import { distanceMeters } from '../../lib/geo.js';

const STOP_RADIUS_M = 40;  // تسجيلات متتالية ضمن هذا البعد = وقفة واحدة (خطأ GPS المقبول 50م)
const WALK_MAX_M = 600;    // أقصر من هذا بين وقفتين = مشياً، فلا يدور الخط حول اتجاهات السيارات
const DAY_MS = 86_400_000;

const time = (v) => new Date(v).getTime();
const coordKey = (p) => `${p.latitude},${p.longitude}`;
const valid = (p) => p && Number.isFinite(p.latitude) && Number.isFinite(p.longitude);

/** 'YYYY-MM-DD' بتوقيت بغداد → { date, start, end }؛ غير الصالح = اليوم. */
export function parseDay(value, now = new Date()) {
  const today = baghdadDate(now);
  let start = /^\d{4}-\d{2}-\d{2}$/.test(String(value ?? '')) ? new Date(`${value}T00:00:00+03:00`) : null;
  if (!start || Number.isNaN(start.getTime()) || baghdadDate(start) !== value) start = new Date(`${today}T00:00:00+03:00`);
  return { date: baghdadDate(start), start, end: new Date(start.getTime() + DAY_MS) };
}
export const baghdadDate = (d) => new Date(new Date(d).getTime() + 3 * 3600_000).toISOString().slice(0, 10);

/**
 * موقع كل سجل لحظة تسجيله: موقعه قد يكون صُحّح لاحقاً (تأكيد مندوب آخر أو دمج)، والمسار
 * يحتاج أين وقف المندوب وقتها. moves = [{ entryId, at, from }] — الأقدم هو الأصل.
 */
export function originalPlaces(entries, moves) {
  const first = new Map();
  for (const m of moves) {
    if (!valid(m.from)) continue;
    const had = first.get(m.entryId);
    if (!had || time(m.at) < time(had.at)) first.set(m.entryId, m);
  }
  return entries.map(e => {
    const from = first.get(e.id)?.from;
    if (!from || coordKey(from) === coordKey(e)) return e;
    return { ...e, latitude: from.latitude, longitude: from.longitude, accuracy: from.accuracy ?? null, movedTo: coordKey(e) };
  });
}

/**
 * نقاط اليوم مرتبة بالوقت.
 * entries = كل سجلات المندوب حتى نهاية اليوم. السجل الذي يحمل إحداثيات سجل أقدم حرفياً
 * أُنشئ منه (صيدلية قريبة من طبيب أو العكس، وقد يضيفها موظف المكتب بعد أيام) ولم يقف
 * المندوب عنده من جديد: اسمه يُضم لنقطة الأصل إن كانت في اليوم نفسه، وإلا يُترك.
 */
export function dayPoints({ entries, confirmations, start, end }) {
  const inDay = (at) => time(at) >= start.getTime() && time(at) < end.getTime();
  // موقع مصحَّح لسجل آخر: ما أُنشئ منه يحمل الموقع المصحَّح لا مكان وقوف المندوب
  const corrected = new Set(entries.map(e => e.movedTo).filter(Boolean));
  const byPlace = new Map();
  for (const e of entries.filter(e => valid(e) && !corrected.has(coordKey(e))).sort((a, b) => time(a.createdAt) - time(b.createdAt))) {
    const k = coordKey(e);
    const item = { kind: e.kind, name: e.name, areaName: e.areaName, source: 'new' };
    const p = byPlace.get(k);
    if (!p) byPlace.set(k, { at: new Date(e.createdAt), latitude: e.latitude, longitude: e.longitude, accuracy: e.accuracy ?? null, items: [item] });
    else if (baghdadDate(p.at) === baghdadDate(e.createdAt)) p.items.push(item);
  }
  const points = [...byPlace.values()].filter(p => inDay(p.at));
  for (const c of confirmations) {
    if (!valid(c) || !inDay(c.createdAt)) continue;
    points.push({
      at: new Date(c.createdAt), latitude: c.latitude, longitude: c.longitude, accuracy: c.accuracy ?? null,
      items: [{ kind: c.kind, name: c.entryName, areaName: c.areaName, source: c.source }],
    });
  }
  return points.sort((a, b) => a.at - b.at);
}

/** التسجيلات المتتالية في المكان نفسه = وقفة واحدة؛ الرجوع لمكان سابق وقفة جديدة. */
export function groupStops(points) {
  const stops = [];
  for (const p of points) {
    const last = stops[stops.length - 1];
    if (last && distanceMeters(last.anchor.latitude, last.anchor.longitude, p.latitude, p.longitude) <= STOP_RADIUS_M) {
      last.to = p.at;
      last.items.push(...p.items);
      // أدق قراءة هي موقع الوقفة؛ المقارنة تبقى بأول نقطة حتى لا تنزلق الوقفة مع الشارع
      if (p.accuracy != null && (last.accuracy == null || p.accuracy < last.accuracy)) {
        Object.assign(last, { latitude: p.latitude, longitude: p.longitude, accuracy: p.accuracy });
      }
    } else {
      stops.push({ anchor: p, latitude: p.latitude, longitude: p.longitude, accuracy: p.accuracy, from: p.at, to: p.at, items: [...p.items] });
    }
  }
  return stops.map(({ anchor, ...s }) => s);
}

export function legsOf(stops) {
  return stops.slice(1).map((b, i) => {
    const a = stops[i];
    const straightM = distanceMeters(a.latitude, a.longitude, b.latitude, b.longitude) ?? 0;
    return { a: [a.latitude, a.longitude], b: [b.latitude, b.longitude], straightM, mode: straightM < WALK_MAX_M ? 'foot' : 'car' };
  });
}
