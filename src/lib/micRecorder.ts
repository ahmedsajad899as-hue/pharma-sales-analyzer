// micRecorder.ts — تسجيل مقطع قصير من المايك (سؤال أو تحدي في المحاضرة الحيّة) كملف جاهز للرفع.
import { micErrorText } from './liveVisit';

export const micMessage = (e: unknown) => micErrorText(e).replace('جرّب الزيارة كتابةً', 'اكتب كلامك بدلاً منه');

export class MicRecorder {
  private stream!: MediaStream;
  private rec!: MediaRecorder;
  private ctx: AudioContext | null = null;
  private meter: AnalyserNode | null = null;
  private parts: Blob[] = [];
  private startedAt = 0;
  private peak = 0;

  /** يُستدعى من ضغطة المستخدم مباشرة (شرط الآيفون). */
  async start(): Promise<void> {
    if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === 'undefined') throw new DOMException('', 'NotSupportedError');
    this.stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true } });
    const mime = ['audio/webm;codecs=opus', 'audio/mp4', 'audio/ogg;codecs=opus'].find(t => MediaRecorder.isTypeSupported(t));
    this.rec = new MediaRecorder(this.stream, { ...(mime ? { mimeType: mime } : {}), audioBitsPerSecond: 32_000 });
    this.rec.ondataavailable = (e) => { if (e.data.size) this.parts.push(e.data); };
    this.rec.start(500);
    this.startedAt = Date.now();
    try {
      const Ctx = window.AudioContext ?? (window as any).webkitAudioContext;
      this.ctx = new Ctx();
      this.meter = this.ctx.createAnalyser(); this.meter.fftSize = 512;
      this.ctx.createMediaStreamSource(this.stream).connect(this.meter);
    } catch { /* المقياس للزينة: التسجيل يكمل بدونه */ }
  }

  level(): number {
    if (!this.meter) return 0.3;
    const d = new Uint8Array(this.meter.fftSize);
    this.meter.getByteTimeDomainData(d);
    let sum = 0;
    for (const v of d) sum += ((v - 128) / 128) ** 2;
    const l = Math.min(1, Math.sqrt(sum / d.length) * 5);
    this.peak = Math.max(this.peak, l);
    return l;
  }

  /** يرجع التسجيل، أو null إذا كان قصيراً جداً أو صامتاً تماماً. */
  async stop(): Promise<{ blob: Blob; seconds: number } | null> {
    const seconds = (Date.now() - this.startedAt) / 1000;
    await new Promise<void>(res => { this.rec.onstop = () => res(); this.rec.stop(); setTimeout(res, 1500); });
    const blob = new Blob(this.parts, { type: (this.rec.mimeType || 'audio/webm').split(';')[0] });
    const silent = !!this.meter && this.peak < 0.02;
    this.cancel();
    return seconds < 0.8 || !blob.size || silent ? null : { blob, seconds };
  }

  cancel(): void {
    if (this.rec && this.rec.state !== 'inactive') { try { this.rec.stop(); } catch { /* توقف */ } }
    this.stream?.getTracks().forEach(t => t.stop());
    if (this.ctx && this.ctx.state !== 'closed') void this.ctx.close().catch(() => {});
    this.ctx = null;
  }
}
