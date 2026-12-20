/**
 * «الأحدث يُعتمد»: القيم النهائية لعدة سجلات هي لطبيب أو صيدلية واحدة (حساب صِرف بلا قاعدة بيانات).
 *   الموقع والهاتف والاختصاص والصورة ← الأحدث. الملاحظات ← كلها بلا تكرار، الأحدث أولاً.
 *   الاسم ← الأكمل. المنطقة ← منطقة الموقع المعتمد، أو فرعيتها إن كتبها أحدهم.
 * تاريخ كل حقل في RepFieldSurveyEntry.fieldDates (يُكتب عند كل تعديل)، وإلا فتاريخ إنشاء السجل.
 */
import { distanceMeters } from '../../lib/geo.js';

export const NOTES_MAX = 1000;
export const DATED_FIELDS = ['name', 'areaName', 'notes', 'specialty', 'className', 'phone', 'photoUrl', 'location'];

const filled = (v) => v != null && String(v).trim() !== '';
/** وقت آخر تغيير للحقل (ms) */
export const fieldAt = (r, f) => Date.parse(r.fieldDates?.[f] ?? '') || new Date(r.createdAt).getTime();
const newestBy = (rows, f) => [...rows].sort((a, b) => fieldAt(b, f) - fieldAt(a, f) || b.id - a.id);

const latinDigits = (s) => String(s ?? '').replace(/[٠-٩]/g, d => '٠١٢٣٤٥٦٧٨٩'.indexOf(d)).replace(/[۰-۹]/g, d => '۰۱۲۳۴۵۶۷۸۹'.indexOf(d));
export const phoneKey = (p) => latinDigits(p).replace(/\D/g, '').slice(-10);
/** كل الأرقام الواردة في نص (هواتف، ساعات…) */
export const numbersIn = (s) => latinDigits(s).match(/\d+/g) ?? [];
/** كل ما يشبه هاتفاً في نص، ولو كُتب بفواصل */
const phonesIn = (s) => (latinDigits(s).match(/\+?\d[\d\s-]{6,}\d/g) ?? []).map(phoneKey).filter(k => k.length >= 7);
const noteKey = (s) => latinDigits(s).replace(/[ً-ْـ]/g, '').replace(/[أإآ]/g, 'ا').replace(/ة/g, 'ه').replace(/ى/g, 'ي').replace(/[^\p{L}\d]+/gu, ' ').trim();

/** أجزاء الملاحظات المختلفة، الأحدث أولاً؛ ما يرد بنصه داخل غيره يسقط */
export function noteParts(rows) {
  const out = [];
  for (const r of newestBy(rows.filter(x => filled(x.notes)), 'notes')) {
    // ملاحظات دُمجت سابقاً تُفكّ فلا يتكرر جزء منها
    for (const text of String(r.notes).split(/\s+·\s+|\n+/).map(s => s.trim()).filter(Boolean)) {
      const key = noteKey(text);
      if (!key) continue;
      if (out.some(o => ` ${o.key} `.includes(` ${key} `))) continue;
      const inside = out.findIndex(o => ` ${key} `.includes(` ${o.key} `));
      if (inside >= 0) out[inside] = { ...out[inside], text, key };
      else out.push({ text, key, at: fieldAt(r, 'notes') });
    }
  }
  return out.map(({ text, at }) => ({ text, at }));
}

/** أرقام الهواتف المختلفة، الأحدث أولاً */
export function phonesOf(rows) {
  const seen = new Map();
  for (const r of newestBy(rows.filter(x => filled(x.phone)), 'phone')) if (!seen.has(phoneKey(r.phone))) seen.set(phoneKey(r.phone), r.phone);
  return [...seen.values()];
}

/** الهواتف التي لا يتسع لها حقل الهاتف تُكتب في الملاحظات، فلا يضيع رقم */
export function withOtherPhones(notes, phones) {
  const have = new Set(phonesIn(notes));
  const extra = phones.slice(1).filter(p => !have.has(phoneKey(p)));
  const tail = extra.length ? `هاتف آخر: ${extra.join('، ')}` : '';
  const room = NOTES_MAX - (tail ? tail.length + 3 : 0);
  return [String(notes ?? '').trim().slice(0, room), tail].filter(Boolean).join(' · ') || null;
}

const words = (s) => String(s).trim().split(/\s+/).length;
const marks = (s) => (String(s).match(/[أإآةىؤئء]/g) ?? []).length; // «فاطمة» أصح من «فاطمه»
function bestName(rows) {
  const uses = new Map();
  for (const r of rows) uses.set(r.name, (uses.get(r.name) ?? 0) + 1);
  const arabic = (r) => (/[؀-ۿ]/.test(r.name) ? 1 : 0);
  const edited = (r) => Date.parse(r.fieldDates?.name ?? '') || 0;
  return [...rows].sort((a, b) => arabic(b) - arabic(a) || words(b.name) - words(a.name) || edited(b) - edited(a)
    || uses.get(b.name) - uses.get(a.name) || marks(b.name) - marks(a.name) || b.id - a.id)[0];
}

/**
 * @param rows السجلات (نوع واحد)
 * @param links areaLinksFor: اسم المنطقة ← { name, parent }
 * @param borrowed ids صيدليات كُتبت مع طبيب فأخذت موقعه هو: لا يغلب موقعها موقعاً سُجّل عند الصيدلية نفسها
 */
export function resolveLatest(rows, { links = {}, borrowed = new Set() } = {}) {
  const own = rows.filter(r => !borrowed.has(r.id));
  const place = newestBy(own.length ? own : rows, 'location')[0];
  const titled = bestName(rows);
  const last = (f) => newestBy(rows.filter(r => filled(r[f])), f)[0] ?? null;

  const canon = (r) => links[r.areaName]?.name ?? r.areaName;
  const sub = newestBy(rows, 'areaName').find(r => links[r.areaName]?.parent && links[r.areaName].parent === canon(place));
  const area = sub ?? place;

  const phones = phonesOf(rows), parts = noteParts(rows);
  const specialty = last('specialty'), className = last('className'), photo = last('photoUrl');
  const fieldDates = {};
  const stamp = (f, r) => { if (r) fieldDates[f] = new Date(fieldAt(r, f)).toISOString(); };
  if (titled.fieldDates?.name) stamp('name', titled);
  stamp('areaName', area); stamp('location', place); stamp('specialty', specialty); stamp('className', className); stamp('photoUrl', photo);
  stamp('phone', last('phone')); stamp('notes', last('notes'));
  return {
    name: titled.name, areaName: area.areaName, place, phones, phone: phones[0] ?? null,
    noteParts: parts, notes: withOtherPhones(parts.map(p => p.text).join(' · '), phones),
    specialty: specialty?.specialty ?? null, className: className?.className ?? null, photoUrl: photo?.photoUrl ?? null, fieldDates,
  };
}

/** صيدليات موقعها منقول عن طبيب المندوب نفسه (ensureOwnPharmacies): الإحداثيات ذاتها والطبيب سُجّل قبلها */
export function borrowedPlaces(pharmacies, doctors) {
  const at = new Map();
  for (const d of doctors) {
    const k = `${d.userId}|${d.latitude}|${d.longitude}`;
    at.set(k, Math.min(at.get(k) ?? Infinity, d.id));
  }
  return new Set(pharmacies.filter(p => p.kind === 'pharmacy' && !p.fieldDates?.location && at.get(`${p.userId}|${p.latitude}|${p.longitude}`) < p.id).map(p => p.id));
}

/** من سجل التأكيدات القديم: تاريخ آخر تغيير لكل حقل. @returns {Map<entryId, fieldDates>} */
export function datesFromLogs(logs) {
  const out = new Map();
  for (const l of [...logs].sort((a, b) => new Date(a.createdAt) - new Date(b.createdAt))) {
    if (l.reviewStatus === 'reverted') continue;
    const keys = DATED_FIELDS.filter(f => l.changes?.[f]);
    if (l.source === 'confirm' && l.distanceM != null && l.distanceM <= CONFIRM_NEAR_M) keys.push('location');
    if (!keys.length) continue;
    const d = out.get(l.entryId) ?? {};
    for (const f of keys) d[f] = new Date(l.createdAt).toISOString();
    out.set(l.entryId, d);
  }
  return out;
}
/** تأكيد المندوب وهو على هذا البعد يعني أن الموقع المسجل ما زال صحيحاً */
export const CONFIRM_NEAR_M = 100;
export const metersBetweenRows = (a, b) => Math.round(distanceMeters(a.latitude, a.longitude, b.latitude, b.longitude) ?? 0);
