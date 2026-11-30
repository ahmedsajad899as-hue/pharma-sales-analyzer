import { useState, useEffect, useCallback, useRef, DragEvent } from 'react';

const API = import.meta.env.VITE_API_URL || '';

export interface UpFile { id: number; originalName: string; uploadedAt: string; rowCount: number; }

/**
 * إدارة ملفات سياق `pharmacy_net` (رفع/اختيار/حذف) — مشتركة بين صفحة Pharmacy Net
 * وصفحة تحليل الإيتم المستقلة، فكلتاهما تحلّل نفس مجموعة الملفات المرفوعة.
 */
export function usePharmacyNetFiles(token: string | null, userId?: number | null, opts: { salesSource?: boolean } = {}) {
  const headers = { Authorization: `Bearer ${token}` };
  // تحديد الملفات يُحفظ لكل مستخدم على حدة، ويبقى كما هو عبر الريفرش/الخروج من
  // الصفحة/تسجيل الخروج والدخول، إلى أن يغيّره المستخدم بنفسه.
  const selKey   = `pharmacyNetSelFiles_${userId ?? 'anon'}`;
  const knownKey = `pharmacyNetKnownFiles_${userId ?? 'anon'}`;

  // «+ ملفات تحليل المبيعات» (صفحة Pharmacy Net وحدها): الملفات المفعّلة هناك — مكتب +
  // ميركاتو بلا اليزن + اللكوديشن — تُضاف لملفات الصفحة بلا تكرار (الخادم: sales-source.js).
  // الافتراضي مُفعَّل؛ الاختيار يُحفظ لكل مستخدم.
  const salesKey = `pharmacyNetWithSales_${userId ?? 'anon'}`;
  const [withSalesRaw, setWithSalesRaw] = useState<boolean>(() => {
    try { return localStorage.getItem(salesKey) !== '0'; } catch { return true; }
  });
  useEffect(() => {
    try { setWithSalesRaw(localStorage.getItem(salesKey) !== '0'); } catch {}
  }, [salesKey]);
  const withSales = !!opts.salesSource && withSalesRaw;
  const setWithSales = useCallback((v: boolean) => {
    setWithSalesRaw(v);
    try { localStorage.setItem(salesKey, v ? '1' : '0'); } catch {}
  }, [salesKey]);

  const [files, setFiles]               = useState<UpFile[]>([]);
  const [selFiles, setSelFilesRaw]      = useState<Set<number>>(new Set());
  const [filesLoading, setFilesLoading] = useState(false);

  // بديل عن setSelFiles العادي: يحفظ التحديد في localStorage فور تغييره
  const setSelFiles = useCallback((update: Set<number> | ((prev: Set<number>) => Set<number>)) => {
    setSelFilesRaw(prev => {
      const next = typeof update === 'function' ? (update as (p: Set<number>) => Set<number>)(prev) : update;
      try { localStorage.setItem(selKey, JSON.stringify([...next])); } catch {}
      return next;
    });
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selKey]);

  const [uploading, setUploading]       = useState(false);
  const [uploadMsg, setUploadMsg]       = useState<{ ok: boolean; text: string } | null>(null);
  const [dragOver, setDragOver]         = useState(false);
  const [showUpload, setShowUpload]     = useState(false);
  const [clearing, setClearing]         = useState(false);
  const [showClearConfirm, setShowClearConfirm] = useState(false);
  const [confirmDeleteFileId, setConfirmDeleteFileId] = useState<number | null>(null);
  const [deletingFileId, setDeletingFileId] = useState<number | null>(null);
  const uploadInputRef = useRef<HTMLInputElement>(null);

  // Pre-upload currency selection
  const [pendingFile, setPendingFile]   = useState<File | null>(null);
  const [preCurrency, setPreCurrency]   = useState<'IQD' | 'USD'>('USD');
  const [preRate, setPreRate]           = useState<string>('1470');

  const requestUpload = (file: File) => {
    if (!file.name.match(/\.(xlsx|xls|csv)$/i)) { setUploadMsg({ ok: false, text: 'يُسمح فقط بـ Excel أو CSV' }); return; }
    setPreCurrency('USD');
    setPreRate('1470');
    setPendingFile(file);
  };

  const uploadFile = useCallback(async (file: File, sourceCurrency: 'IQD' | 'USD', exchangeRate: number) => {
    setUploading(true); setUploadMsg(null);
    const fd = new FormData();
    fd.append('file', file);
    fd.append('fileType', 'pharmacy_net');
    fd.append('sourceCurrency', sourceCurrency);
    try {
      const res  = await fetch(`${API}/api/upload-sales`, { method: 'POST', body: fd, headers: { Authorization: `Bearer ${token}` } });
      const data = await res.json();
      if (!res.ok) throw new Error(data.message || data.error || 'فشل الرفع');
      const newId = data.data?.uploadedFile?.id ?? data.uploadedFile?.id;
      if (newId) {
        await fetch(`${API}/api/files/${newId}/currency`, {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
          body: JSON.stringify({ currencyMode: sourceCurrency, exchangeRate, sourceCurrency }),
        });
      }
      setUploadMsg({ ok: true, text: `تم رفع ${file.name} — ${data.data?.rowCount ?? ''} سجل` });
      const r2 = await fetch(`${API}/api/files?context=pharmacy_net`, { headers: { Authorization: `Bearer ${token}` } });
      const d2 = await r2.json();
      const all: UpFile[] = Array.isArray(d2.data) ? d2.data : [];
      setFiles(all);
      setSelFiles(prev => { const s = new Set(prev); if (newId) s.add(newId); return s; });
      setTimeout(() => setUploadMsg(null), 7000);
    } catch (e: any) { setUploadMsg({ ok: false, text: e.message || 'حدث خطأ' }); }
    finally { setUploading(false); }
  }, [token]);

  const handleDrop = (e: DragEvent<HTMLDivElement>) => { e.preventDefault(); setDragOver(false); const file = e.dataTransfer.files[0]; if (file) requestUpload(file); };

  // لصق ملف (Ctrl+V) — يعمل سواء كان الملف منسوخاً من الواتساب (مستندات) أو من الحاسوب
  useEffect(() => {
    if (!showUpload) return;
    const onPaste = (e: ClipboardEvent) => {
      const file = e.clipboardData?.files?.[0];
      if (file) { e.preventDefault(); requestUpload(file); }
    };
    document.addEventListener('paste', onPaste);
    return () => document.removeEventListener('paste', onPaste);
  }, [showUpload]);

  const clearAllData = useCallback(async () => {
    setClearing(true);
    try {
      for (const f of files) {
        await fetch(`${API}/api/files/${f.id}`, { method: 'DELETE', headers: { Authorization: `Bearer ${token}` } });
      }
      setFiles([]);
      setSelFiles(new Set());
    } finally { setClearing(false); setShowClearConfirm(false); }
  }, [files, token]);

  const deleteOneFile = useCallback(async (id: number) => {
    setDeletingFileId(id);
    try {
      await fetch(`${API}/api/files/${id}`, { method: 'DELETE', headers: { Authorization: `Bearer ${token}` } });
      setFiles(prev => prev.filter(f => f.id !== id));
      setSelFiles(prev => { const s = new Set(prev); s.delete(id); return s; });
    } finally { setDeletingFileId(null); setConfirmDeleteFileId(null); }
  }, [token]);

  const toggleFile = (id: number) => setSelFiles(prev => { const s = new Set(prev); s.has(id) ? s.delete(id) : s.add(id); return s; });
  const selectAll  = () => setSelFiles(new Set(files.map(f => f.id)));
  const selectNone = () => setSelFiles(new Set());

  const fileIdsParam = [...selFiles].join(',');
  const fileQuery    = (fileIdsParam ? `?fileIds=${fileIdsParam}` : '?') + (withSales ? '&withSales=1' : '');

  useEffect(() => {
    setFilesLoading(true);
    fetch(`${API}/api/files?context=pharmacy_net`, { headers }).then(r => r.json()).then(d => {
      const all: UpFile[] = Array.isArray(d.data) ? d.data : [];
      setFiles(all);
      const allIds = all.map(f => f.id);

      let persistedSel: number[] | null = null;
      let persistedKnown: number[] = [];
      try {
        const rawSel = localStorage.getItem(selKey);
        if (rawSel !== null) persistedSel = JSON.parse(rawSel);
        persistedKnown = JSON.parse(localStorage.getItem(knownKey) || '[]');
      } catch {}

      // أول زيارة لهذا المستخدم (لا يوجد تحديد محفوظ) → التحديد الافتراضي: كل الملفات.
      // بعد ذلك: نحافظ على اختيار المستخدم كما هو، ونُدرج تلقائياً فقط الملفات
      // الجديدة التي لم يسبق له رؤيتها (لم تكن ضمن known من قبل).
      const nextSel = persistedSel === null
        ? new Set(allIds)
        : new Set(allIds.filter(id => (persistedSel as number[]).includes(id) || !persistedKnown.includes(id)));
      setSelFiles(nextSel);
      try { localStorage.setItem(knownKey, JSON.stringify(allIds)); } catch {}
    }).catch(() => {}).finally(() => setFilesLoading(false));
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [token, userId]);

  return {
    files, selFiles, filesLoading, fileIdsParam, fileQuery,
    withSales, setWithSales,
    toggleFile, selectAll, selectNone,
    uploading, uploadMsg, dragOver, setDragOver, showUpload, setShowUpload,
    requestUpload, uploadFile, handleDrop, uploadInputRef,
    pendingFile, setPendingFile, preCurrency, setPreCurrency, preRate, setPreRate,
    clearing, showClearConfirm, setShowClearConfirm, clearAllData,
    confirmDeleteFileId, setConfirmDeleteFileId, deletingFileId, deleteOneFile,
  };
}
