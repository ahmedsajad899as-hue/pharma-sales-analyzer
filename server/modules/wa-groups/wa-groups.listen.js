// ════════════════════════════════════════════════════════════════════════════
// wa-groups.listen.js — كروبات المندوبين بقراءة صامتة عبر «رقم الكروبات».
//
// نوعا الكروبات على هذا الرقم:
//  • كروب مذخر (OrderWarehouse.groupJid) — يرسل له النظام الطلبيات ويقرأ ردوده
//    (dispatch.inbound.js).
//  • كروب مندوبين (WaGroupLink) — هنا: كل طلبية/فاتورة يكتبها المندوبون تمرّ بنفس
//    مسار بوت تلكرام (bot-order-flow ← طابور المراجعة ← ملف اللكوديشن) **بلا أي
//    رسالة خارجة**: transport.sendText لا يفعل شيئاً. الرقم يقرأ فقط ⇒ أقل خطر حظر.
//
// المصدر 'wa_group' بلا notifier مسجّل ⇒ إشعارات المذاخر لا تعود للكروب أيضاً.
// سجلّ على القرص (كتلكرام) — إعادة تشغيل أثناء قراءة صورة لا تُضيّعها.
// ════════════════════════════════════════════════════════════════════════════

import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import { fileURLToPath } from 'url';
import prisma from '../../lib/prisma.js';
import { normalizeWaId } from '../../lib/waId.js';
import { handleIncomingOrderMessage } from '../orders/bot-order-flow.js';
import { deleteSavedOrdersOfMessage } from '../../lib/revokedSavedOrders.js';
import { countPendingOrders, MAX_PENDING_SILENT_PER_USER, findPendingByMessage, dropSupersededPending } from '../orders/orders.service.js';
import { retryable, shouldDeferForFullQueue, QUEUE_FULL_CODE } from './listen-retry.js';
import { effectiveImageMode } from '../orders/order-extract.js';
import { senderAliasFor } from './sender-names.js';

export const LISTEN_SOURCE = 'wa_group';

// ─── ربط الكروب (تخزين مؤقت قصير — كل رسالة كروب تسأل) ─────────────────────

const CACHE_TTL_MS = 60 * 1000;
const linkCache = new Map(); // jid → { link|null, ts }
export const invalidateListenCache = () => linkCache.clear();

export async function listenLinkFor(jid) {
  const key = String(jid || '');
  if (!key) return null;
  const hit = linkCache.get(key);
  if (hit && Date.now() - hit.ts < CACHE_TTL_MS) return hit.link;
  const link = await prisma.waGroupLink.findUnique({ where: { jid: key } });
  const v = link?.isActive ? link : null;
  linkCache.set(key, { link: v, ts: Date.now() });
  return v;
}

// ─── المرسِل ─────────────────────────────────────────────────────────────────

/** رقم المرسل إن وصل بصيغة الهاتف (participantAlt)؛ صيغة LID لا تكشف الرقم. */
function senderPhone(m) {
  const s = String(m.sender || '');
  return s.endsWith('@s.whatsapp.net') ? s.split('@')[0].split(':')[0] : null;
}

/**
 * مفتاح ثابت للمرسل لفلتر «الأشخاص المحلَّلون»: رقم دولي موحَّد إن ظهر الهاتف،
 * وإلا «lid:…» (واتساب يخفي الرقم في بعض الكروبات). null = مرسل مجهول.
 */
export function senderKey(sender) {
  const s = String(sender || '');
  const [userPart, domain = ''] = s.split('@');
  const id = (userPart || '').split(':')[0];
  if (!id) return null;
  if (domain === 'lid') return `lid:${id}`;
  return normalizeWaId(id) || null;
}

/** null/فارغ = كل الأعضاء؛ غير ذلك = فقط المفاتيح المختارة. */
export function senderAllowed(link, key) {
  const list = Array.isArray(link?.allowedSenders) ? link.allowedSenders : [];
  if (!list.length) return true;
  return Boolean(key) && list.includes(key);
}

const KNOWN_SENDERS_MAX = 150;
/** يحدّث قائمة «من كتب في الكروب» (للاختيار بالواجهة) — يُدمج مع تحديث العدّادات. */
function nextKnownSenders(prev, key, name) {
  if (!key) return null;
  const map = prev && typeof prev === 'object' && !Array.isArray(prev) ? { ...prev } : {};
  const old = map[key] || {};
  map[key] = { name: (name && String(name).slice(0, 80)) || old.name || null, count: (old.count || 0) + 1, lastAt: new Date().toISOString() };
  const keys = Object.keys(map);
  if (keys.length > KNOWN_SENDERS_MAX) {
    keys.sort((a, b) => String(map[a].lastAt).localeCompare(String(map[b].lastAt)));
    for (const k of keys.slice(0, keys.length - KNOWN_SENDERS_MAX)) delete map[k];
  }
  return map;
}

/** رقم المرسل مربوط بحساب مندوب علمي في «روابط واتساب» ⇒ اسمه للصفوف غير المحسومة. */
async function resolveSenderRep(_chatId, phone) {
  const waId = normalizeWaId(phone);
  if (!waId) return null;
  const link = await prisma.whatsAppChatLink.findUnique({ where: { waId }, select: { userId: true, isActive: true } });
  if (!link?.isActive) return null;
  const u = await prisma.user.findUnique({ where: { id: link.userId }, select: { displayName: true, username: true, isActive: true, role: true } });
  if (!u?.isActive || u.role !== 'scientific_rep') return null;
  return { id: link.userId, name: u.displayName?.trim() || u.username };
}

// ─── السجلّ على القرص ────────────────────────────────────────────────────────

const INBOX_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..', 'uploads', 'wa-group-inbox');
// مدخل السجلّ: { at, m, boots, attempts, retry?: { nextAt, lastError } }
//  • بلا retry = قيد المعالجة الآن (أو قطعته إعادة تشغيل ⇒ يُستأنف عند الإقلاع، boots حارس الحلقة).
//  • مع retry = فشلت قراءته (رصيد الذكاء نفد، انقطاع…) ⇒ مؤقّت يعيده بتباعد متزايد حتى
//    ينجح أو يمضي RETRY_MAX_AGE_MS. الكروب صامت فلا أحد يُبلَّغ بالفشل — بدون هذا تضيع الفاتورة.
const INBOX_MAX_BOOTS = 3;
const RETRY_MAX_AGE_MS = 48 * 60 * 60 * 1000;
const RETRY_DELAYS_MIN = [5, 15, 30, 60, 120, 240, 480]; // ثم كل 8 س
const RETRY_MAX_ATTEMPTS = 10; // ≈ 40 ساعة — صورة تُفشل القراءة دائماً لا تستنزف الرصيد
const RETRY_TICK_MS = 5 * 60 * 1000;
const inboxFile = (key) => path.join(INBOX_DIR, `${String(key).replace(/[^\w-]/g, '_')}.json`);

function journalWrite(key, entry) {
  try {
    fs.mkdirSync(INBOX_DIR, { recursive: true });
    fs.writeFileSync(inboxFile(key), JSON.stringify(entry));
  } catch (e) {
    console.error('[wa-groups] تعذّر حفظ الرسالة في السجلّ:', e?.message);
  }
}
const journalDone = (key) => fs.promises.unlink(inboxFile(key)).catch(() => {});

function readJournal() {
  let files = [];
  try { files = fs.readdirSync(INBOX_DIR).filter(f => f.endsWith('.json')); } catch { return []; }
  const out = [];
  for (const f of files) {
    try { out.push({ key: f.slice(0, -5), entry: JSON.parse(fs.readFileSync(path.join(INBOX_DIR, f), 'utf8')) }); }
    catch { fs.promises.unlink(path.join(INBOX_DIR, f)).catch(() => {}); }
  }
  return out;
}

/** للوحة الماستر: رسائل فشلت قراءتها وتنتظر الإعادة، لكل كروب. */
export function listRetryingByJid() {
  const out = {};
  for (const { entry } of readJournal()) {
    if (!entry.retry || !entry.m?.jid) continue;
    const r = (out[entry.m.jid] ||= { count: 0, nextAt: null, lastError: null, queueFull: false });
    r.count++;
    if (!r.nextAt || entry.retry.nextAt < r.nextAt) r.nextAt = entry.retry.nextAt;
    r.lastError = entry.retry.lastError;
    r.queueFull = entry.retry.code === QUEUE_FULL_CODE;
  }
  return out;
}

// ─── الرسائل التي صارت طلبيات (لتعديلها لاحقاً) ─────────────────────────────
// تعديل رسالة صارت طلبية ثم حُفظت أو أُلغيت (فلم تعد في الطابور) لا يُقرأ من جديد — وإلا
// عادت طلبية محفوظة للطابور مكرّرة. على القرص لأن التعديل قد يأتي بعد إعادة تشغيل.
const QUEUED_FILE = path.join(INBOX_DIR, '..', 'wa-group-queued.json');
const QUEUED_TTL_MS = 7 * 24 * 60 * 60 * 1000;
let queuedIds = null; // { msgId: at }
function loadQueued() {
  if (queuedIds) return queuedIds;
  try { queuedIds = JSON.parse(fs.readFileSync(QUEUED_FILE, 'utf8')) || {}; } catch { queuedIds = {}; }
  return queuedIds;
}
function markQueued(msgId) {
  if (!msgId) return;
  const ids = loadQueued();
  const now = Date.now();
  ids[msgId] = now;
  for (const [k, at] of Object.entries(ids)) if (now - at > QUEUED_TTL_MS) delete ids[k];
  try {
    fs.mkdirSync(path.dirname(QUEUED_FILE), { recursive: true });
    fs.writeFileSync(QUEUED_FILE, JSON.stringify(ids));
  } catch (e) { console.error('[wa-groups] حفظ سجلّ الطلبيات:', e?.message); }
}
const wasQueued = (msgId) => Boolean(msgId && loadQueued()[msgId]);

// ─── رسائل حذفها المندوب «للجميع» ────────────────────────────────────────────
// (طلب 2026-12-27: زمزم، كربلاء) الطلبية غير المؤكدة تُحذف كأنها لم تكن. والمحفوظة في اللكوديشن
// تُمسح تلقائياً وتُسترجع من «المحسومة» (قرار 2027-01-01، lib/revokedSavedOrders.js).
// على القرص: الحذف قد يسبق قراءة الرسالة (صورة تنتظر الإعادة)، أو يصل والمراجِع يحفظها الآن
// (open) فيُعاد مع المؤقّت: إن فشل الحفظ حُذفت، وإن نجح فلم تعد معلَّقة أصلاً.
const REVOKED_FILE = path.join(INBOX_DIR, '..', 'wa-group-revoked.json');
let revokedIds = null; // { msgId: { at, jid, open } }
function loadRevoked() {
  if (revokedIds) return revokedIds;
  try { revokedIds = JSON.parse(fs.readFileSync(REVOKED_FILE, 'utf8')) || {}; } catch { revokedIds = {}; }
  return revokedIds;
}
function saveRevoked() {
  const ids = loadRevoked();
  for (const [k, v] of Object.entries(ids)) if (Date.now() - v.at > QUEUED_TTL_MS) delete ids[k];
  try {
    fs.mkdirSync(path.dirname(REVOKED_FILE), { recursive: true });
    fs.writeFileSync(REVOKED_FILE, JSON.stringify(ids));
  } catch (e) { console.error('[wa-groups] حفظ سجلّ الرسائل المحذوفة:', e?.message); }
}
const wasRevoked = (msgId) => Boolean(msgId && loadRevoked()[msgId]);

/** يحذف طلبيات الرسالة: غير المؤكدة (كل أجزائها عند المدراء) والمحفوظة في اللكوديشن. */
async function dropRevoked(jid, msgId, name = null) {
  const list = await findPendingByMessage(jid, msgId);
  const n = await dropSupersededPending(list);
  if (n) console.log(`[orders] المندوب حذف رسالته في ${name || jid}: أُلغيت ${n} طلبية غير مؤكدة (${list.map(p => `#${p.id}`).join('، ')})`);
  let failed = false;
  try {
    const s = await deleteSavedOrdersOfMessage(msgId);
    if (s.removed || s.kept) console.log(`[orders] المندوب حذف رسالته في ${name || jid}: مُسح ${s.removed} صف محفوظ (${s.orders.map(id => `#${id}`).join('، ')})${s.kept ? `، وبقي ${s.kept} لأن طلبية أخرى مُسحت مقابله` : ''}`);
  } catch (e) { failed = true; console.error('[wa-groups] مسح المحفوظ لرسالة محذوفة:', e?.message); }
  const entry = loadRevoked()[msgId];
  const open = failed || n < list.length;
  if (entry && entry.open !== open) { entry.open = open; saveRevoked(); }
}

async function handleRevoked(m, link) {
  loadRevoked()[m.revokeOf] = { at: Date.now(), jid: link.jid, open: true };
  saveRevoked();
  // قراءة فشلت وتنتظر الإعادة (أو تعديلها) لا تعود طلبيةً لاحقاً
  for (const { key, entry } of readJournal()) {
    if (entry.m?.jid === link.jid && (entry.m.editOf || entry.m.msgId) === m.revokeOf) await journalDone(key);
  }
  await dropRevoked(link.jid, m.revokeOf, link.name);
}

export async function sweepRevoked() {
  for (const [id, v] of Object.entries(loadRevoked())) {
    if (v.open) await dropRevoked(v.jid, id).catch(e => console.error('[wa-groups] طلبية رسالة محذوفة:', e?.message));
  }
}

// ─── العدّادات (تشخيص فقط — فشلها لا يمسّ المعالجة) ─────────────────────────

const bumpCounters = (jid, data) =>
  prisma.waGroupLink.update({ where: { jid }, data }).catch(e => console.error('[wa-groups] عدّاد:', e?.message));

// ─── المعالجة ────────────────────────────────────────────────────────────────

/** @returns {Promise<{ failed: Error|null }>} */
async function processMessage(m, link) {
  const outcome = { failed: null };
  const user = await prisma.user.findUnique({ where: { id: link.userId } });
  if (!user?.isActive) return outcome;
  const sourceId = m.editOf || m.msgId;
  if (wasRevoked(sourceId)) return outcome; // حذفها المندوب قبل أن تُقرأ
  // تعديل رسالة صارت طلبية ولم تعد معلَّقة (حُفظت أو أُلغيت) ⇒ لا قراءة ثانية
  if (m.editOf && wasQueued(m.editOf) && !(await findPendingByMessage(link.jid, m.editOf)).length) return outcome;
  // والرسالة الأصلية نفسها إن أُعيد تسليمها بعد حفظ طلبيتها أو إلغائها: كانت تعود طلبية ثانية
  if (!m.editOf && wasQueued(m.msgId) && !(await findPendingByMessage(link.jid, m.msgId)).length) {
    console.log(`[wa-groups] رسالة صارت طلبية سابقاً، لا تُقرأ ثانية: ${m.msgId}`);
    return outcome;
  }
  // صورة أو ملف PDF (فاتورة من نظام المذخر) — extractInvoiceRows يميّز النوع من البايتات
  const media = m.imageBase64 || m.docBase64 || null;
  const buffer = media ? Buffer.from(media, 'base64') : null;
  const pending = await countPendingOrders(link.userId);
  if (shouldDeferForFullQueue({
    text: String(m.text || '').trim(), mode: link.orderTextMode, hasMedia: Boolean(buffer),
    pending, limit: MAX_PENDING_SILENT_PER_USER,
  })) {
    outcome.failed = Object.assign(new Error(`طابور المراجعة ممتلئ (${pending} طلبية)`), { code: QUEUE_FULL_CODE });
    return outcome;
  }
  // مفتاح ثابت للصورة (معرّف الرسالة) ⇒ sourceHash يطوي إعادة المعالجة بعد انقطاع
  const ref = buffer ? (m.msgId || crypto.createHash('sha1').update(buffer).digest('hex')) : null;
  await handleIncomingOrderMessage({
    transport: {
      name: LISTEN_SOURCE,
      maxPending: MAX_PENDING_SILENT_PER_USER,
      sendText: async () => null, // قراءة صامتة: لا شيء يخرج من الرقم أبداً
      downloadMedia: async () => buffer,
      resolveSenderRep,
      onQueued: () => {
        markQueued(m.editOf || m.msgId);
        return bumpCounters(link.jid, { orderCount: { increment: 1 }, lastOrderAt: new Date() });
      },
      onAttached: () => bumpCounters(link.jid, { attachedCount: { increment: 1 }, lastOrderAt: new Date() }),
      onFailed: (err) => { outcome.failed = err; },
    },
    link, user,
    chatId: link.jid, chatTitle: link.name || null,
    // معرّف الرسالة يُحفَظ مع الطلبية: ردّ «اضافة» عليها وتعديلها لاحقاً يجدانها به
    messageId: m.msgId || null,
    senderName: m.senderName || null,
    senderId: senderPhone(m),
    text: String(m.text || '').trim(),
    mediaRefs: ref ? [ref] : [],
    isReplyToBot: false,
    quoted: m.quotedId || m.quotedText ? { id: m.quotedId || null, text: m.quotedText || null } : null,
    editOf: m.editOf || null,
  });
  // حُذفت أثناء قراءتها (مؤقّت الإعادة لا يمرّ بـinFlight)
  if (wasRevoked(sourceId)) await dropRevoked(link.jid, sourceId, link.name);
  return outcome;
}

/** يعالج مدخلاً من السجلّ؛ الفشل القابل للإعادة يبقى فيه بموعد إعادة، غيره يُحذف. */
async function runEntry(key, entry, link) {
  let failed;
  try {
    ({ failed } = await processMessage(entry.m, link));
  } catch (e) {
    failed = e;
  }
  if (failed?.code === 'DUPLICATE_ORDER') failed = null; // بانتظار المراجعة أصلاً — ليست فشلاً
  if (failed && retryable(failed) && (entry.attempts || 0) < RETRY_MAX_ATTEMPTS && Date.now() - entry.at < RETRY_MAX_AGE_MS) {
    const attempts = (entry.attempts || 0) + 1;
    const delayMin = RETRY_DELAYS_MIN[Math.min(attempts, RETRY_DELAYS_MIN.length) - 1];
    journalWrite(key, { ...entry, attempts, retry: { nextAt: Date.now() + delayMin * 60_000, lastError: String(failed?.message || failed).slice(0, 200), code: failed?.code || null } });
    console.warn(`[wa-groups] فشلت قراءة رسالة كروب (محاولة ${attempts}) — إعادة بعد ${delayMin} د: ${failed?.message}`);
    return 'retry';
  }
  journalDone(key);
  if (failed) {
    bumpCounters(link.jid, { failedCount: { increment: 1 } });
    console.error(`[wa-groups] رسالة كروب فشلت نهائياً بعد ${entry.attempts || 0} إعادة:`, failed?.message);
    return 'failed';
  }
  return 'done';
}

// رسالة عُدِّلت بعد ثوانٍ من إرسالها: التعديل ينتظر انتهاء قراءة الأصل (الذكاء قد يأخذ وقتاً)،
// وإلا لا يجد طلبية يستبدلها فتدخل الطابور طلبيتان لرسالة واحدة.
const inFlight = new Map(); // معرّف الرسالة الأصلية ← آخر معالجة لها

/** @param {{ jid, msgId, editOf, revokeOf, sender, senderName, text, imageBase64 }} m */
export async function handleListenGroupMessage(m, link) {
  const id = m.revokeOf || m.editOf || m.msgId;
  if (!id) return processListenMessage(m, link);
  const run = (inFlight.get(id) || Promise.resolve()).catch(() => {}).then(() => processListenMessage(m, link));
  inFlight.set(id, run);
  try { return await run; } finally { if (inFlight.get(id) === run) inFlight.delete(id); }
}

async function processListenMessage(m, link) {
  if (m.revokeOf) return handleRevoked(m, link);
  const sKey = senderKey(m.sender);
  // اسم سمّاه المراجِع يدوياً (مندوب بمعرّف بلا رقم) يتقدّم على جهات الاتصال وpushName
  const alias = await senderAliasFor(sKey).catch(() => null);
  if (alias) m = { ...m, senderName: alias };
  const allowed = senderAllowed(link, sKey);
  // قائمة المرسلين تُقرأ طازجة (لا من الكاش) — وإلا رسائل متتالية تمسح بعضها
  const fresh = sKey
    ? await prisma.waGroupLink.findUnique({ where: { jid: link.jid }, select: { knownSenders: true } }).catch(() => null)
    : null;
  const known = sKey ? nextKnownSenders(fresh?.knownSenders, sKey, m.senderName) : null;
  bumpCounters(link.jid, {
    messageCount: { increment: 1 }, lastMessageAt: new Date(),
    ...(known ? { knownSenders: known } : {}),
    ...(allowed ? {} : { skippedCount: { increment: 1 } }),
  });
  // شخص غير محدَّد للتحليل ⇒ تُتجاهل قبل الذكاء (لا tokens، لا سجلّ، لا مراجعة)
  if (!allowed) return;
  // «تحليل الصور» مطفأ ⇒ الصورة/PDF لا تُسجَّل ولا تنتظر طابوراً ممتلئاً. إن كُتبت
  // الطلبية مع الصورة و«تحليل النصوص» شغّال ⇒ يُقرأ الكابشن وحده كرسالة نصية.
  if ((m.imageBase64 || m.docBase64) && effectiveImageMode(link) === 'off') {
    if (!String(m.text || '').trim() || (link.aiMode || 'both') === 'off') return;
    m = { ...m, imageBase64: null, docBase64: null };
  }
  const key = m.msgId ? `wag_${m.msgId}` : `wag_${crypto.randomBytes(8).toString('hex')}`;
  const entry = { at: Date.now(), m, boots: 0, attempts: 0 };
  journalWrite(key, entry);
  await runEntry(key, entry, link);
}

/** مؤقّت: يعيد الرسائل الفاشلة التي حان موعدها. لا يتداخل مع نفسه. */
let retryBusy = false;
export async function retryFailedListenMessages() {
  if (retryBusy) return 0;
  retryBusy = true;
  let n = 0;
  try {
    for (const { key, entry } of readJournal()) {
      if (!entry.retry || entry.retry.nextAt > Date.now()) continue;
      const link = entry.m?.jid ? await listenLinkFor(entry.m.jid) : null;
      if (!link) { journalDone(key); continue; } // الكروب أُلغي/أُوقف
      if (!senderAllowed(link, senderKey(entry.m.sender))) { journalDone(key); continue; } // الشخص أُزيل من الفلتر
      if (await runEntry(key, entry, link) === 'done') n++;
    }
  } finally {
    retryBusy = false;
  }
  if (n) console.log(`✓ [wa-groups] نجحت إعادة قراءة ${n} رسالة كروب مندوبين`);
  return n;
}

/**
 * عند الإقلاع: رسائل قطعتها إعادة التشغيل أثناء قراءتها ← تُعاد فوراً، ثم يبدأ مؤقّت
 * إعادة الفاشلة.
 */
export async function resumeListenInbox() {
  setInterval(() => { sweepRevoked().catch(e => console.error('[wa-groups] مؤقّت المحذوفة:', e?.message)); }, RETRY_TICK_MS).unref();
  setInterval(() => { retryFailedListenMessages().catch(e => console.error('[wa-groups] مؤقّت الإعادة:', e?.message)); }, RETRY_TICK_MS).unref();
  let n = 0;
  for (const { key, entry } of readJournal()) {
    if (entry.retry) continue; // للمؤقّت
    try {
      if (!entry.m?.jid || (entry.boots || 0) >= INBOX_MAX_BOOTS || Date.now() - (entry.at || 0) > RETRY_MAX_AGE_MS) { journalDone(key); continue; }
      const resumed = { ...entry, boots: (entry.boots || 0) + 1 };
      journalWrite(key, resumed); // قبل المعالجة: انهيار متكرّر عليها لا يدور للأبد
      const link = await listenLinkFor(entry.m.jid);
      if (!link) { journalDone(key); continue; }
      await runEntry(key, resumed, link);
      n++;
    } catch (e) {
      console.error('[wa-groups] استئناف رسالة منقطعة:', key, e?.message);
    }
  }
  return n;
}
