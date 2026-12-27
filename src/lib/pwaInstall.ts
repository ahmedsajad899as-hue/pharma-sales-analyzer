// ════════════════════════════════════════════════════════════════════════════
// pwaInstall — حالة تنزيل التطبيق على شاشة الهاتف: التقاط زر التثبيت الجاهز في
// أندرويد/كمبيوتر (beforeinstallprompt) من لحظة الإقلاع، ومعرفة نوع الجهاز والمتصفح
// حتى يعرض InstallGuide الخطوات الصحيحة له.
// ════════════════════════════════════════════════════════════════════════════
import { useSyncExternalStore } from 'react';

export const OPEN_GUIDE_EVENT = 'open-install-guide';

let promptEvent: any = null;
let installed = false;
let version = 0;
const subs = new Set<() => void>();
const changed = () => { version++; subs.forEach(f => f()); };

if (typeof window !== 'undefined') {
  window.addEventListener('beforeinstallprompt', (e: any) => { e.preventDefault(); promptEvent = e; changed(); });
  window.addEventListener('appinstalled', () => { promptEvent = null; installed = true; changed(); });
}

export const isStandalone = () =>
  (navigator as any).standalone === true || !!window.matchMedia?.('(display-mode: standalone)').matches;

export type Browser = 'safari' | 'ios-chrome' | 'ios-other' | 'in-app' | 'chrome' | 'samsung' | 'firefox' | 'other';
export interface Device { os: 'ios' | 'android' | 'desktop'; ipad: boolean; browser: Browser; safariVersion: number; label: string }

export function detectDevice(ua = navigator.userAgent, touchPoints = navigator.maxTouchPoints || 0): Device {
  // الآيباد يعرّف نفسه ماك منذ iPadOS 13 — يفرّقه اللمس
  const ipad = /iPad/.test(ua) || (/Macintosh/.test(ua) && touchPoints > 1);
  const os = ipad || /iPhone|iPod/.test(ua) ? 'ios' : /Android/.test(ua) ? 'android' : 'desktop';
  const inApp = /FBAN|FBAV|Instagram|Viber|Telegram|Line\/|Snapchat|TikTok|musical_ly/i.test(ua) || (os === 'android' && /; wv\)/.test(ua));
  let browser: Browser = 'other';
  if (os === 'ios') {
    browser = /CriOS/.test(ua) ? 'ios-chrome' : /FxiOS|EdgiOS|OPiOS|OPT\/|GSA|DuckDuckGo/.test(ua) ? 'ios-other'
      : inApp || !/Safari\//.test(ua) ? 'in-app' : 'safari';
  } else if (inApp) browser = 'in-app';
  else if (/SamsungBrowser/.test(ua)) browser = 'samsung';
  else if (/Firefox/.test(ua)) browser = 'firefox';
  else if (/Chrome\//.test(ua)) browser = 'chrome';
  // رقم نظام الآيفون في UA مجمّد منذ iOS 26، أما Version/ فيبقى صحيحاً
  const safariVersion = Number(/Version\/(\d+)/.exec(ua)?.[1] || 0);
  const names: Record<Browser, string> = {
    safari: 'سفاري', 'ios-chrome': 'كروم', 'ios-other': 'متصفح آخر', 'in-app': 'متصفح داخل تطبيق', chrome: 'كروم',
    samsung: 'متصفح سامسونج', firefox: 'فايرفوكس', other: 'متصفح آخر',
  };
  const label = `${ipad ? 'آيباد' : os === 'ios' ? 'آيفون' : os === 'android' ? 'أندرويد' : 'كمبيوتر'} · ${names[browser]}${browser === 'safari' && safariVersion ? ` ${safariVersion}` : ''}`;
  return { os, ipad, browser, safariVersion, label };
}

export const openInstallGuide = () => window.dispatchEvent(new Event(OPEN_GUIDE_EVENT));

/** يفتح نافذة التثبيت الجاهزة. false = غير متاحة أو رفضها المستخدم. */
export async function promptInstall(): Promise<boolean> {
  const e = promptEvent;
  if (!e) return false;
  promptEvent = null; // الحدث يُستعمل مرة واحدة
  changed();
  try {
    await e.prompt();
    return (await e.userChoice).outcome === 'accepted';
  } catch { return false; }
}

export function useInstallState() {
  useSyncExternalStore(cb => { subs.add(cb); return () => subs.delete(cb); }, () => version);
  const mobile = detectDevice().os !== 'desktop';
  return {
    canPrompt: !!promptEvent,
    installed,
    /** هل نعرض زر «تثبيت التطبيق» في القائمة */
    offer: !isStandalone() && !installed && (mobile || !!promptEvent),
  };
}
