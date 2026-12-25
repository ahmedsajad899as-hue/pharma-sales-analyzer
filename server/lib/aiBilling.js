// ════════════════════════════════════════════════════════════════════════════
// aiBilling.js — صفحة «مصاريف الذكاء» (ميزة اشتراك ai_costs) وإعداداتها.
//
// رقمان منفصلان دائماً ولا يُخلطان في الواجهة:
//   • الكلفة  = توكنز السجل الفعلي × سعر المزوّد المعلن (aiPricing.js) + مصاريف ثابتة يدخلها الماستر.
//   • التسعيرة = سعر الخدمة الذي يحدده الماستر لكل عملية — سعر بيع، لا مصروف.
// السجل ai_usage_logs لا يحمل صاحب النداء ⇒ الأرقام لكل البرنامج، والصفحة تقول ذلك.
// ════════════════════════════════════════════════════════════════════════════
import prisma from './prisma.js';
import { costOf, priceOf } from './aiPricing.js';
import { userFeatureOn } from './userFeatures.js';

export const FEATURE_KEY = 'ai_costs';
export const PRICE_GROUPS = [
  { key: 'invoices', label: 'قراءة صور الفواتير وملفات PDF' },
  { key: 'orders',   label: 'تحليل الطلبيات والرسائل' },
  { key: 'visits',   label: 'تحليل الزيارات والسيرفي' },
  { key: 'reports',  label: 'التقارير والمساعد والخطط' },
  { key: 'training', label: 'التدريب: محاكاة الزيارة والمحاضرات' },
  { key: 'other',    label: 'عمليات أخرى' },
];
const RULES = [
  [/^invoice-/, 'invoices'],
  [/^(bot-order|viber-|telegram-bot|warehouse-registry)/, 'orders'],
  [/^(visit-|survey-)/, 'visits'],
  [/^(smart-|item-analysis|assistant-|plan-)/, 'reports'],
  [/^(roleplay-|lecture-|quiz-)/, 'training'],
];
export const groupOf = (feature) => RULES.find(([re]) => re.test(feature))?.[1] ?? 'other';
// خطوة داخل عملية أكبر (اتجاه الصورة، سطر الزبون، إعادة…) أو فحص داخلي: كلفتها تُحسب،
// لكنها ليست عملية مستقلة — وإلا سُعّرت الفاتورة الواحدة عدة مرات.
const STEP = /^(invoice-(orient|customer-line|gate|rows-fix|card-)|deploy-check$|.*-test$)|-retry$/;
export const isStep = (feature) => STEP.test(feature);

// ── الإعدادات ────────────────────────────────────────────────────────────────
const money = (v, max = 1e9) => { const n = Number(v); return Number.isFinite(n) && n > 0 ? Math.min(n, max) : 0; };
const text = (v, n) => String(v ?? '').trim().slice(0, n);

export function cleanBilling(raw) {
  const r = raw && typeof raw === 'object' ? raw : {};
  return {
    showAiCost: r.showAiCost !== false,
    fixed: (Array.isArray(r.fixed) ? r.fixed : []).slice(0, 20)
      .map(f => ({ name: text(f?.name, 80), usd: money(f?.usd, 1e6) })).filter(f => f.name && f.usd),
    prices: Object.fromEntries(PRICE_GROUPS.map(g => [g.key, money(r.prices?.[g.key], 1e4)])),
    subscription: {
      amount: money(r.subscription?.amount),
      currency: r.subscription?.currency === 'IQD' ? 'IQD' : 'USD',
      note: text(r.subscription?.note, 500),
    },
  };
}
export async function loadBilling() {
  const row = await prisma.aiBillingSetting.findUnique({ where: { id: 1 } });
  let raw = {};
  try { raw = JSON.parse(row?.data || '{}'); } catch { /* تالف ⇒ الافتراضي */ }
  return cleanBilling(raw);
}
export async function saveBilling(raw) {
  const data = JSON.stringify(cleanBilling(raw));
  await prisma.aiBillingSetting.upsert({ where: { id: 1 }, create: { id: 1, data }, update: { data } });
}

/** الحسابات التي فُعّلت لها الصفحة */
export async function listViewers() {
  const rows = await prisma.user.findMany({
    where: { isActive: true, permissions: { contains: FEATURE_KEY } },
    select: { id: true, displayName: true, username: true, permissions: true },
  });
  return rows.filter(u => userFeatureOn(u, FEATURE_KEY, { optIn: true })).map(u => ({ id: u.id, name: u.displayName || u.username }));
}

// ── التقرير ──────────────────────────────────────────────────────────────────
const MONTHS = 6;
const pad = (n) => String(n).padStart(2, '0');
/** آخر 6 أشهر بتوقيت بغداد (UTC+3 ثابت)، الأحدث أولاً */
export function recentMonths(now = new Date()) {
  const b = new Date(now.getTime() + 3 * 3600_000);
  return Array.from({ length: MONTHS }, (_, i) => {
    const d = new Date(Date.UTC(b.getUTCFullYear(), b.getUTCMonth() - i, 1));
    return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}`;
  });
}

/** rows: { day, feature, model, ok, calls, notoken, p, o } — دالة نقية (تُختبر بلا قاعدة) */
export function summarize(rows, settings, months, wanted) {
  const month = months.includes(wanted) ? wanted : months[0];
  const groups = new Map(PRICE_GROUPS.map(g => [g.key, { ...g, ops: 0, tokens: 0, cost: 0 }]));
  const trend = new Map(months.map(m => [m, { month: m, ops: 0, cost: 0 }]));
  let unpriced = 0;
  for (const r of rows) {
    const m = r.day.slice(0, 7);
    const t = trend.get(m);
    if (!t) continue;
    const cost = costOf(r.model, r.p, r.o, `${r.day}T12:00:00Z`);
    const ops = r.ok && !isStep(r.feature) ? r.calls : 0;
    t.ops += ops; t.cost += cost;
    if (m !== month) continue;
    const g = groups.get(groupOf(r.feature));
    g.ops += ops; g.tokens += r.p + r.o; g.cost += cost;
    if (r.ok) unpriced += priceOf(r.model) ? r.notoken : r.calls;
  }
  const list = [...groups.values()].filter(g => g.ops || g.tokens)
    .map(g => ({ ...g, unitPrice: settings.prices[g.key], price: g.ops * settings.prices[g.key] }))
    .sort((a, b) => b.ops - a.ops);
  const sum = (k) => list.reduce((a, g) => a + g[k], 0);
  const show = settings.showAiCost;
  const hide = ({ cost, ...rest }) => (show ? { ...rest, cost } : rest);
  const fixedTotal = settings.fixed.reduce((a, f) => a + f.usd, 0);
  return {
    month, months, showAiCost: show, unpriced: show ? unpriced : 0,
    totals: hide({ ops: sum('ops'), tokens: sum('tokens'), price: sum('price'), fixed: fixedTotal, cost: sum('cost') }),
    groups: list.map(hide),
    trend: [...trend.values()].reverse().map(hide),
    hasPricing: Object.values(settings.prices).some(v => v > 0),
    fixed: settings.fixed,
    subscription: settings.subscription,
  };
}

export async function buildCostReport(wanted) {
  const months = recentMonths();
  const since = new Date(`${months[months.length - 1]}-01T00:00:00+03:00`);
  const [settings, rows] = await Promise.all([loadBilling(), prisma.$queryRaw`
    SELECT to_char("createdAt" + interval '3 hours', 'YYYY-MM-DD') AS day, feature, model, ok,
           COUNT(*)::int AS calls, COUNT(*) FILTER (WHERE "totalTokens" = 0)::int AS notoken,
           COALESCE(SUM("promptTokens"),0)::float8 AS p, COALESCE(SUM("outputTokens"),0)::float8 AS o
    FROM ai_usage_logs WHERE "createdAt" >= ${since}
    GROUP BY 1, 2, 3, 4`]);
  return summarize(rows, settings, months, String(wanted || ''));
}
