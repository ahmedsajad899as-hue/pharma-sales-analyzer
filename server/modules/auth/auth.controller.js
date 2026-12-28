import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import prisma from '../../lib/prisma.js';
import { logActivity } from '../../lib/activityLogger.js';
import { hasPhone, normalizeMobile, invalidateQuickLoginCache, releaseQuickLock } from './quickLogin.js';

const JWT_SECRET  = process.env.JWT_SECRET  || 'pharma-sales-secret-key-2026';
const JWT_EXPIRES = process.env.JWT_EXPIRES || '365d';

/** POST /api/auth/login */
export async function login(req, res) {
  try {
    const { username, password } = req.body;
    if (!username || !password) {
      return res.status(400).json({ error: 'اسم المستخدم وكلمة المرور مطلوبان.' });
    }

    const user = await prisma.user.findUnique({ where: { username }, include: { linkedRep: { select: { repKind: true } } } });
    if (!user || !user.isActive) {
      return res.status(401).json({ error: 'اسم المستخدم أو كلمة المرور غير صحيحة.' });
    }

    const valid = await bcrypt.compare(password, user.passwordHash);
    if (!valid) {
      return res.status(401).json({ error: 'اسم المستخدم أو كلمة المرور غير صحيحة.' });
    }

    // رقم الهاتف إجباري لمن لا رقم محفوظ له — بعد التحقق من كلمة المرور
    if (!hasPhone(user.phone)) {
      const phone = normalizeMobile(req.body.phone);
      if (!phone) {
        return res.status(400).json({
          needPhone: true,
          error: req.body.phone ? 'رقم الهاتف غير صحيح — اكتبه هكذا: 07xxxxxxxxx'
            // صفحة دخول مفتوحة من قبل التحديث لا تعرف الحقل
            : req.body.phone === undefined ? 'رقم الهاتف مطلوب للدخول. حدّث الصفحة ليظهر حقل الهاتف.' : 'أدخل رقم هاتفك للدخول.',
        });
      }
      await prisma.user.update({ where: { id: user.id }, data: { phone } });
      invalidateQuickLoginCache();
    }

    const token = jwt.sign(
      { id: user.id, username: user.username, role: user.role },
      JWT_SECRET,
      { expiresIn: JWT_EXPIRES },
    );

    res.json({
      success: true,
      token,
      // repKind: 'pharmacy' = مسوّق (فارمسي لاين) — يميّز «مدير المسوقين» عن مدير الشركة في الواجهة
      user: { id: user.id, username: user.username, role: user.role, linkedRepId: user.linkedRepId ?? null, displayName: user.displayName ?? null, permissions: user.permissions ?? null, repKind: user.linkedRep?.repKind ?? null },
    });

    // Log the login action (fire-and-forget)
    logActivity({ userId: user.id, action: 'login', module: 'auth', details: `تسجيل دخول — ${user.username} (${user.role})`, req });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
}

/** POST /api/auth/logout  (requires auth) */
export async function logout(req, res) {
  try {
    await releaseQuickLock(req.user.id, req.body?.deviceId);
    logActivity({ userId: req.user.id, action: 'logout', module: 'auth', details: `تسجيل خروج — ${req.user.username}`, req });
    res.json({ success: true, message: 'تم تسجيل الخروج.' });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
}

/** GET /api/auth/me  (requires auth) */
export async function me(req, res) {
  try {
    const row = await prisma.user.findUnique({
      where:  { id: req.user.id },
      select: { id: true, username: true, role: true, isActive: true, linkedRepId: true, displayName: true, officeId: true, permissions: true, linkedRep: { select: { repKind: true } } },
    });
    // حساب معطَّل (من السوبر أدمن أو مديره) — الواجهة تمسح الجلسة حين لا يعود user
    if (!row || !row.isActive) {
      return res.status(401).json({ error: 'الحساب معطّل أو غير موجود.' });
    }
    const { linkedRep, ...user } = row;
    res.json({ success: true, user: { ...user, repKind: linkedRep?.repKind ?? null } });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
}

/** POST /api/auth/change-password  (requires auth) */
export async function changePassword(req, res) {
  try {
    const { currentPassword, newPassword } = req.body;
    if (!currentPassword || !newPassword || newPassword.length < 6) {
      return res.status(400).json({ error: 'كلمة المرور الجديدة يجب أن تكون 6 أحرف على الأقل.' });
    }

    const user = await prisma.user.findUnique({ where: { id: req.user.id } });
    const valid = await bcrypt.compare(currentPassword, user.passwordHash);
    if (!valid) {
      return res.status(401).json({ error: 'كلمة المرور الحالية غير صحيحة.' });
    }

    const hash = await bcrypt.hash(newPassword, 10);
    await prisma.user.update({ where: { id: req.user.id }, data: { passwordHash: hash } });

    res.json({ success: true, message: 'تم تغيير كلمة المرور بنجاح.' });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
}
