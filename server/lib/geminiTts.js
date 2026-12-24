// geminiTts.js — تحويل نص إلى كلام (Gemini TTS) للأجوبة الحيّة في المحاضرة التفاعلية.
// الرد μ-law ‏24kHz بلا ترويسة: نصف حجم PCM، والمتصفح يفكّه بنفسه (src/lib/lecture.ts).
import { logAiUsage } from './aiUsage.js';

// الثاني احتياط بنفس الصوت: حد الأول 10 طلبات بالدقيقة و100 باليوم للحساب كله (2026-12-24)
const MODELS = ['gemini-3.8-flash-tts', 'gemini-3.8-flash-lite-tts'];
export const TTS_RATE = 24000;

export function mulawEncode(pcm) {
  const out = Buffer.allocUnsafe(pcm.length >> 1);
  for (let i = 0; i < out.length; i++) {
    let s = pcm.readInt16LE(i * 2);
    const sign = s < 0 ? 0x80 : 0;
    if (sign) s = -s;
    s = Math.min(s, 32635) + 0x84;
    let e = 7;
    for (let m = 0x4000; e > 0 && !(s & m); e--, m >>= 1);
    out[i] = ~(sign | (e << 4) | ((s >> (e + 3)) & 0x0f)) & 0xff;
  }
  return out;
}

const findAudio = (o) => {
  if (!o || typeof o !== 'object') return null;
  if (o.type === 'audio' && typeof o.data === 'string') return o.data;
  for (const v of Object.values(o)) { const d = findAudio(v); if (d) return d; }
  return null;
};

// حصة الأول 100 طلب باليوم لحسابنا: بعد نفادها نتخطاه حتى الوقت الذي ذكره الرد
let mainBackAt = 0;

/** يرمي خطأً بـ status/kind مثل callAI حتى تعمل friendlyAiError معه. */
export async function speak(text, opts) {
  if (Date.now() < mainBackAt) return once(MODELS[1], text, opts);
  try { return await once(MODELS[0], text, opts); }
  catch (err) {
    if (err.kind !== '429' && !(err.status >= 500)) throw err;
    if (/per day/i.test(err.message)) {
      const [, h = 0, m = 0] = /retry in (?:(\d+)h)?(?:(\d+)m)?/i.exec(err.message) ?? [];
      mainBackAt = Date.now() + Math.max(5, Number(h) * 60 + Number(m)) * 60_000;
    }
    return once(MODELS[1], text, opts);
  }
}

async function once(MODEL, text, { voice, style, feature = 'tts', timeoutMs = 30_000 }) {
  const started = Date.now();
  const fail = (message, kind, status) => {
    logAiUsage({ feature, model: MODEL, ok: false, errorKind: kind, durationMs: Date.now() - started });
    console.error(`[tts] ${kind} ${status ?? ''}:`, String(message).slice(0, 200));
    return Object.assign(new Error(message), { kind, status });
  };
  let res, json;
  try {
    res = await fetch('https://generativelanguage.googleapis.com/v1beta/interactions', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-goog-api-key': process.env.GEMINI_API_KEY ?? '' },
      body: JSON.stringify({
        model: MODEL,
        input: [{ type: 'user_input', content: [{ type: 'text', text, annotations: [{ type: 'speech_metadata', style }] }] }],
        response_format: { type: 'audio', mime_type: 'audio/l16', sample_rate: TTS_RATE },
        generation_config: { speech_config: [{ voice }] },
      }),
      signal: AbortSignal.timeout(timeoutMs),
    });
    json = await res.json();
  } catch (err) { throw fail(err?.message, err?.name === 'TimeoutError' ? 'timeout' : 'error'); }
  if (!res.ok) throw fail(json?.error?.message ?? `HTTP ${res.status}`, res.status === 429 ? '429' : 'error', res.status);
  const data = findAudio(json);
  if (!data) throw fail('رد بلا صوت', 'error');
  logAiUsage({ feature, model: MODEL, ok: true, promptTokens: json.usage?.total_input_tokens ?? 0, outputTokens: json.usage?.total_output_tokens ?? 0, durationMs: Date.now() - started });
  return mulawEncode(Buffer.from(data, 'base64'));
}
