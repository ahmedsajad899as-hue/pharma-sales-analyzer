/**
 * استخراج اسم الشركة من الصف الخام للملف المرفوع — مشترك بين التحليل الشامل
 * (reports.routes.js) وطابور مراجعة الايتمات (companies.controller.js).
 */
import { COLUMN_ALIASES, detectMercatoFormat } from '../modules/sales/sales.service.js';
import { isPlaceholderCompanyValue, extractCompanyFromCode } from './companyResolver.js';

// Column names that represent "product/item code" in uploaded files —
// these often contain the company name (e.g. "HUMANISTurkeyN/A")
const COMPANY_CODE_KEYS = [
  'رقم المادة', 'رقم الماده', 'رقم مادة', 'رقم الماد', 'كود المادة',
  'product code', 'item code', 'material code', 'material no', 'item no',
  'code', 'كود', 'رقم',
];

// في ملف ميركاتو «اسم الشركة» هو الصيدلية المشترية لا الشركة المصنّعة (راجع
// mercatoColumnMap في sales.service.js) — بينما COLUMN_ALIASES.company يتضمّنها
// لأنها تعني الشركة فعلاً في ملفات أخرى. بلا هذا الاستثناء كانت أسماء الصيدليات
// تظهر ضمن تبويب «الشركة» بالتحليل الشامل لكل ايتم لم يُربَط بعد بشركة حقيقية
// (Item.companyId فارغ) فيسقط extractCompanyFromRaw للأولوية 1 على هذا العمود.
const MERCATO_PHARMACY_ALIASES = new Set(['اسم الشركة', 'اسم الشركه']);
const companyAliasesFor = (isMercato) =>
  isMercato ? COLUMN_ALIASES.company.filter(a => !MERCATO_PHARMACY_ALIASES.has(a)) : COLUMN_ALIASES.company;

/** اسم الشركة كما ورد في صف الملف المرفوع (Sale.rawData)، أو null. */
export const extractCompanyFromRaw = (rawData) => {
  if (!rawData) return null;
  try {
    const raw = typeof rawData === 'string' ? JSON.parse(rawData) : rawData;
    const isMercato = detectMercatoFormat(Object.keys(raw));
    // ميركاتو: «الصنف» هو الشركة المصنّعة الفعلية (Deva/HUMANIS...) — أولوية قصوى
    // قبل أي محاولة عامة، فلا تصل القراءة إلى عمود الصيدلية أصلاً.
    if (isMercato) {
      for (const key of ['الصنف', 'صنف']) {
        if (raw[key] && String(raw[key]).trim() && !isPlaceholderCompanyValue(raw[key])) return String(raw[key]).trim();
      }
    }
    // Priority 1: an actual "company name" column (الشركة/company/المورد/...) —
    // this is the real source of truth when present, even if its value is a
    // messy concatenation like "HUMANISTurkeyN/A".
    for (const key of companyAliasesFor(isMercato)) {
      if (raw[key] && String(raw[key]).trim() && !isPlaceholderCompanyValue(raw[key])) return String(raw[key]).trim();
    }
    // ملفات المكتب: «القسم» يحمل اسم الشركة (AROMA) و«الصنف» نوع الزبون (مذخر).
    // بعد أعمدة الشركة الصريحة وقبل أكواد المواد؛ والترويسة قد تأتي بمسافات زائدة.
    for (const [k, v] of Object.entries(raw)) {
      if (/^(ال)?قسم$/.test(k.trim()) && !isPlaceholderCompanyValue(v)) return String(v).trim();
    }
    // Priority 2: known "item/material code" columns, which on some files
    // carry the company name instead (e.g. "رقم المادة" → "HUMANISTurkeyN/A").
    for (const key of COMPANY_CODE_KEYS) {
      if (raw[key] && String(raw[key]).trim() && !isPlaceholderCompanyValue(raw[key])) return String(raw[key]).trim();
    }
    // Priority 3: scan remaining keys for one whose value looks like a company
    // code (Latin letters only, no spaces). Restricted to "code"/"كود" headers —
    // NOT a bare "رقم"/"number" substring, which also matches invoice/order
    // number columns ("رقم الفاتورة") and was wrongly picking up invoice
    // numbers as the "company name".
    for (const [k, v] of Object.entries(raw)) {
      const val = String(v || '').trim();
      if (val && !isPlaceholderCompanyValue(val) && /^[A-Za-z0-9/\-_]+$/.test(val) && val.length > 3 && val.length < 40) {
        const keyLower = k.toLowerCase();
        const looksLikeInvoiceOrOrder = keyLower.includes('فاتورة') || keyLower.includes('فاتوره') || keyLower.includes('invoice') || keyLower.includes('طلب') || keyLower.includes('order');
        if (!looksLikeInvoiceOrOrder && (keyLower.includes('code') || keyLower.includes('كود'))) {
          return val;
        }
      }
    }
  } catch { /* ignore */ }
  return null;
};

/**
 * أسماء الشركات المختلفة الواردة في صفوف ايتم واحد، جاهزة للعرض: تُقطع لاحقة
 * الدولة (DevaTurkeyN/A → Deva) وتُستبعد أكواد المواد الرقمية التي ليست أسماء.
 */
export function companyNamesFromRows(rawRows) {
  const byKey = new Map();
  for (const rawData of rawRows) {
    const raw = extractCompanyFromRaw(rawData);
    if (!raw || !/\p{L}{2}/u.test(raw)) continue;
    const name = extractCompanyFromCode(raw) || raw;
    if (/^[A-Za-z]{0,4}[-_/]?\d+$/.test(name)) continue;   // كود مادة مثل BIO100
    const key = name.toLowerCase().replace(/\s+/g, ' ');
    if (!byKey.has(key)) byKey.set(key, name);
  }
  return [...byKey.values()];
}
