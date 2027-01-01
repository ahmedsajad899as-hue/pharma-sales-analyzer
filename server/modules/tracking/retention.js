// الحذف التلقائي المعلَن في سياسة الخصوصية (public/privacy.html): نقاط موقع المندوبين
// بعد 90 يوماً، وتسجيلات محاكاة الزيارة بعد 30 يوماً، وبلاغات ردود الذكاء بعد سنة. أي تغيير للمدة هنا يُغيَّر هناك.
import prisma from '../../lib/prisma.js';
import { pruneReports } from '../ai-reports/ai-reports.routes.js';
import { pruneAudio } from '../roleplay/roleplay.service.js';

export const LOCATION_DAYS = 90;
const DAY = 86400_000;

export async function pruneLocationPoints(now = Date.now()) {
  const { count } = await prisma.repLocationPoint.deleteMany({
    where: { trackedAt: { lt: new Date(now - LOCATION_DAYS * DAY) } },
  });
  return count;
}

async function run() {
  try {
    const n = await pruneLocationPoints();
    if (n) console.log(`✓ حُذفت ${n} نقطة موقع أقدم من ${LOCATION_DAYS} يوماً`);
  } catch (e) { console.error('[retention] location:', e?.message); }
  try { await pruneReports(); } catch (e) { console.error('[retention] ai-reports:', e?.message); }
  try { await pruneAudio(); } catch (e) { console.error('[retention] audio:', e?.message); }
}

let timer = null;
export function startRetention() {
  if (timer) return;
  timer = setInterval(run, DAY);
  timer.unref?.();
  setTimeout(run, 5 * 60_000).unref?.(); // بعد الإقلاع بخمس دقائق كي لا يزاحمه
}
