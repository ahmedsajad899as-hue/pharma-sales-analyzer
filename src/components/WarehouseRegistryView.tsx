/**
 * قاعدة المذاخر — عرض مشترك بين صفحة موظف المكتب ولوحة السوبر أدمن.
 * كل مذخر: الاسم + المحافظة + الأسماء البديلة + المندوب التجاري.
 * تبويب «أسماء غير معروفة»: أسماء وردت في ملفات المكتب ولا تعرفها القاعدة — تُربط
 * بمذخر موجود (تصير اسماً بديلاً له) أو تُضاف مذخراً جديداً.
 */
import { useCallback, useEffect, useMemo, useState } from 'react';

interface Wh {
  id: number; name: string; province: string | null; provinceResolved: string | null;
  aliases: string[]; commercialRepId: number | null; phone: string; groupLink: string | null;
}
interface Unknown {
  /** city: مدينة الصيدليات المشترية (ميركاتو/اللكوديشن) — قرينة لا محافظة المذخر */
  name: string; region: string | null; province: string | null; city?: string | null; count: number; sources: string[];
  suggest: { id: number; name: string; province: string | null; score: number } | null;
}
interface AiProposal {
  name: string; region: string | null; province: string | null;
  warehouseId: number | null; warehouseName: string | null;
  confidence: 'high' | 'medium' | 'low'; newName: string | null; sameAs: string[];
}
const uKey = (n: { name: string; region: string | null }) => `${n.name}|${n.region ?? ''}`;
interface ProvinceFixes {
  moves: { id: number; name: string; from: string | null; to: string }[];
  merges: { keeperId: number; keeperName: string; province: string; mergeIds: number[]; mergeNames: string[]; kept: string[] }[];
}
const CONF_LABEL = { high: 'مؤكد', medium: 'مرجّح', low: 'ضعيف' } as const;

interface Props {
  /** مثل `${API}/api/warehouse-registry` */
  base: string;
  headers: () => Record<string, string>;
  /** ?officeId= للسوبر أدمن */
  query?: string;
}

const card: React.CSSProperties = { background: '#fff', border: '1px solid var(--c-border, #e5e7eb)', borderRadius: 12, padding: 14 };
const chip: React.CSSProperties = { display: 'inline-flex', alignItems: 'center', gap: 4, padding: '3px 10px', borderRadius: 14, fontSize: 12, fontWeight: 600, background: 'var(--c-accent-light, #eef2ff)', color: 'var(--c-accent, #4f46e5)', border: '1px solid #c7d2fe' };
const btn: React.CSSProperties = { padding: '5px 12px', borderRadius: 8, fontSize: 12, fontWeight: 700, cursor: 'pointer', border: '1px solid var(--c-border, #d1d5db)', background: '#fff' };
const btnPrimary: React.CSSProperties = { ...btn, background: 'var(--c-accent, #4f46e5)', color: '#fff', border: 'none' };
const input: React.CSSProperties = { padding: '5px 9px', borderRadius: 8, border: '1px solid var(--c-border, #d1d5db)', fontSize: 12, minWidth: 0 };

export default function WarehouseRegistryView({ base, headers, query = '' }: Props) {
  const [tab, setTab] = useState<'list' | 'unknown'>('list');
  const [rows, setRows] = useState<Wh[]>([]);
  const [provinces, setProvinces] = useState<string[]>([]);
  const [reps, setReps] = useState<{ id: number; name: string }[]>([]);
  const [unknown, setUnknown] = useState<Unknown[] | null>(null);
  const [totalUnknown, setTotalUnknown] = useState(0);
  const [seenAs, setSeenAs] = useState<Record<string, string[]>>({});
  const [loading, setLoading] = useState(true);
  const [err, setErr] = useState('');
  const [msg, setMsg] = useState('');
  const [search, setSearch] = useState('');
  const [prov, setProv] = useState('');
  const [adding, setAdding] = useState(false);
  const [draft, setDraft] = useState({ name: '', province: '', aliases: '' });
  const [importing, setImporting] = useState(false);
  const [ai, setAi] = useState<Map<string, AiProposal> | null>(null);
  const [aiBusy, setAiBusy] = useState(false);
  const [fixes, setFixes] = useState<ProvinceFixes | null>(null);
  const [fixBusy, setFixBusy] = useState(false);

  const q = (path = '') => `${base}${path}${query ? (path.includes('?') ? '&' : '?') + query : ''}`;
  const call = useCallback(async (path: string, method = 'GET', body?: unknown) => {
    const r = await fetch(q(path), {
      method, headers: { ...headers(), ...(body ? { 'Content-Type': 'application/json' } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
    const j = await r.json().catch(() => ({}));
    if (!r.ok || j.success === false) throw new Error(j.error || 'تعذّر الحفظ');
    return j;
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [base, query]);

  const load = useCallback(async () => {
    setLoading(true); setErr('');
    try {
      const j = await call('');
      setRows(j.warehouses); setProvinces(j.provinces); setReps(j.commercialReps);
    } catch (e: any) { setErr(e.message); }
    finally { setLoading(false); }
  }, [call]);
  const loadUnknown = useCallback(async () => {
    try {
      const j = await call('/suggestions');
      setUnknown(j.unknown); setTotalUnknown(j.totalUnknown); setSeenAs(j.seenAs ?? {});
    } catch (e: any) { setErr(e.message); setUnknown([]); }
  }, [call]);
  const loadFixes = useCallback(async () => {
    try { setFixes(await call('/province-fixes')); } catch { setFixes(null); }
  }, [call]);
  useEffect(() => { load(); loadUnknown(); loadFixes(); }, [load, loadUnknown, loadFixes]);
  const applyFixes = async () => {
    setFixBusy(true); setErr('');
    try {
      const j = await call('/province-fixes/apply', 'POST', {});
      flash(`نُقل ${j.moved} مذخر إلى محافظته · دُمج ${j.merged} مكرر`);
      if (j.errors?.length) setErr(`لم يُصحَّح ${j.errors.length}: ${j.errors.slice(0, 5).join(' · ')}`);
      await Promise.all([load(), loadUnknown(), loadFixes()]);
    } catch (e: any) { setErr(e.message); }
    finally { setFixBusy(false); }
  };

  const flash = (m: string) => { setMsg(m); setTimeout(() => setMsg(''), 2500); };
  const save = async (id: number, patch: Partial<Wh>) => {
    setErr('');
    try {
      const j = await call(`/${id}`, 'PUT', patch);
      setRows(rs => rs.map(r => r.id === id ? { ...r, ...j.data } : r));
      flash('حُفظ');
      return true;
    } catch (e: any) { setErr(e.message); return false; }
  };
  const linkAlias = async (u: Unknown, id: number) => {
    setErr('');
    try {
      const j = await call(`/${id}/alias`, 'POST', { alias: u.name });
      setRows(rs => rs.map(r => r.id === id ? { ...r, ...j.data } : r));
      setUnknown(list => (list ?? []).filter(x => x !== u));
      setTotalUnknown(n => n - 1);
      flash(`«${u.name}» صار اسماً بديلاً لـ${j.data.name}`);
    } catch (e: any) { setErr(e.message); }
  };
  const createFrom = async (name: string, province: string, aliases: string[] = [], u?: Unknown) => {
    setErr('');
    try {
      const j = await call('', 'POST', { name, province: province || null, aliases });
      setRows(rs => [...rs, { ...j.data, provinceResolved: province || null }].sort((a, b) => a.name.localeCompare(b.name, 'ar')));
      if (u) { setUnknown(list => (list ?? []).filter(x => x !== u)); setTotalUnknown(n => n - 1); }
      flash(`أُضيف ${name}`);
      return true;
    } catch (e: any) { setErr(e.message); return false; }
  };

  const runAi = async () => {
    setAiBusy(true); setErr('');
    try {
      const j = await call('/suggestions/ai', 'POST', {});
      setAi(new Map((j.proposals as AiProposal[]).map(p => [uKey(p), p])));
    } catch (e: any) { setErr(e.message); }
    finally { setAiBusy(false); }
  };
  // المؤكَّد: ربط بمذخر موجود، أو مذخر جديد يجمع أسماءه المتطابقة
  const sureAi = useMemo(() => {
    if (!ai || !unknown) return { links: [] as { warehouseId: number; alias: string }[], creates: [] as { name: string; province: string | null; aliases: string[] }[], names: new Set<string>() };
    const links: { warehouseId: number; alias: string }[] = [];
    const creates = new Map<string, { name: string; province: string | null; aliases: Set<string> }>();
    const names = new Set<string>();
    for (const u of unknown) {
      const p = ai.get(uKey(u));
      if (!p || p.confidence !== 'high') continue;
      if (p.warehouseId) { links.push({ warehouseId: p.warehouseId, alias: u.name }); names.add(uKey(u)); continue; }
      if (!p.newName) continue;
      const k = `${p.newName}|${u.province ?? ''}`;
      const c = creates.get(k) ?? { name: p.newName, province: u.province, aliases: new Set<string>() };
      for (const n of [u.name, ...p.sameAs]) if (n !== p.newName) c.aliases.add(n);
      creates.set(k, c);
      names.add(uKey(u));
    }
    return { links, creates: [...creates.values()].map(c => ({ ...c, aliases: [...c.aliases] })), names };
  }, [ai, unknown]);
  const applySure = async () => {
    setAiBusy(true); setErr('');
    try {
      const j = await call('/bulk', 'POST', { links: sureAi.links, creates: sureAi.creates });
      flash(`رُبط ${j.linked} اسم وأُضيف ${j.created} مذخر`);
      if (j.errors?.length) setErr(`لم يُحفظ ${j.errors.length}: ${j.errors.slice(0, 5).join(' · ')}`);
      setAi(null);
      await Promise.all([load(), loadUnknown()]);
    } catch (e: any) { setErr(e.message); }
    finally { setAiBusy(false); }
  };

  const filtered = useMemo(() => {
    const s = search.trim().toLowerCase();
    return rows.filter(r => (!prov || (r.provinceResolved ?? r.province ?? '') === prov)
      && (!s || [r.name, ...r.aliases].some(n => n.toLowerCase().includes(s))));
  }, [rows, search, prov]);
  const grouped = useMemo(() => {
    const m = new Map<string, Wh[]>();
    for (const r of filtered) {
      const k = r.provinceResolved ?? r.province ?? 'بلا محافظة';
      if (!m.has(k)) m.set(k, []);
      m.get(k)!.push(r);
    }
    const order = (p: string) => { const i = provinces.indexOf(p); return i < 0 ? 999 : i; };
    return [...m.entries()].sort((a, b) => order(a[0]) - order(b[0]));
  }, [filtered, provinces]);
  const provCounts = useMemo(() => {
    const m = new Map<string, number>();
    for (const r of rows) { const k = r.provinceResolved ?? r.province ?? ''; if (k) m.set(k, (m.get(k) ?? 0) + 1); }
    return m;
  }, [rows]);

  if (loading) return <div style={{ padding: 40, textAlign: 'center', color: 'var(--c-text-muted)' }}>جاري التحميل…</div>;

  return (
    <div style={{ direction: 'rtl', display: 'flex', flexDirection: 'column', gap: 12 }}>
      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
        <button style={tab === 'list' ? btnPrimary : btn} onClick={() => setTab('list')}>المذاخر ({rows.length})</button>
        <button style={tab === 'unknown' ? btnPrimary : btn} onClick={() => setTab('unknown')}>
          أسماء غير معروفة {unknown === null ? '…' : `(${totalUnknown})`}
        </button>
        <div style={{ flex: 1 }} />
        {msg && <span style={{ color: 'var(--c-success, #059669)', fontSize: 12, fontWeight: 700 }}>✓ {msg}</span>}
        {tab === 'list' && <button style={btn} onClick={() => setImporting(v => !v)}>📥 الأساس من ملف ستوك</button>}
        {tab === 'list' && <button style={btnPrimary} onClick={() => setAdding(a => !a)}>+ مذخر جديد</button>}
      </div>
      {err && <div style={{ ...card, background: '#fef2f2', color: '#b91c1c', fontSize: 13 }}>{err}</div>}

      {tab === 'list' && (
        <>
          {fixes && fixes.moves.length > 0 && (
            <div style={{ ...card, background: '#fffbeb', borderColor: '#fcd34d', display: 'flex', flexDirection: 'column', gap: 8 }}>
              <div style={{ fontSize: 13, fontWeight: 800, color: '#92400e' }}>
                ⚠️ {fixes.moves.length} مذخر محفوظ بمحافظة يخالفها اسمه
              </div>
              <div style={{ fontSize: 12, color: '#78350f' }}>
                مثل «شبر - بغداد» محفوظاً في ديالى: الاقتراحات السابقة أخذت عمود «المدينة» في ميركاتو/اللكوديشن — وهو مدينة
                الصيدلية المشترية لا المذخر. التصحيح ينقل كل مذخر إلى المحافظة المكتوبة في اسمه، ويدمج ما صار مكرراً (أسماؤه تبقى أسماء بديلة).
              </div>
              <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                {fixes.moves.map(m => (
                  <span key={m.id} style={{ ...chip, background: '#fff', color: '#92400e', borderColor: '#fcd34d' }}>{m.name}: {m.from ?? '—'} ← {m.to}</span>
                ))}
              </div>
              {fixes.merges.some(g => g.mergeIds.length) && (
                <div style={{ fontSize: 12, color: '#78350f' }}>
                  دمج: {fixes.merges.filter(g => g.mergeIds.length).map(g => `${g.mergeNames.join('، ')} ← ${g.keeperName} (${g.province})`).join(' · ')}
                </div>
              )}
              {fixes.merges.some(g => g.kept.length) && (
                <div style={{ fontSize: 11, color: '#b45309' }}>
                  مكرر لا يُدمج تلقائياً (له رقم أو طلبيات): {fixes.merges.filter(g => g.kept.length).map(g => `${g.kept.join('، ')} مع ${g.keeperName}`).join(' · ')}
                </div>
              )}
              <div><button style={{ ...btnPrimary, background: '#d97706' }} disabled={fixBusy} onClick={applyFixes}>{fixBusy ? 'جاري التصحيح…' : 'تصحيح الآن'}</button></div>
            </div>
          )}
          {importing && <StockImport call={call} onDone={async (m) => { flash(m); setImporting(false); await Promise.all([load(), loadUnknown(), loadFixes()]); }} onError={setErr} />}
          {adding && (
            <div style={{ ...card, display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
              <input style={{ ...input, flex: '1 1 160px' }} placeholder="اسم المذخر" value={draft.name} onChange={e => setDraft({ ...draft, name: e.target.value })} />
              <select style={input} value={draft.province} onChange={e => setDraft({ ...draft, province: e.target.value })}>
                <option value="">المحافظة</option>
                {provinces.map(p => <option key={p} value={p}>{p}</option>)}
              </select>
              <input style={{ ...input, flex: '2 1 220px' }} placeholder="أسماء بديلة مفصولة بفاصلة (اختياري)" value={draft.aliases} onChange={e => setDraft({ ...draft, aliases: e.target.value })} />
              <button style={btnPrimary} disabled={!draft.name.trim()} onClick={async () => {
                if (await createFrom(draft.name.trim(), draft.province, draft.aliases.split(/[،,]/).map(s => s.trim()).filter(Boolean))) {
                  setDraft({ name: '', province: '', aliases: '' }); setAdding(false);
                }
              }}>حفظ</button>
            </div>
          )}
          <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>
            <input style={{ ...input, width: 220 }} placeholder="بحث بالاسم أو الاسم البديل…" value={search} onChange={e => setSearch(e.target.value)} />
            <button style={!prov ? btnPrimary : btn} onClick={() => setProv('')}>الكل</button>
            {provinces.filter(p => provCounts.has(p)).map(p => (
              <button key={p} style={prov === p ? btnPrimary : btn} onClick={() => setProv(p)}>{p} <span style={{ opacity: 0.6 }}>{provCounts.get(p)}</span></button>
            ))}
          </div>
          {grouped.map(([p, list]) => (
            <div key={p} style={card}>
              <div style={{ fontWeight: 800, marginBottom: 8 }}>{p} <span style={{ color: 'var(--c-text-muted)', fontWeight: 500, fontSize: 12 }}>· {list.length} مذخر</span></div>
              <div style={{ overflowX: 'auto' }}>
                <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 12 }}>
                  <thead>
                    <tr style={{ background: 'var(--c-bg, #f8fafc)' }}>
                      {['المذخر', 'المحافظة', 'الأسماء البديلة', 'المندوب التجاري'].map(h => (
                        <th key={h} style={{ padding: '8px 10px', textAlign: 'right', fontWeight: 700, whiteSpace: 'nowrap' }}>{h}</th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {list.map(r => <Row key={r.id} r={r} provinces={provinces} reps={reps} seen={seenAs[r.id] ?? []} onSave={save} />)}
                  </tbody>
                </table>
              </div>
            </div>
          ))}
          {!grouped.length && <div style={{ ...card, textAlign: 'center', color: 'var(--c-text-muted)' }}>لا مذاخر — أضف أول مذخر أو اربط الأسماء من تبويب «أسماء غير معروفة».</div>}
        </>
      )}

      {tab === 'unknown' && (
        <div style={card}>
          <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap', marginBottom: 10 }}>
            <button style={btnPrimary} disabled={aiBusy || !unknown?.length} onClick={runAi}>
              {aiBusy && !ai ? 'الذكاء الاصطناعي يحلّل الأسماء…' : '✨ توحيد بالذكاء الاصطناعي'}
            </button>
            {ai && (
              <>
                <button style={{ ...btnPrimary, background: 'var(--c-success, #059669)' }} disabled={aiBusy || (!sureAi.links.length && !sureAi.creates.length)} onClick={applySure}>
                  قبول المؤكَّد: ربط {sureAi.links.length} + {sureAi.creates.length} مذخر جديد
                </button>
                <span style={{ fontSize: 11, color: 'var(--c-text-muted)' }}>المرجّح والضعيف يبقى لمراجعتك — الاختيار معبّأ مسبقاً في كل سطر</span>
              </>
            )}
          </div>
          <div style={{ fontSize: 12, color: 'var(--c-text-muted)', marginBottom: 10 }}>
            أسماء مذاخر وردت في ملفات المكتب (ميركاتو، اللكوديشن، مبيع المكتب، الستوك) ولا تعرفها القاعدة.
            اربطها بمذخر موجود فتصير اسماً بديلاً له، أو أضفها مذخراً جديداً. المطابقة تراعي المحافظة: نفس الاسم في محافظتين = مذخران.
          </div>
          {unknown === null ? <div style={{ color: 'var(--c-text-muted)' }}>جاري جمع الأسماء من الملفات…</div>
            : !unknown.length ? <div style={{ color: 'var(--c-success, #059669)', fontWeight: 700 }}>✓ كل أسماء المذاخر في الملفات معروفة</div>
            : (
              <div style={{ overflowX: 'auto' }}>
                <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 12 }}>
                  <thead>
                    <tr style={{ background: 'var(--c-bg, #f8fafc)' }}>
                      {['الاسم في الملفات', 'المحافظة', 'المصدر', 'صفوف', 'ربط'].map(h => (
                        <th key={h} style={{ padding: '8px 10px', textAlign: 'right', fontWeight: 700, whiteSpace: 'nowrap' }}>{h}</th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {unknown.map((u, i) => <UnknownRow key={`${u.name}|${u.region}|${i}|${ai ? 1 : 0}`} u={u} rows={rows} ai={ai?.get(uKey(u)) ?? null} onLink={linkAlias} onCreate={(name, p) => createFrom(name, p, [], u)} />)}
                  </tbody>
                </table>
              </div>
            )}
        </div>
      )}
    </div>
  );
}

function Row({ r, provinces, reps, seen, onSave }: {
  r: Wh; provinces: string[]; reps: { id: number; name: string }[]; seen: string[];
  onSave: (id: number, patch: Partial<Wh>) => Promise<boolean>;
}) {
  const [name, setName] = useState(r.name);
  const [alias, setAlias] = useState('');
  useEffect(() => setName(r.name), [r.name]);
  const td: React.CSSProperties = { padding: '8px 10px', borderTop: '1px solid var(--c-border-light, #f1f5f9)', verticalAlign: 'top' };
  const provValue = r.province ?? '';
  return (
    <tr>
      <td style={{ ...td, minWidth: 170 }}>
        <input style={{ ...input, width: '100%', fontWeight: 700 }} value={name} onChange={e => setName(e.target.value)}
          onBlur={() => { if (name.trim() && name.trim() !== r.name) onSave(r.id, { name: name.trim() }); else setName(r.name); }} />
        {!r.phone && !r.groupLink && <div style={{ fontSize: 10, color: 'var(--c-text-muted)', marginTop: 3 }}>بلا رقم/كروب — للمطابقة فقط</div>}
      </td>
      <td style={td}>
        <select style={input} value={provValue} onChange={e => onSave(r.id, { province: e.target.value || null })}>
          <option value="">{r.provinceResolved ? `${r.provinceResolved} (من الاسم)` : '—'}</option>
          {provinces.map(p => <option key={p} value={p}>{p}</option>)}
        </select>
      </td>
      <td style={{ ...td, minWidth: 260 }}>
        <div style={{ display: 'flex', gap: 4, flexWrap: 'wrap', alignItems: 'center' }}>
          {r.aliases.map(a => (
            <span key={a} style={chip}>
              {a}
              <button title="حذف" onClick={() => onSave(r.id, { aliases: r.aliases.filter(x => x !== a) })}
                style={{ border: 'none', background: 'none', cursor: 'pointer', color: '#dc2626', fontWeight: 800, padding: 0 }}>×</button>
            </span>
          ))}
          <input style={{ ...input, width: 130 }} placeholder="+ اسم بديل" value={alias} onChange={e => setAlias(e.target.value)}
            onKeyDown={async e => {
              if (e.key === 'Enter' && alias.trim()) { if (await onSave(r.id, { aliases: [...r.aliases, alias.trim()] })) setAlias(''); }
            }} />
        </div>
        {seen.length > 0 && (
          <div style={{ fontSize: 10, color: 'var(--c-text-muted)', marginTop: 4 }}>يرد في الملفات أيضاً: {seen.join('، ')}</div>
        )}
      </td>
      <td style={td}>
        <select style={input} value={r.commercialRepId ?? ''} onChange={e => onSave(r.id, { commercialRepId: e.target.value ? Number(e.target.value) : null })}>
          <option value="">—</option>
          {reps.map(u => <option key={u.id} value={u.id}>{u.name}</option>)}
        </select>
      </td>
    </tr>
  );
}

function UnknownRow({ u, rows, ai, onLink, onCreate }: {
  u: Unknown; rows: Wh[]; ai: AiProposal | null;
  onLink: (u: Unknown, id: number) => void;
  onCreate: (name: string, province: string) => void;
}) {
  const [pick, setPick] = useState<number | ''>(ai ? (ai.warehouseId ?? '') : (u.suggest?.id ?? ''));
  const options = useMemo(() => {
    const same = rows.filter(r => !u.province || !(r.provinceResolved ?? r.province) || (r.provinceResolved ?? r.province) === u.province);
    return same.sort((a, b) => a.name.localeCompare(b.name, 'ar'));
  }, [rows, u.province]);
  const td: React.CSSProperties = { padding: '7px 10px', borderTop: '1px solid var(--c-border-light, #f1f5f9)', whiteSpace: 'nowrap' };
  return (
    <tr>
      <td style={{ ...td, fontWeight: 700 }}>{u.name}</td>
      <td style={{ ...td, color: 'var(--c-text-secondary)' }}>
        {u.province ?? '—'}
        {!u.province && u.city && <div style={{ fontSize: 10, color: 'var(--c-text-muted)' }} title="مدينة الصيدليات التي اشترت منه — ليست بالضرورة محافظة المذخر">صيدليات: {u.city}</div>}
      </td>
      <td style={{ ...td, color: 'var(--c-text-secondary)' }}>{u.sources.join('، ')}</td>
      <td style={td}>{u.count ? u.count.toLocaleString('en') : '—'}</td>
      <td style={td}>
        <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
          <select style={{ ...input, maxWidth: 200 }} value={pick} onChange={e => setPick(e.target.value ? Number(e.target.value) : '')}>
            <option value="">اختر المذخر…</option>
            {options.map(r => <option key={r.id} value={r.id}>{r.name}{(r.provinceResolved ?? r.province) ? ` — ${r.provinceResolved ?? r.province}` : ''}</option>)}
          </select>
          <button style={btnPrimary} disabled={pick === ''} onClick={() => pick !== '' && onLink(u, pick)}>ربط</button>
          <button style={btn} onClick={() => onCreate(ai?.newName || u.name.replace(/\s*[-–—/\\|]\s*[^-–—/\\|]+$/, '').trim() || u.name, u.province ?? '')}>مذخر جديد</button>
          {ai ? (
            <span style={{ fontSize: 10, fontWeight: 700, color: ai.confidence === 'high' ? 'var(--c-success, #059669)' : ai.confidence === 'medium' ? '#b45309' : 'var(--c-text-muted)' }}>
              ✨ {ai.warehouseName ? `= ${ai.warehouseName}` : ai.newName ? `جديد: ${ai.newName}` : 'لم يُحسم'} ({CONF_LABEL[ai.confidence]})
            </span>
          ) : u.suggest && <span style={{ fontSize: 10, color: 'var(--c-text-muted)' }}>مقترح: {u.suggest.name} ({Math.round(u.suggest.score * 100)}%)</span>}
        </div>
      </td>
    </tr>
  );
}

interface PlanRow {
  action: 'same' | 'rename' | 'province' | 'create'; name: string; zone: string | null; province: string | null;
  existingName?: string; existingProvince?: string | null; ambiguous?: string[] | null;
  /** توحيد بالتشابه («سنايا» = «سنايا الدواء») — يُرفض بضغطة */
  loose?: boolean;
  merge?: { id: number; name: string; province: string | null }[];
  kept?: string[];
}
const ACTION_LABEL: Record<PlanRow['action'], { t: string; c: string }> = {
  same:     { t: 'موجود كما هو', c: 'var(--c-text-muted, #64748b)' },
  rename:   { t: 'يُوحَّد الاسم', c: '#b45309' },
  province: { t: 'تُصحَّح المحافظة', c: '#2563eb' },
  create:   { t: 'مذخر جديد', c: 'var(--c-success, #059669)' },
};

/** «الأساس من ملف ستوك»: أسماء أعمدة ملف الستوك = الأسماء الأساسية لكل محافظة */
function StockImport({ call, onDone, onError }: {
  call: (path: string, method?: string, body?: unknown) => Promise<any>;
  onDone: (msg: string) => void; onError: (m: string) => void;
}) {
  const [files, setFiles] = useState<{ id: number; name: string; uploadedAt: string; owner: string }[] | null>(null);
  const [fileId, setFileId] = useState<number | ''>('');
  const [plan, setPlan] = useState<PlanRow[] | null>(null);
  const [orphans, setOrphans] = useState<{ id: number; name: string; province: string }[]>([]);
  const [noLoose, setNoLoose] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  useEffect(() => { call('/stock-files').then(j => setFiles(j.files)).catch(e => { onError(e.message); setFiles([]); }); }, [call]);
  const preview = async (skip = noLoose) => {
    if (fileId === '') return;
    setBusy(true);
    try {
      const j = await call(`/stock-files/${fileId}/preview`, 'POST', { noLoose: skip });
      setPlan(j.plan); setOrphans(j.orphans ?? []);
    } catch (e: any) { onError(e.message); }
    finally { setBusy(false); }
  };
  const toggleLoose = (r: PlanRow) => {
    const k = `${r.name}|${r.province ?? ''}`;
    const next = noLoose.includes(k) ? noLoose.filter(x => x !== k) : [...noLoose, k];
    setNoLoose(next);
    preview(next);
  };
  const apply = async () => {
    setBusy(true);
    try {
      const j = await call(`/stock-files/${fileId}/apply`, 'POST', { noLoose });
      if (j.errors?.length) onError(`لم يُطبَّق ${j.errors.length}: ${j.errors.slice(0, 6).join(' · ')}`);
      onDone(`أُضيف ${j.created} · وُحّد ${j.renamed} · صُحّحت محافظة ${j.province} · دُمج ${j.merged ?? 0} مكرر · موجود ${j.same}`);
    } catch (e: any) { onError(e.message); }
    finally { setBusy(false); }
  };
  const counts = (plan ?? []).reduce((m, p) => ({ ...m, [p.action]: (m[p.action] ?? 0) + 1 }), {} as Record<string, number>);
  const byProv = new Map<string, PlanRow[]>();
  for (const p of plan ?? []) { const k = p.province ?? p.zone ?? '—'; if (!byProv.has(k)) byProv.set(k, []); byProv.get(k)!.push(p); }
  return (
    <div style={{ ...card, display: 'flex', flexDirection: 'column', gap: 10 }}>
      <div style={{ fontSize: 12, color: 'var(--c-text-muted)' }}>
        أسماء أعمدة ملف الستوك تصير الأسماء الأساسية لمذاخر كل محافظة (مناطق بغداد: الرصافة والحارثية = بغداد).
        المذخر الموجود بنفس المحافظة يأخذ اسم الملف ويبقى اسمه القديم اسماً بديلاً؛ غير الموجود يُضاف.
        نفس الاسم في محافظتين = مذخران منفصلان.
      </div>
      <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
        <select style={{ ...input, minWidth: 260 }} value={fileId} onChange={e => { setFileId(e.target.value ? Number(e.target.value) : ''); setPlan(null); setOrphans([]); setNoLoose([]); }}>
          <option value="">{files === null ? 'جاري التحميل…' : 'اختر ملف الستوك…'}</option>
          {(files ?? []).map(f => <option key={f.id} value={f.id}>{f.name} — {new Date(f.uploadedAt).toLocaleDateString('en-GB')}{f.owner ? ` · ${f.owner}` : ''}</option>)}
        </select>
        <button style={btn} disabled={fileId === '' || busy} onClick={() => preview()}>{busy && !plan ? 'جاري…' : 'معاينة'}</button>
        {plan && (
          <button style={btnPrimary} disabled={busy} onClick={apply}>
            {busy ? 'جاري التطبيق…' : `تطبيق (${(counts.create ?? 0)} جديد · ${(counts.rename ?? 0)} توحيد · ${(counts.province ?? 0)} محافظة)`}
          </button>
        )}
      </div>
      {plan && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 8, maxHeight: 420, overflowY: 'auto' }}>
          {[...byProv.entries()].map(([p, list]) => (
            <div key={p}>
              <div style={{ fontWeight: 800, fontSize: 12, marginBottom: 4 }}>{p} <span style={{ color: 'var(--c-text-muted)', fontWeight: 500 }}>· {list.length}</span></div>
              <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                {list.map((r, i) => {
                  const rejected = noLoose.includes(`${r.name}|${r.province ?? ''}`);
                  return (
                    <span key={i} title={r.existingName ? `حالياً: ${r.existingName}${r.existingProvince ? ` (${r.existingProvince})` : ''}` : (r.ambiguous ? `تطابق أكثر من مذخر: ${r.ambiguous.join('، ')}` : '')}
                      style={{ ...chip, background: '#fff', color: ACTION_LABEL[r.action].c, borderColor: 'currentColor', borderStyle: r.loose ? 'dashed' : 'solid' }}>
                      {r.name}{r.zone && r.zone !== p ? <span style={{ opacity: 0.6 }}>· {r.zone}</span> : null}
                      <span style={{ fontSize: 10, opacity: 0.8 }}>
                        — {r.loose ? `= ${r.existingName}؟` : ACTION_LABEL[r.action].t}
                        {!r.loose && r.action === 'rename' && r.existingName ? ` (كان: ${r.existingName})` : ''}
                        {r.action === 'province' && r.existingProvince ? ` (كان: ${r.existingProvince})` : ''}
                        {r.merge?.length ? ` + دمج ${r.merge.map(m => `${m.name}${m.province ? ` (${m.province})` : ''}`).join('، ')}` : ''}
                      </span>
                      {(r.loose || rejected) && (
                        <button disabled={busy} onClick={() => toggleLoose(r)} title={r.loose ? 'ليس نفس المذخر — أضفه جديداً' : 'تراجع: وحّده مع المشابه'}
                          style={{ border: 'none', background: 'none', cursor: 'pointer', color: r.loose ? '#dc2626' : 'var(--c-accent, #4f46e5)', fontWeight: 800, padding: 0, fontSize: 11 }}>
                          {r.loose ? '✕ ليس نفسه' : '↩ وحّده'}
                        </button>
                      )}
                    </span>
                  );
                })}
              </div>
            </div>
          ))}
          {plan.some(r => r.loose) && (
            <div style={{ fontSize: 11, color: 'var(--c-text-muted)' }}>
              الإطار المتقطّع = توحيد بالتشابه (نفس المحافظة، اسم الملف بداية الاسم الآخر). إن لم يكن نفس المذخر اضغط «✕ ليس نفسه».
            </div>
          )}
          {orphans.length > 0 && (
            <div style={{ fontSize: 12, background: '#fffbeb', border: '1px solid #fcd34d', borderRadius: 10, padding: 10, color: '#78350f' }}>
              <b>للمراجعة — {orphans.length} مذخر في القاعدة بمحافظات الملف ولا يذكره الملف فيها:</b>{' '}
              {orphans.map(o => `${o.name} (${o.province})`).join('، ')}
              <div style={{ fontSize: 11, marginTop: 4 }}>قد تكون محافظته خطأ (من مدينة الصيدلية) — صحّحها من قائمة المذاخر بعد التطبيق، أو اتركه إن كان مذخراً حقيقياً لا تتعامل معه الشركة.</div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
