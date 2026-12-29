// شركة صف اللكوديشن المُدخل من التطبيق (بوت/فاتورة/إكسل). تُحفظ في rawData بمكانين: company
// (تقرؤه نافذة ملف اللكوديشن) و«الصنف» (ترويسة ميركاتو، تقرؤها سطور التقرير والتصدير).
// تعديل الشركة كان يحدّث الأول وحده، وتعديل الايتم كان يكتب اسم الايتم في الثاني (2026-12-29).

const COMPANY_HEADER = 'الصنف';
const ITEM_HEADER = 'اسم المادة بالمكتب';
const text = (v) => String(v ?? '').trim();

/** هل «الصنف» في صف مُدخل من التطبيق فارغ أو يحمل اسم الايتم خطأً؟ صفوف إكسل ميركاتو لا تُمسّ. */
export function needsCompany(raw) {
  if (!raw?._mercatoShaped) return false;
  const cur = text(raw[COMPANY_HEADER]);
  return !cur || cur === text(raw[ITEM_HEADER]);
}

/** الصف للعرض و«الصنف» فيه من company ثم من شركة الايتم. لا يغيّر الأصل. */
export function withCompany(raw, itemCompany = '') {
  if (!needsCompany(raw)) return raw;
  const company = text(raw.company) || text(itemCompany);
  return company ? { ...raw, [COMPANY_HEADER]: company } : raw;
}

/** يكتب الشركة في المكانين معاً (raw يُعدَّل). header = ترويسة الشركة في الملف، إن كان ملف ميركاتو. */
export function setRowCompany(raw, company, header = null) {
  raw.company = text(company) || null;
  if (header) raw[header] = text(company);
}
