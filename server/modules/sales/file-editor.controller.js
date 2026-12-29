/**
 * محرّر الملف المرفوع — تعديل صفوف الإكسل بعد رفعه.
 *
 * التقارير والتصدير تُبنى على صفوف Sale لا على ملف الإكسل (بايتات الملف لا
 * تُحفظ لملفات المبيعات). لذلك «تعديل الإكسل» = تعديل صفوف Sale مباشرةً،
 * وبذلك ينعكس التعديل تلقائياً في كل التقارير والتصدير بلا مزامنة إضافية.
 *
 * الحقول الأساسية (مندوب/منطقة/ايتم/صيدلية) مرتبطة بجداول عبر FK، فتعديلها
 * نصياً يمرّ بنفس دوال التوحيد المستعملة وقت الرفع — وإلا نشأت صفوف مكررة
 * بأسماء مختلفة. ويُحدَّث rawData أيضاً لأن التصدير يقرأ منه.
 */

import { resolveConditionItems, itemPickMessage } from '../../lib/conditionItemGuard.js';
import { CONDITION_VARIANT } from '../../lib/saleFingerprint.js';
import prisma from '../../lib/prisma.js';
import { reapplyInactiveBatches } from '../../lib/cumulativeFile.js';
import {
  findOrCreateArea, findOrCreateItem, findOrCreateCustomer, findRepByName,
} from './sales.repository.js';
import { COLUMN_ALIASES, isManualInvoiceSource } from './sales.service.js';

/** منطقة موجودة لصف يُحرَّر — المحرّر لا يُنشئ مناطق (2026-12-25). */
async function existingArea(value, userId) {
  const name = String(value ?? '').trim();
  const area = await findOrCreateArea(name || 'غير محدد', userId, null, { create: !name });
  if (!area) throw new Error(`المنطقة «${name}» غير موجودة — اكتب اسم منطقة موجودة`);
  return area;
}

const CORE_FIELDS = new Set([
  'repName', 'areaName', 'itemName', 'customerName',
  'quantity', 'totalValue', 'saleDate', 'recordType',
]);

/** أسماء الأعمدة الأساسية كما تظهر للمستخدم. */
export const CORE_LABELS = {
  repName:     'المندوب',
  areaName:    'المنطقة',
  itemName:    'الايتم',
  customerName:'الصيدلية',
  quantity:    'الكمية',
  totalValue:  'القيمة',
  saleDate:    'التاريخ',
  recordType:  'النوع',
};

/** مندوب تجاري بالاسم — ينشئه إن لم يوجد (نفس سلوك الرفع). */
async function resolveRep(name, userId) {
  const trimmed = String(name ?? '').trim() || 'غير محدد';
  const existing = await findRepByName(trimmed, userId);
  if (existing) return existing;
  return prisma.medicalRepresentative.create({ data: { name: trimmed, userId } });
}

/**
 * في ملف ميركاتو «اسم المذخر» عمود حقيقي منفصل (المذخر المجهِّز، لا الزبون —
 * راجع mercatoColumnMap في sales.service.js) بينما COLUMN_ALIASES.customer
 * يحوي أسماء «مذخر/مخزن/مستودع» لأن هذه الترويسة تعني الزبون فعلاً في ملفات
 * أخرى. بلا هذا الاستثناء كان محرّر الملف يبتلع عمود «اسم المذخر» الخام تحت
 * حقل customerName (فتُستبدَل قيمته الحقيقية بصيدلية الصف بدل مذخره الفعلي،
 * وعند الحفظ يُكتب تعديل الصيدلية فوق عمود المذخر الخام) — لملفات ميركاتو
 * نستبعد هذه الأسماء من مطابقة customerName فيبقى العمود مستقلاً (extra).
 */
const _MERCATO_WAREHOUSE_TERMS = new Set([
  'مذخر', 'المذخر', 'اسم المذخر', 'مخزن', 'المخزن', 'اسم المخزن',
  'مستودع', 'المستودع', 'اسم المستودع', 'warehouse', 'store', 'depot',
]);
function customerAliasesFor(isMercato) {
  if (!isMercato) return COLUMN_ALIASES.customer;
  return COLUMN_ALIASES.customer.filter(a => !_MERCATO_WAREHOUSE_TERMS.has(a));
}

/**
 * يربط كل حقل أساسي بمفتاح rawData المقابل في هذا الملف تحديداً.
 * الترويسات تختلف بين الملفات، فنبحث عن أول مفتاح موجود فعلاً يطابق alias.
 */
function buildRawKeyMap(sampleRaw, isMercato = false) {
  const keys = Object.keys(sampleRaw || {});
  const lower = keys.map(k => String(k).toLowerCase().trim());
  const pick = (aliases) => {
    for (const a of aliases) {
      const i = lower.indexOf(String(a).toLowerCase());
      if (i !== -1) return keys[i];
    }
    return null;
  };
  return {
    repName:      pick(COLUMN_ALIASES.repName),
    areaName:     pick(COLUMN_ALIASES.area),
    itemName:     pick(COLUMN_ALIASES.item),
    customerName: pick(customerAliasesFor(isMercato)),
    quantity:     pick(COLUMN_ALIASES.quantity),
    totalValue:   pick(COLUMN_ALIASES.totalValue),
    saleDate:     pick(COLUMN_ALIASES.date),
  };
}

/**
 * نسخة من buildRawKeyMap تفحص مفاتيح كل صفوف الملف (allKeys) بدل عيّنة صف
 * واحد، وتُرجع كل التهجئات المطابقة لكل حقل أساسي (مصفوفة لا مفتاحاً واحداً).
 * ملف واحد قد يخلط تهجئتين لنفس الحقل بين قسم المبيعات وقسم الإرجاعات (مثال
 * فعلي: «الايتم» في قسم و«المادة» في آخر، وكلاهما ضمن COLUMN_ALIASES.item) —
 * بعيّنة صف واحد كانت تهجئة القسم الآخر تسرّب كعمود «إضافي» يتيم منفصل بدل أن
 * تندمج في نفس عمود الحقل الأساسي. تُستعمل في القراءة (getFileRows) فقط —
 * الحفظ (saveFileRows) يبقى على buildRawKeyMap القديمة عمداً حتى لا تتغيّر
 * آلية كتابة تعديلات الحقول الأساسية على rawData.
 */
function buildRawKeyMapMulti(allKeys, isMercato = false) {
  const byLower = new Map();
  for (const k of allKeys) {
    const norm = String(k).toLowerCase().trim();
    if (!byLower.has(norm)) byLower.set(norm, []);
    byLower.get(norm).push(k);
  }
  const pickAll = (aliases) => {
    const found = [];
    for (const a of aliases) {
      const ks = byLower.get(String(a).toLowerCase().trim());
      if (ks) found.push(...ks);
    }
    return found;
  };
  return {
    repName:      pickAll(COLUMN_ALIASES.repName),
    areaName:     pickAll(COLUMN_ALIASES.area),
    itemName:     pickAll(COLUMN_ALIASES.item),
    customerName: pickAll(customerAliasesFor(isMercato)),
    quantity:     pickAll(COLUMN_ALIASES.quantity),
    totalValue:   pickAll(COLUMN_ALIASES.totalValue),
    saleDate:     pickAll(COLUMN_ALIASES.date),
  };
}

/**
 * مبيعات الفواتير المصوّرة/اليدوية (ManualSalesModal) تُخزّن rawData بمفاتيح
 * إنجليزية حرفية (invoiceNumber/warehouse/unitPrice/bonus/company) بينما بقية
 * صفوف الملف (من الإكسل) تحمل ترويسات عربية — فبدون هذا التحويل كانت هذه
 * الحقول تظهر كأعمدة إنجليزية منفصلة بدل أن تنزل تحت نفس أعمدة «رقم الفاتورة/
 * الشركة/سعر الوحدة/الكمية المجانية» الموجودة أصلاً في الملف، فتبدو فارغة.
 * pharmacy تُحذَف لأنها مكرّرة مع عمود «الصيدلية» الأساسي (customerName)،
 * وsource علامة داخلية لا تهم المستخدم.
 * لا تُكتب القيمة إن كان المفتاح العربي موجوداً بالفعل (تعديل يدوي سابق) حتى
 * لا يُستبدَل تعديل حديث بقيمة إنجليزية أقدم.
 */
function translateManualInvoiceRaw(raw) {
  if (!raw || !isManualInvoiceSource(raw.source)) return raw;
  const out = { ...raw };
  // صف حُفظ داخل ملف ميركاتو: قيمه مكتوبة أصلاً تحت ترويسات الملف — تُسقَط النظائر
  // الإنجليزية فقط (لا تُنقَل لمفاتيح عربية عامة تُنشئ أعمدة/تبتلع «اسم الشركة»).
  if (raw._mercatoShaped) {
    for (const k of ['invoiceNumber', 'warehouse', 'pharmacy', 'unitPrice', 'bonus', 'company', 'notes', 'scientificRep', 'source']) delete out[k];
    return out;
  }
  const move = (from, to) => {
    if (out[from] === undefined) return;
    if (out[to] === undefined && out[from] !== '' && out[from] !== null) out[to] = out[from];
    delete out[from];
  };
  move('invoiceNumber', 'رقم الفاتورة');
  move('warehouse',     'المذخر');
  move('unitPrice',     'سعر الوحدة');
  move('bonus',         'الكمية المجانية');
  move('company',       'الشركة');
  delete out.pharmacy;
  delete out.source;
  return out;
}

/**
 * أعمدة إضافية (بلا FK) قد تحمل تهجئات مختلفة لنفس الحقل المنطقي بين أقسام/
 * ملفات مختلفة (مثال شائع: قسم المبيعات وقسم الإرجاعات في نفس الملف يسمّيان
 * عمود الشركة باسمين مختلفين) — بدون دمجها تظهر أعمدة شبه مكررة، نصفها فارغ
 * حسب أي قسم يخصّ الصف. نفس مجموعات الترادف المستعملة في تصدير التقارير
 * (ReportsPage.tsx buildSheet) لكن هنا فقط للحقول الإضافية غير الأساسية.
 */
const EXTRA_ALIAS_GROUPS = [
  ['الشركة', 'الشركه', 'اسم الشركة', 'اسم الشركه'],
  ['رقم الفاتورة', 'رقم الفاتوره', 'رقم طلبية المذخر', 'رقم طلبيه المذخر',
   'رقم الطلبية', 'رقم الطلبيه', 'رقم الطلب'],
  ['سعر الوحدة', 'سعر الوحده', 'السعر', 'سعر'],
  ['الكمية المجانية', 'الكمية المجانيه', 'الكميه المجانية', 'الكميه المجانيه',
   'كمية البونص', 'الكمية البونص', 'كميه البونص', 'البونص'],
  ['المذخر', 'اسم المذخر', 'المخزن', 'اسم المخزن', 'المستودع', 'اسم المستودع'],
];
function groupOfExtra(key) {
  const norm = String(key).trim().toLowerCase();
  return EXTRA_ALIAS_GROUPS.find(g => g.some(a => a.toLowerCase() === norm)) ?? null;
}

/**
 * «رقم المادة» يحمل كود الشركة في بعض الملفات على صفوف الإرجاعات تحديداً
 * (حيث عمود «الشركة» نفسه فارغ) — نفس الملاحظة والمعالجة الموجودة أصلاً في
 * تصدير التقارير (ReportsPage.tsx buildSheet/buildMergedSheet: "رقم المادة
 * carries the company code on rows where الشركة is blank"). هنا نطبّق نفس
 * المنطق على شبكة تعديل الملف: قيمة رقم المادة تُنقَل لعمود الشركة عندما
 * تكون الشركة فارغة لذلك الصف تحديداً، والعمود نفسه لا يظهر بعدها منفصلاً.
 */
const ITEM_CODE_KEY_RE = /^رقم\s*الماد[ةه]$/;

/** يتحقق أن المستخدم يملك الملف (التعديل مسموح للمالك فقط). */
async function assertOwner(fileId, userId) {
  const file = await prisma.uploadedFile.findUnique({
    where: { id: fileId }, select: { id: true, userId: true, originalName: true, sourceSystem: true },
  });
  if (!file) return { error: 'الملف غير موجود', status: 404 };
  if (userId && file.userId && file.userId !== userId) {
    return { error: 'لا تملك صلاحية تعديل هذا الملف', status: 403 };
  }
  return { file };
}

/** يأخذ لقطة كاملة لصفوف الملف — مرة واحدة فقط، قبل أول تعديل. */
async function ensureSnapshot(fileId) {
  const existing = await prisma.fileEditSnapshot.findUnique({ where: { fileId }, select: { id: true } });
  if (existing) return { created: false };
  const rows = await prisma.sale.findMany({
    where:  { uploadedFileId: fileId },
    select: {
      representativeId: true, areaId: true, itemId: true, customerId: true,
      quantity: true, totalValue: true, saleDate: true, recordType: true,
      rawData: true, userId: true,
    },
    // الترتيب ضروري: الاسترجاع يعيد الإدراج بترتيب المصفوفة، وبدونه تعود
    // الصفوف بترتيب مختلف عن الملف الأصلي.
    orderBy: { id: 'asc' },
  });
  await prisma.fileEditSnapshot.create({
    data: { fileId, rowCount: rows.length, payload: JSON.stringify(rows) },
  });
  return { created: true, rowCount: rows.length };
}

/**
 * يبني أعمدة وصفوف شبكة تعديل الملف — مستخرجة من getFileRows لتُستعمل أيضاً
 * في إعادة حساب Sale.isHidden عند تغيير فلتر عمود (recomputeHiddenForFile)،
 * فتبقى «القيمة المعروضة لكل خلية» مصدراً واحداً بدل تكرار المنطق مرتين.
 */
async function buildFileGrid(fileId, isMercato) {
    const sales = await prisma.sale.findMany({
      where: { uploadedFileId: fileId },
      select: {
        id: true, quantity: true, totalValue: true, saleDate: true, recordType: true, rawData: true,
        representative: { select: { name: true } },
        area:           { select: { name: true } },
        item:           { select: { name: true } },
        customer:       { select: { name: true } },
      },
      orderBy: { id: 'asc' },
    });

    // ترتيب الأعمدة يتبع ترتيب الملف الأصلي: مفاتيح rawData تحفظ ترتيب أعمدة
    // الإكسل كما قرأها المحلّل، فنمشي عليها بالترتيب بدل تجميع الأساسية أولاً.
    const orderedKeys = [];
    const seenKeys = new Set();
    const parsed = sales.map(s => {
      let raw = {};
      try { if (s.rawData) raw = JSON.parse(s.rawData); } catch { /* صف بلا rawData صالح */ }
      const isManual = isManualInvoiceSource(raw?.source);
      raw = translateManualInvoiceRaw(raw);
      for (const k of Object.keys(raw)) if (!seenKeys.has(k)) { seenKeys.add(k); orderedKeys.push(k); }
      return { s, raw, isManual };
    });
    // كل التهجئات الممكنة لكل حقل أساسي عبر كل صفوف الملف (لا عيّنة صف واحد)
    const keyMapMulti = buildRawKeyMapMulti(orderedKeys, isMercato);
    const HIDDEN_KEYS = new Set(['_sheetName', '_addedInEditor', '_mercatoShaped']);
    // مفتاح rawData ← الحقل الأساسي الذي يمثّله
    const rawToCore = new Map();
    for (const [field, rks] of Object.entries(keyMapMulti)) for (const rk of rks) rawToCore.set(rk, field);
    // «رقم المادة» يُعالَج بعد الحلقة (يندمج داخل عمود الشركة)، لا يظهر عموداً مستقلاً
    const itemCodeKey = orderedKeys.find(k => ITEM_CODE_KEY_RE.test(k)) ?? null;

    const orderedColumns = [];
    const placedCore = new Set();
    const extraGroupPlaced = new Map(); // مجموعة ترادف ← عمودها الموحّد بالفعل
    for (const k of orderedKeys) {
      if (HIDDEN_KEYS.has(k) || k === itemCodeKey) continue;
      const core = rawToCore.get(k);
      if (core) {
        if (placedCore.has(core)) continue;
        placedCore.add(core);
        // نُبقي ترويسة الملف الأصلية كعنوان للعمود بدل التسمية العامة
        orderedColumns.push({ key: core, label: k, kind: 'core' });
        continue;
      }
      const grp = groupOfExtra(k);
      if (grp) {
        if (extraGroupPlaced.has(grp)) continue; // قسم آخر بنفس الملف بتهجئة مختلفة — يندمج هنا
        // المفتاح نفسه أولاً في قائمة البحث حتى يفوز تعديل حديث تحته على قيمة قديمة بتهجئة أخرى
        const aliases = [k, ...grp.filter(a => a !== k)];
        extraGroupPlaced.set(grp, aliases);
        orderedColumns.push({ key: k, label: k, kind: 'extra', aliases });
        continue;
      }
      orderedColumns.push({ key: k, label: k, kind: 'extra' });
    }
    // رقم المادة يحمل كود الشركة على صفوف الشركة فيها فارغة — يُضاف كبديل أخير
    // (أضعف أولوية) لعمود الشركة إن وُجد، أو يُنشئ عمود شركة له وحده إن لم يوجد
    if (itemCodeKey) {
      const companyGrp = groupOfExtra('الشركة');
      let companyDef = orderedColumns.find(c => c.kind === 'extra' && groupOfExtra(c.key) === companyGrp);
      if (companyDef) {
        if (!companyDef.aliases) companyDef.aliases = [companyDef.key];
        companyDef.aliases.push(itemCodeKey);
      } else {
        orderedColumns.push({ key: 'الشركة', label: 'الشركة', kind: 'extra', aliases: [itemCodeKey] });
      }
    }
    // حقول أساسية لا عمود لها في الملف (مثل «النوع») تُلحق في النهاية
    for (const [field, label] of Object.entries(CORE_LABELS)) {
      if (!placedCore.has(field)) orderedColumns.push({ key: field, label, kind: 'core' });
    }
    const extraDefs = orderedColumns.filter(c => c.kind === 'extra');

    const rows = parsed.map(({ s, raw, isManual }) => {
      const extra = {};
      for (const def of extraDefs) {
        if (def.aliases) {
          let v = '';
          for (const a of def.aliases) {
            if (raw[a] !== undefined && raw[a] !== null && raw[a] !== '') { v = raw[a]; break; }
          }
          extra[def.key] = v;
        } else {
          extra[def.key] = raw[def.key] ?? '';
        }
      }
      return {
        id: s.id,
        repName:      s.representative?.name ?? '',
        areaName:     s.area?.name ?? '',
        itemName:     s.item?.name ?? '',
        customerName: s.customer?.name ?? '',
        quantity:     s.quantity,
        totalValue:   s.totalValue,
        saleDate:     s.saleDate ? new Date(s.saleDate).toISOString().slice(0, 10) : '',
        recordType:   s.recordType,
        isManual,
        extra,
      };
    });

    return { columns: orderedColumns, extraDefs, rows };
}

/**
 * القيمة المعروضة لخلية — تطابق دالة dispVal في FileRowsEditor.tsx (الإرجاع
 * سالب) حتى تتّسق قيم الفلتر المحفوظة من الواجهة مع ما يُحتسب هنا وقت تحديد
 * أي صف يجب إخفاؤه.
 */
const SIGNED_FIELDS = new Set(['quantity', 'totalValue']);
const isReturnType = rt => String(rt ?? '').trim().toLowerCase() === 'return';
function fmtValServer(v) {
  if (v === null || v === undefined || String(v).trim() === '') return '';
  const n = typeof v === 'number' ? v : Number(String(v).trim().replace(/,/g, ''));
  if (!Number.isFinite(n)) return String(v);
  return String(Number(n.toFixed(2)));
}
function cellDisplayValue(row, field) {
  const raw = CORE_FIELDS.has(field) ? row[field] : (row.extra?.[field] ?? '');
  if (SIGNED_FIELDS.has(field) && isReturnType(row.recordType)) {
    if (raw === null || raw === undefined || String(raw).trim() === '') return '';
    const n = Number(String(raw).trim().replace(/,/g, ''));
    return Number.isFinite(n) ? fmtValServer(-Math.abs(n)) : fmtValServer(raw);
  }
  return fmtValServer(raw);
}

/**
 * يعيد حساب Sale.isHidden لكل صفوف الملف بناءً على تقاطع (AND) كل فلاتر
 * الأعمدة الفعّالة عليه — صف يُخفى لو طابقت قيمته المعروضة في أي عمود
 * مفلتَر إحدى القيم المستبعدة لذلك العمود. تُستدعى بعد أي إضافة/تعديل/حذف
 * لفلتر عمود واحد، فتعيد بناء الحالة كاملة من نقطة الصفر بدل تعديل تراكمي.
 */
async function recomputeHiddenForFile(fileId, isMercato) {
  const filters = await prisma.fileColumnFilter.findMany({ where: { fileId } });
  const active = filters
    .map(f => { try { return { columnKey: f.columnKey, excluded: new Set(JSON.parse(f.excludedValues || '[]')) }; } catch { return null; } })
    .filter(f => f && f.excluded.size > 0);

  if (active.length === 0) {
    await prisma.sale.updateMany({ where: { uploadedFileId: fileId, isHidden: true }, data: { isHidden: false } });
    await reapplyInactiveBatches(fileId);
    return { hiddenCount: 0 };
  }

  const { rows } = await buildFileGrid(fileId, isMercato);
  const hideIds = [];
  const showIds = [];
  for (const row of rows) {
    const hidden = active.some(f => f.excluded.has(cellDisplayValue(row, f.columnKey)));
    (hidden ? hideIds : showIds).push(row.id);
  }
  await prisma.$transaction([
    prisma.sale.updateMany({ where: { id: { in: hideIds.length ? hideIds : [-1] } }, data: { isHidden: true } }),
    prisma.sale.updateMany({ where: { id: { in: showIds.length ? showIds : [-1] } }, data: { isHidden: false } }),
  ]);
  // الإعادة من الصفر أعلاه «تُظهر» صفوف الرفعات الموقوفة في الملف التراكمي — تُخفى ثانيةً.
  await reapplyInactiveBatches(fileId);
  return { hiddenCount: hideIds.length };
}

/**
 * يُعيد حالة isHidden لملف بعد أن أظهر شيءٌ صفوفاً (تفعيل رفعة، توريث صفوف):
 * فلاتر الأعمدة إن وُجدت، ثم الرفعات الموقوفة.
 */
export async function resyncHiddenRows(fileId) {
  const hasFilters = await prisma.fileColumnFilter.count({ where: { fileId } });
  if (hasFilters === 0) return reapplyInactiveBatches(fileId);
  const file = await prisma.uploadedFile.findUnique({ where: { id: fileId }, select: { sourceSystem: true } });
  return recomputeHiddenForFile(fileId, file?.sourceSystem === 'mercato');
}

// ════════════════════════════════════════════════════════════════════════════
// GET /api/files/:id/rows — كل صفوف الملف للتعديل
// ════════════════════════════════════════════════════════════════════════════
export async function getFileRows(req, res) {
  try {
    const fileId = parseInt(req.params.id);
    if (!Number.isInteger(fileId)) return res.status(400).json({ error: 'معرّف غير صالح' });
    const guard = await assertOwner(fileId, req.user?.id ?? null);
    if (guard.error) return res.status(guard.status).json({ error: guard.error });

    const isMercato = guard.file.sourceSystem === 'mercato';
    const { columns: orderedColumns, extraDefs, rows } = await buildFileGrid(fileId, isMercato);

    const [snapshot, columnFilters] = await Promise.all([
      prisma.fileEditSnapshot.findUnique({ where: { fileId }, select: { createdAt: true, rowCount: true } }),
      prisma.fileColumnFilter.findMany({ where: { fileId }, select: { columnKey: true, excludedValues: true } }),
    ]);

    res.json({
      success: true,
      data: {
        fileId,
        fileName: guard.file.originalName,
        columns: orderedColumns,
        coreColumns: Object.keys(CORE_LABELS).map(k => ({ key: k, label: CORE_LABELS[k] })),
        extraColumns: extraDefs.map(c => c.key),
        rows,
        edited: !!snapshot,
        snapshotAt: snapshot?.createdAt ?? null,
        originalRowCount: snapshot?.rowCount ?? rows.length,
        columnFilters: columnFilters.map(f => {
          let excludedValues = [];
          try { excludedValues = JSON.parse(f.excludedValues || '[]'); } catch { /* تجاهل */ }
          return { columnKey: f.columnKey, excludedValues };
        }),
      },
    });
  } catch (err) {
    console.error('[file-editor/getFileRows]', err);
    res.status(500).json({ error: err.message });
  }
}

// ════════════════════════════════════════════════════════════════════════════
// GET /api/files/:id/column-filters — الفلاتر المحفوظة لهذا الملف
// PUT /api/files/:id/column-filters/:columnKey — تحديد/مسح قيم مستبعدة لعمود
// DELETE /api/files/:id/column-filters — مسح كل فلاتر الملف
// ════════════════════════════════════════════════════════════════════════════
export async function getColumnFilters(req, res) {
  try {
    const fileId = parseInt(req.params.id);
    if (!Number.isInteger(fileId)) return res.status(400).json({ error: 'معرّف غير صالح' });
    const guard = await assertOwner(fileId, req.user?.id ?? null);
    if (guard.error) return res.status(guard.status).json({ error: guard.error });

    const filters = await prisma.fileColumnFilter.findMany({ where: { fileId }, select: { columnKey: true, excludedValues: true } });
    res.json({
      success: true,
      data: filters.map(f => {
        let excludedValues = [];
        try { excludedValues = JSON.parse(f.excludedValues || '[]'); } catch { /* تجاهل */ }
        return { columnKey: f.columnKey, excludedValues };
      }),
    });
  } catch (err) {
    console.error('[file-editor/getColumnFilters]', err);
    res.status(500).json({ error: err.message });
  }
}

export async function setColumnFilter(req, res) {
  try {
    const fileId = parseInt(req.params.id);
    const columnKey = String(req.params.columnKey ?? '');
    if (!Number.isInteger(fileId) || !columnKey) return res.status(400).json({ error: 'معطيات غير صالحة' });
    const guard = await assertOwner(fileId, req.user?.id ?? null);
    if (guard.error) return res.status(guard.status).json({ error: guard.error });

    const excludedValues = Array.isArray(req.body?.excludedValues)
      ? [...new Set(req.body.excludedValues.map(v => String(v ?? '')))]
      : [];

    if (excludedValues.length === 0) {
      await prisma.fileColumnFilter.deleteMany({ where: { fileId, columnKey } });
    } else {
      await prisma.fileColumnFilter.upsert({
        where:  { fileId_columnKey: { fileId, columnKey } },
        create: { fileId, columnKey, excludedValues: JSON.stringify(excludedValues) },
        update: { excludedValues: JSON.stringify(excludedValues) },
      });
    }

    const { hiddenCount } = await recomputeHiddenForFile(fileId, guard.file.sourceSystem === 'mercato');
    res.json({ success: true, hiddenCount });
  } catch (err) {
    console.error('[file-editor/setColumnFilter]', err);
    res.status(500).json({ error: err.message });
  }
}

export async function clearColumnFilters(req, res) {
  try {
    const fileId = parseInt(req.params.id);
    if (!Number.isInteger(fileId)) return res.status(400).json({ error: 'معرّف غير صالح' });
    const guard = await assertOwner(fileId, req.user?.id ?? null);
    if (guard.error) return res.status(guard.status).json({ error: guard.error });

    await prisma.fileColumnFilter.deleteMany({ where: { fileId } });
    await prisma.sale.updateMany({ where: { uploadedFileId: fileId, isHidden: true }, data: { isHidden: false } });
    await reapplyInactiveBatches(fileId);
    res.json({ success: true });
  } catch (err) {
    console.error('[file-editor/clearColumnFilters]', err);
    res.status(500).json({ error: err.message });
  }
}

// ════════════════════════════════════════════════════════════════════════════
// PUT /api/files/:id/rows — تطبيق التعديلات
// body: { updates:[{id, field, value}], deletedRowIds:[], deletedColumns:[], newRows:[{...}] }
// ════════════════════════════════════════════════════════════════════════════
export async function saveFileRows(req, res) {
  try {
    const fileId = parseInt(req.params.id);
    if (!Number.isInteger(fileId)) return res.status(400).json({ error: 'معرّف غير صالح' });
    const userId = req.user?.id ?? null;
    const guard = await assertOwner(fileId, userId);
    if (guard.error) return res.status(guard.status).json({ error: guard.error });

    const updates        = Array.isArray(req.body?.updates) ? req.body.updates : [];
    const deletedRowIds  = (req.body?.deletedRowIds ?? []).map(Number).filter(Number.isInteger);
    const deletedColumns = Array.isArray(req.body?.deletedColumns) ? req.body.deletedColumns : [];
    const newRows        = Array.isArray(req.body?.newRows) ? req.body.newRows : [];

    if (!updates.length && !deletedRowIds.length && !deletedColumns.length && !newRows.length) {
      return res.json({ success: true, summary: { updated: 0, deleted: 0, added: 0, columnsRemoved: 0, errors: [] } });
    }

    // لقطة قبل أي تغيير — بلا هذا لا سبيل للرجوع (بايتات الملف الأصلي غير محفوظة)
    const snap = await ensureSnapshot(fileId);
    const summary = { updated: 0, deleted: 0, added: 0, columnsRemoved: 0, errors: [] };

    const sample = await prisma.sale.findFirst({
      where: { uploadedFileId: fileId, rawData: { not: null } }, select: { rawData: true },
    });
    let sampleRaw = {};
    try { if (sample?.rawData) sampleRaw = JSON.parse(sample.rawData); } catch { /* تجاهل */ }
    const keyMap = buildRawKeyMap(sampleRaw, guard.file.sourceSystem === 'mercato');

    // ملف اللكوديشن: الايتم من ايتمات المندوب فقط ولا يُنشأ ايتم (conditionItemGuard.js).
    const isCondition = String((await prisma.uploadedFile.findUnique({ where: { id: fileId }, select: { mergeGroup: true } }))?.mergeGroup ?? '').endsWith(`|${CONDITION_VARIANT}`);
    const itemFor = async (name, repName) => {
      if (isCondition) {
        const [x] = await resolveConditionItems([{ item: name, scientificRep: repName }], userId);
        if (x.status === 'need_pick') throw new Error(itemPickMessage(name || '—', x));
        if (x.item) return x.item;
      }
      return findOrCreateItem(name || 'غير محدد', userId);
    };

    // ── 1) تعديل الخلايا ────────────────────────────────────────────────────
    const byRow = new Map();
    for (const u of updates) {
      const id = Number(u?.id);
      if (!Number.isInteger(id)) continue;
      if (!byRow.has(id)) byRow.set(id, []);
      byRow.get(id).push(u);
    }

    for (const [saleId, edits] of byRow) {
      try {
        const sale = await prisma.sale.findFirst({
          where: { id: saleId, uploadedFileId: fileId },
          select: { id: true, rawData: true, recordType: true, quantity: true, totalValue: true, representative: { select: { name: true } } },
        });
        if (!sale) { summary.errors.push(`صف ${saleId} غير موجود في هذا الملف`); continue; }

        const data = {};
        let raw = {};
        try { if (sale.rawData) raw = JSON.parse(sale.rawData); } catch { /* تجاهل */ }
        let rawTouched = false;

        for (const e of edits) {
          const field = String(e?.field ?? '');
          const value = e?.value;

          if (CORE_FIELDS.has(field)) {
            if (field === 'repName') {
              data.representativeId = (await resolveRep(value, userId)).id;
            } else if (field === 'areaName') {
              data.areaId = (await existingArea(value, userId)).id;
            } else if (field === 'itemName') {
              const repEdit = edits.find(x => x?.field === 'repName')?.value;
              data.itemId = (await itemFor(String(value ?? '').trim(), repEdit || raw.scientificRep || sale.representative?.name)).id;
            } else if (field === 'customerName') {
              const name = String(value ?? '').trim();
              data.customerId = name ? (await findOrCreateCustomer(name, userId)).id : null;
            } else if (field === 'quantity') {
              const n = Number(value); data.quantity = Number.isFinite(n) ? Math.trunc(n) : 0;
            } else if (field === 'totalValue') {
              const n = Number(value); data.totalValue = Number.isFinite(n) ? n : 0;
            } else if (field === 'saleDate') {
              const d = value ? new Date(value) : null;
              if (d && !isNaN(d.getTime())) data.saleDate = d;
            } else if (field === 'recordType') {
              data.recordType = value === 'return' ? 'return' : 'sale';
            }
            const rk = keyMap[field];
            if (rk) { raw[rk] = value; rawTouched = true; }
          } else {
            raw[field] = value;
            rawTouched = true;
          }
        }

        // الإشارة تعيش في recordType لا في الرقم — نفس اصطلاح محلّل الرفع
        // (يخزّن القيمة المطلقة ويجعل السالب «ارجاع»). المحرّر يعرض الإرجاع
        // بالسالب، فلو كتب المستخدم رقماً سالباً صار الصف إرجاعاً، وتُخزَّن
        // القيمة موجبة دائماً كي لا تنقلب الحسابات مرتين.
        const typedNegative =
          (data.quantity !== undefined && data.quantity < 0) ||
          (data.totalValue !== undefined && data.totalValue < 0);
        if (typedNegative && data.recordType === undefined) data.recordType = 'return';
        const effType = data.recordType ?? sale.recordType;
        if (data.quantity !== undefined) data.quantity = Math.abs(data.quantity);
        if (data.totalValue !== undefined) data.totalValue = Math.abs(data.totalValue);

        // rawData يحاكي الملف الأصلي، وفيه الإرجاع سالب (هكذا اكتشفه المحلّل
        // عند الرفع). فبدل تخزين ما كُتب حرفياً، نعيد كتابة العمودين الرقميين
        // بالإشارة الموافقة للنوع — وإلا خرج التصدير بإشارة تخالف السجل، ولا
        // سيّما عند تغيير النوع وحده دون لمس الأرقام.
        const isRet = effType === 'return';
        const signMayHaveChanged = data.quantity !== undefined
          || data.totalValue !== undefined || data.recordType !== undefined;
        for (const numField of signMayHaveChanged ? ['quantity', 'totalValue'] : []) {
          const rk = keyMap[numField];
          if (!rk) continue;
          const magnitude = data[numField] !== undefined
            ? data[numField]
            : Math.abs(Number(sale[numField]) || 0);
          raw[rk] = isRet ? -Math.abs(magnitude) : magnitude;
          rawTouched = true;
        }

        if (rawTouched) data.rawData = JSON.stringify(raw);
        if (Object.keys(data).length) {
          await prisma.sale.update({ where: { id: saleId }, data });
          summary.updated++;
        }
      } catch (e) {
        summary.errors.push(`صف ${saleId}: ${e.message}`);
      }
    }

    // ── 2) حذف صفوف ─────────────────────────────────────────────────────────
    if (deletedRowIds.length) {
      const del = await prisma.sale.deleteMany({
        where: { id: { in: deletedRowIds }, uploadedFileId: fileId },
      });
      summary.deleted = del.count;
    }

    // ── 3) حذف أعمدة إضافية (الأساسية محميّة — التقارير تُبنى عليها) ────────
    const coreRawKeys = new Set(Object.values(keyMap).filter(Boolean));
    const removable = deletedColumns.filter(c => !coreRawKeys.has(c) && !CORE_FIELDS.has(c));
    if (removable.length) {
      const rows = await prisma.sale.findMany({
        where: { uploadedFileId: fileId, rawData: { not: null } },
        select: { id: true, rawData: true },
      });
      for (const r of rows) {
        let raw;
        try { raw = JSON.parse(r.rawData); } catch { continue; }
        let changed = false;
        for (const c of removable) if (c in raw) { delete raw[c]; changed = true; }
        if (changed) await prisma.sale.update({ where: { id: r.id }, data: { rawData: JSON.stringify(raw) } });
      }
      summary.columnsRemoved = removable.length;
    }
    if (removable.length !== deletedColumns.length) {
      summary.errors.push('الأعمدة الأساسية محميّة من الحذف — التقارير تُبنى عليها');
    }

    // ── 4) إضافة صفوف ───────────────────────────────────────────────────────
    for (const nr of newRows) {
      try {
        const [rep, area, item] = await Promise.all([
          resolveRep(nr.repName, userId),
          existingArea(nr.areaName, userId),
          itemFor(String(nr.itemName ?? '').trim(), nr.repName),
        ]);
        const custName = String(nr.customerName ?? '').trim();
        const customer = custName ? await findOrCreateCustomer(custName, userId) : null;
        const qtyRaw = Number(nr.quantity);
        const valRaw = Number(nr.totalValue);
        // رقم سالب في صف جديد = إرجاع، والقيمة تُخزَّن موجبة
        const negative = (Number.isFinite(qtyRaw) && qtyRaw < 0) || (Number.isFinite(valRaw) && valRaw < 0);
        const qty = Math.abs(qtyRaw);
        const val = Math.abs(valRaw);
        const d = nr.saleDate ? new Date(nr.saleDate) : null;

        const raw = {};
        for (const [k, v] of Object.entries(nr.extra ?? {})) raw[k] = v;
        for (const [field, rk] of Object.entries(keyMap)) if (rk) raw[rk] = nr[field] ?? '';
        raw._addedInEditor = true;

        await prisma.sale.create({
          data: {
            uploadedFileId: fileId,
            userId,
            representativeId: rep.id,
            areaId: area.id,
            itemId: item.id,
            customerId: customer?.id ?? null,
            quantity: Number.isFinite(qty) ? Math.trunc(qty) : 0,
            totalValue: Number.isFinite(val) ? val : 0,
            saleDate: d && !isNaN(d.getTime()) ? d : new Date(),
            recordType: (nr.recordType === 'return' || negative) ? 'return' : 'sale',
            rawData: JSON.stringify(raw),
          },
        });
        summary.added++;
      } catch (e) {
        summary.errors.push(`صف جديد: ${e.message}`);
      }
    }

    const total = await prisma.sale.count({ where: { uploadedFileId: fileId } });
    await prisma.uploadedFile.update({ where: { id: fileId }, data: { rowCount: total } });

    // صفوف مُعدَّلة/محذوفة/مضافة قد تُغيّر القيم التي تحكم فلاتر الأعمدة الحالية
    // (لو وُجدت) — نعيد الحساب فوراً كي لا يبقى صف يُفترض إخفاؤه ظاهراً في
    // التقارير حتى المرة القادمة التي يُعدَّل فيها الفلتر نفسه.
    const hasFilters = await prisma.fileColumnFilter.count({ where: { fileId } });
    if (hasFilters) await recomputeHiddenForFile(fileId, guard.file.sourceSystem === 'mercato');

    res.json({ success: true, summary, snapshotCreated: snap.created, rowCount: total });
  } catch (err) {
    console.error('[file-editor/saveFileRows]', err);
    res.status(500).json({ error: err.message });
  }
}

// ════════════════════════════════════════════════════════════════════════════
// POST /api/files/:id/restore — إرجاع الملف كما رُفع
// ════════════════════════════════════════════════════════════════════════════
export async function restoreFileRows(req, res) {
  try {
    const fileId = parseInt(req.params.id);
    if (!Number.isInteger(fileId)) return res.status(400).json({ error: 'معرّف غير صالح' });
    const guard = await assertOwner(fileId, req.user?.id ?? null);
    if (guard.error) return res.status(guard.status).json({ error: guard.error });

    const snap = await prisma.fileEditSnapshot.findUnique({ where: { fileId } });
    if (!snap) return res.status(404).json({ error: 'لا توجد نسخة أصلية لهذا الملف — لم يُعدَّل بعد' });

    let rows;
    try { rows = JSON.parse(snap.payload); } catch { return res.status(500).json({ error: 'النسخة الأصلية تالفة' }); }
    if (!Array.isArray(rows)) return res.status(500).json({ error: 'النسخة الأصلية غير صالحة' });

    // استبدال كامل: لا شيء يشير إلى Sale، فحذفها وإعادة إنشائها آمن
    await prisma.$transaction(async (tx) => {
      await tx.sale.deleteMany({ where: { uploadedFileId: fileId } });
      if (rows.length) {
        await tx.sale.createMany({
          data: rows.map(r => ({
            uploadedFileId: fileId,
            userId: r.userId ?? null,
            representativeId: r.representativeId,
            areaId: r.areaId,
            itemId: r.itemId,
            customerId: r.customerId ?? null,
            quantity: r.quantity,
            totalValue: r.totalValue,
            saleDate: r.saleDate ? new Date(r.saleDate) : new Date(),
            recordType: r.recordType || 'sale',
            rawData: r.rawData ?? null,
          })),
        });
      }
      await tx.uploadedFile.update({ where: { id: fileId }, data: { rowCount: rows.length } });
      await tx.fileEditSnapshot.delete({ where: { fileId } });
      // صفوف Sale أُعيد إنشاؤها بمعرّفات جديدة — فلاتر الأعمدة السابقة (لو
      // وُجدت) تبقى صالحة القيم لكنها بلا معنى بدون إعادة حساب isHidden، وهذا
      // استرجاع كامل أصلاً فالأصوب مسحها لا إعادة حسابها.
      await tx.fileColumnFilter.deleteMany({ where: { fileId } });
    }, { timeout: 120000 });

    res.json({ success: true, restored: rows.length });
  } catch (err) {
    console.error('[file-editor/restoreFileRows]', err);
    res.status(500).json({ error: err.message });
  }
}
