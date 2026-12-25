// ════════════════════════════════════════════════════════════════════════════
// provinceAreaFix.js — تطبيق قاعدة provinceAreaMatch على صفوف ملف المسوقين المحفوظة سابقاً (مرة واحدة،
// 2026-12-20). لكل صف: نص المنطقة كما ورد في الملف ← منطقة من مناطق محافظته، وإلا اسم المحافظة.
// النص القديم يُحفظ في rawData._areaBefore ويبقى المصدر عند إعادة التشغيل (بعد اعتماد مناطق جديدة
// في صفحة المناطق يُعاد التشغيل فتنتقل الطلبيات من اسم المحافظة إلى منطقتها). تشغيل على السيرفر:
//   node -e "import('./server/lib/provinceAreaFix.js').then(m=>m.fixSavedProvinceAreas({dryRun:true})).then(r=>{console.log(JSON.stringify(r,null,1));process.exit(0)})"
// ════════════════════════════════════════════════════════════════════════════
import prisma from './prisma.js';
import { CONDITION_VARIANT } from './saleFingerprint.js';
import { isProvinceUploadRow } from './provinceConditionPurge.js';
import { loadProvinceAreaIndex, matchProvinceArea } from './provinceAreaMatch.js';
import { normalizeAreaName } from './itemResolver.js';
import { findOrCreateArea } from '../modules/sales/sales.repository.js';

const AREA_HEADER = 'المنطقة'; // ترويسة ميركاتو التي يكتبها insertManualSales

export async function fixSavedProvinceAreas({ dryRun = true } = {}) {
  const index = await loadProvinceAreaIndex();
  const files = await prisma.uploadedFile.findMany({ where: { isCumulative: true, mergeGroup: { endsWith: `|${CONDITION_VARIANT}` } }, select: { id: true, userId: true } });
  const provinces = await prisma.province.findMany({ select: { id: true, name: true } });
  const provId = new Map(provinces.map(p => [p.name, p.id]));
  const areaCache = new Map();
  const changes = [];
  let scanned = 0;
  for (const f of files) {
    let cursor = 0;
    for (;;) {
      const rows = await prisma.sale.findMany({
        where: { uploadedFileId: f.id, id: { gt: cursor }, rawData: { contains: '"source":"warehouse-gap-template"' } },
        orderBy: { id: 'asc' }, take: 2000,
        select: { id: true, rawData: true, area: { select: { name: true } }, representative: { select: { name: true } } },
      });
      if (!rows.length) break;
      cursor = rows[rows.length - 1].id;
      for (const s of rows) {
        let raw; try { raw = JSON.parse(s.rawData || '{}'); } catch { continue; }
        if (!isProvinceUploadRow(raw, s.representative?.name) || !raw.province) continue;
        scanned++;
        const ctx = index.areasOf(raw.province);
        if (!ctx) continue;
        const text = String(raw._areaBefore ?? raw[AREA_HEADER] ?? s.area?.name ?? '').trim();
        const cur = s.area?.name ?? '';
        const target = matchProvinceArea(text === 'غير محدد' ? '' : text, ctx.areas) ?? ctx.province;
        if (normalizeAreaName(target) === normalizeAreaName(cur)) continue;
        changes.push({ id: s.id, fileId: f.id, ownerId: f.userId, province: ctx.province, from: cur, text, to: target, raw });
      }
    }
  }
  const summary = {};
  for (const c of changes) { const k = `${c.province}: ${c.to}`; summary[k] = (summary[k] ?? 0) + 1; }
  const samples = changes.slice(0, 25).map(c => `${c.province} | «${c.text}» → «${c.to}»`);
  if (dryRun) return { scanned, changes: changes.length, summary, samples };

  let done = 0;
  for (const c of changes) {
    const key = `${c.ownerId}|${c.province}|${c.to}`;
    if (!areaCache.has(key)) areaCache.set(key, (await findOrCreateArea(c.to, c.ownerId, provId.get(c.province) ?? null, { create: true })).id); // اسم معتمد أو مركز المحافظة
    const raw = { ...c.raw, _areaBefore: c.raw._areaBefore ?? c.text, [AREA_HEADER]: c.to };
    await prisma.sale.update({ where: { id: c.id }, data: { areaId: areaCache.get(key), rawData: JSON.stringify(raw) } });
    done++;
  }
  console.log(`[province-area-fix] updated ${done} rows`);
  return { scanned, updated: done, summary };
}
