// ════════════════════════════════════════════════════════════════════════════
// liveVisit.ts — المكالمة الصوتية الحيّة لمحاكاة الزيارة (Gemini Live عبر WebSocket).
//
// المايك ← 16kHz PCM ← الخادم الصوتي ← 24kHz PCM ← السماعة، مع كتابة كلام الطرفين
// وتسجيل الاثنين في ملف واحد. التوكن مؤقت لجلسة واحدة وكل إعداد «الطبيب» مقفول فيه
// (server/modules/roleplay) فلا يظهر توجيهه السري هنا.
//
// ⚠️ prepare() يجب أن تُستدعى من ضغطة المستخدم مباشرة: الآيفون لا يفتح الصوت خارجها.
// ════════════════════════════════════════════════════════════════════════════

export interface Turn { role: 'rep' | 'doctor'; text: string }
export type EndReason = 'doctor' | 'rep' | 'time' | 'lost';
export interface VisitResult {
  reason: EndReason; transcript: Turn[]; durationSec: number; outcome: string | null;
  usage: { input: number; output: number }; audio: Blob | null;
}
interface Callbacks {
  onReady: () => void;
  onTurns: (t: Turn[]) => void;
  onEnd: (r: VisitResult) => void;
}

const WS_URL = 'wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContentConstrained';
const IN_RATE = 16000;
const OUT_RATE = 24000;
const CHUNK = IN_RATE / 10; // 100ms

const WORKLET = `registerProcessor('mic-tap', class extends AudioWorkletProcessor {
  process(inputs) { const c = inputs[0][0]; if (c) this.port.postMessage(c.slice(0)); return true; }
});`;

/** سبب رفض المايك بكلام يفهمه المندوب. */
export function micErrorText(e: unknown): string {
  const n = (e as DOMException)?.name;
  if (n === 'NotAllowedError' || n === 'SecurityError') return 'المايك مرفوض. اسمح للتطبيق باستعمال المايك من إعدادات المتصفح، أو جرّب الزيارة كتابةً.';
  if (n === 'NotFoundError') return 'لم نجد مايك في هذا الجهاز. جرّب الزيارة كتابةً.';
  if (n === 'NotReadableError') return 'المايك مشغول بتطبيق آخر (مكالمة مثلاً). أغلقه ثم حاول مرة ثانية.';
  return 'تعذّر تشغيل المايك في هذا المتصفح. جرّب الزيارة كتابةً.';
}

const toBase64 = (a: Int16Array) => {
  const b = new Uint8Array(a.buffer, a.byteOffset, a.byteLength);
  let s = '';
  for (let i = 0; i < b.length; i++) s += String.fromCharCode(b[i]);
  return btoa(s);
};

/** تصغير معدل العيّنات بمتوسط النافذة (يكفي للكلام ويمنع التشويش العالي). */
export class Downsampler {
  private rest: Float32Array = new Float32Array(0);
  private pos = 0;
  private ratio: number;
  constructor(from: number, to: number) { this.ratio = from / to; }
  push(input: Float32Array): Int16Array {
    const buf = new Float32Array(this.rest.length + input.length);
    buf.set(this.rest); buf.set(input, this.rest.length);
    const out: number[] = [];
    let p = this.pos;
    while (p + this.ratio <= buf.length) {
      const a = Math.floor(p), b = Math.max(a + 1, Math.floor(p + this.ratio));
      let sum = 0;
      for (let i = a; i < b; i++) sum += buf[i];
      const v = Math.max(-1, Math.min(1, sum / (b - a)));
      out.push(v < 0 ? v * 0x8000 : v * 0x7fff);
      p += this.ratio;
    }
    const keep = Math.floor(p);
    this.rest = buf.slice(keep); this.pos = p - keep;
    return Int16Array.from(out);
  }
}

/** يضيف مقطعاً مكتوباً للمحادثة. كتابة كلام المندوب قد تتأخر عن بدء رد الطبيب فتوضع قبله. */
export function addFragment(turns: Turn[], role: Turn['role'], text: string, doctorOpen: boolean): void {
  if (!text) return;
  const last = turns[turns.length - 1];
  if (last?.role === role) { last.text += text; return; }
  if (role === 'rep' && last?.role === 'doctor' && doctorOpen) {
    const prev = turns[turns.length - 2];
    if (prev?.role === 'rep') prev.text += text;
    else turns.splice(turns.length - 1, 0, { role, text });
    return;
  }
  turns.push({ role, text });
}

export class LiveVisit {
  private ctx!: AudioContext;
  private stream!: MediaStream;
  private ws: WebSocket | null = null;
  private out!: GainNode;
  private mix!: MediaStreamAudioDestinationNode;
  private micMeter!: AnalyserNode;
  private outMeter!: AnalyserNode;
  private recorder: MediaRecorder | null = null;
  private recorded: Blob[] = [];
  private playing = new Set<AudioBufferSourceNode>();
  private nextAt = 0;
  private turns: Turn[] = [];
  private doctorOpen = false;
  private ready = false;
  private ending = false;
  private done = false;
  private started = 0;
  private outcome: string | null = null;
  private usage = { input: 0, output: 0 };
  private timers: number[] = [];
  private lock: { release: () => Promise<void> } | null = null;
  private cb: Callbacks | null = null;
  muted = false;

  /** يفتح الصوت والمايك — من ضغطة المستخدم وقبل أي طلب شبكة. */
  async prepare(): Promise<void> {
    const Ctx = window.AudioContext ?? (window as any).webkitAudioContext;
    this.ctx = new Ctx();
    void this.ctx.resume();
    try {
      if (!navigator.mediaDevices?.getUserMedia) throw new DOMException('', 'NotSupportedError');
      this.stream = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true, channelCount: 1 },
      });
      await this.ctx.resume();
    } catch (e) { this.dispose(); throw e; }
  }

  /** مستوى الصوت 0..1 لكل طرف — للحركة على الشاشة. */
  levels(): { rep: number; doctor: number } {
    const read = (m?: AnalyserNode) => {
      if (!m) return 0;
      const d = new Uint8Array(m.fftSize);
      m.getByteTimeDomainData(d);
      let sum = 0;
      for (const v of d) sum += ((v - 128) / 128) ** 2;
      return Math.min(1, Math.sqrt(sum / d.length) * 4);
    };
    return { rep: this.muted || this.ending ? 0 : read(this.micMeter), doctor: read(this.outMeter) };
  }

  async connect(live: { token: string; model: string }, maxMinutes: number, cb: Callbacks): Promise<void> {
    this.cb = cb;
    const { ctx } = this;
    this.out = ctx.createGain();
    this.mix = ctx.createMediaStreamDestination();
    this.outMeter = ctx.createAnalyser(); this.outMeter.fftSize = 512;
    this.micMeter = ctx.createAnalyser(); this.micMeter.fftSize = 512;
    this.out.connect(ctx.destination); this.out.connect(this.mix); this.out.connect(this.outMeter);

    const mic = ctx.createMediaStreamSource(this.stream);
    mic.connect(this.micMeter); mic.connect(this.mix);
    const url = URL.createObjectURL(new Blob([WORKLET], { type: 'application/javascript' }));
    try { await ctx.audioWorklet.addModule(url); } finally { URL.revokeObjectURL(url); }
    if (this.done) return;
    const tap = new AudioWorkletNode(ctx, 'mic-tap', { numberOfOutputs: 1 });
    const silent = ctx.createGain(); silent.gain.value = 0; // بعض المتصفحات توقف العقدة إن لم تصل للمخرج
    mic.connect(tap); tap.connect(silent); silent.connect(ctx.destination);
    const down = new Downsampler(ctx.sampleRate, IN_RATE);
    let pending: number[] = [];
    tap.port.onmessage = (e) => {
      const pcm = down.push(e.data as Float32Array);
      if (!this.ready || this.done) { pending = []; return; }
      // الكتم يرسل صمتاً لا «لا شيء»: انقطاع الصوت دقيقتين يُغلق الاتصال
      for (const v of pcm) pending.push(this.muted || this.ending ? 0 : v);
      while (pending.length >= CHUNK) {
        const part = Int16Array.from(pending.splice(0, CHUNK));
        this.send({ realtimeInput: { audio: { data: toBase64(part), mimeType: `audio/pcm;rate=${IN_RATE}` } } });
      }
    };
    this.startRecorder();
    (navigator as any).wakeLock?.request('screen').then((l: any) => { if (this.done) void l.release(); else this.lock = l; }).catch(() => {});

    const ws = new WebSocket(`${WS_URL}?access_token=${encodeURIComponent(live.token)}`);
    ws.binaryType = 'arraybuffer';
    this.ws = ws;
    ws.onopen = () => this.send({ setup: { model: live.model } });
    ws.onmessage = (e) => {
      try { this.onMessage(JSON.parse(typeof e.data === 'string' ? e.data : new TextDecoder().decode(e.data))); }
      catch (err) { console.warn('[roleplay] message', err); }
    };
    ws.onclose = (e) => { if (!this.done) { console.warn('[roleplay] closed', e.code, e.reason); void this.finish(this.ending ? 'doctor' : 'lost'); } };
    // لم يبدأ خلال 20 ثانية ⇒ انقطاع لا انتظار بلا نهاية
    this.later(20_000, () => { if (!this.ready) void this.finish('lost'); });
    this.later((maxMinutes - 1) * 60_000, () => this.send({ realtimeInput: { text: '(انتهى وقت الزيارة: ودّع المندوب الآن وأنهِ الزيارة.)' } }));
    this.later(maxMinutes * 60_000, () => void this.finish('time'));
  }

  end() { void this.finish('rep'); }

  /** إغلاق بلا نتيجة (مغادرة الصفحة أو فشل البدء). */
  dispose() {
    this.done = true;
    this.timers.forEach(clearTimeout);
    this.stopPlayback();
    if (this.recorder && this.recorder.state !== 'inactive') { try { this.recorder.stop(); } catch { /* أُغلق */ } }
    try { this.ws?.close(); } catch { /* أُغلق */ }
    this.stream?.getTracks().forEach(t => t.stop());
    if (this.ctx && this.ctx.state !== 'closed') void this.ctx.close().catch(() => {});
    void this.lock?.release().catch(() => {});
    this.lock = null;
  }

  // ── داخلي ──
  private later(ms: number, fn: () => void) { this.timers.push(window.setTimeout(() => { if (!this.done) fn(); }, ms)); }
  private send(o: unknown) { if (this.ws?.readyState === WebSocket.OPEN) this.ws.send(JSON.stringify(o)); }

  private onMessage(m: any) {
    if (this.done) return;
    if (m.setupComplete) {
      this.ready = true; this.started = Date.now();
      this.send({ realtimeInput: { text: '(دخل المندوب إلى غرفتك الآن. رحّب به بكلمتين.)' } });
      this.cb?.onReady();
    }
    const u = m.usageMetadata;
    if (u) { this.usage.input += u.promptTokenCount ?? 0; this.usage.output += u.responseTokenCount ?? 0; }
    const s = m.serverContent;
    if (s) {
      let changed = false;
      if (s.interrupted) { this.stopPlayback(); this.doctorOpen = false; }
      if (s.inputTranscription?.text) { addFragment(this.turns, 'rep', s.inputTranscription.text, this.doctorOpen); changed = true; }
      if (s.outputTranscription?.text) { addFragment(this.turns, 'doctor', (this.doctorOpen ? '' : ' ') + s.outputTranscription.text, true); this.doctorOpen = true; changed = true; }
      for (const p of s.modelTurn?.parts ?? []) if (p.inlineData?.data) this.play(p.inlineData.data);
      if (s.turnComplete) this.doctorOpen = false;
      if (changed) this.cb?.onTurns(this.turns.map(t => ({ ...t })));
    }
    for (const f of m.toolCall?.functionCalls ?? []) {
      this.send({ toolResponse: { functionResponses: [{ id: f.id, name: f.name, response: { result: 'ok' } }] } });
      if (f.name === 'end_visit' && !this.ending) {
        this.ending = true;
        this.outcome = f.args?.outcome ?? null;
        this.waitThenFinish(Date.now());
      }
    }
  }

  /** بعد end_visit: ننتظر حتى يكمل الطبيب جملة الوداع، ثم ننهي. */
  private waitThenFinish(since: number) {
    const quiet = this.ctx.currentTime > this.nextAt + 0.7;
    if ((quiet && Date.now() - since > 1500) || Date.now() - since > 15_000) { void this.finish('doctor'); return; }
    this.later(200, () => this.waitThenFinish(since));
  }

  private play(b64: string) {
    const bin = atob(b64);
    const n = bin.length >> 1;
    if (!n) return;
    const buf = this.ctx.createBuffer(1, n, OUT_RATE);
    const ch = buf.getChannelData(0);
    for (let i = 0; i < n; i++) {
      const v = bin.charCodeAt(i * 2) | (bin.charCodeAt(i * 2 + 1) << 8);
      ch[i] = (v >= 0x8000 ? v - 0x10000 : v) / 0x8000;
    }
    const src = this.ctx.createBufferSource();
    src.buffer = buf; src.connect(this.out);
    const at = Math.max(this.ctx.currentTime + 0.05, this.nextAt);
    src.start(at);
    this.nextAt = at + buf.duration;
    this.playing.add(src);
    src.onended = () => this.playing.delete(src);
  }
  private stopPlayback() {
    for (const s of this.playing) { try { s.stop(); } catch { /* انتهى */ } }
    this.playing.clear(); this.nextAt = 0;
  }

  private startRecorder() {
    if (typeof MediaRecorder === 'undefined') return;
    const mime = ['audio/webm;codecs=opus', 'audio/mp4', 'audio/ogg;codecs=opus'].find(t => MediaRecorder.isTypeSupported(t));
    if (!mime) return;
    try {
      this.recorder = new MediaRecorder(this.mix.stream, { mimeType: mime, audioBitsPerSecond: 32_000 });
      this.recorder.ondataavailable = (e) => { if (e.data.size) this.recorded.push(e.data); };
      this.recorder.start(5000);
    } catch { this.recorder = null; } // التسجيل إضافة: الزيارة تكمل بدونه
  }

  private async finish(reason: EndReason) {
    if (this.done) return;
    this.done = true;
    const durationSec = this.started ? Math.round((Date.now() - this.started) / 1000) : 0;
    this.stopPlayback();
    let audio: Blob | null = null;
    const r = this.recorder;
    if (r && r.state !== 'inactive') {
      await new Promise<void>(res => { r.onstop = () => res(); r.stop(); setTimeout(res, 2000); });
      if (this.recorded.length) audio = new Blob(this.recorded, { type: r.mimeType.split(';')[0] });
    }
    this.dispose();
    this.cb?.onEnd({ reason, transcript: this.turns, durationSec, outcome: this.outcome, usage: this.usage, audio });
  }
}
