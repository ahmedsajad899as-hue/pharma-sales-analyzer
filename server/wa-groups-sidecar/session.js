// ════════════════════════════════════════════════════════════════════════════
// session.js — جلسة واتساب ويب لرقم كروبات واحد (Baileys). index.js يشغّل جلسة لكل رقم:
// لكل رقم مجلد ربطه وطابور إرساله وسجلّاته، فانقطاع رقم أو حظره لا يمسّ البقية.
// الكروبات التي يقرأها كل رقم تأتي من التطبيق (isKnown) — كروب واحد = رقم واحد مسؤول.
// ════════════════════════════════════════════════════════════════════════════

import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import pino from 'pino';
import makeWASocket, {
  useMultiFileAuthState, DisconnectReason, Browsers, downloadMediaMessage, decryptPollVote, jidNormalizedUser, fetchLatestWaWebVersion, proto,
} from '@whiskeysockets/baileys';
import { shouldHandleUpsert, createSeenStore, revokedIdOf } from './inbound-guard.js';
import { createSecretStore, decryptEdit, SECRET_ENC_MESSAGE_EDIT } from './edit-crypto.js';

const MAX_IMAGE_BYTES = 6 * 1024 * 1024;
const logger = pino({ level: 'warn' });

// إصدار واتساب ويب: المدمج في Baileys يتقادم فيرفض واتساب الاتصال بـ405 «Connection Failure»
// (2026-12-01: المدمج 1043857760 والحالي 1056653580 — الخدمة بقيت مفصولة ساعات).
// نأخذ الحالي من web.whatsapp.com، ونحتفظ بآخر قيمة ناجحة إن تعذّر الجلب.
let waVersion = null;
let waVersionAt = 0;
async function currentWaVersion() {
  if (waVersion && Date.now() - waVersionAt < 6 * 3600_000) return waVersion;
  try {
    const r = await Promise.race([
      fetchLatestWaWebVersion({}),
      new Promise((_, rej) => setTimeout(() => rej(new Error('timeout')), 10_000)),
    ]);
    if (r?.isLatest && Array.isArray(r.version)) {
      if (String(r.version) !== String(waVersion)) console.log('[wa-groups] إصدار واتساب ويب:', r.version.join('.'));
      waVersion = r.version;
      waVersionAt = Date.now();
    }
  } catch (e) { console.error('[wa-groups] تعذّر جلب إصدار واتساب ويب:', e.message); }
  return waVersion;
}

const sha256hex = (s) => crypto.createHash('sha256').update(Buffer.from(s)).digest('hex');

const userKey = (jid) => { try { return jid ? jidNormalizedUser(jid) : null; } catch { return null; } };

function unwrap(m) {
  // رسائل «مؤقتة» و«عرض مرة» تلفّ المحتوى الحقيقي
  return m?.ephemeralMessage?.message || m?.viewOnceMessageV2?.message || m?.viewOnceMessage?.message || m;
}

/**
 * تعديل رسالة («تعديل» في واتساب): بروتوكول MESSAGE_EDIT (النوع 14) يحمل معرّف الرسالة
 * الأصلية والمحتوى الجديد. يصل ملفوفاً بـ editedMessage أحياناً. null = ليست تعديلاً.
 */
function editOf(m) {
  const pm = m?.protocolMessage || m?.editedMessage?.message?.protocolMessage || null;
  if (!pm?.key?.id || !pm.editedMessage) return null;
  if (!(pm.type === 14 || pm.type === 'MESSAGE_EDIT')) return null;
  return { originalId: pm.key.id, message: unwrap(pm.editedMessage) };
}

/** نصّ رسالة مقتبسة (نص، أو تعليق صورة/ملف) — مقصوص. */
function quotedTextOf(q) {
  const m = unwrap(q);
  if (!m) return null;
  const t = m.conversation || m.extendedTextMessage?.text || m.imageMessage?.caption || m.documentMessage?.caption
    || m.documentWithCaptionMessage?.message?.documentMessage?.caption || '';
  return t ? String(t).slice(0, 2000) : null;
}

/**
 * @param {object} o
 * @param {number} o.number رقم الجلسة (WaGroupNumber.id؛ 1 = الأساسي)
 * @param {string} o.authDir مجلد الربط — يُمسح عند فصل الرقم
 * @param {(jid:string)=>boolean} o.isKnown هل هذا الرقم مسؤول عن الكروب؟
 * @param {()=>Promise<void>} o.ensureKnown ينتظر أول تحميل لقائمة الكروبات
 * @param {()=>Promise<void>} o.refreshKnown
 * @param {(body:object)=>Promise<boolean>} o.forward تمرير للتطبيق
 * @param {()=>object[]} o.siblings بقية الجلسات
 */
export function createSession({ number, authDir, isKnown, ensureKnown, refreshKnown, forward: forwardToApp, siblings }) {
  // سجلّ الرقم الأساسي يبقى «[wa-groups]» كما كان
  const TAG = number === 1 ? '[wa-groups]' : `[wa-groups:${number}]`;
  let removed = false;
  const forward = (body) => forwardToApp({ ...body, number });
  const seenElsewhere = (id) => siblings().some(s => s.hasSeen(id));
  const savedNameElsewhere = (keys) => {
    for (const s of siblings()) { const n = s.savedName(keys); if (n) return n; }
    return null;
  };
  // رقمان لنا في نفس الكروب: ما يكتبه أحدهما ليس ردّ مذخر ولا طلبية مندوب
  const isOwnSender = (key) => {
    const ids = [key?.participant, key?.participantAlt].map(userKey).filter(Boolean);
    return siblings().some(s => s.ownIds().some(id => ids.includes(id)));
  };

  const state = { status: 'starting', me: null, qr: null, pairingCode: null, error: null, since: new Date().toISOString() };
  let sock = null;
  let reconnectTimer = null;
  let failStreak = 0;
  let contactsResynced = false;
  let lastCloseLog = '';

  // الرسائل التي مُرّرت للتطبيق — رسالة انقطاع مُعاد تسليمها لا تُقرأ (وتُدفع توكنزها) مرتين
  const seen = createSeenStore(path.join(authDir, 'seen.json'));

  // أسرار الرسائل — بها يُفكّ تعديل الرسالة لاحقاً (edit-crypto.js)
  const msgSecrets = createSecretStore(path.join(authDir, 'msg-secrets.json'));

  // رسائل حديثة لاقتباسها عند الرد (Baileys يحتاج الرسالة كاملة لا معرّفها فقط)
  const recent = new Map();
  function remember(msg) {
    if (!msg?.key?.id) return;
    recent.set(msg.key.id, msg);
    while (recent.size > 1000) recent.delete(recent.keys().next().value);
  }

  // ─── التصويتات المرسَلة: معرّف الرسالة ← السرّ والخيارات (على القرص) ─────────────

  const POLLS_FILE = () => path.join(authDir, 'polls.json');
  const POLL_TTL_MS = 10 * 24 * 60 * 60 * 1000;
  let polls = {};
  try { polls = JSON.parse(fs.readFileSync(POLLS_FILE(), 'utf8')); } catch { polls = {}; }
  function savePolls() {
    const now = Date.now();
    for (const [id, p] of Object.entries(polls)) if (now - p.at > POLL_TTL_MS) delete polls[id];
    try {
      fs.mkdirSync(authDir, { recursive: true });
      fs.writeFileSync(POLLS_FILE(), JSON.stringify(polls));
    } catch (e) { console.error(TAG + ' حفظ التصويتات:', e.message); }
  }

  /**
   * يفكّ صوتاً على تصويت أرسلناه. معرّف المنشئ/المصوّت قد يكون رقماً (PN) أو LID حسب
   * وضع الكروب، والتشفير مربوط بالصيغة التي استعملها هاتف المصوّت — نجرّب التراكيب،
   * والتحقق (GCM) يرفض الخاطئ. يُعيد رقم الخيار، null لسحب الصوت، undefined للفشل.
   */
  function decodeVote(msg, upd, poll) {
    const creators = [...new Set([sock.user?.id, sock.user?.lid].filter(Boolean).map(jidNormalizedUser))];
    const voters = [...new Set([msg.key.participant, msg.key.participantAlt].filter(Boolean).map(jidNormalizedUser))];
    const pollEncKey = Buffer.from(poll.secret, 'hex');
    for (const pollCreatorJid of creators) {
      for (const voterJid of voters) {
        try {
          const vote = decryptPollVote(upd.vote, { pollCreatorJid, pollMsgId: upd.pollCreationMessageKey.id, pollEncKey, voterJid });
          const picked = (vote.selectedOptions || []).map(h => Buffer.from(h).toString('hex'));
          if (!picked.length) return null;
          const idx = poll.options.findIndex(o => picked.includes(sha256hex(o)));
          return idx >= 0 ? idx : undefined;
        } catch { /* تركيبة أخرى */ }
      }
    }
    return undefined;
  }

  // ─── الإرسال: طابور بفاصل بشري (يقلّل خطر الحظر) ─────────────────────────────

  let chain = Promise.resolve();
  let lastSendAt = 0;
  function enqueue(fn) {
    const run = chain.then(async () => {
      const gap = 2500 + Math.random() * 2500;
      const wait = lastSendAt + gap - Date.now();
      if (wait > 0) await new Promise(r => setTimeout(r, wait));
      try { return await fn(); } finally { lastSendAt = Date.now(); }
    });
    chain = run.catch(() => {});
    return run;
  }

  // ─── أسماء جهات الاتصال المحفوظة ─────────────────────────────────────────────
  // pushName = الاسم الذي كتبه المندوب لنفسه («ياسر»)، والكروب على الهاتف يعرض الاسم المحفوظ
  // في جهات اتصال الرقم المربوط («ياسر سالم»). المكتب يعدّل الأسماء في جهات الاتصال (2026-12-01)
  // فالمحفوظ يتقدّم. تصل من مزامنة واتساب (contactAction) بالرقم وبالـLID معاً، وتُحفظ على القرص
  // لأن المزامنة بعد إعادة الاتصال تأتي بالتغييرات فقط لا بالقائمة كلها.
  const CONTACTS_FILE = path.join(authDir, 'contact-names.json');
  let contactNames = new Map();
  try { contactNames = new Map(Object.entries(JSON.parse(fs.readFileSync(CONTACTS_FILE, 'utf8')))); } catch {}
  let needContactSnapshot = contactNames.size === 0;
  let contactsSaveTimer = null;
  function saveContactsSoon() {
    clearTimeout(contactsSaveTimer);
    contactsSaveTimer = setTimeout(() => {
      try { fs.writeFileSync(CONTACTS_FILE, JSON.stringify(Object.fromEntries(contactNames))); } catch (e) { console.error(TAG + ' حفظ الأسماء:', e.message); }
    }, 2000);
  }
  function onContacts(list) {
    let changed = 0;
    for (const c of list || []) {
      const name = String(c?.name || '').trim();
      for (const k of [c?.id, c?.lid, c?.phoneNumber].map(userKey).filter(Boolean)) {
        if (!name) { if (contactNames.delete(k)) changed++; continue; }
        if (contactNames.get(k) !== name) { contactNames.set(k, name); changed++; }
      }
    }
    if (changed) saveContactsSoon();
  }
  /** الاسم المحفوظ للمرسل إن وُجد، وإلا اسم ملفه الشخصي */
  function senderNameOf(key, pushName) {
    for (const k of [key?.participantAlt, key?.participant].map(userKey)) {
      if (k && contactNames.get(k)) return contactNames.get(k);
    }
    // المكتب يحفظ أسماء المندوبين على هاتف واحد — رقم آخر يستعير الاسم منه
    return savedNameElsewhere([key?.participantAlt, key?.participant].map(userKey).filter(Boolean)) || pushName || null;
  }

  let connectGen = 0;
  async function connect() {
    if (removed) return;
    const gen = ++connectGen;
    clearTimeout(reconnectTimer);
    fs.mkdirSync(authDir, { recursive: true });
    const { state: auth, saveCreds } = await useMultiFileAuthState(authDir);
    const version = await currentWaVersion();
    // بدأ اتصال أحدث أثناء الانتظار (ربط من /pair): لا يُستبدل مقبسه فيموت كوده
    if (removed || gen !== connectGen) return;
    const me = makeWASocket({
      auth,
      ...(version ? { version } : {}),
      logger,
      browser: Browsers.ubuntu('Chrome'),
      markOnlineOnConnect: false,
      syncFullHistory: false,
      printQRInTerminal: false,
    });
    sock = me;
    // مجلد مُسح للتوّ (فصل/حذف) يُفشل الحفظ — لا يُسقط العملية وبقية الأرقام معها
    sock.ev.on('creds.update', () => { if (!removed) saveCreds().catch(e => console.error(TAG + ' حفظ الجلسة:', e.message)); });
    sock.ev.on('contacts.upsert', onContacts);
    sock.ev.on('contacts.update', onContacts);
    sock.ev.on('messaging-history.set', ({ contacts }) => onContacts(contacts));

    // حارس الاتصال العالق: بعد 503 من واتساب فُتح اتصال جديد وبقي 6 ساعات بلا open ولا close
    // (2026-12-01) فلم تُعَد المحاولة أبداً. إن لم يكتمل خلال 90 ثانية نُنهيه فيُطلق close فيُعاد.
    const watchdog = setTimeout(() => {
      if (sock !== me || state.status === 'connected' || state.status === 'awaiting_link') return;
      console.error(TAG + ' الاتصال لم يكتمل خلال 90 ثانية — يُنهى ويُعاد');
      try { me.end(new Error('connect timeout')); } catch {}
    }, 90_000);

    sock.ev.on('connection.update', (u) => {
      // اتصال قديم أُنهي عمداً (جلسة ربط جديدة من /pair) — أحداثه لا تمسّ الحالة ولا تعيد الاتصال
      if (sock !== me) return;
      if (u.qr) { state.qr = u.qr; state.status = 'awaiting_link'; state.error = null; }
      if (u.connection === 'open') {
        clearTimeout(watchdog);
        failStreak = 0;
        lastCloseLog = '';
        Object.assign(state, { status: 'connected', qr: null, pairingCode: null, error: null, me: sock.user?.id || null, since: new Date().toISOString() });
        console.log(TAG + ' متصل:', state.me);
        refreshKnown();
        // أول تشغيل بلا ملف أسماء: نطلب لقطة جهات الاتصال كاملة (حذف نسخة المزامنة يجعل
        // واتساب يرسل اللقطة لا الفروق فقط)
        if (needContactSnapshot && !contactsResynced) {
          contactsResynced = true;
          setTimeout(async () => {
            try {
              await auth.keys.set({ 'app-state-sync-version': { critical_unblock_low: null } });
              await me.resyncAppState(['critical_unblock_low'], true);
              needContactSnapshot = contactNames.size === 0;
              console.log(TAG + ' أسماء جهات الاتصال:', contactNames.size);
            } catch (e) { console.error(TAG + ' مزامنة الأسماء:', e.message); }
          }, 5000);
        }
      }
      if (u.connection === 'close') {
        clearTimeout(watchdog);
        const code = u.lastDisconnect?.error?.output?.statusCode;
        // سجلّ سبب الانقطاع (مرة لكل سبب جديد لا كل 5 ثوانٍ) — بدونه لا يُعرف لماذا يرفض واتساب
        const why = `${code ?? '?'} ${u.lastDisconnect?.error?.message || ''}`;
        if (why !== lastCloseLog) { console.error(TAG + ' انقطع:', why); lastCloseLog = why; }
        if (code === DisconnectReason.loggedOut) {
          console.error(TAG + ' فُصل الرقم (logged out) — يلزم ربط جديد');
          fs.rmSync(authDir, { recursive: true, force: true });
          polls = {};
          seen.clear();
          msgSecrets.clear();
          contactNames.clear(); needContactSnapshot = true; contactsResynced = false;
          Object.assign(state, { status: 'logged_out', me: null, error: 'فُصل الرقم من واتساب — اربطه من جديد' });
        } else {
          state.status = 'reconnecting';
          state.error = u.lastDisconnect?.error?.message || null;
        }
        if (removed) return;
        // تباطؤ تدريجي عند الفشل المتكرر (5ث ← 60ث) بدل الطرق كل 5 ثوانٍ بلا نهاية
        failStreak++;
        const delay = code === DisconnectReason.loggedOut ? 2000 : Math.min(60_000, 5000 * 2 ** Math.min(failStreak - 1, 4));
        reconnectTimer = setTimeout(() => connect().catch(e => {
          console.error(TAG + ' connect:', e);
          reconnectTimer = setTimeout(() => connect().catch(() => {}), 30_000);
        }), delay);
      }
    });

    sock.ev.on('messages.upsert', async ({ messages, type }) => {
      for (const msg of messages) {
        try {
          if (msg.key?.remoteJid?.endsWith('@g.us')) await ensureKnown();
          // ما أُرسل أثناء انقطاعنا يصل كـappend — أصواتاً ورسائل — فلا نفوّته
          if (unwrap(msg.message)?.pollUpdateMessage) await onPollVote(msg);
          else if (shouldHandleUpsert(type, msg)) await onMessage(msg, type);
        } catch (e) { console.error(TAG + ' رسالة واردة:', e.message); }
      }
    });

    // تعديل رسالة يصل هنا أيضاً (Baileys: key.id = الرسالة الأصلية، المحتوى في editedMessage)
    sock.ev.on('messages.update', async (updates) => {
      for (const { key, update } of updates || []) {
        try {
          // حذف للجميع: يصل هنا أيضاً (REVOKE = 1) بمعرّف الرسالة المحذوفة
          if (update?.messageStubType === 1 && update.message === null && key?.remoteJid?.endsWith('@g.us')) {
            await ensureKnown();
            await onRevoke(key, key.id);
            continue;
          }
          const em = update?.message?.editedMessage?.message;
          if (!em || !key?.remoteJid?.endsWith('@g.us')) continue;
          await ensureKnown();
          const inner = unwrap(em);
          const pm = inner?.protocolMessage;
          const ed = pm?.editedMessage
            ? { originalId: pm.key?.id || key.id, message: unwrap(pm.editedMessage) }
            : { originalId: key.id, message: inner };
          await onEdit(key, null, ed);
        } catch (e) { console.error(TAG + ' تعديل رسالة:', e.message); }
      }
    });
  }

  /** تعديل مشفّر (secretEncryptedMessage) ⇒ نفس شكل editOf، أو null إن تعذّر فكّه. */
  function decryptEditOf(key, enc) {
    const originalId = enc.targetMessageKey?.id;
    const stored = originalId && msgSecrets.get(originalId);
    if (!stored) { console.warn(TAG + ' تعديل على رسالة بلا سرّ محفوظ:', originalId); return null; }
    const editors = [key.participant, key.participantAlt].map(userKey);
    const plain = decryptEdit(enc, {
      secret: Buffer.from(stored.s, 'base64'), originalId, editors,
      authors: [userKey(enc.targetMessageKey.participant), ...stored.by, ...editors],
    });
    if (!plain) { console.warn(TAG + ' تعذّر فكّ تعديل الرسالة:', originalId); return null; }
    const m = unwrap(proto.Message.decode(plain));
    // المحتوى الجديد إمّا داخل بروتوكول التعديل أو مباشرة
    const inner = m?.protocolMessage?.editedMessage || m?.editedMessage?.message?.protocolMessage?.editedMessage
      || m?.editedMessage?.message || m;
    console.log(TAG + ' تعديل رسالة فُكّ:', originalId);
    return { originalId, message: unwrap(inner) };
  }

  async function onPollVote(msg) {
    const jid = msg.key?.remoteJid;
    if (!jid?.endsWith('@g.us') || msg.key.fromMe || !isKnown(jid)) return;
    const upd = unwrap(msg.message).pollUpdateMessage;
    const pollId = upd?.pollCreationMessageKey?.id;
    const poll = pollId && polls[pollId];
    if (!poll || !upd.vote) return; // ليس تصويتنا (أو قديم انتهى)
    const option = decodeVote(msg, upd, poll);
    if (option === undefined) { console.warn(TAG + ' تعذّر فكّ صوت على', pollId); return; }
    await forward({
      jid, msgId: msg.key.id, sender: msg.key.participantAlt || msg.key.participant || null, senderName: senderNameOf(msg.key, msg.pushName),
      pollVote: { pollId, option },
    });
  }

  async function onMessage(msg, type = 'notify') {
    const jid = msg.key?.remoteJid;
    if (!jid?.endsWith('@g.us')) return;
    // قبل فلتر المرسل: مشرف الكروب (وقد يكون رقمنا) يحذف رسالة المندوب أيضاً
    const revoked = revokedIdOf(unwrap(msg.message));
    if (revoked) { await onRevoke(msg.key, revoked); return; }
    remember(msg);
    if (msg.key.fromMe || isOwnSender(msg.key) || !isKnown(jid)) return;

    const m = unwrap(msg.message);
    if (!m) return;
    msgSecrets.add(msg.key.id, (msg.message.messageContextInfo || m.messageContextInfo)?.messageSecret,
      [msg.key.participant, msg.key.participantAlt].map(userKey));
    const enc = m.secretEncryptedMessage;
    if (enc && enc.secretEncType !== SECRET_ENC_MESSAGE_EDIT) return;
    const ed = enc ? decryptEditOf(msg.key, enc) : editOf(m);
    if (enc && !ed) return;
    if (ed) { await onEdit(msg.key, msg.pushName || null, ed); return; }
    // ملف مع تعليق يصل ملفوفاً بـ documentWithCaptionMessage
    const doc = m.documentMessage || m.documentWithCaptionMessage?.message?.documentMessage || null;
    const image = m.imageMessage || (doc && /^image\//.test(doc.mimetype || '') ? doc : null);
    // فاتورة PDF من نظام المذخر: نصّها يُقرأ في التطبيق بلا صورة ولا اتجاه (أرخص بكثير)
    const pdf = !image && doc && (/pdf/i.test(doc.mimetype || '') || /\.pdf$/i.test(doc.fileName || '')) ? doc : null;
    const media = image || pdf;
    const text = m.conversation || m.extendedTextMessage?.text || media?.caption || '';
    const ctx = m.extendedTextMessage?.contextInfo || media?.contextInfo || null;

    if (!text && !media) return;
    if (media && Number(media.fileLength || 0) > MAX_IMAGE_BYTES) return;

    const msgId = msg.key.id;
    // كروب انتقل من رقم إلى آخر: رسالة قرأها الرقم السابق لا تُقرأ ثانية
    if (msgId && (seen.has(msgId) || seenElsewhere(msgId))) return;
    if (msgId) seen.add(msgId); // قبل النداءات البطيئة: نسخة ثانية متزامنة لا تمرّ
    if (type === 'append') console.log(TAG + ' رسالة وصلت أثناء الانقطاع:', jid, msgId);

    let delivered = false;
    try {
      let imageBase64 = null, docBase64 = null;
      if (media) {
        const buf = await downloadMediaMessage(msg, 'buffer', {}, { logger, reuploadRequest: sock.updateMediaMessage });
        if (pdf) docBase64 = Buffer.from(buf).toString('base64');
        else imageBase64 = Buffer.from(buf).toString('base64');
      }
      delivered = await forward({
        // participantAlt = صيغة الهاتف حين يكون الكروب بوضع LID — التطبيق يربط المندوب برقمه
        jid, msgId, sender: msg.key.participantAlt || msg.key.participant || null, senderName: senderNameOf(msg.key, msg.pushName),
        text, quotedId: ctx?.stanzaId || null,
        // نصّ الرسالة المقتبسة: ردّ المذخر على رسالة طلبية أُرسلت يدوياً يعرّفها بلا ذكاء
        quotedText: quotedTextOf(ctx?.quotedMessage),
        imageBase64,
        ...(docBase64 ? { docBase64, docMime: 'application/pdf', docName: pdf.fileName || null } : {}),
      });
    } finally {
      // لم تصل التطبيق ⇒ لا تُعلَّم معالَجة، فإعادة التسليم تبقى ممكنة
      if (!delivered && msgId) seen.delete(msgId);
    }
  }

  /** المندوب حذف رسالته «للجميع»: التطبيق يحذف طلبيتها إن لم تُؤكَّد بعد. */
  async function onRevoke(key, originalId) {
    const jid = key?.remoteJid;
    if (!jid?.endsWith('@g.us') || !isKnown(jid)) return;
    const seenKey = `revoke_${originalId}`;
    if (seen.has(seenKey) || seenElsewhere(seenKey)) return;
    seen.add(seenKey);
    let delivered = false;
    try {
      delivered = await forward({ jid, msgId: seenKey, revokeOf: originalId, sender: key.participantAlt || key.participant || null });
      console.log(TAG + ' رسالة حُذفت للجميع:', originalId);
    } finally {
      if (!delivered) seen.delete(seenKey);
    }
  }

  /**
   * رسالة عُدِّلت (المندوب كتب الطلبية ثم أضاف اسم الصيدلية بالتعديل، 2026-11-23): يُمرَّر
   * النصّ الجديد مع editOf = الرسالة الأصلية، والتطبيق يستبدل قراءتها المعلَّقة. التعديل
   * يصل من طريقين (upsert ببروتوكول التعديل، وmessages.update) فالبصمة (الأصل + النصّ)
   * تمنع تمريره مرتين. الصورة لا تُعاد مع التعديل — الكابشن وحده.
   */
  async function onEdit(key, pushName, ed) {
    const jid = key?.remoteJid;
    if (!jid?.endsWith('@g.us') || key.fromMe || isOwnSender(key) || !isKnown(jid)) return;
    const m = ed.message || {};
    const text = m.conversation || m.extendedTextMessage?.text || m.imageMessage?.caption || m.documentMessage?.caption
      || m.documentWithCaptionMessage?.message?.documentMessage?.caption || '';
    if (!String(text).trim()) return;
    const seenKey = `edit_${ed.originalId}_${sha256hex(text).slice(0, 12)}`;
    if (seen.has(seenKey) || seenElsewhere(seenKey)) return;
    seen.add(seenKey);
    // اقتباس الرسالة الأصلية (إن كانت ردّاً) يبقى سياقها بعد التعديل
    const orig = recent.get(ed.originalId);
    const om = orig ? unwrap(orig.message) : null;
    const ctx = m.extendedTextMessage?.contextInfo
      || om?.extendedTextMessage?.contextInfo || om?.imageMessage?.contextInfo || null;
    let delivered = false;
    try {
      delivered = await forward({
        jid, msgId: seenKey, editOf: ed.originalId,
        sender: key.participantAlt || key.participant || null, senderName: senderNameOf(key, pushName || orig?.pushName),
        text, quotedId: ctx?.stanzaId || null, quotedText: quotedTextOf(ctx?.quotedMessage),
      });
    } finally {
      if (!delivered) seen.delete(seenKey);
    }
  }

  // ─── ما تعرضه الجلسة لـ index.js ───────────────────────────────────────────

  const status = () => ({ number, ...state, connected: state.status === 'connected' });

  const routes = {
    'GET /status': async () => [200, status()],

    'POST /pair': async (body) => {
      const phone = String(body.phone || '').replace(/\D/g, '').replace(/^00/, '').replace(/^07(\d{9})$/, '9647$1');
      if (!/^\d{10,15}$/.test(phone)) return [400, { error: 'رقم غير صالح — اكتبه دولياً مثل 9647701234567' }];
      if (state.status === 'connected') return [400, { error: 'الرقم مربوط ومتصل أصلاً' }];
      // جلسة ربط جديدة دائماً: واتساب يُنهي جلسة الربط بعد ~2-3 دقائق («QR refs attempts
      // ended»)، وكود يُطلب قرب نهايتها يموت قبل أن يُدخله المستخدم.
      clearTimeout(reconnectTimer);
      try { sock?.end(undefined); } catch { /* مغلقة أصلاً */ }
      state.status = 'starting';
      await connect();
      for (let i = 0; i < 30 && state.status !== 'awaiting_link'; i++) await new Promise(r => setTimeout(r, 500));
      if (state.status !== 'awaiting_link') return [503, { error: 'تعذّر بدء جلسة الربط — أعد المحاولة بعد لحظات' }];
      const code = await sock.requestPairingCode(phone);
      state.pairingCode = code;
      return [200, { pairingCode: code }];
    },


    'GET /groups': async () => {
      if (state.status !== 'connected') return [409, { error: `«${number === 1 ? 'رقم الكروبات الأساسي' : `رقم الكروبات ${number}`}» غير متصل` }];
      const all = await sock.groupFetchAllParticipating();
      const groups = Object.values(all).map(g => ({ jid: g.id, name: g.subject, size: g.participants?.length || 0 }))
        .sort((a, b) => String(a.name).localeCompare(String(b.name), 'ar'));
      return [200, { groups }];
    },

    'POST /send': async (body) => {
      if (state.status !== 'connected') return [409, { error: `«${number === 1 ? 'رقم الكروبات الأساسي' : `رقم الكروبات ${number}`}» غير متصل` }];
      const jid = String(body.jid || '');
      if (!jid.endsWith('@g.us')) return [400, { error: 'معرّف كروب غير صالح' }];
      const quoted = body.quotedId ? recent.get(String(body.quotedId)) : undefined;
      const sent = await enqueue(() => sock.sendMessage(jid, { text: String(body.text || '').slice(0, 6000) }, quoted ? { quoted } : {}));
      remember(sent);
      return [200, { id: sent?.key?.id || null }];
    },

    // تصويت بخيار واحد (بديل الأزرار). السرّ نولّده نحن ونحفظه لفكّ الأصوات لاحقاً.
    'POST /send-poll': async (body) => {
      if (state.status !== 'connected') return [409, { error: `«${number === 1 ? 'رقم الكروبات الأساسي' : `رقم الكروبات ${number}`}» غير متصل` }];
      const jid = String(body.jid || '');
      if (!jid.endsWith('@g.us')) return [400, { error: 'معرّف كروب غير صالح' }];
      const options = (Array.isArray(body.options) ? body.options : []).map(o => String(o).slice(0, 100)).filter(Boolean);
      if (options.length < 2 || options.length > 12) return [400, { error: 'خيارات التصويت غير صالحة' }];
      const secret = crypto.randomBytes(32);
      const quoted = body.quotedId ? recent.get(String(body.quotedId)) : undefined;
      const sent = await enqueue(() => sock.sendMessage(jid, {
        poll: { name: String(body.name || '').slice(0, 255), values: options, selectableCount: 1, messageSecret: secret },
      }, quoted ? { quoted } : {}));
      const id = sent?.key?.id || null;
      if (id) { polls[id] = { jid, secret: secret.toString('hex'), options, at: Date.now() }; savePolls(); }
      remember(sent);
      return [200, { id }];
    },

    'POST /logout': async () => {
      try { await sock?.logout(); } catch { /* مفصول أصلاً */ }
      fs.rmSync(authDir, { recursive: true, force: true });
      polls = {};
      seen.clear(); msgSecrets.clear(); contactNames.clear(); needContactSnapshot = true; contactsResynced = false;
      Object.assign(state, { status: 'logged_out', me: null, qr: null, pairingCode: null });
      setTimeout(() => connect().catch(() => {}), 1500);
      return [200, { ok: true }];
    },
  };

  return {
    number, status, routes,
    start: () => connect().catch(e => { console.error(TAG + ' connect:', e); state.error = e.message; }),
    hasSeen: (id) => seen.has(id),
    savedName: (keys) => { for (const k of keys) if (contactNames.get(k)) return contactNames.get(k); return null; },
    ownIds: () => [sock?.user?.id, sock?.user?.lid].map(userKey).filter(Boolean),
    /** حذف الرقم نهائياً: فصله من واتساب ومسح مجلده، بلا إعادة اتصال. */
    async remove() {
      removed = true;
      clearTimeout(reconnectTimer);
      clearTimeout(contactsSaveTimer);
      try { if (state.status === 'connected') await sock?.logout(); else sock?.end(undefined); } catch { /* مفصول أصلاً */ }
      fs.rmSync(authDir, { recursive: true, force: true });
      state.status = 'logged_out';
    },
  };
}
