// دمج حساب مكرَّر في حساب آخر (نفس المندوب أُنشئ له حسابان) — POST /api/sa/users/:id/merge-into
// معاينة أولاً (كم صفاً سيُنقل من كل جدول)، ثم التنفيذ. الخادم: server/lib/mergeUsers.js
import { useMemo, useState } from 'react';
import type { CSSProperties } from 'react';
import type { UserRow } from './usersCommon';
import { roleLabelOf } from './usersCommon';

type Row = { model: string; field: string; target: 'user' | 'rep'; total: number; conflicts: number; moved?: number; dropped?: number; kept?: number };
type Side = { id: number; username: string; displayName?: string | null; linkedRep?: { id: number; name: string } | null };
type Result = { from: Side; to: Side; mergeReps: boolean; finalRepId: number | null; aliasNames: string[]; rows: Row[] };

const nameOf = (u: { displayName?: string | null; username: string }) => u.displayName || u.username;
const norm = (s: string) => s.replace(/[أإآ]/g, 'ا').replace(/ة/g, 'ه').replace(/ى/g, 'ي').replace(/\s+/g, ' ').trim().toLowerCase();

export default function MergeUsersModal({ source, users, token, onClose, onDone }: {
  source: UserRow; users: UserRow[]; token: string | null; onClose: () => void; onDone: () => void;
}) {
  const [q, setQ] = useState('');
  const [targetId, setTargetId] = useState<number | null>(null);
  const [preview, setPreview] = useState<Result | null>(null);
  const [done, setDone] = useState<Result | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');

  // الأقرب أولاً: حسابات تشترك مع المصدر في أول كلمتين من الاسم
  const candidates = useMemo(() => {
    const srcHead = norm(nameOf(source)).split(' ').slice(0, 2).join(' ');
    const nq = norm(q);
    return users
      .filter(u => u.id !== source.id)
      .filter(u => !nq || norm(nameOf(u)).includes(nq) || norm(u.username).includes(nq))
      .map(u => ({ u, near: norm(nameOf(u)).startsWith(srcHead) || norm(nameOf(u)).includes(srcHead) }))
      .filter(x => nq || x.near)
      .sort((a, b) => Number(b.near) - Number(a.near))
      .slice(0, 30);
  }, [users, source, q]);

  const target = targetId != null ? users.find(u => u.id === targetId) : undefined;

  const call = async (dryRun: boolean) => {
    if (!targetId) return;
    setBusy(true); setErr('');
    try {
      const r = await fetch(`/api/sa/users/${source.id}/merge-into`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ targetId, dryRun }),
      });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(j.error || 'تعذّر الدمج');
      if (dryRun) setPreview(j.data); else { setDone(j.data); onDone(); }
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    } finally { setBusy(false); }
  };

  const run = () => {
    if (!target) return;
    if (!confirm(
      `دمج «${nameOf(source)}» داخل «${nameOf(target)}»؟\n\n` +
      `كل بيانات «${nameOf(source)}» (زيارات، بلانات، مناطق، ايتمات، روابط ميركاتو/دوفايد…) تنتقل إلى «${nameOf(target)}»، ` +
      `ثم يُعطَّل حساب «${nameOf(source)}» (لا يُحذف). المندوب يدخل بعدها بحساب «${target.username}» فقط.`
    )) return;
    call(false);
  };

  const shown = done || preview;
  const totalRows = shown ? shown.rows.reduce((s, r) => s + r.total, 0) : 0;

  return (
    <div style={{ position: 'fixed', inset: 0, background: 'rgba(15,23,42,.45)', zIndex: 1000, display: 'flex', alignItems: 'center', justifyContent: 'center' }} onClick={onClose}>
      <div dir="rtl" translate="no" onClick={e => e.stopPropagation()}
        style={{ background: '#fff', borderRadius: 14, width: 'min(720px, 94vw)', maxHeight: '88vh', overflow: 'auto', padding: 20, boxShadow: '0 20px 50px rgba(0,0,0,.25)' }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 12 }}>
          <h3 style={{ margin: 0, fontSize: 17 }}>دمج حساب مكرَّر</h3>
          <button type="button" className="ud-btn" onClick={onClose}>إغلاق</button>
        </div>

        <div style={{ background: '#f8fafc', border: '1px solid #e2e8f0', borderRadius: 10, padding: 12, fontSize: 13, lineHeight: 1.8 }}>
          الحساب الذي سيُدمج (ويُعطَّل بعدها): <b>{nameOf(source)}</b> <span style={{ color: '#64748b' }}>@{source.username} · #{source.id}</span>
          <br />
          الحساب الذي يبقى ويستلم كل البيانات: {target
            ? <><b>{nameOf(target)}</b> <span style={{ color: '#64748b' }}>@{target.username} · #{target.id}</span></>
            : <span style={{ color: '#94a3b8' }}>اختره من القائمة أدناه</span>}
        </div>

        {!done && (
          <>
            <input value={q} onChange={e => setQ(e.target.value)} placeholder="ابحث عن الحساب الذي يبقى…"
              style={{ width: '100%', marginTop: 12, padding: '8px 10px', border: '1px solid #cbd5e1', borderRadius: 8, fontSize: 14 }} />
            <div style={{ marginTop: 8, maxHeight: 180, overflow: 'auto', border: '1px solid #e2e8f0', borderRadius: 8 }}>
              {candidates.length === 0 && <div style={{ padding: 10, color: '#94a3b8', fontSize: 13 }}>لا نتائج — اكتب اسماً للبحث</div>}
              {candidates.map(({ u }) => (
                <button key={u.id} type="button" onClick={() => { setTargetId(u.id); setPreview(null); }}
                  style={{ display: 'flex', width: '100%', justifyContent: 'space-between', padding: '7px 10px', border: 0, borderBottom: '1px solid #f1f5f9', cursor: 'pointer',
                    background: u.id === targetId ? '#e0e7ff' : '#fff', textAlign: 'right', fontSize: 13 }}>
                  <span><b>{nameOf(u)}</b> <span style={{ color: '#64748b' }}>@{u.username}</span></span>
                  <span style={{ color: '#64748b' }}>{roleLabelOf(u)} · #{u.id}{u.isActive ? '' : ' · معطَّل'}</span>
                </button>
              ))}
            </div>
          </>
        )}

        {err && <div style={{ marginTop: 10, color: '#b91c1c', fontSize: 13 }}>❌ {err}</div>}

        {shown && (
          <div style={{ marginTop: 14 }}>
            <div style={{ fontWeight: 700, marginBottom: 6, color: done ? '#166534' : '#0f172a' }}>
              {done ? '✅ تم الدمج' : 'معاينة — لم يتغيّر شيء بعد'} · {totalRows.toLocaleString('en-US')} صف
            </div>
            {shown.mergeReps && (
              <div style={{ fontSize: 13, color: '#475569', marginBottom: 6 }}>
                سجل المندوب العلمي «{shown.from.linkedRep?.name}» (#{shown.from.linkedRep?.id}) يُدمج في «{shown.to.linkedRep?.name}» (#{shown.to.linkedRep?.id}).
              </div>
            )}
            {shown.aliasNames.length > 0 && (
              <div style={{ fontSize: 13, color: '#475569', marginBottom: 6 }}>
                ربط ميركاتو/دوفايد: الأسماء {shown.aliasNames.map(n => `«${n}»`).join('، ')} {done ? 'صارت' : 'ستصبح'} مربوطة بالحساب الباقي.
              </div>
            )}
            <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 12.5 }}>
              <thead>
                <tr style={{ background: '#f1f5f9' }}>
                  <th style={th}>الجدول</th><th style={th}>العمود</th><th style={th}>الصفوف</th>
                  <th style={th}>{done ? 'نُقل' : 'مكرَّر لدى الباقي'}</th>{done && <th style={th}>مكرَّر حُذف</th>}{done && <th style={th}>بقي على القديم</th>}
                </tr>
              </thead>
              <tbody>
                {shown.rows.map(r => (
                  <tr key={`${r.model}.${r.field}`} style={{ borderBottom: '1px solid #f1f5f9' }}>
                    <td style={td}>{r.model}{r.target === 'rep' ? ' (مندوب)' : ''}</td>
                    <td style={td}>{r.field}</td>
                    <td style={td}>{r.total}</td>
                    <td style={td}>{done ? r.moved : r.conflicts || '—'}</td>
                    {done && <td style={td}>{r.dropped || '—'}</td>}
                    {done && <td style={{ ...td, color: r.kept ? '#b45309' : undefined }}>{r.kept || '—'}</td>}
                  </tr>
                ))}
              </tbody>
            </table>
            {!done && (
              <div style={{ fontSize: 12, color: '#64748b', marginTop: 6 }}>
                «مكرَّر لدى الباقي» = الحساب الباقي يملك الصف نفسه أصلاً (مثل نفس المنطقة أو الايتم) فلا يُكرَّر.
              </div>
            )}
          </div>
        )}

        {!done && (
          <div style={{ display: 'flex', gap: 8, marginTop: 16, justifyContent: 'flex-end' }}>
            <button type="button" className="ud-btn" disabled={!targetId || busy} onClick={() => call(true)}>{busy && !preview ? '...' : '🔍 معاينة'}</button>
            <button type="button" className="ud-btn is-danger" disabled={!preview || busy} onClick={run}>{busy && preview ? '...' : 'تنفيذ الدمج'}</button>
          </div>
        )}
      </div>
    </div>
  );
}

const th: CSSProperties = { padding: '6px 8px', textAlign: 'right', fontWeight: 600 };
const td: CSSProperties = { padding: '5px 8px' };
