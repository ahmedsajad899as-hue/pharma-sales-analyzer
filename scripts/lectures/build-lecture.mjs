// يبني محاضرة حيّة من نصها: صوت كل جملة (Gemini TTS) ← MP3 لكل فصل + توقيت الحركات + حركة الفم.
//
//   node scripts/lectures/build-lecture.mjs potafast-50 --cache <مجلد مؤقت> [--lame <مسار lamejs>]
//
// يكتب: server/modules/roleplay/lectures/<key>.json (مع الكود) و uploads/lectures/<dir>/*.mp3
// (خارج git؛ يُرفع للسيرفر مرة واحدة بـ scp). صور السلايدات والمدرّب تُجهَّز في نفس المجلد مسبقاً.
// كل جملة تُخزَّن في الكاش ببصمة نصها، فتعديل جملة يعيد توليدها وحدها.
// حد حسابنا 100 جملة باليوم (و10 بالدقيقة): --spare يكمّل الباقي بالنموذج الأخف بنفس الصوت،
// وإعادة البناء في يوم آخر بلا --spare تستبدلها بالأساسي.
import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import { fileURLToPath, pathToFileURL } from 'url';
import { mouthTrack, timeAt } from '../../src/lib/lecture.ts';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const args = process.argv.slice(2);
const opt = (n) => { const i = args.indexOf(`--${n}`); return i < 0 ? null : args[i + 1]; };
const key = args[0], cache = opt('cache');
if (!key || !cache) throw new Error('usage: build-lecture.mjs <key> --cache <dir>');
fs.mkdirSync(cache, { recursive: true });
const L = await import(`./${key}.mjs`);
const lame = await import(opt('lame') ? pathToFileURL(opt('lame')).href : '@breezystack/lamejs');
const Mp3Encoder = lame.Mp3Encoder ?? lame.default.Mp3Encoder;
const API_KEY = process.env.GEMINI_API_KEY || fs.readFileSync(path.join(root, '.env'), 'utf8').match(/^GEMINI_API_KEY="?([^"\r\n]+)/m)[1];
const RATE = 24000, GAP = 0.32, MODEL = 'gemini-3.8-flash-tts';

// [[يُعرض|يُلفظ]] لكلمة ينطقها النموذج خطأً؛ {1} موضع الحركة الأولى من cues
const spoken = (t) => t.replace(/\[\[[^|\]]*\|([^\]]*)\]\]/g, '$1').replace(/\{\d\}/g, '');
const shown = (t) => t.replace(/\[\[([^|\]]*)\|[^\]]*\]\]/g, '$1').replace(/\{\d\}/g, '').replace(/<[^>]+>\s*/g, '').replace(/\s+/g, ' ').trim();
const SPARE = opt('spare');
let made = 0, tokens = 0, dayOver = false;
const spared = new Set();

async function speak(text) {
  const main = path.join(cache, `${idOf(MODEL, text)}.pcm`);
  if (fs.existsSync(main) || !SPARE) return speakWith(MODEL, text);
  // تسجيل احتياطي موجود = سُمع ودُقّق، فلا نستبدله بتسجيل جديد لم يُدقَّق
  if (!dayOver && !fs.existsSync(path.join(cache, `${idOf(SPARE, text)}.pcm`))) {
    try { return await speakWith(MODEL, text); }
    catch (e) { if (!/per day/i.test(e.message)) throw e; dayOver = true; }
  }
  spared.add(text);
  return speakWith(SPARE, text);
}
function idOf(model, text) {
  return crypto.createHash('sha1').update([model, L.meta.voice, L.meta.style, text].join('|')).digest('hex').slice(0, 16);
}
async function speakWith(model, text) {
  const file = path.join(cache, `${idOf(model, text)}.pcm`);
  if (!fs.existsSync(file)) {
    for (let i = 0; ; i++) {
      const r = await fetch('https://generativelanguage.googleapis.com/v1beta/interactions', {
        method: 'POST', headers: { 'Content-Type': 'application/json', 'x-goog-api-key': API_KEY }, signal: AbortSignal.timeout(90_000),
        body: JSON.stringify({
          model, response_format: { type: 'audio', mime_type: 'audio/l16', sample_rate: RATE },
          input: [{ type: 'user_input', content: [{ type: 'text', text, annotations: [{ type: 'speech_metadata', style: L.meta.style }] }] }],
          generation_config: { speech_config: [{ voice: L.meta.voice }] },
        }),
      }).catch(e => ({ ok: false, status: 599, json: async () => ({ error: e.message }) }));
      const j = await r.json();
      const data = r.ok && findAudio(j);
      if (data) { fs.writeFileSync(file, Buffer.from(data, 'base64')); made++; tokens += j.usage?.total_output_tokens ?? 0; break; }
      const msg = JSON.stringify(j);
      if (i >= (r.status === 429 ? 15 : 4) || /per day/i.test(msg)) throw new Error(`TTS ${r.status}: ${msg.slice(0, 300)}`);
      // حد الحساب 10 طلبات بالدقيقة: ننتظر المدة التي يطلبها
      await new Promise(s => setTimeout(s, r.status === 429 ? (Number(/retry in (\d+)s/.exec(msg)?.[1] ?? 20) + 1 + Math.random() * 4) * 1000 : 3000 * (i + 1)));
    }
  }
  const buf = fs.readFileSync(file);
  return level(trim(new Int16Array(buf.buffer.slice(buf.byteOffset, buf.byteOffset + (buf.length & ~1)))));
}
function findAudio(o) {
  if (!o || typeof o !== 'object') return null;
  if (o.type === 'audio' && o.data) return o.data;
  for (const v of Object.values(o)) { const d = findAudio(v); if (d) return d; }
  return null;
}
/** يقصّ الصمت من الطرفين حتى يكون توقيت الحركات نسبةً من الكلام نفسه. */
function trim(p) {
  const w = 240, th = 260;
  const loud = (i) => { let m = 0; for (let j = i; j < Math.min(p.length, i + w); j++) m = Math.max(m, Math.abs(p[j])); return m > th; };
  let a = 0, b = p.length;
  while (a < b - w && !loud(a)) a += w;
  while (b > a + w && !loud(b - w)) b -= w;
  return p.slice(Math.max(0, a - 480), Math.min(p.length, b + 1200));
}
/** مستوى صوت واحد لكل الجمل: كل جملة نداء مستقل وقد يختلف علوّها. */
function level(p) {
  const s = [...p].filter(v => Math.abs(v) > 500);
  const rms = Math.sqrt(s.reduce((x, v) => x + v * v, 0) / Math.max(1, s.length));
  const peak = p.reduce((m, v) => Math.max(m, Math.abs(v)), 1);
  const g = Math.min(4200 / Math.max(1, rms), 31000 / peak);
  return p.map(v => v * g);
}
function mp3(pcm) {
  const enc = new Mp3Encoder(1, RATE, 64), out = [];
  for (let i = 0; i < pcm.length; i += 1152) { const c = enc.encodeBuffer(pcm.subarray(i, i + 1152)); if (c.length) out.push(Buffer.from(c)); }
  const e = enc.flush(); if (e.length) out.push(Buffer.from(e));
  return Buffer.concat(out);
}
const concat = (list) => { const o = new Int16Array(list.reduce((n, a) => n + a.length, 0)); let i = 0; for (const a of list) { o.set(a, i); i += a.length; } return o; };
async function pool(list, fn, n = 6) { const out = []; let i = 0; await Promise.all(Array.from({ length: n }, async () => { while (i < list.length) { const k = i++; out[k] = await fn(list[k], k); } })); return out; }

const norm = ([x, y, w, h]) => [x / 810, y / 456, w / 810, h / 456].map(v => Math.round(v * 1e4) / 1e4);
const fixView = (v) => v.kind !== 'slide' ? v : {
  ...v, cam: v.cam && norm(v.cam), ...(v.focus ? { focus: norm(v.focus) } : {}), ...(v.pop ? { pop: norm(v.pop) } : {}),
  ...(v.ink ? { ink: v.ink.map(i => ({ ...i, r: norm(i.r) })) } : {}),
};

// المجلد عشوائي الاسم لأن /uploads يُخدم علناً؛ يبقى نفسه بين مرات البناء
const jsonFile = path.join(root, 'server', 'modules', 'roleplay', 'lectures', `${key}.json`);
const old = fs.existsSync(jsonFile) ? JSON.parse(fs.readFileSync(jsonFile, 'utf8')) : null;
const dir = opt('dir') ?? old?.dir ?? `${key}-${crypto.randomBytes(8).toString('hex')}`;
const outDir = path.join(root, 'uploads', 'lectures', dir);
fs.mkdirSync(outDir, { recursive: true });
const save = (name, pcm) => {
  const data = mp3(pcm), v = crypto.createHash('sha1').update(data).digest('hex').slice(0, 8);
  for (const f of fs.readdirSync(outDir)) if (new RegExp(`^${name}\\.[0-9a-f]{8}\\.mp3$`).test(f)) fs.rmSync(path.join(outDir, f));
  fs.writeFileSync(path.join(outDir, `${name}.${v}.mp3`), data);
  return `${name}.${v}.mp3`;
};

const clips = {};
async function clip(id, text) {
  const pcm = await speak(spoken(text));
  clips[id] = { file: save(`c-${id}`, pcm), text: shown(text), mouth: mouthTrack(pcm, RATE) };
  return id;
}
async function quiz(q) {
  if (!q) return undefined;
  const { slide, cam, spots, ...r } = q;
  return { ...r, ask: shown(q.ask), ...(slide ? { slide, cam: norm(cam), spots: spots.map(norm) } : {}),
    askClip: await clip(`${q.id}-ask`, q.ask), ...(q.ok ? { okClip: await clip(`${q.id}-ok`, q.ok), noClip: await clip(`${q.id}-no`, q.no) } : {}) };
}

// كل الأصوات بالتوازي أولاً (تملأ الكاش)، ثم التجميع بالتسلسل
const qs = L.chapters.flatMap(c => [c.pre, c.quiz]).filter(Boolean);
const all = [...L.chapters.flatMap(c => c.beats.map(b => spoken(b.text))), ...[...qs.flatMap(q => [q.ask, q.ok, q.no]), ...Object.values(L.clips), ...L.faqs.map(f => f.a)].filter(Boolean).map(spoken)];
await pool(all, speak, 5);

const chapters = [];
for (const c of L.chapters) {
  const parts = [], beats = [], cues = [];
  let t = 0.25;
  parts.push(new Int16Array(Math.round(t * RATE)));
  for (const b of c.beats) {
    const pcm = await speak(spoken(b.text)), dur = pcm.length / RATE;
    beats.push({ t0: r2(t), t1: r2(t + dur), text: shown(b.text) });
    b.cues.forEach((cue, i) => {
      const mark = b.text.indexOf(`{${i + 1}}`);
      const k = mark < 0 ? 0 : timeAt(shown(b.text), shown(b.text.slice(0, mark)).length);
      // الصورة تسبق الكلمة بقليل حتى تكتمل حركة الكاميرا معها
      for (const one of [cue].flat()) cues.push({ t: r2(Math.max(t - 0.1, t + k * dur - 0.35)), ...one, ...(one.view ? { view: fixView(one.view) } : {}) });
    });
    parts.push(pcm, new Int16Array(Math.round(GAP * RATE))); t += dur + GAP;
  }
  const pcm = concat(parts);
  cues.sort((a, b) => a.t - b.t);
  chapters.push({ id: c.id, title: c.title, audio: save(`ch-${c.id}`, pcm), dur: r2(pcm.length / RATE), mouth: mouthTrack(pcm, RATE), beats, cues, pre: await quiz(c.pre), quiz: await quiz(c.quiz) });
}
function r2(v) { return Math.round(v * 100) / 100; }
for (const [id, text] of Object.entries(L.clips)) await clip(id, text);
const faqs = [];
for (const f of L.faqs) faqs.push({ id: f.id, q: f.q, a: shown(f.a), at: f.at, clip: await clip(`faq-${f.id}`, f.a), view: fixView(f.view) });

const { slides, ...meta } = L.meta;
const total = chapters.reduce((s, c) => s + c.dur, 0);
const data = {
  ...meta, dir, minutes: Math.round(total / 60), slides: Object.fromEntries(slides.map(n => [n, `s${String(n).padStart(2, '0')}.webp`])),
  chapters, clips, faqs, reference: L.reference, views: Object.fromEntries(Object.entries(L.views).map(([k, [desc, v]]) => [k, { desc, view: fixView(v) }])),
};
fs.mkdirSync(path.dirname(jsonFile), { recursive: true });
fs.writeFileSync(jsonFile, JSON.stringify(data));
console.log(`built ${key}: ${Math.round(total)}s, ${all.length} lines (${made} new, ${tokens} audio tokens), json ${Math.round(fs.statSync(jsonFile).size / 1024)}KB`);
console.log(chapters.map(c => `${c.id} ${c.dur}s`).join(' · '));
if (spared.size) console.log(`بالنموذج الاحتياطي (${SPARE}):`, [...spared].map(t => t.slice(0, 40)));
console.log('media:', outDir);
