// ════════════════════════════════════════════════════════════════════════════
// حملة السيرفي الشامل (مثل 15-12) — إدارة الفترة + لوحة المتابعة المباشرة للسوبر أدمن
// ────────────────────────────────────────────────────────────────────────────
// الحملة فترة زمنية فقط؛ لا عمود في السجلات. كل ما في اللوحة يُحسب من:
//   - RepFieldSurveyConfirmation داخل الفترة (تأكيد / مغلق / تعديل)
//   - RepFieldSurveyEntry المُنشأة داخل الفترة (أسماء جديدة)
// «القائمة المعروفة» لكل منطقة = السجلات المُنشأة قبل بداية الحملة؛ تغطيتها =
// كم منها أُكّد أو عُلّم مغلقاً داخل الفترة.
// ════════════════════════════════════════════════════════════════════════════

import prisma from '../../lib/prisma.js';
import { AppError } from '../../middleware/errorHandler.js';
import { ownerGroups, canonicalAreaIdMap } from './rep-field-survey.service.js';

const IDLE_MINUTES = 60; // مندوب بلا نشاط ساعة = تنبيه أثناء الحملة

export async function listCampaigns() {
  return prisma.repSurveyCampaign.findMany({ orderBy: { startsAt: 'desc' } });
}

function parseDate(v, label) {
  const t = Date.parse(String(v ?? ''));
  if (!Number.isFinite(t)) throw new AppError(`${label} غير صالح`, 400, 'VALIDATION_ERROR');
  return new Date(t);
}

export async function saveCampaign(body) {
  const name = String(body?.name ?? '').trim().slice(0, 120);
  if (!name) throw new AppError('اسم السيرفي مطلوب', 400, 'VALIDATION_ERROR');
  const startsAt = parseDate(body?.startsAt, 'وقت البداية');
  const endsAt = parseDate(body?.endsAt, 'وقت النهاية');
  if (endsAt <= startsAt) throw new AppError('النهاية يجب أن تكون بعد البداية', 400, 'VALIDATION_ERROR');
  const data = { name, startsAt, endsAt, isActive: body?.isActive !== false };
  const id = Number(body?.id) || null;
  return id
    ? prisma.repSurveyCampaign.update({ where: { id }, data })
    : prisma.repSurveyCampaign.create({ data });
}

export async function deleteCampaign(id) {
  await prisma.repSurveyCampaign.delete({ where: { id } });
  return { id };
}

const userName = (u) => (u ? (u.displayName || u.username) : '—');

export async function campaignDashboard(campaignId) {
  const campaign = await prisma.repSurveyCampaign.findUnique({ where: { id: campaignId } });
  if (!campaign) throw new AppError('السيرفي غير موجود', 404, 'NOT_FOUND');
  const now = new Date();
  const from = campaign.startsAt;
  const to = campaign.endsAt < now ? campaign.endsAt : now;
  const started = now >= from;

  const [confs, entries] = await Promise.all([
    started ? prisma.repFieldSurveyConfirmation.findMany({
      where: { createdAt: { gte: from, lte: to } },
      select: { userId: true, entryId: true, source: true, areaName: true, kind: true, createdAt: true },
    }) : [],
    prisma.repFieldSurveyEntry.findMany({
      select: { id: true, userId: true, kind: true, areaName: true, createdAt: true, photoUrl: true, phone: true, closedReason: true },
    }),
  ]);
  const inWindow = (d) => started && d >= from && d <= to;
  const created = entries.filter(e => inWindow(e.createdAt));
  const known = entries.filter(e => e.createdAt < from);

  // ── المندوبون: كل مندوب علمي نشط + أي أحد له نشاط داخل الفترة ──
  const activeIds = new Set([...confs.map(c => c.userId), ...created.map(e => e.userId)]);
  const reps = await prisma.user.findMany({
    where: { OR: [{ role: 'scientific_rep', isActive: true }, { id: { in: [...activeIds] } }] },
    select: { id: true, displayName: true, username: true, role: true, isActive: true },
  });
  const groups = await ownerGroups(reps.map(r => r.id));
  const repRow = new Map(reps.map(r => [r.id, {
    userId: r.id, name: userName(r), role: r.role,
    province: groups.get(r.id)?.province ?? 'بغداد', company: groups.get(r.id)?.company ?? null,
    confirms: 0, closes: 0, edits: 0, newDoctors: 0, newPharmacies: 0, withPhoto: 0, withPhone: 0,
    areas: new Set(), lastAt: null,
  }]));
  const touch = (row, d, area) => {
    if (!row) return;
    if (!row.lastAt || d > row.lastAt) row.lastAt = d;
    if (area) row.areas.add(area);
  };
  for (const c of confs) {
    const row = repRow.get(c.userId);
    if (!row) continue;
    if (c.source === 'close') row.closes++;
    else if (c.source === 'edit') row.edits++;
    else row.confirms++;
    touch(row, c.createdAt, c.areaName);
  }
  for (const e of created) {
    const row = repRow.get(e.userId);
    if (!row) continue;
    if (e.kind === 'doctor') row.newDoctors++; else row.newPharmacies++;
    if (e.photoUrl) row.withPhoto++;
    if (e.phone) row.withPhone++;
    touch(row, e.createdAt, e.areaName);
  }

  // ── المناطق: بالمعرّف القانوني (فـ«الكرادة» و«كرادة» منطقة واحدة) ──
  const areaIdOf = await canonicalAreaIdMap(entries.map(e => e.areaName));
  const keyOf = (name) => {
    const n = String(name ?? '').trim();
    const id = areaIdOf.get(n);
    return id ? `a${id}` : `n${n}`;
  };
  const areaIds = [...new Set(areaIdOf.values())];
  const areaRows = areaIds.length ? await prisma.area.findMany({
    where: { id: { in: areaIds } },
    select: { id: true, name: true, province: { select: { name: true } } },
  }) : [];
  const areaInfo = new Map(areaRows.map(a => [`a${a.id}`, { name: a.name, province: a.province?.name ?? null }]));

  const areas = new Map();
  const areaOf = (rawName) => {
    const k = keyOf(rawName);
    if (!areas.has(k)) {
      const info = areaInfo.get(k);
      areas.set(k, {
        key: k, name: info?.name ?? String(rawName ?? '').trim(), province: info?.province ?? null,
        known: 0, knownDoctors: 0, knownPharmacies: 0, covered: 0, closed: 0, newDoctors: 0, newPharmacies: 0,
        reps: new Set(), knownIds: new Set(),
      });
    }
    return areas.get(k);
  };
  for (const e of known) {
    const a = areaOf(e.areaName);
    a.known++;
    if (e.kind === 'doctor') a.knownDoctors++; else a.knownPharmacies++;
    a.knownIds.add(e.id);
  }
  const coveredIds = new Set();
  const closedIds = new Set();
  for (const c of confs) {
    const a = areaOf(c.areaName);
    a.reps.add(c.userId);
    if (c.source === 'close') closedIds.add(c.entryId);
    if (c.source === 'confirm' || c.source === 'close') coveredIds.add(c.entryId);
  }
  // التغطية تُحسب على السجل في منطقته الحالية (قد يكون التأكيد صحّح المنطقة)
  const entryArea = new Map(entries.map(e => [e.id, e]));
  for (const id of coveredIds) {
    const e = entryArea.get(id);
    if (!e || e.createdAt >= from) continue;
    const a = areaOf(e.areaName);
    if (a.knownIds.has(id)) a.covered++;
  }
  for (const id of closedIds) {
    const e = entryArea.get(id);
    if (e) areaOf(e.areaName).closed++;
  }
  for (const e of created) {
    const a = areaOf(e.areaName);
    if (e.kind === 'doctor') a.newDoctors++; else a.newPharmacies++;
    a.reps.add(e.userId);
  }
  // منطقة بلا محافظة في الكتالوج: محافظة أكثر مندوب عمل فيها
  for (const a of areas.values()) {
    if (a.province) continue;
    const counts = new Map();
    for (const uid of a.reps) {
      const p = repRow.get(uid)?.province;
      if (p) counts.set(p, (counts.get(p) ?? 0) + 1);
    }
    a.province = [...counts.entries()].sort((x, y) => y[1] - x[1])[0]?.[0] ?? '—';
  }

  // ── المحافظات ──
  const provinces = new Map();
  const prov = (name) => {
    if (!provinces.has(name)) provinces.set(name, { province: name, reps: 0, activeReps: 0, known: 0, covered: 0, closed: 0, newDoctors: 0, newPharmacies: 0, areas: 0 });
    return provinces.get(name);
  };
  const idleBefore = new Date(now.getTime() - IDLE_MINUTES * 60 * 1000);
  const repsOut = [...repRow.values()].map(r => ({
    ...r,
    areas: [...r.areas],
    total: r.confirms + r.closes + r.newDoctors + r.newPharmacies,
    idle: started && now <= campaign.endsAt && (!r.lastAt || r.lastAt < idleBefore),
  }));
  for (const r of repsOut) {
    const p = prov(r.province);
    p.reps++;
    if (r.total > 0) p.activeReps++;
  }
  const areasOut = [...areas.values()].map(a => ({
    key: a.key, name: a.name, province: a.province,
    known: a.known, knownDoctors: a.knownDoctors, knownPharmacies: a.knownPharmacies,
    covered: a.covered, closed: a.closed, newDoctors: a.newDoctors, newPharmacies: a.newPharmacies,
    reps: a.reps.size,
    coverage: a.known ? Math.round(100 * a.covered / a.known) : null,
  }));
  for (const a of areasOut) {
    const p = prov(a.province);
    p.areas++;
    p.known += a.known; p.covered += a.covered; p.closed += a.closed;
    p.newDoctors += a.newDoctors; p.newPharmacies += a.newPharmacies;
  }

  // ── خط زمني بالساعة (توقيت بغداد) ──
  const hourly = new Map();
  const hourKey = (d) => new Date(d.getTime() + 3 * 3600 * 1000).toISOString().slice(0, 13); // YYYY-MM-DDTHH
  for (const c of confs) hourly.set(hourKey(c.createdAt), (hourly.get(hourKey(c.createdAt)) ?? 0) + 1);
  for (const e of created) hourly.set(hourKey(e.createdAt), (hourly.get(hourKey(e.createdAt)) ?? 0) + 1);

  const totals = {
    reps: repsOut.filter(r => r.role === 'scientific_rep').length,
    activeReps: repsOut.filter(r => r.total > 0).length,
    idleReps: repsOut.filter(r => r.idle).length,
    confirms: repsOut.reduce((s, r) => s + r.confirms, 0),
    closes: repsOut.reduce((s, r) => s + r.closes, 0),
    newDoctors: created.filter(e => e.kind === 'doctor').length,
    newPharmacies: created.filter(e => e.kind === 'pharmacy').length,
    withPhoto: created.filter(e => e.photoUrl).length,
    known: known.length,
    covered: areasOut.reduce((s, a) => s + a.covered, 0),
  };
  totals.coverage = totals.known ? Math.round(100 * totals.covered / totals.known) : null;

  return {
    campaign, now, started, ended: now > campaign.endsAt,
    totals,
    provinces: [...provinces.values()].map(p => ({ ...p, coverage: p.known ? Math.round(100 * p.covered / p.known) : null }))
      .sort((a, b) => (a.province === 'بغداد' ? -1 : b.province === 'بغداد' ? 1 : a.province.localeCompare(b.province, 'ar'))),
    reps: repsOut.sort((a, b) => b.total - a.total || a.name.localeCompare(b.name, 'ar')),
    areas: areasOut.sort((a, b) => (a.province ?? '').localeCompare(b.province ?? '', 'ar') || b.known - a.known),
    hourly: [...hourly.entries()].sort().map(([h, n]) => ({ hour: h.slice(11, 13), date: h.slice(0, 10), count: n })),
  };
}
