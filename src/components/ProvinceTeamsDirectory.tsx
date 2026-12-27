// ════════════════════════════════════════════════════════════════════════════
// ProvinceTeamsDirectory — نافذة «فرق المحافظات» داخل خريطة المحافظات:
// محافظة ← التيم ليدر ← المندوبون العلميون؛ وبالضغط على مندوب تظهر ايتماته
// وكمية/قيمة مبيع كل ايتم في تلك المحافظة.
// التقييد بحسب الدور (مدير الشركة: مندوبو شركاته على ايتماته فقط) يحدث في السيرفر:
// GET /api/province-teams/directory — القيم بالدولار، و fmtVal يحوّلها لعملة العرض.
// رقم المندوب العلمي = ميركاتو واللكوديشن باسمه في محافظة الفريق (repNet).
// ════════════════════════════════════════════════════════════════════════════

import type React from 'react';
import { useEffect, useMemo, useRef, useState } from 'react';
import RepLiquidationLines from './RepLiquidationLines';
import FitToWidth from './FitToWidth';

interface DirItem { itemId: number | null; name: string; company: string; net: number; qty: number; targetQty: number; personalQty: number; personalNet: number }
interface DirRep { repUserId: number; repName: string; repActive: boolean; companies: string[]; net: number; repNet: number; qty: number; targetQty: number; personalQty: number; personalNet: number; items: DirItem[] }
interface DirTeam { id: number; provinceId: number; provinceName: string; leaderName: string | null; reps: DirRep[] }

interface Props {
  token: string | null;
  fileIds: number[];
  applyMonth: (p: URLSearchParams) => void;
  fmtVal: (n: number) => string;
  currencyLabel: string;
  onClose: () => void;
  /** يفتح على هذه المحافظة: يفلتر عليها ويفتح جدول مندوبها مباشرة. */
  initialProvince?: string | null;
  /** مندوب ضُغط اسمه في جدول «مندوبو المحافظات»: يُفتح جدول ايتماته ويُمرَّر إليه. */
  initialRepUserId?: number | null;
  /** رد directory نفسه محمَّلاً مسبقاً في جدول الأسماء — تفتح النافذة منه فوراً بلا طلب. */
  prefetched?: DirTeam[] | null;
}

const nf = (n: number) => Math.round(n).toLocaleString('en-US');
const CO_BG = '#f1f5f9', CO_BG_SOFT = '#f8fafc';
const REP_BG = '#f3f1f9', REP_BG_SOFT = '#faf9fd';
const GRP_SEP = '2px solid #fff';
const grpHead: React.CSSProperties = { padding: '5px 6px', fontSize: 11.5, fontWeight: 700, color: '#475569', textAlign: 'center' };
const subHead: React.CSSProperties = { padding: '6px 4px', fontWeight: 700 };
const achievedOf = (items: DirItem[]) => items.reduce((a, i) => a + (i.targetQty > 0 ? i.personalQty : 0), 0);
const normP = (x: string) => String(x || '').trim().replace(/[أإآ]/g, 'ا').replace(/ى/g, 'ي').replace(/ة/g, 'ه').replace(/\s+/g, ' ');
const pctOf = (a: number, b: number) => `${Math.round((a / b) * 100)}%`;
// مبيع المندوب: الكمية أولاً وبارزة، والقيمة صغيرة بجانبها
const repQtyVal = (qty: number, val: string) => (
  <span style={{ display: 'inline-flex', direction: 'rtl', alignItems: 'baseline', gap: 5, whiteSpace: 'nowrap' }}>
    <b style={{ fontSize: 14, fontWeight: 900, color: '#4c1d95', direction: 'ltr' }}>{nf(qty)}</b>
    <span style={{ fontSize: 10, color: '#cbd5e1', fontWeight: 700 }}>|</span>
    <span style={{ fontSize: 10.5, color: '#94a3b8', fontWeight: 600, direction: 'ltr' }}>{val}</span>
  </span>
);
const PULSE_CSS = `@keyframes ptdPulse{0%{box-shadow:0 0 0 0 rgba(15,118,110,.45)}70%{box-shadow:0 0 0 9px rgba(15,118,110,0)}100%{box-shadow:0 0 0 0 rgba(15,118,110,0)}}
.ptd-pulse{animation:ptdPulse 2.2s ease-out infinite}
.ptd-pulse:hover{animation-play-state:paused}
@media (prefers-reduced-motion: reduce){.ptd-pulse{animation:none}}`;

export default function ProvinceTeamsDirectory({ token, fileIds, applyMonth, fmtVal, currencyLabel, onClose, initialProvince, initialRepUserId, prefetched }: Props) {
  // المندوب المطلوب ومحافظته — ثم أول مندوب في المحافظة
  const openKeyFor = (list: DirTeam[]) => {
    const inProv = initialProvince ? list.filter(x => normP(x.provinceName) === normP(initialProvince)) : list;
    if (initialRepUserId != null) {
      const t = inProv.find(x => x.reps.some(r => r.repUserId === initialRepUserId))
        ?? list.find(x => x.reps.some(r => r.repUserId === initialRepUserId));
      if (t) return `${t.id}:${initialRepUserId}`;
    }
    const t = initialProvince ? inProv[0] : undefined;
    return t?.reps[0] ? `${t.id}:${t.reps[0].repUserId}` : null;
  };
  const [teams, setTeams] = useState<DirTeam[]>(prefetched ?? []);
  const [loading, setLoading] = useState(!prefetched);
  const [err, setErr] = useState('');
  const [q, setQ] = useState(initialProvince ?? '');
  const [openRep, setOpenRep] = useState<string | null>(() => (prefetched ? openKeyFor(prefetched) : null));
  const focusRef = useRef<HTMLDivElement | null>(null);
  // صفحة «لكوديشن المندوب» للمندوب المفتوح جدوله
  const [linesOpen, setLinesOpen] = useState<false | 'liquidation' | 'company'>(false);
  const focusKey = useRef<string | null>(initialRepUserId != null ? openRep : null);

  useEffect(() => {
    if (prefetched) return;
    const ac = new AbortController();
    (async () => {
      try {
        const p = new URLSearchParams();
        applyMonth(p);
        if (fileIds.length) p.set('fileIds', fileIds.join(','));
        const r = await fetch(`/api/province-teams/directory?${p}`, { headers: { Authorization: `Bearer ${token}` }, signal: ac.signal });
        const j = await r.json();
        if (!r.ok || j.success === false) throw new Error(j.message || 'تعذّر تحميل الفرق');
        setTeams(j.teams ?? []);
        const k = openKeyFor(j.teams ?? []);
        if (k) setOpenRep(k);
        if (initialRepUserId != null) focusKey.current = k;
      } catch (e: any) { if (e.name !== 'AbortError') setErr(e.message || 'تعذّر تحميل الفرق'); }
      finally { if (!ac.signal.aborted) setLoading(false); }
    })();
    return () => ac.abort();
  // الجلب مرة عند فتح النافذة (الشهر والملفات ثابتان وقت الفتح)
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // فُتحت أثناء تحديث الصفحة: الأرقام الجديدة تصلها أيضاً بدل بقاء القديمة حتى إغلاقها
  useEffect(() => { if (prefetched && !loading) setTeams(prefetched); }, [prefetched, loading]);

  // المندوب المضغوط اسمه: مرّر إلى جدوله (قد لا يكون الأول في فريقه)
  useEffect(() => {
    if (!focusKey.current || openRep !== focusKey.current || !focusRef.current) return;
    focusRef.current.scrollIntoView({ block: 'start' });
    focusKey.current = null;
  }, [openRep, teams]);

  const shown = useMemo(() => {
    const s = q.trim();
    if (!s) return teams;
    if (initialProvince && s === initialProvince.trim()) return teams.filter(t => normP(t.provinceName) === normP(s));
    return teams.filter(t =>
      t.provinceName.includes(s) || (t.leaderName ?? '').includes(s) ||
      t.reps.some(r => r.repName.includes(s) || r.companies.some(c => c.includes(s))));
  }, [teams, q]);

  // المندوب المفتوح: فريقه (محافظته) وحسابه — زر اللكوديشن أعلى النافذة يعمل عليه
  const openInfo = useMemo(() => {
    if (!openRep) return null;
    const [tid, uid] = openRep.split(':').map(Number);
    const t = teams.find(x => x.id === tid);
    const r = t?.reps.find(x => x.repUserId === uid);
    return t && r ? { province: t.provinceName, repUserId: uid, repName: r.repName } : null;
  }, [openRep, teams]);

  // مندوب مفتوح ⇒ يُعرض فريقه ومندوبه فقط (بلا باقي الأسماء فوق/تحت الجدول)
  const visible = useMemo(() => {
    if (!openRep || !openInfo) return shown;
    const [tid, uid] = openRep.split(':').map(Number);
    const t = teams.find(x => x.id === tid);
    return t ? [{ ...t, reps: t.reps.filter(r => r.repUserId === uid) }] : shown;
  }, [openRep, openInfo, shown, teams]);
  const focused = !!openRep && !!openInfo;

  return (
    <div dir="rtl" onClick={onClose} style={{ position: 'fixed', inset: 0, zIndex: 1000, background: 'rgba(15,23,42,.55)', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 12 }}>
      <style>{PULSE_CSS}</style>
      <div onClick={e => e.stopPropagation()} style={{ background: '#fff', borderRadius: 18, width: 'min(1400px, 100%)', height: '92vh', display: 'flex', flexDirection: 'column', boxShadow: '0 24px 60px rgba(15,23,42,.35)' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '14px 18px', borderBottom: '1px solid #e2e8f0', flexWrap: 'wrap' }}>
          <div style={{ fontSize: 18, fontWeight: 900, color: '#0f172a' }}>فرق المحافظات</div>
          <input value={q} onChange={e => { setQ(e.target.value); setOpenRep(null); }}placeholder="بحث: محافظة / تيم ليدر / مندوب / شركة"
            style={{ flex: 1, minWidth: 180, border: '1px solid #cbd5e1', borderRadius: 999, padding: '7px 14px', fontSize: 13 }} />
          <button type="button" disabled={!openInfo} onClick={() => setLinesOpen('liquidation')} className={openInfo ? 'ptd-pulse' : undefined}
            title={openInfo ? `كل سطور لكوديشن ${openInfo.repName} في ${openInfo.province}: الصيدلية، التاريخ، الكمية، السعر…` : 'افتح مندوباً أولاً'}
            style={{ border: '1px solid #0f766e', background: openInfo ? '#0f766e' : '#f1f5f9', color: openInfo ? '#fff' : '#94a3b8', borderColor: openInfo ? '#0f766e' : '#e2e8f0', borderRadius: 999, padding: '7px 14px', fontSize: 13, fontWeight: 800, cursor: openInfo ? 'pointer' : 'default', whiteSpace: 'nowrap', opacity: 1 }}>
            🧾 لكوديشن {openInfo ? openInfo.repName : 'المندوب'}
          </button>
          <button type="button" disabled={!openInfo} onClick={() => setLinesOpen('company')}
            title={openInfo ? `طلبيات مبيع الشركة في ${openInfo.province} على ايتمات ${openInfo.repName} كما في ملفات المكتب المرفوعة` : 'افتح مندوباً أولاً'}
            style={{ border: '1px solid', background: openInfo ? '#fff' : '#f1f5f9', color: openInfo ? '#1f4fb4' : '#94a3b8', borderColor: openInfo ? '#1f4fb4' : '#e2e8f0', borderRadius: 999, padding: '7px 14px', fontSize: 13, fontWeight: 800, cursor: openInfo ? 'pointer' : 'default', whiteSpace: 'nowrap', opacity: 1 }}>
            🏢 مبيع الشركة
          </button>
          <button type="button" onClick={onClose} style={{ border: 'none', background: '#f1f5f9', borderRadius: 999, width: 32, height: 32, cursor: 'pointer', fontSize: 16 }} aria-label="إغلاق">✕</button>
        </div>
        {linesOpen && openInfo && (
          <RepLiquidationLines token={token} fileIds={fileIds} applyMonth={applyMonth} fmtVal={fmtVal} currencyLabel={currencyLabel}
            repUserId={openInfo.repUserId} repName={openInfo.repName} province={openInfo.province} kind={linesOpen} onClose={() => setLinesOpen(false)} />
        )}

        <div style={{ overflowY: 'auto', padding: 14, flex: 1, minHeight: 0 }}>
          {loading && <div style={{ color: '#64748b', padding: 24, textAlign: 'center' }}>جاري التحميل…</div>}
          {err && <div style={{ color: '#be123c', padding: 12 }}>{err}</div>}
          {!loading && !err && shown.length === 0 && (
            <div style={{ color: '#94a3b8', padding: 24, textAlign: 'center' }}>لا توجد فرق محافظات لعرضها.</div>
          )}

          {visible.map(t => (
            <div key={t.id} style={{ border: '1px solid #e2e8f0', borderRadius: 16, marginBottom: 12, overflow: 'hidden' }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10, flexWrap: 'wrap', background: '#f8fafc', padding: '10px 14px' }}>
                <span style={{ fontWeight: 900, fontSize: 16, color: '#0f172a' }}>{t.provinceName}</span>
                <span style={{ display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
                  <span style={{ fontSize: 12.5, color: '#475569' }}>
                    التيم ليدر: <b style={{ color: '#1f4fb4' }}>{t.leaderName ?? 'غير معيَّن'}</b>
                  </span>
                  {focused && (
                    <button type="button" onClick={() => setOpenRep(null)}
                      style={{ border: '1px solid #cbd5e1', background: '#fff', color: '#334155', borderRadius: 999, padding: '4px 12px', fontSize: 12, fontWeight: 700, cursor: 'pointer', whiteSpace: 'nowrap' }}>
                      ← كل المندوبين
                    </button>
                  )}
                </span>
              </div>

              {t.reps.length === 0 && <div style={{ padding: '10px 14px', fontSize: 12.5, color: '#94a3b8' }}>لا يوجد مندوبون معيَّنون.</div>}

              {t.reps.map(r => {
                const key = `${t.id}:${r.repUserId}`;
                const on = openRep === key;
                return (
                  <div key={key} ref={on ? focusRef : undefined} style={{ borderTop: '1px solid #eef2f7', scrollMarginTop: 8 }}>
                    <button type="button" onClick={() => setOpenRep(on ? null : key)}
                      style={{ width: '100%', display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10, padding: '10px 14px', background: on ? '#eef3fd' : '#fff', border: 'none', cursor: 'pointer', textAlign: 'right' }}>
                      <span style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
                        <span style={{ fontWeight: 800, fontSize: 14, color: r.repActive ? '#0f172a' : '#94a3b8' }}>{on ? '▾' : '◂'} {r.repName}{r.repActive ? '' : ' (غير نشط)'}</span>
                      </span>
                      <span style={{ textAlign: 'left', direction: 'ltr' }}>
                        <span style={{ fontWeight: 800, fontSize: 14, color: r.repNet < 0 ? '#be123c' : '#0f766e' }}>{fmtVal(r.repNet)} {currencyLabel}</span>
                      </span>
                    </button>

                    {on && (
                      <div style={{ padding: '4px 14px 12px', background: '#fbfcfe', overflowX: 'auto' }}>
                        {r.items.length === 0
                          ? <div style={{ fontSize: 12.5, color: '#94a3b8', padding: '6px 0' }}>لا مبيع لايتمات هذا المندوب في هذه المحافظة للفترة المختارة.</div>
                          : (
                            <FitToWidth>
                            <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 12.5 }}>
                              <thead>
                                <tr>
                                  <th style={{ padding: '4px' }} />
                                  <th colSpan={3} style={{ ...grpHead, background: CO_BG, borderTopRightRadius: 8 }}>مبيع الشركة في المحافظة</th>
                                  <th colSpan={3} style={{ ...grpHead, background: REP_BG, borderTopLeftRadius: 8, borderRight: GRP_SEP }}>المندوب: {r.repName}</th>
                                </tr>
                                <tr style={{ color: '#64748b', textAlign: 'right' }}>
                                  <th style={{ padding: '6px 4px', fontWeight: 700 }}>الايتم</th>
                                  <th style={{ ...subHead, background: CO_BG }}>الشركة</th>
                                  <th style={{ ...subHead, background: CO_BG, textAlign: 'left' }}>الكمية</th>
                                  <th style={{ ...subHead, background: CO_BG, textAlign: 'left' }}>القيمة ({currencyLabel})</th>
                                  <th style={{ ...subHead, background: REP_BG, textAlign: 'left', borderRight: GRP_SEP }}>مبيع المندوب (الكمية · القيمة)</th>
                                  <th style={{ ...subHead, background: REP_BG, textAlign: 'left' }}>التارگت (كمية)</th>
                                  <th style={{ ...subHead, background: REP_BG, textAlign: 'left' }}>الإنجاز</th>
                                </tr>
                              </thead>
                              <tbody>
                                {[...r.items].sort((a, b) => a.name.localeCompare(b.name, 'en', { sensitivity: 'base', numeric: true })).map((i, idx) => (
                                  <tr key={i.itemId ?? `n${idx}`} style={{ borderTop: '1px solid #eef2f7' }}>
                                    <td style={{ padding: '6px 4px', fontWeight: 700, color: '#0f172a' }}>{i.name}</td>
                                    <td style={{ padding: '6px 4px', color: '#64748b', background: CO_BG_SOFT }}>{i.company}</td>
                                    <td style={{ padding: '6px 4px', textAlign: 'left', direction: 'ltr', background: CO_BG_SOFT }}>{nf(i.qty)}</td>
                                    <td style={{ padding: '6px 4px', textAlign: 'left', direction: 'ltr', fontWeight: 700, color: i.net < 0 ? '#be123c' : '#334155', background: CO_BG_SOFT }}>{fmtVal(i.net)}</td>
                                    <td style={{ padding: '6px 4px', textAlign: 'left', direction: 'ltr', color: '#475569', background: REP_BG_SOFT, borderRight: GRP_SEP }}>{i.personalQty ? repQtyVal(i.personalQty, fmtVal(i.personalNet)) : '—'}</td>
                                    <td style={{ padding: '6px 4px', textAlign: 'left', direction: 'ltr', background: REP_BG_SOFT }}>{i.targetQty > 0 ? nf(i.targetQty) : '—'}</td>
                                    <td style={{ padding: '6px 4px', textAlign: 'left', direction: 'ltr', fontWeight: 700, color: i.targetQty > 0 && i.personalQty >= i.targetQty ? '#0f766e' : '#64748b', background: REP_BG_SOFT }}>{i.targetQty > 0 ? pctOf(i.personalQty, i.targetQty) : '—'}</td>
                                  </tr>
                                ))}
                              </tbody>
                              <tfoot>
                                <tr style={{ borderTop: '2px solid #e2e8f0', fontWeight: 800, color: '#0f172a' }}>
                                  <td style={{ padding: '7px 4px' }}>الإجمالي</td>
                                  <td style={{ background: CO_BG_SOFT }} />
                                  <td style={{ padding: '7px 4px', textAlign: 'left', direction: 'ltr', background: CO_BG_SOFT }}>{nf(r.qty)}</td>
                                  <td style={{ padding: '7px 4px', textAlign: 'left', direction: 'ltr', background: CO_BG_SOFT }}>{fmtVal(r.net)}</td>
                                  <td style={{ padding: '7px 4px', textAlign: 'left', direction: 'ltr', background: REP_BG_SOFT, borderRight: GRP_SEP }}>{r.personalQty ? repQtyVal(r.personalQty, fmtVal(r.personalNet)) : '—'}</td>
                                  <td style={{ padding: '7px 4px', textAlign: 'left', direction: 'ltr', background: REP_BG_SOFT }}>{r.targetQty > 0 ? nf(r.targetQty) : '—'}</td>
                                  <td style={{ padding: '7px 4px', textAlign: 'left', direction: 'ltr', background: REP_BG_SOFT, color: r.targetQty > 0 && achievedOf(r.items) >= r.targetQty ? '#0f766e' : '#334155' }}>{r.targetQty > 0 ? pctOf(achievedOf(r.items), r.targetQty) : '—'}</td>
                                </tr>
                              </tfoot>
                            </table>
                            </FitToWidth>
                          )}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
