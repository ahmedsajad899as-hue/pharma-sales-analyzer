// ════════════════════════════════════════════════════════════════════════════
// shortItemName.js — اسم ايتم مختصر للقراءة السريعة (طلب المستخدم 2026-12-16):
// «AMOKLAVIN BID 1000MG 10TAB» ← «amoklavin 1000»، «Potafast 50 mg» ← «potafast».
//
// الجرعة تُكتب فقط حين تميّز: إن كان للاسم التجاري جرعة واحدة في الكتالوج تُحذف. رقم بلا وحدة
// («Zinc 20») يبقى دائماً لأنه قد يكون جزءاً من الاسم. والشكل غير الحب/الكبسول (شراب، فيال) يبقى.
// للعرض فقط، لا للمطابقة. اختباره: scripts/test-short-item-name.mjs
// ════════════════════════════════════════════════════════════════════════════

import prisma from './prisma.js';

const DROP = /^(bid|tabs?|tablets?|caps?|capsules?|caplets?|f\.?c\.?t?|sachets?|pcs|box)$/;
const KEEP_AFTER = /^(plus|forte|extra|duo|kids|junior|xr|sr|mr|er|iv|im|syrup|susp|suspension|vial|amp|ampoule|drops?|cream|gel|oint|ointment|spray|inhaler|supp|lotion)$/;
const DOSE = /(?<![\p{L}\d.,/])(\d+(?:[.,]\d+)?(?:\/\d+(?:[.,]\d+)?)?)\s*(mg|mcg|µg|gm|g|iu|%)?(?![\p{L}\d.])/u;
const words = (s) => s.replace(/[^\p{L}\p{N}.%'-]+/gu, ' ').split(' ').map(w => w.replace(/^[.'-]+|[.'-]+$/g, '')).filter(Boolean);

/** @returns {{brand:string, dose:string, hasUnit:boolean, tail:string}} */
export function parseItemName(name) {
  const s = String(name ?? '').toLowerCase()
    .replace(/\([^)\d]*\)/g, ' ')
    .replace(/\bi\.?\s?([vm])\b\.?/g, 'i$1')
    .replace(/\/?\s*\d+(?:\.\d+)?\s*ml\b/g, ' ')
    .replace(/\b(sachets?|tabs?|tablets?|caps?|capsules?)\s*\d+\b(?!\s*(?:mg|mcg|gm?|iu|%))/g, '$1')
    .replace(/\b\d+\s*sachets?\b/g, ' ');
  const m = s.match(DOSE);
  const brand = words(m ? s.slice(0, m.index) : s).filter(w => !DROP.test(w)).join(' ');
  if (!m || !brand) return { brand: brand || String(name ?? '').trim(), dose: '', hasUnit: false, tail: '' };
  const grams = /^gm?$/.test(m[2] ?? '');
  const dose = grams && !m[1].includes('/') ? String(+(Number(m[1].replace(',', '.')) * 1000).toFixed(2)) : m[1] + (m[2] === '%' ? '%' : '');
  const tail = words(s.slice(m.index + m[0].length)).filter(w => KEEP_AFTER.test(w)).join(' ');
  return { brand, dose, hasUnit: !!m[2], tail };
}

/** جرعات كل اسم تجاري في الكتالوج. */
export function dosesByBrand(names) {
  const map = new Map();
  for (const n of names) {
    const { brand, dose } = parseItemName(n);
    if (!dose) continue;
    if (!map.has(brand)) map.set(brand, new Set());
    map.get(brand).add(dose);
  }
  return map;
}

export function shortItemName(name, doses = new Map()) {
  const { brand, dose, hasUnit, tail } = parseItemName(name);
  const showDose = dose && (!hasUnit || (doses.get(brand)?.size ?? 0) > 1);
  return [brand, showDose && dose, tail].filter(Boolean).join(' ');
}

const TTL_MS = 10 * 60 * 1000;
let cache = null;

/** دالة الاختصار جاهزة بجرعات الكتالوج (تُحفظ 10 دقائق، فالمحادثة تتحدث كل 45 ثانية). */
export async function loadItemShortener() {
  if (!cache || Date.now() - cache.at > TTL_MS) {
    const items = await prisma.item.findMany({ select: { name: true } });
    cache = { at: Date.now(), doses: dosesByBrand(items.map(i => i.name)) };
  }
  const { doses } = cache;
  return (name) => shortItemName(name, doses);
}
