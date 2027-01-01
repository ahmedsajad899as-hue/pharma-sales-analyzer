import { useEffect, useRef, useState } from 'react';
import { useAuth } from '../context/AuthContext';
import ReportAiButton from '../components/ReportAiButton';
import { exportExcel, renderImages, downloadImages, fmtCell, type AskSection } from '../lib/askExport';
import './SmartAskPage.css';

// ════════════════════════════════════════════════════════════════════════════
// «اسأل بياناتك» — يكتب المستخدم ما يريد، فيظهر نصاً أو جدولاً/إكسل أو صورة.
// السيرفر: server/modules/smart-ask + server/lib/smartQuery.js
// ════════════════════════════════════════════════════════════════════════════

const API = import.meta.env.VITE_API_URL || '';
type Format = 'text' | 'excel' | 'image';
interface Answer {
  status: 'ok' | 'clarify' | 'unsupported'; message?: string; options?: string[];
  title?: string; format?: Format; sections?: AskSection[]; notes?: string[]; plan?: unknown;
}
interface Turn { id: number; q: string; answer?: Answer; error?: string }

const EXAMPLES = [
  'اريد اكسل بمبيعات POTAFAST لشهر 11 و 12 للمذاخر في بغداد والمحافظات، كل مذخر شكد سحب، ومنو المذاخر الي ما سحبت نهائياً',
  'شكد مجموع المبيع والارجاع لكل شركة هذا الشهر؟',
  'صورة بأعلى 20 صيدلية شراءً الشهر الماضي مع المنطقة',
  'منو الأطباء الي ما انزاروا هذا الشهر؟',
];
const PREVIEW = 100;

function Images({ section, title }: { section: AskSection; title: string }) {
  const [urls, setUrls] = useState<string[]>([]);
  const blobs = useRef<Blob[]>([]);
  useEffect(() => {
    let dead = false; let made: string[] = [];
    renderImages(section).then(b => {
      if (dead) return;
      blobs.current = b; made = b.map(x => URL.createObjectURL(x)); setUrls(made);
    });
    return () => { dead = true; made.forEach(u => URL.revokeObjectURL(u)); };
  }, [section]);
  return (
    <div className="ask-images">
      {urls.map((u, i) => <img key={u} src={u} alt={`${section.title} ${i + 1}`} />)}
      {urls.length > 0 && <button className="ask-btn" onClick={() => downloadImages(title, blobs.current)}>تنزيل الصورة</button>}
    </div>
  );
}

function SectionTable({ s }: { s: AskSection }) {
  const [all, setAll] = useState(false);
  const rows = all ? s.rows : s.rows.slice(0, PREVIEW);
  if (!s.rows.length) return <p className="ask-empty">لا توجد بيانات مطابقة لهذا الطلب.</p>;
  return (
    <>
      <div className="ask-table-wrap">
        <table className="ask-table">
          <thead><tr>{s.columns.map(c => <th key={c.key}>{c.label}</th>)}</tr></thead>
          <tbody>
            {rows.map((r, i) => (
              <tr key={i}>{r.map((v, j) => (
                <td key={j} className={`${s.columns[j].type !== 'text' ? 'num' : ''}${s.columns[j].type === 'status' && v === 'لا' ? ' no' : ''}`}><bdi>{fmtCell(v)}</bdi></td>
              ))}</tr>
            ))}
          </tbody>
          {s.totals && <tfoot><tr>{s.totals.map((v, j) => <td key={j} className={s.columns[j].type !== 'text' ? 'num' : ''}><bdi>{fmtCell(v)}</bdi></td>)}</tr></tfoot>}
        </table>
      </div>
      {!all && s.rows.length > PREVIEW && <button className="ask-link" onClick={() => setAll(true)}>عرض كل الصفوف ({s.rows.length.toLocaleString('en-US')})</button>}
    </>
  );
}

function Result({ a, q, onAsk }: { a: Answer; q: string; onAsk: (q: string) => void }) {
  const [view, setView] = useState<Format>(a.format ?? 'text');
  const [copied, setCopied] = useState(false);
  if (a.status !== 'ok') {
    return (
      <div className="ask-card">
        <p className="ask-msg">{a.message}</p>
        {!!a.options?.length && <div className="ask-chips">{a.options.map(o => <button key={o} className="ask-chip" onClick={() => onAsk(o)}>{o}</button>)}</div>}
        {a.message && <ReportAiButton feature="smart-ask" question={q} content={a.message} />}
      </div>
    );
  }
  const sections = a.sections ?? [];
  const title = a.title || 'بيانات';
  const copy = async () => {
    const text = sections.map(s => `${s.title}\n${s.basis[0] ?? ''}\n${s.text}`).join('\n\n');
    try { await navigator.clipboard.writeText(text); setCopied(true); setTimeout(() => setCopied(false), 1800); } catch { /* المتصفح منع النسخ */ }
  };
  return (
    <div className="ask-card">
      <div className="ask-head">
        <h3>{title}</h3>
        <div className="ask-actions">
          <div className="ask-seg" role="group" aria-label="طريقة العرض">
            {([['text', 'نص'], ['excel', 'جدول'], ['image', 'صورة']] as const).map(([k, l]) => (
              <button key={k} aria-pressed={view === k} className={view === k ? 'on' : ''} onClick={() => setView(k)}>{l}</button>
            ))}
          </div>
          <button className="ask-btn" onClick={copy}>{copied ? 'تم النسخ' : 'نسخ النص'}</button>
          <button className="ask-btn primary" onClick={() => exportExcel(title, sections)}>تنزيل إكسل</button>
        </div>
      </div>
      {a.notes?.map(n => <p key={n} className="ask-note">{n}</p>)}
      {sections.map((s, i) => (
        <section key={i} className="ask-section">
          {(sections.length > 1 || s.title !== title) && <h4>{s.title}</h4>}
          {view === 'text' && <pre className="ask-text">{s.text}</pre>}
          {view === 'excel' && <SectionTable s={s} />}
          {view === 'image' && <Images section={s} title={sections.length > 1 ? s.title : title} />}
          <ul className="ask-basis">{s.basis.map(b => <li key={b} className={b.startsWith('⚠️') ? 'warn' : ''}>{b}</li>)}</ul>
        </section>
      ))}
      <ReportAiButton feature="smart-ask" question={q} content={[title, ...(a.notes ?? []), ...sections.map(s => `${s.title}\n${s.basis.join('\n')}\n${s.text}`)].join('\n\n')} />
    </div>
  );
}

export default function SmartAskPage() {
  const { token, user } = useAuth();
  const LS = `smartAsk.recent.${user?.id ?? ''}`;
  const [turns, setTurns] = useState<Turn[]>([]);
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [secs, setSecs] = useState(0);
  const [recent, setRecent] = useState<string[]>(() => { try { return JSON.parse(localStorage.getItem(LS) || '[]'); } catch { return []; } });
  const end = useRef<HTMLDivElement>(null);
  const inFlight = useRef(false);

  useEffect(() => {
    if (!busy) return;
    setSecs(0);
    const t = setInterval(() => setSecs(s => s + 1), 1000);
    return () => clearInterval(t);
  }, [busy]);
  useEffect(() => { if (turns.length) end.current?.scrollIntoView({ behavior: 'smooth', block: 'nearest' }); }, [turns]);

  const ask = async (raw: string) => {
    const q = raw.trim();
    if (!q || inFlight.current) return;
    inFlight.current = true;
    const id = Date.now();
    const history = turns.filter(t => t.answer).slice(-3).map(t => ({ q: t.q, plan: t.answer!.plan, asked: t.answer!.status === 'clarify' ? t.answer!.message : undefined }));
    setTurns(ts => [...ts, { id, q }]);
    setText(''); setBusy(true);
    const nextRecent = [q, ...recent.filter(r => r !== q)].slice(0, 12);
    setRecent(nextRecent);
    try { localStorage.setItem(LS, JSON.stringify(nextRecent)); } catch { /* التخزين ممتلئ */ }
    const done = (patch: Partial<Turn>) => setTurns(ts => ts.map(t => (t.id === id ? { ...t, ...patch } : t)));
    try {
      const r = await fetch(`${API}/api/smart-ask`, {
        method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` }, body: JSON.stringify({ question: q, history }),
      });
      const j = await r.json().catch(() => null);
      if (!r.ok || !j?.data) { done({ error: j?.error || 'تعذّر الاتصال بالسيرفر. حاول مجدداً.' }); setText(q); return; }
      const a = j.data as Answer;
      done({ answer: a });
      // طلب إكسل صراحةً ⇒ ينزل فوراً، والزر يبقى لإعادة التنزيل
      if (a.status === 'ok' && a.format === 'excel' && a.sections?.some(s => s.rows.length)) await exportExcel(a.title || 'بيانات', a.sections);
    } catch { done({ error: 'تعذّر الاتصال بالسيرفر. حاول مجدداً.' }); setText(q); }
    finally { inFlight.current = false; setBusy(false); }
  };

  const suggestions = recent.length ? recent : EXAMPLES;
  return (
    <div className="ask-page" dir="rtl">
      {!turns.length && (
        <div className="ask-intro">
          <h2>اكتب المعلومة أو الإكسل الذي تحتاجه</h2>
          <p>المبيعات والإرجاع، المذاخر والصيدليات، رصيد المذاخر، وزيارات الأطباء والصيدليات. الأرقام تُحسب من ملفاتك المفعّلة.</p>
          <h4>{recent.length ? 'طلباتك السابقة' : 'أمثلة'}</h4>
          <div className="ask-examples">{suggestions.map(s => <button key={s} onClick={() => setText(s)}>{s}</button>)}</div>
        </div>
      )}
      {turns.map(t => (
        <div key={t.id} className="ask-turn">
          <div className="ask-q">{t.q}</div>
          {t.answer && <Result a={t.answer} q={t.q} onAsk={ask} />}
          {t.error && <div className="ask-card error" role="alert">{t.error}</div>}
          {!t.answer && !t.error && <div className="ask-card ask-wait" role="status">{secs < 8 ? 'أفهم الطلب' : 'أجمع البيانات من الملفات'} … {secs} ث</div>}
        </div>
      ))}
      <div ref={end} />
      <form className="ask-form" onSubmit={e => { e.preventDefault(); ask(text); }}>
        <textarea
          value={text} rows={2} maxLength={1500} aria-label="اكتب طلبك"
          placeholder={turns.length ? 'عدّل على الطلب السابق (مثلاً: نفسه بس بغداد) أو اكتب طلباً جديداً' : 'مثلاً: اكسل بمبيعات POTAFAST لشهر 11 لكل مذخر'}
          onChange={e => setText(e.target.value)}
          onKeyDown={e => { if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); ask(text); } }}
        />
        <div className="ask-form-btns">
          <button type="submit" className="ask-btn primary" disabled={busy || !text.trim()}>إرسال</button>
          {turns.length > 0 && <button type="button" className="ask-btn" disabled={busy} onClick={() => setTurns([])}>طلب جديد</button>}
        </div>
      </form>
    </div>
  );
}
