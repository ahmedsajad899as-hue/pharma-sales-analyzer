// الدخول السريع للمندوب من شاشة الدخول: يكتب اسمه، يختاره من الاقتراحات، يتأكد من
// محافظته وشركته، ثم يدخل — بلا كلمة مرور (أو برمز قصير إن وضعه لنفسه).
//
// الحماية: أول جهاز يدخل يحجز الحساب 24 ساعة (quickLoginDeviceId + quickLoginLockedUntil).
// خلالها لا يستطيع جهاز آخر الدخول السريع لهذا الحساب، والجهاز نفسه يدخل متى شاء ويجدّد
// الحجز. الدخول العادي بكلمة المرور لا يتأثر. السوبر أدمن يفك الحجز أو يعطّل الميزة لحساب.
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import prisma from '../../lib/prisma.js';
import { logActivity } from '../../lib/activityLogger.js';

const JWT_SECRET  = process.env.JWT_SECRET  || 'pharma-sales-secret-key-2026';
const JWT_EXPIRES = process.env.JWT_EXPIRES || '365d';

export const QUICK_ROLES = ['scientific_rep', 'commercial_rep'];
export const LOCK_MS = 24 * 60 * 60 * 1000;

const norm = (s) => String(s || '')
  .replace(/[ً-ٰٟـ]/g, '')   // تشكيل + تطويل
  .replace(/[أإآٱ]/g, 'ا').replace(/ة/g, 'ه').replace(/ى/g, 'ي')
  .replace(/\s+/g, ' ').trim().toLowerCase();

// ── قائمة المندوبين (تُخزَّن دقيقة — البحث يُستدعى مع كل حرف) ─────────────
let cache = { at: 0, rows: [] };
async function loadReps() {
  if (Date.now() - cache.at < 60_000) return cache.rows;
  const users = await prisma.user.findMany({
    where: { isActive: true, role: { in: QUICK_ROLES }, quickLoginDisabled: false },
    select: {
      id: true, username: true, displayName: true, role: true,
      quickLoginDeviceId: true, quickLoginLockedUntil: true, quickLoginPinHash: true,
      linkedRep: { select: { name: true, repKind: true } },
      office: { select: { name: true } },
      provinceAssignments: { select: { province: { select: { name: true } } } },
      companyAssignments: { select: { isPrimary: true, company: { select: { name: true } } } },
    },
  });
  const rows = users.map(u => {
    const name = u.displayName || u.linkedRep?.name || u.username;
    return {
      id: u.id,
      name,
      key: norm(`${name} ${u.linkedRep?.name || ''}`),
      kind: u.linkedRep?.repKind === 'pharmacy' ? 'مسوّق' : (u.role === 'commercial_rep' ? 'مندوب تجاري' : 'مندوب علمي'),
      office: u.office?.name || null,
      provinces: u.provinceAssignments.map(p => p.province.name),
      companies: [...u.companyAssignments].sort((a, b) => Number(b.isPrimary) - Number(a.isPrimary)).map(c => c.company.name),
      deviceId: u.quickLoginDeviceId,
      lockedUntil: u.quickLoginLockedUntil,
      hasPin: !!u.quickLoginPinHash,
    };
  });
  cache = { at: Date.now(), rows };
  return rows;
}
export function invalidateQuickLoginCache() { cache.at = 0; }

const lockedForOther = (lockedUntil, holder, deviceId) =>
  !!lockedUntil && new Date(lockedUntil).getTime() > Date.now() && holder && holder !== deviceId;

/** GET /api/auth/quick/search?q=…  (عام — بلا توكن) */
export async function quickSearch(req, res) {
  try {
    const q = norm(req.query.q);
    const deviceId = String(req.get('x-device-id') || '');
    if (q.length < 2) return res.json({ success: true, data: [] });
    const words = q.split(' ');
    const rows = (await loadReps())
      .filter(r => words.every(w => r.key.includes(w)))
      .sort((a, b) => Number(b.key.startsWith(words[0])) - Number(a.key.startsWith(words[0])) || a.name.localeCompare(b.name, 'ar'))
      .slice(0, 10)
      .map(r => ({
        id: r.id, name: r.name, kind: r.kind, office: r.office,
        provinces: r.provinces, companies: r.companies, hasPin: r.hasPin,
        locked: lockedForOther(r.lockedUntil, r.deviceId, deviceId),
        lockedUntil: lockedForOther(r.lockedUntil, r.deviceId, deviceId) ? r.lockedUntil : null,
        mine: !!r.deviceId && r.deviceId === deviceId,
      }));
    res.json({ success: true, data: rows });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
}

// محاولات رمز خاطئة: 5 لكل حساب ثم انتظار 15 دقيقة
const pinFails = new Map();

/** POST /api/auth/quick/login  { userId, deviceId, pin? } */
export async function quickLogin(req, res) {
  try {
    const userId = parseInt(req.body?.userId);
    const deviceId = String(req.body?.deviceId || '').slice(0, 80);
    const pin = req.body?.pin != null ? String(req.body.pin) : '';
    if (!userId || deviceId.length < 8) return res.status(400).json({ error: 'طلب غير صالح.' });

    const user = await prisma.user.findUnique({
      where: { id: userId },
      include: { linkedRep: { select: { repKind: true } } },
    });
    if (!user || !user.isActive || !QUICK_ROLES.includes(user.role) || user.quickLoginDisabled) {
      return res.status(403).json({ error: 'هذا الحساب لا يدخل بهذه الطريقة — استخدم اسم المستخدم وكلمة المرور.' });
    }

    if (lockedForOther(user.quickLoginLockedUntil, user.quickLoginDeviceId, deviceId)) {
      const hrs = Math.ceil((new Date(user.quickLoginLockedUntil).getTime() - Date.now()) / 3_600_000);
      logActivity({ userId: user.id, action: 'quick_login_blocked', module: 'auth', details: `محاولة دخول سريع من جهاز آخر وهو محجوز`, req });
      return res.status(423).json({
        error: `هذا الحساب مستخدم على جهاز آخر. يُفتح بعد حوالي ${hrs} ساعة، أو اطلب من الإدارة فكّ القفل.`,
        lockedUntil: user.quickLoginLockedUntil,
      });
    }

    if (user.quickLoginPinHash) {
      const f = pinFails.get(user.id);
      if (f && f.count >= 5 && Date.now() < f.until) {
        return res.status(429).json({ error: 'محاولات كثيرة خاطئة — انتظر 15 دقيقة.' });
      }
      if (!pin) return res.status(401).json({ error: 'أدخل رمزك السري.', needPin: true });
      if (!(await bcrypt.compare(pin, user.quickLoginPinHash))) {
        const n = (f && Date.now() < f.until ? f.count : 0) + 1;
        pinFails.set(user.id, { count: n, until: Date.now() + 15 * 60_000 });
        return res.status(401).json({ error: 'الرمز غير صحيح.', needPin: true });
      }
      pinFails.delete(user.id);
    }

    await prisma.user.update({
      where: { id: user.id },
      data: { quickLoginDeviceId: deviceId, quickLoginLockedUntil: new Date(Date.now() + LOCK_MS) },
    });
    invalidateQuickLoginCache();

    const token = jwt.sign({ id: user.id, username: user.username, role: user.role }, JWT_SECRET, { expiresIn: JWT_EXPIRES });
    res.json({
      success: true,
      token,
      hasPin: !!user.quickLoginPinHash,
      user: { id: user.id, username: user.username, role: user.role, linkedRepId: user.linkedRepId ?? null, displayName: user.displayName ?? null, permissions: user.permissions ?? null, repKind: user.linkedRep?.repKind ?? null },
    });
    logActivity({ userId: user.id, action: 'login', module: 'auth', details: `دخول سريع باختيار الاسم — ${user.username}`, req });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
}

/** POST /api/auth/quick/pin  { pin }  (يتطلب توكن) — pin فارغ = إزالة الرمز */
export async function setQuickPin(req, res) {
  try {
    const pin = String(req.body?.pin ?? '').trim();
    if (pin && !/^\d{4,6}$/.test(pin)) return res.status(400).json({ error: 'الرمز 4 إلى 6 أرقام.' });
    await prisma.user.update({
      where: { id: req.user.id },
      data: { quickLoginPinHash: pin ? await bcrypt.hash(pin, 10) : null },
    });
    invalidateQuickLoginCache();
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
}

/** PUT /api/sa/users/:id/quick-login  { unlock?, clearPin?, disabled? }  (سوبر أدمن) */
export async function saQuickLogin(req, res) {
  try {
    const id = parseInt(req.params.id);
    const data = {};
    if (req.body?.unlock) { data.quickLoginDeviceId = null; data.quickLoginLockedUntil = null; }
    if (req.body?.clearPin) data.quickLoginPinHash = null;
    if (typeof req.body?.disabled === 'boolean') data.quickLoginDisabled = req.body.disabled;
    await prisma.user.update({ where: { id }, data });
    invalidateQuickLoginCache();
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
}
