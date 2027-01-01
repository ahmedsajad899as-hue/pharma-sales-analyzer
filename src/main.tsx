import React, { Suspense, lazy } from 'react'
import ReactDOM from 'react-dom/client'
import App from './App.tsx'
import { startAutoUpdate } from './lib/autoUpdate'
import { initTabSession, getAuthToken } from './lib/authStorage'

// كل تبويب يحمل جلسته (lib/authStorage.ts) — الدخول بحساب آخر لا يُخرج التبويبات الأخرى
initTabSession()
import './index.css'

// لوحة السوبر-أدمن تُحمَّل عند الحاجة فقط. الاستيراد الثابت كان يسحب معه 9 صفحات
// سوبر-أدمن + مكتبة xlsx إلى حزمة الدخول (index-*.js)، فيصير كل مستخدم عادي
// ينزّل ويحلّل ~1.5MB لا يستعمل منها شيئاً قبل أن تظهر الواجهة.
const SuperAdminApp = lazy(() => import('./SuperAdminApp.tsx'))
// تطبيق أصحاب الصيدليات (/pharmacy): حسابه وتوكنه مستقلان عن التطبيق
const PharmacyApp = lazy(() => import('./pharmacy/PharmacyApp.tsx'))

// ── Impersonation bootstrap: if opened via ?imp=1, read one-time token from localStorage ──
const _impParams = new URLSearchParams(window.location.search);
if (_impParams.get('imp') === '1') {
  try {
    const raw = localStorage.getItem('_imp');
    if (raw) {
      const { token, user } = JSON.parse(raw);
      localStorage.removeItem('_imp');
      sessionStorage.setItem('_imp_token', token);
      sessionStorage.setItem('_imp_user', JSON.stringify(user));
      sessionStorage.setItem('_is_impersonating', '1');
    }
  } catch {}
  window.history.replaceState({}, '', '/');
}

// ── Share target: sw.js خزّن الصور المُشارَكة (من واتساب مثلاً) وحوّل إلى ?share-target=1 ──
if (_impParams.get('share-target') === '1') {
  try { sessionStorage.setItem('ro-share', '1'); } catch {}
  // فتحٌ بالمشاركة: App.tsx لا يضيف مدخل سجلّ فيبقى للصفحة حقّ إغلاق نفسها بعد الحفظ
  (window as any).__ordineShareLaunch = true;
  window.history.replaceState({}, '', '/');
}

// ── رمز QR لصيدلية فتحه المندوب بكاميرا هاتفه: /?pharmacy=123456 ← صفحة «صيدلياتي والبونص» ──
if (window.location.pathname === '/' && /^\d{6}$/.test(_impParams.get('pharmacy') || '')) {
  try { sessionStorage.setItem('pharmacy-code', _impParams.get('pharmacy')!); } catch {}
  window.history.replaceState({}, '', '/');
}
// صاحب صيدلية ثبّت التطبيق من الصفحة الرئيسية: الأيقونة تفتح «/» وهو بلا حساب فيها
if (window.location.pathname === '/' && !getAuthToken() && localStorage.getItem('pharmacy_token')) {
  window.history.replaceState({}, '', '/pharmacy');
}

// ── Global fetch interceptor: attach JWT to every /api request ──────────
// Only injects auth_token if no Authorization header is already provided
const _origFetch = window.fetch.bind(window);
window.fetch = function(input: RequestInfo | URL, init: RequestInit = {}) {
  const token = getAuthToken();
  const url   = typeof input === 'string' ? input : (input instanceof Request ? input.url : input.toString());
  const existingAuth = (init.headers as Record<string,string>)?.['Authorization'];
  if (token && !existingAuth && (url.includes('localhost:8080') || url.startsWith('/api'))) {
    init = {
      ...init,
      headers: {
        ...init.headers,
        Authorization: `Bearer ${token}`,
      },
    };
  }
  return _origFetch(input, init);
};

// ── Register Service Worker for PWA installability ──────────────────────
if ('serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('/sw.js').catch(() => {/* ignore */});
  });
}

// ── نسخة جديدة بعد النشر تُطبَّق تلقائياً بلا ري فرش (src/lib/autoUpdate.ts) ──
startAutoUpdate();

const isSuperAdmin = window.location.pathname.startsWith('/super-admin')
const isPharmacy = /^\/pharmacy\/?$/.test(window.location.pathname)

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    {isSuperAdmin
      ? <Suspense fallback={null}><SuperAdminApp /></Suspense>
      : isPharmacy ? <Suspense fallback={null}><PharmacyApp /></Suspense>
      : <App />}
  </React.StrictMode>,
)
