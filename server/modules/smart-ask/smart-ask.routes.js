/**
 * Smart Ask — «اسأل بياناتك». المصادقة موروثة من app.use('/api', requireAuth)،
 * والميزة (smart_ask، اشتراك) والدور يُتحقَّق منهما هنا.
 */
import { Router } from 'express';
import { friendlyAiError } from '../../lib/geminiAi.js';
import { ask, canUse, loadUser } from './smart-ask.service.js';
import { AskError } from './smart-ask.data.js';

const router = Router();
const busy = new Set(); // سؤال واحد لكل حساب في الوقت نفسه

router.post('/', async (req, res) => {
  const uid = req.user?.id;
  let mine = false;
  try {
    const user = uid ? await loadUser(uid) : null;
    if (!canUse(user)) return res.status(403).json({ error: 'صفحة «اسأل بياناتك» غير مفعّلة لحسابك.' });
    const question = String(req.body?.question ?? '').trim().slice(0, 1500);
    if (question.length < 2) return res.status(400).json({ error: 'اكتب ماذا تريد.' });
    if (busy.has(uid)) return res.status(429).json({ error: 'سؤالك السابق ما زال قيد التنفيذ.' });
    busy.add(uid); mine = true;
    const history = (Array.isArray(req.body?.history) ? req.body.history : []).slice(-3).map(h => ({
      q: String(h?.q ?? '').slice(0, 600),
      asked: h?.asked ? String(h.asked).slice(0, 400) : null,
      plan: h?.plan && JSON.stringify(h.plan).length < 6000 ? h.plan : null,
    })).filter(h => h.q);
    res.json({ success: true, data: await ask(user, question, history) });
  } catch (e) {
    if (e instanceof AskError) return res.json({ success: true, data: { status: 'unsupported', message: e.message, options: [] } });
    console.error('[smart-ask]', e);
    const ai = e?.kind || /^AI |GEMINI/.test(String(e?.message));
    res.status(500).json({ error: ai ? friendlyAiError(e) : 'تعذّر تنفيذ الطلب. حاول مجدداً أو غيّر الصياغة.' });
  } finally { if (mine) busy.delete(uid); }
});

export default router;
