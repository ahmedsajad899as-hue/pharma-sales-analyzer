// ════════════════════════════════════════════════════════════════════════════
// edit-crypto.js — فكّ تعديلات الرسائل المشفّرة (نقي: بلا Baileys وبلا شبكة).
// اختباره: npm run test:wa-groups
//
// واتساب صار يرسل «تعديل الرسالة» كـ secretEncryptedMessage (النوع 2 = MESSAGE_EDIT) مشفّراً
// بسرّ الرسالة الأصلية (messageContextInfo.messageSecret)، وBaileys rc14 لا يفكّه فكان يضيع
// بصمت: المندوب يضيف اسم الصيدلية بالتعديل ولا يصل (2026-12-16: 0 تعديل من 334 رسالة).
// لذلك يُحفظ سرّ كل رسالة عند وصولها، على القرص كي يُفكّ التعديل بعد إعادة التشغيل.
// الصيغة من whatsmeow (msgsecret.go): HKDF-SHA256(السرّ، info = معرّف الأصل + كاتبه +
// المعدِّل + «Message Edit») ثم AES-256-GCM بلا AAD.
// ════════════════════════════════════════════════════════════════════════════

import fs from 'fs';
import path from 'path';
import crypto from 'crypto';

export const SECRET_ENC_MESSAGE_EDIT = 2;
// التعديل مسموح 15 دقيقة، لكنه قد يصلنا متأخراً بعد انقطاع (نفس حدّ رسائل الانقطاع).
const SECRET_TTL_MS = 48 * 60 * 60 * 1000;

/** أسرار الرسائل: معرّف الرسالة ← { s: السرّ base64، by: صيغ معرّف الكاتب، at }. */
export function createSecretStore(file, { ttlMs = SECRET_TTL_MS, now = () => Date.now() } = {}) {
  let items = {};
  try { items = JSON.parse(fs.readFileSync(file, 'utf8')) || {}; } catch { items = {}; }
  return {
    get: (id) => (Object.hasOwn(items, id) ? items[id] : null),
    add: (id, secret, by) => {
      if (!id || !secret?.length) return;
      const t = now();
      items[id] = { s: Buffer.from(secret).toString('base64'), by: by.filter(Boolean), at: t };
      for (const [k, v] of Object.entries(items)) if (t - v.at > ttlMs) delete items[k];
      try {
        fs.mkdirSync(path.dirname(file), { recursive: true });
        fs.writeFileSync(file, JSON.stringify(items), { mode: 0o600 });
      } catch (e) { console.error('[wa-groups] حفظ أسرار الرسائل:', e.message); }
    },
    clear: () => { items = {}; },
  };
}

export function editKey(secret, originalId, author, editor) {
  const info = Buffer.from(`${originalId}${author}${editor}Message Edit`);
  return Buffer.from(crypto.hkdfSync('sha256', secret, Buffer.alloc(0), info, 32));
}

/**
 * يفكّ محتوى التعديل. المعرّف قد يكون رقماً أو LID حسب وضع الكروب، والتشفير مربوط بالصيغة
 * التي استعملها هاتف المعدِّل — تُجرَّب التراكيب، وتحقّق GCM يرفض الخاطئ.
 * @returns {Buffer|null} رسالة protobuf، أو null إن لم تنجح أي تركيبة
 */
export function decryptEdit({ encPayload, encIv }, { secret, originalId, authors, editors }) {
  const data = Buffer.from(encPayload || []);
  if (data.length <= 16) return null;
  for (const author of new Set(authors.filter(Boolean))) {
    for (const editor of new Set(editors.filter(Boolean))) {
      try {
        const d = crypto.createDecipheriv('aes-256-gcm', editKey(secret, originalId, author, editor), Buffer.from(encIv));
        d.setAuthTag(data.subarray(-16));
        return Buffer.concat([d.update(data.subarray(0, -16)), d.final()]);
      } catch { /* تركيبة أخرى */ }
    }
  }
  return null;
}
