// ════════════════════════════════════════════════════════════════════════════
// areaOrigins.js — «من أين جاءت هذه المنطقة؟» لصفحة المناطق عند السوبر أدمن.
// ────────────────────────────────────────────────────────────────────────────
// المنطقة لا تحفظ مصدر إنشائها (تُنشأ من مسارات كثيرة عبر areaResolver.js).
// فنستنتج المصدر من السجلات المرتبطة بها فعلاً، وهذا يعمل للمناطق القديمة
// والجديدة معاً:
//   • مبيعات  → نوع الملف: ميركاتو / مكتب / كونديشن / ارجاع / إدخال يدوي،
//               مع المندوب (MedicalRepresentative) والصيدلية (Customer).
//   • زيارات أطباء وصيدليات → مصدر الدفعة: دوفايد / ملف زيارات / تيليجرام /
//               من التطبيق، مع المندوب العلمي واسم الطبيب أو الصيدلية.
//   • أطباء بلا زيارات وصيدليات مسجّلة، وسجلات السيرفي (بالاسم نصّاً).
// أقدم مجموعة (بوقت إدخال السجل createdAt) تُعدّ «الأصل» — هي ما أنشأ المنطقة.
// ════════════════════════════════════════════════════════════════════════════

import { Prisma } from '@prisma/client';
import prisma from './prisma.js';
import { normalizeAreaName } from './itemResolver.js';
import { CONDITION_VARIANT } from './saleFingerprint.js';
import { buildKnownAreaLookup } from './areaResolver.js';

const TOP = 5;

const LABELS = {
  mercato: 'ملف ميركاتو', office: 'ملف مكتب', condition: 'ملف الكونديشن',
  returns: 'ملف ارجاع', manual: 'مبيعات يدوية',
  dofied: 'دوفايد', excel: 'ملف زيارات', merged: 'ملف زيارات', telegram: 'تيليجرام', app: 'التطبيق',
  doctor: 'طبيب مسجّل', pharmacy: 'صيدلية مسجّلة', survey: 'السيرفي', field_survey: 'سيرفي المندوب',
};
const TARGET_LABELS = { sale: 'مبيعات', doctorVisit: 'زيارة طبيب', pharmacyVisit: 'زيارة صيدلية', record: 'سجل' };

const conditionLike = `%|${CONDITION_VARIANT}`;
const userLabel = Prisma.sql`COALESCE(NULLIF(u."displayName", ''), u.username)`;

/** يجمع صفوفاً مفصّلة (مصدر × مندوب × مكان × حساب × ملف) في مجموعة واحدة لكل مصدر. */
function fold(rows, target, out) {
  for (const r of rows) {
    const areaId = Number(r.areaId);
    const key = `${target}:${r.kind}`;
    let byKey = out.get(areaId);
    if (!byKey) out.set(areaId, (byKey = new Map()));
    let g = byKey.get(key);
    if (!g) {
      g = { key, kind: r.kind, target, label: LABELS[r.kind] ?? r.kind, targetLabel: TARGET_LABELS[target],
            count: 0, first: null, last: null, reps: new Map(), places: new Map(), accounts: new Map(), files: new Map() };
      byKey.set(key, g);
    }
    const n = Number(r.n) || 0;
    g.count += n;
    const first = r.first ? new Date(r.first) : null;
    const last = r.last ? new Date(r.last) : null;
    if (first && (!g.first || first < g.first)) g.first = first;
    if (last && (!g.last || last > g.last)) g.last = last;
    const bump = (m, v) => { const s = String(v ?? '').trim(); if (s) m.set(s, (m.get(s) ?? 0) + n); };
    bump(g.reps, r.rep); bump(g.places, r.place); bump(g.accounts, r.account); bump(g.files, r.file);
  }
}

const topList = (m) => [...m.entries()].sort((a, b) => b[1] - a[1]).slice(0, TOP).map(([name, n]) => ({ name, n }));

function finalize(byKey) {
  const groups = [...byKey.values()].map(g => ({
    ...g,
    reps: topList(g.reps), places: topList(g.places), accounts: topList(g.accounts), files: topList(g.files),
    repCount: g.reps.size, placeCount: g.places.size,
  }));
  // الأصل = الأقدم إدخالاً؛ والمجموعات بلا وقت (السيرفي) تذهب للنهاية.
  groups.sort((a, b) => (a.first ? a.first.getTime() : Infinity) - (b.first ? b.first.getTime() : Infinity));
  return groups;
}

/**
 * @param {number[]} areaIds
 * @returns {Promise<Map<number, object[]>>} لكل منطقة: مجموعات المصادر مرتّبة، الأولى = الأصل.
 */
export async function getAreaOrigins(areaIds) {
  const ids = [...new Set(areaIds.map(Number).filter(Number.isInteger))];
  const out = new Map();
  if (ids.length === 0) return out;

  const [sales, docVisits, phVisits, doctors, pharmacies, areas, surveyRows, fieldRows] = await Promise.all([
    prisma.$queryRaw`
      SELECT s."areaId" AS "areaId",
        CASE WHEN s."recordType" = 'return' OR f."fileType" = 'returns' THEN 'returns'
             WHEN f.id IS NULL THEN 'manual'
             WHEN f."sourceSystem" = 'mercato' AND f."mergeGroup" LIKE ${conditionLike} THEN 'condition'
             WHEN f."sourceSystem" = 'mercato' THEN 'mercato'
             ELSE 'office' END AS kind,
        r.name AS rep, c.name AS place, ${userLabel} AS account, f."originalName" AS file,
        COUNT(*)::int AS n, MIN(s."createdAt") AS first, MAX(s."createdAt") AS last
      FROM sales s
      LEFT JOIN uploaded_files f ON f.id = s."uploadedFileId"
      LEFT JOIN medical_representatives r ON r.id = s."representativeId"
      LEFT JOIN customers c ON c.id = s."customerId"
      LEFT JOIN users u ON u.id = COALESCE(f."userId", s."userId")
      WHERE s."areaId" = ANY(${ids}::int[])
      GROUP BY 1, 2, 3, 4, 5, 6`,
    prisma.$queryRaw`
      SELECT d."areaId" AS "areaId",
        COALESCE(b.source, CASE WHEN v."visitImportFileId" IS NOT NULL THEN 'excel' ELSE 'app' END) AS kind,
        sr.name AS rep, d.name AS place, ${userLabel} AS account,
        COALESCE(b."originalName", vf."originalName") AS file,
        COUNT(*)::int AS n, MIN(v."createdAt") AS first, MAX(v."createdAt") AS last
      FROM doctor_visits v
      JOIN doctors d ON d.id = v."doctorId"
      LEFT JOIN visit_import_batches b ON b.id = v."visitImportBatchId"
      LEFT JOIN visit_import_files vf ON vf.id = v."visitImportFileId"
      LEFT JOIN scientific_representatives sr ON sr.id = v."scientificRepId"
      LEFT JOIN users u ON u.id = v."userId"
      WHERE d."areaId" = ANY(${ids}::int[]) AND v."isActive" = true
      GROUP BY 1, 2, 3, 4, 5, 6`,
    prisma.$queryRaw`
      SELECT v."areaId" AS "areaId",
        COALESCE(b.source, CASE WHEN v."visitImportFileId" IS NOT NULL THEN 'excel' ELSE 'app' END) AS kind,
        sr.name AS rep, v."pharmacyName" AS place, ${userLabel} AS account,
        COALESCE(b."originalName", vf."originalName") AS file,
        COUNT(*)::int AS n, MIN(v."createdAt") AS first, MAX(v."createdAt") AS last
      FROM pharmacy_visits v
      LEFT JOIN visit_import_batches b ON b.id = v."visitImportBatchId"
      LEFT JOIN visit_import_files vf ON vf.id = v."visitImportFileId"
      LEFT JOIN scientific_representatives sr ON sr.id = v."scientificRepId"
      LEFT JOIN users u ON u.id = v."userId"
      WHERE v."areaId" = ANY(${ids}::int[]) AND v."isActive" = true
      GROUP BY 1, 2, 3, 4, 5, 6`,
    // أطباء بلا أي زيارة فعّالة — أُضيفوا يدوياً أو من سيرفي/استيراد أطباء.
    prisma.$queryRaw`
      SELECT d."areaId" AS "areaId", 'doctor' AS kind, NULL AS rep, d.name AS place,
        ${userLabel} AS account, NULL AS file,
        COUNT(*)::int AS n, MIN(d."createdAt") AS first, MAX(d."createdAt") AS last
      FROM doctors d
      LEFT JOIN users u ON u.id = d."userId"
      WHERE d."areaId" = ANY(${ids}::int[])
        AND NOT EXISTS (SELECT 1 FROM doctor_visits v WHERE v."doctorId" = d.id AND v."isActive" = true)
      GROUP BY 1, 2, 3, 4, 5, 6`,
    prisma.$queryRaw`
      SELECT p."areaId" AS "areaId", 'pharmacy' AS kind, NULL AS rep, p.name AS place,
        ${userLabel} AS account, NULL AS file,
        COUNT(*)::int AS n, MIN(p."createdAt") AS first, MAX(p."createdAt") AS last
      FROM pharmacies p
      LEFT JOIN users u ON u.id = p."userId"
      WHERE p."areaId" = ANY(${ids}::int[])
      GROUP BY 1, 2, 3, 4, 5, 6`,
    prisma.area.findMany({ where: { id: { in: ids } }, select: { id: true, name: true } }),
    // السيرفي يخزّن اسم المنطقة نصّاً بلا areaId — المطابقة بالاسم المطبَّع.
    prisma.masterSurveyDoctor.groupBy({
      by: ['areaName'], where: { areaName: { not: null }, isActive: true }, _count: { _all: true },
    }),
    prisma.$queryRaw`
      SELECT e."areaName" AS "areaName", ${userLabel} AS rep,
        COUNT(*)::int AS n, MIN(e."createdAt") AS first, MAX(e."createdAt") AS last
      FROM rep_field_survey_entries e
      LEFT JOIN users u ON u.id = e."userId"
      GROUP BY 1, 2`,
  ]);

  fold(sales, 'sale', out);
  fold(docVisits, 'doctorVisit', out);
  fold(phVisits, 'pharmacyVisit', out);
  fold(doctors, 'record', out);
  fold(pharmacies, 'record', out);

  if (fieldRows.length) {
    const lookup = await buildKnownAreaLookup();
    const wanted = new Set(ids);
    fold(fieldRows.map(r => ({ ...r, areaId: lookup(r.areaName)?.id, kind: 'field_survey' })).filter(r => wanted.has(r.areaId)), 'record', out);
  }

  const surveyByKey = new Map();
  for (const r of surveyRows) {
    const k = normalizeAreaName(r.areaName || '');
    if (k) surveyByKey.set(k, (surveyByKey.get(k) ?? 0) + r._count._all);
  }
  for (const a of areas) {
    const n = surveyByKey.get(normalizeAreaName(a.name));
    if (!n) continue;
    fold([{ areaId: a.id, kind: 'survey', n }], 'record', out);
  }

  const result = new Map();
  for (const [areaId, byKey] of out) result.set(areaId, finalize(byKey));
  return result;
}

/** ملخص خفيف للبطاقات: الأصل فقط + أسماء المصادر الأخرى. */
export function summarizeOrigins(groups) {
  if (!groups || groups.length === 0) return null;
  const o = groups[0];
  return {
    kind: o.kind, target: o.target, label: o.label, targetLabel: o.targetLabel,
    rep: o.reps[0]?.name ?? null, place: o.places[0]?.name ?? null, account: o.accounts[0]?.name ?? null,
    first: o.first, count: o.count,
    others: groups.slice(1).map(g => g.label),
  };
}
