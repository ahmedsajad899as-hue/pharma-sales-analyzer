// ════════════════════════════════════════════════════════════════════════════
// streetRoute.js — الطريق على الشوارع بين نقاط متتالية (OSRM، بلا مفتاح API).
// يُرسل إحداثيات فقط، بلا أي اسم أو معرّف. الخدمتان عامتان ومحدودتان: الطلبات متتابعة،
// والمقاطع المحسوبة تبقى بالذاكرة.
// ════════════════════════════════════════════════════════════════════════════
const HOSTS = {
  car: ['https://router.project-osrm.org/route/v1/driving/', 'https://routing.openstreetmap.de/routed-car/route/v1/driving/'],
  foot: ['https://routing.openstreetmap.de/routed-foot/route/v1/foot/'],
};
const MAX_POINTS = 20;
const TIMEOUT_MS = 10_000;
const CACHE_MAX = 5000;
const cache = new Map(); // `${mode}|a|b` → { path, distanceM }

const keyOf = (l) => `${l.mode}|${[...l.a, ...l.b].map(n => n.toFixed(6)).join(',')}`;
const straight = (l) => ({ path: [l.a, l.b], distanceM: l.straightM, mode: l.mode, onStreet: false });

async function requestLegs(mode, legs, fetchImpl) {
  const points = [legs[0].a, ...legs.map(l => l.b)].map(([lat, lng]) => `${lng.toFixed(6)},${lat.toFixed(6)}`).join(';');
  let error;
  for (const host of HOSTS[mode]) {
    try {
      const r = await fetchImpl(`${host}${points}?overview=false&geometries=geojson&steps=true&continue_straight=false`, {
        signal: AbortSignal.timeout(TIMEOUT_MS), headers: { 'User-Agent': 'street-route-client/1.0' },
      });
      const j = r.ok ? await r.json() : null;
      const out = j?.code === 'Ok' ? j.routes?.[0]?.legs : null;
      if (out?.length !== legs.length) throw new Error(`HTTP ${r.status} ${j?.code ?? ''}`);
      return out.map(leg => ({
        path: leg.steps.flatMap(s => s.geometry.coordinates).map(([lng, lat]) => [lat, lng])
          .filter((p, i, all) => !i || p[0] !== all[i - 1][0] || p[1] !== all[i - 1][1]),
        distanceM: leg.distance,
      }));
    } catch (err) { error = err; }
  }
  throw error;
}

/** legs = [{ a, b, mode, straightM }] → نفس الترتيب؛ ما تعذّر حسابه يرجع خطاً مستقيماً onStreet=false. */
export async function routeLegs(legs, fetchImpl = fetch) {
  const down = new Set();
  for (let i = 0; i < legs.length;) {
    const { mode } = legs[i];
    if (cache.has(keyOf(legs[i])) || down.has(mode)) { i++; continue; }
    let end = i + 1;
    while (end < legs.length && end - i < MAX_POINTS - 1 && legs[end].mode === mode && !cache.has(keyOf(legs[end]))) end++;
    const part = legs.slice(i, end);
    try {
      const found = await requestLegs(mode, part, fetchImpl);
      found.forEach((f, k) => cache.set(keyOf(part[k]), f));
    } catch (err) {
      down.add(mode); // لا ننتظر المهلة مع كل مقطع
      console.warn('[street-route]', mode, err?.message);
    }
    i = end;
  }
  const out = legs.map(l => {
    const hit = cache.get(keyOf(l));
    return hit?.path.length > 1 ? { ...hit, mode: l.mode, onStreet: true } : straight(l);
  });
  while (cache.size > CACHE_MAX) cache.delete(cache.keys().next().value);
  return out;
}
