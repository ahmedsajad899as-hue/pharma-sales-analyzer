// النص المحفوظ في صف اللكوديشن المُدخل من التطبيق (بوت/فاتورة/إكسل). rawData يحمل نسخة من اسم
// الايتم والشركة وقت الحفظ، ودمج الايتمات يغيّر Sale.itemId وحده — فالعرض والتصدير يأخذان الاسم
// من الايتم المرتبط الآن، ويتوحّد تلقائياً بعد أي دمج. صفوف إكسل ميركاتو الأصلية لا تُمسّ.
// الشركة محفوظة بمكانين: company (نافذة ملف اللكوديشن) و«الصنف» (سطور التقرير والتصدير).

const COMPANY_HEADER = 'الصنف';
const ITEM_HEADER = 'اسم المادة بالمكتب';
const text = (v) => String(v ?? '').trim();

/**
 * نسخة الصف للعرض: اسم الايتم المرتبط، و«الصنف» الفارغ (أو الذي يحمل اسم الايتم خطأً) من شركة
 * الصف وإلا شركة الايتم. لا يغيّر الأصل.
 * @param {object|null} raw
 * @param {{name?:string, scientificCompany?:{name:string}|null, company?:{name:string}|null}|null} item
 */
export function linkedRowText(raw, item) {
  if (!raw?._mercatoShaped) return raw;
  const out = { ...raw };
  const cur = text(raw[COMPANY_HEADER]);
  if (!cur || cur === text(raw[ITEM_HEADER])) {
    const company = text(raw.company) || text(item?.scientificCompany?.name || item?.company?.name);
    if (company) out[COMPANY_HEADER] = company;
  }
  if (text(item?.name)) out[ITEM_HEADER] = item.name;
  return out;
}

/** نفسها على Sale بـrawData نصّي (مسارات التصدير). */
export function withLinkedRowText(sale) {
  if (typeof sale.rawData !== 'string' || !sale.rawData.includes('_mercatoShaped')) return sale;
  try { return { ...sale, rawData: JSON.stringify(linkedRowText(JSON.parse(sale.rawData), sale.item)) }; } catch { return sale; }
}

/** يكتب الشركة في المكانين معاً (raw يُعدَّل). header = ترويسة الشركة في الملف، إن كان ملف ميركاتو. */
export function setRowCompany(raw, company, header = null) {
  raw.company = text(company) || null;
  if (header) raw[header] = text(company);
}
