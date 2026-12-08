/**
 * استيراد مستخدمين بالجملة من ملف إكسل — لوحة السوبر-أدمن (صفحة المستخدمون).
 * يدعم إنشاء عدة حسابات دفعة واحدة، كل حساب مع شركاته/ايتماته/محافظاته/مناطقه
 * الاختيارية، بنفس المنطق المستخدم في الإنشاء اليدوي (createUser + setUserX).
 *
 * شكل الملف — "كتلة" صفوف لكل مستخدم بدل حشر كل شيء بخلية واحدة (فاصلة بين
 * عشرات الأسماء كان بطيئاً ومعرضاً للخطأ): الصف الذي يحمل اسم مستخدم يبدأ
 * مستخدماً جديداً (هوية الحساب + أول شركة/ايتم/محافظة/منطقة له إن وُجدت)،
 * وأي صف تحته باسم مستخدم فارغ يُعتبر امتداداً لنفس المستخدم — عمود واحد
 * لكل قيمة إضافية (ايتم آخر، منطقة أخرى...). الشركة/المحافظة "تُورَّثان" نزولاً:
 * صف فارغ في عمود الشركة يعني "نفس آخر شركة مذكورة أعلاه ضمن نفس المستخدم" —
 * فايتم مذكور في صف تال لشركة ما يُطابَق مقابل كتالوج تلك الشركة تلقائياً.
 *
 * تدفّق العمل على مرحلتين (مطابق لنمط استيراد زيارات الأطباء):
 *   1) previewUsersImport — يقرأ الملف، يُقسّمه لكتل، يطابق كل حقل تلقائياً
 *      مقابل كتالوج المكتب (شركات/ايتمات) والقوائم العالمية (محافظات/مناطق)،
 *      ويُعيد كتلة لكل مستخدم للمراجعة — لا يُنشئ شيئاً.
 *   2) commitUsersImport — يأخذ الكتل بعد مراجعة المستخدم، وينشئ كل حساب +
 *      تعييناته فعلياً، واحداً تلو الآخر (فشل واحد لا يُسقط البقية).
 */

import bcrypt from 'bcryptjs';
import XLSX from 'xlsx';
import fs from 'fs';
import prisma from '../../lib/prisma.js';
import { normalizeArabic, normalizeItemKey, normalizeAreaName } from '../../lib/itemResolver.js';
import { syncUserAreaDerivedLinks } from '../../lib/areaScope.js';
import { resolveAreaByName } from '../../lib/areaResolver.js';
import { syncUserItemDerivedLinks } from '../../lib/itemScope.js';
import { isOfficeScopedRole, syncOfficeScopedCompanies } from '../../lib/officeScope.js';
import { encryptPassword } from '../../lib/passwordCrypto.js';
import { buildDefaultPermissions } from './admin-users.controller.js';
import { shareOfficeFilesWithNewUser } from '../../lib/officeFileShares.js';

// نفس قيم/تسميات ROLES في src/pages/super-admin/UsersPage.tsx — يقبل العمود
// "الدور" إما القيمة الخام (scientific_rep) أو التسمية العربية (مندوب علمي).
const ROLES = [
  { value: 'office_manager',          label: 'مدير مكتب' },
  { value: 'office_hr',               label: 'HR مكتب' },
  { value: 'office_employee',         label: 'موظف مكتب' },
  { value: 'company_manager',         label: 'مدير شركة' },
  { value: 'supervisor',              label: 'مشرف' },
  { value: 'product_manager',         label: 'مدير منتج' },
  { value: 'team_leader',             label: 'قائد فريق' },
  { value: 'scientific_rep',          label: 'مندوب علمي' },
  { value: 'commercial_supervisor',   label: 'مشرف تجاري' },
  { value: 'commercial_team_leader',  label: 'قائد فريق تجاري' },
  { value: 'commercial_rep',          label: 'مندوب تجاري' },
  { value: 'admin',                   label: 'مدير (admin)' },
  { value: 'manager',                 label: 'مدير (manager)' },
];
const ROLE_VALUES = new Set(ROLES.map(r => r.value));
function resolveRole(raw) {
  const s = String(raw ?? '').trim();
  if (!s) return { value: 'scientific_rep', matched: true };
  if (ROLE_VALUES.has(s)) return { value: s, matched: true };
  const byLabel = ROLES.find(r => r.label === s || normalizeArabic(r.label) === normalizeArabic(s));
  if (byLabel) return { value: byLabel.value, matched: true };
  return { value: 'scientific_rep', matched: false };
}

const COL_KEYWORDS = {
  username:    ['اسم المستخدم', 'اسم الدخول', 'يوزر', 'username'],
  password:    ['كلمة المرور', 'الباسورد', 'كلمة السر', 'password'],
  displayName: ['الاسم الظاهر', 'الاسم الكامل', 'الاسم', 'displayname', 'name'],
  phone:       ['رقم الهاتف', 'الهاتف', 'الموبايل', 'phone'],
  role:        ['الدور', 'الصلاحية', 'role'],
  company:     ['الشركة', 'company'],
  item:        ['الايتمات', 'الأيتمات', 'الايتم', 'المادة', 'items', 'item'],
  province:    ['المحافظة', 'province'],
  area:        ['المنطقة', 'المناطق', 'area'],
};

// ترتيب أعمدة النموذج — يُستخدم كخطة بديلة عندما يحذف المستخدم صف الترويسة
// من الملف قبل تعبئته (كان يؤدي سابقاً لابتلاع أول مستخدم كترويسة ثم إرجاع
// «صالح للاستيراد: 0» بلا أي تفسير).
const POSITIONAL_ORDER = ['username', 'password', 'displayName', 'phone', 'role', 'company', 'item', 'province', 'area'];

// يطابق خلايا صف واحد مقابل كلمات الترويسة، ويُعيد { field: columnIndex }.
// كل عمود يُحجَز لأول حقل يطابقه حتى لا يسرق حقلان نفس العمود.
function matchColumns(cells) {
  const lower = cells.map(c => String(c ?? '').trim().toLowerCase());
  const map = {};
  const taken = new Set();
  for (const [field, kws] of Object.entries(COL_KEYWORDS)) {
    for (const kw of kws) {
      const k = kw.toLowerCase();
      let idx = lower.findIndex((h, i) => !taken.has(i) && h === k);
      if (idx === -1) idx = lower.findIndex((h, i) => !taken.has(i) && h && h.includes(k));
      if (idx !== -1) { map[field] = idx; taken.add(idx); break; }
    }
  }
  return map;
}

// يبحث عن صف الترويسة الحقيقي ضمن أول صفوف الورقة (قد تسبقه صفوف عنوان فارغة)،
// وإن لم يجده يفترض ترتيب أعمدة النموذج — بنفس روح كشف الترويسة في قارئ المبيعات.
function detectLayout(aoa) {
  const firstFilled = aoa.findIndex(r => Array.isArray(r) && r.some(c => String(c ?? '').trim() !== ''));
  if (firstFilled === -1) return null;
  const limit = Math.min(aoa.length, firstFilled + 15);
  for (let i = firstFilled; i < limit; i++) {
    const map = matchColumns(aoa[i] || []);
    if (map.username != null && Object.keys(map).length >= 3) {
      return { colMap: map, headerRowIndex: i, headerless: false };
    }
  }
  const colMap = {};
  POSITIONAL_ORDER.forEach((f, idx) => { colMap[f] = idx; });
  return { colMap, headerRowIndex: firstFilled - 1, headerless: true };
}

const USERNAME_HEADER_WORDS = new Set(COL_KEYWORDS.username.map(k => k.toLowerCase()));

export async function previewUsersImport(req, res) {
  try {
    const officeId = parseInt(req.body.officeId ?? req.query.officeId);
    if (!Number.isInteger(officeId)) {
      if (req.file) fs.unlink(req.file.path, () => {});
      return res.status(400).json({ error: 'يجب اختيار المكتب أولاً' });
    }
    if (!req.file) return res.status(400).json({ error: 'لم يتم رفع أي ملف' });

    const workbook  = XLSX.readFile(req.file.path);
    // ورقة «المستخدمون» تحديداً إن وُجدت — بقية أوراق النموذج مرجعية فقط.
    const sheetName = workbook.SheetNames.find(n => /المستخدم|user/i.test(String(n))) ?? workbook.SheetNames[0];
    const sheet     = workbook.Sheets[sheetName];
    const aoa       = XLSX.utils.sheet_to_json(sheet, { header: 1, defval: '', blankrows: true });
    fs.unlink(req.file.path, () => {});

    const layout = detectLayout(aoa);
    if (!layout) {
      return res.status(400).json({ error: 'الورقة فارغة — لا توجد أي صفوف بيانات في الملف.' });
    }
    const { colMap, headerRowIndex, headerless } = layout;

    // كتالوج المكتب: شركاته وايتماتها (نطاق المطابقة).
    const companies = await prisma.scientificCompany.findMany({
      where: { officeId },
      select: { id: true, name: true, items: { where: { isTemp: false }, select: { id: true, name: true } } },
    });
    const companyByNorm = new Map(companies.map(c => [normalizeArabic(c.name), c]));

    // القوائم العالمية: محافظات ومناطق (نفس ما تعرضه شاشة تعيين المستخدم الحالية).
    const [allProvinces, allAreas, existingUsers] = await Promise.all([
      prisma.province.findMany({ select: { id: true, name: true } }),
      prisma.area.findMany({ select: { id: true, name: true } }),
      prisma.user.findMany({ select: { username: true } }),
    ]);
    const provinceByNorm = new Map(allProvinces.map(p => [normalizeArabic(p.name), p]));
    const areasByNorm = new Map();
    for (const a of allAreas) {
      const key = normalizeAreaName(a.name);
      if (!areasByNorm.has(key)) areasByNorm.set(key, []);
      areasByNorm.get(key).push(a);
    }
    const takenUsernames = new Set(existingUsers.map(u => u.username.toLowerCase()));
    const seenInFile = new Set();

    // ── تقسيم الصفوف إلى كتل: صف بعمود "اسم المستخدم" غير فارغ يبدأ كتلة جديدة؛
    // الصفوف الفارغة من اسم المستخدم بعده تنضم لنفس الكتلة حتى الكتلة التالية.
    const get = (raw, field) => {
      const idx = colMap[field];
      return idx == null ? '' : String(raw[idx] ?? '').trim();
    };
    const blocks = [];
    let current = null;
    let carryCompany = null; // آخر شركة صحيحة ذُكرت ضمن الكتلة الحالية (تُطبَّق على أي ايتم بلا شركة صريحة بنفس الصف)

    aoa.forEach((raw, i) => {
      if (i <= headerRowIndex) return;
      if (!Array.isArray(raw) || raw.every(c => String(c ?? '').trim() === '')) return;
      const excelRow = i + 1; // فهرس الصف في إكسل يبدأ من ١
      const username = get(raw, 'username');
      // صف ترويسة متبقٍ (وضع «بلا ترويسة») — ليس مستخدماً
      if (username && USERNAME_HEADER_WORDS.has(username.toLowerCase())) return;
      if (username) {
        current = {
          startRow: excelRow, endRow: excelRow,
          username, password: get(raw, 'password'), displayName: get(raw, 'displayName'), phone: get(raw, 'phone'),
          roleRaw: get(raw, 'role'),
          companyIds: [], companyNames: [],
          itemIds: [], itemNames: [],
          provinceIds: [], provinceNames: [],
          areaIds: [], areaNames: [], newAreaNames: [],
          unmatchedCompanies: [], unmatchedItems: [], unmatchedProvinces: [], unmatchedAreas: [],
        };
        blocks.push(current);
        carryCompany = null;
      }
      if (!current) return; // صفوف قبل أي اسم مستخدم (مثال متروك في الأعلى) — تُتجاهل بصمت

      current.endRow = excelRow;

      const companyRaw = get(raw, 'company');
      if (companyRaw) {
        const found = companyByNorm.get(normalizeArabic(companyRaw));
        if (found) {
          carryCompany = found;
          if (!current.companyIds.includes(found.id)) { current.companyIds.push(found.id); current.companyNames.push(found.name); }
        } else {
          carryCompany = null;
          current.unmatchedCompanies.push(companyRaw);
        }
      }

      const itemRaw = get(raw, 'item');
      if (itemRaw) {
        if (!carryCompany) {
          current.unmatchedItems.push(`${itemRaw} (بلا شركة صحيحة في هذا الصف أو ما فوقه)`);
        } else {
          const itemByKey = new Map(carryCompany.items.map(it => [normalizeItemKey(it.name), it]));
          const found = itemByKey.get(normalizeItemKey(itemRaw));
          if (found) {
            if (!current.itemIds.includes(found.id)) { current.itemIds.push(found.id); current.itemNames.push(found.name); }
          } else {
            current.unmatchedItems.push(`${itemRaw} (${carryCompany.name})`);
          }
        }
      }

      const provinceRaw = get(raw, 'province');
      if (provinceRaw) {
        const found = provinceByNorm.get(normalizeArabic(provinceRaw));
        if (found) {
          if (!current.provinceIds.includes(found.id)) { current.provinceIds.push(found.id); current.provinceNames.push(found.name); }
        } else {
          current.unmatchedProvinces.push(provinceRaw);
        }
      }

      const areaRaw = get(raw, 'area');
      if (areaRaw) {
        const found = areasByNorm.get(normalizeAreaName(areaRaw));
        if (found?.length) {
          for (const a of found) if (!current.areaIds.includes(a.id)) current.areaIds.push(a.id);
          if (!current.areaNames.includes(found[0].name)) current.areaNames.push(found[0].name);
        } else {
          // منطقة غير موجودة بعد ضمن أي حساب — ستُنشأ تلقائياً عند التنفيذ (نفس
          // سلوك findOrCreateArea في كل مسارات المطابقة الأخرى: رفع المبيعات،
          // استيراد زيارات الأطباء، السيرفي...) بدل إسقاطها بصمت كما كان يحدث
          // سابقاً، وهو ما كان يجعل مناطق الملف "لا تُطبَّق" ويتطلب إعادة تعيينها
          // يدوياً من شاشة تعديل المستخدم بعد الاستيراد.
          current.unmatchedAreas.push(areaRaw);
          if (!current.newAreaNames.includes(areaRaw)) current.newAreaNames.push(areaRaw);
        }
      }
    });

    const rows = blocks.map(b => {
      const errors = [];
      const warnings = [];

      if (!b.username) errors.push('اسم المستخدم مطلوب');
      if (!b.password) errors.push('كلمة المرور مطلوبة');
      if (b.username) {
        const lower = b.username.toLowerCase();
        if (takenUsernames.has(lower)) errors.push('اسم المستخدم مستخدم مسبقاً');
        else if (seenInFile.has(lower)) errors.push('اسم المستخدم مكرر في نفس الملف');
        seenInFile.add(lower);
      }

      if (b.username && /s/.test(b.username)) warnings.push('اسم المستخدم يحتوي مسافات — سيُستخدم كما هو عند تسجيل الدخول');

      const { value: role, matched: roleMatched } = resolveRole(b.roleRaw);
      if (!roleMatched) warnings.push(`الدور "${b.roleRaw}" غير معروف — تم استخدام "مندوب علمي" افتراضياً`);
      if (b.unmatchedCompanies.length) warnings.push(`شركات غير موجودة ضمن كتالوج هذا المكتب: ${b.unmatchedCompanies.join('، ')}`);
      if (b.unmatchedItems.length) warnings.push(`ايتمات غير معروفة: ${b.unmatchedItems.join('، ')}`);
      if (b.unmatchedProvinces.length) warnings.push(`محافظات غير معروفة: ${b.unmatchedProvinces.join('، ')}`);
      if (b.unmatchedAreas.length) warnings.push(`مناطق جديدة سيتم إنشاؤها تلقائياً: ${b.unmatchedAreas.join('، ')}`);

      return {
        rowIndex: b.startRow,
        rowRange: b.endRow > b.startRow ? `${b.startRow}-${b.endRow}` : String(b.startRow),
        username: b.username, password: b.password, displayName: b.displayName, phone: b.phone, role,
        companyIds: b.companyIds, companyNames: b.companyNames,
        primaryCompanyId: b.companyIds[0] ?? null,
        itemIds: b.itemIds, itemNames: b.itemNames,
        provinceIds: b.provinceIds, provinceNames: b.provinceNames,
        areaIds: b.areaIds, areaNames: b.areaNames, newAreaNames: b.newAreaNames,
        errors, warnings,
      };
    });

    const valid = rows.filter(r => r.errors.length === 0).length;
    const notices = [];
    if (headerless) {
      notices.push('لم يُعثر على صف الترويسة في الملف — تمت قراءة الأعمدة حسب ترتيب النموذج: اسم المستخدم، كلمة المرور، الاسم الظاهر، رقم الهاتف، الدور، الشركة، الايتمات، المحافظة، المنطقة.');
    }
    if (rows.length === 0) {
      notices.push('لم يُعثر على أي مستخدم في الملف — تأكد أن عمود «اسم المستخدم» معبأ في أول صف من كل كتلة.');
    }
    res.json({
      success: true,
      data: {
        officeId, rows, sheetName, headerless,
        notice: notices.join(' '),
        summary: { total: rows.length, valid, invalid: rows.length - valid },
      },
    });
  } catch (err) {
    if (req.file) fs.unlink(req.file.path, () => {});
    console.error('[previewUsersImport] failed:', err);
    res.status(500).json({ error: 'فشل قراءة الملف — تأكد أنه بصيغة إكسل صحيحة.' });
  }
}

export async function commitUsersImport(req, res) {
  const officeId = parseInt(req.body.officeId);
  const rows = Array.isArray(req.body.rows) ? req.body.rows : [];
  if (!Number.isInteger(officeId)) return res.status(400).json({ error: 'معرّف مكتب غير صالح' });

  const created = [];
  const failed = [];

  // كاش مناطق مشترك بين كل صفوف هذا الاستيراد: يمنع إنشاء منطقة مكررة إن ذكرها
  // أكثر من مستخدم بنفس الملف، ويُحدَّث بعد كل إنشاء فعلي (راجع findOrCreateArea
  // في sales.repository.js — نفس المبدأ، لكن هنا بلا userId لأنها تُنشأ بنفس
  // طريقة زر "+ إضافة منطقة" في لوحة السوبر أدمن، لا كمنطقة خاصة بحساب المستخدم
  // الجديد نفسه).
  const areaCache = new Map(
    (await prisma.area.findMany({ select: { id: true, name: true } }))
      .map(a => [normalizeAreaName(a.name), a])
  );
  async function resolveOrCreateAreaId(rawName) {
    const key = normalizeAreaName(rawName);
    const cached = areaCache.get(key);
    if (cached) return cached.id;
    // عبر محرك المطابقة الموحّد: يحترم ذاكرة AreaAlias (اسم دُمج سابقاً لا
    // يُعاد إنشاؤه) ويعلّم الجديد فعلاً بـ needsReview بدل إضافة صامتة.
    const resolved = await resolveAreaByName(rawName);
    if (!resolved) return null;
    areaCache.set(key, resolved.area);
    return resolved.area.id;
  }

  for (const row of rows) {
    const {
      rowIndex, username, password, displayName, phone, role,
      companyIds, primaryCompanyId, itemIds, provinceIds, areaIds, newAreaNames,
    } = row;
    try {
      if (!username || !password) throw new Error('اسم المستخدم وكلمة المرور مطلوبان');
      const exists = await prisma.user.findUnique({ where: { username } });
      if (exists) throw new Error('اسم المستخدم مستخدم مسبقاً');

      const passwordHash = await bcrypt.hash(password, 12);
      const passwordEncrypted = encryptPassword(password);
      const user = await prisma.user.create({
        data: {
          username, passwordHash, passwordEncrypted, displayName: displayName || null, phone: phone || null,
          role: ROLE_VALUES.has(role) ? role : 'scientific_rep',
          officeId,
          permissions: JSON.stringify(buildDefaultPermissions(undefined, ROLE_VALUES.has(role) ? role : 'scientific_rep')),
        },
        select: { id: true },
      });

      const resolvedRole = ROLE_VALUES.has(role) ? role : 'scientific_rep';
      if (isOfficeScopedRole(resolvedRole)) {
        // الأدوار المكتبية (مدير مكتب/HR/موظف مكتب) لا تُربط بشركة معيّنة — تحصل
        // تلقائياً على كل شركات المكتب بغض النظر عمّا ورد في عمود «الشركة» بالملف.
        await syncOfficeScopedCompanies(user.id, officeId);
      } else if (Array.isArray(companyIds) && companyIds.length) {
        await prisma.userCompanyAssignment.createMany({
          data: companyIds.map(companyId => ({
            userId: user.id, companyId,
            isPrimary: companyId === primaryCompanyId,
          })),
          skipDuplicates: true,
        });
      }
      if (Array.isArray(itemIds) && itemIds.length) {
        await prisma.userItemAssignment.createMany({
          data: itemIds.map(itemId => ({ userId: user.id, itemId })),
          skipDuplicates: true,
        });
        try { await syncUserItemDerivedLinks(user.id); }
        catch (e) { console.warn('[commitUsersImport] ScientificRepItem sync failed (non-fatal):', e.message); }
      }
      if (Array.isArray(provinceIds) && provinceIds.length) {
        await prisma.userProvinceAssignment.createMany({
          data: provinceIds.map(provinceId => ({ userId: user.id, provinceId })),
          skipDuplicates: true,
        });
      }
      const finalAreaIds = new Set(Array.isArray(areaIds) ? areaIds : []);
      if (Array.isArray(newAreaNames) && newAreaNames.length) {
        for (const name of newAreaNames) {
          if (!String(name ?? '').trim()) continue;
          finalAreaIds.add(await resolveOrCreateAreaId(name));
        }
      }
      if (finalAreaIds.size) {
        await prisma.userAreaAssignment.createMany({
          data: [...finalAreaIds].map(areaId => ({ userId: user.id, areaId })),
          skipDuplicates: true,
        });
      }
      if ((Array.isArray(provinceIds) && provinceIds.length) || finalAreaIds.size) {
        try { await syncUserAreaDerivedLinks(user.id); }
        catch (e) { console.warn('[commitUsersImport] derived-link sync failed (non-fatal):', e.message); }
      }

      // ملفات موظفي المكتب القائمة — نفس createUser
      await shareOfficeFilesWithNewUser(user.id).catch(e => console.error('[importUsers] office files share', e.message));
      created.push({ rowIndex, username, userId: user.id });
    } catch (err) {
      failed.push({ rowIndex, username, error: err.message ?? 'فشل غير معروف' });
    }
  }

  res.json({ success: true, data: { created, failed } });
}
