/** مصادر القاعدة المشتركة (السوبر أدمن): إدخال أسماء الملفات والزيارات دفعة واحدة، ورفع ملفات أسماء جديدة. */
import { useCallback, useEffect, useMemo, useState } from 'react';
import { day, fold, num, SOURCE_LABEL, useRegistry } from './shared';

interface Sources {
  clients: number; doctors: number; linkedRows: { survey: number; field: number; import: number }; bySource: Record<string, number>;
  open: Record<string, number>; openTotal: number; imports: { id: number; fileName: string; rowCount: number; createdAt: string }[];
}
interface Ingested { names: number; linked: number; created: number; review: number }
const OPEN_KEYS = ['office', 'mercato', 'condition', 'returns', 'visits', 'orders', 'doctors', 'import'];
const ORIGIN: Record<string, string> = { survey: 'السيرفي الرئيسي', field: 'سيرفي المندوب', files: 'المبيعات والزيارات', import: 'ملفات مرفوعة هنا', manual: 'إضافة يدوية' };

export function SourcesTab({ goToReview }: { goToReview: () => void }) {
  const { call, changed, fail } = useRegistry();
  const [data, setData] = useState<Sources | null>(null);
  const [off, setOff] = useState<string[]>([]);
  const [preview, setPreview] = useState<Ingested | null>(null);
  const [busy, setBusy] = useState('');
  const load = useCallback(() => call<Sources>('/sources').then(setData).catch(fail), [call, fail]);
  useEffect(() => { load(); }, [load]);
  if (!data) return <div className="cr-card cr-muted">جاري جمع المصادر كلها ومقارنتها…</div>;
  const keys = OPEN_KEYS.filter(k => data.open[k]);
  const chosen = keys.filter(k => !off.includes(k));
  const run = async (apply: boolean) => {
    setBusy(apply ? 'إدخال' : 'مقارنة');
    try {
      const j = await call<Ingested>('/ingest', 'POST', { sources: chosen, apply });
      if (apply) { setPreview(null); changed(`أُضيفت ${num(j.created)} صيدلية ورُبط ${num(j.linked)} اسم`); await load(); } else setPreview(j);
    } catch (e) { fail(e); } finally { setBusy(''); }
  };
  const remove = async (id: number, name: string) => {
    if (!confirm(`حذف «${name}» من المصادر؟ تُحذف الصيدليات والأطباء التي أضافها وحده، ويبقى ما عدّلته أو ربطته أو له مصدر آخر.`)) return;
    try { await call(`/imports/${id}`, 'DELETE'); changed('حُذف الملف'); await load(); } catch (e) { fail(e); }
  };
  return (
    <>
      <div className="cr-card">
        <strong>ما في القاعدة الآن</strong>
        <div className="cr-muted" style={{ margin: '4px 0 10px' }}>صيدليات السيرفي الرئيسي وسيرفي المندوب، والأطباء المرتبطون بالصيدليات، تدخل تلقائياً ويُدمج المتطابق منها.</div>
        <div className="cr-row">
          <span className="cr-tag"><b>{num(data.clients)}</b> زبون</span>
          {Object.entries(data.bySource).map(([k, n]) => <span key={k} className="cr-tag">{ORIGIN[k] ?? k}: {num(n)}</span>)}
          <span className="cr-tag"><b>{num(data.doctors)}</b> طبيب</span>
        </div>
      </div>

      <div className="cr-card">
        <strong>أسماء في التطبيق لم تدخل القاعدة بعد: {num(data.openTotal)}</strong>
        <div className="cr-muted" style={{ margin: '4px 0 10px' }}>«مقارنة» لا تحفظ شيئاً. «إدخال» يربط المطابق المؤكد، ويضيف ما له منطقة محددة ولا شبيه له، ويترك الملتبس لقرارك. ويُتراجع عنه من «السجل».</div>
        {keys.length > 0 ? <>
          <div className="cr-row" style={{ marginBottom: 10 }}>
            {keys.map(k => (
              <label key={k} className="cr-btn" style={{ display: 'inline-flex', gap: 6, alignItems: 'center' }}>
                <input type="checkbox" checked={!off.includes(k)} onChange={() => { setPreview(null); setOff(o => (o.includes(k) ? o.filter(x => x !== k) : [...o, k])); }} />
                {SOURCE_LABEL[k] ?? k} <small>{num(data.open[k])}</small>
              </label>
            ))}
          </div>
          <div className="cr-row">
            <button className="cr-btn" disabled={!!busy || !chosen.length} onClick={() => run(false)}>{busy === 'مقارنة' ? 'جاري المقارنة…' : 'مقارنة'}</button>
            {preview && <>
              <span className="cr-tag">يُربط: {num(preview.linked)}</span><span className="cr-tag">يُضاف: {num(preview.created)}</span><span className="cr-tag warn">يحتاج قرارك: {num(preview.review)}</span>
              <button className="cr-btn primary" disabled={!!busy || !(preview.linked + preview.created)} onClick={() => run(true)}>{busy === 'إدخال' ? 'جاري الإدخال…' : 'إدخال'}</button>
            </>}
            <button className="cr-btn" onClick={goToReview}>مراجعة الملتبس</button>
          </div>
        </> : <span className="cr-muted">كل الأسماء معروفة.</span>}
      </div>

      <ImportCard onDone={load} />

      {data.imports.length > 0 && (
        <div className="cr-card">
          <strong>الملفات المرفوعة هنا</strong>
          <div className="cr-table-wrap"><table className="cr-table" style={{ marginTop: 8 }}>
            <thead><tr><th>الملف</th><th>الصفوف</th><th>التاريخ</th><th></th></tr></thead>
            <tbody>{data.imports.map(f => <tr key={f.id}><td><b>{f.fileName}</b></td><td className="n">{num(f.rowCount)}</td><td className="n">{day(f.createdAt)}</td><td><button className="cr-btn danger" onClick={() => remove(f.id, f.fileName)}>حذف</button></td></tr>)}</tbody>
          </table></div>
        </div>
      )}
    </>
  );
}

// ─── رفع ملف أسماء ─────────────────────────────────────────────
type Field = 'name' | 'areaName' | 'province' | 'address' | 'phone' | 'ownerName' | 'notes' | 'location' | 'latitude' | 'longitude' | 'doctorName' | 'specialty' | 'doctorPhone';
const FIELDS: [Field, string, string[]][] = [
  ['name', 'اسم الصيدلية', ['اسم الصيدليه', 'الصيدليه', 'صيدليه', 'pharmacy', 'pharmacy name', 'اسم الزبون', 'الزبون', 'العميل', 'اسم العميل', 'customer', 'client', 'الاسم', 'name']],
  ['areaName', 'المنطقة', ['المنطقه', 'منطقه', 'اسم المنطقه', 'area', 'الحي', 'region', 'zone']],
  ['province', 'المحافظة', ['المحافظه', 'محافظه', 'province', 'governorate', 'city', 'المدينه']],
  ['address', 'العنوان', ['العنوان', 'address', 'اقرب نقطه داله', 'نقطه داله']],
  ['phone', 'هاتف الصيدلية', ['هاتف الصيدليه', 'الهاتف', 'رقم الهاتف', 'هاتف', 'الموبايل', 'رقم الموبايل', 'phone', 'mobile', 'رقم الصيدليه']],
  ['ownerName', 'صاحب الصيدلية', ['صاحب الصيدليه', 'اسم الصيدلي', 'الصيدلي', 'المالك', 'owner', 'اسم الصيدلاني', 'الصيدلاني', 'pharmacist']],
  ['location', 'الموقع (إحداثيات أو رابط)', ['الموقع', 'location', 'اللوكيشن', 'لوكيشن', 'الاحداثيات', 'gps', 'map']],
  ['latitude', 'خط العرض', ['خط العرض', 'latitude', 'lat']],
  ['longitude', 'خط الطول', ['خط الطول', 'longitude', 'lng', 'long', 'lon']],
  ['doctorName', 'اسم الطبيب', ['اسم الطبيب', 'الطبيب', 'طبيب', 'الدكتور', 'اسم الدكتور', 'doctor', 'doctor name']],
  ['specialty', 'اختصاص الطبيب', ['الاختصاص', 'اختصاص', 'التخصص', 'specialty', 'speciality']],
  ['doctorPhone', 'هاتف الطبيب', ['هاتف الطبيب', 'رقم الطبيب', 'doctor phone']],
  ['notes', 'ملاحظات', ['ملاحظات', 'الملاحظات', 'ملاحظه', 'notes', 'note']],
];
const SHEET = '__sheet__'; // المنطقة/المحافظة مكتوبة في اسم الورقة لا في عمود
type Mapping = Partial<Record<Field, string>>;
interface Parsed { fileName: string; headers: string[]; rows: { sheet: string; cells: Record<string, unknown> }[] }

const aliasOf = (h: string): Field | null => {
  const k = fold(h);
  return FIELDS.find(([, , names]) => names.some(n => fold(n) === k))?.[0] ?? null;
};
function guess(headers: string[]): Mapping {
  const m: Mapping = {};
  // الأدق أولاً: «اسم الصيدلية» يغلب «الاسم» إن وُجدا معاً
  for (const [f, , names] of FIELDS) {
    const hit = names.map(n => headers.find(h => fold(h) === fold(n))).find(Boolean)
      ?? headers.find(h => names.some(n => fold(n).length > 4 && fold(h).includes(fold(n))) && !Object.values(m).includes(h));
    if (hit && !Object.values(m).includes(hit)) m[f] = hit;
  }
  return m;
}
async function parseFile(file: File): Promise<Parsed> {
  const XLSX = await import('xlsx');
  const wb = XLSX.read(await file.arrayBuffer());
  const headers: string[] = [], rows: Parsed['rows'] = [];
  for (const sheet of wb.SheetNames) {
    const grid = XLSX.utils.sheet_to_json<unknown[]>(wb.Sheets[sheet], { header: 1, defval: '', blankrows: false });
    // صف العناوين = أكثر الصفوف الأولى احتواءً لعناوين معروفة (قد يسبقه عنوان للملف)
    let head = 0, best = -1;
    grid.slice(0, 15).forEach((r, i) => { const s = r.filter(c => aliasOf(String(c))).length; if (s > best) { best = s; head = i; } });
    const names = (grid[head] ?? []).map((c, i) => String(c).trim() || `عمود ${i + 1}`);
    names.forEach(h => { if (!headers.includes(h)) headers.push(h); });
    for (const r of grid.slice(head + 1)) if (r.some(c => String(c).trim())) rows.push({ sheet, cells: Object.fromEntries(names.map((h, i) => [h, r[i]])) });
  }
  return { fileName: file.name, headers, rows };
}
const coords = (v: unknown) => String(v ?? '').match(/(-?\d{1,2}\.\d+)\s*(?:[,،\s]|%2C)\s*(-?\d{1,3}\.\d+)/i);

function ImportCard({ onDone }: { onDone: () => void }) {
  const { call, changed, fail, provinces } = useRegistry();
  const [queue, setQueue] = useState<Parsed[]>([]);
  const [map, setMap] = useState<Mapping>({});
  const [fixed, setFixed] = useState('');
  const [busy, setBusy] = useState('');
  const [done, setDone] = useState<{ file: string; text: string }[]>([]);
  const cur = queue[0];
  useEffect(() => { setMap(cur ? guess(cur.headers) : {}); setFixed(''); }, [cur]);

  const rows = useMemo(() => (cur?.rows ?? []).map(({ sheet, cells }) => {
    const o: Record<string, unknown> = {};
    for (const [f] of FIELDS) { const h = map[f]; if (h) o[f] = h === SHEET ? sheet : typeof cells[h] === 'number' ? String(cells[h]) : cells[h]; }
    const loc = coords(o.location);
    delete o.location;
    if (loc && !(o.latitude && o.longitude)) { o.latitude = loc[1]; o.longitude = loc[2]; }
    if (fixed && !o.province) o.province = fixed;
    return o;
  }).filter(o => String(o.name ?? '').trim() || String(o.doctorName ?? '').trim()), [cur, map, fixed]);

  const pick = async (files: FileList | null) => {
    if (!files?.length) return;
    setBusy('قراءة'); setDone([]);
    try { const out: Parsed[] = []; for (const f of Array.from(files)) out.push(await parseFile(f)); setQueue(out); } catch { fail(new Error('تعذّرت قراءة الملف — تأكد أنه إكسل أو CSV')); } finally { setBusy(''); }
  };
  const send = async () => {
    setBusy('إدخال');
    try {
      const j = await call('/imports', 'POST', { fileName: cur.fileName, rows });
      setDone(d => [...d, {
        file: cur.fileName,
        text: `${num(j.rows)} صف: ${num(j.matched)} موجود أصلاً، ${num(j.linked)} رُبط، ${num(j.created)} صيدلية جديدة، ${num(j.review)} يحتاج قرارك، ${num(j.doctorsAdded)} طبيب جديد${j.dropped ? ` (${num(j.dropped)} صف مكرر أو فارغ)` : ''}`,
      }]);
      setQueue(s => s.slice(1));
      changed('دخل الملف');
      onDone();
    } catch (e) { fail(e); } finally { setBusy(''); }
  };
  const shown = FIELDS.filter(([f]) => map[f] && f !== 'location');
  return (
    <div className="cr-card">
      <strong>رفع ملفات أسماء الصيدليات والأطباء</strong>
      <div className="cr-muted" style={{ margin: '4px 0 10px' }}>إكسل أو CSV، ويمكن اختيار أكثر من ملف. يُقارن كل صف بالقاعدة بالاسم والمنطقة والهاتف والموقع. كل الأوراق تُقرأ، وعناوين الأعمدة تُعرف تلقائياً وتصححها هنا.</div>
      {!cur && (
        <label className="cr-btn primary" style={{ display: 'inline-block', cursor: 'pointer' }}>اختيار ملفات
          <input type="file" multiple accept=".xlsx,.xls,.csv" style={{ position: 'absolute', opacity: 0, width: 1, height: 1 }} disabled={!!busy} onChange={e => { pick(e.target.files); e.target.value = ''; }} />
        </label>
      )}
      {busy === 'قراءة' && <span className="cr-muted">جاري القراءة…</span>}
      {done.map(d => <div key={d.file} className="cr-toast" style={{ marginTop: 8 }}>✓ {d.file} — {d.text}</div>)}
      {cur && <>
        <div className="cr-row" style={{ margin: '6px 0 10px' }}><b>{cur.fileName}</b><span className="cr-muted">{num(cur.rows.length)} صف{queue.length > 1 ? ` · بعده ${queue.length - 1} ملف` : ''}</span></div>
        <div className="cr-form">
          {FIELDS.map(([f, label]) => (
            <label key={f}>{label}
              <select className="cr-input" value={map[f] ?? ''} onChange={e => setMap(m => ({ ...m, [f]: e.target.value || undefined }))}>
                <option value="">غير موجود</option>
                {(f === 'areaName' || f === 'province') && <option value={SHEET}>اسم الورقة</option>}
                {cur.headers.map(h => <option key={h} value={h}>{h}</option>)}
              </select>
            </label>
          ))}
          <label>محافظة الملف كله
            <select className="cr-input" value={fixed} onChange={e => setFixed(e.target.value)}><option value="">حسب الصف</option>{provinces.map(p => <option key={p}>{p}</option>)}</select>
          </label>
        </div>
        {rows.length > 0 && <div className="cr-table-wrap" style={{ marginTop: 10 }}><table className="cr-table">
          <thead><tr>{shown.map(([f, l]) => <th key={f}>{l}</th>)}</tr></thead>
          <tbody>{rows.slice(0, 6).map((r, i) => <tr key={i}>{shown.map(([f]) => <td key={f}>{String(r[f] ?? '')}</td>)}</tr>)}</tbody>
        </table></div>}
        {!map.areaName && map.name && <div className="cr-err" style={{ marginTop: 10 }}>بلا منطقة لا يُعرف أي «صيدلية النور» هي: ستنتظر الأسماء قرارك بدل أن تُضاف.</div>}
        <div className="cr-row" style={{ marginTop: 10 }}>
          <button className="cr-btn primary" disabled={!!busy || !rows.length || rows.length > 20000} onClick={send}>{busy ? 'جاري المقارنة والإدخال…' : `إدخال ${num(rows.length)} صف`}</button>
          <button className="cr-btn" disabled={!!busy} onClick={() => setQueue(s => s.slice(1))}>تخطي الملف</button>
          {rows.length > 20000 && <span className="cr-muted">الحد 20,000 صف للملف — قسّمه.</span>}
        </div>
      </>}
    </div>
  );
}

// ─── سجل التغييرات ─────────────────────────────────────────────
interface Entry { id: number; kind: string; action: string; title: string; createdAt: string; undoneAt: string | null; by: string; office: string | null; changes: { field: string; from: unknown; to: unknown }[] }
const FIELD_LABEL: Record<string, string> = { name: 'الاسم', areaName: 'المنطقة', province: 'المحافظة', address: 'العنوان', phone: 'الهاتف', ownerName: 'صاحبها', notes: 'الملاحظات', latitude: 'خط العرض', longitude: 'خط الطول', kind: 'النوع', status: 'الحالة', specialty: 'الاختصاص', clientId: 'الصيدلية' };
export function HistoryTab() {
  const { call, changed, fail } = useRegistry();
  const [rows, setRows] = useState<Entry[] | null>(null);
  const [more, setMore] = useState(false);
  const load = useCallback((before?: number) => call(`/history${before ? `?before=${before}` : ''}`)
    .then(j => { setRows(r => (before ? [...(r ?? []), ...j.rows] : j.rows)); setMore(j.more); }).catch(fail), [call, fail]);
  useEffect(() => { load(); }, [load]);
  const undo = async (e: Entry) => {
    if (!confirm(`التراجع عن: ${e.title}؟`)) return;
    try { await call(`/history/${e.id}/undo`, 'POST'); changed('تم التراجع'); load(); } catch (x) { fail(x); }
  };
  if (!rows) return <div className="cr-card cr-muted">جاري التحميل…</div>;
  return (
    <div className="cr-card">
      <div className="cr-muted" style={{ marginBottom: 10 }}>كل إضافة وتعديل ودمج على القاعدة المشتركة، من أي مكتب أو شركة.</div>
      <div className="cr-table-wrap"><table className="cr-table">
        <thead><tr><th>التاريخ</th><th>من</th><th>التغيير</th><th></th></tr></thead>
        <tbody>
          {rows.map(e => (
            <tr key={e.id} style={e.undoneAt ? { opacity: 0.55 } : undefined}>
              <td className="n">{new Date(e.createdAt).toLocaleString('en-GB', { dateStyle: 'short', timeStyle: 'short' })}</td>
              <td>{e.by}{e.office && <div className="cr-sub">{e.office}</div>}</td>
              <td><b>{e.title}</b>{e.changes.filter(c => FIELD_LABEL[c.field]).map(c => <div key={c.field} className="cr-sub">{FIELD_LABEL[c.field]}: {String(c.from ?? '—')} ← {String(c.to ?? '—')}</div>)}</td>
              <td>{e.undoneAt ? <span className="cr-muted">تم التراجع</span> : e.action !== 'unmerge' && <button className="cr-btn" onClick={() => undo(e)}>تراجع</button>}</td>
            </tr>
          ))}
          {!rows.length && <tr><td colSpan={4} className="cr-muted">لا تغييرات بعد.</td></tr>}
        </tbody>
      </table></div>
      {more && <button className="cr-btn" style={{ marginTop: 10 }} onClick={() => load(rows[rows.length - 1].id)}>الأقدم</button>}
    </div>
  );
}
