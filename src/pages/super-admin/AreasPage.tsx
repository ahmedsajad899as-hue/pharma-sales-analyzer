import { memo, useCallback, useDeferredValue, useEffect, useMemo, useRef, useState } from 'react';
import type { DragEvent, ReactNode } from 'react';
import { useSuperAdmin } from '../../context/SuperAdminContext';
import { Modal, Spinner, UI, btnStyle } from './OfficesPage';
import { areaKey, areaLevel, areaTreeInfo, compareAreaNames, LEVELS, LEVEL_MANY, LEVEL_ONE, withoutProvince, type AreaLevel } from '../../lib/areaTree';
import GeneralAreasPanel from './GeneralAreasPanel';
import PendingSaleAreasPanel from './PendingSaleAreasPanel';
import { AreaMergeLogPanel, AreaScanPanel } from './AreaCleanupPanel';

interface Area { id: number; name: string; parentId?: number | null; provinceId: number | null; provinceConflict?: string | null; subProvinceId: number | null; userId: number | null; user?: { username: string } | null; needsReview?: boolean; adminLevel?: string | null; }
interface Province { id: number; name: string; sortOrder?: number; }
interface SubProvince { id: number; name: string; provinceId: number; sortOrder?: number; }
interface MergeSuggestion { a: { id: number; name: string; sales: number }; b: { id: number; name: string; sales: number } }
// اقتراح مناطق فرعية لمنطقة رئيسية (server/lib/areaHierarchy.js) — id فارغ = اسم دُمج سابقاً وسيُنشأ
interface HierSuggestion { parentId: number; parentName: string; provinceId: number | null; children: { id: number | null; name: string; source: 'known' | 'name' | 'merged'; sure: boolean }[] }
interface ReviewQueueItem extends Area { suggestions: { id: number; name: string; score: number }[] }
interface PharmacyVisitDetail { repName: string | null; pharmacyName: string; visitDate: string }
interface DeleteInfo { id: number; name: string; usage: Record<string, number>; total: number; blocking: boolean; pharmacyVisitDetails: PharmacyVisitDetail[] }
interface UndoMove { label: string; items: { id: number; provinceId: number | null; subProvinceId: number | null }[] }
// مصدر المنطقة — يُستنتج في السيرفر من السجلات المرتبطة بها (server/lib/areaOrigins.js).
interface OriginSummary { kind: string; target: string; label: string; targetLabel: string; rep: string | null; place: string | null; account: string | null; first: string | null; count: number; others: string[] }
interface NamedCount { name: string; n: number }
interface OriginGroup { key: string; kind: string; target: string; label: string; targetLabel: string; count: number; first: string | null; last: string | null; reps: NamedCount[]; places: NamedCount[]; accounts: NamedCount[]; files: NamedCount[]; repCount: number; placeCount: number }

type Sel = 'all' | 'none' | number;
type SubTab = 'all' | 'direct' | number;
type Flag = 'review' | 'conflict' | 'legacy' | null;
type Section = { key: string; title: string | null; onOpen?: () => void; areas: Area[] };

// توست خفيف — نفس النمط المستخدم في UsersPage.tsx، معزول هنا لأن هذه صفحة مستقلة.
function showToast(msg: string, color: string = '#16a34a') {
  // إجراءات متتالية (المراجعة بالكيبورد مثلاً): الجديد يحلّ محل السابق بدل التراكم فوقه.
  document.getElementById('ar-toast')?.remove();
  const el = document.createElement('div');
  el.id = 'ar-toast';
  el.textContent = msg;
  Object.assign(el.style, {
    position: 'fixed', top: '24px', left: '50%', transform: 'translateX(-50%)',
    background: color, color: '#fff', padding: '10px 22px', borderRadius: '10px',
    fontSize: '14px', fontWeight: '700', zIndex: '99999', direction: 'rtl',
    boxShadow: '0 4px 20px rgba(0,0,0,0.25)', opacity: '0', transition: 'opacity .15s',
  } as CSSStyleDeclaration);
  document.body.appendChild(el);
  requestAnimationFrame(() => { el.style.opacity = '1'; });
  setTimeout(() => { el.style.opacity = '0'; setTimeout(() => el.remove(), 200); }, 1800);
}

const USAGE_LABELS: Record<string, string> = {
  sales: 'مبيعات', plans: 'خطط شهرية', doctors: 'أطباء', pharmacies: 'صيدليات',
  pharmacyVisits: 'زيارات صيدليات', sciReps: 'مناديب علميون', reps: 'مناديب',
  assignments: 'مستخدمون معيّنون', surveyDoctors: 'سجلات سيرفي', fieldSurvey: 'سجلات سيرفي المندوب',
};

// البحث يتجاهل الهمزات والتاء المربوطة و«ال» — فـ«كراده» تجد «الكرادة».
const normAr = (s: string): string =>
  s.trim().toLowerCase()
    .replace(/[أإآٱ]/g, 'ا')
    .replace(/ة/g, 'ه')
    .replace(/ى/g, 'ي')
    .replace(/[ـً-ٟ]/g, '')
    .replace(/(^|\s)ال/g, '$1')
    .replace(/\s+/g, ' ')
    .trim();

const arCollator = new Intl.Collator('ar');

// ألوان مصادر المناطق: [لون النص، الخلفية]
const ORIGIN_COLORS: Record<string, [string, string]> = {
  mercato: ['#c2410c', '#fff7ed'], office: ['#1d4ed8', '#eff6ff'], condition: ['#0e7490', '#ecfeff'],
  returns: ['#b91c1c', '#fef2f2'], manual: ['#475569', '#f1f5f9'],
  dofied: ['#6d28d9', '#f5f3ff'], excel: ['#0f766e', '#f0fdfa'], merged: ['#0f766e', '#f0fdfa'],
  telegram: ['#0369a1', '#f0f9ff'], app: ['#15803d', '#f0fdf4'],
  doctor: ['#7e22ce', '#faf5ff'], pharmacy: ['#047857', '#ecfdf5'], survey: ['#a16207', '#fefce8'], field_survey: ['#a16207', '#fefce8'],
};
const originColor = (kind: string) => ORIGIN_COLORS[kind] ?? ['#475569', '#f1f5f9'];
// «ملف ميركاتو» للمبيعات؛ «دوفايد · زيارة طبيب» للزيارات — نوع الزيارة يفرق عند الدمج.
const originTitle = (o: { label: string; target: string; targetLabel: string }) =>
  o.target === 'doctorVisit' || o.target === 'pharmacyVisit' ? `${o.label} · ${o.targetLabel}` : o.label;
const placeWord = (target: string, kind: string) =>
  target === 'doctorVisit' || kind === 'doctor' ? 'الطبيب' : target === 'record' && (kind === 'survey' || kind === 'field_survey') ? '' : 'الصيدلية';
const fmtDay = (d: string | null) => (d ? new Date(d).toLocaleDateString('ar-IQ', { year: 'numeric', month: 'short', day: 'numeric' }) : '');

function originTooltip(o: OriginSummary): string {
  const lines = [`المصدر: ${originTitle(o)}`];
  if (o.rep) lines.push(`المندوب: ${o.rep}`);
  if (o.place) lines.push(`${placeWord(o.target, o.kind)}: ${o.place}`);
  if (o.account) lines.push(`الحساب: ${o.account}`);
  if (o.first) lines.push(`أول ظهور: ${fmtDay(o.first)}`);
  if (o.others.length) lines.push(`مصادر أخرى: ${[...new Set(o.others)].join('، ')}`);
  return lines.join('\n');
}

// شارة صغيرة: «ميركاتو · علي حسن» — تحت اسم المنطقة في البطاقة وطابور المراجعة.
function OriginTag({ o, big = false }: { o: OriginSummary; big?: boolean }) {
  const [fg, bg] = originColor(o.kind);
  const who = o.rep ?? o.place ?? o.account;
  return (
    <span className={`ar-origin${big ? ' is-big' : ''}`} title={originTooltip(o)}>
      <b style={{ color: fg, background: bg }}>{originTitle(o)}</b>
      {who && <span>{who}</span>}
    </span>
  );
}

// كلمات لا تميّز مكاناً عن آخر، فلا يُعدّ اشتراكها تشابهاً في «أسماء قريبة».
const GENERIC_WORDS = new Set(['حي', 'منطقه', 'قرب', 'شارع', 'سوق', 'مدينه', 'قضاء', 'ناحيه', 'محله']);
const nameWords = (key: string) => key.split(' ').filter(w => w.length >= 3 && !GENERIC_WORDS.has(w));

// مناطق بغداد قد تحمل قسماً من محافظة سابقة (صفوف نُقلت قبل تصفير القسم) — تُعامل «بلا قسم».
const effectiveSubId = (a: Area, subById: Map<number, SubProvince>): number | null => {
  if (a.subProvinceId == null) return null;
  const s = subById.get(a.subProvinceId);
  return s && s.provinceId === a.provinceId ? s.id : null;
};

const CSS = `
.ar-busy { position: fixed; top: 0; left: 0; right: 0; height: 3px; z-index: 2000; overflow: hidden; background: #e0e7ff; }
.ar-busy::after { content: ''; position: absolute; inset: 0; width: 35%; background: #4f46e5; animation: ar-slide 1s ease-in-out infinite; }
@keyframes ar-slide { from { transform: translateX(300%); } to { transform: translateX(-120%); } }
@keyframes ar-fade { from { opacity: 0; transform: translateY(5px); } to { opacity: 1; transform: none; } }
@keyframes ar-pulse { 0% { box-shadow: 0 0 0 0 rgba(79,70,229,.55); } 100% { box-shadow: 0 0 0 12px rgba(79,70,229,0); } }
@keyframes ar-flash { 0%, 55% { background: #dcfce7; border-color: #22c55e; } 100% { background: #fff; border-color: #e2e8f0; } }
@keyframes ar-drawer { from { transform: translateX(-100%); } to { transform: none; } }
@keyframes ar-pop { from { opacity: 0; transform: scale(.97) translateY(6px); } to { opacity: 1; transform: none; } }

.ar-head { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; margin-bottom: 10px; }
.ar-search { position: relative; flex: 1; min-width: 240px; }
.ar-search input { width: 100%; box-sizing: border-box; height: 38px; padding: 0 12px 0 42px; border-radius: 9px; border: 1.5px solid #e2e8f0; background: #f8fafc; font-size: 14px; direction: rtl; outline: none; color: #1e293b; transition: border-color .15s, background .15s, box-shadow .15s; }
.ar-search input:focus { border-color: #818cf8; background: #fff; box-shadow: 0 0 0 3px rgba(99,102,241,.13); }
.ar-search-x { position: absolute; top: 50%; left: 10px; transform: translateY(-50%); width: 26px; height: 26px; border-radius: 50%; border: none; background: #e2e8f0; color: #475569; cursor: pointer; font-size: 11px; }

.ar-head .ar-btn { height: 38px; padding: 0 14px; border-radius: 9px; font-size: 12.5px; }
.ar-pills { display: flex; gap: 6px; flex-wrap: wrap; margin-bottom: 12px; }
.ar-pill { display: inline-flex; align-items: center; gap: 8px; height: 30px; padding: 0 11px; border-radius: 8px; border: 1px solid #e2e8f0; background: #fff; color: #475569; font-size: 12.5px; font-weight: 600; cursor: pointer; white-space: nowrap; transition: border-color .12s, background .12s; }
.ar-pill:hover { border-color: #a5b4fc; }
.ar-pill b { font-size: 13px; color: #0f172a; }
.ar-pill.is-active { background: #eef2ff; border-color: #6366f1; color: #3730a3; }

.ar-layout { display: grid; grid-template-columns: 252px minmax(0, 1fr); gap: 20px; align-items: start; }
.ar-rail { position: sticky; top: 4px; max-height: calc(100vh - 150px); overflow-y: auto; scrollbar-width: thin; padding: 2px; }
.ar-tiles { display: grid; grid-template-columns: 1fr 1fr; gap: 6px; }
.ar-tile { display: flex; align-items: center; justify-content: space-between; gap: 6px; height: 36px; min-width: 0; padding: 0 9px; border-radius: 8px; border: 1px solid #e2e8f0; background: #fff; font-size: 12.5px; font-weight: 600; color: #1e293b; cursor: pointer; transition: border-color .12s, opacity .15s; }
.ar-tile > span:first-child { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.ar-tile:hover { border-color: #a5b4fc; }
.ar-tile.is-zero { color: #94a3b8; background: #f8fafc; }
.ar-tile-n { flex-shrink: 0; font-size: 11px; font-weight: 700; opacity: .72; }
.ar-tile-wide { grid-column: 1 / -1; }
.ar-tile.is-active { background: #4f46e5 !important; border-color: #4f46e5 !important; color: #fff !important; }
.ar-tile.is-active .ar-tile-n { opacity: 1; }
.ar-tile.is-dim { opacity: .38; }
.ar-tile.is-drop { outline: 2px dashed #4f46e5; outline-offset: 1px; transform: scale(1.05); }
.ar-tile.is-pulse { animation: ar-pulse .9s ease-out; }
.ar-rail-hint { margin-top: 8px; font-size: 11.5px; font-weight: 700; color: #4f46e5; padding: 0 2px; }

.ar-panel { min-width: 0; animation: ar-fade .18s ease-out; }
.ar-panel-head { display: flex; align-items: center; justify-content: space-between; gap: 10px; flex-wrap: wrap; margin-bottom: 10px; min-height: 30px; }
.ar-link { background: none; border: none; color: #4f46e5; cursor: pointer; font-size: 12px; font-weight: 600; padding: 4px 6px; border-radius: 6px; }
.ar-link:hover { background: #eef2ff; }

.ar-tabs { display: inline-flex; gap: 2px; padding: 3px; background: #f1f5f9; border-radius: 10px; margin-bottom: 12px; max-width: 100%; overflow-x: auto; }
.ar-tab { height: 30px; padding: 0 12px; border: 1px solid transparent; border-radius: 8px; background: transparent; color: #475569; font-size: 12.5px; font-weight: 600; cursor: pointer; white-space: nowrap; transition: background .12s, color .12s; }
.ar-tab:hover { color: #1e293b; }
.ar-tab small { font-size: 11px; opacity: .7; margin-inline-start: 4px; }
.ar-tab.is-active { background: #fff; color: #4338ca; box-shadow: 0 1px 3px rgba(15,23,42,.13); }
.ar-tab.is-drop { outline: 2px dashed #4f46e5; background: #eef2ff; }

.ar-group + .ar-group { margin-top: 18px; }
.ar-sec { display: flex; align-items: center; gap: 8px; margin-bottom: 8px; font-size: 12.5px; font-weight: 700; color: #475569; }
.ar-sec button:not(.ar-link) { background: none; border: none; padding: 0; font: inherit; color: inherit; cursor: pointer; }
.ar-sec button:hover { color: #4f46e5; }
.ar-sec small { font-size: 11px; font-weight: 600; color: #94a3b8; }
.ar-sec i { flex: 1; height: 1px; background: #eef1f6; }

.ar-chips { display: grid; grid-template-columns: repeat(auto-fill, minmax(200px, 1fr)); grid-auto-flow: dense; gap: 7px; align-items: start; }
.ar-title { font-size: 15px; font-weight: 700; color: #0f172a; }
.ar-title small { margin-inline-start: 6px; font-size: 12px; font-weight: 500; color: #64748b; }
.ar-chip { min-width: 0; background: #fff; border: 1px solid #e2e8f0; border-radius: 8px; transition: border-color .12s, background .12s; }
.ar-chip:hover { border-color: #a5b4fc; }
.ar-chip.is-open { grid-column: 1 / -1; border-color: #c7d2fe; }
.ar-chip-row { display: flex; align-items: center; gap: 4px; min-height: 38px; padding-inline-end: 6px; border-radius: 8px; }
.ar-chip-row[draggable="true"] { cursor: grab; }
.ar-chip-row.is-checked { background: #eef2ff; }
.ar-chip-row.is-merge-from { background: #fef2f2; box-shadow: inset 0 0 0 1.5px #f87171; border-radius: 8px; }
.ar-chip-row.is-merge-from .ar-chip-name { text-decoration: line-through; }
.ar-chip-row.is-merge-to { background: #f0fdf4; box-shadow: inset 0 0 0 1.5px #4ade80; border-radius: 8px; }
.ar-merge { display: flex; align-items: flex-end; gap: 10px; flex-wrap: wrap; padding: 10px 12px; margin-bottom: 14px; border: 1px solid #e2e8f0; border-radius: 11px; background: #f8fafc; }
.ar-merge-field { flex: 1 1 170px; min-width: 0; display: flex; flex-direction: column; gap: 4px; font-size: 12px; font-weight: 600; }
.ar-merge-field.is-from { color: #b91c1c; }
.ar-merge-field.is-to { color: #15803d; }
.ar-merge-field .ar-select { width: 100%; }
.ar-merge-note { flex-basis: 100%; font-size: 12.5px; color: #475569; }
.ar-chip-row.is-flash { animation: ar-flash 1.8s ease-out; }
.ar-chip-main { flex: 1; min-width: 0; min-height: 38px; padding: 5px 11px; padding-inline-end: 2px; background: none; border: none; text-align: start; cursor: pointer; color: #1e293b; font-size: 13px; font-weight: 600; direction: rtl; }
.ar-chip-main:hover { box-shadow: none !important; transform: none !important; }
.ar-chip-main:hover .ar-chip-name { color: #4338ca; }
.ar-chip-line { display: flex; align-items: center; gap: 6px; min-width: 0; }
.ar-chip-name { flex: 1; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; min-width: 0; }
.ar-chip-n { flex-shrink: 0; font-size: 11.5px; font-weight: 500; color: #64748b; font-variant-numeric: tabular-nums; }
.ar-chip-row.is-main .ar-chip-name { font-weight: 800; }
.ar-more { flex-shrink: 0; display: inline-flex; align-items: center; gap: 5px; height: 26px; padding: 0 8px; border: none; border-radius: 6px; background: #f1f5f9; color: #475569; font-size: 11.5px; font-weight: 700; cursor: pointer; }
.ar-more:hover { background: #e0e7ff; color: #3730a3; }
.ar-caret { flex-shrink: 0; transition: transform .15s; }
.is-open > .ar-chip-row .ar-caret, .ar-fold.is-open > .ar-fold-head .ar-caret { transform: rotate(180deg); }
.ar-kidlist { display: grid; grid-template-columns: repeat(auto-fill, minmax(170px, 1fr)); gap: 2px 8px; padding: 6px 8px 8px; border-top: 1px solid #eef1f6; background: #f8fafc; border-radius: 0 0 8px 8px; }
.ar-kidlist .ar-chip-row, .ar-kidlist .ar-chip-main { min-height: 32px; }
.ar-kidlist .ar-chip-main { font-size: 12.5px; font-weight: 500; }

.ar-lines { border: 1px solid #e2e8f0; border-radius: 10px; background: #fff; overflow: hidden; }
.ar-line { display: grid; grid-template-columns: 18px minmax(130px, 1.1fr) minmax(110px, 1fr) auto; align-items: center; gap: 10px; min-height: 44px; padding: 5px 12px; }
.ar-line.is-review { grid-template-columns: 18px minmax(130px, 1fr) auto; }
.ar-line.is-review .ar-origin { margin-top: 3px; font-weight: 500; }
.ar-line + .ar-line { border-top: 1px solid #f1f5f9; }
.ar-line:hover { background: #f8fafc; }
.ar-line.is-checked { background: #eef2ff; }
.ar-line .ar-origin { margin-top: 0; font-size: 11.5px; }
.ar-line .ar-check { opacity: 1; }
.ar-line-name { min-width: 0; padding: 0; background: none; border: none; text-align: start; font-size: 13px; font-weight: 600; color: #1e293b; cursor: pointer; overflow-wrap: anywhere; }
.ar-line-name:hover { color: #4338ca; }
.ar-line-acts { display: flex; align-items: center; gap: 6px; justify-content: flex-end; flex-wrap: wrap; }
.ar-line-acts .ar-select { width: 140px; height: 30px; }
.ar-btn { height: 30px; max-width: 240px; padding: 0 11px; border-radius: 7px; border: 1px solid #cbd5e1; background: #fff; color: #334155; font-size: 12px; font-weight: 600; cursor: pointer; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.ar-btn:hover:not(:disabled) { border-color: #818cf8; color: #3730a3; background: #eef2ff; }
.ar-btn:disabled { opacity: .5; cursor: default; }
.ar-btn.is-primary { background: #4f46e5; border-color: #4f46e5; color: #fff; }
.ar-btn.is-primary:hover:not(:disabled) { background: #4338ca; color: #fff; }

.ar-fold { border-bottom: 1px solid #f1f5f9; }
.ar-fold-head { display: flex; align-items: center; gap: 10px; width: 100%; min-height: 46px; padding: 0 18px; background: none; border: none; cursor: pointer; text-align: start; font-size: 13px; font-weight: 600; color: #1e293b; }
.ar-fold-head:hover { background: #f8fafc; }
.ar-fold-head small { flex: 1; min-width: 0; text-align: end; font-size: 12px; font-weight: 500; color: #64748b; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.ar-fold-body { padding: 2px 18px 16px; }
.ar-origin { display: flex; align-items: center; gap: 4px; min-width: 0; margin-top: 3px; font-size: 10.5px; color: #475569; }
.ar-origin b { flex-shrink: 0; padding: 0 5px; border-radius: 5px; font-weight: 700; line-height: 16px; }
.ar-origin > span { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; min-width: 0; }
.ar-origin.is-big { font-size: 12px; margin: 0 0 12px; }
.ar-origin.is-big b { line-height: 20px; padding: 0 7px; }
.ar-src + .ar-src { border-top: 1px solid #f1f5f9; }
.ar-src-head { display: flex; align-items: center; gap: 8px; width: 100%; min-height: 36px; padding: 0; background: none; border: none; cursor: pointer; text-align: start; font-size: 12px; color: #64748b; }
.ar-src-head b { padding: 1px 7px; border-radius: 6px; font-size: 12px; }
.ar-src-head .ar-src-date { margin-inline-start: auto; }
.ar-src.is-open .ar-caret { transform: rotate(180deg); }
.ar-src-body { padding: 0 0 10px; }
.ar-src-row { display: flex; gap: 6px; margin-top: 6px; font-size: 12px; line-height: 1.6; color: #1e293b; }
.ar-src-row > span:first-child { flex-shrink: 0; width: 62px; color: #94a3b8; font-size: 11.5px; }
.ar-src-row small { color: #94a3b8; font-size: 10.5px; }
.ar-under { display: block; margin-top: 2px; font-size: 10.5px; color: #64748b; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.ar-subs { display: flex; flex-wrap: wrap; gap: 6px; margin-bottom: 9px; }
.ar-sub { display: inline-flex; align-items: center; gap: 6px; padding: 4px 10px; border: 1px solid #e2e8f0; border-radius: 7px; background: #f8fafc; color: #1e293b; font-size: 12px; font-weight: 600; }
.ar-sub button { background: none; border: none; padding: 0; color: #64748b; cursor: pointer; font-size: 11px; }
.ar-hier { border: 1px solid #e2e8f0; border-radius: 12px; padding: 11px 13px; }
.ar-hier + .ar-hier { margin-top: 10px; }
.ar-hier label { display: inline-flex; align-items: center; gap: 6px; padding: 4px 9px; border: 1px solid #e2e8f0; border-radius: 8px; font-size: 12.5px; cursor: pointer; }
.ar-hier label.is-on { background: #f0fdf4; border-color: #86efac; }
.ar-check { flex-shrink: 0; width: 18px; height: 18px; padding: 0; border-radius: 5px; border: 1.5px solid #cbd5e1; background: #fff; color: #fff; font-size: 11px; line-height: 1; cursor: pointer; opacity: 0; transition: opacity .12s; }
.ar-chip-row:hover .ar-check, .ar-check:focus-visible, .ar-chips.has-selection .ar-check { opacity: 1; }
.ar-check.is-on { background: #4f46e5; border-color: #4f46e5; opacity: 1; }

.ar-add { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; padding: 10px 12px; margin-bottom: 14px; border: 1.5px dashed #86efac; border-radius: 11px; background: #f0fdf4; font-size: 13px; color: #166534; }
.ar-add .ar-input { flex: 1 1 200px; width: auto; min-width: 0; color: #0f172a; background: #fff; }
.ar-add-note { flex-basis: 100%; display: flex; align-items: center; gap: 8px; flex-wrap: wrap; font-size: 12.5px; color: #92400e; }
.ar-select { height: 32px; padding: 0 8px; border-radius: 8px; border: 1px solid #cbd5e1; background: #fff; font-size: 12.5px; direction: rtl; color: #1e293b; max-width: 190px; }
.ar-empty { padding: 34px 16px; text-align: center; font-size: 13px; color: #94a3b8; border: 1.5px dashed #e2e8f0; border-radius: 12px; }

.ar-dock { position: sticky; bottom: 10px; z-index: 6; display: flex; align-items: center; gap: 10px; flex-wrap: wrap; margin-top: 14px; padding: 9px 14px; border-radius: 12px; background: #1e293b; color: #f1f5f9; font-size: 12.5px; font-weight: 600; box-shadow: 0 10px 26px rgba(15,23,42,.28); animation: ar-pop .16s ease-out; }
.ar-dock button.ar-dock-btn { background: rgba(255,255,255,.12); border: none; color: #fff; height: 28px; padding: 0 11px; border-radius: 7px; font-size: 12px; font-weight: 600; cursor: pointer; }
.ar-dock button.ar-dock-btn:hover { background: rgba(255,255,255,.22); }

.ar-menu-wrap { position: relative; }
.ar-menu { position: absolute; top: calc(100% + 6px); inset-inline-end: 0; z-index: 30; width: 300px; padding: 6px; background: #fff; border: 1px solid #e2e8f0; border-radius: 12px; box-shadow: 0 14px 34px rgba(15,23,42,.17); animation: ar-pop .14s ease-out; }
.ar-menu button { display: flex; gap: 10px; width: 100%; padding: 8px 10px; background: none; border: none; border-radius: 8px; cursor: pointer; text-align: start; }
.ar-menu button:hover:not(:disabled) { background: #f1f5f9; }
.ar-menu button:disabled { opacity: .5; cursor: default; }
.ar-menu b { display: block; font-size: 13px; color: #1e293b; font-weight: 600; }
.ar-menu small { display: block; font-size: 11px; color: #64748b; margin-top: 1px; }

.ar-scrim { position: fixed; inset: 0; z-index: 900; background: rgba(15,23,42,.22); }
.ar-drawer { position: fixed; top: 0; bottom: 0; left: 0; z-index: 901; width: min(390px, 100vw); box-sizing: border-box; overflow-y: auto; background: #fff; direction: rtl; box-shadow: 8px 0 34px rgba(15,23,42,.2); animation: ar-drawer .2s ease-out; }
.ar-dr-head { position: sticky; top: 0; z-index: 2; padding: 16px 18px 14px; background: #fff; border-bottom: 1px solid #eef1f6; }
.ar-dr-sec { padding: 14px 18px; border-bottom: 1px solid #f1f5f9; }
.ar-dr-title { margin-bottom: 8px; font-size: 12px; font-weight: 700; color: #64748b; }
.ar-grid-pick { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 5px; }
.ar-pick { height: 30px; padding: 0 5px; border-radius: 8px; border: 1px solid #e2e8f0; background: #fff; color: #334155; font-size: 11.5px; font-weight: 600; cursor: pointer; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; transition: border-color .12s, background .12s; }
.ar-pick:hover:not(:disabled) { border-color: #818cf8; background: #eef2ff; }
.ar-pick.is-on { background: #4f46e5; border-color: #4f46e5; color: #fff; }
.ar-pick:disabled { cursor: default; }
.ar-input { width: 100%; box-sizing: border-box; height: 36px; padding: 0 11px; border-radius: 9px; border: 1px solid #cbd5e1; font-size: 13px; direction: rtl; outline: none; }
.ar-input:focus { border-color: #818cf8; box-shadow: 0 0 0 3px rgba(99,102,241,.13); }
.ar-result { display: flex; align-items: center; justify-content: space-between; gap: 8px; width: 100%; padding: 7px 10px; background: none; border: none; border-radius: 8px; cursor: pointer; font-size: 12.5px; color: #1e293b; text-align: start; }
.ar-result:hover:not(:disabled) { background: #fef3c7; }
.ar-result small { flex-shrink: 0; font-size: 11px; color: #94a3b8; }
.ar-option { display: flex; align-items: flex-start; gap: 10px; width: 100%; padding: 8px 10px; margin-top: 6px; background: #fff; border: 1px solid #fecaca; border-radius: 9px; cursor: pointer; text-align: start; }
.ar-option:hover:not(:disabled) { background: #fff7f7; border-color: #f87171; }
.ar-option b { display: block; font-size: 12.5px; color: #1e293b; font-weight: 700; }
.ar-option small { display: block; font-size: 11px; line-height: 1.5; color: #64748b; margin-top: 1px; }

.ar-deck-wrap { position: fixed; inset: 0; z-index: 950; display: flex; align-items: center; justify-content: center; padding: 16px; background: rgba(15,23,42,.5); }
.ar-deck { width: 100%; max-width: 520px; max-height: 92vh; box-sizing: border-box; overflow-y: auto; background: #fff; border-radius: 18px; direction: rtl; box-shadow: 0 24px 60px rgba(15,23,42,.3); animation: ar-pop .18s ease-out; }
.ar-progress { height: 5px; background: #eef2ff; overflow: hidden; }
.ar-progress div { height: 100%; background: #4f46e5; transition: width .25s ease; }
.ar-sug { display: flex; align-items: center; gap: 10px; width: 100%; padding: 9px 12px; margin-bottom: 6px; background: #fff; border: 1px solid #e2e8f0; border-radius: 10px; cursor: pointer; text-align: start; font-size: 13.5px; font-weight: 600; color: #1e293b; transition: border-color .12s, background .12s; }
.ar-sug:hover:not(:disabled) { border-color: #2dd4bf; background: #f0fdfa; }
.ar-sug kbd, .ar-kbd { display: inline-block; min-width: 16px; padding: 0 5px; border: 1px solid #cbd5e1; border-bottom-width: 2px; border-radius: 5px; background: #f8fafc; font-family: inherit; font-size: 10.5px; line-height: 17px; text-align: center; color: #64748b; }
.ar-bar { width: 58px; height: 5px; border-radius: 3px; background: #e2e8f0; overflow: hidden; flex-shrink: 0; }
.ar-bar div { height: 100%; background: #14b8a6; }

@media (max-width: 767px) {
  .ar-layout { grid-template-columns: minmax(0, 1fr); gap: 12px; }
  .ar-rail { position: static; max-height: none; overflow-x: auto; }
  .ar-tiles { display: flex; }
  .ar-tile { flex-shrink: 0; }
  .ar-tile-wide { grid-column: auto; }
  .ar-rail-hint { display: none; }
  .ar-chips, .ar-kidlist { grid-template-columns: repeat(auto-fill, minmax(145px, 1fr)); }
  .ar-line, .ar-line.is-review { grid-template-columns: 18px minmax(0, 1fr); padding: 9px 12px; }
  .ar-line > :nth-child(n+3) { grid-column: 2; justify-content: flex-start; }
}
@media (hover: none) { .ar-check { opacity: 1; } }
@media (prefers-reduced-motion: reduce) {
  .ar-panel, .ar-dock, .ar-menu, .ar-drawer, .ar-deck, .ar-tile.is-pulse, .ar-chip-row.is-flash { animation: none; }
}
`;

// خيارات «نقل إلى…» نفسها في شريط التحديد ومراجعة المناطق. القيمة: '__none' | 'p' | 'p:s'
function ProvinceOptions({ provinces, subProvinces }: { provinces: Province[]; subProvinces: SubProvince[] }) {
  return (
    <>
      {provinces.map(p => {
        const subs = subProvinces.filter(s => s.provinceId === p.id);
        if (subs.length === 0) return <option key={p.id} value={p.id}>{p.name}</option>;
        return (
          <optgroup key={p.id} label={p.name}>
            <option value={p.id}>{p.name} (بلا قسم)</option>
            {subs.map(s => <option key={s.id} value={`${p.id}:${s.id}`}>{p.name} - {s.name}</option>)}
          </optgroup>
        );
      })}
      <option value="__none">بلا محافظة</option>
    </>
  );
}

const parseTarget = (val: string): { provinceId: number | null; subProvinceId: number | null } => {
  if (val === '__none') return { provinceId: null, subProvinceId: null };
  const [p, s] = val.split(':').map(Number);
  return { provinceId: p, subProvinceId: s ?? null };
};

// ── إضافة منطقة داخل المحافظة المفتوحة — تُحفظ معتمدة، والنموذج يبقى مفتوحاً لإضافة غيرها ──
type AddResult = { ok: boolean; existing?: { id: number; name: string; provinceId: number | null; parentId: number | null } };
function AddAreaForm({ province, provinces, subs, defaultSub, busy, onAdd, onOpen, onClose }: {
  province: Province; provinces: Province[]; subs: SubProvince[]; defaultSub: number | ''; busy: boolean;
  onAdd: (name: string, subProvinceId: number | null, adopt: boolean, level: AreaLevel | null) => Promise<AddResult>; onOpen: (id: number) => void; onClose: () => void;
}) {
  const [name, setName] = useState('');
  const [sub, setSub] = useState<number | ''>(defaultSub);
  const [clash, setClash] = useState<AddResult['existing'] | null>(null);
  // يُعرف من الاسم، ويمكن تغييره قبل الإضافة
  const [picked, setPicked] = useState<AreaLevel | null>(null);
  const guess = areaLevel(name, province.name);
  const inputRef = useRef<HTMLInputElement>(null);
  const submit = async (value: string, adopt = false) => {
    if (!value.trim() || busy) return;
    const r = await onAdd(value.trim(), sub === '' ? null : sub, adopt, picked);
    setClash(r.existing ?? null);
    if (r.ok) { setName(''); setPicked(null); inputRef.current?.focus(); }
  };
  const clashHere = clash?.provinceId === province.id;
  const clashPlace = provinces.find(p => p.id === clash?.provinceId)?.name;
  const ownName = `${name.trim()} - ${province.name}`;
  return (
    <div className="ar-add">
      <input ref={inputRef} autoFocus className="ar-input" value={name} placeholder={`اسم المنطقة الجديدة في ${province.name}`} aria-label="اسم المنطقة الجديدة"
        onChange={e => { setName(e.target.value); setClash(null); }}
        onKeyDown={e => { if (e.key === 'Enter') submit(name); if (e.key === 'Escape') onClose(); }} />
      {subs.length > 0 && (
        <select className="ar-select" value={sub} disabled={busy} aria-label="القسم" onChange={e => setSub(e.target.value === '' ? '' : Number(e.target.value))}>
          <option value="">بلا قسم</option>
          {subs.map(s => <option key={s.id} value={s.id}>{s.name}</option>)}
        </select>
      )}
      {guess && (
        <select className="ar-select" value={picked ?? guess} disabled={busy} aria-label="التقسيم الإداري" onChange={e => setPicked(e.target.value as AreaLevel)}>
          {LEVELS.map(l => <option key={l} value={l}>{LEVEL_ONE[l]}</option>)}
        </select>
      )}
      <button className="ar-btn is-primary" disabled={busy || !name.trim()} onClick={() => submit(name)}>إضافة</button>
      <button className="ar-btn" onClick={onClose}>إغلاق</button>
      {clash && (
        <div className="ar-add-note">
          <span>{clashHere ? `«${clash.name}» موجودة أصلاً في ${province.name}.` : `«${clash.name}» موجودة ${clashPlace ? `في ${clashPlace}` : 'بلا محافظة'}.`}</span>
          {!clashHere && !clash.parentId && <button className="ar-btn" disabled={busy} onClick={() => submit(name, true)}>نقلها إلى {province.name}</button>}
          {!clashHere && clashPlace && <button className="ar-btn" disabled={busy} title="منطقة أخرى تحمل الاسم نفسه" onClick={() => submit(ownName)}>إضافة باسم «{ownName}»</button>}
          <button className="ar-link" onClick={() => onOpen(clash.id)}>فتحها</button>
        </div>
      )}
    </div>
  );
}

// ── دمج منطقتين: الأولى يُمسح اسمها وتنتقل كل بياناتها إلى الثانية. الاختيار من القائمتين أو بالضغط على البطاقات ──
interface MergePick { from: number | null; to: number | null }
function MergeBar({ pick, options, sales, busy, onPick, onMerge, onClose }: {
  pick: MergePick; options: { id: number; label: string }[]; sales: Record<string, number> | null; busy: boolean;
  onPick: (p: MergePick) => void; onMerge: () => void; onClose: () => void;
}) {
  const nameOf = (id: number | null) => options.find(o => o.id === id)?.label ?? '';
  const moved = pick.from != null ? sales?.[pick.from] ?? 0 : 0;
  const field = (key: 'from' | 'to', title: string) => (
    <label className={`ar-merge-field is-${key}`}>
      <span>{title}</span>
      <select className="ar-select" value={pick[key] ?? ''} disabled={busy} onChange={e => onPick({ ...pick, [key]: e.target.value ? Number(e.target.value) : null })}>
        <option value="">اختر منطقة…</option>
        {options.filter(o => o.id !== pick[key === 'from' ? 'to' : 'from']).map(o => <option key={o.id} value={o.id}>{o.label}</option>)}
      </select>
    </label>
  );
  const ready = pick.from != null && pick.to != null;
  return (
    <div className="ar-merge">
      {field('from', 'يُمسح اسمها')}
      <button className="ar-btn" disabled={busy || (pick.from == null && pick.to == null)} title="تبديل الاثنتين" onClick={() => onPick({ from: pick.to, to: pick.from })}>تبديل</button>
      {field('to', 'تبقى')}
      <button className="ar-btn is-primary" disabled={busy || !ready} onClick={onMerge}>دمج</button>
      <button className="ar-btn" disabled={busy} onClick={onClose}>إغلاق</button>
      <div className="ar-merge-note">
        {ready ? `كل بيانات «${nameOf(pick.from)}»${moved > 0 ? ` (منها ${moved.toLocaleString('en-US')} سطر مبيعات)` : ''} تنتقل إلى «${nameOf(pick.to)}». التراجع من «سجل المناطق».`
          : pick.from == null ? 'اضغط على المنطقة التي تريد مسح اسمها' : 'اضغط على المنطقة التي تبقى'}
      </div>
    </div>
  );
}

const Caret = () => (
  <svg className="ar-caret" width="10" height="10" viewBox="0 0 10 10" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M2 3.5 5 6.5 8 3.5" /></svg>
);

// ── اسم منطقة: الضغط يفتح تفاصيلها، والسهم (للرئيسية) يعرض ما داخلها ─────────
interface AreaChipProps {
  a: Area; label: string; level: AreaLevel | null; mergeRole: 'from' | 'to' | null; sales: number | null; main: boolean; checked: boolean; flash: boolean; under: string | null; kids: number; showOwner: boolean; open: boolean;
  onActivate: (id: number) => void;
  onToggle: (id: number) => void;
  onExpand: (id: number) => void;
  onDragStart: (e: DragEvent, id: number) => void;
  onDragEnd: () => void;
}
const AreaChip = memo(function AreaChip({ a, label, level, mergeRole, sales, main, checked, flash, under, kids, showOwner, open, onActivate, onToggle, onExpand, onDragStart, onDragEnd }: AreaChipProps) {
  return (
    <div className={`ar-chip-row${main ? ' is-main' : ''}${checked ? ' is-checked' : ''}${flash ? ' is-flash' : ''}${mergeRole ? ` is-merge-${mergeRole}` : ''}`} data-area-id={a.id}
      draggable onDragStart={e => onDragStart(e, a.id)} onDragEnd={onDragEnd}>
      <button className="ar-chip-main" onClick={() => onActivate(a.id)} title={a.name}>
        <span className="ar-chip-line">
          <span className="ar-chip-name">{label}</span>
          {sales != null && <span className="ar-chip-n" title={`${sales.toLocaleString('en-US')} سطر مبيعات`}>{sales.toLocaleString('en-US')}</span>}
        </span>
        {a.needsReview && <span className="ar-under">بانتظار المراجعة</span>}
        {under && <span className="ar-under">داخل {under}</span>}
        {level && level !== 'center' && <span className="ar-under">{LEVEL_ONE[level]}</span>}
        {showOwner && a.userId != null && <span className="ar-under">{a.user?.username ?? `#${a.userId}`}</span>}
      </button>
      <button className={`ar-check${checked ? ' is-on' : ''}`} aria-pressed={checked} aria-label={`تحديد ${a.name}`} title="تحديد" onClick={() => onToggle(a.id)}>{checked ? '✓' : ''}</button>
      {kids > 0 && (
        <button className="ar-more" aria-expanded={open} aria-label={`المناطق داخل ${a.name}`} title={`${kids} منطقة داخل ${a.name}`} onClick={() => onExpand(a.id)}>
          +{kids}<Caret />
        </button>
      )}
    </div>
  );
});

// ── سطر في قائمتي «بلا محافظة» و«بانتظار المراجعة»: الاسم، مصدره، ثم القرار ──
interface AreaRowProps {
  a: Area; checked: boolean; under: string | null; origin?: OriginSummary | null; busy: boolean;
  suggestions?: ReviewQueueItem['suggestions']; provinceVal: string; options: ReactNode;
  onActivate: (id: number) => void;
  onToggle: (id: number) => void;
  onDragStart: (e: DragEvent, id: number) => void;
  onDragEnd: () => void;
  onProvince: (val: string) => void;
  onLink?: (s: { id: number; name: string }) => void;
  onConfirm?: () => void;
}
function AreaRow({ a, checked, under, origin, busy, suggestions = [], provinceVal, options, onActivate, onToggle, onDragStart, onDragEnd, onProvince, onLink, onConfirm }: AreaRowProps) {
  const [all, setAll] = useState(false);
  const shown = all ? suggestions : suggestions.slice(0, 1);
  return (
    <div className={`ar-line${onConfirm ? ' is-review' : ''}${checked ? ' is-checked' : ''}`} data-area-id={a.id} draggable onDragStart={e => onDragStart(e, a.id)} onDragEnd={onDragEnd}>
      <button className={`ar-check${checked ? ' is-on' : ''}`} aria-pressed={checked} aria-label={`تحديد ${a.name}`} onClick={() => onToggle(a.id)}>{checked ? '✓' : ''}</button>
      <button className="ar-line-name" onClick={() => onActivate(a.id)}>
        {a.name}{under && <span className="ar-under">داخل {under}</span>}
        {onConfirm && origin && <OriginTag o={origin} />}
      </button>
      {!onConfirm && <div style={{ minWidth: 0 }}>{origin && <OriginTag o={origin} />}</div>}
      <div className="ar-line-acts">
        {onLink && shown.map(s => (
          <button key={s.id} className="ar-btn" disabled={busy} title={`دمج «${a.name}» في «${s.name}» — تشابه ${(s.score * 100).toFixed(0)}%`} onClick={() => onLink(s)}>دمج في «{s.name}»</button>
        ))}
        {onLink && !all && suggestions.length > 1 && <button className="ar-link" title="أسماء مشابهة أخرى" onClick={() => setAll(true)}>+{suggestions.length - 1}</button>}
        <select className="ar-select" value={provinceVal === '__none' ? '' : provinceVal} disabled={busy} aria-label={`محافظة ${a.name}`} onChange={e => onProvince(e.target.value)}>
          <option value="" disabled>اختر المحافظة…</option>
          {options}
        </select>
        {onConfirm && <button className="ar-btn is-primary" disabled={busy} title="منطقة جديدة فعلاً، بلا دمج" onClick={onConfirm}>تأكيد</button>}
      </div>
    </div>
  );
}

// ── قسم مطوي في بطاقة المنطقة: عنوان + خلاصة بسطر واحد ─────────────────────
function Fold({ title, summary, defaultOpen = false, children }: { title: string; summary?: ReactNode; defaultOpen?: boolean; children: ReactNode }) {
  const [open, setOpen] = useState(defaultOpen);
  return (
    <div className={`ar-fold${open ? ' is-open' : ''}`}>
      <button className="ar-fold-head" aria-expanded={open} onClick={() => setOpen(o => !o)}>
        <span>{title}</span><small>{summary}</small><Caret />
      </button>
      {open && <div className="ar-fold-body">{children}</div>}
    </div>
  );
}

// ── «من أين جاءت؟» — كل مصادر منطقة واحدة، الأقدم أولاً (هو ما أنشأها) ─────
function NameList({ items, total }: { items: NamedCount[]; total: number }) {
  return (
    <span style={{ minWidth: 0, overflowWrap: 'anywhere' }}>
      {items.map((x, i) => <span key={x.name}>{i > 0 && '، '}{x.name} <small>({x.n})</small></span>)}
      {total > items.length && <small> و{total - items.length} غيرهم</small>}
    </span>
  );
}
function AreaOrigin({ areaId, token }: { areaId: number; token: string | null }) {
  const [state, setState] = useState<{ createdAt: string | null; groups: OriginGroup[] } | null | 'err'>(null);
  const [openKey, setOpenKey] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    setState(null);
    fetch(`/api/sa/areas/${areaId}/origin`, { headers: { Authorization: `Bearer ${token}` } })
      .then(r => r.json())
      .then(j => { if (live) setState(j.success ? { createdAt: j.createdAt, groups: j.groups } : 'err'); })
      .catch(() => { if (live) setState('err'); });
    return () => { live = false; };
  }, [areaId, token]);

  return (
    <div>
      {state === null && <div style={{ fontSize: 12, color: UI.faint }}>جاري التحميل…</div>}
      {state === 'err' && <div style={{ fontSize: 12, color: '#b91c1c' }}>تعذّر جلب المصدر</div>}
      {state && state !== 'err' && state.groups.length === 0 && (
        <div style={{ fontSize: 12, color: UI.faint }}>لا توجد مبيعات ولا زيارات ولا أطباء مرتبطون بها — أُضيفت يدوياً أو بقيت فارغة بعد دمج.</div>
      )}
      {state && state !== 'err' && state.groups.map((g, i) => {
        const [fg, bg] = originColor(g.kind);
        const pw = placeWord(g.target, g.kind);
        const open = openKey === g.key;
        return (
          <div key={g.key} className={`ar-src${open ? ' is-open' : ''}`}>
            <button className="ar-src-head" aria-expanded={open} onClick={() => setOpenKey(open ? null : g.key)}>
              <b style={{ color: fg, background: bg }}>{originTitle(g)}</b>
              <span>{g.count} {g.target === 'record' ? 'سجل' : g.target === 'sale' ? 'صف' : 'زيارة'}</span>
              {i === 0 && state.groups.length > 1 && <span style={{ fontWeight: 700, color: UI.text }}>الأصل</span>}
              <span className="ar-src-date">{fmtDay(g.first)}</span>
              <Caret />
            </button>
            {open && <div className="ar-src-body">
            {g.last && fmtDay(g.last) !== fmtDay(g.first) && <div className="ar-src-row"><span>آخر ظهور</span><span>{fmtDay(g.last)}</span></div>}
            {g.reps.length > 0 && <div className="ar-src-row"><span>المندوب</span><NameList items={g.reps} total={g.repCount} /></div>}
            {g.places.length > 0 && pw && <div className="ar-src-row"><span>{pw}</span><NameList items={g.places} total={g.placeCount} /></div>}
            {g.accounts.length > 0 && <div className="ar-src-row"><span>الحساب</span><NameList items={g.accounts} total={g.accounts.length} /></div>}
            {g.files.length > 0 && <div className="ar-src-row"><span>الملف</span><NameList items={g.files} total={g.files.length} /></div>}
            </div>}
          </div>
        );
      })}
      {state && state !== 'err' && state.createdAt && <div style={{ marginTop: 6, fontSize: 11.5, color: UI.faint }}>أُنشئت {fmtDay(state.createdAt)}</div>}
    </div>
  );
}

// ── اللوحة الجانبية: كل إجراءات منطقة واحدة في مكان واحد ───────────────────
interface AreaDrawerProps {
  area: Area; areas: Area[]; provinces: Province[]; subProvinces: SubProvince[]; busy: boolean; inQueue: boolean;
  token: string | null; origins: Record<number, OriginSummary | null>;
  onClose: () => void;
  onRename: (id: number, name: string) => Promise<boolean>;
  onMove: (ids: number[], provinceId: number | null, subProvinceId: number | null) => void;
  onSub: (id: number, subProvinceId: number | null) => void;
  onLevel: (ids: number[], level: AreaLevel) => void;
  onPin: (a: Area) => void;
  onSplit: (a: Area, name: string) => Promise<boolean>;
  onSplitByProvince: (a: Area) => void;
  onMerge: (fromId: number, toId: number, fromName: string, toName: string) => void;
  onDelete: (id: number, name: string) => void;
  onConfirmReview: (id: number, name: string) => void;
  onHierarchy: HierarchyFn;
  onOpen: (id: number) => void;
}
function AreaDrawer({ area: a, areas, provinces, subProvinces, busy, inQueue, token, origins, onClose, onRename, onMove, onSub, onLevel, onPin, onSplit, onSplitByProvince, onMerge, onDelete, onConfirmReview, onHierarchy, onOpen }: AreaDrawerProps) {
  const [editing, setEditing] = useState(false);
  const [editName, setEditName] = useState(a.name);
  const [splitName, setSplitName] = useState<string | null>(null);
  const [mergeQuery, setMergeQuery] = useState('');

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape' && !editing && splitName === null) onClose(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [editing, splitName, onClose]);

  const provinceName = (id: number | null) => provinces.find(p => p.id === id)?.name ?? null;
  const subs = a.provinceId != null ? subProvinces.filter(s => s.provinceId === a.provinceId) : [];
  const curSub = subs.find(s => s.id === a.subProvinceId) ?? null;
  const currentProvinceName = provinceName(a.provinceId) ?? '؟';
  const level = areaLevel(a.name, provinceName(a.provinceId), a.adminLevel);
  const conflictProvince = provinces.find(p => p.name === a.provinceConflict);

  const mergeResults = useMemo(() => {
    const q = normAr(mergeQuery);
    const others = areas.filter(x => x.id !== a.id);
    if (q) {
      const hits = others.map(x => ({ x, key: normAr(x.name) })).filter(r => r.key.includes(q));
      hits.sort((m, n) => Number(n.key.startsWith(q)) - Number(m.key.startsWith(q)));
      return hits.slice(0, 8).map(r => r.x);
    }
    // بلا كتابة: أسماء تشترك معها بكلمة مميّزة، مع إظهار محافظتها — «العامرية» و«عامرية الفلوجة» مكانان مختلفان رغم الكلمة المشتركة.
    const words = new Set(nameWords(normAr(a.name)));
    if (words.size === 0) return [];
    return others.filter(x => nameWords(normAr(x.name)).some(w => words.has(w))).slice(0, 5);
  }, [areas, a.id, a.name, mergeQuery]);

  const saveName = async () => {
    const name = editName.trim();
    if (!name) return;
    if (name === a.name || await onRename(a.id, name)) setEditing(false);
  };
  const saveSplit = async () => {
    if (splitName?.trim() && await onSplit(a, splitName.trim())) setSplitName(null);
  };

  return (
    <>
      <div className="ar-scrim" onClick={onClose} />
      <aside className="ar-drawer" role="dialog" aria-label={`إجراءات منطقة ${a.name}`}>
        <div className="ar-dr-head">
          <div style={{ display: 'flex', alignItems: 'flex-start', gap: 8 }}>
            {editing ? (
              <input className="ar-input" autoFocus disabled={busy} value={editName} onChange={e => setEditName(e.target.value)}
                onKeyDown={e => { if (e.key === 'Enter') saveName(); if (e.key === 'Escape') { setEditing(false); setEditName(a.name); } }} />
            ) : (
              <h3 style={{ flex: 1, margin: 0, fontSize: 17, fontWeight: 700, color: UI.ink, lineHeight: 1.45, overflowWrap: 'anywhere' }}>{a.name}</h3>
            )}
            {editing ? (
              <button className="ar-btn is-primary" onClick={saveName} disabled={busy || !editName.trim()} style={{ height: 36 }}>حفظ</button>
            ) : (
              <button onClick={() => { setEditName(a.name); setEditing(true); }} disabled={busy} className="ar-btn">تعديل الاسم</button>
            )}
            <button className="ar-btn" onClick={onClose} title="إغلاق" aria-label="إغلاق">✕</button>
          </div>
          <div style={{ marginTop: 5, fontSize: 12, color: UI.muted }}>
            {provinceName(a.provinceId) ?? 'بلا محافظة'}{curSub ? ` ‹ ${curSub.name}` : ''}
          </div>
          {a.userId != null && (
            <div style={{ marginTop: 3, fontSize: 11.5, color: UI.faint }} title="صف قديم من قبل توحيد المناطق — يمكن دمجه عبر «دمج المكررات»">مرتبطة بحساب {a.user?.username ?? `#${a.userId}`}</div>
          )}
        </div>

        {inQueue && (
          <div className="ar-dr-sec" style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10, background: '#f8fafc' }}>
            <span style={{ fontSize: 12.5, color: UI.text }}>منطقة جديدة بانتظار المراجعة</span>
            <button className="ar-btn is-primary" onClick={() => onConfirmReview(a.id, a.name)} disabled={busy}>تأكيد</button>
          </div>
        )}

        {/* حسم تعارض المحافظة — يظهر فقط إن كانت على المنطقة بشارة تعارض */}
        {a.provinceConflict && (
          <div className="ar-dr-sec" style={{ background: '#fef2f2' }}>
            <div style={{ fontSize: 12.5, fontWeight: 700, color: '#991b1b' }}>
              ⚠️ ورد هذا الاسم في ملف بمحافظة «{a.provinceConflict}» والمحفوظة «{currentProvinceName}»
            </div>
            <button className="ar-option" disabled={busy} onClick={() => onPin(a)}>
              <span>📌</span><span><b>تثبيت في {currentProvinceName}</b><small>تجاهل التعارض وإبقاؤها كما هي بلا نقل بيانات.</small></span>
            </button>
            {conflictProvince && (
              <button className="ar-option" disabled={busy} onClick={() => onMove([a.id], conflictProvince.id, null)}>
                <span>↔️</span><span><b>نقل إلى {a.provinceConflict}</b><small>إن كان الاسم مكاناً واحداً ومحافظته المحفوظة خطأ — تتحرك كل بياناتها.</small></span>
              </button>
            )}
            {conflictProvince && a.provinceId != null && (
              <button className="ar-option" disabled={busy} onClick={() => onSplitByProvince(a)}>
                <span>🔀</span><span><b>منطقتان: «{a.name} {currentProvinceName}» و«{a.name} {a.provinceConflict}»</b><small>الاسم موجود فعلاً بالمحافظتين — كل نسخة بمحافظتها، وتعيّن للمندوب ما يخصه، والملفات القادمة تذهب حسب محافظتها.</small></span>
              </button>
            )}
            {splitName === null ? (
              <button className="ar-option" disabled={busy} onClick={() => setSplitName(`${a.name} - ${a.provinceConflict}`)}>
                <span>✂️</span><span><b>فصل مكانَين اندمجا</b><small>مثل «العامرية» بغداد و«عامرية الفلوجة» — منطقة جديدة تأخذ الصفوف المؤكَّدة من المحافظة الأخرى فقط.</small></span>
              </button>
            ) : (
              <div style={{ display: 'flex', gap: 6, marginTop: 8 }}>
                <input className="ar-input" autoFocus disabled={busy} value={splitName} onChange={e => setSplitName(e.target.value)}
                  onKeyDown={e => { if (e.key === 'Enter') saveSplit(); if (e.key === 'Escape') setSplitName(null); }}
                  placeholder={`اسم منطقة "${a.provinceConflict}"...`} />
                <button onClick={saveSplit} disabled={busy || !splitName.trim()} style={btnStyle('#b91c1c', true)}>فصل</button>
                <button onClick={() => setSplitName(null)} disabled={busy} style={btnStyle('#94a3b8', true)}>✕</button>
              </div>
            )}
          </div>
        )}

        {level && (
          <div className="ar-dr-sec">
            <div className="ar-dr-title">التقسيم الإداري</div>
            <div className="ar-grid-pick">
              {LEVELS.map(l => (
                <button key={l} className={`ar-pick${l === level ? ' is-on' : ''}`} aria-pressed={l === level} disabled={busy}
                  onClick={() => { if (l !== level) onLevel([a.id], l); }}>{LEVEL_ONE[l]}</button>
              ))}
            </div>
          </div>
        )}

        <SubAreas area={a} areas={areas} busy={busy} onHierarchy={onHierarchy} onOpen={onOpen} />

        <Fold title="المحافظة والقسم" defaultOpen={a.provinceId == null} summary={`${provinceName(a.provinceId) ?? 'بلا محافظة'}${curSub ? ` ‹ ${curSub.name}` : ''}`}>
          <div className="ar-grid-pick">
            {provinces.map(p => (
              <button key={p.id} className={`ar-pick${p.id === a.provinceId ? ' is-on' : ''}`} title={p.name} disabled={busy}
                onClick={() => { if (p.id !== a.provinceId) onMove([a.id], p.id, null); }}>{p.name}</button>
            ))}
            <button className={`ar-pick${a.provinceId == null ? ' is-on' : ''}`} disabled={busy}
              onClick={() => { if (a.provinceId != null) onMove([a.id], null, null); }}>بلا محافظة</button>
          </div>
          {subs.length > 0 && (
            <>
              <div className="ar-dr-title" style={{ marginTop: 12 }}>القسم داخل {provinceName(a.provinceId)}</div>
              <div className="ar-grid-pick">
                {subs.map(s => (
                  <button key={s.id} className={`ar-pick${curSub?.id === s.id ? ' is-on' : ''}`} disabled={busy}
                    onClick={() => { if (curSub?.id !== s.id) onSub(a.id, s.id); }}>{s.name}</button>
                ))}
                <button className={`ar-pick${!curSub ? ' is-on' : ''}`} disabled={busy}
                  onClick={() => { if (curSub) onSub(a.id, null); }}>بلا قسم</button>
              </div>
            </>
          )}
        </Fold>

        <Fold title="دمج مع منطقة أخرى">
          <input className="ar-input" disabled={busy} value={mergeQuery} onChange={e => setMergeQuery(e.target.value)} placeholder="اكتب اسم المنطقة..." />
          {!mergeQuery.trim() && mergeResults.length > 0 && <div style={{ margin: '9px 2px 2px', fontSize: 11, color: UI.faint }}>أسماء قريبة:</div>}
          {mergeQuery.trim() && mergeResults.length === 0 && <div style={{ padding: '9px 2px 0', fontSize: 12, color: UI.faint }}>لا توجد نتائج</div>}
          <div style={{ marginTop: 4 }}>
            {mergeResults.map(x => (
              <button key={x.id} className="ar-result" disabled={busy} onClick={() => onMerge(a.id, x.id, a.name, x.name)}>
                <span style={{ minWidth: 0 }}>{x.name}{origins[x.id] && <OriginTag o={origins[x.id]!} />}</span><small>{provinceName(x.provinceId) ?? 'بلا محافظة'}</small>
              </button>
            ))}
          </div>
        </Fold>

        <Fold title="مصدر المنطقة" summary={origins[a.id] ? originTitle(origins[a.id]!) : undefined}>
          <AreaOrigin areaId={a.id} token={token} />
        </Fold>

        <div style={{ padding: '14px 18px 22px' }}>
          <button className="ar-link" style={{ color: '#b91c1c', padding: 0 }} onClick={() => onDelete(a.id, a.name)} disabled={busy}>حذف المنطقة</button>
        </div>
      </aside>
    </>
  );
}

// ── المنطقة الرئيسية وما داخلها (الدورة ← الطعمة، المهدية، شارع 60…) ─────────
type HierarchyFn = (body: { parentId: number | null; childIds?: number[]; names?: string[] }, done: string) => Promise<boolean>;
function SubAreas({ area: a, areas, busy, onHierarchy, onOpen }: { area: Area; areas: Area[]; busy: boolean; onHierarchy: HierarchyFn; onOpen: (id: number) => void }) {
  const [query, setQuery] = useState('');
  const [asChild, setAsChild] = useState(false);
  const kids = useMemo(() => areas.filter(x => x.parentId === a.id).sort((x, y) => compareAreaNames(x.name, y.name)), [areas, a.id]);
  const parent = a.parentId ? areas.find(x => x.id === a.parentId) : null;
  const mains = useMemo(() => new Set(areas.map(x => x.parentId).filter(Boolean)), [areas]);
  const q = normAr(query);
  const pickParent = asChild && kids.length === 0;
  const results = useMemo(() => {
    if (!q) return [];
    return areas
      .filter(x => x.id !== a.id && !x.parentId && (pickParent || !mains.has(x.id))
        && (x.provinceId == null || a.provinceId == null || x.provinceId === a.provinceId) && normAr(x.name).includes(q))
      .sort((x, y) => Number(normAr(y.name).startsWith(q)) - Number(normAr(x.name).startsWith(q)) || compareAreaNames(x.name, y.name))
      .slice(0, 8);
  }, [areas, a.id, a.provinceId, q, pickParent, mains]);
  const isNew = !!q && !areas.some(x => normAr(x.name) === q);

  if (parent) {
    return (
      <div className="ar-dr-sec">
        <div className="ar-dr-title">منطقة فرعية</div>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 13 }}>
          <span style={{ flex: 1, minWidth: 0 }}>داخل <button className="ar-link" style={{ fontSize: 13 }} onClick={() => onOpen(parent.id)}>{parent.name}</button></span>
          <button disabled={busy} style={btnStyle('#64748b', true)} onClick={() => onHierarchy({ parentId: null, childIds: [a.id] }, `«${a.name}» صارت مستقلة`)}>فصلها عنها</button>
        </div>
      </div>
    );
  }
  return (
    <Fold title="المناطق داخلها" summary={kids.length || 'لا يوجد'} defaultOpen={kids.length > 0}>
      {kids.length > 0 && (
        <>
          <div className="ar-subs" title={`من تُعيَّن له «${a.name}» تشمله كلها، وما يُضاف هنا لاحقاً`}>
            {kids.map(k => (
              <span key={k.id} className="ar-sub"><button style={{ color: 'inherit', font: 'inherit' }} onClick={() => onOpen(k.id)}>{k.name}</button>
                <button disabled={busy} title={`فصل «${k.name}»`} aria-label={`فصل ${k.name}`} onClick={() => onHierarchy({ parentId: null, childIds: [k.id] }, `فُصلت «${k.name}»`)}>✕</button>
              </span>
            ))}
          </div>
        </>
      )}
      <input className="ar-input" disabled={busy} value={query} onChange={e => setQuery(e.target.value)}
        placeholder={pickParent ? 'اسم المنطقة الرئيسية، مثل: الدورة' : 'أضف منطقة أو شارعاً داخلها...'} />
      <div style={{ marginTop: 4 }}>
        {results.map(x => (
          <button key={x.id} className="ar-result" disabled={busy}
            onClick={async () => {
              const ok = pickParent
                ? await onHierarchy({ parentId: x.id, childIds: [a.id] }, `«${a.name}» صارت داخل «${x.name}»`)
                : await onHierarchy({ parentId: a.id, childIds: [x.id] }, `«${x.name}» صارت داخل «${a.name}»`);
              if (ok) setQuery('');
            }}>
            <span>{x.name}</span><small>{pickParent ? 'اختيار' : 'إضافة'}</small>
          </button>
        ))}
        {isNew && !pickParent && (
          <button className="ar-result" disabled={busy} onClick={async () => { if (await onHierarchy({ parentId: a.id, names: [query.trim()] }, `أُضيفت «${query.trim()}» داخل «${a.name}»`)) setQuery(''); }}>
            <span>➕ إنشاء «{query.trim()}» داخل {a.name}</span><small>جديدة</small>
          </button>
        )}
      </div>
      {kids.length === 0 && (
        <button className="ar-link" style={{ marginTop: 4 }} onClick={() => { setAsChild(v => !v); setQuery(''); }}>
          {pickParent ? 'بل أضف مناطق داخلها' : 'هي نفسها داخل منطقة أكبر؟'}
        </button>
      )}
    </Fold>
  );
}

// ── اقتراحات المناطق الفرعية: تأشير ثم تطبيق لكل رئيسية ─────────────────────
function HierarchySuggestions({ list, busy, onApply, onClose }: { list: HierSuggestion[]; busy: boolean; onApply: (s: HierSuggestion, picked: HierSuggestion['children']) => Promise<void>; onClose: () => void }) {
  const [flipped, setFlipped] = useState<Set<string>>(new Set());
  const isOn = (s: HierSuggestion, c: HierSuggestion['children'][number]) => c.sure !== flipped.has(`${s.parentId}:${c.name}`);
  return (
    <Modal title={`🌳 مناطق رئيسية وفرعية مقترحة (${list.length})`} maxWidth={720} onClose={onClose}>
      {list.length === 0 ? (
        <div style={{ fontSize: 13, color: UI.muted, padding: '6px 2px' }}>لا توجد اقتراحات جديدة. افتح أي منطقة وأضف ما داخلها يدوياً.</div>
      ) : (
        <>
          <p style={{ margin: '0 0 12px', fontSize: 12.5, lineHeight: 1.7, color: UI.muted }}>أشّر ما يقع داخل المنطقة فعلاً ثم اضغط «ربط». الأسماء غير المؤشَّرة دُمجت فيها سابقاً وتحتاج قرارك. كل منطقة تبقى باسمها وبياناتها.</p>
          {list.map(s => {
            const picked = s.children.filter(c => isOn(s, c));
            return (
              <div key={s.parentId} className="ar-hier">
                <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 9 }}>
                  <b style={{ flex: 1, fontSize: 14 }}>{s.parentName}</b>
                  <button disabled={busy || picked.length === 0} onClick={() => onApply(s, picked)} style={btnStyle('#15803d', true)}>ربط {picked.length}</button>
                </div>
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
                  {s.children.map(c => {
                    const k = `${s.parentId}:${c.name}`;
                    return (
                      <label key={k} className={isOn(s, c) ? 'is-on' : ''}>
                        <input type="checkbox" checked={isOn(s, c)} onChange={() => setFlipped(prev => { const n = new Set(prev); if (!n.delete(k)) n.add(k); return n; })} />
                        {c.name}{c.source === 'merged' && <small style={{ color: UI.muted }}>دُمجت سابقاً</small>}
                      </label>
                    );
                  })}
                </div>
              </div>
            );
          })}
        </>
      )}
    </Modal>
  );
}

// ── مراجعة المناطق الجديدة: بطاقة بعد بطاقة بدل قائمة طويلة ────────────────
interface ReviewDeckProps {
  queue: ReviewQueueItem[]; areas: Area[]; provinces: Province[]; subProvinces: SubProvince[]; busy: boolean;
  origins: Record<number, OriginSummary | null>;
  onClose: () => void;
  onConfirm: (id: number, name: string) => void;
  onLink: (id: number, targetId: number, name: string, targetName: string) => void;
  onMove: (id: number, val: string) => void;
  onConfirmMany: (ids: number[]) => void;
}
function ReviewDeck({ queue, areas, provinces, subProvinces, busy, origins, onClose, onConfirm, onLink, onMove, onConfirmMany }: ReviewDeckProps) {
  const [idx, setIdx] = useState(0);
  const total = useRef(queue.length);
  // ذات الاقتراحات أولاً: هي التي تحتاج قراراً فعلياً.
  const ordered = useMemo(() => [...queue].sort((a, b) => Number(b.suggestions.length > 0) - Number(a.suggestions.length > 0)), [queue]);
  const i = Math.min(idx, Math.max(ordered.length - 1, 0));
  const item = ordered[i] as ReviewQueueItem | undefined;
  const live = item ? areas.find(a => a.id === item.id) : undefined;
  const noSuggestion = ordered.filter(x => x.suggestions.length === 0);
  const done = total.current - ordered.length;

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') { onClose(); return; }
      const tag = (e.target as HTMLElement).tagName;
      if (!item || busy || tag === 'SELECT' || tag === 'INPUT') return;
      if (e.key === 'Enter') { e.preventDefault(); onConfirm(item.id, item.name); }
      else if (e.key === 'ArrowLeft') setIdx((i + 1) % ordered.length);
      else if (e.key === 'ArrowRight') setIdx((i - 1 + ordered.length) % ordered.length);
      else if (/^[1-5]$/.test(e.key)) {
        const s = item.suggestions[Number(e.key) - 1];
        if (s) onLink(item.id, s.id, item.name, s.name);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [item, i, ordered.length, busy, onClose, onConfirm, onLink]);

  const liveSub = live ? subProvinces.find(s => s.id === live.subProvinceId && s.provinceId === live.provinceId) : undefined;
  const currentVal = live?.provinceId == null ? '__none' : (liveSub ? `${live.provinceId}:${liveSub.id}` : String(live.provinceId));

  return (
    <div className="ar-deck-wrap" onClick={onClose}>
      <div className="ar-deck" onClick={e => e.stopPropagation()} role="dialog" aria-label="مراجعة المناطق الجديدة">
        <div className="ar-progress"><div style={{ width: `${total.current ? (done / total.current) * 100 : 100}%` }} /></div>
        <div style={{ padding: '16px 22px 20px' }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 14 }}>
            <strong style={{ fontSize: 13.5, color: UI.ink }}>🕓 مراجعة المناطق الجديدة</strong>
            <span style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
              {item && <span style={{ fontSize: 12, color: UI.muted }}>{i + 1} من {ordered.length}</span>}
              <button onClick={onClose} title="إغلاق" style={{ ...btnStyle('#64748b', true), padding: '4px 9px' }}>✕</button>
            </span>
          </div>

          {!item ? (
            <div style={{ textAlign: 'center', padding: '26px 0 12px' }}>
              <div style={{ fontSize: 34, marginBottom: 8 }}>🎉</div>
              <div style={{ fontSize: 15, fontWeight: 700, color: UI.ink, marginBottom: 14 }}>انتهت المراجعة</div>
              <button onClick={onClose} style={btnStyle('#0f172a', true)}>إغلاق</button>
            </div>
          ) : (
            <div key={item.id} style={{ animation: 'ar-fade .16s ease-out' }}>
              <div style={{ fontSize: 20, fontWeight: 700, color: UI.ink, lineHeight: 1.45, overflowWrap: 'anywhere', marginBottom: origins[item.id] ? 4 : 10 }}>{item.name}</div>
              {origins[item.id] && <OriginTag o={origins[item.id]!} big />}
              <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 16, fontSize: 12, color: UI.muted }}>
                المحافظة:
                <select className="ar-select" value={currentVal} disabled={busy} onChange={e => onMove(item.id, e.target.value)}>
                  <ProvinceOptions provinces={provinces} subProvinces={subProvinces} />
                </select>
              </div>

              {item.suggestions.length > 0 ? (
                <>
                  <div style={{ fontSize: 12, fontWeight: 700, color: UI.muted, marginBottom: 7 }}>هل هي نفس إحدى هذه المناطق؟ اضغط للدمج:</div>
                  {item.suggestions.map((s, n) => (
                    <button key={s.id} className="ar-sug" disabled={busy} onClick={() => onLink(item.id, s.id, item.name, s.name)}>
                      <kbd>{n + 1}</kbd>
                      <span style={{ flex: 1, minWidth: 0, overflowWrap: 'anywhere' }}>{s.name}{origins[s.id] && <OriginTag o={origins[s.id]!} />}</span>
                      <span className="ar-bar" title={`تشابه ${(s.score * 100).toFixed(0)}%`}><div style={{ width: `${s.score * 100}%` }} /></span>
                      <span style={{ fontSize: 11, color: UI.muted, width: 30, textAlign: 'left' }}>{(s.score * 100).toFixed(0)}%</span>
                    </button>
                  ))}
                </>
              ) : (
                <div style={{ fontSize: 12.5, color: UI.faint, padding: '10px 12px', background: UI.bg, borderRadius: 10 }}>لا توجد منطقة تشبهها في القائمة.</div>
              )}

              <div style={{ display: 'flex', gap: 8, marginTop: 16 }}>
                <button onClick={() => onConfirm(item.id, item.name)} disabled={busy} style={{ ...btnStyle('#15803d'), flex: 1, background: '#15803d', color: '#fff' }}>
                  ✅ منطقة جديدة فعلاً
                </button>
                <button onClick={() => setIdx((i + 1) % ordered.length)} disabled={busy || ordered.length < 2} style={btnStyle('#64748b')}>تخطي ←</button>
              </div>
              <div style={{ marginTop: 10, fontSize: 11, color: UI.faint, display: 'flex', gap: 12, flexWrap: 'wrap' }}>
                <span><span className="ar-kbd">Enter</span> جديدة</span>
                {item.suggestions.length > 0 && <span><span className="ar-kbd">1</span>–<span className="ar-kbd">{item.suggestions.length}</span> دمج</span>}
                <span><span className="ar-kbd">←</span> <span className="ar-kbd">→</span> تنقّل</span>
                <span><span className="ar-kbd">Esc</span> إغلاق</span>
              </div>

              {noSuggestion.length >= 2 && (
                <div style={{ marginTop: 14, paddingTop: 12, borderTop: `1px solid ${UI.line}`, display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10, flexWrap: 'wrap', fontSize: 12, color: UI.muted }}>
                  <span>{noSuggestion.length} منطقة بلا أي اسم مشابه</span>
                  <button disabled={busy} onClick={() => onConfirmMany(noSuggestion.map(x => x.id))} style={btnStyle('#16a34a', true)}>تأكيدها كلها دفعة واحدة</button>
                </div>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

export default function AreasPage() {
  const { token, logout } = useSuperAdmin();
  const H = () => ({ Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' });

  const [areas, setAreas]             = useState<Area[]>([]);
  // «المناطق العامة» — أسماء مناطق زيارات لم تطابق منطقة موجودة (GeneralAreasPanel)
  const [generalOpen, setGeneralOpen] = useState(false);
  // أسماء مناطق ملفات المبيعات التي تنتظر الربط (PendingSaleAreasPanel)
  const [pendingOpen, setPendingOpen] = useState(false);
  const [pendingCount, setPendingCount] = useState<number | null>(null);
  const [generalCount, setGeneralCount] = useState<number | null>(null);
  const [provinces, setProvinces]     = useState<Province[]>([]);
  const [subProvinces, setSubProvinces] = useState<SubProvince[]>([]);
  const [loading, setLoading]         = useState(true);
  const [busy, setBusy]               = useState(false);

  const [search, setSearch]           = useState('');
  const [selected, setSelected]       = useState<Sel>('all');
  const [subTab, setSubTab]           = useState<SubTab>('all');
  const [flag, setFlag]               = useState<Flag>(null);
  const prevSel = useRef<Sel>('all');
  const selInit = useRef(false);

  const [newAreaProvince, setNewAreaProvince] = useState<number | ''>('');
  const [addOpen, setAddOpen]         = useState(false);
  const [merge, setMerge]             = useState<MergePick | null>(null);
  const mergeRef = useRef(merge);
  mergeRef.current = merge;
  const [flashId, setFlashId]         = useState<number | null>(null);
  const [pulseKey, setPulseKey]       = useState<string | null>(null);

  const [inspectId, setInspectId]     = useState<number | null>(null);
  const [checked, setChecked]         = useState<Set<number>>(new Set());
  const [dropKey, setDropKey]         = useState<string | null>(null);
  const [dragCount, setDragCount]     = useState(0);
  const [undo, setUndo]               = useState<UndoMove | null>(null);
  const [scanOpen, setScanOpen]       = useState(false);
  const [mergeLogOpen, setMergeLogOpen] = useState(false);
  const [toolsOpen, setToolsOpen]     = useState(false);
  // رئيسيات عكس المستخدمُ حالتها الافتراضية (مطوية، أو مفتوحة إن طابق البحثُ ما داخلها)
  const [flipped, setFlipped]         = useState<Set<number>>(new Set());

  const checkedRef = useRef(checked);
  checkedRef.current = checked;
  const dragIds = useRef<number[]>([]);

  const [mergeSugs, setMergeSugs]     = useState<MergeSuggestion[] | null>(null);
  const [mergeBusy, setMergeBusy]     = useState(false);
  const [hierSugs, setHierSugs]       = useState<HierSuggestion[] | null>(null);

  const [reviewQueue, setReviewQueue] = useState<ReviewQueueItem[]>([]);
  const [reviewBusy, setReviewBusy]   = useState(false);
  const [reviewOpen, setReviewOpen]   = useState(false);

  const [salesById, setSalesById]     = useState<Record<number, number> | null>(null);
  const [origins, setOrigins]         = useState<Record<number, OriginSummary | null>>({});
  const [deleteInfo, setDeleteInfo]   = useState<DeleteInfo | null>(null);
  const [deleteTransferTo, setDeleteTransferTo] = useState<number | ''>('');

  const handleAuthError = (r: Response): boolean => {
    if (r.status === 401) { showToast('انتهت صلاحية الجلسة — يرجى إعادة تسجيل الدخول', '#dc2626'); logout(); return true; }
    return false;
  };

  const load = async () => {
    setLoading(true);
    try {
      const [ar, pr, sp] = await Promise.all([
        fetch('/api/sa/areas?all=true', { headers: H() }).then(r => r.json()),
        fetch('/api/sa/provinces',       { headers: H() }).then(r => r.json()),
        fetch('/api/sa/sub-provinces',   { headers: H() }).then(r => r.json()),
      ]);
      if (ar.success) setAreas(ar.data);
      if (pr.success) setProvinces(pr.data);
      if (sp.success) setSubProvinces(sp.data);
      // أول فتح: أول محافظة فيها مناطق بدل قائمة كل العراق دفعة واحدة
      if (!selInit.current && ar.success && pr.success) {
        selInit.current = true;
        const first = [...pr.data as Province[]]
          .sort((x, y) => (x.sortOrder ?? 0) - (y.sortOrder ?? 0))
          .find(p => (ar.data as Area[]).some(a => a.provinceId === p.id));
        if (first) { setSelected(first.id); prevSel.current = first.id; }
      }
    } finally { setLoading(false); }
    loadReviewQueue();
    loadOrigins();
    fetch('/api/sa/general-areas', { headers: H() }).then(r => r.json()).then(j => { if (j?.success) setGeneralCount(j.data.length); }).catch(() => {});
    fetch('/api/sa/pending-sale-areas', { headers: H() }).then(r => r.json()).then(j => { if (j?.success) setPendingCount(j.data.pending.length); }).catch(() => {});
  };

  // عدد أسطر المبيعات لكل منطقة — يُعاد جلبه حين تختفي منطقة أو تعود (دمج/مسح/تراجع)
  const areaTotal = areas.length;
  useEffect(() => {
    if (!areaTotal) return;
    let off = false;
    fetch('/api/sa/areas/sales-counts', { headers: H() }).then(r => r.json()).then(j => { if (!off && j?.success) setSalesById(j.data); }).catch(() => {});
    return () => { off = true; };
    /* eslint-disable-next-line react-hooks/exhaustive-deps */
  }, [areaTotal]);

  // مصدر المناطق الجديدة (ميركاتو/مكتب/ارجاع/دوفايد/زيارة + المندوب) — لا يؤخر عرض الصفحة.
  const loadOrigins = async (fresh = false) => {
    try {
      const r = await fetch(`/api/sa/areas/origins${fresh ? '?fresh=1' : ''}`, { headers: H() });
      const j = await r.json();
      if (j.success) setOrigins(j.data);
    } catch { /* الشارات اختيارية */ }
  };
  useEffect(() => { load(); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, []);

  // ── طابور المراجعة — مناطق أُنشئت تلقائياً بلا تطابق تام/ثقة عالية كافية ────
  const loadReviewQueue = async () => {
    try {
      const r = await fetch('/api/sa/areas/review-queue', { headers: H() });
      if (handleAuthError(r)) return;
      const j = await r.json();
      if (j.success) setReviewQueue(j.data);
    } catch { /* صامت — طابور ثانوي، لا يمنع عمل الصفحة الأساسية */ }
  };

  const sendMerge = async (url: string, method: 'POST' | 'DELETE', body: Record<string, unknown>) => {
    const send = (extra: Record<string, unknown> = {}) => fetch(url, { method, headers: H(), body: JSON.stringify({ ...body, ...extra }) });
    const r = await send();
    if (r.status !== 409) return r;
    const j = await r.clone().json().catch(() => null);
    if (!j?.blocked || !confirm(`${j.error}.\n\nهل تريد المتابعة بالدمج؟`)) return r;
    return send({ carryBlocks: true });
  };

  const confirmReviewItem = async (id: number, name: string) => {
    setReviewBusy(true);
    try {
      const r = await fetch(`/api/sa/areas/review-queue/${id}/confirm`, { method: 'POST', headers: H() });
      if (handleAuthError(r)) return;
      const j = await r.json();
      if (j.success) {
        setAreas(j.data); setReviewQueue(prev => prev.filter(x => x.id !== id));
        showToast(`✅ "${name}" مؤكَّدة كمنطقة جديدة`);
      } else showToast('❌ ' + j.error, '#dc2626');
    } catch { showToast('❌ تعذّر الاتصال بالخادم', '#dc2626'); }
    finally { setReviewBusy(false); }
  };

  const confirmManyReview = async (ids: number[]) => {
    if (!confirm(`تأكيد ${ids.length} منطقة كمناطق جديدة فعلاً؟ هذه المناطق لا يشبهها أي اسم في القائمة، وستُزال من طابور المراجعة بلا أي دمج.`)) return;
    setReviewBusy(true);
    try {
      const r = await fetch('/api/sa/areas/review-queue/confirm-bulk', { method: 'POST', headers: H(), body: JSON.stringify({ ids }) });
      if (handleAuthError(r)) return;
      const j = await r.json();
      if (j.success) {
        const gone = new Set(ids);
        setAreas(j.data); setReviewQueue(prev => prev.filter(x => !gone.has(x.id)));
        showToast(`✅ تم تأكيد ${j.updated} منطقة`);
      } else showToast('❌ ' + j.error, '#dc2626');
    } catch { showToast('❌ تعذّر الاتصال بالخادم', '#dc2626'); }
    finally { setReviewBusy(false); }
  };

  const linkReviewItem = async (id: number, targetAreaId: number, name: string, targetName: string) => {
    if (!confirm(`ربط "${name}" بمنطقة "${targetName}" الموجودة؟ ستُنقل كل بياناتها وتُحذف "${name}"، ويُتذكَّر هذا الربط تلقائياً مستقبلاً. يمكن التراجع من «سجل المناطق».`)) return;
    setReviewBusy(true);
    try {
      const r = await sendMerge(`/api/sa/areas/review-queue/${id}/link`, 'POST', { targetAreaId });
      if (handleAuthError(r)) return;
      const j = await r.json();
      if (j.success) {
        setAreas(j.data); setReviewQueue(prev => prev.filter(x => x.id !== id));
        showToast(`✅ تم الربط بـ"${targetName}"`);
      } else showToast('❌ ' + j.error, '#dc2626');
    } catch { showToast('❌ تعذّر الاتصال بالخادم', '#dc2626'); }
    finally { setReviewBusy(false); }
  };

  // ── الانتقال إلى/من عرض «كل المحافظات» عند البحث أو تفعيل فلتر ─────────────
  const enterGlobal = () => {
    prevSel.current = selected;
    setNewAreaProvince(typeof selected === 'number' ? selected : '');
    setSelected('all'); setSubTab('all');
  };
  const onSearchChange = (v: string) => {
    const had = !!search.trim(), has = !!v.trim();
    if (!had && has && !flag) enterGlobal();
    if (had && !has && !flag) { setSelected(prevSel.current); setSubTab('all'); }
    setSearch(v);
  };
  const toggleFlag = (f: Exclude<Flag, null>) => {
    if (flag === f) {
      setFlag(null);
      if (!search.trim()) { setSelected(prevSel.current); setSubTab('all'); }
      return;
    }
    if (!flag && !search.trim()) enterGlobal();
    setFlag(f);
  };
  const pickSelection = (s: Sel) => { setSelected(s); setSubTab('all'); setMerge(null); if (s !== 'all') prevSel.current = s; };

  // ── Area CRUD ────────────────────────────────────────────────────────────
  const createArea = async () => {
    const name = search.trim();
    if (!name) return;
    setBusy(true);
    try {
      const r = await fetch('/api/sa/areas', { method: 'POST', headers: H(), body: JSON.stringify({ name, provinceId: newAreaProvince === '' ? null : newAreaProvince }) });
      if (handleAuthError(r)) return;
      const j = await r.json();
      if (!j.success) { showToast('❌ ' + j.error, '#dc2626'); return; }
      setAreas(j.data);
      const dest: Sel = newAreaProvince !== '' ? Number(newAreaProvince) : 'none';
      setSearch(''); setFlag(null); pickSelection(dest);
      setFlashId(j.areaId);
      showToast('✅ تمت إضافة المنطقة');
    } catch { showToast('❌ تعذّر الاتصال بالخادم', '#dc2626'); }
    finally { setBusy(false); }
  };

  const addToProvince = async (province: Province, name: string, subProvinceId: number | null, adopt: boolean, level: AreaLevel | null): Promise<AddResult> => {
    setBusy(true);
    try {
      const r = await fetch('/api/sa/areas', { method: 'POST', headers: H(), body: JSON.stringify({ name, provinceId: province.id, subProvinceId, adopt, level }) });
      if (handleAuthError(r)) return { ok: false };
      const j = await r.json();
      if (!j.success) {
        if (!j.existing) showToast('❌ ' + j.error, '#dc2626');
        return { ok: false, existing: j.existing };
      }
      setAreas(j.data);
      setReviewQueue(prev => prev.filter(x => x.id !== j.areaId));
      setFlashId(j.areaId);
      setPulseKey(String(province.id));
      showToast(j.adopted ? `✅ «${name}» معتمدة الآن في ${province.name}` : `✅ أُضيفت «${name}» إلى ${province.name}`);
      return { ok: true };
    } catch { showToast('❌ تعذّر الاتصال بالخادم', '#dc2626'); return { ok: false }; }
    finally { setBusy(false); }
  };

  const renameArea = async (id: number, name: string): Promise<boolean> => {
    setBusy(true);
    try {
      const r = await fetch(`/api/sa/areas/${id}`, { method: 'PUT', headers: H(), body: JSON.stringify({ name }) });
      if (handleAuthError(r)) return false;
      const j = await r.json();
      if (j.success) { setAreas(j.data); showToast('✅ تم تعديل الاسم'); return true; }
      // الاسم الجديد لمنطقة موجودة ⇒ دمج الاثنتين بدل رفض التسمية
      if (r.status === 409 && j.existing) {
        const from = areas.find(a => a.id === id)?.name ?? '';
        if (await mergeInto(id, j.existing.id, from, j.existing.name)) { setInspectId(j.existing.id); return true; }
        return false;
      }
      showToast('❌ ' + j.error, '#dc2626');
    } catch { showToast('❌ تعذّر الاتصال بالخادم', '#dc2626'); }
    finally { setBusy(false); }
    return false;
  };

  // تثبيت التعارض: نفس المحافظة ونفس القسم، والسيرفر يصفّر provinceConflict فقط.
  const pinConflict = async (a: Area) => {
    setBusy(true);
    try {
      const r = await fetch('/api/sa/areas/province-bulk', { method: 'PUT', headers: H(), body: JSON.stringify({ areaIds: [a.id], provinceId: a.provinceId }) });
      if (handleAuthError(r)) return;
      const j = await r.json();
      if (j.success) { setAreas(j.data); showToast('✅ تم تثبيت المنطقة'); }
      else showToast('❌ ' + (j.error || 'فشل التثبيت'), '#dc2626');
    } catch { showToast('❌ تعذّر الاتصال بالخادم', '#dc2626'); }
    finally { setBusy(false); }
  };

  // النقل الموحّد: السحب والتحديد واللوحة الجانبية كلها تمر من هنا. province-bulk
  // لا يلمس القسم، لذا يُصفَّر صراحةً هنا كي لا يعلق «الكرخ» على منطقة انتقلت خارج بغداد.
  const moveAreas = async (ids: number[], provinceId: number | null, subProvinceId: number | null, opts: { quiet?: boolean; noUndo?: boolean } = {}) => {
    if (ids.length === 0) return;
    const before = areas.filter(a => ids.includes(a.id));
    setBusy(true);
    try {
      const r = await fetch('/api/sa/areas/province-bulk', { method: 'PUT', headers: H(), body: JSON.stringify({ areaIds: ids, provinceId }) });
      if (handleAuthError(r)) return;
      const j = await r.json();
      if (!j.success) { showToast('❌ ' + (j.error || 'فشل النقل'), '#dc2626'); return; }
      let final: Area[] = j.data;
      const subTargets = subProvinceId != null ? ids : before.filter(a => a.subProvinceId != null).map(a => a.id);
      if (subTargets.length > 0) {
        const r2 = await fetch('/api/sa/areas/sub-province-bulk', { method: 'PUT', headers: H(), body: JSON.stringify({ areaIds: subTargets, subProvinceId }) });
        if (handleAuthError(r2)) return;
        const j2 = await r2.json();
        if (!j2.success) { setAreas(final); showToast('❌ ' + (j2.error || 'فشل تحديد القسم'), '#dc2626'); return; }
        final = j2.data;
      }
      setAreas(final);
      setPulseKey(provinceId == null ? 'none' : String(provinceId));
      if (opts.quiet) return;
      const destName = subProvinces.find(s => s.id === subProvinceId)?.name ?? provinces.find(p => p.id === provinceId)?.name ?? 'بلا محافظة';
      const label = ids.length === 1 ? `نُقلت «${before[0]?.name ?? ''}» إلى ${destName}` : `نُقلت ${ids.length} منطقة إلى ${destName}`;
      // النقل يصفّر علامة التعارض ولا طريق لإعادتها، فلا تراجع عن منطقة كانت عليها بشارة.
      if (opts.noUndo || before.some(a => a.provinceConflict)) showToast(`✅ ${label}`);
      else setUndo({ label, items: before.map(a => ({ id: a.id, provinceId: a.provinceId, subProvinceId: a.subProvinceId })) });
    } catch { showToast('❌ تعذّر الاتصال بالخادم', '#dc2626'); }
    finally { setBusy(false); }
  };

  const undoMove = async () => {
    if (!undo) return;
    const items = undo.items;
    setUndo(null);
    const groups = new Map<string, number[]>();
    for (const it of items) {
      const k = `${it.provinceId ?? ''}:${it.subProvinceId ?? ''}`;
      groups.set(k, [...(groups.get(k) ?? []), it.id]);
    }
    for (const [k, ids] of groups) {
      const [p, s] = k.split(':');
      await moveAreas(ids, p ? Number(p) : null, s ? Number(s) : null, { quiet: true });
    }
    showToast('↩️ تم التراجع');
  };

  // التقسيم الإداري: تعريف وترتيب فقط، لا يغيّر التعيينات ولا المبيعات
  const setLevel = async (ids: number[], level: AreaLevel): Promise<boolean> => {
    setBusy(true);
    try {
      const r = await fetch('/api/sa/areas/level-bulk', { method: 'PUT', headers: H(), body: JSON.stringify({ areaIds: ids, level }) });
      if (handleAuthError(r)) return false;
      const j = await r.json();
      if (!j.success) { showToast('❌ ' + (j.error || 'فشل الحفظ'), '#dc2626'); return false; }
      setAreas(j.data);
      showToast(ids.length === 1 ? `✅ «${areas.find(a => a.id === ids[0])?.name ?? ''}»: ${LEVEL_ONE[level]}` : `✅ ${ids.length} منطقة: ${LEVEL_MANY[level]}`);
      return true;
    } catch { showToast('❌ تعذّر الاتصال بالخادم', '#dc2626'); return false; }
    finally { setBusy(false); }
  };

  const assignSubOnly = async (ids: number[], subProvinceId: number | null) => {
    if (ids.length === 0) return;
    const before = areas.filter(a => ids.includes(a.id));
    setBusy(true);
    try {
      const r = await fetch('/api/sa/areas/sub-province-bulk', { method: 'PUT', headers: H(), body: JSON.stringify({ areaIds: ids, subProvinceId }) });
      if (handleAuthError(r)) return;
      const j = await r.json();
      if (!j.success) { showToast('❌ ' + (j.error || 'فشل النقل'), '#dc2626'); return; }
      setAreas(j.data);
      const destName = subProvinces.find(s => s.id === subProvinceId)?.name ?? 'بلا قسم';
      const label = ids.length === 1 ? `نُقلت «${before[0]?.name ?? ''}» إلى ${destName}` : `نُقلت ${ids.length} منطقة إلى ${destName}`;
      if (before.some(a => a.provinceConflict)) showToast(`✅ ${label}`);
      else setUndo({ label, items: before.map(a => ({ id: a.id, provinceId: a.provinceId, subProvinceId: a.subProvinceId })) });
    } catch { showToast('❌ تعذّر الاتصال بالخادم', '#dc2626'); }
    finally { setBusy(false); }
  };

  // عكس الدمج: منطقة عليها بشارة تعارض محافظة تعني أن اسماً من ملف رُبط خطأً
  // بصفّ منطقة أخرى (مثال حقيقي: "العامرية" بغداد/الكرخ ابتلعت "عامرية
  // الفلوجة" بالأنبار). الفصل يتحقق من عمود المحافظة الخام في كل صف مبيعات
  // قبل نقل أي شيء — راجع تعليق /api/sa/areas/:id/split-conflict في السيرفر.
  // اسم واحد يقع فعلاً بمحافظتين (الدجيل، هيت): منطقتان باسم «الاسم + المحافظة».
  const splitByProvince = async (a: Area) => {
    const cur = provinces.find(p => p.id === a.provinceId)?.name;
    if (!cur || !a.provinceConflict) return;
    if (!confirm(`تقسيم "${a.name}" إلى:\n• "${a.name} ${cur}" — تبقى عليها كل البيانات والتعيينات الحالية\n• "${a.name} ${a.provinceConflict}" — جديدة، تنتقل إليها صفوف المبيعات المثبتة من ${a.provinceConflict}\nبعدها عيّن لكل مندوب النسخة التي تخصه.`)) return;
    setBusy(true);
    try {
      const r = await fetch(`/api/sa/areas/${a.id}/split-by-province`, { method: 'POST', headers: H() });
      if (handleAuthError(r)) return;
      const j = await r.json();
      if (j.success) {
        setAreas(j.data);
        showToast(`✅ ${j.names.join(' + ')} — انتقل ${j.movedSales} صف مبيعات`);
      } else showToast('❌ ' + j.error, '#dc2626');
    } catch { showToast('❌ تعذّر الاتصال بالخادم', '#dc2626'); }
    finally { setBusy(false); }
  };

  const splitConflict = async (a: Area, name: string): Promise<boolean> => {
    if (!name || !a.provinceConflict) return false;
    const targetProvince = provinces.find(p => p.name === a.provinceConflict);
    if (!targetProvince) { showToast('❌ تعذّر تحديد المحافظة المستهدفة', '#dc2626'); return false; }
    if (!confirm(`فصل "${name}" (محافظة ${a.provinceConflict}) عن "${a.name}"؟ ستُنقل فقط صفوف المبيعات التي تُثبت انتماءها فعلاً لهذه المحافظة إلى منطقة جديدة منفصلة — البقية تبقى في "${a.name}". لا يمكن التراجع.`)) return false;
    setBusy(true);
    try {
      const r = await fetch(`/api/sa/areas/${a.id}/split-conflict`, {
        method: 'POST', headers: H(),
        body: JSON.stringify({ newName: name, newProvinceId: targetProvince.id }),
      });
      if (handleAuthError(r)) return false;
      const j = await r.json();
      if (j.success) {
        setAreas(j.data);
        showToast(`✅ تم فصل ${j.movedSales} صف مبيعات إلى منطقة "${name}" جديدة`);
        return true;
      }
      showToast('❌ ' + j.error, '#dc2626');
    } catch { showToast('❌ تعذّر الاتصال بالخادم', '#dc2626'); }
    finally { setBusy(false); }
    return false;
  };

  const mergeInto = async (fromId: number, toId: number, fromName: string, toName: string, ask = true): Promise<boolean> => {
    if (ask && !confirm(`دمج "${fromName}" داخل "${toName}"؟ ستُنقل كل بياناتها (مبيعات، أطباء، ...) ثم تُحذف "${fromName}". يمكن التراجع من «سجل المناطق».`)) return false;
    setBusy(true);
    try {
      const r = await sendMerge('/api/sa/areas/merge', 'POST', { fromId, toId });
      if (handleAuthError(r)) return false;
      const j = await r.json();
      if (j.success) { setAreas(j.data); showToast(`✅ تم الدمج في "${toName}"`); return true; }
      showToast('❌ ' + j.error, '#dc2626');
    } catch { showToast('❌ تعذّر الاتصال بالخادم', '#dc2626'); }
    finally { setBusy(false); }
    return false;
  };

  const openDelete = async (id: number, name: string) => {
    setBusy(true);
    try {
      const r = await fetch(`/api/sa/areas/${id}/usage`, { headers: H() });
      if (handleAuthError(r)) return;
      const j = await r.json();
      if (!j.success) { showToast('❌ ' + j.error, '#dc2626'); return; }
      setDeleteTransferTo('');
      setDeleteInfo({ id, name, usage: j.usage, total: j.total, blocking: j.blocking, pharmacyVisitDetails: j.pharmacyVisitDetails || [] });
    } catch { showToast('❌ تعذّر الاتصال بالخادم', '#dc2626'); }
    finally { setBusy(false); }
  };

  const confirmDelete = async (mode: 'detach' | 'transfer') => {
    if (!deleteInfo) return;
    if (mode === 'transfer' && !deleteTransferTo) { showToast('اختر منطقة لنقل البيانات إليها', '#dc2626'); return; }
    setBusy(true);
    try {
      const body = mode === 'transfer' ? { transferTo: deleteTransferTo } : {};
      const r = await sendMerge(`/api/sa/areas/${deleteInfo.id}`, 'DELETE', body);
      if (handleAuthError(r)) return;
      const j = await r.json();
      if (j.success) {
        setAreas(j.data); setDeleteInfo(null);
        showToast(mode === 'transfer' ? '✅ تم نقل البيانات وحذف المنطقة' : '✅ تم حذف المنطقة');
      } else showToast('❌ ' + j.error, '#dc2626');
    } catch { showToast('❌ تعذّر الاتصال بالخادم', '#dc2626'); }
    finally { setBusy(false); }
  };

  // ── المناطق الرئيسية والفرعية ─────────────────────────────────────────────
  const applyHierarchy: HierarchyFn = async (body, done) => {
    setBusy(true);
    try {
      const r = await fetch('/api/sa/areas/hierarchy', { method: 'POST', headers: H(), body: JSON.stringify(body) });
      if (handleAuthError(r)) return false;
      const j = await r.json();
      if (!j.success) { showToast('❌ ' + j.error, '#dc2626'); return false; }
      setAreas(j.data);
      showToast(`✅ ${done}${j.stats?.affectedUsers ? ` — شملت ${j.stats.affectedUsers} مستخدم` : ''}`);
      return true;
    } catch { showToast('❌ تعذّر الاتصال بالخادم', '#dc2626'); return false; }
    finally { setBusy(false); }
  };
  const loadHierSuggestions = async () => {
    setMergeBusy(true);
    try {
      const r = await fetch('/api/sa/areas/hierarchy-suggestions', { headers: H() });
      if (handleAuthError(r)) return;
      const j = await r.json();
      if (j.success) setHierSugs(j.data);
      else showToast('❌ ' + j.error, '#dc2626');
    } catch { showToast('❌ تعذّر الاتصال بالخادم', '#dc2626'); }
    finally { setMergeBusy(false); }
  };

  // ── أدوات الدمج والمطابقة التلقائية على مستوى القائمة كاملة ───────────────
  const mergeDuplicates = async () => {
    if (!confirm('سيتم دمج المناطق المكررة المتطابقة بالاسم (مثل الحارثية/الحارثيه) في منطقة واحدة، مع نقل كل بياناتها. لا تُحذف أي بيانات. متابعة؟')) return;
    setMergeBusy(true);
    try {
      const r = await fetch('/api/sa/areas/merge-duplicates', { method: 'POST', headers: H() });
      if (handleAuthError(r)) return;
      const j = await r.json();
      if (j.success) { setAreas(j.data); showToast(j.mergedCount > 0 ? `✅ تم دمج ${j.mergedCount} منطقة مكررة` : '✅ لا توجد مناطق مكررة متطابقة'); }
      else showToast('❌ ' + j.error, '#dc2626');
    } finally { setMergeBusy(false); }
  };

  const loadMergeSuggestions = async () => {
    setMergeBusy(true);
    try {
      const r = await fetch('/api/sa/areas/merge-suggestions', { headers: H() });
      if (handleAuthError(r)) return;
      const j = await r.json();
      if (j.success) setMergeSugs(j.data);
      else showToast('❌ ' + j.error, '#dc2626');
    } finally { setMergeBusy(false); }
  };

  const resetFromSurvey = async () => {
    if (!confirm('سيتم مسح المناطق غير المستخدمة (بلا بيانات) وإعادة تحميل القائمة من السيرفي الرئيسي. المناطق المرتبطة ببيانات تبقى. متابعة؟')) return;
    setBusy(true);
    try {
      const r = await fetch('/api/sa/areas/reset-from-survey', { method: 'POST', headers: H() });
      if (handleAuthError(r)) return;
      const j = await r.json();
      if (j.success) { await load(); showToast(`✅ تم التحديث — ${j.count} منطقة`); }
      else showToast('❌ ' + j.error, '#dc2626');
    } finally { setBusy(false); }
  };

  const autoMatchProvinces = async () => {
    setBusy(true);
    try {
      const r = await fetch('/api/sa/provinces/auto-match', { method: 'POST', headers: H(), body: JSON.stringify({}) });
      if (handleAuthError(r)) return;
      const j = await r.json();
      if (j.success) {
        await load();
        const s = j.stats || {};
        showToast(`✅ مطابقة المحافظات: ${s.matchedFromSales ?? 0} من المبيعات، ${s.matchedFromName ?? 0} من الاسم، ${s.unresolved ?? 0} بقيت بلا محافظة`);
      } else showToast('❌ ' + j.error, '#dc2626');
    } finally { setBusy(false); }
  };

  const autoMatchSubProvinces = async () => {
    setBusy(true);
    try {
      const r = await fetch('/api/sa/sub-provinces/auto-match', { method: 'POST', headers: H(), body: JSON.stringify({}) });
      if (handleAuthError(r)) return;
      const j = await r.json();
      if (j.success) {
        await load();
        const s = j.stats || {};
        showToast(`✅ توزيع كرخ/رصافة: ${s.matched ?? 0} تم توزيعها، ${s.unresolved ?? 0} بقيت بلا قسم`);
      } else showToast('❌ ' + j.error, '#dc2626');
    } finally { setBusy(false); }
  };

  // ── تفاعلات البطاقات: ثابتة المرجع كي لا يعيد memo رسم مئات البطاقات مع كل حرف ──
  const toggleChecked = useCallback((id: number) => setChecked(prev => {
    const next = new Set(prev);
    if (next.has(id)) next.delete(id); else next.add(id);
    return next;
  }), []);
  const activateChip = useCallback((id: number) => {
    const m = mergeRef.current;
    if (m) {
      setMerge(m.from === id ? { ...m, from: null } : m.to === id ? { ...m, to: null } : m.from == null ? { ...m, from: id } : { ...m, to: id });
      return;
    }
    if (checkedRef.current.size > 0) toggleChecked(id);
    else setInspectId(id);
  }, [toggleChecked]);
  const chipDragStart = useCallback((e: DragEvent, id: number) => {
    const ids = checkedRef.current.has(id) ? [...checkedRef.current] : [id];
    dragIds.current = ids;
    e.dataTransfer.effectAllowed = 'move';
    e.dataTransfer.setData('text/plain', String(id));
    // تأجيل الرسم: تغيير الصفحة داخل dragstart نفسه قد يُلغي السحب في Chrome.
    setTimeout(() => setDragCount(ids.length), 0);
  }, []);
  const chipDragEnd = useCallback(() => { setDragCount(0); setDropKey(null); dragIds.current = []; }, []);
  const expandChip = useCallback((id: number) => setFlipped(prev => { const n = new Set(prev); if (!n.delete(id)) n.add(id); return n; }), []);
  const closeDrawer = useCallback(() => setInspectId(null), []);
  const closeReview = useCallback(() => setReviewOpen(false), []);

  const dropHandlers = (key: string, onDropIds: (ids: number[]) => void) => ({
    onDragOver: (e: DragEvent) => {
      if (dragIds.current.length === 0) return;
      e.preventDefault();
      e.dataTransfer.dropEffect = 'move';
      if (dropKey !== key) setDropKey(key);
    },
    onDragLeave: () => setDropKey(k => (k === key ? null : k)),
    onDrop: (e: DragEvent) => {
      e.preventDefault();
      const ids = dragIds.current;
      chipDragEnd();
      setChecked(new Set());
      if (ids.length > 0) onDropIds(ids);
    },
  });

  // ── اشتقاق العرض ─────────────────────────────────────────────────────────
  const deferredSearch = useDeferredValue(search);
  const q = normAr(deferredSearch);

  const provincesSorted = useMemo(
    () => [...provinces].sort((x, y) => (x.sortOrder ?? 0) - (y.sortOrder ?? 0) || arCollator.compare(x.name, y.name)),
    [provinces],
  );
  const levelOf = useCallback((a: Area) => areaLevel(a.name, provinces.find(p => p.id === a.provinceId)?.name, a.adminLevel), [provinces]);
  // محافظة مفتوحة غير بغداد: تُعرض أقساماً (المركز، الأقضية، النواحي)
  const byLevel = typeof selected === 'number' && flag !== 'review' && areaLevel('', provinces.find(p => p.id === selected)?.name) != null;
  const subById = useMemo(() => new Map(subProvinces.map(s => [s.id, s])), [subProvinces]);
  // الاسم المعروض بلا لاحقة المحافظة، إلا إن صار يطابق منطقة أخرى فيها؛ والتي تحمل اسم المحافظة أولاً
  const { labels, mainIds } = useMemo(() => {
    const provName = new Map(provinces.map(p => [p.id, p.name]));
    const used = new Map<string, number>();
    const rows = areas.map(a => {
      const prov = a.provinceId == null ? undefined : provName.get(a.provinceId);
      const short = prov ? withoutProvince(a.name, prov) : null;
      const key = `${a.provinceId}|${areaKey(short ?? a.name)}`;
      used.set(key, (used.get(key) ?? 0) + 1);
      return { a, short, key, main: !!prov && areaKey(a.name) === areaKey(prov) };
    });
    return {
      labels: new Map(rows.map(r => [r.a.id, r.short && used.get(r.key) === 1 ? r.short : r.a.name])),
      mainIds: new Set(rows.filter(r => r.main).map(r => r.a.id)),
    };
  }, [areas, provinces]);
  const sortedAreas = useMemo(
    () => areas.map(a => ({ a, key: normAr(a.name) }))
      .sort((x, y) => Number(mainIds.has(y.a.id)) - Number(mainIds.has(x.a.id)) || compareAreaNames(x.a.name, y.a.name)),
    [areas, mainIds],
  );
  // التداخل في بغداد فقط (الدورة وما داخلها)؛ بقية المحافظات كل مناطقها بمستوى واحد (طلب 2026-12-27)
  const baghdadId = useMemo(() => provinces.find(p => areaKey(p.name) === areaKey('بغداد'))?.id ?? null, [provinces]);
  const nestParent = useCallback((a: Area) => (a.parentId && baghdadId != null && a.provinceId === baghdadId && !mainIds.has(a.parentId) ? a.parentId : null), [mainIds, baghdadId]);
  const tree = useMemo(() => areaTreeInfo(areas.map(a => ({ id: a.id, name: a.name, parentId: nestParent(a) }))), [areas, nestParent]);
  const areaById = useMemo(() => new Map(areas.map(a => [a.id, a])), [areas]);
  const queueById = useMemo(() => new Map(reviewQueue.map(x => [x.id, x])), [reviewQueue]);
  useEffect(() => { setFlipped(new Set()); }, [q, flag]);
  const conflictCount = useMemo(() => areas.filter(a => a.provinceConflict).length, [areas]);
  const legacyCount = useMemo(() => areas.filter(a => a.userId != null).length, [areas]);

  const matches = useMemo(() => {
    let rows = sortedAreas;
    // العرض العادي للمعتمدة فقط؛ غير المؤكدة لها قائمتها، ويجدها البحث
    if (!q && !flag) rows = rows.filter(r => !r.a.needsReview);
    if (q) rows = rows.filter(r => r.key.includes(q));
    if (flag === 'review') rows = rows.filter(r => queueById.has(r.a.id));
    if (flag === 'conflict') rows = rows.filter(r => r.a.provinceConflict);
    if (flag === 'legacy') rows = rows.filter(r => r.a.userId != null);
    return rows.map(r => r.a);
  }, [sortedAreas, q, flag, queueById]);

  const tileCounts = useMemo(() => {
    const counts = new Map<string, number>();
    // الفرعية لا تُعدّ وحدها ما دامت مطوية داخل رئيسيتها
    const byId = new Map(matches.map(a => [a.id, a]));
    for (const a of matches) { const pid = nestParent(a); if (!q && !flag && pid && byId.get(pid)?.provinceId === a.provinceId) continue; const k = a.provinceId == null ? 'none' : String(a.provinceId); counts.set(k, (counts.get(k) ?? 0) + 1); }
    return counts;
  }, [matches, q, flag, nestParent]);

  const panelSubs = useMemo(
    () => (typeof selected === 'number' ? subProvinces.filter(s => s.provinceId === selected) : [])
      .sort((x, y) => (x.sortOrder ?? 0) - (y.sortOrder ?? 0) || arCollator.compare(x.name, y.name)),
    [selected, subProvinces],
  );

  const { sections, subCounts, visibleIds, selectedTotal } = useMemo(() => {
    const inScope = selected === 'all' ? matches
      : selected === 'none' ? matches.filter(a => a.provinceId == null)
      : matches.filter(a => a.provinceId === selected);

    const counts = new Map<string, number>();
    const scopeById = new Map(inScope.map(a => [a.id, a]));
    for (const a of inScope) {
      const sid = effectiveSubId(a, subById);
      const pid = nestParent(a);
      const parent = !q && !flag && pid ? scopeById.get(pid) : undefined;
      if (parent && effectiveSubId(parent, subById) === sid) continue;
      const k = sid == null ? 'direct' : String(sid);
      counts.set(k, (counts.get(k) ?? 0) + 1);
    }

    const out: Section[] = [];
    if (flag === 'review') {
      const similar = inScope.filter(a => queueById.get(a.id)?.suggestions.length);
      const fresh = inScope.filter(a => !queueById.get(a.id)?.suggestions.length);
      if (similar.length > 0) out.push({ key: 'similar', title: 'تشبه منطقة موجودة', areas: similar });
      if (fresh.length > 0) out.push({ key: 'fresh', title: 'أسماء جديدة', areas: fresh });
    } else if (selected === 'all') {
      const byProv = new Map<string, Area[]>();
      for (const a of inScope) { const k = a.provinceId == null ? 'none' : String(a.provinceId); byProv.set(k, [...(byProv.get(k) ?? []), a]); }
      for (const p of provincesSorted) {
        const rows = byProv.get(String(p.id));
        if (rows) out.push({ key: `p${p.id}`, title: p.name, onOpen: () => pickSelection(p.id), areas: rows });
      }
      const none = byProv.get('none');
      if (none) out.push({ key: 'none', title: 'بلا محافظة', onOpen: () => pickSelection('none'), areas: none });
    } else if (panelSubs.length > 0 && subTab === 'all') {
      for (const s of panelSubs) {
        const rows = inScope.filter(a => effectiveSubId(a, subById) === s.id);
        if (rows.length > 0) out.push({ key: `s${s.id}`, title: s.name, onOpen: () => setSubTab(s.id), areas: rows });
      }
      const direct = inScope.filter(a => effectiveSubId(a, subById) == null);
      if (direct.length > 0) out.push({ key: 'direct', title: 'بلا قسم', onOpen: () => setSubTab('direct'), areas: direct });
    } else if (byLevel) {
      for (const l of LEVELS) {
        const rows = inScope.filter(a => (mainIds.has(a.id) ? 'center' : levelOf(a)) === l);
        if (rows.length > 0) out.push({ key: `l-${l}`, title: LEVEL_MANY[l], areas: rows });
      }
    } else {
      const rows = subTab === 'all' ? inScope
        : subTab === 'direct' ? inScope.filter(a => effectiveSubId(a, subById) == null)
        : inScope.filter(a => effectiveSubId(a, subById) === subTab);
      if (rows.length > 0) out.push({ key: 'one', title: null, areas: rows });
    }
    return { sections: out, subCounts: counts, visibleIds: out.flatMap(s => s.areas.map(a => a.id)), selectedTotal: q || flag ? inScope.length : inScope.filter(a => !scopeById.has(nestParent(a) ?? -1)).length };
    /* eslint-disable-next-line react-hooks/exhaustive-deps */
  }, [matches, selected, subTab, panelSubs, provincesSorted, subById, flag, queueById, q, nestParent, byLevel, levelOf, mainIds]);

  // الفرعية تظهر داخل رئيسيتها فقط؛ وإن غابت رئيسيتها عن العرض (بحث/فلتر) تظهر وحدها.
  const visibleSet = useMemo(() => new Set(visibleIds), [visibleIds]);

  const exactExists = useMemo(() => !!q && sortedAreas.some(r => r.key === q), [sortedAreas, q]);

  // مناطق اختفت بدمج/حذف تخرج من التحديد
  useEffect(() => {
    setChecked(prev => {
      if (prev.size === 0) return prev;
      const ids = new Set(areas.map(a => a.id));
      const next = new Set([...prev].filter(id => ids.has(id)));
      return next.size === prev.size ? prev : next;
    });
  }, [areas]);

  useEffect(() => {
    if (!undo) return;
    const t = setTimeout(() => setUndo(null), 10000);
    return () => clearTimeout(t);
  }, [undo]);

  useEffect(() => {
    if (!pulseKey) return;
    const t = setTimeout(() => setPulseKey(null), 950);
    return () => clearTimeout(t);
  }, [pulseKey]);

  useEffect(() => {
    if (flashId == null) return;
    const raf = requestAnimationFrame(() => {
      document.querySelector(`[data-area-id="${flashId}"]`)?.scrollIntoView({ block: 'center', behavior: 'smooth' });
    });
    const t = setTimeout(() => setFlashId(null), 1900);
    return () => { cancelAnimationFrame(raf); clearTimeout(t); };
  }, [flashId]);

  if (loading) return <Spinner />;

  const inspected = inspectId != null ? areas.find(a => a.id === inspectId) ?? null : null;
  const selectedProvince = typeof selected === 'number' ? provinces.find(p => p.id === selected) ?? null : null;
  const narrowed = !!q || !!flag;
  const anyBusy = busy || mergeBusy || reviewBusy;
  const tools = [
    { title: 'سجل المناطق', desc: 'كل دمج وطي وحذف ونقل، مع زر التراجع', run: () => setMergeLogOpen(true) },
    { title: 'مناطق رئيسية وفرعية', desc: 'يقترح ما يقع داخل المناطق الكبيرة مثل الدورة ومدينة الصدر', run: loadHierSuggestions },
    { title: 'دمج المكررات', desc: 'يوحّد الأسماء المتطابقة مثل الحارثية/الحارثيه بلا فقدان بيانات', run: mergeDuplicates },
    { title: 'اقتراحات الدمج', desc: 'أسماء متشابهة (غير متطابقة) لمراجعتها يدوياً', run: loadMergeSuggestions },
    { title: 'مطابقة المحافظات', desc: 'يسند محافظة لكل منطقة بلا محافظة تلقائياً', run: autoMatchProvinces },
    { title: 'توزيع كرخ/رصافة', desc: 'يوزّع مناطق بغداد على الأقسام تلقائياً', run: autoMatchSubProvinces },
    { title: 'تحديث من السيرفي', desc: 'يعيد تحميل القائمة من السيرفي الرئيسي، والمرتبطة ببيانات تبقى', run: resetFromSurvey },
  ];

  const tile = (key: string, sel: Sel, label: string, count: number, extra: string, style: React.CSSProperties, onDropIds?: (ids: number[]) => void) => (
    <button key={key} title={label} onClick={() => pickSelection(sel)}
      className={`ar-tile ${extra}${selected === sel ? ' is-active' : ''}${narrowed && count === 0 && selected !== sel ? ' is-dim' : ''}${dropKey === key ? ' is-drop' : ''}${pulseKey === key ? ' is-pulse' : ''}`}
      style={style}
      {...(onDropIds ? dropHandlers(key, onDropIds) : {})}>
      <span>{label}</span><span className="ar-tile-n">{count}</span>
    </button>
  );

  const allChecked = visibleIds.length > 0 && visibleIds.every(id => checked.has(id));
  // رئيسيات ممكنة للمحدَّد: نفس المحافظة، والتي تحتها مناطق أصلاً أولاً
  const checkedProvinces = new Set(areas.filter(a => checked.has(a.id) && a.provinceId != null).map(a => a.provinceId));
  const dockParents = checked.size === 0 || checkedProvinces.size > 1 ? [] : areas
    .filter(a => !a.parentId && !checked.has(a.id) && (checkedProvinces.size === 0 || a.provinceId == null || checkedProvinces.has(a.provinceId)))
    .sort((x, y) => Number(tree.kidIds(y.id).length > 0) - Number(tree.kidIds(x.id).length > 0) || compareAreaNames(x.name, y.name));
  const panelTitle = flag === 'review' ? 'بانتظار المراجعة'
    : flag === 'conflict' ? 'تعارض محافظة'
    : flag === 'legacy' ? 'مرتبطة بحساب'
    : q ? 'نتائج البحث'
    : selected === 'all' ? 'كل المحافظات'
    : selected === 'none' ? 'مناطق بلا محافظة'
    : selectedProvince?.name ?? '';

  const asList = flag === 'review' || (selected === 'none' && !flag);
  const provinceOptions = <ProvinceOptions provinces={provincesSorted} subProvinces={subProvinces} />;
  const renderRow = (a: Area) => {
    const item = flag === 'review' ? queueById.get(a.id) : undefined;
    const sub = effectiveSubId(a, subById);
    return (
      <AreaRow key={a.id} a={a} checked={checked.has(a.id)} under={nestParent(a) ? tree.parentName(a) : null} origin={origins[a.id]} busy={anyBusy} suggestions={item?.suggestions}
        provinceVal={a.provinceId == null ? '__none' : sub != null ? `${a.provinceId}:${sub}` : String(a.provinceId)} options={provinceOptions}
        onActivate={activateChip} onToggle={toggleChecked} onDragStart={chipDragStart} onDragEnd={chipDragEnd}
        onProvince={val => { const t = parseTarget(val); moveAreas([a.id], t.provinceId, t.subProvinceId); }}
        onLink={item && (s => linkReviewItem(a.id, s.id, a.name, s.name))} onConfirm={item && (() => confirmReviewItem(a.id, a.name))} />
    );
  };
  const isCard = (a: Area) => !visibleSet.has(nestParent(a) ?? -1);
  const countOf = (rows: Area[]) => (narrowed ? rows.length : rows.filter(isCard).length);
  const salesOf = (a: Area, kids: Area[]) => (salesById ? [a, ...kids].reduce((n, x) => n + (salesById[x.id] ?? 0), 0) : null);
  const shownCount = countOf(sections.flatMap(s => s.areas));
  const shownSales = salesById ? visibleIds.reduce((n, id) => n + (salesById[id] ?? 0), 0) : 0;
  // غير المؤكدة في المحافظة المفتوحة — مخفية عن القائمة، ورابطها في رأسها
  const waiting = narrowed || selected === 'all' ? 0 : areas.filter(a => a.needsReview && (selected === 'none' ? a.provinceId == null : a.provinceId === selected)).length;
  const openMerge = () => {
    const [from = null, to = null] = checked.size === 2 ? [...checked] : [];
    setChecked(new Set()); setAddOpen(false); setMerge({ from, to });
  };
  const mergeOptions = !merge ? [] : sortedAreas
    .filter(({ a }) => a.id === merge.from || a.id === merge.to || selected === 'all' || narrowed || (selected === 'none' ? a.provinceId == null : a.provinceId === selected))
    .map(({ a }) => {
      const prov = selected === 'all' || narrowed ? provinces.find(p => p.id === a.provinceId)?.name : null;
      return { id: a.id, label: prov ? `${a.name} (${prov})` : a.name };
    });
  const runMerge = async () => {
    const from = merge?.from != null ? areaById.get(merge.from) : null, to = merge?.to != null ? areaById.get(merge.to) : null;
    if (from && to && await mergeInto(from.id, to.id, from.name, to.name, false)) { setMerge({ from: null, to: null }); setFlashId(to.id); }
  };
  const renderChip = (a: Area, kids: Area[], open: boolean, nested: boolean) => (
    <AreaChip key={a.id} a={a} level={byLevel ? null : levelOf(a)} mergeRole={merge?.from === a.id ? 'from' : merge?.to === a.id ? 'to' : null} label={flag ? a.name : labels.get(a.id) ?? a.name} sales={salesOf(a, kids)} main={mainIds.has(a.id)} checked={checked.has(a.id)} flash={flashId === a.id} under={nested || !nestParent(a) ? null : tree.parentName(a)}
      kids={kids.length} showOwner={flag === 'legacy'} open={open}
      onActivate={activateChip} onToggle={toggleChecked} onExpand={expandChip} onDragStart={chipDragStart} onDragEnd={chipDragEnd} />
  );
  const renderArea = (a: Area) => {
    if (!isCard(a)) return null;
    const kids = tree.kidIds(a.id).map(id => areaById.get(id)!).filter(k => narrowed || !k.needsReview).sort((x, y) => compareAreaNames(x.name, y.name));
    const open = kids.length > 0 && (narrowed && kids.some(k => visibleSet.has(k.id))) !== flipped.has(a.id);
    return (
      <div key={a.id} className={`ar-chip${open ? ' is-open' : ''}`}>
        {renderChip(a, kids, open, false)}
        {open && <div className="ar-kidlist">{kids.map(k => renderChip(k, [], false, true))}</div>}
      </div>
    );
  };
  const freshIds = flag === 'review' ? sections.find(s => s.key === 'fresh')?.areas.map(a => a.id) ?? [] : [];

  return (
    <div className="ar-root">
      <style>{CSS}</style>
      {anyBusy && <div className="ar-busy" />}

      <div className="ar-head">
        <div className="ar-search">
          <input type="text" value={search} placeholder="ابحث عن منطقة أو أضف اسماً جديداً" aria-label="بحث أو إضافة منطقة"
            onChange={e => onSearchChange(e.target.value)}
            onKeyDown={e => {
              if (e.key === 'Escape') onSearchChange('');
              if (e.key === 'Enter' && q) {
                if (matches.length === 1) setInspectId(matches[0].id);
                else if (matches.length === 0 && !exactExists && !busy) createArea();
              }
            }} />
          {search && <button className="ar-search-x" title="مسح" onClick={() => onSearchChange('')}>✕</button>}
        </div>
        <button onClick={() => setScanOpen(true)} className="ar-btn is-primary">فحص المناطق</button>
        <div className="ar-menu-wrap">
          <button onClick={() => setToolsOpen(o => !o)} aria-expanded={toolsOpen} className="ar-btn">أدوات {toolsOpen ? '▴' : '▾'}</button>
          {toolsOpen && (
            <>
              <div style={{ position: 'fixed', inset: 0, zIndex: 29 }} onClick={() => setToolsOpen(false)} />
              <div className="ar-menu">
                {tools.map(t => (
                  <button key={t.title} disabled={anyBusy} onClick={() => { setToolsOpen(false); t.run(); }}>
                    <span><b>{t.title}</b><small>{t.desc}</small></span>
                  </button>
                ))}
              </div>
            </>
          )}
        </div>
      </div>

      {(reviewQueue.length + conflictCount + legacyCount > 0 || flag) && <div className="ar-pills">
        {([
          ['review', reviewQueue.length, 'بانتظار المراجعة', 'مناطق أُنشئت تلقائياً من ملفات/سيرفي بلا تطابق أكيد'],
          ['conflict', conflictCount, 'تعارض محافظة', 'ورد اسمها في ملف بمحافظة تختلف عن المحفوظة'],
          ['legacy', legacyCount, 'مرتبطة بحساب', 'صفوف قديمة من قبل توحيد نظام المناطق، ما زالت مرتبطة بحساب'],
        ] as const).filter(([f, n]) => n > 0 || flag === f).map(([f, n, label, title]) => (
          <button key={f} className={`ar-pill${flag === f ? ' is-active' : ''}`} aria-pressed={flag === f} title={title} onClick={() => toggleFlag(f)}>
            {label}<b>{n}</b>{flag === f && <span>✕</span>}
          </button>
        ))}
      </div>}

      {scanOpen && (
        <AreaScanPanel token={token} provinces={provincesSorted} onClose={() => setScanOpen(false)} onChanged={load}
          onOpenArea={id => { setScanOpen(false); setInspectId(id); }} />
      )}
      {mergeLogOpen && (
        <AreaMergeLogPanel token={token} onClose={() => setMergeLogOpen(false)}
          onUndone={(data, name) => { setAreas(data as Area[]); loadReviewQueue(); showToast(`↩️ تم التراجع، وعادت «${name}» كما كانت`); }} />
      )}
      {generalOpen && (
        <GeneralAreasPanel
          token={token}
          areas={areas}
          provinceName={(id) => provinces.find(p => p.id === id)?.name ?? null}
          onClose={() => setGeneralOpen(false)}
          onChanged={() => { load(); }}
        />
      )}
      {pendingOpen && <PendingSaleAreasPanel token={token} onClose={() => setPendingOpen(false)} onChanged={load} />}
      <div className="ar-layout">
        <div className="ar-rail">
          <div className="ar-tiles">
            {tile('all', 'all', 'كل المحافظات', [...tileCounts.values()].reduce((x, y) => x + y, 0), 'ar-tile-wide', {})}
            {provincesSorted.map(p => {
              const total = tileCounts.get(String(p.id)) ?? 0;
              return tile(String(p.id), p.id, p.name, tileCounts.get(String(p.id)) ?? 0, total === 0 ? 'is-zero' : '', {}, ids => moveAreas(ids, p.id, null));
            })}
            {tile('none', 'none', 'بلا محافظة', tileCounts.get('none') ?? 0, 'ar-tile-wide',
              tileCounts.get('none') ? { background: '#fffbeb', borderColor: '#fde68a', color: '#92400e' } : {}, ids => moveAreas(ids, null, null))}
            <button type="button" className="ar-tile ar-tile-wide" onClick={() => setGeneralOpen(true)}
              title="أسماء مناطق وردت في الزيارات ولم تطابق أي منطقة — حدّد منطقتها الصحيحة">
              <span>المناطق العامة</span><span className="ar-tile-n">{generalCount ?? '…'}</span>
            </button>
            <button type="button" className="ar-tile ar-tile-wide" onClick={() => setPendingOpen(true)}
              title="أسماء مناطق وردت في ملفات المبيعات من كل الحسابات ولم تُعرف — اربطها بمنطقتها الصحيحة">
              <span>مناطق مبيعات تنتظر الربط</span><span className="ar-tile-n">{pendingCount ?? '…'}</span>
            </button>
          </div>
          {dragCount > 0 && <div className="ar-rail-hint">أفلت {dragCount > 1 ? `${dragCount} مناطق` : 'المنطقة'} على المحافظة أو القسم</div>}
        </div>

        <div className="ar-panel" key={`${selected}`}>
          <div className="ar-panel-head">
            <div className="ar-title">
              {panelTitle}
              <small>{shownCount} منطقة{shownSales > 0 && !asList && ` · ${shownSales.toLocaleString('en-US')} سطر مبيعات`}</small>
              {waiting > 0 && <button className="ar-link" onClick={() => { const s = selected; toggleFlag('review'); setSelected(s); }}>{waiting} بانتظار المراجعة</button>}
            </div>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
            {selectedProvince && !narrowed && !addOpen && <button className="ar-btn is-primary" onClick={() => { setMerge(null); setAddOpen(true); }}>+ إضافة منطقة</button>}
            {!asList && !merge && visibleIds.length > 1 && <button className="ar-btn" disabled={anyBusy} onClick={openMerge}>دمج منطقتين</button>}
            {flag === 'review' && reviewQueue.length > 0 && <button className="ar-btn" onClick={() => setReviewOpen(true)}>مراجعة واحدة واحدة</button>}
            {asList && !flag && visibleIds.length > 0 && <button className="ar-btn" disabled={anyBusy} title="يسند محافظة لكل منطقة بلا محافظة من المبيعات أو الاسم" onClick={autoMatchProvinces}>مطابقة تلقائية</button>}
            {visibleIds.length > 0 && (
              <button className="ar-link" onClick={() => setChecked(prev => {
                const next = new Set(prev);
                if (allChecked) visibleIds.forEach(id => next.delete(id)); else visibleIds.forEach(id => next.add(id));
                return next;
              })}>{allChecked ? 'إلغاء التحديد' : 'تحديد الكل'}</button>
            )}
            </div>
          </div>

          {merge && !asList && <MergeBar pick={merge} options={mergeOptions} sales={salesById} busy={anyBusy} onPick={setMerge} onMerge={runMerge} onClose={() => setMerge(null)} />}

          {selectedProvince && !narrowed && addOpen && (
            <AddAreaForm key={`${selectedProvince.id}:${subTab}`} province={selectedProvince} provinces={provinces} subs={panelSubs} defaultSub={typeof subTab === 'number' ? subTab : ''}
              busy={anyBusy} onAdd={(name, s, adopt, level) => addToProvince(selectedProvince, name, s, adopt, level)} onOpen={setInspectId} onClose={() => setAddOpen(false)} />
          )}

          {panelSubs.length > 0 && flag !== 'review' && (
            <div className="ar-tabs">
              <button className={`ar-tab${subTab === 'all' ? ' is-active' : ''}`} onClick={() => setSubTab('all')}>الكل<small>{selectedTotal}</small></button>
              {panelSubs.map(s => (
                <button key={s.id} className={`ar-tab${subTab === s.id ? ' is-active' : ''}${dropKey === `sub${s.id}` ? ' is-drop' : ''}`} onClick={() => setSubTab(s.id)}
                  {...dropHandlers(`sub${s.id}`, ids => moveAreas(ids, s.provinceId, s.id))}>
                  {s.name}<small>{subCounts.get(String(s.id)) ?? 0}</small>
                </button>
              ))}
              <button className={`ar-tab${subTab === 'direct' ? ' is-active' : ''}${dropKey === 'subnone' ? ' is-drop' : ''}`} onClick={() => setSubTab('direct')}
                {...dropHandlers('subnone', ids => moveAreas(ids, panelSubs[0].provinceId, null))}>
                بلا قسم<small>{subCounts.get('direct') ?? 0}</small>
              </button>
            </div>
          )}

          {q && !exactExists && (
            <div className="ar-add">
              <span style={{ fontWeight: 600 }}>إضافة «{search.trim()}»</span>
              <span style={{ fontSize: 12 }}>إلى:</span>
              <select className="ar-select" value={newAreaProvince} disabled={busy} onChange={e => setNewAreaProvince(e.target.value === '' ? '' : Number(e.target.value))}>
                <option value="">بلا محافظة</option>
                {provincesSorted.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
              </select>
              <button onClick={createArea} disabled={busy} style={{ ...btnStyle('#15803d', true), background: '#15803d', color: '#fff' }}>إضافة</button>
            </div>
          )}

          {sections.length === 0 && (
            <div className="ar-empty">
              {narrowed ? 'لا توجد مناطق مطابقة.'
                : 'لا توجد مناطق معتمدة هنا.'}
            </div>
          )}

          {sections.filter(sec => asList || sec.areas.some(isCard)).map(sec => (
            <div key={sec.key} className="ar-group">
              {sec.title && (
                <div className="ar-sec">
                  {sec.onOpen ? <button onClick={sec.onOpen}>{sec.title}</button> : <span>{sec.title}</span>}
                  <small>{countOf(sec.areas)}</small>
                  <i />
                  {sec.key === 'fresh' && freshIds.length > 1 && <button className="ar-link" disabled={anyBusy} onClick={() => confirmManyReview(freshIds)}>تأكيد الكل</button>}
                </div>
              )}
              {asList
                ? <div className="ar-lines">{sec.areas.map(renderRow)}</div>
                : <div className={`ar-chips${checked.size > 0 ? ' has-selection' : ''}`}>{sec.areas.map(renderArea)}</div>}
            </div>
          ))}

          {checked.size > 0 ? (
            <div className="ar-dock">
              <span>✓ {checked.size} محددة</span>
              <select className="ar-select" value="" disabled={busy} aria-label="نقل المحددة إلى"
                onChange={e => {
                  if (!e.target.value) return;
                  const { provinceId, subProvinceId } = parseTarget(e.target.value);
                  moveAreas([...checked], provinceId, subProvinceId);
                  setChecked(new Set());
                }}>
                <option value="">نقل إلى…</option>
                <ProvinceOptions provinces={provincesSorted} subProvinces={subProvinces} />
              </select>
              <select className="ar-select" value="" disabled={busy} aria-label="وضع المحددة داخل منطقة رئيسية"
                onChange={async e => {
                  const p = areas.find(a => a.id === Number(e.target.value));
                  if (p && await applyHierarchy({ parentId: p.id, childIds: [...checked].filter(id => id !== p.id) }, `صارت ${checked.size} منطقة داخل «${p.name}»`)) setChecked(new Set());
                }}>
                <option value="">داخل منطقة رئيسية…</option>
                {dockParents.map(a => <option key={a.id} value={a.id}>{a.name}</option>)}
              </select>
              {areas.some(a => checked.has(a.id) && levelOf(a)) && (
                <select className="ar-select" value="" disabled={busy} aria-label="التقسيم الإداري للمحددة"
                  onChange={async e => { if (e.target.value && await setLevel(areas.filter(a => checked.has(a.id) && levelOf(a)).map(a => a.id), e.target.value as AreaLevel)) setChecked(new Set()); }}>
                  <option value="">التقسيم الإداري…</option>
                  {LEVELS.map(l => <option key={l} value={l}>{LEVEL_ONE[l]}</option>)}
                </select>
              )}
              {checked.size === 2 && !asList && <button className="ar-dock-btn" disabled={anyBusy} onClick={openMerge}>دمج الاثنتين</button>}
              <button className="ar-dock-btn" onClick={() => setChecked(new Set())} style={{ marginInlineStart: 'auto' }}>إلغاء</button>
            </div>
          ) : undo && (
            <div className="ar-dock">
              <span style={{ flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }} title={undo.label}>✅ {undo.label}</span>
              <button className="ar-dock-btn" disabled={busy} onClick={undoMove}>↩ تراجع</button>
              <button className="ar-dock-btn" onClick={() => setUndo(null)} title="إغلاق">✕</button>
            </div>
          )}
        </div>
      </div>

      {inspected && (
        <AreaDrawer key={inspected.id} area={inspected} areas={areas} provinces={provincesSorted} subProvinces={subProvinces} busy={anyBusy}
          inQueue={reviewQueue.some(x => x.id === inspected.id)} token={token} origins={origins}
          onClose={closeDrawer} onRename={renameArea}
          onMove={(ids, p, s) => moveAreas(ids, p, s)} onSub={(id, s) => (s == null ? assignSubOnly([id], null) : moveAreas([id], inspected.provinceId, s))}
          onLevel={setLevel} onPin={pinConflict} onSplit={splitConflict} onSplitByProvince={splitByProvince} onMerge={(from, to, a, b) => mergeInto(from, to, a, b)} onDelete={openDelete} onConfirmReview={confirmReviewItem}
          onHierarchy={applyHierarchy} onOpen={setInspectId} />
      )}

      {hierSugs !== null && (
        <HierarchySuggestions list={hierSugs} busy={anyBusy} onClose={() => setHierSugs(null)}
          onApply={async (s, picked) => {
            const ok = await applyHierarchy({
              parentId: s.parentId,
              childIds: picked.flatMap(c => (c.id != null ? [c.id] : [])),
              names: picked.flatMap(c => (c.id == null ? [c.name] : [])),
            }, `رُبطت ${picked.length} منطقة داخل «${s.parentName}»`);
            if (ok) setHierSugs(prev => prev?.filter(x => x.parentId !== s.parentId) ?? null);
          }} />
      )}

      {reviewOpen && (
        <ReviewDeck queue={reviewQueue} areas={areas} provinces={provincesSorted} subProvinces={subProvinces} busy={anyBusy} origins={origins}
          onClose={closeReview} onConfirm={confirmReviewItem} onLink={linkReviewItem} onConfirmMany={confirmManyReview}
          onMove={(id, val) => { const t = parseTarget(val); moveAreas([id], t.provinceId, t.subProvinceId, { noUndo: true }); }} />
      )}

      {mergeSugs !== null && (
        <Modal title={`🔍 اقتراحات دمج المناطق المتشابهة (${mergeSugs.length})`} maxWidth={640} onClose={() => setMergeSugs(null)}>
          {mergeSugs.length === 0 ? (
            <div style={{ fontSize: 13, color: UI.muted, padding: '6px 2px' }}>لا توجد مناطق متشابهة تحتاج مراجعة.</div>
          ) : (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
              {mergeSugs.map((s, i) => {
                const keep = s.b.sales > s.a.sales ? s.b : s.a;
                const drop = keep === s.a ? s.b : s.a;
                return (
                  <div key={`${s.a.id}-${s.b.id}`} style={{ display: 'flex', alignItems: 'center', gap: 8, background: '#fff', border: `1px solid ${UI.line}`, borderRadius: 10, padding: '8px 12px', fontSize: 13, flexWrap: 'wrap' }}>
                    <span style={{ flex: 1, minWidth: 180 }}>
                      <b>{s.a.name}</b> <span style={{ color: UI.faint, fontSize: 11 }}>({s.a.sales} مبيعة)</span>
                      <span style={{ color: '#d97706', margin: '0 6px' }}>↔</span>
                      <b>{s.b.name}</b> <span style={{ color: UI.faint, fontSize: 11 }}>({s.b.sales} مبيعة)</span>
                    </span>
                    <button disabled={anyBusy} onClick={async () => { if (await mergeInto(drop.id, keep.id, drop.name, keep.name)) setMergeSugs(prev => prev ? prev.filter((_, idx) => idx !== i) : prev); }}
                      style={{ ...btnStyle('#0d9488', true), fontSize: 11.5, padding: '4px 10px' }}>دمج في «{keep.name}»</button>
                    <button disabled={anyBusy} onClick={() => setMergeSugs(prev => prev ? prev.filter((_, idx) => idx !== i) : prev)}
                      style={{ ...btnStyle('#94a3b8', true), fontSize: 11.5, padding: '4px 10px' }}>تجاهل</button>
                  </div>
                );
              })}
            </div>
          )}
        </Modal>
      )}

      {/* 🗑️ نافذة حذف منطقة */}
      {deleteInfo && (() => {
        const rows = Object.entries(deleteInfo.usage).filter(([, v]) => v > 0);
        const isEmpty = deleteInfo.total === 0;
        return (
          <div onClick={() => !busy && setDeleteInfo(null)} style={{ position: 'fixed', inset: 0, background: 'rgba(15,23,42,0.55)', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 1000 }}>
            <div onClick={e => e.stopPropagation()} style={{ background: '#fff', borderRadius: 14, padding: 22, width: 'min(460px, 92vw)', maxHeight: '85vh', overflowY: 'auto', direction: 'rtl', boxShadow: '0 20px 50px rgba(0,0,0,0.3)' }}>
              <h3 style={{ margin: '0 0 12px', fontSize: 17, color: '#0f172a' }}>🗑️ حذف منطقة «{deleteInfo.name}»</h3>
              {isEmpty ? (
                <p style={{ fontSize: 14, color: '#475569', margin: '0 0 16px' }}>لا توجد أي بيانات مرتبطة بهذه المنطقة. يمكن حذفها مباشرة.</p>
              ) : (
                <>
                  <div style={{ background: '#fffbeb', border: '1px solid #fcd34d', borderRadius: 10, padding: 12, marginBottom: 14 }}>
                    <strong style={{ fontSize: 13, color: '#92400e' }}>⚠️ هذه المنطقة مرتبطة ببيانات:</strong>
                    <ul style={{ margin: '8px 0 0', paddingInlineStart: 20, fontSize: 13, color: '#78350f' }}>
                      {rows.map(([k, v]) => <li key={k}>{USAGE_LABELS[k] || k}: <b>{v}</b></li>)}
                    </ul>
                  </div>
                  {deleteInfo.pharmacyVisitDetails.length > 0 && (
                    <div style={{ background: '#f8fafc', border: '1px solid #e2e8f0', borderRadius: 10, padding: 10, marginBottom: 14 }}>
                      <strong style={{ fontSize: 12.5, color: '#334155' }}>🧾 تفاصيل زيارات الصيدليات:</strong>
                      <ul style={{ margin: '6px 0 0', paddingInlineStart: 18, fontSize: 12.5, color: '#475569', maxHeight: 140, overflowY: 'auto' }}>
                        {deleteInfo.pharmacyVisitDetails.map((v, i) => (
                          <li key={i}>{v.repName ?? 'مندوب غير معروف'} — {v.pharmacyName} <span style={{ color: '#94a3b8' }}>({new Date(v.visitDate).toLocaleDateString('ar-IQ')})</span></li>
                        ))}
                      </ul>
                    </div>
                  )}
                  {deleteInfo.blocking && (
                    <p style={{ fontSize: 12.5, color: '#b91c1c', margin: '0 0 12px' }}>
                      ⛔ لوجود مبيعات مرتبطة لا يمكن «تصفير» المنطقة — يجب <b>نقل</b> بياناتها إلى منطقة أخرى قبل الحذف.
                    </p>
                  )}
                  <div style={{ marginBottom: 14 }}>
                    <div style={{ fontSize: 13, fontWeight: 600, color: '#1e293b', marginBottom: 6 }}>① نقل البيانات إلى منطقة أخرى ثم الحذف:</div>
                    <div style={{ display: 'flex', gap: 8 }}>
                      <select value={deleteTransferTo} onChange={e => setDeleteTransferTo(e.target.value ? Number(e.target.value) : '')} disabled={busy}
                        style={{ flex: 1, padding: '8px 10px', borderRadius: 8, border: '1px solid #cbd5e1', fontSize: 14, direction: 'rtl' }}>
                        <option value="">— اختر منطقة الوجهة —</option>
                        {areas.filter(a => a.id !== deleteInfo.id).map(a => <option key={a.id} value={a.id}>{a.name}</option>)}
                      </select>
                      <button onClick={() => confirmDelete('transfer')} disabled={busy || !deleteTransferTo} style={{ ...btnStyle('#0d9488', true), fontSize: 13, opacity: (busy || !deleteTransferTo) ? 0.5 : 1 }}>نقل وحذف</button>
                    </div>
                  </div>
                </>
              )}
              {!deleteInfo.blocking && (
                <div style={{ marginBottom: 14 }}>
                  {!isEmpty && <div style={{ fontSize: 13, fontWeight: 600, color: '#1e293b', marginBottom: 6 }}>② تصفير (فصل) البيانات ثم الحذف:</div>}
                  <button onClick={() => confirmDelete('detach')} disabled={busy} style={{ ...btnStyle('#dc2626', true), fontSize: 13, padding: '6px 16px', width: '100%' }}>
                    {busy ? '...' : (isEmpty ? '🗑️ حذف المنطقة' : '🗑️ تصفير البيانات وحذف المنطقة')}
                  </button>
                </div>
              )}
              <div style={{ display: 'flex', justifyContent: 'flex-start' }}>
                <button onClick={() => setDeleteInfo(null)} disabled={busy} style={{ ...btnStyle('#64748b', true), fontSize: 13 }}>إلغاء</button>
              </div>
            </div>
          </div>
        );
      })()}
    </div>
  );
}
