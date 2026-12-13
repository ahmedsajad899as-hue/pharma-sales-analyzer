// «أعد الفحص» في «رسائل صحّحها المراجعون» (2026-12-14): هل يقرأ المحلّل **الحالي** الرسالة كما
// حفظها المراجِع؟ إن نعم فقد أصلحها تعديل سابق للمحلّل ⇒ تُعلَّم «أُصلحت». لا تعليم هنا — فحص فقط.
//
// المقارنة على الأسطر: نفس العدد، ولكل سطر محفوظ سطر مقروء بنفس الكمية والبونص واسم يدلّ عليه.
// الاسم المحفوظ اسم كتالوج («Bleedaceas amp») والمقروء كما كُتب («بليداسيز») ⇒ يُطابَق بـbrandDoseFallback
// على كتالوج مصغّر = أصناف المراجِع نفسها. الصيدلية تُقارن فقط إن كان سبب التصحيح «صيدلية لم تُقرأ».
import { brandDoseFallback } from '../modules/orders/orders.service.js';
import { normalizeItemKey } from './itemResolver.js';
import { similarity } from './fuzzyMatch.js';

const key = (s) => normalizeItemKey(String(s ?? '')).replace(/\s+/g, ' ').trim();
const arKey = (s) => String(s ?? '').replace(/[أإآ]/g, 'ا').replace(/ة/g, 'ه').replace(/ى/g, 'ي')
  .replace(/^(?:ال)?(?:صيدلي[ةه]|ص)\s*[./:]?\s*/, '').replace(/\s+/g, ' ').trim();
// بونص كتبه المراجِع من عرض الشركة (Selovita 30%…) ليس في النص — لا يُحسب على المحلّل.
const BONUS_IN_TEXT_RE = /\+|بونص|بونس|bonus|%|٪/i;

function nameMatches(read, savedIdx, savedLines) {
  const r = key(read), s = key(savedLines[savedIdx].item);
  if (!r || !s) return false;
  if (r === s || s.includes(r) || r.includes(s)) return true;
  const catalog = savedLines.map((l, i) => ({ id: i, name: l.item }));
  const fb = brandDoseFallback(read, catalog);
  if (fb?.canonicalItem) return fb.canonicalItem.id === savedIdx;
  // ملتبس بين أسطر المراجِع نفسها (جرعتان لنفس العلامة) — الجرعة المكتوبة فيصل، وإلا فالعلامة تكفي.
  if (fb?.candidates?.some(c => c.id === savedIdx)) return true;
  const rb = r.split(' ')[0], sb = s.split(' ')[0];
  return rb.length >= 4 && similarity(rb, sb) >= 0.8;
}

/**
 * @param {{ saved: object[]|null, sourceText: string, reasons: string }} kase
 * @param {object[]|null} rows  ما يقرؤه المحلّل الآن (parseOrderRowsWithoutAi/ForReview)
 * @returns {{ ok: boolean, why: string|null }}
 */
export function compareCaseToRows(kase, rows) {
  const savedSides = Array.isArray(kase?.saved) ? kase.saved : [];
  const savedLines = savedSides.flatMap(s => (s?.lines || []).filter(l => l && String(l.item ?? '').trim() && Number(l.qty) > 0));
  const read = (rows || []).filter(r => String(r.item ?? '').trim());
  if (!savedLines.length) return read.length ? { ok: false, why: 'المحلّل ما زال يراها طلبية' } : { ok: true, why: null };
  if (!read.length) return { ok: false, why: 'لم تُقرأ أصناف' };
  if (read.length !== savedLines.length) return { ok: false, why: `عدد الأسطر ${read.length} بدل ${savedLines.length}` };
  const bonusInText = BONUS_IN_TEXT_RE.test(String(kase.sourceText ?? ''));
  const used = new Set();
  for (let i = 0; i < savedLines.length; i++) {
    const sl = savedLines[i];
    const j = read.findIndex((r, k) => !used.has(k) && nameMatches(r.item, i, savedLines));
    if (j < 0) return { ok: false, why: `الصنف «${sl.item}» لم يُقرأ` };
    used.add(j);
    const r = read[j];
    if (Number(r.quantity) !== Number(sl.qty)) return { ok: false, why: `كمية «${sl.item}» ${r.quantity ?? 'فارغة'} بدل ${sl.qty}` };
    const rb = Number(r.bonus) || 0, sb = Number(sl.bonus) || 0;
    if (rb !== sb && (rb !== 0 || bonusInText)) return { ok: false, why: `بونص «${sl.item}» ${rb} بدل ${sb}` };
  }
  if (/صيدلي[ةه] لم تُقرأ/.test(String(kase.reasons ?? ''))) {
    const want = savedSides.map(s => arKey(s.pharmacy)).filter(Boolean);
    const got = new Set(read.map(r => arKey(r.pharmacy)).filter(Boolean));
    if (want.some(w => ![...got].some(g => g === w || g.includes(w) || w.includes(g)))) return { ok: false, why: 'الصيدلية لم تُقرأ' };
  }
  return { ok: true, why: null };
}

/** شكل «قرأها المحلّل» نفسه (Side[]) — للعرض بجانب القراءة القديمة. */
export function rowsToSides(rows) {
  const by = new Map();
  for (const r of rows || []) {
    const k = `${r.pharmacy ?? ''}\u0000${r.warehouse ?? ''}`;
    if (!by.has(k)) by.set(k, { pharmacy: r.pharmacy || '', area: r.area || '', warehouse: r.warehouse || '', lines: [] });
    by.get(k).lines.push({ item: r.item, qty: r.quantity ?? 0, bonus: r.bonus ?? 0 });
  }
  return [...by.values()];
}
