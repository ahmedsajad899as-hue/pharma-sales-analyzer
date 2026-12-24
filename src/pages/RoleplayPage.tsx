import { useCallback, useEffect, useRef, useState } from 'react';
import { usePageReshow } from '../hooks/usePageReshow';
import { useBackHandler } from '../hooks/useBackHandler';
import { usePageActive } from '../context/PageActiveContext';
import { LiveVisit, micErrorText } from '../lib/liveVisit';
import VisitStage from '../components/roleplay/VisitStage';
import VisitReport, { SessionList } from '../components/roleplay/VisitReport';
import { CardView, CardsTab } from '../components/roleplay/CardEditor';
import { ExamsTab, TeamTab } from '../components/roleplay/TeamTabs';
import LecturesTab from '../components/roleplay/lecture/LecturesTab';
import { VisitFields, type VisitForm } from '../components/roleplay/VisitFields';
import { ErrorNote, ScoreBadge, fmtDate, useRoleplayApi, type Boot, type MyExam, type RpItem, type SessionFull, type SessionRow, type Started } from '../components/roleplay/shared';
import './RoleplayPage.css';

// ════════════════════════════════════════════════════════════════════════════
// «محاكاة الزيارة» — المندوب العلمي يزور طبيباً افتراضياً يتكلم معه بالصوت (أو كتابةً)،
// ثم يأخذ تقييماً مفصّلاً. المدير يكتب بطاقات الايتمات، يرسل اختبارات، ويرى نتائج فريقه.
// ════════════════════════════════════════════════════════════════════════════

type Tab = 'lectures' | 'train' | 'mine' | 'cards' | 'team' | 'exams';
const PREF = 'roleplay_visit_prefs';
const loadPrefs = (): Partial<VisitForm> => { try { return JSON.parse(localStorage.getItem(PREF) || '{}'); } catch { return {}; } };

export default function RoleplayPage() {
  const { call } = useRoleplayApi();
  const active = usePageActive();
  const [boot, setBoot] = useState<Boot | null>(null);
  const [error, setError] = useState('');
  const [tab, setTab] = useState<Tab>('train');
  const [form, setForm] = useState<VisitForm | null>(null);
  const [mine, setMine] = useState<SessionRow[] | null>(null);
  const [starting, setStarting] = useState('');
  const [visit, setVisit] = useState<{ started: Started; live: LiveVisit | null } | null>(null);
  const [report, setReport] = useState<{ id: number; data?: SessionFull } | null>(null);
  const [card, setCard] = useState<RpItem | null>(null);
  const [repId, setRepId] = useState<number | null>(null);
  const ref = useRef<HTMLDivElement>(null);

  const load = useCallback(async () => {
    try {
      const b = await call<Boot>('/bootstrap');
      setBoot(b); setError('');
      setForm(f => {
        const p = f ?? { itemId: null, specialty: b.specialties[0], persona: 'friendly', gender: 'random', difficulty: 'easy', ...loadPrefs() };
        const ready = b.items.filter(i => i.ready);
        return { ...p, itemId: ready.some(i => i.id === p.itemId) ? p.itemId : ready.length === 1 ? ready[0].id : null };
      });
    } catch (e: any) { setError(e.message); }
  }, [call]);
  useEffect(() => { void load(); }, [load]);
  usePageReshow(ref, () => { if (!visit) void load(); });
  useEffect(() => {
    if (tab !== 'mine' || report) return;
    call<SessionRow[]>('/sessions').then(setMine).catch(e => setError(e.message));
  }, [tab, report, call]);
  useBackHandler([[active && report, () => setReport(null)]]);

  const start = async (channel: 'voice' | 'text', exam?: MyExam) => {
    if (starting || !form) return;
    setError(''); setStarting(exam ? `exam-${exam.id}` : channel);
    let live: LiveVisit | null = null;
    try {
      if (channel === 'voice') {
        // المايك أولاً ومن الضغطة نفسها: رفضه لا يستهلك محاولة
        live = new LiveVisit();
        try { await live.prepare(); } catch (e) { live = null; throw new Error(micErrorText(e)); }
      }
      const started = await call<Started>('/sessions', { json: exam ? { examId: exam.id, channel } : { ...form, channel } });
      if (!exam) localStorage.setItem(PREF, JSON.stringify(form));
      setVisit({ started, live });
    } catch (e: any) { live?.dispose(); setError(e.message); }
    finally { setStarting(''); }
  };

  const openTab = (t: Tab) => { setTab(t); setReport(null); setCard(null); setRepId(null); setError(''); };
  const open = (id: number) => setReport({ id });
  const left = boot ? Math.max(0, boot.limit.max - boot.limit.used) : 0;
  const tabs: [Tab, string][] = boot?.isManager
    ? [['train', 'تدريب'], ['lectures', 'المحاضرات'], ['team', 'نتائج الفريق'], ['exams', 'الاختبارات'], ['cards', 'البطاقات العلمية'], ['mine', 'زياراتي']]
    : [['train', 'تدريب'], ['lectures', 'المحاضرات'], ['mine', 'زياراتي'], ['cards', 'ادرس الايتم']];

  let body = null;
  if (!boot || !form) body = error ? null : <div className="rp-loading"><span className="rp-spin" /></div>;
  else if (report) body = <VisitReport id={report.id} initial={report.data} boot={boot} onBack={() => { setReport(null); }} />;
  else if (tab === 'lectures') body = <LecturesTab isManager={boot.isManager} call={call} onPractice={(itemId) => {
    // من نهاية المحاضرة إلى طبيب عن نفس الايتم (إن كانت له بطاقة علمية)
    if (boot.items.some(i => i.id === itemId && i.ready)) setForm(f => f && { ...f, itemId });
    openTab('train');
  }} />;
  else if (tab === 'cards') body = card
    ? <CardView key={card.id} item={card} isManager={boot.isManager} onBack={() => setCard(null)} onSaved={() => void load()} />
    : <CardsTab boot={boot} onOpen={setCard} />;
  else if (tab === 'team') body = <TeamTab boot={boot} onOpen={open} repId={repId} setRepId={setRepId} />;
  else if (tab === 'exams') body = <ExamsTab boot={boot} onOpen={open} />;
  else if (tab === 'mine') body = mine ? <SessionList rows={mine} boot={boot} onOpen={open} empty="لم تعمل أي زيارة بعد. ابدأ من «تدريب»." /> : <div className="rp-loading"><span className="rp-spin" /></div>;
  else body = (
    <div className="rp-stack">
      {boot.myExams.filter(e => e.state !== 'expired').map(e => (
        <section key={e.id} className={`rp-panel rp-exam ${e.state === 'open' ? 'is-open' : ''}`}>
          <div className="rp-exam__head">
            <div>
              <h3>اختبار: {e.itemName}</h3>
              <p className="rp-muted">{[`طبيب ${e.specialty}`, `مستوى ${boot.difficulties.find(d => d.id === e.difficulty)?.label}`, `النجاح من ${e.passScore}`, `من ${e.by}`, e.dueAt && `آخر موعد ${fmtDate(e.dueAt)}`].filter(Boolean).join(' · ')}</p>
              {e.note && <p>{e.note}</p>}
            </div>
            {e.state === 'done' && <ScoreBadge value={e.score} />}
          </div>
          {e.state === 'open'
            ? <><p className="rp-muted">محاولة واحدة مقيّمة وبلا تلميحات. اختر مكاناً هادئاً قبل أن تبدأ.</p>
              <div className="rp-actions">
                <button className="btn btn--primary" disabled={!!starting} onClick={() => void start('voice', e)}>{starting === `exam-${e.id}` ? 'نجهّز العيادة…' : 'بدء الاختبار'}</button>
                <button className="btn btn--secondary" disabled={!!starting} onClick={() => void start('text', e)}>المايك لا يعمل؟ اختبار كتابةً</button>
              </div></>
            : <button className="btn btn--secondary" onClick={() => open(e.sessionId!)}>عرض التقييم</button>}
        </section>
      ))}
      <section className="rp-panel rp-stack">
        <h2>زيارة تدريب</h2>
        {!boot.items.some(i => i.ready) ? (
          <div className="rp-empty">
            {boot.isManager ? 'لا توجد بطاقات علمية بعد. أضف بطاقة لايتم واحد على الأقل ليبدأ التدريب.' : 'لم يُضف مديرك بطاقات علمية لايتماتك بعد.'}
            {boot.isManager && <button className="btn btn--primary" onClick={() => openTab('cards')}>إضافة بطاقة</button>}
          </div>
        ) : <>
          <VisitFields boot={boot} value={form} onChange={setForm} />
          <div className="rp-actions">
            <button className="btn btn--primary rp-go" disabled={!form.itemId || !!starting || !left} onClick={() => void start('voice')}>{starting === 'voice' ? 'نجهّز العيادة…' : 'ادخل على الطبيب'}</button>
            <button className="btn btn--secondary" disabled={!form.itemId || !!starting || !left} onClick={() => void start('text')}>{starting === 'text' ? 'نجهّز العيادة…' : 'زيارة كتابةً'}</button>
          </div>
          <p className="rp-muted">
            {left ? `باقي لك اليوم ${left} من ${boot.limit.max} زيارات تدريب.` : 'وصلت حد زيارات اليوم. يتجدد غداً.'} السماعات تعطيك صوتاً أوضح.
            تُسجَّل الزيارة صوتاً ونصاً ويراها مدراؤك، ويُحذف الصوت بعد 30 يوماً.
          </p>
        </>}
      </section>
    </div>
  );

  return (
    <div className="rp-page notranslate" translate="no" dir="rtl" ref={ref}>
      <nav className="rp-tabs" aria-label="أقسام الصفحة">
        {boot && tabs.map(([id, l]) => <button key={id} aria-current={tab === id ? 'page' : undefined} className={tab === id ? 'is-on' : ''} onClick={() => openTab(id)}>{l}</button>)}
      </nav>
      <ErrorNote text={error} />
      {!boot && error && <button className="btn btn--secondary rp-back" onClick={() => void load()}>إعادة المحاولة</button>}
      {body}
      {visit && boot && (
        <VisitStage key={visit.started.id} visit={visit.started} live={visit.live} call={call}
          persona={boot.personas.find(p => p.id === visit.started.persona)} difficulty={boot.difficulties.find(d => d.id === visit.started.difficulty)}
          onDone={(s) => { setVisit(null); setReport({ id: s.id, data: s }); void load(); }}
          onClose={() => { setVisit(null); void load(); }} />
      )}
    </div>
  );
}
