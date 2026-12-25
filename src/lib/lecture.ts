// ════════════════════════════════════════════════════════════════════════════
// lecture.ts — منطق «المحاضرة الحيّة» بلا واجهة: ما الذي يظهر في كل لحظة من الصوت،
// وحركة فم المدرّب، وفك صوت الأجوبة. يستعمله المتصفح وباني المحاضرات (scripts/lectures).
//
// الصوت هو الساعة: كل ما على الشاشة دالة في الثانية الحالية (stateAt)، فالتقديم والإرجاع
// والمقاطعة لا تحتاج حفظ أي حالة.
// ════════════════════════════════════════════════════════════════════════════

/** مستطيل على السلايد بنسب 0..1: [x, y, w, h] */
export type Rect = [number, number, number, number];
export type Pose = 'open' | 'point' | 'finger' | 'calm' | 'listen' | 'think' | 'cheer' | 'hold';
export interface Ink { t: 'circle' | 'under' | 'cross'; r: Rect }
export type View =
  | { kind: 'slide'; n: number; cam: Rect | null; focus?: Rect; pop?: Rect; ink?: Ink[] }
  | { kind: 'scene'; id: string; step: number };
export interface Cue { t: number; view?: View; pose?: Pose; ui?: 'ask' }
/** w = ثانية بداية كل كلمة من text (من محاذاة الصوت بالنص). */
export interface Beat { t0: number; t1: number; text: string; w?: number[] }
export interface GateCase { img: string; who: string; what: string; pass: boolean }
export interface Quiz {
  id: string; type: 'choice' | 'spot' | 'gate' | 'pitch'; ask: string; free?: boolean;
  options?: string[]; answer?: number; slide?: number; cam?: Rect; spots?: Rect[]; cases?: GateCase[]; seconds?: number; tips?: string[];
  askClip?: string; okClip?: string; noClip?: string; ok?: string; no?: string;
}
export interface Chapter { id: string; title: string; audio: string; dur: number; mouth: string; beats: Beat[]; cues: Cue[]; pre?: Quiz; quiz?: Quiz }
export interface Clip { file: string; text: string; mouth: string; w?: number[] }
export interface Faq { id: string; q: string; a: string; at: string[]; clip: string; view: View }
export interface Lecture {
  key: string; title: string; subtitle: string; trainer: string; source: string; dir: string; minutes: number;
  palette: { from: string; to: string; ink: string };
  photos?: string[]; // صور المؤتمرات التي رفعها المدير
  slides: Record<string, string>; chapters: Chapter[]; clips: Record<string, Clip>; faqs: Faq[];
}

export const MOUTH_FPS = 25;

export interface Frame { view: View; pose: Pose; ask: boolean; beat: number; word: number }

/** حالة الشاشة في الثانية t. الدمج تراكمي: كل حركة تبقى حتى تغيّرها التالية. */
export function stateAt(ch: Pick<Chapter, 'cues' | 'beats'>, t: number): Frame {
  let view: View = { kind: 'slide', n: 0, cam: null }, pose: Pose = 'open', ask = false;
  const first = ch.cues.find(c => c.view);
  if (first?.view) view = first.view;
  for (const c of ch.cues) {
    if (c.t > t) break;
    if (c.view) view = c.view;
    if (c.pose) pose = c.pose;
    if (c.ui === 'ask') ask = t < c.t + 6;
  }
  let beat = 0;
  for (let i = 0; i < ch.beats.length; i++) if (ch.beats[i].t0 <= t) beat = i;
  const b = ch.beats[beat];
  return { view, pose, ask, beat, word: b ? spokenAt(b.text, t, b.t0, b.t1, b.w) : 0 };
}

/** الحرف الذي وصله الكلام في الثانية t: من توقيت الكلمات المحسوب إن وُجد، وإلا بالتقدير. */
export function spokenAt(text: string, t: number, t0: number, t1: number, w?: number[]): number {
  if (!w?.length) return charAt(text, Math.min(1, Math.max(0, (t - t0) / Math.max(0.1, t1 - t0))));
  let n = 0;
  while (n + 1 < w.length && w[n + 1] <= t) n++;
  let i = 0;
  for (; n > 0; n--) i = text.indexOf(' ', i) + 1;
  return i;
}

// الحرف الذي وصله الكلام، بافتراض سرعة شبه ثابتة. علامات الوقف تأخذ وقتاً أطول من الحروف.
const weight = (c: string) => (/[.!?؟…:]/.test(c) ? 6 : /[،,]/.test(c) ? 3.5 : 1);
export function charAt(text: string, k: number): number {
  let total = 0;
  for (const c of text) total += weight(c);
  let run = 0, i = 0;
  for (const c of text) { if (run >= k * total) return i; run += weight(c); i += c.length; }
  return text.length;
}

/** يقسم الجملة لمقاطع ترجمة قصيرة تُقرأ بلمحة، ويرجع المقطع الذي فيه الحرف الحالي. */
export function captionAt(text: string, pos: number, max = 64): { text: string; start: number } {
  const parts: { text: string; start: number }[] = [];
  // الجملة الأطول من السطر تُقسم لأجزاء متقاربة (لا كلمتين يتيمتين)، ويُفضَّل القطع بعد فاصلة
  const push = (from: number, to: number) => {
    const n = Math.ceil((to - from) / max);
    if (n > 1) {
      const aim = from + (to - from) / n;
      let cut = -1, best = Infinity;
      for (let i = from; i < Math.min(to, from + max + 1); i++) {
        if (text[i] !== ' ') continue;
        const d = Math.abs(i - aim) - (/[،,:]/.test(text[i - 1]) ? 12 : 0);
        if (d < best) { best = d; cut = i; }
      }
      if (cut > from) { parts.push({ text: text.slice(from, cut), start: from }); push(cut + 1, to); return; }
    }
    if (to > from) parts.push({ text: text.slice(from, to), start: from });
  };
  let start = 0;
  for (let i = 0; i <= text.length; i++) {
    const end = i === text.length;
    if (end || (text[i] === ' ' && i - start > 14 && /[.!?؟…]/.test(text[i - 1]))) { push(start, i); start = i + 1; }
  }
  let cur = parts[0] ?? { text: '', start: 0 };
  for (const p of parts) if (p.start <= pos) cur = p;
  return cur;
}

/** قوة الصوت وكثرة عبوره للصفر لكل إطار فم، والعلوّ المرجعي للتسجيل. */
function loudness(pcm: Int16Array, rate: number) {
  const n = Math.floor(rate / MOUTH_FPS);
  const rms: number[] = [], zcr: number[] = [];
  for (let i = 0; i < pcm.length; i += n) {
    const end = Math.min(pcm.length, i + n);
    let sum = 0, z = 0;
    for (let j = i; j < end; j++) { sum += pcm[j] * pcm[j]; if (j > i && (pcm[j] >= 0) !== (pcm[j - 1] >= 0)) z++; }
    rms.push(Math.sqrt(sum / Math.max(1, end - i))); zcr.push((z / Math.max(1, end - i)) * rate / 2);
  }
  const loud = [...rms].sort((a, b) => a - b)[Math.floor(rms.length * 0.92)] || 1;
  return { rms: rms.map(v => v / loud), zcr };
}

/**
 * أشكال الفم (صور t-v0..t-v6): 0 مغلق (م ب پ)، 1 مفتوح قليلاً، 2 مفتوح (آ)، 3 مدوّر (o)،
 * 4 أسنان على الشفة (ف)، 5 مضموم (و u)، 6 أسنان متقاربة (س ش ي i).
 * mouthTrack تقدير من الصوت وحده، لأجوبة المدرّب الحيّة. المسجَّل مسبقاً يستعمل lipTrack.
 */
export function mouthTrack(pcm: Int16Array, rate: number): string {
  const { rms, zcr } = loudness(pcm, rate);
  return rms.map((v, i) => (v < 0.12 ? 0 : zcr[i] > 3200 ? 6 : v > 0.42 && zcr[i] < 520 ? 3 : v < 0.5 ? 1 : 2)).join('');
}

const LIPS: Record<string, string> = { m: '0', b: '0', p: '0', f: '4', v: '4', s: '6', z: '6', c: '6', j: '6', x: '6', A: '2', a: '1', O: '3', o: '3', U: '5', u: '5', w: '5', I: '6', E: '6', i: '1', e: '1', y: '6' };
/**
 * حركة الشفاه من الحروف التي لُفظت فعلاً ووقت كل حرف (align.py). الحرف الذي لا شكل له على
 * الشفاه (ت ك ع…) يأخذ شكل حرف العلة بعده، كما يحصل في الكلام الطبيعي.
 */
export function lipTrack(chars: [string, number][], pcm: Int16Array, rate: number): string {
  const { rms } = loudness(pcm, rate);
  const shape = chars.map(([c], i) => LIPS[c] ?? (/[ouOUw]/.test(chars[i + 1]?.[0] ?? '') ? '3' : '1'));
  const out = rms.map(() => '0');
  chars.forEach(([, t], i) => {
    // الحرف يمتد لمنتصف المسافة بينه وبين جاريه، ولا يطول أكثر من ربع ثانية
    const from = Math.max(t - 0.12, i ? (chars[i - 1][1] + t) / 2 : 0), to = Math.min(t + 0.25, i + 1 < chars.length ? (t + chars[i + 1][1]) / 2 : t + 0.2);
    for (let f = Math.round(from * MOUTH_FPS); f < Math.round(to * MOUTH_FPS) && f < out.length; f++) out[f] = shape[i];
  });
  // إطباق الميم والباء وعضّة الفاء أوضح ما تراه العين: لا تضيع بين إطارين
  chars.forEach(([, t], i) => { if (shape[i] === '0' || shape[i] === '4') { const f = Math.round(t * MOUTH_FPS); if (f < out.length) out[f] = shape[i]; } });
  for (let f = 0; f < out.length; f++) {
    if (rms[f] < 0.07 && (rms[f - 1] ?? 0) < 0.07 && (rms[f + 1] ?? 0) < 0.07) out[f] = '0';
    else if (out[f] === '1' && rms[f] > 0.95) out[f] = '2';
  }
  return out.join('');
}

/** μ-law (صوت الأجوبة من السيرفر، نصف حجم PCM) إلى PCM. */
export function mulawDecode(u8: Uint8Array): Int16Array {
  const out = new Int16Array(u8.length);
  for (let i = 0; i < u8.length; i++) {
    const u = ~u8[i] & 0xff;
    const s = (((u & 0x0f) << 3) + 0x84) << ((u & 0x70) >> 4);
    out[i] = u & 0x80 ? 0x84 - s : s - 0x84;
  }
  return out;
}

export function wavBlob(pcm: Int16Array, rate: number): Blob {
  const h = new DataView(new ArrayBuffer(44));
  const s = (o: number, v: string) => { for (let i = 0; i < v.length; i++) h.setUint8(o + i, v.charCodeAt(i)); };
  s(0, 'RIFF'); h.setUint32(4, 36 + pcm.byteLength, true); s(8, 'WAVEfmt '); h.setUint32(16, 16, true);
  h.setUint16(20, 1, true); h.setUint16(22, 1, true); h.setUint32(24, rate, true); h.setUint32(28, rate * 2, true);
  h.setUint16(32, 2, true); h.setUint16(34, 16, true); s(36, 'data'); h.setUint32(40, pcm.byteLength, true);
  return new Blob([h.buffer as ArrayBuffer, pcm.buffer as ArrayBuffer], { type: 'audio/wav' });
}

/**
 * الكاميرا: تحويل CSS يضع المستطيل cam داخل الإطار كاملاً مع هامش.
 * السلايد بعرض الإطار ونسبته 16:9؛ الناتج تكبير وإزاحة بالبكسل من زاوية الإطار.
 */
export function camera(cam: Rect | null, w: number, h: number, margin = 0.06): { s: number; x: number; y: number } {
  const sw = w, sh = (w * 9) / 16;
  const [rx, ry, rw, rh] = cam ?? [0, 0, 1, 1];
  const m = cam ? 1 - margin * 2 : 1;
  const s = Math.min((w * m) / (rw * sw), (h * m) / (rh * sh));
  // لا يظهر فراغ خارج السلايد ما دام السلايد المكبّر أعرض/أطول من الإطار
  const place = (center: number, size: number, box: number) => {
    const p = box / 2 - center * size * s;
    return size * s <= box ? (box - size * s) / 2 : Math.min(0, Math.max(box - size * s, p));
  };
  return { s, x: place(rx + rw / 2, sw, w), y: place(ry + rh / 2, sh, h) };
}
