import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import prisma from '../../lib/prisma.js';
import { isGlobalLoggingEnabled, setGlobalLogging, loadGlobalLoggingFlag } from '../../lib/activityLogger.js';

const JWT_SECRET = process.env.JWT_SECRET || 'super_admin_secret_change_in_prod';

// ── Login ─────────────────────────────────────────────────────────────────
export async function loginSuperAdmin(req, res) {
  const { username, password } = req.body;
  if (!username || !password)
    return res.status(400).json({ error: 'username and password required' });

  const admin = await prisma.superAdmin.findUnique({ where: { username } });
  if (!admin || !admin.isActive)
    return res.status(401).json({ error: 'Invalid credentials' });

  const ok = await bcrypt.compare(password, admin.passwordHash);
  if (!ok) return res.status(401).json({ error: 'Invalid credentials' });

  const token = jwt.sign(
    { id: admin.id, isMaster: admin.isMaster, type: 'super_admin' },
    JWT_SECRET,
    { expiresIn: '7d' }
  );

  res.json({
    success: true,
    token,
    admin: {
      id: admin.id,
      username: admin.username,
      displayName: admin.displayName,
      isMaster: admin.isMaster,
    },
  });
}

// ── Get profile ───────────────────────────────────────────────────────────
export async function getSuperAdminProfile(req, res) {
  const admin = await prisma.superAdmin.findUnique({
    where: { id: req.superAdmin.id },
    select: { id: true, username: true, displayName: true, isMaster: true, createdAt: true },
  });
  res.json({ success: true, data: admin });
}

// ── List all super admins (master only) ───────────────────────────────────
export async function listSuperAdmins(req, res) {
  const admins = await prisma.superAdmin.findMany({
    select: { id: true, username: true, displayName: true, isMaster: true, isActive: true, createdAt: true },
    orderBy: { createdAt: 'asc' },
  });
  res.json({ success: true, data: admins });
}

// ── Create super admin (master only) ─────────────────────────────────────
export async function createSuperAdmin(req, res) {
  const { username, password, displayName, isMaster = false } = req.body;
  if (!username || !password)
    return res.status(400).json({ error: 'username and password required' });

  const exists = await prisma.superAdmin.findUnique({ where: { username } });
  if (exists) return res.status(409).json({ error: 'Username already taken' });

  const passwordHash = await bcrypt.hash(password, 12);
  const admin = await prisma.superAdmin.create({
    data: {
      username,
      passwordHash,
      displayName,
      isMaster: Boolean(isMaster),
      createdById: req.superAdmin.id,
    },
    select: { id: true, username: true, displayName: true, isMaster: true, isActive: true, createdAt: true },
  });

  res.status(201).json({ success: true, data: admin });
}

// ── Update super admin ────────────────────────────────────────────────────
export async function updateSuperAdmin(req, res) {
  const id = parseInt(req.params.id);
  const { displayName, password, isActive, isMaster } = req.body;

  const data = {};
  if (displayName !== undefined) data.displayName = displayName;
  if (isActive !== undefined)    data.isActive = Boolean(isActive);
  if (isMaster !== undefined)    data.isMaster = Boolean(isMaster);
  if (password)                  data.passwordHash = await bcrypt.hash(password, 12);

  const admin = await prisma.superAdmin.update({
    where: { id },
    data,
    select: { id: true, username: true, displayName: true, isMaster: true, isActive: true },
  });

  res.json({ success: true, data: admin });
}

// ── Delete super admin ────────────────────────────────────────────────────
export async function deleteSuperAdmin(req, res) {
  const id = parseInt(req.params.id);
  if (id === req.superAdmin.id)
    return res.status(400).json({ error: 'Cannot delete your own account' });

  await prisma.superAdmin.delete({ where: { id } });
  res.json({ success: true });
}

// ── List all doctor visits (master only) ──────────────────────────────────
export async function listVisits(req, res) {
  try {
    const { page = 1, limit = 50, repId, userId, doctorId, search, dateFrom, dateTo, officeId, companyId } = req.query;
    const skip = (parseInt(page) - 1) * parseInt(limit);

    const where = {};
    if (repId)    where.scientificRepId = parseInt(repId);
    if (userId)   where.userId          = parseInt(userId);
    if (doctorId) where.doctorId        = parseInt(doctorId);
    if (officeId || companyId) {
      where.user = {};
      if (officeId)  where.user.officeId            = parseInt(officeId);
      if (companyId) where.user.companyAssignments  = { some: { companyId: parseInt(companyId) } };
    }
    if (dateFrom || dateTo) {
      where.visitDate = {};
      if (dateFrom) where.visitDate.gte = new Date(dateFrom);
      if (dateTo)   where.visitDate.lte = new Date(dateTo + 'T23:59:59');
    }
    if (search) {
      where.OR = [
        { doctor:        { name: { contains: search } } },
        { scientificRep: { name: { contains: search } } },
        { user:          { username: { contains: search } } },
        { notes:         { contains: search } },
      ];
    }

    const [visits, total] = await Promise.all([
      prisma.doctorVisit.findMany({
        where,
        skip,
        take: parseInt(limit),
        orderBy: { visitDate: 'desc' },
        include: {
          doctor:        { select: { id: true, name: true } },
          scientificRep: { select: { id: true, name: true } },
          user:          { select: { id: true, username: true, displayName: true, office: { select: { id: true, name: true } }, companyAssignments: { select: { company: { select: { id: true, name: true } } } } } },
          item:          { select: { id: true, name: true } },
        },
      }),
      prisma.doctorVisit.count({ where }),
    ]);

    res.json({ success: true, data: visits, total, page: parseInt(page), limit: parseInt(limit) });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
}

// ── Update a doctor visit (master only) ───────────────────────────────────
export async function updateVisit(req, res) {
  try {
    const id = parseInt(req.params.id);
    const { visitDate, feedback, notes, itemId, isDoubleVisit } = req.body;

    const data = {};
    if (visitDate      !== undefined) data.visitDate      = new Date(visitDate);
    // تعديل يدوي للفيدباك يُسقط علامة "مقترَح آلياً" (راجع doctor-visit-feedback-ai.js) —
    // القيمة المؤكَّدة من إنسان تحلّ محل الاقتراح، فتختفي شارة ✨ في الواجهة.
    if (feedback       !== undefined) { data.feedback = feedback; data.feedbackSource = null; }
    if (notes          !== undefined) data.notes          = notes;
    if (isDoubleVisit  !== undefined) data.isDoubleVisit  = Boolean(isDoubleVisit);
    if (itemId         !== undefined) data.itemId         = itemId ? parseInt(itemId) : null;

    const visit = await prisma.doctorVisit.update({
      where: { id },
      data,
      include: {
        doctor:        { select: { id: true, name: true } },
        scientificRep: { select: { id: true, name: true } },
        user:          { select: { id: true, username: true, displayName: true } },
        item:          { select: { id: true, name: true } },
      },
    });
    res.json({ success: true, data: visit });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
}

// ── Delete a doctor visit (master only) ───────────────────────────────────
export async function deleteVisit(req, res) {
  try {
    const id = parseInt(req.params.id);
    await prisma.doctorVisit.delete({ where: { id } });
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
}

// ── Impersonate user (view as) ────────────────────────────────────────────
const USER_JWT_SECRET = process.env.JWT_SECRET || 'pharma-sales-secret-key-2026';

export async function impersonateUser(req, res) {
  try {
    const userId = parseInt(req.params.userId);
    if (isNaN(userId)) return res.status(400).json({ error: 'Invalid userId' });

    const user = await prisma.user.findUnique({
      where:  { id: userId },
      select: { id: true, username: true, role: true, isActive: true, linkedRepId: true, displayName: true, officeId: true, permissions: true, linkedRep: { select: { repKind: true } } },
    });
    if (!user)           return res.status(404).json({ error: 'المستخدم غير موجود' });
    if (!user.isActive)  return res.status(403).json({ error: 'المستخدم غير نشط' });

    const token = jwt.sign(
      { id: user.id, username: user.username, role: user.role, imp: true },
      USER_JWT_SECRET,
      { expiresIn: '3h' }
    );

    // نفس شكل /api/auth/me — بدون permissions كانت hasFeature() تُرجع true لكل
    // مفتاح فتظهر كل الصفحات المطفأة من «المميزات» داخل جلسة الدخول كحساب.
    const { isActive, linkedRep, ...sessionUser } = user;
    res.json({ success: true, token, user: { ...sessionUser, repKind: linkedRep?.repKind ?? null } });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
}

// ── List scientific offices for filter dropdowns ───────────────────────────
// ── List activity logs ─────────────────────────────────────────────────────
export async function listActivityLogs(req, res) {
  try {
    const LIMIT = Math.min(parseInt(req.query.limit) || 50, 200);
    const page  = Math.max(parseInt(req.query.page)  || 1, 1);
    const skip  = (page - 1) * LIMIT;

    const search    = req.query.search ?? '';
    const dateFrom  = req.query.dateFrom  ? new Date(req.query.dateFrom)  : undefined;
    const dateTo    = req.query.dateTo    ? new Date(req.query.dateTo + 'T23:59:59') : undefined;
    const action    = req.query.action    || undefined;
    const module    = req.query.module    || undefined;

// Also exclude __system__ records from list
    const where = {
      NOT: { module: '__system__' },
      ...(search    ? { OR: [
        { action:  { contains: search, mode: 'insensitive' } },
        { details: { contains: search, mode: 'insensitive' } },
        { user: { OR: [
          { username:    { contains: search, mode: 'insensitive' } },
          { displayName: { contains: search, mode: 'insensitive' } },
        ]}},
      ]} : {}),
      ...(dateFrom || dateTo ? { createdAt: {
        ...(dateFrom ? { gte: dateFrom } : {}),
        ...(dateTo   ? { lte: dateTo   } : {}),
      }} : {}),
      ...(action ? { action: { contains: action, mode: 'insensitive' } } : {}),
      ...(module ? { module: { contains: module, mode: 'insensitive' } } : {}),
    };

    const [logs, total] = await prisma.$transaction([
      prisma.activityLog.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        skip,
        take: LIMIT,
        select: {
          id: true, action: true, module: true, details: true,
          ipAddress: true, createdAt: true,
          user: { select: { id: true, username: true, displayName: true, role: true } },
        },
      }),
      prisma.activityLog.count({ where }),
    ]);

    res.json({ success: true, data: logs, total });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
}

// ── Activity Logging Global Toggle ───────────────────────────────────────────
let _flagLoadPromise = null;
async function ensureFlag() {
  if (!_flagLoadPromise) _flagLoadPromise = loadGlobalLoggingFlag();
  return _flagLoadPromise;
}

export async function getActivityLoggingStatus(req, res) {
  await ensureFlag();
  res.json({ success: true, enabled: isGlobalLoggingEnabled() });
}

export async function setActivityLoggingStatus(req, res) {
  const { enabled } = req.body;
  if (typeof enabled !== 'boolean') return res.status(400).json({ error: 'enabled must be boolean' });
  await setGlobalLogging(enabled);
  res.json({ success: true, enabled });
}

export async function listOfficesForFilter(req, res) {
  try {
    const offices = await prisma.scientificOffice.findMany({
      select: { id: true, name: true },
      orderBy: { name: 'asc' },
    });
    res.json({ success: true, data: offices });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
}

// ── List scientific companies for filter dropdowns ─────────────────────────
export async function listCompaniesForFilter(req, res) {
  try {
    const companies = await prisma.scientificCompany.findMany({
      select: { id: true, name: true, office: { select: { id: true, name: true } } },
      orderBy: { name: 'asc' },
    });
    res.json({ success: true, data: companies });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
}

// ── Bulk delete doctor visits ──────────────────────────────────────────────
export async function bulkDeleteVisits(req, res) {
  try {
    const { ids } = req.body;
    if (!Array.isArray(ids) || ids.length === 0)
      return res.status(400).json({ error: 'ids required' });

    await prisma.doctorVisit.deleteMany({ where: { id: { in: ids.map(Number) } } });
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
}

// ── List pharmacy visits (master only) ────────────────────────────────────
export async function listPharmacyVisits(req, res) {
  try {
    const { page = 1, limit = 50, search, dateFrom, dateTo, officeId, companyId } = req.query;
    const skip = (parseInt(page) - 1) * parseInt(limit);

    const where = {};
    if (officeId || companyId) {
      where.user = {};
      if (officeId)  where.user.officeId           = parseInt(officeId);
      if (companyId) where.user.companyAssignments  = { some: { companyId: parseInt(companyId) } };
    }
    if (dateFrom || dateTo) {
      where.visitDate = {};
      if (dateFrom) where.visitDate.gte = new Date(dateFrom);
      if (dateTo)   where.visitDate.lte = new Date(dateTo + 'T23:59:59');
    }
    if (search) {
      where.OR = [
        { pharmacyName:  { contains: search } },
        { areaName:      { contains: search } },
        { scientificRep: { name: { contains: search } } },
        { user:          { username: { contains: search } } },
        { notes:         { contains: search } },
        { area:          { name: { contains: search } } },
      ];
    }

    const [visits, total] = await Promise.all([
      prisma.pharmacyVisit.findMany({
        where,
        skip,
        take: parseInt(limit),
        orderBy: { visitDate: 'desc' },
        include: {
          area:          { select: { id: true, name: true } },
          scientificRep: { select: { id: true, name: true } },
          user:          { select: { id: true, username: true, displayName: true, office: { select: { id: true, name: true } }, companyAssignments: { select: { company: { select: { id: true, name: true } } } } } },
          items:         { include: { item: { select: { id: true, name: true } } } },
        },
      }),
      prisma.pharmacyVisit.count({ where }),
    ]);

    res.json({ success: true, data: visits, total, page: parseInt(page), limit: parseInt(limit) });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
}

// ── Update a pharmacy visit (master only) ─────────────────────────────────
export async function updatePharmacyVisit(req, res) {
  try {
    const id = parseInt(req.params.id);
    const { visitDate, notes, isDoubleVisit, pharmacyName } = req.body;

    const data = {};
    if (visitDate     !== undefined) data.visitDate     = new Date(visitDate);
    if (notes         !== undefined) data.notes         = notes;
    if (isDoubleVisit !== undefined) data.isDoubleVisit = Boolean(isDoubleVisit);
    if (pharmacyName  !== undefined) data.pharmacyName  = pharmacyName;

    const visit = await prisma.pharmacyVisit.update({
      where: { id },
      data,
      include: {
        area:          { select: { id: true, name: true } },
        scientificRep: { select: { id: true, name: true } },
        user:          { select: { id: true, username: true, displayName: true } },
        items:         { include: { item: { select: { id: true, name: true } } } },
      },
    });
    res.json({ success: true, data: visit });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
}

// ── Delete a pharmacy visit (master only) ─────────────────────────────────
export async function deletePharmacyVisit(req, res) {
  try {
    const id = parseInt(req.params.id);
    await prisma.pharmacyVisit.delete({ where: { id } });
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
}

// ── Bulk delete pharmacy visits ────────────────────────────────────────────
export async function bulkDeletePharmacyVisits(req, res) {
  try {
    const { ids } = req.body;
    if (!Array.isArray(ids) || ids.length === 0)
      return res.status(400).json({ error: 'ids required' });

    await prisma.pharmacyVisit.deleteMany({ where: { id: { in: ids.map(Number) } } });
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
}

// ════════════════════════════════════════════════════════════════════════════
// سجل تغييرات الأطباء — إشعارات السوبر أدمن بتعديلات/إضافات المندوبين والمدراء
// ────────────────────────────────────────────────────────────────────────────
// المصدر: MasterSurveyEditLog حيث entryType='doctor' و editedById != null
// (أي تغييرات المستخدمين الميدانيين، مو السوبر أدمن الذي يُسجَّل بـ editedById=null).
// ════════════════════════════════════════════════════════════════════════════
const DOCTOR_CHANGE_WHERE = { entryType: 'doctor', editedById: { not: null } };

export async function listDoctorChanges(req, res) {
  try {
    const page   = Math.max(1, parseInt(req.query.page  ?? '1'));
    const limit  = Math.min(100, parseInt(req.query.limit ?? '50'));
    const action = req.query.action;
    const where  = { ...DOCTOR_CHANGE_WHERE };
    if (action === 'create')      where.action = { in: ['create', 'create_external'] };
    else if (action === 'update') where.action = 'update';

    const [rows, total, admin] = await Promise.all([
      prisma.masterSurveyEditLog.findMany({
        where,
        orderBy: { editedAt: 'desc' },
        skip: (page - 1) * limit, take: limit,
        include: {
          editedBy: { select: { id: true, username: true, displayName: true } },
          survey:   { select: { id: true, name: true } },
        },
      }),
      prisma.masterSurveyEditLog.count({ where }),
      prisma.superAdmin.findUnique({ where: { id: req.superAdmin.id }, select: { lastSeenDoctorChangesAt: true } }),
    ]);

    const lastSeen = admin?.lastSeenDoctorChangesAt ? new Date(admin.lastSeenDoctorChangesAt) : null;
    const data = rows.map(r => {
      let oldD = null, newD = null;
      try { oldD = r.oldData ? JSON.parse(r.oldData) : null; } catch {}
      try { newD = r.newData ? JSON.parse(r.newData) : null; } catch {}
      const isCreate = r.action === 'create' || r.action === 'create_external';
      return {
        id:           r.id,
        action:       isCreate ? 'create' : r.action, // توحيد create_external → create للعرض
        editedAt:     r.editedAt,
        isUnread:     lastSeen ? new Date(r.editedAt) > lastSeen : true,
        editor:       r.editedBy ? (r.editedBy.displayName || r.editedBy.username) : 'غير معروف',
        surveyName:   r.survey?.name ?? null,
        oldName:      oldD?.name ?? null,
        newName:      newD?.name ?? null,
        specialty:    newD?.specialty    ?? oldD?.specialty    ?? null,
        areaName:     newD?.areaName      ?? oldD?.areaName      ?? null,
        pharmacyName: newD?.pharmacyName ?? oldD?.pharmacyName ?? null,
      };
    });

    res.json({ success: true, data, total, page, limit });
  } catch (err) { res.status(500).json({ error: err.message }); }
}

export async function doctorChangesUnreadCount(req, res) {
  try {
    const admin = await prisma.superAdmin.findUnique({
      where: { id: req.superAdmin.id }, select: { lastSeenDoctorChangesAt: true },
    });
    const where = { ...DOCTOR_CHANGE_WHERE };
    if (admin?.lastSeenDoctorChangesAt) where.editedAt = { gt: admin.lastSeenDoctorChangesAt };
    const count = await prisma.masterSurveyEditLog.count({ where });
    res.json({ success: true, count });
  } catch (err) { res.status(500).json({ error: err.message }); }
}

export async function markDoctorChangesSeen(req, res) {
  try {
    await prisma.superAdmin.update({
      where: { id: req.superAdmin.id },
      data:  { lastSeenDoctorChangesAt: new Date() },
    });
    res.json({ success: true });
  } catch (err) { res.status(500).json({ error: err.message }); }
}

// ════════════════════════════════════════════════════════════════════════════
// سجل تغييرات المناطق — إشعارات السوبر أدمن حين يعدّل مدير مناطق مندوب/تيم ليدر
// ────────────────────────────────────────────────────────────────────────────
// المصدر: ActivityLog حيث action='rep_areas_update' (يكتبه applyManagerAreas في
// company-members — المسار الوحيد لتعديل المدراء، من «المستخدمين» والبلان الشهري).
// details = { targetUserId, added[], removed[], provinceMaterialized }
// ════════════════════════════════════════════════════════════════════════════
// rep_profile_update = تغيير اسم المندوب أو تفعيل/تعطيل حسابه من مديره (updateMember)
// details = { targetUserId, oldName?, newName?, isActive? }
// item_catalog_update / item_catalog_create = تعديل/إضافة ايتم من صفحة «الايتمات والأسعار»
// details = { itemId, itemName, companyId, changes: [{ field, from, to }] }
// member_create = إدارة المكتب أنشأت حساب مندوب/مسوّق (company-members.create.js)
// details = { targetUserId, kind, companies[], itemCount, province, subProvinces[], areaCount, managers[] }
const ITEM_CHANGE_ACTIONS = new Set(['item_catalog_update', 'item_catalog_create']);
const AREA_CHANGE_WHERE = { action: { in: ['rep_areas_update', 'rep_profile_update', 'member_create', ...ITEM_CHANGE_ACTIONS] } };

export async function listAreaChanges(req, res) {
  try {
    const page  = Math.max(1, parseInt(req.query.page  ?? '1'));
    const limit = Math.min(100, parseInt(req.query.limit ?? '50'));

    const [rows, total, admin] = await Promise.all([
      prisma.activityLog.findMany({
        where: AREA_CHANGE_WHERE,
        orderBy: { createdAt: 'desc' },
        skip: (page - 1) * limit, take: limit,
        include: { user: { select: { id: true, username: true, displayName: true, role: true } } },
      }),
      prisma.activityLog.count({ where: AREA_CHANGE_WHERE }),
      prisma.superAdmin.findUnique({ where: { id: req.superAdmin.id }, select: { lastSeenAreaChangesAt: true } }),
    ]);

    const parsed = rows.map(r => {
      let d = {};
      try { d = r.details ? JSON.parse(r.details) : {}; } catch {}
      return { r, d };
    });
    const targetIds = [...new Set(parsed.map(p => Number(p.d.targetUserId)).filter(Number.isInteger))];
    const targets = targetIds.length
      ? await prisma.user.findMany({
          where: { id: { in: targetIds } },
          select: { id: true, username: true, displayName: true, role: true },
        })
      : [];
    const targetById = new Map(targets.map(t => [t.id, t]));
    const companyIds = [...new Set(parsed.map(p => Number(p.d.companyId)).filter(Number.isInteger))];
    const companies = companyIds.length
      ? await prisma.scientificCompany.findMany({ where: { id: { in: companyIds } }, select: { id: true, name: true } })
      : [];
    const companyById = new Map(companies.map(c => [c.id, c.name]));
    const lastSeen = admin?.lastSeenAreaChangesAt ? new Date(admin.lastSeenAreaChangesAt) : null;

    const data = parsed.map(({ r, d }) => {
      const t = targetById.get(Number(d.targetUserId));
      if (ITEM_CHANGE_ACTIONS.has(r.action)) {
        return {
          id: r.id, changedAt: r.createdAt,
          isUnread: lastSeen ? new Date(r.createdAt) > lastSeen : true,
          manager: r.user ? (r.user.displayName || r.user.username) : 'غير معروف',
          managerRole: r.user?.role ?? null,
          target: d.itemName || (d.itemId ? `#${d.itemId}` : 'ايتم'),
          targetRole: null, added: [], removed: [], provinceMaterialized: false,
          kind: r.action === 'item_catalog_create' ? 'item_create' : 'item',
          companyName: companyById.get(Number(d.companyId)) ?? null,
          itemChanges: Array.isArray(d.changes) ? d.changes : [],
        };
      }
      return {
        id:          r.id,
        changedAt:   r.createdAt,
        isUnread:    lastSeen ? new Date(r.createdAt) > lastSeen : true,
        manager:     r.user ? (r.user.displayName || r.user.username) : 'غير معروف',
        managerRole: r.user?.role ?? null,
        target:      t ? (t.displayName || t.username) : (d.targetName || (d.targetUserId ? `#${d.targetUserId}` : 'غير معروف')),
        targetRole:  t?.role ?? null,
        added:       Array.isArray(d.added)   ? d.added   : [],
        removed:     Array.isArray(d.removed) ? d.removed : [],
        provinceMaterialized: !!d.provinceMaterialized,
        kind:        r.action === 'rep_profile_update' ? 'profile' : r.action === 'member_create' ? 'create' : 'areas',
        oldName:     d.oldName ?? null,
        newName:     d.newName ?? null,
        isActive:    typeof d.isActive === 'boolean' ? d.isActive : null,
        deleteRequested: d.deleteRequested === true,
        // مدير المسوقين عدّل ايتمات مسوّقه (0 = كل ايتمات شركاته)
        itemsFrom:   Number.isInteger(d.itemsFrom) ? d.itemsFrom : null,
        itemsTo:     Number.isInteger(d.itemsTo) ? d.itemsTo : null,
        // تعميم شركات وايتمات المدير على تيمه: أسماء من تغيّروا
        broadcast:   Array.isArray(d.broadcast) ? d.broadcast : null,
        ...(r.action === 'member_create' ? {
          created: {
            kind: d.kind === 'marketer' ? 'marketer' : 'scientific',
            companies: Array.isArray(d.companies) ? d.companies : [],
            itemCount: Number(d.itemCount) || 0,
            province: d.province ?? null,
            subProvinces: Array.isArray(d.subProvinces) ? d.subProvinces : [],
            areaCount: Number(d.areaCount) || 0,
            managers: Array.isArray(d.managers) ? d.managers : [],
          },
        } : {}),
      };
    });

    res.json({ success: true, data, total, page, limit });
  } catch (err) { res.status(500).json({ error: err.message }); }
}

export async function areaChangesUnreadCount(req, res) {
  try {
    const admin = await prisma.superAdmin.findUnique({
      where: { id: req.superAdmin.id }, select: { lastSeenAreaChangesAt: true },
    });
    const where = { ...AREA_CHANGE_WHERE };
    if (admin?.lastSeenAreaChangesAt) where.createdAt = { gt: admin.lastSeenAreaChangesAt };
    const count = await prisma.activityLog.count({ where });
    res.json({ success: true, count });
  } catch (err) { res.status(500).json({ error: err.message }); }
}

export async function markAreaChangesSeen(req, res) {
  try {
    await prisma.superAdmin.update({
      where: { id: req.superAdmin.id },
      data:  { lastSeenAreaChangesAt: new Date() },
    });
    res.json({ success: true });
  } catch (err) { res.status(500).json({ error: err.message }); }
}

// ════════════════════════════════════════════════════════════════════════════
// طابور مراجعة تطابق أسماء الأطباء — DoctorNameLink حيث needsReview=true.
// هذه روابط أُنشئت من تشابه اسم (لا تطابق نصي تام) — إما تلقائياً بثقة عالية
// عند الحفظ، أو باختيار المستخدم لمرشّح لم يكن مؤكَّداً 100% أثناء استيراد
// زيارات من إكسل. تُعرَض هنا كي يتحقّق منها السوبر أدمن لاحقاً.
// ════════════════════════════════════════════════════════════════════════════
export async function listDoctorNameMatches(req, res) {
  try {
    const page  = Math.max(1, parseInt(req.query.page  ?? '1'));
    const limit = Math.min(100, parseInt(req.query.limit ?? '50'));
    const where = { needsReview: true };

    const [rows, total] = await Promise.all([
      prisma.doctorNameLink.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        skip: (page - 1) * limit, take: limit,
        include: {
          doctor: { select: { id: true, name: true, specialty: true, pharmacyName: true, area: { select: { name: true } } } },
          user:   { select: { id: true, username: true, displayName: true } },
        },
      }),
      prisma.doctorNameLink.count({ where }),
    ]);

    const data = rows.map(r => ({
      id:         r.id,
      fromName:   r.fromName,
      areaName:   r.areaName,
      confidence: r.confidence,
      createdAt:  r.createdAt,
      owner:      r.user ? (r.user.displayName || r.user.username) : 'غير معروف',
      doctor: r.doctor ? {
        id: r.doctor.id, name: r.doctor.name, specialty: r.doctor.specialty,
        pharmacyName: r.doctor.pharmacyName, areaName: r.doctor.area?.name ?? null,
      } : null,
    }));

    res.json({ success: true, data, total, page, limit });
  } catch (err) { res.status(500).json({ error: err.message }); }
}

export async function doctorNameMatchesCount(req, res) {
  try {
    const count = await prisma.doctorNameLink.count({ where: { needsReview: true } });
    res.json({ success: true, count });
  } catch (err) { res.status(500).json({ error: err.message }); }
}

/** action: 'confirm' يزيل علامة الحاجة للمراجعة (السوبر أدمن تحقّق وهو صحيح)،
 *  'unlink' يحذف الرابط كلياً (خطأ — يُسأل عنه من جديد في الاستيراد القادم). */
export async function resolveDoctorNameMatch(req, res) {
  try {
    const id = parseInt(req.params.id);
    const { action } = req.body || {};
    const link = await prisma.doctorNameLink.findUnique({ where: { id } });
    if (!link) return res.status(404).json({ error: 'الرابط غير موجود' });

    if (action === 'confirm') {
      await prisma.doctorNameLink.update({ where: { id }, data: { needsReview: false } });
      return res.json({ success: true, action: 'confirm' });
    }
    if (action === 'unlink') {
      await prisma.doctorNameLink.delete({ where: { id } });
      return res.json({ success: true, action: 'unlink' });
    }
    return res.status(400).json({ error: 'action غير معروف' });
  } catch (err) { res.status(500).json({ error: err.message }); }
}
