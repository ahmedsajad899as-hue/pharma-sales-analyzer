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

export const mapsUrl = (lat: number, lng: number) => `https://www.google.com/maps?q=${lat},${lng}`;
