// ════════════════════════════════════════════════════════════════════════════
// IraqRepsMap — خريطة العراق التفاعلية: لكل محافظة (عدا بغداد) عدد الشركات العاملة
// فيها، ومبيع كل شركة، والمندوبون العلميون التابعون لكل شركة.
//
// الحدود SVG مُسقَطة مسبقاً (src/data/iraqProvinces.ts) فلا مكتبة خرائط ولا بلاطات.
// المصادر:
//   • /api/reports/overall (مبيع − إرجاع) ← byProvince + byProvinceCompany: مبيع الشركات
//     بالمحافظة من الملفات نفسها — يعمل حتى قبل إنشاء حسابات المندوبين.
//   • مدير الشركة (company_manager) يرى مبيع تيمه وحده: teamManagerId = حسابه، نفس
//     فلتر شريحة «الشركة الرئيسية» في التحليل الشامل (ايتمات التيم المُسنَدة له).
//     بقية الأدوار ترى كل تيمات المكتب.
//   • بغداد: الضغط عليها يفتح خريطتها — خريطة حقيقية بأسماء المناطق والشوارع
//     (Leaflet، BaghdadSalesMap) أو مخطط الكرخ/الرصافة (Area.subProvince). موقع كل
//     منطقة: سيرفي المندوب ← GPS الزيارات ← دليل أسماء أماكن بغداد (تقريبي)
//     (/api/reports/baghdad-area-points).
//   • /api/scientific-reps/province-map ← المندوبون العلميون بكل محافظة؛ تُنسَب الشركة
//     من `company` (الشركة الرئيسية لحساب المندوب) في قائمة reps الممرَّرة.
//     repKind='pharmacy' (المسوقون): بلا شركة رئيسية، فيُعرضون قائمةً واحدة لكل محافظة.
//   • الكوديشن: /api/reports/overall على ملفات الكوديشن المرئية (مفعّلة أم لا) — نفس
//     قواعد المحافظة/التيم/العملة التي يُحسب بها مبيع المحافظة، فالمقارنة متكافئة.
//   • مبيع المندوب العلمي = اللكوديشن = صفوف ميركاتو وملف اللكوديشن باسمه بلا تكرار، في العمود والخريطة الجانبية ونافذة الفرق والتقرير (server/lib/repLiquidation.js).
//     عرض المسوقين: ملفات الكوديشن. صفحة «مبيعات المندوبين» لا تدخل هنا.
//   • عرض «أسماء المندوبين»: لكل محافظة سطر للتيم ليدر بمبيعها ولكوديشنها الكليين، وتحته سطر لكل
//     مندوب برقميه: مبيع ايتماته في المحافظة (net، رقم الشركة كما في نافذة الفرق) ولكوديشنه
//     (personalNet). يدمج province-map مع /api/province-teams/directory. الضغط على اسم يفتح
//     تقريره في تلك المحافظة (onOpenRep).
//   • مدير المسوقين (scopedProvinces): جدول الأسماء وحده، بمحافظاته ومسوقيه فقط. مبيع المحافظة
//     = مجموع مسوقيه من province-map، بلا شركات ولا فرق العلميين ولا لكوديشن المكتب.
//
// ⚠️ الجلب يتحرّك بالملفات + الشهر فقط. حقلا التواريخ في ReportsPage يتبدّلان
// تلقائياً (فارغ↔مملوء)، وإدخالهما في الاعتماديات سبّب حلقة جلب لا تنتهي.
// ════════════════════════════════════════════════════════════════════════════

import React, { lazy, Suspense, useEffect, useMemo, useRef, useState } from 'react';
import { IRAQ_PROVINCE_SHAPES, IRAQ_MAP_VIEWBOX } from '../data/iraqProvinces';
import ProvinceTeamsDirectory from './ProvinceTeamsDirectory';
import FitToWidth from './FitToWidth';
import LoadingTrack from './LoadingTrack';
import MarketerFileNameLinkModal from './MarketerFileNameLinkModal';
import MarketerSalesModal from './MarketerSalesModal';
import { useIsMobile } from '../hooks/useIsMobile';
import { dofiedPeriod, type DofiedKind, type DofiedRef } from '../utils/dofiedLink';
import DofiedLink from './DofiedLink';
import { useExternalRepLinks, ExternalLinkMark } from './ExternalLinkMark';
import { BAGHDAD_SIDE_SHAPES, BAGHDAD_MAP_VIEWBOX } from '../data/baghdadSides';
// Leaflet + صورة القمر الصناعي تُحمَّل فقط عند فتح بغداد
const BaghdadSalesMap = lazy(() => import('./BaghdadSalesMap'));
import { useAuth } from '../context/AuthContext';

// netCond: للمسوّق — صفوفه في ملفات اللكوديشن (ملف المسوقين) ضمن netValue
interface RepRow { id: number; name: string; netValue: number; netQty?: number; netCond?: number }
// leader: تيم ليدر مسوقي المحافظة — غير قائد العلميين في ProvinceTeam
// unownedTransit: ترانزيت «فارمسي» بلا صاحب معروف بين مسوقي المحافظة — داخل totalValue، لا لمسوق.
interface RepProvinceRow { provinceName: string; totalValue: number; reps: RepRow[]; leader?: { id: number; name: string } | null; unownedTransit?: { value: number; count: number }; firstDate?: string; lastDate?: string }

interface Props {
  reps: { id: number; company?: string | null; sharedCompanies?: string | null }[];
  token: string | null;
  fileIds: number[];
  applyMonth: (p: URLSearchParams) => void;
  months?: string[];
  /** الشهر الافتراضي حُسم (شرائح الأشهر حُمِّلت) — قبله لا جلب. */
  ready?: boolean;
  /** وصلت قائمة المندوبين — قبلها القائمة الفارغة تعني «لم تُحمَّل» لا «لا مندوبين». */
  repsLoaded?: boolean;
  monthKey: string;
  fromDate: string;
  toDate: string;
  fmtVal: (n: number) => string;
  currencyLabel: string;
  /** زر «العلميين / المسوقين». بلا قيمة = قائمة مختلطة كما هي (أدوار بلا الزر). */
  repKind?: 'scientific' | 'pharmacy';
  /** مدير المسوقين: المحافظات المسنَدة له. بلا قيمة = كل المحافظات وكل البيانات. */
  scopedProvinces?: string[];
  /** يُزاد بعد حفظ كوديشن جديد → تُجلب المقارنة من جديد بلا انتظار المخبأ. */
  conditionRev?: number;
  /** دنانير الوحدة الواحدة من قيم التقارير: سعر الصرف حين تكون بالدولار، و1 حين تكون بالدينار. */
  /** زر «إدخال كوديشن (إكسل)» — يظهر فقط إن مُرِّر. */
  onAddCondition?: () => void;
  /** عرض الأسماء: الضغط على اسم يفتح تقرير المندوب أسفل الجدول. */
  onOpenRep?: (repId: number, province: string) => void;
  /** المندوب المفتوح تقريره الآن ومحافظته — يُميَّز اسمه في صفها من الجدول. */
  selectedRepId?: string | null;
  selectedProvince?: string | null;
}

interface CompanyCell { name: string; value: number; cond: number; reps: RepRow[] }
interface ProvinceCell { name: string; total: number; cond: number; companies: CompanyCell[]; marketers: RepRow[]; unowned?: { value: number; count: number } }
// فرق المحافظات بصيغة مختصرة للمخبأ. p المحافظة، lr معرّف مندوب القائد، u حساب المندوب.
// all = مبيع ايتمات المندوب في المحافظة، liq = لكوديشنه.
type TeamLite = { p: string; leader: string | null; lr: number | null; reps: { u: number; id: number | null; name: string; active: boolean; kind: string; co: string; all: number; liq: number; ml: boolean; tq: number; aq: number }[] };
// tq/aq: تارگت المندوب (كمية) وما حققه منه = كمية لكوديشنه على ايتمات التارگت وحدها، كعمود «الإنجاز» في نافذة الفرق.
// null = الرقم غير معروف: المندوب ظهر من province-map فقط (خارج فريق المحافظة)
interface NameRep { key: string; id: number | null; u?: number | null; name: string; company: string; sales: number | null; cond: number | null; active: boolean; tq?: number; aq?: number }
interface NameRow { leader: { id: number | null; name: string } | null; reps: NameRep[] }
// مبيع العلميين لكل محافظة من ملفات ميركاتو واللكوديشن، بعملة التقارير.
// company=null: ايتم بلا مدير شركة
type RepSaleRow = { province: string; company: string | null; usd?: number };

const norm = (s: string) => String(s || '').trim().replace(/[أإآ]/g, 'ا').replace(/ى/g, 'ي').replace(/ة/g, 'ه').replace(/\s+/g, ' ');
const BAGHDAD = norm('بغداد');
const UNASSIGNED = norm('غير مصنّف');
const NO_COMPANY = 'بدون شركة';
// /api/reports/overall يُرجع اسم المنطقة حين لا تُعرف محافظتها — ليست محافظة ولا تدخل الصفوف.
const OFFICIAL_PROVINCES = new Set(IRAQ_PROVINCE_SHAPES.map(s => norm(s.name)));

// إزاحة الدبوس للمحافظات المتلاصقة الصغيرة كي لا تتراكب الأسماء
const LABEL_NUDGE: Record<string, [number, number]> = {
  [norm('كربلاء')]: [-30, 0], [norm('بابل')]: [22, -2], [norm('دهوك')]: [0, 10],
  [norm('القادسية')]: [-4, 24], [norm('واسط')]: [18, 0],
};

// مخبأ بطبقتين: ذاكرة الوحدة (تبقى بعد مغادرة الصفحة) + localStorage (يبقى بعد
// إعادة تحميل المتصفح) — فالدخول للخريطة يعرض آخر بيانات فوراً ثم يُجدّدها بصمت.
// bga = مناطق بغداد: a اسم المنطقة، s قسمها (الكرخ/الرصافة أو null)، v صافي المبيع
type SalesRows = { prov: Map<string, { name: string; value: number }>; pc: { p: string; c: string; v: number }[]; bga: { a: string; s: string | null; v: number }[] };
// المفتاح = المستخدم + العرض + الشهر فقط، وsig = الملفات والمندوبون الذين حُسبت لهم. اختلاف sig لا يُخفي
// آخر صفحة شاهدها المستخدم: تُعرض فوراً ثم تُستبدل بالجديد (طلب 2026-12-26، كان ينتظر ~20 ثانية).
// at = وقت حساب السيرفر (X-Heavy-At): نسخة السيرفر المحفوظة لا تستبدل المعروض إلا إن كانت أحدث منه.
type CacheEntry = { v: any; t: number; sig?: string; at?: number };
const heavyH = (H: Record<string, string>, fresh = false): Record<string, string> => ({ ...H, ...(fresh ? { 'X-Heavy-Fresh': '1' } : { 'X-Heavy-Long': '1' }) });
const heavyInfo = (...rs: Response[]) => ({
  stale: rs.some(r => r.headers.get('X-Heavy-Cache') === 'stale'),
  at: Math.min(...rs.map(r => Number(r.headers.get('X-Heavy-At')) || 0)),
});
const newerThan = (hit: CacheEntry | undefined, sig: string, at: number) => !hit || hit.sig !== sig || at > (hit.at || hit.t);
// التحميل المسبق للأشهر الأخرى: ما حُفظ خلال 10 دقائق يكفي — فتحه يعرضه ثم يتحقق منه.
const prefetched = (e: CacheEntry | undefined, sig: string) => !!e && e.sig === sig && Date.now() - e.t < 10 * 60 * 1000;
const isFresh = (e: CacheEntry | undefined, sig: string) => !!e && e.sig === sig && Date.now() - e.t < FRESH_MS;
const MEM = new Map<string, CacheEntry>();
// رد /api/province-teams/directory كاملاً (بالايتمات) لنفس مفتاح t5 — نافذة الفرق تفتح منه فوراً بلا
// إعادة الطلب الثقيل. في الذاكرة فقط (حجمه أكبر من أن يُحفظ في localStorage).
const FULL_DIR = new Map<string, { teams: any[]; t: number }>();
// v7: تُسقط ردوداً فارغة خُزّنت من 502 أثناء إعادة تشغيل السيرفر
// v8: province-map أعاد [] للمسوقين دقائق (12-03، خطأ groupBy) وخُزّن — الصفحة الباقية بالذاكرة لا تعيد الجلب
// v9: عرض المسوقين لغير مديرهم — أرقام الفرق كانت تمحو أرقام المسوقين
// v11: مسح ملف المسوقين 12-14 — أرقام قديمة بقيت بالمتصفح
// v12: مفتاح بلا رمز الجلسة ولا ترتيب الملفات
const LS_PREFIX = 'iqmap:v12:';
const LS_MAX = 40;
const FRESH_MS = 30 * 1000;
// 502/503/504 أو انقطاع (إعادة تشغيل السيرفر عند النشر): يُعاد الطلب بدل اعتبار الرد «لا بيانات».
// إن بقي الفشل يُرمى خطأ فلا يُخزَّن فراغ في المخبأ (2026-12-01: أسماء ديسمبر اختفت بسبب 502 خُزّن فارغاً).
async function fetchRetry(url: string, init: RequestInit, tries = 4): Promise<Response> {
  for (let i = 0; ; i++) {
    try {
      const r = await fetch(url, init);
      if (r.status < 500 || i >= tries - 1) {
        if (r.status >= 500) throw new Error(`تعذّر الاتصال بالسيرفر (${r.status})`);
        return r;
      }
    } catch (e: any) {
      if (e?.name === 'AbortError' || i >= tries - 1) throw e;
    }
    await new Promise(res => setTimeout(res, 1500 * (i + 1)));
    if (init.signal?.aborted) throw new DOMException('aborted', 'AbortError');
  }
}
function cacheGet(k: string): CacheEntry | undefined {
  const m = MEM.get(k); if (m) return m;
  try {
    const s = localStorage.getItem(LS_PREFIX + k);
    if (s) { const e = JSON.parse(s) as CacheEntry; MEM.set(k, e); return e; }
  } catch { /* تخزين غير متاح */ }
  return undefined;
}
/** stale = نسخة قديمة من السيرفر: تُحفظ لتُعرض في الفتحة القادمة، ولا تُعامل كحديثة. */
function cacheSet(k: string, v: any, sig = '', at = 0, stale = false) {
  const e: CacheEntry = { v, t: stale ? 0 : Date.now(), sig, at: at || undefined }; MEM.set(k, e);
  if (k.includes('@')) return; // «لغاية يوم»: ذاكرة الجلسة فقط، كي لا تطرد الأشهر المحفوظة
  try {
    const s = JSON.stringify(e);
    try { localStorage.setItem(LS_PREFIX + k, s); }
    catch { // امتلاء: نُخلي نصف محفوظاتنا الأقدم ونحاول مرة — وإلا ضاعت آخر صفحة عند إعادة الفتح
      const old = Object.keys(localStorage).filter(x => x.startsWith(LS_PREFIX) && !x.startsWith(`${LS_PREFIX}month|`) && x !== LS_PREFIX + k)
        .map(x => { try { const j = JSON.parse(localStorage.getItem(x) || '{}'); return { x, t: j.at || j.t || 0 }; } catch { return { x, t: 0 }; } })
        .sort((a, b) => a.t - b.t);
      old.slice(0, Math.ceil(old.length / 2)).forEach(o => localStorage.removeItem(o.x));
      localStorage.setItem(LS_PREFIX + k, s);
    }
    const keys: { k: string; t: number }[] = [];
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i);
      if (key?.startsWith(LS_PREFIX) && !key.startsWith(`${LS_PREFIX}month|`)) { try { const j = JSON.parse(localStorage.getItem(key) || '{}'); keys.push({ k: key, t: j.at || j.t || 0 }); } catch { keys.push({ k: key, t: 0 }); } }
    }
    if (keys.length > LS_MAX) keys.sort((x, y) => x.t - y.t).slice(0, keys.length - LS_MAX).forEach(x => localStorage.removeItem(x.k));
  } catch { /* امتلاء/حظر — الذاكرة تكفي */ }
}
/** تغيّرت البيانات: كل المحفوظ يصير قديماً — يُعرض مع شريط التحميل ويُطلب الجديد حتماً، ولا يُعامل
 *  كحديث أبداً (12-14: مسح ملف المسوقين ثم ظهرت أرقامه القديمة كأنها حديثة). */
function cacheMarkStale() {
  MEM.forEach(e => { e.t = 0; }); FULL_DIR.clear();
  try {
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (!k?.startsWith(LS_PREFIX) || k.startsWith(`${LS_PREFIX}month|`)) continue;
      const e = JSON.parse(localStorage.getItem(k) || 'null');
      if (e?.t) localStorage.setItem(k, JSON.stringify({ ...e, t: 0 }));
    }
  } catch { /* تخزين غير متاح */ }
}
if (typeof window !== 'undefined') {
  window.addEventListener('report-data-changed', cacheMarkStale);
  window.addEventListener('sales-files-changed', cacheMarkStale);
  try { // مخابئ الإصدارات السابقة
    Object.keys(localStorage).filter(k => k.startsWith('iqmap:') && !k.startsWith(LS_PREFIX)).forEach(k => localStorage.removeItem(k));
  } catch { /* تخزين غير متاح */ }
}
const packSales = (r: SalesRows) => ({ prov: [...r.prov], pc: r.pc, bga: r.bga });
const unpackSales = (v: any): SalesRows => ({ prov: new Map(v?.prov ?? []), pc: v?.pc ?? [], bga: v?.bga ?? [] });
const EMPTY_SALES: SalesRows = { prov: new Map(), pc: [], bga: [] };
// الكوديشن: all = كل صفوفه (منها ما لا يدخل تبويب المحافظة: ايتم غير مُسنَد لتيم)
type CondRows = { prov: Map<string, { name: string; value: number }>; pc: { p: string; c: string; v: number }[]; all: number };
const packCond = (r: CondRows) => ({ prov: [...r.prov], pc: r.pc, all: r.all });
const unpackCond = (v: any): CondRows => ({ prov: new Map(v?.prov ?? []), pc: v?.pc ?? [], all: v?.all ?? 0 });
const EMPTY_COND: CondRows = { prov: new Map(), pc: [], all: 0 };
const pctOf = (part: number, whole: number) => (whole > 0 ? (part / whole) * 100 : 0);
const pctTxt = (p: number) => `${p.toFixed(p >= 10 || p === 0 ? 0 : 1)}%`;
const toolbarBtn: React.CSSProperties = { border: '1px solid #cbd5e1', background: '#fff', color: '#475569', borderRadius: 6, padding: '1px 8px', fontSize: 10.5, lineHeight: 1.5, fontWeight: 600, whiteSpace: 'nowrap', cursor: 'pointer' };

const RAMP = ['#e0ecff', '#c7dbff', '#a3c2fb', '#78a3f5', '#4f84ea', '#2f66d6', '#1f4fb4', '#173a85'];
const VB = IRAQ_MAP_VIEWBOX;
const BVB = BAGHDAD_MAP_VIEWBOX;
// مفتاح اسم المنطقة — يطابق areaKey في reports.routes.js (مواقع السيرفي)
const areaKey = (s: string) => norm(s).replace(/ٱ/g, 'ا').replace(/ـ/g, '').replace(/^حي /, '');
const sideOf = (sub: string | null) => !sub ? null : norm(sub).includes('كرخ') ? 'الكرخ' : norm(sub).includes('رصاف') ? 'الرصافة' : null;
// مواقع مناطق بغداد: src = survey | visits | gazetteer (الأخير تقريبي من الاسم)
type BgPoint = { lat: number; lng: number; n: number; src: string };
// مخبأ جلسة بحسب قائمة أسماء المناطق المطلوبة
const BAGHDAD_POINTS = new Map<string, Promise<Map<string, BgPoint>>>();
// البطاقة الداكنة أعلى يمين الخريطة — معطّلة مؤقتاً بطلب المستخدم؛ true لإرجاعها.
const SHOW_HOVER_CARD = false;

// ── خلفية شبكية تفاعلية: نقاط تسبح ببطء وتتصل بخطوط فيما بينها، وتنجذب وتتوهّج
// قرب المؤشر. canvas خلف الخريطة بلا pointer-events — الماوس يُلتقط من العنصر الأب.
// تتوقف عند خروج الخريطة من الشاشة / إخفاء التبويب، وتُعطَّل مع «تقليل الحركة».
function PlexusBackground() {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const cv = ref.current; const host = cv?.parentElement; if (!cv || !host) return;
    const ctx = cv.getContext('2d'); if (!ctx) return;
    const still = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    const LINK = 80, MOUSE_R = 140;
    let w = 0, h = 0, raf = 0, visible = true;
    let pts: { x: number; y: number; vx: number; vy: number }[] = [];
    const mouse = { x: -1e4, y: -1e4, on: false };

    const resize = () => {
      const dpr = Math.min(2, window.devicePixelRatio || 1);
      w = host.clientWidth; h = host.clientHeight;
      cv.width = w * dpr; cv.height = h * dpr; cv.style.width = `${w}px`; cv.style.height = `${h}px`;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      const n = Math.round(Math.min(90, Math.max(30, (w * h) / 9000)));
      pts = Array.from({ length: n }, (_, i) => pts[i] ?? {
        x: Math.random() * w, y: Math.random() * h, vx: (Math.random() - 0.5) * 0.35, vy: (Math.random() - 0.5) * 0.35,
      });
    };

    const frame = () => {
      ctx.clearRect(0, 0, w, h);
      for (const p of pts) {
        let nearMouse = false;
        if (mouse.on) {
          const dx = mouse.x - p.x, dy = mouse.y - p.y, d = Math.hypot(dx, dy);
          if (d < MOUSE_R && d > 1) { nearMouse = true; p.vx += (dx / d) * 0.0012; p.vy += (dy / d) * 0.0012; }
        }
        // سقف سرعة منخفض، وأخفض قرب المؤشر: التجمّع حوله والتفرّق بعده بطيئان جداً
        const cap = nearMouse ? 0.18 : 0.4;
        const sp = Math.hypot(p.vx, p.vy);
        if (sp > cap) { p.vx *= cap / sp; p.vy *= cap / sp; }
        else if (sp < 0.12) { p.vx += (Math.random() - 0.5) * 0.04; p.vy += (Math.random() - 0.5) * 0.04; }
        p.x += p.vx; p.y += p.vy;
        if (p.x < 0 || p.x > w) { p.vx *= -1; p.x = Math.max(0, Math.min(w, p.x)); }
        if (p.y < 0 || p.y > h) { p.vy *= -1; p.y = Math.max(0, Math.min(h, p.y)); }
      }
      // خطوط بين النقاط المتقاربة — أوضح كلما اقتربت من المؤشر
      for (let i = 0; i < pts.length; i++) {
        const a = pts[i];
        for (let j = i + 1; j < pts.length; j++) {
          const b = pts[j];
          const d = Math.hypot(a.x - b.x, a.y - b.y); if (d > LINK) continue;
          const near = mouse.on ? Math.max(0, 1 - Math.hypot((a.x + b.x) / 2 - mouse.x, (a.y + b.y) / 2 - mouse.y) / MOUSE_R) : 0;
          ctx.strokeStyle = `rgba(47,102,214,${(1 - d / LINK) * (0.09 + near * 0.35)})`;
          ctx.lineWidth = 0.8 + near * 0.6;
          ctx.beginPath(); ctx.moveTo(a.x, a.y); ctx.lineTo(b.x, b.y); ctx.stroke();
        }
      }
      // خطوط من المؤشر إلى النقاط القريبة
      if (mouse.on) {
        for (const p of pts) {
          const d = Math.hypot(p.x - mouse.x, p.y - mouse.y); if (d > MOUSE_R) continue;
          ctx.strokeStyle = `rgba(31,79,180,${(1 - d / MOUSE_R) * 0.4})`; ctx.lineWidth = 1;
          ctx.beginPath(); ctx.moveTo(mouse.x, mouse.y); ctx.lineTo(p.x, p.y); ctx.stroke();
        }
      }
      for (const p of pts) {
        const near = mouse.on ? Math.max(0, 1 - Math.hypot(p.x - mouse.x, p.y - mouse.y) / MOUSE_R) : 0;
        ctx.fillStyle = `rgba(31,79,180,${0.35 + near * 0.55})`;
        ctx.beginPath(); ctx.arc(p.x, p.y, 1.6 + near * 1.6, 0, Math.PI * 2); ctx.fill();
      }
      if (!still && visible && !document.hidden) raf = requestAnimationFrame(frame);
    };
    const kick = () => { cancelAnimationFrame(raf); raf = requestAnimationFrame(frame); };

    const onMove = (e: MouseEvent) => { const r = host.getBoundingClientRect(); mouse.x = e.clientX - r.left; mouse.y = e.clientY - r.top; mouse.on = true; if (still) kick(); };
    const onLeave = () => { mouse.on = false; if (still) kick(); };
    const onVis = () => { if (!document.hidden && visible) kick(); };
    const ro = new ResizeObserver(() => { resize(); kick(); });
    const io = new IntersectionObserver(([en]) => { visible = en.isIntersecting; if (visible) kick(); });
    ro.observe(host); io.observe(host);
    host.addEventListener('mousemove', onMove, { passive: true });
    host.addEventListener('mouseleave', onLeave);
    document.addEventListener('visibilitychange', onVis);
    resize(); kick();
    return () => {
      cancelAnimationFrame(raf); ro.disconnect(); io.disconnect();
      host.removeEventListener('mousemove', onMove); host.removeEventListener('mouseleave', onLeave);
      document.removeEventListener('visibilitychange', onVis);
    };
  }, []);
  return <canvas ref={ref} aria-hidden style={{ position: 'absolute', inset: 0, zIndex: 0, pointerEvents: 'none' }} />;
}

export default function IraqRepsMap({ reps, token, fileIds, applyMonth, months = [], ready = true, repsLoaded = true, monthKey, fromDate, toDate, fmtVal, currencyLabel, repKind, scopedProvinces, conditionRev = 0, onAddCondition, onOpenRep, selectedRepId, selectedProvince }: Props) {
  const scopedKey = scopedProvinces?.join('|');
  const scopedSet = useMemo(() => (scopedProvinces ? new Set(scopedProvinces.map(norm)) : null), [scopedKey]); // eslint-disable-line react-hooks/exhaustive-deps
  const marketersOnly = !!scopedSet;
  const [viewState, setViewState] = useState<'names' | 'map'>(() => sessionStorage.getItem('rpt_provView') === 'map' ? 'map' : 'names');
  const view = marketersOnly ? 'names' : viewState;
  const setView =(v: 'names' | 'map') => { setViewState(v); try { sessionStorage.setItem('rpt_provView', v); } catch { /* ignore */ } };
  const [teams, setTeams] = useState<TeamLite[]>([]);
  const [loadingTeams, setLoadingTeams] = useState(false);
  // ملاحظة قصيرة أمام كل مندوب (مثل «شمال بابل») — يكتبها السوبر أدمن وتظهر للجميع
  const [repNotes, setRepNotes] = useState<Record<string, string>>({});
  // المحافظة المفتوح توزيع شركاتها في جدول الأسماء
  const [openProv, setOpenProv] = useState<string | null>(null);
  const marketers = repKind === 'pharmacy';
  const isMobile = useIsMobile();
  // عرض العلميين: اللكوديشن = ميركاتو وملف اللكوديشن النشطان بأسمائهم.
  const liqMode = !marketers && !marketersOnly;
  const repWord = marketers ? 'مسوّق' : 'مندوب علمي';
  const { user } = useAuth();
  // مدير الشركة: مبيع تيمه فقط — لا بقية شركات المكتب
  const ownTeamId = user?.role === 'company_manager' ? user.id : null;
  // مدير شركة يفتح «المسوقين» يبقى على مبيع تيمه؛ مدير المسوقين وإدارة المكتب: ايتمات المسوقين كلها
  const marketerItems = marketersOnly || (marketers && !ownTeamId);
  const [repData, setRepData] = useState<RepProvinceRow[]>([]);
  // نافذة ربط المسوّق باسمه في ملف المسوقين (MarketerFileNameLinkModal) — linkRev يعيد جلب أرقامهم بعد الحفظ
  const [linkRep, setLinkRep] = useState<{ id: number; name: string; province: string } | null>(null);
  const [linkRev, setLinkRev] = useState(0);
  const [unmOpen, setUnmOpen] = useState(false); // قائمة أسماء الملف غير المربوطة
  const [salesRows, setSalesRows] = useState<SalesRows>(EMPTY_SALES);
  // خريطة بغداد: مفتوحة؟ + طريقة العرض + قسم/منطقة مختارة
  const [bgOpen, setBgOpen] = useState(false);
  const [bgMode, setBgMode] = useState<'map' | 'sides'>('map');
  const [bgBubbles, setBgBubbles] = useState(true);
  const [bgSide, setBgSide] = useState<string | null>(null);
  const [bgArea, setBgArea] = useState<string | null>(null);
  const [bgPoints, setBgPoints] = useState<Map<string, BgPoint> | null>(null);
  const [err, setErr] = useState('');
  const [hover, setHover] = useState<string | null>(null);
  const [sel, setSel] = useState<string | null>(null);
  const [teamsOpen, setTeamsOpen] = useState(false);
  // نافذة مبيعات المسوّق (ايتماته ثم لكوديشنه) — طلب 2026-12-05
  const [salesRep, setSalesRep] = useState<{ id: number; name: string; province: string } | null>(null);
  // محافظة ضُغطت من الخريطة → النافذة تفتح على فريقها مباشرة (null = كل الفرق)
  const [dirProvince, setDirProvince] = useState<string | null>(null);
  // مندوب ضُغط اسمه في جدول الأسماء → النافذة تفتح على جدول ايتماته مباشرة
  const [dirRepUserId, setDirRepUserId] = useState<number | null>(null);
  const wrapRef = useRef<HTMLDivElement>(null);
  const [wrapW, setWrapW] = useState(1200);

  // مرتَّبة: ترتيب القائمة يتغيّر بين فتحة وأخرى فكان يُلغي المخبأ هنا وفي السيرفر
  const repIdsKey = reps.map(r => r.id).sort((a, b) => a - b).join(',');
  const companyOf = useMemo(() => new Map(reps.map(r => [r.id, (r.company || '').trim() || NO_COMPANY])), [reps]);

  useEffect(() => {
    const el = wrapRef.current; if (!el) return;
    // عتبة 24px: ظهور شريط تمرير الصفحة يغيّر العرض قليلاً — تجاهله لتفادي الاهتزاز.
    const ro = new ResizeObserver(() => setWrapW(prev => Math.abs(el.clientWidth - prev) > 24 ? el.clientWidth : prev));
    ro.observe(el); if (el.clientWidth > 0) setWrapW(el.clientWidth);
    return () => ro.disconnect();
  }, []);

  const latest = useRef({ applyMonth, fromDate, toDate });
  latest.current = { applyMonth, fromDate, toDate };

  const monthsRef = useRef(months); monthsRef.current = months;
  const tok = (token || '').slice(-12);
  const fileKey = [...fileIds].sort((a, b) => a - b).join(',');
  const uid = user?.id ? `u${user.id}` : tok;
  // قبل حسم الشهر الافتراضي (طلب الأشهر): آخر شهر شاهده المستخدم
  const lastMonthKey = `${LS_PREFIX}month|${uid}`;
  const showMonth = !ready && monthKey === 'all' ? (() => { try { return localStorage.getItem(lastMonthKey) || monthKey; } catch { return monthKey; } })() : monthKey;
  useEffect(() => {
    if (!ready || !fileKey || monthKey === 'custom') return;
    try { localStorage.setItem(lastMonthKey, monthKey.split('@')[0]); } catch { /* ignore */ }
  }, [ready, fileKey, monthKey, lastMonthKey]);
  // الطلبات الجارية لكل جزء — ولو فوق بيانات معروضة: شريط التحميل يتبعها (طلب 2026-12-27)
  type Part = 'sales' | 'reps' | 'teams' | 'repSales';
  const [busy, setBusy] = useState<Record<Part, number>>({ sales: 0, reps: 0, teams: 0, repSales: 0 });
  const pendRef = useRef(0);
  const track = async (part: Part, fn: () => Promise<unknown>) => {
    const add = (d: number) => { pendRef.current += d; setBusy(b => ({ ...b, [part]: b[part] + d })); };
    add(1); try { await fn(); } finally { add(-1); }
  };
  const pend = busy.sales + busy.reps + busy.teams + busy.repSales;
  // السيرفر بمعالج واحد: التحميل المسبق لا يبدأ قبل أن تكتمل الصفحة المفتوحة نفسها
  const idle = async (ms: number, dead: () => boolean) => {
    await new Promise(r => setTimeout(r, ms));
    while (!dead() && (pendRef.current > 0 || document.hidden)) await new Promise(r => setTimeout(r, 1000));
  };
  // ما المعروض الآن (عرض|شهر) لكل جزء: عند الانتقال لغيره بلا نسخة محفوظة يُفرَّغ بدل بقاء أرقام شهر آخر
  const shown = useRef<Record<string, string>>({});
  const [loadingSales, setLoadingSales] = useState(false);
  const [loadingReps, setLoadingReps] = useState(false);
  const loading = loadingSales || loadingReps;

  const paramsFor = (mk: string) => {
    const p = new URLSearchParams();
    if (mk === 'custom') {
      if (latest.current.fromDate) p.set('startDate', latest.current.fromDate);
      if (latest.current.toDate) p.set('endDate', latest.current.toDate);
    } else if (mk && mk !== 'all') p.set('month', mk);
    if (fileIds.length > 0) p.set('fileIds', fileKey);
    if (ownTeamId) p.set('teamManagerId', String(ownTeamId));
    return p;
  };
  // «المبيع لغاية»: أول وآخر يوم من نفس صفوف الجدول (province-map: مبيع المندوبين/المسوقين
  // المحسوب في كل محافظة، بلا بغداد) — لا من كل الملفات (لكوديشن بغداد كان يقدّم التاريخ).
  const dateRange = useMemo(() => {
    let first = '', last = '';
    const per: string[] = [];
    for (const p of repData) {
      if (!p.lastDate || (scopedSet && !scopedSet.has(norm(p.provinceName)))) continue;
      if (!first || (p.firstDate && p.firstDate < first)) first = p.firstDate || first;
      if (!last || p.lastDate > last) last = p.lastDate;
      per.push(`${p.provinceName}: ${p.lastDate}`);
    }
    return last ? { first: first || last, last, tip: per.sort().join('\n') } : null;
  }, [repData, scopedSet]);
  const dm = (d: string) => { const [, m, dd] = d.split('-'); return `${+dd}-${+m}`; };
  const rangeTxt = dateRange ? (dateRange.first === dateRange.last ? dm(dateRange.last) : `${dm(dateRange.first)} ← ${dm(dateRange.last)}`) : '';
  const rangeTip = dateRange ? `آخر يوم مبيع لكل محافظة:\n${dateRange.tip}` : '';
  const prefetchMonths = () => [...monthsRef.current].filter(m => /^\d{4}-\d{2}$/.test(m) && m !== monthKey).sort().reverse().slice(0, 3);

  // ── مبيع المحافظات (لا ينتظر قائمة المندوبين) ──────────────────────────────
  useEffect(() => {
    // المسوقون أيضاً (طلب 2026-12-14): مبيع المحافظة = مبيع المكتب الكلي لها، كعرض العلميين.
    let dead = false;
    const ac = new AbortController();
    const cacheable = monthKey !== 'custom';
    // s2: مبيع المكتب وحده (officeOnly) — مخبأ s القديم كان يشمل ميركاتو واللكوديشن
    // m = المسوقون: ايتمات مدير مسوقي المحافظات كلها (marketersItems)، لا ايتمات مدراء الشركات وحدها
    const keyOf = (mk: string) => `s2|${marketerItems ? 'm' : ''}|${uid}|${ownTeamId ?? ''}|${mk}`;
    const sig = fileKey;
    const hit = cacheable ? cacheGet(keyOf(showMonth)) : undefined;
    if (hit) { setSalesRows(unpackSales(hit.v)); setLoadingSales(false); }
    else if (shown.current.sales !== `${marketerItems}|${showMonth}`) setSalesRows(EMPTY_SALES); // لا يبقى رقم عرض أو شهر آخر
    shown.current.sales = `${marketerItems}|${showMonth}`;
    // قبل حسم الشهر الافتراضي لا نجلب شيئاً — كان طلب «الكل» يُطلق ثم يُلغى ويهدر وقت السيرفر.
    if (!ready || !fileIds.length) {
      if (ready && !fileIds.length) setSalesRows(EMPTY_SALES);
      return () => { dead = true; };
    }

    const H = { Authorization: `Bearer ${token}` };
    // stale = رد السيرفر المحفوظ من قبل آخر تغيّر (heavyGetCache) — يُعرض ثم يُطلب الجديد.
    let info = { stale: false, at: 0 }, salesBad = false;
    const fetchSales = async (p: URLSearchParams, fresh = false, prefetch = false): Promise<SalesRows> => {
      // مبيع المحافظة = ملفات المكتب فقط، كرقم المندوب نفسه (لا ميركاتو ولا ملف اللكوديشن)
      p.set('officeOnly', '1');
      if (marketerItems) { p.set('marketersItems', '1'); p.delete('teamManagerId'); }
      const h = { ...heavyH(H, fresh), ...(prefetch ? { 'X-Heavy-Prefetch': '1' } : {}) };
      const [saleRes, retRes] = await Promise.all([
        fetchRetry(`/api/reports/overall?${p}&recordType=sale`, { headers: h, signal: ac.signal }),
        fetchRetry(`/api/reports/overall?${p}&recordType=return`, { headers: h, signal: ac.signal }),
      ]);
      info = heavyInfo(saleRes, retRes);
      salesBad = !saleRes.ok || !retRes.ok;
      const prov = new Map<string, { name: string; value: number }>();
      const pcMap = new Map<string, { p: string; c: string; v: number }>();
      const bgaMap = new Map<string, { a: string; s: string | null; v: number }>();
      const add = async (r: Response, sign: number) => {
        if (!r.ok) return;
        const j = await r.json(); const d = j.data ?? j;
        for (const row of d.byProvince ?? []) {
          const name = row.provinceName ?? row.name; if (!name) continue;
          const cur = prov.get(norm(name)) ?? { name, value: 0 };
          cur.value += sign * (row.totalValue ?? 0); prov.set(norm(name), cur);
        }
        for (const row of d.byProvinceCompany ?? []) {
          if (!row.provinceName || !row.companyName) continue;
          const k = `${norm(row.provinceName)}::${norm(row.companyName)}`;
          const cur = pcMap.get(k) ?? { p: row.provinceName, c: row.companyName, v: 0 };
          cur.v += sign * (row.totalValue ?? 0); pcMap.set(k, cur);
        }
        for (const row of d.byBaghdadArea ?? []) {
          if (!row.areaName) continue;
          const cur = bgaMap.get(row.areaName) ?? { a: row.areaName, s: row.subProvince ?? null, v: 0 };
          cur.v += sign * (row.totalValue ?? 0); bgaMap.set(row.areaName, cur);
        }
      };
      await Promise.all([add(saleRes, 1), add(retRes, -1)]);
      return { prov, pc: [...pcMap.values()], bga: [...bgaMap.values()] };
    };

    (async () => {
      if (!isFresh(hit, sig)) await track('sales', async () => {
        if (!hit) setLoadingSales(true);
        setErr('');
        try {
          let r = await fetchSales(paramsFor(monthKey));
          if (dead) return;
          if (salesBad) { if (!hit) setSalesRows(r); else setErr('تعذّر تحديث المبيع'); return; }
          if (!info.stale || newerThan(hit, sig, info.at)) setSalesRows(r);
          if (info.stale) {
            if (cacheable && newerThan(hit, sig, info.at)) cacheSet(keyOf(monthKey), packSales(r), sig, info.at, true);
            setLoadingSales(false);
            r = await fetchSales(paramsFor(monthKey), true);
            if (dead || salesBad) return;
            setSalesRows(r);
          }
          if (cacheable) cacheSet(keyOf(monthKey), packSales(r), sig, info.at);
        } catch (e: any) { if (!dead && e?.name !== 'AbortError') setErr(e.message || 'تعذّر تحميل الخريطة'); }
        finally { if (!dead) setLoadingSales(false); }
      });
      // تحميل مسبق هادئ لأحدث الأشهر الأخرى كي يكون التبديل بينها فورياً.
      if (dead || !cacheable) return;
      for (const ym of prefetchMonths()) {
        const c = cacheGet(keyOf(ym));
        if (prefetched(c, sig)) continue;
        await idle(3000, () => dead);
        if (dead) return;
        try { const r = await fetchSales(paramsFor(ym), false, true); if (dead) return; if (!salesBad && (!info.stale || newerThan(c, sig, info.at))) cacheSet(keyOf(ym), packSales(r), sig, info.at, info.stale); } catch { return; }
      }
    })();
    return () => { dead = true; ac.abort(); };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fileKey, monthKey, showMonth, tok, uid, ready, ownTeamId, marketerItems]);

  // ── المندوبون العلميون بكل محافظة (بالتوازي مع المبيع) ─────────────────────
  useEffect(() => {
    let dead = false;
    const ac = new AbortController();
    const cacheable = monthKey !== 'custom';
    // conditionRev: رفع ملف المسوقين/اللكوديشن يغيّر مبيع المسوق فوراً بدل انتظار انتهاء المخبأ.
    const keyOf = (mk: string) => `r|${liqMode ? 'l' : marketers ? 'm' : ''}|${uid}|${mk}`;
    const sig = `${repIdsKey}|${fileKey}|c${conditionRev}|n${linkRev}`;
    const hit = cacheable ? cacheGet(keyOf(showMonth)) : undefined;
    const nowShown = `${liqMode}|${marketers}|${showMonth}`;
    if (hit) { setRepData(hit.v); setLoadingReps(false); }
    else if (shown.current.reps !== nowShown) setRepData([]);
    shown.current.reps = nowShown;
    if (!ready || !repIdsKey) {
      if (!repIdsKey && ready && repsLoaded) setRepData([]);
      return () => { dead = true; };
    }

    const H = { Authorization: `Bearer ${token}` };
    // stale = رد السيرفر المحفوظ من قبل آخر تغيّر بالبيانات (heavyGetCache) — يُعرض فوراً
    // ثم يُعاد الطلب بـ X-Heavy-Fresh فينتظر الحساب الجديد الجاري ويستبدل الأرقام.
    let info = { stale: false, at: 0 }, repsBad = false;
    const fetchReps = async (p: URLSearchParams, fresh = false, prefetch = false): Promise<RepProvinceRow[]> => {
      p.set('repIds', repIdsKey);
      if (liqMode) { p.set('liquidation', '1'); }
      const r = await fetchRetry(`/api/scientific-reps/province-map?${p}`, { headers: { ...heavyH(H, fresh), ...(prefetch ? { 'X-Heavy-Prefetch': '1' } : {}) }, signal: ac.signal });
      info = heavyInfo(r);
      repsBad = !r.ok;
      if (!r.ok) return [];
      const j = await r.json();
      return j.data ?? [];
    };

    (async () => {
      if (!isFresh(hit, sig)) await track('reps', async () => {
        if (!hit) setLoadingReps(true);
        try {
          let r = await fetchReps(paramsFor(monthKey));
          if (dead) return;
          if (repsBad) { if (!hit) setRepData(r); else setErr('تعذّر تحديث المندوبين'); return; }
          if (!info.stale || newerThan(hit, sig, info.at)) setRepData(r);
          if (info.stale) {
            if (cacheable && newerThan(hit, sig, info.at)) cacheSet(keyOf(monthKey), r, sig, info.at, true);
            setLoadingReps(false);
            r = await fetchReps(paramsFor(monthKey), true);
            if (dead || repsBad) return;
            setRepData(r);
          }
          if (cacheable) cacheSet(keyOf(monthKey), r, sig, info.at);
        } catch (e: any) { if (!dead && e?.name !== 'AbortError') setErr(e.message || 'تعذّر تحميل المندوبين'); }
        finally { if (!dead) setLoadingReps(false); }
      });
      if (dead || !cacheable) return;
      // تقرير لكل مندوب (~95) يأخذ عشرات الثواني على معالج السيرفر الوحيد: شهر سابق واحد
      // فقط، وبعد مهلة أطول كي لا يزاحم ما يفتحه المستخدم الآن.
      for (const ym of prefetchMonths().slice(0, 1)) {
        const c = cacheGet(keyOf(ym));
        if (prefetched(c, sig)) continue;
        await idle(8000, () => dead);
        if (dead) return;
        try { const r = await fetchReps(paramsFor(ym), false, true); if (dead) return; if (!repsBad && (!info.stale || newerThan(c, sig, info.at))) cacheSet(keyOf(ym), r, sig, info.at, info.stale); } catch { return; }
      }
    })();
    return () => { dead = true; ac.abort(); };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [repIdsKey, !repIdsKey && repsLoaded, fileKey, monthKey, showMonth, tok, uid, ready, liqMode, marketers, conditionRev, linkRev]);

  // ── الكوديشن: ملفاته المرئية (مملوكة أو مُشارَكة، مفعّلة أم لا) ثم مبيعها بالمحافظة ──
  const [condFiles, setCondFiles] = useState<number[] | null>(null);
  const [cond, setCond] = useState<CondRows>(EMPTY_COND);
  const [loadingCond, setLoadingCond] = useState(false);
  useEffect(() => {
    if (marketersOnly || liqMode) return; // condFiles تبقى كما هي فلا تُجلب المقارنة
    let dead = false;
    const cf = cacheGet(`cf|${uid}`);
    if (cf) setCondFiles(prev => prev ?? cf.v);
    fetch('/api/files', { headers: { Authorization: `Bearer ${token}` } })
      .then(r => { if (!r.ok) throw new Error(String(r.status)); return r.json(); })
      .then(j => {
        if (dead) return;
        const ids = (Array.isArray(j?.data) ? j.data : [])
          .filter((f: any) => String(f.mergeGroup ?? '').endsWith('|condition'))
          .map((f: any) => Number(f.id)).sort((a: number, b: number) => a - b);
        cacheSet(`cf|${uid}`, ids);
        setCondFiles(prev => (prev?.join(',') === ids.join(',') ? prev : ids));
      })
      .catch(() => { if (!dead) setCondFiles(prev => prev ?? []); });
    return () => { dead = true; };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tok, uid, conditionRev, liqMode]);

  const condKey = (condFiles ?? []).join(',');
  const condRevSeen = useRef(conditionRev);
  useEffect(() => {
    // عرض المسوقين: ملف اللكوديشن هو ملف العلميين (ميركاتو/فواتير/بوت) — جمعه بالمحافظة كان
    // يُظهر لكوديشن العلميين رقماً للمسوقين بلا أي ملف مسوقين (12-03، وليد). لكوديشن المحافظة
    // عندهم = صفوف مسوقيها بأسمائهم (netCond) + مبيعاتهم داخل التطبيق فقط — انظر cells.
    if (liqMode || marketers || marketersOnly) { setCond(EMPTY_COND); return; }
    if (!ready || condFiles === null) return;
    if (!condKey) { setCond(EMPTY_COND); return; }
    let dead = false;
    const ac = new AbortController();
    // كوديشن حُفظ للتو: تجاوز المخبأ مرة واحدة
    const force = condRevSeen.current !== conditionRev;
    condRevSeen.current = conditionRev;
    const cacheable = monthKey !== 'custom';
    const key = `c|${tok}|${ownTeamId ?? ''}|${condKey}|${monthKey}`;
    const hit = cacheable && !force ? cacheGet(key) : undefined;
    if (hit) { setCond(unpackCond(hit.v)); setLoadingCond(false); }
    if (hit && Date.now() - hit.t < FRESH_MS) return () => { dead = true; };

    const load = async (fresh: boolean) => {
      if (!hit && !fresh) setLoadingCond(true);
      let stale = false;
      try {
        const p = paramsFor(monthKey);
        p.set('fileIds', condKey);
        const H: Record<string, string> = { Authorization: `Bearer ${token}` };
        if (fresh) H['X-Heavy-Fresh'] = '1';
        const [saleRes, retRes] = await Promise.all([
          fetchRetry(`/api/reports/overall?${p}&recordType=sale`, { headers: H, signal: ac.signal }),
          fetchRetry(`/api/reports/overall?${p}&recordType=return`, { headers: H, signal: ac.signal }),
        ]);
        // رد قديم (heavyGetCache): يُعرض الآن، ثم طلب fresh ينتظر الحساب الجديد ويستبدله.
        stale = saleRes.headers.get('X-Heavy-Cache') === 'stale' || retRes.headers.get('X-Heavy-Cache') === 'stale';
        const prov = new Map<string, { name: string; value: number }>();
        const pcMap = new Map<string, { p: string; c: string; v: number }>();
        let all = 0;
        const add = async (r: Response, sign: number) => {
          if (!r.ok) return;
          const j = await r.json(); const d = j.data ?? j;
          all += sign * (d.totalValue ?? 0);
          for (const row of d.byProvince ?? []) {
            const name = row.provinceName ?? row.name; if (!name) continue;
            const cur = prov.get(norm(name)) ?? { name, value: 0 };
            cur.value += sign * (row.totalValue ?? 0); prov.set(norm(name), cur);
          }
          for (const row of d.byProvinceCompany ?? []) {
            if (!row.provinceName || !row.companyName) continue;
            const k = `${norm(row.provinceName)}::${norm(row.companyName)}`;
            const cur = pcMap.get(k) ?? { p: row.provinceName, c: row.companyName, v: 0 };
            cur.v += sign * (row.totalValue ?? 0); pcMap.set(k, cur);
          }
        };
        await Promise.all([add(saleRes, 1), add(retRes, -1)]);
        if (dead) return;
        const r = { prov, pc: [...pcMap.values()], all };
        if (cacheable) cacheSet(key, packCond(r));
        setCond(r);
      } catch (e: any) { if (!dead && e?.name !== 'AbortError') setErr(e.message || 'تعذّر تحميل اللكوديشن'); }
      finally { if (!dead) setLoadingCond(false); }
      if (stale && !fresh && !dead) await load(true);
    };
    load(false);
    return () => { dead = true; ac.abort(); };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [condKey, condFiles === null, monthKey, tok, ready, ownTeamId, conditionRev, liqMode, marketers, marketersOnly]);

  // ── مبيع العلميين: ميركاتو وملف اللكوديشن بلا تكرار ──
  // الصفحة تبقى محمَّلة مخفية عند التنقل، فيُعاد الجلب حين تظهر: ما رُفع للتو يظهر بلا تحديث.
  const [repSales, setRepSales] = useState<RepSaleRow[]>([]);
  const [repSalesTick, setRepSalesTick] = useState(0);
  const repSalesAt = useRef(0);
  const [loadingRepSales, setLoadingRepSales] = useState(false);
  useEffect(() => {
    const el = wrapRef.current; if (!el) return;
    const io = new IntersectionObserver(([en]) => {
      if (en.isIntersecting && Date.now() - repSalesAt.current > 20000) setRepSalesTick(t => t + 1);
    });
    io.observe(el);
    return () => io.disconnect();
  }, []);
  useEffect(() => {
    if (!liqMode) { setRepSales([]); shown.current.rs = ''; setLoadingRepSales(false); return; }
    const key = `rs|${uid}|${showMonth}`;
    const cacheable = monthKey !== 'custom';
    const hit = cacheable ? cacheGet(key) : undefined;
    if (hit) setRepSales(hit.v);
    else if (shown.current.rs !== showMonth) setRepSales([]);
    shown.current.rs = showMonth;
    if (!ready) return;
    repSalesAt.current = Date.now();
    const ac = new AbortController();
    let dead = false;
    setLoadingRepSales(!hit);
    const p = paramsFor(monthKey);
    p.delete('teamManagerId');
    const load = async (fresh: boolean): Promise<void> => {
      const r = await fetchRetry(`/api/rep-sales/province-summary?${p}`, { headers: heavyH({ Authorization: `Bearer ${token}` }, fresh), signal: ac.signal });
      if (!r.ok) return;
      const { stale, at } = heavyInfo(r);
      const rows: RepSaleRow[] = (await r.json()).rows ?? [];
      if (dead) return;
      if (!stale || newerThan(hit, fileKey, at)) {
        if (cacheable) cacheSet(key, rows, fileKey, at, stale);
        setRepSales(rows);
      }
      if (stale && !fresh) { setLoadingRepSales(false); await load(true); }
    };
    track('repSales', () => load(false)
      .catch(() => { /* يبقى آخر رقم معروض */ })
      .finally(() => { if (!dead) setLoadingRepSales(false); }));
    return () => { dead = true; ac.abort(); };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [monthKey, showMonth, tok, uid, ready, repSalesTick, liqMode, fileKey]);
  const hasCond = liqMode || (condFiles?.length ?? 0) > 0;

  // ── فرق المحافظات لعرض الأسماء — تحسب التغطية فلا تُجلب إلا حين يظهر الجدول ──
  // تُعاد مع repSalesTick (عودة الصفحة للظهور) كمجموع المحافظة: طلبية حُفظت في اللكوديشن ثم
  // عاد المستخدم كانت تظهر في رقم المحافظة وتبقى «–» أمام المندوب (2026-11-17، امير مضر).
  const dirKey = `t8|${tok}|${ownTeamId ?? ''}|${fileKey}|${monthKey}`; // نافذة الفرق: مطابقة تامة للملفات والشهر
  const teamsTickSeen = useRef(repSalesTick);
  useEffect(() => {
    if (view !== 'names' || marketersOnly) return;
    let dead = false;
    const ac = new AbortController();
    const cacheable = monthKey !== 'custom';
    const key = `t8|${uid}|${ownTeamId ?? ''}|${showMonth}`;
    const hit = cacheable ? cacheGet(key) : undefined;
    if (hit) { setTeams(hit.v); setLoadingTeams(false); }
    else if (shown.current.teams !== showMonth) setTeams([]);
    shown.current.teams = showMonth;
    if (!ready) return () => { dead = true; };
    const ticked = teamsTickSeen.current !== repSalesTick;
    teamsTickSeen.current = repSalesTick;
    if (!ticked && isFresh(hit, fileKey)) return () => { dead = true; };
    const load = async (fresh: boolean) => {
      if (!hit && !fresh) setLoadingTeams(true);
      let stale = false;
      try {
        const p = new URLSearchParams();
        latest.current.applyMonth(p);
        if (fileIds.length) p.set('fileIds', fileKey);
        const H = heavyH({ Authorization: `Bearer ${token}` }, fresh);
        const r = await fetchRetry(`/api/province-teams/directory?${p}`, { headers: H, signal: ac.signal });
        // رد قديم (heavyGetCache): يُعرض الآن، ثم طلب fresh ينتظر الحساب الجديد ويستبدله.
        const info = heavyInfo(r);
        stale = info.stale;
        // دور بلا فرق محافظات: الجدول يكتفي بأسماء province-map
        const j = r.ok ? await r.json() : { teams: [] };
        if (dead || (!r.ok && hit)) return;
        const rows: TeamLite[] = (j.teams ?? []).map((t: any) => ({
          p: t.provinceName, leader: t.leaderName ?? null, lr: t.leaderRepId ?? null,
          reps: (t.reps ?? []).map((x: any) => ({ u: x.repUserId, id: x.repId ?? null, name: x.repName, active: x.repActive !== false, kind: x.repKind ?? 'scientific', co: x.teamCompany ?? '', all: x.net ?? 0, liq: x.personalNet ?? 0, ml: x.underLeader === true,
            tq: x.targetQty ?? 0, aq: (x.items ?? []).reduce((a: number, i: any) => a + (i.targetQty > 0 ? i.personalQty ?? 0 : 0), 0) })),
        }));
        // نسخة سيرفر أقدم من المعروض: تُتجاهل، والجديد يأتي من load(true) أدناه
        if (!stale || newerThan(hit, fileKey, info.at)) {
          if (cacheable && r.ok) cacheSet(key, rows, fileKey, info.at, stale);
          FULL_DIR.set(dirKey, { teams: j.teams ?? [], t: Date.now() });
          if (FULL_DIR.size > 6) FULL_DIR.delete(FULL_DIR.keys().next().value!);
          setTeams(rows);
        }
      } catch (e: any) { if (!dead && e?.name !== 'AbortError' && !hit) setTeams([]); }
      finally { if (!dead) setLoadingTeams(false); }
      if (stale && !fresh && !dead) await load(true);
    };
    track('teams', () => load(false));
    return () => { dead = true; ac.abort(); };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [view, fileKey, monthKey, showMonth, tok, uid, ready, ownTeamId, repSalesTick]);

  useEffect(() => {
    if (view !== 'names' || !token) return;
    let dead = false;
    fetch('/api/province-teams/rep-notes', { headers: { Authorization: `Bearer ${token}` } })
      .then(r => (r.ok ? r.json() : null))
      .then(j => { if (!dead && j) setRepNotes(j.notes ?? {}); })
      .catch(() => { /* الملاحظات تكميلية */ });
    return () => { dead = true; };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [view, tok]);

  // للعرض فقط — تُكتب من صفحة المستخدمين في السوبر أدمن
  const noteCell = (key: string) => {
    const note = repNotes[key];
    return note ? <span style={{ fontSize: 11.5, color: '#64748b' }}>{note}</span> : null;
  };

  // ── تغطية أسماء ملف المسوقين (طلب 2026-12-14): أسماء الملف بلا مسوّق + من لم يُربط باسم ──
  const [coverage, setCoverage] = useState<{ unmatched: { name: string; key: string; rows: number; value: number; province: string | null }[]; linked: Set<number>; dofied: Record<number, DofiedRef> } | null>(null);
  useEffect(() => {
    if (!marketers || view !== 'names') { setCoverage(null); return; }
    const key = `cov|${uid}|${showMonth}`;
    const hit = monthKey !== 'custom' ? cacheGet(key) : undefined;
    setCoverage(hit ? { unmatched: hit.v.unmatched, linked: new Set<number>(hit.v.linked), dofied: hit.v.dofied ?? {} } : null);
    if (!ready || !fileIds.length) return;
    let dead = false;
    const ac = new AbortController();
    fetchRetry(`/api/scientific-reps/marketer-file-coverage?${paramsFor(monthKey)}`, { headers: { Authorization: `Bearer ${token}` }, signal: ac.signal })
      .then(r => (r.ok ? r.json() : null))
      .then(j => {
        if (dead || !j?.data) return;
        const v = { unmatched: j.data.unmatched ?? [], linked: j.data.linkedRepIds ?? [], dofied: j.data.dofied ?? {} };
        if (monthKey !== 'custom') cacheSet(key, v, fileKey);
        setCoverage({ unmatched: v.unmatched, linked: new Set<number>(v.linked), dofied: v.dofied });
      })
      .catch(() => { /* تكميلي */ });
    return () => { dead = true; ac.abort(); };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [marketers, ready, fileKey, monthKey, showMonth, tok, uid, conditionRev, linkRev, view]);
  const unmatchedByProv = useMemo(() => {
    const m = new Map<string, { name: string; key: string; rows: number; value: number; province: string | null }[]>();
    for (const u of coverage?.unmatched ?? []) {
      const k = u.province ? norm(u.province) : '';
      if (!m.has(k)) m.set(k, []);
      m.get(k)!.push(u);
    }
    return m;
  }, [coverage]);

  // ── دمج: محافظة ← شركات (مبيع + مندوبون) ─────────────────────────────────
  const cells = useMemo(() => {
    const out = new Map<string, ProvinceCell>();
    const cell = (name: string) => {
      const k = norm(name);
      if (!out.has(k)) out.set(k, { name, total: 0, cond: 0, companies: [], marketers: [] });
      return out.get(k)!;
    };
    const company = (pc: ProvinceCell, name: string) => {
      let c = pc.companies.find(x => norm(x.name) === norm(name));
      if (!c) { c = { name, value: 0, cond: 0, reps: [] }; pc.companies.push(c); }
      return c;
    };
    const isProv = (name: string) => { const k = norm(name); return k !== BAGHDAD && OFFICIAL_PROVINCES.has(k); };
    // كل محافظة مسنَدة تظهر صفاً حتى بلا مسوقين أو مبيع
    for (const name of scopedProvinces ?? []) { if (isProv(name)) cell(name); }
    // المسوقون: مبيع المكتب المباشر للمحافظة ليس لهم — المحافظة = مجموع province-map (أدناه).
    for (const v of salesRows.prov.values()) { if (isProv(v.name) && (!scopedSet || scopedSet.has(norm(v.name)))) cell(v.name).total = v.value; }
    for (const r of marketers ? [] : salesRows.pc) {
      if (!isProv(r.p) || norm(r.c) === UNASSIGNED) continue;
      company(cell(r.p), r.c).value += r.v;
    }
    for (const v of cond.prov.values()) { if (isProv(v.name)) cell(v.name).cond += v.value; }
    for (const r of cond.pc) {
      if (!isProv(r.p) || norm(r.c) === UNASSIGNED) continue;
      company(cell(r.p), r.c).cond += r.v;
    }
    for (const r of repSales) {
      if (!isProv(r.province) || (scopedSet && !scopedSet.has(norm(r.province)))) continue;
      const v = r.usd ?? 0;
      const pc = cell(r.province);
      pc.cond += v;
      if (r.company) company(pc, r.company).cond += v;
    }
    for (const pr of repData) {
      if (norm(pr.provinceName) === BAGHDAD) continue;
      // صفوف قديمة من المخبأ قبل أن يردّ السيرفر بالنطاق
      if (scopedSet && !scopedSet.has(norm(pr.provinceName))) continue;
      const pc = cell(pr.provinceName);
      // المسوق متعدد الشركات بلا شركة رئيسية — قائمة واحدة للمحافظة لا تحت شركة
      if (marketers && pr.unownedTransit) pc.unowned = pr.unownedTransit;
      for (const rep of pr.reps) {
        // صفوف ملف اللكوديشن التي تطابق اسم المسوق وحدها — لا ملف العلميين كله بالمحافظة
        if (marketers) { pc.marketers.push(rep); pc.cond += rep.netCond ?? 0; }
        else company(pc, companyOf.get(rep.id) || NO_COMPANY).reps.push(rep);
      }
      // عرض العلميين: totalValue هنا لكوديشن لا مبيع — المبيع يبقى فارغاً حتى يُرفع ملف مبيع المحافظات
      if (!liqMode && !marketers && !salesRows.prov.has(norm(pr.provinceName))) pc.total = pr.totalValue;
    }
    for (const pc of out.values()) pc.companies.sort((a, b) => b.value - a.value);
    return out;
  }, [salesRows, repData, companyOf, cond, marketers, scopedSet, repSales, liqMode]); // eslint-disable-line react-hooks/exhaustive-deps

  const list = useMemo(() => [...cells.values()].sort((a, b) => b.total - a.total), [cells]);
  const maxVal = Math.max(1, ...list.map(c => c.total));
  const fillOf = (c?: ProvinceCell) => {
    if (!c || c.total <= 0) return '#edf1f7';
    const t = Math.sqrt(c.total / maxVal);
    return RAMP[Math.min(RAMP.length - 1, Math.floor(t * RAMP.length))];
  };

  // اختيار افتراضي: أعلى محافظة مبيعاً — كي لا تبدو اللوحة فارغة عند الدخول
  useEffect(() => {
    if (sel && cells.has(norm(sel))) return;
    setSel(list[0]?.name ?? null);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [list]);

  const active = hover ?? sel;
  const activeCell = active ? cells.get(norm(active)) : undefined;

  // ── أسماء كل محافظة: مندوبو province-map + مندوبو فريقها، بلا تكرار، والقائد منفصل ──
  const nameRows = useMemo(() => {
    const out = new Map<string, NameRow>();
    const rowOf = (k: string) => { if (!out.has(k)) out.set(k, { leader: null, reps: [] }); return out.get(k)!; };
    for (const c of cells.values()) {
      const row = rowOf(norm(c.name));
      for (const r of marketers ? c.marketers : c.companies.flatMap(x => x.reps)) {
        const co = companyOf.get(r.id);
        // netValue في عرض العلميين هو اللكوديشن نفسه، وعند المسوقين هو مبيعه
        row.reps.push({ key: `r${r.id}`, id: r.id, name: r.name, company: co && co !== NO_COMPANY ? co : '', sales: marketers ? r.netValue : null, cond: marketers ? (r.netCond ?? null) : r.netValue, active: true });
      }
    }
    // قائد فريق المحافظة (ProvinceTeam) للعلميين؛ للمسوقين قائدهم من province-map
    if (marketers) for (const pr of repData) if (pr.leader) rowOf(norm(pr.provinceName)).leader = pr.leader;
    for (const t of teams) {
      const k = norm(t.p);
      if (k === BAGHDAD) continue;
      const row = rowOf(k);
      if (!marketers && t.leader && !row.leader) row.leader = { id: t.lr, name: t.leader };
      for (const r of t.reps) {
        if (repKind && (r.kind === 'pharmacy') !== marketers) continue;
        const cur = row.reps.find(x => (r.id != null && x.id === r.id) || norm(x.name) === norm(r.name));
        // العلمي يظهر تحت قائد المحافظة فقط إن كان القائد مُعيَّناً مديراً له — لكن إن ظهر سطره
        // أصلاً (من مبيع المحافظة) فيُربط بحسابه كي يفتح جدول ايتماته كبقية المندوبين (توحيد 12-11).
        if (!marketers && r.kind !== 'pharmacy' && !r.ml) { if (cur && cur.u == null) cur.u = r.u; continue; }
        // المسوقون: رقماه من province-map (ملف المسوقين + اللكوديشن + ترانزيته) — أرقام الفرق محسوبة
        // بايتمات المكتب فكانت تكتب فوقهما صفراً (12-03: اللكوديشن فارغ رغم الربط).
        if (cur) {
          if (!marketers) { cur.sales = r.all; cur.cond = r.liq; cur.tq = r.tq; cur.aq = r.aq; }
          cur.id = cur.id ?? r.id; cur.u = r.u; cur.active = r.active; cur.company = r.co || cur.company;
        }
        else row.reps.push({ key: `u${r.u}`, id: r.id, u: r.u, name: r.name, company: r.co, sales: marketers ? null : r.all, cond: marketers ? null : r.liq, active: r.active, ...(marketers ? {} : { tq: r.tq, aq: r.aq }) });
      }
    }
    // المندوب المشترك «deva + osel» كما في فريقه — حتى لو ظهر في محافظة أخرى خارج فريقه
    // (سطره عندها من قائمة المندوبين بشركة واحدة).
    const sharedCo = new Map<string, string>();
    // من قائمة المندوبين (sharedCompanies) — تشمل المندوب الذي فريقه غير ظاهر لمدير الشركة
    for (const r of reps) if (r.sharedCompanies) sharedCo.set(`i${r.id}`, r.sharedCompanies);
    for (const t of teams) for (const r of t.reps) {
      if (!r.co || !r.co.includes(' + ')) continue;
      if (r.id != null) sharedCo.set(`i${r.id}`, r.co);
      sharedCo.set(`n${norm(r.name)}`, r.co);
    }
    for (const row of out.values()) {
      for (const x of row.reps) {
        const co = (x.id != null ? sharedCo.get(`i${x.id}`) : undefined) ?? sharedCo.get(`n${norm(x.name)}`);
        if (co) x.company = co;
      }
      const l = row.leader;
      if (l) row.reps = row.reps.filter(x => !((l.id != null && x.id === l.id) || norm(x.name) === norm(l.name)));
      row.reps.sort((a, b) => (b.sales ?? 0) - (a.sales ?? 0) || (b.cond ?? 0) - (a.cond ?? 0));
    }
    return out;
  }, [cells, teams, repKind, marketers, repData, companyOf, reps]);

  // صفوف الجدول: محافظة فيها مبيع/لكوديشن/أسماء — ومحافظة لها فريق بلا مبيع تأتي آخراً
  // ربط كل مندوب: ميركاتو للنقطة الحمراء (صفحة المبيعات = ميركاتو، الكولات = دوفايد)، ودوفايد لزرَّي D و R
  const extLinks = useExternalRepLinks('repIds', useMemo(() => [...nameRows.values()].flatMap(n => n.reps.map(r => r.id ?? 0)), [nameRows]), view === 'names');
  const nameList = useMemo(() => {
    const rows = [...list];
    for (const t of teams) {
      const k = norm(t.p);
      if (k !== BAGHDAD && !cells.has(k) && !rows.some(c => norm(c.name) === k)) {
        rows.push({ name: t.p, total: 0, cond: 0, companies: [], marketers: [] });
      }
    }
    return rows.filter(c => {
      const n = nameRows.get(norm(c.name));
      return marketersOnly || c.total !== 0 || c.cond !== 0 || !!n?.leader || (n?.reps.length ?? 0) > 0;
    });
  }, [list, teams, cells, nameRows, marketersOnly]);

  // تحقيق التارگت لمجموعة مندوبين (صف واحد، فريق محافظة، أو الكل)؛ null = لا تارگت محدد في الفترة
  const achOf = (rs: NameRep[]) => {
    const tq = rs.reduce((a, r) => a + (r.tq ?? 0), 0);
    return tq > 0 ? { tq, aq: rs.reduce((a, r) => a + (r.tq ? r.aq ?? 0 : 0), 0) } : null;
  };
  const allShownReps = () => nameList.flatMap(c => nameRows.get(norm(c.name))?.reps ?? []);

  // عدد المندوبين في البطاقة: بعد جلب الفرق يطابق الأسماء الظاهرة في الجدول
  const namesRepCount = useMemo(() => {
    const seen = new Set<string>();
    for (const n of nameRows.values()) for (const r of n.reps) seen.add(r.id != null ? `i${r.id}` : `n${norm(r.name)}`);
    return seen.size;
  }, [nameRows]);

  const totals = useMemo(() => {
    const rp = new Set<number>(); let v = 0, cd = 0;
    for (const c of list) {
      v += c.total; cd += c.cond;
      c.companies.forEach(x => x.reps.forEach(r => rp.add(r.id)));
      c.marketers.forEach(r => rp.add(r.id));
    }
    return { value: v, cond: cd, reps: rp.size };
  }, [list]);
  // مناطق بلا محافظة معروفة: خارج صفوف المحافظات ومجموعها، وتظهر في تنبيه كي لا تضيع قيمتها
  const unplaced = useMemo(() => {
    const out = new Map<string, { name: string; total: number; cond: number }>();
    const rowOf = (k: string, name: string) => { if (!out.has(k)) out.set(k, { name, total: 0, cond: 0 }); return out.get(k)!; };
    for (const [k, v] of salesRows.prov) if (!OFFICIAL_PROVINCES.has(k)) rowOf(k, v.name).total += v.value;
    for (const [k, v] of cond.prov) if (!OFFICIAL_PROVINCES.has(k)) rowOf(k, v.name).cond += v.value;
    return [...out.values()].filter(x => x.total !== 0 || x.cond !== 0).sort((a, b) => b.total - a.total);
  }, [salesRows.prov, cond.prov]);
  // كوديشن خارج المقارنة: ايتمه غير مُسنَد لأي مدير شركة (تبويب المحافظة يستبعده كمبيع المحافظة نفسه)
  const condOutside = useMemo(() => {
    let placed = 0; for (const v of cond.prov.values()) placed += v.value;
    return cond.all - placed;
  }, [cond]);

  // مواقع مناطق المبيع — عند فتح بغداد، ولكل قائمة مناطق جديدة (تغيّر الشهر/الملفات)
  const bgNamesKey = useMemo(() => [...new Set(salesRows.bga.map(x => x.a))].sort().join('|'), [salesRows.bga]);
  useEffect(() => {
    if (!bgOpen || !bgNamesKey) return;
    let req = BAGHDAD_POINTS.get(bgNamesKey);
    if (!req) {
      req = fetch('/api/reports/baghdad-area-points', {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ areas: bgNamesKey.split('|') }),
      })
        .then(r => r.ok ? r.json() : { data: [] })
        .then(j => new Map<string, BgPoint>((j.data ?? []).map((p: any) => [p.key as string, { lat: p.lat, lng: p.lng, n: p.n, src: p.src }])))
        .catch(() => { BAGHDAD_POINTS.delete(bgNamesKey); return new Map<string, BgPoint>(); });
      BAGHDAD_POINTS.set(bgNamesKey, req);
    }
    let dead = false;
    req.then(m => { if (!dead) setBgPoints(m); });
    return () => { dead = true; };
  }, [bgOpen, bgNamesKey, token]);

  // ── تصدير إكسل: نفس أرقام الجدول بعملة العرض + الشركات بكل محافظة + ايتمات كل مندوب ──
  const [exporting, setExporting] = useState(false);
  const exportExcel = async () => {
    if (exporting) return;
    setExporting(true);
    try {
      // xlsx-js-style: نفس واجهة xlsx مع تنسيق الخلايا (ألوان + فواصل الآلاف) — محمَّلة أصلاً في صفحة التقارير
      const XLSX = await import('xlsx-js-style');
      // fmtVal يحوّل لعملة العرض ويقرّب — نأخذ الرقم منه كي يطابق الملف الشاشة
      const toNum = (n: number | null | undefined) => (n == null ? null : Number(fmtVal(n).replace(/[^\d-]/g, '')) || 0);
      const pct = (a: number, b: number) => (b > 0 ? Math.round((a / b) * 1000) / 10 : null);
      const cur = currencyLabel;
      const repHead = marketers ? 'المسوق' : 'المندوب';
      // لون خفيف لكل محافظة (سطر المجموع أغمق قليلاً وعريض)، وفواصل آلاف للمبالغ والكميات
      const PALETTE = [['EEF4FF', 'D9E5FC'], ['ECFAF2', 'D2F1DF'], ['FFF8EA', 'FCE9C6'], ['F5F0FF', 'E6DCFC'], ['FFF1F4', 'FBDDE4'], ['EBFAFC', 'CDEFF5']];
      const border = { style: 'thin', color: { rgb: 'D5DCE6' } };
      const sheet = (rows: any[][], widths: number[], o: { nums: number[]; pcts?: number[]; groupCol?: number; strong?: (r: any[]) => boolean; totalLast?: boolean }) => {
        const ws = XLSX.utils.aoa_to_sheet(rows);
        ws['!cols'] = widths.map(w => ({ wch: w }));
        const width = rows[0].length;
        let g = -1; let prev: unknown = Symbol();
        rows.forEach((row, ri) => {
          let fill: string | undefined; let bold = false; let color = '1E293B';
          if (ri === 0) { fill = '1E293B'; bold = true; color = 'FFFFFF'; }
          else if (o.totalLast && ri === rows.length - 1) { fill = 'CBD5E1'; bold = true; }
          else if (o.groupCol != null) {
            if (row[o.groupCol] !== prev) { g++; prev = row[o.groupCol]; }
            const strong = !!o.strong?.(row);
            fill = PALETTE[g % PALETTE.length][strong ? 1 : 0]; bold = strong;
          }
          for (let ci = 0; ci < width; ci++) {
            const addr = XLSX.utils.encode_cell({ r: ri, c: ci });
            // خلية فارغة تأخذ اللون أيضاً كي يبدو سطر المحافظة متصلاً
            const cell = ws[addr] ?? (ws[addr] = { t: 's', v: '' });
            const numFmt = ri > 0 && cell.t === 'n' ? (o.nums.includes(ci) ? '#,##0' : o.pcts?.includes(ci) ? '0.0' : undefined) : undefined;
            if (numFmt) cell.z = numFmt;
            cell.s = {
              font: { name: 'Arial', sz: 11, bold, color: { rgb: color } },
              ...(fill ? { fill: { patternType: 'solid', fgColor: { rgb: fill } } } : {}),
              alignment: { vertical: 'center', horizontal: ri === 0 ? 'center' : cell.t === 'n' ? 'left' : 'right', readingOrder: 2 },
              border: { top: border, bottom: border, left: border, right: border },
              ...(numFmt ? { numFmt } : {}),
            };
          }
        });
        return ws;
      };
      const wb = XLSX.utils.book_new();
      wb.Workbook = { Views: [{ RTL: true }] };

      // 1) المحافظات والمندوبين كما في الجدول
      const ach = (rs: NameRep[]) => { const a = achOf(rs); return a ? pct(a.aq, a.tq) : null; };
      const s1: any[][] = [['المحافظة', 'التيم ليدر', 'السطر', repHead, 'الشركة', 'الحالة', `المبيع (${cur})`, ...(hasCond ? [`اللكوديشن (${cur})`, marketers ? 'نسبة اللكوديشن %' : 'تحقيق التارگت %'] : []), 'ملاحظة']];
      for (const c of nameList) {
        const n = nameRows.get(norm(c.name));
        const leader = n?.leader?.name ?? '';
        s1.push([c.name, leader, 'مجموع المحافظة', '', '', '', toNum(c.total), ...(hasCond ? [toNum(c.cond), marketers ? pct(c.cond, c.total) : ach(n?.reps ?? [])] : []), '']);
        for (const r of n?.reps ?? []) {
          s1.push([c.name, leader, repHead, r.name, r.company || '', r.active ? 'نشط' : 'غير نشط', toNum(r.sales), ...(hasCond ? [r.cond ? toNum(r.cond) : null, marketers ? (r.sales && r.cond ? pct(r.cond, r.sales) : null) : ach([r])] : []), repNotes[r.key] ?? '']);
        }
      }
      s1.push(['المجموع', '', '', '', '', '', toNum(totals.value), ...(hasCond ? [toNum(totals.cond), marketers ? pct(totals.cond, totals.value) : ach(allShownReps())] : []), '']);
      XLSX.utils.book_append_sheet(wb, sheet(s1, [14, 20, 16, 24, 16, 10, 18, ...(hasCond ? [18, 14] : []), 30], {
        nums: hasCond ? [6, 7] : [6], pcts: hasCond ? [8] : [], groupCol: 0, strong: r => r[2] === 'مجموع المحافظة', totalLast: true,
      }), 'المحافظات والمندوبين');

      // 2) مبيع ولكوديشن كل شركة في كل محافظة
      if (!marketers) {
        const s2: any[][] = [['المحافظة', 'الشركة', `المبيع (${cur})`, ...(hasCond ? [`اللكوديشن (${cur})`, 'نسبة اللكوديشن %'] : [])]];
        for (const c of nameList) for (const co of c.companies) {
          if (co.value === 0 && co.cond === 0) continue;
          s2.push([c.name, co.name, toNum(co.value), ...(hasCond ? [toNum(co.cond), pct(co.cond, co.value)] : [])]);
        }
        if (s2.length > 1) XLSX.utils.book_append_sheet(wb, sheet(s2, [14, 20, 18, 18, 14], { nums: [2, 3], pcts: [4], groupCol: 0 }), 'الشركات بالمحافظات');
      }

      // 3) ايتمات كل مندوب في محافظته — نفس رد نافذة «الفرق»
      if (!marketersOnly) {
        let dir: any[] | undefined = FULL_DIR.get(dirKey)?.teams;
        if (!dir) {
          const p = new URLSearchParams();
          latest.current.applyMonth(p);
          if (fileIds.length) p.set('fileIds', fileKey);
          const r = await fetch(`/api/province-teams/directory?${p}`, { headers: { Authorization: `Bearer ${token}` } });
          dir = r.ok ? ((await r.json()).teams ?? []) : [];
        }
        const s3: any[][] = [['المحافظة', 'التيم ليدر', repHead, 'الايتم', 'الشركة', 'كمية الشركة بالمحافظة', `قيمة الشركة بالمحافظة (${cur})`, `كمية ${repHead}`, `قيمة ${repHead} (${cur})`, 'التارگت (كمية)', 'الإنجاز %']];
        for (const t of dir ?? []) {
          if (norm(t.provinceName) === BAGHDAD) continue;
          for (const r of t.reps ?? []) {
            const kind = r.repKind ?? 'scientific';
            // نفس شرط ظهوره في جدول الأسماء
            if (repKind && (kind === 'pharmacy') !== marketers) continue;
            if (!marketers && kind !== 'pharmacy' && r.underLeader !== true) continue;
            const items = [...(r.items ?? [])].sort((a: any, b: any) => String(a.name).localeCompare(String(b.name), 'en', { sensitivity: 'base', numeric: true }));
            for (const i of items) {
              s3.push([t.provinceName, t.leaderName ?? '', r.repName, i.name, i.company, Math.round(i.qty ?? 0), toNum(i.net), i.personalQty ? Math.round(i.personalQty) : null, i.personalQty ? toNum(i.personalNet) : null, i.targetQty > 0 ? Math.round(i.targetQty) : null, i.targetQty > 0 ? pct(i.personalQty ?? 0, i.targetQty) : null]);
            }
          }
        }
        if (s3.length > 1) XLSX.utils.book_append_sheet(wb, sheet(s3, [14, 20, 22, 28, 14, 14, 20, 14, 18, 14, 11], { nums: [5, 6, 7, 8, 9], pcts: [10], groupCol: 0 }), 'ايتمات المندوبين');
      }

      // 4) مناطق بلا محافظة معروفة — خارج المجموع
      if (unplaced.length) {
        const s4: any[][] = [['المنطقة', `المبيع (${cur})`, `اللكوديشن (${cur})`]];
        for (const x of unplaced) s4.push([x.name, toNum(x.total), x.cond ? toNum(x.cond) : null]);
        XLSX.utils.book_append_sheet(wb, sheet(s4, [22, 18, 18], { nums: [1, 2] }), 'بلا محافظة');
      }

      const period = monthKey === 'custom' ? `${fromDate}_${toDate}` : monthKey.replace('@', ' لغاية يوم ');
      XLSX.writeFile(wb, `${marketers ? 'مسوقو' : 'مندوبو'} المحافظات - ${period || 'الكل'}.xlsx`);
    } catch (e: any) {
      setErr(e?.message || 'تعذّر تصدير الإكسل');
    } finally {
      setExporting(false);
    }
  };

  const bg = useMemo(() => {
    const areas = salesRows.bga.map(x => {
      const pt = bgPoints?.get(areaKey(x.a));
      return { name: x.a, side: sideOf(x.s), value: x.v, lat: pt?.lat, lng: pt?.lng, approx: pt?.src === 'gazetteer' };
    }).sort((a, b) => b.value - a.value);
    const sideTotals = new Map<string, number>();
    for (const a of areas) if (a.side) sideTotals.set(a.side, (sideTotals.get(a.side) ?? 0) + a.value);
    const total = areas.reduce((t, a) => t + a.value, 0);
    return { areas, sideTotals, total };
  }, [salesRows.bga, bgPoints]);

  const side = wrapW >= 940;

  const pickProvince = (name: string) => { setSel(name); setDirProvince(name); setDirRepUserId(null); setTeamsOpen(true); };
  const openRepItems = (repUserId: number, province: string) => { setDirProvince(province); setDirRepUserId(repUserId); setTeamsOpen(true); };
  const openBaghdad = () => { setBgOpen(true); setBgSide(null); setBgArea(null); setHover(null); };

  // أجزاء مشتركة بين جدول مقارنة الخريطة وجدول الأسماء
  const tableTh: React.CSSProperties = { padding: '7px 10px', fontSize: 12, fontWeight: 800, color: '#111827', background: '#f1f5f9', borderBottom: '1px solid #94a3b8', textAlign: 'right', whiteSpace: 'nowrap' };
  const tableTd: React.CSSProperties = { padding: '6px 10px', fontSize: 12.5, color: '#111827', borderBottom: '1px solid #e2e8f0', whiteSpace: 'nowrap' };
  const tableNum: React.CSSProperties = { ...tableTd, textAlign: 'left', direction: 'ltr', fontVariantNumeric: 'tabular-nums' };
  const condTotalNote = liqMode
    ? 'اللكوديشن = ميركاتو وملف اللكوديشن بأسماء المندوبين، والمكرر بينهما يُحسب مرة واحدة.'
    : 'مبيع المحافظة الكلي من ملفات المكتب النشطة وحدها — ميركاتو وملف اللكوديشن لا يدخلان ضمنه.';
  const condPctCell = (p: number, show: boolean) => (
    <td style={tableNum}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 8, justifyContent: 'flex-end' }}>
        <div style={{ flex: 1, maxWidth: 110, height: 5, borderRadius: 3, background: '#e2e8f0', overflow: 'hidden', direction: 'rtl' }}>
          <div style={{ height: '100%', width: `${Math.min(100, Math.max(0, p))}%`, background: '#0891b2' }} />
        </div>
        <span style={{ fontWeight: 800, minWidth: 42 }}>{show ? pctTxt(p) : '—'}</span>
      </div>
    </td>
  );
  const condOutsideNote = Math.abs(condOutside) >= 1 && (
    <div style={{ marginTop: 8, fontSize: 11.5, color: '#92400e', background: '#fffbeb', border: '1px solid #fde68a', borderRadius: 8, padding: '6px 10px' }}>
      ⚠️ {fmtVal(condOutside)} {currencyLabel} من اللكوديشن خارج المقارنة: ايتماتها غير مُسندة لأي مدير شركة (تُستبعد من مبيع المحافظة بنفس القاعدة). أسندها من «الايتمات» في السوبر أدمن لتظهر هنا.
    </div>
  );

  const unplacedNote = unplaced.length > 0 && (
    <div style={{ marginTop: 8, fontSize: 11.5, color: '#92400e', background: '#fffbeb', border: '1px solid #fde68a', borderRadius: 8, padding: '6px 10px' }}>
      ⚠️ {fmtVal(unplaced.reduce((t, x) => t + x.total, 0))} {currencyLabel} خارج مجموع المحافظات لأن محافظتها غير معروفة:{' '}
      {unplaced.map(x => `${x.name} (${fmtVal(x.total)}${x.cond !== 0 ? ` · لكوديشن ${fmtVal(x.cond)}` : ''})`).join('، ')}.
      {' '}حدّد محافظة كل منطقة من «المناطق» في السوبر أدمن لتدخل في محافظتها.
    </div>
  );

  // حصّة كل مندوب من الأساس: مبيع الشركة بالمحافظة، أو مبيع المحافظة كلها للمسوقين
  const repList = (rows: RepRow[], base: number) => (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 7 }}>
      {[...rows].sort((a, b) => b.netValue - a.netValue).map(r => {
        const share = base > 0 ? Math.max(0, Math.min(100, (r.netValue / base) * 100)) : 0;
        return (
          <div key={r.id}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, fontSize: 12 }}>
              <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, color: '#334155', fontWeight: 600 }}>
                <span style={{ width: 17, height: 17, borderRadius: '50%', background: marketers ? '#b45309' : '#0f766e', color: '#fff', fontSize: 9.5, display: 'inline-flex', alignItems: 'center', justifyContent: 'center', fontWeight: 700 }}>{r.name.trim().charAt(0)}</span>
                {r.name}
              </span>
              <span style={{ fontWeight: 800, color: r.netValue < 0 ? '#be123c' : '#0f766e' }}>{fmtVal(r.netValue)} <span style={{ color: '#94a3b8', fontWeight: 600 }}>· {share.toFixed(share >= 10 ? 0 : 1)}%</span></span>
            </div>
            <div style={{ height: 4, borderRadius: 4, background: '#e9eef5', marginTop: 4 }}>
              <div style={{ height: '100%', width: `${share}%`, minWidth: share > 0 ? 3 : 0, background: marketers ? 'linear-gradient(90deg,#b45309,#fbbf24)' : 'linear-gradient(90deg,#0f766e,#5eead4)', borderRadius: 4 }} />
            </div>
          </div>
        );
      })}
    </div>
  );

  // الكوديشن مقابل مبيع المحافظة/الشركة — رقم + نسبة + شريط
  const condBar = (part: number, whole: number, label: string) => {
    const p = pctOf(part, whole);
    return (
      <div>
        <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8, fontSize: 11 }}>
          <span style={{ fontWeight: 700, color: '#0e7490' }}>{label} {fmtVal(part)}</span>
          <span style={{ fontWeight: 800, color: '#0e7490' }}>{whole > 0 ? pctTxt(p) : '—'}</span>
        </div>
        <div style={{ height: 3, borderRadius: 3, background: '#e6f4f7', marginTop: 3 }}>
          <div style={{ height: '100%', width: `${Math.min(100, Math.max(0, p))}%`, minWidth: part > 0 ? 3 : 0, background: '#0891b2', borderRadius: 3 }} />
        </div>
      </div>
    );
  };

  const companyPanel = (c: ProvinceCell) => {
    const cmax = Math.max(1, ...c.companies.map(x => Math.abs(x.value)));
    return (
      <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
        {marketers && (
          <div style={{ border: '1px solid #fde68a', borderRadius: 10, padding: '7px 9px', background: '#fffbeb' }}>
            <div style={{ fontWeight: 800, fontSize: 12, color: '#92400e', marginBottom: 6 }}>🏪 المسوقون في {c.name}</div>
            {c.marketers.length === 0
              ? <span style={{ fontSize: 11, color: '#a16207' }}>لا يوجد مسوّق في هذه المحافظة.</span>
              : repList(c.marketers, c.total)}
          </div>
        )}
        {c.companies.length === 0 && <div style={{ color: '#94a3b8', fontSize: 13 }}>لا توجد شركات مسجّلة في هذه المحافظة للفترة المختارة.</div>}
        {c.companies.map(co => (
          <div key={co.name} style={{ border: '1px solid #e6ebf2', borderRadius: 10, padding: '6px 9px', background: '#fbfcfe' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', gap: 8 }}>
              <span style={{ fontWeight: 800, fontSize: 12, color: '#0f172a' }}>{co.name}</span>
              <span style={{ fontWeight: 800, fontSize: 12, color: co.value < 0 ? '#be123c' : '#1f4fb4', direction: 'ltr' }}>{fmtVal(co.value)}</span>
            </div>
            <div style={{ height: 4, borderRadius: 4, background: '#e9eef5', margin: '5px 0' }}>
              <div style={{ height: '100%', width: `${Math.max(3, (Math.abs(co.value) / cmax) * 100)}%`, background: 'linear-gradient(90deg,#2f66d6,#78a3f5)', borderRadius: 5 }} />
            </div>
            {hasCond && co.cond !== 0 && <div style={{ marginBottom: 6 }}>{condBar(co.cond, co.value, 'لكوديشن')}</div>}
            {!marketers && (co.reps.length === 0
              ? <span style={{ fontSize: 10.5, color: '#94a3b8' }}>لا يوجد مندوب علمي بعد</span>
              : repList(co.reps, co.value))}
          </div>
        ))}
      </div>
    );
  };

  // ── بغداد: خريطة حقيقية بأسماء المناطق والشوارع (افتراضي) أو مخطط الكرخ/الرصافة ──
  const renderBaghdadMap = () => {
    const sideMax = Math.max(1, ...[...bg.sideTotals.values()].map(Math.abs));
    // قسمان فقط: الأعلى بدرجة 5، والآخر بنسبته منه — كي يظهر الفرق بينهما
    const sideIdx = (v: number) => v <= 0 ? -1 : 2 + Math.round(3 * v / sideMax);
    const sideFill = (v: number) => sideIdx(v) < 0 ? '#edf1f7' : RAMP[sideIdx(v)];
    const chip = (on: boolean): React.CSSProperties => ({ border: 'none', cursor: 'pointer', padding: '6px 14px', fontSize: 12, fontWeight: 700, background: on ? '#0f172a' : 'transparent', color: on ? '#fff' : '#475569' });
    const located = bg.areas.filter(a => a.lat != null && a.value > 0);
    return (
      <div style={{ position: 'relative', zIndex: 1 }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap', marginBottom: 8, paddingInline: 6 }}>
          <button type="button" onClick={() => setBgOpen(false)}
            style={{ border: '1px solid #cbd5e1', background: '#fff', borderRadius: 999, padding: '6px 14px', fontSize: 12, fontWeight: 700, cursor: 'pointer', color: '#0f172a' }}>
            → خريطة العراق
          </button>
          <span style={{ fontSize: 16, fontWeight: 900, color: '#0f172a' }}>بغداد</span>
          <span style={{ fontSize: 13, fontWeight: 800, color: '#1f4fb4', direction: 'ltr' }}>{fmtVal(bg.total)} {currencyLabel}</span>
          <span style={{ flex: 1 }} />
          {bgMode === 'map' && (
            <button type="button" onClick={() => setBgBubbles(v => !v)}
              style={{ border: '1px solid #cbd5e1', borderRadius: 999, padding: '6px 12px', fontSize: 12, fontWeight: 700, cursor: 'pointer', background: bgBubbles ? '#eef3fd' : '#fff', color: bgBubbles ? '#1f4fb4' : '#64748b' }}>
              {bgBubbles ? '● ' : '○ '}فقاعات المناطق
            </button>
          )}
          <div style={{ display: 'inline-flex', border: '1px solid #cbd5e1', borderRadius: 999, overflow: 'hidden', background: '#fff' }}>
            <button type="button" style={chip(bgMode === 'map')} onClick={() => setBgMode('map')}>خريطة بغداد</button>
            <button type="button" style={chip(bgMode === 'sides')} onClick={() => setBgMode('sides')}>الكرخ / الرصافة</button>
          </div>
        </div>
        {bgMode === 'map' ? (
          <>
            <Suspense fallback={<div style={{ height: side ? 600 : 460, display: 'flex', alignItems: 'center', justifyContent: 'center', color: '#64748b', fontSize: 13 }}>جاري تحميل خريطة بغداد…</div>}>
              <BaghdadSalesMap
                areas={located.filter(a => !bgSide || a.side === bgSide).map(a => ({ name: a.name, value: a.value, lat: a.lat!, lng: a.lng!, approx: a.approx }))}
                selArea={bgArea} onSelectArea={setBgArea}
                showBubbles={bgBubbles} fmtVal={fmtVal} currencyLabel={currencyLabel}
                height={side ? 600 : 460} />
            </Suspense>
            <div style={{ textAlign: 'center', fontSize: 11.5, color: '#64748b', marginTop: 6 }}>
              {!bgPoints ? 'جاري تحميل مواقع المناطق…'
                : `حجم الفقاعة = صافي المبيع · الموقع من السيرفي/الزيارات، والمتقطعة تقريبية من اسم المنطقة · ${located.length} من ${bg.areas.filter(a => a.value > 0).length} منطقة على الخريطة`}
            </div>
          </>
        ) : (
          <>
            <div style={{ width: side ? '78%' : '100%', maxWidth: 760, marginInline: 'auto' }}>
              <svg viewBox={`-20 -20 ${BVB.w + 40} ${BVB.h + 40}`} style={{ width: '100%', height: 'auto', display: 'block' }} role="img" aria-label="خريطة بغداد — الكرخ والرصافة">
                <g filter="url(#iqMapShadow)">
                  {BAGHDAD_SIDE_SHAPES.map(sh => {
                    const v = bg.sideTotals.get(sh.name) ?? 0;
                    const on = bgSide === sh.name;
                    return (
                      <path key={sh.name} d={sh.d} fillRule="evenodd" fill={sideFill(v)}
                        stroke={on ? '#0f172a' : '#ffffff'} strokeWidth={on ? 4 : 3} strokeLinejoin="round"
                        style={{ cursor: 'pointer', transition: 'fill .25s' }}
                        onClick={() => { setBgSide(on ? null : sh.name); setBgArea(null); }} />
                    );
                  })}
                </g>
                {BAGHDAD_SIDE_SHAPES.map(sh => {
                  const v = bg.sideTotals.get(sh.name) ?? 0;
                  const dark = sideIdx(v) >= 4;
                  const n = bg.areas.filter(a => a.side === sh.name).length;
                  return (
                    <g key={sh.name} style={{ pointerEvents: 'none' }}>
                      <text x={sh.cx} y={sh.cy - 18} textAnchor="middle" style={{ fontSize: 34, fontWeight: 900, fill: dark ? '#fff' : '#0f172a', paintOrder: 'stroke', stroke: dark ? 'rgba(15,23,42,.35)' : 'rgba(255,255,255,.85)', strokeWidth: 4 }}>{sh.name}</text>
                      <text x={sh.cx} y={sh.cy + 22} textAnchor="middle" style={{ fontSize: 26, fontWeight: 800, fill: dark ? '#fff' : '#1f4fb4', paintOrder: 'stroke', stroke: dark ? 'rgba(15,23,42,.35)' : 'rgba(255,255,255,.9)', strokeWidth: 4 }}>{fmtVal(v)}</text>
                      <text x={sh.cx} y={sh.cy + 54} textAnchor="middle" style={{ fontSize: 20, fontWeight: 700, fill: dark ? '#e2e8f0' : '#475569' }}>{n} منطقة</text>
                    </g>
                  );
                })}
              </svg>
            </div>
            <div style={{ textAlign: 'center', fontSize: 11.5, color: '#64748b', marginTop: 6 }}>اضغط على الكرخ أو الرصافة لعرض مناطقه في القائمة</div>
          </>
        )}
      </div>
    );
  };

  // ── عرض الأسماء: سطر التيم ليدر بمبيع المحافظة ولكوديشنها، وتحته سطر لكل مندوب برقميه ──
  const repIdSet = new Set(reps.map(r => r.id));
  // ثابت أثناء فتح النافذة (وإلا أعاد جلب أسماء الملف مع كل رسم)
  const linkParams = useMemo(() => (linkRep ? paramsFor(monthKey) : new URLSearchParams()), [linkRep, monthKey, fileKey]); // eslint-disable-line react-hooks/exhaustive-deps
  const salesParams = useMemo(() => (salesRep ? paramsFor(monthKey) : new URLSearchParams()), [salesRep, monthKey, fileKey]); // eslint-disable-line react-hooks/exhaustive-deps
  // ما يفعله الضغط على مندوب — يُستعمل للاسم ولسطره كله (الشركة والأرقام أيضاً، طلب 12-11)
  const repAction = (id: number | null, label: string, province: string, u: number | null): (() => void) | null => {
    const items = u != null && !marketersOnly && !marketers;
    const msales = marketers && !items && id != null && !!token;
    const report = !items && !msales && !!onOpenRep && id != null && repIdSet.has(id);
    const link = marketers && !items && id != null && !!token;
    if (items) return () => openRepItems(u!, province);
    if (msales) return () => setSalesRep({ id: id!, name: label, province });
    if (report) return () => onOpenRep!(id!, province);
    if (link) return () => setLinkRep({ id: id!, name: label, province });
    return null;
  };
  // أزرار دوفايد أمام الاسم (DofiedLink): طلبيات المسوّق، وتقارير زياراته — المكتملة. العلمي بلا زر هنا (2026-12-31)، تقاريره في «تحليل الكولات»
  const dofiedPer = dofiedPeriod(monthKey, fromDate, toDate);
  const dofiedBtn = (kind: DofiedKind, ref: DofiedRef | null | undefined, label: string) => (
    <DofiedLink kind={kind} info={ref} label={label} period={dofiedPer} size={isMobile ? 18 : 14} />
  );
  const dofiedRefOf = (id: number | null): DofiedRef | null => {
    if (id == null) return null;
    const file = coverage?.dofied[id], acc = extLinks.byId[id]?.dofied.ref;
    return { id: file?.id || acc?.id, name: file?.name || acc?.name };
  };
  const nameBtn = (id: number | null, label: string, province: string, opts: { leader?: boolean; active?: boolean; u?: number | null } = {}) => {
    const { leader = false, active: isActive = true, u = null } = opts;
    // مندوب في فريق المحافظة: الضغط يفتح جدول ايتماته (نافذة الفرق). غيره: تقريره كما كان.
    const items = !leader && u != null && !marketersOnly && !marketers;
    // المسوّق (طلب 12-05): الضغط يفتح تقريره (ايتماته وأرقامها ثم اللكوديشن) كالعلمي؛
    // نافذة ربط اسمه في ملف المسوقين صارت زر 🔗 صغيراً بجانب الاسم.
    // المسوّق: نافذة ايتماته ولكوديشنه (MarketerSalesModal) كنافذة العلمي
    const msales = marketers && !items && !leader && id != null && !!token;
    const report = !items && !msales && !!onOpenRep && id != null && repIdSet.has(id);
    const link = marketers && !items && !leader && id != null && !!token;
    const clickable = items || msales || report || link;
    const on = clickable && ((items && teamsOpen && dirRepUserId === u) || (String(id) === selectedRepId && province === selectedProvince) || (msales && salesRep?.id === id && salesRep?.province === province));
    const btn = (
      <button type="button" disabled={!clickable} title={clickable ? (items ? `ايتمات ${label} في ${province}` : msales ? `مبيعات ${label} في ${province}: ايتماته ولكوديشنه` : report ? `فتح تقرير ${label}` : `ربط ${label} باسمه في ملف المسوقين`) : undefined}
        onClick={e => { e.stopPropagation(); if (items) openRepItems(u!, province); else if (msales) setSalesRep({ id: id!, name: label, province }); else if (report) onOpenRep!(id!, province); else if (link) setLinkRep({ id: id!, name: label, province }); }}
        style={{
          // opacity: اسم بلا تقرير يبقى واضحاً، و button:disabled في App.css كان يبهته
          background: 'none', border: 'none', padding: '0 1px', opacity: 1, cursor: clickable ? 'pointer' : 'default', fontSize: leader ? (isMobile ? 13 : 12) : (isMobile ? 16.5 : 14), lineHeight: 1.5,
          // اسم المندوب أوضح من اسم التيم ليدر (طلب 12-11)
          color: !isActive ? '#94a3b8' : leader ? '#1f4fb4' : '#0f172a', fontWeight: leader ? 700 : 800,
          textDecoration: on ? 'underline' : 'none', textUnderlineOffset: 3, whiteSpace: 'nowrap',
        }}>
        {label}{isActive ? '' : ' (غير نشط)'}
      </button>
    );
    if (!(link && (report || msales))) return btn;
    return (
      <span style={{ display: 'inline-flex', alignItems: 'center', gap: 3 }}>
        {btn}
        <button type="button" title={`ربط ${label} باسمه في ملف المسوقين`}
          onClick={e => { e.stopPropagation(); setLinkRep({ id: id!, name: label, province }); }}
          style={{ background: 'none', border: 'none', padding: '0 2px', cursor: 'pointer', fontSize: 11, lineHeight: 1, opacity: 0.55 }}>🔗</button>
      </span>
    );
  };

  const renderNames = () => {
    // عمود الشركة يمثل تيم المندوب العلمي؛ المسوق بلا شركة رئيسية
    const showCompany = !marketers;
    const colSpan = 3 + (hasCond ? 1 : 0) + (showCompany ? 1 : 0);
    const th: React.CSSProperties = { ...tableTh, padding: isMobile ? '5px 3px' : '5px 8px', fontSize: isMobile ? 12.5 : 12 };
    // الهاتف: خط أكبر وأثخن على حساب المساحة الأفقية الفارغة (حشو أقل، والأعمدة بعرض محتواها) — طلب 12-11
    const td: React.CSSProperties = { ...tableTd, padding: isMobile ? '2px 3px' : '2px 8px', fontSize: isMobile ? 14.5 : 12.5, borderBottom: 'none', ...(isMobile ? { fontWeight: 700 } : {}) };
    // الأرقام بمحاذاة خاناتها: الآحاد فوق الآحاد على طول العمود
    const num: React.CSSProperties = { ...td, textAlign: 'right', direction: 'ltr', fontVariantNumeric: 'tabular-nums', width: isMobile ? 1 : '16%', whiteSpace: 'nowrap', ...(isMobile ? { fontSize: 15, fontWeight: 800 } : {}) };
    const lead: React.CSSProperties = { padding: isMobile ? '4px 3px' : '4px 8px', fontSize: isMobile ? 15.5 : 13.5, borderBottom: 'none', borderTop: '1px solid #cbd5e1' };
    const foot: React.CSSProperties = { padding: isMobile ? '5px 3px' : '5px 8px', fontSize: isMobile ? 15.5 : 13.5, fontWeight: 900, background: '#f1f5f9', borderTop: '1px solid #94a3b8', borderBottom: 'none' };
    const valColor = (v: number | null) => (v != null && v < 0 ? '#be123c' : undefined);
    const dash = <span style={{ color: '#cbd5e1' }}>—</span>;
    const pctTag = (p: number) => <span style={{ fontSize: 11, fontWeight: 600, color: '#64748b', marginInlineEnd: isMobile ? 8 : 22 }}>{pctTxt(p)}</span>;
    // العلميون: النسبة = تحقيق التارگت (طلب 2026-12-24)؛ المسوقون: اللكوديشن من المبيع كما كانت
    const achTag = (rs: NameRep[]) => {
      const a = achOf(rs);
      if (!a) return null;
      const p = pctOf(a.aq, a.tq);
      const nf = (n: number) => Math.round(n).toLocaleString('en-US');
      return <span title={`تحقيق التارگت: ${nf(a.aq)} من ${nf(a.tq)} قطعة`} style={{ fontSize: 11, fontWeight: 700, color: p >= 100 ? '#0f766e' : '#64748b', marginInlineEnd: isMobile ? 8 : 22 }}>{pctTxt(p)}</span>;
    };
    return (
      <div style={{ background: '#fff', border: '1px solid #e2e8f0', borderRadius: 12, padding: 10 }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap', marginBottom: 6, minHeight: 22 }}>
          <span style={{ fontSize: 14, fontWeight: 900, color: '#0f172a' }}>{marketers ? 'مسوقو المحافظات' : 'مندوبو المحافظات'}</span>
          <LoadingTrack width={isMobile ? 130 : 220} steps={[
            { key: 'sales', label: 'مبيع المحافظات', loading: loadingSales || busy.sales > 0 },
            { key: 'reps', label: 'المندوبون', loading: loadingReps || busy.reps > 0 },
            { key: 'teams', label: 'فرق المحافظات', loading: loadingTeams || busy.teams > 0 },
            { key: 'cond', label: 'اللكوديشن', loading: loadingCond },
            { key: 'repSales', label: 'مبيع المندوبين', loading: loadingRepSales || busy.repSales > 0 },
          ]} />
          {marketers && !!coverage?.unmatched.length && (
            <button type="button" onClick={() => setUnmOpen(o => !o)} title="أسماء في ملف المسوقين بلا مسوّق — لا تُحسب لأحد"
              style={{ marginInlineStart: 'auto', background: 'none', border: 'none', padding: 0, fontSize: 11.5, color: '#b45309', cursor: 'pointer', fontFamily: 'inherit' }}>
              ⚠ {coverage.unmatched.length} غير مربوط
            </button>
          )}
        </div>
        {marketers && unmOpen && !!coverage?.unmatched.length && (
          <div style={{ margin: '0 0 6px', fontSize: 11.5, color: '#64748b', lineHeight: 1.7 }}>
            {coverage.unmatched.map(u => <div key={u.key}>{u.name} — {u.province ?? 'بلا محافظة'} · {fmtVal(u.value)} {currencyLabel}</div>)}
            <div style={{ color: '#94a3b8' }}>للربط: 🔗 بجانب المسوّق الصحيح.</div>
          </div>
        )}
        {nameList.length === 0 ? (
          <div style={{ color: '#94a3b8', fontSize: 13, padding: 12 }}>{loading || loadingTeams || !ready ? 'جاري تحميل بيانات المحافظات…' : 'لا توجد مبيعات ولا فرق محافظات في الفترة المختارة.'}</div>
        ) : (
          // الهاتف: الجدول كله في عرض الشاشة (يصغر الخط قليلاً) بدل التمرير الجانبي
          <FitToWidth style={{ overflowX: 'auto' }}>
            <table style={{ borderCollapse: 'collapse', width: '100%', minWidth: isMobile ? undefined : hasCond ? 640 : 510 }}>
              <thead>
                <tr>
                  <th style={th}>التيم ليدر</th>
                  <th style={showCompany ? { ...th, width: 1 } : th}>{marketers ? 'المسوقون' : 'المندوبون'}</th>
                  {showCompany && <th style={th}>الشركة</th>}
                  <th style={{ ...th, width: '16%' }}>المبيع ({currencyLabel})</th>
                  {hasCond && <th style={{ ...th, width: '16%' }}>اللكوديشن ({currencyLabel})</th>}
                </tr>
              </thead>
              <tbody>
                {nameList.map(c => {
                  const k = norm(c.name);
                  const n = nameRows.get(k);
                  const open = openProv === k;
                  const rowBg = open ? '#e8effc' : '#f4f7fd';
                  // مدير الشركة: رقما سطر التيم ليدر هما نفس رقمي مندوبه تحته — يُخفيان (المجموع أسفل الجدول يبقى)
                  const hideLeadNums = !!ownTeamId && !marketers && (n?.reps.length ?? 0) > 0;
                  return (
                    <React.Fragment key={k}>
                      <tr onClick={marketersOnly ? undefined : () => { setSel(c.name); setOpenProv(open ? null : k); }} style={{ cursor: marketersOnly ? 'default' : 'pointer', background: rowBg }}>
                        {/* الهاتف: خلية القائد تمتد فوق خانتي المندوبين والشركة الفارغتين، فلا يتّسع العمود
                            الأول لاسمه واسم المحافظة ويكبر خط الجدول كله بعد ملاءمة الشاشة */}
                        <td colSpan={isMobile ? (showCompany ? 3 : 2) : 1} style={{ ...lead, whiteSpace: 'nowrap', width: isMobile ? undefined : 1 }}>
                          {!marketersOnly && <span style={{ color: '#94a3b8', marginInlineEnd: 4, fontSize: 10 }}>{open ? '▾' : '◂'}</span>}
                          {n?.leader
                            ? <>{nameBtn(n.leader.id, n.leader.name, c.name, { leader: true })}<span style={{ fontSize: 12, fontWeight: 600, color: '#475569', marginInlineStart: 6 }}>{c.name}</span></>
                            : <span style={{ fontSize: 14, fontWeight: 800, color: '#334155' }}>{c.name}</span>}
                          {isMobile && !n?.reps.length && <span style={{ fontSize: 11.5, color: '#64748b', marginInlineStart: 8 }}>{loadingReps || !ready || !repsLoaded ? '…' : `لا يوجد ${repWord}`}</span>}
                        </td>
                        {!isMobile && (
                          <td colSpan={showCompany ? 2 : 1} style={lead}>
                            {!n?.reps.length && <span style={{ fontSize: 11.5, color: '#64748b' }}>{loadingReps || !ready || !repsLoaded ? '…' : `لا يوجد ${repWord}`}</span>}
                          </td>
                        )}
                        <td style={{ ...num, ...lead, fontWeight: 800, color: valColor(c.total) ?? '#111827' }}>{hideLeadNums ? null : c.total !== 0 ? fmtVal(c.total) : dash}</td>
                        {hasCond && (
                          <td style={{ ...num, ...lead, fontWeight: 800, color: valColor(c.cond) ?? '#111827' }}>
                            {hideLeadNums ? null : <>
                              {marketers ? c.cond !== 0 && c.total > 0 && pctTag(pctOf(c.cond, c.total)) : achTag(n?.reps ?? [])}
                              {c.cond !== 0 ? fmtVal(c.cond) : dash}
                            </>}
                          </td>
                        )}
                      </tr>
                      {n?.reps.map((r, ri) => {
                        const act = repAction(r.id, r.name, c.name, r.u ?? null);
                        // فاصل خفيف شفاف بين مندوبي المحافظة الواحدة
                        const sep: React.CSSProperties = ri > 0 ? { borderTop: '1px solid rgba(148,163,184,.22)' } : {};
                        const cell: React.CSSProperties = { ...td, ...sep, paddingTop: 4, paddingBottom: 4 };
                        return (
                          <tr key={r.key} onClick={act ? () => act() : undefined} style={{ cursor: act ? 'pointer' : 'default' }}>
                            <td style={{ ...cell, textAlign: 'left' }}>{noteCell(r.key)}</td>
                            <td style={cell}>
                              {nameBtn(r.id, r.name, c.name, { active: r.active, u: r.u })}
                              {/* المسوّق غير المربوط باسم في ملف المسوقين له نقطته أدناه (تُضغط للربط) */}
                              {!marketers && r.id != null && <ExternalLinkMark source="mercato" info={extLinks.byId[r.id]} known={extLinks.known('mercato')} quiet />}
                              {marketers && r.id != null && dofiedBtn('orders', dofiedRefOf(r.id), r.name)}
                              {marketers && dofiedBtn('reports', dofiedRefOf(r.id), r.name)}
                              {marketers && coverage && r.id != null && !coverage.linked.has(r.id) && (
                                <button type="button" title={`${r.name} غير مربوط بأي اسم في ملفات المسوقين المرفوعة — اضغط للربط`}
                                  onClick={e => { e.stopPropagation(); setLinkRep({ id: r.id!, name: r.name, province: c.name }); }}
                                  aria-label={`${r.name} غير مربوط — اضغط للربط`}
                                  style={{ border: 'none', background: 'none', padding: isMobile ? 8 : 5, lineHeight: 0, cursor: 'pointer', verticalAlign: 'middle' }}>
                                  <span style={{ display: 'inline-block', width: 9, height: 9, borderRadius: '50%', background: '#ef4444' }} />
                                </button>
                              )}
                            </td>
                            {/* الشركات أفقياً في سطر واحد ومحاذاة واحدة لكل المندوبين */}
                            {showCompany && <td style={{ ...cell, whiteSpace: 'nowrap', fontSize: isMobile ? 14 : 12, fontWeight: isMobile ? 700 : 600, color: '#475569' }}>{r.company || dash}</td>}
                            <td style={{ ...num, ...sep, paddingTop: 4, paddingBottom: 4, color: valColor(r.sales) ?? (isMobile ? '#0f172a' : '#334155') }}>{/* المسوق: رقمه في عمود اللكوديشن وحده (طلب 2026-12-16) */}{marketers && hasCond ? null : r.sales ? fmtVal(r.sales) : dash}</td>
                            {hasCond && <td style={{ ...num, ...sep, paddingTop: 4, paddingBottom: 4, color: valColor(r.cond) ?? (isMobile ? '#0f172a' : '#334155') }}>{!marketers && achTag([r])}{r.cond ? fmtVal(r.cond) : dash}</td>}
                          </tr>
                        );
                      })}
                      {marketers && (unmatchedByProv.get(k) ?? []).map(u => (
                        <tr key={`um-${u.key}`} title="اسم مندوب في ملف المسوقين المرفوع لا يطابق أي مسوّق في التطبيق — صفوفه لا تُحسب لأحد. اربطه من زر 🔗 أو النقطة الحمراء بجانب المسوّق الصحيح">
                          <td style={td} />
                          <td colSpan={showCompany ? 2 : 1} style={{ ...td, color: '#b45309', fontWeight: 500 }}>
                            {u.name} <span style={{ fontSize: 11, color: '#94a3b8' }}>· غير مربوط</span>{dofiedBtn('orders', { name: (u as { dofiedName?: string | null }).dofiedName || u.name }, u.name)}
                          </td>
                          <td style={num}>{dash}</td>
                          {hasCond && <td style={{ ...num, color: '#b45309' }}>{fmtVal(u.value)}</td>}
                        </tr>
                      ))}
                      {/* ترانزيت صيدلية لم يُعرف مسوقها (أكثر من مسوق بمنطقتها ولم يبع لها أحدهم) — في مجموع المحافظة فقط */}
                      {marketers && c.unowned && c.unowned.value !== 0 && (
                        <tr title="ترانزيت من المكتب لصيدلية فارمسي في المحافظة، ولم يُعرف صاحبها بين المسوقين (لم يبع لها أحدهم في ملف المسوقين أو اللكوديشن) — يُحسب في مجموع المحافظة فقط">
                          <td style={td} />
                          <td colSpan={showCompany ? 2 : 1} style={{ ...td, color: '#64748b', fontStyle: 'italic' }}>
                            ترانزيت بلا مسوق محدد · {c.unowned.count} صف
                          </td>
                          <td style={{ ...num, color: '#64748b' }}>{fmtVal(c.unowned.value)}</td>
                          {hasCond && <td style={num}>{dash}</td>}
                        </tr>
                      )}
                      {open && (
                        <tr>
                          <td colSpan={colSpan} style={{ padding: '6px 8px 10px', background: '#f8fafc', borderTop: '1px solid #e2e8f0' }}>
                            {c.companies.length === 0
                              ? <span style={{ fontSize: 12, color: '#94a3b8' }}>لا توجد شركات مسجّلة في هذه المحافظة للفترة المختارة.</span>
                              : (
                                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(220px, 1fr))', gap: 8 }}>
                                  {c.companies.map(co => (
                                    <div key={co.name} style={{ border: '1px solid #e2e8f0', borderRadius: 10, padding: '7px 10px', background: '#fff' }}>
                                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', gap: 8, marginBottom: hasCond && co.cond !== 0 ? 5 : 0 }}>
                                        <span style={{ fontWeight: 800, fontSize: 12, color: '#0f172a' }}>{co.name}</span>
                                        <span style={{ fontWeight: 800, fontSize: 12, color: co.value < 0 ? '#be123c' : '#1f4fb4', direction: 'ltr' }}>{fmtVal(co.value)}</span>
                                      </div>
                                      {hasCond && co.cond !== 0 && condBar(co.cond, co.value, 'لكوديشن')}
                                    </div>
                                  ))}
                                </div>
                              )}
                          </td>
                        </tr>
                      )}
                    </React.Fragment>
                  );
                })}
              </tbody>
              <tfoot>
                <tr>
                  <td colSpan={showCompany ? 3 : 2} style={foot}>المجموع</td>
                  <td style={{ ...num, ...foot }}>{totals.value !== 0 ? fmtVal(totals.value) : dash}</td>
                  {hasCond && <td style={{ ...num, ...foot }}>{marketers ? totals.value > 0 && pctTag(pctOf(totals.cond, totals.value)) : achTag(allShownReps())}{fmtVal(totals.cond)}</td>}
                </tr>
              </tfoot>
            </table>
          </FitToWidth>
        )}
        {unplacedNote}
        {hasCond && condOutsideNote}
        {salesRep && token && (
          <MarketerSalesModal token={token} repId={salesRep.id} repName={salesRep.name} province={salesRep.province}
            params={salesParams} fmtVal={fmtVal} currencyLabel={currencyLabel}
            onClose={(edited) => {
              setSalesRep(null);
              if (edited) { window.dispatchEvent(new CustomEvent('report-data-changed')); setLinkRev(v => v + 1); }
            }}
            onLink={() => setLinkRep({ id: salesRep.id, name: salesRep.name, province: salesRep.province })} />
        )}
        {linkRep && token && (
          <MarketerFileNameLinkModal token={token} repId={linkRep.id} repName={linkRep.name} province={linkRep.province}
            params={linkParams} fmtVal={fmtVal} currencyLabel={currencyLabel}
            onClose={() => setLinkRep(null)}
            onSaved={() => setLinkRev(v => v + 1)}
            onOpenReport={onOpenRep && repIdSet.has(linkRep.id) ? () => { const r = linkRep; setLinkRep(null); onOpenRep(r.id, r.province); } : undefined} />
        )}
      </div>
    );
  };

  const renderBaghdadPanel = () => {
    const rows = bg.areas.filter(a => !bgSide || a.side === bgSide);
    const max = Math.max(1, ...rows.map(a => Math.abs(a.value)));
    const sub = rows.reduce((t, a) => t + a.value, 0);
    const title = bgSide ?? 'كل المناطق';
    const pill = (on: boolean): React.CSSProperties => ({ fontSize: 11.5, fontWeight: 700, borderRadius: 999, padding: '4px 12px', cursor: 'pointer', border: 'none', background: on ? '#1f4fb4' : '#eef3fd', color: on ? '#fff' : '#1f4fb4' });
    return (
      <>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 10, marginBottom: 8 }}>
          <div>
            <div style={{ fontSize: 10.5, color: '#64748b', fontWeight: 600 }}>بغداد</div>
            <div style={{ fontSize: 17, fontWeight: 900, color: '#0f172a', lineHeight: 1.2 }}>{title}</div>
          </div>
          <div style={{ textAlign: 'left' }}>
            <div style={{ fontSize: 11.5, color: '#64748b', fontWeight: 600 }}>صافي المبيع</div>
            <div style={{ fontSize: 15, fontWeight: 900, color: sub < 0 ? '#be123c' : '#1f4fb4' }}>{fmtVal(sub)} <span style={{ fontSize: 12, color: '#64748b' }}>{currencyLabel}</span></div>
          </div>
        </div>
        <div style={{ display: 'flex', gap: 6, marginBottom: 8, flexWrap: 'wrap' }}>
          {([null, 'الكرخ', 'الرصافة'] as (string | null)[]).map(sd => (
            <button key={sd ?? 'all'} type="button" style={pill(bgSide === sd)} onClick={() => { setBgSide(sd); setBgArea(null); }}>
              {sd ?? 'الكل'}{sd ? ` · ${fmtVal(bg.sideTotals.get(sd) ?? 0)}` : ''}
            </button>
          ))}
        </div>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 5, maxHeight: 520, overflowY: 'auto' }}>
          {rows.length === 0 && <div style={{ color: '#94a3b8', fontSize: 13 }}>لا توجد مبيعات هنا في الفترة المختارة.</div>}
          {rows.map(a => {
            const on = bgArea === a.name;
            const tag = bgMode === 'map' ? (a.lat != null ? null : 'بلا موقع') : (a.side ? null : 'بلا قسم');
            return (
              <div key={a.name} onClick={() => setBgArea(on ? null : a.name)}
                style={{ border: `1px solid ${on ? '#1f4fb4' : '#e6ebf2'}`, borderRadius: 10, padding: '6px 9px', background: on ? '#eef3fd' : '#fbfcfe', cursor: 'pointer' }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', gap: 8 }}>
                  <span style={{ fontWeight: 800, fontSize: 12, color: '#0f172a' }}>{a.name}
                    {tag && <span style={{ fontWeight: 600, fontSize: 10, color: '#94a3b8' }}> · {tag}</span>}
                  </span>
                  <span style={{ fontWeight: 800, fontSize: 12, color: a.value < 0 ? '#be123c' : '#1f4fb4', direction: 'ltr' }}>{fmtVal(a.value)}</span>
                </div>
                <div style={{ height: 4, borderRadius: 4, background: '#e9eef5', marginTop: 5 }}>
                  <div style={{ height: '100%', width: `${Math.max(2, (Math.abs(a.value) / max) * 100)}%`, background: 'linear-gradient(90deg,#2f66d6,#78a3f5)', borderRadius: 4 }} />
                </div>
              </div>
            );
          })}
        </div>
      </>
    );
  };

  return (
    <div ref={wrapRef} style={{ marginTop: 14 }}>
      {/* الملخص يميناً والأزرار يساراً، كلاهما عمود صغير حتى لا يأخذا التركيز من الجدول */}
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 8, marginBottom: 8 }}>
        <div style={{ display: 'grid', gridTemplateColumns: 'auto auto auto', columnGap: 8, rowGap: 1, alignItems: 'baseline', background: '#fff', border: '1px solid #e2e8f0', borderRadius: 8, padding: '3px 10px', whiteSpace: 'nowrap' }}>
          {([
            ['المبيع الكلي', totals.value !== 0 ? fmtVal(totals.value) : '—', totals.value !== 0 ? currencyLabel : ''],
            ...(hasCond ? [['اللكوديشن', fmtVal(totals.cond), currencyLabel, totals.value > 0 ? pctTxt(pctOf(totals.cond, totals.value)) : undefined]] : []),
            [marketers ? 'المسوقون' : 'المندوبون', String(teams.length ? namesRepCount : totals.reps), ''],
            ...(rangeTxt ? [['المبيع لغاية', dm(dateRange!.last!), rangeTxt.includes('←') ? `من ${dm(dateRange!.first!)}` : '']] : []),
          ] as [string, string, string, string?][]).map(([l, v, unit, pct]) => (
            <React.Fragment key={l}>
              <span style={{ fontSize: 10.5, color: '#64748b', fontWeight: 600 }} title={l === 'المبيع لغاية' ? rangeTip : undefined}>{l}</span>
              <span title={l === 'المبيع لغاية' ? rangeTip : undefined} dir="ltr" style={{ fontSize: 11.5, color: '#334155', fontWeight: 700, textAlign: 'right', fontVariantNumeric: 'tabular-nums' }}>{v}</span>
              <span style={{ fontSize: 10, color: '#64748b', fontWeight: 600 }}>
                {unit}{pct && <> · <bdi dir="ltr">{pct}</bdi></>}
              </span>
            </React.Fragment>
          ))}
        </div>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 2, flexShrink: 0 }}>
          {!marketersOnly && ([['names', 'الأسماء'], ['map', 'الخريطة']] as const).map(([v, label]) => (
            <button key={v} type="button" onClick={() => setView(v)}
              style={{ ...toolbarBtn, ...(view === v ? { background: '#0f172a', border: '1px solid #0f172a', color: '#fff' } : null) }}>
              {label}
            </button>
          ))}
          {!marketersOnly && (
            <button type="button" title="فرق المحافظات: الايتمات والتارگت" onClick={() => { setDirProvince(null); setDirRepUserId(null); setTeamsOpen(true); }}
              style={toolbarBtn}>
              الفرق
            </button>
          )}
          <button type="button" disabled={exporting || loading || loadingTeams || pend > 0} onClick={exportExcel}
            title="تصدير إكسل: المحافظات والمندوبين (مبيع + لكوديشن)، الشركات بكل محافظة، وايتمات كل مندوب"
            style={{ ...toolbarBtn, background: '#ecfdf5', border: '1px solid #10b981', color: '#047857', opacity: exporting || loading || loadingTeams || pend > 0 ? 0.55 : 1 }}>
            {exporting ? '…' : 'إكسل'}
          </button>
          {onAddCondition && (
            <button type="button" title="إدخال لكوديشن من ملف إكسل" onClick={onAddCondition}
              style={toolbarBtn}>
              لكوديشن
            </button>
          )}
        </div>
      </div>
      {teamsOpen && (
        <ProvinceTeamsDirectory initialProvince={dirProvince} initialRepUserId={dirRepUserId}
          prefetched={monthKey !== 'custom' ? FULL_DIR.get(dirKey)?.teams ?? null : null} token={token} fileIds={fileIds} applyMonth={applyMonth} fmtVal={fmtVal} currencyLabel={currencyLabel} onClose={() => setTeamsOpen(false)} />
      )}

      {err && <div style={{ color: '#be123c', fontSize: 13, marginBottom: 8 }}>{err}{list.length > 0 ? ' — المعروض آخر بيانات محفوظة' : ''}</div>}

      {view === 'names' && renderNames()}

      {view === 'map' && <div style={{ display: 'grid', gridTemplateColumns: side ? 'minmax(0, 1.55fr) minmax(300px, 1fr)' : '1fr', gap: 14, alignItems: 'start' }}>
        {/* ── الخريطة ── */}
        <div style={{ position: 'relative', background: 'radial-gradient(900px 500px at 40% 20%, #ffffff 0%, #eef3fa 70%)', border: '1px solid #e2e8f0', borderRadius: 22, padding: '14px 10px 10px', overflow: 'hidden' }}>
          {loading && (
            <div style={{ position: 'absolute', top: 12, insetInlineStart: 14, zIndex: 3, display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: 12, color: '#475569', background: 'rgba(255,255,255,.9)', border: '1px solid #e2e8f0', borderRadius: 999, padding: '4px 10px' }}>
              جاري التحميل…
            </div>
          )}
          <PlexusBackground />
          {bgOpen ? renderBaghdadMap() : (
          <div style={{ position: 'relative', zIndex: 1, width: side ? '82%' : '100%', maxWidth: 820, marginLeft: 0, marginRight: side ? 'auto' : 'auto' }}>
            <svg viewBox={`-20 -20 ${VB.w + 40} ${VB.h + 40}`} style={{ width: '100%', height: 'auto', display: 'block' }} role="img" aria-label="خريطة محافظات العراق">
              <defs>
                <filter id="iqMapShadow" x="-10%" y="-10%" width="120%" height="120%">
                  <feDropShadow dx="0" dy="8" stdDeviation="10" floodColor="#1e3a8a" floodOpacity="0.16" />
                </filter>
                <pattern id="iqHatch" width="10" height="10" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
                  <rect width="10" height="10" fill="#f1f5f9" /><line x1="0" y1="0" x2="0" y2="10" stroke="#cbd5e1" strokeWidth="3" />
                </pattern>
              </defs>
              <g filter="url(#iqMapShadow)">
                {IRAQ_PROVINCE_SHAPES.map(s => {
                  const k = norm(s.name);
                  const c = cells.get(k);
                  const isB = k === BAGHDAD;
                  const on = active && norm(active) === k;
                  return (
                    <path key={s.name} d={s.d} fillRule="evenodd"
                      fill={isB ? 'url(#iqHatch)' : fillOf(c)}
                      stroke={on ? '#0f172a' : '#ffffff'} strokeWidth={on ? 3.5 : 2} strokeLinejoin="round"
                      style={{ cursor: 'pointer', transition: 'fill .25s, opacity .2s' }}
                      opacity={active && !on && !isB ? 0.82 : 1}
                      onMouseEnter={() => !isB && setHover(s.name)} onMouseLeave={() => setHover(null)}
                      onClick={() => isB ? openBaghdad() : pickProvince(s.name)} />
                  );
                })}
              </g>
              {/* دبابيس المحافظات: عدد الشركات + الاسم + المبيع */}
              {IRAQ_PROVINCE_SHAPES.map(s => {
                const k = norm(s.name);
                const [dx, dy] = LABEL_NUDGE[k] ?? [0, 0];
                const x = s.cx + dx, y = s.cy + dy;
                if (k === BAGHDAD) {
                  return (
                    <g key={s.name} style={{ cursor: 'pointer' }} onClick={openBaghdad}>
                      <rect x={x - 40} y={y - 16} width={80} height={32} rx={16} fill="#0f172a" stroke="#fff" strokeWidth={2} />
                      <text x={x} y={y + 1} textAnchor="middle" dominantBaseline="middle" style={{ fontSize: 16, fontWeight: 800, fill: '#fff', pointerEvents: 'none' }}>بغداد ‹</text>
                    </g>
                  );
                }
                const c = cells.get(k);
                const n = c?.companies.length ?? 0;
                const on = active && norm(active) === k;
                const dark = !!c && c.total > 0 && Math.sqrt(c.total / maxVal) > 0.55;
                return (
                  <g key={s.name} style={{ cursor: 'pointer' }} onMouseEnter={() => setHover(s.name)} onMouseLeave={() => setHover(null)} onClick={() => pickProvince(s.name)}>
                    <text x={x} y={y - 30} textAnchor="middle" style={{ fontSize: 15, fontWeight: 800, fill: dark ? '#ffffff' : '#1e293b', paintOrder: 'stroke', stroke: dark ? 'rgba(15,23,42,.35)' : 'rgba(255,255,255,.85)', strokeWidth: 3, pointerEvents: 'none' }}>{s.name}</text>
                    <circle cx={x} cy={y} r={on ? 20 : 17} fill={n > 0 ? '#0f172a' : '#ffffff'} stroke={n > 0 ? '#ffffff' : '#94a3b8'} strokeWidth={3} />
                    <text x={x} y={y + 1} textAnchor="middle" dominantBaseline="middle" style={{ fontSize: 15, fontWeight: 800, fill: n > 0 ? '#ffffff' : '#94a3b8', pointerEvents: 'none' }}>{n}</text>
                    {c && c.total !== 0 && (
                      <text x={x} y={y + 38} textAnchor="middle" style={{ fontSize: 13, fontWeight: 700, fill: dark ? '#ffffff' : '#1f4fb4', paintOrder: 'stroke', stroke: dark ? 'rgba(15,23,42,.35)' : 'rgba(255,255,255,.9)', strokeWidth: 3, pointerEvents: 'none' }}>{fmtVal(c.total)}</text>
                    )}
                  </g>
                );
              })}
            </svg>
          </div>
          )}

          {/* بطاقة ثابتة أعلى يمين الخريطة: تعرض المحافظة تحت المؤشر، وإلا المختارة */}
          {SHOW_HOVER_CARD && activeCell && (
            <div dir="rtl" style={{
              position: 'absolute', top: 12, right: 12, zIndex: 4, width: 190, maxHeight: '50%', overflowY: 'auto',
              background: 'rgba(15,23,42,.95)', color: '#fff', borderRadius: 12, padding: '8px 10px',
              boxShadow: '0 12px 30px rgba(15,23,42,.28)', fontSize: 11,
            }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', gap: 10, fontWeight: 800, fontSize: 13, marginBottom: 2 }}>
                <span>{activeCell.name}</span><span style={{ direction: 'ltr', color: '#93c5fd' }}>{fmtVal(activeCell.total)}</span>
              </div>
              <div style={{ color: '#94a3b8', fontSize: 10, marginBottom: 4 }}>{activeCell.companies.length} شركات · {activeCell.companies.reduce((n, x) => n + x.reps.length, 0)} مندوب علمي</div>
              {activeCell.companies.map(co => (
                <div key={co.name} style={{ padding: '3px 0', borderTop: '1px solid rgba(148,163,184,.2)' }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', gap: 10, fontWeight: 700 }}>
                    <span>{co.name}</span><span style={{ direction: 'ltr' }}>{fmtVal(co.value)}</span>
                  </div>
                  {co.reps.map(r => (
                    <div key={r.id} style={{ display: 'flex', justifyContent: 'space-between', gap: 10, color: '#5eead4', fontSize: 10, paddingTop: 1 }}>
                      <span>• {r.name}</span><span style={{ direction: 'ltr' }}>{fmtVal(r.netValue)}</span>
                    </div>
                  ))}
                </div>
              ))}
              {activeCell.companies.length === 0 && <div style={{ color: '#94a3b8' }}>لا شركات بعد</div>}
            </div>
          )}

          {/* مفتاح */}
          {!bgOpen && <div style={{ position: 'relative', zIndex: 1, display: 'flex', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'center', gap: 14, fontSize: 11.5, color: '#64748b', marginTop: 6 }}>
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
              أقل <span style={{ display: 'inline-flex', borderRadius: 5, overflow: 'hidden' }}>{RAMP.map(c => <span key={c} style={{ width: 16, height: 9, background: c }} />)}</span> أعلى مبيعاً
            </span>
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
              <span style={{ width: 16, height: 16, borderRadius: '50%', background: '#0f172a', color: '#fff', fontSize: 9, display: 'inline-flex', alignItems: 'center', justifyContent: 'center', fontWeight: 700 }}>n</span> عدد الشركات
            </span>
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
              <span style={{ width: 16, height: 10, borderRadius: 3, background: 'repeating-linear-gradient(45deg,#f1f5f9 0 3px,#cbd5e1 3px 5px)' }} /> بغداد: اضغطها لعرض مناطقها
            </span>
          </div>}
        </div>

        {/* ── لوحة المحافظة المختارة ── */}
        <div style={{ background: '#fff', border: '1px solid #e2e8f0', borderRadius: 18, padding: 11, position: side ? 'sticky' : 'static', top: 12 }}>
          {bgOpen ? renderBaghdadPanel() : activeCell ? (
            <>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 10, marginBottom: 8 }}>
                <div>
                  <div style={{ fontSize: 10.5, color: '#64748b', fontWeight: 600 }}>المحافظة</div>
                  <div style={{ fontSize: 17, fontWeight: 900, color: '#0f172a', lineHeight: 1.2 }}>{activeCell.name}</div>
                </div>
                <div style={{ textAlign: 'left' }}>
                  <div style={{ fontSize: 11.5, color: '#64748b', fontWeight: 600 }}>صافي المبيع</div>
                  <div style={{ fontSize: 15, fontWeight: 900, color: activeCell.total < 0 ? '#be123c' : '#1f4fb4' }}>{fmtVal(activeCell.total)} <span style={{ fontSize: 12, color: '#64748b' }}>{currencyLabel}</span></div>
                </div>
              </div>
              <div style={{ display: 'flex', gap: 6, marginBottom: 8 }}>
                <span style={{ fontSize: 11, fontWeight: 700, background: '#eef3fd', color: '#1f4fb4', borderRadius: 999, padding: '4px 12px' }}>{activeCell.companies.length} شركات</span>
                <span style={{ fontSize: 12, fontWeight: 700, background: marketers ? '#fef3c7' : '#f3efff', color: marketers ? '#92400e' : '#6d28d9', borderRadius: 999, padding: '4px 12px' }}>{activeCell.companies.reduce((s, x) => s + x.reps.length, 0) + activeCell.marketers.length} {repWord}</span>
              </div>
              {hasCond && (
                <div style={{ border: '1px solid #a5f3fc', background: '#f0fdff', borderRadius: 10, padding: '7px 10px', marginBottom: 8 }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', gap: 8, marginBottom: 4 }}>
                    <span style={{ fontSize: 12, fontWeight: 800, color: '#0e7490' }}>اللكوديشن مقابل مبيع المحافظة</span>
                    {loadingCond && <span style={{ fontSize: 10.5, color: '#64748b' }}>جاري التحميل…</span>}
                  </div>
                  {condBar(activeCell.cond, activeCell.total, 'لكوديشن')}
                </div>
              )}
              {companyPanel(activeCell)}
            </>
          ) : (
            <div style={{ color: '#64748b', fontSize: 13, padding: 20, textAlign: 'center' }}>
              {loading ? 'جاري تحميل بيانات المحافظات…' : 'اضغط على محافظة في الخريطة لعرض شركاتها ومندوبيها ومبيعاتها.'}
            </div>
          )}
        </div>
      </div>}

      {view === 'map' && !bgOpen && unplacedNote}

      {/* ── اللكوديشن مقابل مبيع كل محافظة الكلي ── */}
      {view === 'map' && hasCond && !bgOpen && (() => {
        const rows = list.filter(c => c.total !== 0 || c.cond !== 0);
        const th = tableTh, td = tableTd, num = tableNum;
        return (
          <div style={{ marginTop: 14, background: '#fff', border: '1px solid #e2e8f0', borderRadius: 14, padding: 12 }}>
            <div style={{ display: 'flex', alignItems: 'baseline', gap: 10, flexWrap: 'wrap', marginBottom: 8 }}>
              <span style={{ fontSize: 14, fontWeight: 900, color: '#0f172a' }}>📊 اللكوديشن مقابل مبيع المحافظة الكلي</span>
              <span style={{ fontSize: 11.5, color: '#64748b' }}>{condTotalNote}</span>
            </div>
            {rows.length === 0 ? (
              <div style={{ color: '#94a3b8', fontSize: 13 }}>{loadingCond ? 'جاري تحميل اللكوديشن…' : 'لا مبيعات لكوديشن ولا مبيع محافظات في الفترة المختارة.'}</div>
            ) : (
              <div style={{ overflowX: 'auto' }}>
                <table style={{ borderCollapse: 'collapse', width: '100%', minWidth: 520 }}>
                  <thead>
                    <tr>
                      <th style={th}>المحافظة</th>
                      <th style={{ ...th, textAlign: 'left' }}>مبيع المحافظة الكلي ({currencyLabel})</th>
                      <th style={{ ...th, textAlign: 'left' }}>اللكوديشن ({currencyLabel})</th>
                      <th style={{ ...th, textAlign: 'left', minWidth: 160 }}>نسبة اللكوديشن من الكلي</th>
                    </tr>
                  </thead>
                  <tbody>
                    {rows.map(c => {
                      const p = pctOf(c.cond, c.total);
                      const on = sel && norm(sel) === norm(c.name);
                      return (
                        <tr key={c.name} onClick={() => setSel(c.name)} style={{ cursor: 'pointer', background: on ? '#f8fafc' : undefined }}>
                          <td style={{ ...td, fontWeight: on ? 900 : 700 }}>{c.name}</td>
                          <td style={num}>{c.total !== 0 ? fmtVal(c.total) : '—'}</td>
                          <td style={num}>{c.cond !== 0 ? fmtVal(c.cond) : '—'}</td>
                          {condPctCell(p, c.total > 0 && c.cond !== 0)}
                        </tr>
                      );
                    })}
                  </tbody>
                  <tfoot>
                    <tr>
                      <td style={{ ...td, fontWeight: 900, background: '#f1f5f9', borderTop: '1px solid #94a3b8' }}>المجموع</td>
                      <td style={{ ...num, fontWeight: 900, background: '#f1f5f9', borderTop: '1px solid #94a3b8' }}>{fmtVal(totals.value)}</td>
                      <td style={{ ...num, fontWeight: 900, background: '#f1f5f9', borderTop: '1px solid #94a3b8' }}>{fmtVal(totals.cond)}</td>
                      <td style={{ ...num, fontWeight: 900, background: '#f1f5f9', borderTop: '1px solid #94a3b8' }}>{pctTxt(pctOf(totals.cond, totals.value))}</td>
                    </tr>
                  </tfoot>
                </table>
              </div>
            )}
            {condOutsideNote}
          </div>
        );
      })()}
    </div>
  );
}
