/**
 * أي اسم نعرضه تلقائياً في خانتي «اسمه في دوفايد/ميركاتو» لمندوب مربوط أصلاً (طلب 2026-12-31). نقيّ.
 *
 * للمندوب أحياناً أكثر من اسم مربوط، وبعضها لا يشبه اسمه (اسم صاحب الحساب السابق أو ربط خاطئ).
 * نملأ الخانة باسم مطابق أو قريب فقط — الأكثر وروداً/الأحدث بينها — ونعرض المختلف تنبيهاً لا قيمة.
 */
import { repNameScore, repCoreKey } from './repNameMatch.js';

const MIN_SCORE = 0.85;
// «جاسم حيدر \ اوسيل بغداد» و«حيدر صباح.» ← اسم الشخص وحده
const person = n => String(n ?? '').split(/\s*[-–/\\]\s*/)[0].replace(/[.،,]+/g, ' ').trim();

/**
 * @param {string} repName
 * @param {{name:string, via:'exact'|'link', weight?:number}[]} names
 * @returns {{name:string|null, also:string[], differs:string[]}}
 */
export function pickSourceName(repName, names) {
  const scored = (names ?? []).map(n => ({
    name: n.name, weight: Number(n.weight) || 0,
    score: n.via === 'exact' ? 1 : Math.max(repNameScore(repName, n.name), repNameScore(repCoreKey(repName), repCoreKey(n.name)), repNameScore(person(repName), person(n.name))),
  }));
  const sure = scored.filter(n => n.score >= MIN_SCORE).sort((a, b) => b.weight - a.weight || b.score - a.score);
  return { name: sure[0]?.name ?? null, also: sure.slice(1).map(n => n.name), differs: scored.filter(n => n.score < MIN_SCORE).map(n => n.name) };
}

/**
 * زيارات الملفات دليل ربط لصاحب الحساب الحالي فقط: حساب استلمه مندوب جديد وكل زياراته قبل يوم
 * الاستلام تعود لمن سبقه (عمر قيس، 2026-12-31).
 * @param {{lastVisit:Date|null}|null|undefined} ev
 * @param {Date|null|undefined} handover آخر يوم استلام (SciRepNameHistory.endsAt)
 */
export function evidenceOfHolder(ev, handover) {
  if (!ev) return null;
  return handover && (!ev.lastVisit || new Date(ev.lastVisit) < new Date(handover)) ? null : ev;
}

/** من ناتج externalLinksForReps لمندوب واحد + سجلّ أسماء دوفايد (key → {lastSeenAt}). */
export function autoIdentity(repName, links, dofiedByKey) {
  const d = pickSourceName(repName, (links?.dofied.names ?? []).map(n => ({ ...n, weight: +new Date(dofiedByKey?.get(n.key)?.lastSeenAt ?? 0) })));
  const m = pickSourceName(repName, (links?.mercato.names ?? []).map(n => ({ ...n, weight: n.rows })));
  return { dofiedName: d.name, mercatoName: m.name, also: { dofied: d.also, mercato: m.also }, differs: { dofied: d.differs, mercato: m.differs } };
}
