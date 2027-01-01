// حساب صاحب الصيدلية: تسجيل ذاتي برقم الهاتف وكلمة مرور. التوكن موقّع بمفتاح مشتق غير مفتاح
// التطبيق، فلا يقبله requireAuth ولا لوحة السوبر أدمن، ولا يُقبل توكنهما هنا.
import { createHmac, randomInt } from 'node:crypto';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import prisma from '../../lib/prisma.js';
import { AppError } from '../../middleware/errorHandler.js';
import { IRAQ_PROVINCES } from '../../lib/provinces.js';
import { normalizeMobile } from '../auth/quickLogin.js';
import { makeLimiter, text } from './pharmacy-portal.logic.js';

// وقت النداء لا وقت الاستيراد: dotenv.config() في index.js يعمل بعد الاستيرادات
const secret = () => createHmac('sha256', process.env.JWT_SECRET || 'pharma-sales-secret-key-2026').update('pharmacy-portal').digest('hex');
const SIGNUP_CLOSED = 'setting:pharmacy_signup_closed';
const MAX_FAILS = 5;
const LOCK_MS = 15 * 60_000;
const HOUR = 3600_000;
export const limit = makeLimiter();
const ipOf = (req) => String(req.headers['x-forwarded-for'] || req.ip).split(',').pop().trim(); // الأخير يضيفه nginx

/** رقم من 6 خانات غير مستعمل؛ taken يفحص الجدول المعني. */
export async function newCode(taken) {
  for (let i = 0; i < 30; i++) {
    const code = String(randomInt(100000, 1000000));
    if (!await taken(code)) return code;
  }
  throw new AppError('تعذّر إنشاء رقم، حاول مرة أخرى.', 503);
}

const sign = (a) => jwt.sign({ pid: a.id, tv: a.tokenVersion }, secret(), { expiresIn: '365d' });
export const publicAccount = (a) => ({ id: a.id, code: a.code, name: a.name, ownerName: a.ownerName, phone: a.phone, province: a.province, area: a.area });

export const signupOpen = async () => !await prisma.migrationFlag.findUnique({ where: { key: SIGNUP_CLOSED } });
export async function setSignupOpen(open) {
  if (open) await prisma.migrationFlag.deleteMany({ where: { key: SIGNUP_CLOSED } });
  else await prisma.migrationFlag.upsert({ where: { key: SIGNUP_CLOSED }, update: {}, create: { key: SIGNUP_CLOSED } });
}

const profile = (b) => {
  const name = text(b.name, 80);
  if (!name || name.length < 2) throw new AppError('اكتب اسم الصيدلية.', 400);
  const province = IRAQ_PROVINCES.find(p => p.name === b.province)?.name ?? null;
  if (!province) throw new AppError('اختر المحافظة.', 400);
  return { name, ownerName: text(b.ownerName, 80), province, area: text(b.area, 80) };
};
export const checkPassword = (v) => {
  const p = String(v ?? '');
  if (p.length < 6 || p.length > 72) throw new AppError('كلمة المرور 6 أحرف على الأقل.', 400);
  return p;
};

export async function register(req) {
  if (!await signupOpen()) throw new AppError('التسجيل متوقف حالياً.', 403);
  const data = profile(req.body ?? {});
  const phone = normalizeMobile(req.body?.phone);
  if (!phone) throw new AppError('رقم الهاتف غير صحيح. اكتبه هكذا: 07xxxxxxxxx', 400);
  const password = checkPassword(req.body?.password);
  // شركات الهاتف تجمع مشتركين كثيرين على عنوان واحد، فالحد للعنوان واسع
  if (!limit(`signup:${ipOf(req)}`, 20, HOUR) || !limit('signup:all', 300, 24 * HOUR)) throw new AppError('محاولات كثيرة، حاول بعد ساعة.', 429);
  const exists = () => new AppError('هذا الرقم له حساب. سجّل الدخول به.', 409, 'PHONE_TAKEN');
  if (await prisma.pharmacyAccount.findUnique({ where: { phone }, select: { id: true } })) throw exists();
  const passwordHash = await bcrypt.hash(password, 10);
  const code = await newCode(c => prisma.pharmacyAccount.findUnique({ where: { code: c }, select: { id: true } }));
  try {
    const a = await prisma.pharmacyAccount.create({ data: { ...data, phone, passwordHash, code, lastSeenAt: new Date() } });
    return { token: sign(a), account: publicAccount(a) };
  } catch (e) {
    if (e?.code === 'P2002') throw exists();
    throw e;
  }
}

export async function login(req) {
  const phone = normalizeMobile(req.body?.phone);
  const wrong = () => new AppError('رقم الهاتف أو كلمة المرور غير صحيحة.', 401);
  if (!limit(`login:${ipOf(req)}`, 100, HOUR)) throw new AppError('محاولات كثيرة، حاول بعد ساعة.', 429);
  const a = phone ? await prisma.pharmacyAccount.findUnique({ where: { phone } }) : null;
  if (!a) throw wrong();
  if (a.lockedUntil && a.lockedUntil > new Date()) throw new AppError('محاولات خاطئة كثيرة. حاول بعد ربع ساعة.', 429);
  if (!await bcrypt.compare(String(req.body?.password ?? ''), a.passwordHash)) {
    const u = await prisma.pharmacyAccount.update({ where: { id: a.id }, data: { failedLogins: { increment: 1 } } });
    if (u.failedLogins >= MAX_FAILS) await prisma.pharmacyAccount.update({ where: { id: a.id }, data: { failedLogins: 0, lockedUntil: new Date(Date.now() + LOCK_MS) } });
    throw wrong();
  }
  if (!a.isActive) throw new AppError('هذا الحساب موقوف. راجع إدارة التطبيق.', 403);
  await prisma.pharmacyAccount.update({ where: { id: a.id }, data: { failedLogins: 0, lockedUntil: null, lastSeenAt: new Date() } });
  return { token: sign(a), account: publicAccount(a) };
}

export async function updateProfile(req) {
  const a = await prisma.pharmacyAccount.update({ where: { id: req.pharmacy.id }, data: profile(req.body ?? {}) });
  return publicAccount(a);
}

export async function changePassword(req) {
  if (!limit(`pw:${req.pharmacy.id}`, 10, HOUR)) throw new AppError('محاولات كثيرة، حاول بعد ساعة.', 429);
  if (!await bcrypt.compare(String(req.body?.current ?? ''), req.pharmacy.passwordHash)) throw new AppError('كلمة المرور الحالية غير صحيحة.', 400);
  return { token: sign(await setPassword(req.pharmacy.id, req.body?.password)) };
}
export async function setPassword(id, raw) {
  const passwordHash = await bcrypt.hash(checkPassword(raw), 10);
  return prisma.pharmacyAccount.update({ where: { id }, data: { passwordHash, tokenVersion: { increment: 1 }, failedLogins: 0, lockedUntil: null } });
}

export async function requirePharmacy(req, res, next) {
  const no = () => res.status(401).json({ error: 'سجّل الدخول من جديد.' });
  let p;
  try { p = jwt.verify(String(req.headers.authorization || '').replace(/^Bearer /, ''), secret()); } catch { return no(); }
  try {
    const a = Number.isInteger(p?.pid) ? await prisma.pharmacyAccount.findUnique({ where: { id: p.pid } }) : null;
    if (!a || !a.isActive || a.tokenVersion !== p.tv) return no();
    if (!a.lastSeenAt || Date.now() - a.lastSeenAt > HOUR) {
      prisma.pharmacyAccount.update({ where: { id: a.id }, data: { lastSeenAt: new Date() } }).catch(() => {});
    }
    req.pharmacy = a;
    next();
  } catch (e) { next(e); }
}
