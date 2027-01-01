// حسابا مراجعة المتاجر (Google Play / App Store): مكتب وهمي معزول ببيانات تجريبية.
// من جذر المشروع: REVIEW_PASSWORD=… BASE=http://127.0.0.1:8080 node scripts/seed-review-account.mjs
// يُعاد تشغيله بأمان قبل كل مراجعة: يعيد كلمة المرور ويجدّد الزيارات والمبيعات إلى اليوم، ولا يمس
// إلا ما يملكه مستخدمو هذا المكتب. كلمة المرور لا تُكتب في الملف (المستودع على GitHub).
//
// الأسماء كلها «تجريبي» عمداً: مطابقة الأسماء (ميركاتو، دوفايد، واتساب) تعمل على كل الحسابات،
// واسم عادي كان سيلتقط مبيعات مندوب حقيقي. ورقم الهاتف ليس رقماً صالحاً كي لا تصل رسالة لأحد.
import 'dotenv/config';
import bcrypt from 'bcryptjs';
import XLSX from 'xlsx';
import { NEW_USER_DISABLED_FEATURES } from '../server/lib/newUserFeatures.js';
import { encryptPassword } from '../server/lib/passwordCrypto.js';
const { default: p } = await import('../server/lib/prisma.js');

const PASSWORD = process.env.REVIEW_PASSWORD, BASE = process.env.BASE;
if (!PASSWORD || PASSWORD.length < 10 || !BASE) { console.error('REVIEW_PASSWORD (10 أحرف فأكثر) وBASE مطلوبان'); process.exit(1); }
const OFFICE = 'مكتب المراجعة التجريبي', COMPANY = 'شركة المراجعة التجريبية';
let seed = 11; const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647; const pick = a => a[Math.floor(rnd() * a.length)];
const now = new Date(), DAY = 86400_000;

// ── المكتب والشركة والايتمات ─────────────────────────────────────────────────
const office = await p.scientificOffice.findFirst({ where: { name: OFFICE } }) ?? await p.scientificOffice.create({ data: { name: OFFICE, notes: 'بيانات وهمية لمراجعي متاجر التطبيقات. لا تحذفه ما دام التطبيق منشوراً.' } });
const company = await p.scientificCompany.findFirst({ where: { name: COMPANY, officeId: office.id } }) ?? await p.scientificCompany.create({ data: { name: COMPANY, officeId: office.id } });
// السيرفيات الحقيقية مخفية عن هذا المكتب
for (const s of await p.masterSurvey.findMany({ select: { id: true } })) {
  await p.masterSurveyHiddenOffice.upsert({ where: { surveyId_officeId: { surveyId: s.id, officeId: office.id } }, create: { surveyId: s.id, officeId: office.id }, update: {} });
}

// ── الحسابات ─────────────────────────────────────────────────────────────────
// «سيرفي المندوب» مطفأ: أسماؤه مشتركة بين كل المكاتب حسب المنطقة، فيرى المراجع أسماء حقيقية ويرون أسماءه.
const perms = (on, optIn) => JSON.stringify({ disabledFeatures: [...NEW_USER_DISABLED_FEATURES, 'rep_field_survey_shared', 'rep_orders_viber_liq', 'rep_orders_viber_wh'].filter(k => !on.includes(k)), enabledFeatures: optIn, requireGps: false });
const hash = await bcrypt.hash(PASSWORD, 10), blocked = await bcrypt.hash(`${Math.random()}${Date.now()}`, 10);
const account = async (username, displayName, role, permissions, login = true) => {
  const data = {
    displayName, role, permissions, officeId: office.id, phone: '0000000000', isActive: true, quickLoginDisabled: true,
    passwordHash: login ? hash : blocked, passwordEncrypted: login ? encryptPassword(PASSWORD) : null, locationConsent: null, locationConsentAt: null,
  };
  const u = await p.user.findUnique({ where: { username } });
  if (u && u.officeId !== office.id) throw new Error(`${username} حساب يعود لمكتب آخر`);
  return u ? p.user.update({ where: { id: u.id }, data }) : p.user.create({ data: { username, ...data } });
};
const mgr = await account('review.manager', 'مدير تجريبي', 'company_manager', perms(['rep_analysis', 'rep_files', 'monthly_plans', 'daily_plans', 'targets_tab', 'export_report'], ['smart_ask', 'roleplay']));
const repPerms = perms(['monthly_plans', 'daily_plans', 'my_visits_tab'], ['roleplay']);
const reps = [
  await account('review.rep', 'مندوب تجريبي', 'scientific_rep', repPerms),
  await account('review.rep2', 'مندوبة تجريبية', 'scientific_rep', repPerms, false),
];
const users = [mgr, ...reps], ids = users.map(u => u.id);

const ITEMS = [
  ['Ordimag', 6, 'مغنيسيوم (تجريبي)', { composition: 'مغنيسيوم سترات 300 ملغ في كل كبسولة (منتج وهمي)', indications: 'نقص المغنيسيوم', posology: 'كبسولة واحدة يومياً بعد الأكل', keyMessages: ['كبسولة واحدة يومياً', 'يؤخذ بعد الأكل'], strengths: ['جرعة يومية واحدة'], objections: [{ q: 'لماذا هذا المنتج؟', a: 'لأنه جرعة واحدة يومياً فيسهل الالتزام.' }] }],
  ['Ordimega', 8, 'أوميغا 3 (تجريبي)', { composition: 'زيت سمك 1000 ملغ في كل كبسولة (منتج وهمي)', indications: 'مكمّل لأوميغا 3', posology: 'كبسولة واحدة يومياً مع الطعام', keyMessages: ['كبسولة واحدة يومياً مع الطعام'], strengths: ['بلا طعم سمك'] }],
  ['Ordizinc', 3.5, 'زنك (تجريبي)'], ['Ordiderm', 7, 'كريم مرطب (تجريبي)'],
];
const items = [];
for (const [name, price, scientificName, card] of ITEMS) {
  const it = await p.item.findFirst({ where: { name, scientificCompanyId: company.id } }) ?? await p.item.create({ data: { name, price, scientificName, userId: mgr.id, scientificCompanyId: company.id } });
  items.push({ ...it, price });
  if (card) await p.roleplayCard.upsert({ where: { itemId: it.id }, create: { itemId: it.id, data: card, createdById: mgr.id, updatedById: mgr.id }, update: {} });
}

// ── المناطق: أسماء عامة موجودة أصلاً بلا مالك. لا يُنشأ منها شيء (المناطق للسوبر أدمن) ──
const GEO = { 'الحارثية': [33.308, 44.362], 'كرادة مريم': [33.305, 44.385], 'الجادرية': [33.279, 44.383], 'شارع النضال': [33.318, 44.425] };
const areas = [];
for (const name of Object.keys(GEO)) {
  const a = await p.area.findFirst({ where: { name, userId: null, province: { name: 'بغداد' } } });
  if (!a) throw new Error(`المنطقة غير موجودة: ${name}`);
  areas.push(a);
}
await p.userCompanyAssignment.createMany({ data: ids.map(userId => ({ userId, companyId: company.id, isPrimary: true })), skipDuplicates: true });
await p.userItemAssignment.createMany({ data: ids.flatMap(userId => items.map(i => ({ userId, itemId: i.id }))), skipDuplicates: true });
await p.userManagerAssignment.createMany({ data: reps.map(r => ({ userId: r.id, managerId: mgr.id })), skipDuplicates: true });
const myAreas = i => [areas[i * 2], areas[i * 2 + 1]];
await p.userAreaAssignment.createMany({ data: [...areas.map(a => ({ userId: mgr.id, areaId: a.id })), ...reps.flatMap((r, i) => myAreas(i).map(a => ({ userId: r.id, areaId: a.id })))], skipDuplicates: true });
const srs = [];
for (const [i, r] of reps.entries()) {
  const s = await p.scientificRepresentative.findFirst({ where: { userId: r.id } }) ?? await p.scientificRepresentative.create({ data: { name: r.displayName, company: COMPANY, userId: r.id } });
  await p.scientificRepArea.createMany({ data: myAreas(i).map(a => ({ scientificRepId: s.id, areaId: a.id })), skipDuplicates: true });
  await p.user.update({ where: { id: r.id }, data: { linkedRepId: s.id } });
  srs.push(s);
}

// ── الأطباء والزيارات والبلان: تُبنى من جديد كل تشغيل كي تكون تواريخها حديثة ─────────
const srIds = srs.map(s => s.id);
await p.doctorVisit.deleteMany({ where: { scientificRepId: { in: srIds } } });
await p.monthlyPlan.deleteMany({ where: { scientificRepId: { in: srIds } } });
await p.repFieldSurveyEntry.deleteMany({ where: { userId: { in: ids } } });
await p.repLocationPoint.deleteMany({ where: { scientificRepId: { in: srIds } } });
const SPEC = ['باطنية', 'أطفال', 'جلدية', 'نسائية', 'قلبية'], FB = ['interested', 'writing', 'stocked', 'interested', 'writing'];
const FIRST = ['أحمد', 'ليلى', 'كرار', 'هدى', 'يوسف', 'زينب', 'عمر', 'مريم', 'سالم', 'نادية'];
const PH = ['الوردة', 'الشمس', 'السلام', 'النور', 'الربيع', 'الأمل'].map(n => `صيدلية ${n} (تجريبية)`);
const near = a => { const [x, y] = GEO[a.name]; return { latitude: x + (rnd() - .5) * .01, longitude: y + (rnd() - .5) * .012 }; };
for (const [i, s] of srs.entries()) {
  const mine = myAreas(i), docs = [], uid = reps[i].id;
  for (const [k, n] of FIRST.entries()) {
    const name = `د. ${n} (تجريبي ${i + 1})`;
    docs.push(await p.doctor.findFirst({ where: { name, userId: uid } }) ?? await p.doctor.create({ data: { name, specialty: SPEC[k % 5], areaId: mine[k % 2].id, userId: uid, pharmacyName: PH[k % 6] } }));
  }
  const plan = await p.monthlyPlan.create({ data: { scientificRepId: s.id, userId: mgr.id, assignedUserId: uid, month: now.getMonth() + 1, year: now.getFullYear(), status: 'active', targetCalls: 60, targetDoctors: docs.length } });
  await p.planEntry.createMany({ data: docs.map(d => ({ planId: plan.id, doctorId: d.id })) });
  const entry = new Map((await p.planEntry.findMany({ where: { planId: plan.id }, select: { id: true, doctorId: true } })).map(e => [e.doctorId, e.id]));
  const visits = [];
  for (let d = 0; d < 25; d++) for (let k = 0; k < 4; k++) {
    const doc = docs[(d * 4 + k) % docs.length], it = pick(items), when = new Date(now - d * DAY);
    if (d) when.setUTCHours(7 + k, k * 9, 0, 0); else when.setTime(now - (k + 1) * 15 * 60_000);
    visits.push({ doctorId: doc.id, scientificRepId: s.id, userId: uid, visitDate: when, itemId: it.id, itemName: it.name, feedback: pick(FB),
      planEntryId: when.getMonth() === now.getMonth() ? entry.get(doc.id) : null, ...near(mine.find(a => a.id === doc.areaId)) });
  }
  await p.doctorVisit.createMany({ data: visits });
}

// ── المبيعات: ترفع من طريقها الطبيعي حتى تُربط مثل أي ملف ──────────────────────────
const api = async (path, init = {}) => { const r = await fetch(BASE + path, init); const j = await r.json().catch(() => ({})); if (!r.ok) throw new Error(`${path}: ${r.status} ${j.error ?? ''}`); return j; };
const { token } = await api('/api/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username: mgr.username, password: PASSWORD }) });
await p.uploadedFile.deleteMany({ where: { userId: mgr.id } }); // ملف التشغيل السابق
const rows = [];
for (let n = 0; n < 240; n++) {
  const i = n % 2, it = pick(items), q = 5 + Math.floor(rnd() * 30);
  rows.push({ 'التاريخ': new Date(now - Math.floor(rnd() * 90) * DAY).toISOString().slice(0, 10), 'اسم المندوب': reps[i].displayName, 'المنطقة': pick(myAreas(i)).name, 'اسم الصيدلية': pick(PH), 'اسم المادة': it.name, 'الكمية': q, 'السعر': it.price, 'القيمة': q * it.price });
}
const wb = XLSX.utils.book_new(); XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(rows), 'مبيعات');
const fd = new FormData();
fd.append('fileType', 'sales'); fd.append('sourceCurrency', 'USD'); fd.append('standalone', '1');
fd.append('file', new Blob([XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' })]), 'demo-sales.xlsx');
await api('/api/upload-sales', { method: 'POST', headers: { Authorization: `Bearer ${token}` }, body: fd });

const where = { uploadedFile: { userId: mgr.id } };
console.log(JSON.stringify({
  office: office.id, company: company.id, users: ids, items: items.map(i => i.id), areas: areas.map(a => a.id),
  visits: await p.doctorVisit.count({ where: { scientificRepId: { in: srIds } } }), sales: await p.sale.count({ where }),
  foreignItems: await p.sale.count({ where: { ...where, NOT: { itemId: { in: items.map(i => i.id) } } } }),
  foreignAreas: await p.sale.count({ where: { ...where, NOT: { areaId: { in: areas.map(a => a.id) } } } }),
}));
process.exit(0);
