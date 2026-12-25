// ════════════════════════════════════════════════════════════════════════════
// lectures.service.js — «المحاضرة الحيّة»: مدرّب افتراضي يشرح الايتم ويُقاطَع بالأسئلة.
//
// المحاضرة نفسها ملف JSON جاهز (lectures/<key>.json، يبنيه scripts/lectures/build-lecture.mjs)
// وصوتها وصورها في uploads/lectures/<dir>: تشغيلها لا يكلّف شيئاً. الذكاء يُستعمل فقط عند
// سؤال حر من المندوب (lecture-ask + lecture-voice) وعند تحدي العشرين ثانية (lecture-pitch).
// لا يراها المندوب قبل أن ينشرها مدير.
// ════════════════════════════════════════════════════════════════════════════
import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import prisma from '../../lib/prisma.js';
import { callAI, friendlyAiError } from '../../lib/geminiAi.js';
import { speak, TTS_RATE } from '../../lib/geminiTts.js';
import { normalizeItemKey } from '../../lib/itemResolver.js';
import { bad, dayStart, int, itemsWhere, names, needManager, teamReps } from './roleplay.service.js';
import { parseJsonReply } from './roleplay.prompts.js';
import * as G from './lectures.logic.js';

const DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), 'lectures');
const DAILY_ASKS = 25, DAILY_PITCHES = 6;

const lectures = new Map();
for (const f of fs.existsSync(DIR) ? fs.readdirSync(DIR) : []) {
  if (!f.endsWith('.json')) continue;
  try { const l = JSON.parse(fs.readFileSync(path.join(DIR, f), 'utf8')); lectures.set(l.key, l); }
  catch (e) { console.error('[lecture] ملف تالف:', f, e.message); }
}

/** محاضرات ايتمات المستخدم. نفس الدواء له أكثر من صف Item فالمطابقة بالاسم المطبَّع. */
async function visible(u) {
  if (!lectures.size) return [];
  const items = await prisma.item.findMany({ where: await itemsWhere(u), select: { id: true, name: true } });
  const byKey = new Map(items.map(i => [normalizeItemKey(i.name), i]));
  const pub = new Map((await prisma.roleplayLecture.findMany({ where: { key: { in: [...lectures.keys()] } } })).map(p => [p.key, p]));
  return [...lectures.values()].flatMap(l => {
    const item = l.itemNames.map(n => byKey.get(normalizeItemKey(n))).find(Boolean);
    const published = pub.get(l.key)?.publishedAt ?? null;
    return item && (published || u.isManager) ? [{ l, item, published, publishedById: pub.get(l.key)?.publishedById ?? null }] : [];
  });
}
async function open(u, key) {
  const v = (await visible(u)).find(x => x.l.key === key);
  if (!v) throw bad('هذه المحاضرة غير متاحة لك.', 404);
  return v;
}

export async function list(u) {
  const rows = await visible(u);
  if (!rows.length) return [];
  const runs = await prisma.roleplayLectureRun.findMany({ where: { userId: u.id, key: { in: rows.map(r => r.l.key) } }, orderBy: { updatedAt: 'desc' }, take: 200 });
  const by = await names(rows.map(r => r.publishedById));
  return rows.map(({ l, item, published, publishedById }) => {
    const mine = runs.filter(r => r.key === l.key), done = mine.filter(r => r.doneAt), last = mine[0];
    return {
      key: l.key, title: l.title, subtitle: l.subtitle, trainer: l.trainer, minutes: l.minutes, source: l.source, dir: l.dir, palette: l.palette,
      chapters: l.chapters.map(c => c.title), itemId: item.id, itemName: item.name, published: !!published, publishedBy: by.get(publishedById) ?? null,
      photos: u.isManager ? photosOf(l) : [], best: done.length ? Math.max(...done.map(r => r.score ?? 0)) : null, times: done.length,
      resume: last && !last.doneAt && last.chapter > 0 ? { runId: last.id, chapter: last.chapter, answers: last.answers } : null,
    };
  });
}

// صور المؤتمرات: ملفات ev-*.jpg في مجلد وسائط المحاضرة نفسه، والمجلد هو القائمة (لا جدول لها)
const MEDIA = path.join(DIR, '..', '..', '..', '..', 'uploads', 'lectures');
const PHOTO = /^ev-\d+-[0-9a-f]{8}\.(jpg|png|webp)$/, MAX_PHOTOS = 12;
function photosOf(l) {
  try { return fs.readdirSync(path.join(MEDIA, l.dir)).filter(f => PHOTO.test(f)).sort(); } catch { return []; }
}
const imageExt = (b) => b[0] === 0xff && b[1] === 0xd8 ? 'jpg' : b.toString('latin1', 1, 4) === 'PNG' ? 'png'
  : b.toString('latin1', 0, 4) === 'RIFF' && b.toString('latin1', 8, 12) === 'WEBP' ? 'webp' : null;
export async function addPhoto(u, key, file) {
  needManager(u);
  const { l } = await open(u, key);
  const ext = file?.buffer?.length > 100 && imageExt(file.buffer);
  if (!ext) throw bad('اختر صورة JPG أو PNG.');
  if (photosOf(l).length >= MAX_PHOTOS) throw bad(`وصلت الحد (${MAX_PHOTOS} صورة). احذف صورة قديمة أولاً.`);
  const dir = path.join(MEDIA, l.dir);
  await fs.promises.mkdir(dir, { recursive: true });
  await fs.promises.writeFile(path.join(dir, `ev-${Date.now()}-${crypto.randomBytes(4).toString('hex')}.${ext}`), file.buffer);
  return { photos: photosOf(l) };
}
export async function removePhoto(u, key, name) {
  needManager(u);
  const { l } = await open(u, key);
  if (!PHOTO.test(String(name))) throw bad('الصورة غير موجودة.', 404);
  await fs.promises.rm(path.join(MEDIA, l.dir, name), { force: true });
  return { photos: photosOf(l) };
}

export async function get(u, key) {
  const { l, item, published } = await open(u, key);
  const { reference, views, voice, style, itemNames, ...pub } = l;
  return { ...pub, photos: photosOf(l), itemId: item.id, itemName: item.name, published: !!published };
}

export async function publish(u, key, on) {
  needManager(u);
  await open(u, key);
  const data = { publishedAt: on ? new Date() : null, publishedById: u.id };
  await prisma.roleplayLecture.upsert({ where: { key }, create: { key, ...data }, update: data });
  return { published: !!on };
}

/** from = جلسة سابقة له يعيد منها فصلاً ضعيفاً: ترث أجوبتها وأفضل تحدٍّ. */
export async function startRun(u, key, from) {
  await open(u, key);
  const old = from && await prisma.roleplayLectureRun.findFirst({ where: { id: from, userId: u.id, key } });
  const r = await prisma.roleplayLectureRun.create({ data: { key, userId: u.id, answers: old?.answers ?? {}, ...(old?.pitch ? { pitch: old.pitch } : {}) } });
  return { id: r.id };
}
async function ownRun(u, id) {
  const run = await prisma.roleplayLectureRun.findFirst({ where: { id: id ?? -1, userId: u.id } });
  const l = run && lectures.get(run.key);
  if (!l) throw bad('جلسة المحاضرة غير موجودة. افتحها من جديد.', 404);
  return { run, l };
}

/** حفظ التقدم؛ مع done تُحسب الدرجة وتُقفل الجلسة. */
export async function saveRun(u, id, body) {
  const { run, l } = await ownRun(u, id);
  if (run.doneAt) return result(l, run);
  const answers = { ...run.answers, ...G.cleanAnswers(l, body?.answers) };
  const chapter = Math.min(l.chapters.length, Math.max(run.chapter, int(body?.chapter) ?? 0));
  const seconds = Math.min(6 * 3600, Math.max(run.seconds, int(body?.seconds) ?? 0));
  const { quizScore } = G.gradeAnswers(l, answers);
  const done = body?.done === true;
  const saved = await prisma.roleplayLectureRun.update({
    where: { id: run.id },
    data: { answers, chapter, seconds, quizScore, ...(done ? { doneAt: new Date(), score: G.totalScore(quizScore, run.pitch?.score) } : {}) },
  });
  return result(l, saved);
}
const result = (l, r) => ({
  id: r.id, chapter: r.chapter, seconds: r.seconds, quizScore: r.quizScore, pitch: r.pitch ?? null, score: r.score, done: !!r.doneAt,
  weak: G.gradeAnswers(l, r.answers).weak, pitchWeight: G.PITCH_WEIGHT,
});

const AUDIO_TYPES = new Set(['audio/webm', 'audio/mp4', 'audio/ogg']);
function audioPart(file) {
  if (!file?.buffer?.length) return null;
  const mimeType = String(file.mimetype).split(';')[0];
  if (!AUDIO_TYPES.has(mimeType)) throw bad('ملف صوت غير مدعوم. اكتب سؤالك بدلاً منه.');
  return { inlineData: { mimeType, data: file.buffer.toString('base64') } };
}

// صوت الجواب يبدأ توليده فوراً مع الجواب المكتوب، والمتصفح يطلبه بطلب ثانٍ فينتظر نفس الوعد
const speech = new Map(); // id → أجزاء الصوت (splitSpeech)
function prepareSpeech(id, l, text) {
  const parts = G.splitSpeech(text).map(s => ({ ...s, sound: speak(s.text, { voice: l.voice, style: l.style, feature: 'lecture-voice' }) }));
  for (const p of parts) p.sound.catch(() => {}); // الخطأ يظهر لمن يطلب الصوت، لا كرفض غير معالَج
  speech.set(id, parts);
  setTimeout(() => { if (speech.get(id) === parts) speech.delete(id); }, 3 * 60_000).unref();
  return parts;
}
async function sound(id, l, text, part) {
  const parts = speech.get(id) ?? prepareSpeech(id, l, text), p = parts[part] ?? parts[0];
  try { return { rate: TTS_RATE, mulaw: (await p.sound).toString('base64'), text: p.text, from: p.from, parts: parts.length }; }
  catch (err) { speech.delete(id); throw bad(friendlyAiError(err), 502); }
}

export async function ask(u, id, { text, chapter, file }) {
  const { run, l } = await ownRun(u, id);
  const audio = audioPart(file), question = String(text ?? '').trim().slice(0, 600);
  if (!audio && !question) throw bad('احچِ سؤالك أو اكتبه أولاً.');
  if (await prisma.roleplayLectureQuestion.count({ where: { userId: u.id, createdAt: { gte: dayStart() } } }) >= DAILY_ASKS) throw bad(`وصلت حد اليوم (${DAILY_ASKS} سؤال). الأسئلة الجاهزة تبقى متاحة.`, 429);
  const history = await prisma.roleplayLectureQuestion.findMany({ where: { runId: run.id }, orderBy: { id: 'desc' }, take: 3, select: { question: true, answer: true } });
  const parts = [G.askPrompt({ lecture: l, chapter: l.chapters[int(chapter) ?? 0], question, hasAudio: !!audio, history: history.reverse() })];
  if (audio) parts.push(audio);
  let r;
  try { r = G.cleanAsk(parseJsonReply(await callAI(parts, { feature: 'lecture-ask', timeoutMs: 40_000 })), l); }
  catch (err) { throw bad(err?.kind || err?.status ? friendlyAiError(err) : 'ما وصل الجواب. جرّب مرة ثانية.', 502); }
  const heard = question || r.heard;
  const q = await prisma.roleplayLectureQuestion.create({
    data: { key: l.key, runId: run.id, userId: u.id, chapter: int(chapter) ?? 0, question: heard, answer: r.answer, known: r.known || !heard },
  });
  prepareSpeech(`q${q.id}`, l, r.answer);
  return { id: q.id, heard, answer: r.answer, known: r.known, view: r.view ? l.views[r.view].view : null };
}

export async function askVoice(u, id, part) {
  const q = await prisma.roleplayLectureQuestion.findFirst({ where: { id: id ?? -1, userId: u.id } });
  const l = q && lectures.get(q.key);
  if (!l) throw bad('السؤال غير موجود.', 404);
  return sound(`q${q.id}`, l, q.answer, part);
}

export async function pitch(u, id, { text, seconds, file }) {
  const { run, l } = await ownRun(u, id);
  if (run.doneAt) throw bad('انتهت هذه المحاضرة. ابدأها من جديد حتى تعيد التحدي.', 409);
  const audio = audioPart(file), said = String(text ?? '').trim().slice(0, 1500);
  if (!audio && !said) throw bad('احچِ كلامك أو اكتبه أولاً.');
  const today = await prisma.roleplayLectureRun.findMany({ where: { userId: u.id, updatedAt: { gte: dayStart() } }, select: { pitchTries: true } });
  if (today.reduce((n, r) => n + r.pitchTries, 0) >= DAILY_PITCHES) throw bad(`وصلت حد اليوم (${DAILY_PITCHES} محاولات).`, 429);
  const parts = [G.pitchPrompt({ lecture: l, text: said, hasAudio: !!audio, seconds: int(seconds) })];
  if (audio) parts.push(audio);
  let r;
  try { r = G.cleanPitch(parseJsonReply(await callAI(parts, { feature: 'lecture-pitch', timeoutMs: 60_000 }))); }
  catch (err) { throw bad(err?.kind || err?.status ? friendlyAiError(err) : 'ما وصل التقييم. جرّب مرة ثانية.', 502); }
  // المحاولة الأفضل هي التي تُحسب
  const best = (run.pitch?.score ?? -1) >= r.score ? run.pitch : r;
  await prisma.roleplayLectureRun.update({ where: { id: run.id }, data: { pitch: best, pitchTries: { increment: 1 } } });
  speech.delete(`p${run.id}`);
  prepareSpeech(`p${run.id}`, l, r.say);
  return r;
}
export async function pitchVoice(u, id, part) {
  const { run, l } = await ownRun(u, id);
  return sound(`p${run.id}`, l, run.pitch?.say ?? 'عاشت إيدك.', part);
}

/** للمدير: من أكمل ودرجته وأضعف فصوله، وأسئلة المندوبين (وما لم يعرف جوابه المدرّب أولاً). */
export async function team(u, key) {
  needManager(u);
  const { l } = await open(u, key);
  const reps = await teamReps(u), ids = reps.map(r => r.id);
  const [runs, questions] = await Promise.all([
    prisma.roleplayLectureRun.findMany({ where: { key, userId: { in: ids } }, orderBy: { createdAt: 'desc' }, take: 1000 }),
    prisma.roleplayLectureQuestion.findMany({ where: { key, userId: { in: ids }, question: { not: '' } }, orderBy: [{ known: 'asc' }, { id: 'desc' }], take: 60 }),
  ]);
  const title = new Map(l.chapters.map(c => [c.id, c.title]));
  const name = new Map(reps.map(r => [r.id, r.name]));
  return {
    reps: reps.map(r => {
      const mine = runs.filter(x => x.userId === r.id), done = mine.filter(x => x.doneAt).sort((a, b) => b.score - a.score)[0];
      return { id: r.id, name: r.name, enabled: r.enabled, started: mine.length > 0, chapter: Math.max(0, ...mine.map(x => x.chapter)), of: l.chapters.length,
        score: done?.score ?? null, doneAt: done?.doneAt ?? null, pitch: done?.pitch?.score ?? null, weak: done ? G.gradeAnswers(l, done.answers).weak.map(w => title.get(w)) : [] };
    }),
    questions: questions.map(q => ({ id: q.id, name: name.get(q.userId), question: q.question, answer: q.answer, known: q.known, at: q.createdAt })),
  };
}
