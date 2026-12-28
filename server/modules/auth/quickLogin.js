// الدخول السريع من شاشة الدخول (لكل المستخدمين منذ 2026-12-27): يكتب اسمه، يختاره من الاقتراحات، يتأكد من
// محافظته وشركته، ثم يدخل — بلا كلمة مرور (أو برمز قصير إن وضعه لنفسه).
//
// الحماية: أول جهاز يدخل يحجز الحساب 24 ساعة (quickLoginDeviceId + quickLoginLockedUntil).
// خلالها لا يستطيع جهاز آخر الدخول السريع لهذا الحساب، والجهاز نفسه يدخل متى شاء ويجدّد
// الحجز. الحجز لا يمنع صاحب الحساب: رمزه أو كلمة مروره تفتحه من أي جهاز وتنقل الحجز إليه،
// والخروج من الجهاز الحاجز يفكّه (releaseQuickLock). الإدارة والمكتب (كل دور خارج QUICK_ROLES) يختارون اسمهم ثم يكتبون كلمة
// المرور — الصفحة عامة، فلا يُفتح حساب إداري بالاسم وحده — وبلا حجز جهاز.
// الدخول العادي بكلمة المرور لا يتأثر. السوبر أدمن يفك الحجز أو يعطّل الميزة لحساب.
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import prisma from '../../lib/prisma.js';
import { logActivity } from '../../lib/activityLogger.js';
import { encryptPassword, decryptPassword } from '../../lib/passwordCrypto.js';

const JWT_SECRET  = process.env.JWT_SECRET  || 'pharma-sales-secret-key-2026';
const JWT_EXPIRES = process.env.JWT_EXPIRES || '365d';

/** أدوار تدخل بالاسم وحده (أو برمز)؛ غيرها يكتب كلمة المرور بعد اختيار اسمه. */
export const QUICK_ROLES = ['scientific_rep', 'commercial_rep', 'team_leader'];
const ROLE_LABELS = {
  scientific_rep: 'مندوب علمي', commercial_rep: 'مندوب تجاري', team_leader: 'تيم ليدر', supervisor: 'مشرف',
  company_manager: 'مدير شركة', product_manager: 'مدير منتج', office_manager: 'مدير مكتب', office_hr: 'موارد بشرية',
  office_employee: 'موظف مكتب', commercial_supervisor: 'مشرف تجاري', commercial_team_leader: 'تيم ليدر تجاري',
  manager: 'مدير', admin: 'مدير النظام',
};
// رقم الهاتف إجباري للدخول (باختيار الاسم، وبكلمة المرور في auth.controller.js): من لا رقم محفوظ له يكتبه مرة واحدة فيُحفظ في User.phone.
const phoneDigits = (v) => String(v ?? '')
  .replace(/[٠-٩]/g, d => d.charCodeAt(0) - 0x660).replace(/[۰-۹]/g, d => d.charCodeAt(0) - 0x6f0)
  .replace(/\D/g, '');
/** موبايل عراقي بأي كتابة (+964 / 00964 / 7… / أرقام عربية) → 07xxxxxxxxx، أو null إن لم يكن صحيحاً. */
export function normalizeMobile(v) {
  const local = phoneDigits(v).replace(/^(00)?964/, '').replace(/^0/, '');
  return /^7\d{9}$/.test(local) ? `0${local}` : null;
}
/** الرقم المحفوظ سابقاً (قد يكون غير عراقي) يكفي إن كان كاملاً — لا نستبدله. */
export const hasPhone = (v) => phoneDigits(v).length >= 10;

export const LOCK_MS = 24 * 60 * 60 * 1000;

// المفتاح العام: الميزة مطفأة للجميع حتى يفعّلها السوبر أدمن. وجود صف بهذا المفتاح في
// migration_flags = مفعّلة (لا نحتاج جدول إعدادات جديداً لقيمة واحدة).
const ENABLED_KEY = 'setting:quick_rep_login_enabled';
let enabledCache = { at: 0, on: false };
export async function isQuickLoginEnabled() {
  if (Date.now() - enabledCache.at < 30_000) return enabledCache.on;
  const row = await prisma.migrationFlag.findUnique({ where: { key: ENABLED_KEY } });
  enabledCache = { at: Date.now(), on: !!row };
  return enabledCache.on;
}
async function setQuickLoginEnabled(on) {
  if (on) await prisma.migrationFlag.upsert({ where: { key: ENABLED_KEY }, update: {}, create: { key: ENABLED_KEY } });
  else await prisma.migrationFlag.deleteMany({ where: { key: ENABLED_KEY } });
  enabledCache = { at: Date.now(), on: !!on };
}
const OFF_MSG = 'هذه الطريقة غير مفعّلة حالياً — استخدم اسم المستخدم وكلمة المرور.';

/** GET /api/auth/quick/enabled  (عام) — هل يظهر الزر في شاشة الدخول */
export async function quickEnabled(_req, res) {
  try { res.json({ success: true, enabled: await isQuickLoginEnabled() }); }
  catch { res.json({ success: true, enabled: false }); }
}

/** GET|PUT /api/sa/users/quick-login-setting  { enabled }  (سوبر أدمن) */
export async function saQuickLoginSetting(req, res) {
  try {
    if (req.method === 'PUT') await setQuickLoginEnabled(!!req.body?.enabled);
    res.json({ success: true, enabled: await isQuickLoginEnabled() });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
}

const norm = (s) => String(s || '')
  .replace(/[ً-ٰٟـ]/g, '')   // تشكيل + تطويل
  .replace(/[أإآٱ]/g, 'ا').replace(/ة/g, 'ه').replace(/ى/g, 'ي')
  .replace(/\s+/g, ' ').trim().toLowerCase();

// ── قائمة المستخدمين (تُخزَّن دقيقة — البحث يُستدعى مع كل حرف) ─────────────
let cache = { at: 0, rows: [] };
async function loadReps() {
  if (Date.now() - cache.at < 60_000) return cache.rows;
  const users = await prisma.user.findMany({
    where: { isActive: true, quickLoginDisabled: false },
    select: {
      id: true, username: true, displayName: true, role: true, phone: true,
      quickLoginDeviceId: true, quickLoginLockedUntil: true, quickLoginPinHash: true,
      linkedRep: { select: { name: true, repKind: true } },
      office: { select: { name: true } },
      provinceAssignments: { select: { province: { select: { name: true } } } },
      // مندوب بغداد مثلاً تُعيَّن له مناطق لا محافظة — نشتقّ المحافظة من مناطقه
      areaAssignments: { select: { area: { select: { province: { select: { name: true } } } } } },
      companyAssignments: { select: { isPrimary: true, company: { select: { name: true } } } },
    },
  });
  const rows = users.map(u => {
    const name = u.displayName || u.linkedRep?.name || u.username;
    return {
      id: u.id,
      name,
      key: norm(`${name} ${u.linkedRep?.name || ''}`),
      kind: u.role === 'scientific_rep' && u.linkedRep?.repKind === 'pharmacy' ? 'مسوّق' : (ROLE_LABELS[u.role] ?? 'مستخدم'),
      needPassword: !QUICK_ROLES.includes(u.role),
      office: u.office?.name || null,
      provinces: [...new Set([
        ...u.provinceAssignments.map(p => p.province.name),
        ...u.areaAssignments.map(a => a.area.province?.name).filter(Boolean),
      ])],
      // الشركة الرئيسية فقط؛ إن لم تُعلَّم رئيسية وله شركة واحدة فهي هي
      companies: (() => {
        const prim = u.companyAssignments.find(c => c.isPrimary);
        if (prim) return [prim.company.name];
        return u.companyAssignments.length === 1 ? [u.companyAssignments[0].company.name] : [];
      })(),
      deviceId: u.quickLoginDeviceId,
      lockedUntil: u.quickLoginLockedUntil,
      hasPin: !!u.quickLoginPinHash,
      needPhone: !hasPhone(u.phone),
    };
  });
  cache = { at: Date.now(), rows };
  return rows;
}
export function invalidateQuickLoginCache() { cache.at = 0; }

const lockedForOther = (lockedUntil, holder, deviceId) =>
  !!lockedUntil && new Date(lockedUntil).getTime() > Date.now() && holder && holder !== deviceId;

// تثبيت التطبيق على الآيفون: الأيقونة لها تخزين منفصل عن سفاري فتأتي بمعرّف جهاز جديد
// على الهاتف نفسه. صاحب الجلسة يفتح دليل التنزيل ⇒ دخول واحد من جهاز جديد خلال ساعة.
const handoffs = new Map(); // userId → حتى متى
const handoffOpen = (id) => (handoffs.get(id) || 0) > Date.now();
/** POST /api/auth/quick/handoff  (يتطلب توكن) */
export function quickHandoff(req, res) {
  handoffs.set(req.user.id, Date.now() + 60 * 60_000);
  res.json({ success: true });
}

/** GET /api/auth/quick/search?q=…  (عام — بلا توكن) */
export async function quickSearch(req, res) {
  try {
    const q = norm(req.query.q);
    const deviceId = String(req.get('x-device-id') || '');
    if (!(await isQuickLoginEnabled())) return res.status(403).json({ error: OFF_MSG, data: [] });
    if (q.length < 2) return res.json({ success: true, data: [] });
    const words = q.split(' ');
    const rows = (await loadReps())
      .filter(r => words.every(w => r.key.includes(w)))
      .sort((a, b) => Number(b.key.startsWith(words[0])) - Number(a.key.startsWith(words[0])) || a.name.localeCompare(b.name, 'ar'))
      .slice(0, 10)
      .map(r => (r.needPassword ? {
        id: r.id, name: r.name, kind: r.kind, office: r.office, provinces: r.provinces, companies: r.companies,
        needPhone: r.needPhone, needPassword: true, hasPin: false, locked: false, lockedUntil: null, mine: false,
      } : {
        id: r.id, name: r.name, kind: r.kind, office: r.office,
        provinces: r.provinces, companies: r.companies, needPhone: r.needPhone, needPassword: false, hasPin: r.hasPin,
        locked: !handoffOpen(r.id) && lockedForOther(r.lockedUntil, r.deviceId, deviceId),
        lockedUntil: !handoffOpen(r.id) && lockedForOther(r.lockedUntil, r.deviceId, deviceId) ? r.lockedUntil : null,
        mine: !!r.deviceId && r.deviceId === deviceId,
      }));
    res.json({ success: true, data: rows });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
}

// محاولات خاطئة (رمز أو كلمة مرور): 5 لكل حساب ثم انتظار 15 دقيقة
const pinFails = new Map();
const tooManyFails = (id) => { const f = pinFails.get(id); return !!f && f.count >= 5 && Date.now() < f.until; };
function countFail(id) {
  const f = pinFails.get(id);
  pinFails.set(id, { count: (f && Date.now() < f.until ? f.count : 0) + 1, until: Date.now() + 15 * 60_000 });
}

const publicUser = (user) => ({
  id: user.id, username: user.username, role: user.role, linkedRepId: user.linkedRepId ?? null,
  displayName: user.displayName ?? null, permissions: user.permissions ?? null, repKind: user.linkedRep?.repKind ?? null,
});

/** POST /api/auth/quick/resume  { deviceId }  (توكن الحساب المحفوظ على هذا الهاتف)
 *  دخول بضغطة من «الحسابات المحفوظة» بعد الخروج، بلا رمز. الإدارة تكتب كلمة المرور دائماً. */
export async function quickResume(req, res) {
  try {
    const deviceId = String(req.body?.deviceId || '').slice(0, 80);
    if (!(await isQuickLoginEnabled())) return res.status(403).json({ error: OFF_MSG });
    if (deviceId.length < 8) return res.status(400).json({ error: 'طلب غير صالح.' });
    const user = await prisma.user.findUnique({ where: { id: req.user.id }, include: { linkedRep: { select: { repKind: true } } } });
    if (!user || !user.isActive || user.quickLoginDisabled || !QUICK_ROLES.includes(user.role)) {
      return res.status(403).json({ error: 'ادخل باسم المستخدم وكلمة المرور.' });
    }
    if (!hasPhone(user.phone)) return res.status(400).json({ error: 'رقم هاتفك غير محفوظ. ادخل مرة واحدة باختيار اسمك أو بكلمة المرور لإضافته.' });
    await prisma.user.update({
      where: { id: user.id },
      data: { quickLoginDeviceId: deviceId, quickLoginLockedUntil: new Date(Date.now() + LOCK_MS) },
    });
    invalidateQuickLoginCache();
    const token = jwt.sign({ id: user.id, username: user.username, role: user.role }, JWT_SECRET, { expiresIn: JWT_EXPIRES });
    res.json({ success: true, token, user: publicUser(user) });
    logActivity({ userId: user.id, action: 'login', module: 'auth', details: `دخول سريع من حساب محفوظ — ${user.username}`, req });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
}

/** عند الخروج: الجهاز الذي يحجز الحساب يفكّه، فلا يبقى مغلقاً على صاحبه من جهاز آخر. */
export async function releaseQuickLock(userId, deviceId) {
  if (typeof deviceId !== 'string' || !deviceId) return;
  await prisma.user.updateMany({
    where: { id: userId, quickLoginDeviceId: deviceId.slice(0, 80) },
    data: { quickLoginLockedUntil: null },
  });
  invalidateQuickLoginCache();
}

/** POST /api/auth/quick/login  { userId, deviceId, pin?, password?, phone? } */
export async function quickLogin(req, res) {
  try {
    const userId = parseInt(req.body?.userId);
    const deviceId = String(req.body?.deviceId || '').slice(0, 80);
    const pin = req.body?.pin != null ? String(req.body.pin) : '';
    if (!(await isQuickLoginEnabled())) return res.status(403).json({ error: OFF_MSG });
    if (!userId || deviceId.length < 8) return res.status(400).json({ error: 'طلب غير صالح.' });

    const user = await prisma.user.findUnique({
      where: { id: userId },
      include: { linkedRep: { select: { repKind: true } } },
    });
    if (!user || !user.isActive || user.quickLoginDisabled) {
      return res.status(403).json({ error: 'هذا الحساب لا يدخل بهذه الطريقة — استخدم اسم المستخدم وكلمة المرور.' });
    }

    const byPassword = !QUICK_ROLES.includes(user.role);
    if (byPassword) {
      if (tooManyFails(user.id)) return res.status(429).json({ error: 'محاولات كثيرة خاطئة — انتظر 15 دقيقة.' });
      const password = typeof req.body?.password === 'string' ? req.body.password : '';
      if (!password) return res.status(401).json({ error: 'أدخل كلمة المرور.', needPassword: true });
      if (!(await bcrypt.compare(password, user.passwordHash))) {
        countFail(user.id);
        return res.status(401).json({ error: 'كلمة المرور غير صحيحة.', needPassword: true });
      }
      pinFails.delete(user.id);
    }

    const newDevice = !byPassword && lockedForOther(user.quickLoginLockedUntil, user.quickLoginDeviceId, deviceId);
    let ownerProven = false; // أثبت أنه صاحب الحساب المحجوز برمزه أو كلمة مروره
    if (newDevice && !handoffOpen(user.id) && pin) {
      if (tooManyFails(user.id)) return res.status(429).json({ error: 'محاولات كثيرة خاطئة — انتظر 15 دقيقة.' });
      ownerProven = (!!user.quickLoginPinHash && await bcrypt.compare(pin, user.quickLoginPinHash))
        || await bcrypt.compare(pin, user.passwordHash);
      if (!ownerProven) {
        countFail(user.id);
        return res.status(401).json({ error: 'الرمز أو كلمة المرور غير صحيحة.', locked: true });
      }
      pinFails.delete(user.id);
    }
    if (newDevice && !handoffOpen(user.id) && !ownerProven) {
      const hrs = Math.ceil((new Date(user.quickLoginLockedUntil).getTime() - Date.now()) / 3_600_000);
      logActivity({ userId: user.id, action: 'quick_login_blocked', module: 'auth', details: `محاولة دخول سريع من جهاز آخر وهو محجوز`, req });
      return res.status(423).json({
        error: `هذا الحساب مستخدم على جهاز آخر. اكتب رمزك السري أو كلمة مرورك للدخول، أو انتظر حوالي ${hrs} ساعة.`,
        locked: true,
        lockedUntil: user.quickLoginLockedUntil,
      });
    }

    if (!byPassword && !ownerProven && user.quickLoginPinHash) {
      if (tooManyFails(user.id)) {
        return res.status(429).json({ error: 'محاولات كثيرة خاطئة — انتظر 15 دقيقة.' });
      }
      if (!pin) return res.status(401).json({ error: 'أدخل رمزك السري.', needPin: true });
      if (!(await bcrypt.compare(pin, user.quickLoginPinHash))) {
        countFail(user.id);
        return res.status(401).json({ error: 'الرمز غير صحيح.', needPin: true });
      }
      pinFails.delete(user.id);
    }

    // بعد التحقق من الرمز/كلمة المرور فقط، وقبل حجز الجهاز
    const data = {};
    if (!hasPhone(user.phone)) {
      const phone = normalizeMobile(req.body?.phone);
      if (!phone) {
        return res.status(400).json({
          error: req.body?.phone ? 'رقم الهاتف غير صحيح — اكتبه هكذا: 07xxxxxxxxx' : 'أدخل رقم هاتفك للدخول.',
          needPhone: true,
        });
      }
      data.phone = phone;
    }
    if (!byPassword) {
      data.quickLoginDeviceId = deviceId;
      data.quickLoginLockedUntil = new Date(Date.now() + LOCK_MS);
      // رمز وُضع قبل حفظ النسخة المقروءة: نحفظها الآن ليراه السوبر أدمن
      if (!ownerProven && user.quickLoginPinHash && !user.quickLoginPinEncrypted) data.quickLoginPinEncrypted = encryptPassword(pin);
    }
    if (Object.keys(data).length) {
      await prisma.user.update({ where: { id: user.id }, data });
      if (newDevice) handoffs.delete(user.id); // دخول واحد فقط
      invalidateQuickLoginCache();
    }

    const token = jwt.sign({ id: user.id, username: user.username, role: user.role }, JWT_SECRET, { expiresIn: JWT_EXPIRES });
    res.json({
      success: true,
      token,
      hasPin: byPassword || !!user.quickLoginPinHash, // true = لا يُعرض اقتراح وضع رمز
      user: publicUser(user),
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
    if (pin && !/^\d{6,10}$/.test(pin)) return res.status(400).json({ error: 'الرمز من 6 إلى 10 أرقام.' });
    await prisma.user.update({
      where: { id: req.user.id },
      data: { quickLoginPinHash: pin ? await bcrypt.hash(pin, 10) : null, quickLoginPinEncrypted: pin ? encryptPassword(pin) : null },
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
    if (req.body?.clearPin) { data.quickLoginPinHash = null; data.quickLoginPinEncrypted = null; }
    if (req.body?.setPin != null) {
      const pin = String(req.body.setPin).trim();
      if (!/^\d{6,10}$/.test(pin)) return res.status(400).json({ error: 'الرمز من 6 إلى 10 أرقام.' });
      data.quickLoginPinHash = await bcrypt.hash(pin, 10);
      data.quickLoginPinEncrypted = encryptPassword(pin);
      pinFails.delete(id);
    }
    if (typeof req.body?.disabled === 'boolean') data.quickLoginDisabled = req.body.disabled;
    await prisma.user.update({ where: { id }, data });
    invalidateQuickLoginCache();
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
}

/** GET /api/sa/users/:id/quick-pin  (سوبر أدمن) — يعرض رمز المندوب السري */
export async function saGetQuickPin(req, res) {
  try {
    const u = await prisma.user.findUnique({ where: { id: parseInt(req.params.id) }, select: { quickLoginPinHash: true, quickLoginPinEncrypted: true } });
    if (!u?.quickLoginPinHash) return res.status(404).json({ error: 'لا يوجد رمز لهذا المندوب.' });
    const pin = decryptPassword(u.quickLoginPinEncrypted);
    // رمز وُضع قبل حفظ النسخة المقروءة — لا يمكن عرضه، يُعاد تعيينه فقط
    if (pin === null) return res.status(404).json({ error: 'هذا الرمز وُضع قبل تفعيل العرض — عيّن له رمزاً جديداً لتتمكن من رؤيته.' });
    res.json({ success: true, pin });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
}
