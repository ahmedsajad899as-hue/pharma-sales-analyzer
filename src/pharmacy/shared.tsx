// أدوات مشتركة بين تطبيق الصيدلية وصفحة المندوب «صيدلياتي والبونص»
import { useEffect, useRef, useState, type ReactNode } from 'react';
import './pharmacy.css';

/** نافذة تغطي الشاشة؛ رجوع الهاتف يغلقها عبر data-back-close (useBackGuard / App). */
export function Sheet({ title, onClose, children, wide }: { title: string; onClose: () => void; children: ReactNode; wide?: boolean }) {
  return (
    <div className="ph-overlay" onClick={onClose}>
      <div className={`ph-sheet${wide ? ' is-wide' : ''}`} role="dialog" aria-modal="true" aria-label={title} onClick={e => e.stopPropagation()}>
        <header><h2>{title}</h2><button type="button" className="ph-x" data-back-close aria-label="إغلاق" onClick={onClose}>×</button></header>
        <div className="ph-sheet-body">{children}</div>
      </div>
    </div>
  );
}

/** صورة خلف مصادقة. */
export function AuthImage({ url, headers, alt }: { url: string; headers: () => Record<string, string>; alt: string }) {
  const [src, setSrc] = useState('');
  const [failed, setFailed] = useState(false);
  const [zoom, setZoom] = useState(false);
  const h = useRef(headers); h.current = headers;
  useEffect(() => {
    let alive = true, made = '';
    setSrc(''); setFailed(false);
    fetch(url, { headers: h.current() }).then(r => (r.ok ? r.blob() : Promise.reject())).then(b => { if (alive) setSrc(made = URL.createObjectURL(b)); }).catch(() => alive && setFailed(true));
    return () => { alive = false; if (made) URL.revokeObjectURL(made); };
  }, [url]);
  if (failed) return <p className="ph-empty">تعذّر فتح الصورة.</p>;
  if (!src) return <div className="ph-img-wait" aria-label="جاري فتح الصورة" />;
  return (
    <div className={`ph-img${zoom ? ' is-zoom' : ''}`}>
      <button type="button" aria-label={zoom ? 'تصغير الصورة' : 'تكبير الصورة'} onClick={() => setZoom(z => !z)}><img src={src} alt={alt} /></button>
    </div>
  );
}

export function QrCode({ value }: { value: string }) {
  const [svg, setSvg] = useState('');
  useEffect(() => {
    let alive = true;
    import('qrcode-generator').then(({ default: qrcode }) => {
      const q = qrcode(0, 'M'); q.addData(value); q.make();
      if (alive) setSvg(q.createSvgTag({ cellSize: 4, margin: 8, scalable: true }));
    }).catch(() => {});
    return () => { alive = false; };
  }, [value]);
  return <div className="ph-qr" role="img" aria-label="باركود الربط" dangerouslySetInnerHTML={{ __html: svg }} />;
}

/** بطاقة «رقمي وباركودي». */
export function MyCode({ code, url, children }: { code: string; url: string; children: ReactNode }) {
  const [copied, setCopied] = useState(false);
  const copy = async () => { try { await navigator.clipboard.writeText(code); setCopied(true); setTimeout(() => setCopied(false), 1800); } catch { /* المتصفح منع النسخ: الرقم ظاهر */ } };
  return (
    <section className="ph-code">
      <QrCode value={url} />
      <div>
        <p>{children}</p>
        <strong dir="ltr">{code}</strong>
        <button type="button" className="ph-btn" onClick={copy}>{copied ? 'تم النسخ' : 'نسخ الرقم'}</button>
      </div>
    </section>
  );
}

const latin = (v: string) => v.replace(/[٠-٩]/g, d => String(d.charCodeAt(0) - 0x660)).replace(/[۰-۹]/g, d => String(d.charCodeAt(0) - 0x6f0));
export const cleanCode = (v: string) => latin(v).replace(/\D/g, '').slice(0, 6);

/** param: نوع الرمز المنتظر في الرابط — rep (مندوب) أو pharmacy (صيدلية). */
function readCode(raw: string, param: 'rep' | 'pharmacy'): string | null {
  const t = raw.trim();
  if (/^\d{6}$/.test(t)) return t;
  return new RegExp(`[?&]${param}=(\\d{6})(?:&|$)`).exec(t)?.[1] ?? null;
}

export function QrScanner({ param, onCode, onClose }: { param: 'rep' | 'pharmacy'; onCode: (code: string) => void; onClose: () => void }) {
  const video = useRef<HTMLVideoElement>(null);
  const [msg, setMsg] = useState('');
  const [blocked, setBlocked] = useState(false);
  const cb = useRef(onCode); cb.current = onCode;
  const wrong = param === 'rep' ? 'هذا ليس باركود مندوب.' : 'هذا ليس باركود صيدلية.';
  useEffect(() => {
    let alive = true, timer = 0, stream: MediaStream | null = null;
    (async () => {
      try {
        const [{ default: jsQR }, s] = await Promise.all([import('jsqr'), navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' } })]);
        stream = s;
        const v = video.current;
        if (!alive || !v) { s.getTracks().forEach(t => t.stop()); return; }
        v.srcObject = s; await v.play();
        const canvas = document.createElement('canvas');
        const ctx = canvas.getContext('2d', { willReadFrequently: true })!;
        const tick = () => {
          if (!alive) return;
          if (v.videoWidth) {
            const k = Math.min(1, 640 / Math.max(v.videoWidth, v.videoHeight));
            canvas.width = v.videoWidth * k; canvas.height = v.videoHeight * k;
            ctx.drawImage(v, 0, 0, canvas.width, canvas.height);
            const hit = jsQR(ctx.getImageData(0, 0, canvas.width, canvas.height).data, canvas.width, canvas.height);
            if (hit?.data) {
              const code = readCode(hit.data, param);
              if (code) { alive = false; cb.current(code); return; }
              setMsg(wrong);
            }
          }
          timer = window.setTimeout(tick, 180);
        };
        tick();
      } catch { stream?.getTracks().forEach(t => t.stop()); if (alive) setBlocked(true); }
    })();
    return () => { alive = false; clearTimeout(timer); stream?.getTracks().forEach(t => t.stop()); };
  }, [param, wrong]);
  return (
    <Sheet title="مسح الباركود" onClose={onClose}>
      {blocked ? <p className="ph-error">لا يمكن فتح الكاميرا. اسمح للتطبيق باستخدامها، أو اكتب الرقم.</p>
        : <div className="ph-scan"><video ref={video} muted playsInline /></div>}
      {msg && !blocked && <p className="ph-error" role="alert">{msg}</p>}
    </Sheet>
  );
}

/** خانة رقم الربط مع زر المسح. */
export function CodeInput({ label, param, action, busy, value, onChange, onSubmit }: {
  label: string; param: 'rep' | 'pharmacy'; action: string; busy: boolean; value: string; onChange: (v: string) => void; onSubmit: (code: string) => void;
}) {
  const [scan, setScan] = useState(false);
  return (
    <form className="ph-codein" onSubmit={e => { e.preventDefault(); if (value.length === 6) onSubmit(value); }}>
      <label htmlFor={`ph-code-${param}`}>{label}</label>
      <div>
        <input id={`ph-code-${param}`} inputMode="numeric" autoComplete="off" dir="ltr" value={value} onChange={e => onChange(cleanCode(e.target.value))} />
        <button type="submit" className="ph-btn is-main" disabled={busy || value.length !== 6}>{action}</button>
      </div>
      <button type="button" className="ph-btn" onClick={() => setScan(true)}>مسح الباركود بالكاميرا</button>
      {scan && <QrScanner param={param} onClose={() => setScan(false)} onCode={c => { setScan(false); onChange(c); onSubmit(c); }} />}
    </form>
  );
}
