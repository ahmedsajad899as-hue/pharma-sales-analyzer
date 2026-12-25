// اختبار «المحاضرة الحيّة»: منطق العرض والدرجات، وسلامة كل محاضرة مبنية (توقيت، صور، أصوات).
//   npm run test:lecture
import fs from 'fs';
import path from 'path';
import assert from 'assert';
import { fileURLToPath } from 'url';
import { MOUTH_FPS, camera, captionAt, charAt, lipTrack, mouthTrack, mulawDecode, spokenAt, stateAt } from '../src/lib/lecture.ts';
import { mulawEncode } from '../server/lib/geminiTts.js';
import * as G from '../server/modules/roleplay/lectures.logic.js';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
let n = 0;
const t = (name, fn) => { fn(); n++; console.log('✓', name); };

t('stateAt: آخر حركة تبقى حتى التالية، والتلميح ينتهي وحده', () => {
  const A = { kind: 'slide', n: 1, cam: null }, B = { kind: 'scene', id: 'tea', step: 0 };
  const ch = { cues: [{ t: 1, view: A, pose: 'point' }, { t: 5, view: B }, { t: 7, ui: 'ask' }], beats: [{ t0: 0, t1: 4, text: 'مرحبا شباب' }, { t0: 5, t1: 9, text: 'ثاني' }] };
  assert.deepEqual(stateAt(ch, 0).view, A); // قبل أول حركة: أول صورة لا شاشة فارغة
  assert.equal(stateAt(ch, 0).pose, 'open');
  assert.deepEqual([stateAt(ch, 4.9).view, stateAt(ch, 4.9).pose], [A, 'point']);
  assert.deepEqual(stateAt(ch, 5).view, B);
  assert.equal(stateAt(ch, 6).beat, 1);
  assert.deepEqual([stateAt(ch, 8).ask, stateAt(ch, 13.1).ask], [true, false]);
});
t('spokenAt: الكلمة من توقيتها، وبدونه بالتقدير', () => {
  const s = 'هسه جرّب الكيس';
  assert.deepEqual([0, 0.5, 1.2, 9].map(x => spokenAt(s, x, 0, 2, [0.1, 0.5, 1.1])), [0, 4, 9, 9]);
  assert.equal(spokenAt(s, 2, 0, 2), s.length); assert.equal(charAt(s, 0), 0);
});
t('lipTrack: الميم والباء مغلقتان، والألف مفتوحة، والصمت مغلق', () => {
  const rate = 24000, pcm = Int16Array.from({ length: rate }, (_, i) => (i < rate * 0.6 ? Math.sin(i / 8) * 9000 : 0));
  const m = lipTrack([['m', 0.05], ['A', 0.2], ['b', 0.36], ['u', 0.5]], pcm, rate);
  assert.equal(m.length, MOUTH_FPS);
  assert.deepEqual([m[1], m[5], m[9], m[13], m[22]], ['0', '2', '0', '5', '0'], m);
  assert.match(mouthTrack(pcm, rate), /^[0-6]+$/);
});
t('captionAt: مقاطع قصيرة تغطي النص كله', () => {
  const s = 'هاي جملة طويلة شوية حتى نشوف شلون تنقسم على مقاطع قصيرة تنقرا بلمحة وحدة. وبعدها جملة ثانية. وثالثة';
  const seen = new Set();
  for (let i = 0; i <= s.length; i++) { const c = captionAt(s, i); assert.ok(c.text.length <= 64); assert.equal(s.slice(c.start, c.start + c.text.length), c.text); seen.add(c.text); }
  assert.equal([...seen].join(' '), s);
  const parts = new Set(); const one = 'بداية التأثير بحدود خمسطعش دقيقة للكيس، مقابل ستين دقيقة للحبة العادية.';
  for (let i = 0; i <= one.length; i++) parts.add(captionAt(one, i).text);
  assert.ok([...parts].every(p => p.split(' ').length > 2), [...parts].join(' | '));
});
t('camera: الهدف داخل الإطار دائماً، ولا فراغ عند التكبير', () => {
  for (const [w, h] of [[1200, 675], [390, 420], [390, 240], [800, 340]]) for (const r of [null, [0, 0, .3, .3], [.7, .6, .3, .4], [.4, .1, .1, .8]]) {
    const { s, x, y } = camera(r, w, h), sw = w * s, sh = w * 9 / 16 * s, [a, b, c, d] = r ?? [0, 0, 1, 1];
    assert.ok(x + a * sw >= -1 && x + (a + c) * sw <= w + 1 && y + b * sh >= -1 && y + (b + d) * sh <= h + 1, `${w}x${h} ${r}`);
    if (sw > w) assert.ok(x <= 0.5 && x + sw >= w - 0.5);
    if (sh > h) assert.ok(y <= 0.5 && y + sh >= h - 0.5);
  }
});
t('μ-law: ذهاب وإياب بلا تشويه مسموع', () => {
  const pcm = Int16Array.from({ length: 4000 }, (_, i) => Math.sin(i / 9) * 12000 * (i / 4000));
  const back = mulawDecode(new Uint8Array(mulawEncode(Buffer.from(pcm.buffer))));
  let e = 0, p = 0; for (let i = 0; i < pcm.length; i++) { e += (pcm[i] - back[i]) ** 2; p += pcm[i] ** 2; }
  assert.ok(10 * Math.log10(p / e) > 30);
});

t('splitSpeech: أول جملة وحدها، والأجزاء تعيد النص نفسه', () => {
  const s = 'إي، يصير بس بقرار الدكتور لأن عنده تاريخ قرحة. الدكتور ممكن يضيف وياه حماية للمعدة، ونبدي بأقل جرعة ولأقصر مدة.';
  const p = G.splitSpeech(s);
  assert.equal(p.length, 2); assert.equal(s.slice(p[1].from), p[1].text); assert.equal(`${p[0].text} ${p[1].text}`, s);
  assert.deepEqual(G.splitSpeech('جواب قصير. وبس.'), [{ from: 0, text: 'جواب قصير. وبس.' }]);
});

const DIR = path.join(root, 'server/modules/roleplay/lectures');
for (const file of fs.readdirSync(DIR).filter(f => f.endsWith('.json'))) {
  const L = JSON.parse(fs.readFileSync(path.join(DIR, file), 'utf8'));
  const quizzes = L.chapters.flatMap(c => [c.pre, c.quiz]).filter(Boolean);
  const right = Object.fromEntries(quizzes.filter(q => q.type !== 'pitch').map(q => [q.id, q.type === 'gate' ? q.cases.map(c => c.pass) : q.answer]));
  t(`${L.key}: الدرجات من السيرفر`, () => {
    assert.deepEqual(G.gradeAnswers(L, right), { quizScore: 100, weak: [] });
    assert.equal(G.gradeAnswers(L, {}).quizScore, 0);
    assert.equal(G.totalScore(100, null), 70); assert.equal(G.totalScore(100, 100), 100);
    const gate = quizzes.find(q => q.type === 'gate');
    const half = { ...right, [gate.id]: gate.cases.map((c, i) => (i ? c.pass : !c.pass)) };
    assert.ok(G.gradeAnswers(L, half).quizScore < 100 && G.gradeAnswers(L, half).weak.length === 1);
    assert.deepEqual(G.cleanAnswers(L, { x: 1, __proto__: { y: 1 }, [quizzes[0].id]: 99, [gate.id]: ['a', true] })[gate.id].slice(0, 2), [null, true]);
    assert.equal(G.cleanAnswers(L, { [quizzes[0].id]: 99 })[quizzes[0].id], undefined);
  });
  t(`${L.key}: ردود الذكاء تُنظَّف`, () => {
    const v = Object.keys(L.views)[0];
    assert.equal(G.cleanAsk({ answer: 'جواب', view: v }, L).view, v);
    assert.equal(G.cleanAsk({ answer: 'جواب', view: 'constructor' }, L).view, null);
    assert.throws(() => G.cleanAsk({}, L)); assert.throws(() => G.cleanPitch({}));
    assert.equal(G.cleanPitch({ score: 140 }).score, 100);
  });
  t(`${L.key}: توقيت الفصول وحركة الفم`, () => {
    for (const c of L.chapters) {
      assert.ok(Math.abs(c.mouth.length / MOUTH_FPS - c.dur) < 0.2, `${c.id}: الفم ${c.mouth.length / MOUTH_FPS} والصوت ${c.dur}`);
      c.beats.forEach((b, i) => assert.ok(b.t1 > b.t0 && b.t1 <= c.dur + 0.1 && (!i || b.t0 >= c.beats[i - 1].t1), `${c.id} جملة ${i}`));
      for (const b of c.beats) assert.ok(b.w.length === b.text.split(' ').length && b.w.every((x, i) => x >= b.t0 - 0.01 && x <= b.t1 && (!i || x >= b.w[i - 1])), `${c.id}: توقيت كلمات «${b.text.slice(0, 30)}»`);
      for (const q of c.cues) assert.ok(q.t >= 0 && q.t <= c.dur, `${c.id} حركة ${q.t}`);
      // لا تبقى الشاشة على صورة واحدة أطول من 14 ثانية
      const vt = [0, ...c.cues.filter(q => q.view).map(q => q.t), c.dur];
      const still = Math.max(...vt.slice(1).map((v, i) => v - vt[i]));
      if (still > 14) console.log(`   ملاحظة: ${c.id} فيه صورة ثابتة ${still.toFixed(1)}ث`);
    }
  });
  t(`${L.key}: لا علامات توليد ظاهرة للمستخدم`, () => {
    for (const s of [...L.chapters.flatMap(c => c.beats.map(b => b.text)), ...Object.values(L.clips).map(c => c.text), ...L.faqs.map(f => f.a), ...quizzes.map(q => q.ask)]) assert.ok(!/[{}<>]/.test(s), s);
  });
  const media = path.join(root, 'uploads', 'lectures', L.dir);
  if (!fs.existsSync(media)) { console.log(`- ${L.key}: مجلد الوسائط غير موجود هنا، تُخطّى فحصه`); continue; }
  t(`${L.key}: كل صورة وصوت مذكور موجود`, () => {
    const have = new Set(fs.readdirSync(media)), src = fs.readFileSync(path.join(root, 'src/components/roleplay/lecture/Scenes.tsx'), 'utf8');
    const views = [...L.chapters.flatMap(c => c.cues.map(q => q.view)), ...L.faqs.map(f => f.view), ...Object.values(L.views).map(v => v.view)].filter(Boolean);
    const need = new Set([...L.chapters.map(c => c.audio), ...Object.values(L.clips).map(c => c.file), ...Object.values(L.slides),
      ...views.filter(v => v.kind === 'slide').map(v => `s${String(v.n).padStart(2, '0')}.webp`), ...quizzes.filter(q => q.slide).map(q => `s${String(q.slide).padStart(2, '0')}.webp`),
      ...quizzes.flatMap(q => q.cases ?? []).map(c => `p-${c.img}.webp`), ...[...src.matchAll(/'(x-[a-z]+)'/g)].map(m => `${m[1]}.webp`),
      ...['open', 'point', 'finger', 'calm', 'listen', 'think', 'yay', 'hold', 'v0', 'v1', 'v2', 'v3', 'v4', 'v5', 'v6', 'blink'].map(p => `t-${p}.webp`), ...['front', 'side', 'top', 'maker'].map(p => `k-${p}.webp`), 'x-stage.webp', 'x-voltfast.webp']);
    const miss = [...need].filter(f => !have.has(f));
    assert.deepEqual(miss, []);
    for (const v of views.filter(v => v.kind === 'slide')) for (const r of [v.cam, v.focus, v.pop, ...(v.ink ?? []).map(i => i.r)].filter(Boolean)) assert.ok(r.every(x => x >= -0.01 && x <= 1.01) && r[0] + r[2] <= 1.02 && r[1] + r[3] <= 1.02, `سلايد ${v.n}: ${r}`);
    for (const k of quizzes.flatMap(q => [q.askClip, q.okClip, q.noClip]).filter(Boolean)) assert.ok(L.clips[k], k);
    for (const k of ['open', 'thinking', 'resume', 'judging', 'skip', 'bye']) assert.ok(L.clips[k], k);
  });
}
console.log(`\nنجح ${n} اختباراً`);
