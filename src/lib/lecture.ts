// ════════════════════════════════════════════════════════════════════════════
// lecture.ts — منطق «المحاضرة الحيّة» بلا واجهة: ما الذي يظهر في كل لحظة من الصوت،
// وحركة فم المدرّب، وفك صوت الأجوبة. يستعمله المتصفح وباني المحاضرات (scripts/lectures).
//
// الصوت هو الساعة: كل ما على الشاشة دالة في الثانية الحالية (stateAt)، فالتقديم والإرجاع
// والمقاطعة لا تحتاج حفظ أي حالة.
// ════════════════════════════════════════════════════════════════════════════

/** مستطيل على السلايد بنسب 0..1: [x, y, w, h] */
export type Rect = [number, number, number, number];
export type Pose = 'open' | 'point' | 'finger' | 'calm' | 'listen' | 'think' | 'cheer';
export interface Ink { t: 'circle' | 'under' | 'cross'; r: Rect }
export type View =
  | { kind: 'slide'; n: number; cam: Rect | null; focus?: Rect; pop?: Rect; ink?: Ink[] }
  | { kind: 'scene'; id: string; step: number };
export interface Cue { t: number; view?: View; pose?: Pose; ui?: 'ask' }
export interface Beat { t0: number; t1: number; text: string }
export interface GateCase { img: string; who: string; what: string; pass: boolean }
export interface Quiz {
  id: string; type: 'choice' | 'spot' | 'gate' | 'pitch'; ask: string; free?: boolean;
  options?: string[]; answer?: number; slide?: number; cam?: Rect; spots?: Rect[]; cases?: GateCase[]; seconds?: number; tips?: string[];
  askClip?: string; okClip?: string; noClip?: string; ok?: string; no?: string;
}
export interface Chapter { id: string; title: string; audio: string; dur: number; mouth: string; beats: Beat[]; cues: Cue[]; pre?: Quiz; quiz?: Quiz }
export interface Clip { file: string; text: string; mouth: string }
export interface Faq { id: string; q: string; a: string; at: string[]; clip: string; view: View }
export interface Lecture {
  key: string; title: string; subtitle: string; trainer: string; source: string; dir: string; minutes: number;
  palette: { from: string; to: string; ink: string };
  slides: Record<string, string>; chapters: Chapter[]; clips: Record<string, Clip>; faqs: Faq[];
}

export const MOUTH_FPS = 20;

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
  const k = b ? Math.min(1, Math.max(0, (t - b.t0) / Math.max(0.1, b.t1 - b.t0))) : 0;
  return { view, pose, ask, beat, word: b ? charAt(b.text, k) : 0 };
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
/** عكسها: نسبة الوقت حتى الحرف i — لتوقيت الحركات عند البناء. */
export function timeAt(text: string, i: number): number {
  let total = 0, before = 0, n = 0;
  for (const c of text) { const w = weight(c); if (n < i) before += w; total += w; n += c.length; }
  return total ? before / total : 0;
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

/**
 * شكل الفم لكل إطار (MOUTH_FPS): 0 مغلق، 1 مفتوح قليلاً، 2 مفتوح، 3 مدوّر.
 * من قوة الصوت وكثرة عبوره للصفر: الواو والضمة صوتها منخفض التردد.
 */
export function mouthTrack(pcm: Int16Array, rate: number): string {
  const n = Math.floor(rate / MOUTH_FPS);
  const rms: number[] = [], zcr: number[] = [];
  for (let i = 0; i < pcm.length; i += n) {
    const end = Math.min(pcm.length, i + n);
    let sum = 0, z = 0;
    for (let j = i; j < end; j++) { sum += pcm[j] * pcm[j]; if (j > i && (pcm[j] >= 0) !== (pcm[j - 1] >= 0)) z++; }
    rms.push(Math.sqrt(sum / Math.max(1, end - i))); zcr.push((z / Math.max(1, end - i)) * rate / 2);
  }
  const loud = [...rms].sort((a, b) => a - b)[Math.floor(rms.length * 0.92)] || 1;
  let out = '';
  for (let i = 0; i < rms.length; i++) {
    const v = rms[i] / loud;
    out += v < 0.12 ? 0 : v > 0.42 && zcr[i] < 520 ? 3 : v < 0.45 ? 1 : 2;
  }
  return out;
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
