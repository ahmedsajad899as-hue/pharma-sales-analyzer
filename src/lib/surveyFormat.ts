// تاريخ مختصر للقوائم: 2026/12/8 (بتوقيت بغداد) — الوقت الكامل يبقى في «تفاصيل»
export const fmtShortDate = (iso: string) => {
  const d = new Date(new Date(iso).getTime() + 3 * 3600 * 1000);
  return `${d.getUTCFullYear()}/${d.getUTCMonth() + 1}/${d.getUTCDate()}`;
};

// وقت مختصر خفيف: 9:30 (12 ساعة، بلا ص/م)
export const fmtShortTime = (iso: string) => {
  const d = new Date(new Date(iso).getTime() + 3 * 3600 * 1000);
  return `${d.getUTCHours() % 12 || 12}:${String(d.getUTCMinutes()).padStart(2, '0')}`;
};

interface Place { latitude: number; longitude: number }
const M_PER_DEG = 111195, RAD = Math.PI / 180;
export const metersBetween = (a: Place, b: Place) =>
  Math.round(Math.hypot((a.longitude - b.longitude) * Math.cos(((a.latitude + b.latitude) / 2) * RAD), a.latitude - b.latitude) * M_PER_DEG);
export const fmtMeters = (m: number) => (m < 1000 ? `${m} متر` : `${(m / 1000).toFixed(1)} كم`);

export const mapsUrl = (lat: number, lng: number) => `https://www.google.com/maps?q=${lat},${lng}`;

// تطبيع عربي بسيط: بلا «د./دكتور/صيدلية»، توحيد الألف والتاء المربوطة والياء،
// بلا تشكيل، و«ال» التعريف لا تفرّق («النور» = «نور»).
const NAME_PREFIX_RE = /^\s*(الدكتورة|الدكتور|دكتورة|دكتور|د\s*\.|د\s|صيدلية|صيدليه)\s*/;
export function normName(s: string): string {
  let v = String(s ?? '').trim();
  for (let i = 0; i < 3 && NAME_PREFIX_RE.test(v); i++) v = v.replace(NAME_PREFIX_RE, '');
  return v
    .replace(/[أإآٱ]/g, 'ا').replace(/ة/g, 'ه').replace(/ى/g, 'ي').replace(/ـ/g, '')
    .replace(/[ً-ٰٟ]/g, '')
    .toLowerCase().replace(/\s+/g, ' ').trim()
    .split(' ').map(w => w.replace(/^ال(?=..)/, '')).join(' ');
}

/** السجل الأحدث موقعاً: هو المعتمد عند الدمج */
export const newestPlace = <T extends { id: number; createdAt: string; locationAt?: string }>(rows: T[]): T =>
  [...rows].sort((a, b) => Date.parse(b.locationAt ?? b.createdAt) - Date.parse(a.locationAt ?? a.createdAt) || b.id - a.id)[0];
