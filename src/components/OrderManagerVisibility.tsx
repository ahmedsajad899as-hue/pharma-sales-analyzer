// زر «ظهورها عند المدراء» بجانب «مساعدون» (2027-01-01): من تصله الطلبيات المحلَّلة يوافق
// لكل مدير شركة على ظهور طلبياته عنده، أو يُبقيها عنده ليراجعها هو. يختفي لمن لا تصله طلبيات.
import { useEffect, useRef, useState } from 'react';
import { usePopupBack } from '../hooks/useBackHandler';

type Manager = { id: number; name: string; company: string | null; visible: boolean; pending: number; isHelper: boolean };
type Info = { receiver: boolean; managers: Manager[] };

export default function OrderManagerVisibility({ api, token, onSaved }: {
  api: string; token: string | null; onSaved: () => void;
}) {
  const [info, setInfo] = useState<Info | null>(null);
  const [open, setOpen] = useState(false);
  const [hidden, setHidden] = useState<Set<number>>(new Set());
  const [saving, setSaving] = useState(false);
  const btnRef = useRef<HTMLButtonElement>(null);
  usePopupBack(open, () => setOpen(false), btnRef);
  const url = `${api}/api/orders/manager-visibility`;

  const load = async (): Promise<Info | null> => {
    const j = await fetch(url, { headers: { Authorization: `Bearer ${token}` } }).then(r => r.json()).catch(() => null);
    if (!j?.success) return null;
    setInfo(j.data);
    return j.data;
  };
  const [tries, setTries] = useState(0);
  useEffect(() => {
    if (!token) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    // فشل عابر (السيرفر يُعاد تشغيله) لا يخفي الزر حتى تحديث الصفحة
    load().then(d => { if (!d && tries < 5) timer = setTimeout(() => setTries(n => n + 1), 5000); });
    return () => clearTimeout(timer);
  }, [token, tries]); // eslint-disable-line react-hooks/exhaustive-deps

  if (!info?.receiver || !info.managers.length) return null;

  const openModal = async () => {
    const d = (await load()) ?? info; // الأعداد الحالية
    setHidden(new Set(d.managers.filter(m => !m.visible).map(m => m.id)));
    setOpen(true);
  };
  const toggle = (id: number) => setHidden(prev => {
    const n = new Set(prev); if (n.has(id)) n.delete(id); else n.add(id); return n;
  });
  const save = async () => {
    setSaving(true);
    const j = await fetch(url, {
      method: 'PUT', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ hiddenIds: [...hidden] }),
    }).then(r => r.json()).catch(() => null);
    setSaving(false);
    if (!j?.success) { window.alert('تعذّر الحفظ — حاول مرة أخرى.'); return; }
    setInfo(j.data); setOpen(false); onSaved();
  };

  const shown = info.managers.filter(m => m.visible).length;
  const all = info.managers.length;
  const small = { padding: '5px 10px', background: '#fff', border: '1px solid #e2e8f0', borderRadius: 8, fontSize: 12, fontWeight: 700, cursor: 'pointer' } as const;

  return (
    <>
      <button ref={btnRef} onClick={openModal}
        title="وافق على ظهور الطلبيات المحلَّلة عند كل مدير شركة، أو أبقِها عندك"
        style={{ padding: '7px 12px', background: '#fff', color: '#0f766e', border: '1px solid #99f6e4', borderRadius: 8, fontWeight: 800, fontSize: 12.5, cursor: 'pointer', whiteSpace: 'nowrap' }}>
        👁️ ظهورها عند المدراء ({shown}/{all})
      </button>
      {open && (
        <div onClick={() => setOpen(false)} style={{ position: 'fixed', inset: 0, background: 'rgba(15,23,42,.45)', zIndex: 1000, display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 16 }}>
          <div onClick={e => e.stopPropagation()} dir="rtl" style={{ background: '#fff', color: '#1f2937', borderRadius: 12, padding: 18, width: 'min(460px, 100%)', maxHeight: '80vh', overflow: 'auto', boxShadow: '0 20px 50px rgba(0,0,0,.25)' }}>
            <div style={{ fontWeight: 800, fontSize: 15, marginBottom: 4 }}>👁️ ظهور الطلبيات عند المدراء</div>
            <div style={{ fontSize: 12, fontWeight: 400, color: '#64748b', marginBottom: 10, lineHeight: 1.7 }}>
              المدير المفعّل تظهر عنده الطلبيات التي تخص ايتماته ليراجعها ويحفظها. غير المفعّل لا تظهر عنده، وتبقى عندك لتراجعها أنت. يشمل الطلبيات الحالية والقادمة.
            </div>
            <div style={{ display: 'flex', gap: 6, marginBottom: 6 }}>
              <button style={small} onClick={() => setHidden(new Set())}>تفعيل الكل</button>
              <button style={small} onClick={() => setHidden(new Set(info.managers.map(m => m.id)))}>إيقاف الكل</button>
            </div>
            {info.managers.map(m => {
              const on = !hidden.has(m.id);
              return (
                <label key={m.id} style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '8px 4px', borderBottom: '1px solid #f1f5f9', cursor: 'pointer', fontSize: 13 }}>
                  <input type="checkbox" checked={on} onChange={() => toggle(m.id)} />
                  <span style={{ flex: 1, minWidth: 0 }}>
                    <span style={{ fontWeight: 700 }}>{m.name}</span>
                    {m.company && <span style={{ fontWeight: 400, color: '#64748b' }}> · {m.company}</span>}
                    {m.pending > 0 && <span style={{ fontWeight: 400, color: '#64748b' }}> · {m.pending} طلبية معلَّقة</span>}
                    {!on && m.isHelper && (
                      <span style={{ display: 'block', fontSize: 11.5, fontWeight: 600, color: '#b45309' }}>
                        هو من مساعديك ويرى كل طلبياتك. أزِله من «مساعدون» أيضاً كي لا تظهر له.
                      </span>
                    )}
                  </span>
                  <span style={{ fontSize: 11.5, fontWeight: 800, color: on ? '#0f766e' : '#b45309', whiteSpace: 'nowrap' }}>{on ? 'تظهر له' : 'لا تظهر له'}</span>
                </label>
              );
            })}
            <div style={{ display: 'flex', gap: 8, marginTop: 14, justifyContent: 'flex-end' }}>
              <button onClick={() => setOpen(false)} style={{ padding: '7px 14px', background: '#fff', border: '1px solid #e2e8f0', borderRadius: 8, cursor: 'pointer' }}>إلغاء</button>
              <button onClick={save} disabled={saving} style={{ padding: '7px 16px', background: '#0f766e', color: '#fff', border: 'none', borderRadius: 8, fontWeight: 800, cursor: 'pointer' }}>{saving ? '⏳ جاري الحفظ…' : 'حفظ'}</button>
            </div>
          </div>
        </div>
      )}
    </>
  );
}
