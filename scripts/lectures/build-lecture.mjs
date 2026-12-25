// يبني محاضرة حيّة من نصها: صوت كل جملة (Gemini TTS) ← MP3 لكل فصل + توقيت الحركات + حركة الفم.
//
//   node scripts/lectures/build-lecture.mjs potafast-50 --cache <مجلد> --python <venv فيه torchaudio> [--lame <مسار lamejs>]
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
import { execFileSync } from 'child_process';
import { lipTrack } from '../../src/lib/lecture.ts';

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
/** الكلمات المعروضة وما يقابلها من كلمات ملفوظة: [{shown, spoken:[...]}] */
function wordsOf(t) {
  const clean = (x) => x.replace(/\{\d\}/g, ' ').replace(/<[^>]+>/g, ' ').trim().split(/\s+/).filter(Boolean);
  const out = [];
  // نحمي المقاطع [[ | ]] برمز واحد حتى تبقى ملتصقة بما قبلها وبعدها من أحرف وعلامات
  const slots = [];
  for (const w of clean(t.replace(/\[\[([^|\]]*)\|([^\]]*)\]\]/g, (_, a, b) => `\u0001${slots.push([clean(a), clean(b)]) - 1}\u0002`))) {
    const m = /^(.*)\u0001(\d+)\u0002(.*)$/.exec(w);
    if (!m) { out.push({ shown: w, spoken: [w] }); continue; }
    const [a, b] = slots[m[2]];
    a.forEach((x, i) => out.push({ shown: (i ? '' : m[1]) + x + (i === a.length - 1 ? m[3] : ''), spoken: i === a.length - 1 ? b.slice(i) : b.slice(i, i + 1) }));
  }
  return out;
}
const PHON = 'اكتب ما يُقال في هذا التسجيل بالحروف اللاتينية صوتياً كما نُطق فعلاً، لا كما يُفترض. ميّز بدقة: g (گ) عن q (ق) عن k (ك) عن j، و ch عن k، والحركات القصيرة a i u، والطويلة ā ī ū ē ō. لا تصحح للفصحى. النص اللاتيني فقط بلا ترقيم.';
const wav = (p) => { const h = Buffer.alloc(44); h.write('RIFF', 0); h.writeUInt32LE(36 + p.length, 4); h.write('WAVEfmt ', 8); h.writeUInt32LE(16, 16); h.writeUInt16LE(1, 20); h.writeUInt16LE(1, 22); h.writeUInt32LE(RATE, 24); h.writeUInt32LE(RATE * 2, 28); h.writeUInt16LE(2, 32); h.writeUInt16LE(16, 34); h.write('data', 36); h.writeUInt32LE(p.length, 40); return Buffer.concat([h, p]); };
const timing = new Map(); // نص الجملة ← { chars, words }
/** توقيت الحروف والكلمات لكل الجمل: يكتب النموذج ما سمعه فعلاً، ثم align.py يوقّته. مخزّن مع الصوت. */
async function alignAll(texts) {
  const adir = path.join(cache, 'align'); fs.mkdirSync(adir, { recursive: true });
  const jobs = [];
  const kf = path.join(cache, 'phon.json'), known = fs.existsSync(kf) ? JSON.parse(fs.readFileSync(kf, 'utf8')) : {};
  await pool(texts, async (raw) => {
    const pcm = await speak(spoken(raw)), buf = Buffer.from(pcm.buffer, pcm.byteOffset, pcm.byteLength);
    const id = path.join(adir, crypto.createHash('sha1').update(buf).update(wordsOf(raw).flatMap(w => w.spoken).join(' ')).digest('hex').slice(0, 16));
    if (!fs.existsSync(`${id}.json`)) {
      let phon = known[spoken(raw)] ?? ''; // phon.json: تفريغ جاهز يغني عن النداء
      for (let i = 0; !phon; i++) {
        const r = await fetch('https://generativelanguage.googleapis.com/v1beta/models/gemini-3.8-flash:generateContent', { method: 'POST', headers: { 'Content-Type': 'application/json', 'x-goog-api-key': API_KEY }, signal: AbortSignal.timeout(60_000), body: JSON.stringify({ contents: [{ parts: [{ inline_data: { mime_type: 'audio/wav', data: wav(buf).toString('base64') } }, { text: PHON }] }], generationConfig: { temperature: 0 } }) }).then(r => r.json()).catch(e => ({ error: e.message }));
        phon = (r.candidates?.[0]?.content?.parts ?? []).map(p => p.text || '').join('').trim();
        if (!phon && i >= 4) throw new Error('phon: ' + JSON.stringify(r).slice(0, 200));
        if (!phon) await new Promise(s => setTimeout(s, 3000));
      }
      fs.writeFileSync(`${id}.pcm`, buf);
      jobs.push({ pcm: `${id}.pcm`, phon, words: wordsOf(raw).flatMap(w => w.spoken), out: `${id}.json` });
      fs.writeFileSync(`${id}.txt`, `${spoken(raw)}\n${phon}`);
    }
    timing.set(raw, `${id}.json`);
  }, 12);
  if (jobs.length) {
    const list = path.join(adir, 'jobs.json'); fs.writeFileSync(list, JSON.stringify(jobs));
    execFileSync(opt('python'), [path.join(root, 'scripts', 'lectures', 'align.py'), list], { stdio: 'inherit' });
    for (const j of jobs) fs.rmSync(j.pcm);
  }
  for (const [k, f] of timing) {
    const a = JSON.parse(fs.readFileSync(f, 'utf8')); let i = 0;
    const words = wordsOf(k).map(w => { const t = a.words[Math.min(i, a.words.length - 1)]; i += w.spoken.length; return t; });
    timing.set(k, { chars: a.chars, words, score: a.score });
    if (a.score < 0.35) console.log('محاذاة ضعيفة', a.score, shown(k).slice(0, 60));
  }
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
  clips[id] = { file: save(`c-${id}`, pcm), text: shown(text), mouth: lipTrack(timing.get(text).chars, pcm, RATE), w: timing.get(text).words };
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
const all = [...L.chapters.flatMap(c => c.beats.map(b => b.text)), ...[...qs.flatMap(q => [q.ask, q.ok, q.no]), ...Object.values(L.clips), ...L.faqs.map(f => f.a)].filter(Boolean)];
await pool(all.map(spoken), speak, 5);
await alignAll(all);

const chapters = [];
for (const c of L.chapters) {
  const parts = [], beats = [], cues = [], chars = [];
  let t = 0.25;
  parts.push(new Int16Array(Math.round(t * RATE)));
  for (const b of c.beats) {
    const pcm = await speak(spoken(b.text)), dur = pcm.length / RATE, at = timing.get(b.text);
    beats.push({ t0: r2(t), t1: r2(t + dur), text: shown(b.text), w: at.words.map(x => r2(t + x)) });
    for (const [c, x] of at.chars) chars.push([c, t + x]);
    b.cues.forEach((cue, i) => {
      const mark = b.text.indexOf(`{${i + 1}}`);
      const n = mark < 0 ? 0 : wordsOf(b.text.slice(0, mark)).length; // الكلمة التي بعد العلامة
      // الصورة تسبق الكلمة بقليل حتى تكتمل حركة الكاميرا معها
      for (const one of [cue].flat()) cues.push({ t: r2(Math.max(t - 0.1, t + (n ? at.words[Math.min(n, at.words.length - 1)] : 0) - 0.3)), ...one, ...(one.view ? { view: fixView(one.view) } : {}) });
    });
    parts.push(pcm, new Int16Array(Math.round(GAP * RATE))); t += dur + GAP;
  }
  const pcm = concat(parts);
  cues.sort((a, b) => a.t - b.t);
  chapters.push({ id: c.id, title: c.title, audio: save(`ch-${c.id}`, pcm), dur: r2(pcm.length / RATE), mouth: lipTrack(chars, pcm, RATE), beats, cues, pre: await quiz(c.pre), quiz: await quiz(c.quiz) });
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
