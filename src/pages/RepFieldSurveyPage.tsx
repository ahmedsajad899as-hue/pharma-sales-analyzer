import { sendEngagementPing } from '../lib/engagementPing';
import { Fragment, lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import * as XLSX from 'xlsx';
import { useAuth, isMarketerUser } from '../context/AuthContext';
import RepFieldSurveyMap from '../components/RepFieldSurveyMap';
import RepSurveyCompareModal from '../components/RepSurveyCompareModal';
import RepSurveyConfirmations from '../components/RepSurveyConfirmations';
import SurveyAreaGroupModal from '../components/SurveyAreaGroupModal';
import SurveyAreaPlacesModal from '../components/SurveyAreaPlacesModal';
import SurveyMergeModal, { type MergeChoice } from '../components/SurveyMergeModal';
import { usePageBackHandler, usePopupBack } from '../hooks/useBackHandler';
import SearchPicker, { type PickOption } from '../components/SearchPicker';
import SurveyDuplicates, { type DupToast } from '../components/SurveyDuplicates';
import { pairId, type DupScan } from '../lib/surveyDuplicates';
import SurveyListRow, { SurveyDetail, type RowActions, type RowFlags } from '../components/SurveyListRow';
import { useIsMobile } from '../hooks/useIsMobile';
import SurveyAreaLinkModal, { type AreaCatalog, type AreaLink, type LinkBody } from '../components/SurveyAreaLinkModal';
import SurveyLocationPreview from '../components/SurveyLocationPreview';
import { areaKey, areaLevel, compareAreaNames, groupByLevel, LEVEL_MANY, LEVEL_ONE, type AreaLevel, type ProvinceGroup } from '../lib/areaTree';
import { fmtShortDate, fmtShortTime, mapsUrl, newestPlace, normName, reuseSame } from '../lib/surveyFormat';
import { findKnown, surveyNameKey } from '../lib/surveyKnown';
import { suggestScore } from '../lib/surveySuggest';
import { findNearNames } from '../lib/surveyDuplicates';
import SurveyGeoCheck from '../components/SurveyGeoCheck';
import SurveyDoctorInput from '../components/SurveyDoctorInput';
import {
  sendOrQueue, outboxList, outboxFlush, outboxRemove, outboxRetry, compressPhoto, uploadPhoto,
  type OutboxItem,
} from '../lib/surveyOutbox';

// ════════════════════════════════════════════════════════════════════════════
// سيرفي المندوب العلمي الميداني
// — المندوب: يسجّل أطباء وصيدليات منطقته، وموقع كل اسم إلزامي بدقة عالية.
// — مدير الشركة / قائد الفريق: يرى سجلات مندوبيه كاملة للاطلاع والتصدير.
// أرشيف توثيقي معزول: لا يرتبط بالمبيعات أو الزيارات، ولا يقرأ من السيرفي
// الرئيسي ولا يكتب فيه.
// ════════════════════════════════════════════════════════════════════════════

const RepSurveyTrack = lazy(() => import('../components/RepSurveyTrack'));

type Kind = 'doctor' | 'pharmacy';

export interface Entry {
  id: number;
  userId: number;
  repName: string | null;
  kind: Kind;
  name: string;
  specialty: string | null;
  className: string | null;
  areaName: string;
  notes: string | null;
  phone?: string | null;
  photoUrl?: string | null;
  // «مغلق / غير موجود / انتقل…» — يبقى السجل ولا يُحذف
  closedReason?: string | null;
  closedAt?: string | null;
  latitude: number;
  longitude: number;
  accuracy: number | null;
  locationAt?: string; // آخر تحديد أو تأكيد للموقع
  nearPharmacies: string[];
  pharmacyIds: number[];
  createdAt: string;
  editedAt: string | null;
  editedByName: string | null;
  // مندوبون أكّدوا هذا الاسم من الاقتراحات بدل إدخاله مكرراً
  confirmedByNames?: string[];
  confirmedByMe?: boolean;
  // أنجزه المستخدم الحالي اليوم (أكّده/أغلقه/عدّله/سجّله) — لـ«قائمة منطقتي»
  doneToday?: boolean;
  // المالك، أو زميل مكتب يشاركه نفس المنطقة، أو مدير فريقه — الخادم هو من يقرّر
  canEdit: boolean;
  // سجل مندوب سابق/زميل لم يؤكّده هذا المندوب بعد — لا يظهر في القائمة/الخريطة
  // والإحصاء، ويبقى للاقتراحات أثناء كتابة الاسم فقط
  hidden?: boolean;
}

interface RepOption { userId: number; name: string; company: string | null; province?: string | null; role?: string | null }
/** entryId: سجل موجود اختاره المستخدم من الاقتراحات */
interface NearbyRow { name: string; specialty: string; className: string; entryId?: number }
interface Coords { latitude: number; longitude: number; accuracy: number }
interface DupMatch { id: number; name: string; areaName: string; nearPharmacies: string[]; repName?: string | null; mine?: boolean; specialty?: string | null }
/** similar: أسماء قريبة لا مطابقة — سؤال قبل الإرسال */
interface DupState { similar?: boolean; kind: Kind; endpoint: string; body: Record<string, unknown>; matches: DupMatch[] }
interface Notice { kind: Kind; name: string; lines: string[]; confirmed?: boolean }

// دقة الموقع: ننتظر حتى تتحسن القراءة، ونرفض ما هو أسوأ من الحد
const TARGET_ACC_M = 15;
const WAIT_MS = 25000;
// بدون إنترنت يفقد الهاتف «المساعدة» (A-GPS) فيتأخر أول تثبيت للأقمار — ننتظر أطول
const OFFLINE_WAIT_MS = 60000;
const MAX_ACC_M = 50; // يطابق الحد في الخادم

const fmtDateTime = (iso: string) =>
  new Date(iso).toLocaleString('ar-IQ', {
    timeZone: 'Asia/Baghdad', year: 'numeric', month: 'short', day: 'numeric',
    hour: '2-digit', minute: '2-digit',
  });

const normArea = (s: string) => s.trim().replace(/\s+/g, ' ');

const EMPTY_FORM = { name: '', specialty: '', className: '', areaName: '', notes: '', phone: '' };
const CLOSE_REASONS = ['مغلق', 'غير موجود', 'انتقل لمكان آخر', 'أخرى'];
const QUEUED_LINE = '📴 لا يوجد إنترنت الآن — حُفظ على هاتفك وسيُرسل تلقائياً عند رجوع الإنترنت. لا تحذف بيانات المتصفح.';

// ── اقتراح الأسماء الموجودة أثناء الكتابة (الوضع المشترك) ─────────────────
const uniq = <T,>(l: T[]) => [...new Set(l)];
/** أثر الدمج على القائمة المعروضة قبل رد الخادم (يطابق mergeEntries هناك) */
function mergeLocal(list: Entry[], c: MergeChoice): Entry[] {
  const ids = new Set(c.ids), rows = list.filter(e => ids.has(e.id));
  const keep = rows.find(r => r.id === c.keepId) ?? rows[0], place = rows.find(r => r.id === c.locationId) ?? keep;
  const ordered = [keep, ...rows.filter(r => r !== keep)];
  const first = <K extends keyof Entry>(k: K) => (ordered.find(r => r[k])?.[k] ?? keep[k]) as Entry[K];
  const keys = new Set(rows.map(r => normName(r.name)));
  const merged: Entry = {
    ...keep, name: c.name, areaName: c.areaName, specialty: c.specialty ?? first('specialty'), className: first('className'),
    latitude: place.latitude, longitude: place.longitude, accuracy: place.accuracy, locationAt: place.locationAt,
    notes: uniq(ordered.map(r => r.notes?.trim()).filter(Boolean)).join(' · ') || null, phone: first('phone'), photoUrl: first('photoUrl'),
    ...(rows.some(r => !r.closedReason) ? { closedReason: null, closedAt: null } : {}),
    nearPharmacies: [...new Map(ordered.flatMap(r => r.nearPharmacies).reverse().map(p => [normName(p), p])).values()].reverse(), pharmacyIds: uniq(ordered.flatMap(r => r.pharmacyIds)),
    confirmedByNames: uniq([...ordered.flatMap(r => r.confirmedByNames ?? []), ...ordered.filter(r => r.userId !== keep.userId).map(r => r.repName ?? '—')]),
    editedAt: new Date().toISOString(),
  };
  return list.flatMap(x => {
    if (x.id === keep.id) return [merged];
    if (ids.has(x.id)) return [];
    if (keep.kind !== 'pharmacy' || !x.pharmacyIds.some(id => ids.has(id))) return [x];
    return [{ ...x, pharmacyIds: uniq(x.pharmacyIds.map(id => (ids.has(id) ? keep.id : id))), nearPharmacies: uniq(x.nearPharmacies.map(p => (keys.has(normName(p)) ? c.name : p))) }];
  });
}
const SUGGEST_MAX = 5;

// الكلاس: خيارات ثابتة فقط. الاختصاص: اختيار من القائمة الموحّدة فقط (تأتي من
// الخادم — server/lib/doctorSpecialties.js) فلا يُكتب نفس الاختصاص بصيغ مختلفة.
const CLASS_OPTIONS = ['A', 'B', 'C'];
interface SpecialtyGroup { group: string; items: string[] }
// كلمات دارجة يُعثر بها على الاختصاص عند البحث، والمحفوظ دائماً اسم القائمة
const SPECIALTY_HINTS: Record<string, string> = {
  'كسور ومفاصل': 'عظام', 'جراحة المسالك البولية': 'مجاري بولية', 'أمراض الكلى': 'كلية', 'صدرية وتنفسية': 'ربو',
  'غدد صماء وسكري': 'سكر', 'جهاز هضمي وكبد': 'معدة، ناظور', 'نسائية وتوليد': 'نساء، ولادة', 'أنف وأذن وحنجرة': 'ENT',
  'جراحة أعصاب وعمود فقري': 'فقرات، ديسك', 'أشعة وسونار': 'رنين، مفراس', 'تحليلات مرضية': 'مختبر', 'طب عام': 'ممارس عام',
};

// تذكّر المنطقة الأخيرة لمدة 4 ساعات من آخر اختيار لها (تفضيل على هذا المتصفح فقط)
const AREA_MEMORY_KEY = 'rfs-remembered-area';
const AREA_MEMORY_MS = 4 * 60 * 60 * 1000;

// المفتاح لكل حساب: الجهاز قد يُستعمل لأكثر من حساب، فلا تظهر منطقة حساب آخر
// (مندوب ديالى رأى «العمارة» من حساب آخر على نفس الهاتف — 2026-12-23)
const areaMemoryKey = (userId?: number | null) => `${AREA_MEMORY_KEY}:${userId ?? 0}`;

// تاريخ اليوم بتوقيت بغداد (YYYY-MM-DD)
function baghdadDay(d: string | Date): string {
  return new Date(d).toLocaleDateString('en-CA', { timeZone: 'Asia/Baghdad' });
}

function readRememberedArea(userId?: number | null): string {
  const key = areaMemoryKey(userId);
  try {
    window.localStorage.removeItem(AREA_MEMORY_KEY); // المفتاح القديم المشترك بين الحسابات
    const raw = window.localStorage.getItem(key);
    if (!raw) return '';
    const { area, savedAt } = JSON.parse(raw);
    if (typeof area === 'string' && area && Date.now() - Number(savedAt) < AREA_MEMORY_MS) return area;
    window.localStorage.removeItem(key);
  } catch { /* وضع خاص أو تخزين معطّل */ }
  return '';
}

function rememberAreaFor(userId: number | null | undefined, area: string) {
  const clean = area.trim();
  if (!clean) return;
  try {
    window.localStorage.setItem(areaMemoryKey(userId), JSON.stringify({ area: clean, savedAt: Date.now() }));
  } catch { /* وضع خاص أو تخزين معطّل */ }
}

// آيفون/آيباد (آيباد الحديث يعرّف نفسه Macintosh لكن يملك شاشة لمس)
const IS_IOS = typeof navigator !== 'undefined' && (
  /iPad|iPhone|iPod/.test(navigator.userAgent)
  || (navigator.platform === 'MacIntel' && (navigator as any).maxTouchPoints > 1)
);
// متصفحات داخل التطبيقات (واتساب/تلغرام/انستغرام/فيسبوك) — على iOS كثيراً ما تمنع الموقع
const IN_APP_BROWSER = typeof navigator !== 'undefined'
  && /FBAN|FBAV|Instagram|Line\/|Telegram|WhatsApp|Snapchat|TikTok|; wv\)/i.test(navigator.userAgent);
const IS_IOS_CHROME = typeof navigator !== 'undefined' && /CriOS/.test(navigator.userAgent);
// مفتوح كتطبيق من أيقونة الشاشة الرئيسية (لا داخل Safari)
const IS_STANDALONE = typeof window !== 'undefined' && (
  (navigator as any).standalone === true || !!window.matchMedia?.('(display-mode: standalone)').matches
);

// detail: نص الخطأ الخام من المتصفح — يُعرض صغيراً لتشخيص الحالة من صورة الشاشة
function permissionDeniedMessage(detail?: string): string {
  const tail = detail ? `\n(تفاصيل: ${detail})` : '';
  if (!IS_IOS) return 'تم رفض إذن الموقع. فعّله من إعدادات المتصفح ثم أعد المحاولة.' + tail;
  // تطبيق مضاف للشاشة الرئيسية: له مخزن أذونات خاص به، والرفض يبقى محفوظاً فيه ولا
  // تغيّره إعدادات Safari ولا إعدادات الآيفون (ثبت من سجل geo-diag 12-05: standalone + perm=denied).
  // الحل الوحيد: حذف الأيقونة وإعادة إضافتها، أو فتح الموقع من Safari.
  if (IS_STANDALONE) {
    return [
      'أنت تفتح الموقع من أيقونة على الشاشة الرئيسية، وهذه الأيقونة حفظت «رفض الموقع» من مرة سابقة — إعدادات Safari والآيفون لا تغيّرها.',
      'الحل:',
      '1) اضغط مطولاً على أيقونة Ordine في الشاشة الرئيسية ← «حذف الإشارة المرجعية/حذف التطبيق».',
      '2) افتح Safari واكتب ordinesales.xyz وسجّل الدخول.',
      '3) (اختياري) زر المشاركة ⬆️ ← «إضافة إلى الشاشة الرئيسية».',
      '4) اضغط «تحديد الموقع» وعندما يسألك عن الموقع اختر «السماح».',
      'أو ببساطة: استعمل الموقع من Safari مباشرة بدل الأيقونة.',
    ].join('\n') + tail;
  }
  // إذا كان «مواقع Safari» على «أبداً» في خدمات الموقع، يرفض النظام فوراً دون أن
  // يسأل — حتى لو كان إذن الموقع داخل إعدادات Safari «السماح». هذا هو السبب الأشيع.
  const app = IS_IOS_CHROME ? 'Chrome' : '«مواقع Safari»';
  const lines = ['نظام الآيفون منع الموقع عن المتصفح (إعداد Safari وحده لا يكفي):'];
  if (IN_APP_BROWSER) lines.push('• افتح الرابط في Safari مباشرة (لا من داخل واتساب/تلغرام).');
  lines.push('1) الإعدادات ← الخصوصية والأمان ← خدمات الموقع: مفعّلة.');
  lines.push(`2) في نفس الصفحة انزل للأسفل واضغط ${app} ← اختر «أثناء استخدام التطبيق» (وليس «أبداً») وفعّل «الموقع الدقيق».`);
  lines.push('3) إذا كان الخيار رمادياً لا يتغير: الإعدادات ← مدة استخدام الجهاز ← قيود المحتوى والخصوصية ← خدمات الموقع ← «السماح بالتغييرات».');
  lines.push('4) أغلق Safari كلياً (اسحبه من التطبيقات المفتوحة) ثم افتح الموقع واضغط «تحديد الموقع».');
  return lines.join('\n') + tail;
}

function lowAccuracyHint(): string {
  return IS_IOS ? '\nعلى الآيفون: تأكد من تفعيل «الموقع الدقيق» لـ Safari في الإعدادات ← الخصوصية والأمان ← خدمات الموقع.' : '';
}

// قراءة واحدة عبر getCurrentPosition — احتياط عند فشل watchPosition (سلوك WebKit
// على بعض إصدارات iOS يرجع رفضاً لـwatchPosition بينما يقبل الطلب المفرد ويُظهر نافذة الإذن)
function singleShot(): Promise<GeolocationPosition> {
  return new Promise((resolve, reject) => {
    navigator.geolocation.getCurrentPosition(resolve, reject, {
      enableHighAccuracy: true, maximumAge: 0, timeout: 20000,
    });
  });
}

// تشخيص: يرسل تفاصيل الرفض للخادم (سجل PM2 «[geo-diag]») — لا يؤثر على المستخدم.
// WebKit يرفض الموقع (code 1) أيضاً حين تحمل الصفحة محتوى http مختلطاً، أو داخل iframe،
// أو حين لا تكون الصفحة نشطة — لذلك نسجّل هذه الإشارات.
async function reportGeoFailure(stage: string, err: any, ms: number) {
  try {
    let perm = 'n/a';
    try { perm = (await (navigator as any).permissions?.query({ name: 'geolocation' }))?.state ?? 'n/a'; } catch (e: any) { perm = 'err:' + (e?.message || e); }
    const httpRes = (performance.getEntriesByType?.('resource') || [])
      .map((r: any) => r.name as string).filter(n => n.startsWith('http:')).slice(0, 10);
    const body = {
      stage, code: err?.code, message: String(err?.raw ?? err?.message ?? ''), ms,
      ua: navigator.userAgent, secure: window.isSecureContext, href: location.href,
      standalone: (navigator as any).standalone === true || window.matchMedia?.('(display-mode: standalone)').matches,
      iframe: window.top !== window, visible: document.visibilityState, focus: document.hasFocus(),
      perm, httpRes,
    };
    await fetch('/api/diag/geo', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  } catch { /* تشخيص فقط */ }
}

/** التقاط الموقع + إبلاغ «سجل الدخول» بالنتيجة: من تعطّل عنده ومتى تصلّح. */
async function captureBestLocation(onLive: (acc: number) => void, target = TARGET_ACC_M): Promise<Coords> {
  try {
    const c = await readBestLocation(onLive, target);
    sendEngagementPing('geo_ok', 'rep-field-survey');
    return c;
  } catch (e: any) {
    sendEngagementPing('geo_fail', 'rep-field-survey', undefined, e?.geo ?? 'timeout');
    throw e;
  }
}
const geoError = (message: string, geo: string) => Object.assign(new Error(message), { geo });

// قراءة متواصلة للموقع حتى تبلغ الدقة الهدف (أو تنتهي المهلة فنأخذ الأفضل)
function readBestLocation(onLive: (acc: number) => void, target = TARGET_ACC_M): Promise<Coords> {
  const t0 = Date.now();
  return captureWatch(onLive, target).catch(async (e: any) => {
    void reportGeoFailure('watch', e, Date.now() - t0);
    if (e?.code !== 1) throw e;
    // رفض الإذن: نجرّب طلباً مفرداً مرة واحدة قبل إظهار التعليمات
    try {
      const p = await singleShot();
      onLive(p.coords.accuracy);
      if (p.coords.accuracy > MAX_ACC_M) {
        // الإذن صار ممنوحاً — نعيد القراءة المتواصلة لتحسين الدقة
        return await captureWatch(onLive, target);
      }
      return { latitude: p.coords.latitude, longitude: p.coords.longitude, accuracy: p.coords.accuracy };
    } catch (e2: any) {
      if (e2 instanceof Error && !(e2 as any).code) throw e2;
      void reportGeoFailure('single', e2, Date.now() - t0);
      if (e2?.code === 1) throw geoError(permissionDeniedMessage(e2.message), 'denied');
      throw new Error('تعذّر تحديد الموقع. تأكد من تفعيل GPS وحاول في مكان مفتوح.' + lowAccuracyHint());
    }
  });
}

function captureWatch(onLive: (acc: number) => void, target: number): Promise<Coords> {
  return new Promise((resolve, reject) => {
    if (!navigator.geolocation) {
      reject(geoError('المتصفح لا يدعم تحديد الموقع.', 'unsupported'));
      return;
    }
    let best: GeolocationPosition | null = null;
    let watchId: number | null = null;
    let timer: number | undefined;
    let finished = false;

    const stop = () => {
      finished = true;
      if (watchId !== null) navigator.geolocation.clearWatch(watchId);
      if (timer !== undefined) window.clearTimeout(timer);
    };
    const finish = () => {
      if (finished) return;
      stop();
      if (!best) {
        reject(new Error('تعذّر تحديد الموقع. تأكد من تفعيل GPS وحاول في مكان مفتوح.'));
        return;
      }
      const acc = best.coords.accuracy;
      if (acc > MAX_ACC_M) {
        reject(geoError(`الدقة الحالية ±${Math.round(acc)} م غير كافية. اخرج إلى مكان مفتوح أو استخدم الهاتف مع GPS ثم أعد المحاولة.` + lowAccuracyHint(), 'accuracy'));
        return;
      }
      resolve({ latitude: best.coords.latitude, longitude: best.coords.longitude, accuracy: acc });
    };

    watchId = navigator.geolocation.watchPosition(
      p => {
        if (finished) return;
        onLive(p.coords.accuracy);
        if (!best || p.coords.accuracy < best.coords.accuracy) best = p;
        if (p.coords.accuracy <= target) finish();
      },
      err => {
        if (finished) return;
        if (err.code === 1) {
          stop();
          // نمرّر الرمز ليجرّب المستدعي طلباً مفرداً قبل إظهار التعليمات
          reject(Object.assign(new Error(permissionDeniedMessage(err.message)), { code: 1, raw: err.message }));
        }
        // أخطاء مؤقتة (إشارة ضعيفة): ننتظر قراءة أخرى حتى المهلة
      },
      { enableHighAccuracy: true, maximumAge: 0, timeout: navigator.onLine ? WAIT_MS : OFFLINE_WAIT_MS },
    );
    timer = window.setTimeout(finish, navigator.onLine ? WAIT_MS : OFFLINE_WAIT_MS);
  });
}

// حقل قائمة صيدليات: كل ما يُكتب في الحقل هو الاسم مباشرة — لا حاجة لضغط زر
// لتثبيته. "+ إضافة" يفتح حقلاً إضافياً لصيدلية ثانية، لا يُستخدم لتأكيد الأولى.
// listId: اقتراحات بأسماء الصيدليات المسجَّلة فعلاً — تمنع كتابة اسم قريب
// (خطأ إملائي بسيط) يُنشئ سجلاً مكرراً بدل الربط بالصيدلية الموجودة.
/** خيارات محافظة واحدة في خانة البحث: اسمها، مناطق المركز، ثم الأقضية، ثم النواحي. */
function provinceOptions<T>(g: ProvinceGroup<T>, opt: (x: T) => PickOption): PickOption[] {
  const rows = (level: AreaLevel) => g[level].map((x): PickOption => ({ ...opt(x), sub: true, hint: level === 'center' ? g.province : `${g.province}، ${LEVEL_ONE[level]}` }));
  const titled = (level: AreaLevel): PickOption[] => (g[level].length ? [{ value: `heading:${g.province}:${level}`, label: LEVEL_MANY[level], heading: true }, ...rows(level)] : []);
  return [
    g.main ? { ...opt(g.main), main: true } : { value: `heading:${g.province}`, label: g.province, heading: true },
    ...rows('center'), ...titled('qada'), ...titled('nahiya'),
  ];
}

interface KnownPharmacy { name: string; area: string }

/** حقل صيدلية قريبة: يقترح المسجَّل أثناء الكتابة (منطقة الطبيب أولاً) كي لا تتكرر الصيدلية بصيغة أخرى. */
function PharmacyInput({ value, onChange, placeholder, known, area, autoFocus }: { value: string; onChange: (v: string) => void; placeholder: string; known: KnownPharmacy[]; area: string; autoFocus?: boolean }) {
  const [open, setOpen] = useState(false);
  const [at, setAt] = useState(-1);
  const q = normName(value);
  const found = useMemo(() => {
    if (!open || q.length < 2) return [];
    const a = areaKey(area);
    const best = new Map<string, { p: KnownPharmacy; sc: number }>();
    for (const p of known) {
      const k = normName(p.name);
      const base = suggestScore(q, k);
      if (!base) continue;
      const sc = base + (a && areaKey(p.area) === a ? 10 : 0);
      if (sc > (best.get(k)?.sc ?? 0)) best.set(k, { p, sc });
    }
    return [...best.values()].sort((x, y) => y.sc - x.sc).slice(0, 8).map(x => x.p);
  }, [open, q, known, area]);
  const exact = useMemo(() => (q ? known.find(p => p.name === value.trim()) ?? known.find(p => normName(p.name) === q) : undefined), [q, value, known]);
  const pick = (name: string) => { onChange(name); setOpen(false); setAt(-1); };
  const input = useRef<HTMLInputElement>(null);
  usePopupBack(found.length > 0, () => { setOpen(false); input.current?.blur(); }, input);
  return (
    <div className="spick">
      <input ref={input} className="form-input rfs-near-input" autoFocus={autoFocus} aria-label={placeholder} role="combobox" aria-expanded={found.length > 0} aria-autocomplete="list" autoComplete="off" placeholder={placeholder} value={value}
        onChange={e => { onChange(e.target.value); setOpen(true); setAt(-1); }}
        onFocus={() => setOpen(true)}
        // نفس الاسم بفرق «صيدلية/ال/ة» يُحفظ بالصيغة المسجَّلة
        onBlur={() => { setOpen(false); setAt(-1); if (exact && exact.name !== value) onChange(exact.name); }}
        onKeyDown={e => {
          if (!found.length) return;
          if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); setAt(i => Math.max(0, Math.min(found.length - 1, i + (e.key === 'ArrowDown' ? 1 : -1)))); }
          else if (e.key === 'Enter' && found[at]) { e.preventDefault(); pick(found[at].name); }
          else if (e.key === 'Escape') { e.stopPropagation(); setOpen(false); }
        }} />
      {found.length > 0 && (
        <div className="spick-list" role="listbox" aria-label="صيدليات مسجَّلة" onMouseDown={e => e.preventDefault()}>
          <div className="spick-group" role="presentation">مسجَّلة سابقاً، اختر منها إن كانت هي</div>
          {found.map((p, i) => (
            <div key={p.name} role="option" aria-selected={i === at} className="spick-row" onClick={() => pick(p.name)} onMouseMove={() => { if (i !== at) setAt(i); }}>
              <span>{p.name}</span><small>{p.area}</small>
            </div>
          ))}
        </div>
      )}
      {q.length >= 2 && !open && !exact && <div className="rfs-muted">غير مسجَّلة سابقاً، ستُضاف كصيدلية جديدة.</div>}
    </div>
  );
}

function PharmacyFields({ value, onChange, placeholder, known, area }: { value: string[]; onChange: (v: string[]) => void; placeholder: string; known: KnownPharmacy[]; area: string }) {
  const rows = value.length ? value : [''];
  const update = (i: number, v: string) => onChange(rows.map((x, j) => (j === i ? v : x)));
  const remove = (i: number) => onChange(rows.filter((_, j) => j !== i));
  const [added, setAdded] = useState(-1); // الخانة المضافة الآن يُفتح فيها المؤشر
  return (
    <div className="rfs-pharmacy-fields">
      {rows.map((v, i) => (
        <div className="input-row" key={i}>
          <PharmacyInput placeholder={placeholder} value={v} onChange={n => update(i, n)} known={known} area={area} autoFocus={i === added} />
          {i === 0 && (
            <button type="button" className="btn btn--secondary btn--sm rfs-near-add" title="إضافة صيدلية أخرى" onClick={() => { setAdded(rows.length); onChange([...rows, '']); }}>+ صيدلية أخرى</button>
          )}
          {i > 0 && (
            <button type="button" className="btn btn--secondary btn--sm rfs-near-del" title="حذف" onClick={() => remove(i)}>✕</button>
          )}
        </div>
      ))}
    </div>
  );
}

function describeSave(kind: Kind, data: any): string[] {
  if (kind === 'doctor') {
    const lines: string[] = [];
    if (data.merged) lines.push('أُضيفت الصيدليات إلى الطبيب الموجود — بقي طبيباً واحداً.');
    if (data.pharmaciesCreated) lines.push(`أُنشئت ${data.pharmaciesCreated} صيدلية جديدة في الأرشيف وربطت بهذا الطبيب.`);
    return lines;
  }
  const lines: string[] = [data.nearbyCount ? `مع ${data.nearbyCount} طبيب قريب.` : 'بدون أطباء قريبين.'];
  if (data.nearby?.linkedOwn) lines.push(`ربط ${data.nearby.linkedOwn} من أطبائك المسجَّلين سابقاً بهذه الصيدلية.`);
  if (data.nearby?.linkedPeer) lines.push(`${data.nearby.linkedPeer} طبيب سجّله زملاؤك سابقاً: رُبط بهذه الصيدلية بدل تكراره.`);
  return lines;
}

export default function RepFieldSurveyPage() {
  const { user, token, hasFeature } = useAuth();
  // «قائمة منطقتي» مخفية حتى يفعّلها السوبر أدمن (المميزات ← سيرفي المندوب)
  const checklistOn = hasFeature('rep_field_survey_checklist');
  const trackOn = user?.role === 'office_employee' && hasFeature('rep_survey_track');
  const isRep = user?.role === 'scientific_rep';
  const rememberArea = (area: string) => rememberAreaFor(user?.id, area);
  // المسوّق: سيرفي الصيدليات فقط — سجلات الأطباء لا تصل للشاشة أصلاً (تصفية عند التحميل)
  const isMarketer = isMarketerUser(user);
  // التيم ليدر يسجّل بنفسه كالمندوب (نفس النموذج والترتيب) ويرى سجلات فريقه أيضاً
  const canRecord = isRep || user?.role === 'team_leader';
  // التصدير محجوب عن المندوب العلمي وقائد الفريق — للإدارة فقط
  const canExport = user?.role !== 'scientific_rep' && user?.role !== 'team_leader';
  const H = useCallback(() => ({ Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }), [token]);

  // ── بيانات ─────────────────────────────────────────────────────────────
  const [entries, setEntries]     = useState<Entry[]>([]);
  // ما يُعرض فعلاً (القائمة/الخريطة/الإحصاء) — entries الكاملة تبقى للاقتراحات
  const shown = useMemo(() => entries.filter(e => !e.hidden), [entries]);
  const [reps, setReps]           = useState<RepOption[]>([]);
  const [loading, setLoading]     = useState(true);
  const [loadError, setLoadError] = useState('');
  const [repFilter, setRepFilter] = useState<number | ''>('');
  // تقسيم فلتر المندوبين: حسب الشركة الرئيسية أو حسب المحافظة/بغداد
  const [groupBy, setGroupBy] = useState<'company' | 'province'>('company');
  const [groupFilter, setGroupFilter] = useState('');
  // منطقة مختارة من الخانة نفسها (في «حسب المحافظة والمنطقة»)
  const [areaFilter, setAreaFilter] = useState<{ key: string; name: string } | null>(null);
  const [kindFilter, setKindFilter] = useState<'all' | Kind>('all');
  const [viewMode, setViewMode] = useState<'list' | 'map' | 'track'>('list');
  const [search, setSearch]       = useState('');
  // وضع السيرفي للمندوب (من الخادم): مشترك = يرى الزملاء + اقتراحات، مستقل = من الصفر
  const [mode, setMode]           = useState<'shared' | 'independent'>('shared');
  // حملة السيرفي الشامل الجارية (يحددها السوبر أدمن) — «المنجز» يُحسب من بدايتها
  const [campaign, setCampaign]   = useState<{ name: string; startsAt: string; endsAt: string } | null>(null);
  const [specialtyGroups, setSpecialtyGroups] = useState<SpecialtyGroup[]>([]);
  // اسم المنطقة كما في السجل → مكانه في مناطق التطبيق (المحافظة والمنطقة الرئيسية)
  const [areaLinks, setAreaLinks] = useState<Record<string, AreaLink>>({});
  const [areaGrouping, setAreaGrouping] = useState<{ can: boolean; seeds: { parents: string[]; children: string[] }[] }>({ can: false, seeds: [] });
  const [compareOpen, setCompareOpen] = useState(false);
  // «السيرفي» أو «التأكيدات» (كل من أكّد اسماً موجوداً + مراجعة التعديلات)
  const [pageTab, setPageTab] = useState<'survey' | 'similar' | 'confirmations'>('survey');

  // تعديلات الأسماء والدمج تظهر فوراً وتُحفظ بالتتابع في الخلفية
  const saveChain = useRef<Promise<unknown>>(Promise.resolve());
  const [queued, setQueued] = useState(0);
  // full = أول فتح أو تغيير الفلتر؛ وإلا تبقى القائمة معروضة (ومكان المستخدم فيها) حتى يصل الجديد
  const load = useCallback(async (full: unknown = false) => {
    if (full === true) setLoading(true);
    setLoadError('');
    try {
      await saveChain.current;
      const qs = repFilter ? `?repUserId=${repFilter}` : '';
      const r = await fetch(`/api/rep-field-survey/entries${qs}`, { headers: H() });
      const j = await r.json();
      if (!r.ok || !j.success) throw new Error(j.message || 'تعذّر تحميل السيرفي');
      setEntries(isMarketer ? j.data.entries.filter((e: Entry) => e.kind === 'pharmacy') : j.data.entries);
      setReps(j.data.reps);
      setMode(j.data.mode === 'independent' ? 'independent' : 'shared');
      if (Array.isArray(j.data.specialtyGroups)) setSpecialtyGroups(j.data.specialtyGroups);
      setAreaLinks(j.data.areaLinks ?? {});
      setAreaGrouping({ can: !!j.data.canGroupAreas, seeds: j.data.areaSeeds ?? [] });
      setCampaign(j.data.campaign ?? null);
    } catch (e: any) {
      setLoadError(e.message);
    } finally {
      setLoading(false);
    }
  }, [H, repFilter, isMarketer]);

  useEffect(() => { load(true); }, [load]);

  // «الأسماء المتشابهة» تجلب الجديد كل دقيقتين، ونموذج المندوب حين يكتب اسماً سجّله غيره بعد فتح الصفحة: ما لم يتغيّر يبقى كما هو، ولا يُمسّ ما عدّله المستخدم أثناء الجلب
  const entriesNow = useRef(entries);
  entriesNow.current = entries;
  const refreshQuietly = useCallback(async () => {
    await saveChain.current;
    const before = entriesNow.current, chain = saveChain.current;
    const r = await fetch(`/api/rep-field-survey/entries${repFilter ? `?repUserId=${repFilter}` : ''}`, { headers: H() });
    const j = await r.json().catch(() => ({}));
    if (!r.ok || !j.success) throw new Error(j.message || 'لم يصل رد من الخادم');
    const fresh = reuseSame(before, isMarketer ? j.data.entries.filter((e: Entry) => e.kind === 'pharmacy') : j.data.entries as Entry[]);
    if (entriesNow.current !== before || saveChain.current !== chain) return fresh;
    setEntries(fresh);
    setAreaLinks(old => (JSON.stringify(old) === JSON.stringify(j.data.areaLinks ?? {}) ? old : j.data.areaLinks ?? {}));
    return fresh;
  }, [H, repFilter, isMarketer]);

  // ── حذف سجل — لمدير الشركة فقط (الخادم يتحقق أيضاً أن السجل لمندوب من فريقه) ──
  const canDelete = user?.role === 'company_manager';
  const [deletingId, setDeletingId] = useState<number | null>(null);
  const deleteEntry = async (e: Entry) => {
    const label = e.kind === 'doctor' ? 'الطبيب' : 'الصيدلية';
    if (!window.confirm(`حذف ${label} «${e.name}» من السيرفي نهائياً؟`)) return;
    setDeletingId(e.id);
    try {
      const r = await fetch(`/api/rep-field-survey/entries/${e.id}`, { method: 'DELETE', headers: H() });
      const j = await r.json();
      if (!r.ok || !j.success) throw new Error(j.message || 'تعذّر حذف السجل');
      setEntries(prev => prev.filter(x => x.id !== e.id));
    } catch (err: any) {
      window.alert(err.message);
    } finally {
      setDeletingId(null);
    }
  };

  // مناطق المندوب المعيّنة — اقتراحات لحقل المنطقة لتوحيد الأسماء
  const [areaOptions, setAreaOptions] = useState<string[]>([]);
  // المدير ليست له "مناطقي" — يُقترح عليه من مناطق سجلات فريقه الموجودة
  const areaSuggestions = useMemo(
    () => (isRep ? areaOptions : [...new Set([...areaOptions, ...entries.map(e => e.areaName.trim())].filter(Boolean))].sort((a, b) => a.localeCompare(b, 'ar'))),
    [isRep, areaOptions, entries],
  );
  // المندوب العلمي: المنطقة اختيار لا كتابة (طلب المستخدم 2026-12-21) — مناطقه المعيّنة +
  // مناطق «للسيرفي فقط» أضافها بزر «🗺️ منطقة أخرى» (لا تعيين ولا مبيعات).
  const [myAreas, setMyAreas] = useState<{ assigned: string[]; extra: string[]; parents?: Record<string, string>; places?: Record<string, { province: string; level: AreaLevel | null }>; all: { name: string; province: string | null; mine: boolean }[]; provinceRep?: boolean } | null>(null);
  // مندوب محافظة (غير بغداد): لا «منطقة أخرى» ولا «التأكيدات» حالياً (طلب المستخدم 2026-12-23)
  const provinceRep = isRep && !!myAreas?.provinceRep;
  // خانة المنطقة اختيار لا كتابة: المندوب العلمي، وتيم ليدر المحافظات (طلب المستخدم 2026-12-23)
  const areaPickOnly = isRep || (user?.role === 'team_leader' && !!myAreas?.provinceRep);
  const [otherAreaOpen, setOtherAreaOpen] = useState(false);
  const [otherAreaQ, setOtherAreaQ] = useState('');
  const [otherAreaBusy, setOtherAreaBusy] = useState(false);
  useEffect(() => {
    if (!canRecord) return; // المندوب + التيم ليدر (ليدر المحافظة يختار من مناطقه أيضاً)
    fetch('/api/rep-field-survey/areas/mine', { headers: H() })
      .then(r => r.json())
      .then(j => { if (j?.data) setMyAreas(j.data); })
      .catch(() => {});
  }, [canRecord, H]);
  const repAreaList = useMemo(() => (myAreas ? [...new Set([...myAreas.assigned, ...myAreas.extra])] : null), [myAreas]);
  // منطقة محفوظة ليست من مناطق المندوب (من حساب آخر أو أُزيلت عنه) لا تبقى في الخانة
  useEffect(() => {
    if (!repAreaList || !areaPickOnly) return;
    setForm(f => (f.areaName && !repAreaList.includes(f.areaName)
      ? { ...f, areaName: repAreaList.length === 1 ? repAreaList[0] : '' }
      : f));
  }, [repAreaList, areaPickOnly]);
  // المحافظات: اسمها ثم مناطق المركز ثم الأقضية ثم النواحي (طلب المستخدم 2026-12-28).
  // بغداد: كل رئيسية وتحتها فرعياتها، ثم المناطق المفردة. ثم «للسيرفي فقط»
  const repAreaOptions = useMemo<PickOption[]>(() => {
    if (!myAreas) return [];
    const parents = myAreas.parents ?? {};
    const { rest: assigned, provinces } = groupByLevel(myAreas.assigned, a => ({ name: a, ...myAreas.places?.[a] }));
    const byKey = new Map(assigned.map(a => [areaKey(a), a]));
    const kids = new Map<string, { name: string; list: string[] }>();
    for (const a of assigned) {
      const p = parents[a];
      if (!p || areaKey(p) === areaKey(a)) continue;
      const g = kids.get(areaKey(p)) ?? { name: byKey.get(areaKey(p)) ?? p, list: [] };
      g.list.push(a);
      kids.set(areaKey(p), g);
    }
    const nested = new Set([...kids.values()].flatMap(g => g.list));
    return [
      ...provinces.flatMap(g => provinceOptions(g, a => ({ value: a, label: a }))),
      ...[...kids.entries()].sort((a, b) => compareAreaNames(a[1].name, b[1].name)).flatMap(([k, g]): PickOption[] => [
        // رئيسية ليست من مناطقه: عنوان فقط
        byKey.has(k) ? { value: g.name, label: g.name, main: true } : { value: `heading:${k}`, label: g.name, heading: true },
        ...g.list.sort(compareAreaNames).map(a => ({ value: a, label: a, hint: g.name, sub: true })),
      ]),
      ...assigned.filter(a => !nested.has(a) && !kids.has(areaKey(a))).sort(compareAreaNames).map(a => ({ value: a, label: a })),
      ...myAreas.extra.map(a => ({ value: a, label: `${a} 🗺️`, group: 'للسيرفي فقط' })),
    ];
  }, [myAreas]);
  const repAreaSelect = (value: string, onChange: (v: string) => void) => {
    const list = repAreaList ?? [];
    const has = !value || list.includes(value);
    const main = myAreas?.parents?.[value];
    const shownName = main && areaKey(main) !== areaKey(value) ? `${main} / ${value}` : value; // يُحفظ اسم الفرعية وحده
    return (
      <div className="rfs-area-field">
        <SearchPicker label="المنطقة" options={repAreaOptions} value={value} valueLabel={has ? shownName : `${value} (ليست من مناطقك)`}
          blank allLabel="" placeholder="اكتب للبحث" onChange={onChange} />
        {isRep && !provinceRep && <button type="button" className="btn btn--secondary btn--sm" title="اختيار منطقة ليست معيّنة لك — للسيرفي فقط" onClick={() => setOtherAreaOpen(true)}>🗺️</button>}
      </div>
    );
  };
  const addOtherArea = async (name: string) => {
    setOtherAreaBusy(true);
    try {
      const r = await fetch('/api/rep-field-survey/areas/extra', { method: 'POST', headers: H(), body: JSON.stringify({ name }) });
      const j = await r.json();
      if (!r.ok || !j.success) throw new Error(j.message || 'تعذّرت الإضافة');
      setMyAreas(j.data);
      setForm(f => ({ ...f, areaName: name }));
      setOtherAreaOpen(false); setOtherAreaQ('');
      load(); // أسماء الزملاء في المنطقة الجديدة تظهر الآن قبل إضافة اسم جديد
    } catch (e: any) { window.alert(e.message); } finally { setOtherAreaBusy(false); }
  };
  const removeOtherArea = async (name: string) => {
    if (!window.confirm(`إزالة «${name}» من مناطق السيرفي الإضافية؟ (سجلاتك فيها تبقى)`)) return;
    const r = await fetch('/api/rep-field-survey/areas/extra/remove', { method: 'POST', headers: H(), body: JSON.stringify({ name }) });
    const j = await r.json().catch(() => null);
    if (r.ok && j?.data) { setMyAreas(j.data); load(); }
  };

  useEffect(() => {
    if (!canRecord) return;
    fetch('/api/scientific-reps/my-areas', { headers: H() })
      .then(r => r.json())
      .then(j => setAreaOptions((j.data ?? []).map((a: { name: string }) => a.name)))
      .catch(() => setAreaOptions([]));
  }, [canRecord, H]);

  const repCompany = useMemo(() => new Map(reps.map(r => [r.userId, r.company])), [reps]);
  const doctorsByPharmacy = useMemo(() => {
    const m = new Map<number, Entry[]>();
    for (const x of entries) if (x.kind === 'doctor') for (const id of x.pharmacyIds) { const l = m.get(id); if (l) l.push(x); else m.set(id, [x]); }
    return m;
  }, [entries]);
  const nearbyOf = (pharmacyId: number) => doctorsByPharmacy.get(pharmacyId) ?? [];

  // أسماء الأطباء/الصيدليات المسجَّلة فعلاً — تُقترح أثناء الكتابة في أي حقل
  // اسم (مباشر أو "قريب من") لمنع اسم قريب إملائياً من إنشاء سجل مكرر بدل
  // الربط بالاسم الموجود فعلاً.
  const knownDoctors = useMemo(() => entries.filter(e => e.kind === 'doctor'), [entries]);
  const knownDoctorNames = useMemo(
    () => [...new Set(entries.filter(e => e.kind === 'doctor').map(e => e.name))].sort((a, b) => a.localeCompare(b, 'ar')),
    [entries],
  );
  // المسجَّلة كصيدلية + المذكورة مع الأطباء فقط
  const knownPharmacies = useMemo<KnownPharmacy[]>(() => [
    ...entries.filter(e => e.kind === 'pharmacy').map(e => ({ name: e.name, area: e.areaName })),
    ...entries.flatMap(e => e.nearPharmacies.map(name => ({ name, area: e.areaName }))),
  ], [entries]);
  const knownPharmacyNames = useMemo(
    () => [...new Set(entries.filter(e => e.kind === 'pharmacy').map(e => e.name))].sort((a, b) => a.localeCompare(b, 'ar')),
    [entries],
  );

  // ── الإحصاء حسب المنطقة ────────────────────────────────────────────────
  const [areaSummaryOpen, setAreaSummaryOpen] = useState(false);
  const areaSummary = useMemo(() => {
    // صيغ الاسم الواحد (الحارثيه/الحارثية/حارثية) سطر واحد باسم أكثرها استعمالاً
    const map = new Map<string, { key: string; area: string; doctors: number; pharmacies: number; parent: string | null; link: AreaLink | null; forms: Map<string, number> }>();
    for (const e of shown) {
      const name = normArea(e.areaName);
      const key = areaKey(name) || name;
      const row = map.get(key) ?? { key, area: name, doctors: 0, pharmacies: 0, parent: null, link: null, forms: new Map<string, number>() };
      if (e.kind === 'doctor') row.doctors++; else row.pharmacies++;
      row.forms.set(name, (row.forms.get(name) ?? 0) + 1);
      row.link ??= areaLinks[e.areaName] ?? null;
      row.parent ??= areaLinks[e.areaName]?.parent ?? null;
      map.set(key, row);
    }
    return [...map.values()]
      // كتابة التطبيق أولاً، وإلا أكثر الصيغ استعمالاً
      .map(r => ({ ...r, area: r.link && areaKey(r.link.name) === r.key ? r.link.name : [...r.forms].sort((a, b) => b[1] - a[1])[0][0] }))
      .sort((a, b) => (b.doctors + b.pharmacies) - (a.doctors + a.pharmacies));
  }, [shown, areaLinks]);

  // ── الترتيب + الشجرة: الرئيسية سطر بمجموع ما داخلها، يُفتح لعرض الفرعيات ──
  type SummarySort = 'name' | 'doctors' | 'pharmacies' | 'total';
  const [summarySort, setSummarySort] = useState<{ by: SummarySort; desc: boolean }>({ by: 'total', desc: true });
  const [openAreas, setOpenAreas] = useState<Set<string>>(new Set());
  const [groupModal, setGroupModal] = useState<string | null>(null);
  // نافذة أسماء المنطقة ومواقعها: الرئيسية تُفتح مع كل فرعياتها
  const [places, setPlaces] = useState<{ title: string; keys: string[] } | null>(null);
  const closePlaces = useCallback(() => setPlaces(null), []);
  const sortBy = (by: SummarySort) => setSummarySort(s => (s.by === by ? { by, desc: !s.desc } : { by, desc: by !== 'name' }));
  const sortMark = (by: SummarySort) => (summarySort.by === by ? (summarySort.desc ? ' ▾' : ' ▴') : '');
  const summaryCmp = useCallback((a: { area: string; doctors: number; pharmacies: number }, b: { area: string; doctors: number; pharmacies: number }) => {
    const { by, desc } = summarySort;
    const byName = compareAreaNames(a.area, b.area);
    if (by === 'name') return desc ? -byName : byName;
    const v = (r: typeof a) => (by === 'total' ? r.doctors + r.pharmacies : r[by]);
    return (desc ? v(b) - v(a) : v(a) - v(b)) || byName;
  }, [summarySort]);
  const areaTree = useMemo(() => {
    type Row = (typeof areaSummary)[number];
    const nodes = new Map<string, { key: string; area: string; province: string | null; own: Row | null; kids: Row[]; doctors: number; pharmacies: number }>();
    const node = (key: string, area: string) => {
      if (!nodes.has(key)) nodes.set(key, { key, area, province: null, own: null, kids: [], doctors: 0, pharmacies: 0 });
      return nodes.get(key)!;
    };
    for (const r of areaSummary) {
      const n = r.parent ? node(areaKey(r.parent), r.parent) : node(r.key, r.area);
      if (r.parent) n.kids.push(r); else { n.own = r; n.area = r.area; }
      n.province ??= r.link?.province ?? null;
      n.doctors += r.doctors; n.pharmacies += r.pharmacies;
    }
    return [...nodes.values()].map(n => ({ ...n, kids: [...n.kids].sort(summaryCmp) })).sort(summaryCmp);
  }, [areaSummary, summaryCmp]);
  // نفس مجاميع التطبيق: المحافظات، و«غير مربوطة» لما لا محافظة له
  const UNLINKED = '—';
  const [provinceTab, setProvinceTab] = useState('');
  const provinceTabs = useMemo(() => {
    const m = new Map<string, number>();
    for (const n of areaTree) m.set(n.province ?? UNLINKED, (m.get(n.province ?? UNLINKED) ?? 0) + Math.max(1, n.kids.length + (n.own && n.kids.length ? 1 : 0)));
    return [...m].sort(([a, x], [b, y]) => Number(a === UNLINKED) - Number(b === UNLINKED) || y - x);
  }, [areaTree]);
  const activeProvince = provinceTabs.some(([p]) => p === provinceTab) ? provinceTab : '';
  const visibleTree = useMemo(() => (activeProvince ? areaTree.filter(n => (n.province ?? UNLINKED) === activeProvince) : areaTree), [areaTree, activeProvince]);

  // ── تصحيح اسم منطقة / اختصاص طبيب (موظف المكتب والمدراء): يُعمَّم على كل
  // السجلات بالاسم القديم عند الكل، ويُعتمد لما يُكتب لاحقاً — الخادم يتحقق.
  const canRenameArea = ['company_manager', 'office_manager', 'office_hr', 'office_employee', 'supervisor', 'manager', 'admin'].includes(user?.role ?? '');
  type RenameField = 'area' | 'specialty';
  const [summaryTab, setSummaryTab] = useState<RenameField>('area');
  const [renaming, setRenaming] = useState<{ field: RenameField; from: string; to: string } | null>(null);
  const [renameBusy, setRenameBusy] = useState(false);
  const NO_SPECIALTY = 'بدون اختصاص';
  const specialtySummary = useMemo(() => {
    const map = new Map<string, number>();
    for (const e of shown) {
      if (e.kind !== 'doctor') continue;
      const key = e.specialty ? normArea(e.specialty) : NO_SPECIALTY;
      map.set(key, (map.get(key) ?? 0) + 1);
    }
    return [...map.entries()].map(([name, doctors]) => ({ name, doctors })).sort((a, b) =>
      summaryCmp({ area: a.name, doctors: a.doctors, pharmacies: 0 }, { area: b.name, doctors: b.doctors, pharmacies: 0 }));
  }, [shown, summaryCmp]);
  // مناطق التطبيق: للاختيار منها عند الربط وتصحيح الاسم
  const [catalog, setCatalog] = useState<AreaCatalog | null>(null);
  const [linking, setLinking] = useState<{ name: string; records: number; link: AreaLink | null } | null>(null);
  const closeLinking = useCallback(() => setLinking(null), []);
  const loadCatalog = useCallback(async () => {
    const r = await fetch('/api/rep-field-survey/areas/catalog', { headers: H() });
    const j = await r.json();
    if (r.ok && j.success) setCatalog(j.data);
  }, [H]);
  useEffect(() => { if (canRenameArea && areaSummaryOpen) loadCatalog().catch(() => {}); }, [canRenameArea, areaSummaryOpen, loadCatalog]);
  const saveLink = async (body: LinkBody) => {
    const r = await fetch('/api/rep-field-survey/areas/link', { method: 'POST', headers: H(), body: JSON.stringify(body) });
    const j = await r.json();
    if (!r.ok || !j.success) throw new Error(j.message || 'تعذّر ربط المنطقة');
    setLinking(null);
    await Promise.all([load(), loadCatalog().catch(() => {})]);
  };
  const knownAreas = useMemo(() => [...new Set([...(catalog?.areas.map(a => a.name) ?? []), ...(catalog && !areaGrouping.can ? [] : areaSummary.map(a => a.area))])].sort(compareAreaNames), [areaSummary, catalog, areaGrouping.can]);
  const specialtySet = useMemo(() => new Set(specialtyGroups.flatMap(g => g.items)), [specialtyGroups]);
  // حقل الاختصاص: بحث بالكتابة واختيار من القائمة فقط (النص غير المختار لا يُحفظ). قيمة قديمة خارج القائمة تبقى ظاهرة «(قديم)»
  // حتى يُختار بديلها — لا كتابة حرّة.
  const specialtyOptions = useMemo<PickOption[]>(
    () => specialtyGroups.flatMap(g => g.items.map(it => ({ value: it, label: it, group: g.group, hint: SPECIALTY_HINTS[it] }))),
    [specialtyGroups],
  );
  const specialtySelect = (value: string, onChange: (v: string) => void, opts: { className?: string; placeholder?: string; disabled?: boolean } = {}) => (
    <SearchPicker label="الاختصاص" className={opts.className} disabled={opts.disabled} options={specialtyOptions} value={value}
      valueLabel={value && !specialtySet.has(value) ? `${value} (قديم)` : value}
      blank={!opts.placeholder} allLabel={opts.placeholder ?? ''} placeholder="اكتب للبحث" onChange={onChange} />
  );

  // ── توحيد الاختصاصات تلقائياً: معاينة (من ← إلى) ثم تطبيق على كل الأطباء ──
  interface MergePreview { changes: { from: string; to: string; count: number }[]; unmapped: { name: string; count: number }[] }
  const [mergePreview, setMergePreview] = useState<MergePreview | null>(null);
  const [mergeBusy, setMergeBusy] = useState(false);
  const runAutoMerge = async (apply: boolean) => {
    if (apply && mergePreview && !window.confirm(`توحيد ${mergePreview.changes.length} صيغة اختصاص (${mergePreview.changes.reduce((n, c) => n + c.count, 0)} طبيب) عند كل المندوبين؟\nوأي إدخال لاحق بهذه الصيغ يُصحَّح تلقائياً.`)) return;
    setMergeBusy(true);
    try {
      const r = await fetch('/api/rep-field-survey/specialties/auto-merge', { method: 'POST', headers: H(), body: JSON.stringify({ apply }) });
      const j = await r.json();
      if (!r.ok || !j.success) throw new Error(j.message || 'تعذّر توحيد الاختصاصات');
      if (apply) {
        setMergePreview(null);
        window.alert(`تم توحيد ${j.data.updated} طبيب.`);
        await load();
      } else {
        setMergePreview(j.data);
      }
    } catch (err: any) {
      window.alert(err.message);
    } finally {
      setMergeBusy(false);
    }
  };
  const submitRename = async (target0 = renaming) => {
    if (!target0) return;
    const { field, from } = target0;
    const to = normArea(target0.to);
    const isArea = field === 'area';
    const row = isArea ? areaSummary.find(a => a.area === from) : null;
    // نفس الاسم: يُحفظ فقط لتوحيد صيغ كتابته المختلفة في السجلات
    if (!to || (to === from && (row?.forms.size ?? 1) < 2)) { setRenaming(null); return; }
    const n = isArea ? (row ? row.doctors + row.pharmacies : 0) : (specialtySummary.find(x => x.name === from)?.doctors ?? 0);
    const target = isArea ? areaSummary.find(a => a !== row && a.key === areaKey(to)) : null;
    const exists = isArea ? !!target : specialtySummary.some(x => x.name === to);
    const label = isArea ? 'المنطقة' : 'الاختصاص';
    const appArea = isArea && !target ? catalog?.areas.find(a => areaKey(a.name) === areaKey(to) && a.id !== row?.link?.id) : null;
    const appNote = !isArea ? '' : areaGrouping.can
      ? (target || appArea ? '\n\nويُدمج الاسمان في التطبيق كله (المبيعات والزيارات ومناطق المندوبين). لا يمكن التراجع.' : '\n\nويتغيّر الاسم في التطبيق كله.')
      : '';
    const merge = target
      ? `\n\n«${target.area}» منطقة موجودة (${target.doctors + target.pharmacies} سجل) — ستُدمج المنطقتان تحت «${to}» بمجموع ${n + target.doctors + target.pharmacies} سجل.`
      : exists ? `\n(«${to}» موجود أصلاً — ستُدمج السجلات معه)` : '';
    if (!window.confirm(`تعديل ${label} «${from}» إلى «${to}»؟\nسيُطبَّق على ${n} سجل لكل المندوبين، وأي إدخال لاحق باسم «${from}» يُصحَّح تلقائياً.${merge}${appNote}`)) return;
    setRenameBusy(true);
    try {
      const r = await fetch('/api/rep-field-survey/areas/rename', { method: 'POST', headers: H(), body: JSON.stringify({ field, from, to }) });
      const j = await r.json();
      if (!r.ok || !j.success) throw new Error(j.message || `تعذّر تعديل ${label}`);
      setRenaming(null);
      setPlaces(null);
      await Promise.all([load(), isArea ? loadCatalog().catch(() => {}) : null]);
    } catch (err: any) {
      window.alert(err.message);
    } finally {
      setRenameBusy(false);
    }
  };
  const saveAreaGroup = async (body: { parent: string; add: string[]; remove: string[] }) => {
    const r = await fetch('/api/rep-field-survey/areas/sub-areas', { method: 'POST', headers: H(), body: JSON.stringify(body) });
    const j = await r.json();
    if (!r.ok || !j.success) throw new Error(j.message || 'تعذّر حفظ المناطق الفرعية');
    setGroupModal(null);
    setOpenAreas(s => new Set(s).add(areaKey(j.data.parent)));
    await Promise.all([load(), loadCatalog().catch(() => {})]);
  };
  // خلية الاسم: نص + ✏️، أو حقل تعديل عند الضغط
  const renameCell = (field: RenameField, value: string, editable = true, onOpen?: () => void) => (
    renaming?.field === field && renaming.from === value ? (
      <span style={{ display: 'inline-flex', gap: 6, alignItems: 'center', flexWrap: 'wrap' }}>
        {field === 'specialty' ? (
          specialtySelect(renaming.to, v => setRenaming({ field, from: value, to: v }), { className: 'rfs-spec-cell', disabled: renameBusy, placeholder: 'اختر الاختصاص' })
        ) : (
          <input
            className="form-input"
            autoFocus
            list="rfs-area-names"
            value={renaming.to}
            disabled={renameBusy}
            onChange={e => setRenaming({ field, from: value, to: e.target.value })}
            onKeyDown={e => { if (e.key === 'Enter') submitRename(); if (e.key === 'Escape') setRenaming(null); }}
            style={{ minWidth: 140, padding: '4px 8px' }}
          />
        )}
        <button type="button" className="btn btn--primary btn--sm" onClick={() => submitRename()} disabled={renameBusy}>{renameBusy ? '…' : 'حفظ'}</button>
        <button type="button" className="btn btn--sm" onClick={() => setRenaming(null)} disabled={renameBusy}>إلغاء</button>
      </span>
    ) : (
      <>
        {onOpen ? <button type="button" className="rfs-area-open" title="عرض الأسماء والمواقع على الخريطة" onClick={onOpen}>{value}</button> : value}
        {canRenameArea && editable && (
          <button
            type="button"
            title={field === 'area' ? 'تصحيح اسم المنطقة لكل السجلات' : 'تصحيح اسم الاختصاص لكل الأطباء'}
            onClick={() => setRenaming({ field, from: value, to: field === 'specialty' && !specialtySet.has(value) ? '' : value })}
            style={{ all: 'unset', cursor: 'pointer', marginInlineStart: 8, opacity: 0.55, fontSize: 13 }}
          >✏️</button>
        )}
      </>
    )
  );

  // مكان الاسم في التطبيق + زر ربطه/نقله
  const linkTag = (row: (typeof areaSummary)[number] | null, showPlace: boolean) => {
    if (!row) return null;
    const where = row.link?.province ?? null;
    // اسم لم يُدمج بعد لكنه يُقرأ كمنطقة أخرى («الحارثية القديمة» ← الحارثية)
    const readAs = row.link && areaKey(row.link.name) !== row.key && !row.parent ? row.link.name : null;
    const text = where ? [showPlace && where, readAs].filter(Boolean).join(' ‹ ') : 'غير مربوطة';
    if (!areaGrouping.can) return text && canRenameArea ? <span className={`rfs-link-tag${where ? '' : ' is-off'}`}>{text}</span> : null;
    return (
      <button type="button" className={`rfs-link-tag${where ? '' : ' is-off'}`} title="ربط بمناطق التطبيق"
        onClick={() => setLinking({ name: row.area, records: row.doctors + row.pharmacies, link: row.link })}>{text ? `🔗 ${text}` : '🔗'}</button>
    );
  };

  const placesRow = places ? areaSummary.find(a => a.key === (places.keys.length === 1 ? places.keys[0] : areaKey(places.title))) ?? null : null;

  const totals = useMemo(() => ({
    all:        shown.length,
    doctors:    shown.filter(e => e.kind === 'doctor').length,
    pharmacies: shown.filter(e => e.kind === 'pharmacy').length,
    areas:      areaSummary.length,
  }), [shown, areaSummary]);

  // START rep-groups
  const NO_COMPANY = 'بدون شركة';
  const groupOf = useCallback(
    (r: RepOption) => (groupBy === 'company' ? (r.company || NO_COMPANY) : (r.province || 'بغداد')),
    [groupBy],
  );
  const hasGroups = reps.some(r => r.province);
  const repGroups = useMemo(() => {
    const m = new Map<string, RepOption[]>();
    for (const r of reps) {
      const g = groupOf(r);
      m.set(g, [...(m.get(g) ?? []), r]);
    }
    // بغداد أولاً في تقسيم المحافظات، و«بدون شركة» آخراً
    return [...m.entries()].sort(([a], [b]) => {
      const w = (x: string) => (x === 'بغداد' ? -1 : x === NO_COMPANY ? 1 : 0);
      return w(a) - w(b) || a.localeCompare(b, 'ar');
    });
  }, [reps, groupOf]);
  const groupUserIds = useMemo(() => {
    if (!groupFilter) return null;
    return new Set(reps.filter(r => groupOf(r) === groupFilter).map(r => r.userId));
  }, [reps, groupOf, groupFilter]);
  // الرئيسية تشمل فرعياتها
  const areaFilterKeys = useMemo(() => (areaFilter
    ? new Set([areaFilter.key, ...(areaTree.find(n => n.key === areaFilter.key)?.kids.map(k => k.key) ?? [])]) : null), [areaFilter, areaTree]);
  const groupOptions = useMemo((): PickOption[] => {
    if (groupBy === 'company') return repGroups.map(([g, list]) => ({ value: `g:${g}`, label: g, count: list.length }));
    const AREAS = 'المناطق (عدد الأسماء)';
    const { rest, provinces } = groupByLevel(areaTree.flatMap(n => [
      { key: n.key, name: n.area, province: n.province, level: n.own?.link?.level ?? (n.province ? areaLevel(n.area, n.province) : null), hint: n.province ?? '', count: n.doctors + n.pharmacies },
      ...n.kids.map(k => ({ key: k.key, name: k.area, province: k.link?.province ?? n.province, level: k.link?.level ?? null, hint: [n.area, n.province].filter(Boolean).join('، '), count: k.doctors + k.pharmacies })),
    ]), a => a);
    return [
      ...repGroups.map(([g, list]) => ({ value: `g:${g}`, label: g, group: 'المحافظات (عدد المندوبين)', hint: 'محافظة', count: list.length })),
      ...rest.map(a => ({ value: `a:${a.key}`, label: a.name, group: AREAS, hint: a.hint, count: a.count })),
      ...provinces.flatMap(g => provinceOptions(g, a => ({ value: `a:${a.key}`, label: a.name, count: a.count }))).map(o => ({ ...o, group: AREAS })),
    ];
  }, [groupBy, repGroups, areaTree]);
  const pickGroup = (v: string) => {
    const g = v.startsWith('g:') ? v.slice(2) : '';
    setAreaFilter(v.startsWith('a:') ? { key: v.slice(2), name: groupOptions.find(o => o.value === v)!.label } : null);
    setGroupFilter(g);
    const r = reps.find(x => x.userId === repFilter);
    if (r && g && groupOf(r) !== g) setRepFilter('');
  };
  // END rep-groups

  // الترتيب: الأحدث (كما يصل من الخادم)، أو أبجدي، أو مناطق داخلها الأسماء أبجدياً («النور» و«نور» متجاوران)
  const [listSort, setListSort] = useState<'new' | 'name' | 'area'>('new');
  // ما اختاره المستخدم من الفلاتر عدا النوع — منه الأرقام أعلى الصفحة (طبيب/صيدلية مفصولان فيها أصلاً)
  const scoped = useMemo(() => {
    const q = search.trim().toLowerCase(), nq = normName(search); // «الجامعة» = «جامعه»
    if (!q && !groupUserIds && !areaFilterKeys) return shown;
    return shown.filter(e => {
      if (groupUserIds && !groupUserIds.has(e.userId)) return false;
      if (areaFilterKeys && !areaFilterKeys.has(areaKey(e.areaName))) return false;
      if (!q) return true;
      return [e.name, e.areaName, e.specialty, e.repName, ...e.nearPharmacies]
        .some(v => !!v && (v.toLowerCase().includes(q) || (!!nq && normName(v).includes(nq))));
    });
  }, [shown, search, groupUserIds, areaFilterKeys]);
  const filterNames = [areaFilter?.name ?? groupFilter, repFilter ? reps.find(r => r.userId === repFilter)?.name : '', search.trim() && `«${search.trim()}»`].filter(Boolean);
  const cardTotals = useMemo(() => {
    const doctors = scoped.filter(e => e.kind === 'doctor').length;
    return { all: scoped.length, doctors, pharmacies: scoped.length - doctors, areas: new Set(scoped.map(e => areaKey(e.areaName) || normArea(e.areaName))).size };
  }, [scoped]);
  const visible = useMemo(() => {
    const list = scoped.filter(e => kindFilter === 'all' || e.kind === kindFilter);
    if (listSort === 'new') return list;
    const ar = new Intl.Collator('ar', { sensitivity: 'base', numeric: true });
    const key = new Map(list.map(e => [e.id, normName(e.name)]));
    const area = (e: Entry) => areaKey(e.areaName);
    return list.sort((a, b) => (listSort === 'area' ? ar.compare(area(a), area(b)) : 0) || ar.compare(key.get(a.id)!, key.get(b.id)!) || a.id - b.id);
  }, [scoped, kindFilter, listSort]);

  // ── تعديل الاسم من مكانه + تحديد عدة أسماء لدمجها (الإدارة) ──
  const canMerge = (canRenameArea || user?.role === 'team_leader') && !isRep; // التيم ليدر: سجلاته وسجلات فريقه (canMergeEntries)
  const [picked, setPicked] = useState<Set<number>>(new Set());
  const [mergeIds, setMergeIds] = useState<number[]>([]); // ما تعرضه نافذة الدمج، بترتيبه
  // الدمج من بطاقة متشابهة قرار في البطاقة كلها: ما لم يُدمج منها اسم آخر، فلا تعود البطاقة به (طلب المستخدم 2026-12-29)
  const [mergeCard, setMergeCard] = useState<number[]>([]);
  const [apart, setApart] = useState<string[]>([]); // أزواجه حتى تصل من الخادم مع المتجاهَل
  const clearApart = useCallback(() => setApart(l => (l.length ? [] : l)), []);
  const closeMerge = () => { setMergeIds([]); setMergeCard([]); };
  const [toast, setToast] = useState<DupToast | null>(null);
  const dupScan = useRef<DupScan | null>(null); // نتيجة المقارنة تبقى عند التنقل بين التبويبات
  useEffect(() => {
    if (!toast || toast.bad) return; // الخطأ يبقى حتى يُغلقه
    const t = window.setTimeout(() => setToast(null), toast.undo ? 9000 : 5000);
    return () => window.clearTimeout(t);
  }, [toast]);
  useEffect(() => {
    if (!queued) return;
    const warn = (e: BeforeUnloadEvent) => { e.preventDefault(); e.returnValue = ''; };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [queued > 0]); // eslint-disable-line react-hooks/exhaustive-deps
  const pickedRows = useMemo(() => (picked.size ? shown.filter(e => picked.has(e.id)) : []), [shown, picked]);
  const pickedKind = pickedRows[0]?.kind;
  const mergeRows = useMemo(() => mergeIds.flatMap(id => shown.find(e => e.id === id) ?? []), [shown, mergeIds]);
  /** يرسل الحفظ بعد ما سبقه، ويتراجع عمّا ظهر على الشاشة إن رفضه الخادم */
  const saveLater = (method: string, path: string, body: unknown, onOk: (data: any) => void, onFail: (msg: string) => void) => {
    setQueued(n => n + 1);
    saveChain.current = saveChain.current.then(async () => {
      try {
        const r = await fetch(`/api/rep-field-survey/entries/${path}`, { method, headers: H(), body: JSON.stringify(body) });
        const j = await r.json().catch(() => ({}));
        if (!r.ok || !j.success) throw new Error(j.message || 'لم يصل رد من الخادم');
        onOk(j.data);
      } catch (err: any) { onFail(err.message); } finally { setQueued(n => n - 1); }
    });
  };
  const renameLocal = (id: number, kind: Kind, from: string, to: string, editedAt: string | null) =>
    setEntries(list => list.map(x => (x.id === id ? { ...x, name: to, editedAt }
      : kind === 'pharmacy' && x.kind === 'doctor' && x.pharmacyIds.includes(id)
        ? { ...x, nearPharmacies: x.nearPharmacies.map(p => (normName(p) === normName(from) ? to : p)) } : x)));
  const saveName = (e: Entry, name: string) => {
    renameLocal(e.id, e.kind, e.name, name, new Date().toISOString());
    setToast(null);
    saveLater('PATCH', String(e.id), { name }, d => {
      const saved = d.entry.name as string;
      if (saved !== name) renameLocal(e.id, e.kind, name, saved, d.entry.editedAt);
      setToast(d.published === false ? { bad: true, text: `حُفظ «${saved}» في السيرفي، وتعذّر نشره في قاعدة الزبائن` } : { text: `حُفظ «${saved}»${d.published ? ' ونُشر في قاعدة الزبائن' : ''}` });
    }, msg => {
      renameLocal(e.id, e.kind, name, e.name, e.editedAt);
      setToast({ bad: true, text: `لم يُحفظ «${name}» وعاد الاسم «${e.name}»: ${msg}` });
    });
  };
  const pharmaciesOf = (doctors: Entry[]) => {
    const ids = new Set(doctors.flatMap(d => d.pharmacyIds));
    const linked = entries.filter(x => ids.has(x.id)).map(entry => ({ name: entry.name, entry: entry as Entry | undefined }));
    const have = new Set(linked.map(p => normName(p.name)));
    const bare = new Map(doctors.flatMap(d => d.nearPharmacies).filter(n => !have.has(normName(n))).map(n => [normName(n), { name: n, entry: undefined }]));
    return [...linked, ...bare.values()].sort((x, y) => x.name.localeCompare(y.name, 'ar'));
  };
  const mergeNow = (choice: MergeChoice) => {
    const rest = choice.ids.every(id => mergeCard.includes(id)) ? mergeCard.filter(id => !choice.ids.includes(id)) : [];
    const c = rest.length ? { ...choice, differentIds: rest } : choice, split = rest.map(id => pairId(choice.keepId, id));
    setApart(l => [...l, ...split]);
    const ph = c.pharmacies;
    let next = entries;
    if (ph) {
      if (ph.ids.length > 1) {
        const at = newestPlace(entries.filter(e => ph.ids.includes(e.id)));
        next = mergeLocal(next, { ids: ph.ids, keepId: ph.keepId!, name: ph.name, areaName: ph.areaName!, locationId: at.id });
      } else next = next.map(x => (ph.ids.includes(x.id) ? { ...x, name: ph.name } : x));
      const keys = new Set(ph.names.map(normName));
      next = next.map(x => (c.ids.includes(x.id) ? { ...x, nearPharmacies: x.nearPharmacies.map(p => (keys.has(normName(p)) ? ph.name : p)) } : x));
    }
    next = mergeLocal(next, c);
    for (const g of c.doctors ?? []) {
      const at = newestPlace(entries.filter(e => g.ids.includes(e.id)));
      next = mergeLocal(next, { ...g, locationId: at.id });
    }
    const now = new Map(next.map(e => [e.id, e]));
    const touched = entries.filter(e => now.get(e.id) !== e), ids = new Set(touched.map(e => e.id));
    setEntries(next);
    closeMerge(); setPicked(p => new Set([...p].filter(id => !c.ids.includes(id)))); setToast(null);
    saveLater('POST', 'merge', c, d => {
      const fix = new Map([d.entry, d.pharmacy, ...(d.doctors ?? [])].filter(Boolean).map(({ id, name, areaName, specialty, notes, phone, latitude, longitude, accuracy }: Entry) => [id, { name, areaName, specialty, notes, phone, latitude, longitude, accuracy }]));
      setEntries(list => list.map(x => (fix.has(x.id) ? { ...x, ...fix.get(x.id) } : x)));
      const text = `دُمج ${c.ids.length} سجلات في «${d.entry.name}»${ph ? ` وصيدلياتهم في «${ph.name}»` : ''}${c.doctors ? ` ومعها ${c.doctors.map(g => `«${g.name}»`).join('، ')}` : ''}${rest.length ? '، وما لم تحدده في البطاقة عُدّ اسماً آخر' : ''}`;
      setToast(d.published ? { text: `${text} ونُشر في قاعدة الزبائن` } : { bad: true, text: `${text} في السيرفي، وتعذّر النشر في قاعدة الزبائن` });
    }, msg => {
      setEntries(list => [...list.filter(x => !ids.has(x.id)), ...touched].sort((a, b) => b.createdAt.localeCompare(a.createdAt)));
      setApart(l => l.filter(k => !split.includes(k)));
      setToast({ bad: true, text: `لم يكتمل دمج «${c.name}»: ${msg}` });
      if (ph || c.doctors) load(); // قد يكون جزء منه دُمج قبل الخطأ
    });
  };
  // عنوان كل منطقة حين تُرتَّب حسب المناطق
  const areaHead = (e: Entry, i: number) => (listSort === 'area' && (i === 0 || areaKey(visible[i - 1].areaName) !== areaKey(e.areaName)) ? (e.areaName?.trim() || 'بلا منطقة') : null);
  // القائمة آلاف الأسماء: يُرسم جزء منها ويُكمَّل كلما اقترب التمرير من آخره
  const LIST_STEP = 120;
  const [limit, setLimit] = useState(LIST_STEP);
  useEffect(() => { setLimit(LIST_STEP); }, [kindFilter, search, groupUserIds, areaFilter, listSort, repFilter]);
  const more = useRef<HTMLDivElement>(null);
  const hasMore = visible.length > limit;
  useEffect(() => {
    if (!more.current) return;
    const io = new IntersectionObserver(es => { if (es.some(x => x.isIntersecting)) setLimit(n => n + LIST_STEP); }, { rootMargin: '1500px' });
    io.observe(more.current);
    return () => io.disconnect();
  }, [limit, hasMore, viewMode, loading, pageTab]);
  const phone = useIsMobile('(max-width: 640px)');
  const areaCounts = useMemo(() => {
    const m = new Map<string, number>();
    if (listSort === 'area') for (const e of visible) m.set(areaKey(e.areaName), (m.get(areaKey(e.areaName)) ?? 0) + 1);
    return m;
  }, [visible, listSort]);

  // ── نموذج التسجيل (للمندوب فقط) ────────────────────────────────────────
  const [kind, setKind]           = useState<Kind>(isMarketer ? 'pharmacy' : 'doctor');
  const [form, setForm]           = useState(() => ({ ...EMPTY_FORM, areaName: readRememberedArea(user?.id) }));
  const [doctorNear, setDoctorNear] = useState<string[]>([]);
  const [nearby, setNearby]       = useState<NearbyRow[]>([]);
  const [coords, setCoords]       = useState<Coords | null>(null);
  const [locState, setLocState]   = useState<'idle' | 'loading' | 'error'>('idle');
  const [locError, setLocError]   = useState('');
  const [liveAcc, setLiveAcc]     = useState<number | null>(null);
  const [saving, setSaving]       = useState(false);
  const [formError, setFormError] = useState('');
  const [notice, setNotice]       = useState<Notice | null>(null);
  const [dup, setDup]             = useState<DupState | null>(null);
  // صورة الواجهة (اختيارية) — مضغوطة على الهاتف قبل الرفع
  const [photo, setPhoto]         = useState<Blob | null>(null);
  const [photoPreview, setPhotoPreview] = useState<string | null>(null);
  const [photoBusy, setPhotoBusy] = useState(false);
  const [notesOpen, setNotesOpen] = useState(false); // الملاحظات مطوية حتى يضغطها المندوب
  const pickPhoto = async (file: File | undefined, apply: (b: Blob | null, url: string | null) => void) => {
    if (!file) return;
    setPhotoBusy(true);
    try {
      const blob = await compressPhoto(file);
      apply(blob, URL.createObjectURL(blob));
    } catch (e: any) {
      setFormError(e.message || 'تعذّر قراءة الصورة');
    } finally {
      setPhotoBusy(false);
    }
  };
  const clearPhoto = () => { if (photoPreview) URL.revokeObjectURL(photoPreview); setPhoto(null); setPhotoPreview(null); };

  // ── صندوق الإرسال المؤجَّل (بدون إنترنت) ──────────────────────────────
  const [outbox, setOutbox] = useState<OutboxItem[]>([]);
  const [online, setOnline] = useState(() => navigator.onLine);
  const refreshOutbox = useCallback(async () => {
    if (user?.id) setOutbox(await outboxList(user.id));
  }, [user?.id]);
  const flushNow = useCallback(async () => {
    if (!user?.id) return;
    const sent = await outboxFlush(user.id, H);
    await refreshOutbox();
    if (sent > 0) load();
  }, [user?.id, H, refreshOutbox]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    refreshOutbox().then(flushNow);
    const up = () => { setOnline(true); flushNow(); };
    const down = () => setOnline(false);
    window.addEventListener('online', up);
    window.addEventListener('offline', down);
    const t = window.setInterval(flushNow, 30000);
    return () => { window.removeEventListener('online', up); window.removeEventListener('offline', down); window.clearInterval(t); };
  }, [refreshOutbox, flushNow]);
  const pendingCount = outbox.filter(i => i.status === 'pending').length;
  const outboxLabel = (k: Kind, name: string, area: string) => `${k === 'doctor' ? 'طبيب' : 'صيدلية'}: ${name}${area ? ` — ${area}` : ''}`;

  const setField = (k: keyof typeof EMPTY_FORM, v: string) => setForm(f => ({ ...f, [k]: v }));

  // ── «قائمة منطقتي»: الأسماء المعروفة في منطقة يمر عليها المندوب واحداً واحداً ──
  const [formTab, setFormTab] = useState<'new' | 'list'>('new');
  const [listArea, setListArea] = useState(() => readRememberedArea(user?.id));
  const [listKind, setListKind] = useState<'all' | Kind>('all');
  const [listOpenOnly, setListOpenOnly] = useState(false);
  const [returnToList, setReturnToList] = useState(false);
  // تحديث فوري للسجل محلياً (يظهر منجزاً حتى لو أُرسل لاحقاً بدون إنترنت)
  const markLocal = (id: number, patch: Partial<Entry>) => setEntries(list => list.map(x => (x.id === id ? { ...x, ...patch } : x)));

  // ── الاقتراحات + «نعم، هذا هو» (الوضع المشترك فقط) ─────────────────────
  // المندوب في الوضع المستقل لا يرى إلا سجلاته أصلاً ولا تُقترح عليه أسماء.
  const suggestOn = canRecord && mode === 'shared';
  const [dismissedQ, setDismissedQ] = useState('');   // «لا، اسم جديد» لهذا النص
  const [confirming, setConfirming] = useState<Entry | null>(null);
  const [confirmMoveLoc, setConfirmMoveLoc] = useState(false);
  const [confirmMapOpen, setConfirmMapOpen] = useState(false);
  // ما كان في النموذج قبل «نعم، هذا هو» — يُستعاد عند «رجوع»
  const [preConfirm, setPreConfirm] = useState<{ form: typeof EMPTY_FORM; doctorNear: string[] } | null>(null);
  const typedQ = normName(form.name);
  const suggestions = useMemo(() => {
    if (!suggestOn || typedQ.length < 2) return [];
    const area = areaKey(form.areaName);
    // ما سجّله المندوب بنفسه اليوم لا يُقترح عليه (لن يكرر نفس الطبيب في يوم السيرفي نفسه)
    // — يعود للاقتراح من اليوم التالي (طلب المستخدم 2026-12-23)
    const today = baghdadDay(new Date());
    return entries
      .filter(e => e.kind === kind)
      .filter(e => !(e.userId === user?.id && baghdadDay(e.createdAt) === today))
      .map(e => {
        let sc = suggestScore(typedQ, normName(e.name));
        if (sc && area && areaKey(e.areaName) === area) sc += 10;
        return { e, sc };
      })
      .filter(x => x.sc > 0)
      .sort((a, b) => b.sc - a.sc)
      .slice(0, SUGGEST_MAX)
      .map(x => x.e);
  }, [suggestOn, typedQ, form.areaName, entries, kind, user?.id]);

  // ── «مسجَّل سابقاً»: بعد أن يكمل المندوب كتابة الاسم (توقف لحظة أو خرج من الخانة) ──
  // يشمل ما سجّله هو اليوم، والوضع المستقل (سجلاته وحدها)
  const [settledQ, setSettledQ] = useState('');
  useEffect(() => {
    const t = window.setTimeout(() => setSettledQ(typedQ), 700);
    return () => window.clearTimeout(t);
  }, [typedQ]);
  const [notSame, setNotSame] = useState<number[]>([]); // «لا، ليس هو» لهذا الإدخال
  // أسماء قريبة قال إنها ليست هو، لهذا النص وحده: إن غيّر الاسم سُئل من جديد
  const [notNear, setNotNear] = useState<{ q: string; ids: number[] }>({ q: '', ids: [] });
  const rejectNear = (ids: number[]) => setNotNear(p => ({ q: typedQ, ids: p.q === typedQ ? uniq([...p.ids, ...ids]) : ids }));
  const nameDone = canRecord && !confirming && typedQ.length >= 2 && settledQ === typedQ;
  const known = useMemo(() => (nameDone
    ? findKnown(entries, { kind, name: form.name, areaName: form.areaName, userId: user?.id, coords, links: areaLinks }).filter(x => !notSame.includes(x.e.id))
    : []), [nameDone, entries, kind, form.name, form.areaName, user?.id, coords, areaLinks, notSame]);
  // اسم سجّله بلا إنترنت وما زال على هاتفه
  const queuedSame = nameDone ? outbox.find(i => i.status === 'pending' && i.kind === 'create' && i.endpoint.endsWith(kind === 'doctor' ? '/doctors' : '/pharmacies')
    && surveyNameKey(String(i.body.name ?? '')) === surveyNameKey(form.name)) : undefined;
  // ما سجّله غيره بعد فتح الصفحة ليس في القائمة: يُسأل الخادم، وإن وجد جديداً تُجلب القائمة
  useEffect(() => {
    if (!nameDone || known.length || !navigator.onLine) return;
    const ctl = new AbortController();
    const qs = new URLSearchParams({ kind, name: form.name.trim(), areaName: form.areaName.trim() });
    fetch(`/api/rep-field-survey/name-check?${qs}`, { headers: H(), signal: ctl.signal }).then(r => r.json()).then(j => {
      const have = new Set(entriesNow.current.map(e => e.id));
      if (!ctl.signal.aborted && j?.data?.matches?.some((m: DupMatch) => !have.has(m.id))) return refreshQuietly();
    }).catch(() => { /* يُفحص الاسم مرة أخرى عند الحفظ */ });
    return () => ctl.abort();
  }, [nameDone, settledQ, kind, form.areaName, known.length > 0, H, refreshQuietly]); // eslint-disable-line react-hooks/exhaustive-deps
  // الأطباء المكتوبون مع الصيدلية: المسجَّل منهم يُربط بها عند الحفظ (attachNearbyDoctors) ولا يُكرَّر
  const nearbyKnown = useMemo(() => nearby.map(d => {
    const name = normName(d.name), hit = canRecord && name.length > 1 ? findKnown(entries, { kind: 'doctor', name: d.name, areaName: form.areaName, userId: user?.id, links: areaLinks }) : [];
    return hit.find(x => x.e.userId === user?.id) ?? (form.areaName.trim() && name.includes(' ') ? hit.find(x => !x.e.closedReason) : undefined);
  }), [nearby, entries, form.areaName, areaLinks, canRecord, user?.id]);
  const suggestList = [...known.map(x => x.e), ...suggestions.filter(s => !known.some(x => x.e.id === s.id) && !notSame.includes(s.id))].slice(0, Math.max(SUGGEST_MAX, known.length));
  const knownMine = known.some(x => x.mine);
  const showSuggest = suggestList.length > 0 && !confirming && dismissedQ !== typedQ;
  const suggestBox = useRef<HTMLDivElement>(null);
  usePopupBack(showSuggest, () => setDismissedQ(typedQ), suggestBox);

  const distanceTo = (e: Entry): number | null => {
    if (!coords) return null;
    const R = 6371000, toR = (d: number) => d * Math.PI / 180;
    const h = Math.sin(toR(e.latitude - coords.latitude) / 2) ** 2
      + Math.cos(toR(coords.latitude)) * Math.cos(toR(e.latitude)) * Math.sin(toR(e.longitude - coords.longitude) / 2) ** 2;
    return Math.round(2 * R * Math.asin(Math.min(1, Math.sqrt(h))));
  };
  const confirmDist = confirming ? distanceTo(confirming) : null;

  const areaOption = ([a, n]: [string, number]) => <option key={a} value={a}>{a} ({n})</option>;
  const listAreas = useMemo(() => {
    const m = new Map<string, number>();
    for (const e of entries) m.set(e.areaName, (m.get(e.areaName) ?? 0) + 1);
    for (const a of areaOptions) if (!m.has(a)) m.set(a, 0);
    return groupByLevel([...m.entries()], ([name]) => ({ ...(areaLinks[name] ?? myAreas?.places?.[name]), name }));
  }, [entries, areaOptions, areaLinks, myAreas]);
  const checklist = useMemo(() => {
    const area = areaKey(listArea);
    if (!area) return [];
    return entries
      .filter(e => areaKey(e.areaName) === area && (listKind === 'all' || e.kind === listKind))
      .map(e => ({ e, done: !!e.doneToday, dist: distanceTo(e) }))
      .sort((a, b) => Number(a.done) - Number(b.done)
        || (a.dist ?? 1e9) - (b.dist ?? 1e9)
        || a.e.name.localeCompare(b.e.name, 'ar'));
  }, [entries, listArea, listKind, coords]); // eslint-disable-line react-hooks/exhaustive-deps
  const checklistDone = checklist.filter(x => x.done).length;
  const checklistShown = listOpenOnly ? checklist.filter(x => !x.done) : checklist;

  // «✅ موجود» من القائمة = نفس مسار «نعم، هذا هو»: النموذج يُملأ ببياناته
  // ويُلتقط الموقع، ثم «تأكيد»
  const confirmFromList = (e: Entry) => {
    setFormTab('new');
    setReturnToList(true);
    if (e.kind !== kind) switchKind(e.kind);
    pickSuggestion(e);
    window.setTimeout(() => document.querySelector('.rfs-confirm')?.scrollIntoView({ behavior: 'smooth', block: 'center' }), 50);
  };
  // الموقع البعيد عن موقعه الحالي أكثر من 100م يُقترح تحديثه تلقائياً
  useEffect(() => { setConfirmMoveLoc(confirmDist != null && confirmDist > 100); }, [confirming?.id, confirmDist != null && confirmDist > 100]); // eslint-disable-line react-hooks/exhaustive-deps

  // «نعم، هذا هو» تملأ الحقول ببيانات السجل الموجود فيعدّلها المندوب مباشرة إن احتاج
  // keepTyped: أكمل النموذج قبل التنبيه — ما كتبه يُكمّل الناقص في السجل ولا يضيع
  const pickSuggestion = (e: Entry, keepTyped = false) => {
    setPreConfirm({ form, doctorNear });
    const typed = keepTyped ? form : EMPTY_FORM;
    setForm({
      name: e.name,
      specialty: e.specialty || typed.specialty,
      className: e.className || typed.className,
      areaName: e.areaName,
      notes: e.notes || typed.notes,
      phone: e.phone || typed.phone,
    });
    if (e.kind === 'doctor') {
      const have = new Set(e.nearPharmacies.map(surveyNameKey));
      setDoctorNear([...e.nearPharmacies, ...(keepTyped ? doctorNear.filter(p => p.trim() && !have.has(surveyNameKey(p))) : [])]);
    }
    setConfirmMapOpen(false);
    setConfirming(e);
    // التأكيد يُحفظ مع موقع المندوب لحظتها — يُلتقط تلقائياً
    if (!coords && locState !== 'loading') captureLocation();
    setFormError('');
    setNotice(null);
    setDup(null);
  };

  const cancelConfirm = () => {
    if (returnToList) { setFormTab('list'); setReturnToList(false); }
    if (preConfirm) { setForm(preConfirm.form); setDoctorNear(preConfirm.doctorNear); }
    setPreConfirm(null);
    setConfirming(null);
    setConfirmMapOpen(false);
    setFormError('');
  };

  // الحقول التي غيّرها المندوب عن بيانات السجل الموجود
  const confirmEdits = useMemo(() => {
    if (!confirming) return {} as Record<string, unknown>;
    const ed: Record<string, unknown> = {};
    const t = (v: string) => v.trim();
    if (t(form.name) && t(form.name) !== confirming.name) ed.name = t(form.name);
    if (t(form.areaName) && t(form.areaName) !== confirming.areaName) ed.areaName = t(form.areaName);
    if (t(form.notes) !== (confirming.notes ?? '')) ed.notes = t(form.notes) || null;
    if (t(form.phone) !== (confirming.phone ?? '')) ed.phone = t(form.phone) || null;
    if (confirming.kind === 'doctor') {
      if (t(form.specialty) !== (confirming.specialty ?? '')) ed.specialty = t(form.specialty) || null;
      if (t(form.className) !== (confirming.className ?? '')) ed.className = t(form.className) || null;
      const near = doctorNear.map(p => p.trim()).filter(Boolean);
      if (near.join('|') !== confirming.nearPharmacies.join('|')) ed.nearPharmacies = near;
    }
    return ed;
  }, [confirming, form, doctorNear]);
  const EDIT_LABELS: Record<string, string> = { name: 'الاسم', areaName: 'المنطقة', notes: 'الملاحظات', specialty: 'الاختصاص', className: 'الكلاس', nearPharmacies: 'الصيدليات', phone: 'الهاتف', photoUrl: 'الصورة' };

  const sendConfirm = async () => {
    if (!confirming) return;
    if (confirming.kind === 'doctor' && confirmEdits.name !== undefined && !String(confirmEdits.name).trim()) { setFormError('اسم الطبيب مطلوب.'); return; }
    if (!coords) { setFormError('حدّد موقعك الحالي أولاً — التأكيد يُحفظ مع موقعك.'); return; }
    // وقت الإدخال الفعلي — الإرسال المؤجَّل (بدون إنترنت) قد يصل بعد ساعات
    const body: Record<string, unknown> = { confirmer: coords, capturedAt: new Date().toISOString() };
    if (confirmMoveLoc && coords) Object.assign(body, coords);
    if (Object.keys(confirmEdits).length) body.edits = confirmEdits;
    if (confirming.kind === 'pharmacy') body.doctors = nearby.filter(d => d.name.trim());
    setSaving(true);
    setFormError('');
    try {
      const res = await sendOrQueue({
        userId: user!.id, kind: 'confirm', label: `تأكيد ${outboxLabel(confirming.kind, confirming.name, confirming.areaName)}`,
        endpoint: `/api/rep-field-survey/entries/${confirming.id}/confirm`, body, photo, photoTarget: 'edits',
      }, H);
      if (res.queued) {
        rememberArea(form.areaName);
        markLocal(confirming.id, { doneToday: true, closedReason: null, hidden: false });
        setNotice({ kind: confirming.kind, name: confirming.name, lines: [QUEUED_LINE], confirmed: true });
        resetAfterSave();
        refreshOutbox();
        if (returnToList) { setFormTab('list'); setReturnToList(false); }
        return;
      }
      const j = res.json;
      if (res.status >= 400 || !j?.success) throw new Error(j?.message || 'تعذّر التأكيد.');
      const lines = ['لم يُنشأ سجل جديد — أُضيف تأكيدك إلى السجل الموجود.'];
      if (photo) lines.push('أُضيفت الصورة.');
      if (j.data?.locationUpdated) lines.push('تم تصحيح الموقع إلى موقعك الحالي.');
      const changed = Object.keys(confirmEdits).map(k => EDIT_LABELS[k] ?? k);
      if (changed.length) lines.push(`تم تحديث: ${changed.join('، ')} — يظهر التعديل في «التأكيدات» لمراجعته من المكتب.`);
      if (j.data?.pharmaciesCreated) lines.push(`أُضيفت ${j.data.pharmaciesCreated} صيدلية جديدة وربطت بالطبيب.`);
      if (j.data?.nearby?.created) lines.push(`أُضيف ${j.data.nearby.created} طبيب قريب.`);
      if (j.data?.nearby?.linkedPeer) lines.push(`رُبط ${j.data.nearby.linkedPeer} طبيب سجّله زملاؤك سابقاً بدل تكراره.`);
      rememberArea(form.areaName);
      setNotice({ kind: confirming.kind, name: String(confirmEdits.name ?? confirming.name), lines, confirmed: true });
      markLocal(confirming.id, { doneToday: true, closedReason: null, hidden: false });
      resetAfterSave();
      load();
      if (returnToList) { setFormTab('list'); setReturnToList(false); }
    } catch (e: any) {
      setFormError(e.message);
    } finally {
      setSaving(false);
    }
  };

  const resetAfterSave = () => {
    setConfirming(null);
    setPreConfirm(null);
    setConfirmMapOpen(false);
    setDismissedQ('');
    setNotSame([]); setNotNear({ q: '', ids: [] });
    setForm(f => ({ ...EMPTY_FORM, areaName: f.areaName }));
    setDoctorNear([]);
    setNearby([]);
    setCoords(null);
    setLocState('idle');
    setLocError('');
    setLiveAcc(null);
    clearPhoto();
    setNotesOpen(false);
  };

  const switchKind = (k: Kind) => {
    setKind(k);
    setForm(f => ({ ...EMPTY_FORM, areaName: f.areaName }));
    setDoctorNear([]);
    setNearby([]);
    setCoords(null);
    setLocState('idle');
    setLocError('');
    setLiveAcc(null);
    setFormError('');
    setNotice(null);
    setDup(null);
    setConfirming(null);
    setPreConfirm(null);
    setConfirmMapOpen(false);
    setDismissedQ('');
    setNotSame([]); setNotNear({ q: '', ids: [] });
    clearPhoto();
    setNotesOpen(false);
  };

  // «تجربة الموقع» أعلى الصفحة: تكفيها دقة يقبلها الخادم. من لا يسجّل لا يدخل في إحصاء مشاكل الموقع
  const testLocation = async (onLive: (acc: number) => void) =>
    (await (canRecord ? captureBestLocation : readBestLocation)(onLive, MAX_ACC_M)).accuracy;

  const captureLocation = async () => {
    setLocState('loading');
    setLocError('');
    setLiveAcc(null);
    try {
      setCoords(await captureBestLocation(setLiveAcc));
      setLocState('idle');
    } catch (e: any) {
      setCoords(null);
      setLocState('error');
      setLocError(e.message);
    }
  };

  // إرسال تسجيل جديد. الاسم المكرر لا يُحفظ: يظهر تنبيه بالسجلات المطابقة
  const send = async (k: Kind, endpoint: string, body: Record<string, unknown>, name: string) => {
    setSaving(true);
    try {
      const res = await sendOrQueue({
        userId: user!.id, kind: 'create', label: outboxLabel(k, name, String(body.areaName ?? '')),
        endpoint, body, photo, photoTarget: 'body',
      }, H);
      if (res.queued) {
        rememberArea(String(body.areaName ?? ''));
        setNotice({ kind: k, name, lines: [QUEUED_LINE] });
        resetAfterSave();
        setDup(null);
        refreshOutbox();
        return;
      }
      const j = res.json;
      if (res.status === 409 && j?.code === 'DUPLICATE_NAME') {
        setDup({ kind: k, endpoint, body, matches: j.matches ?? [] });
        return;
      }
      if (res.status >= 400 || !j?.success) throw new Error(j?.message || 'تعذّر الحفظ.');
      rememberArea(String(body.areaName ?? ''));
      setNotice({ kind: k, name, lines: isMarketer ? [] : describeSave(k, j.data) });
      resetAfterSave();
      setDup(null);
      load();
    } catch (e: any) {
      setFormError(e.message);
    } finally {
      setSaving(false);
    }
  };

  const submit = async () => {
    setFormError('');
    setNotice(null);
    setDup(null);
    if (!form.name.trim()) { setFormError(kind === 'doctor' ? 'اسم الطبيب مطلوب.' : 'اسم الصيدلية مطلوب.'); return; }
    if (!form.areaName.trim()) { setFormError('المنطقة مطلوبة.'); return; }
    if (!coords) { setFormError('يجب تحديد الموقع على الخارطة قبل الحفظ.'); return; }

    const base = {
      name: form.name.trim(),
      areaName: form.areaName.trim(),
      notes: form.notes.trim() || null,
      phone: form.phone.trim() || null,
      capturedAt: new Date().toISOString(),
      latitude: coords.latitude,
      longitude: coords.longitude,
      accuracy: coords.accuracy,
      ...(notSame.length ? { notSameIds: notSame } : {}),
    };
    const endpoint = `/api/rep-field-survey/${kind === 'doctor' ? 'doctors' : 'pharmacies'}`;
    const body: Record<string, unknown> = kind === 'doctor' ? {
      ...base,
      specialty: form.specialty.trim() || null,
      className: form.className.trim() || null,
      nearPharmacies: doctorNear.filter(p => p.trim()),
    } : {
      ...base,
      doctors: nearby.filter(d => d.name.trim()),
    };
    // اسم قريب جداً في نفس المنطقة: «هل هو نفسه؟» قبل إنشاء سجل جديد (يعمل بلا إنترنت أيضاً).
    // المطابق تماماً يكشفه الخادم، وما سجّله هو اليوم لا يُسأل عنه (كالاقتراحات).
    const search = { kind, name: base.name, areaName: base.areaName, coords, links: areaLinks };
    const skip = new Set([...notSame, ...(notNear.q === typedQ ? notNear.ids : [])]);
    const today = baghdadDay(new Date());
    const exact = findKnown(entries, { ...search, userId: user?.id }).some(x => !skip.has(x.e.id));
    const near = exact ? [] : findNearNames(entries.filter(e => !skip.has(e.id) && !(e.userId === user?.id && baghdadDay(e.createdAt) === today)), search);
    if (near.length) {
      setDup({ similar: true, kind, endpoint, body, matches: near.map(e => ({ id: e.id, name: e.name, areaName: e.areaName, nearPharmacies: e.nearPharmacies, specialty: e.specialty })) });
      return;
    }
    await send(kind, endpoint, body, base.name);
  };

  // قرار المستخدم عند الاسم المكرر: دمج الصيدليات مع الموجود، أو حفظه كسجل جديد
  const resolveDup = (choice: { mergeIntoId: number } | 'new') => {
    if (!dup) return;
    // «ليس هو» لاسم قريب لا يُلغي فحص الاسم المطابق عند الخادم
    if (dup.similar && choice === 'new') rejectNear(dup.matches.map(m => m.id));
    const body = choice === 'new'
      ? (dup.similar ? dup.body : { ...dup.body, allowDuplicate: true })
      : { ...dup.body, mergeIntoId: choice.mergeIntoId };
    const name = String(dup.body.name ?? '');
    setDup(null);
    send(dup.kind, dup.endpoint, body, name);
  };

  /** «نعم، هذا هو» من تنبيه الحفظ — السجل قد يكون أحدث من القائمة المعروضة */
  const pickMatch = async (m: DupMatch) => {
    setFormError('');
    try {
      const e = entries.find(x => x.id === m.id) ?? (await refreshQuietly()).find(x => x.id === m.id);
      if (!e) throw new Error('تعذّر فتح السجل الموجود. اضغط «تحديث» ثم أعد المحاولة.');
      pickSuggestion(e, true);
    } catch (err: any) { setFormError(err.message); }
  };

  // ── تفاصيل سجل (للجميع، للقراءة) ──────────────────────────────────────
  const [viewing, setViewing] = useState<Entry | null>(null);

  // «مغلق / غير موجود» بدل الحذف — يُحفظ مع موقعي إن كان محدداً، ويعمل بدون إنترنت
  const [closing, setClosing] = useState(false);
  const markClosed = async (e: Entry, reason: string | null) => {
    if (reason && !confirm(`تعليم «${e.name}» كـ«${reason}»؟ يبقى السجل ويظهر للمكتب للمراجعة.`)) return;
    setClosing(true);
    try {
      const res = await sendOrQueue({
        userId: user!.id, kind: 'close', label: `${reason ?? 'إعادة فتح'}: ${outboxLabel(e.kind, e.name, e.areaName)}`,
        endpoint: `/api/rep-field-survey/entries/${e.id}/close`, body: { reason, confirmer: coords ?? undefined, capturedAt: new Date().toISOString() },
      }, H);
      if (res.queued) { markLocal(e.id, { doneToday: true, closedReason: reason, hidden: false }); refreshOutbox(); alert(QUEUED_LINE); setViewing(null); return; }
      if (res.status >= 400 || !res.json?.success) throw new Error(res.json?.message || 'تعذّر الحفظ.');
      markLocal(e.id, { doneToday: true, closedReason: reason, hidden: false });
      setViewing(null);
      load();
    } catch (er: any) {
      alert(er.message);
    } finally {
      setClosing(false);
    }
  };

  // ── تعديل سجل (المندوب على سجلاته فقط) ──────────────────────────────────
  const [editing, setEditing]       = useState<Entry | null>(null);
  const [editForm, setEditForm]     = useState(EMPTY_FORM);
  const [editNear, setEditNear]     = useState<string[]>([]);
  const [editAddDoctors, setEditAddDoctors] = useState<NearbyRow[]>([]);
  // تعديل أطباء الصيدلية من نافذة تعديلها: id الطبيب ← الاسم والاختصاص الجديدان
  const [editDoctorNames, setEditDoctorNames] = useState<Record<number, { name: string; specialty: string }>>({});
  const [editCoords, setEditCoords] = useState<Coords | null>(null);
  const [editLoc, setEditLoc]       = useState<'idle' | 'loading' | 'error'>('idle');
  const [editLocError, setEditLocError] = useState('');
  const [editLiveAcc, setEditLiveAcc]   = useState<number | null>(null);
  const [editSaving, setEditSaving] = useState(false);
  // رجوع الهاتف يغلق النافذة المفتوحة ويبقى في الصفحة
  usePageBackHandler('rep-field-survey', [
    [editing, () => { if (!editSaving) setEditing(null); }],
    [otherAreaOpen, () => { if (!otherAreaBusy) setOtherAreaOpen(false); }],
    [viewing, () => setViewing(null)],
  ]);
  const [editError, setEditError]   = useState('');
  const [editPhoto, setEditPhoto]   = useState<{ blob: Blob; url: string } | null>(null);

  const openEdit = (e: Entry) => {
    setEditing(e);
    setEditForm({
      name: e.name,
      specialty: e.specialty ?? '',
      className: e.className ?? '',
      areaName: e.areaName,
      notes: e.notes ?? '',
      phone: e.phone ?? '',
    });
    setEditPhoto(null);
    setEditNear(e.nearPharmacies);
    setEditAddDoctors([]);
    setEditDoctorNames({});
    setEditCoords(null);
    setEditLoc('idle');
    setEditLocError('');
    setEditLiveAcc(null);
    setEditError('');
  };

  const captureEditLocation = async () => {
    setEditLoc('loading');
    setEditLocError('');
    setEditLiveAcc(null);
    try {
      setEditCoords(await captureBestLocation(setEditLiveAcc));
      setEditLoc('idle');
    } catch (e: any) {
      setEditCoords(null);
      setEditLoc('error');
      setEditLocError(e.message);
    }
  };

  const saveEdit = async () => {
    if (!editing) return;
    setEditError('');
    if (!editForm.name.trim()) { setEditError(editing.kind === 'doctor' ? 'اسم الطبيب مطلوب.' : 'اسم الصيدلية مطلوب.'); return; }
    if (!editForm.areaName.trim()) { setEditError('المنطقة مطلوبة.'); return; }

    const body: Record<string, unknown> = {
      name: editForm.name.trim(),
      areaName: editForm.areaName.trim(),
      notes: editForm.notes.trim() || null,
    };
    if (editing.kind === 'doctor') {
      body.specialty = editForm.specialty.trim() || null;
      body.className = editForm.className.trim() || null;
      body.nearPharmacies = editNear.filter(p => p.trim());
    } else {
      const addDoctors = editAddDoctors.filter(d => d.name.trim());
      if (addDoctors.length) body.addDoctors = addDoctors;
    }
    if (editCoords) {
      body.latitude = editCoords.latitude;
      body.longitude = editCoords.longitude;
      body.accuracy = editCoords.accuracy;
    }

    setEditSaving(true);
    try {
      if (editPhoto) body.photoUrl = await uploadPhoto(editPhoto.blob, H);
      const r = await fetch(`/api/rep-field-survey/entries/${editing.id}`, {
        method: 'PATCH', headers: H(), body: JSON.stringify(body),
      });
      const j = await r.json();
      if (!r.ok || !j.success) throw new Error(j.message || 'تعذّر حفظ التعديل.');

      // أسماء الأطباء المعدَّلة — كلٌّ عبر نفس مسار تعديل السجل (يتحقق الخادم من الصلاحية)
      const renames = editing.kind === 'pharmacy'
        ? nearbyOf(editing.id).flatMap(d => {
            const v = editDoctorNames[d.id];
            if (!v) return [];
            const patch: Record<string, unknown> = {};
            const name = v.name.trim();
            const specialty = v.specialty.trim();
            if (name && name !== d.name) patch.name = name;
            if (specialty !== (d.specialty ?? '')) patch.specialty = specialty || null;
            return Object.keys(patch).length ? [{ d, patch }] : [];
          })
        : [];
      const failed: string[] = [];
      for (const { d, patch } of renames) {
        try {
          const rr = await fetch(`/api/rep-field-survey/entries/${d.id}`, {
            method: 'PATCH', headers: H(), body: JSON.stringify(patch),
          });
          const jj = await rr.json();
          if (!rr.ok || !jj.success) throw new Error(jj.message);
        } catch (err: any) {
          failed.push(`${d.name}${err?.message ? ` (${err.message})` : ''}`);
        }
      }
      load();
      if (failed.length) {
        setEditDoctorNames({});
        setEditAddDoctors([]); // حُفظوا مع الصيدلية — لا يُعاد إرسالهم
        throw new Error(`حُفظت الصيدلية، لكن تعذّر تعديل الطبيب: ${failed.join('، ')}`);
      }
      setEditing(null);
    } catch (err: any) {
      setEditError(err.message);
    } finally {
      setEditSaving(false);
    }
  };

  // ── تصدير Excel ────────────────────────────────────────────────────────
  const exportExcel = () => {
    const rows = visible.map(e => ({
      'النوع': e.kind === 'doctor' ? 'طبيب' : 'صيدلية',
      'الاسم': e.name,
      'الاختصاص': e.specialty ?? '',
      'الكلاس': e.className ?? '',
      'الصيدليات القريبة': e.nearPharmacies.join('، '),
      'المنطقة الرئيسية': areaLinks[e.areaName]?.parent ?? e.areaName,
      'المنطقة الثانوية': areaLinks[e.areaName]?.parent ? e.areaName : '',
      'المندوب': e.repName ?? '',
      'الشركة': e.repName ? (repCompany.get(e.userId) ?? '') : '',
      'خط العرض': e.latitude,
      'خط الطول': e.longitude,
      'الدقة (م)': e.accuracy != null ? Math.round(e.accuracy) : '',
      'رابط الخريطة': mapsUrl(e.latitude, e.longitude),
      'تاريخ ووقت التسجيل': fmtDateTime(e.createdAt),
      'آخر تعديل': e.editedAt ? fmtDateTime(e.editedAt) : '',
      'الهاتف': e.phone ?? '',
      'الحالة': e.closedReason ?? 'موجود',
      'الصورة': e.photoUrl ? `${window.location.origin}${e.photoUrl}` : '',
      'ملاحظات': e.notes ?? '',
    }));
    const summary = [...areaSummary].sort(summaryCmp).map(a => ({
      'المنطقة الرئيسية': a.parent ?? a.area, 'المنطقة الثانوية': a.parent ? a.area : '', 'أطباء': a.doctors, 'صيدليات': a.pharmacies, 'الإجمالي': a.doctors + a.pharmacies,
    }));
    summary.push({
      'المنطقة الرئيسية': 'المجموع', 'المنطقة الثانوية': '',
      'أطباء': areaSummary.reduce((s, a) => s + a.doctors, 0),
      'صيدليات': areaSummary.reduce((s, a) => s + a.pharmacies, 0),
      'الإجمالي': areaSummary.reduce((s, a) => s + a.doctors + a.pharmacies, 0),
    });

    const wb = XLSX.utils.book_new();
    const sheetRows = isMarketer ? rows.map(({ 'النوع': _k, 'الاختصاص': _s, 'الكلاس': _c, 'الصيدليات القريبة': _n, ...r }) => r) : rows;
    const sheetSummary = isMarketer ? summary.map(({ 'أطباء': _d, ...r }) => r) : summary;
    XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(sheetRows), 'السجلات');
    XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(sheetSummary), 'الملخص حسب المنطقة');
    const stamp = new Date().toISOString().slice(0, 10);
    XLSX.writeFile(wb, `سيرفي_المندوب_${stamp}.xlsx`);
  };

  // ── عرض ────────────────────────────────────────────────────────────────
  const nameLabel = kind === 'doctor' ? 'اسم الطبيب' : 'اسم الصيدلية';
  const rowFlags: RowFlags = useMemo(() => ({ canMerge, canDelete, isRep, isMarketer, phone, userId: user?.id }), [canMerge, canDelete, isRep, isMarketer, phone, user?.id]);
  // مقبض ثابت: الصفوف لا تُرسم من جديد إلا حين يتغيّر سجلها
  const actions = useRef<RowActions>(null!);
  actions.current = {
    view: setViewing, edit: openEdit, remove: deleteEntry, rename: saveName,
    pick: e => setPicked(p => { const n = new Set(p); if (!n.delete(e.id)) n.add(e.id); return n; }),
  };

  const listRows = viewMode === 'list' && !loading ? visible.slice(0, limit).map((e, i) => {
    const head = areaHead(e, i);
    return (
      <SurveyListRow key={e.id} e={e} near={e.kind === 'pharmacy' ? nearbyOf(e.id).length : 0} flags={rowFlags} actions={actions}
        picked={picked.has(e.id)} pickOff={!!pickedKind && pickedKind !== e.kind} deleting={deletingId === e.id}
        head={head} headCount={head ? areaCounts.get(areaKey(e.areaName)) : undefined} />
    );
  }) : null;

  const statsGrid = (
    <>
    {filterNames.length > 0 && (
      <div className="rfs-stats-filter" role="status">
        <span>الأرقام حسب الفلتر: <strong>{filterNames.join(' · ')}</strong></span>
        <button type="button" className="btn btn--secondary btn--sm" onClick={() => { pickGroup(''); setRepFilter(''); setSearch(''); }}>عرض الكل</button>
      </div>
    )}
    <div className="stats-grid stats-grid--4">
          <div className="stat-card">
            <div className="stat-card-icon stat-card-icon--blue">∑</div>
            <div className="stat-card-body">
              <div className="stat-card-value">{cardTotals.all}</div>
              <div className="stat-card-label">إجمالي المسجَّل</div>
            </div>
          </div>
          {!isMarketer && (
            <div className="stat-card">
              <div className="stat-card-icon stat-card-icon--green">👨‍⚕️</div>
              <div className="stat-card-body">
                <div className="stat-card-value">{cardTotals.doctors}</div>
                <div className="stat-card-label">أطباء</div>
              </div>
            </div>
          )}
          <div className="stat-card">
            <div className="stat-card-icon stat-card-icon--purple">💊</div>
            <div className="stat-card-body">
              <div className="stat-card-value">{cardTotals.pharmacies}</div>
              <div className="stat-card-label">صيدليات</div>
            </div>
          </div>
          <div className="stat-card">
            <div className="stat-card-icon stat-card-icon--amber">📍</div>
            <div className="stat-card-body">
              <div className="stat-card-value">{cardTotals.areas}</div>
              <div className="stat-card-label">مناطق</div>
            </div>
          </div>
        </div>
    </>
  );

  return (
    <div className="page rfs-page">
      <div className={`page-header${isRep ? ' rfs-head--rep' : ''}`}>
        <div>
          <h1 className="page-title">{isMarketer ? 'سيرفي الصيدليات' : 'سيرفي المندوب العلمي'}</h1>
          <div className="page-subtitle">
            {isRep && mode === 'independent'
              ? `سيرفي مستقل: سجّل كل ${isMarketer ? 'الصيدليات' : 'الأطباء والصيدليات'} في مناطقك من جديد مع موقع كل اسم بدقة. تظهر لك سجلاتك فقط.`
              : isRep
              ? `سجّل ${isMarketer ? 'الصيدليات' : 'الأطباء والصيدليات'} في مناطقك، مع تحديد موقع كل اسم بدقة. تظهر لك أيضاً أسماء زملاء مكتبك المسجَّلة في نفس مناطقك، ويمكنكم تعديلها جميعاً.`
              : canRecord
              ? `سجّل ${isMarketer ? 'الصيدليات' : 'الأطباء والصيدليات'} بنفسك، مع تحديد موقع كل اسم بدقة. تظهر لك أيضاً سجلات مندوبي فريقك ويمكنك تعديلها.`
              : `السجلات الميدانية لمندوبي فريقك — للاطلاع${canExport ? ' والتصدير' : ''}.`}
            {canRecord && !(isRep && mode === 'independent') && (
              <strong className="rfs-edit-note">
                {isMarketer ? 'الصيدلية الموجودة في التطبيق عدّل معلوماتها ولا تضفها من جديد.' : 'الطبيب الموجود في التطبيق عدّل معلوماته ولا تضفه من جديد.'}
              </strong>
            )}
          </div>
        </div>
        <div className="rfs-actions">
          <button className="btn btn--secondary btn--sm" onClick={load} disabled={loading}>تحديث</button>
          {!isRep && user?.role !== 'team_leader' && reps.length > 0 && (
            <button className="btn btn--secondary btn--sm" onClick={() => setCompareOpen(true)}>مقارنة بالسيرفي السابق</button>
          )}
          {canExport && (
            <button className="btn btn--primary btn--sm" onClick={exportExcel} disabled={!visible.length}>تصدير Excel</button>
          )}
        </div>
      </div>

      {loadError && <div className="alert alert--error">{loadError}</div>}

      {user && <SurveyGeoCheck key={user.id} userId={user.id} capture={testLocation} located={!!coords} />}

      {campaign && canRecord && (
        <div className="alert rfs-campaign">
          <strong>📣 {campaign.name} جارٍ الآن</strong> — حتى {new Date(campaign.endsAt).toLocaleTimeString('ar-IQ', { timeZone: 'Asia/Baghdad', hour: '2-digit', minute: '2-digit' })}.
          {checklistOn
            ? <>{' '}افتح «📋 قائمة منطقتي» ومُرّ على كل اسم (✅ موجود أو ❌ مغلق)، وما لا تجده في القائمة سجّله من «➕ إدخال جديد».</>
            : <>{' '}سجّل كل طبيب وصيدلية في منطقتك — إن ظهر الاسم مسجَّلاً سابقاً فأكّده بدل إدخاله من جديد.</>}
        </div>
      )}

      <div className="tabs rfs-page-tabs">
        <button className={`tab ${pageTab === 'survey' ? 'tab--active' : ''}`} onClick={() => setPageTab('survey')}>📋 السيرفي</button>
        {canMerge && <button className={`tab ${pageTab === 'similar' ? 'tab--active' : ''}`} onClick={() => setPageTab('similar')}>🔍 الأسماء المتشابهة</button>}
        {!provinceRep && <button className={`tab ${pageTab === 'confirmations' ? 'tab--active' : ''}`} onClick={() => setPageTab('confirmations')}>✔ التأكيدات</button>}
      </div>

      {pageTab === 'similar' && canMerge && (
        <SurveyDuplicates entries={shown} links={areaLinks} loading={loading} saving={queued > 0} headers={H} scan={dupScan} doctorsOf={nearbyOf} onSaved={load} onRefresh={refreshQuietly}
          onlyRep={repFilter ? reps.find(r => r.userId === repFilter)?.name ?? 'مندوب واحد' : null} onAllReps={() => setRepFilter('')}
          onMerge={(ids, card) => { setMergeCard(card ?? []); setMergeIds(ids); }} apart={apart} onApartSaved={clearApart} onRename={saveName} onView={setViewing} onEdit={openEdit} notify={setToast} />
      )}

      {pageTab === 'confirmations' && !provinceRep && (
        <section className="card rfs-card">
          <div className="section-title">التأكيدات</div>
          <div className="rfs-muted" style={{ marginBottom: 8 }}>
            كل اسم أكّده مندوب (مَن، متى، وموقعه أثناء التأكيد). التأكيد الذي غيّر معلومات الاسم يظهر «بانتظار المراجعة»
            حتى يعتمده موظف المكتب أو مدير الشركة أو السوبر أدمن، أو يلغيه فتعود المعلومات القديمة.
          </div>
          <RepSurveyConfirmations apiBase="/api/rep-field-survey" headers={H} onChanged={load} />
        </section>
      )}

      {pageTab === 'survey' && <>

      {!canRecord && statsGrid}

      {/* ── نموذج التسجيل ── */}
      {canRecord && (
        <section className="card rfs-card rfs-record-card">
          {checklistOn && (
            <div className="tabs rfs-form-tabs">
              <button className={`tab ${formTab === 'new' ? 'tab--active' : ''}`} onClick={() => setFormTab('new')}>➕ إدخال جديد</button>
              <button className={`tab ${formTab === 'list' ? 'tab--active' : ''}`} onClick={() => { setFormTab('list'); if (!listArea && form.areaName) setListArea(form.areaName); }}>📋 قائمة منطقتي</button>
            </div>
          )}
          {(formTab === 'new' || !checklistOn) && <>
          <div className="rfs-card-head">
            <div className="section-title">تسجيل جديد</div>
            {!isMarketer && (
              <div className="tabs">
                <button className={`tab ${kind === 'doctor' ? 'tab--active' : ''}`} onClick={() => switchKind('doctor')}>طبيب</button>
                <button className={`tab ${kind === 'pharmacy' ? 'tab--active' : ''}`} onClick={() => switchKind('pharmacy')}>صيدلية</button>
              </div>
            )}
          </div>

          </>}

          {(!online || outbox.length > 0) && (
            <div className={`rfs-outbox ${online ? '' : 'rfs-outbox--off'}`}>
              <div className="rfs-outbox-head">
                <strong>{online ? '📤' : '📴 بدون إنترنت —'} {pendingCount > 0 ? `${pendingCount} بانتظار الإرسال` : online ? 'لا شيء بانتظار الإرسال' : 'ما تحفظه يبقى على هاتفك ويُرسل لاحقاً'}</strong>
                {pendingCount > 0 && online && <button className="btn btn--secondary btn--sm" onClick={flushNow}>إرسال الآن</button>}
              </div>
              {outbox.filter(i => i.status !== 'pending').map(i => (
                <div key={i.id} className="rfs-outbox-item">
                  <div>
                    <strong>{i.label}</strong>
                    <div className="rfs-muted">{i.status === 'dup' ? 'الاسم موجود مسبقاً — هل هو اسم مختلف؟' : `لم يُقبل: ${i.error ?? ''}`}</div>
                  </div>
                  <div className="rfs-outbox-actions">
                    {i.status === 'dup' && (
                      <button className="btn btn--primary btn--sm" onClick={async () => { await outboxRetry(i, { allowDuplicate: true }); await refreshOutbox(); flushNow(); }}>احفظه كجديد</button>
                    )}
                    {i.status === 'failed' && (
                      <button className="btn btn--secondary btn--sm" onClick={async () => { await outboxRetry(i); await refreshOutbox(); flushNow(); }}>إعادة المحاولة</button>
                    )}
                    <button className="btn btn--secondary btn--sm" onClick={async () => { if (confirm(`حذف «${i.label}» نهائياً؟`)) { await outboxRemove(i.id); refreshOutbox(); } }}>حذف</button>
                  </div>
                </div>
              ))}
            </div>
          )}

          {notice && (
            <div className="alert rfs-notice">
              <strong>{notice.confirmed ? 'تم تأكيد' : 'تم حفظ'} {notice.kind === 'doctor' ? 'الطبيب' : 'الصيدلية'} «{notice.name}»</strong>
              {notice.lines.map((l, i) => <div key={i} className="rfs-muted">{l}</div>)}
            </div>
          )}

          {formTab === 'list' && checklistOn && (
            <div className="rfs-checklist">
              <div className="rfs-checklist-controls">
                <select className="form-input" value={listArea} onChange={e => { setListArea(e.target.value); if (e.target.value) rememberArea(e.target.value); }}>
                  <option value="">اختر المنطقة…</option>
                  {listAreas.provinces.map(g => (
                    <Fragment key={g.province}>
                      {(g.main || g.center.length > 0) && <optgroup label={g.province}>{[...(g.main ? [g.main] : []), ...g.center].map(areaOption)}</optgroup>}
                      {(['qada', 'nahiya'] as const).map(l => g[l].length > 0 && <optgroup key={l} label={`${g.province}: ${LEVEL_MANY[l]}`}>{g[l].map(areaOption)}</optgroup>)}
                    </Fragment>
                  ))}
                  {listAreas.rest.map(areaOption)}
                </select>
                {!isMarketer && (
                  <select className="form-input" value={listKind} onChange={e => setListKind(e.target.value as 'all' | Kind)}>
                    <option value="all">الكل</option>
                    <option value="doctor">أطباء</option>
                    <option value="pharmacy">صيدليات</option>
                  </select>
                )}
                <label className="rfs-muted rfs-checklist-toggle">
                  <input type="checkbox" checked={listOpenOnly} onChange={e => setListOpenOnly(e.target.checked)} /> غير المنجز فقط
                </label>
                {!coords && locState !== 'loading' && (
                  <button className="btn btn--secondary btn--sm" onClick={captureLocation}>📍 رتّب حسب الأقرب لي</button>
                )}
              </div>
              {listArea && checklist.length > 0 && (
                <div className="rfs-checklist-progress">
                  <div className="rfs-checklist-bar"><span style={{ width: `${Math.round(100 * checklistDone / checklist.length)}%` }} /></div>
                  <strong>{campaign ? 'أنجزت في السيرفي' : 'أنجزت اليوم'} {checklistDone} من {checklist.length}</strong>
                </div>
              )}
              {!listArea ? (
                <div className="rfs-muted">اختر المنطقة لعرض الأطباء والصيدليات المسجّلين فيها. مُرّ عليهم واحداً واحداً: ✅ إن كان موجوداً، ❌ إن أُغلق أو لم تجده. ما لا تجده في القائمة سجّله من «إدخال جديد».</div>
              ) : checklist.length === 0 ? (
                <div className="rfs-muted">لا توجد أسماء مسجّلة في هذه المنطقة بعد — سجّلها من «إدخال جديد».</div>
              ) : (
                <div className="rfs-checklist-items">
                  {checklistShown.map(({ e, done, dist }) => (
                    <div key={e.id} className={`rfs-checklist-item ${done ? 'rfs-checklist-item--done' : ''} ${e.closedReason ? 'rfs-checklist-item--closed' : ''}`}>
                      <div className="rfs-checklist-main">
                        <strong>{done ? '✔ ' : ''}{e.kind === 'doctor' ? 'د. ' : 'ص. '}{e.name}</strong>
                        {e.closedReason && <span className="badge badge--red" style={{ marginInlineStart: 6 }}>{e.closedReason}</span>}
                        <div className="rfs-muted">
                          {e.kind === 'doctor'
                            ? <SurveyDetail e={e} />
                            : `${nearbyOf(e.id).length} طبيب قريب`}
                          {dist != null && <> · <span className={dist > 300 ? 'rfs-compare-far' : ''}>{dist < 1000 ? `${dist} م` : `${(dist / 1000).toFixed(1)} كم`}</span></>}
                          {' · '}<a href={mapsUrl(e.latitude, e.longitude)} target="_blank" rel="noreferrer">الخريطة</a>
                        </div>
                      </div>
                      <div className="rfs-checklist-actions">
                        <button className="btn btn--primary btn--sm" onClick={() => confirmFromList(e)}>✅ موجود</button>
                        {!e.closedReason && (
                          <select className="form-input rfs-close-select--sm" value="" disabled={closing}
                            onChange={ev => ev.target.value && markClosed(e, ev.target.value)}>
                            <option value="">❌ مغلق…</option>
                            {CLOSE_REASONS.map(r => <option key={r} value={r}>{r}</option>)}
                          </select>
                        )}
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}

          {(formTab === 'new' || !checklistOn) && <>
          <div className="rfs-form-grid">
            <div className="form-group rfs-m-full">
              <label className="form-label">{nameLabel} *</label>
              <input className="form-input" list={suggestOn ? undefined : (kind === 'doctor' ? 'rfs-doctor-names' : 'rfs-pharmacy-names')} value={form.name}
                onChange={e => setField('name', e.target.value)} onBlur={() => setSettledQ(typedQ)} />
              <div className="rfs-muted rfs-m-hide">{kind === 'doctor' ? 'اكتب الاسم مباشرة بدون «د.» أو «دكتور».' : 'اكتب الاسم مباشرة بدون كلمة «صيدلية».'} {suggestOn ? 'إن ظهر لك الاسم مسجَّلاً سابقاً فأكّده بدل إدخاله من جديد.' : 'إن ظهر الاسم ضمن الاقتراحات فاختره لتفادي تكرار نفس الاسم بصياغة مختلفة.'}</div>
              {queuedSame && <div className="rfs-suggest is-known" role="status"><div className="rfs-suggest-title">⚠ أنت سجّلت {kind === 'doctor' ? 'هذا الطبيب' : 'هذه الصيدلية'} قبل قليل، وهو على هاتفك بانتظار الإنترنت. لا حاجة لإعادة تسجيله.</div></div>}
              {showSuggest && (
                <div className={`rfs-suggest${known.length ? ' is-known' : ''}`} ref={suggestBox} role="status">
                  <div className="rfs-suggest-title">{known.length
                    ? `⚠ ${knownMine ? 'أنت سجّلت' : 'مندوب آخر سجّل'} ${kind === 'doctor' ? 'هذا الطبيب' : 'هذه الصيدلية'} سابقاً، فلا ${kind === 'doctor' ? 'تسجّله' : 'تسجّلها'} من جديد`
                    : <>هل تقصد {kind === 'doctor' ? 'هذا الطبيب' : 'هذه الصيدلية'}؟ (مسجَّل سابقاً)</>}</div>
                  {suggestList.map(s => {
                    const dist = distanceTo(s);
                    return (
                      <div className="rfs-suggest-item" key={s.id}>
                        <div>
                          <strong>{s.name}</strong>
                          <div className="rfs-muted">
                            {[s.areaName, ...(s.kind === 'doctor' ? [s.specialty, s.className ? `كلاس ${s.className}` : ''] : [])].filter(Boolean).join(' · ')}
                          </div>
                          {s.kind === 'doctor'
                            ? s.nearPharmacies.length > 0 && <div className="rfs-muted">الصيدليات: {s.nearPharmacies.join('، ')}</div>
                            : nearbyOf(s.id).length > 0 && <div className="rfs-muted">أطباء قريبون: {nearbyOf(s.id).map(d => d.name).join('، ')}</div>}
                          <div className="rfs-muted">
                            {s.userId === user?.id ? 'سجّلته أنت' : 'سُجّل'} · <span dir="ltr">{fmtShortDate(s.createdAt)}</span>{baghdadDay(s.createdAt) === baghdadDay(new Date()) && <> (اليوم <span dir="ltr">{fmtShortTime(s.createdAt)}</span>)</>}
                            {s.userId !== user?.id && s.confirmedByMe && ' · وأكّدته أنت'}
                            {dist != null && <> · يبعد عنك {dist} م</>}
                            {' · '}<a href={mapsUrl(s.latitude, s.longitude)} target="_blank" rel="noreferrer">موقعه</a>
                          </div>
                        </div>
                        <button type="button" className="btn btn--primary btn--sm" onClick={() => pickSuggestion(s)}>نعم، هذا هو</button>
                      </div>
                    );
                  })}
                  <div className="rfs-suggest-foot">
                    {knownMine && <button type="button" className="btn btn--secondary btn--sm" onClick={() => setField('name', '')}>صحيح، امسح الاسم</button>}
                    <button type="button" className="btn btn--secondary btn--sm" onClick={() => { setDismissedQ(typedQ); setNotSame(l => uniq([...l, ...known.map(x => x.e.id)])); rejectNear(suggestList.map(s => s.id)); }}>لا، {kind === 'doctor' ? 'طبيب' : 'صيدلية'} جديد{kind === 'doctor' ? '' : 'ة'}</button>
                  </div>
                </div>
              )}
            </div>
            <div className="form-group rfs-m-full">
              <label className="form-label">المنطقة *</label>
              {areaPickOnly && repAreaList
                ? repAreaSelect(form.areaName, v => { setField('areaName', v); if (v) rememberArea(v); })
                : <input className="form-input" list="rfs-area-options" value={form.areaName} onChange={e => { setField('areaName', e.target.value); if (areaOptions.includes(e.target.value)) rememberArea(e.target.value); }} />}
            </div>
            {kind === 'doctor' && (
              <>
                <div className="form-group">
                  <label className="form-label">الاختصاص</label>
                  {specialtySelect(form.specialty, v => setField('specialty', v))}
                </div>
                <div className="form-group">
                  <label className="form-label">الكلاس <span className="rfs-muted">(اختياري)</span></label>
                  <select className="form-input" value={form.className} onChange={e => setField('className', e.target.value)}>
                    <option value="" aria-label="بدون كلاس"></option>
                    {CLASS_OPTIONS.map(c => <option key={c} value={c}>{c}</option>)}
                  </select>
                </div>
              </>
            )}
            {/* الهاتف والصورة أُلغيا من النموذج حالياً (طلب المستخدم 12-09) — الخادم ما زال يقبلهما */}
            <div className="form-group rfs-span-full">
              {notesOpen || form.notes.trim() ? (
                <>
                  <label className="form-label">ملاحظات</label>
                  <input className="form-input" autoFocus={notesOpen && !form.notes} value={form.notes} onChange={e => setField('notes', e.target.value)} />
                </>
              ) : (
                <button type="button" className="rfs-add-more rfs-notes-toggle" onClick={() => setNotesOpen(true)}>+ إضافة ملاحظة</button>
              )}
            </div>
          </div>

          {kind === 'doctor' && (
            <div className="rfs-nearby">
              <div>
                <PharmacyFields value={doctorNear} onChange={setDoctorNear} placeholder="اسم الصيدلية القريبة" known={knownPharmacies} area={form.areaName} />
              </div>
            </div>
          )}

          {kind === 'pharmacy' && !isMarketer && (
            <div className="rfs-nearby">
              <div className="rfs-nearby-head">
                <div>
                  <div className="form-label">الأطباء القريبون من الصيدلية</div>
                  <div className="rfs-muted rfs-m-hide">يُحفظون في الأرشيف بنفس موقع الصيدلية. الطبيب المسجَّل مسبقاً بنفس الاسم يُربط بهذه الصيدلية.</div>
                </div>
                <button className="btn btn--secondary btn--sm" onClick={() => setNearby([...nearby, { name: '', specialty: '', className: '' }])}>+ إضافة طبيب</button>
              </div>
              {nearby.map((d, i) => (
                <Fragment key={i}>
                <div className="rfs-nearby-row">
                  <SurveyDoctorInput value={d.name} entryId={d.entryId} known={knownDoctors} area={form.areaName}
                    onType={name => setNearby(nearby.map((x, j) => j === i ? { ...x, name, entryId: undefined } : x))}
                    onPick={k => setNearby(nearby.map((x, j) => j === i ? { name: k.name, specialty: k.specialty || x.specialty, className: k.className || x.className, entryId: k.id } : x))} />
                  {specialtySelect(d.specialty, v => setNearby(nearby.map((x, j) => j === i ? { ...x, specialty: v } : x)), { placeholder: 'الاختصاص' })}
                  <select className="form-input" value={d.className}
                    onChange={e => setNearby(nearby.map((x, j) => j === i ? { ...x, className: e.target.value } : x))}>
                    <option value="">كلاس (اختياري)</option>
                    {CLASS_OPTIONS.map(c => <option key={c} value={c}>{c}</option>)}
                  </select>
                  <button className="btn btn--secondary btn--sm" title="حذف" onClick={() => setNearby(nearby.filter((_, j) => j !== i))}>✕</button>
                </div>
                {!d.entryId && nearbyKnown[i] && <div className="rfs-nearby-known" role="status">⚠ مسجَّل سابقاً ({nearbyKnown[i]!.e.areaName}). يُربط بهذه الصيدلية ولا يُكرَّر.</div>}
                </Fragment>
              ))}
              <button type="button" className="rfs-add-more" onClick={() => setNearby([...nearby, { name: '', specialty: '', className: '' }])}>
                + إضافة طبيب آخر قريب من الصيدلية
              </button>
            </div>
          )}

          {/* ── الموقع (إلزامي) ── */}
          <div className={`rfs-location ${coords ? 'rfs-location--ok' : locState === 'error' ? 'rfs-location--err' : ''}`}>
            <div className="rfs-location-text">
              {locState === 'loading' ? (
                <>
                  <strong>جارٍ تحديد الموقع بدقة…</strong>
                  <div className="rfs-muted">الدقة الحالية: {liveAcc != null ? `±${Math.round(liveAcc)} م` : 'بانتظار الإشارة'} · الهدف ±{TARGET_ACC_M} م</div>
                  {!online && <div className="rfs-muted">بدون إنترنت يحتاج الـGPS وقتاً أطول (حتى دقيقة) — قف في مكان مفتوح.</div>}
                </>
              ) : coords ? (
                <>
                  <strong>✓ تم تحديد الموقع</strong>
                  <div className="rfs-muted">
                    دقة ±{Math.round(coords.accuracy)} م ·{' '}
                    <a href={mapsUrl(coords.latitude, coords.longitude)} target="_blank" rel="noreferrer">عرض على الخارطة</a>
                  </div>
                </>
              ) : locState === 'error' ? (
                <span style={{ whiteSpace: 'pre-line' }}>{locError}</span>
              ) : (
                <span className="rfs-muted"><span className="rfs-m-hide">الموقع إلزامي — يُلتقط بقراءات متواصلة حتى تتحسن الدقة، وأفضل نتيجة عند الهاتف مع GPS مفعّل.</span><span className="rfs-m-only">الموقع إلزامي *</span></span>
              )}
            </div>
            <button className="btn btn--secondary btn--sm" onClick={captureLocation} disabled={locState === 'loading'}>
              {locState === 'loading' ? 'جارٍ التحديد…' : coords ? 'إعادة تحديد الموقع' : '📍 تحديد الموقع'}
            </button>
          </div>

          {dup && (
            <div className="alert rfs-dup">
              <strong>{dup.similar
                ? `⚠ يوجد اسم قريب من «${String(dup.body.name ?? '')}» مسجَّل سابقاً. هل هو ${dup.kind === 'doctor' ? 'الطبيب نفسه' : 'الصيدلية نفسها'}؟`
                : `⚠ ${dup.matches.some(m => m.mine) ? 'أنت سجّلت' : 'مندوب آخر سجّل'} «${String(dup.body.name ?? '')}» سابقاً:`}</strong>
              <ul className="rfs-dup-list">
                {dup.matches.map(m => (
                  <li key={m.id}>
                    {[m.name, m.areaName, m.specialty].filter(Boolean).join(' · ')}
                    {m.nearPharmacies.length > 0 && <span className="rfs-muted"> · ص: {m.nearPharmacies.join('، ')}</span>}
                  </li>
                ))}
              </ul>
              <div className="rfs-dup-actions">
                {dup.matches.map(m => (
                  <button key={`yes-${m.id}`} className="btn btn--primary btn--sm" disabled={saving} onClick={() => pickMatch(m)}>نعم، هذا هو{dup.matches.length > 1 ? ` («${m.name}»، ${m.areaName})` : ''}</button>
                ))}
                {dup.kind === 'doctor' && (dup.body.nearPharmacies as string[] | undefined)?.length ? dup.matches.map(m => (
                  <button key={m.id} className="btn btn--secondary btn--sm" disabled={saving} onClick={() => resolveDup({ mergeIntoId: m.id })}>
                    إضافة الصيدليات إلى «{m.name}»
                  </button>
                )) : null}
                <button className="btn btn--secondary btn--sm" disabled={saving} onClick={() => resolveDup('new')}>{dup.similar ? 'لا، احفظه كسجل جديد' : 'حفظه كسجل جديد'}</button>
                <button className="btn btn--secondary btn--sm" disabled={saving} onClick={() => setDup(null)}>تعديل الاسم</button>
              </div>
            </div>
          )}

          {confirming && (
            <div className="rfs-confirm">
              <strong>تأكيد {confirming.kind === 'doctor' ? 'الطبيب' : 'الصيدلية'} الموجود «{confirming.name}» — بدون إدخال جديد</strong>
              <div className="rfs-muted">
                {confirming.areaName}{confirming.userId === user?.id && ' · سجّلته أنت'}
                {confirming.kind === 'pharmacy' && nearby.some(d => d.name.trim()) && <> · سيُضاف الأطباء: {nearby.filter(d => d.name.trim()).map(d => d.name).join('، ')}</>}
              </div>
              <div className="rfs-muted">
                {Object.keys(confirmEdits).length
                  ? <>سيُحدَّث: <strong>{Object.keys(confirmEdits).map(k => EDIT_LABELS[k] ?? k).join('، ')}</strong></>
                  : 'الحقول أعلاه مملوءة ببيانات السجل — عدّل ما تحتاج قبل التأكيد.'}
              </div>
              <div>
                <button type="button" className="btn btn--secondary btn--sm" onClick={() => setConfirmMapOpen(o => !o)}>
                  {confirmMapOpen ? 'إخفاء الموقع' : '🗺️ عرض الموقع المحدد'}
                </button>
                {' '}<a className="rfs-muted" href={mapsUrl(confirming.latitude, confirming.longitude)} target="_blank" rel="noreferrer">فتح في Google Maps</a>
              </div>
              {confirmMapOpen && (
                <SurveyLocationPreview latitude={confirming.latitude} longitude={confirming.longitude}
                  label={confirming.name} kind={confirming.kind} me={coords} correcting={confirmMoveLoc} />
              )}
              <label>
                <input type="checkbox" checked={confirmMoveLoc} onChange={e => {
                  const on = e.target.checked;
                  setConfirmMoveLoc(on);
                  // التصحيح يعرض الخريطة بالموقعين ويلتقط موقعي الحالي تلقائياً
                  if (on) {
                    setConfirmMapOpen(true);
                    if (!coords && locState !== 'loading') captureLocation();
                  }
                }} />
                تصحيح موقعه إلى موقعي الحالي
                {confirmDist != null && <span className={confirmDist > 100 ? 'rfs-compare-far' : 'rfs-muted'}> (الموقع المسجَّل يبعد عنك {confirmDist} م)</span>}
              </label>
              {!confirmMoveLoc && (
                coords
                  ? <div className="rfs-muted">📍 موقعك الحالي محدد (±{Math.round(coords.accuracy)} م) — يُحفظ مع التأكيد.</div>
                  : locState === 'loading'
                  ? <div className="rfs-muted">جارٍ تحديد موقعك لحفظه مع التأكيد… الدقة: {liveAcc != null ? `±${Math.round(liveAcc)} م` : 'بانتظار الإشارة'}</div>
                  : <div className="rfs-muted">
                      {locError && <span style={{ whiteSpace: 'pre-line' }}>{locError} </span>}
                      <button type="button" className="btn btn--secondary btn--sm" onClick={captureLocation}>📍 تحديد موقعي (مطلوب للتأكيد)</button>
                    </div>
              )}
              {confirmMoveLoc && !coords && (
                locState === 'loading'
                  ? <div className="rfs-muted">جارٍ تحديد موقعك الحالي… الدقة: {liveAcc != null ? `±${Math.round(liveAcc)} م` : 'بانتظار الإشارة'}</div>
                  : <div className="rfs-muted">
                      {locError && <span style={{ whiteSpace: 'pre-line' }}>{locError} </span>}
                      <button type="button" className="btn btn--secondary btn--sm" onClick={captureLocation}>📍 تحديد موقعي الحالي</button>
                    </div>
              )}
              {confirmMoveLoc && coords && (
                <div className="rfs-muted">
                  الموقع الجديد محدد (دقة ±{Math.round(coords.accuracy)} م) — يظهر بالأخضر على الخريطة.{' '}
                  <button type="button" className="btn btn--secondary btn--sm" onClick={captureLocation}>إعادة التحديد</button>
                </div>
              )}
              {formError && <div className="alert alert--error">{formError}</div>}
              <div className="rfs-confirm-actions">
                <button className="btn btn--primary" onClick={sendConfirm} disabled={saving || !coords}>
                  {saving ? 'جارٍ التأكيد…' : 'تأكيد'}
                </button>
                <button className="btn btn--secondary" disabled={saving} onClick={cancelConfirm}>رجوع</button>
              </div>
            </div>
          )}

          {!confirming && formError && <div className="alert alert--error">{formError}</div>}

          {!confirming && (
            <div className="rfs-submit">
              <button className="btn btn--primary" onClick={submit} disabled={saving || !coords || !!dup}>
                {saving ? 'جارٍ الحفظ…' : `حفظ ${kind === 'doctor' ? 'الطبيب' : 'الصيدلية'}`}
              </button>
            </div>
          )}
          </>}
        </section>
      )}

      {/* ── إحصاء حسب المنطقة ── */}
      <section className="card rfs-card">
        <button
          type="button"
          onClick={() => setAreaSummaryOpen(o => !o)}
          aria-expanded={areaSummaryOpen}
          style={{ all: 'unset', cursor: 'pointer', display: 'flex', alignItems: 'center', gap: 8, width: '100%', boxSizing: 'border-box' }}
        >
          <span style={{ display: 'inline-block', transition: 'transform .15s', transform: areaSummaryOpen ? 'rotate(90deg)' : 'rotate(180deg)', fontSize: 12, opacity: 0.6 }}>▶</span>
          <span className="section-title" style={{ margin: 0 }}>{canRecord ? 'الإحصائيات' : isMarketer ? 'الإحصاء حسب المنطقة' : 'الإحصاء حسب المنطقة والاختصاص'}</span>
          <span style={{ marginInlineStart: 'auto', fontSize: 13, opacity: 0.7 }}>
            {scoped !== shown && 'الجدول بلا الفلتر: '}{totals.all} سجل{!isMarketer ? ` · ${totals.doctors} طبيب` : ''} · {totals.pharmacies} صيدلية · {areaSummary.length} منطقة
          </span>
        </button>
        {areaSummaryOpen && canRecord && <div style={{ marginTop: 10 }}>{statsGrid}</div>}
        {areaSummaryOpen && !isMarketer && (
          <div className="tabs" style={{ marginTop: 10 }}>
            <button className={`tab ${summaryTab === 'area' ? 'tab--active' : ''}`} onClick={() => { setSummaryTab('area'); setRenaming(null); }}>📍 حسب المنطقة</button>
            <button className={`tab ${summaryTab === 'specialty' ? 'tab--active' : ''}`} onClick={() => { setSummaryTab('specialty'); setRenaming(null); }}>🩺 حسب الاختصاص</button>
          </div>
        )}
        {canRenameArea && (
          <>
            <datalist id="rfs-area-names">{knownAreas.map(n => <option key={n} value={n} />)}</datalist>
          </>
        )}
        {areaSummaryOpen && summaryTab === 'specialty' && !isMarketer && canRenameArea && (
          <div style={{ marginTop: 10, display: 'flex', flexDirection: 'column', gap: 8 }}>
            <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
              <button type="button" className="btn btn--secondary btn--sm" disabled={mergeBusy} onClick={() => runAutoMerge(false)}>
                {mergeBusy && !mergePreview ? 'جارٍ الفحص…' : '🔀 توحيد الاختصاصات المتشابهة'}
              </button>
              <span className="rfs-muted" style={{ fontSize: 12.5 }}>يعرض الصيغ المختلفة لنفس الاختصاص واسمها الموحّد قبل التطبيق.</span>
            </div>
            {mergePreview && (
              <div style={{ border: '1px solid var(--c-border-light)', borderRadius: 10, padding: 10, background: 'var(--c-bg)' }}>
                {mergePreview.changes.length === 0 ? (
                  <div className="rfs-muted">كل الاختصاصات موحّدة — لا يوجد ما يُدمج.</div>
                ) : (
                  <>
                    <strong>سيُوحَّد {mergePreview.changes.length} صيغة ({mergePreview.changes.reduce((n, c) => n + c.count, 0)} طبيب):</strong>
                    <div style={{ maxHeight: 260, overflowY: 'auto', marginTop: 6 }}>
                      {Object.entries(mergePreview.changes.reduce<Record<string, { from: string; count: number }[]>>((acc, c) => {
                        (acc[c.to] ??= []).push({ from: c.from, count: c.count });
                        return acc;
                      }, {})).map(([to, list]) => (
                        <div key={to} style={{ padding: '4px 0', borderBottom: '1px dashed var(--c-border-light)', fontSize: 13 }}>
                          <strong>{to}</strong> ← <span className="rfs-muted">{list.map(x => `${x.from} (${x.count})`).join('، ')}</span>
                        </div>
                      ))}
                    </div>
                  </>
                )}
                {mergePreview.unmapped.length > 0 && (
                  <div style={{ marginTop: 8, fontSize: 13 }}>
                    <strong>لم يُفهم ({mergePreview.unmapped.length}) — صحّحها يدوياً بـ ✏️:</strong>{' '}
                    <span className="rfs-muted">{mergePreview.unmapped.map(x => `${x.name} (${x.count})`).join('، ')}</span>
                  </div>
                )}
                <div style={{ display: 'flex', gap: 8, marginTop: 10 }}>
                  {mergePreview.changes.length > 0 && (
                    <button type="button" className="btn btn--primary btn--sm" disabled={mergeBusy} onClick={() => runAutoMerge(true)}>
                      {mergeBusy ? 'جارٍ التوحيد…' : 'تطبيق التوحيد عند الكل'}
                    </button>
                  )}
                  <button type="button" className="btn btn--sm" disabled={mergeBusy} onClick={() => setMergePreview(null)}>إغلاق</button>
                </div>
              </div>
            )}
          </div>
        )}
        {!areaSummaryOpen ? null : summaryTab === 'specialty' && !isMarketer ? (
          specialtySummary.length === 0 && !loading ? (
            <div className="empty-row">لا يوجد أطباء بعد.</div>
          ) : (
            <div className="table-wrapper" style={{ marginTop: 10 }}>
              <table>
                <thead>
                  <tr>
                    <th><button type="button" className="rfs-sort" onClick={() => sortBy('name')}>الاختصاص{sortMark('name')}</button></th>
                    <th><button type="button" className="rfs-sort" onClick={() => sortBy('doctors')}>أطباء{sortMark('doctors')}</button></th>
                  </tr>
                </thead>
                <tbody>
                  {specialtySummary.map(x => (
                    <tr key={x.name}>
                      <td>{renameCell('specialty', x.name, x.name !== NO_SPECIALTY)}</td>
                      <td><strong>{x.doctors}</strong></td>
                    </tr>
                  ))}
                  <tr className="rfs-total-row">
                    <td>المجموع</td>
                    <td>{totals.doctors}</td>
                  </tr>
                </tbody>
              </table>
            </div>
          )
        ) : areaSummary.length === 0 && !loading ? (
          <div className="empty-row">لا توجد سجلات بعد.</div>
        ) : (
          <>
          <div className="rfs-sort-bar">
            <span className="rfs-muted">اضغط اسم المنطقة لعرض أسمائها ومواقعها. الترتيب:</span>
            {([['name', 'أبجدي'], ...(isMarketer ? [] : [['doctors', 'عدد الأطباء']]), ['pharmacies', 'عدد الصيدليات'], ['total', 'الإجمالي']] as [SummarySort, string][]).map(([by, label]) => (
              <button key={by} type="button" className={`btn btn--sm ${summarySort.by === by ? 'btn--primary' : 'btn--secondary'}`} aria-pressed={summarySort.by === by} onClick={() => sortBy(by)}>{label}{sortMark(by)}</button>
            ))}
            {areaGrouping.can && (
              <button type="button" className="btn btn--secondary btn--sm" style={{ marginInlineStart: 'auto' }} onClick={() => setGroupModal('')}>🌳 مناطق رئيسية وفرعية</button>
            )}
          </div>
          {canRenameArea && provinceTabs.length > 1 && (
            <div className="rfs-prov-tabs" role="group" aria-label="المحافظة">
              {[['', areaSummary.length] as [string, number], ...provinceTabs].map(([p, n]) => (
                <button key={p} type="button" aria-pressed={activeProvince === p} className={`${activeProvince === p ? 'is-on' : ''}${p === UNLINKED ? ' is-off' : ''}`} onClick={() => setProvinceTab(p)}>
                  {p === '' ? 'الكل' : p === UNLINKED ? 'غير مربوطة' : p} <small>{n}</small>
                </button>
              ))}
            </div>
          )}
          <div className="table-wrapper" style={{ marginTop: 10 }}>
            <table className="rfs-area-table">
              <thead>
                <tr>
                  <th><button type="button" className="rfs-sort" onClick={() => sortBy('name')}>المنطقة{sortMark('name')}</button></th>
                  {!isMarketer && <th><button type="button" className="rfs-sort" onClick={() => sortBy('doctors')}>أطباء{sortMark('doctors')}</button></th>}
                  <th><button type="button" className="rfs-sort" onClick={() => sortBy('pharmacies')}>صيدليات{sortMark('pharmacies')}</button></th>
                  <th><button type="button" className="rfs-sort" onClick={() => sortBy('total')}>الإجمالي{sortMark('total')}</button></th>
                </tr>
              </thead>
              <tbody>
                {visibleTree.map(a => {
                  const open = openAreas.has(a.key);
                  return (
                    <Fragment key={a.key}>
                      <tr>
                        <td>
                          {a.kids.length > 0 && (
                            <button type="button" className="rfs-tree-toggle" aria-expanded={open} title={open ? 'إخفاء المناطق الفرعية' : 'عرض المناطق الفرعية'}
                              onClick={() => setOpenAreas(s => { const n = new Set(s); if (!n.delete(a.key)) n.add(a.key); return n; })}>{open ? '▾' : '◂'}</button>
                          )}
                          {renameCell('area', a.area, !!a.own, () => setPlaces({ title: a.area, keys: [...(a.own ? [a.own.key] : []), ...a.kids.map(k => k.key)] }))}
                          {a.kids.length > 0 && <span className="rfs-tree-count">{a.kids.length} فرعية</span>}
                          {linkTag(a.own, !activeProvince)}
                          {areaGrouping.can && a.kids.length > 0 && (
                            <button type="button" className="rfs-tree-edit" title="تعديل المناطق الفرعية" onClick={() => setGroupModal(a.area)}>🌳</button>
                          )}
                        </td>
                        {!isMarketer && <td>{a.doctors}</td>}
                        <td>{a.pharmacies}</td>
                        <td><strong>{a.doctors + a.pharmacies}</strong></td>
                      </tr>
                      {open && a.own && a.kids.length > 0 && (
                        <tr className="rfs-child-row">
                          <td className="rfs-tree-child rfs-muted"><button type="button" className="rfs-area-open" onClick={() => setPlaces({ title: a.area, keys: [a.key] })}>مكتوبة «{a.area}» بلا تحديد</button></td>
                          {!isMarketer && <td>{a.own.doctors}</td>}
                          <td>{a.own.pharmacies}</td>
                          <td>{a.own.doctors + a.own.pharmacies}</td>
                        </tr>
                      )}
                      {open && a.kids.map(k => (
                        <tr key={k.key} className="rfs-child-row">
                          <td className="rfs-tree-child">{renameCell('area', k.area, true, () => setPlaces({ title: k.area, keys: [k.key] }))}{linkTag(k, false)}</td>
                          {!isMarketer && <td>{k.doctors}</td>}
                          <td>{k.pharmacies}</td>
                          <td>{k.doctors + k.pharmacies}</td>
                        </tr>
                      ))}
                    </Fragment>
                  );
                })}
                <tr className="rfs-total-row">
                  <td>المجموع</td>
                  {!isMarketer && <td>{visibleTree.reduce((n, a) => n + a.doctors, 0)}</td>}
                  <td>{visibleTree.reduce((n, a) => n + a.pharmacies, 0)}</td>
                  <td>{visibleTree.reduce((n, a) => n + a.doctors + a.pharmacies, 0)}</td>
                </tr>
              </tbody>
            </table>
          </div>
          </>
        )}
      </section>
      {groupModal !== null && (
        <SurveyAreaGroupModal rows={areaSummary} initialParent={groupModal} seeds={areaGrouping.seeds} onClose={() => setGroupModal(null)} onSave={saveAreaGroup} />
      )}

      {linking && (
        <SurveyAreaLinkModal name={linking.name} records={linking.records} link={linking.link} catalog={catalog} onSave={saveLink} onClose={closeLinking} />
      )}

      {places && (
        <SurveyAreaPlacesModal title={places.title} keys={places.keys} entries={shown} areas={areaSummary}
          place={[placesRow?.link?.province, placesRow?.parent].filter(Boolean).join(' ‹ ')}
          onLink={areaGrouping.can && placesRow ? () => {
            setPlaces(null);
            setLinking({ name: placesRow.area, records: placesRow.doctors + placesRow.pharmacies, link: placesRow.link });
          } : undefined}
          canMerge={canRenameArea} busy={renameBusy} covered={!!viewing} onClose={closePlaces} onDetails={setViewing}
          onMerge={(from, to) => submitRename({ field: 'area', from, to })} />
      )}

      {/* ── قائمة السجلات ── */}
      <section className="card rfs-card">
        <div className="rfs-list-controls">
          <div className="section-title">السجلات</div>
          <div className="rfs-filters">
            <div className="tabs">
              <button className={`tab ${viewMode === 'list' ? 'tab--active' : ''}`} onClick={() => setViewMode('list')}>📋 قائمة</button>
              <button className={`tab ${viewMode === 'map' ? 'tab--active' : ''}`} onClick={() => setViewMode('map')}>🗺️ خريطة</button>
              {trackOn && <button className={`tab ${viewMode === 'track' ? 'tab--active' : ''}`} onClick={() => setViewMode('track')}>🛣️ مسار المندوب</button>}
            </div>
            {viewMode !== 'track' && <>
            {reps.length > 1 && hasGroups && (
              <>
                <div className="tabs">
                  <button className={`tab ${groupBy === 'company' ? 'tab--active' : ''}`} onClick={() => { setGroupBy('company'); pickGroup(''); }}>🏢 حسب الشركة</button>
                  <button className={`tab ${groupBy === 'province' ? 'tab--active' : ''}`} onClick={() => { setGroupBy('province'); pickGroup(''); }}>📍 حسب المحافظة والمنطقة</button>
                </div>
                <SearchPicker label={groupBy === 'company' ? 'الشركة' : 'المحافظة أو المنطقة'} options={groupOptions} onChange={pickGroup}
                  value={areaFilter ? `a:${areaFilter.key}` : groupFilter && `g:${groupFilter}`} valueLabel={areaFilter?.name ?? groupFilter}
                  allLabel={groupBy === 'company' ? 'كل الشركات' : 'كل المحافظات والمناطق'} placeholder={groupBy === 'company' ? 'اكتب اسم الشركة…' : 'اكتب اسم المحافظة أو المنطقة…'} />
              </>
            )}
            {reps.length > 1 && (
              <select className="form-input" value={repFilter} onChange={e => setRepFilter(e.target.value ? Number(e.target.value) : '')}>
                <option value="">{groupFilter ? `كل مندوبي ${groupFilter}` : 'كل المندوبين'}</option>
                {hasGroups
                  ? repGroups.filter(([g]) => !groupFilter || g === groupFilter).map(([g, list]) => (
                    <optgroup key={g} label={`${g} (${list.length})`}>
                      {list.map(r => (
                        <option key={r.userId} value={r.userId}>
                          {r.userId === user?.id ? `${r.name} (أنا)` : r.name}
                          {groupBy === 'company' ? (r.province ? ` — ${r.province}` : '') : (r.company ? ` — ${r.company}` : '')}
                        </option>
                      ))}
                    </optgroup>
                  ))
                  : reps.map(r => (
                    <option key={r.userId} value={r.userId}>
                      {r.userId === user?.id ? `${r.name} (أنا)` : r.name}{r.company ? ` — ${r.company}` : ''}
                    </option>
                  ))}
              </select>
            )}
            {!isMarketer && (
              <div className="tabs">
                {(['all', 'doctor', 'pharmacy'] as const).map(k => (
                  <button key={k} className={`tab ${kindFilter === k ? 'tab--active' : ''}`} onClick={() => setKindFilter(k)}>
                    {k === 'all' ? 'الكل' : k === 'doctor' ? 'أطباء' : 'صيدليات'}
                  </button>
                ))}
              </div>
            )}
            {!isRep && viewMode === 'list' && (
              <div className="tabs" role="group" aria-label="الترتيب">
                {([['new', 'الأحدث'], ['name', 'أبجدي'], ['area', 'حسب المنطقة']] as const).map(([k, l]) => (
                  <button key={k} className={`tab ${listSort === k ? 'tab--active' : ''}`} aria-pressed={listSort === k} onClick={() => setListSort(k)}>{l}</button>
                ))}
              </div>
            )}
            <input className="form-input" placeholder="بحث بالاسم أو المنطقة أو الصيدلية…" value={search} onChange={e => setSearch(e.target.value)} />
            {isRep && !provinceRep && (
              <button type="button" className="btn btn--secondary btn--sm" title="اختيار منطقة ليست معيّنة لك لتسجيل السيرفي فيها فقط — لا تُعيَّن لك ولا تُحسب مبيعاً" onClick={() => setOtherAreaOpen(true)}>🗺️ منطقة أخرى</button>
            )}
            </>}
          </div>
        </div>
        {canMerge && viewMode === 'list' && <div className="rfs-muted rfs-list-hint">اضغط الاسم لتعديله، أو حدد اسمين أو أكثر لدمجها. التحديد يبقى إن غيّرت البحث.</div>}

        {viewMode === 'track' && trackOn ? (
          <Suspense fallback={<div className="empty-row">جارٍ التحميل…</div>}>
            <RepSurveyTrack token={token} initialRep={repFilter || null} />
          </Suspense>
        ) : loading ? (
          <div className="empty-row">جارٍ التحميل…</div>
        ) : visible.length === 0 ? (
          <div className="empty-row">{shown.length ? 'لا توجد نتائج مطابقة.' : 'لم يتم تسجيل أي اسم بعد.'}</div>
        ) : viewMode === 'map' ? (
          <RepFieldSurveyMap entries={visible} onEdit={openEdit} pharmacyOnly={isMarketer} />
        ) : (
          <>
          {/* الهاتف: بطاقة مضغوطة لكل اسم بدل جدول عريض يحتاج تمرير يمين/يسار */}
          {phone ? <div className="rfs-cards">{listRows}</div> : (
            <div className="table-wrapper rfs-table-desktop">
              <table>
                <thead>
                  <tr>
                    {canMerge && <th aria-label="تحديد"></th>}
                    {!isMarketer && <th>النوع</th>}
                    <th>الاسم</th>
                    <th>المنطقة</th>
                    <th>التفاصيل</th>
                    {!isRep && <th>المندوب</th>}
                    <th>الموقع</th>
                    <th>تاريخ ووقت التسجيل</th>
                    <th></th>
                  </tr>
                </thead>
                <tbody>{listRows}</tbody>
              </table>
            </div>
          )}
          {hasMore && <div ref={more} className="empty-row">يُعرض {limit} من {visible.length}…</div>}
          {pickedRows.length > 0 && <div style={{ height: 80 }} />}
          </>
        )}
      </section>

      </>}

      {/* على body: يبقى ظاهراً أسفل الشاشة أينما وصل التمرير */}
      {canMerge && ((pageTab === 'survey' && pickedRows.length > 0) || toast || queued > 0) && createPortal(
        <div className="rfs-dock" dir="rtl">
          {(toast || queued > 0) && (
            <div className={`rfs-dock-msg${toast?.bad ? ' is-bad' : ''}`} role={toast?.bad ? 'alert' : 'status'}>
              <span>{toast ? toast.text : 'جارٍ الحفظ…'}{toast && queued > 0 ? ` · يُحفظ ${queued}` : ''}</span>
              {toast?.undo && <button type="button" className="btn btn--secondary btn--sm" onClick={toast.undo}>تراجع</button>}
              {toast?.bad && <button type="button" className="btn btn--secondary btn--sm" onClick={() => setToast(null)}>إغلاق</button>}
            </div>
          )}
          {pageTab === 'survey' && pickedRows.length > 0 && (
            <div className="rfs-dock-bar">
              <b>محدد: {pickedRows.length}</b>
              <span className="rfs-pick-names">{pickedRows.map(e => e.name).join('، ')}</span>
              <button type="button" className="btn btn--primary btn--sm" disabled={pickedRows.length < 2} onClick={() => setMergeIds(pickedRows.map(e => e.id))}>دمج في اسم واحد</button>
              <button type="button" className="btn btn--secondary btn--sm" onClick={() => setPicked(new Set())}>إلغاء التحديد</button>
            </div>
          )}
        </div>, document.body)}
      {mergeRows.length > 1 && (
        <SurveyMergeModal rows={mergeRows} doctorsOf={nearbyOf} pharmaciesOf={pharmaciesOf} onClose={closeMerge} onMerge={mergeNow}
          onRemove={id => { setMergeIds(l => l.filter(x => x !== id)); setPicked(p => { const n = new Set(p); n.delete(id); return n; }); }} />
      )}

      {/* ── نافذة التفاصيل (للقراءة) ── */}
      {viewing && (
        <div className="modal-overlay rfs-modal-overlay" onClick={() => setViewing(null)}>
          <div className="modal rfs-modal" onClick={e => e.stopPropagation()}>
            <div className="modal-header">
              <h2>تفاصيل {viewing.kind === 'doctor' ? 'الطبيب' : 'الصيدلية'}</h2>
              <button className="modal-close" onClick={() => setViewing(null)}>✕</button>
            </div>
            <div className="modal-body">
              <dl className="rfs-details">
                <dt>الاسم</dt><dd>{viewing.name}</dd>
                <dt>النوع</dt><dd>{viewing.kind === 'doctor' ? 'طبيب' : 'صيدلية'}</dd>
                <dt>المنطقة</dt><dd>{viewing.areaName}</dd>
                <dt>المندوب</dt><dd>{viewing.repName ?? '—'}{repCompany.get(viewing.userId) ? ` · ${repCompany.get(viewing.userId)}` : ''}</dd>
                {viewing.kind === 'doctor' && <>
                  <dt>الاختصاص</dt><dd>{viewing.specialty || '—'}</dd>
                  <dt>الكلاس</dt><dd>{viewing.className || '—'}</dd>
                  <dt>الصيدليات القريبة</dt>
                  <dd>{viewing.nearPharmacies.length ? viewing.nearPharmacies.join('، ') : '—'}</dd>
                </>}
                <dt>الملاحظات</dt><dd>{viewing.notes || '—'}</dd>
                <dt>الهاتف</dt><dd>{viewing.phone ? <a href={`tel:${viewing.phone}`} dir="ltr">{viewing.phone}</a> : '—'}</dd>
                <dt>الحالة</dt><dd>{viewing.closedReason ? <span className="badge badge--red">{viewing.closedReason}{viewing.closedAt ? ` · ${fmtDateTime(viewing.closedAt)}` : ''}</span> : 'موجود'}</dd>
                {viewing.photoUrl && <><dt>الصورة</dt><dd><a href={viewing.photoUrl} target="_blank" rel="noreferrer"><img src={viewing.photoUrl} alt="" className="rfs-photo-view" /></a></dd></>}
                <dt>الموقع</dt>
                <dd>
                  {viewing.latitude.toFixed(6)}, {viewing.longitude.toFixed(6)}
                  {' · '}<a href={mapsUrl(viewing.latitude, viewing.longitude)} target="_blank" rel="noreferrer">عرض على الخارطة</a>
                </dd>
                <dt>دقة الموقع</dt><dd>{viewing.accuracy != null ? `±${Math.round(viewing.accuracy)} م` : '—'}</dd>
                <dt>تاريخ ووقت التسجيل</dt><dd>{fmtDateTime(viewing.createdAt)}</dd>
                <dt>آخر تعديل</dt>
                <dd>
                  {viewing.editedAt
                    ? `${fmtDateTime(viewing.editedAt)}${viewing.editedByName ? ` · بواسطة ${viewing.editedByName}` : ''}`
                    : 'لم يُعدَّل'}
                </dd>
              </dl>

              {viewing.kind === 'pharmacy' && !isMarketer && (
                <div className="rfs-nearby-view">
                  <div className="form-label">الأطباء القريبون ({nearbyOf(viewing.id).length})</div>
                  {nearbyOf(viewing.id).length === 0 ? (
                    <div className="rfs-muted">لا يوجد أطباء مسجلون قرب هذه الصيدلية.</div>
                  ) : (
                    <ul className="rfs-nearby-list">
                      {nearbyOf(viewing.id).map(d => (
                        <li key={d.id}>
                          <strong>{d.name}</strong>
                          <span className="rfs-muted"> · {[d.specialty, d.className].filter(Boolean).join(' · ') || 'بدون اختصاص/كلاس'}</span>
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              )}
            </div>
            <div className="modal-footer">
              {viewing.canEdit && (
                <button className="btn btn--secondary" onClick={() => { const e = viewing; setViewing(null); openEdit(e); }}>تعديل</button>
              )}
              {viewing.canEdit && (viewing.closedReason
                ? <button className="btn btn--secondary" disabled={closing} onClick={() => markClosed(viewing, null)}>إعادة فتح (موجود)</button>
                : <select className="form-input rfs-close-select" value="" disabled={closing} onChange={e => e.target.value && markClosed(viewing, e.target.value)}>
                    <option value="">❌ مغلق / غير موجود…</option>
                    {CLOSE_REASONS.map(r => <option key={r} value={r}>{r}</option>)}
                  </select>)}
              <button className="btn btn--primary" onClick={() => setViewing(null)}>إغلاق</button>
            </div>
          </div>
        </div>
      )}

      {compareOpen && (
        <RepSurveyCompareModal
          apiBase="/api/rep-field-survey"
          headers={H}
          reps={reps.filter(r => r.userId !== user?.id)}
          initialRepId={repFilter || null}
          onClose={() => setCompareOpen(false)}
          onChanged={load}
        />
      )}

      {otherAreaOpen && myAreas && (
        <div className="modal-overlay rfs-modal-overlay" onClick={() => !otherAreaBusy && setOtherAreaOpen(false)}>
          <div className="modal rfs-modal" style={{ maxWidth: 460, width: '94vw' }} onClick={e => e.stopPropagation()}>
            <div className="modal-header">
              <h2>🗺️ منطقة أخرى — للسيرفي فقط</h2>
              <button className="modal-close" onClick={() => setOtherAreaOpen(false)}>✕</button>
            </div>
            <div className="modal-body" style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
              <div className="rfs-muted" style={{ fontSize: 12 }}>
                تظهر لك أسماء الأطباء والصيدليات الموجودة في المنطقة كي لا تكرّر اسماً موجوداً. لا تُعيَّن لك ولا تُحسب لك مبيعاتها أو تفاصيلها.
              </div>
              {myAreas.extra.length > 0 && (
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
                  {myAreas.extra.map(a => (
                    <span key={a} className="badge" style={{ display: 'inline-flex', gap: 4, alignItems: 'center' }}>
                      {a}
                      <button type="button" className="btn btn--ghost btn--sm" style={{ padding: '0 4px' }} title="إزالة" onClick={() => removeOtherArea(a)}>✕</button>
                    </span>
                  ))}
                </div>
              )}
              <input className="form-input" autoFocus placeholder="ابحث عن اسم المنطقة…" value={otherAreaQ} onChange={e => setOtherAreaQ(e.target.value)} />
              <div style={{ maxHeight: '50vh', overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: 4 }}>
                {(() => {
                  const q = otherAreaQ.trim().replace(/[أإآ]/g, 'ا').replace(/ة/g, 'ه');
                  const norm = (x: string) => x.replace(/[أإآ]/g, 'ا').replace(/ة/g, 'ه');
                  const taken = new Set(repAreaList ?? []);
                  const list = myAreas.all.filter(a => !a.mine && !taken.has(a.name) && (!q || norm(a.name).includes(q) || norm(a.province ?? '').includes(q)));
                  if (!q && list.length > 60) return <div className="rfs-muted">اكتب جزءاً من اسم المنطقة ({list.length} منطقة).</div>;
                  if (!list.length) return <div className="rfs-muted">لا توجد منطقة بهذا الاسم — اختر من المناطق الموجودة فقط.</div>;
                  return list.slice(0, 80).map(a => (
                    <button key={a.name} type="button" className="btn btn--secondary btn--sm" disabled={otherAreaBusy}
                      style={{ justifyContent: 'space-between', display: 'flex' }} onClick={() => addOtherArea(a.name)}>
                      <span>{a.name}</span>{a.province && <span className="rfs-muted">{a.province}</span>}
                    </button>
                  ));
                })()}
              </div>
            </div>
          </div>
        </div>
      )}

      {/* اقتراحات الحقول — على مستوى الصفحة لتخدم نموذج التسجيل (المندوب)
          ونافذة التعديل (المندوب والمدير) معاً */}
      <datalist id="rfs-area-options">
        {areaSuggestions.map(a => <option key={a} value={a} />)}
      </datalist>
      <datalist id="rfs-doctor-names">
        {knownDoctorNames.map(n => <option key={n} value={n} />)}
      </datalist>
      <datalist id="rfs-pharmacy-names">
        {knownPharmacyNames.map(n => <option key={n} value={n} />)}
      </datalist>

      {/* ── نافذة التعديل ── */}
      {editing && (
        <div className="modal-overlay rfs-modal-overlay" onClick={() => !editSaving && setEditing(null)}>
          <div className="modal rfs-modal" onClick={e => e.stopPropagation()}>
            <div className="modal-header">
              <h2>تعديل {editing.kind === 'doctor' ? 'الطبيب' : 'الصيدلية'}</h2>
              <button className="modal-close" onClick={() => setEditing(null)} disabled={editSaving}>✕</button>
            </div>
            <div className="modal-body">
              {editing.userId !== user?.id && (
                <div className="alert rfs-notice">
                  هذا السجل مسجَّل لدى <strong>{editing.repName ?? 'زميل في مكتبك'}</strong>{isRep ? ' ضمن منطقة مشتركة معك' : ''} — تعديلك يظهر للجميع باسمك.
                </div>
              )}
              {editing.kind === 'pharmacy' && !isMarketer && (
                <div className="rfs-muted">تعديل الاسم أو المنطقة أو الموقع ينتقل إلى الأطباء المرتبطين بهذه الصيدلية بالاسم.</div>
              )}
              <div className="rfs-form-grid">
                <div className="form-group">
                  <label className="form-label">{editing.kind === 'doctor' ? 'اسم الطبيب' : 'اسم الصيدلية'} *</label>
                  <input className="form-input" list={editing.kind === 'doctor' ? 'rfs-doctor-names' : 'rfs-pharmacy-names'} value={editForm.name} onChange={e => setEditForm({ ...editForm, name: e.target.value })} />
                </div>
                <div className="form-group">
                  <label className="form-label">المنطقة *</label>
                  {areaPickOnly && repAreaList
                    ? repAreaSelect(editForm.areaName, v => setEditForm({ ...editForm, areaName: v }))
                    : <input className="form-input" list="rfs-area-options" value={editForm.areaName} onChange={e => setEditForm({ ...editForm, areaName: e.target.value })} />}
                </div>
                {editing.kind === 'doctor' && (
                  <>
                    <div className="form-group">
                      <label className="form-label">الاختصاص</label>
                      {specialtySelect(editForm.specialty, v => setEditForm({ ...editForm, specialty: v }))}
                    </div>
                    <div className="form-group">
                      <label className="form-label">الكلاس <span className="rfs-muted">(اختياري)</span></label>
                      <select className="form-input" value={editForm.className} onChange={e => setEditForm({ ...editForm, className: e.target.value })}>
                        <option value="" aria-label="بدون كلاس"></option>
                        {CLASS_OPTIONS.map(c => <option key={c} value={c}>{c}</option>)}
                      </select>
                    </div>
                  </>
                )}
                <div className="form-group rfs-span-full">
                  <label className="form-label">ملاحظات</label>
                  <input className="form-input" value={editForm.notes} onChange={e => setEditForm({ ...editForm, notes: e.target.value })} />
                </div>
              </div>

              {editing.kind === 'doctor' && (
                <div className="rfs-nearby">
                  <div className="form-label">الصيدليات القريبة</div>
                  <div style={{ marginTop: 8 }}>
                    <PharmacyFields value={editNear} onChange={setEditNear} placeholder="اسم الصيدلية القريبة" known={knownPharmacies} area={editForm.areaName} />
                  </div>
                </div>
              )}

              {editing.kind === 'pharmacy' && !isMarketer && (
                <div className="rfs-nearby">
                  <div className="rfs-nearby-head">
                    <div>
                      <div className="form-label">الأطباء القريبون ({nearbyOf(editing.id).length})</div>
                      {nearbyOf(editing.id).length ? (
                        <ul className="rfs-doctor-chips">
                          {nearbyOf(editing.id).map(d => (
                            editDoctorNames[d.id] !== undefined ? (
                              <li key={d.id} className="rfs-doctor-chip rfs-doctor-chip--editing">
                                <span>🩺</span>
                                <input
                                  className="rfs-doctor-chip-input"
                                  placeholder="اسم الطبيب"
                                  value={editDoctorNames[d.id].name}
                                  autoFocus
                                  onChange={e => setEditDoctorNames({ ...editDoctorNames, [d.id]: { ...editDoctorNames[d.id], name: e.target.value } })}
                                />
                                {specialtySelect(
                                  editDoctorNames[d.id].specialty,
                                  v => setEditDoctorNames({ ...editDoctorNames, [d.id]: { ...editDoctorNames[d.id], specialty: v } }),
                                  { className: 'rfs-spec-chip', placeholder: 'الاختصاص' },
                                )}
                                <button
                                  type="button"
                                  className="rfs-doctor-chip-btn"
                                  title="تراجع عن التعديل"
                                  onClick={() => { const next = { ...editDoctorNames }; delete next[d.id]; setEditDoctorNames(next); }}
                                >↶</button>
                              </li>
                            ) : (
                              <li key={d.id} className="rfs-doctor-chip">
                                <span>🩺 {d.name}</span>
                                {d.specialty && <span className="rfs-doctor-chip-sub">{d.specialty}</span>}
                                {d.canEdit && (
                                  <button
                                    type="button"
                                    className="rfs-doctor-chip-btn"
                                    title="تعديل اسم الطبيب واختصاصه"
                                    onClick={() => setEditDoctorNames({ ...editDoctorNames, [d.id]: { name: d.name, specialty: d.specialty ?? '' } })}
                                  >✎</button>
                                )}
                              </li>
                            )
                          ))}
                        </ul>
                      ) : (
                        <div className="rfs-muted">لا يوجد أطباء مرتبطون بعد.</div>
                      )}
                      <div className="rfs-muted">الطبيب الجديد يُحفظ بموقع الصيدلية؛ والمسجَّل مسبقاً بنفس الاسم يُربط بها فقط.</div>
                    </div>
                    <button type="button" className="btn btn--secondary btn--sm" onClick={() => setEditAddDoctors([...editAddDoctors, { name: '', specialty: '', className: '' }])}>+ إضافة طبيب</button>
                  </div>
                  {editAddDoctors.map((d, i) => (
                    <div className="rfs-nearby-row" key={i}>
                      <SurveyDoctorInput value={d.name} entryId={d.entryId} known={knownDoctors} area={editForm.areaName}
                    onType={name => setEditAddDoctors(editAddDoctors.map((x, j) => j === i ? { ...x, name, entryId: undefined } : x))}
                    onPick={k => setEditAddDoctors(editAddDoctors.map((x, j) => j === i ? { name: k.name, specialty: k.specialty || x.specialty, className: k.className || x.className, entryId: k.id } : x))} />
                      {specialtySelect(d.specialty, v => setEditAddDoctors(editAddDoctors.map((x, j) => j === i ? { ...x, specialty: v } : x)), { placeholder: 'الاختصاص' })}
                      <select className="form-input" value={d.className}
                        onChange={e => setEditAddDoctors(editAddDoctors.map((x, j) => j === i ? { ...x, className: e.target.value } : x))}>
                        <option value="">كلاس (اختياري)</option>
                        {CLASS_OPTIONS.map(c => <option key={c} value={c}>{c}</option>)}
                      </select>
                      <button type="button" className="btn btn--secondary btn--sm" title="حذف" onClick={() => setEditAddDoctors(editAddDoctors.filter((_, j) => j !== i))}>✕</button>
                    </div>
                  ))}
                </div>
              )}

              <div className={`rfs-location ${editLoc === 'error' ? 'rfs-location--err' : editCoords ? 'rfs-location--ok' : ''}`}>
                <div className="rfs-location-text">
                  {editLoc === 'loading' ? (
                    <>
                      <strong>جارٍ تحديد الموقع بدقة…</strong>
                      <div className="rfs-muted">الدقة الحالية: {editLiveAcc != null ? `±${Math.round(editLiveAcc)} م` : 'بانتظار الإشارة'}</div>
                    </>
                  ) : editCoords ? (
                    <>
                      <strong>✓ سيُحفظ الموقع الجديد</strong>
                      <div className="rfs-muted">دقة ±{Math.round(editCoords.accuracy)} م</div>
                    </>
                  ) : editLoc === 'error' ? (
                    <span style={{ whiteSpace: 'pre-line' }}>{editLocError}</span>
                  ) : (
                    <>
                      <span>الموقع الحالي محفوظ.</span>
                      <div className="rfs-muted">
                        <a href={mapsUrl(editing.latitude, editing.longitude)} target="_blank" rel="noreferrer">عرض على الخارطة</a>
                      </div>
                    </>
                  )}
                </div>
                <button className="btn btn--secondary btn--sm" onClick={captureEditLocation} disabled={editLoc === 'loading'}>
                  {editLoc === 'loading' ? 'جارٍ التحديد…' : '📍 إعادة تحديد الموقع'}
                </button>
              </div>

              {editError && <div className="alert alert--error">{editError}</div>}
            </div>
            <div className="modal-footer">
              <button className="btn btn--secondary" onClick={() => setEditing(null)} disabled={editSaving}>إلغاء</button>
              <button className="btn btn--primary" onClick={saveEdit} disabled={editSaving}>
                {editSaving ? 'جارٍ الحفظ…' : 'حفظ التعديل'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
