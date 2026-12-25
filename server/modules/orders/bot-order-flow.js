// ════════════════════════════════════════════════════════════════════════════
// bot-order-flow.js — المفصل المحيّد للمنصة: الشيء الوحيد الذي يستورده
// telegram.service.js و viber.service.js لمعالجة طلبية.
//
// لا برومبت ولا نداء Gemini ولا كتابة Prisma في أي من وحدتي البوتين — كلها هنا،
// فإضافة منصة ثالثة لاحقاً (واتس اب) تعني كتابة transport فقط.
//
// عقد transport:
//   { name: 'telegram'|'viber'|'whatsapp',
//     sendText(chatId, text)        → Promise<messageId|null>
//     editText?(chatId, msgId, text) → Promise<any>   (فايبر لا يملكها)
//     downloadMedia(ref)            → Promise<Buffer>
//     onQueued?()                   → بعد دخول الطلبية طابور المراجعة (عدّاد)
//     onAttached?()                 → فاتورة ثُبّتت على طلبية مذاخر (عدّاد)
//     onFailed?(err)                → فشلت المعالجة (الكروب الصامت يعيدها لاحقاً) }
//
// **هذه الدالة لا ترمي أبداً**: webhook تلكرام يُقرّ 200 ثم ينسى
// (telegram.controller.js)، فأي رمية هنا تصبح unhandled rejection بلا أي إشعار
// للمستخدم — الطلبية تختفي صامتةً وهو يظنّها وصلت.
// ════════════════════════════════════════════════════════════════════════════

import { extractInvoiceRows, resolveSharedConditionOwner } from '../sales/sales.service.js';
import { matchInvoiceCustomers } from '../../lib/invoiceCustomerMatch.js';
import { extractOrderRowsByMode, effectiveImageMode, imageModelMode, applyTextParse, headerFromOrderText } from './order-extract.js';
import { hasAdditionLine } from './order-text-parse.js';
import { aiCallScope } from '../../lib/geminiAi.js';
import { logTextOrderRead } from '../../lib/invoiceReadLog.js';

/**
 * يقرأ نص طلبية حسب وضع الكروب ويسجّله في «الطلبيات المحلَّلة» (لوحة الماستر): النص،
 * المحلل أم الذكاء، كل النداءات بتوكنزها وكلفتها، والأصناف. يُعيد { rows, readBy } ويرمي
 * ما ترميه القراءة (بعد تسجيل الفشل).
 */
async function readTextOrderLogged(text, { mode, throwOnAiFailure, ctx, allowReview = true, fallbackHeader = null }) {
  const calls = [];
  const started = Date.now();
  let out = { rows: [], readBy: null };
  let error = null;
  try {
    await aiCallScope.run(calls, async () => {
      out = await extractOrderRowsByMode(text, { mode, todayISO: new Date().toISOString().slice(0, 10), throwOnAiFailure, allowReview, fallbackHeader });
    });
    return out;
  } catch (e) {
    error = String(e?.message || e);
    throw e;
  } finally {
    logTextOrderRead({ ctx, text, calls, rows: out.rows || [], readBy: out.readBy, mode, error, durationMs: Date.now() - started });
  }
}
import { isOrderTrigger, isExplicitOrderIntent } from './order-trigger.js';
import {
  ingestBotOrder, enrichRowsFromCatalog, attachScientificRepGuess, findPendingOrderForReveal,
  findPendingByMessage, pendingHeaderForMessage, dropSupersededPending, applyCaptionEdit,
} from './orders.service.js';
import { checkManualDuplicates, duplicateWarningText } from '../../lib/manualDuplicateCheck.js';
import { hasPersonalSaleTrigger, stripPersonalSaleTrigger } from '../province-teams/personal-sale-trigger.js';
import { ingestBotRepSales } from '../rep-sales/rep-sales.bot.js';
import { renderOrderTablePng, paginateOrderRows } from './order-table-image.js';
import { matchBotInvoice, attachBotInvoice } from '../rep-orders/rep-orders.invoice.js';
import { userFeatureOn } from '../../lib/userFeatures.js';
import { fillAreaFromGroup, fillRepFromSenderName, fillAreaFromRep, repSlotOpen } from './group-context.js';
import { canonicalizeOrderHeader } from './canonical-header.js';
import { groupProvinceOf } from './group-province.js';

// نوعا ما يصل للبوت (طلب صاحب المشروع 2026-10-31)، لكلٍّ مفتاح في «المميزات» لكل حساب:
//  • BOT_TO_CONDITION — طلبيات/فواتير البوت ← ملف الكوديشن (مفعّلة افتراضياً، السلوك القديم).
//  • BOT_TO_REP_ORDERS — صورة فاتورة تطابق طلبية من «طلبيات المذاخر» ← تُثبَّت عليها (اشتراك).
// الترتيب: المطابقة أولاً، وما لا يطابق يكمل للكوديشن.
export const BOT_TO_CONDITION = 'bot_invoice_condition';
const BOT_TO_REP_ORDERS = 'bot_invoice_rep_orders';
// كلمة مع الصورة تحسم النوع: «مبيعات/كوديشن» ⇒ كوديشن بلا مطابقة؛ «#16» أو «تجهيز 16» ⇒ تلك الطلبية
const FORCE_SALE_RE = /مبيعات|مبيع|كوديشن|كونديشن/;
// قراءة صور البوت لا تجري داخل طلب HTTP فلا يقيّدها حدّ nginx (190s الافتراضي).
// ألبوم 10 فواتير يأخذ ~20-30s للصورة؛ بالحدّ القديم كانت آخر صوره تُتخطّى بصمت.
const BOT_READ_BUDGET_MS = 10 * 60 * 1000;
const repOrderIdIn = (text) => {
  const t = String(text ?? '').replace(/[٠-٩]/g, c => String(c.charCodeAt(0) - 0x0660));
  const m = t.match(/#\s*(\d{1,7})(?!\d)/) || t.match(/تجهيز\s*#?\s*(\d{1,7})(?!\d)/);
  return m ? Number(m[1]) : null;
};

/**
 * ترويسة الطلبية المقتبسة: نصّها المقتبس يُقرأ حتمياً أولاً (كلمات المندوب نفسها)، وإلا
 * صفوف الطلبية المعلَّقة التي أنشأتها تلك الرسالة (صورة، أو نصّ قرأه الذكاء).
 * null = الرسالة المقتبسة ليست طلبية معروفة. لا يرمي.
 */
async function quotedOrderHeader(chatId, quoted) {
  if (!quoted || (!quoted.id && !quoted.text)) return null;
  try {
    const fromText = quoted.text ? await headerFromOrderText(quoted.text) : null;
    if (fromText?.pharmacy) return fromText;
    return quoted.id != null ? await pendingHeaderForMessage(chatId, quoted.id) : null;
  } catch (e) {
    console.error('[orders] ترويسة الرسالة المقتبسة:', e?.message);
    return null;
  }
}

/** يردّ بتعديل رسالة «⏳» حيث تدعم المنصة ذلك، وإلا برسالة جديدة (فايبر). */
async function reply(transport, ctx, text) {
  try {
    if (transport.editText && ctx.messageId) {
      await transport.editText(ctx.chatId, ctx.messageId, text);
    } else {
      await transport.sendText(ctx.chatId, text);
    }
  } catch (e) {
    console.error(`[orders] تعذّر الردّ على ${transport.name}:`, e?.message);
  }
}

/**
 * يعالج رسالة قد تكون طلبية. يُستدعى بعد حلّ الحساب المربوط وحارس التكرار.
 *
 * @param {object}   p
 * @param {object}   p.transport     عقد المنصة أعلاه
 * @param {object}   p.link          صف الربط (نحتاج orderTextMode منه)
 * @param {object}   p.user          صف User الكامل للحساب المربوط
 * @param {string}   p.chatId
 * @param {string}  [p.chatTitle]
 * @param {number}  [p.messageId]    رسالة المستخدم (للتشخيص فقط)
 * @param {string}  [p.senderName]   من كتب الطلبية فعلاً في الكروب
 * @param {string}  [p.text]         النص أو كابشن الصورة
 * @param {any[]}   [p.mediaRefs]    مراجع صور يفهمها transport.downloadMedia
 * @param {boolean} [p.isReplyToBot]
 * @param {{id?:string|number, text?:string}} [p.quoted]  الرسالة التي ردّ عليها المرسل
 *        (ردّ «اضافة» على طلبية سابقة ⇒ صيدليتها ومنطقتها ومذخرها)
 * @param {string|number} [p.editOf]  الرسالة الأصلية إن كانت هذه نسخة معدّلة منها
 * @returns {Promise<boolean>} true إذا عُوملت الرسالة كطلبية (أي استُهلكت)
 */
export async function handleIncomingOrderMessage({
  transport, link, user, chatId, chatTitle = null, messageId = null,
  senderName = null, senderId = null, text = '', mediaRefs = [], isReplyToBot = false,
  quoted = null, editOf = null,
}) {
  // زرّا الكروب: «تحليل النصوص» (aiMode) للنص، و«تحليل الصور» (imageMode) للصورة/PDF —
  // كلٌّ مستقل. ربط بلا العمودين (فايبر/واتساب فردي) = both، والصور تتبع aiMode القديم.
  const aiMode = link?.aiMode || 'both';
  const imageMode = effectiveImageMode(link);
  // صورة + طلبية مكتوبة معها («Amoklavin ES ⏎ 30 قطعة ⏎ صيدلية …») والصور مطفأة ⇒
  // تُقرأ الكتابة وحدها بمسار النص (المحلل/الذكاء حسب aiMode) وتُترك الصورة.
  if (mediaRefs.length && imageMode === 'off' && aiMode !== 'off' && String(text ?? '').trim()) mediaRefs = [];
  const hasMedia = mediaRefs.length > 0;
  if (hasMedia ? imageMode === 'off' : aiMode === 'off') return false;
  const modelMode = imageModelMode(imageMode);
  // «مبيعي …» نيّة صريحة تسبق مسار الطلبيات، فلا تدخل ملف الكوديشن حتى في وضع «كل الرسائل».
  if (link?.orderTextMode !== 'off' && hasPersonalSaleTrigger(text)) {
    return handleRepSaleMessage({ transport, user, chatId, senderName, senderId, text, mediaRefs, aiMode, modelMode });
  }
  // رسالة عُدِّلت بعد قراءتها (المندوب أضاف اسم الصيدلية لاحقاً، 2026-11-23): قراءتها
  // المعلَّقة تُستبدل بقراءة النصّ الجديد. كابشن صورة: التعديل لا يحمل الصورة ⇒ تُطبَّق
  // ترويسة الكابشن الجديد على الصفوف المقروءة من الصورة.
  let superseded = [];
  if (editOf != null) {
    superseded = await findPendingByMessage(chatId, editOf).catch(() => []);
    const photos = superseded.filter(p => p.kind !== 'text');
    if (photos.length) {
      try { await applyCaptionEdit(photos, text); }
      catch (e) { console.error('[orders] تعديل كابشن:', e?.message); }
      return true;
    }
  }
  if (!isOrderTrigger(text, link?.orderTextMode, { isReplyToBot, hasMedia })) return false;
  const toCondition = userFeatureOn(user, BOT_TO_CONDITION);
  const toRepOrders = hasMedia && mediaRefs.length === 1 && !FORCE_SALE_RE.test(String(text ?? ''))
    && userFeatureOn(user, BOT_TO_REP_ORDERS, { optIn: true });
  // لا مسار مفعّل لهذه الرسالة ⇒ ليست لنا (ولا نصرف قراءة ذكاء عليها)
  if (!toCondition && !toRepOrders) return false;

  // نيّة صريحة (كلمة «طلبية» أو ردّ على البوت) مقابل رسالة التقطها وضع «كل
  // الرسائل». الفرق يحكم مدى ثرثرة البوت:
  //  • صريحة → «⏳» فوراً وردّ على كل حال، حتى حين لا يجد أصنافاً.
  //  • غير صريحة → **صمت تام** ما لم يُستخرج شيء فعلاً. وإلا لامتلأ كروب المبيعات
  //    بردود «لم أتعرّف على أصناف» على كل رسالة فيها رقم.
  const explicit = isExplicitOrderIntent(text, { isReplyToBot });
  const ctx = { chatId, messageId: null };
  if (explicit) {
    try {
      ctx.messageId = await transport.sendText(chatId, '⏳ جاري قراءة الطلبية…');
    } catch (e) {
      console.error(`[orders] تعذّر إرسال رسالة الانتظار على ${transport.name}:`, e?.message);
    }
  }

  try {
    let rows = [];
    let imageBuffers = [];
    let readBy = hasMedia ? 'ai' : null;
    // ردّ على طلبية سابقة («اضافة ⏎ Azitro syr 20+20»، كربلاء 2026-11-23): الأصناف من
    // الردّ، والصيدلية/المنطقة/المذخر من الرسالة المقتبسة حين لا يكتبها الردّ.
    const fallbackHeader = await quotedOrderHeader(chatId, quoted);

    if (hasMedia) {
      imageBuffers = (await Promise.all(
        mediaRefs.map(ref => transport.downloadMedia(ref).catch(err => {
          console.error('[orders] تعذّر تنزيل صورة:', err?.message);
          return null;
        })),
      )).filter(Boolean);

      if (!imageBuffers.length) {
        // فشل تنزيل يُبلَّغ عنه دائماً: المستخدم أرسل صورة فعلاً وينتظر نتيجة.
        await reply(transport, ctx, '⚠️ تعذّر تنزيل الصورة من المحادثة — أعد إرسالها.');
        return true;
      }

      // صورة فاتورة/طلبية = بالضبط ما كُتب له extractInvoiceRows (بصناديق
      // التكبير)، فيُعاد استخدامه كما هو والكابشن يمرّ كسياق مساعد.
      // فاتورة تجهيز لطلبية مذاخر معروفة سلفاً (رقمها مع الصورة «#16»)، أو حساب لا يذهب للكوديشن
      // أصلاً: يكفي الأصناف والكميات — بلا تدقيق اسم الصيدلية (مثل فاتورة كروب المذخر).
      const knownOrder = toRepOrders && imageBuffers.length === 1 && (repOrderIdIn(text) || !toCondition);
      rows = await extractInvoiceRows(
        imageBuffers.map(b => ({ mimeType: 'image/jpeg', base64: b.toString('base64') })),
        { extraContext: String(text ?? '').trim() || undefined, budgetMs: BOT_READ_BUDGET_MS,
          purpose: knownOrder ? 'compare' : 'sales', modelMode,
          logContext: { source: transport.name, userId: user.id, userName: user.displayName || user.username, senderName, chatTitle } },
      );
      // الكابشن المكتوب («ص احمد الشيباني» / «م الضرغام او …») يحسم الصيدلية والمذخر على
      // قراءة الصورة (#228: قُرئت «م . ضرغام» صيدليةً و«الخليج» منطقةً). الأصناف من الصورة.
      if (rows.length && String(text ?? '').trim()) {
        try { await applyTextParse(rows, String(text), { headerOnly: true }); }
        catch (e) { console.error('[orders] ترويسة الكابشن:', e?.message); }
      }
    } else {
      // منصّة تعيد الفاشل (onFailed) تحتاج تمييز تعطّل الذكاء عن «ليست طلبية»
      ({ rows, readBy } = await readTextOrderLogged(text, {
        mode: aiMode, throwOnAiFailure: Boolean(transport.onFailed), fallbackHeader,
        ctx: { source: transport.name, userId: user.id, userName: user.displayName || user.username, senderName, chatTitle },
      }));
    }
    // قراءة الذكاء/الصورة لا تعرف الاقتباس: الخانات الفارغة (أو «اضافة» قُرئت صيدليةً) تُملأ منه.
    if (fallbackHeader) {
      for (const r of rows) {
        const ph = String(r.pharmacy ?? '').trim();
        if (ph && !hasAdditionLine(ph)) continue;
        r.pharmacy = fallbackHeader.pharmacy;
        if (!String(r.area ?? '').trim() && fallbackHeader.area) r.area = fallbackHeader.area;
        if (!String(r.warehouse ?? '').trim() && fallbackHeader.warehouse) r.warehouse = fallbackHeader.warehouse;
      }
    }

    // مطابقة الأصناف بكتالوج المستخدم وتعبئة الشركة والسعر — لكلا المسارين
    // (نصّ وصورة) كي لا يفترق سلوكهما. لا يرمي ولا يحفظ شيئاً.
    await enrichRowsFromCatalog(rows, user.id);
    // طلبية بلا منطقة في كروب يسمّي منطقته/محافظته («ديوانية مكتب النسق») ← منطقة الكروب.
    // قبل مطابقة الصيدلية كي تُطابَق داخل تلك المنطقة لا بصيدلية بنفس الاسم في بغداد.
    // محافظة الكروب المعيَّنة في «رقم الكروبات» (وإلا من اسمه) تحكم المنطقة والمندوبين معاً.
    const province = await groupProvinceOf({ chatId, chatTitle, link });
    await fillAreaFromGroup(rows, chatTitle, province);
    // الصيدلية/المنطقة المقروءة ← الأسماء القانونية من الماستر أدمن («منصور» ←
    // «المنصور»). قبل التخمين لأن المندوب العلمي يُستنتج من المنطقة.
    await matchInvoiceCustomers(rows);
    // التخمين بعد المطابقة لأنه يعتمد على معرّف الصنف وشركته العلمية.
    await attachScientificRepGuess(rows, user, { province });
    // بديل التخمين: الصفوف التي لم تُحسم من المنطقة/الشركة/الصنف تُسجَّل باسم المندوب
    // الذي أرسلها فعلاً إن كان مربوطاً بحسابه من لوحة الماستر أدمن (👥 الأعضاء).
    // لا تَطغى على تخمين حُسم، ولا تُطبَّق إن لم يوجد ربط.
    if (rows.length && transport.resolveSenderRep && senderId != null) {
      try {
        const senderRep = await transport.resolveSenderRep(chatId, senderId);
        if (senderRep) {
          for (const row of rows) {
            if (repSlotOpen(row)) { row.scientificRep = senderRep.name; row._repSource = 'sender'; delete row._repPick; delete row._repNote; }
          }
        }
      } catch (e) {
        console.error('[orders] تعذّر حلّ مندوب المرسل:', e?.message);
      }
    }
    // رقم غير مربوط: اسم المرسل في واتساب/تلكرام («Ameer Madher») ← المندوب المسجّل
    // بنفس الاسم («امير مضر») في محافظة الكروب. للصفوف غير المحسومة فقط.
    await fillRepFromSenderName(rows, { user, senderName, chatTitle, province });
    // لا منطقة من النص ولا من الكروب ← محافظة المندوب (إن كان في محافظة واحدة).
    await fillAreaFromRep(rows, { user });
    // المنطقة = اسم المحافظة، والمذخر = اسمه في قاعدة المذاخر (2026-12-22).
    await canonicalizeOrderHeader(rows, { chatTitle, user, province });

    if (!rows.length) {
      // صورة مُرسَلة عمداً تستحق ردّاً حتى بلا كلمة مفتاحية؛ أما نصّ التقطه وضع
      // «كل الرسائل» فيُترك بصمت — دردشة عادية لا تحتاج اعتذاراً من البوت.
      if (explicit || hasMedia) {
        await reply(transport, ctx,
          '⚠️ لم أتعرّف على أصناف وكميات في هذه الرسالة.\n'
          + 'اكتب الطلبية بسطر لكل صنف مع كميته، مثال:\n'
          + 'صيدلية النور - الكرخ\nبانادول 5 علبة');
      }
      return true;
    }

    // فاتورة تجهيز لطلبية مذاخر؟ (الصورة قُرئت أعلاه مرة واحدة لكلا المسارين)
    if (toRepOrders && imageBuffers.length === 1) {
      const forcedOrderId = repOrderIdIn(text);
      let match = null;
      try {
        match = await matchBotInvoice(user.id, rows, { forcedOrderId });
      } catch (e) {
        console.error('[orders] مطابقة فاتورة البوت بطلبيات المذاخر:', e?.message);
      }
      if (match) {
        const r = await attachBotInvoice(user.id, match, imageBuffers[0]);
        try { await transport.onAttached?.(); } catch (e) { console.error('[orders] onAttached:', e?.message); }
        const o = match.order;
        await reply(transport, ctx,
          `🧾 فاتورة تجهيز — ثُبّتت على طلبية المذاخر #${o.id}`
          + `${o.pharmacyName ? ` (${o.pharmacyName})` : ''} عند ${r.warehouseName || 'المذخر'}`
          + `\nطابقت ${r.matchedLines}/${r.totalLines} صنف — ${r.complete ? '✅ الطلبية مكتملة التجهيز' : r.outcome === 'partial' ? '⚠️ تجهيز جزئي' : 'سُجّل التجهيز'}`
          + (r.awaitingName ? `\nℹ️ المذخر حسب اسمه المطبوع في الفاتورة — الطلبية كانت مُرسلة لـ ${r.awaitingName}.` : '')
          + `\nإن كانت مبيعات لا تجهيزاً: أعد إرسالها واكتب معها «مبيعات».`);
        return true;
      }
      if (forcedOrderId) {
        await reply(transport, ctx, `⚠️ لم أجد أصناف طلبية المذاخر #${forcedOrderId} في هذه الفاتورة (أو الطلبية ليست ضمن طلبياتك). ثبّتها من صفحة «طلبيات المذاخر».`);
        return true;
      }
      if (!toCondition) {
        await reply(transport, ctx, '⚠️ لم تطابق الفاتورة أي طلبية مذاخر مفتوحة. أعد إرسالها مع رقم الطلبية (مثل «#16»)، أو ثبّتها من صفحة «طلبيات المذاخر».');
        return true;
      }
      // لم تطابق ⇒ مبيعات للكوديشن كالمعتاد
    }

    const newIds = [];
    const msg = await ingestBotOrder({
      user,
      source: transport.name,
      chatId, chatTitle, senderName,
      kind: hasMedia ? 'photo' : 'text',
      sourceText: String(text ?? '').trim() || null,
      rows,
      imageBuffers,
      mediaKeys: mediaRefs.map(r => (typeof r === 'string' ? r : JSON.stringify(r))),
      sourceMessageId: editOf ?? messageId,
      maxPending: transport.maxPending,
      readBy,
      idsOut: newIds,
      // طلبية مشكوك بقراءتها (كمية/صنف ناقص) لا تُرسَل للمذخر قبل أن يصحّحها المراجِع.
      ...(readBy === 'review' ? { dispatch: false } : {}),
    });
    // القراءة الجديدة دخلت الطابور ⇒ قراءة النصّ قبل التعديل تُحذف (لا طلبيتان لرسالة واحدة).
    if (superseded.length) {
      const n = await dropSupersededPending(superseded, newIds).catch(e => { console.error('[orders] حذف القراءة القديمة:', e?.message); return 0; });
      if (n) console.log(`[orders] رسالة معدّلة في ${chatTitle || chatId}: استُبدلت ${n} طلبية بالقراءة الجديدة #${newIds.join(',')}`);
    }
    // خطّاف اختياري للمنصّة (كروبات «رقم الكروبات» تعدّ ما دخل الطابور) — لا يرمي
    try { await transport.onQueued?.(); } catch (e) { console.error('[orders] onQueued:', e?.message); }
    // تنبيه مبكر: الطلبية نفسها محفوظة سابقاً في ملف الكوديشن؟ (لا يمنع الطابور —
    // القرار للمراجِع في التطبيق، حيث تُعلَّم الصفوف المكررة أيضاً.)
    let dupNote = '';
    try {
      const dup = await checkManualDuplicates({
        rows: rows.map(r => ({ ...r, group: r._imageIndex != null ? `img${r._imageIndex}` : 'order' })),
        target: { condition: true }, userId: await resolveSharedConditionOwner(user), receivedAt: new Date(),
      });
      dupNote = duplicateWarningText(dup);
    } catch (e) {
      console.error('[orders] تعذّر فحص التكرار:', e?.message);
    }
    const reviewNote = readBy === 'review' ? '\n⚠️ لم تُقرأ كاملة — تُكمَّل الخانات الناقصة في التطبيق.' : '';
    await reply(transport, ctx, msg + reviewNote + dupNote);
  } catch (err) {
    // نصّ AppError التشغيلي مفهوم للمستخدم ويُعرَض كما هو؛ غيره يُخفى كي لا يصل
    // stack trace إلى كروب مبيعات. نفس نمط handleCallbackQuery في تلكرام.
    console.error('[orders] فشل استقبال الطلبية:', err);
    // المنصّة الصامتة (كروبات «رقم الكروبات») تحفظ الرسالة وتعيدها لاحقاً
    try { transport.onFailed?.(err); } catch { /* تشخيص فقط */ }
    // الأخطاء الفعلية تُبلَّغ دائماً — صمتٌ هنا يعني طلبية ضاعت بلا أن يعلم أحد.
    await reply(transport, ctx,
      `⚠️ ${err?.isOperational ? err.message : 'تعذّر قراءة الطلبية. جرّب إعادة إرسالها، أو أدخلها يدوياً من التطبيق.'}`);
  }
  return true;
}

// ─── «كشف» — صورة جدول التحليل عند الطلب فقط ────────────────────────────────
// (طلب صاحب المشروع 2026-10-19) الصورة لا تُرسَل تلقائياً بعد التحليل، بل حين
// يكتب أحد في الكروب «كشف» — ولو كان الكروب صامتاً: الكلمة طلب صريح.
// «كشف» ردّاً على رسالة الطلبية (أو ردّ البوت عليها) ← تلك الطلبية؛ «كشف 88» ←
// الطلبية 88؛ «كشف» وحدها ← **كل** الطلبيات المعلَّقة في الكروب (صور متتالية
// بحدّ 40 صنفاً للصورة، بلا شطر طلبية بين صورتين).
const REVEAL_RE = /^\s*كشف(?:\s*#?\s*(\d+))?\s*[.!؟?]*\s*$/;

/** null إن لم تكن الرسالة أمر «كشف»، وإلا { orderId|null }. */
export function parseRevealCommand(text) {
  const m = String(text ?? '').match(REVEAL_RE);
  return m ? { orderId: m[1] ? Number(m[1]) : null } : null;
}

/**
 * يرسل صورة الجدول للطلبية المقصودة. الإرسال بـforce (تخطّي وضع الصمت). لا يرمي.
 */
export async function handleRevealCommand({ transport, chatId, orderId = null, messageId = null, replyToMessageId = null, replyText = '' }) {
  try {
    const found = await findPendingOrderForReveal({ chatId, orderId, replyToMessageId, replyText });
    if (!found || !found.rows.length) {
      await transport.sendText(chatId, orderId
        ? `⚠️ لا توجد طلبية #${orderId} بانتظار المراجعة في هذا الكروب (ربما حُفظت أو أُلغيت).`
        : '⚠️ لا توجد طلبية بانتظار المراجعة لهذا الطلب (ربما حُفظت أو أُلغيت).', { force: true });
      return;
    }
    const pages = paginateOrderRows(found.rows);
    for (let p = 0; p < pages.length; p++) {
      const pageIds = [...new Set(pages[p].map(r => r._orderId))];
      // العنوان يبدأ بعربي ولا ينتهي بلاتيني (فخّ اتجاه السطر في resvg).
      const title = found.all
        ? `كشف الطلبيات بانتظار التأكيد${pages.length > 1 ? ` — صورة ${p + 1} من ${pages.length}` : ''}`
        : `كشف الطلبية رقم ${pageIds.join(' و ')}`;
      const png = await renderOrderTablePng(pages[p], {
        title,
        footer: 'هذه قراءة الذكاء الاصطناعي قبل تدقيق المدير — إن وجدت خطأ فاكتبه هنا',
      });
      await transport.sendPhoto(chatId, png, { replyTo: p === 0 ? messageId : null, force: true });
    }
  } catch (e) {
    console.error('[orders] تعذّر تنفيذ «كشف»:', e?.message);
  }
}

/**
 * «مبيعي …» من البوت: نفس استخراج الطلبية (نص أو صورة + مطابقة الكتالوج والصيدلية) لكن الصفوف
 * تُسجَّل في «مبيعات المندوبين» لا طابور الطلبيات. الكلمة نيّة صريحة فيردّ البوت على كل حال.
 * لا يرمي — نفس عقد handleIncomingOrderMessage.
 */
async function handleRepSaleMessage({ transport, user, chatId, senderName = null, senderId = null, text = '', mediaRefs = [], aiMode = 'both', modelMode = null }) {
  const ctx = { chatId, messageId: null };
  try {
    ctx.messageId = await transport.sendText(chatId, '⏳ جاري تسجيل مبيعك…');
  } catch (e) {
    console.error(`[rep-sales] تعذّر إرسال رسالة الانتظار على ${transport.name}:`, e?.message);
  }

  try {
    const body = stripPersonalSaleTrigger(text);
    let rows = [];
    let imageBuffers = [];
    if (mediaRefs.length) {
      imageBuffers = (await Promise.all(
        mediaRefs.map(ref => transport.downloadMedia(ref).catch(() => null)),
      )).filter(Boolean);
      if (!imageBuffers.length) {
        await reply(transport, ctx, '⚠️ تعذّر تنزيل الصورة من المحادثة — أعد إرسالها.');
        return true;
      }
      rows = await extractInvoiceRows(
        imageBuffers.map(b => ({ mimeType: 'image/jpeg', base64: b.toString('base64') })),
        { extraContext: body || undefined, budgetMs: BOT_READ_BUDGET_MS, modelMode,
          logContext: { source: `${transport.name} (مبيعي)`, userId: user.id, userName: user.displayName || user.username, senderName } },
      );
    } else if (body) {
      // «مبيعي» يُحفظ مباشرة بلا شاشة مراجعة ⇒ لا قراءة «للمراجعة» بكميات فارغة.
      ({ rows } = await readTextOrderLogged(body, {
        mode: aiMode, throwOnAiFailure: Boolean(transport.onFailed), allowReview: false,
        ctx: { source: `${transport.name} (مبيعي)`, userId: user.id, userName: user.displayName || user.username, senderName },
      }));
    }

    await enrichRowsFromCatalog(rows, user.id);
    await matchInvoiceCustomers(rows);

    if (!rows.length) {
      await reply(transport, ctx,
        '⚠️ لم أتعرّف على أصناف وكميات. اكتب المبيع بسطر لكل صنف، مثال:\n'
        + 'مبيعي\nصيدلية النور - الكرخ\nبانادول 5 علبة');
      return true;
    }

    let senderRep = null;
    if (transport.resolveSenderRep && senderId != null) {
      try {
        senderRep = await transport.resolveSenderRep(chatId, senderId);
      } catch (e) {
        console.error('[rep-sales] تعذّر حلّ مندوب المرسل:', e?.message);
      }
    }
    const msg = await ingestBotRepSales({
      user, senderRep, senderName,
      sourceText: String(text ?? '').trim() || null,
      mediaKeys: mediaRefs.map(r => (typeof r === 'string' ? r : JSON.stringify(r))),
      rows, imageBuffers,
    });
    try { await transport.onQueued?.(); } catch (e) { console.error('[rep-sales] onQueued:', e?.message); }
    await reply(transport, ctx, msg);
  } catch (err) {
    console.error('[rep-sales] فشل تسجيل مبيع البوت:', err);
    // المنصّة الصامتة تحفظ الرسالة وتعيدها لاحقاً، وبصمة الرسالة تمنع تكرارها.
    try { transport.onFailed?.(err); } catch { /* تشخيص فقط */ }
    await reply(transport, ctx,
      `⚠️ ${err?.isOperational ? err.message : 'تعذّر تسجيل المبيع. جرّب إعادة إرساله، أو أدخله من صفحة «مبيعات المندوبين».'}`);
  }
  return true;
}
