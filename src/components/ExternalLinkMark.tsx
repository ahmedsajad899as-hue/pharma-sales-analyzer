import { useEffect, useMemo, useState } from 'react';
import { useAuth } from '../context/AuthContext';

/**
 * علامة صغيرة بجانب اسم المندوب: هل هو مربوط باسم في دوفايد (D) / ميركاتو (M)؟
 * ممتلئة خضراء = مربوط (التلميح يذكر الاسم/الأسماء)، مفرّغة حمراء = غير مربوط.
 * المصدر: GET /api/scientific-reps/external-links (server/lib/externalRepNames.js).
 * الربط والتعديل من السوبر أدمن ← «ربط دوفايد وميركاتو».
 */

const API = import.meta.env.VITE_API_URL || '';

export type ExtSource = 'dofied' | 'mercato';
export interface ExtLinkInfo {
  dofied: { linked: boolean; names: string[]; visits?: number; ref?: { id: string | null; name: string | null } };
  mercato: { linked: boolean; names: string[] };
}
interface Sources { dofied: { names: number; evidenceReps: number }; mercato: { names: number } }

const LABEL: Record<ExtSource, { letter: string; name: string }> = {
  dofied: { letter: 'D', name: 'دوفايد' },
  mercato: { letter: 'M', name: 'ميركاتو' },
};

/** حالة الربط لقائمة معرّفات — حسابات (userIds) أو سجلات مندوبين (repIds). */
export function useExternalRepLinks(kind: 'userIds' | 'repIds', ids: number[], enabled = true) {
  const [nonce, setNonce] = useState(0); // reload() بعد ربط مندوب من التنبيه (RepLinkPrompt)
  const { token } = useAuth();
  const key = useMemo(() => [...new Set(ids.filter(n => Number.isInteger(n) && n > 0))].sort((a, b) => a - b).join(','), [ids]);
  const [state, setState] = useState<{ byId: Record<number, ExtLinkInfo | null>; sources: Sources | null }>({ byId: {}, sources: null });
  useEffect(() => {
    if (!enabled || !key || !token) return;
    let alive = true;
    fetch(`${API}/api/scientific-reps/external-links?${kind}=${key}`, { headers: { Authorization: `Bearer ${token}` } })
      .then(r => r.json())
      .then(j => {
        if (!alive || !j?.success) return;
        setState({ byId: kind === 'userIds' ? j.data.users : j.data.reps, sources: j.data.sources });
      })
      .catch(() => { /* علامة تجميلية — فشلها لا يُظهر شيئاً */ });
    return () => { alive = false; };
  }, [kind, key, token, enabled, nonce]);

  /** هل للمصدر بيانات أصلاً؟ بلا أسماء دوفايد مسجَّلة لا معنى لعلامة «غير مربوط». */
  const known = (source: ExtSource) => {
    const s = state.sources;
    if (!s) return false;
    return source === 'dofied' ? s.dofied.names > 0 || s.dofied.evidenceReps > 0 : s.mercato.names > 0;
  };
  return { byId: state.byId, known, reload: () => setNonce(n => n + 1) };
}

export function ExternalLinkMark({ source, info, known, quiet = false }: {
  source: ExtSource; info: ExtLinkInfo | null | undefined; known: boolean;
  /** هادئ: لا شيء للمربوط، ونقطة حمراء صغيرة فقط لغير المربوط. قاعدة المستخدم 2026-12-31: صفحة المبيعات كلها (والمحافظات) = ميركاتو، والكولات = دوفايد */
  quiet?: boolean;
}) {
  if (!known || info === undefined) return null;
  const s = info?.[source];
  const linked = !!s?.linked;
  const { letter, name } = LABEL[source];
  if (quiet) {
    if (linked) return null;
    const t = `غير مربوط بأي اسم في ${name}`;
    return <span title={t} aria-label={t} style={{ display: 'inline-block', width: 9, height: 9, borderRadius: '50%', background: '#ef4444', marginInlineStart: 5, verticalAlign: 'middle', flexShrink: 0 }} />;
  }
  const title = linked
    ? (s!.names.length ? `مربوط باسم في ${name}: ${s!.names.join('، ')}` : `مربوط بـ${name} (زياراته نازلة من ملفات ${name})`)
    : `غير مربوط بأي اسم في ${name}`;
  return (
    <span
      title={title}
      aria-label={title}
      style={{
        display: 'inline-flex', alignItems: 'center', justifyContent: 'center', verticalAlign: 'middle',
        width: 15, height: 15, borderRadius: '50%', marginInlineStart: 5, flexShrink: 0,
        fontSize: 8.5, fontWeight: 800, lineHeight: 1, fontFamily: 'system-ui, sans-serif',
        background: linked ? '#16a34a' : 'transparent',
        color: linked ? '#fff' : '#dc2626',
        border: linked ? '1px solid #16a34a' : '1px dashed #f87171',
      }}
    >{letter}</span>
  );
}

type RepLinks = ReturnType<typeof useExternalRepLinks>;
const SOURCES: ExtSource[] = ['dofied', 'mercato'];

/** صف المندوب عند مدير الشركة: زرّا دوفايد وميركاتو — نقطة خضراء مربوط، حمراء غير مربوط. الضغط يفتح الحساب. */
export function ExternalLinkPills({ links, id, onOpen }: { links: RepLinks; id: number; onOpen?: () => void }) {
  const info = links.byId[id];
  if (info === undefined) return null;
  const Tag = onOpen ? 'button' : 'span'; // على الهاتف داخل زر الصف نفسه
  return (
    <span className="xl-pills">
      {SOURCES.filter(links.known).map(s => {
        const { name } = LABEL[s], on = !!info?.[s].linked, names = info?.[s].names ?? [];
        const title = on ? `مربوط بـ${name}${names.length ? `: ${names.join('، ')}` : ''}` : `غير مربوط بـ${name}`;
        return <Tag key={s} {...(onOpen ? { type: 'button' as const, onClick: onOpen } : {})} className={on ? 'is-on' : 'is-off'} title={title} aria-label={title}>{name}</Tag>;
      })}
    </span>
  );
}

/** أعلى القائمة: كم غير مربوط بكل مصدر، والضغط يعرضهم وحدهم. */
export function ExternalLinkFilter({ links, ids, value, onChange }: { links: RepLinks; ids: number[]; value: ExtSource | null; onChange: (v: ExtSource | null) => void }) {
  const loaded = ids.filter(id => links.byId[id] !== undefined);
  if (!loaded.length) return null;
  return (
    <div className="xl-pills xl-filter" role="group" aria-label="الربط بدوفايد وميركاتو">
      {SOURCES.filter(links.known).map(s => {
        const off = loaded.filter(id => !links.byId[id]?.[s].linked).length;
        return (
          <button key={s} type="button" className={off ? 'is-off' : 'is-on'} aria-pressed={value === s} disabled={!off && value !== s} onClick={() => onChange(value === s ? null : s)}>
            {LABEL[s].name}: {off ? `${off} غير مربوط` : 'الكل مربوط'}
          </button>
        );
      })}
    </div>
  );
}

/** سطر شرح صغير تحت الشرائح. */
export function ExternalLinkLegend({ source }: { source: ExtSource }) {
  const { name } = LABEL[source];
  const no = { linked: false, names: [] };
  const info = (v: typeof no): ExtLinkInfo => ({ dofied: v, mercato: v });
  return (
    <div style={{ display: 'flex', alignItems: 'center', gap: 4, fontSize: 10.5, color: 'var(--c-text-muted, #94a3b8)', marginTop: 6 }}>
      <ExternalLinkMark source={source} info={info(no)} known quiet /> غير مربوط بـ{name}
    </div>
  );
}
