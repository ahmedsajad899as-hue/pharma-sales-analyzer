import jwt from 'jsonwebtoken';
import prisma from '../lib/prisma.js';

const JWT_SECRET = process.env.JWT_SECRET || 'pharma-sales-secret-key-2026';

/**
 * Middleware: verify JWT Bearer token, attach req.user = { id, username, role }
 */
export function requireAuth(req, res, next) {
  const header = req.headers.authorization;
  if (!header || !header.startsWith('Bearer ')) {
    return res.status(401).json({ error: 'غير مصرح. يرجى تسجيل الدخول.' });
  }
  const token = header.slice(7);
  try {
    // لا انتهاء للجلسة أبداً (طلب المستخدم 2026-11-15): توكنات قديمة صدرت بمدة 7 أيام
    // ما زالت محفوظة في «تبديل الحساب» وكانت تُرجع 401 فتُخرج المستخدم. التوقيع يكفي،
    // ما دام الحساب نفسه فعّالاً.
    const payload = jwt.verify(token, JWT_SECRET, { ignoreExpiration: true });
    // الحساب الموقوف يُرفض في كل طلب لا في /api/auth/me وحده: هاتف محفوظ عليه الحساب كان يجلب
    // البيانات ويُسجَّل «دخوله» قبل أن تُخرجه الواجهة.
    // التوكن لا ينتهي، فالدور المختوم فيه يبقى قديماً بعد تغيير دور الحساب من السوبر أدمن
    // (موظف مكتب بتوكن «مدير شركة» رأى قائمة مستخدمين فارغة). الدور الحالي من القاعدة.
    if (payload?.role && Number.isInteger(payload.id)) {
      return currentAccount(payload.id).then(acc => {
        if (acc && !acc.isActive) return res.status(401).json({ error: 'هذا الحساب موقوف. راجع الإدارة.', disabled: true });
        req.user = acc?.role && acc.role !== payload.role ? { ...payload, role: acc.role } : payload; // { id, username, role }
        next();
      }, () => { req.user = payload; next(); });
    }
    req.user = payload;
    next();
  } catch {
    return res.status(401).json({ error: 'الجلسة منتهية. يرجى تسجيل الدخول مجدداً.' });
  }
}

const ROLE_TTL_MS = 60_000;
const accountCache = new Map(); // userId → { account: { role, isActive } | null, at }
async function currentAccount(userId) {
  const hit = accountCache.get(userId);
  if (hit && Date.now() - hit.at < ROLE_TTL_MS) return hit.account;
  const account = await prisma.user.findUnique({ where: { id: userId }, select: { role: true, isActive: true } });
  accountCache.set(userId, { account, at: Date.now() });
  return account;
}
/** بعد إيقاف حساب أو تفعيله أو تغيير دوره: يسري فوراً بدل انتظار الدقيقة. */
export const forgetAccount = (userId) => accountCache.delete(userId);

/**
 * Middleware: require admin role (must come after requireAuth)
 */
export function requireAdmin(req, res, next) {
  if (req.user?.role !== 'admin') {
    return res.status(403).json({ error: 'هذه العملية تتطلب صلاحيات المدير.' });
  }
  next();
}

/**
 * Middleware: require admin OR manager role (must come after requireAuth)
 */
export const MANAGER_ROLES = new Set([
  'admin', 'manager', 'company_manager', 'supervisor',
  'product_manager', 'team_leader', 'office_manager',
  'commercial_supervisor', 'commercial_team_leader',
]);

export function requireManagerOrAdmin(req, res, next) {
  if (!MANAGER_ROLES.has(req.user?.role)) {
    return res.status(403).json({ error: 'هذه العملية تتطلب صلاحيات المدير.' });
  }
  next();
}
