// دمج حسابين لنفس الشخص (مثلاً مندوب أُنشئ له حسابان) في حساب واحد بلا فقدان بيانات.
//
// الفكرة: كل عمود في القاعدة يشير إلى المستخدم (أو إلى سجل المندوب العلمي المرتبط به)
// يُنقل من الحساب المصدر إلى الحساب الهدف. القائمة تُبنى آلياً من مخطط Prisma (كل
// علاقة @relation نحو User/ScientificRepresentative) + قائمة يدوية للأعمدة التي تحمل
// المعرّف بلا علاقة (MANUAL_REFS). عند تصادم مفتاح فريد (الهدف يملك الصف نفسه أصلاً،
// كتعيين نفس المنطقة) يُحذف صف المصدر المكرَّر إن لم يكن له أبناء، وإلا يبقى على
// الحساب المصدر المعطَّل ويُذكر في التقرير — فلا يضيع شيء.
//
// بعد النقل: الحساب المصدر يُعطَّل (isActive=false، دخول سريع مقفل) ويُعلَّم اسمه
// «(مدموج)»، وسجل مندوبه العلمي يُعطَّل ويُعاد تسميته كي لا يطابق اسمه ملفات ميركاتو/
// دوفايد بعد الآن — وبدلاً منه تُحفظ روابط SciRepNameLink من أسمائه القديمة إلى مندوب
// الحساب الهدف، فتبقى مبيعات ميركاتو وزيارات دوفايد بالاسمين تُنسب للحساب الواحد.
import { Prisma } from '@prisma/client';
import { normalizeRepName } from './repNameMatch.js';
import { invalidateExternalNames } from './externalRepNames.js';

// أعمدة تحمل معرّف مستخدم/مندوب بلا @relation في المخطط.
// target: 'user' = users.id ، 'rep' = scientific_representatives.id
const MANUAL_REFS = [
  ['AiContentReport', 'userId', 'user'],
  ['RoleplayCard', 'createdById', 'user'],
  ['RoleplayCard', 'updatedById', 'user'],
  ['RoleplayExam', 'createdById', 'user'],
  ['RoleplayExamRep', 'userId', 'user'],
  ['RoleplaySession', 'userId', 'user'],
  ['RoleplayLecture', 'publishedById', 'user'],
  ['RoleplayLectureRun', 'userId', 'user'],
  ['RoleplayLectureQuestion', 'userId', 'user'],
  ['PharmacyAlias', 'userId', 'user'],
  ['OrderWarehouse', 'commercialRepId', 'user'],
  ['RegisteredClient', 'createdById', 'user'],
  ['RegisteredClient', 'updatedById', 'user'],
  ['RegisteredClientName', 'createdById', 'user'],
  ['RegisteredDoctor', 'createdById', 'user'],
  ['RegisteredDoctor', 'updatedById', 'user'],
  ['RegisteredClientLog', 'userId', 'user'],
  ['RepSurveyNotSame', 'userId', 'user'],
  ['SciRepNameHistory', 'createdById', 'user'],
  ['VisitImportFile', 'ownerUserId', 'user'],
  ['VisitImportBatch', 'userId', 'user'],
  ['InvoiceEntry', 'collectedById', 'user'],
  ['MasterSurveyDoctor', 'deactivatedById', 'user'],
  ['MasterSurveyPharmacy', 'deactivatedById', 'user'],
  ['MasterSurveyPharmacyAlias', 'createdById', 'user'],
  ['SurveyExport', 'forUserId', 'user'],
  ['SurveyExport', 'createdById', 'user'],
  ['SurveySyncBatch', 'uploadedById', 'user'],
  ['SurveySyncRow', 'decidedById', 'user'],
  ['TelegramChatMember', 'linkedUserId', 'user'],
  ['WaSenderName', 'updatedById', 'user'],
  ['OrderReviewHelper', 'ownerId', 'user'],
  ['OrderManagerHidden', 'originId', 'user'],
  ['OrderManagerHidden', 'managerId', 'user'],
  ['PendingBotOrder', 'repId', 'user'],
  ['DailyPlan', 'repUserId', 'user'],
  ['PharmacyAlertLog', 'ownerUserId', 'user'],
  ['PharmacyAlertLog', 'recipientId', 'user'],
  ['InvoiceReadLog', 'userId', 'user'],
  ['StockMovement', 'userId', 'user'],
  ['StockBalance', 'userId', 'user'],
  ['StockCount', 'userId', 'user'],
  ['WarehouseTeamSale', 'userId', 'user'],
  ['OpenPharmacyLink', 'createdById', 'user'],
  ['RepFieldSurveyEntry', 'userId', 'user'],
  ['RepFieldSurveyEntry', 'editedById', 'user'],
  ['RepFieldSurveyEntry', 'closedById', 'user'],
  ['RepFieldSurveyEntry', 'confirmedByIds', 'user', { array: true }],
  ['RepSurveyAreaRename', 'createdById', 'user'],
  ['RepSurveySpecialtyRename', 'createdById', 'user'],
  ['RepFieldSurveyConfirmation', 'entryOwnerId', 'user'],
  ['RepFieldSurveyConfirmation', 'userId', 'user'],
  ['RepFieldSurveyConfirmation', 'reviewedById', 'user'],
  ['RepFollowupStandard', 'ownerUserId', 'user'],
  ['RepFollowupOverride', 'ownerUserId', 'user'],
  ['RepScorecardSnapshot', 'ownerUserId', 'user'],
  ['RepScorecardSnapshot', 'repUserId', 'user'],
  ['RepFollowupDigestLog', 'ownerUserId', 'user'],
  ['RepFollowupDigestLog', 'recipientId', 'user'],
  ['ProvinceSeatSplit', 'managerUserId', 'user'],
  ['RepPersonalSale', 'reviewedById', 'user'],
  ['RepPersonalSale', 'createdById', 'user'],
  ['OrderWarehouse', 'createdById', 'user'],
  ['WarehouseDispatch', 'createdById', 'user'],
  ['WarehouseDispatch', 'sentById', 'user'],
  ['WarehouseDispatchSetting', 'userId', 'user'],
  ['WaMessageLog', 'sentById', 'user'],
  ['WaFlowSession', 'userId', 'user'],
  ['WaCampaign', 'createdById', 'user'],
  ['RepOrder', 'createdById', 'user'],
  ['RepOrder', 'preparedById', 'user'],
  ['RepOrder', 'assignedById', 'user'],
  ['RepOrderSend', 'sentById', 'user'],
  ['RepOrderSend', 'outcomeById', 'user'],
  ['RepSale', 'createdById', 'user'],
  ['RepSale', 'confirmedById', 'user'],
  ['DofiedSync', 'userId', 'user'],
  ['OrderLearning', 'createdById', 'user'],
  ['OrderCorrectionCase', 'createdById', 'user'],
  ['OfficeStockSnapshot', 'ownerId', 'user'],
  ['DailyPlan', 'scientificRepId', 'rep'],
  ['RepFollowupOverride', 'scientificRepId', 'rep'],
  ['RepScorecardSnapshot', 'scientificRepId', 'rep'],
  ['RepItemTarget', 'repId', 'rep', { where: `"repType" = 'scientific'` }],
];

const q = s => `"${String(s).replace(/"/g, '""')}"`;

let refsCache = null;
/** كل الأعمدة التي تشير إلى User أو ScientificRepresentative، مع مفاتيحها الفريدة. */
function buildRefs() {
  if (refsCache) return refsCache;
  const models = Prisma.dmmf.datamodel.models;
  const byName = new Map(models.map(m => [m.name, m]));
  const colOf = (m, fieldName) => {
    const f = m.fields.find(x => x.name === fieldName);
    return f ? (f.dbName || f.name) : null;
  };
  const uniqueSets = m => {
    const sets = [];
    if (m.primaryKey?.fields?.length) sets.push(m.primaryKey.fields);
    for (const u of m.uniqueFields || []) sets.push(u);
    for (const f of m.fields) if (f.isUnique) sets.push([f.name]);
    return sets;
  };
  const refs = [];
  const seen = new Set();
  const push = (m, fieldName, target, opts = {}) => {
    const col = colOf(m, fieldName);
    if (!col) return; // عمود اختفى من المخطط — تجاهل
    const key = `${m.name}.${fieldName}`;
    if (seen.has(key)) return;
    seen.add(key);
    const uniques = uniqueSets(m)
      .filter(set => set.includes(fieldName))
      .map(set => set.filter(n => n !== fieldName).map(n => colOf(m, n)).filter(Boolean));
    refs.push({
      model: m.name, field: fieldName, table: m.dbName || m.name, col, target,
      uniques, array: !!opts.array, where: opts.where || null,
      hasChildren: m.fields.some(f => f.kind === 'object' && f.isList),
    });
  };
  for (const m of models) {
    for (const f of m.fields) {
      if (f.kind !== 'object' || !f.relationFromFields?.length) continue;
      if (f.relationFromFields.length !== 1) continue;
      const target = f.type === 'User' ? 'user' : f.type === 'ScientificRepresentative' ? 'rep' : null;
      if (target) push(m, f.relationFromFields[0], target);
    }
  }
  for (const [model, field, target, opts] of MANUAL_REFS) {
    const m = byName.get(model);
    if (m) push(m, field, target, opts);
  }
  refsCache = refs;
  return refs;
}

// شرط «هذا الصف من المصدر له نظير لدى الهدف بنفس المفتاح الفريد».
function conflictSql(r) {
  if (!r.uniques.length) return 'FALSE';
  return r.uniques.map(others => {
    const eq = others.map(c => `t2.${q(c)} = t.${q(c)}`).join(' AND ');
    return `EXISTS (SELECT 1 FROM ${q(r.table)} t2 WHERE t2.${q(r.col)} = $2${eq ? ' AND ' + eq : ''})`;
  }).join(' OR ');
}

const baseWhere = r => (r.array ? `$1 = ANY(t.${q(r.col)})` : `t.${q(r.col)} = $1`) + (r.where ? ` AND t.${r.where}` : '');

async function countRef(db, r, fromId, toId) {
  const conflict = r.array ? 'FALSE' : conflictSql(r);
  // Postgres يرفض معاملاً لا يُستعمل في النص ($2) — لا نمرّره إلا عند الحاجة
  const params = conflict === 'FALSE' ? [fromId] : [fromId, toId];
  const [row] = await db.$queryRawUnsafe(
    `SELECT COUNT(*)::int AS total,
            COUNT(*) FILTER (WHERE ${conflict})::int AS conflicts
       FROM ${q(r.table)} t WHERE ${baseWhere(r)}`, ...params);
  return row;
}

async function moveRef(tx, r, fromId, toId) {
  if (r.array) {
    const n = await tx.$executeRawUnsafe(
      `UPDATE ${q(r.table)} t SET ${q(r.col)} =
         (SELECT COALESCE(array_agg(DISTINCT x), '{}') FROM unnest(array_replace(t.${q(r.col)}, $1, $2)) x)
       WHERE ${baseWhere(r)}`, fromId, toId);
    return { moved: n, dropped: 0, kept: 0 };
  }
  const conflict = conflictSql(r);
  const moved = await tx.$executeRawUnsafe(
    `UPDATE ${q(r.table)} t SET ${q(r.col)} = $2 WHERE ${baseWhere(r)} AND NOT (${conflict})`, fromId, toId);
  let dropped = 0, kept = 0;
  if (conflict !== 'FALSE') {
    if (!r.hasChildren) {
      // نسخة مكرَّرة لما يملكه الهدف أصلاً (تعيين منطقة/ايتم، إعدادات…) — لا معلومة تضيع.
      dropped = await tx.$executeRawUnsafe(
        `DELETE FROM ${q(r.table)} t WHERE ${baseWhere(r)} AND (${conflict})`, fromId, toId);
    } else {
      const [row] = await tx.$queryRawUnsafe(
        `SELECT COUNT(*)::int AS n FROM ${q(r.table)} t WHERE ${baseWhere(r)}`, fromId);
      kept = row?.n || 0;
    }
  }
  return { moved, dropped, kept };
}

async function loadSide(db, id) {
  const u = await db.user.findUnique({
    where: { id },
    select: { id: true, username: true, displayName: true, role: true, isActive: true, officeId: true, linkedRepId: true,
      linkedRep: { select: { id: true, name: true, isActive: true } } },
  });
  return u;
}

/**
 * معاينة أو تنفيذ دمج حساب fromId في toId.
 * @returns {{ from, to, rows: Array<{model,field,target,total,conflicts,moved?,dropped?,kept?}>, links?: string[] }}
 */
export async function mergeUsers(prisma, fromId, toId, { dryRun = true } = {}) {
  fromId = Number(fromId); toId = Number(toId);
  if (!fromId || !toId || fromId === toId) throw Object.assign(new Error('اختر حسابين مختلفين'), { status: 400 });
  const [from, to] = await Promise.all([loadSide(prisma, fromId), loadSide(prisma, toId)]);
  if (!from || !to) throw Object.assign(new Error('أحد الحسابين غير موجود'), { status: 404 });

  const fromRepId = from.linkedRepId || null;
  const toRepId = to.linkedRepId || null;
  const mergeReps = !!(fromRepId && toRepId && fromRepId !== toRepId);
  const refs = buildRefs();

  const plan = async db => {
    const rows = [];
    for (const r of refs) {
      if (r.target === 'rep' && !mergeReps) continue;
      const [a, b] = r.target === 'user' ? [fromId, toId] : [fromRepId, toRepId];
      const c = await countRef(db, r, a, b);
      if (c.total > 0) rows.push({ model: r.model, field: r.field, target: r.target, total: c.total, conflicts: c.conflicts, ref: r });
    }
    return rows;
  };

  // أسماء المصدر التي يجب أن تبقى تُطابَق في ملفات ميركاتو/دوفايد → مندوب الهدف
  const finalRepId = toRepId || fromRepId;
  // اسم الدخول يُعدّ اسماً بديلاً فقط إن كان عربياً (أغلب الحسابات اسمها = اسم المندوب)
  const arabicUsername = /[\u0600-\u06FF]/.test(from.username || '') ? from.username : null;
  const aliasNames = [...new Set([from.linkedRep?.name, from.displayName, arabicUsername]
    .map(s => String(s || '').trim()).filter(Boolean))];

  if (dryRun) {
    const rows = await plan(prisma);
    return {
      from, to, mergeReps, finalRepId,
      aliasNames: finalRepId ? aliasNames : [],
      rows: rows.map(({ ref, ...x }) => x),
    };
  }

  const result = await prisma.$transaction(async tx => {
    const rows = await plan(tx);
    // users.linkedRepId يُعالَج يدوياً أدناه (ليس عموداً «يشير إلى المستخدم»)
    for (const row of rows) {
      const r = row.ref;
      const [a, b] = r.target === 'user' ? [fromId, toId] : [fromRepId, toRepId];
      Object.assign(row, await moveRef(tx, r, a, b));
    }

    // الهدف بلا سجل مندوب علمي والمصدر له سجل → يرث سجل المصدر كما هو
    if (!toRepId && fromRepId) {
      await tx.user.update({ where: { id: toId }, data: { linkedRepId: fromRepId } });
      await tx.user.update({ where: { id: fromId }, data: { linkedRepId: null } });
    }
    if (mergeReps) {
      const oldRep = await tx.scientificRepresentative.findUnique({ where: { id: fromRepId }, select: { name: true } });
      await tx.scientificRepresentative.update({
        where: { id: fromRepId },
        data: { isActive: false, name: `${oldRep?.name || ''} (مدموج #${fromRepId})`.trim(),
          notes: `دُمج في المندوب #${toRepId} بتاريخ ${new Date().toISOString().slice(0, 10)}` },
      });
    }

    // روابط الأسماء القديمة → مندوب الهدف (مملوكة لحساب الهدف كما يفعل saveRepNameLinks)
    const links = [];
    if (finalRepId) {
      for (const name of aliasNames) {
        const fromKey = normalizeRepName(name);
        if (!fromKey) continue;
        await tx.sciRepNameLink.upsert({
          where: { userId_fromKey: { userId: toId, fromKey } },
          update: { fromName: name, scientificRepId: finalRepId },
          create: { userId: toId, fromKey, fromName: name, scientificRepId: finalRepId },
        });
        links.push(name);
      }
    }

    await tx.user.update({
      where: { id: fromId },
      data: {
        isActive: false,
        quickLoginDisabled: true,
        quickLoginDeviceId: null,
        quickLoginLockedUntil: null,
        displayName: `${from.displayName || from.username} (مدموج في #${toId})`,
      },
    });
    return { rows, links };
  }, { timeout: 180000, maxWait: 20000 });

  invalidateExternalNames();
  return {
    from, to, mergeReps, finalRepId,
    aliasNames: result.links,
    rows: result.rows.map(({ ref, ...x }) => x),
  };
}
